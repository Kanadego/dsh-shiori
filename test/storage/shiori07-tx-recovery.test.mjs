// T09/T11/T12：跨进程同物理库协调、beforeCommit 复核、fail-closed 与五个持久断点恢复。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { createFileStore } from '../../src/storage/store.mjs';
import {
  sha256, stubRenderL1, stubEvaluateMutation, TEST_CONFIG,
  makeTmpRoot, putCore, spawnNode, waitForFile, readJson, topicRawText,
} from './helpers.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function opts(root, overrides = {}) {
  return {
    root,
    activeScopeId: 'amber',
    policy: stubEvaluateMutation,
    renderL1: stubRenderL1,
    config: TEST_CONFIG,
    ...overrides,
  };
}

const exists = (file) => fsp.access(file).then(() => true, () => false);
const sha = (text) => sha256(Buffer.from(text, 'utf8'));

function rawTopic(key, body, title, summary) {
  return topicRawText({ key, scopeId: 'amber', title: title ?? ('T-' + key), summary: summary ?? ('S-' + key), body });
}

async function startChild(t, mode, job, { timeoutMs = 60_000 } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'shiori-tx-child-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {}));
  const jobFile = path.join(dir, 'job.json');
  const resultFile = path.join(dir, 'result.json');
  await fsp.writeFile(jobFile, JSON.stringify(job, null, 2), 'utf8');
  const proc = spawnNode('shiori07-tx-child.mjs', [mode, '--job', jobFile, '--result', resultFile], { timeoutMs });
  const done = proc.promise.then(async (exit) => {
    let result = null;
    try { result = await readJson(resultFile); } catch { /* 故障强杀无结果 */ }
    return { exit, result };
  });
  return { proc, done, jobFile, resultFile, dir };
}

async function readDisk(root) {
  const read = async (file) => {
    try { return (await fsp.readFile(file)).toString('utf8'); } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  };
  const pointerRaw = await read(path.join(root, 'state', 'current.json'));
  let generation = null;
  if (pointerRaw !== null) {
    try { generation = JSON.parse(pointerRaw).generation ?? null; } catch { generation = 'corrupt'; }
  }
  return {
    core: await read(path.join(root, 'scopes', 'amber', 'core.md')),
    a: await read(path.join(root, 'scopes', 'amber', 'topics', 'a.md')),
    b: await read(path.join(root, 'scopes', 'amber', 'topics', 'b.md')),
    generation,
  };
}

describe('T09 同物理库跨进程协调与锁外思考', () => {
  it('两个独立进程经不同 stateRoot / Junction 别名并发提交不同专题均完整保留', async (t) => {
    const base = await makeTmpRoot(t, 'shiori-t09-');
    const physical = path.join(base, 'physical');
    const alias = path.join(base, 'alias-junction');
    const ctrl = path.join(base, 'ctrl');
    await fsp.mkdir(physical, { recursive: true });
    await fsp.mkdir(ctrl, { recursive: true });
    await fsp.symlink(physical, alias, 'junction');
    await putCore(physical, 'amber', 'base-core\n');

    const readyA = path.join(ctrl, 'ready-a');
    const readyB = path.join(ctrl, 'ready-b');
    const barrier = path.join(ctrl, 'go');
    const topicA = rawTopic('alpha', 'body-alpha', 'Alpha', 'sum-alpha');
    const topicB = rawTopic('beta', 'body-beta', 'Beta', 'sum-beta');
    const jobA = {
      root: physical,
      stateRoot: path.join(ctrl, 'state-root-A'),
      lockTimeoutMs: 20_000,
      ready: readyA,
      barrier,
      plan: {
        operationId: 'tx-alpha',
        changes: [{ kind: 'topic', key: 'alpha', expectedRevision: null, text: topicA }],
      },
    };
    const jobB = {
      root: alias,
      stateRoot: path.join(ctrl, 'state-root-B'),
      lockTimeoutMs: 20_000,
      ready: readyB,
      barrier,
      plan: {
        operationId: 'tx-beta',
        changes: [{ kind: 'topic', key: 'beta', expectedRevision: null, text: topicB }],
      },
    };
    const childA = await startChild(t, 'commit', jobA);
    const childB = await startChild(t, 'commit', jobB);
    assert.equal(await waitForFile(readyA, 10_000), true, '子进程 A 应就绪');
    assert.equal(await waitForFile(readyB, 10_000), true, '子进程 B 应就绪');
    await fsp.writeFile(barrier, 'go', 'utf8');
    const [resA, resB] = await Promise.all([childA.done, childB.done]);
    assert.equal(resA.exit.code, 0, 'A stderr: ' + resA.exit.stderr);
    assert.equal(resB.exit.code, 0, 'B stderr: ' + resB.exit.stderr);
    assert.equal(resA.result?.ok, true, JSON.stringify(resA.result));
    assert.equal(resB.result?.ok, true, JSON.stringify(resB.result));
    assert.deepEqual(
      [resA.result.result.generation, resB.result.result.generation].sort((x, y) => x - y),
      [1, 2],
      '两个提交应占用连续两代，不能互相覆盖',
    );

    const store = await createFileStore(opts(physical));
    const snap = await store.snapshot({ includeGroups: true });
    assert.equal(snap.generation, 2);
    assert.equal(snap.core.text, 'base-core\n');
    assert.deepEqual(snap.topics.map((row) => row.key), ['alpha', 'beta']);
    assert.equal((await store.readTopic('alpha')).body, 'body-alpha');
    assert.equal((await store.readTopic('beta')).body, 'body-beta');
    assert.equal(await fsp.readFile(path.join(physical, 'scopes', 'amber', 'topics', 'alpha.md'), 'utf8'), topicA);
    assert.equal(await fsp.readFile(path.join(physical, 'scopes', 'amber', 'topics', 'beta.md'), 'utf8'), topicB);
    for (const [op, key] of [['tx-alpha', 'alpha'], ['tx-beta', 'beta']]) {
      const info = await store.inspectOperation(op);
      assert.equal(info.status, 'committed');
      assert.equal(info.receipt.status, 'committed');
      assert.equal(info.receipt.generation, info.generation);
      assert.equal(info.changes.length, 1);
      assert.equal(info.changes[0].key, key);
      assert.equal(info.receipt.changes[0].key, key);
    }
  });

  it('一个会话在 policy 长思考时不持锁：健康进程读取与提交均不被阻塞', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-t09-slow-');
    const ctrl = await fsp.mkdtemp(path.join(os.tmpdir(), 'shiori-t09-ctrl-'));
    t.after(() => fsp.rm(ctrl, { recursive: true, force: true }).catch(() => {}));
    const OLD = 'slow-old-core\n';
    const FAST = 'fast-new-core\n';
    const CHILD = 'child-new-core\n';
    await putCore(root, 'amber', OLD);
    const store = await createFileStore(opts(root, { lockTimeoutMs: 1500, retryMs: 20 }));
    const policyReady = path.join(ctrl, 'policy-thinking');
    const policyRelease = path.join(ctrl, 'policy-release');
    const child = await startChild(t, 'commit', {
      root,
      stateRoot: path.join(ctrl, 'state-slow'),
      lockTimeoutMs: 10_000,
      policyReady,
      policyRelease,
      policyDelayMs: 10_000,
      plan: {
        operationId: 'slow-thinking-op',
        expectedGeneration: 0,
        changes: [{ kind: 'core', expectedRevision: sha(OLD), text: CHILD }],
      },
    });
    assert.equal(await waitForFile(policyReady, 10_000), true, '子进程应停在锁外 policy');
    const coreDuring = await store.readCore();
    const fastResult = await store.commit({
      operationId: 'fast-while-slow',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: FAST }],
    });
    assert.equal(coreDuring.text, OLD);
    assert.equal(fastResult.generation, 1);
    // 子进程仍在 policy 内等待 policyRelease：健康进程已经完成读写，证明思考不持锁且不依赖墙钟阈值。
    assert.equal(await exists(policyRelease), false, '健康提交完成时子进程 policy 应尚未被释放');
    await fsp.writeFile(policyRelease, 'go', 'utf8');

    const childDone = await child.done;
    assert.equal(childDone.exit.code, 0, childDone.exit.stderr);
    assert.equal(childDone.result?.ok, false);
    assert.equal(childDone.result?.code, 'REVISION_CONFLICT');
    const snap = await store.snapshot();
    assert.equal(snap.generation, 1);
    assert.equal(snap.core.text, FAST);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), FAST);
  });
});

describe('T09/T11 beforeCommit 复核与幂等', () => {
  it('写盘前复核拒绝不改盘；通过后同 op 同 payload 重放不递增代次；异 payload 明确冲突', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-before-commit-');
    const OLD = 'hook-old-core\n';
    const NEW = 'hook-new-core\n';
    const OTHER = 'hook-other-core\n';
    await putCore(root, 'amber', OLD);
    const contexts = [];
    let deny = true;
    let store;
    const beforeCommit = async (ctx) => {
      contexts.push(ctx);
      const core = await store.readCore();
      if (ctx.phase === 'replay') {
        assert.equal(core.text, NEW);
      } else {
        assert.equal(ctx.phase, 'commit');
        assert.equal(core.text, OLD, '复核时正文尚未写入');
        const journalFile = path.join(root, 'journal', ctx.operationId + '.json');
        const stagingDir = path.join(root, 'staging', ctx.operationId);
        assert.equal(await exists(journalFile), false, '写盘前不应落 journal');
        assert.equal(await exists(stagingDir), false, '写盘前不应建 staging');
      }
      if (deny) return { allowed: false, code: 'AUTH_REVOKED', reason: '任期已过' };
      return { allowed: true };
    };
    store = await createFileStore(opts(root, { beforeCommit }));
    const plan = {
      operationId: 'op-hook',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
    };

    const denied = await store.commit(plan).then(() => null, (err) => err);
    assert.ok(denied, '授权撤销应拒绝提交');
    assert.equal(denied.code, 'AUTH_REVOKED');
    assert.equal(denied.details.phase, 'before-commit');
    assert.equal(denied.details.operationId, 'op-hook');
    assert.equal(denied.message, '任期已过');
    assert.equal(contexts.length, 1);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
    assert.equal(await exists(path.join(root, 'journal', 'op-hook.json')), false);
    assert.deepEqual(await fsp.readdir(path.join(root, 'journal')), []);
    let diag = await store.diagnostics();
    assert.equal(diag.coordinator.status, 'idle');
    assert.equal((await store.snapshot()).generation, 0);

    deny = false;
    const res = await store.commit(plan);
    assert.equal(res.operationId, 'op-hook');
    assert.equal(res.generation, 1);
    assert.equal(res.changes.length, 1);
    assert.equal(res.changes[0].beforeRevision, sha(OLD));
    assert.equal(res.changes[0].afterRevision, sha(NEW));
    assert.equal(contexts.length, 2);
    const ctx = contexts[1];
    assert.equal(ctx.phase, 'commit');
    assert.equal(ctx.replay, false);
    assert.equal(ctx.scopeId, 'amber');
    assert.equal(ctx.expectedGeneration, 0);
    assert.equal(ctx.currentGeneration, 0);
    assert.equal(ctx.gatingGeneration, 0);
    assert.equal(ctx.entries.length, 1);
    assert.equal(ctx.entries[0].file, store.coreFile('amber'));
    assert.equal(ctx.entries[0].beforeRevision, sha(OLD));
    assert.equal(ctx.entries[0].afterRevision, sha(NEW));
    assert.equal(ctx.changes[0].text, NEW);
    assert.match(ctx.payloadHash, /^[0-9a-f]{64}$/);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);

    const replay = await store.commit(plan);
    assert.deepEqual(replay, res, '同 op 同 payload 重放应返回原结果');
    assert.equal(contexts.length, 3);
    assert.equal(contexts[2].phase, 'replay');
    assert.equal(contexts[2].replay, true);
    assert.equal((await store.snapshot()).generation, 1, '重放不得再次推进代次');
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
    diag = await store.diagnostics();
    assert.equal(diag.coordinator.status, 'idle');

    const conflict = await store.commit({
      operationId: 'op-hook',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(NEW), text: OTHER }],
    }).then(() => null, (err) => err);
    assert.ok(conflict);
    assert.equal(conflict.code, 'REVISION_CONFLICT');
    assert.equal(conflict.details.txCode, 'OPERATION_CONFLICT');
    assert.equal(conflict.details.reasonCode, 'OPERATION_CONFLICT');
    assert.equal(contexts.length, 3, '异载荷冲突不应进入 beforeCommit 放行');
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
    assert.equal((await store.snapshot()).generation, 1);
  });

  it('实例级 beforeCommit 强制闸门不可被 plan/commitOptions 附加钩子覆盖；两者按序组合执行', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-before-commit-compose-');
    const OLD = 'compose-old-core\n';
    const NEW = 'compose-new-core\n';
    await putCore(root, 'amber', OLD);
    const calls = [];
    let globalAllow = false;
    let extraAllow = false;
    const globalHook = async (ctx) => {
      calls.push('global:' + ctx.phase);
      return globalAllow ? { allowed: true } : { allowed: false, code: 'GLOBAL_DENY', reason: '实例级复核拒绝' };
    };
    const extraHook = async (ctx) => {
      calls.push('extra:' + ctx.phase);
      return extraAllow ? { allowed: true } : { allowed: false, code: 'EXTRA_DENY', reason: '附加钩子拒绝' };
    };
    const store = await createFileStore(opts(root, { beforeCommit: globalHook }));
    const basePlan = {
      operationId: 'op-compose',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
    };
    const expectReason = async () => {
      assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
      assert.equal(await exists(path.join(root, 'journal', 'op-compose.json')), false);
      assert.equal((await store.snapshot()).generation, 0);
    };

    // plan.beforeCommit 允许也不能覆盖实例级 deny。
    let err = await store.commit({ ...basePlan, beforeCommit: extraHook }).then(() => null, (e) => e);
    assert.equal(err?.code, 'GLOBAL_DENY', JSON.stringify(err && { code: err.code, details: err.details }));
    assert.deepEqual(calls, ['global:commit'], '强制钩子必须先执行且拒绝后不进入附加钩子');
    await expectReason();

    // commitOptions.beforeCommit 允许同样不能覆盖实例级 deny。
    calls.length = 0;
    err = await store.commit(basePlan, null, { beforeCommit: extraHook }).then(() => null, (e) => e);
    assert.equal(err?.code, 'GLOBAL_DENY');
    assert.deepEqual(calls, ['global:commit']);
    await expectReason();

    // 实例级放行但附加钩子拒绝：仍必须拒绝。
    globalAllow = true;
    extraAllow = false;
    calls.length = 0;
    err = await store.commit({ ...basePlan, beforeCommit: extraHook }).then(() => null, (e) => e);
    assert.equal(err?.code, 'EXTRA_DENY');
    assert.deepEqual(calls, ['global:commit', 'extra:commit']);
    await expectReason();

    // 两者都放行（经 commitOptions 附加）：按序各执行一次后提交成功。
    extraAllow = true;
    calls.length = 0;
    const res = await store.commit(basePlan, null, { beforeCommit: extraHook });
    assert.equal(res.generation, 1);
    assert.deepEqual(calls, ['global:commit', 'extra:commit']);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
  });
});

describe('T11 fail-closed：协调目录、锁与恢复未完成', () => {
  it('协调目录/状态/回执路径异常时明确失败，正文不变，修复后可写', async (t) => {
    const OLD = 'failclosed-old\n';
    const NEW = 'failclosed-new\n';
    const oldHash = sha(OLD);
    const makePlan = (op) => ({
      operationId: op,
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: oldHash, text: NEW }],
    });
    const coreFile = (root) => path.join(root, 'scopes', 'amber', 'core.md');
    const expectBlocked = async (root, store, op) => {
      const err = await store.commit(makePlan(op)).then(() => null, (e) => e);
      assert.ok(err, '异常协调目录必须拒绝提交');
      assert.equal(err.code, 'TX_COORDINATOR_UNAVAILABLE', JSON.stringify({ code: err.code, message: err.message, details: err.details }));
      assert.equal(await fsp.readFile(coreFile(root), 'utf8'), OLD, '失败时原文必须一字节不动');
      assert.equal(await exists(path.join(root, 'journal', op + '.json')), false, '失败不应落该操作 journal');
      return err;
    };

    // (a) .shiori-tx 被普通文件占用 -> 修复为新建 store 后可写
    {
      const root = await makeTmpRoot(t, 'shiori-t11-txdir-');
      await putCore(root, 'amber', OLD);
      const store = await createFileStore(opts(root));
      const txDir = path.join(root, '.shiori-tx');
      await fsp.rm(txDir, { recursive: true, force: true });
      await fsp.writeFile(txDir, 'occupied by file', 'utf8');
      const err = await expectBlocked(root, store, 'op-txdir-file');
      assert.ok(err.details && typeof err.details.phase === 'string');
      await fsp.rm(txDir, { force: true });
      const repaired = await createFileStore(opts(root));
      const res = await repaired.commit(makePlan('op-txdir-file'));
      assert.equal(res.generation, 1);
      assert.equal(await fsp.readFile(coreFile(root), 'utf8'), NEW);
    }

    // (b) state.json 损坏 -> 恢复原 state 后可写
    {
      const root = await makeTmpRoot(t, 'shiori-t11-state-');
      await putCore(root, 'amber', OLD);
      const store = await createFileStore(opts(root));
      const stateFile = path.join(root, '.shiori-tx', 'state.json');
      const saved = await fsp.readFile(stateFile);
      await fsp.writeFile(stateFile, '{broken-json', 'utf8');
      await expectBlocked(root, store, 'op-state-corrupt');
      await fsp.writeFile(stateFile, saved);
      const res = await store.commit(makePlan('op-state-corrupt'));
      assert.equal(res.generation, 1);
      assert.equal(await fsp.readFile(coreFile(root), 'utf8'), NEW);
    }

    // (c) receipts 目录被文件占用 -> 恢复目录后可写
    {
      const root = await makeTmpRoot(t, 'shiori-t11-receipts-');
      await putCore(root, 'amber', OLD);
      const store = await createFileStore(opts(root));
      const receiptsDir = path.join(root, '.shiori-tx', 'receipts');
      await fsp.rm(receiptsDir, { recursive: true, force: true });
      await fsp.writeFile(receiptsDir, 'not a dir', 'utf8');
      const err = await expectBlocked(root, store, 'op-receipts-dir');
      assert.ok(String(err.details?.phase).length > 0);
      await fsp.rm(receiptsDir, { force: true });
      await fsp.mkdir(receiptsDir, { recursive: true });
      const res = await store.commit(makePlan('op-receipts-dir'));
      assert.equal(res.generation, 1);
      assert.equal(await fsp.readFile(coreFile(root), 'utf8'), NEW);
    }

    // (d) 当前 operationId 的回执路径被目录占用 -> 必须在正文改动前拒绝
    {
      const root = await makeTmpRoot(t, 'shiori-t11-receiptpath-');
      await putCore(root, 'amber', OLD);
      const store = await createFileStore(opts(root));
      const op = 'op-receipt-dir-path';
      const receiptPath = path.join(root, '.shiori-tx', 'receipts', op + '.json');
      await fsp.mkdir(receiptPath, { recursive: true });
      const err = await expectBlocked(root, store, op);
      assert.equal(err.details?.phase, 'receipt-path');
      await fsp.rm(receiptPath, { recursive: true, force: true });
      const res = await store.commit(makePlan(op));
      assert.equal(res.generation, 1);
      assert.equal(await fsp.readFile(coreFile(root), 'utf8'), NEW);
    }
  });

  it('锁文件归属不明与真实子进程持锁超时都拒绝写入，释放后可写', async (t) => {
    const OLD = 'lock-old\n';
    const NEW = 'lock-new\n';
    const plan = {
      operationId: 'op-lock',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
    };
    {
      const root = await makeTmpRoot(t, 'shiori-t11-lockbad-');
      await putCore(root, 'amber', OLD);
      const store = await createFileStore(opts(root, { lockTimeoutMs: 300, retryMs: 25 }));
      const lockFile = path.join(root, '.shiori-lock');
      await fsp.writeFile(lockFile, '{"pid":', 'utf8');
      const err = await store.commit(plan).then(() => null, (e) => e);
      assert.ok(err);
      assert.equal(err.code, 'LOCK_BUSY', JSON.stringify({ code: err.code, message: err.message, details: err.details }));
      assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
      await fsp.rm(lockFile, { force: true });
      assert.equal(await exists(path.join(root, '.shiori-lock.guard')), false, '失败后不应遗留短 I/O guard');
      const res = await store.commit(plan);
      assert.equal(res.generation, 1);
    }
    {
      const root = await makeTmpRoot(t, 'shiori-t11-locklive-');
      const ctrl = await fsp.mkdtemp(path.join(os.tmpdir(), 'shiori-t11-hold-'));
      t.after(() => fsp.rm(ctrl, { recursive: true, force: true }).catch(() => {}));
      await putCore(root, 'amber', OLD);
      const ready = path.join(ctrl, 'held');
      const release = path.join(ctrl, 'release');
      const holder = await startChild(t, 'hold-lock', {
        root, lockTimeoutMs: 10_000, holdMs: 8000, ready, release,
      });
      assert.equal(await waitForFile(ready, 10_000), true, '持锁子进程应就绪');
      const store = await createFileStore(opts(root, { lockTimeoutMs: 250, retryMs: 25 }));
      const err = await store.commit(plan).then(() => null, (e) => e);
      assert.ok(err);
      assert.equal(err.code, 'LOCK_BUSY');
      assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
      assert.equal(await exists(path.join(root, 'journal', 'op-lock.json')), false);
      await fsp.writeFile(release, 'go', 'utf8');
      const heldDone = await holder.done;
      assert.equal(heldDone.exit.code, 0, heldDone.exit.stderr);
      assert.equal(heldDone.result?.ok, true);
      const res = await store.commit(plan);
      assert.equal(res.generation, 1);
      assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
    }
  });

  it('恢复未完成（损坏 journal）阻止一切新写且原文不动；清除后显式 recover 再写', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-t11-recovery-');
    const OLD = 'recovery-old\n';
    const NEW = 'recovery-new\n';
    const plan = {
      operationId: 'op-blocked-commit',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
    };
    await putCore(root, 'amber', OLD);
    const store = await createFileStore(opts(root));
    const corrupt = path.join(root, 'journal', 'corrupted-op.json');
    await fsp.writeFile(corrupt, '{not valid json', 'utf8');
    const firstReport = await store.recover();
    assert.equal(firstReport.healthy, false);
    assert.equal(firstReport.recoveryIncomplete, true);
    const marker = path.join(root, '.shiori-tx', 'recovery-incomplete.json');
    assert.equal(await exists(marker), true, '应留下 recovery-incomplete 标记');
    let diag = await store.diagnostics();
    assert.equal(diag.coordinator.status, 'recovery-incomplete');

    const blocked = await store.commit(plan).then(() => null, (e) => e);
    assert.ok(blocked, '恢复未完成时必须拒绝新写');
    assert.equal(blocked.code, 'INVALID_STATE', JSON.stringify({ code: blocked.code, message: blocked.message, details: blocked.details }));
    assert.equal(blocked.details.recoveryIncomplete, true);
    assert.equal(blocked.details.txCode, 'RECOVERY_INCOMPLETE');
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
    assert.equal(await exists(path.join(root, 'journal', 'op-blocked-commit.json')), false);
    assert.equal(await exists(marker), true);

    await fsp.rm(corrupt, { force: true });
    const cleanupReport = await store.recover();
    assert.equal(cleanupReport.healthy, true);
    assert.equal(cleanupReport.recoveryIncomplete, false);
    assert.equal(await exists(marker), false, '显式恢复成功后应清掉标记');
    diag = await store.diagnostics();
    assert.equal(diag.coordinator.status, 'idle');
    const res = await store.commit(plan);
    assert.equal(res.generation, 1);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
    const afterReport = await store.recover();
    assert.equal(afterReport.healthy, true);
    assert.equal(afterReport.recoveryIncomplete, false);
    assert.equal(afterReport.generation, 1);
  });

  it('外部 markRecoveryIncomplete/残留恢复标记期间新写必拒，只有显式 recover 才清除', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-t11-external-incomplete-');
    const OLD = 'external-incomplete-old\n';
    const NEW = 'external-incomplete-new\n';
    const plan = {
      operationId: 'op-external-incomplete',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
    };
    await putCore(root, 'amber', OLD);
    const store = await createFileStore(opts(root));
    await store.coordinator.markRecoveryIncomplete({ reason: 'external-recovery-incomplete' });
    const marker = path.join(root, '.shiori-tx', 'recovery-incomplete.json');
    assert.equal(await exists(marker), true);
    const err = await store.commit(plan).then(() => null, (e) => e);
    assert.ok(err, '恢复未完成期间必须拒绝新写');
    assert.equal(err.code, 'RECOVERY_INCOMPLETE', JSON.stringify({ code: err.code, message: err.message, details: err.details }));
    assert.equal(err.details?.recoveryIncomplete, true);
    assert.equal(err.details?.txCode, 'RECOVERY_INCOMPLETE');
    assert.equal(err.details?.phase, 'pre-write');
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
    assert.equal(await exists(path.join(root, 'journal', plan.operationId + '.json')), false);
    assert.equal(await exists(marker), true, '被拒写入不得清除恢复标记');
    assert.equal((await store.diagnostics()).coordinator.status, 'recovery-incomplete');
    const report = await store.recover();
    assert.equal(report.healthy, true);
    assert.equal(report.recoveryIncomplete, false);
    assert.equal(await exists(marker), false);
    const res = await store.commit(plan);
    assert.equal(res.generation, 1);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
  });

  it('锁内路径归一化：Junction 别名下的 withLock/holdsLock/inspectExternalHolder 与物理根同一身份', async (t) => {
    const { withLock, holdsLock, inspectExternalHolder } = await import('../../src/storage/lockfile.mjs');
    const base = await makeTmpRoot(t, 'shiori-t11-lock-alias-');
    const physical = path.join(base, 'physical');
    const alias = path.join(base, 'alias-junction');
    await fsp.mkdir(physical, { recursive: true });
    await fsp.symlink(physical, alias, 'junction');
    await withLock(alias, { timeoutMs: 2000, retryMs: 20 }, async () => {
      assert.equal(holdsLock(alias), true);
      assert.equal(holdsLock(physical), true, '别名持锁时物理根必须视为同一持有者');
      const holder = await inspectExternalHolder(physical);
      assert.equal(holder.held, true);
      assert.equal(holder.owner?.pid, process.pid);
      const nested = await withLock(physical, { timeoutMs: 500, retryMs: 20 }, async () => 'reentrant');
      assert.equal(nested, 'reentrant', '同一物理根的别名重入必须直接复用当前锁');
    });
    assert.equal(holdsLock(physical), false);
    assert.equal(holdsLock(alias), false);
  });

  it('.shiori-tx 被指向另一个合法协调目录的 Junction 占用时仍 fail-closed', async (t) => {
    const base = await makeTmpRoot(t, 'shiori-t11-tx-junction-');
    const external = path.join(base, 'external');
    const victim = path.join(base, 'victim');
    await fsp.mkdir(external, { recursive: true });
    await fsp.mkdir(victim, { recursive: true });
    await putCore(external, 'amber', 'external-core\n');
    await putCore(victim, 'amber', 'victim-old\n');
    await createFileStore(opts(external));
    await fsp.rm(path.join(victim, '.shiori-tx'), { recursive: true, force: true });
    await fsp.symlink(path.join(external, '.shiori-tx'), path.join(victim, '.shiori-tx'), 'junction');
    const err = await createFileStore(opts(victim)).then(() => null, (e) => e);
    assert.ok(err, '协调目录为 Junction 必须拒绝打开');
    assert.equal(err.code, 'TX_COORDINATOR_UNAVAILABLE', JSON.stringify({ code: err.code, message: err.message, details: err.details }));
    assert.equal(await fsp.readFile(path.join(victim, 'scopes', 'amber', 'core.md'), 'utf8'), 'victim-old\n');
    const extState = JSON.parse(await fsp.readFile(path.join(external, '.shiori-tx', 'state.json'), 'utf8'));
    assert.equal(extState.status, 'idle');
    assert.equal(extState.seq, 0, '不得通过别名改动外部协调状态');
    assert.equal(await exists(path.join(external, 'journal', 'op-victim.json')), false);
  });

  it('aborted-incomplete 产生的恢复标记不得被 commit 隐式清除，必须显式 recover', async (t) => {
    const OLD = 'aborted-incomplete-old\n';
    const NEW = 'aborted-incomplete-new\n';
    const shapes = [
      { name: 'aborted-reason', reason: 'aborted-incomplete' },
      { name: 'reconcile-reason-with-aborted-op', reason: 'reconcile-blocked' },
    ];
    for (const shape of shapes) {
      const root = await makeTmpRoot(t, 'shiori-t11-aborted-incomplete-');
      await putCore(root, 'amber', OLD);
      const store = await createFileStore(opts(root));
      await store.coordinator.markRecoveryIncomplete({
        reason: shape.reason,
        operations: [{ operationId: 'op-aborted-incomplete', phase: 'aborted', action: 'aborted-incomplete' }],
      });
      const marker = path.join(root, '.shiori-tx', 'recovery-incomplete.json');
      const plan = {
        operationId: 'op-after-aborted-incomplete',
        expectedGeneration: 0,
        changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
      };
      const err = await store.commit(plan).then(() => null, (e) => e);
      assert.ok(err, shape.name + ': aborted-incomplete 闸门必须阻止写入');
      assert.equal(err.code, 'RECOVERY_INCOMPLETE', JSON.stringify({ shape: shape.name, code: err.code, details: err.details }));
      assert.equal(err.details?.recoveryIncomplete, true);
      assert.equal(err.details?.phase, 'pre-write');
      assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
      assert.equal(await exists(path.join(root, 'journal', plan.operationId + '.json')), false);
      assert.equal(await exists(marker), true, shape.name + ': 被拒写入不得清除标记');
      assert.equal((await store.diagnostics()).coordinator.status, 'recovery-incomplete');
      const report = await store.recover();
      assert.equal(report.healthy, true, shape.name + ': 显式 recover 后应解闸');
      assert.equal(report.recoveryIncomplete, false);
      assert.equal(await exists(marker), false);
      const res = await store.commit(plan);
      assert.equal(res.generation, 1);
      assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
    }
  });

  it('真实崩溃恢复产生 aborted-incomplete：闸门保持到显式 recover，commit 不得清理标记', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-t11-real-aborted-incomplete-');
    const OLD_CORE = 'real-aborted-old-core\n';
    const NEW_CORE = 'real-aborted-new-core\n';
    const FINAL_CORE = 'real-aborted-final-core\n';
    const OLD_A = rawTopic('a', 'real-aborted-old-body', 'Old A', 'old-a');
    const NEW_A = rawTopic('a', 'real-aborted-new-body', 'New A', 'new-a');
    await putCore(root, 'amber', OLD_CORE);
    const topicFile = path.join(root, 'scopes', 'amber', 'topics', 'a.md');
    await fsp.mkdir(path.dirname(topicFile), { recursive: true });
    await fsp.writeFile(topicFile, OLD_A, 'utf8');
    const opId = 'op-real-aborted-incomplete';
    const crashedPlan = {
      operationId: opId,
      expectedGeneration: 0,
      changes: [
        { kind: 'core', expectedRevision: sha(OLD_CORE), text: NEW_CORE },
        { kind: 'topic', key: 'a', expectedRevision: sha(OLD_A), text: NEW_A },
      ],
    };
    const child = await startChild(t, 'commit', {
      root, lockTimeoutMs: 6000, faultAfter: 'first-rename', plan: crashedPlan,
    });
    const crashed = await child.done;
    assert.ok(crashed.exit.code !== 0 || crashed.exit.signal, '子进程应在 first-rename 被强杀');
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW_CORE);
    assert.equal(await fsp.readFile(topicFile, 'utf8'), OLD_A);
    // 删除第二项 staging，制造无法补完的恢复：回滚第一项后应报告 aborted-incomplete。
    await fsp.rm(path.join(root, 'staging', opId, 'after-1.bin'), { force: true });
    const store = await createFileStore(opts(root));
    const first = await store.recover();
    assert.equal(first.healthy, false, 'aborted-incomplete 必须保持 unhealthy');
    assert.equal(first.recoveryIncomplete, true);
    assert.ok(first.operations.some((op) => op.operationId === opId && op.action === 'aborted-incomplete'), JSON.stringify(first));
    const marker = path.join(root, '.shiori-tx', 'recovery-incomplete.json');
    assert.equal(await exists(marker), true);
    const markerBody = JSON.parse(await fsp.readFile(marker, 'utf8'));
    assert.equal(markerBody.reason, 'aborted-incomplete', JSON.stringify(markerBody));
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD_CORE, '已应用的 core 必须回滚');
    assert.equal(await fsp.readFile(topicFile, 'utf8'), OLD_A);
    assert.equal((await store.diagnostics()).coordinator.status, 'recovery-incomplete');

    const nextPlan = {
      operationId: 'op-after-real-aborted-incomplete',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD_CORE), text: FINAL_CORE }],
    };
    const err = await store.commit(nextPlan).then(() => null, (e) => e);
    assert.ok(err, 'aborted-incomplete 闸门必须阻止新写');
    assert.equal(err.code, 'RECOVERY_INCOMPLETE', JSON.stringify({ code: err.code, details: err.details }));
    assert.equal(err.details?.recoveryIncomplete, true);
    assert.equal(err.details?.markerReason, 'aborted-incomplete');
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD_CORE);
    assert.equal(await fsp.readFile(topicFile, 'utf8'), OLD_A);
    assert.equal(await exists(path.join(root, 'journal', nextPlan.operationId + '.json')), false);
    assert.equal(await exists(marker), true, 'commit 被拒后必须保留恢复标记');
    const stateAfterReject = await store.coordinator.readState();
    assert.equal(stateAfterReject.status, 'recovery-incomplete');

    const second = await store.recover();
    assert.equal(second.healthy, true, JSON.stringify(second));
    assert.equal(second.recoveryIncomplete, false);
    assert.equal(await exists(marker), false, '只有显式 recover 成功才清除标记');
    const res = await store.commit(nextPlan);
    assert.equal(res.generation, 1);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), FINAL_CORE);
  });

  it('只读在 idle + 残留恢复标记下不清标记不隐式恢复；新写直拒，显式 recover 才解闸', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-t11-idle-marker-');
    const OLD = 'idle-marker-old\n';
    const NEW = 'idle-marker-new\n';
    await putCore(root, 'amber', OLD);
    const store = await createFileStore(opts(root));
    const marker = path.join(root, '.shiori-tx', 'recovery-incomplete.json');
    await fsp.writeFile(marker, JSON.stringify({ reason: 'external-recovery-incomplete', at: new Date().toISOString() }), 'utf8');
    const before = await store.coordinator.readState();
    assert.equal(before.status, 'idle');
    assert.equal(before.seq, 0);

    const core = await store.readCore();
    assert.equal(core.text, OLD);
    const snap = await store.snapshot({ includeGroups: true });
    assert.equal(snap.generation, 0);
    assert.equal(snap.core.text, OLD);
    assert.equal(await exists(marker), true, '只读操作绝不能清除 recovery-incomplete 标记');
    const afterRead = await store.coordinator.readState();
    assert.equal(afterRead.status, 'idle', '只读不得隐式触发 recover 改写协调状态');
    assert.equal(afterRead.seq, before.seq, '只读不得推进协调状态 seq');

    const plan = {
      operationId: 'op-idle-marker',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
    };
    const err = await store.commit(plan).then(() => null, (e) => e);
    assert.ok(err);
    assert.equal(err.code, 'RECOVERY_INCOMPLETE', JSON.stringify({ code: err.code, details: err.details }));
    assert.equal(err.details?.phase, 'pre-write');
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), OLD);
    assert.equal(await exists(path.join(root, 'journal', plan.operationId + '.json')), false);
    assert.equal(await exists(marker), true, '被拒写入不得清除标记');
    assert.equal((await store.diagnostics()).coordinator.status, 'idle');

    const report = await store.recover();
    assert.equal(report.healthy, true);
    assert.equal(report.recoveryIncomplete, false);
    assert.equal(await exists(marker), false);
    const res = await store.commit(plan);
    assert.equal(res.generation, 1);
    assert.equal(await fsp.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), NEW);
  });

  it('只读遇非稳定状态只等待并超时，不隐式 recover/不改协调态', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-t11-read-no-side-effect-');
    const OLD = 'read-no-side-effect-old\n';
    await putCore(root, 'amber', OLD);
    const store = await createFileStore(opts(root, { lockTimeoutMs: 120, retryMs: 15 }));
    const before = await store.coordinator.readState();
    await store.coordinator.beginCommit({ operationId: 'op-read-wait', scopeId: 'amber' });
    const during = await store.coordinator.readState();
    assert.equal(during.status, 'committing');
    assert.equal(during.seq, before.seq + 1);
    const readErr = await store.readCore().then(() => null, (e) => e);
    assert.ok(readErr, '协调状态非稳定时只读应等待超时');
    assert.equal(readErr.code, 'LOCK_BUSY', JSON.stringify({ code: readErr.code, details: readErr.details }));
    assert.equal(readErr.details?.phase, 'read-wait');
    const after = await store.coordinator.readState();
    assert.equal(after.status, 'committing', '只读不得隐式恢复或改写成 idle');
    assert.equal(after.seq, during.seq, '只读不得推进协调 seq');
    assert.equal(await exists(path.join(root, 'journal', 'op-read-wait.json')), false);
    await store.coordinator.finishIdle({});
    const core = await store.readCore();
    assert.equal(core.text, OLD);
  });

  it('单次正常 commit 只探测回执路径一次且不全量同步回执；提交重放只同步当前操作', async (t) => {
    const root = await makeTmpRoot(t, 'shiori-t11-probe-count-');
    const OLD = 'probe-count-old\n';
    const NEW = 'probe-count-new\n';
    await putCore(root, 'amber', OLD);
    const store = await createFileStore(opts(root));
    let probes = 0;
    let syncs = 0;
    const origProbe = store.coordinator.probeReceipts.bind(store.coordinator);
    const origSync = store.coordinator.syncReceiptForJournal.bind(store.coordinator);
    store.coordinator.probeReceipts = async (...args) => { probes += 1; return origProbe(...args); };
    store.coordinator.syncReceiptForJournal = async (...args) => { syncs += 1; return origSync(...args); };
    const plan = {
      operationId: 'op-probe-count',
      expectedGeneration: 0,
      changes: [{ kind: 'core', expectedRevision: sha(OLD), text: NEW }],
    };
    const res = await store.commit(plan);
    assert.equal(res.generation, 1);
    assert.equal(probes, 1, '正常新提交只应探测一次回执目录');
    assert.equal(syncs, 0, '正常新提交不应全量扫描同步全部历史回执');
    probes = 0;
    syncs = 0;
    const replay = await store.commit(plan);
    assert.deepEqual(replay, res);
    assert.equal(probes, 1, '幂等重放只探测一次自身回执路径');
    assert.equal(syncs, 1, '幂等重放只同步当前 operationId 的回执');
  });
});

describe('T12 五个持久断点强杀与连续两次恢复幂等', () => {
  const OLD_CORE = 't12-old-core\n';
  const NEW_CORE = 't12-new-core\n';
  const OLD_A = rawTopic('a', 'old-a-body', 'Old A', 'old-a-summary');
  const OLD_B = rawTopic('b', 'old-b-body', 'Old B', 'old-b-summary');
  const NEW_A = rawTopic('a', 'new-a-body', 'New A', 'new-a-summary');
  const NEW_B = rawTopic('b', 'new-b-body', 'New B', 'new-b-summary');
  const oldHashes = [sha(OLD_CORE), sha(OLD_A), sha(OLD_B)];
  const newHashes = [sha(NEW_CORE), sha(NEW_A), sha(NEW_B)];
  const faults = ['prepare', 'first-rename', 'generation', 'committed', 'before-receipt'];

  for (const fault of faults) {
    it('fault=' + fault + '：强杀后连续两次 recover，只出现完整旧版或完整新版且回执/日志/正文一致', async (t) => {
      const root = await makeTmpRoot(t, 'shiori-t12-' + fault + '-');
      await putCore(root, 'amber', OLD_CORE);
      const topicsDir = path.join(root, 'scopes', 'amber', 'topics');
      await fsp.mkdir(topicsDir, { recursive: true });
      await fsp.writeFile(path.join(topicsDir, 'a.md'), OLD_A, 'utf8');
      await fsp.writeFile(path.join(topicsDir, 'b.md'), OLD_B, 'utf8');
      const store = await createFileStore(opts(root));
      const before = await readDisk(root);
      assert.deepEqual(before, { core: OLD_CORE, a: OLD_A, b: OLD_B, generation: null });

      const opId = 't12-' + fault;
      const plan = {
        operationId: opId,
        expectedGeneration: 0,
        changes: [
          { kind: 'core', expectedRevision: sha(OLD_CORE), text: NEW_CORE },
          { kind: 'topic', key: 'a', expectedRevision: sha(OLD_A), text: NEW_A },
          { kind: 'topic', key: 'b', expectedRevision: sha(OLD_B), text: NEW_B },
        ],
      };
      const child = await startChild(t, 'commit', {
        root, lockTimeoutMs: 6000, faultAfter: fault, plan,
      });
      const crashed = await child.done;
      assert.ok(crashed.exit.code !== 0 || crashed.exit.signal, '进程应在断点被强杀');
      assert.equal(crashed.result, null, '强杀断点不应写回执结果文件');

      const atCrash = await readDisk(root);
      const journalFile = path.join(root, 'journal', opId + '.json');
      const journalAtCrash = JSON.parse(await fsp.readFile(journalFile, 'utf8'));
      const receiptFile = path.join(root, '.shiori-tx', 'receipts', opId + '.json');
      assert.equal(await exists(receiptFile), false, '回执在断点应尚未写出');

      if (fault === 'prepare') {
        assert.deepEqual(atCrash, { core: OLD_CORE, a: OLD_A, b: OLD_B, generation: 0 });
        assert.equal(journalAtCrash.phase, 'prepared');
      } else if (fault === 'first-rename') {
        assert.deepEqual(atCrash, { core: NEW_CORE, a: OLD_A, b: OLD_B, generation: 0 });
        assert.equal(journalAtCrash.phase, 'committing');
      } else if (fault === 'committed') {
        assert.deepEqual(atCrash, { core: NEW_CORE, a: NEW_A, b: NEW_B, generation: 0 });
        assert.equal(journalAtCrash.phase, 'committed');
        assert.equal(journalAtCrash.result.generation, 1);
      } else {
        // generation（代次已更新）与 before-receipt（回执前）都已写完全部正文与代次。
        assert.deepEqual(atCrash, { core: NEW_CORE, a: NEW_A, b: NEW_B, generation: 1 });
        assert.equal(journalAtCrash.phase, 'committed');
        assert.equal(journalAtCrash.result.generation, 1);
      }

      // 连续两次 recover：第一次完成/补偿并补回执，第二次必须无副作用且幂等。
      const rec1 = await store.recover();
      assert.equal(rec1.healthy, true, JSON.stringify(rec1));
      assert.equal(rec1.recoveryIncomplete, false);
      const afterRec1 = await readDisk(root);
      const expectNew = fault !== 'prepare';
      const expectedDisk = expectNew
        ? { core: NEW_CORE, a: NEW_A, b: NEW_B, generation: 1 }
        : { core: OLD_CORE, a: OLD_A, b: OLD_B, generation: 0 };
      assert.deepEqual(afterRec1, expectedDisk, '恢复后只能出现完整旧版或完整新版');
      assert.equal(rec1.generation, expectNew ? 1 : 0);
      if (!expectNew) {
        assert.ok(rec1.operations.some((op) => op.operationId === opId && op.action === 'aborted-clean'));
      }

      const rec2 = await store.recover();
      assert.equal(rec2.healthy, true);
      assert.equal(rec2.recoveryIncomplete, false);
      assert.equal(rec2.generation, rec1.generation);
      assert.deepEqual(rec2.operations ?? [], [], '第二次恢复不应再有需要修改的操作');
      assert.equal(Boolean(rec2.pointerAdvanced), false, '第二次恢复不应再推进指针');
      const afterRec2 = await readDisk(root);
      assert.deepEqual(afterRec2, afterRec1, '第二次恢复必须逐字节幂等');
      assert.equal(await exists(receiptFile), true, '恢复后必须补齐回执');
      assert.deepEqual(await fsp.readdir(path.join(root, 'staging')), [], '恢复后不应残留 staging');

      // 正文、索引投影、日志与回执一致性。
      const snap = await store.snapshot({ includeGroups: true });
      assert.equal(snap.generation, rec1.generation);
      if (expectNew) {
        assert.equal(await store.readCore().then((c) => c.text), NEW_CORE);
        assert.equal((await store.readTopic('a')).body, 'new-a-body');
        assert.equal((await store.readTopic('a')).summary, 'new-a-summary');
        assert.equal((await store.readTopic('b')).body, 'new-b-body');
        assert.deepEqual(snap.topics.map((row) => row.key), ['a', 'b']);
        assert.deepEqual(snap.topics.map((row) => row.body), ['new-a-body', 'new-b-body']);
        assert.deepEqual(snap.topics.map((row) => row.revision), [newHashes[1], newHashes[2]]);
        assert.equal(snap.core.text, NEW_CORE);
        assert.equal(snap.core.revision, newHashes[0]);
      } else {
        assert.equal(await store.readCore().then((c) => c.text), OLD_CORE);
        assert.equal((await store.readTopic('a')).body, 'old-a-body');
        assert.equal((await store.readTopic('b')).body, 'old-b-body');
        assert.deepEqual(snap.topics.map((row) => row.key), ['a', 'b']);
        assert.deepEqual(snap.topics.map((row) => row.body), ['old-a-body', 'old-b-body']);
        assert.deepEqual(snap.topics.map((row) => row.revision), [oldHashes[1], oldHashes[2]]);
        assert.equal(snap.core.text, OLD_CORE);
      }
      const projected = stubRenderL1({ coreText: snap.core.text, topics: snap.topics });
      assert.equal(projected.text.includes('new-a-summary'), expectNew);
      assert.equal(projected.text.includes('new-b-summary'), expectNew);

      const journalAfter = JSON.parse(await fsp.readFile(journalFile, 'utf8'));
      const receiptAfter = JSON.parse(await fsp.readFile(receiptFile, 'utf8'));
      assert.equal(receiptAfter.status, expectNew ? 'committed' : 'aborted');
      assert.equal(journalAfter.phase, expectNew ? 'committed' : 'aborted');
      if (!expectNew) {
        assert.equal(journalAfter.abortedReason, 'recovered-before-apply');
        assert.equal(journalAfter.result, undefined);
        assert.equal(receiptAfter.generation, null);
        assert.equal(receiptAfter.result, null);
      } else {
        assert.equal(journalAfter.result.generation, 1);
        assert.equal(receiptAfter.generation, 1);
        assert.deepEqual(receiptAfter.result, journalAfter.result);
      }
      assert.equal(receiptAfter.changes.length, 3);
      for (let i = 0; i < 3; i += 1) {
        assert.equal(receiptAfter.changes[i].beforeRevision, oldHashes[i]);
        assert.equal(receiptAfter.changes[i].afterRevision, newHashes[i]);
      }

      const inspected = await store.inspectOperation(opId);
      assert.equal(inspected.status, expectNew ? 'committed' : 'aborted');
      assert.equal(inspected.receipt.status, receiptAfter.status);
      assert.equal(inspected.phase, expectNew ? 'committed' : 'aborted');
      assert.equal(inspected.generation, expectNew ? 1 : null);
      assert.equal(inspected.receipt.generation, receiptAfter.generation);
      assert.equal(inspected.changes.length, 3);
      assert.equal(inspected.receipt.changes.length, 3);
      for (let i = 0; i < 3; i += 1) {
        assert.equal(inspected.changes[i].afterRevision, newHashes[i]);
        assert.equal(inspected.receipt.changes[i].afterRevision, newHashes[i]);
      }
      if (expectNew) {
        assert.deepEqual(inspected.result, journalAfter.result);
        assert.equal(inspected.result.operationId, opId);
      } else {
        assert.equal(inspected.result, null);
      }
      const diag = await store.diagnostics();
      assert.equal(diag.coordinator.status, 'idle');
      assert.equal(diag.generation, expectNew ? 1 : 0);

      // 重放验证：已确认提交不重复副作用；aborted 操作按既有契约可同 op 重试一次且只产生一代。
      let replayInfo = 'aborted-not-replayed';
      if (expectNew) {
        const replay = await store.commit(plan);
        assert.deepEqual(replay, inspected.result);
        assert.deepEqual(await readDisk(root), afterRec2, 'committed 重放不得改盘或递增代次');
        assert.deepEqual(await store.commit(plan), inspected.result);
        assert.deepEqual(await readDisk(root), afterRec2);
        assert.equal((await store.snapshot()).generation, 1);
        assert.deepEqual(await fsp.readFile(receiptFile), Buffer.from(JSON.stringify(receiptAfter, null, 2), 'utf8'));
        replayInfo = 'committed-replay-same-result-gen1';
      } else {
        const retried = await store.commit(plan);
        assert.equal(retried.generation, 1);
        const retriedDisk = await readDisk(root);
        assert.deepEqual(retriedDisk, { core: NEW_CORE, a: NEW_A, b: NEW_B, generation: 1 });
        const again = await store.commit(plan);
        assert.deepEqual(again, retried);
        assert.deepEqual(await readDisk(root), retriedDisk);
        assert.equal((await store.snapshot()).generation, 1);
        const retriedInspect = await store.inspectOperation(opId);
        assert.equal(retriedInspect.status, 'committed');
        assert.equal(retriedInspect.generation, 1);
        replayInfo = 'aborted-retry-once-gen1-then-replay-stable';
      }

      const summary = {
        fault,
        beforeCrash: { core: 'old', a: 'old', b: 'old', generation: before.generation },
        atCrash: {
          core: atCrash.core === OLD_CORE ? 'old' : atCrash.core === NEW_CORE ? 'new' : 'other',
          a: atCrash.a === OLD_A ? 'old' : atCrash.a === NEW_A ? 'new' : 'other',
          b: atCrash.b === OLD_B ? 'old' : atCrash.b === NEW_B ? 'new' : 'other',
          pointerGeneration: atCrash.generation,
          journalPhase: journalAtCrash.phase,
          receiptWritten: false,
        },
        afterRecover1: {
          healthy: rec1.healthy,
          generation: rec1.generation,
          core: afterRec1.core === OLD_CORE ? 'old' : 'new',
          a: afterRec1.a === OLD_A ? 'old' : 'new',
          b: afterRec1.b === OLD_B ? 'old' : 'new',
          pointerGeneration: afterRec1.generation,
          journalPhase: journalAfter.phase,
          receiptStatus: receiptAfter.status,
          inspectStatus: inspected.status,
          replay: replayInfo,
        },
        afterRecover2: {
          healthy: rec2.healthy,
          generation: rec2.generation,
          operations: rec2.operations?.length ?? 0,
          pointerAdvanced: Boolean(rec2.pointerAdvanced),
          bytesIdentical: true,
        },
      };
      console.log('T12_SUMMARY ' + JSON.stringify(summary));
      t.diagnostic('T12 ' + JSON.stringify(summary));
    });
  }
});

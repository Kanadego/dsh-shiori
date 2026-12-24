// Shiori 0.7-05（T20/T21）· 后台任务租约存储测试
// 覆盖：规范 taskId、物理根归一（含 Junction 别名共享）、真实多子进程同任务争抢与跨范围并行、
// 短期续约/到期接管/旧任期全面失效、提交确认幂等与冲突、未确认提交的接管重算恢复、
// 以及损坏账本/符号链接/越根/不可写/时钟异常 fail-closed。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import {
  DEFAULT_LEASE_TTL_MS,
  LEASE_LOST,
  LEASE_STATUSES,
  LEASE_UNAVAILABLE,
  OPERATION_CONFLICT,
  STALE_TERM,
  TASK_LEASE_DIR_NAME,
  TASK_LEASE_STATE_FILE,
  TASK_TYPES,
  TIMELINE_TYPES,
  buildTaskKey,
  createTaskLeaseStore,
} from '../../src/storage/task-lease-store.mjs';
import { StorageError } from '../../src/storage/errors.mjs';
import { sha256Buffer } from '../../src/storage/fsutil.mjs';

const MODULE_URL = new URL('../../src/storage/task-lease-store.mjs', import.meta.url).href;
const LOCKFILE_URL = new URL('../../src/storage/lockfile.mjs', import.meta.url).href;
const FSUTIL_URL = new URL('../../src/storage/fsutil.mjs', import.meta.url).href;
const NL = String.fromCharCode(10);

async function makeRoot(t, prefix) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }).catch(() => {});
  });
  return root;
}

async function makeAliasRoot(t) {
  const base = await makeRoot(t, 'tl-alias-base-');
  const physical = path.join(base, 'library-physical');
  await fsp.mkdir(physical, { recursive: true });
  const alias = path.join(base, 'library-alias-junction');
  await fsp.symlink(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
  return { base, physical, alias };
}

function sha256Text(text) {
  return sha256Buffer(Buffer.from(text, 'utf8'));
}
function instanceDigest(instanceId) {
  return sha256Text('shiori-instance:' + instanceId);
}
function effectDigestFor(taskId, value) {
  return sha256Buffer(Buffer.from(JSON.stringify({ taskId, value }), 'utf8'));
}
function iso(ms) {
  return new Date(ms).toISOString();
}
function expectCode(code, extra) {
  return (err) => {
    assert.ok(err instanceof StorageError, 'expected StorageError(' + code + '), got: ' + (err && err.stack ? err.stack : String(err)));
    assert.equal(err.code, code);
    if (extra) extra(err);
    return true;
  };
}
function expectInvalidInput() {
  return (err) => {
    assert.ok(err instanceof StorageError, 'expected StorageError INVALID_INPUT, got: ' + String(err));
    assert.equal(err.code, 'INVALID_INPUT');
    return true;
  };
}
async function readJsonFile(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}
async function waitForFile(file, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(file)) return;
    if (Date.now() > deadline) throw new Error('waitForFile timeout: ' + file);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const CHILD_PROGRAM = `
const job = JSON.parse(process.argv[1]);
const fs = await import('node:fs');
const mod = await import(job.moduleUrl);
const NL = String.fromCharCode(10);
let clock = job.nowMs ?? Date.now();
const store = mod.createTaskLeaseStore({
  dataRoot: job.dataRoot,
  now: () => clock,
  lockTimeoutMs: job.lockTimeoutMs ?? 10000,
  lockRetryMs: job.lockRetryMs ?? 20,
});
const out = { results: [], pid: process.pid };
const save = () => fs.writeFileSync(job.resultFile, JSON.stringify(out));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for (const step of job.steps) {
  if (step.do === 'op') {
    if (step.atMs !== undefined) clock = step.atMs;
    try {
      const value = await store[step.method](step.args);
      out.results.push({ ok: true, method: step.method, value });
    } catch (err) {
      out.results.push({
        ok: false,
        method: step.method,
        name: err?.name ?? null,
        code: err?.code ?? null,
        message: err?.message ?? String(err),
        details: err?.details ?? null,
      });
    }
    save();
  } else if (step.do === 'ready') {
    if (step.atMs !== undefined) clock = step.atMs;
    fs.writeFileSync(step.file, JSON.stringify({ pid: process.pid, clock }));
  } else if (step.do === 'waitFile') {
    const deadline = Date.now() + (step.timeoutMs ?? 20000);
    while (!fs.existsSync(step.file)) {
      if (Date.now() > deadline) {
        out.timeout = step.file;
        save();
        process.exit(9);
      }
      await sleep(10);
    }
  } else if (step.do === 'setClock') {
    clock = step.atMs;
  } else if (step.do === 'bizWrite') {
    if (step.atMs !== undefined) clock = step.atMs;
    const lockMod = await import(job.lockfileUrl);
    const fsMod = await import(job.fsutilUrl);
    const attemptLine = (result, code) => JSON.stringify({
      instanceId: step.instanceId,
      term: step.term,
      at: new Date(clock).toISOString(),
      value: step.value,
      result,
      code: code ?? null,
    }) + NL;
    try {
      let digest = null;
      await lockMod.withLock(job.dataRoot, { timeoutMs: 15000, retryMs: 20 }, async () => {
        await store.assertTermActive({ taskId: step.taskId, instanceId: step.instanceId, term: step.term });
        digest = fsMod.sha256Buffer(Buffer.from(JSON.stringify({ taskId: step.taskId, value: step.value }), 'utf8'));
        const effect = {
          taskId: step.taskId,
          value: step.value,
          appliedBy: step.instanceId,
          term: step.term,
          at: new Date(clock).toISOString(),
        };
        await fsMod.atomicReplace(step.effectFile, Buffer.from(JSON.stringify(effect, null, 2) + NL, 'utf8'));
      });
      out.results.push({ ok: true, method: 'bizWrite', value: { rejected: false, digest } });
      fs.appendFileSync(step.logFile, attemptLine('written', null));
    } catch (err) {
      out.results.push({
        ok: false,
        method: 'bizWrite',
        name: err?.name ?? null,
        code: err?.code ?? null,
        message: err?.message ?? String(err),
        details: err?.details ?? null,
      });
      fs.appendFileSync(step.logFile, attemptLine('rejected', err?.code ?? null));
    }
    save();
  } else if (step.do === 'exit') {
    process.exit(step.code ?? 0);
  } else if (step.do === 'sleep') {
    await sleep(step.ms);
  } else {
    throw new Error('unknown step: ' + step.do);
  }
}
`;

function spawnChild(job) {
  const payload = JSON.stringify({ ...job, moduleUrl: MODULE_URL, lockfileUrl: LOCKFILE_URL, fsutilUrl: FSUTIL_URL });
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_PROGRAM, payload], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('child timeout; stderr=' + stderr));
    }, 60000);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
  });
  return { child, done };
}

async function runChild(job) {
  const { done } = spawnChild(job);
  const exit = await done;
  if (exit.code !== 0) {
    throw new Error('child exit ' + exit.code + ' signal=' + exit.signal + ' stderr=' + exit.stderr + ' stdout=' + exit.stdout);
  }
  return readJsonFile(job.resultFile);
}

function makeTask(overrides = {}) {
  return buildTaskKey({ libraryId: 'lib-main', scopeId: 'amber', taskType: 'organize', windowKey: 'window-1', ...overrides });
}

// ---------------------------------------------------------------------------
describe('buildTaskKey 与任务类型常量', () => {
  it('常量口径：TASK_TYPES 冻结且恰为四类任务，错误码与状态集稳定', () => {
    assert.deepEqual([...TASK_TYPES], ['organize', 'forgetting', 'temperature', 'index-rebuild']);
    assert.equal(Object.isFrozen(TASK_TYPES), true);
    assert.throws(() => { TASK_TYPES.push('unknown'); }, TypeError);
    assert.deepEqual([...LEASE_STATUSES], ['active', 'completed', 'released']);
    assert.deepEqual([...TIMELINE_TYPES], ['acquired', 'renewed', 'takeover', 'committed', 'released']);
    assert.equal(STALE_TERM, 'STALE_TERM');
    assert.equal(LEASE_LOST, 'LEASE_LOST');
    assert.equal(LEASE_UNAVAILABLE, 'LEASE_UNAVAILABLE');
    assert.equal(OPERATION_CONFLICT, 'OPERATION_CONFLICT');
    assert.equal(TASK_LEASE_DIR_NAME, '.shiori-bg-leases');
    assert.equal(TASK_LEASE_STATE_FILE, 'state.json');
    assert.equal(DEFAULT_LEASE_TTL_MS > 0, true);
  });

  it('确定性派生：同输入恒等，各维度互异；dataRoot 归一覆盖大小写/尾分隔符/Junction 别名', async (t) => {
    const { physical, alias } = await makeAliasRoot(t);
    const base = { scopeId: 'amber', taskType: 'organize', windowKey: 'window-2026-12-24T15' };
    const k1 = buildTaskKey({ libraryId: 'lib-amber', ...base });
    const k2 = buildTaskKey({ libraryId: 'lib-amber', ...base });
    assert.equal(k1, k2);
    assert.match(k1, /^tl-[0-9a-f]{64}$/);
    const variants = [
      buildTaskKey({ libraryId: 'lib-other', ...base }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, scopeId: 'blue' }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, scopeId: 'global' }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, taskType: 'forgetting' }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, taskType: 'temperature' }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, taskType: 'index-rebuild' }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, windowKey: 'window-2026-12-24T16' }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, windowKey: 7 }),
      buildTaskKey({ libraryId: 'lib-amber', ...base, windowKey: '7' }),
    ];
    assert.equal(new Set([k1, ...variants]).size, variants.length + 1);
    const byRoot = buildTaskKey({ dataRoot: physical, ...base });
    assert.match(byRoot, /^tl-[0-9a-f]{64}$/);
    assert.equal(buildTaskKey({ dataRoot: physical + path.sep, ...base }), byRoot);
    assert.equal(buildTaskKey({ dataRoot: alias, ...base }), byRoot, 'Junction 别名与物理根应派生同一 taskId');
    if (process.platform === 'win32') {
      assert.equal(buildTaskKey({ dataRoot: physical.toUpperCase(), ...base }), byRoot, 'Windows 大小写别名应派生同一 taskId');
    }
    assert.notEqual(byRoot, k1, 'dataRoot 域与 libraryId 域应区分');
    assert.notEqual(buildTaskKey({ dataRoot: physical, ...base, scopeId: 'blue' }), byRoot);
    assert.notEqual(buildTaskKey({ dataRoot: physical, ...base, taskType: 'forgetting' }), byRoot);
    assert.notEqual(buildTaskKey({ dataRoot: physical, ...base, windowKey: 'window-2' }), byRoot);
  });

  it('非法输入结构化拒绝（StorageError INVALID_INPUT）', () => {
    const ok = { libraryId: 'lib', scopeId: 'amber', taskType: 'organize', windowKey: 'w' };
    const invalid = [
      null,
      'string',
      { ...ok, libraryId: undefined },
      { ...ok, libraryId: '' },
      { ...ok, libraryId: ' lib ' },
      { ...ok, taskType: 'merge' },
      { ...ok, taskType: undefined },
      { ...ok, scopeId: '' },
      { ...ok, scopeId: 'bad/scope' },
      { ...ok, scopeId: null },
      { ...ok, scopeId: 123 },
      { ...ok, scopeId: 'Global' },
      { ...ok, scopeId: 'CON' },
      { ...ok, windowKey: '' },
      { ...ok, windowKey: NaN },
      { ...ok, windowKey: Infinity },
      { ...ok, windowKey: {} },
      { ...ok, windowKey: undefined },
      { scopeId: 'amber', taskType: 'organize', windowKey: 'w', dataRoot: 'relative/path' },
      { scopeId: 'amber', taskType: 'organize', windowKey: 'w', dataRoot: 42 },
      { scopeId: 'amber', taskType: 'organize', windowKey: 'w' },
      { scopeId: 'amber', taskType: 'organize', windowKey: 'w', libraryId: '  lib  ' },
    ];
    for (const input of invalid) {
      assert.throws(() => buildTaskKey(input), expectInvalidInput(), '输入: ' + JSON.stringify(input));
    }
    assert.throws(() => createTaskLeaseStore(null), expectInvalidInput());
    assert.throws(() => createTaskLeaseStore({ dataRoot: 'relative' }), expectInvalidInput());
    assert.throws(() => createTaskLeaseStore({ dataRoot: 'C:\\tmp\\abs', now: 'not-fn' }), expectInvalidInput());
  });

  it('同一物理根的 Junction 别名与物理路径共享同一账本（领取/接管跨别名可见）', async (t) => {
    const { physical, alias } = await makeAliasRoot(t);
    const T0 = Date.UTC(2026, 11, 24, 8, 30, 0);
    let clock = T0;
    const storePhysical = createTaskLeaseStore({ dataRoot: physical, now: () => clock });
    const storeAlias = createTaskLeaseStore({ dataRoot: alias, now: () => clock });
    assert.equal(storeAlias.dataRoot.toLowerCase(), storePhysical.dataRoot.toLowerCase());
    const taskId = buildTaskKey({ libraryId: 'lib-alias', scopeId: 'amber', taskType: 'temperature', windowKey: 'w' });
    const a = await storePhysical.acquireLease({ taskId, scopeId: 'amber', taskType: 'temperature', instanceId: 'inst-A', leaseTtlMs: 4000 });
    assert.equal(a.acquired, true);
    assert.equal(a.term, 1);
    clock = T0 + 1000;
    const blocked = await storeAlias.acquireLease({ taskId, scopeId: 'amber', taskType: 'temperature', instanceId: 'inst-B', leaseTtlMs: 4000 });
    assert.equal(blocked.acquired, false);
    assert.equal(blocked.reason, 'already-leased');
    assert.equal(blocked.activeTerm, 1);
    assert.equal(blocked.holderInstanceId, 'inst-A');
    const seenViaAlias = await storeAlias.inspectLease({ taskId });
    assert.equal(seenViaAlias.term, 1);
    assert.equal(seenViaAlias.holderInstanceId, 'inst-A');
    clock = T0 + 4000;
    const b = await storeAlias.acquireLease({ taskId, scopeId: 'amber', taskType: 'temperature', instanceId: 'inst-B', leaseTtlMs: 4000 });
    assert.equal(b.acquired, true);
    assert.equal(b.term, 2);
    assert.equal(b.takeover, true);
    const seenViaPhysical = await storePhysical.inspectLease({ taskId });
    assert.equal(seenViaPhysical.term, 2);
    assert.equal(seenViaPhysical.holderInstanceId, 'inst-B');
    assert.deepEqual(seenViaPhysical.timeline.map((e) => [e.type, e.term]), [['acquired', 1], ['takeover', 2]]);
    if (process.platform === 'win32') {
      const storeUpper = createTaskLeaseStore({ dataRoot: physical.toUpperCase(), now: () => clock });
      assert.equal(storeUpper.dataRoot.toLowerCase(), storePhysical.dataRoot.toLowerCase());
      const again = await storeUpper.acquireLease({ taskId, scopeId: 'amber', taskType: 'temperature', instanceId: 'inst-C', leaseTtlMs: 4000 });
      assert.equal(again.acquired, false);
      assert.equal(again.reason, 'already-leased');
      assert.equal(again.activeTerm, 2);
      assert.equal(again.holderInstanceId, 'inst-B');
    }
  });
});

// ---------------------------------------------------------------------------
describe('T20 真实多子进程同时争抢与不同范围并行', () => {
  it('5 个真实子进程同时争抢同一 taskId：恰好 1 个领取成功，其余立即 already-leased', async (t) => {
    const root = await makeRoot(t, 'tl-race-');
    const taskId = buildTaskKey({ libraryId: 'lib-race', scopeId: 'amber', taskType: 'organize', windowKey: 'round-1' });
    const N = 5;
    const barrierFile = path.join(root, 'GO.barrier');
    const T0 = Date.UTC(2026, 11, 24, 8, 0, 0);
    const children = [];
    for (let i = 0; i < N; i++) {
      const readyFile = path.join(root, 'ready-' + i + '.flag');
      const resultFile = path.join(root, 'result-' + i + '.json');
      const job = {
        dataRoot: root,
        nowMs: T0,
        lockTimeoutMs: 25000,
        lockRetryMs: 15,
        resultFile,
        steps: [
          { do: 'ready', file: readyFile },
          { do: 'waitFile', file: barrierFile },
          {
            do: 'op',
            method: 'acquireLease',
            atMs: T0,
            args: { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-race-' + i, leaseTtlMs: 60000, operationId: 'op-race-' + i, meta: { attempt: i } },
          },
        ],
      };
      children.push({ handle: spawnChild(job), readyFile, resultFile, i });
    }
    for (const c of children) await waitForFile(c.readyFile);
    const startedAt = Date.now();
    await fsp.writeFile(barrierFile, 'go');
    const exits = await Promise.all(children.map((c) => c.handle.done));
    const elapsed = Date.now() - startedAt;
    for (const e of exits) assert.equal(e.code, 0, e.stderr);
    const outputs = await Promise.all(children.map((c) => readJsonFile(c.resultFile)));
    const ops = outputs.map((o) => o.results[0]);
    for (const op of ops) assert.equal(op.ok, true, JSON.stringify(op));
    const winnerIdx = ops.findIndex((op) => op.value.acquired === true);
    assert.notEqual(winnerIdx, -1, '必须有恰好一个成功者');
    const winners = ops.filter((op) => op.value.acquired === true);
    const losers = ops.filter((op) => op.value.acquired === false);
    assert.equal(winners.length, 1, '恰好一个进程成功领取');
    assert.equal(losers.length, N - 1);
    const winner = winners[0].value;
    assert.equal(winner.term, 1);
    assert.equal(winner.previousTerm, 0);
    assert.equal(winner.takeover, false);
    assert.equal(winner.status, 'active');
    assert.equal(winner.holderInstanceId, 'inst-race-' + winnerIdx);
    assert.equal(winner.expiresAt, iso(T0 + 60000));
    assert.equal(winner.taskId, taskId);
    for (const loser of losers) {
      assert.equal(loser.value.reason, 'already-leased');
      assert.equal(loser.value.activeTerm, 1);
      assert.equal(loser.value.holderInstanceId, 'inst-race-' + winnerIdx);
      assert.equal(loser.value.expiresAt, winner.expiresAt);
      assert.equal(loser.value.taskId, taskId);
    }
    assert.ok(elapsed < 15000, '全部进程应在远小于 TTL 的时间内返回（already-leased 不得阻塞），实际 ' + elapsed + 'ms');
    const store = createTaskLeaseStore({ dataRoot: root, now: () => T0 + 500 });
    const record = await store.inspectLease({ taskId });
    assert.equal(record.term, 1);
    assert.equal(record.holderInstanceId, 'inst-race-' + winnerIdx);
    assert.equal(record.timeline.length, 1);
    assert.equal(record.timeline[0].type, 'acquired');
    assert.equal(record.timeline[0].term, 1);
    assert.equal(record.timeline[0].at, winner.acquiredAt);
    assert.equal(record.timeline[0].instanceDigest, instanceDigest('inst-race-' + winnerIdx));
    assert.equal(record.timeline[0].operationId, 'op-race-' + winnerIdx);
    assert.deepEqual(record.timeline[0].meta, { attempt: winnerIdx });
    for (const entry of record.timeline) {
      assert.equal(entry.instanceId, undefined);
      assert.equal(JSON.stringify(entry).includes('inst-race-'), false, '时序事件只保留脱敏摘要，不含原始 instanceId');
    }
    const listed = await store.listLeases({ scopeId: 'amber', taskType: 'organize', status: 'active' });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].taskId, taskId);
    assert.equal(listed[0].term, 1);
  });

  it('不同 scopeId / taskType / windowKey 并行领取全部成功且互不阻塞（真实多进程）', async (t) => {
    const root = await makeRoot(t, 'tl-parallel-');
    const T0 = Date.UTC(2026, 11, 24, 9, 40, 0);
    const specs = [];
    for (const taskType of TASK_TYPES) specs.push({ scopeId: 'amber', taskType, windowKey: 'window-A' });
    specs.push({ scopeId: 'blue', taskType: 'organize', windowKey: 'window-A' });
    specs.push({ scopeId: 'amber', taskType: 'organize', windowKey: 'window-B' });
    specs.push({ scopeId: 'amber', taskType: 'organize', windowKey: 2 });
    specs.push({ scopeId: 'global', taskType: 'temperature', windowKey: 2 });
    const entries = specs.map((spec, i) => ({ spec, i, taskId: buildTaskKey({ libraryId: 'lib-parallel', ...spec }) }));
    assert.equal(new Set(entries.map((e) => e.taskId)).size, specs.length);
    const barrierFile = path.join(root, 'GO.barrier');
    const launched = [];
    for (const entry of entries) {
      const readyFile = path.join(root, 'ready-' + entry.i + '.flag');
      const resultFile = path.join(root, 'result-' + entry.i + '.json');
      const job = {
        dataRoot: root,
        nowMs: T0,
        lockTimeoutMs: 25000,
        lockRetryMs: 15,
        resultFile,
        steps: [
          { do: 'ready', file: readyFile },
          { do: 'waitFile', file: barrierFile },
          {
            do: 'op',
            method: 'acquireLease',
            atMs: T0 + 10 + entry.i,
            args: { taskId: entry.taskId, scopeId: entry.spec.scopeId, taskType: entry.spec.taskType, instanceId: 'inst-par-' + entry.i, leaseTtlMs: 60000, operationId: 'op-par-' + entry.i },
          },
        ],
      };
      launched.push({ entry, handle: spawnChild(job), readyFile, resultFile });
    }
    for (const l of launched) await waitForFile(l.readyFile);
    const startedAt = Date.now();
    await fsp.writeFile(barrierFile, 'go');
    const outputs = await Promise.all(launched.map(async (l) => {
      const exit = await l.handle.done;
      assert.equal(exit.code, 0, exit.stderr);
      return readJsonFile(l.resultFile);
    }));
    const elapsed = Date.now() - startedAt;
    for (const [idx, out] of outputs.entries()) {
      const r = out.results[0];
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.value.acquired, true, JSON.stringify(r.value));
      assert.equal(r.value.term, 1);
      assert.equal(r.value.takeover, false);
      assert.equal(r.value.taskId, entries[idx].taskId);
      assert.equal(r.value.holderInstanceId, 'inst-par-' + idx);
    }
    assert.ok(elapsed < 20000, '并行领取总耗时 ' + elapsed + 'ms');
    const clock = T0 + 1000;
    const store = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const all = await store.listLeases({});
    assert.equal(all.length, specs.length);
    assert.ok(all.every((r) => r.status === 'active' && r.term === 1));
    assert.equal((await store.listLeases({ scopeId: 'amber' })).length, specs.filter((s) => s.scopeId === 'amber').length);
    assert.equal((await store.listLeases({ scopeId: 'blue' })).length, 1);
    assert.equal((await store.listLeases({ scopeId: 'global' })).length, 1);
    const forgetting = await store.listLeases({ taskType: 'forgetting' });
    assert.equal(forgetting.length, 1);
    assert.equal(forgetting[0].taskId, entries.find((e) => e.spec.taskType === 'forgetting').taskId);
    assert.equal((await store.listLeases({ scopeId: 'amber', taskType: 'organize' })).length, 3);
    assert.equal((await store.listLeases({ status: 'completed' })).length, 0);
    assert.equal((await store.listLeases({ status: 'released' })).length, 0);
    const first = entries[0];
    const t0 = Date.now();
    const again = await store.acquireLease({ taskId: first.taskId, scopeId: first.spec.scopeId, taskType: first.spec.taskType, instanceId: 'inst-par-new', leaseTtlMs: 60000 });
    assert.equal(again.acquired, false);
    assert.equal(again.reason, 'already-leased');
    assert.equal(again.activeTerm, 1);
    assert.equal(again.holderInstanceId, 'inst-par-0');
    assert.equal(again.expiresAt, iso(T0 + 10 + 60000));
    assert.ok(Date.now() - t0 < 2000, '健康租约下重复领取必须立即返回，不等待');
  });

  it('健康租约下重复 acquire 非阻塞 already-leased；仅 now>=expiresAt 边界可接管 term=2', async (t) => {
    const root = await makeRoot(t, 'tl-boundary-');
    const T0 = Date.UTC(2026, 11, 24, 9, 30, 0);
    let clock = T0;
    const store = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const taskId = buildTaskKey({ libraryId: 'lib-b', scopeId: 'amber', taskType: 'organize', windowKey: 'w1' });
    const args = { taskId, scopeId: 'amber', taskType: 'organize', leaseTtlMs: 5000 };
    const a = await store.acquireLease({ ...args, instanceId: 'inst-A', operationId: 'op-a1' });
    assert.equal(a.acquired, true);
    assert.equal(a.term, 1);
    assert.equal(a.expiresAt, iso(T0 + 5000));
    clock = T0 + 4999;
    const probeStart = Date.now();
    const b = await store.acquireLease({ ...args, instanceId: 'inst-B', operationId: 'op-b1' });
    assert.equal(b.acquired, false);
    assert.equal(b.reason, 'already-leased');
    assert.equal(b.activeTerm, 1);
    assert.equal(b.holderInstanceId, 'inst-A');
    assert.equal(b.expiresAt, iso(T0 + 5000));
    assert.ok(Date.now() - probeStart < 2000, 'already-leased 必须立即返回，不等待到期');
    clock = T0 + 5000;
    const c = await store.acquireLease({ ...args, instanceId: 'inst-B', operationId: 'op-b2' });
    assert.equal(c.acquired, true);
    assert.equal(c.term, 2);
    assert.equal(c.previousTerm, 1);
    assert.equal(c.takeover, true);
    assert.equal(c.holderInstanceId, 'inst-B');
    assert.equal(c.expiresAt, iso(T0 + 10000));
    const rec = await store.inspectLease({ taskId });
    assert.equal(rec.term, 2);
    assert.equal(rec.status, 'active');
    assert.deepEqual(rec.timeline.map((e) => [e.seq, e.type, e.term, e.at]), [
      [1, 'acquired', 1, iso(T0)],
      [2, 'takeover', 2, iso(T0 + 5000)],
    ]);
    assert.equal(rec.timeline[1].previousTerm, 1);
    assert.equal(rec.timeline[0].instanceDigest, instanceDigest('inst-A'));
    assert.equal(rec.timeline[1].instanceDigest, instanceDigest('inst-B'));
    assert.equal(rec.timeline[1].instanceId, undefined);
    assert.equal(rec.timeline[0].operationId, 'op-a1');
    assert.equal(rec.timeline[1].operationId, 'op-b2');
  });
});

// ---------------------------------------------------------------------------
describe('T21 暂停至到期 → 到期接管 → 旧任期全面失效', () => {
  it('A 活进程暂停至到期、B 进程接管 term=2；A 恢复后续约/复核/提交/释放全部 STALE_TERM 且不破坏 B', async (t) => {
    const root = await makeRoot(t, 'tl-takeover-');
    const T0 = Date.UTC(2026, 11, 24, 10, 0, 0);
    const taskId = buildTaskKey({ libraryId: 'lib-takeover', scopeId: 'amber', taskType: 'index-rebuild', windowKey: 'target-v0.7.5' });
    const ttl = 5000;
    const readyA = path.join(root, 'A.ready');
    const wakeA = path.join(root, 'A.wake');
    const resultA = path.join(root, 'A.result.json');
    const jobA = {
      dataRoot: root,
      nowMs: T0,
      lockTimeoutMs: 15000,
      lockRetryMs: 20,
      resultFile: resultA,
      steps: [
        { do: 'op', method: 'acquireLease', atMs: T0, args: { taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-A', leaseTtlMs: ttl, operationId: 'op-acq-A', meta: { note: 'A 首次领取' } } },
        { do: 'op', method: 'renewLease', atMs: T0 + 2000, args: { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: ttl } },
        { do: 'ready', atMs: T0 + 2000, file: readyA },
        { do: 'waitFile', file: wakeA },
        { do: 'op', method: 'renewLease', atMs: T0 + 8500, args: { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: ttl } },
        { do: 'op', method: 'assertTermActive', atMs: T0 + 8500, args: { taskId, instanceId: 'inst-A', term: 1 } },
        { do: 'op', method: 'markCommitted', atMs: T0 + 8500, args: { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-commit-A', effectDigest: 'digest-A', receipt: { by: 'A', count: 1 } } },
        { do: 'op', method: 'releaseLease', atMs: T0 + 8500, args: { taskId, instanceId: 'inst-A', term: 1, reason: 'stale release attempt' } },
        { do: 'op', method: 'acquireLease', atMs: T0 + 8500, args: { taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-A', leaseTtlMs: ttl, operationId: 'op-reacquire-A' } },
        { do: 'op', method: 'inspectLease', atMs: T0 + 8500, args: { taskId } },
      ],
    };
    const childA = spawnChild(jobA);
    await waitForFile(readyA);
    // 到期后由独立子进程 B 接管：T0+8000 > expiresAt(T0+7000)
    const resultB = path.join(root, 'B.result.json');
    const jobB = {
      dataRoot: root,
      nowMs: T0 + 8000,
      lockTimeoutMs: 15000,
      lockRetryMs: 20,
      resultFile: resultB,
      steps: [
        { do: 'op', method: 'acquireLease', atMs: T0 + 8000, args: { taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-B', leaseTtlMs: ttl, operationId: 'op-acq-B' } },
      ],
    };
    const outB = await runChild(jobB);
    const bAcq = outB.results[0];
    assert.equal(bAcq.ok, true, JSON.stringify(bAcq));
    assert.equal(bAcq.value.acquired, true);
    assert.equal(bAcq.value.term, 2);
    assert.equal(bAcq.value.previousTerm, 1);
    assert.equal(bAcq.value.takeover, true);
    assert.equal(bAcq.value.holderInstanceId, 'inst-B');
    assert.equal(bAcq.value.expiresAt, iso(T0 + 13000));
    // 唤醒暂停的 A 进程，旧任期全面尝试
    await fsp.writeFile(wakeA, 'resume');
    const exitA = await childA.done;
    assert.equal(exitA.code, 0, 'child A stderr=' + exitA.stderr);
    const outA = await readJsonFile(resultA);
    assert.equal(outA.results.length, 8, JSON.stringify(outA));
    const [acqA, renewA, renewStale, assertStale, commitStale, releaseStale, acqAgain, inspectA] = outA.results;
    assert.equal(acqA.ok, true);
    assert.equal(acqA.value.acquired, true);
    assert.equal(acqA.value.term, 1);
    assert.equal(acqA.value.expiresAt, iso(T0 + 5000));
    assert.equal(renewA.ok, true);
    assert.equal(renewA.value.renewed, true);
    assert.equal(renewA.value.term, 1);
    assert.equal(renewA.value.expiresAt, iso(T0 + 7000));
    assert.equal(renewA.value.renewedAt, iso(T0 + 2000));
    assert.equal(renewStale.ok, false);
    assert.equal(renewStale.code, STALE_TERM, JSON.stringify(renewStale));
    assert.equal(renewStale.name, 'StorageError');
    assert.equal(renewStale.details.currentTerm, 2);
    assert.equal(assertStale.ok, false);
    assert.equal(assertStale.code, STALE_TERM, JSON.stringify(assertStale));
    assert.equal(commitStale.ok, false);
    assert.equal(commitStale.code, STALE_TERM, JSON.stringify(commitStale));
    assert.equal(releaseStale.ok, false);
    assert.equal(releaseStale.code, STALE_TERM, JSON.stringify(releaseStale));
    assert.equal(acqAgain.ok, true, JSON.stringify(acqAgain));
    assert.equal(acqAgain.value.acquired, false);
    assert.equal(acqAgain.value.reason, 'already-leased');
    assert.equal(acqAgain.value.activeTerm, 2);
    assert.equal(acqAgain.value.holderInstanceId, 'inst-B');
    assert.equal(acqAgain.value.expiresAt, iso(T0 + 13000));
    assert.equal(inspectA.ok, true);
    const recAfterA = inspectA.value;
    assert.equal(recAfterA.term, 2);
    assert.equal(recAfterA.status, 'active');
    assert.equal(recAfterA.holderInstanceId, 'inst-B');
    assert.equal(recAfterA.expiresAt, iso(T0 + 13000));
    assert.equal(recAfterA.renewedAt, iso(T0 + 8000));
    assert.equal(recAfterA.completion, null);
    assert.equal(recAfterA.completedAt, null);
    assert.equal(recAfterA.releasedAt, null);
    assert.deepEqual(recAfterA.timeline.map((e) => [e.seq, e.type, e.term, e.at, e.instanceDigest]), [
      [1, 'acquired', 1, iso(T0), instanceDigest('inst-A')],
      [2, 'renewed', 1, iso(T0 + 2000), instanceDigest('inst-A')],
      [3, 'takeover', 2, iso(T0 + 8000), instanceDigest('inst-B')],
    ]);
    assert.equal(recAfterA.timeline[2].previousTerm, 1);
    assert.equal(recAfterA.timeline[0].operationId, 'op-acq-A');
    assert.equal(recAfterA.timeline[0].meta.note, 'A 首次领取');
    assert.equal(recAfterA.timeline[1].operationId, undefined);
    // B 的独立子进程续约并提交确认
    const resultB2 = path.join(root, 'B2.result.json');
    const receiptB = { by: 'inst-B', count: 1, detail: { recomputed: true, tags: ['v0.7.5', 2] } };
    const commitAt = T0 + 9500;
    const jobB2 = {
      dataRoot: root,
      nowMs: T0 + 9000,
      lockTimeoutMs: 15000,
      lockRetryMs: 20,
      resultFile: resultB2,
      steps: [
        { do: 'op', method: 'renewLease', atMs: T0 + 9000, args: { taskId, instanceId: 'inst-B', term: 2, leaseTtlMs: ttl } },
        { do: 'op', method: 'markCommitted', atMs: commitAt, args: { taskId, instanceId: 'inst-B', term: 2, operationId: 'op-commit-B', effectDigest: 'digest-B-1', receipt: receiptB } },
      ],
    };
    const outB2 = await runChild(jobB2);
    const [renewB, commitB] = outB2.results;
    assert.equal(renewB.ok, true, JSON.stringify(renewB));
    assert.equal(renewB.value.renewed, true);
    assert.equal(renewB.value.term, 2);
    assert.equal(renewB.value.expiresAt, iso(T0 + 14000));
    assert.equal(commitB.ok, true, JSON.stringify(commitB));
    assert.equal(commitB.value.committed, true);
    assert.equal(commitB.value.idempotent, false);
    assert.equal(commitB.value.completedTerm, 2);
    assert.equal(commitB.value.completedAt, iso(commitAt));
    assert.equal(commitB.value.effectDigest, 'digest-B-1');
    assert.deepEqual(commitB.value.receipt, receiptB);
    // 完成后：幂等重放、异参冲突、旧任期提交、再次领取 already-completed
    let clock = T0 + 9600;
    const store = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const bytesAfterCommit = await fsp.readFile(store.statePath);
    const replayStart = Date.now();
    const replay = await store.markCommitted({ taskId, instanceId: 'inst-B', term: 2, operationId: 'op-commit-B', effectDigest: 'digest-B-1', receipt: receiptB });
    assert.equal(replay.committed, true);
    assert.equal(replay.idempotent, true);
    assert.equal(replay.term, 2);
    assert.equal(replay.completedTerm, 2);
    assert.equal(replay.completedAt, iso(commitAt));
    assert.equal(replay.effectDigest, 'digest-B-1');
    assert.deepEqual(replay.receipt, receiptB);
    assert.ok(Date.now() - replayStart < 2000);
    assert.deepEqual(await fsp.readFile(store.statePath), bytesAfterCommit, '幂等重放不得重写账本');
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-B', term: 2, operationId: 'op-commit-B', effectDigest: 'digest-B-2', receipt: receiptB }), (err) => {
      assert.equal(err.code, OPERATION_CONFLICT);
      assert.equal(err.details.reason, 'payload-mismatch');
      return true;
    });
    const receiptMutated = { by: 'inst-B', count: 2, detail: { recomputed: true, tags: ['v0.7.5', 2] } };
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-B', term: 2, operationId: 'op-commit-B', effectDigest: 'digest-B-1', receipt: receiptMutated }), expectCode(OPERATION_CONFLICT));
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-B', term: 2, operationId: 'op-commit-B-second', effectDigest: 'digest-B-1', receipt: receiptB }), expectCode(STALE_TERM));
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-A', term: 1, operationId: 'op-commit-A', effectDigest: 'digest-A', receipt: { by: 'A', count: 1 } }), expectCode(STALE_TERM));
    await assert.rejects(store.assertTermActive({ taskId, instanceId: 'inst-A', term: 1 }), (err) => { assert.equal(err.code, STALE_TERM); assert.equal(err.details.reason, 'term-or-holder-mismatch'); return true; });
    const doneAcq = await store.acquireLease({ taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-C', leaseTtlMs: ttl });
    assert.equal(doneAcq.acquired, false);
    assert.equal(doneAcq.reason, 'already-completed');
    assert.equal(doneAcq.completedTerm, 2);
    assert.equal(doneAcq.effectDigest, 'digest-B-1');
    assert.deepEqual(doneAcq.receipt, receiptB);
    assert.deepEqual(await fsp.readFile(store.statePath), bytesAfterCommit, 'already-completed 与所有拒绝路径不得改写账本');
    const finalRec = await store.inspectLease({ taskId });
    assert.equal(finalRec.status, 'completed');
    assert.equal(finalRec.term, 2);
    assert.equal(finalRec.completedAt, iso(commitAt));
    assert.equal(finalRec.completion.term, 2);
    assert.equal(finalRec.completion.operationId, 'op-commit-B');
    assert.equal(finalRec.completion.effectDigest, 'digest-B-1');
    assert.deepEqual(finalRec.completion.receipt, receiptB);
    assert.deepEqual(finalRec.timeline.map((e) => [e.seq, e.type, e.term, e.at]), [
      [1, 'acquired', 1, iso(T0)],
      [2, 'renewed', 1, iso(T0 + 2000)],
      [3, 'takeover', 2, iso(T0 + 8000)],
      [4, 'renewed', 2, iso(T0 + 9000)],
      [5, 'committed', 2, iso(commitAt)],
    ]);
    assert.deepEqual(finalRec.timeline.map((e) => e.instanceDigest), [
      instanceDigest('inst-A'),
      instanceDigest('inst-A'),
      instanceDigest('inst-B'),
      instanceDigest('inst-B'),
      instanceDigest('inst-B'),
    ]);
    assert.equal(finalRec.timeline[2].previousTerm, 1);
    assert.equal(finalRec.timeline[2].operationId, 'op-acq-B');
    assert.equal(finalRec.timeline[4].operationId, 'op-commit-B');
    for (const entry of finalRec.timeline) {
      assert.equal(entry.instanceId, undefined);
      assert.equal(JSON.stringify(entry).includes('inst-A'), false);
      assert.equal(JSON.stringify(entry).includes('inst-B'), false);
    }
    const listed = await store.listLeases({ status: 'completed' });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].taskId, taskId);
    assert.equal((await store.listLeases({ status: 'active' })).length, 0);
  });

  it('到期未接管：续约/提交/释放 LEASE_LOST、复核 STALE_TERM；边界 now>=expiresAt 拒绝续约', async (t) => {
    const root = await makeRoot(t, 'tl-expire-');
    const T0 = Date.UTC(2026, 11, 24, 10, 30, 0);
    let clock = T0;
    const store = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const taskId = buildTaskKey({ libraryId: 'lib-exp', scopeId: 'global', taskType: 'temperature', windowKey: 'w-exp' });
    const base = { taskId, scopeId: 'global', taskType: 'temperature', leaseTtlMs: 3000 };
    const acq = await store.acquireLease({ ...base, instanceId: 'inst-A' });
    assert.equal(acq.term, 1);
    const acq2 = await store.acquireLease({ ...base, instanceId: 'inst-A' });
    assert.equal(acq2.acquired, false);
    assert.equal(acq2.reason, 'already-leased');
    assert.equal(acq2.holderInstanceId, 'inst-A');
    assert.equal(acq2.activeTerm, 1);
    clock = T0 + 3000;
    await assert.rejects(store.renewLease({ taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 3000 }), (err) => {
      assert.equal(err.code, LEASE_LOST);
      assert.equal(err.details.expiresAt, iso(T0 + 3000));
      return true;
    });
    await assert.rejects(store.assertTermActive({ taskId, instanceId: 'inst-A', term: 1 }), (err) => {
      assert.equal(err.code, STALE_TERM);
      assert.equal(err.details.reason, 'expired');
      return true;
    });
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-A', term: 1, operationId: 'op-exp-1', effectDigest: 'd', receipt: { n: 1 } }), expectCode(LEASE_LOST));
    await assert.rejects(store.releaseLease({ taskId, instanceId: 'inst-A', term: 1, reason: 'expired' }), expectCode(LEASE_LOST));
    const rec = await store.inspectLease({ taskId });
    assert.equal(rec.status, 'active');
    assert.equal(rec.term, 1);
    assert.equal(rec.timeline.length, 1);
    const taken = await store.acquireLease({ ...base, instanceId: 'inst-B' });
    assert.equal(taken.acquired, true);
    assert.equal(taken.term, 2);
    assert.equal(taken.takeover, true);
    assert.equal(taken.expiresAt, iso(T0 + 6000));
    await assert.rejects(store.renewLease({ taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 3000 }), expectCode(STALE_TERM));
    await assert.rejects(store.assertTermActive({ taskId, instanceId: 'inst-A', term: 1 }), expectCode(STALE_TERM));
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-A', term: 1, operationId: 'op-exp-1', effectDigest: 'd', receipt: { n: 1 } }), expectCode(STALE_TERM));
    await assert.rejects(store.releaseLease({ taskId, instanceId: 'inst-A', term: 1, reason: 'expired' }), expectCode(STALE_TERM));
    await assert.rejects(store.renewLease({ taskId, instanceId: 'inst-X', term: 2, leaseTtlMs: 3000 }), expectCode(STALE_TERM));
    await assert.rejects(store.assertTermActive({ taskId, instanceId: 'inst-X', term: 2 }), expectCode(STALE_TERM));
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-X', term: 2, operationId: 'op-x', effectDigest: 'd', receipt: null }), expectCode(STALE_TERM));
    await assert.rejects(store.renewLease({ taskId, instanceId: 'inst-B', term: 99, leaseTtlMs: 3000 }), expectCode(STALE_TERM));
    const ghost = buildTaskKey({ libraryId: 'lib-exp', scopeId: 'global', taskType: 'temperature', windowKey: 'ghost' });
    await assert.rejects(store.renewLease({ taskId: ghost, instanceId: 'inst-A', term: 1, leaseTtlMs: 1000 }), expectCode(LEASE_LOST));
    await assert.rejects(store.releaseLease({ taskId: ghost, instanceId: 'inst-A', term: 1 }), expectCode(LEASE_LOST));
    await assert.rejects(store.markCommitted({ taskId: ghost, instanceId: 'inst-A', term: 1, operationId: 'op-ghost', effectDigest: 'd', receipt: null }), expectCode(LEASE_LOST));
    await assert.rejects(store.assertTermActive({ taskId: ghost, instanceId: 'inst-A', term: 1 }), expectCode(STALE_TERM));
    assert.equal(await store.inspectLease({ taskId: ghost }), null);
  });

  it('主动释放：当前任期释放不递增 term，重领 term=prev+1；旧任期释放 STALE_TERM 不破坏新任期', async (t) => {
    const root = await makeRoot(t, 'tl-release-');
    const T0 = Date.UTC(2026, 11, 24, 11, 30, 0);
    let clock = T0;
    const store = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const taskId = buildTaskKey({ libraryId: 'lib-rel', scopeId: 'amber', taskType: 'forgetting', windowKey: 'w-rel' });
    const base = { taskId, scopeId: 'amber', taskType: 'forgetting', leaseTtlMs: 10000 };
    const a = await store.acquireLease({ ...base, instanceId: 'inst-A', operationId: 'op-a' });
    assert.equal(a.term, 1);
    clock = T0 + 1500;
    await assert.rejects(store.releaseLease({ taskId, instanceId: 'inst-X', term: 1, reason: 'hijack' }), expectCode(STALE_TERM));
    const rel = await store.releaseLease({ taskId, instanceId: 'inst-A', term: 1, reason: 'done-early' });
    assert.equal(rel.released, true);
    assert.equal(rel.term, 1);
    assert.equal(rel.releasedAt, iso(T0 + 1500));
    assert.equal(rel.reason, 'done-early');
    const recRel = await store.inspectLease({ taskId });
    assert.equal(recRel.status, 'released');
    assert.equal(recRel.term, 1);
    assert.equal(recRel.releasedAt, iso(T0 + 1500));
    assert.equal(recRel.releaseReason, 'done-early');
    assert.equal(recRel.timeline.length, 2);
    assert.deepEqual([recRel.timeline[1].type, recRel.timeline[1].term, recRel.timeline[1].reason], ['released', 1, 'done-early']);
    await assert.rejects(store.assertTermActive({ taskId, instanceId: 'inst-A', term: 1 }), (err) => {
      assert.equal(err.code, STALE_TERM);
      assert.equal(err.details.reason, 'released');
      return true;
    });
    await assert.rejects(store.renewLease({ taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 10000 }), expectCode(LEASE_LOST));
    await assert.rejects(store.markCommitted({ taskId, instanceId: 'inst-A', term: 1, operationId: 'op-a-commit', effectDigest: 'd', receipt: null }), expectCode(LEASE_LOST));
    await assert.rejects(store.releaseLease({ taskId, instanceId: 'inst-A', term: 1 }), expectCode(LEASE_LOST));
    clock = T0 + 2000;
    const b = await store.acquireLease({ ...base, instanceId: 'inst-B', operationId: 'op-b' });
    assert.equal(b.acquired, true);
    assert.equal(b.term, 2);
    assert.equal(b.previousTerm, 1);
    assert.equal(b.takeover, false);
    assert.equal(b.expiresAt, iso(T0 + 12000));
    const recB = await store.inspectLease({ taskId });
    assert.equal(recB.status, 'active');
    assert.equal(recB.term, 2);
    assert.equal(recB.holderInstanceId, 'inst-B');
    assert.equal(recB.completion, null);
    assert.equal(recB.releasedAt, null);
    assert.deepEqual(recB.timeline.map((e) => [e.type, e.term]), [['acquired', 1], ['released', 1], ['acquired', 2]]);
    clock = T0 + 2500;
    await assert.rejects(store.releaseLease({ taskId, instanceId: 'inst-A', term: 1, reason: 'stale-release' }), expectCode(STALE_TERM));
    await assert.rejects(store.releaseLease({ taskId, instanceId: 'inst-B', term: 1, reason: 'wrong-term' }), expectCode(STALE_TERM));
    const after = await store.inspectLease({ taskId });
    assert.equal(after.status, 'active');
    assert.equal(after.term, 2);
    assert.equal(after.holderInstanceId, 'inst-B');
    assert.equal(after.expiresAt, recB.expiresAt);
    assert.equal(after.timeline.length, 3);
    const ren = await store.renewLease({ taskId, instanceId: 'inst-B', term: 2, leaseTtlMs: 10000 });
    assert.equal(ren.renewed, true);
    assert.equal(ren.expiresAt, iso(T0 + 12500));
    const com = await store.markCommitted({ taskId, instanceId: 'inst-B', term: 2, operationId: 'op-b-commit', effectDigest: 'digest-B', receipt: { ok: true } });
    assert.equal(com.committed, true);
    assert.equal(com.idempotent, false);
    assert.equal(com.completedTerm, 2);
  });
});

// ---------------------------------------------------------------------------
describe('T21 业务写成功后未 markCommitted 退出 → 新实例接管重算并确认', () => {
  it('A 领取→业务写成功→未确认退出；到期后 B 接管 term=2→重算业务写→markCommitted；旧实例复算/提交被拒且不重复产生业务效果', async (t) => {
    const root = await makeRoot(t, 'tl-recover-');
    const T0 = Date.UTC(2026, 11, 24, 13, 0, 0);
    const ttl = 4000;
    const taskId = buildTaskKey({ libraryId: 'lib-recover', scopeId: 'amber', taskType: 'index-rebuild', windowKey: 'target-version-0.7.5' });
    const effectFile = path.join(root, 'business-effect.json');
    const logFile = path.join(root, 'business-attempts.jsonl');
    const VALUE = 42;
    const digest = effectDigestFor(taskId, VALUE);
    // 阶段 1：实例 A 领取 → beforeCommit 复核 → 业务效果落盘 → 进程退出（故意不调 markCommitted）
    const resA = path.join(root, 'A.result.json');
    const jobA = {
      dataRoot: root,
      nowMs: T0,
      lockTimeoutMs: 15000,
      lockRetryMs: 20,
      resultFile: resA,
      steps: [
        { do: 'op', method: 'acquireLease', atMs: T0, args: { taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-load-A', leaseTtlMs: ttl, operationId: 'op-index-acq-A' } },
        { do: 'bizWrite', atMs: T0 + 500, taskId, instanceId: 'inst-load-A', term: 1, effectFile, logFile, value: VALUE },
        { do: 'exit', code: 0 },
      ],
    };
    const outA = await runChild(jobA);
    const [acqA, writeA] = outA.results;
    assert.equal(acqA.ok, true);
    assert.equal(acqA.value.acquired, true);
    assert.equal(acqA.value.term, 1);
    assert.equal(writeA.ok, true, JSON.stringify(writeA));
    assert.deepEqual(writeA.value, { rejected: false, digest });
    const effectAfterA = await readJsonFile(effectFile);
    assert.equal(effectAfterA.appliedBy, 'inst-load-A');
    assert.equal(effectAfterA.value, VALUE);
    assert.equal(effectAfterA.term, 1);
    assert.equal(effectAfterA.at, iso(T0 + 500));
    const store = createTaskLeaseStore({ dataRoot: root, now: () => T0 + 1000 });
    const recA = await store.inspectLease({ taskId });
    assert.equal(recA.status, 'active');
    assert.equal(recA.term, 1);
    assert.equal(recA.holderInstanceId, 'inst-load-A');
    assert.equal(recA.completion, null);
    assert.equal(recA.completedAt, null);
    assert.deepEqual(recA.timeline.map((e) => [e.type, e.term]), [['acquired', 1]]);
    // 未到期时别的实例来领取：立即 already-leased，不会重算
    const tooEarly = await store.acquireLease({ taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-load-B', leaseTtlMs: ttl });
    assert.equal(tooEarly.acquired, false);
    assert.equal(tooEarly.reason, 'already-leased');
    assert.equal(tooEarly.activeTerm, 1);
    assert.equal(tooEarly.holderInstanceId, 'inst-load-A');
    // 阶段 2：T0+5000 已过期，实例 B 接管 term=2 → 重算同一业务值 → 业务写在 beforeCommit 复核保护下成功 → markCommitted
    const resB = path.join(root, 'B.result.json');
    const receiptB = { taskId, value: VALUE, appliedBy: 'inst-load-B', term: 2, effectDigest: digest };
    const jobB = {
      dataRoot: root,
      nowMs: T0 + 5000,
      lockTimeoutMs: 15000,
      lockRetryMs: 20,
      resultFile: resB,
      steps: [
        { do: 'op', method: 'acquireLease', atMs: T0 + 5000, args: { taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-load-B', leaseTtlMs: ttl, operationId: 'op-index-acq-B' } },
        { do: 'bizWrite', atMs: T0 + 5200, taskId, instanceId: 'inst-load-B', term: 2, effectFile, logFile, value: VALUE },
        { do: 'op', method: 'markCommitted', atMs: T0 + 5300, args: { taskId, instanceId: 'inst-load-B', term: 2, operationId: 'op-index-commit-B', effectDigest: digest, receipt: receiptB } },
      ],
    };
    const outB = await runChild(jobB);
    const [acqB, writeB, commitB] = outB.results;
    assert.equal(acqB.ok, true, JSON.stringify(acqB));
    assert.equal(acqB.value.acquired, true);
    assert.equal(acqB.value.term, 2);
    assert.equal(acqB.value.previousTerm, 1);
    assert.equal(acqB.value.takeover, true);
    assert.equal(acqB.value.expiresAt, iso(T0 + 9000));
    assert.equal(writeB.ok, true, JSON.stringify(writeB));
    assert.deepEqual(writeB.value, { rejected: false, digest });
    assert.equal(commitB.ok, true, JSON.stringify(commitB));
    assert.equal(commitB.value.committed, true);
    assert.equal(commitB.value.idempotent, false);
    assert.equal(commitB.value.completedTerm, 2);
    assert.equal(commitB.value.completedAt, iso(T0 + 5300));
    assert.equal(commitB.value.effectDigest, digest);
    assert.deepEqual(commitB.value.receipt, receiptB);
    const effectAfterB = await readJsonFile(effectFile);
    assert.equal(effectAfterB.appliedBy, 'inst-load-B');
    assert.equal(effectAfterB.value, VALUE);
    assert.equal(effectAfterB.term, 2);
    assert.equal(effectAfterB.at, iso(T0 + 5200));
    const effectBytesBeforeC = await fsp.readFile(effectFile);
    const logBeforeC = (await fsp.readFile(logFile, 'utf8')).split(NL).filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(logBeforeC.length, 2);
    assert.deepEqual(logBeforeC.map((l) => [l.instanceId, l.term, l.result, l.value]), [
      ['inst-load-A', 1, 'written', VALUE],
      ['inst-load-B', 2, 'written', VALUE],
    ]);
    // 阶段 3：旧实例 A 恢复：旧任期 term=1 的 beforeCommit 复核 + 业务写（想写 777）必须写盘前被拒；旧任期 markCommitted 也被拒；新实例 C 领取返回 already-completed
    const resC = path.join(root, 'C.result.json');
    const jobC = {
      dataRoot: root,
      nowMs: T0 + 6000,
      lockTimeoutMs: 15000,
      lockRetryMs: 20,
      resultFile: resC,
      steps: [
        { do: 'bizWrite', atMs: T0 + 6000, taskId, instanceId: 'inst-load-A', term: 1, effectFile, logFile, value: 777 },
        { do: 'op', method: 'markCommitted', atMs: T0 + 6000, args: { taskId, instanceId: 'inst-load-A', term: 1, operationId: 'op-index-commit-A', effectDigest: digest, receipt: { taskId, value: VALUE } } },
        { do: 'op', method: 'acquireLease', atMs: T0 + 6000, args: { taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-load-C', leaseTtlMs: ttl, operationId: 'op-index-acq-C' } },
        { do: 'op', method: 'inspectLease', atMs: T0 + 6000, args: { taskId } },
      ],
    };
    const outC = await runChild(jobC);
    const [writeC, commitC, acqC, inspectC] = outC.results;
    assert.equal(writeC.ok, false, '旧任期业务写必须被拒');
    assert.equal(writeC.code, STALE_TERM, JSON.stringify(writeC));
    assert.equal(commitC.ok, false);
    assert.equal(commitC.code, STALE_TERM);
    assert.equal(acqC.ok, true);
    assert.equal(acqC.value.acquired, false);
    assert.equal(acqC.value.reason, 'already-completed');
    assert.equal(acqC.value.completedTerm, 2);
    assert.equal(acqC.value.effectDigest, digest);
    assert.deepEqual(acqC.value.receipt, receiptB);
    assert.equal(inspectC.ok, true);
    assert.deepEqual(await fsp.readFile(effectFile), effectBytesBeforeC, '旧任期 beforeCommit 被拒后业务文件字节不变');
    assert.deepEqual(await readJsonFile(effectFile), effectAfterB);
    const logAfterC = (await fsp.readFile(logFile, 'utf8')).split(NL).filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(logAfterC.length, 3);
    assert.deepEqual([logAfterC[2].instanceId, logAfterC[2].term, logAfterC[2].result, logAfterC[2].code, logAfterC[2].value], ['inst-load-A', 1, 'rejected', STALE_TERM, 777]);
    const recC = inspectC.value;
    assert.equal(recC.status, 'completed');
    assert.equal(recC.term, 2);
    assert.equal(recC.holderInstanceId, 'inst-load-B');
    assert.equal(recC.completedAt, iso(T0 + 5300));
    assert.deepEqual(recC.timeline.map((e) => [e.type, e.term]), [['acquired', 1], ['takeover', 2], ['committed', 2]]);
    assert.equal(recC.timeline[1].previousTerm, 1);
    assert.equal(recC.timeline[0].instanceDigest, instanceDigest('inst-load-A'));
    assert.equal(recC.timeline[1].instanceDigest, instanceDigest('inst-load-B'));
    assert.equal(recC.timeline[2].instanceDigest, instanceDigest('inst-load-B'));
    assert.equal(recC.timeline[2].operationId, 'op-index-commit-B');
    assert.equal(recC.completion.effectDigest, digest);
    assert.deepEqual(recC.completion.receipt, receiptB);
    // 再次确认：旧任期不能提交、账本未被 C 领取改写
    const store2 = createTaskLeaseStore({ dataRoot: root, now: () => T0 + 6100 });
    await assert.rejects(store2.markCommitted({ taskId, instanceId: 'inst-load-A', term: 1, operationId: 'op-index-commit-A', effectDigest: digest, receipt: null }), expectCode(STALE_TERM));
    await assert.rejects(store2.renewLease({ taskId, instanceId: 'inst-load-A', term: 1, leaseTtlMs: ttl }), expectCode(STALE_TERM));
    await assert.rejects(store2.releaseLease({ taskId, instanceId: 'inst-load-B', term: 2, reason: 'late' }), expectCode(LEASE_LOST));
    const finalEffect = await readJsonFile(effectFile);
    assert.equal(finalEffect.value, VALUE);
    assert.equal(finalEffect.appliedBy, 'inst-load-B');
    const finalRec = await store2.inspectLease({ taskId });
    assert.equal(finalRec.status, 'completed');
    assert.equal(finalRec.term, 2);
    assert.equal(finalRec.timeline.length, 3);
    assert.ok(finalRec.completion.committedAt === iso(T0 + 5300));
  });
});

// ---------------------------------------------------------------------------
describe('账本损坏 / 符号链接 / 越根 / 不可写 / 时钟异常 fail-closed', () => {
  it('5 种损坏变体（0 字节 / 坏 JSON / 坏 UTF-8 / 缺失 / 状态文件为目录）：全部操作 LEASE_UNAVAILABLE，不修复不改写', async (t) => {
    const T0 = Date.UTC(2026, 11, 24, 12, 0, 0);
    const variants = [
      { name: 'zero-bytes', kind: 'bytes', reason: 'empty-state', mutate: async (p) => { await fsp.writeFile(p, Buffer.alloc(0)); } },
      { name: 'bad-json', kind: 'bytes', reason: 'corrupt-json', mutate: async (p) => { await fsp.writeFile(p, Buffer.from('{ "version": 1, "tasks": {', 'utf8')); } },
      { name: 'bad-utf8', kind: 'bytes', reason: 'invalid-utf8', mutate: async (p) => { await fsp.writeFile(p, Buffer.from([0x7b, 0xff, 0xfe, 0x7d])); } },
      { name: 'missing', kind: 'missing', reason: 'state-missing', mutate: async (p) => { await fsp.unlink(p); } },
      { name: 'state-is-dir', kind: 'dir', reason: 'not-file', mutate: async (p) => { await fsp.unlink(p); await fsp.mkdir(p); } },
    ];
    for (const variant of variants) {
      const root = await makeRoot(t, 'tl-corrupt-' + variant.name + '-');
      const taskId = buildTaskKey({ libraryId: 'lib-corrupt', scopeId: 'amber', taskType: 'organize', windowKey: variant.name });
      const store0 = createTaskLeaseStore({ dataRoot: root, now: () => T0 });
      const acq = await store0.acquireLease({ taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 });
      assert.equal(acq.acquired, true);
      assert.deepEqual((await fsp.readdir(store0.leaseDir)).sort(), ['state.json']);
      await variant.mutate(store0.statePath);
      let corruptDigest = null;
      if (variant.kind === 'bytes') corruptDigest = sha256Buffer(await fsp.readFile(store0.statePath));
      const checkStillBroken = async () => {
        if (variant.kind === 'bytes') {
          assert.equal(sha256Buffer(await fsp.readFile(store0.statePath)), corruptDigest, variant.name + ': 损坏账本不得被修复/改写');
        } else if (variant.kind === 'missing') {
          assert.equal(existsSync(store0.statePath), false, variant.name + ': 不得被重建');
        } else if (variant.kind === 'dir') {
          assert.equal((await fsp.lstat(store0.statePath)).isDirectory(), true, variant.name + ': 状态路径不得被替换');
        }
        assert.deepEqual(await fsp.readdir(store0.leaseDir), variant.kind === 'missing' ? [] : ['state.json'], variant.name + ': 不得留下临时/重建文件');
      };
      const store1 = createTaskLeaseStore({ dataRoot: root, now: () => T0 + 1000 });
      const ops = [
        ['inspectLease', { taskId }],
        ['listLeases', {}],
        ['assertTermActive', { taskId, instanceId: 'inst-A', term: 1 }],
        ['acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 }],
        ['renewLease', { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 }],
        ['markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-corrupt-commit', effectDigest: 'digest-corrupt', receipt: { ok: true } }],
        ['releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'corrupt release' }],
      ];
      for (const [method, args] of ops) {
        await assert.rejects(store1[method](args), (err) => {
          assert.ok(err instanceof StorageError, variant.name + '/' + method + ' 应抛 StorageError，实际 ' + String(err));
          assert.equal(err.code, LEASE_UNAVAILABLE, variant.name + '/' + method + ' code=' + err.code + ' msg=' + err.message);
          assert.equal(err.details.reason, variant.reason, variant.name + '/' + method + ' reason=' + err.details.reason);
          return true;
        });
        await checkStillBroken();
      }
    }
  });

  it('租约目录被普通文件占用：全部操作 LEASE_UNAVAILABLE（not-directory），文件不被改写', async (t) => {
    const root = await makeRoot(t, 'tl-dirfile-');
    const T0 = Date.UTC(2026, 11, 24, 12, 10, 0);
    const taskId = buildTaskKey({ libraryId: 'lib-dirfile', scopeId: 'amber', taskType: 'organize', windowKey: 'w-dirfile' });
    const leaseDir = path.join(root, TASK_LEASE_DIR_NAME);
    const occupied = Buffer.from('occupied-by-file', 'utf8');
    await fsp.writeFile(leaseDir, occupied);
    const store = createTaskLeaseStore({ dataRoot: root, now: () => T0 });
    const ops = [
      ['inspectLease', { taskId }],
      ['listLeases', {}],
      ['assertTermActive', { taskId, instanceId: 'inst-A', term: 1 }],
      ['acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 }],
      ['renewLease', { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 }],
      ['markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-dirfile-commit', effectDigest: 'digest-dirfile', receipt: { ok: true } }],
      ['releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'dirfile release' }],
    ];
    for (const [method, args] of ops) {
      await assert.rejects(store[method](args), (err) => {
        assert.ok(err instanceof StorageError, method + ': ' + String(err));
        assert.equal(err.code, LEASE_UNAVAILABLE);
        assert.equal(err.details.reason, 'not-directory', method + ' reason=' + err.details.reason);
        return true;
      });
      assert.deepEqual(await fsp.readFile(leaseDir), occupied, method + ' 不得改写被占用的路径');
    }
  });

  it('结构不一致账本（version/tasks/expiresAt/status/term/updatedAt/timeline/completion 各类篡改）一律 corrupt-state 拒绝且不改写', async (t) => {
    const T0 = Date.UTC(2026, 11, 24, 12, 20, 0);
    const structural = [
      { name: 'version-2', mutate: (raw) => { raw.version = 2; } },
      { name: 'tasks-array', mutate: (raw) => { raw.tasks = []; } },
      { name: 'missing-expiresAt', mutate: (raw, id) => { delete raw.tasks[id].expiresAt; } },
      { name: 'bad-status', mutate: (raw, id) => { raw.tasks[id].status = 'paused'; } },
      { name: 'term-as-string', mutate: (raw, id) => { raw.tasks[id].term = '1'; } },
      { name: 'expiry-mismatch', mutate: (raw, id) => { raw.tasks[id].expiresAt = iso(T0 + 999999); } },
      { name: 'updated-before-acquired', mutate: (raw, id) => { raw.tasks[id].updatedAt = iso(T0 - 1); } },
      { name: 'timeline-first-renewed', mutate: (raw, id) => { raw.tasks[id].timeline[0].type = 'renewed'; } },
      { name: 'timeline-bad-digest', mutate: (raw, id) => { raw.tasks[id].timeline[0].instanceDigest = '0'.repeat(64); } },
      { name: 'timeline-seq-gap', mutate: (raw, id) => { raw.tasks[id].timeline[0].seq = 2; } },
      { name: 'completed-without-completion', mutate: (raw, id) => { const r = raw.tasks[id]; r.status = 'completed'; r.completedAt = r.updatedAt; } },
      { name: 'released-without-releasedAt', mutate: (raw, id) => { raw.tasks[id].status = 'released'; } },
      { name: 'forged-completion', mutate: (raw, id) => { const r = raw.tasks[id]; r.status = 'completed'; r.completedAt = r.updatedAt; r.completion = { term: 1, operationId: 'op-forged', effectDigest: 'digest-forged', receipt: { ok: true }, payloadHash: '0'.repeat(64), committedAt: r.updatedAt }; } },
    ];
    for (const variant of structural) {
      const root = await makeRoot(t, 'tl-struct-' + variant.name + '-');
      const taskId = buildTaskKey({ libraryId: 'lib-struct', scopeId: 'amber', taskType: 'index-rebuild', windowKey: variant.name });
      const store0 = createTaskLeaseStore({ dataRoot: root, now: () => T0 });
      const acq = await store0.acquireLease({ taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-A', leaseTtlMs: 60000, operationId: 'op-struct-1' });
      assert.equal(acq.acquired, true);
      const raw = JSON.parse(await fsp.readFile(store0.statePath, 'utf8'));
      assert.equal(raw.version, 1);
      variant.mutate(raw, taskId);
      await fsp.writeFile(store0.statePath, JSON.stringify(raw, null, 2) + NL, 'utf8');
      const corruptedBytes = await fsp.readFile(store0.statePath);
      const store1 = createTaskLeaseStore({ dataRoot: root, now: () => T0 + 1000 });
      const ops = [
        ['inspectLease', { taskId }],
        ['renewLease', { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 }],
        ['assertTermActive', { taskId, instanceId: 'inst-A', term: 1 }],
        ['acquireLease', { taskId, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-B', leaseTtlMs: 60000 }],
        ['markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-struct-commit', effectDigest: 'digest-struct', receipt: { ok: true } }],
        ['releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'struct release' }],
        ['listLeases', {}],
      ];
      for (const [method, args] of ops) {
        await assert.rejects(store1[method](args), (err) => {
          assert.ok(err instanceof StorageError, variant.name + '/' + method + ': ' + String(err));
          assert.equal(err.code, LEASE_UNAVAILABLE, variant.name + '/' + method + ' code=' + err.code);
          assert.equal(err.details.reason, 'corrupt-state', variant.name + '/' + method + ' reason=' + err.details.reason);
          return true;
        });
        assert.deepEqual(await fsp.readFile(store0.statePath), corruptedBytes, variant.name + '/' + method + ' 不得改写损坏账本');
      }
      assert.deepEqual(await fsp.readdir(store0.leaseDir), ['state.json'], variant.name + ': 不得留下临时文件');
    }
  });

  it('已完成/已释放记录载荷被篡改：拒绝读取、复放与重领，账本字节不变', async (t) => {
    const T0 = Date.UTC(2026, 11, 24, 12, 30, 0);
    // 场景 1：completed 记录的 receipt 被改，但 payloadHash 未同步
    const rootA = await makeRoot(t, 'tl-tamper-commit-');
    const idA = buildTaskKey({ libraryId: 'lib-tamper', scopeId: 'amber', taskType: 'organize', windowKey: 'committed' });
    const storeA = createTaskLeaseStore({ dataRoot: rootA, now: () => T0 });
    await storeA.acquireLease({ taskId: idA, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 });
    const commitA = await storeA.markCommitted({ taskId: idA, instanceId: 'inst-A', term: 1, operationId: 'op-tamper-c', effectDigest: 'digest-tamper', receipt: { applied: 3, digest: 'ok' } });
    assert.equal(commitA.committed, true);
    const rawA = JSON.parse(await fsp.readFile(storeA.statePath, 'utf8'));
    rawA.tasks[idA].completion.receipt = { applied: 999, digest: 'ok' };
    await fsp.writeFile(storeA.statePath, JSON.stringify(rawA, null, 2) + NL, 'utf8');
    const tamperedA = await fsp.readFile(storeA.statePath);
    const replayStore = createTaskLeaseStore({ dataRoot: rootA, now: () => T0 + 1000 });
    const tamperOpsA = [
      ['markCommitted', { taskId: idA, instanceId: 'inst-A', term: 1, operationId: 'op-tamper-c', effectDigest: 'digest-tamper', receipt: { applied: 999, digest: 'ok' } }],
      ['inspectLease', { taskId: idA }],
      ['listLeases', {}],
      ['acquireLease', { taskId: idA, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', leaseTtlMs: 60000 }],
      ['assertTermActive', { taskId: idA, instanceId: 'inst-A', term: 1 }],
    ];
    for (const [method, args] of tamperOpsA) {
      await assert.rejects(replayStore[method](args), (err) => {
        assert.ok(err instanceof StorageError, method + ': ' + String(err));
        assert.equal(err.code, LEASE_UNAVAILABLE);
        assert.equal(err.details.reason, 'corrupt-state', method + ' reason=' + err.details.reason);
        return true;
      });
      assert.deepEqual(await fsp.readFile(storeA.statePath), tamperedA);
    }
    // 场景 2：released 记录的 releaseReason 与 timeline 末条 reason 不一致
    const rootB = await makeRoot(t, 'tl-tamper-release-');
    const idB = buildTaskKey({ libraryId: 'lib-tamper', scopeId: 'amber', taskType: 'organize', windowKey: 'released' });
    const storeB = createTaskLeaseStore({ dataRoot: rootB, now: () => T0 });
    await storeB.acquireLease({ taskId: idB, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 });
    const relB = await storeB.releaseLease({ taskId: idB, instanceId: 'inst-A', term: 1, reason: 'user-cancel' });
    assert.equal(relB.released, true);
    const rawB = JSON.parse(await fsp.readFile(storeB.statePath, 'utf8'));
    rawB.tasks[idB].releaseReason = 'forged-reason';
    await fsp.writeFile(storeB.statePath, JSON.stringify(rawB, null, 2) + NL, 'utf8');
    const tamperedB = await fsp.readFile(storeB.statePath);
    const storeB2 = createTaskLeaseStore({ dataRoot: rootB, now: () => T0 + 1000 });
    for (const [method, args] of [
      ['inspectLease', { taskId: idB }],
      ['acquireLease', { taskId: idB, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', leaseTtlMs: 60000 }],
    ]) {
      await assert.rejects(storeB2[method](args), (err) => {
        assert.equal(err.code, LEASE_UNAVAILABLE);
        assert.equal(err.details.reason, 'corrupt-state', method + ' reason=' + err.details.reason);
        return true;
      });
      assert.deepEqual(await fsp.readFile(storeB.statePath), tamperedB);
    }
  });

  it('state.json 为悬空符号链接 / 指向存在文件的符号链接 / 指向目录的 Junction：全部操作 symlink-rejected，目标不被写', async (t) => {
    const root = await makeRoot(t, 'tl-state-link-');
    const T0 = Date.UTC(2026, 11, 24, 12, 40, 0);
    const taskId = buildTaskKey({ libraryId: 'lib-link', scopeId: 'amber', taskType: 'organize', windowKey: 'w-link' });
    const store0 = createTaskLeaseStore({ dataRoot: root, now: () => T0 });
    const acq = await store0.acquireLease({ taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 });
    assert.equal(acq.acquired, true);
    const statePath = store0.statePath;
    const realBytes = await fsp.readFile(statePath);
    const opsFor = (store) => [
      ['inspectLease', { taskId }],
      ['listLeases', {}],
      ['assertTermActive', { taskId, instanceId: 'inst-A', term: 1 }],
      ['acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', leaseTtlMs: 60000 }],
      ['renewLease', { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 }],
      ['markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-link-commit', effectDigest: 'digest-link', receipt: { ok: true } }],
      ['releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'link release' }],
    ];
    const expectAllRejected = async (store, reason) => {
      for (const [method, args] of opsFor(store)) {
        await assert.rejects(store[method](args), (err) => {
          assert.ok(err instanceof StorageError, method + ': ' + String(err));
          assert.equal(err.code, LEASE_UNAVAILABLE, method + ' code=' + err.code);
          assert.equal(err.details.reason, reason, method + ' reason=' + err.details.reason);
          return true;
        });
        assert.equal((await fsp.lstat(statePath)).isSymbolicLink(), true, method + ' 后 statePath 仍应是链接（不得被替换）');
      }
    };
    const removeLink = async (target) => {
      try {
        await fsp.unlink(target);
      } catch (err) {
        await fsp.rmdir(target);
      }
    };
    // 阶段 1：悬空文件符号链接
    const danglingTarget = path.join(root, 'missing-target.json');
    await fsp.unlink(statePath);
    await fsp.symlink(danglingTarget, statePath, 'file');
    await expectAllRejected(createTaskLeaseStore({ dataRoot: root, now: () => T0 + 1000 }), 'symlink-rejected');
    assert.equal(existsSync(danglingTarget), false, '悬空目标不得被创建');
    await removeLink(statePath);
    // 阶段 2：指向存在文件的符号链接（目标文件不得被改写）
    const elsewhere = path.join(root, 'elsewhere-state.json');
    await fsp.writeFile(elsewhere, realBytes);
    const elsewhereBytes = await fsp.readFile(elsewhere);
    await fsp.symlink(elsewhere, statePath, 'file');
    await expectAllRejected(createTaskLeaseStore({ dataRoot: root, now: () => T0 + 1000 }), 'symlink-rejected');
    assert.deepEqual(await fsp.readFile(elsewhere), elsewhereBytes, '链接目标文件不得被改写');
    await removeLink(statePath);
    // 阶段 3：指向目录的 Junction
    const outsideDir = path.join(root, 'outside-state-dir');
    await fsp.mkdir(outsideDir);
    await fsp.symlink(outsideDir, statePath, process.platform === 'win32' ? 'junction' : 'dir');
    await expectAllRejected(createTaskLeaseStore({ dataRoot: root, now: () => T0 + 1000 }), 'symlink-rejected');
    assert.deepEqual(await fsp.readdir(outsideDir), [], 'Junction 目标目录不得被写入');
    await removeLink(statePath);
    // 阶段 4：恢复普通文件后可正常读取与续约
    await fsp.writeFile(statePath, realBytes);
    const recovered = createTaskLeaseStore({ dataRoot: root, now: () => T0 + 2000 });
    const seen = await recovered.inspectLease({ taskId });
    assert.equal(seen.status, 'active');
    assert.equal(seen.term, 1);
    assert.equal(seen.holderInstanceId, 'inst-A');
    const renewed = await recovered.renewLease({ taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 });
    assert.equal(renewed.renewed, true);
    assert.deepEqual((await recovered.inspectLease({ taskId })).timeline.map((e) => e.type), ['acquired', 'renewed']);
  });

  it('租约目录为指向根外的 Junction / 悬空 Junction：全部操作 symlink-rejected，根外目录不被创建或写入', async (t) => {
    const base = await makeRoot(t, 'tl-escape-');
    const T0 = Date.UTC(2026, 11, 24, 12, 50, 0);
    const taskId = buildTaskKey({ libraryId: 'lib-escape', scopeId: 'amber', taskType: 'forgetting', windowKey: 'w-escape' });
    const ops = [
      ['inspectLease', { taskId }],
      ['listLeases', {}],
      ['assertTermActive', { taskId, instanceId: 'inst-A', term: 1 }],
      ['acquireLease', { taskId, scopeId: 'amber', taskType: 'forgetting', instanceId: 'inst-A', leaseTtlMs: 60000 }],
      ['renewLease', { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 }],
      ['markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-escape-commit', effectDigest: 'digest-escape', receipt: { ok: true } }],
      ['releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'escape release' }],
    ];
    const expectAllRejected = async (store) => {
      for (const [method, args] of ops) {
        await assert.rejects(store[method](args), (err) => {
          assert.ok(err instanceof StorageError, method + ': ' + String(err));
          assert.equal(err.code, LEASE_UNAVAILABLE, method + ' code=' + err.code);
          assert.equal(err.details.reason, 'symlink-rejected', method + ' reason=' + err.details.reason);
          return true;
        });
      }
    };
    // 1) 指向根外已存在目录的 Junction
    const outside = path.join(base, 'outside-dir');
    const root1 = path.join(base, 'root-link-out');
    await fsp.mkdir(outside);
    await fsp.mkdir(root1);
    const link1 = path.join(root1, TASK_LEASE_DIR_NAME);
    await fsp.symlink(outside, link1, process.platform === 'win32' ? 'junction' : 'dir');
    const store1 = createTaskLeaseStore({ dataRoot: root1, now: () => T0 });
    await expectAllRejected(store1);
    assert.equal((await fsp.lstat(link1)).isSymbolicLink(), true);
    assert.deepEqual(await fsp.readdir(outside), [], '根外目录不得被写入任何文件');
    // 2) 指向不存在目标的悬空 Junction
    const root2 = path.join(base, 'root-dangling');
    await fsp.mkdir(root2);
    const never = path.join(base, 'never-created-target');
    const link2 = path.join(root2, TASK_LEASE_DIR_NAME);
    await fsp.symlink(never, link2, process.platform === 'win32' ? 'junction' : 'dir');
    const store2 = createTaskLeaseStore({ dataRoot: root2, now: () => T0 });
    await expectAllRejected(store2);
    assert.equal(existsSync(never), false, '悬空 Junction 目标不得被创建');
    assert.equal((await fsp.lstat(link2)).isSymbolicLink(), true);
    assert.deepEqual(await fsp.readdir(root2), [TASK_LEASE_DIR_NAME], 'root2 内不得生成其他租约文件');
  });

  it('只读账本（chmod 0o444）：写操作重试后 LEASE_UNAVAILABLE write-failed，账本不变无临时残留，恢复可写后正常续约', { skip: process.platform !== 'win32' ? '依赖 Windows 只读属性阻止 rename 覆盖' : false }, async (t) => {
    const root = await makeRoot(t, 'tl-readonly-');
    const T0 = Date.UTC(2026, 11, 24, 14, 0, 0);
    let clock = T0;
    const store = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const taskId = buildTaskKey({ libraryId: 'lib-ro', scopeId: 'amber', taskType: 'temperature', windowKey: 'w-ro' });
    const acq = await store.acquireLease({ taskId, scopeId: 'amber', taskType: 'temperature', instanceId: 'inst-A', leaseTtlMs: 60000 });
    assert.equal(acq.acquired, true);
    const statePath = store.statePath;
    const before = await fsp.readFile(statePath);
    await fsp.chmod(statePath, 0o444);
    clock = T0 + 1000;
    try {
      const expectWriteFailed = (method, args) => assert.rejects(store[method](args), (err) => {
        assert.ok(err instanceof StorageError, method + ': ' + String(err));
        assert.equal(err.code, LEASE_UNAVAILABLE, method + ' code=' + err.code);
        assert.equal(err.details.reason, 'write-failed', method + ' reason=' + err.details.reason);
        return true;
      });
      await expectWriteFailed('renewLease', { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 });
      await expectWriteFailed('markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-ro-commit', effectDigest: 'digest-ro', receipt: { ro: true } });
      await expectWriteFailed('releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'ro release' });
      assert.deepEqual(await fsp.readFile(statePath), before, '写失败不得改写账本');
      assert.deepEqual(await fsp.readdir(store.leaseDir), ['state.json'], '写失败后不得残留临时文件');
      const rec = await store.inspectLease({ taskId });
      assert.equal(rec.status, 'active');
      assert.equal(rec.term, 1);
      assert.equal(rec.expiresAt, iso(T0 + 60000));
      assert.equal(rec.timeline.length, 1);
    } finally {
      await fsp.chmod(statePath, 0o666);
    }
    clock = T0 + 5000;
    const renewed = await store.renewLease({ taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 });
    assert.equal(renewed.renewed, true);
    assert.equal(renewed.renewedAt, iso(T0 + 5000));
    assert.equal(renewed.expiresAt, iso(T0 + 65000));
    const after = await store.inspectLease({ taskId });
    assert.deepEqual(after.timeline.map((e) => e.type), ['acquired', 'renewed']);
  });

  it('可信时钟抛错/非法值/回退：全部判定操作 LEASE_UNAVAILABLE（clock-error/clock-invalid/clock-regressed）且不改写；规范 ISO 时钟可用', async (t) => {
    const root = await makeRoot(t, 'tl-clock-');
    const T0 = Date.UTC(2026, 11, 24, 15, 0, 0);
    let clock = T0;
    const good = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const taskId = buildTaskKey({ libraryId: 'lib-clock', scopeId: 'amber', taskType: 'organize', windowKey: 'w-clock' });
    const acq = await good.acquireLease({ taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 });
    assert.equal(acq.term, 1);
    const bytes = await fsp.readFile(good.statePath);
    const ops = [
      ['acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000 }],
      ['renewLease', { taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 }],
      ['assertTermActive', { taskId, instanceId: 'inst-A', term: 1 }],
      ['markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-clock-commit', effectDigest: 'digest-clock', receipt: { ok: true } }],
      ['releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'bad clock release' }],
    ];
    const thrown = new Error('trusted clock hardware failure');
    const badClocks = [
      { name: 'throws', make: () => () => { throw thrown; }, reason: 'clock-error', cause: thrown },
      { name: 'NaN', make: () => () => NaN, reason: 'clock-invalid' },
      { name: 'Infinity', make: () => () => Infinity, reason: 'clock-invalid' },
      { name: '-Infinity', make: () => () => -Infinity, reason: 'clock-invalid' },
      { name: 'not-a-date', make: () => () => 'not-a-date', reason: 'clock-invalid' },
      { name: 'date-only', make: () => () => '2026-12-24', reason: 'clock-invalid' },
      { name: 'offset-not-utc', make: () => () => '2026-12-24T15:00:00+08:00', reason: 'clock-invalid' },
      { name: 'negative-ms', make: () => () => -5, reason: 'clock-invalid' },
      { name: 'null', make: () => () => null, reason: 'clock-invalid' },
      { name: 'undefined', make: () => () => undefined, reason: 'clock-invalid' },
      { name: 'object', make: () => () => ({}), reason: 'clock-invalid' },
      { name: 'boolean', make: () => () => true, reason: 'clock-invalid' },
    ];
    for (const bad of badClocks) {
      const badStore = createTaskLeaseStore({ dataRoot: root, now: bad.make() });
      for (const [method, args] of ops) {
        await assert.rejects(badStore[method](args), (err) => {
          assert.ok(err instanceof StorageError, bad.name + '/' + method + ': ' + String(err));
          assert.equal(err.code, LEASE_UNAVAILABLE, bad.name + '/' + method + ' code=' + err.code);
          assert.equal(err.details.reason, bad.reason, bad.name + '/' + method + ' reason=' + err.details.reason);
          if (bad.cause !== undefined) assert.equal(err.cause, bad.cause, bad.name + '/' + method + ' 应保留原始 cause');
          return true;
        });
      }
      assert.deepEqual(await fsp.readFile(good.statePath), bytes, bad.name + ' 不得改写账本');
      assert.deepEqual(await fsp.readdir(good.leaseDir), ['state.json'], bad.name + ': 不得留下临时文件');
    }
    const regressed = createTaskLeaseStore({ dataRoot: root, now: () => T0 - 1 });
    for (const [method, args] of ops) {
      await assert.rejects(regressed[method](args), (err) => {
        assert.ok(err instanceof StorageError, 'regressed/' + method + ': ' + String(err));
        assert.equal(err.code, LEASE_UNAVAILABLE, 'regressed/' + method + ' code=' + err.code);
        assert.equal(err.details.reason, 'clock-regressed', 'regressed/' + method + ' reason=' + err.details.reason);
        return true;
      });
      assert.deepEqual(await fsp.readFile(good.statePath), bytes, '时钟回退不得改写账本');
    }
    // 规范 ISO 字符串时钟（非回退）被接受
    const isoStore = createTaskLeaseStore({ dataRoot: root, now: () => iso(T0 + 2000) });
    const renewed = await isoStore.renewLease({ taskId, instanceId: 'inst-A', term: 1, leaseTtlMs: 60000 });
    assert.equal(renewed.renewed, true);
    assert.equal(renewed.renewedAt, iso(T0 + 2000));
    assert.equal(renewed.expiresAt, iso(T0 + 62000));
    const after = await isoStore.inspectLease({ taskId });
    assert.deepEqual(after.timeline.map((e) => e.type), ['acquired', 'renewed']);
  });

  it('非法输入统一 INVALID_INPUT 且不改写账本；meta/receipt 安全化；同 taskId 不同 scope/taskType 拒绝', async (t) => {
    const root = await makeRoot(t, 'tl-invalid-');
    const T0 = Date.UTC(2026, 11, 24, 16, 0, 0);
    let clock = T0;
    const store = createTaskLeaseStore({ dataRoot: root, now: () => clock });
    const taskId = buildTaskKey({ libraryId: 'lib-invalid', scopeId: 'amber', taskType: 'organize', windowKey: 'w-invalid' });
    const acq = await store.acquireLease({ taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000, operationId: 'op-invalid-1' });
    assert.equal(acq.acquired, true);
    const bytesBefore = await fsp.readFile(store.statePath);
    const cyclic = { name: 'loop' };
    cyclic.self = cyclic;
    const protoKey = JSON.parse('{"__proto__":{"polluted":true}}');
    const invalidCalls = [
      ['acquireLease null 参数', 'acquireLease', null, undefined],
      ['acquireLease 未知 taskType', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'merge', instanceId: 'inst-B' }, 'invalid-task-type'],
      ['acquireLease scopeId 含斜杠', 'acquireLease', { taskId, scopeId: 'bad/scope', taskType: 'organize', instanceId: 'inst-B' }, undefined],
      ['acquireLease scopeId 大写 Global', 'acquireLease', { taskId, scopeId: 'Global', taskType: 'organize', instanceId: 'inst-B' }, undefined],
      ['acquireLease instanceId 空', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: '' }, 'invalid-instance-id'],
      ['acquireLease instanceId 含控制字符', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'x' + String.fromCharCode(0) + 'y' }, 'invalid-instance-id'],
      ['acquireLease leaseTtlMs 0', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', leaseTtlMs: 0 }, 'invalid-lease-ttl'],
      ['acquireLease leaseTtlMs -5', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', leaseTtlMs: -5 }, 'invalid-lease-ttl'],
      ['acquireLease leaseTtlMs 小数', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', leaseTtlMs: 1.5 }, 'invalid-lease-ttl'],
      ['acquireLease operationId 含空格', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', operationId: 'bad op' }, undefined],
      ['acquireLease meta 含函数', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', meta: { fn: () => 1 } }, 'invalid-meta'],
      ['acquireLease meta 循环引用', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', meta: cyclic }, 'invalid-meta'],
      ['acquireLease meta 含 __proto__ 键', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', meta: protoKey }, 'invalid-meta'],
      ['acquireLease meta 超字节上限', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', meta: { blob: 'x'.repeat(5000) } }, 'invalid-meta'],
      ['acquireLease meta 非普通对象(Date)', 'acquireLease', { taskId, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B', meta: { at: new Date(T0) } }, 'invalid-meta'],
      ['acquireLease taskId 非法', 'acquireLease', { taskId: 'bad id!', scopeId: 'amber', taskType: 'organize', instanceId: 'inst-B' }, 'invalid-task-id'],
      ['renewLease term=0', 'renewLease', { taskId, instanceId: 'inst-A', term: 0, leaseTtlMs: 60000 }, 'invalid-term'],
      ['renewLease term 小数', 'renewLease', { taskId, instanceId: 'inst-A', term: 1.5, leaseTtlMs: 60000 }, 'invalid-term'],
      ['renewLease instanceId 空', 'renewLease', { taskId, instanceId: '', term: 1, leaseTtlMs: 60000 }, 'invalid-instance-id'],
      ['assertTermActive term=-1', 'assertTermActive', { taskId, instanceId: 'inst-A', term: -1 }, 'invalid-term'],
      ['markCommitted operationId 含斜杠', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'a/b', effectDigest: 'digest-x', receipt: {} }, undefined],
      ['markCommitted effectDigest 空', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-1', effectDigest: '', receipt: {} }, 'invalid-effect-digest'],
      ['markCommitted receipt NaN', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-2', effectDigest: 'digest-x', receipt: { n: NaN } }, 'invalid-receipt'],
      ['markCommitted receipt 含函数', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-3', effectDigest: 'digest-x', receipt: { fn: () => 1 } }, 'invalid-receipt'],
      ['markCommitted receipt 含 bigint', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-4', effectDigest: 'digest-x', receipt: { n: 1n } }, 'invalid-receipt'],
      ['markCommitted receipt 循环引用', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-5', effectDigest: 'digest-x', receipt: cyclic }, 'invalid-receipt'],
      ['markCommitted receipt 含 __proto__ 键', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-6', effectDigest: 'digest-x', receipt: protoKey }, 'invalid-receipt'],
      ['markCommitted receipt 超字节上限', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-7', effectDigest: 'digest-x', receipt: { blob: 'y'.repeat(9000) } }, 'invalid-receipt'],
      ['markCommitted receipt 嵌套超深', 'markCommitted', { taskId, instanceId: 'inst-A', term: 1, operationId: 'op-x-8', effectDigest: 'digest-x', receipt: { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 1 } } } } } } } } } } }, 'invalid-receipt'],
      ['releaseLease reason 空串', 'releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: '' }, 'invalid-reason'],
      ['releaseLease reason 含控制字符', 'releaseLease', { taskId, instanceId: 'inst-A', term: 1, reason: 'bad' + String.fromCharCode(10) + 'reason' }, 'invalid-reason'],
      ['inspectLease taskId 非法', 'inspectLease', { taskId: '' }, 'invalid-task-id'],
      ['listLeases status 非法', 'listLeases', { status: 'paused' }, 'invalid-status'],
      ['listLeases taskType 非法', 'listLeases', { taskType: 'merge' }, 'invalid-task-type'],
      ['listLeases scopeId 非法', 'listLeases', { scopeId: 'bad/scope' }, undefined],
      ['acquireLease scopeId null', 'acquireLease', { taskId, scopeId: null, taskType: 'organize', instanceId: 'inst-B' }, 'invalid-scope-id'],
      ['acquireLease scopeId 数字', 'acquireLease', { taskId, scopeId: 123, taskType: 'organize', instanceId: 'inst-B' }, 'invalid-scope-id'],
      ['listLeases scopeId 数字', 'listLeases', { scopeId: 123 }, 'invalid-scope-id'],
      ['listLeases null 参数', 'listLeases', null, undefined],
    ];
    for (const [label, method, args, reason] of invalidCalls) {
      await assert.rejects(store[method](args), (err) => {
        assert.ok(err instanceof StorageError, label + ': ' + String(err));
        assert.equal(err.code, 'INVALID_INPUT', label + ' 实际 code=' + err.code + ' msg=' + err.message);
        if (reason !== undefined) assert.equal(err.details && err.details.reason, reason, label + ' details.reason=' + (err.details && err.details.reason));
        return true;
      });
    }
    assert.deepEqual(await fsp.readFile(store.statePath), bytesBefore, '所有 INVALID_INPUT 拒绝均不得改写账本');
    // 同一 taskId 绑定不同 scopeId / taskType：拒绝而非串写
    await assert.rejects(store.acquireLease({ taskId, scopeId: 'blue', taskType: 'organize', instanceId: 'inst-B', leaseTtlMs: 60000 }), (err) => {
      assert.equal(err.code, 'INVALID_INPUT');
      assert.equal(err.details.reason, 'task-identity-mismatch');
      return true;
    });
    await assert.rejects(store.acquireLease({ taskId, scopeId: 'amber', taskType: 'forgetting', instanceId: 'inst-B', leaseTtlMs: 60000 }), (err) => {
      assert.equal(err.code, 'INVALID_INPUT');
      assert.equal(err.details.reason, 'task-identity-mismatch');
      return true;
    });
    assert.deepEqual(await fsp.readFile(store.statePath), bytesBefore);
    // 合法 meta 与 receipt 经安全化后落盘（对象内 undefined 跳过、数组内 undefined 变 null）
    clock = T0 + 1000;
    const taskId2 = buildTaskKey({ libraryId: 'lib-invalid', scopeId: 'amber', taskType: 'organize', windowKey: 'w-invalid-2' });
    const acq2 = await store.acquireLease({ taskId: taskId2, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-A', leaseTtlMs: 60000, operationId: 'op-invalid-2', meta: { note: 'm', skip: undefined, list: [1, undefined, 'z', null] } });
    assert.equal(acq2.acquired, true);
    const rec2 = await store.inspectLease({ taskId: taskId2 });
    assert.deepEqual(rec2.timeline[0].meta, { note: 'm', list: [1, null, 'z', null] });
    const com2 = await store.markCommitted({ taskId: taskId2, instanceId: 'inst-A', term: 1, operationId: 'op-invalid-2c', effectDigest: 'digest-x2', receipt: { skip: undefined, list: [true, undefined], keep: 0 } });
    assert.equal(com2.committed, true);
    assert.deepEqual(com2.receipt, { list: [true, null], keep: 0 });
    const rec2b = await store.inspectLease({ taskId: taskId2 });
    assert.deepEqual(rec2b.completion.receipt, { list: [true, null], keep: 0 });
    assert.equal(rec2b.status, 'completed');
  });
});


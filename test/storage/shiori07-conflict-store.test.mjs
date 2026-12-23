import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createConflictStore,
  CONFLICT_DIR_NAME,
  CONFLICT_STATE_FILE,
  OPERATION_CONFLICT,
  PERSONA_FROZEN,
  UNAUTHORIZED,
} from '../../src/storage/conflict-store.mjs';
import { StorageError } from '../../src/storage/errors.mjs';

const BASE = '# 人设卡\n\n第一段：共同底色。\n\n第二段：旧说法。\n\n第三段：共同结尾。';
const CURRENT = '# 人设卡\n\n第一段：共同底色。\n\n第二段：现行说法。\n\n第三段：共同结尾。';
const PROPOSED = '# 人设卡\n\n第一段：共同底色。\n\n第二段：提议说法。\n\n第三段：共同结尾。';

const T_BASE = '# 专题\n\n共同开头。\n\n争议段：原版。\n\n无关段：原样。';
const T_CURRENT = '# 专题\n\n共同开头。\n\n争议段：现行。\n\n无关段：现行后改。';
const T_PROPOSED = '# 专题\n\n共同开头。\n\n争议段：提议。\n\n无关段：原样。';
const T_LATEST = '# 专题\n\n共同开头。\n\n争议段：现行。\n\n无关段：现行后改。\n\n新增无关段：后来补充。';
const T_REJECT_EXPECTED = '# 专题\n\n共同开头。\n\n争议段：原版。\n\n无关段：现行后改。\n\n新增无关段：后来补充。';

const ADMIN_AUTH = async () => ({ allowed: true, admin: true });

async function tmpRoot(t, prefix = 'shiori04-conflict-') {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });
  return dir;
}

function makeClock(start = '2026-12-23T00:00:00.000Z') {
  let ms = Date.parse(start);
  return () => {
    ms += 1000;
    return new Date(ms).toISOString();
  };
}

async function makeStore(t, options = {}) {
  const root = options.root ?? await tmpRoot(t);
  const clock = options.clock ?? makeClock();
  const authCalls = [];
  const defaultAuthorize = async (req, access) => {
    authCalls.push({ req, access });
    return { allowed: true, admin: true };
  };
  const factoryOptions = {
    dataRoot: root,
    now: options.now ?? clock,
    authorize: Object.hasOwn(options, 'authorize') ? options.authorize : defaultAuthorize,
  };
  if (Object.hasOwn(options, 'verifyAdmin')) factoryOptions.verifyAdmin = options.verifyAdmin;
  if (options.lockTimeoutMs !== undefined) factoryOptions.lockTimeoutMs = options.lockTimeoutMs;
  if (options.lockRetryMs !== undefined) factoryOptions.lockRetryMs = options.lockRetryMs;
  const store = createConflictStore(factoryOptions);
  return { root, store, clock, authCalls };
}

function stateFilePath(root, scopeId) {
  return path.join(root, CONFLICT_DIR_NAME, 'scopes', scopeId, CONFLICT_STATE_FILE);
}

function personaCandidate(overrides = {}) {
  return {
    kind: 'persona',
    target: 'amber',
    base: BASE,
    current: CURRENT,
    proposed: PROPOSED,
    baseRevision: 'rev-base',
    currentRevision: 'rev-current',
    group: null,
    reason: 'persona-concurrent',
    ...overrides,
  };
}

function topicCandidate(overrides = {}) {
  return {
    kind: 'topic',
    target: 'topic-demo',
    base: 'SECRET_BASE_ALPHA',
    current: 'SECRET_CURRENT_BETA',
    proposed: 'SECRET_PROPOSED_GAMMA',
    baseRevision: 'topic-rev-base',
    currentRevision: 'topic-rev-current',
    hunks: [{ type: 'conflict', base: 'b', current: 'c', proposed: 'p' }],
    group: ['g1'],
    reason: 'overlap',
    ...overrides,
  };
}

function expectStorageError(code) {
  return (err) => {
    assert.ok(err instanceof StorageError, '应抛出 StorageError，实际为: ' + err);
    assert.equal(err.code, code);
    return true;
  };
}

async function rejectsWith(promise, code) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof StorageError, '应抛出 StorageError，实际为: ' + err);
    assert.equal(err.code, code);
    return err;
  }
  assert.fail('应当拒绝，但成功返回');
}

async function rewriteState(root, scopeId, mutate) {
  const file = stateFilePath(root, scopeId);
  const state = JSON.parse(await fsp.readFile(file, 'utf8'));
  await mutate(state);
  await fsp.writeFile(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

async function seedPersona(t, options = {}) {
  const harness = await makeStore(t, options);
  const receipt = await harness.store.recordPersonaConflictAndFreeze({
    scopeId: options.scopeId ?? 'amber',
    candidate: personaCandidate(options.candidate ?? {}),
    operationId: options.recordOpId ?? 'op-record-persona-1',
    actor: 'actor-owner',
  });
  return { ...harness, receipt };
}

describe('物理库归一、故障关闭与重启持久化', () => {
  it('拒绝非绝对 dataRoot，并用规范路径建立状态目录', async (t) => {
    assert.throws(() => createConflictStore({ dataRoot: 'relative/path' }), expectStorageError('INVALID_INPUT'));
    assert.throws(() => createConflictStore({ dataRoot: '' }), expectStorageError('INVALID_INPUT'));
    assert.throws(() => createConflictStore({ dataRoot: path.join(os.tmpdir(), 'x'), now: 'not-fn' }), expectStorageError('INVALID_INPUT'));
    assert.throws(() => createConflictStore({ dataRoot: path.join(os.tmpdir(), 'x'), authorize: 123 }), expectStorageError('INVALID_INPUT'));

    const { root, store } = await makeStore(t);
    const receipt = await store.recordCandidate({
      scopeId: 'amber',
      ...topicCandidate(),
      operationId: 'op-path-1',
      actor: 'tester',
    });
    assert.equal(receipt.status, 'pending');
    const stateFile = stateFilePath(root, 'amber');
    const raw = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
    assert.equal(raw.scopeId, 'amber');
    assert.equal(raw.candidates[receipt.candidateId].status, 'pending');
  });

  it('同一物理 dataRoot 的别名（尾分隔符/Windows 大小写）共享同一份候选与冻结', async (t) => {
    const root = await tmpRoot(t);
    const clock = makeClock();
    const first = createConflictStore({ dataRoot: root, now: clock, authorize: ADMIN_AUTH });
    const alias = process.platform === 'win32' ? root.toUpperCase() : root + path.sep;
    const second = createConflictStore({ dataRoot: alias, now: clock, authorize: ADMIN_AUTH });

    const receipt = await first.recordPersonaConflictAndFreeze({
      scopeId: 'amber',
      candidate: personaCandidate(),
      operationId: 'op-alias-1',
      actor: 'owner',
    });
    assert.equal(await second.isPersonaFrozen('amber'), true);
    const state = await second.getPersonaFreezeState('amber');
    assert.equal(state.candidateId, receipt.candidateId);
    const detail = await second.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'ok' });
    assert.equal(detail.proposed, PROPOSED);
    const summaries = await second.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].candidateId, receipt.candidateId);

    // 反向写入后第一实例也立即可见（无进程内缓存，始终读磁盘）。
    const topic = await second.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-alias-topic', actor: 'owner' });
    const listFromFirst = await first.listCandidateSummaries({ scopeId: 'amber' });
    assert.ok(listFromFirst.some((s) => s.candidateId === topic.candidateId));
  });

  it('重启后候选、三版正文、冻结状态、操作幂等与审计历史完整可读', async (t) => {
    const root = await tmpRoot(t);
    const clock = makeClock();
    const first = createConflictStore({ dataRoot: root, now: clock, authorize: ADMIN_AUTH });
    const personaReceipt = await first.recordPersonaConflictAndFreeze({
      scopeId: 'amber',
      candidate: personaCandidate(),
      operationId: 'op-restart-persona',
      actor: 'owner',
    });
    const topicReceipt = await first.recordCandidate({
      scopeId: 'amber',
      ...topicCandidate(),
      operationId: 'op-restart-topic',
      actor: 'writer',
    });
    const deferred = await first.resolveCandidate({
      scopeId: 'amber',
      candidateId: personaReceipt.candidateId,
      resolution: 'defer',
      operationId: 'op-restart-defer',
      actor: 'owner',
      access: 'admin',
    });
    assert.equal(deferred.status, 'deferred');

    const second = createConflictStore({ dataRoot: root, now: clock, authorize: ADMIN_AUTH });
    assert.equal(await second.isPersonaFrozen('amber'), true);
    const freeze = await second.getPersonaFreezeState('amber');
    assert.deepEqual(
      { frozen: freeze.frozen, candidateId: freeze.candidateId, frozenAt: freeze.frozenAt, frozenRevision: freeze.frozenRevision },
      { frozen: true, candidateId: personaReceipt.candidateId, frozenAt: personaReceipt.frozenAt, frozenRevision: 'rev-current' },
    );
    const detail = await second.readCandidateDetail({ scopeId: 'amber', candidateId: personaReceipt.candidateId, access: 'admin' });
    assert.equal(detail.base, BASE);
    assert.equal(detail.current, CURRENT);
    assert.equal(detail.proposed, PROPOSED);
    assert.equal(detail.status, 'deferred');
    assert.equal(detail.frozen, true);
    assert.ok(Array.isArray(detail.hunks) && detail.hunks.length > 0);
    const topicDetail = await second.readCandidateDetail({ scopeId: 'amber', candidateId: topicReceipt.candidateId, access: 'ok' });
    assert.equal(topicDetail.current, 'SECRET_CURRENT_BETA');
    assert.deepEqual(topicDetail.group, ['g1']);
    const history = await second.listResolutionHistory({ scopeId: 'amber', candidateId: personaReceipt.candidateId });
    assert.equal(history.length, 1);
    assert.equal(history[0].resolution, 'defer');
    assert.equal(history[0].operationId, 'op-restart-defer');

    // 重启后同一 operationId 同载荷仍然是幂等重放，不会新建候选。
    const replay = await second.recordPersonaConflictAndFreeze({
      scopeId: 'amber',
      candidate: personaCandidate(),
      operationId: 'op-restart-persona',
      actor: 'owner',
    });
    assert.deepEqual(replay, personaReceipt);
    const summaries = await second.listCandidateSummaries({ scopeId: 'amber', kind: 'persona' });
    assert.equal(summaries.length, 1);
  });

  it('状态 JSON 损坏/非法 UTF-8/结构非法时 fail-closed 且不覆盖原文件', async (t) => {
    const { root, store } = await makeStore(t);
    await store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-corrupt-seed', actor: 'tester' });
    const file = stateFilePath(root, 'amber');

    await fsp.writeFile(file, '{ broken json', 'utf8');
    const brokenText = await fsp.readFile(file, 'utf8');
    const store2 = createConflictStore({ dataRoot: root, now: makeClock(), authorize: async () => true });
    await assert.rejects(() => store2.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-corrupt-2', actor: 'tester' }), expectStorageError('INVALID_STATE'));
    await assert.rejects(() => store2.listCandidateSummaries({ scopeId: 'amber' }), expectStorageError('INVALID_STATE'));
    await assert.rejects(() => store2.getPersonaFreezeState('amber'), expectStorageError('INVALID_STATE'));
    assert.equal(await fsp.readFile(file, 'utf8'), brokenText, '损坏文件不得被静默覆盖');

    await fsp.writeFile(file, Buffer.from([0xff, 0xfe, 0xfd, 0x00]));
    await assert.rejects(() => store2.listCandidateSummaries({ scopeId: 'amber' }), expectStorageError('INVALID_STATE'));

    await fsp.writeFile(file, JSON.stringify({ version: 1, scopeId: 'amber', candidates: {}, freeze: { frozen: 'yes' }, operations: {}, resolutionHistory: [] }), 'utf8');
    await assert.rejects(() => store2.getPersonaFreezeState('amber'), expectStorageError('INVALID_STATE'));

    await fsp.writeFile(file, JSON.stringify({ version: 1, scopeId: 'other', candidates: {}, freeze: { frozen: false, candidateId: null, frozenAt: null, frozenRevision: null, updatedAt: null }, operations: {}, resolutionHistory: [] }), 'utf8');
    await assert.rejects(() => store2.listCandidateSummaries({ scopeId: 'amber' }), expectStorageError('INVALID_STATE'));

    // 状态中已解决候选的结果版本被破坏，也必须 fail-closed。
    await fsp.writeFile(file, JSON.stringify({
      version: 1, scopeId: 'amber', candidates: {}, freeze: { frozen: false, candidateId: null, frozenAt: null, frozenRevision: null, updatedAt: null }, operations: {}, resolutionHistory: [],
    }).replace('"candidates":{}', '"candidates":{"c1":{"candidateId":"c1","kind":"topic","target":"t","status":"resolved","base":null,"current":"c","proposed":"p","baseRevision":null,"currentRevision":null,"hunks":null,"reason":null,"hint":null,"createdAt":"2026-12-23T00:00:00.000Z","resolvedAt":"2026-12-23T00:00:01.000Z","resolution":"keep-current","resolvedBody":"c","resultRevision":5}}'), 'utf8');
    await assert.rejects(() => store2.listCandidateSummaries({ scopeId: 'amber' }), expectStorageError('INVALID_STATE'));
  });

  it('存储目录被文件占用时 fail-closed 抛结构化 StorageError', async (t) => {
    const root = await tmpRoot(t);
    await fsp.writeFile(path.join(root, CONFLICT_DIR_NAME), 'occupied', 'utf8');
    const store = createConflictStore({ dataRoot: root, now: makeClock(), authorize: async () => true });
    await assert.rejects(
      () => store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-occupied-1', actor: 'tester' }),
      (err) => {
        assert.ok(err instanceof StorageError);
        assert.equal(err.code, 'IO_ERROR');
        return true;
      },
    );
    assert.equal(await fsp.readFile(path.join(root, CONFLICT_DIR_NAME), 'utf8'), 'occupied');
    await assert.rejects(() => store.listCandidateSummaries({ scopeId: 'amber' }), (err) => err instanceof StorageError && err.code === 'IO_ERROR');
  });

  it('状态文件路径被目录占用时 list 也 fail-closed', async (t) => {
    const { root, store } = await makeStore(t);
    const file = stateFilePath(root, 'amber');
    await fsp.mkdir(file, { recursive: true });
    await assert.rejects(() => store.listCandidateSummaries({ scopeId: 'amber' }), (err) => err instanceof StorageError && err.code === 'IO_ERROR');
    await assert.rejects(() => store.isPersonaFrozen('amber'), (err) => err instanceof StorageError && err.code === 'IO_ERROR');
  });

  it('锁被占用时 fail-closed 抛 LOCK_BUSY，不产生半次写入', async (t) => {
    const root = await tmpRoot(t);
    const guard = path.join(root, '.shiori-lock.guard');
    await fsp.mkdir(guard, { recursive: true });
    await fsp.writeFile(path.join(guard, 'occupied'), 'x', 'utf8');
    const store = createConflictStore({ dataRoot: root, now: makeClock(), authorize: async () => true, lockTimeoutMs: 120, lockRetryMs: 20 });
    await assert.rejects(
      () => store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-lock-1', actor: 'tester' }),
      expectStorageError('LOCK_BUSY'),
    );
    await assert.rejects(() => fsp.access(stateFilePath(root, 'amber')), (err) => err.code === 'ENOENT');
    await fsp.rm(guard, { recursive: true, force: true });
  });
});

describe('Topic/Core 候选保存、脱敏摘要与幂等', () => {
  it('摘要字段固定脱敏，绝不泄露 base/current/proposed/hunks 正文', async (t) => {
    const { store } = await makeStore(t);
    const receipt = await store.recordCandidate({
      scopeId: 'amber',
      ...topicCandidate(),
      operationId: 'op-summary-1',
      actor: 'tester',
    });
    assert.match(receipt.candidateId, /^[0-9a-f]{64}$/);
    assert.equal(receipt.status, 'pending');
    assert.equal(receipt.frozen, false);

    const summaries = await store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);
    const summary = summaries[0];
    assert.deepEqual(Object.keys(summary).sort(), ['candidateId', 'createdAt', 'frozen', 'hint', 'kind', 'reason', 'status', 'target']);
    assert.equal(summary.candidateId, receipt.candidateId);
    assert.equal(summary.kind, 'topic');
    assert.equal(summary.target, 'topic-demo');
    assert.equal(summary.status, 'pending');
    assert.equal(summary.reason, 'overlap');
    assert.equal(summary.frozen, false);
    assert.equal(typeof summary.hint, 'string');
    assert.ok(summary.hint.length > 0);
    const serialized = JSON.stringify(summaries);
    for (const secret of ['SECRET_BASE_ALPHA', 'SECRET_CURRENT_BETA', 'SECRET_PROPOSED_GAMMA', 'conflict base c']) {
      assert.equal(serialized.includes(secret), false, '摘要不得包含正文/差异标记: ' + secret);
    }
    assert.equal(JSON.stringify(summary).includes('hunks'), false);
  });

  it('同一 operationId 同载荷幂等重放返回同一回执，不新增候选', async (t) => {
    const { store } = await makeStore(t);
    const input = { scopeId: 'amber', ...topicCandidate(), operationId: 'op-idem-1', actor: 'tester' };
    const first = await store.recordCandidate(input);
    const replay = await store.recordCandidate({ ...input, hunks: input.hunks.map((h) => ({ ...h })), group: [...input.group] });
    assert.deepEqual(replay, first);
    const summaries = await store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);

    const other = await store.recordCandidate({ ...input, operationId: 'op-idem-2' });
    assert.notEqual(other.candidateId, first.candidateId);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' })).length, 2);
    assert.deepEqual(await store.recordCandidate(input), first);
  });

  it('同一 operationId 异参拒绝 OPERATION_CONFLICT，候选集不变', async (t) => {
    const { store } = await makeStore(t);
    const baseInput = { scopeId: 'amber', ...topicCandidate(), operationId: 'op-conflict-1', actor: 'tester' };
    const first = await store.recordCandidate(baseInput);
    for (const changed of [
      { ...baseInput, proposed: 'SECRET_OTHER_GAMMA' },
      { ...baseInput, kind: 'core' },
      { ...baseInput, target: 'other-target' },
      { ...baseInput, actor: 'another-actor' },
      { ...baseInput, reason: 'different-reason' },
    ]) {
      await assert.rejects(() => store.recordCandidate(changed), expectStorageError(OPERATION_CONFLICT));
    }
    const summaries = await store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].candidateId, first.candidateId);
  });

  it('kind 过滤、target 过滤、core 候选与非法输入校验', async (t) => {
    const { store } = await makeStore(t);
    const topic1 = await store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-filter-t1', actor: 'a' });
    const topic2 = await store.recordCandidate({ scopeId: 'amber', ...topicCandidate({ target: 'topic-other' }), operationId: 'op-filter-t2', actor: 'a' });
    const core1 = await store.recordCandidate({
      scopeId: 'amber',
      ...topicCandidate({ kind: 'core', target: 'core', base: 'core-base', current: 'core-current', proposed: 'core-proposed' }),
      operationId: 'op-filter-c1',
      actor: 'a',
    });
    const recv = await store.recordCandidate({
      scopeId: 'amber',
      ...topicCandidate(),
      operationId: 'op-computed-hunks',
      actor: 'a',
      hunks: undefined,
    });
    const detail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: recv.candidateId, access: 'ok' });
    assert.ok(Array.isArray(detail.hunks) && detail.hunks.length > 0, '未提供 hunks 时应按 conflict-merge 计算三版差异');

    const all = await store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(all.length, 4);
    const topics = await store.listCandidateSummaries({ scopeId: 'amber', kind: 'topic' });
    assert.ok(topics.length >= 3);
    assert.ok(topics.every((s) => s.kind === 'topic'));
    assert.ok(topics.some((s) => s.candidateId === topic1.candidateId));
    assert.ok(topics.some((s) => s.candidateId === topic2.candidateId));
    const cores = await store.listCandidateSummaries({ scopeId: 'amber', kind: 'core' });
    assert.deepEqual(cores.map((s) => s.candidateId), [core1.candidateId]);
    const byTarget = await store.listCandidateSummaries({ scopeId: 'amber', target: 'topic-other' });
    assert.deepEqual(byTarget.map((s) => s.candidateId), [topic2.candidateId]);

    await assert.rejects(() => store.recordCandidate({ scopeId: 'amber', ...personaCandidate(), operationId: 'op-persona-wrong', actor: 'a' }), expectStorageError('INVALID_INPUT'));
    await assert.rejects(() => store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'bad op', actor: 'a' }), expectStorageError('INVALID_INPUT'));
    await assert.rejects(() => store.recordCandidate({ scopeId: '..', ...topicCandidate(), operationId: 'op-bad-scope', actor: 'a' }), expectStorageError('INVALID_INPUT'));
    await assert.rejects(() => store.recordCandidate({ scopeId: 'amber', ...topicCandidate({ current: 123 }), operationId: 'op-bad-current', actor: 'a' }), expectStorageError('INVALID_INPUT'));
    await assert.rejects(() => store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-bad-actor', actor: { id: 'x' } }), expectStorageError('INVALID_INPUT'));
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' })).length, 4);
  });
});

describe('人设同事务冻结（T16）', () => {
  it('首个候选与冻结一次原子落盘，冻结状态/摘要/详情可查', async (t) => {
    const { store, root } = await makeStore(t);
    const receipt = await store.recordPersonaConflictAndFreeze({
      scopeId: 'amber',
      candidate: personaCandidate(),
      operationId: 'op-freeze-1',
      actor: 'actor-owner',
    });
    assert.equal(receipt.kind, 'persona');
    assert.equal(receipt.status, 'pending');
    assert.equal(receipt.frozen, true);
    assert.equal(receipt.frozenRevision, 'rev-current');
    assert.equal(receipt.freeze.frozen, true);
    assert.equal(receipt.freeze.candidateId, receipt.candidateId);

    const state = await store.getPersonaFreezeState('amber');
    assert.equal(state.frozen, true);
    assert.equal(state.candidateId, receipt.candidateId);
    assert.equal(state.frozenAt, receipt.frozenAt);
    assert.equal(state.frozenRevision, 'rev-current');
    assert.equal(await store.isPersonaFrozen('amber'), true);
    await assert.rejects(() => store.assertPersonaWritable('amber'), (err) => {
      assert.ok(err instanceof StorageError);
      assert.equal(err.code, PERSONA_FROZEN);
      assert.equal(err.details.candidateId, receipt.candidateId);
      return true;
    });

    // 同一份 state.json 同时包含候选与冻结标记。
    const disk = JSON.parse(await fsp.readFile(stateFilePath(root, 'amber'), 'utf8'));
    assert.equal(disk.candidates[receipt.candidateId].status, 'pending');
    assert.equal(disk.freeze.frozen, true);
    assert.equal(disk.freeze.candidateId, receipt.candidateId);

    const summaries = await store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].frozen, true);
    assert.equal(summaries[0].status, 'pending');
    assert.equal(JSON.stringify(summaries).includes('第二段'), false);

    const detail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'admin' });
    assert.equal(detail.frozen, true);
    assert.equal(detail.freeze.candidateId, receipt.candidateId);
    assert.equal(detail.base, BASE);
    assert.equal(detail.current, CURRENT);
    assert.equal(detail.proposed, PROPOSED);
  });

  it('已冻结时新调用（不同 operationId）直接拒 PERSONA_FROZEN，绝不产生第二个候选', async (t) => {
    const { store } = await seedPersona(t);
    const secondSamePayload = await rejectsWith(
      store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-freeze-2', actor: 'agent-b' }),
      PERSONA_FROZEN,
    );
    assert.equal(secondSamePayload.details.frozen, true);
    await assert.rejects(
      () => store.recordPersonaConflictAndFreeze({
        scopeId: 'amber',
        candidate: personaCandidate({ proposed: CURRENT + '\n\n第四段：另一个提议。' }),
        operationId: 'op-freeze-3',
        actor: 'agent-c',
      }),
      expectStorageError(PERSONA_FROZEN),
    );
    const summaries = await store.listCandidateSummaries({ scopeId: 'amber', kind: 'persona' });
    assert.equal(summaries.length, 1);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber', includeResolved: true })).length, 1);
    assert.equal(await store.isPersonaFrozen('amber'), true);
  });

  it('同 operationId 同载荷幂等重放优先于冻结拒绝；同号异参仍拒 OPERATION_CONFLICT', async (t) => {
    const { store, receipt } = await seedPersona(t, { recordOpId: 'op-freeze-replay' });
    const replay = await store.recordPersonaConflictAndFreeze({
      scopeId: 'amber',
      candidate: personaCandidate(),
      operationId: 'op-freeze-replay',
      actor: 'actor-owner',
    });
    assert.deepEqual(replay, receipt);
    await assert.rejects(
      () => store.recordPersonaConflictAndFreeze({
        scopeId: 'amber',
        candidate: personaCandidate({ proposed: '篡改后的提议' }),
        operationId: 'op-freeze-replay',
        actor: 'actor-owner',
      }),
      expectStorageError(OPERATION_CONFLICT),
    );
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' })).length, 1);
  });

  it('scopeId 隔离：冻结 A 不影响 B，也不阻塞同库 Topic/Core 候选写入', async (t) => {
    const { store } = await makeStore(t);
    const frozenA = await store.recordPersonaConflictAndFreeze({
      scopeId: 'scope-a',
      candidate: personaCandidate({ target: 'scope-a' }),
      operationId: 'op-iso-a1',
      actor: 'owner-a',
    });
    assert.equal(await store.isPersonaFrozen('scope-a'), true);
    assert.equal(await store.isPersonaFrozen('scope-b'), false);
    assert.equal(await store.assertPersonaWritable('scope-b'), true);
    assert.deepEqual(await store.getPersonaFreezeState('scope-b'), {
      scopeId: 'scope-b', frozen: false, candidateId: null, frozenAt: null, frozenRevision: null,
    });

    const frozenB = await store.recordPersonaConflictAndFreeze({
      scopeId: 'scope-b',
      candidate: personaCandidate({ target: 'scope-b' }),
      operationId: 'op-iso-b1',
      actor: 'owner-b',
    });
    assert.notEqual(frozenB.candidateId, frozenA.candidateId);
    assert.equal(await store.isPersonaFrozen('scope-a'), true);
    assert.equal(await store.isPersonaFrozen('scope-b'), true);

    // A 已冻结，但同库 Topic / Core 候选仍可正常写入。
    const topicA = await store.recordCandidate({ scopeId: 'scope-a', ...topicCandidate(), operationId: 'op-iso-a-topic', actor: 'writer' });
    const coreA = await store.recordCandidate({ scopeId: 'scope-a', ...topicCandidate({ kind: 'core', target: 'core' }), operationId: 'op-iso-a-core', actor: 'writer' });
    assert.ok(topicA.candidateId);
    assert.ok(coreA.candidateId);
    const aSummaries = await store.listCandidateSummaries({ scopeId: 'scope-a' });
    assert.equal(aSummaries.length, 3);
    assert.equal(aSummaries.filter((s) => s.kind === 'persona').length, 1);
    assert.equal(aSummaries.find((s) => s.kind === 'persona').frozen, true);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'scope-b' })).length, 1);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'scope-c' })).length, 0);
  });

  it('人设候选省略 target 时默认取 scopeId，冻结修订号缺失时为 null', async (t) => {
    const { store } = await makeStore(t);
    const cand = personaCandidate();
    delete cand.target;
    delete cand.currentRevision;
    delete cand.revision;
    const receipt = await store.recordPersonaConflictAndFreeze({
      scopeId: 'solo',
      candidate: cand,
      operationId: 'op-default-target',
      actor: 'owner',
    });
    assert.equal(receipt.target, 'solo');
    assert.equal(receipt.frozenRevision, null);
    assert.equal((await store.getPersonaFreezeState('solo')).frozenRevision, null);
  });
});

describe('权限分级读取', () => {
  it('未配置 authorize 或 authorize 拒绝时，详情与裁决一律 UNAUTHORIZED；摘要仍可用', async (t) => {
    const noAuth = await makeStore(t, { authorize: undefined });
    const r1 = await noAuth.store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-noauth-1', actor: 'owner' });
    await assert.rejects(() => noAuth.store.readCandidateDetail({ scopeId: 'amber', candidateId: r1.candidateId, access: 'admin' }), expectStorageError(UNAUTHORIZED));
    await assert.rejects(() => noAuth.store.resolveCandidate({
      scopeId: 'amber', candidateId: r1.candidateId, resolution: 'keep-current', operationId: 'op-noauth-resolve', actor: 'owner', access: 'admin',
    }), expectStorageError(UNAUTHORIZED));
    const summaries = await noAuth.store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);
    assert.equal(JSON.stringify(summaries).includes('第二段'), false);

    const deny = await makeStore(t, { authorize: async () => ({ allowed: false, reason: 'not-admin' }) });
    const r2 = await deny.store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-deny-1', actor: 'owner' });
    await assert.rejects(() => deny.store.readCandidateDetail({ scopeId: 'amber', candidateId: r2.candidateId, access: 'guest' }), expectStorageError(UNAUTHORIZED));
    await assert.rejects(() => deny.store.resolveCandidate({
      scopeId: 'amber', candidateId: r2.candidateId, resolution: 'keep-current', operationId: 'op-deny-resolve', actor: 'owner', access: 'guest',
    }), expectStorageError(UNAUTHORIZED));
    assert.equal(await deny.store.isPersonaFrozen('amber'), true);
    assert.equal((await deny.store.listResolutionHistory({ scopeId: 'amber' })).length, 0);
  });

  it('人设详情/裁决请求携带 requireAdmin=true 与 access，并支持可信 verifyAdmin 二次校验', async (t) => {
    const seen = [];
    const { store, root } = await makeStore(t, {
      authorize: async (req, access) => {
        seen.push({ req, access });
        return { allowed: true, admin: access === 'admin-token' };
      },
    });
    const receipt = await store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-auth-1', actor: 'owner' });

    // 只有普通权限（admin:false）访问人设详情 → 拒绝。
    await assert.rejects(() => store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'user-token' }), expectStorageError(UNAUTHORIZED));
    assert.equal(seen.at(-1).req.action, 'read-candidate-detail');
    assert.equal(seen.at(-1).req.kind, 'persona');
    assert.equal(seen.at(-1).req.requireAdmin, true);
    assert.equal(seen.at(-1).req.access, 'user-token');
    assert.equal(seen.at(-1).access, 'user-token');

    const detail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'admin-token' });
    assert.equal(detail.proposed, PROPOSED);

    // 普通 Topic 不要求管理权限，同一回调 admin:false 也放行。
    const topic = await store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-auth-topic', actor: 'owner' });
    const topicDetail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: topic.candidateId, access: 'user-token' });
    assert.equal(topicDetail.kind, 'topic');
    assert.equal(seen.at(-1).req.requireAdmin, false);
    assert.equal(seen.at(-1).req.access, 'user-token');

    // 显式提供 verifyAdmin 时，人设详情/裁决还须通过可信管理校验。
    const verifyCalls = [];
    const withVerify = createConflictStore({
      dataRoot: root,
      now: makeClock(),
      authorize: async () => true,
      verifyAdmin: async (access, req) => {
        verifyCalls.push({ access, action: req.action });
        return access === 'root-token';
      },
    });
    await assert.rejects(() => withVerify.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'user-token' }), expectStorageError(UNAUTHORIZED));
    assert.equal(verifyCalls.length, 1);
    assert.equal(verifyCalls[0].action, 'read-candidate-detail');
    const adminDetail = await withVerify.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'root-token' });
    assert.equal(adminDetail.current, CURRENT);
    // 普通 Topic 不触发 verifyAdmin。
    const topicViaVerify = await withVerify.readCandidateDetail({ scopeId: 'amber', candidateId: topic.candidateId, access: 'user-token' });
    assert.equal(topicViaVerify.kind, 'topic');
    assert.equal(verifyCalls.length, 2);
  });

  it('authorize 抛出异常或返回结构异常按 UNAUTHORIZED fail-closed；未知候选不泄露存在性', async (t) => {
    const throwing = await makeStore(t, { authorize: async () => { throw new Error('boom'); } });
    const r = await throwing.store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-throw-1', actor: 'owner' });
    const err = await rejectsWith(throwing.store.readCandidateDetail({ scopeId: 'amber', candidateId: r.candidateId, access: 'x' }), UNAUTHORIZED);
    assert.equal(err.details.reason, 'authorize-threw');

    const weird = await makeStore(t, { authorize: async () => 'yes' });
    await assert.rejects(() => weird.store.readCandidateDetail({ scopeId: 'amber', candidateId: r.candidateId, access: 'x' }), expectStorageError(UNAUTHORIZED));

    const okObj = await makeStore(t, { authorize: async () => ({ ok: true }) });
    const unknownErr = await rejectsWith(okObj.store.readCandidateDetail({ scopeId: 'amber', candidateId: 'missing', access: 'x' }), 'NOT_FOUND');
    assert.equal(unknownErr.code, 'NOT_FOUND');
    const denied = await makeStore(t, { authorize: async () => false });
    await assert.rejects(() => denied.store.readCandidateDetail({ scopeId: 'amber', candidateId: 'missing', access: 'x' }), expectStorageError(UNAUTHORIZED));
  });

  it('人设详情需要管理权限，普通摘要永不泄露人设三版正文', async (t) => {
    const { store } = await makeStore(t, { authorize: async (req) => req.kind !== 'persona' });
    const receipt = await store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-leak-1', actor: 'owner' });
    await assert.rejects(() => store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'main' }), expectStorageError(UNAUTHORIZED));
    const summaries = await store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);
    const text = JSON.stringify(summaries);
    assert.equal(text.includes('第二段'), false);
    assert.equal(text.includes('共同底色'), false);
    assert.equal(text.includes('PROPOSED'), false);
    assert.equal('base' in summaries[0], false);
    assert.equal('current' in summaries[0], false);
    assert.equal('proposed' in summaries[0], false);
    assert.equal('hunks' in summaries[0], false);
  });
});

describe('五种裁决、幂等、stale、预算与审计（T17）', () => {
  it('keep-current：执行 applyWrite、落盘 resolved、解冻、清活跃提示并写审计', async (t) => {
    const { root, store, receipt } = await seedPersona(t);
    const writes = [];
    const res = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'keep-current',
      applyWrite: async (body, meta) => {
        writes.push({ body, meta });
        return { revision: 'rev-after-keep' };
      },
      operationId: 'op-resolve-keep-1',
      actor: 'admin-1',
      access: 'admin-token',
    });
    assert.equal(res.status, 'resolved');
    assert.equal(res.resolved, true);
    assert.equal(res.unfreeze, true);
    assert.equal(res.merged, CURRENT);
    assert.equal(res.frozen, false);
    assert.equal(res.resultRevision, 'rev-after-keep');
    assert.equal(res.candidateId, receipt.candidateId);
    assert.equal(res.actor, 'admin-1');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body, CURRENT);
    assert.equal(writes[0].meta.candidateId, receipt.candidateId);
    assert.equal(writes[0].meta.resolution, 'keep-current');
    assert.equal(writes[0].meta.scopeId, 'amber');
    assert.equal(writes[0].meta.operationId, 'op-resolve-keep-1');

    const freeze = await store.getPersonaFreezeState('amber');
    assert.equal(freeze.frozen, false);
    assert.equal(freeze.candidateId, null);
    assert.equal(freeze.frozenAt, null);
    assert.equal(freeze.frozenRevision, null);
    assert.equal(await store.isPersonaFrozen('amber'), false);
    assert.equal(await store.assertPersonaWritable('amber'), true);

    // 默认摘要清除活跃提示；显式 includeResolved/status 可回查且 frozen=false。
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' })).length, 0);
    const withResolved = await store.listCandidateSummaries({ scopeId: 'amber', includeResolved: true });
    assert.equal(withResolved.length, 1);
    assert.equal(withResolved[0].status, 'resolved');
    assert.equal(withResolved[0].frozen, false);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber', status: 'resolved' })).length, 1);

    const detail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'admin' });
    assert.equal(detail.status, 'resolved');
    assert.equal(detail.frozen, false);
    assert.equal(detail.resolution, 'keep-current');
    assert.equal(detail.resultRevision, 'rev-after-keep');
    assert.equal(detail.resolvedBody, CURRENT);
    assert.equal(detail.current, CURRENT);
    assert.equal(detail.base, BASE, '原三版审计信息保留');

    const history = await store.listResolutionHistory({ scopeId: 'amber' });
    assert.equal(history.length, 1);
    assert.equal(history[0].candidateId, receipt.candidateId);
    assert.equal(history[0].resolution, 'keep-current');
    assert.equal(history[0].actor, 'admin-1');
    assert.equal(history[0].resultRevision, 'rev-after-keep');
    assert.equal(history[0].operationId, 'op-resolve-keep-1');
    assert.equal(history[0].resolved, true);
    assert.equal(history[0].status, 'resolved');

    // 重新实例化后解冻与审计仍有效。
    const reopened = createConflictStore({ dataRoot: root, now: makeClock(), authorize: async () => true });
    assert.equal(await reopened.isPersonaFrozen('amber'), false);
    assert.equal((await reopened.listCandidateSummaries({ scopeId: 'amber' })).length, 0);
    assert.equal((await reopened.listResolutionHistory({ scopeId: 'amber', target: 'amber' })).length, 1);
    assert.equal((await reopened.listResolutionHistory({ scopeId: 'amber', candidateId: receipt.candidateId })).length, 1);
    assert.equal((await reopened.listResolutionHistory({ scopeId: 'amber', candidateId: 'other' })).length, 0);
    assert.equal((await reopened.listResolutionHistory({ scopeId: 'amber', target: 'other' })).length, 0);
  });

  it('accept-proposed / reject-both / manual 都按新正文落盘并解冻', async (t) => {
    // accept-proposed
    const accept = await seedPersona(t);
    const acceptWrites = [];
    const acceptRes = await accept.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: accept.receipt.candidateId,
      resolution: 'accept-proposed',
      applyWrite: async (body) => { acceptWrites.push(body); return { afterRevision: 'rev-proposed' }; },
      operationId: 'op-resolve-accept',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(acceptRes.status, 'resolved');
    assert.equal(acceptRes.merged, PROPOSED);
    assert.equal(acceptRes.resultRevision, 'rev-proposed');
    assert.equal(acceptWrites[0], PROPOSED);
    assert.equal(await accept.store.isPersonaFrozen('amber'), false);
    assert.equal((await accept.store.listCandidateSummaries({ scopeId: 'amber' })).length, 0);

    // applyWrite 也可直接返回新版本字符串作为结果修订号。
    const stringReceipt = await seedPersona(t);
    const stringRes = await stringReceipt.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: stringReceipt.receipt.candidateId,
      resolution: 'keep-current',
      applyWrite: async () => 'rev-from-apply-write',
      operationId: 'op-resolve-string-receipt',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(stringRes.resultRevision, 'rev-from-apply-write');
    assert.equal((await stringReceipt.store.listResolutionHistory({ scopeId: 'amber' }))[0].resultRevision, 'rev-from-apply-write');

    // reject-both（人设：争议段恢复为 base）
    const reject = await seedPersona(t);
    const rejectRes = await reject.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: reject.receipt.candidateId,
      resolution: 'reject-both',
      operationId: 'op-resolve-reject',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(rejectRes.status, 'resolved');
    assert.equal(rejectRes.merged, BASE);
    assert.equal(rejectRes.resolved, true);
    assert.equal(await reject.store.isPersonaFrozen('amber'), false);
    const rejectDetail = await reject.store.readCandidateDetail({ scopeId: 'amber', candidateId: reject.receipt.candidateId, access: 'admin' });
    assert.equal(rejectDetail.resolvedBody, BASE);
    assert.equal(rejectDetail.resolution, 'reject-both');

    // manual
    const manual = await seedPersona(t);
    const manualBody = '手工合并后的最终人设正文。\n\n保留双方关键信息。';
    const manualRes = await manual.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: manual.receipt.candidateId,
      resolution: 'manual',
      manualBody,
      applyWrite: async () => ({ newRevision: 'rev-manual' }),
      operationId: 'op-resolve-manual',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(manualRes.status, 'resolved');
    assert.equal(manualRes.merged, manualBody);
    assert.equal(manualRes.resultRevision, 'rev-manual');
    assert.equal(manualRes.resolved, true);
    assert.equal(await manual.store.isPersonaFrozen('amber'), false);
    const manualHistory = await manual.store.listResolutionHistory({ scopeId: 'amber' });
    assert.equal(manualHistory.length, 1);
    assert.equal(manualHistory[0].resolution, 'manual');
    assert.equal(manualHistory[0].resultRevision, 'rev-manual');

    // manual 缺少 manualBody 直接 INVALID_INPUT，且状态不变。
    const badManual = await seedPersona(t);
    await assert.rejects(() => badManual.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: badManual.receipt.candidateId,
      resolution: 'manual',
      operationId: 'op-resolve-bad-manual',
      actor: 'admin',
      access: 'admin',
    }), expectStorageError('INVALID_INPUT'));
    assert.equal(await badManual.store.isPersonaFrozen('amber'), true);
    assert.equal((await badManual.store.listResolutionHistory({ scopeId: 'amber' })).length, 0);
  });

  it('reject-both 只恢复争议段为 base，保留候选的无关改动与后续新增段落', async (t) => {
    const { store } = await makeStore(t);
    const receipt = await store.recordCandidate({
      scopeId: 'amber',
      kind: 'topic',
      target: 'topic-precise',
      base: T_BASE,
      current: T_CURRENT,
      proposed: T_PROPOSED,
      baseRevision: 'pt-base',
      currentRevision: 'pt-current',
      reason: 'overlap',
      operationId: 'op-precise-record',
      actor: 'writer',
    });
    const writes = [];
    const res = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'reject-both',
      latestCurrent: T_LATEST,
      applyWrite: async (body) => { writes.push(body); return { revision: 'pt-after' }; },
      operationId: 'op-precise-resolve',
      actor: 'admin',
      access: 'ok',
    });
    assert.equal(res.status, 'resolved');
    assert.equal(res.merged, T_REJECT_EXPECTED);
    assert.equal(writes[0], T_REJECT_EXPECTED);
    assert.equal(res.resultRevision, 'pt-after');
    const detail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'ok' });
    assert.equal(detail.resolvedBody, T_REJECT_EXPECTED);
    assert.equal(detail.frozen, false);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' })).length, 0);
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 1);
  });

  it('defer 保留候选为 deferred、人设保持冻结、记录审计；随后正式裁决可解冻', async (t) => {
    const { store, receipt } = await seedPersona(t);
    let applyWriteCalls = 0;
    const deferred = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'defer',
      applyWrite: async () => { applyWriteCalls += 1; return { revision: 'should-not-write' }; },
      operationId: 'op-defer-1',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(deferred.status, 'deferred');
    assert.equal(deferred.resolved, false);
    assert.equal(deferred.unfreeze, false);
    assert.equal(deferred.merged, CURRENT);
    assert.equal(deferred.frozen, true);
    assert.equal(deferred.candidateStatus, 'deferred');
    assert.equal(applyWriteCalls, 0);

    assert.equal(await store.isPersonaFrozen('amber'), true);
    const freeze = await store.getPersonaFreezeState('amber');
    assert.equal(freeze.frozen, true);
    assert.equal(freeze.candidateId, receipt.candidateId);
    await assert.rejects(() => store.assertPersonaWritable('amber'), expectStorageError(PERSONA_FROZEN));

    const summaries = await store.listCandidateSummaries({ scopeId: 'amber' });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].status, 'deferred');
    assert.equal(summaries[0].frozen, true);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber', status: 'deferred' })).length, 1);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber', status: 'pending' })).length, 0);
    const detail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'admin' });
    assert.equal(detail.status, 'deferred');
    assert.equal(detail.frozen, true);
    assert.equal(detail.deferredAt, deferred.deferredAt);

    const hist1 = await store.listResolutionHistory({ scopeId: 'amber', candidateId: receipt.candidateId });
    assert.equal(hist1.length, 1);
    assert.equal(hist1[0].resolution, 'defer');
    assert.equal(hist1[0].resolved, false);
    assert.equal(hist1[0].resultRevision, null);
    assert.equal(hist1[0].operationId, 'op-defer-1');

    // 同一 operationId 同载荷幂等重放不会重复写审计。
    const replay = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'defer',
      operationId: 'op-defer-1',
      actor: 'admin',
      access: 'admin',
    });
    assert.deepEqual(replay, deferred);
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 1);

    // 暂缓后正式解决：允许，并按新版本解除冻结。
    const resolved = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'accept-proposed',
      operationId: 'op-defer-then-accept',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.merged, PROPOSED);
    assert.equal(resolved.frozen, false);
    assert.equal(await store.isPersonaFrozen('amber'), false);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' })).length, 0);
    const hist2 = await store.listResolutionHistory({ scopeId: 'amber', candidateId: receipt.candidateId });
    assert.equal(hist2.length, 2);
    assert.deepEqual(hist2.map((h) => h.resolution), ['defer', 'accept-proposed']);
    assert.equal(hist2[1].resolved, true);
  });

  it('并发修改争议区时 resolveConflict 判 stale：不落盘、不解冻、不写审计、不调用 applyWrite', async (t) => {
    const { store, receipt } = await seedPersona(t);
    const concurrentlyEdited = CURRENT.replace('第二段：现行说法。', '第二段：打开裁决页后被并发改动。');
    assert.notEqual(concurrentlyEdited, CURRENT);
    let writeCalls = 0;
    const stale = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'keep-current',
      latestCurrent: concurrentlyEdited,
      applyWrite: async () => { writeCalls += 1; return { revision: 'x' }; },
      operationId: 'op-stale-1',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(stale.status, 'stale');
    assert.equal(stale.resolved, false);
    assert.equal(stale.unfreeze, false);
    assert.equal(stale.merged, null);
    assert.equal(typeof stale.reason, 'string');
    assert.ok(Array.isArray(stale.hunks) && stale.hunks.length > 0);
    assert.equal(stale.candidateStatus, 'pending');
    assert.equal(stale.frozen, true);
    assert.equal(writeCalls, 0);

    // 状态完全未落盘：仍冻结、候选 pending、无审计、operationId 未被占用。
    assert.equal(await store.isPersonaFrozen('amber'), true);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' }))[0].status, 'pending');
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 0);
    const detail = await store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'admin' });
    assert.equal(detail.status, 'pending');
    assert.equal(detail.current, CURRENT);
    assert.equal(detail.resolvedBody, null);
    assert.equal(detail.resolution, null);

    // stale 不占用 operationId：用同号以正确最新正文重新裁决可成功。
    const retried = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'keep-current',
      operationId: 'op-stale-1',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(retried.status, 'resolved');
    assert.equal(retried.merged, CURRENT);
    assert.equal(await store.isPersonaFrozen('amber'), false);
  });

  it('超过 maxChars 返回 budget-exceeded：不落盘、不解冻、不调用 applyWrite', async (t) => {
    const { store, receipt } = await seedPersona(t);
    let writeCalls = 0;
    const over = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'accept-proposed',
      maxChars: 5,
      applyWrite: async () => { writeCalls += 1; return { revision: 'never' }; },
      operationId: 'op-budget-1',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(over.status, 'budget-exceeded');
    assert.equal(over.resolved, false);
    assert.equal(over.unfreeze, false);
    assert.equal(over.merged, null);
    assert.equal(over.actualChars, PROPOSED.length);
    assert.equal(over.maxChars, 5);
    assert.equal(over.frozen, true);
    assert.equal(over.candidateStatus, 'pending');
    assert.equal(writeCalls, 0);
    assert.equal(await store.isPersonaFrozen('amber'), true);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' }))[0].status, 'pending');
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 0);
  });

  it('裁决幂等：同 operationId 同参只 applyWrite 一次并返回原结果；异参 OPERATION_CONFLICT；重启仍幂等', async (t) => {
    const root = await tmpRoot(t);
    const clock = makeClock();
    let writeCalls = 0;
    const store = createConflictStore({ dataRoot: root, now: clock, authorize: ADMIN_AUTH });
    const receipt = await store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-idem-res-record', actor: 'owner' });
    const input = {
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'keep-current',
      operationId: 'op-idem-resolve-1',
      actor: 'admin',
      access: 'admin',
    };
    const first = await store.resolveCandidate({
      ...input,
      applyWrite: async (body) => { writeCalls += 1; assert.equal(body, CURRENT); return { revision: 'rev-idem-1' }; },
    });
    assert.equal(writeCalls, 1);
    assert.equal(first.status, 'resolved');

    const replayInput = { ...input, applyWrite: async () => { writeCalls += 1; return { revision: 'rev-different-ignored' }; } };
    const replay = await store.resolveCandidate(replayInput);
    assert.deepEqual(replay, first);
    assert.equal(writeCalls, 1, '幂等重放不得再次执行 applyWrite');
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 1);

    // 同 operationId 但任一关键参数不同 → OPERATION_CONFLICT。
    for (const changed of [
      { ...input, resolution: 'accept-proposed' },
      { ...input, actor: 'another-admin' },
      { ...input, latestCurrent: '与首次不同的正文' },
      { ...input, maxChars: 99999 },
    ]) {
      await assert.rejects(() => store.resolveCandidate(changed), expectStorageError(OPERATION_CONFLICT));
    }
    const manualSameOp = { ...input, resolution: 'manual', manualBody: '不同载荷' };
    await assert.rejects(() => store.resolveCandidate(manualSameOp), expectStorageError(OPERATION_CONFLICT));

    // 重启后同 operationId 同参仍返回原回执，且不再 applyWrite。
    const reopened = createConflictStore({ dataRoot: root, now: makeClock(), authorize: ADMIN_AUTH });
    const replayAfterRestart = await reopened.resolveCandidate({
      ...input,
      applyWrite: async () => { writeCalls += 1; throw new Error('重启后的重放不应调用 applyWrite'); },
    });
    assert.deepEqual(replayAfterRestart, first);
    assert.equal(writeCalls, 1);
    assert.equal((await reopened.listResolutionHistory({ scopeId: 'amber' })).length, 1);
    assert.equal(await reopened.isPersonaFrozen('amber'), false);

    // 新 operationId 对已解决候选再次裁决：拒绝且不追加审计。
    await assert.rejects(() => reopened.resolveCandidate({
      ...input, operationId: 'op-idem-resolve-new', resolution: 'accept-proposed',
    }), expectStorageError('INVALID_STATE'));
    assert.equal((await reopened.listResolutionHistory({ scopeId: 'amber' })).length, 1);
  });

  it('撤权后锁内先拒 UNAUTHORIZED：不可读详情、不可裁决、连幂等重放也拒绝', async (t) => {
    const root = await tmpRoot(t);
    const clock = makeClock();
    let granted = true;
    const store = createConflictStore({ dataRoot: root, now: clock, authorize: async () => (granted ? { allowed: true, admin: true } : false) });
    const receipt = await store.recordPersonaConflictAndFreeze({ scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-revoke-record', actor: 'owner' });

    granted = false;
    let writeCalls = 0;
    await assert.rejects(() => store.readCandidateDetail({ scopeId: 'amber', candidateId: receipt.candidateId, access: 'admin' }), expectStorageError(UNAUTHORIZED));
    await assert.rejects(() => store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'keep-current',
      operationId: 'op-revoke-resolve',
      actor: 'admin',
      access: 'admin',
      applyWrite: async () => { writeCalls += 1; return { revision: 'never' }; },
    }), expectStorageError(UNAUTHORIZED));
    assert.equal(writeCalls, 0);
    assert.equal(await store.isPersonaFrozen('amber'), true);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' }))[0].status, 'pending');
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 0);

    // 恢复授权后可正常裁决；成功后再次撤权，同 operationId 重放也必须 UNAUTHORIZED（不能凭旧回执绕过实时授权）。
    granted = true;
    const resolved = await store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'keep-current',
      operationId: 'op-revoke-resolve',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(resolved.status, 'resolved');
    granted = false;
    await assert.rejects(() => store.resolveCandidate({
      scopeId: 'amber',
      candidateId: receipt.candidateId,
      resolution: 'keep-current',
      operationId: 'op-revoke-resolve',
      actor: 'admin',
      access: 'admin',
    }), expectStorageError(UNAUTHORIZED));
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 1);
  });

  it('未传 applyWrite 时按新正文产出结果修订号；applyWrite 抛错则不落盘不解冻', async (t) => {
    const first = await seedPersona(t);
    const res = await first.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: first.receipt.candidateId,
      resolution: 'accept-proposed',
      operationId: 'op-no-apply',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(res.status, 'resolved');
    assert.equal(res.merged, PROPOSED);
    assert.match(res.resultRevision, /^[0-9a-f]{64}$/);
    assert.equal(await first.store.isPersonaFrozen('amber'), false);

    const failed = await seedPersona(t);
    await assert.rejects(() => failed.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: failed.receipt.candidateId,
      resolution: 'keep-current',
      operationId: 'op-apply-fail',
      actor: 'admin',
      access: 'admin',
      applyWrite: async () => { throw new Error('disk full by test'); },
    }), /disk full by test/);
    assert.equal(await failed.store.isPersonaFrozen('amber'), true);
    assert.equal((await failed.store.listCandidateSummaries({ scopeId: 'amber' }))[0].status, 'pending');
    assert.equal((await failed.store.listResolutionHistory({ scopeId: 'amber' })).length, 0);
    // 失败未占用 operationId：修正后可重试同一 operationId。
    const retried = await failed.store.resolveCandidate({
      scopeId: 'amber',
      candidateId: failed.receipt.candidateId,
      resolution: 'keep-current',
      operationId: 'op-apply-fail',
      actor: 'admin',
      access: 'admin',
    });
    assert.equal(retried.status, 'resolved');
    assert.equal(await failed.store.isPersonaFrozen('amber'), false);
  });
});

describe('返工复核 R1–R5 回归', () => {
  it('R1 磁盘冻结态与未决人设候选不一致（反向）一律 INVALID_STATE fail-closed', async (t) => {
    const a = await seedPersona(t);
    await rewriteState(a.root, 'amber', (s) => {
      s.freeze = { frozen: false, candidateId: null, frozenAt: null, frozenRevision: null, updatedAt: null };
    });
    for (const run of [
      () => a.store.listCandidateSummaries({ scopeId: 'amber' }),
      () => a.store.getPersonaFreezeState('amber'),
      () => a.store.isPersonaFrozen('amber'),
      () => a.store.assertPersonaWritable('amber'),
      () => a.store.recordPersonaConflictAndFreeze({
        scopeId: 'amber', candidate: personaCandidate({ current: '另一版正文' }), operationId: 'op-r1-must-not-add', actor: 'owner',
      }),
    ]) {
      await assert.rejects(run, expectStorageError('INVALID_STATE'));
    }
    const rawAfterA = await fsp.readFile(stateFilePath(a.root, 'amber'), 'utf8');
    assert.equal(JSON.parse(rawAfterA).freeze.frozen, false, '损坏状态不得被静默修复');
    assert.equal(Object.keys(JSON.parse(rawAfterA).candidates).length, 1);

    const b = await seedPersona(t);
    await rewriteState(b.root, 'amber', (s) => {
      const id = Object.keys(s.candidates)[0];
      const extra = structuredClone(s.candidates[id]);
      extra.candidateId = 'persona-extra';
      extra.recordOperationId = 'op-r1-extra-raw';
      extra.current = '第二份未决人设候选正文';
      s.candidates['persona-extra'] = extra;
    });
    for (const run of [
      () => b.store.listCandidateSummaries({ scopeId: 'amber' }),
      () => b.store.isPersonaFrozen('amber'),
      () => b.store.assertPersonaWritable('amber'),
      () => b.store.resolveCandidate({
        scopeId: 'amber', candidateId: b.receipt.candidateId, resolution: 'keep-current',
        operationId: 'op-r1-resolve-ambiguous', actor: 'admin', access: 'admin',
      }),
    ]) {
      await assert.rejects(run, expectStorageError('INVALID_STATE'));
    }
    assert.equal(Object.keys(JSON.parse(await fsp.readFile(stateFilePath(b.root, 'amber'), 'utf8')).candidates).length, 2);

    // deferred 仍属未决：磁盘被改成 frozen=false 同样必须被拦。
    const c = await seedPersona(t);
    await c.store.resolveCandidate({
      scopeId: 'amber', candidateId: c.receipt.candidateId, resolution: 'defer',
      operationId: 'op-r1-defer', actor: 'admin', access: 'admin',
    });
    await rewriteState(c.root, 'amber', (s) => {
      s.freeze = { frozen: false, candidateId: null, frozenAt: null, frozenRevision: null, updatedAt: null };
    });
    await assert.rejects(() => c.store.isPersonaFrozen('amber'), expectStorageError('INVALID_STATE'));
    await assert.rejects(() => c.store.assertPersonaWritable('amber'), expectStorageError('INVALID_STATE'));
  });

  it('R2 悬空符号链接 state.json、符号链接目录与 0 字节 state.json 均 fail-closed 且不覆盖', async (t) => {
    const { root, store } = await makeStore(t);
    await store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-r2-seed', actor: 'tester' });
    const file = stateFilePath(root, 'amber');

    await fsp.rm(file);
    const missingTarget = path.join(root, 'missing-state-target.json');
    await fsp.symlink(missingTarget, file, 'file');
    assert.equal((await fsp.lstat(file)).isSymbolicLink(), true);
    for (const run of [
      () => store.listCandidateSummaries({ scopeId: 'amber' }),
      () => store.isPersonaFrozen('amber'),
      () => store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-r2-write', actor: 'tester' }),
    ]) {
      await assert.rejects(run, expectStorageError('IO_ERROR'));
    }
    assert.equal((await fsp.lstat(file)).isSymbolicLink(), true, '悬空链接不得被替换/覆盖');
    await assert.rejects(() => fsp.access(missingTarget), (err) => err.code === 'ENOENT');

    await fsp.rm(file);
    await fsp.writeFile(file, Buffer.alloc(0));
    for (const run of [
      () => store.listCandidateSummaries({ scopeId: 'amber' }),
      () => store.isPersonaFrozen('amber'),
      () => store.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-r2-empty-write', actor: 'tester' }),
    ]) {
      await assert.rejects(run, expectStorageError('INVALID_STATE'));
    }
    assert.equal((await fsp.readFile(file)).length, 0, '0 字节损坏状态不得被静默覆盖');

    // .shiori-conflicts 被目录符号链接/Junction 占用（指向根外）同样 fail-closed。
    const root2 = await tmpRoot(t);
    const outside = await tmpRoot(t, 'shiori04-conflict-outside-');
    await fsp.symlink(outside, path.join(root2, CONFLICT_DIR_NAME), process.platform === 'win32' ? 'junction' : 'dir');
    const store2 = createConflictStore({ dataRoot: root2, now: makeClock(), authorize: ADMIN_AUTH });
    await assert.rejects(() => store2.listCandidateSummaries({ scopeId: 'amber' }), expectStorageError('IO_ERROR'));
    await assert.rejects(
      () => store2.recordCandidate({ scopeId: 'amber', ...topicCandidate(), operationId: 'op-r2-dirlink', actor: 'tester' }),
      expectStorageError('IO_ERROR'),
    );
    await assert.rejects(() => fsp.access(path.join(outside, 'scopes')), (err) => err.code === 'ENOENT');
  });

  it('R3 可信时钟失败发生在 applyWrite 之前，不触发外部写入也不占用 operationId', async (t) => {
    const root = await tmpRoot(t);
    const baseClock = makeClock();
    let clockFailed = false;
    const store = createConflictStore({
      dataRoot: root,
      now: () => {
        if (clockFailed) throw new Error('clock offline');
        return baseClock();
      },
      authorize: ADMIN_AUTH,
    });
    const receipt = await store.recordPersonaConflictAndFreeze({
      scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-r3-record', actor: 'owner',
    });
    const input = {
      scopeId: 'amber', candidateId: receipt.candidateId, resolution: 'keep-current',
      operationId: 'op-r3-resolve', actor: 'admin', access: 'admin',
    };
    let writeCalls = 0;
    clockFailed = true;
    const err = await rejectsWith(store.resolveCandidate({
      ...input, applyWrite: async () => { writeCalls += 1; return { revision: 'must-not-write' }; },
    }), 'INVALID_STATE');
    assert.equal(err.details.reason, 'clock-failed');
    assert.equal(writeCalls, 0, '时钟失败不得触发 applyWrite 外部副作用');
    assert.equal(await store.isPersonaFrozen('amber'), true);
    assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' }))[0].status, 'pending');
    assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 0);

    clockFailed = false;
    const ok = await store.resolveCandidate({
      ...input, applyWrite: async () => { writeCalls += 1; return { revision: 'rev-after-clock-fix' }; },
    });
    assert.equal(ok.status, 'resolved');
    assert.equal(ok.resultRevision, 'rev-after-clock-fix');
    assert.equal(ok.unfreeze, true);
    assert.equal(writeCalls, 1);
    assert.equal(await store.isPersonaFrozen('amber'), false);
  });

  it('R4 requireAdmin 未配置 verifyAdmin 时裸 true/{allowed:true} 等缺管理证明被拒；topic 仍按普通授权', async (t) => {
    for (const authResult of [true, { allowed: true }, { ok: true }, { authorized: true }]) {
      const { store } = await makeStore(t, { authorize: async () => authResult });
      const receipt = await store.recordPersonaConflictAndFreeze({
        scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-r4-record', actor: 'owner',
      });
      const detailErr = await rejectsWith(store.readCandidateDetail({
        scopeId: 'amber', candidateId: receipt.candidateId, access: 'admin',
      }), UNAUTHORIZED);
      assert.equal(detailErr.details.reason, 'admin-proof-required');

      let writeCalls = 0;
      const resolveErr = await rejectsWith(store.resolveCandidate({
        scopeId: 'amber', candidateId: receipt.candidateId, resolution: 'keep-current',
        operationId: 'op-r4-resolve', actor: 'admin', access: 'admin',
        applyWrite: async () => { writeCalls += 1; return { revision: 'must-not-write' }; },
      }), UNAUTHORIZED);
      assert.equal(resolveErr.details.reason, 'admin-proof-required');
      assert.equal(writeCalls, 0);
      assert.equal(await store.isPersonaFrozen('amber'), true);
      assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' }))[0].status, 'pending');
      assert.equal((await store.listResolutionHistory({ scopeId: 'amber' })).length, 0);

      const topic = await store.recordCandidate({
        scopeId: 'amber', ...topicCandidate(), operationId: 'op-r4-topic', actor: 'owner',
      });
      const topicDetail = await store.readCandidateDetail({
        scopeId: 'amber', candidateId: topic.candidateId, access: 'user',
      });
      assert.equal(topicDetail.current, 'SECRET_CURRENT_BETA');
      const topicResolved = await store.resolveCandidate({
        scopeId: 'amber', candidateId: topic.candidateId, resolution: 'keep-current',
        operationId: 'op-r4-resolve-topic', actor: 'owner', access: 'user',
      });
      assert.equal(topicResolved.status, 'resolved');
      assert.equal(topicResolved.unfreeze, false);
    }

    // 显式可信管理标记仍可通过；verifyAdmin 路径由既有权限用例覆盖。
    const trusted = await makeStore(t, { authorize: async () => ({ allowed: true, trustedAdmin: true }) });
    const receipt = await trusted.store.recordPersonaConflictAndFreeze({
      scopeId: 'amber', candidate: personaCandidate(), operationId: 'op-r4-trusted', actor: 'owner',
    });
    const detail = await trusted.store.readCandidateDetail({
      scopeId: 'amber', candidateId: receipt.candidateId, access: 'root',
    });
    assert.equal(detail.proposed, PROPOSED);
  });

  it('R5 人设冻结时裁决同 scope topic 不解冻且回执 unfreeze=false；人设正式裁决才 true', async (t) => {
    const first = await seedPersona(t);
    const topic = await first.store.recordCandidate({
      scopeId: 'amber', ...topicCandidate(), operationId: 'op-r5-topic', actor: 'owner',
    });
    const topicResolved = await first.store.resolveCandidate({
      scopeId: 'amber', candidateId: topic.candidateId, resolution: 'keep-current',
      operationId: 'op-r5-resolve-topic', actor: 'admin', access: 'admin',
    });
    assert.equal(topicResolved.status, 'resolved');
    assert.equal(topicResolved.unfreeze, false);
    assert.equal(topicResolved.frozen, false);
    assert.equal(await first.store.isPersonaFrozen('amber'), true);
    const freeze = await first.store.getPersonaFreezeState('amber');
    assert.equal(freeze.candidateId, first.receipt.candidateId);
    assert.equal((await first.store.listCandidateSummaries({ scopeId: 'amber', kind: 'persona' }))[0].status, 'pending');
    await assert.rejects(() => first.store.assertPersonaWritable('amber'), expectStorageError(PERSONA_FROZEN));
    const topicHistory = await first.store.listResolutionHistory({ scopeId: 'amber', candidateId: topic.candidateId });
    assert.equal(topicHistory.length, 1);
    assert.equal(topicHistory[0].resolution, 'keep-current');
    assert.equal(topicHistory[0].status, 'resolved');

    const personaResolved = await first.store.resolveCandidate({
      scopeId: 'amber', candidateId: first.receipt.candidateId, resolution: 'accept-proposed',
      operationId: 'op-r5-resolve-persona', actor: 'admin', access: 'admin',
    });
    assert.equal(personaResolved.status, 'resolved');
    assert.equal(personaResolved.unfreeze, true);
    assert.equal(personaResolved.frozen, false);
    assert.equal(await first.store.isPersonaFrozen('amber'), false);
    assert.equal(await first.store.assertPersonaWritable('amber'), true);
  });
});

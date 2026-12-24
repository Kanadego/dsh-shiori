// Shiori 0.7-05 · T20/T21 后台任务运行编排 + 四类执行器可选任期护栏测试。
// 仅使用合成数据与临时目录；不触真实库/客户端/网络；真执行器 + 真落盘 + 内存租约适配器。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';

import {
  TASK_TYPES, createBackgroundTaskRunner, createInMemoryTaskLeaseStore,
  createLeaseGuardChecker, isLeaseGuardError, leaseError,
} from '../../src/service/background-runner.mjs';
import { createOrganizerExecutor, digestPlan } from '../../src/organize/executor.mjs';
import { createForgetExecutor } from '../../src/forgetting/executor.mjs';
import { analyzeForgetting } from '../../src/forgetting/decay.mjs';
import { AUTO_ARCHIVE_ORIGIN, createAutoEngine, createAutoReplaySource } from '../../src/forgetting/auto.mjs';
import { DEFAULT_TEMPERATURE_PARAMS, normalizeTemperatureParams } from '../../src/forgetting/params.mjs';
import { createStateStore } from '../../src/plugin/state.mjs';
import { createSemanticGate, createSemanticIncrementalQueue } from '../../src/semantic/incremental.mjs';
import { openSemanticVectorStore } from '../../src/semantic/store.mjs';
import { createShioriService } from '../../src/service/index.mjs';
import { createFileStore } from '../../src/storage/index.mjs';
import { validateConfig, renderL1, evaluateMutation } from '../../src/core/index.mjs';
import { openSparkStore } from '../../src/sparks/store.mjs';

const DAY = 86400000;
const STARTER = Date.parse('2026-12-24T00:00:00.000Z');
const RUNNER_PATH = fileURLToPath(new URL('../../src/service/background-runner.mjs', import.meta.url));
const CONFIG = validateConfig({});

function sha256hex(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function makeTemp(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  });
  return dir;
}
async function readOrNull(file) {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}
function makeClock(startMs = STARTER) {
  let ms = startMs;
  return { nowMs: () => ms, advance(delta) { ms += delta; } };
}
/** 共享内存租约 + 可注入时钟；runner 诊断时钟与 leaseStore 时钟同源。 */
function makeSystem(clock, { ttl = 1000, authorize = () => true, leaseStore } = {}) {
  const store = leaseStore ?? createInMemoryTaskLeaseStore({ now: () => clock.nowMs() });
  const make = (instanceId, overrides = {}) => createBackgroundTaskRunner({
    leaseStore: store,
    instanceId,
    authorize: overrides.authorize ?? authorize,
    now: () => clock.nowMs(),
    defaultLeaseTtlMs: overrides.ttl ?? ttl,
    autoRenew: overrides.autoRenew ?? false,
  });
  return { leaseStore: store, make };
}

// ---------------------------------------------------------------------------
// 真实子系统夹具（合成临时目录）
// ---------------------------------------------------------------------------

async function seedCard(sparkStore, id, overrides = {}) {
  return sparkStore.save({
    id,
    title: overrides.title ?? '卡-' + id,
    summary: overrides.summary ?? id + ' 摘要',
    content: overrides.content ?? id + ' 正文 <orig-' + id + '/>',
    triggers: overrides.triggers ?? ['t-' + id],
    entities: overrides.entities ?? ['共同实体'],
    links: overrides.links ?? [],
    vitality: overrides.vitality ?? 'evergreen',
  });
}

async function seedTopic(fileStore, key, body, meta = {}) {
  return fileStore.commit({
    operationId: 'seed-' + key + '-' + randomBytes(3).toString('hex'),
    changes: [{
      kind: 'topic', key, expectedRevision: null,
      topic: {
        title: meta.title ?? '主题-' + key,
        summary: meta.summary ?? '合并目标',
        updated: meta.updated ?? '2026-10-25T00:00:00.000Z',
        body,
      },
    }],
  });
}

function sourcesBlockOf(cards) {
  const records = [...cards].sort(byId).map((c) => {
    const r = {};
    r.content = c.content;
    r.entities = [...c.entities];
    r.id = c.id;
    r.links = c.links.map((l) => ({ rel: l.rel, target: l.target }));
    r.revision = c.revision;
    r.scopeId = c.scopeId;
    r.summary = c.summary;
    r.title = c.title;
    r.triggers = [...c.triggers];
    r.vitality = c.vitality;
    return r;
  });
  return '\n<!-- shiori-p3-sources -->\n' + JSON.stringify(records) + '\n<!-- /shiori-p3-sources -->\n';
}

function sortPairs(list) {
  return [...list].sort((x, y) => (x.target < y.target ? -1 : x.target > y.target ? 1 : (x.rel < y.rel ? -1 : 1)));
}

async function makeLinkPlan(sparkStore, scopeId, { idA = 'card-a', idB = 'card-b', rel = 'related' } = {}) {
  const a = await sparkStore.read(idA);
  const b = await sparkStore.read(idB);
  return {
    version: 1, scopeId, candidateId: sha256hex('link-cand-' + idA + '-' + idB), kind: 'link',
    sources: [{ id: a.id, revision: a.revision }, { id: b.id, revision: b.revision }].sort(byId),
    links: [{
      id: a.id, expectedRevision: a.revision,
      before: sortPairs(a.links),
      after: sortPairs([...a.links, { target: b.id, rel }]),
    }],
  };
}

async function makeMergePlan(service, sparkStore, scopeId, topicKey, cardIds, { extraAfter = '\n(后续注记)\n' } = {}) {
  const item = await service.readTopic(topicKey);
  const cards = [];
  for (const id of cardIds) cards.push(await sparkStore.read(id));
  cards.sort(byId);
  const after = item.body + sourcesBlockOf(cards) + extraAfter;
  return {
    version: 1, scopeId, candidateId: sha256hex('merge-cand-' + topicKey), kind: 'merge-topic',
    sources: cards.map((c) => ({ id: c.id, revision: c.revision })),
    topic: {
      key: topicKey, expectedRevision: item.revision, before: item.body, after,
      title: item.title, summary: item.summary, updated: item.updated,
    },
  };
}

const round = (plan, operationId, actor = 'main-session') => ({
  plan, approval: { actor, planDigest: digestPlan(plan) }, operationId,
});

const [
  cool1, cool2, cool3, restore1,
] = [61, 62, 63, 29];
const AUTO_NOW = '2026-11-21T00:00:00.000Z';
const autoIso = (daysAgo) => new Date(Date.parse(AUTO_NOW) - daysAgo * DAY).toISOString();
function autoParams(overrides = {}) {
  return normalizeTemperatureParams({ ...DEFAULT_TEMPERATURE_PARAMS, ...overrides });
}
function makeCandidateReplaySource() {
  const rows = [
    { key: 'cool-1', scopeId: 'amber', updated: autoIso(cool1), retention: 'historical', pinned: false, group: [], title: '冷一' },
    { key: 'cool-2', scopeId: 'amber', updated: autoIso(cool2), retention: 'historical', pinned: false, group: [], title: '冷二' },
    { key: 'cool-3', scopeId: 'amber', updated: autoIso(cool3), retention: 'historical', pinned: false, group: [], title: '冷三' },
    { key: 'rest-1', scopeId: 'amber', updated: autoIso(restore1), retention: 'historical', pinned: false, group: [], title: '热一', archivedAt: autoIso(3), archiveOrigin: AUTO_ARCHIVE_ORIGIN },
  ];
  return {
    rows,
    readTopics: async () => ({ rows: rows.map((r) => ({ ...r })), skipped: 0 }),
    readGroups: async () => [],
    readLedger: async () => ({
      events: [{ at: autoIso(90), scopeId: 'amber', kind: 'search_hit', topicKey: '__seed__' }],
      skipped: 0, error: null,
    }),
  };
}
function makeFakeServiceState(rows) {
  const state = {};
  for (const row of rows) {
    state[row.key] = {
      scopeId: row.scopeId, revision: 1, body: '正文。',
      archivedAt: row.archivedAt ?? null, archiveOrigin: row.archiveOrigin ?? null,
    };
  }
  return state;
}
function makeFakeServiceFor(state, log) {
  return async () => ({
    async readTopic(key) {
      const rec = state[key];
      if (!rec) { const error = new Error('NOT_FOUND: topic ' + key); error.code = 'NOT_FOUND'; throw error; }
      return { key, scopeId: rec.scopeId, revision: rec.revision, body: rec.body, archivedAt: rec.archivedAt, archiveOrigin: rec.archiveOrigin };
    },
    async mutate(call) {
      log.push(call);
      for (const change of call.changes) {
        const rec = state[change.key];
        rec.revision += 1;
        rec.archivedAt = change.topic.archivedAt;
        rec.archiveOrigin = change.topic.archiveOrigin;
      }
      return { ok: true };
    },
  });
}

function makeStubProvider({ dims = 8 } = {}) {
  const calls = [];
  return {
    calls, kind: 'local', dims,
    async embed(text) {
      calls.push(text);
      const vec = new Float32Array(dims);
      let hash = 0;
      for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
      vec[hash % dims] = 1;
      return vec;
    },
  };
}

// ---------------------------------------------------------------------------
// 四类任务描述符（真执行器 + 真落盘；primary 必须被 ctx 护栏约束）
// ---------------------------------------------------------------------------

async function createOrganizeDescriptor(t) {
  const root = await makeTemp(t, 'shiori-bg-org-');
  const fileStore = await createFileStore({ root, activeScopeId: 'amber', config: CONFIG, policy: evaluateMutation, renderL1 });
  const sparkStore = await openSparkStore({ root, scopeId: 'amber' });
  await seedCard(sparkStore, 'card-a');
  await seedCard(sparkStore, 'card-b');
  await seedCard(sparkStore, 'card-c');
  const plan = await makeLinkPlan(sparkStore, 'amber', { idA: 'card-a', idB: 'card-b', rel: 'related' });
  const plan2 = await makeLinkPlan(sparkStore, 'amber', { idA: 'card-c', idB: 'card-a', rel: 'old-term-link' });
  void fileStore;
  const dbPath = path.join(root, 'sparks', 'scopes', 'amber', 'sparks.json');
  const snapshot = () => readOrNull(dbPath);
  const makeExec = (ctx) => createOrganizerExecutor({ root, scopeId: 'amber', authorize: async () => true, leaseGuard: ctx.leaseGuard, verifyTerm: ctx.verifyTerm });
  const countLinks = (db, from, to) => ((db.cards[from].links) ?? []).filter((l) => l.target === to).length;
  return {
    taskType: 'organize', windowKey: 'organize:round-1', root, dbPath, plan, snapshot,
    async primary(ctx) {
      const exec = await makeExec(ctx);
      try { return await exec.executeRound(round(plan, ctx.operationId)); } finally { exec.close(); }
    },
    async staleWrite(ctx) {
      const exec = await makeExec(ctx);
      try {
        await exec.executeRound(round(plan2, ctx.operationId));
        return { code: null };
      } catch (error) {
        return { code: error.code ?? null, message: error.message };
      } finally { exec.close(); }
    },
    async checkSingle() {
      const db = JSON.parse(await fsp.readFile(dbPath, 'utf8'));
      assert.equal(countLinks(db, 'card-a', 'card-b'), 1, 'link 只应生效一次');
      assert.equal(countLinks(db, 'card-c', 'card-a'), 0, '旧任期计划不得生效');
    },
    async checkReplay() {
      const db = JSON.parse(await fsp.readFile(dbPath, 'utf8'));
      assert.equal(countLinks(db, 'card-a', 'card-b'), 1, '崩溃重算不得重复写链接');
      assert.equal(countLinks(db, 'card-c', 'card-a'), 0);
    },
  };
}

async function createForgettingDescriptor(t) {
  const root = await makeTemp(t, 'shiori-bg-forget-');
  const store = await openSparkStore({ root, scopeId: 'amber' });
  const saved = await store.save({
    id: 'c-old-b', title: '旧卡', summary: '旧摘要', content: '正文 old',
    triggers: ['old-trig'], entities: ['共同实体'], vitality: 'ephemeral',
  });
  const anchor = new Date(saved.createdAt).getTime();
  const planNow = new Date(anchor + 61 * DAY).toISOString();
  const executedAt = new Date(anchor + 61 * DAY + 3600000).toISOString();
  const plan = analyzeForgetting({ scopeId: 'amber', sparks: await store.listActive(), now: planNow, policy: {} }).plan;
  assert.ok(plan !== null && plan.sources.some((s) => s.id === 'c-old-b'), 'fixture 必须产生可归档计划');
  store.close();
  const dbPath = path.join(root, 'sparks', 'scopes', 'amber', 'sparks.json');
  const snapshot = () => readOrNull(dbPath);
  const makeExec = async (ctx) => {
    const s = await openSparkStore({ root, scopeId: 'amber' });
    const exec = createForgetExecutor({
      store: s, scopeId: 'amber', authorize: (req) => req.kind === 'forget-archive', now: () => executedAt,
      leaseGuard: ctx.leaseGuard, verifyTerm: ctx.verifyTerm,
    });
    return { s, exec };
  };
  return {
    taskType: 'forgetting', windowKey: 'forgetting:window-1', root, dbPath, plan, saved, snapshot,
    async primary(ctx) {
      const { s, exec } = await makeExec(ctx);
      try { return await exec.execute(plan, { operationId: ctx.operationId }); } finally { s.close(); }
    },
    async staleWrite(ctx) {
      const { s, exec } = await makeExec(ctx);
      try {
        await exec.execute(plan, { operationId: ctx.operationId + '-stale' });
        return { code: null };
      } catch (error) {
        return { code: error.code ?? null, message: error.message };
      } finally { s.close(); }
    },
    async checkSingle() {
      const db = JSON.parse(await fsp.readFile(dbPath, 'utf8'));
      const card = db.cards['c-old-b'];
      assert.equal(card.state, 'archived');
      assert.equal(card.revision, saved.revision + 1, '归档只应使 revision +1 一次');
    },
    async checkReplay(aResult, bResult) {
      const db = JSON.parse(await fsp.readFile(dbPath, 'utf8'));
      assert.equal(db.cards['c-old-b'].revision, saved.revision + 1, '崩溃重算不得重复归档计数');
      assert.equal(aResult.operationId, bResult.operationId, '同任务跨实例 operationId 稳定');
      assert.equal(aResult.archivedAt, bResult.archivedAt, '同 operationId 重放首次回执');
    },
  };
}

async function createTemperatureDescriptor(t) {
  const root = await makeTemp(t, 'shiori-bg-temp-');
  const stateRoot = path.join(root, 'state');
  await fsp.mkdir(stateRoot, { recursive: true });
  const autoPath = path.join(stateRoot, 'auto-organize.json');
  const snapshot = () => readOrNull(autoPath);
  async function runAuto(ctx, operationId) {
    const stateStore = createStateStore({ stateRoot });
    const source = makeCandidateReplaySource();
    const log = [];
    const engine = createAutoEngine({
      nowIso: () => AUTO_NOW, mode: () => 'suggest', params: () => autoParams(),
      replaySource: source, serviceFor: makeFakeServiceFor(makeFakeServiceState(source.rows), log),
      store: stateStore.autoStore,
      leaseGuard: ctx.leaseGuard, verifyTerm: ctx.verifyTerm,
    });
    const receipt = await engine.apply({ scopeId: 'amber', trigger: 'manual', operationId });
    return { receipt, log, stateStore };
  }
  return {
    taskType: 'temperature', windowKey: 'temperature:target-1', root, autoPath, snapshot,
    async primary(ctx) {
      const { stateStore, ...rest } = await runAuto(ctx, ctx.operationId);
      const stateRead = await stateStore.autoStore.read();
      return { ...rest, storedRuns: stateRead.state?.runs?.length ?? 0 };
    },
    async staleWrite(ctx) {
      try {
        const { stateStore, ...rest } = await runAuto(ctx, ctx.operationId + '-stale');
        void stateStore;
        return { code: null, ...rest };
      } catch (error) {
        return { code: error.code ?? null, message: error.message };
      }
    },
    async checkSingle(result) {
      assert.equal(result.receipt.applied, 4, '四候选各应用一次');
      assert.equal(result.receipt.replay, false);
      assert.equal(result.log.length, 4, '每条候选恰一次 mutate');
      assert.equal(result.storedRuns, 1, 'auto 账本落一条 run');
    },
    async checkReplay(aResult, bResult) {
      assert.equal(bResult.receipt.replay, true, '同 operationId 命中 run 账本重放');
      assert.equal(bResult.receipt.runId, aResult.receipt.runId);
      assert.equal(bResult.log.length, 0, '重放不得再次 mutate');
      assert.equal(bResult.storedRuns, 1, '不得新增 run 计数');
    },
  };
}

async function createIndexDescriptor(t) {
  const root = await makeTemp(t, 'shiori-bg-index-');
  const stateRoot = path.join(root, 'state');
  const vectorPath = path.join(stateRoot, 'semantic', 'amber.json');
  const cards = [
    { id: 'card-1', state: 'active', revision: 1, title: '卡一', summary: '摘要一', content: '正文一' },
    { id: 'card-2', state: 'active', revision: 1, title: '卡二', summary: '摘要二', content: '正文二' },
  ];
  const snapshot = () => readOrNull(vectorPath);
  function makeQueue(ctx) {
    const provider = makeStubProvider({ dims: 8 });
    const queue = createSemanticIncrementalQueue({
      scopeId: 'amber', provider,
      openVectorStore: async () => openSemanticVectorStore({ stateRoot, scopeId: 'amber', model: 'stub/model', dims: 8 }),
      readCard: async (id) => { const c = cards.find((x) => x.id === id); return c ? { ...c } : null; },
      listActive: async () => cards.map((c) => ({ ...c })),
      embedText: (card) => [card.title, card.summary, card.content].filter(Boolean).join('\n'),
      gate: createSemanticGate(), debounceMs: 20,
      leaseGuard: ctx.leaseGuard, authorize: ctx.authorize,
    });
    return { queue, provider };
  }
  return {
    taskType: 'index-rebuild', windowKey: 'index-rebuild:v1', root, stateRoot, vectorPath, cards, snapshot,
    async primary(ctx) {
      const { queue, provider } = makeQueue(ctx);
      try {
        queue.markDirty('card-1');
        await queue.flushNow();
        return { stats: queue.stats(), providerCalls: provider.calls.length, providerKind: provider.kind };
      } finally { queue.close(); }
    },
    async staleWrite(ctx) {
      const { queue } = makeQueue(ctx);
      try {
        queue.markDirty('card-2');
        await queue.flushNow();
        const stats = queue.stats();
        const blocked = stats.lastSkipReason === 'lease-lost' && typeof stats.lastError === 'string'
          && stats.lastError.length > 0 && stats.pending === 1;
        return { code: blocked ? 'STALE_TERM' : 'NO_BLOCK', stats };
      } finally { queue.close(); }
    },
    async checkSingle(result) {
      assert.equal(result.providerKind, 'local', '嵌入使用本地确定性桩，非生成式 LLM');
      assert.equal(result.stats.embedded, 1);
      const file = JSON.parse(await fsp.readFile(vectorPath, 'utf8'));
      assert.deepEqual(Object.keys(file.entries), ['card-1'], '索引只含一个卡条目');
      assert.equal(file.entries['card-1'].revision, 1);
    },
    async checkReplay(aResult, bResult) {
      assert.equal(bResult.stats.embedded, 0, 'B 读盘见已新鲜，不重复嵌入写索引');
      const file = JSON.parse(await fsp.readFile(vectorPath, 'utf8'));
      assert.deepEqual(Object.keys(file.entries), ['card-1']);
      assert.equal(file.entries['card-1'].revision, 1);
    },
  };
}

const descriptorFactory = {
  organize: createOrganizeDescriptor,
  forgetting: createForgettingDescriptor,
  temperature: createTemperatureDescriptor,
  'index-rebuild': createIndexDescriptor,
};

// ---------------------------------------------------------------------------
// (a) 内置内存租约适配器端口契约
// ---------------------------------------------------------------------------
test('a: 内存租约端口契约（领取/重入/续约/接管/旧任期/提交幂等/释放）', () => {
  const clock = makeClock();
  const store = createInMemoryTaskLeaseStore({ now: () => clock.nowMs() });
  const keyArgs = { scopeId: 'amber', taskType: 'organize', windowKey: 'w1' };
  const k1 = store.buildTaskKey(keyArgs);
  assert.equal(typeof k1, 'string');
  assert.ok(k1.length > 0 && k1.length <= 256);
  assert.equal(k1, store.buildTaskKey({ ...keyArgs }), '同输入 key 确定性一致');
  assert.notEqual(k1, store.buildTaskKey({ ...keyArgs, scopeId: 'delta' }));
  assert.notEqual(k1, store.buildTaskKey({ ...keyArgs, taskType: 'forgetting' }));
  assert.notEqual(k1, store.buildTaskKey({ ...keyArgs, windowKey: 'w2' }));
  assert.throws(() => store.buildTaskKey({ ...keyArgs, taskType: 'bogus' }), (e) => e.code === 'INVALID_INPUT');
  assert.ok(isLeaseGuardError(leaseError('STALE_TERM', 'x')));
  assert.equal(leaseError('LEASE_LOST', 'x').code, 'LEASE_LOST');

  const t = 'task-a1';
  const a1 = store.acquireLease({ taskId: t, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-a', leaseTtlMs: 1000, operationId: 'op-1', meta: { x: 1 } });
  assert.equal(a1.acquired, true);
  assert.equal(a1.term, 1);
  assert.equal(a1.holderInstanceId, 'inst-a');
  assert.equal(a1.status, 'active');
  assert.equal(a1.expiresAt, new Date(STARTER + 1000).toISOString());
  const b1 = store.acquireLease({ taskId: t, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-b', leaseTtlMs: 1000, operationId: 'op-1' });
  assert.equal(b1.acquired, false);
  assert.equal(b1.reason, 'already-leased');
  assert.equal(b1.activeTerm, 1);
  assert.equal(b1.holderInstanceId, 'inst-a');
  assert.equal(store.assertTermActive({ taskId: t, instanceId: 'inst-a', term: 1 }), true);
  clock.advance(500);
  const rn = store.renewLease({ taskId: t, instanceId: 'inst-a', term: 1, leaseTtlMs: 2000 });
  assert.equal(rn.renewed, true);
  assert.equal(rn.term, 1);
  assert.equal(rn.expiresAt, new Date(STARTER + 500 + 2000).toISOString());
  clock.advance(1500);
  assert.equal(store.assertTermActive({ taskId: t, instanceId: 'inst-a', term: 1 }), true, '续约后仍有效');
  // 过期后被 B 接管：term+1。
  clock.advance(501);
  assert.throws(() => store.assertTermActive({ taskId: t, instanceId: 'inst-a', term: 1 }), (e) => e.code === 'STALE_TERM', '过期旧任期不可写');
  const b2 = store.acquireLease({ taskId: t, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-b', leaseTtlMs: 1000, operationId: 'op-1' });
  assert.equal(b2.acquired, true);
  assert.equal(b2.term, 2, '到期接管 term+1');
  assert.equal(b2.holderInstanceId, 'inst-b');
  assert.equal(store.inspectLease({ taskId: t }).timeline.at(-1).kind, 'taken-over');
  assert.throws(() => store.renewLease({ taskId: t, instanceId: 'inst-a', term: 1, leaseTtlMs: 1000 }), (e) => e.code === 'STALE_TERM', '旧任期续约被拒');
  assert.throws(() => store.assertTermActive({ taskId: t, instanceId: 'inst-a', term: 1 }), (e) => e.code === 'STALE_TERM');
  assert.throws(() => store.markCommitted({ taskId: t, instanceId: 'inst-a', term: 1, operationId: 'op-1', effectDigest: 'd1', receipt: { ok: 1 } }), (e) => e.code === 'STALE_TERM', '旧任期提交被拒');
  const oldRel = store.releaseLease({ taskId: t, instanceId: 'inst-a', term: 1 });
  assert.equal(oldRel.released, false);
  assert.equal(oldRel.reason, 'stale-term');
  assert.equal(store.inspectLease({ taskId: t }).status, 'active', '旧任期释放不破坏新任期');
  assert.equal(store.assertTermActive({ taskId: t, instanceId: 'inst-b', term: 2 }), true);
  const c1 = store.markCommitted({ taskId: t, instanceId: 'inst-b', term: 2, operationId: 'op-1', effectDigest: 'd1', receipt: { ok: 1 } });
  assert.equal(c1.committed, true);
  assert.equal(c1.replay, false);
  const c2 = store.markCommitted({ taskId: t, instanceId: 'inst-b', term: 2, operationId: 'op-1', effectDigest: 'd1', receipt: { ok: 999 } });
  assert.equal(c2.replay, true, '同 term/同 op/同 digest 幂等重放');
  assert.deepEqual(c2.receipt, { ok: 1 }, '重放返回首次回执而非覆盖');
  assert.throws(() => store.markCommitted({ taskId: t, instanceId: 'inst-b', term: 2, operationId: 'op-2', effectDigest: 'd1' }), (e) => e.code === 'OPERATION_CONFLICT');
  assert.throws(() => store.markCommitted({ taskId: t, instanceId: 'inst-b', term: 2, operationId: 'op-1', effectDigest: 'd2' }), (e) => e.code === 'OPERATION_CONFLICT');
  assert.throws(() => store.markCommitted({ taskId: t, instanceId: 'inst-a', term: 1, operationId: 'op-1', effectDigest: 'd1' }), (e) => e.code === 'STALE_TERM');
  const done = store.acquireLease({ taskId: t, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-c', leaseTtlMs: 1000, operationId: 'op-1' });
  assert.equal(done.acquired, false);
  assert.equal(done.reason, 'already-completed');
  assert.equal(done.completedTerm, 2);
  assert.equal(done.effectDigest, 'd1');
  assert.deepEqual(done.receipt, { ok: 1 });
  assert.equal(store.inspectLease({ taskId: t }).status, 'completed');
  assert.equal(store.listLeases({ scopeId: 'amber', taskType: 'organize', status: 'completed' }).length, 1);
  assert.equal(store.listLeases({ scopeId: 'other' }).length, 0);

  // 释放后可重领：term 再 +1；旧任期释放不影响新任期。
  const t2 = 'task-a2';
  const x1 = store.acquireLease({ taskId: t2, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-a', leaseTtlMs: 1000, operationId: 'op-9' });
  assert.equal(x1.term, 1);
  const rel = store.releaseLease({ taskId: t2, instanceId: 'inst-a', term: 1, reason: 'test' });
  assert.equal(rel.released, true);
  assert.throws(() => store.assertTermActive({ taskId: t2, instanceId: 'inst-a', term: 1 }), (e) => e.code === 'STALE_TERM', '已释放租约不可写');
  const x2 = store.acquireLease({ taskId: t2, scopeId: 'amber', taskType: 'index-rebuild', instanceId: 'inst-b', leaseTtlMs: 1000, operationId: 'op-9' });
  assert.equal(x2.acquired, true);
  assert.equal(x2.term, 2, '释放后重领 term+1');
  assert.equal(store.releaseLease({ taskId: t2, instanceId: 'inst-a', term: 1 }).reason, 'stale-term');
  assert.equal(store.assertTermActive({ taskId: t2, instanceId: 'inst-b', term: 2 }), true);
  // 记录缺失 → 明确错误码。
  assert.throws(() => store.assertTermActive({ taskId: 'nope', instanceId: 'i', term: 1 }), (e) => e.code === 'LEASE_UNAVAILABLE');
  assert.throws(() => store.renewLease({ taskId: 'nope', instanceId: 'i', term: 1, leaseTtlMs: 10 }), (e) => e.code === 'LEASE_LOST');
  assert.throws(() => store.markCommitted({ taskId: 'nope', instanceId: 'i', term: 1, operationId: 'o', effectDigest: 'd' }), (e) => e.code === 'LEASE_UNAVAILABLE');
  assert.equal(store.releaseLease({ taskId: 'nope', instanceId: 'i', term: 1 }).reason, 'not-found');
  assert.equal(store.inspectLease({ taskId: 'nope' }), null);
});

// ---------------------------------------------------------------------------
// (b) T20：四类任务并发重复触发仅 1 个有效领取者执行，其余非阻塞返回
// ---------------------------------------------------------------------------
for (const taskType of TASK_TYPES) {
  test('b: ' + taskType + ' 5 实例并发重复触发仅执行一次，完成后重触发 already-completed', async (t) => {
    const descriptor = await descriptorFactory[taskType](t);
    const clock = makeClock();
    const system = makeSystem(clock, { ttl: 1000 });
    const runners = Array.from({ length: 5 }, (_, i) => system.make('inst-' + i));
    const spec = { scopeId: 'amber', taskType, windowKey: descriptor.windowKey };
    let entered = 0;
    const started = deferred();
    const gate = deferred();
    const handler = async (ctx) => { entered += 1; started.resolve(); await gate.promise; return descriptor.primary(ctx); };
    const fetchBefore = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network forbidden'); };
    try {
      let settledCount = 0;
      const wrapped = runners.map((r) => r.run(spec, handler).then(
        (v) => ({ ok: true, v }),
        (e) => ({ ok: false, e }),
      ).finally(() => { settledCount += 1; }));
      await started.promise;
      await delay(40);
      assert.equal(entered, 1, 'handler 只进入一次');
      assert.equal(settledCount, 4, '四个落选者必须在首个执行者完成前非阻塞返回');
      gate.resolve();
      const outcomes = await Promise.all(wrapped);
      const oks = outcomes.filter((o) => o.ok);
      assert.equal(oks.length, 5, '无实例抛错：' + JSON.stringify(outcomes.filter((o) => !o.ok).map((o) => o.e?.message)));
      const executed = outcomes.map((o) => o.v).filter((v) => v.executed === true);
      const skipped = outcomes.map((o) => o.v).filter((v) => v.executed === false);
      assert.equal(executed.length, 1, '恰一个执行者');
      assert.equal(skipped.length, 4);
      for (const s of skipped) {
        assert.equal(s.reason, 'already-leased');
        assert.equal(s.activeTerm, 1);
        assert.equal(s.committed, undefined);
        assert.equal(s.taskId, executed[0].taskId);
      }
      const winner = executed[0];
      assert.equal(winner.committed, true);
      assert.equal(winner.term, 1);
      assert.equal(typeof winner.effectDigest, 'string');
      assert.equal(winner.effectDigest.length, 64);
      await descriptor.checkSingle(winner.result, spec);
      assert.equal(fetchCalls, 0, '零网络调用');
      // 完成后重触发：不执行、非阻塞返回 already-completed，附首次回执。
      const again = await system.make('inst-late').run(spec, async () => { entered += 1; throw new Error('must not run'); });
      assert.equal(again.executed, false);
      assert.equal(again.reason, 'already-completed');
      assert.equal(again.completedTerm, 1);
      assert.deepEqual(again.receipt, winner.result, 'already-completed 返回首次落账回执');
      assert.equal(again.effectDigest, winner.effectDigest);
      assert.equal(entered, 1, '完成后的重复触发不进入 handler');
      const inspected = system.leaseStore.inspectLease({ taskId: winner.taskId });
      assert.equal(inspected.status, 'completed');
      assert.equal(inspected.completedTerm, 1);
      assert.equal(inspected.operationId, winner.operationId);
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });
}

// ---------------------------------------------------------------------------
// (c) 不同 scopeId / taskType / windowKey 互不阻塞，可并发执行
// ---------------------------------------------------------------------------
test('c: 不同 scopeId、不同 taskType、不同 windowKey 各自并发执行互不阻塞', async () => {
  const scenarios = [
    ['不同 scopeId', { scopeId: 'amber', taskType: 'organize', windowKey: 'same-w' }, { scopeId: 'delta', taskType: 'organize', windowKey: 'same-w' }],
    ['不同 taskType', { scopeId: 'amber', taskType: 'organize', windowKey: 'same-w' }, { scopeId: 'amber', taskType: 'temperature', windowKey: 'same-w' }],
    ['不同 windowKey', { scopeId: 'amber', taskType: 'organize', windowKey: 'w-1' }, { scopeId: 'amber', taskType: 'organize', windowKey: 'w-2' }],
  ];
  for (const [label, s1, s2] of scenarios) {
    const clock = makeClock();
    const system = makeSystem(clock, { ttl: 5000 });
    let arrived = 0;
    const both = deferred();
    const handler = async (ctx) => {
      arrived += 1;
      if (arrived === 2) both.resolve();
      await both.promise;
      return { scopeId: ctx.scopeId, taskType: ctx.taskType, windowKey: ctx.windowKey, taskId: ctx.taskId, term: ctx.term };
    };
    const p = Promise.all([system.make('inst-1').run(s1, handler), system.make('inst-2').run(s2, handler)]);
    const res = await Promise.race([p, delay(600).then(() => { throw new Error(label + ': 两个不同任务被互阻（未同时进入 handler）'); })]);
    assert.equal(arrived, 2, label);
    for (const r of res) {
      assert.equal(r.executed, true, label);
      assert.equal(r.committed, true, label);
      assert.equal(r.term, 1, label);
    }
    assert.notEqual(res[0].taskId, res[1].taskId, label + ': taskId 必须不同');
    assert.equal(system.leaseStore.listLeases({ status: 'completed' }).length, 2, label);
  }
});

// ---------------------------------------------------------------------------
// (d) 前台绝不等待后台选举：同任务第二次触发在有持有者时立即返回
// ---------------------------------------------------------------------------
test('d: 前台触发同任务在首个持有者未完成时立即 already-leased，不等待其完成', async () => {
  const clock = makeClock();
  const system = makeSystem(clock, { ttl: 5000 });
  const spec = { scopeId: 'amber', taskType: 'temperature', windowKey: 'fg-window' };
  const started = deferred();
  const gate = deferred();
  let bCalls = 0;
  const aPending = system.make('inst-a').run(spec, async (ctx) => { started.resolve(); await gate.promise; return { ok: ctx.term }; });
  await started.promise;
  const runnerB = system.make('inst-b');
  const t0 = Date.now();
  const bResult = await Promise.race([
    runnerB.run(spec, async () => { bCalls += 1; return { bad: true }; }),
    delay(250).then(() => 'TIMEOUT'),
  ]);
  const elapsed = Date.now() - t0;
  try {
    assert.notEqual(bResult, 'TIMEOUT', 'B 不得等待 A 完成');
    assert.equal(bResult.executed, false);
    assert.equal(bResult.reason, 'already-leased');
    assert.equal(bCalls, 0, '落选者不执行 handler');
    assert.ok(elapsed < 200, '应立即返回，实际耗时 ' + elapsed + 'ms');
    const diagB = runnerB.diagnostics();
    assert.equal(diagB.totals.notExecuted, 1);
    assert.equal(diagB.totals.executed, 0);
    assert.equal(diagB.history.at(-1).outcome, 'not-executed');
    assert.equal(diagB.history.at(-1).reason, 'already-leased');
  } finally {
    gate.resolve();
  }
  const aResult = await aPending;
  assert.equal(aResult.executed, true);
  assert.equal(aResult.committed, true);
  assert.equal(aResult.term, 1);
});

// ---------------------------------------------------------------------------
// (e) T21 到期接管：旧实例续约/提交/业务写全部 STALE_TERM，零污染新任期落盘
// ---------------------------------------------------------------------------
for (const taskType of TASK_TYPES) {
  test('e: ' + taskType + ' 到期被 term+1 接管后，旧实例续约/提交/业务写全部被拦', async (t) => {
    const descriptor = await descriptorFactory[taskType](t);
    const clock = makeClock();
    const system = makeSystem(clock, { ttl: 1000 });
    const runnerA = system.make('inst-a');
    const runnerB = system.make('inst-b');
    const spec = { scopeId: 'amber', taskType, windowKey: descriptor.windowKey };
    const started = deferred();
    const gate = deferred();
    const obs = { renewError: null, beforeCommitError: null, staleCode: null, staleResult: null };
    const aPending = runnerA.run(spec, async (ctx) => {
      started.resolve();
      await gate.promise;
      try { await ctx.renew(); } catch (e) { obs.renewError = e; }
      try { await ctx.beforeCommit(); } catch (e) { obs.beforeCommitError = e; }
      const sw = await descriptor.staleWrite(ctx);
      obs.staleResult = sw;
      obs.staleCode = sw.code ?? null;
      return { old: true };
    });
    await started.promise;
    clock.advance(1001);
    const bResult = await runnerB.run(spec, (ctx) => descriptor.primary(ctx));
    assert.equal(bResult.executed, true);
    assert.equal(bResult.committed, true);
    assert.equal(bResult.term, 2, 'B 到期接管 term=2');
    const snapshotB = await descriptor.snapshot();
    assert.ok(snapshotB !== null, 'B 已真实落盘');
    gate.resolve();
    await assert.rejects(aPending, (e) => e.code === 'STALE_TERM', 'A 的 handler 返回后 runner 提交前复核拒绝');
    assert.equal(obs.renewError?.code, 'STALE_TERM', '旧实例续约被拒');
    assert.equal(obs.beforeCommitError?.code, 'STALE_TERM', '旧实例 ctx.beforeCommit 被拒');
    assert.equal(obs.staleCode, 'STALE_TERM', '旧实例业务写被拒（' + taskType + '）');
    if (taskType === 'index-rebuild') {
      assert.equal(obs.staleResult.stats.lastSkipReason, 'lease-lost');
      assert.equal(obs.staleResult.stats.pending, 1, '索引拒写保留 pending');
      assert.ok(obs.staleResult.stats.lastError.length > 0);
    }
    if (taskType === 'temperature') assert.equal(obs.staleResult.log?.length ?? 0, 0, '旧任期不得产生任何 mutate');
    assert.equal(await descriptor.snapshot(), snapshotB, '旧实例零写盘：落盘字节与新任期完成态一致');
    const record = system.leaseStore.inspectLease({ taskId: bResult.taskId });
    assert.equal(record.status, 'completed');
    assert.equal(record.completedTerm, 2);
    assert.equal(record.instanceId, 'inst-b');
    const diagB = runnerB.diagnostics();
    assert.equal(diagB.totals.executed, 1);
    assert.equal(diagB.totals.committed, 1);
    const diagA = runnerA.diagnostics();
    assert.equal(diagA.totals.failed, 1);
    assert.equal(diagA.totals.committed, 0);
  });
}

// ---------------------------------------------------------------------------
// (f) T21 崩溃：业务写入已落盘但未 markCommitted；到期接管凭稳定 operationId 重算幂等
// ---------------------------------------------------------------------------
for (const taskType of TASK_TYPES) {
  test('f: ' + taskType + ' 写盘后 markCommitted 前崩溃，B 接管重算不重复归档/计数/写索引', async (t) => {
    const descriptor = await descriptorFactory[taskType](t);
    const clock = makeClock();
    const system = makeSystem(clock, { ttl: 1000 });
    const runnerA = system.make('inst-a');
    const runnerB = system.make('inst-b');
    const taskId = 'task-' + taskType + '-crash';
    const spec = { scopeId: 'amber', taskType, windowKey: descriptor.windowKey, taskId };
    let aResult = null;
    await assert.rejects(
      runnerA.run(spec, async (ctx) => { aResult = await descriptor.primary(ctx); throw new Error('simulated-crash-after-write'); }),
      /simulated-crash-after-write/,
    );
    const snapshotA = await descriptor.snapshot();
    assert.ok(snapshotA !== null, 'A 在崩溃前已真实落盘');
    const leaseAfterA = system.leaseStore.inspectLease({ taskId });
    assert.equal(leaseAfterA.status, 'active', '崩溃未 markCommitted：租约仍是 active');
    assert.equal(leaseAfterA.term, 1);
    assert.equal(leaseAfterA.completedTerm, null);
    assert.equal(leaseAfterA.instanceId, 'inst-a');
    assert.equal(runnerA.diagnostics().totals.committed, 0);
    clock.advance(1001);
    const bResult = await runnerB.run(spec, (ctx) => descriptor.primary(ctx));
    assert.equal(bResult.executed, true);
    assert.equal(bResult.committed, true);
    assert.equal(bResult.term, 2, '到期由 B 接管 term=2');
    assert.equal(bResult.operationId, leaseAfterA.operationId, 'operationId 跨实例稳定派生');
    assert.equal(await descriptor.snapshot(), snapshotA, 'B 重算幂等：落盘字节与 A 崩溃前一致（无重复写）');
    await descriptor.checkReplay(aResult, bResult.result);
    const done = system.leaseStore.inspectLease({ taskId });
    assert.equal(done.status, 'completed');
    assert.equal(done.completedTerm, 2);
    const again = await system.make('inst-c').run(spec, async () => { throw new Error('must not run'); });
    assert.equal(again.executed, false);
    assert.equal(again.reason, 'already-completed');
    assert.equal(again.completedTerm, 2);
  });
}

// ---------------------------------------------------------------------------
// (g) runner fail-closed：授权/租约状态不明严格拒写、不调 handler
// ---------------------------------------------------------------------------
function fakeLease(overrides = {}) {
  const calls = { acquire: 0, renew: 0, assert: 0, commit: 0, release: 0 };
  const defaults = {
    acquire: async () => ({ acquired: true, term: 1, holderInstanceId: 'fake', expiresAt: new Date(STARTER + 1000).toISOString() }),
    renew: async () => ({ renewed: true, term: 1 }),
    assert: async () => true,
    commit: async () => ({ committed: true, replay: false }),
    release: async () => ({ released: true }),
  };
  const names = { acquire: 'acquireLease', renew: 'renewLease', assert: 'assertTermActive', commit: 'markCommitted', release: 'releaseLease' };
  const store = {};
  for (const k of Object.keys(names)) {
    if (overrides[k] === null) continue;
    const fn = overrides[k] ?? defaults[k];
    store[names[k]] = async (...args) => { calls[k] += 1; return fn(...args); };
  }
  return { store, calls };
}
function mkRunner(store, { authorize = () => true, instanceId = 'inst-fake' } = {}) {
  return createBackgroundTaskRunner({ leaseStore: store, instanceId, authorize, now: () => STARTER, defaultLeaseTtlMs: 1000, autoRenew: false });
}
const G_SPEC = { scopeId: 'amber', taskType: 'organize', windowKey: 'g-window' };

test('g1: authorize 未配置/非严格 true/抛错一律 UNAUTHORIZED，不触租约不调 handler', async () => {
  const bads = [
    ['false', () => false], ['undefined', () => undefined], ['string', () => 'yes'], ['number', () => 1], ['null', () => null], ['zero', () => 0],
    ['async-zero', async () => 0],
    ['throw-ordinary', () => { throw new Error('auth-down'); }],
    ['throw-known', () => { const e = new Error('denied by policy'); e.code = 'UNAUTHORIZED'; throw e; }],
    ['throw-required', () => { const e = new Error('approval needed'); e.code = 'AUTHORIZATION_REQUIRED'; throw e; }],
  ];
  for (const [name, authorize] of bads) {
    const { store, calls } = fakeLease();
    let handlerCalls = 0;
    const runner = mkRunner(store, { authorize });
    await assert.rejects(
      runner.run({ ...G_SPEC, windowKey: 'g-' + name }, async () => { handlerCalls += 1; return {}; }),
      (e) => { assert.ok(e.code === 'UNAUTHORIZED' || e.code === 'AUTHORIZATION_REQUIRED', name + ' 实际 code=' + e.code); return true; },
    );
    assert.equal(calls.acquire, 0, name + ': authorize 失败不得调 acquireLease');
    assert.equal(calls.assert, 0);
    assert.equal(calls.commit, 0);
    assert.equal(handlerCalls, 0, name + ': 不得进入 handler');
    assert.equal(runner.diagnostics().totals.failed, 1, name);
    assert.equal(runner.diagnostics().totals.executed, 0, name);
  }
  // authorize 完全未配置（非函数）。
  const { store, calls } = fakeLease();
  const runnerMissing = createBackgroundTaskRunner({ leaseStore: store, instanceId: 'inst-fake', now: () => STARTER, autoRenew: false });
  let handleMissing = 0;
  await assert.rejects(runnerMissing.run(G_SPEC, async () => { handleMissing += 1; return {}; }), (e) => e.code === 'UNAUTHORIZED');
  assert.equal(calls.acquire, 0);
  assert.equal(handleMissing, 0);
  assert.throws(() => createBackgroundTaskRunner({ leaseStore: null, instanceId: 'x', authorize: () => true }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => createBackgroundTaskRunner({ leaseStore: {}, instanceId: '', authorize: () => true }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => createBackgroundTaskRunner({ leaseStore: {}, instanceId: 'x', authorize: () => true, defaultLeaseTtlMs: 0 }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => createBackgroundTaskRunner({ leaseStore: {}, instanceId: 'x', authorize: () => true, autoRenew: 'yes' }), (e) => e.code === 'INVALID_INPUT');
});

test('g2: 执行中与提交前撤权/授权不明 → UNAUTHORIZED，未确认提交不落账', async () => {
  // before-execute 拒绝：已领租约但 handler 不入、不提交。
  {
    const { store, calls } = fakeLease();
    let handlerCalls = 0;
    const runner = mkRunner(store, { authorize: (req) => req.phase !== 'before-execute' });
    await assert.rejects(runner.run(G_SPEC, async () => { handlerCalls += 1; return {}; }), (e) => e.code === 'UNAUTHORIZED');
    assert.equal(handlerCalls, 0);
    assert.equal(calls.acquire, 1);
    assert.equal(calls.commit, 0);
    assert.equal(calls.release, 0, '失败不自动 release（留给到期接管）');
  }
  // handler 正常跑完后 before-commit 被撤权：拒绝返回，不 markCommitted。
  {
    const { store, calls } = fakeLease();
    let handlerCalls = 0;
    const runner = mkRunner(store, { authorize: (req) => req.phase !== 'before-commit' });
    await assert.rejects(runner.run(G_SPEC, async () => { handlerCalls += 1; return { wrote: true }; }), (e) => e.code === 'UNAUTHORIZED');
    assert.equal(handlerCalls, 1);
    assert.equal(calls.acquire, 1);
    assert.equal(calls.commit, 0, '提交前撤权必须拒 markCommitted');
    assert.equal(runner.diagnostics().totals.committed, 0);
  }
  // handler 内 ctx.authorize 授权不明：抛 UNAUTHORIZED 归为本次任务失败，不提交。
  {
    const { store, calls } = fakeLease();
    let handleReached = false;
    const runner = mkRunner(store, { authorize: (req) => req.phase !== 'task-authorize' });
    await assert.rejects(runner.run(G_SPEC, async (ctx) => { handleReached = true; await ctx.authorize({ action: 'extra-write' }); return {}; }), (e) => e.code === 'UNAUTHORIZED');
    assert.equal(handleReached, true);
    assert.equal(calls.commit, 0);
    assert.equal(calls.release, 0);
  }
});

test('g3: 租约端口返回怪形状/非真值/抛未知错一律 fail-closed', async () => {
  // acquireLease 形状不明。
  const acquireBads = [
    ['null', async () => null],
    ['string', async () => 'ok'],
    ['no-term', async () => ({ acquired: true })],
    ['term-zero', async () => ({ acquired: true, term: 0 })],
    ['unknown-reason', async () => ({ acquired: false, reason: 'weird' })],
    ['no-reason', async () => ({ acquired: false })],
    ['throw-ordinary', async () => { throw new Error('lease disk unknown'); }],
    ['throw-lease-unavailable', async () => { throw leaseError('LEASE_UNAVAILABLE', 'explicit unknown'); }],
    ['throw-stale', async () => { throw leaseError('STALE_TERM', 'explicit stale'); }],
  ];
  for (const [name, fn] of acquireBads) {
    const { store, calls } = fakeLease({ acquire: fn });
    let handlerCalls = 0;
    const runner = mkRunner(store);
    const expected = name === 'throw-stale' ? 'STALE_TERM' : 'LEASE_UNAVAILABLE';
    await assert.rejects(runner.run(G_SPEC, async () => { handlerCalls += 1; return {}; }), (e) => { assert.equal(e.code, expected, name); return true; });
    assert.equal(handlerCalls, 0, name);
    assert.equal(calls.assert, 0, name);
    assert.equal(calls.commit, 0, name);
  }
  // 合法 already-leased 归一返回（不抛错，不执行）。
  {
    const { store, calls } = fakeLease({ acquire: async () => ({ acquired: false, reason: 'already-leased', activeTerm: 7, holderInstanceId: 'other', expiresAt: new Date(STARTER + 999).toISOString() }) });
    let handlerCalls = 0;
    const res = await mkRunner(store).run(G_SPEC, async () => { handlerCalls += 1; return {}; });
    assert.equal(res.executed, false);
    assert.equal(res.reason, 'already-leased');
    assert.equal(res.activeTerm, 7);
    assert.equal(res.holderInstanceId, 'other');
    assert.equal(handlerCalls, 0);
    assert.equal(calls.assert, 0);
    assert.equal(calls.commit, 0);
  }
  // 端口关键方法缺失：preflight 即拒，不触任何方法、不进 handler。
  for (const missing of ['acquire', 'assert', 'commit']) {
    const { store, calls } = fakeLease({ [missing]: null });
    let handlerCalls = 0;
    await assert.rejects(mkRunner(store).run(G_SPEC, async () => { handlerCalls += 1; return {}; }), (e) => e.code === 'LEASE_UNAVAILABLE');
    assert.equal(calls.acquire + calls.assert + calls.commit, 0, 'missing ' + missing);
    assert.equal(handlerCalls, 0);
  }
  // assertTermActive 非真值或未知异常。
  const assertBads = [
    ['undefined', async () => undefined, 'STALE_TERM'],
    ['false', async () => false, 'STALE_TERM'],
    ['string', async () => 'active', 'STALE_TERM'],
    ['throw-ordinary', async () => { throw new Error('lease io unknown'); }, 'LEASE_UNAVAILABLE'],
    ['throw-lost', async () => { throw leaseError('LEASE_LOST', 'lost'); }, 'LEASE_LOST'],
  ];
  for (const [name, fn, expected] of assertBads) {
    const { store, calls } = fakeLease({ assert: fn });
    let handlerCalls = 0;
    await assert.rejects(mkRunner(store).run(G_SPEC, async () => { handlerCalls += 1; return {}; }), (e) => { assert.equal(e.code, expected, name); return true; });
    assert.equal(handlerCalls, 0, name + ': before-execute 复核失败不得进 handler');
    assert.equal(calls.commit, 0, name);
  }
  // markCommitted 非真值/拒绝/未知异常。
  const commitBads = [
    ['committed-false', async () => ({ committed: false }), 'STALE_TERM'],
    ['false', async () => false, 'STALE_TERM'],
    ['throw-ordinary', async () => { throw new Error('commit io unknown'); }, 'LEASE_UNAVAILABLE'],
    ['throw-stale', async () => { throw leaseError('STALE_TERM', 'taken over'); }, 'STALE_TERM'],
  ];
  for (const [name, fn, expected] of commitBads) {
    const { store, calls } = fakeLease({ commit: fn });
    let handlerCalls = 0;
    await assert.rejects(mkRunner(store).run(G_SPEC, async () => { handlerCalls += 1; return { wrote: true }; }), (e) => { assert.equal(e.code, expected, name); return true; });
    assert.equal(handlerCalls, 1, name);
    assert.equal(calls.commit, 1, name);
    assert.equal(calls.acquire, 1, name);
  }
  // handler 成功后提交前 assertTermActive 返回 false：拒提交，不调 markCommitted。
  {
    let n = 0;
    const { store, calls } = fakeLease({ assert: async () => { n += 1; return n === 1; } });
    let handlerCalls = 0;
    await assert.rejects(mkRunner(store).run(G_SPEC, async () => { handlerCalls += 1; return { wrote: true }; }), (e) => e.code === 'STALE_TERM');
    assert.equal(handlerCalls, 1);
    assert.equal(calls.assert, 2);
    assert.equal(calls.commit, 0, '提交前 assert 失效必须拒 markCommitted');
  }
});

test('g4: 非法 spec 直接 INVALID_INPUT，不触租约不调 handler', async () => {
  const cases = [
    ['未知键', { ...G_SPEC, bogus: 1 }, undefined],
    ['缺 handler', G_SPEC, 'none'],
    ['坏 taskType', { ...G_SPEC, taskType: 'bogus' }, undefined],
    ['空 scopeId', { ...G_SPEC, scopeId: '' }, undefined],
    ['空 windowKey', { ...G_SPEC, windowKey: '' }, undefined],
    ['坏 leaseTtlMs', { ...G_SPEC, leaseTtlMs: 0 }, undefined],
    ['坏 operationId', { ...G_SPEC, operationId: 'bad op with spaces' }, undefined],
    ['空 taskId', { ...G_SPEC, taskId: '' }, undefined],
  ];
  for (const [name, spec, mode] of cases) {
    const { store, calls } = fakeLease();
    let handlerCalls = 0;
    const runner = mkRunner(store);
    const handler = mode === 'none' ? 'not-a-function' : async () => { handlerCalls += 1; return {}; };
    await assert.rejects(runner.run(spec, handler), (e) => { assert.equal(e.code, 'INVALID_INPUT', name); return true; });
    assert.equal(calls.acquire, 0, name);
    assert.equal(handlerCalls, 0, name);
  }
});

// ---------------------------------------------------------------------------
// (h) runner.leaseGuard 复用 + 自动续约 unref 计时器
// ---------------------------------------------------------------------------
test('h: runner.leaseGuard 绑定任期/授权实时复核，autoRenew 执行期间续约结束后停止', async () => {
  const clock = makeClock();
  const store = createInMemoryTaskLeaseStore({ now: () => clock.nowMs() });
  const runner = createBackgroundTaskRunner({ leaseStore: store, instanceId: 'inst-a', authorize: () => true, now: () => clock.nowMs(), defaultLeaseTtlMs: 1000, autoRenew: false });
  const acq = store.acquireLease({ taskId: 'task-h', scopeId: 'amber', taskType: 'organize', instanceId: 'inst-a', leaseTtlMs: 1000, operationId: 'op-h' });
  const guard = runner.leaseGuard({ taskId: 'task-h', term: acq.term });
  assert.equal(await guard.assertTermActive(), true);
  assert.equal(await guard.beforeCommit(), true);
  clock.advance(1001);
  await assert.rejects(guard.assertTermActive(), (e) => e.code === 'STALE_TERM');
  await assert.rejects(guard.beforeCommit(), (e) => e.code === 'STALE_TERM');
  assert.throws(() => runner.leaseGuard({ taskId: '', term: 1 }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => runner.leaseGuard({ taskId: 'task-h', term: 0 }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => runner.leaseGuard({ taskId: 'task-h', term: 1.5 }), (e) => e.code === 'INVALID_INPUT');
  const acq2 = store.acquireLease({ taskId: 'task-h2', scopeId: 'amber', taskType: 'organize', instanceId: 'inst-a', leaseTtlMs: 5000, operationId: 'op-h2' });
  const runnerDeny = createBackgroundTaskRunner({ leaseStore: store, instanceId: 'inst-a', authorize: () => false, now: () => clock.nowMs(), defaultLeaseTtlMs: 5000, autoRenew: false });
  const guardDeny = runnerDeny.leaseGuard({ taskId: 'task-h2', term: acq2.term });
  await assert.rejects(guardDeny.assertTermActive(), (e) => e.code === 'UNAUTHORIZED');
  await assert.rejects(guardDeny.beforeCommit(), (e) => e.code === 'UNAUTHORIZED');
  // 非持有实例复用别人的 taskId/term：被 assertTermActive 拦截。
  const runnerOther = createBackgroundTaskRunner({ leaseStore: store, instanceId: 'inst-other', authorize: () => true, now: () => clock.nowMs(), defaultLeaseTtlMs: 5000, autoRenew: false });
  const guardOther = runnerOther.leaseGuard({ taskId: 'task-h2', term: acq2.term });
  await assert.rejects(guardOther.assertTermActive(), (e) => e.code === 'STALE_TERM');

  const autoRunner = createBackgroundTaskRunner({ leaseStore: store, instanceId: 'inst-auto', authorize: () => true, now: () => clock.nowMs(), defaultLeaseTtlMs: 1000, autoRenew: true, renewIntervalMs: 15 });
  const res = await autoRunner.run({ scopeId: 'amber', taskType: 'temperature', windowKey: 'h-auto', taskId: 'task-auto' }, async (ctx) => { await delay(90); return { term: ctx.term }; });
  assert.equal(res.executed, true);
  assert.equal(res.committed, true);
  const rec = store.inspectLease({ taskId: 'task-auto' });
  assert.equal(rec.status, 'completed');
  const renews = rec.timeline.filter((e) => e.kind === 'renewed').length;
  assert.ok(renews >= 2, '执行期间应自动续约多次，实际 ' + renews);
  assert.equal(rec.timeline[0].kind, 'acquired');
  assert.equal(rec.timeline.at(-1).kind, 'committed');
  const lenAfter = rec.timeline.length;
  await delay(60);
  assert.equal(store.inspectLease({ taskId: 'task-auto' }).timeline.length, lenAfter, '任务结束后必须清除自动续约定时器');
});

// ---------------------------------------------------------------------------
// (i) 四类执行器可选护栏（未传时 legacy 行为由既有测试验证；此处传护栏）
// ---------------------------------------------------------------------------

test('i1: forgetting/executor 写盘前复核：false→STALE_TERM、空对象→LEASE_UNAVAILABLE、verifyTerm 成功放行', async (t) => {
  const descriptor = await createForgettingDescriptor(t);
  const plan = descriptor.plan;
  const executedAt = new Date(Date.parse(plan.now) + 3600000).toISOString();
  let calls = 0;
  const fakeStore = { archiveEphemeral: async () => { calls += 1; return { archived: true }; } };
  const makeExec = (extra) => createForgetExecutor({ store: fakeStore, scopeId: 'amber', authorize: (req) => req.kind === 'forget-archive', now: () => executedAt, ...extra });
  await assert.rejects(makeExec({ leaseGuard: { assertTermActive: () => false } }).execute(plan, { operationId: 'op-forget-deny' }), (e) => e.code === 'STALE_TERM');
  assert.equal(calls, 0, '护栏 false 不得调用 store.archiveEphemeral');
  await assert.rejects(makeExec({ leaseGuard: {} }).execute(plan, { operationId: 'op-forget-empty' }), (e) => e.code === 'LEASE_UNAVAILABLE');
  assert.equal(calls, 0, '空护栏对象 fail-closed 零写盘');
  await assert.rejects(makeExec({ verifyTerm: () => undefined }).execute(plan, { operationId: 'op-forget-undef' }), (e) => e.code === 'STALE_TERM');
  assert.equal(calls, 0);
  const seen = [];
  const result = await makeExec({ verifyTerm: (kind, info) => { seen.push({ kind, phase: info.phase, operationId: info.operationId }); return true; } }).execute(plan, { operationId: 'op-forget-ok' });
  assert.deepEqual(result, { archived: true });
  assert.equal(calls, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, 'commit', '最终 archiveEphemeral 写前走提交级护栏（含 beforeCommit）');
  assert.equal(seen[0].phase, 'forget-execute');
  assert.equal(seen[0].operationId, 'op-forget-ok');
});

async function makeOrganizeGuardFixture(t) {
  const root = await makeTemp(t, 'shiori-bg-orgguard-');
  const fileStore = await createFileStore({ root, activeScopeId: 'amber', config: CONFIG, policy: evaluateMutation, renderL1 });
  const sparkStore = await openSparkStore({ root, scopeId: 'amber' });
  for (const id of ['card-a', 'card-b', 'card-c']) await seedCard(sparkStore, id);
  for (let i = 1; i <= 10; i += 1) await seedCard(sparkStore, 'm' + i);
  await seedTopic(fileStore, 'notes', '合并目标原文。', { title: '合并目标' });
  await seedTopic(fileStore, 'alt', '归档目标原文。', { title: '归档目标' });
  const plan = await makeLinkPlan(sparkStore, 'amber', { idA: 'card-a', idB: 'card-b', rel: 'related' });
  const service = await createShioriService({ root, activeScopeId: 'amber', config: CONFIG });
  const mergePlan = await makeMergePlan(service, sparkStore, 'amber', 'notes', ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10']);
  const altItem = await service.readTopic('alt');
  const archivePlan = {
    version: 1, scopeId: 'amber', candidateId: 'archive-topic:alt', kind: 'archive-topic', sources: [],
    topic: { key: 'alt', expectedRevision: altItem.revision, archivedAt: '2026-12-01T00:00:00.000Z' },
  };
  const sparksPath = path.join(root, 'sparks', 'scopes', 'amber', 'sparks.json');
  return {
    root, fileStore, sparkStore, plan, mergePlan, archivePlan, sparksPath,
    snapshotSparks: () => readOrNull(sparksPath),
    async freshTopic(key) {
      const fsx = await createFileStore({ root, activeScopeId: 'amber', config: CONFIG, policy: evaluateMutation, renderL1 });
      return fsx.readTopic(key);
    },
  };
}

async function runGuardRound(root, plan, operationId, extra = {}, actor = 'main-session') {
  const exec = await createOrganizerExecutor({ root, scopeId: 'amber', authorize: async () => true, ...extra });
  try {
    return await exec.executeRound(round(plan, operationId, actor));
  } finally {
    exec.close();
  }
}

test('i2: organize/executor link 护栏：拒写零变化，成功路径逐阶段复核', async (t) => {
  // link：guard false → STALE_TERM，sparks 文件一字节不动。
  {
    const fx = await makeOrganizeGuardFixture(t);
    const before = await fx.snapshotSparks();
    await assert.rejects(runGuardRound(fx.root, fx.plan, 'op-link-deny', { leaseGuard: { assertTermActive: () => false } }), (e) => e.code === 'STALE_TERM');
    assert.equal(await fx.snapshotSparks(), before, 'link 护栏拒写后 sparks.json 不得变化');
  }
  // link：空护栏对象 → LEASE_UNAVAILABLE，零写。
  {
    const fx = await makeOrganizeGuardFixture(t);
    const before = await fx.snapshotSparks();
    await assert.rejects(runGuardRound(fx.root, fx.plan, 'op-link-empty', { leaseGuard: {} }), (e) => e.code === 'LEASE_UNAVAILABLE');
    assert.equal(await fx.snapshotSparks(), before);
  }
  // link：成功路径，leaseGuard + verifyTerm 都逐次严格 true 放行。
  {
    const fx = await makeOrganizeGuardFixture(t);
    const calls = [];
    const verifyCalls = [];
    const res = await runGuardRound(fx.root, fx.plan, 'op-link-ok', {
      leaseGuard: (kind, info) => { calls.push({ kind, phase: info.phase, operationId: info.operationId }); return true; },
      verifyTerm: (kind, info) => { verifyCalls.push({ kind, phase: info.phase }); return true; },
    });
    assert.equal(res.status, 'completed');
    assert.equal(res.kind, 'link');
    const phases = calls.map((c) => c.phase);
    assert.ok(phases.includes('organize-round'), 'link 护栏点含 organize-round：' + phases.join(','));
    assert.ok(phases.includes('link-apply'), 'link 护栏点含 link-apply：' + phases.join(','));
    assert.equal(calls.find((c) => c.phase === 'organize-round')?.kind, 'write');
    assert.equal(calls.find((c) => c.phase === 'link-apply')?.kind, 'commit', 'link 业务写前走提交级护栏（含 beforeCommit）');
    assert.ok(verifyCalls.length >= 2, 'verifyTerm 同样在每个护栏点被调用');
    assert.ok(calls.every((c) => c.operationId === 'op-link-ok'));
    const after = JSON.parse(await fx.snapshotSparks());
    assert.ok(after.cards['card-a'].links.some((l) => l.target === 'card-b' && l.rel === 'related'));
  }
});

test('i3: organize/executor merge-topic 护栏：write/commit 各阶段复核，beforeCommit 拒写保留源卡', async (t) => {
  // 成功：write ≥3 且 commit ≥1，四阶段护栏点均被调用。
  {
    const fx = await makeOrganizeGuardFixture(t);
    const calls = [];
    const res = await runGuardRound(fx.root, fx.mergePlan, 'op-merge-ok', {
      leaseGuard: (kind, info) => { calls.push({ kind, phase: info.phase }); return true; },
    });
    assert.equal(res.status, 'completed');
    assert.equal(res.kind, 'merge-topic');
    assert.equal(res.changedItems, 11, '10 源卡退休 + 1 topic 写计 11');
    const phases = calls.map((c) => c.phase);
    for (const ph of ['organize-round', 'merge-topic-write', 'merge-topic-before-retire', 'merge-topic-retire']) {
      assert.ok(phases.includes(ph), '缺少 merge 护栏点 ' + ph + '；实际 ' + phases.join(','));
    }
    assert.ok(calls.filter((c) => c.kind === 'write').length >= 3);
    assert.ok(calls.filter((c) => c.kind === 'commit').length >= 1);
    const after = JSON.parse(await fx.snapshotSparks());
    for (let i = 1; i <= 10; i += 1) assert.notEqual(after.cards['m' + i].state, 'active', '源卡 m' + i + ' 应已退休');
    const topic = await fx.freshTopic('notes');
    assert.ok(topic.body.includes('shiori-p3-sources'), 'topic 已写入源保全块');
  }
  // beforeCommit 抛普通错：merge 在退休前被 commit 护栏拦下（LEASE_UNAVAILABLE），源卡仍 active，topic 已提交。
  {
    const fx = await makeOrganizeGuardFixture(t);
    let caught = null;
    try {
      await runGuardRound(fx.root, fx.mergePlan, 'op-merge-commit-fail', {
        leaseGuard: { assertTermActive: () => true, beforeCommit: () => { throw new Error('commit guard boom'); } },
      });
    } catch (e) { caught = e; }
    assert.ok(caught, 'beforeCommit 抛错必须使 executeRound 失败');
    assert.equal(caught.code, 'LEASE_UNAVAILABLE', '未识别错误归为 LEASE_UNAVAILABLE（fail-closed）');
    assert.equal(caught.phase, 'sources-retire');
    assert.equal(caught.topicCommitted, true, 'topic 第 1 阶段已落盘，退休阶段被拦');
    const after = JSON.parse(await fx.snapshotSparks());
    for (let i = 1; i <= 10; i += 1) {
      assert.equal(after.cards['m' + i].state, 'active', '源卡 m' + i + ' 必须仍 active');
      assert.equal(after.cards['m' + i].revision, 1, '源卡 revision 不得推进');
    }
    const topic = await fx.freshTopic('notes');
    assert.ok(topic.body.includes('shiori-p3-sources'), 'topic 阶段已提交（供到期重试幂等恢复退休）');
  }
  // merge 空护栏对象：LEASE_UNAVAILABLE 且 sparks 与 topic 都零变化。
  {
    const fx = await makeOrganizeGuardFixture(t);
    const beforeSparks = await fx.snapshotSparks();
    const beforeTopic = JSON.stringify(await fx.freshTopic('notes'));
    await assert.rejects(runGuardRound(fx.root, fx.mergePlan, 'op-merge-empty', { leaseGuard: {} }), (e) => e.code === 'LEASE_UNAVAILABLE');
    assert.equal(await fx.snapshotSparks(), beforeSparks);
    assert.equal(JSON.stringify(await fx.freshTopic('notes')), beforeTopic);
  }
  // merge 护栏 false：STALE_TERM 且 sparks 与 topic 都零变化。
  {
    const fx = await makeOrganizeGuardFixture(t);
    const beforeSparks = await fx.snapshotSparks();
    const beforeTopic = JSON.stringify(await fx.freshTopic('notes'));
    await assert.rejects(runGuardRound(fx.root, fx.mergePlan, 'op-merge-deny', { leaseGuard: { assertTermActive: () => false } }), (e) => e.code === 'STALE_TERM');
    assert.equal(await fx.snapshotSparks(), beforeSparks);
    assert.equal(JSON.stringify(await fx.freshTopic('notes')), beforeTopic);
  }
});

test('i4: organize/executor archive-topic 护栏：拒写 topic 不变，成功路径含 archive-topic-write 复核点', async (t) => {
  {
    const fx = await makeOrganizeGuardFixture(t);
    const beforeSparks = await fx.snapshotSparks();
    const beforeTopic = JSON.stringify(await fx.freshTopic('alt'));
    await assert.rejects(
      runGuardRound(fx.root, fx.archivePlan, 'op-arch-deny', { leaseGuard: { assertTermActive: () => false } }, 'authorized-idle-heartbeat'),
      (e) => e.code === 'STALE_TERM',
    );
    assert.equal(JSON.stringify(await fx.freshTopic('alt')), beforeTopic, 'archive 护栏拒写后 topic 不变');
    assert.equal(await fx.snapshotSparks(), beforeSparks);
  }
  {
    const fx = await makeOrganizeGuardFixture(t);
    const calls = [];
    const res = await runGuardRound(fx.root, fx.archivePlan, 'op-arch-ok', {
      leaseGuard: (kind, info) => { calls.push({ kind, phase: info.phase }); return true; },
    }, 'authorized-idle-heartbeat');
    assert.equal(res.status, 'completed');
    assert.equal(res.kind, 'archive-topic');
    const phases = calls.map((c) => c.phase);
    assert.ok(phases.includes('archive-topic-write'), 'archive-topic 护栏点：' + phases.join(','));
    assert.ok(phases.includes('organize-round'));
  }
});

// ---------------------------------------------------------------------------
// (i5) forgetting/auto 执行器可选护栏：apply/undo/evaluate 写点逐次复核
// ---------------------------------------------------------------------------
async function makeAutoGuardFixture(t) {
  const root = await makeTemp(t, 'shiori-bg-autoguard-');
  const stateRoot = path.join(root, 'state');
  await fsp.mkdir(stateRoot, { recursive: true });
  const source = makeCandidateReplaySource();
  const log = [];
  const state = makeFakeServiceState(source.rows);
  const stateStore = createStateStore({ stateRoot });
  const autoPath = path.join(stateRoot, 'auto-organize.json');
  const makeEngine = (extra = {}) => createAutoEngine({
    nowIso: () => AUTO_NOW, mode: () => 'suggest', params: () => autoParams(),
    replaySource: source, serviceFor: makeFakeServiceFor(state, log), store: stateStore.autoStore, ...extra,
  });
  return { root, stateRoot, autoPath, source, log, state, stateStore, makeEngine };
}

test('i5: auto engine 护栏：写盘前/落账前/撤销前逐次复核，失租即拒写', async (t) => {
  const runsOf = async (fx) => (await fx.stateStore.autoStore.read())?.state?.runs?.length ?? 0;
  // 空护栏对象 → LEASE_UNAVAILABLE，零 mutate、无 run 账本、无 auto 文件。
  {
    const fx = await makeAutoGuardFixture(t);
    const engine = fx.makeEngine({ leaseGuard: {} });
    await assert.rejects(engine.apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-auto-empty' }), (e) => e.code === 'LEASE_UNAVAILABLE');
    assert.equal(fx.log.length, 0);
    assert.equal(await runsOf(fx), 0);
    assert.equal(await readOrNull(fx.autoPath), null);
  }
  // 护栏 false → 第一条 archive 写盘前 STALE_TERM，零 mutate。
  {
    const fx = await makeAutoGuardFixture(t);
    const engine = fx.makeEngine({ leaseGuard: { assertTermActive: () => false } });
    await assert.rejects(engine.apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-auto-false' }), (e) => e.code === 'STALE_TERM');
    assert.equal(fx.log.length, 0);
    assert.equal(await runsOf(fx), 0);
    assert.equal(await readOrNull(fx.autoPath), null);
  }
  // evaluate 只读阶段：markEvaluated 落账前复核，false 拒绝。
  {
    const fx = await makeAutoGuardFixture(t);
    const engine = fx.makeEngine({ leaseGuard: () => false });
    await assert.rejects(engine.evaluate({ scopeId: 'amber', trigger: 'manual' }), (e) => e.code === 'STALE_TERM');
    assert.equal(fx.log.length, 0);
  }
  // 逐条 mutate 通过（4 条已落盘），到 run 落账前 commit 复核被拒：STALE_TERM，runs=0，不留半条账本。
  {
    const fx = await makeAutoGuardFixture(t);
    const calls = [];
    const engine = fx.makeEngine({
      leaseGuard: (kind, info) => { calls.push({ kind, phase: info.phase }); return info.phase !== 'auto-run-ledger'; },
    });
    await assert.rejects(engine.apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-auto-ledger-deny' }), (e) => e.code === 'STALE_TERM');
    assert.equal(fx.log.length, 4, '四条业务 mutate 已执行');
    assert.equal(await runsOf(fx), 0, 'run 账本不得落盘');
    assert.ok(calls.some((c) => c.kind === 'commit' && c.phase === 'auto-run-ledger'));
    assert.ok(calls.some((c) => c.kind === 'write' && c.phase === 'auto-op-write'));
  }
  // verifyTerm 单独启用：成功路径覆盖 op-write / run-ledger(commit) / run-anchor 三阶段。
  {
    const fx = await makeAutoGuardFixture(t);
    const verifyCalls = [];
    const engine = fx.makeEngine({
      verifyTerm: (kind, info) => { verifyCalls.push({ kind, phase: info.phase }); return true; },
    });
    const res = await engine.apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-auto-verify-ok' });
    assert.equal(res.applied, 4);
    assert.equal(res.replay, false);
    assert.equal(fx.log.length, 4);
    assert.equal(await runsOf(fx), 1);
    assert.ok(verifyCalls.some((c) => c.kind === 'write' && c.phase === 'auto-op-write'));
    assert.ok(verifyCalls.some((c) => c.kind === 'commit' && c.phase === 'auto-run-ledger'));
    assert.ok(verifyCalls.some((c) => c.kind === 'write' && c.phase === 'auto-run-anchor'), '实际阶段：' + verifyCalls.map((c) => c.kind + ':' + c.phase).join(','));
  }
  // undo：apply 成功后再撤销，撤销写盘前护栏 false → STALE_TERM，无额外 mutate、账本不标撤销。
  {
    const fx = await makeAutoGuardFixture(t);
    const applied = await fx.makeEngine().apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-auto-for-undo' });
    assert.equal(applied.applied, 4);
    const beforeUndo = await readOrNull(fx.autoPath);
    const logBefore = fx.log.length;
    const engine = fx.makeEngine({
      leaseGuard: (kind, info) => info.phase !== 'auto-undo-op-write',
    });
    await assert.rejects(engine.undo({ scopeId: 'amber', runId: applied.runId }), (e) => e.code === 'STALE_TERM');
    assert.equal(fx.log.length, logBefore, '撤销护栏拒写后不得新增 mutate');
    assert.equal(await readOrNull(fx.autoPath), beforeUndo, 'run 账本字节不得变化（未标 undoneAt）');
  }
});

// ---------------------------------------------------------------------------
// (i6) semantic/incremental 可选护栏：批写前复核、拒写不外抛、保留 pending
// ---------------------------------------------------------------------------
async function makeIndexGuardFixture(t) {
  const root = await makeTemp(t, 'shiori-bg-idxguard-');
  const stateRoot = path.join(root, 'state');
  const vectorPath = path.join(stateRoot, 'semantic', 'amber.json');
  const cards = [
    { id: 'card-1', state: 'active', revision: 1, title: '卡一', summary: '摘要一', content: '正文一' },
    { id: 'card-2', state: 'active', revision: 1, title: '卡二', summary: '摘要二', content: '正文二' },
  ];
  function makeQueue(extra = {}) {
    const provider = makeStubProvider({ dims: 8 });
    const queue = createSemanticIncrementalQueue({
      scopeId: 'amber', provider,
      openVectorStore: async () => openSemanticVectorStore({ stateRoot, scopeId: 'amber', model: 'stub/model', dims: 8 }),
      readCard: async (id) => { const c = cards.find((x) => x.id === id); return c ? { ...c } : null; },
      listActive: async () => cards.map((c) => ({ ...c })),
      embedText: (card) => [card.title, card.summary, card.content].filter(Boolean).join('\n'),
      gate: createSemanticGate(), debounceMs: 20, ...extra,
    });
    return { queue, provider };
  }
  return { root, stateRoot, vectorPath, cards, makeQueue };
}

test('i6: incremental flush 护栏：失租/撤权不外抛、不落盘、保留 pending 并记诊断', async (t) => {
  // leaseGuard 对象 false → lease-lost，pending 保留，不落盘。
  {
    const fx = await makeIndexGuardFixture(t);
    const { queue } = fx.makeQueue({ leaseGuard: { assertTermActive: () => false } });
    queue.markDirty('card-1');
    await queue.flushNow();
    const st = queue.stats();
    assert.equal(st.flushes, 0);
    assert.equal(st.pending, 1);
    assert.equal(st.lastSkipReason, 'lease-lost');
    assert.ok(typeof st.lastError === 'string' && st.lastError.length > 0);
    assert.equal(await readOrNull(fx.vectorPath), null, '拒写不得创建索引文件');
    queue.close();
  }
  // leaseGuard 空对象 → LEASE_UNAVAILABLE 同样收敛为 lease-lost，不外抛。
  {
    const fx = await makeIndexGuardFixture(t);
    const { queue } = fx.makeQueue({ leaseGuard: {} });
    queue.markDirty('card-1');
    await queue.flushNow();
    const st = queue.stats();
    assert.equal(st.flushes, 0);
    assert.equal(st.pending, 1);
    assert.equal(st.lastSkipReason, 'lease-lost');
    assert.ok(st.lastError.length > 0);
    assert.equal(await readOrNull(fx.vectorPath), null);
    queue.close();
  }
  // authorize 返回非严格 true / 抛错 / 非函数：unauthorized，保留 pending，不外抛。
  for (const [name, authorize, expectMsg] of [
    ['false', () => false, null],
    ['string', () => 'YES', null],
    ['throw', () => { throw new Error('auth-down-xyz'); }, 'auth-down-xyz'],
    ['not-function', 'yes', null],
  ]) {
    const fx = await makeIndexGuardFixture(t);
    const { queue } = fx.makeQueue({ authorize });
    queue.markDirty('card-1');
    await queue.flushNow();
    const st = queue.stats();
    assert.equal(st.flushes, 0, name);
    assert.equal(st.pending, 1, name);
    assert.equal(st.lastSkipReason, 'unauthorized', name);
    assert.ok(typeof st.lastError === 'string' && st.lastError.length > 0, name);
    if (expectMsg !== null) assert.ok(st.lastError.includes(expectMsg), name + ': ' + st.lastError);
    assert.equal(await readOrNull(fx.vectorPath), null, name);
    queue.close();
  }
  // canWrite=false 的 legacy host-readonly 判定优先于护栏，诊断保持原值。
  {
    const fx = await makeIndexGuardFixture(t);
    const { queue } = fx.makeQueue({ canWrite: () => false, leaseGuard: () => false });
    queue.markDirty('card-1');
    await queue.flushNow();
    const st = queue.stats();
    assert.equal(st.lastSkipReason, 'host-readonly');
    assert.equal(st.pending, 1);
    assert.equal(st.embedded, 0);
    assert.equal(st.flushes, 1, 'legacy 空转路径保持既有语义（flushes 计数）');
    assert.equal(await readOrNull(fx.vectorPath), null);
    queue.close();
  }
  // 提交前 save 复核失败：已取走的 batch 放回 dirty；下一轮护栏恢复后能正常补齐落盘。
  {
    const fx = await makeIndexGuardFixture(t);
    let n = 0; let allow = false;
    const { queue } = fx.makeQueue({ leaseGuard: { assertTermActive: () => { n += 1; return allow || n <= 2; } } });
    queue.markDirty('card-1');
    await queue.flushNow();
    const st = queue.stats();
    assert.equal(n, 3, '应分别复核 preflight / upsert / save 三次，实际 ' + n);
    assert.equal(st.flushes, 0, '复核失败不得计作成功 flush');
    assert.equal(st.pending, 1, '已取走 batch 必须放回 dirty');
    assert.equal(st.lastSkipReason, 'lease-lost');
    assert.ok(st.lastError.length > 0);
    assert.equal(await readOrNull(fx.vectorPath), null, 'save 被拦不得落盘');
    allow = true;
    await queue.flushNow();
    const st2 = queue.stats();
    assert.equal(st2.flushes, 1, '护栏恢复后的下一轮正常 flush');
    assert.equal(st2.pending, 0, '补齐后无 pending');
    const file = JSON.parse(await fsp.readFile(fx.vectorPath, 'utf8'));
    assert.deepEqual(Object.keys(file.entries), ['card-1']);
    queue.close();
  }
  // authorize 单独启用：回调成功严格 true 时正常落盘（混合护栏路径）。
  {
    const fx = await makeIndexGuardFixture(t);
    const seen = [];
    const { queue } = fx.makeQueue({ authorize: (req) => { seen.push(req.op); return true; } });
    queue.markDirty('card-2');
    await queue.flushNow();
    const st = queue.stats();
    assert.equal(st.flushes, 1);
    assert.equal(st.pending, 0);
    assert.ok(seen.includes('flush-cycle'));
    assert.ok(seen.includes('upsert'));
    assert.ok(seen.includes('save'));
    const file = JSON.parse(await fsp.readFile(fx.vectorPath, 'utf8'));
    assert.deepEqual(Object.keys(file.entries), ['card-2']);
    queue.close();
  }
});

test('i6b: incremental startupSync 护栏：upsert 阶段失租保留 pending、不落盘、后续可恢复', async (t) => {
  {
    const fx = await makeIndexGuardFixture(t);
    let n = 0;
    const { queue } = fx.makeQueue({ leaseGuard: { assertTermActive: () => { n += 1; return n <= 2; } } });
    await queue.kickStartupSync();
    const st = queue.stats();
    assert.equal(n, 3, 'preflight(1)+card-1 upsert(2) 通过，card-2 upsert(3) 被拒：实际 ' + n);
    assert.equal(st.startupSyncs, 0, '被拦的启动差集不得计作成功同步');
    assert.equal(st.pending, 2, '涉及卡全部回填 dirty');
    assert.equal(st.lastSkipReason, 'lease-lost');
    assert.ok(typeof st.lastError === 'string' && st.lastError.length > 0);
    assert.equal(await readOrNull(fx.vectorPath), null, '启动差集拒写不得落盘');
    queue.close();
  }
  {
    const fx = await makeIndexGuardFixture(t);
    let allow = false; let n = 0;
    const { queue } = fx.makeQueue({ leaseGuard: { assertTermActive: () => { n += 1; return allow || n <= 2; } } });
    await queue.kickStartupSync();
    assert.equal(queue.stats().startupSyncs, 0);
    allow = true;
    await queue.kickStartupSync();
    const st = queue.stats();
    assert.equal(st.startupSyncs, 1, '护栏恢复后启动差集应完成');
    const file = JSON.parse(await fsp.readFile(fx.vectorPath, 'utf8'));
    assert.deepEqual(Object.keys(file.entries).sort(), ['card-1', 'card-2'], '下一轮启动差集补齐两个卡索引');
    queue.close();
  }
  // 启动差集 authorize 撤权：unauthorized 诊断、零落盘。
  {
    const fx = await makeIndexGuardFixture(t);
    const { queue } = fx.makeQueue({ authorize: () => false });
    await queue.kickStartupSync();
    const st = queue.stats();
    assert.equal(st.startupSyncs, 0);
    assert.equal(st.lastSkipReason, 'unauthorized');
    assert.ok(st.lastError.length > 0);
    assert.equal(await readOrNull(fx.vectorPath), null);
    queue.close();
  }
});

// ---------------------------------------------------------------------------
// (j) 零后台生成式 LLM：静态导入/调用面 + 运行时断言
// ---------------------------------------------------------------------------
test('j: runner 零生成式 LLM/零网络依赖：静态导入仅 node:crypto 与 storage/paths，源码无网络/LLM 调用面', async () => {
  const source = await fsp.readFile(RUNNER_PATH, 'utf8');
  const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(specifiers)].sort(), ['../storage/paths.mjs', 'node:crypto'], 'runner 仅依赖纯函数模块与 crypto');
  assert.equal(specifiers.some((s) => /^node:(http|https|net|tls|dgram|child_process|worker_threads)$/.test(s)), false);
  for (const bad of ['openai', 'anthropic', 'ollama', 'generativelanguage', 'generativeai', 'chat.completions', 'chatCompletions', 'embedContent', 'generateContent', 'XMLHttpRequest', 'WebSocket', 'child_process', 'worker_threads', 'fetch(', 'http.request', 'https.request']) {
    assert.equal(source.includes(bad), false, 'runner 源码不得出现 ' + bad);
  }
  assert.equal(source.includes('setInterval'), true, '自动续约使用本机定时器，不派生工作线程');
  const mod = await import('../../src/service/background-runner.mjs');
  assert.deepEqual([...mod.TASK_TYPES].sort(), ['forgetting', 'index-rebuild', 'organize', 'temperature']);
  assert.equal(typeof mod.createBackgroundTaskRunner, 'function');
  assert.equal(typeof mod.createInMemoryTaskLeaseStore, 'function');
});

// ---------------------------------------------------------------------------
// (R1–R6) 交叉复核打回回归：租约回执不泄漏 / 怪形状 fail-closed / 提交级护栏 / 暂存后统一落盘
// ---------------------------------------------------------------------------
test('R1/R2: 内存租约跨 scope/taskType 一律 INVALID_INPUT（active/completed/released 均不泄漏）；runner 怪形状全拒', async () => {
  const clock = makeClock();
  const store = createInMemoryTaskLeaseStore({ now: () => clock.nowMs() });
  const t = 'task-r2-leak';
  const a = store.acquireLease({ taskId: t, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-a', leaseTtlMs: 1000, operationId: 'op-leak', meta: { private: 'amber-only' } });
  assert.equal(a.term, 1);
  const beforeActive = store.inspectLease({ taskId: t });
  for (const [name, args] of [
    ['active-cross-scope', { scopeId: 'delta', taskType: 'organize' }],
    ['active-cross-type', { scopeId: 'amber', taskType: 'forgetting' }],
  ]) {
    assert.throws(() => store.acquireLease({ taskId: t, ...args, instanceId: 'inst-x', leaseTtlMs: 1000, operationId: 'op-leak' }), (e) => e.code === 'INVALID_INPUT', name);
    assert.deepEqual(store.inspectLease({ taskId: t }), beforeActive, name + ': 既有记录不得被改动');
  }
  clock.advance(1001);
  assert.throws(() => store.acquireLease({ taskId: t, scopeId: 'delta', taskType: 'organize', instanceId: 'inst-x', leaseTtlMs: 1000, operationId: 'op-leak' }), (e) => e.code === 'INVALID_INPUT', '过期后仍不得由他方 scope 接管泄漏旧任期');
  const b = store.acquireLease({ taskId: t, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-b', leaseTtlMs: 5000, operationId: 'op-leak' });
  assert.equal(b.term, 2);
  assert.equal(store.inspectLease({ taskId: t }).term, 2);
  assert.equal(store.acquireLease({ taskId: t, scopeId: 'amber', taskType: 'organize', instanceId: 'inst-x', leaseTtlMs: 5000, operationId: 'op-leak' }).reason, 'already-leased');
  const committed = store.markCommitted({ taskId: t, instanceId: 'inst-b', term: 2, operationId: 'op-leak', effectDigest: 'digest-secret', receipt: { secret: 'only-amber' } });
  assert.equal(committed.committed, true);
  const afterCompleted = await store.inspectLease({ taskId: t });
  const crossCalls = [
    { scopeId: 'delta', taskType: 'organize' },
    { scopeId: 'amber', taskType: 'index-rebuild' },
  ];
  for (const args of crossCalls) {
    assert.throws(() => store.acquireLease({ taskId: t, ...args, instanceId: 'inst-x', leaseTtlMs: 5000, operationId: 'op-leak' }), (e) => e.code === 'INVALID_INPUT', 'completed 早退前必须先校验身份');
    assert.deepEqual(await store.inspectLease({ taskId: t }), afterCompleted);
  }
  const t2 = 'task-r2-released';
  store.acquireLease({ taskId: t2, scopeId: 'amber', taskType: 'temperature', instanceId: 'inst-a', leaseTtlMs: 1000, operationId: 'op-r2' });
  assert.equal(store.releaseLease({ taskId: t2, instanceId: 'inst-a', term: 1 }).released, true);
  const afterReleased = store.inspectLease({ taskId: t2 });
  assert.throws(() => store.acquireLease({ taskId: t2, scopeId: 'delta', taskType: 'temperature', instanceId: 'inst-x', leaseTtlMs: 1000, operationId: 'op-r2' }), (e) => e.code === 'INVALID_INPUT', 'released 记录同样不得跨 scope 重领');
  assert.throws(() => store.acquireLease({ taskId: t2, scopeId: 'amber', taskType: 'temperature', instanceId: 'inst-x', leaseTtlMs: 0, operationId: 'op-r2' }), (e) => e.code === 'INVALID_INPUT');
  assert.deepEqual(store.inspectLease({ taskId: t2 }), afterReleased);
  // runner：acquireLease 怪形状。
  const acquireShapeBads = [
    ['empty-object', async () => ({})], ['acquired-0', async () => ({ acquired: 0, term: 1 })],
    ['acquired-string', async () => ({ acquired: 'true', term: 1 })], ['acquired-undefined', async () => ({ acquired: true, term: 1, ok: undefined, valid: false })],
    ['term-zero', async () => ({ acquired: true, term: 0 })], ['term-float', async () => ({ acquired: true, term: 1.5 })],
    ['ok-false', async () => ({ acquired: true, term: 1, ok: false })], ['active-false', async () => ({ acquired: true, term: 1, active: false })],
    ['status-released', async () => ({ acquired: true, term: 1, status: 'released' })], ['status-expired', async () => ({ acquired: true, term: 1, status: 'expired' })],
    ['valid-false', async () => ({ acquired: true, term: 1, valid: false })],
  ];
  for (const [name, fn] of acquireShapeBads) {
    const { store: s, calls } = fakeLease({ acquire: fn });
    let h = 0;
    await assert.rejects(mkRunner(s).run(G_SPEC, async () => { h += 1; return {}; }), (e) => { assert.equal(e.code, 'LEASE_UNAVAILABLE', name); return true; });
    assert.equal(h, 0, name); assert.equal(calls.assert, 0, name); assert.equal(calls.commit, 0, name);
  }
  // runner：assertTermActive 怪形状（未显式成功一律 STALE_TERM）。
  const assertShapeBads = [
    'empty-object', { active: 'false' }, { active: true, status: 'released' }, { active: true, status: 'expired' },
    { ok: 0 }, { ok: true, code: 'STALE_TERM' }, { valid: true, active: false }, { acquired: false, active: true },
    { released: true, ok: true }, { active: true, status: 'active', acquired: false }, 0, 'true', null,
  ];
  for (const shape of assertShapeBads) {
    const name = 'assert:' + JSON.stringify(shape);
    const { store: s, calls } = fakeLease({ assert: async () => shape });
    let h = 0;
    await assert.rejects(mkRunner(s).run(G_SPEC, async () => { h += 1; return {}; }), (e) => { assert.equal(e.code, 'STALE_TERM', name); return true; });
    assert.equal(h, 0, name); assert.equal(calls.commit, 0, name);
  }
  // runner：markCommitted 怪形状。
  const commitShapeBads = [
    {}, { committed: 'true' }, { committed: true, status: 'released' }, { committed: true, ok: false },
    { status: 'completed', committed: false }, { ok: true, acquired: false }, { committed: true, code: 'STALE_TERM' },
    { status: 'completed', ok: false }, { status: 'completed', valid: false }, { status: 'error', ok: true }, null, 'true',
  ];
  for (const shape of commitShapeBads) {
    const name = 'commit:' + JSON.stringify(shape);
    const { store: s, calls } = fakeLease({ commit: async () => shape });
    await assert.rejects(mkRunner(s).run(G_SPEC, async () => ({ wrote: true })), (e) => { assert.equal(e.code, 'STALE_TERM', name); return true; });
    assert.equal(calls.commit, 1, name);
  }
  // runner：ctx.renew 怪形状同样不得视为续约成功。
  const renewShapeBads = [
    {}, { renewed: false }, { renewed: true, ok: false }, { renewed: true, status: 'completed' },
    { renewed: true, code: 'STALE_TERM' }, { ok: true, active: false }, { active: true, released: true }, null, 'true', 0,
  ];
  for (const shape of renewShapeBads) {
    const name = 'renew:' + JSON.stringify(shape);
    const { store: s } = fakeLease({ renew: async () => shape });
    const res = await mkRunner(s).run(G_SPEC, async (ctx) => {
      try { await ctx.renew(); return { code: 'NO_THROW' }; } catch (e) { return { code: e.code }; }
    });
    assert.equal(res.result.code, 'STALE_TERM', name);
  }
  for (const fn of [async () => { throw new Error('renew-io-broken'); }, async () => null]) {
    const { store: s } = fakeLease({ renew: fn });
    const res = await mkRunner(s).run(G_SPEC, async (ctx) => {
      try { await ctx.renew(); return { code: 'NO_THROW' }; } catch (e) { return { code: e.code }; }
    });
    assert.ok(res.result.code === 'STALE_TERM' || res.result.code === 'LEASE_UNAVAILABLE', '实际 ' + res.result.code);
  }
  // 显式成功形状（对象）仍可正常执行/提交，避免过度收紧。
  {
    const { store: s } = fakeLease({ assert: async () => ({ active: true, status: 'active', ok: true }), commit: async () => ({ committed: true, status: 'completed' }) });
    const res = await mkRunner(s).run(G_SPEC, async () => ({ ok: true }));
    assert.equal(res.executed, true); assert.equal(res.committed, true);
  }
});

test('R6: buildTaskKey 透传 libraryId/dataRoot，抛错/非法返回 fail-closed 不回退；自动续约结束后不再调 renewLease', async () => {
  {
    const { store, calls } = fakeLease();
    const seen = [];
    store.buildTaskKey = (args) => { seen.push(args); return 'custom-task-id-r6'; };
    const runner = createBackgroundTaskRunner({ leaseStore: store, instanceId: 'inst-r6', authorize: () => true, now: () => STARTER, defaultLeaseTtlMs: 1000, autoRenew: false, libraryId: 'lib-default', dataRoot: 'D:/default-root' });
    const res = await runner.run({ ...G_SPEC, libraryId: 'lib-spec', dataRoot: 'D:/spec-root' }, async (ctx) => ({ taskId: ctx.taskId, operationId: ctx.operationId }));
    assert.equal(res.executed, true);
    assert.equal(res.taskId, 'custom-task-id-r6');
    assert.equal(res.result.taskId, 'custom-task-id-r6');
    assert.equal(res.operationId, res.result.operationId);
    assert.deepEqual(seen, [{ libraryId: 'lib-spec', dataRoot: 'D:/spec-root', scopeId: 'amber', taskType: 'organize', windowKey: 'g-window' }]);
    assert.equal(calls.acquire, 1);
    const runner2 = createBackgroundTaskRunner({ leaseStore: store, instanceId: 'inst-r6b', authorize: () => true, now: () => STARTER, defaultLeaseTtlMs: 1000, autoRenew: false, libraryId: 'lib-default', dataRoot: 'D:/default-root' });
    await runner2.run(G_SPEC, async () => ({ ok: true }));
    assert.deepEqual(seen[1], { libraryId: 'lib-default', dataRoot: 'D:/default-root', scopeId: 'amber', taskType: 'organize', windowKey: 'g-window' }, '缺省 libraryId/dataRoot 同样透传');
  }
  const failures = [
    ['throw-ordinary', async () => { throw new Error('key io down'); }, 'LEASE_UNAVAILABLE'],
    ['throw-known', async () => { throw leaseError('LEASE_UNAVAILABLE', 'store unavailable'); }, 'LEASE_UNAVAILABLE'],
    ['empty', async () => '', 'LEASE_UNAVAILABLE'], ['number', async () => 123, 'LEASE_UNAVAILABLE'],
    ['too-long', async () => 'x'.repeat(257), 'LEASE_UNAVAILABLE'], ['null', async () => null, 'LEASE_UNAVAILABLE'],
  ];
  for (const [name, fn, expected] of failures) {
    const { store, calls } = fakeLease();
    store.buildTaskKey = fn;
    let h = 0;
    await assert.rejects(mkRunner(store).run(G_SPEC, async () => { h += 1; return {}; }), (e) => { assert.equal(e.code, expected, name); return true; });
    assert.equal(h, 0, name + ': 不得回退内置 key 继续执行'); assert.equal(calls.acquire, 0, name);
  }
  for (const [name, extra] of [['libraryId', { libraryId: 42 }], ['dataRoot', { dataRoot: {} }]]) {
    const { store, calls } = fakeLease(); let h = 0;
    await assert.rejects(mkRunner(store).run({ ...G_SPEC, ...extra }, async () => { h += 1; return {}; }), (e) => { assert.equal(e.code, 'INVALID_INPUT', name); return true; });
    assert.equal(calls.acquire, 0, name); assert.equal(h, 0, name);
  }
  // autoRenew：结束后清定时器且 renewLease 调用计数不再增长。
  {
    const clock = makeClock();
    const real = createInMemoryTaskLeaseStore({ now: () => clock.nowMs() });
    let renewCalls = 0;
    const spy = { ...real, renewLease: (args) => { renewCalls += 1; return real.renewLease(args); } };
    const runner = createBackgroundTaskRunner({ leaseStore: spy, instanceId: 'inst-renew', authorize: () => true, now: () => clock.nowMs(), defaultLeaseTtlMs: 1000, autoRenew: true, renewIntervalMs: 15 });
    const res = await runner.run({ ...G_SPEC, taskId: 'task-r6-renew' }, async () => { await delay(70); return { done: true }; });
    assert.equal(res.committed, true);
    const countAtEnd = renewCalls;
    assert.ok(countAtEnd >= 2, '执行期间应有自动续约，实际 ' + countAtEnd);
    await delay(80);
    assert.equal(renewCalls, countAtEnd, '结束后定时器必须已清，不得再调 renewLease');
    assert.equal(real.inspectLease({ taskId: 'task-r6-renew' }).status, 'completed');
  }
});

test('R3: forgetting / organize link / archive-topic 自定义 beforeCommit 在写盘前必须被调用并可拦截', async (t) => {
  {
    const descriptor = await createForgettingDescriptor(t);
    const plan = descriptor.plan;
    const executedAt = new Date(Date.parse(plan.now) + 3600000).toISOString();
    let archiveCalls = 0; let asserts = 0; let commits = 0;
    const makeExec = (extra) => createForgetExecutor({ store: { archiveEphemeral: async () => { archiveCalls += 1; return { archived: true }; } }, scopeId: 'amber', authorize: (req) => req.kind === 'forget-archive', now: () => executedAt, ...extra });
    await assert.rejects(makeExec({ leaseGuard: { assertTermActive: () => { asserts += 1; return true; }, beforeCommit: () => { commits += 1; return false; } } }).execute(plan, { operationId: 'op-r3-forget-deny' }), (e) => e.code === 'STALE_TERM');
    assert.equal(archiveCalls, 0, 'beforeCommit 拒绝时 archiveEphemeral 不得调用');
    assert.equal(asserts, 1); assert.equal(commits, 1);
    let vAsserts = 0; let vCommits = 0;
    await assert.rejects(makeExec({ verifyTerm: { assertTermActive: () => { vAsserts += 1; return true; }, beforeCommit: () => { vCommits += 1; return false; } } }).execute(plan, { operationId: 'op-r3-forget-verify-deny' }), (e) => e.code === 'STALE_TERM');
    assert.equal(archiveCalls, 0); assert.equal(vAsserts, 1); assert.equal(vCommits, 1);
  }
  // organize link：beforeCommit 自定义拒绝 → STALE_TERM 且 sparks 文件原封不动。
  {
    const fx = await makeOrganizeGuardFixture(t);
    let asserts = 0; let commits = 0;
    const guard = { assertTermActive: () => { asserts += 1; return true; }, beforeCommit: () => { commits += 1; return false; } };
    await assert.rejects(runGuardRound(fx.root, fx.plan, 'op-r3-link-commit-deny', { leaseGuard: guard }), (e) => e.code === 'STALE_TERM');
    assert.ok(asserts >= 1); assert.equal(commits, 1, 'link apply 必须走 commit 阶段调 beforeCommit');
    const afterLink = JSON.parse(await fx.snapshotSparks());
    assert.equal(afterLink.cards['card-a'].links.some((l) => l.target === 'card-b' && l.rel === 'related'), false, 'beforeCommit 拦截后 link 不得生效');
    assert.equal(afterLink.cards['card-a'].revision, 1, '卡片 revision 不得递增');
    assert.equal(afterLink.cards['card-b'].links.length, 0);
  }
  // organize archive-topic：beforeCommit 拒绝 → STALE_TERM，topic 文件与归档态不变。
  {
    const fx = await makeOrganizeGuardFixture(t);
    const beforeTopic = await fx.freshTopic('alt');
    let asserts = 0; let commits = 0;
    const guard = { assertTermActive: () => { asserts += 1; return true; }, beforeCommit: () => { commits += 1; return false; } };
    await assert.rejects(runGuardRound(fx.root, fx.archivePlan, 'op-r3-archive-commit-deny', { leaseGuard: guard }), (e) => e.code === 'STALE_TERM');
    assert.ok(asserts >= 1); assert.equal(commits, 1, 'archive-topic mutate 必须走 commit 阶段调 beforeCommit');
    assert.deepEqual(await fx.freshTopic('alt'), beforeTopic, 'topic 不得被归档/改写');
  }
});

test('R4: incremental 整批暂存统一过护栏后才写共享 store/落盘；失租零残留、零统计累加', async (t) => {
  async function makeSharedFixture() {
    const root = await makeTemp(t, 'shiori-bg-r4-');
    const stateRoot = path.join(root, 'state');
    const vectorPath = path.join(stateRoot, 'semantic', 'amber.json');
    const cards = [
      { id: 'card-1', state: 'active', revision: 1, title: '卡一', summary: '摘要一', content: '正文一' },
      { id: 'card-2', state: 'active', revision: 1, title: '卡二', summary: '摘要二', content: '正文二' },
    ];
    const shared = await openSemanticVectorStore({ stateRoot, scopeId: 'amber', model: 'stub/model', dims: 8 });
    const makeQueue = (extra = {}) => {
      const provider = makeStubProvider({ dims: 8 });
      const queue = createSemanticIncrementalQueue({
        scopeId: 'amber', provider,
        openVectorStore: async () => shared,
        readCard: async (id) => { const c = cards.find((x) => x.id === id); return c ? { ...c } : null; },
        listActive: async () => cards.map((c) => ({ ...c })),
        embedText: (card) => [card.title, card.summary, card.content].filter(Boolean).join('\n'),
        gate: createSemanticGate(), debounceMs: 20, ...extra,
      });
      return queue;
    };
    return { root, stateRoot, vectorPath, cards, shared, makeQueue };
  }
  // 两卡整批：preflight、card-1 upsert 通过，card-2 upsert 失租 → 共享内存 store 不得出现 card-1。
  {
    const fx = await makeSharedFixture();
    let allow = false;
    const guardCalls = [];
    const q = fx.makeQueue({ leaseGuard: (kind, info) => { guardCalls.push({ kind, op: info.op, id: info.id, stage: info.stage }); if (info.op === 'upsert' && info.id === 'card-2') return allow; return true; } });
    q.markDirty('card-1'); q.markDirty('card-2');
    await q.flushNow();
    assert.deepEqual(guardCalls.map((c) => c.op + (c.id ? ':' + c.id : '')), ['flush-cycle', 'upsert:card-1', 'upsert:card-2'], '先全部写前复核，再进入 commit 写盘');
    assert.equal(guardCalls.filter((c) => c.kind === 'commit').length, 0, 'op 复核失败不得继续到 commit');
    const st = q.stats();
    assert.equal(st.flushes, 0); assert.equal(st.embedded, 0); assert.equal(st.removed, 0); assert.equal(st.pending, 2);
    assert.equal(st.lastSkipReason, 'lease-lost'); assert.ok(st.lastError.length > 0);
    assert.deepEqual(Object.keys(fx.shared.snapshot().entries), [], '失租时 c1 绝不能残留共享内存 store');
    const extWrote = await fx.shared.saveIfDirty();
    assert.equal(extWrote, false, '共享 store 未被标记 dirty，外部刷盘不得写入 c1');
    assert.deepEqual(Object.keys(fx.shared.snapshot().entries), []);
    assert.equal(await readOrNull(fx.vectorPath), null, '磁盘不得出现半批索引');
    allow = true;
    await q.flushNow();
    const st2 = q.stats();
    assert.equal(st2.flushes, 1); assert.equal(st2.pending, 0); assert.equal(st2.embedded, 2); assert.equal(st2.removed, 0); assert.equal(st2.lastError, null);
    assert.ok(guardCalls.some((c) => c.kind === 'commit' && c.op === 'save' && c.stage === 'flush-final'));
    assert.deepEqual(Object.keys(fx.shared.snapshot().entries).sort(), ['card-1', 'card-2']);
    const disk = JSON.parse(await fsp.readFile(fx.vectorPath, 'utf8'));
    assert.deepEqual(Object.keys(disk.entries).sort(), ['card-1', 'card-2']);
    q.close();
  }
  // forget/remove 路径失租：残留 ghost 条目不得从共享 store 或磁盘删除。
  {
    const fx = await makeSharedFixture();
    fx.shared.upsert('ghost', 1, new Float32Array(8).fill(1));
    assert.equal(await fx.shared.saveIfDirty(), true);
    const diskBefore = await readOrNull(fx.vectorPath);
    assert.ok(diskBefore !== null);
    let allow = false; const guardCalls = [];
    const q = fx.makeQueue({ leaseGuard: (kind, info) => { guardCalls.push({ kind, op: info.op }); if (info.op === 'remove') return allow; return true; } });
    q.markDirty('ghost');
    await q.flushNow();
    assert.deepEqual(guardCalls.map((c) => c.op), ['flush-cycle', 'remove']);
    assert.equal(q.stats().flushes, 0); assert.equal(q.stats().removed, 0); assert.equal(q.stats().pending, 1); assert.equal(q.stats().lastSkipReason, 'lease-lost');
    assert.deepEqual(Object.keys(fx.shared.snapshot().entries), ['ghost'], '失租时 remove 不得先删共享 store');
    assert.equal(await readOrNull(fx.vectorPath), diskBefore, '磁盘索引文件不得变化');
    assert.equal(await fx.shared.saveIfDirty(), false, '未执行 remove 则 store dirty 仍应为 false');
    allow = true;
    await q.flushNow();
    assert.equal(q.stats().flushes, 1); assert.equal(q.stats().removed, 1); assert.equal(q.stats().pending, 0);
    assert.deepEqual(Object.keys(fx.shared.snapshot().entries), []);
    const diskAfter = JSON.parse(await fsp.readFile(fx.vectorPath, 'utf8'));
    assert.deepEqual(Object.keys(diskAfter.entries), []);
    q.close();
  }
  // 启动差集 retainOnly 阶段失租：不得剔除残留、不得写入新向量；恢复后统一落盘。
  {
    const fx = await makeSharedFixture();
    fx.shared.upsert('ghost', 1, new Float32Array(8).fill(1));
    assert.equal(await fx.shared.saveIfDirty(), true);
    const diskBefore = await readOrNull(fx.vectorPath);
    let allow = false; const guardCalls = [];
    const q = fx.makeQueue({ leaseGuard: (kind, info) => { guardCalls.push({ kind, op: info.op, stage: info.stage }); if (info.op === 'retainOnly') return allow; return true; } });
    await q.kickStartupSync();
    const st = q.stats();
    assert.equal(st.startupSyncs, 0); assert.equal(st.removed, 0); assert.equal(st.embedded, 0); assert.equal(st.pending, 2); assert.equal(st.lastSkipReason, 'lease-lost'); assert.ok(st.lastError.length > 0);
    assert.deepEqual(guardCalls.map((c) => c.op), ['startup-preflight', 'retainOnly'], 'retainOnly 复核失败不得继续后续 upsert/commit');
    assert.deepEqual(Object.keys(fx.shared.snapshot().entries), ['ghost'], '失租时残留不得被剔除，卡片也不得批量进入内存 store');
    assert.equal(await readOrNull(fx.vectorPath), diskBefore, '磁盘索引文件不得变化');
    allow = true;
    await q.kickStartupSync();
    const st2 = q.stats();
    assert.equal(st2.startupSyncs, 1); assert.equal(st2.removed, 1); assert.equal(st2.embedded, 2);
    assert.ok(guardCalls.some((c) => c.kind === 'commit' && c.op === 'save' && c.stage === 'startup-final'));
    assert.deepEqual(Object.keys(fx.shared.snapshot().entries).sort(), ['card-1', 'card-2']);
    const diskAfter = JSON.parse(await fsp.readFile(fx.vectorPath, 'utf8'));
    assert.deepEqual(Object.keys(diskAfter.entries).sort(), ['card-1', 'card-2']);
    q.close();
  }
});

test('i5b: auto 护栏错误不得被 executeOp catch 吞掉；undo ledger 独立拦截不标 undoneAt', async (t) => {
  // M20：第二条 op 写前失租 → 立即 STALE_TERM，不继续后续 op，不落 run 账本。
  {
    const fx = await makeAutoGuardFixture(t);
    let opChecks = 0; const calls = [];
    const engine = fx.makeEngine({ leaseGuard: (kind, info) => { calls.push(kind + ':' + info.phase); if (info.phase === 'auto-op-write') { opChecks += 1; return opChecks <= 1; } return true; } });
    await assert.rejects(engine.apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-m20-deny-second' }), (e) => e.code === 'STALE_TERM', '护栏错误必须原样冒出，不得被记为业务 failed 后继续');
    assert.equal(opChecks, 2, '恰在第二条候选写前被拦，后续候选不再检查/执行');
    assert.equal(fx.log.length, 1, '仅第一条 mutate 已执行，其余不继续');
    assert.equal(calls.some((c) => c.includes('auto-run-ledger') || c.includes('auto-run-anchor')), false);
    const read = await fx.stateStore.autoStore.read();
    assert.equal(read.state?.runs?.length ?? 0, 0, '半途失租不得落 run 账本');
  }
  // M23：undo 全部业务逆写通过，但 auto-undo-ledger 独立 commit 复核失租 → STALE_TERM，undoneAt 仍 null。
  {
    const fx = await makeAutoGuardFixture(t);
    const applied = await fx.makeEngine().apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-m23-apply' });
    assert.equal(applied.applied, 4);
    const logBeforeUndo = fx.log.length;
    const bytesBeforeUndo = await readOrNull(fx.autoPath);
    const calls = [];
    const engine = fx.makeEngine({ leaseGuard: (kind, info) => { calls.push({ kind, phase: info.phase }); return info.phase !== 'auto-undo-ledger'; } });
    await assert.rejects(engine.undo({ scopeId: 'amber', runId: applied.runId }), (e) => e.code === 'STALE_TERM');
    assert.ok(calls.some((c) => c.kind === 'write' && c.phase === 'auto-undo-op-write'), '撤销业务写前复核应已通过');
    assert.ok(calls.some((c) => c.kind === 'commit' && c.phase === 'auto-undo-ledger'), '必须到达独立 ledger commit 复核');
    assert.ok(fx.log.length > logBeforeUndo, '业务逆写已发生');
    const read = await fx.stateStore.autoStore.read();
    const run = read.state.runs.find((r) => r.runId === applied.runId);
    assert.ok(run, 'run 仍在账本');
    assert.equal(run.undoneAt, null, 'ledger 拦截后不得标 undoneAt');
    assert.equal(await readOrNull(fx.autoPath), bytesBeforeUndo, 'auto 账本文件字节不得变化');
  }
});

test('R5: 真实 createAutoReplaySource + ShioriService 中途失租后同 operationId 重算无 REVISION/OPERATION 冲突', async (t) => {
  const root = await makeTemp(t, 'shiori-bg-r5-real-');
  const stateRoot = path.join(root, 'state');
  await fsp.mkdir(stateRoot, { recursive: true });
  const oldUpdated = new Date(Date.parse(AUTO_NOW) - 90 * DAY).toISOString();
  const fileStore = await createFileStore({ root, activeScopeId: 'amber', config: CONFIG, policy: evaluateMutation, renderL1 });
  const keys = ['cool-a', 'cool-b', 'cool-c'];
  for (const key of keys) {
    await fileStore.commit({
      operationId: 'seed-r5-' + key,
      changes: [{
        kind: 'topic', key, expectedRevision: null,
        topic: { title: '冷-' + key, summary: '旧主题 ' + key, updated: oldUpdated, body: '旧正文 ' + key, retention: 'historical', pinned: false },
      }],
    });
  }
  const live = createAutoReplaySource({ dataRoot: root, stateRoot: null });
  const readSeed = await live.readTopics('amber');
  assert.equal(readSeed.skipped, 0);
  assert.deepEqual(readSeed.rows.map((r) => r.key).sort(), [...keys].sort(), '真实回放源应读到三篇历史冷主题');
  assert.ok(readSeed.rows.every((r) => r.retention === 'historical' && r.updated === oldUpdated), '真实磁盘解析出的 updated/retention 与落盘一致');
  const seedAt = new Date(Date.parse(AUTO_NOW) - 90 * DAY).toISOString();
  const replaySource = {
    readTopics: (scopeId) => live.readTopics(scopeId),
    readGroups: (scopeId) => live.readGroups(scopeId),
    readLedger: async () => ({ events: [{ at: seedAt, scopeId: 'amber', kind: 'search_hit', topicKey: '__seed__' }], skipped: 0, error: null }),
  };
  const stateStore = createStateStore({ stateRoot });
  const serviceA = await createShioriService({ root, activeScopeId: 'amber', config: CONFIG });
  const writesA = [];
  const engineA = createAutoEngine({
    nowIso: () => AUTO_NOW, mode: () => 'suggest', params: () => autoParams(), replaySource, serviceFor: async () => serviceA, store: stateStore.autoStore,
    leaseGuard: (kind, info) => {
      if (info.phase === 'auto-op-write') { writesA.push({ key: info.key, operationKind: info.operationKind }); return writesA.length <= 1; }
      return true;
    },
  });
  await assert.rejects(engineA.apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-r5-real-crash' }), (e) => e.code === 'STALE_TERM', '第一条真实 mutate 落盘后，第二条写前失租中止整轮');
  assert.equal(writesA.length, 2, '第一条 op 通过、第二条 op 被拦，后续不再尝试');
  const firstKey = writesA[0].key;
  const firstAfterA = await serviceA.readTopic(firstKey);
  assert.ok(typeof firstAfterA.archivedAt === 'string' && firstAfterA.archivedAt.length > 0, '第一条归档已真实写入磁盘');
  assert.equal(firstAfterA.archiveOrigin, AUTO_ARCHIVE_ORIGIN);
  const beforeB = await stateStore.autoStore.read();
  assert.equal(beforeB.state?.runs?.length ?? 0, 0, 'A 中止后无 run 账本（等价未 markCommitted 前崩溃）');
  // 全新实例/新 service 读盘重算：第一条已归档不再是候选，其余候选前移；同父 operationId 下不得撞 A 的子操作身份。
  const serviceB = await createShioriService({ root, activeScopeId: 'amber', config: CONFIG });
  const engineB = createAutoEngine({
    nowIso: () => AUTO_NOW, mode: () => 'suggest', params: () => autoParams(), replaySource, serviceFor: async () => serviceB, store: stateStore.autoStore,
  });
  const receiptB = await engineB.apply({ scopeId: 'amber', trigger: 'manual', operationId: 'op-r5-real-crash' });
  assert.equal(receiptB.replay, false);
  assert.equal(receiptB.failed, 0, '重算不得出现 OPERATION_CONFLICT/REVISION_CONFLICT 业务失败');
  assert.equal(receiptB.applied, keys.length, '重算计划：另两篇冷主题归档 + 刚被自动归档的第一条随即成为恢复候选；ops=' + JSON.stringify(receiptB.ops.map((op) => ({ key: op.key, kind: op.operationKind, status: op.status, id: op.operationId }))));
  assert.equal(receiptB.ops.some((op) => op.key === firstKey && op.operationKind === 'archive-topic'), false, '已归档的第一条不得再次以旧归档子身份重放');
  assert.ok(receiptB.ops.every((op) => op.status === 'applied' && typeof op.operationId === 'string'));
  assert.deepEqual(receiptB.ops.filter((op) => op.operationKind === 'archive-topic').map((op) => op.key).sort(), keys.filter((k) => k !== firstKey).sort(), '其余两篇冷主题均归档');
  const restoredOp = receiptB.ops.find((op) => op.key === firstKey);
  assert.ok(restoredOp, '第一条以恢复候选参与重算');
  assert.equal(restoredOp.operationKind, 'unarchive-topic', '第一条已被 A 归档，重算时不会碰撞成同索引的归档子操作');
  const restoredRec = await serviceB.readTopic(firstKey);
  assert.ok(restoredRec.archivedAt == null || restoredRec.archivedAt === '', '第一条按恢复候选回到未归档态');
  for (const key of keys.filter((k) => k !== firstKey)) {
    const rec = await serviceB.readTopic(key);
    assert.ok(typeof rec.archivedAt === 'string' && rec.archivedAt.length > 0, key + ' 应已归档');
    assert.equal(rec.archiveOrigin, AUTO_ARCHIVE_ORIGIN, key);
  }
  const stored = await stateStore.autoStore.getRun(receiptB.runId);
  assert.ok(stored !== null);
  assert.equal(stored.operationId, 'op-r5-real-crash');
  assert.equal(stored.ops.filter((op) => op.status === 'applied').length, keys.length);
  assert.equal(stored.ops.some((op) => op.status === 'failed'), false);
});

// === TESTS BELOW ===

// Shiori 0.7-02 (T08) · 轮次冻结、同轮 Spark 去重、撤权优先于冻结、跨会话隔离与缺轮次能力降级测试

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';

import { createShioriPluginController } from '../../src/plugin/controller.mjs';
import { createTurnSnapshotStore } from '../../src/host/turn-snapshot.mjs';

const DSH_HOME = await mkdtemp(path.join(tmpdir(), 'shiori-t08-dsh-home-'));
process.env.DSH_HOME = DSH_HOME;
const tempDirs = [];
const cleanups = [];

after(async () => {
  for (const run of cleanups.reverse()) await run().catch(() => {});
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  await rm(DSH_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
});

async function makeTempDir(prefix = 'shiori-t08-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTurnHost() {
  const rootCtx = new Context();
  rootCtx.logger = { info() {}, warn() {}, error() {}, debug() {} };
  // 双版本夹具：0.3 直接读布尔/数组，0.4 读 .get()。带 get 的数组同时满足两代 SystemPrompt。
  const toolOrder = ["<unlisted-tools>"];
  Object.defineProperty(toolOrder, "get", { value: () => undefined });
  const systemPrompt = new SystemPrompt(rootCtx, {
    personaPrefix: { get: () => '' },
    personaSuffix: { get: () => '' },
    includeHarnessIdentity: { get: () => true },
    includeRuntimeContext: { get: () => true },
    toolOrder,
  });
  const registry = new NativeToolRegistry(rootCtx, {});
  const listeners = new Map();
  let msgSeq = 0;
  const workingDirectory = { get: () => null };

  const ctx = {
    systemPrompt,
    workingDirectory,
    tools: {
      register(def) {
        const d = typeof def === 'function' ? def() : def;
        return registry.register(d);
      },
    },
    on(eventName, fn) {
      if (!listeners.has(eventName)) listeners.set(eventName, []);
      listeners.get(eventName).push(fn);
      return () => {};
    },
    get(name) {
      if (name === 'systemPrompt') return systemPrompt;
      if (name === 'workingDirectory') return workingDirectory;
      return undefined;
    },
  };

  return {
    ctx,
    getTool(name) {
      return registry.get(name);
    },
    async emitEvent(session, event) {
      for (const fn of listeners.get('session/event') ?? []) await fn(session, event);
    },
    async runAssemble(agent, contextExtra = {}) {
      const fns = listeners.get('system-prompt/assemble') ?? [];
      const assembled = await systemPrompt.assemble({ agent });
      const assembly = {
        sections: (assembled?.sections ?? []).map((s) => ({ name: s.name, text: s.text })),
      };
      const context = { agent, ...contextExtra };
      let i = 0;
      const next = async () => (i >= fns.length ? assembly : fns[i++](assembly, context, next));
      return next();
    },
    async runPreStep(agent, messages, extra = {}) {
      const fns = listeners.get('agent/pre-step') ?? [];
      const payload = { agent, messages, ...extra };
      let i = 0;
      const next = async () => (i >= fns.length ? { kind: 'enter', messages: [] } : fns[i++](payload, next));
      return next();
    },
    loadDshLlm: async () => ({
      createUserMessage({ content, source }) {
        msgSeq += 1;
        return { id: `dsh-spark-msg-${msgSeq}`, role: 'user', content, source };
      },
    }),
  };
}

function createMutablePolicy({ scopeBySession = {} } = {}) {
  const revoked = new Set();
  const epochs = new Map();
  const scopeMap = new Map(Object.entries(scopeBySession));

  const epochOf = (sid) => epochs.get(sid) ?? 1;

  return {
    seenTurnIds: [],
    revoke(sid) {
      revoked.add(sid);
      epochs.set(sid, epochOf(sid) + 1);
    },
    grant(sid, scopeId) {
      revoked.delete(sid);
      scopeMap.set(sid, scopeId);
      epochs.set(sid, epochOf(sid) + 1);
    },
    async preview(ctx) {
      return { allowed: true, reason: 'ok', binding: { scopeId: scopeMap.get(ctx.sessionId) ?? 'alpha', personaId: scopeMap.get(ctx.sessionId) ?? 'alpha', epoch: epochOf(ctx.sessionId) } };
    },
    async bind(ctx) {
      return this.preview(ctx);
    },
    async authorize(ctx, request) {
      this.seenTurnIds.push({ sessionId: ctx.sessionId, event: ctx.event, turnId: ctx.turnId, action: request.action });
      if (!ctx.sessionId || ctx.role !== 'main') {
        return { allowed: false, reason: 'denied', binding: null };
      }
      if (revoked.has(ctx.sessionId)) {
        return { allowed: false, reason: 'revoked', binding: null };
      }
      const ep = epochOf(ctx.sessionId);
      if (request?.expectedEpoch != null && request.expectedEpoch !== ep) {
        return { allowed: false, reason: 'stale-epoch', binding: null };
      }
      const scopeId = scopeMap.get(ctx.sessionId) ?? 'alpha';
      return { allowed: true, reason: 'ok', binding: { scopeId, personaId: scopeId, epoch: ep } };
    },
    async switchPersona(ctx, personaId) {
      const next = epochOf(ctx.sessionId) + 1;
      epochs.set(ctx.sessionId, next);
      const scopeId = personaId ?? 'global';
      scopeMap.set(ctx.sessionId, scopeId);
      return { allowed: true, reason: 'switched', binding: { scopeId, personaId, epoch: next } };
    },
  };
}

function userMsg(id, text) {
  return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

test('T08：同轮冻结 L0/L1、同轮工具往返不重复投递 Spark、下轮读取更新、撤权优先于冻结', async () => {
  const base = await makeTempDir('shiori-t08-main-');
  const dataRoot = path.join(base, 'data');
  const stateRoot = path.join(base, 'state');
  await mkdir(path.join(dataRoot, 'persona'), { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(dataRoot, 'persona', 'alpha.md'), '# Alpha V1\n\n最初的人设正文 V1。\n', 'utf8');
  await writeFile(path.join(dataRoot, '.shiori-library.json'), `${JSON.stringify({
    schema: 'shiori-library', productVersion: '0.7', formatVersion: 2,
    state: 'ready', origin: 'fresh', createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');

  const host = createTurnHost();
  const policy = createMutablePolicy({ scopeBySession: { 's-freeze': 'alpha' } });
  const ctrl = await createShioriPluginController(
    host.ctx,
    { mode: 'active', allowActive: true, toolMode: 'full', dataRoot, stateRoot, defaultPersona: 'alpha', l2: { enabled: true } },
    { bindingPolicy: policy, storeId: 'store-turn', loadDshLlm: host.loadDshLlm },
  );
  await ctrl.start();
  cleanups.push(() => ctrl.stop());

  const session = { id: 's-freeze', storeId: 'store-turn', header: { origin: 'main' } };
  const agent = { session };

  // 先写入 core V1 与一张激活 Spark 卡
  const initCore = await host.getTool('core_write').execute(
    { content: '# Core V1\n- 第一轮核心 V1\n', expectedRevision: null, operationId: 'op-t08-core1' },
    { agent },
  );
  assert.ok(initCore.revision);
  const sparkSaved = await host.getTool('spark_save').execute(
    { title: '咖啡偏好', content: '每天早晨喝黑咖啡不加糖。', triggers: ['咖啡', '早餐'], vitality: 'evergreen', operationId: 'op-t08-spk1' },
    { agent },
  );
  assert.ok(sparkSaved.id);

  const sectionText = (asm, name) => asm.sections.find((s) => s.name === name)?.text ?? '';

  // 开启可信第 1 轮（turn/start）
  await host.emitEvent(session, { type: 'turn/start', turn: 1 });
  const asm1a = await host.runAssemble(agent, { turn: 1, step: 1 });
  assert.match(sectionText(asm1a, 'shiori:persona'), /Alpha V1/);
  assert.match(sectionText(asm1a, 'shiori:core'), /第一轮核心 V1/);

  // 第 1 轮 step 1 投递 Spark
  const pre1a = await host.runPreStep(agent, [userMsg('u-turn1-a', '今天早餐喝什么咖啡好？')], { turn: 1, step: 1 });
  assert.equal(pre1a.messages.length, 1);
  assert.match(pre1a.messages[0].content[0].text, /咖啡偏好/);

  // 在第 1 轮内部修改 persona 与 core，验证同轮工具往返仍维持第 1 轮冻结视图
  const soul1 = await host.getTool('soul_read').execute({}, { agent });
  await host.getTool('soul_update').execute(
    { content: '# Alpha V2\n\n第1轮工具写入后的 V2。\n', expectedRevision: soul1.revision, operationId: 'op-t08-soul2' },
    { agent },
  );
  const core1 = await host.getTool('memory_read').execute({}, { agent });
  await host.getTool('core_write').execute(
    { content: '# Core V2\n- 第二版核心 V2\n', expectedRevision: core1.revision, operationId: 'op-t08-core2' },
    { agent },
  );

  // 第 1 轮 step 2（同轮工具往返）
  const asm1b = await host.runAssemble(agent, { turn: 1, step: 2 });
  assert.match(sectionText(asm1b, 'shiori:persona'), /Alpha V1/, '同轮冻结期间 L0 不得泄露轮内更新');
  assert.doesNotMatch(sectionText(asm1b, 'shiori:persona'), /Alpha V2/);
  assert.match(sectionText(asm1b, 'shiori:core'), /第一轮核心 V1/);

  // 同轮 step 2 再触发（哪怕上游带入重复/新消息形状触发同一 Spark）：Spark 不得在同轮重复投递
  const pre1b = await host.runPreStep(agent, [userMsg('u-turn1-repeat', '早餐咖啡再问一次')], { turn: 1, step: 2 });
  assert.equal(pre1b.messages.length, 0, '同轮工具往返不得重复投递同一 Spark');

  const diagMid = ctrl.diagnostics();
  assert.ok(diagMid.turnSnapshot.hits >= 1);
  assert.ok(diagMid.turnSnapshot.sparkDedupSkips >= 1);
  assert.equal(diagMid.capabilities.turnFreeze.available, true);

  // 撤权优先于冻结：在第 1 轮尚未 turn/end 时撤权，立即阻断注入（清空当轮冻结）
  policy.revoke('s-freeze');
  const asmRevokedSameTurn = await host.runAssemble(agent, { turn: 1, step: 3 });
  assert.equal(sectionText(asmRevokedSameTurn, 'shiori:persona'), '', '撤权后同步与异步 L0 不得继续命中同轮冻结缓存');
  assert.equal(sectionText(asmRevokedSameTurn, 'shiori:core'), '', '撤权后同步与异步 L1 不得继续命中同轮冻结缓存');
  const preRevokedSameTurn = await host.runPreStep(agent, [userMsg('u-turn1-revoked', '早餐咖啡')], { turn: 1, step: 3 });
  assert.equal(preRevokedSameTurn.messages.length, 0);

  // 结束第 1 轮，恢复授权并开始第 2 轮（turn/start turn=2）→ 下一用户轮次读取 V2 更新
  await host.emitEvent(session, { type: 'turn/end', turn: 1 });
  policy.grant('s-freeze', 'alpha');
  await host.emitEvent(session, { type: 'turn/start', turn: 2 });
  const asm2 = await host.runAssemble(agent, { turn: 2, step: 1 });
  assert.match(sectionText(asm2, 'shiori:persona'), /Alpha V2/);
  assert.match(sectionText(asm2, 'shiori:core'), /第二版核心 V2/);
});

test('T08：两个会话严格隔离 & 缺可信轮次证据时记录受限能力、绝不按时间/步号猜测', async () => {
  const base = await makeTempDir('shiori-t08-iso-');
  const dataRoot = path.join(base, 'data');
  const stateRoot = path.join(base, 'state');
  await mkdir(path.join(dataRoot, 'persona'), { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(dataRoot, 'persona', 'alpha.md'), '# Alpha Base\n\nAlpha 内容。\n', 'utf8');
  await writeFile(path.join(dataRoot, 'persona', 'beta.md'), '# Beta Base\n\nBeta 内容。\n', 'utf8');
  await writeFile(path.join(dataRoot, '.shiori-library.json'), `${JSON.stringify({
    schema: 'shiori-library', productVersion: '0.7', formatVersion: 2,
    state: 'ready', origin: 'fresh', createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');

  let clock = 1000;
  const host = createTurnHost();
  const policy = createMutablePolicy({ scopeBySession: { 's-A': 'alpha', 's-B': 'beta' } });
  const ctrl = await createShioriPluginController(
    host.ctx,
    { mode: 'active', allowActive: true, toolMode: 'full', dataRoot, stateRoot, defaultPersona: 'alpha', l2: { enabled: true } },
    { bindingPolicy: policy, storeId: 'store-iso', now: () => new Date(Date.parse('2026-12-21T00:00:00.000Z') + clock), loadDshLlm: host.loadDshLlm },
  );
  await ctrl.start();
  cleanups.push(() => ctrl.stop());

  const sessA = { id: 's-A', storeId: 'store-iso', header: { origin: 'main' } };
  const sessB = { id: 's-B', storeId: 'store-iso', header: { origin: 'main' } };

  // 先各自种一张 Spark（互不串台）
  await host.getTool('spark_save').execute(
    { title: 'A卡', content: 'A会话的机密茶单', triggers: ['茶单'], vitality: 'evergreen', operationId: 'op-iso-a' },
    { agent: { session: sessA } },
  );
  await host.getTool('spark_save').execute(
    { title: 'B卡', content: 'B会话的茶单', triggers: ['茶单'], vitality: 'evergreen', operationId: 'op-iso-b' },
    { agent: { session: sessB } },
  );

  const sectionText = (asm, name) => asm.sections.find((s) => s.name === name)?.text ?? '';

  // 会话 A 在 turn 1 冻结并撤权；会话 B 保持自己的 turn 1 完整独立
  await host.emitEvent(sessA, { type: 'turn/start', turnId: 'turn-A-1' });
  await host.emitEvent(sessB, { type: 'turn/start', turnId: 'turn-B-1' });

  const asmA1 = await host.runAssemble({ session: sessA }, { turnId: 'turn-A-1' });
  const asmB1 = await host.runAssemble({ session: sessB }, { turnId: 'turn-B-1' });
  assert.match(sectionText(asmA1, 'shiori:persona'), /Alpha Base/);
  assert.match(sectionText(asmB1, 'shiori:persona'), /Beta Base/);

  const preA1 = await host.runPreStep({ session: sessA }, [userMsg('m-a1', '看看茶单')], { turnId: 'turn-A-1' });
  assert.equal(preA1.messages.length, 1);
  // A 已投递后，同一茶单在 B 的首次 Turn 1 中必须正常投递，不被 A 的去重状态影响
  const preB1 = await host.runPreStep({ session: sessB }, [userMsg('m-b1', '看看茶单')], { turnId: 'turn-B-1' });
  assert.equal(preB1.messages.length, 1);
  assert.match(preB1.messages[0].content[0].text, /B卡/);

  // 撤销 A 不得影响 B 的冻结与可用性
  policy.revoke('s-A');
  const asmAAfterRevoke = await host.runAssemble({ session: sessA }, { turnId: 'turn-A-1' });
  const asmBAfterRevokeA = await host.runAssemble({ session: sessB }, { turnId: 'turn-B-1' });
  assert.equal(sectionText(asmAAfterRevoke, 'shiori:persona'), '');
  assert.match(sectionText(asmBAfterRevokeA, 'shiori:persona'), /Beta Base/);

  // 缺可信轮次证据：只推进时间与 step（不发 turn/start/turnId/turn），
  // 必须记 turnId=null、记录受限能力，且不跨步错误冻结
  const sessNoTurn = { id: 's-no-turn', storeId: 'store-iso', header: { origin: 'main' } };
  policy.grant('s-no-turn', 'alpha');
  clock += 5;
  const asmNoTurn1 = await host.runAssemble({ session: sessNoTurn }, { step: 1 });
  assert.match(sectionText(asmNoTurn1, 'shiori:persona'), /Alpha Base/);

  // 修改盘上 alpha.md；同会话仍无 turn 证据时，由于未冻结，下一次装配读到最新内容且不猜轮次
  await writeFile(path.join(dataRoot, 'persona', 'alpha.md'), '# Alpha Updated\n\n未冻结即时更新。\n', 'utf8');
  clock += 5;
  const asmNoTurn2 = await host.runAssemble({ session: sessNoTurn }, { step: 2 });
  assert.match(sectionText(asmNoTurn2, 'shiori:persona'), /Alpha Updated/);

  const noTurnCalls = policy.seenTurnIds.filter((e) => e.sessionId === 's-no-turn');
  assert.ok(noTurnCalls.length >= 2);
  assert.equal(noTurnCalls.every((e) => e.turnId === null), true, '缺轮次证据时 turnId 必须为 null');

  const diag = ctrl.diagnostics();
  assert.ok(diag.turnSnapshot.missingTurnEvidenceCount >= 2);
  assert.equal(diag.capabilities.turnFreeze.available, false);
  assert.equal(diag.capabilities.turnFreeze.reason, 'missing-trusted-turn-evidence');
});

test('T08（T5 并发防回填）：getOrFreezePromptView 异步 compute 期间 invalidateSession 后不写入陈旧缓存', async () => {
  const store = createTurnSnapshotStore();
  store.onSessionEvent({ type: 'turn/start', sessionId: 's-race', storeId: 'st-1', turn: 1 });
  const turnEvidence = store.resolveTurnEvidence({ sessionId: 's-race', storeId: 'st-1', context: { turn: 1 } });
  let computeCount = 0;

  const first = await store.getOrFreezePromptView({
    sessionId: 's-race',
    storeId: 'st-1',
    turnEvidence,
    scopeId: 'alpha',
    authEpoch: 1,
    compute: async () => {
      computeCount += 1;
      await Promise.resolve();
      // 模拟异步计算过程中发生撤权/切换导致 invalidateSession
      store.invalidateSession({ sessionId: 's-race', storeId: 'st-1' });
      return { text: 'STALE-V1' };
    },
  });
  assert.equal(first.invalidated, true);
  assert.equal(first.frozen, false);
  assert.equal(computeCount, 1);

  // 同轮同 scope/epoch 的后续调用绝不能命中被 invalidate 的陈旧结果，必须重算并拿到新值
  const second = await store.getOrFreezePromptView({
    sessionId: 's-race',
    storeId: 'st-1',
    turnEvidence,
    scopeId: 'alpha',
    authEpoch: 1,
    compute: async () => {
      computeCount += 1;
      return { text: 'FRESH-V2' };
    },
  });
  assert.equal(second.hit, false);
  assert.equal(second.invalidated, false);
  assert.equal(second.view.text, 'FRESH-V2');
  assert.equal(computeCount, 2);

  // 有效冻结后再次调用才能命中
  const third = await store.getOrFreezePromptView({
    sessionId: 's-race',
    storeId: 'st-1',
    turnEvidence,
    scopeId: 'alpha',
    authEpoch: 1,
    compute: async () => {
      computeCount += 1;
      return { text: 'SHOULD-NOT-RUN' };
    },
  });
  assert.equal(third.hit, true);
  assert.equal(third.view.text, 'FRESH-V2');
  assert.equal(computeCount, 2);
});

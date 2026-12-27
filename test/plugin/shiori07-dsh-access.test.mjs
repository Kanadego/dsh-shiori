// Shiori 0.7-02 (T05/T06) · DSH 子代理边界、身份伪造拦截、可替换绑定策略与撤权复核测试

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';

import {
  computeLibraryId,
  resolveDshWorkspace,
  inspectDshIdentity,
  buildDshPolicyContext,
  isTopicExplicitlyPublic,
  authorizeDshAccess,
  filterTopicsForSubject,
  classifyToolAccess,
} from '../../src/host/dsh-access.mjs';
import { createTurnSnapshotStore } from '../../src/host/turn-snapshot.mjs';
import {
  dshReadSubject,
  readDshContext,
  previewDshSession,
  bindDshSession,
  switchDshPersona,
} from '../../src/host/dsh-adapter.mjs';
import { comparableRoot } from '../../src/storage/path-canon.mjs';
import { createShioriPluginController } from '../../src/plugin/controller.mjs';
import { rejectIdentityFields } from '../../src/plugin/scope.mjs';
import { createFixture, destroyFixture, TOPIC_KEYS } from './shiori07-fixture.mjs';

const DSH_HOME = await mkdtemp(path.join(tmpdir(), 'shiori-t05-dsh-home-'));
process.env.DSH_HOME = DSH_HOME;
const tempDirs = [];
const cleanups = [];

after(async () => {
  for (const run of cleanups.reverse()) await run().catch(() => {});
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  await rm(DSH_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
});

async function makeTempDir(prefix = 'shiori-t05-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * 构造真实 DSH 宿主适配（挂载真实 NativeToolRegistry 与 SystemPrompt 实例）
 */
function createRealDshTestHost({ worktreeMap = new Map() } = {}) {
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
  const nativeRegistry = new NativeToolRegistry(rootCtx, {});
  const listeners = new Map();
  const workingDirectory = {
    get(session) {
      return session?.id ? (worktreeMap.get(session.id) ?? null) : null;
    },
  };

  const ctx = {
    systemPrompt,
    workingDirectory,
    tools: {
      register(def) {
        const d = typeof def === 'function' ? def() : def;
        return nativeRegistry.register(d);
      },
    },
    on(eventName, fn) {
      if (!listeners.has(eventName)) listeners.set(eventName, []);
      listeners.get(eventName).push(fn);
      return () => {};
    },
    get(name) {
      if (name === 'workingDirectory') return ctx.workingDirectory;
      if (name === 'systemPrompt') return systemPrompt;
      return undefined;
    },
  };

  return {
    ctx,
    systemPrompt,
    nativeRegistry,
    getTool(name) {
      return nativeRegistry.get(name);
    },
    listTools() {
      return nativeRegistry.getAll();
    },
    async runAssemble(agent, contextExtra = {}) {
      const fns = listeners.get('system-prompt/assemble') ?? [];
      const assembled = await systemPrompt.assemble({ agent });
      const assembly = {
        sections: (assembled?.sections ?? []).map((s) => ({ name: s.name, text: s.text })),
      };
      const context = { agent, ...contextExtra };
      let idx = 0;
      const dispatch = async () => {
        if (idx >= fns.length) return assembly;
        const fn = fns[idx++];
        return fn(assembly, context, dispatch);
      };
      return dispatch();
    },
    async runPreStep(agent, messages, extra = {}) {
      const fns = listeners.get('agent/pre-step') ?? [];
      const payload = { agent, messages, ...extra };
      let idx = 0;
      const dispatch = async () => {
        if (idx >= fns.length) return { kind: 'enter', messages: [] };
        const fn = fns[idx++];
        return fn(payload, dispatch);
      };
      return dispatch();
    },
    async emitSessionEvent(session, event) {
      for (const fn of listeners.get('session/event') ?? []) {
        await fn(session, event);
      }
    },
  };
}

/**
 * 独立可替换策略测试替身（实现 preview / bind / authorize / switchPersona + 即时撤权与 epoch 校验）
 */
function createTestBindingPolicy({ initialBindings = {}, defaultScope = 'jia', onAuthorizeHook = null } = {}) {
  const bindings = new Map();
  const revoked = new Set();
  const calls = [];
  for (const [sid, b] of Object.entries(initialBindings)) {
    bindings.set(sid, { scopeId: b.scopeId, personaId: b.personaId ?? b.scopeId, epoch: b.epoch ?? 1 });
  }

  return {
    calls,
    revoke(sessionId) {
      revoked.add(sessionId);
      const cur = bindings.get(sessionId);
      if (cur) bindings.set(sessionId, { ...cur, epoch: cur.epoch + 1 });
    },
    grant(sessionId, scopeId, personaId = scopeId) {
      revoked.delete(sessionId);
      const prevEpoch = bindings.get(sessionId)?.epoch ?? 0;
      bindings.set(sessionId, { scopeId, personaId, epoch: prevEpoch + 1 });
      return bindings.get(sessionId);
    },
    currentEpoch(sessionId) {
      return bindings.get(sessionId)?.epoch ?? null;
    },
    async preview(ctx) {
      calls.push({ op: 'preview', ctx });
      if (!ctx.sessionId || ctx.role === 'unknown') {
        return { allowed: false, reason: 'unknown-identity', binding: null };
      }
      if (ctx.role === 'subagent') {
        return { allowed: true, reason: 'subagent-public-only', binding: null };
      }
      const existing = bindings.get(ctx.sessionId);
      if (existing && !revoked.has(ctx.sessionId)) {
        return { allowed: true, reason: 'bound', binding: { ...existing } };
      }
      if (ctx.workspace?.kind === 'unknown') {
        return { allowed: false, reason: 'workspace-unknown', binding: null };
      }
      return {
        allowed: true,
        reason: 'preview-default',
        binding: { scopeId: defaultScope, personaId: defaultScope === 'global' ? null : defaultScope, epoch: 0 },
      };
    },
    async bind(ctx) {
      calls.push({ op: 'bind', ctx });
      if (!ctx.sessionId || ctx.role !== 'main') {
        return { allowed: false, reason: 'bind-main-only', binding: null };
      }
      if (!ctx.storeId || !ctx.libraryId) {
        return { allowed: false, reason: 'missing-store-or-library', binding: null };
      }
      if (ctx.workspace?.kind === 'unknown') {
        return { allowed: false, reason: 'workspace-unknown', binding: null };
      }
      revoked.delete(ctx.sessionId);
      const nextEpoch = (bindings.get(ctx.sessionId)?.epoch ?? 0) + 1;
      const b = { scopeId: defaultScope, personaId: defaultScope === 'global' ? null : defaultScope, epoch: nextEpoch };
      bindings.set(ctx.sessionId, b);
      return { allowed: true, reason: 'bound', binding: { ...b } };
    },
    async authorize(ctx, request) {
      calls.push({ op: 'authorize', ctx, request });
      if (typeof onAuthorizeHook === 'function') {
        await onAuthorizeHook({ ctx, request, policy: this });
      }
      // 严格公共契约断言（T6）：禁止 list、precheck、_soul 或未知扩展字段
      const strictActions = new Set(['read', 'search', 'inject', 'write', 'resolve', 'manage']);
      const strictKinds = new Set(['persona', 'core', 'topic', 'spark', 'candidate', 'group']);
      if (!strictActions.has(request?.action)) {
        throw new Error(`policy contract violation: unexpected action "${String(request?.action)}"`);
      }
      const res = request?.resource;
      if (!res || typeof res !== 'object' || !strictKinds.has(res.kind)) {
        throw new Error(`policy contract violation: invalid resource "${JSON.stringify(res)}"`);
      }
      for (const k of Object.keys(res)) {
        if (k !== 'kind' && k !== 'key' && k !== 'visibility') {
          throw new Error(`policy contract violation: forbidden extra resource key "${k}"`);
        }
      }
      if (res.kind === 'persona' && res.key === '_soul') {
        throw new Error('policy contract violation: internal sentinel "_soul" must not be used as persona key');
      }

      if (!ctx.sessionId || ctx.role === 'unknown') {
        return { allowed: false, reason: 'unknown-identity', binding: null };
      }
      // R3（对齐 01 公共策略）：manage 仅保留给受信授权管理，普通策略请求永远拒绝 manage
      if (request.action === 'manage') {
        return { allowed: false, reason: 'manage-reserved-for-trusted-admin', binding: null };
      }
      const isPublicTopic = res.kind === 'topic'
        && (request.action === 'search' || request.action === 'read')
        && res.visibility === 'public';

      if (ctx.role === 'subagent') {
        if (isPublicTopic) {
          return { allowed: true, reason: 'subagent-public-topic', binding: null };
        }
        return { allowed: false, reason: 'subagent-forbidden', binding: null };
      }

      if (revoked.has(ctx.sessionId)) {
        // 撤权后私有请求一律阻断；仅显式 visibility==="public" 的 Topic 读允许且不返回私人绑定
        if (res.kind === 'topic' && request.action === 'read' && res.visibility === 'public') {
          return { allowed: true, reason: 'revoked-public-only', binding: null };
        }
        return { allowed: false, reason: 'session-revoked', binding: null };
      }

      if (!ctx.storeId || !ctx.libraryId) {
        if (res.kind === 'topic' && request.action === 'read' && res.visibility === 'public') {
          return { allowed: true, reason: 'public-without-private-identity', binding: null };
        }
        return { allowed: false, reason: 'missing-store-or-library', binding: null };
      }

      if (ctx.workspace?.kind === 'unknown') {
        if (res.kind === 'topic' && request.action === 'read' && res.visibility === 'public') {
          return { allowed: true, reason: 'unknown-workspace-public-only', binding: null };
        }
        return { allowed: false, reason: 'workspace-unknown', binding: null };
      }

      let cur = bindings.get(ctx.sessionId);
      if (!cur) {
        cur = { scopeId: defaultScope, personaId: defaultScope === 'global' ? null : defaultScope, epoch: 1 };
        bindings.set(ctx.sessionId, cur);
      }

      // 严格校验 persona 跨卡越权：非 null 的 persona key 必须等于当前绑定 personaId
      if (res.kind === 'persona' && res.key !== null && res.key !== cur.personaId) {
        return { allowed: false, reason: `cross-persona-denied:${res.key}!=${cur.personaId}`, binding: null };
      }

      if (request?.expectedEpoch !== undefined && request?.expectedEpoch !== null && request.expectedEpoch !== cur.epoch) {
        return { allowed: false, reason: `stale-epoch:${request.expectedEpoch}!=${cur.epoch}`, binding: null };
      }

      return { allowed: true, reason: 'ok', binding: { ...cur } };
    },
    async switchPersona(ctx, personaId) {
      calls.push({ op: 'switchPersona', ctx, personaId });
      if (!ctx.sessionId || ctx.role !== 'main') {
        return { allowed: false, reason: 'switch-main-only', binding: null };
      }
      if (revoked.has(ctx.sessionId) || !ctx.storeId || !ctx.libraryId) {
        return { allowed: false, reason: 'revoked-or-missing-identity', binding: null };
      }
      const nextEpoch = (bindings.get(ctx.sessionId)?.epoch ?? 0) + 1;
      const scopeId = personaId === null ? 'global' : personaId;
      const next = { scopeId, personaId, epoch: nextEpoch };
      bindings.set(ctx.sessionId, next);
      return { allowed: true, reason: 'switched', binding: { ...next } };
    },
  };
}

test('DSH 上下文原语：libraryId / storeId / workspace / 单信号子代理与伪造身份拒绝', async () => {
  const dir = await makeTempDir('shiori-libid-');
  const libId = await computeLibraryId(dir);
  const expected = createHash('sha256').update(comparableRoot(await realpath(dir)), 'utf8').digest('hex');
  assert.equal(libId, expected);
  assert.match(libId, /^[0-9a-f]{64}$/);
  assert.equal(await computeLibraryId(null), null);
  assert.equal(await computeLibraryId(path.join(dir, 'does-not-exist')), null);

  // workspace 解析四态（仅明确 null/undefined 归 none；无服务/抛错/空串/非法多根均归 unknown）
  assert.deepEqual(resolveDshWorkspace({ session: null }), { kind: 'unknown' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' } }), { kind: 'unknown' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => null }), { kind: 'none' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => undefined }), { kind: 'none' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => '' }), { kind: 'unknown' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => [] }), { kind: 'unknown' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => ['D:\\a', ''] }), { kind: 'unknown' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => 'D:\\proj\\a' }), { kind: 'single', path: 'D:\\proj\\a' });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => ['D:\\a', 'D:\\b'] }), { kind: 'multi', paths: ['D:\\a', 'D:\\b'] });
  assert.deepEqual(resolveDshWorkspace({ session: { id: 's1' }, projectWorkspace: () => { throw new Error('boom'); } }), { kind: 'unknown' });

  // 单个子代理信号识别（不靠 rootSessionId 借权）
  const idOriginOnly = inspectDshIdentity({ agent: { session: { id: 'sub-1', header: { origin: 'subagent', rootSessionId: 'main-1' } } } });
  assert.equal(idOriginOnly.role, 'subagent');
  assert.equal(idOriginOnly.subagent, true);
  assert.equal(idOriginOnly.rootSessionId, 'main-1');
  assert.equal(idOriginOnly.forged, false);

  const idDepthOnly = inspectDshIdentity({ agent: { session: { id: 'sub-2', header: { delegationDepth: 2 } } } });
  assert.equal(idDepthOnly.role, 'subagent');
  assert.equal(idDepthOnly.subagent, true);

  // 伪造 / 畸形信号 → role=unknown + forged=true
  const forgedRoot = inspectDshIdentity({ agent: { session: { id: 'attacker', header: { origin: 'main', rootSessionId: 'victim-main' } } } });
  assert.equal(forgedRoot.forged, true);
  assert.equal(forgedRoot.role, 'unknown');

  const forgedTopRoot = inspectDshIdentity({ trustedContext: { session: { id: 's-1' }, source: 'panel-rpc', rootSessionId: 'victim-main' } });
  assert.equal(forgedTopRoot.forged, true);
  assert.equal(forgedTopRoot.role, 'unknown');

  const forgedPrincipal = inspectDshIdentity({ trustedContext: { session: { id: 's-1' }, source: 'panel-rpc', principal: { kind: 'owner', verified: false } } });
  assert.equal(forgedPrincipal.forged, true);

  const badDepth = inspectDshIdentity({ agent: { session: { id: 's-bad', header: { delegationDepth: 1.5 } } } });
  assert.equal(badDepth.forged, true);
  assert.equal(badDepth.role, 'unknown');

  // rejectIdentityFields 拒绝模型/RPC 伪造字段
  for (const field of ['rootSessionId', 'sessionId', 'role', 'principal', 'libraryId', 'storeId', 'turnId', 'visibility']) {
    assert.throws(() => rejectIdentityFields({ [field]: 'spoof' }, 'test'), (e) => e.code === 'INVALID_INPUT');
  }

  // 不确定身份与缺 storeId 在策略模式下拒绝私有请求
  const policy = createTestBindingPolicy({ initialBindings: { 'main-1': { scopeId: 'jia', personaId: 'jia', epoch: 1 } } });
  const unknownCtx = buildDshPolicyContext({ libraryId: libId, identity: forgedRoot, event: 'tool' });
  const deniedForged = await authorizeDshAccess({ bindingPolicy: policy, policyCtx: unknownCtx, identity: forgedRoot, request: { action: 'read', resource: { kind: 'persona', key: '_soul' } } });
  assert.equal(deniedForged.allowed, false);

  const mainNoStoreIdentity = inspectDshIdentity({ agent: { session: { id: 'main-1', header: { origin: 'main' } } } });
  const noStoreCtx = buildDshPolicyContext({ libraryId: libId, storeId: null, identity: mainNoStoreIdentity, event: 'tool' });
  const deniedMissingStore = await authorizeDshAccess({ bindingPolicy: policy, policyCtx: noStoreCtx, identity: mainNoStoreIdentity, request: { action: 'read', resource: { kind: 'persona', key: '_soul' } } });
  assert.equal(deniedMissingStore.allowed, false);
  assert.equal(deniedMissingStore.reason, 'missing-policy-identity');

  // subagent 即使带了 rootSessionId="main-1" 也不能读取私有资源，仅显式 public Topic 允许
  const subCtx = buildDshPolicyContext({ libraryId: libId, storeId: 'store-a', identity: idOriginOnly, event: 'tool' });
  const subReadPriv = await authorizeDshAccess({ bindingPolicy: policy, policyCtx: subCtx, identity: idOriginOnly, request: { action: 'read', resource: { kind: 'topic', key: 'sec', visibility: 'private' } } });
  assert.equal(subReadPriv.allowed, false);
  const subReadPub = await authorizeDshAccess({ bindingPolicy: policy, policyCtx: subCtx, identity: idOriginOnly, request: { action: 'read', resource: { kind: 'topic', key: 'pub', visibility: 'public' } } });
  assert.equal(subReadPub.allowed, true);
  assert.equal(subReadPub.binding, null);
  assert.equal(isTopicExplicitlyPublic({ scopeId: 'global', indexVisibility: 'all' }), false);
  assert.equal(isTopicExplicitlyPublic({ scopeId: 'jia', visibility: 'public' }), true);

  const filtered = await filterTopicsForSubject([
    { key: 'priv', visibility: 'private' },
    { key: 'glob', scopeId: 'global', indexVisibility: 'all' },
    { key: 'pub', visibility: 'public' },
  ], { identity: idOriginOnly, bindingPolicy: policy, policyCtx: subCtx });
  assert.deepEqual(filtered.map((t) => t.key), ['pub']);
});

test('批 01 合成夹具 + 真实盘 visibility=public 与私有覆盖同名公开边界（含无 policy 兼容模式）', async () => {
  const f = await createFixture();
  cleanups.push(() => destroyFixture(f));

  const subOriginOnly = { session: { id: 'sub-origin-only', header: { origin: 'subagent', rootSessionId: 'shiori07-main-a' } } };
  const subDepthOnly = { session: { id: 'sub-depth-only', header: { delegationDepth: 1 } } };

  // 正文中含 "visibility=public" 文本但 YAML front-matter 未标 visibility: public 时，子代理仍不可见
  const listBefore = await f.controller.management.executeTool(
    { session: { id: 'shiori07-main-a' }, source: 'panel-rpc', principal: { kind: 'owner' } },
    { name: 'memory_list_topics', args: {} },
  );
  assert.equal(listBefore.topics.length, 2);

  // 通过真实 registered tools / adapter 走 subagent 请求：无显式 public front-matter 时全被过滤
  const ctxSubBefore = await readDshContext(f.controller, { agent: subOriginOnly, kind: 'context', message: 'public-p' });
  assert.equal(ctxSubBefore.scope, null);
  assert.equal(ctxSubBefore.persona, null);
  assert.equal(ctxSubBefore.core, null);
  assert.equal(ctxSubBefore.directory.total, 0);
  assert.deepEqual(ctxSubBefore.directory.topics, []);
  assert.equal(ctxSubBefore.sparkPlan.skipped, 'subagent');

  // 真实写盘：global 放同名 override-doc（标 visibility: public），jia 放同名私有 override-doc（未标 public），
  // 再加 global/pub-only（标 visibility: public）与 global/priv-global（global 且 indexVisibility: all，但非 public）
  const globalTopicsDir = path.join(f.dataRoot, 'scopes', 'global', 'topics');
  const jiaTopicsDir = path.join(f.dataRoot, 'scopes', 'jia', 'topics');
  await mkdir(globalTopicsDir, { recursive: true });
  await writeFile(path.join(globalTopicsDir, 'override-doc.md'), [
    '---',
    'key: override-doc',
    'title: 全局公开版本',
    'summary: global 上曾标 public',
    'scopeId: global',
    'updated: 2026-12-21T00:00:00.000Z',
    'visibility: public',
    '---',
    '',
    '全局公开内容，不该被私有覆盖继承。',
  ].join('\n'), 'utf8');
  await writeFile(path.join(jiaTopicsDir, 'override-doc.md'), [
    '---',
    'key: override-doc',
    'title: 甲卡私有覆盖',
    'summary: 仅 jia 私有的机密版本',
    'scopeId: jia',
    'updated: 2026-12-21T00:01:00.000Z',
    '---',
    '',
    'TOP-SECRET-OVERRIDE-BODY',
  ].join('\n'), 'utf8');
  await writeFile(path.join(globalTopicsDir, 'priv-global.md'), [
    '---',
    'key: priv-global',
    'title: 全局非公开主题',
    'summary: global+indexVisibility!=public',
    'scopeId: global',
    'indexVisibility: all',
    'updated: 2026-12-21T00:00:00.000Z',
    '---',
    '',
    'SECRET-GLOBAL-BODY',
  ].join('\n'), 'utf8');
  await writeFile(path.join(globalTopicsDir, 'pub-only.md'), [
    '---',
    'key: pub-only',
    'title: 真公开主题',
    'summary: 显式 visibility=public',
    'scopeId: global',
    'updated: 2026-12-21T00:00:00.000Z',
    'visibility: public',
    '---',
    '',
    'REAL-PUBLIC-TOPIC-CONTENT',
  ].join('\n'), 'utf8');

  // 无 bindingPolicy 时主会话保留原有使用方式（不受阻断）
  const toolOf = (name) => f.tools().find((t) => t.name === name);
  const mainToolList = await toolOf('memory_list_topics')
    .execute({}, { agent: { session: { id: 'shiori07-main-a', header: { origin: 'main' } } } });
  assert.equal(mainToolList.topics.length, 4);

  // 子代理只看见真正显式公开的 pub-only（共 1 条）；private override-doc 与 priv-global 绝不泄露！
  const execSub1 = { agent: subOriginOnly };
  const execSub2 = { agent: subDepthOnly };
  const subList = await toolOf('memory_list_topics').execute({}, execSub1);
  assert.equal(subList.topics.length, 1);
  assert.deepEqual(subList.topics.map((t) => t.key), ['pub-only']);

  const subSearch = await toolOf('memory_search').execute({ query: 'SECRET' }, execSub2);
  assert.equal(subSearch.matches.length, 0);

  const subSearchPub = await toolOf('memory_search').execute({ query: 'REAL-PUBLIC' }, execSub2);
  assert.equal(subSearchPub.matches.length, 1);
  assert.equal(subSearchPub.matches[0].key, 'pub-only');

  const subReadPub = await toolOf('memory_read').execute({ topic: 'pub-only' }, execSub1);
  assert.match(subReadPub.content, /REAL-PUBLIC-TOPIC-CONTENT/);

  // 私有覆盖同名公开：子代理读 override-doc 必须被拒（绝不借 global 的 visibility=public 泄漏 jia 私有正文！）
  await assert.rejects(
    () => toolOf('memory_read').execute({ topic: 'override-doc' }, execSub1),
    (e) => e.code === 'UNAUTHORIZED',
  );
  // 子代理读 core / group / persona / 写工具 / 伪造 visibility 参数全部被拒
  for (const [toolName, args] of [
    ['memory_read', {}],
    ['memory_read', { topic: 'scenario-group' }],
    ['soul_read', {}],
    ['memory_append', { topic: TOPIC_KEYS.restrictedX, content: 'hack' }],
    ['topic_create', { topic: 'evil', title: 'evil', summary: 'evil' }],
    ['spark_save', { title: 's', content: 'c', triggers: ['a'], vitality: 'evergreen' }],
    ['memory_read', { topic: TOPIC_KEYS.restrictedX, visibility: 'public' }],
  ]) {
    await assert.rejects(
      () => toolOf(toolName).execute(args, execSub1),
      (e) => e.code === 'UNAUTHORIZED' || e.code === 'INVALID_INPUT',
      `subagent ${toolName} ${JSON.stringify(args)}`,
    );
  }
  // 子代理禁止访问所有 management RPC
  await assert.rejects(
    () => f.controller.management.getMemoryView({ session: subOriginOnly.session, source: 'panel-rpc', principal: { kind: 'owner' } }, {}),
    (e) => e.code === 'UNAUTHORIZED',
  );
});

test('真实 DSH 注册表 + 可替换 bindingPolicy：切卡、撤权即时阻断与提交前 expectedEpoch 复核', async () => {
  const base = await makeTempDir('shiori-t06-real-');
  const dataRoot = path.join(base, 'data');
  const stateRoot = path.join(base, 'state');
  const personaDir = path.join(dataRoot, 'persona');
  await mkdir(personaDir, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(personaDir, 'jia.md'), '# 甲人设\n\n我是甲。\n', 'utf8');
  await writeFile(path.join(personaDir, 'yi.md'), '# 乙人设\n\n我是乙。\n', 'utf8');
  await writeFile(path.join(dataRoot, '.shiori-library.json'), `${JSON.stringify({
    schema: 'shiori-library', productVersion: '0.7', formatVersion: 2,
    state: 'ready', origin: 'fresh', createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');

  // 验证三档工具模式保留（full=19, standard=12, lite=10）
  for (const [mode, expectCount] of [['full', 19], ['standard', 12], ['lite', 10]]) {
    const host = createRealDshTestHost();
    const policy = createTestBindingPolicy({ defaultScope: 'jia' });
    const ctrl = await createShioriPluginController(
      host.ctx,
      { mode: 'active', allowActive: true, toolMode: mode, dataRoot, stateRoot, defaultPersona: 'jia' },
      { bindingPolicy: policy, storeId: `store-${mode}` },
    );
    await ctrl.start();
    assert.equal(host.listTools().length, expectCount, `mode=${mode} real NativeToolRegistry count`);
    await ctrl.stop();
  }

  // 主流程：full 模式 + 真实 NativeToolRegistry + SystemPrompt + bindingPolicy
  const host = createRealDshTestHost();
  let inFlightHook = null;
  const policy = createTestBindingPolicy({
    defaultScope: 'jia',
    onAuthorizeHook: async (info) => {
      if (inFlightHook) await inFlightHook(info);
    },
  });
  const ctrl = await createShioriPluginController(
    host.ctx,
    { mode: 'active', allowActive: true, toolMode: 'full', dataRoot, stateRoot, defaultPersona: 'jia' },
    { bindingPolicy: policy, storeId: 'store-real-dsh' },
  );
  await ctrl.start();
  cleanups.push(() => ctrl.stop());

  const mainAgent = { session: { id: 'main-t06', storeId: 'store-real-dsh', header: { origin: 'main' } } };
  const ownerRpc = { session: mainAgent.session, agent: mainAgent, source: 'panel-rpc', principal: { kind: 'owner' } };

  // preview / bind 验证
  const previewRes = await previewDshSession(ctrl, { agent: mainAgent });
  assert.equal(previewRes.allowed, true);
  assert.equal(previewRes.binding.scopeId, 'jia');
  const boundRes = await bindDshSession(ctrl, { agent: mainAgent });
  assert.equal(boundRes.allowed, true);
  assert.equal(boundRes.binding.scopeId, 'jia');

  // 初次装配得到 jia 人设 + 建立 core 与 topic
  const coreWritten = await host.getTool('core_write').execute(
    { content: '# Jia Core\n\n- 严格策略 L1 规则。\n', expectedRevision: null, operationId: 'op-t06-core' },
    { agent: mainAgent },
  );
  assert.ok(coreWritten.revision);

  const asm1 = await host.runAssemble(mainAgent, { turn: 1 });
  assert.match(asm1.sections.find((s) => s.name === 'shiori:persona').text, /我是甲/);
  assert.match(asm1.sections.find((s) => s.name === 'shiori:core').text, /严格策略 L1 规则/);

  // 严格契约下的 classifyToolAccess：绝不返回 list / _soul / _core
  assert.equal(classifyToolAccess('memory_list_topics').action, 'read');
  assert.equal(classifyToolAccess('soul_read').key, null);
  assert.equal(classifyToolAccess('soul_update').key, null);

  // 严格策略下已授权 main 的 soul_read / soul_update 与 memory_list_topics 正常可用，跨人设 authorize 仍拒绝
  const soulOk = await host.getTool('soul_read').execute({}, { agent: mainAgent });
  assert.equal(soulOk.persona, 'jia');
  assert.match(soulOk.content, /我是甲/);
  const soulUpdated = await host.getTool('soul_update').execute(
    { content: '# 甲人设\n\n我是甲（已更新）。\n', expectedRevision: soulOk.revision, operationId: 'op-t06-soul-upd' },
    { agent: mainAgent },
  );
  assert.ok(soulUpdated.revision);

  const crossPersonaCheck = await authorizeDshAccess({
    bindingPolicy: policy,
    policyCtx: buildDshPolicyContext({
      libraryId: await computeLibraryId(dataRoot),
      storeId: 'store-real-dsh',
      identity: inspectDshIdentity({ agent: mainAgent }),
      workspace: { kind: 'none' },
      event: 'tool',
    }),
    identity: inspectDshIdentity({ agent: mainAgent }),
    request: { action: 'read', resource: { kind: 'persona', key: 'yi', visibility: null } },
  });
  assert.equal(crossPersonaCheck.allowed, false);
  assert.match(crossPersonaCheck.reason, /cross-persona-denied/);

  const createRes = await host.getTool('topic_create').execute(
    { topic: 'priv-notes', title: '甲私有笔记', summary: '仅甲可用', operationId: 'op-t06-create' },
    { agent: mainAgent },
  );
  assert.equal(createRes.created, true);

  // 在 global 放真公开 pub-x + 同名私有覆盖 priv-shadow，验证严格契约下 main & subagent 工具链路
  const globalPubDir = path.join(dataRoot, 'scopes', 'global', 'topics');
  const jiaTopicsDir = path.join(dataRoot, 'scopes', 'jia', 'topics');
  await mkdir(globalPubDir, { recursive: true });
  await mkdir(jiaTopicsDir, { recursive: true });
  await writeFile(path.join(globalPubDir, 'pub-x.md'), [
    '---',
    'key: pub-x',
    'title: 严格公开卡',
    'summary: public-x-summary',
    'scopeId: global',
    'updated: 2026-12-21T00:00:00.000Z',
    'visibility: public',
    '---',
    '',
    'PUB-X-STRICT-CONTENT',
  ].join('\n'), 'utf8');
  await writeFile(path.join(globalPubDir, 'priv-shadow.md'), [
    '---',
    'key: priv-shadow',
    'title: global 公开版本',
    'summary: shadow-pub',
    'scopeId: global',
    'updated: 2026-12-21T00:00:00.000Z',
    'visibility: public',
    '---',
    '',
    'GLOBAL-SHADOW-PUB',
  ].join('\n'), 'utf8');
  await writeFile(path.join(jiaTopicsDir, 'priv-shadow.md'), [
    '---',
    'key: priv-shadow',
    'title: jia 私有覆盖标题',
    'summary: jia-private-shadow',
    'scopeId: jia',
    'updated: 2026-12-21T00:02:00.000Z',
    '---',
    '',
    'JIA-PRIVATE-SHADOW-BODY',
  ].join('\n'), 'utf8');
  await writeFile(path.join(jiaTopicsDir, 'jpub.md'), [
    '---',
    'key: jpub',
    'title: 甲卡显式公开主题',
    'summary: jia-explicit-public-summary',
    'scopeId: jia',
    'updated: 2026-12-21T00:03:00.000Z',
    'visibility: public',
    '---',
    '',
    'JIA-EXPLICIT-PUBLIC-BODY',
  ].join('\n'), 'utf8');

  const mainListed = await host.getTool('memory_list_topics').execute({}, { agent: mainAgent });
  assert.ok(mainListed.topics.some((t) => t.key === 'priv-notes'));
  assert.ok(mainListed.topics.some((t) => t.key === 'pub-x'));
  assert.ok(mainListed.topics.some((t) => t.key === 'jpub'));

  const subStrict = { session: { id: 'sub-strict-1', storeId: 'store-real-dsh', header: { origin: 'subagent', rootSessionId: 'main-t06' } } };
  const subListedStrict = await host.getTool('memory_list_topics').execute({}, { agent: subStrict });
  assert.deepEqual(subListedStrict.topics.map((t) => t.key).sort(), ['jpub', 'pub-x']);
  const subSearchStrict = await host.getTool('memory_search').execute({ query: 'PUB-X-STRICT' }, { agent: subStrict });
  assert.deepEqual(subSearchStrict.matches.map((m) => m.key), ['pub-x']);
  const subSearchJpub = await host.getTool('memory_search').execute({ query: 'JIA-EXPLICIT-PUBLIC' }, { agent: subStrict });
  assert.deepEqual(subSearchJpub.matches.map((m) => m.key), ['jpub']);
  const subSearchShadow = await host.getTool('memory_search').execute({ query: 'JIA-PRIVATE-SHADOW' }, { agent: subStrict });
  assert.equal(subSearchShadow.matches.length, 0);
  const subReadPubX = await host.getTool('memory_read').execute({ topic: 'pub-x' }, { agent: subStrict });
  assert.match(subReadPubX.content, /PUB-X-STRICT-CONTENT/);
  const subReadJpub = await host.getTool('memory_read').execute({ topic: 'jpub' }, { agent: subStrict });
  assert.match(subReadJpub.content, /JIA-EXPLICIT-PUBLIC-BODY/);

  // T8：subagent 的 readDshContext(kind=context / directory) 必须与工具口径严格一致：
  // 有效合并后被 jia 私有覆盖遮蔽的 global priv-shadow 不得出现（也不计入 total），
  // 真实公开 jpub 与 pub-x 均可见且计数一致，同时 scope/persona/core 保持 null。
  const subCtx = await readDshContext(ctrl, { agent: subStrict, kind: 'context' });
  assert.equal(subCtx.scope, null);
  assert.equal(subCtx.persona, null);
  assert.equal(subCtx.core, null);
  assert.equal(subCtx.directory.total, 2);
  assert.deepEqual(subCtx.directory.topics.map((t) => t.key).sort(), ['jpub', 'pub-x']);
  assert.equal(subCtx.directory.topics.some((t) => t.key === 'priv-shadow'), false);

  const subDirOnly = await readDshContext(ctrl, { agent: subStrict, kind: 'directory' });
  assert.equal(subDirOnly.directory.total, 2);
  assert.deepEqual(subDirOnly.directory.topics.map((t) => t.key).sort(), ['jpub', 'pub-x']);
  assert.equal(subDirOnly.directory.topics.some((t) => t.key === 'priv-shadow'), false);
  await assert.rejects(
    () => host.getTool('memory_read').execute({ topic: 'priv-shadow' }, { agent: subStrict }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => host.getTool('memory_read').execute({ topic: 'priv-notes' }, { agent: subStrict }),
    (e) => e.code === 'UNAUTHORIZED',
  );

  // DSH switchPersona：从 jia 切到 yi（epoch 递增、立即生效；即使尚未运行 yi 装配也不得回退 jia！）
  const switched = await switchDshPersona(ctrl, { agent: mainAgent, trustedContext: ownerRpc, personaId: 'yi' });
  assert.equal(switched.binding.personaId, 'yi');
  assert.equal(switched.binding.scopeId, 'yi');

  // 刚切换到 yi（尚未预热 yi）时调 readDshContext：只能标 yi 或 scope-not-ready，绝不返回 jia！
  const snapBeforeWarmYi = await readDshContext(ctrl, { agent: mainAgent, kind: 'context' });
  assert.equal(snapBeforeWarmYi.scope.scopeId, 'yi');
  assert.equal(snapBeforeWarmYi.unavailable, 'scope-not-ready');
  assert.equal(snapBeforeWarmYi.core, null);
  assert.equal(snapBeforeWarmYi.directory, null);

  const asmSwitched = await host.runAssemble(mainAgent, { turn: 2 });
  assert.match(asmSwitched.sections.find((s) => s.name === 'shiori:persona').text, /我是乙/);
  const snapSwitched = await readDshContext(ctrl, { agent: mainAgent, kind: 'context' });
  assert.equal(snapSwitched.scope.scopeId, 'yi');
  assert.match(snapSwitched.persona.text, /我是乙/);
  assert.equal(snapSwitched.directory.topics.some((t) => t.key === 'priv-notes'), false, '切到 yi 后绝不泄露 jia 的私有主题');

  // 切回 jia 并验证提交前 expectedEpoch 复核（并发窗口期间切卡/撤权 -> 阻断落盘）
  await switchDshPersona(ctrl, { agent: mainAgent, trustedContext: ownerRpc, personaId: 'jia' });
  await host.getTool('memory_rewrite').execute(
    { topic: 'priv-notes', content: 'ORIGINAL-V1', operationId: 'op-t06-v1' },
    { agent: mainAgent },
  );

  // 模拟：write 在入口首查放行并捕获 expectedEpoch，随后在 lock 内提交前发生 epoch 变更（切卡或撤权）
  let triggeredRevokeDuringCommit = false;
  inFlightHook = ({ request }) => {
    if (!triggeredRevokeDuringCommit && request.action === 'write' && request.expectedEpoch !== undefined) {
      triggeredRevokeDuringCommit = true;
      policy.revoke('main-t06'); // 提交前撤权，bump epoch 且设 revoked
    }
  };
  await assert.rejects(
    () => host.getTool('memory_rewrite').execute(
      { topic: 'priv-notes', content: 'SHOULD-NOT-COMMIT', operationId: 'op-t06-stale-epoch' },
      { agent: mainAgent },
    ),
    (e) => e.code === 'UNAUTHORIZED' && /stale-epoch|revoked/.test(e.message),
  );
  inFlightHook = null;

  // 盘上内容必须仍是 ORIGINAL-V1
  const diskText = await readFile(path.join(dataRoot, 'scopes', 'jia', 'topics', 'priv-notes.md'), 'utf8');
  assert.match(diskText, /ORIGINAL-V1/);
  assert.doesNotMatch(diskText, /SHOULD-NOT-COMMIT/);

  // 撤权后即时阻断：装配、工具读/写、只读查询、management RPC 全部阻断
  const asmRevoked = await host.runAssemble(mainAgent, { turn: 3 });
  assert.equal(asmRevoked.sections.find((s) => s.name === 'shiori:persona').text, '');
  await assert.rejects(
    () => host.getTool('soul_read').execute({}, { agent: mainAgent }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => ctrl.management.getStatus(ownerRpc, {}),
    (e) => e.code === 'UNAUTHORIZED',
  );
  const snapRevoked = await readDshContext(ctrl, { agent: mainAgent, kind: 'context' });
  // T4/T7 撤权 fail-closed：不得回退 pinScope / defaultPersona(jia)，不得保留旧 scope 元数据或残留目录
  assert.equal(snapRevoked.scope, null);
  assert.equal(snapRevoked.unavailable, 'policy-denied');
  assert.equal(snapRevoked.persona, null);
  assert.equal(snapRevoked.core, null);
  assert.equal(snapRevoked.directory, null);
  const snapRevokedDir = await readDshContext(ctrl, { agent: mainAgent, kind: 'directory' });
  assert.equal(snapRevokedDir.scope, null);
  assert.equal(snapRevokedDir.unavailable, 'policy-denied');
  assert.equal(snapRevokedDir.directory, null);

  // 重新授权新 epoch 后旧请求携带老 expectedEpoch 也不得落盘，新请求正常通过
  const regranted = policy.grant('main-t06', 'jia', 'jia');
  assert.ok(regranted.epoch > 2);
  const staleCheck = await authorizeDshAccess({
    bindingPolicy: policy,
    policyCtx: buildDshPolicyContext({
      libraryId: await computeLibraryId(dataRoot),
      storeId: 'store-real-dsh',
      identity: inspectDshIdentity({ agent: mainAgent }),
      workspace: { kind: 'none' },
      event: 'tool',
    }),
    identity: inspectDshIdentity({ agent: mainAgent }),
    request: { action: 'write', resource: { kind: 'topic', key: 'priv-notes' }, expectedEpoch: 1 },
  });
  assert.equal(staleCheck.allowed, false);
  assert.match(staleCheck.reason, /stale-epoch/);

  const freshRead = await host.getTool('memory_read').execute({ topic: 'priv-notes' }, { agent: mainAgent });
  assert.match(freshRead.content, /ORIGINAL-V1/);
});

test('R1 & R2：工作目录异常/不可用/多根无效拒以 none 拿全局人设；撤权/子代理 memory_read 拦截组目录与活动泄漏', async () => {
  const base = await makeTempDir('shiori-r1r2-');
  const dataRoot = path.join(base, 'data');
  const stateRoot = path.join(base, 'state');
  await mkdir(path.join(dataRoot, 'persona'), { recursive: true });
  await mkdir(path.join(dataRoot, 'scopes', 'global', 'topics'), { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(dataRoot, 'persona', 'jia.md'), '# 甲\n\nSYNTH-MAIN-JIA\n', 'utf8');
  await writeFile(path.join(dataRoot, '.shiori-library.json'), `${JSON.stringify({
    schema: 'shiori-library', productVersion: '0.7', formatVersion: 2,
    state: 'ready', origin: 'fresh', createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');
  // 写入与私有组同名的显式公开 Topic，以及私有 group（general + same-grp）
  await writeFile(path.join(dataRoot, 'scopes', 'global', 'topics', 'same-grp.md'), [
    '---',
    'key: same-grp',
    'title: 同名公开主题',
    'summary: public-same-group',
    'scopeId: global',
    'updated: 2026-12-21T00:00:00.000Z',
    'visibility: public',
    '---',
    '',
    'PUBLIC-SAME-GROUP-BODY',
  ].join('\n'), 'utf8');

  // R1 对照 1：无 workingDirectory 服务（不可用） → policy 模式归为 workspace=unknown，禁止借 none 获取全局人设；
  // 而无 bindingPolicy 时保持 DSH 兼容（仍读 defaultPersona=jia）
  const hostNoWd = createRealDshTestHost();
  delete hostNoWd.ctx.workingDirectory;
  hostNoWd.ctx.get = (name) => (name === 'systemPrompt' ? hostNoWd.systemPrompt : undefined);

  const policyR1 = createTestBindingPolicy({ defaultScope: 'jia' });
  const ctrlNoWdPolicy = await createShioriPluginController(
    hostNoWd.ctx,
    { mode: 'active', allowActive: true, toolMode: 'full', dataRoot, stateRoot, defaultPersona: 'jia' },
    { bindingPolicy: policyR1, storeId: 'store-r1' },
  );
  await ctrlNoWdPolicy.start();
  cleanups.push(() => ctrlNoWdPolicy.stop());
  const sessMissingWd = { session: { id: 's-missing-wd', storeId: 'store-r1', header: { origin: 'main' } } };
  const bindMissingWd = await bindDshSession(ctrlNoWdPolicy, { agent: sessMissingWd });
  assert.equal(bindMissingWd.allowed, false);
  assert.equal(bindMissingWd.reason, 'workspace-unknown');
  await assert.rejects(
    () => hostNoWd.getTool('soul_read').execute({}, { agent: sessMissingWd }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  await ctrlNoWdPolicy.stop();

  // 无 bindingPolicy 对照：workingDirectory 不可用或抛错时主会话仍兼容 defaultPersona=jia
  const hostNoWdLegacy = createRealDshTestHost();
  hostNoWdLegacy.ctx.workingDirectory = { get() { throw new Error('legacy wd throw'); } };
  const ctrlNoWdLegacy = await createShioriPluginController(
    hostNoWdLegacy.ctx,
    { mode: 'active', allowActive: true, toolMode: 'full', dataRoot, stateRoot, defaultPersona: 'jia' },
    {},
  );
  await ctrlNoWdLegacy.start();
  cleanups.push(() => ctrlNoWdLegacy.stop());
  const legacySoul = await hostNoWdLegacy.getTool('soul_read').execute({}, { agent: { session: { id: 's-legacy-wd', header: { origin: 'main' } } } });
  assert.match(legacySoul.content, /SYNTH-MAIN-JIA/);
  await ctrlNoWdLegacy.stop();

  // R1 对照 2 + R2：可切换工作目录返回值的真实控制器（抛错 / 无效多根 / 明确 null / 正常单根）
  let wdMode = 'throw';
  const host = createRealDshTestHost();
  host.ctx.workingDirectory = {
    get() {
      if (wdMode === 'throw') throw new Error('synthetic service error');
      if (wdMode === 'bad-multi') return [base, ''];
      if (wdMode === 'empty-multi') return [];
      if (wdMode === 'none') return null;
      return base;
    },
  };
  const policy = createTestBindingPolicy({ defaultScope: 'jia' });
  const ctrl = await createShioriPluginController(
    host.ctx,
    { mode: 'active', allowActive: true, toolMode: 'full', dataRoot, stateRoot, defaultPersona: 'jia' },
    { bindingPolicy: policy, storeId: 'store-r1r2' },
  );
  await ctrl.start();
  cleanups.push(() => ctrl.stop());

  const mainAgent = { session: { id: 'm-r1-1', storeId: 'store-r1r2', header: { origin: 'main' } } };
  for (const modeName of ['throw', 'bad-multi', 'empty-multi']) {
    wdMode = modeName;
    const b = await bindDshSession(ctrl, { agent: { session: { id: `m-${modeName}`, storeId: 'store-r1r2', header: { origin: 'main' } } } });
    assert.equal(b.allowed, false, modeName);
    assert.equal(b.reason, 'workspace-unknown', modeName);
    await assert.rejects(
      () => host.getTool('soul_read').execute({}, { agent: { session: { id: `m-${modeName}`, storeId: 'store-r1r2', header: { origin: 'main' } } } }),
      (e) => e.code === 'UNAUTHORIZED',
      modeName,
    );
  }

  // 明确无目录（null → kind="none"）与正常单根（base → kind="single"）均走通
  wdMode = 'none';
  const bindNone = await bindDshSession(ctrl, { agent: { session: { id: 'm-explicit-none', storeId: 'store-r1r2', header: { origin: 'main' } } } });
  assert.equal(bindNone.allowed, true);
  assert.equal(bindNone.binding.scopeId, 'jia');

  wdMode = 'single';
  const bindSingle = await bindDshSession(ctrl, { agent: mainAgent });
  assert.equal(bindSingle.allowed, true);
  assert.equal(bindSingle.binding.scopeId, 'jia');

  // 在 jia/groups.json 写入同名组 same-grp（以及默认 general 私有组），验证 R2 组目录/同名组/活动计数隔离
  const groupsPath = path.join(dataRoot, 'scopes', 'jia', 'groups.json');
  const groupsJson = JSON.parse(await readFile(groupsPath, 'utf8'));
  groupsJson.groups.push({ key: 'same-grp', title: '私有同名组标题', summary: 'PRIVATE-SAME-GROUP-SECRET', order: 2 });
  await writeFile(groupsPath, JSON.stringify(groupsJson, null, 2), 'utf8');

  // 授权主会话：group_manage list/create（分别按 read/write 放行）、面板 getStatus/getMemoryView 读取，以及组读 general；
  const ownerRpcR2 = { session: mainAgent.session, agent: mainAgent, source: 'panel-rpc', principal: { kind: 'owner' } };
  const panelStatus = await ctrl.management.getStatus(ownerRpcR2, {});
  assert.equal(panelStatus.scope, 'jia');
  const panelView = await ctrl.management.getMemoryView(ownerRpcR2, {});
  assert.equal(panelView.scope, 'jia');
  const gmList = await host.getTool('group_manage').execute({ action: 'list' }, { agent: mainAgent });
  assert.ok(Array.isArray(gmList.groups));
  const gmCreated = await host.getTool('group_manage').execute(
    { action: 'create', key: 'work-grp', title: '工作分组', summary: 'grp-summary', order: 3, operationId: 'op-r3-gm-create' },
    { agent: mainAgent },
  );
  assert.equal(gmCreated.created, true);
  // 面板 executeTool 执行 group_manage list（经实际读写语义检查）放行
  const panelGmList = await ctrl.management.executeTool(ownerRpcR2, { name: 'group_manage', args: { action: 'list' } });
  assert.ok(panelGmList.groups.some((g) => g.key === 'work-grp'));

  // R3 特权守门：destroyData 与 semantic_rebuild 仍保留 action="manage"，绝不降级为普通写或绕过检查
  await assert.rejects(
    () => ctrl.management.destroyData(ownerRpcR2, { confirm: dataRoot }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => ctrl.management.executeTool(ownerRpcR2, { name: 'semantic_rebuild', args: {} }),
    (e) => e.code === 'UNAUTHORIZED',
  );

  // 授权主会话：组读 general 可用；读 same-grp 带同名组提示并计 activity
  const authGrp = await host.getTool('memory_read').execute({ topic: 'general' }, { agent: mainAgent });
  assert.equal(authGrp.kind, 'group');
  const authSame = await host.getTool('memory_read').execute({ topic: 'same-grp' }, { agent: mainAgent });
  assert.match(authSame.content, /PUBLIC-SAME-GROUP-BODY/);
  assert.match(authSame.note ?? '', /同名组提示/);

  // 等待授权主会话的两个 fire-and-forget 活动落盘完成，再采样基线计数
  await new Promise((r) => setTimeout(r, 50));
  const actBeforeRevoke = ctrl.diagnostics().topicActivity?.appended ?? 0;
  assert.ok(actBeforeRevoke >= 2);
  const subAgent = { session: { id: 'sub-r2', storeId: 'store-r1r2', header: { origin: 'subagent', rootSessionId: 'm-r1-1' } } };

  // 子代理调用：私有组 general 与不存在 key 一律 UNAUTHORIZED；同名公开卡返回正文但无同名组提示且不增 activity
  for (const key of ['general', 'no-such-key-r2']) {
    const idxBefore = policy.calls.length;
    await assert.rejects(
      () => host.getTool('memory_read').execute({ topic: key }, { agent: subAgent }),
      (e) => e.code === 'UNAUTHORIZED',
      `subagent ${key}`,
    );
    // 未取到真实公开 Topic 前绝不伪造 visibility="public" 调 authorize
    const pubCalls = policy.calls.slice(idxBefore).filter((c) => c.op === 'authorize' && c.request?.resource?.visibility === 'public');
    assert.equal(pubCalls.length, 0);
  }
  const subSame = await host.getTool('memory_read').execute({ topic: 'same-grp' }, { agent: subAgent });
  assert.match(subSame.content, /PUBLIC-SAME-GROUP-BODY/);
  assert.equal(subSame.note, undefined);
  assert.equal(ctrl.diagnostics().topicActivity?.appended ?? 0, actBeforeRevoke);

  // 未授权/工作目录异常主会话与已撤权主会话：组 key 与不存在 key 一律 UNAUTHORIZED、无私有信息、无活动新增
  wdMode = 'throw';
  const unauthAgent = { session: { id: 'm-unauth-r2', storeId: 'store-r1r2', header: { origin: 'main' } } };
  await assert.rejects(
    () => host.getTool('memory_read').execute({ topic: 'general' }, { agent: unauthAgent }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => host.getTool('memory_read').execute({ topic: 'no-such-key-r2' }, { agent: unauthAgent }),
    (e) => e.code === 'UNAUTHORIZED',
  );

  wdMode = 'single';
  policy.revoke('m-r1-1');
  const idxRevBefore = policy.calls.length;
  await assert.rejects(
    () => host.getTool('memory_read').execute({ topic: 'general' }, { agent: mainAgent }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => host.getTool('memory_read').execute({ topic: 'no-such-key-r2' }, { agent: mainAgent }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  // 撤权后读真实公开同名主题仍可读且不泄漏同名私有组提示、不计 activity
  const revokedSame = await host.getTool('memory_read').execute({ topic: 'same-grp' }, { agent: mainAgent });
  assert.match(revokedSame.content, /PUBLIC-SAME-GROUP-BODY/);
  assert.equal(revokedSame.note, undefined);
  assert.equal(ctrl.diagnostics().topicActivity?.appended ?? 0, actBeforeRevoke);
  // 确认对 general/no-such-key 未向 authorize 伪造 visibility='public'
  const fakePubCalls = policy.calls.slice(idxRevBefore).filter(
    (c) => c.op === 'authorize' && (c.request?.resource?.key === 'general' || c.request?.resource?.key === 'no-such-key-r2') && c.request?.resource?.visibility === 'public',
  );
  assert.equal(fakePubCalls.length, 0);
});

test('T10（R1 公开兜底与子代理目录回归）：工作区抛错/缺失/非法多根/合法多根下禁止回退 defaultPersona 公开视图', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shiori07-t10-r1-fallback-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'data');
  const stateRoot = path.join(root, 'state');
  const projYi = path.join(root, 'proj-yi');
  const projOther = path.join(root, 'proj-other');
  await mkdir(path.join(dataRoot, 'personas'), { recursive: true });
  await mkdir(path.join(dataRoot, 'scopes', 'global', 'topics'), { recursive: true });
  await mkdir(path.join(dataRoot, 'scopes', 'jia', 'topics'), { recursive: true });
  await mkdir(path.join(dataRoot, 'scopes', 'yi', 'topics'), { recursive: true });
  await mkdir(projYi, { recursive: true });
  await mkdir(projOther, { recursive: true });

  await writeFile(path.join(dataRoot, 'personas', 'jia.md'), '---\nname: jia\n---\n\nPERSONA-JIA\n', 'utf8');
  await writeFile(path.join(dataRoot, 'personas', 'yi.md'), '---\nname: yi\n---\n\nPERSONA-YI\n', 'utf8');
  await writeFile(path.join(dataRoot, '.shiori-library.json'), `${JSON.stringify({
    schema: 'shiori-library', productVersion: '0.7', formatVersion: 2,
    state: 'ready', origin: 'fresh', createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');
  await writeFile(path.join(dataRoot, 'scopes', 'global', 'topics', 'gpub-only.md'), [
    '---',
    'key: gpub-only',
    'title: 全局显式公开卡',
    'summary: global-pub-summary',
    'scopeId: global',
    'updated: 2026-12-21T00:00:00.000Z',
    'visibility: public',
    '---',
    '',
    'GLOBAL-EXPLICIT-PUBLIC-BODY',
  ].join('\n'), 'utf8');
  await writeFile(path.join(dataRoot, 'scopes', 'jia', 'topics', 'jpub.md'), [
    '---',
    'key: jpub',
    'title: JIA PUBLIC TITLE HIDDEN BY YI',
    'summary: JIA-PUBLIC-ONLY-SUMMARY',
    'scopeId: jia',
    'updated: 2026-12-21T00:01:00.000Z',
    'visibility: public',
    '---',
    '',
    'JIA-PUBLIC-BODY-HIDDEN-BY-YI-OVERRIDE',
  ].join('\n'), 'utf8');
  await writeFile(path.join(dataRoot, 'scopes', 'yi', 'topics', 'jpub.md'), [
    '---',
    'key: jpub',
    'title: YI PRIVATE OVERRIDE TITLE',
    'summary: YI-PRIVATE-OVERRIDE-SUMMARY',
    'scopeId: yi',
    'updated: 2026-12-21T00:02:00.000Z',
    '---',
    '',
    'YI-PRIVATE-OVERRIDE-BODY',
  ].join('\n'), 'utf8');
  await writeFile(path.join(dataRoot, 'scopes', 'yi', 'topics', 'yi-pub.md'), [
    '---',
    'key: yi-pub',
    'title: 乙卡显式公开主题',
    'summary: yi-pub-summary',
    'scopeId: yi',
    'updated: 2026-12-21T00:03:00.000Z',
    'visibility: public',
    '---',
    '',
    'YI-EXPLICIT-PUBLIC-BODY',
  ].join('\n'), 'utf8');

  let wdMode = 'single-yi';
  const host = createRealDshTestHost();
  const baseGet = host.ctx.get.bind(host.ctx);
  const wdService = {
    get() {
      if (wdMode === 'single-yi') return projYi;
      if (wdMode === 'throw') throw new Error('wd crashed in t10');
      if (wdMode === 'bad-multi') return [projYi, ''];
      if (wdMode === 'legal-multi') return [projYi, projOther];
      if (wdMode === 'none') return null;
      return null;
    },
  };
  Object.defineProperty(host.ctx, 'workingDirectory', {
    configurable: true,
    get() {
      return wdMode === 'missing-service' ? undefined : wdService;
    },
  });
  host.ctx.get = (name) => {
    if (name === 'workingDirectory') {
      return wdMode === 'missing-service' ? undefined : wdService;
    }
    return baseGet(name);
  };

  let keepBoundYiAcrossFaults = false;
  const sessionBindings = new Map();
  const resolveWorkspaceForMain = (ctx) => {
    if (ctx.workspace?.kind === 'single') {
      if (ctx.workspace.path === projYi || ctx.workspace.path === projOther) {
        return { allowed: true, binding: { scopeId: 'yi', personaId: 'yi', epoch: 1 } };
      }
      return { allowed: true, binding: { scopeId: 'jia', personaId: 'jia', epoch: 1 } };
    }
    if (ctx.workspace?.kind === 'none') {
      return { allowed: true, binding: { scopeId: 'jia', personaId: 'jia', epoch: 1 } };
    }
    if (keepBoundYiAcrossFaults && sessionBindings.has(ctx.sessionId)) {
      return { allowed: true, binding: { ...sessionBindings.get(ctx.sessionId) } };
    }
    return { allowed: false, reason: `workspace-${ctx.workspace?.kind ?? 'unknown'}`, binding: null };
  };

  const t10Policy = {
    async preview(ctx) {
      if (!ctx.sessionId || ctx.role === 'unknown') return { allowed: false, reason: 'unknown-identity', binding: null };
      if (ctx.role === 'subagent') return { allowed: true, reason: 'subagent-public-only', binding: null };
      const r = resolveWorkspaceForMain(ctx);
      return r.allowed
        ? { allowed: true, reason: 'preview-ok', binding: r.binding }
        : { allowed: false, reason: r.reason, binding: null };
    },
    async bind(ctx) {
      if (!ctx.sessionId || ctx.role !== 'main') return { allowed: false, reason: 'forbidden', binding: null };
      const r = resolveWorkspaceForMain(ctx);
      if (!r.allowed) return { allowed: false, reason: r.reason, binding: null };
      sessionBindings.set(ctx.sessionId, r.binding);
      return { allowed: true, reason: 'bound', binding: r.binding };
    },
    async authorize(ctx, request) {
      if (!ctx.sessionId || ctx.role === 'unknown') return { allowed: false, reason: 'unknown-identity', binding: null };
      if (request.action === 'manage') return { allowed: false, reason: 'manage-reserved-for-trusted-admin', binding: null };
      if (ctx.role === 'subagent') {
        const res = request?.resource ?? {};
        if (res.kind === 'topic' && (request.action === 'read' || request.action === 'search') && res.visibility === 'public') {
          return { allowed: true, reason: 'subagent-public-topic', binding: null };
        }
        return { allowed: false, reason: 'subagent-forbidden', binding: null };
      }
      const r = resolveWorkspaceForMain(ctx);
      if (!r.allowed) return { allowed: false, reason: r.reason, binding: null };
      sessionBindings.set(ctx.sessionId, r.binding);
      return { allowed: true, reason: 'ok', binding: r.binding };
    },
    async switchPersona() {
      return { allowed: false, reason: 'not-used', binding: null };
    },
  };

  const ctrl = await createShioriPluginController(
    host.ctx,
    {
      mode: 'active',
      allowActive: true,
      toolMode: 'full',
      dataRoot,
      stateRoot,
      defaultPersona: 'jia',
      workspacePersonas: [
        { workspace: projYi, persona: 'yi' },
        { workspace: projOther, persona: 'yi' },
      ],
    },
    { bindingPolicy: t10Policy, storeId: 'store-t10' },
  );
  await ctrl.start();
  cleanups.push(() => ctrl.stop());

  const mainYi = { session: { id: 'm-t10-yi', storeId: 'store-t10', header: { origin: 'main' } } };
  const subYi = { session: { id: 'sub-t10-yi', storeId: 'store-t10', header: { origin: 'subagent', rootSessionId: 'm-t10-yi' } } };

  // 1) 正常单根 projYi 对照：main 走 yi 私有覆盖；subagent 只见 [gpub-only, yi-pub]
  const boundYi = await bindDshSession(ctrl, { agent: mainYi });
  assert.equal(boundYi.allowed, true);
  assert.equal(boundYi.binding.scopeId, 'yi');

  const mainListCtrl = await host.getTool('memory_list_topics').execute({}, { agent: mainYi });
  assert.deepEqual(mainListCtrl.topics.map((t) => t.key).sort(), ['gpub-only', 'jpub', 'yi-pub']);
  const mainReadJpubCtrl = await host.getTool('memory_read').execute({ topic: 'jpub' }, { agent: mainYi });
  assert.match(mainReadJpubCtrl.content, /YI-PRIVATE-OVERRIDE-BODY/);
  const mainCtxCtrl = await readDshContext(ctrl, { agent: mainYi, kind: 'context' });
  assert.equal(mainCtxCtrl.scope.scopeId, 'yi');
  assert.equal(mainCtxCtrl.directory.topics.find((t) => t.key === 'jpub')?.title, 'YI PRIVATE OVERRIDE TITLE');

  const subListCtrl = await host.getTool('memory_list_topics').execute({}, { agent: subYi });
  assert.deepEqual(subListCtrl.topics.map((t) => t.key).sort(), ['gpub-only', 'yi-pub']);
  const subCtxCtrl = await readDshContext(ctrl, { agent: subYi, kind: 'context' });
  assert.equal(subCtxCtrl.scope, null);
  assert.deepEqual(subCtxCtrl.directory.topics.map((t) => t.key).sort(), ['gpub-only', 'yi-pub']);
  const subDirCtrl = await readDshContext(ctrl, { agent: subYi, kind: 'directory' });
  assert.deepEqual(subDirCtrl.directory.topics.map((t) => t.key).sort(), ['gpub-only', 'yi-pub']);
  await assert.rejects(
    () => host.getTool('memory_read').execute({ topic: 'jpub' }, { agent: subYi }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  const subReadYiPubCtrl = await host.getTool('memory_read').execute({ topic: 'yi-pub' }, { agent: subYi });
  assert.match(subReadYiPubCtrl.content, /YI-EXPLICIT-PUBLIC-BODY/);

  // 2) 四类工作区异常（抛错 / 缺失 / 非法多根 / 合法多根）且策略未保留旧绑定时：全部 fail-closed，绝不泄漏 jia/jpub
  keepBoundYiAcrossFaults = false;
  const leakMarkers = [
    'JIA-PUBLIC-BODY-HIDDEN-BY-YI-OVERRIDE',
    'JIA PUBLIC TITLE HIDDEN BY YI',
    'JIA-PUBLIC-ONLY-SUMMARY',
  ];
  for (const modeName of ['throw', 'missing-service', 'bad-multi', 'legal-multi']) {
    wdMode = modeName;
    for (const actor of [mainYi, subYi]) {
      await assert.rejects(
        () => host.getTool('memory_read').execute({ topic: 'jpub' }, { agent: actor }),
        (e) => e.code === 'UNAUTHORIZED',
        `${modeName} ${actor.session.id} memory_read jpub`,
      );
      await assert.rejects(
        () => host.getTool('memory_list_topics').execute({}, { agent: actor }),
        (e) => e.code === 'UNAUTHORIZED',
        `${modeName} ${actor.session.id} memory_list_topics`,
      );
      const snapCtx = await readDshContext(ctrl, { agent: actor, kind: 'context' });
      const snapDir = await readDshContext(ctrl, { agent: actor, kind: 'directory' });
      assert.equal(snapCtx.scope, null, `${modeName} ${actor.session.id} context scope`);
      assert.equal(snapCtx.directory, null, `${modeName} ${actor.session.id} context directory`);
      assert.equal(snapCtx.unavailable, 'policy-denied', `${modeName} ${actor.session.id} context unavailable`);
      assert.equal(snapDir.scope, null, `${modeName} ${actor.session.id} dir scope`);
      assert.equal(snapDir.directory, null, `${modeName} ${actor.session.id} dir directory`);
      assert.equal(snapDir.unavailable, 'policy-denied', `${modeName} ${actor.session.id} dir unavailable`);
      const serialized = JSON.stringify({ snapCtx, snapDir });
      for (const marker of leakMarkers) {
        assert.equal(serialized.includes(marker), false, `${modeName} leaked ${marker}`);
      }
    }
  }

  // 3) 策略保留已授权 main 的 binding.scopeId=yi 时：在抛错与多根下均以绑定作用域 yi 为准，绝不切到 jia
  keepBoundYiAcrossFaults = true;
  for (const modeName of ['throw', 'legal-multi']) {
    wdMode = modeName;
    const mRead = await host.getTool('memory_read').execute({ topic: 'jpub' }, { agent: mainYi });
    assert.match(mRead.content, /YI-PRIVATE-OVERRIDE-BODY/);
    assert.equal(mRead.source, 'yi');
    const mList = await host.getTool('memory_list_topics').execute({}, { agent: mainYi });
    assert.equal(mList.topics.find((t) => t.key === 'jpub')?.title, 'YI PRIVATE OVERRIDE TITLE');
    const mCtx = await readDshContext(ctrl, { agent: mainYi, kind: 'context' });
    assert.equal(mCtx.scope.scopeId, 'yi');
    assert.equal(mCtx.directory.topics.find((t) => t.key === 'jpub')?.title, 'YI PRIVATE OVERRIDE TITLE');
  }

  // 4) 明确返回 null（workspace.kind === 'none'）：保留按 defaultPersona=jia 的正确行为
  keepBoundYiAcrossFaults = false;
  wdMode = 'none';
  const mainNone = { session: { id: 'm-t10-none', storeId: 'store-t10', header: { origin: 'main' } } };
  const subNone = { session: { id: 'sub-t10-none', storeId: 'store-t10', header: { origin: 'subagent', rootSessionId: 'm-t10-none' } } };
  const boundNone = await bindDshSession(ctrl, { agent: mainNone });
  assert.equal(boundNone.allowed, true);
  assert.equal(boundNone.binding.scopeId, 'jia');
  const mainNoneRead = await host.getTool('memory_read').execute({ topic: 'jpub' }, { agent: mainNone });
  assert.match(mainNoneRead.content, /JIA-PUBLIC-BODY-HIDDEN-BY-YI-OVERRIDE/);
  const subNoneList = await host.getTool('memory_list_topics').execute({}, { agent: subNone });
  assert.deepEqual(subNoneList.topics.map((t) => t.key).sort(), ['gpub-only', 'jpub']);
  const subNoneCtx = await readDshContext(ctrl, { agent: subNone, kind: 'context' });
  assert.deepEqual(subNoneCtx.directory.topics.map((t) => t.key).sort(), ['gpub-only', 'jpub']);
  const subNoneRead = await host.getTool('memory_read').execute({ topic: 'jpub' }, { agent: subNone });
  assert.match(subNoneRead.content, /JIA-PUBLIC-BODY-HIDDEN-BY-YI-OVERRIDE/);
});

test('真机联调回归：接受 DSH 0.3.0-rc.4 Session/Agent/Principal 类实例与 rewind/side origin，仍拒原始值与内建集合', () => {
  class DshSession {
    constructor(id, header) {
      this.id = id;
      this.header = header;
    }
  }
  class DshAgent {
    constructor(session) {
      this.session = session;
    }
  }
  class DshPrincipal {
    constructor(kind, id) {
      this.kind = kind;
      this.id = id;
    }
  }

  for (const origin of [undefined, 'main', 'rewind', 'side']) {
    const sess = new DshSession(`sess-${origin ?? 'default'}`, origin ? { origin } : {});
    const agent = new DshAgent(sess);
    const principal = new DshPrincipal('owner', 'local-owner');
    const id = inspectDshIdentity({
      trustedContext: { source: 'panel-rpc', session: sess, agent, principal },
      requireOwnerPrincipal: true,
    });
    assert.equal(id.forged, false, `origin=${origin} should not be flagged forged: ${id.forgedReasons.join(',')}`);
    assert.equal(id.role, 'main');
    assert.equal(id.sessionId, sess.id);

    const ws = resolveDshWorkspace({ session: sess, projectWorkspace: () => 'D:/proj' });
    assert.deepEqual(ws, { kind: 'single', path: 'D:/proj' });
  }

  // 子代理类实例仍被严格判为 subagent
  const subSess = new DshSession('sess-sub', { origin: 'subagent', rootSessionId: 'sess-root', delegationDepth: 1 });
  const subId = inspectDshIdentity({ agent: new DshAgent(subSess) });
  assert.equal(subId.forged, false);
  assert.equal(subId.role, 'subagent');
  assert.equal(subId.subagent, true);

  // 非宿主记录类型（Date / Map / Array / string）仍报 malformed
  const badId = inspectDshIdentity({ agent: new Map(), session: new Date() });
  assert.equal(badId.forged, true);
  assert.ok(badId.forgedReasons.includes('malformed-agent'));
  assert.ok(badId.forgedReasons.includes('malformed-session'));
});

test('Track B 回归（A-BUG-3）：bindingPolicy 模式下 resolveCard 校验跨卡 cardRef 权限，拒绝越权读取其他卡', async () => {
  const base = await makeTempDir('shiori-abug3-policy-');
  const dataRoot = path.join(base, 'data');
  const stateRoot = path.join(base, 'state');
  await mkdir(path.join(dataRoot, 'persona'), { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(dataRoot, 'persona', 'jia.md'), '# 甲\nJIA-SECRET\n', 'utf8');
  await writeFile(path.join(dataRoot, 'persona', 'yi.md'), '# 乙\nYI-SECRET\n', 'utf8');
  await writeFile(path.join(dataRoot, '.shiori-library.json'), `${JSON.stringify({
    schema: 'shiori-library', productVersion: '0.7', formatVersion: 2,
    state: 'ready', origin: 'fresh', createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');

  const worktreeMap = new Map([['m-card-1', base]]);
  const host = createRealDshTestHost({ worktreeMap });
  const policy = createTestBindingPolicy({ defaultScope: 'jia' });
  const ctrl = await createShioriPluginController(
    host.ctx,
    { mode: 'active', allowActive: true, toolMode: 'full', dataRoot, stateRoot, defaultPersona: 'jia' },
    { bindingPolicy: policy, storeId: 'store-card' },
  );
  await ctrl.start();
  cleanups.push(() => ctrl.stop());

  const mainAgent = { session: { id: 'm-card-1', storeId: 'store-card', header: { origin: 'main' } } };
  const ownerRpc = { session: mainAgent.session, agent: mainAgent, source: 'panel-rpc', principal: { kind: 'owner' } };
  const st = await ctrl.management.getStatus(ownerRpc, {});
  assert.equal(st.scope, 'jia');
  const jiaRef = st.diagnostics.cards.find((c) => c.name === 'jia')?.ref;
  const yiRef = st.diagnostics.cards.find((c) => c.name === 'yi')?.ref;
  assert.ok(jiaRef && yiRef);

  // 同卡 jiaRef 放行
  const jiaView = await ctrl.management.getMemoryView(ownerRpc, { cardRef: jiaRef });
  assert.match(jiaView.l0.text, /JIA-SECRET/);

  // 跨卡 yiRef 在 bindingPolicy 模式下必须拒绝 UNAUTHORIZED，绝不泄露 YI-SECRET
  await assert.rejects(
    () => ctrl.management.getMemoryView(ownerRpc, { cardRef: yiRef }),
    (e) => e.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => ctrl.management.getGraph(ownerRpc, { cardRef: yiRef }),
    (e) => e.code === 'UNAUTHORIZED',
  );
});

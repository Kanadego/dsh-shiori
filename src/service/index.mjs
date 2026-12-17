/** Minimal A/B/C service. No home/profile defaults; no host activation. */
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { buildIndexProjection } from '../core/index-projection.mjs';
import { validateConfig, validateKey, renderL1, evaluateMutation } from '../core/index.mjs';
// 0.5 批次 2 A 线：保留策略枚举与默认值引 core/topics.mjs 唯一权威（不复制常量）。
import {
  RETENTION_VALUES, ARCHIVE_ORIGIN_VALUES, DEFAULT_RETENTION, DEFAULT_ARCHIVE_ORIGIN,
} from '../core/topics.mjs';
import { createFileStore } from '../storage/index.mjs';
import { isCanonicalIso, isIsoDateOrTimestamp } from '../storage/fsutil.mjs';

const PREFIX = 'shiori-r1.';
const guards = new AsyncLocalStorage();
const hash = text => createHash('sha256').update(text).digest('hex');
// 0.5 批次 4 D 线：memory_search 归档排序的状态权重（active 1.0 / cold 0.75 /
// frozen 0.5）。0.75 / 0.5 均为二进制精确值，整数词法分 × 权重不引入浮点误差，
// 同分稳定排序（按 key 码点序）不受影响。
export const TOPIC_STATE_WEIGHTS = Object.freeze({ active: 1.0, cold: 0.75, frozen: 0.5 });

/**
 * 归档排序的状态权重判定（评审拍板的纯函数口径）：
 *   - archived === false 或缺省（undefined）→ active 1.0（未归档）；
 *   - archived === true 且 archiveOrigin === "auto-inactive" → frozen 0.5
 *     （系统温度引擎自动冷却 = 深冷）；
 *   - archived === true 其余一切（manual / 缺省 / 未知异常值）→ cold 0.75
 *     （人工归档；storage 层已把「有 archivedAt 但无来源」补成 manual，
 *     未知值保守回落 cold——不抛、绝不静默升到 active 1.0）。
 * 口径说明：service 层只有 dataRoot，拿不到 stateRoot 的 topic-activity 账本，
 * 温度用 archiveOrigin 代理；批次 5 接温度回放后按 T 重算。
 */
export function stateWeightOf({ archived, archiveOrigin } = {}) {
  if (archived === true) {
    return archiveOrigin === 'auto-inactive' ? TOPIC_STATE_WEIGHTS.frozen : TOPIC_STATE_WEIGHTS.cold;
  }
  if (archived === false || archived === undefined) return TOPIC_STATE_WEIGHTS.active;
  // archived 为其他真值/垃圾形状（1、"yes" 等）：保守按归档处理（cold 兜底）。
  return TOPIC_STATE_WEIGHTS.cold;
}
// A5/P2-5 威胁模型核实结论（2026-11-08）：token 确实会到达不可信面（memory_read
// 把含 projectionHash 的 readCoreView token 交给模型；剥掉该字段 + 无密钥 SHA-256
// 重签可绕过「渲染视图未变」乐观锁），绕过路径真实可达。
// 本次判定不动摘要算法，理由：requirement 建议的「进程级随机 HMAC 密钥」与既有
// 跨进程 durable replay 契约直接冲突——acceptance 矩阵 global-fallback case 要求
// 同 operationId + 原 token 跨真实重启重放回执一致（src/acceptance/
// global-fallback-child.mjs），进程密钥会使重放必败（已实测）。换 per-root 持久化
// 密钥属新设计（数据根新增密钥文件），超出本单「最小改动」授权，留待专项决策。
// 保留的兜底：摘要解析做严格形状校验 + timingSafeEqual，剥字段重签依然只能伪造
// 出「与 readCore token 等价」的合法形态——该形态本就是 checkSources 认可的输入，
// 剥离攻击的实际增益收敛为「跳过渲染视图新鲜度检查」，被 sourceRevision 磁盘
// 真值 CAS 与预算策略二次兜底。
const stable = value => JSON.stringify(value, function (_key, v) {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v;
});
function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function record(v, name) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('INVALID_INPUT', name + ' must be an object');
}
function text(v, name) {
  if (typeof v !== 'string' || !v.isWellFormed()) fail('INVALID_INPUT', name + ' must be lossless UTF-8 text');
  return v;
}
function noScope(v) {
  if ('scope' in v || 'scopeId' in v || 'activeScopeId' in v) fail('INVALID_INPUT', 'scope is factory-only');
}
function encode(data) {
  const body = Buffer.from(stable(data)).toString('base64url');
  return PREFIX + body + '.' + hash(body);
}
function decode(token) {
  if (typeof token !== 'string' || token.length > 16384 || !token.startsWith(PREFIX)) fail('INVALID_INPUT', 'expected service revision token');
  const [body, digest, excess] = token.slice(PREFIX.length).split('.');
  // 摘要必须是精确 64 位小写 hex（A5 兜底硬化）：Buffer.from 的 hex 解码会静默
  // 截断非法尾字符，不先做形状校验的话尾巴会被当成原摘要放行。
  if (excess !== undefined || !isHash(digest)) fail('INVALID_INPUT', 'damaged revision token');
  const expected = Buffer.from(hash(body), 'hex');
  const got = Buffer.from(digest, 'hex');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    fail('INVALID_INPUT', 'damaged revision token');
  }
  try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
  catch { fail('INVALID_INPUT', 'invalid revision token'); }
}
const isHash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

/** personaAdapter: independent read()/commit(request) with its own durable CAS/idempotency. */
export async function createShioriService({ root, activeScopeId, config = {}, personaAdapter, now = () => new Date() } = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) fail('INVALID_INPUT', 'explicit absolute root is required');
  if (typeof activeScopeId !== 'string' || !activeScopeId) fail('INVALID_INPUT', 'trusted activeScopeId is required');
  if (personaAdapter !== undefined && (typeof personaAdapter?.read !== 'function' || typeof personaAdapter?.commit !== 'function')) {
    fail('INVALID_INPUT', 'personaAdapter requires read and commit');
  }
  const validated = validateConfig(config);
  const store = await createFileStore({ root, activeScopeId, config: validated, renderL1,
    policy: async args => {
      // B checks its durable operationId replay BEFORE policy. Thus a committed replay
      // still works with the old token, without a second service journal/cache.
      await guards.getStore()?.();
      return evaluateMutation(args);
    },
  });
  if (typeof store.withLock !== 'function') fail('UNSUPPORTED', 'storage coordinator withLock is required');
  const rootId = hash(store.rootReal);
  function timestamp() {
    const value = now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) fail('INVALID_STATE', 'clock must return a valid Date');
    return value.toISOString();
  }
  function tokenFor(kind, item, generation, issuedAt, projectionHash = null) {
    const sourceRevision = item?.revision ?? null;
    const sourceScope = item?.scopeId ?? activeScopeId;
    return encode({ v: 1, rootId, activeScopeId, kind, key: kind === 'topic' ? item.key : null,
      sourceScope, sourceRevision, targetRevision: sourceScope === activeScopeId ? sourceRevision : null,
      generation, issuedAt, projectionHash,
      // archivedAt 进入 token meta：append/rewrite 等 payload 不带归档字段的写路径
      // 靠它继承现有归档标记（undefined 在 JSON 编码时省略 = 未归档）。
      // S3：group/pinned 同样进 token meta——append/rewrite 缺省继承原组与钉住
      // 标记（append 不改组；改组必须显式给 group）。
      // 0.5 A 线：retention/archiveOrigin 同款进 token meta——append/rewrite 缺省
      // 继承现有保留策略，rewrite 不得静默丢掉用户手改的字段（数据损失防线）。
      meta: kind === 'topic' ? {
        title: item.title, summary: item.summary, updated: item.updated,
        createdIn: item.createdIn, createdOn: item.createdOn, createdByHost: item.createdByHost, archiveRecord: item.archiveRecord,
        archivedAt: item.archivedAt, group: item.group ?? [], pinned: item.pinned ?? false,
        retention: item.retention, archiveOrigin: item.archiveOrigin,
        indexVisibility: item.indexVisibility, groupLocked: item.groupLocked,
      } : null });
  }
  function parseToken(value, kind, key) {
    const t = decode(value);
    record(t, 'revision token');
    if (t.v !== 1 || t.rootId !== rootId || t.activeScopeId !== activeScopeId || t.kind !== kind || t.key !== (key ?? null)) {
      fail('REVISION_CONFLICT', 'revision token belongs to another root/scope/target');
    }
    if (![activeScopeId, 'global'].includes(t.sourceScope)
      || !(t.sourceRevision === null || isHash(t.sourceRevision))
      || t.targetRevision !== (t.sourceScope === activeScopeId ? t.sourceRevision : null)
      || !Number.isInteger(t.generation) || t.generation < 0
      || typeof t.issuedAt !== 'string' || !Number.isFinite(Date.parse(t.issuedAt))
      || !(t.projectionHash === null || isHash(t.projectionHash))) {
      fail('INVALID_INPUT', 'invalid revision token fields');
    }
    if (kind === 'topic') {
      record(t.meta, 'token metadata');
      text(t.meta.title, 'title'); text(t.meta.summary, 'summary'); text(t.meta.updated, 'updated');
      // 归档标记可选（旧版 token 无此字段）；有值时必须是规范 UTC ISO 串（A1/P2-1）。
      if (t.meta.archivedAt !== undefined && !isCanonicalIso(t.meta.archivedAt)) {
        fail('INVALID_INPUT', 'archivedAt must be a canonical UTC ISO 8601 string '
          + '(e.g. "2026-11-07T00:00:00.000Z")');
      }
      // S3：group/pinned 可选（旧版 token 无此字段，按缺省 [] / false 继承）；
      // 有值时必须是字符串数组 / 布尔。
      if (t.meta.group !== undefined
        && (!Array.isArray(t.meta.group) || t.meta.group.some((g) => typeof g !== 'string' || g.length === 0))) {
        fail('INVALID_INPUT', 'token metadata group must be an array of non-empty strings when present');
      }
      if (t.meta.groupLocked !== undefined && typeof t.meta.groupLocked !== 'boolean') fail('INVALID_INPUT', 'invalid groupLocked in revision');
      if (t.meta.indexVisibility !== undefined && !['direct', 'follow'].includes(t.meta.indexVisibility)) {
        fail('INVALID_INPUT', 'invalid indexVisibility in revision');
      }
      if (t.meta.pinned !== undefined && typeof t.meta.pinned !== 'boolean') {
        fail('INVALID_INPUT', 'token metadata pinned must be a boolean when present');
      }
      // 0.5 A 线：retention/archiveOrigin 可选（旧版 token 无此字段，按缺省继承）；
      // 有值时必须是合法枚举成员（不许静默纠正）。
      if (t.meta.retention !== undefined && !RETENTION_VALUES.includes(t.meta.retention)) {
        fail('INVALID_INPUT', 'token metadata retention must be "standing" or "historical" when present');
      }
      if (t.meta.archiveOrigin !== undefined && !ARCHIVE_ORIGIN_VALUES.includes(t.meta.archiveOrigin)) {
        fail('INVALID_INPUT', 'token metadata archiveOrigin must be "manual" or "auto-inactive" when present');
      }
    }
    return t;
  }
  async function current(kind, key) {
    if (kind === 'core') return store.readCore();
    try { return await store.readTopic(key); }
    catch (e) { if (e.code === 'NOT_FOUND') return null; throw e; }
  }
  async function checkSources(tokens) {
    for (const t of tokens) {
      const item = await current(t.kind, t.key);
      const revision = item?.revision ?? null;
      const scope = item?.scopeId ?? activeScopeId;
      if (revision !== t.sourceRevision || scope !== t.sourceScope) fail('REVISION_CONFLICT', 'visible source changed since read');
      if (t.projectionHash !== null) {
        const s = await store.snapshot({ includeGroups: true });
        if (hash(project(s).text) !== t.projectionHash) {
          fail('REVISION_CONFLICT', 'rendered core view changed since read');
        }
      }
      if (t.kind === 'topic' && item && (item.title !== t.meta.title || item.summary !== t.meta.summary || item.updated !== t.meta.updated
        || (item.archivedAt ?? null) !== (t.meta.archivedAt ?? null)
        // S3：group/pinned 也参与「源未变」判定——读后被第三方改组/改钉住，
        // 陈旧 token 一律冲突（数组按 JSON 序列化比较，顺序敏感与主组语义一致）。
        || JSON.stringify(item.group ?? []) !== JSON.stringify(t.meta.group ?? [])
        || (item.groupLocked ?? false) !== (t.meta.groupLocked ?? false)
        || (item.indexVisibility ?? 'follow') !== (t.meta.indexVisibility ?? 'follow')
        || (item.pinned ?? false) !== (t.meta.pinned ?? false)
        // 0.5 A 线：retention/archiveOrigin 同样参与「源未变」判定——读后被第三方
        // 改保留策略（含阶段 C 的 auto 冷却写 archiveOrigin）时陈旧 token 冲突，
        // 防 append 继承链把旧值回写（数据倒退）。两侧按缺省值兜底：store 读路径
        // 恒注入默认值，而旧版本 token 可能没有这两个 meta 键——用 ?? 默认值比较
        // 让旧 token 对「未显式设置」的文件照常重放，同时保留对「已显式设置值」
        // 的篡改/陈旧检测（历史字段被改过仍必冲突）。
        || (item.retention ?? DEFAULT_RETENTION) !== (t.meta.retention ?? DEFAULT_RETENTION)
        || (item.archiveOrigin ?? DEFAULT_ARCHIVE_ORIGIN) !== (t.meta.archiveOrigin ?? DEFAULT_ARCHIVE_ORIGIN))) {
        fail('REVISION_CONFLICT', 'topic metadata does not match revision token');
      }
      const target = scope === activeScopeId ? revision : null;
      if (target !== t.targetRevision) fail('REVISION_CONFLICT', 'active target changed since read');
    }
  }
  async function readCore() {
    return store.withLock(async () => {
      const s = await store.snapshot();
      return { ...s.core, revision: tokenFor('core', s.core, s.generation, timestamp()) };
    });
  }
  function project(s) {
    return buildIndexProjection({ activeScopeId, coreText: s.core.text, topics: s.topics, groups: s.groups });
  }
  // 不使用带签发时间的 token 作快照签名。连未显示的组、被折叠的正文也参与复核。
  function indexSignature(s) {
    return hash(JSON.stringify([rootId, activeScopeId, s.generation, s.groupsRevision,
      s.core.scopeId, s.core.revision, s.topics.map(t => [t.key, t.scopeId, t.revision])]));
  }
  async function readIndexSnapshot() {
    const s = await store.snapshot({ includeGroups: true });
    const at = timestamp();
    return { activeScopeId, signature: indexSignature(s), groups: s.groups, groupsRevision: s.groupsRevision,
      coreText: s.core.text, projection: project(s),
      topicRevisions: Object.fromEntries(s.topics.map(t => [t.key, t.revision])),
      topics: s.topics.map(t => ({ ...t, revision: tokenFor('topic', t, s.generation, at) })) };
  }
  async function readCoreView({ includeDirectory = false } = {}) {
    return store.withLock(async () => {
      const s = await store.snapshot({ includeGroups: true });
      const projection = project(s);
      const { text: rendered, diagnostics } = projection;
      // body = 磁盘上的 core 正文（不含派生索引）。面板编辑必须写回 body，
      // 否则会把渲染出来的索引一起固化进 core（core_write 不剥离索引）。
      return { text: rendered, ...(diagnostics.length ? { indexDiagnostics: diagnostics } : {}),
        ...(includeDirectory ? { directorySnapshot: { projection,
          activeScopeId, signature: indexSignature(s), coreText: s.core.text, groups: s.groups, groupsRevision: s.groupsRevision, topics: s.topics,
          topicRevisions: Object.fromEntries(s.topics.map(t => [t.key, t.revision])),
        } } : {}),
        body: s.core.text,
        revision: tokenFor('core', s.core, s.generation, timestamp(), hash(rendered)), scopeId: s.core.scopeId };
    });
  }
  async function readTopic(key) {
    validateKey(key);
    return store.withLock(async () => {
      const s = await store.snapshot();
      const item = await store.readTopic(key);
      return { ...item,
        // 0.5 A 线：保留策略两字段透出（store 读路径已补缺省值，?? 只兜旧快照形状）。
        retention: item.retention ?? DEFAULT_RETENTION,
        archiveOrigin: item.archiveOrigin ?? DEFAULT_ARCHIVE_ORIGIN,
        revision: tokenFor('topic', item, s.generation, timestamp()) };
    });
  }
  async function listTopics() {
    return store.withLock(async () => {
      const s = await store.snapshot(); const at = timestamp();
      // 归档标记供面板第二批接线（L3 页归档徽章/排序）使用：
      // archived 布尔 + 原始 archivedAt（缺省 = 未归档，字段省略）。
      // 0.5 A 线：retention/archiveOrigin 透出（B 线 memory_read 组目录按成员
      // 目录消费 retention 字段；store 读路径已补缺省值，?? 只兜旧快照形状）。
      return s.topics.map(item => ({ ...item,
        archived: typeof item.archivedAt === 'string' && item.archivedAt.length > 0,
        retention: item.retention ?? DEFAULT_RETENTION,
        archiveOrigin: item.archiveOrigin ?? DEFAULT_ARCHIVE_ORIGIN,
        revision: tokenFor('topic', item, s.generation, at) }));
    });
  }
  async function search(query) {
    text(query, 'query');
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) fail('INVALID_INPUT', 'query must not be empty');
    // 搜索范围默认包含已归档 topic（冷搜），但归档结果只回 key/title/summary
    // 摘要级信息：state 标 'archived'、排在未归档结果之后，绝不返回正文；
    // 要看全文用 memory_read(key)。与 spark 冷卡 searchArchived 的 includeArchived
    // 语义无关，spark 行为不受影响。
    //
    // 0.5 批次 4 D 线：归档条目不再一律 score:0——保留词法命中分（score 字段 =
    // 命中词数），排序用 finalScore = score × stateWeightOf(topic)（active 1.0 /
    // cold 0.75 / frozen 0.5，权重口径见 stateWeightOf）。修复「精确命中的深冷
    // 文档被较新的冷文档按 key 排序掩盖」；同分（finalScore 相等）按 key 码点序
    // 稳定排序，与既有平局规则一致。权重只在归档条目之间比大小，活跃条目仍恒
    // 排在归档条目之前。输出形状不变：不新增 finalScore 字段、state 恒为
    // 'archived'、不回正文。
    const active = [];
    const archivedPairs = [];
    for (const t of await listTopics()) {
      const score = words.filter(w => (t.key + ' ' + t.title + ' ' + t.summary + ' ' + t.body).toLowerCase().includes(w)).length;
      if (!score) continue;
      if (t.archived) {
        archivedPairs.push({
          entry: { key: t.key, title: t.title, summary: t.summary, scopeId: t.scopeId, score, state: 'archived' },
          finalScore: score * stateWeightOf(t),
        });
      } else {
        active.push({ key: t.key, title: t.title, summary: t.summary, scopeId: t.scopeId, score });
      }
    }
    active.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    archivedPairs.sort((a, b) => b.finalScore - a.finalScore
      || (a.entry.key < b.entry.key ? -1 : a.entry.key > b.entry.key ? 1 : 0));
    return [...active, ...archivedPairs.map(p => p.entry)];
  }
  async function readPersona() {
    return personaAdapter ? personaAdapter.read() : { name: null, text: null };
  }
  async function mutate(request, beforeCommit) {
    record(request, 'request'); noScope(request);
    if (!Array.isArray(request.changes) || (!request.changes.length && request.groups === undefined)) fail('INVALID_INPUT', 'changes must be nonempty without groups');
    const input = structuredClone(request); // freeze identity across awaits/caller mutation
    for (const c of input.changes) { record(c, 'change'); noScope(c); }
    const personas = input.changes.filter(c => c.kind === 'persona');
    if (personas.length) {
      if (!personaAdapter) fail('UNSUPPORTED', 'soul_update requires an explicit independent personaAdapter');
      if (input.changes.length !== 1) fail('UNSUPPORTED', 'persona and memory cannot form a cross-adapter atomic batch');
      // P2#12b（0.5-1A）：groups 变更走 store 提交协议，persona 走独立 adapter——
      // 同批会把 groups 静默丢弃，显式拒绝（防静默丢数据，groups 通路自身防线）。
      if (input.groups !== undefined) fail('INVALID_INPUT', 'persona changes cannot carry a groups field');
      const c = personas[0]; text(c.text, 'persona text');
      if (!('expectedRevision' in c)) fail('INVALID_INPUT', 'expectedRevision is required');
      if (!c.text.length || c.text.length > validated.persona.maxChars) fail('INVALID_INPUT', 'persona length outside configured limit');
      return personaAdapter.commit(input);
    }
    // All normalization is deterministic from the caller request/token. In particular,
    // no fresh now()/generation is introduced on a retry of the same operationId.

    const tokens = [];
    const changes = input.changes.map(c => {
      if (!['core', 'topic'].includes(c.kind)) fail('INVALID_INPUT', 'unsupported change kind');
      if (!('expectedRevision' in c)) fail('INVALID_INPUT', 'expectedRevision is required');
      if (c.kind === 'topic') validateKey(c.key);
      const token = typeof c.expectedRevision === 'string' && c.expectedRevision.startsWith(PREFIX)
        ? parseToken(c.expectedRevision, c.kind, c.kind === 'topic' ? c.key : null) : null;
      if (token) tokens.push(token);
      // P0 edits existing topics only (service revision token required); P5 adds
      // topic creation: kind 'topic' with expectedRevision null (store enforces the
      // new-file CAS) and explicit topic metadata. The full candidate budget
      // (derived index growth) is still evaluated by the store policy.
      const isTopicCreate = c.kind === 'topic' && c.expectedRevision === null;
      if (!token && !isTopicCreate
        && (c.kind !== 'core' || !(c.expectedRevision === null || isHash(c.expectedRevision)))) {
        fail('INVALID_INPUT', 'topic writes require a service revision token (or null for creation)');
      }
      const base = { kind: c.kind, expectedRevision: token ? token.targetRevision : c.expectedRevision };
      if (c.kind === 'core') return { ...base, text: text(c.text, 'core text') };
      if (c.indexPatch !== undefined) {
        if (!token || token.sourceScope !== activeScopeId || 'topic' in c || 'text' in c) {
          fail('INVALID_INPUT', '目录调整仅支持当前范围的已有专题');
        }
        return { ...base, key: c.key, indexPatch: c.indexPatch };
      }
      record(c.topic, 'topic metadata'); noScope(c.topic);
      // S3：topic metadata 白名单扩 group/pinned（0.4 分组接线）；0.5 A 线再扩
      // retention/archiveOrigin（保留策略）。
      if (Object.keys(c.topic).some(k => !['title', 'summary', 'updated', 'archivedAt', 'group', 'pinned', 'indexVisibility', 'retention', 'archiveOrigin'].includes(k))) {
        fail('INVALID_INPUT', 'topic metadata accepts title/summary/updated/archivedAt/group/pinned/indexVisibility/retention/archiveOrigin only');
      }
      // S3 形状校验：group 必须是非空字符串数组（null/undefined = 继承/清空语义
      // 见下方归一化）；pinned 必须是布尔。组 key 是否存在于 groups.json 由
      // store.commit 的组存在性校验把关（service 不重复建组逻辑）。
      if (c.topic.group !== undefined && c.topic.group !== null
        && (!Array.isArray(c.topic.group) || c.topic.group.some((g) => typeof g !== 'string' || g.length === 0))) {
        fail('INVALID_INPUT', 'topic.group must be an array of non-empty strings when present');
      }
      if (c.topic.indexVisibility !== undefined && !['direct', 'follow'].includes(c.topic.indexVisibility)) {
        fail('INVALID_INPUT', 'invalid topic.indexVisibility');
      }
      if (c.topic.pinned !== undefined && c.topic.pinned !== null && typeof c.topic.pinned !== 'boolean') {
        fail('INVALID_INPUT', 'topic.pinned must be a boolean when present');
      }
      // 0.5 A 线形状校验：retention/archiveOrigin 必须是合法枚举成员
      // （undefined/null = 继承/清除语义见下方归一化；非法值 INVALID_INPUT，
      // 不许静默纠正）。
      if (c.topic.retention !== undefined && c.topic.retention !== null
        && (typeof c.topic.retention !== 'string' || !RETENTION_VALUES.includes(c.topic.retention))) {
        fail('INVALID_INPUT', 'topic.retention must be "standing" or "historical" when present');
      }
      if (c.topic.archiveOrigin !== undefined && c.topic.archiveOrigin !== null
        && (typeof c.topic.archiveOrigin !== 'string' || !ARCHIVE_ORIGIN_VALUES.includes(c.topic.archiveOrigin))) {
        fail('INVALID_INPUT', 'topic.archiveOrigin must be "manual" or "auto-inactive" when present');
      }
      // archivedAt：undefined/null 合法；字符串必须是规范 UTC ISO 串（A1/P2-1）。
      if (c.topic.archivedAt !== undefined && c.topic.archivedAt !== null) {
        const value = text(c.topic.archivedAt, 'archivedAt');
        if (!isCanonicalIso(value)) {
          fail('INVALID_INPUT', 'archivedAt must be a canonical UTC ISO 8601 string '
            + '(e.g. "2026-11-07T00:00:00.000Z"), or null to clear the archive mark');
        }
      }
      // updated 写入校验（A3/P2-3）：调用方显式提供的 updated 必须是 ISO 8601
      // 形态（完整规范 UTC 时间戳或 date-only），与 storage 层同口径；
      // token 继承路径（issuedAt 由 timestamp() 生成）不受影响。
      if (c.topic.updated !== undefined && !isIsoDateOrTimestamp(text(c.topic.updated, 'updated'))) {
        fail('INVALID_INPUT', 'updated must be an ISO 8601 timestamp '
          + '(e.g. "2026-11-07T00:00:00.000Z" or "2026-11-07")');
      }
      if (token?.meta.updated === 'legacy-unknown') {
        // 防御分支：legacy 裸 md（缺 front-matter）在 storage 加载时已直接抛错，
        // 正常流程造不出这种 token；保留显式拒绝以防伪造 revision token。
        fail('UNSUPPORTED', 'legacy topic 拒写：缺少 front-matter，属非法数据（请补全 front-matter 或重建专题）');
      }
      if (isTopicCreate && !c.topic.title) fail('INVALID_INPUT', 'topic creation requires explicit topic.title');
      if (isTopicCreate && !c.topic.summary) fail('INVALID_INPUT', 'topic creation requires explicit topic.summary');
      // 来自宿主工具上下文或已授权的面板计划。正文编辑不能重写创建来源。
      const extra = {};
      if (isTopicCreate && c.createdIn) {
        extra.createdIn = text(c.createdIn, 'source session');
        extra.createdOn = c.topic.updated;
        extra.createdByHost = 'DSH';
      } else if (token?.meta) {
        for (const key of ['createdIn', 'createdOn', 'createdByHost']) {
          if (token.meta[key] !== undefined) extra[key] = token.meta[key];
        }
      }
      if (c.topic.archivedAt && c.topic.archivedAt !== token?.meta.archivedAt) {
        extra.archiveRecord = c.topic.archivedAt;
      } else if (c.topic.archivedAt !== null && token?.meta.archiveRecord) {
        extra.archiveRecord = token.meta.archiveRecord;
      }
      return { ...base, key: c.key, topic: {
        ...(Object.keys(extra).length ? { extra } : {}),
        title: text(c.topic.title ?? token?.meta.title, 'title'),
        summary: text(c.topic.summary ?? token?.meta.summary, 'summary'),
        updated: text(c.topic.updated ?? token?.issuedAt, 'updated'), body: text(c.text, 'topic body'),
        // 归档语义：payload 未带（undefined）→ 继承 token 里的现有标记（append/rewrite
        // 不许静默取消归档；创建时无 token → 未归档）；显式 null → 清除（存储层空串 =
        // 省略该字段）；字符串 → 原样写入归档时间（已在上方校验）。
        archivedAt: c.topic.archivedAt === undefined ? token?.meta.archivedAt
          : c.topic.archivedAt === null ? '' : c.topic.archivedAt,
        // S3 分组语义：payload 未带 → 继承 token 里的现有 group/pinned（append/rewrite
        // 缺省保持原组、不静默取消钉住；创建时无 token → 未分组/不钉住）；显式 null →
        // 清空（group: [] / pinned: false）；数组/布尔 → 原样写入（组存在性由 store 校验）。
        group: c.topic.group === undefined ? (token?.meta.group ?? [])
          : c.topic.group === null ? [] : c.topic.group,
        groupLocked: token?.meta.groupLocked,
        indexVisibility: c.topic.indexVisibility ?? token?.meta.indexVisibility,
        pinned: c.topic.pinned === undefined ? (token?.meta.pinned ?? false)
          : c.topic.pinned === null ? false : c.topic.pinned,
        // 0.5 A 线继承语义（与 archivedAt/group/pinned 同款）：payload 未带 → 继承
        // token 里的现有值（append/rewrite 不许静默改保留策略、不得丢用户手改字段；
        // 创建时无 token → 缺省 standing / manual，磁盘省略整行）；显式 null →
        // 清除（'' 哨兵，存储层序列化省略整行 = 磁盘回到缺省口径）；合法枚举 →
        // 原样写入。
        retention: c.topic.retention === undefined ? token?.meta.retention
          : c.topic.retention === null ? '' : c.topic.retention,
        archiveOrigin: c.topic.archiveOrigin === undefined ? token?.meta.archiveOrigin
          : c.topic.archiveOrigin === null ? '' : c.topic.archiveOrigin,
      } };
    });
    const generations = new Set(tokens.map(t => t.generation));
    if (generations.size > 1) fail('REVISION_CONFLICT', 'batch tokens must come from one generation');
    return store.withLock(async () => {
      // Keep the operation identity stable for raw null/SHA retries. Resource CAS
      // still runs under this lock; only caller/token generations join the request.
      const expectedGeneration = input.expectedGeneration ?? tokens[0]?.generation;
      // Coordinator read and source-CAS occur under the SAME B per-root lock.
      // B itself owns active-file CAS, durable idempotency, journal and full budget.
      const checkIndex = input.expectedIndexSignature === undefined ? undefined : snapshot => {
        if (indexSignature(snapshot) !== input.expectedIndexSignature) {
          fail('REVISION_CONFLICT', '目录已变更，请重新预览');
        }
      };
      const guard = async () => {
        await checkSources(tokens);
        if (beforeCommit) await beforeCommit();
        for (const c of input.changes) {
          if (c.kind === 'core' && !(typeof c.expectedRevision === 'string' && c.expectedRevision.startsWith(PREFIX))) {
            const item = await store.readCore();
            if (item.revision !== c.expectedRevision || (item.revision !== null && item.scopeId !== activeScopeId)) {
              fail('REVISION_CONFLICT', 'raw revision is not the active core; read a service revision token');
            }
          }
        }
      };
      // P2#12b（0.5-1A）：groups 字段只透传不解释——组清单变更（删组单事务）的
      // 形状/CAS/并发复核全部留在 store.commit；service 层不复制任何校验逻辑。
      const result = await guards.run(guard, () => store.commit({
        operationId: input.operationId,
        expectedGeneration,
        ...(input.approvalDigest !== undefined ? { approvalDigest: input.approvalDigest } : {}),
        ...(input.approvedAt !== undefined ? { approvedAt: input.approvedAt } : {}),
        changes,
        ...(input.groups !== undefined ? { groups: input.groups } : {}),
      }, checkIndex));
      return scopedReceipt(result);
    });
  }
  function scopedReceipt(result) {
    return { ...result, changes: result.changes.map(c => Object.fromEntries(
      Object.entries({ ...c, scope: activeScopeId }).filter(([, value]) => value !== undefined),
    )) };
  }
  async function readApprovedCommit(operationId, approvalDigest) {
    const entry = await store.readApprovedCommit(operationId, approvalDigest);
    return entry && { approvedAt: entry.approvedAt, result: scopedReceipt(entry.result) };
  }
  return Object.freeze({ readPersona, readCore, readCoreView, readIndexSnapshot, readTopic, listTopics, search, mutate, readApprovedCommit });
}

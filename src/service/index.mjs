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
import { readJournal } from '../storage/journal.mjs';
import { StorageError } from '../storage/errors.mjs';
import { createEditBaselineTracker } from '../host/edit-baseline.mjs';
import { createTxReceiptStore, isCommittedReceiptStatus } from './tx-receipt.mjs';
import { createInMemoryConflictStore, chooseMergeMode, conflictHint } from './conflict-pipeline.mjs';
import { mergeThreeWay, resolveConflict } from '../core/conflict-merge.mjs';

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

/**
 * personaAdapter: independent read()/commit(request) with its own durable CAS/idempotency.
 *
 * 0.7-03 可选事务模式（全部缺省时既有行为逐字节保持）：
 * - txMode / protectEdits / editBaseline(tracker|true) 启用编辑基准保护、锁内复核、
 *   事务回执与刷新失败分离；可注入共享 tracker 使 tools 与 service 共用会话基准。
 * - receiptDir / txReceipts / receiptStore 指定持久回执位置（默认 <root>/.tx-receipts）。
 * - refresh（或 refreshProjection）为提交后的幂等副作用；失败返回 committed_refresh_failed。
 * - authorizeReceipt / bindingPolicy 用于查回执、重放与补刷新时的实时授权复核。
 */
export async function createShioriService({
  root, activeScopeId, config = {}, personaAdapter, now = () => new Date(), createdByHost = 'DSH', getToolIntent = null,
  txMode = false, protectEdits = false, editBaseline, editBaselineTracker,
  txReceipts, receiptStore, receiptDir, refresh, refreshProjection,
  authorizeReceipt, bindingPolicy = null, policyCtx = null, expectedEpoch = null,
  conflictMode = false, conflictStore = null, maxSafeMergeRetries, beforeMergeResubmit = null,
} = {}) {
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
  const givenTracker = editBaseline && typeof editBaseline === 'object'
    ? editBaseline
    : (editBaselineTracker && typeof editBaselineTracker === 'object' ? editBaselineTracker : null);
  const trackerFlag = editBaseline === true || editBaselineTracker === true || protectEdits === true;
  const conflictEnabled = conflictMode === true || (conflictStore !== null && conflictStore !== undefined);
  const retryLimit = maxSafeMergeRetries === undefined || maxSafeMergeRetries === null ? 1 : maxSafeMergeRetries;
  if (!Number.isSafeInteger(retryLimit) || retryLimit < 0) fail('INVALID_INPUT', 'maxSafeMergeRetries must be a non-negative integer');
  if (beforeMergeResubmit !== null && beforeMergeResubmit !== undefined && typeof beforeMergeResubmit !== 'function') fail('INVALID_INPUT', 'beforeMergeResubmit must be a function');
  const txEnabled = txMode === true || trackerFlag || givenTracker !== null
    || (txReceipts !== undefined && txReceipts !== null && txReceipts !== false)
    || (receiptStore !== undefined && receiptStore !== null)
    || typeof receiptDir === 'string' || conflictEnabled;
  const baselineTracker = givenTracker ?? (txEnabled ? createEditBaselineTracker({ now }) : null);
  const refreshCallback = [refresh, refreshProjection].find(fn => typeof fn === 'function') ?? null;
  let receipts = null;
  if (txEnabled) {
    if (txReceipts && typeof txReceipts === 'object' && typeof txReceipts.readRaw === 'function') receipts = txReceipts;
    else if (receiptStore && typeof receiptStore === 'object' && typeof receiptStore.readRaw === 'function') receipts = receiptStore;
    else {
      const receiptRoot = typeof txReceipts === 'string' ? txReceipts
        : (typeof receiptDir === 'string' ? receiptDir : path.join(root, '.tx-receipts'));
      receipts = createTxReceiptStore({
        dir: receiptRoot, scopeId: activeScopeId, now,
      });
    }
  }
  let conflicts = null;
  if (conflictEnabled) {
    if (conflictStore !== null && conflictStore !== undefined) {
      if (typeof conflictStore !== 'object' || Array.isArray(conflictStore)) fail('INVALID_INPUT', 'conflictStore must be an object implementing the conflict store port');
      for (const method of ['recordCandidate', 'recordPersonaConflictAndFreeze', 'isPersonaFrozen', 'listCandidateSummaries', 'readCandidateDetail', 'resolveCandidate']) {
        if (typeof conflictStore[method] !== 'function') fail('INVALID_INPUT', `conflictStore must implement ${method}()`);
      }
      conflicts = conflictStore;
    } else {
      conflicts = createInMemoryConflictStore({ now });
    }
  }
  // 冲突管线串行化：注入的 conflictStore（如 s1 文件库）自带同一 root 的非重入锁，
  // 因此冲突编排自身不能用 store.withLock 包住 conflictStore 调用，否则 LOCK_BUSY 自锁；
  // 旧 0.6/0.7-03 路径仍走原有 store.withLock。这里是 service 实例内的短临界区，
  // 真正的正文写入仍由 store.commit / personaAdapter.commit 自己的锁与 CAS 把关。
  let conflictPipelineTail = Promise.resolve();
  function withConflictPipelineLock(fn) {
    const previous = conflictPipelineTail;
    let release;
    conflictPipelineTail = new Promise(resolve => { release = resolve; });
    return (async () => {
      await previous;
      try { return await fn(); }
      finally { release(); }
    })();
  }
  const conflictResolutionReplay = new Map();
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
        ...(item.visibility === 'public' ? { visibility: 'public' } : {}),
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
      if (t.meta.visibility !== undefined && !['public', 'private'].includes(t.meta.visibility)) {
        fail('INVALID_INPUT', 'invalid visibility in revision');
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
  // ---------- 0.7-03 事务辅助：基准、回执与刷新 ----------
  function txError(code, message, details) {
    const error = new Error(message);
    error.code = code;
    if (details !== undefined) error.details = details;
    return error;
  }
  function normalizeTxEditor(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const sessionId = typeof value.sessionId === 'string' ? value.sessionId
      : (typeof value.id === 'string' ? value.id : null);
    const actor = typeof value.actor === 'string' ? value.actor : sessionId;
    return { actor, sessionId };
  }
  function publicBaseline(meta, target) {
    const source = meta?.source;
    const baseline = {
      actor: meta?.actor ?? null,
      sessionId: meta?.sessionId ?? null,
      scopeId: meta?.scopeId ?? activeScopeId,
      target: meta?.target ?? target,
      baseRevision: meta?.baseRevision ?? null,
      baseDigest: meta?.baseDigest ?? null,
      capturedAt: meta?.capturedAt ?? null,
    };
    if (meta?.kind !== undefined) baseline.kind = meta.kind;
    if (meta?.key !== undefined) baseline.key = meta.key;
    if (source !== undefined) baseline.source = source;
    return baseline;
  }
  function rawRevisionFromVisible(value, kind, key) {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') fail('INVALID_INPUT', 'baseline revision must be a string or null');
    if (value.startsWith(PREFIX)) return parseToken(value, kind, kind === 'topic' ? key : null).targetRevision;
    if (isHash(value)) return value;
    fail('INVALID_INPUT', 'invalid baseline revision');
  }
  function attachConflictInfo(error, info = {}) {
    if (!error || typeof error !== 'object') return error;
    if (!error.details || typeof error.details !== 'object') error.details = {};
    for (const field of ['baseline', 'dependencies', 'currentRevision', 'actualRevision']) {
      if (info[field] !== undefined) {
        if (error.details[field] === undefined) error.details[field] = info[field];
        if (error[field] === undefined) error[field] = info[field];
      }
    }
    return error;
  }
  function serializeTxError(error) {
    const code = error && typeof error.code === 'string' && error.code.length > 0 ? error.code : 'ERROR';
    const serialized = { code, message: error && error.message !== undefined ? String(error.message) : String(error) };
    if (error && error.details !== undefined) {
      try { serialized.details = JSON.parse(JSON.stringify(error.details)); }
      catch { serialized.details = { note: 'unserializable error details' }; }
    }
    return serialized;
  }
  function receiptView(record, overrides = {}) {
    const result = record.result ?? null;
    const view = {
      ...(result && typeof result === 'object' && !Array.isArray(result) ? result : {}),
      operationId: record.operationId,
      scopeId: record.scopeId,
      status: overrides.status ?? record.status,
      committed: record.committed === true,
      result,
      error: record.error ?? null,
      refresh: record.refresh ?? null,
      baseline: record.baseline ?? [],
      dependencies: record.dependencies ?? [],
      requestHash: record.requestHash,
      createdAt: record.createdAt ?? null,
      updatedAt: record.updatedAt ?? null,
    };
    if (overrides.replayed) view.replayed = true;
    if (overrides.receiptPersisted === false) {
      view.receiptPersisted = false;
      if (overrides.receiptError) view.receiptError = overrides.receiptError;
    }
    return view;
  }
  function normalizeAuthDecision(result) {
    if (result === false || result === null) return { allowed: false, reason: 'denied' };
    if (result === true || result === undefined) return { allowed: true, reason: 'ok' };
    if (result && typeof result === 'object' && typeof result.allowed === 'boolean') {
      return { allowed: result.allowed, reason: typeof result.reason === 'string' ? result.reason : (result.allowed ? 'ok' : 'denied') };
    }
    return { allowed: false, reason: 'invalid-authorization-result' };
  }
  async function authorizeReceiptAction(action, operationId, access = {}) {
    if (!receipts) return;
    const acc = access && typeof access === 'object' && !Array.isArray(access) ? access : {};
    const ed = normalizeTxEditor(acc.editor) ?? normalizeTxEditor({ actor: acc.actor, sessionId: acc.sessionId });
    const base = {
      action, operationId,
      scopeId: acc.scopeId ?? activeScopeId,
      editor: ed ?? { actor: acc.actor ?? null, sessionId: acc.sessionId ?? null },
      actor: acc.actor ?? ed?.actor ?? null,
      sessionId: acc.sessionId ?? ed?.sessionId ?? null,
    };
    const deny = (reason) => new StorageError('UNAUTHORIZED', `receipt access denied: ${reason}`, { action, reason });
    const run = async (fn, thisArg, args) => {
      try {
        const decision = normalizeAuthDecision(await fn.apply(thisArg, args));
        if (!decision.allowed) throw deny(decision.reason);
      } catch (error) {
        if (error instanceof StorageError || error?.code === 'UNAUTHORIZED') throw error;
        throw deny(error?.message ? String(error.message) : 'authorization-error');
      }
    };
    const runPolicy = async (policy, pctx, epoch, ctx) => {
      if (typeof policy.authorizeReceipt === 'function') { await run(policy.authorizeReceipt, policy, [ctx]); return; }
      if (typeof policy === 'function') { await run(policy, undefined, [ctx]); return; }
      if (typeof policy.authorize === 'function') {
        await run(policy.authorize, policy, [pctx ?? {}, {
          action: 'read', resource: { kind: 'receipt', key: operationId, visibility: 'private' },
          expectedEpoch: epoch ?? null,
        }]);
        return;
      }
      throw deny('binding-policy-missing-authorize');
    };
    // 1) 工厂级授权永远先执行；只用闭包里的工厂配置，绝不被单次 access 覆盖。
    const factoryCtx = { ...base, access: acc, bindingPolicy, policyCtx, expectedEpoch };
    if (typeof authorizeReceipt === 'function') await run(authorizeReceipt, undefined, [factoryCtx]);
    if (bindingPolicy !== null && bindingPolicy !== undefined) {
      await runPolicy(bindingPolicy, policyCtx, expectedEpoch, factoryCtx);
    }
    // 2) 注入 store 自带的工厂级授权也必须在附加校验之前执行。
    if (typeof receipts.authorize === 'function') {
      await receipts.authorize({ ...base, access: {} });
    }
    // 3) 工厂允许后，单次 access 的附加校验只能作为 AND 叠加。
    const callFns = [];
    for (const candidate of [acc.authorize, acc.authorizeReceipt]) {
      if (typeof candidate !== 'function') continue;
      if (candidate === authorizeReceipt) continue;
      if (!callFns.includes(candidate)) callFns.push(candidate);
    }
    const callPolicy = acc.bindingPolicy !== undefined && acc.bindingPolicy !== bindingPolicy ? acc.bindingPolicy : null;
    const callPolicyCtx = acc.policyCtx !== undefined ? acc.policyCtx : (policyCtx ?? null);
    const callExpectedEpoch = acc.expectedEpoch !== undefined ? acc.expectedEpoch : (expectedEpoch ?? null);
    if (callFns.length > 0 || (callPolicy !== null && callPolicy !== undefined)) {
      const callCtx = { ...base, access: acc, bindingPolicy: callPolicy, policyCtx: callPolicyCtx, expectedEpoch: callExpectedEpoch };
      for (const fn of callFns) await run(fn, undefined, [callCtx]);
      if (callPolicy !== null && callPolicy !== undefined) {
        await runPolicy(callPolicy, callPolicyCtx, callExpectedEpoch, callCtx);
      }
    }
  }
  async function saveReceiptSafe(record) {
    try {
      const stored = await receipts.put(record);
      return { ok: true, stored, error: null };
    } catch (error) {
      return { ok: false, stored: record, error: serializeTxError(error) };
    }
  }
  async function recordFailureReceipt({ operationId, requestHash, status, error, baseline = [], dependencies = [] }) {
    if (!receipts) return;
    // 撤权拒绝绝不落盘或改写回执。
    if (error?.code === 'UNAUTHORIZED') return;
    try {
      await store.withLock(async () => {
        // 持锁实时重读，不能依据锁外快照覆盖已提交或不同请求的回执。
        const current = await receipts.readRaw(operationId).catch(() => null);
        if (current && isCommittedReceiptStatus(current.status)) return;
        if (current && current.requestHash !== requestHash) return;
        const at = timestamp();
        const record = {
          version: 1, operationId, scopeId: activeScopeId, requestHash, status,
          committed: false, result: null, error: serializeTxError(error), refresh: null,
          baseline: Array.isArray(baseline) ? baseline : [], dependencies: Array.isArray(dependencies) ? dependencies : [],
          createdAt: current?.createdAt ?? at, updatedAt: at,
        };
        await saveReceiptSafe(record);
      });
    } catch {
      // 落失败回执不能掩盖原始业务错误。
    }
  }
  async function performRefresh(operationId, record, requestInput = null) {
    if (!refreshCallback) {
      return {
        refresh: { required: false, ok: true, attempts: 0, refreshedAt: null },
        error: null, persistedStatus: 'committed',
      };
    }
    const prevEffect = await receipts.readEffectRaw(operationId).catch(() => null);
    const attempts = Number.isInteger(prevEffect?.attempts) ? prevEffect.attempts + 1 : 1;
    const startedAt = timestamp();
    try {
      await receipts.putEffect(operationId, { state: 'running', attempts, startedAt, updatedAt: startedAt });
    } catch (journalError) {
      const failure = serializeTxError(journalError);
      failure.code = failure.code === 'ERROR' ? 'REFRESH_JOURNAL_FAILED' : failure.code;
      return {
        refresh: { required: true, ok: false, attempts: 0, lastError: failure, refreshedAt: null },
        error: failure, persistedStatus: 'committed_refresh_failed',
      };
    }
    try {
      await refreshCallback({
        operationId, scopeId: activeScopeId, result: record.result,
        changes: record.result?.changes ?? [], resultRecord: record,
        ...(requestInput ? { request: requestInput } : {}),
      });
      const refreshedAt = timestamp();
      await receipts.putEffect(operationId, { state: 'done', attempts, refreshedAt, updatedAt: refreshedAt }).catch(() => {});
      return {
        refresh: { required: true, ok: true, attempts, refreshedAt },
        error: null, persistedStatus: 'committed',
      };
    } catch (refreshError) {
      const failure = serializeTxError(refreshError);
      if (failure.code === 'ERROR') failure.code = 'REFRESH_FAILED';
      const failedAt = timestamp();
      await receipts.putEffect(operationId, { state: 'failed', attempts, lastError: failure, failedAt, updatedAt: failedAt }).catch(() => {});
      return {
        refresh: { required: true, ok: false, attempts, lastError: failure, refreshedAt: null },
        error: failure, persistedStatus: 'committed_refresh_failed',
      };
    }
  }
  async function finalizeCommittedReceipt({
    operationId, requestHash, result, baseline = [], dependencies = [],
    existingRaw = null, replay = false, requestInput = null,
  }) {
    const at = timestamp();
    const createdAt = existingRaw?.createdAt ?? at;
    let refresh = existingRaw?.refresh ?? { required: false, ok: true, attempts: 0, refreshedAt: null };
    let error = existingRaw?.error ?? null;
    let status = existingRaw?.status === 'committed_refresh_failed' ? 'committed_refresh_failed' : 'committed';
    let responseStatus = replay ? 'unchanged' : status;
    if (replay) {
      const marker = await receipts.readEffectRaw(operationId).catch(() => null);
      if (marker) {
        const attempts = Number.isInteger(marker.attempts) ? marker.attempts : 1;
        if (marker.state === 'done') {
          refresh = { required: true, ok: true, attempts, refreshedAt: marker.refreshedAt ?? null };
          error = null;
          status = 'committed';
          responseStatus = existingRaw?.status === 'committed_refresh_failed' ? 'committed_refresh_failed' : 'unchanged';
        } else {
          const failure = marker.lastError ?? {
            code: marker.state === 'running' ? 'REFRESH_INTERRUPTED' : 'REFRESH_FAILED',
            message: marker.state === 'running'
              ? 'previous refresh outcome is unknown after interruption; automatic refresh was not repeated'
              : 'previous projection refresh failed',
          };
          refresh = { required: true, ok: false, attempts, lastError: failure, refreshedAt: null };
          error = failure;
          status = 'committed_refresh_failed';
          responseStatus = 'committed_refresh_failed';
        }
      } else if (existingRaw?.status === 'committed_refresh_failed') {
        // 已有回执明确记载“已提交但刷新失败”：重放绝不能自动再次刷新，
        // 只能由显式补刷新入口再试。
        refresh = existingRaw.refresh ?? { required: true, ok: false, attempts: 1, refreshedAt: null };
        error = existingRaw.error ?? null;
        status = 'committed_refresh_failed';
        responseStatus = 'committed_refresh_failed';
      } else if (refreshCallback) {
        const outcome = await performRefresh(operationId, { operationId, scopeId: activeScopeId, result }, requestInput);
        refresh = outcome.refresh;
        error = outcome.error;
        status = outcome.persistedStatus;
        responseStatus = status === 'committed' ? 'unchanged' : 'committed_refresh_failed';
      } else {
        refresh = { required: false, ok: true, attempts: 0, refreshedAt: null };
        error = null;
        status = 'committed';
        responseStatus = existingRaw?.status === 'committed_refresh_failed' ? 'committed_refresh_failed' : 'unchanged';
      }
    } else if (refreshCallback) {
      const outcome = await performRefresh(operationId, { operationId, scopeId: activeScopeId, result }, requestInput);
      refresh = outcome.refresh;
      error = outcome.error;
      status = outcome.persistedStatus;
      responseStatus = status;
    }
    const updatedAt = timestamp();
    const record = {
      version: 1, operationId, scopeId: activeScopeId, requestHash,
      status, committed: true, result, error, refresh,
      baseline: Array.isArray(baseline) ? baseline : [],
      dependencies: Array.isArray(dependencies) ? dependencies : [],
      createdAt, updatedAt,
    };
    const saved = await saveReceiptSafe(record);
    return receiptView(saved.stored, {
      status: responseStatus,
      ...(replay ? { replayed: true } : {}),
      ...(saved.ok ? {} : { receiptPersisted: false, receiptError: saved.error }),
    });
  }
  async function readReceipt(operationId, access = {}) {
    if (!receipts) return null;
    await authorizeReceiptAction('receipt.read', operationId, access);
    const record = await receipts.readRaw(operationId);
    return record ? receiptView(record) : null;
  }
  const queryReceipt = readReceipt;
  async function listReceipts(access = {}) {
    if (!receipts) return [];
    await authorizeReceiptAction('receipt.list', null, access);
    const rows = await receipts.list({ ...(access && typeof access === 'object' ? access : {}), authorize: () => true });
    return rows.map((record) => receiptView(record));
  }
  async function retryRefresh(operationId, access = {}) {
    if (!receipts) return null;
    await authorizeReceiptAction('receipt.refresh', operationId, access);
    const record = await receipts.readRaw(operationId);
    if (!record) return null;
    if (!record.committed || !record.result) return receiptView(record);
    if (record.status === 'committed' || record.refresh?.ok === true || record.status === 'unchanged') {
      return receiptView(record, { status: 'committed' });
    }
    if (!refreshCallback) {
      return receiptView(record, { status: 'committed_refresh_failed' });
    }
    const marker = await receipts.readEffectRaw(operationId).catch(() => null);
    if (marker?.state === 'done') {
      const updatedAt = timestamp();
      const completed = {
        ...record, status: 'committed', committed: true, error: null,
        refresh: { required: true, ok: true, attempts: marker.attempts ?? 1, refreshedAt: marker.refreshedAt ?? null },
        updatedAt,
      };
      const saved = await saveReceiptSafe(completed);
      return receiptView(saved.stored, saved.ok ? { status: 'committed' } : { status: 'committed', receiptPersisted: false, receiptError: saved.error });
    }
    const outcome = await performRefresh(operationId, record, null);
    const next = {
      ...record, status: outcome.persistedStatus, committed: true,
      error: outcome.error, refresh: outcome.refresh, updatedAt: timestamp(),
    };
    const saved = await saveReceiptSafe(next);
    return receiptView(saved.stored, saved.ok ? {} : { receiptPersisted: false, receiptError: saved.error });
  }
  const retryReceiptRefresh = retryRefresh;
  async function validateProtectedBaseline({ input, rawChanges, changes, operationId }) {
    const editor = normalizeTxEditor(input.editor);
    const baselines = [];
    const dependencies = [];
    for (let i = 0; i < changes.length; i += 1) {
      const c = changes[i];
      const raw = rawChanges[i] ?? {};
      const kind = c.kind;
      const key = kind === 'topic' ? c.key : null;
      const target = kind === 'core' ? 'core' : `topic:${key}`;
      const rawMeta = raw.editBaseline ?? (Array.isArray(input.editBaseline) ? input.editBaseline[i] : input.editBaseline) ?? null;
      const meta = rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta : null;
      const source = meta?.source === 'session' || meta?.source === 'tracker' ? 'session' : 'explicit';
      const explicitExpected = c.expectedRevision;
      let baseRaw;
      let baselineRecord;
      if (source === 'session') {
        const actor = meta?.actor ?? editor?.actor ?? null;
        const sessionId = meta?.sessionId ?? editor?.sessionId ?? null;
        const wantedTarget = meta?.target ?? target;
        if (wantedTarget !== target) {
          throw attachConflictInfo(txError('REVISION_CONFLICT', 'edit baseline target does not match change target', {
            operationId, target, baselineTarget: wantedTarget, reason: 'baseline-target-mismatch',
          }), { baseline: meta, dependencies: [], currentRevision: null });
        }
        const entry = baselineTracker ? baselineTracker.getEntry({ actor, sessionId, scopeId: activeScopeId, target }) : null;
        if (!entry) {
          throw txError('BASELINE_REQUIRED', `missing edit baseline for ${target}: trusted read/injection snapshot is required before writing`, {
            operationId, target, actor, sessionId, scopeId: activeScopeId, reason: 'missing-edit-baseline',
          });
        }
        baselineRecord = { source: 'session', ...publicBaseline(entry.meta, target) };
        baseRaw = rawRevisionFromVisible(entry.meta.baseRevision, kind, key);
        if (explicitExpected !== baseRaw) {
          const error = attachConflictInfo(txError('REVISION_CONFLICT', `change expectedRevision does not match captured edit baseline for ${target}`, {
            operationId, target, baseline: baselineRecord, dependencies: [], currentRevision: null,
            expectedRevision: explicitExpected, baseRevision: baseRaw, reason: 'baseline-revision-mismatch',
          }), { baseline: baselineRecord, dependencies: [], currentRevision: null });
          throw error;
        }
      } else {
        baseRaw = explicitExpected;
        if (meta && meta.source === 'explicit') {
          const metaRaw = rawRevisionFromVisible(meta.baseRevision, kind, key);
          if (metaRaw !== explicitExpected) {
            throw attachConflictInfo(txError('REVISION_CONFLICT', `explicit baseline revision does not match change expectedRevision for ${target}`, {
              operationId, target, baseline: publicBaseline(meta, target), dependencies: [],
              expectedRevision: explicitExpected, baseRevision: metaRaw, reason: 'baseline-revision-mismatch',
            }), { baseline: publicBaseline(meta, target), dependencies: [], currentRevision: null });
          }
          baselineRecord = { source: 'explicit', ...publicBaseline(meta, target) };
        } else {
          baselineRecord = {
            source: 'explicit', actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null,
            scopeId: activeScopeId, target, kind, key, baseRevision: explicitExpected,
            baseDigest: null, capturedAt: null,
          };
        }
      }
      let item = null;
      if (kind === 'core') item = await store.readCore();
      else {
        try { item = await store.readTopic(key); }
        catch (error) { if (error?.code === 'NOT_FOUND') item = null; else throw error; }
      }
      const itemRevision = item?.revision ?? null;
      const itemScope = item?.scopeId ?? activeScopeId;
      const currentRaw = itemScope === activeScopeId ? itemRevision : null;
      const dependency = {
        target, kind, key, baseRevision: baseRaw, currentRevision: currentRaw,
        changed: baseRaw !== currentRaw, baseDigest: baselineRecord.baseDigest ?? null,
      };
      dependencies.push(dependency);
      baselines.push(baselineRecord);
      if (baseRaw !== currentRaw) {
        const error = attachConflictInfo(txError('REVISION_CONFLICT',
          `edit baseline for ${target} is stale: base revision differs from current version; refusing blind overwrite (re-read or merge required)`, {
            operationId, target, baseline: baselineRecord, dependencies: dependencies.slice(),
            currentRevision: currentRaw, actualRevision: currentRaw,
            expectedRevision: baseRaw, baseRevision: baseRaw, reason: 'stale-edit-baseline',
          }), { baseline: baselineRecord, dependencies: dependencies.slice(), currentRevision: currentRaw });
        error.dependencies = dependencies.slice();
        error.baseline = baselineRecord;
        error.currentRevision = currentRaw;
        error.actualRevision = currentRaw;
        throw error;
      }
    }
    return { baselines, dependencies };
  }
  function captureBaselineInternal({ editor, kind, key = null, baseRevision = null, text = '', meta = null }) {
    if (!txEnabled || !baselineTracker || !editor) return null;
    const ed = normalizeTxEditor(editor);
    if (!ed) return null;
    return baselineTracker.capture({
      actor: ed.actor ?? null, sessionId: ed.sessionId ?? null, scopeId: activeScopeId,
      kind, key, baseRevision: baseRevision ?? null, text: text ?? '',
      ...(meta && typeof meta === 'object' && !Array.isArray(meta) ? { meta } : {}),
    });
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
  async function readCore(editor = null) {
    return store.withLock(async () => {
      const s = await store.snapshot();
      const view = { ...s.core, revision: tokenFor('core', s.core, s.generation, timestamp()) };
      if (txEnabled && editor) {
        captureBaselineInternal({ editor, kind: 'core', baseRevision: view.revision, text: s.core.text ?? '' });
      }
      return view;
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
  async function readIndexSnapshot(editor = null) {
    const s = await store.snapshot({ includeGroups: true });
    const at = timestamp();
    const topics = s.topics.map(t => ({ ...t, revision: tokenFor('topic', t, s.generation, at) }));
    if (txEnabled && editor) {
      captureBaselineInternal({ editor, kind: 'core', baseRevision: tokenFor('core', s.core, s.generation, at), text: s.core.text });
      for (const t of topics) {
        captureBaselineInternal({ editor, kind: 'topic', key: t.key, baseRevision: t.revision, text: t.body ?? '',
          meta: { title: t.title, summary: t.summary, group: Array.isArray(t.group) ? t.group : [] } });
      }
    }
    return { activeScopeId, signature: indexSignature(s), groups: s.groups, groupsRevision: s.groupsRevision,
      coreText: s.core.text, projection: project(s),
      topicRevisions: Object.fromEntries(s.topics.map(t => [t.key, t.revision])),
      topics };
  }
  async function readCoreView(options = {}, editorOverride = null) {
    // 0.7-03：支持 readCoreView(editor) / readCoreView({editor}) / readCoreView({includeDirectory}, editor)。
    const rawOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const looksLikeEditor = !('includeDirectory' in rawOptions) && !('editor' in rawOptions)
      && (typeof rawOptions.actor === 'string' || typeof rawOptions.sessionId === 'string');
    const includeDirectory = !looksLikeEditor && rawOptions.includeDirectory === true;
    const editor = editorOverride ?? rawOptions.editor ?? (looksLikeEditor ? rawOptions : null);
    return store.withLock(async () => {
      const s = await store.snapshot({ includeGroups: true });
      const projection = project(s);
      const { text: rendered, diagnostics } = projection;
      const view = {
        text: rendered, ...(diagnostics.length ? { indexDiagnostics: diagnostics } : {}),
        ...(includeDirectory ? { directorySnapshot: { projection,
          activeScopeId, signature: indexSignature(s), coreText: s.core.text, groups: s.groups, groupsRevision: s.groupsRevision, topics: s.topics,
          topicRevisions: Object.fromEntries(s.topics.map(t => [t.key, t.revision])),
        } } : {}),
        body: s.core.text,
        revision: tokenFor('core', s.core, s.generation, timestamp(), hash(rendered)), scopeId: s.core.scopeId,
      };
      if (txEnabled && editor) {
        captureBaselineInternal({ editor, kind: 'core', baseRevision: view.revision, text: view.body });
        if (includeDirectory) {
          const issuedAt = timestamp();
          for (const item of s.topics) {
            captureBaselineInternal({
              editor, kind: 'topic', key: item.key,
              baseRevision: tokenFor('topic', item, s.generation, issuedAt),
              text: item.body ?? '',
              meta: { title: item.title, summary: item.summary, group: Array.isArray(item.group) ? item.group : [] },
            });
          }
        }
      }
      return view;
    });
  }
  async function readTopic(key, editor = null) {
    validateKey(key);
    return store.withLock(async () => {
      const s = await store.snapshot();
      const item = await store.readTopic(key);
      const view = { ...item,
        // 0.5 A 线：保留策略两字段透出（store 读路径已补缺省值，?? 只兜旧快照形状）。
        retention: item.retention ?? DEFAULT_RETENTION,
        archiveOrigin: item.archiveOrigin ?? DEFAULT_ARCHIVE_ORIGIN,
        revision: tokenFor('topic', item, s.generation, timestamp()) };
      if (txEnabled && editor) {
        captureBaselineInternal({ editor, kind: 'topic', key: item.key, baseRevision: view.revision, text: item.body ?? '',
          meta: { title: item.title, summary: item.summary, group: Array.isArray(item.group) ? item.group : [] } });
      }
      return view;
    });
  }
  async function listTopics(editor = null) {
    return store.withLock(async () => {
      const s = await store.snapshot(); const at = timestamp();
      // 归档标记供面板第二批接线（L3 页归档徽章/排序）使用：
      // archived 布尔 + 原始 archivedAt（缺省 = 未归档，字段省略）。
      // 0.5 A 线：retention/archiveOrigin 透出（B 线 memory_read 组目录按成员
      // 目录消费 retention 字段；store 读路径已补缺省值，?? 只兜旧快照形状）。
      const rows = s.topics.map(item => ({ ...item,
        archived: typeof item.archivedAt === 'string' && item.archivedAt.length > 0,
        retention: item.retention ?? DEFAULT_RETENTION,
        archiveOrigin: item.archiveOrigin ?? DEFAULT_ARCHIVE_ORIGIN,
        revision: tokenFor('topic', item, s.generation, at) }));
      if (txEnabled && editor) {
        for (const row of rows) {
          captureBaselineInternal({ editor, kind: 'topic', key: row.key, baseRevision: row.revision, text: row.body ?? '',
            meta: { title: row.title, summary: row.summary, group: Array.isArray(row.group) ? row.group : [] } });
        }
      }
      return rows;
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
  async function readPersona(editor = null) {
    const persona = personaAdapter ? await personaAdapter.read() : { name: null, text: null };
    if (txEnabled && editor) {
      captureBaselineInternal({ editor, kind: 'persona', baseRevision: persona?.revision ?? null, text: persona?.text ?? '' });
    }
    return persona;
  }
  // 只接受宿主取自本次提交回执的变更。不能把读回时已经被其他会话改过的版本
  // 当成本会话看过的正文，也不能用存储层的裸哈希替代带来源和元数据的读令牌。
  async function captureCommittedBaseline(editor, change) {
    if (!editor || !baselineTracker || !change?.afterRevision) return null;
    const { kind, key = null, afterRevision } = change;
    if (kind === 'persona') {
      const card = await readPersona();
      if (card?.revision !== afterRevision) return null;
      return captureBaselineInternal({ editor, kind, baseRevision: card.revision, text: card.text });
    }
    if (kind !== 'topic' && kind !== 'core') return null;
    const view = kind === 'topic' ? await readTopic(key) : await readCoreView();
    if (rawRevisionFromVisible(view.revision, kind, key) !== afterRevision) return null;
    return captureBaselineInternal({ editor, kind, key, baseRevision: view.revision, text: view.body,
      meta: kind === 'topic' ? { title: view.title, summary: view.summary, group: view.group ?? [] } : null });
  }
  function captureEditBaseline(args = {}) {
    if (!txEnabled || !baselineTracker) return null;
    const { editor, kind, key = null, baseRevision = null, text = '', meta = null } = args && typeof args === 'object' ? args : {};
    return captureBaselineInternal({ editor, kind, key, baseRevision, text, meta });
  }
  async function mutateMemoryProtected({ input, tokens, changes, beforeCommit, requestHash }) {
    const operationId = input.operationId;
    const rawChanges = Array.isArray(input.changes) ? input.changes : [];
    const editor = normalizeTxEditor(input.editor);
    const accessBase = { editor, actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null };
    const existingEarly = await receipts.readRaw(operationId).catch(() => null);
    if (existingEarly && existingEarly.requestHash === requestHash && isCommittedReceiptStatus(existingEarly.status)) {
      await store.withLock(async () => {
        if (beforeCommit) await beforeCommit();
        await authorizeReceiptAction('receipt.replay', operationId, accessBase);
      });
      const replayStatus = existingEarly.status === 'committed_refresh_failed' ? 'committed_refresh_failed' : 'unchanged';
      return receiptView(existingEarly, { status: replayStatus, replayed: true });
    }
    let baselineList = [];
    let depsList = [];
    let result = null;
    let replayDetected = false;
    try {
      result = await store.withLock(async () => {
        // 受保护路径：锁内先复核实时授权（包括重放/重复请求），再碰回执或磁盘。
        if (beforeCommit) await beforeCommit();
        const existing = await receipts.readRaw(operationId);
        if (existing) {
          // 任何已有回执的命中都必须先复核实时重放授权；撤权后不得返回结果或泄漏存在性。
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
          if (existing.requestHash !== requestHash) {
            throw txError('REVISION_CONFLICT', `operationId "${operationId}" already exists with a different payload`, {
              operationId, reason: 'operation-id-payload-mismatch', recordedStatus: existing.status ?? null,
            });
          }
          if (isCommittedReceiptStatus(existing.status)) {
            replayDetected = true;
            return existing.result;
          }
        }
        let priorJournal = null;
        try { priorJournal = await readJournal(store.rootReal, operationId); } catch { priorJournal = null; }
        const priorCommitted = priorJournal && !priorJournal.corrupted && priorJournal.phase === 'committed';
        // 事务模式不以 token 的整库 generation 当乐观锁：无关对象提交只推进 generation，
        // 目标依赖由 validateProtectedBaseline 的逐目标版本比较与 store CAS 复核。
        const expectedGeneration = input.expectedGeneration ?? undefined;
        const checkIndex = input.expectedIndexSignature === undefined ? undefined : snapshot => {
          if (indexSignature(snapshot) !== input.expectedIndexSignature) fail('REVISION_CONFLICT', '目录已变更，请重新预览');
        };
        const commitArgs = {
          operationId, expectedGeneration,
          ...(input.approvalDigest !== undefined ? { approvalDigest: input.approvalDigest } : {}),
          ...(input.approvedAt !== undefined ? { approvedAt: input.approvedAt } : {}),
          changes,
          ...(input.groups !== undefined ? { groups: input.groups } : {}),
        };
        if (priorCommitted) {
          // 回执丢失后的重放：只复核实时授权与 journal 载荷；已生效的 CAS 前提不再要求。
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
          const replayResult = await store.commit(commitArgs, checkIndex);
          replayDetected = true;
          return scopedReceipt(replayResult);
        }
        const validation = await validateProtectedBaseline({ input, rawChanges, changes, operationId });
        baselineList = validation.baselines;
        depsList = validation.dependencies;
        try {
          const committed = await guards.run(async () => {}, () => store.commit(commitArgs, checkIndex));
          return scopedReceipt(committed);
        } catch (error) {
          if (error?.code === 'REVISION_CONFLICT') {
            const lastBaseline = baselineList.at(-1) ?? null;
            let currentRaw = error.details?.currentRevision ?? error.details?.actualRevision ?? error.currentRevision ?? null;
            let deps = Array.isArray(error.details?.dependencies) ? error.details.dependencies.slice() : null;
            try {
              if (changes.length > 0) {
                const ch = changes[changes.length - 1];
                let item = null;
                if (ch.kind === 'core') item = await store.readCore();
                else { try { item = await store.readTopic(ch.key); } catch { item = null; } }
                const latest = (item?.scopeId ?? activeScopeId) === activeScopeId ? (item?.revision ?? null) : null;
                currentRaw = latest;
                if (deps && deps.length > 0) {
                  deps = deps.map((dep, idx) => idx === deps.length - 1 ? { ...dep, currentRevision: latest, changed: dep.baseRevision !== latest } : dep);
                } else if (depsList.length > 0) {
                  deps = depsList.map((dep, idx) => idx === depsList.length - 1 ? { ...dep, currentRevision: latest, changed: dep.baseRevision !== latest } : dep);
                }
              }
            } catch { /* 诊断补充不得掩盖原始冲突 */ }
            attachConflictInfo(error, {
              baseline: error.details?.baseline ?? error.baseline ?? lastBaseline,
              dependencies: deps ?? (depsList.length ? depsList.slice() : []),
              currentRevision: currentRaw,
              actualRevision: error.details?.actualRevision ?? error.actualRevision ?? currentRaw,
            });
            if (error.currentRevision === undefined) error.currentRevision = currentRaw;
            if (error.actualRevision === undefined) error.actualRevision = currentRaw;
          }
          throw error;
        }
      });
    } catch (error) {
      const status = error?.code === 'REVISION_CONFLICT' ? 'conflict' : 'rejected';
      await recordFailureReceipt({
        operationId, requestHash, status, error,
        baseline: error?.details?.baseline ? [error.details.baseline] : baselineList,
        dependencies: error?.details?.dependencies ?? depsList,
      });
      throw error;
    }
    const existingAfter = existingEarly ?? await receipts.readRaw(operationId).catch(() => null);
    return finalizeCommittedReceipt({
      operationId, requestHash, result, baseline: baselineList, dependencies: depsList,
      existingRaw: existingAfter, replay: replayDetected, requestInput: input,
    });
  }

  async function mutatePersonaProtected({ input, beforeCommit, requestHash, personaChange }) {
    const operationId = input.operationId;
    const editor = normalizeTxEditor(input.editor);
    const accessBase = { editor, actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null };
    const existingEarly = await receipts.readRaw(operationId).catch(() => null);
    let baselineList = [];
    let depsList = [];
    let adapterMode = null;
    let result;
    try {
      result = await personaAdapter.commit(input, {
        beforeCommit: async (ctx) => {
          const event = ctx && typeof ctx === 'object' ? ctx : {};
          const mode = event.mode === 'replay' ? 'replay' : 'commit';
          if (beforeCommit) await beforeCommit({ ...event, mode });
          adapterMode = mode;
          if (mode === 'replay') {
            await authorizeReceiptAction('receipt.replay', operationId, accessBase);
            return;
          }
          const rawMeta = input.editBaseline ?? null;
          const meta = rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta : null;
          const source = meta?.source === 'session' || meta?.source === 'tracker' ? 'session' : 'explicit';
          const expectedRaw = personaChange.expectedRevision;
          let currentRaw;
          if (event.current && Object.hasOwn(event.current, 'hash')) currentRaw = event.current.hash ?? null;
          else {
            try { currentRaw = (await personaAdapter.read())?.revision ?? null; }
            catch { currentRaw = expectedRaw; }
          }
          let baselineRecord;
          let baseRaw = expectedRaw;
          if (source === 'session') {
            const actor = meta?.actor ?? editor?.actor ?? null;
            const sessionId = meta?.sessionId ?? editor?.sessionId ?? null;
            const entry = baselineTracker ? baselineTracker.getEntry({ actor, sessionId, scopeId: activeScopeId, target: 'persona' }) : null;
            if (!entry) {
              throw txError('BASELINE_REQUIRED', 'missing edit baseline for persona: trusted read/injection snapshot is required before writing', {
                operationId, target: 'persona', actor, sessionId, scopeId: activeScopeId, reason: 'missing-edit-baseline',
              });
            }
            baselineRecord = { source: 'session', ...publicBaseline(entry.meta, 'persona') };
            baseRaw = rawRevisionFromVisible(entry.meta.baseRevision, 'persona', null);
            if (expectedRaw !== baseRaw) {
              throw txError('REVISION_CONFLICT', 'persona change expectedRevision does not match captured edit baseline', {
                operationId, target: 'persona', baseline: baselineRecord, dependencies: [],
                expectedRevision: expectedRaw, baseRevision: baseRaw, reason: 'baseline-revision-mismatch',
              });
            }
          } else if (meta && meta.source === 'explicit') {
            const metaRaw = rawRevisionFromVisible(meta.baseRevision, 'persona', null);
            if (metaRaw !== expectedRaw) {
              throw txError('REVISION_CONFLICT', 'explicit persona baseline revision does not match change expectedRevision', {
                operationId, target: 'persona', baseline: publicBaseline(meta, 'persona'), dependencies: [],
                expectedRevision: expectedRaw, baseRevision: metaRaw, reason: 'baseline-revision-mismatch',
              });
            }
            baselineRecord = { source: 'explicit', ...publicBaseline(meta, 'persona') };
          } else {
            baselineRecord = {
              source: 'explicit', actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null,
              scopeId: activeScopeId, target: 'persona', kind: 'persona', key: null,
              baseRevision: expectedRaw, baseDigest: null, capturedAt: null,
            };
          }
          const dependency = {
            target: 'persona', kind: 'persona', key: null,
            baseRevision: baseRaw, currentRevision: currentRaw,
            changed: baseRaw !== currentRaw, baseDigest: baselineRecord.baseDigest ?? null,
          };
          baselineList = [baselineRecord];
          depsList = [dependency];
          if (baseRaw !== currentRaw) {
            throw attachConflictInfo(txError('REVISION_CONFLICT',
              'edit baseline for persona is stale: base revision differs from current card; refusing blind overwrite', {
                operationId, target: 'persona', baseline: baselineRecord, dependencies: [dependency],
                currentRevision: currentRaw, actualRevision: currentRaw,
                expectedRevision: baseRaw, baseRevision: baseRaw, reason: 'stale-edit-baseline',
              }), { baseline: baselineRecord, dependencies: [dependency], currentRevision: currentRaw });
          }
        },
      });
    } catch (error) {
      let failure = error;
      if (failure?.code === 'INVALID_INPUT' && typeof failure.message === 'string'
        && /already used with a different persona payload/i.test(failure.message)) {
        failure = txError('REVISION_CONFLICT', 'operationId was already used with a different persona payload', {
          operationId, target: 'persona', reason: 'same-operation-different-payload',
          baseline: baselineList, dependencies: depsList,
        });
      }
      const status = failure?.code === 'REVISION_CONFLICT' ? 'conflict' : 'rejected';
      await recordFailureReceipt({
        operationId, requestHash, status, error: failure,
        baseline: failure?.details?.baseline ? [failure.details.baseline] : baselineList,
        dependencies: failure?.details?.dependencies ?? depsList,
      });
      throw failure;
    }
    const scoped = scopedReceipt(result);
    const replay = adapterMode === 'replay';
    const existingAfter = existingEarly && existingEarly.requestHash === requestHash
      ? existingEarly : await receipts.readRaw(operationId).catch(() => null);
    return finalizeCommittedReceipt({
      operationId, requestHash, result: scoped, baseline: baselineList, dependencies: depsList,
      existingRaw: existingAfter, replay, requestInput: input,
    });
  }

  async function mutate(request, beforeCommit) {
    record(request, 'request'); noScope(request);
    if (!Array.isArray(request.changes) || (!request.changes.length && request.groups === undefined)) fail('INVALID_INPUT', 'changes must be nonempty without groups');
    const input = structuredClone(request); // freeze identity across awaits/caller mutation
    if (txEnabled) {
      const opId = input.operationId;
      if (typeof opId !== 'string' || opId.length === 0 || !opId.isWellFormed()) {
        fail('INVALID_INPUT', 'operationId must be a non-empty string');
      }
    }
    for (const c of input.changes) { record(c, 'change'); noScope(c); }
    // 工具重试时，追加正文、日期和读令牌会随基准推进而改变。只从可信宿主
    // 获取原始调用，按会话、工具和完整参数识别重试，复用原有持久回执和授权检查。
    const intent = txEnabled ? getToolIntent?.() : null;
    const intentHash = intent ? hash(stable({ scopeId: activeScopeId, createdByHost, intent })) : null;
    const personas = input.changes.filter(c => c.kind === 'persona');
    if (personas.length) {
      if (!personaAdapter) fail('UNSUPPORTED', 'soul_update requires an explicit independent personaAdapter');
      if (input.changes.length !== 1) fail('UNSUPPORTED', 'persona and memory cannot form a cross-adapter atomic batch');
      // P2#12b（0.5-1A）：groups 变更走 store 提交协议，persona 走独立 adapter——
      // 同批会把 groups 静默丢弃，显式拒绝（防静默丢数据，groups 通路自身防线）。
      if (input.groups !== undefined) fail('INVALID_INPUT', 'persona changes cannot carry a groups field');
      const c = personas[0]; text(c.text, 'persona text');
      if (!('expectedRevision' in c)) {
        if (txEnabled) throw txError('BASELINE_REQUIRED', 'persona change requires explicit expectedRevision or a captured edit baseline', {
          operationId: input.operationId, target: 'persona', reason: 'missing-expected-revision',
        });
        fail('INVALID_INPUT', 'expectedRevision is required');
      }
      if (!c.text.length || c.text.length > validated.persona.maxChars) fail('INVALID_INPUT', 'persona length outside configured limit');
      if (txEnabled) {
        const requestHash = intentHash ?? hash(stable({ scopeId: activeScopeId, kind: 'persona', text: c.text, expectedRevision: c.expectedRevision }));
        if (conflictEnabled) return mutatePersonaWithConflict({ input, beforeCommit, requestHash, personaChange: c });
        return mutatePersonaProtected({ input, beforeCommit, requestHash, personaChange: c });
      }
      // 0.7-02 工程债：即便未启用事务模式，锁内 beforeCommit（expectedEpoch / 授权复核）
      // 也必须透传到 persona adapter，在它取得自身文件锁之后、任何重放返回或落盘之前执行。
      if (typeof beforeCommit === 'function') {
        return personaAdapter.commit(input, {
          beforeCommit: async (ctx) => { await beforeCommit(ctx); },
        });
      }
      return personaAdapter.commit(input);
    }
    // All normalization is deterministic from the caller request/token. In particular,
    // no fresh now()/generation is introduced on a retry of the same operationId.

    const tokens = [];
    const changes = input.changes.map((c, index) => {
      if (!['core', 'topic'].includes(c.kind)) fail('INVALID_INPUT', 'unsupported change kind');
      if (!('expectedRevision' in c)) {
        if (txEnabled) throw txError('BASELINE_REQUIRED', `changes[${index}] requires explicit expectedRevision or a captured edit baseline`, {
          operationId: input.operationId, target: c.kind === 'core' ? 'core' : `topic:${c.key ?? ''}`,
          kind: c.kind, key: c.kind === 'topic' ? (c.key ?? null) : null, reason: 'missing-expected-revision',
        });
        fail('INVALID_INPUT', 'expectedRevision is required');
      }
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
      // retention/archiveOrigin（保留策略）；0.7 扩 groupLocked/visibility/extra。
      if (Object.keys(c.topic).some(k => !['title', 'summary', 'updated', 'archivedAt', 'group', 'pinned', 'indexVisibility', 'groupLocked', 'visibility', 'extra', 'retention', 'archiveOrigin'].includes(k))) {
        fail('INVALID_INPUT', 'topic metadata accepts title/summary/updated/archivedAt/group/pinned/indexVisibility/groupLocked/visibility/extra/retention/archiveOrigin only');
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
      if (c.topic.groupLocked !== undefined && typeof c.topic.groupLocked !== 'boolean') {
        fail('INVALID_INPUT', 'invalid topic.groupLocked');
      }
      const explicitVisibility = c.topic.visibility !== undefined ? c.topic.visibility : c.visibility;
      if (explicitVisibility !== undefined && explicitVisibility !== null && !['public', 'private'].includes(explicitVisibility)) {
        fail('INVALID_INPUT', 'topic.visibility must be "public" or "private" when present');
      }
      if (c.topic.extra !== undefined) {
        if (!c.topic.extra || typeof c.topic.extra !== 'object' || Array.isArray(c.topic.extra)) {
          fail('INVALID_INPUT', 'topic.extra must be a plain object of strings when present');
        }
        for (const [k, v] of Object.entries(c.topic.extra)) {
          if (typeof v !== 'string') fail('INVALID_INPUT', `topic.extra.${k} must be a string`);
        }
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
      if (c.topic.extra && typeof c.topic.extra === 'object') {
        for (const [k, v] of Object.entries(c.topic.extra)) {
          if (v.length > 0) extra[k] = v;
        }
      }
      if (isTopicCreate && c.createdIn) {
        extra.createdIn = text(c.createdIn, 'source session');
        extra.createdOn = c.topic.updated;
        extra.createdByHost = createdByHost;
      } else if (token?.meta) {
        for (const key of ['createdIn', 'createdOn', 'createdByHost']) {
          if (token.meta[key] !== undefined && extra[key] === undefined) extra[key] = token.meta[key];
        }
      }
      if (c.topic.archivedAt && c.topic.archivedAt !== token?.meta.archivedAt) {
        extra.archiveRecord = c.topic.archivedAt;
      } else if (c.topic.archivedAt !== null && token?.meta.archiveRecord && extra.archiveRecord === undefined) {
        extra.archiveRecord = token.meta.archiveRecord;
      }
      // 0.7 visibility 透传与继承语义：显式 'public' 写入 extra.visibility='public'；
      // 显式 'private' 或 null 清除；未指定时保留显式 extra.visibility 或继承 token.meta.visibility。
      if (explicitVisibility === 'public') {
        extra.visibility = 'public';
      } else if (explicitVisibility === 'private' || explicitVisibility === null) {
        delete extra.visibility;
      } else if (extra.visibility === undefined && token?.meta.visibility === 'public') {
        extra.visibility = 'public';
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
        groupLocked: c.topic.groupLocked !== undefined ? c.topic.groupLocked : token?.meta.groupLocked,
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
    if (txEnabled) {
      const requestHash = intentHash ?? hash(stable({
        scopeId: activeScopeId,
        ...(input.expectedGeneration !== undefined && input.expectedGeneration !== null ? { expectedGeneration: input.expectedGeneration } : {}),
        ...(input.approvalDigest !== undefined ? { approvalDigest: input.approvalDigest } : {}),
        ...(input.approvedAt !== undefined ? { approvedAt: input.approvedAt } : {}),
        changes,
        ...(input.groups !== undefined ? { groups: input.groups } : {}),
      }));
      if (conflictEnabled) {
        if (changes.length === 1 && input.groups === undefined && changes[0].indexPatch === undefined) {
          return mutateMemoryWithConflict({ input, rawChanges: input.changes, tokens, changes, beforeCommit, requestHash });
        }
        const legacyResult = await mutateMemoryProtected({ input, tokens, changes, beforeCommit, requestHash });
        return legacyResult && legacyResult.committed === true && legacyResult.mergeAttempts === undefined
          ? { ...legacyResult, mergeAttempts: 0, autoRetries: 0, conflictStatus: 'none' }
          : legacyResult;
      }
      return mutateMemoryProtected({ input, tokens, changes, beforeCommit, requestHash });
    }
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
  function isDirectResultRecord(record) {
    return Boolean(record && record.committed === false && record.result && typeof record.result === 'object'
      && typeof record.result.conflictStatus === 'string');
  }
  function directReplayView(record) {
    const replayResult = { ...record.result, replayed: true };
    return receiptView({ ...record, result: replayResult }, { status: record.result?.status ?? record.status, replayed: true });
  }
  async function persistDirectResult({ operationId, requestHash, receiptStatus, result, baseline = [], dependencies = [] }) {
    // 与已提交回执共用根锁复核：绝不在另一提交写回执后盲目覆盖；读旧回执与落盘同锁。
    return store.withLock(async () => {
      const at = timestamp();
      const existingRaw = await receipts.readRaw(operationId).catch(() => null);
      if (existingRaw && isCommittedReceiptStatus(existingRaw.status) && existingRaw.committed === true) {
        return receiptView(existingRaw, { replayed: true });
      }
      const record = {
        version: 1, operationId, scopeId: activeScopeId, requestHash,
        status: receiptStatus, committed: false, result, error: null,
        refresh: { required: false, ok: true, attempts: 0, refreshedAt: null },
        baseline: Array.isArray(baseline) ? baseline : [],
        dependencies: Array.isArray(dependencies) ? dependencies : [],
        createdAt: existingRaw?.createdAt ?? at, updatedAt: at,
      };
      const saved = await saveReceiptSafe(record);
      return receiptView(saved.stored, saved.ok ? { status: result.status } : { status: result.status, receiptPersisted: false, receiptError: saved.error });
    });
  }
  function findTrustedBaseText({ error, kind, key, target, editor, baselineList = [], depsList = [] }) {
    if (!baselineTracker) return null;
    const details = error?.details && typeof error.details === 'object' ? error.details : {};
    const baselineRecord = details.baseline ?? error?.baseline ?? baselineList[baselineList.length - 1] ?? null;
    const dep = Array.isArray(details.dependencies) && details.dependencies.length ? details.dependencies[0]
      : (Array.isArray(depsList) && depsList.length ? depsList[0] : null);
    let baseRaw;
    if (dep && 'baseRevision' in dep) baseRaw = dep.baseRevision;
    else if ('baseRevision' in details) baseRaw = details.baseRevision;
    else if (baselineRecord && 'baseRevision' in baselineRecord && baselineRecord.baseRevision !== null && baselineRecord.baseRevision !== undefined) {
      try { baseRaw = rawRevisionFromVisible(baselineRecord.baseRevision, kind, key); } catch { return null; }
    } else return null;
    if (typeof baseRaw !== 'string') return null;
    const actor = baselineRecord?.actor ?? editor?.actor ?? null;
    const sessionId = baselineRecord?.sessionId ?? editor?.sessionId ?? null;
    const entry = baselineTracker.getEntry({ actor, sessionId, scopeId: activeScopeId, target });
    if (!entry || typeof entry.content !== 'string') return null;
    let entryRaw;
    try { entryRaw = rawRevisionFromVisible(entry.meta.baseRevision, kind, key); } catch { return null; }
    if (entryRaw !== baseRaw) return null;
    return {
      baseText: entry.content,
      baseMeta: entry.meta.meta && typeof entry.meta.meta === 'object' ? entry.meta.meta : null,
      baselineRecord, baseRaw,
    };
  }
  function isMergeableRevisionConflict(error) {
    const d = error?.details;
    if (!d || typeof d !== 'object') return error?.reason === 'stale-edit-baseline';
    if (d.reason === 'stale-edit-baseline') return true;
    if (d.reason === 'baseline-revision-mismatch') return false;
    if (d.reason === 'operation-id-payload-mismatch' || d.reason === 'same-operation-different-payload') return false;
    if ('expectedRevision' in d || 'actualRevision' in d) return !('expectedGeneration' in d) && !('currentGeneration' in d);
    return false;
  }
  async function enrichMemoryConflictError(error, changes, baselineList = [], depsList = []) {
    if (error?.code !== 'REVISION_CONFLICT') return error;
    const lastBaseline = baselineList[baselineList.length - 1] ?? null;
    let currentRaw = error.details?.currentRevision ?? error.details?.actualRevision ?? error.currentRevision ?? null;
    let deps = Array.isArray(error.details?.dependencies) ? error.details.dependencies.slice() : null;
    try {
      if (changes.length > 0) {
        const ch = changes[changes.length - 1];
        let item = null;
        if (ch.kind === 'core') item = await store.readCore();
        else { try { item = await store.readTopic(ch.key); } catch { item = null; } }
        const latest = (item?.scopeId ?? activeScopeId) === activeScopeId ? (item?.revision ?? null) : null;
        currentRaw = latest;
        if (deps && deps.length > 0) deps = deps.map((dep, idx) => idx === deps.length - 1 ? { ...dep, currentRevision: latest, changed: dep.baseRevision !== latest } : dep);
        else if (depsList.length > 0) deps = depsList.map((dep, idx) => idx === depsList.length - 1 ? { ...dep, currentRevision: latest, changed: dep.baseRevision !== latest } : dep);
      }
    } catch { /* diagnostics must not mask original conflict */ }
    attachConflictInfo(error, {
      baseline: error.details?.baseline ?? error.baseline ?? lastBaseline,
      dependencies: deps ?? (depsList.length ? depsList.slice() : []),
      currentRevision: currentRaw,
      actualRevision: error.details?.actualRevision ?? error.actualRevision ?? currentRaw,
    });
    if (error.currentRevision === undefined) error.currentRevision = currentRaw;
    if (error.actualRevision === undefined) error.actualRevision = currentRaw;
    return error;
  }
  async function readLatestMemoryItem(kind, key) {
    if (kind === 'core') return store.readCore();
    try { return await store.readTopic(key); } catch (error) { if (error?.code === 'NOT_FOUND') return null; throw error; }
  }
  function buildMergedTopicChange({ item, merged, group, rawTopic, pendingTopic, expectedRevision, key }) {
    const r = rawTopic && typeof rawTopic === 'object' ? rawTopic : {};
    const p = pendingTopic && typeof pendingTopic === 'object' ? pendingTopic : {};
    const extra = {};
    for (const field of ['createdIn', 'createdOn', 'createdByHost', 'archiveRecord', 'visibility']) {
      if (typeof item?.[field] === 'string' && item[field].length) extra[field] = item[field];
    }
    if (p.extra && typeof p.extra === 'object') {
      for (const [k, v] of Object.entries(p.extra)) {
        if (typeof v === 'string' && v.length && extra[k] === undefined) extra[k] = v;
      }
    }
    if (r.visibility === 'public') extra.visibility = 'public';
    else if (r.visibility === 'private' || r.visibility === null) delete extra.visibility;
    const title = r.title !== undefined ? p.title : (typeof item.title === 'string' ? item.title : (p.title ?? ''));
    const summary = r.summary !== undefined ? p.summary : (typeof item.summary === 'string' ? item.summary : (p.summary ?? ''));
    const updated = r.updated !== undefined ? p.updated : (typeof item.updated === 'string' ? item.updated : p.updated);
    let archivedAt;
    if (r.archivedAt !== undefined) archivedAt = r.archivedAt === null ? '' : r.archivedAt;
    else if (typeof item.archivedAt === 'string') archivedAt = item.archivedAt;
    const finalGroup = Array.isArray(group) ? group : (Array.isArray(item.group) ? item.group : []);
    let pinned;
    if (r.pinned !== undefined) pinned = r.pinned === null ? false : r.pinned;
    else pinned = item.pinned === true;
    let indexVisibility;
    if (r.indexVisibility !== undefined) indexVisibility = p.indexVisibility;
    else if (typeof item.indexVisibility === 'string') indexVisibility = item.indexVisibility;
    let retention;
    if (r.retention !== undefined) retention = r.retention === null ? '' : r.retention;
    else if (typeof item.retention === 'string') retention = item.retention;
    let archiveOrigin;
    if (r.archiveOrigin !== undefined) archiveOrigin = r.archiveOrigin === null ? '' : r.archiveOrigin;
    else if (typeof item.archiveOrigin === 'string') archiveOrigin = item.archiveOrigin;
    return {
      kind: 'topic', key, expectedRevision, topic: {
        ...(Object.keys(extra).length ? { extra } : {}),
        title, summary, updated, body: merged,
        ...(archivedAt !== undefined ? { archivedAt } : {}),
        group: finalGroup,
        ...(item.groupLocked !== undefined ? { groupLocked: item.groupLocked } : {}),
        ...(indexVisibility !== undefined ? { indexVisibility } : {}),
        pinned,
        ...(retention !== undefined ? { retention } : {}),
        ...(archiveOrigin !== undefined ? { archiveOrigin } : {}),
      },
    };
  }

  async function mutateMemoryWithConflict({ input, rawChanges, tokens, changes, beforeCommit, requestHash }) {
    const operationId = input.operationId;
    const editor = normalizeTxEditor(input.editor);
    const accessBase = { editor, actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null };
    const existingEarly = await receipts.readRaw(operationId).catch(() => null);
    if (existingEarly && existingEarly.requestHash === requestHash) {
      if (isDirectResultRecord(existingEarly)) {
        await store.withLock(async () => {
          if (beforeCommit) await beforeCommit();
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
        });
        return directReplayView(existingEarly);
      }
      if (isCommittedReceiptStatus(existingEarly.status) && existingEarly.committed === true) {
        await store.withLock(async () => {
          if (beforeCommit) await beforeCommit();
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
        });
        const replayStatus = existingEarly.status === 'committed_refresh_failed' ? 'committed_refresh_failed' : 'unchanged';
        return receiptView(existingEarly, { status: replayStatus, replayed: true });
      }
    }
    const kind = changes[0].kind;
    const key = kind === 'topic' ? changes[0].key : null;
    const target = kind === 'core' ? 'core' : 'topic:' + key;
    const proposed = kind === 'core' ? changes[0].text : changes[0].topic.body;
    const rawChange = rawChanges[0] && typeof rawChanges[0] === 'object' ? rawChanges[0] : {};
    const rawTopic = rawChange.topic && typeof rawChange.topic === 'object' ? rawChange.topic : {};
    let baselineList = [];
    let depsList = [];
    let result = null;
    let replayDetected = false;
    let mergeAttempts = 0;
    let autoRetries = 0;
    try {
      const outcome = await withConflictPipelineLock(async () => {
        const existing = await receipts.readRaw(operationId).catch(() => null);
        if (existing) {
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
          if (existing.requestHash !== requestHash) {
            throw txError('REVISION_CONFLICT', 'operationId ' + JSON.stringify(operationId) + ' already exists with a different payload', { operationId, reason: 'operation-id-payload-mismatch', recordedStatus: existing.status ?? null });
          }
          if (isDirectResultRecord(existing)) return { direct: directReplayView(existing) };
          if (isCommittedReceiptStatus(existing.status) && existing.committed === true) {
            replayDetected = true;
            return { result: existing.result };
          }
        }
        let priorJournal = null;
        try { priorJournal = await readJournal(store.rootReal, operationId); } catch { priorJournal = null; }
        const priorCommitted = priorJournal && !priorJournal.corrupted && priorJournal.phase === 'committed';
        const expectedGeneration = input.expectedGeneration ?? undefined;
        const checkIndex = input.expectedIndexSignature === undefined ? undefined : snapshot => {
          if (indexSignature(snapshot) !== input.expectedIndexSignature) fail('REVISION_CONFLICT', '目录已变更，请重新预览');
        };
        const commitArgs = {
          operationId, expectedGeneration,
          ...(input.approvalDigest !== undefined ? { approvalDigest: input.approvalDigest } : {}),
          ...(input.approvedAt !== undefined ? { approvedAt: input.approvedAt } : {}),
          changes,
        };
        if (priorCommitted) {
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
          const replayResult = await store.commit(commitArgs, checkIndex);
          replayDetected = true;
          return { result: { ...scopedReceipt(replayResult), mergeAttempts: 0, autoRetries: 0, conflictStatus: 'none' } };
        }
        let initialError = null;
        try {
          const committed = await store.withLock(async () => {
            if (beforeCommit) await beforeCommit();
            const validation = await validateProtectedBaseline({ input, rawChanges, changes, operationId });
            baselineList = validation.baselines;
            depsList = validation.dependencies;
            return guards.run(async () => {}, () => store.commit(commitArgs, checkIndex));
          });
          return { result: { ...scopedReceipt(committed), mergeAttempts: 0, autoRetries: 0, conflictStatus: 'none' } };
        } catch (error) {
          initialError = error;
          if (error?.code === 'BUDGET_REJECTED') {
            const budget = error.details?.budget && typeof error.details.budget === 'object' ? error.details.budget : {};
            const directResult = { operationId, scopeId: activeScopeId, status: 'budget-exceeded', committed: false,
              conflictStatus: 'budget-exceeded', mergeAttempts: 0, autoRetries: 0, kind, target, key,
              reason: typeof budget.reason === 'string' ? budget.reason : 'budget-exceeded',
              actualChars: Number.isInteger(budget.candidateChars) ? budget.candidateChars : null,
              maxChars: validated.core.hardCapChars, merged: null, changes: [] };
            const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'rejected', result: directResult, baseline: baselineList, dependencies: depsList });
            return { direct: view };
          }
          if (!isMergeableRevisionConflict(error)) throw error;
        }
        if (!baselineList.length && initialError?.details?.baseline) baselineList = [initialError.details.baseline];
        if (!depsList.length && Array.isArray(initialError?.details?.dependencies)) depsList = initialError.details.dependencies.slice();
        const mergeContext = findTrustedBaseText({ error: initialError, kind, key, target, editor, baselineList, depsList });
        if (!mergeContext) throw await enrichMemoryConflictError(initialError, changes, baselineList, depsList);
        let lastError = initialError;
        for (;;) {
          mergeAttempts += 1;
          let item;
          try { item = await readLatestMemoryItem(kind, key); } catch { throw await enrichMemoryConflictError(lastError, changes, baselineList, depsList); }
          if (!item || (item.scopeId ?? activeScopeId) !== activeScopeId) throw await enrichMemoryConflictError(lastError, changes, baselineList, depsList);
          const latestText = kind === 'core' ? (item.text ?? '') : (item.body ?? '');
          const latestRevision = item.revision ?? null;
          let groupInfo = null;
          if (kind === 'topic') {
            const baseGroup = Array.isArray(mergeContext.baseMeta?.group) ? mergeContext.baseMeta.group
              : (Array.isArray(tokens[0]?.meta?.group) ? tokens[0].meta.group : []);
            const proposedGroup = Array.isArray(changes[0].topic?.group) ? changes[0].topic.group : baseGroup;
            const currentGroup = Array.isArray(item.group) ? item.group : [];
            groupInfo = { base: baseGroup, current: currentGroup, proposed: proposedGroup };
          }
          const mode = chooseMergeMode(mergeContext.baseText, proposed);
          const merge = mergeThreeWay({ kind, base: mergeContext.baseText, current: latestText, proposed, mode,
            maxChars: kind === 'core' ? validated.core.hardCapChars : null,
            group: kind === 'topic' ? groupInfo : null });
          if (merge?.status === 'budget-exceeded') {
            const directResult = { operationId, scopeId: activeScopeId, status: 'budget-exceeded', committed: false,
              conflictStatus: 'budget-exceeded', mergeAttempts, autoRetries, kind, target, key,
              reason: merge.reason ?? 'budget-exceeded', actualChars: merge.actualChars ?? null,
              maxChars: merge.maxChars ?? validated.core.hardCapChars ?? null, merged: null, changes: [] };
            const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'rejected', result: directResult, baseline: baselineList, dependencies: depsList });
            return { direct: view };
          }
          if (merge?.status === 'conflict') {
            const rec = await conflicts.recordCandidate({
              scopeId: activeScopeId, kind, target, base: mergeContext.baseText, current: latestText, proposed,
              baseRevision: mergeContext.baseRaw, currentRevision: latestRevision, hunks: merge.hunks ?? [],
              group: kind === 'topic' ? groupInfo : null, reason: merge.reason ?? 'conflict', operationId,
              actor: editor?.actor ?? null,
            });
            const candidateId = rec?.candidateId ?? null;
            const directResult = { operationId, scopeId: activeScopeId, status: 'conflict', committed: false,
              conflictStatus: 'candidate-saved', candidateId, kind, target, key,
              reason: merge.reason ?? rec?.reason ?? 'conflict',
              hint: typeof rec?.hint === 'string' ? rec.hint : conflictHint({ kind, target, candidateId, reason: merge.reason }),
              hunks: merge.hunks ?? [], mergeAttempts, autoRetries, frozen: false, changes: [] };
            const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'conflict', result: directResult, baseline: baselineList, dependencies: depsList });
            return { direct: view };
          }
          if (merge?.status === 'unchanged') {
            const directResult = { operationId, scopeId: activeScopeId, status: 'unchanged', committed: false,
              conflictStatus: 'unchanged', kind, target, key, mergeAttempts, autoRetries, merged: latestText, changes: [] };
            const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'unchanged', result: directResult, baseline: baselineList, dependencies: depsList });
            return { direct: view };
          }
          if (merge?.status !== 'merged' && merge?.status !== 'fast-forward') throw await enrichMemoryConflictError(lastError, changes, baselineList, depsList);
          const mergedText = typeof merge.merged === 'string' ? merge.merged : latestText;
          const finalGroup = kind === 'topic' ? (Array.isArray(merge.group) ? merge.group : (Array.isArray(item.group) ? item.group : [])) : undefined;
          const mergedChange = kind === 'core'
            ? { kind: 'core', expectedRevision: latestRevision, text: mergedText }
            : buildMergedTopicChange({ item, merged: mergedText, group: finalGroup, rawTopic, pendingTopic: changes[0].topic ?? {}, expectedRevision: latestRevision, key });
          if (typeof beforeMergeResubmit === 'function') {
            await beforeMergeResubmit({ attempt: mergeAttempts, autoRetries, kind, key, target, expectedRevision: latestRevision, merged: mergedText, operationId });
          }
          try {
            const mergedCommitArgs = { operationId, expectedGeneration,
              ...(input.approvalDigest !== undefined ? { approvalDigest: input.approvalDigest } : {}),
              ...(input.approvedAt !== undefined ? { approvedAt: input.approvedAt } : {}), changes: [mergedChange] };
            const committed = await store.withLock(async () => {
              if (beforeCommit) await beforeCommit();
              return guards.run(async () => {}, () => store.commit(mergedCommitArgs, checkIndex));
            });
            const scoped = scopedReceipt(committed);
            baselineList = [{ source: 'explicit', actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null, scopeId: activeScopeId, target, kind, key, baseRevision: latestRevision, baseDigest: null, capturedAt: null }];
            depsList = [{ target, kind, key, baseRevision: latestRevision, currentRevision: latestRevision, changed: false, baseDigest: null }];
            return { result: { ...scoped, mergeAttempts, autoRetries, conflictStatus: 'merged' } };
          } catch (retryError) {
            if (retryError?.code === 'BUDGET_REJECTED') {
              const budget = retryError.details?.budget && typeof retryError.details.budget === 'object' ? retryError.details.budget : {};
              const directResult = { operationId, scopeId: activeScopeId, status: 'budget-exceeded', committed: false,
                conflictStatus: 'budget-exceeded', mergeAttempts, autoRetries, kind, target, key,
                reason: typeof budget.reason === 'string' ? budget.reason : 'budget-exceeded',
                actualChars: Number.isInteger(budget.candidateChars) ? budget.candidateChars : null,
                maxChars: validated.core.hardCapChars, merged: null, changes: [] };
              const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'rejected', result: directResult, baseline: baselineList, dependencies: depsList });
              return { direct: view };
            }
            if (!isMergeableRevisionConflict(retryError)) throw retryError;
            lastError = retryError;
            if (autoRetries < retryLimit) { autoRetries += 1; continue; }
            let freshItem = item;
            try { const maybe = await readLatestMemoryItem(kind, key); if (maybe) freshItem = maybe; } catch { /* use last read */ }
            const freshCurrent = kind === 'core' ? (freshItem.text ?? '') : (freshItem.body ?? '');
            const freshRevision = freshItem.revision ?? null;
            let freshGroupInfo = groupInfo;
            if (kind === 'topic') {
              const baseGroup = groupInfo?.base ?? [];
              const proposedGroup = Array.isArray(changes[0].topic?.group) ? changes[0].topic.group : baseGroup;
              freshGroupInfo = { base: baseGroup, current: Array.isArray(freshItem.group) ? freshItem.group : [], proposed: proposedGroup };
            }
            const freshMerge = mergeThreeWay({ kind, base: mergeContext.baseText, current: freshCurrent, proposed, mode,
              maxChars: kind === 'core' ? validated.core.hardCapChars : null, group: kind === 'topic' ? freshGroupInfo : null });
            if (freshMerge?.status === 'budget-exceeded') {
              const directResult = { operationId, scopeId: activeScopeId, status: 'budget-exceeded', committed: false,
                conflictStatus: 'budget-exceeded', mergeAttempts, autoRetries, kind, target, key,
                reason: freshMerge.reason ?? 'budget-exceeded', actualChars: freshMerge.actualChars ?? null,
                maxChars: freshMerge.maxChars ?? validated.core.hardCapChars ?? null, merged: null, changes: [] };
              const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'rejected', result: directResult, baseline: baselineList, dependencies: depsList });
              return { direct: view };
            }
            if (freshMerge?.status === 'unchanged') {
              const directResult = { operationId, scopeId: activeScopeId, status: 'unchanged', committed: false, conflictStatus: 'unchanged', kind, target, key, mergeAttempts, autoRetries, merged: freshCurrent, changes: [] };
              const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'unchanged', result: directResult, baseline: baselineList, dependencies: depsList });
              return { direct: view };
            }
            const freshConflict = freshMerge?.status === 'conflict';
            const rec = await conflicts.recordCandidate({
              scopeId: activeScopeId, kind, target, base: mergeContext.baseText, current: freshCurrent, proposed,
              baseRevision: mergeContext.baseRaw, currentRevision: freshRevision,
              hunks: Array.isArray(freshMerge?.hunks) ? freshMerge.hunks : [],
              group: kind === 'topic' ? (freshMerge?.group ?? freshGroupInfo) : null,
              reason: freshConflict ? (freshMerge.reason ?? 'conflict') : 'safe-merge-retry-exhausted', operationId,
              actor: editor?.actor ?? null,
            });
            const candidateId = rec?.candidateId ?? null;
            const reason = freshConflict ? (freshMerge.reason ?? 'conflict') : 'safe-merge-retry-exhausted';
            const directResult = { operationId, scopeId: activeScopeId, status: 'conflict', committed: false,
              conflictStatus: 'candidate-saved', candidateId, kind, target, key, reason,
              hint: typeof rec?.hint === 'string' ? rec.hint : conflictHint({ kind, target, candidateId, reason }),
              hunks: Array.isArray(freshMerge?.hunks) ? freshMerge.hunks : [], mergeAttempts, autoRetries, frozen: false, changes: [] };
            const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'conflict', result: directResult, baseline: baselineList, dependencies: depsList });
            return { direct: view };
          }
        }
      });
      if (outcome?.direct !== undefined) return outcome.direct;
      result = outcome?.result ?? null;
    } catch (error) {
      const status = error?.code === 'REVISION_CONFLICT' ? 'conflict' : 'rejected';
      await recordFailureReceipt({ operationId, requestHash, status, error,
        baseline: error?.details?.baseline ? [error.details.baseline] : baselineList,
        dependencies: error?.details?.dependencies ?? depsList,
      });
      throw error;
    }
    const existingAfter = existingEarly ?? await receipts.readRaw(operationId).catch(() => null);
    return finalizeCommittedReceipt({ operationId, requestHash, result, baseline: baselineList, dependencies: depsList, existingRaw: existingAfter, replay: replayDetected, requestInput: input });
  }

  async function mutatePersonaWithConflict({ input, beforeCommit, requestHash, personaChange }) {
    const operationId = input.operationId;
    const editor = normalizeTxEditor(input.editor);
    const accessBase = { editor, actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null };
    const existingEarly = await receipts.readRaw(operationId).catch(() => null);
    if (existingEarly && existingEarly.requestHash === requestHash) {
      if (isDirectResultRecord(existingEarly) || (isCommittedReceiptStatus(existingEarly.status) && existingEarly.committed === true)) {
        await store.withLock(async () => {
          if (beforeCommit) await beforeCommit({ request: input, operationId, expectedRevision: personaChange.expectedRevision, mode: 'replay', replayed: true });
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
        });
        if (isDirectResultRecord(existingEarly)) return directReplayView(existingEarly);
        const replayStatus = existingEarly.status === 'committed_refresh_failed' ? 'committed_refresh_failed' : 'unchanged';
        return receiptView(existingEarly, { status: replayStatus, replayed: true });
      }
    }
    let baselineList = [];
    let depsList = [];
    let result = null;
    let replayDetected = false;
    let adapterMode = null;
    let mergeAttempts = 0;
    let autoRetries = 0;
    const proposed = personaChange.text;
    try {
      const outcome = await withConflictPipelineLock(async () => {
        const existing = await receipts.readRaw(operationId).catch(() => null);
        if (existing) {
          await authorizeReceiptAction('receipt.replay', operationId, accessBase);
          if (existing.requestHash !== requestHash) {
            throw txError('REVISION_CONFLICT', 'operationId was already used with a different payload', { operationId, reason: 'operation-id-payload-mismatch', recordedStatus: existing.status ?? null });
          }
          if (isDirectResultRecord(existing)) return { direct: directReplayView(existing) };
          if (isCommittedReceiptStatus(existing.status) && existing.committed === true) {
            replayDetected = true;
            return { result: existing.result };
          }
        }
        if (await conflicts.isPersonaFrozen(activeScopeId)) {
          let freeze = null;
          try { freeze = typeof conflicts.getPersonaFreezeState === 'function' ? await conflicts.getPersonaFreezeState(activeScopeId) : null; } catch { freeze = null; }
          throw txError('PERSONA_FROZEN', 'persona is frozen by unresolved conflict candidate' + (freeze?.candidateId ? ' ' + freeze.candidateId : '') + '; resolve it before writing persona again', {
            operationId, scopeId: activeScopeId, target: 'persona', reason: 'persona-frozen',
            ...(freeze?.candidateId ? { candidateId: freeze.candidateId } : {}),
            ...(freeze?.frozenAt ? { frozenAt: freeze.frozenAt } : {}),
          });
        }
        const attemptBaseline = async (event) => {
          const rawMeta = input.editBaseline ?? null;
          const meta = rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta : null;
          const source = meta?.source === 'session' || meta?.source === 'tracker' ? 'session' : 'explicit';
          const expectedRaw = personaChange.expectedRevision;
          let currentRaw;
          if (event?.current && Object.hasOwn(event.current, 'hash')) currentRaw = event.current.hash ?? null;
          else { try { currentRaw = (await personaAdapter.read())?.revision ?? null; } catch { currentRaw = expectedRaw; } }
          let baselineRecord;
          let baseRaw = expectedRaw;
          if (source === 'session') {
            const actor = meta?.actor ?? editor?.actor ?? null;
            const sessionId = meta?.sessionId ?? editor?.sessionId ?? null;
            const entry = baselineTracker ? baselineTracker.getEntry({ actor, sessionId, scopeId: activeScopeId, target: 'persona' }) : null;
            if (!entry) {
              throw txError('BASELINE_REQUIRED', 'missing edit baseline for persona: trusted read/injection snapshot is required before writing', {
                operationId, target: 'persona', actor, sessionId, scopeId: activeScopeId, reason: 'missing-edit-baseline',
              });
            }
            baselineRecord = { source: 'session', ...publicBaseline(entry.meta, 'persona') };
            baseRaw = rawRevisionFromVisible(entry.meta.baseRevision, 'persona', null);
            if (expectedRaw !== baseRaw) {
              throw txError('REVISION_CONFLICT', 'persona change expectedRevision does not match captured edit baseline', {
                operationId, target: 'persona', baseline: baselineRecord, dependencies: [], expectedRevision: expectedRaw,
                baseRevision: baseRaw, reason: 'baseline-revision-mismatch',
              });
            }
          } else if (meta && meta.source === 'explicit') {
            const metaRaw = rawRevisionFromVisible(meta.baseRevision, 'persona', null);
            if (metaRaw !== expectedRaw) {
              throw txError('REVISION_CONFLICT', 'explicit persona baseline revision does not match change expectedRevision', {
                operationId, target: 'persona', baseline: publicBaseline(meta, 'persona'), dependencies: [],
                expectedRevision: expectedRaw, baseRevision: metaRaw, reason: 'baseline-revision-mismatch',
              });
            }
            baselineRecord = { source: 'explicit', ...publicBaseline(meta, 'persona') };
          } else {
            baselineRecord = {
              source: 'explicit', actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null,
              scopeId: activeScopeId, target: 'persona', kind: 'persona', key: null,
              baseRevision: expectedRaw, baseDigest: null, capturedAt: null,
            };
          }
          const dependency = {
            target: 'persona', kind: 'persona', key: null,
            baseRevision: baseRaw, currentRevision: currentRaw,
            changed: baseRaw !== currentRaw, baseDigest: baselineRecord.baseDigest ?? null,
          };
          baselineList = [baselineRecord];
          depsList = [dependency];
          if (baseRaw !== currentRaw) {
            throw attachConflictInfo(txError('REVISION_CONFLICT',
              'edit baseline for persona is stale: base revision differs from current card; refusing blind overwrite', {
                operationId, target: 'persona', baseline: baselineRecord, dependencies: [dependency],
                currentRevision: currentRaw, actualRevision: currentRaw,
                expectedRevision: baseRaw, baseRevision: baseRaw, reason: 'stale-edit-baseline',
              }), { baseline: baselineRecord, dependencies: [dependency], currentRevision: currentRaw });
          }
        };
        let initialError = null;
        try {
          const committed = await personaAdapter.commit(input, { beforeCommit: async (ctx) => {
            const event = ctx && typeof ctx === 'object' ? ctx : {};
            const mode = event.mode === 'replay' ? 'replay' : 'commit';
            adapterMode = mode;
            if (mode === 'replay') {
              if (beforeCommit) await beforeCommit({ ...event, request: input, operationId, expectedRevision: personaChange.expectedRevision, mode });
              await authorizeReceiptAction('receipt.replay', operationId, accessBase);
              return;
            }
            if (beforeCommit) await beforeCommit({ ...event, request: input, operationId, expectedRevision: personaChange.expectedRevision, mode: 'commit', priorPhase: null });
            if (await conflicts.isPersonaFrozen(activeScopeId)) {
              throw txError('PERSONA_FROZEN', 'persona is frozen by an unresolved conflict candidate; resolve it before writing persona again', {
                operationId, scopeId: activeScopeId, target: 'persona', reason: 'persona-frozen',
              });
            }
            await attemptBaseline(event);
          } });
          return { result: { ...scopedReceipt(committed), mergeAttempts: 0, autoRetries: 0, conflictStatus: 'none' } };
        } catch (error) { initialError = error; }
        if (!isMergeableRevisionConflict(initialError)) {
          let failure = initialError;
          if (failure?.code === 'INVALID_INPUT' && typeof failure.message === 'string' && /already used with a different persona payload/i.test(failure.message)) {
            failure = txError('REVISION_CONFLICT', 'operationId was already used with a different persona payload', {
              operationId, target: 'persona', reason: 'same-operation-different-payload', baseline: baselineList, dependencies: depsList,
            });
          }
          throw failure;
        }
        const mergeContext = findTrustedBaseText({ error: initialError, kind: 'persona', key: null, target: 'persona', editor, baselineList, depsList });
        if (!mergeContext) throw initialError;
        let lastError = initialError;
        const recordFrozenCandidate = async (freshMerge, currentText, currentRev, reasonOverride) => {
          const reason = reasonOverride ?? freshMerge?.reason ?? 'persona-concurrent';
          const rec = await conflicts.recordPersonaConflictAndFreeze({
            scopeId: activeScopeId,
            candidate: { kind: 'persona', target: 'persona', base: mergeContext.baseText, current: currentText, proposed,
              baseRevision: mergeContext.baseRaw, currentRevision: currentRev,
              hunks: Array.isArray(freshMerge?.hunks) ? freshMerge.hunks : [], group: null, reason },
            operationId, actor: editor?.actor ?? null,
          });
          const candidateId = rec?.candidateId ?? null;
          const directResult = { operationId, scopeId: activeScopeId, status: 'conflict', committed: false,
            conflictStatus: 'frozen', frozen: true, candidateId, kind: 'persona', target: 'persona', reason,
            hint: typeof rec?.hint === 'string' ? rec.hint : conflictHint({ kind: 'persona', target: 'persona', candidateId, reason }),
            mergeAttempts, autoRetries, changes: [] };
          const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'conflict', result: directResult, baseline: baselineList, dependencies: depsList });
          return { direct: view };
        };
        for (;;) {
          mergeAttempts += 1;
          let latest = null;
          try { latest = await personaAdapter.read(); } catch { latest = null; }
          const latestText = typeof latest?.text === 'string' ? latest.text : '';
          const latestRev = latest?.revision ?? null;
          const merge = mergeThreeWay({ kind: 'persona', base: mergeContext.baseText, current: latestText, proposed, mode: 'rewrite', maxChars: validated.persona.maxChars, group: null });
          if (merge?.status === 'budget-exceeded') {
            const directResult = { operationId, scopeId: activeScopeId, status: 'budget-exceeded', committed: false,
              conflictStatus: 'budget-exceeded', mergeAttempts, autoRetries, kind: 'persona', target: 'persona',
              reason: merge.reason ?? 'budget-exceeded', actualChars: merge.actualChars ?? null,
              maxChars: merge.maxChars ?? validated.persona.maxChars ?? null, merged: null, changes: [] };
            const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'rejected', result: directResult, baseline: baselineList, dependencies: depsList });
            return { direct: view };
          }
          if (merge?.status === 'conflict') return recordFrozenCandidate(merge, latestText, latestRev);
          if (merge?.status === 'unchanged') {
            const directResult = { operationId, scopeId: activeScopeId, status: 'unchanged', committed: false,
              conflictStatus: 'unchanged', frozen: false, kind: 'persona', target: 'persona', mergeAttempts, autoRetries,
              merged: latestText, changes: [] };
            const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'unchanged', result: directResult, baseline: baselineList, dependencies: depsList });
            return { direct: view };
          }
          if (merge?.status !== 'merged' && merge?.status !== 'fast-forward') throw lastError;
          const mergedText = typeof merge.merged === 'string' ? merge.merged : latestText;
          if (typeof beforeMergeResubmit === 'function') {
            await beforeMergeResubmit({ attempt: mergeAttempts, autoRetries, kind: 'persona', key: null, target: 'persona', expectedRevision: latestRev, merged: mergedText, operationId });
          }
          try {
            const committed = await personaAdapter.commit({ operationId, changes: [{ kind: 'persona', text: mergedText, expectedRevision: latestRev }] }, { beforeCommit: async (ctx) => {
              const event = ctx && typeof ctx === 'object' ? ctx : {};
              if (event.mode === 'replay') { if (beforeCommit) await beforeCommit({ ...event, request: input, operationId, expectedRevision: latestRev, mode: 'replay', replayed: true }); await authorizeReceiptAction('receipt.replay', operationId, accessBase); return; }
              if (beforeCommit) await beforeCommit({ ...event, request: input, operationId, expectedRevision: latestRev, mode: 'commit', priorPhase: null });
              if (await conflicts.isPersonaFrozen(activeScopeId)) {
                throw txError('PERSONA_FROZEN', 'persona is frozen by an unresolved conflict candidate; resolve it before writing persona again', {
                  operationId, scopeId: activeScopeId, target: 'persona', reason: 'persona-frozen',
                });
              }
            } });
            baselineList = [{ source: 'explicit', actor: editor?.actor ?? null, sessionId: editor?.sessionId ?? null, scopeId: activeScopeId, target: 'persona', kind: 'persona', key: null, baseRevision: latestRev, baseDigest: null, capturedAt: null }];
            depsList = [{ target: 'persona', kind: 'persona', key: null, baseRevision: latestRev, currentRevision: latestRev, changed: false, baseDigest: null }];
            return { result: { ...scopedReceipt(committed), mergeAttempts, autoRetries, conflictStatus: 'merged' } };
          } catch (retryError) {
            if (retryError?.code !== 'REVISION_CONFLICT') throw retryError;
            lastError = retryError;
            if (autoRetries < retryLimit) { autoRetries += 1; continue; }
            let fresh = null;
            try { fresh = await personaAdapter.read(); } catch { fresh = null; }
            const freshText = typeof fresh?.text === 'string' ? fresh.text : latestText;
            const freshRev = fresh?.revision ?? null;
            const freshMerge = mergeThreeWay({ kind: 'persona', base: mergeContext.baseText, current: freshText, proposed, mode: 'rewrite', maxChars: validated.persona.maxChars, group: null });
            if (freshMerge?.status === 'unchanged') {
              const directResult = { operationId, scopeId: activeScopeId, status: 'unchanged', committed: false, conflictStatus: 'unchanged', frozen: false, kind: 'persona', target: 'persona', mergeAttempts, autoRetries, merged: freshText, changes: [] };
              const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'unchanged', result: directResult, baseline: baselineList, dependencies: depsList });
              return { direct: view };
            }
            if (freshMerge?.status === 'budget-exceeded') {
              const directResult = { operationId, scopeId: activeScopeId, status: 'budget-exceeded', committed: false, conflictStatus: 'budget-exceeded', mergeAttempts, autoRetries, kind: 'persona', target: 'persona', reason: 'budget-exceeded', actualChars: freshMerge.actualChars ?? null, maxChars: freshMerge.maxChars ?? validated.persona.maxChars ?? null, merged: null, changes: [] };
              const view = await persistDirectResult({ operationId, requestHash, receiptStatus: 'rejected', result: directResult, baseline: baselineList, dependencies: depsList });
              return { direct: view };
            }
            return recordFrozenCandidate(freshMerge, freshText, freshRev, freshMerge?.status === 'conflict' ? (freshMerge.reason ?? 'persona-concurrent') : 'safe-merge-retry-exhausted');
          }
        }
      });
      if (outcome?.direct !== undefined) return outcome.direct;
      result = outcome?.result ?? null;
    } catch (error) {
      let failure = error;
      if (failure?.code === 'INVALID_INPUT' && typeof failure.message === 'string' && /already used with a different persona payload/i.test(failure.message)) {
        failure = txError('REVISION_CONFLICT', 'operationId was already used with a different persona payload', {
          operationId, target: 'persona', reason: 'same-operation-different-payload', baseline: baselineList, dependencies: depsList,
        });
      }
      const status = failure?.code === 'REVISION_CONFLICT' ? 'conflict' : 'rejected';
      await recordFailureReceipt({ operationId, requestHash, status, error: failure,
        baseline: failure?.details?.baseline ? [failure.details.baseline] : baselineList,
        dependencies: failure?.details?.dependencies ?? depsList,
      });
      throw failure;
    }
    const replay = adapterMode === 'replay' || replayDetected;
    const existingAfter = existingEarly && existingEarly.requestHash === requestHash ? existingEarly : await receipts.readRaw(operationId).catch(() => null);
    return finalizeCommittedReceipt({ operationId, requestHash, result, baseline: baselineList, dependencies: depsList, existingRaw: existingAfter, replay, requestInput: input });
  }

  async function listConflictCandidates(options = {}, access = undefined) {
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const acc = access ?? opts.access ?? {};
    await authorizeReceiptAction('conflict.list', null, acc && typeof acc === 'object' && !Array.isArray(acc) ? acc : {});
    const { access: _ignoredAccess, ...storeOpts } = opts;
    return conflicts.listCandidateSummaries({ ...storeOpts, scopeId: activeScopeId });
  }
  async function readConflictCandidate(candidateId, access = {}) {
    let id = candidateId;
    let acc = access;
    if (candidateId && typeof candidateId === 'object' && !Array.isArray(candidateId)) {
      id = candidateId.candidateId;
      acc = candidateId.access !== undefined ? candidateId.access : candidateId;
    }
    if (typeof id !== 'string' || !id) fail('INVALID_INPUT', 'candidateId must be a non-empty string');
    const accessObj = acc && typeof acc === 'object' && !Array.isArray(acc) ? acc : {};
    await authorizeReceiptAction('conflict.detail', id, accessObj);
    return conflicts.readCandidateDetail({ scopeId: activeScopeId, candidateId: id, access: accessObj });
  }
  async function listResolutionHistory(options = {}, access = undefined) {
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const rawAcc = access ?? opts.access ?? {};
    const acc = rawAcc && typeof rawAcc === 'object' && !Array.isArray(rawAcc) ? rawAcc : {};
    await authorizeReceiptAction('conflict.history', opts.candidateId ?? null, acc);
    return conflicts.listResolutionHistory({ ...opts, access: acc, scopeId: activeScopeId });
  }
  async function resolveConflictCandidate(request, beforeCommit) {
    record(request, 'request'); noScope(request);
    const candidateId = request.candidateId;
    const operationId = request.operationId;
    const resolution = request.resolution;
    const manualBody = request.manualBody;
    if (typeof candidateId !== 'string' || !candidateId) fail('INVALID_INPUT', 'candidateId must be a non-empty string');
    if (typeof operationId !== 'string' || !operationId.length || !operationId.isWellFormed()) fail('INVALID_INPUT', 'operationId must be a non-empty string');
    if (!['keep-current', 'accept-proposed', 'reject-both', 'manual', 'defer'].includes(resolution)) fail('INVALID_INPUT', 'invalid resolution: ' + String(resolution));
    if (resolution === 'manual') text(manualBody, 'manualBody');
    const baseAccess = request.access && typeof request.access === 'object' && !Array.isArray(request.access) ? request.access : {};
    const authAccess = { ...baseAccess };
    for (const field of ['actor', 'editor', 'sessionId', 'expectedEpoch', 'bindingPolicy', 'policyCtx', 'authorize', 'authorizeReceipt']) {
      if (request[field] !== undefined) authAccess[field] = request[field];
    }
    const resolveActor = request.actor ?? normalizeTxEditor(request.editor)?.actor ?? null;
    const fingerprint = JSON.stringify([candidateId, resolution, resolution === 'manual' ? manualBody : null, resolveActor]);
    const outcome = await withConflictPipelineLock(async () => {
      if (beforeCommit) await beforeCommit();
      await authorizeReceiptAction('conflict.resolve', operationId, authAccess);
      const cached = conflictResolutionReplay.get(operationId);
      if (cached) {
        if (cached.scopeId !== activeScopeId || cached.fingerprint !== fingerprint) {
          throw txError('OPERATION_CONFLICT', 'operationId ' + JSON.stringify(operationId) + ' was already used with a different resolution payload', {
            operationId, candidateId, reason: 'operation-conflict', recordedCandidateId: cached.args?.candidateId ?? null,
          });
        }
        // 用首次调用时同一组 latestCurrent/latestRevision 重放，兼容外部文件库把这两个值纳入幂等指纹的口径。
        const replayed = await conflicts.resolveCandidate({ ...cached.args, access: authAccess });
        return replayed && replayed.mergedRevision === undefined && typeof replayed.resultRevision === 'string'
          ? { ...replayed, replayed: true, mergedRevision: replayed.resultRevision }
          : { ...replayed, replayed: true };
      }
      let summaries = [];
      try { summaries = await conflicts.listCandidateSummaries({ scopeId: activeScopeId, includeResolved: true }); } catch { summaries = []; }
      const summary = Array.isArray(summaries) ? summaries.find(row => row && row.candidateId === candidateId) : null;
      const summaryKind = summary?.kind ?? null;
      const summaryTarget = summary?.target ?? null;
      const summaryKey = summary?.key ?? (summaryKind === 'topic' && typeof summaryTarget === 'string' && summaryTarget.startsWith('topic:') ? summaryTarget.slice(6) : null);
      let detailItem = null;
      if (!summaryKind) {
        // 列表缺失时才回头取详情定位 kind；只透传调用方原始凭据（含 admin/trustedAdmin/isAdmin），绝不代填管理权限。
        try {
          detailItem = await conflicts.readCandidateDetail({ scopeId: activeScopeId, candidateId, access: authAccess });
        } catch (error) {
          if (error?.code === 'UNAUTHORIZED') throw error;
          detailItem = null;
        }
      } else {
        // 详情只用于补齐 group 等元数据；无权限时保持忽略，真正裁决由冲突库再做授权。
        try { detailItem = await conflicts.readCandidateDetail({ scopeId: activeScopeId, candidateId, access: authAccess }); } catch { detailItem = null; }
      }
      const kind = summaryKind ?? detailItem?.kind ?? null;
      if (kind === null) fail('CANDIDATE_NOT_FOUND', 'conflict candidate ' + JSON.stringify(candidateId) + ' was not found in scope ' + JSON.stringify(activeScopeId));
      const detailTarget = detailItem?.target ?? null;
      const candidateTarget = summaryTarget ?? detailTarget ?? (kind === 'persona' ? 'persona' : (kind === 'core' ? 'core' : null));
      const candidateKey = summaryKey ?? detailItem?.key ?? (kind === 'topic' && typeof candidateTarget === 'string' && candidateTarget.startsWith('topic:') ? candidateTarget.slice(6) : null);
      let latestCurrent = '';
      let latestRevision = null;
      if (kind === 'persona') {
        if (!personaAdapter) fail('UNSUPPORTED', 'soul_update requires an explicit independent personaAdapter');
        const p = await personaAdapter.read();
        latestCurrent = typeof p?.text === 'string' ? p.text : '';
        latestRevision = p?.revision ?? null;
      } else if (kind === 'core') {
        const c = await store.readCore();
        latestCurrent = typeof c?.text === 'string' ? c.text : '';
        latestRevision = c?.revision ?? null;
      } else if (kind === 'topic') {
        try {
          const t = await store.readTopic(candidateKey);
          latestCurrent = typeof t?.body === 'string' ? t.body : '';
          latestRevision = t?.revision ?? null;
        } catch (error) {
          if (error?.code === 'NOT_FOUND') { latestCurrent = ''; latestRevision = null; } else throw error;
        }
      }
      const maxChars = kind === 'core' ? validated.core.hardCapChars : (kind === 'persona' ? validated.persona.maxChars : null);
      const candidateGroup = detailItem?.group && typeof detailItem.group === 'object' ? detailItem.group : null;
      const applyWrite = async (mergedBody, meta = {}) => {
        await authorizeReceiptAction('conflict.resolve', operationId, authAccess);
        const ctx = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
        const ckind = ctx.kind ?? kind;
        const ctarget = ctx.target ?? candidateTarget;
        const ckey = ctx.key ?? candidateKey ?? (ckind === 'topic' && typeof ctarget === 'string' && ctarget.startsWith('topic:') ? ctarget.slice(6) : null);
        // 文件库端口口径：applyWrite(mergedBodyString, metaObject)。
        const ctext = typeof mergedBody === 'string' ? mergedBody : null;
        if (ctext === null) fail('INVALID_STATE', 'resolution applyWrite requires merged text');
        const expectedRevision = ctx.latestRevision !== undefined && ctx.latestRevision !== null ? ctx.latestRevision : latestRevision;
        if (ckind === 'persona') {
          const commit = await personaAdapter.commit({ operationId, changes: [{ kind: 'persona', text: ctext, expectedRevision }] }, {
            beforeCommit: async () => { await authorizeReceiptAction('conflict.resolve', operationId, authAccess); },
          });
          return scopedReceipt(commit);
        }
        if (ckind === 'core') {
          const commit = await guards.run(async () => {}, () => store.commit({ operationId, changes: [{ kind: 'core', expectedRevision, text: ctext }] }, undefined));
          return scopedReceipt(commit);
        }
        if (ckind === 'topic') {
          const latestItem = await store.readTopic(ckey);
          const suppliedGroup = ctx.group && typeof ctx.group === 'object' && !Array.isArray(ctx.group) ? ctx.group : (candidateGroup && typeof candidateGroup === 'object' && !Array.isArray(candidateGroup) ? candidateGroup : null);
          let finalGroup = Array.isArray(latestItem.group) ? latestItem.group : [];
          const sameGroup = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i]);
          const groupActuallyInConflict = detailItem?.reason === 'group-conflict'
            && Array.isArray(suppliedGroup?.current) && sameGroup(finalGroup, suppliedGroup.current);
          if (groupActuallyInConflict && resolution === 'accept-proposed' && Array.isArray(suppliedGroup?.proposed)) finalGroup = suppliedGroup.proposed;
          else if (groupActuallyInConflict && resolution === 'reject-both' && Array.isArray(suppliedGroup?.base)) finalGroup = suppliedGroup.base;
          // 非分组冲突的裁决绝不动现行分组；候选成形后若第三方已改组，现行分组同样优先保留。
          const change = buildMergedTopicChange({ item: latestItem, merged: ctext, group: finalGroup, rawTopic: {}, pendingTopic: {}, expectedRevision, key: ckey });
          const commit = await guards.run(async () => {}, () => store.commit({ operationId, changes: [change] }, undefined));
          return scopedReceipt(commit);
        }
        fail('INVALID_INPUT', 'unsupported conflict candidate kind for resolution write');
      };
      const resolveArgs = {
        scopeId: activeScopeId, candidateId, latestCurrent, latestRevision,
        resolution, ...(resolution === 'manual' ? { manualBody } : {}),
        maxChars, operationId, actor: resolveActor,
      };
      let resolved;
      const builtInStore = conflicts && conflicts.kind === 'in-memory-conflict-store';
      const alreadyResolved = detailItem && detailItem.status === 'resolved';
      const canPrewrite = !builtInStore && !alreadyResolved && detailItem
        && typeof detailItem.base === 'string' && typeof detailItem.current === 'string' && typeof detailItem.proposed === 'string';
      let replayArgs = resolveArgs;
      if (canPrewrite) {
        // 外部文件库（如 s1）在自己的根锁内回调 applyWrite；回调里再进同一 root 的 FileStore.commit
        // 会因两份 lockfile 模块各有独立 ALS 而自锁。因此先带一个「只探测、立即中止」的
        // applyWrite 调库：授权、幂等重放、已裁决/候选状态、过期/预算/暂缓都由库先判定；
        // 只有库真正走到 resolved 的 applyWrite 时才中止探测，随后在库锁外做带 CAS 写入，
        // 再带真实写入回执调库记账。未授权/已决议/过期均不会在探测阶段落盘。
        const localOutcome = (cur) => resolveConflict({
          kind, base: detailItem.base, current: detailItem.current, proposed: detailItem.proposed,
          latestCurrent: cur, resolution, ...(resolution === 'manual' ? { manualBody } : {}), maxChars,
        });
        let probeStopped = false;
        const probeStop = new Error('conflict resolution probe: stop before external write');
        let probeOut;
        try {
          probeOut = await conflicts.resolveCandidate({ ...resolveArgs, access: authAccess, applyWrite: async () => {
            probeStopped = true;
            throw probeStop;
          } });
        } catch (probeError) {
          if (!probeStopped) throw probeError;
        }
        if (!probeStopped) {
          resolved = probeOut;
        } else {
          let writeCurrent = latestCurrent;
          let writeRevision = latestRevision;
          let planned = localOutcome(writeCurrent);
          let wroteReceipt = null;
          let lastWriteError = null;
          for (let attempt = 0; planned.status === 'resolved' && attempt < 3; attempt += 1) {
            try {
              wroteReceipt = await applyWrite(planned.merged, {
                scopeId: activeScopeId, candidateId, kind, target: candidateTarget, key: candidateKey,
                resolution, operationId, actor: resolveActor, latestRevision: writeRevision,
                ...(resolution === 'manual' ? { manualBody } : {}),
                baseRevision: detailItem.baseRevision ?? null, group: candidateGroup,
              });
              break;
            } catch (writeError) {
              lastWriteError = writeError;
              if (writeError?.code !== 'REVISION_CONFLICT') throw writeError;
              // 打开裁决页后磁盘又变了：重新读取最新正文/版本，重新计算是否 stale 或 hunk。
              if (kind === 'persona') {
                const p = await personaAdapter.read();
                writeCurrent = typeof p?.text === 'string' ? p.text : '';
                writeRevision = p?.revision ?? null;
              } else if (kind === 'core') {
                const c = await store.readCore();
                writeCurrent = typeof c?.text === 'string' ? c.text : '';
                writeRevision = c?.revision ?? null;
              } else {
                try {
                  const t = await store.readTopic(candidateKey);
                  writeCurrent = typeof t?.body === 'string' ? t.body : '';
                  writeRevision = t?.revision ?? null;
                } catch (readError) {
                  if (readError?.code !== 'NOT_FOUND') throw readError;
                  writeCurrent = ''; writeRevision = null;
                }
              }
              planned = localOutcome(writeCurrent);
            }
          }
          const finalArgs = { ...resolveArgs, latestCurrent: writeCurrent, latestRevision: writeRevision };
          replayArgs = finalArgs;
          if (planned.status === 'resolved' && wroteReceipt) {
            const afterRevision = Array.isArray(wroteReceipt?.changes) ? wroteReceipt.changes[0]?.afterRevision : null;
            const done = { ...(wroteReceipt && typeof wroteReceipt === 'object' ? wroteReceipt : {}) };
            if (typeof afterRevision === 'string' && afterRevision) { done.resultRevision = afterRevision; done.revision = afterRevision; }
            resolved = await conflicts.resolveCandidate({ ...finalArgs, access: authAccess, applyWrite: async () => done });
          } else if (planned.status === 'resolved') {
            // 三次 CAS 都被并发写入抢先：尚未触碰冲突库状态，抛出最后一次 CAS 冲突交给调用方。
            throw lastWriteError ?? txError('REVISION_CONFLICT', 'resolution write kept conflicting with concurrent edits', { operationId, candidateId, reason: 'stale-edit-baseline' });
          } else {
            resolved = await conflicts.resolveCandidate({ ...finalArgs, access: authAccess });
          }
        }
      } else {
        resolved = await conflicts.resolveCandidate({ ...resolveArgs, access: authAccess, applyWrite });
      }
      if (resolved && (resolved.status === 'resolved' || resolved.status === 'deferred')) {
        conflictResolutionReplay.set(operationId, { scopeId: activeScopeId, fingerprint, args: replayArgs });
      }
      if (resolved && resolved.mergedRevision === undefined && (resolved.status === 'resolved') && typeof resolved.resultRevision === 'string') {
        return { ...resolved, mergedRevision: resolved.resultRevision };
      }
      return resolved;
    });
    return outcome;
  }

  async function readApprovedCommit(operationId, approvalDigest) {
    const entry = await store.readApprovedCommit(operationId, approvalDigest);
    return entry && { approvedAt: entry.approvedAt, result: scopedReceipt(entry.result) };
  }
  return Object.freeze({
    readPersona, readCore, readCoreView, readIndexSnapshot, readTopic, listTopics, search, mutate, readApprovedCommit,
    activeScopeId, editBaselineTracker: baselineTracker, txMode: txEnabled,
    captureEditBaseline, captureCommittedBaseline,
    readReceipt, queryReceipt, listReceipts, retryRefresh, retryReceiptRefresh,
    ...(conflictEnabled ? {
      conflictMode: true, conflictStore: conflicts,
      listConflictCandidates, readConflictCandidate, resolveConflictCandidate, listResolutionHistory,
    } : {}),
  });
}

// Shiori 0.7-05（T19–T21）· 后台任务租约与任期存储
//
// 契约：
// - createTaskLeaseStore 用 path-canon 的 resolveWithLinks 归一物理 dataRoot（覆盖 Windows
//   大小写与 Junction 别名），租约账本落在 <dataRoot>/.shiori-bg-leases/state.json。
// - 每次领取/续约/复核/完成/释放都是短事务：ensureRoot → withLock(rootReal) → 读账本 →
//   校验/变更 → 同目录临时文件 + fsync + atomicReplace 整文件替换。不占长期写席位。
// - 目录链与状态文件逐级 lstat + realpath 核验：符号链接/Junction、悬空链接、非普通
//   文件/目录、越根真实路径、0 字节、非法 UTF-8、坏 JSON、结构不一致 → fail-closed
//   抛结构化 StorageError（LEASE_UNAVAILABLE / STALE_TERM / LEASE_LOST / ...）。
// - 任期 term 严格单调递增；markCommitted 只在当前有效任期内成立；同 operationId
//   同载荷幂等，异载荷 OPERATION_CONFLICT；接管/释放/完成后旧任期的续约、复核、
//   提交、释放全部拒绝且不触碰新任期状态。
// - timeline 只记 instanceId 的 SHA-256 脱敏摘要（domain 分隔 'shiori-instance:'），
//   不把原始 instanceId 写进时序事件；holderInstanceId 保存在租约记录本身以支持比对。
// - 不静默兜底：now 返回非法值/抛错/时钟回退 → LEASE_UNAVAILABLE；写入失败不吞。
//
// 说明：receipt / meta 是调用方给的诊断回执与元数据，本模块只做严格 JSON 安全化
// （仅 null/boolean/string/有限 number/纯对象/数组，限深度、节点数与字节数，拒绝
//  __proto__ 键、循环、函数、symbol、bigint、非有限数）后原样保存；不解释其业务语义。

import { promises as fsp } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { StorageError, invalidInput } from './errors.mjs';
import {
  atomicReplace,
  decodeUtf8Strict,
  isCanonicalIso,
  sha256Buffer,
  sleep,
  stableStringify,
} from './fsutil.mjs';
import { withLock } from './lockfile.mjs';
import { comparableRoot, resolveWithLinks } from './path-canon.mjs';
import { validateOperationId, validateScopeId } from './paths.mjs';

/** 提交/续约/复核/释放时发现任期已不是当前有效任期（被接管、被释放、已被其他任期取代）。 */
export const STALE_TERM = 'STALE_TERM';
/** 当前任期本身已结束或过期，不再持有租约。 */
export const LEASE_LOST = 'LEASE_LOST';
/** 租约/账本状态不可确认（文件损坏、符号链接、越根、时钟异常、写入失败）。 */
export const LEASE_UNAVAILABLE = 'LEASE_UNAVAILABLE';
/** 同一 operationId 已用于不同载荷的完成确认。 */
export const OPERATION_CONFLICT = 'OPERATION_CONFLICT';

/** 0.7-05 覆盖的后台整理任务类型（T19 四类：归组 / 遗忘 / 温度更新 / 索引重建）。 */
export const TASK_TYPES = Object.freeze(['organize', 'forgetting', 'temperature', 'index-rebuild']);
export const TASK_LEASE_DIR_NAME = '.shiori-bg-leases';
export const TASK_LEASE_STATE_FILE = 'state.json';
export const TASK_LEASE_VERSION = 1;
/** 未显式给出 leaseTtlMs 时的默认租期（毫秒）。 */
export const DEFAULT_LEASE_TTL_MS = 60_000;
export const LEASE_STATUSES = Object.freeze(['active', 'completed', 'released']);
export const TIMELINE_TYPES = Object.freeze(['acquired', 'renewed', 'takeover', 'committed', 'released']);

const TASK_TYPE_SET = new Set(TASK_TYPES);
const STATUS_SET = new Set(LEASE_STATUSES);
const TIMELINE_TYPE_SET = new Set(TIMELINE_TYPES);
const MAX_INSTANCE_ID_CHARS = 256;
const MAX_TASK_ID_CHARS = 128;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const MAX_EFFECT_DIGEST_CHARS = 256;
const MAX_RELEASE_REASON_CHARS = 512;
const TRANSIENT_IO_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const MAX_WRITE_ATTEMPTS = 8;
const RECEIPT_LIMITS = Object.freeze({ maxBytes: 8192, maxDepth: 8, maxNodes: 1000 });
const META_LIMITS = Object.freeze({ maxBytes: 4096, maxDepth: 6, maxNodes: 500 });

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasControlChars(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function sha256Hex(text) {
  return sha256Buffer(Buffer.from(text, 'utf8'));
}

function instanceDigestOf(instanceId) {
  return sha256Hex('shiori-instance:' + instanceId);
}

function completionPayloadHash({ taskId, effectDigest, receipt }) {
  return sha256Hex(stableStringify({ taskId, effectDigest, receipt }));
}

// ---------------------------------------------------------------------------
// 结构化错误
// ---------------------------------------------------------------------------

function leaseUnavailable(where, message, details = {}, cause = undefined) {
  const err = new StorageError(LEASE_UNAVAILABLE, where + ': ' + message, {
    reasonCode: LEASE_UNAVAILABLE,
    where,
    ...details,
  });
  if (cause !== undefined) {
    err.cause = cause;
    const ioCode = cause?.details?.ioCode ?? (typeof cause?.code === 'string' ? cause.code : null);
    if (typeof ioCode === 'string') err.details.ioCode = ioCode;
  }
  return err;
}

function leaseReject(code, message, details = {}) {
  return new StorageError(code, message, { reasonCode: code, ...details });
}

function corruptState(detail, cause = undefined) {
  return leaseUnavailable('state', '租约账本损坏或结构不一致（' + detail + '），按 fail-closed 拒绝', { reason: 'corrupt-state', detail }, cause);
}

// ---------------------------------------------------------------------------
// 输入校验
// ---------------------------------------------------------------------------

function validateTaskType(taskType, where = 'taskType') {
  if (typeof taskType !== 'string' || !TASK_TYPE_SET.has(taskType)) {
    throw invalidInput(where + ': taskType 必须是 ' + TASK_TYPES.join(' / ') + ' 之一', {
      reason: 'invalid-task-type',
      allowed: [...TASK_TYPES],
    });
  }
  return taskType;
}

function validateTaskId(taskId) {
  if (typeof taskId !== 'string' || taskId.length === 0 || taskId.length > MAX_TASK_ID_CHARS || !TASK_ID_RE.test(taskId)) {
    throw invalidInput('taskId 非法：必须是字母数字开头、只含字母/数字/点/下划线/冒号/连字符、≤128 的字符串', {
      reason: 'invalid-task-id',
    });
  }
  return taskId;
}

function validateLeaseScopeId(scopeId, where) {
  if (typeof scopeId !== 'string' || scopeId.length === 0) {
    throw invalidInput(where + ': scopeId 必须是非空字符串', { reason: 'invalid-scope-id' });
  }
  return validateScopeId(scopeId);
}

function validateInstanceId(instanceId) {
  if (typeof instanceId !== 'string' || instanceId.length === 0 || instanceId.length > MAX_INSTANCE_ID_CHARS || hasControlChars(instanceId)) {
    throw invalidInput('instanceId 必须是非空字符串（≤256，不含控制字符）', { reason: 'invalid-instance-id' });
  }
  return instanceId;
}

function validateTerm(term, where) {
  if (typeof term !== 'number' || !Number.isInteger(term) || term < 1) {
    throw invalidInput(where + ': term 必须是 ≥1 的整数', { reason: 'invalid-term' });
  }
  return term;
}

function validateTtl(leaseTtlMs, where) {
  const ttl = leaseTtlMs === undefined ? DEFAULT_LEASE_TTL_MS : leaseTtlMs;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl <= 0) {
    throw invalidInput(where + ': leaseTtlMs 必须是正整数（毫秒）', { reason: 'invalid-lease-ttl' });
  }
  if (Math.abs(ttl) > 8.64e15) {
    throw invalidInput(where + ': leaseTtlMs 超出可表示时间范围', { reason: 'invalid-lease-ttl' });
  }
  return ttl;
}

function validateEffectDigest(effectDigest) {
  if (
    typeof effectDigest !== 'string' ||
    effectDigest.length === 0 ||
    effectDigest.length > MAX_EFFECT_DIGEST_CHARS ||
    hasControlChars(effectDigest)
  ) {
    throw invalidInput('effectDigest 必须是非空字符串（≤256，不含控制字符）', { reason: 'invalid-effect-digest' });
  }
  return effectDigest;
}

function validateReleaseReason(reason, where) {
  if (reason === undefined || reason === null) return null;
  if (typeof reason !== 'string' || reason.length === 0 || reason.length > MAX_RELEASE_REASON_CHARS || hasControlChars(reason)) {
    throw invalidInput(where + ': reason 必须是非空字符串（≤512，不含控制字符）或省略', { reason: 'invalid-reason' });
  }
  return reason;
}

function canonicalDataRoot(root, where) {
  if (typeof root !== 'string' || root.length === 0 || root.trim() !== root || !path.isAbsolute(root)) {
    throw invalidInput(where + ': dataRoot 必须是非空绝对路径字符串', { reason: 'invalid-data-root' });
  }
  try {
    return resolveWithLinks(path.resolve(root));
  } catch (err) {
    throw invalidInput(where + ': 无法归一物理 dataRoot（' + (err?.message ?? String(err)) + '）', {
      reason: 'invalid-data-root',
      dataRoot: root,
    });
  }
}

function computeExpiry(nowMs, leaseTtlMs, where) {
  const expiryMs = nowMs + leaseTtlMs;
  if (!Number.isFinite(expiryMs) || Math.abs(expiryMs) > 8.64e15) {
    throw invalidInput(where + ': leaseTtlMs 使到期时间超出可表示范围', { reason: 'invalid-lease-ttl' });
  }
  return new Date(expiryMs).toISOString();
}

// ---------------------------------------------------------------------------
// 严格 JSON 安全化（receipt / meta）
// ---------------------------------------------------------------------------

function cloneJsonSafe(value, where, limits, fail, depth = 0, stats = undefined) {
  const st = stats ?? { nodes: 0, seen: new Set() };
  st.nodes += 1;
  if (st.nodes > limits.maxNodes) throw fail(where + ' 节点数超过 ' + limits.maxNodes);
  if (depth > limits.maxDepth) throw fail(where + ' 嵌套超过 ' + limits.maxDepth + ' 层');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw fail(where + ' 含非有限数字');
    return value;
  }
  if (Array.isArray(value)) {
    if (st.seen.has(value)) throw fail(where + ' 含循环引用');
    st.seen.add(value);
    const out = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      out.push(item === undefined ? null : cloneJsonSafe(item, where + '[' + i + ']', limits, fail, depth + 1, st));
    }
    st.seen.delete(value);
    return out;
  }
  if (isPlainObject(value)) {
    if (st.seen.has(value)) throw fail(where + ' 含循环引用');
    st.seen.add(value);
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === '__proto__') throw fail(where + ' 含禁用键 __proto__');
      const item = value[key];
      if (item === undefined) continue;
      out[key] = cloneJsonSafe(item, where + '.' + key, limits, fail, depth + 1, st);
    }
    st.seen.delete(value);
    return out;
  }
  throw fail(where + ' 含不可序列化值（' + typeof value + '）');
}

function sanitizeExternalJson(value, where, limits, reason) {
  const fail = (detail) => invalidInput(where + ' 非法：' + detail, { reason, detail });
  let clone;
  try {
    clone = cloneJsonSafe(value, where, limits, fail);
  } catch (err) {
    if (err instanceof StorageError) throw err;
    throw invalidInput(where + ' 非法：' + (err?.message ?? String(err)), { reason });
  }
  const bytes = Buffer.byteLength(JSON.stringify(clone), 'utf8');
  if (bytes > limits.maxBytes) {
    throw invalidInput(where + ' 序列化后 ' + bytes + ' 字节，超过上限 ' + limits.maxBytes + ' 字节', {
      reason,
      bytes,
      maxBytes: limits.maxBytes,
    });
  }
  return clone;
}

// ---------------------------------------------------------------------------
// 账本结构校验（读取与落盘前自检共用）
// ---------------------------------------------------------------------------

function emptyState() {
  return { version: TASK_LEASE_VERSION, tasks: {} };
}

function expectIso(value, what) {
  if (!isCanonicalIso(value)) throw corruptState(what + ' 不是规范 ISO 时间');
  return value;
}

function expectPositiveInt(value, what) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw corruptState(what + ' 不是正整数');
  }
  return value;
}

function normalizeTimelineEntry(raw, index, recordTerm) {
  const at = 'timeline[' + index + ']';
  if (!isPlainObject(raw)) throw corruptState(at + ' 非对象');
  const seq = expectPositiveInt(raw.seq, at + '.seq');
  if (seq !== index + 1) throw corruptState(at + '.seq 不连续');
  if (typeof raw.type !== 'string' || !TIMELINE_TYPE_SET.has(raw.type)) throw corruptState(at + '.type 非法');
  const term = expectPositiveInt(raw.term, at + '.term');
  if (term > recordTerm) throw corruptState(at + '.term 超过当前任期');
  const iso = expectIso(raw.at, at + '.at');
  if (typeof raw.instanceDigest !== 'string' || !HEX64_RE.test(raw.instanceDigest)) {
    throw corruptState(at + '.instanceDigest 不是 64 位小写 hex 摘要');
  }
  const entry = { seq, type: raw.type, term, at: iso, instanceDigest: raw.instanceDigest };
  if (raw.type === 'takeover') {
    const previousTerm = expectPositiveInt(raw.previousTerm, at + '.previousTerm');
    if (previousTerm !== term - 1) throw corruptState(at + '.previousTerm 必须等于 term-1');
    entry.previousTerm = previousTerm;
  } else if (raw.previousTerm !== undefined) {
    throw corruptState(at + '.previousTerm 只允许出现在 takeover 事件');
  }
  if (raw.operationId !== undefined) {
    if (typeof raw.operationId !== 'string') throw corruptState(at + '.operationId 非字符串');
    try {
      validateOperationId(raw.operationId);
    } catch (err) {
      throw corruptState(at + '.operationId 非法', err);
    }
    entry.operationId = raw.operationId;
  }
  if (raw.meta !== undefined) {
    let meta;
    try {
      meta = sanitizeExternalJson(raw.meta, 'meta', META_LIMITS, 'invalid-meta');
    } catch (err) {
      throw corruptState(at + '.meta 非法', err);
    }
    entry.meta = meta;
  }
  if (raw.type === 'released') {
    if (!Object.hasOwn(raw, 'reason')) throw corruptState(at + ' released 事件缺少 reason');
    if (raw.reason !== null) {
      if (typeof raw.reason !== 'string' || raw.reason.length === 0 || raw.reason.length > MAX_RELEASE_REASON_CHARS || hasControlChars(raw.reason)) {
        throw corruptState(at + '.reason 非法');
      }
      entry.reason = raw.reason;
    } else {
      entry.reason = null;
    }
  } else if (raw.reason !== undefined) {
    if (raw.reason !== null && typeof raw.reason !== 'string') throw corruptState(at + '.reason 非法');
    entry.reason = raw.reason;
  }
  return entry;
}

function normalizeStoredRecord(raw, taskId) {
  const at = 'task[' + taskId + ']';
  if (!isPlainObject(raw)) throw corruptState(at + ' 记录非对象');
  if (raw.taskId !== taskId) throw corruptState(at + '.taskId 与键不一致');
  if (typeof raw.scopeId !== 'string') throw corruptState(at + '.scopeId 非字符串');
  let scopeId;
  try {
    scopeId = validateScopeId(raw.scopeId);
  } catch (err) {
    throw corruptState(at + '.scopeId 非法', err);
  }
  if (scopeId !== raw.scopeId) throw corruptState(at + '.scopeId 非规范');
  if (typeof raw.taskType !== 'string' || !TASK_TYPE_SET.has(raw.taskType)) throw corruptState(at + '.taskType 非法');
  const term = expectPositiveInt(raw.term, at + '.term');
  if (typeof raw.status !== 'string' || !STATUS_SET.has(raw.status)) throw corruptState(at + '.status 非法');
  const status = raw.status;
  if (
    typeof raw.holderInstanceId !== 'string' ||
    raw.holderInstanceId.length === 0 ||
    raw.holderInstanceId.length > MAX_INSTANCE_ID_CHARS ||
    hasControlChars(raw.holderInstanceId)
  ) {
    throw corruptState(at + '.holderInstanceId 非法');
  }
  const holderInstanceId = raw.holderInstanceId;
  const acquiredAt = expectIso(raw.acquiredAt, at + '.acquiredAt');
  const renewedAt = expectIso(raw.renewedAt, at + '.renewedAt');
  const expiresAt = expectIso(raw.expiresAt, at + '.expiresAt');
  const leaseTtlMs = raw.leaseTtlMs;
  if (typeof leaseTtlMs !== 'number' || !Number.isInteger(leaseTtlMs) || leaseTtlMs <= 0) {
    throw corruptState(at + '.leaseTtlMs 非法');
  }
  const acqMs = Date.parse(acquiredAt);
  const renMs = Date.parse(renewedAt);
  const expMs = Date.parse(expiresAt);
  if (renMs < acqMs) throw corruptState(at + ' renewedAt 早于 acquiredAt');
  if (expMs !== renMs + leaseTtlMs) throw corruptState(at + ' expiresAt 与 renewedAt+leaseTtlMs 不一致');
  const createdAt = expectIso(raw.createdAt, at + '.createdAt');
  const updatedAt = expectIso(raw.updatedAt, at + '.updatedAt');
  const createdMs = Date.parse(createdAt);
  const updatedMs = Date.parse(updatedAt);
  if (createdMs > acqMs) throw corruptState(at + ' createdAt 晚于 acquiredAt');
  if (!Array.isArray(raw.timeline) || raw.timeline.length === 0) throw corruptState(at + '.timeline 缺失或为空');
  const timeline = raw.timeline.map((entry, i) => normalizeTimelineEntry(entry, i, term));
  for (let i = 0; i < timeline.length; i++) {
    const entry = timeline[i];
    const prev = i === 0 ? null : timeline[i - 1];
    if (prev === null) {
      if (entry.term !== 1 || entry.type !== 'acquired') throw corruptState(at + ' timeline 首条必须是 term=1 的 acquired');
      continue;
    }
    if (entry.term === prev.term) {
      if (entry.type === 'acquired' || entry.type === 'takeover') throw corruptState(at + ' timeline 同一任期出现重复领取事件');
    } else if (entry.term === prev.term + 1) {
      if (entry.type === 'takeover') {
        if (prev.type === 'released' || prev.type === 'committed') throw corruptState(at + ' timeline takeover 前一条事件不能是终态');
      } else if (entry.type === 'acquired') {
        if (prev.type !== 'released') throw corruptState(at + ' timeline 非 takeover 的任期递增必须紧跟 released');
      } else {
        throw corruptState(at + ' timeline 任期递增事件类型非法');
      }
    } else {
      throw corruptState(at + ' timeline term 非连续递增');
    }
    if (prev.type === 'released' || prev.type === 'committed') {
      // 终态事件之后只允许一种合法后继：released 之后由下一任期
      // 重新 acquired（releaseLease 不递增 term，重领 term=prevTerm+1）。
      // committed 之后任务永久完成，任何后续事件都视为损坏。
      const resumedAfterRelease = prev.type === 'released' && entry.term === prev.term + 1 && entry.type === 'acquired';
      if (!resumedAfterRelease) throw corruptState(at + ' timeline 终态事件之后只允许下一任期 acquired（released 后重领），实际为 ' + entry.type);
    }
  }
  const last = timeline[timeline.length - 1];
  if (last.term !== term) throw corruptState(at + ' timeline 末条 term 与当前 term 不一致');
  if (last.instanceDigest !== instanceDigestOf(holderInstanceId)) {
    throw corruptState(at + ' timeline 末条 instanceDigest 与 holder 不一致');
  }

  let completedAt = null;
  let releasedAt = null;
  let releaseReason = null;
  let completion = null;
  if (status === 'active') {
    if (raw.completedAt !== null || raw.releasedAt !== null || raw.releaseReason !== null || raw.completion !== null) {
      throw corruptState(at + ' active 记录携带终态字段');
    }
    if (updatedMs !== renMs) throw corruptState(at + ' active 记录 updatedAt 与 renewedAt 不一致');
    if (last.type !== 'acquired' && last.type !== 'takeover' && last.type !== 'renewed') {
      throw corruptState(at + ' timeline 末条类型与 active 状态不一致');
    }
  } else if (status === 'completed') {
    completedAt = expectIso(raw.completedAt, at + '.completedAt');
    if (raw.releasedAt !== null || raw.releaseReason !== null) throw corruptState(at + ' completed 记录携带 released 字段');
    const completedMs = Date.parse(completedAt);
    if (updatedMs !== completedMs) throw corruptState(at + ' completed 记录 updatedAt 与 completedAt 不一致');
    if (completedMs >= expMs) throw corruptState(at + ' completedAt 不早于 expiresAt');
    if (!isPlainObject(raw.completion)) throw corruptState(at + '.completion 非法');
    const c = raw.completion;
    if (c.term !== term) throw corruptState(at + '.completion.term 与当前 term 不一致');
    if (typeof c.operationId !== 'string') throw corruptState(at + '.completion.operationId 非字符串');
    try {
      validateOperationId(c.operationId);
    } catch (err) {
      throw corruptState(at + '.completion.operationId 非法', err);
    }
    let effectDigest;
    try {
      effectDigest = validateEffectDigest(c.effectDigest);
    } catch (err) {
      throw corruptState(at + '.completion.effectDigest 非法', err);
    }
    let receipt;
    try {
      receipt = sanitizeExternalJson(c.receipt, 'receipt', RECEIPT_LIMITS, 'invalid-receipt');
    } catch (err) {
      throw corruptState(at + '.completion.receipt 非法', err);
    }
    const payloadHash = completionPayloadHash({ taskId, effectDigest, receipt });
    if (c.payloadHash !== payloadHash) throw corruptState(at + '.completion.payloadHash 与载荷不一致');
    const committedAt = expectIso(c.committedAt, at + '.completion.committedAt');
    if (committedAt !== completedAt) throw corruptState(at + '.completion.committedAt 与 completedAt 不一致');
    if (last.type !== 'committed') throw corruptState(at + ' timeline 末条类型与 completed 状态不一致');
    if (last.operationId !== c.operationId) throw corruptState(at + ' timeline 末条 operationId 与 completion 不一致');
    completion = { term, operationId: c.operationId, effectDigest, receipt, payloadHash, committedAt };
  } else {
    releasedAt = expectIso(raw.releasedAt, at + '.releasedAt');
    if (raw.completedAt !== null || raw.completion !== null) throw corruptState(at + ' released 记录携带 completed 字段');
    if (raw.releaseReason !== null) {
      if (
        typeof raw.releaseReason !== 'string' ||
        raw.releaseReason.length === 0 ||
        raw.releaseReason.length > MAX_RELEASE_REASON_CHARS ||
        hasControlChars(raw.releaseReason)
      ) {
        throw corruptState(at + '.releaseReason 非法');
      }
      releaseReason = raw.releaseReason;
    }
    const relMs = Date.parse(releasedAt);
    if (relMs < renMs || relMs >= expMs) throw corruptState(at + ' releasedAt 超出当前租约窗口');
    if (updatedMs !== relMs) throw corruptState(at + ' released 记录 updatedAt 与 releasedAt 不一致');
    if (last.type !== 'released') throw corruptState(at + ' timeline 末条类型与 released 状态不一致');
    if ((last.reason ?? null) !== releaseReason) throw corruptState(at + ' timeline 末条 reason 与 releaseReason 不一致');
  }

  return {
    taskId,
    scopeId,
    taskType: raw.taskType,
    term,
    status,
    holderInstanceId,
    acquiredAt,
    renewedAt,
    expiresAt,
    leaseTtlMs,
    completedAt,
    releasedAt,
    releaseReason,
    completion,
    timeline,
    createdAt,
    updatedAt,
  };
}

function normalizeState(raw) {
  if (!isPlainObject(raw)) throw corruptState('根状态非对象');
  if (raw.version !== TASK_LEASE_VERSION) throw corruptState('version 必须为 ' + TASK_LEASE_VERSION);
  if (!isPlainObject(raw.tasks)) throw corruptState('tasks 非对象');
  const tasks = {};
  for (const key of Object.keys(raw.tasks)) {
    if (typeof key !== 'string' || key.length === 0 || key.length > MAX_TASK_ID_CHARS || !TASK_ID_RE.test(key)) {
      throw corruptState('tasks 键非法：' + key);
    }
    tasks[key] = normalizeStoredRecord(raw.tasks[key], key);
  }
  return { version: TASK_LEASE_VERSION, tasks };
}

// ---------------------------------------------------------------------------
// buildTaskKey：规范任务标识
// ---------------------------------------------------------------------------

/**
 * 由库标识（libraryId，或归一物理 dataRoot）、scopeId、taskType、windowKey（评估窗口或
 * 目标版本）确定性派生规范 taskId『tl-<sha256>』。同输入恒等，任一维度不同即不同，
 * 不依赖本机进程、时间或实例。
 */
export function buildTaskKey(input) {
  const where = 'buildTaskKey';
  if (!isPlainObject(input)) throw invalidInput(where + ': 参数必须是对象');
  const { libraryId, dataRoot, scopeId, taskType, windowKey } = input;
  let library;
  if (libraryId !== undefined && libraryId !== null) {
    if (
      typeof libraryId !== 'string' ||
      libraryId.length === 0 ||
      libraryId.length > 256 ||
      libraryId.trim() !== libraryId ||
      hasControlChars(libraryId)
    ) {
      throw invalidInput(where + ': libraryId 必须是非空字符串（≤256，无首尾空白/控制字符）', {
        reason: 'invalid-library-id',
      });
    }
    library = 'library:' + libraryId;
  } else if (dataRoot !== undefined) {
    library = 'data-root:' + comparableRoot(canonicalDataRoot(dataRoot, where));
  } else {
    throw invalidInput(where + ': 需要 libraryId 或 dataRoot 作为库标识', { reason: 'missing-library' });
  }
  const scope = validateLeaseScopeId(scopeId, where);
  const type = validateTaskType(taskType, where);
  let windowNorm;
  if (typeof windowKey === 'string') {
    if (windowKey.length === 0 || windowKey.length > 256 || hasControlChars(windowKey)) {
      throw invalidInput(where + ': windowKey 字符串必须非空（≤256，不含控制字符）', { reason: 'invalid-window-key' });
    }
    windowNorm = ['string', windowKey];
  } else if (typeof windowKey === 'number') {
    if (!Number.isFinite(windowKey)) {
      throw invalidInput(where + ': windowKey 数字必须有限', { reason: 'invalid-window-key' });
    }
    windowNorm = ['number', windowKey];
  } else {
    throw invalidInput(where + ': windowKey 必须是非空字符串或有限数字', { reason: 'invalid-window-key' });
  }
  const material = ['shiori-0.7-task-lease-v1', library, scope, type, windowNorm];
  return 'tl-' + sha256Hex(stableStringify(material));
}

// ---------------------------------------------------------------------------
// 租约存储
// ---------------------------------------------------------------------------

export function createTaskLeaseStore(options = {}) {
  if (!isPlainObject(options)) throw invalidInput('createTaskLeaseStore: options 必须是对象');
  const rootReal = canonicalDataRoot(options.dataRoot, 'createTaskLeaseStore');
  const nowFn = options.now === undefined ? () => new Date() : options.now;
  if (typeof nowFn !== 'function') throw invalidInput('createTaskLeaseStore: now 必须是函数');
  const lockTimeoutMs = options.lockTimeoutMs === undefined ? 10_000 : options.lockTimeoutMs;
  const lockRetryMs = options.lockRetryMs === undefined ? 50 : options.lockRetryMs;
  if (typeof lockTimeoutMs !== 'number' || !Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0) {
    throw invalidInput('createTaskLeaseStore: lockTimeoutMs 必须是 ≥0 的有限数字');
  }
  if (typeof lockRetryMs !== 'number' || !Number.isFinite(lockRetryMs) || lockRetryMs <= 0) {
    throw invalidInput('createTaskLeaseStore: lockRetryMs 必须是 >0 的有限数字');
  }

  const leaseDir = path.join(rootReal, TASK_LEASE_DIR_NAME);
  const statePath = path.join(leaseDir, TASK_LEASE_STATE_FILE);

  function sampleNow(where) {
    let raw;
    try {
      raw = nowFn();
    } catch (err) {
      throw leaseUnavailable(where, '可信时钟 now() 调用抛错，拒绝判定租约状态', { reason: 'clock-error' }, err);
    }
    let ms;
    if (raw instanceof Date) {
      ms = raw.getTime();
    } else if (typeof raw === 'number') {
      ms = new Date(raw).getTime();
    } else if (typeof raw === 'string') {
      if (!isCanonicalIso(raw)) {
        throw leaseUnavailable(where, '可信时钟返回的时间串不是规范 ISO，拒绝判定租约状态', { reason: 'clock-invalid' });
      }
      ms = Date.parse(raw);
    } else {
      throw leaseUnavailable(where, '可信时钟返回非法值（' + typeof raw + '），拒绝判定租约状态', { reason: 'clock-invalid' });
    }
    if (!Number.isFinite(ms) || ms < 0 || Math.abs(ms) > 8.64e15) {
      throw leaseUnavailable(where, '可信时钟返回不可用时间（NaN/负数/超范围），拒绝判定租约状态', { reason: 'clock-invalid' });
    }
    return { ms, iso: new Date(ms).toISOString() };
  }

  function assertClockNotRegressed(now, record, where) {
    const lastMs = Date.parse(record.updatedAt);
    if (now.ms < lastMs) {
      throw leaseUnavailable(
        where,
        '可信时钟回退：now=' + now.iso + ' 早于该租约最近写入时间 ' + record.updatedAt + '，状态不明拒绝继续',
        { reason: 'clock-regressed', taskId: record.taskId, now: now.iso, lastWriteAt: record.updatedAt },
      );
    }
  }

  function staleTerm(where, taskId, term, record, reason) {
    const details = { reasonCode: STALE_TERM, where, reason, taskId, term };
    if (record !== null && record !== undefined) {
      details.currentTerm = record.term;
      details.status = record.status;
      details.expiresAt = record.expiresAt;
    }
    return new StorageError(STALE_TERM, where + ': 任期 ' + term + ' 无效或已失效（' + reason + '），拒绝', details);
  }

  function requireRecord(state, taskId, code, where, reason) {
    if (!Object.hasOwn(state.tasks, taskId)) {
      const err = new StorageError(code, where + ': 没有 taskId=' + taskId + ' 的租约记录（' + reason + '）', {
        reasonCode: code,
        where,
        reason,
        taskId,
      });
      throw err;
    }
    return state.tasks[taskId];
  }

  async function lstatOrNull(target, where) {
    try {
      return await fsp.lstat(target);
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw leaseUnavailable(
        where,
        'lstat 失败（' + (err?.code ?? err?.message ?? 'unknown') + '），状态不明拒绝继续',
        { reason: 'io-error', op: 'lstat' },
        err,
      );
    }
  }

  function assertOrdinaryDirectory(st, target, where) {
    if (st.isSymbolicLink()) {
      throw leaseUnavailable(where, '路径是符号链接/联接点，拒绝（' + target + '）', { reason: 'symlink-rejected' });
    }
    if (!st.isDirectory()) {
      throw leaseUnavailable(where, '路径不是普通目录（' + target + '）', { reason: 'not-directory' });
    }
  }

  function assertOrdinaryFile(st, target, where) {
    if (st.isSymbolicLink()) {
      throw leaseUnavailable(where, '状态文件是符号链接/联接点，拒绝（' + target + '）', { reason: 'symlink-rejected' });
    }
    if (!st.isFile()) {
      throw leaseUnavailable(where, '状态文件不是普通文件（' + target + '）', { reason: 'not-file' });
    }
  }

  async function assertRealPathSame(target, where) {
    let real;
    try {
      real = await fsp.realpath(target);
    } catch (err) {
      throw leaseUnavailable(
        where,
        'realpath 失败（' + (err?.code ?? err?.message ?? 'unknown') + '）',
        { reason: 'realpath-failed' },
        err,
      );
    }
    if (comparableRoot(real) !== comparableRoot(target)) {
      throw leaseUnavailable(where, '真实路径越出预期根（' + target + ' → ' + real + '），拒绝', { reason: 'escaped-root' });
    }
  }

  async function loadStateReadOnly(where) {
    const rootSt = await lstatOrNull(rootReal, where);
    if (rootSt === null) return emptyState();
    assertOrdinaryDirectory(rootSt, rootReal, where);
    await assertRealPathSame(rootReal, where);
    const dirSt = await lstatOrNull(leaseDir, where);
    if (dirSt === null) return emptyState();
    assertOrdinaryDirectory(dirSt, leaseDir, where);
    await assertRealPathSame(leaseDir, where);
    const fileSt = await lstatOrNull(statePath, where);
    if (fileSt === null) {
      throw leaseUnavailable(where, '租约目录存在但 state.json 缺失，拒绝当作空账本', { reason: 'state-missing' });
    }
    assertOrdinaryFile(fileSt, statePath, where);
    await assertRealPathSame(statePath, where);
    let buf;
    try {
      buf = await fsp.readFile(statePath);
    } catch (err) {
      throw leaseUnavailable(
        where,
        '读取 state.json 失败（' + (err?.code ?? err?.message ?? 'unknown') + '）',
        { reason: 'read-failed' },
        err,
      );
    }
    if (buf.length === 0) {
      throw leaseUnavailable(where, 'state.json 为 0 字节，拒绝按空账本处理', { reason: 'empty-state' });
    }
    let text;
    try {
      text = decodeUtf8Strict(buf, statePath);
    } catch (err) {
      throw leaseUnavailable(where, 'state.json 不是合法 UTF-8', { reason: 'invalid-utf8' }, err);
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      throw leaseUnavailable(where, 'state.json 不是合法 JSON（' + (err?.message ?? String(err)) + '）', { reason: 'corrupt-json' }, err);
    }
    try {
      return normalizeState(raw);
    } catch (err) {
      if (err instanceof StorageError && err.code === LEASE_UNAVAILABLE) throw err;
      throw corruptState('校验时异常：' + (err?.message ?? String(err)), err);
    }
  }

  async function ensureRootForWrite() {
    try {
      await fsp.mkdir(rootReal, { recursive: true });
    } catch (err) {
      throw leaseUnavailable(
        'init',
        '无法创建 dataRoot（' + (err?.code ?? err?.message ?? 'unknown') + '）',
        { reason: 'root-mkdir-failed' },
        err,
      );
    }
    const st = await lstatOrNull(rootReal, 'init');
    if (st === null) throw leaseUnavailable('init', 'dataRoot 创建后仍不存在', { reason: 'root-missing' });
    assertOrdinaryDirectory(st, rootReal, 'init');
    await assertRealPathSame(rootReal, 'init');
  }

  async function ensureLeaseDirForWrite() {
    let dirSt = await lstatOrNull(leaseDir, 'init');
    if (dirSt !== null) {
      assertOrdinaryDirectory(dirSt, leaseDir, 'init');
      await assertRealPathSame(leaseDir, 'init');
      return;
    }
    const staging = path.join(
      rootReal,
      '.' + TASK_LEASE_DIR_NAME + '.init-' + process.pid + '-' + Date.now() + '-' + randomBytes(4).toString('hex'),
    );
    try {
      await fsp.mkdir(staging);
    } catch (err) {
      throw leaseUnavailable(
        'init',
        '无法创建租约目录 staging（' + (err?.code ?? err?.message ?? 'unknown') + '）',
        { reason: 'init-failed' },
        err,
      );
    }
    let published = false;
    try {
      await writeStateFile(path.join(staging, TASK_LEASE_STATE_FILE), emptyState(), 'init');
      try {
        await fsp.rename(staging, leaseDir);
        published = true;
      } catch (err) {
        const raced = await lstatOrNull(leaseDir, 'init');
        if (raced === null) {
          throw leaseUnavailable(
            'init',
            '初始化租约目录失败（' + (err?.code ?? err?.message ?? 'unknown') + '）',
            { reason: 'init-failed' },
            err,
          );
        }
      }
    } finally {
      if (!published) await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
    dirSt = await lstatOrNull(leaseDir, 'init');
    if (dirSt === null) throw leaseUnavailable('init', '租约目录发布后仍不存在', { reason: 'init-missing' });
    assertOrdinaryDirectory(dirSt, leaseDir, 'init');
    await assertRealPathSame(leaseDir, 'init');
  }

  async function writeStateFile(target, state, where) {
    const payload = JSON.stringify({ version: TASK_LEASE_VERSION, tasks: state.tasks }, null, 2) + '\n';
    const buf = Buffer.from(payload, 'utf8');
    let reparsed;
    try {
      reparsed = JSON.parse(payload);
    } catch (err) {
      throw leaseUnavailable(where, '待写入账本序列化自检失败', { reason: 'self-check-failed' }, err);
    }
    normalizeState(reparsed);
    let lastErr;
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      try {
        await atomicReplace(target, buf);
        return;
      } catch (err) {
        lastErr = err;
        const code = err?.cause?.code ?? err?.details?.ioCode ?? err?.code;
        if (!TRANSIENT_IO_CODES.has(code)) break;
        await sleep(10 * (attempt + 1));
      }
    }
    const code = lastErr?.cause?.code ?? lastErr?.details?.ioCode ?? lastErr?.code ?? lastErr?.message ?? 'unknown';
    throw leaseUnavailable(where, '写入账本失败（' + code + '），拒绝静默成功', { reason: 'write-failed' }, lastErr);
  }

  async function runWrite(where, fn) {
    await ensureRootForWrite();
    try {
      return await withLock(rootReal, { timeoutMs: lockTimeoutMs, retryMs: lockRetryMs }, async () => {
        await ensureLeaseDirForWrite();
        const state = await loadStateReadOnly(where);
        return await fn(state);
      });
    } catch (err) {
      if (err instanceof StorageError) throw err;
      throw leaseUnavailable(where, '租约短事务异常中止（' + (err?.message ?? String(err)) + '）', { reason: 'unexpected' }, err);
    }
  }

  // -------------------------------------------------------------------------
  // 公开操作
  // -------------------------------------------------------------------------

  async function acquireLease(args) {
    const where = 'acquireLease';
    if (!isPlainObject(args)) throw invalidInput(where + ': 参数必须是对象');
    const taskId = validateTaskId(args.taskId);
    const scopeId = validateLeaseScopeId(args.scopeId, where);
    const taskType = validateTaskType(args.taskType, where);
    const instanceId = validateInstanceId(args.instanceId);
    const leaseTtlMs = validateTtl(args.leaseTtlMs, where);
    const operationId = args.operationId === undefined || args.operationId === null ? null : validateOperationId(args.operationId);
    const meta = args.meta === undefined ? undefined : sanitizeExternalJson(args.meta, 'meta', META_LIMITS, 'invalid-meta');
    return runWrite(where, async (state) => {
      const now = sampleNow(where);
      const existing = Object.hasOwn(state.tasks, taskId) ? state.tasks[taskId] : null;
      if (existing !== null) {
        if (existing.scopeId !== scopeId || existing.taskType !== taskType) {
          throw invalidInput(
            where + ': taskId ' + taskId + ' 已绑定 scopeId=' + existing.scopeId + ' / taskType=' + existing.taskType + '，与本次 scopeId=' + scopeId + ' / taskType=' + taskType + ' 不一致',
            { reason: 'task-identity-mismatch', taskId },
          );
        }
        assertClockNotRegressed(now, existing, where);
        if (existing.status === 'completed') {
          return {
            acquired: false,
            reason: 'already-completed',
            taskId,
            completedTerm: existing.term,
            effectDigest: existing.completion.effectDigest,
            receipt: clonePlain(existing.completion.receipt),
          };
        }
        if (existing.status === 'active' && now.ms < Date.parse(existing.expiresAt)) {
          return {
            acquired: false,
            reason: 'already-leased',
            taskId,
            activeTerm: existing.term,
            holderInstanceId: existing.holderInstanceId,
            expiresAt: existing.expiresAt,
          };
        }
      }
      const previousTerm = existing === null ? 0 : existing.term;
      const term = previousTerm + 1;
      const takeover = existing !== null && existing.status === 'active';
      const expiresAt = computeExpiry(now.ms, leaseTtlMs, where);
      const entry = {
        seq: existing === null ? 1 : existing.timeline.length + 1,
        type: takeover ? 'takeover' : 'acquired',
        term,
        at: now.iso,
        instanceDigest: instanceDigestOf(instanceId),
      };
      if (takeover) entry.previousTerm = previousTerm;
      if (operationId !== null) entry.operationId = operationId;
      if (meta !== undefined) entry.meta = meta;
      const record = {
        taskId,
        scopeId,
        taskType,
        term,
        status: 'active',
        holderInstanceId: instanceId,
        acquiredAt: now.iso,
        renewedAt: now.iso,
        expiresAt,
        leaseTtlMs,
        completedAt: null,
        releasedAt: null,
        releaseReason: null,
        completion: null,
        timeline: existing === null ? [entry] : [...existing.timeline, entry],
        createdAt: existing === null ? now.iso : existing.createdAt,
        updatedAt: now.iso,
      };
      state.tasks[taskId] = record;
      await writeStateFile(statePath, state, where);
      return {
        acquired: true,
        taskId,
        term,
        holderInstanceId: instanceId,
        status: 'active',
        previousTerm,
        takeover,
        acquiredAt: now.iso,
        renewedAt: now.iso,
        expiresAt,
        leaseTtlMs,
        operationId,
      };
    });
  }

  async function renewLease(args) {
    const where = 'renewLease';
    if (!isPlainObject(args)) throw invalidInput(where + ': 参数必须是对象');
    const taskId = validateTaskId(args.taskId);
    const instanceId = validateInstanceId(args.instanceId);
    const term = validateTerm(args.term, where);
    const leaseTtlMs = validateTtl(args.leaseTtlMs, where);
    return runWrite(where, async (state) => {
      const now = sampleNow(where);
      const record = requireRecord(state, taskId, LEASE_LOST, where, 'no-lease');
      assertClockNotRegressed(now, record, where);
      if (record.term !== term || record.holderInstanceId !== instanceId) {
        throw leaseReject(STALE_TERM, where + ': 任期 ' + term + ' 已失效（当前任期 ' + record.term + '，status=' + record.status + '），拒绝续约', {
          taskId,
          term,
          currentTerm: record.term,
          status: record.status,
        });
      }
      if (record.status !== 'active') {
        throw leaseReject(LEASE_LOST, where + ': 租约已结束（status=' + record.status + '），拒绝续约', {
          taskId,
          term,
          status: record.status,
        });
      }
      if (now.ms >= Date.parse(record.expiresAt)) {
        throw leaseReject(LEASE_LOST, where + ': 租约已于 ' + record.expiresAt + ' 到期，拒绝续约', {
          taskId,
          term,
          expiresAt: record.expiresAt,
        });
      }
      const expiresAt = computeExpiry(now.ms, leaseTtlMs, where);
      record.renewedAt = now.iso;
      record.expiresAt = expiresAt;
      record.leaseTtlMs = leaseTtlMs;
      record.updatedAt = now.iso;
      record.timeline.push({
        seq: record.timeline.length + 1,
        type: 'renewed',
        term,
        at: now.iso,
        instanceDigest: instanceDigestOf(instanceId),
      });
      await writeStateFile(statePath, state, where);
      return {
        renewed: true,
        taskId,
        term,
        holderInstanceId: instanceId,
        renewedAt: now.iso,
        expiresAt,
        leaseTtlMs,
      };
    });
  }

  async function assertTermActive(args) {
    const where = 'assertTermActive';
    if (!isPlainObject(args)) throw invalidInput(where + ': 参数必须是对象');
    const taskId = validateTaskId(args.taskId);
    const instanceId = validateInstanceId(args.instanceId);
    const term = validateTerm(args.term, where);
    const state = await loadStateReadOnly(where);
    const now = sampleNow(where);
    const record = Object.hasOwn(state.tasks, taskId) ? state.tasks[taskId] : null;
    if (record === null) throw staleTerm(where, taskId, term, null, 'no-lease');
    assertClockNotRegressed(now, record, where);
    if (record.term !== term || record.holderInstanceId !== instanceId) {
      throw staleTerm(where, taskId, term, record, 'term-or-holder-mismatch');
    }
    if (record.status !== 'active') {
      throw staleTerm(where, taskId, term, record, record.status === 'completed' ? 'completed' : 'released');
    }
    if (now.ms >= Date.parse(record.expiresAt)) {
      throw staleTerm(where, taskId, term, record, 'expired');
    }
    return {
      active: true,
      ok: true,
      taskId,
      term,
      holderInstanceId: instanceId,
      expiresAt: record.expiresAt,
      renewedAt: record.renewedAt,
    };
  }

  async function markCommitted(args) {
    const where = 'markCommitted';
    if (!isPlainObject(args)) throw invalidInput(where + ': 参数必须是对象');
    const taskId = validateTaskId(args.taskId);
    const instanceId = validateInstanceId(args.instanceId);
    const term = validateTerm(args.term, where);
    const operationId = validateOperationId(args.operationId);
    const effectDigest = validateEffectDigest(args.effectDigest);
    const receipt = sanitizeExternalJson(args.receipt === undefined ? null : args.receipt, 'receipt', RECEIPT_LIMITS, 'invalid-receipt');
    const payloadHash = completionPayloadHash({ taskId, effectDigest, receipt });
    return runWrite(where, async (state) => {
      const now = sampleNow(where);
      const record = requireRecord(state, taskId, LEASE_LOST, where, 'no-lease');
      assertClockNotRegressed(now, record, where);
      if (record.term !== term || record.holderInstanceId !== instanceId) {
        throw leaseReject(STALE_TERM, where + ': 任期 ' + term + ' 已失效（当前任期 ' + record.term + '，status=' + record.status + '），拒绝提交确认', {
          taskId,
          term,
          currentTerm: record.term,
          status: record.status,
        });
      }
      if (record.status === 'completed') {
        const c = record.completion;
        if (c.operationId === operationId) {
          if (c.payloadHash === payloadHash) {
            return {
              committed: true,
              idempotent: true,
              taskId,
              term,
              completedTerm: record.term,
              completedAt: record.completedAt,
              operationId,
              effectDigest: c.effectDigest,
              receipt: clonePlain(c.receipt),
            };
          }
          throw leaseReject(
            OPERATION_CONFLICT,
            where + ': operationId ' + operationId + ' 已用于不同载荷的提交（effectDigest/receipt 不一致），拒绝对同一操作号异参重放',
            { taskId, term, operationId, reason: 'payload-mismatch' },
          );
        }
        throw leaseReject(
          STALE_TERM,
          where + ': 任务已由 operationId=' + c.operationId + ' 确认完成，当前任期不再有效',
          { taskId, term, currentTerm: record.term, status: record.status, reason: 'already-completed', completedOperationId: c.operationId },
        );
      }
      if (record.status !== 'active') {
        throw leaseReject(LEASE_LOST, where + ': 租约已释放（status=' + record.status + '），拒绝提交确认', {
          taskId,
          term,
          status: record.status,
        });
      }
      if (now.ms >= Date.parse(record.expiresAt)) {
        throw leaseReject(LEASE_LOST, where + ': 租约已于 ' + record.expiresAt + ' 到期，拒绝提交确认', {
          taskId,
          term,
          expiresAt: record.expiresAt,
        });
      }
      record.status = 'completed';
      record.completedAt = now.iso;
      record.completion = { term, operationId, effectDigest, receipt: clonePlain(receipt), payloadHash, committedAt: now.iso };
      record.updatedAt = now.iso;
      record.timeline.push({
        seq: record.timeline.length + 1,
        type: 'committed',
        term,
        at: now.iso,
        instanceDigest: instanceDigestOf(instanceId),
        operationId,
      });
      await writeStateFile(statePath, state, where);
      return {
        committed: true,
        idempotent: false,
        taskId,
        term,
        completedTerm: term,
        completedAt: now.iso,
        operationId,
        effectDigest,
        receipt: clonePlain(receipt),
      };
    });
  }

  async function releaseLease(args) {
    const where = 'releaseLease';
    if (!isPlainObject(args)) throw invalidInput(where + ': 参数必须是对象');
    const taskId = validateTaskId(args.taskId);
    const instanceId = validateInstanceId(args.instanceId);
    const term = validateTerm(args.term, where);
    const reason = validateReleaseReason(args.reason, where);
    return runWrite(where, async (state) => {
      const now = sampleNow(where);
      const record = requireRecord(state, taskId, LEASE_LOST, where, 'no-lease');
      assertClockNotRegressed(now, record, where);
      if (record.term !== term || record.holderInstanceId !== instanceId) {
        throw leaseReject(STALE_TERM, where + ': 任期 ' + term + ' 已失效（当前任期 ' + record.term + '，status=' + record.status + '），拒绝释放', {
          taskId,
          term,
          currentTerm: record.term,
          status: record.status,
        });
      }
      if (record.status !== 'active') {
        throw leaseReject(LEASE_LOST, where + ': 租约并非 active（status=' + record.status + '），拒绝释放', {
          taskId,
          term,
          status: record.status,
        });
      }
      if (now.ms >= Date.parse(record.expiresAt)) {
        throw leaseReject(LEASE_LOST, where + ': 租约已于 ' + record.expiresAt + ' 到期，拒绝释放（等待接管或过期）', {
          taskId,
          term,
          expiresAt: record.expiresAt,
        });
      }
      record.status = 'released';
      record.releasedAt = now.iso;
      record.releaseReason = reason;
      record.updatedAt = now.iso;
      record.timeline.push({
        seq: record.timeline.length + 1,
        type: 'released',
        term,
        at: now.iso,
        instanceDigest: instanceDigestOf(instanceId),
        reason,
      });
      await writeStateFile(statePath, state, where);
      return {
        released: true,
        taskId,
        term,
        holderInstanceId: instanceId,
        releasedAt: now.iso,
        reason,
      };
    });
  }

  async function inspectLease(args) {
    const where = 'inspectLease';
    if (!isPlainObject(args)) throw invalidInput(where + ': 参数必须是对象');
    const taskId = validateTaskId(args.taskId);
    const state = await loadStateReadOnly(where);
    const record = Object.hasOwn(state.tasks, taskId) ? state.tasks[taskId] : null;
    return record === null ? null : clonePlain(record);
  }

  async function listLeases(args = {}) {
    const where = 'listLeases';
    if (!isPlainObject(args)) throw invalidInput(where + ': 参数必须是对象');
    const scopeId = args.scopeId === undefined || args.scopeId === null ? null : validateLeaseScopeId(args.scopeId, where);
    const taskType = args.taskType === undefined || args.taskType === null ? null : validateTaskType(args.taskType, where);
    const status = args.status === undefined || args.status === null ? null : args.status;
    if (status !== null && (typeof status !== 'string' || !STATUS_SET.has(status))) {
      throw invalidInput(where + ': status 必须是 ' + LEASE_STATUSES.join(' / ') + ' 之一', { reason: 'invalid-status' });
    }
    const state = await loadStateReadOnly(where);
    const out = [];
    for (const taskId of Object.keys(state.tasks).sort()) {
      const record = state.tasks[taskId];
      if (scopeId !== null && record.scopeId !== scopeId) continue;
      if (taskType !== null && record.taskType !== taskType) continue;
      if (status !== null && record.status !== status) continue;
      out.push(clonePlain(record));
    }
    return out;
  }

  return Object.freeze({
    dataRoot: rootReal,
    leaseDir,
    statePath,
    acquireLease,
    renewLease,
    assertTermActive,
    markCommitted,
    releaseLease,
    inspectLease,
    listLeases,
  });
}


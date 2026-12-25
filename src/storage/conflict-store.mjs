// Shiori 0.7-04（T16 / T17）· 冲突候选、人设冻结与裁决账本的物理持久化
//
// 设计边界：
// - 所有状态按 scopeId 隔离在同一个物理 dataRoot 下的
//   .shiori-conflicts/scopes/<scopeId>/state.json；每次读写都在 withLock 内完成，
//   每次落盘都是同目录临时文件 + fsync + atomicReplace 的整文件替换。
// - 候选正文与首个冻结标记写入同一个状态文件，所以「保存首个候选 + 冻结人设」
//   是一次原子替换，不会出现候选已落盘但冻结未生效（或相反）的半次提交。
// - 每次调用都从磁盘读状态、校验失败即拒绝，不维护进程内缓存，重启/多实例天然
//   看到同一份状态；损坏 JSON、非法 UTF-8、被占用的目录/锁一律 fail-closed。
// - 摘要列表只输出脱敏字段；候选三版正文与差异只能经 readCandidateDetail 在显式
//   authorize 校验后读取，人设候选还要求可信管理权限（requireAdmin）。

import { promises as fsp } from 'node:fs';
import path from 'node:path';

import { mergeThreeWay, resolveConflict } from '../core/conflict-merge.mjs';
import { StorageError, invalidInput, invalidState, notFound, wrapIoError } from './errors.mjs';
import { atomicReplace, decodeUtf8Strict, isCanonicalIso, sha256Buffer, sleep, stableStringify } from './fsutil.mjs';
import { withLock } from './lockfile.mjs';
import { comparableRoot, resolveWithLinks } from './path-canon.mjs';
import { validateOperationId, validateScopeId } from './paths.mjs';

export const PERSONA_FROZEN = 'PERSONA_FROZEN';
export const OPERATION_CONFLICT = 'OPERATION_CONFLICT';
export const UNAUTHORIZED = 'UNAUTHORIZED';

export const CONFLICT_STORE_VERSION = 1;
export const CONFLICT_DIR_NAME = '.shiori-conflicts';
export const CONFLICT_STATE_FILE = 'state.json';

const SCOPES_DIR_NAME = 'scopes';
const KINDS = new Set(['topic', 'core', 'persona']);
const RECORD_KINDS = new Set(['topic', 'core']);
const STATUSES = new Set(['pending', 'deferred', 'resolved']);
const RESOLUTIONS = new Set(['keep-current', 'accept-proposed', 'reject-both', 'manual', 'defer']);
const TRANSIENT_IO = new Set(['EPERM', 'EACCES', 'EBUSY']);

// ---------- 基础校验与克隆 ----------

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertOptions(value, where) {
  if (!isPlainObject(value)) throw invalidInput(`${where} 必须是普通对象`);
}

function cloneJsonValue(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

function sanitizeJson(value, where, seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalidInput(`${where} 含非有限数字，无法持久化`);
    return value;
  }
  if (typeof value !== 'object') throw invalidInput(`${where} 含不可持久化的值（${typeof value}）`);
  if (seen.has(value)) throw invalidInput(`${where} 含循环引用，无法持久化`);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item, index) => sanitizeJson(item, `${where}[${index}]`, seen));
    }
    const out = {};
    for (const key of Object.keys(value)) {
      const item = value[key];
      if (item === undefined) continue;
      out[key] = sanitizeJson(item, `${where}.${key}`, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function sha256Hex(text) {
  return sha256Buffer(Buffer.from(text, 'utf8'));
}

function scopeOf(value) {
  if (typeof value !== 'string' || value.length === 0) throw invalidInput('scopeId 必须是非空字符串');
  return validateScopeId(value);
}

function operationOf(value) {
  if (typeof value !== 'string' || value.length === 0) throw invalidInput('operationId 必须是非空字符串');
  return validateOperationId(value);
}

function normalizeActor(actor) {
  if (actor === undefined || actor === null) return null;
  if (typeof actor !== 'string' || actor.trim().length === 0) {
    throw invalidInput('actor 必须是非空字符串（或省略）');
  }
  return actor;
}

function optionalString(value, where) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalidInput(`${where} 必须是字符串或 null`);
  return value;
}

// ---------- 错误 ----------

function operationConflictError(operationId, details) {
  return new StorageError(OPERATION_CONFLICT, `operationId "${operationId}" 已绑定到不同操作或不同载荷，拒绝复用`, {
    operationId,
    reasonCode: OPERATION_CONFLICT,
    ...details,
  });
}

function unauthorizedError(message, details) {
  return new StorageError(UNAUTHORIZED, message, { reasonCode: UNAUTHORIZED, ...details });
}

function personaFrozenError(message, freeze) {
  return new StorageError(PERSONA_FROZEN, message, {
    reasonCode: PERSONA_FROZEN,
    scopeId: freeze.scopeId,
    candidateId: freeze.candidateId,
    frozenAt: freeze.frozenAt,
    frozenRevision: freeze.frozenRevision,
    frozen: true,
  });
}

function corruptState(file, reason, extra = {}) {
  return invalidState(`冲突存储状态损坏（${reason}），拒绝读写: ${file}`, { file, reason, ...extra });
}

// ---------- 物理路径与状态形状 ----------

function canonicalDataRoot(root) {
  if (typeof root !== 'string' || root.trim().length === 0 || !path.isAbsolute(root)) {
    throw invalidInput('dataRoot 必须是非空绝对路径', { dataRoot: root });
  }
  try {
    return resolveWithLinks(path.resolve(root));
  } catch (err) {
    if (err instanceof StorageError) throw err;
    throw invalidInput(`无法归一化 dataRoot: ${err?.message ?? String(err)}`, { dataRoot: root });
  }
}

function freshFreeze() {
  return { frozen: false, candidateId: null, frozenAt: null, frozenRevision: null, updatedAt: null };
}

function emptyState(scopeId) {
  return {
    version: CONFLICT_STORE_VERSION,
    scopeId,
    candidates: {},
    freeze: freshFreeze(),
    operations: {},
    resolutionHistory: [],
  };
}

function isOwn(object, key) {
  return Object.hasOwn(object, key);
}

function validateCandidateRecord(raw, key, file, scopeId) {
  if (!isPlainObject(raw)) throw corruptState(file, 'candidate-not-object', { scopeId, candidateId: key });
  if (raw.candidateId !== key) throw corruptState(file, 'candidate-id-mismatch', { scopeId, candidateId: key });
  if (!KINDS.has(raw.kind)) throw corruptState(file, 'candidate-kind-invalid', { scopeId, candidateId: key });
  if (typeof raw.target !== 'string' || raw.target.length === 0) throw corruptState(file, 'candidate-target-invalid', { scopeId, candidateId: key });
  if (!STATUSES.has(raw.status)) throw corruptState(file, 'candidate-status-invalid', { scopeId, candidateId: key });
  if (raw.base !== null && typeof raw.base !== 'string') throw corruptState(file, 'candidate-base-invalid', { scopeId, candidateId: key });
  if (typeof raw.current !== 'string' || typeof raw.proposed !== 'string') throw corruptState(file, 'candidate-bodies-invalid', { scopeId, candidateId: key });
  if (raw.baseRevision !== null && typeof raw.baseRevision !== 'string') throw corruptState(file, 'candidate-base-revision-invalid', { scopeId, candidateId: key });
  if (raw.currentRevision !== null && typeof raw.currentRevision !== 'string') throw corruptState(file, 'candidate-current-revision-invalid', { scopeId, candidateId: key });
  if (raw.hunks !== null && !Array.isArray(raw.hunks)) throw corruptState(file, 'candidate-hunks-invalid', { scopeId, candidateId: key });
  if (raw.reason !== null && typeof raw.reason !== 'string') throw corruptState(file, 'candidate-reason-invalid', { scopeId, candidateId: key });
  if (raw.hint !== null && typeof raw.hint !== 'string') throw corruptState(file, 'candidate-hint-invalid', { scopeId, candidateId: key });
  if (typeof raw.createdAt !== 'string' || !isCanonicalIso(raw.createdAt)) throw corruptState(file, 'candidate-created-at-invalid', { scopeId, candidateId: key });
  if (raw.updatedAt !== null && raw.updatedAt !== undefined && (typeof raw.updatedAt !== 'string' || !isCanonicalIso(raw.updatedAt))) {
    throw corruptState(file, 'candidate-updated-at-invalid', { scopeId, candidateId: key });
  }
  if (raw.createdBy !== null && raw.createdBy !== undefined && (typeof raw.createdBy !== 'string' || raw.createdBy.trim().length === 0)) {
    throw corruptState(file, 'candidate-created-by-invalid', { scopeId, candidateId: key });
  }
  if (raw.status === 'resolved') {
    if (typeof raw.resolution !== 'string' || !RESOLUTIONS.has(raw.resolution) || raw.resolution === 'defer') {
      throw corruptState(file, 'candidate-resolution-invalid', { scopeId, candidateId: key });
    }
    if (typeof raw.resolvedAt !== 'string' || !isCanonicalIso(raw.resolvedAt)) throw corruptState(file, 'candidate-resolved-at-invalid', { scopeId, candidateId: key });
    if (typeof raw.resolvedBody !== 'string') throw corruptState(file, 'candidate-resolved-body-invalid', { scopeId, candidateId: key });
    if (typeof raw.resultRevision !== 'string' || raw.resultRevision.length === 0) throw corruptState(file, 'candidate-result-revision-invalid', { scopeId, candidateId: key });
    if (raw.resolvedBy !== null && raw.resolvedBy !== undefined && (typeof raw.resolvedBy !== 'string' || raw.resolvedBy.trim().length === 0)) {
      throw corruptState(file, 'candidate-resolved-by-invalid', { scopeId, candidateId: key });
    }
    if (typeof raw.resolutionOperationId !== 'string' || raw.resolutionOperationId.length === 0) {
      throw corruptState(file, 'candidate-resolution-operation-invalid', { scopeId, candidateId: key });
    }
  }
  if (raw.status === 'deferred') {
    if (typeof raw.deferredAt !== 'string' || !isCanonicalIso(raw.deferredAt)) throw corruptState(file, 'candidate-deferred-at-invalid', { scopeId, candidateId: key });
    if (raw.resolvedAt !== null && raw.resolvedAt !== undefined) throw corruptState(file, 'candidate-deferred-resolved-at-invalid', { scopeId, candidateId: key });
  }
  if (raw.status === 'pending' && raw.deferredAt !== null && raw.deferredAt !== undefined) {
    throw corruptState(file, 'candidate-pending-deferred-at-invalid', { scopeId, candidateId: key });
  }
}

function validateFreeze(raw, file, scopeId, candidates) {
  if (!isPlainObject(raw)) throw corruptState(file, 'freeze-not-object', { scopeId });
  if (typeof raw.frozen !== 'boolean') throw corruptState(file, 'freeze-flag-invalid', { scopeId });
  // 反向一致性：未决（pending/deferred）人设候选必须与冻结标记一一对应。
  // 否则磁盘被破坏为 frozen=false 却残留未决人设候选、或出现双未决人设候选时，
  // 会让后续写入/裁决静默绕过冻结，必须在任何读写前 fail-closed。
  const unresolvedPersonaIds = [];
  for (const key of Object.keys(candidates)) {
    const candidate = candidates[key];
    if (candidate.kind === 'persona' && candidate.status !== 'resolved') unresolvedPersonaIds.push(key);
  }
  if (!raw.frozen) {
    if (raw.candidateId !== null || raw.frozenAt !== null || raw.frozenRevision !== null) {
      throw corruptState(file, 'freeze-inactive-fields-not-null', { scopeId });
    }
    if (unresolvedPersonaIds.length !== 0) {
      throw corruptState(file, 'freeze-inactive-with-unresolved-persona', {
        scopeId, unresolvedCandidateIds: unresolvedPersonaIds,
      });
    }
    return;
  }
  if (typeof raw.candidateId !== 'string' || raw.candidateId.length === 0) throw corruptState(file, 'freeze-candidate-invalid', { scopeId });
  if (typeof raw.frozenAt !== 'string' || !isCanonicalIso(raw.frozenAt)) throw corruptState(file, 'freeze-time-invalid', { scopeId });
  if (raw.frozenRevision !== null && typeof raw.frozenRevision !== 'string') throw corruptState(file, 'freeze-revision-invalid', { scopeId });
  if (!isOwn(candidates, raw.candidateId)) throw corruptState(file, 'freeze-candidate-missing', { scopeId });
  const candidate = candidates[raw.candidateId];
  if (candidate.kind !== 'persona') throw corruptState(file, 'freeze-candidate-not-persona', { scopeId });
  if (candidate.status === 'resolved') throw corruptState(file, 'freeze-candidate-resolved', { scopeId });
  if (unresolvedPersonaIds.length !== 1 || unresolvedPersonaIds[0] !== raw.candidateId) {
    throw corruptState(file, 'freeze-unresolved-persona-mismatch', {
      scopeId, frozenCandidateId: raw.candidateId, unresolvedCandidateIds: unresolvedPersonaIds,
    });
  }
}

function validateState(raw, scopeId, file) {
  if (!isPlainObject(raw)) throw corruptState(file, 'state-not-object', { scopeId });
  if (raw.version !== CONFLICT_STORE_VERSION) throw corruptState(file, 'state-version-unsupported', { scopeId });
  if (raw.scopeId !== scopeId) throw corruptState(file, 'state-scope-mismatch', { scopeId });
  if (!isPlainObject(raw.candidates)) throw corruptState(file, 'state-candidates-invalid', { scopeId });
  if (!isPlainObject(raw.operations)) throw corruptState(file, 'state-operations-invalid', { scopeId });
  if (!Array.isArray(raw.resolutionHistory)) throw corruptState(file, 'state-history-invalid', { scopeId });
  for (const key of Object.keys(raw.candidates)) {
    validateCandidateRecord(raw.candidates[key], key, file, scopeId);
  }
  validateFreeze(raw.freeze, file, scopeId, raw.candidates);
  for (const opId of Object.keys(raw.operations)) {
    const entry = raw.operations[opId];
    if (!isPlainObject(entry) || typeof entry.action !== 'string' || typeof entry.payloadHash !== 'string'
        || typeof entry.candidateId !== 'string' || !isPlainObject(entry.result)) {
      throw corruptState(file, 'state-operation-entry-invalid', { scopeId, operationId: opId });
    }
  }
  for (const entry of raw.resolutionHistory) {
    if (!isPlainObject(entry) || typeof entry.candidateId !== 'string' || typeof entry.resolution !== 'string'
        || !RESOLUTIONS.has(entry.resolution) || typeof entry.at !== 'string' || !isCanonicalIso(entry.at)
        || typeof entry.operationId !== 'string') {
      throw corruptState(file, 'state-history-entry-invalid', { scopeId });
    }
  }
  if (raw.freeze.updatedAt !== null && (typeof raw.freeze.updatedAt !== 'string' || !isCanonicalIso(raw.freeze.updatedAt))) {
    throw corruptState(file, 'freeze-updated-at-invalid', { scopeId });
  }
  return raw;
}

function freezeView(scopeId, freeze) {
  return {
    scopeId,
    frozen: freeze.frozen === true,
    candidateId: freeze.frozen ? freeze.candidateId : null,
    frozenAt: freeze.frozen ? freeze.frozenAt : null,
    frozenRevision: freeze.frozen ? freeze.frozenRevision : null,
  };
}

// ---------- 候选输入归一 ----------

function normalizeCandidate(input, { fixedKind = null, scopeId, where }) {
  if (!isPlainObject(input)) throw invalidInput(`${where} 必须是普通对象`);
  let kind;
  if (fixedKind !== null) {
    if (input.kind !== undefined && input.kind !== fixedKind) {
      throw invalidInput(`${where}.kind 必须为 ${fixedKind}`, { kind: input.kind });
    }
    kind = fixedKind;
  } else {
    if (input.kind === 'persona') {
      throw invalidInput('recordCandidate 仅处理 topic/core；人设冲突必须走 recordPersonaConflictAndFreeze 以保证同事务冻结');
    }
    if (!RECORD_KINDS.has(input.kind)) throw invalidInput('kind 必须是 topic|core|persona');
    kind = input.kind;
  }

  let target = input.target;
  if (target === undefined && fixedKind === 'persona') target = input.personaId ?? scopeId;
  if (typeof target !== 'string' || target.trim().length === 0) {
    throw invalidInput(`${where}.target 必须是非空字符串`);
  }

  const base = input.base === undefined ? null : input.base;
  if (base !== null && typeof base !== 'string') throw invalidInput(`${where}.base 必须是字符串或 null`);
  if (typeof input.current !== 'string') throw invalidInput(`${where}.current 必须是字符串`);
  if (typeof input.proposed !== 'string') throw invalidInput(`${where}.proposed 必须是字符串`);
  const current = input.current;
  const proposed = input.proposed;

  const baseRevision = optionalString(input.baseRevision, `${where}.baseRevision`);
  const rawCurrentRevision = input.currentRevision !== undefined ? input.currentRevision : input.revision;
  const currentRevision = optionalString(rawCurrentRevision, `${where}.currentRevision`);

  let hunks;
  if (input.hunks !== undefined) {
    if (input.hunks !== null && !Array.isArray(input.hunks)) throw invalidInput(`${where}.hunks 必须是数组或 null`);
    hunks = input.hunks === null ? null : sanitizeJson(input.hunks, `${where}.hunks`);
  } else {
    try {
      hunks = sanitizeJson(mergeThreeWay({ kind, base, current, proposed }).hunks, `${where}.hunks`);
    } catch {
      hunks = null;
    }
  }

  const group = input.group === undefined || input.group === null ? null : sanitizeJson(input.group, `${where}.group`);
  const reason = optionalString(input.reason, `${where}.reason`);
  const hint = optionalString(input.hint, `${where}.hint`);

  return { kind, target, base, current, proposed, baseRevision, currentRevision, hunks, group, reason, hint };
}

function defaultHint(kind, status) {
  if (status === 'resolved') return kind === 'persona' ? '人设冲突已裁决并解除冻结。' : '冲突候选已裁决。';
  if (status === 'deferred') return kind === 'persona' ? '人设冲突已暂缓处理，人设保持冻结，待授权管理员裁决。' : '冲突候选已暂缓处理，待裁决。';
  return kind === 'persona' ? '人设存在并发修改冲突，人设已冻结，请由授权管理员裁决。' : '存在并发修改冲突候选，请由授权管理员裁决。';
}

function hintFor(candidate) {
  if (typeof candidate.hint === 'string' && candidate.hint.trim().length > 0) return candidate.hint;
  return defaultHint(candidate.kind, candidate.status);
}

function isCandidateFrozen(candidate, state) {
  return candidate.kind === 'persona' && state.freeze.frozen === true && state.freeze.candidateId === candidate.candidateId;
}

function buildCandidateRecord(candidateId, normalized, nowIso, actor, operationId) {
  return {
    candidateId,
    kind: normalized.kind,
    target: normalized.target,
    status: 'pending',
    base: normalized.base,
    current: normalized.current,
    proposed: normalized.proposed,
    baseRevision: normalized.baseRevision,
    currentRevision: normalized.currentRevision,
    hunks: normalized.hunks,
    group: normalized.group,
    reason: normalized.reason,
    hint: normalized.hint,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdBy: actor,
    recordOperationId: operationId,
    deferredAt: null,
    resolvedAt: null,
    resolution: null,
    resolvedBy: null,
    resultRevision: null,
    resolvedBody: null,
    resolutionOperationId: null,
  };
}

function summaryOf(candidate, state) {
  // 脱敏摘要：字段集合固定，禁止 spread 候选对象，绝不携带三版正文/hunks/group。
  return {
    candidateId: candidate.candidateId,
    kind: candidate.kind,
    target: candidate.target,
    status: candidate.status,
    reason: candidate.reason ?? null,
    hint: hintFor(candidate),
    createdAt: candidate.createdAt,
    frozen: isCandidateFrozen(candidate, state),
  };
}

function detailOf(candidate, state, scopeId) {
  const frozen = isCandidateFrozen(candidate, state);
  return {
    candidateId: candidate.candidateId,
    scopeId,
    kind: candidate.kind,
    target: candidate.target,
    status: candidate.status,
    base: candidate.base,
    current: candidate.current,
    proposed: candidate.proposed,
    baseRevision: candidate.baseRevision,
    currentRevision: candidate.currentRevision,
    hunks: cloneJsonValue(candidate.hunks),
    group: cloneJsonValue(candidate.group),
    reason: candidate.reason ?? null,
    hint: hintFor(candidate),
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt ?? candidate.createdAt,
    createdBy: candidate.createdBy ?? null,
    frozen,
    freeze: frozen ? freezeView(scopeId, state.freeze) : null,
    deferredAt: candidate.deferredAt ?? null,
    resolvedAt: candidate.resolvedAt ?? null,
    resolution: candidate.resolution ?? null,
    resolvedBy: candidate.resolvedBy ?? null,
    resultRevision: candidate.resultRevision ?? null,
    resolvedBody: candidate.resolvedBody ?? null,
    resolutionOperationId: candidate.resolutionOperationId ?? null,
    reviewedRevision: candidate.reviewedRevision ?? null,
    reviewedCurrent: candidate.reviewedCurrent ?? null,
  };
}

function candidateFingerprint(normalized) {
  return {
    kind: normalized.kind,
    target: normalized.target,
    base: normalized.base,
    current: normalized.current,
    proposed: normalized.proposed,
    baseRevision: normalized.baseRevision,
    currentRevision: normalized.currentRevision,
    hunks: normalized.hunks,
    group: normalized.group,
    reason: normalized.reason,
    hint: normalized.hint,
  };
}

function payloadHashFor(action, payload) {
  return sha256Hex(stableStringify({ action, ...payload }));
}

function candidateIdFor(scopeId, action, operationId, payloadHash) {
  return sha256Hex(`${scopeId}\n${action}\n${operationId}\n${payloadHash}`);
}

// ---------- 授权判定 ----------

function evaluateAuthResult(result, { requireAdmin = false, allowUnprovenAdmin = false } = {}) {
  // requireAdmin=true 时默认 fail-closed：裸 true/{allowed:true} 不算管理员证明，
  // 只有显式 admin/trustedAdmin/isAdmin===true 才通过；配置可信 verifyAdmin 时
  // 可先放行普通 authorized 结果，但最终仍须 verifyAdmin 明确返回通过。
  if (result === true) {
    if (requireAdmin && !allowUnprovenAdmin) return { allowed: false, admin: null, reason: 'admin-proof-required' };
    return { allowed: true, admin: null };
  }
  if (!isPlainObject(result)) return { allowed: false, admin: null };
  if (result.allowed === false || result.ok === false || result.authorized === false) {
    return { allowed: false, admin: null };
  }
  const explicitAdminFalse = result.admin === false || result.trustedAdmin === false || result.isAdmin === false;
  const allowed = result.allowed === true || result.ok === true || result.authorized === true;
  const admin = result.admin === true || result.trustedAdmin === true || result.isAdmin === true;
  if (requireAdmin) {
    if (explicitAdminFalse) return { allowed: false, admin: false, reason: 'admin-proof-required' };
    if (admin) return { allowed: true, admin: true };
    if (allowUnprovenAdmin && allowed) return { allowed: true, admin: false };
    return { allowed: false, admin: false, reason: 'admin-proof-required' };
  }
  if (allowed) return { allowed: true, admin };
  if (admin) return { allowed: true, admin: true };
  return { allowed: false, admin: false };
}

// ---------- 工厂 ----------

/**
 * 创建冲突候选持久化库。
 * @param {object} options
 * @param {string} options.dataRoot 绝对物理库路径（Windows 大小写/Junction 经 path-canon 归一）
 * @param {function} [options.now] 可信时钟，返回规范 UTC ISO 字符串
 * @param {function} [options.authorize] 可信授权回调 authorize(request, access)，返回 true/{allowed:true}/{ok:true}
 * @param {function} [options.verifyAdmin] 可选的可信管理权限回调 verifyAdmin(access, request)，人设详情/裁决额外要求通过
 * @param {number} [options.lockTimeoutMs=10000] withLock 等待上限
 * @param {number} [options.lockRetryMs=50] withLock 重试间隔
 */
export function createConflictStore(options = {}) {
  assertOptions(options, 'createConflictStore options');
  const rootReal = canonicalDataRoot(options.dataRoot);

  const nowFn = options.now === undefined ? () => new Date().toISOString() : options.now;
  if (typeof nowFn !== 'function') throw invalidInput('now 必须是函数');
  const authorize = options.authorize;
  if (authorize !== undefined && typeof authorize !== 'function') throw invalidInput('authorize 必须是函数');
  const verifyAdmin = options.verifyAdmin;
  if (verifyAdmin !== undefined && typeof verifyAdmin !== 'function') throw invalidInput('verifyAdmin 必须是函数');

  const lockTimeoutMs = options.lockTimeoutMs === undefined ? 10_000 : options.lockTimeoutMs;
  const lockRetryMs = options.lockRetryMs === undefined ? 50 : options.lockRetryMs;
  if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0 || !Number.isFinite(lockRetryMs) || lockRetryMs <= 0) {
    throw invalidInput('lockTimeoutMs/lockRetryMs 非法');
  }

  const scopesRoot = path.join(rootReal, CONFLICT_DIR_NAME, SCOPES_DIR_NAME);
  function scopeDir(scopeId) { return path.join(scopesRoot, scopeId); }
  function statePath(scopeId) { return path.join(scopeDir(scopeId), CONFLICT_STATE_FILE); }

  function sampleNow() {
    let value;
    try { value = nowFn(); } catch (err) {
      const wrapped = invalidState('可信时钟 now() 调用失败，拒绝写入', { reason: 'clock-failed' });
      wrapped.cause = err;
      throw wrapped;
    }
    if (!isCanonicalIso(value)) {
      throw invalidInput('可信 now() 必须返回规范 UTC ISO 字符串（new Date(v).toISOString() === v）', { value });
    }
    return value;
  }

  function pathIOError(where, message, ioCode = 'EIO') {
    const inner = new Error(message);
    inner.code = ioCode;
    return wrapIoError(where, inner);
  }

  async function lstatOrNull(dirPath, where) {
    try { return await fsp.lstat(dirPath); } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw wrapIoError(`lstat ${where} (${dirPath})`, err);
    }
  }

  async function assertRealPathInside(dirPath, where) {
    let real;
    try { real = await fsp.realpath(dirPath); } catch (err) {
      throw wrapIoError(`realpath ${where} (${dirPath})`, err);
    }
    if (comparableRoot(real) !== comparableRoot(dirPath)) {
      throw pathIOError(`realpath ${where} (${dirPath})`, `${where} 解析到根外或其他目标: ${dirPath} -> ${real}`, 'EXDEV');
    }
  }

  function assertOrdinaryDirectory(st, dirPath, where) {
    if (st.isSymbolicLink()) {
      throw pathIOError(`lstat ${where} (${dirPath})`, `${where} 不得是符号链接/Junction: ${dirPath}`, 'ELOOP');
    }
    if (!st.isDirectory()) {
      throw pathIOError(`lstat ${where} (${dirPath})`, `${where} 必须是普通目录: ${dirPath}`, 'ENOTDIR');
    }
  }

  function assertOrdinaryStateFile(st, file) {
    if (st.isSymbolicLink()) {
      throw pathIOError(`lstat state (${file})`, `状态文件不得是符号链接（含悬空链接）: ${file}`, 'ELOOP');
    }
    if (!st.isFile()) {
      throw pathIOError(`lstat state (${file})`, `状态文件路径必须是普通文件: ${file}`, st.isDirectory() ? 'EISDIR' : 'EINVAL');
    }
  }

  async function ensureDirectory(dirPath, where) {
    // 逐级创建；父目录已由调用方验证为普通目录。符号链接/Junction 一律拒绝，即使指向目录。
    let st = await lstatOrNull(dirPath, where);
    if (st === null) {
      try {
        await fsp.mkdir(dirPath);
      } catch (err) {
        if (!err || err.code !== 'EEXIST') throw wrapIoError(`mkdir ${where} (${dirPath})`, err);
      }
      st = await lstatOrNull(dirPath, where);
      if (st === null) throw pathIOError(`lstat ${where} (${dirPath})`, `${where} 创建后仍不存在: ${dirPath}`, 'ENOENT');
    }
    assertOrdinaryDirectory(st, dirPath, where);
    await assertRealPathInside(dirPath, where);
  }

  async function assertRootDirectory() {
    const st = await lstatOrNull(rootReal, 'dataRoot');
    if (st === null) throw pathIOError(`lstat dataRoot (${rootReal})`, `dataRoot 不存在: ${rootReal}`, 'ENOENT');
    assertOrdinaryDirectory(st, rootReal, 'dataRoot');
    await assertRealPathInside(rootReal, 'dataRoot');
  }

  async function ensureRootDir() {
    let st = await lstatOrNull(rootReal, 'dataRoot');
    if (st === null) {
      // rootReal 已经 path-canon 解析；仅首次不存在时创建（可能含多级不存在尾段）。
      try {
        await fsp.mkdir(rootReal, { recursive: true });
      } catch (err) {
        throw wrapIoError(`mkdir dataRoot (${rootReal})`, err);
      }
    }
    await assertRootDirectory();
  }

  async function ensureConflictScopeDirectories(scopeId) {
    await ensureDirectory(path.join(rootReal, CONFLICT_DIR_NAME), '冲突根目录');
    await ensureDirectory(scopesRoot, 'scopes 目录');
    await ensureDirectory(scopeDir(scopeId), `scope ${scopeId} 目录`);
  }

  async function inspectDirectoryChain(scopeId) {
    // 目录链必须全部是根内普通目录（lstat + realpath 双重拒绝符号链接/Junction/越根）。
    // 返回 false 表示链上某级尚不存在（首次读写，状态视为空）。
    await assertRootDirectory();
    const chain = [
      [path.join(rootReal, CONFLICT_DIR_NAME), '冲突根目录'],
      [scopesRoot, 'scopes 目录'],
      [scopeDir(scopeId), `scope ${scopeId} 目录`],
    ];
    for (const [dir, where] of chain) {
      const st = await lstatOrNull(dir, where);
      if (st === null) return false;
      assertOrdinaryDirectory(st, dir, where);
      await assertRealPathInside(dir, where);
    }
    return true;
  }

  async function assertStatePathNotOccupied(scopeId) {
    // Windows 对「文件充当目录」的 readFile 可能返回 ENOENT；必须用 lstat 校验完整目录链，
    // 并拒绝 state.json 位置被目录、符号链接（含悬空链接）或其他非普通文件占用。
    const chainExists = await inspectDirectoryChain(scopeId);
    if (!chainExists) return true;
    const file = statePath(scopeId);
    const st = await lstatOrNull(file, 'state');
    if (st === null) return true;
    assertOrdinaryStateFile(st, file);
    const occupied = new Error(`状态文件路径实际存在但不可作为空状态跳过: ${file}`);
    occupied.code = 'EIO';
    throw wrapIoError(`lstat state (${file})`, occupied);
  }

  async function readState(scopeId) {
    const file = statePath(scopeId);
    const chainExists = await inspectDirectoryChain(scopeId);
    if (!chainExists) return emptyState(scopeId);
    const st = await lstatOrNull(file, 'state');
    if (st === null) {
      await assertStatePathNotOccupied(scopeId);
      return emptyState(scopeId);
    }
    assertOrdinaryStateFile(st, file);
    await assertRealPathInside(file, 'state');
    let buf;
    try {
      buf = await fsp.readFile(file);
    } catch (err) {
      // 已见普通文件后读取失败（包括瞬时 ENOENT）不能冒充空状态，保持 fail-closed。
      throw wrapIoError(`read ${file}`, err);
    }
    if (buf.length === 0) throw corruptState(file, 'empty-state', { scopeId });
    const text = decodeUtf8Strict(buf, file);
    let raw;
    try { raw = JSON.parse(text); } catch (err) {
      throw corruptState(file, 'corrupt-json', { scopeId, parseError: err.message });
    }
    return validateState(raw, scopeId, file);
  }

  async function atomicWriteWithRetry(file, buffer, attempts = 8, delayMs = 5) {
    let last;
    for (let i = 0; i < attempts; i += 1) {
      try { await atomicReplace(file, buffer); return; } catch (err) {
        last = err;
        const code = err?.cause?.code ?? err?.details?.ioCode ?? err?.code;
        if (!TRANSIENT_IO.has(code)) throw err;
        await sleep(delayMs * (i + 1));
      }
    }
    throw last;
  }

  async function writeState(scopeId, state) {
    await ensureConflictScopeDirectories(scopeId);
    const file = statePath(scopeId);
    const existing = await lstatOrNull(file, 'state');
    if (existing !== null) {
      assertOrdinaryStateFile(existing, file);
      await assertRealPathInside(file, 'state');
    }
    const data = Buffer.from(`${JSON.stringify(state, null, 2)}\n`, 'utf8');
    // 写前复核待写 JSON 仍可解析且作用域一致，防内存对象被意外污染。
    let reparsed;
    try { reparsed = JSON.parse(data.toString('utf8')); } catch (err) {
      throw invalidState('待写入的冲突状态无法序列化，拒绝落盘', { scopeId, reason: 'serialize-failed' });
    }
    validateState(reparsed, scopeId, file);
    await atomicWriteWithRetry(file, data);
  }

  async function runLocked(fn) {
    await ensureRootDir();
    return withLock(rootReal, { timeoutMs: lockTimeoutMs, retryMs: lockRetryMs }, fn);
  }

  async function assertAuthorized(request, access) {
    const baseDetails = {
      action: request.action,
      scopeId: request.scopeId,
      candidateId: request.candidateId ?? null,
      kind: request.kind ?? null,
      requireAdmin: request.requireAdmin === true,
    };
    if (typeof authorize !== 'function') {
      throw unauthorizedError('未配置可信 authorize 回调，拒绝访问候选正文与裁决', { ...baseDetails, reason: 'authorize-not-configured' });
    }
    let result;
    try {
      result = await authorize(request, access);
    } catch (err) {
      const wrapped = unauthorizedError('authorize 回调执行失败，拒绝访问', { ...baseDetails, reason: 'authorize-threw' });
      wrapped.cause = err;
      throw wrapped;
    }
    const requireAdmin = request.requireAdmin === true;
    const hasAdminVerifier = typeof verifyAdmin === 'function';
    const verdict = evaluateAuthResult(result, { requireAdmin, allowUnprovenAdmin: requireAdmin && hasAdminVerifier });
    if (!verdict.allowed) {
      const reason = verdict.reason === 'admin-proof-required' ? 'admin-proof-required' : 'denied';
      throw unauthorizedError(
        reason === 'admin-proof-required'
          ? '人设候选正文/裁决需要显式可信管理员权限证明（或通过 verifyAdmin）'
          : 'authorize 未授权该候选正文或裁决操作',
        { ...baseDetails, reason },
      );
    }
    if (requireAdmin && hasAdminVerifier) {
      let adminResult;
      try {
        adminResult = await verifyAdmin(access, request);
      } catch (err) {
        const wrapped = unauthorizedError('可信管理权限校验执行失败，拒绝访问人设候选正文', { ...baseDetails, reason: 'admin-verify-threw' });
        wrapped.cause = err;
        throw wrapped;
      }
      const adminVerdict = evaluateAuthResult(adminResult, { requireAdmin: false });
      if (!adminVerdict.allowed) {
        throw unauthorizedError('人设候选需要可信管理权限，未通过校验', { ...baseDetails, reason: 'admin-verification-failed' });
      }
    }
  }

  function lookupReplay(state, operationId, action, payloadHash, details = {}) {
    if (!isOwn(state.operations, operationId)) return null;
    const existing = state.operations[operationId];
    if (existing.action !== action || existing.payloadHash !== payloadHash) {
      throw operationConflictError(operationId, { existingAction: existing.action ?? null, action, ...details });
    }
    return cloneJsonValue(existing.result);
  }

  function recordOperation(state, operationId, action, payloadHash, candidateId, result) {
    state.operations[operationId] = { action, payloadHash, candidateId, result: cloneJsonValue(result) };
  }

  // ---------- 记录候选 ----------

  async function recordCandidate(input) {
    assertOptions(input, 'recordCandidate 参数');
    const scopeId = scopeOf(input.scopeId);
    const operationId = operationOf(input.operationId);
    const actor = normalizeActor(input.actor);
    const normalized = normalizeCandidate(input, { fixedKind: null, scopeId, where: 'recordCandidate' });
    if (normalized.kind === 'persona') {
      throw invalidInput('recordCandidate 仅处理 topic/core；人设冲突必须走 recordPersonaConflictAndFreeze');
    }
    const action = 'recordCandidate';
    const payloadHash = payloadHashFor(action, { scopeId, actor, candidate: candidateFingerprint(normalized) });

    return runLocked(async () => {
      const state = await readState(scopeId);
      const replay = lookupReplay(state, operationId, action, payloadHash, { scopeId });
      if (replay !== null) return replay;
      const nowIso = sampleNow();
      const candidateId = candidateIdFor(scopeId, action, operationId, payloadHash);
      const candidate = buildCandidateRecord(candidateId, normalized, nowIso, actor, operationId);
      state.candidates[candidateId] = candidate;
      const receipt = {
        candidateId,
        scopeId,
        kind: candidate.kind,
        target: candidate.target,
        status: candidate.status,
        reason: candidate.reason,
        hint: hintFor(candidate),
        createdAt: candidate.createdAt,
        frozen: false,
        operationId,
        actor,
      };
      recordOperation(state, operationId, action, payloadHash, candidateId, receipt);
      await writeState(scopeId, state);
      return cloneJsonValue(receipt);
    });
  }

  async function recordPersonaConflictAndFreeze(input) {
    assertOptions(input, 'recordPersonaConflictAndFreeze 参数');
    const scopeId = scopeOf(input.scopeId);
    const operationId = operationOf(input.operationId);
    const actor = normalizeActor(input.actor);
    const normalized = normalizeCandidate(input.candidate, { fixedKind: 'persona', scopeId, where: 'candidate' });
    const action = 'recordPersonaConflictAndFreeze';
    const payloadHash = payloadHashFor(action, { scopeId, actor, candidate: candidateFingerprint(normalized) });

    return runLocked(async () => {
      const state = await readState(scopeId);
      // 幂等重放优先于冻结拒绝：同一 operationId 同载荷返回原回执，异参仍按 OPERATION_CONFLICT 拒绝。
      const replay = lookupReplay(state, operationId, action, payloadHash, { scopeId });
      if (replay !== null) return replay;
      if (state.freeze.frozen) {
        const fv = freezeView(scopeId, state.freeze);
        throw personaFrozenError('该 scopeId 人设已冻结且存在未决候选，拒绝写入或制造第二个候选', fv);
      }
      const nowIso = sampleNow();
      const candidateId = candidateIdFor(scopeId, action, operationId, payloadHash);
      const candidate = buildCandidateRecord(candidateId, normalized, nowIso, actor, operationId);
      state.candidates[candidateId] = candidate;
      // 与首个候选写入同一个 state 对象、同一次 atomicReplace：同事务冻结，无半提交窗口。
      state.freeze = {
        frozen: true,
        candidateId,
        frozenAt: nowIso,
        frozenRevision: candidate.currentRevision ?? null,
        updatedAt: nowIso,
      };
      const receipt = {
        candidateId,
        scopeId,
        kind: candidate.kind,
        target: candidate.target,
        status: candidate.status,
        reason: candidate.reason,
        hint: hintFor(candidate),
        createdAt: candidate.createdAt,
        frozen: true,
        frozenAt: nowIso,
        frozenRevision: candidate.currentRevision ?? null,
        freeze: freezeView(scopeId, state.freeze),
        operationId,
        actor,
      };
      recordOperation(state, operationId, action, payloadHash, candidateId, receipt);
      await writeState(scopeId, state);
      return cloneJsonValue(receipt);
    });
  }

  // ---------- 脱敏列表与授权详情 ----------

  async function listCandidateSummaries(input) {
    assertOptions(input, 'listCandidateSummaries 参数');
    const scopeId = scopeOf(input.scopeId);
    let kinds = null;
    if (input.kind !== undefined && input.kind !== null) {
      if (typeof input.kind === 'string') {
        if (!KINDS.has(input.kind)) throw invalidInput('kind 必须是 topic|core|persona');
        kinds = new Set([input.kind]);
      } else if (Array.isArray(input.kind) && input.kind.length > 0 && input.kind.every((k) => typeof k === 'string' && KINDS.has(k))) {
        kinds = new Set(input.kind);
      } else {
        throw invalidInput('kind 必须是 topic|core|persona 或其非空数组');
      }
    }
    let statuses = null;
    if (input.status !== undefined && input.status !== null) {
      if (typeof input.status === 'string') {
        if (!STATUSES.has(input.status)) throw invalidInput('status 必须是 pending|deferred|resolved');
        statuses = new Set([input.status]);
      } else if (Array.isArray(input.status) && input.status.length > 0 && input.status.every((s) => typeof s === 'string' && STATUSES.has(s))) {
        statuses = new Set(input.status);
      } else {
        throw invalidInput('status 必须是 pending|deferred|resolved 或其非空数组');
      }
    }
    let target = null;
    if (input.target !== undefined && input.target !== null) {
      if (typeof input.target !== 'string' || input.target.length === 0) throw invalidInput('target 必须是非空字符串');
      target = input.target;
    }
    const includeResolved = input.includeResolved === true;

    return runLocked(async () => {
      const state = await readState(scopeId);
      const out = [];
      for (const candidate of Object.values(state.candidates)) {
        if (kinds && !kinds.has(candidate.kind)) continue;
        if (target !== null && candidate.target !== target) continue;
        if (statuses) {
          if (!statuses.has(candidate.status)) continue;
        } else if (!includeResolved && candidate.status === 'resolved') {
          continue;
        }
        out.push(summaryOf(candidate, state));
      }
      out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0));
      return out;
    });
  }

  async function readCandidateDetail(input) {
    assertOptions(input, 'readCandidateDetail 参数');
    const scopeId = scopeOf(input.scopeId);
    if (typeof input.candidateId !== 'string' || input.candidateId.length === 0) {
      throw invalidInput('candidateId 必须是非空字符串');
    }
    const candidateId = input.candidateId;
    const access = input.access;

    return runLocked(async () => {
      const state = await readState(scopeId);
      const candidate = isOwn(state.candidates, candidateId) ? state.candidates[candidateId] : null;
      await assertAuthorized({
        action: 'read-candidate-detail',
        scopeId,
        candidateId,
        kind: candidate ? candidate.kind : null,
        target: candidate ? candidate.target : null,
        status: candidate ? candidate.status : null,
        requireAdmin: candidate ? candidate.kind === 'persona' : false,
        access,
      }, access);
      if (!candidate) throw notFound(`候选 "${candidateId}" 不存在（scope ${scopeId}）`, { scopeId, candidateId });
      return detailOf(candidate, state, scopeId);
    });
  }

  // ---------- 冻结状态查询 ----------

  async function getPersonaFreezeState(input) {
    const scopeId = typeof input === 'string' ? scopeOf(input) : (assertOptions(input, 'getPersonaFreezeState 参数'), scopeOf(input.scopeId));
    return runLocked(async () => {
      const state = await readState(scopeId);
      return freezeView(scopeId, state.freeze);
    });
  }

  async function isPersonaFrozen(scopeInput) {
    const state = await getPersonaFreezeState(scopeInput);
    return state.frozen === true;
  }

  async function assertPersonaWritable(scopeInput) {
    const state = await getPersonaFreezeState(scopeInput);
    if (state.frozen) {
      throw personaFrozenError('该 scopeId 人设已冻结，禁止后续 Agent 改写（待授权管理员裁决）', state);
    }
    return true;
  }

  // ---------- 裁决与审计 ----------

  async function resolveCandidate(input) {
    assertOptions(input, 'resolveCandidate 参数');
    const scopeId = scopeOf(input.scopeId);
    if (typeof input.candidateId !== 'string' || input.candidateId.length === 0) {
      throw invalidInput('candidateId 必须是非空字符串');
    }
    const candidateId = input.candidateId;
    const resolution = input.resolution;
    if (typeof resolution !== 'string' || !RESOLUTIONS.has(resolution)) {
      throw invalidInput('resolution 必须是 keep-current|accept-proposed|reject-both|manual|defer');
    }
    const operationId = operationOf(input.operationId);
    const actor = normalizeActor(input.actor);
    const access = input.access;
    if (resolution === 'manual' && typeof input.manualBody !== 'string') {
      throw invalidInput('resolution=manual 时必须提供字符串 manualBody');
    }
    const manualBody = resolution === 'manual' ? input.manualBody : null;
    let latestCurrentInput;
    if (input.latestCurrent !== undefined) {
      if (typeof input.latestCurrent !== 'string') throw invalidInput('latestCurrent 必须是字符串');
      latestCurrentInput = input.latestCurrent;
    }
    let latestRevisionInput;
    if (input.latestRevision !== undefined) {
      latestRevisionInput = optionalString(input.latestRevision, 'latestRevision');
    }
    let reviewedRevisionInput;
    let reviewedCurrentInput;
    const hasReviewed = input.reviewedRevision !== undefined || input.reviewedCurrent !== undefined;
    if (hasReviewed) {
      reviewedRevisionInput = optionalString(input.reviewedRevision, 'reviewedRevision');
      if (reviewedRevisionInput === null || reviewedRevisionInput === undefined) {
        throw invalidInput('reviewedRevision 必须是非空字符串');
      }
      if (typeof input.reviewedCurrent !== 'string') {
        throw invalidInput('reviewedCurrent 必须是字符串');
      }
      reviewedCurrentInput = input.reviewedCurrent;
    }
    const maxChars = input.maxChars === undefined || input.maxChars === null ? null : input.maxChars;
    if (maxChars !== null && (!Number.isSafeInteger(maxChars) || maxChars <= 0)) {
      throw invalidInput('maxChars 必须是正整数或 null');
    }
    if (input.applyWrite !== undefined && input.applyWrite !== null && typeof input.applyWrite !== 'function') {
      throw invalidInput('applyWrite 必须是函数（或省略）');
    }
    const applyWrite = typeof input.applyWrite === 'function' ? input.applyWrite : null;
    const action = 'resolveCandidate';

    return runLocked(async () => {
      const state = await readState(scopeId);
      const candidate = isOwn(state.candidates, candidateId) ? state.candidates[candidateId] : null;
      // 先复核授权：撤权后连幂等重放与不存在探测都拒绝。
      await assertAuthorized({
        action: 'resolve-candidate',
        scopeId,
        candidateId,
        kind: candidate ? candidate.kind : null,
        target: candidate ? candidate.target : null,
        status: candidate ? candidate.status : null,
        resolution,
        operationId,
        actor,
        requireAdmin: candidate ? candidate.kind === 'persona' : false,
        access,
      }, access);
      if (!candidate) throw notFound(`候选 "${candidateId}" 不存在（scope ${scopeId}）`, { scopeId, candidateId });

      const latestCurrent = latestCurrentInput === undefined ? candidate.current : latestCurrentInput;
      const latestRevision = input.latestRevision === undefined ? candidate.currentRevision : latestRevisionInput;
      const payloadHash = payloadHashFor(action, {
        scopeId,
        candidateId,
        resolution,
        manualBody,
        latestCurrent,
        latestRevision,
        ...(hasReviewed ? { reviewedRevision: reviewedRevisionInput, reviewedCurrent: reviewedCurrentInput } : {}),
        maxChars,
        actor,
      });
      const replay = lookupReplay(state, operationId, action, payloadHash, { scopeId, candidateId });
      if (replay !== null) return replay;

      if (candidate.status === 'resolved') {
        throw invalidState(`候选 "${candidateId}" 已裁决（resolved），拒绝重复裁决`, {
          scopeId, candidateId, status: candidate.status, reason: 'candidate-already-resolved',
        });
      }

      const frozenNow = isCandidateFrozen(candidate, state);
      const common = {
        candidateId,
        scopeId,
        kind: candidate.kind,
        target: candidate.target,
        resolution,
        operationId,
        actor,
      };

      // 显式复核新版本：若磁盘在用户复核之后又发生新写入（如 C → D），必须拒绝并保持待裁决。
      if (hasReviewed && (latestRevision !== reviewedRevisionInput || latestCurrent !== reviewedCurrentInput)) {
        return {
          status: 'stale',
          reason: 'changed-since-review',
          merged: null,
          resolved: false,
          unfreeze: false,
          freezeRecommended: candidate.kind === 'persona',
          ...common,
          candidateStatus: candidate.status,
          frozen: frozenNow,
        };
      }

      let mergedResult;
      try {
        mergedResult = resolveConflict({
          kind: candidate.kind,
          base: candidate.base,
          // 保留 candidate.current / candidate.currentRevision 用于审计，
          // 仅在用户显式复核并确认最新磁盘版本且磁盘未再变更时，以复核正文作为本次裁决基准。
          current: hasReviewed ? reviewedCurrentInput : candidate.current,
          proposed: candidate.proposed,
          latestCurrent,
          maxChars,
          resolution,
          ...(resolution === 'manual' ? { manualBody } : {}),
        });
      } catch (err) {
        if (err instanceof StorageError) throw err;
        throw new StorageError('INVALID_INPUT', `冲突裁决输入被核心拒绝: ${err?.message ?? String(err)}`, {
          scopeId, candidateId, resolution, reason: 'core-validation-failed', coreCode: err?.code ?? null,
        });
      }

      // stale / budget-exceeded：不落盘、不解冻、不写审计、不登记 operationId。
      if (mergedResult.status === 'stale' || mergedResult.status === 'budget-exceeded') {
        return {
          ...mergedResult,
          ...common,
          candidateStatus: candidate.status,
          frozen: frozenNow,
        };
      }

      if (mergedResult.status === 'deferred') {
        const nowIso = sampleNow();
        candidate.status = 'deferred';
        candidate.deferredAt = nowIso;
        candidate.updatedAt = nowIso;
        candidate.lastResolutionOperationId = operationId;
        // 人设 defer 绝不解冻；freeze 保持原样。
        const response = {
          ...mergedResult,
          ...common,
          status: 'deferred',
          candidateStatus: 'deferred',
          frozen: frozenNow,
          deferredAt: nowIso,
        };
        state.resolutionHistory.push({
          at: nowIso,
          actor,
          resolution: 'defer',
          status: 'deferred',
          resolved: false,
          resultRevision: null,
          operationId,
          candidateId,
          scopeId,
          kind: candidate.kind,
          target: candidate.target,
        });
        recordOperation(state, operationId, action, payloadHash, candidateId, response);
        await writeState(scopeId, state);
        return cloneJsonValue(response);
      }

      if (mergedResult.status !== 'resolved') {
        throw invalidState('核心裁决返回未知状态，拒绝落盘', { scopeId, candidateId, coreStatus: mergedResult.status ?? null });
      }

      // 先采样可信时钟：时钟失败必须在任何外部 applyWrite 副作用之前抛错，
      // 避免外部正文已写而本地仍 pending+frozen、重试后重复 applyWrite。
      const nowIso = sampleNow();

      // 正式裁决：可选 applyWrite 先执行；回调抛错则不落状态、不解冻，让上层按原错误处理。
      // 两阶段崩溃边界：applyWrite 成功但随后 writeState 失败时，外部写入已发生而本地未提交；
      // 本层无法回滚外部写，由上层 s2 依据 operationId/resultRevision 做幂等协调后重试。
      let writeReceipt = null;
      if (applyWrite) {
        writeReceipt = await applyWrite(mergedResult.merged, {
          scopeId,
          candidateId,
          kind: candidate.kind,
          target: candidate.target,
          resolution,
          operationId,
          actor,
          latestRevision: latestRevision ?? null,
          manualBody: resolution === 'manual' ? manualBody : null,
        });
      }
      let resultRevision = null;
      if (typeof writeReceipt === 'string' && writeReceipt.length > 0) {
        resultRevision = writeReceipt;
      } else if (writeReceipt && typeof writeReceipt === 'object') {
        for (const key of ['resultRevision', 'revision', 'afterRevision', 'newRevision', 'version']) {
          if (typeof writeReceipt[key] === 'string' && writeReceipt[key].length > 0) { resultRevision = writeReceipt[key]; break; }
        }
      }
      if (resultRevision === null) resultRevision = sha256Hex(mergedResult.merged);
      if (typeof resultRevision !== 'string') resultRevision = String(resultRevision);

      candidate.status = 'resolved';
      candidate.resolvedAt = nowIso;
      candidate.updatedAt = nowIso;
      candidate.resolution = resolution;
      candidate.resolvedBy = actor;
      candidate.resultRevision = resultRevision;
      candidate.resolvedBody = mergedResult.merged;
      candidate.resolutionOperationId = operationId;
      if (hasReviewed) {
        candidate.reviewedRevision = reviewedRevisionInput;
        candidate.reviewedCurrent = reviewedCurrentInput;
      }

      const personaFrozenBefore = candidate.kind === 'persona' && state.freeze.frozen === true && state.freeze.candidateId === candidateId;
      if (personaFrozenBefore) {
        state.freeze = { frozen: false, candidateId: null, frozenAt: null, frozenRevision: null, updatedAt: nowIso };
      }
      // 仅当本次真的解除了该 persona 候选对应的冻结时才回执 unfreeze=true；
      // 人设仍冻结时裁决同 scope 的 topic/core 不得误报解冻。
      const unfreezeOccurred = candidate.kind === 'persona' && personaFrozenBefore && state.freeze.frozen === false;

      const historyEntry = {
        at: nowIso,
        actor,
        resolution,
        status: 'resolved',
        resolved: true,
        resultRevision,
        operationId,
        candidateId,
        scopeId,
        kind: candidate.kind,
        target: candidate.target,
        ...(hasReviewed ? {
          originalCurrentRevision: candidate.currentRevision ?? null,
          reviewedRevision: reviewedRevisionInput,
        } : {}),
      };
      state.resolutionHistory.push(historyEntry);

      const response = {
        ...mergedResult,
        ...common,
        status: 'resolved',
        resolved: true,
        unfreeze: unfreezeOccurred,
        candidateStatus: 'resolved',
        frozen: false,
        resultRevision,
        resolvedAt: nowIso,
      };
      recordOperation(state, operationId, action, payloadHash, candidateId, response);
      await writeState(scopeId, state);
      return cloneJsonValue(response);
    });
  }

  async function listResolutionHistory(input = {}) {
    assertOptions(input, 'listResolutionHistory 参数');
    const scopeId = scopeOf(input.scopeId);
    let candidateId = null;
    if (input.candidateId !== undefined && input.candidateId !== null) {
      if (typeof input.candidateId !== 'string' || input.candidateId.length === 0) throw invalidInput('candidateId 必须是非空字符串');
      candidateId = input.candidateId;
    }
    let target = null;
    if (input.target !== undefined && input.target !== null) {
      if (typeof input.target !== 'string' || input.target.length === 0) throw invalidInput('target 必须是非空字符串');
      target = input.target;
    }
    return runLocked(async () => {
      const state = await readState(scopeId);
      const entries = [];
      for (const entry of state.resolutionHistory) {
        if (candidateId !== null && entry.candidateId !== candidateId) continue;
        if (target !== null && entry.target !== target) continue;
        entries.push(cloneJsonValue(entry));
      }
      return entries;
    });
  }

  return Object.freeze({
    recordCandidate,
    recordPersonaConflictAndFreeze,
    isPersonaFrozen,
    getPersonaFreezeState,
    assertPersonaWritable,
    listCandidateSummaries,
    readCandidateDetail,
    resolveCandidate,
    listResolutionHistory,
  });
}

export default createConflictStore;

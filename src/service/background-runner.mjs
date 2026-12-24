// Shiori 0.7-05 · 统一后台任务运行编排（T20/T21）
//
// 职责边界：本模块只做「任务身份派生 → 非阻塞单领取 → 任期护栏上下文 → 提交确认」
// 的通用编排与内存租约适配器，不触达任何生成式模型、网络或文件系统；业务写入仍由
// 注入的 handler 通过四类执行器（organize/forgetting/temperature/index-rebuild）完成。
//
// fail-closed：锁/租约/授权状态不明（缺回调、抛错、返回非真值）一律拒绝续写，
// 抛出结构化错误 UNAUTHORIZED / STALE_TERM / LEASE_UNAVAILABLE；旧任期不得提交。
// 租约端口与 s1 的 createTaskLeaseStore 保持鸭子类型兼容（不静态导入 s1/s3 文件）。

import { createHash } from 'node:crypto';
import { validateOperationId } from '../storage/paths.mjs';

export const TASK_TYPES = Object.freeze(['organize', 'forgetting', 'temperature', 'index-rebuild']);

export const LEASE_ERROR_CODES = Object.freeze({
  STALE_TERM: 'STALE_TERM',
  LEASE_LOST: 'LEASE_LOST',
  LEASE_UNAVAILABLE: 'LEASE_UNAVAILABLE',
  UNAUTHORIZED: 'UNAUTHORIZED',
  AUTHORIZATION_REQUIRED: 'AUTHORIZATION_REQUIRED',
  OPERATION_CONFLICT: 'OPERATION_CONFLICT',
});

const KNOWN_CODES = new Set(Object.values(LEASE_ERROR_CODES));
const DEFAULT_LEASE_TTL_MS = 30000;
const HISTORY_LIMIT = 100;

/** 结构化后台任务/租约错误：code 为机器可判别字段，details 附诊断信息。 */
export function leaseError(code, message, details) {
  const error = new Error(message);
  error.name = 'BackgroundTaskError';
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

/** 护栏类错误：执行器 catch 内据此 rethrow，绝不把它伪装成业务失败吞掉。 */
export function isLeaseGuardError(error) {
  return error instanceof Error && typeof error.code === 'string' && KNOWN_CODES.has(error.code);
}

function errMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sha256hex(input) {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function stable(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') {
    const s = JSON.stringify(value);
    return s === undefined ? 'null' : s;
  }
  if (Array.isArray(value)) return '[' + value.map((v) => stable(v)).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
}

function digestValue(value) {
  try {
    return sha256hex(stable(value));
  } catch {
    return sha256hex(String(value));
  }
}

function cloneValue(value) {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

function cloneRecord(record) {
  return record === undefined ? undefined : cloneValue(record);
}

function pickPositiveInt(...values) {
  for (const v of values) {
    if (Number.isInteger(v) && v >= 1) return v;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 可选任期/权限护栏检查器（四类执行器共用）
// ---------------------------------------------------------------------------

/**
 * 构造执行器侧可选护栏检查器。
 *
 * - leaseGuard / verifyTerm 缺省（undefined/null）→ 未启用（legacy 行为零变化）；
 * - leaseGuard 可为函数 (kind, info) 或对象 { assertTermActive?, beforeCommit? }；
 * - verifyTerm 可为函数 (kind, info) 或对象 { assertTermActive?, beforeCommit? }；
 * - 回调必须严格返回 === true（Promise 会 await）；抛错：已知护栏错误码原样抛出，
 *   其余错误归为 LEASE_UNAVAILABLE；缺可用回调/非法类型归为 LEASE_UNAVAILABLE；
 * - 配置了护栏但回调返回非 true → STALE_TERM（fail-closed）。
 */
export function createLeaseGuardChecker({ leaseGuard, verifyTerm } = {}) {
  const configured = (leaseGuard !== undefined && leaseGuard !== null)
    || (verifyTerm !== undefined && verifyTerm !== null);

  function collect(source, label, kind, info) {
    if (source === undefined || source === null) return [];
    if (typeof source === 'function') {
      return [{ label, fn: () => source(kind, info) }];
    }
    if (typeof source !== 'object' || Array.isArray(source)) {
      throw leaseError('LEASE_UNAVAILABLE', `${label} 类型非法（须为函数或含回调对象，fail-closed）`, { kind, info });
    }
    const hasAssert = typeof source.assertTermActive === 'function';
    const hasCommit = typeof source.beforeCommit === 'function';
    const out = [];
    if (kind === 'commit') {
      if (hasAssert) out.push({ label: `${label}.assertTermActive`, fn: () => source.assertTermActive() });
      if (hasCommit) out.push({ label: `${label}.beforeCommit`, fn: () => source.beforeCommit() });
    } else if (hasAssert) {
      out.push({ label: `${label}.assertTermActive`, fn: () => source.assertTermActive() });
    } else if (hasCommit) {
      out.push({ label: `${label}.beforeCommit`, fn: () => source.beforeCommit() });
    }
    if (out.length === 0) {
      throw leaseError('LEASE_UNAVAILABLE', `${label} 缺少可调用的 assertTermActive/beforeCommit 回调（fail-closed）`, { kind, info });
    }
    return out;
  }

  async function check(kind, info = {}) {
    if (!configured) return true;
    if (kind !== 'write' && kind !== 'commit') {
      throw leaseError('INVALID_INPUT', 'leaseGuard.check kind 只允许 write / commit', { kind });
    }
    const checks = [
      ...collect(leaseGuard, 'leaseGuard', kind, info),
      ...collect(verifyTerm, 'verifyTerm', kind, info),
    ];
    for (const c of checks) {
      let result;
      try {
        result = await c.fn();
      } catch (error) {
        if (isLeaseGuardError(error)) throw error;
        throw leaseError('LEASE_UNAVAILABLE', `${c.label} 抛出未识别错误（租约状态不明，fail-closed）：${errMessage(error)}`, { kind, info, cause: errMessage(error) });
      }
      if (result !== true) {
        throw leaseError('STALE_TERM', `${c.label} 未严格返回 true（${kind}，fail-closed）`, { kind, info });
      }
    }
    return true;
  }

  return { configured, check };
}

// ---------------------------------------------------------------------------
// 内置内存租约适配器（自包含默认实现；语义与 s1 端口契约对齐，便于测试与单实例使用）
// ---------------------------------------------------------------------------

function builtinTaskKey({ libraryId = null, dataRoot = null, scopeId, taskType, windowKey } = {}) {
  if (typeof scopeId !== 'string' || scopeId.length === 0) {
    throw leaseError('INVALID_INPUT', 'buildTaskKey 需要非空字符串 scopeId', { scopeId });
  }
  if (!TASK_TYPES.includes(taskType)) {
    throw leaseError('INVALID_INPUT', `buildTaskKey 的 taskType 只允许 ${TASK_TYPES.join(' / ')}`, { taskType });
  }
  if (typeof windowKey !== 'string' || windowKey.length === 0) {
    throw leaseError('INVALID_INPUT', 'buildTaskKey 需要非空字符串 windowKey', { windowKey });
  }
  const digest = sha256hex(stable(['shiori-bg-task-v1', libraryId ?? null, dataRoot ?? null, scopeId, taskType, windowKey]));
  return `bg-${digest.slice(0, 32)}`;
}

/**
 * 自包含内存租约存储：实现 acquireLease / renewLease / assertTermActive / markCommitted /
 * releaseLease（外加 buildTaskKey / inspectLease / listLeases）。now 可注入（毫秒、Date 或 ISO）。
 */
export function createInMemoryTaskLeaseStore({ now = () => Date.now() } = {}) {
  if (typeof now !== 'function') {
    throw leaseError('INVALID_INPUT', 'createInMemoryTaskLeaseStore 的 now 必须是函数');
  }
  const records = new Map();

  function readNowMs() {
    const value = now();
    let ms;
    if (typeof value === 'number') ms = value;
    else if (value instanceof Date) ms = value.getTime();
    else if (typeof value === 'string') ms = Date.parse(value);
    else ms = NaN;
    if (!Number.isFinite(ms)) {
      throw leaseError('LEASE_UNAVAILABLE', '时钟返回值非法（租约状态不明，fail-closed）', { value: String(value) });
    }
    return ms;
  }

  function instanceDigest(id) {
    return sha256hex(String(id)).slice(0, 8);
  }

  function timelineEntry(kind, term, iso, instanceId) {
    return { kind, term, at: iso, instance: instanceDigest(instanceId) };
  }

  function buildTaskKey({ libraryId = null, dataRoot = null, scopeId, taskType, windowKey } = {}) {
    return builtinTaskKey({ libraryId, dataRoot, scopeId, taskType, windowKey });
  }

  function acquireLease({ taskId, scopeId, taskType, instanceId, leaseTtlMs, operationId, meta } = {}) {
    if (typeof taskId !== 'string' || taskId.length === 0) throw leaseError('INVALID_INPUT', 'acquireLease 需要非空字符串 taskId');
    if (typeof scopeId !== 'string' || scopeId.length === 0) throw leaseError('INVALID_INPUT', 'acquireLease 需要非空字符串 scopeId');
    if (!TASK_TYPES.includes(taskType)) throw leaseError('INVALID_INPUT', 'acquireLease 的 taskType 非法', { taskType });
    if (typeof instanceId !== 'string' || instanceId.length === 0) throw leaseError('INVALID_INPUT', 'acquireLease 需要非空字符串 instanceId');
    if (typeof leaseTtlMs !== 'number' || !Number.isFinite(leaseTtlMs) || leaseTtlMs <= 0) {
      throw leaseError('INVALID_INPUT', 'acquireLease 的 leaseTtlMs 必须是正有限数', { leaseTtlMs });
    }
    if (operationId !== undefined && operationId !== null && (typeof operationId !== 'string' || operationId.length === 0)) {
      throw leaseError('INVALID_INPUT', 'acquireLease 的 operationId 必须是非空字符串', { operationId });
    }
    const prev = records.get(taskId);
    // 0.7-05 R2：同一显式 taskId 的 scope/taskType 一致性必须先于所有状态早退校验，
    // 防止跨 scope/taskType 复用显式 taskId 时泄漏他方的 holder/expiresAt 或 completed 回执。
    if (prev !== undefined && (prev.scopeId !== scopeId || prev.taskType !== taskType)) {
      throw leaseError('INVALID_INPUT', '同一 taskId 的 scopeId/taskType 与既有记录不一致', { taskId });
    }
    if (prev !== undefined && prev.status === 'completed') {
      return {
        acquired: false, reason: 'already-completed', taskId,
        scopeId: prev.scopeId, taskType: prev.taskType,
        completedTerm: prev.completedTerm ?? prev.term,
        effectDigest: prev.effectDigest ?? null,
        receipt: cloneValue(prev.receipt ?? null),
      };
    }
    const nowMs = readNowMs();
    if (prev !== undefined && prev.status === 'active' && nowMs < prev.expiresAtMs) {
      return {
        acquired: false, reason: 'already-leased', taskId,
        activeTerm: prev.term, term: prev.term,
        holderInstanceId: prev.instanceId,
        expiresAt: prev.expiresAt,
      };
    }
    const term = (prev !== undefined ? prev.term : 0) + 1;
    const takenOver = prev !== undefined && prev.status === 'active';
    const iso = new Date(nowMs).toISOString();
    const expiresAtMs = nowMs + leaseTtlMs;
    const record = {
      taskId, scopeId, taskType, instanceId, term,
      status: 'active',
      operationId: operationId ?? null,
      meta: cloneValue(meta ?? null),
      acquiredAt: iso,
      renewedAt: iso,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      leaseTtlMs,
      completedTerm: null,
      completedAt: null,
      releasedAt: null,
      releasedReason: null,
      effectDigest: null,
      receipt: null,
      timeline: [
        ...(prev !== undefined ? prev.timeline : []),
        timelineEntry(takenOver ? 'taken-over' : 'acquired', term, iso, instanceId),
      ],
    };
    records.set(taskId, record);
    return {
      acquired: true, taskId, scopeId, taskType, instanceId, term,
      status: 'active', operationId: operationId ?? null,
      holderInstanceId: instanceId,
      acquiredAt: iso, renewedAt: iso, expiresAt: record.expiresAt,
    };
  }

  function renewLease({ taskId, instanceId, term, leaseTtlMs } = {}) {
    const record = records.get(taskId);
    if (record === undefined) throw leaseError('LEASE_LOST', '租约记录不存在，不能续约', { taskId });
    if (record.status !== 'active' || record.instanceId !== instanceId || record.term !== term) {
      throw leaseError('STALE_TERM', '旧任期或非持有者不能续约（租约已被接管/失效）', { taskId, term });
    }
    const nowMs = readNowMs();
    if (nowMs >= record.expiresAtMs) {
      throw leaseError('STALE_TERM', '租约已过期，不能续约', { taskId, term });
    }
    let ttl = leaseTtlMs === undefined ? record.leaseTtlMs : leaseTtlMs;
    if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) {
      throw leaseError('INVALID_INPUT', 'renewLease 的 leaseTtlMs 必须是正有限数', { leaseTtlMs });
    }
    const iso = new Date(nowMs).toISOString();
    record.expiresAtMs = nowMs + ttl;
    record.expiresAt = new Date(record.expiresAtMs).toISOString();
    record.renewedAt = iso;
    record.leaseTtlMs = ttl;
    record.timeline.push(timelineEntry('renewed', record.term, iso, instanceId));
    return { renewed: true, taskId, term: record.term, instanceId, expiresAt: record.expiresAt, renewedAt: iso, leaseTtlMs: ttl };
  }

  function assertTermActive({ taskId, instanceId, term } = {}) {
    const record = records.get(taskId);
    if (record === undefined) {
      throw leaseError('LEASE_UNAVAILABLE', '租约记录不存在（状态不明，fail-closed）', { taskId });
    }
    if (record.status !== 'active' || record.instanceId !== instanceId || record.term !== term) {
      throw leaseError('STALE_TERM', '租约已失效或被接管，旧任期不能写入', { taskId, term });
    }
    if (readNowMs() >= record.expiresAtMs) {
      throw leaseError('STALE_TERM', '租约已过期，不能写入', { taskId, term });
    }
    return true;
  }

  function markCommitted({ taskId, instanceId, term, operationId, effectDigest, receipt } = {}) {
    const record = records.get(taskId);
    if (record === undefined) {
      throw leaseError('LEASE_UNAVAILABLE', '租约记录不存在（状态不明，fail-closed）', { taskId });
    }
    if (record.status === 'completed') {
      if (record.term !== term || record.instanceId !== instanceId) {
        throw leaseError('STALE_TERM', '旧任期不能重复提交已完成任务', { taskId, term });
      }
      if (record.operationId !== operationId || record.effectDigest !== effectDigest) {
        throw leaseError('OPERATION_CONFLICT', '同 taskId 已完成，但 operationId/effectDigest 与既有提交不同', { taskId });
      }
      return {
        committed: true, replay: true, taskId, term: record.term, operationId,
        effectDigest, receipt: cloneValue(record.receipt), completedAt: record.completedAt,
      };
    }
    if (record.status !== 'active') {
      throw leaseError('STALE_TERM', '租约不再有效（非 active），不能提交', { taskId, status: record.status });
    }
    if (record.operationId !== null && record.operationId !== undefined && record.operationId !== operationId) {
      throw leaseError('OPERATION_CONFLICT', '提交 operationId 与领取时记录不一致', { taskId });
    }
    const nowMs = readNowMs();
    if (nowMs >= record.expiresAtMs || record.instanceId !== instanceId || record.term !== term) {
      throw leaseError('STALE_TERM', '旧任期或已过期租约不能提交（已被接管/失效）', { taskId, term });
    }
    const iso = new Date(nowMs).toISOString();
    record.status = 'completed';
    record.completedTerm = term;
    record.completedAt = iso;
    record.effectDigest = effectDigest ?? null;
    record.receipt = cloneValue(receipt ?? null);
    record.operationId = operationId ?? record.operationId;
    record.timeline.push(timelineEntry('committed', term, iso, instanceId));
    return {
      committed: true, replay: false, taskId, term, operationId,
      effectDigest: record.effectDigest, receipt: cloneValue(record.receipt), completedAt: iso,
    };
  }

  function releaseLease({ taskId, instanceId, term, reason } = {}) {
    const record = records.get(taskId);
    if (record === undefined) return { released: false, reason: 'not-found', taskId };
    if (record.status !== 'active') {
      return { released: false, reason: record.status === 'completed' ? 'already-completed' : 'not-active', taskId };
    }
    if (record.instanceId !== instanceId || record.term !== term) {
      return { released: false, reason: 'stale-term', taskId };
    }
    const nowMs = readNowMs();
    if (nowMs >= record.expiresAtMs) return { released: false, reason: 'expired', taskId };
    const iso = new Date(nowMs).toISOString();
    record.status = 'released';
    record.releasedAt = iso;
    record.releasedReason = reason ?? null;
    record.timeline.push(timelineEntry('released', record.term, iso, instanceId));
    return { released: true, taskId, term: record.term, releasedAt: iso, reason: reason ?? null };
  }

  function inspectLease({ taskId } = {}) {
    const record = records.get(taskId);
    return record === undefined ? null : cloneRecord(record);
  }

  function listLeases({ scopeId, taskType, status } = {}) {
    const out = [];
    for (const record of records.values()) {
      if (scopeId !== undefined && record.scopeId !== scopeId) continue;
      if (taskType !== undefined && record.taskType !== taskType) continue;
      if (status !== undefined && record.status !== status) continue;
      out.push(cloneRecord(record));
    }
    return out;
  }

  return {
    buildTaskKey, acquireLease, renewLease, assertTermActive, markCommitted, releaseLease,
    inspectLease, listLeases,
  };
}

// ---------------------------------------------------------------------------
// 后台任务运行编排器
// ---------------------------------------------------------------------------

function safeProp(obj, key) {
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

/**
 * 0.7-05 R1：租约端口返回形状一律「显式成功」才接受，状态不明一律 fail-closed。
 * assertTermActive 只接受严格 true，或对象显式 active===true / ok===true / valid===true，
 * 且无相反 false、无非 active 状态、无已知错误码。
 */
function termResultActive(result) {
  if (result === true) return true;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return false;
  const active = safeProp(result, 'active');
  const ok = safeProp(result, 'ok');
  const valid = safeProp(result, 'valid');
  if (!(active === true || ok === true || valid === true)) return false;
  if (active === false || ok === false || valid === false) return false;
  if (safeProp(result, 'acquired') === false || safeProp(result, 'renewed') === false
    || safeProp(result, 'committed') === false || safeProp(result, 'released') === true) return false;
  const status = safeProp(result, 'status');
  if (status !== undefined && status !== null && status !== 'active') return false;
  if (KNOWN_CODES.has(safeProp(result, 'code'))) return false;
  return true;
}

/** 续约成功只接受严格 true，或对象显式 renewed===true / ok===true / active===true 且无相反标记。 */
function renewResultAccepted(result) {
  if (result === true) return true;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return false;
  const renewed = safeProp(result, 'renewed');
  const ok = safeProp(result, 'ok');
  const active = safeProp(result, 'active');
  if (!(renewed === true || ok === true || active === true)) return false;
  if (renewed === false || ok === false || active === false || safeProp(result, 'acquired') === false
    || safeProp(result, 'valid') === false || safeProp(result, 'released') === true) return false;
  const status = safeProp(result, 'status');
  if (status !== undefined && status !== null && status !== 'active') return false;
  if (KNOWN_CODES.has(safeProp(result, 'code'))) return false;
  return true;
}

/** 提交成功只接受严格 true，或对象显式 committed===true / ok===true / status==="completed" 且无相反标记。 */
function commitResultAccepted(result) {
  if (result === true) return true;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return false;
  const committed = safeProp(result, 'committed');
  const ok = safeProp(result, 'ok');
  const status = safeProp(result, 'status');
  if (!(committed === true || ok === true || status === 'completed')) return false;
  if (committed === false || ok === false || safeProp(result, 'acquired') === false
    || safeProp(result, 'valid') === false || safeProp(result, 'released') === true) return false;
  if (status !== undefined && status !== null && status !== 'completed') return false;
  if (KNOWN_CODES.has(safeProp(result, 'code'))) return false;
  return true;
}

/**
 * 创建后台任务运行编排器。
 *
 * @param {object} options
 * @param {object} options.leaseStore s1 鸭子类型租约端口（缺方法运行时 fail-closed）
 * @param {string} options.instanceId 本实例标识
 * @param {(request:object)=>boolean|Promise<boolean>} options.authorize 可信授权判定，须严格 === true
 * @param {()=>number|string|Date} [options.now] 诊断时钟（租约时钟由 leaseStore 注入）
 * @param {number} [options.defaultLeaseTtlMs=30000] 默认租期
 * @param {boolean} [options.autoRenew=true] 执行期间是否自动续约
 * @param {number} [options.renewIntervalMs] 自动续约间隔（默认 ttl/2，最小 10ms）
 */
export function createBackgroundTaskRunner(options) {
  if (!isPlainObject(options)) {
    throw leaseError('INVALID_INPUT', 'createBackgroundTaskRunner options 必须是普通对象');
  }
  const {
    leaseStore, instanceId, authorize,
    now = () => Date.now(),
    defaultLeaseTtlMs = DEFAULT_LEASE_TTL_MS,
    autoRenew = true,
    renewIntervalMs,
    libraryId: defaultLibraryId = null,
    dataRoot: defaultDataRoot = null,
  } = options;
  if (leaseStore === null || typeof leaseStore !== 'object') {
    throw leaseError('INVALID_INPUT', 'createBackgroundTaskRunner 需要 leaseStore 对象');
  }
  if (typeof instanceId !== 'string' || instanceId.trim() === '') {
    throw leaseError('INVALID_INPUT', 'createBackgroundTaskRunner 需要非空字符串 instanceId');
  }
  if (typeof now !== 'function') {
    throw leaseError('INVALID_INPUT', 'createBackgroundTaskRunner 的 now 必须是函数');
  }
  if (!Number.isInteger(defaultLeaseTtlMs) || defaultLeaseTtlMs <= 0) {
    throw leaseError('INVALID_INPUT', 'defaultLeaseTtlMs 必须是正整数');
  }
  if (typeof autoRenew !== 'boolean') {
    throw leaseError('INVALID_INPUT', 'autoRenew 必须是布尔值');
  }
  const effectiveRenewIntervalMs = renewIntervalMs === undefined
    ? Math.max(10, Math.floor(defaultLeaseTtlMs / 2))
    : renewIntervalMs;
  if (!Number.isInteger(effectiveRenewIntervalMs) || effectiveRenewIntervalMs <= 0) {
    throw leaseError('INVALID_INPUT', 'renewIntervalMs 必须是正整数');
  }

  const history = [];
  const totals = { executed: 0, committed: 0, notExecuted: 0, failed: 0 };
  const activeTasks = new Map();

  function runnerNowMs() {
    try {
      const value = now();
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
      if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
      }
    } catch { /* 诊断时钟异常不致命 */ }
    return Date.now();
  }
  function runnerNowIso() {
    return new Date(runnerNowMs()).toISOString();
  }
  function pushHistory(entry) {
    history.push({ at: runnerNowIso(), instanceId, ...entry });
    if (history.length > HISTORY_LIMIT) history.splice(0, history.length - HISTORY_LIMIT);
  }

  async function invokeLease(method, args, label, phase) {
    if (typeof leaseStore[method] !== 'function') {
      throw leaseError('LEASE_UNAVAILABLE', `leaseStore.${label} 缺失或非函数（fail-closed）`, { phase });
    }
    try {
      return await leaseStore[method](args);
    } catch (error) {
      if (isLeaseGuardError(error)) throw error;
      throw leaseError('LEASE_UNAVAILABLE', `leaseStore.${label} 抛出未识别错误（租约状态不明，fail-closed）：${errMessage(error)}`, { phase, cause: errMessage(error) });
    }
  }

  async function validateAuthorize(baseInfo, phase, extra = {}) {
    const request = {
      kind: 'background-task', action: 'background-task', phase,
      ...baseInfo, ...extra,
    };
    if (typeof authorize !== 'function') {
      throw leaseError('UNAUTHORIZED', `authorize 未配置或非函数（${phase}，fail-closed）`, { phase });
    }
    let granted;
    try {
      granted = await authorize(request);
    } catch (error) {
      if (error instanceof Error && (error.code === 'UNAUTHORIZED' || error.code === 'AUTHORIZATION_REQUIRED')) {
        throw leaseError(error.code, error.message, { phase });
      }
      throw leaseError('UNAUTHORIZED', `authorize 抛出错误（授权状态未知，fail-closed）：${errMessage(error)}`, { phase, cause: errMessage(error) });
    }
    if (granted !== true) {
      throw leaseError('UNAUTHORIZED', `authorize 未严格返回 true（${phase}，fail-closed）`, { phase });
    }
  }

  async function checkTermFor(target, phase) {
    const result = await invokeLease('assertTermActive', {
      taskId: target.taskId, instanceId: target.instanceId, term: target.term,
    }, 'assertTermActive', phase);
    if (!termResultActive(result)) {
      throw leaseError('STALE_TERM', 'assertTermActive 返回非真值（租约失效或被接管，fail-closed）', { phase, resultType: typeof result });
    }
  }

  async function deriveTaskId(scopeId, taskType, windowKey, libraryId, dataRoot) {
    if (typeof leaseStore.buildTaskKey === 'function') {
      let r;
      try {
        r = await leaseStore.buildTaskKey({ libraryId, dataRoot, scopeId, taskType, windowKey });
      } catch (error) {
        // 0.7-05 R6：外部 buildTaskKey 失败不得静默退回内置派生（双端可能分叉成两个任务）。
        if (isLeaseGuardError(error)) throw error;
        throw leaseError('LEASE_UNAVAILABLE', `leaseStore.buildTaskKey 抛出未识别错误（taskId 状态不明，fail-closed）：${errMessage(error)}`, { scopeId, taskType, windowKey, libraryId, dataRoot, cause: errMessage(error) });
      }
      if (typeof r !== 'string' || r.length === 0 || r.length > 256) {
        throw leaseError('LEASE_UNAVAILABLE', 'leaseStore.buildTaskKey 返回非法 taskId（须为 1..256 字符字符串，fail-closed）', { scopeId, taskType, windowKey, libraryId, dataRoot, resultType: typeof r });
      }
      return r;
    }
    return builtinTaskKey({ libraryId, dataRoot, scopeId, taskType, windowKey });
  }
  function deriveOperationId(taskId) {
    return `bgop-${sha256hex('shiori-bg-operation-v1' + String.fromCharCode(0) + taskId).slice(0, 32)}`;
  }

  async function run(spec, handlerArg) {
    if (!isPlainObject(spec)) {
      throw leaseError('INVALID_INPUT', 'runner.run spec 必须是普通对象');
    }
    const allowedSpecKeys = new Set(['scopeId', 'taskType', 'windowKey', 'taskId', 'operationId', 'leaseTtlMs', 'meta', 'effectDigest', 'run', 'libraryId', 'dataRoot']);
    for (const key of Object.keys(spec)) {
      if (!allowedSpecKeys.has(key)) throw leaseError('INVALID_INPUT', `runner.run spec 含未知键 "${key}"`, { key });
    }
    const handler = typeof handlerArg === 'function' ? handlerArg : (typeof spec.run === 'function' ? spec.run : null);
    if (handler === null) throw leaseError('INVALID_INPUT', 'runner.run 需要 handler 函数（第二参数或 spec.run）');
    const { scopeId, taskType, windowKey } = spec;
    if (typeof scopeId !== 'string' || scopeId.length === 0) throw leaseError('INVALID_INPUT', 'spec.scopeId 必须是非空字符串');
    if (!TASK_TYPES.includes(taskType)) throw leaseError('INVALID_INPUT', `spec.taskType 只允许 ${TASK_TYPES.join(' / ')}`, { taskType });
    if (typeof windowKey !== 'string' || windowKey.length === 0) throw leaseError('INVALID_INPUT', 'spec.windowKey 必须是非空字符串');
    const leaseTtlMs = spec.leaseTtlMs === undefined ? defaultLeaseTtlMs : spec.leaseTtlMs;
    if (!Number.isInteger(leaseTtlMs) || leaseTtlMs <= 0) throw leaseError('INVALID_INPUT', 'spec.leaseTtlMs 必须是正整数');
    const taskLibraryId = spec.libraryId === undefined ? defaultLibraryId : spec.libraryId;
    const taskDataRoot = spec.dataRoot === undefined ? defaultDataRoot : spec.dataRoot;
    for (const [field, value] of [['libraryId', taskLibraryId], ['dataRoot', taskDataRoot]]) {
      if (value !== null && value !== undefined && typeof value !== 'string') {
        throw leaseError('INVALID_INPUT', `spec.${field} 只允许字符串或 null`, { field });
      }
    }
    let explicitOperationId = null;
    if (spec.operationId !== undefined) {
      try {
        validateOperationId(spec.operationId);
      } catch (error) {
        throw leaseError('INVALID_INPUT', `spec.operationId 非法：${errMessage(error)}`, {});
      }
      explicitOperationId = spec.operationId;
    }
    let taskId;
    if (spec.taskId !== undefined) {
      if (typeof spec.taskId !== 'string' || spec.taskId.length === 0 || spec.taskId.length > 256) {
        throw leaseError('INVALID_INPUT', 'spec.taskId 必须是 1..256 字符的非空字符串');
      }
      taskId = spec.taskId;
    } else {
      taskId = await deriveTaskId(scopeId, taskType, windowKey, taskLibraryId ?? null, taskDataRoot ?? null);
    }
    const operationId = explicitOperationId ?? deriveOperationId(taskId);
    const baseInfo = { taskId, scopeId, taskType, windowKey, operationId, instanceId, libraryId: taskLibraryId ?? null, dataRoot: taskDataRoot ?? null };
    const authorizeCheck = (phase, extra = {}) => validateAuthorize(baseInfo, phase, extra);

    // 0) 关键租约回调缺失 → 立即 fail-closed（不触 leaseStore、不进 handler、零写盘）。
    for (const method of ['acquireLease', 'assertTermActive', 'markCommitted']) {
      if (typeof leaseStore[method] !== 'function') {
        pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'preflight', outcome: 'failed', code: 'LEASE_UNAVAILABLE', missing: method });
        totals.failed += 1;
        throw leaseError('LEASE_UNAVAILABLE', `leaseStore.${method} 缺失或非函数（fail-closed）`, { method });
      }
    }

    // 1) 领取前先复核授权：失败不触 leaseStore、不调用 handler、零写盘。
    try {
      await authorizeCheck('before-acquire');
    } catch (error) {
      pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'before-acquire', outcome: 'rejected', code: error?.code ?? null, message: errMessage(error) });
      totals.failed += 1;
      throw error;
    }

    // 2) 非阻塞领取：同 taskId 有健康持有者/已完成立即返回，不等待其他实例。
    let acquiredRaw;
    try {
      acquiredRaw = await invokeLease('acquireLease', {
        taskId, scopeId, taskType, instanceId, leaseTtlMs, operationId, meta: spec.meta ?? null,
      }, 'acquireLease', 'acquire');
    } catch (error) {
      pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'acquire', outcome: 'failed', code: error?.code ?? null, message: errMessage(error) });
      totals.failed += 1;
      throw error;
    }
    if (acquiredRaw === null || typeof acquiredRaw !== 'object' || Array.isArray(acquiredRaw)) {
      pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'acquire', outcome: 'failed', code: 'LEASE_UNAVAILABLE', message: 'acquireLease 返回非对象' });
      totals.failed += 1;
      throw leaseError('LEASE_UNAVAILABLE', 'acquireLease 返回非对象（租约状态不明，fail-closed）', {});
    }
    if (acquiredRaw.acquired !== true && acquiredRaw.acquired !== false) {
      pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'acquire', outcome: 'failed', code: 'LEASE_UNAVAILABLE', message: 'acquireLease 未显式返回 acquired:true/false' });
      totals.failed += 1;
      throw leaseError('LEASE_UNAVAILABLE', 'acquireLease 未显式返回 acquired:true/false（租约状态不明，fail-closed）', { acquiredType: typeof acquiredRaw.acquired });
    }
    if (acquiredRaw.acquired === false) {
      const reason = acquiredRaw.reason;
      if (reason === 'already-leased') {
        const out = {
          executed: false, reason: 'already-leased', taskId, scopeId, taskType, windowKey, operationId,
          activeTerm: pickPositiveInt(acquiredRaw.activeTerm, acquiredRaw.term, acquiredRaw.lease?.term),
          holderInstanceId: acquiredRaw.holderInstanceId ?? acquiredRaw.lease?.holderInstanceId ?? null,
          expiresAt: acquiredRaw.expiresAt ?? acquiredRaw.lease?.expiresAt ?? null,
        };
        pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'acquire', outcome: 'not-executed', reason, activeTerm: out.activeTerm });
        totals.notExecuted += 1;
        return out;
      }
      if (reason === 'already-completed') {
        const out = {
          executed: false, reason: 'already-completed', taskId, scopeId, taskType, windowKey, operationId,
          completedTerm: pickPositiveInt(acquiredRaw.completedTerm, acquiredRaw.term, acquiredRaw.lease?.term),
          effectDigest: acquiredRaw.effectDigest ?? null,
          receipt: acquiredRaw.receipt ?? null,
        };
        pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'acquire', outcome: 'not-executed', reason, completedTerm: out.completedTerm });
        totals.notExecuted += 1;
        return out;
      }
      pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'acquire', outcome: 'failed', code: 'LEASE_UNAVAILABLE', reason: String(reason) });
      totals.failed += 1;
      throw leaseError('LEASE_UNAVAILABLE', `acquireLease 返回未知 reason "${String(reason)}"（状态不明，fail-closed）`, { reason: reason ?? null });
    }
    const term = pickPositiveInt(acquiredRaw.term, acquiredRaw.lease?.term, acquiredRaw.record?.term, acquiredRaw.activeTerm);
    if (term === null || acquiredRaw.ok === false || acquiredRaw.valid === false || acquiredRaw.active === false
      || (acquiredRaw.status !== undefined && acquiredRaw.status !== null && acquiredRaw.status !== 'active')) {
      pushHistory({ taskId, scopeId, taskType, windowKey, operationId, phase: 'acquire', outcome: 'failed', code: 'LEASE_UNAVAILABLE', message: 'acquireLease 成功返回缺少合法 term 或含相反状态' });
      totals.failed += 1;
      throw leaseError('LEASE_UNAVAILABLE', 'acquireLease 成功返回缺少合法 term 或形状不可识别（状态不明，fail-closed）', {});
    }

    // 3) 持有租约：登记活动任务、启动可选自动续约（unref 不阻塞进程退出）。
    activeTasks.set(taskId, { taskId, scopeId, taskType, windowKey, operationId, term, startedAt: runnerNowIso() });
    let stopped = false;
    let renewTimer = null;
    let renewing = false;
    const stopTimer = () => {
      if (renewTimer !== null) {
        clearInterval(renewTimer);
        renewTimer = null;
      }
    };
    const target = { taskId, instanceId, term };
    async function callRenew() {
      const r = await invokeLease('renewLease', { taskId, instanceId, term, leaseTtlMs }, 'renewLease', 'renew');
      if (!renewResultAccepted(r)) {
        const code = (r !== null && typeof r === 'object' && KNOWN_CODES.has(safeProp(r, 'code'))) ? safeProp(r, 'code') : 'STALE_TERM';
        throw leaseError(code, 'renewLease 未显式确认续约或含相反状态（fail-closed）', { taskId, term });
      }
      return { renewed: true, taskId, term, expiresAt: (r !== null && typeof r === 'object') ? (safeProp(r, 'expiresAt') ?? null) : null };
    }
    if (autoRenew) {
      renewTimer = setInterval(() => {
        if (stopped || renewing) return;
        renewing = true;
        callRenew().catch(() => {
          stopTimer();
        }).finally(() => {
          renewing = false;
        });
      }, effectiveRenewIntervalMs);
      if (renewTimer !== null && typeof renewTimer.unref === 'function') renewTimer.unref();
    }
    async function checkGuard(kind, label) {
      const phase = kind === 'commit' ? 'before-commit' : 'before-write';
      await authorizeCheck(phase, { guard: label });
      await checkTermFor(target, phase);
      return true;
    }
    const ctx = Object.freeze({
      taskId, scopeId, taskType, windowKey, operationId, term, instanceId, leaseTtlMs,
      leaseGuard: Object.freeze({
        assertTermActive: () => checkGuard('write', 'leaseGuard.assertTermActive'),
        beforeCommit: () => checkGuard('commit', 'leaseGuard.beforeCommit'),
      }),
      verifyTerm: () => checkGuard('write', 'verifyTerm'),
      assertTermActive: () => checkGuard('write', 'ctx.assertTermActive'),
      beforeCommit: () => checkGuard('commit', 'ctx.beforeCommit'),
      check: (kind) => checkGuard(kind, 'ctx.check'),
      authorize: async (requestInfo) => {
        await authorizeCheck('task-authorize', isPlainObject(requestInfo) ? { request: requestInfo } : {});
        return true;
      },
      renew: async () => {
        try {
          return await callRenew();
        } catch (error) {
          stopTimer();
          throw error;
        }
      },
      release: async (reason) => {
        const r = await invokeLease('releaseLease', {
          taskId, instanceId, term, reason: typeof reason === 'string' ? reason : 'released-by-handler',
        }, 'releaseLease', 'release');
        stopTimer();
        if (r === false || (r !== null && typeof r === 'object' && r.released === false)) {
          return { released: false, ...(r !== null && typeof r === 'object' ? r : { reason: 'stale-term' }) };
        }
        return r === undefined ? { released: true, taskId, term } : r;
      },
      status: () => ({ taskId, term, operationId, instanceId }),
    });

    // 4) 执行与提交：handler 前后均复核授权与任期；失败不 markCommitted 不 release（靠到期接管）。
    try {
      await authorizeCheck('before-execute', { stage: 'runner-before-execute' });
      await checkTermFor(target, 'before-execute');
      const value = await handler(ctx);
      await authorizeCheck('before-commit', { stage: 'runner-before-mark-committed' });
      await checkTermFor(target, 'before-commit');
      const effectDigest = spec.effectDigest === undefined ? digestValue(value) : spec.effectDigest;
      const receipt = value === undefined ? null : value;
      const mc = await invokeLease('markCommitted', {
        taskId, instanceId, term, operationId, effectDigest, receipt,
      }, 'markCommitted', 'commit');
      if (!commitResultAccepted(mc)) {
        const code = (mc !== null && typeof mc === 'object' && KNOWN_CODES.has(safeProp(mc, 'code'))) ? safeProp(mc, 'code') : 'STALE_TERM';
        throw leaseError(code, 'markCommitted 未显式确认提交或含相反状态（fail-closed）', { taskId, term });
      }
      totals.executed += 1;
      totals.committed += 1;
      pushHistory({ taskId, scopeId, taskType, windowKey, operationId, term, phase: 'commit', outcome: 'completed' });
      return {
        executed: true, committed: true, taskId, scopeId, taskType, windowKey, operationId,
        term, instanceId, effectDigest, result: receipt,
        receipt: mc === undefined ? null : mc,
      };
    } catch (error) {
      totals.failed += 1;
      pushHistory({
        taskId, scopeId, taskType, windowKey, operationId, term, phase: 'execute', outcome: 'failed',
        code: (error !== null && typeof error === 'object' && typeof error.code === 'string') ? error.code : null,
        message: errMessage(error),
      });
      throw error;
    } finally {
      stopped = true;
      stopTimer();
      activeTasks.delete(taskId);
    }
  }

  /** 供四类执行器复用：按 { taskId, term } 绑定任期与授权复核（每次调用实时问 leaseStore）。 */
  function leaseGuard({ taskId, term, scopeId = null, taskType = null, windowKey = null, operationId = null, instanceId: guardInstanceId } = {}) {
    if (typeof taskId !== 'string' || taskId.length === 0 || !Number.isInteger(term) || term < 1) {
      throw leaseError('INVALID_INPUT', 'runner.leaseGuard 需要 { taskId, term }（term 为正整数）', {});
    }
    const useInstance = guardInstanceId ?? instanceId;
    const baseInfo = { taskId, scopeId, taskType, windowKey, operationId, instanceId: useInstance };
    const target = { taskId, instanceId: useInstance, term };
    const check = async (kind, label) => {
      const phase = kind === 'commit' ? 'before-commit' : 'before-write';
      await validateAuthorize(baseInfo, phase, { guard: label, source: 'runner.leaseGuard' });
      await checkTermFor(target, phase);
      return true;
    };
    return Object.freeze({
      assertTermActive: () => check('write', 'runner.leaseGuard.assertTermActive'),
      beforeCommit: () => check('commit', 'runner.leaseGuard.beforeCommit'),
    });
  }

  function status() {
    return {
      instanceId,
      active: [...activeTasks.values()].map((t) => ({ ...t })),
      totals: { ...totals },
      history: history.map((h) => ({ ...h })),
    };
  }
  function diagnostics() {
    return status();
  }

  return { run, leaseGuard, status, diagnostics };
}

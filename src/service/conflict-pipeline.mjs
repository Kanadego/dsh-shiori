/** 0.7-04 conflict pipeline: merge helpers + self-contained in-memory conflict candidate store.
 *
 * Dependency direction: core/conflict-merge.mjs only. No s1/s3 unmerged files are imported.
 * The in-memory store implements the duck port consumed by service/index.mjs; a file-backed
 * store (conflict-store.mjs from the other worker) can be injected via `conflictStore`.
 */
import { resolveConflict } from '../core/conflict-merge.mjs';

const RESOLUTIONS = Object.freeze(['keep-current', 'accept-proposed', 'reject-both', 'manual', 'defer']);

function codedError(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// 与 s1 文件库同口径的管理凭据字段；management/trustedManagement 保留给旧调用方。
function hasManagementAccess(access) {
  return isObject(access) && (
    access.admin === true || access.trustedAdmin === true || access.isAdmin === true
    || access.management === true || access.trustedManagement === true || access.personaManagement === true
  );
}

/** append when the proposal is base + suffix; rewrite otherwise. */
export function chooseMergeMode(base, proposed) {
  return typeof base === 'string' && typeof proposed === 'string'
    && proposed.length > base.length && proposed.startsWith(base) ? 'append' : 'rewrite';
}

export function conflictHint({ kind, target, candidateId, reason }) {
  const subject = kind === 'persona' ? '人格卡（persona）'
    : (kind === 'core' ? '核心记忆（core）' : `专题 ${target ?? ''}`.trim());
  const frozen = kind === 'persona' ? '人格已冻结，后续人格写入会被拒绝（PERSONA_FROZEN），其他记忆仍可继续写入；' : '';
  return `检测到${subject}并发修改，未自动覆盖（${reason ?? 'conflict'}），内容已保留为候选 ${candidateId}。${frozen}`
    + '请审阅候选并通过 resolveConflictCandidate 选择处理方式：keep-current / accept-proposed / reject-both / manual / defer。';
}

function targetKey(kind, target) {
  if (kind !== 'topic') return null;
  return typeof target === 'string' && target.startsWith('topic:') ? target.slice(6) : null;
}

function payloadFingerprint(payload) {
  return JSON.stringify([
    payload.kind ?? null, payload.target ?? null,
    payload.base ?? null, payload.current ?? null, payload.proposed ?? null,
    payload.baseRevision ?? null, payload.currentRevision ?? null,
    payload.reason ?? null,
  ]);
}

function normalizeCandidateInput(args = {}) {
  const nested = isObject(args.candidate) ? args.candidate : {};
  const kind = args.kind ?? nested.kind ?? 'persona';
  const target = args.target ?? nested.target ?? (kind === 'core' ? 'core' : (kind === 'persona' ? 'persona' : null));
  return {
    kind, target,
    base: args.base ?? nested.base ?? null,
    current: args.current ?? nested.current ?? '',
    proposed: args.proposed ?? nested.proposed ?? '',
    baseRevision: args.baseRevision ?? nested.baseRevision ?? null,
    currentRevision: args.currentRevision ?? nested.currentRevision ?? null,
    hunks: args.hunks ?? nested.hunks ?? [],
    group: args.group ?? nested.group ?? null,
    reason: args.reason ?? nested.reason ?? null,
    key: args.key ?? nested.key ?? targetKey(kind, target),
  };
}

/**
 * Create the default in-memory conflict store (duck port).
 * Port: recordCandidate, recordPersonaConflictAndFreeze, isPersonaFrozen, getPersonaFreezeState,
 * assertPersonaWritable, listCandidateSummaries, readCandidateDetail, resolveCandidate,
 * listResolutionHistory.
 */
export function createInMemoryConflictStore({ now = () => new Date(), authorize = null } = {}) {
  const scopes = new Map();
  let counter = 0;

  function stamp() {
    const value = now();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error('conflict store clock must return a valid time');
    return date.toISOString();
  }

  function peekScope(scopeId) {
    return scopes.get(scopeId) ?? null;
  }

  function scopeOf(scopeId) {
    let state = scopes.get(scopeId);
    if (!state) {
      state = { candidates: new Map(), opIndex: new Map(), resolutionOps: new Map(), freeze: null, audit: [] };
      scopes.set(scopeId, state);
    }
    return state;
  }

  function isPersonaFrozen(scopeId) {
    const state = peekScope(scopeId);
    return Boolean(state?.freeze);
  }

  function getPersonaFreezeState(scopeId) {
    const state = peekScope(scopeId);
    return state?.freeze ? clone(state.freeze) : null;
  }

  function assertPersonaWritable(scopeId) {
    const state = peekScope(scopeId);
    if (state?.freeze) {
      throw codedError('PERSONA_FROZEN',
        `persona is frozen by unresolved conflict candidate ${state.freeze.candidateId}; resolve it before writing persona again`,
        { scopeId, candidateId: state.freeze.candidateId, frozenAt: state.freeze.frozenAt, frozenRevision: state.freeze.frozenRevision ?? null });
    }
  }

  function frozenFlag(state, candidate) {
    return candidate.kind === 'persona' && state?.freeze?.candidateId === candidate.candidateId;
  }

  function summaryOf(state, candidate) {
    return {
      candidateId: candidate.candidateId,
      scopeId: candidate.scopeId,
      kind: candidate.kind,
      target: candidate.target,
      key: candidate.key ?? null,
      status: candidate.status,
      reason: candidate.reason ?? null,
      hint: candidate.hint,
      createdAt: candidate.createdAt,
      updatedAt: candidate.updatedAt,
      frozen: frozenFlag(state, candidate),
    };
  }

  async function assertAuthorize(ctx, access, { requireAdmin = false } = {}) {
    const evaluate = (decision) => {
      if (decision === true) return;
      if (!isObject(decision)) {
        throw codedError('UNAUTHORIZED', 'conflict access denied', { reason: 'denied' });
      }
      if (decision.allowed === false || decision.ok === false || decision.authorized === false) {
        throw codedError('UNAUTHORIZED', `conflict access denied: ${decision?.reason ?? 'denied'}`, { reason: decision?.reason ?? 'denied' });
      }
      if (decision.allowed === true || decision.ok === true || decision.authorized === true
        || decision.admin === true || decision.trustedAdmin === true || decision.isAdmin === true) return;
      throw codedError('UNAUTHORIZED', 'conflict access denied', { reason: 'denied' });
    };
    const check = async (fn) => {
      let decision;
      try { decision = await fn(ctx, access); } catch (error) {
        if (error?.code === 'UNAUTHORIZED') throw error;
        throw codedError('UNAUTHORIZED', `conflict access denied: ${error?.message ?? 'authorization-error'}`, { reason: 'authorization-error' });
      }
      evaluate(decision);
    };
    if (typeof authorize === 'function') await check(authorize);
    if (isObject(access)) {
      for (const fn of [access.authorize, access.authorizeReceipt]) {
        if (typeof fn === 'function') await check(fn);
      }
    }
    if (requireAdmin && !hasManagementAccess(access)) {
      throw codedError('UNAUTHORIZED', 'persona conflict candidate requires explicit trusted management access', { reason: 'admin-proof-required' });
    }
  }

  function createCandidate(state, payload, operationId, actor) {
    const at = stamp();
    const candidateId = `cand-${(++counter).toString(36)}`;
    const candidate = {
      candidateId, scopeId: payload.scopeId, kind: payload.kind, target: payload.target, key: payload.key ?? null,
      base: payload.base, current: payload.current, proposed: payload.proposed,
      baseRevision: payload.baseRevision ?? null, currentRevision: payload.currentRevision ?? null,
      hunks: clone(payload.hunks ?? []), group: clone(payload.group ?? null),
      reason: payload.reason ?? null,
      operationId: operationId ?? null, actor: actor ?? null,
      status: 'pending', createdAt: at, updatedAt: at,
      hint: '', resolution: null, resolutionHistory: [], ops: new Map(),
    };
    candidate.hint = conflictHint({ kind: candidate.kind, target: candidate.target, candidateId, reason: candidate.reason });
    state.candidates.set(candidateId, candidate);
    return candidate;
  }

  function recordCandidate(args = {}) {
    if (!isObject(args) || typeof args.scopeId !== 'string' || !args.scopeId) {
      throw codedError('INVALID_INPUT', 'recordCandidate requires scopeId');
    }
    const state = scopeOf(args.scopeId);
    const payload = normalizeCandidateInput(args);
    if (payload.kind === 'persona') payload.target = 'persona';
    if (payload.kind === 'core') payload.target = 'core';
    if (payload.kind === 'topic' && typeof payload.target !== 'string') {
      throw codedError('INVALID_INPUT', 'recordCandidate topic requires target');
    }
    const operationId = typeof args.operationId === 'string' && args.operationId ? args.operationId : null;
    const fingerprint = payloadFingerprint(payload);
    if (operationId !== null) {
      const prior = state.opIndex.get(operationId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          throw codedError('OPERATION_CONFLICT', `operationId "${operationId}" was already used for a different conflict candidate`, { operationId, candidateId: prior.candidateId });
        }
        const existing = state.candidates.get(prior.candidateId);
        return { ...summaryOf(state, existing), replayed: true };
      }
    }
    const candidate = createCandidate(state, { ...payload, scopeId: args.scopeId }, operationId, args.actor ?? null);
    if (operationId !== null) state.opIndex.set(operationId, { type: 'candidate', candidateId: candidate.candidateId, fingerprint });
    return summaryOf(state, candidate);
  }

  function recordPersonaConflictAndFreeze(args = {}) {
    if (!isObject(args) || typeof args.scopeId !== 'string' || !args.scopeId) {
      throw codedError('INVALID_INPUT', 'recordPersonaConflictAndFreeze requires scopeId');
    }
    const state = scopeOf(args.scopeId);
    const payload = normalizeCandidateInput({ ...args, kind: 'persona', target: 'persona' });
    payload.kind = 'persona'; payload.target = 'persona'; payload.key = null;
    const operationId = typeof args.operationId === 'string' && args.operationId ? args.operationId : null;
    const fingerprint = payloadFingerprint(payload);
    if (operationId !== null) {
      const prior = state.opIndex.get(operationId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          throw codedError('OPERATION_CONFLICT', `operationId "${operationId}" was already used for a different persona conflict`, { operationId, candidateId: prior.candidateId });
        }
        const existing = state.candidates.get(prior.candidateId);
        return { ...summaryOf(state, existing), frozen: true, frozenAt: state.freeze?.frozenAt ?? null, frozenRevision: state.freeze?.frozenRevision ?? null, replayed: true };
      }
    }
    if (state.freeze) {
      throw codedError('PERSONA_FROZEN',
        `persona is already frozen by conflict candidate ${state.freeze.candidateId}; resolve it before recording another persona conflict`,
        { scopeId: args.scopeId, candidateId: state.freeze.candidateId, frozenAt: state.freeze.frozenAt });
    }
    const candidate = createCandidate(state, { ...payload, scopeId: args.scopeId }, operationId, args.actor ?? null);
    const frozenAt = stamp();
    state.freeze = {
      scopeId: args.scopeId, candidateId: candidate.candidateId, frozenAt,
      frozenRevision: payload.currentRevision ?? null, operationId: operationId, actor: args.actor ?? null,
    };
    if (operationId !== null) state.opIndex.set(operationId, { type: 'persona-conflict', candidateId: candidate.candidateId, fingerprint });
    state.audit.push({ type: 'persona-frozen', at: frozenAt, candidateId: candidate.candidateId, operationId, actor: args.actor ?? null, frozenRevision: payload.currentRevision ?? null });
    return { ...summaryOf(state, candidate), frozen: true, frozenAt, frozenRevision: payload.currentRevision ?? null };
  }

  function listCandidateSummaries(options = {}) {
    const opts = isObject(options) ? options : {};
    const scopeId = typeof opts.scopeId === 'string' ? opts.scopeId : (typeof opts === 'string' ? opts : null);
    const state = scopeId === null ? null : peekScope(scopeId);
    if (!state) return [];
    const rows = [];
    for (const candidate of state.candidates.values()) {
      if (opts.kind !== undefined && opts.kind !== null && candidate.kind !== opts.kind) continue;
      if (opts.target !== undefined && opts.target !== null && candidate.target !== opts.target) continue;
      if (opts.status !== undefined && opts.status !== null) {
        if (candidate.status !== opts.status) continue;
      } else if (opts.includeResolved !== true && candidate.status === 'resolved') continue;
      rows.push(summaryOf(state, candidate));
    }
    return rows;
  }

  async function readCandidateDetail(args = {}) {
    if (!isObject(args) || typeof args.scopeId !== 'string' || typeof args.candidateId !== 'string') {
      throw codedError('INVALID_INPUT', 'readCandidateDetail requires scopeId and candidateId');
    }
    const state = peekScope(args.scopeId);
    const candidate = state?.candidates.get(args.candidateId) ?? null;
    const access = isObject(args.access) ? args.access : {};
    await assertAuthorize({
      action: 'read-candidate-detail', scopeId: args.scopeId, candidateId: candidate?.candidateId ?? args.candidateId,
      kind: candidate?.kind ?? null, target: candidate?.target ?? null, status: candidate?.status ?? null,
      requireAdmin: candidate?.kind === 'persona', access,
    }, access, { requireAdmin: candidate?.kind === 'persona' });
    if (!candidate) {
      throw codedError('CANDIDATE_NOT_FOUND', `conflict candidate "${args.candidateId}" was not found in scope "${args.scopeId}"`, { scopeId: args.scopeId, candidateId: args.candidateId });
    }
    const { ops, resolutionHistory, ...rest } = candidate;
    return { ...clone(rest), frozen: frozenFlag(state, candidate), resolutionHistory: clone(resolutionHistory) };
  }

  async function resolveCandidate(args = {}) {
    if (!isObject(args) || typeof args.scopeId !== 'string' || typeof args.candidateId !== 'string') {
      throw codedError('INVALID_INPUT', 'resolveCandidate requires scopeId and candidateId');
    }
    const operationId = args.operationId;
    if (typeof operationId !== 'string' || operationId.length === 0 || !operationId.isWellFormed()) {
      throw codedError('INVALID_INPUT', 'resolveCandidate requires a non-empty operationId');
    }
    const resolution = args.resolution;
    if (!RESOLUTIONS.includes(resolution)) {
      throw codedError('INVALID_INPUT', `invalid resolution: ${String(resolution)}`, { resolution });
    }
    if (resolution === 'manual' && (typeof args.manualBody !== 'string' || !args.manualBody.isWellFormed())) {
      throw codedError('INVALID_INPUT', 'manual resolution requires a lossless manualBody string');
    }
    if (typeof args.latestCurrent !== 'string') {
      throw codedError('INVALID_INPUT', 'resolveCandidate requires latestCurrent string');
    }
    const state = peekScope(args.scopeId);
    const candidate = state?.candidates.get(args.candidateId) ?? null;
    const access = isObject(args.access) ? args.access : {};
    // 授权必须先于幂等重放、候选状态探测和 applyWrite：撤销授权后同 operationId 也不得回放。
    await assertAuthorize({
      action: 'resolve-candidate', scopeId: args.scopeId, candidateId: args.candidateId,
      kind: candidate?.kind ?? null, target: candidate?.target ?? null, status: candidate?.status ?? null,
      resolution, operationId, actor: args.actor ?? null, requireAdmin: candidate?.kind === 'persona', access,
    }, access, { requireAdmin: candidate?.kind === 'persona' });
    if (!candidate) {
      throw codedError('CANDIDATE_NOT_FOUND', `conflict candidate "${args.candidateId}" was not found in scope "${args.scopeId}"`, { scopeId: args.scopeId, candidateId: args.candidateId });
    }
    const historyActor = args.actor ?? null;
    const fingerprint = JSON.stringify([candidate.candidateId, resolution, resolution === 'manual' ? args.manualBody : null, historyActor]);
    const prior = state.resolutionOps.get(operationId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw codedError('OPERATION_CONFLICT', `operationId "${operationId}" was already used with a different resolution payload`, { operationId, candidateId: candidate.candidateId });
      }
      return { ...clone(prior.result), replayed: true };
    }
    if (candidate.status === 'resolved') {
      throw codedError('CANDIDATE_RESOLVED', `conflict candidate "${candidate.candidateId}" was already resolved`, { candidateId: candidate.candidateId, resolution: candidate.resolution ?? null });
    }
    const outcome = resolveConflict({
      kind: candidate.kind === 'persona' ? 'persona' : (candidate.kind === 'core' ? 'core' : 'topic'),
      base: candidate.base, current: candidate.current, proposed: candidate.proposed,
      latestCurrent: args.latestCurrent,
      resolution,
      ...(resolution === 'manual' ? { manualBody: args.manualBody } : {}),
      maxChars: args.maxChars ?? null,
    });
    const at = stamp();
    const actor = args.actor ?? null;
    if (outcome.status === 'stale' || outcome.status === 'budget-exceeded') {
      return { ...clone(outcome), operationId, scopeId: args.scopeId, candidateId: candidate.candidateId, replayed: false, audited: false };
    }
    if (outcome.status === 'deferred') {
      candidate.status = 'deferred';
      candidate.updatedAt = at;
      const result = {
        ...clone(outcome), operationId, scopeId: args.scopeId, candidateId: candidate.candidateId,
        resolved: false, unfreeze: false, freezeRecommended: candidate.kind === 'persona',
        frozen: candidate.kind === 'persona' && Boolean(state.freeze),
        replayed: false, audited: true,
      };
      candidate.resolutionHistory.push({ candidateId: candidate.candidateId, target: candidate.target, scopeId: args.scopeId, kind: candidate.kind, operationId, resolution: 'defer', status: 'deferred', actor, at, resolved: false, resultRevision: null });
      state.resolutionOps.set(operationId, { fingerprint, result });
      state.audit.push({ type: 'resolution-deferred', at, candidateId: candidate.candidateId, operationId, resolution: 'defer', actor });
      return clone(result);
    }
    if (outcome.status !== 'resolved') {
      throw codedError('INVALID_STATE', `unexpected resolution status: ${String(outcome.status)}`, { status: outcome.status });
    }
    if (typeof args.applyWrite !== 'function') {
      throw codedError('UNSUPPORTED', 'resolveCandidate requires applyWrite to commit a resolved body');
    }
    // 与 s1 文件库端口一致：applyWrite(mergedBodyString, metaObject)。
    const commit = await args.applyWrite(outcome.merged, {
      scopeId: args.scopeId, candidateId: candidate.candidateId, kind: candidate.kind, target: candidate.target,
      key: candidate.key ?? null, resolution, operationId, actor, latestRevision: args.latestRevision ?? null,
      manualBody: resolution === 'manual' ? args.manualBody : null,
      baseRevision: candidate.baseRevision ?? null, group: clone(candidate.group ?? null),
    });
    const mergedRevision = commit?.changes?.[0]?.afterRevision ?? commit?.afterRevision ?? commit?.revision ?? args.latestRevision ?? null;
    candidate.status = 'resolved';
    candidate.updatedAt = at;
    candidate.resolution = { resolution, operationId, actor, at, merged: outcome.merged, mergedRevision };
    const unfreezeOccurred = candidate.kind === 'persona' && state.freeze?.candidateId === candidate.candidateId;
    if (unfreezeOccurred) {
      state.audit.push({ type: 'persona-unfrozen', at, candidateId: candidate.candidateId, operationId, actor, resolution });
      state.freeze = null;
    }
    state.audit.push({ type: 'resolution-applied', at, candidateId: candidate.candidateId, operationId, resolution, actor, mergedRevision });
    // 历史只留裁决元数据，绝不回显 merged 正文（人设正文仅经授权的候选详情/裁决结果通道读取）。
    candidate.resolutionHistory.push({ candidateId: candidate.candidateId, target: candidate.target, scopeId: args.scopeId, kind: candidate.kind, operationId, resolution, status: 'resolved', actor, at, resolved: true, resultRevision: mergedRevision });
    const result = {
      ...clone(outcome), operationId, scopeId: args.scopeId, candidateId: candidate.candidateId,
      resolved: true, unfreeze: unfreezeOccurred, freezeRecommended: false, frozen: Boolean(state.freeze),
      mergedRevision, commit: clone(commit ?? null), replayed: false, audited: true,
    };
    state.resolutionOps.set(operationId, { fingerprint, result });
    return clone(result);
  }

  async function listResolutionHistory(options = {}) {
    const opts = isObject(options) ? options : {};
    const scopeId = typeof opts.scopeId === 'string' ? opts.scopeId : null;
    const state = scopeId === null ? null : peekScope(scopeId);
    const access = isObject(opts.access) ? opts.access : {};
    let hasPersona = false;
    if (state) {
      for (const candidate of state.candidates.values()) {
        if (opts.candidateId !== undefined && opts.candidateId !== null && candidate.candidateId !== opts.candidateId) continue;
        if (opts.target !== undefined && opts.target !== null && candidate.target !== opts.target) continue;
        if (candidate.kind === 'persona') hasPersona = true;
      }
    }
    await assertAuthorize({
      action: 'list-resolution-history', scopeId, candidateId: opts.candidateId ?? null,
      requireAdmin: hasPersona, access,
    }, access, { requireAdmin: hasPersona });
    if (!state) return [];
    const rows = [];
    for (const candidate of state.candidates.values()) {
      if (opts.candidateId !== undefined && opts.candidateId !== null && candidate.candidateId !== opts.candidateId) continue;
      if (opts.target !== undefined && opts.target !== null && candidate.target !== opts.target) continue;
      rows.push(...clone(candidate.resolutionHistory));
    }
    return rows;
  }

  return {
    kind: 'in-memory-conflict-store',
    recordCandidate,
    recordPersonaConflictAndFreeze,
    isPersonaFrozen,
    getPersonaFreezeState,
    assertPersonaWritable,
    listCandidateSummaries,
    readCandidateDetail,
    resolveCandidate,
    listResolutionHistory,
    auditTrail(scopeId, options = {}) {
      const state = typeof scopeId === 'string' ? peekScope(scopeId) : null;
      if (!state) return [];
      const rows = clone(state.audit);
      return options.candidateId ? rows.filter(row => row.candidateId === options.candidateId) : rows;
    },
  };
}

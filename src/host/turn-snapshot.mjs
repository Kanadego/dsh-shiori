// Shiori 0.7-02 · DSH 轮次快照冻结与同轮 Spark 去重
// 职责：
//   1. 严格依赖宿主证明的当前用户轮边界（turn/start / payload.turnId / payload.turn / 可信人类 user/message ID），
//      绝不使用工具 step 序号或 wall-clock 时间猜轮次。
//   2. 在同一用户轮次与相同授权 epoch/scope 下冻结 L0/L1 注入视图，避免同轮工具往返重复读取或重复投递 Spark。
//   3. 撤权/换绑立即使当轮冻结失效（撤权优先于冻结）。
//   4. 多会话状态按 storeId + sessionId 严格隔离；缺可信轮次证据时记录受限能力，不强行冻结。
//   5. 记录冻结视图的最终可见文本摘要与跳过/实际刷新计数（0.7-04）：同轮命中不重算，
//      跨轮只在最终可见文本实际变化时计入 actualRefreshes，文本未变只计 skippedNoopRefreshes。

import { digestVisibleProjection } from "./visible-refresh.mjs";

function makeSessionKey(storeId, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  const s = typeof storeId === 'string' && storeId.length > 0 ? storeId : '';
  return `${s}\u0000${sessionId}`;
}

// 0.7-05（T19）：显式 storageSourceId 优先于旧 storeId；无 storageSourceId 时行为与旧版完全一致。
function pickNamespace(storageSourceId, storeId) {
  if (typeof storageSourceId === 'string' && storageSourceId.length > 0) return storageSourceId;
  return storeId;
}

function getOrCreateSessionState(sessions, sessionKey) {
  let state = sessions.get(sessionKey);
  if (!state) {
    state = {
      activeTurnId: null,
      activeTurnSeq: null,
      turnActive: false,
      lastHumanMessageId: null,
      frozenView: null,
      deliveredSparkKeys: new Set(),
      invalidationCount: 0,
      lastEventAt: null,
      visibleDigest: null,
    };
    sessions.set(sessionKey, state);
  }
  return state;
}

function extractExplicitTurnId(obj) {
  if (obj === null || obj === undefined || typeof obj !== 'object') return null;
  for (const field of ['turnId', 'userTurnId']) {
    const val = obj[field];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  const msgId = obj.userMessageId;
  if (typeof msgId === 'string' && msgId.length > 0) return `msg:${msgId}`;
  return null;
}

function extractTurnSeq(obj) {
  if (obj === null || obj === undefined || typeof obj !== 'object') return null;
  if (obj.isStep === true) return null;
  const t = obj.turn;
  if (Number.isInteger(t) && t >= 0) return t;
  return null;
}

export function createTurnSnapshotStore() {
  const sessions = new Map();
  const diag = {
    hits: 0,
    misses: 0,
    invalidations: 0,
    clearCount: 0,
    sparkDedupSkips: 0,
    missingTurnEvidenceCount: 0,
    lastRestrictedReason: null,
    visibleDigest: null,
    skippedNoopRefreshes: 0,
    actualRefreshes: 0,
    visibleDigestErrors: 0,
    lastVisibleDigestError: null,
  };
  let lastVisibleSessionKey = null;

  /**
   * 记录一次成功计算的最终可见文本摘要：与上次已提交摘要相同只累计 skippedNoopRefreshes，
   * 不同（或首次）累计 actualRefreshes。摘要只覆盖最终可见 persona/core 文本。
   */
  function recordVisibleDigest(state, sessionKey, view) {
    let digest = null;
    try {
      digest = digestVisibleProjection(view);
    } catch (error) {
      // 摘要计算失败不写入任何基线；但绝不静默吞错，记录诊断计数与最近错误码。
      diag.visibleDigestErrors += 1;
      diag.lastVisibleDigestError = typeof error?.code === "string" && error.code.length > 0
        ? error.code
        : (error instanceof Error && error.name ? error.name : "unknown");
      return null;
    }
    if (state !== null && state.visibleDigest !== null && state.visibleDigest === digest) {
      diag.skippedNoopRefreshes += 1;
    } else {
      diag.actualRefreshes += 1;
    }
    if (state !== null) state.visibleDigest = digest;
    diag.visibleDigest = digest;
    lastVisibleSessionKey = sessionKey ?? null;
    return digest;
  }

  function startNewTurn(state, { turnId, turnSeq = null }) {
    const changed = state.activeTurnId !== turnId || !state.turnActive;
    state.activeTurnId = turnId;
    state.activeTurnSeq = turnSeq;
    state.turnActive = true;
    if (changed) {
      state.frozenView = null;
      state.deliveredSparkKeys.clear();
    }
  }

  /**
   * 消费 DSH 会话事件，追踪用户轮边界。
   * 支持：turn/start、turn/end、user/message、compaction/end。
   */
  function onSessionEvent(event, { storeId = null, storageSourceId = null } = {}) {
    if (event === null || event === undefined || typeof event !== 'object') return null;
    const sessionId = event.sessionId ?? event.session?.id ?? null;
    const eventStorageSource = (typeof event.storageSourceId === 'string' && event.storageSourceId.length > 0)
      ? event.storageSourceId
      : (typeof event.session?.storageSourceId === 'string' && event.session.storageSourceId.length > 0 ? event.session.storageSourceId : null);
    const explicitStorageSource = typeof storageSourceId === 'string' && storageSourceId.length > 0 ? storageSourceId : eventStorageSource;
    const resolvedStoreId = pickNamespace(explicitStorageSource, storeId ?? event.storeId ?? event.session?.storeId ?? null);
    const sessionKey = makeSessionKey(resolvedStoreId, sessionId);
    if (sessionKey === null) return null;

    const state = getOrCreateSessionState(sessions, sessionKey);
    const type = event.type;
    const payload = event.payload && typeof event.payload === 'object' ? event.payload : null;

    if (type === 'turn/start') {
      const explicit = extractExplicitTurnId(event) ?? extractExplicitTurnId(payload);
      const seq = extractTurnSeq(event) ?? extractTurnSeq(payload);
      const turnId = explicit ?? (seq !== null ? `turn:${seq}` : null);
      if (turnId !== null) {
        startNewTurn(state, { turnId, turnSeq: seq });
        return { sessionKey, type, turnId };
      }
      // 无可信 turn 标识时：清空旧轮冻结（避免跨轮串档）并标为无冻结证据
      state.activeTurnId = null;
      state.activeTurnSeq = null;
      state.turnActive = false;
      state.frozenView = null;
      state.deliveredSparkKeys.clear();
      return { sessionKey, type, turnId: null };
    }

    if (type === 'user/message') {
      const msgId = event.messageId ?? payload?.messageId ?? payload?.id ?? event.message?.id ?? null;
      if (typeof msgId === 'string' && msgId.length > 0 && msgId !== state.lastHumanMessageId) {
        state.lastHumanMessageId = msgId;
        // 若宿主未发 turn/start，则由可信原始用户消息 ID 开启用户轮
        if (!state.turnActive || state.activeTurnId === null) {
          startNewTurn(state, { turnId: `msg:${msgId}`, turnSeq: null });
        }
      }
      return { sessionKey, type, turnId: state.activeTurnId };
    }

    if (type === 'turn/end') {
      state.turnActive = false;
      state.activeTurnId = null;
      state.activeTurnSeq = null;
      state.frozenView = null;
      state.deliveredSparkKeys.clear();
      return { sessionKey, type, turnId: null };
    }

    return null;
  }

  /**
   * 仅从宿主可信证据求解当前用户轮 ID：
   *   1) context/payload 的显式 turnId / userTurnId / userMessageId
   *   2) context/payload 的整数字段 turn（严禁使用 step / toolStep）
   *   3) 会话事件流 turn/start 或 user/message 已建起的 activeTurnId
   * 绝不使用时钟、随机值或工具步序号猜轮次。
   */
  function resolveTurnEvidence({
    sessionId,
    storeId = null,
    storageSourceId = null,
    payload = null,
    context = null,
    recordMissing = true,
  } = {}) {
    const sessionKey = makeSessionKey(pickNamespace(storageSourceId, storeId), sessionId);
    const state = sessionKey ? sessions.get(sessionKey) ?? null : null;

    const explicitId = extractExplicitTurnId(context) ?? extractExplicitTurnId(payload);
    if (explicitId !== null) {
      if (state && state.activeTurnId !== explicitId) {
        startNewTurn(state, { turnId: explicitId, turnSeq: extractTurnSeq(context) ?? extractTurnSeq(payload) });
      }
      return Object.freeze({ turnId: explicitId, source: 'explicit', freezeEligible: true });
    }

    const turnSeq = extractTurnSeq(context) ?? extractTurnSeq(payload);
    if (turnSeq !== null) {
      const turnId = `turn:${turnSeq}`;
      if (state && (state.activeTurnId !== turnId || !state.turnActive)) {
        startNewTurn(state, { turnId, turnSeq });
      }
      return Object.freeze({ turnId, source: 'host-turn-seq', freezeEligible: true });
    }

    if (state && state.turnActive && typeof state.activeTurnId === 'string' && state.activeTurnId.length > 0) {
      return Object.freeze({ turnId: state.activeTurnId, source: 'session-event', freezeEligible: true });
    }

    if (recordMissing) {
      diag.missingTurnEvidenceCount += 1;
      diag.lastRestrictedReason = 'missing-trusted-turn-evidence';
    }
    return Object.freeze({ turnId: null, source: 'none', freezeEligible: false });
  }

  /**
   * 撤权、降级或绑定变更时立即清空该会话的当轮快照与 Spark 投递记忆。
   */
  function invalidateSession({ sessionId, storeId = null, storageSourceId = null } = {}) {
    const sessionKey = makeSessionKey(pickNamespace(storageSourceId, storeId), sessionId);
    if (sessionKey === null) return false;
    const state = sessions.get(sessionKey);
    if (!state) return false;
    state.frozenView = null;
    state.deliveredSparkKeys.clear();
    state.visibleDigest = null;
    if (lastVisibleSessionKey === sessionKey) {
      diag.visibleDigest = null;
      lastVisibleSessionKey = null;
    }
    state.invalidationCount += 1;
    diag.invalidations += 1;
    return true;
  }

  function clearAll() {
    sessions.clear();
    diag.visibleDigest = null;
    lastVisibleSessionKey = null;
    diag.invalidations += 1;
    diag.clearCount += 1;
  }

  /**
   * 同轮内按 (sessionKey, turnId, scopeId, authEpoch) 冻结注入视图（L0/L1）。
   * 若无有效 turn 证据（freezeEligible=false）、计算期间被 invalidateSession 或 authEpoch 改变，
   * 绝不回填并绝不复用冻结视图。
   */
  async function getOrFreezePromptView({
    sessionId,
    storeId = null,
    storageSourceId = null,
    turnEvidence,
    scopeId = null,
    authEpoch = null,
    compute,
  }) {
    const sessionKey = makeSessionKey(pickNamespace(storageSourceId, storeId), sessionId);
    if (sessionKey !== null && turnEvidence?.freezeEligible === true && typeof turnEvidence.turnId === 'string') {
      const state = getOrCreateSessionState(sessions, sessionKey);
      if (state.activeTurnId !== turnEvidence.turnId) {
        startNewTurn(state, { turnId: turnEvidence.turnId, turnSeq: null });
      }
      const cached = state.frozenView;
      if (cached !== null
        && cached.turnId === turnEvidence.turnId
        && cached.scopeId === scopeId
        && cached.authEpoch === authEpoch) {
        diag.hits += 1;
        return {
          hit: true,
          frozen: true,
          invalidated: false,
          turnId: turnEvidence.turnId,
          view: cached.view,
          visibleDigest: cached.visibleDigest ?? null,
        };
      }

      diag.misses += 1;
      const startInvalidationCount = state.invalidationCount;
      const startClearCount = diag.clearCount;
      const view = await compute();
      // 若计算期间发生了 invalidateSession / clearAll / 轮次切换，不得将陈旧结果回填进冻结缓存
      const invalidatedDuringCompute = state.invalidationCount !== startInvalidationCount
        || diag.clearCount !== startClearCount
        || state.activeTurnId !== turnEvidence.turnId
        || !state.turnActive;
      if (invalidatedDuringCompute) {
        return { hit: false, frozen: false, invalidated: true, turnId: turnEvidence.turnId, view };
      }
      const visibleDigest = recordVisibleDigest(state, sessionKey, view);
      state.frozenView = {
        turnId: turnEvidence.turnId,
        scopeId,
        authEpoch,
        view,
        visibleDigest,
      };
      return {
        hit: false,
        frozen: true,
        invalidated: false,
        turnId: turnEvidence.turnId,
        view,
        visibleDigest,
      };
    }

    diag.misses += 1;
    // freezeEligible=false（例如尚未拿到可信轮次证据）时不写 frozenView，但只要
    // sessionKey 有效仍落到会话态追踪最终可见摘要，避免相同文本持续误计 actualRefreshes。
    const existingState = sessionKey !== null ? getOrCreateSessionState(sessions, sessionKey) : null;
    const view = await compute();
    const visibleDigest = recordVisibleDigest(existingState, sessionKey, view);
    return { hit: false, frozen: false, invalidated: false, turnId: null, view, visibleDigest };
  }

  /**
   * 过滤本轮已投递过的 Spark（仅在具备可信 turn 证据时去重；不同会话/不同轮严格隔离）。
   */
  function filterUndeliveredSparks({
    sessionId,
    storeId = null,
    storageSourceId = null,
    turnEvidence,
    sparks,
    keyOf = (s) => `${s?.scopeId ?? ''}:${s?.key ?? s?.id ?? ''}:${s?.revision ?? ''}`,
  }) {
    const list = Array.isArray(sparks) ? sparks : [];
    if (list.length === 0) return [];
    const sessionKey = makeSessionKey(pickNamespace(storageSourceId, storeId), sessionId);
    if (sessionKey === null || turnEvidence?.freezeEligible !== true || !turnEvidence.turnId) {
      return list;
    }
    const state = sessions.get(sessionKey);
    if (!state || !state.turnActive || state.activeTurnId !== turnEvidence.turnId) {
      return list;
    }

    const out = [];
    for (const spark of list) {
      const k = keyOf(spark);
      if (state.deliveredSparkKeys.has(k)) {
        diag.sparkDedupSkips += 1;
        continue;
      }
      out.push(spark);
    }
    return out;
  }

  function markSparksDelivered({
    sessionId,
    storeId = null,
    storageSourceId = null,
    turnEvidence,
    sparks,
    keyOf = (s) => `${s?.scopeId ?? ''}:${s?.key ?? s?.id ?? ''}:${s?.revision ?? ''}`,
  }) {
    const list = Array.isArray(sparks) ? sparks : [];
    if (list.length === 0) return 0;
    const sessionKey = makeSessionKey(pickNamespace(storageSourceId, storeId), sessionId);
    if (sessionKey === null || turnEvidence?.freezeEligible !== true || !turnEvidence.turnId) {
      return 0;
    }
    const state = getOrCreateSessionState(sessions, sessionKey);
    if (state.activeTurnId !== turnEvidence.turnId) {
      startNewTurn(state, { turnId: turnEvidence.turnId, turnSeq: null });
    }
    let count = 0;
    for (const spark of list) {
      const k = keyOf(spark);
      if (!state.deliveredSparkKeys.has(k)) {
        state.deliveredSparkKeys.add(k);
        count += 1;
      }
    }
    return count;
  }

  function diagnostics() {
    return Object.freeze({
      hits: diag.hits,
      misses: diag.misses,
      invalidations: diag.invalidations,
      sparkDedupSkips: diag.sparkDedupSkips,
      missingTurnEvidenceCount: diag.missingTurnEvidenceCount,
      lastRestrictedReason: diag.lastRestrictedReason,
      visibleDigest: diag.visibleDigest,
      skippedNoopRefreshes: diag.skippedNoopRefreshes,
      actualRefreshes: diag.actualRefreshes,
      visibleDigestErrors: diag.visibleDigestErrors,
      lastVisibleDigestError: diag.lastVisibleDigestError,
      activeSessions: sessions.size,
      capabilities: Object.freeze({
        turnFreeze: diag.missingTurnEvidenceCount > 0
          ? Object.freeze({ available: false, reason: diag.lastRestrictedReason })
          : Object.freeze({ available: true, reason: null }),
      }),
    });
  }

  return Object.freeze({
    onSessionEvent,
    resolveTurnEvidence,
    invalidateSession,
    clearAll,
    getOrFreezePromptView,
    filterUndeliveredSparks,
    markSparksDelivered,
    diagnostics,
  });
}

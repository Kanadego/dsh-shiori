// Shiori 0.7-05（T19）· 多实例归属、存储来源脱敏与逻辑轮次协调
// 职责：
//   1. 运行实例身份：每次进程启动生成独立 instanceId；同进程 Web 双标签共享实例、
//      以 tabId 派生不同 channelId。Desktop/另一 Profile/重启默认各自生成实例。
//   2. 会话存储来源：把 会话存储路径 / Profile 目录 / 逻辑 storeId 归一为脱敏的
//      storageSourceId（Windows 下路径大小写、尾随分隔符与 Junction/符号链接别名
//      都落到同一来源）；不把裸路径写进返回值或诊断。
//   3. 逻辑会话键 / 逻辑轮次键：稳定 SHA-256 前缀摘要（带域分隔），绝不外泄路径或
//      原始凭据式输入。
//   4. 逻辑轮次协调器：复用 DSH 原生会话执行锁（coordinator 自身仍按逻辑会话键
//      串行化，不越权替代 DSH）；同一逻辑轮次跨进程/跨标签仅投递一次，并用
//      stateRoot 的 l2 账本原子领取名额；独立存储同名会话互不阻塞、互不消耗名额。
//
// 约束：本模块只依赖 node 内置与 src/storage/path-canon.mjs / state.mjs 的公开面；
// 不修改工作树其他文件，不引入 s1/s2 的未合并文件。

import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { comparableRoot, resolveWithLinks } from "../storage/path-canon.mjs";

function contextError(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const INSTANCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const DOMAIN = "shiori.instance-context.v1";
const DEFAULT_SCOPE_ID = "default";

// 进程级启动熵：模块只加载一次，同一进程内重复调用 createInstanceIdentity 共享默认身份；
// 新进程/重启后模块重新加载得到新随机值，天然不复用（即使 PID 与时间戳偶然相同）。
const PROCESS_BOOT_NONCE = randomBytes(16).toString("hex");
const PROCESS_STARTED_AT = Date.now();

function textOrNull(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// 安全标签：合法短标签统一小写；像路径或含分隔符的输入只保留不可逆摘要。
function safeLabel(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const raw = String(value).trim();
  if (raw.length === 0) return fallback;
  if (LABEL_RE.test(raw)) return raw.toLowerCase();
  return `custom-${sha256Hex(`${DOMAIN}\u0000label\u0000${raw}`).slice(0, 12)}`;
}

function sanitizeInstanceId(raw) {
  if (typeof raw !== "string" || raw.length === 0) {
    throw contextError("E_INSTANCE_ID_INVALID", "instanceId must be a non-empty string", {});
  }
  if (INSTANCE_ID_RE.test(raw)) return raw;
  return `inst-h-${sha256Hex(`${DOMAIN}\u0000instance\u0000${raw}`).slice(0, 16)}`;
}

function deriveChannel(instanceId, surface, tabToken) {
  if (tabToken === null) {
    return `ch-${sha256Hex(`${DOMAIN}\u0000channel\u0000${instanceId}\u0000${surface}\u0000surface`).slice(0, 20)}`;
  }
  return `ch-${sha256Hex(`${DOMAIN}\u0000channel\u0000${instanceId}\u0000${surface}\u0000tab\u0000${tabToken}`).slice(0, 20)}`;
}

/**
 * 创建运行实例身份。
 * - 缺省 instanceId：由 进程启动随机熵 + pid + startedAt + host/surface 派生，
 *   同一进程同 host/surface 多次调用得到相同 instanceId（Web 双标签共享），
 *   不同进程 / 重启 / 不同 pid/startedAt 得到不同 instanceId。
 * - 显式 instanceId：按安全规则归一（合法短标签原样，含路径等异常输入只留不可逆摘要）。
 * host/surface 仅接受安全短标签；不合规输入以摘要形式出现，避免把路径带进诊断。
 */
export function createInstanceIdentity(input = {}) {
  if (input === null || typeof input !== "object") {
    throw contextError("E_INSTANCE_INPUT_INVALID", "createInstanceIdentity expects an options object", {});
  }
  const host = safeLabel(input.host, "dsh");
  const surface = safeLabel(input.surface, "web");
  const pid = input.pid === undefined || input.pid === null ? process.pid : String(input.pid);
  const startedAt = input.startedAt === undefined || input.startedAt === null ? PROCESS_STARTED_AT : String(input.startedAt);
  const instanceId = input.instanceId === undefined || input.instanceId === null
    ? `inst-${sha256Hex(`${DOMAIN}\u0000instance\u0000${pid}\u0000${startedAt}\u0000${PROCESS_BOOT_NONCE}\u0000${host}\u0000${surface}`).slice(0, 24)}`
    : sanitizeInstanceId(input.instanceId);
  const surfaceChannel = deriveChannel(instanceId, surface, null);

  const identity = {
    instanceId,
    host,
    surface,
    channelId: surfaceChannel,
    /**
     * 同进程 Web 双标签各传不同 tabId，得到不同且确定的 channelId；
     * 接受 'tab-A'、数字或 { tabId } 对象。
     * Desktop/其他非 Web 表面不传 tabId 时得到该实例的稳定通道。
     * Web 未提供 tabId 时无法假定共享，生成一次性随机通道（绝不错误合并两个标签）。
     */
    deriveClientChannel(tabArg) {
      let tabId = tabArg;
      if (tabArg !== null && typeof tabArg === "object") tabId = tabArg.tabId;
      let token = null;
      if (typeof tabId === "string" && tabId.length > 0) token = tabId;
      else if (typeof tabId === "number" && Number.isFinite(tabId)) token = String(tabId);
      if (token !== null) return deriveChannel(instanceId, surface, token);
      if (surface !== "web") return surfaceChannel;
      return `ch-ephemeral-${randomBytes(8).toString("hex")}`;
    },
    /** 标签页/表面视图：只含脱敏身份与派生通道，不透出原始 tabId。 */
    surfaceView(tabArg) {
      return Object.freeze({ instanceId, host, surface, channelId: this.deriveClientChannel(tabArg) });
    },
    /** 结构化脱敏自述（同进程双标签共享同一份；传 tabId 时带该标签通道）。 */
    describe(tabArg) {
      return Object.freeze({ instanceId, host, surface, channelId: tabArg === undefined ? surfaceChannel : this.deriveClientChannel(tabArg) });
    },
  };
  return Object.freeze(identity);
}

/**
 * 逻辑会话键：storageSourceId + sessionId 的稳定摘要。不同存储来源下的同名会话得到不同键。
 */
export function logicalSessionKey(storageSourceId, sessionId) {
  if (typeof storageSourceId !== "string" || storageSourceId.length === 0) {
    throw contextError("E_STORAGE_SOURCE_INVALID", "logicalSessionKey requires a non-empty storageSourceId", {});
  }
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw contextError("E_SESSION_ID_INVALID", "logicalSessionKey requires a non-empty sessionId", {});
  }
  return `ls-${sha256Hex(`${DOMAIN}\u0000session\u0000${storageSourceId}\u0000${sessionId}`).slice(0, 24)}`;
}

function normalizeTurnIdentity(turnKey) {
  if (turnKey === null || typeof turnKey !== "object") {
    throw contextError("E_TURN_IDENTITY_INVALID", "logicalTurnKey requires an object { sessionId, turnId, scopeId?, contextEpoch? }", {});
  }
  const sessionId = turnKey.sessionId;
  const turnId = turnKey.turnId;
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw contextError("E_TURN_IDENTITY_INVALID", "turn identity requires a non-empty sessionId", {});
  }
  if (typeof turnId !== "string" || turnId.length === 0) {
    throw contextError("E_TURN_IDENTITY_INVALID", "turn identity requires a non-empty turnId", {});
  }
  let scopeId = turnKey.scopeId;
  if (scopeId === undefined || scopeId === null) scopeId = DEFAULT_SCOPE_ID;
  else if (typeof scopeId !== "string" || scopeId.length === 0) {
    throw contextError("E_TURN_IDENTITY_INVALID", "scopeId must be a non-empty string when provided", {});
  }
  let contextEpoch = turnKey.contextEpoch;
  if (contextEpoch === undefined || contextEpoch === null) contextEpoch = 0;
  else if (!Number.isSafeInteger(contextEpoch) || contextEpoch < 0) {
    throw contextError("E_TURN_IDENTITY_INVALID", "contextEpoch must be a non-negative safe integer", {});
  }
  return { sessionId, turnId, scopeId, contextEpoch };
}

/**
 * 逻辑轮次键：storageSourceId + sessionId + scopeId + contextEpoch + turnId 的稳定摘要。
 * 同一逻辑轮次在任何实例/标签/进程中一致；换存储、换 scope、换 epoch、换 turn 即不同键。
 */
export function logicalTurnKey(storageSourceId, turnKey) {
  if (typeof storageSourceId !== "string" || storageSourceId.length === 0) {
    throw contextError("E_STORAGE_SOURCE_INVALID", "logicalTurnKey requires a non-empty storageSourceId", {});
  }
  const { sessionId, turnId, scopeId, contextEpoch } = normalizeTurnIdentity(turnKey);
  const canonical = JSON.stringify([storageSourceId, sessionId, scopeId, contextEpoch, turnId]);
  return `lt-${sha256Hex(`${DOMAIN}\u0000turn\u0000${canonical}`).slice(0, 24)}`;
}

/**
 * 解析会话存储来源为脱敏 storageSourceId。
 * 优先级：sessionStorePath > profileDir（约定 <profileDir>/sessions）> 逻辑 storeId。
 * 路径经 resolveWithLinks + comparableRoot 归一：Junction/符号链接别名、Win 大小写、
 * 相对路径、尾随分隔符都落到同一来源。无任何来源证据时 fail-closed（抛错）。
 */
export function resolveSessionStorageSource(input = {}) {
  if (input === null || typeof input !== "object") {
    throw contextError("E_STORAGE_SOURCE_UNRESOLVED", "resolveSessionStorageSource expects an options object", {});
  }
  const host = safeLabel(input.host, "dsh");
  const surface = safeLabel(input.surface, "web");
  const sessionStorePath = textOrNull(input.sessionStorePath);
  const profileDir = textOrNull(input.profileDir);
  const storeId = textOrNull(input.storeId);
  let evidence;
  let domain;
  let canonical;
  if (sessionStorePath !== null || profileDir !== null) {
    evidence = sessionStorePath !== null ? "sessionStorePath" : "profileDir";
    const raw = sessionStorePath !== null ? sessionStorePath : path.join(profileDir, "sessions");
    if (raw.includes("\u0000")) {
      throw contextError("E_STORAGE_SOURCE_INVALID", "session storage path is invalid", { evidence });
    }
    let resolved;
    try {
      const absolute = path.resolve(raw);
      resolved = resolveWithLinks(absolute, (message) => contextError("E_STORAGE_SOURCE_INVALID", message, { evidence }));
    } catch (error) {
      if (error?.code === "E_STORAGE_SOURCE_INVALID") throw error;
      throw contextError("E_STORAGE_SOURCE_INVALID", `cannot resolve session storage source: ${error?.message ?? String(error)}`, { evidence });
    }
    canonical = comparableRoot(resolved);
    domain = "path";
  } else if (storeId !== null) {
    evidence = "storeId";
    canonical = storeId;
    domain = "store";
  } else {
    throw contextError("E_STORAGE_SOURCE_UNRESOLVED", "Session storage source is unresolved: provide sessionStorePath, profileDir, or storeId", { host, surface });
  }
  const storageSourceId = `ss-${sha256Hex(`${DOMAIN}\u0000storage-source\u0000${domain}\u0000${canonical}`).slice(0, 24)}`;
  const kind = domain === "path" ? "path" : "store";

  const source = {
    kind,
    evidence,
    host,
    surface,
    storageSourceId,
    /** 该来源下的逻辑会话键。 */
    logicalSessionKey(sessionId) {
      return logicalSessionKey(storageSourceId, sessionId);
    },
    /** 该来源下的逻辑轮次键。 */
    logicalTurnKey(turnKey) {
      return logicalTurnKey(storageSourceId, turnKey);
    },
    /** 结构化脱敏诊断：只含来源摘要与哈希键，绝不含路径/原始 storeId。 */
    diagnostics({ sessionId = null, turnKey = null } = {}) {
      const out = { kind, evidence, host, surface, storageSourceId };
      if (typeof sessionId === "string" && sessionId.length > 0) {
        out.logicalSessionKey = logicalSessionKey(storageSourceId, sessionId);
      }
      if (turnKey !== null && turnKey !== undefined) {
        const normalized = normalizeTurnIdentity(turnKey);
        out.logicalTurnKey = logicalTurnKey(storageSourceId, normalized);
      }
      return Object.freeze(out);
    },
  };
  return Object.freeze(source);
}

function toTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  return typeof value === "number" && Number.isFinite(value) ? value : Date.now();
}

/**
 * 逻辑轮次协调器。
 * - runExclusive(input, fn)：按逻辑会话键串行；不同逻辑会话（含独立存储的同名会话）互不等待。
 * - deliverTurn(input, deliverFn)：同一逻辑轮次最多实际执行一次 deliverFn；首次由 stateRoot
 *   的 l2 账本原子 claim（跨进程/跨入口唯一），内存 ledger 作为同进程快路径。
 *   deliverFn 抛错时不重试（claim 已消耗，at-most-once），错误原样上抛。
 * - inspectTurn / describeContext：脱敏诊断。
 * input: { tabId?, channelId?, sessionId, scopeId?, contextEpoch?, turnId?, profileDir?, sessionStorePath?, storeId? }
 */
export function createLogicalTurnCoordinator({ instance, stateStore, deliveryLedger = null, now = () => Date.now() } = {}) {
  if (instance === null || typeof instance !== "object" || typeof instance.instanceId !== "string"
    || typeof instance.deriveClientChannel !== "function" || typeof instance.host !== "string" || typeof instance.surface !== "string") {
    throw contextError("E_INSTANCE_INVALID", "createLogicalTurnCoordinator requires an instance from createInstanceIdentity", {});
  }
  if (stateStore === null || typeof stateStore !== "object" || stateStore.l2Store === null || typeof stateStore.l2Store !== "object") {
    throw contextError("E_STATE_STORE_INVALID", "createLogicalTurnCoordinator requires stateStore.l2Store", {});
  }
  const l2 = stateStore.l2Store;
  if (typeof l2.claimLogicalTurn !== "function" || typeof l2.getLogicalTurn !== "function") {
    throw contextError("E_STATE_STORE_INVALID", "stateStore.l2Store must expose claimLogicalTurn/getLogicalTurn", {});
  }
  const ledger = deliveryLedger === null ? new Map() : deliveryLedger;
  if (typeof ledger.has !== "function" || typeof ledger.set !== "function") {
    throw contextError("E_DELIVERY_LEDGER_INVALID", "deliveryLedger must expose has/set (Map-like)", {});
  }
  if (typeof now !== "function") {
    throw contextError("E_NOW_INVALID", "now must be a function returning epoch ms or Date", {});
  }
  const tails = new Map();

  function withSessionLock(lockKey, task) {
    const prev = tails.get(lockKey) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = prev.then(() => gate);
    tails.set(lockKey, tail);
    return prev.then(async () => {
      try {
        return await task();
      } finally {
        release();
        tail.then(() => {
          if (tails.get(lockKey) === tail) tails.delete(lockKey);
        });
      }
    });
  }

  function resolveContext(input = {}) {
    if (input === null || typeof input !== "object") {
      throw contextError("E_CONTEXT_INPUT_INVALID", "context input must be an object", {});
    }
    const source = resolveSessionStorageSource({
      host: instance.host,
      surface: instance.surface,
      profileDir: input.profileDir,
      sessionStorePath: input.sessionStorePath,
      storeId: input.storeId,
    });
    const explicitChannel = textOrNull(input.channelId);
    const channelId = explicitChannel !== null ? explicitChannel : instance.deriveClientChannel(input.tabId);
    const sessionId = textOrNull(input.sessionId);
    const rawTurnId = input.turnId;
    if (rawTurnId !== undefined && rawTurnId !== null && typeof rawTurnId !== "string") {
      throw contextError("E_TURN_IDENTITY_INVALID", "turnId must be a string when provided", {});
    }
    const turnId = rawTurnId === undefined || rawTurnId === null || rawTurnId.length === 0 ? null : rawTurnId;
    if (sessionId !== null && (input.turnId !== undefined && input.turnId !== null && turnId === null)) {
      throw contextError("E_TURN_IDENTITY_INVALID", "turnId must be a non-empty string when provided", {});
    }
    let normalizedTurn = null;
    if (turnId !== null && sessionId !== null) {
      normalizedTurn = normalizeTurnIdentity({ sessionId, turnId, scopeId: input.scopeId, contextEpoch: input.contextEpoch });
    } else if (turnId === null) {
      // 仍校验显式传入的 scopeId/contextEpoch 形状（无轮次时存默认值）
      const scopeCheck = normalizeTurnIdentity({ sessionId: sessionId ?? "_", turnId: "_", scopeId: input.scopeId, contextEpoch: input.contextEpoch });
      normalizedTurn = { scopeId: scopeCheck.scopeId, contextEpoch: scopeCheck.contextEpoch };
    } else {
      normalizedTurn = normalizeTurnIdentity({ sessionId: "_placeholder", turnId, scopeId: input.scopeId, contextEpoch: input.contextEpoch });
    }
    const ctx = {
      instanceId: instance.instanceId,
      host: instance.host,
      surface: instance.surface,
      channelId,
      storageSourceId: source.storageSourceId,
      storageSourceKind: source.kind,
      storageSourceEvidence: source.evidence,
      sessionId,
      scopeId: normalizedTurn.scopeId,
      contextEpoch: normalizedTurn.contextEpoch,
      turnId,
      logicalSessionKey: sessionId === null ? null : source.logicalSessionKey(sessionId),
      logicalTurnKey: turnId !== null && sessionId !== null
        ? source.logicalTurnKey({ sessionId, turnId, scopeId: normalizedTurn.scopeId, contextEpoch: normalizedTurn.contextEpoch })
        : null,
    };
    ctx.diagnostics = () => publicDiagnostics(ctx);
    return Object.freeze(ctx);
  }

  function publicDiagnostics(ctx) {
    return Object.freeze({
      instanceId: ctx.instanceId,
      channelId: ctx.channelId,
      host: ctx.host,
      surface: ctx.surface,
      storageSourceId: ctx.storageSourceId,
      storageSourceKind: ctx.storageSourceKind,
      logicalSessionKey: ctx.logicalSessionKey,
      logicalTurnKey: ctx.logicalTurnKey,
    });
  }

  function describeContext(input = {}) {
    return publicDiagnostics(resolveContext(input));
  }

  async function runExclusive(input, fn) {
    if (typeof fn !== "function") throw new TypeError("runExclusive requires a function");
    const ctx = resolveContext(input);
    if (ctx.logicalSessionKey === null) {
      throw contextError("E_SESSION_ID_REQUIRED", "runExclusive requires a non-empty sessionId", {});
    }
    return withSessionLock(ctx.logicalSessionKey, () => fn(ctx));
  }

  async function deliverTurn(input, deliverFn) {
    if (typeof deliverFn !== "function") throw new TypeError("deliverTurn requires a deliver function");
    const ctx = resolveContext(input);
    if (ctx.sessionId === null || ctx.logicalSessionKey === null) {
      throw contextError("E_SESSION_ID_REQUIRED", "deliverTurn requires a non-empty sessionId", {});
    }
    if (ctx.turnId === null || ctx.logicalTurnKey === null) {
      throw contextError("E_TURN_ID_REQUIRED", "deliverTurn requires a non-empty turnId", {});
    }
    return withSessionLock(ctx.logicalSessionKey, async () => {
      const base = publicDiagnostics(ctx);
      const turnKey = ctx.logicalTurnKey;
      if (ledger.has(turnKey)) {
        return { ...base, deduplicated: true, delivered: false, slotsConsumed: 0, dedupSource: "memory" };
      }
      const claim = await l2.claimLogicalTurn({
        scopeId: ctx.scopeId,
        storageSourceId: ctx.storageSourceId,
        sessionId: ctx.sessionId,
        contextEpoch: ctx.contextEpoch,
        turnId: ctx.turnId,
        logicalTurnKey: turnKey,
        instanceId: ctx.instanceId,
        channelId: ctx.channelId,
      });
      if (!claim || claim.claimed !== true) {
        return { ...base, deduplicated: true, delivered: false, slotsConsumed: 0, dedupSource: "state" };
      }
      ledger.set(turnKey, { state: "claimed", at: toTimestamp(now()) });
      let value;
      try {
        value = await deliverFn(ctx);
      } catch (error) {
        ledger.set(turnKey, { state: "failed", at: toTimestamp(now()) });
        throw error;
      }
      ledger.set(turnKey, { state: "delivered", at: toTimestamp(now()) });
      return {
        ...base,
        deduplicated: false,
        delivered: true,
        slotsConsumed: claim.slotsConsumed ?? 1,
        result: value,
      };
    });
  }

  async function inspectTurn(input = {}) {
    const ctx = resolveContext(input);
    if (ctx.sessionId === null || ctx.turnId === null) {
      throw contextError("E_TURN_ID_REQUIRED", "inspectTurn requires sessionId and turnId", {});
    }
    const record = await l2.getLogicalTurn({
      scopeId: ctx.scopeId,
      storageSourceId: ctx.storageSourceId,
      sessionId: ctx.sessionId,
      contextEpoch: ctx.contextEpoch,
      turnId: ctx.turnId,
    });
    return {
      ...publicDiagnostics(ctx),
      claimed: record !== null && record !== undefined,
      record: record === null || record === undefined ? null : {
        logicalTurnKey: record.logicalTurnKey ?? null,
        storageSourceId: record.storageSourceId ?? null,
        instanceId: record.instanceId ?? null,
        channelId: record.channelId ?? null,
        claimedAt: record.claimedAt ?? null,
      },
    };
  }

  return Object.freeze({
    instance: Object.freeze({ instanceId: instance.instanceId, host: instance.host, surface: instance.surface }),
    resolveContext,
    describeContext,
    runExclusive,
    deliverTurn,
    inspectTurn,
  });
}

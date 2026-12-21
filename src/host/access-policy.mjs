// Shiori 0.7-02 · 公共访问策略与权限判定矩阵（无副作用纯逻辑 + 受信管理权核验）。
//
// 职责与边界：
// - 规范化可信宿主注入的 ctx（只提取契约规定的 9 个字段，忽略任意伪造字段）；
// - 拒绝在 request 中夹带身份/授权字段；
// - 判定共享授权是否覆盖当前宿主、当前工作区与当前代次（epoch）；
// - 落实角色矩阵：
//   · subagent：禁止注入、禁止私有读、禁止任何写入/裁决/管理；仅可 read/search 明确标为 public 的 Topic；
//     绝不凭 rootSessionId 继承主代理权限；
//   · unknown：禁止私有读/写/注入/裁决/管理；仅可 read/search 明确标为 public 的 Topic；
//   · main：按会话绑定与实时授权代次判定；撤权立即阻断后续私人操作与追加注入，不自动换卡；
//     重授推进代次，旧代次队列操作永不复活；
//   · manage：任何会话上下文一律拒绝，仅受信管理端可通过非自证校验执行。

import { invalidInput, StorageError } from "../storage/errors.mjs";
import { isPathWithinBoundary, normalizeWorkspacePath, VALID_HOSTS } from "../storage/binding-store.mjs";

export const ROLES = Object.freeze(["main", "subagent", "unknown"]);
export const EVENTS = Object.freeze(["session-start", "turn", "tool", "resume", "compact"]);
export const ACTIONS = Object.freeze(["read", "search", "inject", "write", "resolve", "manage"]);
export const RESOURCE_KINDS = Object.freeze(["persona", "core", "topic", "spark", "candidate", "group"]);

const DANGEROUS_REQUEST_KEYS = new Set([
  "scope", "scopeId", "persona", "personaId", "ownerId",
  "authorize", "isAdmin", "admin", "trustedContext", "root",
  "role", "host", "libraryId", "storeId", "sessionId", "rootSessionId",
]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function asNonEmptyStringOrNull(value) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function unauthorized(message, details) {
  return new StorageError("UNAUTHORIZED", message, details);
}

/**
 * 归一化可信宿主构造的 ctx，只认契约 9 字段，缺失值统一落为 null。
 * 模型或外层附带的未声明字段（如 isAdmin/scopeId/personaId）全部丢弃。
 */
export function normalizeBindingContext(ctx) {
  if (!isPlainObject(ctx)) {
    return Object.freeze({
      libraryId: null,
      host: null,
      storeId: null,
      sessionId: null,
      rootSessionId: null,
      role: "unknown",
      workspace: Object.freeze({ kind: "unknown" }),
      event: null,
      turnId: null,
    });
  }

  const libraryId = asNonEmptyStringOrNull(ctx.libraryId);
  const host = typeof ctx.host === "string" && VALID_HOSTS.includes(ctx.host) ? ctx.host : null;
  const storeId = asNonEmptyStringOrNull(ctx.storeId);
  const sessionId = asNonEmptyStringOrNull(ctx.sessionId);
  const rootSessionId = asNonEmptyStringOrNull(ctx.rootSessionId);
  const role = typeof ctx.role === "string" && ROLES.includes(ctx.role) ? ctx.role : "unknown";
  const event = typeof ctx.event === "string" && EVENTS.includes(ctx.event) ? ctx.event : null;
  const turnId = asNonEmptyStringOrNull(ctx.turnId);

  let workspace = Object.freeze({ kind: "unknown" });
  if (isPlainObject(ctx.workspace) && typeof ctx.workspace.kind === "string") {
    if (ctx.workspace.kind === "none") {
      workspace = Object.freeze({ kind: "none" });
    } else if (ctx.workspace.kind === "single") {
      workspace = Object.freeze({
        kind: "single",
        path: typeof ctx.workspace.path === "string" ? ctx.workspace.path : null,
      });
    } else if (ctx.workspace.kind === "multi") {
      workspace = Object.freeze({
        kind: "multi",
        paths: Array.isArray(ctx.workspace.paths) ? Object.freeze([...ctx.workspace.paths]) : [],
      });
    }
  }

  return Object.freeze({
    libraryId,
    host,
    storeId,
    sessionId,
    rootSessionId,
    role,
    workspace,
    event,
    turnId,
  });
}

/**
 * 校验并归一化 authorize 的 request：{action, resource:{kind,key,visibility}, expectedEpoch}。
 * 若夹带危险身份字段或非法形状，返回 {ok:false, reason}（不放行任何私有权限）。
 */
export function normalizeAccessRequest(request) {
  if (!isPlainObject(request)) {
    return { ok: false, reason: "invalid-request", request: null };
  }
  for (const key of Object.keys(request)) {
    if (DANGEROUS_REQUEST_KEYS.has(key)) {
      return { ok: false, reason: "dangerous-identity-field", request: null };
    }
  }
  const { action, resource, expectedEpoch = null } = request;
  if (typeof action !== "string" || !ACTIONS.includes(action)) {
    return { ok: false, reason: "invalid-action", request: null };
  }
  if (!isPlainObject(resource)) {
    return { ok: false, reason: "invalid-resource", request: null };
  }
  for (const key of Object.keys(resource)) {
    if (DANGEROUS_REQUEST_KEYS.has(key)) {
      return { ok: false, reason: "dangerous-identity-field", request: null };
    }
  }
  if (typeof resource.kind !== "string" || !RESOURCE_KINDS.includes(resource.kind)) {
    return { ok: false, reason: "invalid-resource-kind", request: null };
  }
  if (resource.key !== undefined && resource.key !== null && typeof resource.key !== "string") {
    return { ok: false, reason: "invalid-resource-key", request: null };
  }
  if (expectedEpoch !== null && expectedEpoch !== undefined) {
    if (!Number.isInteger(expectedEpoch) || expectedEpoch < 0) {
      return { ok: false, reason: "invalid-expected-epoch", request: null };
    }
  }
  const visibility = resource.visibility === "public" ? "public" : "private";
  return {
    ok: true,
    reason: "ok",
    request: Object.freeze({
      action,
      resource: Object.freeze({
        kind: resource.kind,
        key: resource.key ?? null,
        visibility,
      }),
      expectedEpoch: expectedEpoch ?? null,
    }),
  };
}

/**
 * 只有可信库明确标为 public 的 Topic 才可公开；其余资源与缺省一律非公开。
 */
export function isPublicTopicResource(resource) {
  return resource?.kind === "topic" && resource?.visibility === "public";
}

/**
 * 核验共享授权条目在当前宿主与工作区上是否有效。
 */
export function evaluateGrantForContext(grant, { host, canonicalPaths = [], workspaceKind = "unknown" } = {}) {
  if (!grant || grant.granted !== true) {
    return { allowed: false, reason: grant ? "persona-revoked" : "persona-not-granted" };
  }
  if (!Number.isInteger(grant.epoch) || grant.epoch < 0) {
    return { allowed: false, reason: "invalid-grant-epoch" };
  }
  if (typeof host !== "string" || !Array.isArray(grant.hosts) || !grant.hosts.includes(host)) {
    return { allowed: false, reason: "host-not-granted" };
  }
  if (workspaceKind === "unknown") {
    return { allowed: false, reason: "workspace-unknown" };
  }
  if (workspaceKind === "none") {
    if (Array.isArray(grant.workspaces)) {
      return { allowed: false, reason: "workspace-not-granted" };
    }
    return { allowed: true, reason: "granted" };
  }
  if (!Array.isArray(canonicalPaths) || canonicalPaths.length === 0) {
    return { allowed: false, reason: "workspace-invalid-path" };
  }
  for (const targetPath of canonicalPaths) {
    if (Array.isArray(grant.revokedWorkspaces)) {
      for (const revokedBase of grant.revokedWorkspaces) {
        if (isPathWithinBoundary(revokedBase, targetPath)) {
          return { allowed: false, reason: "workspace-revoked" };
        }
      }
    }
    if (Array.isArray(grant.workspaces)) {
      const covered = grant.workspaces.some((allowedBase) => isPathWithinBoundary(allowedBase, targetPath));
      if (!covered) {
        return { allowed: false, reason: "workspace-not-granted" };
      }
    }
  }
  return { allowed: true, reason: "granted" };
}

function deny(reason) {
  return Object.freeze({ allowed: false, reason, binding: null });
}

function allowPublic(reason = "public-topic") {
  return Object.freeze({ allowed: true, reason, binding: null });
}

function allowPrivate(scopeId, personaId, epoch, reason = "authorized") {
  return Object.freeze({
    allowed: true,
    reason,
    binding: Object.freeze({ scopeId, personaId, epoch }),
  });
}

export function checkSessionWorkspaceCompatibility(binding, ctx, canonicalPaths) {
  if (!binding) return { ok: false, reason: "session-not-bound" };
  if (ctx.workspace.kind === "none") {
    return binding.workspaceKind === "none"
      ? { ok: true }
      : { ok: false, reason: "workspace-mismatch" };
  }
  if (ctx.workspace.kind === "single" || ctx.workspace.kind === "multi") {
    if (binding.workspaceKind !== "single" && binding.workspaceKind !== "multi") {
      return { ok: false, reason: "workspace-mismatch" };
    }
    const boundBasePaths = Array.isArray(binding.workspaceCanonicalPaths) ? binding.workspaceCanonicalPaths : [];
    if (boundBasePaths.length === 0 || canonicalPaths.length === 0) {
      return { ok: false, reason: "workspace-mismatch" };
    }
    const allWithinBound = canonicalPaths.every((target) =>
      boundBasePaths.some((base) => isPathWithinBoundary(base, target))
      || (Array.isArray(binding.matchedCanonicalPaths)
        && binding.matchedCanonicalPaths.some((base) => isPathWithinBoundary(base, target))),
    );
    return allWithinBound ? { ok: true } : { ok: false, reason: "workspace-mismatch" };
  }
  return { ok: false, reason: "workspace-unknown" };
}

/**
 * 纯策略判定矩阵：组合 ctx、request、已持久化绑定、实时共享授权与工作区解析结果。
 */
export function evaluateAccessPolicy({
  ctx,
  request,
  expectedLibraryId,
  binding = null,
  grant = null,
  workspaceResolution = null,
} = {}) {
  const normCtx = normalizeBindingContext(ctx);
  const reqCheck = normalizeAccessRequest(request);
  if (!reqCheck.ok) return deny(reqCheck.reason);
  const req = reqCheck.request;

  // manage 永不通过普通会话 authorize 放行，防止参数自证。
  if (req.action === "manage") {
    return deny("manage-requires-trusted-admin");
  }

  if (normCtx.libraryId === null) return deny("missing-library-id");
  if (expectedLibraryId && normCtx.libraryId !== expectedLibraryId) return deny("library-mismatch");
  if (normCtx.host === null) return deny("missing-or-invalid-host");

  const publicTopic = isPublicTopicResource(req.resource);
  const publicReadOrSearch = publicTopic && (req.action === "read" || req.action === "search");

  // 子代理与未知角色：严禁注入/写入/裁决/私有读；仅允许 read/search 明确 public 的 Topic。
  if (normCtx.role === "subagent" || normCtx.role === "unknown") {
    if (req.expectedEpoch !== null) {
      return deny("epoch-not-permitted-for-role");
    }
    if (publicReadOrSearch) {
      return allowPublic(normCtx.role === "subagent" ? "public-topic-subagent" : "public-topic");
    }
    return deny(normCtx.role === "subagent" ? "subagent-private-denied" : "unknown-role-denied");
  }

  // 主代理后续私有判定：必须具备完整会话与存储身份。
  const tryPublicFallback = (privateReason) => {
    if (publicReadOrSearch && req.expectedEpoch === null) {
      return allowPublic("public-topic");
    }
    return deny(privateReason);
  };

  if (normCtx.storeId === null) return tryPublicFallback("missing-store-id");
  if (normCtx.sessionId === null) return tryPublicFallback("missing-session-id");

  if (normCtx.workspace.kind === "unknown") return tryPublicFallback("workspace-unknown");
  if (workspaceResolution && (workspaceResolution.status === "conflict" || workspaceResolution.status === "invalid")) {
    return tryPublicFallback(workspaceResolution.reason || "workspace-conflict");
  }

  const canonicalPaths = [];
  if (normCtx.workspace.kind === "single") {
    try {
      canonicalPaths.push(normalizeWorkspacePath(normCtx.workspace.path, "workspace.path"));
    } catch {
      return tryPublicFallback("workspace-invalid-path");
    }
  } else if (normCtx.workspace.kind === "multi") {
    if (!Array.isArray(normCtx.workspace.paths) || normCtx.workspace.paths.length === 0) {
      return tryPublicFallback("workspace-multi-empty");
    }
    try {
      for (let i = 0; i < normCtx.workspace.paths.length; i += 1) {
        canonicalPaths.push(normalizeWorkspacePath(normCtx.workspace.paths[i], `workspace.paths[${i}]`));
      }
    } catch {
      return tryPublicFallback("workspace-invalid-path");
    }
  }

  if (!binding) return tryPublicFallback("session-not-bound");
  if (binding.personaId === null) return tryPublicFallback(binding.reason || "blank-binding");

  const wsCompat = checkSessionWorkspaceCompatibility(binding, normCtx, canonicalPaths);
  if (!wsCompat.ok) return tryPublicFallback(wsCompat.reason);

  // 跨人设名直读防御（resource.kind === "persona" 且指定了 key 时必须匹配绑定人设）。
  if (req.resource.kind === "persona" && req.resource.key !== null && req.resource.key !== binding.personaId) {
    return deny("cross-persona-denied");
  }

  const grantCheck = evaluateGrantForContext(grant, {
    host: normCtx.host,
    canonicalPaths,
    workspaceKind: normCtx.workspace.kind,
  });
  if (!grantCheck.allowed) {
    return tryPublicFallback(grantCheck.reason);
  }

  // 排队或延后提交前复核授权代次：重授推进了 epoch，旧代次操作永不复活。
  if (req.expectedEpoch !== null && req.expectedEpoch !== grant.epoch) {
    return deny("epoch-mismatch");
  }

  return allowPrivate(binding.personaId, binding.personaId, grant.epoch, "authorized");
}

/**
 * 构造不可伪造的宿主管理端能力签发/核验器（基于闭包 WeakSet，无法通过 JSON 字段自证）。
 */
export function createHostAdminAuthority({ label = "host-admin" } = {}) {
  const validTokens = new WeakSet();
  const actors = new WeakMap();

  return Object.freeze({
    issue(actorId = label) {
      if (typeof actorId !== "string" || actorId.trim().length === 0) {
        throw invalidInput("actorId must be a non-empty string", {});
      }
      const token = Object.freeze({
        [Symbol.toStringTag]: "ShioriTrustedAdminCapability",
      });
      validTokens.add(token);
      actors.set(token, actorId);
      return token;
    },
    revoke(token) {
      if (token && typeof token === "object") {
        validTokens.delete(token);
      }
    },
    verify(callerProof) {
      if (callerProof === null || typeof callerProof !== "object") {
        return { ok: false, reason: "missing-admin-proof" };
      }
      if (!validTokens.has(callerProof)) {
        return { ok: false, reason: "unverified-admin-proof" };
      }
      return { ok: true, actorId: actors.get(callerProof) ?? label };
    },
  });
}

/**
 * 核验管理端调用权：绝不相信 callerProof 上的普通属性（如 isAdmin/role/principal），
 * 仅接受可信宿主注入的 verifyAdmin 判定结果。
 */
export async function assertVerifiedAdmin(verifyAdmin, callerProof, operation) {
  if (typeof verifyAdmin !== "function") {
    throw unauthorized("trusted admin verifier is not configured", { operation });
  }
  const result = await verifyAdmin(callerProof, operation);
  if (result === true) {
    return { actorId: "trusted-admin" };
  }
  if (isPlainObject(result) && result.ok === true) {
    const actorId = asNonEmptyStringOrNull(result.actorId) ?? "trusted-admin";
    return { actorId };
  }
  const reason = isPlainObject(result) && typeof result.reason === "string"
    ? result.reason
    : "admin-verification-failed";
  throw unauthorized(`trusted admin verification failed (${reason})`, { operation, reason });
}

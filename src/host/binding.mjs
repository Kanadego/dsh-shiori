// Shiori 0.7-02 · 会话绑定、共享授权与切卡策略公共入口。
//
// 导出：
// - createBindingPolicy(options) -> { preview, bind, authorize, switchPersona }
// - createBindingAdmin(options)  -> { grant, revoke, setWorkspaceDefault, setGlobalDefault, inspect }
// - createHostAdminAuthority     -> 不可由参数自证的受信管理端能力签发/核验器

import { invalidInput } from "../storage/errors.mjs";
import {
  createBindingStore,
  normalizeWorkspacePath,
  validateHostName,
  validatePersonaId,
} from "../storage/binding-store.mjs";
import {
  assertVerifiedAdmin,
  checkSessionWorkspaceCompatibility,
  createHostAdminAuthority,
  evaluateAccessPolicy,
  evaluateGrantForContext,
  normalizeBindingContext,
} from "./access-policy.mjs";

export { createHostAdminAuthority };

function deny(reason) {
  return Object.freeze({ allowed: false, reason, binding: null });
}

function allowPrivate(scopeId, personaId, epoch, reason, extra = {}) {
  return Object.freeze({
    allowed: true,
    reason,
    binding: Object.freeze({ scopeId, personaId, epoch }),
    ...extra,
  });
}

function resolveStore({ store, libraryId, dataRoot, sharedRoot, localRoot, bindingRoot, nowIso }) {
  if (store) {
    if (libraryId && store.libraryId !== libraryId) {
      throw invalidInput("libraryId does not match injected binding store", {
        expected: store.libraryId,
        received: libraryId,
      });
    }
    return store;
  }
  return createBindingStore({ libraryId, dataRoot, sharedRoot, localRoot, bindingRoot, nowIso });
}

function canonicalPathsFromWorkspace(workspace) {
  if (workspace.kind === "none") return { ok: true, paths: [] };
  if (workspace.kind === "single") {
    try {
      return { ok: true, paths: [normalizeWorkspacePath(workspace.path, "workspace.path")] };
    } catch {
      return { ok: false, reason: "workspace-invalid-path", paths: [] };
    }
  }
  if (workspace.kind === "multi") {
    if (!Array.isArray(workspace.paths) || workspace.paths.length === 0) {
      return { ok: false, reason: "workspace-multi-empty", paths: [] };
    }
    try {
      const seen = new Set();
      for (let i = 0; i < workspace.paths.length; i += 1) {
        seen.add(normalizeWorkspacePath(workspace.paths[i], `workspace.paths[${i}]`));
      }
      return { ok: true, paths: [...seen].sort() };
    } catch {
      return { ok: false, reason: "workspace-invalid-path", paths: [] };
    }
  }
  return { ok: false, reason: "workspace-unknown", paths: [] };
}

function checkIdentityForSessionOp(normCtx, expectedLibraryId, { requireSession = true } = {}) {
  if (normCtx.libraryId === null) return "missing-library-id";
  if (expectedLibraryId && normCtx.libraryId !== expectedLibraryId) return "library-mismatch";
  if (normCtx.host === null) return "missing-or-invalid-host";
  if (normCtx.role === "subagent") return "subagent-private-denied";
  if (normCtx.role !== "main") return "unknown-role-denied";
  if (normCtx.storeId === null) return "missing-store-id";
  if (requireSession && normCtx.sessionId === null) return "missing-session-id";
  return null;
}

/**
 * 构造供受信宿主注入的 bindingPolicy 对象。
 */
export function createBindingPolicy({
  store = null,
  libraryId = null,
  dataRoot = null,
  sharedRoot = null,
  localRoot = null,
  bindingRoot = null,
  nowIso = () => new Date().toISOString(),
} = {}) {
  const backingStore = resolveStore({ store, libraryId, dataRoot, sharedRoot, localRoot, bindingRoot, nowIso });
  const expectedLibraryId = backingStore.libraryId;

  async function verifyLivePersonaGrant(personaId, normCtx, wsPaths, expectedEpoch = null) {
    const grant = await backingStore.getGrant(personaId);
    const grantCheck = evaluateGrantForContext(grant, {
      host: normCtx.host,
      canonicalPaths: wsPaths,
      workspaceKind: normCtx.workspace.kind,
    });
    if (!grantCheck.allowed) {
      return { ok: false, reason: grantCheck.reason, grant: null };
    }
    if (expectedEpoch !== null && grant.epoch !== expectedEpoch) {
      return { ok: false, reason: "epoch-mismatch", grant: null };
    }
    return { ok: true, reason: "authorized", grant };
  }

  async function evaluateCandidate(normCtx, existingBinding) {
    if (existingBinding) {
      const wsNorm = canonicalPathsFromWorkspace(normCtx.workspace);
      if (!wsNorm.ok) return deny(wsNorm.reason);

      // R1：已有绑定在多根或别名出现新冲突时，preview 与 bind 须与 authorize 一致地拒绝。
      if (normCtx.workspace.kind === "single" || normCtx.workspace.kind === "multi") {
        const resolution = await backingStore.resolveWorkspacePersona({
          host: normCtx.host,
          workspace: normCtx.workspace,
        });
        if (resolution.status === "conflict" || resolution.status === "invalid" || resolution.status === "unknown") {
          return deny(resolution.reason);
        }
      }

      const wsCompat = checkSessionWorkspaceCompatibility(existingBinding, normCtx, wsNorm.paths);
      if (!wsCompat.ok) return deny(wsCompat.reason);

      if (existingBinding.personaId === null) {
        return Object.freeze({
          allowed: false,
          reason: existingBinding.reason || "blank-binding",
          binding: null,
          blank: true,
          reused: true,
        });
      }

      const live = await verifyLivePersonaGrant(existingBinding.personaId, normCtx, wsNorm.paths);
      if (!live.ok) {
        return deny(live.reason);
      }
      return allowPrivate(existingBinding.personaId, existingBinding.personaId, live.grant.epoch, "already-bound", {
        reused: true,
      });
    }

    const wsNorm = canonicalPathsFromWorkspace(normCtx.workspace);
    if (!wsNorm.ok) return deny(wsNorm.reason);

    const resolution = await backingStore.resolveWorkspacePersona({
      host: normCtx.host,
      workspace: normCtx.workspace,
    });
    if (resolution.status === "conflict" || resolution.status === "invalid" || resolution.status === "unknown") {
      return deny(resolution.reason);
    }
    if (resolution.status === "unmapped") {
      return Object.freeze({
        allowed: false,
        reason: "workspace-unmapped",
        binding: null,
        blank: true,
      });
    }
    if (resolution.personaId === null) {
      return Object.freeze({
        allowed: false,
        reason: resolution.reason || "blank-default",
        binding: null,
        blank: true,
      });
    }

    const grant = await backingStore.getGrant(resolution.personaId);
    const grantCheck = evaluateGrantForContext(grant, {
      host: normCtx.host,
      canonicalPaths: wsNorm.paths,
      workspaceKind: normCtx.workspace.kind,
    });
    if (!grantCheck.allowed) {
      return deny(grantCheck.reason);
    }

    return allowPrivate(resolution.personaId, resolution.personaId, grant.epoch, "preview-bound");
  }

  /**
   * 纯只读预览：不创建、不修改任何绑定记录与默认值。
   */
  async function preview(ctx) {
    const normCtx = normalizeBindingContext(ctx);
    const idError = checkIdentityForSessionOp(normCtx, expectedLibraryId, { requireSession: true });
    if (idError) return deny(idError);

    const existing = await backingStore.getSessionBinding({
      host: normCtx.host,
      storeId: normCtx.storeId,
      sessionId: normCtx.sessionId,
    });
    return evaluateCandidate(normCtx, existing);
  }

  /**
   * 按宿主规则绑定会话：
   * - Antigravity 仅允许在首个有效 session-start 时绑定，后续重开/压缩/turn/tool 复用既有绑定；
   * - DSH 在有效会话与工作区下首次绑定并复用；
   * - 首次竞争通过存储层锁原子 create-if-absent，绝不重复绑定或覆盖。
   */
  async function bind(ctx) {
    const normCtx = normalizeBindingContext(ctx);
    const idError = checkIdentityForSessionOp(normCtx, expectedLibraryId, { requireSession: true });
    if (idError) return deny(idError);
    if (normCtx.event === null) return deny("missing-or-invalid-event");

    // 先查是否已有绑定（已绑定的 Antigravity 会话在 resume/compact/turn/tool 均复用旧绑定并重查授权）。
    const existing = await backingStore.getSessionBinding({
      host: normCtx.host,
      storeId: normCtx.storeId,
      sessionId: normCtx.sessionId,
    });
    if (existing) {
      return evaluateCandidate(normCtx, existing);
    }

    if (normCtx.host === "antigravity" && normCtx.event !== "session-start") {
      return deny("antigravity-requires-session-start");
    }

    const wsNorm = canonicalPathsFromWorkspace(normCtx.workspace);
    if (!wsNorm.ok) return deny(wsNorm.reason);

    const resolution = await backingStore.resolveWorkspacePersona({
      host: normCtx.host,
      workspace: normCtx.workspace,
    });
    if (resolution.status === "conflict" || resolution.status === "invalid" || resolution.status === "unknown") {
      return deny(resolution.reason);
    }

    // 确定待持久化的人设（或明确无目录/未映射的空白绑定，确保后续改默认值只影响新会话）。
    let candidatePersonaId = resolution.personaId;
    let candidateReason = resolution.reason;
    let candidateEpoch = 0;

    if (candidatePersonaId !== null) {
      const grant = await backingStore.getGrant(candidatePersonaId);
      const grantCheck = evaluateGrantForContext(grant, {
        host: normCtx.host,
        canonicalPaths: wsNorm.paths,
        workspaceKind: normCtx.workspace.kind,
      });
      if (!grantCheck.allowed) {
        return deny(grantCheck.reason);
      }
      candidateEpoch = grant.epoch;
    }

    const result = await backingStore.bindSessionIfAbsent({
      host: normCtx.host,
      storeId: normCtx.storeId,
      sessionId: normCtx.sessionId,
      createBinding: async () => {
        // R2：在存储锁内、真正落盘前复核最新授权与原候选代次，撤权或重授使旧候选失效时中止落盘。
        if (candidatePersonaId !== null) {
          const live = await verifyLivePersonaGrant(candidatePersonaId, normCtx, wsNorm.paths, candidateEpoch);
          if (!live.ok) {
            return { __abort: true, reason: live.reason };
          }
        }
        return {
          libraryId: expectedLibraryId,
          host: normCtx.host,
          storeId: normCtx.storeId,
          sessionId: normCtx.sessionId,
          personaId: candidatePersonaId,
          scopeId: candidatePersonaId,
          boundEpoch: candidateEpoch,
          workspaceKind: normCtx.workspace.kind,
          workspaceCanonicalPaths: wsNorm.paths,
          matchedCanonicalPaths: resolution.matchedCanonical ? [resolution.matchedCanonical] : wsNorm.paths,
          reason: candidateReason,
          boundAt: nowIso(),
          updatedAt: nowIso(),
        };
      },
    });

    if (result.aborted) {
      return deny(result.reason || "binding-aborted");
    }
    if (!result.created) {
      const reused = await evaluateCandidate(normCtx, result.binding);
      if (reused.allowed && candidatePersonaId !== null && result.binding.personaId === candidatePersonaId) {
        if (reused.binding.epoch !== candidateEpoch) {
          return deny("epoch-mismatch");
        }
      }
      return reused;
    }
    if (result.binding.personaId === null) {
      return Object.freeze({
        allowed: false,
        reason: result.binding.reason || "blank-binding",
        binding: null,
        blank: true,
        reused: false,
      });
    }
    // R2：落盘后返回前再次复核最新授权与原目标代次，避免窗口期撤权/重授后仍返回 allowed:true。
    const postLive = await verifyLivePersonaGrant(result.binding.personaId, normCtx, wsNorm.paths, candidateEpoch);
    if (!postLive.ok) {
      return deny(postLive.reason);
    }
    return allowPrivate(
      result.binding.personaId,
      result.binding.personaId,
      postLive.grant.epoch,
      "bound",
      { reused: false },
    );
  }

  /**
   * 逐请求实时核验权限（权限检查优先于缓存）。
   */
  async function authorize(ctx, request) {
    const normCtx = normalizeBindingContext(ctx);
    let binding = null;
    let grant = null;
    let workspaceResolution = null;

    if (normCtx.host !== null && normCtx.libraryId === expectedLibraryId) {
      if (normCtx.role === "main" && normCtx.storeId !== null && normCtx.sessionId !== null) {
        binding = await backingStore.getSessionBinding({
          host: normCtx.host,
          storeId: normCtx.storeId,
          sessionId: normCtx.sessionId,
        });
        if (binding && binding.personaId !== null) {
          grant = await backingStore.getGrant(binding.personaId);
        }
        if (normCtx.workspace.kind === "single" || normCtx.workspace.kind === "multi") {
          workspaceResolution = await backingStore.resolveWorkspacePersona({
            host: normCtx.host,
            workspace: normCtx.workspace,
          });
        }
      }
    }

    return evaluateAccessPolicy({
      ctx: normCtx,
      request,
      expectedLibraryId,
      binding,
      grant,
      workspaceResolution,
    });
  }

  /**
   * 切换当前会话人设：
   * - Antigravity 后端硬拒绝中途切卡；
   * - DSH 允许在有效会话、非冲突工作区且目标人设获授权（或切至 null 空白）时切卡。
   */
  async function switchPersona(ctx, personaId) {
    const normCtx = normalizeBindingContext(ctx);
    const idError = checkIdentityForSessionOp(normCtx, expectedLibraryId, { requireSession: true });
    if (idError) return deny(idError);

    if (normCtx.host === "antigravity") {
      return deny("host-switch-forbidden");
    }

    try {
      validatePersonaId(personaId, { allowNull: true });
    } catch {
      return deny("invalid-persona-id");
    }

    const wsNorm = canonicalPathsFromWorkspace(normCtx.workspace);
    if (!wsNorm.ok) return deny(wsNorm.reason);

    const resolution = await backingStore.resolveWorkspacePersona({
      host: normCtx.host,
      workspace: normCtx.workspace,
    });
    if (resolution.status === "conflict" || resolution.status === "invalid" || resolution.status === "unknown") {
      return deny(resolution.reason);
    }

    let nextEpoch = 0;
    if (personaId !== null) {
      const grant = await backingStore.getGrant(personaId);
      const grantCheck = evaluateGrantForContext(grant, {
        host: normCtx.host,
        canonicalPaths: wsNorm.paths,
        workspaceKind: normCtx.workspace.kind,
      });
      if (!grantCheck.allowed) {
        return deny(grantCheck.reason);
      }
      nextEpoch = grant.epoch;
    }

    const existing = await backingStore.getSessionBinding({
      host: normCtx.host,
      storeId: normCtx.storeId,
      sessionId: normCtx.sessionId,
    });
    if (existing) {
      const wsCompat = checkSessionWorkspaceCompatibility(existing, normCtx, wsNorm.paths);
      if (!wsCompat.ok) return deny(wsCompat.reason);
    }

    const updated = await backingStore.updateSessionBinding({
      host: normCtx.host,
      storeId: normCtx.storeId,
      sessionId: normCtx.sessionId,
      updater: async (current) => {
        if (current) {
          const compat = checkSessionWorkspaceCompatibility(current, normCtx, wsNorm.paths);
          if (!compat.ok) return { __abort: true, reason: compat.reason };
        }
        // R2：在存储锁内、写入前复核最新授权与原目标代次。
        if (personaId !== null) {
          const live = await verifyLivePersonaGrant(personaId, normCtx, wsNorm.paths, nextEpoch);
          if (!live.ok) return { __abort: true, reason: live.reason };
        }
        return {
          libraryId: expectedLibraryId,
          host: normCtx.host,
          storeId: normCtx.storeId,
          sessionId: normCtx.sessionId,
          personaId,
          scopeId: personaId,
          boundEpoch: nextEpoch,
          workspaceKind: current?.workspaceKind ?? normCtx.workspace.kind,
          workspaceCanonicalPaths: current?.workspaceCanonicalPaths ?? wsNorm.paths,
          matchedCanonicalPaths: current?.matchedCanonicalPaths
            ?? (resolution.matchedCanonical ? [resolution.matchedCanonical] : wsNorm.paths),
          reason: personaId === null ? "switched-to-blank" : "switched",
          boundAt: current?.boundAt ?? nowIso(),
          updatedAt: nowIso(),
        };
      },
    });

    if (updated?.aborted) {
      return deny(updated.reason || "switch-aborted");
    }
    if (updated.personaId === null) {
      return Object.freeze({
        allowed: true,
        reason: "switched-to-blank",
        binding: null,
        blank: true,
      });
    }
    // R2：切卡落盘后返回前复核最新授权与原目标代次。
    const postLive = await verifyLivePersonaGrant(updated.personaId, normCtx, wsNorm.paths, nextEpoch);
    if (!postLive.ok) {
      return deny(postLive.reason);
    }
    return allowPrivate(updated.personaId, updated.personaId, postLive.grant.epoch, "switched");
  }

  return Object.freeze({
    preview,
    bind,
    authorize,
    switchPersona,
  });
}

/**
 * 构造仅限受信管理端使用的授权、撤权与默认卡管理接口。
 * 必须注入可信的 verifyAdmin 校验函数；管理端身份绝不能由调用参数中的字段自证。
 */
export function createBindingAdmin({
  store = null,
  libraryId = null,
  dataRoot = null,
  sharedRoot = null,
  localRoot = null,
  bindingRoot = null,
  verifyAdmin,
  nowIso = () => new Date().toISOString(),
} = {}) {
  if (typeof verifyAdmin !== "function") {
    throw invalidInput("createBindingAdmin requires a trusted verifyAdmin(callerProof, operation) function", {});
  }
  const backingStore = resolveStore({ store, libraryId, dataRoot, sharedRoot, localRoot, bindingRoot, nowIso });

  async function grant(callerProof, { personaId, hosts = null, workspaces = null } = {}) {
    const { actorId } = await assertVerifiedAdmin(verifyAdmin, callerProof, "grant");
    return backingStore.setGrant({ personaId, granted: true, hosts, workspaces, actorId });
  }

  async function revoke(callerProof, { personaId, host = null, workspacePath = null } = {}) {
    const { actorId } = await assertVerifiedAdmin(verifyAdmin, callerProof, "revoke");
    return backingStore.revokeGrant({ personaId, host, workspacePath, actorId });
  }

  async function setWorkspaceDefault(callerProof, { host, workspacePath, personaId, remove = false } = {}) {
    const { actorId } = await assertVerifiedAdmin(verifyAdmin, callerProof, "setWorkspaceDefault");
    validateHostName(host);
    return backingStore.setWorkspaceDefault({ host, workspacePath, personaId, remove, actorId });
  }

  async function setGlobalDefault(callerProof, { host, personaId } = {}) {
    const { actorId } = await assertVerifiedAdmin(verifyAdmin, callerProof, "setGlobalDefault");
    validateHostName(host);
    return backingStore.setGlobalDefault({ host, personaId, actorId });
  }

  async function inspect(callerProof, { host = null, storeId = null, sessionId = null } = {}) {
    await assertVerifiedAdmin(verifyAdmin, callerProof, "inspect");
    const grants = await backingStore.listGrants();
    const defaults = host ? await backingStore.getDefaults(host) : {
      dsh: await backingStore.getDefaults("dsh"),
      antigravity: await backingStore.getDefaults("antigravity"),
    };
    const sessionBinding = host && storeId && sessionId
      ? await backingStore.getSessionBinding({ host, storeId, sessionId })
      : null;
    return {
      libraryId: backingStore.libraryId,
      canonicalDataRoot: backingStore.canonicalDataRoot,
      grants,
      defaults,
      sessionBinding,
    };
  }

  return Object.freeze({
    grant,
    revoke,
    setWorkspaceDefault,
    setGlobalDefault,
    inspect,
  });
}

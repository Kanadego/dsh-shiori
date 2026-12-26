// Shiori 0.7 · T27 面板后端能力服务（7 个受信接口）。
// 只负责：入口可信判定后的能力编排、入参闭合校验与中文用户提示；
// 底层存储/策略一律复用 0.7-02..06 既有实现，不另起一套持久化。

import { promises as fs } from "node:fs";
import path from "node:path";
import { evaluateGrantForContext } from "../host/access-policy.mjs";
import {
  PANEL_ENTRY_KINDS,
  FORBIDDEN_MODEL_ADMIN_ACTIONS,
  evaluatePanelTrust,
  buildHostCapabilities,
  verifyLivePanelAccess,
} from "../host/panel-trust.mjs";
import { normalizeWorkspacePath } from "../storage/binding-store.mjs";
import { resolveConflict as resolveCoreConflict } from "../core/conflict-merge.mjs";
import { evaluateModelSwitch } from "../semantic/index.mjs";

export const PANEL_V07_METHODS = Object.freeze([
  "getPanelContext",
  "listConflicts",
  "resolveConflict",
  "getSharingOverview",
  "updateSharingAccess",
  "mutateSparkLink",
  "getRecallDiagnostics",
]);

const PANEL_METHOD_SET = new Set(PANEL_V07_METHODS);
const ENTRY_SET = new Set(PANEL_ENTRY_KINDS);
const HOSTS = Object.freeze(["dsh", "antigravity"]);
const HOST_SET = new Set(HOSTS);
const CONFLICT_KINDS = new Set(["topic", "core", "persona"]);
const CONFLICT_STATUSES = new Set(["pending", "deferred", "resolved"]);
const PANEL_RESOLUTIONS = Object.freeze([
  "keep-current",
  "accept-proposed",
  "reject-both",
  "manual-merge",
  "defer",
]);
const PANEL_RESOLUTION_SET = new Set(PANEL_RESOLUTIONS);
const SHARING_ACTIONS = new Set(["onboarding-share", "toggle-grant", "set-default"]);
const LINK_ACTIONS = new Set(["link", "unlink", "undo"]);
const RESOLUTION_LABELS = Object.freeze({
  "keep-current": "保留当前内容",
  "accept-proposed": "采用另一端发来的修改",
  "reject-both": "两边都不采用",
  "manual": "手动合并",
  "manual-merge": "手动合并",
  "reject-both-result": "两边都不采用后的结果",
  defer: "暂时搁置",
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function panelError(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function failInput(reason) {
  return panelError("INVALID_INPUT", "提交的内容格式不正确，请刷新页面后重试。", { reason });
}

function requireKeys(obj, allowed, where) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw failInput(`${where}:unknown-key`);
  }
}

function requireNonEmptyString(value, where) {
  if (typeof value !== "string" || value.length === 0) throw failInput(`${where}:string-required`);
  return value;
}

function optionalStringField(obj, key, where, { allowNull = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) return undefined;
  if (obj[key] === null) {
    if (allowNull) return null;
    throw failInput(`${where}:${key}:null-not-allowed`);
  }
  if (typeof obj[key] !== "string") throw failInput(`${where}:${key}:string-required`);
  return obj[key];
}

function optionalHostArray(obj, key, where, { allowNull = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) return undefined;
  if (obj[key] === null) {
    if (allowNull) return null;
    throw failInput(`${where}:${key}:null-not-allowed`);
  }
  if (!Array.isArray(obj[key])) throw failInput(`${where}:${key}:array-required`);
  for (const host of obj[key]) {
    if (typeof host !== "string" || !HOST_SET.has(host)) throw failInput(`${where}:${key}:host-enum`);
  }
  return [...obj[key]];
}

function optionalStringArray(obj, key, where, { allowNull = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) return undefined;
  if (obj[key] === null) {
    if (allowNull) return null;
    throw failInput(`${where}:${key}:null-not-allowed`);
  }
  if (!Array.isArray(obj[key])) throw failInput(`${where}:${key}:array-required`);
  for (const item of obj[key]) {
    if (typeof item !== "string" || item.length === 0) throw failInput(`${where}:${key}:string-required`);
  }
  return [...obj[key]];
}

function optionalPositiveInt(obj, key, where, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) return undefined;
  const value = obj[key];
  if (!Number.isSafeInteger(value) || value < min || value > max) throw failInput(`${where}:${key}:int-range`);
  return value;
}

/**
 * 闭合入参校验：未知键、缺必填、非法枚举或类型一律抛 INVALID_INPUT，
 * 且不把裸工程字段名暴露到用户提示里。
 */
export function validatePanelV07Payload(method, payload) {
  if (typeof method !== "string" || !PANEL_METHOD_SET.has(method)) throw failInput("unknown-method");
  if (!isPlainObject(payload)) throw failInput("payload:object-required");
  switch (method) {
    case "getPanelContext": {
      requireKeys(payload, ["entry", "workspacePath", "expectedAuthGen", "personaId"], method);
      if (typeof payload.entry !== "string" || !ENTRY_SET.has(payload.entry)) throw failInput("entry-enum");
      optionalStringField(payload, "workspacePath", method);
      optionalPositiveInt(payload, "expectedAuthGen", method, { min: 0 });
      const pid = optionalStringField(payload, "personaId", method);
      if (pid !== undefined && pid.length === 0) throw failInput("personaId-empty");
      return payload;
    }
    case "listConflicts": {
      requireKeys(payload, ["scopeId", "kind", "status", "includeResolved"], method);
      const scopeId = optionalStringField(payload, "scopeId", method);
      if (scopeId !== undefined && scopeId.length === 0) throw failInput("scopeId-empty");
      if (payload.kind !== undefined && (typeof payload.kind !== "string" || !CONFLICT_KINDS.has(payload.kind))) throw failInput("kind-enum");
      if (payload.status !== undefined && (typeof payload.status !== "string" || !CONFLICT_STATUSES.has(payload.status))) throw failInput("status-enum");
      if (payload.includeResolved !== undefined && typeof payload.includeResolved !== "boolean") throw failInput("includeResolved-bool");
      return payload;
    }
    case "resolveConflict": {
      requireKeys(payload, ["candidateId", "resolution", "expectedRev", "operationId", "manualBody", "scopeId"], method);
      requireNonEmptyString(payload.candidateId, "candidateId");
      if (typeof payload.resolution !== "string" || !PANEL_RESOLUTION_SET.has(payload.resolution)) throw failInput("resolution-enum");
      // conflict-store 允许候选 currentRevision 为 null；接口须与存储契约闭合。
      if (payload.expectedRev !== null) requireNonEmptyString(payload.expectedRev, "expectedRev");
      requireNonEmptyString(payload.operationId, "operationId");
      const scopeId = optionalStringField(payload, "scopeId", method);
      if (scopeId !== undefined && scopeId.length === 0) throw failInput("scopeId-empty");
      if (Object.prototype.hasOwnProperty.call(payload, "manualBody") && payload.manualBody !== undefined && typeof payload.manualBody !== "string") throw failInput("manualBody-string");
      if (payload.resolution === "manual-merge" && typeof payload.manualBody !== "string") throw failInput("manualBody-required");
      return payload;
    }
    case "getSharingOverview": {
      requireKeys(payload, ["workspacePath"], method);
      optionalStringField(payload, "workspacePath", method);
      return payload;
    }
    case "updateSharingAccess": {
      if (payload.action === "onboarding-share") {
        requireKeys(payload, ["action", "personaIds", "hosts"], method);
        if (!Array.isArray(payload.personaIds) || payload.personaIds.length === 0) throw failInput("personaIds-required");
        for (const id of payload.personaIds) requireNonEmptyString(id, "personaIds");
        optionalHostArray(payload, "hosts", method);
        return payload;
      }
      if (payload.action === "toggle-grant") {
        requireKeys(payload, ["action", "personaId", "granted", "hosts", "workspaces"], method);
        requireNonEmptyString(payload.personaId, "personaId");
        if (typeof payload.granted !== "boolean") throw failInput("granted-bool");
        optionalHostArray(payload, "hosts", method, { allowNull: true });
        optionalStringArray(payload, "workspaces", method, { allowNull: true });
        return payload;
      }
      if (payload.action === "set-default") {
        requireKeys(payload, ["action", "host", "personaId", "workspacePath"], method);
        if (typeof payload.host !== "string" || !HOST_SET.has(payload.host)) throw failInput("host-enum");
        if (payload.personaId !== null) requireNonEmptyString(payload.personaId, "personaId");
        optionalStringField(payload, "workspacePath", method, { allowNull: true });
        if (payload.personaId === null && (payload.workspacePath === undefined || payload.workspacePath === null || payload.workspacePath.length === 0)) {
          throw failInput("set-default:persona-or-workspace-required");
        }
        return payload;
      }
      throw failInput("action-enum");
    }
    case "mutateSparkLink": {
      if (payload.action === "link" || payload.action === "unlink") {
        requireKeys(payload, ["action", "fromId", "toId", "rel", "expectedRevision", "operationId", "scopeId"], method);
        requireNonEmptyString(payload.fromId, "fromId");
        requireNonEmptyString(payload.toId, "toId");
        requireNonEmptyString(payload.operationId, "operationId");
        const scopeId = optionalStringField(payload, "scopeId", method);
        if (scopeId !== undefined && scopeId.length === 0) throw failInput("scopeId-empty");
        const rel = optionalStringField(payload, "rel", method);
        if (rel !== undefined && rel.length === 0) throw failInput("rel-empty");
        optionalPositiveInt(payload, "expectedRevision", method, { min: 1 });
        return payload;
      }
      if (payload.action === "undo") {
        requireKeys(payload, ["action", "undoToken", "scopeId"], method);
        requireNonEmptyString(payload.undoToken, "undoToken");
        const scopeId = optionalStringField(payload, "scopeId", method);
        if (scopeId !== undefined && scopeId.length === 0) throw failInput("scopeId-empty");
        return payload;
      }
      throw failInput("action-enum");
    }
    case "getRecallDiagnostics": {
      requireKeys(payload, ["scopeId", "days", "page", "pageSize", "nextSemanticConfig"], method);
      const scopeId = optionalStringField(payload, "scopeId", method);
      if (scopeId !== undefined && scopeId.length === 0) throw failInput("scopeId-empty");
      if (payload.days !== undefined) {
        if (typeof payload.days !== "number" || !Number.isFinite(payload.days) || payload.days <= 0 || payload.days > 90) throw failInput("days-range");
      }
      optionalPositiveInt(payload, "page", method, { min: 1 });
      optionalPositiveInt(payload, "pageSize", method, { min: 1, max: 50 });
      if (payload.nextSemanticConfig !== undefined && !isPlainObject(payload.nextSemanticConfig)) throw failInput("nextSemanticConfig-object");
      return payload;
    }
    default:
      throw failInput("unknown-method");
  }
}

function readExpectedAuthGen(panel, tc) {
  let provided = false;
  let invalid = false;
  let value = null;
  for (const source of [panel, tc]) {
    if (!Object.prototype.hasOwnProperty.call(source, "expectedAuthGen")) continue;
    const raw = source.expectedAuthGen;
    if (raw === undefined || raw === null) continue;
    provided = true;
    if (!Number.isSafeInteger(raw) || raw < 0) {
      invalid = true;
      continue;
    }
    if (value === null) value = raw;
    else if (value !== raw) invalid = true;
  }
  return { provided, invalid, value: invalid ? null : value };
}

function readTrustedEnvelope(trustedContext) {
  const tc = isPlainObject(trustedContext) ? trustedContext : {};
  const panel = isPlainObject(tc.panel) ? tc.panel : {};
  const expectedAuthGenInfo = readExpectedAuthGen(panel, tc);
  const session = tc.session;
  const sessionId = typeof tc.sessionId === "string" ? tc.sessionId
    : typeof panel.sessionId === "string" ? panel.sessionId
    : typeof session === "string" ? session
    : session && typeof session === "object" && typeof session.id === "string" ? session.id
    : session && typeof session === "object" && typeof session.sessionId === "string" ? session.sessionId
    : null;
  const principal = isPlainObject(tc.principal) ? tc.principal : (isPlainObject(panel.principal) ? panel.principal : null);
  const actor = typeof tc.agent === "string" && tc.agent.length > 0 ? tc.agent
    : typeof panel.actor === "string" && panel.actor.length > 0 ? panel.actor
    : typeof principal?.actorId === "string" && principal.actorId.length > 0 ? principal.actorId
    : typeof principal?.id === "string" && principal.id.length > 0 ? principal.id
    : "panel-admin";
  return {
    entry: typeof panel.entry === "string" ? panel.entry : (typeof tc.entry === "string" ? tc.entry : null),
    host: typeof panel.host === "string" ? panel.host : (typeof tc.host === "string" ? tc.host : null),
    principal,
    sessionId,
    workspacePath: typeof panel.workspacePath === "string" ? panel.workspacePath
      : typeof tc.workspacePath === "string" ? tc.workspacePath : null,
    expectedAuthGen: expectedAuthGenInfo.value,
    expectedAuthGenProvided: expectedAuthGenInfo.provided,
    expectedAuthGenInvalid: expectedAuthGenInfo.invalid,
    revoked: panel.revoked === true || tc.revoked === true,
    verifiedAdminProof: panel.verifiedAdminProof ?? tc.verifiedAdminProof ?? null,
    receiptSnapshot: panel.receiptSnapshot ?? tc.receiptSnapshot ?? null,
    scopeId: typeof panel.scopeId === "string" && panel.scopeId.length > 0 ? panel.scopeId : null,
    personaId: typeof panel.personaId === "string" && panel.personaId.length > 0 ? panel.personaId : null,
    actor,
    agent: tc.agent ?? null,
    session: tc.session ?? null,
    raw: tc,
  };
}

function uniqueStrings(...groups) {
  const out = [];
  const seen = new Set();
  for (const group of groups) {
    for (const item of group ?? []) {
      if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }
  return out;
}

function highlightProposed(text, baseText) {
  const baseSet = new Set(String(baseText ?? "").split(/\r?\n/));
  return String(text ?? "").split(/\r?\n/).map((line) => (baseSet.has(line) ? line : `【新增】${line}`));
}

function unchangedLines(baseText, currentText, proposedText) {
  const cur = new Set(String(currentText ?? "").split(/\r?\n/));
  const pro = new Set(String(proposedText ?? "").split(/\r?\n/));
  return String(baseText ?? "").split(/\r?\n/).filter((line) => cur.has(line) && pro.has(line));
}

function computeRejectBoth(detail) {
  try {
    const out = resolveCoreConflict({
      kind: detail.kind,
      base: detail.base,
      current: detail.current,
      proposed: detail.proposed,
      resolution: "reject-both",
    });
    if (out?.status === "resolved" && typeof out?.merged === "string") {
      return { canRejectBoth: true, rejectBothResult: out.merged, rejectBothReason: null };
    }
    return {
      canRejectBoth: false,
      rejectBothResult: null,
      rejectBothReason: typeof out?.reason === "string" ? out.reason : null,
    };
  } catch {
    return { canRejectBoth: false, rejectBothResult: null, rejectBothReason: "unsupported" };
  }
}

function conflictView(detail) {
  const rb = computeRejectBoth(detail);
  return {
    id: detail.candidateId,
    candidateId: detail.candidateId,
    kind: detail.kind,
    targetId: detail.target,
    targetLabel: detail.target,
    status: detail.status,
    frozen: detail.frozen === true,
    summary: typeof detail.reason === "string" && detail.reason.length > 0
      ? detail.reason : (typeof detail.hint === "string" ? detail.hint : ""),
    sourceA: { label: "目前保存的内容", text: detail.current },
    sourceB: { label: "另一端发来的修改", text: detail.proposed },
    baseRev: detail.baseRevision ?? null,
    currentRev: detail.currentRevision ?? null,
    base: detail.base,
    current: detail.current,
    proposed: detail.proposed,
    rejectBothResult: rb.rejectBothResult,
    canRejectBoth: rb.canRejectBoth,
    rejectBothReason: rb.rejectBothReason,
    highlightCurrent: highlightProposed(detail.current, detail.base),
    highlightProposed: highlightProposed(detail.proposed, detail.base),
    highlightUnrelated: unchangedLines(detail.base, detail.current, detail.proposed),
    resolution: detail.resolution ?? null,
    resolutionLabel: detail.resolution ? (RESOLUTION_LABELS[detail.resolution] ?? null) : null,
    resolvedAt: detail.resolvedAt ?? null,
    deferredAt: detail.deferredAt ?? null,
    createdAt: detail.createdAt ?? null,
    updatedAt: detail.updatedAt ?? null,
  };
}

const STORE_ERROR_MESSAGES = Object.freeze({
  UNAUTHORIZED: "当前入口没有这项操作权限，或授权已经失效，请重新打开面板后再试。",
  NOT_FOUND: "相关内容不存在或已被删除，请刷新页面后重试。",
  INVALID_INPUT: "提交的内容不符合要求，请检查后再试。",
  INVALID_STATE: "当前状态已经变化，请刷新页面后再试。",
  REVISION_CONFLICT: "内容刚刚被更新过，请刷新页面后再试。",
  OPERATION_CONFLICT: "这次操作先前已经提交过，但内容不同；请刷新页面后重新确认。",
  BUDGET_EXCEEDED: "处理后的内容超出了长度限制，请手动精简后再试。",
  IO_ERROR: "读写资料时遇到问题，请稍后再试。",
});

function friendlyStoreError(error, fallbackCode = "INTERNAL") {
  const code = error && typeof error.code === "string" ? error.code : fallbackCode;
  const message = STORE_ERROR_MESSAGES[code] ?? "处理时遇到问题，请刷新页面后再试。";
  const wrapped = panelError(code === "UNAUTHORIZED" ? "UNAUTHORIZED" : code, message, { storeCode: code });
  wrapped.cause = error;
  return wrapped;
}

function resolveStaleMessage(reason) {
  if (reason === "candidate-already-resolved") return "这条内容已经处理过了，请刷新查看最新结果。";
  return "内容在你确认期间又有更新，已为你取回最新版本；请重新确认后再决定。";
}

export function createPanelV07Service(options = {}) {
  const deps = isPlainObject(options) ? options : {};
  const undoStacks = new Map(); // scopeId -> [{token, action, fromId, toId, rel, used}]
  const linkOperations = new Map(); // `${scopeId}:${operationId}` -> {fingerprint, result}
  let undoSeq = 0;

  function nowIso() {
    try {
      const source = typeof deps.now === "function" ? deps.now() : (deps.now instanceof Date ? deps.now : new Date());
      const date = source instanceof Date ? source : new Date(source);
      return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
    } catch {
      return new Date().toISOString();
    }
  }

  function getBindingPolicy() {
    if (typeof deps.getBindingPolicy === "function") {
      try { return deps.getBindingPolicy(); } catch { return null; }
    }
    return deps.bindingPolicy ?? null;
  }

  async function resolveBindingStore() {
    if (typeof deps.getBindingStore === "function") {
      try { return await deps.getBindingStore(); } catch { return null; }
    }
    return deps.bindingStore ?? null;
  }

  async function getConflictStore() {
    try {
      if (typeof deps.getConflictStore === "function") return await deps.getConflictStore();
      return deps.conflictStore ?? null;
    } catch {
      return null;
    }
  }

  async function getSparkStore(scopeId) {
    if (typeof deps.getSparkStore !== "function") return null;
    try { return await deps.getSparkStore(scopeId); } catch { return null; }
  }

  function getNotificationProbe() {
    if (typeof deps.getNotificationSupport === "function") {
      try { return deps.getNotificationSupport(); } catch { return null; }
    }
    return deps.notificationProbe ?? null;
  }

  async function computeAuthGen() {
    const store = await resolveBindingStore();
    if (!store || typeof store.listGrants !== "function") return null;
    try {
      const grants = await store.listGrants();
      const values = grants && typeof grants === "object" ? Object.values(grants) : [];
      let sum = 0;
      let seen = false;
      for (const grant of values) {
        if (grant && Number.isSafeInteger(grant.epoch)) {
          sum += grant.epoch;
          seen = true;
        }
      }
      return seen ? sum : 0;
    } catch {
      return null;
    }
  }

  async function resolveAccessContext(trusted) {
    if (typeof deps.getAccessContext === "function") {
      return await deps.getAccessContext(trusted.raw);
    }
    return trusted.raw.accessContext ?? trusted.raw.panel?.accessContext ?? null;
  }

  function hasSubagentSignal(trusted) {
    const tc = isPlainObject(trusted?.raw) ? trusted.raw : {};
    const panel = isPlainObject(tc.panel) ? tc.panel : {};
    if (panel.role === "subagent" || panel.isSubagent === true || panel.subagent === true) return true;
    if (tc.role === "subagent" || tc.isSubagent === true || tc.subagent === true) return true;
    for (const subject of [tc.session, tc.agent?.session]) {
      const header = isPlainObject(subject) ? subject.header : null;
      if (!isPlainObject(header)) continue;
      if (header.origin === "subagent") return true;
      if (Number.isInteger(header.delegationDepth) && header.delegationDepth > 0) return true;
    }
    return false;
  }

  function subagentForbidden(verifiedAt = nowIso()) {
    return {
      allowed: false,
      code: "FORBIDDEN",
      message: "子代理只能查看公开内容，不能读取私人内容、管理授权或裁决冲突。",
      reason: "subagent-private-read-forbidden",
      authGen: null, personaId: null, scopeId: null, verifiedAt,
    };
  }

  async function runLiveVerification(trusted, cachedAuthGen = null, { payloadPersonaId = null, payloadWorkspacePath = null } = {}) {
    if (hasSubagentSignal(trusted)) return subagentForbidden();
    const bindingPolicy = getBindingPolicy();
    if (!bindingPolicy) {
      const store = await resolveBindingStore();
      if (!store || typeof store.listGrants !== "function") {
        return {
          allowed: false,
          code: "POLICY_UNAVAILABLE",
          message: "暂时无法实时确认当前访问权限，请重新打开 DSH 后再试。",
          authGen: null, personaId: null, scopeId: null, verifiedAt: nowIso(),
        };
      }
      const verifiedAt = nowIso();
      let allGrants;
      try {
        allGrants = await store.listGrants();
      } catch (error) {
        return {
          allowed: false,
          code: "VERIFICATION_FAILED",
          message: "核对当前访问权限时遇到问题，请重新打开 DSH 后再试。",
          reason: error instanceof Error ? error.message : String(error),
          authGen: null, personaId: null, scopeId: null, verifiedAt,
        };
      }
      let targetPersonaId = typeof payloadPersonaId === "string" && payloadPersonaId.length > 0
        ? payloadPersonaId
        : (trusted.personaId ?? trusted.scopeId ?? null);
      if (targetPersonaId === null) {
        if (typeof deps.resolveLiveScopeId === "function") {
          try { targetPersonaId = deps.resolveLiveScopeId(trusted.raw) ?? null; } catch { targetPersonaId = null; }
        } else if (typeof deps.settings?.defaultPersona === "string" && deps.settings.defaultPersona.length > 0) {
          targetPersonaId = deps.settings.defaultPersona;
        }
      }
      if (!allGrants || typeof allGrants !== "object" || Object.keys(allGrants).length === 0) {
        return {
          allowed: true,
          code: "VERIFIED",
          message: "已按最新设置确认访问权限。",
          authGen: 0,
          personaId: targetPersonaId === "global" ? null : targetPersonaId,
          scopeId: targetPersonaId,
          reason: "legacy-unshared",
          verifiedAt,
        };
      }
      if (targetPersonaId === null || (targetPersonaId === "global" && !Object.prototype.hasOwnProperty.call(allGrants, "global"))) {
        return {
          allowed: true,
          code: "VERIFIED",
          message: "已按最新设置确认访问权限。",
          authGen: null,
          personaId: null,
          scopeId: targetPersonaId,
          reason: "global-fallback",
          verifiedAt,
        };
      }
      const grant = Object.prototype.hasOwnProperty.call(allGrants, targetPersonaId) ? allGrants[targetPersonaId] : null;
      if (!grant) {
        return {
          allowed: false,
          code: "ACCESS_REVOKED",
          message: "当前会话或工作区已不再允许访问这位人设，旧页面立即失效。若需继续，请重新允许分享或重新打开页面。",
          reason: "persona-not-granted",
          authGen: null, personaId: null, scopeId: null, verifiedAt,
        };
      }
      const wsPath = typeof payloadWorkspacePath === "string" && payloadWorkspacePath.length > 0
        ? payloadWorkspacePath
        : (typeof trusted.workspacePath === "string" && trusted.workspacePath.length > 0 ? trusted.workspacePath : null);
      let wsObj = wsPath !== null ? { kind: "single", path: wsPath } : null;
      if (wsObj === null && typeof deps.resolveLiveWorkspace === "function") {
        try { wsObj = deps.resolveLiveWorkspace(trusted.raw) ?? null; } catch { wsObj = null; }
      }
      const wsKind = wsObj?.kind ?? "unknown";
      let grantAllowed = false;
      let grantReason = "denied";
      if (wsKind === "unknown") {
        if (grant.granted !== true) {
          grantReason = "persona-revoked";
        } else if (!Array.isArray(grant.hosts) || !grant.hosts.includes("dsh")) {
          grantReason = "host-not-granted";
        } else if (grant.workspaces === null && (!Array.isArray(grant.revokedWorkspaces) || grant.revokedWorkspaces.length === 0)) {
          grantAllowed = true;
          grantReason = "granted";
        } else {
          grantReason = "workspace-unknown";
        }
      } else {
        let canonicalPaths = [];
        let pathError = false;
        if (wsKind === "single") {
          try {
            canonicalPaths = [normalizeWorkspacePath(wsObj.path, "workspace.path")];
          } catch {
            pathError = true;
            grantReason = "workspace-invalid-path";
          }
        } else if (wsKind === "multi") {
          if (!Array.isArray(wsObj.paths) || wsObj.paths.length === 0) {
            pathError = true;
            grantReason = "workspace-invalid-path";
          } else {
            try {
              canonicalPaths = wsObj.paths.map((p, i) => normalizeWorkspacePath(p, `workspace.paths[${i}]`));
            } catch {
              pathError = true;
              grantReason = "workspace-invalid-path";
            }
          }
        }
        if (!pathError) {
          const verdict = evaluateGrantForContext(grant, {
            host: "dsh",
            canonicalPaths,
            workspaceKind: wsKind,
          });
          grantAllowed = verdict.allowed === true;
          grantReason = verdict.reason ?? (grantAllowed ? "granted" : "denied");
        }
      }
      if (!grantAllowed) {
        return {
          allowed: false,
          code: "ACCESS_REVOKED",
          message: "当前会话或工作区已不再允许访问这位人设，旧页面立即失效。若需继续，请重新允许分享或重新打开页面。",
          reason: grantReason,
          authGen: null, personaId: null, scopeId: null, verifiedAt,
        };
      }
      const grantEpoch = Number.isSafeInteger(grant.epoch) ? grant.epoch : null;
      if (cachedAuthGen !== null && cachedAuthGen !== undefined && cachedAuthGen !== grantEpoch) {
        return {
          allowed: false,
          code: "AUTH_STALE",
          message: "页面上的授权状态已经过期，请刷新后再继续。",
          authGen: grantEpoch, personaId: targetPersonaId, scopeId: targetPersonaId, verifiedAt,
        };
      }
      return {
        allowed: true,
        code: "VERIFIED",
        message: "已按最新设置确认访问权限。",
        authGen: grantEpoch,
        personaId: targetPersonaId,
        scopeId: targetPersonaId,
        reason: grantReason,
        verifiedAt,
      };
    }
    let accessContext = null;
    try {
      accessContext = await resolveAccessContext(trusted);
    } catch (error) {
      return {
        allowed: false,
        code: "VERIFICATION_FAILED",
        message: "核对当前访问权限时遇到问题，请重新打开 DSH 后再试。",
        reason: error instanceof Error ? error.message : String(error),
        authGen: null, personaId: null, scopeId: null, verifiedAt: nowIso(),
      };
    }
    if (isPlainObject(accessContext) && accessContext.role === "subagent") {
      return { ...subagentForbidden(), receiptWasSnapshot: trusted.receiptSnapshot !== null && trusted.receiptSnapshot !== undefined };
    }
    return verifyLivePanelAccess({
      bindingPolicy,
      accessContext,
      cachedAuthGen,
      receiptSnapshot: trusted.receiptSnapshot,
      nowIso: nowIso(),
    });
  }

  async function requireAdmin(trusted, { enforceLiveGrantWithoutPolicy = false, targetScopeId = null } = {}) {
    const authGenLive = await computeAuthGen();
    const entry = trusted.entry;
    const liveCapable = entry === "dsh-admin" && trusted.host === "dsh";
    const hasPolicy = getBindingPolicy() !== null;
    let live = null;
    if (liveCapable) {
      if (hasSubagentSignal(trusted)) {
        live = subagentForbidden();
      } else if (hasPolicy || enforceLiveGrantWithoutPolicy) {
        // 管理方法用全局授权代次做新鲜度校验（evaluatePanelTrust），
        // 这里只做实时读权限复核：撤权立刻失效、代次由调用入口 expectedAuthGen 对照。
        live = await runLiveVerification(trusted, null, { payloadPersonaId: targetScopeId });
      }
    }
    const revoked = trusted.revoked === true || (live !== null && live.code === "ACCESS_REVOKED");
    const trust = evaluatePanelTrust({
      entry,
      host: trusted.host,
      principal: trusted.principal,
      sessionId: trusted.sessionId,
      workspacePath: trusted.workspacePath,
      authGen: authGenLive,
      expectedAuthGen: trusted.expectedAuthGen,
      expectedAuthGenInvalid: trusted.expectedAuthGenInvalid === true,
      revoked,
      verifiedAdminProof: trusted.verifiedAdminProof,
      receiptSnapshot: trusted.receiptSnapshot,
    });
    const liveHardFailure = live !== null && live.allowed !== true && live.code !== "POLICY_UNAVAILABLE";
    if (!trust.allowed || trust.trustedAdmin !== true || liveHardFailure) {
      const code = liveHardFailure ? live.code : trust.code;
      let message = trust.message;
      if (liveHardFailure) {
        message = live.code === "AUTH_STALE"
          ? "页面上的授权状态已经过期，请刷新后再继续。"
          : live.code === "ACCESS_REVOKED"
            ? "当前会话或工作区已不再允许访问这位人设，旧页面立即失效。若需继续，请重新允许分享或重新打开页面。"
            : live.code === "FORBIDDEN"
              ? "子代理只能查看公开内容，不能读取私人内容、管理授权或裁决冲突。"
              : "暂时无法确认当前管理权限，请重新打开 DSH 后再试。";
      }
      const error = panelError(code === "FORBIDDEN" || code === "ADMIN_PROOF_REQUIRED" || code === "ACCESS_REVOKED" || code === "AUTH_STALE" || code === "VERIFICATION_FAILED" || code === "NOT_FOUND" ? code : "UNAUTHORIZED", message, { panelCode: code });
      throw error;
    }
    return {
      trust,
      host: trusted.host,
      entry,
      principal: trusted.principal,
      authGen: authGenLive ?? live?.authGen ?? null,
      scopeId: trusted.scopeId ?? live?.scopeId ?? null,
      personaId: trusted.personaId ?? live?.personaId ?? null,
      actor: trusted.actor,
      live,
      trusted,
    };
  }

  function adminAccess(ctx) {
    return {
      source: "panel-v07",
      trustedAdmin: true,
      admin: true,
      isAdmin: true,
      host: "dsh",
      entry: "dsh-admin",
      actor: ctx.actor,
      authGen: ctx.authGen,
      principal: ctx.principal,
    };
  }

  function resolveScopeId(payload, ctx) {
    const scopeId = payload.scopeId ?? ctx.scopeId ?? null;
    if (typeof scopeId !== "string" || scopeId.length === 0) {
      throw panelError("INVALID_INPUT", "当前页面缺少记忆库信息，请重新打开面板后再试。");
    }
    return scopeId;
  }

  // ------------------------------------------------------------------
  // 1) getPanelContext
  // ------------------------------------------------------------------
  async function getPanelContext(trustedContext, payload) {
    validatePanelV07Payload("getPanelContext", payload);
    const trusted = readTrustedEnvelope(trustedContext);
    const entry = payload.entry;
    const host = trusted.host;
    const declaredEntry = trusted.entry;
    const authGenLive = await computeAuthGen();
    // 可信信封已经提供代次时不得被不可信 payload 覆盖；payload 同时传入不同代次
    // 说明页面状态不一致或被篡改，一律 fail-closed 为 AUTH_STALE。
    let expectedAuthGen = payload.expectedAuthGen !== undefined ? payload.expectedAuthGen : null;
    let expectedAuthGenInvalid = trusted.expectedAuthGenInvalid === true;
    if (trusted.expectedAuthGenProvided === true && trusted.expectedAuthGenInvalid !== true) {
      expectedAuthGen = trusted.expectedAuthGen;
      if (payload.expectedAuthGen !== undefined && payload.expectedAuthGen !== trusted.expectedAuthGen) {
        expectedAuthGenInvalid = true;
      }
    }
    const reportedExpectedAuthGen = expectedAuthGenInvalid ? null : (expectedAuthGen ?? null);
    let revoked = trusted.revoked === true;
    let live = null;
    let trust;
    if (declaredEntry !== null && declaredEntry !== entry) {
      trust = {
        allowed: false,
        code: "ENTRY_MISMATCH",
        message: "页面入口与当前会话不一致，请重新打开面板。",
        entry, host,
        publicOnly: true,
        trustedAdmin: false,
        currentAccess: false,
        grantsCurrentAccess: false,
        restrictions: ["入口声明与会话不一致，已按限制模式处理。"],
      };
    } else {
      if (entry === "dsh-admin" && host === "dsh") {
        live = await runLiveVerification(trusted, null, {
          payloadPersonaId: payload.personaId ?? null,
          payloadWorkspacePath: payload.workspacePath ?? null,
        });
        if (live.code === "ACCESS_REVOKED") revoked = true;
      }
      trust = evaluatePanelTrust({
        entry,
        host,
        principal: trusted.principal,
        sessionId: trusted.sessionId,
        workspacePath: payload.workspacePath ?? trusted.workspacePath,
        authGen: authGenLive,
        expectedAuthGen,
        expectedAuthGenInvalid,
        revoked,
        verifiedAdminProof: trusted.verifiedAdminProof,
        receiptSnapshot: trusted.receiptSnapshot,
      });
      // dsh-admin 入口只要配置了可实时复核的路径，就必须通过；POLICY_UNAVAILABLE 时
      // 保留仅凭 owner 身份 + 代次校验的管理路径（DSH 管理路径仍可达）。
      if (entry === "dsh-admin" && trust.trustedAdmin === true && live !== null && live.allowed !== true && live.code !== "POLICY_UNAVAILABLE") {
        const message = live.code === "AUTH_STALE"
          ? "页面上的授权状态已经过期，请刷新后再继续。"
          : live.code === "ACCESS_REVOKED"
            ? "当前会话或工作区已不再允许访问这位人设，旧页面立即失效。若需继续，请重新允许分享或重新打开页面。"
            : live.code === "FORBIDDEN"
              ? "子代理只能查看公开内容，不能读取私人内容、管理授权或裁决冲突。"
              : "暂时无法确认当前管理权限，请重新打开 DSH 后再试。";
        trust = {
          allowed: false,
          code: live.code === "AUTH_STALE" ? "AUTH_STALE" : (live.code === "FORBIDDEN" ? "FORBIDDEN" : "ACCESS_REVOKED"),
          message,
          entry, host,
          publicOnly: true,
          trustedAdmin: false,
          currentAccess: false,
          grantsCurrentAccess: false,
          restrictions: ["管理权限复核未通过，管理能力已关闭。"],
        };
      }
    }
    const hostCapabilities = buildHostCapabilities(host, {
      trustedAdmin: trust.trustedAdmin === true,
      notificationProbe: getNotificationProbe(),
    });
    const restrictions = uniqueStrings(trust.restrictions, hostCapabilities.restrictions);
    const out = {
      ok: true,
      entry,
      host: hostCapabilities.host,
      allowed: trust.allowed === true,
      code: trust.code,
      message: trust.message,
      publicOnly: trust.publicOnly === true,
      trustedAdmin: trust.trustedAdmin === true,
      currentAccess: trust.currentAccess === true,
      grantsCurrentAccess: trust.grantsCurrentAccess === true,
      authGen: trust.trustedAdmin === true ? authGenLive : null,
      expectedAuthGen: reportedExpectedAuthGen,
      reVerifiedAt: nowIso(),
      restrictions,
      hostCapabilities,
    };
    if (entry === "historical-receipt") out.receiptSnapshot = trust.receiptSnapshot ?? null;
    if (entry === "model-tool") out.forbiddenActions = [...FORBIDDEN_MODEL_ADMIN_ACTIONS];
    return out;
  }

  // ------------------------------------------------------------------
  // 2) listConflicts
  // ------------------------------------------------------------------
  async function listConflicts(trustedContext, payload) {
    validatePanelV07Payload("listConflicts", payload);
    const trusted = readTrustedEnvelope(trustedContext);
    const ctx = await requireAdmin(trusted);
    const scopeId = resolveScopeId(payload, ctx);
    const store = await getConflictStore();
    if (!store) throw panelError("UNAVAILABLE", "冲突记录暂时打不开，请稍后再试。");
    const access = adminAccess(ctx);
    let summaries;
    try {
      summaries = await store.listCandidateSummaries({
        scopeId,
        ...(payload.kind !== undefined ? { kind: payload.kind } : {}),
        ...(payload.status !== undefined ? { status: payload.status } : {}),
        includeResolved: payload.includeResolved === true,
      });
    } catch (error) {
      throw friendlyStoreError(error);
    }
    const readCurrentTarget = typeof deps.readCurrentTarget === "function"
      ? deps.readCurrentTarget
      : (typeof deps.applyResolvedContent?.readCurrentTarget === "function" ? deps.applyResolvedContent.readCurrentTarget : null);
    const items = [];
    for (const summary of Array.isArray(summaries) ? summaries : []) {
      try {
        const detail = await store.readCandidateDetail({ scopeId, candidateId: summary.candidateId, access });
        const view = conflictView(detail);
        if (detail.status !== "resolved" && readCurrentTarget !== null) {
          try {
            const liveTarget = await readCurrentTarget({ scopeId, kind: detail.kind, target: detail.target });
            if (liveTarget && typeof liveTarget === "object" && liveTarget.exists !== false) {
              const liveRev = liveTarget.revision ?? null;
              if (!revisionsMatch(liveRev, detail.currentRevision ?? null)) {
                const liveBody = typeof liveTarget.body === "string" ? liveTarget.body : view.current;
                items.push({
                  ...view,
                  current: liveBody,
                  currentRev: liveRev,
                  originalCurrent: view.current,
                  originalCurrentRev: view.currentRev,
                  changedSinceConflict: true,
                  sourceA: { label: "目前保存的内容", text: liveBody },
                });
                continue;
              }
            }
          } catch { /* 实时读取失败时回退冲突记录原样 */ }
        }
        items.push(view);
      } catch (error) {
        throw friendlyStoreError(error);
      }
    }
    return { ok: true, scopeId, conflicts: items, total: items.length };
  }

  // ------------------------------------------------------------------
  // 3) resolveConflict
  // ------------------------------------------------------------------
  async function refreshConflictView(store, scopeId, candidateId, access) {
    try {
      const detail = await store.readCandidateDetail({ scopeId, candidateId, access });
      return conflictView(detail);
    } catch {
      return null;
    }
  }

  function extractRawRevision(rev) {
    if (typeof rev !== "string" || !rev.startsWith("shiori-r1.")) return rev ?? null;
    const parts = rev.split(".");
    if (parts.length !== 3) return rev;
    try {
      const parsed = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      if (parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "sourceRevision")) {
        return parsed.sourceRevision ?? null;
      }
    } catch { /* 非法 token 按原串比对 */ }
    return rev;
  }

  function revisionsMatch(left, right) {
    const a = left ?? null;
    const b = right ?? null;
    if (a === b) return true;
    return extractRawRevision(a) === extractRawRevision(b);
  }

  async function resolveConflict(trustedContext, payload) {
    validatePanelV07Payload("resolveConflict", payload);
    const trusted = readTrustedEnvelope(trustedContext);
    const ctx = await requireAdmin(trusted);
    const scopeId = resolveScopeId(payload, ctx);
    const store = await getConflictStore();
    if (!store) throw panelError("UNAVAILABLE", "冲突记录暂时打不开，请稍后再试。");
    const access = adminAccess(ctx);
    let detail;
    try {
      detail = await store.readCandidateDetail({ scopeId, candidateId: payload.candidateId, access });
    } catch (error) {
      throw friendlyStoreError(error);
    }
    const storeResolution = payload.resolution === "manual-merge" ? "manual" : payload.resolution;
    let maxChars;
    if (typeof deps.maxCharsFor === "function") {
      try {
        const value = deps.maxCharsFor(detail.kind, detail);
        if (Number.isSafeInteger(value) && value > 0) maxChars = value;
      } catch { /* 长度上限不可用时交给核心默认值 */ }
    }
    const readCurrentTarget = typeof deps.readCurrentTarget === "function"
      ? deps.readCurrentTarget
      : (typeof deps.applyResolvedContent?.readCurrentTarget === "function" ? deps.applyResolvedContent.readCurrentTarget : null);
    const hasAppliedOp = typeof deps.hasAppliedOp === "function"
      ? deps.hasAppliedOp
      : (typeof deps.applyResolvedContent?.hasAppliedOp === "function" ? deps.applyResolvedContent.hasAppliedOp : null);

    // 已裁决候选：仅同 operationId 重放/冲突交给冲突库严格判定，其余立即返回 stale（避免重读最新磁盘误判）。
    if (detail.status === "resolved") {
      if (detail.resolutionOperationId !== payload.operationId) {
        return {
          ok: false,
          status: "stale",
          staleMessage: resolveStaleMessage("candidate-already-resolved"),
          latestCandidate: conflictView(detail),
        };
      }
      let replayResult;
      try {
        const useReviewedReplay = typeof detail.reviewedRevision === "string"
          && detail.reviewedRevision.length > 0
          && typeof detail.reviewedCurrent === "string"
          && revisionsMatch(detail.reviewedRevision, payload.expectedRev ?? null);
        replayResult = await store.resolveCandidate({
          scopeId,
          candidateId: payload.candidateId,
          resolution: storeResolution,
          ...(storeResolution === "manual" ? { manualBody: payload.manualBody } : {}),
          latestCurrent: useReviewedReplay ? detail.reviewedCurrent : detail.current,
          latestRevision: useReviewedReplay ? detail.reviewedRevision : (detail.currentRevision ?? null),
          ...(useReviewedReplay ? {
            reviewedRevision: detail.reviewedRevision,
            reviewedCurrent: detail.reviewedCurrent,
          } : {}),
          ...(maxChars !== undefined ? { maxChars } : {}),
          operationId: payload.operationId,
          actor: ctx.actor,
          access,
        });
      } catch (error) {
        const code = error && typeof error.code === "string" ? error.code : null;
        if (code === "OPERATION_CONFLICT") {
          throw panelError("OPERATION_CONFLICT", "这次操作先前已经提交过，但处理方式不同；请刷新页面后重新确认。");
        }
        throw friendlyStoreError(error);
      }
      const resolutionLabel = RESOLUTION_LABELS[payload.resolution] ?? null;
      return {
        ok: true,
        status: "resolved",
        candidateId: payload.candidateId,
        scopeId,
        resolution: payload.resolution,
        resolutionLabel,
        merged: replayResult.merged,
        resultRevision: replayResult.resultRevision ?? null,
        resolvedAt: replayResult.resolvedAt ?? null,
        frozen: replayResult.frozen === true,
        unfreeze: replayResult.unfreeze === true,
      };
    }

    // 提交前从真实磁盘目标重读正文与版本：
    // - 磁盘仍与原始冲突一致 → 正常校验 expectedRev === liveRev；
    // - 磁盘在冲突后已有新写入（如 A → C）→ 保留原始冲突审计，但按本次复核所见最新正文/版本比对：
    //   * 若客户端仍拿旧版 revA 提交 → 返回 stale 并带最新 C/revC；
    //   * 若客户端已刷新并拿 revC 确认且磁盘仍为 revC → 传 reviewedRevision/reviewedCurrent 允许安全结案；
    //   * 若确认前又写入 D（revD）→ expectedRev(revC) !== revD，继续拒绝并返回最新 D/revD。
    let liveTarget = null;
    let alreadyAppliedOnDisk = false;
    let reviewedAfterDrift = false;
    if (readCurrentTarget !== null) {
      try {
        liveTarget = await readCurrentTarget({ scopeId, kind: detail.kind, target: detail.target });
      } catch (error) {
        throw friendlyStoreError(error);
      }
      if (liveTarget !== null && typeof liveTarget === "object") {
        if (liveTarget.exists === false && ((detail.currentRevision ?? null) !== null || (payload.expectedRev ?? null) !== null)) {
          throw panelError("NOT_FOUND", "要处理的目标内容已不存在，冲突记录保持待处理，请刷新后核对。");
        }
        const liveRev = liveTarget.revision ?? null;
        const liveMatchesExpected = revisionsMatch(liveRev, payload.expectedRev ?? null);
        const liveMatchesOriginal = revisionsMatch(liveRev, detail.currentRevision ?? null);
        if (!liveMatchesExpected) {
          // 崩溃恢复：若正文已由同 operationId 成功落盘但在写裁决账本前中断，允许幂等续完。
          if (storeResolution !== "keep-current" && storeResolution !== "defer" && hasAppliedOp !== null) {
            let planned = null;
            try {
              planned = resolveCoreConflict({
                kind: detail.kind,
                base: detail.base,
                current: detail.current,
                proposed: detail.proposed,
                latestCurrent: detail.current,
                maxChars: maxChars ?? null,
                resolution: storeResolution,
                ...(storeResolution === "manual" ? { manualBody: payload.manualBody } : {}),
              });
            } catch { planned = null; }
            if (
              planned?.status === "resolved"
              && typeof planned.merged === "string"
              && liveTarget.body === planned.merged
              && await hasAppliedOp({ scopeId, kind: detail.kind, target: detail.target, operationId: payload.operationId })
            ) {
              alreadyAppliedOnDisk = true;
            }
          }
          if (!alreadyAppliedOnDisk) {
            const view = conflictView(detail);
            const liveBody = typeof liveTarget.body === "string" ? liveTarget.body : view.current;
            return {
              ok: false,
              status: "stale",
              staleMessage: "内容在你确认期间又有更新，已为你取回最新版本；请重新确认后再决定。",
              latestCandidate: {
                ...view,
                current: liveBody,
                currentRev: liveRev,
                originalCurrent: view.current,
                originalCurrentRev: view.currentRev,
                changedSinceConflict: !liveMatchesOriginal,
                sourceA: { label: "目前保存的内容", text: liveBody },
              },
            };
          }
        } else if (!liveMatchesOriginal) {
          if (payload.expectedRev === null || payload.expectedRev === undefined) {
            const view = conflictView(detail);
            const liveBody = typeof liveTarget.body === "string" ? liveTarget.body : view.current;
            return {
              ok: false,
              status: "stale",
              staleMessage: "内容在你确认期间又有更新，已为你取回最新版本；请重新确认后再决定。",
              latestCandidate: {
                ...view,
                current: liveBody,
                currentRev: liveRev,
                originalCurrent: view.current,
                originalCurrentRev: view.currentRev,
                changedSinceConflict: true,
                sourceA: { label: "目前保存的内容", text: liveBody },
              },
            };
          }
          reviewedAfterDrift = true;
        }
      }
    } else if (!revisionsMatch(detail.currentRevision ?? null, payload.expectedRev ?? null)) {
      return {
        ok: false,
        status: "stale",
        staleMessage: "内容在你确认期间又有更新，已为你取回最新版本；请重新确认后再决定。",
        latestCandidate: conflictView(detail),
      };
    }

    const shouldApplyWrite = typeof deps.applyResolvedContent === "function"
      && storeResolution !== "keep-current"
      && storeResolution !== "defer";
    const applyWrite = shouldApplyWrite
      ? async (mergedText, meta) => {
          if (alreadyAppliedOnDisk) {
            return { resultRevision: liveTarget?.rawRevision ?? liveTarget?.revision ?? null };
          }
          return deps.applyResolvedContent({
            scopeId,
            kind: detail.kind,
            target: detail.target,
            merged: mergedText,
            resolution: payload.resolution,
            operationId: payload.operationId,
            expectedRevision: liveTarget ? (liveTarget.commitRevision ?? null) : (detail.currentRevision ?? null),
            liveTarget,
            detail,
            meta,
          });
        }
      : undefined;

    let result;
    try {
      const resolvedLatestCurrent = alreadyAppliedOnDisk
        ? detail.current
        : (liveTarget && typeof liveTarget.body === "string" ? liveTarget.body : detail.current);
      const resolvedLatestRev = alreadyAppliedOnDisk
        ? (detail.currentRevision ?? null)
        : (liveTarget ? (liveTarget.revision ?? null) : (detail.currentRevision ?? null));
      result = await store.resolveCandidate({
        scopeId,
        candidateId: payload.candidateId,
        resolution: storeResolution,
        ...(storeResolution === "manual" ? { manualBody: payload.manualBody } : {}),
        latestCurrent: resolvedLatestCurrent,
        latestRevision: resolvedLatestRev,
        ...(reviewedAfterDrift && resolvedLatestRev !== null ? {
          reviewedRevision: resolvedLatestRev,
          reviewedCurrent: resolvedLatestCurrent,
        } : {}),
        ...(maxChars !== undefined ? { maxChars } : {}),
        ...(applyWrite ? { applyWrite } : {}),
        operationId: payload.operationId,
        actor: ctx.actor,
        access,
      });
    } catch (error) {
      const code = error && typeof error.code === "string" ? error.code : null;
      const reason = error?.details?.reason ?? null;
      if (code === "INVALID_STATE" && reason === "candidate-already-resolved") {
        const latest = await refreshConflictView(store, scopeId, payload.candidateId, access);
        return { ok: false, status: "stale", staleMessage: resolveStaleMessage(reason), latestCandidate: latest };
      }
      if (code === "REVISION_CONFLICT" || (code === "INVALID_STATE" && reason === "revision-mismatch")) {
        let latest = await refreshConflictView(store, scopeId, payload.candidateId, access);
        if (latest && readCurrentTarget !== null) {
          try {
            const fresh = await readCurrentTarget({ scopeId, kind: detail.kind, target: detail.target });
            if (fresh && fresh.exists !== false) {
              latest = {
                ...latest,
                current: typeof fresh.body === "string" ? fresh.body : latest.current,
                currentRev: fresh.revision ?? latest.currentRev,
                sourceA: { label: "目前保存的内容", text: typeof fresh.body === "string" ? fresh.body : latest.current },
              };
            }
          } catch { /* 刷新最新磁盘内容失败时保留冲突库快照 */ }
        }
        return { ok: false, status: "stale", staleMessage: resolveStaleMessage(reason), latestCandidate: latest };
      }
      if (code === "OPERATION_CONFLICT") {
        throw panelError("OPERATION_CONFLICT", "这次操作先前已经提交过，但处理方式不同；请刷新页面后重新确认。");
      }
      throw friendlyStoreError(error);
    }
    const resolutionLabel = RESOLUTION_LABELS[payload.resolution] ?? null;
    if (result && result.status === "resolved") {
      return {
        ok: true,
        status: "resolved",
        candidateId: payload.candidateId,
        scopeId,
        resolution: payload.resolution,
        resolutionLabel,
        merged: result.merged,
        resultRevision: result.resultRevision ?? null,
        resolvedAt: result.resolvedAt ?? null,
        frozen: result.frozen === true,
        unfreeze: result.unfreeze === true,
      };
    }
    if (result && result.status === "deferred") {
      return {
        ok: true,
        status: "deferred",
        candidateId: payload.candidateId,
        scopeId,
        resolution: "defer",
        resolutionLabel,
        deferredAt: result.deferredAt ?? null,
        frozen: result.frozen === true,
        unfreeze: false,
      };
    }
    if (result && result.status === "stale") {
      if (storeResolution === "reject-both" && (result.reason === "missing-base" || result.reason === "ambiguous-alignment")) {
        throw panelError(
          "UNSUPPORTED",
          "这条冲突缺少共同基准或段落结构已重排，无法自动选择「两边都不用」，请改用「保留当前」或「自己合并修改」。",
          { reason: result.reason },
        );
      }
      const latest = await refreshConflictView(store, scopeId, payload.candidateId, access);
      return {
        ok: false,
        status: "stale",
        staleMessage: "内容在你确认期间又有更新，已为你取回最新版本；请重新确认后再决定。",
        latestCandidate: latest,
      };
    }
    if (result && result.status === "budget-exceeded") {
      return {
        ok: false,
        status: "too-long",
        code: "BUDGET_EXCEEDED",
        staleMessage: "处理后的内容超出了长度限制，请改用其他方式，或手动精简后再试。",
      };
    }
    throw panelError("INTERNAL", "处理时遇到问题，请刷新页面后再试。");
  }

  // ------------------------------------------------------------------
  // 4) getSharingOverview / 5) updateSharingAccess
  // ------------------------------------------------------------------
  function canonicalWorkspace(workspacePath) {
    if (typeof workspacePath !== "string" || workspacePath.length === 0) return null;
    try { return normalizeWorkspacePath(workspacePath); } catch { return null; }
  }

  async function listKnownPersonaIds(extraIds) {
    const out = new Set();
    const add = (id) => { if (typeof id === "string" && id.length > 0) out.add(id); };
    for (const id of extraIds ?? []) add(id);
    try {
      if (typeof deps.listPersonaIds === "function") {
        for (const id of await deps.listPersonaIds()) add(id);
      } else if (typeof deps.getPersonaIds === "function") {
        for (const id of await deps.getPersonaIds()) add(id);
      } else if (typeof deps.dataRoot === "string" && deps.dataRoot.length > 0) {
        const names = await fs.readdir(path.join(deps.dataRoot, "persona"));
        for (const name of names) {
          if (typeof name === "string" && name.endsWith(".md")) add(name.slice(0, -3));
        }
      }
    } catch { /* 目录不存在或无读取权限时只保留已授权/已配置的人设 */ }
    return [...out].sort();
  }

  async function buildSharingOverview(ctx, workspacePathInput) {
    const store = await resolveBindingStore();
    if (!store) throw panelError("UNAVAILABLE", "共享授权资料暂时不可用，请稍后再试。");
    const workspaceCanonical = canonicalWorkspace(workspacePathInput);
    const workspaceKind = workspaceCanonical ? "single" : "none";
    const canonicalPaths = workspaceCanonical ? [workspaceCanonical] : [];
    let grants;
    let defaultsDsh;
    let defaultsAnti;
    try {
      grants = await store.listGrants();
      defaultsDsh = await store.getDefaults("dsh");
      defaultsAnti = await store.getDefaults("antigravity");
    } catch (error) {
      throw friendlyStoreError(error);
    }
    const grantMap = grants && typeof grants === "object" ? grants : {};
    const hasExplicitGrants = Object.keys(grantMap).length > 0;
    const defaultDshPersonas = (defaultsDsh?.workspaces ?? []).map((w) => w?.personaId).filter(Boolean);
    const defaultAntiPersonas = (defaultsAnti?.workspaces ?? []).map((w) => w?.personaId).filter(Boolean);
    const ids = await listKnownPersonaIds([
      ...Object.keys(grantMap),
      defaultsDsh?.globalDefault, defaultsAnti?.globalDefault,
      ...defaultDshPersonas, ...defaultAntiPersonas,
    ]);
    const describeForHost = (grant, host) => {
      const check = evaluateGrantForContext(grant, { host, canonicalPaths, workspaceKind });
      return {
        granted: check.allowed === true,
        hostAllowed: grant?.granted === true && (grant.hosts === null || grant.hosts === undefined || (Array.isArray(grant.hosts) && grant.hosts.includes(host))),
        workspaceAllowed: check.allowed === true,
        status: check.allowed === true ? "已共享" : (grant?.granted === true ? "当前宿主或工作区受限" : "未共享"),
        reason: check.reason ?? null,
      };
    };
    const findWorkspaceDefault = (defaults, personaId) => {
      if (!workspaceCanonical) return false;
      return (defaults?.workspaces ?? []).some((w) => w?.canonicalPath === workspaceCanonical && w?.personaId === personaId);
    };
    const personas = ids.map((personaId) => {
      const explicitGrant = Object.prototype.hasOwnProperty.call(grantMap, personaId) ? grantMap[personaId] : null;
      const grant = explicitGrant ?? { granted: false, epoch: 0, hosts: null, workspaces: null, revokedWorkspaces: [], updatedAt: null, updatedBy: null };
      const localDshCompat = !hasExplicitGrants && personaId !== "global";
      const dshDesc = localDshCompat
        ? { granted: true, hostAllowed: true, workspaceAllowed: true, status: "已共享", reason: null }
        : describeForHost(grant, "dsh");
      const agDesc = localDshCompat
        ? { granted: false, hostAllowed: false, workspaceAllowed: false, status: "未共享", reason: "not-granted" }
        : describeForHost(grant, "antigravity");
      return {
        personaId,
        name: personaId,
        granted: localDshCompat ? true : grant.granted === true,
        explicitGrant: Boolean(explicitGrant),
        dsh: dshDesc,
        antigravity: agDesc,
        isGlobalFallback: {
          dsh: defaultsDsh?.globalDefault === personaId,
          antigravity: defaultsAnti?.globalDefault === personaId,
        },
        isWorkspaceDefault: {
          dsh: findWorkspaceDefault(defaultsDsh, personaId),
          antigravity: findWorkspaceDefault(defaultsAnti, personaId),
        },
        updatedAt: grant.updatedAt ?? null,
        updatedBy: grant.updatedBy ?? null,
      };
    });
    const activeDshWorkspace = workspaceCanonical
      ? (defaultsDsh?.workspaces ?? []).find((w) => w?.canonicalPath === workspaceCanonical)?.personaId ?? null
      : null;
    const activeAntiWorkspace = workspaceCanonical
      ? (defaultsAnti?.workspaces ?? []).find((w) => w?.canonicalPath === workspaceCanonical)?.personaId ?? null
      : null;
    return {
      ok: true,
      scopeId: ctx.scopeId ?? null,
      workspacePath: workspaceCanonical,
      authGen: await computeAuthGen(),
      personas,
      globalFallbackPersona: {
        dsh: defaultsDsh?.globalDefault ?? null,
        antigravity: defaultsAnti?.globalDefault ?? null,
      },
      workspaceDefaults: { dsh: activeDshWorkspace, antigravity: activeAntiWorkspace },
      defaults: { dsh: defaultsDsh, antigravity: defaultsAnti },
      hosts: [...HOSTS],
    };
  }

  async function getSharingOverview(trustedContext, payload) {
    validatePanelV07Payload("getSharingOverview", payload);
    const trusted = readTrustedEnvelope(trustedContext);
    const ctx = await requireAdmin(trusted);
    return buildSharingOverview(ctx, payload.workspacePath ?? trusted.workspacePath ?? null);
  }

  async function updateSharingAccess(trustedContext, payload) {
    validatePanelV07Payload("updateSharingAccess", payload);
    const trusted = readTrustedEnvelope(trustedContext);
    const ctx = await requireAdmin(trusted);
    const store = await resolveBindingStore();
    if (!store) throw panelError("UNAVAILABLE", "共享授权资料暂时不可用，请稍后再试。");
    const actorId = ctx.actor;
    try {
      if (payload.action === "onboarding-share") {
        const requestedHosts = Array.isArray(payload.hosts) && payload.hosts.length > 0 ? [...new Set(payload.hosts)] : [...HOSTS];
        const localIds = await listKnownPersonaIds([]);
        if (typeof store.mutateGrantsAtomic === "function") {
          await store.mutateGrantsAtomic({
            seedLocalPersonas: localIds,
            seedHost: "dsh",
            operations: [{
              op: "onboarding-share",
              personaIds: payload.personaIds,
              hosts: requestedHosts,
            }],
            actorId,
          });
        } else {
          const existingGrants = await store.listGrants();
          const wasEmpty = !existingGrants || Object.keys(existingGrants).length === 0;
          const targetSet = new Set(payload.personaIds);
          if (wasEmpty) {
            for (const localId of localIds) {
              if (localId === "global") continue;
              if (targetSet.has(localId) && requestedHosts.includes("dsh")) continue;
              await store.setGrant({ personaId: localId, granted: true, hosts: ["dsh"], workspaces: null, actorId });
            }
          }
          for (const personaId of payload.personaIds) {
            const prev = typeof store.getGrant === "function"
              ? await store.getGrant(personaId)
              : (existingGrants && Object.prototype.hasOwnProperty.call(existingGrants, personaId) ? existingGrants[personaId] : null);
            let addHosts = requestedHosts;
            if (prev !== null && Array.isArray(prev.hosts) && !prev.hosts.includes("dsh") && requestedHosts.includes("antigravity")) {
              addHosts = requestedHosts.filter((h) => h !== "dsh");
            }
            if (addHosts.length === 0) addHosts = requestedHosts;
            if (typeof store.patchGrant === "function") {
              await store.patchGrant({ personaId, addHosts, actorId });
            } else {
              await store.setGrant({ personaId, granted: true, hosts: addHosts, preserveWorkspaces: true, actorId });
            }
          }
        }
      } else if (payload.action === "toggle-grant") {
        const localIds = await listKnownPersonaIds([]);
        if (typeof store.mutateGrantsAtomic === "function") {
          const operations = [];
          if (payload.granted === true) {
            const hasHosts = Array.isArray(payload.hosts) && payload.hosts.length > 0;
            const hasWorkspaces = Array.isArray(payload.workspaces) && payload.workspaces.length > 0;
            if (payload.workspaces === undefined) {
              if (hasHosts) {
                operations.push({
                  op: "patch",
                  personaId: payload.personaId,
                  addHosts: payload.hosts,
                });
              } else {
                operations.push({
                  op: "set",
                  personaId: payload.personaId,
                  granted: true,
                  preserveWorkspaces: true,
                });
              }
            } else if (hasWorkspaces) {
              operations.push({
                op: "patch",
                personaId: payload.personaId,
                ...(hasHosts ? { addHosts: payload.hosts } : {}),
                setWorkspaces: payload.workspaces,
              });
            } else if (payload.workspaces === null && hasHosts) {
              operations.push({
                op: "patch",
                personaId: payload.personaId,
                addHosts: payload.hosts,
                clearWorkspaces: true,
              });
            } else {
              operations.push({
                op: "set",
                personaId: payload.personaId,
                granted: true,
                ...(hasHosts ? { hosts: payload.hosts } : {}),
                workspaces: payload.workspaces,
              });
            }
          } else if (Array.isArray(payload.workspaces) && payload.workspaces.length > 0) {
            for (const ws of payload.workspaces) {
              operations.push({
                op: "revoke",
                personaId: payload.personaId,
                workspacePath: ws,
              });
            }
          } else if (Array.isArray(payload.hosts) && payload.hosts.length > 0) {
            const seedLocal = payload.hosts.length === 1 && payload.hosts[0] === "antigravity" ? "dsh" : null;
            for (const host of payload.hosts) {
              operations.push({
                op: "revoke",
                personaId: payload.personaId,
                host,
                ...(seedLocal ? { seedLocalHostIfAbsent: seedLocal } : {}),
              });
            }
          } else {
            operations.push({
              op: "revoke",
              personaId: payload.personaId,
            });
          }
          await store.mutateGrantsAtomic({
            seedLocalPersonas: localIds,
            seedHost: "dsh",
            operations,
            actorId,
          });
        } else {
          const existingGrants = await store.listGrants();
          const wasEmpty = !existingGrants || Object.keys(existingGrants).length === 0;
          if (wasEmpty) {
            for (const localId of localIds) {
              if (localId === "global") continue;
              await store.setGrant({ personaId: localId, granted: true, hosts: ["dsh"], workspaces: null, actorId });
            }
          }
          if (payload.granted === true) {
            const hasHosts = Array.isArray(payload.hosts) && payload.hosts.length > 0;
            const hasWorkspaces = Array.isArray(payload.workspaces) && payload.workspaces.length > 0;
            if (payload.workspaces === undefined) {
              if (hasHosts && typeof store.patchGrant === "function") {
                await store.patchGrant({
                  personaId: payload.personaId,
                  addHosts: payload.hosts,
                  actorId,
                });
              } else {
                const grantPatch = {
                  personaId: payload.personaId,
                  granted: true,
                  preserveWorkspaces: true,
                  actorId,
                };
                if (hasHosts) grantPatch.hosts = payload.hosts;
                await store.setGrant(grantPatch);
              }
            } else if (hasWorkspaces && typeof store.patchGrant === "function") {
              await store.patchGrant({
                personaId: payload.personaId,
                ...(hasHosts ? { addHosts: payload.hosts } : {}),
                setWorkspaces: payload.workspaces,
                actorId,
              });
            } else if (payload.workspaces === null && hasHosts && typeof store.patchGrant === "function") {
              await store.patchGrant({
                personaId: payload.personaId,
                addHosts: payload.hosts,
                clearWorkspaces: true,
                actorId,
              });
            } else {
              const grantPatch = {
                personaId: payload.personaId,
                granted: true,
                workspaces: payload.workspaces,
                actorId,
              };
              if (hasHosts) grantPatch.hosts = payload.hosts;
              await store.setGrant(grantPatch);
            }
          } else if (Array.isArray(payload.workspaces) && payload.workspaces.length > 0) {
            for (const ws of payload.workspaces) {
              await store.revokeGrant({ personaId: payload.personaId, workspacePath: ws, actorId });
            }
          } else if (Array.isArray(payload.hosts) && payload.hosts.length > 0) {
            const seedLocal = payload.hosts.length === 1 && payload.hosts[0] === "antigravity" ? "dsh" : null;
            for (const host of payload.hosts) {
              await store.revokeGrant({
                personaId: payload.personaId,
                host,
                ...(seedLocal ? { seedLocalHostIfAbsent: seedLocal } : {}),
                actorId,
              });
            }
          } else {
            await store.revokeGrant({ personaId: payload.personaId, actorId });
          }
        }
      } else if (payload.action === "set-default") {
        const workspacePath = payload.workspacePath;
        if (typeof workspacePath === "string" && workspacePath.length > 0) {
          if (payload.personaId === null) {
            await store.setWorkspaceDefault({ host: payload.host, workspacePath, remove: true, actorId });
          } else {
            await store.setWorkspaceDefault({ host: payload.host, workspacePath, personaId: payload.personaId, actorId });
          }
        } else {
          await store.setGlobalDefault({ host: payload.host, personaId: payload.personaId, actorId });
        }
      }
    } catch (error) {
      throw friendlyStoreError(error);
    }
    const overview = await buildSharingOverview(ctx, payload.action === "set-default" && typeof payload.workspacePath === "string"
      ? payload.workspacePath : (payload.workspacePath ?? trusted.workspacePath ?? null));
    return {
      ok: true,
      action: payload.action,
      authGen: overview.authGen,
      overview,
    };
  }

  // ------------------------------------------------------------------
  // 6) mutateSparkLink
  // ------------------------------------------------------------------
  function stackFor(scopeId) {
    if (!undoStacks.has(scopeId)) undoStacks.set(scopeId, []);
    return undoStacks.get(scopeId);
  }

  function assertLinkCard(card, id) {
    if (!card) throw panelError("NOT_FOUND", "所选卡片不存在或已被删除，请刷新页面后重试。");
    if (card.state !== undefined && card.state !== "active") {
      throw panelError("INVALID_STATE", "所选卡片已不在可用状态，不能调整连接。");
    }
    void id;
  }

  async function sparkGraphOrNull(store) {
    try {
      if (typeof store.graph === "function") return await store.graph();
      return null;
    } catch {
      return null;
    }
  }

  async function mutateSparkLink(trustedContext, payload) {
    validatePanelV07Payload("mutateSparkLink", payload);
    const trusted = readTrustedEnvelope(trustedContext);
    const ctx = await requireAdmin(trusted, {
      enforceLiveGrantWithoutPolicy: true,
      targetScopeId: payload.scopeId ?? null,
    });
    const scopeId = resolveScopeId(payload, ctx);
    const store = await getSparkStore(scopeId);
    if (!store) throw panelError("UNAVAILABLE", "卡片资料暂时打不开，请稍后再试。");
    if (payload.action === "undo") {
      const stack = stackFor(scopeId);
      const entry = stack.find((item) => item.token === payload.undoToken && item.used !== true);
      if (!entry) throw panelError("INVALID_STATE", "这一步操作已经撤销过，或撤销记录已失效。");
      const reverseAction = entry.action === "link" ? "unlink" : "link";
      let result;
      try {
        result = await store[reverseAction](entry.fromId, {
          target: entry.toId,
          rel: entry.rel,
          operationId: `undo-${entry.token}`,
        });
      } catch (error) {
        throw friendlyStoreError(error);
      }
      entry.used = true;
      return {
        ok: true,
        scopeId,
        action: "undo",
        undone: { action: entry.action, fromId: entry.fromId, toId: entry.toId, rel: entry.rel },
        changed: result?.changed === true,
        undoToken: null,
        graph: await sparkGraphOrNull(store),
      };
    }
    if (payload.fromId === payload.toId) {
      throw panelError("INVALID_INPUT", "不能把一张卡片连接到它自己。");
    }
    const rel = payload.rel ?? "related";
    const opKey = `${scopeId}:${payload.operationId}`;
    const fingerprint = JSON.stringify({
      action: payload.action, fromId: payload.fromId, toId: payload.toId, rel, expectedRevision: payload.expectedRevision ?? null,
    });
    const prior = linkOperations.get(opKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw panelError("OPERATION_CONFLICT", "这次操作先前已经提交过，但内容不同；请刷新页面后重新确认。");
      }
      return { ...prior.result };
    }
    let fromCard;
    let toCard;
    try {
      fromCard = await store.read(payload.fromId);
      toCard = await store.read(payload.toId);
    } catch (error) {
      throw friendlyStoreError(error);
    }
    assertLinkCard(fromCard, payload.fromId);
    assertLinkCard(toCard, payload.toId);
    let result;
    try {
      result = await store[payload.action](payload.fromId, {
        target: payload.toId,
        rel,
        ...(payload.expectedRevision !== undefined ? { expectedRevision: payload.expectedRevision } : {}),
        operationId: payload.operationId,
      });
    } catch (error) {
      throw friendlyStoreError(error);
    }
    const changed = result?.changed === true;
    let undoToken = null;
    if (changed) {
      undoSeq += 1;
      undoToken = `undo-${undoSeq}-${Date.now().toString(36)}`;
      stackFor(scopeId).push({ token: undoToken, action: payload.action, fromId: payload.fromId, toId: payload.toId, rel, used: false });
      if (stackFor(scopeId).length > 50) stackFor(scopeId).shift();
    }
    const out = {
      ok: true,
      scopeId,
      action: payload.action,
      fromId: payload.fromId,
      toId: payload.toId,
      rel,
      changed,
      undoToken,
      canUndo: undoToken !== null,
      card: result?.card ?? null,
      graph: await sparkGraphOrNull(store),
    };
    linkOperations.set(opKey, { fingerprint, result: out });
    return { ...out };
  }

  // ------------------------------------------------------------------
  // 7) getRecallDiagnostics
  // ------------------------------------------------------------------
  function recordTimeMs(record) {
    if (!record || typeof record !== "object") return null;
    if (typeof record.at === "number" && Number.isFinite(record.at)) return record.at;
    if (typeof record.at === "string") {
      const ms = Date.parse(record.at);
      return Number.isFinite(ms) ? ms : null;
    }
    return null;
  }

  function sanitizeRecallRecord(record) {
    return {
      version: record?.version ?? null,
      at: record?.at ?? null,
      scopeId: record?.scopeId ?? null,
      literalHits: Array.isArray(record?.literalHits) ? [...record.literalHits] : [],
      semanticTopScore: typeof record?.semanticTopScore === "number" ? record.semanticTopScore : null,
      semanticBuckets: record?.semanticBuckets ?? null,
      deliveredIds: Array.isArray(record?.deliveredIds) ? [...record.deliveredIds] : [],
      rejectReasons: record?.rejectReasons ?? null,
    };
  }

  function defaultSemanticConfig() {
    if (typeof deps.getSemanticConfig === "function") {
      try { return deps.getSemanticConfig(); } catch { return null; }
    }
    if (isPlainObject(deps.settings?.semantic)) return deps.settings.semantic;
    return null;
  }

  // evaluateModelSwitch 接受扁平的嵌入模型配置；宿主设置里是 { provider, local:{...} }，
  // 这里统一抽出本地嵌入参数（也兼容调用方直接给扁平配置），缺失关键字段时返回 null。
  function toEmbeddingSwitchConfig(config) {
    if (!isPlainObject(config)) return null;
    const source = isPlainObject(config.local) ? config.local : config;
    if (typeof source.model !== "string" || source.model.trim().length === 0) return null;
    if (!Number.isSafeInteger(source.dims) || source.dims <= 0) return null;
    return {
      model: source.model,
      dims: source.dims,
      dtype: source.dtype ?? "fp32",
      pooling: source.pooling ?? "mean",
      normalize: source.normalize ?? true,
    };
  }

  async function getRecallDiagnostics(trustedContext, payload) {
    validatePanelV07Payload("getRecallDiagnostics", payload);
    const trusted = readTrustedEnvelope(trustedContext);
    const ctx = await requireAdmin(trusted, {
      enforceLiveGrantWithoutPolicy: true,
      targetScopeId: payload.scopeId ?? null,
    });
    const scopeId = resolveScopeId(payload, ctx);
    const days = payload.days ?? 7;
    const page = payload.page ?? 1;
    const pageSize = payload.pageSize ?? 10;
    const nowMs = Date.parse(nowIso());
    let checkup = null;
    const readCheckup = deps.readRecallDiagnostics ?? deps.getRecallDiagnostics;
    if (typeof readCheckup === "function") {
      try {
        checkup = await readCheckup({ scopeId, days, now: deps.now instanceof Date ? deps.now : new Date(nowMs) });
      } catch (error) {
        checkup = { error: error instanceof Error ? error.message : String(error) };
      }
    }
    let records = [];
    const readRecords = deps.getRecallRecords ?? deps.readRecallRecords;
    if (typeof readRecords === "function") {
      try {
        const raw = await readRecords({ scopeId, days });
        records = Array.isArray(raw) ? raw : [];
      } catch {
        records = [];
      }
    }
    const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000;
    const windowed = records
      .filter((record) => {
        const ms = recordTimeMs(record);
        return ms !== null && ms >= cutoffMs && ms <= nowMs + 60_000;
      })
      .sort((a, b) => (recordTimeMs(b) ?? 0) - (recordTimeMs(a) ?? 0));
    let stats = null;
    if (typeof deps.getRecallStats === "function") {
      try { stats = await deps.getRecallStats({ scopeId, days }); } catch { stats = null; }
    }
    if (!stats || typeof stats !== "object") stats = {};
    const totalRounds = Number.isFinite(stats.totalRounds) ? stats.totalRounds
      : (Number.isFinite(checkup?.rounds) ? checkup.rounds : windowed.length);
    const deliveredRounds = Number.isFinite(stats.deliveredRounds) ? stats.deliveredRounds
      : windowed.filter((r) => Array.isArray(r?.deliveredIds) && r.deliveredIds.length > 0).length;
    const keywordFallbackRounds = Number.isFinite(stats.keywordFallbackRounds) ? stats.keywordFallbackRounds : 0;
    const unconfirmedRounds = Number.isFinite(stats.unconfirmedRounds) ? stats.unconfirmedRounds : 0;
    const start = (page - 1) * pageSize;
    const items = windowed.slice(start, start + pageSize).map(sanitizeRecallRecord);
    let semanticStatus = null;
    if (typeof deps.getSemanticStatus === "function") {
      try { semanticStatus = await deps.getSemanticStatus(scopeId); } catch { semanticStatus = { error: true }; }
    }
    const currentSemanticRaw = defaultSemanticConfig();
    const nextSemanticRaw = payload.nextSemanticConfig ?? currentSemanticRaw;
    const currentSemantic = toEmbeddingSwitchConfig(currentSemanticRaw);
    const nextSemantic = toEmbeddingSwitchConfig(nextSemanticRaw);
    let modelSwitch = null;
    if (currentSemantic && nextSemantic) {
      try { modelSwitch = evaluateModelSwitch(currentSemantic, nextSemantic); } catch { modelSwitch = null; }
    }
    return {
      ok: true,
      scopeId,
      days,
      totalRounds,
      deliveredRounds,
      keywordFallbackRounds,
      unconfirmedRounds,
      neverTriggered: Array.isArray(checkup?.neverDelivered) ? checkup.neverDelivered : [],
      highFrequencyLowUse: Array.isArray(checkup?.highDeliveryLowUsage) ? checkup.highDeliveryLowUsage : [],
      coverage: Array.isArray(checkup?.coverage) ? checkup.coverage : [],
      window: checkup?.window ?? { from: new Date(cutoffMs).toISOString(), to: new Date(nowMs).toISOString() },
      recentRecords: { items, page, pageSize, total: windowed.length, hasMore: start + pageSize < windowed.length },
      semantic: semanticStatus ?? { enabled: false },
      modelSwitch,
      generatedAt: new Date(nowMs).toISOString(),
    };
  }

  return Object.freeze({
    getPanelContext,
    listConflicts,
    resolveConflict,
    getSharingOverview,
    updateSharingAccess,
    mutateSparkLink,
    getRecallDiagnostics,
    methods: PANEL_V07_METHODS,
  });
}

export default createPanelV07Service;

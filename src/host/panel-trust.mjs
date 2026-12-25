// Shiori 0.7 · T27 可信管理身份守门、五类入口鉴权与宿主能力投影。
// 纯函数模块：不读写文件、不持有状态，便于 host 与 plugin 两侧复用。

export const PANEL_ENTRY_KINDS = Object.freeze([
  "full-page",
  "session-sidebar",
  "model-tool",
  "historical-receipt",
  "dsh-admin",
]);

export const FORBIDDEN_MODEL_ADMIN_ACTIONS = Object.freeze([
  "grant",
  "revoke",
  "resolve-persona-conflict",
  "export-library",
  "cross-card-manage",
  "destroy-data",
]);

const ENTRY_SET = new Set(PANEL_ENTRY_KINDS);
const VALID_HOSTS = new Set(["dsh", "antigravity"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function proofIsValid(proof) {
  if (proof === true) return true;
  if (!isPlainObject(proof)) return false;
  return proof.ok === true || proof.verified === true;
}

function sanitizeReceiptSnapshot(snapshot) {
  if (!isPlainObject(snapshot)) return null;
  const generatedAt = typeof snapshot.generatedAt === "string" && snapshot.generatedAt.length > 0
    ? snapshot.generatedAt : null;
  const statusAtGeneration = typeof snapshot.statusAtGeneration === "string" && snapshot.statusAtGeneration.length > 0
    ? snapshot.statusAtGeneration : (typeof snapshot.statusAtGeneration === "boolean" ? snapshot.statusAtGeneration : null);
  return Object.freeze({ generatedAt, statusAtGeneration });
}

function result(fields) {
  const currentAccess = fields.currentAccess === true;
  return Object.freeze({
    allowed: fields.allowed === true,
    code: fields.code,
    message: fields.message,
    entry: fields.entry ?? null,
    host: fields.host ?? null,
    publicOnly: fields.publicOnly === true,
    trustedAdmin: fields.trustedAdmin === true,
    currentAccess,
    grantsCurrentAccess: currentAccess,
    restrictions: Object.freeze([...(fields.restrictions ?? [])]),
    ...(fields.forbiddenActions ? { forbiddenActions: Object.freeze([...fields.forbiddenActions]) } : {}),
    ...(Object.prototype.hasOwnProperty.call(fields, "receiptSnapshot") ? { receiptSnapshot: fields.receiptSnapshot } : {}),
  });
}

/**
 * 入口可信判定：页面/侧栏永远只拿公开权限；模型工具与管理动作硬隔离；
 * 历史回单只还原生成时快照；DSH 管理入口才可能拿到 trustedAdmin。
 * 未知入口或未知宿主一律 fail-closed。
 */
export function evaluatePanelTrust(options = {}) {
  const {
    entry = null,
    host = null,
    principal = null,
    sessionId = null,
    workspacePath = null,
    authGen = null,
    expectedAuthGen = null,
    expectedAuthGenInvalid = false,
    revoked = false,
    verifiedAdminProof = null,
    receiptSnapshot = null,
  } = isPlainObject(options) ? options : {};
  if (typeof entry !== "string" || !ENTRY_SET.has(entry)) {
    return result({
      allowed: false,
      code: "UNKNOWN_ENTRY",
      message: "无法确认这个入口的权限，已按限制模式处理。",
      entry: typeof entry === "string" ? entry : null,
      host: typeof host === "string" ? host : null,
      publicOnly: true,
      restrictions: ["入口无法验证，只保留最基本的公开能力。"],
    });
  }
  if (typeof host !== "string" || !VALID_HOSTS.has(host)) {
    return result({
      allowed: false,
      code: "UNKNOWN_HOST",
      message: "无法确认当前应用，已关闭私人内容与管理功能。",
      entry,
      host: typeof host === "string" ? host : null,
      publicOnly: true,
      restrictions: ["当前应用无法识别，所有私人内容与管理能力均已关闭。"],
    });
  }

  // 非法或显式标记为不可核对的代次一律按过期处理（fail-closed），
  // 不静默回落为 null 而跳过新鲜度校验。
  const expectedProvided = expectedAuthGen !== null && expectedAuthGen !== undefined;
  const expectedInvalid = expectedAuthGenInvalid === true
    || (expectedProvided && (!Number.isSafeInteger(expectedAuthGen) || expectedAuthGen < 0));
  if (expectedInvalid) {
    return result({
      allowed: false,
      code: "AUTH_STALE",
      message: "页面上的授权状态无法确认，请刷新后按最新设置继续。",
      entry,
      host,
      publicOnly: true,
      restrictions: ["页面记录的授权状态无法核对，已按过期处理并关闭管理能力。"],
    });
  }

  if (entry === "model-tool") {
    return result({
      allowed: false,
      code: "FORBIDDEN",
      message: "模型工具不能代替用户管理授权、裁决冲突或删除数据。",
      entry,
      host,
      publicOnly: true,
      forbiddenActions: FORBIDDEN_MODEL_ADMIN_ACTIONS,
      restrictions: [
        "模型只能处理当前对话内容，不能授予权限、撤销授权、裁决人设冲突、导出资料库或删除数据。",
      ],
    });
  }

  if (entry === "historical-receipt") {
    return result({
      allowed: true,
      code: "HISTORICAL_RECEIPT",
      message: "这是生成当时留下的只读回执，不代表当前权限；要处理现在的内容请重新打开当前页面。",
      entry,
      host,
      publicOnly: false,
      trustedAdmin: false,
      currentAccess: false,
      receiptSnapshot: sanitizeReceiptSnapshot(receiptSnapshot),
      restrictions: [
        "历史回执仅供查看，不会授予当前访问权限，也不能用来管理授权或裁决冲突。",
      ],
    });
  }

  if (entry === "full-page" || entry === "session-sidebar") {
    const isSidebar = entry === "session-sidebar";
    return result({
      allowed: true,
      code: "PUBLIC_ONLY",
      message: isSidebar
        ? "会话侧栏可查看公开内容；即使当前带有会话信息，也不会因此获得私人管理权限。"
        : "完整页面默认可查看公开内容；私人内容与管理功能需在 DSH 登录后使用。",
      entry,
      host,
      publicOnly: true,
      trustedAdmin: false,
      currentAccess: false,
      restrictions: [
        isSidebar
          ? "侧栏入口不授予私人内容、授权管理或人设裁决权限。"
          : "页面默认只显示公开内容，不会接触私人人设、专题资料、冲突正文或授权管理。",
      ],
    });
  }

  // entry === "dsh-admin"
  const owner = isPlainObject(principal) && principal.kind === "owner";
  const proofOk = proofIsValid(verifiedAdminProof);
  if (!owner && !proofOk) {
    return result({
      allowed: false,
      code: "ADMIN_PROOF_REQUIRED",
      message: "只有拥有本机管理权限的用户才能管理分享授权或裁决人设冲突。",
      entry,
      host,
      publicOnly: true,
      restrictions: ["管理入口未通过 DSH 本机管理身份校验，已关闭管理能力。"],
    });
  }
  if (host !== "dsh") {
    return result({
      allowed: false,
      code: "HOST_RESTRICTED",
      message: "授权管理与人设冲突裁决需要在 DSH 端进行；当前应用不支持这些管理操作。",
      entry,
      host,
      publicOnly: true,
      restrictions: ["跨端授权管理与人设冲突裁决需在 DSH 端操作。"],
    });
  }
  if (revoked === true) {
    return result({
      allowed: false,
      code: "ACCESS_REVOKED",
      message: "这项授权已经停用，旧页面立即失效；需要重新允许分享后才能继续。",
      entry,
      host,
      publicOnly: true,
      restrictions: ["当前访问授权已停用，管理操作已立即阻断。"],
    });
  }
  if (expectedProvided) {
    const matches = Number.isSafeInteger(authGen) && authGen === expectedAuthGen;
    if (!matches) {
      return result({
        allowed: false,
        code: "AUTH_STALE",
        message: "页面上的授权状态已经更新，请刷新后按最新设置继续。",
        entry,
        host,
        publicOnly: true,
        restrictions: ["页面记录的授权状态已过期，旧页面立即失效。"],
      });
    }
  }
  void sessionId;
  void workspacePath;
  return result({
    allowed: true,
    code: "VERIFIED_ADMIN",
    message: "已确认为本机管理用户，可管理分享授权与裁决人设冲突。",
    entry,
    host,
    publicOnly: false,
    trustedAdmin: true,
    currentAccess: true,
    restrictions: [],
  });
}

function normalizeNotificationSupport(notificationProbe) {
  let probe = notificationProbe;
  if (typeof probe === "function") {
    try { probe = probe(); } catch { probe = null; }
  }
  const independentNote = "冲突发现不依赖通知送达：即使通知不可用，面板内也会直接提示待处理冲突。";
  if (isPlainObject(probe) && probe.available === true) {
    const channels = Array.isArray(probe.channels)
      ? probe.channels.filter((c) => typeof c === "string" && c.length > 0)
      : [];
    return {
      available: true,
      channels: Object.freeze(channels.length > 0 ? [...new Set(channels)] : ["面板内提示"]),
      fallbackNote: typeof probe.fallbackNote === "string" && probe.fallbackNote.length > 0
        ? `${probe.fallbackNote} ${independentNote}`
        : `通知只是提醒，未收到通知也可在面板内查看和处理。 ${independentNote}`,
      conflictDetectionIndependent: true,
    };
  }
  return {
    available: false,
    channels: Object.freeze([]),
    fallbackNote: `当前环境没有可用的桌面通知，请在面板内查看提醒。 ${independentNote}`,
    conflictDetectionIndependent: true,
  };
}

/**
 * 宿主能力投影：如实披露当前宿主能做什么、缺什么、去哪里做。
 */
export function buildHostCapabilities(host, { trustedAdmin = false, notificationProbe = null } = {}) {
  const trusted = trustedAdmin === true;
  const isDsh = host === "dsh";
  const isAntigravity = host === "antigravity";
  const known = isDsh || isAntigravity;
  const adminCapable = known && isDsh && trusted;
  const restrictions = [];
  if (!known) {
    restrictions.push("无法识别当前应用，所有管理能力已关闭。");
  } else if (isAntigravity) {
    restrictions.push("已有会话不支持中途切换人设卡。");
    restrictions.push("跨端授权管理需在 DSH 端操作。");
    restrictions.push("人设冲突裁决需在 DSH 端操作。");
    if (!trusted) restrictions.push("当前页面只显示公开内容，未获得管理权限。");
  } else if (!trusted) {
    restrictions.push("授权管理与人设冲突裁决仅对已确认的 DSH 管理入口开放。");
  }
  const notificationSupport = normalizeNotificationSupport(notificationProbe);
  restrictions.push("冲突发现不依赖通知送达，通知不可用时仍可在面板内查看处理。");
  return Object.freeze({
    host: known ? host : null,
    trustedAdmin: adminCapable,
    canSwitchSessionCard: adminCapable,
    canManageGrants: adminCapable,
    canResolvePersonaConflict: adminCapable,
    canDestroyData: adminCapable,
    notificationSupport: Object.freeze(notificationSupport),
    restrictions: Object.freeze([...new Set(restrictions)]),
  });
}

/**
 * 实时权限复核：重新查询当前库授权与代次，旧页面或历史回单都不能绕过。
 */
export async function verifyLivePanelAccess(options = {}) {
  const {
    bindingPolicy = null,
    accessContext = null,
    cachedAuthGen = null,
    receiptSnapshot = null,
    nowIso = null,
  } = isPlainObject(options) ? options : {};
  const verifiedAt = typeof nowIso === "string" && nowIso.length > 0
    ? nowIso : new Date().toISOString();
  const receiptWasSnapshot = receiptSnapshot !== null && receiptSnapshot !== undefined;
  const base = { receiptWasSnapshot };
  if (isPlainObject(accessContext) && accessContext.role === "subagent") {
    return {
      ...base,
      allowed: false,
      code: "FORBIDDEN",
      message: "子代理只能查看公开内容，不能读取私人内容、管理授权或裁决冲突。",
      reason: "subagent-private-read-forbidden",
      authGen: null,
      personaId: null,
      scopeId: null,
      verifiedAt,
    };
  }
  if (!bindingPolicy || typeof bindingPolicy.authorize !== "function") {
    return {
      ...base,
      allowed: false,
      code: "POLICY_UNAVAILABLE",
      message: "暂时无法实时确认当前访问权限，请重新打开 DSH 后再试。",
      authGen: null,
      personaId: null,
      scopeId: null,
      verifiedAt,
    };
  }
  {
    let decision;
    try {
      decision = await bindingPolicy.authorize(accessContext, {
        action: "read",
        resource: { kind: "persona", key: null, visibility: "private" },
        expectedEpoch: null,
      });
    } catch (error) {
      return {
        ...base,
        allowed: false,
        code: "VERIFICATION_FAILED",
        message: "核对当前访问权限时遇到问题，请重新打开 DSH 后再试。",
        reason: error instanceof Error ? error.message : String(error),
        authGen: null,
        personaId: null,
        scopeId: null,
        verifiedAt,
      };
    }
    if (!decision || decision.allowed !== true) {
      return {
        ...base,
        allowed: false,
        code: "ACCESS_REVOKED",
        message: "当前会话或工作区已不再允许访问这位人设，旧页面立即失效。若需继续，请重新允许分享或重新打开页面。",
        reason: decision && typeof decision.reason === "string" ? decision.reason : "denied",
        authGen: null,
        personaId: null,
        scopeId: null,
        verifiedAt,
      };
    }
    const binding = isPlainObject(decision.binding) ? decision.binding : null;
    const authGen = binding && Number.isSafeInteger(binding.epoch) ? binding.epoch : null;
    const personaId = binding && typeof binding.personaId === "string" ? binding.personaId : null;
    const scopeId = binding && typeof binding.scopeId === "string" ? binding.scopeId : null;
    if (cachedAuthGen !== null && cachedAuthGen !== undefined && cachedAuthGen !== authGen) {
      return {
        ...base,
        allowed: false,
        code: "AUTH_STALE",
        message: "页面上的授权状态已经过期，请刷新后再继续。",
        authGen,
        personaId,
        scopeId,
        verifiedAt,
      };
    }
    return {
      ...base,
      allowed: true,
      code: "VERIFIED",
      message: "已按最新设置确认访问权限。",
      authGen,
      personaId,
      scopeId,
      reason: typeof decision.reason === "string" ? decision.reason : "authorized",
      verifiedAt,
    };
  }
}

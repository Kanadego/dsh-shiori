// Shiori 0.7-02 · DSH 访问边界、身份/路径证据与工具/策略权限判定
// 职责：
//   1. 从 DSH 可信宿主上下文构造策略上下文（libraryId / host / storeId / sessionId / rootSessionId / role / workspace / event / turnId）
//   2. 严格识别子代理单个信号（origin === "subagent" 或正整数 delegationDepth > 0），
//      拒绝伪造 rootSessionId 与伪造管理身份（principal），对不确定身份拒绝私有请求
//   3. 对子代理强制执行 T05 硬边界（零注入、禁写禁解决、仅读取显式 visibility === "public" 的 Topic）
//   4. 接入可插拔 bindingPolicy（支持即刻撤权与提交前 expectedEpoch 复核）

import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { comparableRoot } from '../storage/path-canon.mjs';

export const DSH_HOST = 'dsh';

export const DSH_PUBLIC_READ_TOOLS = Object.freeze([
  'memory_read',
  'memory_search',
  'memory_list_topics',
]);

export const DSH_DANGEROUS_IDENTITY_FIELDS = Object.freeze([
  'ownerId',
  'scopeId',
  'scope',
  'persona',
  'authorize',
  'root',
  'trustedContext',
  'rootSessionId',
  'sessionId',
  'role',
  'principal',
  'libraryId',
  'storeId',
  'turnId',
  'visibility',
]);

const DSH_ALLOWED_MAIN_ORIGINS = new Set(['main', 'user', 'direct', 'host', 'rewind', 'side']);
const DSH_POLICY_EVENTS = new Set(['session-start', 'turn', 'tool', 'resume', 'compact']);
export const DSH_POLICY_ACTIONS = Object.freeze(['read', 'search', 'inject', 'write', 'resolve', 'manage']);
export const DSH_POLICY_RESOURCE_KINDS = Object.freeze(['persona', 'core', 'topic', 'spark', 'candidate', 'group']);

export function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * 宿主运行期对象判定（用于真实 DSH 的 Session / Agent / Principal / Header）：
 * 既接受普通字面量对象，也接受真实宿主的类实例与 Proxy，同时拒绝原始值、数组、函数及内建非记录类型。
 */
export function isHostRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (
    value instanceof Date
    || value instanceof RegExp
    || value instanceof Map
    || value instanceof Set
    || value instanceof WeakMap
    || value instanceof WeakSet
    || value instanceof Error
    || value instanceof Promise
    || ArrayBuffer.isView(value)
    || value instanceof ArrayBuffer
  ) {
    return false;
  }
  return true;
}

/**
 * 依据 0.7 规范计算可信库标识：
 * SHA-256(UTF-8 comparableRoot(await realpath(dataRoot))) 的 64 位小写 hex；
 * dataRoot 缺失或不可解析为真实路径时返回 null。
 */
export async function computeLibraryId(dataRoot) {
  if (typeof dataRoot !== 'string' || dataRoot.trim().length === 0) {
    return null;
  }
  try {
    const real = await fsp.realpath(dataRoot);
    const canon = comparableRoot(real);
    if (typeof canon !== 'string' || canon.length === 0) return null;
    return createHash('sha256').update(canon, 'utf8').digest('hex');
  } catch {
    return null;
  }
}

/**
 * 将宿主工作区投影解析为策略上下文要求的 workspace 联合结构：
 * { kind: "single", path } | { kind: "none" } | { kind: "unknown" } | { kind: "multi", paths }
 * 仅明确返回 null/undefined 时归为 none；服务不可用、抛错、空串或含非法条目的多根归为 unknown。
 */
export function resolveDshWorkspace({
  agent = null,
  session = null,
  projectWorkspace = null,
  trustedWorkspace = null,
} = {}) {
  const validNonEmptyPath = (p) => typeof p === 'string' && p.trim().length > 0;

  if (isPlainRecord(trustedWorkspace) && typeof trustedWorkspace.kind === 'string') {
    if (trustedWorkspace.kind === 'single' && validNonEmptyPath(trustedWorkspace.path)) {
      return Object.freeze({ kind: 'single', path: trustedWorkspace.path });
    }
    if (trustedWorkspace.kind === 'none') {
      return Object.freeze({ kind: 'none' });
    }
    if (trustedWorkspace.kind === 'multi' && Array.isArray(trustedWorkspace.paths) && trustedWorkspace.paths.length >= 2) {
      if (trustedWorkspace.paths.every(validNonEmptyPath)) {
        const paths = [...new Set(trustedWorkspace.paths)];
        if (paths.length === 1) return Object.freeze({ kind: 'single', path: paths[0] });
        if (paths.length > 1) return Object.freeze({ kind: 'multi', paths: Object.freeze(paths) });
      }
      return Object.freeze({ kind: 'unknown' });
    }
    return Object.freeze({ kind: 'unknown' });
  }

  const targetSession = session ?? agent?.session ?? null;
  if (!isHostRecord(targetSession) || typeof targetSession.id !== 'string' || targetSession.id.length === 0) {
    return Object.freeze({ kind: 'unknown' });
  }

  if (typeof projectWorkspace !== 'function') {
    return Object.freeze({ kind: 'unknown' });
  }

  let raw;
  try {
    raw = projectWorkspace(targetSession);
  } catch {
    return Object.freeze({ kind: 'unknown' });
  }

  if (raw === null || raw === undefined) {
    return Object.freeze({ kind: 'none' });
  }
  if (typeof raw === 'string') {
    return validNonEmptyPath(raw)
      ? Object.freeze({ kind: 'single', path: raw })
      : Object.freeze({ kind: 'unknown' });
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0 || !raw.every(validNonEmptyPath)) {
      return Object.freeze({ kind: 'unknown' });
    }
    const paths = [...new Set(raw)];
    if (paths.length === 1) return Object.freeze({ kind: 'single', path: paths[0] });
    return Object.freeze({ kind: 'multi', paths: Object.freeze(paths) });
  }
  if (isPlainRecord(raw) && typeof raw.kind === 'string') {
    return resolveDshWorkspace({ trustedWorkspace: raw });
  }
  return Object.freeze({ kind: 'unknown' });
}

function normalizePrincipalCheck(trustedContext, requireOwnerPrincipal) {
  const reasons = [];
  const hasPrincipalField = isPlainRecord(trustedContext) && Object.hasOwn(trustedContext, 'principal')
    && trustedContext.principal !== undefined;
  const principal = hasPrincipalField ? trustedContext.principal : null;

  if (hasPrincipalField) {
    if (!isHostRecord(principal)
      || principal.kind !== 'owner'
      || principal.verified === false
      || ['tool', 'model', 'subagent', 'untrusted'].includes(principal.source)) {
      reasons.push('forged-principal');
    }
  } else if (requireOwnerPrincipal) {
    reasons.push('missing-owner-principal');
  }

  return { principal, reasons };
}

/**
 * 从可信 DSH 宿主对象提取并校验访问身份（不依赖静态默认值、不轻信伪造字段）。
 */
export function inspectDshIdentity({
  agent = null,
  session = null,
  trustedContext = null,
  storeId = null,
  requireOwnerPrincipal = false,
} = {}) {
  const forgedReasons = [];

  if (trustedContext !== null && trustedContext !== undefined && !isPlainRecord(trustedContext)) {
    forgedReasons.push('invalid-trusted-context');
  }

  const hasRpcSource = isPlainRecord(trustedContext) && trustedContext.source === 'panel-rpc';
  if (isPlainRecord(trustedContext)) {
    if (Object.hasOwn(trustedContext, 'rootSessionId') || Object.hasOwn(trustedContext, 'role')) {
      forgedReasons.push('forged-rpc-identity-override');
    }
    const principalCheck = normalizePrincipalCheck(trustedContext, requireOwnerPrincipal);
    forgedReasons.push(...principalCheck.reasons);
    if (hasRpcSource && trustedContext.agent !== undefined && trustedContext.agent !== null && !isHostRecord(trustedContext.agent)) {
      forgedReasons.push('malformed-agent');
    }
  } else if (requireOwnerPrincipal) {
    forgedReasons.push('missing-owner-principal');
  }

  if (agent !== null && agent !== undefined && !isHostRecord(agent)) {
    forgedReasons.push('malformed-agent');
  }
  if (isHostRecord(agent)) {
    // 禁止从 agent 顶层伪造 rootSessionId / role / principal（只能来自 session.header / trustedContext）
    if (Object.hasOwn(agent, 'rootSessionId') || Object.hasOwn(agent, 'role') || Object.hasOwn(agent, 'principal')) {
      forgedReasons.push('forged-agent-identity-override');
    }
  }

  const targetSession = (isPlainRecord(trustedContext) ? (trustedContext.session ?? trustedContext.agent?.session) : null)
    ?? session
    ?? (isHostRecord(agent) ? agent.session : null)
    ?? null;

  if (targetSession !== null && targetSession !== undefined && !isHostRecord(targetSession)) {
    forgedReasons.push('malformed-session');
  }
  if (isHostRecord(targetSession) && (Object.hasOwn(targetSession, 'role') || Object.hasOwn(targetSession, 'principal'))) {
    forgedReasons.push('forged-session-identity-override');
  }

  const rawSessionId = isHostRecord(targetSession) ? targetSession.id : null;
  const sessionId = typeof rawSessionId === 'string' && rawSessionId.length > 0 ? rawSessionId : null;
  const header = isHostRecord(targetSession) ? targetSession.header : undefined;

  let hasSubagentSignal = false;
  let resolvedRootSessionId = null;

  if (header !== undefined && header !== null) {
    if (!isHostRecord(header)) {
      forgedReasons.push('malformed-header');
    } else {
      const origin = header.origin;
      const hasOrigin = origin !== undefined && origin !== null;
      if (hasOrigin) {
        if (typeof origin !== 'string') {
          forgedReasons.push('malformed-origin');
        } else if (origin !== 'subagent' && !DSH_ALLOWED_MAIN_ORIGINS.has(origin)) {
          forgedReasons.push('unknown-origin');
        }
      }

      const depth = header.delegationDepth;
      const hasDepth = depth !== undefined && depth !== null;
      if (hasDepth && (!Number.isInteger(depth) || depth < 0)) {
        forgedReasons.push('malformed-delegation-depth');
      }

      hasSubagentSignal = origin === 'subagent' || (Number.isInteger(depth) && depth > 0);

      const headerRoot = header.rootSessionId;
      if (headerRoot !== undefined && headerRoot !== null) {
        if (typeof headerRoot !== 'string' || headerRoot.length === 0) {
          forgedReasons.push('malformed-root-session');
        } else if (sessionId === null) {
          forgedReasons.push('forged-root-session-without-session');
        } else if (!hasSubagentSignal && headerRoot !== sessionId) {
          // 非子代理会话若声明不同于自身 sessionId 的 rootSessionId，视为伪造借权
          forgedReasons.push('forged-root-session');
        } else {
          resolvedRootSessionId = headerRoot;
        }
      }
    }
  }

  // session 顶层 rootSessionId（若宿主直接挂在 session 上）需与 header 保持一致，不得借权
  if (isHostRecord(targetSession) && Object.hasOwn(targetSession, 'rootSessionId')
    && targetSession.rootSessionId !== undefined && targetSession.rootSessionId !== null) {
    const sRoot = targetSession.rootSessionId;
    if (typeof sRoot !== 'string' || sRoot.length === 0) {
      forgedReasons.push('malformed-root-session');
    } else if (sessionId === null) {
      forgedReasons.push('forged-root-session-without-session');
    } else if (!hasSubagentSignal && sRoot !== sessionId) {
      forgedReasons.push('forged-root-session');
    } else if (resolvedRootSessionId !== null && resolvedRootSessionId !== sRoot) {
      forgedReasons.push('conflicting-root-session');
    } else {
      resolvedRootSessionId = sRoot;
    }
  }

  const candidateStoreId = storeId
    ?? (isHostRecord(targetSession) ? targetSession.storeId : null)
    ?? (isHostRecord(header) ? header.storeId : null)
    ?? null;
  const resolvedStoreId = typeof candidateStoreId === 'string' && candidateStoreId.length > 0
    ? candidateStoreId
    : null;

  const uniqueReasons = [...new Set(forgedReasons)];
  const forged = uniqueReasons.length > 0;

  let role = 'unknown';
  if (!forged && sessionId !== null) {
    role = hasSubagentSignal ? 'subagent' : 'main';
  } else if (hasSubagentSignal && !uniqueReasons.some((r) => r.startsWith('malformed-'))) {
    // 若仅有除 subagent 外的其余伪造（如 subagent 试图伪造 principal），保持 forged=true；
    // normalize 时若 forged 则整体视为 unknown 拒绝访问，确保不升级权限
    role = 'unknown';
  }

  return Object.freeze({
    sessionId,
    rootSessionId: resolvedRootSessionId,
    storeId: resolvedStoreId,
    role,
    subagent: role === 'subagent',
    hasSubagentSignal,
    forged,
    forgedReasons: Object.freeze(uniqueReasons),
    principal: isPlainRecord(trustedContext) ? (trustedContext.principal ?? null) : null,
  });
}

/**
 * 构造传递给 bindingPolicy 的标准化宿主上下文。
 */
export function buildDshPolicyContext({
  libraryId = null,
  storeId = null,
  identity,
  workspace = null,
  event = 'turn',
  turnId = null,
} = {}) {
  const normalizedEvent = DSH_POLICY_EVENTS.has(event) ? event : 'turn';
  const resolvedStoreId = identity?.storeId
    ?? (typeof storeId === 'string' && storeId.length > 0 ? storeId : null);

  return Object.freeze({
    libraryId: typeof libraryId === 'string' && libraryId.length > 0 ? libraryId : null,
    host: DSH_HOST,
    storeId: resolvedStoreId,
    sessionId: identity?.sessionId ?? null,
    rootSessionId: identity?.rootSessionId ?? null,
    role: identity?.role ?? 'unknown',
    workspace: workspace ?? Object.freeze({ kind: 'unknown' }),
    event: normalizedEvent,
    turnId: typeof turnId === 'string' && turnId.length > 0 ? turnId : null,
  });
}

/**
 * 只有可信库当前版本的显式 visibility === "public" 才可视为公开 Topic。
 * global、共享索引、indexVisibility、外部附带字段均不等于 public。
 */
export function isTopicExplicitlyPublic(topic) {
  return isPlainRecord(topic) && topic.visibility === 'public';
}

export function normalizePolicyResource(resource) {
  const kind = typeof resource?.kind === 'string' && DSH_POLICY_RESOURCE_KINDS.includes(resource.kind)
    ? resource.kind
    : 'topic';
  const rawKey = typeof resource?.key === 'string' && resource.key.length > 0 ? resource.key : null;
  // persona 禁止携带内部哨兵 "_soul"；自有绑定为 null 或真实 personaId
  const key = (kind === 'persona' && rawKey === '_soul') || (kind === 'core' && rawKey === '_core')
    ? null
    : rawKey;
  const visibility = typeof resource?.visibility === 'string' && resource.visibility.length > 0
    ? resource.visibility
    : null;
  return { kind, key, visibility };
}

export function classifyToolAccess(toolName, args = {}) {
  const key = isPlainRecord(args) && typeof args.key === 'string' ? args.key : null;
  if (toolName === 'memory_list_topics') {
    return Object.freeze({
      action: 'read',
      resourceKind: 'topic',
      key: null,
      isWrite: false,
      publicEligible: true,
    });
  }
  if (toolName === 'memory_search') {
    return Object.freeze({
      action: 'search',
      resourceKind: 'topic',
      key: null,
      isWrite: false,
      publicEligible: true,
    });
  }
  if (toolName === 'memory_read') {
    const rawTarget = isPlainRecord(args)
      ? (typeof args.topic === 'string' ? args.topic : (typeof args.key === 'string' ? args.key : null))
      : null;
    const trimmed = rawTarget !== null ? rawTarget.trim() : '';
    const lower = trimmed.toLowerCase();
    if (trimmed.length === 0 || lower === 'core' || lower === 'core.md' || lower === '_core') {
      return Object.freeze({
        action: 'read',
        resourceKind: 'core',
        key: null,
        isWrite: false,
        publicEligible: false,
      });
    }
    return Object.freeze({
      action: 'read',
      resourceKind: 'topic',
      key: trimmed,
      isWrite: false,
      publicEligible: true,
    });
  }
  if (toolName === 'soul_read') {
    return Object.freeze({
      action: 'read',
      resourceKind: 'persona',
      key: null,
      isWrite: false,
      publicEligible: false,
    });
  }
  if (toolName === 'soul_update') {
    return Object.freeze({
      action: 'write',
      resourceKind: 'persona',
      key: null,
      isWrite: true,
      publicEligible: false,
    });
  }
  if (toolName === 'core_write') {
    return Object.freeze({
      action: 'write',
      resourceKind: 'core',
      key: null,
      isWrite: true,
      publicEligible: false,
    });
  }
  if (toolName === 'group_manage') {
    const gmAction = isPlainRecord(args) && typeof args.action === 'string' ? args.action.trim() : null;
    const gmKey = isPlainRecord(args) && typeof args.key === 'string' && args.key.trim().length > 0
      ? args.key.trim()
      : (isPlainRecord(args) && typeof args.group === 'string' && args.group.trim().length > 0 ? args.group.trim() : null);
    if (gmAction === 'list') {
      return Object.freeze({
        action: 'read',
        resourceKind: 'group',
        key: gmKey,
        isWrite: false,
        publicEligible: false,
      });
    }
    return Object.freeze({
      action: 'write',
      resourceKind: 'group',
      key: gmKey,
      isWrite: true,
      publicEligible: false,
    });
  }
  if (toolName === 'memory_append' || toolName === 'memory_rewrite'
    || toolName === 'topic_append' || toolName === 'topic_create') {
    const topicTarget = isPlainRecord(args) && typeof args.topic === 'string' && args.topic.trim().length > 0
      ? args.topic.trim()
      : key;
    if (toolName === 'memory_append' && !topicTarget) {
      return Object.freeze({
        action: 'write',
        resourceKind: 'core',
        key: null,
        isWrite: true,
        publicEligible: false,
      });
    }
    return Object.freeze({
      action: 'write',
      resourceKind: 'topic',
      key: topicTarget ?? null,
      isWrite: true,
      publicEligible: false,
    });
  }
  if (typeof toolName === 'string' && toolName.startsWith('spark_')) {
    const readSpark = toolName === 'spark_list' || toolName === 'spark_read'
      || toolName === 'spark_search' || toolName === 'spark_history' || toolName === 'spark_graph';
    const resolveSpark = toolName === 'spark_resolve' || toolName === 'spark_forget';
    return Object.freeze({
      action: resolveSpark ? 'resolve' : (toolName === 'spark_search' ? 'search' : (readSpark ? 'read' : 'write')),
      resourceKind: 'spark',
      key: isPlainRecord(args) && typeof args.id === 'string' ? args.id : null,
      isWrite: !readSpark,
      publicEligible: false,
    });
  }
  return Object.freeze({
    action: 'manage',
    resourceKind: 'topic',
    key,
    isWrite: true,
    publicEligible: false,
  });
}

function isPublicTopicRequest(request) {
  const action = request?.action;
  const kind = request?.resource?.kind;
  if (kind !== 'topic') return false;
  if (action !== 'read' && action !== 'search') return false;
  return request?.resource?.visibility === 'public';
}

/**
 * 统一访问判定：
 * 1. 先执行 DSH 硬边界（伪造身份、未知身份、子代理非公开读取/任何写入均直接拒绝）
 * 2. 所有发往 bindingPolicy.authorize 的 action 严格限定为 6 种契约动作，
 *    resource 仅包含 { kind, key, visibility }
 * 3. 若注入了 bindingPolicy：缺可信身份拒绝私有授权，再调用 bindingPolicy.authorize(policyCtx, request)
 * 4. 若未注入 bindingPolicy：保留主会话既有行为（仍执行子代理与伪造拦截）
 */
export async function authorizeDshAccess({
  bindingPolicy = null,
  policyCtx = null,
  identity,
  request,
  requirePolicy = false,
} = {}) {
  const deny = (reason, enforcedBy = 'dsh-hard-boundary') => Object.freeze({
    allowed: false,
    reason,
    binding: null,
    enforcedBy,
  });

  if (!DSH_POLICY_ACTIONS.includes(request?.action)) {
    return deny(`invalid-policy-action:${String(request?.action)}`);
  }

  if (identity?.forged) {
    return deny(`forged-identity:${identity.forgedReasons.join(',')}`);
  }

  if (!identity || identity.role === 'unknown' || identity.sessionId === null) {
    return deny('unknown-identity');
  }

  const normalizedResource = normalizePolicyResource(request?.resource);
  const publicEligible = isPublicTopicRequest({ action: request.action, resource: normalizedResource });
  if (identity.role === 'subagent') {
    if (!publicEligible) {
      return deny(`subagent-forbidden:${request.action}:${normalizedResource.kind}`);
    }
    if (bindingPolicy === null) {
      if (requirePolicy) return deny('missing-binding-policy');
      return Object.freeze({
        allowed: true,
        reason: 'subagent-public-read-allowed',
        binding: null,
        enforcedBy: 'dsh-hard-boundary',
      });
    }
  }

  if (bindingPolicy !== null) {
    if (typeof bindingPolicy.authorize !== 'function') {
      return deny('invalid-binding-policy', 'binding-policy');
    }
    // 策略模式下缺失可信会话存储身份或库标识时，拒绝私有授权
    if (!publicEligible) {
      if (!policyCtx?.storeId || !policyCtx?.libraryId || !policyCtx?.sessionId) {
        return deny('missing-policy-identity', 'binding-policy');
      }
    }

    const policyRequest = {
      action: request.action,
      resource: normalizedResource,
      expectedEpoch: request?.expectedEpoch ?? null,
    };
    const result = await bindingPolicy.authorize(policyCtx, policyRequest);
    const allowed = result?.allowed === true;
    return Object.freeze({
      allowed,
      reason: typeof result?.reason === 'string' && result.reason.length > 0
        ? result.reason
        : (allowed ? 'ok' : 'policy-denied'),
      binding: allowed ? (result?.binding ?? null) : null,
      enforcedBy: 'binding-policy',
    });
  }

  if (requirePolicy) {
    return deny('missing-binding-policy');
  }

  return Object.freeze({
    allowed: true,
    reason: 'legacy-main-allowed',
    binding: null,
    enforcedBy: 'legacy-main-fallback',
  });
}

/**
 * 对话题集合进行授权前过滤（在返回目录列表、搜索结果、正文与总数前调用），
 * 绝不在拒绝结果中泄露私有 Topic 标题、描述、标签、key 或数量。
 */
export async function filterTopicsForSubject(topics, {
  identity,
  bindingPolicy = null,
  policyCtx = null,
  action = 'read',
  requirePublicForSubagent = true,
} = {}) {
  const list = Array.isArray(topics) ? topics : [];
  const policyAction = action === 'search' ? 'search' : 'read';
  if (!identity || identity.forged || identity.role === 'unknown' || identity.sessionId === null) {
    return [];
  }

  const out = [];
  for (const topic of list) {
    if (!isPlainRecord(topic)) continue;
    const isPublic = isTopicExplicitlyPublic(topic);
    if (identity.role === 'subagent' && requirePublicForSubagent && !isPublic) {
      continue;
    }
    if (bindingPolicy !== null) {
      const res = await authorizeDshAccess({
        bindingPolicy,
        policyCtx,
        identity,
        request: {
          action: policyAction,
          resource: {
            kind: 'topic',
            key: typeof topic.key === 'string' ? topic.key : null,
            visibility: isPublic ? 'public' : (typeof topic.visibility === 'string' ? topic.visibility : 'private'),
          },
        },
      });
      if (!res.allowed) continue;
    }
    out.push(topic);
  }
  return out;
}

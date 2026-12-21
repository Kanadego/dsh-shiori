// Shiori 0.7-01 (T03) · 宿主无关的只读上下文 / 能力判定公共入口。
//
// 定位（0.7-DEV-PLAN §4 0.7-01）：先抽出「能不能读、该不该注入、读得到什么」的
// 最小公共判定与只读编排，不搬运 controller 本体、不升级库格式、不新增写入路径。
//
// 边界：
// - 本模块不 import 任何 DSH / Cordis / host 模块；宿主差异只通过 io 回调注入；
// - trusted 的 subject/runtime/settings 必须由宿主适配层（DSH: src/host/dsh-adapter.mjs）
//   从服务端证据构造；request 只表达「想读什么」，永不参与身份/授权判定；
// - 门控只做判定与计数名声明，不直接改诊断；由 controller 按 counter 字段记账，
//   保证 0.6 的计数口径与次序不变；
// - 全程只读：不改 sectionCache、不写 state/l2 账本、不调用 createUserMessage、
//   不产生投递；Spark 只做纯函数计划（matchSparks + buildSparkAttachment）。

import { modelToolAllowed, TOOL_MODES } from "../plugin/tool-surface.mjs";
import { matchSparks } from "../sparks/match.mjs";
import { buildSparkAttachment } from "../sparks/delivery.mjs";
import { DSH_PUBLIC_READ_TOOLS, isTopicExplicitlyPublic } from "./dsh-access.mjs";

function fail(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details !== undefined) error.details = details;
  throw error;
}

/** 会读业务/注入上下文的站点。 */
export const READ_SITES = Object.freeze({
  SECTION_PERSONA: "section:persona",
  SECTION_CORE: "section:core",
  ASSEMBLE: "assemble",
  PRE_STEP: "pre-step",
  TOOL_EXEC: "tool-exec",
  READ: "read",
});

export const READ_DECISIONS = Object.freeze({ ALLOW: "allow", SKIP: "skip", DENY: "deny" });

/** 只读状态的计数名（与 controller 既有 diag 字段同名；null = 不计）。 */
export const READ_COUNTERS = Object.freeze({
  SUBAGENT_GATE_SKIPS: "subagentGateSkips",
  ASSEMBLIES_DIAGNOSTIC_ONLY: "assembliesDiagnosticOnly",
});

/**
 * 提取仅用于内部访问控制的非枚举角色/伪造判定（保持 normalizeReadSubject 枚举形状为 {sessionId, subagent}）。
 */
function inspectSubjectDetails(rawSubject) {
  const sessionId = typeof rawSubject?.sessionId === "string" && rawSubject.sessionId.length > 0 ? rawSubject.sessionId : null;
  const forged = rawSubject?.forged === true;
  const subagentFlag = rawSubject?.subagent === true;
  const rawRole = rawSubject?.role;
  let role = "unknown";
  if (!forged && sessionId !== null) {
    if (rawRole === "subagent" || rawRole === "main" || rawRole === "unknown") {
      role = rawRole;
    } else {
      role = subagentFlag ? "subagent" : "main";
    }
  }
  return {
    sessionId,
    subagent: !forged && (role === "subagent" || subagentFlag),
    role,
    forged,
  };
}

/** 可信 subject 归一化：只认明确字符串 sessionId 与布尔 subagent，其它字段一律忽略。 */
export function normalizeReadSubject(subject) {
  const details = inspectSubjectDetails(subject);
  const normalized = { sessionId: details.sessionId, subagent: details.subagent };
  Object.defineProperty(normalized, "role", { value: details.role, enumerable: false });
  Object.defineProperty(normalized, "forged", { value: details.forged, enumerable: false });
  return Object.freeze(normalized);
}

function normalizeRuntime(runtime) {
  return {
    started: runtime?.started === true,
    banned: runtime?.banned === true,
    l2Enabled: runtime?.l2Enabled === true,
    completeShadowed: runtime?.completeShadowed === true,
    degraded: runtime?.degraded === true,
    // 0.7-01 REWORK R1/R3：显式区分「配置可用」与「active 运行态」。
    // 旧调用方/fixture 未给这两个字段时按 true 处理（保持原契约）；controller
    // 自己总是显式传入，shadow（根已配置但非 active）与 inert（双根 null）
    // 都不会再被 started=true 误导进入业务读路径。
    configured: runtime?.configured !== false,
    active: runtime?.active !== false,
  };
}

/**
 * 判定某个站点此刻能不能读业务上下文。次序逐项对齐 0.6 controller：
 * - section:*（L0/L1 同步占位）：子代理恒空（不计 subagentGateSkips）→ 缺证据恒空 → 允许；
 * - assemble（waterfall，next() 之后）：子代理（记 subagentGateSkips）→ 禁用/未启动 →
 *   启动期 complete 遮蔽 → 缺证据（记 assembliesDiagnosticOnly；调用方须在运行期
 *   complete-section 探测之后记账）→ 允许；
 * - pre-step：子代理（记 subagentGateSkips）→ L2 关闭 → 禁用/未启动 → 缺证据 → 允许；
 * - tool-exec（模型工具执行边界）：模式隐藏 → 缺证据 → 降级 → 禁用/未启动 → 允许
 *   （0.6 对子代理工具调用不设门）；
 * - read（只读查询入口）：未配置（inert）→ 非 active 运行态（shadow/未启动/已停用）→
 *   降级 → 禁用/未启动 → 缺证据 → 允许（0.6 只读工具对子代理开放）。
 *   前两道门是 R1/R3 修正：只读入口不得在 shadow/inert/degraded 下触达业务或落盘。
 *
 * 返回冻结结果 {site, decision, gate, counter}；gate 为判定原因，counter 为应记的诊断名。
 */
export function resolveReadGate(site, trusted = {}) {
  const subject = normalizeReadSubject(trusted?.subject);
  const runtime = normalizeRuntime(trusted?.runtime);
  const missing = subject.sessionId === null;
  const notActive = !runtime.started || runtime.banned;
  const out = (decision, gate, counter = null) => Object.freeze({ site, decision, gate, counter });
  switch (site) {
    case READ_SITES.SECTION_PERSONA:
    case READ_SITES.SECTION_CORE:
      if (subject.subagent) return out("skip", "subagent");
      if (subject.forged) return out("skip", "forged-identity");
      if (missing || subject.role === "unknown") return out("skip", "missing-evidence");
      return out("allow", "ok");
    case READ_SITES.ASSEMBLE:
      if (subject.subagent) return out("skip", "subagent", READ_COUNTERS.SUBAGENT_GATE_SKIPS);
      if (notActive) return out("skip", "not-active");
      if (runtime.completeShadowed) return out("skip", "complete-shadowed");
      if (subject.forged) return out("skip", "forged-identity", READ_COUNTERS.ASSEMBLIES_DIAGNOSTIC_ONLY);
      if (missing || subject.role === "unknown") return out("skip", "missing-evidence", READ_COUNTERS.ASSEMBLIES_DIAGNOSTIC_ONLY);
      return out("allow", "ok");
    case READ_SITES.PRE_STEP:
      if (subject.subagent) return out("skip", "subagent", READ_COUNTERS.SUBAGENT_GATE_SKIPS);
      if (!runtime.l2Enabled) return out("skip", "l2-disabled");
      if (notActive) return out("skip", "not-active");
      if (subject.forged) return out("skip", "forged-identity");
      if (missing || subject.role === "unknown") return out("skip", "missing-evidence");
      return out("allow", "ok");
    case READ_SITES.TOOL_EXEC: {
      const mode = trusted?.tool?.mode;
      const name = trusted?.tool?.name;
      if (typeof name !== "string" || !TOOL_MODES.includes(mode) || !modelToolAllowed(mode, name)) {
        return out("deny", "mode-hidden");
      }
      if (subject.forged) return out("deny", "forged-identity");
      if (missing || subject.role === "unknown") return out("deny", "missing-evidence");
      if (subject.subagent && !DSH_PUBLIC_READ_TOOLS.includes(name)) {
        return out("deny", "subagent-forbidden");
      }
      if (runtime.degraded) return out("deny", "degraded");
      if (notActive) return out("deny", "not-active");
      return out("allow", "ok");
    }
    case READ_SITES.READ:
      if (!runtime.configured) return out("deny", "not-configured");
      if (!runtime.active) return out("deny", "not-active");
      if (runtime.degraded) return out("deny", "degraded");
      if (notActive) return out("deny", "not-active");
      if (subject.forged) return out("deny", "forged-identity");
      if (missing || subject.role === "unknown") return out("deny", "missing-evidence");
      return out("allow", "ok");
    default:
      return fail("INVALID_INPUT", `unknown read gate site "${String(site)}"`, {});
  }
}

/**
 * 三档工具模式可见名单（保留目录顺序；与实际注册同源：modelToolAllowed）。
 * catalogNames 可是字符串数组或 {name}[]。
 */
export function visibleToolNames(mode, catalogNames = []) {
  if (!TOOL_MODES.includes(mode)) fail("INVALID_INPUT", `invalid tool mode "${String(mode)}"`, {});
  const names = [];
  for (const entry of Array.isArray(catalogNames) ? catalogNames : []) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (typeof name === "string" && modelToolAllowed(mode, name)) names.push(name);
  }
  return Object.freeze(names);
}

/** 只读能力总览：各注入站点门控判定 + 当前模式可见工具。 */
export function describeReadCapabilities({ subject, runtime, toolMode, catalogNames = [] } = {}) {
  const normalizedSubject = normalizeReadSubject(subject);
  const normalizedRuntime = normalizeRuntime(runtime);
  const gate = (site) => resolveReadGate(site, { subject: normalizedSubject, runtime: normalizedRuntime });
  return Object.freeze({
    subject: normalizedSubject,
    gates: Object.freeze({
      personaSection: gate(READ_SITES.SECTION_PERSONA),
      coreSection: gate(READ_SITES.SECTION_CORE),
      assemble: gate(READ_SITES.ASSEMBLE),
      preStep: gate(READ_SITES.PRE_STEP),
      read: gate(READ_SITES.READ),
    }),
    tools: Object.freeze({
      mode: toolMode,
      visible: visibleToolNames(toolMode, catalogNames),
    }),
  });
}

/**
 * Spark 投递计划（纯只读）：复用 0.6 生产同源的两个纯函数，不 commitDelivery、
 * 不写 l2 账本、不 createUserMessage。
 */
export function planSparkDelivery({
  scopeId,
  sessionId,
  contextEpoch,
  sparks,
  seenKeys = [],
  userText,
  maxSeeds,
  maxRelated,
  maxChars,
} = {}) {
  const match = matchSparks({ scopeId, userText, sparks, seenKeys, sessionId, contextEpoch, maxSeeds, maxRelated });
  const delivery = buildSparkAttachment({ scopeId, sessionId, contextEpoch, match, maxChars });
  return Object.freeze({ match, delivery });
}

/**
 * 只读上下文编排（宿主无关）：产出可逐项对比的快照，不产生任何副作用。
 *
 * trusted: { subject, runtime, settings:{toolMode,budgets} } — 只能由宿主适配层构造；
 * request: { kind: "context"|"persona"|"core"|"directory"|"spark-plan"|"tools", message? }；
 * io: { listToolNames, resolveScope, isScopeReady?, readPersona, readCore, listTopics, listSparks, readSparkLedger }
 *     — 宿主注入的只读原语。isScopeReady 可选：作用域资源尚未就绪时返回
 *       unavailable:"scope-not-ready" 与空业务字段，不触发任何初始化/写盘。
 */
export async function readOnlyContext({ trusted, request = {}, io } = {}) {
  const subject = normalizeReadSubject(trusted?.subject);
  const runtime = normalizeRuntime(trusted?.runtime);
  const settings = trusted?.settings ?? {};
  const toolMode = settings.toolMode;
  const kind = typeof request?.kind === "string" ? request.kind : "context";
  if (!["context", "persona", "core", "directory", "spark-plan", "tools"].includes(kind)) {
    fail("INVALID_INPUT", `unknown read context kind "${String(kind)}"`, {});
  }
  const gateOf = (site) => resolveReadGate(site, { subject, runtime });
  const gates = Object.freeze({
    personaSection: gateOf(READ_SITES.SECTION_PERSONA),
    coreSection: gateOf(READ_SITES.SECTION_CORE),
    assemble: gateOf(READ_SITES.ASSEMBLE),
    preStep: gateOf(READ_SITES.PRE_STEP),
    read: gateOf(READ_SITES.READ),
  });
  const snapshot = {
    kind,
    subject,
    gates,
    scope: null,
    unavailable: null,
    persona: null,
    core: null,
    directory: null,
    tools: null,
    sparkPlan: null,
  };
  const catalog = typeof io?.listToolNames === "function" ? await io.listToolNames() : [];
  // 工具可见名单：subagent 仅保留允许查公开 Topic 的只读工具名。
  if (kind === "tools" || kind === "context") {
    let names = visibleToolNames(toolMode, catalog);
    if (subject.subagent) {
      names = names.filter((n) => DSH_PUBLIC_READ_TOOLS.includes(n));
    }
    snapshot.tools = Object.freeze({ mode: toolMode, names });
  }
  if (kind === "tools") return snapshot;
  if (gates.read.decision !== "allow") return snapshot;
  const authorizePart = async (partRequest) => {
    if (typeof io?.authorize !== "function") return { allowed: true, binding: null };
    const decision = await io.authorize(partRequest);
    return { allowed: decision?.allowed === true, binding: decision?.binding ?? null, reason: decision?.reason ?? null };
  };
  const scope = await io.resolveScope({ sessionId: subject.sessionId, subagent: subject.subagent });
  if (scope === null || typeof scope !== "object") {
    if (typeof io?.authorize !== "function") {
      fail("INVALID_STATE", "read context scope resolution returned no scope", {});
    }
    // 策略模式下 fail-closed：未获绑定或已撤权时绝不回退默认人设/历史缓存，也不残留目录元数据与计数
    snapshot.scope = null;
    snapshot.persona = null;
    snapshot.core = null;
    snapshot.directory = null;
    snapshot.unavailable = "policy-denied";
    const want = (part) => kind === "context" || kind === part;
    if (want("spark-plan")) {
      snapshot.sparkPlan = {
        text: "",
        chars: 0,
        delivered: [],
        dropped: [],
        skipped: subject.subagent ? "subagent" : "policy-denied",
      };
    }
    return snapshot;
  }
  // 子代理不持有私有绑定信息（零私有作用域元信息泄露）
  if (!subject.subagent) {
    snapshot.scope = {
      sessionId: scope.sessionId,
      workspace: scope.workspace ?? null,
      persona: scope.persona ?? null,
      scopeId: scope.scopeId,
      ownerId: scope.ownerId ?? null,
      generation: scope.generation,
      source: scope.source,
    };
  }
  // REWORK R2：只读入口绝不为未预热作用域调用 resourcesFor（那会建目录/写
  // groups.json/起后台队列）。作用域资源未就绪时明确返回不可读快照，不读任何卡。
  if (!subject.subagent && typeof io?.isScopeReady === "function" && !(await io.isScopeReady(scope.scopeId))) {
    snapshot.unavailable = "scope-not-ready";
    return snapshot;
  }
  const want = (part) => kind === "context" || kind === part;
  if (want("persona")) {
    if (subject.subagent) {
      snapshot.persona = null;
      if (kind === "persona") snapshot.unavailable = "subagent-forbidden";
    } else {
      const auth = await authorizePart({
        action: "read",
        resource: { kind: "persona", key: scope.persona ?? null, visibility: null },
      });
      if (auth.allowed) {
        const persona = await io.readPersona(scope.scopeId);
        snapshot.persona = { name: persona?.name ?? null, text: persona?.text ?? null };
      } else {
        snapshot.persona = null;
        if (kind === "persona") snapshot.unavailable = auth.reason ?? "policy-denied";
      }
    }
  }
  if (want("core")) {
    if (subject.subagent) {
      snapshot.core = null;
      if (kind === "core") snapshot.unavailable = "subagent-forbidden";
    } else {
      const auth = await authorizePart({
        action: "read",
        resource: { kind: "core", key: null, visibility: null },
      });
      if (auth.allowed) {
        const view = await io.readCore(scope.scopeId);
        const text = typeof view?.text === "string" ? view.text : "";
        snapshot.core = {
          text,
          body: typeof view?.body === "string" ? view.body : text,
          revision: view?.revision ?? null,
        };
      } else {
        snapshot.core = null;
        if (kind === "core") snapshot.unavailable = auth.reason ?? "policy-denied";
      }
    }
  }
  if (want("directory")) {
    const rawRows = subject.subagent && typeof io?.listPublicTopics === "function"
      ? await io.listPublicTopics(scope.scopeId)
      : await io.listTopics(scope.scopeId);
    const filteredTopics = [];
    for (const topic of Array.isArray(rawRows) ? rawRows : []) {
      const isPublic = isTopicExplicitlyPublic(topic);
      if (subject.subagent && !isPublic) continue;
      const auth = await authorizePart({
        action: "read",
        resource: {
          kind: "topic",
          key: topic.key,
          visibility: isPublic ? "public" : "private",
        },
      });
      if (!auth.allowed) continue;
      filteredTopics.push({
        key: topic.key,
        title: topic.title ?? "",
        summary: topic.summary ?? "",
        scopeId: topic.scopeId ?? scope.scopeId,
        archived: topic.archived === true,
        ...(isPublic ? { visibility: "public" } : {}),
      });
    }
    snapshot.directory = {
      total: filteredTopics.length,
      topics: filteredTopics,
    };
  }
  if (want("spark-plan")) {
    const message = typeof request?.message === "string" ? request.message.trim() : "";
    if (subject.subagent) {
      snapshot.sparkPlan = { text: "", chars: 0, delivered: [], dropped: [], skipped: "subagent" };
    } else if (message.length === 0) {
      snapshot.sparkPlan = { text: "", chars: 0, delivered: [], dropped: [], skipped: "no-user-text" };
    } else if (!runtime.l2Enabled) {
      snapshot.sparkPlan = { text: "", chars: 0, delivered: [], dropped: [], skipped: "l2-disabled" };
    } else {
      const auth = await authorizePart({
        action: "read",
        resource: { kind: "spark", key: null, visibility: null },
      });
      if (!auth.allowed) {
        snapshot.sparkPlan = { text: "", chars: 0, delivered: [], dropped: [], skipped: auth.reason ?? "policy-denied" };
      } else {
        const sparks = await io.listSparks(scope.scopeId);
        const ledger = await io.readSparkLedger(scope.scopeId, scope.sessionId);
        const plan = planSparkDelivery({
          scopeId: scope.scopeId,
          sessionId: scope.sessionId,
          contextEpoch: ledger?.contextEpoch,
          sparks,
          seenKeys: ledger?.seenKeys,
          userText: message,
          maxSeeds: settings.budgets?.spark?.seedCount,
          maxRelated: settings.budgets?.spark?.linkCount,
          maxChars: settings.budgets?.spark?.maxChars,
        });
        snapshot.sparkPlan = {
          text: plan.delivery.text,
          chars: plan.delivery.chars,
          delivered: plan.delivery.delivered.map((entry) => ({ ...entry })),
          dropped: Array.isArray(plan.delivery.dropped) ? plan.delivery.dropped.map((entry) => ({ ...entry })) : [],
          skipped: null,
        };
      }
    }
  }
  return snapshot;
}

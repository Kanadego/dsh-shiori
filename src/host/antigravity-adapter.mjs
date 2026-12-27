// Shiori 0.7-02 (T04/T07/T08) · Antigravity 宿主适配层。
//
// 职责：
// - 从 Antigravity 可信事件（Hook stdin / MCP _meta）提取宿主无关 ctx，缺失值一律 null；
// - 严格隔离模型载荷，任何模型传参中的身份/作用域/路径/授权字段一律拒绝；
// - 规范化工作区路径（single / none / unknown / multi），识别 junction 与别名；
// - 注入 bindingPolicy 与只读 reader，缺策略或宿主凭据时默认拒绝私有访问（绝不用模拟身份回退）；
// - 守住只读档位（full/standard/lite）、禁写、禁用会话中途切卡、子代理降权公开 Topic；
// - 管理 Antigravity 会话运行态（同轮不重复注入、新人设仅新会话采用、记录读到与注入时点）。
//
// 硬边界：本模块不静态依赖其他未合并单的文件（binding.mjs / access-policy.mjs / binding-store.mjs）。

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { promises as fsp, statSync } from "node:fs";
import path from "node:path";

import { resolveWithLinks } from "../storage/path-canon.mjs";
import { atomicReplace, readFileOrNull } from "../storage/fsutil.mjs";
import { modelToolAllowed, projectHostTools, TOOL_MODES } from "../plugin/tool-surface.mjs";
import { planSparkDelivery } from "./read-context.mjs";
import { resolveTopicArg, createCompatTools, createTopicCreateTool } from "./tools.mjs";
import { readCoreBudget } from "../storage/core-budget.mjs";
import { createShioriService } from "../service/index.mjs";
import { createPersonaAdapter } from "../plugin/persona.mjs";
import { createConflictStore } from "../storage/conflict-store.mjs";
import { createSparkTools } from "../sparks/tools.mjs";
import { openSparkStore } from "../sparks/store.mjs";
import { createColdSearch } from "../forgetting/cold-search.mjs";
import { createEditBaselineTracker } from "./edit-baseline.mjs";

export const HOST_NAME = "antigravity";

/** 纯只读工具全集（受 toolMode 进一步过滤）。 */
export const READ_ONLY_TOOL_NAMES = Object.freeze([
  "soul_read",
  "memory_read",
  "memory_search",
  "memory_list_topics",
  "spark_read",
  "spark_graph",
]);

/** 显式拒绝的写工具、切卡与授权管理名。 */
export const FORBIDDEN_WRITE_OR_ADMIN_TOOLS = Object.freeze([
  "soul_update",
  "memory_append",
  "memory_rewrite",
  "core_write",
  "topic_append",
  "topic_create",
  "group_manage",
  "spark_save",
  "spark_update",
  "spark_forget",
  "spark_feedback",
  "spark_link",
  "spark_unlink",
  "switch_persona",
  "persona_switch",
  "authorize",
  "grant_access",
  "revoke_access",
  "resolve_conflict",
]);

/** Antigravity 受控双向写模式下仍永久禁止的高危工具（管理/销毁/裁决/切卡）。 */
export const HOST_SAFETY_FORBIDDEN_TOOLS = Object.freeze([
  "group_manage", "spark_forget", "switch_persona", "persona_switch",
  "authorize", "grant_access", "revoke_access", "resolve_conflict",
]);
const ALL_BASELINE_HOST_TOOL_NAMES = Object.freeze([
  "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
  "core_write", "topic_append", "topic_create", "memory_list_topics", "group_manage",
  "spark_save", "spark_read", "spark_update", "spark_forget", "spark_feedback",
  "spark_graph", "spark_link", "spark_unlink",
]);
const READ_ONLY_TOOL_SET = new Set(READ_ONLY_TOOL_NAMES);
const AG_PERSONA_MAX_CHARS = 12000;
const AG_PERSONA_HARD_LIMIT = 60000;

/** 0.7-08：即使经只读工具入口也一律按 FORBIDDEN 拒绝的权限/特权键。 */
const FORBIDDEN_PRIVILEGE_ARG_KEYS = new Set([
  "access",
  "admin",
  "trustedAdmin",
  "isAdmin",
  "management",
  "trustedManagement",
  "actor",
  "editor",
  "authGen",
  "editBaseline",
  "baseRevision",
]);

/** 模型参数里禁止出现的身份/作用域/越权字段。 */
const FORBIDDEN_IDENTITY_ARG_KEYS = new Set([
  "scope",
  "scopeId",
  "root",
  "dataRoot",
  "stateRoot",
  "ownerId",
  "persona",
  "personaId",
  "sessionId",
  "rootSessionId",
  "parentSessionId",
  "workspace",
  "workspacePaths",
  "role",
  "libraryId",
  "storeId",
  "authorize",
  "binding",
  "epoch",
  "expectedEpoch",
  "host",
  "turnId",
  ...FORBIDDEN_PRIVILEGE_ARG_KEYS,
]);

const VALID_EVENTS = new Set(["session-start", "turn", "tool", "resume", "compact"]);

function makeError(code, message, details) {
  const error = new Error(message);
  error.name = "ShioriError";
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 && value.isWellFormed();
}

function hasControlChars(value) {
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x1f || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) return true;
  }
  return false;
}

function isExtendedWindowsAlias(value) {
  return /^\\\\[?.]\\/.test(value);
}

/**
 * 规范化单个绝对工作区路径（解析 junction / symlink，拒绝相对路径与 Windows 扩展命名空间路径）。
 * 若路径不存在于磁盘但祖先存在，resolveWithLinks 仍返回解析路径；若已存在但非目录则返回 null。
 */
function canonicalizeWorkspaceEntry(raw) {
  if (typeof raw !== "string" || raw.length === 0 || !raw.isWellFormed() || hasControlChars(raw)) {
    return null;
  }
  if (isExtendedWindowsAlias(raw) || !path.isAbsolute(raw)) {
    return null;
  }
  let resolved;
  try {
    resolved = resolveWithLinks(path.resolve(raw));
  } catch {
    return null;
  }
  try {
    const st = statSync(resolved);
    if (!st.isDirectory()) return null;
  } catch (error) {
    if (error?.code !== "ENOENT") return null;
  }
  return resolved;
}

/**
 * 校验并恢复由受信宿主 SessionStart 持久化的工作区（仅限 single/none）。
 */
function normalizeTrustedBoundWorkspace(raw) {
  if (!isPlainRecord(raw)) return null;
  if (raw.kind === "none") return Object.freeze({ kind: "none" });
  if (raw.kind === "single" && typeof raw.path === "string") {
    const canonical = canonicalizeWorkspaceEntry(raw.path);
    if (canonical !== null) {
      return Object.freeze({ kind: "single", path: canonical });
    }
  }
  if (raw.kind === "multi" && Array.isArray(raw.paths) && raw.paths.length > 0) {
    const resolved = [];
    for (const entry of raw.paths) {
      const canonical = canonicalizeWorkspaceEntry(entry);
      if (canonical === null) return null;
      resolved.push(canonical);
    }
    return Object.freeze({ kind: "multi", paths: Object.freeze(resolved) });
  }
  return null;
}

/**
 * 将宿主提供的 workspacePaths 转换为公共约定的 workspace 结构。
 */
export function normalizeWorkspacePaths(workspacePaths) {
  if (!Array.isArray(workspacePaths)) {
    return Object.freeze({ kind: "unknown" });
  }
  if (workspacePaths.length === 0) {
    return Object.freeze({ kind: "none" });
  }
  const resolved = [];
  for (const entry of workspacePaths) {
    const canonical = canonicalizeWorkspaceEntry(entry);
    if (canonical === null) {
      return Object.freeze({ kind: "unknown" });
    }
    resolved.push(canonical);
  }
  if (resolved.length === 1) {
    return Object.freeze({ kind: "single", path: resolved[0] });
  }
  return Object.freeze({ kind: "multi", paths: Object.freeze(resolved) });
}

function deriveRole(sessionId, rootSessionId, parentSessionId) {
  if (parentSessionId !== null) return "subagent";
  if (sessionId !== null && rootSessionId !== null) {
    return rootSessionId === sessionId ? "main" : "subagent";
  }
  return "unknown";
}

function normalizeHookEvent(payload) {
  const name = payload?.hookEventName;
  if (name === "SessionStart") return "session-start";
  if (name === "Resume") return "resume";
  if (name === "Compact") return "compact";
  if (name === "PreInvocation") {
    if (payload?.lifecycle === "resume") return "resume";
    if (payload?.lifecycle === "compact") return "compact";
    return "turn";
  }
  return null;
}

function normalizeHookTurnId(payload) {
  if (nonEmptyString(payload?.turnId)) return payload.turnId;
  if (Number.isInteger(payload?.initialNumSteps) && payload.initialNumSteps >= 0) {
    return `step:${payload.initialNumSteps}`;
  }
  return null;
}

/**
 * 从 Antigravity Hook stdin payload 构造公共约定的可信上下文 ctx。
 */
export function extractHookContext(payload, hostConfig = {}) {
  const p = isPlainRecord(payload) ? payload : {};
  const sessionId = nonEmptyString(p.conversationId) ? p.conversationId : null;
  const rootSessionId = nonEmptyString(p.rootConversationId) ? p.rootConversationId : null;
  const parentSessionId = nonEmptyString(p.parentConversationId) ? p.parentConversationId : null;
  const role = deriveRole(sessionId, rootSessionId, parentSessionId);
  const workspace = p.workspacePaths !== undefined
    ? normalizeWorkspacePaths(p.workspacePaths)
    : (hostConfig.workspace ?? Object.freeze({ kind: "unknown" }));
  const event = VALID_EVENTS.has(hostConfig.event) ? hostConfig.event : (normalizeHookEvent(p) ?? "turn");
  const turnId = normalizeHookTurnId(p);

  return Object.freeze({
    libraryId: nonEmptyString(hostConfig.libraryId) ? hostConfig.libraryId : null,
    host: HOST_NAME,
    storeId: nonEmptyString(hostConfig.storeId) ? hostConfig.storeId : null,
    sessionId,
    rootSessionId,
    role,
    workspace,
    event,
    turnId,
  });
}

/**
 * 从 MCP params._meta 构造公共约定的可信上下文 ctx（绝不读取 params.arguments）。
 */
export function extractMcpContext(meta, hostConfig = {}) {
  const m = isPlainRecord(meta) ? meta : {};
  const sessionId = nonEmptyString(m["antigravity.google/conversation_id"])
    ? m["antigravity.google/conversation_id"]
    : null;
  const rootSessionId = nonEmptyString(m["antigravity.google/root_conversation_id"])
    ? m["antigravity.google/root_conversation_id"]
    : null;
  const parentSessionId = nonEmptyString(m["antigravity.google/parent_conversation_id"])
    ? m["antigravity.google/parent_conversation_id"]
    : null;
  const role = deriveRole(sessionId, rootSessionId, parentSessionId);
  const workspace = hostConfig.workspace ?? Object.freeze({ kind: "unknown" });
  const event = VALID_EVENTS.has(hostConfig.event) ? hostConfig.event : "tool";
  const turnId = nonEmptyString(m["antigravity.google/turn_id"])
    ? m["antigravity.google/turn_id"]
    : null;

  return Object.freeze({
    libraryId: nonEmptyString(hostConfig.libraryId) ? hostConfig.libraryId : null,
    host: HOST_NAME,
    storeId: nonEmptyString(hostConfig.storeId) ? hostConfig.storeId : null,
    sessionId,
    rootSessionId,
    role,
    workspace,
    event,
    turnId,
  });
}

/** 校验工具参数：拒绝非对象、未声明参数与一切身份/作用域/特权字段。
 * 0.7-08：特权键任何入口都按 FORBIDDEN 拒绝；旧身份键默认保持 INVALID_INPUT
 * 以兼容只读适配器既有契约，受控双向写路径传入 forbiddenCode="FORBIDDEN" 时统一
 * 升级为 FORBIDDEN。allowedKeys 必须来自工具实际声明的 inputSchema，绝不再从
 * 调用方参数反推白名单。 */
export function assertCleanToolArgs(args, toolName, allowedKeys = [], forbiddenCode = "INVALID_INPUT") {
  const a = args === undefined || args === null ? {} : args;
  if (!isPlainRecord(a)) {
    throw makeError("INVALID_INPUT", `${toolName}: arguments must be a plain object`, { tool: toolName });
  }
  const allowedSet = new Set(allowedKeys);
  for (const key of Object.keys(a)) {
    if (FORBIDDEN_IDENTITY_ARG_KEYS.has(key)) {
      const code = FORBIDDEN_PRIVILEGE_ARG_KEYS.has(key) ? "FORBIDDEN" : forbiddenCode;
      throw makeError(
        code,
        `${toolName}: "${key}" cannot be passed in tool arguments; identity comes from trusted host context`,
        { tool: toolName, key },
      );
    }
    if (!allowedSet.has(key)) {
      throw makeError(
        "INVALID_INPUT",
        `${toolName}: unknown argument "${key}"`,
        { tool: toolName, key },
      );
    }
  }
  return a;
}

function validateBindingPolicy(policy) {
  if (policy === undefined || policy === null) return null;
  if (typeof policy !== "object"
    || typeof policy.preview !== "function"
    || typeof policy.bind !== "function"
    || typeof policy.authorize !== "function"
    || typeof policy.switchPersona !== "function") {
    throw makeError(
      "INVALID_INPUT",
      "bindingPolicy must expose async preview, bind, authorize, and switchPersona methods",
      {},
    );
  }
  return policy;
}

function isValidPrivateBinding(binding) {
  return isPlainRecord(binding)
    && nonEmptyString(binding.scopeId)
    && (binding.personaId === null || nonEmptyString(binding.personaId))
    && Number.isInteger(binding.epoch)
    && binding.epoch >= 0;
}

function digestText(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function ownershipOf(ctx) {
  return {
    libraryId: nonEmptyString(ctx?.libraryId) ? ctx.libraryId : null,
    host: nonEmptyString(ctx?.host) ? ctx.host : HOST_NAME,
    storeId: nonEmptyString(ctx?.storeId) ? ctx.storeId : null,
    sessionId: nonEmptyString(ctx?.sessionId) ? ctx.sessionId : null,
    rootSessionId: nonEmptyString(ctx?.rootSessionId) ? ctx.rootSessionId : null,
  };
}

function hasCompleteSessionOwner(owner) {
  return isPlainRecord(owner) && owner.sessionId !== null && owner.rootSessionId !== null;
}

function ownerMatches(a, b) {
  return isPlainRecord(a)
    && isPlainRecord(b)
    && a.libraryId === b.libraryId
    && a.host === b.host
    && a.storeId === b.storeId
    && a.sessionId === b.sessionId
    && a.rootSessionId === b.rootSessionId;
}

function matchingBindingState(existing, binding) {
  if (!isPlainRecord(existing) || !isPlainRecord(existing.bindingScope) || !isPlainRecord(binding)) {
    return null;
  }
  if (existing.bindingScope.scopeId !== binding.scopeId) return null;
  if (existing.bindingScope.personaId !== binding.personaId) return null;
  if (existing.adoptedPersona && existing.adoptedPersona.personaId !== binding.personaId) return null;
  return existing;
}

function createSessionStateStore({ stateDir }) {
  const memory = new Map();

  function keyFor(owner) {
    return digestText(JSON.stringify([
      owner.libraryId,
      owner.host,
      owner.storeId,
      owner.sessionId,
      owner.rootSessionId,
    ]));
  }

  function filePathFor(key) {
    return path.join(stateDir, "ag-sessions", `${key}.json`);
  }

  function validateLoadedState(parsed, owner) {
    if (!isPlainRecord(parsed)) return null;
    if (!ownerMatches(parsed.ownership, owner)) return null;
    if (!isPlainRecord(parsed.bindingScope) || !nonEmptyString(parsed.bindingScope.scopeId)) return null;
    if (parsed.bindingScope.personaId !== null && !nonEmptyString(parsed.bindingScope.personaId)) return null;
    return parsed;
  }

  async function read(owner) {
    if (!hasCompleteSessionOwner(owner)) return null;
    const key = keyFor(owner);
    if (typeof stateDir !== "string" || stateDir.length === 0) {
      if (!memory.has(key)) return null;
      return validateLoadedState(structuredClone(memory.get(key)), owner);
    }
    const file = filePathFor(key);
    const bytes = await readFileOrNull(file);
    if (bytes === null) return null;
    try {
      const parsed = JSON.parse(bytes.toString("utf8"));
      return validateLoadedState(parsed, owner);
    } catch {
      return null;
    }
  }

  async function write(owner, state) {
    if (!hasCompleteSessionOwner(owner)) return;
    const key = keyFor(owner);
    const record = {
      ...state,
      ownership: { ...owner },
    };
    if (typeof stateDir !== "string" || stateDir.length === 0) {
      memory.set(key, structuredClone(record));
      return;
    }
    const file = filePathFor(key);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await atomicReplace(file, Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8"));
  }

  return { read, write };
}

const MAX_TRANSCRIPT_SCAN_BYTES = 2 * 1024 * 1024;

/**
 * 增量扫描 Antigravity transcript.jsonl，检测是否出现了新的上下文压缩 CHECKPOINT。
 * 仅读取上次记录偏移量之后的新增字节；文件不存在或不可读时安全降级为未压缩。
 */
async function scanTranscriptCompaction(transcriptPath, prevState) {
  const prevStep = Number.isInteger(prevState?.lastCompactionStep) ? prevState.lastCompactionStep : -1;
  const prevOffset = Number.isInteger(prevState?.lastTranscriptOffset) && prevState.lastTranscriptOffset >= 0
    ? prevState.lastTranscriptOffset
    : 0;
  if (typeof transcriptPath !== "string" || transcriptPath.trim().length === 0) {
    return { compacted: false, checkpointStep: prevStep, nextOffset: prevOffset };
  }
  const filePath = transcriptPath.trim();
  let st;
  try {
    st = await fsp.stat(filePath);
  } catch {
    return { compacted: false, checkpointStep: prevStep, nextOffset: prevOffset };
  }
  if (!st.isFile()) {
    return { compacted: false, checkpointStep: prevStep, nextOffset: prevOffset };
  }
  if (st.size === prevOffset) {
    return { compacted: false, checkpointStep: prevStep, nextOffset: prevOffset };
  }
  let startOffset = st.size < prevOffset ? 0 : prevOffset;
  let skippedHeadPartialLine = false;
  if (st.size - startOffset > MAX_TRANSCRIPT_SCAN_BYTES) {
    startOffset = st.size - MAX_TRANSCRIPT_SCAN_BYTES;
    skippedHeadPartialLine = true;
  }
  const readLen = st.size - startOffset;
  if (readLen <= 0) {
    return { compacted: false, checkpointStep: prevStep, nextOffset: st.size };
  }
  let fh = null;
  let buf;
  try {
    fh = await fsp.open(filePath, "r");
    buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const { bytesRead } = await fh.read(buf, totalRead, readLen - totalRead, startOffset + totalRead);
      if (bytesRead <= 0) break;
      totalRead += bytesRead;
    }
    if (totalRead < readLen) {
      buf = buf.subarray(0, totalRead);
    }
  } catch {
    return { compacted: false, checkpointStep: prevStep, nextOffset: prevOffset };
  } finally {
    if (fh !== null) {
      await fh.close().catch(() => {});
    }
  }

  let scanBuf = buf;
  let nextOffset = startOffset + buf.length;
  const lastNewlineIdx = buf.lastIndexOf(0x0a);
  if (lastNewlineIdx >= 0) {
    scanBuf = buf.subarray(0, lastNewlineIdx);
    nextOffset = startOffset + lastNewlineIdx + 1;
  } else {
    // 尚未写完换行符：若是合法单行 JSON 仍解析并推进，否则保守不推进偏移量。
    try {
      JSON.parse(buf.toString("utf8"));
    } catch {
      return { compacted: false, checkpointStep: prevStep, nextOffset: startOffset };
    }
  }

  let text = scanBuf.toString("utf8");
  if (skippedHeadPartialLine) {
    const firstNl = text.indexOf("\n");
    text = firstNl >= 0 ? text.slice(firstNl + 1) : "";
  }

  let maxStep = prevStep;
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine || !rawLine.includes("CHECKPOINT")) continue;
    let rec;
    try {
      rec = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (rec?.type !== "CHECKPOINT") continue;
    const step = Number.isInteger(rec.step_index)
      ? rec.step_index
      : (Number.isInteger(rec.stepIndex) ? rec.stepIndex : maxStep + 1);
    if (step > maxStep) {
      maxStep = step;
    }
  }

  return {
    compacted: maxStep > prevStep,
    checkpointStep: maxStep,
    nextOffset,
  };
}

function coreDigestOf(core) {
  if (!core || typeof core.text !== "string") return null;
  const trimmed = core.text.trimEnd();
  return trimmed.trim().length > 0 ? digestText(trimmed) : null;
}

function buildInjectedText({ persona, core, sparkPlan }) {
  const parts = [];
  if (persona && typeof persona.text === "string" && persona.text.trim().length > 0) {
    parts.push(`<!-- shiori:persona -->\n${persona.text.trimEnd()}`);
  }
  if (core && typeof core.text === "string" && core.text.trim().length > 0) {
    parts.push(`<!-- shiori:core -->\n${core.text.trimEnd()}`);
  }
  if (sparkPlan && typeof sparkPlan.text === "string" && sparkPlan.text.trim().length > 0) {
    parts.push(sparkPlan.text.trimEnd());
  }
  return parts.join("\n\n");
}

function formatReadOnlyToolDefinitions(toolMode) {
  const defs = [
    {
      name: "soul_read",
      description: "Read the persona card bound to the current authorized session (read-only).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "memory_read",
      description: "Read rendered core memory (no arguments), a visible topic body (topic key), or a group member directory (group key in private scope).",
      inputSchema: {
        type: "object",
        properties: {
          topic: { type: "string", description: "Optional topic or group key. Omit for core view." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "memory_search",
      description: "Lexical keyword search over visible topics (summaries only). Subagents and unauthenticated callers only search public topics.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keywords." },
          limit: { type: "integer", minimum: 1, maximum: 20, description: "Max results (1-20, default 5)." },
          includeArchived: { type: "boolean", description: "Include archived spark cold matches when privately authorized." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    {
      name: "memory_list_topics",
      description: "List metadata of visible topics without full bodies.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "spark_read",
      description: "Read one spark card by id in the authorized private scope (read-only).",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Spark card id." },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    {
      name: "spark_graph",
      description: "Read spark graph scale summary for the authorized private scope (no card bodies, IDs, or titles).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
  ];
  return defs
    .filter((def) => modelToolAllowed(toolMode, def.name))
    .map((def) => ({
      ...def,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    }));
}

/**
 * 创建 Antigravity 宿主适配器。
 *
 * @param {object} opts
 * @param {object|null} [opts.bindingPolicy] 受信宿主注入的绑定与权限策略
 * @param {object|null} [opts.reader] 只读库读取器（createAntigravityReader 产物）
 * @param {string} [opts.toolMode] 工具档位："full" | "standard" | "lite"（默认 "standard"）
 * @param {string|null} [opts.libraryId] 受信库标识
 * @param {string|null} [opts.storeId] 受信存储标识
 * @param {string|null} [opts.stateDir] Antigravity 会话状态落盘目录（绝不传 dataRoot）
 * @param {boolean} [opts.l2Enabled] 是否在 PreInvocation 做只读 Spark 规划（默认 false）
 * @param {object} [opts.sparkBudgets] Spark 预算 { seedCount, linkCount, maxChars }
 * @param {() => Date} [opts.now] 时钟注入
 */
export function createAntigravityAdapter({
  bindingPolicy = null,
  reader = null,
  toolMode = "standard",
  libraryId = null,
  storeId = null,
  stateDir = null,
  l2Enabled = false,
  sparkBudgets = {},
  personaMaxChars = null,
  writeCoordinator = null,
  writeMode = undefined,
  editSession = {},
  now = () => new Date(),
} = {}) {
  if (!TOOL_MODES.includes(toolMode)) {
    throw makeError("INVALID_INPUT", `invalid toolMode "${String(toolMode)}"`, { toolMode });
  }
  const policy = validateBindingPolicy(bindingPolicy);
  if (writeMode !== undefined && writeMode !== null && typeof writeMode !== "string") {
    throw makeError("INVALID_INPUT", "writeMode must be a string", {});
  }
  const requestedWriteMode = writeMode === undefined || writeMode === null
    ? (writeCoordinator !== null && writeCoordinator !== undefined ? "controlled" : "read-only")
    : writeMode;
  if (writeCoordinator !== null && writeCoordinator !== undefined && typeof writeCoordinator.runTransaction !== "function") {
    throw makeError("INVALID_INPUT", "writeCoordinator must expose runTransaction()", {});
  }
  // 未传 writeCoordinator 或 writeMode==="read-only" 时，整套只读契约逐字节不变。
  const writeEnabled = writeCoordinator !== null && writeCoordinator !== undefined && requestedWriteMode !== "read-only";
  const effectiveWriteMode = writeEnabled ? "controlled" : "read-only";
  const effectivePersonaMaxChars = Number.isInteger(personaMaxChars) && personaMaxChars >= 1 && personaMaxChars <= AG_PERSONA_HARD_LIMIT
    ? personaMaxChars
    : AG_PERSONA_MAX_CHARS;
  const sessions = createSessionStateStore({ stateDir });
  const timings = [];
  const clockIso = () => now().toISOString();
  const explicitLibraryId = nonEmptyString(libraryId) ? libraryId : null;
  let derivedLibraryId = undefined;

  async function resolveLibraryId() {
    if (explicitLibraryId !== null) return explicitLibraryId;
    if (derivedLibraryId !== undefined) return derivedLibraryId;
    if (reader && typeof reader.inspectMeta === "function") {
      try {
        const meta = await reader.inspectMeta();
        derivedLibraryId = nonEmptyString(meta?.libraryId) ? meta.libraryId : null;
        return derivedLibraryId;
      } catch {
        derivedLibraryId = null;
        return null;
      }
    }
    derivedLibraryId = null;
    return null;
  }

  async function clearSessionBoundWorkspace(owner, existing) {
    if (existing?.boundWorkspace != null) {
      await sessions.write(owner, {
        ...existing,
        boundWorkspace: null,
        pendingFirstTurnDedup: false,
        baselineInjected: false,
      });
    }
  }

  function recordTiming(entry) {
    timings.push(entry);
    if (timings.length > 200) timings.shift();
  }

  function hostConfigWith(overrides = {}) {
    return {
      libraryId: overrides.libraryId ?? explicitLibraryId,
      storeId: overrides.storeId ?? storeId,
      workspace: overrides.workspace,
      event: overrides.event,
    };
  }

  /**
   * 权限裁决（宿主自守底线 + bindingPolicy 实时复核；权限检查优先于缓存）。
   */
  async function authorize(ctx, request) {
    const action = request?.action;
    const resource = request?.resource ?? { kind: "topic", key: null, visibility: "private" };
    const expectedEpoch = request?.expectedEpoch ?? null;

    // 1) 宿主守卫：只读模式禁一切写/裁决/管理；受控写模式只放行 action="write"，
    //    裁决与管理永远保留在人工面板，模型不可越过。
    if (action === "resolve" || action === "manage") {
      return { allowed: false, reason: writeEnabled ? "antigravity-admin-forbidden" : "antigravity-readonly-phase", binding: null };
    }
    if (action === "write" && !writeEnabled) {
      return { allowed: false, reason: "antigravity-readonly-phase", binding: null };
    }

    const isPublicTopicRead = (action === "read" || action === "search")
      && resource.kind === "topic"
      && resource.visibility === "public";

    // 2) 宿主守卫：子代理与缺失身份/非 main 角色绝不越权获取注入或私有资源。
    if (ctx.role !== "main" || ctx.sessionId === null || ctx.rootSessionId === null) {
      if (!isPublicTopicRead) {
        return {
          allowed: false,
          reason: ctx.role === "subagent" ? "subagent-private-denied" : "missing-host-credentials",
          binding: null,
        };
      }
    }

    // 3) 独立包缺策略时默认拒绝私有访问（绝不用模拟身份回退）。
    if (policy === null) {
      if (isPublicTopicRead) {
        return { allowed: true, reason: "public-only-no-policy", binding: null };
      }
      return { allowed: false, reason: "missing-binding-policy", binding: null };
    }

    // 4) 实时委托 bindingPolicy.authorize(ctx, request)（不信任缓存跳过）。
    const decision = await policy.authorize(ctx, {
      action,
      resource: {
        kind: resource.kind,
        key: resource.key ?? null,
        visibility: resource.visibility === "public" ? "public" : "private",
      },
      expectedEpoch,
    });

    if (!decision || decision.allowed !== true) {
      return {
        allowed: false,
        reason: typeof decision?.reason === "string" ? decision.reason : "denied",
        binding: null,
      };
    }

    // 5) 仅公开访问不携带私人绑定。
    if (isPublicTopicRead && decision.binding == null) {
      return {
        allowed: true,
        reason: typeof decision.reason === "string" ? decision.reason : "public",
        binding: null,
      };
    }

    // 6) 私有访问必须携带有效私人绑定 { scopeId, personaId, epoch>=0 }；否则 fail-closed。
    if (!isValidPrivateBinding(decision.binding)) {
      if (isPublicTopicRead) {
        return { allowed: true, reason: "public", binding: null };
      }
      return { allowed: false, reason: "invalid-binding-receipt", binding: null };
    }

    return {
      allowed: true,
      reason: typeof decision.reason === "string" ? decision.reason : "allowed",
      binding: {
        scopeId: decision.binding.scopeId,
        personaId: decision.binding.personaId,
        epoch: decision.binding.epoch,
      },
    };
  }

  /**
   * 预览（只读、无副作用、不落盘）。
   */
  async function preview(rawCtxOrHookPayload) {
    const resolvedLib = await resolveLibraryId();
    const ctx = isPlainRecord(rawCtxOrHookPayload) && rawCtxOrHookPayload.host === HOST_NAME
      ? rawCtxOrHookPayload
      : extractHookContext(rawCtxOrHookPayload, hostConfigWith({ libraryId: resolvedLib }));
    if (policy === null) {
      return { allowed: false, reason: "missing-binding-policy", binding: null };
    }
    return policy.preview(ctx);
  }

  /**
   * Antigravity 禁用会话中途切卡，后端明确拒绝。
   */
  async function switchPersona(_ctx, _personaId) {
    return { allowed: false, reason: "antigravity-mid-session-switch-disabled", binding: null };
  }

  function requireReader() {
    if (!reader) {
      throw makeError("UNSUPPORTED", "Antigravity read-only reader is not configured", {});
    }
    return reader;
  }

  // ── T29: controlled dual-write support (only active when writeEnabled) ──
  const editorContext = new AsyncLocalStorage();
  const scopeContexts = new Map();
  // 同一个 MCP 进程重载工具时只继承受限的编辑记录。切库或关闭写入即丢弃，
  // 不复用旧策略、服务、授权判定或模型工具。
  const identity = JSON.stringify([reader?.dataRoot, libraryId, storeId, stateDir]);
  if (!writeEnabled || !editSession.tracker || editSession.identity !== identity) {
    editSession.identity = identity;
    editSession.tracker = writeEnabled ? createEditBaselineTracker({ now }) : null;
  }
  const tracker = editSession.tracker;
  function editorFor(ctx, binding) {
    return { actor: ctx.sessionId, sessionId: ctx.sessionId, scopeId: binding.scopeId };
  }

  async function canSearchArchived(ctx, binding) {
    const check = await authorize(ctx, { action: "search", expectedEpoch: binding.epoch,
      resource: { kind: "spark", key: null, visibility: "private" } });
    return check.allowed && check.binding?.scopeId === binding.scopeId
      && check.binding.personaId === binding.personaId && check.binding.epoch === binding.epoch;
  }
  let metadataTools = null;

  function metadataHostTools() {
    if (metadataTools !== null) return metadataTools;
    const stubService = { mutate() { throw new Error("metadata-only stub"); }, txMode: false, activeScopeId: null, editBaselineTracker: null };
    const stubStore = { save() {}, read() {}, update() {}, forget() {}, feedback() {}, listActive() {}, list() {}, graph() {} };
    const compat = createCompatTools({ service: stubService, getSessionInfo: () => ({}), config: { persona: { maxChars: effectivePersonaMaxChars } }, now });
    const topic = createTopicCreateTool({ service: stubService, getSessionInfo: () => ({}), now });
    const sparks = createSparkTools({ scopeId: "metadata", store: stubStore }).tools;
    const group = { name: "group_manage", description: "Manage topic groups in the current scope.", inputSchema: { action: { type: "string", required: true } } };
    const byName = new Map([...compat, topic, group, ...sparks].map(def => [def.name, def]));
    metadataTools = ALL_BASELINE_HOST_TOOL_NAMES.map(name => byName.get(name)).filter(Boolean);
    return metadataTools;
  }

  function projectedHostToolsFor(role) {
    return projectHostTools(metadataHostTools(), {
      mode: toolMode, host: HOST_NAME, capabilities: { noMidSessionSwitch: true, write: true },
      role: role === "subagent" ? "subagent" : "main", writeEnabled: true, personaFrozen: false,
    });
  }

  function toMcpToolDefinition(def, readOnly) {
    const raw = isPlainRecord(def.inputSchema) ? def.inputSchema : {};
    const properties = {};
    const required = [];
    for (const [key, spec] of Object.entries(raw)) {
      if (isPlainRecord(spec)) {
        const { required: req, ...rest } = spec;
        if (req === true && !required.includes(key)) required.push(key);
        properties[key] = rest;
      } else {
        properties[key] = spec;
      }
    }
    return {
      name: def.name,
      description: def.description,
      inputSchema: { type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false },
      annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false },
    };
  }

  function allowedKeysFor(def) {
    // 0.7-08 闭合：只接受该工具 inputSchema 实际声明的参数键（projectHostTools 的
    // inputSchema 是 参数名 → 规格 的扁平映射）。不再无条件追加 expectedRevision /
    // operationId，也不再把调用方实际传入的未知键加入白名单——未声明键一律
    // INVALID_INPUT，身份/特权键由 assertCleanToolArgs 先拦截。
    const schema = isPlainRecord(def?.inputSchema) ? def.inputSchema : {};
    return Object.keys(schema);
  }

  async function getScopeContext(scopeId) {
    const r = requireReader();
    const dataRoot = nonEmptyString(r.dataRoot) ? r.dataRoot : null;
    if (dataRoot === null) throw makeError("UNSUPPORTED", "Antigravity reader does not expose dataRoot for write mode", {});
    // MCP 进程可跨 DSH 重启。更新服务配置时保留此前阅读得到的编辑基准。
    const { core } = await readCoreBudget(dataRoot);
    const key = JSON.stringify(core);
    const previous = scopeContexts.get(scopeId);
    if (previous?.key === key) return previous.pending;
    const pending = (async () => {
      const clockNow = () => now();
      const conflictStore = createConflictStore({ dataRoot, now: () => clockNow().toISOString() });
      const personaAdapter = createPersonaAdapter({ dir: path.join(dataRoot, "persona"), scopeId, maxChars: effectivePersonaMaxChars }, { nowIso: () => clockNow().toISOString() });
      const base = await createShioriService({ root: dataRoot, activeScopeId: scopeId, personaAdapter, now: clockNow, createdByHost: "Antigravity",
        config: { core, persona: { maxChars: effectivePersonaMaxChars } },
        txMode: true, conflictMode: true, conflictStore, editBaselineTracker: tracker,
        getToolIntent: () => editorContext.getStore()?.intent });
      const getSessionInfo = () => editorContext.getStore() ?? { actor: null, sessionId: null, scopeId };
      const sparkStore = await openSparkStore({ root: dataRoot, scopeId });
      const coldSearch = createColdSearch({ store: sparkStore, scopeId });
      const service = {
        ...base,
        async searchArchived(query) {
          const { items } = await coldSearch.search({ query, limit: 20 });
          return items.map(({ id, title, summary }) => ({
            key: id, title, summary, scopeId, score: null, scoreKind: "spark-cold", state: "archived",
          }));
        },
        async mutate(...args) {
          const result = await base.mutate(...args);
          if (result.committed && !result.replayed) {
            for (const change of result.changes ?? []) {
              // 写入已完成。读回失败时保留原基准，由后续 CAS 检查，不能谎报写入失败。
              await base.captureCommittedBaseline(getSessionInfo(), change).catch(() => null);
            }
          }
          return result;
        },
      };
      const compat = createCompatTools({ service, getSessionInfo, config: { persona: { maxChars: effectivePersonaMaxChars } }, now: clockNow, editBaselineTracker: service.editBaselineTracker });
      const topicTool = createTopicCreateTool({ service, getSessionInfo, now: clockNow });
      const sparkTools = createSparkTools({ scopeId, store: sparkStore }).tools;
      const toolMap = new Map();
      for (const tool of [...compat, topicTool, ...sparkTools]) toolMap.set(tool.name, tool);
      return { scopeId, dataRoot, service, personaAdapter, conflictStore, toolMap };
    })();
    scopeContexts.set(scopeId, { key, pending });
    try {
      return await pending;
    } catch (error) {
      if (scopeContexts.get(scopeId)?.pending === pending) scopeContexts.delete(scopeId);
      throw error;
    }
  }

  function writeResourceFor(name, args) {
    if (name === "soul_update") return { kind: "persona", key: null };
    if (name === "core_write") return { kind: "core", key: null };
    if (name === "memory_append" || name === "memory_rewrite") {
      const topic = typeof args?.topic === "string" && args.topic.trim().length > 0 ? args.topic : null;
      return topic === null ? { kind: "core", key: null } : { kind: "topic", key: topic };
    }
    if (name === "topic_append" || name === "topic_create") {
      const key = typeof args?.topic === "string" ? args.topic : (typeof args?.key === "string" ? args.key : null);
      return { kind: "topic", key };
    }
    return { kind: "spark", key: null };
  }

  function sanitizedWriteReceipt(name, binding, operationId, result) {
    const raw = result && typeof result === "object" ? result : {};
    const committed = raw.committed !== false && raw.projection !== "not-written" && raw.status !== "conflict" && raw.status !== "rejected";
    const committedAt = committed ? clockIso() : null;
    const visibleAt = committedAt;
    const receipt = {
      ok: committed,
      tool: name,
      scope: binding.scopeId,
      operationId: raw.operationId ?? operationId,
      committed,
      status: typeof raw.status === "string" ? raw.status : (committed ? "committed" : "not-written"),
      revision: raw.revision ?? null,
      committedAt,
      visibleAt,
      replayed: raw.replayed === true,
      injectPolicy: name === "soul_update" ? "new-session-only" : "immediate",
      projection: committed ? "written-pending-projection" : "not-written",
    };
    for (const field of ["conflictStatus", "candidateId", "frozen", "hint", "reason", "mergeAttempts", "autoRetries", "actualChars", "maxChars", "kind", "target"]) {
      if (raw[field] !== undefined) receipt[field] = raw[field];
    }
    if (name.startsWith("spark_")) {
      for (const field of ["id", "state", "vitality"]) {
        if (typeof raw[field] === "string" || raw[field] === null) receipt[field] = raw[field];
      }
    }
    if (Array.isArray(raw.changes)) {
      receipt.changes = raw.changes.map(change => ({
        kind: change?.kind ?? null,
        key: change?.key ?? null,
        afterRevision: change?.afterRevision ?? null,
      }));
    }
    return receipt;
  }

  async function executeDualTool(name, args, meta, { expectedEpoch = null, workspace } = {}) {
    if (typeof name !== "string" || name.length === 0) {
      throw makeError("INVALID_INPUT", "tool name must be a non-empty string", {});
    }
    if (HOST_SAFETY_FORBIDDEN_TOOLS.includes(name)) {
      throw makeError("FORBIDDEN", "tool \"" + name + "\" is blocked by Antigravity safety policy", { tool: name, reason: "antigravity-redline" });
    }
    const resolvedLib = await resolveLibraryId();
    const baseCtx = extractMcpContext(meta, hostConfigWith({ libraryId: resolvedLib, event: "tool", workspace }));
    const owner = ownershipOf(baseCtx);
    const sessionState = await sessions.read(owner);
    let ctx = baseCtx;
    if (workspace === undefined && baseCtx.workspace.kind === "unknown" && baseCtx.role === "main" && baseCtx.sessionId !== null && baseCtx.rootSessionId !== null) {
      const trustedWorkspace = normalizeTrustedBoundWorkspace(sessionState?.boundWorkspace);
      if (trustedWorkspace !== null) ctx = Object.freeze({ ...baseCtx, workspace: trustedWorkspace });
    }
    const projection = projectedHostToolsFor(ctx.role === "subagent" ? "subagent" : "main");
    const def = projection.tools.find(candidate => candidate.name === name);
    if (!def) {
      const trimmed = projection.trimmed.find(item => item.name === name);
      if (trimmed) {
        throw makeError("FORBIDDEN", "tool \"" + name + "\" is not available to this host/role (" + trimmed.reason + ")", { tool: name, reason: trimmed.reason });
      }
      if (ALL_BASELINE_HOST_TOOL_NAMES.includes(name) || FORBIDDEN_WRITE_OR_ADMIN_TOOLS.includes(name)) {
        if (!modelToolAllowed(toolMode, name)) {
          throw makeError("FORBIDDEN", "tool \"" + name + "\" is hidden in toolMode \"" + toolMode + "\"", { tool: name, toolMode, reason: "mode-hidden" });
        }
        throw makeError("FORBIDDEN", "tool \"" + name + "\" is blocked in Antigravity", { tool: name, reason: "host-forbidden" });
      }
      throw makeError("NOT_FOUND", "unknown tool \"" + name + "\"", { tool: name });
    }

    if (READ_ONLY_TOOL_SET.has(name)) {
      if (ctx.role === "main") {
        const cleanArgs = isPlainRecord(args) ? args : {};
        const topicForRead = typeof cleanArgs.topic === "string" && cleanArgs.topic.trim().length > 0 ? cleanArgs.topic : null;
        const readResource = name === "soul_read" ? { kind: "persona", key: null, visibility: "private" }
          : (name === "memory_read" ? (resolveTopicArg(topicForRead) === null ? { kind: "core", key: null, visibility: "private" } : { kind: "topic", key: topicForRead, visibility: "private" })
            : (name === "memory_search" || name === "memory_list_topics" ? { kind: "topic", key: null, visibility: "private" } : { kind: "spark", key: null, visibility: "private" }));
        const auth = await authorize(ctx, { action: name === "memory_search" ? "search" : "read", resource: readResource, expectedEpoch });
        if (auth.allowed && auth.binding !== null) {
          const scopeCtx = await getScopeContext(auth.binding.scopeId);
          const tool = scopeCtx.toolMap.get(name);
          if (tool) {
            if (!isPlainRecord(args) && args !== undefined && args !== null) {
              throw makeError("INVALID_INPUT", name + ": arguments must be a plain object", { tool: name });
            }
            assertCleanToolArgs(args, name, allowedKeysFor(def), "FORBIDDEN");
            const editor = editorFor(ctx, auth.binding);
            const input = { ...args };
            if (name === "memory_search" && input.includeArchived === true) {
              input.includeArchived = await canSearchArchived(ctx, auth.binding);
            }
            return await editorContext.run(editor, () => tool.execute(input));
          }
        }
      }
      return executeTool(name, args, meta, { expectedEpoch, workspace, _core: true });
    }

    // ── Controlled write path ──
    if (!isPlainRecord(args) && args !== undefined && args !== null) {
      throw makeError("INVALID_INPUT", name + ": arguments must be a plain object", { tool: name });
    }
    const safeArgs = args ?? {};
    assertCleanToolArgs(safeArgs, name, allowedKeysFor(def), "FORBIDDEN");
    const resource = writeResourceFor(name, safeArgs);
    const firstAuth = await authorize(ctx, { action: "write", resource: { ...resource, visibility: "private" }, expectedEpoch });
    if (!firstAuth.allowed || !isValidPrivateBinding(firstAuth.binding)) {
      if (ctx.role === "subagent") {
        throw makeError("FORBIDDEN", "tool \"" + name + "\" is not allowed for subagents", { tool: name, reason: "subagent-write-denied" });
      }
      throw makeError("UNAUTHORIZED", name + " denied (" + firstAuth.reason + ")", { tool: name, reason: firstAuth.reason });
    }
    const scopeCtx = await getScopeContext(firstAuth.binding.scopeId);
    const tool = scopeCtx.toolMap.get(name);
    if (!tool) {
      throw makeError("FORBIDDEN", "tool \"" + name + "\" is blocked in Antigravity", { tool: name, reason: "host-forbidden" });
    }
    const effectiveArgs = { ...safeArgs };
    if (effectiveArgs.operationId === undefined || effectiveArgs.operationId === null) {
      effectiveArgs.operationId = randomUUID();
    } else if (typeof effectiveArgs.operationId !== "string") {
      throw makeError("INVALID_INPUT", name + ": operationId must be a string", { tool: name });
    } else if (effectiveArgs.operationId.length === 0) {
      effectiveArgs.operationId = randomUUID();
    }
    const editor = editorFor(ctx, firstAuth.binding);
    const result = await writeCoordinator.runTransaction(async () => {
      const reauth = await authorize(ctx, { action: "write", resource: { ...resource, visibility: "private" }, expectedEpoch });
      const bindingValid = isValidPrivateBinding(reauth.binding);
      const bindingChanged = bindingValid && (reauth.binding.scopeId !== firstAuth.binding.scopeId
        || reauth.binding.personaId !== firstAuth.binding.personaId
        || reauth.binding.epoch !== firstAuth.binding.epoch);
      if (!reauth.allowed || !bindingValid || bindingChanged) {
        // 0.7-08：二次授权被拒时保留策略给出的具体理由（persona-revoked /
        // expected-epoch-mismatch 等）；若策略仍放行但绑定已合法地推进/漂移
        // （epoch / personaId / scopeId 变化），不得沿用 reauth.reason === "ok"，
        // 统一如实标注 "authorization-changed"。
        const reason = reauth.allowed === true ? "authorization-changed" : (reauth.reason ?? "authorization-changed");
        throw makeError("UNAUTHORIZED", name + " denied during commit re-check (" + reason + ")", { tool: name, reason });
      }
      const intent = { name, sessionId: editor.sessionId, args: effectiveArgs };
      return await editorContext.run({ ...editor, intent }, () => tool.execute(effectiveArgs));
    }, { operationId: effectiveArgs.operationId });
    return sanitizedWriteReceipt(name, firstAuth.binding, effectiveArgs.operationId, result);
  }

  function listTools() {
    if (!writeEnabled) return formatReadOnlyToolDefinitions(toolMode);
    return projectedHostToolsFor("main").tools.map(def => toMcpToolDefinition(def, READ_ONLY_TOOL_SET.has(def.name)));
  }

  /**
   * 执行只读 MCP 工具；写/授权/切卡与未允许工具全部显式拒绝。
   */
  async function executeTool(name, args, meta, { expectedEpoch = null, workspace, _core = false } = {}) {
    if (writeEnabled && !_core) {
      return executeDualTool(name, args, meta, { expectedEpoch, workspace });
    }
    if (typeof name !== "string" || name.length === 0) {
      throw makeError("INVALID_INPUT", "tool name must be a non-empty string", {});
    }
    if (FORBIDDEN_WRITE_OR_ADMIN_TOOLS.includes(name)) {
      throw makeError("FORBIDDEN", `tool "${name}" is disabled in Antigravity read-only adapter`, { tool: name });
    }
    if (!READ_ONLY_TOOL_NAMES.includes(name)) {
      throw makeError("NOT_FOUND", `unknown tool "${name}"`, { tool: name });
    }
    if (!modelToolAllowed(toolMode, name)) {
      throw makeError("FORBIDDEN", `tool "${name}" is hidden in toolMode "${toolMode}"`, { tool: name, toolMode });
    }

    const resolvedLib = await resolveLibraryId();
    const baseCtx = extractMcpContext(meta, hostConfigWith({ libraryId: resolvedLib, event: "tool", workspace }));
    const owner = ownershipOf(baseCtx);
    const sessionState = await sessions.read(owner);
    let ctx = baseCtx;
    if (workspace === undefined
      && baseCtx.workspace.kind === "unknown"
      && baseCtx.role === "main"
      && baseCtx.sessionId !== null
      && baseCtx.rootSessionId !== null) {
      const trustedWorkspace = normalizeTrustedBoundWorkspace(sessionState?.boundWorkspace);
      if (trustedWorkspace !== null) {
        ctx = Object.freeze({ ...baseCtx, workspace: trustedWorkspace });
      }
    }
    const r = requireReader();

    if (name === "soul_read") {
      assertCleanToolArgs(args, name, []);
      const auth = await authorize(ctx, {
        action: "read",
        resource: { kind: "persona", key: null, visibility: "private" },
        expectedEpoch,
      });
      if (!auth.allowed) {
        await clearSessionBoundWorkspace(owner, sessionState);
        throw makeError("UNAUTHORIZED", `soul_read denied (${auth.reason})`, { reason: auth.reason });
      }
      // 核对当前授权作用域与人设卡，拒绝跨卡或跨作用域复用旧状态。
      const matched = matchingBindingState(sessionState, auth.binding);
      if (matched?.adoptedPersona) {
        const snap = matched.adoptedPersona;
        const readAt = clockIso();
        recordTiming({ op: "tool:soul_read", sessionId: ctx.sessionId, readAt });
        return {
          exists: typeof snap.text === "string",
          persona: snap.personaId ?? "none",
          content: snap.text ?? "",
          revision: snap.revision ?? null,
        };
      }
      const persona = await r.readPersona(auth.binding.personaId);
      const readAt = clockIso();
      recordTiming({ op: "tool:soul_read", sessionId: ctx.sessionId, readAt });
      return {
        exists: persona.exists === true,
        persona: persona.persona ?? "none",
        content: persona.text ?? "",
        revision: persona.revision ?? null,
        ...(persona.stale ? { stale: true } : {}),
      };
    }

    if (name === "memory_read") {
      const a = assertCleanToolArgs(args, name, ["topic"]);
      let topicArg;
      if (a.topic !== undefined) {
        if (typeof a.topic !== "string" || a.topic.trim().length === 0 || !a.topic.isWellFormed()) {
          throw makeError("INVALID_INPUT", "`topic` must be a non-empty string when present", { field: "topic" });
        }
        topicArg = a.topic;
      }
      const resolvedTopic = resolveTopicArg(topicArg);
      if (resolvedTopic === null) {
        const auth = await authorize(ctx, {
          action: "read",
          resource: { kind: "core", key: null, visibility: "private" },
          expectedEpoch,
        });
        if (!auth.allowed) {
          await clearSessionBoundWorkspace(owner, sessionState);
          throw makeError("UNAUTHORIZED", `memory_read(core) denied (${auth.reason})`, { reason: auth.reason });
        }
        const view = await r.readCoreView(auth.binding.scopeId);
        const readAt = clockIso();
        recordTiming({ op: "tool:memory_read:core", sessionId: ctx.sessionId, readAt });
        return {
          exists: view.exists,
          bytes: Buffer.byteLength(view.text ?? "", "utf8"),
          truncated: false,
          source: view.sourceScope ?? null,
          topic: "",
          content: view.text ?? "",
          revision: view.revision ?? null,
          group: [],
          pinned: false,
        };
      }

      // 先从可信库探测是否为明确公开（visibility==="public"）的 Topic；非公开或不存均走私有鉴权，防存在性泄漏。
      let publicTopic = null;
      try {
        publicTopic = await r.readTopic(null, resolvedTopic, { publicOnly: true });
      } catch (error) {
        if (error?.code !== "NOT_FOUND") throw error;
      }

      if (publicTopic !== null) {
        const authPublic = await authorize(ctx, {
          action: "read",
          resource: { kind: "topic", key: resolvedTopic, visibility: "public" },
          expectedEpoch,
        });
        if (!authPublic.allowed) {
          throw makeError("UNAUTHORIZED", `memory_read(topic) denied (${authPublic.reason})`, { reason: authPublic.reason });
        }
        // 若主体同时具备私有授权，优先返回其绑定作用域视图（active scope 可覆盖 global public）；否则返回公开视图。
        let item = publicTopic;
        if (authPublic.binding !== null) {
          try {
            item = await r.readTopic(authPublic.binding.scopeId, resolvedTopic, { publicOnly: false });
          } catch (error) {
            if (error?.code !== "NOT_FOUND") throw error;
          }
        }
        const readAt = clockIso();
        recordTiming({ op: "tool:memory_read:topic", sessionId: ctx.sessionId, key: item.key, readAt });
        return {
          exists: true,
          bytes: Buffer.byteLength(item.body ?? "", "utf8"),
          truncated: false,
          source: item.scopeId ?? null,
          topic: item.key,
          content: item.body ?? "",
          revision: item.revision ?? null,
          group: Array.isArray(item.group) ? item.group : [],
          pinned: item.pinned === true,
        };
      }

      // 非公开或未命中公开：必须先过私有主题鉴权，被拒时绝不探测磁盘私有数据。
      const authPrivate = await authorize(ctx, {
        action: "read",
        resource: { kind: "topic", key: resolvedTopic, visibility: "private" },
        expectedEpoch,
      });
      if (!authPrivate.allowed) {
        await clearSessionBoundWorkspace(owner, sessionState);
        throw makeError("UNAUTHORIZED", `memory_read(topic) denied (${authPrivate.reason})`, { reason: authPrivate.reason });
      }
      const scopeId = authPrivate.binding.scopeId;
      try {
        const item = await r.readTopic(scopeId, resolvedTopic, { publicOnly: false });
        const listing = await r.readGroups(scopeId);
        const sameNameGroup = listing.groups.find((g) => g?.key === item.key) ?? null;
        const readAt = clockIso();
        recordTiming({ op: "tool:memory_read:topic", sessionId: ctx.sessionId, key: item.key, readAt });
        return {
          exists: true,
          bytes: Buffer.byteLength(item.body ?? "", "utf8"),
          truncated: false,
          source: item.scopeId ?? null,
          topic: item.key,
          content: item.body ?? "",
          revision: item.revision ?? null,
          group: Array.isArray(item.group) ? item.group : [],
          pinned: item.pinned === true,
          ...(sameNameGroup !== null ? {
            note: `同名组提示：当前 scope 存在与 topic "${item.key}" 同名的组；本回执按 topic 正文语义返回`,
          } : {}),
        };
      } catch (error) {
        if (error?.code !== "NOT_FOUND") throw error;
        const listing = await r.readGroups(scopeId);
        const group = listing.groups.find((g) => g?.key === resolvedTopic) ?? null;
        if (group === null) throw error;
        const allTopics = await r.listTopics(scopeId, { publicOnly: false });
        const members = allTopics
          .filter((t) => t.scopeId === scopeId && Array.isArray(t.group) && t.group.includes(group.key))
          .map((t) => ({
            key: t.key,
            title: t.title,
            summary: t.summary,
            retention: t.retention,
            archived: t.archived === true,
            updated: t.updated ?? null,
            chars: (t.body ?? "").length,
          }));
        const readAt = clockIso();
        recordTiming({ op: "tool:memory_read:group", sessionId: ctx.sessionId, key: group.key, readAt });
        return {
          exists: true,
          kind: "group",
          bytes: 0,
          truncated: false,
          source: scopeId,
          topic: group.key,
          content: "",
          revision: listing.revision,
          groupTitle: group.title ?? "",
          groupSummary: group.summary ?? "",
          members,
        };
      }
    }

    if (name === "memory_search") {
      const a = assertCleanToolArgs(args, name, ["query", "limit", "includeArchived"]);
      if (typeof a.query !== "string" || a.query.trim().length === 0 || !a.query.isWellFormed()) {
        throw makeError("INVALID_INPUT", "`query` must be a non-empty string", { field: "query" });
      }
      let limit = 5;
      if (a.limit !== undefined) {
        if (!Number.isInteger(a.limit) || a.limit < 1 || a.limit > 20) {
          throw makeError("INVALID_INPUT", "`limit` must be an integer between 1 and 20", { limit: a.limit });
        }
        limit = a.limit;
      }
      if (a.includeArchived !== undefined && typeof a.includeArchived !== "boolean") {
        throw makeError("INVALID_INPUT", "`includeArchived` must be a boolean", { field: "includeArchived" });
      }
      const includeArchived = a.includeArchived === true;

      const authPrivate = await authorize(ctx, {
        action: "search",
        resource: { kind: "topic", key: null, visibility: "private" },
        expectedEpoch,
      });
      if (authPrivate.allowed) {
        const matches = await r.searchTopics(authPrivate.binding.scopeId, a.query, {
          limit,
          publicOnly: false,
          includeArchived: includeArchived && await canSearchArchived(ctx, authPrivate.binding),
        });
        const readAt = clockIso();
        recordTiming({ op: "tool:memory_search:private", sessionId: ctx.sessionId, readAt, count: matches.length });
        return {
          matches: matches.map((m) => ({
            key: m.key,
            title: m.title ?? null,
            summary: m.summary ?? null,
            scopeId: m.scopeId ?? null,
            score: m.score,
            ...(m.scoreKind ? { scoreKind: m.scoreKind } : {}),
            state: m.state,
          })),
        };
      }

      await clearSessionBoundWorkspace(owner, sessionState);
      const authPublic = await authorize(ctx, {
        action: "search",
        resource: { kind: "topic", key: null, visibility: "public" },
        expectedEpoch,
      });
      if (!authPublic.allowed) {
        throw makeError("UNAUTHORIZED", `memory_search denied (${authPublic.reason})`, { reason: authPublic.reason });
      }
      // 公开降权模式：严禁搜索归档 Spark 冷卡、严禁返回私有 Topic。
      const matches = await r.searchTopics(null, a.query, {
        limit,
        publicOnly: true,
        includeArchived: false,
      });
      const readAt = clockIso();
      recordTiming({ op: "tool:memory_search:public", sessionId: ctx.sessionId, readAt, count: matches.length });
      return {
        matches: matches.map((m) => ({
          key: m.key,
          title: m.title ?? null,
          summary: m.summary ?? null,
          scopeId: m.scopeId ?? null,
          score: m.score,
          state: m.state,
        })),
      };
    }

    if (name === "memory_list_topics") {
      assertCleanToolArgs(args, name, []);
      const authPrivate = await authorize(ctx, {
        action: "read",
        resource: { kind: "topic", key: null, visibility: "private" },
        expectedEpoch,
      });
      const formatTopicList = (rows) => ({
        topics: rows.map((t) => ({
          key: t.key,
          title: t.title,
          summary: t.summary,
          scopeId: t.scopeId,
          revision: t.revision,
          updated: t.updated,
          group: Array.isArray(t.group) ? t.group : [],
          pinned: t.pinned === true,
          chars: (t.body ?? "").length,
          bytes: Buffer.byteLength(t.body ?? "", "utf8"),
        })),
      });

      if (authPrivate.allowed) {
        const rows = await r.listTopics(authPrivate.binding.scopeId, { publicOnly: false });
        const readAt = clockIso();
        recordTiming({ op: "tool:memory_list_topics:private", sessionId: ctx.sessionId, readAt, count: rows.length });
        return formatTopicList(rows);
      }

      await clearSessionBoundWorkspace(owner, sessionState);
      const authPublic = await authorize(ctx, {
        action: "read",
        resource: { kind: "topic", key: null, visibility: "public" },
        expectedEpoch,
      });
      if (!authPublic.allowed) {
        throw makeError("UNAUTHORIZED", `memory_list_topics denied (${authPublic.reason})`, { reason: authPublic.reason });
      }
      const rows = await r.listTopics(null, { publicOnly: true });
      const readAt = clockIso();
      recordTiming({ op: "tool:memory_list_topics:public", sessionId: ctx.sessionId, readAt, count: rows.length });
      return formatTopicList(rows);
    }

    if (name === "spark_read") {
      const a = assertCleanToolArgs(args, name, ["id"]);
      if (typeof a.id !== "string" || a.id.trim().length === 0 || !a.id.isWellFormed()) {
        throw makeError("INVALID_INPUT", "`id` must be a non-empty string", { field: "id" });
      }
      const auth = await authorize(ctx, {
        action: "read",
        resource: { kind: "spark", key: a.id, visibility: "private" },
        expectedEpoch,
      });
      if (!auth.allowed) {
        await clearSessionBoundWorkspace(owner, sessionState);
        throw makeError("UNAUTHORIZED", `spark_read denied (${auth.reason})`, { reason: auth.reason });
      }
      const card = await r.readSpark(auth.binding.scopeId, a.id);
      const readAt = clockIso();
      recordTiming({ op: "tool:spark_read", sessionId: ctx.sessionId, id: card.id, readAt });
      return {
        ok: true,
        tool: "spark_read",
        scope: card.scopeId,
        id: card.id,
        revision: card.revision ?? null,
        title: card.title ?? null,
        summary: card.summary ?? null,
        triggers: Array.isArray(card.triggers) ? card.triggers : [],
        entities: Array.isArray(card.entities) ? card.entities : [],
        links: Array.isArray(card.links) ? card.links : [],
        content: card.content ?? null,
        vitality: card.vitality ?? null,
        state: card.state ?? null,
      };
    }

    if (name === "spark_graph") {
      assertCleanToolArgs(args, name, []);
      const auth = await authorize(ctx, {
        action: "read",
        resource: { kind: "spark", key: null, visibility: "private" },
        expectedEpoch,
      });
      if (!auth.allowed) {
        await clearSessionBoundWorkspace(owner, sessionState);
        throw makeError("UNAUTHORIZED", `spark_graph denied (${auth.reason})`, { reason: auth.reason });
      }
      const graph = await r.readSparkGraphSummary(auth.binding.scopeId);
      const readAt = clockIso();
      recordTiming({ op: "tool:spark_graph", sessionId: ctx.sessionId, readAt });
      return graph;
    }

    throw makeError("NOT_FOUND", `unknown tool "${name}"`, { tool: name });
  }

  /**
   * 处理 SessionStart 生命周期钩子。
   * 仅返回受控的 hook 结果与内部状态（序列化给 stdout 时只输出 hookResult）。
   */
  async function handleSessionStart(payload) {
    const resolvedLib = await resolveLibraryId();
    const ctx = extractHookContext(payload, hostConfigWith({ libraryId: resolvedLib, event: "session-start" }));
    if (ctx.role !== "main" || ctx.sessionId === null || ctx.rootSessionId === null) {
      return { hookResult: {}, decision: "unbound", reason: "non-main-or-missing-identity" };
    }
    if (ctx.workspace.kind === "unknown") {
      return { hookResult: {}, decision: "unbound", reason: `workspace-${ctx.workspace.kind}` };
    }
    if (policy === null) {
      return { hookResult: {}, decision: "missing-policy", reason: "missing-binding-policy" };
    }

    const bound = await policy.bind(ctx);
    if (!bound || bound.allowed !== true || !isValidPrivateBinding(bound.binding)) {
      return {
        hookResult: {},
        decision: ctx.workspace.kind === "multi" ? "unbound" : "denied",
        reason: typeof bound?.reason === "string" ? bound.reason : "bind-denied",
      };
    }

    const auth = await authorize(ctx, {
      action: "inject",
      resource: { kind: "persona", key: bound.binding.personaId, visibility: "private" },
      expectedEpoch: bound.binding.epoch,
    });
    if (!auth.allowed) {
      return { hookResult: {}, decision: "denied", reason: auth.reason };
    }

    const r = requireReader();
    const owner = ownershipOf(ctx);
    const existingRaw = await sessions.read(owner);
    const existing = matchingBindingState(existingRaw, auth.binding);
    let adoptedPersona = existing?.adoptedPersona ?? null;
    if (adoptedPersona === null) {
      const persona = await r.readPersona(auth.binding.personaId);
      adoptedPersona = {
        personaId: auth.binding.personaId,
        text: persona.exists ? persona.text : null,
        revision: persona.revision ?? null,
        adoptedAt: clockIso(),
      };
    }

    const core = await r.readCoreView(auth.binding.scopeId);
    const coreDigest = coreDigestOf(core);
    const readAt = clockIso();
    const messageText = buildInjectedText({ persona: adoptedPersona, core, sparkPlan: null });
    const digest = messageText.length > 0 ? digestText(messageText) : null;
    const transcriptScan = await scanTranscriptCompaction(payload?.transcriptPath, existing);

    const alreadyInjected = existing !== null && existing.lastInjectedDigest === digest && digest !== null;
    const didInject = !alreadyInjected && messageText.length > 0;
    const injectedAt = didInject ? clockIso() : (existing?.timings?.lastInjectedAt ?? null);
    const nextBaselineInjected = didInject || alreadyInjected ? true : (existing?.baselineInjected ?? false);

    await sessions.write(owner, {
      sessionId: ctx.sessionId,
      bindingScope: { scopeId: auth.binding.scopeId, personaId: auth.binding.personaId },
      boundWorkspace: ctx.workspace,
      adoptedPersona,
      baselineInjected: nextBaselineInjected,
      lastTurnKey: existing?.lastTurnKey ?? null,
      lastSessionStartDigest: digest,
      pendingFirstTurnDedup: didInject ? true : (existing?.pendingFirstTurnDedup ?? false),
      lastInjectedDigest: digest ?? existing?.lastInjectedDigest ?? null,
      lastInjectedCoreDigest: didInject || alreadyInjected ? coreDigest : (existing?.lastInjectedCoreDigest ?? null),
      lastCompactionStep: transcriptScan.checkpointStep,
      lastTranscriptOffset: transcriptScan.nextOffset,
      turnSeenSparks: Array.isArray(existing?.turnSeenSparks) ? existing.turnSeenSparks : [],
      timings: {
        boundAt: existing?.timings?.boundAt ?? readAt,
        lastReadAt: readAt,
        lastInjectedAt: injectedAt,
      },
    });

    if (alreadyInjected || messageText.length === 0) {
      return {
        hookResult: {},
        decision: messageText.length === 0 ? "bound-empty" : "existing",
        reason: auth.reason,
        timing: { readAt, injectedAt },
      };
    }

    recordTiming({ op: "hook:session-start", sessionId: ctx.sessionId, readAt, injectedAt });
    return {
      hookResult: {
        injectSteps: [{ systemMessage: { systemMessage: messageText } }],
      },
      decision: "bound",
      reason: auth.reason,
      timing: { readAt, injectedAt },
    };
  }

  /**
   * 处理 PreInvocation 生命周期钩子（支持 turn / resume / compact）。
   * - 权限复核优先于缓存；同轮不重复注入；新人设仅新会话采用；
   * - Antigravity injectSteps 会累积进对话轨迹：正常轮次绝不重复全量注入人设或未变更的 Core，
   *   仅在 L1 Core 实际变更时增量注入 Core、命中 L2 Spark 时增量注入 Spark；
   * - 仅在首次基线尚未注入、或检测到上下文压缩（lifecycle==="compact" 或 transcript CHECKPOINT）时
   *   重新全量注入已锁存 L0 人设与最新 L1 Core，避免撑爆上下文与破坏前缀缓存。
   */
  async function handlePreInvocation(payload, { expectedEpoch = null } = {}) {
    const resolvedLib = await resolveLibraryId();
    let ctx = extractHookContext(payload, hostConfigWith({ libraryId: resolvedLib }));
    const owner = ownershipOf(ctx);
    let existingRawLoaded = false;
    let existingRaw = null;
    const loadExistingRaw = async () => {
      if (!existingRawLoaded) {
        existingRaw = await sessions.read(owner);
        existingRawLoaded = true;
      }
      return existingRaw;
    };

    // 压缩/恢复后 payload 可能不带 workspace：从已绑定会话状态回填，保留绑定（只读与受控模式均生效）。
    if (ctx.workspace.kind === "unknown" && ctx.role === "main" && ctx.sessionId !== null && ctx.rootSessionId !== null) {
      const boundState = await loadExistingRaw();
      const trustedWorkspace = normalizeTrustedBoundWorkspace(boundState?.boundWorkspace);
      if (trustedWorkspace !== null) ctx = Object.freeze({ ...ctx, workspace: trustedWorkspace });
    }

    let transcriptScan = null;
    if (Number.isInteger(payload?.invocationNum) && payload.invocationNum > 0) {
      const hasTranscriptPath = typeof payload?.transcriptPath === "string" && payload.transcriptPath.trim().length > 0;
      if (ctx.event !== "compact" && !hasTranscriptPath) {
        return { hookResult: {}, decision: "dedup-same-turn", reason: "followup-invocation" };
      }
      if (ctx.event !== "compact") {
        const prevForScan = await loadExistingRaw();
        transcriptScan = await scanTranscriptCompaction(payload.transcriptPath, prevForScan);
        if (!transcriptScan.compacted) {
          return { hookResult: {}, decision: "dedup-same-turn", reason: "followup-invocation" };
        }
      }
    }
    if (ctx.role !== "main" || ctx.sessionId === null || ctx.rootSessionId === null) {
      return { hookResult: {}, decision: "skipped", reason: "non-main-or-missing-identity" };
    }
    if (ctx.workspace.kind === "unknown") {
      return { hookResult: {}, decision: "skipped", reason: `workspace-${ctx.workspace.kind}` };
    }

    await loadExistingRaw();

    // 权限检查优先于缓存：即使会话以前绑定过，也必须实时复核授权。
    const auth = await authorize(ctx, {
      action: "inject",
      resource: { kind: "core", key: null, visibility: "private" },
      expectedEpoch,
    });
    if (!auth.allowed) {
      await clearSessionBoundWorkspace(owner, existingRaw);
      return { hookResult: {}, decision: "denied", reason: auth.reason };
    }

    const existing = matchingBindingState(existingRaw, auth.binding);
    if (transcriptScan === null) {
      transcriptScan = await scanTranscriptCompaction(payload?.transcriptPath, existing);
    }
    const isTranscriptCompacted = transcriptScan.compacted === true;
    const isCompaction = ctx.event === "compact" || isTranscriptCompacted;

    if (ctx.turnId !== null && existing?.lastTurnKey === ctx.turnId && !isTranscriptCompacted) {
      return { hookResult: {}, decision: "dedup-same-turn", reason: "same-turn-id" };
    }

    const r = requireReader();
    // 新人设仅新会话采用：同绑定老会话沿用初次锁存的人设版本。
    let adoptedPersona = existing?.adoptedPersona ?? null;
    if (adoptedPersona === null) {
      const persona = await r.readPersona(auth.binding.personaId);
      adoptedPersona = {
        personaId: auth.binding.personaId,
        text: persona.exists ? persona.text : null,
        revision: persona.revision ?? null,
        adoptedAt: clockIso(),
      };
    }

    const core = await r.readCoreView(auth.binding.scopeId);
    const coreDigest = coreDigestOf(core);
    let sparkPlan = null;
    const userText = typeof payload?.lastUserInput === "string" ? payload.lastUserInput.trim() : "";
    if (l2Enabled && userText.length > 0) {
      const sparks = await r.listActiveSparks(auth.binding.scopeId);
      const seenKeys = isCompaction
        ? []
        : (Array.isArray(existing?.turnSeenSparks) ? existing.turnSeenSparks : []);
      const plan = planSparkDelivery({
        scopeId: auth.binding.scopeId,
        sessionId: ctx.sessionId,
        contextEpoch: auth.binding.epoch,
        sparks,
        seenKeys,
        userText,
        maxSeeds: sparkBudgets.seedCount,
        maxRelated: sparkBudgets.linkCount,
        maxChars: sparkBudgets.maxChars,
      });
      if (plan.delivery.text.length > 0) {
        sparkPlan = plan.delivery;
      }
    }

    const readAt = clockIso();
    // 兼容旧版会话状态文件（无 baselineInjected 字段但已有 lastInjectedDigest 与有效绑定）。
    const baselineAlreadyInContext = existing?.baselineInjected === true
      || (existing?.baselineInjected === undefined && existing?.lastInjectedDigest != null && existing?.boundWorkspace != null);
    const needsFullReinject = isCompaction || !baselineAlreadyInContext;

    let coreChanged = false;
    if (!needsFullReinject && coreDigest !== null) {
      if (existing?.lastInjectedCoreDigest !== undefined) {
        coreChanged = coreDigest !== existing.lastInjectedCoreDigest;
      } else {
        const legacyFullText = buildInjectedText({ persona: adoptedPersona, core, sparkPlan: null });
        const legacyFullDigest = legacyFullText.length > 0 ? digestText(legacyFullText) : null;
        coreChanged = legacyFullDigest !== existing?.lastInjectedDigest;
      }
    }

    const personaToInject = needsFullReinject ? adoptedPersona : null;
    const coreToInject = (needsFullReinject || coreChanged) ? core : null;
    const messageText = buildInjectedText({ persona: personaToInject, core: coreToInject, sparkPlan });
    const digest = messageText.length > 0 ? digestText(messageText) : null;
    const isInitialTurnCandidate = existing?.pendingFirstTurnDedup === true && ctx.event === "turn";

    const deliveredIds = sparkPlan?.delivered?.map((d) => `${d.id}@${d.revision}`) ?? [];
    const baseSeen = isCompaction ? [] : (existing?.turnSeenSparks ?? []);
    const nextSeen = [...new Set([...baseSeen, ...deliveredIds])];
    const boundWorkspace = ctx.workspace;

    if (messageText.length === 0) {
      await sessions.write(owner, {
        sessionId: ctx.sessionId,
        bindingScope: { scopeId: auth.binding.scopeId, personaId: auth.binding.personaId },
        boundWorkspace,
        adoptedPersona,
        baselineInjected: baselineAlreadyInContext,
        lastTurnKey: ctx.turnId,
        lastSessionStartDigest: existing?.lastSessionStartDigest ?? null,
        pendingFirstTurnDedup: false,
        lastInjectedDigest: existing?.lastInjectedDigest ?? null,
        lastInjectedCoreDigest: baselineAlreadyInContext ? coreDigest : (existing?.lastInjectedCoreDigest ?? null),
        lastCompactionStep: transcriptScan.checkpointStep,
        lastTranscriptOffset: transcriptScan.nextOffset,
        turnSeenSparks: nextSeen,
        timings: {
          boundAt: existing?.timings?.boundAt ?? readAt,
          lastReadAt: readAt,
          lastInjectedAt: existing?.timings?.lastInjectedAt ?? null,
        },
      });
      const decision = !baselineAlreadyInContext
        ? "empty"
        : (isInitialTurnCandidate ? "dedup-session-start" : "dedup-unchanged");
      return {
        hookResult: {},
        decision,
        reason: auth.reason,
        timing: { readAt, injectedAt: existing?.timings?.lastInjectedAt ?? null },
      };
    }

    const injectedAt = clockIso();
    const nextBaselineInjected = needsFullReinject ? true : baselineAlreadyInContext;
    const nextCoreDigest = (needsFullReinject || coreChanged)
      ? coreDigest
      : (existing?.lastInjectedCoreDigest ?? coreDigest);

    await sessions.write(owner, {
      sessionId: ctx.sessionId,
      bindingScope: { scopeId: auth.binding.scopeId, personaId: auth.binding.personaId },
      boundWorkspace,
      adoptedPersona,
      baselineInjected: nextBaselineInjected,
      lastTurnKey: ctx.turnId,
      lastSessionStartDigest: existing?.lastSessionStartDigest ?? null,
      pendingFirstTurnDedup: false,
      lastInjectedDigest: digest,
      lastInjectedCoreDigest: nextCoreDigest,
      lastCompactionStep: transcriptScan.checkpointStep,
      lastTranscriptOffset: transcriptScan.nextOffset,
      turnSeenSparks: nextSeen,
      timings: {
        boundAt: existing?.timings?.boundAt ?? readAt,
        lastReadAt: readAt,
        lastInjectedAt: injectedAt,
      },
    });

    recordTiming({ op: "hook:pre-invocation", sessionId: ctx.sessionId, readAt, injectedAt });
    return {
      hookResult: {
        injectSteps: [{ systemMessage: { systemMessage: messageText } }],
      },
      decision: "injected",
      reason: auth.reason,
      timing: { readAt, injectedAt },
    };
  }

  async function handleHook(payload, opts = {}) {
    const eventName = payload?.hookEventName;
    if (eventName === "SessionStart") {
      return handleSessionStart(payload);
    }
    if (eventName === "PreInvocation" || eventName === "Resume" || eventName === "Compact") {
      return handlePreInvocation(payload, opts);
    }
    return { hookResult: {}, decision: "ignored", reason: `unsupported-hook-${String(eventName ?? "unknown")}` };
  }

  function diagnostics() {
    return {
      host: HOST_NAME,
      toolMode,
      writeMode: effectiveWriteMode,
      writeEnabled,
      hasPolicy: policy !== null,
      hasReader: reader !== null,
      timings: [...timings],
    };
  }

  return Object.freeze({
    extractHookContext,
    extractMcpContext,
    normalizeWorkspacePaths,
    preview,
    authorize,
    switchPersona,
    listTools,
    executeTool,
    handleSessionStart,
    handlePreInvocation,
    handleHook,
    diagnostics,
  });
}

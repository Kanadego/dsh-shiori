// Only host declarations are projected. Panel calls use the original definitions.
export const TOOL_MODES = Object.freeze(["full","standard","lite"]);
const standard = new Set([
  "soul_read","soul_update","memory_read","memory_search","memory_append","memory_rewrite",
  "topic_create","memory_list_topics","spark_save","spark_read","spark_update","spark_forget",
]);

// Host-capability projection tables (T29/T30). These never widen modelToolAllowed;
// they only describe what a given host/role may safely expose on top of it.
export const READ_ONLY_TOOL_NAMES = Object.freeze([
  "soul_read","memory_read","memory_search","memory_list_topics","spark_read","spark_graph",
]);
const READ_ONLY_SET = new Set(READ_ONLY_TOOL_NAMES);
const SUBAGENT_PUBLIC_TOOLS = new Set(["memory_read","memory_search"]);
// Antigravity never exposes destructive/administrative red-line tools to the model.
const HOST_FORBIDDEN_TOOLS = Object.freeze({
  antigravity: new Set([
    "group_manage","spark_forget","switch_persona","persona_switch",
    "authorize","grant_access","revoke_access","resolve_conflict",
  ]),
});

export function modelToolAllowed(mode, name) {
  if (mode === "full") return true;
  if (!standard.has(name)) return false;
  return mode === "standard" || (mode === "lite" && name !== "soul_update" && name !== "spark_forget");
}

// Preserve the originals for full mode. Keep alternative instructions here so that
// reverting text does not change registration, execution, or parameter validation.
export function projectTools(defs, mode) {
  return defs.filter(def => modelToolAllowed(mode,def.name)).map(def => {
    const {name} = def;
    if (mode === "full") return def;
    let {description,inputSchema} = def;
    if (name === "memory_read")
      description = description.replace(", unlike group_manage list counts which count the primary group only","");
    if (name === "topic_create" && inputSchema.group)
      inputSchema = {...inputSchema, group:{...inputSchema.group,
        description:"Optional existing group keys (primary first). Manage groups in the Shiori panel. Warn above 3."}};
    if (name === "memory_append")
      description = "主动记录明确的长期规则、决定和事实。即使用户未要求记住，也应立即调用本工具。全局习惯和团队规则默认写当前核心，省略 topic，无需追问位置。临时请求、闲聊、已有内容不重复写。"
        + " Proactively append a dated Markdown block in the current scope. Omit topic for core, or supply an existing topic key.";
    if (name === "memory_rewrite")
      description = "用户纠正已有记忆时主动更新，不要只口头答应。先用 memory_read 读取原文，保留无关内容，替换错误部分后提交完整正文。"
        + " Replace the full body in the current scope. Omit topic for core. Preserve topic metadata.";
    if (name === "topic_create")
      description = "新项目或长期讨论的主题值得独立保存时立即建专题。自行提炼英文短键、标题和一句话摘要。已有专题用 memory_append 追加。"
        + " Create in current scope. Body starts empty. Existing local keys conflict, global fallback may be shadowed. Index budget applies.";
    if (name === "spark_save")
      description = "用户提到固定昵称、别名、长期梗或简短事实时立即保存闪回卡，无需追问，也不要写到核心。自行生成标题和多种自然触发词。跳过临时闲聊、重复内容，纠错用 spark_update。"
        + " Proactively save one atomic card in the current scope. Host fixes scope and generates id/revision. Reuse operationId on retry.";
    if (mode === "lite" && (name === "memory_rewrite" || name === "memory_append"))
      description += " 核心中的事实和规则可以直接纠正，无需追问位置。仅当用户明确要求替换人设时，禁止代写，引导去 Shiori「人设卡」页。";
    if (mode === "lite" && name === "topic_create")
      description += " 用户明确提出建专题时直接调用，缺省参数自行生成，无需确认。";
    if (mode === "lite" && name === "soul_read")
      description = "仅用于用户明确要求查看当前人设。当前模式不能修改人设，修改请求直接告知用户在 Shiori「人设卡」页操作，无需先读取。";
    if (mode === "lite" && name === "spark_read")
      description = "按编号读取当前人设的闪回卡全文，包括已归档卡片。归档请求请引导用户在 Shiori「闪回图谱」打开卡片详情，选择「归档闪回卡片」。";
    if (mode === "lite" && name === "spark_update")
      description = "仅编辑闪回卡内容。归档请直接引导用户去 Shiori 的「闪回图谱」，不可代为归档。"
        + " Patch in current scope. Never patch id, scope or state. Use revision from spark_read and reuse operationId on retry.";
    return {...def,description,inputSchema};
  });
}

export function declarationStats(tools) {
  let top = 0, params = 0;
  const fields = tools.map(({name,description,inputSchema}) => {
    top += description.length;
    JSON.stringify(inputSchema,(key,value)=>{
      if (key === "description" && typeof value === "string") params += value.length;
      return value;
    });
    return {name,description,inputSchema};
  });
  return {count:fields.length,top,params,total:top+params,json:JSON.stringify(fields).length};
}

function trimReasonFor(name, { host, role, writeEnabled, personaFrozen, capabilities }) {
  if (role === "subagent") return SUBAGENT_PUBLIC_TOOLS.has(name) ? null : "subagent-public-readonly";
  const writeCapable = writeEnabled === true && capabilities?.write !== false && capabilities?.writeEnabled !== false;
  if (!writeCapable && !READ_ONLY_SET.has(name)) return "write-disabled";
  if (capabilities?.noMidSessionSwitch === true && (name === "switch_persona" || name === "persona_switch")) {
    return "host-no-mid-session-switch";
  }
  const forbidden = HOST_FORBIDDEN_TOOLS[host];
  if (forbidden?.has(name)) return "host-forbidden";
  if (personaFrozen === true && name === "soul_update") return "persona-frozen";
  return null;
}

/**
 * Deterministic host/role tool projection on top of the 19/12/10 model baseline.
 * Returns the projected declaration list plus the reason every baseline tool was trimmed.
 */
export function projectHostTools(defs, {
  mode = "full",
  host = "dsh",
  capabilities = {},
  role = "main",
  writeEnabled = true,
  personaFrozen = false,
} = {}) {
  if (!TOOL_MODES.includes(mode)) throw new TypeError(`unknown tool mode: ${String(mode)}`);
  if (!Array.isArray(defs)) throw new TypeError("defs must be an array");
  const normalizedHost = typeof host === "string" && host.length > 0 ? host : "dsh";
  const normalizedRole = role === "subagent" ? "subagent" : "main";
  const caps = capabilities && typeof capabilities === "object" && !Array.isArray(capabilities) ? capabilities : {};
  const baseline = defs.filter(def => def && typeof def.name === "string" && modelToolAllowed(mode, def.name));
  const allowed = [];
  const trimmed = [];
  for (const def of baseline) {
    const reason = trimReasonFor(def.name, {
      host: normalizedHost, role: normalizedRole, writeEnabled: writeEnabled === true,
      personaFrozen: personaFrozen === true, capabilities: caps,
    });
    if (reason === null) allowed.push(def);
    else trimmed.push({ name: def.name, reason });
  }
  const tools = projectTools(allowed, mode);
  return {
    mode,
    host: normalizedHost,
    role: normalizedRole,
    baselineCount: baseline.length,
    exposedCount: tools.length,
    tools,
    trimmed,
  };
}

export function buildToolTrimReport(defs, options = {}) {
  const report = projectHostTools(defs, options);
  return { ...report, declaration: declarationStats(report.tools) };
}

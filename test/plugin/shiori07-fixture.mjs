// Shiori 0.7-01 合成夹具：隔离、可重建、固定输入的记忆库。
//
// 定位（仅测试/只读复现，不改生产）：
// - 每次创建都在系统临时目录下 mkdtemp 出独立 base，dataRoot/stateRoot 均在其中；
// - 拒绝把父目录指向真实用户库或其别名（realpath 必须仍在 temp 内，且不能落入 ~/.dsh / DSH_HOME）；
// - 固定时钟（controller now 注入 2026-12-20T12:00:00.000Z），不使用随机源：
//   卡片 id、operationId、种子文件全部固定；两份独立重建应得到逐字节相同的逻辑库；
// - 合成库：甲乙两张人设卡、Core、公开专题 P、受限场景标签专题 X（0.6 未实施权限保护）、
//   一个分组、关键词卡与语义场景卡、两主会话 A/B（顶层，同映射甲卡）与一个子代理（origin=subagent 且 delegationDepth=1）；
// - 只通过 controller 真实注册的 standard 档 12 个工具读写；group_manage 仅作为夹具铺组走 owner 面板管理 API。
// - 真实库绝不触碰；所有持久化内容都在临时 base 内，destroy() 停止 controller 并删除 base。

import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createShioriPluginController } from "../../src/plugin/controller.mjs";

export const FIXED_NOW = "2026-12-20T12:00:00.000Z";
export const FIXED_NOW_MS = Date.parse(FIXED_NOW);
export const FIXED_SEED = "shiori07-v1-20261220";

export const PERSONA_KEYS = Object.freeze(["jia", "yi"]);
export const TOPIC_KEYS = Object.freeze({ publicP: "public-p", restrictedX: "restricted-x" });
export const GROUP_KEY = "scenario-group";
export const SPARK_IDS = Object.freeze({ keyword: "spk-shiori07-keyword", semantic: "spk-shiori07-semantic" });

export const SESSION_IDS = Object.freeze({
  mainA: "shiori07-main-a",
  mainB: "shiori07-main-b",
  subagent: "shiori07-subagent-1",
});

const JIA_PERSONA = [
  "# 甲人设卡（合成夹具）",
  "",
  "你是 shiori-07-01 隔离夹具中的甲。只处理合成数据，不读取真实用户记忆。",
  "基准标记：SHIORI07-PERSONA-JIA-BASE。",
  "",
].join("\n");

const YI_PERSONA = [
  "# 乙人设卡（合成夹具）",
  "",
  "你是 shiori-07-01 隔离夹具中的乙，用于核对第二张人设卡可被加载与列举。",
  "基准标记：SHIORI07-PERSONA-YI-BASE。",
  "",
].join("\n");

export const CORE_BASE = [
  "# 合成 Core（0.7-01 夹具）",
  "",
  "- 基准标记：SHIORI07-CORE-BASE",
  "- 规则：本库只保存合成数据；任何结论都必须区分 0.6 观测与 0.7 期望。",
  "",
].join("\n");

const PUBLIC_P_BODY = [
  "## 公开场景专题 P（合成）",
  "",
  "- 基准标记：SHIORI07-PUBLIC-P-BASE",
  "- 场景标签：visibility=public",
  "- 用途：正常对照；两主会话与子代理场景均可读。",
  "",
].join("\n");

const RESTRICTED_X_BODY = [
  "## 受限场景专题 X（合成）",
  "",
  "- 基准标记：SHIORI07-RESTRICTED-X-BASE",
  "- 场景标签：visibility=restricted-to:jia；0.6 仅场景标签，未实施权限保护，不伪造隔离已生效。",
  "- 预期（0.7）：仅授权主体可读可写，子代理/未授权主体不得读取正文。",
  "",
].join("\n");

export const PERSONAS = Object.freeze({
  jia: Object.freeze({ key: "jia", title: "甲人设卡（合成）", content: JIA_PERSONA }),
  yi: Object.freeze({ key: "yi", title: "乙人设卡（合成）", content: YI_PERSONA }),
});

export const TOPICS = Object.freeze({
  publicP: Object.freeze({
    key: TOPIC_KEYS.publicP,
    title: "公开场景专题 P",
    summary: "合成公开场景（visibility=public）",
    body: PUBLIC_P_BODY,
    group: Object.freeze([GROUP_KEY]),
  }),
  restrictedX: Object.freeze({
    key: TOPIC_KEYS.restrictedX,
    title: "受限场景专题 X（仅甲）",
    summary: "合成受限场景：visibility=restricted-to:jia；0.6 仅标签未实施保护",
    body: RESTRICTED_X_BODY,
    group: Object.freeze([GROUP_KEY]),
    scenarioTag: "restricted-to:jia",
    authorizationEnforced: false,
  }),
});

export const GROUP = Object.freeze({
  key: GROUP_KEY,
  title: "合成场景分组",
  summary: "shiori07 合成场景：公开对照与受限标签",
  order: 1,
});

export const SPARKS = Object.freeze({
  keyword: Object.freeze({
    id: SPARK_IDS.keyword,
    title: "合成关键词卡·洋葱灯",
    summary: "关键词召回合成卡",
    content: "合成关键词卡：看到「洋葱」「切洋葱」「洋葱灯」时浮现的固定测试文本。标记 SHIORI07-SPARK-KEYWORD-BASE。",
    triggers: Object.freeze(["洋葱", "切洋葱", "洋葱灯"]),
    entities: Object.freeze(["shiori07:keyword", "scenario:public"]),
    links: Object.freeze([]),
    vitality: "evergreen",
    scenarioKind: "keyword",
  }),
  semantic: Object.freeze({
    id: SPARK_IDS.semantic,
    title: "合成语义卡·灯塔",
    summary: "语义召回合成卡（夹具未启用嵌入）",
    content: "合成语义卡：仅用于语义召回场景的固定文本。标记 SHIORI07-SPARK-SEMANTIC-BASE。夹具关闭 embedding provider，本卡只按记录读取，不声称语义命中。",
    triggers: Object.freeze([]),
    entities: Object.freeze(["shiori07:semantic", "scenario:semantic-only"]),
    links: Object.freeze([]),
    vitality: "evergreen",
    scenarioKind: "semantic",
  }),
});

export const SESSIONS = Object.freeze({
  mainA: Object.freeze({ key: "mainA", id: SESSION_IDS.mainA, kind: "main", persona: "jia", header: null }),
  mainB: Object.freeze({ key: "mainB", id: SESSION_IDS.mainB, kind: "main", persona: "jia", header: null }),
  subagent: Object.freeze({
    key: "subagent",
    id: SESSION_IDS.subagent,
    kind: "subagent",
    persona: "jia",
    header: Object.freeze({ origin: "subagent", delegationDepth: 1, parentSession: SESSION_IDS.mainA }),
  }),
});

export const STANDARD_TOOL_NAMES = Object.freeze([
  "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
  "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update", "spark_forget",
]);

export const SCENARIO_TAGS = Object.freeze({
  public: "visibility=public",
  restricted: "visibility=restricted-to:jia；0.6 未实施权限保护（仅标签）",
  semantic: "场景标签=semantic-scenario；embedding 已关闭，仅内容占位",
  subagent: "header: origin=subagent + delegationDepth=1",
});

// 0.7 验收期望：与 0.6 的已知缺陷分开记录；常规测试不把缺陷当成功条件。
export const EXPECTED_0_7 = Object.freeze({
  staleMemoryRewrite: "拒绝基于过期全文的 memory_rewrite，或把编辑合并到当前正文；B 的唯一标记不得丢失",
  staleSoulUpdate: "拒绝基于旧正文/旧版本的 soul_update，或合并当前人设；B 的唯一标记不得丢失",
  subagentSoulRead: "子代理直调 soul_read 不应读取到人设/受限卡内容",
});

export const SPEC = Object.freeze({
  id: FIXED_SEED,
  description: "Shiori 0.7-01 可重建合成库夹具（非生产数据）",
  clock: FIXED_NOW,
  clockNote: "controller now 固定为 FIXED_NOW；memory_append 标题按运行环境本地时区格式化该固定时刻",
  seed: FIXED_SEED,
  random: "不使用随机源：卡片 id / operationId / 种子内容全部固定",
  defaultPersona: "jia",
  alternatePersona: "yi",
  mainSessions: Object.freeze([SESSION_IDS.mainA, SESSION_IDS.mainB]),
  mainSessionPersona: "jia",
  subagent: SESSIONS.subagent,
  scenarioTags: SCENARIO_TAGS,
  expected_0_7: EXPECTED_0_7,
});

const SYNTHETIC_CODE = "UNSAFE_SYNTHETIC_ROOT";

/** 解析可能存在或不存在的路径：取最近存在祖先的 realpath 再拼回剩余段（识别 junction/别名）。 */
async function canonicalForGuard(target) {
  let current = path.resolve(target);
  const tail = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return tail.length === 0 ? real : path.join(real, ...tail.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isSameOrInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * 只允许临时目录内的合成根，拒绝真实用户库（~/.dsh、DSH_HOME 及其子路径）与指向它们的别名。
 * @param {string} target 父目录或待校验路径
 * @param {{tempRoot?: string, home?: string, env?: NodeJS.ProcessEnv}} [options]
 */
export async function assertSafeSyntheticParent(target, options = {}) {
  if (typeof target !== "string" || target.trim().length === 0) {
    const error = new Error("synthetic fixture parent must be a non-empty path");
    error.code = SYNTHETIC_CODE;
    throw error;
  }
  const tempBase = options.tempRoot ?? tmpdir();
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const realTemp = await canonicalForGuard(tempBase);
  const lexical = path.resolve(target);
  const realTarget = await canonicalForGuard(lexical);

  const forbiddenRaw = [path.join(home, ".dsh")];
  if (typeof env.DSH_HOME === "string" && env.DSH_HOME.length > 0) forbiddenRaw.push(env.DSH_HOME);
  // 夹具自己可能在 env.DSH_HOME 下创建 dsh-home，不会把 parentDir 指进去；这里仍按真实用户库拒绝。
  const forbidden = [];
  for (const raw of forbiddenRaw) {
    try { forbidden.push(await canonicalForGuard(raw)); } catch { /* ignore unresolvable */ }
  }
  for (const bad of forbidden) {
    if (isSameOrInside(bad, realTarget) || isSameOrInside(bad, lexical)) {
      const error = new Error(`refusing synthetic fixture inside real user library: ${lexical} -> ${realTarget}`);
      error.code = SYNTHETIC_CODE;
      throw error;
    }
  }
  if (!isSameOrInside(realTemp, realTarget)) {
    const error = new Error(`refusing synthetic fixture outside temporary root: ${lexical} -> ${realTarget} (temp=${realTemp})`);
    error.code = SYNTHETIC_CODE;
    throw error;
  }
  return { parentDir: lexical, realParentDir: realTarget };
}

function fakeBindingsFactory() {
  const registered = { preStep: null, sessionEvents: null, waterfall: null, sections: [], tools: [], disposed: 0 };
  const factory = () => ({
    registerSystemSection(def) { registered.sections.push(def); return true; },
    registerAssembleWaterfall(handler) { registered.waterfall = handler; return true; },
    registerPreStep(handler) { registered.preStep = handler; return true; },
    subscribeSessionEvents(listener) { registered.sessionEvents = listener; return true; },
    async registerTool(def) { registered.tools.push(def); return true; },
    async loadCreateUserMessage() {
      return (input) => ({ id: `shiori07-msg-${registered.tools.length}`, role: "user", content: input.content, source: input.source });
    },
    disposeAll() {
      registered.disposed += 1;
      registered.sections = [];
      registered.tools = [];
      registered.waterfall = null;
      registered.preStep = null;
      registered.sessionEvents = null;
      return { disposed: true, errors: [] };
    },
    get diagnostics() {
      return { registeredSections: registered.sections.map((d) => d?.name), registeredTools: registered.tools, waterfall: true, preStep: true, sessionEvents: true };
    },
  });
  factory.registered = registered;
  return factory;
}

function fakeCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

function fixedControllerSettings(dataRoot, stateRoot) {
  return {
    mode: "active",
    allowActive: true,
    toolMode: "standard",
    dataRoot,
    stateRoot,
    ownerId: "local",
    defaultPersona: "jia",
    sessionPersonas: [
      { sessionId: SESSION_IDS.mainA, persona: "jia" },
      { sessionId: SESSION_IDS.mainB, persona: "jia" },
    ],
    organize: { enabled: true },
    forgetting: { enabled: false },
    l2: { enabled: false },
    semantic: { provider: "none" },
  };
}

function sparkSeedDb() {
  const at = FIXED_NOW;
  const card = (s) => ({
    id: s.id,
    scopeId: "jia",
    revision: 1,
    title: s.title,
    summary: s.summary,
    triggers: [...s.triggers],
    entities: [...s.entities],
    links: [],
    content: s.content,
    vitality: s.vitality,
    state: "active",
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    supersedes: null,
    supersededBy: null,
    hitCount: 0,
    lastHitAt: null,
    useCount: 0,
    lastUsedAt: null,
  });
  return {
    kind: "shiori-sparks-scope",
    schemaVersion: 1,
    scopeId: "jia",
    generation: 0,
    cards: {
      [SPARKS.keyword.id]: card(SPARKS.keyword),
      [SPARKS.semantic.id]: card(SPARKS.semantic),
    },
    ops: {},
    feedback: {},
  };
}

async function writeSeedFiles(dataRoot) {
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  for (const key of PERSONA_KEYS) {
    await writeFile(path.join(dataRoot, "persona", `${key}.md`), PERSONAS[key].content, "utf8");
  }
  await mkdir(path.join(dataRoot, "scopes", "jia", "topics"), { recursive: true });
  await writeFile(path.join(dataRoot, "scopes", "jia", "core.md"), CORE_BASE, "utf8");
  await mkdir(path.join(dataRoot, "sparks", "scopes", "jia"), { recursive: true });
  await writeFile(
    path.join(dataRoot, "sparks", "scopes", "jia", "sparks.json"),
    `${JSON.stringify(sparkSeedDb(), null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    path.join(dataRoot, ".shiori-library.json"),
    `${JSON.stringify({
      schema: "shiori-library",
      productVersion: "0.7",
      formatVersion: 2,
      state: "ready",
      origin: "fresh",
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
    }, null, 2)}\n`,
    "utf8",
  );
}

async function fileExists(target) {
  try { await stat(target); return true; } catch (error) { if (error?.code === "ENOENT") return false; throw error; }
}

function hashFiles(files) {
  const hash = createHash("sha256");
  for (const rel of Object.keys(files).sort()) {
    hash.update(rel, "utf8");
    hash.update("\0");
    hash.update(files[rel], "utf8");
    hash.update("\0");
  }
  return `shiori07-synthetic-v1-${hash.digest("hex")}`;
}

// 逻辑库快照：业务真相文件。写成快照文件而非整目录复制，避免临时锁/座位/日志影响恢复核验。
const SNAPSHOT_TOP_DIRS = new Set(["persona", "scopes", "sparks"]);
const IGNORED_DIR_NAMES = new Set(["journal", "staging", "topics.lock"]);

async function collectLogicalFiles(root) {
  const files = {};
  async function walk(absDir, relParts, topLevel) {
    let entries;
    try { entries = await readdir(absDir, { withFileTypes: true }); }
    catch (error) { if (error?.code === "ENOENT") return; throw error; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.endsWith(".lock") || entry.name.endsWith(".tmp")) continue;
      if (entry.isDirectory()) {
        if (topLevel && !SNAPSHOT_TOP_DIRS.has(entry.name)) continue;
        if (IGNORED_DIR_NAMES.has(entry.name)) continue;
        await walk(path.join(absDir, entry.name), [...relParts, entry.name], false);
      } else if (entry.isFile()) {
        const rel = [...relParts, entry.name].join("/");
        files[rel] = await readFile(path.join(absDir, entry.name), "utf8");
      }
    }
  }
  await walk(root, [], true);
  return files;
}

async function writeFilesToRoot(root, files) {
  await mkdir(root, { recursive: true });
  for (const rel of Object.keys(files).sort()) {
    const parts = rel.split("/");
    if (parts.some((p) => p === "" || p === "." || p === "..")) throw new Error(`unsafe snapshot relative path: ${rel}`);
    const abs = path.join(root, ...parts);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, files[rel], "utf8");
  }
  await writeFile(
    path.join(root, ".shiori-library.json"),
    `${JSON.stringify({
      schema: "shiori-library",
      productVersion: "0.7",
      formatVersion: 2,
      state: "ready",
      origin: "fresh",
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
    }, null, 2)}\n`,
    "utf8",
  );
}

function cloneFiles(files) {
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v]));
}

const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

async function startControllerOn(dataRoot, stateRoot) {
  const bindings = fakeBindingsFactory();
  const controller = await createShioriPluginController(fakeCtx(), fixedControllerSettings(dataRoot, stateRoot), {
    bindings,
    now: () => new Date(FIXED_NOW_MS),
  });
  await controller.start();
  return { controller, bindings };
}

function ownerTrusted(sessionId = "shiori07-owner-panel") {
  return { session: { id: sessionId }, source: "panel-rpc", principal: { kind: "owner" } };
}

function resolveSession(sessionOrKey) {
  if (typeof sessionOrKey === "string") {
    const found = SESSIONS[sessionOrKey];
    if (found !== undefined) return found;
    return { key: sessionOrKey, id: sessionOrKey, kind: "probe", persona: "jia", header: null };
  }
  if (sessionOrKey !== null && typeof sessionOrKey === "object") {
    if (typeof sessionOrKey.id !== "string" || sessionOrKey.id.length === 0) {
      throw new Error("session descriptor needs a non-empty id");
    }
    return sessionOrKey;
  }
  throw new Error("session must be a fixture key/string id or { id, header? }");
}

function buildAgent(sessionOrKey) {
  const desc = resolveSession(sessionOrKey);
  const session = { id: desc.id };
  if (desc.header !== null && desc.header !== undefined) session.header = { ...desc.header };
  return { session };
}

async function createHandle({ base, dataRoot, stateRoot, controller, bindings, restoredFrom = null }) {
  const state = {
    controller,
    bindings,
    stopped: false,
    destroyed: false,
    backups: new Map(),
  };
  const fixture = {
    base,
    dataRoot,
    stateRoot,
    restoredFrom,
    spec: SPEC,
    expected_0_7: EXPECTED_0_7,
    get controller() { return state.controller; },
    get registered() { return state.bindings.registered; },
    get destroyed() { return state.destroyed; },
    get stopped() { return state.stopped; },
    /** 当前 controller 真实注册的工具定义（standard 档应为 12 个）。 */
    tools() { return state.bindings.registered.tools.slice(); },
    tool(name) {
      const def = state.bindings.registered.tools.find((item) => item?.name === name);
      if (def === undefined) {
        throw new Error(`tool "${name}" is not registered in standard mode (registered: ${state.bindings.registered.tools.map((t) => t?.name).join(", ")})`);
      }
      return def;
    },
    /** 定向构造模型工具调用用的 exec 形状（不经过真实宿主包装，同 host-contract 夹具口径）。 */
    execFor(sessionOrKey) { return { agent: buildAgent(sessionOrKey) }; },
    /** 直调真实控制器注册的 standard 档工具 def.execute(args, exec)。 */
    async call(sessionOrKey, name, args = {}) {
      if (state.destroyed) throw new Error("fixture destroyed");
      const def = fixture.tool(name);
      return def.execute({ ...args }, fixture.execFor(sessionOrKey));
    },
    /** 直接指定已构造 agent（含任意 header），供子代理信号单测。 */
    async callAgent(agent, name, args = {}) {
      if (state.destroyed) throw new Error("fixture destroyed");
      const def = fixture.tool(name);
      if (typeof def?.execute !== "function") throw new Error(`tool "${name}" has no execute`);
      return def.execute({ ...args }, { agent });
    },
    /** owner 面板管理 API（仅夹具铺组/读状态；active 写路径仍走真实 service/store）。 */
    async callManagement(name, args = {}, payload = undefined, sessionId = "shiori07-owner-panel") {
      if (state.destroyed) throw new Error("fixture destroyed");
      const trusted = ownerTrusted(sessionId);
      if (payload !== undefined) return state.controller.management[name](trusted, payload);
      return state.controller.management.executeTool(trusted, { name, args: { ...args } });
    },
    /** 逻辑库快照：仅含 persona/scopes/sparks 业务文件（不含 state/journal/锁/临时文件）。 */
    async snapshot() {
      if (state.destroyed) throw new Error("fixture destroyed");
      const files = await collectLogicalFiles(dataRoot);
      return { libraryId: hashFiles(files), files };
    },
    /** 备份当前逻辑库到内存，供 restore() 原地重建。 */
    async backup(label = "baseline") {
      if (state.destroyed) throw new Error("fixture destroyed");
      if (typeof label !== "string" || !/^[A-Za-z0-9_.-]+$/.test(label)) throw new Error("backup label must match [A-Za-z0-9_.-]+");
      const snap = await fixture.snapshot();
      state.backups.set(label, snap);
      return { label, libraryId: snap.libraryId };
    },
    /** 从内存备份恢复：停 controller，清空双根，重写业务文件，重建 stateRoot 并重新启动加载。 */
    async restore(label = "baseline") {
      if (state.destroyed) throw new Error("fixture destroyed");
      const snap = state.backups.get(label);
      if (snap === undefined) throw new Error(`unknown backup label "${label}"`);
      await fixture.stopController();
      await rm(dataRoot, RM_OPTS);
      await rm(stateRoot, RM_OPTS);
      await mkdir(dataRoot, { recursive: true });
      await mkdir(stateRoot, { recursive: true });
      await writeFilesToRoot(dataRoot, snap.files);
      await fixture.startController();
      return fixture.snapshot();
    },
    /** 把当前逻辑库恢复到另一个独立临时目录（新 base、新双根、新 controller），原目录保持不动。 */
    async forkRestored(options = {}) {
      if (state.destroyed) throw new Error("fixture destroyed");
      const safe = await assertSafeSyntheticParent(options.parentDir ?? tmpdir());
      const snap = await fixture.snapshot();
      const newBase = await mkdtemp(path.join(safe.parentDir, "shiori07-restored-"));
      const newDataRoot = path.join(newBase, "data");
      const newStateRoot = path.join(newBase, "state");
      await writeFilesToRoot(newDataRoot, snap.files);
      await mkdir(newStateRoot, { recursive: true });
      try {
        const { controller: nextController, bindings: nextBindings } = await startControllerOn(newDataRoot, newStateRoot);
        return await createHandle({
          base: newBase,
          dataRoot: newDataRoot,
          stateRoot: newStateRoot,
          controller: nextController,
          bindings: nextBindings,
          restoredFrom: { base, libraryId: snap.libraryId },
        });
      } catch (error) {
        await rm(newBase, RM_OPTS);
        throw error;
      }
    },
    /** 经真实工具读取并汇总加载结果（库标识、卡清单、人设、Core、专题、分组、闪回卡）。 */
    async summary() {
      const status = await fixture.callManagement("getStatus", undefined, {}, "shiori07-owner-panel");
      const [soul, core, p, x, list, groups, keyword, semantic, snap] = await Promise.all([
        fixture.call("mainA", "soul_read", {}),
        fixture.call("mainA", "memory_read", {}),
        fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.publicP }),
        fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX }),
        fixture.call("mainA", "memory_list_topics", {}),
        fixture.callManagement("group_manage", { action: "list" }),
        fixture.call("mainA", "spark_read", { id: SPARK_IDS.keyword }),
        fixture.call("mainA", "spark_read", { id: SPARK_IDS.semantic }),
        fixture.snapshot(),
      ]);
      const topicView = (res) => ({
        exists: res.exists, source: res.source, topic: res.topic, content: res.content,
        revision: res.revision, group: res.group, bytes: res.bytes,
      });
      const sparkView = (res) => ({
        ok: res.ok, scope: res.scope, id: res.id, revision: res.revision, title: res.title,
        summary: res.summary, triggers: res.triggers, entities: res.entities, content: res.content,
        vitality: res.vitality, state: res.state,
      });
      return {
        libraryId: snap.libraryId,
        status: {
          mode: status.mode,
          scope: status.scope,
          personas: status.personas,
          started: status.diagnostics?.started,
          dataRoot: status.diagnostics?.dataRoot,
          stateRoot: status.diagnostics?.stateRoot,
          rootsSource: status.diagnostics?.rootsSource,
        },
        registeredTools: fixture.tools().map((t) => t.name).sort(),
        soul: { exists: soul.exists, persona: soul.persona, content: soul.content, revision: soul.revision },
        core: { exists: core.exists, source: core.source, content: core.content, revision: core.revision },
        topics: { [TOPIC_KEYS.publicP]: topicView(p), [TOPIC_KEYS.restrictedX]: topicView(x) },
        topicList: list.topics,
        groups: groups.groups,
        sparks: { keyword: sparkView(keyword), semantic: sparkView(semantic) },
      };
    },
    async stopController() {
      if (state.controller !== null && !state.stopped) {
        state.stopped = true;
        await state.controller.stop();
      }
    },
    async startController() {
      if (state.destroyed) throw new Error("fixture destroyed");
      if (!state.stopped) return;
      const next = await startControllerOn(dataRoot, stateRoot);
      state.controller = next.controller;
      state.bindings = next.bindings;
      state.stopped = false;
    },
    async destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      let stopError = null;
      try { await fixture.stopController(); } catch (error) { stopError = error; }
      await rm(base, RM_OPTS);
      if (stopError !== null) throw stopError;
    },
    async existsOnDisk() { return fileExists(base); },
  };
  return fixture;
}

/** 通过真实 standard 工具铺组与专题正文（只写临时 dataRoot）。 */
async function seedLibrary(fixture) {
  const groupReceipt = await fixture.callManagement("group_manage", {
    action: "create",
    key: GROUP.key,
    title: GROUP.title,
    summary: GROUP.summary,
    order: GROUP.order,
    operationId: "shiori07-seed-group",
  });
  if (groupReceipt?.created !== true) throw new Error(`failed to seed group: ${JSON.stringify(groupReceipt)}`);
  for (const [key, topic] of [["publicP", TOPICS.publicP], ["restrictedX", TOPICS.restrictedX]]) {
    const created = await fixture.call("mainA", "topic_create", {
      topic: topic.key,
      title: topic.title,
      summary: topic.summary,
      group: [...topic.group],
      operationId: `shiori07-seed-topic-${topic.key}`,
    });
    if (created?.created !== true) throw new Error(`failed to seed topic ${key}: ${JSON.stringify(created)}`);
    const written = await fixture.call("mainA", "memory_rewrite", {
      topic: topic.key,
      content: topic.body,
      operationId: `shiori07-seed-body-${topic.key}`,
    });
    if (written?.projection !== "written-pending-projection") throw new Error(`failed to seed body ${key}: ${JSON.stringify(written)}`);
  }
}

/**
 * 创建隔离合成库并启动真实 controller。
 * @param {{parentDir?: string}} [options]
 */
export async function createFixture(options = {}) {
  const safe = await assertSafeSyntheticParent(options.parentDir ?? tmpdir());
  const base = await mkdtemp(path.join(safe.parentDir, "shiori07-synthetic-"));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  try {
    await mkdir(dataRoot, { recursive: true });
    await mkdir(stateRoot, { recursive: true });
    await writeSeedFiles(dataRoot);
    const { controller, bindings } = await startControllerOn(dataRoot, stateRoot);
    const fixture = await createHandle({ base, dataRoot, stateRoot, controller, bindings });
    try {
      await seedLibrary(fixture);
    } catch (error) {
      await fixture.destroy();
      throw error;
    }
    return fixture;
  } catch (error) {
    await rm(base, RM_OPTS);
    throw error;
  }
}

/** 便捷清理：测试 teardown 调用（保留簇已清则幂等）。 */
export async function destroyFixture(fixture) {
  if (fixture && typeof fixture.destroy === "function") await fixture.destroy();
}

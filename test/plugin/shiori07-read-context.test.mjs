// 0.7-01 (T03) · 宿主无关只读上下文公共入口单元测试
// 覆盖：六站点门控矩阵与次序、三档工具可见名单、只读上下文编排（拒绝不触碰 io、
// 身份字段不参与授权）、Spark 纯计划、DSH 适配层可信身份映射。

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  READ_SITES, READ_DECISIONS, READ_COUNTERS,
  resolveReadGate, visibleToolNames, describeReadCapabilities,
  planSparkDelivery, readOnlyContext, normalizeReadSubject,
} from "../../src/host/read-context.mjs";
import { dshReadSubject, dshReadGate, readDshContext } from "../../src/host/dsh-adapter.mjs";

const CATALOG = [
  "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
  "core_write", "topic_append", "topic_create", "memory_list_topics", "group_manage",
  "spark_save", "spark_read", "spark_update", "spark_forget", "spark_feedback",
  "spark_graph", "spark_link", "spark_unlink",
];
const STANDARD = ["soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite", "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update", "spark_forget"];
const LITE = ["soul_read", "memory_read", "memory_search", "memory_append", "memory_rewrite", "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update"];

const MAIN = Object.freeze({ sessionId: "s-main", subagent: false });
const SUB = Object.freeze({ sessionId: "s-sub", subagent: true });
const MISSING = Object.freeze({ sessionId: null, subagent: false });
const ACTIVE = Object.freeze({ started: true, banned: false, l2Enabled: true, completeShadowed: false, degraded: false });
const AGENT_MAIN = { session: { id: "s-main" } };
const AGENT_SUB = { session: { id: "s-sub", header: { origin: "subagent" } } };

test("门控：section / assemble / pre-step 对准 0.6 子代理、停用、遮蔽与缺证据次序", () => {
  // section：子代理与缺证据恒空，不记 subagentGateSkips。
  for (const site of [READ_SITES.SECTION_PERSONA, READ_SITES.SECTION_CORE]) {
    assert.deepEqual({ ...resolveReadGate(site, { subject: MAIN, runtime: ACTIVE }) }, { site, decision: "allow", gate: "ok", counter: null });
    const sub = resolveReadGate(site, { subject: SUB, runtime: ACTIVE });
    assert.equal(sub.decision, READ_DECISIONS.SKIP);
    assert.equal(sub.gate, "subagent");
    assert.equal(sub.counter, null);
    const missing = resolveReadGate(site, { subject: MISSING, runtime: ACTIVE });
    assert.equal(missing.decision, "skip");
    assert.equal(missing.gate, "missing-evidence");
    assert.equal(missing.counter, null);
    assert.equal(Object.isFrozen(sub), true);
  }

  // assemble：子代理（记 subagentGateSkips）→ 停用/禁用 → 启动期 complete 遮蔽 → 缺证据（记 assembliesDiagnosticOnly）→ 允许。
  const asmSub = resolveReadGate(READ_SITES.ASSEMBLE, { subject: SUB, runtime: { started: false, completeShadowed: true } });
  assert.equal(asmSub.decision, "skip");
  assert.equal(asmSub.gate, "subagent");
  assert.equal(asmSub.counter, READ_COUNTERS.SUBAGENT_GATE_SKIPS);
  const asmStopped = resolveReadGate(READ_SITES.ASSEMBLE, { subject: MISSING, runtime: { started: false, completeShadowed: true } });
  assert.equal(asmStopped.gate, "not-active");
  assert.equal(asmStopped.counter, null);
  const asmBanned = resolveReadGate(READ_SITES.ASSEMBLE, { subject: MAIN, runtime: { started: true, banned: true } });
  assert.equal(asmBanned.gate, "not-active");
  const asmShadow = resolveReadGate(READ_SITES.ASSEMBLE, { subject: MISSING, runtime: { started: true, completeShadowed: true } });
  assert.equal(asmShadow.gate, "complete-shadowed");
  assert.equal(asmShadow.counter, null);
  const asmMissing = resolveReadGate(READ_SITES.ASSEMBLE, { subject: MISSING, runtime: ACTIVE });
  assert.equal(asmMissing.decision, "skip");
  assert.equal(asmMissing.gate, "missing-evidence");
  assert.equal(asmMissing.counter, READ_COUNTERS.ASSEMBLIES_DIAGNOSTIC_ONLY);
  assert.equal(resolveReadGate(READ_SITES.ASSEMBLE, { subject: MAIN, runtime: ACTIVE }).decision, "allow");

  // pre-step：子代理（记 subagentGateSkips）→ L2 关闭 → 停用/禁用 → 缺证据 → 允许。
  const preSub = resolveReadGate(READ_SITES.PRE_STEP, { subject: SUB, runtime: { started: false, l2Enabled: false } });
  assert.equal(preSub.gate, "subagent");
  assert.equal(preSub.counter, READ_COUNTERS.SUBAGENT_GATE_SKIPS);
  assert.equal(resolveReadGate(READ_SITES.PRE_STEP, { subject: MAIN, runtime: { started: true, l2Enabled: false } }).gate, "l2-disabled");
  assert.equal(resolveReadGate(READ_SITES.PRE_STEP, { subject: MAIN, runtime: { started: false, l2Enabled: true } }).gate, "not-active");
  assert.equal(resolveReadGate(READ_SITES.PRE_STEP, { subject: MISSING, runtime: ACTIVE }).gate, "missing-evidence");
  assert.equal(resolveReadGate(READ_SITES.PRE_STEP, { subject: MAIN, runtime: ACTIVE }).decision, "allow");

  assert.throws(() => resolveReadGate("bogus", { subject: MAIN, runtime: ACTIVE }), (error) => error.code === "INVALID_INPUT");
  assert.throws(() => resolveReadGate(undefined, {}), (error) => error.code === "INVALID_INPUT");
});

test("门控：tool-exec 次序（模式隐藏→缺证据→降级→未启动→允许），且不对子代理设门", () => {
  const gate = (subject, runtime, mode, name) => resolveReadGate(READ_SITES.TOOL_EXEC, { subject, runtime, tool: { mode, name } });
  assert.equal(gate(MAIN, ACTIVE, "full", "memory_read").decision, "allow");
  assert.equal(gate(MAIN, ACTIVE, "full", "core_write").decision, "allow");
  assert.equal(gate(SUB, ACTIVE, "full", "memory_read").decision, "allow");
  // 模式隐藏先于缺证据/停用。
  const hiddenMissing = gate(MISSING, { started: false, degraded: true }, "lite", "soul_update");
  assert.equal(hiddenMissing.decision, "deny");
  assert.equal(hiddenMissing.gate, "mode-hidden");
  assert.equal(gate(MAIN, ACTIVE, "standard", "core_write").gate, "mode-hidden");
  assert.equal(gate(MAIN, ACTIVE, "lite", "spark_forget").gate, "mode-hidden");
  assert.equal(gate(MAIN, ACTIVE, "standard", "spark_forget").decision, "allow");
  assert.equal(gate(MAIN, ACTIVE, "lite", "soul_read").decision, "allow");
  assert.equal(gate(MAIN, ACTIVE, "lite", "bogus").gate, "mode-hidden");
  assert.equal(gate(MAIN, ACTIVE, "nope", "memory_read").gate, "mode-hidden");
  // 缺证据先于降级/停用。
  const missing = gate(MISSING, { started: false, degraded: true, banned: true }, "full", "memory_read");
  assert.equal(missing.decision, "deny");
  assert.equal(missing.gate, "missing-evidence");
  // 降级先于停用（0.6 P1#8：降级挂载不宣称 started，必须报 UNSUPPORTED 而不是 INVALID_STATE）。
  const degraded = gate(MAIN, { started: false, degraded: true, banned: true }, "full", "memory_read");
  assert.equal(degraded.gate, "degraded");
  assert.equal(gate(MAIN, { started: false, degraded: false }, "full", "memory_read").gate, "not-active");
  assert.equal(gate(MAIN, { started: true, banned: true }, "full", "memory_read").gate, "not-active");
  assert.equal(gate(MAIN, { started: true, banned: false }, "full", "memory_read").decision, "allow");
});

test("门控：read 站点允许子代理只读查询，但停用/缺证据拒绝", () => {
  assert.equal(resolveReadGate(READ_SITES.READ, { subject: MAIN, runtime: ACTIVE }).decision, "allow");
  assert.equal(resolveReadGate(READ_SITES.READ, { subject: SUB, runtime: ACTIVE }).decision, "allow");
  assert.equal(resolveReadGate(READ_SITES.READ, { subject: MISSING, runtime: ACTIVE }).gate, "missing-evidence");
  assert.equal(resolveReadGate(READ_SITES.READ, { subject: MAIN, runtime: { started: false } }).gate, "not-active");
  assert.equal(resolveReadGate(READ_SITES.READ, { subject: MISSING, runtime: { banned: true } }).gate, "not-active");
});

test("返工 R1/R3 门控：read 对未配置/非 active/降级/停用显式拒绝，且不改其他站点旧口径", () => {
  // 旧调用方未给 configured/active：默认 true，ACTIVE 仍放行（向后兼容）。
  assert.equal(resolveReadGate(READ_SITES.READ, { subject: MAIN, runtime: ACTIVE }).decision, "allow");
  const gate = (runtime, subject = MAIN) => resolveReadGate(READ_SITES.READ, { subject, runtime });
  // inert：配置不可用，即使 start 后 started=true 且带 session。
  const inert = gate({ started: true, configured: false, active: false });
  assert.deepEqual({ ...inert }, { site: "read", decision: "deny", gate: "not-configured", counter: null });
  // shadow（根已配置但非 active）：start 后 started=true 也必须拒绝。
  const shadow = gate({ started: true, configured: true, active: false });
  assert.equal(shadow.decision, "deny");
  assert.equal(shadow.gate, "not-active");
  // degraded：started=false 但降级原因先于 not-active 报出。
  const degraded = gate({ started: false, configured: true, active: true, degraded: true });
  assert.equal(degraded.decision, "deny");
  assert.equal(degraded.gate, "degraded");
  // stopped/banned：active 配置仍在但 started=false 或 banned=true。
  assert.equal(gate({ started: false, configured: true, active: true }).gate, "not-active");
  assert.equal(gate({ started: true, banned: true, configured: true, active: true }).gate, "not-active");
  // 身份证据缺失次序仍在运行态之后。
  assert.equal(gate({ started: true, configured: true, active: true, degraded: false }, MISSING).gate, "missing-evidence");
  // 只在 READ 站点新增 configured/active 语义：assemble/pre-step/tool-exec 旧路径不受影响。
  assert.equal(resolveReadGate(READ_SITES.ASSEMBLE, { subject: MAIN, runtime: { started: true, configured: false, active: false } }).decision, "allow");
  assert.equal(resolveReadGate(READ_SITES.PRE_STEP, { subject: MAIN, runtime: { started: true, l2Enabled: true, configured: false, active: false } }).decision, "allow");
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: MAIN, runtime: { started: true, configured: false, active: false }, tool: { mode: "full", name: "memory_read" } }).decision, "allow");
  assert.equal(resolveReadGate(READ_SITES.SECTION_PERSONA, { subject: MAIN, runtime: { configured: false, active: false } }).decision, "allow");
});

test("三档工具可见名单与 0.6 实际注册同源（顺序、数量、差集）", () => {
  assert.deepEqual([...visibleToolNames("full", CATALOG)], CATALOG);
  assert.deepEqual([...visibleToolNames("standard", CATALOG)], STANDARD);
  assert.deepEqual([...visibleToolNames("lite", CATALOG)], LITE);
  assert.equal(visibleToolNames("full", CATALOG).length, 19);
  assert.equal(visibleToolNames("standard", CATALOG).length, 12);
  assert.equal(visibleToolNames("lite", CATALOG).length, 10);
  assert.equal(visibleToolNames("lite", CATALOG).includes("soul_update"), false);
  assert.equal(visibleToolNames("lite", CATALOG).includes("spark_forget"), false);
  assert.equal(visibleToolNames("standard", CATALOG).includes("core_write"), false);
  assert.equal(visibleToolNames("standard", CATALOG).includes("soul_update"), true);
  assert.equal(visibleToolNames("full", CATALOG).includes("semantic_rebuild"), false);
  assert.deepEqual([...visibleToolNames("lite", CATALOG.map((name) => ({ name })))], LITE);
  assert.throws(() => visibleToolNames("turbo", CATALOG), (error) => error.code === "INVALID_INPUT");
  assert.deepEqual([...visibleToolNames("full", [])], []);
});

test("能力总览：子代理装配/投递被门控，但工具枚举与只读查询仍开放", () => {
  const capsMain = describeReadCapabilities({ subject: MAIN, runtime: ACTIVE, toolMode: "standard", catalogNames: CATALOG });
  assert.equal(capsMain.gates.personaSection.decision, "allow");
  assert.equal(capsMain.gates.coreSection.decision, "allow");
  assert.equal(capsMain.gates.assemble.decision, "allow");
  assert.equal(capsMain.gates.preStep.decision, "allow");
  assert.equal(capsMain.gates.read.decision, "allow");
  assert.deepEqual([...capsMain.tools.visible], STANDARD);
  assert.equal(capsMain.tools.mode, "standard");
  assert.equal(Object.isFrozen(capsMain), true);
  assert.equal(Object.isFrozen(capsMain.gates), true);

  const capsSub = describeReadCapabilities({ subject: SUB, runtime: ACTIVE, toolMode: "lite", catalogNames: CATALOG });
  assert.equal(capsSub.gates.personaSection.gate, "subagent");
  assert.equal(capsSub.gates.coreSection.gate, "subagent");
  assert.equal(capsSub.gates.assemble.counter, "subagentGateSkips");
  assert.equal(capsSub.gates.preStep.counter, "subagentGateSkips");
  assert.equal(capsSub.gates.read.decision, "allow");
  assert.deepEqual([...capsSub.tools.visible], LITE);

  // 外来字段（伪造 subagent/sessionId 类型）被归一化丢弃。
  assert.deepEqual({ ...normalizeReadSubject({ sessionId: 42, subagent: "true", scopeId: "cobalt", persona: "cobalt" }) }, { sessionId: null, subagent: false });
});

test("planSparkDelivery：纯函数计划与生产同源，不改入参、不写文件", () => {
  const sparks = [
    { id: "spk-aaaaaaaaaaaaaaaa", scopeId: "amber", state: "active", revision: 1, title: "出差票据", content: "东京出差的报销票据放在蓝色封面的本子里。", triggers: ["出差", "票据"], entities: [], links: [], vitality: "evergreen" },
    { id: "spk-bbbbbbbbbbbbbbbb", scopeId: "amber", state: "active", revision: 1, title: "会议纪要", content: "每周一上午整理上周的会议纪要。", triggers: ["会议"], entities: [], links: [], vitality: "evergreen" },
  ];
  const before = JSON.stringify(sparks);
  const seenKeys = Object.freeze([]);
  const plan = planSparkDelivery({ scopeId: "amber", sessionId: "s-main", contextEpoch: 0, sparks, seenKeys, userText: "我上次出差报账需要哪些票据？", maxSeeds: 3, maxRelated: 2, maxChars: 2400 });
  assert.equal(JSON.stringify(sparks), before);
  assert.deepEqual(plan.delivery.delivered, [{ id: "spk-aaaaaaaaaaaaaaaa", revision: 1 }]);
  assert.deepEqual(plan.delivery.dropped, []);
  assert.equal(plan.delivery.chars, plan.delivery.text.length);
  assert.equal(plan.delivery.text, "【记忆卡·非用户发言】\n[spark:spk-aaaaaaaaaaaaaaaa rev1] 出差票据\n东京出差的报销票据放在蓝色封面的本子里。");
  assert.equal(plan.match.seeds.length, 1);

  const empty = planSparkDelivery({ scopeId: "amber", sessionId: "s-main", contextEpoch: 0, sparks, seenKeys: [], userText: "钴蓝核心规则是什么", maxSeeds: 3, maxRelated: 2, maxChars: 2400 });
  assert.equal(empty.delivery.text, "");
  assert.deepEqual(empty.delivery.delivered, []);

  const budget = planSparkDelivery({ scopeId: "amber", sessionId: "s-main", contextEpoch: 0, sparks, seenKeys: [], userText: "出差票据", maxSeeds: 3, maxRelated: 2, maxChars: 10 });
  assert.equal(budget.delivery.text, "");
  assert.equal(budget.delivery.dropped[0].id, "spk-aaaaaaaaaaaaaaaa");
  assert.equal(budget.delivery.dropped[0].reason, "budget");
});

function stubIo(trace, overrides = {}) {
  return {
    listToolNames: async () => { trace.push("listToolNames"); return CATALOG; },
    resolveScope: async (arg) => { trace.push(["resolveScope", arg]); return { sessionId: "s-main", workspace: null, persona: "amber", scopeId: "amber", ownerId: "local", generation: 1, source: "read-context" }; },
    readPersona: async (scopeId) => { trace.push(["readPersona", scopeId]); return { name: "amber", text: "PERSONA-TEXT" }; },
    readCore: async (scopeId) => { trace.push(["readCore", scopeId]); return { text: "CORE\n\n\n## 主题记忆索引\n- ta [amber] — 甲摘要", body: "CORE", revision: "rev-1" }; },
    listTopics: async (scopeId) => { trace.push(["listTopics", scopeId]); return [{ key: "ta", title: "甲主题", summary: "甲摘要", scopeId: "amber", archived: false, revision: "r1", updated: "2026-12-21T00:00:00.000Z" }]; },
    listSparks: async (scopeId) => { trace.push(["listSparks", scopeId]); return [{ id: "spk-aaaaaaaaaaaaaaaa", scopeId: "amber", state: "active", revision: 1, title: "出差票据", content: "东京出差的报销票据放在蓝色封面的本子里。", triggers: ["出差", "票据"], entities: [], links: [], vitality: "evergreen" }]; },
    readSparkLedger: async (scopeId, sessionId) => { trace.push(["readSparkLedger", scopeId, sessionId]); return { contextEpoch: 0, seenKeys: [] }; },
    ...overrides,
  };
}

test("readOnlyContext：拒绝/跳过时不触碰业务 io；请求里的身份字段永不参与授权", async () => {
  const trace = [];
  const trustedMain = { subject: MAIN, runtime: ACTIVE, settings: { toolMode: "full", budgets: { spark: { seedCount: 3, linkCount: 2, maxChars: 2400 } } } };

  // 请求夹带身份字段：忽略了它们，作用域只来自可信 subject。
  const spoofed = await readOnlyContext({
    trusted: trustedMain,
    request: { kind: "context", sessionId: "s-victim", scopeId: "cobalt", persona: "cobalt", ownerId: "evil", subagent: true, message: "我上次出差报账需要哪些票据？" },
    io: stubIo(trace),
  });
  const resolveCalls = trace.filter((entry) => Array.isArray(entry) && entry[0] === "resolveScope");
  assert.deepEqual(resolveCalls, [["resolveScope", { sessionId: "s-main", subagent: false }]]);
  assert.equal(spoofed.subject.sessionId, "s-main");
  assert.equal(spoofed.subject.subagent, false);
  assert.equal(spoofed.scope.scopeId, "amber");
  assert.equal(spoofed.persona.text, "PERSONA-TEXT");
  assert.equal(spoofed.core.body, "CORE");
  assert.equal(spoofed.core.revision, "rev-1");
  assert.deepEqual(spoofed.directory.topics, [{ key: "ta", title: "甲主题", summary: "甲摘要", scopeId: "amber", archived: false }]);
  assert.equal(spoofed.sparkPlan.skipped, null);
  assert.equal(spoofed.sparkPlan.text, "【记忆卡·非用户发言】\n[spark:spk-aaaaaaaaaaaaaaaa rev1] 出差票据\n东京出差的报销票据放在蓝色封面的本子里。");
  assert.deepEqual(spoofed.sparkPlan.delivered, [{ id: "spk-aaaaaaaaaaaaaaaa", revision: 1 }]);
  assert.deepEqual(spoofed.tools, { mode: "full", names: CATALOG });
  assert.equal(spoofed.gates.read.decision, "allow");
  assert.equal(JSON.stringify(spoofed).includes("scopeId\":\"cobalt"), false);

  // 停用：只列工具目录，不解析 scope、不读业务。
  const traceStopped = [];
  const stopped = await readOnlyContext({ trusted: { ...trustedMain, runtime: { started: false } }, request: { kind: "context", message: "出差" }, io: stubIo(traceStopped) });
  assert.deepEqual(traceStopped, ["listToolNames"]);
  assert.equal(stopped.scope, null);
  assert.equal(stopped.persona, null);
  assert.equal(stopped.sparkPlan, null);
  assert.equal(stopped.gates.read.gate, "not-active");

  // 缺证据：deny missing-evidence，仍不触碰业务 io。
  const traceMissing = [];
  const missing = await readOnlyContext({ trusted: { ...trustedMain, subject: MISSING }, request: { kind: "context", message: "出差" }, io: stubIo(traceMissing) });
  assert.deepEqual(traceMissing, ["listToolNames"]);
  assert.equal(missing.gates.read.gate, "missing-evidence");
  assert.equal(missing.scope, null);

  // kind=tools：无需 scope，停用/缺证据也能如实枚举模式可见名单。
  const traceTools = [];
  const tools = await readOnlyContext({ trusted: { ...trustedMain, subject: MISSING, runtime: { started: false } }, request: { kind: "tools" }, io: stubIo(traceTools) });
  assert.deepEqual(traceTools, ["listToolNames"]);
  assert.deepEqual(tools.tools, { mode: "full", names: CATALOG });
  assert.equal(tools.scope, null);

  // 子代理：装配/投递门控跳过，只读查询仍允许，Spark 计划标 skipped=subagent 且不读卡片。
  const traceSub = [];
  const sub = await readOnlyContext({ trusted: { ...trustedMain, subject: SUB }, request: { kind: "spark-plan", message: "我上次出差报账需要哪些票据？" }, io: stubIo(traceSub) });
  assert.equal(sub.gates.personaSection.gate, "subagent");
  assert.equal(sub.gates.assemble.gate, "subagent");
  assert.equal(sub.gates.preStep.gate, "subagent");
  assert.equal(sub.gates.read.decision, "allow");
  assert.deepEqual(sub.sparkPlan, { text: "", chars: 0, delivered: [], dropped: [], skipped: "subagent" });
  assert.deepEqual(traceSub.filter((e) => Array.isArray(e)).map((e) => e[0]), ["resolveScope"]);
  assert.equal(sub.persona, null);
  assert.equal(sub.core, null);

  // L2 关闭：Spark 计划 skipped=l2-disabled，不读 sparks / 账本。
  const traceL2Off = [];
  const l2off = await readOnlyContext({ trusted: { ...trustedMain, runtime: { ...ACTIVE, l2Enabled: false } }, request: { kind: "spark-plan", message: "出差票据" }, io: stubIo(traceL2Off) });
  assert.deepEqual(l2off.sparkPlan, { text: "", chars: 0, delivered: [], dropped: [], skipped: "l2-disabled" });
  assert.equal(traceL2Off.some((e) => Array.isArray(e) && (e[0] === "listSparks" || e[0] === "readSparkLedger")), false);

  // 空消息：no-user-text，不读 sparks。
  const traceEmpty = [];
  const empty = await readOnlyContext({ trusted: trustedMain, request: { kind: "spark-plan", message: "   " }, io: stubIo(traceEmpty) });
  assert.equal(empty.sparkPlan.skipped, "no-user-text");
  assert.equal(traceEmpty.some((e) => Array.isArray(e) && (e[0] === "listSparks" || e[0] === "readSparkLedger")), false);

  // 分项读取只调用对应原语；非法 kind 以 INVALID_INPUT 拒绝。
  const tracePersona = [];
  const personaOnly = await readOnlyContext({ trusted: trustedMain, request: { kind: "persona" }, io: stubIo(tracePersona) });
  assert.equal(personaOnly.persona.text, "PERSONA-TEXT");
  assert.equal(personaOnly.core, null);
  assert.deepEqual(tracePersona.filter((e) => Array.isArray(e)).map((e) => e[0]), ["resolveScope", "readPersona"]);
  await assert.rejects(
    () => readOnlyContext({ trusted: trustedMain, request: { kind: "nope" }, io: stubIo([]) }),
    (error) => error.code === "INVALID_INPUT" && /unknown read context kind/.test(error.message),
  );
  // 垃圾 subject 不崩溃，一律按缺证据处理。
  const garbage = await readOnlyContext({ trusted: { subject: "forged", runtime: ACTIVE, settings: { toolMode: "full" } }, request: { kind: "context" }, io: stubIo([]) });
  assert.equal(garbage.subject.sessionId, null);
  assert.equal(garbage.gates.read.decision, "deny");
  assert.equal(garbage.gates.read.gate, "missing-evidence");
});

test("0.7 T05 边界：子代理 tool-exec 禁写禁私读，readOnlyContext 仅放行显式 public Topic", async () => {
  // tool-exec：子代理禁止 soul_read / write / spark / manage，只放行公开 Topic 读/搜/列。
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: SUB, runtime: ACTIVE, tool: { mode: "full", name: "soul_read" } }).gate, "subagent-forbidden");
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: SUB, runtime: ACTIVE, tool: { mode: "full", name: "memory_append" } }).gate, "subagent-forbidden");
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: SUB, runtime: ACTIVE, tool: { mode: "full", name: "spark_save" } }).gate, "subagent-forbidden");
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: SUB, runtime: ACTIVE, tool: { mode: "full", name: "memory_read" } }).decision, "allow");
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: SUB, runtime: ACTIVE, tool: { mode: "full", name: "memory_search" } }).decision, "allow");
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: SUB, runtime: ACTIVE, tool: { mode: "full", name: "memory_list_topics" } }).decision, "allow");

  // 伪造身份在 read / tool-exec 均拒绝。
  const forged = { sessionId: "s-forged", subagent: false, forged: true };
  assert.equal(resolveReadGate(READ_SITES.READ, { subject: forged, runtime: ACTIVE }).gate, "forged-identity");
  assert.equal(resolveReadGate(READ_SITES.TOOL_EXEC, { subject: forged, runtime: ACTIVE, tool: { mode: "full", name: "memory_read" } }).gate, "forged-identity");

  // readOnlyContext（subagent）：零 persona/core/scope/spark，仅保留显式 visibility === "public" 的 Topic 与公开计数。
  const traceSubCtx = [];
  const trustedSub = { subject: SUB, runtime: ACTIVE, settings: { toolMode: "full", budgets: { spark: { seedCount: 3, linkCount: 2, maxChars: 2400 } } } };
  const subCtx = await readOnlyContext({
    trusted: trustedSub,
    request: { kind: "context", message: "出差票据" },
    io: stubIo(traceSubCtx, {
      listTopics: async (scopeId) => {
        traceSubCtx.push(["listTopics", scopeId]);
        return [
          { key: "priv-a", title: "私有主题", summary: "不能泄露", scopeId: "amber", archived: false },
          { key: "glob-b", title: "全局未公开", summary: "global!=public", scopeId: "global", archived: false, indexVisibility: "all" },
          { key: "pub-c", title: "显式公开", summary: "公开摘要", scopeId: "amber", archived: false, visibility: "public" },
        ];
      },
    }),
  });
  assert.equal(subCtx.scope, null);
  assert.equal(subCtx.persona, null);
  assert.equal(subCtx.core, null);
  assert.deepEqual(subCtx.tools, { mode: "full", names: ["memory_read", "memory_search", "memory_list_topics"] });
  assert.equal(subCtx.directory.total, 1);
  assert.deepEqual(subCtx.directory.topics.map((t) => t.key), ["pub-c"]);
  assert.equal(subCtx.sparkPlan.skipped, "subagent");
  assert.equal(traceSubCtx.some((e) => Array.isArray(e) && (e[0] === "readPersona" || e[0] === "readCore" || e[0] === "listSparks")), false);
});

test("返工 R1/R2/R3 编排：未配置/非 active/降级不触业务 io；未就绪作用域返回 scope-not-ready", async () => {
  const trustedMain = { subject: MAIN, runtime: ACTIVE, settings: { toolMode: "full", budgets: { spark: { seedCount: 3, linkCount: 2, maxChars: 2400 } } } };
  for (const [label, runtime, expectedGate] of [
    ["inert", { started: true, configured: false, active: false }, "not-configured"],
    ["shadow", { started: true, configured: true, active: false }, "not-active"],
    ["degraded", { started: false, configured: true, active: true, degraded: true }, "degraded"],
    ["stopped", { started: false, configured: true, active: true }, "not-active"],
  ]) {
    const trace = [];
    const snap = await readOnlyContext({ trusted: { ...trustedMain, runtime }, request: { kind: "context", message: "出差票据" }, io: stubIo(trace) });
    assert.deepEqual(trace, ["listToolNames"], label + " 只允许纯工具目录枚举，不得解析 scope/读业务");
    assert.equal(snap.gates.read.decision, "deny", label);
    assert.equal(snap.gates.read.gate, expectedGate, label);
    assert.equal(snap.scope, null, label);
    assert.equal(snap.unavailable, null, label);
    for (const key of ["persona", "core", "directory", "sparkPlan"]) assert.equal(snap[key], null, label + "/" + key);
    assert.deepEqual(snap.tools, { mode: "full", names: CATALOG }, label + " 工具目录仍如实枚举");
  }

  // 作用域资源未预热：scope 已纯投影解析，但不读卡/不读账本/不返回任何业务字段。
  const traceUnready = [];
  const unready = await readOnlyContext({
    trusted: trustedMain,
    request: { kind: "context", message: "出差票据" },
    io: stubIo(traceUnready, { isScopeReady: async (scopeId) => { traceUnready.push(["isScopeReady", scopeId]); return false; } }),
  });
  assert.deepEqual(traceUnready.filter(Array.isArray).map((entry) => entry[0]), ["resolveScope", "isScopeReady"]);
  assert.equal(unready.gates.read.decision, "allow");
  assert.equal(unready.scope.scopeId, "amber");
  assert.equal(unready.unavailable, "scope-not-ready");
  for (const key of ["persona", "core", "directory", "sparkPlan"]) assert.equal(unready[key], null, key);
  assert.deepEqual(unready.tools, { mode: "full", names: CATALOG });
  // 就绪后同一入口正常读取，unavailable 回到 null。
  const traceReady = [];
  const ready = await readOnlyContext({
    trusted: trustedMain,
    request: { kind: "context", message: "出差票据" },
    io: stubIo(traceReady, { isScopeReady: async (scopeId) => { traceReady.push(["isScopeReady", scopeId]); return true; } }),
  });
  assert.equal(ready.unavailable, null);
  assert.equal(ready.persona.name, "amber");
  assert.equal(ready.core.body, "CORE");
  assert.equal(ready.directory.topics.length, 1);
  assert.equal(ready.sparkPlan.delivered.length, 1);
  assert.deepEqual(traceReady.filter(Array.isArray).map((entry) => entry[0]), ["resolveScope", "isScopeReady", "readPersona", "readCore", "listTopics", "listSparks", "readSparkLedger"]);
});

test("DSH 适配层：可信身份只取宿主 agent；坏输入按缺证据降级；readDshContext 只转发受控字段", async () => {
  const main = dshReadSubject(AGENT_MAIN);
  assert.equal(Object.isFrozen(main), true);
  assert.deepEqual({ ...main, agent: undefined }, { sessionId: "s-main", subagent: false, agent: undefined });
  assert.equal(main.agent, AGENT_MAIN);
  const sub = dshReadSubject(AGENT_SUB);
  assert.equal(sub.sessionId, "s-sub");
  assert.equal(sub.subagent, true);
  assert.equal(dshReadSubject({ session: { id: "s-depth", header: { delegationDepth: 2 } } }).subagent, true);
  assert.equal(dshReadSubject({ session: { id: "s-fork", header: { parentSession: { id: "s-main" } } } }).subagent, false);
  for (const bad of [undefined, null, {}, { session: {} }, { session: { id: "" } }, { session: { id: 7 } }]) {
    const mapped = dshReadSubject(bad);
    assert.equal(mapped.sessionId, null);
    assert.equal(mapped.agent, null);
    assert.equal(mapped.subagent, false);
  }
  // 非对象 header 不崩溃，按非子代理（fail-open）处理。
  const arrayHeader = dshReadSubject({ session: { id: "s-x", header: [] } });
  assert.equal(arrayHeader.sessionId, "s-x");
  assert.equal(arrayHeader.subagent, false);

  const caps = { runtime: ACTIVE };
  assert.equal(dshReadGate(READ_SITES.ASSEMBLE, AGENT_SUB, caps).gate, "subagent");
  assert.equal(dshReadGate(READ_SITES.ASSEMBLE, AGENT_SUB, caps).counter, "subagentGateSkips");
  assert.equal(dshReadGate(READ_SITES.TOOL_EXEC, AGENT_MAIN, { runtime: ACTIVE, tool: { mode: "lite", name: "soul_update" } }).gate, "mode-hidden");
  assert.equal(dshReadGate(READ_SITES.TOOL_EXEC, AGENT_MAIN, { runtime: ACTIVE, tool: { mode: "full", name: "memory_read" } }).decision, "allow");
  assert.equal(dshReadGate(READ_SITES.READ, undefined, caps).gate, "missing-evidence");

  const calls = [];
  const controller = { async readContext(payload) { calls.push(payload); return { ok: true }; } };
  await readDshContext(controller, { agent: AGENT_MAIN, kind: "persona" });
  await readDshContext(controller, { agent: AGENT_SUB, kind: "spark-plan", message: "出差", sessionId: "s-evil", scopeId: "cobalt", persona: "cobalt", subagent: false, runtime: { started: true } });
  assert.equal(calls.length, 2);
  assert.deepEqual({ ...calls[0].subject, agent: undefined }, { sessionId: "s-main", subagent: false, agent: undefined });
  assert.equal(calls[0].subject.agent, AGENT_MAIN);
  assert.deepEqual(calls[0].request, { kind: "persona" });
  assert.deepEqual({ ...calls[1].subject, agent: undefined }, { sessionId: "s-sub", subagent: true, agent: undefined });
  assert.deepEqual(calls[1].request, { kind: "spark-plan", message: "出差" });

  await assert.rejects(
    () => readDshContext({ management: {} }, { agent: AGENT_MAIN }),
    (error) => error.code === "INVALID_INPUT" && /readContext/.test(error.message),
  );
  await assert.rejects(() => readDshContext(null, { agent: AGENT_MAIN }), (error) => error.code === "INVALID_INPUT");
});

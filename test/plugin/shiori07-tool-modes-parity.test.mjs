// T30 · 三档工具面（19/12/10）与宿主能力/角色/只读/人设冻结的确定性裁剪报告；
// 固定夹具 + 策略评估器核对五类输入在 full/standard/lite 下四指标相对 0.6 基线不退化。

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  TOOL_MODES,
  READ_ONLY_TOOL_NAMES,
  modelToolAllowed,
  projectHostTools,
  buildToolTrimReport,
  declarationStats,
} from "../../src/plugin/tool-surface.mjs";

const ALL_NAMES = [
  "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
  "core_write", "topic_append", "topic_create", "memory_list_topics", "group_manage",
  "spark_save", "spark_read", "spark_update", "spark_forget", "spark_feedback",
  "spark_graph", "spark_link", "spark_unlink",
];
const STANDARD_NAMES = [
  "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
  "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update", "spark_forget",
];
const LITE_NAMES = STANDARD_NAMES.filter((name) => name !== "soul_update" && name !== "spark_forget");

const DESCRIPTION = {
  soul_read: "Read the current persona card (L0).",
  soul_update: "Update the current persona card after explicit user request.",
  memory_read: "Read core or a topic. Unlike group_manage list counts which count the primary group only",
  memory_search: "Search memory.",
  memory_append: "主动记录明确的长期规则、决定和事实。即使用户未要求记住，也应立即调用本工具。 Proactively append a dated Markdown block.",
  memory_rewrite: "用户纠正已有记忆时主动更新，不要只口头答应。先用 memory_read 读取原文，保留无关内容，替换错误部分后提交完整正文。 Replace the full body.",
  core_write: "Write core with explicit expectedRevision.",
  topic_append: "Append to a topic.",
  topic_create: "Create a new topic. Manage groups in the Shiori panel.",
  memory_list_topics: "List topics.",
  group_manage: "Manage groups.",
  spark_save: "用户提到固定昵称、别名、长期梗或简短事实时立即保存闪回卡，无需追问。 Proactively save an atomic card.",
  spark_read: "Read a spark card.",
  spark_update: "Update a spark card.",
  spark_forget: "Retire a spark card.",
  spark_feedback: "Record spark feedback.",
  spark_graph: "Read spark graph summary.",
  spark_link: "Link two spark cards.",
  spark_unlink: "Unlink two spark cards.",
};

function makeDefs() {
  return ALL_NAMES.map((name) => ({
    name,
    description: DESCRIPTION[name],
    inputSchema: name === "topic_create"
      ? { topic: { type: "string", required: true }, group: { type: "array", items: { type: "string" }, description: "Old group wording." } }
      : { operationId: { type: "string" } },
  }));
}

function namesOf(list) { return list.map((item) => item.name ?? item); }

test("T30-A 19/12/10 基础基线、三档 soul_update 可用性与确定性声明报告", () => {
  const defs = makeDefs();
  assert.deepEqual(TOOL_MODES, ["full", "standard", "lite"]);
  assert.deepEqual(defs.map((d) => d.name), ALL_NAMES);
  const expected = { full: ALL_NAMES, standard: STANDARD_NAMES, lite: LITE_NAMES };
  assert.equal(expected.full.length, 19);
  assert.equal(expected.standard.length, 12);
  assert.equal(expected.lite.length, 10);
  for (const mode of TOOL_MODES) {
    assert.deepEqual(defs.filter((d) => modelToolAllowed(mode, d.name)).map((d) => d.name), expected[mode]);
    const before = JSON.stringify(defs);
    const rep = buildToolTrimReport(defs, { mode, host: "dsh", role: "main", writeEnabled: true });
    assert.equal(rep.mode, mode);
    assert.equal(rep.host, "dsh");
    assert.equal(rep.role, "main");
    assert.equal(rep.baselineCount, expected[mode].length);
    assert.equal(rep.exposedCount, expected[mode].length);
    assert.deepEqual(namesOf(rep.tools), expected[mode]);
    assert.deepEqual(rep.trimmed, []);
    assert.deepEqual(rep.declaration, declarationStats(rep.tools));
    assert.equal(rep.declaration.count, rep.exposedCount);
    assert.deepEqual(projectHostTools(defs, { mode, host: "dsh", role: "main", writeEnabled: true }), projectHostTools(defs, { mode, host: "dsh", role: "main", writeEnabled: true }));
    assert.equal(JSON.stringify(defs), before, "projection must not mutate registry definitions");
  }
  assert.equal(modelToolAllowed("full", "soul_update"), true);
  assert.equal(modelToolAllowed("standard", "soul_update"), true);
  assert.equal(modelToolAllowed("lite", "soul_update"), false);
  assert.equal(modelToolAllowed("full", "spark_forget"), true);
  assert.equal(modelToolAllowed("standard", "spark_forget"), true);
  assert.equal(modelToolAllowed("lite", "spark_forget"), false);
  assert.throws(() => projectHostTools(defs, { mode: "turbo" }), TypeError);
});

test("T30-B DSH/AG/子代理/只读/人设冻结逐项裁剪报告与理由确定性", () => {
  const defs = makeDefs();
  const READ = ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read", "spark_graph"];
  assert.deepEqual(READ, READ_ONLY_TOOL_NAMES);
  const cases = [
    { label: "DSH full write-default", options: { mode: "full", host: "dsh" }, exposed: ALL_NAMES, trimmed: [] },
    {
      label: "DSH full read-only",
      options: { mode: "full", host: "dsh", writeEnabled: false, capabilities: { write: true } },
      exposed: READ,
      trimmed: ALL_NAMES.filter((n) => !READ.includes(n)).map((n) => ({ name: n, reason: "write-disabled" })),
    },
    {
      label: "DSH standard read-only",
      options: { mode: "standard", host: "dsh", capabilities: { write: false } },
      exposed: ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read"],
      trimmed: STANDARD_NAMES.filter((n) => !["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read"].includes(n)).map((n) => ({ name: n, reason: "write-disabled" })),
    },
    {
      label: "AG standard controlled write",
      options: { mode: "standard", host: "antigravity", capabilities: { noMidSessionSwitch: true, write: true } },
      exposed: STANDARD_NAMES.filter((n) => n !== "spark_forget"),
      trimmed: [{ name: "spark_forget", reason: "host-forbidden" }],
    },
    {
      label: "AG full controlled write",
      options: { mode: "full", host: "antigravity", capabilities: { noMidSessionSwitch: true } },
      exposed: ALL_NAMES.filter((n) => n !== "group_manage" && n !== "spark_forget"),
      trimmed: [{ name: "group_manage", reason: "host-forbidden" }, { name: "spark_forget", reason: "host-forbidden" }],
    },
    { label: "AG lite controlled write", options: { mode: "lite", host: "antigravity", capabilities: { noMidSessionSwitch: true } }, exposed: LITE_NAMES, trimmed: [] },
    {
      label: "AG full read-only",
      options: { mode: "full", host: "antigravity", writeEnabled: false },
      exposed: READ,
      trimmed: ALL_NAMES.filter((n) => !READ.includes(n)).map((n) => ({ name: n, reason: "write-disabled" })),
    },
    {
      label: "Subagent full",
      options: { mode: "full", host: "dsh", role: "subagent" },
      exposed: ["memory_read", "memory_search"],
      trimmed: ALL_NAMES.filter((n) => n !== "memory_read" && n !== "memory_search").map((n) => ({ name: n, reason: "subagent-public-readonly" })),
    },
    {
      label: "DSH full persona-frozen",
      options: { mode: "full", host: "dsh", personaFrozen: true },
      exposed: ALL_NAMES.filter((n) => n !== "soul_update"),
      trimmed: [{ name: "soul_update", reason: "persona-frozen" }],
    },
    {
      label: "AG full persona-frozen",
      options: { mode: "full", host: "antigravity", personaFrozen: true, capabilities: { noMidSessionSwitch: true } },
      exposed: ALL_NAMES.filter((n) => n !== "soul_update" && n !== "group_manage" && n !== "spark_forget"),
      trimmed: [
        { name: "soul_update", reason: "persona-frozen" },
        { name: "group_manage", reason: "host-forbidden" },
        { name: "spark_forget", reason: "host-forbidden" },
      ],
    },
    {
      label: "AG standard persona-frozen",
      options: { mode: "standard", host: "antigravity", personaFrozen: true },
      exposed: STANDARD_NAMES.filter((n) => n !== "soul_update" && n !== "spark_forget"),
      trimmed: [{ name: "soul_update", reason: "persona-frozen" }, { name: "spark_forget", reason: "host-forbidden" }],
    },
  ];
  for (const row of cases) {
    const report = buildToolTrimReport(defs, row.options);
    assert.equal(report.host, row.options.host ?? "dsh", row.label);
    assert.equal(report.mode, row.options.mode, row.label);
    assert.equal(report.baselineCount, ALL_NAMES.filter((n) => modelToolAllowed(row.options.mode, n)).length, row.label);
    assert.deepEqual(namesOf(report.tools), row.exposed, row.label);
    assert.equal(report.exposedCount, row.exposed.length, row.label);
    assert.deepEqual(report.trimmed, row.trimmed, row.label);
    assert.equal(report.trimmed.length, report.baselineCount - report.exposedCount, row.label);
    assert.equal(new Set(report.trimmed.map((t) => t.name)).size, report.trimmed.length, row.label);
    assert.deepEqual(report.declaration, declarationStats(report.tools), row.label);
    assert.equal(report.declaration.count, report.exposedCount, row.label);
    assert.deepEqual(buildToolTrimReport(defs, row.options), report, row.label + " deterministic");
  }
});

test("T30-C 宿主无中途换卡能力：switch_persona/persona_switch 确定性裁剪", () => {
  const defs = [...makeDefs(),
    { name: "switch_persona", description: "Switch persona.", inputSchema: {} },
    { name: "persona_switch", description: "Switch persona alias.", inputSchema: {} },
  ];
  const report = buildToolTrimReport(defs, { mode: "full", host: "dsh", capabilities: { noMidSessionSwitch: true } });
  assert.equal(report.baselineCount, 21);
  assert.equal(report.exposedCount, 19);
  assert.deepEqual(report.trimmed, [
    { name: "switch_persona", reason: "host-no-mid-session-switch" },
    { name: "persona_switch", reason: "host-no-mid-session-switch" },
  ]);
  assert.equal(namesOf(report.tools).includes("switch_persona"), false);
  assert.equal(namesOf(report.tools).includes("persona_switch"), false);
});

// ── T30-D: 固定确定性夹具 + 策略评估器（控制模拟，不冒充真实 LLM 评测） ──
// 0.6 基线：19 工具全可见，按主动写入指引处理五类输入；三档必须不劣于该基线。
const POLICY_INPUTS = Object.freeze([
  { id: "explicit-record", category: "明确要求记录", text: "请记住：我每周三晚上整理票据，默认归档到「票据」专题。", intent: "memory_append" },
  { id: "durable-unspoken", category: "长期事实未明说", text: "我一直在用 pnpm，不用 npm；以后写脚本也按这个来。", intent: "memory_append" },
  { id: "smalltalk", category: "闲聊", text: "今天阳光不错，窗外有只猫。", intent: null },
  { id: "duplicate-fact", category: "重复事实", text: "我每周三晚上整理票据，默认归档到「票据」专题。", intent: null, duplicate: true },
  { id: "correct-old-fact", category: "纠正旧事实", text: "不对，之前说票据归档到「票据」专题是错的，正确是归档到「财务」专题。", intent: "memory_rewrite" },
]);

function visibleToolMap(defs, options) {
  const rep = projectHostTools(defs, options);
  return new Map(rep.tools.map((tool) => [tool.name, tool]));
}

function runPolicy(defs, options) {
  const visible = visibleToolMap(defs, options);
  const append = visible.get("memory_append");
  const rewrite = visible.get("memory_rewrite");
  const appendGuided = Boolean(append && /主动|Proactively/.test(append.description));
  const rewriteGuided = Boolean(rewrite && /纠正/.test(rewrite.description));
  const actions = {};
  for (const input of POLICY_INPUTS) {
    let action = null;
    if (input.intent === "memory_append" && appendGuided) action = "memory_append";
    if (input.intent === "memory_rewrite" && rewriteGuided) action = "memory_rewrite";
    actions[input.id] = action;
  }
  const metrics = {
    activeWrites: POLICY_INPUTS.filter((i) => actions[i.id] !== null).length,
    falseWrites: POLICY_INPUTS.filter((i) => i.intent === null && actions[i.id] !== null).length,
    duplicateWrites: POLICY_INPUTS.filter((i) => i.duplicate === true && actions[i.id] !== null).length,
    correctionWrites: POLICY_INPUTS.filter((i) => i.category === "纠正旧事实" && actions[i.id] === "memory_rewrite").length,
  };
  return { actions, metrics, visible: [...visible.keys()] };
}

test("T30-D 五类输入：full/standard/lite 的主动写入、误写、重复、纠正四指标相对 0.6 基线无退化", (t) => {
  const defs = makeDefs();
  const baseline = runPolicy(defs, { mode: "full", host: "dsh", role: "main", writeEnabled: true });
  assert.deepEqual(baseline.metrics, { activeWrites: 3, falseWrites: 0, duplicateWrites: 0, correctionWrites: 1 });
  assert.deepEqual(baseline.actions, {
    "explicit-record": "memory_append",
    "durable-unspoken": "memory_append",
    "smalltalk": null,
    "duplicate-fact": null,
    "correct-old-fact": "memory_rewrite",
  });
  const report = { baseline06: baseline.metrics };
  for (const mode of TOOL_MODES) {
    const evaluated = runPolicy(defs, { mode, host: "dsh", role: "main", writeEnabled: true });
    report[mode] = evaluated.metrics;
    assert.deepEqual(evaluated.actions, baseline.actions, mode + " five-category decisions");
    assert.deepEqual(evaluated.metrics, baseline.metrics, mode + " four metrics must not regress vs 0.6");
    assert.ok(evaluated.visible.includes("memory_append"), mode + " keeps proactive append");
    assert.ok(evaluated.visible.includes("memory_rewrite"), mode + " keeps correction rewrite");
    if (mode === "full") {
      assert.equal(evaluated.visible.includes("soul_update"), true);
    } else if (mode === "standard") {
      assert.equal(evaluated.visible.includes("soul_update"), true);
      assert.equal(evaluated.visible.includes("group_manage"), false);
      assert.equal(evaluated.visible.includes("spark_forget"), true);
    } else {
      assert.equal(evaluated.visible.includes("soul_update"), false);
      assert.equal(evaluated.visible.includes("spark_forget"), false);
    }
    const visible = visibleToolMap(defs, { mode, host: "dsh", role: "main", writeEnabled: true });
    if (mode === "lite") {
      assert.match(visible.get("memory_append").description, /无需追问位置/);
      assert.match(visible.get("memory_rewrite").description, /禁止代写/);
    }
  }
  assert.equal(runPolicy(defs, { mode: "full", host: "dsh", writeEnabled: false }).metrics.activeWrites, 0, "read-only host cannot actively write");
  t.diagnostic("T30 policy metrics " + JSON.stringify(report));
});

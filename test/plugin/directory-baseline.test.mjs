// 0.6-08：完整名称已纳入默认断言。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { evaluateMutation } from "../../src/core/budget.mjs";
import { DEFAULT_CONFIG } from "../../src/core/config.mjs";
import { renderL1 } from "../../src/core/render.mjs";
import { proposeGroups } from "../../src/organize/onboarding.mjs";
import { setupController } from "./onboarding-fixture.mjs";

const titles = ["工作台协作", "工作台测试", "DSH 调用", "DSH 心跳", "网络"];
const five = titles.map((title, i) => ({
  key: "t" + i, title, summary: title, scopeId: "global", revision: "r1",
  updated: "2026-12-15T00:00:00Z",
}));
const wb = { key: "wb", title: "工作台", summary: "协作和测试", members: five.slice(0, 2) };

test("五篇命名样本：完整词组与输入顺序", (t) => {
  const names = [];
  for (const topics of [five, five.toReversed()]) {
    const groups = proposeGroups(topics);
    const pair = groups.find(g => g.members.includes("t0"));
    assert.deepEqual([...pair.members].sort(), ["t0", "t1"]);
    names.push(pair.title);
  }
  t.diagnostic("工作台协作 + 工作台测试 => " + names[0]);
  assert.equal(names[0], names[1]);
  assert.equal(names[0], "工作台");
});

test("五篇目录：区分挂组、追加组行和折叠，UTF-16 计数含标题及换行", () => {
  const mounted = five.map((row, i) => i < 2 ? { ...row, group: ["wb"] } : row);
  const chars = (topics, groups) => renderL1({ coreText: "", topics, groups }).indexText.length;
  assert.deepEqual([chars(five), chars(mounted), chars(mounted, [wb]), chars(five.slice(2), [wb])],
    [139, 139, 171, 127]);
});

test("真实目录预算：软水位、硬闸、硬顶前后一字符与超限修复", () => {
  const config = DEFAULT_CONFIG;
  const render = (coreText, summary) =>
    renderL1({ coreText, topics: five.slice(2), groups: [{ ...wb, summary }] }).text;
  const summary = wb.summary + "𠮷"; // 非 BMP，占两个 UTF-16 单元。
  function check(n, delta, allowed, level, promotable = allowed) {
    const core = "文".repeat(n - render("文", summary).length + 1);
    const currentText = render(core, summary);
    const candidateText = render(core, delta < 0 ? summary.slice(1) : summary + "字".repeat(delta));
    assert.equal(currentText.length, n);
    assert.equal(candidateText.length, n + delta);
    const r = evaluateMutation({ currentText, candidateText, config });
    assert.deepEqual([r.level, r.allowed, r.promotable], [level, allowed, promotable], String(n));
  }
  check(7499, 1, true, "normal");
  check(7500, 1, true, "soft");
  check(7501, 1, true, "soft");
  check(8999, 1, true, "soft");
  check(9000, 1, false, "gate");
  check(9001, 1, false, "gate");
  check(9999, 1, false, "gate");
  check(10000, 1, false, "gate");
  check(10001, 1, false, "over-cap");
  check(10001, -1, true, "over-cap");
  check(10002, -1, true, "over-cap", false);
});

// 合成正文。初始归属来自反馈截图，期望归属单独列出，不依赖聚类结果。
const seven = [
  ["role-worker-hb", "工作流执行者规则", "任务领取与交付", "dsh"],
  ["hb-test-playbook", "工作流测试手册", "回归与验收", "uncategorized"],
  ["role-reviewer-hb", "工作流审阅者规则", "审阅范围与退回条件", "uncategorized"],
  ["workbench-collab", "工作台协作规范", "角色交接与验收", "workbench"],
  ["workbench-tester-amber", "Amber 测试规范", "测试步骤与复现", "workbench"],
  ["dsh-ccg-subagent", "DSH 子代理协作", "任务委托与上下文隔离", "dsh"],
  ["dsh-heartbeat-v2", "DSH 心跳机制", "宿主在线状态与会话保活", "dsh"],
];
const keep = ["dsh-ccg-subagent", "dsh-heartbeat-v2"];
const move = ["role-worker-hb", "hb-test-playbook", "role-reviewer-hb"];
const workbench = [...move, "workbench-collab", "workbench-tester-amber"];
const hash = s => createHash("sha256").update(s).digest("hex");
const group = (key, title, members) => ({ key, title, members, defaultRetention: "standing" });

async function scenario(t, savedGroups = []) {
  const { controller, trusted, registered } = await setupController(t, { topics: 0 });
  const api = controller.management;
  const call = (name, args = {}) => api.executeTool(trusted, { name, args });
  const read = topic => call("memory_read", { topic });
  const view = async () => (await api.getMemoryView(trusted, {})).l1;
  const bodies = new Map();
  for (const [i, { key, title }] of savedGroups.entries()) {
    await call("group_manage", { action: "create", key, title, summary: "", order: (i + 1) * 10 });
  }
  for (const [topic, title, summary, original] of seven) {
    const initial = savedGroups.length ? { group: [original] } : {};
    await call("topic_create", { topic, title, summary, ...initial });
    const content = "规则正文 · " + topic + " · " + title;
    await call("memory_rewrite", { topic, content });
    const result = await read(topic);
    assert.ok(result.content.includes(content));
    bodies.set(topic, hash(result.content));
  }
  async function apply(groups) {
    const proposal = { groups, ungrouped: [] };
    const before = await view();
    const { preview } = await api.onboardingPreview(trusted, { proposal });
    // 每次读取签发新 revision，比较稳定的正文与派生投影。
    const after = await view();
    assert.equal(after.text, before.text);
    assert.equal(after.body, before.body);
    const result = await api.onboardingApply(trusted, {
      proposal, hash: preview.hash, operationId: "baseline-seven", confirmed: true,
    });
    assert.equal(result.mountedTopics, 7);
    return preview.l1Preview;
  }
  async function verify(key, expected) {
    const directory = await read(key);
    assert.equal(directory.kind, "group");
    assert.equal(directory.content, "");
    assert.deepEqual(directory.members.map(m => m.key).sort(), [...expected].sort());
    for (const member of directory.members) {
      assert.ok(!("body" in member || "content" in member));
      const actual = await read(member.key);
      assert.deepEqual(actual.group, [key]);
      assert.equal(hash(actual.content), bodies.get(member.key), member.key);
    }
  }
  async function inject() {
    const assembly = { sections: [{ name: "shiori:core", text: "stale" }], contexts: [], tools: [], variables: {} };
    const result = await registered.waterfall(assembly, { agent: { session: trusted.session } }, async () => assembly);
    const text = result.sections.find(s => s.name === "shiori:core").text;
    assert.notEqual(text, "stale");
    assert.equal(text, (await call("memory_read")).content);
    assert.equal(text, (await view()).text);
    return text;
  }
  return { api, trusted, call, apply, verify, inject };
}

test("七篇未保存：编辑草稿、预览、确认、组目录、按键读回、系统提示词装配", async t => {
  const s = await scenario(t);
  const before = await s.inject();
  const preview = await s.apply([
    { ...group("workbench", "工作台", workbench), summary: "工作流执行、审阅、测试与多角色协作规则" },
    group("dsh", "DSH", keep),
  ]);
  assert.match(preview, /group:workbench — 工作台（5 名成员）/);
  await s.verify("workbench", workbench);
  await s.verify("dsh", keep);
  const after = await s.inject();
  t.diagnostic("装配前 " + before.length + "，向导预览 " + preview.length + "，装配后 " + after.length);
  assert.match(after, /group:workbench — 工作台（5 名成员）/);
  for (const key of workbench) assert.ok(!after.includes("- " + key + " ["), key);
  for (const key of keep) assert.ok(after.includes("- " + key + " ["), key);
  assert.ok(after.length < before.length);
  assert.equal(after, preview);
  await s.call("group_manage", { action: "update", key: "workbench", summary: "更新后的工作流简介" });
  assert.match(await s.inject(), /更新后的工作流简介/);
  await s.verify("workbench", workbench);
});

test("七篇已保存：还原旧三组，识别跨组待移的三篇，检查再次整理入口", async t => {
  const groups = [["workbench", "作台"], ["uncategorized", "未归类"], ["dsh", "Dsh"]]
    .map(([key, title]) => group(key, title, seven.filter(r => r[3] === key).map(r => r[0])));
  const s = await scenario(t, groups);
  for (const g of groups) await s.verify(g.key, g.members);
  const existing = groups[0].members;
  assert.deepEqual(workbench.filter(key => !existing.includes(key)), move);
  const status = await s.api.onboardingPreview(s.trusted, {});
  t.diagnostic("已保存后向导状态 " + status.reason);
  assert.equal(status.reason, "grouped");
  assert.equal(status.needed, false);
  assert.equal(status.proposal, null);
  const before = await s.inject();
  const summary = "工作流执行、审阅、测试与多角色协作规则";
  await s.call("group_manage", { action: "update", key: "workbench", title: "工作台", summary });
  const directory = await s.call("memory_read", { topic: "workbench" });
  assert.equal(directory.groupTitle, "工作台");
  assert.equal(directory.groupSummary, summary);
  const after = await s.inject();
  assert.equal(after, before, "旧组没有明确选择折叠时维持展开");
  const preview = fields => s.api.previewPlan(s.trusted, { kind: "group-adjustment", ...fields });
  const commit = ({planId, planDigest}, operationId) =>
    s.api.executePlan(s.trusted, {planId, planDigest, operationId, confirmed: true});
  await commit(await preview({ action: "update-group", groupKey: "workbench", indexMode: "folded" }), "fold");
  const plan = await preview({ action: "move", topicKeys: move, groupKey: "workbench" });
  assert.equal(plan.changedItems, 3);
  assert.match(plan.l1Preview, /group:workbench — 工作台（5 名成员）/);
  await commit(plan, "move-three");
  assert.equal(await s.inject(), plan.l1Preview);
  await s.verify("workbench", workbench);
  await s.verify("dsh", keep);
  await s.verify("uncategorized", []);
  await commit(await preview({ action: "undo", sourcePlanId: plan.planId }), "undo-three");
  assert.equal(await s.inject(), plan.l1Before);
  for (const g of groups) await s.verify(g.key, g.members);
});

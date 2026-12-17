import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setupController } from "./onboarding-fixture.mjs";
import { readGroups, writeGroups } from "../../src/storage/groups.mjs";

async function start(t) {
  const { controller, registered, trusted, dataRoot } = await setupController(t, { topics: 6 });
  const api = controller.management;
  const view = async () => (await api.getMemoryView(trusted, {})).l1;
  const session = trusted.session;
  const rows = await api.executeTool(trusted, { name: "memory_list_topics", args: {} });
  const proposal = { groups: [{ key: "wb", title: "工作台", summary: "协作与验收", defaultRetention: "standing",
    members: rows.topics.map(t => t.key) }], ungrouped: [] };
  const preview = async () => (await api.onboardingPreview(trusted, { proposal })).preview;
  const apply = hash => api.onboardingApply(trusted, { proposal, hash, confirmed: true, operationId: "apply-index" });
  async function assemble({ complete = false, subagent = false } = {}) {
    const sections = [{ name: "shiori:core", text: "HOST" }];
    if (complete) sections.push({ name: "custom", complete: true, text: "override" });
    const assembly = { sections, contexts: [], tools: [], variables: {} };
    const agent = { session: subagent ? { ...session, header: { origin: "subagent" } } : session };
    const result = await registered.waterfall(assembly, { agent }, async () => assembly);
    return result.sections[0].text;
  }
  return { dataRoot, api, trusted, view, preview, apply, assemble };
}

test("A01/A08 保存与装配分开判定，覆盖不冒充刷新，超限回退保留折叠目录", async t => {
  const s = await start(t);
  const pv = await s.preview();
  assert.equal(pv.l1Before, (await s.view()).text);
  assert.equal(pv.budget.candidateChars, pv.l1Preview.length);
  await s.apply(pv.hash);
  assert.equal((await s.view()).lastAssembly, "unknown");
  assert.equal(await s.assemble({ subagent: true }), "HOST");
  assert.equal(await s.assemble(), pv.l1Preview);
  assert.equal((await s.view()).lastAssembly, "current");
  assert.equal(await s.assemble({ complete: true }), "HOST");
  assert.equal((await s.view()).lastAssembly, "overridden");
  const longBody = "文".repeat(10001);
  // 模拟外部编辑，只有临时夹具会被改动。
  await writeFile(join(s.dataRoot, "scopes", "amber", "core.md"), longBody);
  assert.equal(await s.assemble(), pv.l1Preview);
  const disk = await s.view();
  assert.equal(disk.body, longBody);
  assert.equal(disk.lastAssembly, "fallback");
  assert.equal(disk.text, longBody + "\n\n" + pv.l1Preview);
  const other = await s.api.getMemoryView({ ...s.trusted, session: { id: "another" } }, {});
  assert.equal(other.l1.lastAssembly, "unknown");
});

test("预览后即使只改了未显示的组，旧确认也不能落盘", async t => {
  const s = await start(t);
  const before = await s.preview();
  const options = { dataRoot: s.dataRoot, scopeId: "amber" };
  const { revision, data } = await readGroups(options);
  await writeGroups({ ...options, expectedRevision: revision,
    groups: data.groups.map(g => ({ ...g, title: "更改的旧组名" })) });
  await assert.rejects(s.apply(before.hash), { code: "REVISION_CONFLICT" });
  assert.equal((await s.view()).text, before.l1Before);
  const next = await s.preview();
  assert.notEqual(next.hash, before.hash);
  await s.apply(next.hash);
  assert.equal((await s.view()).text, next.l1Preview);
});

test("A03 最后一篇归档和恢复时，预算预览与重新装配一致，冷目录仍能找到成员", async t => {
  const s = await start(t);
  await s.apply((await s.preview()).hash);
  const readGroup = () => s.api.executeTool(s.trusted, { name: "memory_read", args: { topic: "wb" } });
  const { members } = await readGroup();
  for (const [i, row] of [...members, members[0]].entries()) {
    const preview = await s.api.previewPlan(s.trusted, {
      kind: "archive-topic", topicKey: row.key, archive: i < members.length,
    });
    await s.api.executePlan(s.trusted, {
      planId: preview.planId, planDigest: preview.planDigest, operationId: "archive-" + i, confirmed: true,
    });
    const actual = await s.assemble();
    assert.equal(actual.length, preview.indexBudget.candidateChars);
    if (i === members.length - 1) {
      assert.match(actual, /6 篇冷专题/);
      const cold = await readGroup();
      assert.equal(cold.members.length, 6);
      assert.ok(cold.members.every(m => m.archived));
    }
  }
  assert.match(await s.assemble(), /group:wb — 工作台（1 名成员）/);
  assert.equal((await readGroup()).members.filter(m => !m.archived).length, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShioriService } from "../../src/service/index.mjs";
import { createGroupManageTool } from "../../src/host/tools.mjs";
import { readGroups, writeGroups } from "../../src/storage/groups.mjs";
import { groupsFilePath } from "../../src/storage/paths.mjs";

const group = { key: "wb", title: "工作台", summary: "规则", order: 10, indexMode: "folded", retention: "historical" };
const scopeId = "amber";
async function fixture(t) {
  const dataRoot = await mkdtemp(join(tmpdir(), "shiori-projection-"));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const service = await createShioriService({ root: dataRoot, activeScopeId: scopeId });
  const tool = createGroupManageTool({ service, dataRoot, scopeId });
  const topic = key => ({ kind: "topic", key, expectedRevision: null, text: "原文",
    topic: { title: key, summary: "摘要", group: ["wb"], updated: "2026-10-01" } });
  await service.mutate({ operationId: "seed", changes: [topic("first"), topic("second")],
    groups: { expectedRevision: null, groups: [group] } });
  const list = () => readGroups({ dataRoot, scopeId });
  return { dataRoot, service, tool, topic, list };
}

test("A04 纯组事务：实际预算、重放、组策略继承、达到硬闸后拒绝增长", async t => {
  const { service, list, tool } = await fixture(t);
  const initial = await service.readCoreView();
  const request = { operationId: "rename", changes: [], groups: { expectedRevision: (await list()).revision,
    groups: [{ ...group, summary: "规则和验收" }] } };
  const receipt = await service.mutate(request);
  assert.equal(receipt.budget.currentChars, initial.text.length);
  assert.equal(receipt.budget.candidateChars, initial.text.length + 3);
  assert.deepEqual(await service.mutate(request), receipt);
  await assert.rejects(service.mutate({ operationId: "empty", changes: [] }), { code: "INVALID_INPUT" });
  const view = await service.readCoreView();
  await service.mutate({ operationId: "gate", changes: [{ kind: "core", expectedRevision: view.revision,
    text: "文".repeat(9000 - 2 - view.text.length) }] });
  assert.equal((await service.readCoreView()).text.length, 9000);
  const before = await list();
  const update = summary => tool.execute({ action: "update", key: "wb", summary });
  await assert.rejects(update("规则和验收！"), { code: "BUDGET_REJECTED" });
  assert.deepEqual(await list(), before);
  await update("验收");
  const [saved] = (await list()).data.groups;
  assert.equal(saved.retention, "historical");
  assert.equal(saved.indexMode, "folded");
  assert.equal((await service.readCoreView()).text.length, 8997);
});

test("A02 已折叠组：独立显示在改写后保留；不修改 pinned", async t => {
  const { service } = await fixture(t);
  async function change(operationId, fields) {
    const { revision } = await service.readTopic("first");
    await service.mutate({ operationId, changes: [{ kind: "topic", key: "first", expectedRevision: revision,
      text: "更新", topic: fields }] });
  }
  await change("show", { indexVisibility: "direct" });
  await change("edit", { title: "新标题" });
  const row = await service.readTopic("first");
  assert.equal(row.indexVisibility, "direct");
  assert.equal(row.pinned, false);
  assert.match((await service.readCoreView()).text, /first \[amber\]/);
  await change("follow", { indexVisibility: "follow" });
  assert.doesNotMatch((await service.readCoreView()).text, /first \[amber\]/);
});

test("A02 创建时双向阻止同名；同一代仅组文件改变也使核心视图过期，损坏不得静默展开", async t => {
  const { service, list, tool, dataRoot, topic } = await fixture(t);
  await assert.rejects(tool.execute({ action: "create", key: "first", title: "冲突", order: 20 }), { code: "INVALID_INPUT" });
  await assert.rejects(service.mutate({ operationId: "collision", changes: [topic("wb")] }), { code: "INVALID_INPUT" });
  const view = await service.readCoreView();
  await writeGroups({ dataRoot, scopeId, groups: [{ ...group, summary: "更改简介" }], expectedRevision: (await list()).revision });
  await assert.rejects(service.mutate({ operationId: "stale", changes: [
    { kind: "core", expectedRevision: view.revision, text: "不应写入" },
  ] }), { code: "REVISION_CONFLICT" });
  await writeFile(groupsFilePath(dataRoot, scopeId), "{");
  await assert.rejects(service.readCoreView(), { code: "INVALID_STATE" });
  assert.equal((await service.readTopic("first")).body, "原文");
});

test("旧专题只有部分创建来源时，读取和正文重写独立保留每项", async t => {
  const { dataRoot, service } = await fixture(t);
  const file = join(dataRoot, "scopes", scopeId, "topics", "first.md");
  const original = await readFile(file, "utf8");
  for (const [field, value] of Object.entries({ createdIn: "session-a", createdOn: "2025-01-10", createdByHost: "DSH" })) {
    await writeFile(file, original.replace("---\n", '---\n' + field + ': "' + value + '"\n'));
    const row = await service.readTopic("first");
    assert.equal(row[field], value);
    await service.mutate({ operationId: "rewrite-" + field, changes: [
      { kind: "topic", key: "first", text: "修改", topic: {}, expectedRevision: row.revision },
    ] });
    const after = (await service.listTopics()).find(r => r.key === "first");
    assert.equal(after[field], value);
    for (const k of ["createdIn", "createdOn", "createdByHost"]) assert.equal(k in after, k === field);
  }
});

for (const action of ["repair", "delete"]) {
  test("旧日期兼容分组操作 " + action, async t => {
    const { dataRoot, service, tool } = await fixture(t);
    const file = join(dataRoot, "scopes", scopeId, "topics", "first.md");
    let raw = (await readFile(file, "utf8")).replace("2026-10-01", "March 5, 2026");
    if (action === "repair") raw = raw.replace('["wb"]', '["lost"]');
    await writeFile(file, raw);
    assert.equal((await service.readTopic("first")).updated, "March 5, 2026");
    await tool.execute({ action: "create", key: "dest", title: "目标", summary: "新组", order: 20 });
    await tool.execute(action === "repair" ? { action } : { action, key: "wb", migrateTo: "dest" });
    assert.deepEqual((await service.readTopic("first")).group, action === "repair" ? [] : ["dest"]);
  });
}

test("组标题不允许写入纯空白或多行，旧清单仍可读取并直接显示专题", async t => {
  const { tool, dataRoot, service } = await fixture(t);
  for (const title of ["  ", "一\n二", "一\r二"]) {
    await assert.rejects(tool.execute({ action: "create", title, key: "bad", summary: "摘要", order: 20 }), { code: "INVALID_INPUT" });
    await assert.rejects(tool.execute({ action: "update", title, key: "wb" }), { code: "INVALID_INPUT" });
  }
  await writeFile(groupsFilePath(dataRoot, scopeId), JSON.stringify({ version: 1, groups: [{ ...group, title: "  " }] }));
  const { projection } = await service.readIndexSnapshot();
  assert.equal(projection.diagnostics[0].reason, "invalid-label");
  assert.ok(projection.direct.includes("first"));
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setupController } from "./onboarding-fixture.mjs";
import { createShioriService } from "../../src/service/index.mjs";
import { readTopicActivity } from "../../src/storage/topic-activity.mjs";
import { evaluateTopics } from "../../src/forgetting/topic-temperature.mjs";

const a = "shiori-t0", b = "shiori-t1", c = "shiori-t2";
const conflict = { code: "REVISION_CONFLICT" };
async function fixture(t) {
  const { controller, trusted, dataRoot, stateRoot } = await setupController(t, { topics: 3 });
  const api = controller.management;
  const service = await createShioriService({ root: dataRoot, activeScopeId: "amber" });
  const preview = (action, fields = {}, ctx = trusted) =>
    api.previewPlan(ctx, { kind: "group-adjustment", action, ...fields });
  const commit = ({ planId, planDigest }, operationId = randomUUID(), ctx = trusted) =>
    api.executePlan(ctx, { planId, planDigest, operationId, confirmed: true });
  const adjust = async (action, fields) => commit(await preview(action, fields));
  const undo = source => preview("undo", { sourcePlanId: source.planId });
  const call = (name, args) => api.executeTool(trusted, { name, args });
  const snapshot = () => service.readIndexSnapshot();
  const topic = async key => (await snapshot()).topics.find(t => t.key === key);
  const ledger = path.join(stateRoot, "plans", Buffer.from("amber").toString("hex") + ".json");
  const directory = async (ctx = trusted) => (await api.getMemoryView(ctx, { includeDirectory: true })).directory;
  return { preview, commit, adjust, undo, call, snapshot, topic, ledger, trusted, service, api, directory, dataRoot, stateRoot };
}
const create = { title: "工作台", summary: "协作规范与验收", topicKeys: [a, b] };

test("新建并移入只提交一次，目录预览一致，重复确认和逆向预览不重复写入", async t => {
  const f = await fixture(t);
  await f.call("memory_rewrite", { topic: a, content: "不能持久化进计划的长正文" });
  const before = await f.snapshot();
  const plan = await f.preview("create-and-move", create);
  assert.equal(plan.executable, true);
  assert.equal(plan.changedItems, 3);
  assert.equal((await f.snapshot()).signature, before.signature);
  assert.equal(plan.l1Before, before.projection.text);
  assert.match(plan.l1Preview, /工作台（2 名成员）/);
  const [first, again] = await Promise.all([f.commit(plan, "retry"), f.commit(plan, "retry")]);
  assert.equal(first.result.committed, true);
  assert.equal(first.result.generation, again.result.generation);
  const after = await f.snapshot();
  assert.equal(after.projection.text, plan.l1Preview);
  const { history, topics } = await f.directory();
  assert.equal(history.length, 1);
  assert.equal(history[0].operationId, "retry");
  assert.equal(history[0].canUndo, true);
  assert.ok(topics.every(t => !("body" in t) && !("revision" in t)));
  assert.deepEqual((await f.directory({ ...f.trusted, session: { id: "other" } })).history, []);
  assert.equal(before.topicRevisions[c], after.topicRevisions[c]);
  assert.doesNotMatch(await readFile(f.ledger, "utf8"), /不能持久化进计划的长正文/);
  assert.equal((await f.commit(plan, "retry")).result.generation, first.result.generation);
  await assert.rejects(f.commit(plan), conflict);
  const reverse = await f.undo(first);
  assert.equal(reverse.l1Preview, plan.l1Before);
  assert.equal((await f.commit(reverse)).result.undoPlanId, null);
  assert.deepEqual((await f.snapshot()).groups, before.groups);
  assert.equal((await f.directory()).history.find(x => x.planId === plan.planId).reason, "已撤销");
  assert.deepEqual((await f.topic(a)).group, []);
  await assert.rejects(f.undo(first), conflict);
});

test("主组提升、附加组顺序、移出全部、改名与迁移删除", async t => {
  const f = await fixture(t);
  const initial = await f.adjust("create-and-move", create);
  const [x] = (await f.topic(a)).group;
  for (const title of ["开发", "审阅"]) {
    await f.adjust("create-group", { title, summary: "测试组" });
    const g = (await f.snapshot()).groups.find(g => g.title === title);
    await f.adjust("attach", { topicKeys: [a], groupKey: g.key });
  }
  const [, y, z] = (await f.topic(a)).group;
  const move = await f.adjust("move", { topicKeys: [a], groupKey: z });
  assert.deepEqual((await f.topic(a)).group, [z, y]);
  await f.commit(await f.undo(move));
  assert.deepEqual((await f.topic(a)).group, [x, y, z]);
  const renamed = await f.adjust("update-group", { groupKey: x, title: "新工作台" });
  assert.equal(renamed.result.changes.length, 1);
  assert.equal(renamed.result.changes[0].kind, "groups");
  await assert.rejects(f.preview("delete-group", { groupKey: x }), { code: "INVALID_INPUT" });
  const deletion = await f.adjust("delete-group", { groupKey: x, migrateTo: z });
  assert.deepEqual((await f.topic(a)).group, [z, y]);
  assert.deepEqual((await f.topic(b)).group, [z]);
  await f.commit(await f.undo(deletion));
  assert.deepEqual((await f.topic(a)).group, [x, y, z]);
  const removed = await f.adjust("remove-all", { topicKeys: [a, c] });
  assert.deepEqual(removed.result.unchanged, [c]);
  assert.deepEqual((await f.topic(a)).group, []);
  await assert.rejects(f.undo(initial), conflict);
});

test("跨会话、子代理、伪造字段、空操作、过期版本均不能写入", async t => {
  const f = await fixture(t);
  const before = await f.snapshot();
  const plan = await f.preview("create-and-move", create);
  for (const fields of [{ scopeId: "global" }, { topicKeys: [] }, { topicKeys: [a,a] }, { ownerId: "x" }]) {
    await assert.rejects(f.preview("create-and-move", { ...create, ...fields }), { code: "INVALID_INPUT" });
  }
  await assert.rejects(f.preview("create-and-move", { ...create, topicKeys: [a,"gone"] }), { code: "NOT_FOUND" });
  await assert.rejects(f.commit(plan, "other", { ...f.trusted, session: { id: "other" } }), { code: "NOT_FOUND" });
  await assert.rejects(f.commit(plan, "child", { ...f.trusted, agent: { session: { header: { origin: "subagent" } } } }), { code: "AUTHORIZATION_REQUIRED" });
  assert.equal((await f.preview("remove-all", { topicKeys: [a] })).executable, false);
  assert.equal((await f.snapshot()).signature, before.signature);
  await f.call("memory_rewrite", { topic: b, content: "并发内容" });
  await assert.rejects(f.commit(plan), conflict);
  assert.deepEqual((await f.topic(a)).group, []);
  assert.deepEqual((await f.snapshot()).groups, before.groups);
  const again = await f.preview("create-and-move", create);
  await f.adjust("create-group", { title: "另一个组", summary: "并发分组" });
  await assert.rejects(f.commit(again), conflict);
});

test("撤销拒绝新成员和正文更新，丢失提交回执可从同一操作重放", async t => {
  const f = await fixture(t);
  const plan = await f.preview("create-and-move", create);
  const pending = await readFile(f.ledger);
  const done = await f.commit(plan, "resume");
  await writeFile(f.ledger, pending);
  const replay = await f.commit(plan, "resume");
  assert.equal(replay.result.generation, done.result.generation);
  const [groupKey] = (await f.topic(a)).group;
  const added = await f.adjust("move", { topicKeys: [c], groupKey });
  await assert.rejects(f.undo(done), conflict);
  await f.commit(await f.undo(added));
  const undo = await f.undo(done);
  await f.call("memory_rewrite", { topic: a, content: "新的正文" });
  await assert.rejects(f.commit(undo), conflict);
  await assert.rejects(f.undo(done), conflict);
  assert.match((await f.topic(a)).body, /新的正文/);
});

test("移动、锁定、单独显示、置顶和撤销保持原内容时间和同刻温度", async t => {
  const f = await fixture(t);
  const original = await f.topic(a);
  const evaluate = async () => {
    const { topics, groups } = await f.snapshot();
    const { events } = await readTopicActivity({ stateRoot: f.stateRoot });
    const result = evaluateTopics({ topics, groups, events, now: Date.parse(original.updated) + 86400000 });
    for (const g of result.groups.filter(g => g.activeMembers)) {
      const members = topics.filter(t => t.group.includes(g.key));
      assert.equal(g.T, Math.max(...result.topics.filter(t => members.some(m => m.key === t.key)).map(t => t.T)));
    }
    return result.topics.find(t => t.key === a);
  };
  const activity = () => readTopicActivity({ stateRoot: f.stateRoot, scopeId: "amber" });
  const temp = await evaluate();
  const beforeLog = await activity();
  const grouped = await f.adjust("create-and-move", create);
  assert.deepEqual((await f.topic(a)).updated, original.updated);
  const after = await evaluate();
  assert.ok(temp && after);
  for (const field of ["T","S","ageDays","lastHeatedAt"]) assert.equal(after[field], temp[field]);
  await f.commit(await f.undo(grouped));
  assert.deepEqual(await evaluate(), temp);
  assert.deepEqual(await activity(), beforeLog);
  await f.adjust("create-and-move", create);
  await f.adjust("visibility", { topicKeys: [a], indexVisibility: "direct" });
  await f.adjust("lock", { topicKeys: [a], groupLocked: true });
  await f.adjust("pin", { topicKeys: [a], pinned: true });
  await f.adjust("pin", { topicKeys: [a], pinned: false });
  const row = await f.topic(a);
  assert.equal(row.updated, original.updated);
  assert.equal(row.groupLocked, true);
  assert.equal(row.indexVisibility, "direct");
  assert.equal(row.pinned, false);
  assert.ok((await f.snapshot()).projection.direct.includes(a));
  await f.call("memory_rewrite", { topic: a, content: "保留锁定" });
  assert.equal((await f.topic(a)).groupLocked, true);
});

test("旧文件显式 standing、手写扩展和混合换行保持不变，采用目标组策略需明示", async t => {
  const f = await fixture(t);
  const file = path.join(f.dataRoot, "scopes", "amber", "topics", a + ".md");
  const raw = (await readFile(file, "utf8")).replace("---\n", '---\r\nretention: "standing"\r\next: "旧字段"\n') +
    "附加正文\r\ngroup: [\"保留\"]\n---\r\n";
  await writeFile(file, raw);
  const { groupsRevision, groups } = await f.snapshot();
  const target = { key: "old", title: "历史", summary: "历史归档", order: 1, retention: "historical" };
  await f.service.mutate({ operationId: "seed-old", changes: [], groups: {
    expectedRevision: groupsRevision, groups: [...groups, target],
  } });
  const fields = { topicKeys: [a, b], groupKey: "old" };
  const plan = await f.adjust("move", fields);
  for (const key of [a, b]) assert.equal((await f.topic(key)).retention, "standing");
  await f.commit(await f.undo(plan));
  assert.equal(await readFile(file, "utf8"), raw);
  const adopt = await f.preview("move", { ...fields, adoptRetention: true });
  assert.match(adopt.diff[0].newText, /historical/);
  await f.commit(adopt);
  for (const key of [a, b]) assert.equal((await f.topic(key)).retention, "historical");
});

test("预算拦截、授权取消和空组后来加入成员都不能绕过预览", async t => {
  const f = await fixture(t);
  const excessive = await f.preview("create-and-move", { ...create, summary: "长".repeat(20000) });
  assert.equal(excessive.executable, false);
  assert.equal(excessive.indexBudget.allowed, false);
  await assert.rejects(f.commit(excessive), { code: "NOT_FOUND" });
  const p = await f.preview("create-group", { title: "新组", summary: "组简介" });
  await assert.rejects(f.commit(p, "abort", { ...f.trusted, signal: AbortSignal.abort() }), { code: "AUTHORIZATION_REQUIRED" });
  const done = await f.commit(p);
  const key = (await f.snapshot()).groups.find(g => g.title === "新组").key;
  await f.adjust("move", { topicKeys: [a], groupKey: key });
  await assert.rejects(f.undo(done), conflict);
  assert.equal((await f.directory()).history.find(h => h.planId === p.planId).canUndo, false);
});

test("shadow 模式不允许预览或读取整理记录", async t => {
  const { controller, trusted } = await setupController(t, { mode: "shadow" });
  await assert.rejects(controller.management.previewPlan(trusted, {
    kind: "group-adjustment", action: "create-and-move", ...create,
  }), { code: "UNSUPPORTED" });
  await assert.rejects(controller.management.getMemoryView(trusted, { includeDirectory: true }));
});

test("回执写入失败不谎报事务失败，保留原计划后同标识可补记", async t => {
  const f = await fixture(t);
  const { executeAdjustment, previewAdjustment } = await import("../../src/plugin/group-adjustment.mjs");
  const { validateConfig } = await import("../../src/core/index.mjs");
  let entry;
  const plans = {
    async save(scopeId, planId, fields) { entry = { planId, ...fields }; },
    async markExecuted() { throw new Error("模拟状态盘故障"); },
  };
  const args = { service: f.service, plans, scope: { scopeId: "amber" }, binding: "local-test", budgets: validateConfig({}) };
  const plan = await previewAdjustment({ ...args, input: { action: "create-and-move", ...create } });
  const execute = () => executeAdjustment({ ...args, entry, payload: { ...plan, operationId: "recover-me" }, check() {} });
  const first = await execute();
  assert.equal(first.result.committed, true);
  assert.equal(first.result.undoPlanId, null);
  assert.match(first.result.warning, /已提交/);
  const signature = (await f.snapshot()).signature;
  plans.markExecuted = async () => {};
  const again = await execute();
  assert.equal(again.result.undoPlanId, plan.planId);
  assert.equal((await f.snapshot()).signature, signature);
});

test("目录版本拒绝未经过服务的手工改动，保留调用者未触及的文件", async t => {
  const f = await fixture(t);
  await f.adjust("create-and-move", create);
  const [groupKey] = (await f.topic(a)).group;
  const plan = await f.preview("move", { topicKeys: [c], groupKey });
  const file = path.join(f.dataRoot, "scopes", "amber", "groups.json");
  const changed = (await readFile(file, "utf8")).replace("工作台", "已改名");
  await writeFile(file, changed);
  await assert.rejects(f.commit(plan), conflict);
  assert.equal(await readFile(file, "utf8"), changed);
  assert.deepEqual((await f.topic(c)).group, []);
});

async function addGlobal(f, group) {
  const service = await createShioriService({ root: f.dataRoot, activeScopeId: "global" });
  await service.mutate({ operationId: "global-seed", changes: [
    { kind: "topic", key: "shared", expectedRevision: null, text: "共享正文",
      topic: { title: "共享", summary: "共享摘要", group: [group.key], updated: "2026-10-01" } },
  ], groups: { expectedRevision: null, groups: [group] } });
  assert.equal((await f.topic("shared")).scopeId, "global");
}

test("同名全局组不参与本卡删除迁移，显式移动全局专题仍拒绝", async t => {
  const f = await fixture(t);
  await f.adjust("create-and-move", create);
  const group = (await f.snapshot()).groups.find(g => g.title === create.title);
  await f.adjust("create-group", { title: "开发", summary: "开发规则" });
  const dest = (await f.snapshot()).groups.find(g => g.title === "开发");
  await addGlobal(f, group);
  assert.ok((await f.snapshot()).projection.direct.includes("shared"));
  await assert.rejects(f.preview("move", { groupKey: dest.key, topicKeys: ["shared"] }), { code: "INVALID_INPUT" });
  const result = await f.adjust("delete-group", { groupKey: group.key, migrateTo: dest.key });
  assert.deepEqual((await f.topic(a)).group, [dest.key]);
  assert.deepEqual((await f.topic("shared")).group, [group.key]);
  await f.commit(await f.undo(result));
  assert.deepEqual((await f.topic(a)).group, [group.key]);
});

test("事后新增的全局同名组成员不阻止撤销本卡空组", async t => {
  const f = await fixture(t);
  const before = (await f.snapshot()).groups;
  const created = await f.adjust("create-group", { title: "开发", summary: "开发规则" });
  const group = (await f.snapshot()).groups.find(g => g.title === "开发");
  await addGlobal(f, group);
  await f.commit(await f.undo(created));
  assert.deepEqual((await f.snapshot()).groups, before);
  assert.deepEqual((await f.topic("shared")).group, [group.key]);
});

test("改写已有 group 行保留该行的 CRLF，撤销还原原始字节", async t => {
  const f = await fixture(t);
  const file = path.join(f.dataRoot, "scopes", "amber", "topics", a + ".md");
  const raw = (await readFile(file, "utf8")).replace("---\n", '---\ngroup: ["general"]\r\n');
  await writeFile(file, raw);
  const result = await f.adjust("create-and-move", { ...create, adoptRetention: true });
  assert.match(await readFile(file, "utf8"), /group: \["g-[^"]+"\]\r\n/);
  await f.commit(await f.undo(result));
  assert.equal(await readFile(file, "utf8"), raw);
});

test("闪回关联查询和分簇查询互斥", async t => {
  const f = await fixture(t);
  await assert.rejects(f.api.getGraph(f.trusted, { level: 1, relationsFor: "sample" }), { code: "INVALID_INPUT" });
});

test("A12 全部展开先预览再确认，两组一次生效，撤销不改专题、组键或旧组", async t => {
  const f = await fixture(t);
  await f.adjust("create-and-move", create);
  await f.adjust("create-and-move", { title: "验收", summary: "测试规范", topicKeys: [c] });
  const before = await f.snapshot();
  const fields = { expectedSignature: before.signature };
  const preview = await f.preview("expand-all", fields);
  assert.equal(preview.executable, true);
  assert.equal(preview.diff.length, 2);
  assert.ok(preview.diff.every(d => d.path.startsWith("groups/")));
  assert.equal((await f.snapshot()).signature, before.signature);
  const receipt = await f.commit(preview);
  const after = await f.snapshot();
  assert.equal(receipt.result.changes.length, 1);
  assert.equal(after.projection.text, preview.l1Preview);
  assert.deepEqual(after.groups, before.groups.map(g => g.indexMode === "folded" ? { ...g, indexMode: "expanded" } : g));
  assert.deepEqual(after.topicRevisions, before.topicRevisions);
  assert.deepEqual(after.projection.folded, []);
  await assert.rejects(f.preview("expand-all", fields), conflict);
  assert.equal((await f.preview("expand-all")).executable, false);
  await assert.rejects(f.preview("expand-all", { topicKeys: [a] }), { code: "INVALID_INPUT" });
  const undo = await f.undo(receipt);
  assert.equal(undo.diff.length, 2);
  await f.commit(undo);
  assert.deepEqual((await f.snapshot()).groups, before.groups);
});

test("A12 全部展开超出容量时保留原分组，不生成可执行计划", async t => {
  const f = await fixture(t);
  await f.adjust("create-and-move", create);
  const initial = await f.preview("expand-all");
  assert.ok(initial.indexBudget.deltaChars > 2);
  const file = path.join(f.dataRoot, "scopes", "amber", "core.md");
  await writeFile(file, "大".repeat(initial.indexBudget.hardCap - initial.l1Preview.length - 1));
  const before = await f.snapshot();
  const p = await f.preview("expand-all");
  assert.equal(p.executable, false);
  assert.equal(p.indexBudget.allowed, false);
  assert.equal(p.indexBudget.reason, "over-hard-cap");
  await assert.rejects(f.commit(p), { code: "NOT_FOUND" });
  assert.equal((await f.snapshot()).signature, before.signature);
});

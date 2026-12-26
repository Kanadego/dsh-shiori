import test from "node:test";
import assert from "node:assert/strict";
import { setupController } from "./onboarding-fixture.mjs";

async function panel(t) {
  const { controller, trusted } = await setupController(t, { topics: 1 });
  const owner = { ...trusted, principal: { kind: "owner" } };
  const api = controller.management;
  const tool = (name, args, extra = {}) => api.executeTool(owner, { name, args, ...extra });
  const view = payload => api.getMemoryView(owner, payload);
  const status = () => api.getStatus(owner, {});
  return { owner, api, status, tool, view };
}

test("选卡只预览，创建和保存按面板版本校验，绑定及工具范围不变", async t => {
  const { owner, api, status, tool, view } = await panel(t);
  const create = name =>
    tool("soul_update", { content: "另一张卡", expectedRevision: null }, { createCard: name });
  await create("Nova");
  await assert.rejects(create("nova"), { code: "INVALID_INPUT" });
  await assert.rejects(create("../outside"), { code: "INVALID_INPUT" });
  const current = await status();
  assert.equal(current.scope, "amber");
  const cardRef = current.diagnostics.cards.find(c => c.name === "Nova").ref;
  const preview = await view({ cardRef });
  assert.equal(preview.scope, "Nova");
  assert.equal(preview.l0.text, "另一张卡");
  assert.equal((await api.getGraph(owner, { cardRef })).scope, "Nova");
  const args = { content: "改过", expectedRevision: preview.l0.revision };
  await tool("soul_update", args, { cardRef });
  await assert.rejects(tool("soul_update", args, { cardRef }), { code: "REVISION_CONFLICT" });
  await tool("core_write", { content: "另一个核心", expectedRevision: preview.l1.revision }, { cardRef });
  assert.equal((await view({ cardRef })).l1.body, "另一个核心");
  assert.equal((await view({})).l1.body, "");
  assert.equal((await tool("soul_read", {})).content, "");
  assert.equal((await status()).scope, "amber");
  await assert.rejects(tool("spark_save", {}, { cardRef }), { code: "INVALID_INPUT" });
  await assert.rejects(view({ cardRef, includeDirectory: true }), { code: "INVALID_INPUT" });
  await assert.rejects(view({ cardRef: "Nova" }), { code: "REVISION_CONFLICT" });
  await assert.rejects(api.getMemoryView({ ...owner, session: { id: "other" } }, { cardRef }), {
    code: "REVISION_CONFLICT",
  });
  await assert.rejects(api.getMemoryView({ ...owner, principal: null }, { cardRef }), {
    code: "UNAUTHORIZED",
  });
  await assert.rejects(
    api.getGraph({ ...owner, agent: { session: { header: { origin: "subagent" } } } }, { cardRef }),
    { code: "AUTHORIZATION_REQUIRED" },
  );
});

test("搜索包含正文与归档闪回，不跨卡，不把派生目录当成核心命中", async t => {
  const { tool, view } = await panel(t);
  await tool("soul_update", { content: "测试关键词", expectedRevision: null });
  await tool("core_write", { content: "测试关键词", expectedRevision: (await view({})).l1.revision });
  await tool("soul_update", { content: "不可见的关键词", expectedRevision: null }, { createCard: "mori" });
  const spark = await tool("spark_save", {
    title: "验收",
    content: "正文关键词",
    triggers: ["手册"],
    vitality: "evergreen",
  });
  assert.equal((await view({ lookup: "手册" })).results[0].id, spark.id);
  await tool("spark_forget", { id: spark.id, mode: "archive" });
  const hits = (await view({ lookup: "关键词" })).results;
  assert.deepEqual(
    hits.map(r => r.type),
    ["soul", "core", "spark"],
  );
  assert.equal(hits[2].archived, true);
  assert.equal((await view({ archivedSparks: true })).archivedSparks[0].id, spark.id);
  assert.deepEqual(
    (await view({ lookup: "shiori" })).results.map(r => r.type),
    ["topic"],
  );
  const topic = (await view({ topicKey: "shiori-t0" })).topic;
  assert.equal(topic.origin.session, "s-panel");
  assert.equal(topic.origin.harness, "DSH");
  assert.equal(topic.origin.created, topic.updated);
});

test("图谱使用原始方向，不推导邻居直连，单边新增和撤销保留另外两条边", async t => {
  const { owner, api, status, tool } = await panel(t);
  const cardRef = (await status()).diagnostics.cards.find(c => c.name === "amber").ref;
  const save = title => tool("spark_save", { title, content: title, triggers: [], vitality: "evergreen" });
  const a = await save("测试验收"),
    b = await save("任务领取"),
    c = await save("节点交接");
  const first = await tool(
    "spark_link",
    { id: c.id, target: a.id, expectedRevision: c.revision },
    { cardRef },
  );
  await tool("spark_link", { id: c.id, target: b.id, expectedRevision: first.revision }, { cardRef });
  const links = async node => (await api.getGraph(owner, { relationsFor: node.id, cardRef })).relations;
  const before = await links(c);
  assert.equal(before.length, 2);
  assert.deepEqual(await links(a), [{ source: c.id, target: a.id, rel: "related" }]);
  const change = await tool(
    "spark_link",
    { id: a.id, target: b.id, expectedRevision: a.revision },
    { cardRef },
  );
  assert.equal((await links(b)).filter(e => e.target === b.id).length, 2);
  await assert.rejects(
    tool("spark_unlink", { id: a.id, target: b.id, expectedRevision: a.revision }, { cardRef }),
    { code: "REVISION_CONFLICT" },
  );
  await tool("spark_unlink", { id: a.id, target: b.id, expectedRevision: change.revision }, { cardRef });
  assert.deepEqual(await links(c), before);
  assert.equal((await links(a)).length, 1);
});

test("group_manage 支持同卡 cardRef 绑定校验，拒绝非当前预览卡与失效 cardRef", async t => {
  const { owner, api, status, tool } = await panel(t);
  await tool("soul_update", { content: "Nova", expectedRevision: null }, { createCard: "Nova" });
  const cards = (await status()).diagnostics.cards;
  const liveRef = cards.find(c => c.name === "amber").ref;
  const previewRef = cards.find(c => c.name === "Nova").ref;
  const created = await tool(
    "group_manage",
    { action: "create", key: "grp-bound", title: "已绑定分组", summary: "同卡创建", order: 10 },
    { cardRef: liveRef },
  );
  assert.equal(created.group?.key ?? created.key, "grp-bound");
  await assert.rejects(
    tool(
      "group_manage",
      { action: "create", key: "grp-preview", title: "越卡分组", summary: "不应成功", order: 20 },
      { cardRef: previewRef },
    ),
    { code: "UNAUTHORIZED" },
  );
  await assert.rejects(
    api.executeTool(
      { ...owner, session: { id: "other" } },
      { name: "group_manage", cardRef: liveRef, args: { action: "create", key: "grp-stale", title: "陈旧会话", summary: "不应成功", order: 30 } },
    ),
    { code: "REVISION_CONFLICT" },
  );
});

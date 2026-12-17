import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setupController } from "./onboarding-fixture.mjs";
import { readTopicActivity } from "../../src/storage/topic-activity.mjs";

async function setup(t) {
  const { controller, trusted, stateRoot } = await setupController(t, { topics: 0 });
  const api = controller.management;
  const view = payload => api.getMemoryView(trusted, payload);
  const preview = fields => api.previewPlan(trusted, { kind: "group-adjustment", ...fields });
  const confirm = (p, content, operationId = randomUUID()) =>
    api.executePlan(trusted, {
      planId: p.planId,
      planDigest: p.planDigest,
      confirmed: true,
      operationId,
      ...(content !== undefined ? { content } : {}),
    });
  const draft = {
    action: "edit-topic",
    topicKey: "panel-note",
    title: "工作台规范",
    summary: "工作流与验收",
    expectedVersion: null,
    content: "仅限正文查找的片段\n".repeat(240),
  };
  const read = async () => (await view({ topicKey: draft.topicKey })).topic;
  const directory = async () => (await view({ includeDirectory: true })).directory;
  const events = async () => (await readTopicActivity({ stateRoot })).events;
  return {
    api,
    trusted,
    view,
    preview,
    confirm,
    draft,
    read,
    events,
    directory,
    ledger: path.join(stateRoot, "plans", Buffer.from("amber").toString("hex") + ".json"),
  };
}
const stale = { code: "REVISION_CONFLICT" };

test("归档和恢复保留真实创建来源，手动归档写入来源证据", async t => {
  const f = await setup(t);
  await f.confirm(await f.preview(f.draft), f.draft.content);
  const origin = (await f.read()).origin;
  for (const archive of [true,false]) {
    const plan = await f.api.previewPlan(f.trusted, {
      kind: "archive-topic", topicKey:f.draft.topicKey, archive, expectedVersion:(await f.read()).version,
    });
    await f.confirm(plan);
    const detail = await f.read();
    assert.equal(detail.archiveKnown,archive);
    assert.deepEqual(detail.origin,origin);
    assert.equal((await f.view({lookup:"正文查找"})).results[0].archived,archive);
  }
});

test("专题面板：新建和编辑绑定正文摘要，按需浏览和搜索不加热，重试不重复入账", async t => {
  const f = await setup(t);
  const before = await f.directory();
  const plan = await f.preview({ ...f.draft, expectedBinding: before.binding });
  assert.equal(plan.executable, true);
  assert.equal((await f.directory()).topics.length, 0);
  await assert.rejects(f.confirm(plan, "篡改正文"), stale);
  const result = await f.confirm(plan, f.draft.content, "create");
  assert.equal(result.result.undoPlanId, null);
  assert.equal((await f.confirm(plan, f.draft.content, "create")).result.generation, result.result.generation);
  const eventLog = await f.events();
  assert.equal(eventLog.length, 1);
  assert.equal(eventLog[0].kind, "updated");
  const row = await f.read();
  assert.equal(row.content, f.draft.content);
  const search = await f.view({ searchText: "正文查找" });
  assert.deepEqual(search.matches, [row.key]);
  assert.ok(!("topic" in search));
  assert.deepEqual(await f.events(), eventLog);
  const edited = {
    ...f.draft,
    title: "工作台协作",
    summary: "验收流程",
    expectedVersion: row.version,
    content: "更新正文",
  };
  const edit = await f.preview(edited);
  await f.confirm(edit, edited.content);
  assert.equal((await f.read()).title, edited.title);
  assert.equal((await f.read()).content, edited.content);
  assert.equal((await f.view({})).l1.text, edit.l1Preview);
  assert.equal((await f.events()).length, 2);
  assert.doesNotMatch(await readFile(f.ledger, "utf8"), /仅限正文查找的片段|更新正文/);
});

test("专题面板：跨会话、并发修改和旧表单不能覆盖新版本，保留已有分组和保护字段", async t => {
  const f = await setup(t);
  await f.confirm(await f.preview(f.draft), f.draft.content);
  const old = await f.read();
  const fields = {
    ...f.draft,
    expectedVersion: old.version,
    content: "冲突草稿",
    expectedBinding: old.binding,
  };
  await assert.rejects(
    f.api.previewPlan({ ...f.trusted, session: { id: "other" } }, { kind: "group-adjustment", ...fields }),
    stale,
  );
  const edit = await f.preview(fields);
  const topicKeys = [old.key];
  for (const args of [
    { action: "create-and-move", title: "工作台", summary: "测试规则" },
    { action: "pin", pinned: true },
    { action: "lock", groupLocked: true },
    { action: "retention", retention: "historical" },
  ]) {
    await f.confirm(await f.preview({ topicKeys, ...args }));
  }
  await assert.rejects(f.confirm(edit, fields.content), stale);
  await assert.rejects(f.preview(fields), stale);
  await assert.rejects(
    f.api.previewPlan(f.trusted, {
      kind: "archive-topic",
      topicKey: old.key,
      archive: true,
      expectedVersion: old.version,
    }),
    stale,
  );
  const fresh = await f.read();
  assert.equal(fresh.origin.session, "s-panel");
  assert.equal(fresh.content, f.draft.content);
  await f.confirm(await f.preview({ ...fields, expectedVersion: fresh.version }), fields.content);
  assert.deepEqual((await f.read()).origin, fresh.origin);
  assert.equal(fresh.origin.harness, "DSH");
  const topic = (await f.directory()).topics[0];
  assert.equal(topic.group.length, 1);
  assert.equal(topic.groupLocked, true);
  assert.equal(topic.pinned, true);
  assert.equal(topic.retention, "historical");
  await assert.rejects(f.preview({ ...fields, expectedVersion: (await f.read()).version, ownerId: "other" }), {
    code: "INVALID_INPUT",
  });
});

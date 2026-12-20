import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readTopicActivity } from "../../src/storage/topic-activity.mjs";
import { setupController } from "./onboarding-fixture.mjs";

test("小库、向导关闭后与已有分组可持续分析，忽略按来源失效，预览防过期，不写热度", async t => {
  const { controller, trusted, stateRoot } = await setupController(t, { topics: 0 });
  const api = controller.management;
  const add = (topic, title) => api.executeTool(trusted, { name: "topic_create", args: { topic, title, summary: "执行规范" } });
  await add("one", "工作台测试");
  await add("two", "工作台协作");
  await api.onboardingMark(trusted, { dismiss: true });
  const review = async () => (await api.getMemoryView(trusted, { review: "normal" })).directory;
  const first = await review();
  const item = first.review.items[0];
  assert.equal(item.title, "工作台");
  const data = { expectedBinding: first.binding, review: "normal", suggestionId: item.id, decision: "ignore" };
  await assert.rejects(api.onboardingMark({ ...trusted, session: { id: "different" } }, data), { code: "REVISION_CONFLICT" });
  await api.onboardingMark(trusted, data);
  assert.equal((await review()).review.items[0].ignored, true);
  await api.onboardingMark(trusted, { ...data, decision: "restore" });
  assert.equal((await review()).review.items[0].ignored, false);
  await api.onboardingMark(trusted, data);
  const preview = dir => api.previewPlan(trusted, {
    kind: "group-adjustment", action: "create-and-move", topicKeys: item.keys, title: item.title, summary: item.summary,
    expectedBinding: first.binding, expectedSignature: dir.review.signature,
  });
  await add("other", "琥珀");
  const current = await review();
  assert.equal(current.review.items[0].ignored, true);
  await assert.rejects(preview(first), { code: "REVISION_CONFLICT" });
  const plan = await preview(current);
  assert.equal(plan.l1Preview.length - plan.l1Before.length, item.stats.delta);
  await api.executePlan(trusted, { planId: plan.planId, planDigest: plan.planDigest, confirmed: true, operationId: randomUUID() });
  await assert.rejects(api.onboardingMark(trusted, data), { code: "REVISION_CONFLICT" });
  await add("new", "工作台审阅");
  const next = await review();
  const moved = next.review.items.find(i => i.kind === "move");
  assert.deepEqual(moved.keys, ["new"]);
  assert.equal(moved.ignored, false);
  await api.onboardingMark(trusted, { ...data, suggestionId: moved.id });
  const dir = join(stateRoot, "suggestions");
  const [file] = await readdir(dir);
  assert.deepEqual(JSON.parse(await readFile(join(dir, file), "utf8")).ignored, [moved.id]);
  assert.equal((await readTopicActivity({ stateRoot })).events.some(e => e.kind === "read"), false);
});

test("语义匹配未启用时保留文字结果，普通检查不请求模型",async t=>{
  const {controller,trusted}=await setupController(t);
  const read=async semanticGroups=>(await controller.management.getMemoryView(trusted,{review:"normal",semanticGroups})).directory.review;
  const before=await read(false), after=await read(true);
  assert.equal(before.semanticNotice,undefined);
  assert.match(after.semanticNotice,/向量召回/);
  assert.deepEqual(after.items,before.items);
});

test("已选本地模型但缺文件时不触发下载，允许继续文字整理", async t => {
  const { controller, trusted } = await setupController(t, { topics: 0, semantic: { provider: "local" } });
  const view = await controller.management.getMemoryView(trusted, { review: "normal", semanticGroups: true });
  assert.equal(view.directory.review.semanticGroups, false);
  assert.match(view.directory.review.semanticNotice, /下载/);
});

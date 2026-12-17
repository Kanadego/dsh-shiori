import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndexProjection } from "../../src/core/index-projection.mjs";
import { renderL1, archiveHookLine } from "../../src/core/render.mjs";

const group = { key: "wb", title: "工作台", summary: "协作与验收", order: 1, indexMode: "folded" };
const topics = ["a", "b", "c", "d"].map(key => ({
  key, title: key, summary: "摘要" + key, scopeId: "global", revision: "1",
  updated: "2026-10-01", group: ["wb"],
}));
const [a, b, c, d] = topics;
const project = (rows, groups = [group]) => buildIndexProjection({ topics: rows, groups, coreText: "规则" });
const cold = row => ({ ...row, archivedAt: "2026-12-16T00:00:00Z" });

test("A02 主组计数，附加组不重复，置顶与单独显示互不依赖", () => {
  const extra = { ...group, key: "other" };
  const rows = [a, { ...b, pinned: true }, { ...c, indexVisibility: "direct" }, { ...d, group: ["other", "wb"] }];
  const view = project(rows, [group, extra]);
  assert.deepEqual(view.direct, ["b", "c"]);
  assert.match(view.text, /group:wb — 工作台（3 名成员）/);
  assert.match(view.text, /group:other — 工作台（1 名成员）/);
  assert.equal(view.text.split("摘要b").length, 2);
  assert.equal(view.text.split("摘要c").length, 2);
  assert.equal(project(rows.toReversed(), [extra, group]).text, view.text);
  const expanded = renderL1({ coreText: "规则", topics }).text;
  assert.equal(project(topics, [{ ...group, indexMode: "expanded" }]).text, expanded);
  assert.equal(project(topics, [{ ...group, indexMode: undefined }]).text, expanded);
  assert.equal(project(topics.map(t => ({ ...t, indexVisibility: "direct" }))).text, expanded);
});

test("A02/A03 空组不显示，缺组、别名冲突、无简介保留直读并给出原因", () => {
  assert.equal(project([]).text, "规则");
  for (const [result, reason] of [
    [project([a], []), "missing-group"],
    [project([a], [{ ...group, title: "工作台\n规则" }]), "invalid-label"],
    [project([a, { ...d, key: "wb", group: [] }]), "key-conflict"],
    [project([a], [{ ...group, summary: " " }]), "missing-summary"],
  ]) {
    assert.equal(result.diagnostics[0].reason, reason);
    assert.match(result.text, /- a \[global\]/);
    assert.doesNotMatch(result.text, /group:/);
  }
  assert.throws(() => project([a, a]), { code: "INVALID_INPUT" });
  assert.throws(() => project([{ ...a, indexVisibility: "bad" }]), { code: "INVALID_INPUT" });
  assert.throws(() => project([a], [{ ...group, indexMode: "bad" }]), { code: "INVALID_INPUT" });
});

test("A03 整组冷藏与单篇恢复：成员计数和总归档提示分开", () => {
  const archived = project([cold(a), cold(b)]);
  assert.match(archived.text, /group:wb — 工作台（2 篇冷专题，memory_search 可查）/);
  assert.ok(archived.text.endsWith(archiveHookLine(2)));
  const restored = project([cold(a), b]);
  assert.match(restored.text, /group:wb — 工作台（1 名成员）/);
  assert.ok(restored.text.endsWith(archiveHookLine(1)));
  assert.deepEqual(restored.direct, []);
});

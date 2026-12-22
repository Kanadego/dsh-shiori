import test from "node:test";
import assert from "node:assert/strict";
import { mergeThreeWay, resolveConflict } from "../../src/core/conflict-merge.mjs";

const base = "天气晴\n\n去东站\n\n买票";
const current = "天气阴\n\n去西站\n\n买票";
const proposed = "天气晴\n\n去北站\n\n买票";
const dispute = { kind: "topic", base, current, proposed };
const merge = overrides => mergeThreeWay({ ...dispute, ...overrides });
const resolve = (resolution, overrides) => resolveConflict({ ...dispute, resolution, ...overrides });

for (const kind of ["topic", "core", "persona"]) {
  test(kind + "：快路径与缺基准保护", () => {
    for (const unchanged of [base, current]) {
      const result = merge({ kind, proposed: unchanged });
      assert.equal(result.status, "unchanged");
      assert.equal(result.merged, current);
    }
    assert.equal(merge({ kind, current: base }).status, "fast-forward");
    for (const absent of [null, undefined]) {
      const result = merge({ kind, base: absent });
      assert.equal(result.reason, "missing-base");
      assert.equal(result.status, "conflict");
      assert.equal(result.merged, null);
      assert.equal(result.freezeRecommended, kind === "persona");
      assert.equal(merge({ kind, base: absent, proposed: current }).status, "unchanged");
    }
  });
}

for (const kind of ["topic", "core"]) {
  test(kind + "：分段独立修改，精确保留分隔符，三版都能从差异块还原", () => {
    const input = Object.freeze({ kind, base: "甲\r\n\r\n乙\r\n\r\n丙\n", current: "一\r\n\r\n乙\r\n\r\n丙\n",
      proposed: "甲\r\n\r\n乙\r\n\r\n三\n" });
    const result = mergeThreeWay(input);
    assert.equal(result.status, "merged");
    assert.equal(result.merged, "一\r\n\r\n乙\r\n\r\n三\n");
    assert.deepEqual(result.hunks.map(h => h.type), ["current", "common", "proposed"]);
    for (const field of ["base", "current", "proposed"]) {
      assert.equal(result.hunks.map(h => h[field]).join(""), input[field]);
    }
    assert.deepEqual(mergeThreeWay(input), result);
  });

  test(kind + "：独立追加、空基准和重复追加", () => {
    const append = { kind, mode: "append", current: base + "\n\n甲", proposed: base + "\n\n乙" };
    assert.equal(merge(append).merged, base + "\n\n甲\n\n乙");
    assert.equal(merge({ ...append, current: base + "\n\n乙\n\n甲" }).merged, base + "\n\n乙\n\n甲");
    assert.equal(merge({ ...append, current: base + "\n\n乙方" }).merged, base + "\n\n乙方\n\n乙");
    assert.equal(merge({ ...append, base: "", current: "一", proposed: "二" }).merged, "一\n\n二");
    assert.equal(merge({ ...append, proposed: "重写" }).status, "conflict");
  });

  test(kind + "：重叠、同段不同句、删除、跨段重排和重复锚点拒绝自动合并", () => {
    for (const input of [
      {}, { base: "甲。\n乙。", current: "修改。\n乙。", proposed: "甲。\n修改。" },
      { current: "去东站\n\n买票" },
      { current: "去东站\n\n天气晴\n\n买票", proposed: "天气晴\n\n去东站\n\n退票" },
      { base: "甲\n\n甲\n\n乙", current: "修改\n\n甲\n\n乙", proposed: "甲\n\n甲\n\n编辑" },
    ]) {
      const result = merge({ kind, ...input });
      assert.equal(result.status, "conflict");
      assert.equal(result.merged, null);
      assert.ok(result.hunks.some(h => h.type === "conflict"));
    }
  });
}

test("Markdown 标题区块可独立修改，标题重排即使同时改正文也不自动合并", () => {
  const input = { base: "# 甲\n早\n## 乙\n晚", current: "# 甲\n晨\n## 乙\n晚", proposed: "# 甲\n早\n## 乙\n夜" };
  assert.equal(merge(input).merged, "# 甲\n晨\n## 乙\n夜");
  assert.equal(merge({ ...input, current: "## 乙\n晨\n# 甲\n早" }).status, "conflict");
});

test("人设并发改动即使不重叠也冻结；只有一方更改可以快进", () => {
  const input = { kind: "persona", current: "天气阴\n\n去东站\n\n买票" };
  assert.equal(merge(input).freezeRecommended, true);
  assert.equal(merge(input).status, "conflict");
  assert.equal(merge({ ...input, current: base }).freezeRecommended, false);
});

test("分组单边或双方一致时返回独立副本，正文相同也不掩盖分组冲突", () => {
  const group = Object.freeze({ base: Object.freeze(["出行"]), current: Object.freeze(["出行"]), proposed: Object.freeze(["休闲"]) });
  const input = { current: "天气阴\n\n去东站\n\n买票", group };
  const result = merge(input);
  assert.deepEqual(result.group, ["休闲"]);
  assert.notEqual(result.group, group.proposed);
  assert.equal(result.merged, "天气阴\n\n去北站\n\n买票");
  assert.deepEqual(merge({ ...input, group: { ...group, current: ["休闲"] } }).group, ["休闲"]);
  assert.deepEqual(merge({ ...input, group: { ...group, current: ["计划"], proposed: ["出行"] } }).group, ["计划"]);
  const conflict = merge({ group: { ...group, current: ["计划"] }, proposed: current });
  assert.equal(conflict.reason, "group-conflict");
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.group, null);
});

test("Core 快进、合并与裁决按 UTF-16 检查总容量，不截断、不解冻", () => {
  const fast = { kind: "core", base: "", current: "", proposed: "🎫", maxChars: 1 };
  const length = merge(fast);
  assert.equal(length.status, "budget-exceeded");
  assert.equal(length.actualChars, 2);
  assert.equal(length.maxChars, 1);
  assert.equal(length.merged, null);
  assert.equal(merge({ ...fast, maxChars: 2 }).merged, "🎫");
  assert.equal(merge({ kind: "core", current: "阴\n\n去东站\n\n买票", maxChars: 2 }).status, "budget-exceeded");
  for (const choice of ["accept-proposed", "manual", "reject-both"]) {
    const result = resolve(choice, { kind: "core", manualBody: "🎫", maxChars: 1 });
    assert.equal(result.status, "budget-exceeded");
    assert.equal(result.merged, null);
    assert.equal(result.unfreeze, false);
    assert.equal(result.resolved, false);
  }
});

test("五种裁决保留现行独立改动，只有明确完成裁决才解冻", () => {
  for (const [resolution, body] of [
    ["keep-current", current], ["accept-proposed", "天气阴\n\n去北站\n\n买票"],
    ["reject-both", "天气阴\n\n去东站\n\n买票"], ["manual", "另议"], ["defer", current],
  ]) {
    const result = resolve(resolution, { manualBody: "另议" });
    assert.equal(result.merged, body);
    assert.equal(result.resolved, resolution !== "defer");
    assert.equal(result.unfreeze, result.resolved);
  }
  assert.equal(resolve("defer", { kind: "persona" }).unfreeze, false);
  assert.equal(resolve("reject-both", { base: null }).resolved, false);
});

test("局部拒绝只恢复争议段，保留既有无关修改、后来改写和追加", () => {
  for (const latestCurrent of ["天气阴\n\n去西站\n\n退票", current + "\n\n带伞", "日程\n\n" + current]) {
    for (const [choice, station] of [["reject-both", "去东站"], ["accept-proposed", "去北站"]]) {
      const result = resolve(choice, { latestCurrent });
      assert.equal(result.merged, latestCurrent.replace("去西站", station));
      assert.equal(result.resolved, true);
    }
  }
});

test("争议位置再次修改、人设任何变动、手工稿覆盖后来编辑均提示重新裁决", () => {
  const latestCurrent = "天气阴\n\n去南站\n\n买票";
  for (const choice of ["accept-proposed", "reject-both", "manual", "keep-current", "defer"]) {
    const result = resolve(choice, { latestCurrent, manualBody: "改" });
    assert.equal(result.status, "stale");
    assert.equal(result.resolved, false);
    assert.equal(result.unfreeze, false);
    assert.equal(result.hunks.map(h => h.current).join(""), latestCurrent);
  }
  assert.equal(resolve("accept-proposed", { kind: "persona", latestCurrent: current + "\n\n带伞" }).status, "stale");
  assert.equal(resolve("manual", { manualBody: "改", latestCurrent: current + "\n\n带伞" }).status, "stale");
});

test("参数错误遵循 INVALID_INPUT", () => {
  const bad = { code: "INVALID_INPUT" };
  for (const patch of [{ kind: "other" }, { current: 0 }, { proposed: null }, { base: 2 }, { mode: "add" },
    { maxChars: 0 }, { maxChars: 1.5 }, { group: { base: [], current: [], proposed: [1] } }]) {
    assert.throws(() => merge(patch), bad);
  }
  assert.throws(() => resolve("manual"), bad);
  assert.throws(() => resolve("force"), bad);
  assert.throws(() => resolve("defer", { latestCurrent: null }), bad);
  assert.throws(() => mergeThreeWay(null), bad);
});

test("打开裁决页以前已追加的无关段也不能随争议被丢弃", () => {
  const input = { current: current + "\n\n带伞" };
  assert.equal(resolve("reject-both", input).merged, "天气阴\n\n去东站\n\n买票\n\n带伞");
  assert.equal(resolve("accept-proposed", input).merged, "天气阴\n\n去北站\n\n买票\n\n带伞");
});

test("删除与重写同一段需裁决，拒绝双方可以恢复被删除的段", () => {
  const input = { current: "天气晴\n\n买票" };
  assert.equal(merge(input).status, "conflict");
  assert.equal(resolve("reject-both", input).merged, base);
  assert.equal(resolve("accept-proposed", input).merged, proposed);
});

test("人设不同段的争议块标明冲突；独立追加的差异块不误标争议", () => {
  const result = merge({ kind: "persona", current: "天气阴\n\n去东站\n\n买票" });
  assert.deepEqual(result.hunks.map(h => h.type), ["conflict", "conflict", "common"]);
  const appended = merge({ mode: "append", current: base + "\n\n甲", proposed: base + "\n\n乙" });
  assert.equal(appended.status, "merged");
  assert.ok(!appended.hunks.some(h => h.type === "conflict"));
  for (const [field, value] of [["base", base], ["current", base + "\n\n甲"], ["proposed", base + "\n\n乙"]]) {
    assert.equal(appended.hunks.map(h => h[field]).join(""), value);
  }
});

test("追加模式只对新增部分去重，且对清空或重写基准保守报冲突", () => {
  const noteBase = "日程\n\n继续观察";
  const ff = merge({ mode: "append", base: noteBase, current: noteBase, proposed: noteBase + "\n\n继续观察" });
  assert.equal(ff.status, "fast-forward");
  assert.equal(ff.merged, noteBase + "\n\n继续观察");

  const repeatedFromBase = merge({
    mode: "append", base: noteBase,
    current: noteBase + "\n\n补充记录",
    proposed: noteBase + "\n\n继续观察",
  });
  assert.equal(repeatedFromBase.status, "merged");
  assert.equal(repeatedFromBase.merged, noteBase + "\n\n补充记录\n\n继续观察");

  const deduped = merge({
    mode: "append", base: noteBase,
    current: noteBase + "\n\n继续观察\n\n补充记录",
    proposed: noteBase + "\n\n继续观察",
  });
  assert.equal(deduped.status, "unchanged");
  assert.equal(deduped.merged, noteBase + "\n\n继续观察\n\n补充记录");

  for (const rewritten of ["", "全新重写"]) {
    const conflict = merge({ mode: "append", base, current: rewritten, proposed: base + "\n\n追加段" });
    assert.equal(conflict.status, "conflict");
    assert.equal(conflict.merged, null);
    assert.ok(conflict.hunks.some(h => h.type === "conflict"));
  }

  const editedEarlier = merge({
    mode: "append", base,
    current: "天气阴\n\n去东站\n\n买票",
    proposed: base + "\n\n带伞",
  });
  assert.equal(editedEarlier.status, "merged");
  assert.equal(editedEarlier.merged, "天气阴\n\n去东站\n\n买票\n\n带伞");
  assert.ok(!editedEarlier.hunks.some(h => h.type === "conflict"));
});

test("mergeThreeWay 对所有类型一致执行 maxChars 上限检查", () => {
  const result = mergeThreeWay({
    kind: "persona", base: "旧设", current: "旧设", proposed: "新版人设", maxChars: 3,
  });
  assert.equal(result.status, "budget-exceeded");
  assert.equal(result.merged, null);
  assert.equal(result.actualChars, 4);
  assert.equal(result.maxChars, 3);
});

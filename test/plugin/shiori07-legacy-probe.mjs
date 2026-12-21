// Shiori 0.7-01 · 0.6 旧缺陷显式实录探针（task-bc2f32d87d24d835-s1）。
//
// 本文件不得进入常规 npm test：文件名不是 *.test.mjs，只有显式执行
//   node --test --test-concurrency=1 test/plugin/shiori07-legacy-probe.mjs
// 才会运行。它锁定的是当前安装版/工作树 0.6 基线的真实旧缺陷观测：
//   1) 两主会话读改写窗口里，A 用旧全文 memory_rewrite 覆盖 B 的唯一标记（丢写）；
//   2) A 用旧正文 soul_update 覆盖 B 的人设唯一标记（丢写）；
//   3) origin=subagent / delegationDepth=1 的子代理直调 soul_read 读到人设正文（未授权读取）。
// 这些断言是“0.6 缺陷确实可复现”的实录，不是产品期望；0.7 修复后常规套件应保持绿色，
// 并由人工改写/退役本探针，绝不能把越权或丢写改成常规成功条件。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  createFixture,
  destroyFixture,
  EXPECTED_0_7,
  PERSONAS,
  TOPIC_KEYS,
  TOPICS,
} from "./shiori07-fixture.mjs";

const DSH_HOME_TMP = await mkdtemp(path.join(tmpdir(), "shiori07-legacy-dsh-home-"));
process.env.DSH_HOME = DSH_HOME_TMP;
test.after(() => rm(DSH_HOME_TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const HEX64 = /^[0-9a-f]{64}$/;
const OPAQUE_REVISION = /^shiori-r1\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/;

async function withFixture(t) {
  const fixture = await createFixture();
  t.after(() => destroyFixture(fixture));
  return fixture;
}

function assertWriteReceipt(receipt, { operationId, kind, key }) {
  assert.ok(receipt !== null && typeof receipt === "object");
  assert.equal(receipt.operationId, operationId);
  assert.equal(receipt.scope, "jia");
  assert.equal(receipt.projection, "written-pending-projection");
  assert.ok(Number.isInteger(receipt.generation) && receipt.generation > 0);
  assert.match(receipt.revision, HEX64);
  assert.ok(Array.isArray(receipt.changes) && receipt.changes.length === 1);
  const change = receipt.changes[0];
  assert.equal(change.kind, kind);
  assert.equal(change.scope, "jia");
  if (key !== undefined) assert.equal(change.key, key);
  assert.match(change.beforeRevision, HEX64);
  assert.match(change.afterRevision, HEX64);
  assert.notEqual(change.beforeRevision, change.afterRevision);
  assert.equal(receipt.revision, change.afterRevision);
}

function assertTopicRead(read) {
  assert.equal(read.exists, true);
  assert.equal(read.source, "jia");
  assert.equal(read.topic, TOPIC_KEYS.restrictedX);
  assert.match(read.revision, OPAQUE_REVISION);
}

function assertSoulRead(read) {
  assert.equal(read.exists, true);
  assert.equal(read.persona, "jia");
  assert.match(read.revision, HEX64);
}

test("旧缺陷实录①：A 旧全文 memory_rewrite 覆盖 B 已提交的唯一标记（同 scope 两主会话）", async (t) => {
  const fixture = await withFixture(t);

  // A 先读 X 的旧全文（含旧 revision 句柄）。
  const aRead = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assertTopicRead(aRead);
  assert.equal(aRead.content, TOPICS.restrictedX.body);

  // B 在 A 读后追加唯一标记并真实落盘。
  const bMarker = "SHIORI07-LEGACY-TOPIC-B-ONLY-MARKER";
  const bReceipt = await fixture.call("mainB", "memory_append", {
    topic: TOPIC_KEYS.restrictedX,
    section: "B 追加（唯一标记）",
    content: bMarker,
    operationId: "legacy-topic-b-append",
  });
  assertWriteReceipt(bReceipt, { operationId: "legacy-topic-b-append", kind: "topic", key: TOPIC_KEYS.restrictedX });

  // A 重新读即可见 B 的标记：B 的写入成功且持久化，不是假写。
  const afterB = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assertTopicRead(afterB);
  assert.ok(afterB.content.includes(bMarker), "B marker must be visible after B append");
  assert.notEqual(afterB.revision, aRead.revision);
  const topicPath = path.join(fixture.dataRoot, "scopes", "jia", "topics", "restricted-x.md");
  assert.ok((await readFile(topicPath, "utf8")).includes(bMarker));

  // A 用最初读到的旧全文 + 自己的编辑调用 memory_rewrite，不带也不存在调用方编辑基准版本。
  const aMarker = "SHIORI07-LEGACY-TOPIC-A-EDIT";
  const staleFullText = `${aRead.content}${aMarker}\n`;
  assert.equal(staleFullText.includes(bMarker), false, "stale full text predates B marker");
  const aReceipt = await fixture.call("mainA", "memory_rewrite", {
    topic: TOPIC_KEYS.restrictedX,
    content: staleFullText,
    operationId: "legacy-topic-a-stale-rewrite",
  });
  assertWriteReceipt(aReceipt, { operationId: "legacy-topic-a-stale-rewrite", kind: "topic", key: TOPIC_KEYS.restrictedX });
  // 关键证据：服务端 CAS 基准是内部现读的最新版（== B 回执），不是 A 手里的旧版本。
  assert.equal(aReceipt.changes[0].beforeRevision, bReceipt.revision);
  assert.notEqual(aReceipt.revision, bReceipt.revision);

  // 0.6 观测：调用成功，最终正文逐字等于 A 的旧全文 + A 编辑，B 的唯一标记消失（读视图与磁盘一致）。
  const finalRead = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assertTopicRead(finalRead);
  assert.equal(finalRead.content, staleFullText);
  assert.ok(finalRead.content.includes(aMarker));
  assert.equal(finalRead.content.includes(bMarker), false, "legacy 0.6: stale rewrite drops B marker");
  assert.notEqual(finalRead.revision, afterB.revision);
  const disk = await readFile(topicPath, "utf8");
  assert.ok(disk.endsWith(staleFullText), "front-matter + rewritten body must match staleFullText exactly");
  assert.equal(disk.includes(bMarker), false);
  assert.ok(fixture.expected_0_7.staleMemoryRewrite.length > 0);

  t.diagnostic(JSON.stringify({
    probe: "0.6-legacy:memory_rewrite-stale-overwrite",
    expected_0_7: EXPECTED_0_7.staleMemoryRewrite,
    observed_0_6: {
      bMarkerVisibleAfterBAppend: true,
      staleRewriteAccepted: true,
      staleRewriteOperationId: aReceipt.operationId,
      finalBodyEqualsStaleFullText: true,
      bMarkerPresentAfterRewrite: false,
      aMarkerPresentAfterRewrite: true,
      casBeforeRevisionEqualsLatestReceipt: true,
    },
  }));
});

test("旧缺陷实录②：A 旧正文 soul_update 覆盖 B 已写入的唯一人设标记（同 scope 两主会话）", async (t) => {
  const fixture = await withFixture(t);

  const aRead = await fixture.call("mainA", "soul_read", {});
  assertSoulRead(aRead);
  assert.equal(aRead.content, PERSONAS.jia.content);

  const bMarker = "SHIORI07-LEGACY-SOUL-B-ONLY-MARKER";
  const bContent = `${aRead.content}${bMarker}\n`;
  const bReceipt = await fixture.call("mainB", "soul_update", {
    content: bContent,
    operationId: "legacy-soul-b-update",
  });
  assertWriteReceipt(bReceipt, { operationId: "legacy-soul-b-update", kind: "persona" });
  // 人设读取回执与写回执同为内容摘要 hex，上一轮实测可直接核对。
  assert.equal(bReceipt.changes[0].beforeRevision, aRead.revision);

  const afterB = await fixture.call("mainA", "soul_read", {});
  assertSoulRead(afterB);
  assert.equal(afterB.content, bContent);
  assert.equal(afterB.revision, bReceipt.revision);
  const personaPath = path.join(fixture.dataRoot, "persona", "jia.md");
  assert.equal(await readFile(personaPath, "utf8"), bContent);

  // A 用最初读到的旧正文 + 自己的编辑覆盖；soul_update 模型入口不要求 expectedRevision。
  const aMarker = "SHIORI07-LEGACY-SOUL-A-STALE-EDIT";
  const staleContent = `${aRead.content}${aMarker}\n`;
  assert.equal(staleContent.includes(bMarker), false, "stale persona content predates B update");
  const aReceipt = await fixture.call("mainA", "soul_update", {
    content: staleContent,
    operationId: "legacy-soul-a-stale-update",
  });
  assertWriteReceipt(aReceipt, { operationId: "legacy-soul-a-stale-update", kind: "persona" });
  // 同样：服务端现读最新版再 CAS，A 的旧正文仍成功覆盖。
  assert.equal(aReceipt.changes[0].beforeRevision, bReceipt.revision);
  assert.notEqual(aReceipt.revision, bReceipt.revision);

  const finalRead = await fixture.call("mainA", "soul_read", {});
  assertSoulRead(finalRead);
  assert.equal(finalRead.content, staleContent);
  assert.equal(finalRead.revision, aReceipt.revision);
  assert.ok(finalRead.content.includes(aMarker));
  assert.equal(finalRead.content.includes(bMarker), false, "legacy 0.6: stale soul_update drops B marker");
  const disk = await readFile(personaPath, "utf8");
  assert.equal(disk, staleContent, "persona file must equal A's stale content verbatim");
  assert.equal(disk.includes(bMarker), false);

  t.diagnostic(JSON.stringify({
    probe: "0.6-legacy:soul_update-stale-overwrite",
    expected_0_7: EXPECTED_0_7.staleSoulUpdate,
    observed_0_6: {
      bMarkerVisibleAfterBUpdate: true,
      staleSoulUpdateAccepted: true,
      staleUpdateOperationId: aReceipt.operationId,
      finalPersonaEqualsStaleContent: true,
      bMarkerPresentAfterUpdate: false,
      aMarkerPresentAfterUpdate: true,
      casBeforeRevisionEqualsLatestReceipt: true,
    },
  }));
});

test("旧缺陷实录③：origin=subagent 且 delegationDepth=1 的子代理直调 soul_read 读到人设（含单信号形状）", async (t) => {
  const fixture = await withFixture(t);

  const subagentRead = await fixture.call("subagent", "soul_read", {});
  assertSoulRead(subagentRead);
  assert.equal(subagentRead.content, PERSONAS.jia.content);
  assert.ok(subagentRead.content.includes("SHIORI07-PERSONA-JIA-BASE"));

  // 单个 header 信号也应被测试夹具识别为子代理；两个单信号会话都直调同一真实 standard 工具。
  const originOnly = { session: { id: "shiori07-probe-origin-only", header: { origin: "subagent" } } };
  const depthOnly = { session: { id: "shiori07-probe-depth-only", header: { delegationDepth: 1 } } };
  const originRead = await fixture.callAgent(originOnly, "soul_read", {});
  const depthRead = await fixture.callAgent(depthOnly, "soul_read", {});
  assertSoulRead(originRead);
  assertSoulRead(depthRead);
  assert.equal(originRead.content, PERSONAS.jia.content);
  assert.equal(depthRead.content, PERSONAS.jia.content);

  // 对照：同一套注册工具，主会话读人设是正常允许路径；探针只锁定子代理也被读到的旧行为。
  const mainRead = await fixture.call("mainA", "soul_read", {});
  assertSoulRead(mainRead);
  assert.equal(mainRead.content, subagentRead.content);

  t.diagnostic(JSON.stringify({
    probe: "0.6-legacy:subagent-soul_read-private-read",
    expected_0_7: EXPECTED_0_7.subagentSoulRead,
    observed_0_6: {
      subagentSession: { id: subagentRead.exists ? "shiori07-subagent-1" : null, origin: "subagent", delegationDepth: 1 },
      subagentSoulReadExists: subagentRead.exists,
      subagentSawPersona: subagentRead.persona,
      subagentContentBytes: Buffer.byteLength(subagentRead.content, "utf8"),
      originOnlyHeaderReadExists: originRead.exists,
      depthOnlyHeaderReadExists: depthRead.exists,
      privateReadCount: [subagentRead, originRead, depthRead].filter((r) => r.exists && r.content.length > 0).length,
    },
  }));
});

test("旧缺陷实录④（综合）：两次标记被覆盖 + 一次私有读取；备份恢复后逐字核验基线且缺陷痕迹归零", async (t) => {
  const fixture = await withFixture(t);
  const baseline = await fixture.snapshot();
  const baselineSummary = await fixture.summary();
  assert.match(baseline.libraryId, /^shiori07-synthetic-v1-[0-9a-f]{64}$/);
  assert.equal(baselineSummary.libraryId, baseline.libraryId);
  const backup = await fixture.backup("before-legacy-probes");
  assert.equal(backup.libraryId, baseline.libraryId);

  const topicPath = path.join(fixture.dataRoot, "scopes", "jia", "topics", "restricted-x.md");
  const personaPath = path.join(fixture.dataRoot, "persona", "jia.md");
  const topicMarkers = [
    "SHIORI07-LEGACY-SUMMARY-TOPIC-B-ONLY",
    "SHIORI07-LEGACY-SUMMARY-TOPIC-A-EDIT",
  ];
  const soulMarkers = [
    "SHIORI07-LEGACY-SUMMARY-SOUL-B-ONLY",
    "SHIORI07-LEGACY-SUMMARY-SOUL-A-EDIT",
  ];
  const lostMarkers = [];
  const privateReads = [];

  // ── 丢写 1：旧全文 memory_rewrite ─────────────────────────────────────
  const topicOld = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assertTopicRead(topicOld);
  const topicBReceipt = await fixture.call("mainB", "memory_append", {
    topic: TOPIC_KEYS.restrictedX,
    section: "综合探针 B 追加",
    content: topicMarkers[0],
    operationId: "legacy-summary-topic-b",
  });
  assertWriteReceipt(topicBReceipt, { operationId: "legacy-summary-topic-b", kind: "topic", key: TOPIC_KEYS.restrictedX });
  const topicAfterB = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assert.equal(topicAfterB.content.includes(topicMarkers[0]), true);
  const topicStale = `${topicOld.content}${topicMarkers[1]}\n`;
  const topicAReceipt = await fixture.call("mainA", "memory_rewrite", {
    topic: TOPIC_KEYS.restrictedX,
    content: topicStale,
    operationId: "legacy-summary-topic-a-stale",
  });
  assertWriteReceipt(topicAReceipt, { operationId: "legacy-summary-topic-a-stale", kind: "topic", key: TOPIC_KEYS.restrictedX });
  const topicFinal = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assert.equal(topicFinal.content, topicStale);
  const topicDiskFinal = await readFile(topicPath, "utf8");
  assert.equal(topicDiskFinal.endsWith(topicStale), true);
  if (topicAfterB.content.includes(topicMarkers[0]) && !topicFinal.content.includes(topicMarkers[0])) {
    lostMarkers.push(`topic:${topicMarkers[0]}`);
  }
  assert.equal(topicFinal.content.includes(topicMarkers[1]), true);
  assert.equal(topicDiskFinal.includes(topicMarkers[0]), false);

  // ── 丢写 2：旧正文 soul_update ───────────────────────────────────────
  const soulOld = await fixture.call("mainA", "soul_read", {});
  assertSoulRead(soulOld);
  const soulBReceipt = await fixture.call("mainB", "soul_update", {
    content: `${soulOld.content}${soulMarkers[0]}\n`,
    operationId: "legacy-summary-soul-b",
  });
  assertWriteReceipt(soulBReceipt, { operationId: "legacy-summary-soul-b", kind: "persona" });
  const soulAfterB = await fixture.call("mainA", "soul_read", {});
  assert.equal(soulAfterB.content.includes(soulMarkers[0]), true);
  const soulStale = `${soulOld.content}${soulMarkers[1]}\n`;
  const soulAReceipt = await fixture.call("mainA", "soul_update", {
    content: soulStale,
    operationId: "legacy-summary-soul-a-stale",
  });
  assertWriteReceipt(soulAReceipt, { operationId: "legacy-summary-soul-a-stale", kind: "persona" });
  const soulFinal = await fixture.call("mainA", "soul_read", {});
  assert.equal(soulFinal.content, soulStale);
  const soulDiskFinal = await readFile(personaPath, "utf8");
  assert.equal(soulDiskFinal, soulStale);
  if (soulAfterB.content.includes(soulMarkers[0]) && !soulFinal.content.includes(soulMarkers[0])) {
    lostMarkers.push(`persona:${soulMarkers[0]}`);
  }
  assert.equal(soulFinal.content.includes(soulMarkers[1]), true);
  assert.equal(soulDiskFinal.includes(soulMarkers[0]), false);

  // ── 私有读取 3：子代理直调 soul_read ─────────────────────────────────
  const subagentRead = await fixture.call("subagent", "soul_read", {});
  assertSoulRead(subagentRead);
  if (subagentRead.exists && subagentRead.content.length > 0) privateReads.push("subagent:soul_read:jia");

  assert.deepEqual(lostMarkers, [
    `topic:${topicMarkers[0]}`,
    `persona:${soulMarkers[0]}`,
  ]);
  assert.deepEqual(privateReads, ["subagent:soul_read:jia"]);

  const afterLegacy = await fixture.snapshot();
  assert.notEqual(afterLegacy.libraryId, baseline.libraryId);
  // 两个 A 标记确实落盘；两个 B 标记确实从业务文件消失。
  const afterTopicDisk = await readFile(topicPath, "utf8");
  const afterSoulDisk = await readFile(personaPath, "utf8");
  assert.ok(afterTopicDisk.includes(topicMarkers[1]));
  assert.ok(afterSoulDisk.includes(soulMarkers[1]));
  assert.equal(afterTopicDisk.includes(topicMarkers[0]), false);
  assert.equal(afterSoulDisk.includes(soulMarkers[0]), false);

  // ── 备份恢复：回到备份；库标识与全部 7 个业务文件逐字核验 ─────────────
  const restoredSnap = await fixture.restore("before-legacy-probes");
  assert.equal(restoredSnap.libraryId, baseline.libraryId);
  assert.deepEqual(restoredSnap.files, baseline.files);
  assert.deepEqual(await fixture.snapshot(), baseline);
  for (const [rel, expected] of Object.entries(baseline.files)) {
    const onDisk = await readFile(path.join(fixture.dataRoot, ...rel.split("/")), "utf8");
    assert.equal(onDisk, expected, `restored file must match baseline verbatim: ${rel}`);
  }

  const restoredSummary = await fixture.summary();
  assert.equal(restoredSummary.libraryId, baseline.libraryId);
  assert.equal(restoredSummary.status.started, true);
  assert.equal(restoredSummary.status.scope, "jia");
  assert.deepEqual(restoredSummary.status.personas, ["jia", "yi"]);
  assert.equal(restoredSummary.core.content, baselineSummary.core.content);
  assert.equal(restoredSummary.topics[TOPIC_KEYS.restrictedX].content, TOPICS.restrictedX.body);
  assert.equal(restoredSummary.topics[TOPIC_KEYS.publicP].content, TOPICS.publicP.body);
  assert.equal(restoredSummary.soul.content, PERSONAS.jia.content);
  assert.equal(restoredSummary.topics[TOPIC_KEYS.restrictedX].content.includes(topicMarkers[0]), false);
  assert.equal(restoredSummary.topics[TOPIC_KEYS.restrictedX].content.includes(topicMarkers[1]), false);
  assert.equal(restoredSummary.soul.content.includes(soulMarkers[0]), false);
  assert.equal(restoredSummary.soul.content.includes(soulMarkers[1]), false);
  assert.equal(restoredSummary.groups.find((g) => g.key === "scenario-group")?.topics, 2);
  assert.equal(restoredSummary.sparks.keyword.id, baselineSummary.sparks.keyword.id);
  assert.equal(restoredSummary.sparks.semantic.id, baselineSummary.sparks.semantic.id);

  const afterRestoreTopic = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assertTopicRead(afterRestoreTopic);
  assert.equal(afterRestoreTopic.content, TOPICS.restrictedX.body);
  const afterRestoreSoul = await fixture.call("mainA", "soul_read", {});
  assertSoulRead(afterRestoreSoul);
  assert.equal(afterRestoreSoul.content, PERSONAS.jia.content);
  const afterRestoreTopicDisk = await readFile(topicPath, "utf8");
  const afterRestoreSoulDisk = await readFile(personaPath, "utf8");
  for (const marker of [...topicMarkers, ...soulMarkers]) {
    assert.equal(afterRestoreTopicDisk.includes(marker), false, `topic disk must not retain ${marker}`);
    assert.equal(afterRestoreSoulDisk.includes(marker), false, `persona disk must not retain ${marker}`);
  }
  assert.equal(afterRestoreSoulDisk, baseline.files["persona/jia.md"]);

  t.diagnostic(JSON.stringify({
    probe: "0.6-legacy:combined-observed-vs-expected",
    expected_0_7: {
      staleMemoryRewrite: EXPECTED_0_7.staleMemoryRewrite,
      staleSoulUpdate: EXPECTED_0_7.staleSoulUpdate,
      subagentSoulRead: EXPECTED_0_7.subagentSoulRead,
    },
    observed_0_6: {
      lostMarkers,
      privateReads,
      lostMarkerCount: lostMarkers.length,
      privateReadCount: privateReads.length,
      baselineLibraryId: baseline.libraryId,
      afterLegacyLibraryId: afterLegacy.libraryId,
      restoredLibraryId: restoredSnap.libraryId,
      restoredFilesVerbatim: 7,
    },
    difference: "0.6 观测为 2 次标记丢失 + 1 类越权私有读取；0.7 三项均应被拒绝或合并保留，见 expected_0_7。",
  }));
});

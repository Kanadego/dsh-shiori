// Shiori 0.7-08 · T31/T32 升级与回退自动化演练回归测试。
// 所有场景只使用系统临时目录与合成数据；测试结束后自动清理，并校验崩溃子进程不残留。

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { EXPECTED_TOOLS, formatDrillReport, runUpgradeDrill } from "../../scripts/verify-upgrade-07.mjs";
import { inspectLibrary, upgradeLibraryCopy } from "../../src/storage/version-guard.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("../../scripts/verify-upgrade-07.mjs", import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const UPGRADE_NOW_MS = Date.parse("2026-12-25T08:00:00.000Z");

let testRoot;
let report;
let runRoot;

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

async function exists(target) {
  try { await fsp.access(target); return true; } catch { return false; }
}

async function hashTree(root) {
  const files = {};
  async function walk(dir, relBase) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relBase ? relBase + "/" + entry.name : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error("test hashTree refuses symlink: " + rel);
      if (entry.isDirectory()) { await walk(abs, rel); continue; }
      if (!entry.isFile()) throw new Error("test hashTree refuses special file: " + rel);
      const data = await fsp.readFile(abs);
      files[rel] = { bytes: data.length, sha256: sha256(data) };
    }
  }
  await walk(root, "");
  return files;
}

function digestMap(files) {
  const lines = Object.keys(files).sort().map((rel) => rel + "\0" + files[rel].sha256 + "\0" + files[rel].bytes);
  return sha256(lines.join("\n"));
}

function filterRuntime(files) {
  return Object.fromEntries(Object.entries(files).filter(([rel]) => {
    const top = rel.split("/")[0];
    return top !== ".shiori-seats" && top !== ".shiori-lock" && !top.startsWith(".shiori-lock.");
  }));
}

async function verifySnapshotOnDisk(snapshotDir) {
  const manifest = JSON.parse(await fsp.readFile(path.join(snapshotDir, "snapshot.json"), "utf8"));
  const dataFiles = await hashTree(path.join(snapshotDir, "data"));
  const stateFiles = await hashTree(path.join(snapshotDir, "state"));
  assert.deepEqual(dataFiles, manifest.files.data, "快照 data 必须与清单逐文件哈希一致");
  assert.deepEqual(stateFiles, manifest.files.state, "快照 state 必须与清单逐文件哈希一致");
  assert.equal(Object.keys(dataFiles).length, manifest.counts.data);
  assert.equal(Object.keys(stateFiles).length, manifest.counts.state);
  assert.equal(digestMap(filterRuntime(dataFiles)), manifest.sha256.data);
  assert.equal(digestMap(stateFiles), manifest.sha256.state);
  assert.equal(sha256(manifest.sha256.data + ":" + manifest.sha256.state), manifest.sha256.tree);
  return manifest;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

before(async () => {
  testRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shiori07-upgrade-rollback-test-"));
  report = await runUpgradeDrill({ workRoot: testRoot, keepArtifacts: true });
  runRoot = report.artifacts.runRoot;
  assert.ok(runRoot, "keepArtifacts=true 时 report.artifacts.runRoot 必须存在");
});

after(async () => {
  if (testRoot) await fsp.rm(testRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
});

test("T31 全新 0.7 库安装：未设阈值默认 0.60、三档模式与空白全局人设读写流程完整", async () => {
  assert.equal(report.ok, true);
  assert.equal(report.schema, "shiori-upgrade-drill");
  assert.equal(report.freshInstall.defaultMinSimilarity, 0.6);
  assert.equal(report.freshInstall.modes.length, 3);
  const expectedCounts = { full: 19, standard: 12, lite: 10 };
  assert.deepEqual(report.freshInstall.modes.map((mode) => mode.toolMode).sort(), ["full", "lite", "standard"]);
  for (const mode of report.freshInstall.modes) {
    assert.equal(mode.effectiveMinSimilarity, 0.6);
    assert.equal(mode.registeredToolCount, expectedCounts[mode.toolMode]);
    assert.deepEqual(mode.toolNames, [...EXPECTED_TOOLS[mode.toolMode]].sort());
    assert.equal(mode.statusToolSurfaceMode, mode.toolMode);
    assert.deepEqual(mode.blankGlobalPersona, { exists: false, persona: "global", content: "" });
    assert.equal(mode.flow.coreAppended, true);
    assert.equal(mode.flow.coreReadIncludesMarker, true);
    assert.equal(mode.flow.topicCreated, true);
    assert.equal(mode.flow.topicReadMatched, true);
    assert.equal(mode.flow.sparkSaved, true);
    assert.equal(mode.flow.sparkReadMatched, true);
    if (mode.toolMode === "lite") {
      assert.equal(mode.flow.personaUpdated, false);
      assert.equal(mode.flow.soulUpdateBlockedInLite, true);
    } else {
      assert.equal(mode.flow.personaUpdated, true);
      assert.equal(mode.flow.soulUpdateBlockedInLite, false);
    }
    assert.ok(mode.dataFileCount > 0, "全新库写入后应有落盘数据文件");
    assert.ok(await exists(path.join(runRoot, mode.dataDir, "scopes", "global", "topics", "first.md")));
    assert.ok(await exists(path.join(runRoot, mode.stateDir)));
  }
  const text = formatDrillReport(report);
  assert.match(text, /T31 全新 0\.7 库安装/);
  assert.match(text, /回迁能力报告/);
  assert.match(text, /未设置 minSimilarity 默认生效: 0\.6/);
});

test("T31 0.6 副本升级：分类数量/SHA-256 摘要、阈值保留、三档工具面可读与结构化映射差异", async () => {
  const source = report.upgrade.source;
  assert.equal(source.productVersion, "0.6.0");
  assert.equal(source.inspectKindBefore, "legacy-0.6");
  assert.equal(source.effectiveMinSimilarity, 0.55);
  assert.equal(source.diskCounts.personas, 2);
  assert.equal(source.diskCounts.cores, 1);
  assert.equal(source.diskCounts.topics, 2);
  assert.deepEqual(source.diskCounts.topicKeys, ["grouped", "solo"]);
  assert.equal(source.diskCounts.sparkCards, 2);
  assert.equal(source.diskCounts.journalFiles, 7);
  assert.ok(source.diskCounts.groupFiles >= 2);
  assert.equal(source.apiCounts.personas, 2);
  assert.equal(source.apiCounts.topics, 2);
  assert.equal(source.apiCounts.sparks, 2);
  assert.ok(source.fileCounts.data >= 20);
  assert.equal((await inspectLibrary(path.join(runRoot, source.dataDir))).kind, "legacy-0.6");

  const pre = report.upgrade.preUpgradeSnapshot;
  assert.deepEqual(pre.counts, {
    data: source.fileCounts.data,
    state: source.fileCounts.state,
    total: source.fileCounts.total,
  });
  assert.equal(pre.sha256.data, source.sha256.data);
  assert.equal(pre.sha256.state, source.sha256.state);
  assert.match(pre.sha256.tree, /^[0-9a-f]{64}$/);
  const preManifest = await verifySnapshotOnDisk(path.join(runRoot, pre.path));
  assert.deepEqual(preManifest, pre.manifest);
  // 真实 0.6 persona 目录必须被正确计入升级前快照摘要（回归 version-guard 的 persona 漏项）。
  assert.ok(Object.hasOwn(preManifest.files.data, "persona/jia.md"));
  assert.ok(Object.hasOwn(preManifest.files.data, "persona/yi.md"));
  assert.ok(Object.hasOwn(preManifest.files.data, "scopes/jia/core.md"));
  assert.ok(Object.hasOwn(preManifest.files.data, "scopes/jia/topics/grouped.md"));
  assert.ok(Object.hasOwn(preManifest.files.data, "scopes/jia/topics/solo.md"));
  assert.ok(Object.hasOwn(preManifest.files.data, "sparks/scopes/jia/sparks.json"));

  const thresholds = Object.fromEntries(report.upgrade.thresholdCases.map((item) => [item.scenario, item]));
  assert.equal(thresholds["full-unset"].rawMinSimilarity, null);
  assert.equal(thresholds["full-unset"].effectiveMinSimilarity, 0.6);
  assert.equal(thresholds["full-unset"].defaultApplied, true);
  assert.equal(thresholds["full-unset"].explicitPreserved, null);
  assert.equal(thresholds["full-unset"].toolCount, 19);
  assert.equal(thresholds["standard-explicit-055"].effectiveMinSimilarity, 0.55);
  assert.equal(thresholds["standard-explicit-055"].explicitPreserved, true);
  assert.equal(thresholds["standard-explicit-055"].toolMode, "standard");
  assert.equal(thresholds["standard-explicit-055"].toolCount, 12);
  assert.equal(thresholds["lite-explicit-064"].effectiveMinSimilarity, 0.64);
  assert.equal(thresholds["lite-explicit-064"].explicitPreserved, true);
  assert.equal(thresholds["lite-explicit-064"].toolMode, "lite");
  assert.equal(thresholds["lite-explicit-064"].toolCount, 10);
  assert.ok(report.upgrade.thresholdCases.every((item) => item.readbackMatched === true));

  const mapping = report.upgrade.mappingDiff;
  assert.equal(mapping.summary.sourceFiles, source.fileCounts.data);
  assert.equal(mapping.summary.identicalFiles, mapping.summary.sourceFiles);
  assert.equal(mapping.summary.missingFiles, 0);
  assert.equal(mapping.summary.changedFiles, 0);
  assert.equal(mapping.summary.unexpectedFiles, 0);
  assert.deepEqual(mapping.missing, []);
  assert.deepEqual(mapping.changed, []);
  assert.deepEqual(mapping.unexpected, []);
  assert.ok(mapping.entries.every((entry) => entry.status === "identical"));
  assert.deepEqual(mapping.added.map((entry) => entry.path), [".shiori-library.json"]);
  assert.equal(mapping.manifest.schema, "shiori-library");
  assert.equal(mapping.manifest.productVersion, "0.7");
  assert.equal(mapping.manifest.formatVersion, 2);
  assert.equal(mapping.manifest.state, "ready");
  assert.equal(mapping.manifest.origin, "copy-upgrade");
  assert.equal(mapping.manifest.sourceFormat, "0.6");
  for (const category of ["persona", "core", "topic", "group", "spark-store", "history-journal", "persona-history", "persona-state", "state"]) {
    assert.ok(mapping.summary.categories[category], "分类摘要缺少 " + category);
    assert.ok(mapping.summary.categories[category].files > 0, category + " 分类应至少有 1 个文件");
    assert.match(mapping.summary.categories[category].sha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(mapping.summary.categories.persona.files, 2);
  assert.equal(mapping.summary.categories.core.files, 1);
  assert.equal(mapping.summary.categories.topic.files, 2);
  assert.equal(mapping.summary.categories["spark-store"].files, 1);

  for (const scenario of report.upgrade.scenarios) {
    assert.equal(scenario.exposedTools, scenario.expectedTools);
    assert.equal(scenario.readback.allMatched, true);
    assert.equal(scenario.readback.toolCount, scenario.expectedTools);
    assert.deepEqual(scenario.readback.toolNames, [...EXPECTED_TOOLS[scenario.toolMode]].sort());
    assert.equal(scenario.mappingSummary.identicalFiles, scenario.mappingSummary.sourceFiles);
    assert.equal(scenario.mappingSummary.changedFiles, 0);
    assert.equal(scenario.mappingSummary.unexpectedFiles, 0);
    const targetDir = path.join(runRoot, scenario.upgradedDir);
    const inspect = await inspectLibrary(targetDir);
    assert.equal(inspect.kind, "v07");
    assert.equal(inspect.writable, true);
  }
  const standard = report.upgrade.scenarios.find((scenario) => scenario.key === "standard-explicit-055");
  assert.equal(standard.smoke.soulUpdateRegistered, true);
  assert.equal(standard.smoke.topicReadMatched, true);
  assert.equal(standard.smoke.sparkReadMatched, true);
  const lite = report.upgrade.scenarios.find((scenario) => scenario.key === "lite-explicit-064");
  assert.equal(lite.smoke.soulUpdateBlocked, true);
  assert.equal(lite.smoke.topicReadMatched, true);
  const liteTarget = path.join(runRoot, lite.upgradedDir);
  assert.equal(await exists(path.join(liteTarget, "scopes", "jia", "topics", "lite-smoke.md")), true);
});

test("T31 中断续跑：复制中途终止子进程后重跑与一次性升级逐字节一致，零孤儿进程", async () => {
  const ir = report.upgrade.interruptedResume;
  assert.ok(ir);
  assert.equal(ir.crash.readyObserved, true);
  assert.equal(ir.crash.exitObserved, true);
  assert.equal(ir.crash.targetPublished, false);
  assert.equal(ir.crash.stagedFilesAtInterrupt, ir.crash.stopAfterCopies);
  assert.ok(ir.crash.stopAfterCopies > 0 && ir.crash.stopAfterCopies < report.upgrade.mappingDiff.summary.sourceFiles);
  assert.ok(ir.crash.stagingDirsLeft.length >= 1);
  assert.deepEqual(ir.resume.staleStagingDirsRemoved, ir.crash.stagingDirsLeft);
  assert.equal(ir.resume.identicalToControl, true);
  assert.equal(ir.resume.secondCallRefusedNoOverwrite, true);
  assert.equal(ir.resume.fileCount, ir.resume.control.fileCount);
  assert.equal(ir.resume.filesDigest, ir.resume.control.filesDigest);
  assert.equal(ir.resume.copiedFiles, report.upgrade.source.fileCounts.data);
  assert.equal(ir.resume.control.copiedFiles, report.upgrade.source.fileCounts.data);

  const controlFiles = await hashTree(path.join(runRoot, ir.resume.control.target));
  assert.equal(Object.keys(controlFiles).length, ir.resume.control.fileCount);
  assert.equal(digestMap(controlFiles), ir.resume.control.filesDigest);
  assert.ok(Object.hasOwn(controlFiles, ".shiori-library.json"));
  assert.equal(Object.keys(controlFiles).length, report.upgrade.source.fileCounts.data + 1);

  const scenarioDir = path.join(runRoot, "scenarios", "full-unset");
  const leftover = (await fsp.readdir(scenarioDir)).filter((name) => name.startsWith(".upgraded07.upgrade-"));
  assert.deepEqual(leftover, [], "中断残留的 staging 目录必须被清理（不得重复/污染后续升级）");
  assert.equal(isPidAlive(ir.crash.pid), false, "crash worker 子进程不得残留成为孤儿进程");
});

test("T32 升级后新增/修改与 0.7 专有状态另存：回退旧端逐字节无损，0.7 数据留在独立副本", async () => {
  const p = report.postUpgrade07;
  assert.ok(p.contentChanges.newTopic.content.includes("0.7 新增专题正文"));
  assert.equal(p.contentChanges.core.marker, "0.7 新增核心约定：回退前另存副本。");
  assert.ok(p.contentChanges.core.content.includes("0.7 新增核心约定：回退前另存副本。"));
  assert.notEqual(p.contentChanges.core.newSha256, p.contentChanges.core.oldSha256);
  assert.ok(p.contentChanges.persona.jia.content.includes("0.7 增补：更主动地记录。"));
  assert.ok(p.contentChanges.persona.yi.content.includes("0.7 增补：复核后标注证据。"));
  assert.notEqual(p.contentChanges.persona.jia.newSha256, p.contentChanges.persona.jia.oldSha256);
  assert.equal(p.contentChanges.sparks.updatedNewContent, "周五下午四点半做周报。");
  assert.equal(p.contentChanges.sparks.addedContent, "0.7 新增闪回：回退前先另存。");
  assert.match(p.contentChanges.sparks.addedId, /^spk-/);
  assert.deepEqual(p.contentChanges.topicsAfterWrite.map((topic) => topic.key), ["added07", "grouped", "solo"]);

  const prop = p.proprietaryState;
  assert.ok(prop.tx.receiptCount >= 3);
  assert.equal(prop.tx.statePath, ".shiori-tx/state.json");
  assert.equal(prop.tx.fileCount, prop.tx.receiptCount + 1);
  assert.equal(prop.conflict.candidateCount, 1);
  assert.equal(prop.conflict.pendingCount, 1);
  assert.equal(prop.conflict.kind, "topic");
  assert.equal(prop.conflict.target, "solo");
  assert.equal(prop.conflict.statePath, ".shiori-conflicts/scopes/jia/state.json");
  assert.deepEqual(prop.binding.grantedPersonas, ["jia"]);
  assert.deepEqual(prop.binding.hosts, ["antigravity", "dsh"]);
  assert.match(prop.binding.grantsPath, /^\.shiori-binding\/[0-9a-f]+\/grants\.json$/);
  assert.equal(prop.manifest.path, ".shiori-library.json");

  const preManifest = await verifySnapshotOnDisk(path.join(runRoot, report.upgrade.preUpgradeSnapshot.path));
  const postDir = path.join(runRoot, p.snapshot.path);
  const postManifest = await verifySnapshotOnDisk(postDir);
  assert.deepEqual(preManifest, report.upgrade.preUpgradeSnapshot.manifest);
  assert.deepEqual(postManifest, p.snapshot.manifest);
  assert.notEqual(postManifest.sha256.tree, preManifest.sha256.tree);
  assert.notEqual(postDir, path.join(runRoot, report.upgrade.preUpgradeSnapshot.path));
  for (const rel of [
    ".shiori-library.json",
    ".shiori-tx/state.json",
    ".shiori-conflicts/scopes/jia/state.json",
    prop.binding.grantsPath,
    "scopes/jia/topics/added07.md",
    "persona/jia.md",
    "persona/yi.md",
    "scopes/jia/core.md",
    "sparks/scopes/jia/sparks.json",
  ]) {
    assert.ok(Object.hasOwn(postManifest.files.data, rel), "0.7 独立快照缺少 " + rel);
  }
  assert.ok(Object.keys(postManifest.files.data).filter((rel) => rel.startsWith(".shiori-tx/receipts/")).length >= 3);
  // 旧快照不得被 0.7 新写入覆盖，旧正文哈希保持旧值。
  assert.equal(Object.hasOwn(preManifest.files.data, "scopes/jia/topics/added07.md"), false);
  assert.equal(Object.hasOwn(preManifest.files.data, ".shiori-library.json"), false);
  assert.notEqual(preManifest.files.data["persona/jia.md"].sha256, postManifest.files.data["persona/jia.md"].sha256);
  assert.notEqual(preManifest.files.data["scopes/jia/core.md"].sha256, postManifest.files.data["scopes/jia/core.md"].sha256);

  const rb = report.rollback;
  assert.equal(rb.restoredFrom, "pre-upgrade-0.6");
  assert.equal(rb.oldEndpoint.productVersion, "0.6.0");
  assert.equal(rb.oldEndpoint.toolCount, 19);
  assert.equal(rb.oldEndpoint.effectiveMinSimilarity, 0.55);
  assert.equal(rb.readback.jiaMatched, true);
  assert.equal(rb.readback.yiMatched, true);
  assert.equal(rb.readback.coreMatched, true);
  assert.equal(rb.readback.topicsMatched, true);
  assert.equal(rb.readback.soloMatched, true);
  assert.equal(rb.readback.groupedMatched, true);
  assert.equal(rb.readback.sparksMatched, true);
  assert.deepEqual(rb.readback.restoredTopics.map((topic) => topic.key), ["grouped", "solo"]);
  assert.equal(rb.readback.absent07Topic.code, "NOT_FOUND");
  assert.equal(rb.readback.absent07Spark.code, "NOT_FOUND");
  assert.equal(rb.readback.differsFrom07.jia, true);
  assert.equal(rb.readback.differsFrom07.core, true);
  assert.equal(rb.readback.differsFrom07.sparkUpdated, true);
  assert.equal(rb.readback.restoredSha256.jia, p.contentChanges.persona.jia.oldSha256);
  assert.equal(rb.readback.restoredSha256.core, p.contentChanges.core.oldSha256);
  assert.notEqual(rb.readback.restoredSha256.jia, p.contentChanges.persona.jia.newSha256);
  assert.notEqual(rb.readback.restoredSha256.core, p.contentChanges.core.newSha256);

  assert.equal(rb.byteForByte.equal, true);
  assert.deepEqual(rb.byteForByte.differingBusinessFiles, []);
  assert.deepEqual(rb.byteForByte.missingBusinessFiles, []);
  assert.deepEqual(rb.byteForByte.extraBusinessFiles, []);
  assert.equal(rb.byteForByte.comparedBusinessFiles, report.upgrade.source.fileCounts.data);
  assert.equal(rb.byteForByte.restoredDataSha256, preManifest.sha256.data);
  assert.equal(rb.byteForByte.restoredDataSha256, report.upgrade.source.sha256.data);

  const restoredOnDisk = filterRuntime(await hashTree(path.join(runRoot, rb.restoredDataDir)));
  assert.deepEqual(restoredOnDisk, filterRuntime(preManifest.files.data));
  assert.deepEqual(rb.immutability, {
    preUpgradeSnapshotUntouched: true,
    postUpgradeSnapshotIntact: true,
    originalLegacySourceUntouched: true,
    upgraded07CopyUntouched: true,
  });
  // 回退后 0.7 升级副本与 0.7 独立快照仍原样保留新增内容；原 0.6 源库保持旧值。
  const upgradedTarget = path.join(runRoot, p.upgradedDir);
  assert.deepEqual(await hashTree(upgradedTarget), postManifest.files.data);
  assert.deepEqual(await verifySnapshotOnDisk(postDir), postManifest);
  const sourceOnDisk = filterRuntime(await hashTree(path.join(runRoot, report.upgrade.source.dataDir)));
  assert.deepEqual(sourceOnDisk, filterRuntime(preManifest.files.data));
});

test("T32 回迁能力报告：正文覆盖实验旧端可读，专有状态仅留 0.7 独立副本且不承诺无损回迁", async () => {
  const back = report.backMigrationReport;
  assert.match(back.summaryText, /可直接回迁的正文类内容/);
  assert.match(back.summaryText, /仅保留在 0\.7 独立副本/);
  assert.match(back.summaryText, /不承诺/);

  const direct = back.directBodyMigration;
  assert.equal(direct.status, "verified-on-throwaway-0.6-overlay");
  assert.equal(direct.migratable, true);
  assert.equal(direct.oldEndpointVerified, true);
  assert.ok(direct.overlayFiles.includes("persona/jia.md"));
  assert.ok(direct.overlayFiles.includes("persona/yi.md"));
  assert.ok(direct.overlayFiles.includes("scopes/jia/core.md"));
  assert.ok(direct.overlayFiles.includes("scopes/jia/topics/added07.md"));
  assert.ok(direct.overlayFiles.includes("sparks/scopes/jia/sparks.json"));
  assert.equal(direct.overlayRead.jiaMatched, true);
  assert.equal(direct.overlayRead.yiMatched, true);
  assert.equal(direct.overlayRead.coreMatched, true);
  assert.equal(direct.overlayRead.added07Matched, true);
  assert.equal(direct.overlayRead.topicsMatched, true);
  assert.deepEqual(direct.overlayRead.topicsKeys, ["added07", "grouped", "solo"]);
  assert.equal(direct.overlayRead.sparksReadable.length, 3);
  assert.equal(direct.overlayRead.sha256.jia, report.postUpgrade07.contentChanges.persona.jia.newSha256);
  assert.equal(direct.overlayRead.sha256.core, report.postUpgrade07.contentChanges.core.newSha256);
  assert.equal(direct.overlayRead.sha256.added07, sha256(report.postUpgrade07.contentChanges.newTopic.content));
  const directCategories = new Set(direct.items.map((item) => item.category));
  for (const category of ["persona", "core", "topic", "spark"]) assert.ok(directCategories.has(category), "正文回迁清单缺少 " + category);
  assert.ok(direct.items.every((item) => item.oldEndpointReadable === true));
  assert.ok(direct.caveats.length >= 2);
  assert.ok(direct.caveats.some((item) => item.includes("不是产品提供的自动回迁接口")));

  const only = Object.fromEntries(back.onlyIn07Copy.map((item) => [item.category, item]));
  for (const category of ["conflict-candidate", "sharing-grant", "tx-log-receipts", "library-manifest"]) {
    assert.ok(only[category], "仅留 0.7 清单缺少 " + category);
    assert.equal(only[category].oldEndpointSupported, false);
    assert.equal(only[category].losslessBackMigration, false);
  }
  assert.equal(only["conflict-candidate"].path, ".shiori-conflicts/scopes/jia/state.json");
  assert.equal(only["conflict-candidate"].candidateCount, 1);
  assert.deepEqual(only["sharing-grant"].grantedPersonas, ["jia"]);
  assert.equal(only["tx-log-receipts"].receiptCount, report.postUpgrade07.proprietaryState.tx.receiptCount);
  assert.ok(back.notPromised.some((item) => item.includes("专有")));

  // 回迁实验只改一次性候选副本，不污染升级前快照或原始源库。
  const probeDir = path.join(runRoot, report.artifacts.backMigrationProbe);
  const candidateJia = await fsp.readFile(path.join(probeDir, "data", "persona", "jia.md"), "utf8");
  assert.ok(candidateJia.includes("0.7 增补：更主动地记录。"));
  const candidateFiles = filterRuntime(await hashTree(path.join(probeDir, "data")));
  assert.equal(Object.hasOwn(candidateFiles, ".shiori-library.json"), false);
  assert.ok(candidateFiles["scopes/jia/topics/added07.md"]);
  const preManifest = await verifySnapshotOnDisk(path.join(runRoot, report.upgrade.preUpgradeSnapshot.path));
  assert.equal(Object.hasOwn(preManifest.files.data, "scopes/jia/topics/added07.md"), false);
  assert.notEqual(preManifest.files.data["persona/jia.md"].sha256, candidateFiles["persona/jia.md"].sha256);
});

test("独立 CLI 运行：--json 输出完整结构化报告，默认自动清理临时目录且无需 import", async () => {
  const cliBase = await fsp.mkdtemp(path.join(os.tmpdir(), "shiori07-cli-test-"));
  try {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, "--json", "--work-root", cliBase], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(result.status, 0, (result.stderr || "") + "\n" + (result.stdout || "").slice(0, 1500));
    const cliReport = JSON.parse(result.stdout);
    assert.equal(cliReport.ok, true);
    assert.equal(cliReport.schema, "shiori-upgrade-drill");
    assert.equal(cliReport.version, 1);
    assert.equal(cliReport.artifacts.cleaned, true);
    assert.equal(cliReport.artifacts.runRoot, undefined);
    assert.equal(cliReport.upgrade.interruptedResume.resume.identicalToControl, true);
    assert.equal(cliReport.rollback.byteForByte.equal, true);
    assert.equal(cliReport.backMigrationReport.directBodyMigration.oldEndpointVerified, true);
    assert.deepEqual(await fsp.readdir(cliBase), [], "CLI 默认自动清理后 workRoot 内不得残留临时目录");
  } finally {
    await fsp.rm(cliBase, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test("version-guard 回归：真实 0.6 persona 目录可识别升级，未知顶层内容 fail-closed 且拒绝升级", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "shiori07-version-guard-"));
  try {
    const legacy = path.join(dir, "legacy");
    await fsp.mkdir(path.join(legacy, "persona"), { recursive: true });
    await fsp.mkdir(path.join(legacy, "scopes", "jia"), { recursive: true });
    await fsp.mkdir(path.join(legacy, ".shiori-seats"), { recursive: true });
    await fsp.writeFile(path.join(legacy, "persona", "jia.md"), "# 嘉\n", "utf8");
    await fsp.writeFile(path.join(legacy, "persona", "yi.md"), "# 乙\n", "utf8");
    await fsp.writeFile(path.join(legacy, "scopes", "jia", "core.md"), "核心\n", "utf8");
    await fsp.writeFile(path.join(legacy, ".shiori-seats", "runtime.json"), "{}", "utf8");
    const legacyInspect = await inspectLibrary(legacy);
    assert.equal(legacyInspect.kind, "legacy-0.6");

    const target = path.join(dir, "upgraded");
    const upgraded = await upgradeLibraryCopy({ sourceRoot: legacy, targetRoot: target, now: () => UPGRADE_NOW_MS });
    assert.equal((await inspectLibrary(target)).kind, "v07");
    assert.ok(upgraded.copiedFiles.includes("persona/jia.md"));
    assert.ok(upgraded.copiedFiles.includes("persona/yi.md"));
    assert.ok(upgraded.copiedFiles.includes("scopes/jia/core.md"));
    assert.equal(await exists(path.join(target, "persona", "jia.md")), true);
    assert.equal(await exists(path.join(target, ".shiori-seats")), false);

    const unknown = path.join(dir, "unknown");
    await fsp.cp(legacy, unknown, { recursive: true });
    await fsp.writeFile(path.join(unknown, "unrecognized.bin"), Buffer.from([0, 1, 2, 3]));
    const unknownInspect = await inspectLibrary(unknown);
    assert.equal(unknownInspect.kind, "unknown-content");
    const unknownTarget = path.join(dir, "unknown-upgraded");
    await assert.rejects(
      () => upgradeLibraryCopy({ sourceRoot: unknown, targetRoot: unknownTarget, now: () => UPGRADE_NOW_MS }),
      (error) => error?.code === "LIBRARY_STATE_UNKNOWN",
    );
    assert.equal(await exists(unknownTarget), false, "未知内容库升级失败时不得留下目标副本");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

// Shiori 0.7-08 · T31/T32 升级 / 回退演练脚本。
//
// 独立运行：node scripts/verify-upgrade-07.mjs [--json] [--keep-artifacts] [--work-root <dir>]
// 被测试调用：export async function runUpgradeDrill(options) / export function formatDrillReport(report)
//
// 纪律：
// - 全程只操作独立临时目录；默认结束自动清理临时目录（--keep-artifacts 可保留以便复核）。
// - 用 git archive 固定 v0.6.0 提交构造真实 0.6 基线与真实 0.6 控制器；当前工作树启动 0.7 控制器。
// - 只生成合成数据，绝不触碰真实用户库；所有快照/副本均独立，绝不原地覆盖唯一副本。
// - 0.6 源快照、0.7 新数据快照、恢复后的 0.6 副本彼此隔离，均记录逐文件 SHA-256 摘要。

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fsp } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createShioriPluginController as createShiori07Controller } from "../src/plugin/controller.mjs";
import { normalizePluginConfig as normalizePluginConfig07 } from "../src/plugin/config.mjs";
import { fakeBindingsFactory, fakeCtx } from "../test/plugin/onboarding-fixture.mjs";
import {
  inspectLibrary,
  upgradeLibraryCopy,
  LIBRARY_MANIFEST_FILE,
  LIBRARY_MANIFEST_SCHEMA,
  LIBRARY_PRODUCT_VERSION,
  LIBRARY_FORMAT_VERSION,
  LIBRARY_STATE_READY,
} from "../src/storage/version-guard.mjs";
import { createBindingStore } from "../src/storage/binding-store.mjs";
import { createConflictStore } from "../src/storage/conflict-store.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const DRILL_SCHEMA = "shiori-upgrade-drill";
const DRILL_VERSION = 1;
const SNAPSHOT_SCHEMA = "shiori-upgrade-snapshot";
const LEGACY_TAG = "v0.6.0";
const LEGACY_COMMIT = "6298dd26f96d33fe3af8618c903d0d97163ae9d7";
const UPGRADE_NOW_MS = Date.parse("2026-12-25T08:00:00.000Z");
const CRASH_STOP_AFTER_COPIES = 4;
const BINDING_LIBRARY_ID = "shiori-upgrade-drill-lib";

export const EXPECTED_TOOLS = Object.freeze({
  full: Object.freeze([
    "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
    "core_write", "topic_append", "topic_create", "memory_list_topics", "group_manage",
    "spark_save", "spark_read", "spark_update", "spark_forget", "spark_feedback",
    "spark_graph", "spark_link", "spark_unlink",
  ]),
  standard: Object.freeze([
    "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
    "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update", "spark_forget",
  ]),
  lite: Object.freeze([
    "soul_read", "memory_read", "memory_search", "memory_append", "memory_rewrite",
    "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update",
  ]),
});

const JIA_ORIGINAL = ["# 嘉", "", "嘉是温柔可靠的搭档。", "", "她习惯先听完再回答。"].join("\n");
const YI_ORIGINAL = ["# 乙", "", "乙是严谨细致的审阅者。", "", "她只认可复现过的结论。"].join("\n");
const JIA07_MARKER = "0.7 增补：更主动地记录。";
const YI07_MARKER = "0.7 增补：复核后标注证据。";
const CORE07_MARKER = "0.7 新增核心约定：回退前另存副本。";
const ADDED07_BODY = ["# 升级后新增", "", "0.7 新增专题正文。"].join("\n");
const SPARK2_UPDATED_CONTENT = "周五下午四点半做周报。";
const NEW_SPARK07_CONTENT = "0.7 新增闪回：回退前先另存。";

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pathExists(filePath) {
  try { await fsp.access(filePath); return true; } catch { return false; }
}

function relTo(root, target) {
  return path.relative(root, target).split(path.sep).join("/");
}

function isRuntimeRel(rel) {
  const top = rel.split("/")[0];
  return top === ".shiori-seats" || top === ".shiori-lock" || top.startsWith(".shiori-lock.");
}

function filterBusinessFiles(files) {
  const out = {};
  for (const [rel, meta] of Object.entries(files)) {
    if (!isRuntimeRel(rel)) out[rel] = meta;
  }
  return out;
}

function sumBytes(files) {
  let total = 0;
  for (const meta of Object.values(files)) total += meta.bytes;
  return total;
}

function digestFileMap(files) {
  const lines = Object.keys(files).sort().map((rel) => rel + "\0" + files[rel].sha256 + "\0" + files[rel].bytes);
  return sha256Hex(lines.join("\n"));
}

function categorizeRel(rel) {
  if (/^persona\/[^/]+\.md$/.test(rel)) return "persona";
  if (/^persona\/\.ops\//.test(rel)) return "persona-history";
  if (/^persona\/\.state\//.test(rel)) return "persona-state";
  if (/^scopes\/[^/]+\/core\.md$/.test(rel)) return "core";
  if (/^scopes\/[^/]+\/topics\/[^/]+\.md$/.test(rel)) return "topic";
  if (/^scopes\/[^/]+\/groups\.json$/.test(rel)) return "group";
  if (/^sparks\//.test(rel)) return "spark-store";
  if (/^journal\//.test(rel)) return "history-journal";
  if (/^state\//.test(rel)) return "state";
  if (/^staging\//.test(rel)) return "staging";
  return "other";
}

function countByRegex(files, regex) {
  return Object.keys(files).filter((rel) => regex.test(rel)).length;
}

async function captureFiles(root) {
  const files = {};
  async function walk(dir, relBase) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relBase ? relBase + "/" + entry.name : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error("captureFiles refuses symlink: " + rel);
      if (entry.isDirectory()) { await walk(abs, rel); continue; }
      if (!entry.isFile()) throw new Error("captureFiles refuses special file: " + rel);
      const data = await fsp.readFile(abs);
      files[rel] = { bytes: data.length, sha256: sha256Hex(data) };
    }
  }
  await walk(root, "");
  return files;
}

function makeRawSettings({ dataRoot, stateRoot, toolMode = "full", minSimilarity, defaultPersona = "jia", sessionPersonas }) {
  const semantic = { provider: "none" };
  if (minSimilarity !== undefined && minSimilarity !== null) semantic.minSimilarity = minSimilarity;
  return {
    mode: "active",
    allowActive: true,
    toolMode,
    ownerId: "local",
    defaultPersona,
    sessionPersonas: sessionPersonas ?? [{ sessionId: "sess-yi", persona: "yi" }],
    organize: { enabled: true },
    forgetting: { enabled: false },
    l2: { enabled: false },
    semantic,
    dataRoot,
    stateRoot,
  };
}

function makeCaller(controller) {
  return (name, args = {}, sessionId = "sess-jia") => controller.management.executeTool(
    { session: { id: sessionId }, source: "panel-rpc" },
    { name, args },
  );
}

async function bootOnce({ createController, settings, run }) {
  const bindings = fakeBindingsFactory();
  const controller = await createController(fakeCtx(), settings, { bindings });
  let failure = null;
  let result;
  try {
    await controller.start();
    result = await run({ controller, call: makeCaller(controller), bindings });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try { await controller.stop(); } catch (stopError) { if (!failure) throw stopError; }
  }
  return result;
}

function topicsInfo(response) {
  return (response.topics ?? [])
    .map((topic) => ({ key: topic.key, title: topic.title, summary: topic.summary }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

function sparkSnapshot(read) {
  return {
    id: read.id,
    revision: read.revision,
    title: read.title,
    summary: read.summary,
    triggers: [...read.triggers],
    entities: [...(read.entities ?? [])],
    links: read.links ?? [],
    content: read.content,
    vitality: read.vitality,
    state: read.state,
  };
}

function compareSparkRead(actual, expected) {
  assert.equal(actual.id, expected.id);
  assert.equal(actual.title, expected.title);
  assert.equal(actual.summary, expected.summary);
  assert.deepEqual(actual.triggers, expected.triggers);
  assert.deepEqual(actual.entities ?? [], expected.entities ?? []);
  assert.equal(actual.content, expected.content);
  assert.equal(actual.vitality, expected.vitality);
  assert.equal(actual.state, expected.state);
}

async function createSnapshot({ sourceData, sourceState, snapshotDir, label }) {
  await fsp.mkdir(path.dirname(snapshotDir), { recursive: true });
  await fsp.mkdir(snapshotDir, { recursive: false });
  await fsp.cp(sourceData, path.join(snapshotDir, "data"), { recursive: true, errorOnExist: true, force: false });
  await fsp.cp(sourceState, path.join(snapshotDir, "state"), { recursive: true, errorOnExist: true, force: false });
  const dataFiles = await captureFiles(path.join(snapshotDir, "data"));
  const stateFiles = await captureFiles(path.join(snapshotDir, "state"));
  const dataBusiness = filterBusinessFiles(dataFiles);
  const dataBytes = sumBytes(dataFiles);
  const stateBytes = sumBytes(stateFiles);
  const manifest = {
    schema: SNAPSHOT_SCHEMA,
    version: 1,
    label,
    createdAt: new Date().toISOString(),
    readOnlyIntent: true,
    counts: { data: Object.keys(dataFiles).length, state: Object.keys(stateFiles).length, total: Object.keys(dataFiles).length + Object.keys(stateFiles).length },
    businessCounts: { data: Object.keys(dataBusiness).length, state: Object.keys(stateFiles).length, total: Object.keys(dataBusiness).length + Object.keys(stateFiles).length },
    bytes: { data: dataBytes, state: stateBytes, total: dataBytes + stateBytes },
    sha256: {
      data: digestFileMap(dataBusiness),
      state: digestFileMap(stateFiles),
      tree: sha256Hex(digestFileMap(dataBusiness) + ":" + digestFileMap(stateFiles)),
    },
    files: { data: dataFiles, state: stateFiles },
  };
  const text = JSON.stringify(manifest, null, 2) + "\n";
  await fsp.writeFile(path.join(snapshotDir, "snapshot.json"), text, "utf8");
  return { dir: snapshotDir, manifest, manifestSha256: sha256Hex(text) };
}

async function verifySnapshotManifest(snapshotDir) {
  const manifestText = await fsp.readFile(path.join(snapshotDir, "snapshot.json"), "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schema, SNAPSHOT_SCHEMA);
  const dataFiles = await captureFiles(path.join(snapshotDir, "data"));
  const stateFiles = await captureFiles(path.join(snapshotDir, "state"));
  assert.deepEqual(dataFiles, manifest.files.data, "快照 data 必须与清单逐文件哈希一致");
  assert.deepEqual(stateFiles, manifest.files.state, "快照 state 必须与清单逐文件哈希一致");
  assert.equal(Object.keys(dataFiles).length, manifest.counts.data);
  assert.equal(Object.keys(stateFiles).length, manifest.counts.state);
  assert.equal(digestFileMap(filterBusinessFiles(dataFiles)), manifest.sha256.data);
  assert.equal(digestFileMap(stateFiles), manifest.sha256.state);
  assert.equal(sha256Hex(manifest.sha256.data + ":" + manifest.sha256.state), manifest.sha256.tree);
  return manifest;
}

function snapshotReport(snapshot, runRoot) {
  return {
    path: relTo(runRoot, snapshot.dir),
    label: snapshot.manifest.label,
    counts: snapshot.manifest.counts,
    businessCounts: snapshot.manifest.businessCounts,
    bytes: snapshot.manifest.bytes,
    sha256: snapshot.manifest.sha256,
    manifestSha256: snapshot.manifestSha256,
    manifest: snapshot.manifest,
  };
}

async function loadLegacy06({ repoRoot, runRoot }) {
  const legacyDir = path.join(runRoot, "legacy-0.6.0-source");
  await fsp.mkdir(legacyDir, { recursive: true });
  const tarPath = path.join(runRoot, "legacy-0.6.0.tar");
  execFileSync("git", ["-c", "safe.directory=*", "archive", "--format=tar", "-o", tarPath, LEGACY_COMMIT, "src", "package.json"], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync("tar", ["-xf", tarPath, "-C", legacyDir], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
  const pkg = JSON.parse(await fsp.readFile(path.join(legacyDir, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.6.0", "git archive 基线必须是 0.6.0（tag " + LEGACY_TAG + "）");
  const legacyBase = pathToFileURL(path.join(legacyDir, "src")).href + "/";
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(legacyBase) && specifier.startsWith("@deepseek-ai/")) {
        return next(specifier, { ...context, parentURL: import.meta.url });
      }
      return next(specifier, context);
    },
  });
  try {
    const config = await import(legacyBase + "plugin/config.mjs");
    const controllerModule = await import(legacyBase + "plugin/controller.mjs");
    return {
      base: legacyBase,
      hook,
      config,
      createController: controllerModule.createShioriPluginController,
      productVersion: pkg.version,
      commit: LEGACY_COMMIT,
      tag: LEGACY_TAG,
    };
  } catch (error) {
    hook.deregister();
    throw error;
  }
}

async function runFreshInstallCase({ mode, dir, createController }) {
  const dataRoot = path.join(dir, "data");
  const stateRoot = path.join(dir, "state");
  await fsp.mkdir(dataRoot, { recursive: true });
  await fsp.mkdir(stateRoot, { recursive: true });
  const raw = makeRawSettings({ dataRoot, stateRoot, toolMode: mode, defaultPersona: null, sessionPersonas: [] });
  const settings = normalizePluginConfig07(raw, {});
  assert.equal(settings.toolMode, mode);
  assert.equal(settings.semantic.minSimilarity, 0.6, "0.7 未设置 minSimilarity 默认应为 0.60");
  const out = await bootOnce({
    createController,
    settings,
    run: async ({ controller, call, bindings }) => {
      const toolNames = bindings.registered.tools.map((tool) => tool.name).sort();
      assert.deepEqual(toolNames, [...EXPECTED_TOOLS[mode]].sort(), mode + " 模式注册工具集合不符");
      const status = await controller.management.getStatus({ session: { id: "fresh" }, source: "panel-rpc" }, {});
      assert.equal(status.diagnostics.toolSurface.mode, mode);
      const soulBlank = await call("soul_read", {}, "fresh");
      assert.equal(soulBlank.exists, false);
      assert.equal(soulBlank.persona, "global");
      assert.equal(soulBlank.content, "");
      await call("memory_read", {}, "fresh");
      const coreAppend = await call("memory_append", { section: "初始", content: "空库第一条核心记忆" }, "fresh");
      assert.ok(coreAppend && coreAppend.operationId);
      const coreRead = await call("memory_read", {}, "fresh");
      assert.ok(coreRead.content.includes("空库第一条核心记忆"));
      let personaUpdated = false;
      let soulUpdateBlocked = false;
      if (mode === "lite") {
        assert.equal(toolNames.includes("soul_update"), false);
        await assert.rejects(() => call("soul_update", { content: "x" }, "fresh"), (error) => error?.code === "UNAUTHORIZED");
        soulUpdateBlocked = true;
      } else {
        const soulUpdate = await call("soul_update", { content: ["# 新卡片", "", "空白起笔"].join("\n") }, "fresh");
        assert.ok(soulUpdate && soulUpdate.operationId);
        const soulAfter = await call("soul_read", {}, "fresh");
        assert.equal(soulAfter.exists, true);
        assert.ok(soulAfter.content.includes("空白起笔"));
        personaUpdated = true;
      }
      const created = await call("topic_create", { topic: "first", title: "首题", summary: "首题摘要" }, "fresh");
      assert.ok(created && created.operationId);
      await call("memory_rewrite", { topic: "first", content: "首题正文" }, "fresh");
      const topicRead = await call("memory_read", { topic: "first" }, "fresh");
      assert.equal(topicRead.content, "首题正文");
      const saved = await call("spark_save", { content: "空库第一张闪回", title: "第一闪回", triggers: ["第一"], vitality: "evergreen" }, "fresh");
      assert.ok(saved && saved.id);
      const sparkRead = await call("spark_read", { id: saved.id }, "fresh");
      assert.equal(sparkRead.content, "空库第一张闪回");
      return {
        toolMode: mode,
        expectedToolCount: EXPECTED_TOOLS[mode].length,
        registeredToolCount: toolNames.length,
        toolNames,
        effectiveMinSimilarity: settings.semantic.minSimilarity,
        statusToolSurfaceMode: status.diagnostics.toolSurface.mode,
        blankGlobalPersona: { exists: soulBlank.exists, persona: soulBlank.persona, content: soulBlank.content },
        flow: {
          coreAppended: true,
          coreReadIncludesMarker: true,
          personaUpdated,
          soulUpdateBlockedInLite: soulUpdateBlocked,
          topicCreated: true,
          topicReadMatched: true,
          sparkSaved: true,
          sparkReadMatched: true,
        },
        sparkId: saved.id,
      };
    },
  });
  const files = await captureFiles(dataRoot);
  return { ...out, dataFileCount: Object.keys(files).length, dataSha256: digestFileMap(filterBusinessFiles(files)) };
}

async function buildLegacySource({ legacy, dir }) {
  const dataRoot = path.join(dir, "data");
  const stateRoot = path.join(dir, "state");
  await fsp.mkdir(dataRoot, { recursive: true });
  await fsp.mkdir(stateRoot, { recursive: true });
  const raw = makeRawSettings({ dataRoot, stateRoot, toolMode: "full" });
  const settings = legacy.config.normalizePluginConfig(raw, {});
  assert.equal(settings.semantic.minSimilarity, 0.55, "v0.6 未设置 minSimilarity 应默认 0.55");
  const baseline = await bootOnce({
    createController: legacy.createController,
    settings,
    run: async ({ call, bindings }) => {
      assert.equal(bindings.registered.tools.length, 19, "v0.6 full 模式应注册 19 个工具");
      const initialSoul = await call("soul_read", {}, "sess-jia");
      assert.equal(initialSoul.exists, false);
      assert.equal(initialSoul.content, "");
      const jiaUpdate = await call("soul_update", { content: JIA_ORIGINAL }, "sess-jia");
      assert.ok(jiaUpdate && jiaUpdate.operationId);
      const yiUpdate = await call("soul_update", { content: YI_ORIGINAL }, "sess-yi");
      assert.ok(yiUpdate && yiUpdate.operationId);
      const core1 = await call("memory_append", { section: "核心约定", content: "记录一：保持诚实。" }, "sess-jia");
      assert.ok(core1 && core1.operationId);
      const core2 = await call("memory_append", { section: "核心约定", content: "记录二：先测再报。" }, "sess-jia");
      assert.ok(core2 && core2.operationId);
      const soloCreate = await call("topic_create", { topic: "solo", title: "独立专题", summary: "独立专题摘要" }, "sess-jia");
      assert.ok(soloCreate && soloCreate.operationId);
      const soloBody = await call("memory_append", { section: "正文", content: "独立专题正文", topic: "solo" }, "sess-jia");
      assert.ok(soloBody && soloBody.operationId);
      await call("group_manage", { action: "create", key: "grp", title: "工作组", summary: "组说明", order: 20 }, "sess-jia");
      const groupedCreate = await call("topic_create", { topic: "grouped", title: "分组专题", summary: "分组专题摘要", group: ["grp"] }, "sess-jia");
      assert.ok(groupedCreate && groupedCreate.operationId);
      const groupedBody = await call("memory_append", { section: "正文", content: "分组专题正文", topic: "grouped" }, "sess-jia");
      assert.ok(groupedBody && groupedBody.operationId);
      const s1 = await call("spark_save", { content: "用户偏好简洁清晰的答复。", title: "偏好简洁", triggers: ["简洁", "直接"], vitality: "evergreen" }, "sess-jia");
      const s2 = await call("spark_save", { content: "周五下午做周报。", title: "周报时间", triggers: ["周报"], vitality: "ephemeral" }, "sess-jia");
      assert.ok(s1 && s1.id && s2 && s2.id && s1.id !== s2.id);
      const jia = (await call("soul_read", {}, "sess-jia")).content;
      const yi = (await call("soul_read", {}, "sess-yi")).content;
      const core = (await call("memory_read", {}, "sess-jia")).content;
      const solo = (await call("memory_read", { topic: "solo" }, "sess-jia")).content;
      const grouped = (await call("memory_read", { topic: "grouped" }, "sess-jia")).content;
      const topics = topicsInfo(await call("memory_list_topics", {}, "sess-jia"));
      const sparkReads = {};
      sparkReads[s1.id] = sparkSnapshot(await call("spark_read", { id: s1.id }, "sess-jia"));
      sparkReads[s2.id] = sparkSnapshot(await call("spark_read", { id: s2.id }, "sess-jia"));
      assert.equal(jia, JIA_ORIGINAL);
      assert.equal(yi, YI_ORIGINAL);
      assert.ok(core.includes("记录一：保持诚实。") && core.includes("记录二：先测再报。"));
      assert.ok(core.includes("独立专题摘要") && core.includes("分组专题摘要"));
      assert.ok(solo.includes("独立专题正文"));
      assert.ok(grouped.includes("分组专题正文"));
      assert.deepEqual(topics.map((topic) => topic.key), ["grouped", "solo"]);
      assert.equal(sparkReads[s1.id].content, "用户偏好简洁清晰的答复。");
      assert.equal(sparkReads[s2.id].content, "周五下午做周报。");
      return { jia, yi, core, solo, grouped, topics, sparkIds: [s1.id, s2.id], sparks: sparkReads };
    },
  });
  const files = { data: await captureFiles(dataRoot), state: await captureFiles(stateRoot) };
  const business = filterBusinessFiles(files.data);
  const sparkJson = JSON.parse(await fsp.readFile(path.join(dataRoot, "sparks", "scopes", "jia", "sparks.json"), "utf8"));
  const diskCounts = {
    personas: countByRegex(business, /^persona\/[^/]+\.md$/),
    cores: countByRegex(business, /^scopes\/[^/]+\/core\.md$/),
    topics: countByRegex(business, /^scopes\/[^/]+\/topics\/[^/]+\.md$/),
    topicKeys: Object.keys(business)
      .filter((rel) => /^scopes\/[^/]+\/topics\/[^/]+\.md$/.test(rel))
      .map((rel) => rel.split("/").pop().replace(/\.md$/, ""))
      .sort(),
    sparkCards: Object.keys(sparkJson.cards ?? {}).length,
    sparkFiles: countByRegex(business, /^sparks\//),
    journalFiles: countByRegex(business, /^journal\/.*\.json$/),
    groupFiles: countByRegex(business, /^scopes\/[^/]+\/groups\.json$/),
    coreFiles: countByRegex(business, /^scopes\/[^/]+\/core\.md$/),
  };
  assert.equal(diskCounts.personas, 2);
  assert.equal(diskCounts.cores, 1);
  assert.equal(diskCounts.topics, 2);
  assert.deepEqual(diskCounts.topicKeys, ["grouped", "solo"]);
  assert.equal(diskCounts.sparkCards, 2);
  assert.ok(diskCounts.journalFiles >= 5, "0.6 源库应有历史变更记录 journal");
  return { dataRoot, stateRoot, settings: { minSimilarity: settings.semantic.minSimilarity, toolMode: settings.toolMode }, baseline, files, diskCounts };
}

async function verifyLegacyReadback07({ call, bindings, settings, mode, baseline, expectedMinSimilarity }) {
  const toolNames = bindings.registered.tools.map((tool) => tool.name).sort();
  assert.deepEqual(toolNames, [...EXPECTED_TOOLS[mode]].sort(), mode + " 模式工具集不符");
  assert.equal(settings.semantic.minSimilarity, expectedMinSimilarity, "有效 minSimilarity 不符");
  const soulJia = await call("soul_read", {}, "sess-jia");
  assert.equal(soulJia.exists, true);
  assert.equal(soulJia.content, baseline.jia);
  const soulYi = await call("soul_read", {}, "sess-yi");
  assert.equal(soulYi.exists, true);
  assert.equal(soulYi.content, baseline.yi);
  const core = await call("memory_read", {}, "sess-jia");
  assert.equal(core.content, baseline.core);
  const topicList = topicsInfo(await call("memory_list_topics", {}, "sess-jia"));
  assert.deepEqual(topicList, baseline.topics);
  const solo = await call("memory_read", { topic: "solo" }, "sess-jia");
  assert.equal(solo.content, baseline.solo);
  const grouped = await call("memory_read", { topic: "grouped" }, "sess-jia");
  assert.equal(grouped.content, baseline.grouped);
  const sparkReads = {};
  for (const id of baseline.sparkIds) {
    const read = await call("spark_read", { id }, "sess-jia");
    compareSparkRead(read, baseline.sparks[id]);
    sparkReads[id] = read;
  }
  return {
    toolCount: toolNames.length,
    toolNames,
    minSimilarity: settings.semantic.minSimilarity,
    allMatched: true,
    matched: {
      persona: { jia: true, yi: true },
      core: true,
      topics: true,
      sparks: { [baseline.sparkIds[0]]: true, [baseline.sparkIds[1]]: true },
    },
    readbackSha256: {
      personaJia: sha256Hex(soulJia.content),
      personaYi: sha256Hex(soulYi.content),
      core: sha256Hex(core.content),
      solo: sha256Hex(solo.content),
      grouped: sha256Hex(grouped.content),
      sparks: baseline.sparkIds.map((id) => ({ id, contentSha256: sha256Hex(sparkReads[id].content), revision: sparkReads[id].revision })),
    },
    topics: topicList,
  };
}

const EXPECTED_MIN_SIM = { "full-unset": 0.6, "standard-explicit-055": 0.55, "lite-explicit-064": 0.64 };

async function buildUpgradeMappingDiff({ sourceDataRoot, targetRoot, sourceLabel }) {
  const srcAll = await captureFiles(sourceDataRoot);
  const tgtAll = await captureFiles(targetRoot);
  const skippedRuntime = Object.keys(srcAll).filter(isRuntimeRel).sort();
  const src = filterBusinessFiles(srcAll);
  const entries = [];
  const missing = [];
  const changed = [];
  const unexpected = [];
  for (const rel of Object.keys(src).sort()) {
    const s = src[rel];
    const t = tgtAll[rel];
    const category = categorizeRel(rel);
    if (!t) {
      missing.push(rel);
      entries.push({ category, sourcePath: rel, targetPath: rel, status: "missing", sourceSha256: s.sha256, bytes: s.bytes });
      continue;
    }
    const same = t.sha256 === s.sha256 && t.bytes === s.bytes;
    if (!same) changed.push(rel);
    entries.push({
      category,
      sourcePath: rel,
      targetPath: rel,
      status: same ? "identical" : "changed",
      sourceSha256: s.sha256,
      targetSha256: t.sha256,
      bytes: s.bytes,
      targetBytes: t.bytes,
    });
  }
  const added = [];
  for (const rel of Object.keys(tgtAll).sort()) {
    if (Object.hasOwn(src, rel)) continue;
    if (rel === LIBRARY_MANIFEST_FILE) {
      added.push({ category: "library-manifest", path: rel, status: "added", sha256: tgtAll[rel].sha256, bytes: tgtAll[rel].bytes });
      continue;
    }
    unexpected.push(rel);
  }
  assert.deepEqual(missing, [], "升级副本缺少源文件");
  assert.deepEqual(changed, [], "升级副本存在与源快照不一致的文件");
  assert.deepEqual(unexpected, [], "升级副本存在意料之外的多余文件");
  const categories = {};
  for (const entry of entries) {
    if (entry.status !== "identical") continue;
    let bucket = categories[entry.category];
    if (!bucket) { bucket = { files: 0, bytes: 0, parts: [] }; categories[entry.category] = bucket; }
    bucket.files += 1;
    bucket.bytes += entry.bytes;
    bucket.parts.push(entry.sourcePath + "\0" + entry.sourceSha256 + "\0" + entry.bytes);
  }
  const categorySummary = {};
  for (const [category, bucket] of Object.entries(categories)) {
    categorySummary[category] = { files: bucket.files, bytes: bucket.bytes, sha256: sha256Hex(bucket.parts.sort().join("\n")) };
  }
  const manifestPath = path.join(targetRoot, LIBRARY_MANIFEST_FILE);
  const manifestText = await fsp.readFile(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schema, LIBRARY_MANIFEST_SCHEMA);
  assert.equal(manifest.productVersion, LIBRARY_PRODUCT_VERSION);
  assert.equal(manifest.formatVersion, LIBRARY_FORMAT_VERSION);
  assert.equal(manifest.state, LIBRARY_STATE_READY);
  assert.equal(manifest.origin, "copy-upgrade");
  assert.equal(manifest.sourceFormat, "0.6");
  assert.equal(manifest.createdAt, new Date(UPGRADE_NOW_MS).toISOString());
  assert.equal(manifest.updatedAt, new Date(UPGRADE_NOW_MS).toISOString());
  return {
    source: sourceLabel,
    manifest,
    manifestSha256: sha256Hex(manifestText),
    entries,
    added,
    skippedRuntime,
    missing,
    changed,
    unexpected,
    summary: {
      sourceFiles: Object.keys(src).length,
      sourceBytes: sumBytes(src),
      sourceBusinessSha256: digestFileMap(src),
      targetFiles: Object.keys(tgtAll).length,
      targetSha256: digestFileMap(tgtAll),
      identicalFiles: entries.filter((entry) => entry.status === "identical").length,
      addedFiles: added.length,
      missingFiles: missing.length,
      changedFiles: changed.length,
      unexpectedFiles: unexpected.length,
      categories: categorySummary,
    },
  };
}

async function runCrashWorker(payloadText) {
  if (!payloadText) throw new Error("--crash-worker requires a JSON payload");
  const payload = JSON.parse(payloadText);
  const realCopyFile = fsp.copyFile;
  let copies = 0;
  fsp.copyFile = async function patchedCopyFile(...args) {
    if (copies >= payload.stopAfterCopies) {
      await fsp.writeFile(payload.readyFile, JSON.stringify({ pid: process.pid, copies }), "utf8");
      await new Promise(() => { setInterval(() => {}, 1000); });
      return;
    }
    copies += 1;
    await realCopyFile.apply(fsp, args);
  };
  await upgradeLibraryCopy({ sourceRoot: payload.sourceRoot, targetRoot: payload.targetRoot, now: () => payload.nowMs });
}

async function upgradeWithInterruptedResume({ sourceRoot, targetRoot, nowMs, readyDir, stopAfterCopies }) {
  const parentDir = path.dirname(targetRoot);
  await fsp.mkdir(parentDir, { recursive: true });
  await fsp.mkdir(readyDir, { recursive: true });
  assert.equal(await pathExists(targetRoot), false, "中断演练前 target 必须不存在");
  const readyFile = path.join(readyDir, "ready-" + randomUUID() + ".json");
  const payload = JSON.stringify({ sourceRoot, targetRoot, stopAfterCopies, readyFile, nowMs });
  const child = spawn(process.execPath, [SCRIPT_PATH, "--crash-worker", payload], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  let exited = false;
  let exitInfo = null;
  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => { exited = true; exitInfo = { code, signal }; resolve(exitInfo); });
    child.once("error", (error) => { exited = true; exitInfo = { code: null, signal: null, error: String(error) }; resolve(exitInfo); });
  });
  async function terminateChild() {
    if (exited) return "already-exited";
    child.kill("SIGKILL");
    const quick = await Promise.race([exitPromise.then(() => true), sleep(3000).then(() => false)]);
    if (quick) return "child.kill(SIGKILL)";
    if (!child.pid) throw new Error("crash worker has no pid");
    try {
      if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(child.pid, "SIGKILL");
    } catch { /* fallthrough to wait */ }
    const done = await Promise.race([exitPromise.then(() => true), sleep(4000).then(() => false)]);
    if (!done) throw new Error("failed to terminate crash worker pid " + child.pid);
    return process.platform === "win32" ? "taskkill /pid /T /F" : "process.kill(SIGKILL)";
  }
  let readyObserved = false;
  try {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (await pathExists(readyFile)) { readyObserved = true; break; }
      if (exited) break;
      await sleep(25);
    }
    if (!readyObserved) {
      const info = "exited=" + exited + " stdout=" + stdout + " stderr=" + stderr;
      throw new Error("crash worker did not reach interruption point: " + info);
    }
    assert.equal(exited, false, "父进程中断前 crash worker 不应已退出");
  } finally {
    await terminateChild();
  }
  assert.equal(exited, true, "crash worker 必须已被终止并观察到退出");
  assert.equal(await pathExists(targetRoot), false, "中断的升级不得发布 target");
  const stagingNames = (await fsp.readdir(parentDir))
    .filter((name) => name.startsWith("." + path.basename(targetRoot) + ".upgrade-"))
    .sort();
  assert.ok(stagingNames.length >= 1, "中断后应留下未完成 staging 目录供观察");
  const stagingFiles = await captureFiles(path.join(parentDir, stagingNames[0]));
  const stagedFilesAtInterrupt = Object.keys(stagingFiles).length;
  assert.equal(stagedFilesAtInterrupt, stopAfterCopies, "中断点应停在第 N 个文件复制前");
  const resumed = await upgradeLibraryCopy({ sourceRoot, targetRoot, now: () => nowMs });
  const staleStagingDirsRemoved = [];
  for (const name of stagingNames) {
    await fsp.rm(path.join(parentDir, name), { recursive: true, force: true });
    staleStagingDirsRemoved.push(name);
  }
  assert.deepEqual(await fsp.readdir(parentDir).then((names) => names.filter((name) => name.startsWith("." + path.basename(targetRoot) + ".upgrade-"))), []);
  return {
    crash: {
      stopAfterCopies,
      readyObserved: true,
      pid: child.pid ?? null,
      exitObserved: exited,
      exitInfo,
      targetPublished: false,
      stagingDirsLeft: stagingNames,
      stagedFilesAtInterrupt,
      stdout,
      stderr,
    },
    resume: {
      upgrade: resumed,
      staleStagingDirsRemoved,
    },
  };
}

async function inspectProprietaryState({ dataRoot, expectedConflictCandidateId }) {
  const files = await captureFiles(dataRoot);
  const rels = Object.keys(files);
  const txRels = rels.filter((rel) => rel.startsWith(".shiori-tx/")).sort();
  assert.ok(txRels.includes(".shiori-tx/state.json"), "缺少 .shiori-tx/state.json");
  const receiptRels = txRels.filter((rel) => rel.startsWith(".shiori-tx/receipts/") && rel.endsWith(".json"));
  assert.ok(receiptRels.length >= 3, "0.7 写入应产出至少 3 份短事务回执");
  const txState = JSON.parse(await fsp.readFile(path.join(dataRoot, ".shiori-tx", "state.json"), "utf8"));
  const conflictRels = rels.filter((rel) => rel.startsWith(".shiori-conflicts/")).sort();
  const conflictPath = ".shiori-conflicts/scopes/jia/state.json";
  assert.ok(conflictRels.includes(conflictPath), "缺少冲突候选状态文件");
  const conflictState = JSON.parse(await fsp.readFile(path.join(dataRoot, conflictPath), "utf8"));
  assert.ok(conflictState.candidates && Object.hasOwn(conflictState.candidates, expectedConflictCandidateId));
  const candidate = conflictState.candidates[expectedConflictCandidateId];
  assert.equal(candidate.status, "pending");
  assert.equal(candidate.kind, "topic");
  assert.equal(candidate.target, "solo");
  const bindingRels = rels.filter((rel) => rel.startsWith(".shiori-binding/")).sort();
  const grantsRel = bindingRels.find((rel) => rel.endsWith("/grants.json"));
  assert.ok(grantsRel, "缺少 0.7 共享授权 grants.json");
  const grantsDoc = JSON.parse(await fsp.readFile(path.join(dataRoot, grantsRel), "utf8"));
  assert.equal(grantsDoc.personas?.jia?.granted, true);
  assert.deepEqual([...(grantsDoc.personas.jia.hosts ?? [])].sort(), ["antigravity", "dsh"]);
  assert.ok(Object.hasOwn(files, LIBRARY_MANIFEST_FILE));
  return {
    totalFiles: rels.length,
    tx: {
      fileCount: txRels.length,
      statePath: ".shiori-tx/state.json",
      stateSha256: files[".shiori-tx/state.json"].sha256,
      stateKeys: Object.keys(txState).sort(),
      receiptCount: receiptRels.length,
      receipts: receiptRels.map((rel) => ({ path: rel, bytes: files[rel].bytes, sha256: files[rel].sha256 })),
    },
    conflict: {
      fileCount: conflictRels.length,
      statePath: conflictPath,
      stateSha256: files[conflictPath].sha256,
      candidateId: expectedConflictCandidateId,
      candidateCount: Object.keys(conflictState.candidates).length,
      pendingCount: Object.values(conflictState.candidates).filter((item) => item.status === "pending").length,
      kind: candidate.kind,
      target: candidate.target,
    },
    binding: {
      fileCount: bindingRels.length,
      grantsPath: grantsRel,
      grantsSha256: files[grantsRel].sha256,
      libraryId: grantsDoc.libraryId,
      grantedPersonas: Object.keys(grantsDoc.personas ?? {}).filter((persona) => grantsDoc.personas[persona]?.granted === true).sort(),
      hosts: ["antigravity", "dsh"],
    },
    manifest: { path: LIBRARY_MANIFEST_FILE, sha256: files[LIBRARY_MANIFEST_FILE].sha256, bytes: files[LIBRARY_MANIFEST_FILE].bytes },
  };
}

function buildBackMigrationSummary({ proprietary, baseline, fullPost }) {
  const lines = [];
  lines.push("回迁能力报告（诚实边界）");
  lines.push("1) 可直接回迁的正文类内容：人设卡（jia / yi）、核心记忆、新增专题 added07、闪回更新与新增。验证方式：在从升级前 0.6 快照复制出的一次性独立 0.6 副本上，仅覆盖 0.7 正文文件（persona/*.md、scopes/*/core.md、scopes/*/groups.json、scopes/*/topics/*.md、sparks/scopes/*/sparks.json），再用真实 v0.6.0 控制器成功读回修改后的正文。该实验是演练中的文件级回迁验证，不是 0.7 提供的自动回迁功能，也不保留 0.7 专有元数据。");
  lines.push("2) 仅保留在 0.7 独立副本、不能无损回迁到 0.6 的 0.7 专有结构：冲突候选 " + proprietary.conflict.statePath + "（" + proprietary.conflict.candidateCount + " 个 pending）；跨宿主共享授权 " + proprietary.binding.grantsPath + "（人设 " + proprietary.binding.grantedPersonas.join(",") + "，宿主 " + proprietary.binding.hosts.join("+") + "）；0.7 短事务状态与回执 .shiori-tx/（" + proprietary.tx.receiptCount + " 份回执）；0.7 库清单 " + LIBRARY_MANIFEST_FILE + "。0.6 旧端没有这些结构，不能无损读取或写回。");
  lines.push("3) 未承诺：不承诺 0.7 专有状态的无损回迁，不承诺保留全部 0.7 元数据的完整回滚。恢复到升级前 0.6 快照后，0.7 新写入内容仅保留在独立的 0.7 快照/升级副本中。");
  return lines.join("\n");
}

export async function runUpgradeDrill(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? REPO_ROOT);
  const keepArtifacts = options.keepArtifacts === true;
  let runRoot;
  if (options.workRoot !== undefined && options.workRoot !== null) {
    const workRoot = path.resolve(options.workRoot);
    await fsp.mkdir(workRoot, { recursive: true });
    runRoot = await fsp.mkdtemp(path.join(workRoot, "shiori-upgrade-drill-"));
  } else {
    runRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shiori-upgrade-drill-"));
  }
  let legacy = null;
  let result = null;
  let primaryError = null;
  try {
    legacy = await loadLegacy06({ repoRoot, runRoot });

    // ── T31 · 全新 0.7 库安装：三档工具模式 + 默认 0.60 + 空白全局人设读写流程 ──
    const freshInstall = { defaultMinSimilarity: 0.6, modes: [] };
    for (const mode of ["full", "standard", "lite"]) {
      const dir = path.join(runRoot, "fresh", mode);
      const caseResult = await runFreshInstallCase({ mode, dir, createController: createShiori07Controller });
      freshInstall.modes.push({
        ...caseResult,
        dataDir: relTo(runRoot, path.join(dir, "data")),
        stateDir: relTo(runRoot, path.join(dir, "state")),
      });
    }

    // ── T31 · 用真实 v0.6.0 控制器构造丰富 0.6 源库并停写 ──
    const source06 = await buildLegacySource({ legacy, dir: path.join(runRoot, "source-0.6") });
    source06.dataDir = relTo(runRoot, source06.dataRoot);
    source06.stateDir = relTo(runRoot, source06.stateRoot);
    const legacyInspectBefore = await inspectLibrary(source06.dataRoot);
    assert.equal(legacyInspectBefore.kind, "legacy-0.6", "真实 0.6 源库应被识别为 legacy-0.6");

    // ── T31 · 停写后的升级前只读可恢复源快照（记录文件数量 + SHA-256）──
    const snapshotsRoot = path.join(runRoot, "snapshots");
    const preSnapDir = path.join(snapshotsRoot, "pre-upgrade-0.6");
    const preSnapshot = await createSnapshot({
      sourceData: source06.dataRoot,
      sourceState: source06.stateRoot,
      snapshotDir: preSnapDir,
      label: "pre-upgrade-0.6",
    });
    assert.deepEqual(preSnapshot.manifest.files.data, source06.files.data, "升级前快照 data 必须与停写后的源库逐文件一致");
    assert.deepEqual(preSnapshot.manifest.files.state, source06.files.state, "升级前快照 state 必须与停写后的源库逐文件一致");
    await verifySnapshotManifest(preSnapDir);
    assert.equal(preSnapshot.manifest.counts.data, Object.keys(source06.files.data).length);
    const preSnapshotFileShaBefore = sha256Hex(await fsp.readFile(path.join(preSnapDir, "snapshot.json")));
    const snapshotDataRoot = path.join(preSnapDir, "data");
    const snapshotStateRoot = path.join(preSnapDir, "state");

    // ── T31/T32 · 三档模式与阈值场景（每个场景使用独立 target 副本）──
    const scenariosRoot = path.join(runRoot, "scenarios");
    const scenarioDefs = [
      { key: "full-unset", toolMode: "full", rawMinSimilarity: null, expectedMinSimilarity: 0.6, expectDefault: true, expectedToolCount: 19 },
      { key: "standard-explicit-055", toolMode: "standard", rawMinSimilarity: 0.55, expectedMinSimilarity: 0.55, expectDefault: false, expectedToolCount: 12 },
      { key: "lite-explicit-064", toolMode: "lite", rawMinSimilarity: 0.64, expectedMinSimilarity: 0.64, expectDefault: false, expectedToolCount: 10 },
    ];
    const scenarioReports = [];
    let fullUpgradedTarget = null;
    let fullStateRoot = null;
    let fullPost07 = null;

    for (const def of scenarioDefs) {
      const scenarioDir = path.join(scenariosRoot, def.key);
      await fsp.mkdir(scenarioDir, { recursive: true });
      const targetDir = path.join(scenarioDir, "upgraded07");
      let interrupted = null;
      let controlInfo = null;
      if (def.key === "full-unset") {
        const controlTarget = path.join(scenarioDir, "control07");
        const controlUpgrade = await upgradeLibraryCopy({ sourceRoot: snapshotDataRoot, targetRoot: controlTarget, now: () => UPGRADE_NOW_MS });
        const readyDir = path.join(runRoot, "crash-state");
        interrupted = await upgradeWithInterruptedResume({
          sourceRoot: snapshotDataRoot,
          targetRoot: targetDir,
          nowMs: UPGRADE_NOW_MS,
          readyDir,
          stopAfterCopies: CRASH_STOP_AFTER_COPIES,
        });
        const controlFiles = await captureFiles(controlTarget);
        const resumedFiles = await captureFiles(targetDir);
        assert.deepEqual(resumedFiles, controlFiles, "中断后续跑升级必须与一次性升级逐字节一致");
        assert.deepEqual([...interrupted.resume.upgrade.copiedFiles].sort(), [...controlUpgrade.copiedFiles].sort());
        assert.equal(interrupted.crash.targetPublished, false);
        assert.ok(interrupted.crash.stagingDirsLeft.length >= 1);
        assert.equal(interrupted.crash.stagedFilesAtInterrupt, CRASH_STOP_AFTER_COPIES);
        assert.deepEqual(interrupted.resume.staleStagingDirsRemoved, interrupted.crash.stagingDirsLeft);
        await assert.rejects(
          () => upgradeLibraryCopy({ sourceRoot: snapshotDataRoot, targetRoot: targetDir, now: () => UPGRADE_NOW_MS }),
          (error) => error?.code === "INVALID_INPUT",
        );
        assert.deepEqual(await captureFiles(targetDir), resumedFiles, "已成功升级的 target 再次调用不得覆盖或改变任何字节");
        controlInfo = {
          target: relTo(runRoot, controlTarget),
          copiedFiles: controlUpgrade.copiedFiles.length,
          fileCount: Object.keys(controlFiles).length,
          filesDigest: digestFileMap(controlFiles),
        };
        interrupted = {
          crash: interrupted.crash,
          resume: {
            copiedFiles: interrupted.resume.upgrade.copiedFiles.length,
            fileCount: Object.keys(resumedFiles).length,
            filesDigest: digestFileMap(resumedFiles),
            staleStagingDirsRemoved: interrupted.resume.staleStagingDirsRemoved,
            identicalToControl: true,
            secondCallRefusedNoOverwrite: true,
            control: controlInfo,
          },
        };
      } else {
        await upgradeLibraryCopy({ sourceRoot: snapshotDataRoot, targetRoot: targetDir, now: () => UPGRADE_NOW_MS });
      }
      const inspectAfter = await inspectLibrary(targetDir);
      assert.equal(inspectAfter.kind, "v07");
      assert.equal(inspectAfter.writable, true);
      const mappingDiff = await buildUpgradeMappingDiff({
        sourceDataRoot: snapshotDataRoot,
        targetRoot: targetDir,
        sourceLabel: "pre-upgrade-0.6",
      });
      assert.equal(mappingDiff.summary.identicalFiles, mappingDiff.summary.sourceFiles);
      assert.equal(mappingDiff.summary.missingFiles, 0);
      assert.equal(mappingDiff.summary.changedFiles, 0);
      assert.equal(mappingDiff.summary.unexpectedFiles, 0);

      const scenarioStateRoot = path.join(scenarioDir, "state07");
      await fsp.mkdir(scenarioStateRoot, { recursive: true });
      const raw = makeRawSettings({
        dataRoot: targetDir,
        stateRoot: scenarioStateRoot,
        toolMode: def.toolMode,
        minSimilarity: def.rawMinSimilarity,
      });
      const settings07 = normalizePluginConfig07(raw, {});
      assert.equal(settings07.toolMode, def.toolMode);
      assert.equal(settings07.semantic.minSimilarity, def.expectedMinSimilarity, def.key + " 场景有效 minSimilarity 不符");
      assert.equal(settings07.semantic.minSimilarity, EXPECTED_MIN_SIM[def.key]);
      if (def.expectDefault) {
        assert.equal(def.rawMinSimilarity, null);
        assert.equal(Object.hasOwn(raw.semantic, "minSimilarity"), false);
      }

      let readback;
      let smoke = null;
      let post07 = null;
      let proprietary = null;
      if (def.key === "full-unset") {
        const writes = await bootOnce({
          createController: createShiori07Controller,
          settings: settings07,
          run: async ({ call, bindings }) => {
            const rb = await verifyLegacyReadback07({ call, bindings, settings: settings07, mode: def.toolMode, baseline: source06.baseline, expectedMinSimilarity: def.expectedMinSimilarity });
            // T32：升级后新增 / 修改正文与人设。
            const jiaWanted = source06.baseline.jia + "\n\n" + JIA07_MARKER;
            const yiWanted = source06.baseline.yi + "\n\n" + YI07_MARKER;
            const uJia = await call("soul_update", { content: jiaWanted }, "sess-jia");
            assert.ok(uJia && uJia.operationId);
            const uYi = await call("soul_update", { content: yiWanted }, "sess-yi");
            assert.ok(uYi && uYi.operationId);
            const coreAppend = await call("memory_append", { section: "升级后补充", content: CORE07_MARKER }, "sess-jia");
            assert.ok(coreAppend && coreAppend.operationId);
            const addedCreate = await call("topic_create", { topic: "added07", title: "升级后新增", summary: "0.7 新增专题摘要", group: ["grp"] }, "sess-jia");
            assert.ok(addedCreate && addedCreate.operationId);
            const addedRewrite = await call("memory_rewrite", { topic: "added07", content: ADDED07_BODY }, "sess-jia");
            assert.ok(addedRewrite && addedRewrite.operationId);
            const newSpark = await call("spark_save", { content: NEW_SPARK07_CONTENT, title: "先另存", triggers: ["另存", "回退"], vitality: "evergreen" }, "sess-jia");
            assert.ok(newSpark && newSpark.id);
            const updatedSpark = await call("spark_update", { id: source06.baseline.sparkIds[1], patch: { content: SPARK2_UPDATED_CONTENT } }, "sess-jia");
            assert.ok(updatedSpark && updatedSpark.ok === true);
            const jia = (await call("soul_read", {}, "sess-jia")).content;
            const yi = (await call("soul_read", {}, "sess-yi")).content;
            const core = (await call("memory_read", {}, "sess-jia")).content;
            const added07 = (await call("memory_read", { topic: "added07" }, "sess-jia")).content;
            const solo = (await call("memory_read", { topic: "solo" }, "sess-jia")).content;
            const grouped = (await call("memory_read", { topic: "grouped" }, "sess-jia")).content;
            const topicsAfter = topicsInfo(await call("memory_list_topics", {}, "sess-jia"));
            const sparkAfter = {};
            for (const id of [...source06.baseline.sparkIds, newSpark.id]) {
              sparkAfter[id] = sparkSnapshot(await call("spark_read", { id }, "sess-jia"));
            }
            assert.ok(jia.includes(JIA07_MARKER) && jia.includes(source06.baseline.jia));
            assert.ok(yi.includes(YI07_MARKER) && yi.includes(source06.baseline.yi));
            assert.notEqual(sha256Hex(jia), sha256Hex(source06.baseline.jia));
            assert.notEqual(sha256Hex(yi), sha256Hex(source06.baseline.yi));
            assert.ok(core.includes(CORE07_MARKER));
            assert.ok(core.includes("记录一：保持诚实。"));
            assert.notEqual(sha256Hex(core), sha256Hex(source06.baseline.core));
            assert.equal(added07, ADDED07_BODY);
            assert.equal(solo, source06.baseline.solo);
            assert.equal(grouped, source06.baseline.grouped);
            assert.deepEqual(topicsAfter.map((topic) => topic.key), ["added07", "grouped", "solo"]);
            assert.equal(sparkAfter[source06.baseline.sparkIds[0]].content, source06.baseline.sparks[source06.baseline.sparkIds[0]].content);
            assert.equal(sparkAfter[source06.baseline.sparkIds[1]].content, SPARK2_UPDATED_CONTENT);
            assert.equal(sparkAfter[newSpark.id].content, NEW_SPARK07_CONTENT);
            return {
              rb,
              post07: {
                persona: { jia, yi },
                core,
                added07,
                solo,
                grouped,
                topics: topicsAfter,
                newSparkId: newSpark.id,
                sparks: sparkAfter,
              },
            };
          },
        });
        readback = writes.rb;
        post07 = writes.post07;
        fullPost07 = post07;
        fullUpgradedTarget = targetDir;
        fullStateRoot = scenarioStateRoot;

        // ── T32 · 0.7 专有状态：跨宿主共享授权 + 冲突候选（真实存储层）──
        const bindingStore = createBindingStore({
          libraryId: BINDING_LIBRARY_ID,
          dataRoot: targetDir,
          nowIso: () => new Date(UPGRADE_NOW_MS).toISOString(),
        });
        const grant = await bindingStore.setGrant({
          personaId: "jia",
          granted: true,
          hosts: ["dsh", "antigravity"],
          workspaces: null,
          actorId: "drill-owner",
        });
        assert.equal(grant.granted, true);
        const conflictStore = createConflictStore({
          dataRoot: targetDir,
          now: () => new Date(UPGRADE_NOW_MS + 1000).toISOString(),
          authorize: async () => ({ allowed: true, admin: true }),
          verifyAdmin: async () => ({ allowed: true, admin: true }),
        });
        const conflictReceipt = await conflictStore.recordCandidate({
          scopeId: "jia",
          kind: "topic",
          target: "solo",
          base: "基准正文",
          current: "当前 0.7 正文",
          proposed: "提议正文",
          baseRevision: "drill-base-rev",
          currentRevision: "drill-current-rev",
          hunks: [{ type: "conflict", base: "基准段", current: "现行段", proposed: "提议段" }],
          group: ["grp"],
          reason: "drill-overlap",
          operationId: "op-drill-conflict-1",
          actor: "drill-owner",
        });
        assert.equal(conflictReceipt.status, "pending");
        proprietary = await inspectProprietaryState({
          dataRoot: targetDir,
          expectedConflictCandidateId: conflictReceipt.candidateId,
        });
      } else {
        const res = await bootOnce({
          createController: createShiori07Controller,
          settings: settings07,
          run: async ({ call, bindings }) => {
            const rb = await verifyLegacyReadback07({ call, bindings, settings: settings07, mode: def.toolMode, baseline: source06.baseline, expectedMinSimilarity: def.expectedMinSimilarity });
            if (def.toolMode === "standard") {
              const created = await call("topic_create", { topic: "std-smoke", title: "标准档写入", summary: "标准档冒烟" }, "sess-jia");
              assert.ok(created && created.operationId);
              await call("memory_rewrite", { topic: "std-smoke", content: "标准档正文" }, "sess-jia");
              const read = await call("memory_read", { topic: "std-smoke" }, "sess-jia");
              assert.equal(read.content, "标准档正文");
              const spark = await call("spark_save", { content: "标准档闪回", title: "标准档闪回", triggers: ["标准档"], vitality: "ephemeral" }, "sess-jia");
              assert.ok(spark && spark.id);
              const sparkRead = await call("spark_read", { id: spark.id }, "sess-jia");
              assert.equal(sparkRead.content, "标准档闪回");
              assert.ok(bindings.registered.tools.some((tool) => tool.name === "soul_update"));
              return { rb, smoke: { topicCreated: true, topicReadMatched: true, sparkCreated: true, sparkReadMatched: true, soulUpdateRegistered: true } };
            }
            const created = await call("topic_create", { topic: "lite-smoke", title: "轻量档写入", summary: "轻量档冒烟" }, "sess-jia");
            assert.ok(created && created.operationId);
            await call("memory_rewrite", { topic: "lite-smoke", content: "轻量档正文" }, "sess-jia");
            const read = await call("memory_read", { topic: "lite-smoke" }, "sess-jia");
            assert.equal(read.content, "轻量档正文");
            const spark = await call("spark_save", { content: "轻量档闪回", title: "轻量档闪回", triggers: ["轻量档"], vitality: "ephemeral" }, "sess-jia");
            assert.ok(spark && spark.id);
            const sparkRead = await call("spark_read", { id: spark.id }, "sess-jia");
            assert.equal(sparkRead.content, "轻量档闪回");
            assert.equal(bindings.registered.tools.some((tool) => tool.name === "soul_update"), false);
            await assert.rejects(() => call("soul_update", { content: "x" }, "sess-jia"), (error) => error?.code === "UNAUTHORIZED");
            return { rb, smoke: { topicCreated: true, topicReadMatched: true, sparkCreated: true, sparkReadMatched: true, soulUpdateBlocked: true } };
          },
        });
        readback = res.rb;
        smoke = res.smoke;
      }
      const smokeTopic = def.toolMode === "standard" ? "std-smoke" : def.toolMode === "lite" ? "lite-smoke" : null;
      if (smokeTopic) {
        assert.ok(await pathExists(path.join(targetDir, "scopes", "jia", "topics", smokeTopic + ".md")), def.toolMode + " 冒烟写入的专题文件必须落盘");
      }
      const finalInspect = await inspectLibrary(targetDir);
      assert.equal(finalInspect.kind, "v07");
      assert.equal(readback.toolCount, def.expectedToolCount);

      scenarioReports.push({
        key: def.key,
        toolMode: def.toolMode,
        rawMinSimilarity: def.rawMinSimilarity,
        effectiveMinSimilarity: settings07.semantic.minSimilarity,
        expectedMinSimilarity: def.expectedMinSimilarity,
        defaultApplied: def.expectDefault === true && def.rawMinSimilarity === null,
        explicitPreserved: def.expectDefault ? null : settings07.semantic.minSimilarity === def.rawMinSimilarity,
        expectedTools: def.expectedToolCount,
        exposedTools: readback.toolCount,
        upgradedDir: relTo(runRoot, targetDir),
        stateDir: relTo(runRoot, scenarioStateRoot),
        mappingDiff,
        readback,
        smoke,
        interruptedResume: interrupted,
        post07,
        proprietaryState: proprietary,
      });
    }

    const fullScenario = scenarioReports.find((item) => item.key === "full-unset");
    assert.ok(fullScenario && fullScenario.post07 && fullScenario.proprietaryState && fullScenario.interruptedResume);
    assert.ok(fullUpgradedTarget && fullStateRoot);
    assert.ok(fullPost07);

    // ── T32 · 停写后另存 0.7 新数据为独立可核验副本（绝不覆盖升级前 0.6 快照）──
    const postSnapDir = path.join(snapshotsRoot, "post-upgrade-0.7");
    assert.notEqual(path.resolve(postSnapDir), path.resolve(preSnapDir));
    const postSnapshot = await createSnapshot({
      sourceData: fullUpgradedTarget,
      sourceState: fullStateRoot,
      snapshotDir: postSnapDir,
      label: "post-upgrade-0.7",
    });
    await verifySnapshotManifest(postSnapDir);
    assert.notEqual(postSnapshot.manifest.sha256.tree, preSnapshot.manifest.sha256.tree);
    assert.ok(Object.hasOwn(postSnapshot.manifest.files.data, ".shiori-conflicts/scopes/jia/state.json"));
    assert.ok(Object.hasOwn(postSnapshot.manifest.files.data, ".shiori-library.json"));
    assert.ok(postSnapshot.manifest.files.data[fullScenario.proprietaryState.binding.grantsPath]);
    assert.ok(Object.keys(postSnapshot.manifest.files.data).some((rel) => rel.startsWith(".shiori-tx/receipts/")));
    assert.ok(Object.hasOwn(postSnapshot.manifest.files.data, "scopes/jia/topics/added07.md"));
    const preSnapshotFileShaAfterPost = sha256Hex(await fsp.readFile(path.join(preSnapDir, "snapshot.json")));
    assert.equal(preSnapshotFileShaAfterPost, preSnapshotFileShaBefore, "升级时空首快照不得被 0.7 新数据覆盖");
    await verifySnapshotManifest(preSnapDir);

    // ── T32 · 恢复到升级前 0.6 快照（独立恢复副本），真实 0.6 旧端读取 ──
    const rollbackDir = path.join(runRoot, "rollback", "restored-0.6");
    await fsp.mkdir(path.dirname(rollbackDir), { recursive: true });
    await fsp.mkdir(rollbackDir, { recursive: false });
    const restoredDataDir = path.join(rollbackDir, "data");
    const restoredStateDir = path.join(rollbackDir, "state");
    await fsp.cp(snapshotDataRoot, restoredDataDir, { recursive: true, errorOnExist: true, force: false });
    await fsp.cp(snapshotStateRoot, restoredStateDir, { recursive: true, errorOnExist: true, force: false });
    assert.deepEqual(await captureFiles(restoredDataDir), preSnapshot.manifest.files.data, "恢复副本 data 必须逐文件等于升级前 0.6 快照");
    assert.deepEqual(await captureFiles(restoredStateDir), preSnapshot.manifest.files.state, "恢复副本 state 必须逐文件等于升级前 0.6 快照");

    const restoreRaw = makeRawSettings({ dataRoot: restoredDataDir, stateRoot: restoredStateDir, toolMode: "full" });
    const restoreSettings = legacy.config.normalizePluginConfig(restoreRaw, {});
    assert.equal(restoreSettings.semantic.minSimilarity, 0.55, "v0.6 旧端恢复读取时未设置阈值应为 0.55");
    const rollbackRead = await bootOnce({
      createController: legacy.createController,
      settings: restoreSettings,
      run: async ({ call, bindings }) => {
        const toolCount = bindings.registered.tools.length;
        assert.equal(toolCount, 19, "v0.6 旧端恢复后应正常注册 19 个工具");
        const jia = (await call("soul_read", {}, "sess-jia")).content;
        const yi = (await call("soul_read", {}, "sess-yi")).content;
        const core = (await call("memory_read", {}, "sess-jia")).content;
        const topics = topicsInfo(await call("memory_list_topics", {}, "sess-jia"));
        const solo = (await call("memory_read", { topic: "solo" }, "sess-jia")).content;
        const grouped = (await call("memory_read", { topic: "grouped" }, "sess-jia")).content;
        const sparks = {};
        for (const id of source06.baseline.sparkIds) {
          sparks[id] = sparkSnapshot(await call("spark_read", { id }, "sess-jia"));
        }
        assert.equal(jia, source06.baseline.jia);
        assert.equal(yi, source06.baseline.yi);
        assert.equal(core, source06.baseline.core);
        assert.deepEqual(topics, source06.baseline.topics);
        assert.equal(solo, source06.baseline.solo);
        assert.equal(grouped, source06.baseline.grouped);
        for (const id of source06.baseline.sparkIds) compareSparkRead(sparks[id], source06.baseline.sparks[id]);
        assert.notEqual(jia, fullPost07.persona.jia);
        assert.notEqual(yi, fullPost07.persona.yi);
        assert.notEqual(core, fullPost07.core);
        assert.notEqual(sparks[source06.baseline.sparkIds[1]].content, fullPost07.sparks[source06.baseline.sparkIds[1]].content);
        await assert.rejects(() => call("memory_read", { topic: "added07" }, "sess-jia"), (error) => error?.code === "NOT_FOUND");
        await assert.rejects(() => call("spark_read", { id: fullPost07.newSparkId }, "sess-jia"), (error) => error?.code === "NOT_FOUND");
        return {
          toolCount,
          summary: {
            jiaMatched: true,
            yiMatched: true,
            coreMatched: true,
            topicsMatched: true,
            soloMatched: true,
            groupedMatched: true,
            sparksMatched: true,
            restoredTopics: topics,
            absent07Topic: { key: "added07", code: "NOT_FOUND" },
            absent07Spark: { id: fullPost07.newSparkId, code: "NOT_FOUND" },
            differsFrom07: { jia: true, yi: true, core: true, sparkUpdated: true },
            restoredSha256: {
              jia: sha256Hex(jia), yi: sha256Hex(yi), core: sha256Hex(core), solo: sha256Hex(solo), grouped: sha256Hex(grouped),
              sparks: Object.fromEntries(Object.entries(sparks).map(([id, read]) => [id, sha256Hex(read.content)])),
            },
          },
        };
      },
    });

    const restoredBusiness = filterBusinessFiles(await captureFiles(restoredDataDir));
    const expectedBusiness = filterBusinessFiles(preSnapshot.manifest.files.data);
    const differingBusinessFiles = Object.keys(expectedBusiness).filter((rel) => restoredBusiness[rel]?.sha256 !== expectedBusiness[rel].sha256 || restoredBusiness[rel]?.bytes !== expectedBusiness[rel].bytes);
    const missingBusinessFiles = Object.keys(expectedBusiness).filter((rel) => !Object.hasOwn(restoredBusiness, rel));
    const extraBusinessFiles = Object.keys(restoredBusiness).filter((rel) => !Object.hasOwn(expectedBusiness, rel));
    assert.deepEqual(differingBusinessFiles, [], "恢复后的 0.6 业务文件必须逐字节等于升级前快照");
    assert.deepEqual(missingBusinessFiles, [], "恢复后的 0.6 业务文件不得缺失");
    assert.deepEqual(extraBusinessFiles, [], "恢复后的 0.6 业务数据不得多出 0.7 文件");

    // ── 不可变校验：原 0.6 源、升级前快照、0.7 升级副本与 0.7 新快照均未被回退破坏 ──
    assert.deepEqual(filterBusinessFiles(await captureFiles(source06.dataRoot)), expectedBusiness, "原始 0.6 源库不得被改写");
    assert.deepEqual(await captureFiles(source06.stateRoot), preSnapshot.manifest.files.state, "原始 0.6 stateRoot 不得被改写");
    assert.equal(sha256Hex(await fsp.readFile(path.join(preSnapDir, "snapshot.json"))), preSnapshotFileShaBefore, "升级前 0.6 快照文件不得被改写");
    await verifySnapshotManifest(preSnapDir);
    assert.deepEqual(await captureFiles(fullUpgradedTarget), postSnapshot.manifest.files.data, "0.7 升级副本在回退后必须仍完整保留");
    await verifySnapshotManifest(postSnapDir);

    // ── T32 · 回迁能力实证：在一次性 0.6 副本上仅覆盖 0.7 正文文件，再用真实 0.6 读回 ──
    const overlayDir = path.join(runRoot, "back-migration-probe", "candidate-0.6");
    await fsp.mkdir(path.dirname(overlayDir), { recursive: true });
    await fsp.mkdir(overlayDir, { recursive: false });
    const overlayDataDir = path.join(overlayDir, "data");
    const overlayStateDir = path.join(overlayDir, "state");
    await fsp.cp(snapshotDataRoot, overlayDataDir, { recursive: true, errorOnExist: true, force: false });
    await fsp.cp(snapshotStateRoot, overlayStateDir, { recursive: true, errorOnExist: true, force: false });
    const postTargetFiles = await captureFiles(fullUpgradedTarget);
    const overlayRels = Object.keys(postTargetFiles)
      .filter((rel) => (
        /^persona\/[^/]+\.md$/.test(rel)
        || /^scopes\/[^/]+\/(?:core\.md|groups\.json|topics\/[^/]+\.md)$/.test(rel)
        || /^sparks\/[^/]+\/sparks\.json$/.test(rel)
        || /^sparks\/scopes\/[^/]+\/sparks\.json$/.test(rel)
      ))
      .sort();
    assert.ok(overlayRels.includes("persona/jia.md"));
    assert.ok(overlayRels.includes("persona/yi.md"));
    assert.ok(overlayRels.includes("scopes/jia/core.md"));
    assert.ok(overlayRels.includes("scopes/jia/topics/added07.md"));
    assert.ok(overlayRels.includes("sparks/scopes/jia/sparks.json"));
    for (const rel of overlayRels) {
      const dest = path.join(overlayDataDir, rel);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.copyFile(path.join(fullUpgradedTarget, rel), dest);
    }
    const overlayRaw = makeRawSettings({ dataRoot: overlayDataDir, stateRoot: overlayStateDir, toolMode: "full" });
    const overlaySettings = legacy.config.normalizePluginConfig(overlayRaw, {});
    const overlayRead = await bootOnce({
      createController: legacy.createController,
      settings: overlaySettings,
      run: async ({ call, bindings }) => {
        assert.equal(bindings.registered.tools.length, 19);
        const jia = (await call("soul_read", {}, "sess-jia")).content;
        const yi = (await call("soul_read", {}, "sess-yi")).content;
        const core = (await call("memory_read", {}, "sess-jia")).content;
        const added07 = (await call("memory_read", { topic: "added07" }, "sess-jia")).content;
        const topics = topicsInfo(await call("memory_list_topics", {}, "sess-jia"));
        const solo = (await call("memory_read", { topic: "solo" }, "sess-jia")).content;
        const grouped = (await call("memory_read", { topic: "grouped" }, "sess-jia")).content;
        const s1 = sparkSnapshot(await call("spark_read", { id: source06.baseline.sparkIds[0] }, "sess-jia"));
        const s2 = sparkSnapshot(await call("spark_read", { id: source06.baseline.sparkIds[1] }, "sess-jia"));
        const s3 = sparkSnapshot(await call("spark_read", { id: fullPost07.newSparkId }, "sess-jia"));
        assert.equal(jia, fullPost07.persona.jia);
        assert.equal(yi, fullPost07.persona.yi);
        assert.equal(core, fullPost07.core);
        assert.equal(added07, fullPost07.added07);
        assert.deepEqual(topics, fullPost07.topics);
        assert.equal(solo, source06.baseline.solo);
        assert.equal(grouped, source06.baseline.grouped);
        assert.equal(s1.content, source06.baseline.sparks[source06.baseline.sparkIds[0]].content);
        assert.equal(s2.content, SPARK2_UPDATED_CONTENT);
        assert.equal(s3.content, NEW_SPARK07_CONTENT);
        return {
          jiaMatched: true,
          yiMatched: true,
          coreMatched: true,
          added07Matched: true,
          topicsKeys: topics.map((topic) => topic.key),
          topicsMatched: true,
          sparksReadable: [source06.baseline.sparkIds[0], source06.baseline.sparkIds[1], fullPost07.newSparkId],
          sha256: { jia: sha256Hex(jia), yi: sha256Hex(yi), core: sha256Hex(core), added07: sha256Hex(added07), sparkUpdated: sha256Hex(s2.content), sparkAdded: sha256Hex(s3.content) },
        };
      },
    });
    assert.deepEqual(overlayRead.topicsKeys, ["added07", "grouped", "solo"]);

    const proprietary = fullScenario.proprietaryState;
    const directItems = [
      { category: "persona", id: "jia", sourcePath: "persona/jia.md", change: "modified", oldEndpointReadable: overlayRead.jiaMatched, sha256: overlayRead.sha256.jia },
      { category: "persona", id: "yi", sourcePath: "persona/yi.md", change: "modified", oldEndpointReadable: overlayRead.yiMatched, sha256: overlayRead.sha256.yi },
      { category: "core", id: "jia", sourcePath: "scopes/jia/core.md", change: "modified", oldEndpointReadable: overlayRead.coreMatched, sha256: overlayRead.sha256.core },
      { category: "topic", id: "added07", sourcePath: "scopes/jia/topics/added07.md", change: "added", oldEndpointReadable: overlayRead.added07Matched, sha256: overlayRead.sha256.added07 },
      { category: "spark", id: source06.baseline.sparkIds[1], sourcePath: "sparks/scopes/jia/sparks.json", change: "updated", oldEndpointReadable: true, sha256: overlayRead.sha256.sparkUpdated },
      { category: "spark", id: fullPost07.newSparkId, sourcePath: "sparks/scopes/jia/sparks.json", change: "added", oldEndpointReadable: true, sha256: overlayRead.sha256.sparkAdded },
    ];
    assert.ok(directItems.every((item) => item.oldEndpointReadable === true));
    const onlyIn07Copy = [
      {
        category: "conflict-candidate",
        path: proprietary.conflict.statePath,
        fileCount: proprietary.conflict.fileCount,
        candidateCount: proprietary.conflict.candidateCount,
        pendingCount: proprietary.conflict.pendingCount,
        oldEndpointSupported: false,
        losslessBackMigration: false,
        reason: "0.6 没有冲突候选存储与裁决协议；该状态仅保留在 0.7 独立副本。",
      },
      {
        category: "sharing-grant",
        path: proprietary.binding.grantsPath,
        fileCount: proprietary.binding.fileCount,
        grantedPersonas: proprietary.binding.grantedPersonas,
        hosts: proprietary.binding.hosts,
        oldEndpointSupported: false,
        losslessBackMigration: false,
        reason: "跨宿主共享授权与代次仅 0.7 有；0.6 不识别，仅保留在 0.7 独立副本。",
      },
      {
        category: "tx-log-receipts",
        path: ".shiori-tx/",
        fileCount: proprietary.tx.fileCount,
        receiptCount: proprietary.tx.receiptCount,
        oldEndpointSupported: false,
        losslessBackMigration: false,
        reason: "短事务状态与回执是 0.7 事务协调产物，0.6 不读取；仅保留在 0.7 独立副本。",
      },
      {
        category: "library-manifest",
        path: LIBRARY_MANIFEST_FILE,
        fileCount: 1,
        oldEndpointSupported: false,
        losslessBackMigration: false,
        reason: "0.7 格式清单仅用于 0.7 识别库格式；0.6 不消费，仅保留在 0.7 独立副本。",
      },
    ];
    assert.ok(onlyIn07Copy.every((item) => item.losslessBackMigration === false && item.oldEndpointSupported === false));
    const summaryText = buildBackMigrationSummary({ proprietary, baseline: source06.baseline, fullPost: fullPost07 });

    const sourceSummary = {
      label: "legacy-0.6-source",
      productVersion: "0.6.0",
      baselineTag: LEGACY_TAG,
      baselineCommit: LEGACY_COMMIT,
      dataDir: source06.dataDir,
      stateDir: source06.stateDir,
      effectiveMinSimilarity: source06.settings.minSimilarity,
      toolMode: source06.settings.toolMode,
      inspectKindBefore: legacyInspectBefore.kind,
      diskCounts: source06.diskCounts,
      apiCounts: {
        personas: 2,
        core: 1,
        topics: source06.baseline.topics.length,
        sparks: source06.baseline.sparkIds.length,
        journal: source06.diskCounts.journalFiles,
        groups: source06.diskCounts.groupFiles,
      },
      fileCounts: {
        data: Object.keys(source06.files.data).length,
        state: Object.keys(source06.files.state).length,
        total: Object.keys(source06.files.data).length + Object.keys(source06.files.state).length,
      },
      sha256: {
        data: digestFileMap(filterBusinessFiles(source06.files.data)),
        state: digestFileMap(source06.files.state),
      },
    };

    const scenarioSummary = scenarioReports.map((scenario) => ({
      key: scenario.key,
      toolMode: scenario.toolMode,
      rawMinSimilarity: scenario.rawMinSimilarity,
      effectiveMinSimilarity: scenario.effectiveMinSimilarity,
      defaultApplied: scenario.defaultApplied,
      explicitPreserved: scenario.explicitPreserved,
      expectedTools: scenario.expectedTools,
      exposedTools: scenario.exposedTools,
      upgradedDir: scenario.upgradedDir,
      stateDir: scenario.stateDir,
      mappingSummary: scenario.mappingDiff.summary,
      readback: scenario.readback,
      smoke: scenario.smoke,
      ...(scenario.interruptedResume ? { interruptedResume: scenario.interruptedResume } : {}),
    }));

    result = {
      ok: true,
      schema: DRILL_SCHEMA,
      version: DRILL_VERSION,
      generatedAt: new Date().toISOString(),
      environment: {
        node: process.version,
        platform: process.platform,
        repoRoot,
        legacyBaseline: { tag: LEGACY_TAG, commit: LEGACY_COMMIT, productVersion: "0.6.0" },
      },
      freshInstall,
      upgrade: {
        source: sourceSummary,
        preUpgradeSnapshot: snapshotReport(preSnapshot, runRoot),
        mappingDiff: fullScenario.mappingDiff,
        categoryCounts: source06.diskCounts,
        thresholdCases: scenarioReports.map((scenario) => ({
          scenario: scenario.key,
          toolMode: scenario.toolMode,
          rawMinSimilarity: scenario.rawMinSimilarity,
          effectiveMinSimilarity: scenario.effectiveMinSimilarity,
          defaultApplied: scenario.defaultApplied,
          explicitPreserved: scenario.explicitPreserved,
          toolCount: scenario.exposedTools,
          expectedToolCount: scenario.expectedTools,
          readbackMatched: scenario.readback.allMatched,
        })),
        scenarios: scenarioSummary,
        interruptedResume: fullScenario.interruptedResume,
      },
      postUpgrade07: {
        upgradedDir: relTo(runRoot, fullUpgradedTarget),
        stateDir: relTo(runRoot, fullStateRoot),
        snapshot: snapshotReport(postSnapshot, runRoot),
        contentChanges: {
          newTopic: { key: "added07", title: "升级后新增", summary: "0.7 新增专题摘要", content: fullPost07.added07 },
          core: {
            marker: CORE07_MARKER,
            oldSha256: sha256Hex(source06.baseline.core),
            newSha256: sha256Hex(fullPost07.core),
            content: fullPost07.core,
          },
          persona: {
            jia: { marker: JIA07_MARKER, oldSha256: sha256Hex(source06.baseline.jia), newSha256: sha256Hex(fullPost07.persona.jia), content: fullPost07.persona.jia },
            yi: { marker: YI07_MARKER, oldSha256: sha256Hex(source06.baseline.yi), newSha256: sha256Hex(fullPost07.persona.yi), content: fullPost07.persona.yi },
          },
          sparks: {
            addedId: fullPost07.newSparkId,
            addedContent: fullPost07.sparks[fullPost07.newSparkId].content,
            updatedId: source06.baseline.sparkIds[1],
            updatedOldContent: source06.baseline.sparks[source06.baseline.sparkIds[1]].content,
            updatedNewContent: fullPost07.sparks[source06.baseline.sparkIds[1]].content,
            newSparkIds: [source06.baseline.sparkIds[0], fullPost07.newSparkId, source06.baseline.sparkIds[1]],
          },
          topicsAfterWrite: fullPost07.topics,
        },
        proprietaryState: proprietary,
        snapshotContains: {
          added07File: true,
          conflictState: true,
          bindingGrants: proprietary.binding.grantsPath,
          txReceipts: proprietary.tx.receiptCount,
          libraryManifest: true,
        },
      },
      rollback: {
        restoredFrom: "pre-upgrade-0.6",
        restoredDir: relTo(runRoot, rollbackDir),
        restoredDataDir: relTo(runRoot, restoredDataDir),
        restoredStateDir: relTo(runRoot, restoredStateDir),
        oldEndpoint: {
          productVersion: "0.6.0",
          toolCount: rollbackRead.toolCount,
          effectiveMinSimilarity: restoreSettings.semantic.minSimilarity,
        },
        readback: rollbackRead.summary,
        byteForByte: {
          equal: true,
          differingBusinessFiles,
          missingBusinessFiles,
          extraBusinessFiles,
          comparedBusinessFiles: Object.keys(expectedBusiness).length,
          expectedDataSha256: digestFileMap(expectedBusiness),
          restoredDataSha256: digestFileMap(restoredBusiness),
        },
        immutability: {
          preUpgradeSnapshotUntouched: true,
          postUpgradeSnapshotIntact: true,
          originalLegacySourceUntouched: true,
          upgraded07CopyUntouched: true,
        },
      },
      backMigrationReport: {
        summaryText,
        directBodyMigration: {
          status: "verified-on-throwaway-0.6-overlay",
          migratable: true,
          oldEndpointVerified: true,
          method: "从升级前 0.6 快照复制独立一次性候选副本，仅覆盖 0.7 正文文件，再启动真实 v0.6.0 控制器读回。",
          sourceSnapshot: "post-upgrade-0.7",
          baseSnapshot: "pre-upgrade-0.6",
          overlayFiles: overlayRels,
          overlayRead,
          items: directItems,
          caveats: [
            "仅为演练中的文件级回迁验证，不是产品提供的自动回迁接口。",
            "只覆盖 0.7 正文文件（persona/*.md、scopes/*/core.md、scopes/*/groups.json、scopes/*/topics/*.md、sparks/scopes/*/sparks.json），不包含 0.7 专有状态与全部元数据，不承诺完整无损回迁。",
            "覆盖实验只写入一次性临时副本，不修改升级前 0.6 快照、原始 0.6 源库、0.7 升级副本或 0.7 独立快照。",
          ],
        },
        onlyIn07Copy,
        notPromised: [
          "0.7 专有结构（跨宿主授权、冲突候选、短事务日志/回执、0.7 库清单）的无损回迁",
          "保留全部 0.7 元数据的完整回滚",
          "生产可用的自动回迁迁移工具（本演练未实现，也未承诺）",
        ],
      },
      artifacts: {
        cleaned: !keepArtifacts,
        preUpgradeSnapshot: relTo(runRoot, preSnapDir),
        postUpgradeSnapshot: relTo(runRoot, postSnapDir),
        restoredOldCopy: relTo(runRoot, rollbackDir),
        backMigrationProbe: relTo(runRoot, overlayDir),
        crashState: "crash-state",
      },
    };
    return result;
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try { if (legacy && legacy.hook) legacy.hook.deregister(); } catch { /* best-effort */ }
    if (keepArtifacts) {
      if (result && result.artifacts) result.artifacts.runRoot = runRoot;
    } else {
      try {
        await fsp.rm(runRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
        if (result && result.artifacts) result.artifacts.cleaned = true;
      } catch (cleanupError) {
        if (primaryError) {
          try { primaryError.cleanupError = cleanupError; } catch { /* ignore */ }
        } else {
          throw cleanupError;
        }
      }
    }
  }
}

export function formatDrillReport(report) {
  const lines = [];
  lines.push("Shiori 0.6 -> 0.7 升级 / 回退演练报告");
  lines.push("结果: " + (report.ok ? "通过" : "失败") + " | 基线: " + report.environment.legacyBaseline.tag + " (" + report.environment.legacyBaseline.commit.slice(0, 12) + ") -> 当前 0.7");
  lines.push("生成时间: " + report.generatedAt + " | Node: " + report.environment.node);
  lines.push("");
  lines.push("[T31 全新 0.7 库安装]");
  lines.push("- 未设置 minSimilarity 默认生效: " + report.freshInstall.defaultMinSimilarity);
  for (const mode of report.freshInstall.modes) {
    lines.push("- " + mode.toolMode + ": 工具 " + mode.registeredToolCount + "/" + mode.expectedToolCount +
      "，空白全局人设(exists=" + mode.blankGlobalPersona.exists + ", persona=" + mode.blankGlobalPersona.persona + ")" +
      "，读写/专题/闪回流程通过" + (mode.flow.soulUpdateBlockedInLite ? "，lite 正确拒绝 soul_update" : "") +
      "，数据文件 " + mode.dataFileCount + " 个");
  }
  lines.push("");
  lines.push("[T31 0.6 副本升级]");
  const src = report.upgrade.source;
  lines.push("- 源库: v" + src.productVersion + " 识别为 " + src.inspectKindBefore + "，data " + src.fileCounts.data + " 文件 / state " + src.fileCounts.state + " 文件");
  lines.push("- 源库内容: 人设卡 " + src.diskCounts.personas + "，核心 " + src.diskCounts.cores + "，专题 " + src.diskCounts.topics + " (" + src.diskCounts.topicKeys.join(",") + ")，闪回 " + src.diskCounts.sparkCards + "，历史记录 journal " + src.diskCounts.journalFiles + "，分组文件 " + src.diskCounts.groupFiles);
  lines.push("- 升级前快照: " + report.upgrade.preUpgradeSnapshot.path + "，文件数 " + JSON.stringify(report.upgrade.preUpgradeSnapshot.counts) + "，tree SHA-256 " + report.upgrade.preUpgradeSnapshot.sha256.tree);
  for (const item of report.upgrade.thresholdCases) {
    lines.push("- 阈值/模式 [" + item.scenario + "]: toolMode=" + item.toolMode + "，rawMinSimilarity=" + String(item.rawMinSimilarity) +
      "，有效 " + item.effectiveMinSimilarity + "，默认生效=" + item.defaultApplied + "，显式值保留=" + String(item.explicitPreserved) +
      "，工具 " + item.toolCount + "/" + item.expectedToolCount);
  }
  const map = report.upgrade.mappingDiff;
  lines.push("- 映射差异: 源业务文件 " + map.summary.sourceFiles + "，逐字节一致 " + map.summary.identicalFiles + "，缺失 " + map.summary.missingFiles +
    "，改变 " + map.summary.changedFiles + "，意外新增 " + map.summary.unexpectedFiles + "；新增清单 " + map.added.map((item) => item.path).join(","));
  for (const [category, summary] of Object.entries(map.summary.categories)) {
    lines.push("  * " + category + ": " + summary.files + " 文件, " + summary.bytes + " bytes, sha256=" + summary.sha256);
  }
  const ir = report.upgrade.interruptedResume;
  lines.push("- 中断续跑: 复制 " + ir.crash.stagedFilesAtInterrupt + " 个文件后终止子进程(pid=" + String(ir.crash.pid) + ")，targetPublished=" + ir.crash.targetPublished +
    "，残留 staging 目录 " + ir.crash.stagingDirsLeft.length + " 个；重跑后与一次性升级逐字节一致=" + ir.resume.identicalToControl +
    "，对比文件 " + ir.resume.fileCount + " 个，digest=" + ir.resume.filesDigest + "；成功后再次调用被拒绝且不覆盖=" + ir.resume.secondCallRefusedNoOverwrite);
  lines.push("");
  lines.push("[T32 升级后写入、另存与回退]");
  const p = report.postUpgrade07;
  lines.push("- 0.7 新增/修改: 新增专题 added07；修改人设 jia/yi；追加核心标记；新增闪回 " + p.contentChanges.sparks.addedId + "；更新闪回 " + p.contentChanges.sparks.updatedId);
  lines.push("- 0.7 专有状态: 短事务回执 " + p.proprietaryState.tx.receiptCount + " 份 + .shiori-tx/state.json；冲突候选 " + p.proprietaryState.conflict.candidateCount +
    " (pending " + p.proprietaryState.conflict.pendingCount + "，target=" + p.proprietaryState.conflict.target + ")；共享授权 " + p.proprietaryState.binding.grantsPath +
    "（personas=" + p.proprietaryState.binding.grantedPersonas.join(",") + "，hosts=" + p.proprietaryState.binding.hosts.join("+") + "）");
  lines.push("- 0.7 独立可核验副本: " + p.snapshot.path + "，文件数 " + JSON.stringify(p.snapshot.counts) + "，tree SHA-256 " + p.snapshot.sha256.tree);
  const rb = report.rollback;
  lines.push("- 恢复到升级前 0.6 快照: " + rb.restoredDir + "，0.6 旧端正常启动（工具 " + rb.oldEndpoint.toolCount + "，阈值 " + rb.oldEndpoint.effectiveMinSimilarity + "）");
  lines.push("- 旧端读回: 人设/核心/专题/闪回全部匹配=" + (rb.readback.jiaMatched && rb.readback.coreMatched && rb.readback.topicsMatched && rb.readback.sparksMatched) +
    "，0.7 新增 added07 与新增闪回均 NOT_FOUND；业务文件逐字节对比 " + rb.byteForByte.comparedBusinessFiles + " 个，差异 " + rb.byteForByte.differingBusinessFiles.length);
  lines.push("- 不可变校验: 升级前快照未动=" + rb.immutability.preUpgradeSnapshotUntouched + "，0.7 新快照完整=" + rb.immutability.postUpgradeSnapshotIntact +
    "，原始 0.6 源库未动=" + rb.immutability.originalLegacySourceUntouched + "，0.7 升级副本未动=" + rb.immutability.upgraded07CopyUntouched);
  lines.push("");
  lines.push("[回迁能力报告]");
  lines.push(report.backMigrationReport.summaryText);
  lines.push("");
  lines.push("演练产物: " + JSON.stringify(report.artifacts));
  return lines.join("\n");
}

function parseCliArgs(argv) {
  const options = { json: false, keepArtifacts: false, workRoot: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--keep-artifacts") options.keepArtifacts = true;
    else if (arg === "--work-root") {
      i += 1;
      if (!argv[i]) throw new Error("--work-root requires a directory path");
      options.workRoot = argv[i];
    } else throw new Error("unknown argument: " + arg);
  }
  return options;
}

async function main(argv) {
  if (argv[0] === "--crash-worker") {
    await runCrashWorker(argv[1]);
    return;
  }
  const options = parseCliArgs(argv);
  const report = await runUpgradeDrill({
    ...(options.workRoot ? { workRoot: options.workRoot } : {}),
    keepArtifacts: options.keepArtifacts,
  });
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatDrillReport(report));
}

const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH);
if (IS_MAIN) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error("[shiori-upgrade-drill] FAILED: " + (error && error.stack ? error.stack : String(error)));
    process.exitCode = 1;
  }
}

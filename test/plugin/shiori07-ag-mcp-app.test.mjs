// Shiori 0.7 · Antigravity 独立零 DSH 运行 + MCP App（SEP-1865 + Antigravity 扩展）端到端测试。
// 覆盖：
// 1. resources/list & resources/read（ui://shiori/panel.html, text/html;profile=mcp-app）；
// 2. tools/list 元数据（shiori_open_panel 双入口 aux_pane/global；shiori_app_rpc visibility:["app"]）；
// 3. 零 DSH 完整闭环：getSnapshot(needsInit) -> initLibrary -> persona/core/group/topic/spark/link/sharing/conflict/settings -> 同进程热重载后模型工具立即可读；
// 4. 0.6 旧库防直写保护（UPGRADE_REQUIRED）与 upgradeCopy 独立复制升级（0.6 源库逐字节不变）；
// 5. 真实 stdio 子进程 JSON-RPC 2.0 传输纯净与热重载闭环。

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createMcpHandler,
  createServerAdapterFromEnv,
  createStandaloneMcpRuntime,
  PANEL_RESOURCE_MIME,
  PANEL_RESOURCE_URI,
} from "../../antigravity/server.mjs";
import { createHookRuntimeFromEnv } from "../../antigravity/hook.mjs";
import { createConflictStore } from "../../src/storage/conflict-store.mjs";
import { createBindingStore } from "../../src/storage/binding-store.mjs";
import vm from "node:vm";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const AG_DIR = path.join(REPO_ROOT, "antigravity");
const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

async function exists(p) {
  try { await stat(p); return true; } catch (e) { if (e?.code === "ENOENT") return false; throw e; }
}

async function snapshotTreeHashes(dir, rel = "") {
  const out = {};
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const key = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      Object.assign(out, await snapshotTreeHashes(full, key));
    } else if (entry.isFile()) {
      const buf = await readFile(full);
      out[key] = createHash("sha256").update(buf).digest("hex");
    }
  }
  return out;
}

async function callRpc(handler, action, payload = {}) {
  return handler.handleMethod("tools/call", {
    name: "shiori_app_rpc",
    arguments: { action, payload },
  });
}

async function controlledTools(t, { stdio = false } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "shiori-controlled-"));
  t.after(() => rm(base, RM_OPTS));
  const env = { PLUGIN_DATA: path.join(base, "plugin"), SHIORI_AG_STATE_DIR: path.join(base, "state") };
  const dataRoot = path.join(base, "library");
  const child = stdio ? spawnStandaloneMcp(env) : null;
  if (child) t.after(() => child.close());
  const handler = child ? {
    async handleMethod(method, params) {
      const response = await child.request(method, params);
      assert.equal(response.error, undefined, JSON.stringify(response.error));
      return response.result;
    },
  } : (await createStandaloneMcpRuntime({ env })).handler;
  const rpc = async (name, args) => {
    const result = await callRpc(handler, name, args);
    assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
    return result.structuredContent;
  };
  await rpc("initLibrary", { dataRoot, workspacePaths: [base], defaultPersona: "amber",
    writeMode: "controlled", toolMode: "standard", l2Enabled: true });
  const hook = await createHookRuntimeFromEnv(env);
  async function session(id) {
    const start = await hook.handleSessionStart({ hookEventName: "SessionStart",
      conversationId: id, rootConversationId: id, workspacePaths: [base] });
    assert.equal(start.decision, "bound");
    const _meta = { "antigravity.google/conversation_id": id, "antigravity.google/root_conversation_id": id };
    return async (name, args = {}) => {
      const result = await handler.handleMethod("tools/call", { name, arguments: args, _meta });
      if (result.isError) throw new Error(JSON.stringify(result));
      return result.structuredContent;
    };
  }
  return { dataRoot, rpc, session, call: await session("primary") };
}

test("AG controlled MCP · spark 回执可串联读取和更新，冷库仅显式检索", async t => {
  const { call, dataRoot, rpc } = await controlledTools(t);
  const { openSparkStore } = await import("../../src/sparks/store.mjs");
  const saved = await call("spark_save", {
    title: "冷库样例", content: "cold-card-secret", triggers: ["冷库"], vitality: "ephemeral",
  });
  assert.ok(saved.id, JSON.stringify(saved));
  assert.equal(saved.state, "active");
  assert.equal(saved.vitality, "ephemeral");
  assert.ok(!JSON.stringify(saved).includes("cold-card-secret"));
  await call("spark_read", { id: saved.id });
  const changed = await call("spark_update", { id: saved.id, patch: { title: "归档样例" }, expectedRevision: saved.revision });
  assert.equal(changed.id, saved.id);
  assert.equal(changed.state, "active");
  await rpc("saveSettings", { toolMode: "full" });
  const target = await call("spark_save", { title: "连线目标", content: "目标", triggers: [], vitality: "evergreen" });
  for (const name of ["spark_link", "spark_unlink", "spark_feedback"]) {
    const result = await call(name, { id: saved.id, ...(name === "spark_feedback" ? { used: true } : { target: target.id }) });
    assert.equal(result.id, saved.id, name);
    assert.equal(result.state, "active", name);
    assert.equal(result.vitality, "ephemeral", name);
  }
  const store = await openSparkStore({ root: dataRoot, scopeId: "amber" });
  await store.forget(saved.id, { mode: "archive", operationId: "archive-1" });
  const query = "cold-card-secret";
  assert.deepEqual((await call("memory_search", { query })).matches, []);
  const cold = await call("memory_search", { query, includeArchived: true });
  assert.deepEqual(cold.matches.map(m => [m.key, m.state, m.scoreKind, m.score]), [[saved.id, "archived", "spark-cold", null]]);
  assert.ok(!JSON.stringify(cold).includes(query));
  const { createAntigravityAdapter } = await import("../../src/host/antigravity-adapter.mjs");
  const { createAntigravityReader } = await import("../../src/host/antigravity-reader.mjs");
  const bindingPolicy = {
    preview() {}, bind() {}, switchPersona() {},
    async authorize(ctx, { resource }) {
      return resource.kind === "spark" ? { allowed: false }
        : { allowed: true, binding: { scopeId: "amber", personaId: "amber", epoch: 1 } };
    },
  };
  for (const writeCoordinator of [null, { runTransaction: fn => fn() }]) {
    const restricted = createAntigravityAdapter({ reader: createAntigravityReader({ dataRoot }), bindingPolicy, writeCoordinator });
    const denied = await restricted.executeTool("memory_search", { query, includeArchived: true }, {
      "antigravity.google/conversation_id": "primary", "antigravity.google/root_conversation_id": "primary",
    });
    assert.deepEqual(denied.matches, []);
  }
});

test("AG controlled MCP · 连续写、工具档位热重载和会话隔离", async t => {
  const { call, session, dataRoot, rpc } = await controlledTools(t, { stdio: true });
  const topic = "ag-edit";
  await call("topic_create", { topic, title: "示例", summary: "连续写入" });
  const append = { topic, section: "step", content: "first", operationId: "append-first" };
  const other = await session("other");
  await assert.rejects(other("memory_append", append), /BASELINE_REQUIRED/);
  assert.equal((await call("memory_append", append)).committed, true);
  const rewrite = await call("memory_rewrite", { topic, content: "second" });
  assert.equal(rewrite.committed, true);
  assert.notEqual(rewrite.conflictStatus, "merged");
  await rpc("saveSettings", { toolMode: "full" });
  const replay = await call("memory_append", append);
  assert.equal(replay.replayed, true);
  await assert.rejects(call("memory_append", { ...append, content: "different" }), /REVISION_CONFLICT/);
  const third = await call("topic_append", { topic, section: "step", content: "third" });
  assert.equal(third.committed, true);
  assert.notEqual(third.conflictStatus, "merged");
  const text = await readFile(path.join(dataRoot, "scopes", "amber", "topics", topic + ".md"), "utf8");
  assert.match(text, /second[\s\S]*third/);
  assert.match(text, /createdByHost.*Antigravity/);
  assert.match(text, /createdIn.*primary/);
  assert.doesNotMatch(text, /first|different/);
  await rpc("saveSettings", { writeMode: "read-only" });
  await rpc("saveSettings", { writeMode: "controlled" });
  await assert.rejects(call("memory_append", { topic, section: "step", content: "fourth" }), /BASELINE_REQUIRED/);
});

test("AG controlled MCP · 核心与人设连续写入，其他会话仍受并发保护", async t => {
  const { call, session } = await controlledTools(t);
  await call("memory_read");
  await call("memory_append", { section: "A", content: "core-one" });
  const next = await call("memory_append", { section: "B", content: "core-two" });
  assert.equal(next.conflictStatus, "none");
  assert.match((await call("memory_read")).content, /core-one[\s\S]*core-two/);
  await call("soul_read");
  await call("soul_update", { content: "persona-one" });
  const other = await session("other");
  await other("soul_read");
  const changed = await call("soul_update", { content: "persona-two" });
  assert.equal(changed.conflictStatus, "none");
  const stale = await other("soul_update", { content: "persona-three" });
  assert.equal(stale.committed, false);
  assert.equal(stale.frozen, true);
});

function spawnStandaloneMcp(env = {}) {
  const child = spawn(process.execPath, ["./server.mjs"], {
    cwd: AG_DIR,
    env: { ...process.env, SHIORI_REPO_ROOT: REPO_ROOT, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const stderrChunks = [];
  child.stderr.on("data", (chunk) => stderrChunks.push(chunk.toString("utf8")));

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  const rawLines = [];

  rl.on("line", (line) => {
    rawLines.push(line);
    const parsed = JSON.parse(line);
    if (Object.hasOwn(parsed, "id") && pending.has(parsed.id)) {
      const resolve = pending.get(parsed.id);
      pending.delete(parsed.id);
      resolve(parsed);
    }
  });

  let nextId = 1;
  function request(method, params) {
    const id = nextId++;
    const msg = { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP timeout for ${method}: stderr=${stderrChunks.join("")}`));
      }, 15_000);
      pending.set(id, (resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    });
  }

  async function close() {
    child.stdin.end();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
    });
    rl.close();
  }

  return { request, rawLines, stderrChunks, close };
}

test("MCP Apps 协议元数据：resources/list、resources/read、tools/list 入口与向后兼容", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-mcp-app-proto-"));
  t.after(() => rm(base, RM_OPTS));

  const cfgFile = path.join(base, "shiori-antigravity.json");
  const mockPanelHtml = path.join(base, "mock-panel.html");
  await writeFile(mockPanelHtml, "<!doctype html><html><body>Shiori Mock Panel</body></html>", "utf8");

  const env = {
    PLUGIN_DATA: path.join(base, "plugin-data"),
    SHIORI_AG_CONFIG: cfgFile,
    SHIORI_AG_PANEL_HTML: mockPanelHtml,
  };

  // 1) 未传 appBackend 时保持与 0.7-02 逐字节向后兼容
  const legacyAdapter = await createServerAdapterFromEnv(env);
  const legacyHandler = createMcpHandler({ adapter: legacyAdapter });
  assert.deepEqual((await legacyHandler.handleMethod("resources/list", {})).resources, []);
  const legacyToolNames = (await legacyHandler.handleMethod("tools/list", {})).tools.map((tool) => tool.name);
  assert.equal(legacyToolNames.includes("shiori_open_panel"), false);
  assert.equal(legacyToolNames.includes("shiori_app_rpc"), false);

  // 2) 挂载 appBackend 时暴露 SEP-1865 + Antigravity 扩展元数据
  const runtime = await createStandaloneMcpRuntime({ env });
  const { handler } = runtime;

  const init = await handler.handleMethod("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
  assert.equal(init.capabilities.extensions?.["io.modelcontextprotocol/ui"]?.mimeTypes?.[0], PANEL_RESOURCE_MIME);

  const resList = await handler.handleMethod("resources/list", {});
  assert.equal(resList.resources.length, 1);
  assert.equal(resList.resources[0].uri, PANEL_RESOURCE_URI);
  assert.equal(resList.resources[0].mimeType, PANEL_RESOURCE_MIME);
  assert.equal(resList.resources[0]._meta?.ui?.prefersBorder, false);

  const resRead = await handler.handleMethod("resources/read", { uri: PANEL_RESOURCE_URI });
  assert.equal(resRead.contents.length, 1);
  assert.equal(resRead.contents[0].uri, PANEL_RESOURCE_URI);
  assert.equal(resRead.contents[0].mimeType, PANEL_RESOURCE_MIME);
  assert.equal(resRead.contents[0]._meta?.ui?.prefersBorder, false);
  assert.match(resRead.contents[0].text, /Shiori Mock Panel/);

  const badRead = await handler.processMessage({
    jsonrpc: "2.0",
    id: 99,
    method: "resources/read",
    params: { uri: "ui://shiori/missing.html" },
  });
  assert.equal(badRead.error?.code, -32602);

  const tools = (await handler.handleMethod("tools/list", {})).tools;
  const openPanel = tools.find((tool) => tool.name === "shiori_open_panel");
  const appRpc = tools.find((tool) => tool.name === "shiori_app_rpc");
  assert.ok(openPanel, "tools/list must expose shiori_open_panel");
  assert.ok(appRpc, "tools/list must expose shiori_app_rpc");

  assert.equal(openPanel._meta?.ui?.resourceUri, PANEL_RESOURCE_URI);
  const entrypoints = openPanel._meta?.["com.google.antigravity/ui"]?.entrypoints ?? [];
  assert.deepEqual(entrypoints, [
    { type: "aux_pane", title: "Shiori 记忆", hideFloatingComposer: true },
    { type: "global", title: "Shiori 记忆" },
  ]);
  assert.deepEqual(appRpc._meta?.ui?.visibility, ["app"]);

  // 3) shiori_open_panel 仅返回最小非敏感启动回执，不携带快照、不写盘；完整快照经 shiori_app_rpc 获取
  const opened = await handler.handleMethod("tools/call", { name: "shiori_open_panel", arguments: { tab: "conflicts" } });
  assert.equal(opened.isError, undefined);
  assert.equal(opened.content[0].text, "Shiori 0.7 管理面板已打开。");
  assert.deepEqual(opened.structuredContent, {
    ok: true,
    opened: true,
    tab: "conflicts",
    panelUri: PANEL_RESOURCE_URI,
  });
  const snapInit = await callRpc(handler, "getSnapshot", {});
  assert.equal(snapInit.isError, undefined);
  assert.equal(snapInit.structuredContent.ok, true);
  assert.equal(snapInit.structuredContent.needsInit, true);
  assert.equal(snapInit.structuredContent.upgradeRequired, false);
  assert.equal(snapInit.structuredContent.libraryKind, "root-missing");
  assert.equal(snapInit.structuredContent.suggestedDataRoot, path.join(base, "plugin-data", "shiori-data"));
  assert.equal(await exists(snapInit.structuredContent.suggestedDataRoot), false, "getSnapshot/open_panel 不得写盘");
  assert.equal(await exists(cfgFile), false, "open_panel 不得写出配置文件");
});

test("独立库只读默认核心预算，损坏的共享预算不能被当作缺省预算放行", async t => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-core-budget-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const app = createAppBackend({ env: { PLUGIN_DATA: path.join(base, "ag") } });
  const { snapshot } = await app.handleAction("initLibrary", {
    dataRoot, defaultPersona: "iris", writeMode: "controlled",
  });
  const file = path.join(dataRoot, ".shiori-core-budget.json");
  const occ = snapshot.occupancy;
  assert.equal(await exists(file), false);
  assert.deepEqual([occ.sharedCoreBudget, occ.coreSoftAt, occ.coreHardAt, occ.coreHardCap], [false, 7500, 9000, 10000]);
  for (const invalid of ["{", '{"version":1,"core":{"hardCapChars":20000}}']) {
    await writeFile(file, invalid);
    await assert.rejects(app.handleAction("saveCore", {
      scopeId: "iris", content: "拒绝写入", expectedLibraryId: snapshot.libraryId, expectedRevision: snapshot.core.revision,
    }), /共享核心记忆预算无效/);
    assert.equal(await readFile(file, "utf8"), invalid);
  }
});

test("首次接入已有 DSH 库保持授权与正文，闪回预算传到实际的 PreInvocation", async t => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-onboarding-"));
  t.after(() => rm(base, RM_OPTS));
  const dsh = path.join(base, ".dsh");
  const dataRoot = path.join(dsh, "shiori-data-v07");
  const ws = path.join(base, "workspace");
  await mkdir(ws);
  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const source = createAppBackend({ env: { PLUGIN_DATA: path.join(base, "source") } });
  const init = await source.handleAction("initLibrary", {
    dataRoot, defaultPersona: "iris", workspacePaths: [ws], writeMode: "controlled",
  });
  const expectedLibraryId = init.snapshot.libraryId;
  for (const title of ["示例甲", "示例乙"]) {
    await source.handleAction("saveSpark", {
      scopeId: "iris", title, content: title + "的笔记", triggers: ["春天旅行"], entities: ["Shiori"], expectedLibraryId,
    });
  }
  await mkdir(path.join(dsh, "shiori-data-empty"));
  const before = await snapshotTreeHashes(dsh);
  const env = { PLUGIN_DATA: path.join(base, "fresh"), USERPROFILE: base };
  const panel = createAppBackend({ env });
  const first = await panel.handleAction("getSnapshot");
  assert.equal(first.needsInit, true);
  assert.deepEqual(first.libraryCandidates, [{ kind: "v07", dataRoot }]);
  assert.equal(await exists(env.PLUGIN_DATA), false);
  await assert.rejects(panel.handleAction("saveSettings", {
    connectExisting: true, dataRoot: path.join(dsh, "shiori-data-empty")
  }), { code: "INVALID_INPUT" });
  assert.equal(await exists(env.PLUGIN_DATA), false);
  const connected = await panel.handleAction("saveSettings", {
    dataRoot, connectExisting: true, writeMode: "controlled", l2Enabled: true,
  });
  assert.equal(connected.snapshot.libraryId, expectedLibraryId);
  assert.equal(connected.snapshot.scopeId, "iris");
  assert.equal(connected.snapshot.sharing.workspaceDefaults.length, 1);
  assert.equal(connected.snapshot.sparks[0].cluster, "shiori");
  assert.deepEqual(await snapshotTreeHashes(dsh), before);
  const limits = { maxChars: 550, seedCount: 1, linkCount: 0 };
  await assert.rejects(panel.handleAction("saveSettings", {
    expectedLibraryId, sparkBudgets: { ...limits, seedCount: 4 },
  }), { code: "INVALID_INPUT" });
  const saved = await panel.handleAction("saveSettings", {
    expectedLibraryId, sparkBudgets: limits, personaMaxChars: 15000,
  });
  assert.deepEqual(saved.snapshot.settings.sparkBudgets, limits);
  assert.equal(saved.snapshot.occupancy.personaCap, 15000);
  const fresh = await createAppBackend({ env }).handleAction("getSnapshot", { discover: true });
  assert.deepEqual(fresh.libraryCandidates, first.libraryCandidates);
  assert.deepEqual(fresh.settings.sparkBudgets, limits);
  async function recall(id) {
    const hook = await createHookRuntimeFromEnv(env);
    const context = { conversationId: id, rootConversationId: id, workspacePaths: [ws] };
    assert.equal((await hook.handleSessionStart({ hookEventName: "SessionStart", ...context })).decision, "bound");
    const result = await hook.handlePreInvocation({
      hookEventName: "PreInvocation", ...context, invocationNum: 0, initialNumSteps: 6, lastUserInput: "春天旅行",
    });
    return result.hookResult.injectSteps?.[0]?.systemMessage.systemMessage || "";
  }
  const single = await recall("one-spark");
  assert.equal(["示例甲", "示例乙"].filter(name => single.includes(name)).length, 1, single);
  await panel.handleAction("saveSettings", { expectedLibraryId, sparkBudgets: { ...limits, seedCount: 2 } });
  const both = await recall("two-sparks");
  assert.ok(both.includes("示例甲") && both.includes("示例乙"), both);
  await panel.handleAction("saveSettings", { expectedLibraryId, l2Enabled: false });
  assert.doesNotMatch(await recall("disabled"), /示例[甲乙]/);
});

test("零 DSH 独立闭环：初始化 -> 人设/核心/分组/专题/闪回/连线/授权/冲突裁决/设置 -> 热重载后模型工具立即可读", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-mcp-app-e2e-"));
  t.after(() => rm(base, RM_OPTS));

  const pluginData = path.join(base, "plugin-data");
  const cfgFile = path.join(pluginData, "shiori-antigravity.json");
  const stateDir = path.join(pluginData, "ag-state");
  const wsA = await mkdir(path.join(base, "workspace-a"), { recursive: true }).then(() => path.join(base, "workspace-a"));
  const wsB = await mkdir(path.join(base, "workspace-b"), { recursive: true }).then(() => path.join(base, "workspace-b"));
  const mockPanelHtml = path.join(base, "panel.html");
  await writeFile(mockPanelHtml, "<!doctype html><html><body>Panel</body></html>", "utf8");

  const env = {
    PLUGIN_DATA: pluginData,
    SHIORI_AG_CONFIG: cfgFile,
    SHIORI_AG_STATE_DIR: stateDir,
    SHIORI_AG_PANEL_HTML: mockPanelHtml,
  };

  const runtime = await createStandaloneMcpRuntime({ env });
  const { handler } = runtime;

  // 1) 未初始化快照
  const snap0Res = await callRpc(handler, "getSnapshot", {});
  assert.equal(snap0Res.isError, undefined);
  const snap0 = snap0Res.structuredContent;
  assert.equal(snap0.ok, true);
  assert.equal(snap0.needsInit, true);
  assert.equal(snap0.suggestedDataRoot, path.join(pluginData, "shiori-data"));

  // 2) 一键独立初始化（使用建议目录）
  const initRes = await callRpc(handler, "initLibrary", {
    dataRoot: snap0.suggestedDataRoot,
    defaultPersona: "amber",
    workspacePaths: [wsA],
    writeMode: "controlled",
    toolMode: "full",
    l2Enabled: true,
  });
  assert.equal(initRes.isError, undefined, JSON.stringify(initRes.structuredContent));
  const dataRoot = snap0.suggestedDataRoot;
  assert.equal(initRes.structuredContent.ok, true);
  assert.equal(initRes.structuredContent.snapshot.needsInit, false);
  assert.equal(initRes.structuredContent.snapshot.libraryKind, "v07");
  assert.equal(initRes.structuredContent.snapshot.scopeId, "amber");
  assert.equal(initRes.structuredContent.snapshot.personas.length, 1);
  assert.equal(initRes.structuredContent.snapshot.sharing.globalDefault, "amber");
  assert.equal(initRes.structuredContent.snapshot.sharing.workspaceDefaults.length, 1);
  assert.equal(await exists(path.join(dataRoot, ".shiori-library.json")), true);
  assert.equal(await exists(path.join(dataRoot, ".shiori-tx", "state.json")), true);
  assert.equal(await exists(cfgFile), true);

  // 热重载验证：tools/list 立即反映 full + controlled 写工具
  const toolsAfterInit = (await handler.handleMethod("tools/list", {})).tools.map((tool) => tool.name);
  assert.ok(toolsAfterInit.includes("memory_append"), "热重载后应立即暴露 controlled 写工具");
  assert.ok(toolsAfterInit.includes("spark_graph"), "热重载后应立即反映 full 档位工具");
  assert.ok(toolsAfterInit.includes("shiori_open_panel"));
  assert.ok(toolsAfterInit.includes("shiori_app_rpc"));

  // 3) 创建第二人设 + 保存人设
  const createIris = await callRpc(handler, "createPersona", {
    personaId: "iris",
    content: "# 鸢尾\n\n冷静克制的架构师。",
  });
  assert.equal(createIris.isError, undefined);
  assert.equal(createIris.structuredContent.snapshot.personas.some((p) => p.id === "iris"), true);

  const dupIris = await callRpc(handler, "createPersona", {
    personaId: "iris",
    content: "# 重复",
  });
  assert.equal(dupIris.isError, true);
  assert.equal(dupIris.structuredContent.error.code, "ALREADY_EXISTS");

  const amberRev0 = createIris.structuredContent.snapshot.personas.find((p) => p.id === "amber").revision;
  const saveAmber = await callRpc(handler, "savePersona", {
    personaId: "amber",
    content: "# 小满\n\n独立面板写入暗号：STANDALONE-AMBER-V2\n",
    expectedRevision: amberRev0,
  });
  assert.equal(saveAmber.isError, undefined);
  assert.match(saveAmber.structuredContent.snapshot.personas.find((p) => p.id === "amber").content, /STANDALONE-AMBER-V2/);

  // 4) 保存核心记忆
  const coreRev0 = saveAmber.structuredContent.snapshot.core.revision;
  const saveCoreRes = await callRpc(handler, "saveCore", {
    scopeId: "amber",
    content: "# 核心记忆\n\n- 长期偏好：STANDALONE-CORE-V2\n",
    expectedRevision: coreRev0,
  });
  assert.equal(saveCoreRes.isError, undefined);
  assert.match(saveCoreRes.structuredContent.snapshot.core.body, /STANDALONE-CORE-V2/);
  assert.ok(saveCoreRes.structuredContent.snapshot.occupancy.coreChars > 0);

  // 5) 新建分组 + 新建专题 + 修改专题(公开可见) + 归档/恢复
  const grpRes = await callRpc(handler, "createGroup", {
    scopeId: "amber",
    key: "projects",
    title: "项目资料",
    summary: "长期工程与架构记录",
  });
  assert.equal(grpRes.isError, undefined);
  assert.equal(grpRes.structuredContent.snapshot.groups.some((g) => g.key === "projects"), true);

  const createTopicRes = await callRpc(handler, "createTopic", {
    scopeId: "amber",
    key: "arch-guide",
    title: "架构规范",
    summary: "独立模式架构约定",
    group: ["projects"],
    content: "初版架构正文",
  });
  assert.equal(createTopicRes.isError, undefined, JSON.stringify(createTopicRes.structuredContent));
  let archTopic = createTopicRes.structuredContent.snapshot.topics.find((item) => item.key === "arch-guide");
  assert.ok(archTopic);
  assert.equal(archTopic.visibility, "private");
  assert.deepEqual(archTopic.group, ["projects"]);

  const saveTopicRes = await callRpc(handler, "saveTopic", {
    scopeId: "amber",
    key: "arch-guide",
    title: "架构规范（公开版）",
    summary: "对外可见架构约定",
    content: "PUBLIC-TOPIC-STANDALONE-BODY",
    visibility: "public",
    expectedRevision: archTopic.revision,
  });
  assert.equal(saveTopicRes.isError, undefined, JSON.stringify(saveTopicRes.structuredContent));
  archTopic = saveTopicRes.structuredContent.snapshot.topics.find((item) => item.key === "arch-guide");
  assert.equal(archTopic.visibility, "public");
  assert.match(archTopic.body, /PUBLIC-TOPIC-STANDALONE-BODY/);

  const archRes = await callRpc(handler, "archiveTopic", {
    scopeId: "amber",
    key: "arch-guide",
    archive: true,
    expectedRevision: archTopic.revision,
  });
  assert.equal(archRes.isError, undefined);
  const archivedTopic = archRes.structuredContent.snapshot.topics.find((item) => item.key === "arch-guide");
  assert.equal(archivedTopic.archived, true);

  const unarchRes = await callRpc(handler, "archiveTopic", {
    scopeId: "amber",
    key: "arch-guide",
    archive: false,
    expectedRevision: archivedTopic.revision,
  });
  assert.equal(unarchRes.isError, undefined);
  assert.equal(unarchRes.structuredContent.snapshot.topics.find((item) => item.key === "arch-guide").archived, false);

  // 6) 闪回卡保存 / 更新 / 连线 / 取消连线
  const spk1Res = await callRpc(handler, "saveSpark", {
    scopeId: "amber",
    title: "咖啡偏好",
    content: "喜欢耶加雪菲手冲，不加糖。",
    triggers: ["咖啡", "手冲"],
    entities: ["耶加雪菲"],
    vitality: "evergreen",
  });
  assert.equal(spk1Res.isError, undefined);
  const spk1Id = spk1Res.structuredContent.spark.id;

  const spk2Res = await callRpc(handler, "saveSpark", {
    scopeId: "amber",
    title: "午后作息",
    content: "下午三点习惯喝一杯咖啡提神。",
    triggers: ["午后", "提神"],
    vitality: "ephemeral",
  });
  assert.equal(spk2Res.isError, undefined);
  const spk2Id = spk2Res.structuredContent.spark.id;

  const updSpkRes = await callRpc(handler, "updateSpark", {
    scopeId: "amber",
    id: spk1Id,
    patch: { content: "喜欢浅烘耶加雪菲手冲，不加糖不加奶。" },
    expectedRevision: 1,
  });
  assert.equal(updSpkRes.isError, undefined);
  assert.equal(updSpkRes.structuredContent.snapshot.sparks.find((s) => s.id === spk1Id).revision, 2);

  const linkRes = await callRpc(handler, "linkSpark", {
    scopeId: "amber",
    sourceId: spk1Id,
    targetId: spk2Id,
    rel: "related",
    expectedRevision: 2,
  });
  assert.equal(linkRes.isError, undefined);
  assert.deepEqual(
    linkRes.structuredContent.snapshot.sparks.find((s) => s.id === spk1Id).links,
    [{ target: spk2Id, rel: "related" }],
  );

  const unlinkRes = await callRpc(handler, "unlinkSpark", {
    scopeId: "amber",
    sourceId: spk1Id,
    targetId: spk2Id,
    expectedRevision: 3,
  });
  assert.equal(unlinkRes.isError, undefined);
  assert.deepEqual(unlinkRes.structuredContent.snapshot.sparks.find((s) => s.id === spk1Id).links, []);

  // 7) 共享授权管理：toggle-grant / workspace-default / global-default
  const wsDefaultRes = await callRpc(handler, "updateSharing", {
    action: "set-workspace-default",
    host: "antigravity",
    workspacePath: wsB,
    personaId: "iris",
  });
  assert.equal(wsDefaultRes.isError, undefined);
  assert.equal(wsDefaultRes.structuredContent.snapshot.sharing.workspaceDefaults.length, 2);

  const rmWsRes = await callRpc(handler, "updateSharing", {
    action: "remove-workspace-default",
    host: "antigravity",
    workspacePath: wsB,
  });
  assert.equal(rmWsRes.isError, undefined);
  assert.equal(rmWsRes.structuredContent.snapshot.sharing.workspaceDefaults.length, 1);

  const revokeIris = await callRpc(handler, "updateSharing", {
    action: "toggle-grant",
    personaId: "iris",
    granted: false,
  });
  assert.equal(revokeIris.isError, undefined);
  assert.equal(revokeIris.structuredContent.snapshot.sharing.personas.find((p) => p.personaId === "iris").granted, false);
  const authGenAfterRevoke = revokeIris.structuredContent.snapshot.sharing.authGen;
  assert.ok(authGenAfterRevoke >= 2);

  // 8) 冲突处理：人设并发冲突冻结 -> savePersona 拦截 CONFLICT_LOCKED -> resolveConflict(manual-merge) 解锁并落盘
  const conflictStore = createConflictStore({
    dataRoot,
    authorize: () => ({ allowed: true, trustedAdmin: true, admin: true, isAdmin: true }),
    verifyAdmin: () => ({ allowed: true, trustedAdmin: true, admin: true, isAdmin: true }),
  });
  const currentAmber = (await callRpc(handler, "getSnapshot", { scopeId: "amber" })).structuredContent.personas.find((p) => p.id === "amber");
  const conflictRec = await conflictStore.recordPersonaConflictAndFreeze({
    scopeId: "amber",
    operationId: "op-test-conflict-persona",
    actor: "dsh",
    candidate: {
      target: "amber",
      base: "# 小满\n\n基线",
      current: currentAmber.content,
      proposed: "# 小满\n\n另一端修改版本",
      currentRevision: currentAmber.revision,
      reason: "人设并发修改冲突",
    },
  });

  const snapFrozen = (await callRpc(handler, "getSnapshot", { scopeId: "amber" })).structuredContent;
  assert.equal(snapFrozen.personas.find((p) => p.id === "amber").frozen, true);
  assert.equal(snapFrozen.conflicts.some((c) => c.id === conflictRec.candidateId && c.status === "pending"), true);

  const blockedSave = await callRpc(handler, "savePersona", {
    personaId: "amber",
    content: "# 小满\n\n冻结期间尝试覆盖",
    expectedRevision: currentAmber.revision,
  });
  assert.equal(blockedSave.isError, true);
  assert.equal(blockedSave.structuredContent.error.code, "CONFLICT_LOCKED");

  const resolvedRes = await callRpc(handler, "resolveConflict", {
    scopeId: "amber",
    candidateId: conflictRec.candidateId,
    resolution: "manual-merge",
    expectedRev: currentAmber.revision,
    manualBody: "# 小满\n\n人工合并定稿：MERGED-AMBER-FINAL\n",
  });
  assert.equal(resolvedRes.isError, undefined, JSON.stringify(resolvedRes.structuredContent));
  assert.equal(resolvedRes.structuredContent.snapshot.personas.find((p) => p.id === "amber").frozen, false);
  assert.match(await readFile(path.join(dataRoot, "persona", "amber.md"), "utf8"), /MERGED-AMBER-FINAL/);

  // 9) 模型实时工具验证：Hook 绑定 wsA 后，同一个 MCP handler 无需重启立即可读新库人设、核心记忆与公开专题
  const hookAdapter = await createHookRuntimeFromEnv(env);
  const startOutcome = await hookAdapter.handleSessionStart({
    hookEventName: "SessionStart",
    conversationId: "conv-standalone-1",
    rootConversationId: "conv-standalone-1",
    workspacePaths: [wsA],
  });
  assert.equal(startOutcome.decision, "bound");
  assert.match(startOutcome.hookResult.injectSteps[0].systemMessage.systemMessage, /MERGED-AMBER-FINAL/);

  const meta = {
    "antigravity.google/conversation_id": "conv-standalone-1",
    "antigravity.google/root_conversation_id": "conv-standalone-1",
  };
  const soulRead = await handler.handleMethod("tools/call", { name: "soul_read", arguments: {}, _meta: meta });
  assert.equal(soulRead.isError, undefined);
  assert.equal(soulRead.structuredContent.persona, "amber");
  assert.match(soulRead.structuredContent.content, /MERGED-AMBER-FINAL/);

  const coreRead = await handler.handleMethod("tools/call", { name: "memory_read", arguments: {}, _meta: meta });
  assert.equal(coreRead.isError, undefined);
  assert.match(coreRead.structuredContent.content, /STANDALONE-CORE-V2/);

  const pubTopicRead = await handler.handleMethod("tools/call", {
    name: "memory_read",
    arguments: { topic: "arch-guide" },
    _meta: {},
  });
  assert.equal(pubTopicRead.isError, undefined);
  assert.match(pubTopicRead.structuredContent.content, /PUBLIC-TOPIC-STANDALONE-BODY/);

  // 10) saveSettings 热重载：切为 read-only + lite 后 tools/list 立即收口
  const settingsRes = await callRpc(handler, "saveSettings", {
    writeMode: "read-only",
    toolMode: "lite",
    l2Enabled: false,
  });
  assert.equal(settingsRes.isError, undefined);
  assert.equal(settingsRes.structuredContent.snapshot.settings.writeMode, "read-only");
  assert.equal(settingsRes.structuredContent.snapshot.settings.toolMode, "lite");
  assert.equal(settingsRes.structuredContent.snapshot.settings.l2Enabled, false);
  const toolsAfterReadonly = (await handler.handleMethod("tools/list", {})).tools.map((tool) => tool.name);
  assert.equal(toolsAfterReadonly.includes("memory_append"), false, "切回 read-only 后写工具应立即消失");
  assert.equal(toolsAfterReadonly.includes("shiori_open_panel"), true);
  assert.ok(settingsRes.structuredContent.snapshot.timeline.length >= 2, "时间线应记录本次闭环产生的变更");
});

test("0.6 旧库保护：getSnapshot 提示升级、initLibrary 拒写 UPGRADE_REQUIRED、upgradeCopy 复制升级且源库逐字节不变", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-mcp-app-upgrade06-"));
  t.after(() => rm(base, RM_OPTS));

  const legacyRoot = path.join(base, "legacy-06");
  const targetRoot = path.join(base, "upgraded-07");
  const cfgFile = path.join(base, "shiori-antigravity.json");

  await mkdir(path.join(legacyRoot, "persona"), { recursive: true });
  await mkdir(path.join(legacyRoot, "scopes", "amber", "topics"), { recursive: true });
  await writeFile(path.join(legacyRoot, "persona", "amber.md"), "# 0.6 小满\n\nLEGACY-06-PERSONA\n", "utf8");
  await writeFile(path.join(legacyRoot, "scopes", "amber", "core.md"), "# 0.6 核心\n- LEGACY-06-CORE\n", "utf8");
  await writeFile(
    path.join(legacyRoot, "scopes", "amber", "topics", "old-note.md"),
    '---\nkey: "old-note"\ntitle: "旧专题"\nsummary: "0.6 遗留专题"\nupdated: "2026-11-01T00:00:00.000Z"\nscopeId: "amber"\n---\nLEGACY-06-TOPIC-BODY\n',
    "utf8",
  );
  const beforeHashes = await snapshotTreeHashes(legacyRoot);

  // 指向 0.6 旧库（且故意开启 controlled），standalone runtime 应降级只读启动而非崩溃
  await writeFile(cfgFile, `${JSON.stringify({ dataRoot: legacyRoot, writeMode: "controlled" }, null, 2)}\n`, "utf8");
  const runtime = await createStandaloneMcpRuntime({ env: { SHIORI_AG_CONFIG: cfgFile } });
  const { handler } = runtime;

  const snapLegacy = (await callRpc(handler, "getSnapshot", {})).structuredContent;
  assert.equal(snapLegacy.ok, true);
  assert.equal(snapLegacy.upgradeRequired, true);
  assert.equal(snapLegacy.needsInit, false);
  assert.equal(snapLegacy.libraryKind, "legacy-0.6");

  // initLibrary 必须拦截 0.6 旧库
  const initBlocked = await callRpc(handler, "initLibrary", { dataRoot: legacyRoot });
  assert.equal(initBlocked.isError, true);
  assert.equal(initBlocked.structuredContent.error.code, "UPGRADE_REQUIRED");

  // 直接写旧库也必须拦截
  const writeBlocked = await callRpc(handler, "saveCore", { scopeId: "amber", content: "illegal" });
  assert.equal(writeBlocked.isError, true);
  assert.equal(writeBlocked.structuredContent.error.code, "UPGRADE_REQUIRED");

  // 源库此时必须逐字节不变
  assert.deepEqual(await snapshotTreeHashes(legacyRoot), beforeHashes);

  // upgradeCopy 独立复制升级
  const upgradeRes = await callRpc(handler, "upgradeCopy", {
    sourceRoot: legacyRoot,
    targetRoot,
  });
  assert.equal(upgradeRes.isError, undefined, JSON.stringify(upgradeRes.structuredContent));
  assert.equal(upgradeRes.structuredContent.ok, true);
  assert.ok(upgradeRes.structuredContent.copiedFiles.length >= 3);
  assert.equal(upgradeRes.structuredContent.snapshot.libraryKind, "v07");
  assert.equal(upgradeRes.structuredContent.snapshot.upgradeRequired, false);
  assert.match(upgradeRes.structuredContent.snapshot.core.body, /LEGACY-06-CORE/);
  assert.match(
    upgradeRes.structuredContent.snapshot.personas.find((p) => p.id === "amber").content,
    /LEGACY-06-PERSONA/,
  );

  // 验证 0.6 源库升级后依然逐字节完全一致（无任何新建文件或修改）
  assert.deepEqual(await snapshotTreeHashes(legacyRoot), beforeHashes);
  assert.equal(await exists(path.join(legacyRoot, ".shiori-library.json")), false);
  assert.equal(await exists(path.join(legacyRoot, ".shiori-tx")), false);
  assert.equal(await exists(path.join(legacyRoot, ".shiori-binding")), false);
});

test("真实 stdio 子进程：server.mjs 启动 MCP App 面板、独立初始化并热重载服务模型工具", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-mcp-app-stdio-"));
  t.after(() => rm(base, RM_OPTS));

  const pluginData = path.join(base, "plugin-data");
  const cfgFile = path.join(pluginData, "shiori-antigravity.json");
  const mockPanelHtml = path.join(base, "panel.html");
  await writeFile(mockPanelHtml, "<!doctype html><html><body>Stdio Panel</body></html>", "utf8");

  const mcp = spawnStandaloneMcp({
    PLUGIN_DATA: pluginData,
    SHIORI_AG_CONFIG: cfgFile,
    SHIORI_AG_PANEL_HTML: mockPanelHtml,
  });
  t.after(() => mcp.close());

  const init = await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
  assert.equal(init.result.serverInfo.name, "shiori");

  const resList = await mcp.request("resources/list", {});
  assert.equal(resList.result.resources[0].uri, PANEL_RESOURCE_URI);

  const resRead = await mcp.request("resources/read", { uri: PANEL_RESOURCE_URI });
  assert.match(resRead.result.contents[0].text, /Stdio Panel/);

  const opened = await mcp.request("tools/call", { name: "shiori_open_panel", arguments: {} });
  assert.deepEqual(opened.result.structuredContent, {
    ok: true,
    opened: true,
    tab: "overview",
    panelUri: PANEL_RESOURCE_URI,
  });
  const snapBefore = await mcp.request("tools/call", {
    name: "shiori_app_rpc",
    arguments: { action: "getSnapshot", payload: {} },
  });
  assert.equal(snapBefore.result.structuredContent.needsInit, true);

  const inited = await mcp.request("tools/call", {
    name: "shiori_app_rpc",
    arguments: {
      action: "initLibrary",
      payload: {
        defaultPersona: "amber",
        writeMode: "controlled",
        toolMode: "standard",
      },
    },
  });
  assert.equal(inited.result.isError, undefined);
  assert.equal(inited.result.structuredContent.snapshot.libraryKind, "v07");

  // 确认 stdout 全行均为严格 JSON-RPC 2.0
  for (const line of mcp.rawLines) {
    const frame = JSON.parse(line);
    assert.equal(frame.jsonrpc, "2.0");
  }
});

test("审查修复回归（#3/#4/#5/#7/#8/#9/#10）：脱敏打开、冲突防覆盖与冻结保护、工作区保留、只读拦截、升级授权、多分组与默认卡统一", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-mcp-app-audit-fixes-"));
  t.after(() => rm(base, RM_OPTS));

  const pluginData = path.join(base, "plugin-data");
  const cfgFile = path.join(pluginData, "shiori-antigravity.json");
  const stateDir = path.join(pluginData, "ag-state");
  const dataRoot = path.join(base, "lib");
  const wsA = path.join(base, "ws-a");
  const wsB = path.join(base, "ws-b");
  const wsSub = path.join(wsA, "sub-revoked");
  await mkdir(wsSub, { recursive: true });
  await mkdir(wsB, { recursive: true });

  const env = { PLUGIN_DATA: pluginData, SHIORI_AG_CONFIG: cfgFile, SHIORI_AG_STATE_DIR: stateDir };
  const { handler } = await createStandaloneMcpRuntime({ env });

  const initRes = await callRpc(handler, "initLibrary", {
    dataRoot,
    defaultPersona: "alpha",
    writeMode: "controlled",
    toolMode: "standard",
    l2Enabled: true,
  });
  assert.equal(initRes.isError, undefined);
  const libraryId = initRes.structuredContent.snapshot.libraryId;

  // #8 createPersona 默认仅授权 antigravity，不自动开通 dsh
  const createBeta = await callRpc(handler, "createPersona", {
    personaId: "beta",
    content: "# Beta\n\nPRIVATE-BETA-SECRET\n",
  });
  assert.equal(createBeta.isError, undefined);
  const betaShare = createBeta.structuredContent.snapshot.sharing.personas.find((p) => p.personaId === "beta");
  assert.deepEqual(betaShare.hosts, ["antigravity"]);

  // #5 shiori_open_panel 绝不夹带未共享或任何私有正文
  const bs = createBindingStore({ dataRoot, libraryId });
  await bs.setGrant({ personaId: "beta", hosts: ["dsh"] });
  const openRes = await handler.handleMethod("tools/call", { name: "shiori_open_panel", arguments: {} });
  assert.equal(openRes.isError, undefined);
  assert.ok(!JSON.stringify([openRes.content, openRes.structuredContent]).includes("PRIVATE-BETA-SECRET"));
  assert.equal(openRes.structuredContent.personas, undefined);

  // #3 切换宿主授权时保留 workspaces 白名单与 revokedWorkspaces
  await bs.setWorkspaceDefault({ host: "antigravity", workspacePath: wsB, personaId: "alpha" });
  await bs.setGrant({ personaId: "alpha", hosts: ["antigravity", "dsh"], workspaces: [wsA] });
  await bs.revokeGrant({ personaId: "alpha", workspacePath: wsSub });
  const toggleOffDsh = await callRpc(handler, "updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    granted: true,
    hosts: ["antigravity"],
  });
  assert.equal(toggleOffDsh.isError, undefined);
  const alphaGrantAfter = await bs.getGrant("alpha");
  assert.deepEqual(alphaGrantAfter.hosts, ["antigravity"]);
  assert.equal(Array.isArray(alphaGrantAfter.workspaces), true);
  assert.equal(alphaGrantAfter.workspaces.length, 1);
  assert.equal(alphaGrantAfter.revokedWorkspaces.length, 1);
  const hookRuntime = await createHookRuntimeFromEnv(env);
  const deniedB = await hookRuntime.handleSessionStart({
    hookEventName: "SessionStart",
    conversationId: "conv-b",
    rootConversationId: "conv-b",
    workspacePaths: [wsB],
  });
  assert.equal(deniedB.decision, "denied");
  const snapSharing = toggleOffDsh.structuredContent.snapshot.sharing.personas.find((p) => p.personaId === "alpha");
  assert.equal(Array.isArray(snapSharing.workspaces), true);
  assert.equal(Array.isArray(snapSharing.revokedWorkspaces), true);
  assert.equal(snapSharing.revokedWorkspaces.length, 1);

  // #4 冲突裁决：磁盘更新后拒绝覆盖；正文超限后保留冻结与待裁决；专题目标消失拒绝结案
  const allow = () => ({ allowed: true, trustedAdmin: true, admin: true, isAdmin: true });
  const cs = createConflictStore({ dataRoot, authorize: allow, verifyAdmin: allow });
  const coreSnap = (await callRpc(handler, "getSnapshot", { scopeId: "alpha" })).structuredContent.core;
  const coreCf = await cs.recordCandidate({
    scopeId: "alpha",
    operationId: "cf-core-stale",
    actor: "dsh",
    kind: "core",
    target: "core",
    base: "base",
    current: coreSnap.body,
    proposed: "proposal-B",
    currentRevision: coreSnap.revision,
    reason: "concurrent",
  });
  await callRpc(handler, "saveCore", { scopeId: "alpha", content: "newer-C", expectedRevision: coreSnap.revision });
  const staleResolve = await callRpc(handler, "resolveConflict", {
    scopeId: "alpha",
    candidateId: coreCf.candidateId,
    resolution: "accept-proposed",
    expectedRev: coreSnap.revision,
  });
  assert.equal(staleResolve.isError, true);
  assert.equal(staleResolve.structuredContent.error.code, "REVISION_CONFLICT");
  assert.equal((await callRpc(handler, "getSnapshot", { scopeId: "alpha" })).structuredContent.core.body, "newer-C");

  const personaSnap = (await callRpc(handler, "getSnapshot", { scopeId: "alpha" })).structuredContent.personas.find((p) => p.id === "alpha");
  const personaCf = await cs.recordPersonaConflictAndFreeze({
    scopeId: "alpha",
    operationId: "cf-persona-budget",
    actor: "dsh",
    candidate: {
      target: "alpha",
      base: "base",
      current: personaSnap.content,
      proposed: "proposed",
      currentRevision: personaSnap.revision,
      reason: "concurrent",
    },
  });
  const overBudget = await callRpc(handler, "resolveConflict", {
    scopeId: "alpha",
    candidateId: personaCf.candidateId,
    resolution: "manual-merge",
    expectedRev: personaSnap.revision,
    manualBody: "x".repeat(13000),
  });
  assert.equal(overBudget.isError, true);
  assert.equal(overBudget.structuredContent.error.code, "BUDGET_EXCEEDED");
  const afterOverBudget = (await callRpc(handler, "getSnapshot", { scopeId: "alpha" })).structuredContent;
  assert.equal(afterOverBudget.personas.find((p) => p.id === "alpha").frozen, true);
  assert.equal(afterOverBudget.conflicts.find((c) => c.id === personaCf.candidateId).status, "pending");
  // 合法裁决应正常落盘并解除冻结
  const okResolve = await callRpc(handler, "resolveConflict", {
    scopeId: "alpha",
    candidateId: personaCf.candidateId,
    resolution: "manual-merge",
    expectedRev: personaSnap.revision,
    manualBody: "# alpha\n\nMERGED-OK\n",
  });
  assert.equal(okResolve.isError, undefined, JSON.stringify(okResolve.structuredContent));
  assert.equal(okResolve.structuredContent.snapshot.personas.find((p) => p.id === "alpha").frozen, false);

  // #9 保存专题保留多分组并去重
  await callRpc(handler, "createGroup", { scopeId: "alpha", key: "first", title: "第一组" });
  await callRpc(handler, "createGroup", { scopeId: "alpha", key: "second", title: "第二组" });
  const multiCreated = await callRpc(handler, "createTopic", {
    scopeId: "alpha",
    key: "multi-grp",
    title: "多分组专题",
    summary: "测试保留附加分组",
    group: ["first", "second"],
    content: "body-v1",
  });
  const multiRev = multiCreated.structuredContent.snapshot.topics.find((x) => x.key === "multi-grp").revision;
  const saveMulti = await callRpc(handler, "saveTopic", {
    scopeId: "alpha",
    key: "multi-grp",
    group: ["first", "second", "first"],
    content: "body-v2",
    expectedRevision: multiRev,
  });
  assert.equal(saveMulti.isError, undefined);
  assert.deepEqual(
    saveMulti.structuredContent.snapshot.topics.find((x) => x.key === "multi-grp").group,
    ["first", "second"],
  );

  // #10 设置页修改 defaultPersona 同步到 bindingStore，无目录新会话立即生效
  await callRpc(handler, "updateSharing", {
    action: "toggle-grant",
    personaId: "beta",
    granted: true,
    hosts: ["antigravity"],
  });
  const setDefaultBeta = await callRpc(handler, "saveSettings", { defaultPersona: "beta" });
  assert.equal(setDefaultBeta.isError, undefined);
  assert.equal(setDefaultBeta.structuredContent.snapshot.settings.defaultPersona, "beta");
  assert.equal(setDefaultBeta.structuredContent.snapshot.sharing.globalDefault, "beta");
  const hookAfterDefault = await createHookRuntimeFromEnv(env);
  const blankBound = await hookAfterDefault.handleSessionStart({
    hookEventName: "SessionStart",
    conversationId: "conv-blank-beta",
    rootConversationId: "conv-blank-beta",
    workspacePaths: [],
  });
  assert.equal(blankBound.decision, "bound");
  assert.match(blankBound.hookResult?.injectSteps?.[0]?.systemMessage?.systemMessage ?? "", /PRIVATE-BETA-SECRET/);

  // #7 只读模式拦截全部写库动作，同时允许通过 saveSettings 切回 controlled
  const roRes = await callRpc(handler, "saveSettings", { writeMode: "read-only" });
  assert.equal(roRes.isError, undefined);
  const blockedCore = await callRpc(handler, "saveCore", { scopeId: "alpha", content: "illegal-ro" });
  assert.equal(blockedCore.isError, true);
  assert.equal(blockedCore.structuredContent.error.code, "READ_ONLY");
  const blockedSharing = await callRpc(handler, "updateSharing", { action: "toggle-grant", personaId: "alpha", granted: false });
  assert.equal(blockedSharing.isError, true);
  assert.equal(blockedSharing.structuredContent.error.code, "READ_ONLY");
  const backCtrl = await callRpc(handler, "saveSettings", { writeMode: "controlled" });
  assert.equal(backCtrl.isError, undefined);
  assert.equal(backCtrl.structuredContent.snapshot.settings.writeMode, "controlled");

  // #8 0.6 复制升级：默认不共享未勾选旧卡，显式勾选时仅共享选定卡片
  const legacyRoot = path.join(base, "legacy-two");
  for (const id of ["business", "personal"]) {
    await mkdir(path.join(legacyRoot, "persona"), { recursive: true });
    await mkdir(path.join(legacyRoot, "scopes", id, "topics"), { recursive: true });
    await writeFile(path.join(legacyRoot, "persona", `${id}.md`), `# ${id}\n`, "utf8");
    await writeFile(path.join(legacyRoot, "scopes", id, "core.md"), `# core ${id}\n`, "utf8");
  }
  const upDefault = await callRpc(handler, "upgradeCopy", {
    sourceRoot: legacyRoot,
    targetRoot: path.join(base, "upgraded-none"),
  });
  assert.equal(upDefault.isError, undefined);
  for (const sp of upDefault.structuredContent.snapshot.sharing.personas) {
    assert.deepEqual(sp.hosts, ["dsh"], "未勾选卡片不得自动授权 antigravity");
  }
  assert.equal(upDefault.structuredContent.snapshot.sharing.globalDefault, null);

  const upSelected = await callRpc(handler, "upgradeCopy", {
    sourceRoot: legacyRoot,
    targetRoot: path.join(base, "upgraded-one"),
    sharedPersonas: ["personal"],
    defaultPersona: "personal",
  });
  assert.equal(upSelected.isError, undefined);
  assert.deepEqual(
    upSelected.structuredContent.snapshot.sharing.personas.find((p) => p.personaId === "personal").hosts,
    ["antigravity", "dsh"],
  );
  assert.deepEqual(
    upSelected.structuredContent.snapshot.sharing.personas.find((p) => p.personaId === "business").hosts,
    ["dsh"],
  );
  assert.equal(upSelected.structuredContent.snapshot.sharing.globalDefault, "personal");
});

test("panel.html CSP 约束、脚本文法与启动回执/多分组静态断言", async () => {
  const html = await readFile(path.join(AG_DIR, "panel.html"), "utf8");
  // 严格禁止危险 DOM 写入、动态求值、Web Storage 与外链
  assert.equal(/\binnerHTML\b|\bouterHTML\b/.test(html), false, "panel.html 禁止使用 innerHTML/outerHTML");
  assert.equal(/\beval\s*\(|new\s+Function\s*\(/.test(html), false, "panel.html 禁止使用 eval/new Function");
  assert.equal(/\blocalStorage\b|\bsessionStorage\b/.test(html), false, "panel.html 禁止使用 localStorage/sessionStorage");
  const urls = html.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  assert.deepEqual(
    urls.filter((u) => u !== "http://www.w3.org/2000/svg"),
    [],
    "panel.html 禁止引入外链资源",
  );

  // 提取内联脚本并校验语法合法
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "panel.html 必须包含内联脚本");
  new vm.Script(match[1], { filename: "panel.html" });

  // 验证关键修复点存在于 panel.html
  assert.match(html, /extraGroups/);
  assert.match(html, /revokedWorkspaces/);
  assert.match(html, /canEditLibrary/);
  assert.match(html, /legacyPersonas/);
  assert.match(html, /isFullSnapshot/);
  assert.match(html, /changedSinceConflict/);
  assert.match(html, /expectedLibraryId/);
  assert.match(html, /syncSettingsDependentUi/);
  assert.match(html, /切换记忆库目录后将自动读取目标库自身默认人设/);
  assert.match(html, /仅未打开文件夹的对话使用全局默认人设/);
  assert.match(html, /canRejectBoth/);
  assert.match(html, /populateTopicsGrid/);
  assert.match(html, /no-recall-rounds/);
  assert.match(html, /matched-not-delivered/);
  assert.match(html, /below-threshold/);
  assert.match(html, /evidence-truncated/);
  assert.match(html, /not-scored/);
  assert.match(html, /err\.code === "LIBRARY_CHANGED"/);
  assert.match(html, /guardOriginLibrary/);
  assert.match(html, /guardScopedDraft/);
  assert.match(html, /scopeBucketKey/);
  assert.match(html, /ensureScopeDrafts/);
  assert.match(html, /scopedDrafts/);
  assert.match(html, /personaDrafts/);
  assert.match(html, /originScopeId/);
  assert.match(html, /baseRevision/);
  assert.match(html, /syncDraftsWithSnapshot/);
  assert.match(html, /newPersonaOriginLib/);
  assert.match(html, /host:\s*hostName/);
  assert.match(html, /hasValidSparkRev/);
});

test("0.7 三轮复审回归（Q1/Q4）：跨面板与同后端切库拦截 LIBRARY_CHANGED、同库正常写、AG 漂移裁决重试幂等", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-round3-ag-"));
  t.after(() => rm(base, RM_OPTS));

  const sharedEnv = {
    PLUGIN_DATA: base,
    SHIORI_AG_CONFIG: path.join(base, "shared-conf.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "shared-state"),
  };
  const libA = path.join(base, "lib-a");
  const libB = path.join(base, "lib-b");
  const envInitB = {
    PLUGIN_DATA: path.join(base, "init-b"),
    SHIORI_AG_CONFIG: path.join(base, "b.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "state-b"),
  };

  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const { createConflictStore } = await import("../../src/storage/conflict-store.mjs");
  const panel1 = createAppBackend({ env: sharedEnv });
  const initA = await panel1.handleAction("initLibrary", { dataRoot: libA, defaultPersona: "alpha", writeMode: "controlled" });
  const initB = await createAppBackend({ env: envInitB }).handleAction("initLibrary", { dataRoot: libB, defaultPersona: "alpha", writeMode: "controlled" });
  assert.notEqual(initA.snapshot.libraryId, initB.snapshot.libraryId);

  // 第二个共享配置面板切到 B
  const panel2 = createAppBackend({ env: sharedEnv });
  const sw = await panel2.handleAction("saveSettings", { dataRoot: libB, writeMode: "controlled" });
  assert.equal(sw.snapshot.libraryId, initB.snapshot.libraryId);

  // Q1：panel1（无论带 A 的 expectedLibraryId 还是旧客户端不带）都不能改写 B 的正文、专题、授权或设置
  const revA = initA.snapshot.personas.find((p) => p.id === "alpha").revision;
  await assert.rejects(
    panel1.handleAction("savePersona", { personaId: "alpha", content: "for-A", expectedRevision: revA, expectedLibraryId: initA.snapshot.libraryId }),
    { code: "LIBRARY_CHANGED" },
  );
  await assert.rejects(
    panel1.handleAction("createTopic", { scopeId: "alpha", key: "from-a", title: "from-a", summary: "s", content: "c" }),
    { code: "LIBRARY_CHANGED" },
  );
  await assert.rejects(
    panel1.handleAction("updateSharing", { action: "toggle-grant", personaId: "alpha", granted: false, expectedLibraryId: initA.snapshot.libraryId }),
    { code: "LIBRARY_CHANGED" },
  );
  await assert.rejects(
    panel1.handleAction("saveSettings", { writeMode: "read-only", expectedLibraryId: initA.snapshot.libraryId }),
    { code: "LIBRARY_CHANGED" },
  );
  // 同后端单实例上携带过期 expectedLibraryId 同样被拒
  await assert.rejects(
    panel2.handleAction("savePersona", { personaId: "alpha", content: "stale-tab", expectedRevision: revA, expectedLibraryId: initA.snapshot.libraryId }),
    { code: "LIBRARY_CHANGED" },
  );
  // 正确携带当前 B 的 expectedLibraryId 可正常保存（证明非全拒过测）
  const okSave = await panel2.handleAction("savePersona", {
    personaId: "alpha", content: "valid-for-B", expectedRevision: initB.snapshot.personas.find((p) => p.id === "alpha").revision,
    expectedLibraryId: initB.snapshot.libraryId,
  });
  assert.equal(okSave.ok, true);
  assert.equal(okSave.snapshot.personas.find((p) => p.id === "alpha").content, "valid-for-B");

  // Q4（AG 侧）：漂移到 C 后手工合并，相同 operationId 原样重试幂等成功，异正文抛 OPERATION_CONFLICT
  const allow = () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true });
  const csB = createConflictStore({ dataRoot: libB, authorize: allow, verifyAdmin: allow });
  const coreInitBRev = (await panel2.handleAction("getSnapshot", { scopeId: "alpha" })).core.revision;
  const coreA = (await panel2.handleAction("saveCore", { scopeId: "alpha", content: "A", expectedRevision: coreInitBRev, expectedLibraryId: initB.snapshot.libraryId })).snapshot.core;
  const cand = await csB.recordCandidate({
    scopeId: "alpha", operationId: "ag-q4-cand", actor: "dsh",
    kind: "core", target: "core", base: "base", current: "A", proposed: "B",
    currentRevision: coreA.revision, reason: "concurrent",
  });
  await panel2.handleAction("saveCore", { scopeId: "alpha", content: "C", expectedRevision: coreA.revision, expectedLibraryId: initB.snapshot.libraryId });
  const snapC = await panel2.handleAction("getSnapshot", { scopeId: "alpha" });
  const revC = snapC.conflicts.find((c) => c.id === cand.candidateId).currentRevision;
  const agArgs = {
    scopeId: "alpha", candidateId: cand.candidateId, resolution: "manual-merge",
    expectedRev: revC, manualBody: "ag-merged", operationId: "ag-q4-op", expectedLibraryId: initB.snapshot.libraryId,
  };
  const r1 = await panel2.handleAction("resolveConflict", agArgs);
  assert.equal(r1.result.status, "resolved");
  const r2 = await panel2.handleAction("resolveConflict", agArgs);
  assert.equal(r2.result.status, "resolved");
  await assert.rejects(
    panel2.handleAction("resolveConflict", { ...agArgs, manualBody: "changed" }),
    { code: "OPERATION_CONFLICT" },
  );
});

test("0.7 二轮复审回归（R4/R5）：切库只读与可写均保目标库默认卡、同库只读禁改默认卡、冲突漂移 C→D 与复核结案", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-recheck-ag-"));
  t.after(() => rm(base, RM_OPTS));

  const envA = {
    PLUGIN_DATA: path.join(base, "pd-a"),
    SHIORI_AG_CONFIG: path.join(base, "conf-a.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "state-a"),
  };
  const envB = {
    PLUGIN_DATA: path.join(base, "pd-b"),
    SHIORI_AG_CONFIG: path.join(base, "conf-b.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "state-b"),
  };
  const libA = path.join(base, "lib-a");
  const libB = path.join(base, "lib-b");

  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const { createBindingStore } = await import("../../src/storage/binding-store.mjs");
  const backendA = createAppBackend({ env: envA });
  const backendB = createAppBackend({ env: envB });
  await backendA.handleAction("initLibrary", { dataRoot: libA, defaultPersona: "alpha", writeMode: "controlled" });
  const initB = await backendB.handleAction("initLibrary", { dataRoot: libB, defaultPersona: "beta", writeMode: "controlled" });
  const bStore = createBindingStore({ dataRoot: libB, libraryId: initB.snapshot.libraryId });

  // R4a：从 A 切换到只读 B（携带旧表单 defaultPersona="alpha"）→ B 默认仍为 beta，快照显示 beta
  const swRo = await backendA.handleAction("saveSettings", {
    dataRoot: libB, writeMode: "read-only", defaultPersona: "alpha", l2Enabled: true, toolMode: "standard",
  });
  assert.equal((await bStore.getDefaults("antigravity")).globalDefault, "beta");
  assert.equal(swRo.snapshot.settings.defaultPersona, "beta");

  // R4b：停留在只读 B 上显式改默认卡 → 拒绝 READ_ONLY
  await assert.rejects(
    backendA.handleAction("saveSettings", { writeMode: "read-only", defaultPersona: "alpha" }),
    { code: "READ_ONLY" },
  );
  assert.equal((await bStore.getDefaults("antigravity")).globalDefault, "beta");

  // R4c：切回 A 再以 controlled 切到 B（携带旧表单 defaultPersona="alpha"）→ 仍不改写 B 默认卡
  await backendA.handleAction("saveSettings", { dataRoot: libA, writeMode: "controlled" });
  const swCtrl = await backendA.handleAction("saveSettings", {
    dataRoot: libB, writeMode: "controlled", defaultPersona: "alpha",
  });
  assert.equal((await bStore.getDefaults("antigravity")).globalDefault, "beta");
  assert.equal(swCtrl.snapshot.settings.defaultPersona, "beta");

  // R4d：在可写 B 上把默认卡改成不存在的卡 → 拒绝 NOT_FOUND
  await assert.rejects(
    backendA.handleAction("saveSettings", { defaultPersona: "ghost" }),
    { code: "NOT_FOUND" },
  );
  assert.equal((await bStore.getDefaults("antigravity")).globalDefault, "beta");

  // R5：冲突后写入 C，再写入 D；拿旧版与 C 版本均被拒，刷新拿 D 后手工合并结案且保留原始审计
  const { createConflictStore } = await import("../../src/storage/conflict-store.mjs");
  const allow = () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true });
  const csB = createConflictStore({ dataRoot: libB, authorize: allow, verifyAdmin: allow });
  const coreInitBetaRev = (await backendB.handleAction("getSnapshot", { scopeId: "beta" })).core.revision;
  const coreA = (await backendB.handleAction("saveCore", { scopeId: "beta", content: "A", expectedRevision: coreInitBetaRev })).snapshot.core;
  const cand = await csB.recordCandidate({
    scopeId: "beta", operationId: "r5-cand", actor: "dsh",
    kind: "core", target: "core", base: "init", current: "A", proposed: "B",
    currentRevision: coreA.revision, reason: "concurrent",
  });
  await backendB.handleAction("saveCore", { scopeId: "beta", content: "C", expectedRevision: coreA.revision });
  const snapC = await backendB.handleAction("getSnapshot", { scopeId: "beta" });
  const cfC = snapC.conflicts.find((c) => c.id === cand.candidateId);
  assert.equal(cfC.current, "C");
  assert.equal(cfC.changedSinceConflict, true);
  assert.equal(cfC.originalCurrent, "A");

  // 再写入 D → 拿 C 的修订确认必须继续被拒
  await backendB.handleAction("saveCore", { scopeId: "beta", content: "D", expectedRevision: cfC.currentRevision });
  await assert.rejects(
    backendB.handleAction("resolveConflict", {
      scopeId: "beta", candidateId: cand.candidateId, resolution: "keep-current", expectedRev: cfC.currentRevision,
    }),
    { code: "REVISION_CONFLICT" },
  );

  // 刷新拿 D 后手工合并结案，并确认原始审计字段 A 未丢失
  const snapD = await backendB.handleAction("getSnapshot", { scopeId: "beta" });
  const cfD = snapD.conflicts.find((c) => c.id === cand.candidateId);
  assert.equal(cfD.current, "D");
  const done = await backendB.handleAction("resolveConflict", {
    scopeId: "beta", candidateId: cand.candidateId, resolution: "manual-merge",
    expectedRev: cfD.currentRevision, manualBody: "D+B-merged",
  });
  assert.equal(done.snapshot.core.body, "D+B-merged");
  const audit = await csB.readCandidateDetail({ scopeId: "beta", candidateId: cand.candidateId, access: allow() });
  assert.equal(audit.current, "A");
  assert.equal(audit.currentRevision, coreA.revision);
});

test("0.7 四轮复审回归（F3a/F4b/F5/F7）：纯本地库首次共享保 DSH 基线、reject-both 语义错误、严格 CAS 与预算可配", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-round4-ag-"));
  t.after(() => rm(base, RM_OPTS));

  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const { createBindingStore } = await import("../../src/storage/binding-store.mjs");
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");

  // 1) F3a：纯本地多卡 0.7 库（无 .shiori-binding/grants.json）首次在 AG 开启单卡授权
  const localRoot1 = path.join(base, "pure-local-1");
  await mkdir(path.join(localRoot1, "persona"), { recursive: true });
  await mkdir(path.join(localRoot1, "scopes", "alpha", "topics"), { recursive: true });
  await mkdir(path.join(localRoot1, "scopes", "personal", "topics"), { recursive: true });
  await writeFile(path.join(localRoot1, ".shiori-library.json"), JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z",
  }, null, 2), "utf8");
  await writeFile(path.join(localRoot1, "persona", "alpha.md"), "# alpha\n", "utf8");
  await writeFile(path.join(localRoot1, "persona", "personal.md"), "# personal\n", "utf8");
  await writeFile(path.join(localRoot1, "scopes", "alpha", "core.md"), "# alpha core\n", "utf8");
  await writeFile(path.join(localRoot1, "scopes", "personal", "core.md"), "# personal core\n", "utf8");

  const ag1 = createAppBackend({
    env: {
      PLUGIN_DATA: path.join(base, "pd1"),
      SHIORI_DATA_ROOT: localRoot1,
      SHIORI_WRITE_MODE: "controlled",
      SHIORI_AG_CONFIG: path.join(base, "ag1.json"),
      SHIORI_AG_STATE_DIR: path.join(base, "st1"),
    },
  });
  const snapLocal1 = await ag1.handleAction("getSnapshot", {});
  const spAlpha0 = snapLocal1.sharing.personas.find((p) => p.personaId === "alpha");
  const spPersonal0 = snapLocal1.sharing.personas.find((p) => p.personaId === "personal");
  assert.equal(spAlpha0.dsh, true);
  assert.equal(spAlpha0.antigravity, false);
  assert.deepEqual(spAlpha0.hosts, ["dsh"]);
  assert.equal(spPersonal0.dsh, true);

  await ag1.handleAction("updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    granted: true,
    hosts: ["antigravity"],
    expectedLibraryId: snapLocal1.libraryId,
  });
  const libId1 = await computeLibraryId(localRoot1);
  const store1 = createBindingStore({ dataRoot: localRoot1, libraryId: libId1 });
  const grantAlpha1 = await store1.getGrant("alpha");
  const grantPersonal1 = await store1.getGrant("personal");
  assert.deepEqual([...grantAlpha1.hosts].sort(), ["antigravity", "dsh"]);
  assert.deepEqual(grantPersonal1.hosts, ["dsh"]);

  // 2) F3a 补充：纯本地多卡 0.7 库首次从 AG 新建人设卡时，既有本地卡同样保留 DSH 基线
  const localRoot2 = path.join(base, "pure-local-2");
  await mkdir(path.join(localRoot2, "persona"), { recursive: true });
  await mkdir(path.join(localRoot2, "scopes", "alpha", "topics"), { recursive: true });
  await writeFile(path.join(localRoot2, ".shiori-library.json"), JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z",
  }, null, 2), "utf8");
  await writeFile(path.join(localRoot2, "persona", "alpha.md"), "# alpha\n", "utf8");
  await writeFile(path.join(localRoot2, "scopes", "alpha", "core.md"), "# alpha core\n", "utf8");

  const ag2 = createAppBackend({
    env: {
      PLUGIN_DATA: path.join(base, "pd2"),
      SHIORI_DATA_ROOT: localRoot2,
      SHIORI_WRITE_MODE: "controlled",
      SHIORI_AG_CONFIG: path.join(base, "ag2.json"),
      SHIORI_AG_STATE_DIR: path.join(base, "st2"),
    },
  });
  const snapLocal2 = await ag2.handleAction("getSnapshot", {});
  await ag2.handleAction("createPersona", {
    personaId: "gamma",
    content: "# gamma\n",
    expectedLibraryId: snapLocal2.libraryId,
  });
  const store2 = createBindingStore({ dataRoot: localRoot2, libraryId: await computeLibraryId(localRoot2) });
  assert.deepEqual((await store2.getGrant("alpha")).hosts, ["dsh"]);
  assert.deepEqual((await store2.getGrant("gamma")).hosts, ["antigravity"]);

  // 3) F4b：无基准冲突投影 canRejectBoth=false，且提交 reject-both 返回 UNSUPPORTED（非 REVISION_CONFLICT）
  const allow = () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true });
  const cs1 = createConflictStore({ dataRoot: localRoot1, authorize: allow, verifyAdmin: allow });
  const coreNow = (await ag1.handleAction("getSnapshot", { scopeId: "alpha" })).core;
  const noBase = await cs1.recordCandidate({
    scopeId: "alpha",
    operationId: "r4-nobase",
    actor: "dsh",
    kind: "core",
    target: "core",
    base: null,
    current: coreNow.body,
    proposed: "并发新建核心",
    currentRevision: coreNow.revision,
    reason: "missing-base",
  });
  const snapCf = await ag1.handleAction("getSnapshot", { scopeId: "alpha" });
  const cfItem = snapCf.conflicts.find((c) => c.id === noBase.candidateId);
  assert.equal(cfItem.canRejectBoth, false);
  assert.equal(cfItem.rejectBothResult, null);
  assert.equal(cfItem.rejectBothReason, "missing-base");
  await assert.rejects(
    ag1.handleAction("resolveConflict", {
      scopeId: "alpha",
      candidateId: noBase.candidateId,
      resolution: "reject-both",
      expectedRev: coreNow.revision,
      expectedLibraryId: snapCf.libraryId,
    }),
    { code: "UNSUPPORTED" },
  );

  // 4) F5：savePersona / saveCore / saveTopic 非法 expectedRevision 报 INVALID_INPUT，已有文件传 null 报 REVISION_CONFLICT
  const snapBeforeCas = await ag1.handleAction("getSnapshot", { scopeId: "alpha" });
  await assert.rejects(
    ag1.handleAction("savePersona", { personaId: "alpha", content: "bad", expectedRevision: "not-hex", expectedLibraryId: snapBeforeCas.libraryId }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    ag1.handleAction("savePersona", { personaId: "alpha", content: "bad", expectedRevision: null, expectedLibraryId: snapBeforeCas.libraryId }),
    { code: "REVISION_CONFLICT" },
  );
  await assert.rejects(
    ag1.handleAction("saveCore", { scopeId: "alpha", content: "bad", expectedRevision: "bad-rev", expectedLibraryId: snapBeforeCas.libraryId }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    ag1.handleAction("saveCore", { scopeId: "alpha", content: "bad", expectedRevision: null, expectedLibraryId: snapBeforeCas.libraryId }),
    { code: "REVISION_CONFLICT" },
  );
  await ag1.handleAction("createTopic", {
    scopeId: "alpha", key: "cas-check", title: "CAS", summary: "s", content: "v1", expectedLibraryId: snapBeforeCas.libraryId,
  });
  await assert.rejects(
    ag1.handleAction("saveTopic", { scopeId: "alpha", key: "cas-check", content: "bad", expectedRevision: "bad-rev", expectedLibraryId: snapBeforeCas.libraryId }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    ag1.handleAction("saveTopic", { scopeId: "alpha", key: "cas-check", content: "bad", expectedRevision: null, expectedLibraryId: snapBeforeCas.libraryId }),
    { code: "REVISION_CONFLICT" },
  );

  // 5) F7 跨端人设容量：默认 12000 拒绝 13000 字，配置 personaMaxChars=20000 后放行
  const snapCap0 = await ag1.handleAction("getSnapshot", { scopeId: "alpha" });
  assert.equal(snapCap0.occupancy.personaCap, 12000);
  const alphaRev0 = snapCap0.personas.find((p) => p.id === "alpha").revision;
  await assert.rejects(
    ag1.handleAction("savePersona", {
      personaId: "alpha",
      content: "长".repeat(13000),
      expectedRevision: alphaRev0,
      expectedLibraryId: snapCap0.libraryId,
    }),
    (err) => err?.code === "INVALID_INPUT" && /persona\.maxChars/.test(err.message),
  );
  const raised = await ag1.handleAction("saveSettings", {
    personaMaxChars: 20000,
    expectedLibraryId: snapCap0.libraryId,
  });
  assert.equal(raised.snapshot.occupancy.personaCap, 20000);
  const savedLong = await ag1.handleAction("savePersona", {
    personaId: "alpha",
    content: "长".repeat(13000),
    expectedRevision: alphaRev0,
    expectedLibraryId: snapCap0.libraryId,
  });
  assert.equal(savedLong.ok, true);
  assert.equal(savedLong.snapshot.personas.find((p) => p.id === "alpha").chars, 13000);
});

test("0.7 五轮复审回归（G1/G2/G3）：缺失修订号拒写、单宿主增量授权防复活与跨库草稿全表单隔离", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-round5-ag-"));
  t.after(() => rm(base, RM_OPTS));

  const dataRootA = path.join(base, "lib-a");
  const dataRootB = path.join(base, "lib-b");
  const wsA = path.join(base, "ws-a");
  const wsSub = path.join(wsA, "sub-revoked");
  await mkdir(wsSub, { recursive: true });

  const envA = {
    PLUGIN_DATA: path.join(base, "pd-a"),
    SHIORI_AG_CONFIG: path.join(base, "ag-a.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "state-a"),
  };
  const envB = {
    PLUGIN_DATA: path.join(base, "pd-b"),
    SHIORI_AG_CONFIG: path.join(base, "ag-b.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "state-b"),
  };

  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const backendA = createAppBackend({ env: envA });
  const initA = await backendA.handleAction("initLibrary", {
    dataRoot: dataRootA,
    defaultPersona: "alpha",
    writeMode: "controlled",
    workspacePaths: [wsA],
  });
  const libA = initA.snapshot.libraryId;

  // 1) G1：savePersona / saveCore / saveTopic / archiveTopic / updateSpark 省略 expectedRevision 一律报 INVALID_INPUT 且磁盘正文不变
  await backendA.handleAction("createTopic", {
    scopeId: "alpha",
    key: "g1-note",
    title: "G1 专题",
    summary: "校验必填版本号",
    content: "topic-v1",
    expectedLibraryId: libA,
  });
  const sparkSaved = await backendA.handleAction("saveSpark", {
    scopeId: "alpha",
    title: "G1 闪回",
    content: "spark-v1",
    triggers: ["g1"],
    expectedLibraryId: libA,
  });
  const sparkId = sparkSaved.spark.id;

  const snapV1 = await backendA.handleAction("getSnapshot", { scopeId: "alpha" });
  await backendA.handleAction("savePersona", {
    personaId: "alpha",
    content: "persona-v2",
    expectedRevision: snapV1.personas.find((p) => p.id === "alpha").revision,
    expectedLibraryId: libA,
  });
  await backendA.handleAction("saveCore", {
    scopeId: "alpha",
    content: "core-v2",
    expectedRevision: snapV1.core.revision,
    expectedLibraryId: libA,
  });
  await backendA.handleAction("saveTopic", {
    scopeId: "alpha",
    key: "g1-note",
    content: "topic-v2",
    expectedRevision: snapV1.topics.find((x) => x.key === "g1-note").revision,
    expectedLibraryId: libA,
  });
  await backendA.handleAction("updateSpark", {
    scopeId: "alpha",
    id: sparkId,
    patch: { content: "spark-v2" },
    expectedRevision: 1,
    expectedLibraryId: libA,
  });

  await assert.rejects(
    backendA.handleAction("savePersona", { personaId: "alpha", content: "stale-overwrite", expectedLibraryId: libA }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    backendA.handleAction("saveCore", { scopeId: "alpha", content: "stale-overwrite", expectedLibraryId: libA }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    backendA.handleAction("saveTopic", { scopeId: "alpha", key: "g1-note", content: "stale-overwrite", expectedLibraryId: libA }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    backendA.handleAction("archiveTopic", { scopeId: "alpha", key: "g1-note", archive: true, expectedLibraryId: libA }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    backendA.handleAction("updateSpark", { scopeId: "alpha", id: sparkId, patch: { content: "stale-overwrite" }, expectedLibraryId: libA }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    backendA.handleAction("updateSpark", { scopeId: "alpha", id: sparkId, patch: { content: "stale-overwrite" }, expectedRevision: "2", expectedLibraryId: libA }),
    { code: "INVALID_INPUT" },
  );

  const snapAfterG1 = await backendA.handleAction("getSnapshot", { scopeId: "alpha" });
  assert.equal(snapAfterG1.personas.find((p) => p.id === "alpha").content, "persona-v2");
  assert.equal(snapAfterG1.core.body, "core-v2");
  assert.equal(snapAfterG1.topics.find((x) => x.key === "g1-note").body, "topic-v2");
  assert.equal(snapAfterG1.topics.find((x) => x.key === "g1-note").archived, false);
  assert.equal(snapAfterG1.sparks.find((x) => x.id === sparkId).content, "spark-v2");

  // 2) G2：单宿主增量切换不复活已被另一端撤销的宿主、保留工作区白名单/撤销列表，且 expectedEpoch 过期时拒绝
  const bsA = createBindingStore({ dataRoot: dataRootA, libraryId: libA });
  await bsA.setGrant({ personaId: "alpha", granted: true, hosts: ["antigravity", "dsh"], workspaces: [wsA], actorId: "admin" });
  await bsA.revokeGrant({ personaId: "alpha", workspacePath: wsSub, actorId: "admin" });
  const epochBefore = (await bsA.getGrant("alpha")).epoch;

  // DSH 侧撤销 antigravity，此时仅剩 dsh
  await bsA.revokeGrant({ personaId: "alpha", host: "antigravity", actorId: "dsh" });
  assert.deepEqual((await bsA.getGrant("alpha")).hosts, ["dsh"]);

  // 携带过期 expectedEpoch 时拒绝
  await assert.rejects(
    backendA.handleAction("updateSharing", {
      action: "toggle-grant",
      personaId: "alpha",
      host: "dsh",
      granted: false,
      expectedEpoch: epochBefore,
      expectedLibraryId: libA,
    }),
    { code: "REVISION_CONFLICT" },
  );

  // 旧 AG 面板仅关闭 dsh（单宿主增量）：结果必须为 granted=false, hosts=[]，绝不复活 antigravity，且保留 workspaces/revokedWorkspaces
  await backendA.handleAction("updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    host: "dsh",
    granted: false,
    expectedLibraryId: libA,
  });
  const afterCloseDsh = await bsA.getGrant("alpha");
  assert.equal(afterCloseDsh.granted, false);
  assert.deepEqual(afterCloseDsh.hosts, []);
  assert.equal(afterCloseDsh.workspaces.length, 1);
  assert.equal(afterCloseDsh.revokedWorkspaces.length, 1);

  // 反向：仅开启 antigravity 不得复活 dsh，且工作区限制保持不变
  await backendA.handleAction("updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    host: "antigravity",
    granted: true,
    expectedLibraryId: libA,
  });
  const afterEnableAg = await bsA.getGrant("alpha");
  assert.equal(afterEnableAg.granted, true);
  assert.deepEqual(afterEnableAg.hosts, ["antigravity"]);
  assert.equal(afterEnableAg.workspaces.length, 1);
  assert.equal(afterEnableAg.revokedWorkspaces.length, 1);

  // 整卡撤销后仅开启 dsh 不得复活 antigravity
  await backendA.handleAction("updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    granted: false,
    expectedLibraryId: libA,
  });
  await backendA.handleAction("updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    host: "dsh",
    granted: true,
    expectedLibraryId: libA,
  });
  const afterReenableDsh = await bsA.getGrant("alpha");
  assert.equal(afterReenableDsh.granted, true);
  assert.deepEqual(afterReenableDsh.hosts, ["dsh"]);

  // 3) G3（Chrome 真实渲染验证）：跨库刷新后新建专题、新建分组、新建人设、新建闪回草稿全部隔离，不会标上 B 库 ID 写入 B 库
  const chrome = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
  if (await exists(chrome)) {
    const snapA = await backendA.handleAction("getSnapshot", { scopeId: "alpha" });
    const initB = await createAppBackend({ env: envB }).handleAction("initLibrary", {
      dataRoot: dataRootB,
      defaultPersona: "alpha",
      writeMode: "controlled",
    });
    const snapB = initB.snapshot;
    assert.notEqual(snapA.libraryId, snapB.libraryId);

    const html = await readFile(path.join(AG_DIR, "panel.html"), "utf8");
    async function runCrossLibScenario(scenario) {
      const pageFile = path.join(base, `g3-${scenario}.html`);
      function host(a, b, sc, panelHtml) {
        const frame = document.querySelector("iframe");
        const out = document.querySelector("pre");
        const log = [];
        function record(ev) { log.push(ev); out.textContent = JSON.stringify(log); }
        let reads = 0;
        window.addEventListener("message", (ev) => {
          const { id, method, params } = ev.data || {};
          if (!id) return;
          if (method === "tools/call") {
            const q = params.arguments;
            record(q);
            if (q.action !== "getSnapshot") return;
            reads += 1;
          }
          frame.contentWindow.postMessage({
            jsonrpc: "2.0",
            id,
            result: method === "ui/initialize" ? {} : { structuredContent: reads === 1 ? a : b },
          }, "*");
          if (method !== "tools/call") return;
          setTimeout(() => {
            try {
              const doc = frame.contentDocument;
              const btn = (s) => [...doc.querySelectorAll("button")].find((x) => x.textContent.trim() === s);
              const input = (sel, text) => {
                const e = doc.querySelector(sel);
                e.value = text;
                e.dispatchEvent(new frame.contentWindow.Event("input"));
              };
              if (reads === 1) {
                if (sc === "topic") {
                  btn("专题记忆").click();
                  btn("新建专题").click();
                  input('input[placeholder="如 writing-style"]', "draft-a");
                  input('input[placeholder="简洁清晰的标题"]', "A-title");
                  input('input[placeholder^="帮助助手"]', "A-summary");
                  input('textarea[rows="6"]', "private-A-topic");
                } else if (sc === "group") {
                  btn("专题记忆").click();
                  btn("新建分组").click();
                  const inputs = [...doc.querySelectorAll(".si-paper input[type='text']")];
                  input(".si-paper input[type='text']", "grp-a");
                  if (inputs[1]) { inputs[1].value = "Group A"; inputs[1].dispatchEvent(new frame.contentWindow.Event("input")); }
                } else if (sc === "persona") {
                  btn("人设卡").click();
                  btn("新建人设卡").click();
                  input('input[placeholder="请输入新的人设卡名称"]', "persona-a");
                  input('textarea[rows="5"]', "private-A-persona");
                } else if (sc === "spark") {
                  btn("闪回图谱").click();
                  btn("新建闪回").click();
                  input('input[placeholder="例如：咖啡偏好"]', "spark-a");
                  input('textarea[rows="4"]', "private-A-spark");
                }
                doc.querySelector('button[title="刷新数据"]').click();
              } else {
                const submitLabel = sc === "topic" ? "保存新专题" : (sc === "group" ? "创建分组" : (sc === "persona" ? "创建人设卡" : "保存卡片"));
                const submitBtn = btn(submitLabel);
                record({ afterRefresh: true, submitPresent: Boolean(submitBtn) });
                submitBtn?.click();
              }
            } catch (e) {
              record({ err: e.message });
            }
          }, 120);
        });
        frame.srcdoc = panelHtml;
      }
      await writeFile(
        pageFile,
        `<!doctype html><meta charset="utf-8"><pre></pre><iframe width="1280" height="900"></iframe><script>(${host.toString()})(${JSON.stringify(snapA)},${JSON.stringify(snapB)},${JSON.stringify(scenario)},decodeURIComponent(escape(atob("${Buffer.from(html).toString("base64")}"))))</script>`,
        "utf8",
      );
      const dom = execFileSync(chrome, [
        "--headless", "--no-first-run", "--no-default-browser-check",
        "--disable-background-networking", "--disable-sync", "--disable-extensions",
        "--disable-component-update",
        `--user-data-dir=${path.join(base, `profile-${scenario}`)}`,
        "--virtual-time-budget=4500",
        "--dump-dom",
        pathToFileURL(pageFile).href,
      ], { encoding: "utf8", windowsHide: true, timeout: 25000, maxBuffer: 4000000, stdio: ["ignore", "pipe", "ignore"] });
      const log = JSON.parse(dom.match(/<pre>(.*?)<\/pre>/s)[1]);
      assert.equal(log[0].action, "getSnapshot");
      assert.ok(!log.some((x) => x.err), JSON.stringify(log));
      const after = log.find((x) => x.afterRefresh);
      assert.ok(after, JSON.stringify(log));
      assert.equal(after.submitPresent, false, `跨库刷新后 ${scenario} 创建表单必须已关闭并隔离`);
      assert.equal(
        log.some((x) => ["createTopic", "createGroup", "createPersona", "saveSpark"].includes(x.action)),
        false,
        `跨库刷新后 ${scenario} 不得向 B 库发起写请求`,
      );
    }

    for (const sc of ["topic", "group", "persona", "spark"]) {
      await runCrossLibScenario(sc);
    }
  }
});

test("0.7 六轮复审回归（H1 + 约束四）：同库切人设三类表单双顺序防串卡 + 往返切回恢复原草稿", async (t) => {
  const chrome = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
  if (!(await exists(chrome))) {
    t.skip("未检测到本机 Chrome，跳过真实浏览器回归");
    return;
  }

  const base = await mkdtemp(path.join(tmpdir(), "shiori07-round6-h1-"));
  t.after(() => rm(base, RM_OPTS));

  const dataRoot = path.join(base, "lib");
  const env = {
    PLUGIN_DATA: path.join(base, "pd"),
    SHIORI_AG_CONFIG: path.join(base, "ag.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "state"),
  };
  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const backend = createAppBackend({ env });
  const init = await backend.handleAction("initLibrary", {
    dataRoot,
    defaultPersona: "alpha",
    writeMode: "controlled",
  });
  const libraryId = init.snapshot.libraryId;
  await backend.handleAction("createPersona", {
    personaId: "beta",
    content: "# beta\n",
    expectedLibraryId: libraryId,
  });

  const snapAlpha = await backend.handleAction("getSnapshot", { scopeId: "alpha" });
  const snapBeta = await backend.handleAction("getSnapshot", { scopeId: "beta" });
  for (const snap of [snapAlpha, snapBeta]) {
    snap.sharing.workspaceDefaults = ["alpha", "beta"].map(personaId => ({
      host: "antigravity", workspacePath: path.join(base, "workspace-" + personaId), personaId,
    }));
  }
  const html = await readFile(path.join(AG_DIR, "panel.html"), "utf8");

  async function runSwitchScenario(kind, hide) {
    const pageFile = path.join(base, `h1-${kind}-${hide ? "hide" : "open"}.html`);
    function host(a, b, hideFlag, scKind, panelHtml) {
      const frame = document.querySelector("iframe");
      const out = document.querySelector("pre");
      const log = [];
      function record(ev) { log.push(ev); out.textContent = JSON.stringify(log); }
      let reads = 0;
      window.addEventListener("message", (ev) => {
        const { id, method, params } = ev.data || {};
        if (!id) return;
        if (method === "tools/call") {
          const q = params.arguments;
          record(q);
          if (q.action !== "getSnapshot") return;
          reads += 1;
        }
        frame.contentWindow.postMessage({
          jsonrpc: "2.0",
          id,
          result: method === "ui/initialize" ? {} : { structuredContent: reads === 1 ? a : b },
        }, "*");
        if (method !== "tools/call") return;
        setTimeout(() => {
          try {
            const doc = frame.contentDocument;
            const btn = (s) => [...doc.querySelectorAll("button")].find((x) => x.textContent.trim() === s);
            const input = (sel, text) => {
              const e = doc.querySelector(sel);
              e.value = text;
              e.dispatchEvent(new frame.contentWindow.Event("input"));
            };
            const toggle = scKind === "createTopic" ? "新建专题" : scKind === "saveSpark" ? "新建闪回" : "新建分组";
            const save = scKind === "createTopic" ? "保存新专题" : scKind === "saveSpark" ? "保存卡片" : "创建分组";
            if (reads === 1) {
              btn(scKind === "saveSpark" ? "闪回图谱" : "专题记忆").click();
              btn(toggle).click();
              if (scKind === "createGroup") {
                const paper = [...doc.querySelectorAll("h3")].find((x) => x.textContent === "新建专题分组").parentNode;
                const values = ["draft-a", "A-title", "private-A"];
                paper.querySelectorAll("input").forEach((e, i) => {
                  e.value = values[i];
                  e.dispatchEvent(new frame.contentWindow.Event("input"));
                });
              } else if (scKind === "saveSpark") {
                input('input[placeholder*="咖啡偏好"]', "A-title");
                input('input[placeholder*="手冲"]', "coffee");
                input('textarea[rows="4"]', "private-A");
              } else {
                input('input[placeholder="如 writing-style"]', "draft-a");
                input('input[placeholder="简洁清晰的标题"]', "A-title");
                input('input[placeholder^="帮助助手"]', "A-summary");
                input('textarea[rows="6"]', "private-A");
              }
              if (hideFlag) btn(toggle).click();
              const sel = doc.querySelector("select.si-head-select");
              sel.value = b.sharing.workspaceDefaults[1].workspacePath;
              sel.dispatchEvent(new frame.contentWindow.Event("change"));
            } else {
              if (hideFlag && !doc.querySelector('textarea[rows="6"],textarea[rows="4"]')) btn(toggle)?.click();
              const field = scKind === "createGroup"
                ? [...doc.querySelectorAll("h3")].find((x) => x.textContent === "新建专题分组")?.parentNode.querySelectorAll("input")[2]
                : doc.querySelector(scKind === "saveSpark" ? 'textarea[rows="4"]' : 'textarea[rows="6"]');
              record({ afterRefresh: true, view: doc.querySelector("select.si-head-select").value, body: field?.value });
              if (!hideFlag && field?.value === "private-A") {
                field.value = "typed-in-B";
                field.dispatchEvent(new frame.contentWindow.Event("input"));
              }
              btn(save)?.click();
            }
          } catch (e) {
            record({ err: e.message });
          }
        }, 120);
      });
      frame.srcdoc = panelHtml;
    }
    await writeFile(
      pageFile,
      `<!doctype html><meta charset="utf-8"><pre></pre><iframe width="1280" height="900"></iframe><script>(${host.toString()})(${JSON.stringify(snapAlpha)},${JSON.stringify(snapBeta)},${JSON.stringify(hide)},${JSON.stringify(kind)},decodeURIComponent(escape(atob("${Buffer.from(html).toString("base64")}"))))</script>`,
      "utf8",
    );
    const dom = execFileSync(chrome, [
      "--headless", "--no-first-run", "--no-default-browser-check",
      "--disable-background-networking", "--disable-sync", "--disable-extensions",
      "--disable-component-update",
      `--user-data-dir=${path.join(base, `prof-${kind}-${hide}`)}`,
      "--virtual-time-budget=4500",
      "--dump-dom",
      pathToFileURL(pageFile).href,
    ], { encoding: "utf8", windowsHide: true, timeout: 25000, maxBuffer: 4000000, stdio: ["ignore", "pipe", "ignore"] });
    const log = JSON.parse(dom.match(/<pre>(.*?)<\/pre>/s)[1]);
    assert.ok(!log.some((x) => x.err), JSON.stringify(log));
    const after = log.find((x) => x.afterRefresh);
    assert.equal(after.view, snapBeta.sharing.workspaceDefaults[1].workspacePath);
    if (!hide) {
      assert.equal(after.body, undefined, `${kind} 未折叠切卡后表单必须自动收起`);
    } else {
      assert.equal(after.body, "", `${kind} 折叠切卡再展开后 beta 表单必须为空`);
    }
    const q = log.find((x) => x.action === kind);
    assert.equal(q, undefined, `${kind} (hide=${hide}) 不得误发跨人设写请求`);
  }

  for (const kind of ["createTopic", "createGroup", "saveSpark"]) {
    for (const hide of [false, true]) {
      await runSwitchScenario(kind, hide);
    }
  }

  // 往返验证：alpha 填草稿 -> 切 beta 看到干净表单并填 beta-only -> 切回 alpha 展开验证 private-A 完整恢复并提交到 alpha -> 再切 beta 确认 beta-only 仍在
  async function runRoundTripScenario(kind) {
    const pageFile = path.join(base, `h1-roundtrip-${kind}.html`);
    function host(a, b, scKind, panelHtml) {
      const frame = document.querySelector("iframe");
      const out = document.querySelector("pre");
      const log = [];
      function record(ev) { log.push(ev); out.textContent = JSON.stringify(log); }
      let reads = 0;
      window.addEventListener("message", (ev) => {
        const { id, method, params } = ev.data || {};
        if (!id) return;
        if (method === "tools/call") {
          const q = params.arguments;
          record(q);
          if (q.action === "getSnapshot") {
            reads += 1;
            const targetSnap = q.payload && q.payload.scopeId === "beta" ? b : a;
            frame.contentWindow.postMessage({ jsonrpc: "2.0", id, result: { structuredContent: targetSnap } }, "*");
          } else {
            // 模拟写成功返回原快照，随后切换到 beta 验证 alpha 提交未清空 beta 草稿
            frame.contentWindow.postMessage({ jsonrpc: "2.0", id, result: { structuredContent: { ok: true, snapshot: a } } }, "*");
            setTimeout(() => {
              try {
                const doc = frame.contentDocument;
                const sel = doc.querySelector("select.si-head-select");
                sel.value = b.sharing.workspaceDefaults[1].workspacePath;
                sel.dispatchEvent(new frame.contentWindow.Event("change"));
              } catch (e) {
                record({ err: e.message });
              }
            }, 140);
            return;
          }
        } else {
          frame.contentWindow.postMessage({ jsonrpc: "2.0", id, result: {} }, "*");
          return;
        }
        setTimeout(() => {
          try {
            const doc = frame.contentDocument;
            const btn = (s) => [...doc.querySelectorAll("button")].find((x) => x.textContent.trim() === s);
            const input = (sel, text) => {
              const e = doc.querySelector(sel);
              e.value = text;
              e.dispatchEvent(new frame.contentWindow.Event("input"));
            };
            const toggle = scKind === "createTopic" ? "新建专题" : scKind === "saveSpark" ? "新建闪回" : "新建分组";
            const save = scKind === "createTopic" ? "保存新专题" : scKind === "saveSpark" ? "保存卡片" : "创建分组";
            const readField = () => scKind === "createGroup"
              ? [...doc.querySelectorAll("h3")].find((x) => x.textContent === "新建专题分组")?.parentNode.querySelectorAll("input")[2]
              : doc.querySelector(scKind === "saveSpark" ? 'textarea[rows="4"]' : 'textarea[rows="6"]');
            const switchTo = (sid) => {
              const sel = doc.querySelector("select.si-head-select");
              sel.value = a.sharing.workspaceDefaults.find(row => row.personaId === sid).workspacePath;
              sel.dispatchEvent(new frame.contentWindow.Event("change"));
            };
            if (reads === 1) {
              btn(scKind === "saveSpark" ? "闪回图谱" : "专题记忆").click();
              btn(toggle).click();
              if (scKind === "createGroup") {
                const paper = [...doc.querySelectorAll("h3")].find((x) => x.textContent === "新建专题分组").parentNode;
                const values = ["rt-draft-a", "RT-A", "private-A"];
                paper.querySelectorAll("input").forEach((e, i) => {
                  e.value = values[i];
                  e.dispatchEvent(new frame.contentWindow.Event("input"));
                });
              } else if (scKind === "saveSpark") {
                input('input[placeholder*="咖啡偏好"]', "RT-A");
                input('input[placeholder*="手冲"]', "coffee");
                input('textarea[rows="4"]', "private-A");
              } else {
                input('input[placeholder="如 writing-style"]', "rt-draft-a");
                input('input[placeholder="简洁清晰的标题"]', "RT-A");
                input('input[placeholder^="帮助助手"]', "RT-A-summary");
                input('textarea[rows="6"]', "private-A");
              }
              switchTo("beta");
            } else if (reads === 2) {
              // 在 beta 页展开表单应为空，随后填入 beta-only 再切回 alpha
              btn(toggle).click();
              const fB = readField();
              record({ step: "beta-clean", body: fB?.value });
              fB.value = "beta-only";
              fB.dispatchEvent(new frame.contentWindow.Event("input"));
              switchTo("alpha");
            } else if (reads === 3) {
              // 切回 alpha 展开表单应完整恢复 private-A，然后提交
              btn(toggle).click();
              const fA = readField();
              record({ step: "alpha-restored", body: fA?.value });
              btn(save).click();
            } else if (reads === 4) {
              // 再次切到 beta 展开表单，确认 alpha 提交没有清空 beta 的草稿
              btn(toggle).click();
              const fB2 = readField();
              record({ step: "beta-preserved", body: fB2?.value });
            }
          } catch (e) {
            record({ err: e.message });
          }
        }, 120);
      });
      frame.srcdoc = panelHtml;
    }
    await writeFile(
      pageFile,
      `<!doctype html><meta charset="utf-8"><pre></pre><iframe width="1280" height="900"></iframe><script>(${host.toString()})(${JSON.stringify(snapAlpha)},${JSON.stringify(snapBeta)},${JSON.stringify(kind)},decodeURIComponent(escape(atob("${Buffer.from(html).toString("base64")}"))))</script>`,
      "utf8",
    );
    const dom = execFileSync(chrome, [
      "--headless", "--no-first-run", "--no-default-browser-check",
      "--disable-background-networking", "--disable-sync", "--disable-extensions",
      "--disable-component-update",
      `--user-data-dir=${path.join(base, `prof-rt-${kind}`)}`,
      "--virtual-time-budget=6500",
      "--dump-dom",
      pathToFileURL(pageFile).href,
    ], { encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 4000000, stdio: ["ignore", "pipe", "ignore"] });
    const log = JSON.parse(dom.match(/<pre>(.*?)<\/pre>/s)[1]);
    assert.ok(!log.some((x) => x.err), JSON.stringify(log));
    assert.equal(log.find((x) => x.step === "beta-clean")?.body, "", `${kind}: beta 展开应为空表单`);
    assert.equal(log.find((x) => x.step === "alpha-restored")?.body, "private-A", `${kind}: 切回 alpha 应恢复 private-A`);
    assert.equal(log.find((x) => x.step === "beta-preserved")?.body, "beta-only", `${kind}: alpha 提交不得清空 beta 草稿`);
    const submitReq = log.find((x) => x.action === kind);
    assert.ok(submitReq, `${kind}: 恢复后应能正常提交`);
    assert.equal(submitReq.payload.scopeId, "alpha", `${kind}: 恢复提交必须归属 alpha`);
    assert.equal(submitReq.payload.expectedLibraryId, libraryId);
    await backend.handleAction(submitReq.action, submitReq.payload);
    const afterAlpha = await backend.handleAction("getSnapshot", { scopeId: "alpha" });
    const afterBeta = await backend.handleAction("getSnapshot", { scopeId: "beta" });
    if (kind === "createGroup") {
      assert.equal(afterAlpha.groups.find((x) => x.key === "rt-draft-a")?.summary, "private-A");
      assert.equal(afterBeta.groups.find((x) => x.key === "rt-draft-a"), undefined);
    } else if (kind === "saveSpark") {
      assert.equal(afterAlpha.sparks.find((x) => x.title === "RT-A")?.content, "private-A");
      assert.equal(afterBeta.sparks.find((x) => x.title === "RT-A"), undefined);
    } else {
      assert.equal(afterAlpha.topics.find((x) => x.key === "rt-draft-a")?.body, "private-A");
      assert.equal(afterBeta.topics.find((x) => x.key === "rt-draft-a"), undefined);
    }
  }

  for (const kind of ["createTopic", "createGroup", "saveSpark"]) {
    await runRoundTripScenario(kind);
  }
});

test("0.7 七轮复审回归（J2/J3 · AG 端原子共享、createPersona 与 DSH 并发撤权及 expectedEpoch 校验）", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-round7-ag-j23-"));
  t.after(() => rm(base, RM_OPTS));

  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const { createBindingStore } = await import("../../src/storage/binding-store.mjs");
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");

  async function seedPureLocalLib(name) {
    const root = path.join(base, name);
    await mkdir(path.join(root, "persona"), { recursive: true });
    await mkdir(path.join(root, "scopes", "alpha", "topics"), { recursive: true });
    await mkdir(path.join(root, "scopes", "beta", "topics"), { recursive: true });
    await writeFile(path.join(root, ".shiori-library.json"), JSON.stringify({
      schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
      state: "ready", origin: "fresh", createdAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z",
    }, null, 2), "utf8");
    await writeFile(path.join(root, "persona", "alpha.md"), "local-A", "utf8");
    await writeFile(path.join(root, "persona", "beta.md"), "local-B", "utf8");
    await writeFile(path.join(root, "scopes", "alpha", "core.md"), "# alpha\n", "utf8");
    await writeFile(path.join(root, "scopes", "beta", "core.md"), "# beta\n", "utf8");
    const ag = createAppBackend({
      env: {
        PLUGIN_DATA: path.join(base, `pd-${name}`),
        SHIORI_DATA_ROOT: root,
        SHIORI_WRITE_MODE: "controlled",
        SHIORI_AG_CONFIG: path.join(base, `ag-${name}.json`),
        SHIORI_AG_STATE_DIR: path.join(base, `st-${name}`),
      },
    });
    const snap = await ag.handleAction("getSnapshot", {});
    const bs = createBindingStore({ dataRoot: root, libraryId: await computeLibraryId(root) });
    assert.deepEqual(Object.keys(await bs.listGrants()), []);
    return { root, ag, libraryId: snap.libraryId, bs };
  }

  // 1) AG updateSharing 首次空表 expectedEpoch 校验：传 1 报 REVISION_CONFLICT 且零触盘；传 0 原子落盘 alpha+beta
  {
    const f = await seedPureLocalLib("ag-epoch");
    await assert.rejects(
      f.ag.handleAction("updateSharing", {
        action: "toggle-grant", personaId: "alpha", host: "antigravity", granted: true,
        expectedEpoch: 1, expectedLibraryId: f.libraryId,
      }),
      { code: "REVISION_CONFLICT" },
    );
    assert.deepEqual(await f.bs.listGrants(), {}, "expectedEpoch 冲突不得触盘");

    const ok = await f.ag.handleAction("updateSharing", {
      action: "toggle-grant", personaId: "alpha", host: "antigravity", granted: true,
      expectedEpoch: 0, expectedLibraryId: f.libraryId,
    });
    assert.equal(ok.ok, true);
    assert.deepEqual((await f.bs.getGrant("alpha")).hosts, ["antigravity", "dsh"]);
    assert.deepEqual((await f.bs.getGrant("beta")).hosts, ["dsh"]);
  }

  // 2) J2 反向：AG updateSharing（toggle-grant alpha）与 DSH 撤权 beta 真实并发（双顺序 + Promise.all）
  for (const mode of ["dsh-first", "ag-first", "parallel"]) {
    const f = await seedPureLocalLib(`ag-race-${mode}`);
    const dshRevokeBeta = () => f.bs.mutateGrantsAtomic({
      seedLocalPersonas: ["alpha", "beta"],
      seedHost: "dsh",
      operations: [{ op: "revoke", personaId: "beta", host: "dsh" }],
      actorId: "dsh-owner",
    });
    const agShareAlpha = () => f.ag.handleAction("updateSharing", {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["antigravity"], expectedLibraryId: f.libraryId,
    });
    if (mode === "dsh-first") {
      await dshRevokeBeta();
      await agShareAlpha();
    } else if (mode === "ag-first") {
      await agShareAlpha();
      await dshRevokeBeta();
    } else {
      await Promise.all([dshRevokeBeta(), agShareAlpha()]);
    }
    const betaGrant = await f.bs.getGrant("beta");
    const alphaGrant = await f.bs.getGrant("alpha");
    assert.equal(betaGrant.granted, false, `${mode}: beta 撤权不得被 AG 首次共享复活`);
    assert.deepEqual(betaGrant.hosts, []);
    assert.equal(alphaGrant.granted, true);
    assert.equal(alphaGrant.hosts.includes("antigravity"), true);
  }

  // 3) J2 + F3a：AG createPersona(gamma) 与 DSH 撤权 beta 并发/交错，均不复活 beta 且保留未撤权卡 DSH
  for (const mode of ["dsh-first", "ag-first", "parallel"]) {
    const f = await seedPureLocalLib(`ag-create-${mode}`);
    const dshRevokeBeta = () => f.bs.mutateGrantsAtomic({
      seedLocalPersonas: ["alpha", "beta"],
      seedHost: "dsh",
      operations: [{ op: "revoke", personaId: "beta", host: "dsh" }],
      actorId: "dsh-owner",
    });
    const agCreateGamma = () => f.ag.handleAction("createPersona", {
      personaId: "gamma", content: "# gamma\n", expectedLibraryId: f.libraryId,
    });
    if (mode === "dsh-first") {
      await dshRevokeBeta();
      await agCreateGamma();
    } else if (mode === "ag-first") {
      await agCreateGamma();
      await dshRevokeBeta();
    } else {
      await Promise.all([dshRevokeBeta(), agCreateGamma()]);
    }
    const betaGrant = await f.bs.getGrant("beta");
    const alphaGrant = await f.bs.getGrant("alpha");
    const gammaGrant = await f.bs.getGrant("gamma");
    assert.equal(betaGrant.granted, false, `${mode}: createPersona 不得覆盖 beta 撤权`);
    assert.deepEqual(betaGrant.hosts, []);
    assert.deepEqual(alphaGrant.hosts, ["dsh"]);
    assert.deepEqual(gammaGrant.hosts, ["antigravity"]);
  }

  // 4) R1/G2：AG updateSharing 仅收缩宿主（无 workspaces 参数）保持 workspaces 白名单与 revokedWorkspaces
  {
    const f = await seedPureLocalLib("ag-ws-keep");
    const wsAllow = path.join(base, "ws-allow");
    const wsRevoked = path.join(wsAllow, "secret");
    await mkdir(wsRevoked, { recursive: true });
    await f.bs.setGrant({ personaId: "alpha", granted: true, hosts: ["antigravity", "dsh"], workspaces: [wsAllow], actorId: "admin" });
    await f.bs.revokeGrant({ personaId: "alpha", workspacePath: wsRevoked, actorId: "admin" });
    await f.ag.handleAction("updateSharing", {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["antigravity"], expectedLibraryId: f.libraryId,
    });
    const g = await f.bs.getGrant("alpha");
    assert.deepEqual(g.hosts, ["antigravity"]);
    assert.equal(g.workspaces.length, 1);
    assert.equal(g.revokedWorkspaces.length, 1);
  }
});

test("0.7 Track C 对抗回归：initLibrary 锁与只读/已有库防覆写、getSnapshot 损坏显错、link/unlink CAS、saveSettings 边界与原子序、撤权/建卡回滚/崩溃恢复/升级预检", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-track-c-reg-"));
  t.after(() => rm(base, RM_OPTS));

  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const { withLock } = await import("../../src/storage/lockfile.mjs");
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");
  const { createPersonaAdapter } = await import("../../src/plugin/persona.mjs");
  const { createShioriService } = await import("../../src/service/index.mjs");

  const wsA = path.join(base, "ws-a");
  await mkdir(wsA, { recursive: true });

  // 1) AG-Bug-2 & C-BUG-07: initLibrary 只读拦截（零落盘）、expectedLibraryId 校验、已有 v07 拒覆写授权
  {
    const freshRoRoot = path.join(base, "fresh-ro-denied");
    const roFreshBackend = createAppBackend({
      env: {
        PLUGIN_DATA: path.join(base, "pd-ro-fresh"),
        SHIORI_AG_CONFIG: path.join(base, "ag-ro-fresh.json"),
        SHIORI_WRITE_MODE: "read-only",
      },
    });
    await assert.rejects(
      roFreshBackend.handleAction("initLibrary", { dataRoot: freshRoRoot, defaultPersona: "alpha" }),
      { code: "READ_ONLY" },
    );
    assert.equal(await exists(freshRoRoot), false, "read-only 下 initLibrary 必须零落盘");

    const libExisting = path.join(base, "lib-existing");
    const envInit = {
      PLUGIN_DATA: path.join(base, "pd-existing"),
      SHIORI_AG_CONFIG: path.join(base, "ag-existing.json"),
      SHIORI_AG_STATE_DIR: path.join(base, "st-existing"),
    };
    const b1 = createAppBackend({ env: envInit });
    const init = await b1.handleAction("initLibrary", { dataRoot: libExisting, defaultPersona: "alpha", writeMode: "controlled" });
    const libId = init.snapshot.libraryId;
    const bs = createBindingStore({ dataRoot: libExisting, libraryId: libId });
    await bs.setGrant({ personaId: "alpha", granted: true, hosts: ["dsh"], workspaces: [wsA], actorId: "owner" });

    // read-only 下对已有 v07 调 initLibrary 报 READ_ONLY 且不动授权
    const bRo = createAppBackend({ env: { ...envInit, SHIORI_WRITE_MODE: "read-only" } });
    await assert.rejects(
      bRo.handleAction("initLibrary", { dataRoot: libExisting, defaultPersona: "alpha", writeMode: "controlled" }),
      { code: "READ_ONLY" },
    );
    // controlled 下携带错误 expectedLibraryId 报 LIBRARY_CHANGED
    await assert.rejects(
      b1.handleAction("initLibrary", { dataRoot: libExisting, defaultPersona: "alpha", expectedLibraryId: "wrong-lib-id" }),
      { code: "LIBRARY_CHANGED" },
    );
    // controlled 下重复 initLibrary 已有 v07 库报 ALREADY_EXISTS 且不覆写 grants.json
    await assert.rejects(
      b1.handleAction("initLibrary", { dataRoot: libExisting, defaultPersona: "alpha", writeMode: "controlled" }),
      { code: "ALREADY_EXISTS" },
    );
    const grantAfter = await bs.getGrant("alpha");
    assert.deepEqual(grantAfter.hosts, ["dsh"]);
    assert.equal(grantAfter.workspaces.length, 1);
  }

  // 2) AG-Bug-3 & C-BUG-06: initLibrary 持锁初始化，锁被占用时不提前写 manifest 或子目录
  {
    const lockedRoot = path.join(base, "locked-fresh");
    await mkdir(lockedRoot, { recursive: true });
    const bLock = createAppBackend({
      env: {
        PLUGIN_DATA: path.join(base, "pd-lock"),
        SHIORI_AG_CONFIG: path.join(base, "ag-lock.json"),
      },
    });
    let wroteWhileLocked = false;
    const hold = withLock(lockedRoot, { timeoutMs: 5000, retryMs: 20 }, async () => {
      for (let i = 0; i < 10; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
        if (await exists(path.join(lockedRoot, ".shiori-library.json")) || await exists(path.join(lockedRoot, "persona"))) {
          wroteWhileLocked = true;
        }
      }
    });
    await new Promise((r) => setTimeout(r, 30));
    const initP = bLock.handleAction("initLibrary", { dataRoot: lockedRoot, defaultPersona: "alpha", writeMode: "controlled" });
    await Promise.all([hold, initP]);
    assert.equal(wroteWhileLocked, false, "持锁期间 initLibrary 不得写入 manifest 或业务目录");
    assert.equal(await exists(path.join(lockedRoot, ".shiori-library.json")), true);
  }

  // 3) AG-Bug-4: getSnapshot 区分 ENOENT 与文件损坏（sparks.json / persona / grants.json）
  {
    const libCorrupt = path.join(base, "lib-corrupt");
    const b = createAppBackend({
      env: {
        PLUGIN_DATA: path.join(base, "pd-corrupt"),
        SHIORI_AG_CONFIG: path.join(base, "ag-corrupt.json"),
      },
    });
    const init = await b.handleAction("initLibrary", { dataRoot: libCorrupt, defaultPersona: "alpha", writeMode: "controlled" });
    await b.handleAction("createPersona", { personaId: "beta", content: "# beta\n", expectedLibraryId: init.snapshot.libraryId });
    // 健康库 ENOENT sparks 保持空列表无错误
    const healthy = await b.handleAction("getSnapshot", { scopeId: "alpha" });
    assert.equal(healthy.sparksError, undefined);
    assert.equal(healthy.sharingError, undefined);
    assert.deepEqual(healthy.dataErrors, []);

    await mkdir(path.join(libCorrupt, "sparks", "scopes", "alpha"), { recursive: true });
    await writeFile(path.join(libCorrupt, "sparks", "scopes", "alpha", "sparks.json"), "{bad-json", "utf8");
    await writeFile(path.join(libCorrupt, "persona", "beta.md"), "", "utf8");
    await rm(path.join(libCorrupt, "persona", ".state", "beta.lastvalid.json"), { force: true });
    const bindingDir = path.join(libCorrupt, ".shiori-binding");
    const subDirs = await readdir(bindingDir);
    await writeFile(path.join(bindingDir, subDirs[0], "grants.json"), "{bad-grants", "utf8");

    const broken = await b.handleAction("getSnapshot", { scopeId: "alpha" });
    assert.ok(typeof broken.sparksError === "string" && broken.sparksError.length > 0);
    assert.ok(typeof broken.sharingError === "string" && broken.sharingError.length > 0);
    assert.equal(broken.sharing.corrupt, true);
    assert.equal(broken.sharing.unsharedLocal, false);
    assert.deepEqual(broken.sharing.personas, []);
    const betaEntry = broken.personas.find((p) => p.id === "beta");
    assert.equal(betaEntry.content, null);
    assert.equal(betaEntry.loadState, "error");
    assert.ok(typeof betaEntry.error === "string" && betaEntry.error.length > 0);
    assert.equal(broken.dataErrors.some((e) => e.kind === "sparks"), true);
    assert.equal(broken.dataErrors.some((e) => e.kind === "sharing"), true);
    assert.equal(broken.dataErrors.some((e) => e.kind === "persona" && e.scopeId === "beta"), true);
  }

  // 4) AG-Bug-6 / AG-Bug-7 / AG-Bug-8 / C-BUG-04 / C-BUG-08 / C-BUG-09
  {
    const libMain = path.join(base, "lib-main");
    const cfgMain = path.join(base, "ag-main.json");
    const envMain = {
      PLUGIN_DATA: path.join(base, "pd-main"),
      SHIORI_AG_CONFIG: cfgMain,
      SHIORI_AG_STATE_DIR: path.join(base, "st-main"),
    };
    const b = createAppBackend({ env: envMain });
    const init = await b.handleAction("initLibrary", { dataRoot: libMain, defaultPersona: "alpha", writeMode: "controlled" });
    const libId = init.snapshot.libraryId;

    // AG-Bug-6: linkSpark / unlinkSpark 缺失 expectedRevision 报 INVALID_INPUT，过期报 REVISION_CONFLICT
    const s1 = (await b.handleAction("saveSpark", { scopeId: "alpha", title: "S1", content: "c1", expectedLibraryId: libId })).spark;
    const s2 = (await b.handleAction("saveSpark", { scopeId: "alpha", title: "S2", content: "c2", expectedLibraryId: libId })).spark;
    await assert.rejects(
      b.handleAction("linkSpark", { scopeId: "alpha", sourceId: s1.id, targetId: s2.id, expectedLibraryId: libId }),
      { code: "INVALID_INPUT" },
    );
    await b.handleAction("updateSpark", { scopeId: "alpha", id: s1.id, patch: { content: "c1-v2" }, expectedRevision: 1, expectedLibraryId: libId });
    await assert.rejects(
      b.handleAction("linkSpark", { scopeId: "alpha", sourceId: s1.id, targetId: s2.id, expectedRevision: 1, expectedLibraryId: libId }),
      { code: "REVISION_CONFLICT" },
    );
    await b.handleAction("linkSpark", { scopeId: "alpha", sourceId: s1.id, targetId: s2.id, expectedRevision: 2, expectedLibraryId: libId });
    await assert.rejects(
      b.handleAction("unlinkSpark", { scopeId: "alpha", sourceId: s1.id, targetId: s2.id, expectedRevision: 2, expectedLibraryId: libId }),
      { code: "REVISION_CONFLICT" },
    );
    await b.handleAction("unlinkSpark", { scopeId: "alpha", sourceId: s1.id, targetId: s2.id, expectedRevision: 3, expectedLibraryId: libId });

    // C-BUG-04: updateSharing 拒绝同时撤销 host 与 workspacePath
    await assert.rejects(
      b.handleAction("updateSharing", {
        action: "toggle-grant",
        personaId: "alpha",
        host: "antigravity",
        workspacePath: wsA,
        granted: false,
        expectedLibraryId: libId,
      }),
      { code: "INVALID_INPUT" },
    );

    // C-BUG-08: createPersona 预校验非法 workspaces 零落盘 + 授权失败彻底回滚不残留孤儿文件
    await assert.rejects(
      b.handleAction("createPersona", {
        personaId: "orphan-rel",
        content: "# orphan\n",
        workspaces: ["relative/bad/path"],
        expectedLibraryId: libId,
      }),
      { code: "INVALID_INPUT" },
    );
    assert.equal(await exists(path.join(libMain, "persona", "orphan-rel.md")), false);
    assert.equal(await exists(path.join(libMain, "scopes", "orphan-rel")), false);

    // 破坏 grants.json 触发授权阶段异常，验证回滚彻底，恢复后重试不再报 ALREADY_EXISTS
    const bindingRoot = path.join(libMain, ".shiori-binding");
    const bDirs = await readdir(bindingRoot);
    const grantsFile = path.join(bindingRoot, bDirs[0], "grants.json");
    const grantsBackup = await readFile(grantsFile, "utf8");
    await writeFile(grantsFile, "{broken-grants", "utf8");
    await assert.rejects(
      b.handleAction("createPersona", { personaId: "rollback-card", content: "# rollback\n", expectedLibraryId: libId }),
    );
    assert.equal(await exists(path.join(libMain, "persona", "rollback-card.md")), false);
    assert.equal(await exists(path.join(libMain, "persona", ".state", "rollback-card.lastvalid.json")), false);
    assert.equal(await exists(path.join(libMain, "scopes", "rollback-card")), false);
    await writeFile(grantsFile, grantsBackup, "utf8");
    const retryCreate = await b.handleAction("createPersona", { personaId: "rollback-card", content: "# rollback\n", expectedLibraryId: libId });
    assert.equal(retryCreate.ok, true);

    // C-BUG-09: resolveConflict 崩溃恢复幂等（原 expectedRev 与刷新后 expectedRev 均幂等结案并解冻）
    const allow = () => ({ allowed: true, trustedAdmin: true, admin: true, isAdmin: true });
    const cs = createConflictStore({ dataRoot: libMain, authorize: allow, verifyAdmin: allow });
    const snapP = await b.handleAction("getSnapshot", { scopeId: "rollback-card" });
    const cardNow = snapP.personas.find((p) => p.id === "rollback-card");
    const cfP = await cs.recordPersonaConflictAndFreeze({
      scopeId: "rollback-card",
      operationId: "cbug09-persona-cf",
      actor: "dsh",
      candidate: {
        target: "rollback-card",
        base: "# rollback\n",
        current: cardNow.content,
        proposed: "# rollback\nPROPOSED-B\n",
        currentRevision: cardNow.revision,
        reason: "crash recovery test",
      },
    });
    // 模拟崩溃窗口：ag-conflict-apply-<opId> 已把合并正文落盘，但冲突账本仍 pending 且冻结
    const opCrashP = "op-crash-persona-1";
    const mergedPersonaBody = "# rollback\nMERGED-CRASH-RECOVERED\n";
    const pAdapter = createPersonaAdapter({ dir: path.join(libMain, "persona"), scopeId: "rollback-card", maxChars: 12000 });
    await pAdapter.commit({
      operationId: `ag-conflict-apply-${opCrashP}`,
      changes: [{ kind: "persona", text: mergedPersonaBody, expectedRevision: cardNow.revision }],
    });
    assert.equal(await cs.isPersonaFrozen("rollback-card"), true);
    // 用原始 expectedRev 重试，应识别已落盘、跳过重复写盘并成功结案解冻
    const recP = await b.handleAction("resolveConflict", {
      scopeId: "rollback-card",
      candidateId: cfP.candidateId,
      resolution: "manual-merge",
      expectedRev: cardNow.revision,
      manualBody: mergedPersonaBody,
      operationId: opCrashP,
      expectedLibraryId: libId,
    });
    assert.equal(recP.ok, true);
    assert.equal(recP.result.status, "resolved");
    assert.equal(await cs.isPersonaFrozen("rollback-card"), false);

    // 核心记忆同样测试“刷新后带新 expectedRev 重试”的崩溃恢复路径
    const snapCore0 = await b.handleAction("getSnapshot", { scopeId: "alpha" });
    const cfC = await cs.recordCandidate({
      scopeId: "alpha",
      operationId: "cbug09-core-cf",
      actor: "dsh",
      kind: "core",
      target: "core",
      base: "base",
      current: snapCore0.core.body,
      proposed: "# Core Proposed\n",
      currentRevision: snapCore0.core.revision,
      reason: "crash recovery core",
    });
    const opCrashC = "op-crash-core-1";
    const mergedCoreBody = "# Core Merged Crash\n";
    const svc = await createShioriService({ root: libMain, activeScopeId: "alpha" });
    await svc.mutate({
      operationId: `ag-conflict-apply-${opCrashC}`,
      changes: [{ kind: "core", text: mergedCoreBody, expectedRevision: snapCore0.core.revision }],
    });
    const refreshedCore = (await b.handleAction("getSnapshot", { scopeId: "alpha" })).core;
    const recC = await b.handleAction("resolveConflict", {
      scopeId: "alpha",
      candidateId: cfC.candidateId,
      resolution: "manual-merge",
      expectedRev: refreshedCore.revision,
      manualBody: mergedCoreBody,
      operationId: opCrashC,
      expectedLibraryId: libId,
    });
    assert.equal(recC.ok, true);
    assert.equal(recC.result.status, "resolved");
    assert.equal(await readFile(path.join(libMain, "scopes", "alpha", "core.md"), "utf8"), mergedCoreBody);

    // AG-Bug-8: saveSettings 先写库再写配置文件，库写入失败不脏写本地配置
    const markerFile = path.join(libMain, ".shiori-tx", "recovery-incomplete.json");
    await writeFile(markerFile, JSON.stringify({ incomplete: true }), "utf8");
    await assert.rejects(
      b.handleAction("saveSettings", { defaultPersona: "rollback-card", expectedLibraryId: libId }),
    );
    assert.equal(JSON.parse(await readFile(cfgMain, "utf8")).defaultPersona, "alpha");
    await rm(markerFile, { force: true });

    // AG-Bug-7: 当前配置目录切为空目录（非 v07）时 saveSettings 仍拦截过期 expectedLibraryId
    const emptyDir = path.join(base, "switched-empty");
    await mkdir(emptyDir, { recursive: true });
    await writeFile(cfgMain, `${JSON.stringify({ dataRoot: emptyDir, writeMode: "controlled", toolMode: "standard" }, null, 2)}\n`, "utf8");
    await assert.rejects(
      b.handleAction("saveSettings", { writeMode: "read-only", expectedLibraryId: libId }),
      { code: "LIBRARY_CHANGED" },
    );
    await assert.rejects(
      b.handleAction("saveSettings", { writeMode: "read-only" }),
      { code: "LIBRARY_CHANGED" },
    );
    assert.equal(await computeLibraryId(libMain), libId);
  }

  // 5) C-BUG-13: upgradeCopy 参数非法时不创建 targetRoot
  {
    const legacySrc = path.join(base, "legacy-precheck");
    const badTarget1 = path.join(base, "upgrade-bad-1");
    const badTarget2 = path.join(base, "upgrade-bad-2");
    await mkdir(path.join(legacySrc, "persona"), { recursive: true });
    await mkdir(path.join(legacySrc, "scopes", "amber", "topics"), { recursive: true });
    await writeFile(path.join(legacySrc, "persona", "amber.md"), "# amber\n", "utf8");
    await writeFile(path.join(legacySrc, "scopes", "amber", "core.md"), "# core\n", "utf8");

    const bUp = createAppBackend({
      env: {
        PLUGIN_DATA: path.join(base, "pd-up"),
        SHIORI_AG_CONFIG: path.join(base, "ag-up.json"),
      },
    });
    await assert.rejects(
      bUp.handleAction("upgradeCopy", {
        sourceRoot: legacySrc,
        targetRoot: badTarget1,
        sharedPersonas: ["nonexistent"],
      }),
      { code: "INVALID_INPUT" },
    );
    assert.equal(await exists(badTarget1), false, "非法 sharedPersonas 不得创建 targetRoot");

    await assert.rejects(
      bUp.handleAction("upgradeCopy", {
        sourceRoot: legacySrc,
        targetRoot: badTarget2,
        sharedPersonas: [],
        defaultPersona: "amber",
      }),
      { code: "INVALID_INPUT" },
    );
    assert.equal(await exists(badTarget2), false, "未勾选共享的 defaultPersona 不得创建 targetRoot");
  }
});

test("AG 跨库切换后过时 scopeId 不得滞留为幽灵卡，且 set-workspace-default/set-global-default 拒绝不存在的人设卡", async (t) => {
  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const base = await mkdtemp(path.join(tmpdir(), "ag-ghost-persona-guard-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "lib");
  const wsDir = path.join(base, "ws-proj");
  await mkdir(wsDir, { recursive: true });
  const env = {
    PLUGIN_DATA: path.join(base, "pd"),
    SHIORI_AG_CONFIG: path.join(base, "ag.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "ag-state"),
  };
  const b = createAppBackend({ env });
  const init = await b.handleAction("initLibrary", {
    dataRoot,
    defaultPersona: "amber",
    writeMode: "controlled",
    workspacePaths: [wsDir],
  });
  const libId = init.snapshot.libraryId;

  // 1) 传入切库前残留的不存在 scopeId（如 test1）时，getSnapshot 必须回退到当前库实际存在的人设卡
  const snapFallback = await b.handleAction("getSnapshot", { scopeId: "test1" });
  assert.equal(snapFallback.scopeId, "amber");
  assert.equal(snapFallback.personas.some((p) => p.id === "test1"), false);

  // 2) set-workspace-default 与 set-global-default 必须拒绝写入当前库不存在的人设卡（防止产生幽灵映射）
  await assert.rejects(
    b.handleAction("updateSharing", {
      action: "set-workspace-default",
      workspacePath: wsDir,
      personaId: "test1",
      host: "antigravity",
      expectedLibraryId: libId,
    }),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(
    b.handleAction("updateSharing", {
      action: "set-global-default",
      personaId: "test1",
      host: "antigravity",
      expectedLibraryId: libId,
    }),
    { code: "NOT_FOUND" },
  );
});

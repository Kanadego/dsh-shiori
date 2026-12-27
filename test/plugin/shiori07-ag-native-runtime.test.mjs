// Shiori 0.7 · Antigravity 原生插件真机落地回归测试：
// 1. shiori-antigravity.json 本地配置回退与环境变量优先覆盖；
// 2. 存在 <dataRoot>/.shiori-binding 时自动挂载真实 bindingStore + bindingPolicy（无需 SHIORI_POLICY_MODULE）；
// 3. 多根工作区（workspace.kind === "multi"）所有根一致授权同卡时放行，任一根未授权或冲突时拒绝；
// 4. Antigravity controlled 写模式遇到未升级 0.6 库抛 UPGRADE_REQUIRED 且源库零改动。

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createHookRuntimeFromEnv } from "../../antigravity/hook.mjs";
import { createAppBackend } from "../../antigravity/app-backend.mjs";
import { createServerAdapterFromEnv, createMcpHandler } from "../../antigravity/server.mjs";
import { computeLibraryId } from "../../src/host/dsh-access.mjs";
import { createBindingStore } from "../../src/storage/binding-store.mjs";
import { UPGRADE_REQUIRED_CODE } from "../../src/storage/version-guard.mjs";

const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

async function exists(p) {
  try { await stat(p); return true; } catch (e) { if (e?.code === "ENOENT") return false; throw e; }
}

async function seedV07Library(base) {
  const dataRoot = path.join(base, "data");
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "amber", "topics"), { recursive: true });
  await writeFile(path.join(dataRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-25T00:00:00.000Z", updatedAt: "2026-12-25T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");
  await writeFile(path.join(dataRoot, "persona", "amber.md"), "# 小满\n\n暗号：AG-NATIVE-TEST\n", "utf8");
  await writeFile(path.join(dataRoot, "scopes", "amber", "core.md"), "# Core\n- 初始核心\n", "utf8");
  return dataRoot;
}

test("Antigravity 自动挂载 .shiori-binding + 本地配置回退 + 多根工作区一致放行与冲突拒绝", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-ag-native-"));
  t.after(() => rm(base, RM_OPTS));

  const dataRoot = await seedV07Library(base);
  const wsA = path.join(base, "ws-a");
  const wsB = path.join(base, "ws-b");
  const wsUnmapped = path.join(base, "ws-unmapped");
  const stateDir = path.join(base, "ag-state");
  const cfgFile = path.join(base, "shiori-antigravity.json");
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });
  await mkdir(wsUnmapped, { recursive: true });

  // 写入真实 DSH 侧授权（.shiori-binding/<libraryId>/grants.json）
  const libraryId = await computeLibraryId(dataRoot);
  const store = createBindingStore({ libraryId, dataRoot });
  await store.setGrant({ personaId: "amber", granted: true, hosts: ["dsh", "antigravity"], workspaces: null, actorId: "dsh-admin" });
  await store.setWorkspaceDefault({ host: "antigravity", workspacePath: wsA, personaId: "amber", actorId: "dsh-admin" });
  await store.setWorkspaceDefault({ host: "antigravity", workspacePath: wsB, personaId: "amber", actorId: "dsh-admin" });

  await writeFile(cfgFile, `${JSON.stringify({
    dataRoot,
    stateDir,
    writeMode: "controlled",
    toolMode: "full",
    l2Enabled: false,
  }, null, 2)}\n`, "utf8");

  // 1) 仅通过 SHIORI_AG_CONFIG（无 SHIORI_POLICY_MODULE / SHIORI_DATA_ROOT）自动挂载真实策略
  const hookAdapter = await createHookRuntimeFromEnv({ SHIORI_AG_CONFIG: cfgFile });
  const startMultiOk = await hookAdapter.handleSessionStart({
    hookEventName: "SessionStart",
    conversationId: "conv-multi-ok",
    rootConversationId: "conv-multi-ok",
    workspacePaths: [wsA, wsB],
  });
  assert.equal(startMultiOk.decision, "bound");
  assert.match(startMultiOk.hookResult.injectSteps[0].systemMessage.systemMessage, /AG-NATIVE-TEST/);

  // 2) 多根工作区含未映射目录时仍 fail-closed 拒绝绑定
  const startMultiBad = await hookAdapter.handleSessionStart({
    hookEventName: "SessionStart",
    conversationId: "conv-multi-bad",
    rootConversationId: "conv-multi-bad",
    workspacePaths: [wsA, wsUnmapped],
  });
  assert.equal(startMultiBad.decision, "unbound");

  // 3) 独立 MCP server 同样仅凭 SHIORI_AG_CONFIG 复用绑定并执行受控读写
  const serverAdapter = await createServerAdapterFromEnv({ SHIORI_AG_CONFIG: cfgFile });
  assert.equal(serverAdapter.diagnostics().hasPolicy, true);
  assert.equal(serverAdapter.diagnostics().writeMode, "controlled");
  const handler = createMcpHandler({ adapter: serverAdapter });
  const meta = {
    "antigravity.google/conversation_id": "conv-multi-ok",
    "antigravity.google/root_conversation_id": "conv-multi-ok",
  };
  const readSoul = await handler.handleMethod("tools/call", { name: "soul_read", arguments: {}, _meta: meta });
  assert.equal(readSoul.isError, undefined);
  assert.equal(readSoul.structuredContent.persona, "amber");

  const readCore = await handler.handleMethod("tools/call", { name: "memory_read", arguments: {}, _meta: meta });
  assert.equal(readCore.isError, undefined);
  const appended = await handler.handleMethod("tools/call", {
    name: "memory_append",
    arguments: { section: "AG多根", content: "AG-MULTI-OK", operationId: "op-ag-multi-1" },
    _meta: meta,
  });
  assert.equal(appended.isError, undefined);
  assert.equal(appended.structuredContent.committed, true);
  assert.match(await readFile(path.join(dataRoot, "scopes", "amber", "core.md"), "utf8"), /AG-MULTI-OK/);

  // 4) 环境变量优先覆盖本地配置文件（例如强制切回 read-only）
  const envOverride = await createServerAdapterFromEnv({
    SHIORI_AG_CONFIG: cfgFile,
    SHIORI_WRITE_MODE: "read-only",
  });
  assert.equal(envOverride.diagnostics().writeMode, "read-only");
});

test("Antigravity controlled 写模式拦截未升级 0.6 库：抛 UPGRADE_REQUIRED 且源库零写入", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-ag-legacy06-"));
  t.after(() => rm(base, RM_OPTS));

  const dataRoot = path.join(base, "legacy06");
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "global"), { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "global.md"), "# 0.6\n", "utf8");
  await writeFile(path.join(dataRoot, "scopes", "global", "core.md"), "# 0.6 Core\n", "utf8");

  await assert.rejects(
    () => createServerAdapterFromEnv({ SHIORI_DATA_ROOT: dataRoot, SHIORI_WRITE_MODE: "controlled" }),
    (err) => err?.code === UPGRADE_REQUIRED_CODE,
  );
  assert.equal(await exists(path.join(dataRoot, ".shiori-tx")), false, "拒绝后不得创建 .shiori-tx");
  assert.equal(await exists(path.join(dataRoot, ".shiori-ag-tx")), false, "拒绝后不得创建 .shiori-ag-tx");
});

test("0.7 四轮复审回归（F6a/F6b）：只读 hook.mjs Compact/Resume 回填工作区 + 建议目录 0.7 库三端探测一致", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-ag-r4-f6-"));
  t.after(() => rm(base, RM_OPTS));

  // 1) 空白 PLUGIN_DATA（建议目录不存在）时，三端均应判定未配置
  const emptyEnv = {
    PLUGIN_DATA: path.join(base, "empty-pd"),
    SHIORI_AG_CONFIG: path.join(base, "empty-conf.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "empty-state"),
  };
  const emptyServer = await createServerAdapterFromEnv(emptyEnv);
  assert.equal(emptyServer.diagnostics().hasReader, false);
  assert.equal(emptyServer.diagnostics().hasPolicy, false);

  // 2) 在建议目录 <PLUGIN_DATA>/shiori-data 放置合法 0.7 库与绑定授权，不写 shiori-antigravity.json
  const pluginData = path.join(base, "pd-ready");
  const suggestedRoot = path.join(pluginData, "shiori-data");
  const ws = path.join(base, "ws-f6");
  await mkdir(path.join(suggestedRoot, "persona"), { recursive: true });
  await mkdir(path.join(suggestedRoot, "scopes", "amber", "topics"), { recursive: true });
  await mkdir(ws, { recursive: true });
  await writeFile(path.join(suggestedRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");
  await writeFile(path.join(suggestedRoot, "persona", "amber.md"), "# 小满\n\nF6-COMPACT-OK\n", "utf8");
  await writeFile(path.join(suggestedRoot, "scopes", "amber", "core.md"), "# Core\n- F6 核心\n", "utf8");

  const libraryId = await computeLibraryId(suggestedRoot);
  const store = createBindingStore({ libraryId, dataRoot: suggestedRoot });
  await store.setGrant({ personaId: "amber", granted: true, hosts: ["dsh", "antigravity"], workspaces: null, actorId: "admin" });
  await store.setWorkspaceDefault({ host: "antigravity", workspacePath: ws, personaId: "amber", actorId: "admin" });

  const freshEnv = {
    PLUGIN_DATA: pluginData,
    SHIORI_AG_CONFIG: path.join(base, "nonexistent-conf.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "f6-state"),
  };

  // F6b：MCP server 与 Hook 均自动探测到建议目录中的合法 0.7 库
  const serverAdapter = await createServerAdapterFromEnv(freshEnv);
  assert.equal(serverAdapter.diagnostics().hasReader, true);
  assert.equal(serverAdapter.diagnostics().hasPolicy, true);

  // F6a：真实 hook.mjs（无 writeCoordinator）在 SessionStart 绑定后，Compact 与 Resume 不带 workspacePaths 照常回填注入
  const hook1 = await createHookRuntimeFromEnv(freshEnv);
  const start = await hook1.handleHook({
    hookEventName: "SessionStart",
    conversationId: "conv-f6-1",
    rootConversationId: "conv-f6-1",
    workspacePaths: [ws],
  });
  assert.equal(start.decision, "bound");

  const hook2 = await createHookRuntimeFromEnv(freshEnv);
  const compact = await hook2.handleHook({
    hookEventName: "Compact",
    conversationId: "conv-f6-1",
    rootConversationId: "conv-f6-1",
    turnId: "turn-compact-1",
  });
  assert.equal(compact.decision, "injected");
  assert.match(compact.hookResult.injectSteps[0].systemMessage.systemMessage, /F6-COMPACT-OK/);

  const hook3 = await createHookRuntimeFromEnv(freshEnv);
  const resume = await hook3.handleHook({
    hookEventName: "Resume",
    conversationId: "conv-f6-1",
    rootConversationId: "conv-f6-1",
    turnId: "turn-resume-2",
  });
  assert.equal(resume.decision, "dedup-unchanged", "Resume 缺 workspacePaths 仍回填绑定并通过鉴权，内容未变不重复注入");
  assert.deepEqual(resume.hookResult, {});

  await writeFile(path.join(suggestedRoot, "scopes", "amber", "core.md"), "# Core\n- F6 核心\n- F6-RESUME-CORE-DELTA\n", "utf8");
  const hook4 = await createHookRuntimeFromEnv(freshEnv);
  const resumeDelta = await hook4.handleHook({
    hookEventName: "Resume",
    conversationId: "conv-f6-1",
    rootConversationId: "conv-f6-1",
    turnId: "turn-resume-3",
  });
  assert.equal(resumeDelta.decision, "injected", "Resume 回填工作区后在 Core 变更时仅增量注入 Core");
  const resumeMsg = resumeDelta.hookResult.injectSteps[0].systemMessage.systemMessage;
  assert.match(resumeMsg, /F6-RESUME-CORE-DELTA/);
  assert.doesNotMatch(resumeMsg, /F6-COMPACT-OK/);
});

test("0.7 五轮复审回归（G2 原生 Hook 实测）：DSH 撤销 AG 后旧 AG 面板关闭 DSH 不复活 AG，反向亦然", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-ag-r5-g2-"));
  t.after(() => rm(base, RM_OPTS));

  const dataRoot = path.join(base, "library");
  const ws = path.join(base, "ws-g2");
  await mkdir(ws, { recursive: true });
  const env = {
    PLUGIN_DATA: path.join(base, "pd"),
    SHIORI_AG_CONFIG: path.join(base, "ag.json"),
    SHIORI_AG_STATE_DIR: path.join(base, "ag-state"),
  };

  const backend = createAppBackend({ env });
  const init = await backend.handleAction("initLibrary", {
    dataRoot,
    defaultPersona: "alpha",
    writeMode: "controlled",
    workspacePaths: [ws],
  });
  const libraryId = init.snapshot.libraryId;
  const store = createBindingStore({ dataRoot, libraryId });
  const startSession = async (id) => (await createHookRuntimeFromEnv(env)).handleHook({
    hookEventName: "SessionStart",
    conversationId: id,
    rootConversationId: id,
    workspacePaths: [ws],
  });

  // 初始双端授权，AG 新会话绑定成功
  assert.equal((await startSession("g2-init")).decision, "bound");

  // DSH 撤销 antigravity 后，AG 新会话拒绝绑定
  await store.revokeGrant({ personaId: "alpha", host: "antigravity", actorId: "dsh-admin" });
  assert.deepEqual((await store.getGrant("alpha")).hosts, ["dsh"]);
  assert.notEqual((await startSession("g2-after-dsh-revoke")).decision, "bound");

  // 旧 AG 面板点击关闭 DSH（仅传 host:"dsh", granted:false），绝不得复活已撤销的 antigravity
  await backend.handleAction("updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    host: "dsh",
    granted: false,
    expectedLibraryId: libraryId,
  });
  const afterCloseDsh = await store.getGrant("alpha");
  assert.equal(afterCloseDsh.granted, false);
  assert.deepEqual(afterCloseDsh.hosts, []);
  assert.notEqual((await startSession("g2-after-ag-close-dsh")).decision, "bound");

  // 反向：仅重新授权 antigravity 时，AG 新会话恢复 bound，但 DSH 仍保持关闭不被静默复活
  await backend.handleAction("updateSharing", {
    action: "toggle-grant",
    personaId: "alpha",
    host: "antigravity",
    granted: true,
    expectedLibraryId: libraryId,
  });
  const afterReopenAg = await store.getGrant("alpha");
  assert.equal(afterReopenAg.granted, true);
  assert.deepEqual(afterReopenAg.hosts, ["antigravity"]);
  assert.equal((await startSession("g2-after-reopen-ag")).decision, "bound");
});

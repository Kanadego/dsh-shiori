// T33 · 双交付包生命周期实测（DSH 插件包 + Antigravity 原生插件包）与共享推理进程退出规则。
// 纪律：只用合成数据与独立临时目录；真实 npm pack 产物解包后运行；不起真实模型、不下载、不联网、不碰共享 node_modules（只读 junction 解析 peer）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createEmbeddingProvider } from "../../src/semantic/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKQ = resolve(HERE, "..", "..");
const RM_OPTS = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };
const NL = String.fromCharCode(10);

function runId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; return true; }
}

async function until(fn, timeout = 5000, label = "condition") {
  const deadline = Date.now() + timeout;
  let last;
  do {
    last = await fn();
    if (last) return last;
    await sleep(20);
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for " + label);
}

function packAndUnpack(base) {
  const packDir = join(base, "pack");
  mkdirSync(packDir, { recursive: true });
  const stdout = execFileSync('npm pack --json --pack-destination "' + packDir + '"', {
    cwd: WORKQ, encoding: "utf8", shell: true, windowsHide: true, maxBuffer: 32 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout);
  const info = Array.isArray(parsed) ? parsed[0] : parsed;
  assert.ok(info && info.filename, "npm pack --json must return a filename");
  const tgzName = String(info.filename);
  assert.ok(existsSync(join(packDir, tgzName)), "packed tarball exists");
  execFileSync("tar", ["-xzf", tgzName], { cwd: packDir, windowsHide: true });
  const extracted = join(packDir, "package");
  assert.ok(existsSync(extracted), "tarball extracts to package/");
  const installRoot = join(base, "install");
  mkdirSync(installRoot, { recursive: true });
  const packageDir = join(installRoot, "dsh-shiori");
  renameSync(extracted, packageDir);
  return { packDir, installRoot, packageDir, tgzName };
}

function linkNodeModules(installRoot) {
  const source = realpathSync(join(WORKQ, "node_modules"));
  const link = join(installRoot, "node_modules");
  assert.equal(existsSync(link), false, "junction link path must be fresh");
  symlinkSync(source, link, "junction");
  return link;
}

function removeJunctionIfPresent(link) {
  try {
    const st = lstatSync(link);
    if (st.isSymbolicLink()) unlinkSync(link);
    else rmSync(link, RM_OPTS);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function uninstallInstallRoot(installRoot) {
  const link = join(installRoot, "node_modules");
  removeJunctionIfPresent(link);
  rmSync(installRoot, RM_OPTS);
}

function snapshotTree(dir) {
  const out = new Map();
  if (!existsSync(dir)) return out;
  const walk = (abs, rel) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const childAbs = join(abs, entry.name);
      const childRel = rel ? rel + "/" + entry.name : entry.name;
      if (entry.isDirectory()) walk(childAbs, childRel);
      else if (entry.isFile()) out.set(childRel, createHash("sha256").update(readFileSync(childAbs)).digest("hex"));
    }
  };
  walk(dir, "");
  return out;
}

function sortedEntries(map) {
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function activeTimerCounts() {
  let timeouts = 0;
  let immediates = 0;
  for (const name of process.getActiveResourcesInfo()) {
    if (name === "Timeout") timeouts += 1;
    else if (name === "Immediate") immediates += 1;
  }
  return { timeouts, immediates };
}

async function waitUntilTimersAtMost(baseline, timeout = 3000) {
  let last = activeTimerCounts();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    last = activeTimerCounts();
    if (last.timeouts <= baseline.timeouts && last.immediates <= baseline.immediates) return last;
    await sleep(30);
  }
  return last;
}

function fakeBindingsFactory() {
  const registered = { sections: [], tools: [], waterfall: null, preStep: null, sessionEvents: null, disposed: 0 };
  const factory = () => ({
    registerSystemSection({ name }) { registered.sections.push(name); return true; },
    registerAssembleWaterfall(h) { registered.waterfall = h; return true; },
    registerPreStep(h) { registered.preStep = h; return true; },
    subscribeSessionEvents(l) { registered.sessionEvents = l; return true; },
    async registerTool() { registered.tools.push("t"); return true; },
    async loadCreateUserMessage() {
      return (input) => ({ id: "msg-" + Math.random().toString(16).slice(2, 10), role: "user", content: input.content, source: input.source });
    },
    disposeAll() {
      registered.disposed += 1;
      registered.sections = []; registered.tools = [];
      registered.waterfall = null; registered.preStep = null; registered.sessionEvents = null;
      return { disposed: true, errors: [] };
    },
    get diagnostics() {
      return { registeredSections: registered.sections, registeredTools: registered.tools, waterfall: true, preStep: true, sessionEvents: true };
    },
  });
  factory.registered = registered;
  return factory;
}

function fakeCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

function humanMessage(id, text) {
  return { id, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] };
}

const FAKE_RUNNER = [
  'import { appendFileSync } from "node:fs";',
  'import { setTimeout as wait } from "node:timers/promises";',
  'const record = (line) => appendFileSync(new URL("./events.txt", import.meta.url), line + String.fromCharCode(10));',
  'export async function load(config) {',
  '  record("load " + process.pid + " " + config.model + " " + config.dims);',
  '  await wait(40);',
  '  return {',
  '    async embed(text, { signal } = {}) {',
  '      signal?.throwIfAborted();',
  '      record("start " + process.pid + " " + text);',
  '      signal?.throwIfAborted();',
  '      return Float32Array.from({ length: config.dims }, (_, index) => index + text.length);',
  '    },',
  '    async dispose() {',
  '      record("dispose " + process.pid);',
  '    },',
  '  };',
  '}',
  '',
].join(NL);

function runHook(scriptPath, payload, env, cwd) {
  const res = spawnSync(process.execPath, [scriptPath], {
    cwd, env, input: JSON.stringify(payload) + NL, encoding: "utf8", timeout: 15000, windowsHide: true,
  });
  assert.equal(res.error, undefined, "hook spawn error: " + String(res.error));
  assert.equal(res.status, 0, "hook exit status must be 0; stderr=" + String(res.stderr));
  const lines = String(res.stdout).split(NL).map((line) => line.trim()).filter(Boolean);
  assert.equal(lines.length, 1, "hook stdout must be one JSON line; got: " + String(res.stdout));
  const json = JSON.parse(lines[0]);
  if (Number.isSafeInteger(res.pid)) assert.equal(alive(res.pid), false, "hook process must have exited");
  return json;
}

function spawnMcp(scriptPath, cwd, env) {
  const child = spawn(process.execPath, [scriptPath], {
    cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  const stderrChunks = [];
  child.stderr.on("data", (chunk) => stderrChunks.push(String(chunk)));
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  const rawLines = [];
  let exitOutcome = null;
  const exitPromise = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => {
      exitOutcome = { code, signal };
      for (const entry of pending.values()) entry.reject(new Error("MCP exited early code=" + code + " stderr=" + stderrChunks.join("")));
      pending.clear();
      resolveExit(exitOutcome);
    });
  });
  child.once("error", (error) => {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  });
  rl.on("line", (line) => {
    rawLines.push(line);
    let parsed;
    try { parsed = JSON.parse(line); } catch { return; }
    if (Object.hasOwn(parsed, "id") && pending.has(parsed.id)) {
      const entry = pending.get(parsed.id);
      pending.delete(parsed.id);
      entry.resolve(parsed);
    }
  });
  let nextId = 1;
  function request(method, params) {
    const id = nextId++;
    const message = { jsonrpc: "2.0", id, method };
    if (params !== undefined) message.params = params;
    return new Promise((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectRequest(new Error("MCP timeout for " + method + " stderr=" + stderrChunks.join("")));
      }, 10000);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolveRequest(value); },
        reject: (error) => { clearTimeout(timer); rejectRequest(error); },
      });
      child.stdin.write(JSON.stringify(message) + NL);
    });
  }
  function notify(method, params) {
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    child.stdin.write(JSON.stringify(message) + NL);
  }
  async function close() {
    try { child.stdin.end(); } catch { /* already closed */ }
    let timer = null;
    const timed = new Promise((resolveTimeout) => { timer = setTimeout(() => resolveTimeout({ timeout: true }), 10000); });
    const outcome = exitOutcome ?? await Promise.race([exitPromise, timed]);
    if (timer) clearTimeout(timer);
    rl.close();
    return outcome;
  }
  return { child, request, notify, close, rawLines, stderr: () => stderrChunks.join("") };
}

const POLICY_SOURCE = [
  'import fs from "node:fs";',
  'import path from "node:path";',
  '',
  'export function createBindingPolicy(cfg) {',
  '  const stateFile = cfg.stateFile;',
  '  const authWs = cfg.workspaceA;',
  '  function load() {',
  '    try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }',
  '    catch { return { epoch: 1, sessions: {}, revoked: {} }; }',
  '  }',
  '  function save(st) {',
  '    fs.mkdirSync(path.dirname(stateFile), { recursive: true });',
  '    fs.writeFileSync(stateFile, JSON.stringify(st, null, 2), "utf8");',
  '  }',
  '  return {',
  '    async preview(ctx) {',
  '      if (ctx.role !== "main" || ctx.workspace?.kind !== "single" || ctx.workspace?.path !== authWs) return { allowed: false, reason: "denied", binding: null };',
  '      return { allowed: true, reason: "preview", binding: { scopeId: "alpha", personaId: "alpha", epoch: load().epoch } };',
  '    },',
  '    async bind(ctx) {',
  '      if (ctx.role !== "main" || !ctx.sessionId || ctx.workspace?.kind !== "single" || ctx.workspace?.path !== authWs) return { allowed: false, reason: "denied", binding: null };',
  '      const st = load();',
  '      if (st.revoked[ctx.sessionId]) return { allowed: false, reason: "revoked", binding: null };',
  '      if (!st.sessions[ctx.sessionId]) {',
  '        st.sessions[ctx.sessionId] = { scopeId: "alpha", personaId: "alpha", epoch: st.epoch++, workspacePath: authWs };',
  '        save(st);',
  '      }',
  '      const b = st.sessions[ctx.sessionId];',
  '      return { allowed: true, reason: "bound", binding: { scopeId: b.scopeId, personaId: b.personaId, epoch: b.epoch } };',
  '    },',
  '    async authorize(ctx, request) {',
  '      const isPub = (request?.action === "read" || request?.action === "search") && request?.resource?.kind === "topic" && request?.resource?.visibility === "public";',
  '      if (ctx.role !== "main" || !ctx.sessionId || !ctx.rootSessionId) return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "non-main", binding: null };',
  '      if (!ctx.workspace || ctx.workspace.kind !== "single") return isPub ? { allowed: true, reason: "public-ws", binding: null } : { allowed: false, reason: "workspace-unverified", binding: null };',
  '      const st = load();',
  '      if (st.revoked[ctx.sessionId] || !st.sessions[ctx.sessionId]) return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "revoked-or-unbound", binding: null };',
  '      const b = st.sessions[ctx.sessionId];',
  '      if (ctx.workspace.kind !== "single" || ctx.workspace.path !== b.workspacePath) return isPub ? { allowed: true, reason: "public-ws-mismatch", binding: null } : { allowed: false, reason: "workspace-mismatch", binding: null };',
  '      return { allowed: true, reason: "ok", binding: { scopeId: b.scopeId, personaId: b.personaId, epoch: b.epoch } };',
  '    },',
  '    async switchPersona() { return { allowed: false, reason: "disabled", binding: null }; },',
  '  };',
  '}',
].join(NL);

test("T33-DSH：真实交付包安装→读写/注入→禁用停写停注入零遗留定时器→重启可读→卸载保留用户记忆", async () => {
  const base = mkdtempSync(join(tmpdir(), "shiori-t33-dsh-"));
  let installRoot = null;
  let junction = null;
  let controller = null;
  try {
    const unpacked = packAndUnpack(base);
    installRoot = unpacked.installRoot;
    const packageDir = unpacked.packageDir;
    junction = linkNodeModules(installRoot);
    const installedPkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
    assert.equal(installedPkg.name, "dsh-shiori");
    assert.ok(installedPkg.files.includes("antigravity"), "packed package.json files includes antigravity");
    assert.ok(existsSync(join(packageDir, "antigravity", "server.mjs")), "packed package contains native plugin");

    const { createShioriPluginController } = await import(pathToFileURL(join(packageDir, "src", "plugin", "controller.mjs")).href);
    assert.equal(typeof createShioriPluginController, "function");

    const dataRoot = join(base, "user-data");
    const stateRoot = join(base, "user-state");
    const settings = {
      mode: "active", allowActive: true, dataRoot, stateRoot,
      ownerId: "local", defaultPersona: "amber", l2: { enabled: true },
    };
    const tag = runId();
    const memoryMark = "T33-DSH-MEMORY-MARK-" + tag;
    const injectMark = "T33-DSH-INJECT-MARK-" + tag;
    const triggerWord = "T33TRIGGER" + tag.replace(/[^A-Za-z0-9]/g, "");

    const baseline = activeTimerCounts();
    const bindings1 = fakeBindingsFactory();
    controller = await createShioriPluginController(fakeCtx(), settings, { bindings: bindings1 });
    await controller.start();
    assert.ok(bindings1.registered.sections.length > 0, "start registers system prompt sections");
    assert.ok(bindings1.registered.tools.length > 0, "start registers management tools");
    assert.equal(typeof bindings1.registered.preStep, "function", "L2 enabled registers preStep");

    const trusted = { session: { id: "t33-dsh-session-" + tag }, source: "panel-rpc" };
    await controller.management.executeTool(trusted, { name: "memory_read", args: {} });
    const appendReceipt = await controller.management.executeTool(trusted, {
      name: "memory_append", args: { section: "T33 交付演练", content: memoryMark, operationId: "t33-append-" + tag },
    });
    assert.ok(appendReceipt && typeof appendReceipt === "object", "memory_append returns a receipt");
    const read1 = await controller.management.executeTool(trusted, { name: "memory_read", args: {} });
    assert.ok(read1 && typeof read1.content === "string" && read1.content.includes(memoryMark), "memory_read returns written memory mark");

    const savedSpark = await controller.management.executeTool(trusted, {
      name: "spark_save", args: { title: "T33 注入演练 " + tag, content: injectMark, triggers: [triggerWord], vitality: "evergreen" },
    });
    assert.ok(savedSpark && savedSpark.id, "spark_save returns card id");

    const preStep = bindings1.registered.preStep;
    const agent = { session: { id: "t33-dsh-session-" + tag } };
    const sourceMessage = humanMessage("t33-msg-1-" + tag, "触发词检查：" + triggerWord);
    const decision = await preStep({ agent, messages: [sourceMessage] }, async () => ({ kind: "enter", messages: [sourceMessage] }));
    assert.equal(decision.kind, "enter");
    assert.ok(decision.messages.length >= 2, "L2 recall appends an injected message");
    assert.equal(decision.messages[0], sourceMessage, "original user message stays intact");
    const injected = decision.messages[decision.messages.length - 1];
    assert.equal(injected.source?.kind, "shiori-sparks");
    assert.ok(injected.content[0].text.includes(injectMark), "injected recall contains saved spark content");

    const stopResult = await controller.stop();
    assert.equal(stopResult.stopped, true);
    assert.deepEqual(stopResult.errors, []);
    assert.equal(controller.diagnostics().started, false);
    assert.ok(bindings1.registered.disposed >= 1, "bindings disposed on stop");
    assert.deepEqual(bindings1.registered.tools, [], "tools unregistered on stop");
    assert.deepEqual(bindings1.registered.sections, [], "sections unregistered on stop");
    assert.equal(bindings1.registered.preStep, null, "preStep unregistered on stop");
    assert.equal(bindings1.registered.waterfall, null, "waterfall unregistered on stop");

    const snapshotAfterStop = snapshotTree(dataRoot);
    assert.ok(snapshotAfterStop.size > 0, "user data exists after stop");
    const coreBeforeRestart = readFileSync(join(dataRoot, "scopes", "amber", "core.md"));
    assert.ok(coreBeforeRestart.toString("utf8").includes(memoryMark), "core memory file contains written mark before restart");

    const afterStopMessage = humanMessage("t33-msg-2-" + tag, "after-disable " + triggerWord);
    const disabledDecision = await preStep({ agent, messages: [afterStopMessage] }, async () => ({ kind: "enter", messages: [afterStopMessage] }));
    assert.equal(disabledDecision.kind, "enter");
    assert.equal(disabledDecision.messages.length, 1, "disabled preStep must not inject");
    assert.equal(disabledDecision.messages[0], afterStopMessage);

    await sleep(350);
    const snapshotAfterWait = snapshotTree(dataRoot);
    assert.deepEqual(sortedEntries(snapshotAfterWait), sortedEntries(snapshotAfterStop), "no memory writes after disable");
    const afterTimers = await waitUntilTimersAtMost(baseline, 3000);
    assert.ok(afterTimers.timeouts <= baseline.timeouts, "leftover Timeout timers after stop: " + JSON.stringify({ baseline, afterTimers }));
    assert.ok(afterTimers.immediates <= baseline.immediates, "leftover Immediate handles after stop: " + JSON.stringify({ baseline, afterTimers }));

    controller = null;

    const baseline2 = activeTimerCounts();
    const bindings2 = fakeBindingsFactory();
    controller = await createShioriPluginController(fakeCtx(), settings, { bindings: bindings2 });
    await controller.start();
    assert.equal(typeof bindings2.registered.preStep, "function", "restarted controller re-registers preStep");
    const read2 = await controller.management.executeTool(trusted, { name: "memory_read", args: {} });
    assert.ok(read2.content.includes(memoryMark), "restart restores memory written before disable");
    const corePath = join(dataRoot, "scopes", "amber", "core.md");
    assert.ok(readFileSync(corePath, "utf8").includes(memoryMark), "core memory file readable after restart");
    const stop2 = await controller.stop();
    assert.equal(stop2.stopped, true);
    assert.deepEqual(stop2.errors, []);
    controller = null;
    const afterTimers2 = await waitUntilTimersAtMost(baseline2, 3000);
    assert.ok(afterTimers2.timeouts <= baseline2.timeouts, "leftover Timeout timers after restart stop: " + JSON.stringify({ baseline2, afterTimers2 }));
    assert.ok(afterTimers2.immediates <= baseline2.immediates, "leftover Immediate handles after restart stop: " + JSON.stringify({ baseline2, afterTimers2 }));

    const dataBeforeUninstall = snapshotTree(dataRoot);
    const coreBeforeUninstall = readFileSync(corePath);
    uninstallInstallRoot(installRoot);
    installRoot = null;
    junction = null;
    assert.equal(existsSync(packageDir), false, "uninstall removes installed package");
    const dataAfterUninstall = snapshotTree(dataRoot);
    assert.deepEqual(sortedEntries(dataAfterUninstall), sortedEntries(dataBeforeUninstall), "uninstall must preserve user data byte-identical");
    assert.ok(readFileSync(corePath).equals(coreBeforeUninstall), "core memory bytes unchanged after uninstall");
    assert.ok(readFileSync(corePath, "utf8").includes(memoryMark), "user memory mark readable after uninstall");
  } finally {
    if (controller) { try { await controller.stop(); } catch { /* already stopped */ } }
    if (junction) { try { removeJunctionIfPresent(junction); } catch { /* best effort */ } }
    if (installRoot) {
      try { removeJunctionIfPresent(join(installRoot, "node_modules")); rmSync(installRoot, RM_OPTS); } catch { /* best effort */ }
    }
    rmSync(base, RM_OPTS);
  }
});

test("T33-Antigravity：真实交付包原生插件安装→hook/MCP 正常响应→关闭零残留→卸载保留用户数据", async () => {
  const base = mkdtempSync(join(tmpdir(), "shiori-t33-ag-"));
  let installRoot = null;
  let junction = null;
  let mcp = null;
  try {
    const unpacked = packAndUnpack(base);
    installRoot = unpacked.installRoot;
    const packageDir = unpacked.packageDir;
    junction = linkNodeModules(installRoot);
    const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
    assert.ok(pkg.files.includes("antigravity"), "packed package.json files includes antigravity");

    const agDir = join(packageDir, "antigravity");
    for (const name of ["plugin.json", "hooks.json", "mcp_config.json", "hook.mjs", "server.mjs"]) {
      assert.ok(existsSync(join(agDir, name)), "packed native plugin file exists: antigravity/" + name);
    }
    const pluginJson = JSON.parse(readFileSync(join(agDir, "plugin.json"), "utf8"));
    assert.equal(pluginJson.name, "shiori");
    const hooksJson = JSON.parse(readFileSync(join(agDir, "hooks.json"), "utf8"));
    assert.ok(Array.isArray(hooksJson.shiori?.SessionStart) && hooksJson.shiori.SessionStart.length > 0);
    assert.ok(Array.isArray(hooksJson.shiori?.PreInvocation) && hooksJson.shiori.PreInvocation.length > 0);
    assert.equal(hooksJson.shiori.SessionStart[0].type, "command");
    assert.ok(String(hooksJson.shiori.SessionStart[0].command).includes("./hook.mjs"));
    const mcpJson = JSON.parse(readFileSync(join(agDir, "mcp_config.json"), "utf8"));
    assert.equal(mcpJson.mcpServers?.shiori?.command, "node");
    assert.ok(mcpJson.mcpServers.shiori.args.includes("./server.mjs"));
    for (const hostFile of ["src/host/antigravity-adapter.mjs", "src/host/antigravity-reader.mjs", "src/storage/lockfile.mjs"]) {
      assert.ok(existsSync(join(packageDir, hostFile)), "packed host module exists: " + hostFile);
    }

    const tag = runId();
    const personaMark = "PERSONA-ALPHA-MARK-" + tag;
    const coreMark = "CORE-ALPHA-MARK-" + tag;
    const publicMark = "PUBLIC-ONLY-CONTENT-" + tag;
    const dataRoot = join(base, "ag-data");
    mkdirSync(join(dataRoot, "persona"), { recursive: true });
    const personaFile = join(dataRoot, "persona", "alpha.md");
    const personaContent = "# Alpha T33 Persona" + NL + personaMark + NL;
    writeFileSync(personaFile, personaContent, "utf8");
    mkdirSync(join(dataRoot, "scopes", "alpha"), { recursive: true });
    const coreFile = join(dataRoot, "scopes", "alpha", "core.md");
    const coreContent = "# Core T33" + NL + coreMark + NL;
    writeFileSync(coreFile, coreContent, "utf8");
    mkdirSync(join(dataRoot, "scopes", "global", "topics"), { recursive: true });
    const publicFile = join(dataRoot, "scopes", "global", "topics", "pub-1.md");
    const publicContent = [
      "---", 'key: "pub-1"', 'title: "公开一"', 'summary: "公开摘要"',
      'updated: "2026-12-20T12:00:00.000Z"', 'scopeId: "global"', 'visibility: "public"', "---", publicMark, "",
    ].join(NL);
    writeFileSync(publicFile, publicContent, "utf8");

    const workspacePath = join(base, "workspace-A");
    mkdirSync(workspacePath, { recursive: true });
    const projA = realpathSync(workspacePath);
    const agStateDir = join(base, "ag-state");
    mkdirSync(agStateDir, { recursive: true });
    const policyModule = join(base, "t33-policy.mjs");
    const policyStateFile = join(base, "policy-state.json");
    writeFileSync(policyModule, POLICY_SOURCE, "utf8");

    const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SHIORI_")));
    const env = {
      ...baseEnv,
      SHIORI_DATA_ROOT: dataRoot,
      SHIORI_AG_STATE_DIR: agStateDir,
      SHIORI_POLICY_MODULE: policyModule,
      SHIORI_POLICY_CONFIG: JSON.stringify({ stateFile: policyStateFile, workspaceA: projA }),
      SHIORI_TOOL_MODE: "full",
    };

    const conversationId = "t33-ag-" + tag;
    const hookPayload = {
      hookEventName: "SessionStart",
      conversationId,
      rootConversationId: conversationId,
      workspacePaths: [projA],
    };
    const hookResult = runHook(join(agDir, "hook.mjs"), hookPayload, env, base);
    assert.ok(Array.isArray(hookResult.injectSteps) && hookResult.injectSteps.length > 0, "SessionStart hook injects steps: " + JSON.stringify(hookResult));
    assert.ok(JSON.stringify(hookResult.injectSteps).includes(personaMark), "hook injection includes synthesized persona mark");

    mcp = spawnMcp(join(agDir, "server.mjs"), agDir, env);
    const init = await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
    assert.equal(init.result.protocolVersion, "2024-11-05");
    assert.equal(init.result.serverInfo.name, "shiori");
    mcp.notify("notifications/initialized", {});
    const ping = await mcp.request("ping", {});
    assert.deepEqual(ping.result, {});
    const listed = await mcp.request("tools/list", {});
    const toolNames = listed.result.tools.map((tool) => tool.name);
    for (const name of ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read"]) {
      assert.ok(toolNames.includes(name), "MCP tools/list includes " + name + "; got " + toolNames.join(", "));
    }
    const meta = {
      "antigravity.google/conversation_id": conversationId,
      "antigravity.google/root_conversation_id": conversationId,
    };
    const soul = await mcp.request("tools/call", { name: "soul_read", arguments: {}, _meta: meta });
    assert.equal(soul.result?.isError, undefined, "soul_read succeeds: " + JSON.stringify(soul));
    assert.equal(soul.result.structuredContent.persona, "alpha");
    assert.ok(soul.result.structuredContent.content.includes(personaMark), "soul_read returns user persona body");
    const coreRead = await mcp.request("tools/call", { name: "memory_read", arguments: {}, _meta: meta });
    assert.equal(coreRead.result?.isError, undefined, "memory_read core succeeds: " + JSON.stringify(coreRead));
    assert.ok(coreRead.result.structuredContent.content.includes(coreMark), "memory_read returns core body");
    const publicRead = await mcp.request("tools/call", { name: "memory_read", arguments: { topic: "pub-1" }, _meta: meta });
    assert.equal(publicRead.result?.isError, undefined, "memory_read public topic succeeds: " + JSON.stringify(publicRead));
    assert.ok(publicRead.result.structuredContent.content.includes(publicMark), "memory_read returns public topic body");
    assert.ok(mcp.rawLines.length >= 6, "MCP stdout exposes protocol frames");
    for (const line of mcp.rawLines) {
      const frame = JSON.parse(line);
      assert.equal(frame.jsonrpc, "2.0");
    }

    const childPid = mcp.child.pid;
    const closed = await mcp.close();
    assert.equal(closed.timeout, undefined, "MCP server exits after stdin close; stderr=" + mcp.stderr());
    assert.equal(closed.code, 0, "MCP server exits with code 0; signal=" + String(closed.signal) + " stderr=" + mcp.stderr());
    await until(() => !alive(childPid), 5000, "MCP process termination");
    assert.equal(alive(childPid), false, "MCP child process leaves no residue");
    mcp = null;

    const dataBeforeUninstall = snapshotTree(dataRoot);
    assert.ok(dataBeforeUninstall.has("persona/alpha.md"));
    assert.ok(dataBeforeUninstall.has("scopes/alpha/core.md"));
    assert.ok(dataBeforeUninstall.has("scopes/global/topics/pub-1.md"));
    uninstallInstallRoot(installRoot);
    installRoot = null;
    junction = null;
    assert.equal(existsSync(packageDir), false, "uninstall removes installed native plugin package");
    const dataAfterUninstall = snapshotTree(dataRoot);
    assert.deepEqual(sortedEntries(dataAfterUninstall), sortedEntries(dataBeforeUninstall), "uninstall must preserve user data byte-identical");
    assert.equal(readFileSync(personaFile, "utf8"), personaContent, "persona file unchanged after uninstall");
    assert.equal(readFileSync(coreFile, "utf8"), coreContent, "core file unchanged after uninstall");
    assert.equal(readFileSync(publicFile, "utf8"), publicContent, "public topic file unchanged after uninstall");
  } finally {
    if (mcp) {
      try { if (alive(mcp.child.pid)) process.kill(mcp.child.pid, "SIGKILL"); } catch { /* already gone */ }
    }
    if (junction) { try { removeJunctionIfPresent(junction); } catch { /* best effort */ } }
    if (installRoot) {
      try { removeJunctionIfPresent(join(installRoot, "node_modules")); rmSync(installRoot, RM_OPTS); } catch { /* best effort */ }
    }
    rmSync(base, RM_OPTS);
  }
});

test("T33-共享推理：首客户端关闭后第二端仍可用，最后客户端断开按默认 120s 回收语义自动退出零孤儿", async () => {
  const base = mkdtempSync(join(tmpdir(), "shiori-t33-daemon-"));
  const runtimeDir = join(base, "runtime");
  mkdirSync(runtimeDir, { recursive: true });
  const runnerPath = join(runtimeDir, "fake-runner.mjs");
  writeFileSync(runnerPath, FAKE_RUNNER, "utf8");
  const eventsFile = join(runtimeDir, "events.txt");
  const local = { model: "fake/t33", dims: 4 };
  const daemon = { runtimeDir, runnerPath, timeoutMs: 8000, startupTimeoutMs: 8000, idleGraceMs: 600 };
  let client1 = null;
  let client2 = null;
  const knownPids = new Set();
  try {
    client1 = createEmbeddingProvider({ provider: "local", local }, { daemon });
    client2 = createEmbeddingProvider({ provider: "local", local }, { daemon });
    assert.ok(client1 && client2, "embedding providers created");

    const first = await client1.embed("first");
    assert.deepEqual([...first], [5, 6, 7, 8], "first client vector comes from fake runner");
    const stats1 = await client1.stats();
    const daemonPid = stats1.pid;
    assert.ok(Number.isSafeInteger(daemonPid) && alive(daemonPid), "daemon process is alive");
    knownPids.add(daemonPid);
    assert.equal(stats1.launcherPid, process.pid);
    assert.ok(stats1.activeConnections >= 1, "daemon has an active connection");

    const second = await client2.embed("second");
    assert.deepEqual([...second], [6, 7, 8, 9], "second client reuses same daemon");
    const stats2 = await client2.stats();
    assert.equal(stats2.pid, daemonPid, "both clients share one daemon process");
    assert.equal(stats2.loadCount, 1, "model loaded only once in shared daemon");
    assert.equal(stats2.activeConnections, 2, "two clients attached before first close");

    client1.close();
    client1 = null;
    const afterFirstClose = await until(async () => {
      const stats = await client2.stats();
      return stats.activeConnections === 1 ? stats : null;
    }, 5000, "first client detach");
    assert.equal(afterFirstClose.pid, daemonPid, "daemon stays alive while second client remains");
    assert.equal(alive(daemonPid), true, "daemon must not exit with a client still attached");

    const stillAlive = await client2.embed("still-alive");
    assert.deepEqual([...stillAlive], [11, 12, 13, 14], "second client keeps getting responses after first closes");
    const stats3 = await client2.stats();
    assert.equal(stats3.pid, daemonPid);
    assert.equal(stats3.loadCount, 1, "no reload after first client closed");

    client2.close();
    client2 = null;
    await until(() => !alive(daemonPid), 8000, "idle daemon exit after last client closes");
    assert.equal(alive(daemonPid), false, "daemon exits on idle grace after last client disconnects");
    const events = readFileSync(eventsFile, "utf8");
    assert.ok(events.includes("load " + daemonPid + " fake/t33 4"), "fake runner loaded with expected config");
    assert.ok(events.includes("dispose " + daemonPid), "fake runner disposed on daemon shutdown");
    const leftovers = readdirSync(runtimeDir).filter((name) => name.endsWith(".json") || name.endsWith(".lock"));
    assert.deepEqual(leftovers, [], "expired daemon endpoint/lock files are removed");
    for (const pid of knownPids) assert.equal(alive(pid), false, "no orphan daemon process remains: " + pid);

    const clientCode = readFileSync(join(WORKQ, "src", "semantic", "daemon", "client.mjs"), "utf8");
    const serverCode = readFileSync(join(WORKQ, "src", "semantic", "daemon", "server.mjs"), "utf8");
    const defaultCode = (source) => source.split(NL)
      .filter((line) => {
        const trimmed = line.trim();
        return trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*");
      }).join(NL);
    assert.ok(defaultCode(clientCode).includes("idleGraceMs = 120_000"), "client production default idleGraceMs is 120_000ms");
    assert.ok(defaultCode(serverCode).includes("idleGraceMs = 120_000"), "server production default idleGraceMs is 120_000ms");
  } finally {
    try { client1?.close(); } catch { /* closed */ }
    try { client2?.close(); } catch { /* closed */ }
    if (existsSync(runtimeDir)) {
      for (const name of readdirSync(runtimeDir)) {
        if (!name.endsWith(".json")) continue;
        try {
          const meta = JSON.parse(readFileSync(join(runtimeDir, name), "utf8"));
          if (Number.isSafeInteger(meta.pid)) knownPids.add(meta.pid);
        } catch { /* racing or invalid */ }
      }
    }
    for (const pid of knownPids) {
      if (!alive(pid)) continue;
      try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
      try { await until(() => !alive(pid), 2000, "cleanup daemon exit"); } catch { /* best effort */ }
    }
    rmSync(base, RM_OPTS);
  }
});

test("T33-verify：scripts/verify-package.mjs 全部检查项通过且无个人数据/凭据/实验夹具", () => {
  const res = spawnSync(process.execPath, ["scripts/verify-package.mjs"], {
    cwd: WORKQ, encoding: "utf8", timeout: 240000, windowsHide: true,
  });
  const stdout = String(res.stdout ?? "");
  const output = stdout + String(res.stderr ?? "");
  assert.equal(res.status, 0, "verify-package must exit 0; output tail=" + output.slice(-2500));
  assert.ok(output.includes("verify-package: all checks passed"), "verify-package reports all checks passed");
  const lines = stdout.split(NL).map((line) => line.trim());
  const passNames = lines.filter((line) => line.startsWith("[PASS] "))
    .map((line) => line.slice(7).split(" (")[0].trim());
  const expected = [
    "package.json", "cordis.patch.yml", "client bundle", "relative imports", "machine paths",
    "antigravity package", "antigravity imports", "release privacy", "tarball", "tarball collect",
  ];
  for (const name of expected) {
    assert.ok(passNames.includes(name), "verify-package missing PASS line for " + name + "; got " + passNames.join(", "));
  }
  assert.equal(lines.some((line) => line.startsWith("[FAIL] ")), false, "verify-package has no FAIL lines");
  assert.equal(output.includes("[pending-from-P]"), false, "current tree has no pending P imports");
});

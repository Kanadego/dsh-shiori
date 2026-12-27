// 0.7-02 (T04/T07/T08) · Antigravity 原生插件清单、Hook 子进程与标准输入输出 MCP 传输测试。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { comparableRoot } from "../../src/storage/path-canon.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const PLUGIN_SRC_DIR = path.join(REPO_ROOT, "antigravity");
const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

async function copyPluginToTemp(baseDir) {
  const pluginDir = path.join(baseDir, ".agents", "plugins", "shiori");
  await fsp.mkdir(pluginDir, { recursive: true });
  for (const name of ["plugin.json", "hooks.json", "mcp_config.json", "hook.mjs", "server.mjs"]) {
    await fsp.copyFile(path.join(PLUGIN_SRC_DIR, name), path.join(pluginDir, name));
  }
  return pluginDir;
}

function runHookProcess(pluginDir, payload, env = {}) {
  const res = spawnSync(process.execPath, ["./hook.mjs"], {
    cwd: pluginDir,
    env: { ...process.env, SHIORI_REPO_ROOT: REPO_ROOT, ...env },
    input: `${JSON.stringify(payload)}\n`,
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, `hook stderr: ${res.stderr}`);
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 1, `hook stdout 必须只有一行 JSON，实际: ${res.stdout}`);
  return JSON.parse(lines[0]);
}

function spawnMcpProcess(pluginDir, env = {}) {
  const child = spawn(process.execPath, ["./server.mjs"], {
    cwd: pluginDir,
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
      }, 10_000);
      pending.set(id, (resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    });
  }

  function notify(method, params) {
    const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  function sendRaw(text) {
    child.stdin.write(text);
  }

  async function close() {
    child.stdin.end();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
    });
    rl.close();
  }

  return {
    child,
    rawLines,
    stderrChunks,
    request,
    notify,
    sendRaw,
    close,
  };
}

test("原生插件清单：plugin.json / hooks.json / mcp_config.json 结构与相对路径校验", async () => {
  const pluginJson = JSON.parse(await fsp.readFile(path.join(PLUGIN_SRC_DIR, "plugin.json"), "utf8"));
  const hooksJson = JSON.parse(await fsp.readFile(path.join(PLUGIN_SRC_DIR, "hooks.json"), "utf8"));
  const mcpJson = JSON.parse(await fsp.readFile(path.join(PLUGIN_SRC_DIR, "mcp_config.json"), "utf8"));

  assert.equal(pluginJson.name, "shiori");
  assert.ok(Array.isArray(hooksJson.shiori?.SessionStart));
  assert.ok(Array.isArray(hooksJson.shiori?.PreInvocation));
  assert.equal(hooksJson.shiori.SessionStart[0].type, "command");
  assert.match(hooksJson.shiori.SessionStart[0].command, /\.\/hook\.mjs/);
  assert.equal(mcpJson.mcpServers?.shiori?.command, "node");
  assert.deepEqual(mcpJson.mcpServers?.shiori?.args, ["./server.mjs"]);
  for (const text of [JSON.stringify(pluginJson), JSON.stringify(hooksJson), JSON.stringify(mcpJson)]) {
    assert.equal(/[A-Za-z]:\\/.test(text), false, "配置文件不得包含硬编码盘符路径");
  }
});

test("独立临时目录：无策略时默认拒私有，MCP 握手/枚举/只读调用/拒写与 stdout 协议纯净", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-mcp-nopolicy-"));
  try {
    const pluginDir = await copyPluginToTemp(base);
    const dataRoot = path.join(base, "data");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "A"), { recursive: true }).then(() => path.join(base, "A")));
    await fsp.mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha", "utf8");
    await fsp.mkdir(path.join(dataRoot, "scopes", "global", "topics"), { recursive: true });
    await fsp.writeFile(
      path.join(dataRoot, "scopes", "global", "topics", "pub-1.md"),
      '---\nkey: "pub-1"\ntitle: "公开一"\nsummary: "公开摘要"\nupdated: "2026-12-20T12:00:00.000Z"\nscopeId: "global"\nvisibility: "public"\n---\nPUBLIC-ONLY-CONTENT\n',
      "utf8",
    );

    // 独立包缺策略时 hook 拒绝绑定并输出 {}
    const hookOut = runHookProcess(pluginDir, {
      hookEventName: "SessionStart",
      conversationId: "s-1",
      rootConversationId: "s-1",
      workspacePaths: [projA],
    }, { SHIORI_DATA_ROOT: dataRoot });
    assert.deepEqual(hookOut, {});

    const mcp = spawnMcpProcess(pluginDir, { SHIORI_DATA_ROOT: dataRoot, SHIORI_TOOL_MODE: "standard" });
    try {
      const init = await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
      assert.equal(init.result.protocolVersion, "2024-11-05");
      assert.equal(init.result.serverInfo.name, "shiori");

      // notification 不产生回包
      mcp.notify("notifications/initialized", {});
      const ping = await mcp.request("ping", {});
      assert.deepEqual(ping.result, {});

      const list = await mcp.request("tools/list", {});
      const toolNames = list.result.tools.map((t) => t.name);
      assert.deepEqual(toolNames, ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read"]);

      const resources = await mcp.request("resources/list", {});
      assert.deepEqual(resources.result.resources, []);

      // 缺策略时私有读返回 isError: true
      const soulDenied = await mcp.request("tools/call", {
        name: "soul_read",
        arguments: {},
        _meta: {
          "antigravity.google/conversation_id": "s-1",
          "antigravity.google/root_conversation_id": "s-1",
        },
      });
      assert.equal(soulDenied.result.isError, true);
      assert.equal(soulDenied.result.structuredContent.error.code, "UNAUTHORIZED");

      // 公开 Topic 仍可只读
      const pubOk = await mcp.request("tools/call", {
        name: "memory_read",
        arguments: { topic: "pub-1" },
        _meta: {},
      });
      assert.equal(pubOk.result.isError, undefined);
      assert.match(pubOk.result.structuredContent.content, /PUBLIC-ONLY-CONTENT/);

      // 写工具与伪造参数被后端以 -32602 拒绝
      const writeRejected = await mcp.request("tools/call", {
        name: "memory_rewrite",
        arguments: { content: "evil" },
        _meta: {
          "antigravity.google/conversation_id": "s-1",
          "antigravity.google/root_conversation_id": "s-1",
        },
      });
      assert.equal(writeRejected.error.code, -32602);

      const spoofRejected = await mcp.request("tools/call", {
        name: "memory_read",
        arguments: { scopeId: "alpha" },
        _meta: {},
      });
      assert.equal(spoofRejected.error.code, -32602);

      // 非法 JSON 行返回 -32700 而不崩溃
      const parseErrPromise = new Promise((resolve) => {
        const origCount = mcp.rawLines.length;
        const timer = setInterval(() => {
          if (mcp.rawLines.length > origCount) {
            clearInterval(timer);
            resolve(JSON.parse(mcp.rawLines[mcp.rawLines.length - 1]));
          }
        }, 10);
      });
      mcp.sendRaw("{broken json\n");
      const parseErr = await parseErrPromise;
      assert.equal(parseErr.error.code, -32700);

      // stdout 全行均为合法 JSON-RPC 2.0 协议帧
      assert.ok(mcp.rawLines.length >= 8);
      for (const line of mcp.rawLines) {
        const frame = JSON.parse(line);
        assert.equal(frame.jsonrpc, "2.0");
      }
    } finally {
      await mcp.close();
    }
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

test("跨进程复用绑定：严格 workspace 校验策略下 Hook -> 独立 MCP 进程全私有读取 -> 首轮去重 -> 撤权阻断", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-xproc-"));
  try {
    const pluginDir = await copyPluginToTemp(base);
    const dataRoot = path.join(base, "data");
    const agStateDir = path.join(base, "ag-state");
    const policyStateFile = path.join(base, "policy-bindings.json");
    const policyModFile = path.join(base, "test-policy-mod.mjs");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "A"), { recursive: true }).then(() => path.join(base, "A")));

    await fsp.mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha Cross-Process", "utf8");
    await fsp.mkdir(path.join(dataRoot, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "# Core Cross-Process", "utf8");
    await fsp.writeFile(
      path.join(dataRoot, "scopes", "alpha", "topics", "topic-a.md"),
      '---\nkey: "topic-a"\ntitle: "跨进程专题"\nsummary: "测试跨进程读取"\nupdated: "2026-12-20T12:00:00.000Z"\nscopeId: "alpha"\n---\nCROSS-PROCESS-SECRET\n',
      "utf8",
    );
    await fsp.mkdir(path.join(dataRoot, "scopes", "global", "topics"), { recursive: true });
    await fsp.writeFile(
      path.join(dataRoot, "scopes", "global", "topics", "pub-xproc.md"),
      '---\nkey: "pub-xproc"\ntitle: "跨进程公开"\nsummary: "未绑定只读公开"\nupdated: "2026-12-20T12:00:00.000Z"\nscopeId: "global"\nvisibility: "public"\n---\nPUBLIC-XPROC\n',
      "utf8",
    );
    await fsp.mkdir(path.join(dataRoot, "sparks", "scopes", "alpha"), { recursive: true });
    await fsp.writeFile(
      path.join(dataRoot, "sparks", "scopes", "alpha", "sparks.json"),
      JSON.stringify({
        kind: "shiori-sparks-scope",
        schemaVersion: 1,
        scopeId: "alpha",
        generation: 0,
        cards: {
          "spk-xproc-1": {
            id: "spk-xproc-1",
            scopeId: "alpha",
            revision: 1,
            title: "跨进程闪回",
            summary: "跨进程测试卡",
            triggers: ["跨进程"],
            entities: [],
            links: [],
            content: "SPARK-XPROC-BODY",
            vitality: "evergreen",
            state: "active",
            createdAt: "2026-12-20T12:00:00.000Z",
            updatedAt: "2026-12-20T12:00:00.000Z",
            archivedAt: null,
            supersedes: null,
            supersededBy: null,
            hitCount: 0,
            lastHitAt: null,
            useCount: 0,
            lastUsedAt: null,
          },
        },
        ops: {},
        feedback: {},
      }, null, 2),
      "utf8",
    );

    // 严格遵守公共约定 ctx.workspace 的跨进程持久化测试策略（遇 workspace unknown/multi 必拒私有）
    const policySource = `
import fs from "node:fs";
import path from "node:path";

export function createBindingPolicy(cfg) {
  const stateFile = cfg.stateFile;
  const authWs = cfg.workspaceA;
  function load() {
    try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
    catch { return { epoch: 1, sessions: {}, revoked: {} }; }
  }
  function save(st) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(st, null, 2), "utf8");
  }
  return {
    async preview(ctx) {
      if (ctx.role !== "main" || ctx.workspace?.kind !== "single" || ctx.workspace?.path !== authWs) {
        return { allowed: false, reason: "denied", binding: null };
      }
      return { allowed: true, reason: "preview", binding: { scopeId: "alpha", personaId: "alpha", epoch: load().epoch } };
    },
    async bind(ctx) {
      if (ctx.role !== "main" || !ctx.sessionId || ctx.workspace?.kind !== "single" || ctx.workspace?.path !== authWs) {
        return { allowed: false, reason: "denied", binding: null };
      }
      const st = load();
      if (st.revoked[ctx.sessionId]) return { allowed: false, reason: "revoked", binding: null };
      if (!st.sessions[ctx.sessionId]) {
        st.sessions[ctx.sessionId] = { scopeId: "alpha", personaId: "alpha", epoch: st.epoch++, workspacePath: authWs };
        save(st);
      }
      const { scopeId, personaId, epoch } = st.sessions[ctx.sessionId];
      return { allowed: true, reason: "bound", binding: { scopeId, personaId, epoch } };
    },
    async authorize(ctx, request) {
      const isPub = (request?.action === "read" || request?.action === "search")
        && request?.resource?.kind === "topic" && request?.resource?.visibility === "public";
      if (ctx.role !== "main" || !ctx.sessionId || !ctx.rootSessionId) {
        return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "non-main", binding: null };
      }
      if (!ctx.workspace || ctx.workspace.kind === "unknown" || ctx.workspace.kind === "multi") {
        return isPub ? { allowed: true, reason: "public-unknown-ws", binding: null } : { allowed: false, reason: "workspace-unverified", binding: null };
      }
      const st = load();
      if (st.revoked[ctx.sessionId] || !st.sessions[ctx.sessionId]) {
        return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "revoked-or-unbound", binding: null };
      }
      const b = st.sessions[ctx.sessionId];
      if (ctx.workspace.kind !== "single" || ctx.workspace.path !== b.workspacePath) {
        return isPub ? { allowed: true, reason: "public-ws-mismatch", binding: null } : { allowed: false, reason: "workspace-mismatch", binding: null };
      }
      return { allowed: true, reason: "ok", binding: { scopeId: b.scopeId, personaId: b.personaId, epoch: b.epoch } };
    },
    async switchPersona() {
      return { allowed: false, reason: "disabled", binding: null };
    },
  };
}
`;
    await fsp.writeFile(policyModFile, policySource, "utf8");

    const env = {
      SHIORI_DATA_ROOT: dataRoot,
      SHIORI_AG_STATE_DIR: agStateDir,
      SHIORI_POLICY_MODULE: policyModFile,
      SHIORI_POLICY_CONFIG: JSON.stringify({ stateFile: policyStateFile, workspaceA: projA }),
      SHIORI_TOOL_MODE: "full",
    };

    // 1) Hook 子进程 SessionStart 完成绑定并注入
    const hookStart = runHookProcess(pluginDir, {
      hookEventName: "SessionStart",
      conversationId: "xproc-s1",
      rootConversationId: "xproc-s1",
      workspacePaths: [projA],
    }, env);
    assert.match(hookStart.injectSteps[0].systemMessage.systemMessage, /Alpha Cross-Process/);

    // 2) 首轮 PreInvocation(invocationNum=0, initialNumSteps=1) 与未变更的后续正常轮均不重复注入；压缩时才重注完整基线
    const hookTurn1Step1 = runHookProcess(pluginDir, {
      hookEventName: "PreInvocation",
      conversationId: "xproc-s1",
      rootConversationId: "xproc-s1",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 1,
    }, env);
    assert.deepEqual(hookTurn1Step1, {});

    const hookTurn2 = runHookProcess(pluginDir, {
      hookEventName: "PreInvocation",
      conversationId: "xproc-s1",
      rootConversationId: "xproc-s1",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 3,
    }, env);
    assert.deepEqual(hookTurn2, {});

    const hookCompact = runHookProcess(pluginDir, {
      hookEventName: "PreInvocation",
      lifecycle: "compact",
      conversationId: "xproc-s1",
      rootConversationId: "xproc-s1",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 4,
    }, env);
    assert.match(hookCompact.injectSteps[0].systemMessage.systemMessage, /Alpha Cross-Process/);

    // 3) 独立 MCP 子进程跨进程复用已绑定可信 workspace，通过实时复查并读取全套私有资源
    const mcp = spawnMcpProcess(pluginDir, env);
    try {
      await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
      const metaA = {
        "antigravity.google/conversation_id": "xproc-s1",
        "antigravity.google/root_conversation_id": "xproc-s1",
      };

      const soul = await mcp.request("tools/call", { name: "soul_read", arguments: {}, _meta: metaA });
      assert.equal(soul.result.isError, undefined);
      assert.equal(soul.result.structuredContent.persona, "alpha");
      assert.match(soul.result.structuredContent.content, /Alpha Cross-Process/);

      const coreRead = await mcp.request("tools/call", { name: "memory_read", arguments: {}, _meta: metaA });
      assert.equal(coreRead.result.isError, undefined);
      assert.match(coreRead.result.structuredContent.content, /Core Cross-Process/);

      const topicRead = await mcp.request("tools/call", { name: "memory_read", arguments: { topic: "topic-a" }, _meta: metaA });
      assert.equal(topicRead.result.isError, undefined);
      assert.match(topicRead.result.structuredContent.content, /CROSS-PROCESS-SECRET/);

      const searchPriv = await mcp.request("tools/call", { name: "memory_search", arguments: { query: "跨进程" }, _meta: metaA });
      assert.equal(searchPriv.result.isError, undefined);
      assert.equal(searchPriv.result.structuredContent.matches.some((m) => m.key === "topic-a"), true);

      const sparkRead = await mcp.request("tools/call", { name: "spark_read", arguments: { id: "spk-xproc-1" }, _meta: metaA });
      assert.equal(sparkRead.result.isError, undefined);
      assert.equal(sparkRead.result.structuredContent.content, "SPARK-XPROC-BODY");

      // 未经过 SessionStart 绑定的会话直接调用 MCP：无 boundWorkspace 且策略拒私有，搜索降级仅公开
      const metaUnbound = {
        "antigravity.google/conversation_id": "xproc-unbound",
        "antigravity.google/root_conversation_id": "xproc-unbound",
      };
      const unboundSoul = await mcp.request("tools/call", { name: "soul_read", arguments: {}, _meta: metaUnbound });
      assert.equal(unboundSoul.result.isError, true);
      assert.equal(unboundSoul.result.structuredContent.error.code, "UNAUTHORIZED");
      const unboundSearch = await mcp.request("tools/call", { name: "memory_search", arguments: { query: "跨进程" }, _meta: metaUnbound });
      assert.deepEqual(unboundSearch.result.structuredContent.matches.map((m) => m.key), ["pub-xproc"]);

      // 模型参数夹带 workspace 企图伪造授权：直接 -32602 拒绝
      const spoofWs = await mcp.request("tools/call", {
        name: "soul_read",
        arguments: { workspace: projA },
        _meta: metaUnbound,
      });
      assert.equal(spoofWs.error.code, -32602);

      // 4) 撤权后 MCP 与 Hook 均立即阻断（不走缓存）
      const st = JSON.parse(await fsp.readFile(policyStateFile, "utf8"));
      st.revoked["xproc-s1"] = true;
      await fsp.writeFile(policyStateFile, JSON.stringify(st, null, 2), "utf8");

      const afterRevokeMcp = await mcp.request("tools/call", {
        name: "memory_read",
        arguments: { topic: "topic-a" },
        _meta: metaA,
      });
      assert.equal(afterRevokeMcp.result.isError, true);
      assert.equal(afterRevokeMcp.result.structuredContent.error.code, "UNAUTHORIZED");
    } finally {
      await mcp.close();
    }

    const hookAfterRevoke = runHookProcess(pluginDir, {
      hookEventName: "PreInvocation",
      conversationId: "xproc-s1",
      rootConversationId: "xproc-s1",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 5,
    }, env);
    assert.deepEqual(hookAfterRevoke, {});
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

test("R1/R2/R3 跨进程同 stateDir 跨库、跨 storeId、Windows 混合大小写默认 libraryId 与重授恢复边界", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-xproc-iso-"));
  try {
    const pluginDir = await copyPluginToTemp(base);
    const agStateDir = path.join(base, "shared-ag-state");
    const lib1Root = path.join(base, "Lib_First_Mixed");
    const lib2Root = path.join(base, "Lib_Second_Mixed");
    const policyStateFile = path.join(base, "policy-multi.json");
    const policyModFile = path.join(base, "policy-multi.mjs");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "A"), { recursive: true }).then(() => path.join(base, "A")));

    await fsp.mkdir(path.join(lib1Root, "persona"), { recursive: true });
    await fsp.mkdir(path.join(lib1Root, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.writeFile(path.join(lib1Root, "persona", "alpha.md"), "# CARD-FIRST-LIB", "utf8");
    await fsp.writeFile(path.join(lib1Root, "scopes", "alpha", "core.md"), "# CORE-FIRST-LIB", "utf8");

    await fsp.mkdir(path.join(lib2Root, "persona"), { recursive: true });
    await fsp.mkdir(path.join(lib2Root, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.writeFile(path.join(lib2Root, "persona", "alpha.md"), "# CARD-SECOND-LIB", "utf8");
    await fsp.writeFile(path.join(lib2Root, "scopes", "alpha", "core.md"), "# CORE-SECOND-LIB", "utf8");
    await fsp.writeFile(
      path.join(lib2Root, "scopes", "alpha", "topics", "priv-2.md"),
      '---\nkey: "priv-2"\ntitle: "二库私有"\nsummary: "二库私有摘要"\nupdated: "2026-12-20T12:00:00.000Z"\nscopeId: "alpha"\n---\nLIB2-PRIVATE-BODY\n',
      "utf8",
    );

    const realLib1 = await fsp.realpath(lib1Root);
    const realLib2 = await fsp.realpath(lib2Root);
    const expectedLib1 = createHash("sha256").update(comparableRoot(realLib1), "utf8").digest("hex");
    const expectedLib2 = createHash("sha256").update(comparableRoot(realLib2), "utf8").digest("hex");

    const multiPolicySource = `
import fs from "node:fs";
import path from "node:path";

export function createBindingPolicy(cfg) {
  const stateFile = cfg.stateFile;
  const authWs = cfg.workspaceA;
  function load() {
    try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
    catch { return { epoch: 1, bindings: {}, revoked: {} }; }
  }
  function save(st) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(st, null, 2), "utf8");
  }
  function bKey(ctx) {
    return JSON.stringify([ctx.libraryId, ctx.storeId, ctx.sessionId, ctx.rootSessionId]);
  }
  return {
    async preview() { return { allowed: false, reason: "n/a", binding: null }; },
    async bind(ctx) {
      if (ctx.role !== "main" || !ctx.sessionId || !ctx.libraryId || ctx.workspace?.kind !== "single" || ctx.workspace?.path !== authWs) {
        return { allowed: false, reason: "denied", binding: null };
      }
      const st = load();
      const k = bKey(ctx);
      if (st.revoked[k]) return { allowed: false, reason: "revoked", binding: null };
      if (!st.bindings[k]) {
        st.bindings[k] = { scopeId: "alpha", personaId: "alpha", epoch: st.epoch++, workspacePath: authWs, libraryId: ctx.libraryId };
        save(st);
      }
      const b = st.bindings[k];
      return { allowed: true, reason: "bound", binding: { scopeId: b.scopeId, personaId: b.personaId, epoch: b.epoch } };
    },
    async authorize(ctx, request) {
      const isPub = (request?.action === "read" || request?.action === "search")
        && request?.resource?.kind === "topic" && request?.resource?.visibility === "public";
      if (ctx.role !== "main" || !ctx.sessionId || !ctx.rootSessionId) {
        return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "non-main", binding: null };
      }
      if (!ctx.workspace || ctx.workspace.kind !== "single") {
        return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "workspace-unknown", binding: null };
      }
      const st = load();
      const k = bKey(ctx);
      if (st.revoked[k] || !st.bindings[k]) {
        return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "revoked-or-unbound", binding: null };
      }
      const b = st.bindings[k];
      if (b.workspacePath !== ctx.workspace.path || b.libraryId !== ctx.libraryId) {
        return isPub ? { allowed: true, reason: "public", binding: null } : { allowed: false, reason: "mismatch", binding: null };
      }
      return { allowed: true, reason: "ok", binding: { scopeId: b.scopeId, personaId: b.personaId, epoch: b.epoch } };
    },
    async switchPersona() { return { allowed: false, reason: "disabled", binding: null }; },
  };
}
`;
    await fsp.writeFile(policyModFile, multiPolicySource, "utf8");

    const baseEnv = {
      SHIORI_AG_STATE_DIR: agStateDir,
      SHIORI_POLICY_MODULE: policyModFile,
      SHIORI_POLICY_CONFIG: JSON.stringify({ stateFile: policyStateFile, workspaceA: projA }),
      SHIORI_TOOL_MODE: "standard",
    };
    // 故意不设 SHIORI_LIBRARY_ID，验证默认派生与混合大小写
    const envLib1 = { ...baseEnv, SHIORI_DATA_ROOT: lib1Root, SHIORI_STORE_ID: "store-1" };
    const envLib2 = {
      ...baseEnv,
      SHIORI_DATA_ROOT: process.platform === "win32" ? lib2Root.toUpperCase() : lib2Root,
      SHIORI_STORE_ID: "store-1",
    };
    const envLib2Store2 = { ...baseEnv, SHIORI_DATA_ROOT: lib2Root, SHIORI_STORE_ID: "store-2" };

    // 1) Lib1 绑定 s-shared 与 s-only-1
    const h1 = runHookProcess(pluginDir, {
      hookEventName: "SessionStart",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
    }, envLib1);
    assert.match(h1.injectSteps[0].systemMessage.systemMessage, /CARD-FIRST-LIB/);
    runHookProcess(pluginDir, {
      hookEventName: "SessionStart",
      conversationId: "s-only-1",
      rootConversationId: "s-only-1",
      workspacePaths: [projA],
    }, envLib1);

    // 2) Lib2 同会话 s-shared 绑定（共用 stateDir，不传 SHIORI_LIBRARY_ID），绝不串入 Lib1 人设
    const h2 = runHookProcess(pluginDir, {
      hookEventName: "SessionStart",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
    }, envLib2);
    const msg2 = h2.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg2, /CARD-SECOND-LIB/);
    assert.match(msg2, /CORE-SECOND-LIB/);
    assert.doesNotMatch(msg2, /CARD-FIRST-LIB/);

    // 首轮 initialNumSteps=1 去重消费（不重复注入）
    const h2Dedup = runHookProcess(pluginDir, {
      hookEventName: "PreInvocation",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 1,
    }, envLib2);
    assert.deepEqual(h2Dedup, {});

    // 核对 policyStateFile 落盘的 libraryId 精确等于 comparableRoot(realpath(dataRoot)) 的 SHA-256
    const persisted = JSON.parse(await fsp.readFile(policyStateFile, "utf8"));
    const keys = Object.keys(persisted.bindings);
    assert.equal(keys.some((k) => k.includes(expectedLib1)), true);
    assert.equal(keys.some((k) => k.includes(expectedLib2)), true);

    // 3) 独立 MCP 子进程接入 Lib2（大小写路径变体）读私有，且拒绝未在 Lib2 绑定的 s-only-1
    const mcp2 = spawnMcpProcess(pluginDir, { ...envLib2, SHIORI_DATA_ROOT: lib2Root.toLowerCase() });
    try {
      await mcp2.request("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
      const soul2 = await mcp2.request("tools/call", {
        name: "soul_read",
        arguments: {},
        _meta: { "antigravity.google/conversation_id": "s-shared", "antigravity.google/root_conversation_id": "s-shared" },
      });
      assert.match(soul2.result.structuredContent.content, /CARD-SECOND-LIB/);
      assert.doesNotMatch(soul2.result.structuredContent.content, /CARD-FIRST-LIB/);

      const topic2 = await mcp2.request("tools/call", {
        name: "memory_read",
        arguments: { topic: "priv-2" },
        _meta: { "antigravity.google/conversation_id": "s-shared", "antigravity.google/root_conversation_id": "s-shared" },
      });
      assert.match(topic2.result.structuredContent.content, /LIB2-PRIVATE-BODY/);

      // s-only-1 未在 Lib2 绑定，绝不能借用 Lib1 的 boundWorkspace
      const deniedOnly1 = await mcp2.request("tools/call", {
        name: "soul_read",
        arguments: {},
        _meta: { "antigravity.google/conversation_id": "s-only-1", "antigravity.google/root_conversation_id": "s-only-1" },
      });
      assert.equal(deniedOnly1.result.isError, true);
      assert.equal(deniedOnly1.result.structuredContent.error.code, "UNAUTHORIZED");
    } finally {
      await mcp2.close();
    }

    // 4) 同库跨 storeId（store-2）：不复用 store-1 去重/锁存，磁盘更新人设后 store-2 取新版、store-1 仍保旧版
    await fsp.writeFile(path.join(lib2Root, "persona", "alpha.md"), "# CARD-SECOND-V2", "utf8");
    const h2Store2 = runHookProcess(pluginDir, {
      hookEventName: "SessionStart",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
    }, envLib2Store2);
    assert.match(h2Store2.injectSteps[0].systemMessage.systemMessage, /CARD-SECOND-V2/);

    const h2Store1Steady = runHookProcess(pluginDir, {
      hookEventName: "PreInvocation",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 3,
    }, envLib2);
    assert.deepEqual(h2Store1Steady, {});

    const h2Store1Next = runHookProcess(pluginDir, {
      hookEventName: "PreInvocation",
      lifecycle: "compact",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 4,
    }, envLib2);
    assert.match(h2Store1Next.injectSteps[0].systemMessage.systemMessage, /CARD-SECOND-LIB/);
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

// 0.7-02 (T04/T07/T08) · Antigravity 宿主适配层、纯只读读取器与真实 0.6 控制器互操作单测。

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { comparableRoot } from "../../src/storage/path-canon.mjs";

import { createShioriPluginController } from "../../src/plugin/controller.mjs";
import { createAntigravityReader } from "../../src/host/antigravity-reader.mjs";
import {
  createAntigravityAdapter,
  extractHookContext,
  extractMcpContext,
  normalizeWorkspacePaths,
  READ_ONLY_TOOL_NAMES,
  FORBIDDEN_WRITE_OR_ADMIN_TOOLS,
} from "../../src/host/antigravity-adapter.mjs";

const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

function createMemoryBindingPolicy({
  defaultByWorkspace = new Map(),
  globalDefault = null,
  revokedSessions = new Set(),
  minEpoch = 0,
} = {}) {
  const bindings = new Map();
  let epochCounter = Math.max(1, minEpoch);
  const calls = { preview: 0, bind: 0, authorize: 0, switchPersona: 0 };

  function resolveWorkspacePersona(workspace) {
    if (!workspace || workspace.kind === "unknown" || workspace.kind === "multi") {
      return { ok: false, reason: `workspace-${workspace?.kind ?? "missing"}` };
    }
    if (workspace.kind === "none") {
      return { ok: true, personaId: globalDefault, scopeId: globalDefault ?? "global" };
    }
    if (defaultByWorkspace.has(workspace.path)) {
      const personaId = defaultByWorkspace.get(workspace.path);
      return { ok: true, personaId, scopeId: personaId ?? "global" };
    }
    return { ok: false, reason: "workspace-not-authorized" };
  }

  return {
    calls,
    bindings,
    setDefault(workspacePath, personaId) {
      defaultByWorkspace.set(workspacePath, personaId);
    },
    revokeSession(sessionId) {
      revokedSessions.add(sessionId);
    },
    bumpMinEpoch(nextMin) {
      minEpoch = nextMin;
    },
    async preview(ctx) {
      calls.preview += 1;
      if (ctx.role !== "main" || !ctx.sessionId || !ctx.rootSessionId) {
        return { allowed: false, reason: "non-main-or-missing-identity", binding: null };
      }
      const resolved = resolveWorkspacePersona(ctx.workspace);
      if (!resolved.ok) {
        return { allowed: false, reason: resolved.reason, binding: null };
      }
      return {
        allowed: true,
        reason: "preview",
        binding: { scopeId: resolved.scopeId, personaId: resolved.personaId, epoch: epochCounter },
      };
    },
    async bind(ctx) {
      calls.bind += 1;
      if (ctx.role !== "main" || !ctx.sessionId || !ctx.rootSessionId) {
        return { allowed: false, reason: "non-main-or-missing-identity", binding: null };
      }
      if (revokedSessions.has(ctx.sessionId)) {
        return { allowed: false, reason: "revoked", binding: null };
      }
      if (bindings.has(ctx.sessionId)) {
        const existing = bindings.get(ctx.sessionId);
        if (ctx.workspace.kind !== "unknown" && existing.workspacePath !== (ctx.workspace.path ?? null)) {
          revokedSessions.add(ctx.sessionId);
          return { allowed: false, reason: "workspace-changed", binding: null };
        }
        return { allowed: true, reason: "existing-binding", binding: { ...existing.binding } };
      }
      const resolved = resolveWorkspacePersona(ctx.workspace);
      if (!resolved.ok) {
        return { allowed: false, reason: resolved.reason, binding: null };
      }
      const binding = {
        scopeId: resolved.scopeId,
        personaId: resolved.personaId,
        epoch: epochCounter++,
      };
      bindings.set(ctx.sessionId, {
        binding,
        workspacePath: ctx.workspace.path ?? null,
      });
      return { allowed: true, reason: "bound", binding: { ...binding } };
    },
    async authorize(ctx, request) {
      calls.authorize += 1;
      const isPublicTopic = (request?.action === "read" || request?.action === "search")
        && request?.resource?.kind === "topic"
        && request?.resource?.visibility === "public";

      if (request?.action === "write" || request?.action === "resolve" || request?.action === "manage") {
        return { allowed: false, reason: "readonly", binding: null };
      }
      if (ctx.role !== "main" || !ctx.sessionId || !ctx.rootSessionId) {
        return isPublicTopic
          ? { allowed: true, reason: "public-only", binding: null }
          : { allowed: false, reason: "denied-role-or-identity", binding: null };
      }
      if (revokedSessions.has(ctx.sessionId)) {
        return isPublicTopic
          ? { allowed: true, reason: "public-after-revoke", binding: null }
          : { allowed: false, reason: "revoked", binding: null };
      }
      if (!ctx.workspace || ctx.workspace.kind === "unknown" || ctx.workspace.kind === "multi") {
        return isPublicTopic
          ? { allowed: true, reason: `public-workspace-${ctx.workspace?.kind ?? "missing"}`, binding: null }
          : { allowed: false, reason: `workspace-${ctx.workspace?.kind ?? "missing"}`, binding: null };
      }
      const record = bindings.get(ctx.sessionId);
      if (!record) {
        return isPublicTopic
          ? { allowed: true, reason: "public-unbound", binding: null }
          : { allowed: false, reason: "unbound", binding: null };
      }
      if (ctx.workspace.kind === "none" && record.workspacePath !== null) {
        return isPublicTopic
          ? { allowed: true, reason: "public-workspace-mismatch", binding: null }
          : { allowed: false, reason: "workspace-mismatch", binding: null };
      }
      if (ctx.workspace.kind === "single" && record.workspacePath !== ctx.workspace.path) {
        return isPublicTopic
          ? { allowed: true, reason: "public-workspace-mismatch", binding: null }
          : { allowed: false, reason: "workspace-mismatch", binding: null };
      }
      if (record.binding.epoch < minEpoch) {
        return isPublicTopic
          ? { allowed: true, reason: "public-epoch-expired", binding: null }
          : { allowed: false, reason: "epoch-revoked", binding: null };
      }
      if (request?.expectedEpoch != null && request.expectedEpoch !== record.binding.epoch) {
        return { allowed: false, reason: "expected-epoch-mismatch", binding: null };
      }
      return { allowed: true, reason: "authorized", binding: { ...record.binding } };
    },
    async switchPersona() {
      calls.switchPersona += 1;
      return { allowed: false, reason: "disabled", binding: null };
    },
  };
}

function fakeBindingsFactory() {
  const registered = { tools: [], sections: [], waterfall: null, preStep: null, sessionEvents: null };
  const factory = () => ({
    registerSystemSection(def) { registered.sections.push(def); return true; },
    registerAssembleWaterfall(fn) { registered.waterfall = fn; return true; },
    registerPreStep(fn) { registered.preStep = fn; return true; },
    subscribeSessionEvents(fn) { registered.sessionEvents = fn; return true; },
    async registerTool(def) { registered.tools.push(def); return true; },
    async loadCreateUserMessage() { return (msg) => msg; },
    disposeAll() {
      registered.tools = [];
      registered.sections = [];
      return { disposed: true, errors: [] };
    },
    get diagnostics() {
      return {
        registeredSections: registered.sections.map((d) => d?.name),
        registeredTools: registered.tools,
        waterfall: true,
        preStep: true,
        sessionEvents: true,
      };
    },
  });
  factory.registered = registered;
  return factory;
}

function fakeCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

async function listTree(root) {
  const out = [];
  async function walk(dir, rel) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
    catch (err) { if (err?.code === "ENOENT") return; throw err; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(`${nextRel}/`);
        await walk(full, nextRel);
      } else {
        const st = await fsp.stat(full);
        out.push(`${nextRel}:${st.size}:${Math.trunc(st.mtimeMs)}`);
      }
    }
  }
  await walk(root, "");
  return out;
}

test("上下文提取：公共约定字段、缺失 null、工作区四态与 Junction 别名规范化", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-ctx-"));
  try {
    const projA = path.join(base, "proj-a");
    const projB = path.join(base, "proj-b");
    const linkA = path.join(base, "link-a");
    const linkB = path.join(base, "link-b");
    const filePath = path.join(base, "not-a-dir.txt");
    await fsp.mkdir(projA, { recursive: true });
    await fsp.mkdir(projB, { recursive: true });
    await fsp.writeFile(filePath, "hello", "utf8");

    const linkType = process.platform === "win32" ? "junction" : "dir";
    await fsp.symlink(projA, linkA, linkType);
    await fsp.symlink(projB, linkB, linkType);

    const realA = await fsp.realpath(projA);
    const realB = await fsp.realpath(projB);

    assert.deepEqual(normalizeWorkspacePaths([projA]), { kind: "single", path: realA });
    assert.deepEqual(normalizeWorkspacePaths([linkA]), { kind: "single", path: realA });
    assert.deepEqual(normalizeWorkspacePaths([linkB]), { kind: "single", path: realB });
    assert.deepEqual(normalizeWorkspacePaths([]), { kind: "none" });
    assert.deepEqual(normalizeWorkspacePaths(undefined), { kind: "unknown" });
    assert.deepEqual(normalizeWorkspacePaths([projA, projB]), { kind: "multi", paths: [realA, realB] });
    assert.deepEqual(normalizeWorkspacePaths([projA, linkA]), { kind: "multi", paths: [realA, realA] });
    assert.deepEqual(normalizeWorkspacePaths(["relative/path"]), { kind: "unknown" });
    assert.deepEqual(normalizeWorkspacePaths([filePath]), { kind: "unknown" });
    assert.deepEqual(normalizeWorkspacePaths([null]), { kind: "unknown" });
    if (process.platform === "win32") {
      assert.deepEqual(normalizeWorkspacePaths([path.toNamespacedPath(projA)]), { kind: "unknown" });
    }

    const hookCtx = extractHookContext(
      {
        hookEventName: "SessionStart",
        conversationId: "conv-1",
        rootConversationId: "conv-1",
        workspacePaths: [linkA],
      },
      { libraryId: "lib-1", storeId: "store-1" },
    );
    assert.deepEqual(hookCtx, {
      libraryId: "lib-1",
      host: "antigravity",
      storeId: "store-1",
      sessionId: "conv-1",
      rootSessionId: "conv-1",
      role: "main",
      workspace: { kind: "single", path: realA },
      event: "session-start",
      turnId: null,
    });

    const subHookCtx = extractHookContext({
      hookEventName: "PreInvocation",
      conversationId: "sub-1",
      rootConversationId: "conv-1",
      parentConversationId: "conv-1",
      workspacePaths: [projA],
      initialNumSteps: 3,
    });
    assert.equal(subHookCtx.role, "subagent");
    assert.equal(subHookCtx.event, "turn");
    assert.equal(subHookCtx.turnId, "step:3");
    assert.equal(subHookCtx.libraryId, null);

    // 侧栏与全页场景：缺 root_conversation_id 或缺全部 ID 一律降权为 unknown。
    const sidebarCtx = extractMcpContext({ "antigravity.google/conversation_id": "conv-1" });
    assert.equal(sidebarCtx.sessionId, "conv-1");
    assert.equal(sidebarCtx.rootSessionId, null);
    assert.equal(sidebarCtx.role, "unknown");
    assert.equal(sidebarCtx.workspace.kind, "unknown");

    const fullPageCtx = extractMcpContext({});
    assert.equal(fullPageCtx.sessionId, null);
    assert.equal(fullPageCtx.rootSessionId, null);
    assert.equal(fullPageCtx.role, "unknown");
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

test("T04 缺策略默认拒私有；预览无副作用；新会话取默认；禁中途切卡；无目录取全局空白", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-t04-"));
  try {
    const dataRoot = path.join(base, "data");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "A"), { recursive: true }).then(() => path.join(base, "A")));
    const projB = await fsp.realpath(await fsp.mkdir(path.join(base, "B"), { recursive: true }).then(() => path.join(base, "B")));
    await fsp.mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha Persona\nAlpha rule", "utf8");
    await fsp.writeFile(path.join(dataRoot, "persona", "beta.md"), "# Beta Persona\nBeta rule", "utf8");

    const reader = createAntigravityReader({ dataRoot });

    // 0) 明确无目录（[]）在初装空白库时使用全局默认（空白无注入）
    const blankPolicy = createMemoryBindingPolicy({ defaultByWorkspace: new Map(), globalDefault: null });
    const blankAdapter = createAntigravityAdapter({ bindingPolicy: blankPolicy, reader, toolMode: "standard" });
    const startBlank = await blankAdapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-blank",
      rootConversationId: "s-blank",
      workspacePaths: [],
    });
    assert.equal(startBlank.decision, "bound-empty");
    assert.deepEqual(startBlank.hookResult, {});

    await fsp.mkdir(path.join(dataRoot, "scopes", "global", "topics"), { recursive: true });
    await fsp.writeFile(
      path.join(dataRoot, "scopes", "global", "topics", "pub-guide.md"),
      '---\nkey: "pub-guide"\ntitle: "公开指南"\nsummary: "所有人可读"\nupdated: "2026-12-20T12:00:00.000Z"\nscopeId: "global"\nvisibility: "public"\n---\nPublic guide body.\n',
      "utf8",
    );

    // 1) 独立包缺策略时默认拒绝私有访问，仅公开 Topic 可读。
    const noPolicyAdapter = createAntigravityAdapter({ bindingPolicy: null, reader, toolMode: "standard" });
    const noPolicyHook = await noPolicyAdapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-nopolicy",
      rootConversationId: "s-nopolicy",
      workspacePaths: [projA],
    });
    assert.deepEqual(noPolicyHook.hookResult, {});
    assert.equal(noPolicyHook.decision, "missing-policy");
    await assert.rejects(
      () => noPolicyAdapter.executeTool("soul_read", {}, {
        "antigravity.google/conversation_id": "s-nopolicy",
        "antigravity.google/root_conversation_id": "s-nopolicy",
      }),
      (err) => err.code === "UNAUTHORIZED",
    );
    const pubReadNoPolicy = await noPolicyAdapter.executeTool("memory_read", { topic: "pub-guide" }, {});
    assert.equal(pubReadNoPolicy.content, "Public guide body.\n");

    // 2) 注入策略：预览无副作用、默认值变更只影响新会话、禁止中途切卡、无目录全局空白。
    const policy = createMemoryBindingPolicy({
      defaultByWorkspace: new Map([[projA, "alpha"]]),
      globalDefault: null,
    });
    const adapter = createAntigravityAdapter({ bindingPolicy: policy, reader, toolMode: "full" });

    const previewRes = await adapter.preview({
      hookEventName: "SessionStart",
      conversationId: "s-1",
      rootConversationId: "s-1",
      workspacePaths: [projA],
    });
    assert.equal(previewRes.allowed, true);
    assert.equal(previewRes.binding.personaId, "alpha");
    assert.equal(policy.bindings.size, 0, "preview 不得持久化创建绑定");

    // 开会话 s-1 -> 绑定 alpha
    const start1 = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-1",
      rootConversationId: "s-1",
      workspacePaths: [projA],
    });
    assert.equal(start1.decision, "bound");
    assert.match(start1.hookResult.injectSteps[0].systemMessage.systemMessage, /Alpha Persona/);

    // 修改默认卡为 beta，s-1 不受影响；新会话 s-2 取 beta
    policy.setDefault(projA, "beta");
    const soul1 = await adapter.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-1",
      "antigravity.google/root_conversation_id": "s-1",
    });
    assert.equal(soul1.persona, "alpha");

    await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-2",
      rootConversationId: "s-2",
      workspacePaths: [projA],
    });
    const soul2 = await adapter.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-2",
      "antigravity.google/root_conversation_id": "s-2",
    });
    assert.equal(soul2.persona, "beta");

    // Antigravity 禁用中途切卡，后端明确拒绝且未调用策略切卡
    const sw = await adapter.switchPersona(extractHookContext({ conversationId: "s-1", rootConversationId: "s-1" }), "beta");
    assert.equal(sw.allowed, false);
    assert.equal(sw.reason, "antigravity-mid-session-switch-disabled");
    assert.equal(policy.calls.switchPersona, 0);

    // 明确无目录（[]）使用全局默认（无私人人设，且仅包含全局公开索引）
    const startNone = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-none",
      rootConversationId: "s-none",
      workspacePaths: [],
    });
    assert.equal(startNone.decision, "bound");
    const soulNone = await adapter.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-none",
      "antigravity.google/root_conversation_id": "s-none",
    });
    assert.equal(soulNone.exists, false);
    assert.equal(soulNone.persona, "none");

    // 未授权 B / 多根 / 缺目录均拒绝私有读取
    const startMulti = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-multi",
      rootConversationId: "s-multi",
      workspacePaths: [projA, projB],
    });
    assert.equal(startMulti.decision, "unbound");
    await assert.rejects(
      () => adapter.executeTool("soul_read", {}, {
        "antigravity.google/conversation_id": "s-multi",
        "antigravity.google/root_conversation_id": "s-multi",
      }),
      (err) => err.code === "UNAUTHORIZED",
    );
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

test("T07 真实 0.6 控制器单写 + Antigravity 只读侧同库读取（无第二席位、无回写）+ 跨界/子代理/伪造降权", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-t07-"));
  let dshController = null;
  try {
    const dataRoot = path.join(base, "data");
    const stateRoot = path.join(base, "dsh-state");
    const agStateDir = path.join(base, "ag-state");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "proj-a"), { recursive: true }).then(() => path.join(base, "proj-a")));
    const projB = await fsp.realpath(await fsp.mkdir(path.join(base, "proj-b"), { recursive: true }).then(() => path.join(base, "proj-b")));
    const linkToB = path.join(base, "alias-to-b");
    await fsp.symlink(projB, linkToB, process.platform === "win32" ? "junction" : "dir");

    // 预置合成数据：alpha/beta 人设、core、Spark、公开 Topic 与私有 Topic
    await fsp.mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha\nAL-BASE-V1", "utf8");
    await fsp.writeFile(path.join(dataRoot, "persona", "beta.md"), "# Beta\nBE-BASE-V1", "utf8");
    await fsp.mkdir(path.join(dataRoot, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "# Alpha Core\nRule 1", "utf8");
    await fsp.mkdir(path.join(dataRoot, "scopes", "global", "topics"), { recursive: true });
    await fsp.writeFile(
      path.join(dataRoot, "scopes", "global", "topics", "public-p.md"),
      '---\nkey: "public-p"\ntitle: "公开专题 P"\nsummary: "子代理与降权可见"\nupdated: "2026-12-20T12:00:00.000Z"\nscopeId: "global"\nvisibility: "public"\n---\nPUBLIC-P-BODY-MARKER\n',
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
          "spk-alpha-01": {
            id: "spk-alpha-01",
            scopeId: "alpha",
            revision: 1,
            title: "秘密闪回",
            summary: "仅 A 可读",
            triggers: ["暗号"],
            entities: [],
            links: [],
            content: "SPARK-ALPHA-SECRET-BODY",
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
          "spk-alpha-cold": {
            id: "spk-alpha-cold",
            scopeId: "alpha",
            revision: 1,
            title: "冷秘密闪回",
            summary: "仅 A 可冷搜",
            triggers: ["秘密"],
            entities: [],
            links: [],
            content: "COLD-SPARK-ALPHA",
            vitality: "ephemeral",
            state: "archived",
            createdAt: "2026-12-20T12:00:00.000Z",
            updatedAt: "2026-12-20T12:00:00.000Z",
            archivedAt: "2026-12-20T12:00:00.000Z",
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

    await fsp.mkdir(stateRoot, { recursive: true });
    const bindings = fakeBindingsFactory();
    dshController = await createShioriPluginController(fakeCtx(), {
      mode: "active",
      allowActive: true,
      writeMode: "seat",
      toolMode: "standard",
      dataRoot,
      stateRoot,
      ownerId: "local",
      defaultPersona: "alpha",
      sessionPersonas: [{ sessionId: "dsh-s1", persona: "alpha" }],
      organize: { enabled: false },
      forgetting: { enabled: false },
      l2: { enabled: false },
      semantic: { provider: "none" },
    }, { bindings });
    await dshController.start();

    const topicCreate = bindings.registered.tools.find((t) => t.name === "topic_create");
    const memoryAppend = bindings.registered.tools.find((t) => t.name === "memory_append");
    assert.ok(topicCreate && memoryAppend);

    const reader = createAntigravityReader({ dataRoot });
    const policy = createMemoryBindingPolicy({ defaultByWorkspace: new Map([[projA, "alpha"]]) });
    const adapter = createAntigravityAdapter({
      bindingPolicy: policy,
      reader,
      toolMode: "full",
      libraryId: "lib-t07",
      storeId: "ag-store",
      stateDir: agStateDir,
    });

    // A 命中：SessionStart 先绑定初始库，随后 DSH 写入新专题
    const startA = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "ag-a1",
      rootConversationId: "ag-a1",
      workspacePaths: [projA],
    });
    assert.equal(startA.decision, "bound");
    assert.doesNotMatch(startA.hookResult.injectSteps[0].systemMessage.systemMessage, /secret-a/);

    const dshExec = { agent: { session: { id: "dsh-s1" } } };
    await topicCreate.execute({
      topic: "secret-a",
      title: "DSH 写入的私有专题",
      summary: "仅授权项目 A 可见",
      operationId: "op-dsh-create-1",
    }, dshExec);
    await memoryAppend.execute({
      topic: "secret-a",
      section: "跨端测试",
      content: "DSH-COMMITTED-MARKER-07",
      operationId: "op-dsh-append-1",
    }, dshExec);
    const submittedAt = new Date().toISOString();

    // 验证 DSH 占了一个座位；删除 state/current.json 以证明只读侧不回写指针
    const seatsBefore = await fsp.readdir(path.join(dataRoot, ".shiori-seats"));
    assert.equal(seatsBefore.length, 1, "DSH 应占一个唯一写席位");
    const seatIdentityBefore = JSON.parse(
      await fsp.readFile(path.join(dataRoot, ".shiori-seats", seatsBefore[0]), "utf8"),
    );
    await fsp.rm(path.join(dataRoot, "state", "current.json"), { force: true });
    const treeBeforeRead = await listTree(dataRoot);
    const businessTreeBefore = treeBeforeRead.filter((entry) => !entry.startsWith(".shiori-seats/"));

    const readA = await adapter.executeTool("memory_read", { topic: "secret-a" }, {
      "antigravity.google/conversation_id": "ag-a1",
      "antigravity.google/root_conversation_id": "ag-a1",
    });
    assert.match(readA.content, /DSH-COMMITTED-MARKER-07/);

    const preA = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "ag-a1",
      rootConversationId: "ag-a1",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 1,
    });
    assert.equal(preA.decision, "injected");
    assert.match(preA.hookResult.injectSteps[0].systemMessage.systemMessage, /secret-a/);
    assert.ok(submittedAt <= preA.timing.readAt);
    assert.ok(preA.timing.readAt <= preA.timing.injectedAt);

    // 核心验证：只读侧不得开第二写席位、不得初始化文件、不得回写 state/current.json
    // 允许原活着的 DSH 席位正常心跳续期（mtime/renewedAt 刷新），分别校验席位成员身份与业务文件树。
    const seatsAfter = await fsp.readdir(path.join(dataRoot, ".shiori-seats"));
    assert.deepEqual(seatsAfter, seatsBefore, "Antigravity 只读侧不得开第二写席位");
    const seatIdentityAfter = JSON.parse(
      await fsp.readFile(path.join(dataRoot, ".shiori-seats", seatsAfter[0]), "utf8"),
    );
    assert.equal(seatIdentityAfter.pid, seatIdentityBefore.pid, "既有 DSH 席位持有进程不得变化");
    assert.equal(seatIdentityAfter.token, seatIdentityBefore.token, "既有 DSH 席位令牌不得变化");
    const treeAfterRead = await listTree(dataRoot);
    const businessTreeAfter = treeAfterRead.filter((entry) => !entry.startsWith(".shiori-seats/"));
    assert.deepEqual(businessTreeAfter, businessTreeBefore, "Antigravity 只读侧不得写入 dataRoot 业务文件或回写指针");

    // B 项目（及指向 B 的 junction 别名）：未授权，无法读私有内容，仅可见公开 Topic
    const startB = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "ag-b1",
      rootConversationId: "ag-b1",
      workspacePaths: [linkToB],
    });
    assert.equal(startB.decision, "denied");
    assert.deepEqual(startB.hookResult, {});
    await assert.rejects(
      () => adapter.executeTool("memory_read", { topic: "secret-a" }, {
        "antigravity.google/conversation_id": "ag-b1",
        "antigravity.google/root_conversation_id": "ag-b1",
      }),
      (err) => err.code === "UNAUTHORIZED",
    );
    const searchB = await adapter.executeTool("memory_search", { query: "专题", includeArchived: true }, {
      "antigravity.google/conversation_id": "ag-b1",
      "antigravity.google/root_conversation_id": "ag-b1",
    });
    assert.deepEqual(searchB.matches.map((m) => m.key), ["public-p"]);

    // 全页（缺所有 ID）与侧栏（缺 root_conversation_id）：降权仅公开，不泄漏私有数据
    const fullPageReadPub = await adapter.executeTool("memory_read", { topic: "public-p" }, {});
    assert.match(fullPageReadPub.content, /PUBLIC-P-BODY-MARKER/);
    await assert.rejects(
      () => adapter.executeTool("memory_read", { topic: "secret-a" }, {}),
      (err) => err.code === "UNAUTHORIZED",
    );
    const sidebarSearch = await adapter.executeTool("memory_search", { query: "专题 秘密", includeArchived: true }, {
      "antigravity.google/conversation_id": "ag-a1",
    });
    assert.deepEqual(sidebarSearch.matches.map((m) => m.key), ["public-p"]);

    // A 命中 Spark 只读与图谱摘要（不含私有卡 ID/正文）
    const sparkA = await adapter.executeTool("spark_read", { id: "spk-alpha-01" }, {
      "antigravity.google/conversation_id": "ag-a1",
      "antigravity.google/root_conversation_id": "ag-a1",
    });
    assert.equal(sparkA.content, "SPARK-ALPHA-SECRET-BODY");
    const graphA = await adapter.executeTool("spark_graph", {}, {
      "antigravity.google/conversation_id": "ag-a1",
      "antigravity.google/root_conversation_id": "ag-a1",
    });
    assert.equal(graphA.ok, true);
    assert.equal(graphA.summary.nodes, 1);
    assert.equal(JSON.stringify(graphA).includes("spk-alpha-01"), false);

    const subPre = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "ag-sub-1",
      rootConversationId: "ag-a1",
      parentConversationId: "ag-a1",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 1,
    });
    assert.deepEqual(subPre.hookResult, {});
    assert.equal(subPre.decision, "skipped");

    const subMeta = {
      "antigravity.google/conversation_id": "ag-sub-1",
      "antigravity.google/root_conversation_id": "ag-a1",
      "antigravity.google/parent_conversation_id": "ag-a1",
    };
    await assert.rejects(() => adapter.executeTool("soul_read", {}, subMeta), (err) => err.code === "UNAUTHORIZED");
    await assert.rejects(() => adapter.executeTool("memory_read", {}, subMeta), (err) => err.code === "UNAUTHORIZED");
    await assert.rejects(() => adapter.executeTool("memory_read", { topic: "secret-a" }, subMeta), (err) => err.code === "UNAUTHORIZED");
    await assert.rejects(() => adapter.executeTool("spark_read", { id: "spk-alpha-01" }, subMeta), (err) => err.code === "UNAUTHORIZED");
    await assert.rejects(() => adapter.executeTool("spark_graph", {}, subMeta), (err) => err.code === "UNAUTHORIZED");

    const subPubRead = await adapter.executeTool("memory_read", { topic: "public-p" }, subMeta);
    assert.match(subPubRead.content, /PUBLIC-P-BODY-MARKER/);
    const subList = await adapter.executeTool("memory_list_topics", {}, subMeta);
    assert.deepEqual(subList.topics.map((t) => t.key), ["public-p"]);

    // 伪造身份字段：模型传 scopeId/persona/sessionId 一律被拒
    await assert.rejects(
      () => adapter.executeTool("memory_read", { topic: "secret-a", scopeId: "alpha" }, subMeta),
      (err) => err.code === "INVALID_INPUT",
    );
    await assert.rejects(
      () => adapter.executeTool("soul_read", { sessionId: "ag-a1" }, subMeta),
      (err) => err.code === "INVALID_INPUT",
    );

    // 写工具/切卡/授权在工具列表不可见且后端强制拒绝
    const exposedNames = adapter.listTools().map((t) => t.name);
    for (const forbidden of FORBIDDEN_WRITE_OR_ADMIN_TOOLS) {
      assert.equal(exposedNames.includes(forbidden), false, `不得暴露 ${forbidden}`);
      await assert.rejects(
        () => adapter.executeTool(forbidden, {}, {
          "antigravity.google/conversation_id": "ag-a1",
          "antigravity.google/root_conversation_id": "ag-a1",
        }),
        (err) => err.code === "FORBIDDEN",
      );
    }

    // 再次确认磁盘未受任何只读/拒绝尝试影响（允许原活着的 DSH 席位心跳续期）
    const seatsFinal = await fsp.readdir(path.join(dataRoot, ".shiori-seats"));
    assert.deepEqual(seatsFinal, seatsBefore, "Antigravity 拒绝路径不得开第二写席位");
    const seatIdentityFinal = JSON.parse(
      await fsp.readFile(path.join(dataRoot, ".shiori-seats", seatsFinal[0]), "utf8"),
    );
    assert.equal(seatIdentityFinal.pid, seatIdentityBefore.pid);
    assert.equal(seatIdentityFinal.token, seatIdentityBefore.token);
    const businessTreeFinal = (await listTree(dataRoot)).filter((entry) => !entry.startsWith(".shiori-seats/"));
    assert.deepEqual(businessTreeFinal, businessTreeBefore);
  } finally {
    if (dshController) await dshController.stop();
    await fsp.rm(base, RM_OPTS);
  }
});

test("T08 重开/换模型/压缩跨实例重建复用绑定并复核权限；首轮(initialNumSteps=1)不重注；新人设仅新会话采用；撤权阻断", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-t08-"));
  try {
    const dataRoot = path.join(base, "data");
    const agStateDir = path.join(base, "ag-state");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "A"), { recursive: true }).then(() => path.join(base, "A")));
    await fsp.mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha V1", "utf8");
    await fsp.mkdir(path.join(dataRoot, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "# Core V1", "utf8");

    const reader = createAntigravityReader({ dataRoot });
    const policy = createMemoryBindingPolicy({ defaultByWorkspace: new Map([[projA, "alpha"]]) });
    const adapter1 = createAntigravityAdapter({ bindingPolicy: policy, reader, toolMode: "standard", stateDir: agStateDir });

    const start = await adapter1.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
    });
    assert.equal(start.decision, "bound");
    assert.match(start.hookResult.injectSteps[0].systemMessage.systemMessage, /Alpha V1/);

    // 真实观测首轮形态：SessionStart 注入后首个 PreInvocation 为 invocationNum=0, initialNumSteps=1，不得重复注入
    const firstTurnStep1 = await adapter1.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 1,
    });
    assert.equal(firstTurnStep1.decision, "dedup-session-start");
    assert.deepEqual(firstTurnStep1.hookResult, {});

    // 同轮后续 model call（invocationNum > 0）不重复注入
    const turn0Inv1 = await adapter1.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
      invocationNum: 1,
      initialNumSteps: 1,
    });
    assert.deepEqual(turn0Inv1.hookResult, {});

    // 真正下一用户轮：人设与 Core 均未变化且无 Spark 命中，不得重复全量注入
    const nextUserTurn = await adapter1.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 3,
    });
    assert.equal(nextUserTurn.decision, "dedup-unchanged");
    assert.deepEqual(nextUserTurn.hookResult, {});

    // 外部编辑人设与 Core 为 V2
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha V2", "utf8");
    await fsp.writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "# Core V2", "utf8");

    // 真正重建新的 adapter 实例（模拟桌面重开/换模型进程重建，仅共享 stateDir 与持久化 policy）
    const adapter2 = createAntigravityAdapter({
      bindingPolicy: policy,
      reader: createAntigravityReader({ dataRoot }),
      toolMode: "standard",
      stateDir: agStateDir,
    });
    const authBeforeReopen = policy.calls.authorize;

    // 重开 SessionStart：复用绑定与锁存人设 V1，同时因 Core 变成 V2 而同步最新 L1
    const reopenStart = await adapter2.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
    });
    assert.equal(reopenStart.decision, "bound");
    assert.ok(policy.calls.authorize > authBeforeReopen);
    const reopenMsg = reopenStart.hookResult.injectSteps[0].systemMessage.systemMessage;
    assert.match(reopenMsg, /Alpha V1/, "重建实例重开后应从 stateDir 沿用初次采用的人设 V1");
    assert.doesNotMatch(reopenMsg, /Alpha V2/, "老会话重开不得切换到新人设 V2");
    assert.match(reopenMsg, /Core V2/, "重开后应看到最新 Core V2");

    // 重开后的首轮 PreInvocation(invocationNum=0, initialNumSteps=1) 仍不与重开注入重复
    const reopenStep1 = await adapter2.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 1,
    });
    assert.equal(reopenStep1.decision, "dedup-session-start");
    assert.deepEqual(reopenStep1.hookResult, {});

    // 换模型 + 压缩（再建新实例 adapter3）：仍复用同一绑定并复核权限，采用 V1 人设与 V2 Core
    const adapter3 = createAntigravityAdapter({
      bindingPolicy: policy,
      reader: createAntigravityReader({ dataRoot }),
      toolMode: "standard",
      stateDir: agStateDir,
    });
    const afterCompact = await adapter3.handlePreInvocation({
      hookEventName: "PreInvocation",
      lifecycle: "compact",
      modelName: "gemini-helium",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 5,
    });
    assert.equal(afterCompact.decision, "injected");
    const compactMsg = afterCompact.hookResult.injectSteps[0].systemMessage.systemMessage;
    assert.match(compactMsg, /Alpha V1/, "老会话压缩后应保留初次采用的人设 V1");
    assert.doesNotMatch(compactMsg, /Alpha V2/, "新人设不得在老会话中途生效");
    assert.match(compactMsg, /Core V2/, "下一轮次 L1 Core 应更新为 V2");

    // 同 turnId 再次触发不重复注入
    const dupTurn = await adapter3.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 5,
    });
    assert.deepEqual(dupTurn.hookResult, {});

    // 重建实例下 MCP 仍沿用老会话锁存人设 V1 并通过可信 workspace 复核
    const soulOld = await adapter3.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-life",
      "antigravity.google/root_conversation_id": "s-life",
    });
    assert.match(soulOld.content, /Alpha V1/);

    // 新会话采用新版人设 Alpha V2
    const newSessionStart = await adapter3.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-new",
      rootConversationId: "s-new",
      workspacePaths: [projA],
    });
    assert.match(newSessionStart.hookResult.injectSteps[0].systemMessage.systemMessage, /Alpha V2/);

    // 撤权后经新重建实例 adapter4：权限检查优先于缓存，老会话后续注入和工具读取立即阻断
    const authCallsBefore = policy.calls.authorize;
    policy.revokeSession("s-life");
    const adapter4 = createAntigravityAdapter({
      bindingPolicy: policy,
      reader: createAntigravityReader({ dataRoot }),
      toolMode: "standard",
      stateDir: agStateDir,
    });
    const afterRevokePre = await adapter4.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-life",
      rootConversationId: "s-life",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 8,
    });
    assert.equal(afterRevokePre.decision, "denied");
    assert.deepEqual(afterRevokePre.hookResult, {});
    assert.ok(policy.calls.authorize > authCallsBefore);

    await assert.rejects(
      () => adapter4.executeTool("soul_read", {}, {
        "antigravity.google/conversation_id": "s-life",
        "antigravity.google/root_conversation_id": "s-life",
      }),
      (err) => err.code === "UNAUTHORIZED",
    );
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

test("工具档位守卫：full=6 只读工具，standard/lite=5 只读工具且后端拒绝隐藏工具", async () => {
  const fullAdapter = createAntigravityAdapter({ toolMode: "full" });
  const stdAdapter = createAntigravityAdapter({ toolMode: "standard" });
  const liteAdapter = createAntigravityAdapter({ toolMode: "lite" });

  assert.deepEqual(fullAdapter.listTools().map((t) => t.name), READ_ONLY_TOOL_NAMES);
  assert.deepEqual(
    stdAdapter.listTools().map((t) => t.name),
    ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read"],
  );
  assert.deepEqual(
    liteAdapter.listTools().map((t) => t.name),
    ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read"],
  );

  await assert.rejects(
    () => stdAdapter.executeTool("spark_graph", {}, {}),
    (err) => err.code === "FORBIDDEN",
  );
});

test("R1/R2/QA02-F4 跨库/跨store会话状态隔离、混合大小写libraryId派生、错配拒复用与重授恢复边界", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-r1r2-"));
  try {
    const agStateDir = path.join(base, "shared-ag-state");
    const lib1Root = path.join(base, "Lib_First_Mixed");
    const lib2Root = path.join(base, "Lib_Second_Mixed");
    const lib2Link = path.join(base, "link_lib2");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "ProjA"), { recursive: true }).then(() => path.join(base, "ProjA")));

    await fsp.mkdir(path.join(lib1Root, "persona"), { recursive: true });
    await fsp.mkdir(path.join(lib1Root, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.writeFile(path.join(lib1Root, "persona", "alpha.md"), "# CARD-FIRST-LIB", "utf8");
    await fsp.writeFile(path.join(lib1Root, "scopes", "alpha", "core.md"), "# CORE-FIRST-LIB", "utf8");

    await fsp.mkdir(path.join(lib2Root, "persona"), { recursive: true });
    await fsp.mkdir(path.join(lib2Root, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.mkdir(path.join(lib2Root, "scopes", "beta", "topics"), { recursive: true });
    await fsp.writeFile(path.join(lib2Root, "persona", "alpha.md"), "# CARD-SECOND-LIB", "utf8");
    await fsp.writeFile(path.join(lib2Root, "persona", "beta.md"), "# CARD-BETA-LIB", "utf8");
    await fsp.writeFile(path.join(lib2Root, "scopes", "alpha", "core.md"), "# CORE-SECOND-LIB", "utf8");
    await fsp.writeFile(path.join(lib2Root, "scopes", "beta", "core.md"), "# CORE-BETA-LIB", "utf8");
    await fsp.symlink(lib2Root, lib2Link, process.platform === "win32" ? "junction" : "dir");

    // 1) R2：Windows 混合大小写与 Junction 下默认 libraryId 统一采用 SHA-256(comparableRoot(realpath(dataRoot)))
    const reader1 = createAntigravityReader({ dataRoot: lib1Root });
    const reader2 = createAntigravityReader({ dataRoot: lib2Root });
    const reader2Link = createAntigravityReader({ dataRoot: lib2Link });
    const realLib2 = await fsp.realpath(lib2Root);
    const expectedLib2Id = createHash("sha256").update(comparableRoot(realLib2), "utf8").digest("hex");
    const meta2 = await reader2.inspectMeta();
    const meta2Link = await reader2Link.inspectMeta();
    assert.equal(meta2.libraryId, expectedLib2Id);
    assert.equal(meta2Link.libraryId, expectedLib2Id);
    if (process.platform === "win32") {
      const reader2Upper = createAntigravityReader({ dataRoot: lib2Root.toUpperCase() });
      const reader2Lower = createAntigravityReader({ dataRoot: lib2Root.toLowerCase() });
      assert.equal((await reader2Upper.inspectMeta()).libraryId, expectedLib2Id);
      assert.equal((await reader2Lower.inspectMeta()).libraryId, expectedLib2Id);
    }
    // 校验只读 core revision token 内的 rootId 保持与 0.6 service (sha256(rootReal)) 一致
    const coreView2 = await reader2.readCoreView("alpha");
    const tokenBody = JSON.parse(Buffer.from(coreView2.revision.split(".")[1], "base64url").toString("utf8"));
    assert.equal(tokenBody.rootId, createHash("sha256").update(realLib2, "utf8").digest("hex"));

    // 2) R1：同 stateDir、同会话、同卡名、不同库（不显式传 libraryId）完全隔离，不串卡不借工作区
    const policy1 = createMemoryBindingPolicy({ defaultByWorkspace: new Map([[projA, "alpha"]]) });
    const policy2 = createMemoryBindingPolicy({ defaultByWorkspace: new Map([[projA, "alpha"]]) });
    const seenAuthContexts2 = [];
    const wrappedPolicy2 = {
      preview: (ctx) => policy2.preview(ctx),
      bind: (ctx) => policy2.bind(ctx),
      switchPersona: (ctx, id) => policy2.switchPersona(ctx, id),
      authorize: (ctx, req) => {
        seenAuthContexts2.push(ctx);
        return policy2.authorize(ctx, req);
      },
    };

    const adapterLib1 = createAntigravityAdapter({
      bindingPolicy: policy1,
      reader: reader1,
      storeId: "store-1",
      stateDir: agStateDir,
    });
    const adapterLib2 = createAntigravityAdapter({
      bindingPolicy: wrappedPolicy2,
      reader: reader2,
      storeId: "store-1",
      stateDir: agStateDir,
    });

    const startLib1 = await adapterLib1.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
    });
    assert.match(startLib1.hookResult.injectSteps[0].systemMessage.systemMessage, /CARD-FIRST-LIB/);
    assert.match(startLib1.hookResult.injectSteps[0].systemMessage.systemMessage, /CORE-FIRST-LIB/);

    // 在 lib1 额外绑定 s-only-1，验证 lib2 绝不借用其 boundWorkspace
    await adapterLib1.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-only-1",
      rootConversationId: "s-only-1",
      workspacePaths: [projA],
    });
    await assert.rejects(
      () => adapterLib2.executeTool("soul_read", {}, {
        "antigravity.google/conversation_id": "s-only-1",
        "antigravity.google/root_conversation_id": "s-only-1",
      }),
      (err) => err.code === "UNAUTHORIZED" && /workspace-unknown/.test(err.message),
    );

    const startLib2 = await adapterLib2.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
    });
    assert.equal(startLib2.decision, "bound");
    const msgLib2 = startLib2.hookResult.injectSteps[0].systemMessage.systemMessage;
    assert.match(msgLib2, /CARD-SECOND-LIB/);
    assert.match(msgLib2, /CORE-SECOND-LIB/);
    assert.doesNotMatch(msgLib2, /CARD-FIRST-LIB/, "绝不可串入第一库人设");
    assert.equal(seenAuthContexts2.every((c) => c.libraryId === expectedLib2Id), true);

    const soulLib2 = await adapterLib2.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-shared",
      "antigravity.google/root_conversation_id": "s-shared",
    });
    assert.match(soulLib2.content, /CARD-SECOND-LIB/);

    // 3) R1：同库跨 storeId 隔离 + 同 store 保留老会话锁存人设
    await fsp.writeFile(path.join(lib2Root, "persona", "alpha.md"), "# CARD-SECOND-V2", "utf8");
    const adapterLib2Store2 = createAntigravityAdapter({
      bindingPolicy: wrappedPolicy2,
      reader: createAntigravityReader({ dataRoot: lib2Root }),
      storeId: "store-2",
      stateDir: agStateDir,
    });
    const startStore2 = await adapterLib2Store2.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-shared",
      rootConversationId: "s-shared",
      workspacePaths: [projA],
    });
    assert.equal(startStore2.decision, "bound");
    assert.match(startStore2.hookResult.injectSteps[0].systemMessage.systemMessage, /CARD-SECOND-V2/);

    // 回到 store-1（新建适配器实例），仍沿用 store-1 自己锁存的 CARD-SECOND-LIB
    const adapterLib2Store1Reopen = createAntigravityAdapter({
      bindingPolicy: wrappedPolicy2,
      reader: createAntigravityReader({ dataRoot: lib2Root }),
      storeId: "store-1",
      stateDir: agStateDir,
    });
    const soulStore1 = await adapterLib2Store1Reopen.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-shared",
      "antigravity.google/root_conversation_id": "s-shared",
    });
    assert.match(soulStore1.content, /CARD-SECOND-LIB/);

    // 4) R1：旧版无归属缓存 & 同库同 store 绑定换卡（alpha -> beta）绝不复用旧快照
    const legacyHash = createHash("sha256").update("s-legacy", "utf8").digest("hex");
    await fsp.mkdir(path.join(agStateDir, "ag-sessions"), { recursive: true });
    await fsp.writeFile(
      path.join(agStateDir, "ag-sessions", `${legacyHash}.json`),
      JSON.stringify({
        sessionId: "s-legacy",
        boundWorkspace: { kind: "single", path: projA },
        adoptedPersona: { personaId: "alpha", text: "# LEGACY-LEAK", revision: "rev-old" },
      }),
      "utf8",
    );
    await assert.rejects(
      () => adapterLib2Store1Reopen.executeTool("soul_read", {}, {
        "antigravity.google/conversation_id": "s-legacy",
        "antigravity.google/root_conversation_id": "s-legacy",
      }),
      (err) => err.code === "UNAUTHORIZED",
    );

    let dynamicPersona = "alpha";
    const switchCheckPolicy = {
      async preview() { return { allowed: false, reason: "n/a", binding: null }; },
      async bind(ctx) {
        return {
          allowed: true,
          reason: "bound",
          binding: { scopeId: dynamicPersona, personaId: dynamicPersona, epoch: 1 },
        };
      },
      async authorize(_ctx, _req) {
        return {
          allowed: true,
          reason: "ok",
          binding: { scopeId: dynamicPersona, personaId: dynamicPersona, epoch: 1 },
        };
      },
      async switchPersona() { return { allowed: false, reason: "disabled", binding: null }; },
    };
    const adapterSwitchGuard = createAntigravityAdapter({
      bindingPolicy: switchCheckPolicy,
      reader: createAntigravityReader({ dataRoot: lib2Root }),
      storeId: "store-switch",
      stateDir: agStateDir,
    });
    const firstBind = await adapterSwitchGuard.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-mismatch",
      rootConversationId: "s-mismatch",
      workspacePaths: [projA],
    });
    assert.match(firstBind.hookResult.injectSteps[0].systemMessage.systemMessage, /CARD-SECOND-V2/);
    dynamicPersona = "beta";
    const mismatchPre = await adapterSwitchGuard.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-mismatch",
      rootConversationId: "s-mismatch",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 3,
    });
    assert.match(mismatchPre.hookResult.injectSteps[0].systemMessage.systemMessage, /CARD-BETA-LIB/);
    assert.doesNotMatch(mismatchPre.hookResult.injectSteps[0].systemMessage.systemMessage, /CARD-SECOND-V2/);

    // 5) QA02-F4：撤权后无新受信 Hook 保持拒绝；经新受信 Hook 重验授权后恢复
    const recRevoked = new Set();
    let recEpoch = 1;
    const recPolicy = {
      async preview() { return { allowed: false, reason: "n/a", binding: null }; },
      async bind(ctx) {
        if (recRevoked.has(ctx.sessionId)) return { allowed: false, reason: "revoked", binding: null };
        return { allowed: true, reason: "bound", binding: { scopeId: "alpha", personaId: "alpha", epoch: recEpoch } };
      },
      async authorize(ctx) {
        if (recRevoked.has(ctx.sessionId)) return { allowed: false, reason: "revoked", binding: null };
        if (ctx.workspace?.kind !== "single" || ctx.workspace.path !== projA) {
          return { allowed: false, reason: "workspace-unknown", binding: null };
        }
        return { allowed: true, reason: "ok", binding: { scopeId: "alpha", personaId: "alpha", epoch: recEpoch } };
      },
      async switchPersona() { return { allowed: false, reason: "disabled", binding: null }; },
    };
    const recAdapter = createAntigravityAdapter({
      bindingPolicy: recPolicy,
      reader: createAntigravityReader({ dataRoot: lib2Root }),
      storeId: "store-rec",
      stateDir: agStateDir,
    });
    await recAdapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-rec",
      rootConversationId: "s-rec",
      workspacePaths: [projA],
    });
    recRevoked.add("s-rec");
    await assert.rejects(
      () => recAdapter.executeTool("soul_read", {}, {
        "antigravity.google/conversation_id": "s-rec",
        "antigravity.google/root_conversation_id": "s-rec",
      }),
      (err) => err.code === "UNAUTHORIZED" && /revoked/.test(err.message),
    );
    // 重授新 epoch，但尚未经过新受信 Hook：MCP 缺可信工作区，必须保持拒绝
    recRevoked.delete("s-rec");
    recEpoch = 2;
    await assert.rejects(
      () => recAdapter.executeTool("soul_read", {}, {
        "antigravity.google/conversation_id": "s-rec",
        "antigravity.google/root_conversation_id": "s-rec",
      }),
      (err) => err.code === "UNAUTHORIZED" && /workspace-unknown/.test(err.message),
    );
    // 经过新受信 Hook（带可信 workspacePaths）重验当前授权后恢复
    const recHook = await recAdapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-rec",
      rootConversationId: "s-rec",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 6,
    });
    assert.equal(recHook.decision, "injected");
    const recSoul = await recAdapter.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-rec",
      "antigravity.google/root_conversation_id": "s-rec",
    });
    assert.match(recSoul.content, /CARD-SECOND-V2/);
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

test("AG-Bug-5 契约回归：controlled 模式下压缩注入保持 adoptedPersona 锁存，soul_read 与 DSH 一致读盘捕获编辑基线", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-bug5-ctrl-soul-"));
  let writeCoord = null;
  try {
    const dataRoot = path.join(base, "data");
    const agStateDir = path.join(base, "ag-state");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "proj-a"), { recursive: true }).then(() => path.join(base, "proj-a")));
    await fsp.mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await fsp.mkdir(path.join(dataRoot, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, ".shiori-library.json"), JSON.stringify({
      schema: "shiori-library",
      productVersion: "0.7",
      formatVersion: 2,
      state: "ready",
      origin: "fresh",
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
    }, null, 2), "utf8");
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha V1\nLATCHED-V1-BODY\n", "utf8");
    await fsp.writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "# Core V1\n", "utf8");

    const { createWriteCoordinator } = await import("../../src/host/write-coordinator.mjs");
    writeCoord = await createWriteCoordinator({ dataRoot });
    const policy = createMemoryBindingPolicy({ defaultByWorkspace: new Map([[projA, "alpha"]]) });
    const dualPolicy = {
      ...policy,
      async authorize(ctx, req) {
        if (req?.action === "write") {
          const rec = policy.bindings.get(ctx.sessionId);
          return rec ? { allowed: true, reason: "authorized", binding: { ...rec.binding } } : { allowed: false, reason: "unbound", binding: null };
        }
        return policy.authorize(ctx, req);
      },
    };
    const adapter = createAntigravityAdapter({
      bindingPolicy: dualPolicy,
      reader: createAntigravityReader({ dataRoot }),
      toolMode: "full",
      stateDir: agStateDir,
      writeCoordinator: writeCoord,
      writeMode: "controlled",
    });

    const start1 = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-ctrl-1",
      rootConversationId: "s-ctrl-1",
      workspacePaths: [projA],
    });
    assert.equal(start1.decision, "bound");
    assert.match(start1.hookResult.injectSteps[0].systemMessage.systemMessage, /LATCHED-V1-BODY/);

    // 会话中途外部改写磁盘人设为 V2
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha V2\nMID-SESSION-V2-DISK\n", "utf8");

    // 1) 同会话压缩恢复注入仍保持锁存的 V1（new-session-only），绝不中途漂移人设注入
    const compact1 = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      lifecycle: "compact",
      conversationId: "s-ctrl-1",
      rootConversationId: "s-ctrl-1",
      workspacePaths: [projA],
      invocationNum: 0,
      initialNumSteps: 3,
      turnId: "turn-compact-1",
    });
    assert.equal(compact1.decision, "injected");
    assert.match(compact1.hookResult.injectSteps[0].systemMessage.systemMessage, /LATCHED-V1-BODY/);
    assert.doesNotMatch(compact1.hookResult.injectSteps[0].systemMessage.systemMessage, /MID-SESSION-V2-DISK/);

    // 2) 受控写模式工具 soul_read 与 DSH 一致读取最新磁盘正文（捕获编辑基线以便解锁/同步后续写，符合 T29-B）
    const soulOld = await adapter.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-ctrl-1",
      "antigravity.google/root_conversation_id": "s-ctrl-1",
    });
    assert.equal(soulOld.exists, true);
    assert.equal(soulOld.persona, "alpha");
    assert.match(soulOld.content, /MID-SESSION-V2-DISK/);

    // 3) 新会话则正常采用新版 V2 注入
    const start2 = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-ctrl-2",
      rootConversationId: "s-ctrl-2",
      workspacePaths: [projA],
    });
    assert.match(start2.hookResult.injectSteps[0].systemMessage.systemMessage, /MID-SESSION-V2-DISK/);
    const soulNew = await adapter.executeTool("soul_read", {}, {
      "antigravity.google/conversation_id": "s-ctrl-2",
      "antigravity.google/root_conversation_id": "s-ctrl-2",
    });
    assert.match(soulNew.content, /MID-SESSION-V2-DISK/);
  } finally {
    if (writeCoord) await writeCoord.stop();
    await fsp.rm(base, RM_OPTS);
  }
});

test("AG 增量注入与真实 CHECKPOINT 压缩检测：稳态零重注、Core/Spark 仅增量、压缩后重注锁存人设、旧状态平滑兼容", async () => {
  const base = await fsp.mkdtemp(path.join(tmpdir(), "ag-delta-compact-"));
  try {
    const dataRoot = path.join(base, "data");
    const agStateDir = path.join(base, "ag-state");
    const projA = await fsp.realpath(await fsp.mkdir(path.join(base, "proj-a"), { recursive: true }).then(() => path.join(base, "proj-a")));
    const transcriptPath = path.join(base, "transcript.jsonl");
    await fsp.mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await fsp.mkdir(path.join(dataRoot, "scopes", "alpha", "topics"), { recursive: true });
    await fsp.mkdir(path.join(dataRoot, "sparks", "scopes", "alpha"), { recursive: true });
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha V1\nPERSONA-LATCHED-UNIQUE\n", "utf8");
    await fsp.writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "# Core V1\nCORE-V1-BODY\n", "utf8");
    await fsp.writeFile(path.join(dataRoot, "sparks", "scopes", "alpha", "sparks.json"), JSON.stringify({
      kind: "shiori-sparks-scope",
      scopeId: "alpha",
      cards: {
        "spk-delta-01": {
          id: "spk-delta-01",
          scopeId: "alpha",
          title: "Delta Spark",
          summary: "专门测试仅注入 Spark 增量",
          triggers: ["量子香蕉"],
          entities: [],
          links: [],
          content: "SPARK-DELTA-ONLY-BODY",
          vitality: 80,
          state: "active",
          revision: 1,
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      },
    }, null, 2), "utf8");
    await fsp.writeFile(transcriptPath, `${JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "hi" })}\n`, "utf8");

    const policy = createMemoryBindingPolicy({ defaultByWorkspace: new Map([[projA, "alpha"]]) });
    const adapter = createAntigravityAdapter({
      bindingPolicy: policy,
      reader: createAntigravityReader({ dataRoot }),
      toolMode: "standard",
      stateDir: agStateDir,
      l2Enabled: true,
    });

    // 1) SessionStart 一次性注入完整 L0 + L1
    const start = await adapter.handleSessionStart({
      hookEventName: "SessionStart",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
    });
    assert.equal(start.decision, "bound");
    const startMsg = start.hookResult.injectSteps[0].systemMessage.systemMessage;
    assert.match(startMsg, /PERSONA-LATCHED-UNIQUE/);
    assert.match(startMsg, /CORE-V1-BODY/);

    // 2) Turn 1 首轮 PreInvocation 去重；Turn 2 稳态零重注
    const t1 = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 2,
      lastUserInput: "普通寒暄",
    });
    assert.equal(t1.decision, "dedup-session-start");
    assert.deepEqual(t1.hookResult, {});

    const t2 = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 4,
      lastUserInput: "第二轮普通对话",
    });
    assert.equal(t2.decision, "dedup-unchanged");
    assert.deepEqual(t2.hookResult, {});

    // 3) 仅命中 L2 Spark 时：只注入 Spark 片段，绝不重复注入 L0 人设或 L1 Core
    const t3Spark = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 6,
      lastUserInput: "帮我查一下量子香蕉",
    });
    assert.equal(t3Spark.decision, "injected");
    const sparkMsg = t3Spark.hookResult.injectSteps[0].systemMessage.systemMessage;
    assert.match(sparkMsg, /Delta Spark|SPARK-DELTA-ONLY-BODY|专门测试仅注入 Spark 增量/);
    assert.doesNotMatch(sparkMsg, /<!-- shiori:persona -->/);
    assert.doesNotMatch(sparkMsg, /PERSONA-LATCHED-UNIQUE/);
    assert.doesNotMatch(sparkMsg, /<!-- shiori:core -->/);

    // 4) 磁盘人设与 Core 同时变更：正常轮次仅增量注入新版 L1 Core，绝不重复注入 L0 人设
    await fsp.writeFile(path.join(dataRoot, "persona", "alpha.md"), "# Alpha V2\nPERSONA-V2-NEW\n", "utf8");
    await fsp.writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "# Core V2\nCORE-V2-UPDATED\n", "utf8");
    const t4Core = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 9,
      lastUserInput: "继续干活",
    });
    assert.equal(t4Core.decision, "injected");
    const coreOnlyMsg = t4Core.hookResult.injectSteps[0].systemMessage.systemMessage;
    assert.match(coreOnlyMsg, /<!-- shiori:core -->/);
    assert.match(coreOnlyMsg, /CORE-V2-UPDATED/);
    assert.doesNotMatch(coreOnlyMsg, /<!-- shiori:persona -->/);
    assert.doesNotMatch(coreOnlyMsg, /PERSONA-LATCHED-UNIQUE/);
    assert.doesNotMatch(coreOnlyMsg, /PERSONA-V2-NEW/);

    // 紧接着下一轮 Core 未再变 -> 回到零重注
    const t5Steady = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 12,
      lastUserInput: "再说一句",
    });
    assert.equal(t5Steady.decision, "dedup-unchanged");
    assert.deepEqual(t5Steady.hookResult, {});

    // 5) 真实 Antigravity 轮中压缩：transcript.jsonl 出现 SYSTEM CHECKPOINT，即使 invocationNum > 0 也立即重注锁存 L0 V1 + 最新 L1 V2
    await fsp.appendFile(
      transcriptPath,
      `${JSON.stringify({ step_index: 15, source: "SYSTEM", type: "CHECKPOINT", status: "DONE", content: "# Resuming from a compaction" })}\n`,
      "utf8",
    );
    const midTurnAfterCheckpoint = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 1,
      initialNumSteps: 16,
      lastUserInput: "再说一句",
    });
    assert.equal(midTurnAfterCheckpoint.decision, "injected");
    const cpMsg = midTurnAfterCheckpoint.hookResult.injectSteps[0].systemMessage.systemMessage;
    assert.match(cpMsg, /<!-- shiori:persona -->/);
    assert.match(cpMsg, /PERSONA-LATCHED-UNIQUE/, "压缩后必须恢复锁存人设 V1");
    assert.doesNotMatch(cpMsg, /PERSONA-V2-NEW/, "老会话压缩后不得漂移到新人设 V2");
    assert.match(cpMsg, /CORE-V2-UPDATED/, "压缩后必须携带最新 Core V2");

    // 同一压缩点之后的下一次同轮调用与下一普通轮次均不再重复注入
    const afterCpFollowup = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 2,
      initialNumSteps: 18,
    });
    assert.equal(afterCpFollowup.decision, "dedup-same-turn");
    assert.deepEqual(afterCpFollowup.hookResult, {});

    const afterCpNextTurn = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 20,
      lastUserInput: "压缩后正常下一轮",
    });
    assert.equal(afterCpNextTurn.decision, "dedup-unchanged");
    assert.deepEqual(afterCpNextTurn.hookResult, {});

    // 6) 旧版 ag-sessions 状态文件平滑兼容（不含 baselineInjected / lastInjectedCoreDigest）
    const sessionFiles = await fsp.readdir(path.join(agStateDir, "ag-sessions"));
    assert.equal(sessionFiles.length, 1);
    const stateFile = path.join(agStateDir, "ag-sessions", sessionFiles[0]);
    const saved = JSON.parse(await fsp.readFile(stateFile, "utf8"));
    delete saved.baselineInjected;
    delete saved.lastInjectedCoreDigest;
    const expectedLegacyMsg = `<!-- shiori:persona -->\n# Alpha V1\nPERSONA-LATCHED-UNIQUE\n\n<!-- shiori:core -->\n# Core V2\nCORE-V2-UPDATED`;
    const { createHash } = await import("node:crypto");
    saved.lastInjectedDigest = createHash("sha256").update(expectedLegacyMsg, "utf8").digest("hex");
    await fsp.writeFile(stateFile, `${JSON.stringify(saved, null, 2)}\n`, "utf8");

    const legacyNext = await adapter.handlePreInvocation({
      hookEventName: "PreInvocation",
      conversationId: "s-delta",
      rootConversationId: "s-delta",
      workspacePaths: [projA],
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 25,
      lastUserInput: "升级后首轮",
    });
    assert.equal(legacyNext.decision, "dedup-unchanged");
    assert.deepEqual(legacyNext.hookResult, {});
  } finally {
    await fsp.rm(base, RM_OPTS);
  }
});

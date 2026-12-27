// T29 · DSH ↔ Antigravity 受控双向写端到端（独立合成库，真实 DSH 控制器 + AG 适配器路径）。
// 覆盖：双向三时机/三时机差异、并发合并与冲突裁决、人设冻结解锁、压缩后绑定保留与去重、
// 撤权/重授代次、单宿主容错、MCP server 开关与硬红线。

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";

import {
  createFixture, destroyFixture, SESSION_IDS, TOPIC_KEYS, SPARK_IDS,
  PERSONAS, CORE_BASE, TOPICS, GROUP_KEY, FIXED_NOW_MS,
} from "./shiori07-fixture.mjs";
import { createShioriPluginController } from "../../src/plugin/controller.mjs";
import { createShioriService } from "../../src/service/index.mjs";
import { createConflictStore } from "../../src/storage/conflict-store.mjs";
import { withLock } from "../../src/storage/lockfile.mjs";
import { createAntigravityReader } from "../../src/host/antigravity-reader.mjs";
import { createAntigravityAdapter } from "../../src/host/antigravity-adapter.mjs";
import { createServerAdapterFromEnv, createMcpHandler } from "../../antigravity/server.mjs";

const JIA_HEAD = PERSONAS.jia.content.split("\n").find((line) => line.trim().length > 0);
const YI_HEAD = PERSONAS.yi.content.split("\n").find((line) => line.trim().length > 0);
const READ_ONLY_STANDARD = ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read"];
const READ_ONLY_FULL = ["soul_read", "memory_read", "memory_search", "memory_list_topics", "spark_read", "spark_graph"];
const STANDARD_WRITE_NAMES = ["soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite", "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update"];
const FULL_WRITE_NAMES = ["soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite", "core_write", "topic_append", "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update", "spark_feedback", "spark_graph", "spark_link", "spark_unlink"];
const LITE_WRITE_NAMES = ["soul_read", "memory_read", "memory_search", "memory_append", "memory_rewrite", "topic_create", "memory_list_topics", "spark_save", "spark_read", "spark_update"];

function fakeBindingsFactory() {
  const registered = { tools: [], sections: [], waterfall: null, preStep: null, sessionEvents: null };
  const factory = () => ({
    registerSystemSection(def) { registered.sections.push(def); return true; },
    registerAssembleWaterfall(fn) { registered.waterfall = fn; return true; },
    registerPreStep(fn) { registered.preStep = fn; return true; },
    subscribeSessionEvents(fn) { registered.sessionEvents = fn; return true; },
    async registerTool(def) { registered.tools.push(def); return true; },
    async loadCreateUserMessage() { return (msg) => msg; },
    disposeAll() { registered.tools = []; registered.sections = []; return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: registered.sections.map((d) => d?.name), registeredTools: registered.tools, waterfall: true, preStep: true, sessionEvents: true }; },
  });
  factory.registered = registered;
  return factory;
}

function fakeCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

async function startDualHostHarness(fixture, options = {}) {
  await fixture.stopController();
  const bindings = fakeBindingsFactory();
  const services = [];
  let clockMs = FIXED_NOW_MS;
  const now = () => { clockMs += 1000; return new Date(clockMs); };
  const nowIso = () => now().toISOString();
  const settings = {
    mode: "active", allowActive: true, toolMode: options.toolMode ?? "standard",
    ...(options.budgets ? { budgets: options.budgets } : {}),
    dataRoot: fixture.dataRoot, stateRoot: fixture.stateRoot, ownerId: "local", defaultPersona: "jia",
    sessionPersonas: [
      { sessionId: SESSION_IDS.mainA, persona: "jia" },
      { sessionId: SESSION_IDS.mainB, persona: "jia" },
    ],
    organize: { enabled: true }, forgetting: { enabled: false }, l2: { enabled: false }, semantic: { provider: "none" },
  };
  const controller = await createShioriPluginController(fakeCtx(), settings, {
    bindings, now,
    createService: async (opts) => {
      const conflictStore = createConflictStore({
        dataRoot: opts.root, now: nowIso,
        authorize: async () => ({ allowed: true, admin: true, trustedAdmin: true, isAdmin: true }),
      });
      const service = await createShioriService({ ...opts, txMode: true, conflictMode: true, conflictStore });
      services.push(service);
      return service;
    },
  });
  await controller.start();
  const harness = {
    controller, bindings, services, settings, now, nowIso,
    async stop() { await controller.stop(); },
  };
  return harness;
}

function dshTool(harness, name) {
  const def = harness.bindings.registered.tools.find((item) => item?.name === name);
  if (!def) throw new Error("DSH tool not registered: " + name + " in " + harness.bindings.registered.tools.map((t) => t?.name).join(","));
  return def;
}

async function dshCall(harness, sessionId, name, args = {}) {
  const def = dshTool(harness, name);
  return def.execute({ ...args }, { agent: { session: { id: sessionId } } });
}

async function dshTurn(harness, sessionId) {
  const registered = harness.bindings.registered;
  const agent = { session: { id: sessionId } };
  const entry = {
    sections: [{ name: "host:context", text: "HOST-CTX" }, ...registered.sections.map((d) => ({ name: d.name, text: d.text({ agent }) }))],
    contexts: [], tools: [], variables: {},
  };
  const result = await registered.waterfall(entry, { agent }, async () => entry);
  return { entry: Object.fromEntries(entry.sections.map((s) => [s.name, s.text])), result: Object.fromEntries(result.sections.map((s) => [s.name, s.text])) };
}

function createRevocablePolicy(scopeId = "jia") {
  let nextEpoch = 1;
  const records = new Map();
  const calls = { preview: 0, bind: 0, authorize: 0, switchPersona: 0, revoke: 0, regrant: 0 };
  const bindingOf = (rec) => ({ scopeId: rec.binding.scopeId, personaId: rec.binding.personaId, epoch: rec.binding.epoch });
  const wsPathOf = (workspace) => (typeof workspace === "string" && workspace.length > 0 ? workspace : (workspace?.kind === "single" ? workspace.path : null));
  const policy = {
    calls, records,
    async preview(ctx) { calls.preview += 1; return this.bind(ctx); },
    async bind(ctx) {
      calls.bind += 1;
      const sid = ctx?.sessionId;
      if (!sid || !ctx.rootSessionId) return { allowed: false, reason: "missing-identity", binding: null };
      if (ctx.role !== "main") return { allowed: false, reason: "non-main", binding: null };
      const bindWs = wsPathOf(ctx.workspace);
      if (bindWs === null) return { allowed: false, reason: "workspace-untrusted", binding: null };
      const existing = records.get(sid);
      if (existing) {
        if (existing.revoked) return { allowed: false, reason: "persona-revoked", binding: null };
        if (existing.workspacePath !== bindWs) return { allowed: false, reason: "workspace-mismatch", binding: null };
        return { allowed: true, reason: "existing-binding", binding: bindingOf(existing) };
      }
      const rec = { binding: { scopeId, personaId: scopeId, epoch: nextEpoch++ }, workspacePath: bindWs, revoked: false };
      records.set(sid, rec);
      return { allowed: true, reason: "bound", binding: bindingOf(rec) };
    },
    async authorize(ctx, request = {}) {
      calls.authorize += 1;
      const action = request?.action;
      const resource = request?.resource ?? {};
      const publicTopic = (action === "read" || action === "search") && resource.kind === "topic" && resource.visibility === "public";
      const sid = ctx?.sessionId;
      const rec = sid ? records.get(sid) : null;
      if (action !== "read" && action !== "search" && action !== "inject" && action !== "write") {
        return { allowed: false, reason: "action-forbidden", binding: null };
      }
      if (ctx?.role !== "main" || !sid || !ctx.rootSessionId) {
        return publicTopic ? { allowed: true, reason: "public-only", binding: null } : { allowed: false, reason: "denied-role-or-identity", binding: null };
      }
      if (!rec || rec.revoked) {
        return publicTopic ? { allowed: true, reason: "public-after-revoke", binding: null } : { allowed: false, reason: "persona-revoked", binding: null };
      }
      const authWs = wsPathOf(ctx.workspace);
      if (authWs === null || authWs !== rec.workspacePath) {
        return publicTopic ? { allowed: true, reason: "public-workspace-mismatch", binding: null } : { allowed: false, reason: "workspace-mismatch", binding: null };
      }
      if (request?.expectedEpoch !== null && request?.expectedEpoch !== undefined && request.expectedEpoch !== rec.binding.epoch) {
        return publicTopic ? { allowed: true, reason: "public-epoch-stale", binding: null } : { allowed: false, reason: "expected-epoch-mismatch", binding: null };
      }
      return { allowed: true, reason: "authorized", binding: bindingOf(rec) };
    },
    async switchPersona() { calls.switchPersona += 1; return { allowed: false, reason: "disabled", binding: null }; },
    revoke(sessionId) {
      calls.revoke += 1;
      const rec = records.get(sessionId);
      if (!rec) throw new Error("unknown policy session " + sessionId);
      rec.revoked = true;
    },
    regrant(sessionId) {
      calls.regrant += 1;
      const rec = records.get(sessionId);
      if (!rec) throw new Error("unknown policy session " + sessionId);
      rec.revoked = false;
      rec.binding.epoch = nextEpoch++;
      return rec.binding.epoch;
    },
    epochOf(sessionId) { return records.get(sessionId)?.binding.epoch ?? null; },
  };
  return policy;
}

function createTestGate(dataRoot) {
  let seq = 0;
  let tail = Promise.resolve();
  const api = {
    writeCalls: 0, nextPause: null,
    pauseNext() {
      let enteredResolve;
      let releasedResolve;
      const entered = new Promise((resolve) => { enteredResolve = resolve; });
      const released = new Promise((resolve) => { releasedResolve = resolve; });
      const ticket = { enteredResolve, released };
      api.nextPause = ticket;
      return { entered, release: () => releasedResolve() };
    },
    async runTransaction(fn, opts = {}) {
      api.writeCalls += 1;
      const ticket = api.nextPause;
      if (ticket) api.nextPause = null;
      const instance = "shiori07-dual-host-test-" + (++seq);
      const previous = tail;
      let release;
      tail = new Promise((resolve) => { release = resolve; });
      await previous;
      try {
        if (ticket) { ticket.enteredResolve(); await ticket.released; }
        return await fn({ mode: "transaction", instance, dataRoot, operationId: opts.operationId ?? null });
      } finally { release(); }
    },
  };
  return api;
}

function createAgAdapter(fixture, harness, { label, policy, toolMode = "standard", writeCoordinator, writeMode = "controlled", stateDir: stateDirOverride = null }) {
  const stateDir = stateDirOverride ?? path.join(fixture.base, "ag-state-" + label);
  return createAntigravityAdapter({
    bindingPolicy: policy,
    reader: createAntigravityReader({ dataRoot: fixture.dataRoot, now: harness.now }),
    toolMode, stateDir, writeCoordinator, writeMode, now: harness.now,
  });
}

function makeAgClient(adapter, workspace) {
  const meta = (id, options = {}) => {
    const m = { "antigravity.google/conversation_id": id, "antigravity.google/root_conversation_id": options.rootId ?? id };
    if (options.parentId) m["antigravity.google/parent_conversation_id"] = options.parentId;
    return m;
  };
  const call = (metaObj, name, args = {}, options = {}) => adapter.executeTool(name, args, metaObj, {
    workspace: options.workspace === null ? undefined : (options.workspace ?? workspace),
    expectedEpoch: options.expectedEpoch ?? null,
  });
  const start = (id) => adapter.handleSessionStart({ hookEventName: "SessionStart", conversationId: id, rootConversationId: id, workspacePaths: [workspace] });
  const pre = (id, step, options = {}) => {
    const payload = { hookEventName: "PreInvocation", conversationId: id, rootConversationId: id, invocationNum: options.invocationNum ?? 0, initialNumSteps: step };
    if (options.lifecycle) payload.lifecycle = options.lifecycle;
    if (options.workspace !== null) payload.workspacePaths = [options.workspace ?? workspace];
    if (options.turnId) payload.turnId = options.turnId;
    return adapter.handlePreInvocation(payload);
  };
  return { meta, call, start, pre };
}

function countOf(text, needle) {
  let count = 0;
  let at = 0;
  for (;;) {
    const found = text.indexOf(needle, at);
    if (found === -1) return count;
    count += 1;
    at = found + needle.length;
  }
}

function injectionText(hook) {
  const steps = hook?.hookResult?.injectSteps ?? [];
  assert.equal(steps.length, 1, "expected exactly one injected message");
  return steps[0].systemMessage.systemMessage;
}

function assertSanitizedReceipt(receipt, fixture) {
  assert.equal(typeof receipt, "object");
  const allowedKeys = new Set(["ok", "tool", "scope", "operationId", "committed", "status", "revision", "committedAt", "visibleAt", "replayed", "injectPolicy", "projection", "conflictStatus", "candidateId", "frozen", "hint", "reason", "mergeAttempts", "autoRetries", "actualChars", "maxChars", "kind", "target", "changes"]);
  for (const key of Object.keys(receipt)) assert.ok(allowedKeys.has(key), "unexpected receipt key " + key);
  const json = JSON.stringify(receipt);
  for (const secret of ["token", "Authorization", "authorization", "epoch", "binding", "dataRoot", "stateDir", "personaAdapter", fixture.dataRoot, fixture.base]) {
    assert.equal(json.includes(secret), false, "receipt leaked " + secret);
  }
  for (const forbidden of ["-MARK", "MARKER", "PERSONA-V", "manualBody", "mergedText"]) {
    assert.equal(json.includes(forbidden), false, "receipt leaked content marker " + forbidden);
  }
  if (Array.isArray(receipt.changes)) {
    for (const change of receipt.changes) {
      assert.deepEqual(Object.keys(change).sort(), ["afterRevision", "key", "kind"]);
    }
  }
}

function assertImmediateReceipt(receipt, { tool, operationId, fixture }) {
  assertSanitizedReceipt(receipt, fixture);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.committed, true);
  assert.equal(receipt.tool, tool);
  assert.equal(receipt.operationId, operationId);
  assert.equal(receipt.injectPolicy, "immediate");
  assert.equal(receipt.projection, "written-pending-projection");
  assert.equal(typeof receipt.committedAt, "string");
  assert.equal(receipt.visibleAt, receipt.committedAt);
  assert.equal(receipt.replayed, false);
}

function diffSnapshots(before, after) {
  const keys = [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].sort();
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of keys) {
    if (!(key in before.files)) added.push(key);
    else if (!(key in after.files)) removed.push(key);
    else if (before.files[key] !== after.files[key]) changed.push(key);
  }
  return { changedFiles: changed, addedFiles: added, removedFiles: removed, digestChanged: before.libraryId !== after.libraryId, beforeDigest: before.libraryId, afterDigest: after.libraryId };
}

async function settle(promise) {
  try { return { ok: true, value: await promise }; } catch (error) { return { ok: false, error }; }
}

// ── T29-B: 并发编辑自动合并、重叠候选裁决、人设同事务冻结与解锁 ─────────────
test("T29-B 并发 Topic 自动合并/重叠候选人工裁决，人设冲突冻结并在裁决后解锁", async () => {
  const fixture = await createFixture();
  let harness = null;
  try {
    harness = await startDualHostHarness(fixture);
    const workspace = fixture.dataRoot;
    const policy = createRevocablePolicy();
    const gate = createTestGate(fixture.dataRoot);
    const adapter = createAgAdapter(fixture, harness, { label: "b", policy, writeCoordinator: gate });
    const ag = makeAgClient(adapter, workspace);
    const metaA = ag.meta("ag-b1");
    assert.equal((await ag.start("ag-b1")).decision, "bound");
    const ownerService = harness.services[0];
    assert.ok(ownerService && typeof ownerService.resolveConflictCandidate === "function");

    // 先读再写确认普通写入通路正常（同时让 AG 侧完成 scope 初始化与基准捕获）。
    await ag.call(metaA, "memory_read", {});
    const seedReceipt = await ag.call(metaA, "memory_append", { section: "AG-SEED", content: "AG-B-SEED-MARK", operationId: "op-b-seed" });
    assertImmediateReceipt(seedReceipt, { tool: "memory_append", operationId: "op-b-seed", fixture });

    // 1) 同 Topic 独立分段并发编辑：先铺足够长的正文，隔段修改；第二次提交走 stale baseline 三方合并，不丢双方更新。
    await dshCall(harness, SESSION_IDS.mainA, "memory_read", { topic: TOPIC_KEYS.publicP });
    const longTopicBase = [
      "# 公开专题 P 并发合并基线", "", "## 段一", "- A-ORIGINAL", "", "## 段二", "- B-ORIGINAL", "", "## 段三", "- C-ORIGINAL", "", "## 段四", "- D-ORIGINAL", "",
    ].join("\n");
    const seedTopicReceipt = await dshCall(harness, SESSION_IDS.mainA, "memory_rewrite", { topic: TOPIC_KEYS.publicP, content: longTopicBase, operationId: "op-b-seed-topic-long" });
    assert.equal(seedTopicReceipt.committed, true);
    const dshBase = await dshCall(harness, SESSION_IDS.mainA, "memory_read", { topic: TOPIC_KEYS.publicP });
    const agBase = await ag.call(metaA, "memory_read", { topic: TOPIC_KEYS.publicP });
    assert.equal(agBase.content, longTopicBase);
    assert.equal(dshBase.content, longTopicBase);
    const dshMergedText = longTopicBase.replace("- A-ORIGINAL", "- A-ORIGINAL DSH-MERGE-MARK");
    const agMergedText = longTopicBase.replace("- D-ORIGINAL", "- D-ORIGINAL AG-MERGE-MARK");
    const dshMergeReceipt = await dshCall(harness, SESSION_IDS.mainA, "memory_rewrite", { topic: TOPIC_KEYS.publicP, content: dshMergedText, operationId: "op-b-merge-dsh" });
    assert.equal(dshMergeReceipt.committed, true);
    const agMergeReceipt = await ag.call(metaA, "memory_rewrite", { topic: TOPIC_KEYS.publicP, content: agMergedText, operationId: "op-b-merge-ag" });
    assertSanitizedReceipt(agMergeReceipt, fixture);
    assertImmediateReceipt(agMergeReceipt, { tool: "memory_rewrite", operationId: "op-b-merge-ag", fixture });
    assert.equal(agMergeReceipt.conflictStatus, "merged");
    assert.ok(agMergeReceipt.mergeAttempts >= 1);
    const mergedTopic = await dshCall(harness, SESSION_IDS.mainA, "memory_read", { topic: TOPIC_KEYS.publicP });
    assert.ok(mergedTopic.content.includes("- A-ORIGINAL DSH-MERGE-MARK"));
    assert.ok(mergedTopic.content.includes("- D-ORIGINAL AG-MERGE-MARK"));
    assert.equal((await ownerService.listConflictCandidates()).length, 0);

    // 2) 同 Topic 重叠改写同一段：产出候选，当前盘面保持先提交版本；owner 用 manual 裁决后双方修改都在。
    await dshCall(harness, SESSION_IDS.mainA, "memory_read", { topic: TOPIC_KEYS.publicP });
    const overlapBase = (await dshCall(harness, SESSION_IDS.mainA, "memory_read", { topic: TOPIC_KEYS.publicP })).content;
    assert.ok((await ag.call(metaA, "memory_read", { topic: TOPIC_KEYS.publicP })).content.includes("AG-MERGE-MARK"));
    const dshOverlapText = overlapBase.replace("- A-ORIGINAL DSH-MERGE-MARK", "- A-ORIGINAL DSH-OVERLAP-MARK");
    const agOverlapText = overlapBase.replace("- A-ORIGINAL DSH-MERGE-MARK", "- A-ORIGINAL AG-OVERLAP-MARK");
    const dshOverlapReceipt = await dshCall(harness, SESSION_IDS.mainA, "memory_rewrite", { topic: TOPIC_KEYS.publicP, content: dshOverlapText, operationId: "op-b-overlap-dsh" });
    assert.equal(dshOverlapReceipt.committed, true);
    const agOverlapReceipt = await ag.call(metaA, "memory_rewrite", { topic: TOPIC_KEYS.publicP, content: agOverlapText, operationId: "op-b-overlap-ag" });
    assertSanitizedReceipt(agOverlapReceipt, fixture);
    assert.equal(agOverlapReceipt.ok, false);
    assert.equal(agOverlapReceipt.committed, false);
    assert.equal(agOverlapReceipt.status, "conflict");
    assert.equal(agOverlapReceipt.conflictStatus, "candidate-saved");
    assert.equal(agOverlapReceipt.projection, "not-written");
    assert.equal(agOverlapReceipt.committedAt, null);
    assert.equal(typeof agOverlapReceipt.candidateId, "string");
    assert.equal(agOverlapReceipt.changes.length, 0);
    const beforeResolveTopic = await dshCall(harness, SESSION_IDS.mainA, "memory_read", { topic: TOPIC_KEYS.publicP });
    assert.ok(beforeResolveTopic.content.includes("DSH-OVERLAP-MARK"));
    assert.equal(beforeResolveTopic.content.includes("AG-OVERLAP-MARK"), false);
    assert.equal((await ownerService.listConflictCandidates()).length, 1);
    const manualTopicBody = overlapBase.replace("- A-ORIGINAL DSH-MERGE-MARK", "- A-ORIGINAL DSH-OVERLAP-MARK AG-OVERLAP-MARK 已人工合并");
    const resolvedTopic = await ownerService.resolveConflictCandidate({
      candidateId: agOverlapReceipt.candidateId, operationId: "op-b-overlap-resolve", resolution: "manual", manualBody: manualTopicBody,
      access: { admin: true, actor: "owner-panel" }, actor: "owner-panel",
      editor: { actor: "owner-panel", sessionId: "owner-panel", scopeId: "jia" },
    });
    assert.equal(resolvedTopic.status, "resolved");
    assert.equal((await ownerService.listConflictCandidates()).length, 0);
    const afterResolveTopic = await ag.call(metaA, "memory_read", { topic: TOPIC_KEYS.publicP });
    assert.ok(afterResolveTopic.content.includes("DSH-OVERLAP-MARK"));
    assert.ok(afterResolveTopic.content.includes("AG-OVERLAP-MARK"));
    assert.ok(afterResolveTopic.content.includes("AG-MERGE-MARK"));
    const afterResolveDisk = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "topics", TOPIC_KEYS.publicP + ".md"), "utf8");
    assert.ok(afterResolveDisk.includes("DSH-OVERLAP-MARK"));
    assert.ok(afterResolveDisk.includes("AG-OVERLAP-MARK"));
    // 3) 人设并发不同修改：第二写触发冲突并冻结该卡；冻结期间两端 Agent 后续写都被 PERSONA_FROZEN 拒绝。
    const personaBase = (await ag.call(metaA, "soul_read", {})).content;
    const dshPersonaBase = (await dshCall(harness, SESSION_IDS.mainA, "soul_read", {})).content;
    assert.equal(personaBase, dshPersonaBase);
    assert.ok(personaBase.includes("SHIORI07-PERSONA-JIA-BASE"));
    const dshPersonaText = personaBase.replace("SHIORI07-PERSONA-JIA-BASE", "SHIORI07-PERSONA-JIA-DSH-WINS");
    const agPersonaText = personaBase.replace("SHIORI07-PERSONA-JIA-BASE", "SHIORI07-PERSONA-JIA-AG-STALE");
    const dshPersonaWrite = await dshCall(harness, SESSION_IDS.mainA, "soul_update", { content: dshPersonaText, operationId: "op-b-persona-dsh" });
    assert.equal(dshPersonaWrite.committed, true);
    const agPersonaConflict = await ag.call(metaA, "soul_update", { content: agPersonaText, operationId: "op-b-persona-ag" });
    assertSanitizedReceipt(agPersonaConflict, fixture);
    assert.equal(agPersonaConflict.ok, false);
    assert.equal(agPersonaConflict.committed, false);
    assert.equal(agPersonaConflict.frozen, true);
    assert.equal(agPersonaConflict.conflictStatus, "frozen");
    assert.equal(typeof agPersonaConflict.candidateId, "string");
    const frozenDisk = await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8");
    assert.ok(frozenDisk.includes("SHIORI07-PERSONA-JIA-DSH-WINS"));
    assert.equal(frozenDisk.includes("AG-STALE"), false);
    assert.equal(await ownerService.conflictStore.isPersonaFrozen("jia"), true);
    assert.equal((await readFile(path.join(fixture.dataRoot, "persona", "yi.md"), "utf8")), PERSONAS.yi.content);

    // 冻结门禁：即便重新读取到最新版本，两端写仍在提交前被拒。
    await dshCall(harness, SESSION_IDS.mainA, "soul_read", {});
    const dshFrozenErr = await settle(dshCall(harness, SESSION_IDS.mainA, "soul_update", { content: dshPersonaText + "\n\nDSH-WHILE-FROZEN", operationId: "op-b-persona-dsh-frozen" }));
    assert.equal(dshFrozenErr.ok, false);
    assert.equal(dshFrozenErr.error?.code, "PERSONA_FROZEN");
    await ag.call(metaA, "soul_read", {});
    const agFrozenErr = await settle(ag.call(metaA, "soul_update", { content: agPersonaText + "\n\nAG-WHILE-FROZEN", operationId: "op-b-persona-ag-frozen" }));
    assert.equal(agFrozenErr.ok, false);
    assert.equal(agFrozenErr.error?.code, "PERSONA_FROZEN");
    const stillFrozenDisk = await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8");
    assert.ok(stillFrozenDisk.includes("SHIORI07-PERSONA-JIA-DSH-WINS"));
    assert.equal(stillFrozenDisk.includes("WHILE-FROZEN"), false);

    // owner 通过冲突库裁决（manual 合并稿）→ 解锁；之后两端恢复读写且被冻结前的候选不会再覆写。
    const frozenCandidates = await ownerService.listConflictCandidates();
    assert.equal(frozenCandidates.length, 1);
    assert.equal(frozenCandidates[0].kind, "persona");
    const manualPersona = dshPersonaText + "\n\nAG-PERSONA-MERGED-BY-OWNER";
    const resolvedPersona = await ownerService.resolveConflictCandidate({
      candidateId: agPersonaConflict.candidateId, operationId: "op-b-persona-resolve", resolution: "manual", manualBody: manualPersona,
      access: { admin: true, actor: "owner-panel" }, actor: "owner-panel",
      editor: { actor: "owner-panel", sessionId: "owner-panel", scopeId: "jia" },
    });
    assert.equal(resolvedPersona.status, "resolved");
    assert.equal(await ownerService.conflictStore.isPersonaFrozen("jia"), false);
    const unlockedDisk = await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8");
    assert.ok(unlockedDisk.includes("SHIORI07-PERSONA-JIA-DSH-WINS"));
    assert.ok(unlockedDisk.includes("AG-PERSONA-MERGED-BY-OWNER"));
    assert.equal(unlockedDisk.includes("AG-STALE"), false);

    // 解锁后两端再读再写都能成功，旧候选内容不复活。
    const agAfterUnlockBase = (await ag.call(metaA, "soul_read", {})).content;
    const agAfterUnlock = await ag.call(metaA, "soul_update", { content: agAfterUnlockBase + "\n\nAG-AFTER-UNLOCK", operationId: "op-b-persona-ag-after" });
    assertSanitizedReceipt(agAfterUnlock, fixture);
    assert.equal(agAfterUnlock.committed, true);
    assert.equal(agAfterUnlock.injectPolicy, "new-session-only");
    await dshCall(harness, SESSION_IDS.mainA, "soul_read", {});
    const dshAfterUnlockBase = (await dshCall(harness, SESSION_IDS.mainA, "soul_read", {})).content;
    const dshAfterUnlock = await dshCall(harness, SESSION_IDS.mainA, "soul_update", { content: dshAfterUnlockBase + "\n\nDSH-AFTER-UNLOCK", operationId: "op-b-persona-dsh-after" });
    assert.equal(dshAfterUnlock.committed, true);
    const finalPersonaDisk = await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8");
    assert.ok(finalPersonaDisk.includes("AG-AFTER-UNLOCK"));
    assert.ok(finalPersonaDisk.includes("DSH-AFTER-UNLOCK"));
    assert.equal(await readFile(path.join(fixture.dataRoot, "persona", "yi.md"), "utf8"), PERSONAS.yi.content);
  } finally {
    if (harness) await harness.stop().catch(() => {});
    await destroyFixture(fixture);
  }
});
// ── T29-C: 压缩后绑定保留、权限复核、同轮无重复投递 ──────────────────────
test("T29-C 会话压缩：绑定保留、每次先复核授权、同轮不重复注入、跨实例仍沿用锁存人设", async () => {
  const fixture = await createFixture();
  let harness = null;
  try {
    harness = await startDualHostHarness(fixture);
    const workspace = fixture.dataRoot;
    const policy = createRevocablePolicy();
    const gate = createTestGate(fixture.dataRoot);
    const stateDir = path.join(fixture.base, "ag-state-c");
    const adapter1 = createAgAdapter(fixture, harness, { label: "c1", policy, writeCoordinator: gate, stateDir });
    const ag1 = makeAgClient(adapter1, workspace);
    const start = await ag1.start("ag-c1");
    assert.equal(start.decision, "bound");
    assert.ok(injectionText(start).includes(JIA_HEAD));

    // SessionStart 后首轮同内容 PreInvocation 不重复注入；同 turnId 的后续调用一律不重复投递。
    const first = await adapter1.handlePreInvocation({ hookEventName: "PreInvocation", conversationId: "ag-c1", rootConversationId: "ag-c1", invocationNum: 0, initialNumSteps: 1, turnId: "turn-c-1" });
    assert.equal(first.decision, "dedup-session-start");
    assert.deepEqual(first.hookResult, {});
    const followup = await adapter1.handlePreInvocation({ hookEventName: "PreInvocation", conversationId: "ag-c1", rootConversationId: "ag-c1", invocationNum: 1, initialNumSteps: 2, turnId: "turn-c-1" });
    assert.equal(followup.decision, "dedup-same-turn");
    assert.equal(followup.reason, "followup-invocation");
    assert.deepEqual(followup.hookResult, {});
    const nextTurn = await adapter1.handlePreInvocation({ hookEventName: "PreInvocation", conversationId: "ag-c1", rootConversationId: "ag-c1", invocationNum: 0, initialNumSteps: 3, turnId: "turn-c-2" });
    assert.equal(nextTurn.decision, "dedup-unchanged");
    assert.deepEqual(nextTurn.hookResult, {});
    assert.equal(policy.calls.authorize, 3, "SessionStart + 首轮 PreInvocation + 下一轮 PreInvocation 各复核一次；invocationNum>0 的同轮跟进直接去重");

    // 另一实例共享 stateDir 模拟进程压缩/重开：同 turnId 的压缩回调仍先复核授权，但不重复投递。
    const adapter2 = createAgAdapter(fixture, harness, { label: "c2", policy, writeCoordinator: gate, stateDir });
    const authBeforeCompact = policy.calls.authorize;
    const compactSameTurn = await adapter2.handlePreInvocation({ hookEventName: "PreInvocation", lifecycle: "compact", conversationId: "ag-c1", rootConversationId: "ag-c1", invocationNum: 0, initialNumSteps: 5, turnId: "turn-c-2" });
    assert.equal(compactSameTurn.decision, "dedup-same-turn");
    assert.equal(compactSameTurn.reason, "same-turn-id");
    assert.deepEqual(compactSameTurn.hookResult, {});
    assert.equal(policy.calls.authorize, authBeforeCompact + 1, "压缩回调即使命中同轮去重也必须先复核授权");
    assert.equal(policy.calls.bind, 1, "压缩不重新绑定/不新建绑定记录");
    assert.equal(policy.records.size, 1);

    // 压缩后的新轮 payload 不带 workspacePaths：仍从持久化绑定回填 workspace；授权通过并继续用锁存人设。
    await dshCall(harness, SESSION_IDS.mainA, "soul_read", {});
    const compactPersona = await dshCall(harness, SESSION_IDS.mainA, "soul_update", { content: PERSONAS.jia.content + "\n\nCOMPACT-NEW-PERSONA", operationId: "op-c-persona-new" });
    assert.equal(compactPersona.committed, true);
    const authBeforeNext = policy.calls.authorize;
    const compactNextTurn = await adapter2.handlePreInvocation({ hookEventName: "PreInvocation", lifecycle: "compact", conversationId: "ag-c1", rootConversationId: "ag-c1", invocationNum: 0, initialNumSteps: 6, turnId: "turn-c-3" });
    assert.equal(compactNextTurn.decision, "injected");
    const compactMsg = injectionText(compactNextTurn);
    assert.ok(compactMsg.includes(JIA_HEAD));
    assert.equal(compactMsg.includes("COMPACT-NEW-PERSONA"), false, "压缩后的老会话仍沿用已锁存旧人设");
    assert.equal(policy.calls.authorize, authBeforeNext + 1);
    assert.equal(policy.calls.bind, 1, "压缩后的新轮仍复用原绑定，不产生第二条记录");
    assert.equal(policy.records.size, 1);
    // 状态盘上的绑定/锁存人设未被压缩覆盖成新人设。
    const stateFiles = await (await import("node:fs/promises")).readdir(path.join(stateDir, "ag-sessions"));
    assert.equal(stateFiles.length, 1);
    const persisted = JSON.parse(await readFile(path.join(stateDir, "ag-sessions", stateFiles[0]), "utf8"));
    const jsonText = JSON.stringify(persisted);
    assert.ok(jsonText.includes("turn-c-3"));
    assert.equal(jsonText.includes("COMPACT-NEW-PERSONA"), false);
    assert.equal(JSON.stringify(compactNextTurn).includes("COMPACT-NEW-PERSONA"), false);

    // 新会话才采用 COMPACT-NEW-PERSONA；老会话的后续正常轮次不再重复注入人设，再压缩仍为旧人设。
    const startNew = await ag1.start("ag-c-new");
    assert.equal(startNew.decision, "bound");
    assert.ok(injectionText(startNew).includes("COMPACT-NEW-PERSONA"));
    const oldNext = await adapter2.handlePreInvocation({ hookEventName: "PreInvocation", conversationId: "ag-c1", rootConversationId: "ag-c1", invocationNum: 0, initialNumSteps: 7, turnId: "turn-c-4", workspacePaths: [workspace] });
    assert.equal(oldNext.decision, "dedup-unchanged");
    assert.deepEqual(oldNext.hookResult, {});
    const oldRecompact = await adapter2.handlePreInvocation({ hookEventName: "PreInvocation", lifecycle: "compact", conversationId: "ag-c1", rootConversationId: "ag-c1", invocationNum: 0, initialNumSteps: 8, turnId: "turn-c-5", workspacePaths: [workspace] });
    assert.equal(oldRecompact.decision, "injected");
    assert.ok(injectionText(oldRecompact).includes(JIA_HEAD));
    assert.equal(injectionText(oldRecompact).includes("COMPACT-NEW-PERSONA"), false);
  } finally {
    if (harness) await harness.stop().catch(() => {});
    await destroyFixture(fixture);
  }
});
async function waitUntil(predicate, timeoutMs = 3000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitUntil timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// ── T29-D: 撤权立刻阻断 + 重授新代次 + 排队中的旧代次写被拒 ────────────────
test("T29-D 撤权/重授：撤权后私有读写与注入被拒、排队旧代次写重验失败、新代次恢复", async () => {
  const fixture = await createFixture();
  let harness = null;
  try {
    harness = await startDualHostHarness(fixture);
    const workspace = fixture.dataRoot;
    const policy = createRevocablePolicy();
    const gate = createTestGate(fixture.dataRoot);
    const adapter = createAgAdapter(fixture, harness, { label: "d", policy, writeCoordinator: gate });
    const ag = makeAgClient(adapter, workspace);
    const publicGuideKey = "public-guide";
    const publicGuideText = "PUBLIC-GUIDE-BODY-MARKER";
    await mkdir(path.join(fixture.dataRoot, "scopes", "global", "topics"), { recursive: true });
    await writeFile(path.join(fixture.dataRoot, "scopes", "global", "topics", publicGuideKey + ".md"), "---\nkey: \"" + publicGuideKey + "\"\ntitle: \"公开指南\"\nsummary: \"所有主体可只读\"\nupdated: \"2026-12-20T12:00:00.000Z\"\nscopeId: \"global\"\nvisibility: \"public\"\n---\n" + publicGuideText + "\n", "utf8");
    const metaD1 = ag.meta("ag-d1");
    const metaD2 = ag.meta("ag-d2");

    // 撤权前：授权绑定、读基准、写一笔成功。
    const startD1 = await ag.start("ag-d1");
    assert.equal(startD1.decision, "bound");
    assert.ok(injectionText(startD1).includes(JIA_HEAD));
    const epochD1 = policy.epochOf("ag-d1");
    assert.ok(Number.isInteger(epochD1) && epochD1 >= 1);
    assert.ok((await ag.call(metaD1, "memory_read", {})).content.includes("SHIORI07-CORE-BASE"));
    const beforeRevoke = await ag.call(metaD1, "memory_append", { section: "D-PRE", content: "D-PRE-REVOKE-MARK", operationId: "op-d-pre" }, { expectedEpoch: epochD1 });
    assertImmediateReceipt(beforeRevoke, { tool: "memory_append", operationId: "op-d-pre", fixture });

    // 撤权立刻阻断私有读写与注入（无需等会话过期）。
    policy.revoke("ag-d1");
    const revokedRead = await settle(ag.call(metaD1, "memory_read", {}, { expectedEpoch: epochD1 }));
    assert.equal(revokedRead.ok, false);
    assert.equal(revokedRead.error?.code, "UNAUTHORIZED");
    assert.equal(revokedRead.error?.details?.reason, "persona-revoked");
    const revokedWrite = await settle(ag.call(metaD1, "memory_append", { section: "D-REVOKED", content: "D-REVOKED-WRITE-MARK", operationId: "op-d-revoked-write" }, { expectedEpoch: epochD1 }));
    assert.equal(revokedWrite.ok, false);
    assert.equal(revokedWrite.error?.code, "UNAUTHORIZED");
    assert.equal(revokedWrite.error?.details?.reason, "persona-revoked");
    const revokedInject = await adapter.handlePreInvocation({ hookEventName: "PreInvocation", conversationId: "ag-d1", rootConversationId: "ag-d1", workspacePaths: [workspace], invocationNum: 0, initialNumSteps: 4, turnId: "turn-d-revoked" });
    assert.equal(revokedInject.decision, "denied");
    assert.equal(revokedInject.reason, "persona-revoked");
    assert.deepEqual(revokedInject.hookResult, {});
    let diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.ok(diskCore.includes("D-PRE-REVOKE-MARK"));
    assert.equal(diskCore.includes("D-REVOKED-WRITE-MARK"), false);

    // 撤权后公开专题仍可读；受限/私有与子代理写入被拒。
    const publicAfterRevoke = await ag.call(metaD1, "memory_read", { topic: publicGuideKey });
    assert.ok(publicAfterRevoke.content.includes(publicGuideText));
    const metaSub = ag.meta("ag-sub-d", { rootId: "ag-root-d", parentId: "ag-root-d" });
    const subPublic = await ag.call(metaSub, "memory_read", { topic: publicGuideKey });
    assert.ok(subPublic.content.includes(publicGuideText));
    const subPrivateRead = await settle(ag.call(metaSub, "memory_read", { topic: TOPIC_KEYS.restrictedX }));
    assert.equal(subPrivateRead.ok, false);
    assert.equal(subPrivateRead.error?.code, "UNAUTHORIZED");
    const subCoreRead = await settle(ag.call(metaSub, "memory_read", {}));
    assert.equal(subCoreRead.ok, false);
    assert.equal(subCoreRead.error?.code, "UNAUTHORIZED");
    const subWrite = await settle(ag.call(metaSub, "memory_append", { section: "D-SUB", content: "D-SUBAGENT-WRITE-MARK", operationId: "op-d-sub-write" }));
    assert.equal(subWrite.ok, false);
    assert.equal(subWrite.error?.code, "FORBIDDEN");
    assert.equal(subWrite.error?.details?.reason, "subagent-public-readonly");
    diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(diskCore.includes("D-SUBAGENT-WRITE-MARK"), false);

    // 重授推进 epoch：旧代次 expectedEpoch 即使在新代次下重试也被拒；新代次恢复写入。
    const epochD1New = policy.regrant("ag-d1");
    assert.ok(epochD1New > epochD1);
    const staleEpochAfterRegrant = await settle(ag.call(metaD1, "memory_append", { section: "D-STALE", content: "D-STALE-EPOCH-MARK", operationId: "op-d-stale-grant" }, { expectedEpoch: epochD1 }));
    assert.equal(staleEpochAfterRegrant.ok, false);
    assert.equal(staleEpochAfterRegrant.error?.code, "UNAUTHORIZED");
    const freshEpochWrite = await ag.call(metaD1, "memory_append", { section: "D-NEW", content: "D-REGIO-NEW-EPOCH-MARK", operationId: "op-d-new-grant" }, { expectedEpoch: epochD1New });
    assertImmediateReceipt(freshEpochWrite, { tool: "memory_append", operationId: "op-d-new-grant", fixture });
    assert.ok((await ag.call(metaD1, "memory_read", {}, { expectedEpoch: epochD1New })).content.includes("D-REGIO-NEW-EPOCH-MARK"));
    diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(diskCore.includes("D-STALE-EPOCH-MARK"), false);

    // 在途排队写：旧代次请求已过首次鉴权并排在 A 写事务之后；期间撤权+重授，放行后两者都必须重验失败。
    const startD2 = await ag.start("ag-d2");
    assert.equal(startD2.decision, "bound");
    await ag.call(metaD2, "memory_read", {});
    const epochD2 = policy.epochOf("ag-d2");
    const ticket = gate.pauseNext();
    const callsBefore = gate.writeCalls;
    const blockerPromise = ag.call(metaD2, "memory_append", { section: "D-BLOCK", content: "D-BLOCKER-MARK", operationId: "op-d-blocker" }, { expectedEpoch: epochD2 });
    await ticket.entered;
    const queuedPromise = ag.call(metaD2, "memory_append", { section: "D-QUEUE", content: "D-QUEUED-OLD-MARK", operationId: "op-d-queued" }, { expectedEpoch: epochD2 });
    await waitUntil(() => gate.writeCalls >= callsBefore + 2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const epochD2New = policy.regrant("ag-d2");
    assert.ok(epochD2New > epochD2);
    policy.revoke("ag-d2");
    const epochD2Final = policy.regrant("ag-d2");
    assert.ok(epochD2Final > epochD2);
    ticket.release();
    const [blockerOutcome, queuedOutcome] = await Promise.all([settle(blockerPromise), settle(queuedPromise)]);
    for (const outcome of [blockerOutcome, queuedOutcome]) {
      assert.equal(outcome.ok, false);
      assert.equal(outcome.error?.code, "UNAUTHORIZED");
    }
    assert.equal(blockerOutcome.error?.details?.reason, "expected-epoch-mismatch");
    assert.equal(queuedOutcome.error?.details?.reason, "expected-epoch-mismatch");
    diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(diskCore.includes("D-BLOCKER-MARK"), false);
    assert.equal(diskCore.includes("D-QUEUED-OLD-MARK"), false);
    // 重授后新代次写成功，旧代次 expectedEpoch 继续被拒。
    const recoveredWrite = await ag.call(metaD2, "memory_append", { section: "D-RECOVER", content: "D-RECOVERED-NEW-EPOCH-MARK", operationId: "op-d-recover" }, { expectedEpoch: epochD2Final });
    assertImmediateReceipt(recoveredWrite, { tool: "memory_append", operationId: "op-d-recover", fixture });
    diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(countOf(diskCore, "D-RECOVERED-NEW-EPOCH-MARK"), 1);
    const oldAgain = await settle(ag.call(metaD2, "memory_append", { section: "D-OLD", content: "D-OLD-AGAIN-MARK", operationId: "op-d-old-again" }, { expectedEpoch: epochD2 }));
    assert.equal(oldAgain.ok, false);
    assert.equal(oldAgain.error?.code, "UNAUTHORIZED");
  } finally {
    if (harness) await harness.stop().catch(() => {});
    await destroyFixture(fixture);
  }
});
test("共用核心预算：DSH 重载后 AG 面板与已有 MCP 会话按新水位写入，包含派生目录", async () => {
  const fixture = await createFixture();
  let harness;
  try {
    harness = await startDualHostHarness(fixture);
    const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
    const panel = createAppBackend({ env: {
      PLUGIN_DATA: path.join(fixture.base, "ag-panel"), SHIORI_DATA_ROOT: fixture.dataRoot,
      SHIORI_WRITE_MODE: "controlled",
    } });
    const snapshot = () => panel.handleAction("getSnapshot", { scopeId: "jia" });
    const save = (snap, content) => panel.handleAction("saveCore", {
      scopeId: "jia", content, expectedLibraryId: snap.libraryId, expectedRevision: snap.core.revision,
    });
    const adapter = createAgAdapter(fixture, harness, {
      label: "budget", policy: createRevocablePolicy(), writeCoordinator: createTestGate(fixture.dataRoot),
    });
    const ag = makeAgClient(adapter, fixture.dataRoot);
    const meta = ag.meta("ag-budget");
    await ag.start("ag-budget");
    assert.equal((await snapshot()).occupancy.coreHardCap, 10000);
    await ag.call(meta, "memory_read");
    await harness.stop();
    const core = { hardCapChars: 14000, softChars: 9800, hardChars: 12600, targetChars: 10500 };
    harness = await startDualHostHarness(fixture, { budgets: { core } });
    const snap = await snapshot();
    const occ = snap.occupancy;
    assert.deepEqual([occ.sharedCoreBudget, occ.coreSoftAt, occ.coreHardAt, occ.coreHardCap], [true, 9800, 12600, 14000]);
    assert.equal(occ.coreChars, snap.core.rendered.length);
    assert.ok(occ.coreChars > snap.core.body.length);
    // 已有会话保留重载前的读取基准，允许超过旧硬顶的合法追加。
    const appended = await ag.call(meta, "memory_append", { section: "扩大容量", content: "甲".repeat(10100), operationId: "budget-mcp" });
    assert.equal(appended.committed, true);
    const after = await snapshot();
    assert.ok(after.occupancy.coreChars > 10000);
    const directory = after.occupancy.coreChars - after.core.body.length;
    await assert.rejects(save(after, "乙".repeat(14001 - directory)), { code: "BUDGET_REJECTED" });
    const gate = (await save(after, "乙".repeat(12600 - directory))).snapshot;
    assert.equal(gate.occupancy.coreChars, 12600);
    await assert.rejects(save(gate, gate.core.body + "增"), { code: "BUDGET_REJECTED" });
    await ag.call(meta, "memory_read");
    const blocked = await ag.call(meta, "memory_append", { section: "硬水位", content: "增" });
    assert.equal(blocked.status, "budget-exceeded");
    assert.equal(blocked.committed, false);
    assert.equal((await snapshot()).occupancy.coreChars, 12600);
    await dshCall(harness, SESSION_IDS.mainA, "memory_read");
    const dshBlocked = await dshCall(harness, SESSION_IDS.mainA, "memory_append", { section: "硬水位", content: "增", operationId: "budget-dsh" });
    assert.equal(dshBlocked.committed, false);
    assert.equal((await snapshot()).occupancy.coreChars, 12600);
    await save(gate, "恢复短正文");
    await harness.stop();
    harness = await startDualHostHarness(fixture);
    assert.equal((await snapshot()).occupancy.coreHardCap, 10000);
  } finally {
    await harness?.stop();
    await destroyFixture(fixture);
  }
});

// ── T29-A: 双向写通 + 三时机 + 基准/幂等/脱敏 ─────────────────────────────
test("T29-A DSH↔AG 双向写：磁盘/工具即时可见、人设仅新会话采用、编辑基准与 operationId 幂等", async () => {
  const fixture = await createFixture();
  let harness = null;
  try {
    harness = await startDualHostHarness(fixture);
    const workspace = fixture.dataRoot;
    const policy = createRevocablePolicy();
    const gate = createTestGate(fixture.dataRoot);
    const adapter = createAgAdapter(fixture, harness, { label: "a", policy, writeCoordinator: gate });
    const ag = makeAgClient(adapter, workspace);
    const metaA1 = ag.meta("ag-a1");

    const startA1 = await ag.start("ag-a1");
    assert.equal(startA1.decision, "bound");
    const startMsgA1 = injectionText(startA1);
    assert.ok(startMsgA1.includes(JIA_HEAD));
    assert.ok(startMsgA1.includes("SHIORI07-CORE-BASE"));

    // 未读即写：受控双向写必须要求可信编辑基准；失败不得改盘。
    const beforeNoBaseline = await fixture.snapshot();
    const noBaseline = await settle(ag.call(metaA1, "memory_append", { section: "AG-Base", content: "AG-NO-BASELINE-MARK", operationId: "op-ag-nobase" }));
    assert.equal(noBaseline.ok, false);
    assert.equal(noBaseline.error?.code, "BASELINE_REQUIRED");
    assert.deepEqual(await fixture.snapshot(), beforeNoBaseline);

    // DSH 写 core：先真实工具读捕获基准，再追加；磁盘与 AG 读立即可见。
    await dshCall(harness, SESSION_IDS.mainA, "memory_read", {});
    const dshAppend = await dshCall(harness, SESSION_IDS.mainA, "memory_append", { section: "DSH-A", content: "DSH-A-MARK", operationId: "op-dsh-a" });
    assert.equal(dshAppend.committed, true);
    assert.equal(dshAppend.projection, "written-pending-projection");
    let diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(countOf(diskCore, "DSH-A-MARK"), 1);
    const agReadCore1 = await ag.call(metaA1, "memory_read", {});
    assert.ok(agReadCore1.content.includes("DSH-A-MARK"));

    // AG 写 core：走短事务 + 受控协调器，回执脱敏且即时可见。
    const agReceiptA = await ag.call(metaA1, "memory_append", { section: "AG-A", content: "AG-A-MARK", operationId: "op-ag-a" });
    assertImmediateReceipt(agReceiptA, { tool: "memory_append", operationId: "op-ag-a", fixture });
    assert.equal(agReceiptA.scope, "jia");
    diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(countOf(diskCore, "AG-A-MARK"), 1);
    assert.equal(countOf(diskCore, "DSH-A-MARK"), 1);
    const dshReadCore1 = await dshCall(harness, SESSION_IDS.mainA, "memory_read", {});
    assert.ok(dshReadCore1.content.includes("AG-A-MARK"));
    const dshTurn1 = await dshTurn(harness, SESSION_IDS.mainA);
    assert.ok(dshTurn1.result["shiori:core"].includes("AG-A-MARK"));

    // 同 operationId 重放：不重复追加，回执标 replayed 且内容仍只有一份。
    const agReplay = await ag.call(metaA1, "memory_append", { section: "AG-A", content: "AG-A-MARK", operationId: "op-ag-a" });
    assertSanitizedReceipt(agReplay, fixture);
    assert.equal(agReplay.status, "unchanged");
    assert.equal(agReplay.operationId, "op-ag-a");
    assert.equal(agReplay.ok, true);
    diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(countOf(diskCore, "AG-A-MARK"), 1, "operationId replay must not duplicate append");

    // AG 写人设：磁盘/工具读取即时可见；DSH 下一用户轮次采用，AG 当前会话沿用旧人设。
    await ag.call(metaA1, "soul_read", {});
    const personaV1 = PERSONAS.jia.content + "\n\nAG-PERSONA-V1";
    const soulReceipt1 = await ag.call(metaA1, "soul_update", { content: personaV1, operationId: "op-ag-soul-1" });
    assertSanitizedReceipt(soulReceipt1, fixture);
    assert.equal(soulReceipt1.ok, true);
    assert.equal(soulReceipt1.committed, true);
    assert.equal(soulReceipt1.tool, "soul_update");
    assert.equal(soulReceipt1.operationId, "op-ag-soul-1");
    assert.equal(soulReceipt1.injectPolicy, "new-session-only");
    assert.equal(soulReceipt1.projection, "written-pending-projection");
    assert.equal(typeof soulReceipt1.committedAt, "string");
    assert.equal(soulReceipt1.visibleAt, soulReceipt1.committedAt);
    assert.equal(soulReceipt1.replayed, false);
    const diskPersona1 = await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8");
    assert.ok(diskPersona1.includes("AG-PERSONA-V1"));
    const dshSoul1 = await dshCall(harness, SESSION_IDS.mainA, "soul_read", {});
    assert.ok(dshSoul1.content.includes("AG-PERSONA-V1"));
    const dshTurn2 = await dshTurn(harness, SESSION_IDS.mainA);
    assert.ok(dshTurn2.result["shiori:persona"].includes("AG-PERSONA-V1"));

    const oldAgPre1 = await ag.pre("ag-a1", 1);
    assert.equal(oldAgPre1.decision, "injected");
    const oldAgMsg1 = injectionText(oldAgPre1);
    assert.equal(oldAgMsg1.includes(JIA_HEAD), false, "normal turn core update must not re-inject persona");
    assert.equal(oldAgMsg1.includes("AG-PERSONA-V1"), false, "old AG session keeps adopted persona until new session");
    assert.ok(oldAgMsg1.includes("AG-A-MARK"), "old AG session still sees updated core");

    const startA2 = await ag.start("ag-a2");
    assert.equal(startA2.decision, "bound");
    assert.ok(injectionText(startA2).includes("AG-PERSONA-V1"));
    // 新会话 SessionStart 后的首个同内容 PreInvocation 不应重复注入。
    const initA2 = await ag.pre("ag-a2", 1);
    assert.equal(initA2.decision, "dedup-session-start");
    assert.deepEqual(initA2.hookResult, {});

    // DSH 写人设：DSH 下一用户轮次采用；AG 老会话正常轮不重注且压缩时仍锁存旧版；AG 新会话才采用 DSH 新版。
    const dshPersona2 = personaV1 + "\n\nDSH-PERSONA-V2";
    await dshCall(harness, SESSION_IDS.mainA, "soul_read", {});
    const dshSoulWrite = await dshCall(harness, SESSION_IDS.mainA, "soul_update", { content: dshPersona2, operationId: "op-dsh-soul-2" });
    assert.equal(dshSoulWrite.committed, true);
    const diskPersona2 = await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8");
    assert.ok(diskPersona2.includes("DSH-PERSONA-V2"));
    const dshTurn3 = await dshTurn(harness, SESSION_IDS.mainA);
    assert.ok(dshTurn3.result["shiori:persona"].includes("DSH-PERSONA-V2"));

    const oldAgPre2 = await ag.pre("ag-a1", 2);
    assert.equal(oldAgPre2.decision, "dedup-unchanged");
    assert.deepEqual(oldAgPre2.hookResult, {});
    const oldAgCompact2 = await ag.pre("ag-a1", 3, { lifecycle: "compact" });
    assert.equal(oldAgCompact2.decision, "injected");
    const oldAgMsg2 = injectionText(oldAgCompact2);
    assert.ok(oldAgMsg2.includes(JIA_HEAD));
    assert.equal(oldAgMsg2.includes("AG-PERSONA-V1"), false);
    assert.equal(oldAgMsg2.includes("DSH-PERSONA-V2"), false);
    const newAgPre2 = await ag.pre("ag-a2", 2);
    assert.equal(newAgPre2.decision, "dedup-unchanged");
    assert.deepEqual(newAgPre2.hookResult, {});
    const newAgCompact2 = await ag.pre("ag-a2", 3, { lifecycle: "compact" });
    assert.equal(newAgCompact2.decision, "injected");
    const newAgMsg2 = injectionText(newAgCompact2);
    assert.ok(newAgMsg2.includes("AG-PERSONA-V1"));
    assert.equal(newAgMsg2.includes("DSH-PERSONA-V2"), false, "ag-a2 adopted AG-PERSONA-V1 and must not switch mid-session");
    const startA3 = await ag.start("ag-a3");
    assert.equal(startA3.decision, "bound");
    assert.ok(injectionText(startA3).includes("DSH-PERSONA-V2"));

    // AG 旧 operationId 重放不可把最新人设覆写回旧版本。
    const soulReplay = await ag.call(metaA1, "soul_update", { content: personaV1, operationId: "op-ag-soul-1" });
    assertSanitizedReceipt(soulReplay, fixture);
    assert.equal(soulReplay.status, "unchanged");
    assert.equal(soulReplay.operationId, "op-ag-soul-1");
    assert.ok((await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8")).includes("DSH-PERSONA-V2"));

    // AG 写公开专题创建 + DSH 读：受控工具面覆盖更多模型写工具。
    await dshCall(harness, SESSION_IDS.mainA, "memory_list_topics", {});
    const topicReceipt = await ag.call(metaA1, "topic_create", {
      topic: "ag-created-topic", title: "AG 创建专题", summary: "AG 双向写合成专题", group: [GROUP_KEY], operationId: "op-ag-topic-create",
    });
    assertImmediateReceipt(topicReceipt, { tool: "topic_create", operationId: "op-ag-topic-create", fixture });
    const dshReadAgTopic = await dshCall(harness, SESSION_IDS.mainA, "memory_read", { topic: "ag-created-topic" });
    assert.equal(dshReadAgTopic.exists, true);
    const dshTopicList = await dshCall(harness, SESSION_IDS.mainA, "memory_list_topics", {});
    const dshTopicListJson = JSON.stringify(dshTopicList);
    assert.ok(dshTopicListJson.includes("ag-created-topic"));
    assert.ok(dshTopicListJson.includes("AG 创建专题"));

    // 全程只改 jia Core / persona，不串 yi 人设卡。
    assert.equal(await readFile(path.join(fixture.dataRoot, "persona", "yi.md"), "utf8"), PERSONAS.yi.content);
  } finally {
    if (harness) await harness.stop().catch(() => {});
    await destroyFixture(fixture);
  }
});

// ── T29-E: 单宿主容错（只 DSH / 仅 AG 均独立运行；零串卡/重复投递/丢失更新） ──────
test("T29-E 单宿主容错：只 DSH 或仅 AG 各自独立读写，恢复后互见更新且零重复投递/零串卡", async (t) => {
  const fixture = await createFixture();
  let harness = null;
  try {
    harness = await startDualHostHarness(fixture);
    const workspace = fixture.dataRoot;

    // 仅 DSH 在线：未创建任何 AG 适配器/钩子，读基准、写、下轮注入均独立完成。
    const dshBase = await dshCall(harness, SESSION_IDS.mainA, "memory_read", {});
    assert.ok(dshBase.content.includes("SHIORI07-CORE-BASE"));
    const dshSolo = await dshCall(harness, SESSION_IDS.mainA, "memory_append", { section: "DSH-SOLO", content: "DSH-SOLO-MARK", operationId: "op-e-dsh-solo" });
    assert.equal(dshSolo.committed, true);
    assert.ok((await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8")).includes("DSH-SOLO-MARK"));
    const dshTurnSolo = await dshTurn(harness, SESSION_IDS.mainA);
    assert.ok(dshTurnSolo.result["shiori:core"].includes("DSH-SOLO-MARK"));
    const snapAfterDshOnly = await fixture.snapshot();

    // 仅 AG 在线（此阶段不调用任何 DSH 工具/钩子/瀑布流）：能读 DSH 已写内容并写回。
    const policy = createRevocablePolicy();
    const gate = createTestGate(fixture.dataRoot);
    const adapter = createAgAdapter(fixture, harness, { label: "e", policy, writeCoordinator: gate });
    const ag = makeAgClient(adapter, workspace);
    const meta = ag.meta("ag-e1");
    const start1 = await ag.start("ag-e1");
    assert.equal(start1.decision, "bound");
    const startMsg = injectionText(start1);
    assert.ok(startMsg.includes(JIA_HEAD));
    assert.equal(countOf(startMsg, "DSH-SOLO-MARK"), 1);
    // 内容未变时重复 SessionStart 直接复用状态、零重复注入。
    const startAgain = await ag.start("ag-e1");
    assert.equal(startAgain.decision, "existing");
    assert.deepEqual(startAgain.hookResult, {});
    const agSeesDsh = await ag.call(meta, "memory_read", {});
    assert.ok(agSeesDsh.content.includes("DSH-SOLO-MARK"));
    const agSolo = await ag.call(meta, "memory_append", { section: "AG-SOLO", content: "AG-SOLO-MARK", operationId: "op-e-ag-solo" });
    assertImmediateReceipt(agSolo, { tool: "memory_append", operationId: "op-e-ag-solo", fixture });
    let diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    assert.equal(countOf(diskCore, "DSH-SOLO-MARK"), 1);
    assert.equal(countOf(diskCore, "AG-SOLO-MARK"), 1);

    // AG 写后核心内容变化：新内容只在后续轮次增量投递一次，同轮后续步骤与未变更的下一轮均不再重复投。
    const firstTurn = await ag.pre("ag-e1", 1, { turnId: "turn-e-1" });
    assert.equal(firstTurn.decision, "injected");
    const firstTurnMsg = injectionText(firstTurn);
    assert.equal(countOf(firstTurnMsg, "DSH-SOLO-MARK"), 1);
    assert.equal(countOf(firstTurnMsg, "AG-SOLO-MARK"), 1);
    assert.equal(firstTurnMsg.includes(JIA_HEAD), false, "Core 增量更新不得重复投递人设");
    const dupSameTurn = await ag.pre("ag-e1", 2, { turnId: "turn-e-1" });
    assert.equal(dupSameTurn.decision, "dedup-same-turn");
    assert.deepEqual(dupSameTurn.hookResult, {});
    const secondTurn = await ag.pre("ag-e1", 3, { turnId: "turn-e-2" });
    assert.equal(secondTurn.decision, "dedup-unchanged");
    assert.deepEqual(secondTurn.hookResult, {});
    const thirdTurn = await ag.pre("ag-e1", 4, { turnId: "turn-e-3" });
    assert.equal(thirdTurn.decision, "dedup-unchanged");
    assert.deepEqual(thirdTurn.hookResult, {});
    const sessionFiles = await readdir(path.join(fixture.base, "ag-state-e", "ag-sessions"));
    assert.equal(sessionFiles.length, 1, "single AG session state must not fork or duplicate");

    // DSH 恢复后看到 AG 离线期间的更新且不重复；再写一笔，AG 也能看到。
    const dshAfterAg = await dshCall(harness, SESSION_IDS.mainA, "memory_read", {});
    assert.ok(dshAfterAg.content.includes("DSH-SOLO-MARK"));
    assert.ok(dshAfterAg.content.includes("AG-SOLO-MARK"));
    assert.equal(countOf(dshAfterAg.content, "AG-SOLO-MARK"), 1);
    const dshAfterWrite = await dshCall(harness, SESSION_IDS.mainA, "memory_append", { section: "DSH-AFTER", content: "DSH-AFTER-AG-MARK", operationId: "op-e-dsh-after" });
    assert.equal(dshAfterWrite.committed, true);
    const agSeesDshAgain = await ag.call(meta, "memory_read", {});
    assert.ok(agSeesDshAgain.content.includes("DSH-AFTER-AG-MARK"));
    assert.ok(agSeesDshAgain.content.includes("DSH-SOLO-MARK"));
    diskCore = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
    for (const marker of ["DSH-SOLO-MARK", "AG-SOLO-MARK", "DSH-AFTER-AG-MARK"]) {
      assert.equal(countOf(diskCore, marker), 1, marker + " must appear exactly once");
    }

    // 串卡与差异摘要：仅 jia core 变更，yi 人设字节不变。
    assert.equal(await readFile(path.join(fixture.dataRoot, "persona", "yi.md"), "utf8"), PERSONAS.yi.content);
    assert.equal(await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8"), PERSONAS.jia.content);
    const finalSnap = await fixture.snapshot();
    const diff = diffSnapshots(snapAfterDshOnly, finalSnap);
    assert.deepEqual(diff.changedFiles, ["scopes/jia/core.md"]);
    assert.deepEqual(diff.addedFiles, []);
    assert.deepEqual(diff.removedFiles, []);
    assert.equal(diff.digestChanged, true);
    t.diagnostic("single-host diff " + JSON.stringify({ changedFiles: diff.changedFiles, addedFiles: diff.addedFiles, removedFiles: diff.removedFiles }));
  } finally {
    if (harness) await harness.stop().catch(() => {});
    await destroyFixture(fixture);
  }
});

// ── T29-F: MCP server 环境开关/档位投影/红线错误码/真实受控锁不挂起 ─────────────
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

test("T29-F 受控 MCP server：环境开关/档位裁剪/子代理与红线错误码/受控锁下写人设不挂起", async () => {
  const fixture = await createFixture();
  try {
    await fixture.stopController();
    const workspace = fixture.dataRoot;
    const policyPath = path.join(fixture.base, "mcp-revocable-policy.mjs");
    const policySource = [
      "let epoch = 1;",
      "export function createBindingPolicy() {",
      "  return {",
      "    async preview() { return { allowed: true, reason: 'preview', binding: { scopeId: 'jia', personaId: 'jia', epoch } }; },",
      "    async bind() { return { allowed: true, reason: 'bound', binding: { scopeId: 'jia', personaId: 'jia', epoch } }; },",
      "    async authorize(ctx, request = {}) {",
      "      const action = request?.action;",
      "      const resource = request?.resource ?? {};",
      "      const publicTopic = (action === 'read' || action === 'search') && resource.kind === 'topic' && resource.visibility === 'public';",
      "      if (!['read', 'search', 'inject', 'write'].includes(action)) return { allowed: false, reason: 'action-forbidden', binding: null };",
      "      if (!ctx?.sessionId || !ctx.rootSessionId) return publicTopic ? { allowed: true, reason: 'public', binding: null } : { allowed: false, reason: 'missing-identity', binding: null };",
      "      if (ctx.role !== 'main') return publicTopic ? { allowed: true, reason: 'public-only', binding: null } : { allowed: false, reason: 'subagent-denied', binding: null };",
      "      if (publicTopic) return { allowed: true, reason: 'public', binding: null };",
      "      return { allowed: true, reason: 'authorized', binding: { scopeId: 'jia', personaId: 'jia', epoch } };",
      "    },",
      "    async switchPersona() { return { allowed: false, reason: 'disabled', binding: null }; },",
      "  };",
      "}",
      "",
    ].join("\n");
    await writeFile(policyPath, policySource, "utf8");
    const publicGuideKey = "mcp-public-guide";
    const publicGuideText = "MCP-PUBLIC-GUIDE-BODY";
    await mkdir(path.join(fixture.dataRoot, "scopes", "global", "topics"), { recursive: true });
    await writeFile(path.join(fixture.dataRoot, "scopes", "global", "topics", publicGuideKey + ".md"), "---\nkey: \"" + publicGuideKey + "\"\ntitle: \"公开指南\"\nsummary: \"所有主体只读\"\nupdated: \"2026-12-20T12:00:00.000Z\"\nscopeId: \"global\"\nvisibility: \"public\"\n---\n" + publicGuideText + "\n", "utf8");

    const baseEnv = { SHIORI_DATA_ROOT: workspace, SHIORI_AG_STATE_DIR: path.join(fixture.base, "ag-mcp-default") };

    // 缺省只读：默认 standard 暴露 5 个只读工具，full 暴露 6 个只读工具。
    const defaultAdapter = await createServerAdapterFromEnv({ ...baseEnv });
    assert.equal(defaultAdapter.diagnostics().writeMode, "read-only");
    assert.equal(defaultAdapter.diagnostics().writeEnabled, false);
    assert.deepEqual(defaultAdapter.listTools().map((tool) => tool.name), READ_ONLY_STANDARD);
    const defaultReadHandler = createMcpHandler({ adapter: defaultAdapter });
    const defaultList = await defaultReadHandler.handleMethod("tools/list", {});
    assert.deepEqual(defaultList.tools, defaultAdapter.listTools());
    await assert.rejects(defaultAdapter.executeTool("memory_append", { section: "X", content: "MCP-READONLY-WRITE-MARK", operationId: "op-f-readonly" }, {}), (error) => error?.code === "FORBIDDEN");
    const readOnlyFull = await createServerAdapterFromEnv({ ...baseEnv, SHIORI_TOOL_MODE: "full", SHIORI_WRITE_MODE: "read-only" });
    assert.equal(readOnlyFull.diagnostics().writeMode, "read-only");
    assert.deepEqual(readOnlyFull.listTools().map((tool) => tool.name), READ_ONLY_FULL);

    // 开关解析：非法值/缺 dataRoot 明确报错；别名开启 controlled。
    await assert.rejects(createServerAdapterFromEnv({ ...baseEnv, SHIORI_WRITE_MODE: "banana" }), /unsupported SHIORI_WRITE_MODE/);
    await assert.rejects(createServerAdapterFromEnv({ SHIORI_WRITE_MODE: "controlled", SHIORI_POLICY_MODULE: policyPath }), /requires SHIORI_DATA_ROOT/);
    const aliasEnabled = await createServerAdapterFromEnv({ ...baseEnv, SHIORI_WRITE_ENABLED: "true" });
    assert.equal(aliasEnabled.diagnostics().writeMode, "controlled");
    assert.deepEqual(aliasEnabled.listTools().map((tool) => tool.name), STANDARD_WRITE_NAMES);
    const aliasMode = await createServerAdapterFromEnv({ ...baseEnv, SHIORI_AG_WRITE_MODE: "enabled" });
    assert.equal(aliasMode.diagnostics().writeMode, "controlled");
    assert.deepEqual(aliasMode.listTools().map((tool) => tool.name), STANDARD_WRITE_NAMES);

    // controlled 无策略：工具面展示写工具但调用仍默认拒绝。
    const controlledNoPolicy = await createServerAdapterFromEnv({ ...baseEnv, SHIORI_WRITE_MODE: "controlled" });
    assert.equal(controlledNoPolicy.diagnostics().writeMode, "controlled");
    assert.equal(controlledNoPolicy.diagnostics().hasPolicy, false);
    assert.deepEqual(controlledNoPolicy.listTools().map((tool) => tool.name), STANDARD_WRITE_NAMES);
    const noPolicyCall = await settle(controlledNoPolicy.executeTool("memory_append", { section: "X", content: "MCP-NOPOLICY-WRITE-MARK", operationId: "op-f-nopolicy" }, {}));
    assert.equal(noPolicyCall.ok, false);
    assert.equal(noPolicyCall.error?.code, "UNAUTHORIZED");

    // 受控 + 策略：三档工具面和裁剪一致（full 17 / standard 11 / lite 10）。
    const policyEnv = { ...baseEnv, SHIORI_WRITE_MODE: "controlled", SHIORI_POLICY_MODULE: policyPath, SHIORI_TOOL_MODE: "full", SHIORI_AG_STATE_DIR: path.join(fixture.base, "ag-mcp-full") };
    const fullAdapter = await createServerAdapterFromEnv(policyEnv);
    assert.equal(fullAdapter.diagnostics().writeMode, "controlled");
    assert.equal(fullAdapter.diagnostics().writeEnabled, true);
    assert.equal(fullAdapter.diagnostics().hasPolicy, true);
    assert.deepEqual(fullAdapter.listTools().map((tool) => tool.name), FULL_WRITE_NAMES);
    const liteAdapter = await createServerAdapterFromEnv({ ...policyEnv, SHIORI_TOOL_MODE: "lite", SHIORI_AG_STATE_DIR: path.join(fixture.base, "ag-mcp-lite") });
    assert.deepEqual(liteAdapter.listTools().map((tool) => tool.name), LITE_WRITE_NAMES);
    const standardAdapter = await createServerAdapterFromEnv({ ...policyEnv, SHIORI_TOOL_MODE: "standard", SHIORI_AG_STATE_DIR: path.join(fixture.base, "ag-mcp-standard") });
    assert.deepEqual(standardAdapter.listTools().map((tool) => tool.name), STANDARD_WRITE_NAMES);

    const handler = createMcpHandler({ adapter: fullAdapter });
    const listViaHandler = await handler.handleMethod("tools/list", {});
    assert.deepEqual(listViaHandler.tools, fullAdapter.listTools());
    const metaMain = { "antigravity.google/conversation_id": "mcp-main-f", "antigravity.google/root_conversation_id": "mcp-main-f" };
    const metaSub = { "antigravity.google/conversation_id": "mcp-sub-f", "antigravity.google/root_conversation_id": "mcp-main-f", "antigravity.google/parent_conversation_id": "mcp-main-f" };

    // 通过同一 MCP 会话先读建立编辑基准，再写 core：回执脱敏且磁盘/工具读取立即生效。
    const baselineRes = await withTimeout(handler.handleMethod("tools/call", { name: "memory_read", arguments: {}, _meta: metaMain }), 5000, "MCP baseline memory_read");
    assert.ok(baselineRes.structuredContent.content.includes("SHIORI07-CORE-BASE"));
    const writeRes = await withTimeout(handler.handleMethod("tools/call", {
      name: "memory_append",
      arguments: { section: "MCP-F", content: "MCP-F-WRITE-MARK", operationId: "op-mcp-write" },
      _meta: metaMain,
    }), 5000, "MCP memory_append");
    assert.equal(writeRes.isError, undefined);
    const writeReceipt = writeRes.structuredContent;
    assert.equal(writeReceipt.ok, true);
    assert.equal(writeReceipt.committed, true);
    assert.equal(writeReceipt.tool, "memory_append");
    assert.equal(writeReceipt.operationId, "op-mcp-write");
    assert.equal(writeReceipt.injectPolicy, "immediate");
    assert.equal(writeReceipt.visibleAt, writeReceipt.committedAt);
    assert.equal(JSON.stringify(writeReceipt).includes(workspace), false);
    let diskCore = await readFile(path.join(workspace, "scopes", "jia", "core.md"), "utf8");
    assert.equal(countOf(diskCore, "MCP-F-WRITE-MARK"), 1);
    const readRes = await withTimeout(handler.handleMethod("tools/call", { name: "memory_read", arguments: {}, _meta: metaMain }), 5000, "MCP memory_read");
    assert.ok(readRes.structuredContent.content.includes("MCP-F-WRITE-MARK"));
    assert.ok(readRes.structuredContent.content.includes("SHIORI07-CORE-BASE"));

    // 真实 .shiori-ag-tx 外层锁 + 人设提交冲突库复查：必须完成不挂起（死锁回归）。
    const soulReadRes = await withTimeout(handler.handleMethod("tools/call", { name: "soul_read", arguments: {}, _meta: metaMain }), 5000, "MCP soul_read");
    assert.ok(soulReadRes.structuredContent.content.includes(PERSONAS.jia.content.split("\n").find((line) => line.trim().length > 0)));
    const newPersona = PERSONAS.jia.content + "\n\nMCP-F-PERSONA-MARK";
    const soulRes = await withTimeout(handler.handleMethod("tools/call", {
      name: "soul_update",
      arguments: { content: newPersona, operationId: "op-mcp-soul" },
      _meta: metaMain,
    }), 5000, "MCP soul_update");
    assert.equal(soulRes.isError, undefined);
    const soulReceipt = soulRes.structuredContent;
    assert.equal(soulReceipt.ok, true);
    assert.equal(soulReceipt.committed, true);
    assert.equal(soulReceipt.tool, "soul_update");
    assert.equal(soulReceipt.operationId, "op-mcp-soul");
    assert.equal(soulReceipt.injectPolicy, "new-session-only");
    assert.equal(typeof soulReceipt.committedAt, "string");
    assert.equal(soulReceipt.visibleAt, soulReceipt.committedAt);
    assert.equal(soulReceipt.replayed, false);
    assert.ok((await readFile(path.join(workspace, "persona", "jia.md"), "utf8")).includes("MCP-F-PERSONA-MARK"));
    assert.equal(await readFile(path.join(workspace, "persona", "yi.md"), "utf8"), PERSONAS.yi.content);
    assert.ok(await readdir(path.join(workspace, ".shiori-ag-tx")));

    // 硬红线：高危管理/切卡/授权/裁决永远 FORBIDDEN，与策略是否授权无关。
    const redlineNames = ["group_manage", "spark_forget", "switch_persona", "persona_switch", "authorize", "grant_access", "revoke_access", "resolve_conflict"];
    for (const name of redlineNames) {
      const redline = await settle(fullAdapter.executeTool(name, {}, metaMain));
      assert.equal(redline.ok, false, name + " must be forbidden");
      assert.equal(redline.error?.code, "FORBIDDEN", name);
      assert.equal(redline.error?.details?.reason, "antigravity-redline", name);
    }
    await assert.rejects(liteAdapter.executeTool("soul_update", { content: "LITE-NO-SOUL", operationId: "op-f-lite-soul" }, metaMain), (error) => error?.code === "FORBIDDEN" && error?.details?.reason === "mode-hidden");
    const liteForbidden = await settle(liteAdapter.executeTool("group_manage", {}, metaMain));
    assert.equal(liteForbidden.error?.code, "FORBIDDEN");
    assert.equal(liteForbidden.error?.details?.reason, "antigravity-redline");

    // 子代理：只能公开只读；写/高危/私有均拒，公开专题可读。
    const subWrite = await settle(fullAdapter.executeTool("memory_append", { section: "MCP-SUB", content: "MCP-SUB-WRITE-MARK", operationId: "op-f-sub-write" }, metaSub));
    assert.equal(subWrite.ok, false);
    assert.equal(subWrite.error?.code, "FORBIDDEN");
    assert.equal(subWrite.error?.details?.reason, "subagent-public-readonly");
    const subPrivateRead = await settle(fullAdapter.executeTool("memory_read", {}, metaSub));
    assert.equal(subPrivateRead.ok, false);
    assert.equal(subPrivateRead.error?.code, "UNAUTHORIZED");
    const subPublicRead = await fullAdapter.executeTool("memory_read", { topic: publicGuideKey }, metaSub);
    assert.ok(subPublicRead.content.includes(publicGuideText));
    diskCore = await readFile(path.join(workspace, "scopes", "jia", "core.md"), "utf8");
    assert.equal(diskCore.includes("MCP-SUB-WRITE-MARK"), false);

    // MCP 错误语义：FORBIDDEN/INVALID_INPUT→JSON-RPC -32602；UNAUTHORIZED→isError=true 结构化错误。
    const rpcForbidden = await handler.processMessage({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "memory_append", arguments: { section: "S", content: "x", operationId: "op-f-rpc-sub" }, _meta: metaSub } });
    assert.equal(rpcForbidden.error?.code, -32602);
    const rpcInvalid = await handler.processMessage({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "memory_read", arguments: { scopeId: "evil" }, _meta: metaMain } });
    assert.equal(rpcInvalid.error?.code, -32602);
    const rpcUnknown = await handler.processMessage({ jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "not-a-shiori-tool", arguments: {}, _meta: metaMain } });
    assert.equal(rpcUnknown.error?.code, -32602);
    const rpcRedline = await handler.processMessage({ jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "resolve_conflict", arguments: {}, _meta: metaMain } });
    assert.equal(rpcRedline.error?.code, -32602);
    const rpcUnauthorized = await handler.processMessage({ jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "memory_read", arguments: {}, _meta: metaSub } });
    assert.equal(rpcUnauthorized.error, undefined);
    assert.equal(rpcUnauthorized.result.isError, true);
    assert.equal(rpcUnauthorized.result.structuredContent.error.code, "UNAUTHORIZED");
  } finally {
    await destroyFixture(fixture);
  }
});

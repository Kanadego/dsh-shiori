// 0.5 批次 4 · B 线：wire 契约三处一致性 + 热度参数三方法的 RPC 契约测试。
//
// 三处清单必须逐字同集合、同顺序（任务书验收）：
//   1) src/plugin/protocol.mjs 的 MANAGEMENT_METHODS 键序；
//   2) src/plugin/client-rpc.mjs 的 CONTRACT_METHODS；
//   3) src/plugin/controller.mjs 的 DRAINED_MANAGEMENT_METHODS（= CONTRACT 去掉
//      纯内存 getStatus，同序）。
// controller 在构造期用 methodSetMismatch 做集合级硬闸；顺序由本测试从源码
// 抽取数组文本钉死（DRAINED 未导出，源码级抽取避免为测试扩 API）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKQ = join(HERE, "..", "..");
const load = (rel) => import(pathToFileURL(join(WORKQ, rel)).href);

const { MANAGEMENT_METHODS, MANAGEMENT_METHOD_NAMES, validateManagementPayload } = await load("src/plugin/protocol.mjs");
const { CONTRACT_METHODS, mountShioriRpc } = await load("src/plugin/client-rpc.mjs");
const { createShioriPluginController, panelConflictAuthorize } = await load("src/plugin/controller.mjs");
const { PANEL_V07_METHODS } = await load("src/plugin/panel-v07.mjs");
const { createConflictStore } = await load("src/storage/conflict-store.mjs");
const requireFromSrc = createRequire(pathToFileURL(join(WORKQ, "src", "plugin", "client-rpc.mjs")));
const { remoteMethods, RemoteError } = await import(
  pathToFileURL(requireFromSrc.resolve("@deepseek-ai/dsh-typert-protocol")).href
);

test("wire 28：protocol / CONTRACT_METHODS / DRAINED 三处逐字同集合、同顺序（0.7 panelV07 七方法在末尾）", async () => {
  // 规格连带：wire 21→28（0.7 T27 面板可信后端七方法追加在 undoAutoRun 之后；DRAINED 20→27）。
  assert.deepEqual([...MANAGEMENT_METHOD_NAMES], [...CONTRACT_METHODS], "protocol 键序与 CONTRACT_METHODS 逐字一致");
  assert.equal(CONTRACT_METHODS.length, 28);
  assert.deepEqual(
    [...CONTRACT_METHODS.slice(14, 17)],
    ["getTemperatureSettings", "simulateTemperature", "recordTemperatureChange"],
    "热度参数三方法仍在第 15/16/17 位（B 线位置不动）",
  );
  assert.deepEqual(
    [...CONTRACT_METHODS.slice(17, 21)],
    ["getAutoStatus", "runAutoEvaluation", "applyAutoChanges", "undoAutoRun"],
    "auto 四方法仍在第 18..21 位",
  );
  assert.deepEqual(
    [...CONTRACT_METHODS.slice(-7)],
    [...PANEL_V07_METHODS],
    "0.7 面板七方法按固定顺序追加在 undoAutoRun 之后",
  );

  const source = readFileSync(join(WORKQ, "src", "plugin", "controller.mjs"), "utf8");
  const match = /const DRAINED_MANAGEMENT_METHODS = \[([\s\S]*?)\];/.exec(source);
  assert.ok(match, "controller.mjs 必须存在 DRAINED_MANAGEMENT_METHODS 数组");
  const drained = [...match[1].matchAll(/"([^"]+)"/g)].map((hit) => hit[1]);
  assert.equal(drained.length, 27);
  assert.deepEqual(drained, CONTRACT_METHODS.filter((name) => name !== "getStatus"), "DRAINED 与 CONTRACT（去 getStatus）同序同字");

  // 真实构造（inert：shadow + 双 null 根）不抛 → controller 内部集合闸通过。
  const ctx = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
  const controller = await createShioriPluginController(ctx, {
    mode: "shadow", allowActive: false, dataRoot: null, stateRoot: null,
  });
  assert.equal(typeof controller.management.getTemperatureSettings, "function");
  assert.equal(typeof controller.management.simulateTemperature, "function");
  assert.equal(typeof controller.management.recordTemperatureChange, "function");
  assert.equal(typeof controller.management.getAutoStatus, "function");
  assert.equal(typeof controller.management.runAutoEvaluation, "function");
  assert.equal(typeof controller.management.applyAutoChanges, "function");
  assert.equal(typeof controller.management.undoAutoRun, "function");
  // 0.7 T27：panelV07 命名空间与顶层 7 方法同时暴露。
  assert.ok(controller.management.panelV07);
  for (const name of PANEL_V07_METHODS) {
    assert.equal(typeof controller.management[name], "function", `management.${name} 必须为函数`);
  }
});

test("wire 17：三新方法 schema 闭合（input/output 显式 false）、必填字段与输出键冻结", () => {
  const getSettings = MANAGEMENT_METHODS.getTemperatureSettings;
  assert.equal(getSettings.inputSchema.additionalProperties, false);
  assert.deepEqual(getSettings.inputSchema.properties, {});
  assert.deepEqual(getSettings.outputSchema.required,
    ["current", "defaults", "specs", "crossChecks", "hysteresis", "audit"]);
  assert.equal(getSettings.outputSchema.additionalProperties, false);
  assert.deepEqual(getSettings.outputSchema.properties.auditError, { type: "string" });

  const simulate = MANAGEMENT_METHODS.simulateTemperature;
  assert.deepEqual(simulate.inputSchema.required, ["params"]);
  assert.deepEqual(simulate.inputSchema.properties.params, { type: "object", additionalProperties: true });
  assert.deepEqual(simulate.outputSchema.required, ["base", "candidate", "transitions", "l1DeltaChars", "alarms"]);
  assert.deepEqual(simulate.outputSchema.properties.l1DeltaChars, { type: "integer" }, "字符净变化可为负，只声明整数");

  const record = MANAGEMENT_METHODS.recordTemperatureChange;
  assert.deepEqual(record.inputSchema.required, ["params", "operationId"]);
  assert.deepEqual(record.outputSchema.required, ["recorded", "replay", "changes"]);
});

test("wire 17：payload 闭包校验（未知键/缺必填/operationId 非法一律 INVALID_INPUT）", () => {
  assert.throws(() => validateManagementPayload("getTemperatureSettings", { rogue: 1 }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("simulateTemperature", {}), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("simulateTemperature", { params: {}, rogue: 1 }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("recordTemperatureChange", { params: {} }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("recordTemperatureChange", { params: {}, operationId: "" }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("recordTemperatureChange", { params: {}, operationId: "has space" }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("recordTemperatureChange", { params: {}, operationId: "x".repeat(129) }), (e) => e.code === "INVALID_INPUT");
  assert.deepEqual(validateManagementPayload("recordTemperatureChange", { params: { s0Days: 30 }, operationId: "op-1" }),
    { params: { s0Days: 30 }, operationId: "op-1" });
});

// ── 0.5 批次 5 · A 线（wire 18/19/20/21）：auto 四方法 schema 契约 ─────────────

test("wire 21：auto 四方法 schema 闭合（input/output 显式 false）、必填字段与输出键冻结", () => {
  const getAutoStatus = MANAGEMENT_METHODS.getAutoStatus;
  assert.equal(getAutoStatus.inputSchema.additionalProperties, false);
  assert.deepEqual(getAutoStatus.inputSchema.properties, {});
  assert.deepEqual(getAutoStatus.outputSchema.required,
    ["scope", "enabled", "mode", "lastEvaluatedAt", "lastEvaluatedBy", "nextTrigger", "fuse", "stats", "params", "lastRuns"]);
  assert.equal(getAutoStatus.outputSchema.additionalProperties, false);
  assert.deepEqual(getAutoStatus.outputSchema.properties.mode, { enum: ["off", "suggest", "auto"] });

  const runAutoEvaluation = MANAGEMENT_METHODS.runAutoEvaluation;
  assert.deepEqual(runAutoEvaluation.inputSchema.properties, {});
  assert.deepEqual(runAutoEvaluation.outputSchema.required,
    ["scope", "evaluatedAt", "trigger", "fused", "fuse", "stats", "replay", "candidates", "plan"]);
  assert.deepEqual(runAutoEvaluation.outputSchema.properties.trigger, { enum: ["manual", "human-turn", "soft-watermark"] });

  const applyAutoChanges = MANAGEMENT_METHODS.applyAutoChanges;
  assert.deepEqual(applyAutoChanges.inputSchema.required, ["operationId"]);
  assert.deepEqual(applyAutoChanges.outputSchema.required,
    ["runId", "replay", "evaluatedAt", "trigger", "applied", "skipped", "failed", "truncated", "ops", "groupRestore"]);
  assert.deepEqual(applyAutoChanges.outputSchema.properties.applied, { type: "integer", minimum: 0 });

  const undoAutoRun = MANAGEMENT_METHODS.undoAutoRun;
  assert.deepEqual(undoAutoRun.inputSchema.required, ["runId"]);
  assert.deepEqual(undoAutoRun.outputSchema.required,
    ["runId", "replay", "undoneAt", "reverted", "alreadyUndone", "skipped", "failed", "ops"]);
  assert.deepEqual(undoAutoRun.outputSchema.properties.replay, { type: "boolean" });
});

test("wire 21：auto 四方法 payload 闭包校验（未知键/缺必填一律 INVALID_INPUT）", () => {
  assert.throws(() => validateManagementPayload("getAutoStatus", { rogue: 1 }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("runAutoEvaluation", { rogue: 1 }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("applyAutoChanges", {}), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("applyAutoChanges", { operationId: "op-1", rogue: 1 }), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("undoAutoRun", {}), (e) => e.code === "INVALID_INPUT");
  assert.throws(() => validateManagementPayload("undoAutoRun", { runId: "" }), (e) => e.code === "INVALID_INPUT");
  assert.deepEqual(validateManagementPayload("getAutoStatus", {}), {});
  assert.deepEqual(validateManagementPayload("applyAutoChanges", { operationId: "op-1" }), { operationId: "op-1" });
  assert.deepEqual(validateManagementPayload("undoAutoRun", { runId: "auto-1-abc" }), { runId: "auto-1-abc" });
});

// ── 0.7 · T27（wire 22..28）：面板可信后端七方法 schema 契约与真实端到端接线 ──

test("wire 28：0.7 面板七方法 schema 闭合（input/output 显式 false）与单一真源校验", () => {
  for (const name of PANEL_V07_METHODS) {
    const schema = MANAGEMENT_METHODS[name];
    assert.ok(schema, `missing schema for ${name}`);
    const inputBranches = schema.inputSchema.oneOf ?? [schema.inputSchema];
    for (const branch of inputBranches) {
      assert.equal(branch.type, "object", `${name} input branch must be object`);
      assert.equal(branch.additionalProperties, false, `${name} input branch must set additionalProperties:false`);
    }
    assert.equal(schema.outputSchema.type, "object", `${name} output must be object`);
    assert.equal(schema.outputSchema.additionalProperties, false, `${name} output must set additionalProperties:false`);
    assert.ok(Array.isArray(schema.outputSchema.required) && schema.outputSchema.required.length > 0, `${name} output required non-empty`);
  }

  // 闭合校验复用 validatePanelV07Payload：未知键/缺必填/非法枚举一律 INVALID_INPUT。
  assert.deepEqual(validateManagementPayload("getPanelContext", { entry: "dsh-admin" }), { entry: "dsh-admin" });
  assert.deepEqual(validateManagementPayload("listConflicts", { scopeId: "amber", includeResolved: true }), { scopeId: "amber", includeResolved: true });
  assert.deepEqual(
    validateManagementPayload("resolveConflict", { candidateId: "cf-1", resolution: "manual-merge", expectedRev: null, operationId: "op-1", manualBody: "merged" }),
    { candidateId: "cf-1", resolution: "manual-merge", expectedRev: null, operationId: "op-1", manualBody: "merged" },
  );
  assert.deepEqual(validateManagementPayload("getSharingOverview", {}), {});
  assert.deepEqual(
    validateManagementPayload("updateSharingAccess", { action: "toggle-grant", personaId: "amber", granted: false }),
    { action: "toggle-grant", personaId: "amber", granted: false },
  );
  assert.deepEqual(
    validateManagementPayload("mutateSparkLink", { action: "link", fromId: "a", toId: "b", operationId: "op-1" }),
    { action: "link", fromId: "a", toId: "b", operationId: "op-1" },
  );
  assert.deepEqual(validateManagementPayload("getRecallDiagnostics", { days: 7, page: 1, pageSize: 10 }), { days: 7, page: 1, pageSize: 10 });

  for (const [method, bad] of [
    ["getPanelContext", { entry: "dsh-admin", rogue: 1 }],
    ["getPanelContext", { entry: "invalid" }],
    ["listConflicts", { kind: "bad" }],
    ["listConflicts", { rogue: true }],
    ["resolveConflict", { conflictId: "cf-1", resolution: "keep-current", expectedRev: null, operationId: "op-1" }],
    ["resolveConflict", { candidateId: "cf-1", resolution: "manual-merge", expectedRev: null, operationId: "op-1" }],
    ["getSharingOverview", { rogue: 1 }],
    ["updateSharingAccess", { action: "onboarding-share", personaIds: [] }],
    ["updateSharingAccess", { action: "toggle-grant", personaId: "amber", granted: "yes" }],
    ["mutateSparkLink", { action: "link", fromId: "a", toId: "b" }],
    ["getRecallDiagnostics", { pageSize: 99 }],
  ]) {
    assert.throws(() => validateManagementPayload(method, bad), (e) => e.code === "INVALID_INPUT", `${method} should reject ${JSON.stringify(bad)}`);
  }
});

test("wire 28 端到端接线：mountShioriRpc + 真实 protocol.mjs + 真实 controller.management 挂载 28 端点并跑通 getPanelContext / listConflicts", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "shiori-rpc-e2e-28-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }));
  const dataRoot = join(base, "data");
  const stateRoot = join(base, "state");
  const fakeBindings = () => ({
    registerSystemSection() { return true; },
    registerAssembleWaterfall() { return true; },
    registerPreStep() { return true; },
    subscribeSessionEvents() { return true; },
    async registerTool() { return true; },
    async loadCreateUserMessage() { return (i) => ({ id: "m", role: "user", content: i.content, source: i.source }); },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: [], registeredTools: [], waterfall: false, preStep: false, sessionEvents: false }; },
  });
  const ctrlCtx = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
  const settings = {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "amber", l2: { enabled: false },
  };
  const controller = await createShioriPluginController(ctrlCtx, settings, { bindings: fakeBindings });
  await controller.start();

  // 写入一条真实冲突候选，验证经 mountShioriRpc 转发到 management.listConflicts 可读出真实数据。
  const conflictStore = createConflictStore({
    dataRoot,
    now: () => "2026-12-25T06:00:00.000Z",
    authorize: panelConflictAuthorize,
    verifyAdmin: (access) => panelConflictAuthorize(null, access),
  });
  const seeded = await conflictStore.recordCandidate({
    scopeId: "amber", kind: "topic", target: "topic-rpc-e2e",
    base: "基础行", current: "基础行\n当前端", proposed: "基础行\n另一端",
    baseRevision: "base-1", currentRevision: "rev-1",
    reason: "端到端联调冲突", operationId: "seed-rpc-e2e", actor: "test",
  });

  const services = new Map([["typert", {}], ["agents", { get: () => undefined }]]);
  const rpcCtx = {
    invocation: undefined,
    get: (name) => services.get(name),
    reflect: {
      provide: (name, value) => { services.set(name, value); return () => services.delete(name); },
      props: {},
    },
    fiber: { effect: (fn) => fn() },
  };
  const rpc = await mountShioriRpc(rpcCtx, controller.management, settings);
  try {
    assert.equal(rpc.diagnostics().methods.length, 28);
    assert.deepEqual(rpc.diagnostics().methods, [...CONTRACT_METHODS]);
    const service = rpcCtx.get("shiori-panel");
    assert.equal(remoteMethods(service).length, 28);

    rpcCtx.invocation = { peer: { principal: { kind: "owner" } } };
    const session = { id: "sess-e2e-28" };

    const adminCtxRes = await service.getPanelContext(session, { entry: "dsh-admin" });
    assert.equal(adminCtxRes.ok, true);
    assert.equal(adminCtxRes.allowed, true);
    assert.equal(adminCtxRes.code, "VERIFIED_ADMIN");
    assert.equal(adminCtxRes.trustedAdmin, true);

    const publicCtxRes = await service.getPanelContext(session, { entry: "full-page" });
    assert.equal(publicCtxRes.ok, true);
    assert.equal(publicCtxRes.code, "PUBLIC_ONLY");
    assert.equal(publicCtxRes.publicOnly, true);
    assert.equal(publicCtxRes.trustedAdmin, false);

    const listed = await service.listConflicts(session, {});
    assert.equal(listed.ok, true);
    assert.equal(listed.scopeId, "amber");
    assert.equal(listed.total, 1);
    assert.equal(listed.conflicts[0].candidateId, seeded.candidateId);
    assert.equal(listed.conflicts[0].targetId, "topic-rpc-e2e");

    await assert.rejects(
      () => service.listConflicts(session, { rogue: 1 }),
      (error) => error instanceof RemoteError && error.code === "INVALID_INPUT",
    );
  } finally {
    await rpc.stop();
    await controller.stop();
  }
});

// Shiori 0.7 · T27 面板后端：可信入口守门、宿主能力、七接口与 controller 接线。
// 只使用独立临时目录与合成数据，不读写真实库、不改共享依赖。

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  PANEL_ENTRY_KINDS,
  FORBIDDEN_MODEL_ADMIN_ACTIONS,
  evaluatePanelTrust,
  buildHostCapabilities,
  verifyLivePanelAccess,
} from "../../src/host/panel-trust.mjs";
import {
  PANEL_V07_METHODS,
  validatePanelV07Payload,
  createPanelV07Service,
} from "../../src/plugin/panel-v07.mjs";
import { createBindingPolicy } from "../../src/host/binding.mjs";
import { createBindingStore, normalizeWorkspacePath } from "../../src/storage/binding-store.mjs";
import { createConflictStore } from "../../src/storage/conflict-store.mjs";
import { openSparkStore } from "../../src/sparks/store.mjs";
import { createShioriPluginController, panelConflictAuthorize } from "../../src/plugin/controller.mjs";
import { MANAGEMENT_METHODS } from "../../src/plugin/protocol.mjs";
import { CONTRACT_METHODS } from "../../src/plugin/client-rpc.mjs";

const RM_OPTS = { recursive: true, force: true, maxRetries: 8, retryDelay: 50 };
const LIB_ID = "lib-t27-synth";
const DSH_HOME_TMP = await mkdtemp(path.join(tmpdir(), "shiori07-panel-dsh-home-"));
process.env.DSH_HOME = DSH_HOME_TMP;
test.after(() => rm(DSH_HOME_TMP, RM_OPTS));

function visitorCtx(entry, overrides = {}) {
  return {
    source: "panel-rpc",
    agent: "visitor",
    principal: { kind: "owner" },
    panel: { entry, host: "dsh", ...overrides },
  };
}

function assertNoRawTokens(message) {
  const lower = String(message ?? "").toLowerCase();
  for (const token of ["authgen", "trustedadmin", "expectedauthgen", "stale", "matched", "handed_to_host", "candidateid", "operationid", "expectedrev", "manualbody", "scopeid"]) {
    assert.equal(lower.includes(token), false, `user message leaked raw token ${token}: ${message}`);
  }
}

async function expectRejectCode(promise, code) {
  let caught = null;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught, `expected rejection ${code}`);
  assert.equal(caught.code, code);
  assert.equal(typeof caught.message, "string");
  assert.ok(caught.message.length > 0);
  assertNoRawTokens(caught.message);
  return caught;
}

async function seedEnv(t) {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-panel-trust-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const projA = path.join(base, "proj-a");
  const projB = path.join(base, "proj-b");
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "jia", "topics"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "yi", "topics"), { recursive: true });
  await mkdir(projA, { recursive: true });
  await mkdir(projB, { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "jia.md"), "# 甲人设\n合成人设甲\n", "utf8");
  await writeFile(path.join(dataRoot, "persona", "yi.md"), "# 乙人设\n合成人设乙\n", "utf8");
  await writeFile(path.join(dataRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");
  const store = createBindingStore({ libraryId: LIB_ID, dataRoot, bindingRoot: path.join(base, "binding-store") });
  const policy = createBindingPolicy({ store });
  await store.setGrant({ personaId: "jia", granted: true, hosts: ["dsh"], workspaces: null, actorId: "panel-owner" });
  await store.setWorkspaceDefault({ host: "dsh", workspacePath: projA, personaId: "jia", actorId: "panel-owner" });
  const dshBindCtx = {
    libraryId: LIB_ID, host: "dsh", storeId: "dsh-store-1", sessionId: "dsh-s1",
    rootSessionId: null, role: "main", workspace: { kind: "single", path: projA },
    event: "session-start", turnId: "turn-1",
  };
  const bound = await policy.bind(dshBindCtx);
  assert.equal(bound.allowed, true, "synthetic DSH session should bind");
  assert.equal(bound.binding?.personaId, "jia");
  const accessContext = { ...dshBindCtx, event: "turn" };
  return { base, dataRoot, projA, projB, store, policy, accessContext, bound };
}

async function authGenOf(store) {
  const grants = await store.listGrants();
  let sum = 0;
  for (const grant of Object.values(grants ?? {})) {
    if (grant && Number.isSafeInteger(grant.epoch)) sum += grant.epoch;
  }
  return sum;
}

async function adminCtx(env, panel = {}) {
  const expectedAuthGen = Object.prototype.hasOwnProperty.call(panel, "expectedAuthGen")
    ? panel.expectedAuthGen : await authGenOf(env.store);
  return {
    source: "panel-rpc", agent: "panel-owner", principal: { kind: "owner" },
    panel: { entry: "dsh-admin", host: "dsh", expectedAuthGen, scopeId: "jia", ...panel },
  };
}

function makePanelService(env, extra = {}) {
  return createPanelV07Service({
    dataRoot: env.dataRoot,
    now: () => new Date(),
    bindingPolicy: env.policy,
    bindingStore: env.store,
    getAccessContext: async () => env.accessContext,
    ...extra,
  });
}

function makeConflictStore(env) {
  const authorize = (request, access) => (access && access.trustedAdmin === true && access.admin === true && access.host === "dsh"
    ? { allowed: true, trustedAdmin: true, admin: true, isAdmin: true, host: "dsh" }
    : { allowed: false, reason: "panel-admin-required" });
  return createConflictStore({
    dataRoot: env.dataRoot,
    now: () => new Date().toISOString(),
    authorize,
    verifyAdmin: (access) => authorize(null, access),
  });
}

test("T27：常量与五类入口可信判定、宿主能力投影", () => {
  assert.deepEqual([...PANEL_ENTRY_KINDS], ["full-page", "session-sidebar", "model-tool", "historical-receipt", "dsh-admin"]);
  assert.deepEqual([...FORBIDDEN_MODEL_ADMIN_ACTIONS], ["grant", "revoke", "resolve-persona-conflict", "export-library", "cross-card-manage", "destroy-data"]);

  for (const entry of ["full-page", "session-sidebar"]) {
    const trust = evaluatePanelTrust({ entry, host: "dsh", principal: { kind: "owner" }, sessionId: "sess-sidebar" });
    assert.equal(trust.allowed, true);
    assert.equal(trust.code, "PUBLIC_ONLY");
    assert.equal(trust.publicOnly, true);
    assert.equal(trust.trustedAdmin, false);
    assert.equal(trust.currentAccess, false);
    assert.equal(trust.grantsCurrentAccess, false);
  }

  const forbidden = evaluatePanelTrust({ entry: "model-tool", host: "dsh", principal: { kind: "owner" } });
  assert.equal(forbidden.allowed, false);
  assert.equal(forbidden.code, "FORBIDDEN");
  assert.equal(forbidden.trustedAdmin, false);
  assert.deepEqual([...forbidden.forbiddenActions], [...FORBIDDEN_MODEL_ADMIN_ACTIONS]);

  const snapshot = { generatedAt: "2026-12-24T00:00:00.000Z", statusAtGeneration: true, authGen: 99, secret: "x" };
  const receipt = evaluatePanelTrust({ entry: "historical-receipt", host: "dsh", principal: { kind: "owner" }, receiptSnapshot: snapshot });
  assert.equal(receipt.allowed, true);
  assert.equal(receipt.code, "HISTORICAL_RECEIPT");
  assert.equal(receipt.trustedAdmin, false);
  assert.equal(receipt.currentAccess, false);
  assert.equal(receipt.grantsCurrentAccess, false);
  assert.deepEqual(receipt.receiptSnapshot, { generatedAt: "2026-12-24T00:00:00.000Z", statusAtGeneration: true });
  assert.deepEqual(Object.keys(receipt.receiptSnapshot).sort(), ["generatedAt", "statusAtGeneration"]);

  const ownerOk = evaluatePanelTrust({ entry: "dsh-admin", host: "dsh", principal: { kind: "owner" }, authGen: 3, expectedAuthGen: 3 });
  assert.equal(ownerOk.allowed, true);
  assert.equal(ownerOk.code, "VERIFIED_ADMIN");
  assert.equal(ownerOk.trustedAdmin, true);
  assert.equal(ownerOk.currentAccess, true);

  const noProof = evaluatePanelTrust({ entry: "dsh-admin", host: "dsh", principal: { kind: "agent" } });
  assert.equal(noProof.allowed, false);
  assert.equal(noProof.code, "ADMIN_PROOF_REQUIRED");
  assert.equal(noProof.trustedAdmin, false);
  for (const proof of [true, { ok: true }, { verified: true }]) {
    const passed = evaluatePanelTrust({ entry: "dsh-admin", host: "dsh", principal: { kind: "agent" }, verifiedAdminProof: proof });
    assert.equal(passed.allowed, true);
    assert.equal(passed.trustedAdmin, true);
  }

  const wrongHost = evaluatePanelTrust({ entry: "dsh-admin", host: "antigravity", principal: { kind: "owner" } });
  assert.equal(wrongHost.allowed, false);
  assert.equal(wrongHost.code, "HOST_RESTRICTED");
  assert.equal(wrongHost.trustedAdmin, false);
  assert.ok(wrongHost.message.includes("DSH"));

  assert.equal(evaluatePanelTrust({ entry: "dsh-admin", host: "dsh", principal: { kind: "owner" }, revoked: true }).code, "ACCESS_REVOKED");
  const stale = evaluatePanelTrust({ entry: "dsh-admin", host: "dsh", principal: { kind: "owner" }, authGen: 2, expectedAuthGen: 1 });
  assert.equal(stale.allowed, false);
  assert.equal(stale.code, "AUTH_STALE");
  assert.equal(stale.trustedAdmin, false);
  assert.equal(evaluatePanelTrust({ entry: "unknown", host: "dsh", principal: { kind: "owner" } }).code, "UNKNOWN_ENTRY");
  assert.equal(evaluatePanelTrust({ entry: "full-page", host: "other", principal: { kind: "owner" } }).code, "UNKNOWN_HOST");
  const nullTrust = evaluatePanelTrust(null);
  assert.equal(nullTrust.allowed, false);
  assert.equal(nullTrust.code, "UNKNOWN_ENTRY");
  assert.equal(nullTrust.publicOnly, true);

  const dshCaps = buildHostCapabilities("dsh", { trustedAdmin: true, notificationProbe: { available: true, channels: ["桌面通知"] } });
  assert.equal(dshCaps.host, "dsh");
  assert.equal(dshCaps.trustedAdmin, true);
  assert.equal(dshCaps.canSwitchSessionCard, true);
  assert.equal(dshCaps.canManageGrants, true);
  assert.equal(dshCaps.canResolvePersonaConflict, true);
  assert.equal(dshCaps.canDestroyData, true);
  assert.equal(dshCaps.notificationSupport.available, true);
  assert.ok(dshCaps.notificationSupport.channels.includes("桌面通知"));
  assert.ok(dshCaps.notificationSupport.fallbackNote.includes("冲突发现不依赖通知送达"));
  assert.equal(dshCaps.notificationSupport.conflictDetectionIndependent, true);

  const agCaps = buildHostCapabilities("antigravity", { trustedAdmin: true, notificationProbe: { available: false } });
  assert.equal(agCaps.host, "antigravity");
  assert.equal(agCaps.trustedAdmin, false);
  assert.equal(agCaps.canSwitchSessionCard, false);
  assert.equal(agCaps.canManageGrants, false);
  assert.equal(agCaps.canResolvePersonaConflict, false);
  assert.equal(agCaps.canDestroyData, false);
  const joined = agCaps.restrictions.join("\n");
  assert.ok(joined.includes("已有会话不支持中途切换人设卡"));
  assert.ok(joined.includes("跨端授权管理需在 DSH 端操作"));
  assert.ok(joined.includes("人设冲突裁决需在 DSH 端操作"));
  assert.equal(agCaps.notificationSupport.available, false);
  assert.deepEqual([...agCaps.notificationSupport.channels], []);
  assert.ok(agCaps.notificationSupport.fallbackNote.includes("冲突发现不依赖通知送达"));

  const publicCaps = buildHostCapabilities("dsh", { trustedAdmin: false });
  assert.equal(publicCaps.canManageGrants, false);
  assert.equal(publicCaps.canResolvePersonaConflict, false);
  assert.equal(publicCaps.trustedAdmin, false);
  const unknownCaps = buildHostCapabilities("other", { trustedAdmin: true });
  assert.equal(unknownCaps.host, null);
  assert.equal(unknownCaps.canManageGrants, false);
  assert.ok(unknownCaps.restrictions.join("\n").includes("无法识别当前应用"));
});

test("T27：verifyLivePanelAccess 实时复核授权代次，撤权立即失效", async (t) => {
  const env = await seedEnv(t);
  const verifiedAt = "2026-12-25T00:00:00.000Z";
  const nullVerified = await verifyLivePanelAccess(null);
  assert.equal(nullVerified.allowed, false);
  assert.equal(nullVerified.code, "POLICY_UNAVAILABLE");
  const ok = await verifyLivePanelAccess({
    bindingPolicy: env.policy, accessContext: env.accessContext, cachedAuthGen: 1,
    receiptSnapshot: { generatedAt: "2026-12-24T00:00:00.000Z" }, nowIso: verifiedAt,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.code, "VERIFIED");
  assert.equal(ok.authGen, 1);
  assert.equal(ok.personaId, "jia");
  assert.equal(ok.scopeId, "jia");
  assert.equal(ok.receiptWasSnapshot, true);
  assert.equal(ok.verifiedAt, verifiedAt);

  const stale = await verifyLivePanelAccess({ bindingPolicy: env.policy, accessContext: env.accessContext, cachedAuthGen: 999, nowIso: verifiedAt });
  assert.equal(stale.allowed, false);
  assert.equal(stale.code, "AUTH_STALE");
  assert.equal(stale.authGen, 1);
  assert.equal(stale.personaId, "jia");
  assert.equal(stale.receiptWasSnapshot, false);

  const noPolicy = await verifyLivePanelAccess({ bindingPolicy: null, accessContext: env.accessContext, nowIso: verifiedAt });
  assert.equal(noPolicy.allowed, false);
  assert.equal(noPolicy.code, "POLICY_UNAVAILABLE");

  const broken = await verifyLivePanelAccess({ bindingPolicy: { authorize: async () => { throw new Error("boom"); } }, accessContext: env.accessContext, nowIso: verifiedAt });
  assert.equal(broken.allowed, false);
  assert.equal(broken.code, "VERIFICATION_FAILED");

  await env.store.revokeGrant({ personaId: "jia", actorId: "panel-owner" });
  const revoked = await verifyLivePanelAccess({ bindingPolicy: env.policy, accessContext: env.accessContext, cachedAuthGen: 1, nowIso: verifiedAt });
  assert.equal(revoked.allowed, false);
  assert.equal(revoked.code, "ACCESS_REVOKED");
  assert.equal(revoked.authGen, null);
  assertNoRawTokens(revoked.message);

  // 子代理即使外层伪造 owner 授权，也不能借用管理或私人读权限。
  const permissivePolicy = { authorize: async () => ({ allowed: true, binding: { scopeId: "jia", personaId: "jia", epoch: 1 } }) };
  const subagent = await verifyLivePanelAccess({ bindingPolicy: permissivePolicy, accessContext: { ...env.accessContext, role: "subagent" }, cachedAuthGen: 1, nowIso: verifiedAt });
  assert.equal(subagent.allowed, false);
  assert.equal(subagent.code, "FORBIDDEN");
  assert.equal(subagent.authGen, null);
  assert.ok(subagent.message.includes("子代理"));
  assertNoRawTokens(subagent.message);
});

const invalidCases = [
  ["unknownMethod", {}],
  ["getPanelContext", null],
  ["getPanelContext", { entry: "full-page", authGen: 1 }],
  ["getPanelContext", { entry: "not-an-entry" }],
  ["getPanelContext", { entry: "full-page", expectedAuthGen: -1 }],
  ["listConflicts", { kind: "other" }],
  ["listConflicts", { includeResolved: "yes" }],
  ["resolveConflict", { candidateId: "c1", resolution: "keep-current", operationId: "op-1" }],
  ["resolveConflict", { candidateId: "c1", resolution: "keep-current", expectedRev: "", operationId: "op-1" }],
  ["resolveConflict", { candidateId: "c1", resolution: "keep-current", expectedRev: 7, operationId: "op-1" }],
  ["resolveConflict", { candidateId: "c1", resolution: "manual-merge", expectedRev: "rev-1", operationId: "op-1" }],
  ["resolveConflict", { candidateId: "c1", resolution: "manual-merge", expectedRev: "rev-1", operationId: "op-1", manualBody: 123 }],
  ["resolveConflict", { candidateId: "c1", resolution: "wipe", expectedRev: "rev-1", operationId: "op-1" }],
  ["updateSharingAccess", { action: "toggle-grant", personaId: "yi", granted: "yes" }],
  ["updateSharingAccess", { action: "set-default", host: "dsh", personaId: null }],
  ["updateSharingAccess", { action: "onboarding-share", personaIds: [] }],
  ["updateSharingAccess", { action: "set-default", host: "other", personaId: "yi" }],
  ["mutateSparkLink", { action: "link", fromId: "a", toId: "b" }],
  ["mutateSparkLink", { action: "undo", undoToken: "" }],
  ["getRecallDiagnostics", { days: 0 }],
  ["getRecallDiagnostics", { days: 91 }],
  ["getRecallDiagnostics", { pageSize: 51 }],
  ["getRecallDiagnostics", { nextSemanticConfig: "x" }],
];

test("T27：闭合入参校验 fail-closed，中文提示不暴露裸字段", async () => {
  assert.deepEqual(validatePanelV07Payload("getRecallDiagnostics", {}), {});
  const valid = { entry: "full-page" };
  assert.deepEqual(validatePanelV07Payload("getPanelContext", valid), valid);
  assert.deepEqual(validatePanelV07Payload("updateSharingAccess", { action: "toggle-grant", personaId: "yi", granted: false }), { action: "toggle-grant", personaId: "yi", granted: false });
  assert.deepEqual(validatePanelV07Payload("updateSharingAccess", { action: "set-default", host: "dsh", personaId: null, workspacePath: "D:/synthetic" }), { action: "set-default", host: "dsh", personaId: null, workspacePath: "D:/synthetic" });
  for (const [method, payload] of invalidCases) {
    let caught = null;
    try { validatePanelV07Payload(method, payload); } catch (error) { caught = error; }
    assert.ok(caught, `expected INVALID_INPUT for ${method}`);
    assert.equal(caught.code, "INVALID_INPUT");
    assert.equal(caught.message, "提交的内容格式不正确，请刷新页面后重试。");
    assertNoRawTokens(caught.message);
  }
  const service = createPanelV07Service({});
  await expectRejectCode(service.getPanelContext({}, { entry: "full-page", authGen: 1 }), "INVALID_INPUT");
  await expectRejectCode(service.getSharingOverview({}, { workspacePath: 5 }), "INVALID_INPUT");
});

test("T27：getPanelContext 五类入口矩阵、实时阻断与去伪装", async (t) => {
  const env = await seedEnv(t);
  const service = makePanelService(env, { notificationProbe: { available: false } });

  const full = await service.getPanelContext(visitorCtx("full-page", { workspacePath: env.projA }), { entry: "full-page" });
  assert.equal(full.ok, true);
  assert.equal(full.allowed, true);
  assert.equal(full.code, "PUBLIC_ONLY");
  assert.equal(full.publicOnly, true);
  assert.equal(full.trustedAdmin, false);
  assert.equal(full.currentAccess, false);
  assert.equal(full.grantsCurrentAccess, false);
  assert.equal(full.authGen, null);
  assert.equal(full.hostCapabilities.canManageGrants, false);
  assert.equal(full.forbiddenActions, undefined);
  assert.equal(full.receiptSnapshot, undefined);
  assert.ok(full.restrictions.length > 0);
  assertNoRawTokens(full.message);

  const sidebar = await service.getPanelContext(
    { ...visitorCtx("session-sidebar"), sessionId: "sess-sidebar", session: { id: "sess-sidebar" }, panel: { entry: "session-sidebar", host: "dsh", sessionId: "sess-sidebar" } },
    { entry: "session-sidebar" },
  );
  assert.equal(sidebar.ok, true);
  assert.equal(sidebar.code, "PUBLIC_ONLY");
  assert.equal(sidebar.publicOnly, true);
  assert.equal(sidebar.trustedAdmin, false);
  assert.equal(sidebar.grantsCurrentAccess, false);
  assert.equal(sidebar.authGen, null);
  assert.ok(sidebar.restrictions.join("\n").includes("侧栏"));

  const model = await service.getPanelContext(visitorCtx("model-tool"), { entry: "model-tool" });
  assert.equal(model.ok, true);
  assert.equal(model.allowed, false);
  assert.equal(model.code, "FORBIDDEN");
  assert.equal(model.trustedAdmin, false);
  assert.deepEqual(model.forbiddenActions, [...FORBIDDEN_MODEL_ADMIN_ACTIONS]);
  assert.ok(model.message.includes("模型工具"));
  assertNoRawTokens(model.message);

  const receiptTrusted = visitorCtx("historical-receipt", {
    receiptSnapshot: { generatedAt: "2026-12-24T11:00:00.000Z", statusAtGeneration: true, authGen: 77, secret: "hide-me" },
  });
  const receipt = await service.getPanelContext(receiptTrusted, { entry: "historical-receipt" });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.allowed, true);
  assert.equal(receipt.code, "HISTORICAL_RECEIPT");
  assert.equal(receipt.trustedAdmin, false);
  assert.equal(receipt.currentAccess, false);
  assert.equal(receipt.grantsCurrentAccess, false);
  assert.equal(receipt.authGen, null);
  assert.deepEqual(receipt.receiptSnapshot, { generatedAt: "2026-12-24T11:00:00.000Z", statusAtGeneration: true });
  assert.deepEqual(Object.keys(receipt.receiptSnapshot).sort(), ["generatedAt", "statusAtGeneration"]);
  assert.equal(receipt.hostCapabilities.canManageGrants, false);

  const admin = await service.getPanelContext(await adminCtx(env), { entry: "dsh-admin" });
  assert.equal(admin.ok, true);
  assert.equal(admin.allowed, true);
  assert.equal(admin.code, "VERIFIED_ADMIN");
  assert.equal(admin.publicOnly, false);
  assert.equal(admin.trustedAdmin, true);
  assert.equal(admin.currentAccess, true);
  assert.equal(admin.authGen, 1);
  assert.equal(admin.hostCapabilities.trustedAdmin, true);
  assert.equal(admin.hostCapabilities.canManageGrants, true);
  assert.equal(admin.hostCapabilities.canResolvePersonaConflict, true);
  assert.equal(admin.hostCapabilities.canDestroyData, true);

  const anti = await service.getPanelContext({ ...visitorCtx("dsh-admin"), panel: { entry: "dsh-admin", host: "antigravity" } }, { entry: "dsh-admin" });
  assert.equal(anti.allowed, false);
  assert.equal(anti.code, "HOST_RESTRICTED");
  assert.equal(anti.trustedAdmin, false);
  assert.equal(anti.authGen, null);
  assert.ok(anti.restrictions.join("\n").includes("已有会话不支持中途切换人设卡"));
  assert.ok(anti.restrictions.join("\n").includes("跨端授权管理需在 DSH 端操作"));
  assert.ok(anti.restrictions.join("\n").includes("人设冲突裁决需在 DSH 端操作"));
  assertNoRawTokens(anti.message);

  const noProof = await service.getPanelContext({ source: "panel-rpc", agent: "visitor", principal: { kind: "agent" }, panel: { entry: "dsh-admin", host: "dsh" } }, { entry: "dsh-admin" });
  assert.equal(noProof.allowed, false);
  assert.equal(noProof.code, "ADMIN_PROOF_REQUIRED");
  assert.equal(noProof.trustedAdmin, false);
  assert.equal(noProof.authGen, null);

  const stale = await service.getPanelContext(await adminCtx(env, { expectedAuthGen: 42 }), { entry: "dsh-admin" });
  assert.equal(stale.ok, true);
  assert.equal(stale.allowed, false);
  assert.equal(stale.code, "AUTH_STALE");
  assert.equal(stale.trustedAdmin, false);
  assert.equal(stale.authGen, null);
  assertNoRawTokens(stale.message);

  const spoof = await service.getPanelContext(visitorCtx("full-page"), { entry: "dsh-admin" });
  assert.equal(spoof.ok, true);
  assert.equal(spoof.allowed, false);
  assert.equal(spoof.code, "ENTRY_MISMATCH");
  assert.equal(spoof.trustedAdmin, false);
  assert.equal(spoof.authGen, null);
});

test("T27：listConflicts 授权门槛、三版正文、高亮与操作提示", async (t) => {
  const env = await seedEnv(t);
  const conflictStore = makeConflictStore(env);
  const service = makePanelService(env, { conflictStore });
  const topicBase = "第一行\n共同行";
  const topicCurrent = "第一行\n共同行\n当前新增";
  const topicProposed = "第一行\n共同行\n对方新增";
  const topicReceipt = await conflictStore.recordCandidate({
    scopeId: "jia", kind: "topic", target: "topic-a",
    base: topicBase, current: topicCurrent, proposed: topicProposed,
    baseRevision: "rev-base", currentRevision: "rev-1",
    reason: "两端都补充了不同内容", hint: "请决定保留哪边",
    operationId: "seed-topic-a", actor: "worker-01",
  });
  const personaReceipt = await conflictStore.recordPersonaConflictAndFreeze({
    scopeId: "jia", operationId: "seed-persona-jia", actor: "worker-02",
    candidate: {
      kind: "persona", target: "jia", base: "旧人设\n共同", current: "当前人设\n共同", proposed: "对方人设\n共同",
      baseRevision: "p-base", currentRevision: "rev-p1",
      reason: "人设同时被修改", hint: "需要管理员裁决",
    },
  });
  const admin = await adminCtx(env);
  const listed = await service.listConflicts(admin, {});
  assert.equal(listed.ok, true);
  assert.equal(listed.scopeId, "jia");
  assert.equal(listed.total, 2);
  assert.equal(listed.conflicts.length, 2);
  const topic = listed.conflicts.find((item) => item.kind === "topic");
  const persona = listed.conflicts.find((item) => item.kind === "persona");
  assert.ok(topic && persona);
  assert.equal(topic.id, topicReceipt.candidateId);
  assert.equal(topic.candidateId, topicReceipt.candidateId);
  assert.equal(topic.targetId, "topic-a");
  assert.equal(topic.targetLabel, "topic-a");
  assert.equal(topic.status, "pending");
  assert.equal(topic.frozen, false);
  assert.equal(topic.summary, "两端都补充了不同内容");
  assert.deepEqual(topic.sourceA, { label: "目前保存的内容", text: topicCurrent });
  assert.deepEqual(topic.sourceB, { label: "另一端发来的修改", text: topicProposed });
  assert.equal(topic.baseRev, "rev-base");
  assert.equal(topic.currentRev, "rev-1");
  assert.equal(topic.base, topicBase);
  assert.equal(topic.current, topicCurrent);
  assert.equal(topic.proposed, topicProposed);
  assert.equal(topic.rejectBothResult, topicBase);
  assert.deepEqual(topic.highlightCurrent, ["第一行", "共同行", "【新增】当前新增"]);
  assert.deepEqual(topic.highlightProposed, ["第一行", "共同行", "【新增】对方新增"]);
  assert.deepEqual(topic.highlightUnrelated, ["第一行", "共同行"]);
  assert.equal(topic.resolution, null);
  assert.equal(topic.resolutionLabel, null);
  assert.equal(topic.resolvedAt, null);
  assert.equal(persona.id, personaReceipt.candidateId);
  assert.equal(persona.status, "pending");
  assert.equal(persona.frozen, true);
  assert.equal(persona.summary, "人设同时被修改");
  assert.equal(persona.sourceA.text, "当前人设\n共同");
  assert.equal(persona.sourceB.text, "对方人设\n共同");
  assert.equal(persona.rejectBothResult, "旧人设\n共同");
  assert.equal(persona.resolutionLabel, null);
  assert.equal(await conflictStore.isPersonaFrozen("jia"), true);

  const onlyPersona = await service.listConflicts(admin, { kind: "persona" });
  assert.equal(onlyPersona.total, 1);
  assert.equal(onlyPersona.conflicts[0].candidateId, personaReceipt.candidateId);
  const onlyPending = await service.listConflicts(admin, { status: "pending" });
  assert.equal(onlyPending.total, 2);

  for (const ctx of [
    visitorCtx("full-page"),
    { ...visitorCtx("session-sidebar"), sessionId: "sess-sidebar", panel: { entry: "session-sidebar", host: "dsh", sessionId: "sess-sidebar" } },
    visitorCtx("historical-receipt", { receiptSnapshot: { generatedAt: "2026-12-24T00:00:00.000Z", statusAtGeneration: true } }),
  ]) {
    const err = await expectRejectCode(service.listConflicts(ctx, {}), "UNAUTHORIZED");
    assert.equal(JSON.stringify(err.message).toLowerCase().includes("private"), false);
  }
  const forbidden = await expectRejectCode(service.listConflicts(visitorCtx("model-tool"), {}), "FORBIDDEN");
  assert.ok(forbidden.message.includes("模型工具"));
  const anti = await expectRejectCode(service.listConflicts({ source: "panel-rpc", agent: "visitor", principal: { kind: "owner" }, panel: { entry: "dsh-admin", host: "antigravity" } }, {}), "UNAUTHORIZED");
  assert.ok(anti.message.includes("DSH"));

  const subagentEnvelope = { ...admin, session: { id: "sess-sub", header: { origin: "subagent" } }, agent: { session: { id: "sess-sub", header: { origin: "subagent" } } } };
  const subErr = await expectRejectCode(service.listConflicts(subagentEnvelope, {}), "FORBIDDEN");
  assert.ok(subErr.message.includes("子代理"));
  const subAccessService = makePanelService(env, { getAccessContext: async () => ({ ...env.accessContext, role: "subagent" }) });
  const subCtxErr = await expectRejectCode(subAccessService.getSharingOverview(admin, {}), "FORBIDDEN");
  assert.ok(subCtxErr.message.includes("子代理"));
});

test("T27：resolveConflict 幂等、stale、并发、defer/manual 与预算", async (t) => {
  const env = await seedEnv(t);
  const conflictStore = makeConflictStore(env);
  const service = makePanelService(env, { conflictStore });
  const topicBase = "第一行\n共同行";
  const topicCurrent = "第一行\n共同行\n当前新增";
  const topicProposed = "第一行\n共同行\n对方新增";
  const topicReceipt = await conflictStore.recordCandidate({
    scopeId: "jia", kind: "topic", target: "topic-a", base: topicBase, current: topicCurrent, proposed: topicProposed,
    baseRevision: "rev-base", currentRevision: "rev-1", reason: "两端都补充了不同内容", hint: "请决定保留哪边",
    operationId: "seed-topic-a", actor: "worker-01",
  });
  const personaReceipt = await conflictStore.recordPersonaConflictAndFreeze({
    scopeId: "jia", operationId: "seed-persona-jia", actor: "worker-02",
    candidate: { kind: "persona", target: "jia", base: "旧人设\n共同", current: "当前人设\n共同", proposed: "对方人设\n共同", baseRevision: "p-base", currentRevision: "rev-p1", reason: "人设同时被修改", hint: "需要管理员裁决" },
  });
  const admin = await adminCtx(env);

  const wrongRev = await service.resolveConflict(admin, {
    candidateId: topicReceipt.candidateId, resolution: "keep-current", expectedRev: "rev-WRONG", operationId: "op-stale-pre",
  });
  assert.equal(wrongRev.ok, false);
  assert.equal(wrongRev.status, "stale");
  assert.ok(wrongRev.staleMessage.includes("重新确认"));
  assert.equal(wrongRev.latestCandidate.currentRev, "rev-1");
  assert.equal(wrongRev.latestCandidate.status, "pending");
  assertNoRawTokens(wrongRev.staleMessage);

  const keepPayload = { candidateId: topicReceipt.candidateId, resolution: "keep-current", expectedRev: "rev-1", operationId: "op-keep" };
  const kept = await service.resolveConflict(admin, keepPayload);
  assert.equal(kept.ok, true);
  assert.equal(kept.status, "resolved");
  assert.equal(kept.candidateId, topicReceipt.candidateId);
  assert.equal(kept.scopeId, "jia");
  assert.equal(kept.resolution, "keep-current");
  assert.equal(kept.resolutionLabel, "保留当前内容");
  assert.equal(kept.merged, topicCurrent);
  assert.ok(kept.merged.includes("当前新增"));
  assert.equal(kept.merged.includes("对方新增"), false);
  assert.equal(typeof kept.resultRevision, "string");
  assert.ok(kept.resultRevision.length > 0);
  assert.equal(typeof kept.resolvedAt, "string");
  assert.equal(kept.frozen, false);
  assert.equal(kept.unfreeze, false);

  const keptReplay = await service.resolveConflict(admin, { ...keepPayload });
  assert.deepEqual(keptReplay, kept);
  const opConflict = await expectRejectCode(service.resolveConflict(admin, { ...keepPayload, resolution: "accept-proposed" }), "OPERATION_CONFLICT");
  assert.ok(opConflict.message.includes("先前已经提交过"));
  const afterResolved = await service.resolveConflict(admin, { ...keepPayload, operationId: "op-keep-second" });
  assert.equal(afterResolved.ok, false);
  assert.equal(afterResolved.status, "stale");
  assert.ok(afterResolved.staleMessage.includes("已经处理过了"));
  assert.equal(afterResolved.latestCandidate.status, "resolved");
  assert.equal(afterResolved.latestCandidate.resolution, "keep-current");
  assert.equal(afterResolved.latestCandidate.resolutionLabel, "保留当前内容");

  const defaultList = await service.listConflicts(admin, {});
  assert.equal(defaultList.total, 1);
  assert.equal(defaultList.conflicts[0].kind, "persona");
  const resolvedList = await service.listConflicts(admin, { includeResolved: true });
  assert.equal(resolvedList.total, 2);
  const resolvedTopic = resolvedList.conflicts.find((item) => item.kind === "topic");
  assert.equal(resolvedTopic.status, "resolved");
  assert.equal(resolvedTopic.resolvedAt, kept.resolvedAt);
  assert.equal(resolvedTopic.resolutionLabel, "保留当前内容");

  const deferred = await service.resolveConflict(admin, {
    candidateId: personaReceipt.candidateId, resolution: "defer", expectedRev: "rev-p1", operationId: "op-defer",
  });
  assert.equal(deferred.ok, true);
  assert.equal(deferred.status, "deferred");
  assert.equal(deferred.resolution, "defer");
  assert.equal(deferred.resolutionLabel, "暂时搁置");
  assert.equal(deferred.frozen, true);
  assert.equal(deferred.unfreeze, false);
  const adminAccess = { trustedAdmin: true, admin: true, host: "dsh" };
  const afterDefer = await conflictStore.readCandidateDetail({ scopeId: "jia", candidateId: personaReceipt.candidateId, access: adminAccess });
  assert.equal(afterDefer.status, "deferred");
  assert.equal(afterDefer.frozen, true);
  assert.equal(await conflictStore.isPersonaFrozen("jia"), true);

  const manual = await service.resolveConflict(admin, {
    candidateId: personaReceipt.candidateId, resolution: "manual-merge", manualBody: "人工合并\n统一内容",
    expectedRev: "rev-p1", operationId: "op-manual",
  });
  assert.equal(manual.ok, true);
  assert.equal(manual.status, "resolved");
  assert.equal(manual.resolution, "manual-merge");
  assert.equal(manual.resolutionLabel, "手动合并");
  assert.equal(manual.merged, "人工合并\n统一内容");
  assert.equal(manual.unfreeze, true);
  assert.equal(manual.frozen, false);
  assert.equal(await conflictStore.isPersonaFrozen("jia"), false);
  const afterManual = await conflictStore.readCandidateDetail({ scopeId: "jia", candidateId: personaReceipt.candidateId, access: adminAccess });
  assert.equal(afterManual.status, "resolved");
  assert.equal(afterManual.frozen, false);
  assert.equal(afterManual.resolution, "manual");
  assert.equal(afterManual.resolvedBody, "人工合并\n统一内容");
  const allResolved = await service.listConflicts(admin, { includeResolved: true });
  assert.equal(allResolved.total, 2);
  assert.ok(allResolved.conflicts.every((item) => item.status === "resolved"));
  const personaView = allResolved.conflicts.find((item) => item.kind === "persona");
  assert.equal(personaView.resolutionLabel, "手动合并");
  assert.equal(personaView.resolvedAt, manual.resolvedAt);

  // 第二个 scope 覆盖 accept-proposed / reject-both / 预算 / 并发 stale。
  const acceptReceipt = await conflictStore.recordCandidate({
    scopeId: "yi", kind: "topic", target: "topic-y-accept",
    base: "起点\n共同", current: "起点\n共同\n当前离线修改", proposed: "起点\n共同\n另一端修改",
    baseRevision: "y-base", currentRevision: "y-rev1", reason: "接受另一端", operationId: "seed-yi-accept", actor: "worker-03",
  });
  const accepted = await service.resolveConflict(admin, {
    candidateId: acceptReceipt.candidateId, resolution: "accept-proposed", expectedRev: "y-rev1", operationId: "op-y-accept", scopeId: "yi",
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.resolutionLabel, "采用另一端发来的修改");
  assert.equal(accepted.merged, "起点\n共同\n另一端修改");
  assert.equal(accepted.merged.includes("当前离线修改"), false);

  const rejectReceipt = await conflictStore.recordCandidate({
    scopeId: "yi", kind: "topic", target: "topic-y-reject",
    base: "一\n二\n三", current: "一\n当前\n三", proposed: "一\n对方\n三",
    baseRevision: "y-base-2", currentRevision: "y-rev2", reason: "两边都不采用", operationId: "seed-yi-reject", actor: "worker-03",
  });
  const rejected = await service.resolveConflict(admin, {
    candidateId: rejectReceipt.candidateId, resolution: "reject-both", expectedRev: "y-rev2", operationId: "op-y-reject", scopeId: "yi",
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.resolutionLabel, "两边都不采用");
  assert.equal(rejected.merged, "一\n二\n三");
  assert.equal(rejected.merged.includes("当前"), false);
  assert.equal(rejected.merged.includes("对方"), false);

  const budgetReceipt = await conflictStore.recordCandidate({
    scopeId: "yi", kind: "topic", target: "topic-y-budget",
    base: "短", current: "很长很长的内容", proposed: "也长",
    baseRevision: "b-base", currentRevision: "budget-rev1", reason: "超长测试", operationId: "seed-yi-budget", actor: "worker-04",
  });
  const tight = makePanelService(env, { conflictStore, maxCharsFor: () => 4 });
  const tooLong = await tight.resolveConflict(admin, {
    candidateId: budgetReceipt.candidateId, resolution: "keep-current", expectedRev: "budget-rev1", operationId: "op-y-budget", scopeId: "yi",
  });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.status, "too-long");
  assert.equal(tooLong.code, "BUDGET_EXCEEDED");
  assert.ok(tooLong.staleMessage.includes("长度限制"));
  assertNoRawTokens(tooLong.staleMessage);
  const budgetDetail = await conflictStore.readCandidateDetail({ scopeId: "yi", candidateId: budgetReceipt.candidateId, access: adminAccess });
  assert.equal(budgetDetail.status, "pending");

  const raceReceipt = await conflictStore.recordCandidate({
    scopeId: "yi", kind: "topic", target: "topic-y-race",
    base: "基准\n共同", current: "当前\n共同", proposed: "对方\n共同",
    baseRevision: "race-base", currentRevision: "race-rev1", reason: "并发确认", operationId: "seed-yi-race", actor: "worker-05",
  });
  const [raceA, raceB] = await Promise.all([
    service.resolveConflict(admin, { candidateId: raceReceipt.candidateId, resolution: "keep-current", expectedRev: "race-rev1", operationId: "op-race-1", scopeId: "yi" }),
    service.resolveConflict(admin, { candidateId: raceReceipt.candidateId, resolution: "keep-current", expectedRev: "race-rev1", operationId: "op-race-2", scopeId: "yi" }),
  ]);
  assert.deepEqual([raceA.status, raceB.status].sort(), ["resolved", "stale"]);
  const raceWinner = raceA.status === "resolved" ? raceA : raceB;
  const raceLoser = raceA.status === "stale" ? raceA : raceB;
  assert.equal(raceWinner.ok, true);
  assert.equal(raceWinner.merged, "当前\n共同");
  assert.equal(raceLoser.ok, false);
  assert.equal(raceLoser.latestCandidate.status, "resolved");
  assert.equal(raceLoser.latestCandidate.resolutionLabel, "保留当前内容");

  const notFound = await expectRejectCode(service.resolveConflict(admin, { candidateId: "missing-candidate", resolution: "defer", expectedRev: "rev-1", operationId: "op-missing" }), "NOT_FOUND");
  assert.ok(notFound.message.includes("不存在"));
  const publicErr = await expectRejectCode(service.resolveConflict(visitorCtx("full-page"), { ...keepPayload, operationId: "op-public" }), "UNAUTHORIZED");
  assert.ok(publicErr.message.length > 0);
});

test("T27：共享概览与授权更新、撤权即时阻断旧页", async (t) => {
  const env = await seedEnv(t);
  const conflictStore = makeConflictStore(env);
  const service = makePanelService(env, { conflictStore });
  const admin = await adminCtx(env);
  const overview = await service.getSharingOverview(admin, { workspacePath: env.projA });
  assert.equal(overview.ok, true);
  assert.equal(overview.scopeId, "jia");
  assert.equal(overview.authGen, 1);
  assert.equal(overview.workspacePath, normalizeWorkspacePath(env.projA, "workspacePath"));
  assert.deepEqual(overview.hosts, ["dsh", "antigravity"]);
  assert.equal(overview.personas.length, 2);
  const jia0 = overview.personas.find((item) => item.personaId === "jia");
  const yi0 = overview.personas.find((item) => item.personaId === "yi");
  assert.ok(jia0 && yi0);
  assert.equal(jia0.name, "jia");
  assert.equal(jia0.granted, true);
  assert.equal(jia0.dsh.granted, true);
  assert.equal(jia0.dsh.hostAllowed, true);
  assert.equal(jia0.dsh.workspaceAllowed, true);
  assert.equal(jia0.dsh.status, "已共享");
  assert.equal(jia0.antigravity.hostAllowed, false);
  assert.equal(jia0.antigravity.status, "当前宿主或工作区受限");
  assert.equal(jia0.isGlobalFallback.dsh, false);
  assert.equal(jia0.isWorkspaceDefault.dsh, true);
  assert.equal(jia0.isWorkspaceDefault.antigravity, false);
  assert.equal(yi0.granted, false);
  assert.equal(yi0.dsh.status, "未共享");
  assert.equal(yi0.antigravity.status, "未共享");
  assert.deepEqual(overview.globalFallbackPersona, { dsh: null, antigravity: null });
  assert.deepEqual(overview.workspaceDefaults, { dsh: "jia", antigravity: null });
  assert.deepEqual(overview.defaults.dsh.workspaces.map((w) => w.personaId), ["jia"]);

  const onboarded = await service.updateSharingAccess(admin, { action: "onboarding-share", personaIds: ["yi"], hosts: ["dsh", "antigravity"] });
  assert.equal(onboarded.ok, true);
  assert.equal(onboarded.action, "onboarding-share");
  assert.equal(onboarded.authGen, 2);
  const yi1 = onboarded.overview.personas.find((item) => item.personaId === "yi");
  assert.equal(yi1.granted, true);
  for (const host of ["dsh", "antigravity"]) {
    assert.equal(yi1[host].granted, true);
    assert.equal(yi1[host].hostAllowed, true);
    assert.equal(yi1[host].status, "已共享");
  }
  assert.equal(onboarded.overview.authGen, 2);
  const admin2 = await adminCtx(env);
  assert.equal(admin2.panel.expectedAuthGen, 2);

  const setWorkspace = await service.updateSharingAccess(admin2, { action: "set-default", host: "antigravity", personaId: "yi", workspacePath: env.projA });
  assert.equal(setWorkspace.ok, true);
  assert.equal(setWorkspace.authGen, 2);
  assert.equal(setWorkspace.overview.workspaceDefaults.antigravity, "yi");
  const yiWs = setWorkspace.overview.personas.find((item) => item.personaId === "yi");
  assert.equal(yiWs.isWorkspaceDefault.antigravity, true);

  const setGlobal = await service.updateSharingAccess(admin2, { action: "set-default", host: "antigravity", personaId: "jia" });
  assert.equal(setGlobal.ok, true);
  assert.equal(setGlobal.overview.globalFallbackPersona.antigravity, "jia");
  assert.equal(setGlobal.overview.globalFallbackPersona.dsh, null);
  const jiaGlobal = setGlobal.overview.personas.find((item) => item.personaId === "jia");
  assert.equal(jiaGlobal.isGlobalFallback.antigravity, true);
  assert.equal(setGlobal.overview.workspaceDefaults.antigravity, null);
  const afterGlobal = await service.getSharingOverview(admin2, { workspacePath: env.projA });
  assert.equal(afterGlobal.workspaceDefaults.antigravity, "yi");
  assert.equal(afterGlobal.globalFallbackPersona.antigravity, "jia");

  const staleCtx = await adminCtx(env);
  assert.equal(staleCtx.panel.expectedAuthGen, 2);
  const toggled = await service.updateSharingAccess(admin2, { action: "toggle-grant", personaId: "yi", granted: false });
  assert.equal(toggled.ok, true);
  assert.equal(toggled.action, "toggle-grant");
  assert.equal(toggled.authGen, 3);
  const yi2 = toggled.overview.personas.find((item) => item.personaId === "yi");
  assert.equal(yi2.granted, false);
  assert.equal(yi2.dsh.status, "未共享");
  assert.equal(yi2.isGlobalFallback.antigravity, false);
  const staleErr = await expectRejectCode(service.getSharingOverview(staleCtx, {}), "AUTH_STALE");
  assert.ok(staleErr.message.includes("刷新") || staleErr.message.includes("重新"));
  assertNoRawTokens(staleErr.message);

  const publicErr = await expectRejectCode(service.updateSharingAccess(visitorCtx("full-page"), { action: "toggle-grant", personaId: "yi", granted: true }), "UNAUTHORIZED");
  assert.ok(publicErr.message.length > 0);
  const afterPublic = await env.store.getGrant("yi");
  assert.equal(afterPublic.granted, false);
  assert.equal(afterPublic.epoch, 2);
  const antiErr = await expectRejectCode(service.updateSharingAccess({ source: "panel-rpc", agent: "panel-owner", principal: { kind: "owner" }, panel: { entry: "dsh-admin", host: "antigravity", scopeId: "jia" } }, { action: "toggle-grant", personaId: "yi", granted: true }), "UNAUTHORIZED");
  assert.ok(antiErr.message.includes("DSH"));
  assert.equal((await env.store.getGrant("yi")).granted, false);

  await env.store.revokeGrant({ personaId: "jia", actorId: "panel-owner" });
  const freshCtx = await adminCtx(env);
  assert.equal(freshCtx.panel.expectedAuthGen, 4);
  const revokedErr = await expectRejectCode(service.getSharingOverview(freshCtx, {}), "ACCESS_REVOKED");
  assert.ok(revokedErr.message.includes("旧页面") || revokedErr.message.includes("立即失效") || revokedErr.message.includes("停用"));
  assertNoRawTokens(revokedErr.message);
  const revokedCtx = await service.getPanelContext(freshCtx, { entry: "dsh-admin" });
  assert.equal(revokedCtx.ok, true);
  assert.equal(revokedCtx.allowed, false);
  assert.equal(revokedCtx.code, "ACCESS_REVOKED");
  assert.equal(revokedCtx.trustedAdmin, false);
  assert.equal(revokedCtx.currentAccess, false);
  assert.equal(revokedCtx.publicOnly, true);
  assert.equal(revokedCtx.authGen, null);
  assert.ok(revokedCtx.message.includes("旧页面") || revokedCtx.message.includes("立即失效"));
  const revokedListErr = await expectRejectCode(service.listConflicts(freshCtx, {}), "ACCESS_REVOKED");
  assert.ok(revokedListErr.message.length > 0);
});

test("T27：mutateSparkLink 手动连边、解链、撤销与失败路径", async (t) => {
  const env = await seedEnv(t);
  const sparkStore = await openSparkStore({ root: env.dataRoot, scopeId: "jia" });
  const cardA = await sparkStore.save({ title: "卡片甲", content: "甲正文", triggers: ["甲"], vitality: "evergreen" });
  const cardB = await sparkStore.save({ title: "卡片乙", content: "乙正文", triggers: ["乙"], vitality: "evergreen" });
  const cardC = await sparkStore.save({ title: "卡片丙", content: "丙正文", triggers: ["丙"], vitality: "evergreen" });
  const service = makePanelService(env, { getSparkStore: async (scopeId) => (scopeId === "jia" ? sparkStore : null) });
  const admin = await adminCtx(env);
  const hasEdge = (graph, from, to, rel) => (graph?.edges ?? []).some((edge) => edge.source === from && edge.target === to && edge.rel === rel);
  const linkPayload = { action: "link", fromId: cardA.id, toId: cardB.id, rel: "supports", operationId: "op-link-1" };
  const linked = await service.mutateSparkLink(admin, linkPayload);
  assert.equal(linked.ok, true);
  assert.equal(linked.scopeId, "jia");
  assert.equal(linked.action, "link");
  assert.equal(linked.fromId, cardA.id);
  assert.equal(linked.toId, cardB.id);
  assert.equal(linked.rel, "supports");
  assert.equal(linked.changed, true);
  assert.equal(typeof linked.undoToken, "string");
  assert.equal(linked.canUndo, true);
  assert.equal(linked.card.id, cardA.id);
  assert.equal(hasEdge(linked.graph, cardA.id, cardB.id, "supports"), true);

  const linkReplay = await service.mutateSparkLink(admin, { ...linkPayload });
  assert.deepEqual(linkReplay, linked);
  const opConflict = await expectRejectCode(service.mutateSparkLink(admin, { ...linkPayload, toId: cardC.id }), "OPERATION_CONFLICT");
  assertNoRawTokens(opConflict.message);

  const unlinked = await service.mutateSparkLink(admin, { action: "unlink", fromId: cardA.id, toId: cardB.id, rel: "supports", operationId: "op-unlink-1" });
  assert.equal(unlinked.ok, true);
  assert.equal(unlinked.action, "unlink");
  assert.equal(unlinked.changed, true);
  assert.equal(typeof unlinked.undoToken, "string");
  assert.notEqual(unlinked.undoToken, linked.undoToken);
  assert.equal(hasEdge(unlinked.graph, cardA.id, cardB.id, "supports"), false);

  const undoneUnlink = await service.mutateSparkLink(admin, { action: "undo", undoToken: unlinked.undoToken });
  assert.equal(undoneUnlink.ok, true);
  assert.equal(undoneUnlink.action, "undo");
  assert.deepEqual(undoneUnlink.undone, { action: "unlink", fromId: cardA.id, toId: cardB.id, rel: "supports" });
  assert.equal(undoneUnlink.changed, true);
  assert.equal(undoneUnlink.undoToken, null);
  assert.equal(hasEdge(undoneUnlink.graph, cardA.id, cardB.id, "supports"), true);
  const reused = await expectRejectCode(service.mutateSparkLink(admin, { action: "undo", undoToken: unlinked.undoToken }), "INVALID_STATE");
  assert.ok(reused.message.includes("撤销"));
  assertNoRawTokens(reused.message);

  const undoneLink = await service.mutateSparkLink(admin, { action: "undo", undoToken: linked.undoToken });
  assert.equal(undoneLink.ok, true);
  assert.equal(undoneLink.action, "undo");
  assert.deepEqual(undoneLink.undone, { action: "link", fromId: cardA.id, toId: cardB.id, rel: "supports" });
  assert.equal(undoneLink.changed, true);
  assert.equal(hasEdge(undoneLink.graph, cardA.id, cardB.id, "supports"), false);

  const selfErr = await expectRejectCode(service.mutateSparkLink(admin, { action: "link", fromId: cardA.id, toId: cardA.id, operationId: "op-self" }), "INVALID_INPUT");
  assert.equal(selfErr.message, "不能把一张卡片连接到它自己。");
  const missingErr = await expectRejectCode(service.mutateSparkLink(admin, { action: "link", fromId: cardA.id, toId: "missing-spark-id", operationId: "op-missing" }), "NOT_FOUND");
  assert.ok(missingErr.message.includes("不存在") || missingErr.message.includes("已被删除"));
  const autoErr = await expectRejectCode(service.mutateSparkLink(admin, { action: "link", fromId: cardA.id, toId: cardB.id, rel: "auto:secret", operationId: "op-auto" }), "INVALID_INPUT");
  assert.ok(autoErr.message.includes("不符合要求") || autoErr.message.includes("检查"));
  assertNoRawTokens(autoErr.message);

  const before = await sparkStore.graph();
  const beforeCount = before.edges.length;
  const publicErr = await expectRejectCode(service.mutateSparkLink(visitorCtx("full-page"), linkPayload), "UNAUTHORIZED");
  assert.ok(publicErr.message.length > 0);
  const after = await sparkStore.graph();
  assert.equal(after.edges.length, beforeCount);
});

test("T27：getRecallDiagnostics 召回诊断聚合、分页与模型切换提示", async (t) => {
  const env = await seedEnv(t);
  const fixedNow = new Date("2026-12-25T03:00:00.000Z");
  const windowInfo = { from: "2026-12-18T03:00:00.000Z", to: "2026-12-25T03:00:00.000Z" };
  const checkup = {
    rounds: 12, window: windowInfo,
    neverDelivered: [{ id: "card-cold", title: "冷卡", attribution: { kind: "below-threshold" } }],
    highDeliveryLowUsage: [{ id: "card-hot", title: "热卡" }],
    coverage: [{ id: "card-cold", title: "冷卡" }],
  };
  const records = Array.from({ length: 15 }, (_, i) => ({
    version: 1, at: new Date(fixedNow.getTime() - i * 3600000).toISOString(), scopeId: "jia",
    literalHits: [], semanticTopScore: null, semanticBuckets: null,
    deliveredIds: i % 3 === 0 ? ["card-cold"] : [], rejectReasons: null,
  }));
  const semanticStatus = { provider: "local", enabled: true, ready: true };
  const semanticConfig = { provider: "local", minSimilarity: 0.35, local: { model: "bge-small-zh", dims: 512, dtype: "q8", pooling: "mean", normalize: true } };
  const service = makePanelService(env, {
    now: () => fixedNow,
    getRecallDiagnostics: async () => checkup,
    getRecallRecords: async () => records,
    getRecallStats: async () => ({ keywordFallbackRounds: 2, unconfirmedRounds: 4 }),
    getSemanticStatus: async () => semanticStatus,
    getSemanticConfig: () => semanticConfig,
  });
  const admin = await adminCtx(env);
  const page1 = await service.getRecallDiagnostics(admin, { page: 1, pageSize: 2 });
  assert.equal(page1.ok, true);
  assert.equal(page1.scopeId, "jia");
  assert.equal(page1.days, 7);
  assert.equal(page1.totalRounds, 12);
  assert.equal(page1.deliveredRounds, 5);
  assert.equal(page1.keywordFallbackRounds, 2);
  assert.equal(page1.unconfirmedRounds, 4);
  assert.deepEqual(page1.neverTriggered, checkup.neverDelivered);
  assert.deepEqual(page1.highFrequencyLowUse, checkup.highDeliveryLowUsage);
  assert.deepEqual(page1.coverage, checkup.coverage);
  assert.deepEqual(page1.window, windowInfo);
  assert.deepEqual(page1.semantic, semanticStatus);
  assert.equal(page1.recentRecords.items.length, 2);
  assert.equal(page1.recentRecords.items[0].at, records[0].at);
  assert.equal(page1.recentRecords.items[1].at, records[1].at);
  assert.deepEqual(page1.recentRecords.items[0].deliveredIds, ["card-cold"]);
  assert.equal(page1.recentRecords.page, 1);
  assert.equal(page1.recentRecords.pageSize, 2);
  assert.equal(page1.recentRecords.total, 15);
  assert.equal(page1.recentRecords.hasMore, true);
  assert.match(page1.modelSwitch.from, /^[0-9a-f]{64}$/);
  assert.match(page1.modelSwitch.to, /^[0-9a-f]{64}$/);
  assert.equal(page1.modelSwitch.from, page1.modelSwitch.to);
  assert.equal(page1.modelSwitch.additionalInstance, false);
  assert.equal(page1.modelSwitch.notice, null);
  assert.equal(page1.generatedAt, "2026-12-25T03:00:00.000Z");

  const page2 = await service.getRecallDiagnostics(admin, { page: 2, pageSize: 2 });
  assert.equal(page2.recentRecords.items.length, 2);
  assert.equal(page2.recentRecords.items[0].at, records[2].at);
  assert.equal(page2.recentRecords.items[1].at, records[3].at);
  assert.equal(page2.recentRecords.page, 2);
  assert.equal(page2.recentRecords.hasMore, true);
  const page8 = await service.getRecallDiagnostics(admin, { page: 8, pageSize: 2 });
  assert.equal(page8.recentRecords.items.length, 1);
  assert.equal(page8.recentRecords.items[0].at, records[14].at);
  assert.equal(page8.recentRecords.hasMore, false);

  const narrow = await service.getRecallDiagnostics(admin, { days: 0.05, pageSize: 50 });
  assert.equal(narrow.days, 0.05);
  assert.equal(narrow.recentRecords.total, 2);
  assert.equal(narrow.recentRecords.items.length, 2);
  assert.equal(narrow.recentRecords.hasMore, false);
  assert.equal(narrow.deliveredRounds, 1);
  assert.equal(narrow.recentRecords.items[0].at, records[0].at);
  assert.equal(narrow.recentRecords.items[1].at, records[1].at);

  const switched = await service.getRecallDiagnostics(admin, { nextSemanticConfig: { provider: "local", local: { model: "bge-base-zh", dims: 768 } } });
  assert.match(switched.modelSwitch.from, /^[0-9a-f]{64}$/);
  assert.match(switched.modelSwitch.to, /^[0-9a-f]{64}$/);
  assert.notEqual(switched.modelSwitch.from, switched.modelSwitch.to);
  assert.equal(switched.modelSwitch.additionalInstance, true);
  assert.ok(switched.modelSwitch.notice.includes("额外推理实例并增加内存开销"));
  assert.ok(switched.modelSwitch.notice.includes("旧向量需重建"));
  const publicErr = await expectRejectCode(service.getRecallDiagnostics(visitorCtx("full-page"), {}), "UNAUTHORIZED");
  assert.ok(publicErr.message.length > 0);
});

function controllerBindings() {
  return () => ({
    registerSystemSection() { return true; },
    registerAssembleWaterfall() { return true; },
    registerPreStep() { return true; },
    subscribeSessionEvents() { return true; },
    async registerTool() { return true; },
    async loadCreateUserMessage() { return (input) => ({ id: "msg-t27", role: "user", content: input.content, source: input.source }); },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: [], registeredTools: [], waterfall: false, preStep: false, sessionEvents: false }; },
  });
}

function controllerCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

test("T27：controller 挂载 panelV07 命名空间并同步接入 wire 28", async (t) => {
  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-panel-ctrl-"));
  t.after(() => rm(roots, RM_OPTS));
  const controller = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot: path.join(roots, "data"), stateRoot: path.join(roots, "state"),
    ownerId: "local", defaultPersona: "amber", l2: { enabled: false },
  }, { bindings: controllerBindings(), notificationProbe: { available: true, channels: ["desktop", "desktop"] } });
  await controller.start();
  try {
    assert.ok(controller.panelV07);
    assert.equal(controller.panelV07, controller.management.panelV07);
    assert.equal(controller.panelV07.methods, PANEL_V07_METHODS);
    const serviceFns = Object.keys(controller.panelV07).filter((key) => typeof controller.panelV07[key] === "function").sort();
    assert.deepEqual(serviceFns, [...PANEL_V07_METHODS].sort());
    const wireNames = Object.keys(MANAGEMENT_METHODS);
    assert.equal(wireNames.length, 28);
    assert.deepEqual(wireNames, [...CONTRACT_METHODS]);
    assert.deepEqual(wireNames.slice(-7), [...PANEL_V07_METHODS]);
    const managementKeys = Object.keys(controller.management);
    assert.equal(managementKeys.includes("panelV07"), true);
    assert.deepEqual(managementKeys.filter((key) => key !== "panelV07").sort(), [...wireNames].sort());
    for (const name of PANEL_V07_METHODS) {
      assert.equal(wireNames.includes(name), true);
      assert.equal(typeof controller.management[name], "function");
    }
    const localCtx = { source: "panel-rpc", agent: "worker", principal: { kind: "owner" }, panel: { entry: "dsh-admin", host: "dsh" } };
    const context = await controller.panelV07.getPanelContext(localCtx, { entry: "dsh-admin" });
    assert.equal(context.ok, true);
    assert.equal(context.allowed, true);
    assert.equal(context.trustedAdmin, true);
    assert.equal(context.code, "VERIFIED_ADMIN");
    assert.equal(context.hostCapabilities.canManageGrants, true);
    assert.equal(context.hostCapabilities.notificationSupport.available, true);
    assert.deepEqual(context.hostCapabilities.notificationSupport.channels, ["desktop"]);
    assert.ok(context.hostCapabilities.notificationSupport.fallbackNote.includes("冲突发现不依赖通知送达"));
  } finally {
    await controller.stop();
  }
});

test("T27：controller 注入绑定/冲突依赖后七接口走真实存储", async (t) => {
  const env = await seedEnv(t);
  const controller = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot: env.dataRoot, stateRoot: path.join(env.base, "ctrl-state"),
    ownerId: "local", defaultPersona: "amber", l2: { enabled: false },
  }, { bindings: controllerBindings(), bindingPolicy: env.policy, bindingStore: env.store, panelAccessContext: async () => env.accessContext });
  await controller.start();
  try {
    const admin = await adminCtx(env);
    const overview = await controller.panelV07.getSharingOverview(admin, { workspacePath: env.projA });
    assert.equal(overview.ok, true);
    assert.equal(overview.authGen, 1);
    const jia = overview.personas.find((item) => item.personaId === "jia");
    assert.equal(jia.dsh.status, "已共享");
    assert.deepEqual(overview.workspaceDefaults, { dsh: "jia", antigravity: null });
    const topicFile = path.join(env.dataRoot, "scopes", "jia", "topics", "topic-ctrl.md");
    await mkdir(path.dirname(topicFile), { recursive: true });
    const topicRaw = [
      "---",
      'key: "topic-ctrl"',
      'title: "控制器专题"',
      'summary: "接线验证"',
      'updated: "2026-12-24T12:00:00.000Z"',
      'scopeId: "jia"',
      "---",
      "原本内容",
      "当前补充",
    ].join("\n");
    await writeFile(topicFile, topicRaw, "utf8");
    const topicRev = createHash("sha256").update(Buffer.from(topicRaw, "utf8")).digest("hex");
    const conflictStore = makeConflictStore(env);
    await conflictStore.recordCandidate({
      scopeId: "jia", kind: "topic", target: "topic-ctrl", base: "原本内容", current: "原本内容\n当前补充", proposed: "原本内容\n对方补充",
      baseRevision: "ctrl-base", currentRevision: topicRev, reason: "控制器接线验证", operationId: "seed-ctrl-topic", actor: "worker-ctrl",
    });
    const listed = await controller.panelV07.listConflicts(admin, {});
    assert.equal(listed.ok, true);
    assert.equal(listed.total, 1);
    assert.equal(listed.conflicts[0].targetId, "topic-ctrl");
    assert.equal(listed.conflicts[0].sourceA.text, "原本内容\n当前补充");
    const deniedErr = await expectRejectCode(controller.panelV07.listConflicts(visitorCtx("full-page"), {}), "UNAUTHORIZED");
    assert.ok(deniedErr.message.length > 0);
    const candidateId = listed.conflicts[0].id;
    const resolvePayload = { candidateId, resolution: "keep-current", expectedRev: topicRev, operationId: "op-ctrl-keep" };
    const resolved = await controller.panelV07.resolveConflict(admin, resolvePayload);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.resolutionLabel, "保留当前内容");
    assert.equal(resolved.merged, "原本内容\n当前补充");
    const resolvedReplay = await controller.panelV07.resolveConflict(admin, { ...resolvePayload });
    assert.deepEqual(resolvedReplay, resolved);
    const diag = await controller.panelV07.getRecallDiagnostics(admin, {});
    assert.equal(diag.ok, true);
    assert.equal(diag.scopeId, "jia");
    assert.equal(diag.days, 7);
    assert.equal(diag.totalRounds, 0);
    assert.equal(diag.deliveredRounds, 0);
    assert.equal(diag.keywordFallbackRounds, 0);
    assert.equal(diag.unconfirmedRounds, 0);
    assert.deepEqual(diag.recentRecords.items, []);
    assert.equal(diag.recentRecords.total, 0);
    assert.equal(typeof diag.semantic, "object");
  } finally {
    await controller.stop();
  }
});

test("T27 R1：可信信封代次优先于 payload，旧页无法伪造新版代次绕过阻断", async (t) => {
  const env = await seedEnv(t);
  const service = makePanelService(env);
  const oldPageCtx = await adminCtx(env);
  assert.equal(oldPageCtx.panel.expectedAuthGen, 1);

  // 任一授权变化使全局管理代次推进到 2；旧页上下文仍缓存代次 1。
  await env.store.setGrant({ personaId: "yi", granted: true, hosts: ["dsh", "antigravity"], workspaces: null, actorId: "panel-owner" });
  assert.equal(await authGenOf(env.store), 2);
  const freshCtx = await adminCtx(env);
  assert.equal(freshCtx.panel.expectedAuthGen, 2);

  // 旧页携带 trusted 代次 1，却在不可信 payload 里伪称 2：必须按旧页失活拒绝。
  const bypass = await service.getPanelContext(oldPageCtx, { entry: "dsh-admin", expectedAuthGen: 2 });
  assert.equal(bypass.ok, true);
  assert.equal(bypass.allowed, false);
  assert.equal(bypass.code, "AUTH_STALE");
  assert.equal(bypass.trustedAdmin, false);
  assert.equal(bypass.currentAccess, false);
  assert.equal(bypass.authGen, null);
  assert.equal(bypass.expectedAuthGen, null);
  assertNoRawTokens(bypass.message);

  const oldWithoutPayload = await service.getPanelContext(oldPageCtx, { entry: "dsh-admin" });
  assert.equal(oldWithoutPayload.allowed, false);
  assert.equal(oldWithoutPayload.code, "AUTH_STALE");
  assert.equal(oldWithoutPayload.trustedAdmin, false);

  // 新页可信代次 2，payload 倒退成旧代次 1 同样按不一致拒绝。
  const freshWithOldPayload = await service.getPanelContext(freshCtx, { entry: "dsh-admin", expectedAuthGen: 1 });
  assert.equal(freshWithOldPayload.allowed, false);
  assert.equal(freshWithOldPayload.code, "AUTH_STALE");
  assert.equal(freshWithOldPayload.trustedAdmin, false);
  assert.equal(freshWithOldPayload.authGen, null);
  assert.equal(freshWithOldPayload.expectedAuthGen, null);

  // 同一代次且与可信信封一致时管理身份可达。
  const pass = await service.getPanelContext(freshCtx, { entry: "dsh-admin", expectedAuthGen: 2 });
  assert.equal(pass.allowed, true);
  assert.equal(pass.code, "VERIFIED_ADMIN");
  assert.equal(pass.trustedAdmin, true);
  assert.equal(pass.authGen, 2);
  assert.equal(pass.expectedAuthGen, 2);

  // payload 不传代次时以可信信封为准。
  const trustedOnly = await service.getPanelContext(freshCtx, { entry: "dsh-admin" });
  assert.equal(trustedOnly.allowed, true);
  assert.equal(trustedOnly.code, "VERIFIED_ADMIN");
  assert.equal(trustedOnly.expectedAuthGen, 2);

  // 可信信封未提供代次（undefined 等同未提供）时，允许由 getPanelContext 的 payload 传入当前代次。
  const noTrustedGen = await adminCtx(env, { expectedAuthGen: undefined });
  assert.equal(Object.prototype.hasOwnProperty.call(noTrustedGen.panel, "expectedAuthGen"), true);
  const payloadOnly = await service.getPanelContext(noTrustedGen, { entry: "dsh-admin", expectedAuthGen: 2 });
  assert.equal(payloadOnly.allowed, true);
  assert.equal(payloadOnly.code, "VERIFIED_ADMIN");
  assert.equal(payloadOnly.authGen, 2);
  assert.equal(payloadOnly.expectedAuthGen, 2);
  assert.equal(payloadOnly.hostCapabilities.canManageGrants, true);
});

test("T27 R2：非法或互相冲突的 expectedAuthGen fail-closed 拒绝而非回落跳过", async (t) => {
  const env = await seedEnv(t);
  const conflictStore = makeConflictStore(env);
  const service = makePanelService(env, { conflictStore });
  const badValues = ["1", -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, true];

  for (const bad of badValues) {
    const direct = evaluatePanelTrust({
      entry: "dsh-admin", host: "dsh", principal: { kind: "owner" }, authGen: 1, expectedAuthGen: bad,
    });
    assert.equal(direct.allowed, false, `非法代次不能放行：${String(bad)}`);
    assert.equal(direct.code, "AUTH_STALE");
    assert.equal(direct.trustedAdmin, false);
    assertNoRawTokens(direct.message);

    const ctx = await adminCtx(env, { expectedAuthGen: bad });
    const context = await service.getPanelContext(ctx, { entry: "dsh-admin" });
    assert.equal(context.ok, true);
    assert.equal(context.allowed, false, `getPanelContext 必须拒绝非法代次：${String(bad)}`);
    assert.equal(context.code, "AUTH_STALE");
    assert.equal(context.trustedAdmin, false);
    assert.equal(context.authGen, null);
    assert.equal(context.expectedAuthGen, null);
    assert.equal(context.hostCapabilities.canManageGrants, false);
    assertNoRawTokens(context.message);

    const err = await expectRejectCode(service.listConflicts(ctx, {}), "AUTH_STALE");
    assert.equal(err.details?.panelCode, "AUTH_STALE");
  }

  // 显式 invalid 标记同样按 fail-closed 处理。
  const flagged = evaluatePanelTrust({
    entry: "dsh-admin", host: "dsh", principal: { kind: "owner" }, authGen: 1,
    expectedAuthGen: 1, expectedAuthGenInvalid: true,
  });
  assert.equal(flagged.allowed, false);
  assert.equal(flagged.code, "AUTH_STALE");
  assert.equal(flagged.trustedAdmin, false);

  // 只读公开入口若收到声称的非法代次也拒绝，绝不静默当 null 后放行。
  const publicBad = await service.getPanelContext(visitorCtx("full-page", { expectedAuthGen: "1" }), { entry: "full-page" });
  assert.equal(publicBad.allowed, false);
  assert.equal(publicBad.code, "AUTH_STALE");
  assert.equal(publicBad.trustedAdmin, false);
  assert.equal(publicBad.publicOnly, true);

  // trusted 顶层字段非法：panel 合法也不能掩盖，仍拒绝。
  const base = await adminCtx(env);
  const topInvalid = { ...base, expectedAuthGen: "1" };
  const topInvalidRes = await service.getPanelContext(topInvalid, { entry: "dsh-admin" });
  assert.equal(topInvalidRes.allowed, false);
  assert.equal(topInvalidRes.code, "AUTH_STALE");
  assert.equal(topInvalidRes.trustedAdmin, false);
  assert.equal(topInvalidRes.authGen, null);
  await expectRejectCode(service.resolveConflict(topInvalid, {
    candidateId: "not-read", resolution: "defer", expectedRev: "rev-1", operationId: "op-r2-top-invalid",
  }), "AUTH_STALE");

  // panel 与 trusted 顶层提供两个不同的合法数字 → 无法确认哪个是可信代次，拒绝。
  const conflictGen = { ...base, expectedAuthGen: 2 };
  const conflictRes = await service.getPanelContext(conflictGen, { entry: "dsh-admin" });
  assert.equal(conflictRes.allowed, false);
  assert.equal(conflictRes.code, "AUTH_STALE");
  assert.equal(conflictRes.trustedAdmin, false);
  assert.equal(conflictRes.expectedAuthGen, null);
  assertNoRawTokens(conflictRes.message);
});

test("T27 R3：候选 currentRevision 为 null 时按 null 修订严格比对并可成功裁决", async (t) => {
  const env = await seedEnv(t);
  const conflictStore = makeConflictStore(env);
  const service = makePanelService(env, { conflictStore });
  const admin = await adminCtx(env);
  const adminAccess = { trustedAdmin: true, admin: true, host: "dsh" };

  // 闭合校验接受 null，仍拒绝缺失、空串和数字（后者已在 invalidCases 中覆盖）。
  const nullShape = { candidateId: "c1", resolution: "keep-current", expectedRev: null, operationId: "op-shape" };
  assert.deepEqual(validatePanelV07Payload("resolveConflict", nullShape), nullShape);

  const nullReceipt = await conflictStore.recordCandidate({
    scopeId: "jia", kind: "topic", target: "topic-null-rev",
    base: "基准", current: "基准\n当前补充", proposed: "基准\n对方补充",
    baseRevision: "null-base", currentRevision: null,
    reason: "候选未记录当前版本号", operationId: "seed-null-rev", actor: "worker-null",
  });
  const before = await conflictStore.readCandidateDetail({ scopeId: "jia", candidateId: nullReceipt.candidateId, access: adminAccess });
  assert.equal(before.currentRevision, null);
  assert.equal(before.status, "pending");

  // 传字符串版本与 null 当前版本严格不等：不写盘，返回 stale + 最新候选。
  const wrongType = await service.resolveConflict(admin, {
    candidateId: nullReceipt.candidateId, resolution: "keep-current", expectedRev: "rev-1", operationId: "op-null-rev-stale",
  });
  assert.equal(wrongType.ok, false);
  assert.equal(wrongType.status, "stale");
  assert.equal(wrongType.latestCandidate.currentRev, null);
  assert.equal(wrongType.latestCandidate.status, "pending");
  assertNoRawTokens(wrongType.staleMessage);
  const stillPending = await conflictStore.readCandidateDetail({ scopeId: "jia", candidateId: nullReceipt.candidateId, access: adminAccess });
  assert.equal(stillPending.status, "pending");

  const nullPayload = {
    candidateId: nullReceipt.candidateId, resolution: "keep-current", expectedRev: null, operationId: "op-null-rev-keep",
  };
  const resolved = await service.resolveConflict(admin, nullPayload);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.resolutionLabel, "保留当前内容");
  assert.equal(resolved.merged, "基准\n当前补充");
  assert.equal(resolved.merged.includes("对方补充"), false);
  assert.equal(resolved.frozen, false);
  const replay = await service.resolveConflict(admin, { ...nullPayload });
  assert.deepEqual(replay, resolved);

  // 反向反例：当前版本是非空字符串时，expectedRev:null 也不匹配，判 stale 且不覆盖。
  const stringReceipt = await conflictStore.recordCandidate({
    scopeId: "yi", kind: "topic", target: "topic-string-rev",
    base: "起点", current: "起点\n当前", proposed: "起点\n对方",
    baseRevision: "str-base", currentRevision: "str-rev1",
    reason: "已有版本号", operationId: "seed-str-rev", actor: "worker-str",
  });
  const reverseMismatch = await service.resolveConflict(admin, {
    candidateId: stringReceipt.candidateId, resolution: "keep-current", expectedRev: null, operationId: "op-str-null", scopeId: "yi",
  });
  assert.equal(reverseMismatch.ok, false);
  assert.equal(reverseMismatch.status, "stale");
  assert.equal(reverseMismatch.latestCandidate.currentRev, "str-rev1");
  assert.equal(reverseMismatch.latestCandidate.status, "pending");
});

test("T27 R4：panelConflictAuthorize 仅放行 DSH 且 trustedAdmin/admin 严格为 true", () => {
  const allowed = panelConflictAuthorize(null, { trustedAdmin: true, admin: true, host: "dsh" });
  assert.deepEqual(allowed, {
    allowed: true, trustedAdmin: true, admin: true, isAdmin: true, host: "dsh", entry: "dsh-admin",
  });
  // 第一个入参（request）不参与判定；无论传入何种请求对象，判定只看访问上三项严格条件。
  assert.deepEqual(panelConflictAuthorize({ any: "request" }, { trustedAdmin: true, admin: true, host: "dsh" }), allowed);

  const deniedCases = [
    undefined, null, {}, [], "dsh",
    { trustedAdmin: true, admin: true, host: "antigravity" },
    { trustedAdmin: true, admin: true, host: "DSH" },
    { trustedAdmin: true, admin: true, host: "" },
    { trustedAdmin: true, admin: true },
    { trustedAdmin: true, admin: true, host: null },
    { trustedAdmin: true, admin: false, host: "dsh" },
    { trustedAdmin: false, admin: true, host: "dsh" },
    { trustedAdmin: true, host: "dsh" },
    { admin: true, host: "dsh" },
    { trustedAdmin: 1, admin: true, host: "dsh" },
    { trustedAdmin: true, admin: 1, host: "dsh" },
    { trustedAdmin: "true", admin: "true", host: "dsh" },
  ];
  for (const access of deniedCases) {
    assert.deepEqual(panelConflictAuthorize(null, access), { allowed: false, reason: "panel-admin-required" });
  }
});

test("真机联调回归：DSH 0.3.0-rc.4 systemPrompt 数组注册项探测、无外置 bindingPolicy 的共享授权与 resolveConflict 正文真落盘", async (t) => {
  const { detectCompletePromptSections, detectCompleteSectionsForScope } = await import("../../src/plugin/bindings.mjs");
  const spV03 = {
    layers: {
      global: {
        sections: new Map([
          ["active-complete", [{ definition: { name: "active-complete", complete: true }, disposedAt: undefined }]],
          ["retired-complete", [{ definition: { name: "retired-complete", complete: true }, disposedAt: 100 }]],
        ]),
      },
      chainLayers(scope) {
        return scope === "custom"
          ? [{ sections: new Map([["scoped-complete", [{ definition: { name: "scoped-complete", complete: true } }]]]) }]
          : [];
      },
    },
  };
  const globalProbe = detectCompletePromptSections(spV03);
  assert.equal(globalProbe.state, "ok");
  assert.deepEqual(globalProbe.sections, [{ name: "active-complete", scope: "global" }]);
  const scopedProbe = detectCompleteSectionsForScope(spV03, "custom");
  assert.equal(scopedProbe.state, "ok");
  assert.deepEqual(scopedProbe.sections.map((s) => s.name).sort(), ["active-complete", "scoped-complete"]);

  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-live-regress-"));
  t.after(() => rm(roots, RM_OPTS));
  const dataRoot = path.join(roots, "data");
  const stateRoot = path.join(roots, "state");
  const controller = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "amber", l2: { enabled: false },
  }, { bindings: controllerBindings() });
  await controller.start();
  try {
    const rpcCtx = {
      source: "panel-rpc",
      principal: { kind: "owner", id: "local" },
      session: { id: "sess-live-1", header: {} },
    };

    // 1) 无外置 bindingPolicy 时，真实 DSH 生产模式仍可读写共享授权
    const shareRes = await controller.management.updateSharingAccess(rpcCtx, {
      action: "onboarding-share", personaIds: ["amber"], hosts: ["dsh", "antigravity"],
    });
    assert.equal(shareRes.ok, true);
    const overview = await controller.management.getSharingOverview(rpcCtx, {});
    assert.equal(overview.ok, true);
    const amberGrant = overview.personas.find((p) => p.personaId === "amber");
    assert.equal(amberGrant?.antigravity?.granted, true);

    // 2) resolveConflict manual-merge 必须把 merged 正文真落盘到 persona/amber.md 并解冻
    const personaFile = path.join(dataRoot, "persona", "amber.md");
    await mkdir(path.dirname(personaFile), { recursive: true });
    await writeFile(personaFile, "DSH 修订正文", "utf8");
    const personaRev = createHash("sha256").update(Buffer.from("DSH 修订正文", "utf8")).digest("hex");
    const cStore = createConflictStore({ dataRoot });
    const rec = await cStore.recordPersonaConflictAndFreeze({
      scopeId: "amber",
      operationId: "live-reg-conflict-1",
      candidate: {
        kind: "persona",
        target: "amber",
        base: "原人设正文",
        current: "DSH 修订正文",
        proposed: "AG 修订正文",
        baseRevision: "rev-0",
        currentRevision: personaRev,
        reason: "并发人设修改",
      },
    });
    const listBefore = await controller.management.listConflicts(rpcCtx, { includeResolved: false });
    assert.equal(listBefore.conflicts.length, 1);
    const resolved = await controller.management.resolveConflict(rpcCtx, {
      candidateId: listBefore.conflicts[0].candidateId,
      resolution: "manual-merge",
      expectedRev: personaRev,
      operationId: "live-reg-resolve-1",
      manualBody: "最终人工合并定稿正文",
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.unfreeze, true);
    const viewAfter = await controller.management.getMemoryView(rpcCtx, {});
    assert.equal(viewAfter.l0.text, "最终人工合并定稿正文");
  } finally {
    await controller.stop();
  }
});

test("0.7 审查修复回归：DSH 冲突裁决重读真实目标（stale/超限/目标消失保冻结/崩溃重试）与局部权限保留", async (t) => {
  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-dsh-audit-fix-"));
  t.after(() => rm(roots, RM_OPTS));
  const dataRoot = path.join(roots, "data");
  const stateRoot = path.join(roots, "state");
  const wsA = path.join(roots, "ws-a");
  const wsB = path.join(roots, "ws-b");
  const wsASub = path.join(wsA, "sub-revoked");
  await mkdir(wsASub, { recursive: true });
  await mkdir(wsB, { recursive: true });
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const controller = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
  }, { bindings: controllerBindings() });
  await controller.start();
  try {
    await mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await mkdir(path.join(dataRoot, "scopes", "alpha"), { recursive: true });
    await writeFile(path.join(dataRoot, "persona", "alpha.md"), "人设初版", "utf8");
    await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "核心初版", "utf8");
    const rpcCtx = {
      source: "panel-rpc",
      principal: { kind: "owner", id: "local" },
      session: { id: "sess-audit-1", header: {} },
    };

    // 1) 局部停用/切换宿主必须保留其他宿主、工作区白名单和已撤销子目录
    const store = await controller.management.getSharingOverview(rpcCtx, {});
    assert.equal(store.ok, true);
    const libStore = createBindingStore({
      libraryId: (await import("../../src/host/dsh-access.mjs")).computeLibraryId ? await (await import("../../src/host/dsh-access.mjs")).computeLibraryId(dataRoot) : LIB_ID,
      dataRoot,
    });
    await libStore.setGrant({ personaId: "alpha", hosts: ["dsh", "antigravity"], workspaces: [wsA, wsB] });
    await libStore.revokeGrant({ personaId: "alpha", workspacePath: wsASub });
    const beforeToggle = await libStore.getGrant("alpha");
    assert.equal(beforeToggle.workspaces.length, 2);
    assert.equal(beforeToggle.revokedWorkspaces.length, 1);

    // 仅关闭 dsh 宿主（不传 workspaces）→ 保留 workspaces 白名单与 revokedWorkspaces
    await controller.management.updateSharingAccess(rpcCtx, {
      action: "toggle-grant", personaId: "alpha", granted: false, hosts: ["dsh"],
    });
    const afterHostSwitch = await libStore.getGrant("alpha");
    assert.deepEqual(afterHostSwitch.hosts, ["antigravity"]);
    assert.deepEqual(afterHostSwitch.workspaces, beforeToggle.workspaces);
    assert.deepEqual(afterHostSwitch.revokedWorkspaces, beforeToggle.revokedWorkspaces);

    // 仅停用 wsB → 不得整体撤权，wsA 仍保留
    await controller.management.updateSharingAccess(rpcCtx, {
      action: "toggle-grant", personaId: "alpha", granted: false, hosts: ["antigravity"], workspaces: [wsB],
    });
    const afterWsRevoke = await libStore.getGrant("alpha");
    assert.equal(afterWsRevoke.granted, true);
    assert.deepEqual(afterWsRevoke.hosts, ["antigravity"]);
    assert.deepEqual(afterWsRevoke.workspaces, [normalizeWorkspacePath(wsA)]);
    assert.ok(afterWsRevoke.revokedWorkspaces.includes(normalizeWorkspacePath(wsB)));
    assert.ok(afterWsRevoke.revokedWorkspaces.includes(normalizeWorkspacePath(wsASub)));

    // 2) 核心冲突后磁盘已更新为 C → 旧裁决必须返回 stale，绝不覆盖 C
    const coreRevA = createHash("sha256").update(Buffer.from("核心初版", "utf8")).digest("hex");
    const cStore = createConflictStore({
      dataRoot,
      authorize: () => ({ allowed: true, trustedAdmin: true, admin: true, isAdmin: true }),
    });
    const coreCand = await cStore.recordCandidate({
      scopeId: "alpha", kind: "core", target: "core",
      base: "base", current: "核心初版", proposed: "旧候选 B",
      baseRevision: "base-0", currentRevision: coreRevA,
      reason: "concurrent", operationId: "audit-core-c1", actor: "dsh",
    });
    await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "更新后的 C", "utf8");
    const staleRes = await controller.management.resolveConflict(rpcCtx, {
      scopeId: "alpha", candidateId: coreCand.candidateId, resolution: "accept-proposed",
      expectedRev: coreRevA, operationId: "audit-core-resolve-stale",
    });
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.status, "stale");
    assert.equal(staleRes.latestCandidate.current, "更新后的 C");
    assert.equal(await readFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "utf8"), "更新后的 C");

    // 3) 人设冻结后手工合并超限（>12000）→ 返回 too-long，保留冻结与 pending
    const personaRevA = createHash("sha256").update(Buffer.from("人设初版", "utf8")).digest("hex");
    const pCand = await cStore.recordPersonaConflictAndFreeze({
      scopeId: "alpha", operationId: "audit-persona-c1", actor: "dsh",
      candidate: {
        kind: "persona", target: "alpha",
        base: "base", current: "人设初版", proposed: "对方人设",
        baseRevision: "p0", currentRevision: personaRevA, reason: "concurrent",
      },
    });
    const overRes = await controller.management.resolveConflict(rpcCtx, {
      scopeId: "alpha", candidateId: pCand.candidateId, resolution: "manual-merge",
      expectedRev: personaRevA, operationId: "audit-persona-over", manualBody: "超".repeat(13000),
    });
    assert.equal(overRes.ok, false);
    assert.equal(overRes.status, "too-long");
    assert.equal(await cStore.isPersonaFrozen("alpha"), true);
    assert.equal(await readFile(path.join(dataRoot, "persona", "alpha.md"), "utf8"), "人设初版");

    // 4) 目标文件在裁决前消失 → 报 NOT_FOUND，保留冻结与 pending
    await unlink(path.join(dataRoot, "persona", "alpha.md"));
    await expectRejectCode(controller.management.resolveConflict(rpcCtx, {
      scopeId: "alpha", candidateId: pCand.candidateId, resolution: "accept-proposed",
      expectedRev: personaRevA, operationId: "audit-persona-missing",
    }), "NOT_FOUND");
    assert.equal(await cStore.isPersonaFrozen("alpha"), true);

    // 5) 写正文后、写裁决状态前中断的崩溃恢复：同 operationId 重试可幂等结案并解冻
    await writeFile(path.join(dataRoot, "persona", "alpha.md"), "最终崩溃恢复定稿", "utf8");
    const opsDir = path.join(dataRoot, "persona", ".ops", "alpha");
    await mkdir(opsDir, { recursive: true });
    await writeFile(
      path.join(opsDir, "conflict-apply-audit-persona-crash.json"),
      JSON.stringify({ operationId: "conflict-apply-audit-persona-crash", committed: true }),
      "utf8",
    );
    const recovered = await controller.management.resolveConflict(rpcCtx, {
      scopeId: "alpha", candidateId: pCand.candidateId, resolution: "manual-merge",
      expectedRev: personaRevA, operationId: "audit-persona-crash", manualBody: "最终崩溃恢复定稿",
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.status, "resolved");
    assert.equal(recovered.unfreeze, true);
    assert.equal(await cStore.isPersonaFrozen("alpha"), false);
  } finally {
    await controller.stop();
  }
});

test("0.7 生产入口回归：默认 DSH 后台任务租约互斥防双跑与本地共享语义守护进程接入", async (t) => {
  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-bg-lease-"));
  t.after(() => rm(roots, RM_OPTS));
  const dataRoot = path.join(roots, "data");
  const stateA = path.join(roots, "state-a");
  const stateB = path.join(roots, "state-b");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateA, { recursive: true });
  await mkdir(stateB, { recursive: true });

  const { createTaskLeaseStore, buildTaskKey } = await import("../../src/storage/task-lease-store.mjs");
  const nowMs = Date.parse("2026-12-25T00:00:00.000Z");
  const ctrlA = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot: stateA,
    ownerId: "a", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: true, autoMode: "suggest" },
    semantic: { provider: "local", local: { model: "Xenova/bge-small-zh-v1.5", dims: 512, dtype: "q8", cacheDir: "", mirror: "https://hf-mirror.com/" } },
  }, { bindings: controllerBindings(), now: () => new Date(nowMs) });
  await ctrlA.start();
  try {
    const rpcCtx = { source: "panel-rpc", principal: { kind: "owner", id: "a" }, session: { id: "s-lease", header: {} } };
    // 另一实例已持有 forgetting 租约时，ctrlA 的自动评估被租约互斥拒绝
    const leaseStore = createTaskLeaseStore({ dataRoot, now: () => nowMs });
    const taskId = buildTaskKey({ dataRoot, scopeId: "alpha", taskType: "forgetting", windowKey: "auto-forgetting" });
    const heldByOther = await leaseStore.acquireLease({
      taskId, scopeId: "alpha", taskType: "forgetting", instanceId: "other-instance", leaseTtlMs: 60_000,
    });
    assert.equal(heldByOther.acquired, true);
    await expectRejectCode(
      ctrlA.management.runAutoEvaluation(rpcCtx, {}),
      "LEASE_UNAVAILABLE",
    );
    await leaseStore.releaseLease({ taskId, instanceId: "other-instance", term: heldByOther.term, reason: "done" });
    // 释放后 ctrlA 可正常评估并在结束后释放租约
    const evalRes = await ctrlA.management.runAutoEvaluation(rpcCtx, {});
    assert.equal(evalRes.scope, "alpha");
    const afterLease = await leaseStore.inspectLease({ taskId });
    assert.equal(afterLease?.status, "released");
  } finally {
    await ctrlA.stop();
  }
});

test("0.7 二轮复审回归（R1/R2/R3/R6）：向导保限制、三态宿主开关、管理员建卡与冲突漂移再确认", async (t) => {
  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-recheck-dsh-"));
  t.after(() => rm(roots, RM_OPTS));
  const dataRoot = path.join(roots, "data");
  const stateRoot = path.join(roots, "state");
  const wsA = path.join(roots, "ws-a");
  const wsASub = path.join(wsA, "secret-sub");
  const wsB = path.join(roots, "ws-b");
  await mkdir(wsASub, { recursive: true });
  await mkdir(wsB, { recursive: true });
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const controller = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings() });
  await controller.start();
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "alpha", "topics"), { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "alpha.md"), "# alpha\n", "utf8");
  await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "A", "utf8");

  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");
  const libId = await computeLibraryId(dataRoot);
  const bStore = createBindingStore({ libraryId: libId, dataRoot });
  const cStore = createConflictStore({
    dataRoot,
    authorize: () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true }),
    verifyAdmin: () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true }),
  });

  // R1：白名单 A + 撤销 B 与 A/secret-sub，反复保存向导与取消/重勾均保留限制
  await bStore.setGrant({ personaId: "alpha", granted: true, hosts: ["dsh", "antigravity"], workspaces: [wsA] });
  await bStore.revokeGrant({ personaId: "alpha", workspacePath: wsB });
  await bStore.revokeGrant({ personaId: "alpha", workspacePath: wsASub });
  const beforeR1 = await bStore.getGrant("alpha");
  const ownerCtx = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-recheck", header: {} } };
  try {
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "onboarding-share", personaIds: ["alpha"], hosts: ["dsh", "antigravity"],
    });
    const afterWizard = await bStore.getGrant("alpha");
    assert.deepEqual(afterWizard.workspaces, beforeR1.workspaces);
    assert.deepEqual(afterWizard.revokedWorkspaces, beforeR1.revokedWorkspaces);

    // 取消 AG 勾选再重勾，仍保留白名单与撤销子目录
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: false, hosts: ["antigravity"],
    });
    assert.deepEqual((await bStore.getGrant("alpha")).hosts, ["dsh"]);
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "onboarding-share", personaIds: ["alpha"], hosts: ["dsh", "antigravity"],
    });
    const afterReShare = await bStore.getGrant("alpha");
    assert.deepEqual(afterReShare.hosts, ["antigravity", "dsh"]);
    assert.deepEqual(afterReShare.workspaces, beforeR1.workspaces);
    assert.deepEqual(afterReShare.revokedWorkspaces, beforeR1.revokedWorkspaces);

    // R2：从双开、仅 DSH、仅 AG 三种状态切单端，绝不误伤或误恢复另一端
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: false, hosts: ["dsh"],
    });
    assert.deepEqual((await bStore.getGrant("alpha")).hosts, ["antigravity"]);
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["dsh"],
    });
    assert.deepEqual((await bStore.getGrant("alpha")).hosts, ["antigravity", "dsh"]);

    await bStore.setGrant({ personaId: "onlydsh", granted: true, hosts: ["dsh"], workspaces: null });
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "onlydsh", granted: false, hosts: ["dsh"],
    });
    assert.equal((await bStore.getGrant("onlydsh")).granted, false);
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "onlydsh", granted: true, hosts: ["dsh"],
    });
    assert.deepEqual((await bStore.getGrant("onlydsh")).hosts, ["dsh"]);

    await bStore.setGrant({ personaId: "onlyag", granted: true, hosts: ["antigravity"], workspaces: null });
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "onlyag", granted: false, hosts: ["antigravity"],
    });
    assert.equal((await bStore.getGrant("onlyag")).granted, false);
    await controller.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "onlyag", granted: true, hosts: ["antigravity"],
    });
    assert.deepEqual((await bStore.getGrant("onlyag")).hosts, ["antigravity"]);

    // R3：共享库管理员新建与复制人设卡（默认仅 DSH），非 owner / 超限均拒绝且无残留
    await controller.management.executeTool(ownerCtx, {
      name: "soul_update", args: { content: "new-persona", expectedRevision: null }, createCard: "newcard",
    });
    assert.deepEqual((await bStore.getGrant("newcard"))?.hosts, ["dsh"]);
    await controller.management.executeTool(ownerCtx, {
      name: "soul_update", args: { content: "copied-persona", expectedRevision: null }, createCard: "copycard",
    });
    assert.deepEqual((await bStore.getGrant("copycard"))?.hosts, ["dsh"]);

    const nonOwner = { source: "panel-rpc", session: { id: "s-visitor", header: {} } };
    await expectRejectCode(controller.management.executeTool(nonOwner, {
      name: "soul_update", args: { content: "nope", expectedRevision: null }, createCard: "badowner",
    }), "UNAUTHORIZED");
    assert.equal(await bStore.getGrant("badowner"), null);

    await expectRejectCode(controller.management.executeTool(ownerCtx, {
      name: "soul_update", args: { content: "x".repeat(13000), expectedRevision: null }, createCard: "toobig",
    }), "INVALID_INPUT");
    assert.equal(await bStore.getGrant("toobig"), null);

    // R6：冲突产生后写入 C，旧版被拒；再写入 D，拿着 C 的确认也必须被拒；刷新拿 D 后可手工合并结案且保留原始审计
    const coreRevA = createHash("sha256").update("A", "utf8").digest("hex");
    const cand = await cStore.recordCandidate({
      scopeId: "alpha", operationId: "r6-cand", actor: "dsh",
      kind: "core", target: "core", base: "base", current: "A", proposed: "B",
      currentRevision: coreRevA, reason: "concurrent",
    });
    await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "C", "utf8");
    const r1 = await controller.management.resolveConflict(ownerCtx, {
      scopeId: "alpha", candidateId: cand.candidateId, resolution: "accept-proposed",
      expectedRev: coreRevA, operationId: "r6-try-1",
    });
    assert.equal(r1.status, "stale");
    assert.equal(r1.latestCandidate.current, "C");

    // 确认 C 之前磁盘又写入 D → 必须继续拒绝，不覆盖 D
    await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "D", "utf8");
    const r2 = await controller.management.resolveConflict(ownerCtx, {
      scopeId: "alpha", candidateId: cand.candidateId, resolution: "manual-merge",
      expectedRev: r1.latestCandidate.currentRev, manualBody: "C+B", operationId: "r6-try-2",
    });
    assert.equal(r2.status, "stale");
    assert.equal(r2.latestCandidate.current, "D");
    assert.equal(await readFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "utf8"), "D");

    // 刷新拿 D 后手工合并结案，磁盘更新且原始冲突快照 A 仍保留用于审计
    const r3 = await controller.management.resolveConflict(ownerCtx, {
      scopeId: "alpha", candidateId: cand.candidateId, resolution: "manual-merge",
      expectedRev: r2.latestCandidate.currentRev, manualBody: "D+B", operationId: "r6-try-3",
    });
    assert.equal(r3.status, "resolved");
    assert.equal(await readFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "utf8"), "D+B");
    const auditDetail = await cStore.readCandidateDetail({
      scopeId: "alpha", candidateId: cand.candidateId,
      access: { trustedAdmin: true, isAdmin: true, admin: true },
    });
    assert.equal(auditDetail.current, "A");
    assert.equal(auditDetail.currentRevision, coreRevA);
  } finally {
    await controller.stop();
  }
});

test("0.7 三轮复审回归（Q2/Q3/Q4）：首次共享三态保留本地卡、建卡授权失败彻底回滚含显式 opId、漂移合并重试幂等", async (t) => {
  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-round3-dsh-"));
  t.after(() => rm(roots, RM_OPTS));
  const dataRoot = path.join(roots, "data");
  const stateRoot = path.join(roots, "state");
  const wsA = path.join(roots, "ws-a");
  const wsB = path.join(roots, "ws-b");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });

  const ownerCtx = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-r3", header: {} } };
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");

  // Q2a：首次全不选 + 部分选 → 原本地卡保留 DSH-only；已明确禁用 DSH 的卡绝不被复活且保留工作区限制
  const ctrl1 = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings() });
  await ctrl1.start();
  const libId = await computeLibraryId(dataRoot);
  const bStore = createBindingStore({ libraryId: libId, dataRoot });
  try {
    await mkdir(path.join(dataRoot, "persona"), { recursive: true });
    await writeFile(path.join(dataRoot, "persona", "alpha.md"), "alpha-local", "utf8");
    await ctrl1.management.executeTool(ownerCtx, {
      name: "soul_update", args: { content: "beta-local", expectedRevision: null }, createCard: "beta",
    });
    // 首次全不选：两张卡都没有旧授权记录，关闭 antigravity 后均保留仅 DSH 授权
    await ctrl1.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: false, hosts: ["antigravity"],
    });
    await ctrl1.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "beta", granted: false, hosts: ["antigravity"],
    });
    assert.deepEqual((await bStore.getGrant("alpha")).hosts, ["dsh"]);
    assert.deepEqual((await bStore.getGrant("beta")).hosts, ["dsh"]);

    // 已明确禁用 DSH 的卡 + 工作区限制：关闭 antigravity 后 DSH 不复活且白名单/排除项保留
    await bStore.setGrant({ personaId: "agonly", granted: true, hosts: ["antigravity"], workspaces: [wsA] });
    await bStore.revokeGrant({ personaId: "agonly", workspacePath: wsB });
    const beforeAgOnly = await bStore.getGrant("agonly");
    await ctrl1.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "agonly", granted: false, hosts: ["antigravity"],
    });
    const afterAgOnly = await bStore.getGrant("agonly");
    assert.equal(afterAgOnly.granted, false);
    assert.deepEqual(afterAgOnly.hosts, []);
    assert.deepEqual(afterAgOnly.workspaces, beforeAgOnly.workspaces);
    assert.deepEqual(afterAgOnly.revokedWorkspaces, beforeAgOnly.revokedWorkspaces);

    // Q4：冲突后正文漂移到 C，手工合并后原样重试返回 resolved，同 opId 改正文仍抛 OPERATION_CONFLICT
    await mkdir(path.join(dataRoot, "scopes", "alpha"), { recursive: true });
    await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "A", "utf8");
    const revA = createHash("sha256").update("A", "utf8").digest("hex");
    const cStore = createConflictStore({
      dataRoot,
      authorize: () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true }),
      verifyAdmin: () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true }),
    });
    const cand = await cStore.recordCandidate({
      scopeId: "alpha", operationId: "q4-cand", actor: "dsh",
      kind: "core", target: "core", base: "base", current: "A", proposed: "B",
      currentRevision: revA, reason: "concurrent",
    });
    await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "newer C", "utf8");
    const listed = await ctrl1.management.listConflicts(ownerCtx, { scopeId: "alpha" });
    const curRevC = listed.conflicts.find((x) => x.candidateId === cand.candidateId).currentRev;
    const resolvePayload = {
      scopeId: "alpha", candidateId: cand.candidateId, resolution: "manual-merge",
      expectedRev: curRevC, manualBody: "merged-CB", operationId: "q4-op-1",
    };
    const first = await ctrl1.management.resolveConflict(ownerCtx, resolvePayload);
    assert.equal(first.status, "resolved");
    const retry = await ctrl1.management.resolveConflict(ownerCtx, resolvePayload);
    assert.equal(retry.status, "resolved");
    await expectRejectCode(
      ctrl1.management.resolveConflict(ownerCtx, { ...resolvePayload, manualBody: "different" }),
      "OPERATION_CONFLICT",
    );
  } finally {
    await ctrl1.stop();
  }

  // Q3：建卡时授权写失败，彻底清理主文件 + .state/*.lastvalid.json + .ops + .tx-receipts；同 opId 重启后可原名重建
  let failOnce = true;
  const flakyStore = {
    ...bStore,
    setGrant: async (opts) => {
      if (failOnce && opts.personaId === "newcard") {
        failOnce = false;
        throw new Error("simulated grant failure");
      }
      return bStore.setGrant(opts);
    },
    mutateGrantsAtomic: async (opts) => {
      if (failOnce && Array.isArray(opts?.operations) && opts.operations.some((op) => op.personaId === "newcard")) {
        failOnce = false;
        throw new Error("simulated grant failure");
      }
      return bStore.mutateGrantsAtomic(opts);
    },
  };
  const createPayload = {
    name: "soul_update",
    args: { content: "newcard-body", expectedRevision: null, operationId: "q3-fixed-op" },
    createCard: "newcard",
  };
  const ctrlFail = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings(), bindingStore: flakyStore });
  await ctrlFail.start();
  try {
    await assert.rejects(ctrlFail.management.executeTool(ownerCtx, createPayload), /simulated grant failure/);
    const { readdir } = await import("node:fs/promises");
    const stateEntries = await readdir(path.join(dataRoot, "persona", ".state")).catch(() => []);
    assert.equal(stateEntries.includes("newcard.lastvalid.json"), false, "失败建卡不得残留 lastvalid 快照");
    assert.equal(await bStore.getGrant("newcard"), null);
  } finally {
    await ctrlFail.stop();
  }

  const ctrlRetry = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings() });
  await ctrlRetry.start();
  try {
    await ctrlRetry.management.executeTool(ownerCtx, createPayload);
    assert.equal(await readFile(path.join(dataRoot, "persona", "newcard.md"), "utf8"), "newcard-body");
    assert.deepEqual((await bStore.getGrant("newcard")).hosts, ["dsh"]);
  } finally {
    await ctrlRetry.stop();
  }
});

test("0.7 四轮复审回归（F1/F3b/F4b）：公开专题属性保真、向导不复活已禁宿主、无基准 reject-both 语义拒写", async (t) => {
  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-r4-dsh-"));
  t.after(async () => rm(roots, { recursive: true, force: true }));
  const dataRoot = path.join(roots, "data");
  const stateRoot = path.join(roots, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const ownerCtx = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-r4", header: { origin: "main" } } };
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");
  const { createShioriService } = await import("../../src/service/index.mjs");

  const ctrl = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, toolMode: "full", dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: true },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings() });
  await ctrl.start();
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "alpha.md"), "alpha-persona", "utf8");
  await writeFile(path.join(dataRoot, "persona", "personal.md"), "personal-persona", "utf8");
  const libId = await computeLibraryId(dataRoot);
  const bStore = createBindingStore({ libraryId: libId, dataRoot });
  const cStore = createConflictStore({
    dataRoot,
    authorize: () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true }),
    verifyAdmin: () => ({ allowed: true, trustedAdmin: true, isAdmin: true, admin: true }),
  });

  try {
    // 1) F3b + 首次建账补齐本地兄弟卡：grants.json 为空时首次仅共享 alpha，未提及的 personal 自动补齐仅 DSH 授权
    await ctrl.management.updateSharingAccess(ownerCtx, {
      action: "onboarding-share",
      personaIds: ["alpha"],
      hosts: ["dsh", "antigravity"],
    });
    assert.deepEqual((await bStore.getGrant("alpha")).hosts, ["antigravity", "dsh"]);
    assert.deepEqual((await bStore.getGrant("personal")).hosts, ["dsh"]);

    // 明确禁用 alpha 的 DSH 仅留 Antigravity 后，再跑共享向导不得静默恢复 DSH
    await bStore.setGrant({ personaId: "alpha", granted: true, hosts: ["antigravity"], workspaces: null });
    await ctrl.management.updateSharingAccess(ownerCtx, {
      action: "onboarding-share",
      personaIds: ["alpha"],
      hosts: ["dsh", "antigravity"],
    });
    assert.deepEqual((await bStore.getGrant("alpha")).hosts, ["antigravity"]);

    // 2) F1：公开专题经 service.mutate 写入与 DSH resolveConflict 写回后仍保留 visibility="public" 与 groupLocked
    const svc = await createShioriService({ root: dataRoot, activeScopeId: "alpha" });
    await svc.mutate({
      operationId: "r4-create-pub",
      changes: [{
        kind: "topic",
        key: "pub-doc",
        expectedRevision: null,
        text: "初始公开正文",
        topic: { title: "公开规范", summary: "公开说明", updated: "2026-12-26T00:00:00.000Z", visibility: "public", groupLocked: true },
      }],
    });
    const read1 = await svc.readTopic("pub-doc");
    assert.equal(read1.visibility, "public");
    assert.equal(read1.groupLocked, true);

    await svc.mutate({
      operationId: "r4-update-pub",
      changes: [{
        kind: "topic",
        key: "pub-doc",
        expectedRevision: read1.revision,
        text: "更新后的公开正文",
        topic: {},
      }],
    });
    const read2 = await svc.readTopic("pub-doc");
    assert.equal(read2.visibility, "public", "常规 mutate 不得丢失 visibility: public");
    assert.equal(read2.groupLocked, true, "常规 mutate 不得丢失 groupLocked");

    // DSH 冲突裁决回写也必须保留 visibility 与 groupLocked
    const rawTopic = await readFile(path.join(dataRoot, "scopes", "alpha", "topics", "pub-doc.md"));
    const rawRev = createHash("sha256").update(rawTopic).digest("hex");
    const pubCf = await cStore.recordCandidate({
      scopeId: "alpha", operationId: "r4-pub-cf", actor: "antigravity",
      kind: "topic", target: "topic:pub-doc",
      base: "初始公开正文", current: "更新后的公开正文", proposed: "裁决后的公开正文",
      currentRevision: rawRev, reason: "overlap",
    });
    const listedPub = await ctrl.management.listConflicts(ownerCtx, { scopeId: "alpha" });
    const cfItem = listedPub.conflicts.find((x) => x.candidateId === pubCf.candidateId);
    assert.equal(cfItem.canRejectBoth, true);
    const resolvedPub = await ctrl.management.resolveConflict(ownerCtx, {
      scopeId: "alpha", candidateId: pubCf.candidateId, resolution: "accept-proposed",
      expectedRev: cfItem.currentRev, operationId: "r4-resolve-pub",
    });
    assert.equal(resolvedPub.status, "resolved");
    const read3 = await svc.readTopic("pub-doc");
    assert.equal(read3.visibility, "public", "DSH 冲突裁决写回不得丢失 visibility: public");
    assert.equal(read3.groupLocked, true, "DSH 冲突裁决写回不得丢失 groupLocked");

    // 3) F4b：无基准（base: null）冲突在最新版本上投影 canRejectBoth=false，且 reject-both 抛 UNSUPPORTED 而非假报 stale
    await writeFile(path.join(dataRoot, "scopes", "alpha", "core.md"), "当前核心", "utf8");
    const coreRev = createHash("sha256").update("当前核心", "utf8").digest("hex");
    const noBaseCf = await cStore.recordCandidate({
      scopeId: "alpha", operationId: "r4-nobase-cf", actor: "antigravity",
      kind: "core", target: "core", base: null,
      current: "当前核心", proposed: "另一端新建核心",
      currentRevision: coreRev, reason: "missing-base",
    });
    const listedNoBase = await ctrl.management.listConflicts(ownerCtx, { scopeId: "alpha" });
    const nbItem = listedNoBase.conflicts.find((x) => x.candidateId === noBaseCf.candidateId);
    assert.equal(nbItem.canRejectBoth, false, "无基准冲突必须投影 canRejectBoth=false");
    assert.equal(nbItem.rejectBothResult, null);
    const err = await ctrl.management.resolveConflict(ownerCtx, {
      scopeId: "alpha", candidateId: noBaseCf.candidateId, resolution: "reject-both",
      expectedRev: nbItem.currentRev, operationId: "r4-reject-nobase",
    }).then(() => null, (e) => e);
    assert.ok(err, "无基准冲突选 reject-both 必须拒绝");
    assert.equal(err.code, "UNSUPPORTED", "必须返回语义错误 UNSUPPORTED 而非误导并发刷新");
    assert.match(err.message, /缺少共同基准|改用/);
  } finally {
    await ctrl.stop();
  }
});

test("0.7 五轮复审回归（G7）：目录与专题详情端到端透传 visibility，并与 indexVisibility 严格区分", async (t) => {
  const roots = await mkdtemp(path.join(tmpdir(), "shiori07-r5-g7-"));
  t.after(async () => rm(roots, { recursive: true, force: true }));
  const dataRoot = path.join(roots, "data");
  const stateRoot = path.join(roots, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const ownerCtx = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-r5-g7", header: { origin: "main" } } };
  const { createShioriService } = await import("../../src/service/index.mjs");
  const registeredTools = [];
  const bindingsWithCapture = () => ({
    registerSystemSection() { return true; },
    registerAssembleWaterfall() { return true; },
    registerPreStep() { return true; },
    subscribeSessionEvents() { return true; },
    async registerTool(def) { registeredTools.push(def); return true; },
    async loadCreateUserMessage() { return (x) => x; },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: [], registeredTools, waterfall: true, preStep: true, sessionEvents: true }; },
  });

  const ctrl = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, toolMode: "full", dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: true },
    semantic: { provider: "none" },
  }, { bindings: bindingsWithCapture });
  await ctrl.start();
  try {
    const svc = await createShioriService({ root: dataRoot, activeScopeId: "alpha" });
    await svc.mutate({
      operationId: "r5-g7-seed",
      changes: [
        {
          kind: "topic", key: "pub-note", expectedRevision: null, text: "公开正文内容",
          topic: { title: "公开笔记", summary: "公开说明", updated: "2026-12-26T00:00:00.000Z", visibility: "public", indexVisibility: "follow" },
        },
        {
          kind: "topic", key: "priv-note", expectedRevision: null, text: "私密正文内容",
          topic: { title: "私密笔记", summary: "私密说明", updated: "2026-12-26T00:00:00.000Z", visibility: "private", indexVisibility: "direct" },
        },
      ],
    });

    const dirView = await ctrl.management.getMemoryView(ownerCtx, { includeDirectory: true });
    const pubRow = dirView.directory.topics.find((x) => x.key === "pub-note");
    const privRow = dirView.directory.topics.find((x) => x.key === "priv-note");
    assert.equal(pubRow.visibility, "public", "目录必须透传公开专题 visibility=public");
    assert.equal(pubRow.indexVisibility, "follow", "visibility 与 indexVisibility 必须严格区分");
    assert.equal(privRow.visibility, "private", "目录必须透传私人专题 visibility=private");
    assert.equal(privRow.indexVisibility, "direct");

    const pubDetail = await ctrl.management.getMemoryView(ownerCtx, { topicKey: "pub-note" });
    const privDetail = await ctrl.management.getMemoryView(ownerCtx, { topicKey: "priv-note" });
    assert.equal(pubDetail.topic.visibility, "public", "详情接口必须透传 visibility=public");
    assert.equal(privDetail.topic.visibility, "private", "详情接口必须透传 visibility=private");

    const memRead = registeredTools.find((x) => x.name === "memory_read");
    const subExec = { agent: { session: { id: "sub-1", header: { origin: "subagent", delegationDepth: 1 } } } };
    const subPub = await memRead.execute({ topic: "pub-note" }, subExec);
    assert.ok(JSON.stringify(subPub).includes("公开正文内容"), "子代理应能读取公开专题");
    await assert.rejects(() => memRead.execute({ topic: "priv-note" }, subExec), "子代理不得读取私人专题");
  } finally {
    await ctrl.stop();
  }
});

test("0.7 六轮复审回归（H4）：纯本地库共享概览真实权限投影、首次单行开 AG 保留 DSH、首次单行关 DSH 保兄弟卡且已显式关 DSH 不复活", async (t) => {
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");
  const ownerCtx = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-r6-h4", header: { origin: "main" } } };

  // 场景 1：纯本地库（grants 为空）-> 概览投影 DSH 已共享 / AG 未共享；首次单行开 AG 保留原卡及兄弟卡的 DSH 权限
  const roots1 = await mkdtemp(path.join(tmpdir(), "shiori07-r6-h4-a-"));
  t.after(async () => rm(roots1, RM_OPTS));
  const dataRoot1 = path.join(roots1, "data");
  const stateRoot1 = path.join(roots1, "state");
  await mkdir(dataRoot1, { recursive: true });
  await mkdir(stateRoot1, { recursive: true });

  const tools1 = [];
  const bindings1 = () => ({
    registerSystemSection() { return true; },
    registerAssembleWaterfall() { return true; },
    registerPreStep() { return true; },
    subscribeSessionEvents() { return true; },
    async registerTool(def) { tools1.push(def); return true; },
    async loadCreateUserMessage() { return (x) => x; },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: [], registeredTools: tools1, waterfall: true, preStep: true, sessionEvents: true }; },
  });

  const ctrl1 = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, toolMode: "full", dataRoot: dataRoot1, stateRoot: stateRoot1,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: bindings1 });
  await ctrl1.start();
  try {
    await ctrl1.management.executeTool(ownerCtx, {
      name: "soul_update", args: { content: "alpha-local-body", expectedRevision: null },
    });
    await mkdir(path.join(dataRoot1, "persona"), { recursive: true });
    await writeFile(path.join(dataRoot1, "persona", "beta.md"), "beta-local-body", "utf8");

    const bStore1 = createBindingStore({ libraryId: await computeLibraryId(dataRoot1), dataRoot: dataRoot1 });
    assert.equal(await bStore1.getGrant("alpha"), null);
    assert.equal(await bStore1.getGrant("beta"), null);

    const overview0 = await ctrl1.management.getSharingOverview(ownerCtx, {});
    assert.equal(overview0.authGen, 0);
    const alpha0 = overview0.personas.find((x) => x.personaId === "alpha");
    const beta0 = overview0.personas.find((x) => x.personaId === "beta");
    assert.ok(alpha0 && beta0);
    assert.equal(alpha0.explicitGrant, false);
    assert.equal(alpha0.dsh.granted, true, "纯本地库 DSH 应投影为已共享");
    assert.equal(alpha0.dsh.status, "已共享");
    assert.equal(alpha0.antigravity.granted, false, "纯本地库 AG 应投影为未共享");
    assert.equal(alpha0.antigravity.status, "未共享");
    assert.equal(beta0.dsh.granted, true);
    assert.equal(beta0.antigravity.granted, false);

    // 首次单行开启 alpha 的 AG -> alpha 应同时拥有 dsh 和 antigravity，beta 保留 dsh
    const toggled = await ctrl1.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["antigravity"],
    });
    assert.equal(toggled.ok, true);
    const alphaGrant = await bStore1.getGrant("alpha");
    const betaGrant = await bStore1.getGrant("beta");
    assert.deepEqual([...alphaGrant.hosts].sort(), ["antigravity", "dsh"]);
    assert.deepEqual(betaGrant.hosts, ["dsh"]);

    const soulRead = tools1.find((x) => x.name === "soul_read");
    const readRes = await soulRead.execute({}, { agent: { session: { id: "fresh-dsh", header: { origin: "main" } } } });
    assert.equal(readRes.content, "alpha-local-body", "首次单行开 AG 后新 DSH 会话仍可读原卡");

    // 守住 F3b：显式撤销 alpha 的 DSH 后，再次 toggle-grant 开 AG 或重跑向导不得复活 DSH
    await ctrl1.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: false, hosts: ["dsh"],
    });
    assert.deepEqual((await bStore1.getGrant("alpha")).hosts, ["antigravity"]);
    await ctrl1.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["antigravity"],
    });
    assert.deepEqual((await bStore1.getGrant("alpha")).hosts, ["antigravity"], "已显式关 DSH 后不得因 toggle-grant 复活");
    await ctrl1.management.updateSharingAccess(ownerCtx, {
      action: "onboarding-share", personaIds: ["alpha"], hosts: ["dsh", "antigravity"],
    });
    assert.deepEqual((await bStore1.getGrant("alpha")).hosts, ["antigravity"], "已显式关 DSH 后不得因向导复活");
  } finally {
    await ctrl1.stop();
  }

  // 场景 2：纯本地库首次单行关闭 alpha 的 DSH -> 仅关闭 alpha，兄弟卡 beta 仍保留 DSH
  const roots2 = await mkdtemp(path.join(tmpdir(), "shiori07-r6-h4-b-"));
  t.after(async () => rm(roots2, RM_OPTS));
  const dataRoot2 = path.join(roots2, "data");
  const stateRoot2 = path.join(roots2, "state");
  await mkdir(dataRoot2, { recursive: true });
  await mkdir(stateRoot2, { recursive: true });

  const ctrl2 = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, toolMode: "full", dataRoot: dataRoot2, stateRoot: stateRoot2,
    ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
    forgetting: { enabled: false }, organize: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings() });
  await ctrl2.start();
  try {
    await mkdir(path.join(dataRoot2, "persona"), { recursive: true });
    await writeFile(path.join(dataRoot2, "persona", "alpha.md"), "alpha-2", "utf8");
    await writeFile(path.join(dataRoot2, "persona", "beta.md"), "beta-2", "utf8");
    const bStore2 = createBindingStore({ libraryId: await computeLibraryId(dataRoot2), dataRoot: dataRoot2 });
    await ctrl2.management.updateSharingAccess(ownerCtx, {
      action: "toggle-grant", personaId: "alpha", granted: false, hosts: ["dsh"],
    });
    const a2 = await bStore2.getGrant("alpha");
    const b2 = await bStore2.getGrant("beta");
    assert.equal(a2.granted, false);
    assert.deepEqual(a2.hosts, []);
    assert.equal(b2.granted, true);
    assert.deepEqual(b2.hosts, ["dsh"], "关闭单卡 DSH 时兄弟本地卡必须保留 DSH 权限");
  } finally {
    await ctrl2.stop();
  }
});

test("0.7 七轮复审回归（J2/J3 · DSH 与 AG 双向并发及写入中断重试）：单锁原子授权不覆盖撤权、故障零半成品", async (t) => {
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");
  const { createAppBackend } = await import("../../antigravity/app-backend.mjs");
  const ownerCtx = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-r7-j23", header: { origin: "main" } } };

  async function makeLocalPair(tag) {
    const base = await mkdtemp(path.join(tmpdir(), `shiori07-r7-${tag}-`));
    t.after(async () => rm(base, RM_OPTS));
    const dataRoot = path.join(base, "local");
    const stateRoot = path.join(base, "dsh-state");
    await mkdir(dataRoot, { recursive: true });
    await mkdir(stateRoot, { recursive: true });
    const seedCtrl = await createShioriPluginController(controllerCtx(), {
      mode: "active", allowActive: true, toolMode: "full", dataRoot, stateRoot,
      ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
      forgetting: { enabled: false }, organize: { enabled: false },
      semantic: { provider: "none" },
    }, { bindings: controllerBindings() });
    await seedCtrl.start();
    try {
      await seedCtrl.management.executeTool(ownerCtx, { name: "soul_update", args: { content: "local-A", expectedRevision: null } });
      await seedCtrl.management.executeTool(ownerCtx, { name: "soul_update", args: { content: "local-B", expectedRevision: null }, createCard: "beta" });
    } finally {
      await seedCtrl.stop();
    }
    const libraryId = await computeLibraryId(dataRoot);
    const bs = createBindingStore({ dataRoot, libraryId });
    assert.deepEqual(Object.keys(await bs.listGrants()), []);
    return { base, dataRoot, libraryId, bs };
  }

  async function readBetaViaFreshDsh(pair) {
    const tools = [];
    const bindings = () => ({
      registerSystemSection() { return true; },
      registerAssembleWaterfall() { return true; },
      registerPreStep() { return true; },
      subscribeSessionEvents() { return true; },
      async registerTool(def) { tools.push(def); return true; },
      async loadCreateUserMessage() { return (x) => x; },
      disposeAll() { return { disposed: true, errors: [] }; },
      get diagnostics() { return { registeredSections: [], registeredTools: tools, waterfall: true, preStep: true, sessionEvents: true }; },
    });
    const stateRoot = path.join(pair.base, `read-state-${Math.random().toString(36).slice(2, 7)}`);
    await mkdir(stateRoot, { recursive: true });
    const ctrl = await createShioriPluginController(controllerCtx(), {
      mode: "active", allowActive: true, toolMode: "full", dataRoot: pair.dataRoot, stateRoot,
      ownerId: "local", defaultPersona: "beta", l2: { enabled: false },
      forgetting: { enabled: false }, organize: { enabled: false },
      semantic: { provider: "none" },
    }, { bindings });
    await ctrl.start();
    try {
      const soulRead = tools.find((x) => x.name === "soul_read");
      return await soulRead.execute({}, { agent: { session: { id: "fresh-read", header: { origin: "main" } } } })
        .catch((err) => ({ code: err.code, reason: err.details?.reason }));
    } finally {
      await ctrl.stop();
    }
  }

  // J2-a（单卡 toggle-grant）与 J2-b（批量 onboarding-share）：DSH 准备调用 mutateGrantsAtomic 前插入 AG 完成 beta 撤权
  for (const mode of ["toggle-grant", "onboarding-share"]) {
    const pair = await makeLocalPair(`j2-${mode}`);
    const ag = createAppBackend({
      env: {
        PLUGIN_DATA: pair.base,
        SHIORI_DATA_ROOT: pair.dataRoot,
        SHIORI_WRITE_MODE: "controlled",
        SHIORI_AG_CONFIG: path.join(pair.base, "ag.json"),
        SHIORI_AG_STATE_DIR: path.join(pair.base, "ag-state"),
      },
    }).handleAction;
    const snap = await ag("getSnapshot", {});
    let intervened = false;
    let betaAfterAg = null;
    const hookedStore = {
      ...pair.bs,
      async mutateGrantsAtomic(opts) {
        if (!intervened) {
          intervened = true;
          const r = await ag("updateSharing", {
            action: "toggle-grant", personaId: "beta", host: "dsh", granted: false, expectedLibraryId: snap.libraryId,
          });
          assert.equal(r.ok, true);
          betaAfterAg = await pair.bs.getGrant("beta");
        }
        return pair.bs.mutateGrantsAtomic(opts);
      },
    };
    const ctrl = await createShioriPluginController(controllerCtx(), {
      mode: "active", allowActive: true, toolMode: "full",
      dataRoot: pair.dataRoot, stateRoot: path.join(pair.base, "dsh-j2"),
      ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
      forgetting: { enabled: false }, organize: { enabled: false },
      semantic: { provider: "none" },
    }, { bindings: controllerBindings(), bindingStore: hookedStore });
    await ctrl.start();
    try {
      if (mode === "toggle-grant") {
        await ctrl.management.updateSharingAccess(ownerCtx, {
          action: "toggle-grant", personaId: "alpha", hosts: ["antigravity"], granted: true,
        });
      } else {
        await ctrl.management.updateSharingAccess(ownerCtx, {
          action: "onboarding-share", personaIds: ["alpha"], hosts: ["dsh", "antigravity"],
        });
      }
    } finally {
      await ctrl.stop();
    }

    assert.equal(intervened, true, `${mode}: 必须命中 mutateGrantsAtomic 并发交错点`);
    assert.equal(betaAfterAg.granted, false);
    const betaAfterDsh = await pair.bs.getGrant("beta");
    const alphaAfterDsh = await pair.bs.getGrant("alpha");
    assert.equal(betaAfterDsh.granted, false, `${mode}: DSH 共享 alpha 不得覆盖 AG 对 beta 的撤权`);
    assert.deepEqual(betaAfterDsh.hosts, []);
    assert.equal(betaAfterDsh.epoch, betaAfterAg.epoch);
    assert.deepEqual(alphaAfterDsh.hosts, ["antigravity", "dsh"]);
    const freshBeta = await readBetaViaFreshDsh(pair);
    assert.equal(freshBeta.code, "UNAUTHORIZED", `${mode}: 重启 DSH 后读 beta 必须被拒绝`);
  }

  // J2-c：反向顺序（DSH 先共享 alpha，AG 后撤销 beta）+ 真实无钩子双端 Promise.all 并发
  {
    const pair = await makeLocalPair("j2-parallel");
    const ag = createAppBackend({
      env: {
        PLUGIN_DATA: pair.base,
        SHIORI_DATA_ROOT: pair.dataRoot,
        SHIORI_WRITE_MODE: "controlled",
        SHIORI_AG_CONFIG: path.join(pair.base, "ag.json"),
        SHIORI_AG_STATE_DIR: path.join(pair.base, "ag-state"),
      },
    }).handleAction;
    const snap = await ag("getSnapshot", {});
    const ctrl = await createShioriPluginController(controllerCtx(), {
      mode: "active", allowActive: true, toolMode: "full",
      dataRoot: pair.dataRoot, stateRoot: path.join(pair.base, "dsh-par"),
      ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
      forgetting: { enabled: false }, organize: { enabled: false },
      semantic: { provider: "none" },
    }, { bindings: controllerBindings() });
    await ctrl.start();
    try {
      await Promise.all([
        ctrl.management.updateSharingAccess(ownerCtx, {
          action: "toggle-grant", personaId: "alpha", hosts: ["antigravity"], granted: true,
        }),
        ag("updateSharing", {
          action: "toggle-grant", personaId: "beta", host: "dsh", granted: false, expectedLibraryId: snap.libraryId,
        }),
      ]);
    } finally {
      await ctrl.stop();
    }
    assert.deepEqual((await pair.bs.getGrant("alpha")).hosts, ["antigravity", "dsh"]);
    assert.equal((await pair.bs.getGrant("beta")).granted, false);
    assert.deepEqual((await pair.bs.getGrant("beta")).hosts, []);
    assert.equal((await readBetaViaFreshDsh(pair)).code, "UNAUTHORIZED");
  }

  // J3：DSH 首次共享（单卡 toggle-grant 与批量 onboarding-share）写入失败 -> 零半成品 -> 重试成功且 beta 仍可读 local-B
  for (const mode of ["toggle-grant", "onboarding-share"]) {
    const pair = await makeLocalPair(`j3-${mode}`);
    assert.equal((await readBetaViaFreshDsh(pair)).content, "local-B");
    let failedOnce = false;
    const flakyStore = {
      ...pair.bs,
      async mutateGrantsAtomic(opts) {
        if (!failedOnce) {
          failedOnce = true;
          throw new Error("simulated atomic disk failure");
        }
        return pair.bs.mutateGrantsAtomic(opts);
      },
    };
    const ctrl = await createShioriPluginController(controllerCtx(), {
      mode: "active", allowActive: true, toolMode: "full",
      dataRoot: pair.dataRoot, stateRoot: path.join(pair.base, "dsh-j3"),
      ownerId: "local", defaultPersona: "alpha", l2: { enabled: false },
      forgetting: { enabled: false }, organize: { enabled: false },
      semantic: { provider: "none" },
    }, { bindings: controllerBindings(), bindingStore: flakyStore });
    await ctrl.start();
    try {
      const payload = mode === "toggle-grant"
        ? { action: "toggle-grant", personaId: "alpha", hosts: ["antigravity"], granted: true }
        : { action: "onboarding-share", personaIds: ["alpha"], hosts: ["dsh", "antigravity"] };
      await assert.rejects(() => ctrl.management.updateSharingAccess(ownerCtx, payload));
      assert.equal(failedOnce, true);
      assert.deepEqual(Object.keys(await pair.bs.listGrants()), [], `${mode}: 写入失败后 grants.json 必须保持空表（零半成品）`);

      // 重试必须完整写入 alpha 与 beta
      const retried = await ctrl.management.updateSharingAccess(ownerCtx, payload);
      assert.equal(retried.ok, true);
    } finally {
      await ctrl.stop();
    }

    assert.deepEqual((await pair.bs.getGrant("alpha")).hosts, ["antigravity", "dsh"]);
    assert.deepEqual((await pair.bs.getGrant("beta")).hosts, ["dsh"]);
    assert.equal((await readBetaViaFreshDsh(pair)).content, "local-B", `${mode}: 重试后重启 DSH 读 beta 必须返回 local-B`);
  }
});

test("Track B 回归（A-BUG-3 / A4.4a/b/c）：默认生产 DSH 模式撤权阻断管理面 RPC、resolveCard 跨卡鉴权与 getPanelContext 实时复核", async (t) => {
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-abug3-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const ctrl = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, toolMode: "full", dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha",
    organize: { enabled: true }, forgetting: { enabled: true }, l2: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings() });
  await ctrl.start();
  const owner = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-a44", header: { origin: "main" } } };

  try {
    // 准备两张带私密正文的人设卡 alpha / beta 与一篇专题
    await ctrl.management.executeTool(owner, { name: "soul_update", args: { content: "ALPHA-PRIVATE-SECRET", expectedRevision: null } });
    await ctrl.management.executeTool(owner, { name: "topic_create", args: { topic: "alpha-t1", title: "甲专题", summary: "甲摘要" } });
    await ctrl.management.executeTool(owner, { name: "soul_update", args: { content: "BETA-PRIVATE-SECRET", expectedRevision: null }, createCard: "beta" });

    // A-BUG-8：directoryForPanel 返回的 topics 每项包含 version: t.revision（且不暴露 raw revision/body）
    const viewWithDir = await ctrl.management.getMemoryView(owner, { includeDirectory: true });
    assert.equal(viewWithDir.directory.topics.length, 1);
    assert.equal(typeof viewWithDir.directory.topics[0].version, "string");
    assert.ok(viewWithDir.directory.topics[0].version.length > 0);
    assert.equal("revision" in viewWithDir.directory.topics[0], false);
    assert.equal("body" in viewWithDir.directory.topics[0], false);

    // 启用共享（alpha 与 beta 均授权 dsh + antigravity）
    const libId = await computeLibraryId(dataRoot);
    const bStore = createBindingStore({ libraryId: libId, dataRoot });
    await bStore.setGrant({ personaId: "alpha", granted: true, hosts: ["dsh", "antigravity"], workspaces: null, actorId: "admin" });
    await bStore.setGrant({ personaId: "beta", granted: true, hosts: ["dsh", "antigravity"], workspaces: null, actorId: "admin" });

    // 撤权前获取 betaRef 与一个待执行的 group-adjustment 计划
    const stBefore = await ctrl.management.getStatus(owner, {});
    const betaRef = stBefore.diagnostics.cards.find((c) => c.name === "beta")?.ref;
    assert.ok(betaRef, "应能获取 beta 的 cardRef");
    const betaViewBefore = await ctrl.management.getMemoryView(owner, { cardRef: betaRef });
    assert.equal(betaViewBefore.l0.text, "BETA-PRIVATE-SECRET");
    const prePlan = await ctrl.management.previewPlan(owner, {
      kind: "group-adjustment", action: "create-group", title: "测试组", summary: "测试简介",
    });
    assert.equal(prePlan.executable, true);

    // 1) A4.4c：仅撤销 beta（alpha 仍有效），跨卡 cardRef 访问 beta 必须立即拒绝 UNAUTHORIZED
    await bStore.revokeGrant({ personaId: "beta", host: "dsh", actorId: "admin" });
    await assert.rejects(
      () => ctrl.management.getMemoryView(owner, { cardRef: betaRef }),
      (e) => e.code === "UNAUTHORIZED",
      "已撤权 beta 不得经 getMemoryView(cardRef) 泄露私密正文",
    );
    await assert.rejects(
      () => ctrl.management.getGraph(owner, { cardRef: betaRef }),
      (e) => e.code === "UNAUTHORIZED",
      "已撤权 beta 不得经 getGraph(cardRef) 读取",
    );
    await assert.rejects(
      () => ctrl.management.executeTool(owner, {
        name: "soul_update",
        args: { content: "tamper-beta", expectedRevision: betaViewBefore.l0.revision },
        cardRef: betaRef,
      }),
      (e) => e.code === "UNAUTHORIZED",
      "已撤权 beta 不得经 executeTool(cardRef) 写入",
    );
    const betaPanelCtx = await ctrl.management.getPanelContext(owner, { entry: "dsh-admin", personaId: "beta" });
    assert.equal(betaPanelCtx.allowed, false);
    assert.equal(betaPanelCtx.code, "ACCESS_REVOKED");
    assert.equal(betaPanelCtx.trustedAdmin, false);
    assert.equal(betaPanelCtx.publicOnly, true);

    // 2) A4.4a/b/c：撤销当前会话绑定卡 alpha 的 DSH 授权 → 全部数据管理面 RPC 与 getPanelContext 立即阻断
    await bStore.revokeGrant({ personaId: "alpha", actorId: "admin" });
    const alphaPanelCtx = await ctrl.management.getPanelContext(owner, { entry: "dsh-admin" });
    assert.equal(alphaPanelCtx.allowed, false);
    assert.equal(alphaPanelCtx.code, "ACCESS_REVOKED");
    assert.equal(alphaPanelCtx.trustedAdmin, false);
    assert.equal(alphaPanelCtx.publicOnly, true);
    assert.equal(alphaPanelCtx.authGen, null);

    await assert.rejects(() => ctrl.management.getStatus(owner, {}), (e) => e.code === "UNAUTHORIZED");
    await assert.rejects(() => ctrl.management.getMemoryView(owner, {}), (e) => e.code === "UNAUTHORIZED");
    await assert.rejects(() => ctrl.management.getGraph(owner, {}), (e) => e.code === "UNAUTHORIZED");
    await assert.rejects(() => ctrl.management.getTimeline(owner, {}), (e) => e.code === "UNAUTHORIZED");
    await assert.rejects(
      () => ctrl.management.previewPlan(owner, {
        kind: "group-adjustment", action: "create-group", title: "撤权后建组", summary: "应拒绝",
      }),
      (e) => e.code === "UNAUTHORIZED",
      "A4.4b：撤权后 previewPlan 必须拒绝 UNAUTHORIZED",
    );
    await assert.rejects(
      () => ctrl.management.executePlan(owner, {
        planId: prePlan.planId, planDigest: prePlan.planDigest, operationId: "op-after-revoke", confirmed: true,
      }),
      (e) => e.code === "UNAUTHORIZED",
      "A4.4b：撤权后 executePlan（含撤权前已预览计划）必须拒绝 UNAUTHORIZED",
    );
    await expectRejectCode(ctrl.management.getRecallDiagnostics(owner, {}), "ACCESS_REVOKED");

    // 本机 DSH owner 仍可通过管理面重新恢复 alpha 授权，恢复后读写立即可达
    await ctrl.management.updateSharingAccess(owner, {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["dsh"],
    });
    const recoveredCtx = await ctrl.management.getPanelContext(owner, { entry: "dsh-admin" });
    assert.equal(recoveredCtx.allowed, true);
    assert.equal(recoveredCtx.trustedAdmin, true);
    assert.equal(recoveredCtx.publicOnly, false);
    const recoveredView = await ctrl.management.getMemoryView(owner, {});
    assert.equal(recoveredView.l0.text, "ALPHA-PRIVATE-SECRET");
  } finally {
    await ctrl.stop();
  }
});

test("Track B 回归（C-BUG-02/03/05/10 · C1.1c / C1.2a / C1.2b / 只读零落盘）：局部工作区白名单、清工作区保 DSH、建卡 TOCTOU 与恢复挂起零写租约", async (t) => {
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");
  const { stat } = await import("node:fs/promises");
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-trackb-c-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  const wsA = path.join(base, "ws-a");
  const wsASub = path.join(wsA, "sub");
  const wsB = path.join(base, "ws-b");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await mkdir(wsASub, { recursive: true });
  await mkdir(wsB, { recursive: true });

  const owner = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-trackb-c", header: { origin: "main" } } };

  // 1) C1.1c (C-BUG-05)：纯本地库 createCard 写盘期间 AG 首次共享写入 grants.json，锁内重读必须给新卡补写仅 DSH 授权
  const ctrlRace = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, toolMode: "full", dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha",
    forgetting: { enabled: true, autoMode: "suggest" }, l2: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings() });
  await ctrlRace.start();
  await ctrlRace.management.executeTool(owner, { name: "soul_update", args: { content: "alpha-body", expectedRevision: null } });
  await ctrlRace.stop();

  const libId = await computeLibraryId(dataRoot);
  const bStore = createBindingStore({ libraryId: libId, dataRoot });
  assert.deepEqual(await bStore.listGrants(), {});

  // 拦截 mutateGrantsAtomic：在 createCard 写完 persona/gamma.md 后、进入原子授权前模拟 AG 抢先完成首次共享
  let agIntervened = false;
  const raceStore = {
    ...bStore,
    async mutateGrantsAtomic(opts) {
      if (!agIntervened && Array.isArray(opts?.operations) && opts.operations.some((op) => op.personaId === "gamma")) {
        agIntervened = true;
        await bStore.setGrant({ personaId: "alpha", granted: true, hosts: ["antigravity", "dsh"], workspaces: null, actorId: "ag-first-share" });
      }
      return bStore.mutateGrantsAtomic(opts);
    },
  };

  const ctrl = await createShioriPluginController(controllerCtx(), {
    mode: "active", allowActive: true, toolMode: "full", dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha",
    forgetting: { enabled: true, autoMode: "suggest" }, l2: { enabled: false },
    semantic: { provider: "none" },
  }, { bindings: controllerBindings(), bindingStore: raceStore });
  await ctrl.start();
  try {
    await ctrl.management.executeTool(owner, {
      name: "soul_update", args: { content: "gamma-body", expectedRevision: null }, createCard: "gamma",
    });
    assert.equal(agIntervened, true, "必须命中 createCard 写盘后的并发窗口");
    const gammaGrant = await bStore.getGrant("gamma");
    assert.ok(gammaGrant, "C1.1c：竞态发生后新卡 gamma 必须获得授权条目");
    assert.equal(gammaGrant.granted, true);
    assert.deepEqual(gammaGrant.hosts, ["dsh"], "新卡默认仅授权 DSH，不自动暴露给 AG");
    assert.equal(gammaGrant.workspaces, null);

    // 2) C1.2a (C-BUG-02)：alpha 当前 workspaces===null，通过 toggle-grant 传入显式工作区白名单必须收窄且保留 dsh
    await ctrl.management.updateSharingAccess(owner, {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["antigravity"], workspaces: [wsA],
    });
    const afterC12a = await bStore.getGrant("alpha");
    assert.deepEqual(afterC12a.hosts, ["antigravity", "dsh"]);
    assert.deepEqual(afterC12a.workspaces, [normalizeWorkspacePath(wsA)], "C1.2a：workspaces 必须收窄为 [wsA]，不得被吞掉成 null");

    // 3) C1.2b (C-BUG-03)：通过 toggle-grant 传入 workspaces:null + hosts:["antigravity"] 清除工作区限制，绝不误删 dsh
    await bStore.revokeGrant({ personaId: "alpha", workspacePath: wsASub, actorId: "admin" });
    await ctrl.management.updateSharingAccess(owner, {
      action: "toggle-grant", personaId: "alpha", granted: true, hosts: ["antigravity"], workspaces: null,
    });
    const afterC12b = await bStore.getGrant("alpha");
    assert.equal(afterC12b.workspaces, null, "C1.2b：workspaces 应清除为 null");
    assert.deepEqual(afterC12b.revokedWorkspaces, [], "C1.2b：清除工作区限制后 revokedWorkspaces 应清空");
    assert.deepEqual(afterC12b.hosts, ["antigravity", "dsh"], "C1.2b：清除工作区限制时严禁误删原有 dsh 宿主");

    // 4) C-BUG-10：恢复挂起态（.shiori-tx/recovery-pending）下 auto 评估/执行绝不向 dataRoot 写 .shiori-bg-leases/state.json
    const leaseStatePath = path.join(dataRoot, ".shiori-bg-leases", "state.json");
    await rm(path.join(dataRoot, ".shiori-bg-leases"), RM_OPTS);
    await writeFile(path.join(dataRoot, ".shiori-tx", "recovery-pending"), "pending\n", "utf8");

    const evalRes = await ctrl.management.runAutoEvaluation(owner, {});
    assert.equal(evalRes.scope, "alpha");
    await assert.rejects(
      () => ctrl.management.applyAutoChanges(owner, { operationId: "op-readonly-auto" }),
      (e) => e.code === "WRITE_COORDINATION_UNAVAILABLE",
    );
    await assert.rejects(
      () => stat(leaseStatePath),
      (e) => e.code === "ENOENT",
      "C-BUG-10：恢复挂起态严禁在 dataRoot 写入 .shiori-bg-leases/state.json",
    );
  } finally {
    await ctrl.stop();
  }
});

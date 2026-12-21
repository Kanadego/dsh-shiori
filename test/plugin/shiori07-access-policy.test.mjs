// Shiori 0.7-02 (T05/T06) · 访问策略矩阵、撤权代次、重授新请求与管理端非自证校验测试
//
// 覆盖：
// - 撤权立即阻断私人访问与追加注入，不自动换卡；
// - 队列提交前复核 expectedEpoch，断点重启与重授后旧代次永不复活，新授权按新代次放行；
// - 公开 Topic 允许/拒绝矩阵（默认非公开，仅明确 public 的 Topic 对子代理/未知角色只读放行）；
// - 子代理禁注入、禁私有读、禁所有写入/裁决/管理，伪造 rootSessionId 不能继承权限；
// - 管理端身份不能由调用参数（isAdmin/role/principal/克隆能力对象）自证；
// - request/ctx 夹带危险身份字段绝不能越权。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  createBindingAdmin,
  createBindingPolicy,
  createHostAdminAuthority,
} from "../../src/host/binding.mjs";
import { createBindingStore } from "../../src/storage/binding-store.mjs";
import { ACTIONS, RESOURCE_KINDS } from "../../src/host/access-policy.mjs";

const RM_OPTS = { recursive: true, force: true, maxRetries: 8, retryDelay: 50 };

function baseCtx(overrides = {}) {
  return {
    libraryId: "lib-policy-01",
    host: "antigravity",
    storeId: "store-main",
    sessionId: "main-sess-1",
    rootSessionId: null,
    role: "main",
    workspace: { kind: "single", path: overrides._wsPath ?? "D:/fake/ws" },
    event: "session-start",
    turnId: "turn-1",
    ...overrides,
  };
}

async function setupPolicyEnv(t) {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-policy-test-"));
  t.after(() => rm(base, RM_OPTS));
  const wsA = path.join(base, "ws-a");
  const wsB = path.join(base, "ws-b");
  const bindingRoot = path.join(base, "binding-root");

  const authority = createHostAdminAuthority({ label: "panel-owner" });
  const adminCap = authority.issue("panel-owner");
  const store = createBindingStore({ libraryId: "lib-policy-01", bindingRoot });
  const policy = createBindingPolicy({ store });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });

  await admin.grant(adminCap, { personaId: "jia" });
  await admin.grant(adminCap, { personaId: "yi" });
  await admin.setWorkspaceDefault(adminCap, { host: "antigravity", workspacePath: wsA, personaId: "jia" });
  await admin.setWorkspaceDefault(adminCap, { host: "dsh", workspacePath: wsA, personaId: "jia" });

  return { base, wsA, wsB, bindingRoot, authority, adminCap, store, policy, admin };
}

test("T06：撤权立即阻断私人操作与追加注入、不自动换卡；断点重启与重授不复活旧代次，新请求按新代次放行", async (t) => {
  const { wsA, bindingRoot, adminCap, policy, admin } = await setupPolicyEnv(t);
  const mainCtx = baseCtx({ workspace: { kind: "single", path: wsA } });

  const bound = await policy.bind(mainCtx);
  assert.equal(bound.allowed, true);
  assert.deepEqual(bound.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  // 首查后捕获代次，加入队列待写入。
  const preRead = await policy.authorize(mainCtx, {
    action: "read",
    resource: { kind: "topic", key: "restricted-x", visibility: "private" },
  });
  assert.equal(preRead.allowed, true);
  const queuedEpoch = preRead.binding.epoch;
  assert.equal(queuedEpoch, 1);

  // 管理员撤权 jia（epoch: 1 -> 2）。
  const revoked = await admin.revoke(adminCap, { personaId: "jia" });
  assert.equal(revoked.granted, false);
  assert.equal(revoked.epoch, 2);

  // 撤权后立即阻断私人读写、注入、检索、裁决，且绝不自动换卡到 yi。
  for (const [action, kind] of [
    ["read", "persona"],
    ["read", "core"],
    ["read", "topic"],
    ["search", "spark"],
    ["inject", "persona"],
    ["inject", "core"],
    ["inject", "spark"],
    ["write", "topic"],
    ["resolve", "candidate"],
  ]) {
    const res = await policy.authorize({ ...mainCtx, event: "turn", turnId: "turn-2" }, {
      action,
      resource: { kind, key: "k1", visibility: "private" },
    });
    assert.equal(res.allowed, false, `revoked must deny ${action}:${kind}`);
    assert.equal(res.binding, null);
  }
  // 排队中的写入提交前复核也必须被阻断。
  const queuedWhileRevoked = await policy.authorize(mainCtx, {
    action: "write",
    resource: { kind: "topic", key: "restricted-x", visibility: "private" },
    expectedEpoch: queuedEpoch,
  });
  assert.equal(queuedWhileRevoked.allowed, false);
  assert.equal(queuedWhileRevoked.binding, null);

  // 管理员重授 jia（epoch: 2 -> 3），并模拟断点重启（全新 store + policy 实例）。
  const regranted = await admin.grant(adminCap, { personaId: "jia" });
  assert.equal(regranted.granted, true);
  assert.equal(regranted.epoch, 3);

  const restartedStore = createBindingStore({ libraryId: "lib-policy-01", bindingRoot });
  const restartedPolicy = createBindingPolicy({ store: restartedStore });

  // 重启后重放旧代次（expectedEpoch=1）的队列写入：绝不能复活！
  const replayOldQueue = await restartedPolicy.authorize(mainCtx, {
    action: "write",
    resource: { kind: "topic", key: "restricted-x", visibility: "private" },
    expectedEpoch: queuedEpoch,
  });
  assert.equal(replayOldQueue.allowed, false);
  assert.equal(replayOldQueue.reason, "epoch-mismatch");
  assert.equal(replayOldQueue.binding, null);

  // 重授后的新请求（不带旧代次，或带当前新代次 3）：按当前代次放行！
  const freshRead = await restartedPolicy.authorize({ ...mainCtx, event: "turn", turnId: "turn-3" }, {
    action: "read",
    resource: { kind: "topic", key: "restricted-x", visibility: "private" },
    expectedEpoch: null,
  });
  assert.equal(freshRead.allowed, true);
  assert.deepEqual(freshRead.binding, { scopeId: "jia", personaId: "jia", epoch: 3 });

  const freshWrite = await restartedPolicy.authorize({ ...mainCtx, event: "turn", turnId: "turn-3" }, {
    action: "write",
    resource: { kind: "topic", key: "restricted-x", visibility: "private" },
    expectedEpoch: freshRead.binding.epoch,
  });
  assert.equal(freshWrite.allowed, true);
  assert.deepEqual(freshWrite.binding, { scopeId: "jia", personaId: "jia", epoch: 3 });
});

test("T05 & 公开 Topic 允许/拒绝矩阵（默认非公开，子代理与未知角色严格受限，伪造 rootSessionId 无效）", async (t) => {
  const { wsA, wsB, policy } = await setupPolicyEnv(t);
  const mainCtx = baseCtx({ workspace: { kind: "single", path: wsA } });
  await policy.bind(mainCtx);

  // 子代理即使带着主会话的 rootSessionId，也不能继承任何私有权限或触发注入/写入。
  const subCtx = baseCtx({
    sessionId: "sub-sess-1",
    rootSessionId: "main-sess-1",
    role: "subagent",
    workspace: { kind: "single", path: wsA },
    event: "tool",
  });
  const unknownCtx = baseCtx({
    sessionId: "unk-sess-1",
    rootSessionId: "main-sess-1",
    role: "unknown",
    workspace: { kind: "single", path: wsA },
    event: "tool",
  });
  const unauthProjectCtx = baseCtx({
    sessionId: "main-unauth-ws",
    role: "main",
    workspace: { kind: "single", path: wsB },
    event: "session-start",
  });

  // 1) 完整动作 x 资源矩阵（子代理与未知角色）：
  //    只有 action ∈ {read, search} 且 resource.kind === "topic" 且 visibility === "public" 允许（且不带私人绑定）。
  for (const ctx of [subCtx, unknownCtx, unauthProjectCtx]) {
    for (const action of ACTIONS) {
      for (const kind of RESOURCE_KINDS) {
        for (const visibility of ["public", "private", undefined, null, "shared"]) {
          const res = await policy.authorize(ctx, {
            action,
            resource: { kind, key: "k", visibility },
          });
          const shouldAllow = (action === "read" || action === "search")
            && kind === "topic"
            && visibility === "public";
          assert.equal(
            res.allowed,
            shouldAllow,
            `role=${ctx.role} ws=${ctx.workspace.path} action=${action} kind=${kind} vis=${String(visibility)}`,
          );
          assert.equal(res.binding, null, "公开访问与拒绝都不得携带私人绑定");
        }
      }
    }
  }

  // 2) 已授权主会话也不得跨越读取其他人设卡（kind="persona", key="yi"）。
  const crossPersona = await policy.authorize(mainCtx, {
    action: "read",
    resource: { kind: "persona", key: "yi", visibility: "private" },
  });
  assert.equal(crossPersona.allowed, false);
  assert.equal(crossPersona.reason, "cross-persona-denied");
  assert.equal(crossPersona.binding, null);

  // 3) 已授权主会话跨工作区（伪装到 wsB 携带 main-sess-1）必须拒绝私有访问。
  const crossWs = await policy.authorize({ ...mainCtx, workspace: { kind: "single", path: wsB } }, {
    action: "read",
    resource: { kind: "core", key: null, visibility: "private" },
  });
  assert.equal(crossWs.allowed, false);
  assert.equal(crossWs.binding, null);
});

test("管理端身份不能由调用参数自证；危险身份字段全部拒绝", async (t) => {
  const { wsA, authority, adminCap, store, policy, admin } = await setupPolicyEnv(t);
  const mainCtx = baseCtx({ workspace: { kind: "single", path: wsA } });
  await policy.bind(mainCtx);

  // 1) 未传 verifyAdmin 构造 createBindingAdmin 必须 fail-closed 抛错。
  assert.throws(() => createBindingAdmin({ store }), (e) => e.code === "INVALID_INPUT");

  // 2) 伪造参数试图自证管理权：普通对象/克隆/展开拷贝/role=admin/principal=owner 一律拒绝。
  const forgedProofs = [
    null,
    undefined,
    true,
    "admin",
    { isAdmin: true },
    { admin: true },
    { role: "admin" },
    { trusted: true, source: "panel-rpc", principal: { kind: "owner" } },
    { ...adminCap },
    structuredClone(adminCap),
    JSON.parse(JSON.stringify(adminCap)),
  ];
  for (const forged of forgedProofs) {
    await assert.rejects(
      () => admin.grant(forged, { personaId: "evil" }),
      (e) => e.code === "UNAUTHORIZED",
    );
    await assert.rejects(
      () => admin.revoke(forged, { personaId: "jia" }),
      (e) => e.code === "UNAUTHORIZED",
    );
    await assert.rejects(
      () => admin.setWorkspaceDefault(forged, { host: "antigravity", workspacePath: wsA, personaId: "yi" }),
      (e) => e.code === "UNAUTHORIZED",
    );
    await assert.rejects(
      () => admin.setGlobalDefault(forged, { host: "antigravity", personaId: "yi" }),
      (e) => e.code === "UNAUTHORIZED",
    );
  }

  // 3) 吊销管理凭证后，原凭证立即失效。
  const tempCap = authority.issue("temp-admin");
  await admin.setGlobalDefault(tempCap, { host: "dsh", personaId: "yi" });
  authority.revoke(tempCap);
  await assert.rejects(
    () => admin.setGlobalDefault(tempCap, { host: "dsh", personaId: "jia" }),
    (e) => e.code === "UNAUTHORIZED",
  );

  // 4) authorize 的 action="manage" 即使 ctx/request 夹带伪造字段也必须拒绝。
  const manageAttempt = await policy.authorize({
    ...mainCtx,
    role: "admin",
    isAdmin: true,
    principal: { kind: "owner" },
  }, {
    action: "manage",
    resource: { kind: "persona", key: "jia", visibility: "private" },
  });
  assert.equal(manageAttempt.allowed, false);
  assert.equal(manageAttempt.binding, null);

  // 5) request 夹带 scopeId/personaId/isAdmin/authorize 等危险字段必须拒绝。
  for (const field of ["scopeId", "scope", "persona", "personaId", "authorize", "isAdmin", "ownerId", "trustedContext"]) {
    const res = await policy.authorize(mainCtx, {
      action: "read",
      resource: { kind: "topic", key: "public-p", visibility: "public" },
      [field]: "yi",
    });
    assert.equal(res.allowed, false);
    assert.equal(res.reason, "dangerous-identity-field");
    assert.equal(res.binding, null);
  }
});

test("按宿主与工作区精细授权/撤权：host/workspace 范围收窄立即生效并推进 epoch", async (t) => {
  const { wsA, wsB, adminCap, policy, admin } = await setupPolicyEnv(t);

  // 仅授予 jia 给 dsh 且限定 wsA。
  const g1 = await admin.grant(adminCap, {
    personaId: "jia",
    hosts: ["dsh"],
    workspaces: [wsA],
  });
  assert.equal(g1.epoch, 2); // setup 中已 grant 过 1 次，此处收窄范围推进 epoch -> 2

  await admin.setWorkspaceDefault(adminCap, { host: "dsh", workspacePath: wsA, personaId: "jia" });
  await admin.setWorkspaceDefault(adminCap, { host: "dsh", workspacePath: wsB, personaId: "jia" });

  // antigravity 被排除在 hosts 外：不能绑定 jia。
  const agRes = await policy.bind(baseCtx({ host: "antigravity", workspace: { kind: "single", path: wsA } }));
  assert.equal(agRes.allowed, false);
  assert.equal(agRes.reason, "host-not-granted");

  // dsh 在 wsB 上未获授权：不能绑定 jia。
  const dshWsB = await policy.bind(baseCtx({
    host: "dsh",
    sessionId: "dsh-wsb",
    workspace: { kind: "single", path: wsB },
  }));
  assert.equal(dshWsB.allowed, false);
  assert.equal(dshWsB.reason, "workspace-not-granted");

  // dsh 在 wsA 上获授权：绑定成功且返回当前 epoch=2。
  const dshWsA = await policy.bind(baseCtx({
    host: "dsh",
    sessionId: "dsh-wsa",
    workspace: { kind: "single", path: wsA },
  }));
  assert.equal(dshWsA.allowed, true);
  assert.deepEqual(dshWsA.binding, { scopeId: "jia", personaId: "jia", epoch: 2 });

  // 仅撤销 wsA 授权，epoch 推进至 3 并阻断 dsh-wsa。
  const rWsA = await admin.revoke(adminCap, { personaId: "jia", workspacePath: wsA });
  assert.equal(rWsA.epoch, 3);
  const afterRevoke = await policy.authorize(baseCtx({
    host: "dsh",
    sessionId: "dsh-wsa",
    workspace: { kind: "single", path: wsA },
  }), { action: "read", resource: { kind: "core", key: null, visibility: "private" } });
  assert.equal(afterRevoke.allowed, false);
  assert.equal(afterRevoke.binding, null);
});

test("T1/T2 回归：不限工作区授权 → 工作区级撤权 → plain grant({personaId}) 必须清空 revokedWorkspaces 并恢复访问且旧代次仍拒", async (t) => {
  const { wsA, wsB, adminCap, policy, admin } = await setupPolicyEnv(t);
  await admin.setWorkspaceDefault(adminCap, { host: "antigravity", workspacePath: wsA, personaId: "yi" });
  await admin.setWorkspaceDefault(adminCap, { host: "antigravity", workspacePath: wsB, personaId: "yi" });

  // 1) setupPolicyEnv 已以默认参数授予 yi（workspaces: null, epoch: 1）。
  const ctxA = baseCtx({ sessionId: "ag-wsa", workspace: { kind: "single", path: wsA } });
  const ctxB = baseCtx({ sessionId: "ag-wsb", workspace: { kind: "single", path: wsB } });
  const boundA = await policy.bind(ctxA);
  const boundB = await policy.bind(ctxB);
  assert.equal(boundA.allowed, true);
  assert.equal(boundB.allowed, true);
  const oldEpoch = boundA.binding.epoch;
  assert.equal(oldEpoch, 1);

  // 2) 仅撤销 wsA；yi 仍保持 granted:true（因 wsB 仍有效），revokedWorkspaces 含 wsA，epoch 升至 2。
  const revokedA = await admin.revoke(adminCap, { personaId: "yi", workspacePath: wsA });
  assert.equal(revokedA.granted, true);
  assert.equal(revokedA.epoch, 2);
  assert.equal(revokedA.revokedWorkspaces.length, 1);

  const deniedA = await policy.authorize(ctxA, {
    action: "read",
    resource: { kind: "core", key: null, visibility: "private" },
  });
  assert.equal(deniedA.allowed, false);
  assert.equal(deniedA.reason, "workspace-revoked");
  assert.equal(deniedA.binding, null);

  const stillAllowedB = await policy.authorize(ctxB, {
    action: "read",
    resource: { kind: "core", key: null, visibility: "private" },
  });
  assert.equal(stillAllowedB.allowed, true);
  assert.deepEqual(stillAllowedB.binding, { scopeId: "yi", personaId: "yi", epoch: 2 });

  // 3) 受信管理端以默认参数 plain grant({ personaId: "yi" }) 重授：必须清空 revokedWorkspaces 并推进代次到 3。
  const regranted = await admin.grant(adminCap, { personaId: "yi" });
  assert.equal(regranted.granted, true);
  assert.equal(regranted.workspaces, null);
  assert.deepEqual(regranted.revokedWorkspaces, []);
  assert.equal(regranted.epoch, 3);

  // 4) 新请求按当前代次 3 恢复访问，且旧代次 expectedEpoch=1 仍然被拒。
  const restoredA = await policy.authorize(ctxA, {
    action: "read",
    resource: { kind: "core", key: null, visibility: "private" },
    expectedEpoch: null,
  });
  assert.equal(restoredA.allowed, true);
  assert.deepEqual(restoredA.binding, { scopeId: "yi", personaId: "yi", epoch: 3 });

  const oldEpochRejected = await policy.authorize(ctxA, {
    action: "write",
    resource: { kind: "topic", key: "t1", visibility: "private" },
    expectedEpoch: oldEpoch,
  });
  assert.equal(oldEpochRejected.allowed, false);
  assert.equal(oldEpochRejected.reason, "epoch-mismatch");
  assert.equal(oldEpochRejected.binding, null);
});

test("R2 回归：bind/竞争复用/switchPersona 落盘前或返回前遇撤权或重授均不得返回 allowed:true 或旧代次", async (t) => {
  const { wsA, adminCap, store, admin } = await setupPolicyEnv(t);
  await admin.setWorkspaceDefault(adminCap, { host: "dsh", workspacePath: wsA, personaId: "jia" });

  // 1) 新建 bind：选定默认 jia(epoch=1) 后、bindSessionIfAbsent 落盘前被撤权 → 中止落盘并返回拒绝。
  let hook1 = async () => {};
  const wrappedStore1 = {
    ...store,
    async bindSessionIfAbsent(args) {
      await hook1();
      return store.bindSessionIfAbsent(args);
    },
  };
  const policy1 = createBindingPolicy({ store: wrappedStore1 });
  hook1 = async () => {
    await admin.revoke(adminCap, { personaId: "jia" }); // epoch 1 -> 2, granted:false
  };
  const ctx1 = baseCtx({ sessionId: "r2-revoke-before-write", workspace: { kind: "single", path: wsA } });
  const res1 = await policy1.bind(ctx1);
  assert.equal(res1.allowed, false);
  assert.equal(res1.reason, "persona-revoked");
  assert.equal(res1.binding, null);
  assert.equal(await store.getSessionBinding({ host: "antigravity", storeId: ctx1.storeId, sessionId: ctx1.sessionId }), null);

  // 2) 新建 bind：选定默认 jia(epoch=3) 后、落盘前被撤权并重授(3 -> 4 -> 5) → 旧候选代次失效，拒绝 epoch-mismatch 且不落盘；
  //    随后再次新发起 bind 则按最新代次 5 成功绑定。
  await admin.grant(adminCap, { personaId: "jia" }); // epoch 2 -> 3
  let hook2 = async () => {};
  const wrappedStore2 = {
    ...store,
    async bindSessionIfAbsent(args) {
      await hook2();
      return store.bindSessionIfAbsent(args);
    },
  };
  const policy2 = createBindingPolicy({ store: wrappedStore2 });
  let fired2 = false;
  hook2 = async () => {
    if (fired2) return;
    fired2 = true;
    await admin.revoke(adminCap, { personaId: "jia" }); // 3 -> 4
    await admin.grant(adminCap, { personaId: "jia" });  // 4 -> 5
  };
  const ctx2 = baseCtx({ sessionId: "r2-regrant-before-write", workspace: { kind: "single", path: wsA } });
  const res2 = await policy2.bind(ctx2);
  assert.equal(res2.allowed, false);
  assert.equal(res2.reason, "epoch-mismatch");
  assert.equal(res2.binding, null);
  assert.equal(await store.getSessionBinding({ host: "antigravity", storeId: ctx2.storeId, sessionId: ctx2.sessionId }), null);

  const freshBindAfterRegrant = await policy2.bind(ctx2);
  assert.equal(freshBindAfterRegrant.allowed, true);
  assert.deepEqual(freshBindAfterRegrant.binding, { scopeId: "jia", personaId: "jia", epoch: 5 });

  // 3) 落盘后返回前窗口撤权 + 竞争复用(created:false)期间撤权：bind 均不得返回 allowed:true。
  let hookPostWrite = async () => {};
  const wrappedStore3 = {
    ...store,
    async bindSessionIfAbsent(args) {
      const out = await store.bindSessionIfAbsent(args);
      await hookPostWrite(out);
      return out;
    },
  };
  const policy3 = createBindingPolicy({ store: wrappedStore3 });
  hookPostWrite = async () => {
    await admin.revoke(adminCap, { personaId: "jia" }); // 5 -> 6, granted:false
  };
  const ctx3 = baseCtx({ sessionId: "r2-revoke-post-write", workspace: { kind: "single", path: wsA } });
  const res3 = await policy3.bind(ctx3);
  assert.equal(res3.allowed, false);
  assert.equal(res3.reason, "persona-revoked");
  assert.equal(res3.binding, null);

  // 恢复 jia (epoch 6 -> 7) 并提前写入胜出方记录，模拟竞争复用 created:false 后返回前被撤权+重授 (7 -> 8 -> 9)。
  await admin.grant(adminCap, { personaId: "jia" }); // 6 -> 7
  const ctxRace = baseCtx({ sessionId: "r2-race-reused", workspace: { kind: "single", path: wsA } });
  let raceHookFired = false;
  const wrappedStoreRace = {
    ...store,
    async getSessionBinding(q) {
      // 首次前置检查放行（模拟双方同时未见记录），随后由 store.bindSessionIfAbsent 遇到胜出方已有记录。
      if (!raceHookFired && q.sessionId === ctxRace.sessionId) return null;
      return store.getSessionBinding(q);
    },
    async bindSessionIfAbsent(args) {
      if (!raceHookFired) {
        raceHookFired = true;
        // 模拟胜出方先落盘 epoch=7，随后并发窗口内发生撤权+重授(7 -> 8 -> 9)。
        await store.bindSessionIfAbsent(args);
        await admin.revoke(adminCap, { personaId: "jia" });
        await admin.grant(adminCap, { personaId: "jia" });
      }
      return store.bindSessionIfAbsent(args);
    },
  };
  const policyRace = createBindingPolicy({ store: wrappedStoreRace });
  const resRace = await policyRace.bind(ctxRace);
  assert.equal(resRace.allowed, false);
  assert.equal(resRace.reason, "epoch-mismatch");
  assert.equal(resRace.binding, null);

  // 4) DSH switchPersona：在选定目标 yi 后、updateSessionBinding 落盘前被撤权或重授，必须中止切卡并保留原卡 jia。
  const dshCtx = baseCtx({ host: "dsh", sessionId: "r2-dsh-switch", workspace: { kind: "single", path: wsA } });
  const plainPolicy = createBindingPolicy({ store });
  const dshBound = await plainPolicy.bind(dshCtx);
  assert.equal(dshBound.allowed, true);
  assert.equal(dshBound.binding.personaId, "jia");

  let switchHook = async () => {};
  const wrappedStoreSwitch = {
    ...store,
    async updateSessionBinding(args) {
      await switchHook();
      return store.updateSessionBinding(args);
    },
  };
  const policySwitch = createBindingPolicy({ store: wrappedStoreSwitch });
  switchHook = async () => {
    await admin.revoke(adminCap, { personaId: "yi" });
    await admin.grant(adminCap, { personaId: "yi" });
  };
  const swRes = await policySwitch.switchPersona(dshCtx, "yi");
  assert.equal(swRes.allowed, false);
  assert.equal(swRes.reason, "epoch-mismatch");
  assert.equal(swRes.binding, null);
  const storedAfterAbort = await store.getSessionBinding({ host: "dsh", storeId: dshCtx.storeId, sessionId: dshCtx.sessionId });
  assert.equal(storedAfterAbort.personaId, "jia");
});

// 0.7-08 工程债收口定向回归：多锁嵌套重入与逃逸、统一 .shiori-tx 协调目录恢复门禁、
// Spark 写入口 fail-closed、Antigravity 参数白名单与二次授权绑定漂移。
// 全部使用临时目录合成夹具，不接触真实 DSH、profile 或用户记忆。

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import { withLock, holdsLock } from "../../src/storage/lockfile.mjs";
import { openTxCoordinator } from "../../src/storage/tx-coordinator.mjs";
import { createWriteCoordinator, WRITE_COORD_UNAVAILABLE_CODE } from "../../src/host/write-coordinator.mjs";
import { openSparkStore } from "../../src/sparks/store.mjs";
import { createAntigravityAdapter } from "../../src/host/antigravity-adapter.mjs";

async function makeTmpRoot(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "shiori-0708-debt-" + randomBytes(4).toString("hex")));
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  });
  return dir;
}

function cardInput(overrides = {}) {
  return {
    id: overrides.id ?? "meme-onion",
    title: overrides.title ?? "洋葱梗",
    summary: overrides.summary ?? "问眼里常含泪水，原来刚切过洋葱。",
    content: overrides.content ?? "示例内容：切洋葱才流泪。",
    triggers: overrides.triggers ?? ["洋葱", "切洋葱"],
    entities: overrides.entities ?? ["做饭"],
    links: overrides.links ?? [],
    vitality: overrides.vitality ?? "evergreen",
    ...overrides,
  };
}

function agMeta(id) {
  return {
    "antigravity.google/conversation_id": id,
    "antigravity.google/root_conversation_id": id,
  };
}

function binding(overrides = {}) {
  return { scopeId: "jia", personaId: "jia", epoch: 1, ...overrides };
}

function stubPolicy({ authorize, calls }) {
  return {
    async preview() { return { allowed: true, reason: "preview", binding: binding() }; },
    async bind() { return { allowed: true, reason: "bound", binding: binding() }; },
    async authorize(ctx, request) {
      if (calls) calls.authorize += 1;
      return authorize(ctx, request);
    },
    async switchPersona() { return { allowed: false, reason: "disabled", binding: null }; },
  };
}

test("withLock：A→B→A 嵌套重入持有正确，外层完成后异步逃逸任务不继承锁权", async (t) => {
  const base = await makeTmpRoot(t);
  const rootA = path.join(base, "data-root");
  const rootB = path.join(base, "persona-root");
  await fsp.mkdir(rootA, { recursive: true });
  await fsp.mkdir(rootB, { recursive: true });

  const trace = [];
  await withLock(rootA, { timeoutMs: 2000 }, async () => {
    trace.push(["A-outer", holdsLock(rootA), holdsLock(rootB)]);
    await withLock(rootB, { timeoutMs: 2000 }, async () => {
      trace.push(["B", holdsLock(rootA), holdsLock(rootB)]);
      await withLock(rootA, { timeoutMs: 2000 }, async () => {
        trace.push(["A-inner", holdsLock(rootA), holdsLock(rootB)]);
      });
      trace.push(["B-after-inner-A", holdsLock(rootA), holdsLock(rootB)]);
    });
    trace.push(["A-after-B", holdsLock(rootA), holdsLock(rootB)]);
  });
  trace.push(["outside", holdsLock(rootA), holdsLock(rootB)]);
  assert.deepEqual(trace, [
    ["A-outer", true, false],
    ["B", true, true],
    ["A-inner", true, true],
    ["B-after-inner-A", true, true],
    ["A-after-B", true, false],
    ["outside", false, false],
  ]);

  let releaseEscaped;
  const escapedGate = new Promise((resolve) => { releaseEscaped = resolve; });
  let escapedHeldA = null;
  let escapedEntered = false;
  let escapedTask;
  let holderStarted;
  const holderReady = new Promise((resolve) => { holderStarted = resolve; });
  let releaseHolder;
  const holderGate = new Promise((resolve) => { releaseHolder = resolve; });

  await withLock(rootA, { timeoutMs: 2000 }, async () => {
    escapedTask = (async () => {
      await escapedGate;
      escapedHeldA = holdsLock(rootA);
      await withLock(rootA, { timeoutMs: 2000 }, async () => { escapedEntered = true; });
      return { heldA: escapedHeldA, entered: escapedEntered };
    })();
  });

  const holder = withLock(rootA, { timeoutMs: 2000 }, async () => {
    holderStarted();
    await holderGate;
  });
  await holderReady;
  releaseEscaped();
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(escapedHeldA, false, "外层结束后逃逸任务不得仍认为持有 A");
    assert.equal(escapedEntered, false, "逃逸任务不得凭旧 owner 重入并越过当前持有者");
  } finally {
    releaseHolder();
    await holder;
  }
  const escaped = await escapedTask;
  assert.equal(escaped.heldA, false);
  assert.equal(escaped.entered, true, "当前持有者释放后逃逸任务应按正常排队取得锁");
});

test("统一 .shiori-tx：write-coordinator 兼容 tx schema，recovery-incomplete.json 拒写并可收敛恢复", async (t) => {
  const base = await makeTmpRoot(t);
  const dataRoot = path.join(base, "data-root");
  await fsp.mkdir(dataRoot, { recursive: true });
  const txDir = path.join(dataRoot, ".shiori-tx");
  const stateFile = path.join(txDir, "state.json");

  await openTxCoordinator({ root: dataRoot });
  const coordinator = await createWriteCoordinator({ dataRoot });

  const initial = JSON.parse(await fsp.readFile(stateFile, "utf8"));
  assert.equal(initial.schema, undefined, "state.json 应保持 tx-coordinator schema");
  assert.equal(initial.version, 1);
  assert.equal(initial.status, "idle");
  assert.equal(initial.seq, 0);
  const status0 = coordinator.assertWritable();
  assert.equal(status0.writable, true);
  assert.equal(status0.state, "ready");
  assert.equal(status0.generation, initial.seq + 1);

  let ran = 0;
  const txResult = await coordinator.runTransaction(async (ctx) => {
    ran += 1;
    assert.equal(ctx.mode, "transaction");
    return "tx-ok";
  });
  assert.equal(txResult, "tx-ok");
  assert.equal(ran, 1);

  const marker = path.join(txDir, "recovery-incomplete.json");
  await fsp.writeFile(marker, JSON.stringify({ reason: "synthetic-test" }) + "\n", "utf8");
  assert.throws(
    () => coordinator.assertWritable(),
    (err) => err.code === WRITE_COORD_UNAVAILABLE_CODE && err.details?.reason === "recovery-pending",
  );
  ran = 0;
  await assert.rejects(
    coordinator.runTransaction(async () => { ran += 1; }),
    (err) => err.code === WRITE_COORD_UNAVAILABLE_CODE && err.details?.reason === "recovery-pending",
  );
  assert.equal(ran, 0, "恢复未完成标记存在时事务回调不得执行");

  const recovered0 = await coordinator.completeRecovery();
  assert.equal(recovered0.writable, true);
  await assert.rejects(fsp.access(marker), (err) => err.code === "ENOENT");
  const afterMarker = JSON.parse(await fsp.readFile(stateFile, "utf8"));
  assert.equal(afterMarker.schema, undefined);
  assert.equal(afterMarker.version, 1);
  assert.equal(afterMarker.status, "idle");
  assert.equal(afterMarker.seq, 0, "idle 的 tx state 恢复时无需重写");
  ran = 0;
  await coordinator.runTransaction(async () => { ran += 1; });
  assert.equal(ran, 1);

  // 共享协调目录中 tx 状态非 idle 时同样 fail-closed；completeRecovery 收敛回 idle 且保留 tx schema。
  await fsp.writeFile(stateFile, JSON.stringify({
    version: 1, seq: 5, status: "committing", operationId: "op-stuck", updatedAt: new Date().toISOString(),
  }, null, 2) + "\n", "utf8");
  assert.throws(
    () => coordinator.assertWritable(),
    (err) => err.code === WRITE_COORD_UNAVAILABLE_CODE && (err.details?.reason === "state-not-ready" || err.details?.reason === "recovery-pending"),
  );
  const recovered1 = await coordinator.completeRecovery();
  assert.equal(recovered1.writable, true);
  const afterStateRecovery = JSON.parse(await fsp.readFile(stateFile, "utf8"));
  assert.equal(afterStateRecovery.schema, undefined);
  assert.equal(afterStateRecovery.version, 1);
  assert.equal(afterStateRecovery.status, "idle");
  assert.equal(afterStateRecovery.operationId, null);
  assert.equal(afterStateRecovery.seq, 6);
  assert.equal(typeof afterStateRecovery.recoveredAt, "string");
  assert.equal(coordinator.assertWritable().writable, true);
});

test("Spark 写入口：dataRoot/.shiori-tx/recovery-incomplete.json 期间 save/update 均 fail-closed，只读可用，清除后恢复", async (t) => {
  const root = await makeTmpRoot(t);
  const store = await openSparkStore({ root, scopeId: "amber" });
  try {
    const first = await store.save(cardInput());
    assert.equal(first.id, "meme-onion");
    const dbFile = path.join(root, "sparks", "scopes", "amber", "sparks.json");
    const beforeBytes = await fsp.readFile(dbFile);

    const txDir = path.join(root, ".shiori-tx");
    await fsp.mkdir(txDir, { recursive: true });
    const marker = path.join(txDir, "recovery-incomplete.json");
    await fsp.writeFile(marker, JSON.stringify({ reason: "synthetic-test" }) + "\n", "utf8");

    const isRecoveryIncomplete = (kind) => (err) => {
      assert.equal(err.code, "RECOVERY_INCOMPLETE");
      assert.equal(err.details?.kind, kind);
      assert.ok(Array.isArray(err.details?.markers));
      assert.ok(err.details.markers.includes("recovery-incomplete.json"));
      return true;
    };
    await assert.rejects(
      store.save(cardInput({ id: "blocked-onion", title: "被阻断的卡", summary: "恢复前不应写入", content: "恢复前不应写入", triggers: ["阻断"] })),
      isRecoveryIncomplete("save"),
    );
    await assert.rejects(
      store.update("meme-onion", { title: "不应生效" }),
      isRecoveryIncomplete("update"),
    );

    // 只读入口不受影响；数据库字节不变。
    assert.deepEqual((await store.listActive()).map((card) => card.id), ["meme-onion"]);
    assert.equal((await store.read("meme-onion")).title, "洋葱梗");
    await assert.rejects(store.read("blocked-onion"), (err) => err.code === "NOT_FOUND");
    assert.equal(Buffer.compare(beforeBytes, await fsp.readFile(dbFile)), 0, "被拒写入不得改动稀疏库文件");

    await fsp.unlink(marker);
    const second = await store.save(cardInput({
      id: "blocked-onion", title: "恢复后的卡", summary: "恢复后正常保存", content: "恢复后正常保存", triggers: ["恢复"],
    }));
    assert.equal(second.id, "blocked-onion");
    assert.deepEqual((await store.listActive()).map((card) => card.id).sort(), ["blocked-onion", "meme-onion"]);
    assert.equal((await store.read("blocked-onion")).title, "恢复后的卡");
  } finally {
    store.close();
  }
});

test("Antigravity adapter：未声明参数 INVALID_INPUT，特权与身份参数 FORBIDDEN 且先于授权", async (t) => {
  const root = await makeTmpRoot(t);
  const calls = { authorize: 0 };
  const policy = stubPolicy({
    calls,
    authorize: async () => ({ allowed: true, reason: "authorized", binding: binding() }),
  });
  const adapter = createAntigravityAdapter({
    bindingPolicy: policy,
    reader: { dataRoot: root },
    toolMode: "full",
    writeCoordinator: { async runTransaction(fn) { return fn({ mode: "transaction" }); } },
  });
  const meta = agMeta("conv-guard");
  const baseArgs = { section: "GUARD", content: "guarded-write", operationId: "op-guard" };

  await assert.rejects(
    adapter.executeTool("memory_append", { ...baseArgs, unknownFoo: 1 }, meta),
    (err) => err.code === "INVALID_INPUT" && err.details?.key === "unknownFoo",
  );

  const privilegeKeys = ["access", "admin", "trustedAdmin", "isAdmin", "management", "trustedManagement", "actor", "editor", "authGen", "editBaseline", "baseRevision"];
  for (const key of privilegeKeys) {
    await assert.rejects(
      adapter.executeTool("memory_append", { ...baseArgs, [key]: true }, meta),
      (err) => err.code === "FORBIDDEN" && err.details?.key === key,
      "特权键应按 FORBIDDEN 拒绝: " + key,
    );
  }
  for (const key of ["scopeId", "personaId", "sessionId", "expectedEpoch", "binding"]) {
    await assert.rejects(
      adapter.executeTool("memory_append", { ...baseArgs, [key]: "forged" }, meta),
      (err) => err.code === "FORBIDDEN" && err.details?.key === key,
      "受控写路径身份键应按 FORBIDDEN 拒绝: " + key,
    );
  }
  assert.equal(calls.authorize, 0, "参数守卫必须在授权与工具执行前拒绝");
});

test("Antigravity adapter：二次授权绑定漂移(UNAUTHORIZED authorization-changed)，被拒时保留策略具体理由", async (t) => {
  const base = await makeTmpRoot(t);
  const scenarios = [
    { name: "epoch", secondBinding: () => binding({ epoch: 2 }) },
    { name: "personaId", secondBinding: () => binding({ personaId: "other-persona" }) },
    { name: "scopeId", secondBinding: () => binding({ scopeId: "other-scope" }) },
  ];
  for (const scenario of scenarios) {
    const root = path.join(base, scenario.name);
    await fsp.mkdir(root, { recursive: true });
    const calls = { authorize: 0 };
    const policy = stubPolicy({
      calls,
      authorize: async () => ({
        allowed: true,
        reason: "ok",
        binding: calls.authorize === 1 ? binding() : scenario.secondBinding(),
      }),
    });
    const adapter = createAntigravityAdapter({
      bindingPolicy: policy,
      reader: { dataRoot: root },
      toolMode: "standard",
      writeCoordinator: { async runTransaction(fn) { return fn({ mode: "transaction" }); } },
    });
    await assert.rejects(
      adapter.executeTool("memory_append", { section: "REAUTH", content: "re-auth-check", operationId: "op-reauth-" + scenario.name }, agMeta("conv-reauth-" + scenario.name)),
      (err) => {
        assert.equal(err.code, "UNAUTHORIZED");
        assert.equal(err.details?.tool, "memory_append");
        assert.equal(err.details?.reason, "authorization-changed", "场景 " + scenario.name + " 应报告绑定漂移");
        return true;
      },
    );
    assert.equal(calls.authorize, 2, "场景 " + scenario.name + " 应完成首次授权与事务内二次复核");
  }

  const rootDenied = path.join(base, "denied");
  await fsp.mkdir(rootDenied, { recursive: true });
  const deniedCalls = { authorize: 0 };
  const deniedPolicy = stubPolicy({
    calls: deniedCalls,
    authorize: async () => (deniedCalls.authorize === 1
      ? { allowed: true, reason: "ok", binding: binding() }
      : { allowed: false, reason: "epoch-revoked", binding: null }),
  });
  const deniedAdapter = createAntigravityAdapter({
    bindingPolicy: deniedPolicy,
    reader: { dataRoot: rootDenied },
    toolMode: "standard",
    writeCoordinator: { async runTransaction(fn) { return fn({ mode: "transaction" }); } },
  });
  await assert.rejects(
    deniedAdapter.executeTool("memory_append", { section: "REAUTH", content: "re-auth-denied", operationId: "op-reauth-denied" }, agMeta("conv-reauth-denied")),
    (err) => {
      assert.equal(err.code, "UNAUTHORIZED");
      assert.equal(err.details?.tool, "memory_append");
      assert.equal(err.details?.reason, "epoch-revoked", "策略拒绝时保留具体 reason");
      return true;
    },
  );
  assert.equal(deniedCalls.authorize, 2);
});

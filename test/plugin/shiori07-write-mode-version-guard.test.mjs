// Shiori 0.7 · 架构接入测试：
// 1. writeMode 配置（默认 "transaction"，支持 "seat" 回退，非法值拒绝）；
// 2. controller.start() 接入 createVersionGuard（空库写 0.7 清单 + 0.6 占位哨兵；
//    未升级 0.6 库拒绝写入并抛 UPGRADE_REQUIRED 且源目录零变更；0.6 含 models/ 目录同样识别）；
// 3. 默认 writeMode="transaction" 下双控制器共享同一 dataRoot 均保持可写、并发写入不同目标不触发 HOST_LOCKED；
// 4. tx-coordinator 与 write-coordinator 共享 .shiori-tx/state.json 双向兼容；
// 5. destroyData 清除 dataRoot 后停止 versionGuard（不复活 .shiori-seats），二次调用幂等返回 deleted:false。

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { normalizePluginConfig } from "../../src/plugin/config.mjs";
import { validateControllerSettings } from "../../src/plugin/scope.mjs";
import { createShioriPluginController } from "../../src/plugin/controller.mjs";
import { createWriteCoordinator } from "../../src/host/write-coordinator.mjs";
import { createTxCoordinator } from "../../src/storage/tx-coordinator.mjs";
import {
  inspectLibrary,
  LIBRARY_MANIFEST_FILE,
  LEGACY_SEAT_DIR_NAME,
  SENTINEL_INSTANCE_PREFIX,
  UPGRADE_REQUIRED_CODE,
} from "../../src/storage/version-guard.mjs";

const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

function fakeCtx() {
  return {
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    on: () => () => {},
  };
}

function fakeBindingsFactory() {
  const registered = { sections: [], tools: [], waterfall: null, preStep: null, sessionEvents: null };
  return () => ({
    registerSystemSection(def) { registered.sections.push(def); return true; },
    registerAssembleWaterfall(handler) { registered.waterfall = handler; return true; },
    registerPreStep(handler) { registered.preStep = handler; return true; },
    subscribeSessionEvents(listener) { registered.sessionEvents = listener; return true; },
    async registerTool(def) { registered.tools.push(def); return true; },
    async loadCreateUserMessage() { return null; },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() {
      return {
        registeredSections: registered.sections.map((d) => d?.name),
        registeredTools: registered.tools.map((t) => t?.name),
        waterfall: true,
        preStep: true,
        sessionEvents: true,
      };
    },
  });
}

async function exists(p) {
  try { await stat(p); return true; } catch (e) { if (e?.code === "ENOENT") return false; throw e; }
}

test("writeMode 配置与 scope 校验：默认 transaction，允许 seat，拒绝非法值", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-wm-cfg-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");

  const defCfg = normalizePluginConfig({ mode: "active", allowActive: true, dataRoot, stateRoot });
  assert.equal(defCfg.writeMode, "transaction");
  const validatedDef = validateControllerSettings(defCfg);
  assert.equal(validatedDef.writeMode, "transaction");

  const seatCfg = normalizePluginConfig({ mode: "active", allowActive: true, dataRoot, stateRoot, writeMode: "seat" });
  assert.equal(seatCfg.writeMode, "seat");
  assert.equal(validateControllerSettings(seatCfg).writeMode, "seat");

  assert.throws(
    () => normalizePluginConfig({ mode: "active", allowActive: true, dataRoot, stateRoot, writeMode: "legacy" }),
    /writeMode/,
  );
  assert.throws(
    () => validateControllerSettings({ ...defCfg, writeMode: "invalid" }),
    /writeMode/,
  );
});

test("controller.start() 接入 versionGuard：空库初始化 0.7 清单 + 0.6 占位哨兵 + .shiori-tx，stop 清理哨兵", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-vg-fresh-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const controller = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "amber", l2: { enabled: false },
  }, { bindings: fakeBindingsFactory() });

  await controller.start();
  try {
    const diag = controller.diagnostics();
    assert.equal(diag.writeMode, "transaction");
    assert.equal(diag.readonly?.mode, "transaction");
    assert.equal(diag.readonly?.writable, true);
    assert.equal(diag.versionGuard?.kind, "v07");
    assert.equal(diag.versionGuard?.writable, true);

    const manifest = JSON.parse(await readFile(path.join(dataRoot, LIBRARY_MANIFEST_FILE), "utf8"));
    assert.equal(manifest.schema, "shiori-library");
    assert.equal(manifest.productVersion, "0.7");
    assert.equal(manifest.formatVersion, 2);
    assert.equal(manifest.state, "ready");

    const seatEntries = await readdir(path.join(dataRoot, LEGACY_SEAT_DIR_NAME));
    assert.equal(seatEntries.length, 1);
    assert.ok(seatEntries[0].includes(SENTINEL_INSTANCE_PREFIX), `expected 0.7 sentinel in .shiori-seats, got ${seatEntries[0]}`);

    assert.equal(await exists(path.join(dataRoot, ".shiori-tx", "state.json")), true);
  } finally {
    await controller.stop();
  }

  assert.equal(controller.diagnostics().versionGuard, null);
  const seatsAfterStop = await readdir(path.join(dataRoot, LEGACY_SEAT_DIR_NAME));
  assert.equal(seatsAfterStop.length, 0, "stop 后占位哨兵必须清理");
});

test("controller.start() 拦截未升级 0.6 库（含 models/ 目录）：抛 UPGRADE_REQUIRED 且源库零改动", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-vg-legacy06-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "global", "topics"), { recursive: true });
  await mkdir(path.join(dataRoot, "models", "Xenova"), { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "global.md"), "# 0.6 Global\n", "utf8");
  await writeFile(path.join(dataRoot, "scopes", "global", "core.md"), "# 0.6 Core\n", "utf8");
  await writeFile(path.join(dataRoot, "models", "Xenova", "config.json"), "{}\n", "utf8");

  const inspected = await inspectLibrary(dataRoot);
  assert.equal(inspected.kind, "legacy-0.6", "含 models/ 的真实 0.6 库应识别为 legacy-0.6");

  const controller = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "global", l2: { enabled: false },
  }, { bindings: fakeBindingsFactory() });

  await assert.rejects(
    () => controller.start(),
    (err) => err?.code === UPGRADE_REQUIRED_CODE,
  );
  assert.equal(await exists(path.join(dataRoot, LIBRARY_MANIFEST_FILE)), false, "拒绝后不得写入 .shiori-library.json");
  assert.equal(await exists(path.join(dataRoot, ".shiori-tx")), false, "拒绝后不得创建 .shiori-tx");
  assert.equal(await exists(path.join(dataRoot, LEGACY_SEAT_DIR_NAME)), false, "拒绝后不得创建 .shiori-seats");
  assert.equal(await readFile(path.join(dataRoot, "scopes", "global", "core.md"), "utf8"), "# 0.6 Core\n");
});

test("默认 writeMode=transaction：双控制器共享同一 dataRoot 均保持可写，并发写入不触发 HOST_LOCKED", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-dual-ctrl-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const stateA = path.join(base, "state-a");
  const stateB = path.join(base, "state-b");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateA, { recursive: true });
  await mkdir(stateB, { recursive: true });

  const ctrlA = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot: stateA,
    ownerId: "local", defaultPersona: "global", l2: { enabled: false },
  }, { bindings: fakeBindingsFactory() });
  const ctrlB = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot: stateB,
    ownerId: "local", defaultPersona: "global", l2: { enabled: false },
  }, { bindings: fakeBindingsFactory() });

  await ctrlA.start();
  await ctrlB.start();
  t.after(async () => {
    await ctrlB.stop();
    await ctrlA.stop();
  });

  assert.equal(ctrlA.diagnostics().readonly?.writable, true);
  assert.equal(ctrlB.diagnostics().readonly?.writable, true);
  assert.equal(ctrlA.diagnostics().readonly?.readonly, false);
  assert.equal(ctrlB.diagnostics().readonly?.readonly, false);

  const trustedA = { session: { id: "s-a" }, source: "panel-rpc", principal: { kind: "owner" } };
  const trustedB = { session: { id: "s-b" }, source: "panel-rpc", principal: { kind: "owner" } };
  const [resA, resB] = await Promise.all([
    ctrlA.management.executeTool(trustedA, {
      name: "topic_create",
      args: { topic: "from-dsh-a", title: "端A专题", summary: "来自实例A", operationId: "op-dual-a" },
    }),
    ctrlB.management.executeTool(trustedB, {
      name: "topic_create",
      args: { topic: "from-dsh-b", title: "端B专题", summary: "来自实例B", operationId: "op-dual-b" },
    }),
  ]);
  assert.equal(resA.created, true);
  assert.equal(resB.created, true);
  assert.equal(await exists(path.join(dataRoot, "scopes", "global", "topics", "from-dsh-a.md")), true);
  assert.equal(await exists(path.join(dataRoot, "scopes", "global", "topics", "from-dsh-b.md")), true);
});

test("tx-coordinator 与 write-coordinator 共享 .shiori-tx/state.json 双向兼容", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-tx-wc-interop-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  await mkdir(dataRoot, { recursive: true });

  // 先由 write-coordinator 初始化 .shiori-tx/state.json，再由 tx-coordinator 接管并完成一轮提交。
  const wc = await createWriteCoordinator({ dataRoot, writeMode: "transaction" });
  t.after(() => wc.stop());
  const tx = createTxCoordinator({ root: dataRoot });
  await tx.ensureInitialized();
  const st0 = await tx.readState();
  assert.equal(st0.status, "idle");
  assert.equal(await exists(path.join(dataRoot, ".shiori-tx", "receipts")), true);
  await tx.beginCommit({ operationId: "op-interop-1", scopeId: "global", generationBefore: 0, generationAfter: 1 });
  await tx.finishIdle({ lastOperationId: "op-interop-1", lastOutcome: "committed", generation: 1 });
  // 提交后 write-coordinator 复核仍可写。
  const status = await wc.verify();
  assert.equal(status.writable, true);
});

test("destroyData 清除 dataRoot 后停止 versionGuard 不复活目录，二次重删幂等返回 deleted:false", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-destroy-vg-"));
  t.after(() => rm(base, RM_OPTS));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const controller = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "global", l2: { enabled: false },
  }, { bindings: fakeBindingsFactory() });
  await controller.start();
  t.after(() => controller.stop());

  const owner = { session: { id: "s-destroy" }, source: "panel-rpc", principal: { kind: "owner" } };
  const first = await controller.management.destroyData(owner, { confirm: dataRoot });
  assert.equal(first.deleted, true);
  assert.equal(await exists(dataRoot), false);
  assert.equal(controller.diagnostics().versionGuard, null, "destroyData 必须停止 versionGuard");

  const second = await controller.management.destroyData(owner, { confirm: dataRoot });
  assert.equal(second.deleted, false);
  assert.equal(await exists(dataRoot), false);
});

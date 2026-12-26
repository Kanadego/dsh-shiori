// Shiori 0.7-03 · T11 写权协调（短事务 fail-closed / 0.6 座位回退）测试。
//
// 覆盖：
// 1. 默认 transaction：不占 .shiori-seats、不长期持锁；提交后锁释放；
// 2. 协调目录被文件占用 / state 损坏 / 未知 schema / 未知条目 / 恢复未完成标记：
//    assertWritable 与 runTransaction 均 fail-closed（明确错误、回调不执行、原文不动），
//    修复后无需重启自动恢复可写；
// 3. 协调目录不可写（fs 故障注入 EACCES）：同步与异步路径均拒写，恢复后可写；
// 4. 锁超时、锁归属不明（畸形 JSON / 缺 token）、lock guard 被占：LOCK_BUSY 明确拒绝，
//    原文不动；死主锁回收后恢复；
// 5. 真子进程：多健康进程并发写不同目标；一端长时间思考不阻塞另一端写入；
// 6. writeMode:"seat" 回退与 createSeatGuard 的两种入口；
// 7. readonly-guard failureMode:"closed" 的即时只读 + 滞回恢复，以及默认 open 兼容。

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fsSync from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import {
  createWriteCoordinator,
  normalizeWriteMode,
  writeCoordinationUnavailable,
  WRITE_COORD_UNAVAILABLE_CODE,
  WRITE_COORD_DIR_NAME,
  WRITE_COORD_SCHEMA,
  WRITE_COORD_FORMAT_VERSION,
  RECOVERY_MARKER_FILE,
  COORD_PROBE_PREFIX,
} from "../../src/host/write-coordinator.mjs";
import { createSeatGuard } from "../../src/host/seat.mjs";
import { createReadonlyGuard, createReadonlyStateMachine } from "../../src/host/readonly-guard.mjs";
import { createCompatTools } from "../../src/host/tools.mjs";
import { withLock } from "../../src/storage/lockfile.mjs";
import { openTxCoordinator } from "../../src/storage/tx-coordinator.mjs";
import { createVersionGuard } from "../../src/storage/version-guard.mjs";
import { createFakeService } from "./helpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COORD_URL = pathToFileURL(path.join(HERE, "../../src/host/write-coordinator.mjs")).href;

async function tempRoot(t, name) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `shiori07-tx-${name}-`));
  t.after(() => fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {}));
  return dir;
}

async function exists(file) {
  try { await fsp.access(file); return true; } catch { return false; }
}

function validState(overrides = {}) {
  return {
    schema: WRITE_COORD_SCHEMA,
    formatVersion: WRITE_COORD_FORMAT_VERSION,
    writeMode: "transaction",
    state: "ready",
    generation: 1,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function expectedUnavailable(reason) {
  return (error) => {
    assert.equal(error.code, WRITE_COORD_UNAVAILABLE_CODE);
    assert.equal(error.details?.reason, reason);
    assert.equal(error.details?.mode, "transaction");
    return true;
  };
}

test("默认 transaction：不占长期座位、不残留锁、短事务写入成功", async (t) => {
  const root = await tempRoot(t, "default");
  const target = path.join(root, "targets", "a.txt");
  const coord = await createWriteCoordinator({ dataRoot: root });
  t.after(() => coord.stop());
  assert.equal(coord.mode, "transaction");
  const status = coord.status();
  assert.equal(status.mode, "transaction");
  assert.equal(status.writable, true);
  assert.equal(status.state, "ready");
  assert.equal(status.failureMode, "closed");
  assert.equal(status.coordDir, path.join(await fsp.realpath(root), WRITE_COORD_DIR_NAME));
  assert.equal(await exists(path.join(root, ".shiori-seats")), false, "transaction 模式不创建长期座位目录");
  assert.equal(await exists(path.join(root, ".shiori-lock")), false, "初始化后不持锁");
  assert.equal((await fsp.readdir(coord.coordDir)).sort().join(","), "receipts,state.json");

  let inTx = false;
  const result = await coord.runTransaction(async (tx) => {
    inTx = true;
    assert.equal(tx.mode, "transaction");
    // 锁只在短事务回调期间存在
    assert.equal(await exists(path.join(root, ".shiori-lock")), true);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, "A1\n", "utf8");
    return "done";
  }, { timeoutMs: 2000 });
  assert.equal(inTx, true);
  assert.equal(result, "done");
  assert.equal(await fsp.readFile(target, "utf8"), "A1\n");
  assert.equal(await exists(path.join(root, ".shiori-lock")), false, "短事务结束立即释放 .shiori-lock");
  assert.equal(await exists(path.join(root, ".shiori-lock.guard")), false);
  assert.doesNotThrow(() => coord.assertWritable());
  assert.equal(coord.status().writable, true);
});

test("协调目录被文件占用：fail-closed 明确拒写、原文不动、恢复后可写", async (t) => {
  const root = await tempRoot(t, "occupied");
  const target = path.join(root, "target.txt");
  const orig = "原文不可动\n";
  await fsp.writeFile(target, orig, "utf8");
  const occupied = path.join(root, WRITE_COORD_DIR_NAME);
  await fsp.writeFile(occupied, "not a directory", "utf8");
  const coord = await createWriteCoordinator({ dataRoot: root });
  t.after(() => coord.stop());
  assert.equal(coord.status().writable, false);
  assert.equal(coord.status().reason, "coord-not-directory");
  assert.throws(() => coord.assertWritable(), expectedUnavailable("coord-not-directory"));

  let called = 0;
  await assert.rejects(() => coord.runTransaction(async () => {
    called += 1;
    await fsp.writeFile(target, "SHOULD NOT WRITE", "utf8");
  }, { timeoutMs: 300 }), expectedUnavailable("coord-not-directory"));
  assert.equal(called, 0, "fail-closed 时短事务回调不得执行");
  assert.equal(await fsp.readFile(target, "utf8"), orig);

  // 写工具接线同样被拒，且不触达 service.mutate
  const service = createFakeService();
  const tool = createCompatTools({
    service,
    getSessionInfo: () => ({ sessionId: "tx-occupied", scopeId: "amber" }),
    readonlyGuard: coord.guard,
  }).find((entry) => entry.name === "soul_update");
  await assert.rejects(() => tool.execute({ content: "# bad\n" }), expectedUnavailable("coord-not-directory"));
  assert.equal(service.mutateLog.length, 0);

  // 恢复：清掉占位文件 → 自动重建协调目录 → 可写
  await fsp.unlink(occupied);
  assert.doesNotThrow(() => coord.assertWritable());
  assert.equal(coord.status().writable, true);
  assert.equal(coord.status().state, "ready");
  const written = await coord.runTransaction(async () => {
    await fsp.appendFile(target, "修复后写入\n", "utf8");
    return "ok";
  }, { timeoutMs: 2000 });
  assert.equal(written, "ok");
  assert.equal(await fsp.readFile(target, "utf8"), orig + "修复后写入\n");
  await tool.execute({ content: "# 恢复后的写入\n" });
  assert.equal(service.mutateLog.length, 1);
});

test("协调状态损坏/未知 schema/状态未知：fail-closed 且修复后恢复", async (t) => {
  const root = await tempRoot(t, "state");
  const target = path.join(root, "target.txt");
  await fsp.writeFile(target, "base\n", "utf8");
  const coord = await createWriteCoordinator({ dataRoot: root });
  t.after(() => coord.stop());

  // 1) state.json 非法 JSON
  await fsp.writeFile(coord.stateFile, "{broken json", "utf8");
  assert.throws(() => coord.assertWritable(), expectedUnavailable("state-invalid"));
  await assert.rejects(() => coord.runTransaction(async () => { throw new Error("must not run"); }, { timeoutMs: 200 }), expectedUnavailable("state-invalid"));
  assert.equal(await fsp.readFile(target, "utf8"), "base\n");

  // 修复为合法 ready 状态
  await fsp.writeFile(coord.stateFile, JSON.stringify(validState({ generation: 2 })), "utf8");
  await coord.refresh();
  assert.equal(coord.status().writable, true);
  assert.equal(coord.status().generation, 2);

  // 2) 未知 schema
  await fsp.writeFile(coord.stateFile, JSON.stringify(validState({ schema: "something-else" })), "utf8");
  assert.throws(() => coord.assertWritable(), expectedUnavailable("state-schema-unknown"));
  await assert.rejects(() => coord.runTransaction(async () => {}), expectedUnavailable("state-schema-unknown"));

  // 3) 状态不明确（recovering）：拒绝；completeRecovery 后恢复
  await fsp.writeFile(coord.stateFile, JSON.stringify(validState({ state: "recovering", generation: 3 })), "utf8");
  assert.throws(() => coord.assertWritable(), expectedUnavailable("state-not-ready"));
  let ran = false;
  await assert.rejects(() => coord.runTransaction(async () => { ran = true; }), (error) => {
    assert.equal(error.code, WRITE_COORD_UNAVAILABLE_CODE);
    assert.equal(error.details.reason, "state-not-ready");
    assert.equal(error.details.coordState, "recovering");
    return true;
  });
  assert.equal(ran, false);
  const recovered = await coord.completeRecovery();
  assert.equal(recovered.writable, true);
  assert.equal(recovered.generation, 4);
  assert.equal(recovered.state, "ready");
  assert.doesNotThrow(() => coord.assertWritable());

  // 4) 恢复未完成标记文件
  await fsp.writeFile(path.join(coord.coordDir, RECOVERY_MARKER_FILE), "pending\n", "utf8");
  assert.throws(() => coord.assertWritable(), expectedUnavailable("recovery-pending"));
  await assert.rejects(() => coord.runTransaction(async () => {}), expectedUnavailable("recovery-pending"));
  assert.equal((await coord.completeRecovery()).writable, true);
  assert.equal(await exists(path.join(coord.coordDir, RECOVERY_MARKER_FILE)), false);

  // 5) 协调目录里出现未知条目：状态不明 → 拒写；移除后恢复
  const junk = path.join(coord.coordDir, "junk.bin");
  await fsp.writeFile(junk, "junk", "utf8");
  assert.throws(() => coord.assertWritable(), expectedUnavailable("state-unknown"));
  await assert.rejects(() => coord.runTransaction(async () => { ran = true; }), expectedUnavailable("state-unknown"));
  assert.equal(ran, false);
  await fsp.unlink(junk);
  assert.doesNotThrow(() => coord.assertWritable());
  const res = await coord.runTransaction(async () => {
    await fsp.appendFile(target, "after-fix\n", "utf8");
    return 1;
  }, { timeoutMs: 2000 });
  assert.equal(res, 1);
  assert.equal(await fsp.readFile(target, "utf8"), "base\nafter-fix\n");
});

function spyFs(base, log) {
  return new Proxy(base, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      return (...args) => {
        const paths = args.filter((arg) => typeof arg === "string");
        if (paths.length > 0) log.push({ prop: String(prop), path: paths[0], paths });
        return value.apply(target, args);
      };
    },
  });
}

const ALL_RECOVERY_MARKERS = [
  RECOVERY_MARKER_FILE,
  "recovery-required",
  "recovering",
  "migration-pending",
];

test("R1 恢复：completeRecovery 清理全部 RECOVERY_MARKERS、持 .shiori-lock、走注入 io，ready 无标记幂等", async (t) => {
  const root = await tempRoot(t, "recovery-all");
  const target = path.join(root, "target.txt");
  await fsp.writeFile(target, "before\n", "utf8");
  const asyncLog = [];
  const syncLog = [];
  const io = spyFs(fsp, asyncLog);
  const syncIo = spyFs(fsSync, syncLog);
  const coord = await createWriteCoordinator({ dataRoot: root, io, syncIo, lockTimeoutMs: 150, retryMs: 10 });
  t.after(() => coord.stop());
  assert.equal(coord.status().writable, true);
  assert.equal(coord.status().generation, 1);
  const coordDir = coord.coordDir;
  const stateFile = coord.stateFile;

  // 1) 四个阻断标记任一存在都拒绝写；completeRecovery 全部清理，状态本来 ready 时不自增 generation
  for (const name of ALL_RECOVERY_MARKERS) {
    await fsp.writeFile(path.join(coordDir, name), `${name}\n`, "utf8");
  }
  assert.throws(() => coord.assertWritable(), expectedUnavailable("recovery-pending"));
  let ran = false;
  await assert.rejects(() => coord.runTransaction(async () => { ran = true; }), expectedUnavailable("recovery-pending"));
  assert.equal(ran, false);

  asyncLog.length = 0;
  const cleaned = await coord.completeRecovery();
  assert.equal(cleaned.writable, true);
  assert.equal(cleaned.generation, 1, "state 已 ready 且有标记时只清标记，不无谓自增 generation");
  for (const name of ALL_RECOVERY_MARKERS) {
    assert.equal(await exists(path.join(coordDir, name)), false, `marker ${name} must be cleared`);
  }
  assert.equal(asyncLog.some((entry) => entry.prop === "readFile" && entry.path === stateFile), true, "completeRecovery 必须经注入 asyncIo 读 state.json");
  for (const name of ALL_RECOVERY_MARKERS) {
    assert.equal(asyncLog.some((entry) => entry.prop === "unlink" && entry.path === path.join(coordDir, name)), true, `completeRecovery 必须经注入 asyncIo 清理 ${name}`);
  }
  assert.doesNotThrow(() => coord.assertWritable());

  // 2) state 已 ready 且无标记：幂等，不写 state.json、不自增 generation
  const stateBefore = await fsp.readFile(stateFile, "utf8");
  const statBefore = await fsp.stat(stateFile);
  asyncLog.length = 0;
  const noop = await coord.completeRecovery();
  assert.equal(noop.writable, true);
  assert.equal(noop.generation, 1);
  assert.equal(await fsp.readFile(stateFile, "utf8"), stateBefore);
  assert.equal((await fsp.stat(stateFile)).mtimeMs, statBefore.mtimeMs);
  const stateMutations = asyncLog.filter((entry) => (entry.prop === "writeFile" || entry.prop === "rename" || entry.prop === "unlink") && !entry.path.includes(COORD_PROBE_PREFIX));
  assert.equal(stateMutations.length, 0, "ready 无标记时 completeRecovery 不得改写/重写协调状态或标记（仅允许探针后清理）");

  // 3) markRecoveryPending 同样走注入 asyncIo；随后 completeRecovery 清理
  asyncLog.length = 0;
  const marked = await coord.markRecoveryPending("r1-injected-io");
  assert.equal(marked.writable, false);
  assert.equal(marked.reason, "recovery-pending");
  const markerPath = path.join(coordDir, RECOVERY_MARKER_FILE);
  assert.equal(asyncLog.some((entry) => entry.prop === "writeFile" && entry.path === markerPath), true, "markRecoveryPending 必须走注入 asyncIo");
  assert.equal(await exists(markerPath), true);
  const clearedAgain = await coord.completeRecovery();
  assert.equal(clearedAgain.writable, true);
  assert.equal(clearedAgain.generation, 1);
  assert.equal(await exists(markerPath), false);

  // 4) state=recovering + 全部标记：经注入 asyncIo 原子写回 ready（generation 仅 +1）并全部清理
  await fsp.writeFile(stateFile, JSON.stringify(validState({ state: "recovering", generation: 5 })), "utf8");
  for (const name of ALL_RECOVERY_MARKERS) {
    await fsp.writeFile(path.join(coordDir, name), "pending\n", "utf8");
  }
  asyncLog.length = 0;
  const recovered = await coord.completeRecovery();
  assert.equal(recovered.writable, true);
  assert.equal(recovered.state, "ready");
  assert.equal(recovered.generation, 6);
  for (const name of ALL_RECOVERY_MARKERS) {
    assert.equal(await exists(path.join(coordDir, name)), false);
  }
  assert.equal(asyncLog.some((entry) => entry.prop === "writeFile" && entry.path.startsWith(path.join(coordDir, ".state.json.tmp-"))), true, "state 重写必须走注入 asyncIo 临时文件");
  assert.equal(asyncLog.some((entry) => entry.prop === "rename" && entry.paths.includes(stateFile)), true, "state 重写必须走注入 asyncIo rename 提交");
  assert.equal(asyncLog.some((entry) => entry.prop === "unlink" && isRecoveryMarkerPath(entry.path)), true);
  assert.doesNotThrow(() => coord.assertWritable());
  assert.equal(syncLog.some((entry) => entry.prop === "readFileSync" && entry.path === stateFile), true, "assertWritable 使用注入 syncIo");

  // 5) completeRecovery 持 .shiori-lock：guard 被占时 LOCK_BUSY 拒绝且不动状态/标记
  await fsp.writeFile(stateFile, JSON.stringify(validState({ state: "recovering", generation: 7 })), "utf8");
  const heldMarker = path.join(coordDir, "recovery-required");
  await fsp.writeFile(heldMarker, "must-remain\n", "utf8");
  const beforeLock = await coord.refresh();
  assert.equal(beforeLock.writable, false);
  assert.equal(beforeLock.reason, "recovery-pending");
  const guardPath = path.join(root, ".shiori-lock.guard");
  await fsp.mkdir(guardPath);
  const t0 = Date.now();
  await assert.rejects(() => coord.completeRecovery(), (error) => error.code === "LOCK_BUSY");
  assert.ok(Date.now() - t0 >= 80, "completeRecovery 必须实际尝试获取锁直到超时");
  assert.equal(await fsp.readFile(heldMarker, "utf8"), "must-remain\n");
  assert.equal(JSON.parse(await fsp.readFile(stateFile, "utf8")).state, "recovering");
  assert.equal(coord.status().writable, false);
  await fsp.rmdir(guardPath);
  const afterLock = await coord.completeRecovery();
  assert.equal(afterLock.writable, true);
  assert.equal(afterLock.generation, 8);
  assert.equal(await exists(heldMarker), false);
});

function isRecoveryMarkerPath(filePath) {
  return ALL_RECOVERY_MARKERS.some((name) => path.basename(filePath) === name);
}

test("R2 运行期状态丢失：dataRoot / .shiori-tx / state.json 缺失 fail-closed，绝不静默重建或重置 generation", async (t) => {
  const root = await tempRoot(t, "runtime-loss");
  const target = path.join(root, "target.txt");
  await fsp.writeFile(target, "orig\n", "utf8");
  const coord = await createWriteCoordinator({ dataRoot: root });
  t.after(() => coord.stop());
  const restoreGen2 = async () => {
    await fsp.mkdir(coord.coordDir, { recursive: true });
    await fsp.writeFile(coord.stateFile, JSON.stringify(validState({ generation: 2 })), "utf8");
  };
  await fsp.writeFile(coord.stateFile, JSON.stringify(validState({ generation: 2 })), "utf8");
  await coord.refresh();
  assert.equal(coord.status().writable, true);
  assert.equal(coord.status().generation, 2);

  // 1) 运行期仅删 state.json：sync/async 均拒绝，不重建；恢复原状态文件后可继续写，generation 不降回 1
  await fsp.unlink(coord.stateFile);
  assert.throws(() => coord.assertWritable(), expectedUnavailable("state-missing"));
  assert.equal(await exists(coord.stateFile), false, "运行期 state.json 缺失不得被静默重建");
  assert.equal(await exists(coord.coordDir), true);
  let refreshed = await coord.refresh();
  assert.equal(refreshed.writable, false);
  assert.equal(refreshed.reason, "state-missing");
  assert.equal(refreshed.error.code, WRITE_COORD_UNAVAILABLE_CODE);
  assert.equal(await exists(coord.stateFile), false, "refresh 不得重建 state.json");
  let called = 0;
  await assert.rejects(() => coord.runTransaction(async () => {
    called += 1;
    await fsp.writeFile(target, "SHOULD NOT WRITE\n", "utf8");
  }), expectedUnavailable("state-missing"));
  assert.equal(called, 0);
  assert.equal(await fsp.readFile(target, "utf8"), "orig\n");
  await assert.rejects(() => coord.completeRecovery(), expectedUnavailable("state-missing"));
  assert.equal(await exists(coord.stateFile), false, "completeRecovery 也不得重建缺失 state.json");
  await restoreGen2();
  assert.doesNotThrow(() => coord.assertWritable());
  assert.equal(coord.status().generation, 2);
  await coord.runTransaction(async () => { await fsp.appendFile(target, "restored\n", "utf8"); }, { timeoutMs: 2000 });
  assert.equal(await fsp.readFile(target, "utf8"), "orig\nrestored\n");

  // 2) 运行期删整个 .shiori-tx：拒绝且不重建空骨架
  await fsp.rm(coord.coordDir, { recursive: true, force: true });
  assert.equal(await exists(coord.coordDir), false);
  assert.throws(() => coord.assertWritable(), expectedUnavailable("coord-missing"));
  assert.equal(await exists(coord.coordDir), false, "运行期协调目录缺失不得被静默重建");
  refreshed = await coord.refresh();
  assert.equal(refreshed.writable, false);
  assert.equal(refreshed.reason, "coord-missing");
  assert.equal(await exists(coord.coordDir), false);
  called = 0;
  await assert.rejects(() => coord.runTransaction(async () => {
    called += 1;
    await fsp.writeFile(target, "SHOULD NOT WRITE 2\n", "utf8");
  }), expectedUnavailable("coord-missing"));
  assert.equal(called, 0);
  assert.equal(await fsp.readFile(target, "utf8"), "orig\nrestored\n");
  await assert.rejects(() => coord.completeRecovery(), expectedUnavailable("coord-missing"));
  await assert.rejects(() => coord.markRecoveryPending("must-not-recreate"), expectedUnavailable("coord-missing"));
  assert.equal(await exists(coord.coordDir), false);
  await restoreGen2();
  assert.doesNotThrow(() => coord.assertWritable());
  assert.equal(coord.status().writable, true);
  assert.equal(coord.status().generation, 2);

  // 3) 运行期连 dataRoot 整目录被删：拒绝且不重建根/协调目录；手动恢复后无需重启即可再写
  await fsp.rm(root, { recursive: true, force: true });
  assert.equal(await exists(root), false);
  assert.throws(() => coord.assertWritable(), expectedUnavailable("coord-missing"));
  assert.equal(await exists(root), false, "运行期 dataRoot 缺失不得被重建");
  refreshed = await coord.refresh();
  assert.equal(refreshed.writable, false);
  assert.equal(refreshed.reason, "coord-missing");
  assert.equal(await exists(root), false);
  called = 0;
  await assert.rejects(() => coord.runTransaction(async () => {
    called += 1;
    await fsp.writeFile(target, "SHOULD NOT WRITE 3\n", "utf8");
  }), expectedUnavailable("coord-missing"));
  assert.equal(called, 0);
  await assert.rejects(() => coord.completeRecovery(), expectedUnavailable("coord-missing"));
  assert.equal(await exists(root), false, "completeRecovery 不得重建 dataRoot");
  await restoreGen2();
  assert.doesNotThrow(() => coord.assertWritable());
  assert.equal(coord.status().writable, true);
  assert.equal(coord.status().generation, 2);
  await coord.runTransaction(async () => { await fsp.writeFile(target, "after-root-restore\n", "utf8"); }, { timeoutMs: 2000 });
  assert.equal(await fsp.readFile(target, "utf8"), "after-root-restore\n");
});

test("协调目录不可写（EACCES 注入）：同步/异步均 fail-closed，故障解除后可写", async (t) => {
  const root = await tempRoot(t, "unwritable");
  const target = path.join(root, "target.txt");
  await fsp.writeFile(target, "orig\n", "utf8");
  const fault = { active: true };
  const io = new Proxy(fsp, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj);
      if (prop === "writeFile") {
        return async (...args) => {
          if (fault.active && String(args[0]).includes(COORD_PROBE_PREFIX)) {
            const error = new Error("simulated EACCES on coordination probe");
            error.code = "EACCES";
            throw error;
          }
          return obj.writeFile(...args);
        };
      }
      return typeof value === "function" ? value.bind(obj) : value;
    },
  });
  const syncIo = new Proxy(fsSync, {
    get(obj, prop) {
      if (prop === "openSync") {
        return (...args) => {
          if (fault.active && String(args[0]).includes(COORD_PROBE_PREFIX)) {
            const error = new Error("simulated EACCES on coordination probe");
            error.code = "EACCES";
            throw error;
          }
          return obj.openSync(...args);
        };
      }
      const value = Reflect.get(obj, prop, obj);
      return typeof value === "function" ? value.bind(obj) : value;
    },
  });
  const coord = await createWriteCoordinator({ dataRoot: root, io, syncIo });
  t.after(() => coord.stop());
  assert.equal(coord.status().writable, false);
  assert.equal(coord.status().reason, "coord-not-writable");
  assert.equal(coord.status().error.code, WRITE_COORD_UNAVAILABLE_CODE);
  assert.throws(() => coord.assertWritable(), (error) => {
    assert.equal(error.code, WRITE_COORD_UNAVAILABLE_CODE);
    assert.equal(error.details.reason, "coord-not-writable");
    assert.equal(error.details.ioCode, "EACCES");
    return true;
  });
  let ran = false;
  await assert.rejects(() => coord.runTransaction(async () => {
    ran = true;
    await fsp.writeFile(target, "bad", "utf8");
  }), expectedUnavailable("coord-not-writable"));
  assert.equal(ran, false);
  assert.equal(await fsp.readFile(target, "utf8"), "orig\n");

  fault.active = false;
  assert.doesNotThrow(() => coord.assertWritable());
  assert.equal(coord.status().writable, true);
  await coord.runTransaction(async () => {
    await fsp.writeFile(target, "healed\n", "utf8");
  }, { timeoutMs: 2000 });
  assert.equal(await fsp.readFile(target, "utf8"), "healed\n");
});

test("锁超时 / 锁归属不明 / guard 被占：LOCK_BUSY 明确拒写，原文不动，恢复后可写", async (t) => {
  const root = await tempRoot(t, "locks");
  const target = path.join(root, "target.txt");
  const orig = "lock-orig\n";
  await fsp.writeFile(target, orig, "utf8");
  const coord = await createWriteCoordinator({ dataRoot: root });
  t.after(() => coord.stop());
  const lockPath = path.join(root, ".shiori-lock");
  const guardPath = path.join(root, ".shiori-lock.guard");
  let called = 0;
  const attemptWrite = () => coord.runTransaction(async () => {
    called += 1;
    await fsp.writeFile(target, "changed", "utf8");
  }, { timeoutMs: 120, retryMs: 10 });

  // 1) 活外部持有者：锁超时
  const foreign = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  t.after(() => { try { foreign.kill(); } catch {} });
  await once(foreign, "spawn");
  const nowIso = new Date().toISOString();
  await fsp.writeFile(lockPath, JSON.stringify({
    pid: foreign.pid, token: "foreign-token", acquiredAt: nowIso,
    owner: { pid: foreign.pid, acquiredAt: nowIso, app: "shiori-other" },
  }), "utf8");
  await assert.rejects(attemptWrite, (error) => {
    assert.equal(error.code, "LOCK_BUSY");
    assert.equal(error.details.phase, "acquire");
    return true;
  });
  assert.equal(called, 0);
  assert.equal(await fsp.readFile(target, "utf8"), orig);
  foreign.kill();
  await once(foreign, "exit");
  // 死主残留锁由 withLock 在锁内回收，随后正常提交
  await coord.runTransaction(async () => { await fsp.writeFile(target, "after-dead-owner\n", "utf8"); }, { timeoutMs: 2000, retryMs: 10 });
  assert.equal(await fsp.readFile(target, "utf8"), "after-dead-owner\n");
  assert.equal(await exists(lockPath), false);
  await fsp.writeFile(target, orig, "utf8");

  // 2) 畸形锁 / 缺 token：归属不明 → 不回收、不覆盖，超时拒绝
  for (const raw of ["not json at all", JSON.stringify({ pid: process.pid, acquiredAt: nowIso }), JSON.stringify({ pid: process.pid, token: "", acquiredAt: nowIso })]) {
    await fsp.writeFile(lockPath, raw, "utf8");
    await assert.rejects(attemptWrite, (error) => {
      assert.equal(error.code, "LOCK_BUSY");
      assert.equal(error.details.phase, "acquire");
      return true;
    });
    assert.equal(called, 0);
    assert.equal(await fsp.readFile(target, "utf8"), orig);
    assert.equal(await fsp.readFile(lockPath, "utf8"), raw, "归属不明的锁绝不能被静默删除/改写");
  }
  await fsp.unlink(lockPath);
  assert.doesNotThrow(() => coord.assertWritable());

  // 3) guard 被占（可能有活持有者正在临界区）：等待到超时 → 拒绝；释放后被占恢复
  await fsp.mkdir(guardPath);
  await assert.rejects(attemptWrite, (error) => {
    assert.equal(error.code, "LOCK_BUSY");
    assert.equal(error.details.phase, "guard-acquire");
    return true;
  });
  assert.equal(called, 0);
  assert.equal(await fsp.readFile(target, "utf8"), orig);
  await fsp.rmdir(guardPath);
  await coord.runTransaction(async () => { await fsp.writeFile(target, "after-guard-release\n", "utf8"); }, { timeoutMs: 2000, retryMs: 10 });
  assert.equal(await fsp.readFile(target, "utf8"), "after-guard-release\n");
  assert.equal(await exists(lockPath), false);
  assert.equal(await exists(guardPath), false);
});

// ── 真子进程：并发写不同目标 + 思考不阻塞 ──────────────────────────────────

const RUNNER_SOURCE = [
  "import { promises as fsp } from 'node:fs';",
  "import path from 'node:path';",
  "import readline from 'node:readline';",
  "const { createWriteCoordinator } = await import(process.env.SHIRI07_COORD_URL);",
  "const [root, tag, mode = 'transaction'] = process.argv.slice(2);",
  "const coord = await createWriteCoordinator({ dataRoot: root, writeMode: mode });",
  "const reply = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
  "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
  "const st = coord.status();",
  "reply({ tag: 'ready', name: tag, mode: coord.mode, writable: st.writable, reason: st.reason, error: st.error });",
  "const rl = readline.createInterface({ input: process.stdin });",
  "let queue = Promise.resolve();",
  "rl.on('line', (line) => {",
  "  const parts = line.trim().split(/\\s+/);",
  "  if (parts.length === 0 || parts[0] === '') return;",
  "  queue = queue.then(async () => {",
  "    const cmd = parts[0];",
  "    if (cmd === 'exit') { await coord.stop(); reply({ tag: 'bye', name: tag }); rl.close(); process.exit(0); }",
  "    if (cmd === 'status') { reply({ tag: 'status', name: tag, status: coord.status() }); return; }",
  "    if (cmd === 'assert') {",
  "      try { coord.assertWritable(); reply({ tag: 'assert', name: tag, ok: true }); }",
  "      catch (e) { reply({ tag: 'assert', name: tag, ok: false, code: e.code, reason: e.details?.reason }); }",
  "      return;",
  "    }",
  "    if (cmd === 'think') {",
  "      const ms = Number(parts[1] || 500); reply({ tag: 'think-start', name: tag, ms }); await sleep(ms); reply({ tag: 'think-done', name: tag, ms }); return;",
  "    }",
  "    if (cmd === 'write') {",
  "      const target = parts[1]; const content = parts.slice(2).join(' '); const started = Date.now();",
  "      try {",
  "        const res = await coord.runTransaction(async () => {",
  "          await sleep(150);",
  "          const file = path.join(root, target);",
  "          await fsp.mkdir(path.dirname(file), { recursive: true });",
  "          await fsp.appendFile(file, content + '\\n', 'utf8');",
  "          return { bytes: Buffer.byteLength(await fsp.readFile(file, 'utf8')) };",
  "        }, { timeoutMs: 5000, retryMs: 10 });",
  "        reply({ tag: 'write', name: tag, ok: true, elapsedMs: Date.now() - started, bytes: res.bytes });",
  "      } catch (e) {",
  "        reply({ tag: 'write', name: tag, ok: false, elapsedMs: Date.now() - started, code: e.code, reason: e.details?.reason });",
  "      }",
  "      return;",
  "    }",
  "    reply({ tag: 'unknown', name: tag, cmd });",
  "  }).catch((e) => reply({ tag: 'error', name: tag, message: String(e?.message ?? e) }));",
  "});",
  ""
].join("\n");

function startRunner(t, script, root, tag, mode = "transaction") {
  const child = spawn(process.execPath, [script, root, tag, mode], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, SHIRI07_COORD_URL: COORD_URL },
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const replies = [];
  const waiters = [];
  let buffer = "";
  let exited = false;
  const exitPromise = once(child, "exit");
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.length === 0) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      const waiter = waiters.shift();
      if (waiter !== undefined) { waiter.resolve(message); } else { replies.push(message); }
    }
  });
  child.on("exit", () => {
    exited = true;
    while (waiters.length > 0) waiters.shift().reject(new Error(`runner ${tag} exited (stderr: ${stderr})`));
  });
  function next(timeoutMs = 8000) {
    if (replies.length > 0) return Promise.resolve(replies.shift());
    if (exited) return Promise.reject(new Error(`runner ${tag} already exited (stderr: ${stderr})`));
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (message) => { clearTimeout(timer); resolve(message); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      };
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`runner ${tag} did not reply within ${timeoutMs}ms (stderr: ${stderr})`));
      }, timeoutMs);
      waiters.push(waiter);
    });
  }
  async function send(command) {
    child.stdin.write(command + "\n");
    return next();
  }
  async function close() {
    if (!exited) {
      try { child.stdin.write("exit\n"); } catch { /* ignore */ }
      try { await next(3000); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
      await exitPromise.catch(() => {});
    }
  }
  t.after(close);
  return { child, next, send, close, stderr: () => stderr };
}

test("真子进程：多健康进程并发写不同目标，且一端长时间思考不阻塞另一端", async (t) => {
  const root = await tempRoot(t, "concurrent");
  const script = path.join(root, "runner.mjs");
  await fsp.writeFile(script, RUNNER_SOURCE, "utf8");
  const a = startRunner(t, script, root, "A");
  const b = startRunner(t, script, root, "B");
  const readyA = await a.next();
  const readyB = await b.next();
  assert.equal(readyA.tag, "ready");
  assert.equal(readyA.writable, true, `A ready failed: reason=${readyA.reason} error=${JSON.stringify(readyA.error)}`);
  assert.equal(readyB.tag, "ready");
  assert.equal(readyB.writable, true, `B ready failed: reason=${readyB.reason} error=${JSON.stringify(readyB.error)}`);
  assert.equal(readyA.mode, "transaction");
  assert.equal(await exists(path.join(root, ".shiori-seats")), false, "两个 transaction 进程都不占长期座位");

  // 并发短提交：两个进程同时写不同目标，均应成功
  const [wa, wb] = await Promise.all([
    a.send("write targets/a.txt A1"),
    b.send("write targets/b.txt B1"),
  ]);
  assert.equal(wa.ok, true, JSON.stringify(wa));
  assert.equal(wb.ok, true, JSON.stringify(wb));
  assert.equal(await fsp.readFile(path.join(root, "targets/a.txt"), "utf8"), "A1\n");
  assert.equal(await fsp.readFile(path.join(root, "targets/b.txt"), "utf8"), "B1\n");
  assert.equal(await exists(path.join(root, ".shiori-lock")), false);

  // A 进入长时间思考（不持任何写权/锁）；B 仍能立刻完成写入
  const thinkStart = await a.send("think 1800");
  assert.equal(thinkStart.tag, "think-start");
  const t0 = Date.now();
  const wb2 = await b.send("write targets/b.txt B2");
  const elapsed = Date.now() - t0;
  assert.equal(wb2.ok, true, JSON.stringify(wb2));
  assert.ok(elapsed < 1200, `B should not wait for A's thinking; elapsed=${elapsed}ms`);
  assert.ok(wb2.elapsedMs < 1200, `B transaction should stay short; elapsedMs=${wb2.elapsedMs}`);
  const thinkDone = await a.next();
  assert.equal(thinkDone.tag, "think-done");
  assert.equal(await fsp.readFile(path.join(root, "targets/b.txt"), "utf8"), "B1\nB2\n");
  const wa2 = await a.send("write targets/a.txt A2");
  assert.equal(wa2.ok, true, JSON.stringify(wa2));
  assert.equal(await fsp.readFile(path.join(root, "targets/a.txt"), "utf8"), "A1\nA2\n");
  const statusA = await a.send("status");
  assert.equal(statusA.status.mode, "transaction");
  assert.equal(statusA.status.writable, true);
  assert.equal(statusA.status.state, "ready");
  await Promise.all([a.close(), b.close()]);
  assert.equal(await exists(path.join(root, ".shiori-seats")), false);
});

// ── writeMode:"seat" 回退与入口兼容 ───────────────────────────────────────

test("writeMode:\"seat\" 保留 0.6 回退；createSeatGuard 可显式切换 transaction", async (t) => {
  const rootSeat = await tempRoot(t, "seat-fallback");
  const coord = await createWriteCoordinator({ dataRoot: rootSeat, writeMode: "seat" });
  t.after(() => coord.stop());
  assert.equal(coord.mode, "seat");
  assert.equal(coord.status().mode, "seat");
  assert.equal(await exists(coord.seat.registry.file), true, "seat 回退仍占 .shiori-seats 长期座位");
  assert.equal(coord.seat.status().writable, true);
  assert.equal(await exists(path.join(rootSeat, WRITE_COORD_DIR_NAME)), false, "seat 模式不建 transaction 协调目录");
  const target = path.join(rootSeat, "seat-target.txt");
  await coord.runTransaction(async () => { await fsp.writeFile(target, "seat-ok\n", "utf8"); }, { timeoutMs: 2000 });
  assert.equal(await fsp.readFile(target, "utf8"), "seat-ok\n");
  await coord.stop();
  assert.equal(await exists(coord.seat.registry.file), false);

  const rootTx = await tempRoot(t, "seat-compat-tx");
  const compat = await createSeatGuard({ dataRoot: rootTx, writeMode: "transaction" });
  t.after(() => compat.stop());
  assert.equal(compat.coordinator.mode, "transaction");
  assert.equal(compat.registry, null);
  assert.equal(compat.status().mode, "transaction");
  assert.equal(compat.degraded, false);
  assert.equal(await exists(path.join(rootTx, ".shiori-seats")), false, "transaction 分支不占座位");
  assert.equal(await exists(path.join(rootTx, WRITE_COORD_DIR_NAME)), true);
  assert.doesNotThrow(() => compat.guard.assertWritable());
  await compat.stop();

  // 默认 createSeatGuard 仍为 0.6 回退（既有 seat.test.mjs 锁定的行为）
  const rootDefault = await tempRoot(t, "seat-default");
  const seatDefault = await createSeatGuard({ dataRoot: rootDefault });
  t.after(() => seatDefault.stop());
  assert.equal(seatDefault.status().seat.announced, true);
  assert.equal(await exists(seatDefault.registry.file), true);
  await seatDefault.stop();

  assert.throws(() => normalizeWriteMode("nope"), TypeError);
  await assert.rejects(() => createWriteCoordinator({ dataRoot: rootTx, writeMode: "nope" }), TypeError);
  await assert.rejects(() => createSeatGuard({ dataRoot: rootTx, writeMode: "nope" }), TypeError);
});

test("R4 createSeatGuard(transaction) 兼容入口透传 io/syncIo/lockTimeoutMs/retryMs", async (t) => {
  const root = await tempRoot(t, "seat-passthrough");
  const asyncLog = [];
  const syncLog = [];
  const io = spyFs(fsp, asyncLog);
  const syncIo = spyFs(fsSync, syncLog);
  const compat = await createSeatGuard({
    dataRoot: root,
    writeMode: "transaction",
    io,
    syncIo,
    lockTimeoutMs: 180,
    retryMs: 10,
  });
  t.after(() => compat.stop());
  assert.equal(compat.status().writable, true);
  assert.equal(asyncLog.some((entry) => entry.prop === "rename" && entry.paths.some((p) => path.basename(p) === "state.json")), true, "事务初始化应经透传的注入 async io 原子落成 state.json");
  assert.equal(asyncLog.some((entry) => entry.prop === "rename" && entry.paths.includes(compat.coordinator.coordDir)), true, "事务初始化应经透传的注入 async io 整目录原子发布协调目录");
  assert.equal(asyncLog.some((entry) => entry.prop === "mkdir" && path.dirname(entry.path) === path.dirname(compat.coordinator.coordDir)), true, "事务初始化应经透传的注入 async io 建协调临时目录");
  asyncLog.length = 0;
  syncLog.length = 0;
  compat.guard.assertWritable();
  assert.equal(asyncLog.length, 0, "同步 assertWritable 不应调用异步 io");
  assert.equal(syncLog.some((entry) => entry.prop === "readFileSync" && entry.path === compat.coordinator.stateFile), true, "assertWritable 应经透传的注入 syncIo");
  assert.equal(syncLog.some((entry) => entry.prop === "lstatSync" && entry.path === compat.coordinator.coordDir), true);

  // 锁被占时以透传的 lockTimeoutMs=180 超时拒绝（若仍用默认 10000ms，本测试会远超上限）
  const guardPath = path.join(root, ".shiori-lock.guard");
  await fsp.mkdir(guardPath);
  let ran = false;
  const t0 = Date.now();
  await assert.rejects(() => compat.coordinator.runTransaction(async () => { ran = true; }), (error) => {
    assert.equal(error.code, "LOCK_BUSY");
    assert.equal(error.details.phase, "guard-acquire");
    assert.equal(error.details.writeMode, "transaction");
    return true;
  });
  const elapsed = Date.now() - t0;
  assert.equal(ran, false);
  assert.ok(elapsed >= 100, `应等待透传的 lockTimeoutMs 才超时，elapsed=${elapsed}ms`);
  assert.ok(elapsed < 2500, `必须使用透传的 lockTimeoutMs（180ms）而非默认 10000ms，elapsed=${elapsed}ms`);
  await fsp.rmdir(guardPath);

  // 故障解除后同一入口默认选项直接可写（不再传 timeoutMs，仍按透传的短超时/重试完成）
  const marker = path.join(root, "seat-tx.txt");
  await compat.coordinator.runTransaction(async () => { await fsp.writeFile(marker, "ok\n", "utf8"); });
  assert.equal(await fsp.readFile(marker, "utf8"), "ok\n");
});

// ── readonly-guard failureMode:"closed"（供 transaction fail-closed 复用）────

test("createReadonlyGuard failureMode:\"closed\"：不可用/抛错立刻只读，恢复按滞回；默认 open 兼容", async () => {
  let t = 0;
  let mode = "throw";
  const probe = async () => {
    if (mode === "throw") throw Object.assign(new Error("boom"), { code: "EIO" });
    if (mode === "unavail") return { held: false, owner: null, unavailable: true, reason: "SEAT_DOWN" };
    return { held: false, owner: null };
  };
  const guard = createReadonlyGuard({ probe, intervalMs: 50, holdMs: 0, releaseMs: 100, now: () => t, failureMode: "closed" });
  assert.equal(guard.status().failureMode, "closed");
  assert.equal(guard.status().writable, true);
  await guard.poll();
  assert.equal(guard.status().writable, false);
  assert.equal(guard.status().readonly, true);
  assert.equal(guard.status().holder.unavailable, true);
  assert.equal(guard.status().holder.reason, "EIO");
  assert.throws(() => guard.assertWritable(), (error) => {
    assert.equal(error.code, "HOST_LOCKED");
    assert.equal(error.details.holder.reason, "EIO");
    return true;
  });
  mode = "unavail";
  await guard.poll();
  assert.equal(guard.status().readonly, true);
  assert.equal(guard.status().holder.reason, "SEAT_DOWN");
  mode = "ok";
  await guard.poll();
  assert.equal(guard.status().readonly, true, "刚恢复成功一次，释放滞回未满仍只读");
  t += 99;
  await guard.poll();
  assert.equal(guard.status().readonly, true, "释放 < releaseMs 不恢复");
  t += 1;
  await guard.poll();
  assert.equal(guard.status().writable, true);
  assert.doesNotThrow(() => guard.assertWritable());
  guard.stop();

  // 默认 open：既有 lock-owner / seat 测试锁定的 0.6 fail-open 语义不变
  mode = "throw";
  const open = createReadonlyGuard({ probe, intervalMs: 50, now: () => t });
  assert.equal(open.status().failureMode, "open");
  await open.poll();
  assert.equal(open.status().writable, true);
  mode = "unavail";
  await open.poll();
  assert.equal(open.status().writable, true);
  assert.throws(() => createReadonlyGuard({ probe, failureMode: "nope" }), TypeError);
  // 纯状态机 forceReadonly 也保持纯函数可测
  const machine = createReadonlyStateMachine({ holdMs: 0, releaseMs: 50, now: () => t });
  assert.equal(machine.status().writable, true);
  const forced = machine.forceReadonly({ unavailable: true, reason: "DOWN" });
  assert.equal(forced.writable, false);
  assert.equal(forced.holder.reason, "DOWN");
  const err = writeCoordinationUnavailable("probe", "msg", { extra: 1 });
  assert.equal(err.code, WRITE_COORD_UNAVAILABLE_CODE);
  assert.equal(err.details.reason, "probe");
  assert.equal(err.details.extra, 1);
});

// ── H5 回归：并发首次初始化绝不覆盖已有状态，且双进程冷启动 0 失败 ──────────

test("H5 回归：异步首次初始化 rename 暂停后放行，不覆盖另一端已开始的 committing 状态（含无 rm mock io）", async (t) => {
  const root = await tempRoot(t, "h5-async-race");
  const gate = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  // 故意不提供 io.rm，覆盖落败方无 rm 时的逐项 unlink + rmdir 清理回退。
  const io = {
    realpath: (...a) => fsp.realpath(...a),
    lstat: (...a) => fsp.lstat(...a),
    mkdir: (...a) => fsp.mkdir(...a),
    readdir: (...a) => fsp.readdir(...a),
    readFile: (...a) => fsp.readFile(...a),
    writeFile: (...a) => fsp.writeFile(...a),
    unlink: (...a) => fsp.unlink(...a),
    rmdir: (...a) => fsp.rmdir(...a),
    link: (...a) => fsp.link(...a),
    async rename(from, to) {
      if (path.basename(to) === "state.json") {
        waiting.resolve();
        await gate.promise;
      }
      return fsp.rename(from, to);
    },
  };
  const slow = createWriteCoordinator({ dataRoot: root, io });
  let timer;
  try {
    await Promise.race([
      waiting.promise,
      slow.then(() => { throw new Error("slow initializer resolved before rename hook"); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout waiting for rename hook")), 8000); }),
    ]);
    const fast = await createWriteCoordinator({ dataRoot: root });
    t.after(() => fast.stop());
    assert.equal(fast.status().writable, true);

    const tx = await openTxCoordinator({ root });
    await withLock(root, { timeoutMs: 2000 }, async () => {
      await tx.beginCommit({ operationId: "h5-in-progress", scopeId: "alpha" });
      const before = await tx.readState();
      assert.equal(before.status, "committing");
      gate.resolve();
      const first = await slow;
      t.after(() => first.stop());
      assert.equal(first.status().writable, false);
      assert.equal(first.status().reason, "state-not-ready");
      const after = await tx.readState();
      assert.equal(after.status, "committing");
      assert.equal(after.operationId, "h5-in-progress");
    });
    const rootEntries = await fsp.readdir(root);
    assert.equal(rootEntries.some((name) => name.startsWith(".shiori-tx.init-")), false, "落败方必须清理临时初始化目录");
  } finally {
    clearTimeout(timer);
    gate.resolve();
    await slow.catch(() => {});
  }
});

test("H5 回归：同步首次冷启（assertWritable）经整目录原子发布，并发竞争下绝不覆盖赢家已进入 committing 的 state.json", async (t) => {
  for (const disableRm of [false, true]) {
    const root = await tempRoot(t, `h5-sync-cold-${disableRm ? "fallback-rm" : "rm"}`);
    const realRoot = await fsp.realpath(root);
    const txDir = path.join(realRoot, WRITE_COORD_DIR_NAME);
    // 先放占位文件让构造期 fail-closed（runtime.initialized 保持 false），随后删除占位文件使 .shiori-tx 尚不存在，触发同步首次冷启。
    await fsp.writeFile(txDir, "placeholder", "utf8");
    let injected = false;
    const syncIo = new Proxy(fsSync, {
      get(target, prop) {
        if (disableRm && prop === "rmSync") return undefined;
        if (prop === "renameSync") {
          return (src, dst) => {
            if (!injected && path.resolve(String(dst)) === path.resolve(txDir)) {
              injected = true;
              const winnerDir = path.join(realRoot, `.winner-tx-${Date.now()}`);
              fsSync.mkdirSync(winnerDir);
              fsSync.mkdirSync(path.join(winnerDir, "receipts"));
              fsSync.writeFileSync(path.join(winnerDir, "state.json"), JSON.stringify({
                version: 1, seq: 3, status: "committing", operationId: "sync-winner", updatedAt: new Date().toISOString(),
              }, null, 2) + "\n", "utf8");
              fsSync.renameSync(winnerDir, txDir);
            }
            return target.renameSync(src, dst);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const coord = await createWriteCoordinator({ dataRoot: root, syncIo });
    t.after(() => coord.stop());
    assert.equal(coord.status().writable, false);
    assert.equal(coord.status().reason, "coord-not-directory");
    await fsp.unlink(txDir);

    assert.throws(() => coord.assertWritable(), expectedUnavailable("state-not-ready"));
    assert.equal(injected, true);
    const onDisk = JSON.parse(await fsp.readFile(path.join(txDir, "state.json"), "utf8"));
    assert.equal(onDisk.status, "committing");
    assert.equal(onDisk.operationId, "sync-winner");
    assert.equal(onDisk.seq, 3);
    const rootEntries = await fsp.readdir(realRoot);
    assert.equal(rootEntries.some((name) => name.startsWith(".shiori-tx.init-")), false, "同步冷启落败方必须清理临时初始化目录");
  }

  // 无竞争时：同步首次冷启应经 initCoordDirSync 原子发布 receipts + state.json 并进入 ready
  const cleanRoot = await tempRoot(t, "h5-sync-cold-clean");
  const cleanTxDir = path.join(cleanRoot, WRITE_COORD_DIR_NAME);
  await fsp.writeFile(cleanTxDir, "placeholder", "utf8");
  const cleanCoord = await createWriteCoordinator({ dataRoot: cleanRoot });
  t.after(() => cleanCoord.stop());
  assert.equal(cleanCoord.status().writable, false);
  await fsp.unlink(cleanTxDir);
  assert.doesNotThrow(() => cleanCoord.assertWritable());
  assert.equal(cleanCoord.status().writable, true);
  assert.equal(cleanCoord.status().state, "ready");
  assert.equal((await fsp.readdir(cleanCoord.coordDir)).sort().join(","), "receipts,state.json");
  assert.equal((await fsp.readdir(cleanRoot)).some((name) => name.startsWith(".shiori-tx.init-")), false);
});

test("J5 回归：已有 .shiori-tx 目录（含回执或空目录）丢失 state.json 时，新实例异步与同步路径均 fail-closed 拒写", async (t) => {
  for (const kind of ["with-receipts", "empty-dir"]) {
    const root = await tempRoot(t, `j5-restart-missing-${kind}`);
    const target = path.join(root, "core.md");
    await fsp.writeFile(target, "original-content\n", "utf8");
    const txDir = path.join(root, WRITE_COORD_DIR_NAME);
    const stateFile = path.join(txDir, "state.json");
    let savedStateRaw = null;
    let savedSeq = null;
    let receiptName = null;

    if (kind === "with-receipts") {
      const tx = await openTxCoordinator({ root });
      await withLock(root, { timeoutMs: 2000 }, async () => {
        for (const [idx, opId] of ["j5-op-1", "j5-op-2"].entries()) {
          await tx.beginCommit({ operationId: opId, scopeId: "alpha" });
          await tx.writeReceipt({
            version: 1,
            operationId: opId,
            status: "committed",
            payloadHash: `hash-${idx + 1}`,
            scopeId: "alpha",
            generation: idx + 1,
            finalizedAt: new Date().toISOString(),
          });
          await tx.finishIdle({ lastOperationId: opId, lastGeneration: idx + 1 });
        }
      });
      savedStateRaw = await fsp.readFile(stateFile, "utf8");
      savedSeq = JSON.parse(savedStateRaw).seq;
      assert.ok(savedSeq >= 4, `expected seq >= 4, got ${savedSeq}`);
      const receipts = await fsp.readdir(path.join(txDir, "receipts"));
      assert.ok(receipts.length >= 2);
      receiptName = receipts[0];
      await fsp.unlink(stateFile);
    } else {
      await fsp.mkdir(txDir);
    }

    // 模拟进程重启后的全新 write-coordinator 实例（runtime.initialized 初始为 false）
    const coord = await createWriteCoordinator({ dataRoot: root });
    t.after(() => coord.stop());
    assert.equal(coord.status().writable, false);
    assert.equal(coord.status().reason, "state-missing");
    assert.equal(coord.status().error.code, WRITE_COORD_UNAVAILABLE_CODE);
    assert.equal(await exists(stateFile), false, `${kind}: 构造期 refresh 绝不得重建缺失的 state.json`);

    // 同步 assertWritable 必须 fail-closed 报 state-missing 且不重建 state.json
    assert.throws(() => coord.assertWritable(), expectedUnavailable("state-missing"));
    assert.equal(await exists(stateFile), false, `${kind}: assertWritable 绝不得重建缺失的 state.json`);

    // 异步 refresh / verify / runTransaction / completeRecovery 均必须 fail-closed 且不动业务文件
    const refreshed = await coord.refresh();
    assert.equal(refreshed.writable, false);
    assert.equal(refreshed.reason, "state-missing");
    await assert.rejects(() => coord.verify(), expectedUnavailable("state-missing"));
    let ran = 0;
    await assert.rejects(() => coord.runTransaction(async () => {
      ran += 1;
      await fsp.writeFile(target, "SHOULD NOT OVERWRITE\n", "utf8");
    }, { timeoutMs: 2000 }), expectedUnavailable("state-missing"));
    assert.equal(ran, 0);
    await assert.rejects(() => coord.completeRecovery(), expectedUnavailable("state-missing"));
    assert.equal(await exists(stateFile), false, `${kind}: 任何检查/恢复路径绝不得重建缺失的 state.json`);
    assert.equal(await fsp.readFile(target, "utf8"), "original-content\n");

    if (kind === "with-receipts") {
      assert.equal(await exists(path.join(txDir, "receipts", receiptName)), true, "原有回执现场必须完整保留");
      // 恢复原 state.json 后，无需重启自动恢复可写且保留原 seq（generation = seq + 1）
      await fsp.writeFile(stateFile, savedStateRaw, "utf8");
      assert.doesNotThrow(() => coord.assertWritable());
      assert.equal(coord.status().writable, true);
      assert.equal(coord.status().generation, savedSeq + 1);
      await coord.runTransaction(async () => {
        await fsp.appendFile(target, "after-restore\n", "utf8");
      }, { timeoutMs: 2000 });
      assert.equal(await fsp.readFile(target, "utf8"), "original-content\nafter-restore\n");
    }
  }
});

test("H5 回归：双进程同时冷启动 16 轮全部 writable:true（0 失败）", async (t) => {
  const dir = await tempRoot(t, "h5-dual-cold");
  const childScript = path.join(dir, "cold-child.mjs");
  await fsp.writeFile(
    childScript,
    `import { createWriteCoordinator } from ${JSON.stringify(COORD_URL)};\n`
    + `const c = await createWriteCoordinator({ dataRoot: process.argv[2] });\n`
    + `console.log(JSON.stringify(c.status()));\n`
    + `await c.stop();\n`,
    "utf8",
  );
  const runChild = (root) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [childScript, root], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) reject(new Error(`child exit ${code}: ${err}`));
      else resolve(JSON.parse(out));
    });
  });
  const failures = [];
  for (let i = 0; i < 16; i += 1) {
    const root = path.join(dir, `pair-${i}`);
    await fsp.mkdir(root);
    const pair = await Promise.all([runChild(root), runChild(root)]);
    for (const status of pair) {
      if (!status.writable) failures.push({ round: i, reason: status.reason, error: status.error });
    }
    const entries = await fsp.readdir(root);
    assert.equal(entries.some((name) => name.startsWith(".shiori-tx.init-")), false, `round ${i} left init temp dir`);
  }
  assert.deepEqual(failures, []);
});

test("约束五回归：并发 createVersionGuard 首次初始化空库不争用且不覆盖清单", async (t) => {
  for (let i = 0; i < 6; i += 1) {
    const root = await tempRoot(t, `vg-concurrent-${i}`);
    const [g1, g2] = await Promise.all([
      createVersionGuard({ dataRoot: root, heartbeatMs: 1000, staleMs: 3000, takeoverMs: 10000 }),
      createVersionGuard({ dataRoot: root, heartbeatMs: 1000, staleMs: 3000, takeoverMs: 10000 }),
    ]);
    t.after(async () => {
      await g1.stop().catch(() => {});
      await g2.stop().catch(() => {});
    });
    assert.equal(g1.status().writable, true);
    assert.equal(g2.status().writable, true);
    assert.equal(g1.status().manifest.createdAt, g2.status().manifest.createdAt);
    await g1.stop();
    await g2.stop();
  }
});

test("C-BUG-01 回归：并发正常提交持锁且 state.json 为 committing 时，runTransaction 与 assertWritable 等待锁释放后成功", async (t) => {
  const root = await tempRoot(t, "cbug01-live-commit");
  const tx = await openTxCoordinator({ root });
  assert.equal((await tx.readState()).status, "idle");

  const lockUrl = pathToFileURL(path.join(HERE, "../../src/storage/lockfile.mjs")).href;
  const txUrl = pathToFileURL(path.join(HERE, "../../src/storage/tx-coordinator.mjs")).href;
  const holderCode = [
    `import { withLock } from ${JSON.stringify(lockUrl)};`,
    `import { createTxCoordinator } from ${JSON.stringify(txUrl)};`,
    `const root = process.argv[1];`,
    `const tx = createTxCoordinator({ root });`,
    `await withLock(root, { timeoutMs: 10000, retryMs: 20 }, async () => {`,
    `  await tx.beginCommit({ operationId: "op-cbug01-live", scopeId: "amber" });`,
    `  process.stdout.write("COMMITTING\\n");`,
    `  await new Promise((r) => setTimeout(r, 300));`,
    `  await tx.finishIdle({ lastOperationId: "op-cbug01-live", lastGeneration: 1 });`,
    `});`,
  ].join("\n");

  const runLiveHolder = async () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", holderCode, root], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
    await new Promise((resolve, reject) => {
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => {
        out += d.toString("utf8");
        if (out.includes("COMMITTING")) resolve();
      });
      child.stderr.on("data", (d) => { err += d.toString("utf8"); });
      child.on("error", reject);
      child.on("close", (code) => {
        if (!out.includes("COMMITTING")) reject(new Error(`holder exited early (${code}): ${err}`));
      });
    });
    return child;
  };

  // 1) runTransaction 必须排队等待锁释放后在锁内复核并执行
  const holder1 = await runLiveHolder();
  const wc = await createWriteCoordinator({ dataRoot: root, lockTimeoutMs: 5000, retryMs: 20 });
  t.after(() => wc.stop());
  let ran = false;
  const out = await wc.runTransaction(async () => {
    ran = true;
    return "committed-after-wait";
  });
  if (holder1.exitCode === null) await once(holder1, "close");
  assert.equal(ran, true);
  assert.equal(out, "committed-after-wait");
  assert.equal(wc.status().writable, true);

  // 2) assertWritable 遇到他进程持锁正常 committing 时短暂等待后通过
  const holder2 = await runLiveHolder();
  assert.doesNotThrow(() => wc.assertWritable());
  if (holder2.exitCode === null) await once(holder2, "close");
  assert.equal(wc.status().writable, true);
});

test("C-BUG-01 回归：崩溃残留 committing（无活持有者）与同步 readFileSync 瞬时 EPERM/EBUSY 重试", async (t) => {
  const root = await tempRoot(t, "cbug01-crash-and-retry");
  const tx = await openTxCoordinator({ root });
  await tx.beginCommit({ operationId: "op-crashed", scopeId: "amber" });

  // 无活持有者（模拟提交中途 SIGKILL 崩溃）：assertWritable 与 runTransaction 必须立即 fail-closed
  const wc = await createWriteCoordinator({ dataRoot: root, lockTimeoutMs: 2000, retryMs: 20 });
  t.after(() => wc.stop());
  assert.equal(wc.status().writable, false);
  assert.throws(() => wc.assertWritable(), expectedUnavailable("state-not-ready"));
  let ran = false;
  await assert.rejects(() => wc.runTransaction(async () => { ran = true; }), expectedUnavailable("state-not-ready"));
  assert.equal(ran, false);

  // 恢复到 idle 后，测试 readExistingStateSync 在遇到 Windows 瞬时 EPERM/EBUSY 时自动重试成功
  await tx.finishIdle({ lastOperationId: "op-crashed", lastGeneration: 1 });
  let injectedErrors = 0;
  const flakySyncIo = new Proxy(fsSync, {
    get(target, prop) {
      if (prop === "readFileSync") {
        return (...args) => {
          if (String(args[0]).endsWith("state.json") && injectedErrors < 2) {
            injectedErrors += 1;
            const err = new Error("transient sharing violation");
            err.code = injectedErrors === 1 ? "EPERM" : "EBUSY";
            throw err;
          }
          return target.readFileSync(...args);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const wcRetry = await createWriteCoordinator({ dataRoot: root, syncIo: flakySyncIo });
  t.after(() => wcRetry.stop());
  assert.doesNotThrow(() => wcRetry.assertWritable());
  assert.equal(injectedErrors, 2, "readExistingStateSync 应对瞬时 EPERM/EBUSY 重试直至成功");
  assert.equal(wcRetry.status().writable, true);
});

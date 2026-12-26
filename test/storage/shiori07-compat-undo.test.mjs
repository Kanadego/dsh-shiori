// Shiori 0.7-03 · T13 版本隔离与撤销守卫测试。
//
// 覆盖：
// A. 0.6 旧库识别、0.7 守卫拒绝未迁旧库直写且不改旧库；upgradeLibraryCopy 独立副本；
// B. 0.7 清单/0.6 可识别哨兵（活 pid + 最早 startedAt）校验：缺失/损坏/升级未完成 fail-closed，
//    心跳自动恢复；停止后拒绝；
// C. 真实隔离演练：冻结的 0.6 旧端子进程（复刻 0.6 seat + readonly 协议）先写升级副本，
//    0.7 守卫安装哨兵后旧端立即转只读并 HOST_LOCKED 拒写、文件内容不变；
//    新起 0.6 子进程误指 0.7 新库同样只读拒写；指向旧源库仍可写且升级副本不变；
// D. undo-guard：依赖注入读写 + CAS 提交，记录已提交基准；撤销校验版本、回退并落盘；
//    重复撤销幂等不提交；另一端已改/竞争窗口 REVISION_CONFLICT 明确拒写且不覆盖、保留被拒记录。

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fsSync from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  createVersionGuard,
  inspectLibrary,
  upgradeLibraryCopy,
  LIBRARY_MANIFEST_FILE,
  LIBRARY_MANIFEST_SCHEMA,
  LIBRARY_PRODUCT_VERSION,
  LIBRARY_FORMAT_VERSION,
  SENTINEL_INSTANCE_PREFIX,
  SENTINEL_STARTED_AT,
  UPGRADE_REQUIRED_CODE,
  LIBRARY_STATE_UNKNOWN_CODE,
} from "../../src/storage/version-guard.mjs";
import {
  createUndoGuard,
  UNDO_RECORD_SCHEMA,
  UNDO_RECORD_STATUS,
  UNDO_RECORD_DIR_NAME,
} from "../../src/host/undo-guard.mjs";
import { revisionConflict } from "../../src/storage/errors.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

async function tempRoot(t, name) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `shiori07-compat-${name}-`));
  t.after(() => fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {}));
  return dir;
}

async function exists(file) {
  try { await fsp.access(file); return true; } catch { return false; }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeoutMs = 4000, intervalMs = 25, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ""}`);
}

async function snapshotTree(root) {
  const result = {};
  async function walk(dir, relBase) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = relBase.length === 0 ? entry.name : `${relBase}/${entry.name}`;
      if (entry.isDirectory()) {
        result[rel] = "dir";
        await walk(full, rel);
      } else if (entry.isFile()) {
        const data = await fsp.readFile(full);
        result[rel] = createHash("sha256").update(data).digest("hex");
      } else {
        result[rel] = "other";
      }
    }
  }
  await walk(root, "");
  return result;
}

async function makeLegacyLibrary(root) {
  await fsp.mkdir(path.join(root, "scopes", "amber"), { recursive: true });
  await fsp.writeFile(path.join(root, "scopes", "amber", "core.md"), "# 0.6 core\n[amber]\nlegacy body\n", "utf8");
  await fsp.mkdir(path.join(root, ".shiori-seats"), { recursive: true });
  await fsp.writeFile(path.join(root, ".shiori-seats", "runtime-only.json"), "{\"pid\":0}\n", "utf8");
  await fsp.writeFile(path.join(root, ".shiori-lock"), "legacy-lock-placeholder\n", "utf8");
}

const TARGET = "scopes/amber/core.md";

// ── 版本守卫：旧库拒绝 / 独立副本升级 ─────────────────────────────────────

test("0.6 旧库：0.7 守卫拒绝直写且不改旧库；upgradeLibraryCopy 建独立 0.7 副本", async (t) => {
  const parent = await tempRoot(t, "upgrade");
  const legacyRoot = path.join(parent, "legacy06");
  const newRoot = path.join(parent, "new07");
  await makeLegacyLibrary(legacyRoot);
  const before = await snapshotTree(legacyRoot);

  const inspection = await inspectLibrary(legacyRoot);
  assert.equal(inspection.kind, "legacy-0.6");
  assert.equal(inspection.writable, false);
  assert.equal(inspection.root, await fsp.realpath(legacyRoot));
  assert.ok(inspection.entries.includes("scopes"));
  assert.equal(inspection.entries.some((name) => name === ".shiori-seats" || name === ".shiori-lock"), false, "运行时条目不算库数据");

  // 0.7 直接启用未迁旧库：明确拒绝，且不写清单/哨兵、不动旧库
  await assert.rejects(() => createVersionGuard({ dataRoot: legacyRoot }), (error) => {
    assert.equal(error.code, UPGRADE_REQUIRED_CODE);
    assert.equal(error.details.reason, "legacy-library-requires-copy-upgrade");
    assert.equal(error.details.kind, "legacy-0.6");
    return true;
  });
  assert.deepEqual(await snapshotTree(legacyRoot), before, "拒绝后旧库一字节不动");
  assert.equal(await exists(path.join(legacyRoot, LIBRARY_MANIFEST_FILE)), false);

  // 危险目标：位于源库内 / 已存在 / 源库本身 → 拒绝，不产生半成品
  await assert.rejects(() => upgradeLibraryCopy({ sourceRoot: legacyRoot, targetRoot: path.join(legacyRoot, "nested") }), (error) => error.code === "INVALID_INPUT");
  assert.equal(await exists(path.join(legacyRoot, "nested")), false);
  await fsp.mkdir(path.join(parent, "already"));
  await assert.rejects(() => upgradeLibraryCopy({ sourceRoot: legacyRoot, targetRoot: path.join(parent, "already") }), (error) => error.code === "INVALID_INPUT");
  await assert.rejects(() => upgradeLibraryCopy({ sourceRoot: legacyRoot, targetRoot: legacyRoot }), (error) => error.code === "INVALID_INPUT");
  assert.deepEqual(await snapshotTree(legacyRoot), before);

  // 独立升级副本
  const upgraded = await upgradeLibraryCopy({ sourceRoot: legacyRoot, targetRoot: newRoot });
  assert.equal(upgraded.sourceRoot, await fsp.realpath(legacyRoot));
  assert.equal(upgraded.targetRoot, path.join(await fsp.realpath(parent), "new07"));
  assert.equal(upgraded.sourceUntouched, true);
  assert.equal(upgraded.manifestPath, path.join(newRoot, LIBRARY_MANIFEST_FILE));
  assert.equal(upgraded.manifest.schema, LIBRARY_MANIFEST_SCHEMA);
  assert.equal(upgraded.manifest.productVersion, LIBRARY_PRODUCT_VERSION);
  assert.equal(upgraded.manifest.formatVersion, LIBRARY_FORMAT_VERSION);
  assert.equal(upgraded.manifest.state, "ready");
  assert.equal(upgraded.manifest.origin, "copy-upgrade");
  assert.equal(upgraded.manifest.sourceFormat, "0.6");
  assert.ok(upgraded.copiedFiles.includes(TARGET));
  assert.equal(upgraded.copiedFiles.some((name) => name.startsWith(".shiori-seats/") || name === ".shiori-lock" || name === LIBRARY_MANIFEST_FILE), false, "运行态/清单不复制");
  assert.ok(upgraded.copiedBytes > 0);
  assert.deepEqual(await snapshotTree(legacyRoot), before, "升级复制不改源库");
  assert.equal(await exists(path.join(newRoot, ".shiori-seats")), false);
  assert.equal(await exists(path.join(newRoot, ".shiori-lock")), false);
  assert.equal(await fsp.readFile(path.join(newRoot, TARGET), "utf8"), await fsp.readFile(path.join(legacyRoot, TARGET), "utf8"));
  const afterUpgrade = await inspectLibrary(newRoot);
  assert.equal(afterUpgrade.kind, "v07");
  assert.equal(afterUpgrade.writable, true);
  assert.equal((await inspectLibrary(legacyRoot)).kind, "legacy-0.6");

  // 已经是 0.7 的库不能再次升级为副本源
  await assert.rejects(() => upgradeLibraryCopy({ sourceRoot: newRoot, targetRoot: path.join(parent, "again") }), (error) => error.code === "INVALID_INPUT");
  assert.equal(await exists(path.join(parent, "again")), false);
});

// ── 0.7 守卫：清单/哨兵 fail-closed + 心跳自愈 ─────────────────────────────

test("0.7 版本守卫：空库初始化、清单与哨兵校验、哨兵丢失拒写并由心跳恢复、升级未完成拒写", async (t) => {
  const root = await tempRoot(t, "sentinel");
  const guard = await createVersionGuard({ dataRoot: root, heartbeatMs: 80, staleMs: 600, takeoverMs: 1500 });
  t.after(async () => { await guard.stop().catch(() => {}); });
  const manifestPath = path.join(root, LIBRARY_MANIFEST_FILE);
  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  assert.equal(manifest.schema, LIBRARY_MANIFEST_SCHEMA);
  assert.equal(manifest.productVersion, "0.7");
  assert.equal(manifest.formatVersion, 2);
  assert.equal(manifest.state, "ready");
  assert.equal(manifest.origin, "fresh");
  assert.equal((await inspectLibrary(root)).kind, "v07");

  const status = guard.status();
  assert.equal(status.writable, true);
  assert.equal(status.kind, "v07");
  assert.equal(status.sentinel.file, path.join(await fsp.realpath(root), ".shiori-seats", `${process.pid}-${status.sentinel.instanceId}.json`));
  assert.equal(path.basename(status.sentinel.file).startsWith(`${process.pid}-${SENTINEL_INSTANCE_PREFIX}`), true);
  const sentinel = JSON.parse(await fsp.readFile(guard.sentinelFile, "utf8"));
  assert.equal(sentinel.pid, process.pid);
  assert.equal(sentinel.instanceId.startsWith(SENTINEL_INSTANCE_PREFIX), true);
  assert.equal(sentinel.startedAt, SENTINEL_STARTED_AT);
  assert.ok(sentinel.startedAt < 0 && Number.isFinite(sentinel.startedAt), "0.6 认可的有限最早 startedAt，让旧端判定自己更晚");
  assert.equal(typeof sentinel.heartbeatAt, "number");
  assert.doesNotThrow(() => guard.assertWritable());
  const initialBeats = guard.status().sentinel.heartbeats;
  await waitFor(() => guard.status().sentinel.heartbeats > initialBeats, { timeoutMs: 2000, label: "sentinel heartbeat" });
  assert.equal(guard.status().sentinel.healthy, true);
  await guard.verify();

  // 哨兵文件丢失（被删/损坏）→ 同步断写立即拒，异步 verify 也拒
  await fsp.unlink(guard.sentinelFile);
  assert.throws(() => guard.assertWritable(), (error) => {
    assert.equal(error.code, LIBRARY_STATE_UNKNOWN_CODE);
    assert.equal(error.details.reason, "sentinel-missing");
    return true;
  });
  await assert.rejects(() => guard.verify(), (error) => error.code === LIBRARY_STATE_UNKNOWN_CODE);
  assert.equal(guard.status().writable, false);
  // 心跳定时器发现哨兵不匹配会原子重写 → 恢复可写
  const beatsBeforeRecovery = guard.status().sentinel.heartbeats;
  await waitFor(async () => { if (!(await exists(guard.sentinelFile))) return false; return guard.status().sentinel.heartbeats > beatsBeforeRecovery; }, { timeoutMs: 2000, label: "sentinel self-heal" });
  await guard.verify();
  assert.doesNotThrow(() => guard.assertWritable());
  const healed = JSON.parse(await fsp.readFile(guard.sentinelFile, "utf8"));
  assert.equal(healed.pid, process.pid);
  assert.equal(healed.instanceId, sentinel.instanceId);
  assert.equal(healed.startedAt, SENTINEL_STARTED_AT);

  // 清单 state 非 ready（升级未完成）→ UPGRADE_REQUIRED 拒写；恢复 ready 后放行
  const recovering = { ...manifest, state: "recovering", updatedAt: new Date().toISOString() };
  await fsp.writeFile(manifestPath, JSON.stringify(recovering, null, 2), "utf8");
  assert.throws(() => guard.assertWritable(), (error) => {
    assert.equal(error.code, UPGRADE_REQUIRED_CODE);
    assert.equal(error.details.reason, "manifest-state-recovering");
    return true;
  });
  await assert.rejects(() => guard.verify(), (error) => error.code === UPGRADE_REQUIRED_CODE && error.details.reason === "manifest-state-recovering");
  assert.equal(guard.status().writable, false);
  const restored = { ...manifest, updatedAt: new Date().toISOString() };
  await fsp.writeFile(manifestPath, JSON.stringify(restored, null, 2), "utf8");
  await guard.verify();
  assert.doesNotThrow(() => guard.assertWritable());

  // 停止：清心跳、移除哨兵、不再放行写
  const stopped = await guard.stop();
  assert.equal(stopped.removed, true);
  assert.equal(await exists(guard.sentinelFile), false);
  assert.throws(() => guard.assertWritable(), (error) => error.code === LIBRARY_STATE_UNKNOWN_CODE && error.details.reason === "guard-stopped");
  await assert.rejects(() => guard.verify(), (error) => error.code === LIBRARY_STATE_UNKNOWN_CODE && error.details.reason === "guard-stopped");
  assert.equal((await inspectLibrary(root)).kind, "v07");
});

test("R3 哨兵心跳与校验统一使用注入 now()：历史时钟不误报，未来时钟不掩盖过期", async (t) => {
  // 1) 历史时钟（2026-01-01）：写入/心跳/verify/assertWritable 全部同口径，不得误报 sentinel-stale
  const histRoot = await tempRoot(t, "clock-historical");
  const historical = Date.UTC(2026, 0, 1, 0, 0, 0);
  const hist = await createVersionGuard({
    dataRoot: histRoot,
    now: () => historical,
    heartbeatMs: 30,
    staleMs: 150,
    takeoverMs: 1000,
  });
  t.after(async () => { await hist.stop().catch(() => {}); });
  assert.equal(hist.status().writable, true);
  assert.doesNotThrow(() => hist.assertWritable(), "历史时钟下首次心跳后同步校验不得误报 stale");
  await hist.verify();
  const histInitial = hist.status().sentinel.heartbeats;
  await waitFor(() => hist.status().sentinel.heartbeats > histInitial, { timeoutMs: 2000, label: "historical-clock heartbeat" });
  assert.doesNotThrow(() => hist.assertWritable(), "历史时钟下心跳后同步校验应持续可写");
  await hist.verify();
  const histPayload = JSON.parse(await fsp.readFile(hist.sentinelFile, "utf8"));
  assert.equal(histPayload.heartbeatAt, historical);
  assert.equal(hist.status().sentinel.lastHeartbeatAt, historical);
  const histStat = await fsp.stat(hist.sentinelFile);
  assert.ok(Math.abs(histStat.mtimeMs - historical) < 2000, "哨兵 mtime 与注入历史时钟同口径");
  await hist.stop();

  // 2) 未来时钟（2035）：真实墙钟早于 mtime 绝不能让 verify/assertWritable 把过期哨兵判为新鲜
  const futRoot = await tempRoot(t, "clock-future");
  const future = Date.UTC(2035, 0, 1, 0, 0, 0);
  let clock = future;
  const heartbeatMs = 5000;
  const staleMs = 6000;
  const takeoverMs = 7000;
  const maxAge = takeoverMs - heartbeatMs;
  const fut = await createVersionGuard({
    dataRoot: futRoot,
    now: () => clock,
    heartbeatMs,
    staleMs,
    takeoverMs,
  });
  t.after(async () => { await fut.stop().catch(() => {}); });
  assert.equal(fut.status().writable, true);
  assert.doesNotThrow(() => fut.assertWritable());
  await fut.verify();
  assert.equal(JSON.parse(await fsp.readFile(fut.sentinelFile, "utf8")).heartbeatAt, future);

  // 把哨兵 mtime 改成未来时钟口径下已过期（真实 Date.now 仍远早于它）→ 旧实现会用负年龄放行
  const staleTime = new Date(future - maxAge - 5000);
  await fsp.utimes(fut.sentinelFile, staleTime, staleTime);
  assert.throws(() => fut.assertWritable(), (error) => {
    assert.equal(error.code, LIBRARY_STATE_UNKNOWN_CODE);
    assert.equal(error.details.reason, "sentinel-stale");
    return true;
  }, "未来注入时钟下同步校验必须识别过期");
  await assert.rejects(() => fut.verify(), (error) => {
    assert.equal(error.code, LIBRARY_STATE_UNKNOWN_CODE);
    assert.equal(error.details.reason, "sentinel-stale");
    return true;
  }, "未来注入时钟下异步 verify 必须识别过期");

  // 恢复新鲜 mtime 后放行；随后注入时钟前进超过 maxSentinelAgeMs → 同一哨兵必须过期
  await fsp.utimes(fut.sentinelFile, new Date(future), new Date(future));
  assert.doesNotThrow(() => fut.assertWritable());
  await fut.verify();
  clock = future + maxAge + 1000;
  assert.throws(() => fut.assertWritable(), (error) => error.code === LIBRARY_STATE_UNKNOWN_CODE && error.details.reason === "sentinel-stale");
  await assert.rejects(() => fut.verify(), (error) => error.code === LIBRARY_STATE_UNKNOWN_CODE && error.details.reason === "sentinel-stale");
  await fut.stop();
});

test("R4 空库初始化失败回滚 .shiori-library.json 与 .shiori-seats 半成品；既有清单保留", async (t) => {
  const dead = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore", windowsHide: true });
  const deadPid = dead.pid;
  await once(dead, "exit");

  // 1) 空库 + 死 pid：清单已写出、哨兵安装后 verify 失败 → 全部回滚，根目录保持空
  const emptyRoot = await tempRoot(t, "rollback-empty");
  await assert.rejects(() => createVersionGuard({ dataRoot: emptyRoot, pid: deadPid, heartbeatMs: 50, staleMs: 100, takeoverMs: 1000 }), (error) => {
    assert.equal(error.code, LIBRARY_STATE_UNKNOWN_CODE);
    assert.equal(error.details.reason, "sentinel-unhealthy");
    return true;
  });
  assert.equal(await exists(path.join(emptyRoot, LIBRARY_MANIFEST_FILE)), false, "失败初始化不得残留 .shiori-library.json");
  assert.equal(await exists(path.join(emptyRoot, ".shiori-seats")), false, "失败初始化不得残留 .shiori-seats");
  assert.deepEqual(await fsp.readdir(emptyRoot), [], "空库初始化失败必须回滚全部半成品");
  assert.equal((await inspectLibrary(emptyRoot)).kind, "empty", "回滚后仍被识别为空库");

  // 2) 已有合法 0.7 清单的库：初始化失败只清本次新建的哨兵/座位目录，既有清单与其他文件不动
  const markedRoot = await tempRoot(t, "rollback-existing");
  const manifestPath = path.join(markedRoot, LIBRARY_MANIFEST_FILE);
  const manifestRaw = JSON.stringify({
    schema: LIBRARY_MANIFEST_SCHEMA,
    productVersion: LIBRARY_PRODUCT_VERSION,
    formatVersion: LIBRARY_FORMAT_VERSION,
    state: "ready",
    origin: "fresh",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }, null, 2);
  await fsp.writeFile(manifestPath, manifestRaw, "utf8");
  await fsp.writeFile(path.join(markedRoot, "keep.txt"), "keep", "utf8");
  await assert.rejects(() => createVersionGuard({ dataRoot: markedRoot, pid: deadPid, heartbeatMs: 50, staleMs: 100, takeoverMs: 1000 }), (error) => error.code === LIBRARY_STATE_UNKNOWN_CODE);
  assert.equal(await fsp.readFile(manifestPath, "utf8"), manifestRaw, "既有清单不得被回滚误删/改写");
  assert.equal(await fsp.readFile(path.join(markedRoot, "keep.txt"), "utf8"), "keep");
  assert.equal(await exists(path.join(markedRoot, ".shiori-seats")), false, "本次新建的空 .shiori-seats 应被清理");
  assert.equal((await inspectLibrary(markedRoot)).kind, "v07");
});

// ── 0.6 真实旧端子进程隔离演练（冻结 0.6 座位/只读协议）──────────────────

const LEGACY_CHILD_SOURCE = String.raw`// Frozen 0.6 seat/readonly protocol replica used only to drive a real legacy child process.
// Mirrors 0.6 seat.mjs scan/evaluate announcement and 0.6 readonly-guard hold/release timing.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';

const root = process.env.LEGACY_ROOT;
const seatDir = path.join(root, '.shiori-seats');
const ownPid = process.pid;
const ownInstanceId = 'legacy06-' + process.pid + '-' + Math.random().toString(16).slice(2, 10);
const ownStartedAt = Date.now();
const ownFile = path.join(seatDir, ownPid + '-' + ownInstanceId + '.json');
const HEARTBEAT_MS = 2000;
const STALE_MS = 6000;
const TAKEOVER_MS = 60000;
const HOLD_MS = 0;
const RELEASE_MS = 4000;
const OWN = { pid: ownPid, instanceId: ownInstanceId, startedAt: ownStartedAt };
let announced = false;
let degraded = false;
let lastError = null;
let heartbeats = 0;
let writable = true;
let heldSince = null;
let releasedAt = null;
let holder = null;

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validSeat(value) {
  return isPlain(value)
    && Number.isInteger(value.pid) && value.pid > 0 && value.pid <= 2147483647
    && typeof value.instanceId === 'string' && value.instanceId.length > 0
    && typeof value.startedAt === 'number' && Number.isFinite(value.startedAt)
    && typeof value.heartbeatAt === 'number' && Number.isFinite(value.heartbeatAt);
}
async function readSeat(file) {
  let st;
  try { st = await fsp.lstat(file); } catch (error) { if (error.code === 'ENOENT') return { seat: null }; throw error; }
  if (!st.isFile()) return { invalid: true, mtimeMs: st.mtimeMs };
  let data;
  try { data = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return { invalid: true, mtimeMs: st.mtimeMs }; }
  if (!validSeat(data)) return { invalid: true, mtimeMs: st.mtimeMs };
  return { seat: data, mtimeMs: st.mtimeMs };
}
async function scan() {
  let names;
  try { names = await fsp.readdir(seatDir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const alive = [];
  for (const name of names) {
    if (name === path.basename(ownFile)) continue;
    const file = path.join(seatDir, name);
    let st;
    try { st = await fsp.lstat(file); } catch { continue; }
    if (!name.endsWith('.json')) {
      if (Date.now() - st.mtimeMs > STALE_MS) { try { await fsp.unlink(file); } catch {} }
      continue;
    }
    const read = await readSeat(file);
    if (read.invalid || !read.seat) { try { await fsp.unlink(file); } catch {} continue; }
    if (!isPidAlive(read.seat.pid)) { try { await fsp.unlink(file); } catch {} continue; }
    const age = Date.now() - read.mtimeMs;
    if (age > TAKEOVER_MS) { try { await fsp.unlink(file); } catch {} continue; }
    alive.push({ ...read.seat, stale: age > STALE_MS });
  }
  return alive;
}
async function writeOwn() {
  const payload = JSON.stringify({ ...OWN, heartbeatAt: Date.now() });
  const tmp = ownFile + '.' + process.pid + '.' + Math.random().toString(16).slice(2) + '.tmp';
  await fsp.mkdir(seatDir, { recursive: true });
  await fsp.writeFile(tmp, payload, 'utf8');
  await fsp.rename(tmp, ownFile);
}
async function announce() {
  try {
    await fsp.mkdir(seatDir, { recursive: true });
    await scan();
    await writeOwn();
    announced = true;
    degraded = false;
    lastError = null;
  } catch (error) {
    degraded = true;
    announced = false;
    lastError = error.code || error.message;
  }
}
async function evaluate() {
  if (!announced) return { held: false, owner: null, unannounced: true };
  if (degraded) return { held: false, owner: null, unavailable: true, reason: lastError };
  let seats;
  try { seats = await scan(); } catch (error) { return { held: false, owner: null, unavailable: true, reason: error.code || error.message }; }
  const earlier = seats
    .filter((seat) => !(seat.pid === ownPid && seat.instanceId === ownInstanceId))
    .filter((seat) => seat.startedAt < ownStartedAt || (seat.startedAt === ownStartedAt && seat.instanceId < ownInstanceId))
    .sort((a, b) => a.startedAt - b.startedAt || (a.instanceId < b.instanceId ? -1 : a.instanceId > b.instanceId ? 1 : 0));
  if (earlier.length === 0) return { held: false, owner: null };
  const head = earlier[0];
  return { held: true, owner: { pid: head.pid, instanceId: head.instanceId, startedAt: head.startedAt, heartbeatAt: head.heartbeatAt, stale: head.stale === true } };
}
async function poll() {
  const observation = await evaluate();
  const t = Date.now();
  if (observation.unavailable) {
    writable = true;
    heldSince = null;
    releasedAt = null;
    holder = null;
  } else if (observation.held) {
    holder = observation.owner;
    releasedAt = null;
    if (heldSince === null) heldSince = t;
    if (writable && t - heldSince >= HOLD_MS) writable = false;
  } else {
    holder = null;
    if (!writable) {
      if (releasedAt === null) releasedAt = t;
      if (t - releasedAt >= RELEASE_MS) { writable = true; heldSince = null; releasedAt = null; }
    } else {
      heldSince = null;
    }
  }
}
let beatChain = Promise.resolve();
setInterval(() => {
  if (!announced || degraded) return;
  beatChain = beatChain.then(async () => {
    const st = await fsp.lstat(ownFile);
    if (!st.isFile()) throw new Error('own seat missing');
    const data = JSON.parse(await fsp.readFile(ownFile, 'utf8'));
    if (data.pid !== ownPid || data.instanceId !== ownInstanceId || data.startedAt !== ownStartedAt) throw new Error('own seat tampered');
    const now = new Date();
    await fsp.utimes(ownFile, now, now);
    heartbeats += 1;
  }).catch((error) => { degraded = true; announced = false; lastError = error.message; });
}, HEARTBEAT_MS).unref?.();

await announce();
await poll();
const reply = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  line = line.trim();
  if (line.length === 0) return;
  if (line === 'status') {
    void poll().then(() => reply({ tag: 'status', writable, holder, announced, degraded, heartbeats, ownPid, ownInstanceId }));
  } else if (line === 'write') {
    void poll().then(() => {
      if (!writable) { reply({ tag: 'write', ok: false, code: 'HOST_LOCKED', holder }); return; }
      const file = path.join(root, 'scopes', 'amber', 'core.md');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const marker = '[[legacy06-write:' + process.pid + ':' + Date.now() + ']]';
      fs.appendFileSync(file, '\n' + marker + '\n', 'utf8');
      reply({ tag: 'write', ok: true, marker, holder });
    });
  } else if (line === 'exit') {
    try { if (announced) fs.unlinkSync(ownFile); } catch {}
    rl.close();
    process.exit(0);
  }
});
reply({ tag: 'ready', writable, holder, announced, degraded, ownPid, ownInstanceId });
`;

function startLegacyChild(t, script, root, name) {
  const child = spawn(process.execPath, [script], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, LEGACY_ROOT: root },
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
    while (waiters.length > 0) waiters.shift().reject(new Error(`legacy child ${name} exited (stderr: ${stderr})`));
  });
  function next(timeoutMs = 5000) {
    if (replies.length > 0) return Promise.resolve(replies.shift());
    if (exited) return Promise.reject(new Error(`legacy child ${name} already exited (stderr: ${stderr})`));
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (message) => { clearTimeout(timer); resolve(message); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      };
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`legacy child ${name} did not reply within ${timeoutMs}ms (stderr: ${stderr})`));
      }, timeoutMs);
      waiters.push(waiter);
    });
  }
  async function send(command) {
    child.stdin.write(command + "\n");
    return next();
  }
  async function close() {
    if (exited) return;
    try { child.stdin.write("exit\n"); } catch { /* ignore */ }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 1500);
    await exitPromise.catch(() => {});
    clearTimeout(timer);
  }
  t.after(close);
  return { child, next, send, close, stderr: () => stderr };
}

async function waitForChild(child, predicate, label) {
  let last = null;
  return waitFor(async () => {
    last = await child.send("status");
    assert.equal(last.tag, "status");
    return predicate(last) ? last : false;
  }, { timeoutMs: 4000, intervalMs: 80, label: label ?? `child status (last=${JSON.stringify(last)})` });
}

test("真实隔离演练：0.6 旧端子进程在 0.7 副本上被哨兵转只读并 HOST_LOCKED 拒写；误指新库同样只读；旧源库隔离", async (t) => {
  const parent = await tempRoot(t, "legacy-child");
  const sourceRoot = path.join(parent, "legacy06");
  const newRoot = path.join(parent, "upgraded07");
  await makeLegacyLibrary(sourceRoot);
  await upgradeLibraryCopy({ sourceRoot, targetRoot: newRoot });
  const childScript = path.join(parent, "legacy06-child.mjs");
  await fsp.writeFile(childScript, LEGACY_CHILD_SOURCE, "utf8");
  const coreTarget = path.join(newRoot, "scopes", "amber", "core.md");
  const coreSource = path.join(sourceRoot, "scopes", "amber", "core.md");

  // 1) 先启动真实 0.6 旧端：升级副本此时无哨兵 → 旧端可写
  const oldFirst = startLegacyChild(t, childScript, newRoot, "old-first");
  const firstReady = await oldFirst.next();
  assert.equal(firstReady.tag, "ready");
  assert.equal(firstReady.writable, true);
  assert.equal(firstReady.announced, true);
  const firstWrite = await oldFirst.send("write");
  assert.equal(firstWrite.tag, "write");
  assert.equal(firstWrite.ok, true, `0.6 child should write before 0.7 guard: ${JSON.stringify(firstWrite)}`);
  const expectedAfterFirst = "# 0.6 core\n[amber]\nlegacy body\n\n" + firstWrite.marker + "\n";
  assert.equal(await fsp.readFile(coreTarget, "utf8"), expectedAfterFirst);

  // 2) 0.7 启用 = 安装 0.6 可识别的占位哨兵（活 pid + 最早 startedAt + 周期心跳）
  const guard = await createVersionGuard({ dataRoot: newRoot, heartbeatMs: 40, staleMs: 200, takeoverMs: 1000 });
  t.after(async () => { await guard.stop().catch(() => {}); });
  assert.equal(guard.status().writable, true);
  const sentinelContent = JSON.parse(await fsp.readFile(guard.sentinelFile, "utf8"));
  assert.equal(sentinelContent.pid, process.pid);
  assert.equal(sentinelContent.startedAt, SENTINEL_STARTED_AT);
  assert.equal(sentinelContent.instanceId.startsWith(SENTINEL_INSTANCE_PREFIX), true);

  // 3) 已在运行的 0.6 旧端在下一次 poll 看到更早活座位 → 只读 + holder 指向哨兵
  const blockedOld = await waitForChild(oldFirst, (status) => status.writable === false && status.holder?.instanceId?.startsWith(SENTINEL_INSTANCE_PREFIX), "old 0.6 child switched readonly");
  assert.equal(blockedOld.announced, true, "旧端未降级（哨兵是真实座位协议）");
  assert.equal(blockedOld.degraded, false);
  assert.equal(blockedOld.holder.pid, process.pid);
  assert.equal(blockedOld.holder.startedAt, SENTINEL_STARTED_AT);
  const oldWrite = await oldFirst.send("write");
  assert.equal(oldWrite.tag, "write");
  assert.equal(oldWrite.ok, false, "0.6 旧端必须被阻断写命令");
  assert.equal(oldWrite.code, "HOST_LOCKED");
  assert.equal(oldWrite.holder.instanceId.startsWith(SENTINEL_INSTANCE_PREFIX), true);
  const blockedSnapshot = await fsp.readFile(coreTarget);
  assert.equal(blockedSnapshot.toString("utf8"), expectedAfterFirst, "被阻断写入后副本内容一字节不动");
  assert.equal(guard.status().writable, true, "0.7 守卫侧仍持有写权");
  assert.doesNotThrow(() => guard.assertWritable());
  await guard.verify();

  // 4) 0.6 旧端误指 0.7 新库：新起进程 ready 即只读，写命令 HOST_LOCKED、内容不变
  const mispointed = startLegacyChild(t, childScript, newRoot, "mispointed");
  const secondReady = await mispointed.next();
  assert.equal(secondReady.tag, "ready");
  assert.equal(secondReady.writable, false, "误指 0.7 新库的 0.6 端启动即只读");
  assert.equal(secondReady.announced, true);
  assert.equal(secondReady.holder?.instanceId?.startsWith(SENTINEL_INSTANCE_PREFIX), true);
  const secondWrite = await mispointed.send("write");
  assert.equal(secondWrite.ok, false);
  assert.equal(secondWrite.code, "HOST_LOCKED");
  assert.equal(secondWrite.holder.instanceId.startsWith(SENTINEL_INSTANCE_PREFIX), true);
  assert.equal((await fsp.readFile(coreTarget)).equals(blockedSnapshot), true, "误指新库的旧端不得改写内容");
  await mispointed.close();
  // 另一个旧端仍在，依旧被阻断
  const stillBlocked = await oldFirst.send("status");
  assert.equal(stillBlocked.writable, false);
  assert.equal(stillBlocked.holder.instanceId.startsWith(SENTINEL_INSTANCE_PREFIX), true);

  // 5) 独立旧源库：0.6 端仍可写源库，升级副本不受影响
  const sourceChild = startLegacyChild(t, childScript, sourceRoot, "source-legacy");
  const sourceReady = await sourceChild.next();
  assert.equal(sourceReady.tag, "ready");
  assert.equal(sourceReady.writable, true, "0.6 源库没有 0.7 哨兵，旧端照常工作");
  assert.equal(sourceReady.holder, null);
  const sourceWrite = await sourceChild.send("write");
  assert.equal(sourceWrite.ok, true);
  assert.equal(await fsp.readFile(coreSource, "utf8"), "# 0.6 core\n[amber]\nlegacy body\n\n" + sourceWrite.marker + "\n");
  assert.equal(await exists(path.join(sourceRoot, LIBRARY_MANIFEST_FILE)), false, "0.7 升级/守卫绝不在旧源库写清单");
  assert.equal((await fsp.readFile(coreTarget)).equals(blockedSnapshot), true, "源库写入不串到升级副本");
  await sourceChild.close();

  // 6) 0.7 侧结束：停旧端/守卫，副本仍是合法 0.7 库，源库仍是未迁 0.6 库
  const finalWrite = await oldFirst.send("write");
  assert.equal(finalWrite.ok, false);
  assert.equal(finalWrite.code, "HOST_LOCKED");
  assert.equal((await fsp.readFile(coreTarget)).equals(blockedSnapshot), true);
  await oldFirst.close();
  const stopped = await guard.stop();
  assert.equal(stopped.removed, true);
  assert.equal(await exists(guard.sentinelFile), false);
  assert.equal((await inspectLibrary(newRoot)).kind, "v07");
  assert.equal((await inspectLibrary(sourceRoot)).kind, "legacy-0.6");
});

// ── 撤销守卫：依赖注入读写 + CAS 提交 ────────────────────────────────────

function createCasBackend(file, initialBody, initialRevision) {
  const state = { body: initialBody, revision: initialRevision, seq: 1, commits: [], beforeCommit: null };
  async function persist() {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, state.body, "utf8");
  }
  async function read(target) {
    if (target !== TARGET) throw new Error(`unexpected read target ${target}`);
    return { body: state.body, revision: state.revision };
  }
  async function commit(request) {
    state.commits.push(request);
    if (state.beforeCommit !== null) {
      const hook = state.beforeCommit;
      state.beforeCommit = null;
      await hook();
    }
    if (request.expectedRevision !== state.revision) {
      throw revisionConflict(`CAS mismatch: expected ${request.expectedRevision}, actual ${state.revision}`, {
        currentRevision: state.revision,
        expectedRevision: request.expectedRevision,
      });
    }
    state.body = request.body;
    state.revision = `rev-${++state.seq}`;
    await persist();
    return { revision: state.revision };
  }
  return {
    state,
    read,
    commit,
    persist,
    async externalSet(body, revision) { state.body = body; state.revision = revision; await persist(); },
  };
}

test("undo-guard：记录已提交操作基准；无后续改动则回退并落盘；重复撤销幂等不重复提交；跨实例可撤销", async (t) => {
  const root = await tempRoot(t, "undo-ok");
  const file = path.join(root, TARGET);
  const backend = createCasBackend(file, "v1\n", "rev-1");
  await backend.persist();
  const fixed = Date.UTC(2026, 11, 22, 8, 30, 0);
  const guard1 = await createUndoGuard({ dataRoot: root, read: backend.read, commit: backend.commit, now: () => fixed, actor: "tester-a" });
  assert.equal(guard1.recordDir, path.join(await fsp.realpath(root), UNDO_RECORD_DIR_NAME));
  assert.equal(await exists(guard1.recordDir), true);

  const baseline = {
    operationId: "op-undo-1",
    target: TARGET,
    beforeBody: "v0\n",
    beforeRevision: "rev-0",
    afterRevision: "rev-1",
  };
  const recorded = await guard1.recordCommitted(baseline);
  assert.equal(recorded.schema, UNDO_RECORD_SCHEMA);
  assert.equal(recorded.alreadyRecorded, false);
  assert.equal(recorded.status, UNDO_RECORD_STATUS.COMMITTED);
  assert.equal(recorded.target, TARGET);
  assert.equal(recorded.beforeBody, "v0\n");
  assert.equal(recorded.beforeRevision, "rev-0");
  assert.equal(recorded.afterRevision, "rev-1");
  assert.equal(recorded.at, new Date(fixed).toISOString());
  assert.deepEqual(recorded.history, []);
  const recordFiles = (await fsp.readdir(guard1.recordDir)).filter((name) => name.endsWith(".json"));
  assert.equal(recordFiles.length, 1);
  const onDisk = JSON.parse(await fsp.readFile(path.join(guard1.recordDir, recordFiles[0]), "utf8"));
  assert.equal(onDisk.operationId, "op-undo-1");
  assert.equal(onDisk.status, "committed");
  assert.equal(onDisk.afterRevision, "rev-1");

  // 相同基准重复登记幂等；同 operationId 不同基准拒绝
  const dup = await guard1.recordCommitted(baseline);
  assert.equal(dup.alreadyRecorded, true);
  assert.equal(dup.status, "committed");
  assert.equal(await guard1.recordCommitted({ ...baseline, beforeBody: "tampered\n" }).then(() => false, (error) => error.code === "INVALID_INPUT"), true);
  assert.equal(backend.state.commits.length, 0);
  assert.equal((await fsp.readdir(guard1.recordDir)).filter((name) => name.endsWith(".json")).length, 1);

  // 撤销：当前版本 === afterRevision → 用 beforeBody 原子回退并落盘
  const undone = await guard1.undo("op-undo-1", { actor: "tester-b" });
  assert.equal(undone.ok, true);
  assert.equal(undone.alreadyUndone, false);
  assert.equal(undone.operationId, "op-undo-1");
  assert.equal(undone.status, UNDO_RECORD_STATUS.UNDONE);
  assert.equal(undone.resultingRevision, "rev-2");
  assert.equal(backend.state.commits.length, 1);
  assert.deepEqual(backend.state.commits[0], {
    target: TARGET,
    expectedRevision: "rev-1",
    body: "v0\n",
    operationId: "op-undo-1",
    beforeRevision: "rev-0",
    reason: "undo",
    actor: "tester-b",
  });
  assert.equal(backend.state.body, "v0\n");
  assert.equal(backend.state.revision, "rev-2");
  assert.equal(await fsp.readFile(file, "utf8"), "v0\n", "目标文件真实回退到前态");
  assert.equal(undone.record.status, "undone");
  assert.equal(undone.record.undoneAt, new Date(fixed).toISOString());
  assert.equal(undone.record.resultingRevision, "rev-2");
  assert.equal(undone.record.undo.fromRevision, "rev-1");
  assert.equal(undone.record.undo.toRevision, "rev-2");
  assert.equal(undone.record.undo.revertedBody, "v0\n");
  assert.equal(undone.record.history.length, 1);
  assert.equal(undone.record.history[0].outcome, "undone");
  assert.equal(undone.record.history[0].actor, "tester-b");
  assert.equal(undone.record.history[0].expectedRevision, "rev-1");
  assert.equal(undone.record.history[0].resultingRevision, "rev-2");
  const saved = await guard1.getRecord("op-undo-1");
  assert.equal(saved.status, "undone");
  assert.equal(saved.undo.revertedBody, "v0\n");
  assert.equal(saved.history.length, 1);
  const savedOnDisk = JSON.parse(await fsp.readFile(path.join(guard1.recordDir, recordFiles[0]), "utf8"));
  assert.equal(savedOnDisk.status, "undone");
  assert.equal(savedOnDisk.history[0].outcome, "undone");

  // 重复撤销同一操作：alreadyUndone，不再调用 commit、不再改文件/追加历史
  const again = await guard1.undo("op-undo-1");
  assert.equal(again.ok, true);
  assert.equal(again.alreadyUndone, true);
  assert.equal(again.status, "undone");
  assert.equal(again.resultingRevision, "rev-2");
  assert.equal(backend.state.commits.length, 1);
  assert.equal(backend.state.revision, "rev-2");
  assert.equal(await fsp.readFile(file, "utf8"), "v0\n");
  assert.equal((await guard1.getRecord("op-undo-1")).history.length, 1);
  assert.equal(await guard1.undo("op-missing").then(() => false, (error) => error.code === "NOT_FOUND"), true);

  // 另一守卫实例从盘上读同一记录：已撤销状态一致，不重复提交
  const guard2 = await createUndoGuard({ dataRoot: root, read: backend.read, commit: backend.commit, now: () => fixed + 1000 });
  const list = await guard2.listRecords();
  assert.equal(list.length, 1);
  assert.equal(list[0].operationId, "op-undo-1");
  assert.equal(list[0].status, "undone");
  const viaSecond = await guard2.undo("op-undo-1");
  assert.equal(viaSecond.alreadyUndone, true);
  assert.equal(viaSecond.resultingRevision, "rev-2");
  assert.equal(backend.state.commits.length, 1);

  // 另一操作由 guard1 记录、guard2 执行撤销：跨实例落盘可撤销
  await backend.externalSet("v5\n", "rev-7");
  await guard1.recordCommitted({ operationId: "op-undo-2", target: TARGET, beforeBody: "v4\n", beforeRevision: "rev-6", afterRevision: "rev-7" });
  const viaSecond2 = await guard2.undo("op-undo-2");
  assert.equal(viaSecond2.ok, true);
  assert.equal(viaSecond2.alreadyUndone, false);
  assert.equal(backend.state.commits.length, 2);
  assert.equal(backend.state.commits[1].expectedRevision, "rev-7");
  assert.equal(backend.state.commits[1].body, "v4\n");
  assert.equal(backend.state.body, "v4\n");
  assert.equal(await fsp.readFile(file, "utf8"), "v4\n");
  assert.equal((await guard1.getRecord("op-undo-2")).status, "undone");
  assert.equal((await guard1.listRecords()).length, 2);
});

test("undo-guard：另一端已改/提交竞争 → REVISION_CONFLICT 明确拒写，绝不覆盖后续改动并保留被拒记录", async (t) => {
  const root = await tempRoot(t, "undo-conflict");
  const file = path.join(root, TARGET);
  const backend = createCasBackend(file, "v1\n", "rev-1");
  await backend.persist();
  let clock = Date.UTC(2026, 11, 22, 9, 0, 0);
  const guard = await createUndoGuard({ dataRoot: root, read: backend.read, commit: backend.commit, now: () => clock, actor: "actor-a" });

  await guard.recordCommitted({ operationId: "op-conflict", target: TARGET, beforeBody: "v0\n", beforeRevision: "rev-0", afterRevision: "rev-1" });
  // 另一端在提交后已改到 rev-2
  await backend.externalSet("v2-other\n", "rev-2");
  await assert.rejects(() => guard.undo("op-conflict"), (error) => {
    assert.equal(error.code, "REVISION_CONFLICT");
    assert.equal(error.details.operationId, "op-conflict");
    assert.equal(error.details.target, TARGET);
    assert.equal(error.details.expectedRevision, "rev-1");
    assert.equal(error.details.currentRevision, "rev-2");
    assert.equal(error.details.rejectedAt, new Date(clock).toISOString());
    return true;
  });
  assert.equal(backend.state.commits.length, 0, "版本不符时绝不调用 commit");
  assert.equal(backend.state.body, "v2-other\n");
  assert.equal(backend.state.revision, "rev-2");
  assert.equal(await fsp.readFile(file, "utf8"), "v2-other\n", "后续改动原样保留");
  let record = await guard.getRecord("op-conflict");
  assert.equal(record.status, "committed", "被拒撤销不得把记录标为已撤销");
  assert.equal(record.history.length, 1);
  assert.equal(record.history[0].action, "undo");
  assert.equal(record.history[0].outcome, "rejected");
  assert.equal(record.history[0].code, "REVISION_CONFLICT");
  assert.equal(record.history[0].expectedRevision, "rev-1");
  assert.equal(record.history[0].observedRevision, "rev-2");
  assert.equal(record.history[0].actor, "actor-a");
  assert.equal(record.lastUndoAttempt.code, "REVISION_CONFLICT");
  const persisted = JSON.parse(await fsp.readFile(path.join(guard.recordDir, (await fsp.readdir(guard.recordDir)).find((name) => name.endsWith(".json"))), "utf8"));
  assert.equal(persisted.status, "committed");
  assert.equal(persisted.history[0].outcome, "rejected");
  assert.equal(persisted.history[0].observedRevision, "rev-2");

  // 再次尝试仍冲突：保留两次被拒处理记录，内容/版本不动
  clock += 5000;
  await assert.rejects(() => guard.undo("op-conflict"), (error) => error.code === "REVISION_CONFLICT" && error.details.currentRevision === "rev-2");
  record = await guard.getRecord("op-conflict");
  assert.equal(record.status, "committed");
  assert.equal(record.history.length, 2);
  assert.equal(record.history[1].outcome, "rejected");
  assert.equal(backend.state.commits.length, 0);
  assert.equal(await fsp.readFile(file, "utf8"), "v2-other\n");

  // CAS 竞争：read 时仍匹配 rev-10，commit 前被另一端改到 rev-11 → commit 抛 REVISION_CONFLICT
  await backend.externalSet("race-base\n", "rev-10");
  await guard.recordCommitted({ operationId: "op-race", target: TARGET, beforeBody: "race-old\n", beforeRevision: "rev-9", afterRevision: "rev-10" });
  backend.state.beforeCommit = async () => { await backend.externalSet("race-other\n", "rev-11"); };
  clock += 5000;
  await assert.rejects(() => guard.undo("op-race", { actor: "actor-race" }), (error) => {
    assert.equal(error.code, "REVISION_CONFLICT");
    assert.equal(error.details.operationId, "op-race");
    assert.equal(error.details.target, TARGET);
    assert.equal(error.details.expectedRevision, "rev-10");
    assert.equal(error.details.observedRevision, "rev-10");
    assert.equal(error.details.currentRevision, "rev-11");
    assert.equal(error.details.rejectedAt, new Date(clock).toISOString());
    assert.equal(error.cause?.code, "REVISION_CONFLICT");
    return true;
  });
  assert.equal(backend.state.commits.length, 1, "CAS 竞争只有被拒的那一次 commit 调用");
  assert.equal(backend.state.commits[0].expectedRevision, "rev-10");
  assert.equal(backend.state.body, "race-other\n");
  assert.equal(backend.state.revision, "rev-11");
  assert.equal(await fsp.readFile(file, "utf8"), "race-other\n", "竞争窗口提交失败时他人内容完整保留");
  const raceRecord = await guard.getRecord("op-race");
  assert.equal(raceRecord.status, "committed");
  assert.equal(raceRecord.history.length, 1);
  assert.equal(raceRecord.history[0].outcome, "rejected");
  assert.equal(raceRecord.history[0].code, "REVISION_CONFLICT");
  assert.equal(raceRecord.history[0].observedRevision, "rev-10");
  assert.equal(raceRecord.lastUndoAttempt.code, "REVISION_CONFLICT");
  const raceDisk = JSON.parse(await fsp.readFile(path.join(guard.recordDir, createHash("sha256").update("op-race").digest("hex") + ".json"), "utf8"));
  assert.equal(raceDisk.status, "committed");
  assert.equal(raceDisk.history[0].outcome, "rejected");
  const listed = await guard.listRecords();
  assert.equal(listed.find((entry) => entry.operationId === "op-race").status, "committed");
  assert.equal(listed.find((entry) => entry.operationId === "op-conflict").history.length, 2);
});

test("C-BUG-06 回归：inspectLibrary 并发冷启动 TOCTOU（清单/临时文件发布窗口）返回 v07，绝不误判 unknown-content", async (t) => {
  // 1) 临时清单文件在场并迅速发布为正式清单：inspectLibrary 短退避重读后识别为 v07
  const root = await tempRoot(t, "cbug06-toctou-tmp");
  const tmpManifest = path.join(root, `.${LIBRARY_MANIFEST_FILE}.tmp-99999-race`);
  const realManifest = path.join(root, LIBRARY_MANIFEST_FILE);
  const iso = new Date().toISOString();
  const payload = JSON.stringify({
    schema: "shiori-library",
    productVersion: "0.7",
    formatVersion: 2,
    state: "ready",
    origin: "fresh",
    createdAt: iso,
    updatedAt: iso,
  }, null, 2) + "\n";
  await fsp.writeFile(tmpManifest, payload, "utf8");
  const publishTimer = setTimeout(async () => {
    await fsp.rename(tmpManifest, realManifest).catch(() => {});
  }, 15);
  t.after(() => clearTimeout(publishTimer));
  const inspected = await inspectLibrary(root);
  assert.equal(inspected.kind, "v07", `expected v07 during concurrent manifest publication, got ${JSON.stringify(inspected)}`);
  assert.equal(inspected.writable, true);

  // 2) 多轮并发 createVersionGuard + inspectLibrary 竞态：只允许看到 empty 或 v07，绝不允许出现 unknown-content
  for (let round = 0; round < 10; round += 1) {
    const raceRoot = await tempRoot(t, `cbug06-race-${round}`);
    const [guard, ...views] = await Promise.all([
      createVersionGuard({ dataRoot: raceRoot, heartbeatMs: 1000, staleMs: 3000, takeoverMs: 10000 }),
      inspectLibrary(raceRoot),
      inspectLibrary(raceRoot),
      inspectLibrary(raceRoot),
    ]);
    t.after(() => guard.stop().catch(() => {}));
    for (const view of views) {
      assert.ok(
        view.kind === "empty" || view.kind === "v07",
        `round ${round}: inspectLibrary must never misclassify concurrent init as ${view.kind} (${JSON.stringify(view)})`,
      );
    }
    await guard.stop();
  }
});

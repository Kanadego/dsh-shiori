// Shiori 0.7-03 · T11 统一写权协调（短事务 / 0.6 座位回退）。
//
// 两种模式：
// - writeMode:"transaction"（0.7 默认，本模块默认）：不占长期座位，不写 .shiori-seats。
//   模型读取、思考、等待用户、向量推理期间不持任何写权；只有真正落盘提交时，
//   调用 runTransaction(fn) 短暂获取 .shiori-lock，提交完成立即释放。多健康进程
//   可以并发写不同目标（提交段串行但很短），一端思考不会阻塞另一端。
// - writeMode:"seat"（0.6 回退）：委托 seat.mjs 的长期座位守卫，语义与 0.6 一致。
//
// transaction 模式是 fail-closed 的：写权只来自「协调目录状态可验证为 ready」这一事实。
// 协调目录 <dataRoot>/.shiori-tx/ 异常（路径被文件/链接占用、不可写、探测失败）、
// state.json 缺失且目录非空/损坏/未知 schema/未知状态、存在恢复未完成标记时，
// assertWritable / runTransaction 一律抛出 WRITE_COORDINATION_UNAVAILABLE，
// 回调不执行、原文不动。修复后（目录恢复、状态改回 ready、标记清除）下一次检查
// 自动恢复可写，无需重启。
//
// 锁本身的 fail-closed 由 storage/lockfile.mjs 提供：锁超时、锁归属不明（畸形/非普通
// 文件/live owner 未知）都会抛 LOCK_BUSY，绝不越权删除或放行。runTransaction 在
// 加锁前后各验证一次协调目录，避免等待锁期间协调状态被破坏。

import fsSync from "node:fs";
import { promises as fsp } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { withLock } from "../storage/lockfile.mjs";

export const WRITE_MODES = Object.freeze(["transaction", "seat"]);
export const DEFAULT_WRITE_MODE = "transaction";
export const LEGACY_SEAT_WRITE_MODE = "seat";
export const WRITE_COORD_DIR_NAME = ".shiori-tx";
export const WRITE_COORD_STATE_FILE = "state.json";
export const WRITE_COORD_SCHEMA = "shiori-write-coordination";
export const WRITE_COORD_FORMAT_VERSION = 1;
export const WRITE_COORD_READY = "ready";
export const RECOVERY_MARKER_FILE = "recovery-pending";
export const WRITE_COORD_UNAVAILABLE_CODE = "WRITE_COORDINATION_UNAVAILABLE";
export const COORD_PROBE_PREFIX = ".write-probe-";
const STATE_TMP_PREFIX = ".state.json.tmp-";
const INIT_DIR_PREFIX = ".shiori-tx.init-";
const TX_RECEIPT_DIR = "receipts";
const INIT_RACE_IO = new Set(["EEXIST", "ENOTEMPTY", "EPERM", "EACCES", "EBUSY"]);
const TRANSIENT_READ_IO = new Set(["EPERM", "EBUSY"]);
const RECOVERY_MARKERS = new Set([
  RECOVERY_MARKER_FILE,
  "recovery-required",
  "recovering",
  "migration-pending",
  // 0.7-08：tx-coordinator 的恢复未完成标记（与 write-coordinator 共用 .shiori-tx）。
  "recovery-incomplete.json",
]);
// 0.7-08：tx-coordinator 在 .shiori-tx 下的合法内部条目（子目录/文件）；未知条目仍
// 走 state-unknown fail-closed，绝不因兼容统一协调目录而放行任意内容。
const TX_COORD_INTERNAL_ENTRIES = new Set(["receipts", "wal", "staged", "txs"]);
const TX_COORD_STATE_VERSION = 1;
const TX_COORD_STATUSES = new Set(["idle", "committing", "recovering", "recovery-incomplete"]);

export function normalizeWriteMode(writeMode = DEFAULT_WRITE_MODE) {
  if (!WRITE_MODES.includes(writeMode)) {
    throw new TypeError(`writeMode must be one of ${WRITE_MODES.join(", ")}, got ${JSON.stringify(writeMode)}`);
  }
  return writeMode;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 结构化 fail-closed 错误：code 稳定，details.reason 给出可诊断原因。 */
export function writeCoordinationUnavailable(reason, message, details = {}) {
  const error = new Error(`WRITE_COORDINATION_UNAVAILABLE (${reason}): ${message}`);
  error.name = "ShioriError";
  error.code = WRITE_COORD_UNAVAILABLE_CODE;
  error.details = { mode: "transaction", reason, ...details };
  return error;
}

function wrapFailure(reason, message, cause, extra = {}) {
  const error = writeCoordinationUnavailable(reason, message, {
    ioCode: typeof cause?.code === "string" ? cause.code : null,
    causeMessage: cause?.message ?? null,
    ...extra,
  });
  if (cause !== undefined) error.cause = cause;
  return error;
}

function isTxStateShape(payload) {
  return isPlainObject(payload) && payload.schema === undefined && payload.version === TX_COORD_STATE_VERSION;
}

function validateState(payload) {
  if (!isPlainObject(payload)) return { ok: false, reason: "state-invalid", message: "state.json is not a JSON object" };
  if (isTxStateShape(payload)) {
    // 0.7-08：共享 .shiori-tx/state.json 也可能由 tx-coordinator 持有（schema-less，
    // 以 version:1 + seq/status 判定）。只有 idle 才是 ready；恢复类状态 fail-closed。
    if (!Number.isInteger(payload.seq) || payload.seq < 0) {
      return { ok: false, reason: "state-invalid", message: "tx coordination seq must be a non-negative integer" };
    }
    if (typeof payload.status !== "string" || !TX_COORD_STATUSES.has(payload.status)) {
      return { ok: false, reason: "state-invalid", message: `tx coordination status is ${JSON.stringify(payload.status)}` };
    }
    if (typeof payload.updatedAt !== "string" || payload.updatedAt.length === 0) {
      return { ok: false, reason: "state-invalid", message: "coordination updatedAt must be a non-empty string" };
    }
    if (payload.operationId !== null && payload.operationId !== undefined && typeof payload.operationId !== "string") {
      return { ok: false, reason: "state-invalid", message: "tx coordination operationId must be a string or null" };
    }
    if (payload.status === "recovery-incomplete") {
      return { ok: false, reason: "recovery-pending", state: payload.status, message: "tx coordination state is \"recovery-incomplete\"; recovery must complete before writing" };
    }
    if (payload.status !== "idle") {
      return { ok: false, reason: "state-not-ready", state: payload.status, message: `tx coordination state is ${JSON.stringify(payload.status)}; expected "idle"` };
    }
    return { ok: true, tx: true, state: "ready", generation: payload.seq + 1, payload };
  }
  if (payload.schema !== WRITE_COORD_SCHEMA) {
    return { ok: false, reason: "state-schema-unknown", message: `unknown coordination schema ${JSON.stringify(payload.schema)}` };
  }
  if (payload.formatVersion !== WRITE_COORD_FORMAT_VERSION) {
    return { ok: false, reason: "state-version-unsupported", message: `unsupported coordination formatVersion ${JSON.stringify(payload.formatVersion)}` };
  }
  if (payload.writeMode !== "transaction") {
    return { ok: false, reason: "state-mode-mismatch", message: `coordination state writeMode is ${JSON.stringify(payload.writeMode)}` };
  }
  if (!Number.isInteger(payload.generation) || payload.generation < 1) {
    return { ok: false, reason: "state-invalid", message: "coordination generation must be a positive integer" };
  }
  if (typeof payload.updatedAt !== "string" || payload.updatedAt.length === 0) {
    return { ok: false, reason: "state-invalid", message: "coordination updatedAt must be a non-empty string" };
  }
  if (payload.state !== WRITE_COORD_READY) {
    return { ok: false, reason: "state-not-ready", state: payload.state ?? null, message: `coordination state is ${JSON.stringify(payload.state)}; expected "ready"` };
  }
  return { ok: true, state: payload.state, generation: payload.generation, payload };
}

function freshState(nowMs) {
  return {
    schema: WRITE_COORD_SCHEMA,
    formatVersion: WRITE_COORD_FORMAT_VERSION,
    writeMode: "transaction",
    state: WRITE_COORD_READY,
    generation: 1,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

function serializeState(payload) {
  return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function unexpectedEntry(entries) {
  for (const name of entries) {
    if (name === WRITE_COORD_STATE_FILE) continue;
    if (name.startsWith(COORD_PROBE_PREFIX)) continue;
    if (name.startsWith(STATE_TMP_PREFIX)) continue;
    if (RECOVERY_MARKERS.has(name)) {
      return { reason: "recovery-pending", entry: name };
    }
    if (TX_COORD_INTERNAL_ENTRIES.has(name)) continue;
    return { reason: "state-unknown", entry: name };
  }
  return null;
}

// ── 异步检查（create/verify/refresh/runTransaction 使用）────────────────────

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readFileWithRetryAsync(io, file, attempts = 8, delayMs = 5) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await io.readFile(file, "utf8");
    } catch (error) {
      last = error;
      if (!TRANSIENT_READ_IO.has(error?.code)) throw error;
      await sleep(delayMs);
    }
  }
  throw last;
}

async function cleanupInitDirAsync(io, dir) {
  if (typeof io.rm === "function") {
    try {
      await io.rm(dir, { recursive: true, force: true });
      return;
    } catch { /* fallback to manual recursive cleanup */ }
  }
  try {
    const entries = await io.readdir(dir);
    for (const name of entries) {
      const child = path.join(dir, name);
      try {
        const st = await io.lstat(child);
        if (st.isDirectory() && !st.isSymbolicLink()) {
          await cleanupInitDirAsync(io, child);
        } else {
          await io.unlink(child);
        }
      } catch { /* best effort */ }
    }
  } catch { /* best effort */ }
  try {
    await io.rmdir(dir);
  } catch { /* best effort */ }
}

async function initCoordDirAsync({ io, txDir, payload }) {
  // 情形 A：.shiori-tx 尚不存在时，先在同级唯一临时目录内写全 receipts + state.json，
  // 再以整目录 rename 原子发布。并发冷启动只有一个 rename 胜出，落败方清理临时目录后
  // 重读并严格校验赢家发布的状态，绝不覆盖已有状态。
  const parentDir = path.dirname(txDir);
  const tmpDir = path.join(parentDir, `${INIT_DIR_PREFIX}${process.pid}-${randomUUID()}`);
  const receiptsDir = path.join(tmpDir, TX_RECEIPT_DIR);
  const tmpState = path.join(tmpDir, `${STATE_TMP_PREFIX}${process.pid}-${randomUUID()}`);
  const stagedState = path.join(tmpDir, WRITE_COORD_STATE_FILE);
  let createdTmpDir = false;
  try {
    try {
      await io.mkdir(tmpDir);
      createdTmpDir = true;
      await io.mkdir(receiptsDir);
    } catch (error) {
      throw wrapFailure("coord-create-failed", `cannot create coordination directory ${txDir}: ${error?.message}`, error);
    }
    try {
      await io.writeFile(tmpState, serializeState(payload), { flag: "wx", mode: 0o600 });
      await io.rename(tmpState, stagedState);
    } catch (error) {
      throw wrapFailure("coord-not-writable", `cannot initialize coordination state: ${error?.message}`, error);
    }
    try {
      await io.rename(tmpDir, txDir);
      createdTmpDir = false;
      return { published: true };
    } catch (error) {
      let appeared = null;
      try { appeared = await io.lstat(txDir); } catch { appeared = null; }
      if (INIT_RACE_IO.has(error?.code) && appeared !== null) {
        return { published: false };
      }
      throw wrapFailure("coord-not-writable", `cannot publish coordination directory ${txDir}: ${error?.message}`, error);
    }
  } finally {
    if (createdTmpDir) await cleanupInitDirAsync(io, tmpDir);
  }
}

async function publishStateExclusiveAsync(io, txDir, stateFile, payload) {
  // 情形 B：.shiori-tx 已存在但 state.json 缺失时，严禁 rename 覆盖目标；
  // 优先写临时文件后 link(tmp, stateFile)（遇已存在必报 EEXIST 且原子可见），
  // 缺 link 或跨设备/不支持时退回 writeFile(..., { flag: "wx" }) 排他创建。
  const data = serializeState(payload);
  if (typeof io.link === "function") {
    const tmp = path.join(txDir, `${STATE_TMP_PREFIX}${process.pid}-${randomUUID()}`);
    try {
      await io.writeFile(tmp, data, { flag: "wx", mode: 0o600 });
      try {
        await io.link(tmp, stateFile);
        return { published: true };
      } catch (error) {
        if (error?.code === "EEXIST" || INIT_RACE_IO.has(error?.code)) {
          return { published: false, raceError: error };
        }
        if (error?.code !== "EXDEV" && error?.code !== "ENOSYS" && error?.code !== "EOPNOTSUPP" && error?.code !== "ENOTSUP") {
          throw error;
        }
      }
    } finally {
      try { await io.unlink(tmp); } catch { /* best effort */ }
    }
  }
  try {
    await io.writeFile(stateFile, data, { flag: "wx", mode: 0o600 });
    return { published: true };
  } catch (error) {
    if (error?.code === "EEXIST" || INIT_RACE_IO.has(error?.code)) {
      return { published: false, raceError: error };
    }
    throw error;
  }
}

async function readExistingStateAsync(io, stateFile) {
  try {
    const stateStat = await io.lstat(stateFile);
    if (stateStat.isSymbolicLink() || !stateStat.isFile()) {
      throw wrapFailure("state-invalid", "coordination state path is not a regular file");
    }
    return await readFileWithRetryAsync(io, stateFile);
  } catch (error) {
    if (error?.code === WRITE_COORD_UNAVAILABLE_CODE) throw error;
    if (error?.code === "ENOENT") return null;
    throw wrapFailure("state-unreadable", `cannot read coordination state: ${error?.message}`, error);
  }
}

async function writeStateAtomicAsync(io, txDir, stateFile, payload) {
  const tmp = path.join(txDir, `${STATE_TMP_PREFIX}${process.pid}-${randomUUID()}`);
  try {
    await io.writeFile(tmp, serializeState(payload), { flag: "wx", mode: 0o600 });
    await io.rename(tmp, stateFile);
  } catch (error) {
    try { await io.unlink(tmp); } catch { /* best effort */ }
    throw error;
  }
}

async function checkCoordinationAsync({ io, txDir, stateFile, now, runtime }) {
  let stat;
  try {
    stat = await io.lstat(txDir);
  } catch (error) {
    if (error?.code !== "ENOENT") throw wrapFailure("coord-unreadable", `cannot inspect coordination directory ${txDir}: ${error?.message}`, error);
    stat = null;
  }
  if (stat === null) {
    if (runtime?.initialized) {
      throw wrapFailure("coord-missing", `coordination directory disappeared after initialization; refusing to recreate: ${txDir}`);
    }
    await initCoordDirAsync({ io, txDir, payload: freshState(now()) });
    try {
      stat = await io.lstat(txDir);
    } catch (error) {
      throw wrapFailure("coord-unreadable", `cannot inspect coordination directory after create: ${error?.message}`, error);
    }
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw wrapFailure("coord-not-directory", `coordination path ${txDir} exists but is not a real directory`);
  }

  let entries;
  try {
    entries = await io.readdir(txDir);
  } catch (error) {
    throw wrapFailure("coord-unreadable", `cannot list coordination directory: ${error?.message}`, error);
  }
  const odd = unexpectedEntry(entries);
  if (odd) {
    throw wrapFailure(odd.reason, `unexpected entry ${JSON.stringify(odd.entry)} in coordination directory ${txDir}`);
  }

  let raw = await readExistingStateAsync(io, stateFile);

  if (raw === null) {
    // 仅首次初始化允许建立初版 ready 状态；运行期状态文件消失属于状态丢失，
    // 必须 fail-closed 拒绝，绝不能静默重置 generation。
    if (runtime?.initialized) {
      throw wrapFailure("state-missing", `coordination state file disappeared after initialization; refusing to reset generation: ${stateFile}`);
    }
    const payload = freshState(now());
    let publishResult;
    try {
      publishResult = await publishStateExclusiveAsync(io, txDir, stateFile, payload);
    } catch (error) {
      throw wrapFailure("coord-not-writable", `cannot initialize coordination state: ${error?.message}`, error);
    }
    raw = await readExistingStateAsync(io, stateFile);
    if (raw === null) {
      const cause = publishResult?.raceError;
      throw wrapFailure(
        "coord-not-writable",
        `cannot initialize coordination state: ${cause?.message ?? "state file missing after publish"}`,
        cause,
      );
    }
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (error) {
    throw wrapFailure("state-invalid", `coordination state is not valid JSON: ${error?.message}`);
  }
  const verdict = validateState(payload);
  if (!verdict.ok) throw wrapFailure(verdict.reason, verdict.message, undefined, verdict.state !== undefined ? { coordState: verdict.state } : {});
  if (runtime) runtime.initialized = true;

  const probeFile = path.join(txDir, `${COORD_PROBE_PREFIX}${process.pid}-${randomUUID()}`);
  try {
    await io.writeFile(probeFile, "ok", { flag: "wx", mode: 0o600 });
  } catch (error) {
    throw wrapFailure("coord-not-writable", `coordination directory is not writable: ${error?.message}`, error);
  } finally {
    try { await io.unlink(probeFile); } catch { /* leftover probe ignored by unexpectedEntry */ }
  }

  return { state: verdict.state, generation: verdict.generation, updatedAt: verdict.payload.updatedAt };
}

// ── 同步检查（工具层 assertWritable 每次调用即验证，不依赖缓存）────────────────

function cleanupInitDirSync(syncIo, dir) {
  if (typeof syncIo.rmSync === "function") {
    try {
      syncIo.rmSync(dir, { recursive: true, force: true });
      return;
    } catch { /* fallback to manual recursive cleanup */ }
  }
  try {
    const entries = syncIo.readdirSync(dir);
    for (const name of entries) {
      const child = path.join(dir, name);
      try {
        const st = syncIo.lstatSync(child);
        if (st.isDirectory() && !st.isSymbolicLink()) {
          cleanupInitDirSync(syncIo, child);
        } else {
          syncIo.unlinkSync(child);
        }
      } catch { /* best effort */ }
    }
  } catch { /* best effort */ }
  try {
    syncIo.rmdirSync(dir);
  } catch { /* best effort */ }
}

function initCoordDirSync({ syncIo, txDir, payload }) {
  const parentDir = path.dirname(txDir);
  const tmpDir = path.join(parentDir, `${INIT_DIR_PREFIX}${process.pid}-${randomUUID()}`);
  const receiptsDir = path.join(tmpDir, TX_RECEIPT_DIR);
  const tmpState = path.join(tmpDir, `${STATE_TMP_PREFIX}${process.pid}-${randomUUID()}`);
  const stagedState = path.join(tmpDir, WRITE_COORD_STATE_FILE);
  let createdTmpDir = false;
  let fd;
  try {
    try {
      syncIo.mkdirSync(tmpDir);
      createdTmpDir = true;
      syncIo.mkdirSync(receiptsDir);
    } catch (error) {
      throw wrapFailure("coord-create-failed", `cannot create coordination directory ${txDir}: ${error?.message}`, error);
    }
    try {
      fd = syncIo.openSync(tmpState, "wx", 0o600);
      syncIo.writeFileSync(fd, serializeState(payload));
      syncIo.fsyncSync?.(fd);
      syncIo.closeSync(fd);
      fd = undefined;
      syncIo.renameSync(tmpState, stagedState);
    } catch (error) {
      if (fd !== undefined) { try { syncIo.closeSync(fd); } catch { /* ignore */ } fd = undefined; }
      throw wrapFailure("coord-not-writable", `cannot initialize coordination state: ${error?.message}`, error);
    }
    try {
      syncIo.renameSync(tmpDir, txDir);
      createdTmpDir = false;
      return { published: true };
    } catch (error) {
      let appeared = null;
      try { appeared = syncIo.lstatSync(txDir); } catch { appeared = null; }
      if (INIT_RACE_IO.has(error?.code) && appeared !== null) {
        return { published: false };
      }
      throw wrapFailure("coord-not-writable", `cannot publish coordination directory ${txDir}: ${error?.message}`, error);
    }
  } finally {
    if (fd !== undefined) { try { syncIo.closeSync(fd); } catch { /* ignore */ } }
    if (createdTmpDir) cleanupInitDirSync(syncIo, tmpDir);
  }
}

function publishStateExclusiveSync(syncIo, txDir, stateFile, payload) {
  const data = serializeState(payload);
  if (typeof syncIo.linkSync === "function") {
    const tmp = path.join(txDir, `${STATE_TMP_PREFIX}${process.pid}-${randomUUID()}`);
    let fd;
    try {
      fd = syncIo.openSync(tmp, "wx", 0o600);
      syncIo.writeFileSync(fd, data);
      syncIo.fsyncSync?.(fd);
      syncIo.closeSync(fd);
      fd = undefined;
      try {
        syncIo.linkSync(tmp, stateFile);
        return { published: true };
      } catch (error) {
        if (error?.code === "EEXIST" || INIT_RACE_IO.has(error?.code)) {
          return { published: false, raceError: error };
        }
        if (error?.code !== "EXDEV" && error?.code !== "ENOSYS" && error?.code !== "EOPNOTSUPP" && error?.code !== "ENOTSUP") {
          throw error;
        }
      }
    } finally {
      if (fd !== undefined) { try { syncIo.closeSync(fd); } catch { /* ignore */ } }
      try { syncIo.unlinkSync(tmp); } catch { /* best effort */ }
    }
  }
  let fd;
  try {
    fd = syncIo.openSync(stateFile, "wx", 0o600);
    syncIo.writeFileSync(fd, data);
    syncIo.fsyncSync?.(fd);
    syncIo.closeSync(fd);
    fd = undefined;
    return { published: true };
  } catch (error) {
    if (fd !== undefined) { try { syncIo.closeSync(fd); } catch { /* ignore */ } }
    if (error?.code === "EEXIST" || INIT_RACE_IO.has(error?.code)) {
      return { published: false, raceError: error };
    }
    throw error;
  }
}

function readExistingStateSync(syncIo, stateFile) {
  try {
    const stateStat = syncIo.lstatSync(stateFile);
    if (stateStat.isSymbolicLink() || !stateStat.isFile()) {
      throw wrapFailure("state-invalid", "coordination state path is not a regular file");
    }
    return syncIo.readFileSync(stateFile, "utf8");
  } catch (error) {
    if (error?.code === WRITE_COORD_UNAVAILABLE_CODE) throw error;
    if (error?.code === "ENOENT") return null;
    throw wrapFailure("state-unreadable", `cannot read coordination state: ${error?.message}`, error);
  }
}

function checkCoordinationSync({ syncIo, txDir, stateFile, now, runtime }) {
  let stat;
  try {
    stat = syncIo.lstatSync(txDir);
  } catch (error) {
    if (error?.code !== "ENOENT") throw wrapFailure("coord-unreadable", `cannot inspect coordination directory ${txDir}: ${error?.message}`, error);
    stat = null;
  }
  if (stat === null) {
    if (runtime?.initialized) {
      throw wrapFailure("coord-missing", `coordination directory disappeared after initialization; refusing to recreate: ${txDir}`);
    }
    initCoordDirSync({ syncIo, txDir, payload: freshState(now()) });
    try {
      stat = syncIo.lstatSync(txDir);
    } catch (error) {
      throw wrapFailure("coord-unreadable", `cannot inspect coordination directory after create: ${error?.message}`, error);
    }
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw wrapFailure("coord-not-directory", `coordination path ${txDir} exists but is not a real directory`);
  }

  let entries;
  try {
    entries = syncIo.readdirSync(txDir);
  } catch (error) {
    throw wrapFailure("coord-unreadable", `cannot list coordination directory: ${error?.message}`, error);
  }
  const odd = unexpectedEntry(entries);
  if (odd) {
    throw wrapFailure(odd.reason, `unexpected entry ${JSON.stringify(odd.entry)} in coordination directory ${txDir}`);
  }

  let raw = readExistingStateSync(syncIo, stateFile);

  if (raw === null) {
    // 与异步检查一致：运行期 state.json 消失必须拒写，首次初始化只做排他发布。
    if (runtime?.initialized) {
      throw wrapFailure("state-missing", `coordination state file disappeared after initialization; refusing to reset generation: ${stateFile}`);
    }
    const payload = freshState(now());
    let publishResult;
    try {
      publishResult = publishStateExclusiveSync(syncIo, txDir, stateFile, payload);
    } catch (error) {
      throw wrapFailure("coord-not-writable", `cannot initialize coordination state: ${error?.message}`, error);
    }
    raw = readExistingStateSync(syncIo, stateFile);
    if (raw === null) {
      const cause = publishResult?.raceError;
      throw wrapFailure(
        "coord-not-writable",
        `cannot initialize coordination state: ${cause?.message ?? "state file missing after publish"}`,
        cause,
      );
    }
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (error) {
    throw wrapFailure("state-invalid", `coordination state is not valid JSON: ${error?.message}`);
  }
  const verdict = validateState(payload);
  if (!verdict.ok) throw wrapFailure(verdict.reason, verdict.message, undefined, verdict.state !== undefined ? { coordState: verdict.state } : {});
  if (runtime) runtime.initialized = true;

  const probeFile = path.join(txDir, `${COORD_PROBE_PREFIX}${process.pid}-${randomUUID()}`);
  let fd;
  try {
    fd = syncIo.openSync(probeFile, "wx", 0o600);
    syncIo.writeFileSync(fd, "ok");
    syncIo.closeSync(fd);
    fd = undefined;
  } catch (error) {
    if (fd !== undefined) { try { syncIo.closeSync(fd); } catch { /* ignore */ } }
    throw wrapFailure("coord-not-writable", `coordination directory is not writable: ${error?.message}`, error);
  } finally {
    try { syncIo.unlinkSync(probeFile); } catch { /* leftover probe ignored */ }
  }

  return { state: verdict.state, generation: verdict.generation, updatedAt: verdict.payload.updatedAt };
}

function validateDataRoot(dataRoot) {
  if (typeof dataRoot !== "string" || dataRoot.length === 0 || !path.isAbsolute(dataRoot)) {
    throw new TypeError("createWriteCoordinator requires an absolute dataRoot path");
  }
}

async function createTransactionCoordinator({
  dataRoot,
  instanceId = randomUUID(),
  lockTimeoutMs = 10_000,
  retryMs = 50,
  now = Date.now,
  io,
  syncIo,
} = {}) {
  validateDataRoot(dataRoot);
  if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0) throw new TypeError("Invalid lockTimeoutMs");
  if (!Number.isFinite(retryMs) || retryMs <= 0) throw new TypeError("Invalid lock retryMs");
  if (typeof instanceId !== "string" || instanceId.length === 0) throw new TypeError("Invalid coordinator instanceId");
  const asyncIo = io ?? fsp;
  const fs = syncIo ?? fsSync;
  let realRoot;
  try {
    realRoot = await asyncIo.realpath(dataRoot);
  } catch (error) {
    throw wrapFailure("root-unavailable", `dataRoot is not accessible: ${dataRoot}: ${error?.message}`, error);
  }
  const txDir = path.join(realRoot, WRITE_COORD_DIR_NAME);
  const stateFile = path.join(txDir, WRITE_COORD_STATE_FILE);
  // runtime.initialized 一旦看到/建立合法协调状态即置 true；之后任何状态丢失
  // （dataRoot/.shiori-tx/state.json 被删）都必须 fail-closed，禁止静默重建/重置。
  const runtime = { initialized: false };
  let lastError = null;
  let last = { writable: false, state: "uninitialized", generation: null, reason: "uninitialized", checkedAt: null };

  function applyOk(info) {
    lastError = null;
    last = {
      writable: true,
      state: info.state,
      generation: info.generation,
      reason: null,
      checkedAt: new Date(now()).toISOString(),
    };
  }

  function applyFailure(error) {
    const wrapped = error?.code === WRITE_COORD_UNAVAILABLE_CODE
      ? error
      : wrapFailure("check-failed", error?.message ?? String(error), error);
    lastError = wrapped;
    last = {
      writable: false,
      state: "blocked",
      generation: null,
      reason: wrapped.details?.reason ?? "unavailable",
      checkedAt: new Date(now()).toISOString(),
    };
    return wrapped;
  }

  function status() {
    return {
      mode: "transaction",
      writeMode: "transaction",
      failureMode: "closed",
      instanceId,
      dataRoot: realRoot,
      coordDir: txDir,
      stateFile,
      writable: last.writable,
      readonly: !last.writable,
      state: last.state,
      generation: last.generation,
      reason: last.reason,
      checkedAt: last.checkedAt,
      error: lastError === null ? null : {
        code: lastError.code ?? null,
        reason: lastError.details?.reason ?? null,
        message: lastError.message,
      },
    };
  }

  async function refresh() {
    try {
      applyOk(await checkCoordinationAsync({ io: asyncIo, txDir, stateFile, now, runtime }));
    } catch (error) {
      applyFailure(error);
    }
    return status();
  }

  async function verify() {
    const current = await refresh();
    if (!current.writable) {
      throw lastError ?? writeCoordinationUnavailable("unavailable", "write coordination is unavailable");
    }
    return current;
  }

  function assertWritable() {
    try {
      applyOk(checkCoordinationSync({ syncIo: fs, txDir, stateFile, now, runtime }));
      return status();
    } catch (error) {
      throw applyFailure(error);
    }
  }

  async function runTransaction(fn, opts = {}) {
    if (typeof fn !== "function") throw new TypeError("runTransaction requires a callback function");
    const timeoutMs = opts.timeoutMs ?? lockTimeoutMs;
    const retryMsOption = opts.retryMs ?? retryMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new TypeError("Invalid transaction timeoutMs");
    if (!Number.isFinite(retryMsOption) || retryMsOption <= 0) throw new TypeError("Invalid transaction retryMs");
    await verify();
    try {
      return await withLock(realRoot, {
        timeoutMs,
        retryMs: retryMsOption,
        owner: { app: "shiori", workspace: "library", instance: instanceId },
      }, async () => {
        await verify();
        return fn({
          mode: "transaction",
          instanceId,
          dataRoot: realRoot,
          operationId: opts.operationId ?? null,
        });
      });
    } catch (error) {
      if (error?.code === "LOCK_BUSY" && isPlainObject(error.details)) {
        error.details = { ...error.details, writeMode: "transaction", instanceId };
      }
      throw error;
    }
  }

  async function requireCoordDirPresent(action) {
    let dirStat;
    try {
      dirStat = await asyncIo.lstat(txDir);
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw wrapFailure("coord-missing", `coordination directory is missing; ${action}: ${txDir}`);
      }
      throw wrapFailure("coord-unreadable", `cannot inspect coordination directory: ${error?.message}`, error);
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw wrapFailure("coord-not-directory", `coordination path ${txDir} exists but is not a real directory`);
    }
  }

  async function markRecoveryPending(reason = "manual recovery marker") {
    // 走注入的 asyncIo，全程在 .shiori-lock 内写标记，且运行期绝不创建缺失的协调目录（R1/R2）。
    await requireCoordDirPresent("cannot write recovery marker");
    const marker = path.join(txDir, RECOVERY_MARKER_FILE);
    try {
      await withLock(realRoot, {
        timeoutMs: lockTimeoutMs,
        retryMs,
        owner: { app: "shiori", workspace: "library", instance: instanceId, reason: "mark-recovery-pending" },
      }, async () => {
        await requireCoordDirPresent("cannot write recovery marker");
        try {
          await asyncIo.writeFile(marker, `${JSON.stringify({ reason, at: new Date(now()).toISOString() })}\n`, "utf8");
        } catch (error) {
          throw wrapFailure("coord-not-writable", `cannot write recovery marker: ${error?.message}`, error);
        }
      });
    } catch (error) {
      if (error?.code === "LOCK_BUSY" && isPlainObject(error.details)) {
        error.details = { ...error.details, writeMode: "transaction", instanceId };
      }
      throw error;
    }
    return refresh();
  }

  async function completeRecovery() {
    // 只处理已知 schema 的结构化恢复：state 非 ready 或任意恢复标记文件。
    // 损坏 JSON / 未知 schema / 未知条目不会被这里悄悄掩盖。
    // 全程持 .shiori-lock、读写与清理统一走注入的 asyncIo；state 已 ready 且无
    // 标记时严格幂等：不重写 state.json、不自增 generation。
    // 锁前先检查协调目录（以及其下的 dataRoot）仍在：根目录被删时明确报
    // coord-missing，而不是在缺失根上尝试建锁/重建目录。
    await requireCoordDirPresent("cannot complete recovery");
    try {
      await withLock(realRoot, {
        timeoutMs: lockTimeoutMs,
        retryMs,
        owner: { app: "shiori", workspace: "library", instance: instanceId, reason: "recovery" },
      }, async () => {
        let dirStat;
        try {
          dirStat = await asyncIo.lstat(txDir);
        } catch (error) {
          if (error?.code === "ENOENT") {
            throw wrapFailure("coord-missing", `coordination directory is missing; refusing to recreate during recovery: ${txDir}`);
          }
          throw wrapFailure("coord-unreadable", `cannot inspect coordination directory: ${error?.message}`, error);
        }
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
          throw wrapFailure("coord-not-directory", `coordination path ${txDir} exists but is not a real directory`);
        }
        let entries;
        try {
          entries = await asyncIo.readdir(txDir);
        } catch (error) {
          throw wrapFailure("coord-unreadable", `cannot list coordination directory: ${error?.message}`, error);
        }
        // 只允许协调器自己会产生的条目；未知条目保持 fail-closed，不被恢复悄悄掩盖。
        for (const name of entries) {
          if (name === WRITE_COORD_STATE_FILE || name.startsWith(COORD_PROBE_PREFIX)
            || name.startsWith(STATE_TMP_PREFIX) || RECOVERY_MARKERS.has(name)
            || TX_COORD_INTERNAL_ENTRIES.has(name)) continue;
          throw wrapFailure("state-unknown", `unexpected entry ${JSON.stringify(name)} in coordination directory ${txDir}`);
        }
        let raw;
        try {
          const stateStat = await asyncIo.lstat(stateFile);
          if (stateStat.isSymbolicLink() || !stateStat.isFile()) {
            throw wrapFailure("state-invalid", "coordination state path is not a regular file");
          }
          raw = await asyncIo.readFile(stateFile, "utf8");
        } catch (error) {
          if (error?.code === WRITE_COORD_UNAVAILABLE_CODE) throw error;
          if (error?.code === "ENOENT") {
            throw wrapFailure("state-missing", `coordination state file is missing; refusing to recreate during recovery: ${stateFile}`);
          }
          throw wrapFailure("state-invalid", `cannot read coordination state for recovery: ${error?.message}`, error);
        }
        let payload;
        try { payload = JSON.parse(raw); } catch (error) {
          throw wrapFailure("state-invalid", `coordination state is not valid JSON: ${error?.message}`);
        }
        if (isTxStateShape(payload)) {
          // 共享 .shiori-tx/state.json 的 tx-coordinator schema：仅 idle 可直接视为已恢复；
          // committing/recovering/recovery-incomplete 由本方法收敛回 idle（seq+1），保留
          // 其余字段，绝不把 tx 状态改写成 write-coordinator 自己的 legacy schema。
          const verdict = validateState(payload);
          if (!verdict.ok && verdict.reason !== "state-not-ready" && verdict.reason !== "recovery-pending") {
            throw wrapFailure(verdict.reason, verdict.message, undefined, verdict.state !== undefined ? { coordState: verdict.state } : {});
          }
          if (payload.status !== "idle") {
            const ts = new Date(now()).toISOString();
            const next = {
              ...payload,
              status: "idle",
              operationId: null,
              seq: payload.seq + 1,
              updatedAt: ts,
              recoveredAt: ts,
            };
            try {
              await writeStateAtomicAsync(asyncIo, txDir, stateFile, next);
            } catch (error) {
              throw wrapFailure("coord-not-writable", `cannot complete coordination recovery: ${error?.message}`, error);
            }
          }
        } else {
          if (!isPlainObject(payload) || payload.schema !== WRITE_COORD_SCHEMA
            || payload.formatVersion !== WRITE_COORD_FORMAT_VERSION || payload.writeMode !== "transaction"
            || !Number.isInteger(payload.generation) || payload.generation < 1) {
            throw wrapFailure("state-invalid", "coordination state is not a known transaction state");
          }
          if (payload.state !== WRITE_COORD_READY) {
            const ts = new Date(now()).toISOString();
            const next = {
              ...payload,
              state: WRITE_COORD_READY,
              generation: payload.generation + 1,
              updatedAt: ts,
              recoveredAt: ts,
            };
            try {
              await writeStateAtomicAsync(asyncIo, txDir, stateFile, next);
            } catch (error) {
              throw wrapFailure("coord-not-writable", `cannot complete coordination recovery: ${error?.message}`, error);
            }
          }
        }
        // 清理 RECOVERY_MARKERS 全部成员（不限于 recovery-pending）。
        for (const name of entries) {
          if (!RECOVERY_MARKERS.has(name)) continue;
          try {
            await asyncIo.unlink(path.join(txDir, name));
          } catch (error) {
            if (error?.code === "ENOENT") continue;
            throw wrapFailure("coord-not-writable", `cannot clear recovery marker ${name}: ${error?.message}`, error);
          }
        }
      });
    } catch (error) {
      if (error?.code === "LOCK_BUSY" && isPlainObject(error.details)) {
        error.details = { ...error.details, writeMode: "transaction", instanceId };
      }
      throw error;
    }
    return refresh();
  }

  const coordinator = {
    mode: "transaction",
    writeMode: "transaction",
    failureMode: "closed",
    instanceId,
    dataRoot: realRoot,
    coordDir: txDir,
    stateFile,
    assertWritable,
    status,
    refresh,
    poll: refresh,
    verify,
    runTransaction,
    markRecoveryPending,
    completeRecovery,
    stop() {},
  };
  coordinator.guard = {
    failureMode: "closed",
    assertWritable,
    status,
    poll: refresh,
    start() {},
    stop() {},
  };
  await refresh();
  return coordinator;
}

async function createSeatCoordinator(options = {}) {
  const { createSeatGuard } = await import("./seat.mjs");
  const seat = await createSeatGuard({ ...options, writeMode: "seat" });
  const dataRoot = options.dataRoot;
  validateDataRoot(dataRoot);
  const realRoot = await fsp.realpath(dataRoot);
  const lockTimeoutMs = options.lockTimeoutMs ?? 10_000;
  const retryMs = options.retryMs ?? 50;
  const instanceId = seat.registry.instanceId;
  const coordinator = {
    mode: "seat",
    writeMode: "seat",
    instanceId,
    dataRoot: realRoot,
    seat,
    guard: seat.guard,
    assertWritable(...args) { return seat.guard.assertWritable(...args); },
    status() {
      return { ...seat.status(), mode: "seat", writeMode: "seat", instanceId, dataRoot: realRoot };
    },
    async refresh() { await seat.guard.poll(); return coordinator.status(); },
    async verify() { await seat.guard.poll(); seat.guard.assertWritable(); return coordinator.status(); },
    async runTransaction(fn, opts = {}) {
      if (typeof fn !== "function") throw new TypeError("runTransaction requires a callback function");
      const timeoutMs = opts.timeoutMs ?? lockTimeoutMs;
      const retry = opts.retryMs ?? retryMs;
      await seat.guard.poll();
      seat.guard.assertWritable();
      return withLock(realRoot, {
        timeoutMs,
        retryMs: retry,
        owner: { app: "shiori", workspace: "library", instance: instanceId },
      }, async () => {
        seat.guard.assertWritable();
        return fn({ mode: "seat", instanceId, dataRoot: realRoot, operationId: opts.operationId ?? null });
      });
    },
    async stop() { return seat.stop(); },
  };
  return coordinator;
}

/**
 * 统一写权协调器工厂。
 * @param {object} opts
 * @param {string} opts.dataRoot 记忆库根（绝对路径）
 * @param {"transaction"|"seat"} [opts.writeMode="transaction"]
 *   默认 transaction（0.7 短事务）。seat 为 0.6 回退，委托 seat.mjs。
 * @param {string} [opts.instanceId] 诊断用实例 id
 * @param {number} [opts.lockTimeoutMs=10000] 短事务获取 .shiori-lock 的等待上限
 * @param {number} [opts.retryMs=50] 锁重试间隔
 * @param {() => number} [opts.now] 时钟注入（测试）
 * @param {object} [opts.io] / [opts.syncIo] fs 故障注入缝（测试；默认 node:fs）
 */
export async function createWriteCoordinator(options = {}) {
  const writeMode = normalizeWriteMode(options.writeMode);
  if (writeMode === "seat") return createSeatCoordinator({ ...options, writeMode });
  return createTransactionCoordinator({ ...options, writeMode });
}

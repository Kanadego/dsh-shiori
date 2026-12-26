// Shiori 0.7-03 · T13 版本守卫：0.6 / 0.7 库真实隔离与占位哨兵。
//
// 不是「只在 0.7 库写一个 0.6 不认识的 JSON 标记」：旧端根本不看未知文件。
// 本模块提供三层真实机制：
// 1. 库清单 .shiori-library.json：formatVersion=2 (0.7)。0.7 侧识别清单：
//    - 有合法清单且 state:"ready" → 0.7 库；
//    - 无清单但存在 0.6 数据 → 拒绝 0.7 直写（UPGRADE_REQUIRED），要求先
//      upgradeLibraryCopy() 复制升级到独立新库；源 0.6 库原样保留；
//    - 清单损坏/版本过新/升级未完成 → fail-closed 拒绝；
//    - 空库（仅运行时产物）→ 写 fresh 清单后作为新 0.7 库。
// 2. upgradeLibraryCopy(source,target)：把 0.6 库内容复制到独立 target，跳过
//    .shiori-seats/.shiori-lock* 等运行时产物，在 target 写 0.7 清单，原子改名为
//    target；source 全程只读不动。
// 3. 0.6 真实识别的占位哨兵：createVersionGuard 在 0.7 库的 .shiori-seats/ 里放一个
//    严格符合 0.6 座位协议的 JSON {pid: 存活pid, instanceId, startedAt: 极早有限值,
//    heartbeatAt}，并按心跳刷新 mtime。0.6 旧端扫描座位时把它当「更早启动的活宿主」，
//    自己的 evaluate() 立即 held:true → 0.6 只读守卫进入只读，写工具真实抛
//    HOST_LOCKED 并拒绝写入。哨兵心跳停止超过 takeoverMs 后会被 0.6 回收，所以
//    0.7 侧必须保持进程存活并周期心跳；写前 assertWritable/verify 同时复核库清单与
//    哨兵新鲜度，心跳失败/哨兵丢失即 fail-closed。

import fsSync from "node:fs";
import { promises as fsp } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { invalidInput } from "../storage/errors.mjs";
import { atomicReplace } from "../storage/fsutil.mjs";
import { withLock } from "../storage/lockfile.mjs";

export const LIBRARY_MANIFEST_FILE = ".shiori-library.json";
export const LIBRARY_MANIFEST_SCHEMA = "shiori-library";
export const LIBRARY_PRODUCT_VERSION = "0.7";
/** 0.7 库布局格式版本；0.6 库没有清单文件（隐式格式）。 */
export const LIBRARY_FORMAT_VERSION = 2;
export const LIBRARY_STATE_READY = "ready";
export const LEGACY_SEAT_DIR_NAME = ".shiori-seats";
export const SENTINEL_INSTANCE_PREFIX = "shiori07-sentinel-";
/** 比任何真实 Date.now() 启动时间都早的有限数：0.6 排序时必为最先来者。 */
export const SENTINEL_STARTED_AT = -Number.MAX_SAFE_INTEGER;
export const SENTINEL_HEARTBEAT_MS = 2000;
export const SENTINEL_STALE_MS = 6000;
export const SENTINEL_TAKEOVER_MS = 60_000;
export const UPGRADE_REQUIRED_CODE = "UPGRADE_REQUIRED";
export const LIBRARY_STATE_UNKNOWN_CODE = "LIBRARY_STATE_UNKNOWN";

// 运行时协调产物：不算「0.6 数据」，升级复制时跳过。
const RUNTIME_ONLY_NAMES = new Set([
  ".shiori-seats",
  ".shiori-lock",
  ".shiori-lock.guard",
]);
// 0.6 真实数据布局（无清单时出现任一即判为未迁旧库）。
const LEGACY_DATA_NAMES = new Set([
  "scopes", "state", "journal", "staging", "sparks", "topics", "persona", "models",
  "groups.json", "soul.md", "persona.md", "preferences.json", "settings.json",
]);
const COPY_SKIP_NAMES = new Set([
  ".shiori-seats", ".shiori-lock", ".shiori-lock.guard",
  LIBRARY_MANIFEST_FILE, ".shiori-tx", ".shiori-undo",
]);
const MANIFEST_TMP_PREFIX = `.${LIBRARY_MANIFEST_FILE}.tmp-`;

function isRuntimeOnlyName(name) {
  return RUNTIME_ONLY_NAMES.has(name) || name.startsWith(".shiori-lock.") || name.startsWith(MANIFEST_TMP_PREFIX);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function serialize(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** 结构化守卫错误：code 稳定，details.reason 可诊断。 */
export function libraryStateError(code, reason, message, details = {}) {
  const error = new Error(`${code} (${reason}): ${message}`);
  error.name = "ShioriError";
  error.code = code;
  error.details = { reason, ...details };
  return error;
}

function validateManifest(payload) {
  if (!isPlainObject(payload)) return { ok: false, kind: "invalid-manifest", reason: "manifest-not-object" };
  if (typeof payload.formatVersion === "number" && Number.isInteger(payload.formatVersion)
    && payload.formatVersion > LIBRARY_FORMAT_VERSION) {
    return { ok: false, kind: "format-unsupported", reason: "format-too-new" };
  }
  if (payload.schema !== LIBRARY_MANIFEST_SCHEMA) return { ok: false, kind: "invalid-manifest", reason: "manifest-schema-unknown" };
  if (payload.formatVersion !== LIBRARY_FORMAT_VERSION || payload.productVersion !== LIBRARY_PRODUCT_VERSION) {
    return { ok: false, kind: "invalid-manifest", reason: "manifest-format-invalid" };
  }
  if (typeof payload.state !== "string" || payload.state.length === 0) {
    return { ok: false, kind: "invalid-manifest", reason: "manifest-state-missing" };
  }
  if (payload.state !== LIBRARY_STATE_READY) {
    return { ok: false, kind: "upgrade-incomplete", reason: `manifest-state-${payload.state}`, state: payload.state };
  }
  if (typeof payload.updatedAt !== "string" || payload.updatedAt.length === 0) {
    return { ok: false, kind: "invalid-manifest", reason: "manifest-updatedAt-missing" };
  }
  return { ok: true, payload };
}

function validateDataRoot(dataRoot, field = "dataRoot") {
  if (typeof dataRoot !== "string" || dataRoot.length === 0 || !path.isAbsolute(dataRoot)) {
    throw invalidInput(`${field} must be an absolute path`, { field, root: dataRoot });
  }
}

const TRANSIENT_READ_IO = new Set(["EPERM", "EBUSY"]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readManifestFileWithRetry(filePath, attempts = 8, delayMs = 5) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fsp.readFile(filePath, "utf8");
    } catch (error) {
      last = error;
      if (!TRANSIENT_READ_IO.has(error?.code) || i + 1 >= attempts) throw error;
      await sleep(delayMs * (i + 1));
    }
  }
  throw last;
}

async function inspectManifestIfPresent(realRoot, manifestPath) {
  const realManifestPath = path.join(realRoot, LIBRARY_MANIFEST_FILE);
  let manifestStat = null;
  try { manifestStat = await fsp.lstat(realManifestPath); }
  catch (error) {
    if (error?.code === "ENOENT") return null;
    return { kind: "invalid-manifest", writable: false, root: realRoot, manifestPath, reason: error?.code ?? "manifest-unreadable" };
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return { kind: "invalid-manifest", writable: false, root: realRoot, manifestPath, reason: "manifest-not-regular-file" };
  }
  let payload;
  try { payload = JSON.parse(await readManifestFileWithRetry(realManifestPath)); }
  catch (error) { return { kind: "invalid-manifest", writable: false, root: realRoot, manifestPath, reason: error instanceof SyntaxError ? "manifest-invalid-json" : (error?.code ?? "manifest-unreadable") }; }
  const verdict = validateManifest(payload);
  if (!verdict.ok) {
    return { kind: verdict.kind, writable: false, root: realRoot, manifestPath, reason: verdict.reason, state: verdict.state, manifest: payload };
  }
  return { kind: "v07", writable: true, root: realRoot, manifestPath, manifest: payload };
}

/** 检查某个库根的版本状态；不修改任何文件。 */
export async function inspectLibrary(dataRoot) {
  validateDataRoot(dataRoot);
  const manifestPath = path.join(dataRoot, LIBRARY_MANIFEST_FILE);
  let rootStat;
  try { rootStat = await fsp.lstat(dataRoot); }
  catch (error) {
    if (error?.code === "ENOENT") return { kind: "root-missing", writable: false, root: dataRoot, manifestPath, reason: "root-missing" };
    return { kind: "root-invalid", writable: false, root: dataRoot, manifestPath, reason: error?.code ?? "root-unreadable" };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { kind: "root-invalid", writable: false, root: dataRoot, manifestPath, reason: "root-not-directory" };
  }
  const realRoot = await fsp.realpath(dataRoot);
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const manifestResult = await inspectManifestIfPresent(realRoot, manifestPath);
    if (manifestResult !== null) return manifestResult;
    let entries;
    try { entries = await fsp.readdir(realRoot); }
    catch (error) { return { kind: "root-invalid", writable: false, root: realRoot, manifestPath, reason: error?.code ?? "root-unreadable" }; }
    // 并发冷启动 TOCTOU：lstat(manifest) 得 ENOENT 后，并发初始化者恰好发布了
    // .shiori-library.json 或正处于 .shiori-library.json.tmp-* 排他发布窗口，
    // 必须短退避重读清单，绝不能把刚出现的 .shiori-library.json 误判为 unknown-content。
    const sawManifest = entries.includes(LIBRARY_MANIFEST_FILE);
    const sawManifestTmp = entries.some((name) => name.startsWith(MANIFEST_TMP_PREFIX));
    if (sawManifest) {
      const retryManifest = await inspectManifestIfPresent(realRoot, manifestPath);
      if (retryManifest !== null) return retryManifest;
      if (attempt + 1 < maxAttempts) {
        await sleep(10 * (attempt + 1));
        continue;
      }
    } else if (sawManifestTmp && attempt + 1 < maxAttempts) {
      await sleep(10 * (attempt + 1));
      continue;
    }
    const contentEntries = entries.filter((name) => !isRuntimeOnlyName(name) && name !== LIBRARY_MANIFEST_FILE);
    if (contentEntries.length === 0) {
      return { kind: "empty", writable: false, root: realRoot, manifestPath, entries: [], reason: "fresh-library" };
    }
    if (contentEntries.every((name) => LEGACY_DATA_NAMES.has(name))) {
      return { kind: "legacy-0.6", writable: false, root: realRoot, manifestPath, entries: contentEntries, reason: "legacy-0.6-library" };
    }
    return { kind: "unknown-content", writable: false, root: realRoot, manifestPath, entries: contentEntries, reason: "unmarked-library-content" };
  }
  return { kind: "empty", writable: false, root: realRoot, manifestPath, entries: [], reason: "fresh-library" };
}

function freshManifest(nowMs, origin = "fresh") {
  const iso = new Date(nowMs).toISOString();
  return {
    schema: LIBRARY_MANIFEST_SCHEMA,
    productVersion: LIBRARY_PRODUCT_VERSION,
    formatVersion: LIBRARY_FORMAT_VERSION,
    state: LIBRARY_STATE_READY,
    origin,
    createdAt: iso,
    updatedAt: iso,
  };
}

function relativeInside(parent, child) {
  const rel = path.relative(process.platform === "win32" ? parent.toLowerCase() : parent, process.platform === "win32" ? child.toLowerCase() : child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function shouldSkipCopy(name) {
  return COPY_SKIP_NAMES.has(name) || name.startsWith(".shiori-lock.") || name.startsWith(MANIFEST_TMP_PREFIX);
}

async function writeExclusiveSynced(filePath, data) {
  let handle;
  let created = false;
  try {
    handle = await fsp.open(filePath, "wx", 0o600);
    created = true;
    await handle.writeFile(data);
    await handle.sync();
  } catch (error) {
    if (handle !== undefined) { try { await handle.close(); } catch { /* ignore */ } handle = undefined; }
    if (created) { try { await fsp.unlink(filePath); } catch { /* best effort */ } }
    throw error;
  } finally {
    if (handle !== undefined) { try { await handle.close(); } catch { /* ignore */ } }
  }
}

async function publishManifestExclusive(manifestPath, data) {
  // 首次初始化写 .shiori-library.json 严禁 rename 覆盖已有清单：
  // 先写 fsync 过的临时文件再 link(tmp, manifestPath) 排他发布（遇已存在必报 EEXIST）；
  // 跨设备/不支持 hard link 时退回 open("wx") 排他创建。
  const tmp = path.join(path.dirname(manifestPath), `${MANIFEST_TMP_PREFIX}${process.pid}-${randomUUID()}`);
  try {
    await writeExclusiveSynced(tmp, data);
    try {
      await fsp.link(tmp, manifestPath);
      return { created: true };
    } catch (error) {
      if (error?.code === "EEXIST") return { created: false };
      if (error?.code !== "EXDEV" && error?.code !== "ENOSYS" && error?.code !== "EOPNOTSUPP" && error?.code !== "ENOTSUP") {
        throw error;
      }
    }
  } finally {
    await fsp.unlink(tmp).catch(() => {});
  }
  try {
    await writeExclusiveSynced(manifestPath, data);
    return { created: true };
  } catch (error) {
    if (error?.code === "EEXIST") return { created: false };
    throw error;
  }
}

async function copyTree(srcDir, dstDir, relBase, stats) {
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (shouldSkipCopy(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const rel = relBase.length === 0 ? entry.name : `${relBase}/${entry.name}`;
    const st = await fsp.lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "source-symlink", `source library contains a symlink/junction: ${rel}`, { path: rel });
    }
    if (st.isDirectory()) {
      await fsp.mkdir(dstPath, { recursive: true });
      await copyTree(srcPath, dstPath, rel, stats);
    } else if (st.isFile()) {
      await fsp.copyFile(srcPath, dstPath);
      stats.copiedFiles.push(rel);
      stats.copiedBytes += st.size;
    } else {
      throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "source-special-file", `source library contains unsupported file type: ${rel}`, { path: rel });
    }
  }
}

/**
 * 复制升级：把 0.6 源库内容复制到一个独立新库（目标必须不存在），在新库写 0.7
 * 清单并原子落成；源库只读、绝不修改。升级失败时清理临时目录，目标保持不存在。
 */
export async function upgradeLibraryCopy({ sourceRoot, targetRoot, now = Date.now } = {}) {
  validateDataRoot(sourceRoot, "sourceRoot");
  validateDataRoot(targetRoot, "targetRoot");
  const source = await inspectLibrary(sourceRoot);
  if (source.kind !== "legacy-0.6" && source.kind !== "empty") {
    if (source.kind === "v07") throw invalidInput("source library is already a 0.7 library", { sourceRoot });
    throw libraryStateError(
      source.kind === "upgrade-incomplete" ? UPGRADE_REQUIRED_CODE : LIBRARY_STATE_UNKNOWN_CODE,
      source.reason ?? source.kind,
      `source library cannot be upgraded (${source.kind})`,
      { root: source.root ?? sourceRoot, kind: source.kind, entries: source.entries ?? [] },
    );
  }
  const sourceReal = source.root;
  const targetAbs = path.resolve(targetRoot);
  if (targetAbs === sourceReal || relativeInside(sourceReal, targetAbs)) {
    throw invalidInput("targetRoot must be outside sourceRoot (independent upgrade copy)", { sourceRoot: sourceReal, targetRoot: targetAbs });
  }
  try {
    await fsp.lstat(targetAbs);
    throw invalidInput("targetRoot already exists; refusing to overwrite an existing library", { targetRoot: targetAbs });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const parentDir = path.dirname(targetAbs);
  await fsp.mkdir(parentDir, { recursive: true });
  const parentReal = await fsp.realpath(parentDir);
  const finalTarget = path.join(parentReal, path.basename(targetAbs));
  if (finalTarget === sourceReal || relativeInside(sourceReal, finalTarget)) {
    throw invalidInput("targetRoot must be outside sourceRoot (independent upgrade copy)", { sourceRoot: sourceReal, targetRoot: finalTarget });
  }
  const tmpDir = path.join(parentReal, `.${path.basename(finalTarget)}.upgrade-${process.pid}-${randomUUID()}`);
  const stats = { copiedFiles: [], copiedBytes: 0 };
  const manifest = {
    ...freshManifest(now(), "copy-upgrade"),
    sourceFormat: source.kind === "legacy-0.6" ? "0.6" : "empty",
  };
  try {
    await fsp.mkdir(tmpDir, { recursive: false });
    await copyTree(sourceReal, tmpDir, "", stats);
    const manifestPath = path.join(tmpDir, LIBRARY_MANIFEST_FILE);
    await atomicReplace(manifestPath, serialize(manifest));
    await fsp.rename(tmpDir, finalTarget);
    return {
      sourceRoot: sourceReal,
      targetRoot: finalTarget,
      manifestPath: path.join(finalTarget, LIBRARY_MANIFEST_FILE),
      manifest,
      copiedFiles: stats.copiedFiles,
      copiedBytes: stats.copiedBytes,
      sourceUntouched: true,
    };
  } catch (error) {
    try { await fsp.rm(tmpDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code !== "ESRCH"; }
}

function validateSentinelOptions({ dataRoot, pid, instanceId, heartbeatMs, staleMs, takeoverMs }) {
  validateDataRoot(dataRoot);
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2147483647) throw new TypeError("Invalid sentinel pid");
  if (typeof instanceId !== "string" || !/^[A-Za-z0-9._-]+$/.test(instanceId) || !instanceId.startsWith(SENTINEL_INSTANCE_PREFIX)) {
    throw new TypeError(`sentinel instanceId must start with ${SENTINEL_INSTANCE_PREFIX} and contain only safe filename characters`);
  }
  if (!Number.isFinite(heartbeatMs) || heartbeatMs <= 0) throw new TypeError("Invalid sentinel heartbeatMs");
  if (!Number.isFinite(staleMs) || staleMs <= heartbeatMs) throw new TypeError("Sentinel staleMs must be greater than heartbeatMs");
  if (!Number.isFinite(takeoverMs) || takeoverMs <= staleMs) throw new TypeError("Sentinel takeoverMs must be greater than staleMs");
}

function sentinelPayload(pid, instanceId, heartbeatAt) {
  return { pid, instanceId, startedAt: SENTINEL_STARTED_AT, heartbeatAt };
}

/** 哨兵心跳年龄判据：全程使用注入时钟 now() 与同一时钟写入的 mtime 比较。 */
function sentinelHeartbeatStale(ageMs, maxAgeMs) {
  return !Number.isFinite(ageMs) || ageMs > maxAgeMs || ageMs < -Math.max(1000, maxAgeMs);
}

/**
 * 为合法 0.7 库创建版本守卫：立即安装 0.6 可识别的占位哨兵并周期心跳。
 * 未迁 0.6 旧库 / 升级未完成 / 清单损坏 / 格式过新 → 抛错拒绝（不写任何东西）。
 * @param {object} opts
 * @param {string} opts.dataRoot
 * @param {number} [opts.pid=process.pid] 哨兵使用的存活 pid（必须存活；0.6 会查验）
 * @param {string} [opts.instanceId] 默认 shiori07-sentinel-<uuid>
 * @param {number} [opts.heartbeatMs=2000] / [opts.staleMs=6000] / [opts.takeoverMs=60000]
 * @param {() => number} [opts.now] 时钟注入（测试）
 */
export async function createVersionGuard({
  dataRoot,
  pid = process.pid,
  instanceId = `${SENTINEL_INSTANCE_PREFIX}${randomUUID()}`,
  heartbeatMs = SENTINEL_HEARTBEAT_MS,
  staleMs = SENTINEL_STALE_MS,
  takeoverMs = SENTINEL_TAKEOVER_MS,
  now = Date.now,
  io,
} = {}) {
  validateSentinelOptions({ dataRoot, pid, instanceId, heartbeatMs, staleMs, takeoverMs });
  const asyncIo = io ?? fsp;
  let createdManifest = false;
  let createdSeatsDir = false;
  let inspection = await inspectLibrary(dataRoot);
  if (inspection.kind === "empty") {
    const emptyRoot = inspection.root;
    const manifestPath = inspection.manifestPath;
    try {
      await withLock(emptyRoot, {
        timeoutMs: 10_000,
        retryMs: 50,
        owner: { app: "shiori", workspace: "version-guard", instance: instanceId },
      }, async () => {
        inspection = await inspectLibrary(dataRoot);
        if (inspection.kind !== "empty") return;
        const manifest = freshManifest(now(), "fresh");
        const published = await publishManifestExclusive(manifestPath, serialize(manifest));
        createdManifest = published.created;
        try {
          inspection = await inspectLibrary(dataRoot);
        } catch (error) {
          if (createdManifest) { try { await fsp.unlink(manifestPath); } catch { /* best-effort rollback */ } createdManifest = false; }
          throw error;
        }
        if (createdManifest && inspection.kind !== "v07") {
          // 刚写出的清单未能通过完整复核：立即回滚，再由下面的分支抛明确错误。
          try { await fsp.unlink(manifestPath); } catch { /* best-effort rollback */ }
          createdManifest = false;
        }
      });
    } catch (error) {
      if (error?.code === LIBRARY_STATE_UNKNOWN_CODE || error?.code === UPGRADE_REQUIRED_CODE) throw error;
      throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "manifest-write-failed", `cannot initialize 0.7 library manifest: ${error?.message}`, { ioCode: error?.code ?? null });
    }
  }
  if (inspection.kind === "legacy-0.6" || inspection.kind === "upgrade-incomplete") {
    throw libraryStateError(
      UPGRADE_REQUIRED_CODE,
      inspection.kind === "legacy-0.6" ? "legacy-library-requires-copy-upgrade" : (inspection.reason ?? "upgrade-incomplete"),
      inspection.kind === "legacy-0.6"
        ? `0.6 library at ${inspection.root} has no 0.7 manifest; run upgradeLibraryCopy() into an independent copy before 0.7 writes`
        : `0.7 library at ${inspection.root} has incomplete upgrade state (${inspection.reason ?? inspection.state}); refusing writes`,
      { root: inspection.root, kind: inspection.kind, manifestPath: inspection.manifestPath, entries: inspection.entries ?? [], state: inspection.state ?? null },
    );
  }
  if (inspection.kind !== "v07") {
    throw libraryStateError(
      LIBRARY_STATE_UNKNOWN_CODE,
      inspection.reason ?? inspection.kind,
      `library at ${inspection.root ?? dataRoot} is not a verified 0.7 library (${inspection.kind}); refusing writes`,
      { root: inspection.root ?? dataRoot, kind: inspection.kind, manifestPath: inspection.manifestPath },
    );
  }
  const realRoot = inspection.root;
  const seatsDir = path.join(realRoot, LEGACY_SEAT_DIR_NAME);
  const sentinelFile = path.join(seatsDir, `${pid}-${instanceId}.json`);
  const maxSentinelAgeMs = Math.max(0, takeoverMs - heartbeatMs);
  let installed = false;
  let healthy = false;
  let stopped = false;
  let heartbeats = 0;
  let lastHeartbeatAt = null;
  let lastError = null;
  let timer = null;
  let beatChain = Promise.resolve();
  let lastStatus = { writable: false, kind: "v07", reason: "unverified", manifest: inspection.manifest };

  function errInfo(error) {
    return { code: error?.code ?? null, message: error?.message ?? String(error) };
  }

  function applyOk(manifest) {
    lastError = null;
    lastStatus = { writable: true, kind: "v07", reason: null, manifest };
  }

  function applyFailure(error) {
    lastError = error;
    lastStatus = { writable: false, kind: "v07", reason: error?.details?.reason ?? error?.code ?? "unavailable", manifest: inspection.manifest ?? null };
    return error;
  }

  function toGuardError(error, reason) {
    if (error?.code === UPGRADE_REQUIRED_CODE || error?.code === LIBRARY_STATE_UNKNOWN_CODE) return error;
    const wrapped = libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, reason, `version guard check failed: ${error?.message ?? error}`, { ioCode: error?.code ?? null });
    if (error !== undefined) wrapped.cause = error;
    return wrapped;
  }

  async function ensureSeatsDir() {
    let stat = null;
    try { stat = await asyncIo.lstat(seatsDir); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
    if (stat === null) {
      try {
        await asyncIo.mkdir(seatsDir);
        createdSeatsDir = true;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      stat = await asyncIo.lstat(seatsDir);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      const error = new Error(`seat directory path is not a real directory: ${seatsDir}`);
      error.code = "EEXIST";
      throw error;
    }
  }

  async function writeSentinelAtomic(ts = now()) {
    const tmp = path.join(seatsDir, `${pid}-${instanceId}.json.${randomUUID()}.tmp`);
    const payload = sentinelPayload(pid, instanceId, ts);
    try {
      await asyncIo.writeFile(tmp, serialize(payload), { flag: "wx", mode: 0o600 });
      await asyncIo.rename(tmp, sentinelFile);
    } catch (error) {
      try { await asyncIo.unlink(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  async function sentinelMatchesOwn() {
    try {
      const st = await asyncIo.lstat(sentinelFile);
      if (st.isSymbolicLink() || !st.isFile()) return false;
      const payload = JSON.parse(await asyncIo.readFile(sentinelFile, "utf8"));
      return isPlainObject(payload) && payload.pid === pid && payload.instanceId === instanceId && payload.startedAt === SENTINEL_STARTED_AT;
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw error;
    }
  }

  async function heartbeat() {
    if (stopped) return;
    try {
      await ensureSeatsDir();
      // 同一次注入时钟读数同时写 heartbeatAt 与文件 mtime，verify/assertWritable
      // 也用注入 now() 计算年龄，避免历史/未来时钟注入导致误报或掩盖过期。
      const ts = now();
      if (!(await sentinelMatchesOwn())) await writeSentinelAtomic(ts);
      if (stopped) return;
      const t = new Date(ts);
      await asyncIo.utimes(sentinelFile, t, t);
      heartbeats += 1;
      lastHeartbeatAt = ts;
      healthy = true;
      lastError = null;
    } catch (error) {
      healthy = false;
      lastError = errInfo(error);
    }
  }

  async function cleanupFailedInitialization() {
    if (timer !== null) { clearInterval(timer); timer = null; }
    await beatChain.catch(() => {});
    stopped = true;
    try {
      if (await sentinelMatchesOwn()) await asyncIo.unlink(sentinelFile);
    } catch { /* best-effort rollback */ }
    if (createdSeatsDir) {
      try { await asyncIo.rmdir(seatsDir); } catch { /* not empty / already gone */ }
    }
    if (createdManifest) {
      try {
        await withLock(realRoot, {
          timeoutMs: 2000,
          retryMs: 20,
          owner: { app: "shiori", workspace: "version-guard-rollback", instance: instanceId },
        }, async () => {
          // 仅当没有其他同行哨兵或业务文件落盘时才回滚本实例刚创建的清单，避免误删已启用的新库清单。
          const rootEntries = await fsp.readdir(realRoot);
          const others = rootEntries.filter((name) => name !== LIBRARY_MANIFEST_FILE && !isRuntimeOnlyName(name));
          if (others.length > 0) return;
          try {
            const seatEntries = await fsp.readdir(seatsDir);
            if (seatEntries.length > 0) return;
          } catch (error) {
            if (error?.code !== "ENOENT") return;
          }
          await fsp.unlink(path.join(realRoot, LIBRARY_MANIFEST_FILE));
        });
      } catch { /* best-effort rollback */ }
    }
    installed = false;
    healthy = false;
  }

  function scheduleHeartbeat() {
    beatChain = beatChain.then(() => heartbeat()).catch(() => {});
    return beatChain;
  }

  try {
    await ensureSeatsDir();
    const installedAt = now();
    await writeSentinelAtomic(installedAt);
    const installedTime = new Date(installedAt);
    await asyncIo.utimes(sentinelFile, installedTime, installedTime);
    installed = true;
    healthy = true;
    heartbeats = 1;
    lastHeartbeatAt = installedAt;
  } catch (error) {
    const installError = libraryStateError(
      LIBRARY_STATE_UNKNOWN_CODE,
      "sentinel-install-failed",
      `cannot install 0.6-blocking sentinel in ${seatsDir}: ${error?.message}`,
      { ioCode: error?.code ?? null, seatsDir, sentinelFile },
    );
    await cleanupFailedInitialization();
    throw installError;
  }
  timer = setInterval(() => { scheduleHeartbeat(); }, heartbeatMs);
  timer.unref?.();

  async function verify() {
    if (stopped) { const error = libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "guard-stopped", "version guard has been stopped; sentinel is no longer maintained"); throw applyFailure(error); }
    try {
      const current = await inspectLibrary(realRoot);
      if (current.kind === "legacy-0.6" || current.kind === "upgrade-incomplete") {
        throw libraryStateError(UPGRADE_REQUIRED_CODE, current.reason ?? current.kind, `0.7 library no longer ready (${current.kind})`, { root: realRoot, kind: current.kind });
      }
      if (current.kind !== "v07") {
        throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, current.reason ?? current.kind, `0.7 library manifest is not valid (${current.kind})`, { root: realRoot, kind: current.kind });
      }
      inspection = current;
      const st = await asyncIo.lstat(sentinelFile);
      if (st.isSymbolicLink() || !st.isFile()) throw Object.assign(new Error("sentinel is not a regular file"), { code: "ESENTINEL" });
      const ageMs = now() - st.mtimeMs;
      if (sentinelHeartbeatStale(ageMs, maxSentinelAgeMs)) throw Object.assign(new Error(`sentinel heartbeat is stale (${Math.round(ageMs)}ms outside 0..${maxSentinelAgeMs}ms)`), { code: "ESENTINEL_STALE" });
      const payload = JSON.parse(await asyncIo.readFile(sentinelFile, "utf8"));
      if (!isPlainObject(payload) || payload.pid !== pid || payload.instanceId !== instanceId || payload.startedAt !== SENTINEL_STARTED_AT)
        throw Object.assign(new Error("sentinel content does not match this guard"), { code: "ESENTINEL" });
      if (!isPidAlive(pid)) throw Object.assign(new Error("sentinel pid is no longer alive"), { code: "ESENTINEL_PID" });
      applyOk(current.manifest);
      return status();
    } catch (error) {
      throw applyFailure(toGuardError(error, error?.code === "ESENTINEL_STALE" ? "sentinel-stale" : "sentinel-unhealthy"));
    }
  }

  async function refresh() {
    try { await verify(); } catch { /* failure captured in lastStatus */ }
    return status();
  }

  function assertWritable() {
    try {
      if (stopped) throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "guard-stopped", "version guard has been stopped");
      const manifestPath = path.join(realRoot, LIBRARY_MANIFEST_FILE);
      let raw;
      try { raw = fsSync.readFileSync(manifestPath, "utf8"); }
      catch (error) { throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "manifest-unreadable", `cannot read 0.7 manifest: ${error?.message}`, { ioCode: error?.code ?? null }); }
      let manifest;
      try { manifest = JSON.parse(raw); } catch (error) { throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "manifest-invalid", `0.7 manifest is not valid JSON: ${error?.message}`); }
      const verdict = validateManifest(manifest);
      if (!verdict.ok) throw libraryStateError(verdict.kind === "upgrade-incomplete" ? UPGRADE_REQUIRED_CODE : LIBRARY_STATE_UNKNOWN_CODE, verdict.reason, `0.7 manifest is not ready (${verdict.kind})`);
      let st;
      try { st = fsSync.lstatSync(sentinelFile); } catch (error) { throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "sentinel-missing", `0.6-blocking sentinel is missing: ${error?.message}`, { ioCode: error?.code ?? null }); }
      if (st.isSymbolicLink() || !st.isFile()) throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "sentinel-unhealthy", "sentinel is not a regular file");
      const ageMs = now() - st.mtimeMs;
      if (sentinelHeartbeatStale(ageMs, maxSentinelAgeMs)) throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "sentinel-stale", `sentinel heartbeat is stale (${Math.round(ageMs)}ms outside 0..${maxSentinelAgeMs}ms)`);
      const payload = JSON.parse(fsSync.readFileSync(sentinelFile, "utf8"));
      if (!isPlainObject(payload) || payload.pid !== pid || payload.instanceId !== instanceId || payload.startedAt !== SENTINEL_STARTED_AT)
        throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "sentinel-unhealthy", "sentinel content does not match this guard");
      if (!isPidAlive(pid)) throw libraryStateError(LIBRARY_STATE_UNKNOWN_CODE, "sentinel-pid-dead", "sentinel pid is no longer alive");
      inspection = { kind: "v07", manifest };
      applyOk(manifest);
      return status();
    } catch (error) {
      const wrapped = error?.code === LIBRARY_STATE_UNKNOWN_CODE || error?.code === UPGRADE_REQUIRED_CODE ? error : toGuardError(error, "sentinel-unhealthy");
      throw applyFailure(wrapped);
    }
  }

  function status() {
    return {
      writable: lastStatus.writable,
      readonly: !lastStatus.writable,
      kind: lastStatus.kind,
      reason: lastStatus.reason,
      dataRoot: realRoot,
      manifestPath: path.join(realRoot, LIBRARY_MANIFEST_FILE),
      manifest: lastStatus.manifest ?? inspection.manifest ?? null,
      error: lastError === null ? null : (lastError.details ? { code: lastError.code ?? null, ...lastError.details } : errInfo(lastError)),
      sentinel: {
        installed,
        healthy,
        file: sentinelFile,
        seatsDir,
        pid,
        instanceId,
        startedAt: SENTINEL_STARTED_AT,
        heartbeatMs,
        staleMs,
        takeoverMs,
        maxAgeMs: maxSentinelAgeMs,
        heartbeats,
        lastHeartbeatAt,
        lastError,
      },
    };
  }

  async function stop() {
    if (timer !== null) { clearInterval(timer); timer = null; }
    if (stopped) return { removed: false, file: sentinelFile };
    await beatChain.catch(() => {});
    stopped = true;
    healthy = false;
    lastStatus = { writable: false, kind: "v07", reason: "guard-stopped", manifest: lastStatus.manifest ?? null };
    let removed = false;
    try {
      if (await sentinelMatchesOwn()) {
        await asyncIo.unlink(sentinelFile);
        removed = true;
      }
    } catch (error) { lastError = errInfo(error); }
    installed = removed ? false : installed;
    return { removed, file: sentinelFile };
  }

  // 安装完成后立即跑一次完整校验（清单 + 哨兵）。失败则回滚本次初始化产生的
  // 半成品：停心跳、移除本人哨兵、若是本守卫创建的 .shiori-seats 与
  // .shiori-library.json 也一并清理（不碰既有库数据/既有清单）。
  try {
    await verify();
  } catch (error) {
    await cleanupFailedInitialization();
    throw error;
  }

  return {
    assertWritable,
    status,
    verify,
    refresh,
    poll: refresh,
    stop,
    sentinelFile,
    seatsDir,
    dataRoot: realRoot,
  };
}

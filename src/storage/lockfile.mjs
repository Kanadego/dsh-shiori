// Independent B lock repair candidate: every public lock mutation holds one guard.
// Protocol participants MUST all use this version; upgrade only after quiescing old writers.
// mkdir(guard) is atomic, never reclaimed automatically, and covers short I/O only.
// A crash while guard exists is deliberately fail-closed; see REPORT.md.
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { lockBusy } from './errors.mjs';
import { sleep, writeFileSynced } from './fsutil.mjs';
import { resolveWithLinks, comparableRoot } from './path-canon.mjs';

const als = new AsyncLocalStorage();
const procState = new Map();
const LOCK_NAME = '.shiori-lock';
const GUARD_NAME = '.shiori-lock.guard';
const transientRemoval = new Set(['EPERM', 'EACCES', 'EBUSY']);

// 0.7-03：锁身份走 path-canon 归一化（Windows 大小写 / Junction / 尾分隔符）。
// 锁文件与 guard 仍落在解析后的物理 root 上，所以不同 stateRoot / 路径别名 / 独立
// 进程指向同一物理库时共享同一把锁；进程内队列与重入键用 comparableRoot 比较。
function canonicalLockRoot(root) {
  if (typeof root !== 'string' || root.length === 0) return { ioRoot: root, key: root };
  // 不可解析的链接/IO 错误必须向上传播（fail-closed），绝不回退到字面路径另开一把锁。
  const resolved = resolveWithLinks(root);
  return { ioRoot: resolved, key: comparableRoot(resolved) };
}

function busy(root, phase, reason, cause) {
  const err = lockBusy(reason, {
    lockPath: path.join(root, LOCK_NAME), guardPath: path.join(root, GUARD_NAME), phase,
    hint: 'Stop all storage users before manual recovery. Never remove a possibly live guard.',
    ...(cause ? { ioCode: cause.code ?? null } : {}),
  });
  if (cause) err.cause = cause;
  return err;
}

// Preserve the original failure and expose cleanup failures instead of silently losing either.
function withCleanupError(primary, cleanup) {
  const err = new AggregateError([primary, cleanup], 'Storage operation and lock cleanup both failed', { cause: primary });
  err.code = primary?.code ?? cleanup?.code ?? 'LOCK_BUSY';
  err.details = { operationError: primary, cleanupError: cleanup };
  return err;
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (err) {
    // Only ESRCH proves absence. Unknown/permission failures are never reclaim authority.
    if (err.code === 'ESRCH') return false;
    return true;
  }
}

// F7：锁 payload 的可选 owner 展示信息 {app?, workspace?, instance?}。
// 写入方鸭子类型清洗：只收非空字符串字段（限长防滥用），其余一律丢弃；
// 读取方对缺 owner 的旧 payload（v0.1.0 只有 pid/token/acquiredAt）照常解析，
// 展示层回退到 PID。畸形 owner 绝不参与 pid/token 的有效性判定。
const OWNER_KEYS = ['app', 'workspace', 'instance'];
function sanitizeOwner(owner) {
  if (owner === null || typeof owner !== 'object' || Array.isArray(owner)) return undefined;
  const out = {};
  for (const key of OWNER_KEYS) {
    const value = owner[key];
    if (typeof value === 'string' && value.length > 0 && value.length <= 200) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// F7 面板展示补全：owner 恒含 pid + acquiredAt（谁在何时拿的锁），可选 host。
// pid/acquiredAt 由锁自身注入、不接受调用方覆盖（防伪造）；host 与 app 等
// 展示字段同口径清洗（非空字符串、限长），单独处理是为了不扩大 sanitizeOwner
// 的键集——既有读取方按 app/workspace/instance 三个键断言的形状不变。
function sanitizeOwnerHost(owner) {
  const value = owner !== null && typeof owner === 'object' && !Array.isArray(owner) ? owner.host : undefined;
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? { host: value } : undefined;
}

// Must run under guard. Only ENOENT means absent; malformed/empty/non-file stays occupied.
async function readHeld(root) {
  const lockPath = path.join(root, LOCK_NAME);
  let stat;
  try { stat = await fsp.lstat(lockPath); }
  catch (err) {
    if (err.code === 'ENOENT') return { state: 'absent' };
    throw busy(root, 'read', 'Cannot inspect lock; refusing acquisition', err);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return { state: 'unknown' };
  let raw;
  try { raw = await fsp.readFile(lockPath, 'utf8'); }
  catch (err) { throw busy(root, 'read', 'Cannot read lock; refusing acquisition', err); }
  let payload;
  try { payload = JSON.parse(raw); } catch { return { state: 'unknown' }; }
  if (!payload || !Number.isInteger(payload.pid) || payload.pid <= 0 || payload.pid > 2147483647
      || typeof payload.token !== 'string' || payload.token.length === 0) return { state: 'unknown' };
  return { state: 'ok', payload };
}

async function ensureNoLegacyMove(root) {
  let names;
  try { names = await fsp.readdir(root); }
  catch (err) { throw busy(root, 'inspect', 'Cannot inspect legacy takeover artifacts', err); }
  if (names.some(n => n.startsWith('.shiori-lock.moving-') || n.startsWith('.shiori-lock.takenover-'))) {
    throw busy(root, 'inspect', 'Legacy takeover artifacts require offline manual recovery');
  }
}

// A guard has no internal file: rmdir cannot accidentally recursively delete unknown content.
// Retry only transient failures, with a bounded independent cleanup budget.
async function removeGuard(root) {
  const guardPath = path.join(root, GUARD_NAME);
  for (let attempt = 0; ; attempt++) {
    try { await fsp.rmdir(guardPath); return; }
    catch (err) {
      if (attempt < 4 && transientRemoval.has(err.code)) { await sleep(5 * (attempt + 1)); continue; }
      throw busy(root, 'guard-release', 'Guard release failed; manual recovery may be required', err);
    }
  }
}

async function underGuard(root, deadline, retryMs, action) {
  const guardPath = path.join(root, GUARD_NAME);
  let transient = 0;
  for (;;) {
    try { await fsp.mkdir(guardPath); break; }
    catch (err) {
      if (err.code !== 'EEXIST') {
        // C-fix C1（评审授权）：Windows 下 guard 高频 rmdir→mkdir 翻转会撞
        // delete-pending 窗口，mkdir 瞬时返回 EPERM/EACCES/EBUSY 而非
        // EEXIST/ENOENT——那是 OS 抖动，不是「guard 被占」。与 removeGuard 的
        // transientRemoval 同口径做有界重试（至多 4 次且受同一 deadline 约束，
        // 间隔按 retryMs 略作退避），不给无限等待。EEXIST 的「guard 被占」
        // 语义与 fail-closed 判定不动；持续性权限故障到界仍抛 LOCK_BUSY，
        // details.ioCode 保留真实 code，绝不吞成「等一等就好」。
        if (transientRemoval.has(err.code) && transient < 4 && Date.now() < deadline) {
          transient += 1;
          await sleep(retryMs * (transient + 1));
          continue;
        }
        throw busy(root, 'guard-acquire', 'Cannot acquire guard', err);
      }
      if (Date.now() >= deadline) throw busy(root, 'guard-acquire', 'Guard occupied; no automatic guard takeover');
      await sleep(retryMs);
    }
  }
  let result, primary, failed = false;
  try { result = await action(); } catch (err) { failed = true; primary = err; }
  try { await removeGuard(root); }
  catch (cleanup) { throw failed ? withCleanupError(primary, cleanup) : cleanup; }
  if (failed) throw primary;
  return result;
}

async function publish(root, payload) {
  const lockPath = path.join(root, LOCK_NAME);
  const tmp = `${lockPath}.new-${payload.token}`;
  let primary, failed = false;
  try {
    await writeFileSynced(tmp, Buffer.from(JSON.stringify(payload), 'utf8'));
    // No overwrite, including if a non-protocol actor unexpectedly created a new file.
    await fsp.link(tmp, lockPath);
  } catch (err) { failed = true; primary = busy(root, 'publish', 'Cannot publish lock', err); }
  try { await fsp.unlink(tmp); }
  catch (err) {
    if (err.code !== 'ENOENT') {
      const cleanup = busy(root, 'publish-cleanup', 'Cannot remove lock publication temporary file', err);
      throw failed ? withCleanupError(primary, cleanup) : cleanup;
    }
  }
  if (failed) throw primary;
}

async function acquire(root, payload, deadline, retryMs) {
  for (;;) {
    const acquired = await underGuard(root, deadline, retryMs, async () => {
      await ensureNoLegacyMove(root);
      const held = await readHeld(root);
      if (held.state === 'unknown' || (held.state === 'ok' && isPidAlive(held.payload.pid))) return false;
      if (held.state === 'ok') {
        // No snapshot can escape this guard. A cooperating new owner cannot appear here.
        try { await fsp.unlink(path.join(root, LOCK_NAME)); }
        catch (err) { throw busy(root, 'reclaim', 'Cannot remove confirmed dead owner lock', err); }
      }
      await publish(root, payload);
      return true;
    });
    // underGuard already removed the guard before authorizing execution of fn.
    if (acquired) return;
    if (Date.now() >= deadline) throw busy(root, 'acquire', 'Lock busy: live owner or unknown lock content');
    await sleep(retryMs);
  }
}

async function release(root, token, timeoutMs, retryMs) {
  await underGuard(root, Date.now() + timeoutMs, retryMs, async () => {
    await ensureNoLegacyMove(root);
    const held = await readHeld(root);
    if (held.state !== 'ok' || held.payload.pid !== process.pid || held.payload.token !== token) {
      throw busy(root, 'release', 'Owner lock missing or changed; refusing to remove unknown lock');
    }
    try { await fsp.unlink(path.join(root, LOCK_NAME)); }
    catch (err) { throw busy(root, 'release', 'Cannot release owner lock', err); }
  });
}

// 0.7-08 多锁重入：ALS 保存的是当前锁 owner，owner.parent 指向进入本层前的
// 父 owner，形成锁栈。仅「自身仍 active 且 key 相同」的节点才授权重入：
// - 嵌套 A -> B -> A 时，内层 A 能沿 B.parent 找到仍在活跃的外层 A；
// - 外层完成后 owner.active=false，异步逃逸子任务沿链看到的已释放节点不再
//   授权（不会因曾持有而误判 holdsLock，也不会绕过新锁的排队/跨进程互斥）；
// - 外层仍活跃而内层已释放时，外层锁确实仍被本任务链持有，沿链仍可识别。
function holdsActiveInChain(ctx, key) {
  for (let node = ctx; node !== null && node !== undefined; node = node.parent) {
    if (node.active && node.key === key) return true;
  }
  return false;
}

export async function withLock(rootReal, opts, fn) {
  const lockRoot = canonicalLockRoot(rootReal);
  const ioRoot = lockRoot.ioRoot;
  const ctx = als.getStore();
  if (holdsActiveInChain(ctx, lockRoot.key)) return fn();
  const timeoutMs = opts?.timeoutMs ?? 10_000;
  const retryMs = opts?.retryMs ?? 50;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(retryMs) || retryMs <= 0) {
    throw new TypeError('Invalid lock timeout/retry options');
  }
  let st = procState.get(lockRoot.key);
  if (!st) { st = { queueTail: Promise.resolve() }; procState.set(lockRoot.key, st); }
  const turn = st.queueTail;
  let releaseQueue;
  st.queueTail = new Promise(resolve => { releaseQueue = resolve; });
  await turn;
  const token = randomBytes(16).toString('hex');
  let acquired = false, failed = false, primary, result;
  const owner = { root: lockRoot.key, key: lockRoot.key, ioRoot, token, active: true, parent: ctx ?? null };
  // F7：payload 恒带 owner（pid + acquiredAt 由锁自身注入，不接受调用方覆盖；
  // host / app / workspace / instance 为可选展示信息，调用方 opts.owner 传入，
  // 畸形字段清洗后不出现）。旧 payload（v0.1.0 无 owner）的读取方按 top-level
  // pid/acquiredAt 回退解析（见 inspectExternalHolder），不受影响。
  const payload = { pid: process.pid, token, acquiredAt: new Date().toISOString() };
  payload.owner = { pid: payload.pid, acquiredAt: payload.acquiredAt };
  const hostInfo = sanitizeOwnerHost(opts?.owner);
  if (hostInfo) Object.assign(payload.owner, hostInfo);
  const ownerInfo = sanitizeOwner(opts?.owner);
  if (ownerInfo) Object.assign(payload.owner, ownerInfo);
  try {
    await acquire(ioRoot, payload, Date.now() + timeoutMs, retryMs);
    acquired = true;
    try { result = await als.run(owner, fn); } catch (err) { failed = true; primary = err; }
  } catch (err) { failed = true; primary = err; }
  finally {
    // Async descendants from a completed fn must not inherit stale reentrancy authority.
    owner.active = false;
    try {
      if (acquired) await release(ioRoot, token, timeoutMs, retryMs);
    } catch (cleanup) { primary = failed ? withCleanupError(primary, cleanup) : cleanup; failed = true; }
    finally { releaseQueue(); }
  }
  if (failed) throw primary;
  return result;
}

export function holdsLock(rootReal) {
  const ctx = als.getStore();
  return holdsActiveInChain(ctx, canonicalLockRoot(rootReal).key);
}

// F7 只读探针：读一次锁文件，报告当前持有者。不取 guard、不重试、不获取锁、
// 绝不抛 LOCK_BUSY，也绝不改任何状态（死主回收是 acquire 的职责，探针不越权）。
// held 只反映协议 payload 的文件真值：缺失/畸形/非普通文件 → held:false
// （畸形锁的「占用」判定仍由 withLock 的 acquire 流程负责，两者语义不同）。
// 必须检查 pid 存活：崩溃残留锁若被当成 held:true，本 host 会滞回翻只读，
// 而写路径恰好被只读挡住 → acquire 期的死主回收永远轮不到执行，只能手工删锁。
// 只把 ESRCH 当死主（EPERM 等一律视为活，与 isPidAlive 一致）。
// 返回 { held, owner }；owner 恒含 pid/acquiredAt（旧 payload 缺 owner 时按
// top-level 字段回退拼出），owner.host 与 owner.app/workspace/instance 仅在
// payload 带有合法 owner 字段时出现（鸭子类型，缺失即回退 PID 展示）。
export async function inspectExternalHolder(rootReal) {
  rootReal = canonicalLockRoot(rootReal).ioRoot;
  const lockPath = path.join(rootReal, LOCK_NAME);
  let stat;
  try { stat = await fsp.lstat(lockPath); }
  catch (err) {
    if (err.code === 'ENOENT') return { held: false, owner: null };
    return { held: false, owner: null, error: err.code ?? 'unknown' };
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return { held: false, owner: null, state: 'unknown' };
  let raw;
  try { raw = await fsp.readFile(lockPath, 'utf8'); }
  catch (err) { return { held: false, owner: null, error: err.code ?? 'unknown' }; }
  let payload;
  try { payload = JSON.parse(raw); } catch { return { held: false, owner: null, state: 'unknown' }; }
  if (!payload || !Number.isInteger(payload.pid) || payload.pid <= 0 || payload.pid > 2147483647
      || typeof payload.token !== 'string' || payload.token.length === 0) {
    return { held: false, owner: null, state: 'unknown' };
  }
  // 死主残留：held:false + state:'stale'，由 acquire 期回收，探针不删文件。
  if (!isPidAlive(payload.pid)) return { held: false, owner: null, state: 'stale', stale: true };
  const owner = {
    pid: payload.pid,
    acquiredAt: typeof payload.acquiredAt === 'string' ? payload.acquiredAt : null,
  };
  const extra = sanitizeOwner(payload.owner);
  if (extra) Object.assign(owner, extra);
  const host = sanitizeOwnerHost(payload.owner);
  if (host) Object.assign(owner, host);
  return { held: true, owner };
}

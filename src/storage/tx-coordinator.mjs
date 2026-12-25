// Shiori 0.7-03 · 跨进程短事务协调器（T09 / T11 / T12）
//
// 设计约束：
// - 协调目录固定在物理 dataRoot 内（.shiori-tx），不放在 stateRoot；不同 Profile/
//   stateRoot 只要指向同一物理 dataRoot（经 path-canon 归一，覆盖 Windows 大小写与
//   Junction）就共享同一把跨进程锁、同一份协调状态与回执。
// - 协调目录、状态文件、回执目录任一异常（被文件占用 / 不可写 / 损坏）都 fail-closed，
//   抛出结构化 StorageError，绝不在写权限不确定时改动正文。
// - 状态文件是读者的一致性栅栏：写事务/恢复在动任何正文前先标 committing/recovering，
//   结束后才回到 idle；读取不取锁，只观察 state.seq 并重试（乐观读）。
// - recovery-incomplete 标记只在显式 recover 完整成功（无 blocked 事务、回执已补齐）后清除。

import { promises as fsp } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { StorageError, invalidInput, wrapIoError } from './errors.mjs';
import { atomicReplace, readFileOrNull, sleep, stableStringify } from './fsutil.mjs';
import { resolveWithLinks, comparableRoot } from './path-canon.mjs';
import { validateOperationId } from './paths.mjs';
import { readJournal } from './journal.mjs';
import { withLock } from './lockfile.mjs';

export const TX_DIR_NAME = '.shiori-tx';
export const TX_STATE_FILE = 'state.json';
export const TX_RECEIPT_DIR = 'receipts';
export const TX_MARKER_FILE = 'recovery-incomplete.json';
export const TX_STATE_VERSION = 1;
export const TX_STATUSES = Object.freeze(['idle', 'committing', 'recovering', 'recovery-incomplete']);
const STATUS_SET = new Set(TX_STATUSES);
const TRANSIENT_IO = new Set(['EPERM', 'EACCES', 'EBUSY']);
// 首次并发发布 .shiori-tx 时，目标目录可能已被另一个初始化者 rename 出来（Windows/POSIX 错误码不同）。
const INIT_RACE_IO = new Set([...TRANSIENT_IO, 'EEXIST', 'ENOTEMPTY']);

// Windows 上并发读者短暂打开 state.json/回执时，rename-over 可能瞬时 EPERM/EBUSY；
// 协调器自己的元数据写入做有界重试（正文按原子替换仍由锁保护），永久失败照旧 fail-closed。
async function replaceWithRetry(file, buffer, attempts = 40, delayMs = 5) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    try { await atomicReplace(file, buffer); return; } catch (err) {
      last = err;
      if (!TRANSIENT_IO.has(err?.cause?.code ?? err?.code)) throw err;
      await sleep(delayMs);
    }
  }
  throw last;
}

async function readFileWithRetry(file, encoding, attempts = 20, delayMs = 5) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    try { return await fsp.readFile(file, encoding); } catch (err) {
      last = err;
      if (!TRANSIENT_IO.has(err?.code)) throw err;
      await sleep(delayMs);
    }
  }
  throw last;
}

export function canonicalDataRoot(root) {
  if (typeof root !== 'string' || root.trim() === '' || !path.isAbsolute(root)) {
    throw invalidInput('dataRoot 必须是非空绝对路径');
  }
  try {
    return resolveWithLinks(path.resolve(root));
  } catch (err) {
    throw invalidInput(`无法归一化 dataRoot: ${err?.message ?? String(err)}`, { root });
  }
}

export function canonicalRootKey(root) {
  return comparableRoot(canonicalDataRoot(root));
}

function txUnavailable(rootReal, phase, message, cause, extra = undefined) {
  const err = new StorageError('TX_COORDINATOR_UNAVAILABLE', message, {
    phase,
    root: rootReal,
    txDir: path.join(rootReal, TX_DIR_NAME),
    ...(cause ? { ioCode: cause.code ?? null } : {}),
    ...(extra ?? {}),
  });
  if (cause) err.cause = cause;
  return err;
}

export function recoveryIncompleteError(message, details = undefined) {
  return new StorageError('RECOVERY_INCOMPLETE', message, details);
}

export function operationConflictError(operationId, details = undefined) {
  const err = new StorageError('OPERATION_CONFLICT',
    `operationId "${operationId}" 已被不同 payload 使用（重放必须逐字段重复原调用）`, {
      operationId, reasonCode: 'OPERATION_CONFLICT', ...(details ?? {}),
    });
  return err;
}

function initialState() {
  const now = new Date().toISOString();
  return { version: TX_STATE_VERSION, seq: 0, status: 'idle', operationId: null, updatedAt: now };
}

function validateState(raw, where) {
  let s;
  try { s = JSON.parse(raw); } catch (err) {
    throw new Error(`${where}: 状态文件 JSON 损坏 (${err.message})`);
  }
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(`${where}: 状态不是对象`);
  // 0.7 双向兼容：若 write-coordinator 先初始化了 .shiori-tx/state.json，按其只读规范校验并归一化，
  // 任何非 ready 状态或字段异常一律 fail-closed 拒绝。
  if (s.schema === 'shiori-write-coordination') {
    if (s.formatVersion !== 1) throw new Error(`${where}: write-coordinator formatVersion 不支持 (${String(s.formatVersion)})`);
    if (s.writeMode !== 'transaction') throw new Error(`${where}: write-coordinator writeMode 非法 (${String(s.writeMode)})`);
    if (!Number.isInteger(s.generation) || s.generation < 1) throw new Error(`${where}: write-coordinator generation 非法`);
    if (typeof s.updatedAt !== 'string' || s.updatedAt.length === 0) throw new Error(`${where}: 缺少 updatedAt`);
    if (s.state !== 'ready') throw new Error(`${where}: write-coordinator state 非 ready (${String(s.state)})`);
    return {
      version: TX_STATE_VERSION,
      seq: s.generation - 1,
      status: 'idle',
      operationId: null,
      updatedAt: s.updatedAt,
      _fromWriteCoord: true,
    };
  }
  if (s.version !== TX_STATE_VERSION) throw new Error(`${where}: version 不支持 (${String(s.version)})`);
  if (!Number.isInteger(s.seq) || s.seq < 0) throw new Error(`${where}: seq 非法`);
  if (!STATUS_SET.has(s.status)) throw new Error(`${where}: status 非法 (${String(s.status)})`);
  if (s.operationId !== null && s.operationId !== undefined && typeof s.operationId !== 'string') {
    throw new Error(`${where}: operationId 非法`);
  }
  if (typeof s.updatedAt !== 'string') throw new Error(`${where}: 缺少 updatedAt`);
  return s;
}

function validateReceiptShape(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  if (r.version !== 1 || typeof r.operationId !== 'string' || typeof r.status !== 'string') return false;
  if (!['committed', 'aborted', 'conflict'].includes(r.status)) return false;
  if (typeof r.payloadHash !== 'string' || typeof r.scopeId !== 'string') return false;
  return typeof r.finalizedAt === 'string';
}

export function isConflictJournal(j) {
  if (!j || j.phase !== 'aborted') return false;
  return (Array.isArray(j.conflicts) && j.conflicts.length > 0)
    || /conflict/i.test(String(j.abortedReason ?? ''));
}

export function journalStatus(j) {
  if (!j) return 'unknown';
  if (j.phase === 'committed') return 'committed';
  if (j.phase === 'aborted') return isConflictJournal(j) ? 'conflict' : 'aborted';
  return 'pending';
}

export function receiptFromJournal(j) {
  const status = journalStatus(j);
  return {
    version: 1,
    operationId: j.operationId,
    scopeId: j.scopeId,
    payloadHash: j.payloadHash,
    status,
    phase: j.phase,
    generation: status === 'committed' ? j.generationAfter : null,
    result: status === 'committed' ? (j.result ?? null) : null,
    changes: status === 'committed'
      ? (Array.isArray(j.result?.changes) ? j.result.changes : [])
      : (Array.isArray(j.changes) ? j.changes.map((e) => ({
        kind: e.kind, key: e.key, beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
      })) : []),
    abortedReason: status === 'conflict' || status === 'aborted' ? (j.abortedReason ?? null) : null,
    conflicts: Array.isArray(j.conflicts) ? j.conflicts : [],
    rolledBack: Array.isArray(j.rolledBack) ? j.rolledBack : [],
    ...(j.approvalDigest !== undefined ? { approvalDigest: j.approvalDigest, approvedAt: j.approvedAt ?? null } : {}),
    finalizedAt: j.updatedAt ?? j.createdAt ?? new Date().toISOString(),
  };
}

function canonicalReceipt(r) {
  const { finalizedAt, ...rest } = r;
  return stableStringify(rest);
}

async function lstatOrNull(p) {
  try { return await fsp.lstat(p); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

export function createTxCoordinator({ root, rootReal: providedRootReal, beforeCommit = null } = {}) {
  const rootReal = providedRootReal ?? canonicalDataRoot(root);
  const txDir = path.join(rootReal, TX_DIR_NAME);
  const statePath = path.join(txDir, TX_STATE_FILE);
  const receiptsDir = path.join(txDir, TX_RECEIPT_DIR);
  const markerPath = path.join(txDir, TX_MARKER_FILE);
  if (beforeCommit !== null && typeof beforeCommit !== 'function') {
    throw invalidInput('beforeCommit 必须是函数或 null');
  }
  if (typeof rootReal !== 'string' || !path.isAbsolute(rootReal)) {
    throw invalidInput('txCoordinator 需要绝对 rootReal');
  }

  async function assertDirectory(p, { allowMissing = false } = {}) {
    let st;
    try { st = await fsp.lstat(p); } catch (err) {
      if (err.code === 'ENOENT' && allowMissing) return false;
      throw txUnavailable(rootReal, 'coordinator-dir', `协调目录不可访问: ${p}`, err);
    }
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw txUnavailable(rootReal, 'coordinator-dir', `协调路径必须是普通目录（不能是文件/链接）: ${p}`);
    }
    let real;
    try { real = await fsp.realpath(p); } catch (err) {
      throw txUnavailable(rootReal, 'coordinator-dir', `协调目录 realpath 失败: ${p}`, err);
    }
    if (comparableRoot(real) !== comparableRoot(p)) {
      throw txUnavailable(rootReal, 'coordinator-dir', `协调目录解析到其他位置: ${p} -> ${real}`);
    }
    return true;
  }

  async function assertStatePathSafe() {
    const st = await lstatOrNull(statePath);
    if (st !== null && (!st.isFile() || st.isSymbolicLink())) {
      throw txUnavailable(rootReal, 'state', '协调状态路径不是普通文件');
    }
  }

  async function readState() {
    await assertDirectory(txDir);
    const st = await lstatOrNull(statePath);
    if (st === null) throw txUnavailable(rootReal, 'state', '协调状态文件缺失（拒绝猜测写权限）');
    if (!st.isFile() || st.isSymbolicLink()) {
      throw txUnavailable(rootReal, 'state', '协调状态路径不是普通文件');
    }
    let raw;
    try { raw = await readFileWithRetry(statePath, 'utf8'); } catch (err) {
      throw txUnavailable(rootReal, 'state', '协调状态不可读', err);
    }
    try { return validateState(raw, 'tx state'); } catch (err) {
      throw txUnavailable(rootReal, 'state', err.message);
    }
  }

  async function writeState(next) {
    await assertDirectory(txDir);
    await assertStatePathSafe();
    const record = { version: TX_STATE_VERSION, ...next, updatedAt: new Date().toISOString() };
    validateState(JSON.stringify(record), 'tx state(next)');
    try {
      await replaceWithRetry(statePath, Buffer.from(JSON.stringify(record, null, 2), 'utf8'));
    } catch (err) {
      throw txUnavailable(rootReal, 'state-write', '协调状态写入失败（不可写/IO 失败），拒绝继续写入', err);
    }
    return record;
  }

  async function ensureInitialized() {
    const rootStat = await lstatOrNull(rootReal);
    if (rootStat === null) throw txUnavailable(rootReal, 'init', '物理 dataRoot 不存在');
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw txUnavailable(rootReal, 'init', '物理 dataRoot 必须是普通目录');
    }
    let st = await lstatOrNull(txDir);
    if (st !== null) {
      // 已有协调目录：绝不自动修复缺失/损坏的状态，直接校验并 fail-closed。
      await assertDirectory(txDir);
      const state = await readState();
      if (state._fromWriteCoord === true) {
        const rStat = await lstatOrNull(receiptsDir);
        if (rStat === null) {
          try { await fsp.mkdir(receiptsDir); } catch (err) {
            if (err?.code !== 'EEXIST') throw txUnavailable(rootReal, 'init', '无法创建 receipts 目录', err);
          }
        }
      }
      await assertReceiptDir();
      return;
    }
    // 首次创建：先在唯一临时目录写全 receipts + state，再原子 rename 发布整目录。
    // 这样 (a) 不占用 .shiori-lock，不会挂在别人正常持锁事务后面；(b) 并发初始化
    // 只有一个 rename 成功，其余看见完整目录并正常校验，绝不会读到半初始化目录。
    const tmpDir = path.join(rootReal, `.shiori-tx.init-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`);
    try {
      await fsp.mkdir(tmpDir);
      await fsp.mkdir(path.join(tmpDir, TX_RECEIPT_DIR));
      await atomicReplace(path.join(tmpDir, TX_STATE_FILE), Buffer.from(JSON.stringify(initialState(), null, 2), 'utf8'));
      try {
        await fsp.rename(tmpDir, txDir);
      } catch (err) {
        const appeared = (await lstatOrNull(txDir)) !== null;
        if (!INIT_RACE_IO.has(err?.code) || !appeared) throw err;
        // 另一个初始化者抢先发布：丢弃本临时目录，下面统一校验赢家发布的目录。
      }
    } catch (err) {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw txUnavailable(rootReal, 'init', '无法创建/发布协调目录与状态', err);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
    await assertDirectory(txDir);
    await readState();
    await assertReceiptDir();
  }

  async function statePathExists() {
    return (await lstatOrNull(statePath)) !== null;
  }

  async function hasRecoveryMarker() {
    return (await lstatOrNull(markerPath)) !== null;
  }

  async function readRecoveryMarker() {
    const st = await lstatOrNull(markerPath);
    if (st === null) return null;
    if (!st.isFile() || st.isSymbolicLink()) return { corrupted: true, reason: 'marker-not-file' };
    try {
      const r = JSON.parse(await fsp.readFile(markerPath, 'utf8'));
      return r && typeof r === 'object' && !Array.isArray(r) ? r : { corrupted: true, reason: 'marker-shape' };
    } catch (err) {
      return { corrupted: true, reason: `marker-json: ${err.message}` };
    }
  }

  async function markRecoveryIncomplete(details = {}) {
    await assertDirectory(txDir);
    const marker = {
      version: 1,
      reason: details.reason ?? 'recovery-incomplete',
      operationId: details.operationId ?? null,
      operations: Array.isArray(details.operations) ? details.operations : [],
      error: details.error ?? null,
      markedAt: new Date().toISOString(),
    };
    let firstError = null;
    try {
      await replaceWithRetry(markerPath, Buffer.from(JSON.stringify(marker, null, 2), 'utf8'));
    } catch (err) {
      firstError = txUnavailable(rootReal, 'marker-write', '无法写入 recovery-incomplete 标记', err);
    }
    try {
      const state = await readState();
      await writeState({
        seq: state.seq + 1, status: 'recovery-incomplete', operationId: details.operationId ?? null,
        reason: marker.reason,
      });
    } catch (err) {
      if (!firstError) firstError = err;
    }
    if (firstError) throw firstError;
    return marker;
  }

  async function beginCommit({ operationId, scopeId = null } = {}) {
    validateOperationId(operationId);
    const state = await readState();
    if (await hasRecoveryMarker()) {
      throw recoveryIncompleteError('recovery-incomplete 标记仍在场，禁止新写入', { phase: 'begin-commit', operationId });
    }
    if (state.status !== 'idle') {
      throw recoveryIncompleteError(`事务协调状态为 ${state.status}，必须先完成恢复才能写入`, {
        phase: 'begin-commit', operationId, stateStatus: state.status, stateOperationId: state.operationId ?? null,
      });
    }
    return writeState({
      seq: state.seq + 1, status: 'committing', operationId, scopeId, kind: 'commit',
      startedAt: new Date().toISOString(),
    });
  }

  async function beginRecovery() {
    const state = await readState();
    return writeState({
      seq: state.seq + 1, status: 'recovering', operationId: null, kind: 'recovery',
      startedAt: new Date().toISOString(),
    });
  }

  async function finishIdle(extra = {}) {
    const state = await readState();
    try {
      await fsp.unlink(markerPath);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw txUnavailable(rootReal, 'marker-clear', '无法清除 recovery-incomplete 标记', err);
      }
    }
    return writeState({
      seq: state.seq + 1, status: 'idle', operationId: null,
      ...(extra.lastOperationId !== undefined ? { lastOperationId: extra.lastOperationId } : {}),
      ...(extra.lastGeneration !== undefined ? { lastGeneration: extra.lastGeneration } : {}),
    });
  }

  async function assertReceiptDir() {
    await assertDirectory(receiptsDir);
  }

  /** 在动任何正文之前实证回执目录与该操作回执路径可写（写入并清理非目标探测文件）。 */
  async function probeReceipts(operationId = null) {
    await assertDirectory(txDir);
    await assertDirectory(receiptsDir);
    if (operationId !== null && operationId !== undefined) {
      validateOperationId(operationId);
      const receiptFile = path.join(receiptsDir, `${operationId}.json`);
      const st = await lstatOrNull(receiptFile);
      if (st !== null) {
        if (!st.isFile() || st.isSymbolicLink()) {
          throw txUnavailable(rootReal, 'receipt-path', `回执路径不是普通文件（拒绝提交）: ${receiptFile}`);
        }
        // 已存在回执：保持字节不变，实证该路径可读且可被原子替换。
        try {
          const bytes = await readFileWithRetry(receiptFile);
          await replaceWithRetry(receiptFile, bytes);
        } catch (err) {
          throw txUnavailable(rootReal, 'receipt-replace', `回执路径不可替换（拒绝提交）: ${receiptFile}`, err);
        }
      }
    }
    const probe = path.join(receiptsDir, `.probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
    try {
      await replaceWithRetry(probe, Buffer.from('ok', 'utf8'));
    } catch (err) {
      throw txUnavailable(rootReal, 'receipts-write', '回执目录不可写（无法验证写入权限，拒绝提交）', err);
    }
    try {
      await fsp.unlink(probe);
    } catch (err) {
      throw txUnavailable(rootReal, 'receipts-probe-cleanup', '回执探测文件清理失败', err);
    }
  }

  async function writeReceipt(receipt) {
    if (!validateReceiptShape(receipt)) throw invalidInput('receipt 形状非法');
    validateOperationId(receipt.operationId);
    await assertReceiptDir();
    const file = path.join(receiptsDir, `${receipt.operationId}.json`);
    const st = await lstatOrNull(file);
    if (st !== null && (!st.isFile() || st.isSymbolicLink())) {
      throw txUnavailable(rootReal, 'receipt-write', `回执路径不是普通文件: ${file}`);
    }
    try {
      await replaceWithRetry(file, Buffer.from(JSON.stringify(receipt, null, 2), 'utf8'));
    } catch (err) {
      throw txUnavailable(rootReal, 'receipt-write', `回执写入失败: ${file}`, err);
    }
    return receipt;
  }

  async function readReceipt(operationId) {
    validateOperationId(operationId);
    await assertReceiptDir();
    const file = path.join(receiptsDir, `${operationId}.json`);
    const st = await lstatOrNull(file);
    if (st === null) return null;
    if (!st.isFile() || st.isSymbolicLink()) {
      throw txUnavailable(rootReal, 'receipt-read', `回执路径不是普通文件: ${file}`);
    }
    let raw;
    try { raw = await readFileWithRetry(file, 'utf8'); } catch (err) {
      throw txUnavailable(rootReal, 'receipt-read', `回执不可读: ${file}`, err);
    }
    try {
      const r = JSON.parse(raw);
      if (!validateReceiptShape(r) || r.operationId !== operationId) {
        return { __corrupted: true, file, reason: 'receipt-shape' };
      }
      return r;
    } catch (err) {
      return { __corrupted: true, file, reason: `receipt-json: ${err.message}` };
    }
  }

  async function syncReceiptForJournal(j) {
    if (!j || j.corrupted) return { written: false };
    if (j.phase !== 'committed' && j.phase !== 'aborted') return { written: false };
    const expected = receiptFromJournal(j);
    const existing = await readReceipt(j.operationId);
    const good = existing && !existing.__corrupted && canonicalReceipt(existing) === canonicalReceipt(expected);
    if (good) return { written: false, receipt: existing };
    const merged = { ...expected };
    if (existing && !existing.__corrupted && existing.finalizedAt) merged.finalizedAt = existing.finalizedAt;
    await writeReceipt(merged);
    return { written: true, receipt: merged };
  }

  async function inspectOperation(operationId) {
    validateOperationId(operationId);
    let receipt = null;
    try { receipt = await readReceipt(operationId); } catch (err) {
      // 协调目录损坏时明确暴露协调器不可用，而不是伪装成 unknown。
      throw err;
    }
    let j = null;
    let journalCorrupted = null;
    try { j = await readJournal(rootReal, operationId); } catch (err) {
      journalCorrupted = { code: err.code ?? 'INVALID_STATE', message: err.message };
    }
    if (journalCorrupted) {
      return { operationId, status: 'corrupt', journalCorrupted, receipt: receipt && !receipt.__corrupted ? receipt : null };
    }
    if (j) {
      const status = journalStatus(j);
      const out = {
        operationId, status, phase: j.phase, scopeId: j.scopeId ?? null,
        payloadHash: j.payloadHash ?? null,
        generation: status === 'committed' ? j.generationAfter : null,
        result: status === 'committed' ? (j.result ?? null) : null,
        changes: status === 'committed'
          ? (j.result?.changes ?? [])
          : (Array.isArray(j.changes) ? j.changes.map((e) => ({
            kind: e.kind, key: e.key, beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
          })) : []),
        abortedReason: j.abortedReason ?? null,
        conflicts: Array.isArray(j.conflicts) ? j.conflicts : [],
        rolledBack: Array.isArray(j.rolledBack) ? j.rolledBack : [],
        receipt: receipt && !receipt.__corrupted ? receipt : null,
      };
      if (status === 'pending') {
        out.recoveryIncomplete = true;
        out.hint = '未完成事务：请调用 recover() 后重新查询状态';
      }
      return out;
    }
    if (receipt && !receipt.__corrupted) {
      return { ...receipt, operationId, status: receipt.status };
    }
    return { operationId, status: 'unknown', phase: null, generation: null, result: null, changes: [] };
  }

  return {
    rootReal, txDir, statePath, receiptsDir, markerPath, beforeCommit,
    ensureInitialized,
    readState,
    hasRecoveryMarker,
    readRecoveryMarker,
    markRecoveryIncomplete,
    beginCommit,
    beginRecovery,
    finishIdle,
    writeReceipt,
    readReceipt,
    probeReceipts,
    syncReceiptForJournal,
    inspectOperation,
    statePathExists,
  };
}

export async function openTxCoordinator(options = {}) {
  const coordinator = createTxCoordinator(options);
  await coordinator.ensureInitialized();
  return coordinator;
}

export async function inspectOperationAt(root, operationId) {
  const rootReal = canonicalDataRoot(root);
  const coordinator = createTxCoordinator({ rootReal });
  return coordinator.inspectOperation(operationId);
}

export async function waitForStateIdleOrRecover(coordinator, { retryMs = 50, timeoutMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const st = await coordinator.readState();
    if (st.status === 'idle' && !(await coordinator.hasRecoveryMarker())) return st;
    if (Date.now() >= deadline) {
      throw recoveryIncompleteError('等待协调器空闲超时', { phase: 'wait-idle', stateStatus: st.status });
    }
    await sleep(retryMs);
  }
}

export { wrapIoError };

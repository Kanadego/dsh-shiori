// Shiori 0.7-03 · T13 版本校验安全撤销。
//
// 设计：
// - 只记录「已提交操作」的撤销基准：operationId / target / beforeBody / beforeRevision /
//   afterRevision / at，落盘到独立记录目录 <dataRoot>/.shiori-undo（或显式 recordDir）。
// - 读写与 CAS 提交接口全部由调用方注入：
//     read(target) -> { body, revision }
//     commit({ target, expectedRevision, body, operationId, beforeRevision, reason, actor })
//       -> { revision }，且必须按 expectedRevision 做 CAS：不匹配抛 REVISION_CONFLICT。
// - undo(operationId) 严格两步校验：
//   1. 先读当前版本；current.revision !== record.afterRevision → 立即抛
//      REVISION_CONFLICT，不调用 commit，绝不覆盖后续改动；
//   2. 版本匹配才调用 commit CAS(expectedRevision=afterRevision, body=beforeBody)；
//      若读后又有人改（CAS 抛 REVISION_CONFLICT），同样拒绝，绝不覆盖；
//   3. 成功则回退并把记录标为 undone / 写入 resultingRevision 与处理历史。
// - 被拒（版本不匹配、CAS 冲突或其他提交失败）与成功都追加到记录 history 并原子落盘：
//   被拒记录永久保留（lastUndoAttempt + history），供审计与后续重试判断。
// - 记录更新用独立根目录锁（withLock(recordRoot)）串行化，避免并发写坏 JSON。

import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { withLock } from "../storage/lockfile.mjs";
import { invalidInput, invalidState, notFound, revisionConflict } from "../storage/errors.mjs";
import { atomicReplace } from "../storage/fsutil.mjs";

export const UNDO_RECORD_SCHEMA = "shiori-undo-record/1";
export const UNDO_RECORD_DIR_NAME = ".shiori-undo";
export const UNDO_RECORD_STATUS = Object.freeze({ COMMITTED: "committed", UNDONE: "undone" });

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function normalizeIso(value, field, fallbackMs) {
  if (value === undefined) return new Date(fallbackMs).toISOString();
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (typeof value === "string" && value.length === 0) throw invalidInput(`${field} must not be empty`, { field });
  if (!Number.isFinite(ms)) throw invalidInput(`${field} must be a valid timestamp/ISO string`, { field, value });
  return new Date(ms).toISOString();
}

function validateOperationId(operationId) {
  if (!isNonEmptyString(operationId) || operationId.length > 512 || operationId.includes("\0")) {
    throw invalidInput("operationId must be a non-empty string (<=512 chars, no NUL)", { operationId: typeof operationId });
  }
  return operationId;
}

function validateBaseline(entry) {
  if (!isPlainObject(entry)) throw invalidInput("recordCommitted requires a baseline object", {});
  const operationId = validateOperationId(entry.operationId);
  if (!isNonEmptyString(entry.target) || entry.target.includes("\0")) {
    throw invalidInput("target must be a non-empty string without NUL", { operationId });
  }
  if (!(typeof entry.beforeBody === "string" || entry.beforeBody === null)) {
    throw invalidInput("beforeBody must be a string or null", { operationId });
  }
  if (!(isNonEmptyString(entry.beforeRevision) || entry.beforeRevision === null)) {
    throw invalidInput("beforeRevision must be a non-empty string or null", { operationId });
  }
  if (!isNonEmptyString(entry.afterRevision)) {
    throw invalidInput("afterRevision must be a non-empty string", { operationId });
  }
  return {
    operationId,
    target: entry.target,
    beforeBody: entry.beforeBody,
    beforeRevision: entry.beforeRevision,
    afterRevision: entry.afterRevision,
    at: entry.at,
  };
}

function recordId(operationId) {
  return createHash("sha256").update(operationId, "utf8").digest("hex");
}

function clone(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function validateStoredRecord(record, operationId, recordFile) {
  if (!isPlainObject(record) || record.schema !== UNDO_RECORD_SCHEMA
    || record.operationId !== operationId
    || !isNonEmptyString(record.target)
    || !(typeof record.beforeBody === "string" || record.beforeBody === null)
    || !(isNonEmptyString(record.beforeRevision) || record.beforeRevision === null)
    || !isNonEmptyString(record.afterRevision)
    || !(record.status === UNDO_RECORD_STATUS.COMMITTED || record.status === UNDO_RECORD_STATUS.UNDONE)
    || !Array.isArray(record.history)) {
    throw invalidState(`undo record is corrupt or has an unknown shape: ${recordFile}`, { operationId, recordFile });
  }
  return record;
}

/**
 * 创建撤销守卫。
 * @param {object} opts
 * @param {string} [opts.dataRoot] 记忆库根（记录默认放 <dataRoot>/.shiori-undo）
 * @param {string} [opts.recordDir] 显式记录目录（优先于 dataRoot）
 * @param {(target:string)=>Promise<{body:string|null,revision:string|null}>} opts.read 当前版本读取
 * @param {(req:object)=>Promise<{revision:string|null}>} opts.commit 版本校验 CAS 提交
 * @param {() => number} [opts.now] 时钟注入（测试）
 * @param {number} [opts.lockTimeoutMs=10000] / [opts.retryMs=50] 记录锁参数
 * @param {string|null} [opts.actor] 记录到处理历史的操作者标识
 */
export async function createUndoGuard({
  dataRoot,
  recordDir,
  read,
  commit,
  now = Date.now,
  lockTimeoutMs = 10_000,
  retryMs = 50,
  actor = null,
} = {}) {
  if (typeof read !== "function") throw new TypeError("createUndoGuard requires a read(target) function");
  if (typeof commit !== "function") throw new TypeError("createUndoGuard requires a commit(request) function");
  if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0) throw new TypeError("Invalid lockTimeoutMs");
  if (!Number.isFinite(retryMs) || retryMs <= 0) throw new TypeError("Invalid retryMs");
  const baseDir = recordDir ?? (isNonEmptyString(dataRoot) ? path.join(dataRoot, UNDO_RECORD_DIR_NAME) : null);
  if (baseDir === null || typeof baseDir !== "string" || !path.isAbsolute(baseDir)) {
    throw invalidInput("createUndoGuard requires an absolute dataRoot or recordDir", { recordDir: baseDir });
  }
  await fsp.mkdir(baseDir, { recursive: true });
  const recordRoot = await fsp.realpath(baseDir);
  const instanceId = `undo-${process.pid}-${recordId(baseDir).slice(0, 12)}`;

  function fileFor(operationId) {
    return path.join(recordRoot, `${recordId(operationId)}.json`);
  }

  async function withRecordLock(fn) {
    return withLock(recordRoot, { timeoutMs: lockTimeoutMs, retryMs, owner: { app: "shiori", workspace: "undo-records", instance: instanceId } }, fn);
  }

  async function loadRecord(operationId) {
    const file = fileFor(operationId);
    let raw;
    try { raw = await fsp.readFile(file, "utf8"); }
    catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (error) {
      throw invalidState(`undo record is not valid JSON: ${file}`, { operationId, recordFile: file, cause: error?.message });
    }
    return validateStoredRecord(parsed, operationId, file);
  }

  async function saveRecord(record) {
    const file = fileFor(record.operationId);
    record.updatedAt = new Date(now()).toISOString();
    await atomicReplace(file, Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8"));
    return file;
  }

  async function recordCommitted(entry) {
    const baseline = validateBaseline(entry);
    const at = normalizeIso(baseline.at, "at", now());
    return withRecordLock(async () => {
      const existing = await loadRecord(baseline.operationId);
      if (existing !== null) {
        const same = existing.target === baseline.target
          && existing.beforeBody === baseline.beforeBody
          && existing.beforeRevision === baseline.beforeRevision
          && existing.afterRevision === baseline.afterRevision;
        if (!same) {
          throw invalidInput("operationId already recorded with a different undo baseline", {
            operationId: baseline.operationId,
            existingTarget: existing.target,
            target: baseline.target,
          });
        }
        return { ...clone(existing), alreadyRecorded: true };
      }
      const record = {
        schema: UNDO_RECORD_SCHEMA,
        operationId: baseline.operationId,
        target: baseline.target,
        beforeBody: baseline.beforeBody,
        beforeRevision: baseline.beforeRevision,
        afterRevision: baseline.afterRevision,
        at,
        status: UNDO_RECORD_STATUS.COMMITTED,
        history: [],
        createdAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString(),
      };
      await saveRecord(record);
      return { ...clone(record), alreadyRecorded: false };
    });
  }

  async function undo(operationId, opts = {}) {
    validateOperationId(operationId);
    const who = opts.actor ?? actor;
    return withRecordLock(async () => {
      const record = await loadRecord(operationId);
      if (record === null) {
        throw notFound(`undo record not found for operationId ${operationId}`, { operationId, recordDir: recordRoot });
      }
      if (record.status === UNDO_RECORD_STATUS.UNDONE) {
        return {
          ok: true,
          alreadyUndone: true,
          operationId: record.operationId,
          target: record.target,
          status: record.status,
          resultingRevision: record.resultingRevision ?? record.undo?.resultingRevision ?? null,
          record: clone(record),
        };
      }
      const recordFile = fileFor(operationId);

      let current;
      try {
        current = await read(record.target);
      } catch (error) {
        const at = new Date(now()).toISOString();
        const attempt = {
          action: "undo", outcome: "rejected", code: error?.code ?? "READ_FAILED",
          at, target: record.target, expectedRevision: record.afterRevision, observedRevision: null,
          actor: who, message: error?.message ?? String(error),
        };
        record.history.push(attempt);
        record.lastUndoAttempt = attempt;
        await saveRecord(record);
        throw error;
      }
      if (!isPlainObject(current) || !(isNonEmptyString(current.revision) || current.revision === null)) {
        const at = new Date(now()).toISOString();
        const attempt = {
          action: "undo", outcome: "rejected", code: "INVALID_READ_RESULT",
          at, target: record.target, expectedRevision: record.afterRevision, observedRevision: null, actor: who,
        };
        record.history.push(attempt);
        record.lastUndoAttempt = attempt;
        await saveRecord(record);
        throw invalidState("read(target) must return { body, revision } with a string|null revision", { operationId, target: record.target });
      }
      const observedRevision = current.revision;

      if (observedRevision !== record.afterRevision) {
        const at = new Date(now()).toISOString();
        const attempt = {
          action: "undo",
          outcome: "rejected",
          code: "REVISION_CONFLICT",
          at,
          target: record.target,
          expectedRevision: record.afterRevision,
          observedRevision,
          actor: who,
          message: "target has changed since the recorded operation; refusing to overwrite newer content",
        };
        record.history.push(attempt);
        record.lastUndoAttempt = attempt;
        await saveRecord(record);
        throw revisionConflict(
          `cannot undo ${operationId}: ${record.target} is at revision ${JSON.stringify(observedRevision)}, expected ${JSON.stringify(record.afterRevision)}`,
          {
            operationId,
            target: record.target,
            expectedRevision: record.afterRevision,
            currentRevision: observedRevision,
            recordPath: recordFile,
            rejectedAt: at,
          },
        );
      }

      let result;
      try {
        result = await commit({
          target: record.target,
          expectedRevision: record.afterRevision,
          body: record.beforeBody,
          operationId: record.operationId,
          beforeRevision: record.beforeRevision,
          reason: "undo",
          actor: who,
        });
      } catch (error) {
        const at = new Date(now()).toISOString();
        const code = error?.code ?? "COMMIT_FAILED";
        const attempt = {
          action: "undo",
          outcome: "rejected",
          code,
          at,
          target: record.target,
          expectedRevision: record.afterRevision,
          observedRevision,
          actor: who,
          message: error?.message ?? String(error),
          ...(error?.details && typeof error.details === "object" ? { details: clone(error.details) } : {}),
        };
        record.history.push(attempt);
        record.lastUndoAttempt = attempt;
        await saveRecord(record);
        if (code === "REVISION_CONFLICT") {
          const conflict = revisionConflict(
            `CAS rejected undo of ${operationId} on ${record.target}: ${error?.message ?? "revision changed concurrently"}`,
            {
              ...(error?.details && typeof error.details === "object" ? error.details : {}),
              operationId,
              target: record.target,
              expectedRevision: record.afterRevision,
              observedRevision,
              currentRevision: error?.details?.currentRevision ?? error?.details?.current ?? error?.details?.actualRevision ?? null,
              recordPath: recordFile,
              rejectedAt: at,
            },
          );
          conflict.cause = error;
          throw conflict;
        }
        throw error;
      }

      const resultingRevision = result?.revision;
      if (!(isNonEmptyString(resultingRevision) || resultingRevision === null)) {
        const at = new Date(now()).toISOString();
        const attempt = {
          action: "undo", outcome: "unverified", code: "INVALID_COMMIT_RESULT",
          at, target: record.target, expectedRevision: record.afterRevision, observedRevision, actor: who,
          message: "commit(request) must return { revision } (string or null)",
        };
        record.history.push(attempt);
        record.lastUndoAttempt = attempt;
        await saveRecord(record);
        throw invalidState("commit(request) must return { revision } (string or null)", { operationId, target: record.target });
      }

      const at = new Date(now()).toISOString();
      const attempt = {
        action: "undo",
        outcome: "undone",
        at,
        target: record.target,
        expectedRevision: record.afterRevision,
        observedRevision,
        resultingRevision,
        actor: who,
      };
      record.status = UNDO_RECORD_STATUS.UNDONE;
      record.undoneAt = at;
      record.resultingRevision = resultingRevision;
      record.undo = {
        undoneAt: at,
        fromRevision: record.afterRevision,
        toRevision: resultingRevision,
        revertedBody: record.beforeBody,
      };
      record.history.push(attempt);
      record.lastUndoAttempt = attempt;
      await saveRecord(record);
      return {
        ok: true,
        alreadyUndone: false,
        operationId: record.operationId,
        target: record.target,
        status: record.status,
        resultingRevision,
        record: clone(record),
      };
    });
  }

  async function getRecord(operationId) {
    validateOperationId(operationId);
    const record = await loadRecord(operationId);
    return record === null ? null : clone(record);
  }

  async function listRecords() {
    const entries = await fsp.readdir(recordRoot, { withFileTypes: true });
    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      let raw;
      try { raw = await fsp.readFile(path.join(recordRoot, entry.name), "utf8"); }
      catch (error) { if (error?.code === "ENOENT") continue; throw error; }
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch { throw invalidState(`undo record is not valid JSON: ${entry.name}`, { recordFile: path.join(recordRoot, entry.name) }); }
      if (!isPlainObject(parsed) || !isNonEmptyString(parsed.operationId)) {
        throw invalidState(`undo record has unknown shape: ${entry.name}`, { recordFile: path.join(recordRoot, entry.name) });
      }
      records.push(clone(validateStoredRecord(parsed, parsed.operationId, path.join(recordRoot, entry.name))));
    }
    return records.sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.operationId.localeCompare(b.operationId));
  }

  return {
    recordDir: recordRoot,
    recordCommitted,
    undo,
    getRecord,
    listRecords,
  };
}

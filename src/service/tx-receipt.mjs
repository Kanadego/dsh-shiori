// Shiori 0.7-03 · 事务操作回执与补刷新账本。
//
// 设计要点：
// - 回执按 scope 隔离保存（<dir>/<encoded-scope>/receipts/<encoded-op>.json），
//   原子替换落盘；读取回执先过授权回调 / bindingPolicy，再碰文件/返回内容。
// - 状态严格限定：committed / unchanged / conflict / rejected / committed_refresh_failed。
//   已提交但刷新失败用 committed_refresh_failed（committed=true，result 与 error 分离）。
// - 副作用（刷新）另有独立 marker（effects/<encoded-op>.json）：即使回执文件被故意丢失，
//   重放同号同参也能知道刷新是否已执行/失败，不会重复产生副作用。
// - 该模块不依赖 s1/s3 未合并文件，也不导入 DSH 插件层访问策略；授权通过注入回调或
//   bindingPolicy.authorize 完成。
import fsp from "node:fs/promises";
import path from "node:path";
import { atomicReplace, readFileOrNull } from "../storage/fsutil.mjs";
import { StorageError } from "../storage/errors.mjs";

export const TX_RECEIPT_STATUSES = Object.freeze([
  "committed",
  "unchanged",
  "conflict",
  "rejected",
  "committed_refresh_failed",
]);

const STATUS_SET = new Set(TX_RECEIPT_STATUSES);
const COMMITTED_STATUSES = new Set(["committed", "unchanged", "committed_refresh_failed"]);

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function isCommittedReceiptStatus(status) {
  return COMMITTED_STATUSES.has(status);
}

function scopeSegment(scopeId) {
  if (scopeId === null || scopeId === undefined) return "_default";
  return Buffer.from(String(scopeId), "utf8").toString("base64url");
}

function operationSegment(operationId) {
  if (typeof operationId !== "string" || operationId.length === 0 || !operationId.isWellFormed()) {
    throw new StorageError("INVALID_INPUT", "tx receipt operationId must be a non-empty string", {
      operationIdType: operationId === null ? "null" : typeof operationId,
    });
  }
  return Buffer.from(operationId, "utf8").toString("base64url");
}

function denyAuthorization(action, reason) {
  const error = new StorageError("UNAUTHORIZED", `receipt access denied: ${reason}`, {
    action: action ?? null,
    reason,
  });
  return error;
}

function normalizeDecision(result) {
  if (result === false || result === null) return { allowed: false, reason: "denied" };
  if (result === true || result === undefined) return { allowed: true, reason: "ok" };
  if (result && typeof result === "object" && typeof result.allowed === "boolean") {
    return {
      allowed: result.allowed,
      reason: typeof result.reason === "string" && result.reason.length > 0 ? result.reason : (result.allowed ? "ok" : "denied"),
    };
  }
  return { allowed: false, reason: "invalid-authorization-result" };
}

/**
 * @param {object} options
 * @param {string} options.dir 回执根目录（绝对路径；建议放在 stateRoot/业务运行账本下）
 * @param {string|null} [options.scopeId] 默认 scope；服务会传入 activeScopeId
 * @param {() => Date|string|number} [options.now]
 * @param {Function|null} [options.authorize] 授权回调：ctx => boolean | {allowed, reason}
 */
export function createTxReceiptStore({
  dir,
  scopeId = null,
  now = () => new Date(),
  authorize = null,
  bindingPolicy = null,
  policyCtx = null,
  expectedEpoch = null,
} = {}) {
  if (typeof dir !== "string" || dir.length === 0) {
    throw new TypeError("createTxReceiptStore requires an absolute dir");
  }
  const baseDir = path.resolve(dir);
  const defaultScopeId = scopeId;
  const factoryAuthorize = typeof authorize === "function" ? authorize : null;
  const factoryPolicy = bindingPolicy ?? null;
  const factoryPolicyCtx = policyCtx ?? null;
  const factoryExpectedEpoch = expectedEpoch ?? null;
  const segment = scopeSegment(defaultScopeId);
  const scopeDir = path.join(baseDir, segment);
  const receiptsDir = path.join(scopeDir, "receipts");
  const effectsDir = path.join(scopeDir, "effects");

  function nowIso() {
    const value = now();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error("tx receipt clock must return a valid time");
    return date.toISOString();
  }

  function receiptPath(operationId) {
    return path.join(receiptsDir, operationSegment(operationId) + ".json");
  }

  function effectPath(operationId) {
    return path.join(effectsDir, operationSegment(operationId) + ".json");
  }

  async function readJson(filePath) {
    const bytes = await readFileOrNull(filePath);
    if (bytes === null) return null;
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      return null;
    }
  }

  async function writeJson(filePath, value) {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const payload = JSON.stringify(value, null, 2) + "\n";
    await atomicReplace(filePath, Buffer.from(payload, "utf8"));
  }

  async function runDecision(fn, thisArg, args, action) {
    try {
      const decision = normalizeDecision(await fn.apply(thisArg, args));
      if (!decision.allowed) throw denyAuthorization(action, decision.reason);
    } catch (error) {
      if (error instanceof StorageError || error?.code === "UNAUTHORIZED") throw error;
      throw denyAuthorization(action, error?.message ? String(error.message) : "authorization-error");
    }
  }

  async function runPolicy(policy, pctx, epoch, ctx, operationId, action) {
    if (typeof policy.authorizeReceipt === "function") {
      await runDecision(policy.authorizeReceipt, policy, [ctx], action);
      return;
    }
    if (typeof policy === "function") {
      await runDecision(policy, undefined, [ctx], action);
      return;
    }
    if (typeof policy.authorize === "function") {
      await runDecision(policy.authorize, policy, [pctx ?? {}, {
        action: "read",
        resource: { kind: "receipt", key: operationId, visibility: "private" },
        expectedEpoch: epoch,
      }], action);
      return;
    }
    throw denyAuthorization(action, "binding-policy-missing-authorize");
  }

  async function authorizeRequest(context = {}) {
    const ctx = context && typeof context === "object" ? context : {};
    const action = ctx.action ?? "receipt.read";
    const operationId = ctx.operationId ?? null;
    const effectiveScope = ctx.scopeId ?? defaultScopeId ?? null;
    const access = ctx.access && typeof ctx.access === "object" ? ctx.access : {};
    const editor = ctx.editor ?? access.editor ?? null;
    const actor = ctx.actor ?? access.actor ?? editor?.actor ?? null;
    const sessionId = ctx.sessionId ?? access.sessionId ?? editor?.sessionId ?? null;
    const base = {
      ...ctx,
      ...access,
      action,
      operationId,
      scopeId: effectiveScope,
      actor,
      sessionId,
      editor: editor ?? { actor, sessionId },
    };
    const factoryContext = {
      ...base,
      access,
      bindingPolicy: factoryPolicy,
      policyCtx: factoryPolicyCtx,
      expectedEpoch: factoryExpectedEpoch,
    };
    // 工厂级授权永远先执行；单次 access 的字段不能覆盖或跳过它。
    if (factoryAuthorize) {
      await runDecision(factoryAuthorize, undefined, [factoryContext], action);
    }
    if (factoryPolicy !== null && factoryPolicy !== undefined) {
      await runPolicy(factoryPolicy, factoryPolicyCtx, factoryExpectedEpoch, factoryContext, operationId, action);
    }
    // 工厂允许后，才组合单次调用附加的校验（作为 AND 叠加）。
    const callFns = [];
    for (const candidate of [ctx.authorize, ctx.authorizeReceipt, access.authorize, access.authorizeReceipt]) {
      if (typeof candidate !== "function") continue;
      if (candidate === factoryAuthorize) continue;
      if (!callFns.includes(candidate)) callFns.push(candidate);
    }
    const rawCallPolicy = access.bindingPolicy !== undefined ? access.bindingPolicy : ctx.bindingPolicy;
    const callPolicy = rawCallPolicy !== undefined && rawCallPolicy !== factoryPolicy ? rawCallPolicy : null;
    const callPolicyCtx = access.policyCtx !== undefined
      ? access.policyCtx
      : (ctx.policyCtx !== undefined ? ctx.policyCtx : factoryPolicyCtx);
    const callExpectedEpoch = access.expectedEpoch !== undefined
      ? access.expectedEpoch
      : (ctx.expectedEpoch !== undefined ? ctx.expectedEpoch : factoryExpectedEpoch);
    if (callFns.length > 0 || (callPolicy !== null && callPolicy !== undefined)) {
      const callContext = {
        ...base,
        access,
        bindingPolicy: callPolicy,
        policyCtx: callPolicyCtx,
        expectedEpoch: callExpectedEpoch,
      };
      for (const fn of callFns) {
        await runDecision(fn, undefined, [callContext], action);
      }
      if (callPolicy !== null && callPolicy !== undefined) {
        await runPolicy(callPolicy, callPolicyCtx, callExpectedEpoch, callContext, operationId, action);
      }
    }
  }

  return {
    dir: baseDir,
    scopeDir,
    scopeId: defaultScopeId,
    receiptsDir,
    effectsDir,
    nowIso,
    receiptPath,
    effectPath,
    authorize: authorizeRequest,
    async readRaw(operationId) {
      const record = await readJson(receiptPath(operationId));
      return record === null ? null : cloneJson(record);
    },
    async put(record) {
      if (!record || typeof record !== "object") throw new TypeError("receipt record must be an object");
      operationSegment(record.operationId);
      if (!STATUS_SET.has(record.status)) {
        throw new TypeError("invalid receipt status: " + String(record.status));
      }
      if (defaultScopeId !== null && defaultScopeId !== undefined && record.scopeId !== defaultScopeId) {
        throw new StorageError("INVALID_INPUT", "receipt scope does not match store scope", {
          expectedScope: defaultScopeId,
          got: record.scopeId ?? null,
        });
      }
      const stored = {
        ...cloneJson(record),
        updatedAt: record.updatedAt ?? nowIso(),
      };
      await writeJson(receiptPath(record.operationId), stored);
      return cloneJson(stored);
    },
    async get(operationId, access = {}) {
      const action = access?.action ?? "receipt.read";
      await authorizeRequest({
        ...(access && typeof access === "object" ? access : {}),
        action,
        operationId,
        scopeId: access?.scopeId ?? defaultScopeId,
      });
      return this.readRaw(operationId);
    },
    async list(access = {}) {
      await authorizeRequest({
        ...(access && typeof access === "object" ? access : {}),
        action: access?.action ?? "receipt.list",
        operationId: null,
        scopeId: access?.scopeId ?? defaultScopeId,
      });
      let names = [];
      try {
        names = await fsp.readdir(receiptsDir);
      } catch (error) {
        if (error?.code === "ENOENT") return [];
        throw error;
      }
      const rows = [];
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        const record = await readJson(path.join(receiptsDir, name));
        if (record !== null) rows.push(cloneJson(record));
      }
      rows.sort((a, b) => String(a.updatedAt ?? "").localeCompare(String(b.updatedAt ?? "")));
      return rows;
    },
    async readEffectRaw(operationId) {
      const record = await readJson(effectPath(operationId));
      return record === null ? null : cloneJson(record);
    },
    async putEffect(operationId, effect) {
      const stored = {
        ...cloneJson(effect ?? {}),
        operationId,
        updatedAt: effect?.updatedAt ?? nowIso(),
      };
      await writeJson(effectPath(operationId), stored);
      return cloneJson(stored);
    },
  };
}

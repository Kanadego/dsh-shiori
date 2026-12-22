// Shiori 0.7-03 · 会话级编辑基准（纯内存、可注入时钟）。
//
// 读取 / 注入 / 打开面板时记录“这次编辑依据的是哪一版正文”：
// - 绑定 actor + sessionId（+ scopeId）与目标（core / persona / topic:<key>）；
// - baseRevision 是当时可见的修订（service token 或裸 revision，缺卡/缺正文为 null）；
// - baseDigest 是当时正文（UTF-8 bytes）的 sha256；
// - capturedAt 是捕获时间；原文只留在追踪器内部供追加使用，不进入对外元数据。
//
// 写工具只能消费这里记录的最近可信读取基准；缺基准必须拒绝，绝不在写时读取最新版本盖章。
import { createHash } from "node:crypto";

export const BASELINE_REQUIRED = "BASELINE_REQUIRED";

export function digestText(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

/** 目标规范名：core / persona / topic:<key>。 */
export function targetFor(kind, key = null) {
  if (kind === "core") return "core";
  if (kind === "persona") return "persona";
  if (kind === "topic") {
    if (typeof key !== "string" || key.length === 0) {
      throw new TypeError("edit baseline topic target requires a non-empty key");
    }
    return "topic:" + key;
  }
  throw new TypeError("edit baseline target kind must be core, persona, or topic");
}

export function baselineRequiredError(message, details = {}) {
  const error = new Error(message);
  error.code = BASELINE_REQUIRED;
  error.details = details;
  return error;
}

function normalizeDescriptor({ kind, key = null, target = null } = {}) {
  let resolvedKind = kind ?? null;
  let resolvedKey = key ?? null;
  if (resolvedKind === null && typeof target === "string") {
    if (target === "core" || target === "persona") resolvedKind = target;
    else if (target.startsWith("topic:")) {
      resolvedKind = "topic";
      resolvedKey = target.slice("topic:".length);
    }
  }
  if (!["core", "persona", "topic"].includes(resolvedKind)) {
    throw new TypeError("edit baseline capture requires kind core/persona/topic or a valid target");
  }
  if (resolvedKind === "topic" && (typeof resolvedKey !== "string" || resolvedKey.length === 0)) {
    throw new TypeError("edit baseline topic capture requires a non-empty topic key");
  }
  return {
    kind: resolvedKind,
    key: resolvedKind === "topic" ? resolvedKey : null,
    target: targetFor(resolvedKind, resolvedKind === "topic" ? resolvedKey : null),
  };
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * @param {object} [options]
 * @param {() => Date|string|number} [options.now]
 * @param {number} [options.maxEntries] 最近基准上限（按会话×目标淘汰最旧）
 */
export function createEditBaselineTracker({ now = () => new Date(), maxEntries = 512 } = {}) {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 512;
  /** @type {Map<string, {meta: object, content: string}>} */
  const entries = new Map();

  function nowIso() {
    const value = now();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error("edit baseline clock must return a valid time");
    return date.toISOString();
  }

  function keyOf({ actor = null, sessionId = null, scopeId = null }, target) {
    if (typeof target !== "string" || target.length === 0) throw new TypeError("target is required");
    return JSON.stringify([actor ?? null, sessionId ?? null, scopeId ?? null, target]);
  }

  function capture({
    actor = null,
    sessionId = null,
    scopeId = null,
    kind,
    key = null,
    target = null,
    baseRevision = null,
    text,
    content,
    capturedAt,
    meta = null,
    dependencies = null,
  } = {}) {
    const descriptor = normalizeDescriptor({ kind, key, target });
    const body = typeof content === "string" ? content : (typeof text === "string" ? text : "");
    const entryKey = keyOf({ actor, sessionId, scopeId }, descriptor.target);
    const at = typeof capturedAt === "string" && capturedAt.length > 0 ? capturedAt : nowIso();
    const record = {
      actor: actor ?? null,
      sessionId: sessionId ?? null,
      scopeId: scopeId ?? null,
      target: descriptor.target,
      kind: descriptor.kind,
      key: descriptor.key,
      baseRevision: baseRevision ?? null,
      baseDigest: digestText(body),
      capturedAt: at,
      ...(meta && typeof meta === "object" && !Array.isArray(meta) ? { meta: cloneJson(meta) } : {}),
      ...(Array.isArray(dependencies) ? { dependencies: cloneJson(dependencies) } : {}),
    };
    entries.delete(entryKey);
    entries.set(entryKey, { meta: record, content: body });
    while (entries.size > limit) {
      const oldest = entries.keys().next().value;
      entries.delete(oldest);
    }
    return cloneJson(record);
  }

  function findEntry(query = {}) {
    const target = query.target ?? normalizeDescriptor({ kind: query.kind, key: query.key ?? null }).target;
    const key = keyOf({
      actor: query.actor ?? null,
      sessionId: query.sessionId ?? null,
      scopeId: query.scopeId ?? null,
    }, target);
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entries.set(key, entry); // LRU：命中的最近读取视为最新使用
    return entry;
  }

  function get(query = {}) {
    const entry = findEntry(query);
    return entry ? cloneJson(entry.meta) : null;
  }

  function getEntry(query = {}) {
    const entry = findEntry(query);
    return entry ? { meta: cloneJson(entry.meta), content: entry.content } : null;
  }

  function getContent(query = {}) {
    const entry = findEntry(query);
    return entry ? entry.content : null;
  }

  function clear(query = {}) {
    const target = query.target ?? normalizeDescriptor({ kind: query.kind, key: query.key ?? null }).target;
    const key = keyOf({
      actor: query.actor ?? null,
      sessionId: query.sessionId ?? null,
      scopeId: query.scopeId ?? null,
    }, target);
    return entries.delete(key);
  }

  function list() {
    return [...entries.values()].map((entry) => cloneJson(entry.meta));
  }

  return {
    capture,
    record: capture,
    get,
    getEntry,
    getContent,
    clear,
    list,
    targetFor,
    get size() { return entries.size; },
  };
}

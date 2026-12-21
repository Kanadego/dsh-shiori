// Shiori 0.7-02 (T04/T07/T08) · Antigravity 纯只读库读取器。
//
// 硬边界：
// - 全程零写盘、零写锁、零座位文件（不开第二写席位）、零指针回写、零资源初始化；
// - 不使用 shadow controller 触发 mkdir/groups.json/state/current.json 补账；
// - 所有路径经过 realpath 与 assertNoEscapeViaSymlink 校验，防符号链接/junction 逃逸；
// - Topic 的 visibility 只有 front-matter 明确标为 "public" 时才视为公开，其余一律 private。

import { promises as fsp } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

import { parseTopicFile } from "../storage/frontmatter.mjs";
import { decodeUtf8Strict, isCanonicalIso, readFileOrNull, sha256Buffer, stableStringify } from "../storage/fsutil.mjs";
import { invalidInput, invalidState, notFound, wrapIoError } from "../storage/errors.mjs";
import { listJournals } from "../storage/journal.mjs";
import { assertNoEscapeViaSymlink, groupsFilePath, joinUnder, validateKey } from "../storage/paths.mjs";
import { comparableRoot } from "../storage/path-canon.mjs";
import { parseGroupsFile } from "../core/groups.mjs";
import { buildIndexProjection } from "../core/index-projection.mjs";
import { DEFAULT_ARCHIVE_ORIGIN, DEFAULT_RETENTION, GLOBAL_SCOPE_ID, validateScopeId } from "../core/topics.mjs";
import { stateWeightOf } from "../service/index.mjs";
import { graphSummary, normalizeGraphRecords, projectGraph } from "../sparks/graph.mjs";

const HEX64 = /^[0-9a-f]{64}$/;

function sha256Text(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function validatePersonaKey(personaId) {
  if (personaId === null) return null;
  validateScopeId(personaId, "personaId");
  if (/[\\/:]/.test(personaId) || personaId.includes("..")) {
    throw invalidInput(`personaId must not contain path separators or "..": ${personaId}`, { personaId });
  }
  return personaId;
}

function topicVisibilityOf(meta) {
  return meta?.visibility === "public" ? "public" : "private";
}

function creationFieldsOf(meta) {
  return Object.fromEntries(["createdIn", "createdOn", "createdByHost"]
    .filter((key) => meta[key] !== undefined)
    .map((key) => [key, meta[key]]));
}

function tokenForReadOnly({ rootReal, activeScopeId, kind, key, sourceScope, sourceRevision, generation, issuedAt, projectionHash = null }) {
  const payload = Buffer.from(stableStringify({
    v: 1,
    rootId: sha256Text(rootReal),
    activeScopeId,
    kind,
    key: kind === "topic" ? key : null,
    sourceScope,
    sourceRevision,
    targetRevision: sourceScope === activeScopeId ? sourceRevision : null,
    generation,
    issuedAt,
    projectionHash,
    meta: null,
  }), "utf8").toString("base64url");
  return `shiori-r1.${payload}.${sha256Text(payload)}`;
}

async function resolveDataRootReal(dataRoot) {
  try {
    return await fsp.realpath(dataRoot);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw wrapIoError(`realpath ${dataRoot}`, error);
  }
}

async function readGenerationReadOnly(rootReal) {
  const raw = await readFileOrNull(joinUnder(rootReal, "state", "current.json"));
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw.toString("utf8"));
      if (Number.isInteger(parsed.generation) && parsed.generation >= 0) {
        return parsed.generation;
      }
    } catch {
      // 指针损坏时不回写，只读扫描 journal 推导
    }
  }
  const journals = await listJournals(rootReal);
  let max = 0;
  for (const journal of journals) {
    if (!journal.corrupted && journal.phase === "committed" && Number.isInteger(journal.generationAfter)) {
      max = Math.max(max, journal.generationAfter);
    }
  }
  return max;
}

async function readTopicsInScopeDir(rootReal, topicScopeId) {
  const dir = joinUnder(rootReal, "scopes", topicScopeId, "topics");
  try {
    await assertNoEscapeViaSymlink(rootReal, dir);
  } catch {
    return [];
  }
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw wrapIoError(`readdir ${dir}`, error);
  }
  const items = [];
  for (const name of names) {
    if (!name.endsWith(".md")) continue;
    const stem = name.slice(0, -3);
    let key;
    try {
      key = validateKey(stem);
    } catch {
      continue;
    }
    const file = path.join(dir, name);
    try {
      await assertNoEscapeViaSymlink(rootReal, file);
    } catch {
      continue;
    }
    const raw = await readFileOrNull(file);
    if (raw === null) continue;
    let parsed;
    try {
      parsed = parseTopicFile(raw);
    } catch {
      continue;
    }
    if (!parsed.hasFrontMatter) {
      throw invalidState(`topic 文件 "${name}"（${file}）缺少 front-matter，属非法数据`);
    }
    const { meta, body, group, pinned, retention, archiveOrigin } = parsed;
    if (meta.key !== key) continue;
    if (meta.scopeId !== topicScopeId) continue;
    if (meta.summary.length > 60) continue;
    if (meta.summary.includes("\n") || meta.summary.includes("\r")) continue;
    const archivedAt = isCanonicalIso(meta.archivedAt) ? meta.archivedAt : undefined;
    items.push({
      key,
      title: meta.title,
      summary: meta.summary,
      scopeId: topicScopeId,
      visibility: topicVisibilityOf(meta),
      revision: sha256Buffer(raw),
      updated: meta.updated,
      body,
      group,
      pinned,
      ...creationFieldsOf(meta),
      ...(meta.archiveRecord ? { archiveRecord: meta.archiveRecord } : {}),
      ...(meta.groupLocked === "true" ? { groupLocked: true } : {}),
      ...(meta.indexVisibility ? { indexVisibility: meta.indexVisibility } : {}),
      retention: retention ?? DEFAULT_RETENTION,
      archiveOrigin: archiveOrigin ?? DEFAULT_ARCHIVE_ORIGIN,
      ...(archivedAt ? { archivedAt } : {}),
      archived: typeof archivedAt === "string",
    });
  }
  return items;
}

async function listKnownScopes(rootReal) {
  const scopesDir = joinUnder(rootReal, "scopes");
  try {
    await assertNoEscapeViaSymlink(rootReal, scopesDir);
  } catch {
    return [];
  }
  let entries;
  try {
    entries = await fsp.readdir(scopesDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw wrapIoError(`readdir ${scopesDir}`, error);
  }
  const scopes = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      validateScopeId(entry.name, "scopeDir");
      scopes.push(entry.name);
    } catch {
      // 忽略非法目录名
    }
  }
  scopes.sort((a, b) => (a === GLOBAL_SCOPE_ID ? -1 : b === GLOBAL_SCOPE_ID ? 1 : a < b ? -1 : a > b ? 1 : 0));
  return scopes;
}

async function readGroupsReadOnly(rootReal, scopeId) {
  const file = groupsFilePath(rootReal, scopeId);
  try {
    await assertNoEscapeViaSymlink(rootReal, file);
  } catch {
    return { revision: null, groups: [] };
  }
  const raw = await readFileOrNull(file);
  if (raw === null) return { revision: null, groups: [] };
  const data = parseGroupsFile(raw, `groups.json(${scopeId})`);
  return { revision: sha256Buffer(raw), groups: data.groups };
}

async function readSparksDbReadOnly(rootReal, scopeId) {
  const file = joinUnder(rootReal, "sparks", "scopes", scopeId, "sparks.json");
  try {
    await assertNoEscapeViaSymlink(rootReal, file);
  } catch {
    return null;
  }
  const raw = await readFileOrNull(file);
  if (raw === null) return null;
  const text = decodeUtf8Strict(raw, `sparks.json(${scopeId})`);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw invalidState(`sparks.json(${scopeId}) is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || parsed.kind !== "shiori-sparks-scope" || parsed.scopeId !== scopeId) {
    throw invalidState(`sparks.json(${scopeId}) has unexpected shape or mismatched scopeId`);
  }
  return parsed;
}

/**
 * 创建 Antigravity 纯只读数据读取器。
 * @param {object} opts
 * @param {string} opts.dataRoot Shiori 共享数据根（绝对路径）
 * @param {() => Date} [opts.now] 时钟注入
 */
export function createAntigravityReader({ dataRoot, now = () => new Date() } = {}) {
  if (typeof dataRoot !== "string" || dataRoot.length === 0 || !path.isAbsolute(dataRoot)) {
    throw invalidInput("createAntigravityReader requires an absolute dataRoot path", { dataRoot });
  }
  const nowIso = () => now().toISOString();

  async function inspectMeta() {
    const rootReal = await resolveDataRootReal(dataRoot);
    if (rootReal === null) {
      return { exists: false, rootReal: null, libraryId: null, generation: 0 };
    }
    const generation = await readGenerationReadOnly(rootReal);
    return {
      exists: true,
      rootReal,
      libraryId: sha256Text(comparableRoot(rootReal)),
      generation,
    };
  }

  async function readPersona(personaId) {
    const validId = validatePersonaKey(personaId);
    if (validId === null) {
      return { exists: false, persona: null, text: null, revision: null };
    }
    const rootReal = await resolveDataRootReal(dataRoot);
    if (rootReal === null) {
      return { exists: false, persona: validId, text: null, revision: null };
    }
    const cardFile = joinUnder(rootReal, "persona", `${validId}.md`);
    await assertNoEscapeViaSymlink(rootReal, cardFile);
    const bytes = await readFileOrNull(cardFile);
    if (bytes === null) {
      return { exists: false, persona: validId, text: null, revision: null };
    }
    const text = decodeUtf8Strict(bytes, `persona/${validId}.md`);
    if (!text.isWellFormed() || text.length === 0) {
      const lastValidFile = joinUnder(rootReal, "persona", ".state", `${validId}.lastvalid.json`);
      await assertNoEscapeViaSymlink(rootReal, lastValidFile);
      const snapBytes = await readFileOrNull(lastValidFile);
      if (snapBytes !== null) {
        try {
          const snap = JSON.parse(decodeUtf8Strict(snapBytes, `${validId}.lastvalid.json`));
          if (typeof snap?.text === "string" && typeof snap?.hash === "string" && HEX64.test(snap.hash)
            && sha256Text(snap.text) === snap.hash) {
            return { exists: true, persona: validId, text: snap.text, revision: snap.hash, stale: true };
          }
        } catch {
          // 忽略损坏快照，继续报 INVALID_STATE
        }
      }
      throw invalidState(`persona file for "${validId}" is invalid or empty`);
    }
    return {
      exists: true,
      persona: validId,
      text,
      revision: sha256Buffer(bytes),
    };
  }

  async function collectTopics(scopeId, { publicOnly = false } = {}) {
    const rootReal = await resolveDataRootReal(dataRoot);
    if (rootReal === null) return { rootReal: null, topics: [] };

    if (publicOnly) {
      const scopes = await listKnownScopes(rootReal);
      const ordered = scopeId && scopes.includes(scopeId)
        ? [scopeId, ...scopes.filter((s) => s !== scopeId)]
        : scopes;
      const byKey = new Map();
      // global 或指定 scope 优先级：先遍历其它，后遍历 global 与 scopeId 以确保覆盖顺序
      const fillOrder = ordered.filter((s) => s !== GLOBAL_SCOPE_ID && s !== scopeId);
      if (ordered.includes(GLOBAL_SCOPE_ID)) fillOrder.push(GLOBAL_SCOPE_ID);
      if (scopeId && scopeId !== GLOBAL_SCOPE_ID && ordered.includes(scopeId)) fillOrder.push(scopeId);
      for (const s of fillOrder) {
        const items = await readTopicsInScopeDir(rootReal, s);
        for (const item of items) {
          if (item.visibility === "public") {
            byKey.set(item.key, item);
          }
        }
      }
      const topics = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return { rootReal, topics };
    }

    validateScopeId(scopeId, "scopeId");
    const scopesToList = scopeId === GLOBAL_SCOPE_ID ? [GLOBAL_SCOPE_ID] : [GLOBAL_SCOPE_ID, scopeId];
    const byKey = new Map();
    for (const s of scopesToList) {
      const items = await readTopicsInScopeDir(rootReal, s);
      for (const item of items) {
        byKey.set(item.key, item);
      }
    }
    const topics = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return { rootReal, topics };
  }

  async function readCoreView(scopeId) {
    validateScopeId(scopeId, "scopeId");
    const rootReal = await resolveDataRootReal(dataRoot);
    if (rootReal === null) {
      return {
        exists: false,
        text: "",
        body: "",
        revision: null,
        scopeId,
        sourceScope: scopeId,
        generation: 0,
        groups: [],
        indexDiagnostics: [],
      };
    }

    const activeCoreFile = joinUnder(rootReal, "scopes", scopeId, "core.md");
    await assertNoEscapeViaSymlink(rootReal, activeCoreFile);
    const activeBytes = await readFileOrNull(activeCoreFile);
    let core;
    if (activeBytes !== null) {
      core = {
        exists: true,
        text: decodeUtf8Strict(activeBytes, `core.md(${scopeId})`),
        revision: sha256Buffer(activeBytes),
        scopeId,
      };
    } else if (scopeId !== GLOBAL_SCOPE_ID) {
      const globalCoreFile = joinUnder(rootReal, "scopes", GLOBAL_SCOPE_ID, "core.md");
      await assertNoEscapeViaSymlink(rootReal, globalCoreFile);
      const globalBytes = await readFileOrNull(globalCoreFile);
      core = globalBytes !== null
        ? {
            exists: true,
            text: decodeUtf8Strict(globalBytes, "core.md(global)"),
            revision: sha256Buffer(globalBytes),
            scopeId: GLOBAL_SCOPE_ID,
          }
        : { exists: false, text: "", revision: null, scopeId };
    } else {
      core = { exists: false, text: "", revision: null, scopeId: GLOBAL_SCOPE_ID };
    }

    const { topics } = await collectTopics(scopeId, { publicOnly: false });
    const { groups } = await readGroupsReadOnly(rootReal, scopeId);
    const projection = buildIndexProjection({ activeScopeId: scopeId, coreText: core.text, topics, groups });
    const generation = await readGenerationReadOnly(rootReal);
    const revision = tokenForReadOnly({
      rootReal,
      activeScopeId: scopeId,
      kind: "core",
      key: null,
      sourceScope: core.scopeId,
      sourceRevision: core.revision,
      generation,
      issuedAt: nowIso(),
      projectionHash: sha256Text(projection.text),
    });

    return {
      exists: core.exists || projection.text.length > 0,
      text: projection.text,
      body: core.text,
      revision,
      scopeId,
      sourceScope: core.scopeId,
      generation,
      groups,
      indexDiagnostics: projection.diagnostics,
    };
  }

  async function readGroups(scopeId) {
    validateScopeId(scopeId, "scopeId");
    const rootReal = await resolveDataRootReal(dataRoot);
    if (rootReal === null) return { revision: null, groups: [] };
    return readGroupsReadOnly(rootReal, scopeId);
  }

  async function readTopic(scopeId, key, { publicOnly = false } = {}) {
    validateKey(key);
    if (!publicOnly) validateScopeId(scopeId, "scopeId");
    const { topics } = await collectTopics(scopeId, { publicOnly });
    const found = topics.find((t) => t.key === key) ?? null;
    if (found === null) {
      throw notFound(`topic "${key}" not found`, { key });
    }
    return found;
  }

  async function listTopics(scopeId, { publicOnly = false } = {}) {
    if (!publicOnly) validateScopeId(scopeId, "scopeId");
    const { topics } = await collectTopics(scopeId, { publicOnly });
    return topics;
  }

  async function searchTopics(scopeId, query, { limit = 5, publicOnly = false, includeArchived = false } = {}) {
    if (typeof query !== "string" || !query.isWellFormed()) {
      throw invalidInput("query must be lossless UTF-8 text", {});
    }
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      throw invalidInput("query must not be empty", {});
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw invalidInput("`limit` must be an integer between 1 and 100", { limit });
    }
    if (!publicOnly) validateScopeId(scopeId, "scopeId");

    const { rootReal, topics } = await collectTopics(scopeId, { publicOnly });
    const active = [];
    const archivedPairs = [];
    for (const t of topics) {
      const haystack = `${t.key} ${t.title} ${t.summary} ${t.body}`.toLowerCase();
      const score = words.filter((w) => haystack.includes(w)).length;
      if (score === 0) continue;
      if (t.archived) {
        archivedPairs.push({
          entry: {
            key: t.key,
            title: t.title,
            summary: t.summary,
            scopeId: t.scopeId,
            score,
            state: "archived",
            visibility: t.visibility,
          },
          finalScore: score * stateWeightOf(t),
        });
      } else {
        active.push({
          key: t.key,
          title: t.title,
          summary: t.summary,
          scopeId: t.scopeId,
          score,
          state: "active",
          visibility: t.visibility,
        });
      }
    }
    active.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    archivedPairs.sort((a, b) => b.finalScore - a.finalScore
      || (a.entry.key < b.entry.key ? -1 : a.entry.key > b.entry.key ? 1 : 0));

    let matches = [...active, ...archivedPairs.map((p) => p.entry)].slice(0, limit);

    // 只有私有授权主体才允许搜索归档 Spark 冷卡；子代理/公开模式绝不触碰 Spark。
    if (!publicOnly && includeArchived && rootReal !== null) {
      const db = await readSparksDbReadOnly(rootReal, scopeId);
      const cards = db?.cards && typeof db.cards === "object" ? Object.values(db.cards) : [];
      const needle = query.trim().toLowerCase();
      const coldHits = [];
      for (const card of cards) {
        if (!card || card.scopeId !== scopeId || card.state !== "archived") continue;
        const fields = [card.title, card.summary, card.content, ...(Array.isArray(card.triggers) ? card.triggers : []), ...(Array.isArray(card.entities) ? card.entities : [])];
        const hit = fields.some((val) => typeof val === "string" && val.toLowerCase().includes(needle));
        if (!hit) continue;
        coldHits.push({
          key: card.id,
          title: card.title ?? null,
          summary: card.summary ?? null,
          scopeId: card.scopeId,
          score: null,
          scoreKind: "spark-cold",
          state: "archived",
        });
      }
      coldHits.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      matches = [...matches, ...coldHits].slice(0, limit);
    }

    return matches;
  }

  async function readSpark(scopeId, id) {
    validateScopeId(scopeId, "scopeId");
    if (typeof id !== "string" || id.length === 0) {
      throw invalidInput("spark `id` must be a non-empty string", { id });
    }
    const rootReal = await resolveDataRootReal(dataRoot);
    if (rootReal === null) {
      throw notFound(`spark "${id}" not found`, { id });
    }
    const db = await readSparksDbReadOnly(rootReal, scopeId);
    const card = db?.cards && Object.hasOwn(db.cards, id) ? db.cards[id] : null;
    if (!card || card.scopeId !== scopeId) {
      throw notFound(`spark "${id}" not found`, { id });
    }
    return structuredClone(card);
  }

  async function listActiveSparks(scopeId) {
    validateScopeId(scopeId, "scopeId");
    const rootReal = await resolveDataRootReal(dataRoot);
    if (rootReal === null) return [];
    const db = await readSparksDbReadOnly(rootReal, scopeId);
    const cards = db?.cards && typeof db.cards === "object" ? Object.values(db.cards) : [];
    return cards
      .filter((c) => c && c.scopeId === scopeId && c.state === "active")
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((c) => structuredClone(c));
  }

  async function readSparkGraphSummary(scopeId) {
    validateScopeId(scopeId, "scopeId");
    const active = await listActiveSparks(scopeId);
    const records = normalizeGraphRecords(active);
    const projection = projectGraph({ scopeId, records });
    const summary = graphSummary(projection);
    return {
      ok: true,
      tool: "spark_graph",
      scope: scopeId,
      handle: summary.handle,
      summary: {
        nodes: summary.nodes,
        edges: summary.edges,
        vitality: summary.vitality,
        droppedRecords: summary.droppedRecords,
        droppedEdges: summary.droppedEdges,
      },
      hint: summary.hint,
    };
  }

  return Object.freeze({
    dataRoot,
    inspectMeta,
    readPersona,
    readCoreView,
    readGroups,
    readTopic,
    listTopics,
    searchTopics,
    readSpark,
    listActiveSparks,
    readSparkGraphSummary,
  });
}

// Shiori 0.7-04 · 最终可见文本刷新判定与候选隔离
//
// 职责：
//   1. 把「常驻投影」规范化为最终注入宿主的可见文本（persona + core；core 已是
//      由 service 渲染出的最终 L1，含派生目录正文），对其算规范 SHA-256 摘要。
//      只有最终可见文本真的变了，才应该重建/刷新常驻投影。
//   2. 普通 Topic 正文变化、折叠分组内隐藏成员变化等若不改变最终可见文本，
//      摘要不变 -> 不刷新。目录行、成员计数、折叠/展开若改变了最终文本 -> 刷新。
//   3. 候选（冲突候选正文/摘要/询问提示）永远不是常驻投影的输入；同时提供
//      显式守卫 assertNoCandidateInPrompt，绝不把候选内容混进 SECTION_PERSONA /
//      SECTION_CORE。
//
// 设计口径：
// - 汇总摘要只由 {persona, core} 两个最终可见 section 文本决定（core 内含最终
//   可见目录文本），与输入分解方式无关：同样的最终文本经由结构化 topics/groups
//   渲染或直接给出最终文本，得到的摘要必须一致。
// - 本模块纯函数无 IO，除 createVisibleRefreshTracker 的显式状态外不保留可变状态。

import { createHash } from "node:crypto";
import { buildIndexProjection } from "../core/index-projection.mjs";
import { INVALID_INPUT, codedError } from "./errors.mjs";

export const VISIBLE_DIGEST_VERSION = 1;
export const VISIBLE_SECTION_KEYS = Object.freeze(["persona", "core"]);

// 候选对象里可能承载「候选正文 / 候选摘要 / 候选询问提示」的字段名（缺省全收，
// 仅跳过下列纯元数据字段）。守卫按值扫描：任何非元数据字符串出现在常驻文本里
// 都视为泄漏（已存在于基线的合法可见文本可用 baseline 豁免）。
const CANDIDATE_METADATA_FIELDS = new Set([
  "candidateId", "id", "kind", "target", "key", "status", "state",
  "code", "type", "rel", "operationId", "actor", "createdAt", "updatedAt",
  "resolvedAt", "baseRevision", "currentRevision", "revision", "scopeId",
  "frozen", "resolved", "unfrozen", "visibility", "baseRevisionId",
  "currentRevisionId", "source", "origin",
]);

// reason 可能是自由文本（候选询问说明等），绝不能整个字段跳过；只豁免冲突合并/
// 候选状态机使用的已知机器枚举码。
const CANDIDATE_MACHINE_REASON_CODES = new Set([
  "missing-base", "group-conflict", "invalid-append", "persona-concurrent",
  "overlap", "ambiguous-alignment", "changed-current", "changed-dispute",
  "budget-exceeded", "unchanged", "merged", "fast-forward", "conflict",
  "deferred", "resolved", "stale", "accepted", "pending", "rejected", "open",
]);

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function assertString(value, label) {
  if (typeof value !== "string") {
    throw INVALID_INPUT(`${label} must be a string, got ${value === null ? "null" : typeof value}`, {
      field: label,
      received: value === null ? "null" : typeof value,
    });
  }
  return value;
}

function sectionTextOf(value, label) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && typeof value.text === "string") return value.text;
  throw INVALID_INPUT(`${label} must be a string or { text: string }`, {
    field: label,
    received: typeof value,
  });
}

function putSection(target, name, value) {
  const text = sectionTextOf(value, `section ${String(name)}`);
  if (name === "shiori:persona" || name === "persona") {
    target.persona = text;
    return true;
  }
  if (name === "shiori:core" || name === "core") {
    target.core = text;
    return true;
  }
  // 其它 section 不是常驻 L0/L1（如 Spark），不计入常驻可见文本摘要。
  return false;
}

function sectionsFromEntries(entries) {
  const out = { persona: "", core: "" };
  let sawAny = false;
  if (entries instanceof Map) {
    for (const [name, value] of entries) {
      if (putSection(out, name, value)) sawAny = true;
    }
    return sawAny ? out : null;
  }
  if (Array.isArray(entries)) {
    for (const item of entries) {
      if (Array.isArray(item) && item.length >= 2) {
        if (putSection(out, item[0], item[1])) sawAny = true;
      } else if (item && typeof item === "object" && typeof item.name === "string") {
        if (putSection(out, item.name, item.text)) sawAny = true;
      }
    }
    return sawAny ? out : null;
  }
  if (entries && typeof entries === "object") {
    for (const [name, value] of Object.entries(entries)) {
      if (putSection(out, name, value)) sawAny = true;
    }
    return sawAny ? out : null;
  }
  return null;
}

/**
 * 把多种调用形态规范化为最终可见的常驻 section 文本 { persona, core }。
 * 接受的输入：
 * - string：视作最终 L1/core 可见文本；
 * - { text }：renderL1 / readCoreView 的最终 L1；
 * - { readableEntries: Map|Array<[name,text]>|Array<{name,text}>|Record }：冻结视图；
 * - { persona|personaText, core|coreView }：最终 section 文本（或 {text}）；
 * - { personaText, coreText, topics?, groups?, activeScopeId? }：结构化投影输入；
 *   只要带 topics/groups 就按 buildIndexProjection 渲染最终 L1；
 * - { coreText, indexText|directoryText }：手工给出正文与目录文本（按 renderL1 规则拼接）。
 */
export function canonicalizeVisibleProjection(input) {
  if (input === undefined || input === null) {
    return Object.freeze({ persona: "", core: "" });
  }
  if (typeof input === "string") {
    return Object.freeze({ persona: "", core: input });
  }
  if (typeof input !== "object") {
    throw INVALID_INPUT("visible projection must be a string or object", { received: typeof input });
  }

  for (const field of ["readableEntries", "entries", "sections"]) {
    if (input[field] !== undefined) {
      const fromEntries = sectionsFromEntries(input[field]);
      if (fromEntries !== null) {
        const merged = { ...fromEntries };
        // 同对象的显式 persona/personaText 优先，不得因为同时给了 entries 就被静默丢弃。
        if (input.persona !== undefined) merged.persona = sectionTextOf(input.persona, "persona");
        else if (input.personaText !== undefined) merged.persona = sectionTextOf(input.personaText, "personaText");
        return Object.freeze(merged);
      }
    }
  }

  let persona = "";
  if (input.persona !== undefined) persona = sectionTextOf(input.persona, "persona");
  else if (input.personaText !== undefined) persona = sectionTextOf(input.personaText, "personaText");

  const hasStructuredTopics = Array.isArray(input.topics) || Array.isArray(input.groups);
  let core = null;

  if (input.projection !== undefined && input.projection !== null) {
    core = sectionTextOf(input.projection, "projection");
  } else if (input.coreView !== undefined) {
    core = sectionTextOf(input.coreView, "coreView");
  } else if (input.core !== undefined) {
    core = sectionTextOf(input.core, "core");
  } else if (hasStructuredTopics || input.projectionInput !== undefined) {
    const source = input.projectionInput && typeof input.projectionInput === "object"
      ? input.projectionInput
      : input;
    const coreBody = source.coreText === undefined
      ? (source.coreBody === undefined ? "" : assertString(source.coreBody, "coreBody"))
      : assertString(source.coreText, "coreText");
    core = buildIndexProjection({
      coreText: coreBody,
      topics: Array.isArray(source.topics) ? source.topics : [],
      groups: Array.isArray(source.groups) ? source.groups : [],
      activeScopeId: source.activeScopeId,
    }).text;
  } else if (input.indexText !== undefined || input.directoryText !== undefined) {
    const body = input.coreText !== undefined
      ? assertString(input.coreText, "coreText")
      : (input.coreBody !== undefined ? assertString(input.coreBody, "coreBody") : "");
    const directory = input.indexText !== undefined
      ? assertString(input.indexText, "indexText")
      : assertString(input.directoryText, "directoryText");
    core = body.length > 0 && directory.length > 0
      ? `${body}\n\n${directory}`
      : (directory.length > 0 ? directory : body);
  } else if (input.coreText !== undefined) {
    core = assertString(input.coreText, "coreText");
  } else if (input.coreBody !== undefined) {
    core = assertString(input.coreBody, "coreBody");
  } else if (typeof input.text === "string") {
    core = input.text;
  } else {
    core = "";
  }

  return Object.freeze({ persona, core });
}

function snapshotOf(input) {
  const canonical = canonicalizeVisibleProjection(input);
  const digest = sha256Hex(JSON.stringify({
    version: VISIBLE_DIGEST_VERSION,
    persona: canonical.persona,
    core: canonical.core,
  }));
  return {
    canonical,
    digest,
    sectionDigests: {
      persona: sha256Hex(JSON.stringify({ version: VISIBLE_DIGEST_VERSION, section: "persona", text: canonical.persona })),
      core: sha256Hex(JSON.stringify({ version: VISIBLE_DIGEST_VERSION, section: "core", text: canonical.core })),
    },
  };
}

function asDigestDescriptor(value) {
  if (typeof value === "string" && /^[0-9a-f]{64}$/.test(value)) return { digest: value };
  const descriptorShape = value && typeof value === "object"
    && !Array.isArray(value)
    && Object.prototype.hasOwnProperty.call(value, "digest")
    && value.persona === undefined && value.core === undefined
    && value.coreText === undefined && value.coreView === undefined && value.text === undefined
    && value.readableEntries === undefined && value.entries === undefined && value.sections === undefined
    && value.topics === undefined && value.groups === undefined;
  if (!descriptorShape) return null;
  if (typeof value.digest !== "string" || !/^[0-9a-f]{64}$/.test(value.digest)) {
    throw INVALID_INPUT("digest descriptor must be a 64-character lowercase hex SHA-256 digest", {
      field: "digest",
      received: typeof value.digest === "string" ? "invalid-format" : typeof value.digest,
    });
  }
  return { digest: value.digest };
}

function sideOf(value) {
  if (value === undefined || value === null) return null;
  const descriptor = asDigestDescriptor(value);
  if (descriptor !== null) return { digest: descriptor.digest, sectionDigests: null };
  return snapshotOf(value);
}

/**
 * 对常驻投影（persona + 最终 core/L1 可见文本，含最终可见目录文本）算规范 SHA-256。
 * @returns {string} 64 位小写 hex
 */
export function digestVisibleProjection(input) {
  return snapshotOf(input).digest;
}

function compareSnapshots(prev, next) {
  if (prev === null || prev === undefined) {
    return {
      shouldRefresh: true,
      reason: "initial-snapshot",
      prevDigest: null,
      nextDigest: next.digest,
      changedSections: [...VISIBLE_SECTION_KEYS],
    };
  }
  const prevDigest = prev.digest;
  const nextDigest = next.digest;
  if (prevDigest === nextDigest) {
    return {
      shouldRefresh: false,
      reason: "visible-text-unchanged",
      prevDigest,
      nextDigest,
      changedSections: [],
    };
  }
  let changedSections;
  if (prev.sectionDigests && next.sectionDigests) {
    changedSections = VISIBLE_SECTION_KEYS.filter(
      (key) => prev.sectionDigests[key] !== next.sectionDigests[key],
    );
  } else {
    changedSections = [...VISIBLE_SECTION_KEYS];
  }
  return {
    shouldRefresh: true,
    reason: "visible-text-changed",
    prevDigest,
    nextDigest,
    changedSections,
  };
}

/**
 * 判定从 prev 到 next 是否需要刷新常驻投影：严格按最终可见文本是否变化。
 * prev 可为投影输入、64 位 digest 字符串或 { digest }；next 为投影输入。
 * 也支持 evaluateVisibleRefresh({ previous|prev, next })。
 * @returns {{shouldRefresh:boolean, reason:string, prevDigest:string|null, nextDigest:string, changedSections:string[]}}
 */
export function evaluateVisibleRefresh(prev, next, options = undefined) {
  if (next === undefined && prev && typeof prev === "object" && !Array.isArray(prev)
    && (Object.prototype.hasOwnProperty.call(prev, "previous") || Object.prototype.hasOwnProperty.call(prev, "prev"))
    && Object.prototype.hasOwnProperty.call(prev, "next")) {
    return compareSnapshots(sideOf(prev.previous ?? prev.prev), snapshotOf(prev.next));
  }
  void options;
  return compareSnapshots(sideOf(prev), snapshotOf(next));
}

/**
 * 有状态可见文本刷新追踪器：记录最近一次已提交的常驻可见摘要、逐 section 摘要
 * 与跳过/实际刷新诊断计数。observe() 在可见文本未变时返回 shouldRefresh=false
 * 且不更新基线；只在真正变化（或首次建立基线）时提交新基线。
 */
export function createVisibleRefreshTracker(initial = undefined) {
  let seed = initial;
  if (seed && typeof seed === "object" && !Array.isArray(seed)
    && Object.keys(seed).every((key) => key === "initial" || key === "now")
    && Object.prototype.hasOwnProperty.call(seed, "initial")) {
    seed = seed.initial;
  }
  let baseline = seed === undefined || seed === null ? null : snapshotOf(seed);
  const counters = { evaluations: 0, skippedNoopRefreshes: 0, actualRefreshes: 0 };

  function evaluate(next) {
    counters.evaluations += 1;
    return compareSnapshots(baseline, snapshotOf(next));
  }

  function observe(next) {
    counters.evaluations += 1;
    const nextSnap = snapshotOf(next);
    const result = compareSnapshots(baseline, nextSnap);
    if (result.shouldRefresh) {
      baseline = nextSnap;
      counters.actualRefreshes += 1;
    } else {
      counters.skippedNoopRefreshes += 1;
    }
    return {
      ...result,
      committed: result.shouldRefresh,
      visibleDigest: baseline === null ? null : baseline.digest,
    };
  }

  function reset(next = undefined) {
    baseline = next === undefined || next === null ? null : snapshotOf(next);
    counters.evaluations = 0;
    counters.skippedNoopRefreshes = 0;
    counters.actualRefreshes = 0;
    return baseline === null ? null : baseline.digest;
  }

  function setBaseline(next) {
    baseline = snapshotOf(next);
    return baseline.digest;
  }

  return Object.freeze({
    evaluate,
    check: evaluate,
    observe,
    record: observe,
    reset,
    seed: setBaseline,
    setBaseline,
    digest: () => (baseline === null ? null : baseline.digest),
    getDigest: () => (baseline === null ? null : baseline.digest),
    current: () => (baseline === null ? null : Object.freeze({ ...baseline.sectionDigests })),
    diagnostics: () => Object.freeze({
      visibleDigest: baseline === null ? null : baseline.digest,
      evaluations: counters.evaluations,
      skippedNoopRefreshes: counters.skippedNoopRefreshes,
      actualRefreshes: counters.actualRefreshes,
    }),
  });
}

function collectCandidateStrings(value, out, fieldPath, seenObjects) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 0) out.push({ field: fieldPath, text: trimmed });
    return;
  }
  if (value === null || value === undefined || typeof value !== "object") return;
  if (seenObjects.has(value)) return;
  seenObjects.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectCandidateStrings(item, out, fieldPath, seenObjects);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (CANDIDATE_METADATA_FIELDS.has(key)) continue;
    if (key === "reason" && typeof child === "string" && CANDIDATE_MACHINE_REASON_CODES.has(child.trim())) continue;
    const childPath = fieldPath.length > 0 ? `${fieldPath}.${key}` : key;
    collectCandidateStrings(child, out, childPath, seenObjects);
  }
}

/**
 * 提取候选对象中不得进入常驻提示词的文本（正文/提议/摘要/询问提示/差异片段等）。
 * @returns {Array<{field:string, text:string}>}
 */
export function collectCandidateForbiddenTexts(candidates) {
  const out = [];
  if (candidates === null || candidates === undefined) return out;
  const list = Array.isArray(candidates) ? candidates : [candidates];
  const seenObjects = new Set();
  for (const candidate of list) collectCandidateStrings(candidate, out, "", seenObjects);
  const dedup = new Map();
  for (const entry of out) {
    if (entry.text.length < 2) continue;
    if (!dedup.has(entry.text)) dedup.set(entry.text, entry.field);
  }
  return [...dedup.entries()].map(([text, field]) => ({ field, text }));
}

/**
 * 查找候选内容泄漏：返回 [{ section, field }]（不回显候选正文）。
 */
export function findCandidateLeaks(prompt, candidates = [], options = {}) {
  const canonical = canonicalizeVisibleProjection(prompt);
  const forbidden = collectCandidateForbiddenTexts(candidates);
  if (forbidden.length === 0) return [];
  let baselineCanonical = null;
  if (options.baseline !== undefined && options.baseline !== null) {
    baselineCanonical = canonicalizeVisibleProjection(options.baseline);
  }
  const ignore = Array.isArray(options.ignore) ? options.ignore : [];
  const minLength = Number.isInteger(options.minLength) && options.minLength >= 0
    ? options.minLength
    : 2;
  const leaks = [];
  for (const section of VISIBLE_SECTION_KEYS) {
    const text = canonical[section];
    if (text.length === 0) continue;
    for (const entry of forbidden) {
      if (entry.text.length < minLength) continue;
      if (baselineCanonical !== null && baselineCanonical[section].includes(entry.text)) continue;
      if (ignore.some((allowed) => typeof allowed === "string" && allowed.length > 0
        && entry.text === allowed)) continue;
      if (text.includes(entry.text)) leaks.push({ section, field: entry.field });
    }
  }
  return leaks;
}

/**
 * 显式守卫：常驻 persona/core 文本中绝不能出现候选正文/摘要/询问提示。
 * options.baseline 给出修改前已合法的常驻可见文本，已在其内的字符串（如未变的
 * 现行摘要）不算泄漏。通过返回 true；发现泄漏抛结构化错误（不回显候选内容）。
 */
export function assertNoCandidateInPrompt(prompt, candidates = [], options = {}) {
  const leaks = findCandidateLeaks(prompt, candidates, options);
  if (leaks.length > 0) {
    throw codedError(
      "INVALID_STATE",
      `candidate content leaked into resident prompt (section=${leaks[0].section}, field=${leaks[0].field})`,
      { reason: "candidate-in-resident-prompt", section: leaks[0].section, fields: leaks.map((leak) => leak.field) },
    );
  }
  return true;
}

export const assertResidentPromptClean = assertNoCandidateInPrompt;

/**
 * 投影隔离入口：只从常驻 persona/core 最终文本重建可见投影，并断言候选内容
 * 未混入常驻提示词。返回冻结的 { persona, core }。
 */
export function projectResidentPrompt(input, candidates = [], options = {}) {
  const canonical = canonicalizeVisibleProjection(input);
  assertNoCandidateInPrompt(canonical, candidates, options);
  return canonical;
}

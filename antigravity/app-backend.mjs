// Shiori 0.7 · Antigravity MCP App 面板后端服务（零 DSH 独立运行 + 双宿主互通）。
//
// 职责：
// - 提供 panel.html 通过 shiori_app_rpc 调用的全部管理动作；
// - 复用 0.7 既有存储、版本守卫、短事务协调器、冲突库、绑定授权、闪回库与时间线实现；
// - 只读动作（getSnapshot）零写盘，未初始化或 0.6 旧库状态下均正常返回结构化快照；
// - 写动作全部经过 0.7 版本守卫与短事务锁，变更配置或初始化后热重载实时 MCP adapter。

import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { promises as fsp } from "node:fs";
import path from "node:path";

import {
  sparkBudgetSettings,
  readAntigravityConfig,
  resolveConfigPath,
  resolveHostModule,
  resolveRuntimeSettings,
  resolveSuggestedDataRoot,
} from "./hook.mjs";

const WRITE_ON = new Set(["controlled", "dual", "write", "enabled", "on", "true", "1"]);
const TOOL_MODES = new Set(["full", "standard", "lite"]);
const PANEL_RESOLUTIONS = new Set(["keep-current", "accept-proposed", "reject-both", "manual-merge", "manual", "defer"]);
const SHARING_ACTIONS = new Set(["toggle-grant", "set-workspace-default", "remove-workspace-default", "set-global-default"]);
const HEX64 = /^[0-9a-f]{64}$/;
const SERVICE_TOKEN_RE = /^shiori-r1\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/;
const MAX_PERSONA_HARD_LIMIT = 60000;

function resolveEffectivePersonaCap(settings, defaultMaxChars) {
  const configured = settings?.personaMaxChars;
  if (Number.isInteger(configured) && configured >= 1 && configured <= MAX_PERSONA_HARD_LIMIT) {
    return configured;
  }
  return defaultMaxChars;
}

function resolveStrictExpectedRevision(rawExpected, { allowServiceToken = false, extractRawHex = false } = {}) {
  if (rawExpected === undefined) {
    throw makeAppError("INVALID_INPUT", "缺少 expectedRevision，请刷新页面获取最新修订号后再保存。");
  }
  if (rawExpected === null) return null;
  if (typeof rawExpected !== "string") {
    throw makeAppError("INVALID_INPUT", "expectedRevision 格式无效，请刷新页面获取最新修订号后再保存。");
  }
  if (HEX64.test(rawExpected)) return rawExpected;
  if (allowServiceToken && SERVICE_TOKEN_RE.test(rawExpected)) {
    if (!extractRawHex) return rawExpected;
    const extracted = extractComparableRevision(rawExpected);
    if (extracted === null || (typeof extracted === "string" && HEX64.test(extracted))) {
      return extracted;
    }
  }
  throw makeAppError("INVALID_INPUT", "expectedRevision 格式无效，请刷新页面获取最新修订号后再保存。");
}

function makeAppError(code, message, details) {
  const error = new Error(message);
  error.name = "ShioriAppError";
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function nextOpId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

function formatTimelineTime(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function mapTimelineKind(action) {
  switch (action) {
    case "core.write": return "核心写入";
    case "topic.write": return "专题更新";
    case "persona.write": return "人设更新";
    case "spark.save": return "闪回新增";
    case "spark.update": return "闪回更新";
    case "spark.archive": return "闪回归档";
    case "spark.supersede": return "闪回替代";
    case "spark.links": return "闪回连线";
    case "spark.feedback": return "闪回反馈";
    case "spark.retire": return "闪回升华";
    default: return action || "变更记录";
  }
}

function mapTimelineHost(item) {
  const opId = String(item?.detail?.operationId ?? "");
  if (opId.startsWith("ag-") || opId.startsWith("op-ag-")) return "Antigravity 端";
  return "DSH 端";
}

function mapLibraryKind(rawKind) {
  if (rawKind === "v07" || rawKind === "empty" || rawKind === "legacy-0.6" || rawKind === "root-missing") {
    return rawKind;
  }
  return "invalid";
}

function deriveSparkSummary(content, title) {
  const firstLine = String(content ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
  const raw = firstLine || String(title ?? "");
  return raw.slice(0, 80);
}

function normalizeWriteModeFlag(settings) {
  const raw = String(settings.writeMode ?? "").trim().toLowerCase();
  const flag = String(settings.writeEnabled ?? "").trim().toLowerCase();
  return WRITE_ON.has(raw) || WRITE_ON.has(flag) ? "controlled" : "read-only";
}

function extractComparableRevision(rev) {
  if (rev === null || rev === undefined) return null;
  if (typeof rev === "string" && rev.startsWith("shiori-r1.")) {
    const [body, digest, excess] = rev.slice("shiori-r1.".length).split(".");
    if (excess === undefined && body && HEX64.test(digest)) {
      try {
        const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
        if (parsed && typeof parsed === "object" && Object.hasOwn(parsed, "sourceRevision")) {
          return parsed.sourceRevision ?? null;
        }
      } catch {
        // 解析失败时按原串比较，避免误放行损坏 token
      }
    }
  }
  return rev;
}

export function createAppBackend({ env = process.env, onReload = null, now = () => new Date() } = {}) {
  // 维护一份可变 env 副本：当面板显式修改设置/初始化/升级时，清除旧的 env 覆盖，使新配置立刻生效。
  const runtimeEnv = { ...env };
  const modCache = new Map();
  const actionLibraryContext = new AsyncLocalStorage();
  // 记录本后端实例最近一次确认过的 0.7 记忆库标识，防止共享配置被另一窗口切换后旧草稿误写进目标库。
  let observedLibraryId = null;

  async function loadMod(relPath) {
    if (modCache.has(relPath)) return modCache.get(relPath);
    const cfg = readAntigravityConfig(runtimeEnv);
    const href = resolveHostModule(relPath, runtimeEnv, cfg);
    const mod = await import(href);
    modCache.set(relPath, mod);
    return mod;
  }

  function currentRuntimeSettings() {
    return resolveRuntimeSettings(runtimeEnv);
  }

  function currentConfigPath() {
    return resolveConfigPath(runtimeEnv);
  }

  function currentSuggestedDataRoot() {
    return resolveSuggestedDataRoot(runtimeEnv);
  }

  function assertPanelWriteAllowed() {
    if (normalizeWriteModeFlag(currentRuntimeSettings()) === "read-only") {
      throw makeAppError(
        "READ_ONLY",
        "当前处于仅只读模式，已禁止通过面板修改记忆库；如需编辑，请先在「设置」中切回受控双向写入。",
      );
    }
  }

  function assertInitWriteAllowed(settings) {
    const rawMode = String(settings.writeMode ?? "").trim().toLowerCase();
    const rawFlag = String(settings.writeEnabled ?? "").trim().toLowerCase();
    const explicitOff = (rawMode.length > 0 && !WRITE_ON.has(rawMode))
      || (rawFlag.length > 0 && !WRITE_ON.has(rawFlag))
      || settings.cfg?.writeEnabled === false;
    if (explicitOff
      || (settings.dataRootConfigured && normalizeWriteModeFlag(settings) === "read-only")
      || (observedLibraryId !== null && normalizeWriteModeFlag(settings) === "read-only")) {
      assertPanelWriteAllowed();
    }
  }

  async function writeManifestExclusive(manifestPath, data) {
    const tmpPath = path.join(path.dirname(manifestPath), `.shiori-library.json.tmp-${process.pid}-${randomUUID()}`);
    let handle;
    let createdTmp = false;
    try {
      handle = await fsp.open(tmpPath, "wx", 0o600);
      createdTmp = true;
      await handle.writeFile(data);
      await handle.sync();
      await handle.close();
      handle = undefined;
      try {
        await fsp.link(tmpPath, manifestPath);
        return { created: true };
      } catch (err) {
        if (err?.code === "EEXIST") return { created: false };
        if (err?.code !== "EXDEV" && err?.code !== "ENOSYS" && err?.code !== "EOPNOTSUPP" && err?.code !== "ENOTSUP") {
          throw err;
        }
      }
    } finally {
      if (handle !== undefined) { try { await handle.close(); } catch { /* ignore */ } }
      if (createdTmp) { try { await fsp.unlink(tmpPath); } catch { /* ignore */ } }
    }
    let directHandle;
    let createdDirect = false;
    try {
      directHandle = await fsp.open(manifestPath, "wx", 0o600);
      createdDirect = true;
      await directHandle.writeFile(data);
      await directHandle.sync();
      return { created: true };
    } catch (err) {
      if (directHandle !== undefined) { try { await directHandle.close(); } catch { /* ignore */ } directHandle = undefined; }
      if (createdDirect) { try { await fsp.unlink(manifestPath); } catch { /* ignore */ } }
      if (err?.code === "EEXIST") return { created: false };
      throw err;
    } finally {
      if (directHandle !== undefined) { try { await directHandle.close(); } catch { /* ignore */ } }
    }
  }

  async function writeConfigFile(patch) {
    const configPath = currentConfigPath();
    const existing = readAntigravityConfig(runtimeEnv);
    const next = { ...existing, ...patch };
    const { atomicReplace } = await loadMod("src/storage/fsutil.mjs");
    await fsp.mkdir(path.dirname(configPath), { recursive: true });
    await atomicReplace(configPath, Buffer.from(`${JSON.stringify(next, null, 2)}\n`, "utf8"));
    return next;
  }

  async function triggerReload(changedKeys = []) {
    if (changedKeys.includes("dataRoot")) delete runtimeEnv.SHIORI_DATA_ROOT;
    if (changedKeys.includes("writeMode")) {
      delete runtimeEnv.SHIORI_WRITE_MODE;
      delete runtimeEnv.SHIORI_AG_WRITE_MODE;
      delete runtimeEnv.SHIORI_WRITE_ENABLED;
    }
    if (changedKeys.includes("toolMode")) delete runtimeEnv.SHIORI_TOOL_MODE;
    if (changedKeys.includes("l2Enabled")) delete runtimeEnv.SHIORI_L2_ENABLED;
    if (changedKeys.includes("defaultPersona")) delete runtimeEnv.SHIORI_DEFAULT_PERSONA;
    if (changedKeys.includes("personaMaxChars")) delete runtimeEnv.SHIORI_PERSONA_MAX_CHARS;
    if (typeof onReload === "function") {
      await onReload({ ...runtimeEnv });
    }
  }

  async function resolveActiveDataRoot() {
    const settings = currentRuntimeSettings();
    const suggested = currentSuggestedDataRoot();
    if (settings.dataRoot !== null) {
      return { dataRoot: settings.dataRoot, configured: true, suggestedDataRoot: suggested, settings };
    }
    // 未显式配置时探测建议目录：若已存在有效库（v07 或 legacy-0.6）则自动识别，否则保持 null 等待引导初始化。
    if (existsSync(suggested)) {
      const { inspectLibrary } = await loadMod("src/storage/version-guard.mjs");
      try {
        const inspected = await inspectLibrary(suggested);
        if (inspected.kind === "v07" || inspected.kind === "legacy-0.6") {
          return { dataRoot: suggested, configured: false, suggestedDataRoot: suggested, settings };
        }
      } catch {
        // 忽略探测异常，走未初始化态
      }
    }
    return { dataRoot: null, configured: false, suggestedDataRoot: suggested, settings };
  }

  async function createPanelConflictStore(dataRoot) {
    const { createConflictStore } = await loadMod("src/storage/conflict-store.mjs");
    const allow = () => ({ allowed: true, trustedAdmin: true, admin: true, isAdmin: true, host: "antigravity" });
    return createConflictStore({
      dataRoot,
      now: () => now().toISOString(),
      authorize: allow,
      verifyAdmin: allow,
    });
  }

  function adminAccess() {
    return {
      source: "antigravity-panel",
      trustedAdmin: true,
      admin: true,
      isAdmin: true,
      host: "antigravity",
      actor: "antigravity-panel",
    };
  }

  async function ensureWritableV07(dataRoot) {
    if (typeof dataRoot !== "string" || dataRoot.length === 0 || !path.isAbsolute(dataRoot)) {
      throw makeAppError("NOT_INITIALIZED", "记忆库尚未配置，请先完成初始化。");
    }
    const { inspectLibrary, UPGRADE_REQUIRED_CODE } = await loadMod("src/storage/version-guard.mjs");
    const inspected = await inspectLibrary(dataRoot);
    if (inspected.kind === "legacy-0.6" || inspected.kind === "upgrade-incomplete") {
      throw makeAppError(
        UPGRADE_REQUIRED_CODE,
        "检测到 0.6 旧版记忆库，禁止直接写入；请先通过「复制升级」创建独立的 0.7 新库。",
        { root: inspected.root ?? dataRoot, kind: inspected.kind },
      );
    }
    if (inspected.kind !== "v07") {
      throw makeAppError("NOT_INITIALIZED", "记忆库尚未初始化为 Shiori 0.7 格式，请先初始化后再操作。", {
        root: inspected.root ?? dataRoot,
        kind: inspected.kind,
      });
    }
    return inspected.root;
  }

  async function verifyTargetLibraryId(realRoot, expectedLibraryId) {
    const { computeLibraryId } = await loadMod("src/host/dsh-access.mjs");
    const actualLibraryId = await computeLibraryId(realRoot);
    if (expectedLibraryId !== undefined && expectedLibraryId !== null) {
      if (typeof expectedLibraryId !== "string" || expectedLibraryId.trim().length === 0) {
        throw makeAppError("INVALID_INPUT", "expectedLibraryId 必须是非空字符串。");
      }
      if (actualLibraryId !== expectedLibraryId) {
        throw makeAppError(
          "LIBRARY_CHANGED",
          "当前连接的记忆库已切换为另一份库，本次修改已拦截且未写入目标库；请刷新面板核对当前库后再操作。",
          { expectedLibraryId, actualLibraryId },
        );
      }
    } else if (observedLibraryId !== null && actualLibraryId !== observedLibraryId) {
      throw makeAppError(
        "LIBRARY_CHANGED",
        "当前连接的记忆库已被其他窗口切换，本次修改已拦截且未写入目标库；请刷新面板核对当前库后再操作。",
        { expectedLibraryId: observedLibraryId, actualLibraryId },
      );
    }
    return actualLibraryId;
  }

  async function runShortTx(dataRoot, fn, { expectedLibraryId } = {}) {
    const realRoot = await ensureWritableV07(dataRoot);
    const effectiveExpected = expectedLibraryId !== undefined
      ? expectedLibraryId
      : actionLibraryContext.getStore()?.expectedLibraryId;
    const actualLibraryId = await verifyTargetLibraryId(realRoot, effectiveExpected);
    const [{ openTxCoordinator }, { createWriteCoordinator }] = await Promise.all([
      loadMod("src/storage/tx-coordinator.mjs"),
      loadMod("src/host/write-coordinator.mjs"),
    ]);
    await openTxCoordinator({ root: realRoot });
    const coordinator = await createWriteCoordinator({ dataRoot: realRoot });
    try {
      const out = await coordinator.runTransaction(async (txCtx) => fn(realRoot, txCtx));
      observedLibraryId = actualLibraryId;
      return out;
    } finally {
      await coordinator.stop();
    }
  }

  async function listPersonaIdsReadOnly(dataRoot) {
    const { validateScopeId } = await loadMod("src/storage/paths.mjs");
    const dir = path.join(dataRoot, "persona");
    let names;
    try {
      names = await fsp.readdir(dir);
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
    const ids = [];
    for (const name of names) {
      if (!name.endsWith(".md")) continue;
      const stem = name.slice(0, -3);
      try {
        validateScopeId(stem);
        ids.push(stem);
      } catch {
        // 忽略非法文件名
      }
    }
    ids.sort();
    return ids;
  }

  async function readAllSparksReadOnly(dataRoot, scopeId) {
    const { readFileOrNull } = await loadMod("src/storage/fsutil.mjs");
    const file = path.join(dataRoot, "sparks", "scopes", scopeId, "sparks.json");
    let raw;
    try {
      raw = await readFileOrNull(file);
    } catch (err) {
      const code = typeof err?.code === "string" ? err.code : "IO_ERROR";
      const message = err instanceof Error ? err.message : String(err);
      return { cards: [], error: { kind: "sparks", scopeId, code, message: `读取闪回卡数据失败：${message}` } };
    }
    if (raw === null) return { cards: [], error: null };
    let parsed;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { cards: [], error: { kind: "sparks", scopeId, code: "INVALID_STATE", message: `闪回卡数据文件损坏：${message}` } };
    }
    if (!isPlainRecord(parsed) || (parsed.cards !== undefined && !isPlainRecord(parsed.cards))) {
      return { cards: [], error: { kind: "sparks", scopeId, code: "INVALID_STATE", message: "闪回卡数据文件结构损坏。" } };
    }
    const cards = parsed.cards ? Object.values(parsed.cards) : [];
    return {
      cards: cards
        .filter((c) => c && typeof c === "object" && c.scopeId === scopeId)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((card) => ({
          id: card.id,
          title: typeof card.title === "string" ? card.title : "",
          summary: typeof card.summary === "string" ? card.summary : "",
          content: typeof card.content === "string" ? card.content : "",
          triggers: Array.isArray(card.triggers) ? [...card.triggers] : [],
          entities: Array.isArray(card.entities) ? [...card.entities] : [],
          vitality: card.vitality === "evergreen" ? "evergreen" : "ephemeral",
          state: typeof card.state === "string" ? card.state : "active",
          revision: Number.isInteger(card.revision) ? card.revision : 1,
          hitCount: Number.isInteger(card.hitCount) ? card.hitCount : 0,
          useCount: Number.isInteger(card.useCount) ? card.useCount : 0,
          createdAt: typeof card.createdAt === "string" ? card.createdAt : null,
          lastHitAt: typeof card.lastHitAt === "string" ? card.lastHitAt : null,
          links: Array.isArray(card.links)
            ? card.links.map((l) => ({ target: l.target, rel: l.rel }))
            : [],
        })),
      error: null,
    };
  }

  async function readLiveTargetReadOnly(dataRoot, reader, scopeId, kind, target) {
    try {
      if (kind === "persona") {
        const p = await reader.readPersona(scopeId);
        return {
          exists: p.revision !== null,
          body: p.text ?? "",
          revision: p.revision ?? null,
        };
      }
      if (kind === "core") {
        const coreView = await reader.readCoreView(scopeId);
        const rev = extractComparableRevision(coreView.revision ?? null);
        return {
          exists: rev !== null,
          body: coreView.body ?? "",
          revision: rev,
        };
      }
      if (kind === "topic") {
        const topicKey = typeof target === "string" && target.startsWith("topic:")
          ? target.slice(6)
          : String(target || "");
        if (!topicKey) return null;
        const existing = await readExistingTopicRaw(dataRoot, scopeId, topicKey);
        if (!existing) return { exists: false, body: "", revision: null };
        return {
          exists: true,
          body: existing.parsed.body ?? "",
          revision: existing.revision ?? null,
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  async function readConflictsReadOnly(dataRoot, primaryScopeId, personaIds, reader = null) {
    const conflictsRoot = path.join(dataRoot, ".shiori-conflicts");
    if (!existsSync(conflictsRoot)) return { conflicts: [], frozenByPersona: new Map() };

    const scopeSet = new Set();
    if (primaryScopeId) scopeSet.add(primaryScopeId);
    for (const id of personaIds) scopeSet.add(id);
    try {
      const entries = await fsp.readdir(path.join(conflictsRoot, "scopes"), { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) scopeSet.add(entry.name);
      }
    } catch {
      // scopes 目录尚未创建
    }

    const [{ resolveConflict: computeConflictResolution }, store] = await Promise.all([
      loadMod("src/core/conflict-merge.mjs"),
      createPanelConflictStore(dataRoot),
    ]);
    const access = adminAccess();
    const conflicts = [];
    const frozenByPersona = new Map();

    for (const sid of scopeSet) {
      try {
        const frozen = await store.isPersonaFrozen(sid);
        frozenByPersona.set(sid, frozen === true);
      } catch {
        frozenByPersona.set(sid, false);
      }
      let summaries;
      try {
        summaries = await store.listCandidateSummaries({ scopeId: sid, includeResolved: true });
      } catch {
        continue;
      }
      for (const summary of Array.isArray(summaries) ? summaries : []) {
        try {
          const detail = await store.readCandidateDetail({ scopeId: sid, candidateId: summary.candidateId, access });
          let currentBody = detail.current ?? "";
          let currentRevision = detail.currentRevision ?? null;
          let changedSinceConflict = false;
          if (detail.status !== "resolved" && reader !== null) {
            const live = await readLiveTargetReadOnly(dataRoot, reader, detail.scopeId, detail.kind, detail.target);
            if (live && live.exists) {
              const origComp = extractComparableRevision(detail.currentRevision ?? null);
              const liveComp = extractComparableRevision(live.revision ?? null);
              if (liveComp !== origComp) {
                currentBody = live.body;
                currentRevision = live.revision;
                changedSinceConflict = true;
              }
            }
          }
          let canRejectBoth = true;
          let rejectBothResult = null;
          let rejectBothReason = null;
          if (detail.status !== "resolved") {
            try {
              const probe = computeConflictResolution({
                kind: detail.kind,
                base: detail.base ?? null,
                current: currentBody,
                proposed: detail.proposed ?? "",
                latestCurrent: currentBody,
                resolution: "reject-both",
              });
              canRejectBoth = probe.status === "resolved";
              rejectBothResult = probe.status === "resolved" ? probe.merged : null;
              rejectBothReason = probe.status === "stale" ? (probe.reason ?? null) : null;
            } catch {
              canRejectBoth = false;
              rejectBothReason = detail.base == null ? "missing-base" : "ambiguous-alignment";
            }
          }
          conflicts.push({
            id: detail.candidateId,
            kind: detail.kind,
            scopeId: detail.scopeId,
            target: detail.target,
            status: detail.status,
            reason: detail.reason ?? "",
            base: detail.base ?? "",
            current: currentBody,
            proposed: detail.proposed ?? "",
            currentRevision,
            originalCurrent: detail.current ?? "",
            originalCurrentRevision: detail.currentRevision ?? null,
            changedSinceConflict,
            canRejectBoth,
            rejectBothResult,
            rejectBothReason,
            createdAt: detail.createdAt ?? null,
          });
        } catch {
          // 跳过不可读条目
        }
      }
    }

    conflicts.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
    return { conflicts, frozenByPersona };
  }

  async function readSharingReadOnly(dataRoot, libraryId, personaIds) {
    const bindingDir = path.join(dataRoot, ".shiori-binding");
    const projectUnsharedPersona = (personaId) => {
      const isLocalCard = personaId.toLowerCase() !== "global";
      return {
        personaId,
        granted: isLocalCard,
        hosts: isLocalCard ? ["dsh"] : [],
        dsh: isLocalCard,
        antigravity: false,
        workspaces: null,
        revokedWorkspaces: [],
        epoch: 0,
      };
    };
    if (!libraryId || !existsSync(bindingDir)) {
      return {
        sharing: {
          authGen: 0,
          globalDefault: null,
          workspaceDefaults: [],
          personas: personaIds.map(projectUnsharedPersona),
        },
        error: null,
      };
    }
    const { createBindingStore } = await loadMod("src/storage/binding-store.mjs");
    const store = createBindingStore({ libraryId, dataRoot });
    let grants = {};
    let agDefaults = { globalDefault: null, workspaces: [] };
    let dshDefaults = { globalDefault: null, workspaces: [] };
    try {
      grants = (await store.listGrants()) ?? {};
      agDefaults = await store.getDefaults("antigravity");
      dshDefaults = await store.getDefaults("dsh");
    } catch (err) {
      if (err?.code !== "ENOENT") {
        const message = err instanceof Error ? err.message : String(err);
        const code = typeof err?.code === "string" ? err.code : "INVALID_STATE";
        return {
          sharing: {
            authGen: 0,
            globalDefault: null,
            workspaceDefaults: [],
            personas: [],
            corrupt: true,
            unsharedLocal: false,
            error: message,
          },
          error: { kind: "sharing", scopeId: null, code, message },
        };
      }
    }

    const unsharedLocal = Object.keys(grants).length === 0;
    let authGen = 0;
    for (const g of Object.values(grants)) {
      if (g && Number.isSafeInteger(g.epoch)) authGen += g.epoch;
    }

    const allPersonaIds = new Set(personaIds);
    for (const id of Object.keys(grants)) allPersonaIds.add(id);
    if (agDefaults?.globalDefault) allPersonaIds.add(agDefaults.globalDefault);
    if (dshDefaults?.globalDefault) allPersonaIds.add(dshDefaults.globalDefault);
    for (const w of [...(agDefaults?.workspaces ?? []), ...(dshDefaults?.workspaces ?? [])]) {
      if (w?.personaId) allPersonaIds.add(w.personaId);
    }

    const workspaceDefaults = [
      ...(agDefaults?.workspaces ?? []).map((w) => ({
        host: "antigravity",
        workspacePath: w.workspace,
        personaId: w.personaId,
      })),
      ...(dshDefaults?.workspaces ?? []).map((w) => ({
        host: "dsh",
        workspacePath: w.workspace,
        personaId: w.personaId,
      })),
    ];

    const personas = [...allPersonaIds].sort().map((personaId) => {
      if (unsharedLocal) {
        return projectUnsharedPersona(personaId);
      }
      const g = Object.hasOwn(grants, personaId) ? grants[personaId] : null;
      const granted = g?.granted === true;
      const hosts = Array.isArray(g?.hosts) ? [...g.hosts] : [];
      return {
        personaId,
        granted,
        hosts,
        dsh: granted && hosts.includes("dsh"),
        antigravity: granted && hosts.includes("antigravity"),
        workspaces: Array.isArray(g?.workspaces) ? [...g.workspaces] : null,
        revokedWorkspaces: Array.isArray(g?.revokedWorkspaces) ? [...g.revokedWorkspaces] : [],
        epoch: Number.isSafeInteger(g?.epoch) ? g.epoch : 0,
      };
    });

    return {
      sharing: {
        authGen,
        globalDefault: agDefaults?.globalDefault ?? null,
        workspaceDefaults,
        personas,
      },
      error: null,
    };
  }

  async function readTimelineReadOnly(dataRoot, scopeId) {
    const { createTimelineReader } = await loadMod("src/timeline/index.mjs");
    const items = [];
    try {
      const reader = createTimelineReader({ dataRoot });
      const res = await reader.read({ scope: scopeId, offset: 0, limit: 40 });
      for (let i = 0; i < (res.items ?? []).length; i += 1) {
        const entry = res.items[i];
        items.push({
          atMs: Date.parse(entry.at) || 0,
          id: entry.detail?.operationId ?? `tl-${i}`,
          time: formatTimelineTime(entry.at),
          host: mapTimelineHost(entry),
          kind: mapTimelineKind(entry.action),
          target: entry.target?.title || entry.target?.id || "",
          detail: entry.action,
          status: "已生效",
        });
      }
    } catch {
      // 只读容错
    }

    // 补充 persona 操作账（只读扫描 persona/.ops/<scopeId>/*.json）
    const opsDir = path.join(dataRoot, "persona", ".ops", scopeId);
    try {
      const names = await fsp.readdir(opsDir);
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(await fsp.readFile(path.join(opsDir, name), "utf8"));
          if (parsed?.phase !== "committed") continue;
          const at = parsed.committedAt ?? parsed.startedAt;
          if (!at) continue;
          items.push({
            atMs: Date.parse(at) || 0,
            id: parsed.operationId ?? name,
            time: formatTimelineTime(at),
            host: String(parsed.operationId ?? "").startsWith("ag-") ? "Antigravity 端" : "DSH 端",
            kind: "人设更新",
            target: scopeId,
            detail: "persona.write",
            status: "已生效",
          });
        } catch {
          // 跳过损坏账目
        }
      }
    } catch {
      // 无 persona ops 目录
    }

    items.sort((a, b) => b.atMs - a.atMs);
    return items.slice(0, 50).map(({ atMs: _drop, ...rest }) => rest);
  }

  async function readDiagnosticsReadOnly(dataRoot, stateDir, scopeId, activeSparks, semanticEnabled) {
    const { analyzeCoverage, trimRecords } = await loadMod("src/sparks/diagnostics.mjs");
    const rawRecords = [];
    const candidateFiles = [
      stateDir ? path.join(stateDir, "diagnostics", `${scopeId}.jsonl`) : null,
      path.join(dataRoot, ".shiori-diagnostics", `${scopeId}.jsonl`),
    ].filter(Boolean);
    for (const file of candidateFiles) {
      if (!existsSync(file)) continue;
      try {
        const text = await fsp.readFile(file, "utf8");
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            rawRecords.push(JSON.parse(trimmed));
          } catch {
            // 忽略残行
          }
        }
      } catch {
        // 忽略不可读文件
      }
      break;
    }
    const nowDate = now();
    const records = trimRecords(rawRecords, { days: 7, now: nowDate });
    const coverage = analyzeCoverage({
      records,
      cards: activeSparks,
      days: 7,
      now: nowDate,
      semanticEnabled,
    });
    const deliveredRounds = records.filter((r) => Array.isArray(r?.deliveredIds) && r.deliveredIds.length > 0).length;
    return {
      days: 7,
      totalRounds: coverage.rounds,
      deliveredRounds,
      keywordFallbackRounds: 0,
      unconfirmedRounds: 0,
      semanticStatus: semanticEnabled ? "ready" : "disabled",
      neverDelivered: coverage.neverDelivered,
      lowUse: coverage.highDeliveryLowUsage,
      recentRounds: records.slice(-20).reverse(),
    };
  }

  // Only inspect known Shiori locations. Never search unrelated directories or open a
  // candidate for writing. Selecting one is a separate, explicit saveSettings action.
  async function discoverLibraries() {
    const home = runtimeEnv.USERPROFILE || runtimeEnv.HOME;
    const dir = runtimeEnv.DSH_HOME || (home && path.join(home, ".dsh"));
    if (!dir || !path.isAbsolute(dir)) return [];
    const { inspectLibrary } = await loadMod("src/storage/version-guard.mjs");
    const names = new Set(["shiori-data-v07", "shiori-data"]);
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (names.size >= 16) break;
        if (entry.isDirectory() && /^shiori-data[-_.]/i.test(entry.name)) names.add(entry.name);
      }
    } catch { return []; }
    const found = [];
    for (const name of names) {
      try {
        const root = path.join(dir, name);
        if (!(await fsp.lstat(root)).isDirectory()) continue;
        const meta = await inspectLibrary(root);
        if (meta.kind === "v07" || meta.kind === "legacy-0.6") {
          found.push({ dataRoot: meta.root, kind: meta.kind });
        }
      } catch { /* Unreadable candidates are not offered. */ }
    }
    return found.sort((a, b) => Number(b.kind === "v07") - Number(a.kind === "v07"));
  }

  function buildEmptySnapshot({
    libraryCandidates = [],
    needsInit,
    upgradeRequired,
    libraryKind,
    dataRoot,
    suggestedDataRoot,
    configPath,
    settings,
    cfg,
    defaultPersona,
    legacyPersonas = [],
    coreCap,
    coreSoftAt,
    personaCap,
  }) {
    const writeMode = normalizeWriteModeFlag(settings);
    const semanticOn = cfg?.semantic?.provider === "local";
    return {
      ok: true,
      host: "antigravity",
      libraryCandidates,
      needsInit,
      upgradeRequired,
      libraryKind,
      dataRoot,
      suggestedDataRoot,
      configPath,
      libraryId: null,
      scopeId: defaultPersona,
      legacyPersonas,
      settings: {
        dataRoot: dataRoot ?? "",
        writeMode,
        toolMode: TOOL_MODES.has(settings.toolMode) ? settings.toolMode : "standard",
        l2Enabled: settings.l2Enabled === true,
        defaultPersona,
        minSimilarity: typeof cfg?.minSimilarity === "number" ? cfg.minSimilarity : 0.60,
      },
      features: {
        sparks: true,
        curation: true,
        forgetting: cfg?.forgetting === true,
        semantic: semanticOn,
        tools: true,
        partitionWrite: writeMode === "controlled",
      },
      occupancy: {
        personaChars: 0,
        personaCap,
        coreChars: 0,
        coreSoftAt,
        coreHardCap: coreCap,
      },
      personas: [],
      core: { body: "", rendered: "", revision: null, chars: 0 },
      groups: [],
      topics: [],
      sparks: [],
      conflicts: [],
      sharing: {
        authGen: 0,
        globalDefault: null,
        workspaceDefaults: [],
        personas: [],
      },
      dataErrors: [],
      timeline: [],
      diagnostics: {
        days: 7,
        totalRounds: 0,
        deliveredRounds: 0,
        keywordFallbackRounds: 0,
        unconfirmedRounds: 0,
        semanticStatus: semanticOn ? "ready" : "disabled",
        neverDelivered: [],
        lowUse: [],
        recentRounds: [],
      },
    };
  }

  // ------------------------------------------------------------------
  // Action 1: getSnapshot
  // ------------------------------------------------------------------
  async function libraryBudget(root) {
    const { readCoreBudget } = await loadMod("src/storage/core-budget.mjs");
    return readCoreBudget(root);
  }

  async function getSnapshot(payload = {}) {
    const { DEFAULT_CONFIG } = await loadMod("src/core/config.mjs");
    const { inspectLibrary } = await loadMod("src/storage/version-guard.mjs");
    const emptyBudget = {
      coreCap: DEFAULT_CONFIG.core.hardCapChars,
      coreSoftAt: Math.floor(DEFAULT_CONFIG.core.hardCapChars * DEFAULT_CONFIG.core.softRatio),
    };

    const { dataRoot, suggestedDataRoot, settings } = await resolveActiveDataRoot();
    const personaCap = resolveEffectivePersonaCap(settings, DEFAULT_CONFIG.persona.maxChars);
    const configPath = currentConfigPath();
    const cfg = settings.cfg ?? {};
    const requestedScope = nonEmptyString(payload?.scopeId);
    const fallbackPersona = requestedScope ?? settings.defaultPersona ?? "amber";

    if (dataRoot === null) {
      let suggestedKind = "root-missing";
      try {
        if (existsSync(suggestedDataRoot)) {
          suggestedKind = mapLibraryKind((await inspectLibrary(suggestedDataRoot)).kind);
        }
      } catch {
        suggestedKind = "root-missing";
      }
      return buildEmptySnapshot({
        libraryCandidates: await discoverLibraries(),
        needsInit: true,
        upgradeRequired: false,
        libraryKind: suggestedKind === "empty" ? "empty" : "root-missing",
        dataRoot: null,
        suggestedDataRoot,
        configPath,
        settings,
        cfg,
        defaultPersona: fallbackPersona,
        ...emptyBudget,
        personaCap,
      });
    }

    let inspected;
    try {
      inspected = await inspectLibrary(dataRoot);
    } catch {
      inspected = { kind: "invalid" };
    }
    const libraryKind = mapLibraryKind(inspected.kind);
    if (libraryKind !== "v07") {
      const upgradeRequired = libraryKind === "legacy-0.6" || inspected.kind === "upgrade-incomplete";
      let legacyPersonas = [];
      if (upgradeRequired) {
        try {
          const scanned = await listPersonaIdsReadOnly(dataRoot);
          legacyPersonas = scanned.filter((id) => id.toLowerCase() !== "global");
        } catch {
          legacyPersonas = [];
        }
      }
      return buildEmptySnapshot({
        libraryCandidates: !upgradeRequired ? await discoverLibraries() : [],
        needsInit: libraryKind === "empty" || libraryKind === "root-missing",
        upgradeRequired,
        libraryKind,
        dataRoot,
        suggestedDataRoot,
        configPath,
        settings,
        cfg,
        defaultPersona: fallbackPersona,
        legacyPersonas,
        ...emptyBudget,
        personaCap,
      });
    }

    const [{ createAntigravityReader }, { validateScopeId }] = await Promise.all([
      loadMod("src/host/antigravity-reader.mjs"),
      loadMod("src/storage/paths.mjs"),
    ]);

    const reader = createAntigravityReader({ dataRoot, now });
    const meta = await reader.inspectMeta();
    const libraryId = meta.libraryId ?? null;
    observedLibraryId = libraryId;
    const personaIds = await listPersonaIdsReadOnly(dataRoot);
    const dataErrors = [];
    const sharingResult = await readSharingReadOnly(dataRoot, libraryId, personaIds);
    const sharing = sharingResult.sharing;
    if (sharingResult.error) {
      dataErrors.push(sharingResult.error);
    }

    let scopeId = requestedScope;
    if (scopeId !== null) {
      try {
        validateScopeId(scopeId);
        if (personaIds.length > 0 && !personaIds.includes(scopeId)) {
          scopeId = null;
        }
      } catch {
        scopeId = null;
      }
    }
    if (scopeId === null) {
      const candidateDefault = sharing.globalDefault ?? settings.defaultPersona ?? null;
      scopeId = (candidateDefault && (personaIds.length === 0 || personaIds.includes(candidateDefault)))
        ? candidateDefault
        : (personaIds[0] ?? "amber");
    }

    const { conflicts, frozenByPersona } = await readConflictsReadOnly(dataRoot, scopeId, personaIds, reader);

    const personas = [];
    for (const id of personaIds) {
      try {
        const p = await reader.readPersona(id);
        const content = p.text ?? "";
        personas.push({
          id,
          content,
          revision: p.revision ?? null,
          chars: content.length,
          frozen: frozenByPersona.get(id) === true,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = typeof err?.code === "string" ? err.code : "INVALID_STATE";
        personas.push({
          id,
          content: null,
          revision: null,
          chars: 0,
          frozen: frozenByPersona.get(id) === true,
          loadState: "error",
          error: message,
        });
        dataErrors.push({ kind: "persona", scopeId: id, code, message });
      }
    }

    const { core: budget, shared } = await libraryBudget(dataRoot);
    const coreView = await reader.readCoreView(scopeId);
    const coreBody = coreView.body ?? "";
    const coreRendered = coreView.text ?? "";

    const groupsRes = await reader.readGroups(scopeId);
    const groups = (groupsRes.groups ?? []).map((g, idx) => ({
      key: g.key,
      title: g.title,
      summary: g.summary ?? "",
      order: Number.isInteger(g.order) ? g.order : idx,
    }));

    const rawTopics = await reader.listTopics(scopeId, { publicOnly: false });
    const topics = rawTopics.map((t) => ({
      key: t.key,
      title: t.title,
      summary: t.summary,
      group: Array.isArray(t.group) ? [...t.group] : [],
      archived: t.archived === true,
      visibility: t.visibility === "public" ? "public" : "private",
      updated: t.updated,
      body: t.body ?? "",
      revision: t.revision ?? null,
    }));

    const sparksResult = await readAllSparksReadOnly(dataRoot, scopeId);
    if (sparksResult.error) {
      dataErrors.push(sparksResult.error);
    }
    const sparksFull = sparksResult.cards;
    if (sparksFull.length) {
      // Use DSH's entity normalization, aliases and per-card overrides for the same library.
      const { projectGraph } = await loadMod("src/sparks/graph.mjs");
      const { loadAliasTable, loadClusterOverrides } = await loadMod("src/sparks/aliases.mjs");
      const [alias, custom] = await Promise.all([loadAliasTable(dataRoot), loadClusterOverrides(dataRoot, scopeId)]);
      const graph = projectGraph({ scopeId, records: sparksFull.map(card => ({ ...card, scopeId })), aliases: alias.table });
      const clusterById = new Map(graph.nodes.map(n => [n.id, custom.overrides?.get(n.id) || n.entities[0] || "__unclustered__"]));
      for (const card of sparksFull) {
        if (clusterById.has(card.id)) card.cluster = clusterById.get(card.id);
      }
    }
    const activeSparks = sparksFull.filter((c) => c.state === "active");
    const sparks = sparksFull.map(({ useCount: _u, createdAt: _c, lastHitAt: _l, ...card }) => card);

    const writeMode = normalizeWriteModeFlag(settings);
    const semanticOn = cfg?.semantic?.provider === "local";
    const timeline = await readTimelineReadOnly(dataRoot, scopeId);
    const diagnostics = await readDiagnosticsReadOnly(dataRoot, settings.stateDir, scopeId, activeSparks, semanticOn);

    const activePersona = personas.find((p) => p.id === scopeId);
    const defaultPersona = sharing.globalDefault ?? settings.defaultPersona ?? null;

    return {
      ok: true,
      host: "antigravity",
      needsInit: false,
      upgradeRequired: false,
      libraryKind: "v07",
      dataRoot,
      suggestedDataRoot,
      configPath,
      ...(payload.discover === true ? { libraryCandidates: await discoverLibraries() } : {}),
      libraryId,
      scopeId,
      legacyPersonas: [],
      settings: {
        dataRoot,
        writeMode,
        toolMode: TOOL_MODES.has(settings.toolMode) ? settings.toolMode : "standard",
        l2Enabled: settings.l2Enabled === true,
        sparkBudgets: sparkBudgetSettings(cfg),
        defaultPersona,
        minSimilarity: typeof cfg?.minSimilarity === "number" ? cfg.minSimilarity : 0.60,
      },
      features: {
        sparks: settings.l2Enabled === true,
        curation: true,
        forgetting: cfg?.forgetting === true,
        semantic: semanticOn,
        tools: true,
        partitionWrite: writeMode === "controlled",
      },
      occupancy: {
        personaChars: activePersona?.chars ?? 0,
        personaCap,
        coreChars: coreRendered.length,
        coreSoftAt: Math.floor(budget.hardCapChars * budget.softRatio),
        coreHardAt: Math.floor(budget.hardCapChars * budget.hardRatio),
        coreHardCap: budget.hardCapChars,
        sharedCoreBudget: shared,
      },
      personas,
      core: {
        body: coreBody,
        rendered: coreRendered,
        revision: coreView.revision ?? null,
        chars: coreBody.length,
      },
      groups,
      topics,
      sparks,
      ...(sparksResult.error ? { sparksError: sparksResult.error.message } : {}),
      conflicts,
      sharing,
      ...(sharingResult.error ? { sharingError: sharingResult.error.message } : {}),
      dataErrors,
      timeline,
      diagnostics,
    };
  }

  // ------------------------------------------------------------------
  // Action 2: initLibrary
  // ------------------------------------------------------------------
  async function initLibrary(payload = {}) {
    const settings = currentRuntimeSettings();
    assertInitWriteAllowed(settings);

    const targetRoot = nonEmptyString(payload.dataRoot) ?? settings.dataRoot ?? currentSuggestedDataRoot();
    if (!path.isAbsolute(targetRoot)) {
      throw makeAppError("INVALID_INPUT", "记忆库路径必须是绝对路径。");
    }

    const hasExpectedLib = payload.expectedLibraryId !== undefined && payload.expectedLibraryId !== null;
    if (hasExpectedLib && (typeof payload.expectedLibraryId !== "string" || payload.expectedLibraryId.trim().length === 0)) {
      throw makeAppError("INVALID_INPUT", "expectedLibraryId 必须是非空字符串。");
    }

    const [
      versionGuard,
      { withLock },
      { openTxCoordinator },
      { atomicReplace },
      { createPersonaAdapter },
      { ensureGroupsFile },
      { computeLibraryId },
      { createBindingStore, validatePersonaId },
      { DEFAULT_CONFIG },
    ] = await Promise.all([
      loadMod("src/storage/version-guard.mjs"),
      loadMod("src/storage/lockfile.mjs"),
      loadMod("src/storage/tx-coordinator.mjs"),
      loadMod("src/storage/fsutil.mjs"),
      loadMod("src/plugin/persona.mjs"),
      loadMod("src/storage/groups.mjs"),
      loadMod("src/host/dsh-access.mjs"),
      loadMod("src/storage/binding-store.mjs"),
      loadMod("src/core/config.mjs"),
    ]);

    const defaultPersona = nonEmptyString(payload.defaultPersona) ?? "amber";
    validatePersonaId(defaultPersona);

    const inspected = await versionGuard.inspectLibrary(targetRoot);
    if (inspected.kind === "legacy-0.6" || inspected.kind === "upgrade-incomplete") {
      throw makeAppError(
        versionGuard.UPGRADE_REQUIRED_CODE,
        "该目录是 0.6 旧版记忆库，不能原地初始化；请改用「复制升级」将旧库复制到独立的新目录。",
        { root: inspected.root ?? targetRoot, kind: inspected.kind },
      );
    }
    if (inspected.kind === "v07") {
      if (hasExpectedLib) {
        const actualLibraryId = await computeLibraryId(inspected.root);
        if (actualLibraryId !== payload.expectedLibraryId) {
          throw makeAppError(
            "LIBRARY_CHANGED",
            "目标目录对应的记忆库与预期库标识不符，已拒绝初始化。",
            { expectedLibraryId: payload.expectedLibraryId, actualLibraryId },
          );
        }
      }
      throw makeAppError(
        "ALREADY_EXISTS",
        "目标目录已是已初始化的 Shiori 0.7 记忆库，不能重复初始化或覆写既有授权；如需连接已有库，请在「设置」中切换目录。",
        { root: inspected.root ?? targetRoot, kind: inspected.kind },
      );
    }
    if (inspected.kind !== "root-missing" && inspected.kind !== "empty") {
      throw makeAppError("INVALID_STATE", `目标目录状态异常（${inspected.kind}），请改选空白目录。`, {
        root: inspected.root ?? targetRoot,
        kind: inspected.kind,
      });
    }
    if (hasExpectedLib) {
      throw makeAppError(
        "LIBRARY_CHANGED",
        "目标目录尚未初始化为预期的 Shiori 0.7 记忆库，已拒绝操作。",
        { expectedLibraryId: payload.expectedLibraryId, actualLibraryId: null },
      );
    }

    // 先仅创建空根目录以承载跨进程锁；任何业务目录与清单均在持锁后再按序写入。
    if (inspected.kind === "root-missing") {
      await fsp.mkdir(targetRoot, { recursive: true });
    }

    const libraryId = await withLock(targetRoot, {
      timeoutMs: 10_000,
      retryMs: 50,
      owner: { app: "shiori", host: "antigravity", workspace: "init-library" },
    }, async () => {
      const lockedInspected = await versionGuard.inspectLibrary(targetRoot);
      if (lockedInspected.kind === "legacy-0.6" || lockedInspected.kind === "upgrade-incomplete") {
        throw makeAppError(
          versionGuard.UPGRADE_REQUIRED_CODE,
          "该目录是 0.6 旧版记忆库，不能原地初始化；请改用「复制升级」将旧库复制到独立的新目录。",
          { root: lockedInspected.root ?? targetRoot, kind: lockedInspected.kind },
        );
      }
      if (lockedInspected.kind === "v07") {
        throw makeAppError(
          "ALREADY_EXISTS",
          "目标目录已被其他进程初始化为 Shiori 0.7 记忆库，已拒绝覆写。",
          { root: lockedInspected.root ?? targetRoot, kind: lockedInspected.kind },
        );
      }
      if (lockedInspected.kind !== "empty") {
        throw makeAppError("INVALID_STATE", `目标目录状态异常（${lockedInspected.kind}），请改选空白目录。`, {
          root: lockedInspected.root ?? targetRoot,
          kind: lockedInspected.kind,
        });
      }

      const realTargetRoot = lockedInspected.root;
      const manifestPath = path.join(realTargetRoot, versionGuard.LIBRARY_MANIFEST_FILE);
      const iso = now().toISOString();
      const manifest = {
        schema: versionGuard.LIBRARY_MANIFEST_SCHEMA,
        productVersion: versionGuard.LIBRARY_PRODUCT_VERSION,
        formatVersion: versionGuard.LIBRARY_FORMAT_VERSION,
        state: versionGuard.LIBRARY_STATE_READY,
        origin: "fresh",
        createdAt: iso,
        updatedAt: iso,
      };
      // 先排他原子落盘 .shiori-library.json，再创建 persona/scopes 等业务子目录，
      // 防止并发进程在窗口期将半成品目录误判为 legacy-0.6。
      const published = await writeManifestExclusive(
        manifestPath,
        Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
      );
      if (!published.created) {
        throw makeAppError(
          "ALREADY_EXISTS",
          "目标目录已存在库清单，已拒绝覆写。",
          { root: realTargetRoot, kind: "v07" },
        );
      }

      await fsp.mkdir(path.join(realTargetRoot, "persona"), { recursive: true });
      await fsp.mkdir(path.join(realTargetRoot, "scopes", defaultPersona, "topics"), { recursive: true });
      await openTxCoordinator({ root: realTargetRoot });

      const personaAdapter = createPersonaAdapter({
        dir: path.join(realTargetRoot, "persona"),
        scopeId: defaultPersona,
        maxChars: resolveEffectivePersonaCap(settings, DEFAULT_CONFIG.persona.maxChars),
      }, { nowIso: () => now().toISOString() });
      const existingPersona = await personaAdapter.read();
      if (existingPersona.revision === null) {
        const initialPersonaText = `# ${defaultPersona}\n\n这里记录 ${defaultPersona} 的性格设定、表达风格与长期约定。\n`;
        await personaAdapter.commit({
          operationId: nextOpId("ag-init-persona"),
          changes: [{ kind: "persona", text: initialPersonaText, expectedRevision: null }],
        });
      }

      const coreFile = path.join(realTargetRoot, "scopes", defaultPersona, "core.md");
      if (!existsSync(coreFile)) {
        await atomicReplace(coreFile, Buffer.from("# 核心记忆\n\n- （待补充长期偏好与关键事实）\n", "utf8"));
      }

      await ensureGroupsFile({ dataRoot: realTargetRoot, scopeId: defaultPersona });

      const createdLibId = await computeLibraryId(realTargetRoot);
      const bindingStore = createBindingStore({ libraryId: createdLibId, dataRoot: realTargetRoot, nowIso: () => now().toISOString() });
      const actorId = "antigravity-panel";
      await bindingStore.setGrant({
        personaId: defaultPersona,
        granted: true,
        hosts: ["antigravity", "dsh"],
        workspaces: null,
        actorId,
      });
      await bindingStore.setGlobalDefault({
        host: "antigravity",
        personaId: defaultPersona,
        actorId,
      });
      if (Array.isArray(payload.workspacePaths)) {
        for (const ws of payload.workspacePaths) {
          if (typeof ws === "string" && ws.trim().length > 0 && path.isAbsolute(ws.trim())) {
            await bindingStore.setWorkspaceDefault({
              host: "antigravity",
              workspacePath: ws.trim(),
              personaId: defaultPersona,
              actorId,
            });
          }
        }
      }
      return createdLibId;
    });

    observedLibraryId = libraryId;

    const writeMode = payload.writeMode === "read-only" ? "read-only" : "controlled";
    const toolMode = TOOL_MODES.has(payload.toolMode) ? payload.toolMode : (TOOL_MODES.has(settings.toolMode) ? settings.toolMode : "standard");
    const l2Enabled = typeof payload.l2Enabled === "boolean" ? payload.l2Enabled : true;

    await writeConfigFile({
      dataRoot: targetRoot,
      writeMode,
      toolMode,
      l2Enabled,
      defaultPersona,
    });
    await triggerReload(["dataRoot", "writeMode", "toolMode", "l2Enabled", "defaultPersona"]);

    return { ok: true, snapshot: await getSnapshot({ scopeId: defaultPersona }) };
  }

  // ------------------------------------------------------------------
  // Action 3: upgradeCopy
  // ------------------------------------------------------------------
  async function upgradeCopy(payload = {}) {
    const sourceRoot = nonEmptyString(payload.sourceRoot);
    const targetRoot = nonEmptyString(payload.targetRoot);
    if (!sourceRoot || !path.isAbsolute(sourceRoot)) {
      throw makeAppError("INVALID_INPUT", "请提供有效的 0.6 源库绝对路径。");
    }
    if (!targetRoot || !path.isAbsolute(targetRoot)) {
      throw makeAppError("INVALID_INPUT", "请提供有效的新 0.7 目标库绝对路径。");
    }
    if (payload.sharedPersonas !== undefined && !Array.isArray(payload.sharedPersonas)) {
      throw makeAppError("INVALID_INPUT", "sharedPersonas 必须是人设 ID 数组。");
    }
    if (payload.defaultPersona !== undefined && payload.defaultPersona !== null && typeof payload.defaultPersona !== "string") {
      throw makeAppError("INVALID_INPUT", "defaultPersona 必须是字符串或 null。");
    }

    const [
      { inspectLibrary, upgradeLibraryCopy },
      { openTxCoordinator },
      { computeLibraryId },
      { createBindingStore, normalizeWorkspacePath },
    ] = await Promise.all([
      loadMod("src/storage/version-guard.mjs"),
      loadMod("src/storage/tx-coordinator.mjs"),
      loadMod("src/host/dsh-access.mjs"),
      loadMod("src/storage/binding-store.mjs"),
    ]);

    if (payload.workspaces !== undefined && payload.workspaces !== null) {
      if (!Array.isArray(payload.workspaces)) {
        throw makeAppError("INVALID_INPUT", "workspaces 必须是 null 或绝对路径数组。");
      }
      for (let i = 0; i < payload.workspaces.length; i += 1) {
        normalizeWorkspacePath(payload.workspaces[i], `workspaces[${i}]`);
      }
    }

    // 复制发布目标目录前先只读扫描源库人设并完整校验参数，避免非法参数留下空壳 targetRoot。
    const sourceInspected = await inspectLibrary(sourceRoot);
    if (sourceInspected.kind === "legacy-0.6" || sourceInspected.kind === "empty") {
      const sourcePersonaIds = await listPersonaIdsReadOnly(sourceInspected.root);
      const sourceNonGlobal = sourcePersonaIds.filter((id) => id.toLowerCase() !== "global");
      const preShared = [];
      if (Array.isArray(payload.sharedPersonas)) {
        for (const item of payload.sharedPersonas) {
          if (typeof item !== "string" || item.trim().length === 0) {
            throw makeAppError("INVALID_INPUT", "sharedPersonas 中的每项必须是非空人设 ID。");
          }
          const trimmed = item.trim();
          if (!sourceNonGlobal.includes(trimmed)) {
            throw makeAppError("INVALID_INPUT", `待共享人设「${trimmed}」不存在于待升级的记忆库中。`);
          }
          preShared.push(trimmed);
        }
      }
      const preSharedSet = new Set(preShared);
      const preChosenDefault = nonEmptyString(payload.defaultPersona);
      if (preChosenDefault !== null) {
        if (!sourceNonGlobal.includes(preChosenDefault)) {
          throw makeAppError("INVALID_INPUT", `默认人设「${preChosenDefault}」不存在于待升级的记忆库中。`);
        }
        if (!preSharedSet.has(preChosenDefault)) {
          throw makeAppError("INVALID_INPUT", "默认人设必须先勾选共享给 Antigravity。");
        }
      }
    }

    const upgraded = await upgradeLibraryCopy({
      sourceRoot,
      targetRoot,
      now: () => now().getTime(),
    });
    await openTxCoordinator({ root: upgraded.targetRoot });

    const upgradedLibraryId = await computeLibraryId(upgraded.targetRoot);
    observedLibraryId = upgradedLibraryId;

    const personaIds = await listPersonaIdsReadOnly(upgraded.targetRoot);
    const nonGlobalPersonas = personaIds.filter((id) => id.toLowerCase() !== "global");

    const requestedShared = Array.isArray(payload.sharedPersonas)
      ? payload.sharedPersonas.filter((id) => typeof id === "string" && id.trim().length > 0).map((id) => id.trim())
      : [];
    const sharedSet = new Set(requestedShared.filter((id) => nonGlobalPersonas.includes(id)));

    const chosenDefault = nonEmptyString(payload.defaultPersona);
    if (chosenDefault !== null) {
      if (!nonGlobalPersonas.includes(chosenDefault)) {
        throw makeAppError("INVALID_INPUT", `默认人设「${chosenDefault}」不存在于待升级的记忆库中。`);
      }
      if (!sharedSet.has(chosenDefault)) {
        throw makeAppError("INVALID_INPUT", "默认人设必须先勾选共享给 Antigravity。");
      }
    }
    const workspacesFilter = Array.isArray(payload.workspaces) ? payload.workspaces : null;

    if (nonGlobalPersonas.length > 0) {
      const libraryId = await computeLibraryId(upgraded.targetRoot);
      const bindingStore = createBindingStore({
        libraryId,
        dataRoot: upgraded.targetRoot,
        nowIso: () => now().toISOString(),
      });
      const existingGrants = await bindingStore.listGrants();
      if (Object.keys(existingGrants).length === 0) {
        for (const pid of nonGlobalPersonas) {
          if (sharedSet.has(pid)) {
            await bindingStore.setGrant({
              personaId: pid,
              granted: true,
              hosts: ["antigravity", "dsh"],
              workspaces: workspacesFilter,
              actorId: "antigravity-panel",
            });
          } else {
            // 未勾选共享给 Antigravity 的旧卡仅保留给 DSH 使用
            await bindingStore.setGrant({
              personaId: pid,
              granted: true,
              hosts: ["dsh"],
              workspaces: null,
              actorId: "antigravity-panel",
            });
          }
        }
        if (chosenDefault !== null) {
          await bindingStore.setGlobalDefault({
            host: "antigravity",
            personaId: chosenDefault,
            actorId: "antigravity-panel",
          });
        }
      }
    }

    const settings = currentRuntimeSettings();
    const writeMode = normalizeWriteModeFlag(settings) === "read-only" && settings.writeMode === "read-only"
      ? "read-only"
      : "controlled";
    await writeConfigFile({
      dataRoot: upgraded.targetRoot,
      writeMode,
      defaultPersona: chosenDefault,
    });
    await triggerReload(["dataRoot", "writeMode", "defaultPersona"]);

    const viewScopeId = chosenDefault ?? nonGlobalPersonas[0] ?? "amber";
    return {
      ok: true,
      copiedFiles: upgraded.copiedFiles,
      targetRoot: upgraded.targetRoot,
      snapshot: await getSnapshot({ scopeId: viewScopeId }),
    };
  }

  // ------------------------------------------------------------------
  // Action 4 & 5: createPersona / savePersona
  // ------------------------------------------------------------------
  async function mutatePersona(payload = {}, { createOnly = false } = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const personaId = nonEmptyString(payload.personaId);
    if (!personaId) throw makeAppError("INVALID_INPUT", "人设 ID 不能为空。");
    if (typeof payload.content !== "string" || payload.content.trim().length === 0) {
      throw makeAppError("INVALID_INPUT", "人设正文不能为空。");
    }

    const [
      { validatePersonaId, validateHostName, normalizeWorkspacePath, createBindingStore },
      { createPersonaAdapter },
      { ensureGroupsFile },
      { atomicReplace },
      { computeLibraryId },
      { DEFAULT_CONFIG },
    ] = await Promise.all([
      loadMod("src/storage/binding-store.mjs"),
      loadMod("src/plugin/persona.mjs"),
      loadMod("src/storage/groups.mjs"),
      loadMod("src/storage/fsutil.mjs"),
      loadMod("src/host/dsh-access.mjs"),
      loadMod("src/core/config.mjs"),
    ]);

    validatePersonaId(personaId);

    // 新建人设卡落盘前先完整校验 hosts 与 workspaces，避免参数非法导致残留孤儿文件。
    let grantHosts = ["antigravity"];
    let grantWorkspaces = null;
    if (createOnly) {
      if (payload.hosts !== undefined && payload.hosts !== null) {
        if (!Array.isArray(payload.hosts)) {
          throw makeAppError("INVALID_INPUT", "hosts 必须是宿主名称数组。");
        }
        const validatedHosts = [];
        for (const h of payload.hosts) {
          validateHostName(h);
          if (!validatedHosts.includes(h)) validatedHosts.push(h);
        }
        if (validatedHosts.length > 0) grantHosts = validatedHosts;
      }
      if (payload.workspaces !== undefined && payload.workspaces !== null) {
        if (!Array.isArray(payload.workspaces)) {
          throw makeAppError("INVALID_INPUT", "workspaces 必须是 null 或绝对路径数组。");
        }
        for (let i = 0; i < payload.workspaces.length; i += 1) {
          normalizeWorkspacePath(payload.workspaces[i], `workspaces[${i}]`);
        }
        grantWorkspaces = payload.workspaces;
      }
    }

    const revision = await runShortTx(dataRoot, async (realRoot) => {
      const conflictStore = await createPanelConflictStore(realRoot);
      if (await conflictStore.isPersonaFrozen(personaId)) {
        throw makeAppError(
          "CONFLICT_LOCKED",
          `人设「${personaId}」因存在未裁决的并发冲突已冻结，请先到「冲突处理」完成裁决后再编辑。`,
        );
      }

      const personaMaxChars = resolveEffectivePersonaCap(currentRuntimeSettings(), DEFAULT_CONFIG.persona.maxChars);
      const personaAdapter = createPersonaAdapter({
        dir: path.join(realRoot, "persona"),
        scopeId: personaId,
        maxChars: personaMaxChars,
      }, { nowIso: () => now().toISOString() });

      const current = await personaAdapter.read();
      if (createOnly && current.revision !== null) {
        throw makeAppError("ALREADY_EXISTS", `人设「${personaId}」已存在，请直接编辑保存。`);
      }

      const expectedRevision = createOnly
        ? null
        : resolveStrictExpectedRevision(payload.expectedRevision, { allowServiceToken: false });

      const scopeDir = path.join(realRoot, "scopes", personaId);
      const coreFile = path.join(scopeDir, "core.md");
      const groupsFile = path.join(scopeDir, "groups.json");
      const opsScopeDir = path.join(realRoot, "persona", ".ops", personaId);
      const scopeDirExisted = createOnly ? existsSync(scopeDir) : true;
      const coreExisted = createOnly ? existsSync(coreFile) : true;
      const groupsExisted = createOnly ? existsSync(groupsFile) : true;
      const opsDirExisted = createOnly ? existsSync(opsScopeDir) : true;
      const opId = nextOpId(createOnly ? "ag-persona-create" : "ag-persona-save");

      const committed = await personaAdapter.commit({
        operationId: opId,
        changes: [{ kind: "persona", text: payload.content, expectedRevision }],
      });

      if (createOnly) {
        try {
          if (!existsSync(coreFile)) {
            await fsp.mkdir(path.dirname(coreFile), { recursive: true });
            await atomicReplace(coreFile, Buffer.from("# 核心记忆\n\n- （待补充长期偏好与关键事实）\n", "utf8"));
          }
          await ensureGroupsFile({ dataRoot: realRoot, scopeId: personaId });
          const libraryId = await computeLibraryId(realRoot);
          const bindingStore = createBindingStore({
            libraryId,
            dataRoot: realRoot,
            nowIso: () => now().toISOString(),
          });
          const localIds = (await listPersonaIdsReadOnly(realRoot))
            .filter((pid) => pid.toLowerCase() !== "global" && pid !== personaId);
          await bindingStore.mutateGrantsAtomic({
            seedLocalPersonas: localIds,
            seedHost: "dsh",
            operations: [{
              op: "set",
              personaId,
              granted: true,
              hosts: grantHosts,
              workspaces: grantWorkspaces,
            }],
            actorId: "antigravity-panel",
          });
        } catch (err) {
          // 授权或初始化附属文件失败：彻底回滚新建人设与附属痕迹，确保重试不卡在 ALREADY_EXISTS。
          const cleanupTargets = [
            path.join(realRoot, "persona", `${personaId}.md`),
            path.join(realRoot, "persona", ".state", `${personaId}.lastvalid.json`),
            path.join(opsScopeDir, `${opId}.json`),
          ];
          for (const file of cleanupTargets) {
            await fsp.rm(file, { force: true }).catch(() => {});
          }
          if (!opsDirExisted) {
            await fsp.rm(opsScopeDir, { recursive: true, force: true }).catch(() => {});
          }
          if (!scopeDirExisted) {
            await fsp.rm(scopeDir, { recursive: true, force: true }).catch(() => {});
          } else {
            if (!coreExisted) await fsp.rm(coreFile, { force: true }).catch(() => {});
            if (!groupsExisted) await fsp.rm(groupsFile, { force: true }).catch(() => {});
          }
          throw err;
        }
      }

      return committed.changes?.[0]?.afterRevision ?? null;
    });

    return { ok: true, revision, snapshot: await getSnapshot({ scopeId: personaId }) };
  }

  // ------------------------------------------------------------------
  // Action 6: saveCore
  // ------------------------------------------------------------------
  async function saveCore(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少人设作用域 scopeId。");
    if (typeof payload.content !== "string") {
      throw makeAppError("INVALID_INPUT", "核心记忆正文必须是字符串。");
    }

    const [{ validateScopeId }, { createShioriService }] = await Promise.all([
      loadMod("src/storage/paths.mjs"),
      loadMod("src/service/index.mjs"),
    ]);
    validateScopeId(scopeId);

    const revision = await runShortTx(dataRoot, async (realRoot) => {
      const { core } = await libraryBudget(realRoot);
      const service = await createShioriService({ root: realRoot, activeScopeId: scopeId, config: { core }, now });
      const expectedRevision = resolveStrictExpectedRevision(payload.expectedRevision, {
        allowServiceToken: true,
        extractRawHex: false,
      });
      const res = await service.mutate({
        operationId: nextOpId("ag-core"),
        changes: [{ kind: "core", text: payload.content, expectedRevision }],
      });
      return res.changes?.[0]?.afterRevision ?? null;
    });

    return { ok: true, revision, snapshot: await getSnapshot({ scopeId }) };
  }

  // ------------------------------------------------------------------
  // Topic helpers (createTopic / saveTopic / archiveTopic)
  // ------------------------------------------------------------------
  async function openTopicFileStore(realRoot, scopeId) {
    const [{ createFileStore }, { validateConfig }, { renderL1, evaluateMutation }] = await Promise.all([
      loadMod("src/storage/store.mjs"),
      loadMod("src/core/config.mjs"),
      loadMod("src/core/index.mjs"),
    ]);
    return createFileStore({
      root: realRoot,
      activeScopeId: scopeId,
      config: validateConfig({ core: (await libraryBudget(realRoot)).core }),
      renderL1,
      policy: evaluateMutation,
    });
  }

  async function readExistingTopicRaw(realRoot, scopeId, key) {
    const [{ parseTopicFile }, { readFileOrNull, sha256Buffer }, { joinUnder }] = await Promise.all([
      loadMod("src/storage/frontmatter.mjs"),
      loadMod("src/storage/fsutil.mjs"),
      loadMod("src/storage/paths.mjs"),
    ]);
    const ownFile = joinUnder(realRoot, "scopes", scopeId, "topics", `${key}.md`);
    let raw = await readFileOrNull(ownFile);
    let ownerScope = scopeId;
    if (raw === null && scopeId !== "global") {
      const globalFile = joinUnder(realRoot, "scopes", "global", "topics", `${key}.md`);
      raw = await readFileOrNull(globalFile);
      if (raw !== null) ownerScope = "global";
    }
    if (raw === null) return null;
    const parsed = parseTopicFile(raw);
    if (!parsed.hasFrontMatter) {
      throw makeAppError("INVALID_STATE", `专题「${key}」缺少合法 front-matter，无法编辑。`);
    }
    return {
      ownerScope,
      revision: sha256Buffer(raw),
      parsed,
    };
  }

  function extractTopicExtra(meta) {
    const reserved = new Set([
      "key", "title", "summary", "updated", "scopeId",
      "archivedAt", "archiveOrigin", "retention", "group", "pinned",
      "groupLocked", "indexVisibility",
    ]);
    const extra = {};
    for (const [k, v] of Object.entries(meta ?? {})) {
      if (!reserved.has(k) && typeof v === "string") {
        extra[k] = v;
      }
    }
    return extra;
  }

  // ------------------------------------------------------------------
  // Action 7: createTopic
  // ------------------------------------------------------------------
  async function createTopic(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const key = nonEmptyString(payload.key);
    const title = nonEmptyString(payload.title);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少人设作用域 scopeId。");
    if (!key) throw makeAppError("INVALID_INPUT", "专题标识 key 不能为空。");
    if (!title) throw makeAppError("INVALID_INPUT", "专题标题不能为空。");
    const summary = typeof payload.summary === "string" ? payload.summary.trim() : "";
    if (summary.length > 60 || summary.includes("\n") || summary.includes("\r")) {
      throw makeAppError("INVALID_INPUT", "专题摘要不能超过 60 字且不能包含换行。");
    }
    const content = typeof payload.content === "string" ? payload.content : "";
    const group = Array.isArray(payload.group)
      ? [...new Set(payload.group.filter((g) => typeof g === "string" && g.trim().length > 0).map((g) => g.trim()))]
      : [];
    const visibility = payload.visibility === "public" ? "public" : "private";

    const [{ validateScopeId, validateKey }, { ensureGroupsFile }] = await Promise.all([
      loadMod("src/storage/paths.mjs"),
      loadMod("src/storage/groups.mjs"),
    ]);
    validateScopeId(scopeId);
    validateKey(key);

    await runShortTx(dataRoot, async (realRoot) => {
      if (group.length > 0) {
        await ensureGroupsFile({ dataRoot: realRoot, scopeId });
      }
      const fileStore = await openTopicFileStore(realRoot, scopeId);
      const extra = visibility === "public" ? { visibility: "public" } : undefined;
      await fileStore.commit({
        operationId: nextOpId("ag-topic-create"),
        changes: [{
          kind: "topic",
          key,
          expectedRevision: null,
          topic: {
            title,
            summary,
            updated: now().toISOString(),
            body: content,
            group,
            ...(extra ? { extra } : {}),
          },
        }],
      });
    });

    return { ok: true, snapshot: await getSnapshot({ scopeId }) };
  }

  // ------------------------------------------------------------------
  // Action 8: saveTopic
  // ------------------------------------------------------------------
  async function saveTopic(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const key = nonEmptyString(payload.key);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少人设作用域 scopeId。");
    if (!key) throw makeAppError("INVALID_INPUT", "专题标识 key 不能为空。");
    if (payload.visibility !== undefined && payload.visibility !== "public" && payload.visibility !== "private") {
      throw makeAppError("INVALID_INPUT", "visibility 只能是 public 或 private。");
    }

    const [{ validateScopeId, validateKey }, { ensureGroupsFile }] = await Promise.all([
      loadMod("src/storage/paths.mjs"),
      loadMod("src/storage/groups.mjs"),
    ]);
    validateScopeId(scopeId);
    validateKey(key);

    await runShortTx(dataRoot, async (realRoot) => {
      const existing = await readExistingTopicRaw(realRoot, scopeId, key);
      if (existing === null) {
        throw makeAppError("NOT_FOUND", `专题「${key}」不存在。`);
      }
      const { ownerScope, parsed } = existing;
      const expectedRevision = resolveStrictExpectedRevision(payload.expectedRevision, {
        allowServiceToken: true,
        extractRawHex: true,
      });

      const title = payload.title !== undefined ? String(payload.title).trim() : parsed.meta.title;
      if (!title) throw makeAppError("INVALID_INPUT", "专题标题不能为空。");
      const summary = payload.summary !== undefined ? String(payload.summary).trim() : parsed.meta.summary;
      if (summary.length > 60 || summary.includes("\n") || summary.includes("\r")) {
        throw makeAppError("INVALID_INPUT", "专题摘要不能超过 60 字且不能包含换行。");
      }
      const body = payload.content !== undefined ? String(payload.content) : parsed.body;
      const group = payload.group !== undefined
        ? (Array.isArray(payload.group)
            ? [...new Set(payload.group.filter((g) => typeof g === "string" && g.trim().length > 0).map((g) => g.trim()))]
            : [])
        : parsed.group;

      const extra = extractTopicExtra(parsed.meta);
      if (payload.visibility === "public") {
        extra.visibility = "public";
      } else if (payload.visibility === "private") {
        delete extra.visibility;
      }

      if (group.length > 0) {
        await ensureGroupsFile({ dataRoot: realRoot, scopeId: ownerScope });
      }
      const fileStore = await openTopicFileStore(realRoot, ownerScope);
      await fileStore.commit({
        operationId: nextOpId("ag-topic-save"),
        changes: [{
          kind: "topic",
          key,
          expectedRevision,
          topic: {
            title,
            summary,
            updated: now().toISOString(),
            body,
            group,
            pinned: parsed.pinned,
            ...(parsed.meta.archivedAt ? { archivedAt: parsed.meta.archivedAt } : {}),
            ...(parsed.retention ? { retention: parsed.retention } : {}),
            ...(parsed.archiveOrigin ? { archiveOrigin: parsed.archiveOrigin } : {}),
            ...(parsed.meta.indexVisibility ? { indexVisibility: parsed.meta.indexVisibility } : {}),
            ...(parsed.meta.groupLocked === "true" ? { groupLocked: true } : {}),
            ...(Object.keys(extra).length > 0 ? { extra } : {}),
          },
        }],
      });
    });

    return { ok: true, snapshot: await getSnapshot({ scopeId }) };
  }

  // ------------------------------------------------------------------
  // Action 9: archiveTopic
  // ------------------------------------------------------------------
  async function archiveTopic(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const key = nonEmptyString(payload.key);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少人设作用域 scopeId。");
    if (!key) throw makeAppError("INVALID_INPUT", "专题标识 key 不能为空。");
    if (typeof payload.archive !== "boolean") {
      throw makeAppError("INVALID_INPUT", "archive 必须是布尔值。");
    }

    const { validateScopeId, validateKey } = await loadMod("src/storage/paths.mjs");
    validateScopeId(scopeId);
    validateKey(key);

    await runShortTx(dataRoot, async (realRoot) => {
      const existing = await readExistingTopicRaw(realRoot, scopeId, key);
      if (existing === null) {
        throw makeAppError("NOT_FOUND", `专题「${key}」不存在。`);
      }
      const { ownerScope, parsed } = existing;
      const expectedRevision = resolveStrictExpectedRevision(payload.expectedRevision, {
        allowServiceToken: true,
        extractRawHex: true,
      });
      const extra = extractTopicExtra(parsed.meta);
      const iso = now().toISOString();
      if (payload.archive) {
        extra.archiveRecord = iso;
      }

      const fileStore = await openTopicFileStore(realRoot, ownerScope);
      await fileStore.commit({
        operationId: nextOpId("ag-topic-archive"),
        changes: [{
          kind: "topic",
          key,
          expectedRevision,
          topic: {
            title: parsed.meta.title,
            summary: parsed.meta.summary,
            updated: iso,
            body: parsed.body,
            group: parsed.group,
            pinned: parsed.pinned,
            archivedAt: payload.archive ? iso : "",
            archiveOrigin: payload.archive ? "manual" : "",
            ...(parsed.retention ? { retention: parsed.retention } : {}),
            ...(parsed.meta.indexVisibility ? { indexVisibility: parsed.meta.indexVisibility } : {}),
            ...(parsed.meta.groupLocked === "true" ? { groupLocked: true } : {}),
            ...(Object.keys(extra).length > 0 ? { extra } : {}),
          },
        }],
      });
    });

    return { ok: true, snapshot: await getSnapshot({ scopeId }) };
  }

  // ------------------------------------------------------------------
  // Action 10: createGroup
  // ------------------------------------------------------------------
  async function createGroup(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const key = nonEmptyString(payload.key);
    const title = nonEmptyString(payload.title);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少人设作用域 scopeId。");
    if (!key) throw makeAppError("INVALID_INPUT", "分组 key 不能为空。");
    if (!title) throw makeAppError("INVALID_INPUT", "分组标题不能为空。");
    const summary = typeof payload.summary === "string" ? payload.summary.trim() : "";

    const [{ validateScopeId }, { validateGroupKey }, { ensureGroupsFile, writeGroups }] = await Promise.all([
      loadMod("src/storage/paths.mjs"),
      loadMod("src/core/groups.mjs"),
      loadMod("src/storage/groups.mjs"),
    ]);
    validateScopeId(scopeId);
    validateGroupKey(key, "key");

    await runShortTx(dataRoot, async (realRoot) => {
      const ensured = await ensureGroupsFile({ dataRoot: realRoot, scopeId });
      if (ensured.data.groups.some((g) => g.key === key)) {
        throw makeAppError("ALREADY_EXISTS", `分组「${key}」已存在。`);
      }
      const nextOrder = ensured.data.groups.reduce((max, g) => Math.max(max, Number.isInteger(g.order) ? g.order : 0), -1) + 1;
      const nextGroups = [
        ...ensured.data.groups,
        { key, title, summary, order: nextOrder },
      ];
      await writeGroups({
        dataRoot: realRoot,
        scopeId,
        groups: nextGroups,
        expectedRevision: ensured.revision,
      });
    });

    return { ok: true, snapshot: await getSnapshot({ scopeId }) };
  }

  // ------------------------------------------------------------------
  // Action 11..14: Spark actions (saveSpark / updateSpark / linkSpark / unlinkSpark)
  // ------------------------------------------------------------------
  async function saveSpark(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const title = nonEmptyString(payload.title);
    const content = nonEmptyString(payload.content);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少人设作用域 scopeId。");
    if (!title) throw makeAppError("INVALID_INPUT", "闪回卡标题不能为空。");
    if (!content) throw makeAppError("INVALID_INPUT", "闪回卡正文不能为空。");

    const summary = typeof payload.summary === "string" && payload.summary.trim().length > 0
      ? payload.summary.trim()
      : deriveSparkSummary(content, title);
    const triggers = Array.isArray(payload.triggers)
      ? payload.triggers.filter((t) => typeof t === "string" && t.trim().length > 0).map((t) => t.trim())
      : [title];
    const entities = Array.isArray(payload.entities)
      ? payload.entities.filter((e) => typeof e === "string" && e.trim().length > 0).map((e) => e.trim())
      : [];
    const vitality = payload.vitality === "evergreen" ? "evergreen" : "ephemeral";

    const { openSparkStore } = await loadMod("src/sparks/store.mjs");
    const card = await runShortTx(dataRoot, async (realRoot) => {
      const store = await openSparkStore({ root: realRoot, scopeId });
      try {
        return await store.save(
          { title, summary, content, triggers, entities, vitality },
          { operationId: nextOpId("ag-spark-save") },
        );
      } finally {
        store.close();
      }
    });

    return { ok: true, spark: card, snapshot: await getSnapshot({ scopeId }) };
  }

  async function updateSpark(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const id = nonEmptyString(payload.id);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少人设作用域 scopeId。");
    if (!id) throw makeAppError("INVALID_INPUT", "缺少闪回卡 ID。");
    if (!isPlainRecord(payload.patch)) throw makeAppError("INVALID_INPUT", "patch 必须是对象。");
    if (!Number.isInteger(payload.expectedRevision) || payload.expectedRevision < 1) {
      throw makeAppError("INVALID_INPUT", "缺少有效的 expectedRevision，请刷新页面获取最新修订号后再保存。");
    }

    const { openSparkStore } = await loadMod("src/sparks/store.mjs");
    await runShortTx(dataRoot, async (realRoot) => {
      const store = await openSparkStore({ root: realRoot, scopeId });
      try {
        const opId = nextOpId("ag-spark-update");
        const opts = {
          operationId: opId,
          expectedRevision: payload.expectedRevision,
        };
        if (payload.patch.state === "archived") {
          await store.forget(id, { mode: "archive", ...opts });
          return;
        }
        const allowedPatch = {};
        for (const field of ["title", "summary", "content", "triggers", "entities", "links", "vitality"]) {
          if (Object.hasOwn(payload.patch, field) && payload.patch[field] !== undefined) {
            allowedPatch[field] = payload.patch[field];
          }
        }
        await store.update(id, allowedPatch, opts);
      } finally {
        store.close();
      }
    });

    return { ok: true, snapshot: await getSnapshot({ scopeId }) };
  }

  async function linkSpark(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const sourceId = nonEmptyString(payload.sourceId);
    const targetId = nonEmptyString(payload.targetId);
    if (!scopeId || !sourceId || !targetId) {
      throw makeAppError("INVALID_INPUT", "连线需要提供 scopeId、sourceId 与 targetId。");
    }
    const rel = nonEmptyString(payload.rel) ?? "related";

    const { openSparkStore } = await loadMod("src/sparks/store.mjs");
    await runShortTx(dataRoot, async (realRoot) => {
      if (!Number.isInteger(payload.expectedRevision) || payload.expectedRevision < 1) {
        throw makeAppError("INVALID_INPUT", "缺少有效的 expectedRevision，请刷新页面获取最新修订号后再操作。");
      }
      const store = await openSparkStore({ root: realRoot, scopeId });
      try {
        await store.link(sourceId, {
          target: targetId,
          rel,
          expectedRevision: payload.expectedRevision,
          operationId: nextOpId("ag-spark-link"),
        });
      } finally {
        store.close();
      }
    });

    return { ok: true, snapshot: await getSnapshot({ scopeId }) };
  }

  async function unlinkSpark(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const sourceId = nonEmptyString(payload.sourceId);
    const targetId = nonEmptyString(payload.targetId);
    if (!scopeId || !sourceId || !targetId) {
      throw makeAppError("INVALID_INPUT", "取消连线需要提供 scopeId、sourceId 与 targetId。");
    }

    const { openSparkStore } = await loadMod("src/sparks/store.mjs");
    await runShortTx(dataRoot, async (realRoot) => {
      if (!Number.isInteger(payload.expectedRevision) || payload.expectedRevision < 1) {
        throw makeAppError("INVALID_INPUT", "缺少有效的 expectedRevision，请刷新页面获取最新修订号后再操作。");
      }
      const store = await openSparkStore({ root: realRoot, scopeId });
      try {
        let rel = nonEmptyString(payload.rel);
        if (!rel) {
          const card = await store.read(sourceId);
          const existingEdge = (card.links ?? []).find((l) => l.target === targetId && !String(l.rel).startsWith("auto:"));
          rel = existingEdge?.rel ?? "related";
        }
        await store.unlink(sourceId, {
          target: targetId,
          rel,
          expectedRevision: payload.expectedRevision,
          operationId: nextOpId("ag-spark-unlink"),
        });
      } finally {
        store.close();
      }
    });

    return { ok: true, snapshot: await getSnapshot({ scopeId }) };
  }

  // ------------------------------------------------------------------
  // Action 15: resolveConflict
  // ------------------------------------------------------------------
  async function resolveConflict(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const scopeId = nonEmptyString(payload.scopeId);
    const candidateId = nonEmptyString(payload.candidateId);
    const resolution = nonEmptyString(payload.resolution);
    if (!scopeId) throw makeAppError("INVALID_INPUT", "缺少冲突作用域 scopeId。");
    if (!candidateId) throw makeAppError("INVALID_INPUT", "缺少冲突候选 candidateId。");
    if (!resolution || !PANEL_RESOLUTIONS.has(resolution)) {
      throw makeAppError("INVALID_INPUT", "不支持的冲突裁决方式。");
    }
    const storeResolution = resolution === "manual-merge" ? "manual" : resolution;
    if (storeResolution === "manual" && typeof payload.manualBody !== "string") {
      throw makeAppError("INVALID_INPUT", "手动合并必须提供合并后的正文 manualBody。");
    }

    const [
      { createPersonaAdapter },
      { createShioriService },
      { DEFAULT_CONFIG },
      { resolveConflict: computeConflictResolution },
      { readFileOrNull },
      { listJournals },
    ] = await Promise.all([
      loadMod("src/plugin/persona.mjs"),
      loadMod("src/service/index.mjs"),
      loadMod("src/core/config.mjs"),
      loadMod("src/core/conflict-merge.mjs"),
      loadMod("src/storage/fsutil.mjs"),
      loadMod("src/storage/journal.mjs"),
    ]);

    async function hasAppliedConflictOp(realRoot, { scopeId: sid, kind, ownerScope, applyOpId, liveComparableRev }) {
      if (kind === "persona") {
        const opFile = path.join(realRoot, "persona", ".ops", sid, `${applyOpId}.json`);
        const bytes = await readFileOrNull(opFile);
        if (bytes === null) return false;
        try {
          const parsed = JSON.parse(bytes.toString("utf8"));
          return parsed?.phase === "committed"
            || (parsed?.phase === "prepared" && parsed?.newHash === liveComparableRev);
        } catch {
          return true;
        }
      }
      try {
        const journals = await listJournals(realRoot);
        if (journals.some((j) => !j.corrupted && j.operationId === applyOpId && j.phase === "committed")) {
          return true;
        }
      } catch {
        // 忽略扫描异常，继续查 .tx-receipts
      }
      const scopesToCheck = ownerScope && ownerScope !== sid ? [sid, ownerScope] : [sid];
      const encOp = Buffer.from(String(applyOpId), "utf8").toString("base64url");
      for (const targetScope of scopesToCheck) {
        const encScope = Buffer.from(String(targetScope), "utf8").toString("base64url");
        const receiptFile = path.join(realRoot, ".tx-receipts", encScope, "receipts", `${encOp}.json`);
        if ((await readFileOrNull(receiptFile)) !== null) return true;
      }
      return false;
    }

    const result = await runShortTx(dataRoot, async (realRoot) => {
      const conflictStore = await createPanelConflictStore(realRoot);
      const access = adminAccess();
      const detail = await conflictStore.readCandidateDetail({ scopeId, candidateId, access });
      const core = detail.kind === "core" ? (await libraryBudget(realRoot)).core : null;

      const personaMaxChars = resolveEffectivePersonaCap(currentRuntimeSettings(), DEFAULT_CONFIG.persona.maxChars);

      // 已裁决候选：同 operationId 幂等重放（含漂移复核场景），异 payload 仍由冲突库拒为 OPERATION_CONFLICT
      if (detail.status === "resolved" && nonEmptyString(payload.operationId) && detail.resolutionOperationId === payload.operationId) {
        const expectedComp = payload.expectedRev !== undefined ? extractComparableRevision(payload.expectedRev) : null;
        const reviewedComp = detail.reviewedRevision ? extractComparableRevision(detail.reviewedRevision) : null;
        const useReviewedReplay = reviewedComp !== null
          && typeof detail.reviewedCurrent === "string"
          && (expectedComp === null || expectedComp === reviewedComp);
        const replayMaxChars = detail.kind === "persona"
          ? personaMaxChars
          : (detail.kind === "core" ? core.hardCapChars : null);
        return conflictStore.resolveCandidate({
          scopeId,
          candidateId,
          resolution: storeResolution,
          ...(storeResolution === "manual" ? { manualBody: payload.manualBody } : {}),
          latestCurrent: useReviewedReplay ? detail.reviewedCurrent : detail.current,
          latestRevision: useReviewedReplay ? reviewedComp : extractComparableRevision(detail.currentRevision ?? null),
          ...(useReviewedReplay ? {
            reviewedRevision: reviewedComp,
            reviewedCurrent: detail.reviewedCurrent,
          } : {}),
          ...(replayMaxChars !== null ? { maxChars: replayMaxChars } : {}),
          operationId: payload.operationId,
          actor: "antigravity-panel",
          access,
        });
      }

      // 1) 从真实磁盘目标重读最新正文与版本，绝不盲信冲突记录中的旧快照
      let live;
      if (detail.kind === "persona") {
        const personaAdapter = createPersonaAdapter({
          dir: path.join(realRoot, "persona"),
          scopeId,
          maxChars: personaMaxChars,
        }, { nowIso: () => now().toISOString() });
        const cur = await personaAdapter.read();
        if (detail.currentRevision !== null && detail.currentRevision !== undefined && cur.revision === null) {
          throw makeAppError("NOT_FOUND", `目标人设「${scopeId}」已不存在，未保存裁决，原有待裁决与冻结状态已保留。`);
        }
        live = {
          exists: cur.revision !== null,
          body: cur.text ?? "",
          revision: cur.revision ?? null,
          comparableRevision: cur.revision ?? null,
          maxChars: personaMaxChars,
          personaAdapter,
        };
      } else if (detail.kind === "core") {
        const service = await createShioriService({ root: realRoot, activeScopeId: scopeId, config: { core }, now });
        const cur = await service.readCore();
        const rawRev = extractComparableRevision(cur.revision ?? null);
        live = {
          exists: rawRev !== null,
          body: cur.text ?? "",
          revision: cur.revision ?? null,
          comparableRevision: rawRev,
          maxChars: core.hardCapChars,
          service,
        };
      } else if (detail.kind === "topic") {
        const topicKey = typeof detail.target === "string" && detail.target.startsWith("topic:")
          ? detail.target.slice(6)
          : String(detail.target || "");
        if (!topicKey) {
          throw makeAppError("NOT_FOUND", "冲突记录缺少有效的专题标识，原有待裁决状态已保留。");
        }
        const existing = await readExistingTopicRaw(realRoot, scopeId, topicKey);
        if (existing === null) {
          throw makeAppError("NOT_FOUND", `目标专题「${topicKey}」已不存在，未保存裁决，原有待裁决状态已保留。`);
        }
        live = {
          exists: true,
          body: existing.parsed.body ?? "",
          revision: existing.revision,
          comparableRevision: existing.revision,
          maxChars: null,
          topicKey,
          existing,
        };
      } else {
        throw makeAppError("INVALID_STATE", `不支持的冲突目标类型：${String(detail.kind)}`);
      }

      // 2) 校验调用方核对时的版本是否仍与真实磁盘版本一致；同时检测同 operationId 崩溃恢复场景
      const explicitOpId = nonEmptyString(payload.operationId);
      const operationId = explicitOpId ?? nextOpId("ag-conflict-resolve");
      const safeOp = operationId.replace(/[^\x21-\x7e]/g, "_");
      const applyOpId = `ag-conflict-apply-${safeOp}`.slice(0, 128);
      const shouldApplyWrite = storeResolution !== "keep-current" && storeResolution !== "defer";

      const originalComparable = extractComparableRevision(detail.currentRevision ?? null);
      const driftedSinceConflict = live.comparableRevision !== originalComparable;

      // 崩溃恢复检测：若正文已由同 operationId 对应的 applyOpId 成功落盘但在写冲突账本前中断，
      // 无论重试携带的是原 expectedRev 还是刷新后的 expectedRev，均识别为已落盘并跳过重复写盘。
      let alreadyAppliedOnDisk = false;
      if (shouldApplyWrite && explicitOpId !== null) {
        const applied = await hasAppliedConflictOp(realRoot, {
          scopeId,
          kind: detail.kind,
          ownerScope: detail.kind === "topic" ? live.existing?.ownerScope : scopeId,
          applyOpId,
          liveComparableRev: live.comparableRevision,
        });
        if (applied) {
          let planned = null;
          try {
            planned = computeConflictResolution({
              kind: detail.kind,
              base: detail.base ?? null,
              current: detail.current ?? "",
              proposed: detail.proposed ?? "",
              latestCurrent: detail.current ?? "",
              maxChars: live.maxChars ?? null,
              resolution: storeResolution,
              ...(storeResolution === "manual" ? { manualBody: payload.manualBody } : {}),
            });
          } catch {
            planned = null;
          }
          const expectedMerged = planned?.status === "resolved" && typeof planned.merged === "string"
            ? planned.merged
            : (storeResolution === "manual"
                ? payload.manualBody
                : (storeResolution === "accept-proposed" ? (detail.proposed ?? "") : null));
          if (typeof expectedMerged === "string" && live.body === expectedMerged) {
            alreadyAppliedOnDisk = true;
          }
        }
      }

      if (!alreadyAppliedOnDisk) {
        if (payload.expectedRev !== undefined) {
          const expectedComparable = extractComparableRevision(payload.expectedRev);
          if (live.comparableRevision !== expectedComparable) {
            throw makeAppError(
              "REVISION_CONFLICT",
              "内容在您确认期间已有更新，请刷新后重新核对再裁决。",
              { currentRevision: live.revision, latestCurrent: live.body },
            );
          }
        } else if (driftedSinceConflict) {
          throw makeAppError(
            "REVISION_CONFLICT",
            "内容在冲突记录之后已有新写入，请刷新并携带最新修订号确认后再裁决。",
            { currentRevision: live.revision, latestCurrent: live.body },
          );
        }
      }

      // 3) 通过 applyWrite 回调在 conflictStore 标记 resolved/解冻之前先执行 CAS 正文落盘
      const applyWrite = shouldApplyWrite
        ? async (merged) => {
            if (alreadyAppliedOnDisk) {
              return live.revision ?? null;
            }
            if (detail.kind === "persona") {
              try {
                const committed = await live.personaAdapter.commit({
                  operationId: applyOpId,
                  changes: [{ kind: "persona", text: merged, expectedRevision: live.revision }],
                });
                return committed.changes?.[0]?.afterRevision ?? null;
              } catch (err) {
                if (err?.code === "REVISION_CONFLICT") {
                  const after = await live.personaAdapter.read();
                  if ((after.text ?? "") === merged) return after.revision ?? null;
                }
                throw err;
              }
            }
            if (detail.kind === "core") {
              try {
                const committed = await live.service.mutate({
                  operationId: applyOpId,
                  changes: [{ kind: "core", text: merged, expectedRevision: live.revision }],
                });
                return committed.changes?.[0]?.afterRevision ?? null;
              } catch (err) {
                if (err?.code === "REVISION_CONFLICT") {
                  const after = await live.service.readCore();
                  if ((after.text ?? "") === merged) return after.revision ?? null;
                }
                throw err;
              }
            }
            const { ownerScope, revision: currentRevision, parsed } = live.existing;
            const extra = extractTopicExtra(parsed.meta);
            const fileStore = await openTopicFileStore(realRoot, ownerScope);
            try {
              const committed = await fileStore.commit({
                operationId: applyOpId,
                changes: [{
                  kind: "topic",
                  key: live.topicKey,
                  expectedRevision: currentRevision,
                  topic: {
                    title: parsed.meta.title,
                    summary: parsed.meta.summary,
                    updated: now().toISOString(),
                    body: merged,
                    group: parsed.group,
                    pinned: parsed.pinned,
                    ...(parsed.meta.archivedAt ? { archivedAt: parsed.meta.archivedAt } : {}),
                    ...(parsed.retention ? { retention: parsed.retention } : {}),
                    ...(parsed.archiveOrigin ? { archiveOrigin: parsed.archiveOrigin } : {}),
                    ...(parsed.meta.indexVisibility ? { indexVisibility: parsed.meta.indexVisibility } : {}),
                    ...(parsed.meta.groupLocked === "true" ? { groupLocked: true } : {}),
                    ...(Object.keys(extra).length > 0 ? { extra } : {}),
                  },
                }],
              });
              return committed.changes?.[0]?.afterRevision ?? null;
            } catch (err) {
              if (err?.code === "REVISION_CONFLICT") {
                const after = await readExistingTopicRaw(realRoot, scopeId, live.topicKey);
                if (after && (after.parsed.body ?? "") === merged) return after.revision ?? null;
              }
              throw err;
            }
          }
        : undefined;

      const resolvedLatestCurrent = alreadyAppliedOnDisk ? (detail.current ?? "") : live.body;
      const resolvedLatestRev = alreadyAppliedOnDisk ? originalComparable : live.comparableRevision;
      const resolved = await conflictStore.resolveCandidate({
        scopeId,
        candidateId,
        resolution: storeResolution,
        ...(storeResolution === "manual" ? { manualBody: payload.manualBody } : {}),
        latestCurrent: resolvedLatestCurrent,
        latestRevision: resolvedLatestRev,
        ...(!alreadyAppliedOnDisk && driftedSinceConflict && live.comparableRevision !== null ? {
          reviewedRevision: live.comparableRevision,
          reviewedCurrent: live.body,
        } : {}),
        ...(live.maxChars !== null ? { maxChars: live.maxChars } : {}),
        ...(applyWrite ? { applyWrite } : {}),
        operationId,
        actor: "antigravity-panel",
        access,
      });

      if (resolved?.status === "stale") {
        if (resolved.reason === "missing-base" || resolved.reason === "ambiguous-alignment") {
          throw makeAppError(
            "UNSUPPORTED",
            "该冲突缺少共同基准或段落结构已重排，无法自动执行「两边都不用」，请改用「保留当前」或「自己合并修改」。",
            { reason: resolved.reason },
          );
        }
        throw makeAppError(
          "REVISION_CONFLICT",
          "内容在冲突记录之后已有新写入，请刷新后重新核对差异再裁决。",
          { currentRevision: live.revision, latestCurrent: live.body, reason: resolved.reason ?? "stale" },
        );
      }
      if (resolved?.status === "budget-exceeded") {
        throw makeAppError(
          "BUDGET_EXCEEDED",
          "合并后的正文超出了容量上限，未保存修改，原有冻结与待裁决状态已保留。",
          { actualChars: resolved.actualChars ?? null, maxChars: resolved.maxChars ?? live.maxChars },
        );
      }

      return resolved;
    });

    return { ok: true, result, snapshot: await getSnapshot({ scopeId }) };
  }

  // ------------------------------------------------------------------
  // Action 16: updateSharing
  // ------------------------------------------------------------------
  async function updateSharing(payload = {}) {
    assertPanelWriteAllowed();
    const { dataRoot } = await resolveActiveDataRoot();
    const action = nonEmptyString(payload.action);
    if (!action || !SHARING_ACTIONS.has(action)) {
      throw makeAppError("INVALID_INPUT", "不支持的共享授权操作类型。");
    }

    const [{ computeLibraryId }, { createBindingStore, VALID_HOSTS }] = await Promise.all([
      loadMod("src/host/dsh-access.mjs"),
      loadMod("src/storage/binding-store.mjs"),
    ]);

    let syncedDefaultPersona = undefined;

    await runShortTx(dataRoot, async (realRoot) => {
      const libraryId = await computeLibraryId(realRoot);
      const store = createBindingStore({
        libraryId,
        dataRoot: realRoot,
        nowIso: () => now().toISOString(),
      });
      const actorId = "antigravity-panel";

      if (action === "toggle-grant") {
        const personaId = nonEmptyString(payload.personaId);
        if (!personaId) throw makeAppError("INVALID_INPUT", "缺少 personaId。");
        if (typeof payload.granted !== "boolean") throw makeAppError("INVALID_INPUT", "granted 必须是布尔值。");
        if (payload.host !== undefined && payload.host !== null && !VALID_HOSTS.includes(payload.host)) {
          throw makeAppError("INVALID_INPUT", "host 参数无效，仅支持 dsh 或 antigravity。");
        }
        if (payload.expectedEpoch !== undefined && payload.expectedEpoch !== null
          && (!Number.isInteger(payload.expectedEpoch) || payload.expectedEpoch < 0)) {
          throw makeAppError("INVALID_INPUT", "expectedEpoch 必须是非负整数。");
        }
        const expectedEpoch = Number.isInteger(payload.expectedEpoch) ? payload.expectedEpoch : null;
        const targetHost = VALID_HOSTS.includes(payload.host) ? payload.host : null;
        const targetWorkspace = nonEmptyString(payload.workspacePath);
        const hasHostTarget = targetHost !== null || (Array.isArray(payload.hosts) && payload.hosts.length > 0);
        if (!payload.granted && hasHostTarget && targetWorkspace !== null) {
          throw makeAppError(
            "INVALID_INPUT",
            "存储授权模型不支持同时撤销单个宿主与单个工作区，请分别撤销宿主授权或工作区授权。",
          );
        }
        const localIds = (await listPersonaIdsReadOnly(realRoot))
          .filter((pid) => pid.toLowerCase() !== "global");
        const epochOpt = expectedEpoch !== null ? { expectedEpoch } : {};
        const operations = [];

        if (targetHost !== null) {
          // 局部单宿主增量语义：锁内仅修改目标宿主，完整保留另一宿主、workspaces 白名单与 revokedWorkspaces
          if (payload.granted) {
            operations.push({
              op: "patch",
              personaId,
              addHosts: [targetHost],
              ...epochOpt,
            });
          } else {
            operations.push({
              op: "revoke",
              personaId,
              host: targetHost,
              ...(targetWorkspace !== null ? { workspacePath: targetWorkspace } : {}),
              ...epochOpt,
            });
          }
        } else if (payload.granted) {
          const hosts = Array.isArray(payload.hosts) && payload.hosts.length > 0
            ? [...new Set(payload.hosts.filter((h) => VALID_HOSTS.includes(h)))]
            : [...VALID_HOSTS];
          const resolvedHosts = hosts.length > 0 ? hosts : [...VALID_HOSTS];
          operations.push({
            op: "set",
            personaId,
            granted: true,
            hosts: resolvedHosts,
            ...(payload.workspaces !== undefined
              ? { workspaces: payload.workspaces }
              : { preserveWorkspaces: true }),
            preserveSeedHostWhenWasEmpty: true,
            ...epochOpt,
          });
        } else if (Array.isArray(payload.hosts) && payload.hosts.length > 0) {
          const revokeHosts = [...new Set(payload.hosts.filter((h) => VALID_HOSTS.includes(h)))];
          if (revokeHosts.length === 0) {
            throw makeAppError("INVALID_INPUT", "hosts 包含无效的宿主标识。");
          }
          for (let ri = 0; ri < revokeHosts.length; ri += 1) {
            operations.push({
              op: "revoke",
              personaId,
              host: revokeHosts[ri],
              ...(targetWorkspace !== null ? { workspacePath: targetWorkspace } : {}),
              ...(ri === 0 ? epochOpt : {}),
            });
          }
        } else {
          operations.push({
            op: "revoke",
            personaId,
            ...(targetWorkspace !== null ? { workspacePath: targetWorkspace } : {}),
            ...epochOpt,
          });
        }

        await store.mutateGrantsAtomic({
          seedLocalPersonas: localIds,
          seedHost: "dsh",
          operations,
          actorId,
        });
      } else if (action === "set-workspace-default") {
        const host = VALID_HOSTS.includes(payload.host) ? payload.host : "antigravity";
        const workspacePath = nonEmptyString(payload.workspacePath);
        if (!workspacePath) throw makeAppError("INVALID_INPUT", "缺少工作区路径 workspacePath。");
        const personaId = payload.personaId === null ? null : nonEmptyString(payload.personaId);
        if (personaId !== null) {
          const existingPersonas = await listPersonaIdsReadOnly(dataRoot);
          if (existingPersonas.length > 0 && !existingPersonas.includes(personaId)) {
            throw makeAppError("NOT_FOUND", `人设卡「${personaId}」在当前记忆库中不存在，请刷新页面后重新选择。`, { personaId });
          }
        }
        await store.setWorkspaceDefault({ host, workspacePath, personaId, actorId });
      } else if (action === "remove-workspace-default") {
        const host = VALID_HOSTS.includes(payload.host) ? payload.host : "antigravity";
        const workspacePath = nonEmptyString(payload.workspacePath);
        if (!workspacePath) throw makeAppError("INVALID_INPUT", "缺少工作区路径 workspacePath。");
        await store.setWorkspaceDefault({ host, workspacePath, remove: true, actorId });
      } else if (action === "set-global-default") {
        const host = VALID_HOSTS.includes(payload.host) ? payload.host : "antigravity";
        const personaId = payload.personaId === null || payload.personaId === "" ? null : nonEmptyString(payload.personaId);
        if (personaId !== null) {
          const existingPersonas = await listPersonaIdsReadOnly(dataRoot);
          if (existingPersonas.length > 0 && !existingPersonas.includes(personaId)) {
            throw makeAppError("NOT_FOUND", `人设卡「${personaId}」在当前记忆库中不存在，请刷新页面后重新选择。`, { personaId });
          }
        }
        await store.setGlobalDefault({ host, personaId, actorId });
        if (host === "antigravity") {
          syncedDefaultPersona = personaId;
        }
      }
    });

    if (syncedDefaultPersona !== undefined) {
      await writeConfigFile({ defaultPersona: syncedDefaultPersona });
      await triggerReload(["defaultPersona"]);
    } else {
      await triggerReload([]);
    }
    return { ok: true, snapshot: await getSnapshot({ scopeId: nonEmptyString(payload.scopeId) ?? nonEmptyString(payload.personaId) ?? undefined }) };
  }

  // ------------------------------------------------------------------
  // Action 17: saveSettings
  // ------------------------------------------------------------------
  async function saveSettings(payload = {}) {
    const patch = {};
    const changedKeys = [];

    if (payload.dataRoot !== undefined) {
      const nextRoot = nonEmptyString(payload.dataRoot);
      if (nextRoot === null || !path.isAbsolute(nextRoot)) {
        throw makeAppError("INVALID_INPUT", "dataRoot 必须是非空绝对路径。");
      }
      patch.dataRoot = nextRoot;
      changedKeys.push("dataRoot");
    }

    if (payload.writeMode !== undefined) {
      if (payload.writeMode !== "controlled" && payload.writeMode !== "read-only") {
        throw makeAppError("INVALID_INPUT", "writeMode 仅支持 controlled 或 read-only。");
      }
      patch.writeMode = payload.writeMode;
      // Older configs may carry the boolean alias, which otherwise overrides read-only.
      if (payload.writeMode === "read-only") patch.writeEnabled = false;
      changedKeys.push("writeMode");
    }

    if (payload.toolMode !== undefined) {
      if (!TOOL_MODES.has(payload.toolMode)) {
        throw makeAppError("INVALID_INPUT", "toolMode 仅支持 full、standard 或 lite。");
      }
      patch.toolMode = payload.toolMode;
      changedKeys.push("toolMode");
    }

    if (payload.l2Enabled !== undefined) {
      if (typeof payload.l2Enabled !== "boolean") {
        throw makeAppError("INVALID_INPUT", "l2Enabled 必须是布尔值。");
      }
      patch.l2Enabled = payload.l2Enabled;
      changedKeys.push("l2Enabled");
    }

    if (payload.defaultPersona !== undefined) {
      if (payload.defaultPersona === null || payload.defaultPersona === "") {
        patch.defaultPersona = null;
      } else {
        const pid = nonEmptyString(payload.defaultPersona);
        if (!pid) throw makeAppError("INVALID_INPUT", "defaultPersona 必须是非空字符串或 null。");
        const { validatePersonaId } = await loadMod("src/storage/binding-store.mjs");
        validatePersonaId(pid);
        patch.defaultPersona = pid;
      }
      changedKeys.push("defaultPersona");
    }

    if (payload.minSimilarity !== undefined) {
      if (typeof payload.minSimilarity !== "number" || !Number.isFinite(payload.minSimilarity)
        || payload.minSimilarity < 0 || payload.minSimilarity > 1) {
        throw makeAppError("INVALID_INPUT", "minSimilarity 必须是 0 到 1 之间的数值。");
      }
      patch.minSimilarity = payload.minSimilarity;
    }

    if (payload.sparkBudgets !== undefined) {
      const input = payload.sparkBudgets;
      if (!isPlainRecord(input)) throw makeAppError("INVALID_INPUT", "请检查闪回预算。");
      const budgets = sparkBudgetSettings(payload);
      if (Object.keys(budgets).some(key => budgets[key] !== input[key])) {
        throw makeAppError("INVALID_INPUT", "闪回预算超出范围，请检查卡片数量和字数。");
      }
      patch.sparkBudgets = budgets;
      changedKeys.push("sparkBudgets");
    }
    if (payload.personaMaxChars !== undefined) {
      if (payload.personaMaxChars === null) {
        patch.personaMaxChars = null;
      } else if (!Number.isInteger(payload.personaMaxChars)
        || payload.personaMaxChars < 1 || payload.personaMaxChars > MAX_PERSONA_HARD_LIMIT) {
        throw makeAppError("INVALID_INPUT", `personaMaxChars 必须是 1 到 ${MAX_PERSONA_HARD_LIMIT} 之间的整数或 null。`);
      } else {
        patch.personaMaxChars = payload.personaMaxChars;
      }
      changedKeys.push("personaMaxChars");
    }

    const effectiveSettings = currentRuntimeSettings();
    const targetRoot = patch.dataRoot ?? effectiveSettings.dataRoot;
    const targetWriteMode = patch.writeMode ?? normalizeWriteModeFlag(effectiveSettings);
    const samePath = (a, b) => {
      if (!a || !b) return false;
      const ra = path.resolve(a);
      const rb = path.resolve(b);
      return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
    };
    const rootChanged = patch.dataRoot !== undefined && !samePath(effectiveSettings.dataRoot, patch.dataRoot);

    // 核对当前来源库身份：防止旧面板或跨窗口配置已被切换（含切到空目录/0.6旧库/缺失目录）时盲目切库或改写设置。
    const hasExpectedLib = payload.expectedLibraryId !== undefined && payload.expectedLibraryId !== null;
    if (hasExpectedLib && (typeof payload.expectedLibraryId !== "string" || payload.expectedLibraryId.trim().length === 0)) {
      throw makeAppError("INVALID_INPUT", "expectedLibraryId 必须是非空字符串。");
    }
    const guardExpectedLib = hasExpectedLib ? payload.expectedLibraryId : observedLibraryId;
    if (guardExpectedLib !== null) {
      let currentLibId = null;
      if (effectiveSettings.dataRoot) {
        const [{ inspectLibrary }, { computeLibraryId }] = await Promise.all([
          loadMod("src/storage/version-guard.mjs"),
          loadMod("src/host/dsh-access.mjs"),
        ]);
        let inspectedCurrent = null;
        try { inspectedCurrent = await inspectLibrary(effectiveSettings.dataRoot); } catch { inspectedCurrent = null; }
        if (inspectedCurrent?.kind === "v07") {
          currentLibId = await computeLibraryId(inspectedCurrent.root);
        }
      }
      if (currentLibId !== guardExpectedLib) {
        throw makeAppError(
          "LIBRARY_CHANGED",
          hasExpectedLib
            ? "当前连接的记忆库已切换为另一份库，本次设置修改已拦截；请刷新面板核对当前库后再操作。"
            : "当前连接的记忆库已被其他窗口切换，本次设置修改已拦截；请刷新面板核对当前库后再操作。",
          { expectedLibraryId: guardExpectedLib, actualLibraryId: currentLibId },
        );
      }
    }

    let inspectedTarget = null;
    if (targetRoot) {
      const { inspectLibrary, UPGRADE_REQUIRED_CODE } = await loadMod("src/storage/version-guard.mjs");
      try {
        inspectedTarget = await inspectLibrary(targetRoot);
      } catch {
        inspectedTarget = null;
      }
      if (targetWriteMode === "controlled" && inspectedTarget
        && (inspectedTarget.kind === "legacy-0.6" || inspectedTarget.kind === "upgrade-incomplete")) {
        throw makeAppError(
          UPGRADE_REQUIRED_CODE,
          "目标目录为 0.6 旧版记忆库，禁止开启受控写入；请先复制升级为独立 0.7 库。",
        );
      }
    }
    if (payload.connectExisting === true && !["v07", "legacy-0.6"].includes(inspectedTarget?.kind)) {
      throw makeAppError("INVALID_INPUT", "这里没有找到可用的 Shiori 记忆库。请核对目录，或选择新建独立库。");
    }
    // R4 保护：
    // 1) 切换记忆库目录（rootChanged）时，绝不把旧库表单里的 defaultPersona 写入目标库，
    //    改为只读读取目标库自身的 antigravity globalDefault 供本端配置与面板展示；
    // 2) 未切换目录时，仅当用户实际修改了 defaultPersona 才同步目标库：
    //    - 目标为只读模式时拒绝改写目标库默认卡；
    //    - 非空默认卡必须实际存在于目标库人设清单中；
    //    - 仅调整 writeMode/toolMode/l2Enabled 且 defaultPersona 未变时不触碰目标库磁盘。
    if (rootChanged) {
      let targetGlobalDefault = null;
      if (inspectedTarget?.kind === "v07") {
        const [{ computeLibraryId }, { createBindingStore }] = await Promise.all([
          loadMod("src/host/dsh-access.mjs"),
          loadMod("src/storage/binding-store.mjs"),
        ]);
        try {
          const libId = await computeLibraryId(inspectedTarget.root);
          if (libId) {
            const store = createBindingStore({ libraryId: libId, dataRoot: inspectedTarget.root });
            const defs = await store.getDefaults("antigravity");
            targetGlobalDefault = defs?.globalDefault ?? null;
          }
        } catch {
          targetGlobalDefault = null;
        }
      }
      patch.defaultPersona = targetGlobalDefault;
      if (!changedKeys.includes("defaultPersona")) changedKeys.push("defaultPersona");
      const saved = await writeConfigFile(patch);
      if (inspectedTarget?.kind === "v07") {
        const { computeLibraryId } = await loadMod("src/host/dsh-access.mjs");
        observedLibraryId = await computeLibraryId(inspectedTarget.root);
      } else {
        observedLibraryId = null;
      }
      await triggerReload(changedKeys);
      return { ok: true, snapshot: await getSnapshot({ scopeId: saved.defaultPersona ?? undefined }) };
    }

    let needSyncGlobalDefault = false;
    if (patch.defaultPersona !== undefined && inspectedTarget?.kind === "v07") {
      const [{ computeLibraryId }, { createBindingStore }] = await Promise.all([
        loadMod("src/host/dsh-access.mjs"),
        loadMod("src/storage/binding-store.mjs"),
      ]);
      const libId = await computeLibraryId(inspectedTarget.root);
      let currentGlobalDefault = null;
      if (libId) {
        try {
          const roStore = createBindingStore({ libraryId: libId, dataRoot: inspectedTarget.root });
          currentGlobalDefault = (await roStore.getDefaults("antigravity"))?.globalDefault ?? null;
        } catch {
          currentGlobalDefault = null;
        }
      }
      if (patch.defaultPersona !== currentGlobalDefault) {
        if (targetWriteMode === "read-only") {
          throw makeAppError(
            "READ_ONLY",
            "仅只读模式下不能修改记忆库的默认人设卡；请先切回受控双向写入后再调整默认人设。",
          );
        }
        if (patch.defaultPersona !== null) {
          const existingIds = await listPersonaIdsReadOnly(inspectedTarget.root);
          if (!existingIds.includes(patch.defaultPersona)) {
            throw makeAppError(
              "NOT_FOUND",
              `当前记忆库中不存在人设卡「${patch.defaultPersona}」，无法设为默认人设。`,
            );
          }
        }
        needSyncGlobalDefault = true;
      }
    }

    if (needSyncGlobalDefault && inspectedTarget?.kind === "v07") {
      const [{ computeLibraryId }, { createBindingStore }] = await Promise.all([
        loadMod("src/host/dsh-access.mjs"),
        loadMod("src/storage/binding-store.mjs"),
      ]);
      await runShortTx(inspectedTarget.root, async (realRoot) => {
        const libraryId = await computeLibraryId(realRoot);
        const bindingStore = createBindingStore({
          libraryId,
          dataRoot: realRoot,
          nowIso: () => now().toISOString(),
        });
        await bindingStore.setGlobalDefault({
          host: "antigravity",
          personaId: patch.defaultPersona,
          actorId: "antigravity-panel",
        });
      });
    }

    const saved = await writeConfigFile(patch);
    await triggerReload(changedKeys);

    return { ok: true, snapshot: await getSnapshot({ scopeId: nonEmptyString(payload.scopeId) ?? saved.defaultPersona ?? undefined }) };
  }

  // ------------------------------------------------------------------
  // Action dispatcher
  // ------------------------------------------------------------------
  async function handleAction(action, payload = {}) {
    if (typeof action !== "string" || action.length === 0) {
      throw makeAppError("INVALID_INPUT", "缺少操作名 action。");
    }
    const body = payload === undefined || payload === null ? {} : payload;
    if (!isPlainRecord(body)) {
      throw makeAppError("INVALID_INPUT", "操作参数 payload 必须是 JSON 对象。");
    }

    return actionLibraryContext.run({ expectedLibraryId: body.expectedLibraryId }, () => {
      switch (action) {
        case "getSnapshot":
          return getSnapshot(body);
        case "initLibrary":
          return initLibrary(body);
        case "upgradeCopy":
          return upgradeCopy(body);
        case "createPersona":
          return mutatePersona(body, { createOnly: true });
        case "savePersona":
          return mutatePersona(body, { createOnly: false });
        case "saveCore":
          return saveCore(body);
        case "createTopic":
          return createTopic(body);
        case "saveTopic":
          return saveTopic(body);
        case "archiveTopic":
          return archiveTopic(body);
        case "createGroup":
          return createGroup(body);
        case "saveSpark":
          return saveSpark(body);
        case "updateSpark":
          return updateSpark(body);
        case "linkSpark":
          return linkSpark(body);
        case "unlinkSpark":
          return unlinkSpark(body);
        case "resolveConflict":
          return resolveConflict(body);
        case "updateSharing":
          return updateSharing(body);
        case "saveSettings":
          return saveSettings(body);
        default:
          throw makeAppError("INVALID_INPUT", `未知的面板操作：${action}`);
      }
    });
  }

  return Object.freeze({
    handleAction,
    getConfigPath: currentConfigPath,
    getSuggestedDataRoot: currentSuggestedDataRoot,
    getRuntimeEnv: () => ({ ...runtimeEnv }),
  });
}

export default createAppBackend;

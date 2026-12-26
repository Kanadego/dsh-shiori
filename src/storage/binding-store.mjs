// Shiori 0.7-02 · 独立可持久化的会话绑定、共享授权与工作区默认存储。
//
// 职责与隔离边界：
// - 独立于 0.6 正文（persona/scopes/sparks）、偏好配置与 stateRoot；
// - 共享授权（grants）与撤权代次（epoch）按真实物理库路径/libraryId 共享，
//   同一物理库的不同 Profile（不同 stateRoot）与不同宿主共用同一把文件锁与授权真值；
// - 宿主默认卡（globalDefault / workspaceDefaults）按宿主（dsh / antigravity）区分；
// - 逻辑会话绑定按 (libraryId, host, storeId, sessionId) 隔离，独立存储中的同名会话
//   互不碰撞；首次竞争创建通过 withLock 原子 create-if-absent，绝不重复绑定或覆盖；
// - 路径归一化复用 storage/path-canon.mjs，覆盖 Windows Junction、symlink 与大小写折叠；
// - 每次读取直接从磁盘核验，不用内存缓存绕过撤权；JSON/UTF-8 损坏 fail-closed。

import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { invalidInput, invalidState, revisionConflict } from "./errors.mjs";
import { atomicReplace, decodeUtf8Strict, hasLoneSurrogate, readFileOrNull } from "./fsutil.mjs";
import { withLock } from "./lockfile.mjs";
import { comparableRoot, resolveWithLinks } from "./path-canon.mjs";
import { validateScopeId } from "./paths.mjs";

export const VALID_HOSTS = Object.freeze(["dsh", "antigravity"]);

const GRANTS_FILE = "grants.json";

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalidInput(`${field} must be a non-empty string`, { field, received: typeof value });
  }
  if (hasLoneSurrogate(value)) {
    throw invalidInput(`${field} contains lone surrogate code units`, { field });
  }
  return value;
}

export function validateHostName(host) {
  if (typeof host !== "string" || !VALID_HOSTS.includes(host)) {
    throw invalidInput(`host must be one of ${VALID_HOSTS.join(", ")}, got ${JSON.stringify(host)}`, { host });
  }
  return host;
}

export function validatePersonaId(personaId, { allowNull = false } = {}) {
  if (personaId === null) {
    if (allowNull) return null;
    throw invalidInput("personaId must not be null", {});
  }
  if (typeof personaId !== "string" || personaId.length === 0) {
    throw invalidInput("personaId must be a non-empty string", { received: typeof personaId });
  }
  if (personaId.toLowerCase() === "global") {
    throw invalidInput(`personaId "${personaId}" is reserved; use null for global blank default`, { personaId });
  }
  return validateScopeId(personaId);
}

/**
 * 剥离 Windows 扩展长度前缀（\\?\D:\... 或 \\?\UNC\...），便于统一规范化。
 */
function stripWindowsExtendedPrefix(rawPath) {
  if (process.platform !== "win32") return rawPath;
  if (/^\\\\\?\\[A-Za-z]:[\\/]/.test(rawPath)) {
    return rawPath.slice(4);
  }
  if (/^\\\\\?\\UNC\\/i.test(rawPath)) {
    return `\\\\${rawPath.slice(8)}`;
  }
  return rawPath;
}

/**
 * 归一化工作区或库根路径（覆盖 Windows Junction、symlink、相对段、尾随分隔符与大小写）。
 */
export function normalizeWorkspacePath(rawPath, field = "workspacePath") {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.includes("\0")) {
    throw invalidInput(`${field} must be a non-empty path string without NUL bytes`, { field });
  }
  if (hasLoneSurrogate(rawPath)) {
    throw invalidInput(`${field} contains lone surrogate code units`, { field });
  }
  const trimmed = rawPath.trim();
  if (trimmed !== rawPath || trimmed.length === 0) {
    throw invalidInput(`${field} must not have surrounding whitespace`, { field });
  }
  const unprefixed = stripWindowsExtendedPrefix(rawPath);
  if (!path.isAbsolute(unprefixed)) {
    throw invalidInput(`${field} must be an absolute path, got ${JSON.stringify(rawPath)}`, { field });
  }
  const resolved = resolveWithLinks(unprefixed, (msg) => invalidInput(msg, { field, path: rawPath }));
  const cleaned = stripWindowsExtendedPrefix(resolved);
  return comparableRoot(cleaned);
}

/**
 * 判断 canonicalTarget 是否等于 canonicalBase 或位于其路径边界内部。
 */
export function isPathWithinBoundary(canonicalBase, canonicalTarget) {
  if (canonicalBase === canonicalTarget) return true;
  if (canonicalBase === "") return true; // POSIX "/"
  const prefix = canonicalBase.endsWith(path.sep) ? canonicalBase : `${canonicalBase}${path.sep}`;
  return canonicalTarget.startsWith(prefix);
}

function stableKeyHash(...parts) {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(String(part), "utf8");
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

async function readJsonFailClosed(filePath, label) {
  const bytes = await readFileOrNull(filePath);
  if (bytes === null) return null;
  const text = decodeUtf8Strict(bytes, label);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw invalidState(`${label} contains corrupted JSON: ${error instanceof Error ? error.message : String(error)}`, {
      file: filePath,
    });
  }
  if (!isPlainObject(parsed)) {
    throw invalidState(`${label} must be a JSON object`, { file: filePath });
  }
  return parsed;
}

async function writeJsonAtomic(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await atomicReplace(filePath, Buffer.from(`${JSON.stringify(data, null, 2)}\n`, "utf8"));
}

function normalizeHostsList(hosts) {
  if (hosts === undefined || hosts === null) return [...VALID_HOSTS];
  if (!Array.isArray(hosts) || hosts.length === 0) {
    throw invalidInput("hosts must be a non-empty array when provided", { hosts });
  }
  const seen = new Set();
  const out = [];
  for (const host of hosts) {
    validateHostName(host);
    if (!seen.has(host)) {
      seen.add(host);
      out.push(host);
    }
  }
  return out.sort();
}

function normalizeWorkspacesFilter(workspaces) {
  if (workspaces === undefined || workspaces === null) return null;
  if (!Array.isArray(workspaces)) {
    throw invalidInput("workspaces must be null or an array of absolute paths", {});
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < workspaces.length; i += 1) {
    const canonical = normalizeWorkspacePath(workspaces[i], `workspaces[${i}]`);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out.sort();
}

function arraysEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const RESERVED_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasOwnKey(obj, key) {
  return Object.hasOwn(obj, key);
}

function setOwnKey(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNonEmptyPathArray(value) {
  return Array.isArray(value) && value.every((item) =>
    typeof item === "string" && item.length > 0 && !item.includes("\0") && !hasLoneSurrogate(item));
}

function validateGrantsDoc(doc, expectedLibraryId, filePath) {
  if (doc.schemaVersion !== 1 || doc.libraryId !== expectedLibraryId || !isPlainObject(doc.personas)) {
    throw invalidState("grants.json schema mismatch or libraryId mismatch", {
      file: filePath,
      expectedLibraryId,
      actualLibraryId: doc.libraryId ?? null,
    });
  }
  for (const [personaId, entry] of Object.entries(doc.personas)) {
    if (RESERVED_PROTO_KEYS.has(personaId)
      || !isPlainObject(entry)
      || typeof entry.granted !== "boolean"
      || !Number.isInteger(entry.epoch)
      || entry.epoch < 0
      || !isStringArray(entry.hosts)
      || entry.hosts.some((h) => !VALID_HOSTS.includes(h))
      || (entry.workspaces !== null && !isNonEmptyPathArray(entry.workspaces))
      || !isNonEmptyPathArray(entry.revokedWorkspaces)) {
      throw invalidState(`grants.json entry for "${personaId}" is corrupted`, { file: filePath, personaId });
    }
  }
  return doc;
}

function validateDefaultsDoc(doc, expectedLibraryId, expectedHost, filePath) {
  if (doc.schemaVersion !== 1
    || doc.libraryId !== expectedLibraryId
    || doc.host !== expectedHost
    || (doc.globalDefault !== null && typeof doc.globalDefault !== "string")
    || !Array.isArray(doc.workspaces)
    || doc.workspaces.some((w) => !isPlainObject(w)
      || typeof w.workspace !== "string"
      || w.workspace.length === 0
      || (w.canonicalPath !== undefined && typeof w.canonicalPath !== "string")
      || (w.personaId !== null && typeof w.personaId !== "string"))) {
    throw invalidState(`defaults(${expectedHost}).json schema mismatch`, { file: filePath });
  }
  return doc;
}

function validateBindingsDoc(doc, expectedLibraryId, expectedHost, expectedStoreId, filePath) {
  if (doc.schemaVersion !== 1
    || doc.libraryId !== expectedLibraryId
    || doc.host !== expectedHost
    || doc.storeId !== expectedStoreId
    || !isPlainObject(doc.sessions)) {
    throw invalidState("session bindings file schema mismatch", { file: filePath });
  }
  for (const [sessionKey, entry] of Object.entries(doc.sessions)) {
    if (RESERVED_PROTO_KEYS.has(sessionKey)
      || !isPlainObject(entry)
      || entry.libraryId !== expectedLibraryId
      || entry.host !== expectedHost
      || entry.storeId !== expectedStoreId
      || entry.sessionId !== sessionKey
      || (entry.personaId !== null && (typeof entry.personaId !== "string" || entry.personaId.length === 0))
      || entry.scopeId !== entry.personaId
      || !Number.isInteger(entry.boundEpoch)
      || entry.boundEpoch < 0
      || typeof entry.workspaceKind !== "string"
      || !["none", "single", "multi"].includes(entry.workspaceKind)
      || !isNonEmptyPathArray(entry.workspaceCanonicalPaths)
      || !isNonEmptyPathArray(entry.matchedCanonicalPaths)) {
      throw invalidState(`session bindings entry for "${sessionKey}" is corrupted`, {
        file: filePath,
        sessionId: sessionKey,
      });
    }
  }
  return doc;
}

/**
 * 解析单条工作区路径在 defaults.workspaces 中的最深路径边界匹配。
 * 若多个条目归一化后在相同最大边界长度对应不同人设（别名映射冲突），报告 conflict。
 */
function matchSingleCanonicalWorkspace(canonicalTarget, entries) {
  let bestLen = -1;
  let matched = [];
  for (const entry of entries) {
    let entryCanonical;
    try {
      entryCanonical = normalizeWorkspacePath(entry.workspace, "defaults.workspaces[].workspace");
    } catch {
      // 存储条目损坏时不猜测私有卡：直接报冲突/无效
      return { status: "conflict", reason: "invalid-stored-workspace-entry", personaId: null, matchedCanonical: null };
    }
    if (isPathWithinBoundary(entryCanonical, canonicalTarget)) {
      if (entryCanonical.length > bestLen) {
        bestLen = entryCanonical.length;
        matched = [{ canonical: entryCanonical, personaId: entry.personaId }];
      } else if (entryCanonical.length === bestLen) {
        matched.push({ canonical: entryCanonical, personaId: entry.personaId });
      }
    }
  }
  if (matched.length === 0) {
    return { status: "unmapped", reason: "workspace-unmapped", personaId: null, matchedCanonical: null };
  }
  const distinctPersonas = new Set(matched.map((m) => m.personaId));
  if (distinctPersonas.size > 1) {
    return { status: "conflict", reason: "workspace-mapping-conflict", personaId: null, matchedCanonical: null };
  }
  return {
    status: "mapped",
    reason: "workspace-matched",
    personaId: matched[0].personaId,
    matchedCanonical: matched[0].canonical,
  };
}

/**
 * 创建独立于 0.6 正文、偏好和 stateRoot 的绑定与授权持久化存储。
 *
 * @param {object} options
 * @param {string} options.libraryId 逻辑库标识（必填非空）
 * @param {string} [options.dataRoot] 物理库根目录（会通过 Junction/symlink 归一化）
 * @param {string} [options.sharedRoot] 共享授权存储根（不传时优先使用 <realDataRoot>/.shiori-binding/<libKey>，再回退 bindingRoot）
 * @param {string} [options.localRoot] 本地宿主默认卡与会话绑定存储根（默认 bindingRoot 或 sharedDir）
 * @param {string} [options.bindingRoot] 独立绑定根目录（不写入 dataRoot 时使用）
 * @param {() => string} [options.nowIso]
 */
export function createBindingStore({
  libraryId,
  dataRoot = null,
  sharedRoot = null,
  localRoot = null,
  bindingRoot = null,
  nowIso = () => new Date().toISOString(),
} = {}) {
  requireNonEmptyString(libraryId, "libraryId");

  const canonicalDataRoot = dataRoot !== null && dataRoot !== undefined
    ? normalizeWorkspacePath(dataRoot, "dataRoot")
    : null;

  const resolvedBindingRoot = bindingRoot !== null && bindingRoot !== undefined
    ? normalizeWorkspacePath(bindingRoot, "bindingRoot")
    : null;
  const resolvedSharedRoot = sharedRoot !== null && sharedRoot !== undefined
    ? normalizeWorkspacePath(sharedRoot, "sharedRoot")
    : null;
  const resolvedLocalRoot = localRoot !== null && localRoot !== undefined
    ? normalizeWorkspacePath(localRoot, "localRoot")
    : null;

  if (canonicalDataRoot === null && resolvedBindingRoot === null && resolvedSharedRoot === null) {
    throw invalidInput("createBindingStore requires at least one of dataRoot, bindingRoot, or sharedRoot", {});
  }

  const libraryScopeKey = stableKeyHash(libraryId, canonicalDataRoot ?? "");

  // 共享授权目录：同一物理库的不同 Profile（不同 stateRoot）必须指向同一目录与同一锁。
  const sharedDir = resolvedSharedRoot !== null
    ? path.join(resolvedSharedRoot, "libraries", libraryScopeKey)
    : canonicalDataRoot !== null
      ? path.join(canonicalDataRoot, ".shiori-binding", libraryScopeKey)
      : path.join(resolvedBindingRoot, "shared", libraryScopeKey);

  // 宿主默认卡与会话绑定目录：允许按 Profile/宿主配置区分，不写入 0.6 正文或 stateRoot。
  const localDir = resolvedLocalRoot !== null
    ? path.join(resolvedLocalRoot, "libraries", libraryScopeKey)
    : resolvedBindingRoot !== null
      ? path.join(resolvedBindingRoot, "local", libraryScopeKey)
      : sharedDir;

  const grantsFile = path.join(sharedDir, GRANTS_FILE);
  const defaultsFileFor = (host) => path.join(localDir, "defaults", `${host}.json`);
  const bindingsFileFor = (host, storeId) => path.join(
    localDir,
    "bindings",
    `${stableKeyHash(libraryId, host, storeId)}.json`,
  );

  function emptyGrantsDoc() {
    return {
      schemaVersion: 1,
      libraryId,
      canonicalDataRoot,
      personas: {},
    };
  }

  function emptyDefaultsDoc(host) {
    return {
      schemaVersion: 1,
      libraryId,
      host,
      globalDefault: null,
      workspaces: [],
    };
  }

  function emptyBindingsDoc(host, storeId) {
    return {
      schemaVersion: 1,
      libraryId,
      host,
      storeId,
      sessions: {},
    };
  }

  async function withSharedLock(fn) {
    await fsp.mkdir(sharedDir, { recursive: true });
    return withLock(sharedDir, { timeoutMs: 10_000, retryMs: 50 }, fn);
  }

  async function withLocalLock(fn) {
    await fsp.mkdir(localDir, { recursive: true });
    return withLock(localDir, { timeoutMs: 10_000, retryMs: 50 }, fn);
  }

  async function readGrantsDoc() {
    const raw = await readJsonFailClosed(grantsFile, "grants.json");
    if (raw === null) return emptyGrantsDoc();
    return validateGrantsDoc(raw, libraryId, grantsFile);
  }

  async function readDefaultsDoc(host) {
    validateHostName(host);
    const file = defaultsFileFor(host);
    const raw = await readJsonFailClosed(file, `defaults(${host}).json`);
    if (raw === null) return emptyDefaultsDoc(host);
    return validateDefaultsDoc(raw, libraryId, host, file);
  }

  async function readBindingsDoc(host, storeId) {
    validateHostName(host);
    requireNonEmptyString(storeId, "storeId");
    const file = bindingsFileFor(host, storeId);
    const raw = await readJsonFailClosed(file, "bindings.json");
    if (raw === null) return emptyBindingsDoc(host, storeId);
    return validateBindingsDoc(raw, libraryId, host, storeId, file);
  }

  async function getGrant(personaId) {
    validatePersonaId(personaId);
    if (RESERVED_PROTO_KEYS.has(personaId)) return null;
    const doc = await readGrantsDoc();
    const entry = hasOwnKey(doc.personas, personaId) ? doc.personas[personaId] : null;
    return entry ? structuredClone(entry) : null;
  }

  async function listGrants() {
    const doc = await readGrantsDoc();
    return structuredClone(doc.personas);
  }

  function validateExpectedEpoch(expectedEpoch) {
    if (expectedEpoch === undefined || expectedEpoch === null) return null;
    if (!Number.isInteger(expectedEpoch) || expectedEpoch < 0) {
      throw invalidInput("expectedEpoch must be a non-negative integer", { expectedEpoch });
    }
    return expectedEpoch;
  }

  async function writeGrantsDoc(doc) {
    await writeJsonAtomic(grantsFile, doc);
  }

  function applyRevokeGrantEntry(personas, {
    personaId,
    host = null,
    canonicalWs = null,
    seedLocalHostIfAbsent = null,
    expectedEpochNum = null,
    wasEmpty = false,
    opTouched = new Set(),
    ts,
    actor,
  }) {
    const hadEntry = hasOwnKey(personas, personaId);
    const prev = hadEntry ? personas[personaId] : {
      granted: false,
      epoch: 0,
      hosts: [],
      workspaces: null,
      revokedWorkspaces: [],
      updatedAt: null,
      updatedBy: null,
    };
    const actualEpoch = (wasEmpty && !opTouched.has(personaId)) ? 0 : (hadEntry ? prev.epoch : 0);
    if (expectedEpochNum !== null && actualEpoch !== expectedEpochNum) {
      throw revisionConflict("grant epoch mismatch", {
        personaId,
        expectedEpoch: expectedEpochNum,
        actualEpoch,
      });
    }

    const nextEpoch = prev.epoch + 1;
    let nextHosts = [...prev.hosts];
    let nextWorkspaces = prev.workspaces === null ? null : [...prev.workspaces];
    const revokedWsSet = new Set(prev.revokedWorkspaces);
    let nextGranted = prev.granted;

    if (!hadEntry && seedLocalHostIfAbsent !== null && host !== null && host !== seedLocalHostIfAbsent && canonicalWs === null) {
      // 首次启用共享时，原本地可用且尚无授权记录的卡仅关闭另一宿主（如 antigravity），
      // 明确建立本地宿主（如 dsh）授权，避免把未勾选本地卡误判为两端全停。
      nextGranted = true;
      nextHosts = [seedLocalHostIfAbsent];
    } else if (host === null && canonicalWs === null) {
      nextGranted = false;
    } else {
      if (host !== null && host !== undefined) {
        nextHosts = nextHosts.filter((h) => h !== host);
        if (nextHosts.length === 0) nextGranted = false;
      }
      if (canonicalWs !== null) {
        revokedWsSet.add(canonicalWs);
        if (nextWorkspaces !== null) {
          nextWorkspaces = nextWorkspaces.filter((w) => !isPathWithinBoundary(canonicalWs, w));
          if (nextWorkspaces.length === 0) nextGranted = false;
        }
      }
    }

    const nextEntry = {
      granted: nextGranted,
      epoch: nextEpoch,
      hosts: nextHosts.sort(),
      workspaces: nextWorkspaces ? nextWorkspaces.sort() : null,
      revokedWorkspaces: [...revokedWsSet].sort(),
      updatedAt: ts,
      updatedBy: actor,
    };
    setOwnKey(personas, personaId, nextEntry);
    opTouched.add(personaId);
    return { changed: true, entry: nextEntry };
  }

  function applySetGrantEntry(personas, {
    personaId,
    granted = true,
    nextHosts,
    normalizedInputWorkspaces = null,
    preserveWorkspaces = false,
    preserveSeedHostWhenWasEmpty = false,
    expectedEpochNum = null,
    wasEmpty = false,
    seededSet = new Set(),
    seedHost = "dsh",
    opTouched = new Set(),
    ts,
    actor,
  }) {
    if (!granted) {
      return applyRevokeGrantEntry(personas, {
        personaId,
        host: null,
        canonicalWs: null,
        seedLocalHostIfAbsent: null,
        expectedEpochNum,
        wasEmpty,
        opTouched,
        ts,
        actor,
      });
    }

    const prev = hasOwnKey(personas, personaId) ? personas[personaId] : null;
    const actualEpoch = (wasEmpty && !opTouched.has(personaId)) ? 0 : (prev ? prev.epoch : 0);
    if (expectedEpochNum !== null && actualEpoch !== expectedEpochNum) {
      throw revisionConflict("grant epoch mismatch", {
        personaId,
        expectedEpoch: expectedEpochNum,
        actualEpoch,
      });
    }

    let effectiveHosts = [...nextHosts];
    if (preserveSeedHostWhenWasEmpty && wasEmpty && seededSet.has(personaId) && !effectiveHosts.includes(seedHost)) {
      effectiveHosts = [...effectiveHosts, seedHost].sort();
    }

    const prevEpoch = prev ? prev.epoch : 0;

    // preserveWorkspaces=true 且已有记录时，在存储锁内保留既有 workspaces 白名单与 revokedWorkspaces，
    // 避免仅切换宿主权限时误清空工作区限制或恢复被撤权目录。
    const keepExistingWorkspaces = preserveWorkspaces && prev !== null;
    const nextWorkspaces = keepExistingWorkspaces
      ? (prev.workspaces === null ? null : [...prev.workspaces])
      : (normalizedInputWorkspaces === null ? null : [...normalizedInputWorkspaces]);

    // 只要从非授权转为授权（首次授权或撤权后重授），必须推进代次，保证旧代次无法复活。
    // 若权限范围收缩（去掉宿主或限制工作区）或恢复被撤权工作区，同样推进代次。
    let bumpEpoch = prev === null || prev.granted === false;
    let nextRevokedWorkspaces = prev ? [...prev.revokedWorkspaces] : [];
    if (!keepExistingWorkspaces) {
      if (nextWorkspaces === null) {
        // 不限定工作区的重授：即使此前仍因其他工作区保持 granted:true，也清除全部工作区级撤权标记。
        nextRevokedWorkspaces = [];
      } else {
        nextRevokedWorkspaces = nextRevokedWorkspaces.filter(
          (w) => !nextWorkspaces.some((allowedBase) => isPathWithinBoundary(allowedBase, w)),
        );
      }
    }

    if (prev && prev.granted === true) {
      const removedHost = prev.hosts.some((h) => !effectiveHosts.includes(h));
      const narrowedWs = (prev.workspaces === null && nextWorkspaces !== null)
        || (Array.isArray(prev.workspaces) && nextWorkspaces !== null
          && prev.workspaces.some((w) => !nextWorkspaces.includes(w)));
      const restoredWorkspace = nextRevokedWorkspaces.length < prev.revokedWorkspaces.length;
      if (removedHost || narrowedWs || restoredWorkspace) bumpEpoch = true;
    }

    const nextEpoch = bumpEpoch ? prevEpoch + 1 : prevEpoch;
    const sortedRevoked = nextRevokedWorkspaces.sort();
    const unchanged = prev !== null
      && prev.granted === true
      && prev.epoch === nextEpoch
      && arraysEqual(prev.hosts, effectiveHosts)
      && ((prev.workspaces === null && nextWorkspaces === null) || arraysEqual(prev.workspaces, nextWorkspaces))
      && arraysEqual(prev.revokedWorkspaces, sortedRevoked);

    opTouched.add(personaId);
    if (unchanged) {
      return { changed: false, entry: prev };
    }

    const nextEntry = {
      granted: true,
      epoch: nextEpoch,
      hosts: effectiveHosts,
      workspaces: nextWorkspaces,
      revokedWorkspaces: sortedRevoked,
      updatedAt: ts,
      updatedBy: actor,
    };
    setOwnKey(personas, personaId, nextEntry);
    return { changed: true, entry: nextEntry };
  }

  function applyPatchGrantEntry(personas, {
    personaId,
    normAddHosts = [],
    normRemoveHosts = [],
    normSetHosts = null,
    normAddWorkspaces = [],
    normRevokeWorkspaces = [],
    normRestoreWorkspaces = [],
    normSetWorkspaces = null,
    clearWorkspaces = false,
    expectedEpochNum = null,
    wasEmpty = false,
    opTouched = new Set(),
    ts,
    actor,
  }) {
    const prev = hasOwnKey(personas, personaId) ? personas[personaId] : null;
    const actualEpoch = (wasEmpty && !opTouched.has(personaId)) ? 0 : (prev ? prev.epoch : 0);
    if (expectedEpochNum !== null && actualEpoch !== expectedEpochNum) {
      throw revisionConflict("grant epoch mismatch", {
        personaId,
        expectedEpoch: expectedEpochNum,
        actualEpoch,
      });
    }
    const base = prev ?? {
      granted: false,
      epoch: 0,
      hosts: [],
      workspaces: null,
      revokedWorkspaces: [],
    };

    let nextHosts;
    if (normSetHosts !== null) {
      nextHosts = [...normSetHosts];
    } else {
      // 若此前被整卡撤销（granted=false 且并非仅因白名单工作区清空），不得复活旧 hosts 中未操作的宿主。
      const effectivePrevHosts = (base.granted || (Array.isArray(base.workspaces) && base.workspaces.length === 0))
        ? base.hosts
        : [];
      const hostSet = new Set(effectivePrevHosts);
      for (const h of normAddHosts) hostSet.add(h);
      for (const h of normRemoveHosts) hostSet.delete(h);
      nextHosts = [...hostSet].sort();
    }

    let nextWorkspaces = base.workspaces === null ? null : [...base.workspaces];
    const revokedSet = new Set(base.revokedWorkspaces);

    if (clearWorkspaces === true) {
      nextWorkspaces = null;
      revokedSet.clear();
    } else if (normSetWorkspaces !== null) {
      nextWorkspaces = [...normSetWorkspaces];
      for (const ws of normSetWorkspaces) {
        for (const existingRevoked of [...revokedSet]) {
          if (isPathWithinBoundary(ws, existingRevoked) || existingRevoked === ws) {
            revokedSet.delete(existingRevoked);
          }
        }
      }
    }

    for (const ws of [...normAddWorkspaces, ...normRestoreWorkspaces]) {
      for (const existingRevoked of [...revokedSet]) {
        if (isPathWithinBoundary(ws, existingRevoked) || existingRevoked === ws) {
          revokedSet.delete(existingRevoked);
        }
      }
      if (nextWorkspaces !== null) {
        if (!nextWorkspaces.includes(ws)) nextWorkspaces.push(ws);
      }
    }

    for (const ws of normRevokeWorkspaces) {
      revokedSet.add(ws);
      if (nextWorkspaces !== null) {
        nextWorkspaces = nextWorkspaces.filter((w) => !isPathWithinBoundary(ws, w));
      }
    }

    if (nextWorkspaces !== null) nextWorkspaces.sort();
    const nextRevokedWorkspaces = [...revokedSet].sort();

    const hasEnablingChange = normSetHosts !== null
      || normAddHosts.length > 0
      || normAddWorkspaces.length > 0
      || normRestoreWorkspaces.length > 0
      || (Array.isArray(normSetWorkspaces) && normSetWorkspaces.length > 0)
      || clearWorkspaces === true;
    let nextGranted = hasEnablingChange ? true : base.granted;
    if (nextHosts.length === 0) nextGranted = false;
    if (Array.isArray(nextWorkspaces) && nextWorkspaces.length === 0) nextGranted = false;

    let bumpEpoch = prev === null || prev.granted !== nextGranted;
    if (prev !== null) {
      const removedHost = prev.hosts.some((h) => !nextHosts.includes(h));
      const narrowedWs = (prev.workspaces === null && nextWorkspaces !== null)
        || (Array.isArray(prev.workspaces) && nextWorkspaces !== null
          && prev.workspaces.some((w) => !nextWorkspaces.includes(w)));
      const revokedChanged = !arraysEqual(prev.revokedWorkspaces, nextRevokedWorkspaces);
      if (removedHost || narrowedWs || revokedChanged) bumpEpoch = true;
    }

    const nextEpoch = bumpEpoch ? base.epoch + 1 : base.epoch;
    const unchanged = prev !== null
      && prev.granted === nextGranted
      && prev.epoch === nextEpoch
      && arraysEqual(prev.hosts, nextHosts)
      && ((prev.workspaces === null && nextWorkspaces === null) || arraysEqual(prev.workspaces, nextWorkspaces))
      && arraysEqual(prev.revokedWorkspaces, nextRevokedWorkspaces);

    opTouched.add(personaId);
    if (unchanged) {
      return { changed: false, entry: prev };
    }

    const nextEntry = {
      granted: nextGranted,
      epoch: nextEpoch,
      hosts: nextHosts,
      workspaces: nextWorkspaces,
      revokedWorkspaces: nextRevokedWorkspaces,
      updatedAt: ts,
      updatedBy: actor,
    };
    setOwnKey(personas, personaId, nextEntry);
    return { changed: true, entry: nextEntry };
  }

  function prepareAtomicOperation(rawOp, defaultActor) {
    if (!isPlainObject(rawOp) || typeof rawOp.op !== "string") {
      throw invalidInput("Each operation in mutateGrantsAtomic must be an object with an op string", {});
    }
    const opActor = rawOp.actorId !== undefined && rawOp.actorId !== null
      ? requireNonEmptyString(rawOp.actorId, "operation.actorId")
      : defaultActor;

    if (rawOp.op === "patch") {
      validatePersonaId(rawOp.personaId);
      if (RESERVED_PROTO_KEYS.has(rawOp.personaId)) {
        throw invalidInput(`personaId "${rawOp.personaId}" is a reserved property name`, { personaId: rawOp.personaId });
      }
      const clearWorkspaces = rawOp.clearWorkspaces === undefined ? false : rawOp.clearWorkspaces;
      if (typeof clearWorkspaces !== "boolean") {
        throw invalidInput("clearWorkspaces must be a boolean", { clearWorkspaces });
      }
      const normSetWorkspaces = rawOp.setWorkspaces !== null && rawOp.setWorkspaces !== undefined
        ? normalizeWorkspacesFilter(rawOp.setWorkspaces)
        : null;
      if (clearWorkspaces && normSetWorkspaces !== null) {
        throw invalidInput("clearWorkspaces and setWorkspaces cannot be combined", {});
      }
      return {
        op: "patch",
        personaId: rawOp.personaId,
        normAddHosts: rawOp.addHosts !== null && rawOp.addHosts !== undefined ? normalizeHostsList(rawOp.addHosts) : [],
        normRemoveHosts: rawOp.removeHosts !== null && rawOp.removeHosts !== undefined ? normalizeHostsList(rawOp.removeHosts) : [],
        normSetHosts: rawOp.setHosts !== null && rawOp.setHosts !== undefined ? normalizeHostsList(rawOp.setHosts) : null,
        normAddWorkspaces: rawOp.addWorkspaces !== null && rawOp.addWorkspaces !== undefined
          ? normalizeWorkspacesFilter(rawOp.addWorkspaces)
          : [],
        normRevokeWorkspaces: rawOp.revokeWorkspaces !== null && rawOp.revokeWorkspaces !== undefined
          ? normalizeWorkspacesFilter(rawOp.revokeWorkspaces)
          : [],
        normRestoreWorkspaces: rawOp.restoreWorkspaces !== null && rawOp.restoreWorkspaces !== undefined
          ? normalizeWorkspacesFilter(rawOp.restoreWorkspaces)
          : [],
        normSetWorkspaces,
        clearWorkspaces,
        expectedEpochNum: validateExpectedEpoch(rawOp.expectedEpoch),
        actor: opActor,
      };
    }

    if (rawOp.op === "revoke") {
      validatePersonaId(rawOp.personaId);
      if (RESERVED_PROTO_KEYS.has(rawOp.personaId)) {
        throw invalidInput(`personaId "${rawOp.personaId}" is a reserved property name`, { personaId: rawOp.personaId });
      }
      const host = rawOp.host !== null && rawOp.host !== undefined ? validateHostName(rawOp.host) : null;
      const seedLocalHostIfAbsent = rawOp.seedLocalHostIfAbsent !== null && rawOp.seedLocalHostIfAbsent !== undefined
        ? validateHostName(rawOp.seedLocalHostIfAbsent)
        : null;
      const canonicalWs = rawOp.workspacePath !== null && rawOp.workspacePath !== undefined
        ? normalizeWorkspacePath(rawOp.workspacePath, "workspacePath")
        : null;
      if (host !== null && canonicalWs !== null) {
        throw invalidInput("revokeGrant does not support combining host and workspacePath; revoke host or workspacePath separately", {
          personaId: rawOp.personaId,
          host,
        });
      }
      return {
        op: "revoke",
        personaId: rawOp.personaId,
        host,
        canonicalWs,
        seedLocalHostIfAbsent,
        expectedEpochNum: validateExpectedEpoch(rawOp.expectedEpoch),
        actor: opActor,
      };
    }

    if (rawOp.op === "set") {
      validatePersonaId(rawOp.personaId);
      if (RESERVED_PROTO_KEYS.has(rawOp.personaId)) {
        throw invalidInput(`personaId "${rawOp.personaId}" is a reserved property name`, { personaId: rawOp.personaId });
      }
      const granted = rawOp.granted === undefined ? true : rawOp.granted;
      if (typeof granted !== "boolean") {
        throw invalidInput("granted must be a boolean", { granted });
      }
      const preserveWorkspaces = rawOp.preserveWorkspaces === undefined ? false : rawOp.preserveWorkspaces;
      if (typeof preserveWorkspaces !== "boolean") {
        throw invalidInput("preserveWorkspaces must be a boolean", { preserveWorkspaces });
      }
      const preserveSeedHostWhenWasEmpty = rawOp.preserveSeedHostWhenWasEmpty === undefined
        ? false
        : rawOp.preserveSeedHostWhenWasEmpty;
      if (typeof preserveSeedHostWhenWasEmpty !== "boolean") {
        throw invalidInput("preserveSeedHostWhenWasEmpty must be a boolean", { preserveSeedHostWhenWasEmpty });
      }
      const onlyIfNonEmptyAndAbsent = rawOp.onlyIfNonEmptyAndAbsent === undefined
        ? false
        : rawOp.onlyIfNonEmptyAndAbsent;
      if (typeof onlyIfNonEmptyAndAbsent !== "boolean") {
        throw invalidInput("onlyIfNonEmptyAndAbsent must be a boolean", { onlyIfNonEmptyAndAbsent });
      }
      const expectedEpochNum = validateExpectedEpoch(rawOp.expectedEpoch);
      const nextHosts = granted ? normalizeHostsList(rawOp.hosts) : [];
      const normalizedInputWorkspaces = granted && !preserveWorkspaces
        ? normalizeWorkspacesFilter(rawOp.workspaces)
        : null;
      return {
        op: "set",
        personaId: rawOp.personaId,
        granted,
        nextHosts,
        normalizedInputWorkspaces,
        preserveWorkspaces,
        preserveSeedHostWhenWasEmpty,
        onlyIfNonEmptyAndAbsent,
        expectedEpochNum,
        actor: opActor,
      };
    }

    if (rawOp.op === "onboarding-share") {
      if (!Array.isArray(rawOp.personaIds) || rawOp.personaIds.length === 0) {
        throw invalidInput("onboarding-share requires a non-empty personaIds array", {});
      }
      const seen = new Set();
      const personaIds = [];
      for (const pid of rawOp.personaIds) {
        validatePersonaId(pid);
        if (RESERVED_PROTO_KEYS.has(pid)) {
          throw invalidInput(`personaId "${pid}" is a reserved property name`, { personaId: pid });
        }
        if (!seen.has(pid)) {
          seen.add(pid);
          personaIds.push(pid);
        }
      }
      const requestedHosts = Array.isArray(rawOp.hosts) && rawOp.hosts.length > 0
        ? normalizeHostsList(rawOp.hosts)
        : [...VALID_HOSTS].sort();
      return {
        op: "onboarding-share",
        personaIds,
        requestedHosts,
        actor: opActor,
      };
    }

    throw invalidInput(`Unsupported atomic grant operation "${rawOp.op}"`, { op: rawOp.op });
  }

  /**
   * 统一单锁单写原子授权更新：
   * 在同一把 shared lock 内重读最新 grants.json，按最新空表状态决定是否预置本地基线，
   * 在内存深拷贝上完成全部校验与合并计算，最后通过单次 atomicReplace 落盘。
   */
  async function mutateGrantsAtomic({
    seedLocalPersonas = null,
    seedHost = "dsh",
    operations = [],
    actorId = "trusted-admin",
  } = {}) {
    const actor = requireNonEmptyString(actorId, "actorId");
    const effectiveSeedHost = seedHost === undefined || seedHost === null ? "dsh" : validateHostName(seedHost);

    if (seedLocalPersonas !== null && seedLocalPersonas !== undefined && !Array.isArray(seedLocalPersonas)) {
      throw invalidInput("seedLocalPersonas must be an array when provided", {});
    }
    const seedCandidates = [];
    if (Array.isArray(seedLocalPersonas)) {
      const seenSeed = new Set();
      for (const rawId of seedLocalPersonas) {
        if (typeof rawId !== "string" || rawId.trim().length === 0) continue;
        if (rawId.toLowerCase() === "global" || RESERVED_PROTO_KEYS.has(rawId)) continue;
        validatePersonaId(rawId);
        if (!seenSeed.has(rawId)) {
          seenSeed.add(rawId);
          seedCandidates.push(rawId);
        }
      }
      seedCandidates.sort();
    }

    if (operations !== null && operations !== undefined && !Array.isArray(operations)) {
      throw invalidInput("operations must be an array", {});
    }
    const preparedOps = (operations ?? []).map((rawOp) => prepareAtomicOperation(rawOp, actor));

    return withSharedLock(async () => {
      const doc = await readGrantsDoc();
      const wasEmpty = Object.keys(doc.personas).length === 0;
      const nextPersonas = structuredClone(doc.personas);
      const ts = nowIso();
      const seeded = [];
      const seededSet = new Set();
      const opTouched = new Set();
      let dirty = false;

      if (wasEmpty && seedCandidates.length > 0) {
        for (const pid of seedCandidates) {
          if (!hasOwnKey(nextPersonas, pid)) {
            setOwnKey(nextPersonas, pid, {
              granted: true,
              epoch: 1,
              hosts: [effectiveSeedHost],
              workspaces: null,
              revokedWorkspaces: [],
              updatedAt: ts,
              updatedBy: actor,
            });
            seeded.push(pid);
            seededSet.add(pid);
            dirty = true;
          }
        }
      }

      for (const op of preparedOps) {
        if (op.op === "patch") {
          const res = applyPatchGrantEntry(nextPersonas, {
            ...op,
            wasEmpty,
            opTouched,
            ts,
          });
          if (res.changed) dirty = true;
        } else if (op.op === "revoke") {
          const res = applyRevokeGrantEntry(nextPersonas, {
            ...op,
            wasEmpty,
            opTouched,
            ts,
          });
          if (res.changed) dirty = true;
        } else if (op.op === "set") {
          if (op.onlyIfNonEmptyAndAbsent && (wasEmpty || hasOwnKey(nextPersonas, op.personaId))) {
            continue;
          }
          const res = applySetGrantEntry(nextPersonas, {
            ...op,
            wasEmpty,
            seededSet,
            seedHost: effectiveSeedHost,
            opTouched,
            ts,
          });
          if (res.changed) dirty = true;
        } else if (op.op === "onboarding-share") {
          for (const personaId of op.personaIds) {
            const prev = hasOwnKey(nextPersonas, personaId) ? nextPersonas[personaId] : null;
            let addHosts = op.requestedHosts;
            if (!wasEmpty && prev !== null && Array.isArray(prev.hosts)
              && !prev.hosts.includes("dsh") && op.requestedHosts.includes("antigravity")) {
              addHosts = op.requestedHosts.filter((h) => h !== "dsh");
            }
            if (addHosts.length === 0) addHosts = op.requestedHosts;
            const res = applyPatchGrantEntry(nextPersonas, {
              personaId,
              normAddHosts: addHosts,
              normRemoveHosts: [],
              normSetHosts: null,
              normAddWorkspaces: [],
              normRevokeWorkspaces: [],
              normRestoreWorkspaces: [],
              expectedEpochNum: null,
              wasEmpty,
              opTouched,
              ts,
              actor: op.actor,
            });
            if (res.changed) dirty = true;
          }
        }
      }

      if (dirty) {
        const nextDoc = {
          ...doc,
          personas: nextPersonas,
        };
        await writeGrantsDoc(nextDoc);
      }

      return {
        wasEmpty,
        seeded,
        personas: structuredClone(nextPersonas),
      };
    });
  }

  async function setGrant({
    personaId,
    granted = true,
    hosts = null,
    workspaces = null,
    preserveWorkspaces = false,
    expectedEpoch = null,
    actorId = "trusted-admin",
  } = {}) {
    validatePersonaId(personaId);
    if (RESERVED_PROTO_KEYS.has(personaId)) {
      throw invalidInput(`personaId "${personaId}" is a reserved property name`, { personaId });
    }
    if (typeof granted !== "boolean") {
      throw invalidInput("granted must be a boolean", { granted });
    }
    if (typeof preserveWorkspaces !== "boolean") {
      throw invalidInput("preserveWorkspaces must be a boolean", { preserveWorkspaces });
    }
    const expectedEpochNum = validateExpectedEpoch(expectedEpoch);
    if (!granted) {
      return revokeGrant({ personaId, expectedEpoch: expectedEpochNum, actorId });
    }
    const nextHosts = normalizeHostsList(hosts);
    const normalizedInputWorkspaces = preserveWorkspaces ? null : normalizeWorkspacesFilter(workspaces);
    const actor = requireNonEmptyString(actorId, "actorId");

    return withSharedLock(async () => {
      const doc = await readGrantsDoc();
      const nextPersonas = structuredClone(doc.personas);
      const res = applySetGrantEntry(nextPersonas, {
        personaId,
        granted: true,
        nextHosts,
        normalizedInputWorkspaces,
        preserveWorkspaces,
        expectedEpochNum,
        ts: nowIso(),
        actor,
      });
      if (res.changed) {
        await writeGrantsDoc({ ...doc, personas: nextPersonas });
      }
      return structuredClone(res.entry);
    });
  }

  /**
   * 锁内原子增量修改授权：只改变目标宿主或目标工作区，保留无关宿主、既有路径白名单及明确撤销项。
   */
  async function patchGrant({
    personaId,
    addHosts = null,
    removeHosts = null,
    setHosts = null,
    addWorkspaces = null,
    revokeWorkspaces = null,
    restoreWorkspaces = null,
    setWorkspaces = null,
    clearWorkspaces = false,
    expectedEpoch = null,
    actorId = "trusted-admin",
  } = {}) {
    validatePersonaId(personaId);
    if (RESERVED_PROTO_KEYS.has(personaId)) {
      throw invalidInput(`personaId "${personaId}" is a reserved property name`, { personaId });
    }
    if (typeof clearWorkspaces !== "boolean") {
      throw invalidInput("clearWorkspaces must be a boolean", { clearWorkspaces });
    }
    const expectedEpochNum = validateExpectedEpoch(expectedEpoch);
    const actor = requireNonEmptyString(actorId, "actorId");
    const normAddHosts = addHosts !== null && addHosts !== undefined ? normalizeHostsList(addHosts) : [];
    const normRemoveHosts = removeHosts !== null && removeHosts !== undefined ? normalizeHostsList(removeHosts) : [];
    const normSetHosts = setHosts !== null && setHosts !== undefined ? normalizeHostsList(setHosts) : null;
    const normAddWorkspaces = addWorkspaces !== null && addWorkspaces !== undefined
      ? normalizeWorkspacesFilter(addWorkspaces)
      : [];
    const normRevokeWorkspaces = revokeWorkspaces !== null && revokeWorkspaces !== undefined
      ? normalizeWorkspacesFilter(revokeWorkspaces)
      : [];
    const normRestoreWorkspaces = restoreWorkspaces !== null && restoreWorkspaces !== undefined
      ? normalizeWorkspacesFilter(restoreWorkspaces)
      : [];
    const normSetWorkspaces = setWorkspaces !== null && setWorkspaces !== undefined
      ? normalizeWorkspacesFilter(setWorkspaces)
      : null;
    if (clearWorkspaces && normSetWorkspaces !== null) {
      throw invalidInput("clearWorkspaces and setWorkspaces cannot be combined", {});
    }

    return withSharedLock(async () => {
      const doc = await readGrantsDoc();
      const nextPersonas = structuredClone(doc.personas);
      const res = applyPatchGrantEntry(nextPersonas, {
        personaId,
        normAddHosts,
        normRemoveHosts,
        normSetHosts,
        normAddWorkspaces,
        normRevokeWorkspaces,
        normRestoreWorkspaces,
        normSetWorkspaces,
        clearWorkspaces,
        expectedEpochNum,
        ts: nowIso(),
        actor,
      });
      if (res.changed) {
        await writeGrantsDoc({ ...doc, personas: nextPersonas });
      }
      return structuredClone(res.entry);
    });
  }

  async function revokeGrant({
    personaId,
    host = null,
    workspacePath = null,
    seedLocalHostIfAbsent = null,
    expectedEpoch = null,
    actorId = "trusted-admin",
  } = {}) {
    validatePersonaId(personaId);
    if (RESERVED_PROTO_KEYS.has(personaId)) {
      throw invalidInput(`personaId "${personaId}" is a reserved property name`, { personaId });
    }
    if (host !== null && host !== undefined) validateHostName(host);
    if (seedLocalHostIfAbsent !== null && seedLocalHostIfAbsent !== undefined) {
      validateHostName(seedLocalHostIfAbsent);
    }
    const expectedEpochNum = validateExpectedEpoch(expectedEpoch);
    const canonicalWs = workspacePath !== null && workspacePath !== undefined
      ? normalizeWorkspacePath(workspacePath, "workspacePath")
      : null;
    if (host !== null && host !== undefined && canonicalWs !== null) {
      throw invalidInput("revokeGrant does not support combining host and workspacePath; revoke host or workspacePath separately", {
        personaId,
        host,
      });
    }
    const actor = requireNonEmptyString(actorId, "actorId");

    return withSharedLock(async () => {
      const doc = await readGrantsDoc();
      const nextPersonas = structuredClone(doc.personas);
      const res = applyRevokeGrantEntry(nextPersonas, {
        personaId,
        host,
        canonicalWs,
        seedLocalHostIfAbsent,
        expectedEpochNum,
        ts: nowIso(),
        actor,
      });
      if (res.changed) {
        await writeGrantsDoc({ ...doc, personas: nextPersonas });
      }
      return structuredClone(res.entry);
    });
  }

  async function getDefaults(host) {
    const doc = await readDefaultsDoc(host);
    return structuredClone({
      host: doc.host,
      globalDefault: doc.globalDefault,
      workspaces: doc.workspaces,
    });
  }

  async function setGlobalDefault({ host, personaId, actorId = "trusted-admin" } = {}) {
    validateHostName(host);
    validatePersonaId(personaId, { allowNull: true });
    const actor = requireNonEmptyString(actorId, "actorId");

    return withLocalLock(async () => {
      const doc = await readDefaultsDoc(host);
      doc.globalDefault = personaId;
      doc.updatedAt = nowIso();
      doc.updatedBy = actor;
      await writeJsonAtomic(defaultsFileFor(host), doc);
      return structuredClone({
        host: doc.host,
        globalDefault: doc.globalDefault,
        workspaces: doc.workspaces,
      });
    });
  }

  async function setWorkspaceDefault({
    host,
    workspacePath,
    personaId,
    remove = false,
    actorId = "trusted-admin",
  } = {}) {
    validateHostName(host);
    const canonical = normalizeWorkspacePath(workspacePath, "workspacePath");
    if (!remove) validatePersonaId(personaId, { allowNull: true });
    const actor = requireNonEmptyString(actorId, "actorId");

    return withLocalLock(async () => {
      const doc = await readDefaultsDoc(host);
      // 归一化去重（覆盖通过 Junction 别名更新同一物理目录的场景）。
      const filtered = [];
      for (const entry of doc.workspaces) {
        let entryCanonical;
        try {
          entryCanonical = normalizeWorkspacePath(entry.workspace, "defaults.workspaces[].workspace");
        } catch {
          entryCanonical = null;
        }
        if (entryCanonical !== canonical) {
          filtered.push(entry);
        }
      }
      if (!remove) {
        filtered.push({
          workspace: workspacePath,
          canonicalPath: canonical,
          personaId,
          updatedAt: nowIso(),
          updatedBy: actor,
        });
      }
      doc.workspaces = filtered;
      await writeJsonAtomic(defaultsFileFor(host), doc);
      return structuredClone({
        host: doc.host,
        globalDefault: doc.globalDefault,
        workspaces: doc.workspaces,
      });
    });
  }

  /**
   * 仅按可信宿主与工作区形状解析目标人设（纯只读，无任何写入）。
   * 严格区分：none（全局默认）、single（工作区映射）、multi（多根一致或冲突）、unknown（拒绝）。
   */
  async function resolveWorkspacePersona({ host, workspace } = {}) {
    validateHostName(host);
    const doc = await readDefaultsDoc(host);

    if (!isPlainObject(workspace) || typeof workspace.kind !== "string") {
      return {
        status: "invalid",
        reason: "workspace-unknown",
        personaId: null,
        canonicalPaths: [],
        source: null,
      };
    }

    if (workspace.kind === "none") {
      return {
        status: doc.globalDefault === null ? "blank" : "resolved",
        reason: doc.globalDefault === null ? "blank-global-default" : "global-default",
        personaId: doc.globalDefault,
        canonicalPaths: [],
        source: "global-default",
      };
    }

    if (workspace.kind === "unknown") {
      return {
        status: "unknown",
        reason: "workspace-unknown",
        personaId: null,
        canonicalPaths: [],
        source: null,
      };
    }

    if (workspace.kind === "single") {
      let canonical;
      try {
        canonical = normalizeWorkspacePath(workspace.path, "workspace.path");
      } catch {
        return {
          status: "invalid",
          reason: "workspace-invalid-path",
          personaId: null,
          canonicalPaths: [],
          source: null,
        };
      }
      const match = matchSingleCanonicalWorkspace(canonical, doc.workspaces);
      if (match.status === "conflict") {
        return {
          status: "conflict",
          reason: match.reason,
          personaId: null,
          canonicalPaths: [canonical],
          source: null,
        };
      }
      if (match.status === "unmapped") {
        return {
          status: "unmapped",
          reason: "workspace-unmapped",
          personaId: null,
          canonicalPaths: [canonical],
          source: "workspace-unmapped",
        };
      }
      return {
        status: match.personaId === null ? "blank" : "resolved",
        reason: match.personaId === null ? "workspace-blank" : "workspace-default",
        personaId: match.personaId,
        canonicalPaths: [canonical],
        matchedCanonical: match.matchedCanonical,
        source: "workspace-default",
      };
    }

    if (workspace.kind === "multi") {
      if (!Array.isArray(workspace.paths) || workspace.paths.length === 0) {
        return {
          status: "invalid",
          reason: "workspace-multi-empty",
          personaId: null,
          canonicalPaths: [],
          source: null,
        };
      }
      const canonicalSet = new Set();
      for (let i = 0; i < workspace.paths.length; i += 1) {
        try {
          canonicalSet.add(normalizeWorkspacePath(workspace.paths[i], `workspace.paths[${i}]`));
        } catch {
          return {
            status: "invalid",
            reason: "workspace-invalid-path",
            personaId: null,
            canonicalPaths: [],
            source: null,
          };
        }
      }
      const canonicalPaths = [...canonicalSet].sort();
      const results = canonicalPaths.map((p) => matchSingleCanonicalWorkspace(p, doc.workspaces));
      if (results.some((r) => r.status === "conflict")) {
        return {
          status: "conflict",
          reason: "workspace-mapping-conflict",
          personaId: null,
          canonicalPaths,
          source: null,
        };
      }
      const statuses = new Set(results.map((r) => r.status));
      if (statuses.has("mapped") && statuses.has("unmapped")) {
        return {
          status: "conflict",
          reason: "workspace-multi-conflict",
          personaId: null,
          canonicalPaths,
          source: null,
        };
      }
      if (!statuses.has("mapped")) {
        return {
          status: "unmapped",
          reason: "workspace-unmapped",
          personaId: null,
          canonicalPaths,
          source: "workspace-unmapped",
        };
      }
      const personaIds = new Set(results.map((r) => r.personaId));
      if (personaIds.size !== 1) {
        return {
          status: "conflict",
          reason: "workspace-multi-conflict",
          personaId: null,
          canonicalPaths,
          source: null,
        };
      }
      const personaId = results[0].personaId;
      return {
        status: personaId === null ? "blank" : "resolved",
        reason: personaId === null ? "workspace-blank" : "workspace-default",
        personaId,
        canonicalPaths,
        source: "workspace-default",
      };
    }

    return {
      status: "invalid",
      reason: "workspace-unknown-kind",
      personaId: null,
      canonicalPaths: [],
      source: null,
    };
  }

  async function getSessionBinding({ host, storeId, sessionId } = {}) {
    validateHostName(host);
    requireNonEmptyString(storeId, "storeId");
    requireNonEmptyString(sessionId, "sessionId");
    if (RESERVED_PROTO_KEYS.has(sessionId)) return null;
    const doc = await readBindingsDoc(host, storeId);
    const entry = hasOwnKey(doc.sessions, sessionId) ? doc.sessions[sessionId] : null;
    return entry ? structuredClone(entry) : null;
  }

  async function bindSessionIfAbsent({ host, storeId, sessionId, createBinding } = {}) {
    validateHostName(host);
    requireNonEmptyString(storeId, "storeId");
    requireNonEmptyString(sessionId, "sessionId");
    if (RESERVED_PROTO_KEYS.has(sessionId)) {
      throw invalidInput(`sessionId "${sessionId}" is a reserved property name`, { sessionId });
    }
    if (typeof createBinding !== "function") {
      throw invalidInput("bindSessionIfAbsent requires createBinding()", {});
    }

    return withLocalLock(async () => {
      const doc = await readBindingsDoc(host, storeId);
      if (hasOwnKey(doc.sessions, sessionId)) {
        return { created: false, aborted: false, binding: structuredClone(doc.sessions[sessionId]) };
      }
      const nextBinding = await createBinding();
      if (isPlainObject(nextBinding) && nextBinding.__abort === true) {
        return { created: false, aborted: true, reason: nextBinding.reason ?? "aborted", binding: null };
      }
      if (!isPlainObject(nextBinding)) {
        throw invalidState("createBinding() must return a binding object", {});
      }
      setOwnKey(doc.sessions, sessionId, nextBinding);
      await writeJsonAtomic(bindingsFileFor(host, storeId), doc);
      return { created: true, aborted: false, binding: structuredClone(nextBinding) };
    });
  }

  async function updateSessionBinding({ host, storeId, sessionId, updater } = {}) {
    validateHostName(host);
    requireNonEmptyString(storeId, "storeId");
    requireNonEmptyString(sessionId, "sessionId");
    if (RESERVED_PROTO_KEYS.has(sessionId)) {
      throw invalidInput(`sessionId "${sessionId}" is a reserved property name`, { sessionId });
    }
    if (typeof updater !== "function") {
      throw invalidInput("updateSessionBinding requires updater()", {});
    }

    return withLocalLock(async () => {
      const doc = await readBindingsDoc(host, storeId);
      const current = hasOwnKey(doc.sessions, sessionId) ? structuredClone(doc.sessions[sessionId]) : null;
      const nextBinding = await updater(current);
      if (isPlainObject(nextBinding) && nextBinding.__abort === true) {
        return { aborted: true, reason: nextBinding.reason ?? "aborted", binding: null };
      }
      if (!isPlainObject(nextBinding)) {
        throw invalidState("updater() must return a binding object", {});
      }
      setOwnKey(doc.sessions, sessionId, nextBinding);
      await writeJsonAtomic(bindingsFileFor(host, storeId), doc);
      return structuredClone(nextBinding);
    });
  }

  return Object.freeze({
    libraryId,
    canonicalDataRoot,
    sharedDir,
    localDir,
    getGrant,
    listGrants,
    setGrant,
    patchGrant,
    revokeGrant,
    mutateGrantsAtomic,
    getDefaults,
    setGlobalDefault,
    setWorkspaceDefault,
    resolveWorkspacePersona,
    getSessionBinding,
    bindSessionIfAbsent,
    updateSessionBinding,
  });
}

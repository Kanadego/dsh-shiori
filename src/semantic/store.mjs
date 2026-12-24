// Shiori F1b/0.7-06 · 语义向量索引（stateRoot 派生数据落盘）。
//
// 边界（F1b 任务书 c 条 + 0.7-06 多模型/归档兼容）：
// - 索引只落 <stateRoot>/semantic/<scopeId>.json，绝不写进 dataRoot——向量是
//   派生数据，可随时全量重建，不占业务数据根。
// - 文件结构：{ version, model, dims, dtype, pooling, normalize, signature,
//   entries: { sparkId: { revision, vec } } }。signature 来自 modelSignature，
//   把模型/精度/维度/池化/归一化都纳入解释空间标识。
// - 容错（不许把面板/召回打挂）：JSON 损坏、字段缺失、维度不符、模型或签名
//   不匹配、已归档/已撤权一律当「空索引」处理（下次重建全量补齐），不抛构造
//   失败。损坏/作废事实记在 lastLoadError 供诊断读取。
// - 历史 v1 文件没有 signature 字段：仅在 model/dims 相同且当前仍是默认
//   fp32+mean+normalize 时兼容加载；任何偏离（如切 q8）都按空索引作废。
// - 写入用「同目录临时文件 + fsync + rename」原子替换（复用 storage/fsutil）。
// - 新增 isCompatible/getCompatible 安全读口：未显式 authorized:true 或未显式
//   archived:false 一律 fail-closed；归档/撤权卡即使旧索引含向量也读不到。

import { dirname, join } from "node:path";
import { mkdir } from "node:fs/promises";
import { atomicReplace, readFileOrNull, stableStringify } from "../storage/fsutil.mjs";
import { isIndexCompatible, modelSignature } from "./daemon/protocol.mjs";

export const SEMANTIC_STORE_VERSION = 1;

const DTYPES = new Set(["fp32", "fp16", "q8"]);
const POOLINGS = new Set(["mean", "cls", "max"]);

function fail(code, message, details) {
  const error = new Error(message);
  error.name = "ShioriError";
  error.code = code;
  if (details !== undefined) error.details = details;
  throw error;
}

/**
 * scopeId → 文件名安全校验：scopeId 会直接作为文件名段使用。出现路径分隔符
 * 或 ".." / "." 一律拒绝（persona 名由宿主配置提供，正常不含这些字符；
 * 拒绝比静默改写安全——改写会让两个 scope 的索引互相覆盖）。
 */
function requireSafeScopeId(scopeId) {
  if (typeof scopeId !== "string" || scopeId.length === 0) {
    fail("INVALID_INPUT", `openSemanticVectorStore: scopeId must be a non-empty string, got ${String(scopeId)}`, {});
  }
  if (scopeId === "." || scopeId === ".." || /[/\\]/.test(scopeId)) {
    fail("INVALID_INPUT", `openSemanticVectorStore: scopeId must not contain path separators, got "${scopeId}"`, {});
  }
  return scopeId;
}

/** 单条向量条目校验：revision 非负整数、vec 是长度恰为 dims 的有限数值数组。 */
function validEntry(entry, dims) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
  if (!Number.isInteger(entry.revision) || entry.revision < 0) return false;
  const vec = entry.vec;
  if (!Array.isArray(vec) || vec.length !== dims) return false;
  for (const n of vec) {
    if (typeof n !== "number" || !Number.isFinite(n)) return false;
  }
  return true;
}

/**
 * 打开（或创建）一个 scope 的向量索引。打开即从磁盘加载；损坏/不匹配/归档/
 * 未授权的既有文件按空索引处理（不抛错），下次 save 时以当前配置全量重写。
 *
 * @param {object} args
 * @param {string} args.stateRoot 运行状态根目录（绝对路径；向量只允许落这里）。
 * @param {string} args.scopeId   scope 标识（persona 名或 "global"）。
 * @param {string} args.model     期望的 embedding 模型完整 id。
 * @param {number} args.dims      期望的向量维度。
 * @param {"fp32"|"fp16"|"q8"} [args.dtype="fp32"] 期望精度（参与签名）。
 * @param {"mean"|"cls"|"max"} [args.pooling="mean"] 期望池化（参与签名）。
 * @param {boolean} [args.normalize=true] 是否归一化（参与签名）。
 * @param {boolean} [args.authorized=true] 是否授权读取；非 true 一律作废（fail-closed）。
 * @returns {object} 见下方返回对象注释。
 * @throws {Error} code="INVALID_INPUT"：参数缺失/非法（含不安全的 scopeId）。
 */
export async function openSemanticVectorStore({
  stateRoot,
  scopeId,
  model,
  dims,
  dtype = "fp32",
  pooling = "mean",
  normalize = true,
  authorized = true,
}) {
  requireSafeScopeId(scopeId);
  if (typeof stateRoot !== "string" || stateRoot.length === 0) {
    fail("INVALID_INPUT", "openSemanticVectorStore: stateRoot must be a non-empty absolute path (vectors live under stateRoot only)", {});
  }
  if (typeof model !== "string" || model.length === 0) {
    fail("INVALID_INPUT", "openSemanticVectorStore: model must be a non-empty string", {});
  }
  if (!Number.isInteger(dims) || dims <= 0) {
    fail("INVALID_INPUT", `openSemanticVectorStore: dims must be a positive integer, got ${String(dims)}`, {});
  }
  if (!DTYPES.has(dtype)) {
    fail("INVALID_INPUT", `openSemanticVectorStore: dtype must be one of fp32|fp16|q8, got ${String(dtype)}`, {});
  }
  if (!POOLINGS.has(pooling)) {
    fail("INVALID_INPUT", `openSemanticVectorStore: pooling must be one of mean|cls|max, got ${String(pooling)}`, {});
  }
  if (typeof normalize !== "boolean") {
    fail("INVALID_INPUT", `openSemanticVectorStore: normalize must be a boolean, got ${String(normalize)}`, {});
  }

  const baseConfig = { model, dims, dtype, pooling, normalize };
  const signature = modelSignature(baseConfig);
  const openedAuthorized = authorized === true;
  const file = join(stateRoot, "semantic", `${scopeId}.json`);

  // 内存态：entries 的 vec 一律 Float32Array；磁盘往返才是 number[]。
  let entries = new Map(); // sparkId -> { revision, vec: Float32Array }
  let dirty = false;
  /** 打开时发现的磁盘问题（损坏/版本不符/不兼容/归档/撤权）；空字符串 = 正常。 */
  let lastLoadError = "";
  let closed = false;
  /** 当前索引元数据（供 isIndexCompatible 判断）；save 后恢复为当前配置签名。 */
  let currentMeta = { signature };

  function ensureOpen() {
    if (closed) fail("INVALID_STATE", `semantic vector store (${scopeId}) is closed`, {});
  }

  function invalidate(meta, message) {
    currentMeta = meta;
    entries = new Map();
    lastLoadError = message;
  }

  async function loadFromDisk() {
    if (!openedAuthorized) {
      invalidate(
        { signature, authorized: false, state: "unauthorized" },
        "语义索引未授权（authorized !== true），旧向量已作废且不可读取",
      );
      return;
    }
    const raw = await readFileOrNull(file);
    if (raw === null) return; // 首次使用：空索引，不算错误

    try {
      const parsed = JSON.parse(raw.toString("utf8"));
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("root is not an object");
      }
      if (parsed.version !== SEMANTIC_STORE_VERSION) {
        invalidate(
          { signature, authorized: false, state: "invalid" },
          `未知索引版本 ${String(parsed.version)}，按空索引重建`,
        );
        return;
      }
      const hasSignature = Object.prototype.hasOwnProperty.call(parsed, "signature");
      const parsedMeta = {};
      if (hasSignature) parsedMeta.signature = parsed.signature;
      if (parsed.state !== undefined) parsedMeta.state = parsed.state;
      if (Object.prototype.hasOwnProperty.call(parsed, "authorized")) parsedMeta.authorized = parsed.authorized;
      if (Object.prototype.hasOwnProperty.call(parsed, "archived")) parsedMeta.archived = parsed.archived;
      const legacyMeta = () => ({ ...parsedMeta, signature });

      if (parsed.archived === true || parsed.state === "archived") {
        invalidate(
          { ...parsedMeta, signature: hasSignature ? parsed.signature : signature, archived: true },
          `索引已归档（model=${String(parsed.model)}/${String(parsed.dims)}维），旧条目已作废且不可读取`,
        );
        return;
      }
      if (parsed.authorized === false) {
        invalidate(
          { ...parsedMeta, signature: hasSignature ? parsed.signature : signature, authorized: false },
          `索引已被撤权（authorized=false，model=${String(parsed.model)}/${String(parsed.dims)}维），旧条目已作废且不可读取`,
        );
        return;
      }

      if (hasSignature) {
        if (parsed.signature !== signature) {
          invalidate(
            { ...parsedMeta, signature: parsed.signature, authorized: false },
            `索引签名与当前配置不兼容（磁盘模型 ${String(parsed.model)}/${String(parsed.dims)}维，`
              + `当前 ${model}/${dims}维 dtype=${dtype} pooling=${pooling} normalize=${normalize}），旧条目已作废`,
          );
          return;
        }
        if (parsed.model !== model || parsed.dims !== dims) {
          invalidate(
            { ...parsedMeta, signature, authorized: false },
            `索引元数据与当前配置不兼容（磁盘模型 ${String(parsed.model)}/${String(parsed.dims)}维，`
              + `当前 ${model}/${dims}维），旧条目已作废`,
          );
          return;
        }
        currentMeta = { ...parsedMeta, signature };
      } else {
        // 历史 v1（无 signature）：仅在默认解释空间等价时兼容，其余全部作废。
        const legacyCompatible = parsed.model === model && parsed.dims === dims
          && dtype === "fp32" && pooling === "mean" && normalize === true
          && (!Object.prototype.hasOwnProperty.call(parsed, "dtype") || parsed.dtype === dtype)
          && (!Object.prototype.hasOwnProperty.call(parsed, "pooling") || parsed.pooling === pooling)
          && (!Object.prototype.hasOwnProperty.call(parsed, "normalize") || parsed.normalize === normalize);
        if (!legacyCompatible) {
          invalidate(
            { ...legacyMeta(), authorized: false },
            `旧索引（无签名，模型 ${String(parsed.model)}/${String(parsed.dims)}维）与当前配置不兼容`
              + `（${model}/${dims}维 dtype=${dtype} pooling=${pooling} normalize=${normalize}），旧条目已作废`,
          );
          return;
        }
        currentMeta = legacyMeta();
      }

      if (parsed.entries === null || typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) {
        invalidate(
          { signature, authorized: false, state: "invalid" },
          "entries 字段缺失或不是对象，按空索引重建",
        );
        return;
      }
      const loaded = new Map();
      for (const [sparkId, entry] of Object.entries(parsed.entries)) {
        if (typeof sparkId !== "string" || sparkId.length === 0) continue;
        if (!validEntry(entry, dims)) continue; // 单条损坏只丢该条
        loaded.set(sparkId, { revision: entry.revision, vec: Float32Array.from(entry.vec) });
      }
      entries = loaded;
    } catch (error) {
      // JSON 损坏 / 结构异常：当空索引，绝不把调用方打挂。
      invalidate(
        { signature, authorized: false, state: "invalid" },
        `索引文件损坏（${error instanceof Error ? error.message : String(error)}），按空索引重建`,
      );
    }
  }

  async function persist() {
    ensureOpen();
    // 首次落盘前确保 <stateRoot>/semantic/ 存在（atomicReplace 不建目录）。
    await mkdir(dirname(file), { recursive: true });
    const payload = {
      version: SEMANTIC_STORE_VERSION,
      model,
      dims,
      dtype,
      pooling,
      normalize,
      signature,
      entries: Object.fromEntries(
        [...entries.entries()].map(([sparkId, e]) => [sparkId, { revision: e.revision, vec: [...e.vec] }]),
      ),
    };
    // stableStringify 键排序：同逻辑索引产出同字节（与 sparks store 同约定）。
    await atomicReplace(file, Buffer.from(`${stableStringify(payload)}\n`, "utf8"));
    dirty = false;
    currentMeta = { signature };
  }

  // 打开即加载：磁盘损坏 / 不兼容 / 归档 / 撤权都收敛为空索引（容错契约）。
  await loadFromDisk();

  return {
    /** 诊断：落盘路径（<stateRoot>/semantic/<scopeId>.json）。 */
    get file() { return file; },
    get model() { return model; },
    get dims() { return dims; },
    /** 当前打开配置对应的索引签名（model+dtype+dims+pooling+normalize）。 */
    get signature() { return signature; },
    get dtype() { return dtype; },
    get pooling() { return pooling; },
    get normalize() { return normalize; },
    /** 打开时发现的磁盘问题（"" = 正常）；诊断用，不影响可用性。 */
    get lastLoadError() { return lastLoadError; },
    /** 有效向量条数。 */
    size() {
      ensureOpen();
      return entries.size;
    },
    /** 安全兼容判断：配置须匹配当前索引且显式 authorized:true + archived:false。 */
    isCompatible({ expectedConfig, authorized, archived } = {}) {
      ensureOpen();
      if (authorized !== true) return false;
      if (archived !== false) return false;
      const expected = expectedConfig === undefined ? baseConfig : expectedConfig;
      return isIndexCompatible(currentMeta, expected, { authorized: true, archived: false });
    },
    /** 读单条：{ revision, vec } 或 null。调用方自行比对 revision 是否新鲜。 */
    get(sparkId) {
      ensureOpen();
      const entry = entries.get(sparkId);
      if (entry === undefined) return null;
      return { revision: entry.revision, vec: entry.vec };
    },
    /**
     * 安全读口：未授权 / 已归档 / state==="archived" / 配置不兼容 / revision 不匹配
     * 一律返回 null（fail-closed：authorized 必须严格 true，archived 必须严格 false）。
     */
    getCompatible(sparkId, { expectedConfig, authorized, archived, state, revision } = {}) {
      ensureOpen();
      if (typeof sparkId !== "string" || sparkId.length === 0) return null;
      if (authorized !== true) return null;
      if (archived !== false) return null;
      if (state === "archived") return null;
      const expected = expectedConfig === undefined ? baseConfig : expectedConfig;
      if (!isIndexCompatible(currentMeta, expected, { authorized: true, archived: false })) return null;
      const entry = entries.get(sparkId);
      if (entry === undefined) return null;
      if (revision !== undefined && entry.revision !== revision) return null;
      return { revision: entry.revision, vec: entry.vec };
    },
    /** 增量 upsert（只改内存；落盘由 save() 显式控制，批量写一次）。 */
    upsert(sparkId, revision, vec) {
      ensureOpen();
      if (typeof sparkId !== "string" || sparkId.length === 0) {
        fail("INVALID_INPUT", `upsert: sparkId must be a non-empty string, got ${String(sparkId)}`, {});
      }
      if (!Number.isInteger(revision) || revision < 0) {
        fail("INVALID_INPUT", `upsert(${sparkId}): revision must be a non-negative integer, got ${String(revision)}`, {});
      }
      const isVector = vec instanceof Float32Array || vec instanceof Float64Array
        || (Array.isArray(vec) && vec.every((n) => typeof n === "number"));
      if (!isVector || vec.length !== dims) {
        fail("INVALID_INPUT", `upsert(${sparkId}): vec must be a numeric vector of length ${dims}, got length ${isVector ? vec.length : typeof vec}`, {});
      }
      entries.set(sparkId, { revision, vec: Float32Array.from(vec) });
      dirty = true;
    },
    /** 剔除单条（卡片归档/删除后索引同步）。返回是否确实删了。 */
    remove(sparkId) {
      ensureOpen();
      const removed = entries.delete(sparkId);
      if (removed) dirty = true;
      return removed;
    },
    /** 剔除不在 keepIds 里的全部条目（重建收尾：索引与 active 卡对齐）。 */
    retainOnly(keepIds) {
      ensureOpen();
      const keep = keepIds instanceof Set ? keepIds : new Set(keepIds);
      for (const sparkId of [...entries.keys()]) {
        if (!keep.has(sparkId)) entries.delete(sparkId);
      }
      dirty = true;
    },
    /** 清空（force 全量重建用）；save 后磁盘也是空的。 */
    clear() {
      ensureOpen();
      entries = new Map();
      dirty = true;
    },
    /** 原子替换落盘（幂等：无变更时 no-op，不产生 IO）。 */
    async saveIfDirty() {
      if (!dirty) return false;
      await persist();
      return true;
    },
    /** 无条件落盘（重建每批收尾用，保证进度可恢复）。
     *  命名说明：闭包内的实现函数叫 persist()，与本方法同名不同物——
     *  方法经对象属性调用 persist，避免「方法与外层函数同名」的递归误读。 */
    async save() {
      await persist();
    },
    /** 只读快照（诊断/评测用）：不暴露内部 Map，形状与既有版本保持一致。 */
    snapshot() {
      ensureOpen();
      return {
        model,
        dims,
        entries: Object.fromEntries(
          [...entries.entries()].map(([sparkId, e]) => [sparkId, { revision: e.revision, vec: [...e.vec] }]),
        ),
      };
    },
    /** 关闭：内存态丢弃；未落盘的变更丢失（调用方负责先 save）。幂等。 */
    close() {
      closed = true;
      entries = new Map();
      dirty = false;
    },
  };
}

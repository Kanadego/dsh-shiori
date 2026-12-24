// Shiori 0.7-06 · 共享守护进程的本地 embedding runner。
//
// 边界：
// - 顶层绝不加载推理运行时：真正的加载由 local.mjs 在首次 embed 时懒执行，
//   本模块只做参数归一化、桥接与输出校验（零网络、零磁盘副作用）。
// - 可在测试中经 config.loadTransformers 注入假运行时，绝不触发真实模型下载。
// - embed 在调用前后都检查 AbortSignal；dispose 幂等，销毁后显式抛
//   SEMANTIC_UNAVAILABLE，避免把已回收实例静默当成可用。

import { createLocalEmbeddingProvider } from "../local.mjs";
import { normalizeConfig, rpcError } from "./protocol.mjs";

function invalidOutput(message) {
  return rpcError("SEMANTIC_UNAVAILABLE", message);
}

/**
 * 由 daemon server 动态加载：module.load(config) -> { embed, dispose }。
 * config 先过 normalizeConfig（model/dims/dtype/pooling/normalize 严格校验），
 * 同时兼容本地缓存目录、镜像与测试注入的 loadTransformers。
 */
export function load(config) {
  const normalized = normalizeConfig(config);
  const provider = createLocalEmbeddingProvider({
    model: normalized.model,
    dims: normalized.dims,
    dtype: normalized.dtype,
    pooling: normalized.pooling,
    normalize: normalized.normalize,
    cacheDir: config.cacheDir,
    mirror: config.mirror,
    loadTransformers: config.loadTransformers,
  });
  const dims = normalized.dims;
  let disposed = false;
  let disposePromise = null;

  async function embed(text, { signal } = {}) {
    if (disposed) {
      throw rpcError("SEMANTIC_UNAVAILABLE", "local semantic runner has been disposed");
    }
    signal?.throwIfAborted();
    const raw = await provider.embed(text);
    signal?.throwIfAborted();
    if (raw === null || raw === undefined || typeof raw.length !== "number" || raw.length !== dims) {
      const got = raw === null || raw === undefined || typeof raw.length !== "number"
        ? typeof raw : String(raw.length);
      throw invalidOutput(`Invalid local embedding output: expected ${dims} dimensions, got ${got}`);
    }
    const out = new Float32Array(dims);
    for (let index = 0; index < dims; index += 1) {
      const value = raw[index];
      if (typeof value !== "number" || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
        throw invalidOutput(`Invalid local embedding output at index ${index}: expected a finite number`);
      }
      out[index] = value;
    }
    return out;
  }

  function dispose() {
    if (disposePromise !== null) return disposePromise;
    disposed = true;
    disposePromise = Promise.resolve().then(async () => {
      if (typeof provider.dispose === "function") await provider.dispose();
    });
    return disposePromise;
  }

  return { embed, dispose };
}

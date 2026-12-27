import { createHash } from "node:crypto";
import { fail, isPlainRecord, requireObject } from "../../core/errors.mjs";

export const MAX_FRAME_BYTES = 1024 * 1024;

export function normalizeConfig(input) {
  requireObject(input, "config");
  const { model, dims, dtype = "fp32", pooling = "mean", normalize = true } = input;
  if (typeof model !== "string" || !model.trim() || !Number.isSafeInteger(dims) || dims <= 0
    || !["fp32", "fp16", "q8"].includes(dtype) || !["mean", "cls", "max"].includes(pooling)
    || typeof normalize !== "boolean") {
    fail("INVALID_INPUT", "Invalid embedding model configuration");
  }
  return { model: model.trim(), dims, dtype, pooling, normalize };
}

// 启动时只额外传递本地加载所需的两个字段。路径和下载源不参与模型签名或索引兼容性判断。
export function runnerConfig(input) {
  const config = normalizeConfig(input);
  for (const key of ["cacheDir", "mirror"]) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string" || (key === "mirror" && !input[key].trim())) {
      fail("INVALID_INPUT", "Invalid embedding " + key);
    }
    config[key] = input[key];
  }
  return config;
}

export function modelSignature(config) {
  return createHash("sha256").update(JSON.stringify(normalizeConfig(config))).digest("hex");
}

export function compareModelConfigs(current, next) {
  const from = modelSignature(current);
  const to = modelSignature(next);
  return { from, to, additionalInstance: from !== to };
}

export function isIndexCompatible(meta, expectedConfig, { authorized = true, archived = false } = {}) {
  if (!isPlainRecord(meta) || authorized !== true || archived !== false || meta.state === "archived"
    || (Object.hasOwn(meta, "authorized") && meta.authorized !== true)
    || (Object.hasOwn(meta, "archived") && meta.archived !== false)) return false;
  return meta.signature === modelSignature(expectedConfig);
}

export function rpcError(code, message = code) {
  return Object.assign(new Error(message), { name: "ShioriError", code });
}

export function checkTimeout(value) {
  if (!Number.isFinite(value) || value <= 0 || value > 2 ** 31 - 1) fail("INVALID_INPUT", "Invalid timeout");
  return Math.ceil(value);
}

export function encodeFrame(frame) {
  const data = JSON.stringify(frame);
  if (Buffer.byteLength(data) > MAX_FRAME_BYTES) fail("INVALID_INPUT", "Frame too large");
  return data + "\n";
}

// 在字节层按 LF 切帧，残帧跨多次 TCP data 事件时不拆开 UTF-8 码点。
export function createFrameDecoder(onFrame, limit = MAX_FRAME_BYTES) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let parts = [];
  let size = 0;
  return chunk => {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const part = chunk.subarray(start, newline < 0 ? chunk.length : newline);
      size += part.length;
      if (size > limit) fail("INVALID_INPUT", "Frame too large");
      parts.push(part);
      if (newline < 0) return;
      const bytes = Buffer.concat(parts, size);
      parts = [];
      size = 0;
      let frame;
      try { frame = JSON.parse(decoder.decode(bytes)); }
      catch { fail("INVALID_INPUT", "Invalid NDJSON frame"); }
      if (!isPlainRecord(frame) || frame.jsonrpc !== "2.0") fail("INVALID_INPUT", "Invalid RPC frame");
      onFrame(frame);
      start = newline + 1;
    }
  };
}

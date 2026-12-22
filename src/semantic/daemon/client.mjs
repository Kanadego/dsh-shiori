import { spawn } from "node:child_process";
import {
  closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { fail, requireObject } from "../../core/errors.mjs";
import {
  checkTimeout, createFrameDecoder, encodeFrame, modelSignature, normalizeConfig, rpcError,
} from "./protocol.mjs";

const unavailable = () => rpcError("SEMANTIC_UNAVAILABLE");
const server = fileURLToPath(new URL("./server.mjs", import.meta.url));

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

const TRANSIENT_LOCK_ERRORS = new Set(["ENOENT", "EPERM", "EBUSY", "EACCES"]);

// 锁只覆盖端点发现和启动，不覆盖模型加载。持锁进程异常退出后才回收；
// 空文件可能正处于创建与写入 PID 之间，留足启动窗口。
function tryLock(file, startupMs) {
  let fd;
  try { fd = openSync(file, "wx", 0o600); }
  catch (error) {
    if (error.code !== "EEXIST") {
      if (error.code === "EPERM" || error.code === "EBUSY") return false;
      throw error;
    }
    try {
      const pid = Number(readFileSync(file, "utf8"));
      if (pid ? !alive(pid) : Date.now() - statSync(file).mtimeMs > startupMs) unlinkSync(file);
    } catch (e) { if (!TRANSIENT_LOCK_ERRORS.has(e.code)) throw e; }
    return false;
  }
  try { writeFileSync(fd, String(process.pid)); }
  finally { closeSync(fd); }
  return true;
}

function readEndpoint(file, signature) {
  let meta;
  try { meta = JSON.parse(readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
  if (!meta || !alive(meta.pid) || !Number.isInteger(meta.endpoint) || meta.endpoint < 1
    || meta.endpoint > 65535 || typeof meta.token !== "string" || !meta.token) return null;
  if (meta.signature !== signature) throw rpcError("MODEL_MISMATCH");
  return meta;
}

// 一条长连接复用多个请求 id。断线只拒绝在途请求，绝不自动重放推理。
async function connect(meta, handshakeMs) {
  const { token, signature } = meta;
  const socket = createConnection({ host: "127.0.0.1", port: meta.endpoint });
  socket.setNoDelay(true);
  const pending = new Map();
  let next = 0;
  function close() {
    socket.destroy();
    for (const task of pending.values()) task.reject(unavailable());
    pending.clear();
  }
  socket.on("error", close);
  socket.on("close", close);
  const decode = createFrameDecoder(({ id, result, error }) => {
    const task = pending.get(id);
    if (!task) return;
    pending.delete(id);
    if (error) task.reject(rpcError(error.code, error.message));
    else task.resolve(result);
  });
  socket.on("data", bytes => {
    try { decode(bytes); } catch { close(); }
  });

  function send(message) {
    socket.write(encodeFrame({ jsonrpc: "2.0", token, signature, ...message }));
  }
  async function call(method, params, signal) {
    signal?.throwIfAborted();
    if (socket.destroyed) throw unavailable();
    const id = ++next;
    const task = Promise.withResolvers();
    function abort() {
      if (!pending.delete(id)) return;
      task.reject(signal.reason);
      if (!socket.destroyed) send({ method: "cancel", params: { id, timeout: signal.reason?.code === "SEMANTIC_TIMEOUT" } });
    }
    signal?.addEventListener("abort", abort, { once: true });
    pending.set(id, task);
    try {
      send({ id, method, params });
      return await task.promise;
    } finally {
      signal?.removeEventListener("abort", abort);
      pending.delete(id);
    }
  }

  const timer = setTimeout(close, handshakeMs);
  try {
    const hello = await call("hello", {});
    if (hello?.signature !== signature || hello.pid !== meta.pid) throw rpcError("MODEL_MISMATCH");
    return { call, close, get closed() { return socket.destroyed; } };
  } catch (error) {
    close();
    throw error;
  } finally { clearTimeout(timer); }
}

async function discover(options, startupMs, stopped) {
  const { runtimeDir, config } = options;
  const signature = modelSignature(config);
  const endpoint = join(runtimeDir, signature + ".json");
  const lock = join(runtimeDir, signature + ".lock");
  const deadline = performance.now() + startupMs;
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  while (!tryLock(lock, startupMs)) {
    if (stopped() || performance.now() >= deadline) throw unavailable();
    await wait(15);
  }
  try {
    if (stopped()) throw unavailable();
    const existing = readEndpoint(endpoint, signature);
    if (existing) {
      try { return await connect(existing, Math.min(startupMs, 1000)); }
      catch (error) {
        if (error.code === "MODEL_MISMATCH") throw error;
        // 活进程的鉴权失败或暂时繁忙不能当作死亡证据，但若端点已撤回或替换，说明旧实例正优雅退出。
        const current = readEndpoint(endpoint, signature);
        if (current?.token === existing.token) {
          if (alive(existing.pid)) throw error;
        } else if (current) {
          try { return await connect(current, Math.min(startupMs, 1000)); }
          catch (nextError) {
            if (nextError.code === "MODEL_MISMATCH") throw nextError;
            if (readEndpoint(endpoint, signature)?.token === current.token && alive(current.pid)) throw nextError;
          }
        }
      }
    }
    // 已失效的公告由子进程就绪后原子替换，绝不按旧文件中的 PID 终止进程。
    const child = spawn(process.execPath, [server, JSON.stringify(options)], {
      detached: true, stdio: "ignore", windowsHide: true,
    });
    let failed = false;
    child.once("error", () => { failed = true; });
    child.unref();
    try {
      while (!failed && child.exitCode === null && performance.now() < deadline) {
        const meta = readEndpoint(endpoint, signature);
        if (meta?.pid === child.pid) return await connect(meta, Math.min(startupMs, 1000));
        await wait(15);
      }
      throw unavailable();
    } catch (error) {
      // 持锁期间还没有其它客户端能接入这个新实例。失败时只回收本次
      // spawn 的子进程，等退出后再解锁，防止迟到公告覆盖下次启动。
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        child.ref();
        const exited = new Promise(resolve => child.once("exit", resolve));
        if (child.kill("SIGKILL")) await exited;
      }
      if (child.pid) {
        try {
          const meta = JSON.parse(readFileSync(endpoint, "utf8"));
          if (meta?.pid === child.pid && meta.signature === signature) unlinkSync(endpoint);
        } catch { /* 下一次冷启仍会验证残留文件 */ }
      }
      throw error;
    }
  } finally {
    try { unlinkSync(lock); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

// 首个创建端点的客户端决定该实例的调度参数；不同配置的模型按签名隔离。
// runnerPath 指向可信本地 ESM 模块，导出 load(config) -> { embed, dispose? }。
export function createDaemonEmbeddingProvider(input) {
  requireObject(input, "options");
  const {
    config: raw, runtimeDir, runnerPath, timeoutMs = 30_000, startupMs = 10_000,
    idleGraceMs = 120_000, maxBackgroundQueue = 64, concurrency = 1, autoRestart = true,
  } = input;
  const config = normalizeConfig(raw);
  if (![runtimeDir, runnerPath].every(p => typeof p === "string" && p.trim())
    || !Number.isSafeInteger(maxBackgroundQueue) || maxBackgroundQueue < 0
    || !Number.isSafeInteger(concurrency) || concurrency < 1 || typeof autoRestart !== "boolean") {
    fail("INVALID_INPUT", "Invalid daemon options");
  }
  for (const ms of [startupMs, timeoutMs, idleGraceMs]) checkTimeout(ms);
  const options = {
    config, runtimeDir: resolve(runtimeDir), runnerPath: resolve(runnerPath), launcherPid: process.pid,
    idleGraceMs, maxBackgroundQueue, concurrency,
  };
  const active = new Set();
  let closed = false, peer = null, connecting = null;
  function connection() {
    if (closed) throw unavailable();
    if (peer && !peer.closed) return Promise.resolve(peer);
    if (peer && !autoRestart) throw unavailable();
    if (!connecting) {
      connecting = discover(options, startupMs, () => closed).then(client => {
        if (closed) { client.close(); throw unavailable(); }
        peer = client;
        return client;
      }).finally(() => { connecting = null; });
    }
    return connecting;
  }

  async function request(method, params, { signal, timeoutMs: ms = timeoutMs } = {}) {
    const limit = checkTimeout(ms);
    const deadline = performance.now() + limit;
    if (signal?.aborted) throw rpcError("ABORTED");
    const controller = new AbortController();
    const abort = () => controller.abort(rpcError("ABORTED"));
    const timer = setTimeout(() => controller.abort(rpcError("SEMANTIC_TIMEOUT")), limit);
    const cancelled = Promise.withResolvers();
    const onCancel = () => cancelled.reject(controller.signal.reason);
    controller.signal.addEventListener("abort", onCancel, { once: true });
    signal?.addEventListener("abort", abort, { once: true });
    active.add(controller);
    try {
      // 冷启动也计时；单个调用取消不会中止同一客户端的其他发现请求。
      const client = await Promise.race([connection(), cancelled.promise]);
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw rpcError("SEMANTIC_TIMEOUT");
      return await client.call(method, { ...params, timeoutMs: Math.ceil(remaining) }, controller.signal);
    } catch (error) {
      if (["INVALID_INPUT", "SEMANTIC_TIMEOUT", "QUEUE_FULL", "ABORTED", "MODEL_MISMATCH", "UNAUTHORIZED"].includes(error?.code)) throw error;
      throw unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", onCancel);
      active.delete(controller);
    }
  }

  return {
    kind: "local", dims: config.dims, signature: modelSignature(config),
    async embed(text, opts = {}) {
      if (typeof text !== "string") fail("INVALID_INPUT", "Expected string text");
      const vector = await request("embed", { text, priority: opts.priority }, opts);
      if (!Array.isArray(vector) || vector.length !== config.dims || !vector.every(Number.isFinite)) throw unavailable();
      return Float32Array.from(vector);
    },
    stats: options => request("stats", {}, options),
    close() {
      closed = true;
      for (const controller of active) controller.abort(unavailable());
      peer?.close();
    },
  };
}

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createScheduler } from "./scheduler.mjs";
import { checkTimeout, createFrameDecoder, encodeFrame, modelSignature, normalizeConfig, rpcError } from "./protocol.mjs";

// 独立子进程入口。runnerPath 只来自本机启动参数，不允许任何 RPC 指定模块路径。
async function serve(options) {
  const { runtimeDir, runnerPath, launcherPid, idleGraceMs = 120_000 } = options;
  const config = normalizeConfig(options.config);
  const signature = modelSignature(config);
  const scheduler = createScheduler(options);
  const token = randomBytes(32).toString("hex");
  const endpointFile = join(runtimeDir, signature + ".json");
  const startedAt = Date.now();
  const sockets = new Set();
  const clients = new Set();
  const coldMs = [], warmMs = [];
  let loading, model, idleTimer;
  let loadCount = 0, closing = false;

  async function infer(text, signal) {
    const samples = model ? warmMs : coldMs;
    const start = performance.now();
    if (!loading) {
      loadCount++;
      loading = import(pathToFileURL(runnerPath).href)
        .then(module => module.load(config))
        .then(instance => {
          if (typeof instance?.embed !== "function") throw rpcError("SEMANTIC_UNAVAILABLE");
          return instance;
        })
        .catch(error => {
          // 同一批等待者共享这次失败；后续新请求可以重新加载。
          loading = null;
          throw error;
        });
    }
    model = await loading;
    signal.throwIfAborted();
    const vector = await model.embed(text, { signal });
    signal.throwIfAborted();
    const values = Array.from(vector);
    if (values.length !== config.dims || !values.every(value => Number.isFinite(value) && Number.isFinite(Math.fround(value)))) {
      throw rpcError("SEMANTIC_UNAVAILABLE", "Invalid runner output");
    }
    samples.push(performance.now() - start);
    if (samples.length > 64) samples.shift();
    return values;
  }

  function stats() {
    return {
      ...scheduler.stats(), pid: process.pid, launcherPid, startedAt, signature, loadCount,
      activeConnections: clients.size, coldMs, warmMs,
    };
  }

  async function shutdown() {
    if (closing) return;
    closing = true;
    clearTimeout(idleTimer);
    // 在关闭监听之前撤回自己的公告，避免清除后来启动的实例。
    try {
      if (JSON.parse(readFileSync(endpointFile, "utf8")).token === token) rmSync(endpointFile);
    } catch { /* 强杀或占用残留由下一次发现处理 */ }
    server.close();
    for (const socket of sockets) socket.destroy();
    setTimeout(() => process.exit(1), 2000).unref();
    try { await model?.dispose?.(); }
    finally { process.exit(0); }
  }
  function armIdle() {
    if (clients.size || closing || idleTimer) return;
    idleTimer = setTimeout(shutdown, idleGraceMs);
  }

  const server = createServer(socket => {
    if (closing) return socket.destroy();
    sockets.add(socket);
    socket.setNoDelay(true);
    const requests = new Map();
    const handshake = setTimeout(() => socket.destroy(), 3000);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clearTimeout(handshake);
      clients.delete(socket);
      sockets.delete(socket);
      for (const controller of requests.values()) controller.abort();
      armIdle();
    });

    function reply(id, payload) {
      if (!socket.destroyed && socket.writable) socket.write(encodeFrame({ jsonrpc: "2.0", id, ...payload }));
    }

    async function request({ id, method, params = {}, token: credential, signature: expected }) {
      if (credential !== token || expected !== signature || (!clients.has(socket) && method !== "hello")) {
        const code = credential === token && expected !== signature ? "MODEL_MISMATCH" : "UNAUTHORIZED";
        reply(id, { error: { code, message: code } });
        socket.end();
        return;
      }
      if (method === "cancel") {
        const code = params.timeout === true ? "SEMANTIC_TIMEOUT" : "ABORTED";
        requests.get(params.id)?.abort(rpcError(code));
        return;
      }
      if (!Number.isSafeInteger(id) || requests.has(id)) return socket.destroy();
      if (method === "hello") {
        clearTimeout(handshake);
        clearTimeout(idleTimer);
        idleTimer = null;
        clients.add(socket);
        return reply(id, { result: { signature, pid: process.pid } });
      }
      if (method === "stats") return reply(id, { result: stats() });
      const controller = new AbortController();
      requests.set(id, controller);
      try {
        if (method !== "embed" || typeof params.text !== "string") throw rpcError("INVALID_INPUT");
        const result = await scheduler.schedule(signal => infer(params.text, signal), {
          priority: params.priority, timeoutMs: checkTimeout(params.timeoutMs), signal: controller.signal,
        });
        reply(id, { result });
      } catch (error) {
        const code = ["INVALID_INPUT", "QUEUE_FULL", "SEMANTIC_TIMEOUT", "ABORTED"].includes(error?.code)
          ? error.code : "SEMANTIC_UNAVAILABLE";
        reply(id, { error: { code, message: code } });
      } finally {
        requests.delete(id);
      }
    }

    const decode = createFrameDecoder(frame => {
      request(frame).catch(() => socket.destroy());
    });
    socket.on("data", bytes => {
      try { decode(bytes); } catch { socket.destroy(); }
    });
  });

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const meta = { pid: process.pid, endpoint: server.address().port, token, signature, startedAt };
  const temporary = endpointFile + "." + process.pid + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(meta), { flag: "wx", mode: 0o600 });
    renameSync(temporary, endpointFile);
  } finally {
    rmSync(temporary, { force: true });
  }
  armIdle();
}

if (import.meta.main) {
  serve(JSON.parse(process.argv[2])).catch(() => process.exit(1));
}

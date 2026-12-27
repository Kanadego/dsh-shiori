// Shiori 0.7-06 · 共享守护进程语义桥接测试（T25/T26 集成 + local-runner 单测）。
//
// 纪律：只用合成数据与独立临时目录；runner 全部走可控假模块（loadTransformers
// 注入或 runtimeDir 里的 fake-runner.mjs），绝不触发真实模型下载或外网请求。

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createEmbeddingProvider, evaluateModelSwitch } from "../../src/semantic/index.mjs";
import { load as loadLocalRunner } from "../../src/semantic/daemon/local-runner.mjs";
import { modelSignature } from "../../src/semantic/daemon/protocol.mjs";
import { openSemanticVectorStore } from "../../src/semantic/store.mjs";

const BASE_LOCAL = { model: "fake/bridge", dims: 4 };

function expectedVector(text, dims) {
  return Array.from({ length: dims }, (_, index) => index + text.length);
}

function until(fn, timeout = 5000) {
  return (async () => {
    const deadline = Date.now() + timeout;
    do {
      const value = await fn();
      if (value) return value;
      await wait(15);
    } while (Date.now() < deadline);
    assert.fail("Timed out waiting for daemon state");
  })();
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; return true; }
}

function linesOf(text) {
  return text.replaceAll("\r", "").split("\n").filter(Boolean);
}

const FAKE_RUNNER = [
  'import { appendFileSync, existsSync } from "node:fs";',
  'import { setTimeout as wait } from "node:timers/promises";',
  'const record = (line) => appendFileSync(new URL("./events.txt", import.meta.url), line + "\\n");',
  'export async function load(config) {',
  '  if (config.cacheDir) record(JSON.stringify([config.cacheDir, config.mirror]));',
  '  record(`load ${process.pid} ${config.model} ${config.dtype} ${config.dims} ${config.pooling} ${config.normalize}`);',
  '  await wait(config.model === "fake/slow-load" ? 80 : 40);',
  '  return {',
  '    async embed(text, { signal } = {}) {',
  '      signal?.throwIfAborted();',
  '      record(`start ${process.pid} ${text}`);',
  '      if (text === "hold") {',
  '        while (!existsSync(new URL("./release", import.meta.url))) {',
  '          signal?.throwIfAborted();',
  '          await wait(10);',
  '        }',
  '      } else if (text.startsWith("delay:")) {',
  '        await wait(Number(text.slice(6)) || 0);',
  '      } else if (text === "throw") {',
  '        throw new Error("fake embed failure");',
  '      }',
  '      signal?.throwIfAborted();',
  '      record(`end ${process.pid} ${text}`);',
  '      return Float32Array.from({ length: config.dims }, (_, i) => i + text.length);',
  '    },',
  '    async dispose() {',
  '      record(`dispose ${process.pid}`);',
  '    },',
  '  };',
  '}',
  "",
].join("\n");

async function makeFixture(t, options = {}) {
  const runtimeDir = await mkdtemp(join(tmpdir(), "shiori07-bridge-"));
  const runnerPath = join(runtimeDir, "fake-runner.mjs");
  await writeFile(runnerPath, FAKE_RUNNER);
  const baseLocal = { ...BASE_LOCAL, ...(options.local ?? {}) };
  const baseDaemon = {
    runtimeDir, runnerPath, timeoutMs: 8000, startupTimeoutMs: 8000, idleGraceMs: 600,
    ...(options.daemon ?? {}),
  };
  const clients = [];
  const children = new Set();
  const eventsText = () => readFile(join(runtimeDir, "events.txt"), "utf8").catch(() => "");
  const events = async () => linesOf(await eventsText());
  const endpoints = async () => {
    try { return (await readdir(runtimeDir)).filter((name) => name.endsWith(".json")); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
  };
  const livePids = async () => {
    const pids = [];
    for (const file of await endpoints()) {
      try {
        const meta = JSON.parse(await readFile(join(runtimeDir, file), "utf8"));
        if (alive(meta.pid) && !pids.includes(meta.pid)) pids.push(meta.pid);
      } catch { /* stale or racing endpoint */ }
    }
    return pids;
  };
  function open(openOptions = {}) {
    const local = { ...baseLocal, ...(openOptions.local ?? {}) };
    const daemon = { ...baseDaemon, ...(openOptions.daemon ?? {}) };
    const provider = createEmbeddingProvider({ provider: "local", local }, { daemon });
    clients.push(provider);
    return provider;
  }
  t.after(async () => {
    for (const client of clients) { try { client.close(); } catch { /* already closed */ } }
    for (const child of [...children]) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        try { child.kill(); } catch { /* already dead */ }
        await Promise.race([exited, wait(1500)]);
      }
    }
    const grace = Number.isFinite(baseDaemon.idleGraceMs) && baseDaemon.idleGraceMs <= 1500
      ? baseDaemon.idleGraceMs + 500 : 400;
    await until(async () => (await livePids()).length === 0, grace).catch(() => {});
    for (const pid of await livePids()) {
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
    await until(async () => (await livePids()).length === 0, 2000).catch(() => {});
    await wait(30);
    await rm(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });
  return { runtimeDir, runnerPath, baseLocal, baseDaemon, clients, children, events, eventsText, endpoints, livePids, open };
}

test("共享进程实际收到模型目录和镜像，两者不改变模型签名", async t => {
  const fx = await makeFixture(t);
  const local = { cacheDir: join(fx.runtimeDir, "模型 缓存"), mirror: "https://mirror.invalid/" };
  const provider = fx.open({ local });
  await provider.embed("桥接测试");
  assert.deepEqual(JSON.parse((await fx.events())[0]), [local.cacheDir, local.mirror]);
  assert.equal(provider.signature, modelSignature(fx.baseLocal));
});

// ── local-runner 直接单测（注入假运行时，零网络） ────────────────────────────

test("local-runner: 顶层零运行时导入、loadTransformers 注入与 cacheDir/mirror 透传", async () => {
  const source = readFileSync(new URL("../../src/semantic/daemon/local-runner.mjs", import.meta.url), "utf8");
  const packageName = "@huggingface/" + "transformers";
  assert.equal(source.includes(packageName), false, "runner source must not contain the optional runtime package literal");
  assert.equal(source.includes("import("), false, "runner must not dynamically import the runtime at top level");

  const calls = [];
  const extractCalls = [];
  let loaderCalls = 0;
  const fake = {
    env: {},
    async pipeline(...args) {
      calls.push(args);
      return async (text, opts) => {
        extractCalls.push([text, opts]);
        return { data: new Float32Array([1, 2, 3, 4]) };
      };
    },
  };
  const instance = loadLocalRunner({
    model: "fake/local",
    dims: 4,
    dtype: "q8",
    pooling: "cls",
    normalize: false,
    cacheDir: "C:/synthetic/shiori-cache",
    mirror: "https://mirror.invalid/",
    loadTransformers: async () => { loaderCalls += 1; return fake; },
  });
  assert.equal(typeof instance.embed, "function");
  assert.equal(typeof instance.dispose, "function");
  assert.equal(loaderCalls, 0, "load() must stay lazy and not call loadTransformers");
  assert.equal(calls.length, 0);

  const first = await instance.embed("猫咪");
  assert.ok(first instanceof Float32Array);
  assert.deepEqual([...first], [1, 2, 3, 4]);
  assert.equal(loaderCalls, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ["feature-extraction", "fake/local", { dtype: "q8" }]);
  assert.equal(fake.env.allowLocalModels, true);
  assert.equal(fake.env.cacheDir, "C:/synthetic/shiori-cache");
  assert.equal(fake.env.remoteHost, "https://mirror.invalid/");
  assert.equal(extractCalls.length, 1);
  assert.equal(extractCalls[0][0], "猫咪");
  assert.deepEqual(extractCalls[0][1], { pooling: "mean", normalize: true });

  const second = await instance.embed("再来一次");
  assert.deepEqual([...second], [1, 2, 3, 4]);
  assert.equal(loaderCalls, 1, "pipeline must be reused after first load");
  assert.equal(calls.length, 1);
  await instance.dispose();
});

test("local-runner: 信号前后检查、输出有限性校验、dispose 幂等与无效配置", async () => {
  const gates = [];
  let loaderCalls = 0;
  let pipelineCalls = 0;
  let extractorCalls = 0;
  const fake = {
    env: {},
    async pipeline() {
      pipelineCalls += 1;
      return async (text) => {
        extractorCalls += 1;
        if (text === "wait") {
          const gate = Promise.withResolvers();
          gates.push(gate);
          await gate.promise;
        }
        return { data: new Float32Array([1, 2, 3, 4]) };
      };
    },
  };
  const instance = loadLocalRunner({
    model: "fake/local", dims: 4,
    loadTransformers: async () => {
      loaderCalls += 1;
      return fake;
    },
  });

  const pre = new AbortController();
  pre.abort();
  await assert.rejects(
    instance.embed("before", { signal: pre.signal }),
    (error) => error?.name === "AbortError" || error?.code === "ABORTED",
  );
  assert.equal(gates.length, 0, "pre-aborted signal must stop before inference starts");
  assert.equal(loaderCalls, 0, "pre-aborted signal must not load the runtime");
  assert.equal(pipelineCalls, 0, "pre-aborted signal must not create a pipeline");
  assert.equal(extractorCalls, 0, "pre-aborted signal must not start inference");

  const mid = new AbortController();
  const pending = instance.embed("wait", { signal: mid.signal });
  await until(() => gates.length === 1, 2000);
  mid.abort();
  gates[0].resolve();
  await assert.rejects(
    pending,
    (error) => error?.name === "AbortError" || error?.code === "ABORTED",
  );

  const good = await instance.embed("正常");
  assert.deepEqual([...good], [1, 2, 3, 4]);

  const invalidOutputs = [
    ["short", new Float32Array([1, 2])],
    ["long", new Float32Array([1, 2, 3, 4, 5])],
    ["nan", Float32Array.from([1, NaN, 3, 4])],
    ["infinity", Float32Array.from([1, Infinity, 3, 4])],
  ];
  for (const [label, data] of invalidOutputs) {
    const bad = loadLocalRunner({
      model: "fake/local", dims: 4,
      loadTransformers: async () => ({ env: {}, pipeline: async () => async () => ({ data }) }),
    });
    await assert.rejects(bad.embed("x"), { code: "SEMANTIC_UNAVAILABLE" }, label);
    await bad.dispose();
  }

  const disposeFirst = instance.dispose();
  const disposeSecond = instance.dispose();
  assert.equal(disposeFirst, disposeSecond, "dispose must be idempotent and return the same promise");
  await disposeFirst;
  await instance.dispose();
  await assert.rejects(instance.embed("after-dispose"), { code: "SEMANTIC_UNAVAILABLE" });
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(instance.embed("after-dispose-aborted", { signal: aborted.signal }), { code: "SEMANTIC_UNAVAILABLE" });

  const invalidConfigs = [
    null,
    {},
    { model: "", dims: 4 },
    { model: "fake/local", dims: 0 },
    { model: "fake/local", dims: 4, dtype: "int8" },
    { model: "fake/local", dims: 4, pooling: "sum" },
    { model: "fake/local", dims: 4, normalize: "yes" },
    { model: "fake/local", dims: 4, cacheDir: 123 },
    { model: "fake/local", dims: 4, mirror: "" },
  ];
  for (const config of invalidConfigs) {
    assert.throws(() => loadLocalRunner(config), { code: "INVALID_INPUT" }, JSON.stringify(config));
  }
});

// ── Provider 工厂契约与 daemon 选项校验 ─────────────────────────────────────

test("createEmbeddingProvider: 单参契约冻结形状，daemon 配置校验与默认 runner 接线", () => {
  const single = createEmbeddingProvider({ provider: "local", local: { model: "fake/bridge", dims: 4 } });
  assert.equal(single.kind, "local");
  assert.equal(single.dims, 4);
  assert.equal(typeof single.embed, "function");
  assert.equal(Object.isFrozen(single), true);
  assert.deepEqual(Object.keys(single).sort(), ["dims", "embed", "kind"]);
  assert.equal(createEmbeddingProvider({ provider: "none" }, { daemon: { runtimeDir: 123 } }), null);

  const runtimeDir = join(tmpdir(), "shiori07-validation-unused");
  const local = { model: "fake/bridge", dims: 4 };
  const badOptions = [
    { daemon: null },
    { daemon: "bad" },
    { daemon: [] },
    { daemon: {} },
    { daemon: { runtimeDir: "" } },
    { daemon: { runtimeDir: "   " } },
    { daemon: { runtimeDir, priority: "urgent" } },
    { daemon: { runtimeDir, maxQueueSize: -1 } },
    { daemon: { runtimeDir, maxQueueSize: 1.5 } },
    { daemon: { runtimeDir, startupTimeoutMs: 0 } },
    { daemon: { runtimeDir, timeoutMs: -5 } },
    { daemon: { runtimeDir, idleGraceMs: -1 } },
    { daemon: { runtimeDir, concurrency: 0 } },
    { daemon: { runtimeDir, autoRestart: "yes" } },
    { daemon: { runtimeDir, runnerPath: "" } },
  ];
  for (const bad of badOptions) {
    assert.throws(
      () => createEmbeddingProvider({ provider: "local", local }, bad),
      (error) => error.code === "INVALID_INPUT",
      JSON.stringify(bad),
    );
  }
  const indexSource = linesOf(readFileSync(new URL("../../src/semantic/index.mjs", import.meta.url), "utf8"));
  assert.ok(
    indexSource.some((line) => !line.trimStart().startsWith("//")
      && line.includes("./daemon/local-runner.mjs") && line.includes("import.meta.url")),
    "default daemon runnerPath must resolve ./daemon/local-runner.mjs via import.meta.url",
  );
  assert.equal(existsSync(new URL("../../src/semantic/daemon/local-runner.mjs", import.meta.url)), true);
});

// ── T25 三独立客户端并发冷启 ────────────────────────────────────────────────

function spawnNodeClient(fixture, program) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
    stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
  });
  fixture.children.add(child);
  child.on("exit", () => fixture.children.delete(child));
  const pending = new Map();
  let nextId = 0;
  let started = false;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const readyTimer = setTimeout(() => { if (!started) rejectReady(new Error("child ready timeout")); }, 10000);
  child.on("message", (message) => {
    if (message?.ready && !started) {
      started = true;
      clearTimeout(readyTimer);
      resolveReady();
      return;
    }
    if (message && typeof message.id === "number" && pending.has(message.id)) {
      const task = pending.get(message.id);
      pending.delete(message.id);
      task.resolve(message);
    }
  });
  child.on("exit", (code, signal) => {
    if (!started) { clearTimeout(readyTimer); rejectReady(new Error(`child exited before ready code=${code} signal=${signal}`)); }
    for (const task of pending.values()) task.reject(new Error(`child exited code=${code} signal=${signal}`));
    pending.clear();
  });
  child.on("error", (error) => {
    if (!started) rejectReady(error);
    for (const task of pending.values()) task.reject(error);
    pending.clear();
  });
  function call(message, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`child request timeout: ${message.cmd}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      child.send({ ...message, id }, (error) => {
        if (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    });
  }
  return { child, ready, call };
}

test("T25 三个独立客户端并发冷启单实例单加载，首端退出其余继续", { timeout: 25000 }, async (t) => {
  const fixture = await makeFixture(t, { daemon: { idleGraceMs: 800 } });
  const indexUrl = new URL("../../src/semantic/index.mjs", import.meta.url).href;
  const daemonOptions = {
    runtimeDir: fixture.runtimeDir,
    runnerPath: fixture.runnerPath,
    timeoutMs: 8000,
    startupTimeoutMs: 8000,
    idleGraceMs: 800,
  };
  const childProgram = [
    `import { createEmbeddingProvider } from ${JSON.stringify(indexUrl)};`,
    `const input = ${JSON.stringify({ local: fixture.baseLocal, daemon: daemonOptions })};`,
    "const provider = createEmbeddingProvider({ provider: \"local\", local: input.local }, { daemon: input.daemon });",
    "process.on(\"message\", async (message) => {",
    "  if (!message || typeof message !== \"object\") return;",
    "  if (message.cmd === \"exit\") {",
    "    try { provider.close(); } catch {}",
    "    setTimeout(() => process.exit(0), 30);",
    "    return;",
    "  }",
    "  try {",
    "    if (message.cmd === \"stats\") {",
    "      const stats = await provider.stats();",
    "      process.send({ id: message.id, ok: true, stats });",
    "    } else if (message.cmd === \"embed\") {",
    "      const vector = await provider.embed(message.text);",
    "      process.send({ id: message.id, ok: true, vector: [...vector] });",
    "    }",
    "  } catch (error) {",
    "    process.send({ id: message.id, ok: false, code: error?.code, message: error?.message });",
    "  }",
    "});",
    "process.send({ ready: true });",
  ].join("\n");

  const clients = [
    spawnNodeClient(fixture, childProgram),
    spawnNodeClient(fixture, childProgram),
    spawnNodeClient(fixture, childProgram),
  ];
  await Promise.all(clients.map((client) => client.ready));
  const embedReplies = await Promise.all(clients.map((client) => client.call({ cmd: "embed", text: "猫咪" })));
  for (const reply of embedReplies) {
    assert.equal(reply.ok, true, `embed failed: ${reply.code} ${reply.message}`);
    assert.deepEqual(reply.vector, expectedVector("猫咪", 4));
  }
  const statsReplies = await Promise.all(clients.map((client) => client.call({ cmd: "stats" })));
  for (const reply of statsReplies) assert.equal(reply.ok, true, `stats failed: ${reply.code} ${reply.message}`);
  const statsList = statsReplies.map((reply) => reply.stats);
  const daemonPid = statsList[0].pid;
  const expectedSig = modelSignature(fixture.baseLocal);
  for (const stats of statsList) {
    assert.equal(stats.pid, daemonPid, "all three clients must share one daemon process");
    assert.equal(stats.loadCount, 1, "cold start must load the runner exactly once");
    assert.equal(stats.activeConnections, 3);
    assert.equal(stats.signature, expectedSig);
  }
  assert.equal((await fixture.endpoints()).length, 1);
  assert.equal((await fixture.events()).filter((line) => line.startsWith("load ")).length, 1);

  const firstIndex = clients.findIndex((client) => client.child.pid === statsList[0].launcherPid);
  assert.ok(firstIndex >= 0, "daemon launcherPid must match one of the spawned children");
  const firstClient = clients[firstIndex];
  const firstExit = once(firstClient.child, "exit");
  firstClient.child.send({ cmd: "exit" });
  await firstExit;
  const remaining = clients.filter((_, index) => index !== firstIndex);
  await until(async () => {
    const reply = await remaining[0].call({ cmd: "stats" });
    return reply.ok && reply.stats.activeConnections === 2;
  }, 5000);
  const laterReplies = await Promise.all(remaining.map((client) => client.call({ cmd: "embed", text: "狗" })));
  for (const reply of laterReplies) {
    assert.equal(reply.ok, true, `remaining client failed: ${reply.code} ${reply.message}`);
    assert.deepEqual(reply.vector, expectedVector("狗", 4));
  }
  const finalReplies = await Promise.all(remaining.map((client) => client.call({ cmd: "stats" })));
  const finalStats = finalReplies[0].stats;
  assert.equal(finalStats.pid, daemonPid);
  assert.equal(finalStats.loadCount, 1, "surviving clients must reuse the same loaded daemon");
  assert.equal(finalStats.activeConnections, 2);
  assert.ok(finalStats.warmMs.length >= 2, "requests after cold start are warm samples");
  for (const client of remaining) {
    if (client.child.exitCode !== null || client.child.signalCode !== null) continue;
    const exited = once(client.child, "exit");
    client.child.send({ cmd: "exit" });
    await Promise.race([exited, wait(2000)]);
  }
});

// ── T25 签名隔离、切换提示与旧索引安全读 ────────────────────────────────────

test("T25 切模型/精度/维度起独立实例并提示开销，旧索引安全读零命中", { timeout: 25000 }, async (t) => {
  const fixture = await makeFixture(t, { daemon: { idleGraceMs: 900 } });
  const variants = [
    { model: "fake/bridge", dims: 4 },
    { model: "fake/other", dims: 4 },
    { model: "fake/bridge", dims: 4, dtype: "q8" },
    { model: "fake/bridge", dims: 6 },
  ];
  const providers = variants.map((local) => fixture.open({ local }));
  const pids = [];
  const signatures = [];
  for (let index = 0; index < providers.length; index += 1) {
    const vector = await providers[index].embed("喵");
    assert.equal(vector.length, variants[index].dims);
    assert.deepEqual([...vector], expectedVector("喵", variants[index].dims));
    const stats = await providers[index].stats();
    pids.push(stats.pid);
    signatures.push(stats.signature);
    assert.equal(stats.loadCount, 1);
  }
  assert.equal(new Set(pids).size, variants.length, "each signature must own an independent daemon");
  assert.equal(new Set(signatures).size, variants.length);
  assert.equal((await fixture.endpoints()).length, variants.length);
  const loadEvents = (await fixture.events()).filter((line) => line.startsWith("load "));
  assert.equal(loadEvents.length, variants.length);

  const base = { model: "fake/bridge", dims: 4 };
  const switches = [
    { model: "fake/other" },
    { dtype: "q8" },
    { dims: 6 },
    { pooling: "cls" },
    { normalize: false },
  ];
  for (const change of switches) {
    const next = { ...base, ...change };
    const result = evaluateModelSwitch(base, next);
    assert.equal(result.from, modelSignature(base));
    assert.equal(result.to, modelSignature(next));
    assert.equal(result.additionalInstance, true, JSON.stringify(change));
    assert.equal(typeof result.notice, "string");
    assert.ok(result.notice.includes("额外"), `notice must mention extra: ${result.notice}`);
    assert.ok(result.notice.includes("推理实例"), `notice must mention inference instance: ${result.notice}`);
    assert.ok(result.notice.includes("内存"), `notice must mention memory: ${result.notice}`);
  }
  const same = evaluateModelSwitch(base, { dims: 4, model: " fake/bridge ", dtype: "fp32", pooling: "mean", normalize: true });
  assert.equal(same.additionalInstance, false);
  assert.equal(same.notice, null);
  assert.equal(same.from, same.to);

  const stateRoot = join(fixture.runtimeDir, "state");
  const baseStore = await openSemanticVectorStore({ stateRoot, scopeId: "amber", model: base.model, dims: base.dims });
  baseStore.upsert("spark-old", 1, [1, 0, 0, 0]);
  await baseStore.save();
  const goodFlags = { expectedConfig: base, authorized: true, archived: false };
  assert.ok(baseStore.getCompatible("spark-old", goodFlags) !== null, "base config must hit old vector");
  assert.equal(baseStore.getCompatible("spark-old", { ...goodFlags, authorized: false }), null);
  assert.equal(baseStore.getCompatible("spark-old", { ...goodFlags, archived: true }), null);
  for (const change of switches) {
    const config = { ...base, ...change };
    const switched = await openSemanticVectorStore({ stateRoot, scopeId: "amber", ...config });
    assert.equal(switched.size(), 0, `${JSON.stringify(change)} must not reuse old index`);
    assert.ok(switched.lastLoadError.length > 0, `${JSON.stringify(change)} should record why old index was dropped`);
    assert.equal(switched.getCompatible("spark-old", { expectedConfig: config, authorized: true, archived: false }), null);
    assert.equal(switched.isCompatible({ expectedConfig: config, authorized: true, archived: false }), false);
  }
});

// ── T26 调度：队列有界、前台优先、超时释放 ──────────────────────────────────

test("T26 后台队列有界、前台查询优先、超时释放", { timeout: 25000 }, async (t) => {
  const fixture = await makeFixture(t, { daemon: { maxQueueSize: 1, idleGraceMs: 800 } });
  const a = fixture.open();
  const b = fixture.open();
  await a.embed("预热");
  const initial = await b.stats();
  assert.equal(initial.loadCount, 1);
  assert.equal(initial.activeConnections, 2);
  const pid = initial.pid;

  const held = a.embed("hold");
  await until(async () => (await fixture.events()).includes(`start ${pid} hold`), 3000);
  const background = a.embed("bg-task", { priority: "background" });
  await until(async () => (await b.stats()).backgroundQueued === 1, 3000);
  await assert.rejects(b.embed("overflow-bg", { priority: "background" }), { code: "QUEUE_FULL" });
  await assert.rejects(b.embed("timeout-fg", { timeoutMs: 120 }), { code: "SEMANTIC_TIMEOUT" });
  await until(async () => {
    const stats = await b.stats();
    return stats.timeouts === 1 && stats.foregroundQueued === 0;
  }, 3000);
  const foreground = b.embed("front-query");
  await until(async () => (await b.stats()).foregroundQueued === 1, 3000);
  await writeFile(join(fixture.runtimeDir, "release"), "");
  const [holdVector, fgVector, bgVector] = await Promise.all([held, foreground, background]);
  assert.deepEqual([...holdVector], expectedVector("hold", 4));
  assert.deepEqual([...fgVector], expectedVector("front-query", 4));
  assert.deepEqual([...bgVector], expectedVector("bg-task", 4));

  const eventLines = await fixture.events();
  const prefix = `start ${pid} `;
  const startOrder = eventLines.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  assert.ok(startOrder.indexOf("hold") >= 0);
  assert.ok(startOrder.indexOf("front-query") > startOrder.indexOf("hold"), "foreground query must run before background task");
  assert.ok(startOrder.indexOf("bg-task") > startOrder.indexOf("front-query"));
  assert.equal(startOrder.includes("overflow-bg"), false, "overflowed background request must never start");
  assert.equal(startOrder.includes("timeout-fg"), false, "timed out request must never start");
  const finalStats = await b.stats();
  assert.equal(finalStats.foregroundQueued, 0);
  assert.equal(finalStats.backgroundQueued, 0);
  assert.equal(finalStats.timeouts, 1);
  assert.equal(finalStats.loadCount, 1);
  assert.equal(finalStats.activeConnections, 2);
});

// ── T26 生命周期：首端退出、崩溃重连 ────────────────────────────────────────

test("T26 关闭首端其余继续、崩溃在途失败且新请求自动重连", { timeout: 25000 }, async (t) => {
  const fixture = await makeFixture(t, { daemon: { idleGraceMs: 800 } });
  const a = fixture.open();
  const b = fixture.open();
  await a.embed("预热");
  const s0 = await b.stats();
  assert.equal(s0.loadCount, 1);
  assert.equal(s0.activeConnections, 2);
  const oldPid = s0.pid;

  a.close();
  await until(async () => (await b.stats()).activeConnections === 1, 3000);
  const afterClose = await b.embed("首端退出后");
  assert.deepEqual([...afterClose], expectedVector("首端退出后", 4));
  const s1 = await b.stats();
  assert.equal(s1.pid, oldPid, "closing the first client must not recycle the daemon");
  assert.equal(s1.loadCount, 1);
  assert.ok(s1.warmMs.length >= 1);

  const inFlight = b.embed("hold");
  await until(async () => (await fixture.events()).includes(`start ${oldPid} hold`), 3000);
  process.kill(oldPid, "SIGKILL");
  await assert.rejects(inFlight, { code: "SEMANTIC_UNAVAILABLE" });
  await until(() => !alive(oldPid), 3000);

  const recovered = await b.embed("重连恢复");
  assert.deepEqual([...recovered], expectedVector("重连恢复", 4));
  const s2 = await b.stats();
  assert.notEqual(s2.pid, oldPid, "new request must auto-spawn a replacement daemon");
  assert.equal(s2.loadCount, 1);
  assert.equal(s2.signature, s0.signature);
  assert.equal(s2.activeConnections, 1);
  const eventLines = await fixture.events();
  const holdStarts = eventLines.filter((line) => line.startsWith("start ") && line.endsWith(" hold"));
  assert.equal(holdStarts.length, 1, "in-flight request must not be replayed after reconnect");
  const loads = eventLines.filter((line) => line.startsWith("load "));
  assert.equal(loads.length, 2, "old and replacement daemon each load once");
});

// ── T26 空闲回收：默认 120s、短宽限自动退出与重连取消 ────────────────────────

test("T26 默认 idleGraceMs 为 120_000：源码口径与断开 350ms 仍存活", { timeout: 15000 }, async (t) => {
  const clientSource = linesOf(readFileSync(new URL("../../src/semantic/daemon/client.mjs", import.meta.url), "utf8"));
  const serverSource = linesOf(readFileSync(new URL("../../src/semantic/daemon/server.mjs", import.meta.url), "utf8"));
  const isCodeDefault = (line) => !line.trimStart().startsWith("//") && line.includes("idleGraceMs = 120_000");
  assert.equal(clientSource.some(isCodeDefault), true, "client default idleGraceMs must be 120_000");
  assert.equal(serverSource.some(isCodeDefault), true, "server default idleGraceMs must be 120_000");

  const fixture = await makeFixture(t, { daemon: { idleGraceMs: undefined } });
  const provider = fixture.open({ daemon: { idleGraceMs: undefined } });
  const stats = await provider.stats();
  assert.equal(stats.loadCount, 0, "stats must not trigger model loading");
  assert.ok(alive(stats.pid));
  assert.equal((await fixture.endpoints()).length, 1);
  provider.close();
  await wait(350);
  assert.equal(alive(stats.pid), true, "default 120s grace must keep daemon alive after 350ms");
  assert.equal((await fixture.endpoints()).length, 1, "endpoint must remain published during default grace");
  process.kill(stats.pid, "SIGKILL");
  await until(() => !alive(stats.pid), 3000);
});

test("T26 短 idleGraceMs 自动回收（记 dispose），宽限内重连取消回收", { timeout: 30000 }, async (t) => {
  const fixture = await makeFixture(t, { daemon: { idleGraceMs: 600 } });
  const a = fixture.open();
  const b = fixture.open();
  await a.embed("回收前");
  const s0 = await b.stats();
  const firstPid = s0.pid;
  assert.equal(s0.activeConnections, 2);
  const firstCloseAt = performance.now();
  a.close();
  b.close();
  await until(() => !alive(firstPid), 5000);
  const firstExitMs = performance.now() - firstCloseAt;
  assert.ok(firstExitMs >= 400, `idle grace 600ms must delay exit, got ${firstExitMs.toFixed(1)}ms`);
  assert.equal(linesOf(await fixture.eventsText()).includes(`dispose ${firstPid}`), true, "graceful exit must dispose runner");
  await until(async () => (await fixture.endpoints()).length === 0, 2000);

  const c = fixture.open();
  const cVector = await c.embed("重连前");
  assert.deepEqual([...cVector], expectedVector("重连前", 4));
  const s1 = await c.stats();
  const secondPid = s1.pid;
  assert.notEqual(secondPid, firstPid);
  assert.equal(s1.loadCount, 1);
  c.close();
  await wait(150);
  assert.equal(alive(secondPid), true, "daemon must still be inside the 600ms grace window");
  const d = fixture.open();
  const reconnected = await d.embed("宽限内重连");
  assert.deepEqual([...reconnected], expectedVector("宽限内重连", 4));
  const s2 = await d.stats();
  assert.equal(s2.pid, secondPid, "reconnect during grace must reuse the same daemon");
  assert.equal(s2.loadCount, 1, "reconnect must reuse the warm loaded model");
  assert.equal(s2.activeConnections, 1);
  await wait(750);
  const s3 = await d.stats();
  assert.equal(s3.pid, secondPid);
  assert.equal(alive(secondPid), true, "new hello must cancel pending idle shutdown");
  assert.equal(linesOf(await fixture.eventsText()).includes(`dispose ${secondPid}`), false, "no dispose while reconnected");
  const secondCloseAt = performance.now();
  d.close();
  await until(() => !alive(secondPid), 5000);
  const secondExitMs = performance.now() - secondCloseAt;
  assert.ok(secondExitMs >= 400, `second idle exit must honor grace, got ${secondExitMs.toFixed(1)}ms`);
  assert.equal(linesOf(await fixture.eventsText()).includes(`dispose ${secondPid}`), true);
  t.diagnostic(`T26 idle-reclaim pid=${firstPid} exitMs=${firstExitMs.toFixed(1)}; reconnect-reclaim pid=${secondPid} exitMs=${secondExitMs.toFixed(1)}`);
});

// ── T26 冷/暖延迟分布、超时率与退出记录 ────────────────────────────────────

function summarizeLatency(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const pick = (fraction) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))];
  const total = sorted.reduce((sum, value) => sum + value, 0);
  const round = (value) => Number(value.toFixed(3));
  return {
    n: sorted.length,
    minMs: round(sorted[0]),
    p50Ms: round(pick(0.5)),
    p95Ms: round(pick(0.95)),
    maxMs: round(sorted[sorted.length - 1]),
    meanMs: round(total / sorted.length),
  };
}

test("T26 冷暖延迟分布、样本量、超时率与退出记录", { timeout: 25000 }, async (t) => {
  const fixture = await makeFixture(t, { daemon: { idleGraceMs: 700 } });
  const a = fixture.open();
  const b = fixture.open();
  await a.embed("冷启动");
  const s1 = await b.stats();
  assert.equal(s1.loadCount, 1);
  assert.equal(s1.coldMs.length, 1, "first request is one cold sample");
  assert.equal(s1.warmMs.length, 0);
  assert.equal(s1.activeConnections, 2);
  assert.ok(s1.coldMs[0] >= 15, `cold sample should include runner load delay, got ${s1.coldMs[0]}`);
  const pid = s1.pid;

  const WARM = 40;
  for (let index = 0; index < WARM; index += 1) {
    const vector = await (index % 2 === 0 ? a : b).embed(`暖${index}`);
    assert.equal(vector.length, 4);
  }
  const held = a.embed("hold");
  await until(async () => (await fixture.events()).includes(`start ${pid} hold`), 3000);
  await assert.rejects(b.embed("超时探针", { timeoutMs: 120 }), { code: "SEMANTIC_TIMEOUT" });
  await until(async () => (await b.stats()).timeouts === 1, 3000);
  await writeFile(join(fixture.runtimeDir, "release"), "");
  await held;
  const finalStats = await b.stats();
  assert.equal(finalStats.loadCount, 1);
  assert.equal(finalStats.coldMs.length, 1);
  assert.equal(finalStats.warmMs.length, WARM + 1, "40 warm probes + the released hold request");
  assert.equal(finalStats.timeouts, 1);
  assert.ok(finalStats.warmMs.every((value) => Number.isFinite(value) && value >= 0));
  const cold = summarizeLatency(finalStats.coldMs);
  const warm = summarizeLatency(finalStats.warmMs);
  const completed = finalStats.coldMs.length + finalStats.warmMs.length;
  const attempted = completed + finalStats.timeouts;
  const timeoutRate = finalStats.timeouts / attempted;

  const closeAt = performance.now();
  a.close();
  b.close();
  await until(() => !alive(pid), 5000);
  const idleExitMs = performance.now() - closeAt;
  const disposeRecorded = linesOf(await fixture.eventsText()).includes(`dispose ${pid}`);
  assert.equal(disposeRecorded, true, "graceful exit must record dispose");
  assert.ok(idleExitMs >= 500, `idle exit should honor 700ms grace, got ${idleExitMs.toFixed(1)}ms`);
  assert.equal((await fixture.endpoints()).length, 0, "endpoint must be withdrawn on exit");
  t.diagnostic(
    `T26 latency cold=${JSON.stringify(cold)} warm=${JSON.stringify(warm)} `
      + `completedSamples=${completed} timeouts=${finalStats.timeouts} attempted=${attempted} `
      + `timeoutRate=${(timeoutRate * 100).toFixed(2)}% idleExitMs=${idleExitMs.toFixed(1)} disposeRecorded=${disposeRecorded}`,
  );
});

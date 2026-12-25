import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import {
  modelSignature, isIndexCompatible, compareModelConfigs, createScheduler,
  createDaemonEmbeddingProvider, encodeFrame, createFrameDecoder,
} from "../../src/semantic/daemon/index.mjs";

const config = { model: "fake/one", dims: 2, dtype: "fp32", pooling: "mean", normalize: true };
const changes = [{ model: "fake/two" }, { dims: 3 }, { dtype: "q8" }, { pooling: "cls" }, { normalize: false }];

test("T25 签名规范、五维隔离、索引撤权与归档", () => {
  const signature = modelSignature(config);
  assert.equal(signature, modelSignature({ dims: 2, model: " fake/one " }));
  assert.equal(isIndexCompatible({ signature }, config), true);
  for (const change of changes) {
    const other = { ...config, ...change };
    assert.notEqual(signature, modelSignature(other));
    assert.equal(compareModelConfigs(config, other).additionalInstance, true);
    assert.equal(isIndexCompatible({ signature }, other), false);
  }
  assert.equal(compareModelConfigs(config, config).additionalInstance, false);
  for (const flags of [{ archived: true }, { authorized: false }]) {
    assert.equal(isIndexCompatible({ signature }, config, flags), false);
    assert.equal(isIndexCompatible({ signature, ...flags }, config), false);
  }
  for (const bad of [null, {}, { ...config, dims: 0 }, { ...config, model: " " }, { ...config, dtype: "bad" },
    { ...config, pooling: null }, { ...config, normalize: 1 }]) {
    assert.throws(() => modelSignature(bad), { code: "INVALID_INPUT" });
  }
});

test("NDJSON 拆包、粘包、跨 UTF-8 边界，超长或无效帧拒绝", () => {
  const list = [];
  const decode = createFrameDecoder(frame => list.push(frame));
  const frame = { jsonrpc: "2.0", id: 1, result: "猫\n🌿" };
  const bytes = Buffer.from(encodeFrame(frame));
  for (const byte of bytes) decode(Buffer.of(byte));
  decode(Buffer.concat([bytes, bytes]));
  assert.deepEqual(list, [frame, frame, frame]);
  assert.throws(() => decode(Buffer.from("bad\n")), { code: "INVALID_INPUT" });
  assert.throws(() => createFrameDecoder(() => {}, 5)(Buffer.from("123456")), { code: "INVALID_INPUT" });
});

test("T26 调度器超时释放等待，但忽略取消的推理不提前释放槽", async () => {
  const q = createScheduler({ maxBackgroundQueue: 1 });
  const gate = Promise.withResolvers();
  const order = [];
  const stuck = q.schedule(async () => { order.push("run"); await gate.promise; }, { timeoutMs: 25 });
  const bg = q.schedule(() => order.push("bg"), { priority: "background" });
  await assert.rejects(q.schedule(() => {}, { priority: "background" }), { code: "QUEUE_FULL" });
  const fg = q.schedule(() => order.push("fg"));
  await assert.rejects(stuck, { code: "SEMANTIC_TIMEOUT" });
  assert.deepEqual(order, ["run"]);
  assert.equal(q.stats().timeouts, 1);
  gate.resolve();
  await Promise.all([bg, fg]);
  assert.deepEqual(order, ["run", "fg", "bg"]);
});

async function until(fn, timeout = 5000) {
  const end = Date.now() + timeout;
  do {
    const value = await fn();
    if (value) return value;
    await wait(15);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for daemon state");
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

const runner = `
import { appendFile, access } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
const record = value => appendFile(new URL("./events.txt", import.meta.url), value + "\\n");
let first = true;
export async function load(config) {
  await record("load " + process.pid);
  await wait(35);
  if (config.model === "fake/retry" && first) {
    first = false;
    throw new Error("cold");
  }
  return {
    async embed(text) {
      await record("embed " + text);
      if (text === "hold") {
        while (!await access(new URL("./release", import.meta.url)).then(() => true, () => false)) await wait(5);
      }
      if (text === "fail") throw new Error("fake failure");
      return Float32Array.from({ length: config.dims }, (_, i) => i + text.length);
    },
    async dispose() {
      await record("dispose-start " + process.pid);
      if (config.model === "fake/slow-dispose") {
        while (!await access(new URL("./release-dispose", import.meta.url)).then(() => true, () => false)) await wait(5);
      }
      await record("dispose " + process.pid);
    },
  };
}
`;

async function fixture(t, overrides = {}) {
  const runtimeDir = await mkdtemp(join(tmpdir(), "shiori-daemon-"));
  const runnerPath = join(runtimeDir, "fake.mjs");
  const options = { config, runtimeDir, runnerPath, idleGraceMs: 400, timeoutMs: 5000, ...overrides };
  const clients = [], children = [];
  const events = () => readFile(join(runtimeDir, "events.txt"), "utf8").catch(() => "");
  const endpoints = async () => (await readdir(runtimeDir)).filter(name => name.endsWith(".json"));
  const metadata = async () => JSON.parse(await readFile(join(runtimeDir, (await endpoints())[0]), "utf8"));
  function open(extra) {
    const provider = createDaemonEmbeddingProvider({ ...options, ...extra });
    clients.push(provider);
    return provider;
  }
  t.after(async () => {
    for (const client of clients) client.close();
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill();
        await exit;
      }
    }
    // 失败路径也只清理本夹具启动且仍有端点的进程。
    await until(async () => (await endpoints()).length === 0, 1500).catch(async () => {
      for (const file of await endpoints()) {
        const { pid } = JSON.parse(await readFile(join(runtimeDir, file), "utf8"));
        if (Number.isSafeInteger(pid) && pid > 1 && alive(pid)) {
          process.kill(pid, "SIGKILL");
          await until(() => !alive(pid));
        }
      }
    });
    await rm(runtimeDir, { recursive: true, force: true, maxRetries: 5 });
  });
  await writeFile(runnerPath, runner);
  return { runtimeDir, options, events, endpoints, metadata, open, children };
}

// 每个客户端有独立模块缓存和进程。先全部就绪，再通过 IPC 同时放行。
function spawnClient(f) {
  const url = new URL("../../src/semantic/daemon/index.mjs", import.meta.url).href;
  const program = `
    import { createDaemonEmbeddingProvider } from ${JSON.stringify(url)};
    const client = createDaemonEmbeddingProvider(${JSON.stringify(f.options)});
    process.on("message", async text => {
      if (text === "exit") process.exit(0);
      const vector = await client.embed(text);
      process.send({ vector: [...vector], stats: await client.stats() });
    });
    process.send("ready");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
    stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true,
  });
  f.children.push(child);
  return child;
}

test("T25 三个进程并发冷启只加载一次，启动者退出后其余连接照常服务", { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const children = Array.from({ length: 3 }, () => spawnClient(f));
  await Promise.all(children.map(child => once(child, "message")));
  async function query(child) {
    const response = once(child, "message");
    child.send("猫咪");
    const [reply] = await response;
    assert.deepEqual(reply.vector, [2, 3]);
    return reply.stats;
  }
  const stats = await Promise.all(children.map(query));
  const { pid, launcherPid } = stats[0];
  assert.ok(stats.every(s => s.pid === pid && s.loadCount === 1));
  assert.equal((await f.endpoints()).length, 1);
  assert.equal((await f.events()).match(/^load /gm).length, 1);
  const first = children.find(c => c.pid === launcherPid);
  assert.ok(first);
  const exit = once(first, "exit");
  first.send("exit");
  await exit;
  for (const child of children.filter(c => c !== first)) {
    const warm = await query(child);
    assert.equal(warm.pid, pid);
    assert.equal(warm.loadCount, 1);
    assert.ok(warm.coldMs.length && warm.warmMs.length);
  }
});

test("T25 配置切换产生独立进程，错误令牌与签名拒绝且不触发推理", { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const a = f.open();
  const stats = await a.stats();
  const meta = await f.metadata();
  for (const [patch, code] of [[{ token: "invalid" }, "UNAUTHORIZED"], [{ signature: "other" }, "MODEL_MISMATCH"]]) {
    const socket = connect(meta.endpoint, "127.0.0.1");
    try {
      const response = once(socket, "data");
      socket.write(encodeFrame({ jsonrpc: "2.0", id: 1, method: "hello", token: meta.token, signature: meta.signature, ...patch }));
      assert.equal(JSON.parse(String((await response)[0])).error.code, code);
    } finally { socket.destroy(); }
  }
  assert.equal((await a.stats()).loadCount, 0);
  const other = f.open({ config: { ...config, dims: 3 } });
  assert.deepEqual(await other.embed("花"), Float32Array.of(1, 2, 3));
  assert.notEqual((await other.stats()).pid, stats.pid);
  assert.equal((await f.endpoints()).length, 2);
  await assert.rejects(a.embed("fail"), { code: "SEMANTIC_UNAVAILABLE" });
  assert.deepEqual(await a.embed("狗"), Float32Array.of(1, 2));
});

test("T26 跨连接前台优先、后台有界，撤销和超时直接出队", { timeout: 12000 }, async t => {
  const f = await fixture(t, { maxBackgroundQueue: 1 });
  const a = f.open(), b = f.open();
  const running = a.embed("hold");
  await until(async () => (await f.events()).includes("embed hold"));
  await b.stats();
  const bg = a.embed("bg", { priority: "background" });
  await until(async () => (await a.stats()).backgroundQueued === 1);
  await assert.rejects(b.embed("overflow", { priority: "background" }), { code: "QUEUE_FULL" });
  const abort = new AbortController();
  const cancelled = b.embed("cancel", { signal: abort.signal });
  await until(async () => (await a.stats()).foregroundQueued === 1);
  abort.abort();
  await assert.rejects(cancelled, { code: "ABORTED" });
  await assert.rejects(b.embed("timeout", { timeoutMs: 75 }), { code: "SEMANTIC_TIMEOUT" });
  await until(async () => {
    const s = await b.stats();
    return s.foregroundQueued === 0 && s.timeouts >= 1;
  });
  const fg = b.embed("front");
  await until(async () => (await a.stats()).foregroundQueued === 1);
  await writeFile(join(f.runtimeDir, "release"), "");
  await Promise.all([running, bg, fg]);
  assert.deepEqual((await f.events()).split("\n").filter(e => e.startsWith("embed ")),
    ["embed hold", "embed front", "embed bg"]);
});

test("T26 守护进程强杀，在途请求立即失败，不重放；旧端点恢复与禁止重启", { timeout: 12000 }, async t => {
  const f = await fixture(t);
  const a = f.open(), b = f.open({ autoRestart: false });
  const { pid } = await b.stats();
  const running = a.embed("hold");
  const failed = assert.rejects(running, { code: "SEMANTIC_UNAVAILABLE" });
  await until(async () => (await f.events()).includes("embed hold"));
  process.kill(pid, "SIGKILL");
  await failed;
  await until(() => !alive(pid));
  await assert.rejects(b.embed("no restart"), { code: "SEMANTIC_UNAVAILABLE" });
  assert.deepEqual(await a.embed("重连"), Float32Array.of(2, 3));
  assert.notEqual((await a.stats()).pid, pid);
  assert.equal((await f.events()).match(/embed hold/g).length, 1);
  assert.equal((await f.endpoints()).length, 1);
});

test("T26 断开后宽限期重连复用模型，最后断开后释放模型、端点与进程", { timeout: 15000 }, async t => {
  const f = await fixture(t, { idleGraceMs: 1000 });
  const first = f.open();
  await first.embed("预热");
  const { pid } = await first.stats();
  const disconnectedAt = Date.now();
  first.close();
  await wait(80);
  const second = f.open();
  await second.embed("重连");
  const reconnectedAt = Date.now();
  await wait(1080);
  const stats = await second.stats();
  assert.equal(
    stats.pid,
    pid,
    `宽限期内重连应复用原进程（disconnect→reconnect=${reconnectedAt - disconnectedAt}ms, idleGraceMs=1000ms）`,
  );
  assert.equal(stats.activeConnections, 1);
  assert.equal(stats.loadCount, 1);
  const closedAt = Date.now();
  second.close();
  await until(async () => !(await f.endpoints()).length && !alive(pid));
  const exitedAt = Date.now();
  assert.ok(exitedAt - closedAt >= 0, `进程退出耗时=${exitedAt - closedAt}ms`);
  assert.match(await f.events(), /dispose /);
  assert.ok(!(await readdir(f.runtimeDir)).some(name => name.endsWith(".lock")));
});

test("并行槽初始化遇到临时加载失败，共享一次失败后可重新加载", { timeout: 10000 }, async t => {
  const f = await fixture(t, { concurrency: 2 });
  const client = f.open({ config: { ...config, model: "fake/retry" } });
  const first = await Promise.allSettled([client.embed("一"), client.embed("二")]);
  assert.ok(first.every(r => r.status === "rejected" && r.reason.code === "SEMANTIC_UNAVAILABLE"));
  assert.equal((await client.stats()).loadCount, 1);
  assert.deepEqual(await client.embed("恢复"), Float32Array.of(2, 3));
  assert.equal((await client.stats()).loadCount, 2);
});

test("冷启时取消一个调用不打断其他请求，关闭后不再自动拉起", { timeout: 10000 }, async t => {
  const f = await fixture(t, { concurrency: 2 });
  const client = f.open();
  const abort = new AbortController();
  const first = client.embed("已取消", { signal: abort.signal });
  const work = Promise.all(Array.from({ length: 8 }, (_, i) => client.embed("有效" + i)));
  abort.abort();
  await assert.rejects(first, { code: "ABORTED" });
  for (const vector of await work) assert.deepEqual(vector, Float32Array.of(3, 4));
  assert.doesNotMatch(await f.events(), /已取消/);
  const stats = await client.stats();
  assert.equal(stats.loadCount, 1);
  assert.equal(stats.activeConnections, 1);
  client.close();
  await assert.rejects(client.embed("关闭后"), { code: "SEMANTIC_UNAVAILABLE" });
});

test("索引自身的归档标记不能被调用者的默认授权覆盖", () => {
  const signature = modelSignature(config);
  assert.equal(isIndexCompatible({ signature, state: "archived" }, config), false);
});

test("后台上限为零仍可使用空闲槽，运行中拒绝排队，前台不受影响", async () => {
  const q = createScheduler({ maxBackgroundQueue: 0 });
  const gate = Promise.withResolvers();
  const work = q.schedule(() => gate.promise, { priority: "background" });
  await assert.rejects(q.schedule(() => {}, { priority: "background" }), { code: "QUEUE_FULL" });
  const next = q.schedule(() => "ok");
  assert.equal(q.stats().foregroundQueued, 1);
  gate.resolve();
  await work;
  assert.equal(await next, "ok");
});

test("启动窗口过短时失败的子进程不能在稍后发布端点", { timeout: 10000 }, async t => {
  const f = await fixture(t, { idleGraceMs: 900 });
  const client = f.open({ startupMs: 1 });
  await assert.rejects(client.stats(), { code: "SEMANTIC_UNAVAILABLE" });
  await wait(250);
  assert.deepEqual(await f.endpoints(), []);
  assert.equal((await f.open().stats()).loadCount, 0);
});

test("空闲退出慢 dispose 期间已撤回端点时，新客户端平滑恢复而不误报不可用", { timeout: 10000 }, async t => {
  const slowConfig = { ...config, model: "fake/slow-dispose" };
  const f = await fixture(t, { config: slowConfig, idleGraceMs: 40 });
  const releaseDispose = () => writeFile(join(f.runtimeDir, "release-dispose"), "");
  let endpointPath = "";
  const raceServer = createServer(socket => {
    rm(endpointPath, { force: true }).finally(() => socket.destroy());
  });
  try {
    const first = f.open();
    await first.embed("预热");
    const { pid: firstPid } = await first.stats();
    const [endpointName] = await f.endpoints();
    endpointPath = join(f.runtimeDir, endpointName);
    const meta = await f.metadata();
    first.close();
    await until(async () => (await f.events()).includes("dispose-start " + firstPid));
    assert.equal(alive(firstPid), true);
    // 复现客户端刚读到旧端点、旧守护进程随即撤回公告并关闭监听但仍在 dispose 的竞态窗口。
    raceServer.listen(0, "127.0.0.1");
    await once(raceServer, "listening");
    await writeFile(endpointPath, JSON.stringify({ ...meta, endpoint: raceServer.address().port }));
    const second = f.open();
    assert.deepEqual(await second.embed("恢复"), Float32Array.of(2, 3));
    assert.notEqual((await second.stats()).pid, firstPid);
    assert.equal(alive(firstPid), true);
    await releaseDispose();
    await until(() => !alive(firstPid));
    assert.match(await f.events(), new RegExp("dispose " + firstPid));
  } finally {
    await releaseDispose().catch(() => {});
    raceServer.close();
  }
});

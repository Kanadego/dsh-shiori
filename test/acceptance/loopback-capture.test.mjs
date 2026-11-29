/**
 * loopback 捕获器测试：随机回环端口、真实 HTTP 捕获、raw/normalized 双证据、
 * 凭证头不出现在证据中、stop 后显式失败、超时不吞、上限拒绝。
 */
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {
  assembleCompleteSystem,
  createLoopbackCapture,
  normalizeCapturedRequest,
  sendProviderRequest,
  sha256Hex,
} from "../../src/acceptance/loopback-capture.mjs";
import { acquireLoopbackLane, withTempDir } from "./helpers.mjs";

// 回环车道锁：共享实现在 ./helpers.mjs 的 acquireLoopbackLane（§9 债 15c/10-3 自
// 本文件与 matrix.test.mjs 的两份逐字内联拷贝抽取；pid 写入、死 PID/超龄接管、
// 清理失败 sleep+deadline 放行、exit 清理行为逐项等价）。审阅者四条硬约束不变：
// ① best-effort 放行绝不 skip/fail/少跑；② 锁内写 PID、死亡/超龄 120s 接管；
// ③ 判据零改动——锁只在文件加载时抢，不介入用例内部；④ 生效证明见提交 note。
await acquireLoopbackLane();

const HOST_OWN = "Host-owned synthetic system text for capture tests.";

// WHATWG Fetch 规范 bad port list（82 项，https://fetch.spec.whatwg.org/#port-blocking）
// 的独立判据：刻意不复用被测实现的集合——否则「把实现集合清空」的变异无法被测试区分。
const WHATWG_BAD_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87,
  95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139,
  143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548,
  554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659,
  4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

function fakeHost(sections = []) {
  return {
    listSections: () => sections,
  };
}

// 对被放弃的绑定端口发起一次连接：必须快速被拒（ECONNREFUSED）。若端口仍可连接，
// 说明 start() 重抽前没有真正 close() 掉禁用端口的监听端——直接抛错变红。
function assertConnectionRefused(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`connection to abandoned port ${port} did not settle within 2000ms`));
    }, 2000);
    timer.unref();
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(`abandoned draw port ${port} accepted a connection: the forbidden binding was not closed`));
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error && error.code === "ECONNREFUSED") resolve();
      else reject(new Error(`connection to abandoned port ${port} failed with ${error?.code ?? error} instead of ECONNREFUSED`));
    });
  });
}

test("capture starts on a random 127.0.0.1 port and stops cleanly", async () => {
  const capture = createLoopbackCapture();
  const started = await capture.start();
  assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const second = createLoopbackCapture();
  const started2 = await second.start();
  assert.notEqual(started.port, started2.port, "two captures must get distinct random ports");
  // 生命周期诊断（反馈 F3）：运行中 started=true；stop 后必须归位为 false。
  assert.equal(capture.diagnostics().started, true, "diagnostics must report started=true while running");
  await capture.stop();
  await second.stop();
  const diag = capture.diagnostics();
  assert.equal(diag.started, false, "diagnostics must NOT report started=true after stop()");
  assert.equal(diag.stopped, true);
  assert.equal((await capture.stop()).alreadyStopped, true, "stop is idempotent");
  assert.equal(capture.diagnostics().started, false, "idempotent second stop must not flip started back on");
});

test("a WHATWG 禁用端口 draw is closed and redrawn exactly once", async () => {
  const draws = [];
  const capture = createLoopbackCapture({
    // 注入序列：第一次抽中 6667（WHATWG bad port），第二次抽中固定的非禁用端口 45137。
    // 两次都用注入值而非真实端口，避免第二次真实抽签再撞 19/64512 的禁用端口概率，
    // 让「恰好一次重抽」判据本身不再抖动；真实端口的存活由本文件默认路径用例覆盖。
    portSource: () => {
      draws.push(draws.length + 1);
      return draws.length === 1 ? 6667 : 45137;
    },
  });
  const started = await capture.start();
  try {
    assert.ok(WHATWG_BAD_PORTS.has(6667), "test oracle precondition: 6667 is a WHATWG bad port");
    assert.equal(draws.length, 2, "forbidden draw must be closed and re-drawn exactly once");
    assert.ok(!WHATWG_BAD_PORTS.has(started.port), `final port ${started.port} must not be a WHATWG bad port`);
    assert.equal(started.port, 45137);
    assert.equal(capture.url, "http://127.0.0.1:45137");
  } finally {
    await capture.stop();
  }
});

test("the abandoned forbidden binding is really closed before the redraw", async () => {
  // R1：重抽前必须真的 close() 掉禁用端口那次监听。portSource 记录每次真实 bind 的端口，
  // start() 成功后对第一次（被放弃的）端口发起连接，必须快速 ECONNREFUSED；能连上 = 没关。
  // 两次 listen(0) 拿到同一临时端口在本机实测 0/2000，仍保留有限次夹具重建：极端调度下
  // 「第一次端口恰被第二次复用」会让本判据误判，重建夹具而不是放宽判据。
  let capture = null;
  let realBindings = null;
  for (let fixtureTry = 0; fixtureTry < 5; fixtureTry++) {
    realBindings = [];
    capture = createLoopbackCapture({
      portSource: (boundPort) => {
        realBindings.push(boundPort);
        return realBindings.length === 1 ? 6667 : 45137;
      },
    });
    await capture.start();
    if (realBindings[0] !== realBindings[1]) break;
    await capture.stop();
    capture = null;
  }
  try {
    assert.ok(capture, "fixture: two distinct ephemeral ports were not obtained in 5 attempts");
    assert.equal(realBindings.length, 2, "injected draw sequence must be consumed exactly twice");
    assert.notEqual(realBindings[0], realBindings[1], "fixture precondition: abandoned port must differ from the kept port");
    await assertConnectionRefused(realBindings[0]);
  } finally {
    await capture?.stop();
  }
});

test("redraw covers every port in the WHATWG bad-port list", async () => {
  // R2：82 项全集逐个注入「该端口 → 45137」，每项都必须恰好重抽一次且最终端口非禁用。
  // 只抽样 3 项会让「删掉未抽样的某项」变异（cross M6）全绿。
  assert.equal(WHATWG_BAD_PORTS.size, 82, "oracle must pin the full WHATWG list (82 items)");
  for (const forbidden of WHATWG_BAD_PORTS) {
    const draws = [];
    const capture = createLoopbackCapture({
      portSource: () => {
        draws.push(draws.length + 1);
        return draws.length === 1 ? forbidden : 45137;
      },
    });
    const started = await capture.start();
    try {
      assert.equal(draws.length, 2, `forbidden port ${forbidden} must be closed and redrawn once`);
      assert.ok(!WHATWG_BAD_PORTS.has(started.port), `final port ${started.port} must not be a WHATWG bad port`);
      assert.equal(started.port, 45137);
    } finally {
      await capture.stop();
    }
  }
});

test("start fails explicitly after 20 consecutive forbidden draws (bounded retry)", async () => {
  let drawCount = 0;
  const capture = createLoopbackCapture({
    // 注入 20 次禁用端口；正确实现必须在第 20 次抽中后抛错、绝不抽第 21 次。
    portSource: () => {
      drawCount += 1;
      return drawCount <= 20 ? 6667 : null;
    },
  });
  const bounded = new Promise((_, reject) => {
    setTimeout(() => reject(new Error("start() did not settle within 5000ms: the redraw loop is not bounded")), 5000).unref();
  });
  try {
    await assert.rejects(Promise.race([capture.start(), bounded]), (error) => {
      assert.match(error.message, /禁用端口/, "error must say the draw hit WHATWG 禁用端口");
      assert.equal(error.code, "BAD_PORT");
      return true;
    });
    assert.equal(drawCount, 20, "must draw exactly 20 times and then fail, not retry forever");
  } finally {
    // 变异实验（清空禁止集）下 start 会意外成功：必须回收已启动的监听端，避免测试进程挂死。
    await capture.stop();
  }
});

test("capture url/port throw before start", () => {
  const capture = createLoopbackCapture();
  assert.throws(() => capture.url, (e) => e.code === "INVALID_STATE");
  assert.throws(() => capture.port, (e) => e.code === "INVALID_STATE");
});

test("a stopped capture cannot be restarted", async () => {
  const capture = createLoopbackCapture();
  await capture.start();
  await capture.stop();
  await assert.rejects(capture.start(), (e) => e.code === "INVALID_STATE");
});

test("sendProviderRequest does a real loopback POST and records raw + normalized evidence", async () => {
  const capture = createLoopbackCapture();
  await capture.start();
  try {
    const host = fakeHost([
      { name: "shiori:persona", order: 0, text: () => "P0-TEXT" },
      { name: "shiori:core", order: 0.5, text: async () => "L1-TEXT" },
    ]);
    const sent = await sendProviderRequest({
      capture,
      host,
      hostOwnSystem: HOST_OWN,
      model: "synthetic-test",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(sent.status, 200);
    const captured = capture.requests[sent.captureIndex];
    assert.ok(captured);
    // raw 证据：确定性序列化的字节与 hash 可复算。
    const expectedBody = JSON.stringify({ model: "synthetic-test", system: `${HOST_OWN}\n\nP0-TEXT\n\nL1-TEXT`, messages: [{ role: "user", content: "hi" }] });
    assert.equal(captured.bytes, Buffer.byteLength(expectedBody, "utf8"));
    assert.equal(captured.sha256, sha256Hex(Buffer.from(expectedBody, "utf8")));
    // normalized 证据：完整 system 按序拼接。
    assert.equal(captured.normalized.system, `${HOST_OWN}\n\nP0-TEXT\n\nL1-TEXT`);
    assert.equal(captured.normalized.model, "synthetic-test");
  } finally {
    await capture.stop();
  }
});

test("sensitive headers never reach the evidence; only names are recorded", async () => {
  const capture = createLoopbackCapture();
  const { url } = await capture.start();
  try {
    const response = await fetch(`${url}/v1/chat`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer SUPER-SECRET-TOKEN",
        "x-api-key": "SUPER-SECRET-KEY",
      },
      body: JSON.stringify({ model: "m", system: HOST_OWN, messages: [] }),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    assert.equal(capture.requests.length, 1);
    const recorded = JSON.stringify(capture.requests[0]);
    assert.ok(!recorded.includes("SUPER-SECRET"), "secret values must not appear in captured evidence");
    assert.equal(capture.requests[0].headers.authorization, undefined);
    const recordedNames = capture.requests[0].otherHeadersPresent.map((h) => h.name);
    for (const required of ["authorization", "x-api-key"]) {
      assert.ok(recordedNames.includes(required), `header name ${required} must be recorded`);
    }
    assert.ok(!recordedNames.some((name) => !name), "only header NAMES are recorded");
    assert.deepEqual(capture.diagnostics().errors, []);
  } finally {
    await capture.stop();
  }
});

test("requests after stop fail explicitly (no silent swallow)", async () => {
  const capture = createLoopbackCapture();
  const { url } = await capture.start();
  await capture.stop();
  await assert.rejects(
    fetch(`${url}/v1/chat`, { method: "POST", body: "{}", signal: AbortSignal.timeout(3000) }),
    (error) => error instanceof Error,
  );
  assert.equal(capture.requests.length, 0);
});

test("unparseable request bodies are recorded as normalize errors, not evidence", async () => {
  const capture = createLoopbackCapture();
  const { url } = await capture.start();
  try {
    const response = await fetch(`${url}/v1/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not-json",
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    assert.match(capture.requests[0].normalizeError, /not valid UTF-8 JSON/);
    assert.equal(capture.requests[0].normalized, null);
    await assert.throws(() => normalizeCapturedRequest(Buffer.from('{"nosystem":1}')), (e) => e.code === "INVALID_INPUT");
  } finally {
    await capture.stop();
  }
});

test("a stalled request times out explicitly and destroys the connection", async () => {
  const capture = createLoopbackCapture({ requestTimeoutMs: 150 });
  const { port } = await capture.start();
  try {
    // 发送头但悬着不发 body：捕获端必须在 150ms 超时并显式记录。
    await new Promise((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1");
      const payload = "POST /v1/chat HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 64\r\n\r\n";
      socket.on("connect", () => socket.write(payload));
      socket.on("error", () => resolve()); // 服务端超时销毁连接 -> 客户端 ECONNRESET
      socket.on("close", () => resolve());
      setTimeout(() => { socket.destroy(); reject(new Error("timeout test did not settle in 5s")); }, 5000).unref();
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(capture.requests.length, 0);
    assert.equal(capture.diagnostics().errorCount, 1);
    assert.match(capture.diagnostics().errors[0], /timed out after 150ms/);
  } finally {
    await capture.stop();
  }
});

test("capture limit rejects extra requests with 503 and an explicit error", async () => {
  const capture = createLoopbackCapture({ maxRequests: 1 });
  const { url } = await capture.start();
  try {
    const body = JSON.stringify({ model: "m", system: HOST_OWN, messages: [] });
    for (const expected of [200, 503]) {
      const response = await fetch(`${url}/v1/chat`, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, expected);
      await response.arrayBuffer();
    }
    assert.equal(capture.requests.length, 1);
    assert.match(capture.diagnostics().errors.join("\n"), /capture limit 1 reached/);
  } finally {
    await capture.stop();
  }
});

test("assembleCompleteSystem requires listSections and rejects non-string renders", async () => {
  await assert.rejects(assembleCompleteSystem({}, HOST_OWN), (e) => e.code === "INVALID_INPUT");
  await assert.rejects(
    assembleCompleteSystem(fakeHost([{ name: "bad", order: 0, text: () => 42 }]), HOST_OWN),
    (e) => e.code === "INVALID_STATE",
  );
});

test("huge request bodies are rejected before capture", async () => {
  // 本用例只针对 8MiB 上限分支：requestTimeoutMs 还原默认 10000（task-9294f9cddcd3f3f0-s4，
  // #4e9294）。此前放大到 30s（task-d010d57ddfbc6d7f-s2，#8540fb）防的是「接收计时器在
  // 极端并行饥饿下抢在上限分支之前触发、落 timeout 条目令诊断门控误红」；还原默认后复核
  // 实测（单进程连跑 20/20 全稳）：8MiB 用例 22.9–155.9ms（中位 30.1），最差 155.9ms 对
  // 默认 10s 超时约 64 倍余量，放大属多余。12 核全饱和的并行饥饿对冲轮本次未复核（未
  // 复现），不作论据。且全量跑法（run-tests.mjs）本就把它放进 --test-concurrency=1 串行池。
  // 上限判据与该选项无关，断言零改动。
  const capture = createLoopbackCapture();
  const { url } = await capture.start();
  try {
    // 减负载（0.5 批次 8-1 起步，task-d010d57ddfbc6d7f-s2 续，#8540fb）：8MiB 限制
    // 按整份请求体计（src/acceptance/loopback-capture.mjs data 处理器累计
    // byteLength > 8*1024*1024 即销毁连接），与分块边界无关。上一轮已把 9MiB 收窄到
    // 刚好越过限制，但仍是 8MiB 一次性大字符串：JSON.stringify 源串 + 结果串 +
    // undici 内部 Buffer 三次 8MiB 级分配、一次 socket 灌入，并行全量的 CPU 争抢下
    // 偶发踩线 8s AbortSignal（#8540fb 抓到的 flake）。这里改为 ReadableStream 按
    // 64KiB 分块推送：流式 body 走 chunked 编码，undici 尊重 socket 背压逐块写。
    // 为什么这不改变判据：服务端 data 处理器只看累计 byteLength，不感知分块边界；
    // 传输总量、越限量、销毁路径、拒绝语义（连接被毁 → fetch reject）逐字不变，
    // 变的只是客户端的分配与发送节奏。总量维持「刚好越过限制的最小值」：JSON 外壳
    // {"model":"m","system":"…","messages":[]} 恰 39 字节 + system 128×64KiB = 8MiB
    // + 39 > 8MiB，与上一轮字节数完全一致，仍走同一拒绝分支。
    const SHELL_HEAD = Buffer.from('{"model":"m","system":"', "utf8"); // 23 字节
    const SHELL_TAIL = Buffer.from('","messages":[]}', "utf8"); // 16 字节
    const CHUNK = 64 * 1024;
    const CHUNKS = 128; // 128 × 64KiB = 8MiB
    const totalBytes = SHELL_HEAD.length + CHUNKS * CHUNK + SHELL_TAIL.length;
    assert.ok(totalBytes > 8 * 1024 * 1024, "test precondition: body must exceed the 8MiB capture limit");
    // 64KiB 缓冲只分配一次、复用入队 128 次（永不改写，socket.write 持引用安全）：
    // 峰值分配从 ~3×8MiB 降到 64KiB。
    const chunk = Buffer.alloc(CHUNK, 0x78); // 'x'
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(SHELL_HEAD);
        for (let i = 0; i < CHUNKS; i++) controller.enqueue(chunk);
        controller.enqueue(SHELL_TAIL);
        controller.close();
      },
    });
    await assert.rejects(
      fetch(`${url}/v1/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        duplex: "half", // Node fetch 要求：流式 body 必须显式声明半双工
        // 超时 8000ms → 20000ms（#8540fb）：拒绝本身是事件驱动的（服务端越过上限 →
        // recordError → req.destroy() → 客户端 socket 错误 → fetch reject），不依赖
        // 墙钟；这个 signal 只是防挂死兜底。8s 在并行负载下偶发先于拒绝触发（旧
        // flake 形态），20s 给足 2.5× 余量。放大超时不会掩盖回归：若拒绝来自 abort
        // 或其他原因，下方诊断门控仍因缺 limit 条目而红。
        signal: AbortSignal.timeout(20000),
      }),
      (error) => error instanceof Error,
    );
    // 诊断可见性门控（0.5 批次 8-1，照 controller.test.mjs awaitAutoDiag 先例）：
    // fetch 拒绝后立刻读诊断存在时序假设。源码序上 recordError 同步先于 req.destroy()
    // （src/acceptance/loopback-capture.mjs data 处理器），fetch 拒绝又发生在 destroy
    // 之后（RST 收尾），实测探针（空载 60 次 + 双线全量对冲负载 120 次）拒绝瞬间
    // errors 恒已含 limit 条目——不变量成立。此处门控仍保留：等诊断出现在内存
    // errors 后再断言，消除「拒绝时刻 vs 诊断落账」的一切调度抖动。s2 调整：先
    // 无条件读一次再查截止时间，消除「事件循环被并行负载冻结 >2s 导致首次循环检查
    // 直接过期」的空读路径——不变量下首读即中，截止时间只是纯防御。超时即红且
    // 把实际 errors 打进断言消息（区分三类形态：连接失败=errors 为空 / 中途断流=
    // request stream error / 限制未触发=无 limit 条目）。判据不放宽：诊断必须出现。
    let errorsSeen = capture.diagnostics().errors.join("\n");
    const diagDeadline = Date.now() + 2000;
    while (!errorsSeen.includes("8MiB capture limit") && Date.now() < diagDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      errorsSeen = capture.diagnostics().errors.join("\n");
    }
    assert.ok(
      errorsSeen.includes("8MiB capture limit"),
      `8MiB capture limit 诊断应在连接被毁后可见（轮询超时，实际 errors=${JSON.stringify(errorsSeen)}）`,
    );
    // 为什么不能再放宽判据（防回归直接删断言，task-d010d57ddfbc6d7f-s2）：本用例是
    // 「捕获前拒绝」的唯一守卫——① fetch 必须真被拒（服务端销毁连接，不得静默吞）；
    // ② diagnostics errors 必须出现 "8MiB capture limit"（拒绝原因可见、可诊断）；
    // ③ requests 必须仍为 0（超限请求绝不进证据）；④ 请求体必须真的越过 8MiB
    // （上方前置断言自检）。若把 body 收窄到 ≤8MiB 或删掉任一断言，「证据体积有
    // 硬上限、超限必拒且必须留痕」这条验收性质就失去测试保护，证据无界增长将重新
    // 成为可能。
    assert.equal(capture.requests.length, 0);
    assert.match(capture.diagnostics().errors.join("\n"), /8MiB capture limit/);
  } finally {
    await capture.stop();
  }
});

test("temp evidence root helper cleans up after itself", async () => {
  await withTempDir("shiori-accept-helpers-", async (dir) => {
    assert.match(dir, /shiori-accept-helpers-/);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { matchSparks } from "../../src/sparks/match.mjs";
import { recallWithBudget, DEFAULT_SEMANTIC_BUDGET_MS } from "../../src/sparks/budget-recall.mjs";

function fakeClock() {
  let time = 100;
  const queue = new Map();
  return {
    now: () => time,
    setTimeout(fn, delay) {
      const handle = Symbol();
      queue.set(handle, { at: time + delay, fn });
      return handle;
    },
    clearTimeout(handle) { queue.delete(handle); },
    tick(ms) {
      const end = time + ms;
      for (;;) {
        const first = [...queue].sort((a, b) => a[1].at - b[1].at)[0];
        if (!first || first[1].at > end) break;
        queue.delete(first[0]);
        time = first[1].at;
        first[1].fn();
      }
      time = end;
    },
    pending: () => queue.size,
    stall(ms) { time += ms; }, // 同步工作占用事件循环，截止定时器还没机会触发
  };
}

function fixture() {
  const clock = fakeClock();
  const calls = [];
  const response = Promise.withResolvers();
  const vector = Float32Array.of(1, 0);
  const args = {
    scopeId: "s", sessionId: "session", contextEpoch: 1, userText: "猫",
    sparks: ["猫", "狗"].map(id => ({ id, triggers: [id], revision: 1, state: "active", scopeId: "s" })),
    provider: { dims: 2, embed(text, options) { calls.push({ text, signal: options.signal }); return response.promise; } },
    vectorsFor: () => ({ revision: 1, vec: vector }), clock,
  };
  return { args, clock, calls, response, vector };
}

test("40ms 内完成，保留真实合并结果并释放定时器", async () => {
  assert.equal(DEFAULT_SEMANTIC_BUDGET_MS, 150);
  const { args, calls, clock, response, vector } = fixture();
  const pending = recallWithBudget(args);
  clock.tick(40);
  response.resolve(vector);
  const { match, semantic, timing } = await pending;
  assert.deepEqual(match.seeds.map(s => s.id), ["猫", "狗"]);
  assert.equal(semantic.used, true);
  assert.equal(timing.elapsedMs, 40);
  assert.equal(timing.startedAt, 100);
  assert.equal(timing.timedOut, false);
  assert.equal(timing.degradedReason, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(clock.pending(), 0);
});

for (const status of ["fulfilled", "rejected"]) {
  test("排队 80ms + 推理 100ms，150ms 返回，迟到 " + status + " 不读索引、不补投", async () => {
    const { args, calls, clock, response, vector } = fixture();
    const late = [];
    let reads = 0;
    const wait = Promise.withResolvers();
    const promise = recallWithBudget({
      ...args, vectorsFor: () => { reads++; return null; },
      async recallFn({ provider }) {
        await wait.promise;
        const result = await provider.embed("排队后");
        return { match: { seeds: [result] }, semantic: { used: true } };
      },
      onLateSettlement(event) { late.push(event); },
    });
    clock.tick(80);
    wait.resolve();
    await Promise.resolve();
    assert.equal(calls.length, 1);
    clock.tick(69);
    assert.equal(calls[0].signal.aborted, false);
    clock.tick(1);
    const result = await promise;
    assert.equal(result.timing.elapsedMs, 150);
    assert.equal(result.timing.timedOut, true);
    assert.equal(result.timing.aborted, true);
    assert.equal(result.semantic.used, false);
    assert.equal(calls[0].signal.aborted, true);
    assert.deepEqual(result.match, matchSparks(args));
    const snapshot = structuredClone(result);
    clock.tick(30);
    if (status === "fulfilled") response.resolve(vector);
    else response.reject(new Error("迟到异常"));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(result, snapshot);
    assert.deepEqual(late, [{ elapsedMs: 180, status }]);
    assert.equal(reads, 0);
    assert.equal(clock.pending(), 0);
  });
}

test("真实 mergeSemanticRecall 捕获迟到异常也按原始 Promise 记录，不读索引", async () => {
  for (const reject of [true, false]) {
    const { args, response, vector, clock } = fixture();
    let reads = 0;
    const late = [];
    const promise = recallWithBudget({
      ...args, vectorsFor: () => { reads++; return null; },
      async onLateSettlement(e) { late.push(e); throw new Error("观测失败"); },
    });
    clock.tick(150);
    const result = await promise;
    if (reject) response.reject(new Error("断开"));
    else response.resolve(vector);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(late.length, 1);
    assert.equal(late[0].status, reject ? "rejected" : "fulfilled");
    assert.equal(reads, 0);
    assert.deepEqual(result.match, matchSparks(args));
  }
});

test("连接断开和同步抛错保留错误诊断，直接返回字面结果", async () => {
  for (const embed of [() => { throw new Error("断开"); }, async () => { throw new Error("断开"); }]) {
    const { args, clock } = fixture();
    const result = await recallWithBudget({ ...args, provider: { embed } });
    assert.deepEqual(result.match, matchSparks(args));
    assert.equal(result.semantic.error, "断开");
    assert.equal(result.semantic.used, false);
    assert.equal(result.timing.timedOut, false);
    assert.ok(result.timing.degradedReason);
    assert.equal(clock.pending(), 0);
  }
});

test("未启用、预算为零、满额、非用户时不等待、不调用 provider", async () => {
  for (const options of [{ budgetMs: 0 }, { provider: null }, { vectorsFor: null }, { maxSeeds: 1 },
    { maxSeeds: 0 }, { userText: { role: "assistant", text: "猫" } }]) {
    const { args, clock, calls } = fixture();
    const input = { ...args, ...options };
    const result = await recallWithBudget(input);
    assert.deepEqual(result.match, matchSparks(input));
    assert.equal(calls.length, 0);
    assert.equal(clock.pending(), 0);
    assert.equal(result.timing.timedOut, false);
  }
});

test("字面计算消耗总预算；同步阻塞跨越截止时间也不采用向量", async () => {
  const { args, calls, clock, vector } = fixture();
  const early = await recallWithBudget({ ...args, matchFn(input) { clock.stall(151); return matchSparks(input); } });
  assert.equal(early.timing.timedOut, true);
  assert.equal(calls.length, 0);
  const result = await recallWithBudget({ ...args, provider: { embed() { clock.stall(150); return vector; } } });
  assert.equal(result.timing.timedOut, true);
  assert.deepEqual(result.match, matchSparks(args));
  assert.equal(clock.pending(), 0);
});

test("调用方取消与排队超时都能结束等待，迟到的排队回调不能启动推理", async () => {
  for (const abort of [true, false]) {
    const { args, clock, calls } = fixture();
    const controller = new AbortController();
    const gate = Promise.withResolvers();
    const pending = recallWithBudget({ ...args, signal: controller.signal, budgetMs: 20,
      async recallFn({ provider }) { await gate.promise; return provider.embed("过期"); } });
    if (abort) controller.abort();
    else clock.tick(20);
    const result = await pending;
    assert.equal(result.timing.aborted, true);
    assert.equal(result.timing.timedOut, !abort);
    gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 0);
    assert.equal(clock.pending(), 0);
  }
});

test("非法输入不吞，注入召回重复请求时只发起一次推理", async () => {
  const { args, response, vector, clock, calls } = fixture();
  for (const opts of [{ budgetMs: -1 }, { budgetMs: Infinity }, { budgetMs: "2" }, { userText: 1 }]) {
    await assert.rejects(recallWithBudget({ ...args, ...opts }), { code: "INVALID_INPUT" });
  }
  response.resolve(vector);
  await recallWithBudget({ ...args, recallFn: async ({ provider }) => {
    await provider.embed("一");
    await provider.embed("二");
    throw new Error("不应执行");
  } });
  assert.equal(calls.length, 1);
  assert.equal(clock.pending(), 0);
});

test("仅注入 timers 时也用同一时钟，通信层超时不能丢失错误码", async () => {
  const { args, clock } = fixture();
  const result = await recallWithBudget({
    ...args, clock: undefined, timers: clock,
    provider: { async embed() { clock.tick(12); throw Object.assign(new Error("通信超时"), { code: "SEMANTIC_TIMEOUT" }); } },
  });
  assert.equal(result.timing.startedAt, 100);
  assert.equal(result.timing.elapsedMs, 12);
  assert.equal(result.timing.timedOut, true);
  assert.equal(result.semantic.error, "通信超时");
  assert.equal(clock.pending(), 0);
});

test("已取消的前台调用跳过推理，不留定时器", async () => {
  const { args, calls, clock } = fixture();
  const outcome = await recallWithBudget({ ...args, signal: AbortSignal.abort() });
  assert.equal(calls.length, 0);
  assert.equal(clock.pending(), 0);
  assert.equal(outcome.timing.aborted, true);
  assert.equal(outcome.timing.timedOut, false);
  assert.deepEqual(outcome.match, matchSparks(args));
});

test("超时后但在定时器触发前 embed 拒绝时，lateResolved 必须为 false 并上报一次 rejected", async () => {
  const { args, clock } = fixture();
  const late = [];
  let reads = 0;
  const result = await recallWithBudget({
    ...args,
    vectorsFor: () => { reads++; return null; },
    provider: {
      dims: 2,
      async embed() {
        clock.stall(200);
        throw new Error("超时后失败");
      },
    },
    onLateSettlement(event) { late.push(event); },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(result.timing.timedOut, true);
  assert.equal(result.timing.lateResolved, false);
  assert.equal(result.timing.degradedReason, "timeout");
  assert.equal(result.semantic.error, "SEMANTIC_TIMEOUT");
  assert.deepEqual(result.match, matchSparks(args));
  assert.equal(reads, 0);
  assert.equal(clock.pending(), 0);
  assert.equal(late.length, 1);
  assert.equal(late[0].status, "rejected");
  assert.equal(late[0].elapsedMs, 200);
});

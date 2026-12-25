// 子代理注入门控测试（subtask task-e9ea5f11a15d1c57-s1）。
// 覆盖：①顶层会话（header 缺失）L0/L1 两段非空；②origin='subagent' 两段恒空串
// 且 pre-step 不召回不投递；③仅 delegationDepth=1 也判子代理（0 / "1" / 2.5 /
// 仅 parentSession 等形状异常保守放行）；④header 存在但无 origin/delegationDepth
// （真实 cwd 形状）照常注入；⑤waterfall 对子代理不改写 sections、不计 assemblies、
// 不写 sectionCache。
// 合成 bindings（同 controller.test.mjs 形状，额外保留 section def 全量以直接
// 调 text provider）+ temp 目录；只用合成宿主，不依赖真实 DSH 包。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createShioriPluginController } from "../../src/plugin/controller.mjs";
import { isSubagentAgent } from "../../src/plugin/scope.mjs";
import { openSparkStore } from "../../src/sparks/store.mjs";

// 测试入口统一注入 DSH_HOME=临时目录（同 controller.test.mjs）：缺省根会真实
// mkdir，不注入会写到真实 ~/.dsh。
const DSH_HOME_TMP = await mkdtemp(path.join(tmpdir(), "shiori-subagent-gate-dsh-"));
process.env.DSH_HOME = DSH_HOME_TMP;
test.after(() => rm(DSH_HOME_TMP, { recursive: true, force: true }));

const PERSONA_TEXT = "你是琥珀，一位温和的记录助手。";

/** 可编程合成 bindings：保留 section def 全量（供直接调用 text provider）。 */
function fakeBindingsFactory() {
  const registered = { sections: [], tools: [], waterfall: null, preStep: null, sessionEvents: null, disposed: 0 };
  const factory = () => ({
    registerSystemSection(def) { registered.sections.push(def); return true; },
    registerAssembleWaterfall(h) { registered.waterfall = h; return true; },
    registerPreStep(h) { registered.preStep = h; return true; },
    subscribeSessionEvents(l) { registered.sessionEvents = l; return true; },
    async registerTool() { registered.tools.push("t"); return true; },
    async loadCreateUserMessage() {
      return (input) => ({ id: `msg-${Math.random().toString(16).slice(2, 10)}`, role: "user", content: input.content, source: input.source });
    },
    disposeAll() {
      registered.disposed += 1;
      registered.sections = []; registered.tools = [];
      registered.waterfall = null; registered.preStep = null; registered.sessionEvents = null;
      return { disposed: true, errors: [] };
    },
    get diagnostics() {
      return { registeredSections: registered.sections.map((d) => d?.name), registeredTools: registered.tools, waterfall: true, preStep: true, sessionEvents: true };
    },
  });
  factory.registered = registered;
  return factory;
}

function fakeCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

/** section def 按名取回（text provider 可直接调用）。 */
function sectionDef(bindings, name) {
  return bindings.registered.sections.find((d) => d?.name === name);
}

/** 人类用户消息（source.kind=user，同 delivery.test.mjs 形状）。 */
function humanMessage(id, text) {
  return { id, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] };
}

/** waterfall 入口 assembly（本包两段带宿主占位文本，便于断言「未改写」）。 */
function makeAssembly() {
  return {
    sections: [
      { name: "shiori:persona", text: "HOST-ORIG" },
      { name: "shiori:core", text: "HOST-ORIG-CORE" },
    ],
    contexts: [], tools: [], variables: {},
  };
}

/**
 * spark store 计数桩（R1 顺序判据用）：真实 openSparkStore 之上套计数代理，
 * 记录每个方法的调用次数。召回链第一步是 resources.sparkStore.listActive()——
 * 「子代理轮 listActive 增量为 0」即证明 preStepHandler 的门控位于 L2 召回之前。
 * 注意：投递体检聚合（computeDeliveryCheckup → listCards）也会异步调用 listActive，
 * 取基线前必须先等计数静止（awaitSparkQuiesce），否则顶层轮的异步体检会污染增量。
 */
function countingSparkStoreFactory(sparkCalls) {
  return async (args) => {
    const store = await openSparkStore(args);
    return new Proxy(store, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== "function") return value;
        return (...a) => {
          sparkCalls.set(prop, (sparkCalls.get(prop) ?? 0) + 1);
          return value.apply(target, a);
        };
      },
    });
  };
}

/** 等 spark 计数静止：连续一个窗口无新调用即返回当前总调用数（异步体检/落账已收敛）。 */
async function awaitSparkQuiesce(sparkCalls, windowMs = 40) {
  let last = -1;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, windowMs));
    const current = [...sparkCalls.values()].reduce((sum, n) => sum + n, 0);
    if (current === last) return current;
    last = current;
  }
}

async function setup(t, { extraPersonas = [], sessionPersonas = [], l2 = true } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "shiori-subagent-gate-"));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "amber.md"), PERSONA_TEXT, "utf8");
  await writeFile(path.join(dataRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");
  for (const name of extraPersonas) {
    await writeFile(path.join(dataRoot, "persona", `${name}.md`), `${PERSONA_TEXT}（${name}）`, "utf8");
  }
  const bindings = fakeBindingsFactory();
  const sparkCalls = new Map();
  const controller = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "amber",
    sessionPersonas,
    l2: { enabled: l2 },
  }, { bindings, createSparkStore: countingSparkStoreFactory(sparkCalls) });
  await controller.start();
  // 清理有界重试（同 controller.test.mjs）：Windows 后台写句柄未释放时单次 rm
  // 会以 ENOTEMPTY/EBUSY 把用例记红，与业务无关。
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return { controller, bindings, sparkCalls };
}

/** 顶层会话先铺 topic（L1 渲染出非空索引）并跑一次顶层 waterfall（填充 sectionCache）。 */
async function primeTopLevel(controller, bindings, sessionId = "s-top") {
  const trusted = { session: { id: sessionId }, source: "panel-rpc" };
  await controller.management.executeTool(trusted, {
    name: "topic_create",
    args: { topic: "alpha", title: "Alpha", summary: "first topic", operationId: `seed-${sessionId}` },
  });
  const waterfall = bindings.registered.waterfall;
  const assembly = makeAssembly();
  const result = await waterfall(assembly, { agent: { session: { id: sessionId } } }, async () => assembly);
  return result;
}

test("① 顶层会话（header 缺失）：L0/L1 两段非空、waterfall 正常改写、门控零计数", async (t) => {
  const { controller, bindings } = await setup(t);
  const topAgent = { session: { id: "s-top" } };

  const result = await primeTopLevel(controller, bindings, "s-top");
  assert.equal(result.sections.find((s) => s.name === "shiori:persona").text, PERSONA_TEXT);
  assert.ok(
    result.sections.find((s) => s.name === "shiori:core").text.includes("alpha"),
    "L1 core view must carry the seeded topic index",
  );

  // 同步 section provider（waterfall 后的占位来源）同样非空。
  assert.equal(sectionDef(bindings, "shiori:persona").text({ agent: topAgent }), PERSONA_TEXT);
  assert.ok(sectionDef(bindings, "shiori:core").text({ agent: topAgent }).includes("alpha"));

  const d = controller.diagnostics();
  assert.equal(d.counters.assemblies, 1);
  assert.equal(d.counters.subagentGateSkips, 0);
  // getStatus.diagnostics 同样可读（面板可见面）。
  const status = await controller.management.getStatus({ session: { id: "s-top" }, source: "panel-rpc" }, {});
  assert.equal(status.diagnostics.subagentGateSkips, 0);
  await controller.stop();
});

test("② origin='subagent'：两段恒空串、pre-step 在 L2 召回之前放行（召回层/投递层零副作用；顶层同卡同 scope 能投递作对照）", async (t) => {
  const { controller, bindings, sparkCalls } = await setup(t);
  const trusted = { session: { id: "s-top" }, source: "panel-rpc" };
  // 铺一张卡（命中词与 delivery.test.mjs 同款）。
  await controller.management.executeTool(trusted, {
    name: "spark_save",
    args: { title: "洋葱梗", content: "问眼里常含泪水，原来刚切过洋葱。", triggers: ["洋葱"], vitality: "evergreen" },
  });
  const subAgent = { session: { id: "s-sub", header: { origin: "subagent" } } };

  // 对照组：顶层 pre-step 真的能投递（证明「不投递」不是环境没铺好），且召回链
  // 真的会触到 spark store（证明计数桩在位、增量断言有判别力）。
  const preStep = bindings.registered.preStep;
  const topDecision = await preStep(
    { agent: { session: { id: "s-top" } }, messages: [humanMessage("m-top-1", "今天切洋葱了吗")] },
    async () => ({ kind: "enter", messages: [] }),
  );
  assert.equal(topDecision.kind, "enter");
  assert.equal(topDecision.messages.length, 1);
  assert.equal(topDecision.messages[0].source.kind, "shiori-sparks");
  assert.equal(controller.diagnostics().counters.preStepDeliveries, 1);
  assert.ok((sparkCalls.get("listActive") ?? 0) >= 1, "top-level recall must hit spark store (counter proof)");

  // 顶层 waterfall 先填充 sectionCache（同 scope "amber"）——证明子代理两段空串
  // 不是「缓存本来就空」，而是门控拦下了 provider。
  await primeTopLevel(controller, bindings, "s-top");

  // 子代理：L0/L1 恒空串（先于 pinScope/sectionCache）。
  assert.equal(sectionDef(bindings, "shiori:persona").text({ agent: subAgent }), "");
  assert.equal(sectionDef(bindings, "shiori:core").text({ agent: subAgent }), "");

  // ── 层 1（L2 召回层副作用为零）：门控必须位于召回链第一步
  //    resources.sparkStore.listActive() 之前。取基线前先等计数静止——顶层轮的
  //    投递体检聚合（computeDeliveryCheckup → listCards）会异步再读 listActive，
  //    不等静止会把体检调用误算进子代理轮增量。
  // 静止判定只保证异步体检收敛；listActive 基线单独快照（quiesce 返回的是全部
  // 方法总调用数，不能混用）。
  await awaitSparkQuiesce(sparkCalls);
  const listActiveBefore = sparkCalls.get("listActive") ?? 0;
  const nextDecision = { kind: "enter", messages: [] };
  const decision = await preStep(
    { agent: subAgent, messages: [humanMessage("m-sub-1", "今天切洋葱了吗")] },
    async () => nextDecision,
  );
  // 层 1 断言：子代理轮 spark store 零调用（listActive 增量 === 0）→ 扫描标记 /
  // sessionEpoch / 召回 / seenKeys 全链未触。若门控被后移到 L2 召回之后
  // （变异 D），pre-step 体内的 listActive 直调必然落账 → 本断言变红。
  assert.equal((sparkCalls.get("listActive") ?? 0) - listActiveBefore, 0,
    "gated subagent round must not touch the L2 recall chain (spark store)");

  // ── 层 2（投递层零副作用）：decision 原样返回（同一引用）、无 shiori-sparks
  //    消息、投递计数不增——与层 1 分开：即便未来有人把「不投递」做对，只要
  //    召回链被触发，层 1 仍然红。
  assert.equal(decision, nextDecision);
  assert.equal(decision.messages.length, 0);
  const d = controller.diagnostics();
  assert.equal(d.counters.preStepDeliveries, 1, "subagent round must not deliver");
  assert.equal(d.counters.subagentGateSkips, 1, "subagent pre-step skip counted once");
  await controller.stop();
});

test("③ 仅 delegationDepth=1 也判子代理；0 / 非整数 / 仅 parentSession 等形状保守放行", async (t) => {
  // 先做纯判定口径断言（不依赖 controller）。
  assert.equal(isSubagentAgent({ session: { id: "x", header: { delegationDepth: 1 } } }), true);
  assert.equal(isSubagentAgent({ session: { id: "x", header: { delegationDepth: 3 } } }), true);
  assert.equal(isSubagentAgent({ session: { id: "x", header: { origin: "subagent", delegationDepth: 0 } } }), true);
  // 保守放行（false → 照常注入）：depth 0、"1"（字符串）、2.5、仅 parentSession。
  assert.equal(isSubagentAgent({ session: { id: "x", header: { delegationDepth: 0 } } }), false);
  assert.equal(isSubagentAgent({ session: { id: "x", header: { delegationDepth: "1" } } }), false);
  assert.equal(isSubagentAgent({ session: { id: "x", header: { delegationDepth: 2.5 } } }), false);
  assert.equal(isSubagentAgent({ session: { id: "x", header: { parentSession: "p-1" } } }), false);
  assert.equal(isSubagentAgent({ session: { id: "x", header: null } }), false);
  assert.equal(isSubagentAgent({ session: { id: "x", header: ["subagent"] } }), false);
  assert.equal(isSubagentAgent({ session: { id: "x" } }), false);
  assert.equal(isSubagentAgent(undefined), false);

  // controller 面：仅 depth=1 的会话同样被门控（两段空串 + waterfall 不改写）。
  const { controller, bindings } = await setup(t);
  await primeTopLevel(controller, bindings, "s-top");
  const depthAgent = { session: { id: "s-depth", header: { delegationDepth: 1 } } };
  assert.equal(sectionDef(bindings, "shiori:persona").text({ agent: depthAgent }), "");
  assert.equal(sectionDef(bindings, "shiori:core").text({ agent: depthAgent }), "");
  const assembly = makeAssembly();
  const result = await bindings.registered.waterfall(assembly, { agent: depthAgent }, async () => assembly);
  assert.equal(result.sections.find((s) => s.name === "shiori:persona").text, "HOST-ORIG");
  assert.equal(controller.diagnostics().counters.subagentGateSkips, 1);
  await controller.stop();
});

test("④ header 存在但无 origin/delegationDepth（真实 cwd 形状）：照常注入，行为与顶层一致", async (t) => {
  const { controller, bindings } = await setup(t);
  // 真机普通会话 header 只带 cwd（B1-c 用例同款形状）。
  const plainAgent = { session: { id: "s-plain", header: { cwd: "D:/nowhere/project" } } };
  const result = await primeTopLevel(controller, bindings, "s-plain");
  assert.equal(result.sections.find((s) => s.name === "shiori:persona").text, PERSONA_TEXT);
  assert.ok(result.sections.find((s) => s.name === "shiori:core").text.includes("alpha"));
  assert.equal(sectionDef(bindings, "shiori:persona").text({ agent: plainAgent }), PERSONA_TEXT);
  assert.ok(sectionDef(bindings, "shiori:core").text({ agent: plainAgent }).includes("alpha"));
  const d = controller.diagnostics();
  assert.equal(d.counters.assemblies, 1);
  assert.equal(d.counters.subagentGateSkips, 0);
  await controller.stop();
});

test("⑤ waterfall 对子代理不改写：原样返回 next() 结果、不计 assemblies、不写 sectionCache", async (t) => {
  // 子代理会话映射到独立卡 beta：若 waterfall 未被门控，会把 sectionCache["beta"]
  // 写上 beta 卡文本——用「无 header 的 beta 会话读 provider」探测缓存是否被写过。
  const { controller, bindings } = await setup(t, {
    extraPersonas: ["beta"],
    sessionPersonas: [{ sessionId: "s-sub", persona: "beta" }],
  });
  await primeTopLevel(controller, bindings, "s-top");

  const subAgent = { session: { id: "s-sub", header: { origin: "subagent" } } };
  const assembly = makeAssembly();
  const result = await bindings.registered.waterfall(assembly, { agent: subAgent }, async () => assembly);
  // 原样返回 next() 的结果（同一引用），两段占位文本未被改写。
  assert.equal(result, assembly);
  assert.equal(result.sections.find((s) => s.name === "shiori:persona").text, "HOST-ORIG");
  assert.equal(result.sections.find((s) => s.name === "shiori:core").text, "HOST-ORIG-CORE");

  // 不计 assemblies（跳过的装配不得谎报为已注入）；门控计数 +1 且 getStatus 可读。
  const d = controller.diagnostics();
  assert.equal(d.counters.assemblies, 1); // 只有顶层那次
  assert.equal(d.counters.subagentGateSkips, 1);
  const status = await controller.management.getStatus({ session: { id: "s-top" }, source: "panel-rpc" }, {});
  assert.equal(status.diagnostics.subagentGateSkips, 1);

  // 不写 sectionCache：无 header 的 beta 会话（同一 scope "beta"）读 provider 仍为空——
  // 门控若失效，子代理那次 waterfall 会把 beta 卡文本写进缓存，这里就会变非空。
  const betaAgent = { session: { id: "s-sub" } };
  assert.equal(sectionDef(bindings, "shiori:persona").text({ agent: betaAgent }), "");
  await controller.stop();
});

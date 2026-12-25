// 0.7-06 · T22/T23/T24：语义阈值分层、查询过滤与边界、150ms 预算时序、
// 四态投递账（matched → handed_to_host → confirmed/unknown）与脱敏诊断。
// 全部走真实 controller pre-step / sessionEvents 链路；合成 provider、
// 固定时钟与每个用例独占的临时根目录，不触真实 profile，不打印凭据。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createShioriPluginController } from "../../src/plugin/controller.mjs";
import { normalizePluginConfig } from "../../src/plugin/config.mjs";
import { openSemanticVectorStore } from "../../src/semantic/store.mjs";

const DSH_HOME_TMP = await mkdtemp(path.join(tmpdir(), "shiori-0706-dsh-home-"));
process.env.DSH_HOME = DSH_HOME_TMP;
test.after(() => rm(DSH_HOME_TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));

const MODEL = "Xenova/bge-small-zh-v1.5";
const DIMS = 2;
const SCOPE = "amber";
const TRUSTED = Object.freeze({ session: { id: "s-1" }, source: "panel-rpc" });
const QUERY_VEC = Float32Array.of(1, 0);

async function makeRoots(t, tag = "case") {
  const base = await mkdtemp(path.join(tmpdir(), `shiori-0706-${tag}-`));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return { base, dataRoot: path.join(base, "data"), stateRoot: path.join(base, "state") };
}

function fakeBindingsFactory() {
  let seq = 0;
  const registered = { sections: [], tools: [], waterfall: null, preStep: null, sessionEvents: null, disposed: 0 };
  const factory = () => ({
    registerSystemSection({ name }) { registered.sections.push(name); return true; },
    registerAssembleWaterfall(h) { registered.waterfall = h; return true; },
    registerPreStep(h) { registered.preStep = h; return true; },
    subscribeSessionEvents(l) { registered.sessionEvents = l; return true; },
    async registerTool() { registered.tools.push("t"); return true; },
    async loadCreateUserMessage() {
      return (input) => ({ id: `msg-${++seq}`, role: "user", content: input.content, source: input.source });
    },
    disposeAll() {
      registered.disposed += 1;
      registered.sections = []; registered.tools = [];
      registered.waterfall = null; registered.preStep = null; registered.sessionEvents = null;
      return { disposed: true, errors: [] };
    },
    get diagnostics() {
      return {
        registeredSections: registered.sections, registeredTools: registered.tools,
        waterfall: registered.waterfall !== null, preStep: registered.preStep !== null,
        sessionEvents: registered.sessionEvents !== null,
      };
    },
  });
  factory.registered = registered;
  return factory;
}

const fakeCtx = () => ({ systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} });

function humanMessage(id, text) {
  return { id, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] };
}

function vectorAt(cos) {
  return Float32Array.of(cos, Math.sqrt(1 - cos * cos));
}

async function startController(t, { roots, semantic, settingsPatch = {}, deps = {} }) {
  const bindings = fakeBindingsFactory();
  const raw = {
    mode: "active", allowActive: true,
    dataRoot: roots.dataRoot, stateRoot: roots.stateRoot,
    ownerId: "local", defaultPersona: "amber",
    l2: { enabled: true },
    ...settingsPatch,
  };
  if (semantic !== undefined) raw.semantic = semantic;
  const controller = await createShioriPluginController(fakeCtx(), raw, {
    bindings,
    semanticIncrementalDebounceMs: 100000,
    ...deps,
  });
  await controller.start();
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await controller.stop();
  };
  t.after(async () => { if (!stopped) await controller.stop().catch(() => {}); });
  return { controller, bindings, stop, raw };
}

const localSemantic = (overrides = {}) => ({
  provider: "local",
  ...overrides,
  local: { model: MODEL, dims: DIMS, dtype: "q8", ...(overrides.local ?? {}) },
});

async function saveCard(controller, args) {
  const saved = await controller.management.executeTool(TRUSTED, {
    name: "spark_save",
    args: { title: "卡", content: "正文", triggers: [], vitality: "evergreen", ...args },
  });
  assert.equal(saved.ok, true, "spark_save 成功");
  assert.ok(typeof saved.id === "string" && saved.id.length > 0);
  return saved;
}

async function seedVectors(roots, entries, dtype = "q8") {
  const store = await openSemanticVectorStore({ stateRoot: roots.stateRoot, scopeId: SCOPE, model: MODEL, dims: DIMS, dtype });
  try {
    for (const { id, revision, vec } of entries) store.upsert(id, revision, vec);
    await store.save();
  } finally {
    store.close();
  }
}

async function runPreStep(bindings, { sessionId = "s-1", messages, next } = {}) {
  const agent = { session: { id: sessionId } };
  const step = next ?? (async () => ({ kind: "enter", messages: [] }));
  return bindings.registered.preStep({ agent, messages }, step);
}

function deliveredIds(decision) {
  assert.equal(decision.messages.length, 1, "恰好追加一条独立 Spark 消息");
  const msg = decision.messages[0];
  assert.equal(msg.role, "user");
  assert.equal(msg.source.kind, "shiori-sparks");
  return msg.source.sparkIds;
}

const sorted = (values) => [...values].sort();

function stubProvider({ embed, close } = {}) {
  const calls = [];
  const provider = {
    kind: "local",
    dims: DIMS,
    calls,
    async embed(text, options) {
      calls.push({ text, options });
      if (embed) return embed(text, options, calls.length);
      return QUERY_VEC;
    },
  };
  if (close) provider.close = close;
  return provider;
}

// ── T22a：配置默认 0.60、显式 0.55 与其他自定义阈值经控制器链路生效 ──────────
async function thresholdRun(t, { minSimilarity, rawOverride } = {}) {
  const roots = await makeRoots(t, "threshold");
  const provider = stubProvider();
  const semantic = rawOverride ?? localSemantic(minSimilarity === undefined ? {} : { minSimilarity });
  const { controller, bindings, stop } = await startController(t, {
    roots, semantic, deps: { createEmbeddingProvider: () => provider },
  });
  const a599 = await saveCard(controller, { title: "低一分", content: "语义卡一", triggers: [] });
  const a600 = await saveCard(controller, { title: "边界", content: "语义卡二", triggers: [] });
  const a750 = await saveCard(controller, { title: "高分", content: "语义卡三", triggers: [] });
  await seedVectors(roots, [
    { id: a599.id, revision: a599.revision, vec: vectorAt(0.599) },
    { id: a600.id, revision: a600.revision, vec: vectorAt(0.600) },
    { id: a750.id, revision: a750.revision, vec: vectorAt(0.750) },
  ]);
  const decision = await runPreStep(bindings, { messages: [humanMessage("m-threshold", "请回忆一下相关事项")] });
  assert.equal(provider.calls.length, 1, "每轮只有一次语义查询");
  assert.equal(provider.calls[0].text, "请回忆一下相关事项");
  const ids = deliveredIds(decision);
  const status = await controller.management.getStatus(TRUSTED, {});
  const sem = status.diagnostics.semantic;
  assert.equal(sem.lastTiming.budgetMs, 150, "未注入预算时默认 150ms");
  assert.equal(sem.lastTiming.timedOut, false);
  await stop();
  return { ids, saved: { a599: a599.id, a600: a600.id, a750: a750.id }, status };
}

test("T22 默认阈值 0.60：0.599 落在界外被拒、0.600 越线收下（未配置 minSimilarity）", async (t) => {
  const { ids, saved } = await thresholdRun(t, {});
  assert.deepEqual(sorted(ids), sorted([saved.a600, saved.a750]), "0.599 拒 / 0.600 过 / 0.750 过");
  assert.equal(ids.includes(saved.a599), false);
});

test("T22 显式 0.55 保留：0.599 与 0.600 均过线", async (t) => {
  const { ids, saved } = await thresholdRun(t, { minSimilarity: 0.55 });
  assert.deepEqual(sorted(ids), sorted([saved.a599, saved.a600, saved.a750]));
});

test("T22 其他自定义阈值 0.72：只留 0.750，0.600 不再是界内", async (t) => {
  const { ids, saved } = await thresholdRun(t, { minSimilarity: 0.72 });
  assert.deepEqual(ids, [saved.a750]);
});

test("T22 其他自定义阈值 0.48 保留：三张高分卡全部过线（不被默认 0.60 上迁）", async (t) => {
  const { ids, saved } = await thresholdRun(t, { minSimilarity: 0.48 });
  assert.deepEqual(sorted(ids), sorted([saved.a599, saved.a600, saved.a750]));
});

test("T22 归一化与最终生效值同源：未配置=0.60，显式 0.55/0.72 保留", () => {
  assert.equal(normalizePluginConfig({}).semantic.minSimilarity, 0.6);
  assert.equal(normalizePluginConfig({ semantic: { minSimilarity: 0.55 } }).semantic.minSimilarity, 0.55);
  assert.equal(normalizePluginConfig({ semantic: { minSimilarity: 0.72 } }).semantic.minSimilarity, 0.72);
});

// ── T22b：字面分层/排序、语义只补剩余、去重与 3+2 上限、满额不推理 ────────────
test("T22 关键词正文优先：仅材料中出现的超长触发词排在短正文命中之后", async (t) => {
  const roots = await makeRoots(t, "literal-body");
  const provider = stubProvider();
  const { controller, bindings, stop } = await startController(t, {
    roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
  });
  const bodyShort = await saveCard(controller, { title: "正文短词", content: "短正文", triggers: ["猫"] });
  const materialLong = await saveCard(controller, { title: "材料长词", content: "材料卡", triggers: ["超长材料触发词"] });
  const text = "猫在这里\n> 超长材料触发词只出现在引用材料";
  const decision = await runPreStep(bindings, { messages: [humanMessage("m-body", text)] });
  assert.deepEqual(deliveredIds(decision), [bodyShort.id, materialLong.id], "短正文命中层高于更长材料命中");
  assert.equal(provider.calls.length, 1, "有空位仍执行一次语义补位查询");
  await stop();
});

test("T22 层内最长触发词优先、同长按卡 ID 升序；三张长词占满后短词与材料长词落选", async (t) => {
  const roots = await makeRoots(t, "literal-order");
  const provider = stubProvider();
  const { controller, bindings, stop } = await startController(t, {
    roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
  });
  const short = await saveCard(controller, { title: "短", content: "一", triggers: ["猫"] });
  const longB = await saveCard(controller, { title: "乙", content: "二", triggers: ["猫咪"] });
  const longC = await saveCard(controller, { title: "丙", content: "三", triggers: ["甲乙"] });
  const longD = await saveCard(controller, { title: "丁", content: "四", triggers: ["丙丁"] });
  const materialLong = await saveCard(controller, { title: "材", content: "五", triggers: ["超长材料触发词"] });
  const text = "猫咪 甲乙 丙丁 猫\n> 超长材料触发词";
  const decision = await runPreStep(bindings, { messages: [humanMessage("m-order", text)] });
  assert.deepEqual(deliveredIds(decision), sorted([longB.id, longC.id, longD.id]),
    "三张正文四字码触发词先于短正文词与材料长词，层内同长按 ID 升序");
  assert.equal(deliveredIds(decision).includes(short.id), false);
  assert.equal(deliveredIds(decision).includes(materialLong.id), false);
  await stop();
});

test("T22 语义只补剩余名额：两张字面种子占位后，仅最高余弦语义卡进入最后一个种子位", async (t) => {
  const roots = await makeRoots(t, "remain-slot");
  const provider = stubProvider();
  const { controller, bindings, stop } = await startController(t, {
    roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
  });
  const l1 = await saveCard(controller, { title: "字面一", content: "字面卡一", triggers: ["字面一"] });
  const l2 = await saveCard(controller, { title: "字面二", content: "字面卡二", triggers: ["字面二"] });
  const sHigh = await saveCard(controller, { title: "语义高", content: "语义卡高", triggers: [] });
  const sLow = await saveCard(controller, { title: "语义低", content: "语义卡低", triggers: [] });
  await seedVectors(roots, [
    { id: sHigh.id, revision: sHigh.revision, vec: vectorAt(0.9) },
    { id: sLow.id, revision: sLow.revision, vec: vectorAt(0.8) },
  ]);
  const decision = await runPreStep(bindings, { messages: [humanMessage("m-rem", "字面一 字面二")] });
  const ids = deliveredIds(decision);
  assert.equal(ids.length, 3, "字面 2 张 + 语义补位 1 张");
  assert.deepEqual(sorted(ids), sorted([l1.id, l2.id, sHigh.id]), "只采用最高余弦补位，低余弦卡不越额");
  assert.equal(ids.includes(sLow.id), false);
  assert.equal(provider.calls.length, 1, "补位只需一次 embed");
  await stop();
});

test("T22 种子满额跳过推理：三张字面种子已满，provider.embed 零调用且语义卡不挤入", async (t) => {
  const roots = await makeRoots(t, "full-skip");
  const provider = stubProvider();
  const { controller, bindings, stop } = await startController(t, {
    roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
  });
  const t1 = await saveCard(controller, { title: "满一", content: "一", triggers: ["甲词"] });
  const t2 = await saveCard(controller, { title: "满二", content: "二", triggers: ["乙词"] });
  const t3 = await saveCard(controller, { title: "满三", content: "三", triggers: ["丙词"] });
  const sem = await saveCard(controller, { title: "剩余", content: "四", triggers: [] });
  await seedVectors(roots, [{ id: sem.id, revision: sem.revision, vec: vectorAt(0.99) }]);
  const decision = await runPreStep(bindings, { messages: [humanMessage("m-full", "甲词 乙词 丙词")] });
  const ids = deliveredIds(decision);
  assert.deepEqual(ids, [t1.id, t2.id, t3.id].sort());
  assert.equal(ids.includes(sem.id), false);
  assert.equal(provider.calls.length, 0, "名额已满，不发起语义推理");
  const status = await controller.management.getStatus(TRUSTED, {});
  assert.equal(status.diagnostics.semantic.lastTiming.timedOut, false);
  assert.equal(status.diagnostics.semantic.timeoutCount, 0);
  await stop();
});

test("T22 去重与上限：语义选满 3 张种子，一跳关联去重后最多 2 张，总计不超过 5 张", async (t) => {
  const roots = await makeRoots(t, "cap-3-2");
  const provider = stubProvider();
  const { controller, bindings, stop } = await startController(t, {
    roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
  });
  const r1 = await saveCard(controller, { title: "关联一", content: "关一", triggers: [] });
  const r2 = await saveCard(controller, { title: "关联二", content: "关二", triggers: [] });
  const r3 = await saveCard(controller, { title: "关联三", content: "关三", triggers: [] });
  const s1 = await saveCard(controller, { title: "种子一", content: "种一", triggers: [], links: [{ target: r1.id, rel: "related" }, { target: r2.id, rel: "related" }] });
  const s2 = await saveCard(controller, { title: "种子二", content: "种二", triggers: [], links: [{ target: r1.id, rel: "related" }, { target: r3.id, rel: "related" }] });
  const s3 = await saveCard(controller, { title: "种子三", content: "种三", triggers: [], links: [{ target: r1.id, rel: "related" }, { target: r2.id, rel: "related" }] });
  const s4 = await saveCard(controller, { title: "种子四", content: "种四", triggers: [], links: [{ target: r2.id, rel: "related" }, { target: r3.id, rel: "related" }] });
  await seedVectors(roots, [
    { id: s1.id, revision: s1.revision, vec: vectorAt(0.95) },
    { id: s2.id, revision: s2.revision, vec: vectorAt(0.9) },
    { id: s3.id, revision: s3.revision, vec: vectorAt(0.85) },
    { id: s4.id, revision: s4.revision, vec: vectorAt(0.8) },
  ]);
  const decision = await runPreStep(bindings, { messages: [humanMessage("m-cap", "帮我找相关卡片")] });
  const ids = deliveredIds(decision);
  assert.equal(ids.length, 5, "3 张种子 + 2 张关联，去重后不超 5 张");
  assert.equal(new Set(ids).size, ids.length, "投递列表无重复卡");
  const expectedSeeds = sorted([s1.id, s2.id, s3.id]);
  const expectedRelated = sorted([r1.id, r2.id, r3.id]).slice(0, 2);
  assert.deepEqual(ids.slice(0, 3), expectedSeeds, "最高余弦三张为种子；s4 落选");
  assert.deepEqual(ids.slice(3), expectedRelated, "多个种子指向同一目标只记一次关联首跳，按稳定键取 2 张");
  assert.equal(ids.includes(s4.id), false);
  await stop();
});

// ── T23：语义查询只取过滤后的正文，边界按 Unicode 码点，每轮至多一次 ───────────
test("T23 查询过滤：引用/围栏/连续日志/宿主注入都不进 embed；保留内联代码、普通引号与原文；原消息不变", async (t) => {
  const roots = await makeRoots(t, "query-filter");
  const provider = stubProvider();
  const { controller, bindings, stop } = await startController(t, {
    roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
  });
  const semCard = await saveCard(controller, { title: "过滤语义", content: "语义卡", triggers: [] });
  await seedVectors(roots, [{ id: semCard.id, revision: semCard.revision, vec: QUERY_VEC }]);
  const first = [
    "正文第一段😺",
    "> 引用里的秘密",
    "```",
    "围栏里的秘密",
    "```",
    "行内 `code保留` 与普通引号\"引号\"",
    "2026-12-24 20:00:00 INFO 日志一",
    "2026-12-24 20:00:01 ERROR 日志二",
    "结尾正文",
  ].join("\n");
  const messages = [
    humanMessage("m-filter-1", first),
    humanMessage("m-filter-2", "第二段正文"),
    { id: "m-host-1", role: "user", source: { kind: "host" }, content: [{ type: "text", text: "宿主注入秘密" }] },
    { id: "m-host-2", role: "assistant", source: { kind: "host" }, content: [{ type: "text", text: "宿主注入秘密二" }] },
  ];
  const before = structuredClone(messages);
  const decision = await runPreStep(bindings, { messages });
  assert.deepEqual(messages, before, "pre-step 不修改原始消息对象/数组");
  assert.equal(provider.calls.length, 1, "多段用户正文合并后每轮只 embed 一次");
  const query = provider.calls[0].text;
  assert.equal(query, ["正文第一段😺", "行内 `code保留` 与普通引号\"引号\"", "结尾正文", "第二段正文"].join("\n"));
  for (const secret of ["引用里的秘密", "围栏里的秘密", "日志一", "日志二", "宿主注入秘密", "宿主注入秘密二"]) {
    assert.equal(query.includes(secret), false, `语义查询不得包含：${secret}`);
  }
  assert.ok(query.includes("`code保留`"), "内联代码保留");
  assert.ok(query.includes("普通引号\"引号\""), "普通引号保留");
  assert.deepEqual(deliveredIds(decision), [semCard.id]);
  assert.equal(decision.messages[0].content[0].text.includes("引用里的秘密"), false, "投递正文来自卡片而非原消息");
  await stop();
});

test("T23 边界：过滤后 0/1/192/193 码点与双问/9字短问/10字短问，emoji 按码点而非 UTF-16 单元", async (t) => {
  const emoji = "😺";
  const longBg = "长背景".repeat(70);
  const q9 = "这到底是为什么呢？";
  const q10 = "这究竟是为什么呀吗？";
  assert.equal([...q9].length, 9);
  assert.equal([...q10].length, 10);
  const cases = [
    { name: "过滤后 0 码点：只有引用材料", input: "> 材料词", query: null, keywordOnly: true },
    { name: "1 码点 emoji", input: emoji, query: emoji },
    { name: "192 码点 emoji（UTF-16 长度 384）", input: emoji.repeat(192), query: emoji.repeat(192) },
    { name: "193 码点 emoji（UTF-16 长度 386）", input: emoji.repeat(193), query: emoji.repeat(192) },
    { name: "双问句相邻：连同上一问一起携带", input: longBg + "。第一问？第二问？", query: "第一问？第二问？" },
    { name: "9 字短问：补上前一句长背景并截末 192 码点", input: longBg + "。" + q9, query: [...(longBg + "。" + q9)].slice(-192).join("") },
    { name: "10 字短问：不回带长背景", input: longBg + "。" + q10, query: q10 },
  ];
  for (const c of cases) {
    const roots = await makeRoots(t, `query-edge-${c.query === null ? "empty" : [...c.query].length}`);
    const provider = stubProvider();
    const { controller, bindings, stop } = await startController(t, {
      roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
    });
    try {
      const semCard = await saveCard(controller, { title: "边界语义", content: "边界语义卡", triggers: [] });
      const kwCard = await saveCard(controller, { title: "材料词卡", content: "材料词卡正文", triggers: ["材料词"] });
      await seedVectors(roots, [{ id: semCard.id, revision: semCard.revision, vec: QUERY_VEC }]);
      const decision = await runPreStep(bindings, { messages: [humanMessage("m-edge", c.input)] });
      const ids = deliveredIds(decision);
      if (c.query === null) {
        assert.equal(provider.calls.length, 0, `${c.name}：过滤后无正文，不发起语义查询`);
        assert.deepEqual(ids, [kwCard.id], `${c.name}：仍按关键词材料命中投递，语义卡不投`);
      } else {
        assert.equal(provider.calls.length, 1, `${c.name}：每轮仅一次语义查询`);
        assert.equal(provider.calls[0].text, c.query, `${c.name}：查询文本精确匹配`);
        assert.deepEqual(ids, [semCard.id], `${c.name}：语义补位投递命中卡`);
      }
    } finally {
      await stop();
    }
  }
});

// ── T24：150ms 预算时序、迟到/断连降级、provider 清理、四态投递账 ───────────────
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
  };
}

async function waitUntil(predicate, label, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  let spins = 0;
  while (Date.now() < deadline) {
    if (predicate()) return;
    spins += 1;
    if (spins <= 20) {
      await new Promise((resolve) => setImmediate(resolve));
    } else {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  if (predicate()) return;
  assert.fail(`等待超时（${timeoutMs}ms）：${label}`);
}

async function saveLiteralAndSemantic(controller, roots) {
  const literal = await saveCard(controller, { title: "字面", content: "关键词字面卡", triggers: ["关键词"] });
  const semantic = await saveCard(controller, { title: "语义", content: "语义补位卡", triggers: [] });
  await seedVectors(roots, [{ id: semantic.id, revision: semantic.revision, vec: QUERY_VEC }]);
  return { literal, semantic };
}

for (const settle of ["fulfilled", "rejected"]) {
  test(`T24 150ms 初始预算覆盖等待与迟到 ${settle}：超时只保留字面卡、不读迟到向量、不补投、不重复记数`, async (t) => {
    const roots = await makeRoots(t, `budget-late-${settle}`);
    const clock = fakeClock();
    const deferred = Promise.withResolvers();
    const embedStarted = Promise.withResolvers();
    const provider = stubProvider();
    provider.embed = async (text, options) => {
      provider.calls.push({ text, options });
      embedStarted.resolve();
      return deferred.promise;
    };
    const observed = [];
    const { controller, bindings, stop } = await startController(t, {
      roots, semantic: localSemantic(),
      deps: {
        createEmbeddingProvider: () => provider,
        semanticClock: clock, semanticTimers: clock,
        onSemanticLateSettlement: (event) => { observed.push(event); throw new Error("observer boom"); },
      },
    });
    try {
      const { literal, semantic } = await saveLiteralAndSemantic(controller, roots);
      const promise = runPreStep(bindings, { messages: [humanMessage("m-budget", "关键词 聊聊别的")] });
      await Promise.race([
        embedStarted.promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("等待超时（2000ms）：等待 embed 启动信号")), 2000).unref()),
      ]);
      await waitUntil(() => provider.calls.length === 1 && clock.pending() === 1, "等待 embed 启动与预算定时器", 2000);
      assert.equal(provider.calls[0].text, "关键词 聊聊别的");
      clock.tick(80);
      assert.equal(clock.pending(), 1, "80ms 等待仍在预算内");
      clock.tick(69);
      assert.equal(clock.pending(), 1, "149ms 尚未超时");
      assert.equal(provider.calls[0].options.signal.aborted, false);
      clock.tick(1);
      const decision = await promise;
      assert.deepEqual(deliveredIds(decision), [literal.id], "超时仅保留字面命中，语义卡不投");
      assert.equal(clock.pending(), 0, "预算定时器已释放");
      assert.equal(provider.calls[0].options.signal.aborted, true, "超时后中止通信信号");
      const semDiag = (await controller.management.getStatus(TRUSTED, {})).diagnostics.semantic;
      assert.deepEqual(semDiag.lastTiming, {
        startedAt: 100, budgetMs: 150, elapsedMs: 150,
        timedOut: true, lateResolved: false, aborted: true, degradedReason: "timeout",
      });
      assert.equal(semDiag.timeoutCount, 1);
      assert.equal(semDiag.lateDiscardedCount, 0);
      assert.equal(semDiag.lastError, "SEMANTIC_TIMEOUT");
      // 超时后 30ms 通信才返回/断开：只记一次迟到事件，不采用向量、不改投递、不二次查询。
      clock.tick(30);
      if (settle === "fulfilled") deferred.resolve(QUERY_VEC);
      else deferred.reject(new Error("迟到的断开"));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(observed, [{ elapsedMs: 180, status: settle }]);
      assert.equal(provider.calls.length, 1, "迟到返回不发起第二次语义查询");
      assert.equal(decision.messages.length, 1, "迟到向量绝不二次追加投递");
      assert.equal(decision.messages[0].source.sparkIds.includes(semantic.id), false);
      const after = (await controller.management.getStatus(TRUSTED, {})).diagnostics.semantic;
      assert.equal(after.lateDiscardedCount, 1);
      assert.equal(after.timeoutCount, 1);
      assert.equal(after.lastTiming.timedOut, true, "迟到结算不回写已返回的 timing");
      assert.equal(clock.pending(), 0);
    } finally {
      await stop();
    }
  });
}

const errorCases = [
  {
    name: "通信超时（provider code=SEMANTIC_TIMEOUT）",
    makeProvider: () => stubProvider({ embed: () => { throw Object.assign(new Error("上游通信超时"), { code: "SEMANTIC_TIMEOUT" }); } }),
    timedOut: true, aborted: true, reason: "timeout", lastError: "上游通信超时", timeoutCount: 1,
  },
  {
    name: "推理断连（普通异常）",
    makeProvider: () => stubProvider({ embed: () => { throw new Error("连接断开"); } }),
    timedOut: false, aborted: false, reason: "error", lastError: "连接断开", timeoutCount: 0,
  },
  {
    name: "同步 throw 也被包装",
    makeProvider: () => {
      const calls = [];
      return { kind: "local", dims: DIMS, calls, embed(text, options) { calls.push({ text, options }); throw new Error("同步断连"); } };
    },
    timedOut: false, aborted: false, reason: "error", lastError: "同步断连", timeoutCount: 0,
  },
];

for (const c of errorCases) {
  test(`T24 通信降级 ${c.name}：不阻塞主流程，仅字面命中投递并记录 lastError/计数`, async (t) => {
    const roots = await makeRoots(t, `budget-error-${c.reason}`);
    const provider = c.makeProvider();
    const { controller, bindings, stop } = await startController(t, {
      roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
    });
    try {
      const { literal, semantic } = await saveLiteralAndSemantic(controller, roots);
      const decision = await runPreStep(bindings, { messages: [humanMessage("m-error", "关键词 聊聊别的")] });
      assert.deepEqual(deliveredIds(decision), [literal.id], "语义失败只保留关键词命中，不投语义卡");
      assert.equal(decision.messages[0].source.sparkIds.includes(semantic.id), false);
      assert.equal(provider.calls.length, 1);
      const semDiag = (await controller.management.getStatus(TRUSTED, {})).diagnostics.semantic;
      assert.equal(semDiag.lastTiming.timedOut, c.timedOut);
      assert.equal(semDiag.lastTiming.aborted, c.aborted);
      assert.equal(semDiag.lastTiming.degradedReason, c.reason);
      assert.equal(semDiag.lastError, c.lastError);
      assert.equal(semDiag.timeoutCount, c.timeoutCount);
      assert.equal(semDiag.lateDiscardedCount, 0, "已及时结算的失败不记迟到");
    } finally {
      await stop();
    }
  });
}

test("T24 stop 安全关闭 semanticProvider：close 抛错被忽略、重复 stop 不重复 close", async (t) => {
  const roots = await makeRoots(t, "provider-close");
  let closeCalls = 0;
  const provider = stubProvider({ close: async () => { closeCalls += 1; throw new Error("close boom"); } });
  const { controller, stop } = await startController(t, {
    roots, semantic: localSemantic(), deps: { createEmbeddingProvider: () => provider },
  });
  await stop();
  assert.equal(closeCalls, 1, "stop 时调用一次 provider.close，异常不冒泡");
  await controller.stop();
  assert.equal(closeCalls, 1, "cleanupGeneration 幂等，不重复 close");
});

test("T24 四态投递账：enter 后 handed_to_host，真实 receipt 才 confirmed；重复回调幂等且摘要脱敏", async (t) => {
  const roots = await makeRoots(t, "ledger-confirm");
  const { controller, bindings, stop } = await startController(t, { roots });
  try {
    const saved = await saveCard(controller, {
      title: "SECRET_TITLE_0706", content: "SECRET_BODY_0706 唯一正文", triggers: ["暗号"],
    });
    const message = humanMessage("m-ledger", "暗号 请回忆");
    const decision = await runPreStep(bindings, { messages: [message] });
    assert.equal(decision.kind, "enter");
    assert.equal(decision.messages.length, 1);
    const delivered = decision.messages[0];
    assert.equal(delivered.source.form, "recall");
    assert.deepEqual(delivered.source.sparkIds, [saved.id]);
    const status = await controller.management.getStatus(TRUSTED, {});
    const ledger = status.diagnostics.deliveryLedger;
    assert.equal(ledger.total, 1);
    assert.deepEqual(ledger.counts, { matched: 0, handed_to_host: 1, confirmed: 0, unknown: 0 });
    assert.equal(ledger.matched, 0); assert.equal(ledger.handed_to_host, 1);
    assert.equal(ledger.confirmed, 0); assert.equal(ledger.unknown, 0);
    assert.equal(ledger.recent.length, 1);
    assert.deepEqual(ledger.recent[0].cardIds, [saved.id]);
    assert.equal(ledger.recent[0].state, "handed_to_host");
    assert.equal(ledger.recent[0].turnKey.scopeId, SCOPE);
    assert.equal(ledger.recent[0].turnKey.sessionId, "s-1");
    assert.equal(ledger.recent[0].turnKey.turnId, "m-ledger");
    assert.equal(Number.isInteger(ledger.recent[0].turnKey.contextEpoch), true);
    assert.deepEqual(status.diagnostics.delivery.ledger, ledger, "delivery.ledger 与顶层摘要同源");
    assert.deepEqual(controller.diagnostics().deliveryLedger, ledger);
    const summaryJson = JSON.stringify(ledger);
    assert.equal(summaryJson.includes("SECRET_TITLE_0706"), false, "摘要不含标题");
    assert.equal(summaryJson.includes("SECRET_BODY_0706"), false, "摘要不含正文");
    assert.equal(summaryJson.includes("\"content\""), false);
    assert.equal(summaryJson.includes("\"delivery\""), false);
    // 宿主真实 accepted 回执：handed_to_host → confirmed。
    await bindings.registered.sessionEvents({ id: "s-1" }, { type: "user/message", seq: 1, data: delivered });
    const confirmed = (await controller.management.getStatus(TRUSTED, {})).diagnostics.deliveryLedger;
    assert.equal(confirmed.total, 1);
    assert.deepEqual(confirmed.counts, { matched: 0, handed_to_host: 0, confirmed: 1, unknown: 0 });
    // 同轮回调重复 3 次：账本不重计 confirmed、不产生新条目。
    for (let seq = 2; seq <= 4; seq += 1) {
      await bindings.registered.sessionEvents({ id: "s-1" }, { type: "user/message", seq, data: delivered });
    }
    const repeated = (await controller.management.getStatus(TRUSTED, {})).diagnostics.deliveryLedger;
    assert.equal(repeated.total, 1, "重复回执不新增账本条目");
    assert.deepEqual(repeated.counts, { matched: 0, handed_to_host: 0, confirmed: 1, unknown: 0 });
    // 已 confirmed/已 seen 后同会话再来触发词：不再追加第二个 Spark 消息。
    const again = await runPreStep(bindings, { messages: [humanMessage("m-ledger-again", "暗号 again")] });
    assert.equal(again.kind, "enter");
    assert.equal(again.messages.length, 0, "成功投递只记一次，不重复投递");
    assert.deepEqual(controller.diagnostics().deliveryLedger.counts, { matched: 0, handed_to_host: 0, confirmed: 1, unknown: 0 });
  } finally {
    await stop();
  }
});

test("T24 宿主非 enter：handed_to_host 记 unknown(host-not-entered)，不冒记 confirmed，不补发第二条", async (t) => {
  const roots = await makeRoots(t, "ledger-reject");
  const { controller, bindings, stop } = await startController(t, { roots });
  try {
    const saved = await saveCard(controller, { title: "被拒", content: "宿主拒绝的卡片正文", triggers: ["暗号"] });
    const message = humanMessage("m-reject", "暗号");
    const decision = await runPreStep(bindings, {
      messages: [message], next: async () => ({ kind: "reject", messages: [] }),
    });
    assert.equal(decision.kind, "reject", "宿主决策原样透传");
    const ledger = (await controller.management.getStatus(TRUSTED, {})).diagnostics.deliveryLedger;
    assert.equal(ledger.total, 1);
    assert.deepEqual(ledger.counts, { matched: 0, handed_to_host: 0, confirmed: 0, unknown: 1 });
    assert.equal(ledger.recent[0].state, "unknown");
    assert.equal(ledger.recent[0].reason, "host-not-entered");
    assert.deepEqual(ledger.recent[0].cardIds, [saved.id]);
    // 同消息重放走 pending/已扫去重：不再追加第二条 Spark 消息，账本保持 unknown。
    const replay = await runPreStep(bindings, { messages: [message] });
    assert.equal(replay.kind, "enter");
    assert.equal(replay.messages.length, 0, "宿主未放行的轮次不得二次追加");
    const after = (await controller.management.getStatus(TRUSTED, {})).diagnostics.deliveryLedger;
    assert.equal(after.total, 1);
    assert.deepEqual(after.counts, { matched: 0, handed_to_host: 0, confirmed: 0, unknown: 1 });
    assert.equal(after.recent[0].reason, "host-not-entered");
    assert.equal(controller.diagnostics().counters.preStepDeliveries, 1);
  } finally {
    await stop();
  }
});

test("T24 宿主 next() 抛错：记 unknown(host-enter-failed) 并重抛，不冒记 confirmed", async (t) => {
  const roots = await makeRoots(t, "ledger-enter-throws");
  const { controller, bindings, stop } = await startController(t, { roots });
  try {
    await saveCard(controller, { title: "抛错", content: "宿主回调抛错", triggers: ["暗号"] });
    await assert.rejects(
      () => runPreStep(bindings, { messages: [humanMessage("m-throw", "暗号")], next: async () => { throw new Error("host boom"); } }),
      /host boom/,
    );
    const ledger = (await controller.management.getStatus(TRUSTED, {})).diagnostics.deliveryLedger;
    assert.equal(ledger.total, 1);
    assert.deepEqual(ledger.counts, { matched: 0, handed_to_host: 0, confirmed: 0, unknown: 1 });
    assert.equal(ledger.recent[0].state, "unknown");
    assert.equal(ledger.recent[0].reason, "host-enter-failed");
  } finally {
    await stop();
  }
});

for (const mode of ["no-evidence", "session-log-recovery"]) {
  test(`T24 跨代恢复 ${mode}：无回执默认 unknown(receipt-unconfirmed)；会话日志实证才升级 confirmed`, async (t) => {
    const roots = await makeRoots(t, `ledger-restart-${mode}`);
    const first = await startController(t, { roots });
    const saved = await saveCard(first.controller, { title: "恢复卡", content: "恢复用正文", triggers: ["暗号"] });
    const decision = await runPreStep(first.bindings, { messages: [humanMessage("m-restart", "暗号")] });
    const delivered = decision.messages[0];
    assert.deepEqual(delivered.source.sparkIds, [saved.id]);
    assert.equal(first.controller.diagnostics().counters.acceptedReceipts, 0);
    await first.stop();

    const second = await startController(t, { roots });
    try {
      const logAgent = mode === "session-log-recovery"
        ? { session: { id: "s-1", deriveMessages: () => [{ id: delivered.id, role: "user", source: { kind: "shiori-sparks" } }] } }
        : { session: { id: "s-1" } };
      const status = await second.controller.management.getStatus(
        { session: { id: "s-1" }, agent: logAgent, source: "panel-rpc" }, {},
      );
      const ledger = status.diagnostics.deliveryLedger;
      assert.equal(ledger.total, 1);
      assert.equal(ledger.recent[0].turnKey.turnId, "m-restart");
      assert.deepEqual(ledger.recent[0].cardIds, [saved.id]);
      if (mode === "no-evidence") {
        assert.deepEqual(ledger.counts, { matched: 0, handed_to_host: 0, confirmed: 0, unknown: 1 },
          "重启后无 receipt 也无日志实证：只记 unknown，不冒记 confirmed");
        assert.equal(ledger.recent[0].reason, "receipt-unconfirmed");
        assert.equal(second.controller.diagnostics().counters.acceptedReceipts, 0);
        assert.equal(second.controller.diagnostics().counters.l2RecoveredFromSessionLog, 0);
        const replay = await runPreStep(second.bindings, { messages: [humanMessage("m-restart", "暗号")] });
        assert.equal(replay.messages.length, 0, "未知回执仍禁止重发第二条");
        const after = (await second.controller.management.getStatus(
          { session: { id: "s-1" }, agent: logAgent, source: "panel-rpc" }, {},
        )).diagnostics.deliveryLedger;
        assert.deepEqual(after.counts, { matched: 0, handed_to_host: 0, confirmed: 0, unknown: 1 });
      } else {
        assert.deepEqual(ledger.counts, { matched: 0, handed_to_host: 0, confirmed: 1, unknown: 0 },
          "deriveMessages 查到真实历史消息：经 B6 补 accepted/finalize 后升级 confirmed");
        assert.equal(second.controller.diagnostics().counters.l2RecoveredFromSessionLog, 1);
        const replay = await runPreStep(second.bindings, { messages: [humanMessage("m-restart", "暗号")] });
        assert.equal(replay.messages.length, 0, "已 committed/seen 不重发");
        const after = (await second.controller.management.getStatus(
          { session: { id: "s-1" }, agent: logAgent, source: "panel-rpc" }, {},
        )).diagnostics.deliveryLedger;
        assert.deepEqual(after.counts, { matched: 0, handed_to_host: 0, confirmed: 1, unknown: 0 });
      }
    } finally {
      await second.stop();
    }
  });
}

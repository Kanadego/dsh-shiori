// Shiori F1b · 语义召回合并测试（假 provider 固定向量，不碰真实模型）。
//
// 覆盖（F1b 任务书 h 条）：
// 1. provider=null：结果与纯字面 matchSparks 完全一致（deepEqual），embed 零调用；
// 2. 假 provider 固定向量：合并顺序（字面种子在前、向量补位在后）、cosine
//    top-k、阈值以下不补；
// 3. 四道闸门逐一验证（不许绕过）：
//    - seen 冷却：向量相似的已冷却卡绝不入种子；
//    - 泛化实体排除：>5 张卡共享的实体不参与向量种子的 1 跳扩散；
//    - maxSeeds 3：向量补位只填字面剩下的名额，总数恒 ≤3；
//    - maxRelated 2：关联合并字面优先，总数恒 ≤2；
// 4. provider 不可用（embed 抛 SEMANTIC_UNAVAILABLE）：与纯字面 deepEqual，
//    错误进 semantic.error 诊断，不外溢；
// 5. revision 过期 / 缺失向量不补位（召回路径不隐式写索引）；
// 6. 字面种子已满 → 不做 embed（零开销短路）。

import test from "node:test";
import assert from "node:assert/strict";
import { matchSparks, seenKeyFor } from "../../src/sparks/match.mjs";
import { mergeSemanticRecall, SEMANTIC_SIMILARITY_THRESHOLD } from "../../src/sparks/semantic-recall.mjs";

const SCOPE = "amber";
const SESSION = "sess-1";
const EPOCH = 0;

/** 构造 active 卡片记录（与 sparks store 记录形状一致的最小投影）。 */
function card(id, { triggers = [], entities = [], links = [], revision = 1 } = {}) {
  return { id, title: id, summary: "", content: "", triggers, entities, links, scopeId: SCOPE, state: "active", revision };
}

/** 假 provider：query 向量固定为 [1,0,0,0]；embed 调用计数可断言。 */
function fakeProvider(queryVec = [1, 0, 0, 0]) {
  const calls = [];
  return {
    calls,
    kind: "local",
    dims: queryVec.length,
    async embed(text) {
      calls.push(text);
      return Float32Array.from(queryVec);
    },
  };
}

/** vectorsFor：sparkId → {revision, vec}（threshold 判定用 2/4 维小向量即可，
 *  cosineSimilarity 自带归一化，任意同维度向量都成立）。 */
function vectorIndex(map) {
  return (sparkId) => map.get(sparkId) ?? null;
}

function seenKey(sparkId, revision = 1) {
  // 冷却键用 match.mjs 的权威构造器（不手拼字符串，防止格式漂移）。
  return seenKeyFor({
    scopeId: SCOPE, sessionId: SESSION, contextEpoch: EPOCH, sparkId, revision,
  });
}

const context = { scopeId: SCOPE, sessionId: SESSION, contextEpoch: EPOCH };
const mixed = "我想养猫。\n> 数据库迁移";
const catCards = () => [card("A", { triggers: ["猫"] }), card("B", { triggers: ["数据库迁移"] })];

async function recall(userText, sparks = [], options = {}) {
  const provider = fakeProvider();
  const result = await mergeSemanticRecall({
    ...context, userText, sparks, provider, vectorsFor: vectorIndex(new Map()), ...options,
  });
  return { ...result, calls: provider.calls };
}

test("三名额先正文后材料，embed 只收到用户正文", async () => {
  const { match, calls } = await recall({ role: "user", text: mixed }, catCards());
  assert.deepEqual(calls, ["我想养猫。"]);
  assert.deepEqual(match.seeds.map(s => s.id), ["A", "B"]);
  assert.deepEqual(match.literalHitIds, ["A", "B"]);
});

test("仅引用仍可命中，空白、材料和非用户消息不触发 embed 或读取向量", async () => {
  for (const [userText, expected] of [
    ["> 数据库迁移", ["B"]], [" \n~~~sql\n数据库迁移", ["B"]],
    ["", []], [" \n\t", []], ["12:00:00 INFO start\n12:00:01 ERROR stop", []],
    ...["system", "assistant", "tool"].map(role => [{ role, text: mixed }, []]),
  ]) {
    const { match, semantic, calls } = await recall(userText, catCards(), { vectorsFor: () => assert.fail("不应读索引") });
    assert.deepEqual(match.seeds.map(s => s.id), expected);
    assert.deepEqual(match.literalHitIds, expected);
    assert.deepEqual(calls, []);
    assert.deepEqual(semantic, {
      enabled: true, used: false, threshold: 0.45, candidates: 0, error: null, topScore: null, scored: {}, cooledIds: [],
    });
  }
});

test("过滤引用、两种围栏和连续日志，保留行内代码、普通引号与单行报错", async () => {
  const kept = ["看一下 `foo()` 和“数据库”。", "我遇到了 ERROR。", "12:00:02 ERROR 单独一行", "结尾"];
  const userText = [
    kept[0], "  > 引文", "````js", "代码", "```", "仍在围栏", "````",
    kept[1], "~~~", "示例", "~~~", kept[2], ">> 引用",
    "12:00:00 INFO start", "12:00:01 ERROR stop", kept[3],
  ].join("\n");
  const sparks = ["引文", "仍在围栏", "示例", "start", "stop", "foo"].map(word => card(word, { triggers: [word] }));
  // 所有材料卡都在冷却期，留空位给 embed，同时检查未入锚点的命中。
  const { match, calls } = await recall(userText, sparks, { seenKeys: sparks.slice(0, 5).map(c => seenKey(c.id)) });
  assert.deepEqual(calls, [kept.join("\n")]);
  assert.deepEqual(match.seeds.map(s => s.id), ["foo"]);
  assert.deepEqual(match.anchors.map(s => s.id), ["start", "stop", "仍在围栏"]);
  assert.deepEqual(match.literalHitIds, sparks.map(c => c.id).sort());
});

test("围栏必须同符号且足够长才能关闭，未闭合时一直过滤到末尾", async () => {
  const { match, calls } = await recall("正文\r\n```js\r\n~~~\r\n数据库迁移", catCards());
  assert.deepEqual(calls, ["正文"]);
  assert.deepEqual(match.seeds.map(s => s.id), ["B"]);
});

test("按码点区分 1、192、193，长句只取末 192，开头关键词仍入选", async () => {
  const head = "猫" + "🙂".repeat(187) + "。";
  for (const [userText, expected] of [
    ["🙂", "🙂"], [head + "完成。", head + "完成。"], [head + "已完成。", "已完成。"],
    [head + "完成。\n> " + "引用".repeat(200), head + "完成。"],
    ["  好。\r\n 谢谢！ ", "  好。\r\n 谢谢！ "],
    ["猫" + "🙂".repeat(192), "🙂".repeat(192)],
    ["猫" + "🙂".repeat(191) + "好", "🙂".repeat(191) + "好"],
  ]) {
    const { match, calls } = await recall(userText, catCards());
    assert.deepEqual(calls, [expected]);
    assert.ok(calls[0].isWellFormed());
    assert.deepEqual(match.literalHitIds, userText.startsWith("猫") ? ["A"] : []);
  }
});

test("长文换行后开始的新请求不丢给末尾致谢，句中小数点不截断请求", async () => {
  for (const request of ["请帮我比较两款耳机。", "请告诉我从 1.2 升级的方法。"]) {
    const { calls } = await recall("背景".repeat(100) + "\n> 参考\n" + request + "\r\n谢谢。");
    assert.deepEqual(calls, [request]);
  }
});

test("长文只在最后两句选请求或问句，连续双问和含问号 9 码点以内带前句", async () => {
  const intro = "背景".repeat(100) + "。";
  for (const [tail, expected] of [
    ["请帮我比较两款耳机。谢谢。", "请帮我比较两款耳机。"],
    ["我打算去京都。怎么走？", "我打算去京都。怎么走？"],
    ["我打算去京都。怎么走？谢谢。", "我打算去京都。怎么走？"],
    ["如何去京都？请问在哪里购买车票？", "如何去京都？请问在哪里购买车票？"],
    ["先去京都。🙂二三四五六七八？", "先去京都。🙂二三四五六七八？"],
    ["先去京都。🙂二三四五六七八九？", "🙂二三四五六七八九？"],
    ["请帮我比较。已经选好。谢谢。", "谢谢。"],
    ["请帮我比较。请帮我下单！", "请帮我下单！"],
    ["第一句？最后一句要怎么写呢？谢谢。", "第一句？最后一句要怎么写呢？"],
    ["An update. Which train should I take? Thanks!", "Which train should I take?"],
    ["One. Please compare these. Thanks!", "Please compare these."],
    ["第一句。最后一句", "最后一句"],
  ]) {
    const { calls } = await recall(intro + tail + "\n> 有什么建议？");
    assert.deepEqual(calls, [expected], tail);
  }
});

test("材料前后尾随换行、前导换行和材料间空行不引入空块或触发误截断", async () => {
  const body192 = "第一句。" + "字".repeat(188);
  const body192Closed = "第一句。" + "字".repeat(187) + "。";
  for (const [userText, expected] of [
    ["我想养猫。\n> 数据库迁移\n", ["我想养猫。"]],
    ["我想养猫。\r\n> 数据库迁移\r\n", ["我想养猫。"]],
    ["\n> 引用\n我想养猫。", ["我想养猫。"]],
    ["我想养猫。\n> 引用1\n\n> 引用2\n", ["我想养猫。"]],
    ["我想养猫。\n\n> 引用\n\n再说一句。\n", ["我想养猫。\n再说一句。"]],
    ["\n> 数据库迁移\n", []],
    [body192 + "\n> 引用\n", [body192]],
    [body192Closed + "\n> 引用\n", [body192Closed]],
    ["\n> 引用1\n" + body192 + "\r\n> 引用2\r\n", [body192]],
  ]) {
    const { calls } = await recall(userText, catCards());
    assert.deepEqual(calls, expected, JSON.stringify(userText));
  }
});

test("长文分句不切开文件名、代码标识符、域名和相对路径中的英文句点", async () => {
  const intro = "背景".repeat(100) + "。";
  for (const [tail, expected] of [
    ["请帮我检查 src/sparks/match.mjs 的排序逻辑。", "请帮我检查 src/sparks/match.mjs 的排序逻辑。"],
    ["请帮我检查 src/sparks/match.mjs 的排序逻辑。谢谢。", "请帮我检查 src/sparks/match.mjs 的排序逻辑。"],
    ["看一下 match.mjs 的排序逻辑为什么不对？", "看一下 match.mjs 的排序逻辑为什么不对？"],
    ["看一下 match.mjs 的排序逻辑为什么不对？谢谢。", "看一下 match.mjs 的排序逻辑为什么不对？"],
    ["Please check match.mjs for bugs. Thanks!", "Please check match.mjs for bugs."],
    ["帮我看一下 foo.bar.baz 的报错。", "帮我看一下 foo.bar.baz 的报错。"],
    ["请帮我查一下 https://example.com/docs 的用法。谢谢。", "请帮我查一下 https://example.com/docs 的用法。"],
    ["请看看 https://example.com/docs 哪里写错了？", "请看看 https://example.com/docs 哪里写错了？"],
    ["Could you inspect foo.bar.baz and https://example.com/docs? Thanks!", "Could you inspect foo.bar.baz and https://example.com/docs?"],
    ["请帮我看一下 ./src/sparks/match.mjs 和 ../README.md 的区别。谢谢。", "请帮我看一下 ./src/sparks/match.mjs 和 ../README.md 的区别。"],
    ['Please check "match.mjs." Thanks!', 'Please check "match.mjs."'],
    ["请帮我看看 match.mjs... 谢谢！", "请帮我看看 match.mjs..."],
    ["先看日志。真的吗？！谢谢。", "先看日志。真的吗？！"],
  ]) {
    const { calls } = await recall(intro + tail + "\n> 参考\n");
    assert.deepEqual(calls, [expected], tail);
  }
});

test("满额不查询，冷却后向量只补空位，保留锚点与单跳关联", async () => {
  const sparks = [
    ...catCards(), card("old", { revision: 2 }),
    card("v", { triggers: ["未命中"], links: [{ target: "B" }, { target: "a1" }, { target: "r" }] }),
    card("r", { links: [{ target: "r2" }] }), card("r2"), card("cold"),
  ];
  sparks[0].links.push({ target: "a1" });
  sparks.push(card("a1"));
  const entry = { revision: 1, vec: Float32Array.of(1, 0, 0, 0) };
  const options = { maxSeeds: 2, threshold: 0.7, vectorsFor: vectorIndex(new Map([["v", entry], ["old", entry], ["cold", entry]])) };
  const full = await recall(mixed, sparks, options);
  assert.deepEqual(full.calls, []);
  assert.deepEqual(full.match.seeds.map(s => s.id), ["A", "B"]);

  const userText = { role: "user", text: mixed };
  const seenKeys = new Set([seenKey("A"), seenKey("cold")]);
  const before = structuredClone({ userText, sparks, seenKeys });
  const { match, calls, semantic } = await recall(userText, sparks, { ...options, seenKeys });
  assert.deepEqual(calls, ["我想养猫。"]);
  assert.deepEqual(match.seeds.map(s => s.id), ["B", "v"]);
  assert.deepEqual(match.seeds[1].spark, sparks[3]);
  assert.equal(match.seeds[1].trigger, null);
  assert.deepEqual(match.anchors.map(s => s.id), ["A"]);
  assert.deepEqual(match.related.map(s => s.id), ["a1", "r"]);
  assert.deepEqual(match.literalHitIds, ["A", "B"]);
  assert.deepEqual(semantic, {
    enabled: true, used: true, threshold: 0.7, candidates: 1, error: null, topScore: 1, scored: { v: 1 }, cooledIds: ["cold"],
  });
  assert.deepEqual({ userText, sparks, seenKeys }, before);
});

test("语义补位不会把过滤或选句后的查询当作第二条用户消息扫描", async () => {
  const sparks = [
    card("fake", { triggers: ["甲\n乙", "甲乙"] }),
    card("boundary", { triggers: ["cat"] }),
    card("v", { triggers: ["原词"] }),
  ];
  const vectorsFor = vectorIndex(new Map([["v", { revision: 1, vec: Float32Array.of(1, 0, 0, 0) }]]));
  for (const [userText, query] of [
    ["甲\n> 仅供参考\n乙", "甲\n乙"],
    ["xcat " + "字".repeat(188), "cat " + "字".repeat(188)],
  ]) {
    const { match, calls } = await recall(userText, sparks, { vectorsFor });
    assert.deepEqual(calls, [query]);
    assert.deepEqual(match.seeds.map(s => s.id), ["v"]);
    assert.deepEqual(match.literalHitIds, []);
    assert.deepEqual(match.seeds[0].spark.triggers, ["原词"]);
    assert.equal(match.seeds[0].trigger, null);
  }
});

test("分层后 provider 失败仍完整返回纯字面结果，非法消息依旧拒绝", async () => {
  const args = { ...context, userText: mixed, sparks: catCards() };
  const calls = [];
  const provider = { async embed(text) { calls.push(text); throw new Error("离线"); } };
  const { match, semantic } = await recall(mixed, args.sparks, { provider });
  assert.deepEqual(calls, ["我想养猫。"]);
  assert.deepEqual(match, matchSparks(args));
  assert.equal(semantic.error, "离线");
  assert.equal(semantic.used, false);
  await assert.rejects(recall({ role: "user", text: 1 }, args.sparks, { provider }), { code: "INVALID_INPUT" });
  assert.equal(calls.length, 1);
});

test("provider=null：与纯字面逐字节等价，embed 零调用，不触碰向量索引", async () => {
  const cards = [card("a", { triggers: ["咖啡"] }), card("b", { triggers: ["奶茶"] })];
  const args = {
    scopeId: SCOPE,
    userText: "给我讲讲手冲咖啡",
    sparks: cards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
  };
  const provider = fakeProvider();
  const outcome = await mergeSemanticRecall({ ...args, provider, vectorsFor: null });
  const literal = matchSparks(args);
  assert.deepEqual(outcome.match, literal, "merge result must equal pure literal match");
  assert.deepEqual(outcome.match.seeds.map((s) => s.id), ["a"]);
  assert.equal(outcome.semantic.enabled, false);
  assert.equal(outcome.semantic.used, false);
  assert.equal(provider.calls.length, 0, "provider must not be consulted");

  // vectorsFor 有、provider 无：同样不碰索引（enabled=false 由 provider 决定）
  const outcome2 = await mergeSemanticRecall({
    ...args, provider: null, vectorsFor: vectorIndex(new Map([["b", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }]])),
  });
  assert.deepEqual(outcome2.match, literal);
});

test("向量补位：字面种子在前、向量按 cos 降序补足剩余槽位", async () => {
  // a 命中字面 trigger；b/c 无 trigger 但向量相似（b 更近）；d 相似度低于阈值。
  const cards = [
    card("a", { triggers: ["咖啡"] }),
    card("b"),
    card("c"),
    card("d"),
  ];
  const index = new Map([
    ["b", { revision: 1, vec: Float32Array.from([0.99, 0.1, 0, 0]) }],  // cos≈0.995
    ["c", { revision: 1, vec: Float32Array.from([0.7, 0.7, 0, 0]) }],   // cos≈0.707
    ["d", { revision: 1, vec: Float32Array.from([0.3, 0.9, 0, 0]) }],   // cos≈0.316 < 0.45
  ]);
  const outcome = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "来杯手冲咖啡",
    sparks: cards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(index),
  });
  assert.deepEqual(outcome.match.seeds.map((s) => s.id), ["a", "b", "c"], "literal first, then vector by cosine desc");
  assert.equal(outcome.semantic.used, true);
  assert.equal(outcome.semantic.candidates, 2, "d 在阈值之下不进入候选");
  assert.equal(outcome.semantic.error, null);
});

test("闸门一（seen 冷却）：向量相似的已冷却卡绝不入种子", async () => {
  const cards = [card("a", { triggers: ["咖啡"] }), card("b"), card("c")];
  const index = new Map([
    ["b", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }],
    ["c", { revision: 1, vec: Float32Array.from([0.95, 0.3, 0, 0]) }],
  ]);
  const outcome = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "来杯手冲咖啡",
    sparks: cards,
    seenKeys: [seenKey("b", 1)], // b 已冷却（同 revision）
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(index),
  });
  const ids = outcome.match.seeds.map((s) => s.id);
  assert.ok(!ids.includes("b"), "seen card must stay cooled off despite high cosine");
  assert.deepEqual(ids, ["a", "c"]);
  // revision 变了 = 新内容，可再次补位（seen 键含 revision 的既有语义）
  const fresh = card("b", { revision: 2 });
  const outcome2 = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "来杯手冲咖啡",
    sparks: [card("a", { triggers: ["咖啡"] }), fresh],
    seenKeys: [seenKey("b", 1)],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(new Map([["b", { revision: 2, vec: Float32Array.from([1, 0, 0, 0]) }]])),
  });
  assert.ok(outcome2.match.seeds.some((s) => s.id === "b"), "revision-bumped card may re-enter");
});

test("闸门三（maxSeeds 3）：字面占 1 时向量最多补 2，总数恒 ≤3", async () => {
  const cards = [
    card("lit", { triggers: ["咖啡"] }),
    ...["v1", "v2", "v3", "v4"].map((id) => card(id)),
  ];
  const index = new Map(
    ["v1", "v2", "v3", "v4"].map((id, i) => [id, { revision: 1, vec: Float32Array.from([1 - i * 0.05, i * 0.05, 0, 0]) }]),
  );
  const outcome = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "咖啡",
    sparks: cards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(index),
  });
  assert.equal(outcome.match.seeds.length, 3, "hard cap 3");
  assert.equal(outcome.match.seeds[0].id, "lit");
  assert.deepEqual(outcome.match.seeds.slice(1).map((s) => s.id), ["v1", "v2"], "cosine desc fills remaining slots only");

  // 字面已满 3 → 无位可补，连 embed 都不发生
  const fullCards = [
    card("l1", { triggers: ["咖啡"] }),
    card("l2", { triggers: ["手冲"] }),
    card("l3", { triggers: ["磨豆"] }),
    card("v1"),
  ];
  const provider = fakeProvider();
  const outcome2 = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "咖啡 手冲 磨豆",
    sparks: fullCards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider,
    vectorsFor: vectorIndex(new Map([["v1", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }]])),
  });
  assert.equal(outcome2.match.seeds.length, 3);
  assert.deepEqual(outcome2.match.seeds.map((s) => s.id), ["l1", "l2", "l3"]);
  assert.equal(provider.calls.length, 0, "slots full → embed must not even run");
});

test("闸门四（maxRelated 2）+ 字面优先：向量种子的扩散只填剩余名额", async () => {
  // 字面种子 a 通过 link 扩散出 r1；向量种子 b 通过 link 扩散出 r1（去重）与 r2。
  const cards = [
    card("a", { triggers: ["咖啡"], links: [{ target: "r1", rel: "related" }] }),
    card("b", { links: [{ target: "r1", rel: "related" }, { target: "r2", rel: "related" }] }),
    card("r1"),
    card("r2"),
  ];
  const index = new Map([["b", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }]]);
  const outcome = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "咖啡",
    sparks: cards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(index),
  });
  assert.deepEqual(outcome.match.seeds.map((s) => s.id), ["a", "b"]);
  assert.deepEqual(outcome.match.related.map((r) => r.id), ["r1", "r2"]);
  assert.equal(outcome.match.related.length, 2);

  // 字面 related 已占满 2 → 向量种子的扩散不加入（字面优先，总量 ≤2）
  const cardsFull = [
    card("a", { triggers: ["咖啡"], links: [{ target: "r1", rel: "related" }] }),
    card("a2", { triggers: ["手冲"], links: [{ target: "r2", rel: "related" }] }),
    card("b", { links: [{ target: "r3", rel: "related" }] }),
    card("r1"), card("r2"), card("r3"),
  ];
  const outcome2 = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "咖啡 手冲",
    sparks: cardsFull,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(new Map([["b", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }]])),
  });
  assert.equal(outcome2.match.related.length, 2);
  assert.deepEqual(outcome2.match.related.map((r) => r.id), ["r1", "r2"]);
});

test("闸门二（泛化实体排除）：>5 张卡共享的实体不参与向量种子的扩散", async () => {
  // 向量种子 v 通过实体「工作」扩散；该实体被 7 张卡共享 → 泛化排除。
  const generalized = ["g1", "g2", "g3", "g4", "g5", "g6", "g7"].map((id) => card(id, { entities: ["工作"] }));
  const cards = [
    card("a", { triggers: ["咖啡"] }),
    card("v", { entities: ["工作"] }),
    ...generalized,
  ];
  const index = new Map([["v", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }]]);
  const outcome = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "咖啡",
    sparks: cards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(index),
  });
  assert.deepEqual(outcome.match.seeds.map((s) => s.id), ["a", "v"]);
  assert.equal(outcome.match.related.length, 0, "generalized entity must not expand");

  // 对照组：实体只被 2 张卡共享（含 v）→ 正常扩散
  const rare = [card("r1", { entities: ["小众"] })];
  const outcome2 = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "咖啡",
    sparks: [card("a", { triggers: ["咖啡"] }), card("v", { entities: ["小众"] }), ...rare],
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(new Map([["v", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }]])),
  });
  assert.deepEqual(outcome2.match.related.map((r) => r.id), ["r1"], "rare entity expands normally");
});

test("provider 不可用（embed 抛错）：与纯字面 deepEqual，错误进诊断不外溢", async () => {
  const cards = [card("a", { triggers: ["咖啡"] })];
  const args = {
    scopeId: SCOPE,
    userText: "咖啡",
    sparks: cards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
  };
  const brokenProvider = {
    kind: "local",
    dims: 4,
    embed: async () => {
      const error = new Error("本地 embedding 运行时加载失败");
      error.code = "SEMANTIC_UNAVAILABLE";
      throw error;
    },
  };
  const outcome = await mergeSemanticRecall({ ...args, provider: brokenProvider, vectorsFor: vectorIndex(new Map()) });
  assert.deepEqual(outcome.match, matchSparks(args));
  assert.equal(outcome.semantic.error, "本地 embedding 运行时加载失败");
  assert.equal(outcome.semantic.used, false);
});

test("过期/缺失向量不补位；索引与卡片维度不符跳过不抛", async () => {
  const cards = [card("a", { triggers: ["咖啡"] }), card("b", { revision: 2 }), card("c", { revision: 3 })];
  const index = new Map([
    ["b", { revision: 1, vec: Float32Array.from([1, 0, 0, 0]) }],  // 卡片已到 rev2 → 过期
    ["c", { revision: 3, vec: Float32Array.from([1, 0, 0]) }],     // 3 维 ≠ 查询 4 维 → 跳过
  ]);
  const outcome = await mergeSemanticRecall({
    scopeId: SCOPE,
    userText: "咖啡",
    sparks: cards,
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
    provider: fakeProvider(),
    vectorsFor: vectorIndex(index),
  });
  assert.deepEqual(outcome.match.seeds.map((s) => s.id), ["a"]);
  assert.equal(outcome.semantic.used, false);
  assert.equal(outcome.semantic.candidates, 0);
});

test("阈值常量 = 0.45（实测校准值，见源码注释；防止无意漂移）", () => {
  assert.equal(SEMANTIC_SIMILARITY_THRESHOLD, 0.45);
});

// ---------------------------------------------------------------------------
// 0.5-4D（评审 R12）：诊断块新增 topScore/scored/cooledIds 后，四条早退路径的
// diag 键集必须完全一致（8 键恒在），既有 enabled/used/threshold/candidates/error
// 行为不变——面板与投递诊断账本按此形状消费。
// ---------------------------------------------------------------------------

test("诊断块键集在四条早退路径完全一致（disabled/空文本/embed 抛错/ranked 空），既有字段行为不变", async () => {
  const baseArgs = {
    scopeId: SCOPE,
    userText: "聊聊今天的天气",
    sparks: [card("a", { triggers: ["洋葱"] }), card("b", { triggers: ["奶茶"] })],
    seenKeys: [],
    sessionId: SESSION,
    contextEpoch: EPOCH,
    maxSeeds: 3,
    maxRelated: 2,
  };
  // 评审 R10 同款口径：形状钉死字面值，不引用实现常量拼断言。
  const expectedKeys = ["candidates", "cooledIds", "enabled", "error", "scored", "threshold", "topScore", "used"];

  // ① provider=null（语义关闭）
  const disabled = await mergeSemanticRecall({ ...baseArgs, provider: null, vectorsFor: null });
  assert.deepEqual(Object.keys(disabled.semantic).sort(), expectedKeys);
  assert.equal(disabled.semantic.enabled, false);
  assert.equal(disabled.semantic.topScore, null);
  assert.deepEqual(disabled.semantic.scored, {});
  assert.deepEqual(disabled.semantic.cooledIds, []);

  // ② 无正文（userText 空串）→ 字面直通早退（连 embed 都不做）
  const emptyText = await mergeSemanticRecall({
    ...baseArgs, userText: "", provider: fakeProvider([1, 0, 0, 0]), vectorsFor: vectorIndex(new Map()),
  });
  assert.deepEqual(Object.keys(emptyText.semantic).sort(), expectedKeys);
  assert.equal(emptyText.semantic.topScore, null);
  assert.deepEqual(emptyText.semantic.scored, {});
  assert.deepEqual(emptyText.semantic.cooledIds, []);

  // ③ embed 抛错（provider 不可用）→ 错误进诊断，键集不变、分数证据恒空
  const throwing = {
    kind: "local", dims: 4,
    async embed() { throw new Error("本地 embedding 运行时加载失败"); },
  };
  const errored = await mergeSemanticRecall({
    ...baseArgs, provider: throwing, vectorsFor: vectorIndex(new Map()),
  });
  assert.deepEqual(Object.keys(errored.semantic).sort(), expectedKeys);
  assert.equal(errored.semantic.error, "本地 embedding 运行时加载失败");
  assert.equal(errored.semantic.topScore, null);
  assert.deepEqual(errored.semantic.scored, {});

  // ④ ranked 为空（向量都在阈值之下）→ scored 有逐卡分数、topScore = 最高余弦
  const ortho = Float32Array.from([0, 1, 0, 0]); // 与 query [1,0,0,0] 正交 → cos = 0
  const vectors = vectorIndex(new Map([
    ["a", { revision: 1, vec: ortho }],
    ["b", { revision: 1, vec: ortho }],
  ]));
  const emptyRanked = await mergeSemanticRecall({
    ...baseArgs, provider: fakeProvider([1, 0, 0, 0]), vectorsFor: vectors,
  });
  assert.deepEqual(Object.keys(emptyRanked.semantic).sort(), expectedKeys);
  assert.equal(emptyRanked.semantic.candidates, 0);
  assert.equal(emptyRanked.semantic.topScore, 0, "越没越线都如实记最高余弦");
  assert.deepEqual(Object.keys(emptyRanked.semantic.scored).sort(), ["a", "b"]);
  // 既有字段行为不变
  assert.equal(emptyRanked.semantic.enabled, true);
  assert.equal(emptyRanked.semantic.used, false);
  assert.equal(emptyRanked.semantic.threshold, SEMANTIC_SIMILARITY_THRESHOLD);
  assert.equal(emptyRanked.semantic.error, null);
});

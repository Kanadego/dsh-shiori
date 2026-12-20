import test from "node:test";
import assert from "node:assert/strict";
import { proposeGroups } from "../../src/organize/onboarding.mjs";
import { reviewDirectory, semanticGroupIdeas } from "../../src/organize/suggestions.mjs";
import { normalizeTemperatureParams } from "../../src/forgetting/params.mjs";
import { buildIndexProjection } from "../../src/core/index-projection.mjs";

const now = "2026-12-17T00:00:00.000Z", updated = "2026-07-01T00:00:00.000Z";
const row = (key, title, summary = "规则", patch = {}) => ({
  key, title, summary, group: [], scopeId: "amber", updated, revision: "v1", body: "", ...patch,
});
const group = (key, title) => ({ key, title, summary: "操作规则", indexMode: "folded", order: 10 });
function run(topics, groups = [], opts = {}) {
  const data = { activeScopeId: "amber", coreText: "", topics, groups,
    topicRevisions: Object.fromEntries(topics.map(t => [t.key, t.title])) };
  return reviewDirectory({ ...data, projection: buildIndexProjection(data) },
    { now, params: normalizeTemperatureParams({}), soft: 1000, ...opts }).items;
}
const seven = [
  row("role-worker-hb", "工作流执行者规则", "工作台任务领取"),
  row("hb-test-playbook", "工作流测试手册", "工作台测试与验收"),
  row("role-reviewer-hb", "工作流审阅者规则", "工作台交接"),
  row("workbench-collab", "工作台协作规范"),
  row("workbench-tester-amber", "工作台测试规范"),
  row("dsh-ccg-subagent", "DSH 子代理协作"),
  row("dsh-heartbeat-v2", "DSH 心跳机制"),
];
const groupsOf = list => list.filter(i => i.kind === "create" || i.kind === "move");

test("七篇按共同短语生成两组，保留大小写，乱序不改变结果，目录实算", () => {
  const items = groupsOf(run(seven));
  assert.deepEqual(items, groupsOf(run([...seven].reverse())));
  assert.deepEqual(items.map(x => x.title), ["工作台", "DSH"]);
  assert.deepEqual(items[0].keys, seven.slice(0, 5).map(x => x.key).sort());
  assert.ok(items[0].stats.delta < 0);
  assert.match(items[0].caution, /足够记录/);
});
test("没有强制组数、弱缩写、无关项或传递闭包，保留多语言项目名", () => {
  const weak = [row("hb-test", "HB 测试"), row("role-hb", "HB 配置"), row("a", "猫"), row("b", "云")];
  assert.deepEqual(run(weak), []);
  const chain = [row("a", "OrionDocs"), row("b", "Orion Luna"), row("c", "Luna 配置")];
  assert.equal(groupsOf(run(chain)).length, 1);
  assert.equal(groupsOf(run(chain))[0].keys.length, 2);
  const projects = Array.from({ length: 8 }, (_, i) => [
    row("a" + i, "Nebula" + i + " 开发"), row("b" + i, "Nebula" + i + " 测试"),
  ]).flat();
  assert.equal(groupsOf(run(projects)).length, 8);
});
test("修复截短，增量优先复用已有组，同名近证据需确认，锁定置顶跨卡与归档保护", () => {
  const members = seven.slice(3, 5).map(t => ({ ...t, group: ["wb"] }));
  const existing = group("wb", "工作台");
  const topics = [...members, seven[0], ...[{ pinned: true }, { groupLocked: true },
    { scopeId: "other" }, { archivedAt: updated }, { indexVisibility: "direct" }]
    .map((patch, i) => row("p" + i, "工作台 " + i, "说明", patch))];
  assert.ok(run(members, [group("wb", "作台")]).some(i => i.kind === "rename" && i.title === "工作台"));
  const [idea] = groupsOf(run(topics, [existing]));
  assert.equal(idea.target, "wb");
  assert.deepEqual(idea.keys, [seven[0].key]);
  assert.equal(groupsOf(run(topics, [existing], { recheck: true }))[0].keys.length, 1);
  const ambiguous = run([row("a", "Orion Luna")], [group("o", "Orion"), group("l", "Luna")]);
  assert.equal(ambiguous[0].kind, "choose");
  assert.equal(ambiguous[0].alternatives.length, 2);
});
test("保留人工归属，显式复查才允许改组，旧组有其他已确认成员时可据此匹配", () => {
  const topics = [{ ...seven[0], group: ["old"] }];
  const groups = [group("old", "其他"), group("new", "工作台")];
  assert.deepEqual(run(topics, groups), []);
  assert.equal(run(topics, groups, { recheck: true })[0].target, "new");
  const refs = seven.slice(3, 5).map(t => ({ ...t, group: ["old"] }));
  assert.equal(run([...refs, row("new", "工作台部署")], [groups[0]])[0].target, "old");
});
test("按卡统计近 30 天真实读取，不计搜索与过期事件，建议恢复高频入口", () => {
  const t = { ...seven[0], group: ["wb"] };
  const read = { scopeId: "amber", kind: "read", topicKey: t.key, at: now };
  const events = [read, read, { ...read, scopeId: "other" }, { ...read, at: updated }, { ...read, kind: "search_hit" }];
  const check = () => run([t], [group("wb", "工作台")], { events });
  assert.deepEqual(check(), []);
  events.push(read, { at: now, scopeId: "amber", kind: "group_list", groupKey: "wb" });
  const [direct] = check();
  assert.equal(direct.kind, "direct");
  assert.equal(direct.usage[0].reads, 3);
  assert.equal(direct.groupReads, 1);
  assert.equal(direct.stats.delta, buildIndexProjection({ coreText: "", topics: [t], groups: [] }).text.length -
    buildIndexProjection({ coreText: "", topics: [t], groups: [group("wb", "工作台")] }).text.length);
});
test("同卡同窗口按采样扣除已有查组的边际开销，不把直读另算一次查组", () => {
  const topics = [seven[0], { ...seven[3], group: ["wb"] }];
  const events = [
    { at: updated, scopeId: "amber", kind: "updated", topicKey: topics[0].key },
    { at: now, scopeId: "amber", kind: "group_list", groupKey: "wb" },
    { at: now, scopeId: "other", kind: "group_list", groupKey: "wb" },
    { at: now, scopeId: "amber", kind: "read", topicKey: topics[0].key },
  ];
  const [item] = run(topics, [group("wb", "工作台")], { events, samples: [{ at: now }, { at: now }, { at: updated }] });
  assert.equal(item.sampled, 2);
  assert.equal(item.groupReads, 1);
  assert.ok(item.stats.extraChars > 0);
  assert.equal(item.net, -item.stats.delta * 2 - item.stats.extraChars);
});

test("旧向导对照：按整组成员完全一致计正确篇数，命名按匹配组单列", t => {
  const titles = names => names.map((name, i) => row("t" + i, name, ""));
  const suites = [
    [seven, [["工作台", 0, 1, 2, 3, 4], ["DSH", 5, 6]]],
    [titles(["工作台协作", "工作台测试", "DSH 调用", "DSH 心跳", "网络"]), [["工作台", 0, 1], ["DSH", 2, 3]]],
    [titles(["OrionDocs", "Orion 配置", "Orion 测试", "Orion 指南", "Orion 开发"]), [["Orion", 0, 1, 2, 3, 4]]],
    [titles(["猫", "茶", "HB 测试", "HB 开发", "海边"]), []],
    [titles(["星河部署", "星河维护", "Luna 手册", "Luna 开发", "明信片"]), [["星河", 0, 1], ["Luna", 2, 3]]],
    [titles(["Orion 交付", "Luna 部署", "Orion Luna", "API 网关", "API 测试"]), [],
      [group("o", "Orion"), group("l", "Luna")]],
  ];
  function score(modern) {
    const result = { total: 0, correct: 0, wrong: 0, missing: 0, unsure: 0, independent: 0, badName: 0 };
    for (const [topics, expected, groups = []] of suites) {
      const items = modern ? run(topics, groups) : proposeGroups(topics).map(g => ({ ...g, keys: g.members }));
      for (const [i, topic] of topics.entries()) {
        result.total++;
        const target = expected.find(([, ...ids]) => ids.includes(i));
        const item = items.find(g => g.keys.includes(topic.key));
        if (item?.kind === "choose") result.unsure++;
        else if (!item) result[target || (groups.length && i < 2) ? "missing" : "independent"]++;
        else if (target && item.keys.length === target.length - 1 && target.slice(1).every(j => item.keys.includes(topics[j].key))) {
          result.correct++;
          if (i === target[1] && item.title !== target[0]) result.badName++;
        } else if (groups.length && i < 2 && item.target === groups[i].key) result.correct++;
        else result.wrong++;
      }
    }
    return result;
  }
  const legacy = score(false), modern = score(true);
  t.diagnostic(JSON.stringify({ legacy, modern }));
  assert.equal(modern.wrong, 0);
  assert.equal(modern.unsure, 1);
  assert.equal(modern.badName, 0);
  assert.equal(modern.missing, 0);
  assert.ok(modern.correct > legacy.correct);
});

test("简介精简与疑似重复只列建议，长期未用要求统计充分且通过温度保护", () => {
  const t = row("note", "整理规范", "规则".repeat(25), { retention: "historical" });
  const topics = [t, row("similar", t.title)];
  const items = run(topics);
  assert.ok(items.some(x => x.kind === "duplicate"));
  assert.ok(items.some(x => x.kind === "shorten"));
  assert.ok(!items.some(x => x.kind === "cold"));
  const events = [{ at: updated, scopeId: "amber", kind: "updated", topicKey: t.key }];
  assert.deepEqual(run(topics, [], { events }).filter(x => x.kind === "cold").map(x => x.keys), [["note"]]);
});

test("A15 全部常用时可零建议，混合频率只建议收纳低频专题", () => {
  const frequent = rows => rows.flatMap(t => [0, 1, 2].map(day => ({
    scopeId: "amber", kind: "read", topicKey: t.key,
    at: new Date(Date.parse(now) - day * 86400000).toISOString(),
  })));
  assert.deepEqual(run(seven, [], { events: frequent(seven), soft: 1 }), []);
  const events = frequent(seven.slice(0, 3));
  const rest = seven.slice(3, 5).map(t => t.key).sort();
  for (const groups of [[], [group("wb", "工作台")]]) {
    const [idea] = groupsOf(run(seven.slice(0, 5), groups, { events }));
    assert.equal(idea.kind, groups.length ? "move" : "create");
    assert.deepEqual(idea.keys, rest);
  }
});

test("语义仅补充独立低频项，跳过弱证据、近似并列和文字已覆盖的专题",async()=>{
  const groups=[group("a","财务"),group("b","菜谱")];
  const topics=["ok","tie","weak","rule","hot","other","archive","lock","pin","direct","member"].map((key,i)=>
    row(key,key,"",[{},{},{},{},{},{scopeId:"other"},{archivedAt:updated},{groupLocked:true},{pinned:true},{indexVisibility:"direct"},{group:["a"]}][i]));
  const snapshot={groups,topics,activeScopeId:"amber"};
  const review={items:[{kind:"move",keys:["rule"],ignored:true}]};
  const events=Array(3).fill({scopeId:"amber",kind:"read",topicKey:"hot",at:now});
  const vectors={"财务。操作规则":[1,0],"菜谱。操作规则":[0,1],ok:[1,0],tie:[1,1],weak:[-1,0]};
  const result=await semanticGroupIdeas(snapshot,review,{events,now},async text=>{
    assert.ok(Object.hasOwn(vectors,text),text);return Float32Array.from(vectors[text]);
  });
  assert.deepEqual(result.ideas.map(i=>[i.target,i.keys]),[["a",["ok"]]]);
  assert.equal(topics[0].group.length,0);
});

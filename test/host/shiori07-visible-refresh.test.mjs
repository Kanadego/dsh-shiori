// Shiori 0.7-04 · T18 最终可见文本刷新判定、同轮冻结摘要恒定、候选隔离与仅 Antigravity 端冲突场景
// 全部使用合成数据与内存对象，不触真实库、不联网。

import { test } from "node:test";
import assert from "node:assert/strict";

import { createHostBridge, SECTION_CORE, SECTION_PERSONA } from "../../src/host/index.mjs";
import { createAntigravityAdapter } from "../../src/host/antigravity-adapter.mjs";
import { createTurnSnapshotStore } from "../../src/host/turn-snapshot.mjs";
import {
  VISIBLE_SECTION_KEYS,
  assertNoCandidateInPrompt,
  canonicalizeVisibleProjection,
  collectCandidateForbiddenTexts,
  createVisibleRefreshTracker,
  digestVisibleProjection,
  evaluateVisibleRefresh,
  findCandidateLeaks,
  projectResidentPrompt,
} from "../../src/host/visible-refresh.mjs";
import { mergeThreeWay, resolveConflict } from "../../src/core/conflict-merge.mjs";
import { buildIndexProjection } from "../../src/core/index-projection.mjs";
import { ACTIVE_CONFIG, createFakeHost, createFakeService } from "./helpers.mjs";

const HEX64 = /^[0-9a-f]{64}$/;

function makeTopic(key, over = {}) {
  return {
    key,
    title: key,
    summary: `${key}摘要`,
    scopeId: "amber",
    revision: "r1",
    updated: "2026-12-23",
    body: `${key} 正文`,
    ...over,
  };
}

function makeState(over = {}) {
  return {
    persona: "# 示例人设\n你是示例。",
    coreText: "## 铁律\n不要删用户的文件。",
    activeScopeId: "amber",
    groups: [
      { key: "g-fold", title: "折叠组", summary: "折叠组摘要", order: 1, indexMode: "folded" },
    ],
    topics: [
      makeTopic("t-visible", { summary: "显性摘要一", body: "显性正文一" }),
      makeTopic("t-fold-a", { summary: "折叠摘要A", title: "折叠标题A", body: "隐藏正文A", group: ["g-fold"] }),
      makeTopic("t-fold-b", { summary: "折叠摘要B", title: "折叠标题B", body: "隐藏正文B", group: ["g-fold"] }),
    ],
    ...over,
  };
}

function projectionOf(state) {
  return buildIndexProjection({
    coreText: state.coreText,
    topics: state.topics,
    groups: state.groups,
    activeScopeId: state.activeScopeId,
  });
}

function visibleProjection(state) {
  const view = projectionOf(state);
  return { persona: state.persona, core: view.text, indexText: view.indexText };
}

test("最终可见摘要规范化：sha256 稳定，输入分解方式不影响结果，section 边界无歧义", () => {
  const state = makeState();
  const view = projectionOf(state);
  const structured = {
    personaText: state.persona,
    coreText: state.coreText,
    topics: state.topics,
    groups: state.groups,
    activeScopeId: state.activeScopeId,
  };
  const dStructured = digestVisibleProjection(structured);
  const dDirect = digestVisibleProjection({ persona: state.persona, core: view.text });
  const dReadable = digestVisibleProjection({
    readableEntries: [
      [SECTION_PERSONA, state.persona],
      [SECTION_CORE, view.text],
      ["spark:ignored", "非 L0/L1 不参与常驻摘要"],
    ],
  });
  const dAgain = digestVisibleProjection({ persona: state.persona, core: view.text });
  assert.match(dStructured, HEX64);
  assert.equal(dStructured, dDirect);
  assert.equal(dDirect, dReadable);
  assert.equal(dDirect, dAgain);
  // { text } 视作最终 core 文本
  assert.equal(digestVisibleProjection({ persona: state.persona, core: { text: view.text } }), dDirect);
  // 手工正文 + 目录文本按 renderL1 拼接规则得到相同最终文本
  assert.equal(
    digestVisibleProjection({ persona: state.persona, coreText: state.coreText, indexText: view.indexText }),
    dDirect,
  );
  // 最终可见文本实际不同则摘要不同
  assert.notEqual(digestVisibleProjection({ persona: state.persona, core: `${view.text}\n额外` }), dDirect);
  // canonicalize 不修改输入且返回冻结对象
  const canonical = canonicalizeVisibleProjection({ persona: "p", core: "c" });
  assert.deepEqual(canonical, { persona: "p", core: "c" });
  assert.equal(Object.isFrozen(canonical), true);
  assert.equal(Object.keys(canonical).length, 2);
  assert.equal(Object.isFrozen(VISIBLE_SECTION_KEYS), true);
});

test("evaluateVisibleRefresh：仅最终可见文本实际变化才 shouldRefresh，并指出变化 section", () => {
  const base = makeState();
  const prev = visibleProjection(base);

  // 1) 普通 Topic 正文变化：不改变索引/最终可见文本 → false
  const bodyOnly = { ...base, topics: base.topics.map((t) => (t.key === "t-visible" ? { ...t, body: "显性正文一（大幅改写但仍在正文）" } : t)) };
  const bodyView = visibleProjection(bodyOnly);
  assert.equal(bodyView.core, prev.core, "正文不参与 L1 目录渲染");
  const bodyVerdict = evaluateVisibleRefresh(prev, bodyView);
  assert.equal(bodyVerdict.shouldRefresh, false);
  assert.equal(bodyVerdict.reason, "visible-text-unchanged");
  assert.deepEqual(bodyVerdict.changedSections, []);
  assert.equal(bodyVerdict.prevDigest, bodyVerdict.nextDigest);

  // 2) 折叠组内隐藏成员的正文/标题/摘要变化：折叠视图不展示隐藏成员行 → false
  const hiddenChanged = {
    ...base,
    topics: base.topics.map((t) => (t.key === "t-fold-a"
      ? { ...t, body: "隐藏正文A完全改写", title: "隐藏标题变了", summary: "隐藏摘要也变了" }
      : t)),
  };
  const hiddenView = visibleProjection(hiddenChanged);
  assert.equal(hiddenView.core, prev.core, "折叠组隐藏成员不进最终可见目录");
  const hiddenVerdict = evaluateVisibleRefresh(prev, hiddenView);
  assert.equal(hiddenVerdict.shouldRefresh, false);
  assert.deepEqual(hiddenVerdict.changedSections, []);

  // 3) 折叠组归档成员（不计入折叠行活跃成员数）：最终目录不变 → false
  const archivedMember = {
    ...base,
    topics: [...base.topics, makeTopic("t-fold-archived", { summary: "归档摘要", group: ["g-fold"], archivedAt: "2026-12-01" })],
  };
  // 归档成员计入归档冷钩子行（全局归档数从 0→1），确实改变最终目录文本 → true；
  // 用「已在折叠组内且归档」的成员核对：t-fold-b 归档后活跃成员数 2→1 会改折叠行。
  // 真正不变的是「折叠组隐藏成员仅改正文/标题/摘要」已在上条覆盖；此处核对归档钩子可见变化。
  const archivedView = visibleProjection(archivedMember);
  assert.notEqual(archivedView.core, prev.core);
  assert.equal(evaluateVisibleRefresh(prev, archivedView).shouldRefresh, true);
  assert.deepEqual(evaluateVisibleRefresh(prev, archivedView).changedSections, ["core"]);

  // 4) 索引描述（Topic summary）变化 → true，core section 变化
  const summaryChanged = { ...base, topics: base.topics.map((t) => (t.key === "t-visible" ? { ...t, summary: "显性摘要一改" } : t)) };
  const summaryVerdict = evaluateVisibleRefresh(prev, visibleProjection(summaryChanged));
  assert.equal(summaryVerdict.shouldRefresh, true);
  assert.equal(summaryVerdict.reason, "visible-text-changed");
  assert.deepEqual(summaryVerdict.changedSections, ["core"]);

  // 5) Topic 创建 → true
  const created = { ...base, topics: [...base.topics, makeTopic("t-created", { summary: "新建主题摘要" })] };
  assert.equal(evaluateVisibleRefresh(prev, visibleProjection(created)).shouldRefresh, true);

  // 6) 分组折叠切换：折叠 → 展开，隐藏成员进入可见目录 → true
  const expanded = { ...base, groups: base.groups.map((g) => ({ ...g, indexMode: "expanded" })) };
  const expandedView = visibleProjection(expanded);
  assert.notEqual(expandedView.core, prev.core);
  assert.ok(expandedView.core.includes("t-fold-a"));
  assert.equal(evaluateVisibleRefresh(prev, expandedView).shouldRefresh, true);

  // 7) 移出/移入可见分组：把显性主题移入折叠组隐藏 → 可见目录文本变化 → true
  const moved = { ...base, topics: base.topics.map((t) => (t.key === "t-visible" ? { ...t, group: ["g-fold"] } : t)) };
  const movedView = visibleProjection(moved);
  assert.notEqual(movedView.core, prev.core);
  assert.equal(evaluateVisibleRefresh(prev, movedView).shouldRefresh, true);

  // 8) 折叠组活跃成员数变化：当前 render.mjs 折叠行含「（N 名成员）」，最终可见文本变化 → true
  //    （判据是最终可见文本；若某视图不显示成员数/文本未变，则由摘要相等自然判 false）
  const memberAdded = { ...base, topics: [...base.topics, makeTopic("t-fold-c", { summary: "折叠摘要C", group: ["g-fold"] })] };
  const memberView = visibleProjection(memberAdded);
  assert.ok(memberView.core.includes("3 名成员"));
  assert.notEqual(memberView.core, prev.core);
  assert.equal(evaluateVisibleRefresh(prev, memberView).shouldRefresh, true);

  // 9) Core 正文变化 → core section 变；Persona 变化 → persona section 变
  const coreChanged = { ...base, coreText: "## 铁律\n不要删用户的文件。新增一条。" };
  const coreVerdict = evaluateVisibleRefresh(prev, visibleProjection(coreChanged));
  assert.equal(coreVerdict.shouldRefresh, true);
  assert.deepEqual(coreVerdict.changedSections, ["core"]);

  const personaChanged = { ...base, persona: "# 示例人设\n你是新的示例。" };
  const personVerdict = evaluateVisibleRefresh(prev, visibleProjection(personaChanged));
  assert.equal(personVerdict.shouldRefresh, true);
  assert.deepEqual(personVerdict.changedSections, ["persona"]);

  // 10) 也支持 { previous, next } 调用形态与 digest 基线
  assert.equal(evaluateVisibleRefresh({ previous: prev, next: hiddenView }).shouldRefresh, false);
  assert.equal(evaluateVisibleRefresh(bodyVerdict.nextDigest, summaryChanged ? visibleProjection(summaryChanged) : prev).shouldRefresh, true);

  // 11) 首建基线（无 prev）：shouldRefresh true
  const initial = evaluateVisibleRefresh(undefined, prev);
  assert.equal(initial.shouldRefresh, true);
  assert.equal(initial.reason, "initial-snapshot");
  assert.equal(initial.prevDigest, null);
});

test("createVisibleRefreshTracker：未变只累计 skippedNoopRefreshes，变化才提交基线并累计 actualRefreshes", () => {
  const base = makeState();
  const tracker = createVisibleRefreshTracker();

  const first = tracker.observe(visibleProjection(base));
  assert.equal(first.shouldRefresh, true);
  assert.equal(first.committed, true);
  assert.equal(first.prevDigest, null);
  assert.match(first.visibleDigest, HEX64);
  assert.equal(tracker.diagnostics().actualRefreshes, 1);
  assert.equal(tracker.diagnostics().skippedNoopRefreshes, 0);
  const digest0 = tracker.digest();

  // 普通正文变化 + 折叠隐藏成员变化 → 跳过
  const invisible = {
    ...base,
    topics: base.topics.map((t) => {
      if (t.key === "t-visible") return { ...t, body: "只改正文不改目录" };
      if (t.key === "t-fold-a") return { ...t, body: "隐藏正文改写", summary: "隐藏摘要改写" };
      return t;
    }),
  };
  const skipped = tracker.observe(visibleProjection(invisible));
  assert.equal(skipped.shouldRefresh, false);
  assert.equal(skipped.committed, false);
  assert.equal(skipped.nextDigest, digest0);
  assert.equal(tracker.digest(), digest0);
  assert.equal(tracker.diagnostics().actualRefreshes, 1);
  assert.equal(tracker.diagnostics().skippedNoopRefreshes, 1);

  // evaluate 只判定不提交
  const changed = { ...base, topics: base.topics.map((t) => (t.key === "t-visible" ? { ...t, summary: "显性摘要一改" } : t)) };
  const preview = tracker.evaluate(visibleProjection(changed));
  assert.equal(preview.shouldRefresh, true);
  assert.deepEqual(preview.changedSections, ["core"]);
  assert.equal(tracker.digest(), digest0, "evaluate 不得推进基线");
  assert.equal(tracker.diagnostics().actualRefreshes, 1);
  assert.equal(tracker.diagnostics().skippedNoopRefreshes, 1);

  // 真正变化才提交
  const committed = tracker.observe(visibleProjection(changed));
  assert.equal(committed.shouldRefresh, true);
  assert.equal(committed.committed, true);
  assert.notEqual(committed.nextDigest, digest0);
  assert.equal(tracker.digest(), committed.nextDigest);
  assert.equal(tracker.diagnostics().actualRefreshes, 2);
  assert.equal(tracker.diagnostics().skippedNoopRefreshes, 1);

  // 只新建的 tracker 携带 initial 时，相同初始文本的首次 observe 也应跳过
  const seeded = createVisibleRefreshTracker({ initial: visibleProjection(changed) });
  const repeat = seeded.observe(visibleProjection(changed));
  assert.equal(repeat.shouldRefresh, false);
  assert.equal(seeded.diagnostics().actualRefreshes, 0);
  assert.equal(seeded.diagnostics().skippedNoopRefreshes, 1);

  // reset 清空基线并清零计数
  tracker.reset();
  assert.equal(tracker.digest(), null);
  assert.deepEqual(tracker.diagnostics(), { visibleDigest: null, evaluations: 0, skippedNoopRefreshes: 0, actualRefreshes: 0 });
});

test("turn-snapshot：同轮往返摘要恒定；跨轮最终可见文本未变只计 skippedNoopRefreshes，变化才 actualRefreshes", async () => {
  const store = createTurnSnapshotStore();
  const state = makeState();
  let computeCalls = 0;
  const candidateStore = [];

  const viewOf = () => ({
    readableEntries: [
      [SECTION_PERSONA, state.persona],
      [SECTION_CORE, projectionOf(state).text],
    ],
    indexStatus: "current",
  });
  const digestNow = () => digestVisibleProjection(viewOf());

  store.onSessionEvent({ type: "turn/start", sessionId: "s-turn", storeId: "store-a", turn: 1 });
  const e1 = store.resolveTurnEvidence({ sessionId: "s-turn", storeId: "store-a", context: { turn: 1 } });
  const first = await store.getOrFreezePromptView({
    sessionId: "s-turn", storeId: "store-a", turnEvidence: e1, scopeId: "amber", authEpoch: 1,
    compute: async () => { computeCalls += 1; return viewOf(); },
  });
  assert.equal(first.hit, false);
  assert.equal(first.frozen, true);
  assert.equal(first.visibleDigest, digestNow());
  assert.equal(computeCalls, 1);
  let diag = store.diagnostics();
  assert.equal(diag.visibleDigest, first.visibleDigest);
  assert.equal(diag.actualRefreshes, 1);
  assert.equal(diag.skippedNoopRefreshes, 0);

  // 同轮多次工具往返：磁盘普通 Topic 正文改写（不改目录）+ 新增冲突候选
  state.topics = state.topics.map((t) => (t.key === "t-visible" ? { ...t, body: "轮内工具改写的正文" } : t));
  candidateStore.push({ candidateId: "cand-1", body: "候选正文", summary: "候选摘要", hint: "请裁决候选" });
  // 即使 compute 被误调用，它返回的最终可见文本也相同；正常必须命中冻结缓存不重算
  const second = await store.getOrFreezePromptView({
    sessionId: "s-turn", storeId: "store-a", turnEvidence: e1, scopeId: "amber", authEpoch: 1,
    compute: async () => { computeCalls += 1; return viewOf(); },
  });
  assert.equal(second.hit, true);
  assert.equal(second.frozen, true);
  assert.equal(second.visibleDigest, first.visibleDigest);
  assert.equal(second.view.readableEntries[1][1], first.view.readableEntries[1][1]);
  assert.equal(computeCalls, 1, "同轮命中冻结视图不得重算/重建");
  assert.equal(digestNow(), first.visibleDigest, "轮内磁盘更新与候选不改变最终可见摘要");

  // 跨轮：最终可见文本仍未变（只改了正文/标题隐藏成员/新增候选）→ 新轮要计算但摘要不变，只计跳过
  store.onSessionEvent({ type: "turn/start", sessionId: "s-turn", storeId: "store-a", turn: 2 });
  const e2 = store.resolveTurnEvidence({ sessionId: "s-turn", storeId: "store-a", context: { turn: 2 } });
  state.topics = state.topics.map((t) => (t.key === "t-fold-a" ? { ...t, body: "跨轮隐藏正文改写", summary: "跨轮隐藏摘要改写" } : t));
  const third = await store.getOrFreezePromptView({
    sessionId: "s-turn", storeId: "store-a", turnEvidence: e2, scopeId: "amber", authEpoch: 1,
    compute: async () => { computeCalls += 1; return viewOf(); },
  });
  assert.equal(third.hit, false);
  assert.equal(third.frozen, true);
  assert.equal(third.visibleDigest, first.visibleDigest);
  assert.equal(computeCalls, 2);
  diag = store.diagnostics();
  assert.equal(diag.skippedNoopRefreshes, 1);
  assert.equal(diag.actualRefreshes, 1);
  assert.equal(diag.visibleDigest, first.visibleDigest);
  assert.doesNotMatch(JSON.stringify(third.view), /候选摘要|请裁决候选/);

  // 跨轮且最终可见文本实际变化（索引描述变化）→ actualRefreshes
  store.onSessionEvent({ type: "turn/start", sessionId: "s-turn", storeId: "store-a", turn: 3 });
  const e3 = store.resolveTurnEvidence({ sessionId: "s-turn", storeId: "store-a", context: { turn: 3 } });
  state.topics = state.topics.map((t) => (t.key === "t-visible" ? { ...t, summary: "显性摘要一改" } : t));
  const fourth = await store.getOrFreezePromptView({
    sessionId: "s-turn", storeId: "store-a", turnEvidence: e3, scopeId: "amber", authEpoch: 1,
    compute: async () => { computeCalls += 1; return viewOf(); },
  });
  assert.equal(fourth.hit, false);
  assert.notEqual(fourth.visibleDigest, first.visibleDigest);
  diag = store.diagnostics();
  assert.equal(diag.skippedNoopRefreshes, 1);
  assert.equal(diag.actualRefreshes, 2);
  assert.equal(diag.visibleDigest, fourth.visibleDigest);

  // 撤权清空冻结与摘要基线：同文本重算计为 actualRefresh（撤权优先于冻结）
  assert.equal(store.invalidateSession({ sessionId: "s-turn", storeId: "store-a" }), true);
  assert.equal(store.diagnostics().visibleDigest, null, "撤权同步清全局可见摘要");
  const afterRevoke = await store.getOrFreezePromptView({
    sessionId: "s-turn", storeId: "store-a", turnEvidence: e3, scopeId: "amber", authEpoch: 1,
    compute: async () => { computeCalls += 1; return viewOf(); },
  });
  assert.equal(afterRevoke.hit, false);
  assert.equal(afterRevoke.frozen, true);
  assert.equal(afterRevoke.visibleDigest, fourth.visibleDigest);
  assert.equal(store.diagnostics().actualRefreshes, 3);
  assert.equal(store.diagnostics().skippedNoopRefreshes, 1);
});

test("host bridge refresh()：同步快照按最终可见文本跳过无意义重建并记 refreshSkipped", async () => {
  const host = createFakeHost({ asyncSectionText: false });
  const service = createFakeService({
    personaText: "# 示例 v1",
    coreText: "## 铁律\n规则 v1。",
    topics: [
      { key: "topic-a", title: "A", summary: "第一摘要", body: "第一正文" },
      { key: "topic-b", title: "B", summary: "第二摘要", body: "第二正文" },
    ],
  });
  const bridge = createHostBridge({ host, service, mode: "active", config: ACTIVE_CONFIG });
  await bridge.start();
  const d0 = bridge.diagnostics();
  assert.match(d0.visibleDigest, HEX64);
  assert.equal(d0.actualRefreshes, 1);
  assert.equal(d0.refreshSkipped, 0);
  assert.equal(d0.skippedNoopRefreshes, 0);
  const core0 = await host.renderSection(SECTION_CORE);
  const persona0 = await host.renderSection(SECTION_PERSONA);

  // 1) 普通 Topic 正文变化：readCoreView 最终文本不变 → refresh() 返回 true（已确认投影状态）但跳过重建
  service.state.topics.get("topic-a").body = "第一正文大幅改写，不参与目录。";
  assert.equal(await bridge.refresh(), true);
  let d = bridge.diagnostics();
  assert.equal(d.refreshSkipped, 1);
  assert.equal(d.skippedNoopRefreshes, 1);
  assert.equal(d.actualRefreshes, 1);
  assert.equal(d.visibleDigest, d0.visibleDigest);
  assert.equal(await host.renderSection(SECTION_CORE), core0);
  assert.equal(await host.renderSection(SECTION_PERSONA), persona0);

  // 2) 候选创建/更新/暂缓/解决：只落在候选存储，不改变常驻文本，不触发重建
  const candidates = [
    {
      candidateId: "cand-bridge-1", kind: "topic", target: "topic-a", status: "pending",
      body: "候选正文绝不进常驻提示词", summary: "候选摘要绝不进索引", hint: "候选询问提示绝不进提示词",
    },
  ];
  assert.equal(await bridge.refresh(), true);
  assert.equal(bridge.diagnostics().refreshSkipped, 2);
  candidates[0] = { ...candidates[0], status: "deferred" };
  assert.equal(await bridge.refresh(), true);
  assert.equal(bridge.diagnostics().refreshSkipped, 3);
  candidates[0] = { ...candidates[0], status: "resolved" };
  assert.equal(await bridge.refresh(), true);
  assert.equal(bridge.diagnostics().refreshSkipped, 4);
  assert.equal(bridge.diagnostics().actualRefreshes, 1);
  assert.equal(bridge.diagnostics().visibleDigest, d0.visibleDigest);
  const resident = { persona: await host.renderSection(SECTION_PERSONA), core: await host.renderSection(SECTION_CORE) };
  assert.equal(assertNoCandidateInPrompt(resident, candidates), true);
  assert.equal(assertNoCandidateInPrompt(resident, candidates, { baseline: resident }), true);

  // 3) 索引描述变化 → 最终文本变 → 真正重建（actualRefreshes 增加）
  service.state.topics.get("topic-a").summary = "第一摘要改";
  assert.equal(await bridge.refresh(), true);
  d = bridge.diagnostics();
  assert.equal(d.actualRefreshes, 2);
  assert.equal(d.refreshSkipped, 4);
  assert.notEqual(d.visibleDigest, d0.visibleDigest);
  const core1 = await host.renderSection(SECTION_CORE);
  assert.notEqual(core1, core0);
  assert.ok(core1.includes("第一摘要改"));
  assert.equal(assertNoCandidateInPrompt({ persona: persona0, core: core1 }, candidates), true);

  // 4) 人设变化 → persona section 变 → 重建
  service.state.persona.text = "# 示例 v2";
  assert.equal(await bridge.refresh(), true);
  assert.equal(await host.renderSection(SECTION_PERSONA), "# 示例 v2");
  assert.equal(bridge.diagnostics().actualRefreshes, 3);
  assert.equal(bridge.diagnostics().refreshSkipped, 4);

  // 5) 新主题创建 → 目录变化 → 重建
  service.state.topics.set("topic-c", {
    key: "topic-c", title: "C", summary: "第三摘要", scopeId: "amber", updated: "2026-12-23",
    revision: "rev-c", body: "第三正文",
  });
  assert.equal(await bridge.refresh(), true);
  assert.equal(bridge.diagnostics().actualRefreshes, 4);
  assert.ok((await host.renderSection(SECTION_CORE)).includes("topic-c [amber] — 第三摘要"));

  // 6) 真实 memory_rewrite 工具仅改写普通 Topic 正文：serviceForTools.mutate 自动
  //    触发 refreshSnapshot，但最终可见文本未变 → 跳过快照重建（refreshSkipped+1、
  //    actualRefreshes/skippedNoopRefreshes 计数与预期一致）
  const beforeTool = bridge.diagnostics();
  const coreBeforeTool = await host.renderSection(SECTION_CORE);
  const personaBeforeTool = await host.renderSection(SECTION_PERSONA);
  const rewriteTool = host.tools.get("memory_rewrite");
  assert.equal(typeof rewriteTool?.execute, "function");
  const newBody = "第一正文经 memory_rewrite 工具改写，仍不参与目录。";
  const receipt = await rewriteTool.execute({
    topic: "topic-a",
    content: newBody,
    operationId: "op-visible-refresh-topic-a",
  });
  assert.equal(receipt.projection, "written-pending-projection");
  assert.equal(receipt.operationId, "op-visible-refresh-topic-a");
  assert.equal(service.state.topics.get("topic-a").body, newBody, "工具确实落盘改写了 Topic 正文");
  const afterTool = bridge.diagnostics();
  assert.equal(afterTool.refreshSkipped, beforeTool.refreshSkipped + 1);
  assert.equal(afterTool.skippedNoopRefreshes, beforeTool.skippedNoopRefreshes + 1);
  assert.equal(afterTool.actualRefreshes, beforeTool.actualRefreshes);
  assert.equal(afterTool.visibleDigest, beforeTool.visibleDigest);
  assert.equal(await host.renderSection(SECTION_CORE), coreBeforeTool);
  assert.equal(await host.renderSection(SECTION_PERSONA), personaBeforeTool);
  assert.equal(coreBeforeTool.includes(newBody), false);
  await bridge.stop();
  const dStopped = bridge.diagnostics();
  assert.equal(dStopped.visibleDigest, null);
  assert.equal(dStopped.refreshSkipped, 0);
});

test("R1/R5 收紧：ignore 精确匹配、digest 描述符校验、entries 与显式 persona 合并、reason 自由文本不跳过", () => {
  // R1：ignore 只豁免整段完全一致的文本，不能用短词把长候选正文整体放过
  const secret = "绝密候选正文-需要完整保留以防子串绕过";
  const leakPrompt = { persona: "无关人设", core: `现行正文前段 ${secret} 后段` };
  const secretCandidates = [{ candidateId: "cand-secret", body: secret }];
  assert.equal(findCandidateLeaks(leakPrompt, secretCandidates, { ignore: ["绝密"] }).length, 1);
  assert.equal(findCandidateLeaks(leakPrompt, secretCandidates, { ignore: ["绝密候选正文"] }).length, 1);
  assert.equal(findCandidateLeaks(leakPrompt, secretCandidates, { ignore: [secret] }).length, 0);
  assert.equal(findCandidateLeaks(leakPrompt, secretCandidates, { ignore: [`${secret}-多余后缀`] }).length, 1);

  // R5(1)：{ digest } 描述符必须严格是 64 位小写 hex，非法格式抛 INVALID_INPUT
  const validDigest = digestVisibleProjection({ persona: "p", core: "c" });
  assert.match(validDigest, HEX64);
  assert.equal(evaluateVisibleRefresh({ digest: validDigest }, { persona: "p", core: "c" }).shouldRefresh, false);
  for (const badDescriptor of [
    { digest: "xyz" },
    { digest: "" },
    { digest: "A".repeat(64) },
    { digest: "a".repeat(63) },
    { digest: "g".repeat(64) },
    { digest: 123 },
    { digest: null },
  ]) {
    assert.throws(
      () => evaluateVisibleRefresh(badDescriptor, { persona: "p", core: "c" }),
      (error) => error.code === "INVALID_INPUT",
      `非法 digest 描述符应拒绝: ${JSON.stringify(badDescriptor)}`,
    );
  }

  // R5(2)：entries/readableEntries/sections 与同对象显式 persona/personaText 合并，不静默丢弃
  assert.deepEqual(
    canonicalizeVisibleProjection({
      readableEntries: [[SECTION_PERSONA, "entries 人设"], [SECTION_CORE, "entries 正文"]],
      persona: "显式 persona",
    }),
    { persona: "显式 persona", core: "entries 正文" },
  );
  assert.deepEqual(
    canonicalizeVisibleProjection({
      entries: [[SECTION_CORE, "entries 正文二"]],
      personaText: "显式 personaText",
    }),
    { persona: "显式 personaText", core: "entries 正文二" },
  );
  assert.deepEqual(
    canonicalizeVisibleProjection({
      sections: { [SECTION_PERSONA]: "sections 人设", [SECTION_CORE]: "sections 正文" },
      persona: "覆盖 sections 人设",
    }),
    { persona: "覆盖 sections 人设", core: "sections 正文" },
  );
  // 未给显式 persona 时 entries 自身的人设仍生效
  assert.deepEqual(
    canonicalizeVisibleProjection({ readableEntries: [[SECTION_PERSONA, "只来自 entries"], [SECTION_CORE, "c"]] }),
    { persona: "只来自 entries", core: "c" },
  );

  // R5(3)：reason 自由文本不得整字段跳过；已知机器枚举码仍可豁免
  const freeReason = "候选询问提示：是否接受这次自由文本裁决？";
  const reasonCandidate = { candidateId: "cand-reason", status: "pending", reason: freeReason, summary: "候选摘要" };
  const forbidden = collectCandidateForbiddenTexts([reasonCandidate]);
  assert.equal(forbidden.some((entry) => entry.text === freeReason), true);
  assert.equal(findCandidateLeaks({ persona: "", core: `常驻文本混入 ${freeReason}` }, [reasonCandidate]).length, 1);
  assert.throws(
    () => assertNoCandidateInPrompt({ persona: "", core: `常驻文本混入 ${freeReason}` }, [reasonCandidate]),
    (error) => error.code === "INVALID_STATE" && error.details?.reason === "candidate-in-resident-prompt",
  );
  assert.equal(collectCandidateForbiddenTexts([{ candidateId: "cand-enum", reason: "persona-concurrent" }]).length, 0);
  // 同样是 reason 字段，自由文本不能借机器码之名漏检
  assert.equal(collectCandidateForbiddenTexts([{ candidateId: "cand-mix", reason: "persona-concurrent 候选正文附加" }]).length, 1);
});

test("R2/R3 turn-snapshot：freezeEligible=false 仍按会话追踪摘要；撤权同步清全局摘要；摘要错误入诊断", async () => {
  const store = createTurnSnapshotStore();
  const state = makeState();
  const viewOf = () => ({
    readableEntries: [[SECTION_PERSONA, state.persona], [SECTION_CORE, projectionOf(state).text]],
  });
  const digestNow = digestVisibleProjection(viewOf());
  const noEvidence = { turnId: null, source: "none", freezeEligible: false };

  // R3：无冻结证据（不写 frozenView），但 sessionKey 有效时仍按会话态比较最终可见摘要
  const first = await store.getOrFreezePromptView({
    sessionId: "s-nofreeze", storeId: "store-r23", turnEvidence: noEvidence, scopeId: "amber", authEpoch: 1,
    compute: async () => viewOf(),
  });
  assert.equal(first.hit, false);
  assert.equal(first.frozen, false);
  assert.equal(first.visibleDigest, digestNow);
  assert.equal(store.diagnostics().actualRefreshes, 1);
  assert.equal(store.diagnostics().skippedNoopRefreshes, 0);
  // 第二次仍是同一最终文本：不能持续误计 actualRefreshes，应累计 skippedNoopRefreshes
  const second = await store.getOrFreezePromptView({
    sessionId: "s-nofreeze", storeId: "store-r23", turnEvidence: noEvidence, scopeId: "amber", authEpoch: 1,
    compute: async () => viewOf(),
  });
  assert.equal(second.frozen, false);
  assert.equal(second.visibleDigest, digestNow);
  assert.equal(store.diagnostics().actualRefreshes, 1);
  assert.equal(store.diagnostics().skippedNoopRefreshes, 1);
  // 最终可见文本变化才计 actualRefreshes
  state.topics = state.topics.map((t) => (t.key === "t-visible" ? { ...t, summary: "显性摘要改" } : t));
  const third = await store.getOrFreezePromptView({
    sessionId: "s-nofreeze", storeId: "store-r23", turnEvidence: noEvidence, scopeId: "amber", authEpoch: 1,
    compute: async () => viewOf(),
  });
  assert.notEqual(third.visibleDigest, digestNow);
  assert.equal(store.diagnostics().actualRefreshes, 2);
  assert.equal(store.diagnostics().skippedNoopRefreshes, 1);

  // R2：撤权清会话摘要的同时，全局 diagnostics().visibleDigest 也不能残留撤权前摘要
  const beforeRevoke = store.diagnostics();
  assert.equal(beforeRevoke.visibleDigest, third.visibleDigest);
  assert.equal(store.invalidateSession({ sessionId: "s-nofreeze", storeId: "store-r23" }), true);
  assert.equal(store.diagnostics().visibleDigest, null);
  // 其他会话尚未成为最近可见会话时保持隔离（清空后新会话首次建立基线再计 actual）
  const otherFirst = await store.getOrFreezePromptView({
    sessionId: "s-other", storeId: "store-r23", turnEvidence: noEvidence, scopeId: "amber", authEpoch: 1,
    compute: async () => viewOf(),
  });
  assert.equal(otherFirst.visibleDigest, third.visibleDigest);
  assert.equal(store.diagnostics().visibleDigest, third.visibleDigest);
  // 撤权“非最近可见”的旧会话不得清掉当前另一会话的全局摘要
  store.invalidateSession({ sessionId: "s-nofreeze", storeId: "store-r23" });
  assert.equal(store.diagnostics().visibleDigest, third.visibleDigest);
  store.invalidateSession({ sessionId: "s-other", storeId: "store-r23" });
  assert.equal(store.diagnostics().visibleDigest, null);

  // R3：摘要计算失败不得静默吞错，记录诊断字段且不推进基线/不误计实际刷新
  const beforeBad = store.diagnostics();
  const bad = await store.getOrFreezePromptView({
    sessionId: "s-bad", storeId: "store-r23", turnEvidence: noEvidence, scopeId: "amber", authEpoch: 1,
    compute: async () => ({ persona: 42, core: "invalid persona" }),
  });
  assert.equal(bad.frozen, false);
  assert.equal(bad.visibleDigest, null);
  const afterBad = store.diagnostics();
  assert.equal(afterBad.visibleDigestErrors, beforeBad.visibleDigestErrors + 1);
  assert.equal(afterBad.lastVisibleDigestError, "INVALID_INPUT");
  assert.equal(afterBad.actualRefreshes, beforeBad.actualRefreshes);
  assert.equal(afterBad.visibleDigest, beforeBad.visibleDigest);
});

test("Antigravity 单端并发编辑与冲突：候选正文/摘要/提示不进常驻提示词与非管理只读返回", async () => {
  let personaText = "# 示例人设\n你是示例。";
  let coreText = "## 铁律\n不要删用户的文件。";
  const baseBody = "第一段：原有开头。\n\n第二段：中间不动。\n\n第三段：原有结尾。";
  let topics = [
    makeTopic("alpha-notes", { title: "甲笔记", summary: "甲摘要", body: baseBody }),
    makeTopic("fold-a", { title: "隐藏A", summary: "折叠摘要A", body: "隐藏正文A", group: ["g-fold"] }),
    makeTopic("fold-b", { title: "隐藏B", summary: "折叠摘要B", body: "隐藏正文B", group: ["g-fold"] }),
  ];
  const groups = [{ key: "g-fold", title: "折叠组", summary: "折叠组摘要", order: 1, indexMode: "folded" }];
  const candidates = [];
  const currentState = () => ({ persona: personaText, coreText, topics, groups, activeScopeId: "amber" });
  const currentView = () => visibleProjection(currentState());

  // ---- 仅 Antigravity 适配器的只读边界（合成 reader/policy，不触盘）----
  const readerCalls = { readCoreView: 0, readTopic: 0 };
  const reader = {
    async inspectMeta() { return { libraryId: "lib-ag" }; },
    async readPersona(personaId) {
      return { exists: true, persona: personaId, text: personaText, revision: "p-r1" };
    },
    async readCoreView(scopeId) {
      readerCalls.readCoreView += 1;
      return { exists: true, scopeId, sourceScope: scopeId, text: projectionOf(currentState()).text, revision: "c-r1" };
    },
    async readGroups(scopeId) {
      return { scopeId, revision: "g-r1", groups: groups.map((g) => ({ ...g })) };
    },
    async readTopic(scopeId, key) {
      readerCalls.readTopic += 1;
      if (scopeId === null) {
        const error = new Error("no public topic");
        error.code = "NOT_FOUND";
        throw error;
      }
      const topic = topics.find((t) => t.key === key && (t.scopeId === "amber" || t.scopeId === scopeId));
      if (!topic) {
        const error = new Error("topic not found");
        error.code = "NOT_FOUND";
        throw error;
      }
      return { ...topic };
    },
  };
  const policy = {
    async preview() { return { allowed: true, reason: "ok", binding: { scopeId: "amber", personaId: "amber", epoch: 3 } }; },
    async bind() { return { allowed: true, reason: "ok", binding: { scopeId: "amber", personaId: "amber", epoch: 3 } }; },
    async switchPersona() { return { allowed: true, reason: "switched", binding: { scopeId: "amber", personaId: "amber", epoch: 4 } }; },
    async authorize(_ctx, request) {
      if (request?.action === "write" || request?.action === "resolve" || request?.action === "manage") {
        return { allowed: false, reason: "antigravity-readonly", binding: null };
      }
      return { allowed: true, reason: "ok", binding: { scopeId: "amber", personaId: "amber", epoch: 3 } };
    },
  };
  const adapter = createAntigravityAdapter({ bindingPolicy: policy, reader, toolMode: "full", storeId: "store-ag" });
  const agMeta = {
    "antigravity.google/conversation_id": "conv-ag-1",
    "antigravity.google/root_conversation_id": "conv-ag-1",
    "antigravity.google/turn_id": "ag-turn-1",
  };

  // ---- 基线摘要与追踪器 ----
  const tracker = createVisibleRefreshTracker();
  const before = currentView();
  const baseObserved = tracker.observe(before);
  assert.equal(baseObserved.shouldRefresh, true);
  const digest0 = before && tracker.digest();
  assert.match(digest0, HEX64);
  assert.equal(digest0, digestVisibleProjection({ persona: personaText, core: projectionOf(currentState()).text }));

  // ---- 1) 独立分段并发编辑：Antigravity 改写第三段、另一版本改写第一段 → mergeThreeWay 安全合并 ----
  const proposedBody = baseBody.replace("第三段：原有结尾。", "第三段：Antigravity 改写结尾。");
  const currentBody = baseBody.replace("第一段：原有开头。", "第一段：本地改写开头。");
  const merge = mergeThreeWay({ kind: "topic", base: baseBody, current: currentBody, proposed: proposedBody, mode: "rewrite" });
  assert.equal(merge.status, "merged");
  assert.ok(merge.merged.includes("第一段：本地改写开头。"));
  assert.ok(merge.merged.includes("第三段：Antigravity 改写结尾。"));
  // 合并落盘只改 Topic 正文（不改 title/summary/scopeId/group），最终可见文本不变 → 不刷新
  topics = topics.map((t) => (t.key === "alpha-notes" ? { ...t, body: merge.merged } : t));
  const afterMerge = currentView();
  assert.equal(afterMerge.core, before.core);
  const mergeVerdict = evaluateVisibleRefresh(before, afterMerge);
  assert.equal(mergeVerdict.shouldRefresh, false);
  const mergeObserved = tracker.observe(afterMerge);
  assert.equal(mergeObserved.shouldRefresh, false);
  assert.equal(mergeObserved.visibleDigest, digest0);
  assert.equal(tracker.diagnostics().actualRefreshes, 1);
  assert.equal(tracker.diagnostics().skippedNoopRefreshes, 1);

  // ---- 2) 同一段重叠并发编辑 → conflict，保留现行 + 候选（候选只在候选存储，不进常驻投影）----
  const base2 = merge.merged;
  const proposed2 = base2.replace("第三段：Antigravity 改写结尾。", "第三段：Antigravity 第二轮改写结尾。");
  const current2 = base2.replace("第三段：Antigravity 改写结尾。", "第三段：本地第二轮改写结尾。");
  const overlap = mergeThreeWay({ kind: "topic", base: base2, current: current2, proposed: proposed2, mode: "rewrite" });
  assert.equal(overlap.status, "conflict");
  assert.ok(overlap.hunks.some((hunk) => hunk.type === "conflict"));
  const candidate = {
    candidateId: "cand-ag-1",
    kind: "topic",
    target: "alpha-notes",
    status: "pending",
    base: base2,
    current: current2,
    proposed: proposed2,
    hunks: overlap.hunks,
    summary: "候选摘要：甲笔记第三段待裁决",
    hint: "检测到 Antigravity 并发改写第三段，请裁决：保留现行、采纳提议、双方均不采纳或手工合并。",
  };
  candidates.push(candidate);
  // 保存候选不改变常驻可见文本摘要、不触发重建
  const afterCandidate = currentView();
  assert.equal(evaluateVisibleRefresh(before, afterCandidate).shouldRefresh, false);
  assert.equal(tracker.observe(afterCandidate).shouldRefresh, false);
  assert.equal(tracker.digest(), digest0);
  assert.equal(tracker.diagnostics().actualRefreshes, 1);
  assert.equal(tracker.diagnostics().skippedNoopRefreshes, 2);

  // 候选正文/摘要/提示逐项都不得出现在常驻 SECTION_PERSONA/SECTION_CORE
  const residentAfterCandidate = { persona: personaText, core: projectionOf(currentState()).text };
  assert.equal(assertNoCandidateInPrompt(residentAfterCandidate, candidates), true);
  const projected = projectResidentPrompt(residentAfterCandidate, candidates);
  assert.equal(projected.persona, personaText);
  assert.equal(projected.core, residentAfterCandidate.core);
  for (const forbidden of [candidate.proposed, candidate.summary, candidate.hint]) {
    assert.equal(residentAfterCandidate.core.includes(forbidden), false);
    assert.equal(residentAfterCandidate.persona.includes(forbidden), false);
  }
  // 显式泄漏会被守卫与纯函数查出（错误信息不回显候选正文）
  for (const leakedField of ["proposed", "summary", "hint"]) {
    const leaked = { persona: personaText, core: `${residentAfterCandidate.core}\n${candidate[leakedField]}` };
    assert.equal(findCandidateLeaks(leaked, [candidate]).length > 0, true);
    assert.throws(
      () => assertNoCandidateInPrompt(leaked, [candidate]),
      (error) => error.code === "INVALID_STATE"
        && error.details?.reason === "candidate-in-resident-prompt"
        && !error.message.includes(candidate[leakedField]),
    );
  }
  // baseline 豁免：合法已可见文本（未变的现行摘要）不被误报为候选摘要泄漏
  const sameAsVisible = { candidateId: "cand-ag-2", kind: "topic", target: "alpha-notes", summary: "甲摘要", hint: "已可见摘要不误报" };
  assert.equal(assertNoCandidateInPrompt(residentAfterCandidate, [sameAsVisible], { baseline: residentAfterCandidate }), true);
  // 无 baseline 豁免时，已可见的旧摘要本身被当作候选摘要出现仍应报泄漏（不静默放行）
  assert.equal(findCandidateLeaks(residentAfterCandidate, [sameAsVisible]).length > 0, true);
  // baseline 豁免按 section 生效：只在人设基线上出现过的候选文本泄漏进 core 仍要报告
  const personaOnlyBaseline = { persona: "甲摘要只属于人设基线", core: "" };
  const crossSectionLeak = { persona: "甲摘要只属于人设基线", core: "甲摘要只属于人设基线" };
  assert.equal(findCandidateLeaks(crossSectionLeak, [{ candidateId: "cand-x", summary: "甲摘要只属于人设基线" }], { baseline: personaOnlyBaseline }).some((leak) => leak.section === "core"), true);

  // ---- 3) 折叠组内隐藏子项变化不改最终可见文本 → 不刷新；折叠切换 → 刷新 ----
  topics = topics.map((t) => (t.key === "fold-a" ? { ...t, body: "隐藏正文A改写", summary: "隐藏摘要A改写", title: "隐藏A改" } : t));
  const afterHidden = currentView();
  assert.equal(afterHidden.core, afterCandidate.core);
  assert.equal(evaluateVisibleRefresh(before, afterHidden).shouldRefresh, false);
  assert.equal(tracker.observe(afterHidden).shouldRefresh, false);
  assert.equal(tracker.diagnostics().actualRefreshes, 1);
  const expandedGroups = groups.map((g) => ({ ...g, indexMode: "expanded" }));
  const expandedView = visibleProjection({ ...currentState(), groups: expandedGroups });
  assert.notEqual(expandedView.core, afterHidden.core);
  assert.equal(evaluateVisibleRefresh(afterHidden, expandedView).shouldRefresh, true);
  assert.deepEqual(evaluateVisibleRefresh(afterHidden, expandedView).changedSections, ["core"]);

  // ---- 4) 候选裁决：defer 保持；manual 解决也只落正文与候选存储，不改变常驻摘要 ----
  const deferred = resolveConflict({
    kind: "topic", base: base2, current: current2, proposed: proposed2, latestCurrent: current2,
    resolution: "defer", group: null,
  });
  assert.equal(deferred.status, "deferred");
  candidate.status = "deferred";
  assert.equal(tracker.observe(currentView()).shouldRefresh, false);
  const manualBody = base2.replace("第三段：Antigravity 改写结尾。", "第三段：手工合并后的结尾。");
  const manual = resolveConflict({
    kind: "topic", base: base2, current: current2, proposed: proposed2, latestCurrent: current2,
    resolution: "manual", manualBody, group: null,
  });
  assert.equal(manual.status, "resolved");
  assert.equal(manual.merged, manualBody);
  topics = topics.map((t) => (t.key === "alpha-notes" ? { ...t, body: manual.merged } : t));
  candidate.status = "resolved";
  assert.equal(evaluateVisibleRefresh(before, currentView()).shouldRefresh, false);
  assert.equal(tracker.observe(currentView()).shouldRefresh, false);
  // 正式解决后不再产生新摘要变化，常驻摘要仍与基线一致
  assert.equal(tracker.digest(), digest0);
  assert.equal(tracker.diagnostics().actualRefreshes, 1);

  // ---- 5) 非管理只读（Antigravity MCP）返回不含候选正文/摘要/提示；管理/写工具被拒 ----
  const coreRead = await adapter.executeTool("memory_read", {}, agMeta);
  assert.equal(coreRead.exists, true);
  assert.equal(coreRead.content, projectionOf(currentState()).text);
  assert.equal(coreRead.content.includes(candidate.proposed), false);
  assert.equal(coreRead.content.includes(candidate.summary), false);
  assert.equal(coreRead.content.includes(candidate.hint), false);

  const topicRead = await adapter.executeTool("memory_read", { topic: "alpha-notes" }, agMeta);
  assert.equal(topicRead.exists, true);
  assert.equal(topicRead.topic, "alpha-notes");
  assert.equal(topicRead.content, manual.merged);
  // 正文里本来就有「第三段：手工合并后的结尾。」属现行 Topic 正文，不是候选正文体（candidate.proposed 第二版）
  assert.equal(topicRead.content.includes(proposed2), false);
  assert.equal(topicRead.content.includes(candidate.summary), false);
  assert.equal(topicRead.content.includes(candidate.hint), false);
  assert.ok(readerCalls.readCoreView >= 1);
  assert.ok(readerCalls.readTopic >= 1);

  const soulRead = await adapter.executeTool("soul_read", {}, agMeta);
  assert.equal(soulRead.content, personaText);
  assert.equal(soulRead.content.includes(candidate.hint), false);

  // 管理/写/裁决工具在 Antigravity 只读适配器被显式拒绝
  const toolNames = adapter.listTools().map((tool) => tool.name);
  assert.ok(toolNames.includes("memory_read"));
  assert.ok(!toolNames.includes("resolve_conflict"));
  for (const forbiddenTool of ["resolve_conflict", "core_write", "soul_update"]) {
    await assert.rejects(
      () => adapter.executeTool(forbiddenTool, {}, agMeta),
      (error) => error.code === "FORBIDDEN",
    );
  }

  // ---- 6) 最终可见文本真的变化（新建 Topic / 索引描述变更）才应刷新 ----
  const withCreated = { ...currentState(), topics: [...topics, makeTopic("new-topic", { summary: "新建摘要" })] };
  const createdVerdict = evaluateVisibleRefresh(before, visibleProjection(withCreated));
  assert.equal(createdVerdict.shouldRefresh, true);
  assert.deepEqual(createdVerdict.changedSections, ["core"]);

  const withSummary = {
    ...currentState(),
    topics: topics.map((t) => (t.key === "alpha-notes" ? { ...t, summary: "甲摘要改" } : t)),
  };
  const summaryVerdict = evaluateVisibleRefresh(before, visibleProjection(withSummary));
  assert.equal(summaryVerdict.shouldRefresh, true);
  assert.deepEqual(summaryVerdict.changedSections, ["core"]);

  // ---- 7) T16 人设冲突只冻结该卡：非管理侧零候选正文/摘要/提示泄漏 ----
  const personaBase = "# 示例人设\n你是旧示例。";
  const personaProposed = "# 示例人设\n你是 Antigravity 建议的新示例。";
  const personaConflict = mergeThreeWay({
    kind: "persona", base: personaBase, current: personaText, proposed: personaProposed, mode: "rewrite",
  });
  assert.equal(personaConflict.status, "conflict");
  assert.equal(personaConflict.reason, "persona-concurrent");
  assert.equal(personaConflict.merged, null);
  assert.equal(personaConflict.freezeRecommended, true);
  const personaCandidate = {
    candidateId: "cand-persona-1",
    kind: "persona",
    target: "persona",
    status: "pending",
    base: personaBase,
    current: personaText,
    proposed: personaProposed,
    hunks: personaConflict.hunks,
    summary: "人设候选摘要：仅待裁决",
    hint: "询问提示：是否采纳 Antigravity 人设改动？",
    reason: "persona-concurrent",
  };
  const frozenDefer = resolveConflict({
    kind: "persona", base: personaBase, current: personaText, proposed: personaProposed,
    latestCurrent: personaText, resolution: "defer",
  });
  assert.equal(frozenDefer.status, "deferred");
  assert.equal(frozenDefer.resolved, false);
  assert.equal(frozenDefer.unfreeze, false);
  assert.equal(frozenDefer.freezeRecommended, true);
  assert.equal(frozenDefer.merged, personaText, "冻结期间绝不把 Antigravity 提议写进现行人设");
  personaCandidate.status = "deferred";
  const allCandidates = [...candidates, personaCandidate];
  assert.equal(personaText.includes(personaProposed), false);
  const afterPersonaFreeze = currentView();
  assert.equal(afterPersonaFreeze.persona, before.persona);
  assert.equal(evaluateVisibleRefresh(before, afterPersonaFreeze).shouldRefresh, false);
  assert.equal(tracker.observe(afterPersonaFreeze).shouldRefresh, false);
  assert.equal(tracker.digest(), digest0);
  const frozenResident = { persona: personaText, core: projectionOf(currentState()).text };
  // 现行人设/目录是合法基线（候选.current 即现行人设文本），baseline 仅豁免该现行文本；
  // 候选 proposed/summary/hint 与旧 base 若出现仍会被守卫抓住。
  assert.equal(assertNoCandidateInPrompt(frozenResident, allCandidates, { baseline: frozenResident }), true);
  for (const forbidden of [personaCandidate.proposed, personaCandidate.summary, personaCandidate.hint]) {
    assert.equal(frozenResident.persona.includes(forbidden), false);
    assert.equal(frozenResident.core.includes(forbidden), false);
  }
  const frozenSoul = await adapter.executeTool("soul_read", {}, agMeta);
  const frozenCore = await adapter.executeTool("memory_read", {}, agMeta);
  for (const readText of [frozenSoul.content ?? "", frozenCore.content ?? ""]) {
    assert.equal(readText.includes(personaProposed), false);
    assert.equal(readText.includes(personaCandidate.summary), false);
    assert.equal(readText.includes(personaCandidate.hint), false);
  }

  // ---- 8) Antigravity hooks：SessionStart / PreInvocation 同轮常驻摘要与注入文本恒定，无候选泄漏 ----
  const startHook = await adapter.handleSessionStart({
    hookEventName: "SessionStart",
    conversationId: "ag-hook-1",
    rootConversationId: "ag-hook-1",
    workspacePaths: ["D:/AI/synthetic-ag-ws"],
  });
  assert.equal(startHook.decision, "bound");
  const startMessage = startHook.hookResult.injectSteps[0].systemMessage.systemMessage;
  assert.equal(typeof startMessage, "string");
  assert.ok(startMessage.includes(personaText));
  assert.ok(startMessage.includes(projectionOf(currentState()).text));
  const hookForbidden = [
    personaProposed, personaCandidate.summary, personaCandidate.hint,
    candidate.proposed, candidate.summary, candidate.hint,
  ];
  for (const forbidden of hookForbidden) assert.equal(startMessage.includes(forbidden), false);
  const hookPayloadBase = {
    hookEventName: "PreInvocation",
    conversationId: "ag-hook-1",
    rootConversationId: "ag-hook-1",
    workspacePaths: ["D:/AI/synthetic-ag-ws"],
    invocationNum: 0,
    initialNumSteps: 1,
  };
  // 紧接 SessionStart 的首个正常轮次：常驻消息完全一致 → 去重不重复注入
  const firstPre = await adapter.handlePreInvocation({ ...hookPayloadBase, turnId: "ag-hook-turn-1" });
  assert.equal(firstPre.decision, "dedup-session-start");
  assert.deepEqual(firstPre.hookResult, {});
  const startDigest = digestVisibleProjection({ persona: personaText, core: projectionOf(currentState()).text });
  assert.equal(startDigest, digest0, "hook 读取的最终可见文本摘要仍与同轮基线一致");
  // 后续正常轮次在人设与核心均未变更时不得重复注入，避免 Antigravity 轨迹膨胀与前缀缓存失效
  const secondPre = await adapter.handlePreInvocation({ ...hookPayloadBase, turnId: "ag-hook-turn-2" });
  assert.equal(secondPre.decision, "dedup-unchanged");
  assert.deepEqual(secondPre.hookResult, {});
  const followupPre = await adapter.handlePreInvocation({
    ...hookPayloadBase, invocationNum: 1, turnId: "ag-hook-turn-2",
  });
  assert.equal(followupPre.decision, "dedup-same-turn");
  assert.deepEqual(followupPre.hookResult, {});
  const thirdPre = await adapter.handlePreInvocation({ ...hookPayloadBase, turnId: "ag-hook-turn-3" });
  assert.equal(thirdPre.decision, "dedup-unchanged");
  assert.deepEqual(thirdPre.hookResult, {});
  // 压缩事件时才重注完整基线（与 SessionStart 完全一致，且绝不泄漏任何候选内容）
  const compactPre = await adapter.handlePreInvocation({ ...hookPayloadBase, lifecycle: "compact", turnId: "ag-hook-turn-4" });
  assert.equal(compactPre.decision, "injected");
  const preMessage = compactPre.hookResult.injectSteps[0].systemMessage.systemMessage;
  assert.equal(preMessage, startMessage);
  for (const forbidden of hookForbidden) assert.equal(preMessage.includes(forbidden), false);
  assert.equal(digestVisibleProjection({ persona: personaText, core: projectionOf(currentState()).text }), digest0);
});

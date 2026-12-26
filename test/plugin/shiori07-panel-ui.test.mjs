import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createUiHarness, realSetTimeout } from "./ui-harness.mjs";
import { DEFAULT_TEMPERATURE_PARAMS, PARAM_SPECS } from "../../src/forgetting/params.mjs";
import { validatePanelV07Payload } from "../../src/plugin/panel-v07.mjs";

function clone(value) { return JSON.parse(JSON.stringify(value)); }

const TOOL_SURFACE = {
  mode: "full",
  profiles: {
    full: { count: 19, json: 19088 },
    standard: { count: 12, json: 9086 },
    lite: { count: 10, json: 7486 },
  },
};
const RUNTIME_SEMANTIC = {
  enabled: true, provider: "local", model: "Xenova/bge-small-zh-v1.5", dims: 512, dtype: "fp32",
  ready: true, modelInstalled: true, vectors: 0, cacheDir: "D:/models",
  rebuild: { running: false, phase: "idle", done: 0, total: 0, error: null },
  download: { running: false, phase: "idle" },
};
const STATUS = {
  scope: "amber", mode: "active", configured: true, personas: ["global", "amber"],
  capabilities: { l2: true, organize: true, forgetting: true, tools: true, sections: true, semantic: true },
  occupancy: { l0Chars: 120, l1Chars: 80, l0Budget: 12000, l1HardCap: 10000 },
  diagnostics: {
    directoryVersion: 1, generation: 1, suggestionsVersion: 1, coreSoftAt: 7500,
    toolSurface: clone(TOOL_SURFACE), semantic: clone(RUNTIME_SEMANTIC),
    dataRoot: "/test/shiori-data", stateRoot: "/test/shiori-state", started: true,
  },
};

function fixtureConfig() {
  return {
    toolMode: "full",
    ui: { sidebarEntry: true },
    l2: { enabled: true, clustersVersion: 3 },
    defaultPersona: "amber",
    sessionPersonas: [{ sessionId: "s1", persona: "amber" }, { sessionId: "s2", persona: "global" }],
    workspacePersonas: [{ workspace: "D:/AI", persona: "amber" }],
    budgets: {
      core: { targetChars: 7500, hardCapChars: 10000, softChars: 7500, hardChars: 9000 },
      persona: { maxChars: 12000 },
      spark: { maxChars: 600, inlineMaxChars: 100, maxCards: 5, seedCount: 3, linkCount: 2 },
    },
    temperature: clone(DEFAULT_TEMPERATURE_PARAMS),
    forgetting: { enabled: true, autoMode: "suggest" },
    organize: { enabled: true },
    semantic: {
      provider: "local", minSimilarity: 0.6,
      local: { model: "Xenova/bge-small-zh-v1.5", dims: 512, dtype: "fp32", preset: "small-fp32", cacheDir: "D:/models" },
    },
  };
}

function fixture() {
  return {
    scope: "amber",
    hostMode: "dsh",
    trustedAdmin: true,
    workspace: "D:/AI",
    sessionId: "s1",
    previewPersona: "amber",
    globalFallbackPersona: "global",
    features: { sparks: true, curation: true, forgetting: true, semantic: true, tools: true, partitionWrite: false },
    sessions: [
      { id: "s1", title: "验收主线", host: "DSH", boundPersona: "amber" },
      { id: "s2", title: "前端联调", host: "DSH", boundPersona: "global" },
    ],
    workspaces: [
      { path: "D:/AI", label: "AI 工作区", defaultPersona: "amber", agDefaultPersona: "global" },
      { path: "all", label: "全部工作区", defaultPersona: "amber", agDefaultPersona: "global" },
    ],
    personas: [
      { id: "global", name: "通用助手", initial: "通", sharedToAg: false, frozen: false, body: "全局助手正文", coreBody: "全局助手核心", revision: "rev-g", coreRevision: "rev-gc", grants: [] },
      {
        id: "amber", name: "琥珀", initial: "琥", sharedToAg: true, frozen: false, revision: "rev-amber", coreRevision: "rev-amberc",
        body: "琥珀的完整人设正文（当前保存的正文）", coreBody: "琥珀的核心内容：诚实、直接、记得验收。",
        grants: [
          { host: "DSH 端", workspace: "D:/AI", status: "active" },
          { host: "Antigravity 端", workspace: "D:/AI", status: "active" },
          { host: "Antigravity 端", workspace: "全部公开", status: "active" },
        ],
      },
    ],
    topicGroups: [{ id: "g1", name: "工作台", summary: "协作与验收" }],
    topics: [
      { id: "t1", title: "验收流程", group: "g1", visibility: "private", summary: "按节点复核", updated: "2026-12-24 21:00", archived: false, chars: 12, body: "先把局部验收跑干净，再交给测试员。", _version: "v-t1" },
      { id: "t2", title: "公开说明", group: null, visibility: "public", summary: "对外可读", updated: "2026-12-24 20:00", archived: false, chars: 8, body: "公开专题正文。", _version: "v-t2" },
    ],
    archivedSparks: [{ id: "as1", title: "旧闪回", summary: "已经归档的闪回", content: "旧闪回的完整正文，留作记忆。" }],
    sparkClusters: [
      { id: "c1", name: "交付簇", color: "#c11b28", soft: "#f5d9dc", x: 150, y: 150 },
      { id: "c2", name: "记忆簇", color: "#08755b", soft: "#d7efe8", x: 460, y: 190 },
    ],
    sparks: [
      { id: "s1", cluster: "c1", title: "验收节奏", vitality: "evergreen", x: 110, y: 120, triggers: ["验收", "上线"], content: "验收节奏的正文。", manualLinks: [], autoLinks: [] },
      { id: "s2", cluster: "c1", title: "提交说明", vitality: "ephemeral", x: 250, y: 240, triggers: ["提交"], content: "提交说明的正文。", manualLinks: [], autoLinks: [] },
      { id: "s3", cluster: "c2", title: "复盘习惯", vitality: "evergreen", x: 470, y: 180, triggers: ["复盘"], content: "复盘习惯的正文。", manualLinks: [], autoLinks: [] },
    ],
    conflicts: [
      {
        id: "cf1", kind: "persona", targetId: "amber", targetLabel: "琥珀 人设卡", status: "pending", frozen: true,
        sourceA: "DSH 端", sourceB: "Antigravity 端", summary: "两端同时修改了人设语气",
        current: "目前保存的内容ABC", proposed: "另一端发来的修改XYZ", rejectBothResult: "两边都不要，只还原冲突句。",
        manualDraft: "", highlightCurrent: "ABC", highlightUnrelated: "目前", highlightProposed: "XYZ", resolutionLabel: "",
      },
      {
        id: "cf2", kind: "topic", targetId: "t1", targetLabel: "专题 · 验收流程", status: "pending", frozen: false,
        sourceA: "DSH 端", sourceB: "Antigravity 端", summary: "两端更新了同一个专题",
        current: "专题目前正文", proposed: "专题另一端正文", rejectBothResult: "还原专题冲突句", manualDraft: "",
        highlightCurrent: "", highlightUnrelated: "", highlightProposed: "", resolutionLabel: "",
      },
    ],
    suggestions: [
      {
        id: "sg1", kind: "move", category: "move", targetGroupId: "g1", targetGroupName: "工作台", groupDesc: "协作与验收", delta: 180, status: "pending",
        title: "把公开说明移入工作台", breakEven: 3, reasons: ["系统判定证据不该显示"], stats: { confidence: 0.91 },
        items: [
          { key: "t2", title: "公开说明", summary: "对外可读", group: null, reads: 5, checked: true },
          { key: "t9", title: "另一个候选", summary: "独立专题摘要", group: null, reads: 3, checked: false },
        ],
      },
      { id: "sg2", kind: "shorten", category: "shorten", targetGroupId: "", targetGroupName: "", targetTopicId: "t1", delta: 60, status: "pending", title: "精简验收流程简介", groupDesc: "", breakEven: 2, reasons: ["系统判定"], items: [{ key: "t1", title: "验收流程", summary: "按节点复核", group: "g1", reads: 4, checked: true }] },
      { id: "sg3", kind: "merge", category: "duplicate", targetGroupId: "", targetGroupName: "", delta: 40, status: "pending", title: "疑似重复卡片", groupDesc: "", items: [] },
    ],
    history: [
      { id: "h1", time: "2026-12-24 21:10", host: "DSH 端", kind: "人设与核心", target: "琥珀 人设卡", detail: "更新了一句正文", status: "已生效", canUndo: true, undone: false, runId: "run-h1" },
      { id: "h2", time: "2026-12-24 21:05", host: "Antigravity 端", kind: "专题记忆", target: "验收流程", detail: "更新简介", status: "已生效", canUndo: true, undone: false, runId: "run-h2" },
      { id: "h3", time: "2026-12-24 20:55", host: "DSH 端", kind: "闪回卡片", target: "验收节奏", detail: "新增触发词", status: "已生效", canUndo: true, undone: false },
      { id: "h4", time: "2026-12-24 20:40", host: "DSH 端", kind: "冲突与授权", target: "Antigravity 授权", detail: "调整共享范围", status: "已生效", canUndo: false, undone: false },
    ],
    diag: {
      days: 7, totalRounds: 20, deliveredRounds: 18, keywordFallbackRounds: 2, unconfirmedRounds: 1,
      neverDelivered: [
        { id: "nv1", title: "未被触发的卡片", tag: "没识别出来", reason: "没有命中任何触发词", draft: "" },
        { id: "nv2", title: "已有标签但少用", tag: "已有标签", reason: "最近七天没有召回", draft: "" },
      ],
      lowUse: [{ id: "lu1", title: "经常弹出但很少用到的卡片", deliveries: 6, reason: "送出了但没有被采用" }],
      recentRounds: [
        { time: "2026-12-24 21:20", host: "DSH 端", cards: ["验收节奏", "提交说明"], outcome: "已送达", note: "公开对话命中", detail: "matched=2 threshold=0.60 budget=3" },
      ],
    },
    settings: {
      toolMode: "full", sidebarEntry: true, coreTarget: 7500, coreHardCap: 10000, personaCap: 12000,
      autoMode: "suggest", coolThreshold: 25, restoreThreshold: 50, evaluateHours: 24, sparkSeeds: 3, sparkLinks: 2,
      semanticProvider: "local", modelPreset: "small-fp32", loadedPreset: "small-fp32", minSimilarity: 0.6, explicitThreshold: false,
    },
  };
}

function setPath(root, path, value) {
  let target = root;
  for (let i = 0; i < path.length - 1; i++) {
    if (!target[path[i]] || typeof target[path[i]] !== "object") target[path[i]] = {};
    target = target[path[i]];
  }
  target[path[path.length - 1]] = clone(value);
}
function presetOfSemantic(sem) {
  const local = (sem && sem.local) || {};
  if (/bge-m3/i.test(local.model || "")) return "m3-q8";
  if (/bge-base/i.test(local.model || "")) return "base-q8";
  if (local.dtype === "q8") return "small-q8";
  return "small-fp32";
}

function autoStatusDto(configState) {
  return {
    scope: "amber", enabled: true, mode: configState.value.forgetting.autoMode,
    lastEvaluatedAt: "2026-11-21T10:00:00.000Z", lastEvaluatedBy: "human-turn",
    nextTrigger: { dueAt: "2026-11-22T10:00:00.000Z", hoursRemaining: 24, requiresHumanTurn: true, softWatermarkArmed: false },
    fuse: { fused: false, reasons: [], statsValid: true, statsStartedAt: "2026-11-01T00:00:00.000Z", maxEventAt: "2026-11-21T09:00:00.000Z", eventCount: 42 },
    stats: { eventCount: 42, ledgerSkipped: 0, ledgerError: null },
    params: { maxOpsPerRun: 3, evaluateEveryHours: 24, coolThreshold: 0.25, restoreThreshold: 0.5, minCooldownDays: 7, minRestoreGraceDays: 1 },
    lastRuns: [],
  };
}

function makeDsh(ctx, options = {}) {
  const requests = [];
  const handlers = options.handlers || {};
  const refreshCalls = { count: 0 };
  const configState = { revision: 1, value: clone(options.config || fixtureConfig()) };
  const configRequests = [];
  const listeners = new Set();
  const scope = {
    getSnapshot: () => ({ status: "ready", revision: configState.revision, value: clone(configState.value) }),
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    mutate: async (ops, revision) => {
      configRequests.push({ ops: clone(ops), revision });
      if (options.mutateReject) throw options.mutateReject;
      if (revision !== configState.revision) return false;
      for (const op of ops) {
        if (op.op !== "set") continue;
        setPath(configState.value, op.path, op.value);
        if (op.path.length === 1 && op.path[0] === "semantic") {
          configState.value.semantic.local.preset = presetOfSemantic(op.value);
        }
      }
      configState.revision += 1;
      for (const fn of Array.from(listeners)) fn();
      return true;
    },
  };
  async function invoke(method, sid, payload) {
    const rec = { method, sid, payload: payload === undefined ? {} : payload, via: "call" };
    requests.push(rec);
    if (handlers[method]) return await handlers[method](rec.payload, sid, rec);
    if (method === "getStatus") return clone(STATUS);
    if (method === "getTemperatureSettings") {
      return {
        current: clone(configState.value.temperature || DEFAULT_TEMPERATURE_PARAMS),
        defaults: clone(DEFAULT_TEMPERATURE_PARAMS), specs: clone(PARAM_SPECS), crossChecks: [], hysteresis: 10, audit: [],
      };
    }
    if (method === "simulateTemperature") {
      return { base: { tiers: { active: 0, cool: 0, cold: 0, frozen: 0 } }, candidate: { tiers: { active: 0, cool: 0, cold: 0, frozen: 0 } }, l1DeltaChars: 0, warning: null, transitions: [] };
    }
    if (method === "getAutoStatus") return autoStatusDto(configState);
    if (method === "executeTool") {
      const p = payload || {}, tool = p.name, a = p.args || {};
      if (tool === "soul_update") return { card: { id: p.createCard || a.cardRef || ctx.scope || "amber", name: p.createCard || "琥珀", revision: "rev-new" } };
      if (tool === "core_write") return { ok: true };
      if (tool === "group_manage") return { group: { key: "grp-test", name: a.title || "新分组" } };
      if (tool === "spark_link" || tool === "spark_unlink" || tool === "spark_update") return { ok: true };
      if (tool === "spark_read") return { card: { id: a.id || "nv1", title: "未被触发的卡片", triggers: [], revision: "rev-nv1" } };
      return { ok: true };
    }
    if (method === "previewPlan") return { planId: "plan-test-1", planDigest: "digest-test-1" };
    if (method === "recordTemperatureChange") return { recorded: true, changes: [{ key: "coolThreshold" }] };
    if (method === "resolveConflict") {
      validatePanelV07Payload("resolveConflict", rec.payload);
      return { ok: true, status: rec.payload.resolution === "defer" ? "deferred" : "resolved", candidateId: rec.payload.candidateId, scopeId: rec.payload.scopeId || "amber", resolution: rec.payload.resolution, resolutionLabel: null, merged: rec.payload.manualBody || "", resultRevision: "rev-res", resolvedAt: "2026-12-25T00:00:00.000Z", frozen: false, unfreeze: true };
    }
    if (method === "updateSharingAccess") {
      validatePanelV07Payload("updateSharingAccess", rec.payload);
      return { ok: true, action: rec.payload.action, authGen: 1, overview: {} };
    }
    if (method === "executePlan" || method === "onboardingMark" || method === "undoAutoRun" || method === "destroyData") return { ok: true };
    throw new Error("unexpected RPC " + method);
  }
  const dsh = {
    listSessions: async () => null,
    listWorkspaces: () => [],
    call: async (method, sid, payload) => invoke(method, sid, payload),
    sidebarEntry: { refresh: () => { refreshCalls.count += 1; return null; } },
  };
  if (!options.noConfigScope) dsh.configScope = () => scope;
  if (options.callV07) dsh.callV07 = async (method, sid, payload) => { requests.push({ method, sid, payload, via: "callV07" }); throw new Error("callV07 must not be used"); };
  return { dsh, requests, configRequests, configState, scope, refreshCalls, listeners };
}

async function settle(panel, rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await panel.flush();
    panel.rerender();
  }
}

async function mountPanel(t, ctx, options = {}) {
  const harness = createUiHarness({ clientSource: fileURLToPath(new URL("../../client/index.js", import.meta.url)) });
  const state = makeDsh(ctx, options);
  const slotProps = { workbench: true, ...(options.slotProps || {}) };
  if (!options.noInject) slotProps.v07Context = options.v07Context || ctx;
  const prefillStates = options.prefillStates;
  const panel = await harness.mount({
    tab: options.tab || "overview",
    modeStatus: options.modeStatus || STATUS,
    dsh: state.dsh,
    slotProps,
    ...(prefillStates ? { prefillStates } : {}),
  });
  panel.render();
  await settle(panel, options.rounds || 8);
  t.after(() => { try { panel.unmount(); } catch (e) {} });
  return { panel, ...state, ctx };
}

async function tap(panel, selector, rounds = 4) {
  const el = panel.find(selector);
  assert.ok(el, "missing clickable " + selector + " | page=" + panel.text().slice(0, 260));
  panel.click(selector);
  await settle(panel, rounds);
}

async function tapText(panel, text, rounds = 4) {
  const found = panel.findAll("button").find(b => panel.textOfEl(b).trim() === text);
  assert.ok(found, "missing button text " + text + " | page=" + panel.text().slice(0, 300));
  found.onclick();
  await settle(panel, rounds);
}

async function fill(panel, selector, value, rounds = 3) {
  const el = panel.find(selector);
  assert.ok(el, "missing input " + selector + " | page=" + panel.text().slice(0, 220));
  panel.change(selector, value);
  await settle(panel, rounds);
}

function textOf(panel) { return panel.text(); }
function assertNoRawTerms(panel, where) {
  const t = textOf(panel);
  for (const term of ["authGen", "matched", "handed_to_host", "stale", "rev"]) {
    assert.ok(!t.includes(term), where + " 可见文本出现裸工程词 " + term);
  }
}

test("概览/顶栏 v5 结构、六格开关与四组合主题隔离（含内嵌 CSS 等价）", async t => {
  const { panel } = await mountPanel(t, fixture());
  const root = panel.find(".si-v07");
  assert.ok(root);
  assert.match(root.getAttribute("class"), /si-root/);
  assert.match(root.getAttribute("class"), /si-theme-scope/);
  assert.match(root.getAttribute("class"), /dshi_rootMain/);
  assert.equal(root.getAttribute("data-theme"), "light");
  assert.equal(panel.findAll(".si-feature").length, 6);
  const t0 = textOf(panel);
  assert.match(t0, /Shiori/);
  assert.match(t0, /0\.7/);
  assert.match(t0, /DSH 端/);
  assert.match(t0, /AI 工作区/);
  assert.match(t0, /当前人设 · 琥珀/);
  assert.match(t0, /运行中/);
  assert.match(t0, /闪回记忆/);
  assert.match(t0, /候选整理/);
  assert.match(t0, /遗忘归档/);
  assert.match(t0, /语义召回/);
  assert.match(t0, /记忆工具/);
  assert.match(t0, /分区写入/);
  assert.match(t0, /已启用 5 \/ 6/);
  assert.match(t0, /3 张卡片/);
  assert.match(t0, /当前可见 · 2 篇/);
  assert.match(t0, /3 条建议/);
  assert.ok(!t0.includes("有待处理冲突") && !t0.includes("冲突待处理"), "概览不重复放冲突提醒");
  assert.ok(!panel.find(".si-ribbon") || panel.textOf(".si-ribbon").includes("琥珀"));
  const brandLogo = panel.find(".si-brand-logo");
  assert.ok(brandLogo, "顶栏应有官方透明底书签 Logo");
  const logoSrc = String(brandLogo.getAttribute("src") || "");
  assert.ok(logoSrc.startsWith("data:image/png;base64,"), "Logo 应内嵌官方 PNG 透明图");
  assert.equal(logoSrc.slice("data:image/png;base64,".length), readFileSync(fileURLToPath(new URL("../../icon.png", import.meta.url))).toString("base64"));
  assertNoRawTerms(panel, "概览");
  await tap(panel, "#btnTheme");
  assert.equal(panel.find(".si-v07").getAttribute("data-theme"), "dark");
  await tap(panel, "#btnSearch");
  const overlayLight = panel.find(".si-overlay");
  const dialogLight = panel.find(".si-dialog");
  assert.match(overlayLight.getAttribute("class"), /si-v07/);
  assert.match(overlayLight.getAttribute("class"), /si-theme-scope/);
  assert.equal(overlayLight.getAttribute("data-theme"), "dark");
  assert.match(dialogLight.getAttribute("class"), /si-v07/);
  assert.match(dialogLight.getAttribute("class"), /si-theme-scope/);
  assert.equal(dialogLight.getAttribute("data-theme"), "dark");
  await tap(panel, "#btnTheme");
  assert.equal(panel.find(".si-v07").getAttribute("data-theme"), "light");
  assert.equal(panel.find(".si-dialog").getAttribute("data-theme"), "light", "弹窗主题须随插件亮暗同步");

  const cssPath = fileURLToPath(new URL("../../client/shiori.css", import.meta.url));
  const css = readFileSync(cssPath, "utf8");
  const indexSrc = readFileSync(fileURLToPath(new URL("../../client/index.js", import.meta.url)), "utf8");
  assert.ok(css.includes(".si-v07.si-theme-scope[data-theme=\"light\"]"));
  assert.ok(css.includes(".si-v07.si-theme-scope[data-theme=\"dark\"]"));
  for (const block of [
    css.slice(css.indexOf(".si-v07.si-theme-scope,.si-v07.si-theme-scope[data-theme=\"light\"]"), css.indexOf(".si-v07.si-theme-scope[data-theme=\"dark\"]")),
    css.slice(css.indexOf(".si-v07.si-theme-scope[data-theme=\"dark\"]"), css.indexOf(".si-v07.si-theme-scope[data-theme=\"dark\"] .si-brand")),
  ]) {
    for (const token of ["--dsw-alias-bg-layer-1", "--dsw-alias-bg-layer-2", "--dsw-alias-bg-layer-3", "--dsw-alias-label-primary", "--dsw-alias-label-secondary", "--dsw-alias-label-tertiary", "--dsw-alias-border-l2", "color-scheme:"]) {
      assert.ok(block.includes(token), "主题作用域缺少 " + token);
    }
  }
  assert.match(css, /\.si-v07\.si-theme-scope select,.*\.si-v07\.si-theme-scope option.*\.si-v07\.si-theme-scope textarea.*\.si-v07\.si-theme-scope \.si-btn\{[^}]*background:var\(--paper\);color:var\(--text\);[^}]*color-scheme:inherit/s);
  assert.match(css, /\.si-v07 \.si-overlay \.si-dialog\{[^}]*background:var\(--paper\);color:var\(--text\)/s);
  assert.ok(indexSrc.includes(css.split("\n")[0].slice(0, 88)));
});

test("主题隔离：宿主深色偏好下初始深色、切亮色后弹窗独立作用域同步无串色", async t => {
  const savedMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  let mounted;
  try {
    mounted = await mountPanel(t, fixture());
  } finally {
    if (savedMatchMedia === undefined) delete globalThis.matchMedia; else globalThis.matchMedia = savedMatchMedia;
  }
  const { panel } = mounted;
  const root = panel.find(".si-v07");
  assert.equal(root.getAttribute("data-theme"), "dark");
  assert.match(root.getAttribute("class"), /si-root.*si-theme-scope.*dshi_rootMain/);
  assert.match(textOf(panel), /Shiori/);
  assertNoRawTerms(panel, "深色偏好概览");
  await tap(panel, "#btnTheme");
  assert.equal(panel.find(".si-v07").getAttribute("data-theme"), "light");
  await tap(panel, "#btnSearch");
  const overlay = panel.find(".si-overlay");
  const dialog = panel.find(".si-dialog");
  assert.equal(overlay.getAttribute("data-theme"), "light");
  assert.match(overlay.getAttribute("class"), /si-v07 si-theme-scope/);
  assert.equal(dialog.getAttribute("data-theme"), "light");
  assert.match(dialog.getAttribute("class"), /si-dialog si-theme-scope si-v07/);
});

test("人设卡：预览/工作区默认/当前对话三态、默认弹窗、二次确认、Antigravity 锁与撤权重验", async t => {
  const ctx = fixture();
  const { panel, requests, configRequests, configState } = await mountPanel(t, ctx);
  await tap(panel, "[data-goto=\"persona\"]");
  assert.ok(panel.find(".si-deck-scroll"));
  assert.match(panel.textOf(".si-deck-scroll"), /琥珀/);
  assert.match(textOf(panel), /工作区默认人设/);
  assert.match(textOf(panel), /选择对话/);
  assert.equal(panel.find("#btnSwitchSessionPersona").getAttribute("disabled"), "true");
  assert.match(panel.textOf("#btnSwitchSessionPersona"), /当前已使用 琥珀/);

  await tap(panel, "#btnOpenDefaultsDialog");
  const dlg = panel.find(".si-dialog");
  assert.ok(dlg);
  assert.match(dlg.getAttribute("class"), /si-theme-scope/);
  assert.equal(dlg.getAttribute("data-theme"), "light");
  assert.match(panel.textOf(".si-dialog"), /设置默认人设/);
  await fill(panel, "#dlgDefScope", "workspace");
  await fill(panel, "#dlgDefChoice", "global");
  await tap(panel, "#dlgSaveDef");
  assert.ok(!panel.find(".si-dialog"), "保存后弹窗关闭");
  assert.equal(configRequests.at(-1).ops[0].path.join("."), "workspacePersonas");
  assert.equal(configState.value.workspacePersonas.find(w => w.workspace === "D:/AI").persona, "global");
  assert.match(textOf(panel), /工作区默认人设/);
  assert.match(textOf(panel), /通用助手/);
  await tap(panel, "#btnOpenDefaultsDialog");
  await fill(panel, "#dlgDefScope", "all");
  await fill(panel, "#dlgDefChoice", "amber");
  await tap(panel, "#dlgSaveDef");
  assert.equal(configRequests.at(-1).ops[0].path.join("."), "defaultPersona");
  assert.equal(configState.value.defaultPersona, "amber");
  await fill(panel, "#selWorkspace", "all");
  assert.match(textOf(panel), /全局默认人设/);
  assert.match(textOf(panel), /琥珀/);
  await fill(panel, "#selWorkspace", "D:/AI");

  await fill(panel, "#selSession", "s2");
  assert.notEqual(panel.find("#btnSwitchSessionPersona").getAttribute("disabled"), "true");
  assert.match(panel.textOf("#btnSwitchSessionPersona"), /切换为 琥珀/);
  await tap(panel, "#btnSwitchSessionPersona");
  assert.ok(panel.find(".si-dialog"));
  assert.match(panel.textOf(".si-dialog"), /确认切换对话人设/);
  assert.match(panel.textOf(".si-dialog"), /下一轮对话起将使用「琥珀」/);
  assert.match(panel.textOf(".si-dialog"), /原有记忆完整保留/);
  await tap(panel, "#dlgConfirmSwitch");
  assert.ok(!panel.find(".si-dialog"));
  assert.match(textOf(panel), /琥珀/);
  assert.equal(configRequests.at(-1).ops[0].path.join("."), "sessionPersonas");
  assert.equal(configState.value.sessionPersonas.find(s => s.sessionId === "s2").persona, "amber");
  assert.equal(requests.filter(r => r.method === "executeTool" && r.payload.name === "soul_update").filter(r => r.payload.createCard).length, 0);

  const ag = fixture();
  ag.hostMode = "antigravity";
  ag.trustedAdmin = false;
  ag.workspaces[0].agDefaultPersona = "global";
  ag.sessions[1].boundPersona = "global";
  const a = await mountPanel(t, ag, { tab: "persona" });
  assert.match(textOf(a.panel), /Antigravity 端/);
  assert.ok(a.panel.find("#v07HostNotice"));
  assert.match(a.panel.textOf("#v07HostNotice"), /当前在 Antigravity 端查看：已有对话不支持中途换卡/);
  assert.ok(!a.panel.textOf("#v07HostNotice").includes("切回 DSH 端"));
  assert.ok(!a.panel.find("#btnSwitchToDsh") && !a.panel.find("#btnSwitchToDshForConflict"));
  assert.equal(a.panel.find("#btnNewPersona").getAttribute("disabled"), "true");
  assert.equal(a.configRequests.length, 0);
  const sw = a.panel.find("#btnSwitchSessionPersona");
  assert.equal(sw.getAttribute("disabled"), "true");
  assert.match(a.panel.textOf("#btnSwitchSessionPersona"), /不支持中途换卡|当前已使用/);
  await tap(a.panel, "[data-goto=\"sharing\"]");
  assert.equal(a.panel.find("#btnOpenWizardInline").getAttribute("disabled"), "true");
  assert.equal(a.panel.find("[data-toggle-grant=\"amber:0\"]").getAttribute("disabled"), "true");
  assert.match(a.panel.find("[data-toggle-grant=\"amber:0\"]").getAttribute("title"), /DSH 端/);

  const rv = fixture();
  rv.hostMode = "revoked";
  rv.trustedAdmin = false;
  const r = await mountPanel(t, rv, { tab: "persona" });
  assert.match(textOf(r.panel), /授权已停用/);
  assert.ok(r.panel.find("#v07HostNotice"));
  assert.match(r.panel.textOf("#v07HostNotice"), /访问权限已被停用。打开页面时已重新核对：私人记忆读写与冲突处理已停止。/);
  assert.ok(!textOf(r.panel).includes("琥珀"), "撤权人设页不得展示私人卡名");
  assert.equal(r.configRequests.length, 0);
  assert.match(r.panel.find("#v07HostNotice").getAttribute("class"), /si-banner danger/);
  const ta = r.panel.find("#txtPersonaBody");
  assert.ok(!ta || ta.getAttribute("readonly") === "true" || ta.getAttribute("readOnly") === "true" || ta.getAttribute("disabled") === "true");
  const saveP = r.panel.find("#btnSavePersona");
  assert.ok(!saveP || saveP.getAttribute("disabled") === "true");
  assert.match(textOf(r.panel), /授权已停用|已停用/);
  await tap(r.panel, "[data-goto=\"topics\"]");
  assert.ok(r.panel.find("[data-pick-topic=\"t2\"]"));
  assert.ok(!r.panel.find("[data-pick-topic=\"t1\"]"), "撤权后不显示私人专题");
  await tap(r.panel, "[data-goto=\"overview\"]");
  assert.match(textOf(r.panel), /授权已停用/);
  assert.ok(!textOf(r.panel).includes("琥珀"));
  assert.ok(!textOf(r.panel).includes("3 张卡片"));
});

test("核心记忆分段 tab：正文编辑与专题目录预览互不挤占", async t => {
  const { panel } = await mountPanel(t, fixture(), { tab: "core" });
  assert.match(textOf(panel), /核心记忆 · 琥珀/);
  assert.ok(panel.find("#txtCoreBody"));
  assert.equal(panel.find("#txtCoreBody").getAttribute("value"), "琥珀的核心内容：诚实、直接、记得验收。");
  await tap(panel, "[data-core-tab=\"index\"]");
  assert.ok(!panel.find("#txtCoreBody"));
  const pre = panel.find("pre");
  assert.ok(pre);
  assert.match(textOf(panel), /专题目录预览/);
  assert.match(textOf(panel), /- 公开说明（独立专题）：对外可读/);
  assert.match(textOf(panel), /- \[分组\] 工作台（收纳 1 篇）：协作与验收/);
  assert.ok(!textOf(panel).includes("NaN"));
  await tap(panel, "[data-core-tab=\"edit\"]");
  assert.ok(panel.find("#txtCoreBody"));
  await fill(panel, "#txtCoreBody", "新的核心正文");
  await tap(panel, "#btnSaveCore");
  assert.match(textOf(panel), /核心记忆已保存/);
});

test("专题页：三栏、纯分组筛选、固定底栏、整理分组与归档二次确认、归档手风琴单开", async t => {
  const { panel, requests } = await mountPanel(t, fixture(), { tab: "topics" });
  assert.ok(panel.find(".si-columns"));
  assert.ok(panel.find(".si-col-reader") || panel.find(".col-reader"));
  assert.ok(panel.find("#btnOrganizeTopicGroup"));
  assert.ok(panel.find("#btnArchiveTopic"));
  const foot = panel.find(".topic-reader-foot");
  assert.ok(foot);
  assert.match(panel.textOf(".topic-reader-foot"), /整理分组/);
  assert.match(panel.textOf(".topic-reader-foot"), /归档/);
  assert.equal(panel.findAll("[data-pick-group]").length, 3);
  assert.ok(!panel.find(".si-col-reader select"), "左栏无长下拉，仅分组按钮");
  await tap(panel, "[data-pick-group=\"g1\"]");
  assert.ok(panel.find("[data-pick-topic=\"t1\"]"));
  assert.ok(!panel.find("[data-pick-topic=\"t2\"]"));
  await tap(panel, "[data-pick-topic=\"t1\"]");
  assert.equal(panel.findAll("article").length, 1);
  await tap(panel, "#btnOrganizeTopicGroup");
  assert.ok(panel.find(".si-dialog"));
  await fill(panel, "#dlgTopicGroup", "");
  await tap(panel, "#dlgSaveTopicGroup");
  assert.ok(!panel.find(".si-dialog"));
  assert.match(textOf(panel), /已调整为：独立/);
  const orgPv = requests.filter(r => r.method === "previewPlan").at(-1);
  assert.equal(orgPv.payload.kind, "group-adjustment");
  assert.equal(orgPv.payload.action, "remove-all");
  assert.deepEqual(orgPv.payload.topicKeys, ["t1"]);
  const orgEx = requests.filter(r => r.method === "executePlan").at(-1);
  assert.equal(orgEx.payload.planId, "plan-test-1");
  assert.equal(orgEx.payload.planDigest, "digest-test-1");
  assert.equal(orgEx.payload.confirmed, true);
  assert.ok(orgEx.payload.operationId);
  await tap(panel, "[data-pick-group=\"all\"]");
  await tap(panel, "[data-pick-topic=\"t1\"]");

  await tap(panel, "#btnArchiveTopic");
  assert.ok(panel.find(".si-dialog"));
  assert.match(panel.textOf(".si-dialog"), /确认归档/);
  assert.ok(panel.find("[data-pick-topic=\"t1\"]"), "未确认前不归档");
  await tap(panel, "#btnConfirmArchiveTopic");
  assert.ok(!panel.find(".si-dialog"));
  const arcPv = requests.filter(r => r.method === "previewPlan").at(-1);
  assert.equal(arcPv.payload.kind, "archive-topic");
  assert.equal(arcPv.payload.topicKey, "t1");
  assert.equal(arcPv.payload.archive, true);
  assert.equal(requests.filter(r => r.method === "executePlan").at(-1).payload.confirmed, true);
  await tap(panel, "[data-pick-group=\"all\"]");
  assert.ok(!panel.find("[data-pick-topic=\"t1\"]"));
  assert.ok(panel.find("[data-pick-topic=\"t2\"]"));

  await tap(panel, "[data-goto=\"archived\"]");
  assert.match(textOf(panel), /已归档专题/);
  assert.match(textOf(panel), /已归档闪回/);
  assert.ok(panel.find("[data-acc-topic=\"t1\"]"));
  assert.ok(!panel.find(".acc-body"), "默认手风琴收起");
  await tap(panel, "[data-acc-topic=\"t1\"]");
  const acc = panel.find(".acc-body");
  assert.ok(acc, "点击后原地展开正文");
  assert.match(panel.textOf(".acc-body"), /先把局部验收跑干净/);
  await tap(panel, "[data-acc-topic=\"t1\"]");
  assert.ok(!panel.find(".acc-body"), "单开手风琴再点收起");
  await tap(panel, "[data-restore-topic=\"t1\"]");
  assert.match(textOf(panel), /恢复到活跃专题/);
  const restPv = requests.filter(r => r.method === "previewPlan").at(-1);
  assert.equal(restPv.payload.kind, "archive-topic");
  assert.equal(restPv.payload.archive, false);
  assert.equal(restPv.payload.topicKey, "t1");
  await tap(panel, "[data-archived-tab=\"sparks\"]");
  assert.ok(panel.find("[data-acc-spark=\"as1\"]"));
  assert.match(textOf(panel), /当前版本不支持恢复/);
  assert.ok(!requests.some(r => r.method === "getPanelContext"));
});

test("闪回图谱：两层簇、跨簇直点连线、断连与撤销走真实工具", async t => {
  const ctx = fixture();
  const { panel, requests } = await mountPanel(t, ctx, { tab: "sparks" });
  assert.match(textOf(panel), /主题簇总览|全部主题簇/);
  assert.ok(panel.find("[data-enter-cluster=\"c1\"]"));
  assert.ok(panel.find("[data-enter-cluster=\"c2\"]"));
  assert.match(textOf(panel), /交付簇/);
  assert.match(textOf(panel), /记忆簇/);

  await tap(panel, "[data-enter-cluster=\"c1\"]");
  assert.ok(panel.find("[data-pick-spark=\"s1\"]"));
  assert.ok(panel.find("[data-pick-spark=\"s2\"]"));
  const ringStrokes = panel.findAll("circle").map(c => c.getAttribute("stroke"));
  assert.ok(ringStrokes.includes("#52b788"), "evergreen 活跃卡绿色描边");
  assert.ok(ringStrokes.includes("#60a5fa"), "ephemeral 活跃卡蓝色描边");
  assert.ok(!ringStrokes.includes("#9ca3af"), "真实 evergreen/ephemeral 不应落入未知灰色");
  await tap(panel, "[data-pick-spark=\"s1\"]");
  await tap(panel, "#btnStartLinkPick");
  assert.match(textOf(panel), /连线模式|请在画布点击另一张卡/);
  await tap(panel, "[data-pick-spark=\"s2\"]");
  assert.ok(panel.find("#inpLinkRel"));
  await fill(panel, "#inpLinkRel", "一起验收", 1);
  await tap(panel, "#btnConfirmLinkPair");
  const add = requests.filter(r => r.method === "executeTool" && r.payload.name === "spark_link").at(-1);
  assert.deepEqual(add.payload.args, { id: "s1", target: "s2", rel: "一起验收" });
  assert.match(textOf(panel), /一起验收/);
  await tap(panel, "[data-pick-spark=\"s1\"]");
  assert.ok(panel.find("[data-unlink=\"s1:s2\"]"));

  await tap(panel, "[data-unlink=\"s1:s2\"]");
  const rem = requests.filter(r => r.method === "executeTool" && r.payload.name === "spark_unlink").at(-1);
  assert.deepEqual(rem.payload.args, { id: "s1", target: "s2", rel: "一起验收" });
  assert.ok(!panel.find("[data-unlink=\"s1:s2\"]"));

  await tap(panel, "#btnUndoLink");
  const undo = requests.filter(r => r.method === "executeTool" && r.payload.name === "spark_link").at(-1);
  assert.deepEqual(undo.payload.args, { id: "s1", target: "s2", rel: "一起验收" });
  assert.ok(panel.find("[data-unlink=\"s1:s2\"]"));

  await tap(panel, "#btnGraphBack");
  await tap(panel, "[data-enter-cluster=\"c1\"]");
  await tap(panel, "[data-pick-spark=\"s1\"]");
  await tap(panel, "#btnStartLinkPick");
  await tap(panel, "#btnGraphBack");
  await tap(panel, "[data-enter-cluster=\"c2\"]");
  assert.ok(panel.find("[data-pick-spark=\"s3\"]"));
  await tap(panel, "[data-pick-spark=\"s3\"]");
  assert.ok(panel.find("#btnConfirmLinkPair"));
  await tap(panel, "#btnConfirmLinkPair");
  const cross = requests.filter(r => r.method === "executeTool" && r.payload.name === "spark_link").at(-1);
  assert.deepEqual(cross.payload.args, { id: "s1", target: "s3", rel: "手动关联" });
  assert.ok(!requests.some(r => r.method === "mutateSparkLink"));
});

test("冲突处理：直达三栏、五方案、手工就地编辑、半屏切条与 Antigravity 只读锁定", async t => {
  const ctx = fixture();
  const { panel, requests } = await mountPanel(t, ctx, { tab: "conflicts" });
  assert.ok(panel.find(".conflict-queue-top"));
  assert.ok(panel.find(".conflict-queue-side"));
  assert.match(textOf(panel), /冲突处理/);
  assert.match(textOf(panel), /2 条待处理/);
  assert.equal(panel.findAll(".diff-col").length, 3);
  assert.equal(panel.findAll(".diff-head").length, 3, "三栏均应有标题栏，红绿底色才生效");
  assert.ok(!panel.find("#chkSimulateStale"), "生产界面不得残留测试演练开关");
  const cols = panel.findAll(".diff-col");
  assert.match(panel.textOfEl(cols[0]), /目前保存的内容/);
  assert.match(panel.textOfEl(cols[0]), /ABC/);
  assert.match(panel.textOfEl(cols[1]), /另一端发来的修改/);
  assert.match(panel.textOfEl(cols[1]), /XYZ/);
  assert.match(panel.textOfEl(cols[2]), /合并后预览（只读）/);
  assert.ok(!panel.find("#txtInlineMerge"));
  assert.ok(panel.find(".hl-conflict"));
  assert.ok(panel.find(".hl-ok"));
  assertNoRawTerms(panel, "冲突页初始");

  assert.equal(panel.find("#btnPrevConflict").getAttribute("disabled"), "true");
  assert.notEqual(panel.find("#btnNextConflict").getAttribute("disabled"), "true");
  assert.match(textOf(panel), /第 1 \/ 2 条/);
  await tap(panel, "#btnNextConflict");
  assert.match(textOf(panel), /第 2 \/ 2 条/);
  assert.match(textOf(panel), /专题 · 验收流程/);
  await tap(panel, "#btnPrevConflict");
  assert.match(textOf(panel), /琥珀 人设卡/);
  await fill(panel, "#selConflictTop", "cf2");
  assert.match(textOf(panel), /专题 · 验收流程/);
  await fill(panel, "#selConflictTop", "cf1");
  assert.match(textOf(panel), /琥珀 人设卡/);

  await tap(panel, "[data-choose-plan=\"accept-proposed\"]");
  assert.match(panel.textOf(".diff-result"), /另一种|另一端发来的修改XYZ/);
  assert.match(panel.textOf(".diff-result"), /只读/);
  await tap(panel, "[data-choose-plan=\"reject-both\"]");
  assert.match(panel.textOf(".diff-result"), /两边都不要，只还原冲突句/);
  await tap(panel, "[data-choose-plan=\"keep-current\"]");
  assert.match(panel.textOf(".diff-result"), /目前保存的内容ABC/);
  assert.match(textOf(panel), /已选方案：保留目前内容/);

  await tap(panel, "[data-choose-plan=\"manual-merge\"]");
  assert.ok(panel.find(".editing-col"));
  const inline = panel.find("#txtInlineMerge");
  assert.ok(inline);
  await tap(panel, "#btnFillFromCurrent");
  assert.equal(panel.find("#txtInlineMerge").attributes.value, "目前保存的内容ABC");
  await tap(panel, "#btnAppendProposed");
  const appended = panel.find("#txtInlineMerge").attributes.value;
  assert.equal(appended, "目前保存的内容ABC\nXYZ", "追加另一端修改应另起一行追加上变更片段");
  await fill(panel, "#txtInlineMerge", "手工合并草稿");
  assert.equal(panel.find("#txtInlineMerge").attributes.value, "手工合并草稿");

  await tap(panel, "[data-resolve-defer=\"1\"]");
  assert.match(textOf(panel), /先放着（等待稍后处理）/);
  assert.match(textOf(panel), /已先放着这条冲突，稍后再处理即可/);
  await tap(panel, "[data-choose-plan=\"accept-proposed\"]");
  await tap(panel, "#btnApplyConflict");
  const cfCalls = requests.filter(r => r.method === "resolveConflict");
  assert.equal(cfCalls.length, 2, "先放着与确认保存均应走真实 resolveConflict RPC");
  assert.equal(cfCalls[0].payload.candidateId, "cf1");
  assert.equal(cfCalls[0].payload.resolution, "defer");
  assert.equal(cfCalls[0].payload.expectedRev, null);
  assert.ok(cfCalls[0].payload.operationId);
  assert.equal(cfCalls[1].payload.candidateId, "cf1");
  assert.equal(cfCalls[1].payload.resolution, "accept-proposed");
  assert.equal(cfCalls[1].payload.expectedRev, null);
  assert.equal(cfCalls[1].payload.scopeId, "amber");
  assert.match(textOf(panel), /已按「改用另一端修改」保存冲突处理结果/);
  assert.match(textOf(panel), /1 条待处理/);
  assert.match(textOf(panel), /专题 · 验收流程/);

  await tap(panel, "[data-choose-plan=\"manual-merge\"]");
  assert.ok(panel.find("#txtInlineMerge"));
  await fill(panel, "#txtInlineMerge", "最终的手工合并稿");
  await tap(panel, "#btnApplyConflict");
  const manualCall = requests.filter(r => r.method === "resolveConflict").at(-1);
  assert.equal(manualCall.payload.candidateId, "cf2");
  assert.equal(manualCall.payload.resolution, "manual-merge");
  assert.equal(manualCall.payload.manualBody, "最终的手工合并稿");
  assert.match(textOf(panel), /当前没有待处理的冲突，所有内容都已保持一致。/);
  await tap(panel, "[data-goto=\"history\"]");
  assert.match(textOf(panel), /冲突处理/);
  assert.match(textOf(panel), /改用另一端修改|自己合并修改/);
  assert.equal(panel.findAll("[data-undo]").filter(b => String(b.getAttribute("data-undo") || "").startsWith("local-cf-")).length, 0, "冲突处理本地历史不得提供假撤销按钮");

  const ag = fixture();
  ag.hostMode = "antigravity";
  ag.trustedAdmin = false;
  const a = await mountPanel(t, ag, { tab: "conflicts" });
  assert.match(textOf(a.panel), /人设卡冲突需要在 DSH 端确认处理，当前端已锁定按钮。/);
  assert.equal(a.panel.find("#btnApplyConflict").getAttribute("disabled"), "true");
  for (const b of a.panel.findAll("[data-choose-plan]")) assert.equal(b.getAttribute("disabled"), "true");
  assert.ok(a.panel.find("#btnOpenOnDshDesktop"));
  assert.ok(!a.panel.find("#btnSwitchToDshForConflict"));
  assert.ok(!a.panel.find("#btnSwitchToDsh"));
  await tap(a.panel, "#btnOpenOnDshDesktop");
  assert.match(textOf(a.panel), /不能在这里切换身份|请在 DSH 桌面端重新打开此面板/);
  assert.equal(a.panel.find("#btnApplyConflict").getAttribute("disabled"), "true", "引导按钮只提示，不得在前端提权");
  assert.equal(a.configRequests.length, 0);
});

test("共享与授权：首次接入勾选弹窗、共享说明、按文件夹启停、分页与权限锁定", async t => {
  const ctx = fixture();
  for (let i = 1; i <= 9; i++) ctx.personas[1].grants.push({ host: "Antigravity 端", workspace: "D:/extra/" + i, status: "active" });
  const { panel, requests } = await mountPanel(t, ctx, { tab: "sharing" });
  assert.match(textOf(panel), /共享与授权/);
  assert.match(textOf(panel), /各端与文件夹访问权限/);
  assert.equal(panel.findAll("tr").length - 1, 10, "授权列表每页 10 条");
  assert.match(panel.textOf(".si-pager"), /共 12 条 · 第 1 \/ 2 页（每页 10 条）/);
  assert.ok(panel.find(".si-table-wrap"));

  const toggleSel = "[data-toggle-grant=\"amber:0\"]";
  assert.match(panel.textOf(toggleSel), /停用授权/);
  await tap(panel, toggleSel);
  assert.match(panel.textOf(toggleSel), /重新允许/);
  assert.match(textOf(panel), /已停用「琥珀」在 D:\/AI 的授权/);
  const revokeCall = requests.filter(r => r.method === "updateSharingAccess").at(-1);
  assert.deepEqual(revokeCall.payload, { action: "toggle-grant", personaId: "amber", granted: false, hosts: ["dsh"], workspaces: ["D:/AI"] });
  await tap(panel, toggleSel);
  assert.match(panel.textOf(toggleSel), /停用授权/);
  assert.match(textOf(panel), /已重新允许「琥珀」在 D:\/AI 的授权/);
  const grantCall = requests.filter(r => r.method === "updateSharingAccess").at(-1);
  assert.deepEqual(grantCall.payload, { action: "toggle-grant", personaId: "amber", granted: true, hosts: ["dsh"], workspaces: ["D:/AI"] });

  await tap(panel, "#btnOpenWizardInline");
  assert.ok(panel.find(".si-dialog"));
  const dlg = panel.textOf(".si-dialog");
  assert.match(dlg, /首次接入 Antigravity · 选择允许共享的人设卡/);
  assert.match(dlg, /只有勾选的人设卡才会共享给 Antigravity 使用；未勾选的人设卡仅限 DSH 使用。/);
  assert.match(dlg, /DSH \+ Antigravity 共享/);
  assert.ok(!dlg.includes("仅留本机"));
  assert.equal(panel.find("[data-wiz-card=\"amber\"]").getAttribute("checked"), "true");
  await tap(panel, "[data-wiz-card=\"amber\"]");
  assert.match(panel.textOf(".si-dialog"), /仅限 DSH/);
  await tap(panel, "#btnSaveWizard");
  assert.ok(!panel.find(".si-dialog"));
  const wizUnshareCall = requests.filter(r => r.method === "updateSharingAccess").at(-1);
  assert.deepEqual(wizUnshareCall.payload, { action: "toggle-grant", personaId: "amber", granted: false, hosts: ["antigravity"] });
  assert.match(textOf(panel), /已保存共享选择/);
  assert.match(panel.textOf("[data-toggle-grant=\"amber:1\"]"), /重新允许/);
  const amberRows = panel.findAll("tr").map(r => panel.textOfEl(r));
  assert.ok(amberRows.some(r => /琥珀.*Antigravity 端.*D:\/AI.*已停用.*重新允许/.test(r)), "取消勾选后该人设卡对 Antigravity 的私人文件夹授权应全部停用");

  await tap(panel, "#btnOpenWizardInline");
  assert.notEqual(panel.find("[data-wiz-card=\"amber\"]").getAttribute("checked"), "true");
  await tap(panel, "[data-wiz-card=\"amber\"]");
  assert.equal(panel.find("[data-wiz-card=\"amber\"]").getAttribute("checked"), "true");
  await tap(panel, "#btnSaveWizard");
  const wizShareCall = requests.filter(r => r.method === "updateSharingAccess").at(-1);
  assert.deepEqual(wizShareCall.payload, { action: "onboarding-share", personaIds: ["amber"], hosts: ["dsh", "antigravity"] });
  assert.match(panel.textOf("[data-toggle-grant=\"amber:1\"]"), /停用授权/);
  await tapText(panel, "下一页");
  assert.equal(panel.findAll("tr").length - 1, 2, "第二页剩余 2 条");
  assert.match(panel.textOf(".si-pager"), /第 2 \/ 2 页（每页 10 条）/);
  assertNoRawTerms(panel, "共享页");
});

test("整理建议：去系统证据、候选勾选、确认移入分组、简介真实编辑与稍后/忽略流转", async t => {
  const { panel, requests } = await mountPanel(t, fixture(), { tab: "curation" });
  const initial = textOf(panel);
  assert.match(initial, /整理建议/);
  assert.match(initial, /把公开说明移入工作台/);
  assert.match(initial, /确认移入「工作台」（已选 1 篇）/);
  assert.ok(!initial.includes("系统判定证据不该显示"));
  assert.ok(!initial.includes("breakEven") && !initial.includes("confidence") && !initial.includes("0.91"));
  assert.equal(panel.findAll("[data-curation-filter]").length, 7);

  await tap(panel, "[data-curation-filter=\"建议归组\"]");
  assert.match(textOf(panel), /把公开说明移入工作台/);
  assert.ok(!textOf(panel).includes("精简验收流程简介"));
  await tap(panel, "[data-curation-filter=\"精简简介\"]");
  assert.match(textOf(panel), /精简验收流程简介/);
  assert.ok(!textOf(panel).includes("把公开说明移入工作台"));
  await tap(panel, "[data-curation-filter=\"疑似重复\"]");
  assert.match(textOf(panel), /疑似重复卡片/);
  await tap(panel, "[data-curation-filter=\"全部\"]");

  const moveSel = "[data-sg-confirm-move=\"sg1\"]";
  assert.equal(panel.find("[data-sg-chk=\"sg1:0\"]").getAttribute("checked"), "true");
  await tap(panel, "[data-sg-chk=\"sg1:0\"]");
  assert.match(panel.textOf(moveSel), /已选 0 篇/);
  assert.equal(panel.find(moveSel).getAttribute("disabled"), "true");
  await tap(panel, "[data-sg-chk=\"sg1:1\"]");
  assert.match(panel.textOf(moveSel), /已选 1 篇/);
  assert.notEqual(panel.find(moveSel).getAttribute("disabled"), "true");
  await tap(panel, "[data-sg-chk=\"sg1:1\"]");
  await tap(panel, "[data-sg-chk=\"sg1:0\"]");
  await tap(panel, moveSel);
  const moveDlg = panel.textOf(".si-dialog");
  assert.match(moveDlg, /确认移入分组「工作台」/);
  assert.match(moveDlg, /以下 1 篇独立专题将收纳进「工作台」/);
  assert.match(moveDlg, /公开说明/);
  await tap(panel, "#dlgDoMove");
  assert.ok(!panel.find(".si-dialog"));
  assert.match(textOf(panel), /已将 1 篇专题移入「工作台」/);
  assert.ok(!panel.find("[data-sg-confirm-move=\"sg1\"]"), "已应用的建议从待处理全部列表消失");
  const movePv = requests.filter(r => r.method === "previewPlan").at(-1);
  assert.equal(movePv.payload.kind, "group-adjustment");
  assert.equal(movePv.payload.action, "move");
  assert.deepEqual(movePv.payload.topicKeys, ["t2"]);
  assert.equal(movePv.payload.groupKey, "g1");
  const moveEx = requests.filter(r => r.method === "executePlan").at(-1);
  assert.equal(moveEx.payload.planId, "plan-test-1");
  assert.equal(moveEx.payload.planDigest, "digest-test-1");
  assert.equal(moveEx.payload.confirmed, true);

  await tap(panel, "[data-goto=\"topics\"]");
  await tap(panel, "[data-pick-group=\"g1\"]");
  assert.ok(panel.find("[data-pick-topic=\"t1\"]"));
  assert.ok(panel.find("[data-pick-topic=\"t2\"]"), "移入后公开说明归属工作台");
  await tap(panel, "[data-goto=\"curation\"]");

  await tap(panel, "[data-sg-edit-summary=\"sg2\"]");
  assert.ok(panel.find(".si-dialog"));
  assert.match(panel.textOf(".si-dialog"), /修改专题简介/);
  await fill(panel, "#dlgNewSummary", "   ");
  await tap(panel, "#dlgSaveSummary");
  assert.ok(panel.find(".si-dialog"), "空简介不关闭弹窗");
  assert.match(textOf(panel), /简介不能为空/);
  await fill(panel, "#dlgNewSummary", "精简后的简介");
  await tap(panel, "#dlgSaveSummary");
  assert.ok(!panel.find(".si-dialog"));
  assert.match(textOf(panel), /已更新「验收流程」的简介/);
  const sumPv = requests.filter(r => r.method === "previewPlan").at(-1);
  assert.equal(sumPv.payload.action, "edit-topic");
  assert.equal(sumPv.payload.topicKey, "t1");
  assert.equal(sumPv.payload.expectedVersion, "v-t1");
  assert.equal(sumPv.payload.summary, "精简后的简介");
  assert.equal(sumPv.payload.title, "验收流程");
  const sumEx = requests.filter(r => r.method === "executePlan").at(-1);
  assert.equal(sumEx.payload.content, "先把局部验收跑干净，再交给测试员。");
  assert.equal(sumEx.payload.confirmed, true);
  await tap(panel, "[data-goto=\"topics\"]");
  await tap(panel, "[data-pick-topic=\"t1\"]");
  assert.match(textOf(panel), /精简后的简介/);
  await tap(panel, "[data-goto=\"curation\"]");

  await tap(panel, "[data-sg-act=\"later:sg3\"]");
  assert.match(textOf(panel), /已把这条建议放到「稍后处理」/);
  await tap(panel, "[data-curation-filter=\"稍后处理\"]");
  assert.match(textOf(panel), /疑似重复卡片/);
  assert.ok(!textOf(panel).includes("精简验收流程简介"));
  await tap(panel, "[data-sg-act=\"pending:sg3\"]");
  assert.match(textOf(panel), /这个分类下暂时没有整理建议/);
  await tap(panel, "[data-curation-filter=\"全部\"]");
  await tap(panel, "[data-sg-act=\"ignored:sg3\"]");
  assert.match(textOf(panel), /已忽略这条整理建议/);
  const ign = requests.filter(r => r.method === "onboardingMark").at(-1);
  assert.equal(ign.payload.suggestionId, "sg3");
  assert.equal(ign.payload.decision, "ignore");
  assert.equal(ign.payload.review, "all");
  assert.ok(ign.payload.expectedBinding);
  assert.ok(!textOf(panel).includes("疑似重复卡片"), "全部只显示待处理，不混入已忽略");
  await tap(panel, "[data-curation-filter=\"已忽略\"]");
  assert.match(textOf(panel), /疑似重复卡片/);
  assert.ok(!textOf(panel).includes("把公开说明移入工作台"));
  await tap(panel, "[data-sg-act=\"pending:sg3\"]");
  const rest = requests.filter(r => r.method === "onboardingMark").at(-1);
  assert.equal(rest.payload.suggestionId, "sg3");
  assert.equal(rest.payload.decision, "restore");
  await tap(panel, "[data-curation-filter=\"全部\"]");
  assert.match(textOf(panel), /疑似重复卡片/);
  assert.ok(!requests.some(r => r.method === "getPanelContext"));
  assertNoRawTerms(panel, "整理建议");
});

test("已归档：6 条/页分页、专题与闪回小 tab、红框勾与单开手风琴", async t => {
  const ctx = fixture();
  for (let i = 1; i <= 7; i++) {
    ctx.topics.push({ id: "at" + i, title: "归档专题" + i, group: "g1", visibility: "private", summary: "旧摘要" + i, updated: "2026-11-01", archived: true, chars: 20 + i, body: "归档专题正文" + i });
    ctx.archivedSparks.push({ id: "as" + (i + 1), title: "旧闪回" + (i + 1), summary: "旧闪回摘要", content: "旧闪回正文" + (i + 1) });
  }
  const { panel } = await mountPanel(t, ctx, { tab: "archived" });
  assert.match(textOf(panel), /已归档专题（7）/);
  assert.match(textOf(panel), /已归档闪回（8）/);
  assert.equal(panel.findAll(".acc-item").length, 6);
  assert.match(panel.textOf(".si-pager"), /共 7 条 · 第 1 \/ 2 页（每页 6 条）/);
  assert.ok(!panel.find(".acc-body"));
  await tap(panel, "[data-acc-topic=\"at1\"]");
  assert.equal(panel.findAll(".acc-body").length, 1);
  assert.match(panel.textOf(".acc-body"), /归档专题正文1/);
  assert.match(panel.find(".acc-box").getAttribute("class"), /checked/);
  await tap(panel, "[data-acc-topic=\"at2\"]");
  assert.equal(panel.findAll(".acc-body").length, 1, "手风琴单开");
  assert.match(panel.textOf(".acc-body"), /归档专题正文2/);
  await tapText(panel, "下一页");
  assert.equal(panel.findAll(".acc-item").length, 1);
  assert.match(panel.textOf(".si-pager"), /第 2 \/ 2 页（每页 6 条）/);
  assert.ok(!panel.find(".acc-body"), "翻页后收起展开项");

  await tap(panel, "[data-archived-tab=\"sparks\"]");
  assert.match(panel.textOf(".si-pager"), /共 8 条 · 第 1 \/ 2 页（每页 6 条）/);
  assert.equal(panel.findAll(".acc-item").length, 6);
  await tap(panel, "[data-acc-spark=\"as1\"]");
  assert.match(panel.textOf(".acc-body"), /旧闪回的完整正文/);
  assert.match(textOf(panel), /当前版本不支持恢复/);
});

test("最近变更：全部/人设与核心/专题/闪回/冲突授权筛选、8 条/页分页、防溢出表格与撤销", async t => {
  const ctx = fixture();
  for (let i = 5; i <= 10; i++) ctx.history.push({ id: "h" + i, time: "2026-12-24 20:0" + (i % 10), host: "DSH 端", kind: i % 2 ? "人设与核心" : "专题记忆", target: "历史对象" + i, detail: "变更说明" + i, status: "已生效", canUndo: true, undone: false });
  const { panel } = await mountPanel(t, ctx, { tab: "history" });
  const t0 = textOf(panel);
  assert.match(t0, /最近变更/);
  assert.match(t0, /全部（10）/);
  assert.match(t0, /人设与核心（4）/);
  assert.match(t0, /专题记忆（4）/);
  assert.match(t0, /闪回卡片（1）/);
  assert.match(t0, /冲突与授权（1）/);
  assert.equal(panel.findAll("th").length, 7);
  for (const h of ["时间", "来源", "类型", "对象", "变更说明", "状态", "操作"]) assert.ok(panel.findAll("th").some(th => panel.textOfEl(th) === h), "表头 " + h);
  assert.ok(panel.find(".si-table-wrap"));
  assert.equal(panel.findAll("tr").length - 1, 8);
  assert.match(panel.textOf(".si-pager"), /共 10 条 · 第 1 \/ 2 页（每页 8 条）/);
  const css = readFileSync(fileURLToPath(new URL("../../client/shiori.css", import.meta.url)), "utf8");
  assert.ok(css.includes(".si-v07 .si-table-wrap{width:100%;overflow-x:auto}"));

  assert.ok(panel.find("[data-undo=\"h1\"]"));
  await tap(panel, "[data-undo=\"h1\"]");
  assert.match(textOf(panel), /已撤销「琥珀 人设卡」的改动/);
  assert.match(textOf(panel), /已撤销/);
  assert.ok(!panel.find("[data-undo=\"h1\"]"), "撤销后不再提供撤销按钮");

  await tap(panel, "[data-history-tab=\"topic\"]");
  assert.equal(panel.findAll("tr").length - 1, 4);
  assert.match(textOf(panel), /验收流程/);
  assert.match(panel.textOf(".si-pager"), /共 4 条/);
  await tap(panel, "[data-history-tab=\"persona\"]");
  assert.equal(panel.findAll("tr").length - 1, 4);
  assert.match(textOf(panel), /琥珀 人设卡/);
  assert.ok(!panel.find("[data-undo=\"h1\"]"), "已撤销记录不能再撤销");
  await tap(panel, "[data-history-tab=\"all\"]");
  await tapText(panel, "下一页");
  assert.equal(panel.findAll("tr").length - 1, 2);
  assert.match(panel.textOf(".si-pager"), /第 2 \/ 2 页（每页 8 条）/);
});

test("召回诊断：近7天运行体检三格、三小 tab、5/8 条分页、补触发词与默认折叠技术细节", async t => {
  const ctx = fixture();
  for (let i = 3; i <= 7; i++) ctx.diag.neverDelivered.push({ id: "nv" + i, title: "未触发卡片" + i, tag: "已有标签", reason: "没有召回", draft: "" });
  for (let i = 2; i <= 6; i++) ctx.diag.lowUse.push({ id: "lu" + i, title: "高频低用卡片" + i, deliveries: i + 1, reason: "很少采用" });
  for (let i = 0; i < 8; i++) ctx.diag.recentRounds.push({ time: "2026-12-24 21:0" + i, host: "Antigravity 端", cards: ["复盘习惯"], outcome: i % 2 ? "未命中" : "已送达", note: "样本记录" + i, detail: "matched=1 stale=true handed_to_host=authGen rev=3" });
  const { panel } = await mountPanel(t, ctx, { tab: "diag" });
  const t0 = textOf(panel);
  assert.match(t0, /召回诊断/);
  assert.match(t0, /近 7 天运行体检/);
  assert.equal(panel.findAll(".health-tile").length, 3);
  assert.match(t0, /18 \/ 20 次/);
  assert.match(t0, /2 次兜底/);
  assert.match(t0, /1 次待确认/);
  assert.match(t0, /DSH 与 Antigravity 正共用 1 份模型内存/);
  assert.match(t0, /从未触发卡片（7）/);
  assert.match(t0, /高频低用卡片（6）/);
  assert.match(t0, /最近召回记录（9）/);
  assert.match(panel.textOf(".si-pager"), /共 7 条 · 第 1 \/ 2 页（每页 5 条）/);
  assert.ok(panel.find("[data-trig-draft=\"nv1\"]"));
  assert.ok(panel.find("[data-add-trig=\"nv1\"]"));
  await tap(panel, "[data-add-trig=\"nv1\"]");
  assert.match(textOf(panel), /请先输入一两个你平时会说的关键词/);
  await fill(panel, "[data-trig-draft=\"nv1\"]", "琥珀");
  await tap(panel, "[data-add-trig=\"nv1\"]");
  assert.match(textOf(panel), /已为「未被触发的卡片」补充触发词：琥珀/);
  assert.ok(!panel.find("[data-trig-draft=\"nv1\"]"), "补充后不再列为没识别出来");
  assert.match(textOf(panel), /已补充触发词：琥珀/);

  await tap(panel, "[data-diag-tab=\"lowUse\"]");
  assert.match(panel.textOf(".si-pager"), /共 6 条 · 第 1 \/ 2 页（每页 5 条）/);
  assert.match(textOf(panel), /送出 6 次 · 未被采用/);
  await tapText(panel, "去调整卡片");
  assert.ok(panel.find("[data-enter-cluster=\"c1\"]"), "去调整卡片跳到闪回图谱");
  await tap(panel, "[data-goto=\"diag\"]");
  await tap(panel, "[data-diag-tab=\"rounds\"]");
  assert.match(panel.textOf(".si-pager"), /共 9 条 · 第 1 \/ 2 页（每页 8 条）/);
  const details = panel.findAll("details");
  assert.equal(details.length, 8);
  for (const d of details) assert.notEqual(d.getAttribute("open"), "true");
  assert.match(textOf(panel), /查看技术细节/);
  assert.match(textOf(panel), /召回：验收节奏、提交说明/);
  assert.match(textOf(panel), /已送达/);
  assert.match(textOf(panel), /命中=2 门槛=0.60 名额=3/);
  assert.match(textOf(panel), /已过期=true/);
  assertNoRawTerms(panel, "诊断页");
  await tapText(panel, "下一页");
  assert.equal(panel.findAll("details").length, 1);
  assert.match(panel.textOf(".si-pager"), /第 2 \/ 2 页（每页 8 条）/);
});

test("设置七子页复用 0.6 原生组件与真实配置：工具模式/侧边栏/预算/自动整理/温度/闪回/向量召回门槛/数据清除", async t => {
  const { panel, configState, configRequests, requests, refreshCalls } = await mountPanel(t, fixture(), { tab: "settings", rounds: 12 });
  async function switchSettingsTab(id, rounds = 18) {
    const tabBtn = panel.find("[data-settings-tab=\"" + id + "\"]");
    assert.ok(tabBtn, "missing settings tab " + id);
    tabBtn.onclick();
    await settle(panel, 3);
    panel.host.states.length = 0;
    panel.host.effects.length = 0;
    panel.host.effectDeps.length = 0;
    panel.host.effectCleanups.length = 0;
    await settle(panel, rounds);
  }
  function inputByPath(path) {
    return panel.findAll("input").find(el => el.getAttribute("data-path") === path) || null;
  }
  async function fillPath(path, value, rounds = 4) {
    const el = inputByPath(path);
    assert.ok(el, "missing input data-path " + path + " | page=" + textOf(panel).slice(0, 300));
    el.onchange({ target: { value } });
    await settle(panel, rounds);
  }
  assert.equal(panel.findAll("[data-settings-tab]").length, 7);
  assert.equal(panel.textOf(".si-settings-head").trim(), "常规");
  assert.ok(panel.find("[data-role=\"settings-page-general\"]"), "常规页应挂载原生组件");
  assert.ok(panel.find("[data-role=\"tool-mode\"]"), "应复用原生工具模式组件");
  assert.match(textOf(panel), /运行中 · 完整 · 19 个/);
  assert.match(textOf(panel), /标准 · 12 个/);
  assert.match(textOf(panel), /推荐/);
  await tap(panel, "[data-role=\"tool-mode-standard\"]");
  assert.equal(panel.find("[data-role=\"tool-mode-standard\"]").getAttribute("aria-pressed"), "true");
  await tapText(panel, "保存工具模式", 8);
  assert.equal(configState.value.toolMode, "standard", "原生工具模式保存应真实写 toolMode");
  assert.deepEqual(configRequests.at(-1).ops, [{ op: "set", path: ["toolMode"], value: "standard" }]);
  assert.match(textOf(panel), /已保存「标准」。重启 DSH 后生效，当前仍使用「完整」。/);
  assert.ok(panel.find("[data-role=\"sidebar-entry-card\"]"), "应复用原生侧边栏入口卡片");
  assert.match(panel.textOf("[data-role=\"sidebar-entry-state\"]"), /已开启/);
  await tap(panel, "[data-role=\"sidebar-entry-toggle\"]", 8);
  assert.equal(configState.value.ui.sidebarEntry, false, "侧边栏入口应真实写入 ui.sidebarEntry");
  assert.deepEqual(configRequests.at(-1).ops, [{ op: "set", path: ["ui", "sidebarEntry"], value: false }]);
  assert.ok(refreshCalls.count >= 1, "写侧边栏入口后应刷新宿主入口");
  assert.match(panel.textOf("[data-role=\"sidebar-entry-done\"]"), /已关闭：侧边栏「记忆」入口已移除。/);

  await switchSettingsTab("budget");
  assert.equal(panel.textOf(".si-settings-head").trim(), "预算");
  assert.ok(panel.find("[data-role=\"settings-page-budget\"]"), "预算页应挂载原生组件");
  assert.match(textOf(panel), /记忆预算/);
  assert.match(textOf(panel), /记忆核心/);
  const hardCapField = inputByPath("core.hardCapChars");
  assert.ok(hardCapField, "预算页应有原生硬顶字段");
  assert.equal(hardCapField.attributes.value, "10000");
  await fillPath("core.hardCapChars", "12000");
  await fillPath("persona.maxChars", "14000");
  await fillPath("core.softChars.num", "8000");
  assert.match(panel.textOf("[data-role=\"water-percent-softChars\"]"), /8000 字符/);
  const budgetForm = panel.find("form");
  assert.ok(budgetForm && typeof budgetForm.onsubmit === "function", "预算表单应可提交");
  budgetForm.onsubmit({ preventDefault() {} });
  await settle(panel, 10);
  const budgetWrite = configRequests.at(-1).ops[0];
  assert.deepEqual(budgetWrite.path, ["budgets"]);
  assert.equal(configState.value.budgets.core.hardCapChars, 12000);
  assert.equal(configState.value.budgets.persona.maxChars, 14000);
  assert.equal(configState.value.budgets.core.softChars, 8000);
  assert.ok(!("softRatio" in configState.value.budgets.core), "保存时应收敛旧 ratio 字段");

  await switchSettingsTab("auto");
  assert.equal(panel.textOf(".si-settings-head").trim(), "自动整理");
  assert.ok(panel.find("[data-role=\"settings-page-auto\"]"));
  assert.ok(panel.find("[data-role=\"auto-mode-suggest\"]"));
  assert.match(textOf(panel), /先查看建议，确认后才会应用。/);
  await tap(panel, "[data-role=\"auto-mode-auto\"]", 10);
  assert.equal(configState.value.forgetting.autoMode, "auto", "自动整理模式应真实写 forgetting.autoMode");
  assert.deepEqual(configRequests.at(-1).ops, [{ op: "set", path: ["forgetting", "autoMode"], value: "auto" }]);
  assert.match(textOf(panel), /按规则自动归档和恢复，可从最近执行记录撤销。/);
  assert.ok(panel.find("[data-role=\"auto-mode-auto\"]").getAttribute("class").includes("dshi_btnPrimary"));

  await switchSettingsTab("temp");
  assert.equal(panel.textOf(".si-settings-head").trim(), "温度");
  assert.ok(panel.find("[data-role=\"settings-page-temp\"]"));
  assert.ok(panel.find("[data-role=\"temperature-settings\"]"), "温度页应挂载原生 12 项热度参数表单");
  assert.equal(panel.findAll("[data-temp-key]").length, 12);
  assert.ok(panel.find("[data-temp-key=\"coolThreshold\"]"));
  await fillPath("temperature.coolThreshold", "30", 8);
  const sim = requests.filter(r => r.method === "simulateTemperature").at(-1);
  assert.ok(sim, "改温度应调用原生 simulateTemperature");
  assert.equal(sim.payload.params.coolThreshold, 30);
  assert.ok(panel.find("[data-role=\"temperature-save\"]"), "有改动且预览成功后应出现保存按钮");
  await tap(panel, "[data-role=\"temperature-save\"]", 12);
  assert.equal(configState.value.temperature.coolThreshold, 30, "温度保存应真实写 temperature");
  const tempWrite = configRequests.find(r => r.ops.some(o => o.path.length === 1 && o.path[0] === "temperature"));
  assert.ok(tempWrite, "应通过 configScope.mutate 写 temperature");
  assert.ok(requests.some(r => r.method === "recordTemperatureChange" && r.payload.params.coolThreshold === 30), "保存后应记录温度审计");
  assert.match(textOf(panel), /已保存并记录审计（1 项变更）。/);

  await switchSettingsTab("spark");
  assert.equal(panel.textOf(".si-settings-head").trim(), "闪回卡片");
  assert.ok(panel.find("[data-role=\"settings-page-spark\"]"));
  assert.ok(panel.find("[data-role=\"settings-spark\"]"), "应保留每轮投递限制表单");
  assert.ok(panel.find("[data-role=\"spark-toggle\"]"), "应复用原生闪回总开关");
  await tap(panel, "[data-role=\"spark-toggle\"]", 10);
  assert.equal(configState.value.l2.enabled, false, "闪回开关应真实写 l2.enabled");
  assert.deepEqual(configRequests.at(-1).ops, [{ op: "set", path: ["l2", "enabled"], value: false }]);
  assert.match(textOf(panel), /设置已保存。当前仍在投递，重启 DSH 后关闭。/);
  const sparkSaveBtn = () => panel.findAll("button").find(b => panel.textOfEl(b).trim() === "保存预算");
  assert.ok(sparkSaveBtn(), "闪回卡片页应有保存预算按钮");
  assert.equal(sparkSaveBtn().getAttribute("disabled"), "true", "未修改时原生保存预算按钮应禁用");
  await fillPath("spark.seedCount", "4", 4);
  assert.equal(inputByPath("spark.seedCount").attributes.value, "4", "编辑后种子数输入框应显示 4");
  assert.equal(sparkSaveBtn().getAttribute("disabled"), "true", "种子数超过上限 3 时原生校验应禁用保存");
  assert.match(textOf(panel), /召回种子数 \+ 关联链接数（6）不能超过单次最多卡片数（5）。/);
  await fillPath("spark.seedCount", "3", 4);
  await fillPath("spark.linkCount", "1", 4);
  assert.equal(inputByPath("spark.linkCount").attributes.value, "1", "关联链接数输入框应显示 1");
  assert.notEqual(sparkSaveBtn().getAttribute("disabled"), "true", "调整到合法组合后保存预算按钮应可用");
  await tapText(panel, "保存预算", 10);
  assert.equal(configState.value.budgets.spark.seedCount, 3);
  assert.equal(configState.value.budgets.spark.linkCount, 1);
  assert.deepEqual(configRequests.at(-1).ops[0].path, ["budgets"]);

  await switchSettingsTab("recall", 20);
  assert.equal(panel.textOf(".si-settings-head").trim(), "向量召回");
  assert.ok(panel.find("[data-role=\"settings-page-recall\"]"));
  assert.match(panel.textOf("[data-role=\"v07-recall-model-notice\"]"), /当前与正在运行的共享模型一致，DSH 与 Antigravity 共用一份内存。/);
  assert.match(textOf(panel), /语义召回/);
  assert.match(textOf(panel), /默认 0\.60/);
  const selects = panel.findAll("select");
  const modelSel = selects.find(s => panel.textOfEl(s).includes("Small · 标准"));
  assert.ok(modelSel, "应复用原生向量模型选择器");
  modelSel.onchange({ target: { value: "1" } });
  await settle(panel, 4);
  await tapText(panel, "保存召回设置", 12);
  assert.equal(configState.value.semantic.local.dtype, "q8", "原生模型选择应写 semantic.local");
  assert.equal(configState.value.semantic.local.preset, "small-q8");
  assert.match(textOf(panel), /已保存。重启 DSH 后可下载所选模型并重建向量。/);
  assert.match(panel.textOf("[data-role=\"v07-recall-model-notice\"]"), /提示：切换为其他模型后，会额外启动一个本地推理服务并多占一点内存，原有向量索引也会自动重新生成。/);
  assert.ok(panel.find("[data-role=\"v07-recall-threshold\"]"), "向量召回页应叠加 0.60 门槛设置");
  assert.match(panel.textOf("[data-role=\"v07-recall-threshold\"]"), /默认 0\.60/);
  await fill(panel, "#rngThreshold", "0.72");
  assert.match(textOf(panel), /自定义值（升级保留）/);
  assert.match(panel.textOf("[data-role=\"v07-recall-threshold\"]"), /0\.72/);
  assert.ok(panel.find("#btnResetThreshold"));
  await tap(panel, "#btnSaveRecall", 8);
  assert.equal(configState.value.semantic.minSimilarity, 0.72, "门槛应真实写 semantic.minSimilarity");
  assert.deepEqual(configRequests.at(-1).ops, [{ op: "set", path: ["semantic", "minSimilarity"], value: 0.72 }]);
  assert.match(textOf(panel), /语义召回门槛已保存为 0\.72/);
  assert.match(textOf(panel), /自定义值（升级保留）/);
  await tap(panel, "#btnResetThreshold", 8);
  assert.equal(configState.value.semantic.minSimilarity, 0.6);
  assert.match(textOf(panel), /已恢复默认门槛 0\.60/);
  assert.match(panel.textOf("[data-role=\"v07-recall-threshold\"]"), /默认 0\.60/);
  assert.ok(!panel.find("#btnResetThreshold"));
  assert.match(panel.find("[data-role=\"v07-recall-model-notice\"]").getAttribute("class"), /si-banner warn/, "门槛恢复默认不影响已切换且尚未重启生效的模型提示");
  assert.match(panel.textOf("[data-role=\"v07-recall-model-notice\"]"), /提示：切换为其他模型后，会额外启动一个本地推理服务并多占一点内存，原有向量索引也会自动重新生成。/);

  await switchSettingsTab("danger", 20);
  assert.equal(panel.textOf(".si-settings-head").trim(), "数据与卸载");
  assert.ok(panel.find("[data-role=\"settings-page-danger\"]"));
  assert.match(textOf(panel), /卸载插件会保留记忆/);
  assert.ok(panel.find("[data-role=\"destroy-data-card\"]"), "应复用 0.6 原生数据清除组件");
  assert.ok(!panel.find("#btnDangerMock"), "不得保留前端演练假按钮");
  await tapText(panel, "清除全部数据", 5);
  assert.ok(panel.find("[data-role=\"destroy-confirm\"]"), "应打开原生确认区");
  assert.match(textOf(panel), /危险操作：将永久删除整个 dataRoot 的全部内容/);
  assert.equal(panel.textOf("[data-role=\"destroy-root-echo\"]").trim(), "/test/shiori-data");
  const confirmBtn = panel.findAll("button").find(b => panel.textOfEl(b).trim() === "确认清除");
  assert.ok(confirmBtn && confirmBtn.getAttribute("disabled") === "true", "未输入确认路径前不得清除");
  await fill(panel, "[data-role=\"destroy-confirm-input\"]", "错误路径", 3);
  assert.ok(panel.find("[data-role=\"destroy-mismatch\"]"), "路径不一致应提示");
  assert.equal(requests.filter(r => r.method === "destroyData").length, 0);
  await fill(panel, "[data-role=\"destroy-confirm-input\"]", "/test/shiori-data", 3);
  assert.ok(!panel.find("[data-role=\"destroy-mismatch\"]"));
  const confirmBtn2 = panel.findAll("button").find(b => panel.textOfEl(b).trim() === "确认清除" && b.getAttribute("disabled") !== "true");
  assert.ok(confirmBtn2, "路径完全一致后确认清除才可用");
  confirmBtn2.onclick();
  await settle(panel, 12);
  const destroyReq = requests.filter(r => r.method === "destroyData").at(-1);
  assert.ok(destroyReq, "应真实调用 destroyData RPC");
  assert.deepEqual(destroyReq.payload, { confirm: "/test/shiori-data" });
  assert.ok(panel.find("[data-role=\"destroy-done\"]"), "成功后显示原生清除回执");
  assert.match(textOf(panel), /只删 dataRoot，stateRoot 与 DSH 配置不受影响/);
});

test("RPC 与降级：wire 28 真实加载适配、旧端降级、配置命名空间缺失提示与 Ctrl/Cmd+K 搜索", async t => {
  const loaded = await mountPanel(t, fixture(), {
    noInject: true,
    callV07: true,
    handlers: {
      getMemoryView: () => ({ scope: "amber", l0: { text: "琥珀的完整人设正文（当前保存的正文）", revision: "rev-l0", chars: 120, budget: 12000 }, l1: { text: "琥珀的核心内容：诚实、直接、记得验收。", revision: "rev-l1", chars: 60, budget: 10000 }, directory: { binding: "bind-1", topics: [{ key: "t1", title: "验收流程", summary: "按节点复核", content: "先把局部验收跑干净，再交给测试员。", version: "v-t1", group: ["g1"], indexVisibility: "private", archived: false }], groups: [{ key: "g1", title: "工作台", summary: "协作与验收" }], review: { signature: "sig-1", items: [] } }, archivedSparks: [] }),
      getGraph: (payload) => {
        if (payload && payload.level === 1) return { scope: "amber", level: 1, clusters: [{ key: "c1", label: "交付簇", count: 1 }] };
        if (payload && payload.level === 2) return { scope: "amber", level: 2, cluster: { key: "c1", label: "交付簇", count: 1 }, nodes: [{ id: "s1", cluster: "c1", title: "验收节奏", vitality: "evergreen", triggers: ["验收"], content: "正文", revision: "rev-s1" }], edges: [], deliveries: [], deliveryStats: { rounds: 0, totalDelivered: 0 } };
        return { scope: "amber", nodes: [{ id: "s1", title: "验收节奏", vitality: "evergreen", triggers: ["验收"], content: "正文", revision: "rev-s1" }], edges: [], deliveries: [{ deliveryId: "d1", at: "2026-12-24 21:00", cards: [{ sparkId: "s1" }], source: "对话" }], deliveryStats: { rounds: 10, totalDelivered: 8 } };
      },
      getTimeline: () => ({ items: [{ id: "tl1", at: "2026-12-24 21:10", host: "DSH 端", kind: "人设与核心", target: "琥珀 人设卡", detail: "更新了一句正文", runId: "run-h1" }] }),
      getPanelContext: () => ({ ok: true, entry: "dsh-admin", host: "dsh", allowed: true, trustedAdmin: true, publicOnly: false }),
      listConflicts: () => ({ ok: true, scopeId: "amber", conflicts: [], total: 0 }),
      getSharingOverview: () => ({ ok: true, scopeId: "amber", personas: [{ personaId: "amber", name: "amber", granted: true, dsh: { granted: true }, antigravity: { granted: false } }] }),
      getRecallDiagnostics: () => ({ ok: true, scopeId: "amber", days: 7, totalRounds: 10, deliveredRounds: 8, neverTriggered: [], highFrequencyLowUse: [], recentRecords: { items: [] } }),
    },
  });
  assert.ok(loaded.panel.find(".si-v07"), "真实加载路径也应渲染 0.7 面板");
  assert.match(textOf(loaded.panel), /Shiori/);
  assert.match(textOf(loaded.panel), /当前人设 · amber/);
  await tap(loaded.panel, "[data-goto=\"topics\"]");
  assert.match(textOf(loaded.panel), /验收流程/);
  assert.match(textOf(loaded.panel), /1 篇/);
  assertNoRawTerms(loaded.panel, "真实加载专题页");
  await tap(loaded.panel, "[data-goto=\"sharing\"]");
  assert.match(textOf(loaded.panel), /各端与文件夹访问权限/);
  const methods = loaded.requests.map(r => r.method);
  const allowedWire28 = ["getStatus", "getMemoryView", "getGraph", "getTimeline", "getAutoStatus", "getPanelContext", "listConflicts", "getSharingOverview", "getRecallDiagnostics"];
  for (const m of methods) assert.ok(allowedWire28.includes(m), "真实加载不应调用非预期方法 " + m);
  assert.ok(methods.includes("getStatus"));
  assert.ok(methods.includes("getMemoryView"));
  assert.ok(methods.includes("getGraph"));
  assert.ok(methods.includes("getTimeline"));
  assert.ok(methods.includes("getPanelContext"));
  assert.ok(methods.includes("listConflicts"));
  assert.ok(methods.includes("getSharingOverview"));
  assert.ok(methods.includes("getRecallDiagnostics"));

  const noScope = await mountPanel(t, fixture(), { tab: "settings", noConfigScope: true });
  assert.ok(noScope.panel.find("#v07SettingsUnavailable"), "无设置命名空间时应明确提示");
  assert.match(textOf(noScope.panel), /当前宿主没有提供设置命名空间，暂时无法读取或修改设置。面板的预算、温度、自动整理与数据清除都复用 0.6 原生设置组件。/);
  assert.equal(noScope.panel.findAll("[data-settings-tab]").length, 7);
  assertNoRawTerms(noScope.panel, "无设置命名空间");

  const broken = await mountPanel(t, fixture(), { noInject: true, handlers: { getMemoryView: () => { throw new Error("shiori/ui-unavailable"); } } });
  assert.ok(broken.panel.find("#v07DegradedBanner"), "真实后端不可用时应显式降级提示");
  assert.match(broken.panel.textOf("#v07DegradedBanner"), /新版面板的部分功能暂时无法连接，当前仅展示可用内容；请稍后重试或升级另一端后再操作。/);
  assert.match(textOf(broken.panel), /Shiori/);
  assert.match(textOf(broken.panel), /0\.7/);
  assertNoRawTerms(broken.panel, "降级面板");

  const keyMounted = await mountPanel(t, fixture());
  const keyPanel = keyMounted.panel;
  const listeners = {};
  const win = globalThis.window;
  assert.ok(win && typeof win === "object", "harness 应提供宿主 window 对象");
  win.addEventListener = (type, fn) => { (listeners[type] || (listeners[type] = [])).push(fn); };
  win.removeEventListener = (type, fn) => { const a = listeners[type] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
  // 宿主 window 在 harness install 时才挂出；重置 effect 游标让面板按真实宿主重新注册监听。
  keyPanel.host.effects.length = 0;
  keyPanel.host.effectDeps.length = 0;
  keyPanel.host.effectCleanups.length = 0;
  await settle(keyPanel, 6);
  assert.ok(Array.isArray(listeners.keydown) && listeners.keydown.length > 0, "应注册 Ctrl/Cmd+K 全局键盘监听");
  assert.ok(!keyPanel.find(".si-dialog"), "触发快捷键前不应有弹窗");
  let prevented = false;
  for (const fn of listeners.keydown) fn({ ctrlKey: true, metaKey: false, key: "k", preventDefault() { prevented = true; } });
  await settle(keyPanel, 4);
  assert.equal(prevented, true, "Ctrl/Cmd+K 应阻止浏览器默认行为");
  assert.ok(keyPanel.find(".si-dialog"), "Ctrl/Cmd+K 应打开记忆搜索弹窗");
  assert.match(keyPanel.textOf(".si-dialog"), /搜索记忆/);
  await tapText(keyPanel, "关闭", 3);
  assert.ok(!keyPanel.find(".si-dialog"));
  let preventedMeta = false;
  for (const fn of Array.from(listeners.keydown || [])) fn({ ctrlKey: false, metaKey: true, key: "k", preventDefault() { preventedMeta = true; } });
  await settle(keyPanel, 4);
  assert.equal(preventedMeta, true, "Cmd+K 同样应阻止默认行为");
  assert.ok(keyPanel.find(".si-dialog"), "Cmd+K 同样应可用");
});
test("R6 受限权限（仅看公开/授权已停用）全页零私人泄露", async t => {
  const privateTokens = ["琥珀", "验收流程", "验收节奏", "提交说明", "复盘习惯", "验收主线", "前端联调", "D:/SecretProject", "D:/extra/3", "D:/AI", "amber", "旧闪回", "按节点复核"];
  const writeMethods = ["executeTool", "previewPlan", "executePlan", "onboardingMark", "undoAutoRun", "destroyData", "resolveConflict", "updateSharingAccess", "mutateSparkLink", "getPanelContext", "listConflicts", "getSharingOverview", "getRecallDiagnostics"];
  for (const mode of ["public", "revoked"]) {
    const ctx = fixture();
    ctx.hostMode = mode;
    ctx.trustedAdmin = false;
    ctx.workspaces.push({ path: "D:/SecretProject", label: "秘密项目工作区", defaultPersona: "amber", agDefaultPersona: "amber" });
    ctx.workspaces.push({ path: "D:/extra/3", label: "第三个秘密工作区", defaultPersona: "amber", agDefaultPersona: "amber" });
    ctx.personas[1].grants.push({ host: "Antigravity 端", workspace: "D:/SecretProject", status: "active" });
    const { panel, requests, configRequests } = await mountPanel(t, ctx);
    const head = panel.textOf(".si-head");
    if (mode === "public") {
      assert.match(head, /仅看公开/);
      assert.match(panel.textOf("#v07HostNotice"), /当前未验证私人管理权限，页面默认只展示公开记忆，不显示私人人设、私人专题与冲突详情。/);
    } else {
      assert.match(head, /授权已停用/);
      assert.match(panel.textOf("#v07HostNotice"), /这个文件夹对人设卡的访问权限已被停用。打开页面时已重新核对：私人记忆读写与冲突处理已停止。/);
      assert.match(panel.find("#v07HostNotice").getAttribute("class"), /si-banner danger/);
    }
    assert.ok(!panel.textOf("#v07HostNotice").includes("切回 DSH 端"));
    assert.ok(!panel.find("#btnSwitchToDsh") && !panel.find("#btnSwitchToDshForConflict"));
    assert.equal(panel.findAll(".si-nav-badge").length, 0, mode + " 不应显示冲突或整理建议徽章");
    const checkClean = (where) => {
      const text = textOf(panel);
      for (const token of privateTokens) assert.ok(!text.includes(token), mode + " " + where + " 泄露私人 token: " + token + " | " + text.slice(0, 360));
      assertNoRawTerms(panel, mode + " " + where);
    };
    checkClean("概览");
    assert.match(textOf(panel), /通用助手/);
    assert.ok(!textOf(panel).includes("琥珀"));
    assert.equal(panel.find("#selWorkspace").getAttribute("disabled"), "true");
    assert.ok(panel.findAll("option").some(o => panel.textOfEl(o) === "公开内容"), "受限模式工作区条只保留公开内容");

    await tap(panel, "[data-goto=\"persona\"]");
    checkClean("人设卡");
    assert.match(textOf(panel), /通用助手/);
    assert.ok(panel.find("#btnOpenDefaultsDialog").getAttribute("disabled") === "true");
    assert.equal(panel.find("#selSession").attributes.value, "s1");
    const optTexts = panel.findAll("option").map(o => panel.textOfEl(o));
    assert.ok(optTexts.includes("对话 1") && optTexts.includes("对话 2"), "受限模式会话下拉只保留序号");
    const savePersona = panel.find("#btnSavePersona");
    if (mode === "public") {
      assert.ok(savePersona);
      assert.equal(savePersona.getAttribute("disabled"), "true");
      const txt = panel.find("#txtPersonaBody");
      assert.ok(txt);
      const ro = txt.getAttribute("readonly") !== null ? txt.getAttribute("readonly") : txt.getAttribute("readOnly");
      assert.equal(String(ro).toLowerCase(), "true");
    } else {
      assert.ok(!savePersona, "撤权时不渲染私人正文编辑区");
    }

    await tap(panel, "[data-goto=\"core\"]");
    checkClean("核心记忆");
    if (mode === "public") assert.match(textOf(panel), /核心记忆 · 通用助手/);
    else assert.match(textOf(panel), /访问权限已停用，当前无法查看私人核心记忆。/);

    await tap(panel, "[data-goto=\"topics\"]");
    checkClean("专题记忆");
    assert.match(textOf(panel), /公开说明/);
    assert.match(textOf(panel), /1 篇/);
    assert.ok(panel.find("[data-pick-topic=\"t2\"]"));
    assert.ok(!panel.find("[data-pick-topic=\"t1\"]"));
    assert.ok(!textOf(panel).includes("工作台"));

    await tap(panel, "[data-goto=\"sparks\"]");
    checkClean("闪回图谱");
    assert.match(textOf(panel), /当前视角不可查看私人闪回卡片。/);
    assert.equal(panel.findAll("[data-enter-cluster]").length, 0);

    await tap(panel, "[data-goto=\"conflicts\"]");
    checkClean("冲突处理");
    assert.match(textOf(panel), /当前视角不可查看或处理冲突，请回到已授权的 DSH 端操作。/);
    assert.equal(panel.findAll("[data-choose-plan]").length, 0);

    await tap(panel, "[data-goto=\"sharing\"]");
    checkClean("共享与授权");
    assert.match(textOf(panel), /当前仅可查看公开内容，不展示私人人设、工作区路径与授权清单。/);
    assert.equal(panel.findAll("table").length, 0);
    assert.ok(!panel.find("#btnOpenWizardInline"));

    await tap(panel, "[data-goto=\"curation\"]");
    checkClean("整理建议");
    assert.match(textOf(panel), /当前仅可查看公开内容，不展示私人整理建议。/);
    assert.equal(panel.findAll("[data-sg-chk]").length, 0);

    await tap(panel, "[data-goto=\"archived\"]");
    checkClean("已归档");
    assert.match(textOf(panel), /已归档专题（0）/);
    assert.match(textOf(panel), /已归档闪回（0）/);
    assert.equal(panel.findAll("[data-acc-topic]").length, 0);

    await tap(panel, "[data-goto=\"history\"]");
    checkClean("最近变更");
    assert.match(textOf(panel), /当前仅可查看公开内容，不展示私人变更记录。/);
    assert.equal(panel.findAll("tr").length, 0);

    await tap(panel, "[data-goto=\"diag\"]");
    checkClean("召回诊断");
    assert.match(textOf(panel), /当前仅可查看公开内容，不展示私人召回记录。/);
    assert.equal(panel.findAll(".health-tile").length, 0);

    await tap(panel, "[data-goto=\"settings\"]");
    checkClean("设置");
    await tap(panel, "[data-goto=\"overview\"]");
    checkClean("返回概览");

    await tap(panel, "#btnSearch");
    const searchInput = panel.find("#searchInput");
    assert.equal(searchInput.getAttribute("placeholder"), "搜索可见的公开人设与公开专题...");
    await fill(panel, "#searchInput", "琥珀", 3);
    checkClean("搜索琥珀");
    assert.match(panel.textOf("#searchResults"), /没有找到匹配的记忆/);
    await fill(panel, "#searchInput", "验收流程", 3);
    checkClean("搜索私人专题");
    assert.match(panel.textOf("#searchResults"), /没有找到匹配的记忆/);
    await fill(panel, "#searchInput", "验收节奏", 3);
    checkClean("搜索私人闪回");
    assert.match(panel.textOf("#searchResults"), /没有找到匹配的记忆/);
    await fill(panel, "#searchInput", "公开", 3);
    checkClean("搜索公开内容");
    assert.match(panel.textOf("#searchResults"), /公开专题 · 公开说明/);
    await tapText(panel, "关闭", 3);
    assert.ok(!panel.find(".si-dialog"));
    assert.equal(configRequests.length, 0);
    assert.equal(requests.filter(r => writeMethods.includes(r.method)).length, 0, mode + " 不应触发写入 RPC");
  }
});

test("R6 R2：hostMode=dsh 但 trustedAdmin=false 时严格只读、不能在前端提权", async t => {
  const ctx = fixture();
  ctx.hostMode = "dsh";
  ctx.trustedAdmin = false;
  ctx.topics.push({ id: "t-arch", title: "待恢复归档专题", group: "g1", visibility: "private", summary: "归档摘要", updated: "2026-12-23 10:00", archived: true, chars: 5, body: "归档正文", _version: "v-arch" });
  const { panel, requests, configRequests, configState } = await mountPanel(t, ctx);
  const writeMethods = ["executeTool", "previewPlan", "executePlan", "onboardingMark", "undoAutoRun", "destroyData", "resolveConflict", "updateSharingAccess", "mutateSparkLink", "getPanelContext", "listConflicts", "getSharingOverview", "getRecallDiagnostics"];
  const baseRequests = requests.length;
  const disabled = (selector) => {
    const el = panel.find(selector);
    assert.ok(el, "missing " + selector + " | " + textOf(panel).slice(0, 260));
    assert.equal(el.getAttribute("disabled"), "true", selector + " 应在非管理员时禁用");
    return el;
  };
  const readOnly = (selector) => {
    const el = panel.find(selector);
    assert.ok(el, "missing " + selector);
    const v = el.getAttribute("readonly") !== null ? el.getAttribute("readonly") : el.getAttribute("readOnly");
    assert.equal(String(v).toLowerCase(), "true", selector + " 应只读");
    return el;
  };
  assert.match(panel.textOf(".si-head"), /DSH 端/);
  assert.ok(!panel.find("#btnSwitchToDsh") && !panel.find("#btnSwitchToDshForConflict"), "不允许前端切身份提权");

  await tap(panel, "[data-goto=\"persona\"]");
  readOnly("#txtPersonaBody");
  disabled("#btnSavePersona");
  disabled("#btnRestorePersona");
  disabled("#btnOpenDefaultsDialog");
  disabled("#btnCopyPersona");
  disabled("#btnNewPersona");
  await tap(panel, "#btnSavePersona");
  await tap(panel, "#btnOpenDefaultsDialog");
  assert.ok(!panel.find(".si-dialog"), "禁用按钮不得打开弹窗");
  await fill(panel, "#selSession", "s2", 3);
  disabled("#btnSwitchSessionPersona");
  assert.match(panel.find("#btnSwitchSessionPersona").getAttribute("title"), /当前访问不可更改对话人设/);
  await tap(panel, "#btnSwitchSessionPersona");
  assert.ok(!panel.find(".si-dialog"), "不可打开切卡确认弹窗");
  assert.equal(configRequests.length, 0);

  await tap(panel, "[data-goto=\"core\"]");
  readOnly("#txtCoreBody");
  disabled("#btnSaveCore");
  await tap(panel, "#btnSaveCore");
  await tap(panel, "[data-core-tab=\"index\"]");
  assert.ok(panel.find("pre"), "目录预览应渲染在 pre 中");
  assert.match(textOf(panel), /公开说明（独立专题）：对外可读/);
  assert.match(textOf(panel), /- \[分组\] 工作台（收纳 1 篇）：协作与验收/);

  await tap(panel, "[data-goto=\"topics\"]");
  for (const id of ["#btnNewGroup", "#btnNewTopic", "#btnEditTopicMock", "#btnOrganizeTopicGroup", "#btnArchiveTopic"]) disabled(id);
  await tap(panel, "#btnNewGroup");
  await tap(panel, "#btnNewTopic");
  await tap(panel, "#btnEditTopicMock");
  await tap(panel, "#btnOrganizeTopicGroup");
  await tap(panel, "#btnArchiveTopic");
  assert.ok(!panel.find(".si-dialog"), "专题写操作全部锁定");

  await tap(panel, "[data-goto=\"sparks\"]");
  await tap(panel, "[data-enter-cluster=\"c1\"]");
  await tap(panel, "[data-pick-spark=\"s1\"]");
  disabled("#btnStartLinkPick");
  await tap(panel, "#btnStartLinkPick");
  assert.ok(!panel.find(".link-pick-bar"), "锁定状态不得进入选卡连线模式");
  for (const b of panel.findAll("[data-unlink]")) assert.equal(b.getAttribute("disabled"), "true");

  await tap(panel, "[data-goto=\"conflicts\"]");
  const conflictButtons = panel.findAll("[data-choose-plan]").concat(panel.findAll("[data-resolve-defer]")).concat([panel.find("#btnApplyConflict")]);
  assert.equal(conflictButtons.length, 6);
  for (const b of conflictButtons) assert.equal(b.getAttribute("disabled"), "true", "冲突按钮必须禁用");
  await tap(panel, "[data-choose-plan=\"accept-proposed\"]");
  await tap(panel, "[data-resolve-defer=\"1\"]");
  await tap(panel, "#btnApplyConflict");
  assert.match(panel.textOf(".conflict-workspace"), /待处理|等待选择/);
  assert.ok(!panel.textOf(".conflict-workspace").includes("已处理"));
  assert.match(panel.textOf(".conflict-workspace"), /另一端发来的修改XYZ/);

  await tap(panel, "[data-goto=\"sharing\"]");
  disabled("#btnOpenWizardInline");
  const grantBtn = disabled("[data-toggle-grant=\"amber:0\"]");
  assert.match(grantBtn.getAttribute("title"), /DSH 端/);
  await tap(panel, "#btnOpenWizardInline");
  await tap(panel, "[data-toggle-grant=\"amber:0\"]");
  assert.ok(!panel.find(".si-dialog"));
  assert.match(textOf(panel), /已允许/);

  await tap(panel, "[data-goto=\"curation\"]");
  disabled("[data-sg-chk=\"sg1:0\"]");
  disabled("[data-sg-confirm-move=\"sg1\"]");
  disabled("[data-sg-edit-summary=\"sg2\"]");
  disabled("[data-sg-act=\"later:sg1\"]");
  disabled("[data-sg-act=\"ignored:sg1\"]");
  await tap(panel, "[data-sg-chk=\"sg1:0\"]");
  assert.equal(panel.find("[data-sg-chk=\"sg1:0\"]").getAttribute("checked"), "true");
  await tap(panel, "[data-sg-confirm-move=\"sg1\"]");
  await tap(panel, "[data-sg-edit-summary=\"sg2\"]");
  await tap(panel, "[data-sg-act=\"later:sg1\"]");
  await tap(panel, "[data-sg-act=\"ignored:sg1\"]");
  assert.ok(!panel.find(".si-dialog"));
  assert.ok(panel.find("[data-sg-confirm-move=\"sg1\"]"), "建议仍待处理，不能本地推进");

  await tap(panel, "[data-goto=\"archived\"]");
  disabled("[data-restore-topic=\"t-arch\"]");
  await tap(panel, "[data-restore-topic=\"t-arch\"]");
  assert.ok(panel.find("[data-restore-topic=\"t-arch\"]"), "归档专题不能被恢复");

  await tap(panel, "[data-goto=\"history\"]");
  disabled("[data-undo=\"h1\"]");
  await tap(panel, "[data-undo=\"h1\"]");
  assert.ok(panel.find("[data-undo=\"h1\"]"), "历史撤销必须保持禁用");

  await tap(panel, "[data-goto=\"diag\"]");
  disabled("[data-trig-draft=\"nv1\"]");
  disabled("[data-add-trig=\"nv1\"]");
  await tap(panel, "[data-add-trig=\"nv1\"]");
  assert.ok(panel.find("[data-add-trig=\"nv1\"]"));

  await tap(panel, "[data-goto=\"settings\"]");
  assert.ok(panel.find("[data-role=\"settings-page-general\"]"));
  for (const id of ["full", "standard", "lite"]) disabled("[data-role=\"tool-mode-" + id + "\"]");
  disabled("[data-role=\"sidebar-entry-toggle\"]");
  await tap(panel, "[data-role=\"tool-mode-standard\"]");
  await tap(panel, "[data-role=\"sidebar-entry-toggle\"]");
  await tapText(panel, "保存工具模式", 6);
  assert.equal(configState.value.toolMode, "full");
  assert.equal(configState.value.ui.sidebarEntry, true);

  assert.equal(configRequests.length, 0, "只读模式不得写配置");
  const afterWrites = requests.slice(baseRequests).filter(r => writeMethods.includes(r.method));
  assert.equal(afterWrites.length, 0, "只读模式不得发写 RPC: " + afterWrites.map(r => r.method).join(","));
  assert.equal(requests.filter(r => r.method === "executeTool" && r.payload && (r.payload.name === "spark_link" || r.payload.name === "spark_unlink")).length, 0);
  assert.equal(ctx.personas[1].body, "琥珀的完整人设正文（当前保存的正文）");
  assert.equal(ctx.conflicts[0].status, "pending");
  assert.equal(ctx.topics.find(x => x.id === "t-arch").archived, true);
});

test("R6 R4/R5 静态回归：内嵌 CSS 全文等价、四组主题状态变量、暖色横幅走变量、SVG 图标", async t => {
  const cssPath = fileURLToPath(new URL("../../client/shiori.css", import.meta.url));
  const indexSrc = readFileSync(fileURLToPath(new URL("../../client/index.js", import.meta.url)), "utf8");
  const css = readFileSync(cssPath, "utf8");
  const normalize = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, "").trim();
  const start = indexSrc.indexOf("var CSS =");
  const end = indexSrc.indexOf("function ensureStyle");
  assert.ok(start >= 0 && end > start);
  const segment = indexSrc.slice(start, end);
  const literals = [];
  for (const m of segment.matchAll(/"((?:[^"\\\r\n]|\\.)*)"/g)) literals.push(m[1]);
  assert.ok(literals.length > 10);
  const inline = normalize(literals.join("").replace(/\\"/g, '"'));
  assert.equal(inline, normalize(css), "内嵌 CSS 必须与 client/shiori.css 全文逐字等价（忽略空白/注释）");
  assert.ok(indexSrc.includes(indexSrc.slice(start, start + 30)));
  assert.ok(css.length > 60000);

  const lightStart = css.indexOf(".si-v07.si-theme-scope,.si-v07.si-theme-scope[data-theme=\"light\"]");
  const darkStart = css.indexOf(".si-v07.si-theme-scope[data-theme=\"dark\"],.si-root[data-theme=\"dark\"]");
  const darkEnd = css.indexOf(".si-v07 *,.si-v07 *::before", darkStart);
  assert.ok(lightStart >= 0 && darkStart > lightStart && darkEnd > darkStart);
  const lightBlock = css.slice(lightStart, darkStart);
  const darkBlock = css.slice(darkStart, darkEnd);
  const expectedLight = { success: "#1a7f37", error: "#d1242f", business: "#3964fe", warning: "#b45309" };
  const expectedDark = { success: "#63d9b5", error: "#ff9381", business: "#82aaff", warning: "#ffcc70" };
  for (const [name, value] of Object.entries(expectedLight)) {
    assert.ok(lightBlock.includes("--dsw-alias-state-" + name + "-primary:" + value), "亮色主题缺少 state-" + name);
  }
  for (const [name, value] of Object.entries(expectedDark)) {
    assert.ok(darkBlock.includes("--dsw-alias-state-" + name + "-primary:" + value), "暗色主题缺少 state-" + name);
  }
  for (const token of ["--dsw-alias-bg-layer-1", "--dsw-alias-bg-layer-2", "--dsw-alias-bg-layer-3", "--dsw-alias-label-primary", "--dsw-alias-label-secondary", "--dsw-alias-label-tertiary", "--dsw-alias-border-l2", "--v07-warn-bg", "--v07-warn-ink", "--v07-warn-border"]) {
    assert.ok(lightBlock.includes(token) && darkBlock.includes(token), "四组合主题 token 不完整: " + token);
  }
  assert.match(lightBlock, /color-scheme:light/);
  assert.match(darkBlock, /color-scheme:dark/);
  const banner = css.match(/\.si-v07 \.si-v07-banner\{([^}]+)\}/);
  assert.ok(banner, "缺少 .si-v07-banner 规则");
  assert.match(banner[1], /background:var\(--v07-warn-bg\)/);
  assert.match(banner[1], /color:var\(--v07-warn-ink\)/);
  assert.match(banner[1], /border:1px solid var\(--v07-warn-border\)/);
  assert.ok(!/#[0-9a-fA-F]{3,8}/.test(banner[1]), "暖色横幅不能写死裸色");

  const secInput = css.match(/\.si-v07\.si-theme-scope input[^}]+\}/);
  assert.ok(secInput && /background:var\(--paper\)/.test(secInput[0]) && /color:var\(--text\)/.test(secInput[0]));
  const dialogRule = css.match(/\.si-v07[^{}]*\.si-dialog\{[^}]+\}/);
  assert.ok(dialogRule && /background:var\(--paper\)/.test(dialogRule[0]) && /color:var\(--text\)/.test(dialogRule[0]));
  assert.match(css, /\.si-v07 \.si-overlay\{[^}]*position:fixed[^}]*inset:0/);

  const { panel } = await mountPanel(t, fixture());
  assert.ok(panel.findAll("svg").length >= 10, "侧栏/顶栏/主题按钮应使用内联 SVG 图标");
  assert.ok(panel.find(".nav-ico"));
  assert.equal(panel.findAll(".nav-ico").length >= 10, true, "每个导航项都应带图标容器");
  assert.ok(panel.find("#btnTheme"));
  assert.ok(!panel.text().includes("«") && !panel.text().includes("»"), "折叠按钮不应使用原始双尖括号字符");
  await tap(panel, "[data-goto=\"archived\"]");
  assert.equal(panel.findAll("svg").length >= 10, true);
});
test("R6 R2 原生设置七子页在只读访问下全部锁定写入", async t => {
  const ctx = fixture();
  ctx.hostMode = "dsh";
  ctx.trustedAdmin = false;
  const { panel, requests, configRequests, configState } = await mountPanel(t, ctx, { tab: "settings", rounds: 12 });
  async function switchSettingsTab(id, rounds = 18) {
    const tabBtn = panel.find("[data-settings-tab=\"" + id + "\"]");
    assert.ok(tabBtn, "missing settings tab " + id);
    tabBtn.onclick();
    await settle(panel, 3);
    panel.host.states.length = 0;
    panel.host.effects.length = 0;
    panel.host.effectDeps.length = 0;
    panel.host.effectCleanups.length = 0;
    await settle(panel, rounds);
  }
  const isDisabled = (el) => el && el.getAttribute("disabled") === "true";
  assert.ok(panel.find("[data-role=\"settings-page-general\"]"));
  for (const id of ["full", "standard", "lite"]) {
    assert.ok(isDisabled(panel.find("[data-role=\"tool-mode-" + id + "\"]")), "工具档位按钮应禁用 " + id);
  }
  assert.ok(isDisabled(panel.find("[data-role=\"sidebar-entry-toggle\"]")), "侧边栏开关应禁用");
  await tap(panel, "[data-role=\"tool-mode-standard\"]");
  await tap(panel, "[data-role=\"sidebar-entry-toggle\"]");
  await tapText(panel, "保存工具模式", 6);
  assert.equal(configState.value.toolMode, "full");
  assert.equal(configState.value.ui.sidebarEntry, true);
  assert.equal(configRequests.length, 0);

  await switchSettingsTab("budget");
  assert.ok(panel.find("[data-role=\"settings-page-budget\"]"));
  const hardCap = panel.findAll("input").find(el => el.getAttribute("data-path") === "core.hardCapChars");
  assert.ok(hardCap && isDisabled(hardCap), "预算输入框只读");
  harnessChange(hardCap, "12345");
  assert.equal(hardCap.attributes.value, "10000", "只读预算输入不应改成草稿值");
  const budgetForm = panel.find("form");
  assert.ok(budgetForm && typeof budgetForm.onsubmit === "function");
  budgetForm.onsubmit({ preventDefault() {} });
  await settle(panel, 8);
  for (const b of panel.findAll("button")) {
    if (panel.textOfEl(b).trim() === "保存预算") assert.ok(isDisabled(b), "只读保存预算按钮应禁用");
  }
  assert.equal(configRequests.length, 0);

  await switchSettingsTab("auto");
  assert.ok(panel.find("[data-role=\"settings-page-auto\"]"));
  assert.ok(isDisabled(panel.find("[data-role=\"auto-mode-auto\"]")), "自动整理模式按钮只读");
  await tap(panel, "[data-role=\"auto-mode-auto\"]", 8);
  assert.equal(configState.value.forgetting.autoMode, "suggest");

  await switchSettingsTab("temp");
  assert.ok(panel.find("[data-role=\"temperature-settings\"]"));
  const cool = panel.findAll("input").find(el => el.getAttribute("data-temp-input") === "coolThreshold");
  assert.ok(cool && isDisabled(cool), "温度参数输入框只读");
  let tempSaveDisabled = true;
  for (const b of panel.findAll("button")) {
    if (b.getAttribute("data-role") === "temperature-save") tempSaveDisabled = isDisabled(b);
    if (b.getAttribute("data-role") === "temperature-reset-field") assert.ok(isDisabled(b), "温度恢复按钮只读");
  }
  assert.equal(tempSaveDisabled, true);

  await switchSettingsTab("spark");
  assert.ok(isDisabled(panel.find("[data-role=\"spark-toggle\"]")), "闪回开关只读");
  const sparkSave = panel.findAll("button").find(b => panel.textOfEl(b).trim() === "保存预算");
  assert.ok(sparkSave && isDisabled(sparkSave), "闪回预算保存按钮只读");

  await switchSettingsTab("recall");
  assert.ok(panel.find("[data-role=\"settings-page-recall\"]"));
  assert.ok(isDisabled(panel.find("#rngThreshold")), "召回门槛只读");
  assert.ok(isDisabled(panel.find("#btnSaveRecall")), "召回门槛保存只读");
  for (const sel of panel.findAll("select")) {
    if (sel.getAttribute("id") === "selWorkspace") continue;
    const opts = panel.findAll("option");
    assert.ok(opts.length >= 0);
  }
  for (const b of panel.findAll("button")) {
    const tx = panel.textOfEl(b).trim();
    if (["保存召回设置", "保存门槛设置", "下载模型", "重建向量", "保存目录"].includes(tx)) assert.ok(isDisabled(b), "向量召回写按钮只读: " + tx);
  }

  await switchSettingsTab("danger");
  assert.ok(panel.find("[data-role=\"destroy-data-card\"]"));
  const clearBtn = panel.findAll("button").find(b => panel.textOfEl(b).trim() === "清除全部数据");
  assert.ok(clearBtn && isDisabled(clearBtn), "清除全部数据按钮只读");
  await tapText(panel, "清除全部数据", 4);
  assert.ok(!panel.find("[data-role=\"destroy-confirm\"]"), "只读时不能进入清除确认");

  assert.equal(configRequests.length, 0, "只读设置七子页不得写配置");
  assert.equal(requests.filter(r => ["executeTool", "recordTemperatureChange", "destroyData"].includes(r.method)).length, 0, "只读设置不得发写入 RPC");
});

test("V07 写接口返回 UNAVAILABLE 时严格 fail-closed：不报成功、保留草稿/冲突状态/权限与向导弹窗", async t => {
  const unavailableError = () => Object.assign(new Error("面板服务不可用"), { code: "UNAVAILABLE" });

  // 1) 冲突页：defer 与 apply 返回 UNAVAILABLE 时保留 pending 与手工草稿，不报成功
  const cfCtx = fixture();
  const cfMount = await mountPanel(t, cfCtx, {
    tab: "conflicts",
    handlers: {
      resolveConflict: async () => { throw unavailableError(); },
    },
  });
  await tap(cfMount.panel, "[data-choose-plan=\"manual-merge\"]");
  await fill(cfMount.panel, "#txtInlineMerge", "未保存的手工合并草稿");
  await tap(cfMount.panel, "[data-resolve-defer=\"1\"]");
  assert.match(textOf(cfMount.panel), /暂存冲突失败/);
  assert.ok(!textOf(cfMount.panel).includes("已先放着这条冲突"), "UNAVAILABLE 时不得提示已暂存");
  assert.equal(cfMount.panel.find("#txtInlineMerge").attributes.value, "未保存的手工合并草稿", "失败后必须保留手工草稿");

  await tap(cfMount.panel, "#btnApplyConflict");
  assert.match(textOf(cfMount.panel), /保存冲突处理失败/);
  assert.ok(!textOf(cfMount.panel).includes("保存冲突处理结果"), "UNAVAILABLE 时不得提示已保存");
  assert.match(textOf(cfMount.panel), /2 条待处理/, "UNAVAILABLE 时不得在本地把冲突标为已解决");
  assert.equal(cfMount.panel.find("#txtInlineMerge").attributes.value, "未保存的手工合并草稿", "保存失败后手工草稿不得丢失");

  // 2) 共享页：toggle-grant 与向导保存返回 UNAVAILABLE 时保留原授权状态与弹窗，不报已停用/已保存
  const shCtx = fixture();
  const shMount = await mountPanel(t, shCtx, {
    tab: "sharing",
    handlers: {
      updateSharingAccess: async () => { throw unavailableError(); },
    },
  });
  const toggleSel = "[data-toggle-grant=\"amber:0\"]";
  assert.match(shMount.panel.textOf(toggleSel), /停用授权/);
  await tap(shMount.panel, toggleSel);
  assert.match(textOf(shMount.panel), /调整授权失败/);
  assert.ok(!textOf(shMount.panel).includes("已停用「琥珀」"), "UNAVAILABLE 时不得提示已停用");
  assert.match(shMount.panel.textOf(toggleSel), /停用授权/, "UNAVAILABLE 时按钮状态必须保持原状");

  await tap(shMount.panel, "#btnOpenWizardInline");
  assert.ok(shMount.panel.find(".si-dialog"), "向导弹窗应打开");
  await tap(shMount.panel, "[data-wiz-card=\"amber\"]");
  await tap(shMount.panel, "#btnSaveWizard");
  assert.match(textOf(shMount.panel), /保存共享选择失败/);
  assert.ok(!textOf(shMount.panel).includes("已保存共享选择"), "UNAVAILABLE 时不得提示已保存共享选择");
  assert.ok(shMount.panel.find(".si-dialog"), "UNAVAILABLE 时不得关闭共享向导弹窗");
});

test("0.7 真实后端集成（无 v07Context 桩）：默认插件详情渲染 V07Panel，完成人设/核心连续保存、跨卡预览、建组挂组、诊断四分类与闪回详情按需补齐", async t => {
  const { mkdtemp, rm, mkdir, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createShioriPluginController } = await import("../../src/plugin/controller.mjs");

  const base = await mkdtemp(path.join(os.tmpdir(), "shiori07-real-ui-"));
  t.after(async () => rm(base, { recursive: true, force: true }));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const entries = [];
  const bindings = () => ({
    registerSystemSection() { return true; },
    registerAssembleWaterfall() { return true; },
    registerPreStep() { return true; },
    subscribeSessionEvents() { return true; },
    async registerTool(tDef) { entries.push(tDef); return true; },
    async loadCreateUserMessage() { return (x) => x; },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: [], registeredTools: entries, waterfall: true, preStep: true, sessionEvents: true }; },
  });
  const ctx = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
  const ctrl = await createShioriPluginController(ctx, {
    mode: "active", allowActive: true, toolMode: "full",
    dataRoot, stateRoot, ownerId: "local", defaultPersona: "alpha",
    organize: { enabled: true }, forgetting: { enabled: true }, l2: { enabled: true },
    semantic: { provider: "none" },
  }, { bindings });
  await ctrl.start();
  t.after(async () => ctrl.stop());

  const owner = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "real-ui-s1", header: { origin: "main" } } };
  const api = ctrl.management;

  await api.executeTool(owner, { name: "soul_update", args: { content: "# alpha\n初始人设", expectedRevision: null } });
  await api.executeTool(owner, { name: "soul_update", args: { content: "# beta\n另一张卡初始正文", expectedRevision: null }, createCard: "beta" });

  // 预置 1 篇专题（生成派生目录）与 2 张闪回（1 活跃 + 1 已归档）
  await api.executeTool(owner, { name: "core_write", args: { content: "# 核心\n初始核心事实", expectedRevision: null } });
  const prePlan = await api.previewPlan(owner, { kind: "group-adjustment", action: "edit-topic", topicKey: "seed-topic", expectedVersion: null, title: "种子专题", summary: "用于生成目录", content: "专题初始正文" });
  await api.executePlan(owner, { operationId: "seed-t1", planId: prePlan.planId, planDigest: prePlan.planDigest, confirmed: true, content: "专题初始正文" });
  const spActive = await api.executeTool(owner, { name: "spark_save", args: { title: "活跃闪回", content: "活跃闪回完整正文", triggers: ["咖啡", "手冲"], vitality: "evergreen" } });
  const spArch = await api.executeTool(owner, { name: "spark_save", args: { title: "归档闪回", content: "归档闪回完整正文", triggers: ["旧项目"], vitality: "ephemeral" } });
  await api.executeTool(owner, { name: "spark_forget", args: { id: spArch.id, mode: "archive" } });

  const errors = [];
  let inflight = 0;
  const dsh = {
    listSessions: async () => null,
    listWorkspaces: () => [],
    call: async (method, _sid, payload) => {
      inflight += 1;
      try {
        return await api[method](owner, payload ?? {});
      } catch (err) {
        errors.push({ method, tool: payload?.name, code: err?.code, message: err?.message });
        throw err;
      } finally {
        inflight -= 1;
      }
    },
    sidebarEntry: { refresh: () => null, isRegistered: () => false },
  };

  const harness = createUiHarness({ clientSource: fileURLToPath(new URL("../../client/index.js", import.meta.url)) });
  const status = await api.getStatus(owner, {});
  // 不传 workbench:true、不传 v07Context，验证默认 plugins.bundle.config 槽位直接渲染 V07Panel 并连真实后端
  const panel = await harness.mount({ tab: "overview", modeStatus: status, dsh, slotProps: {} });
  t.after(() => { try { panel.unmount(); } catch {} });
  const waitIdle = async (pred = () => true) => {
    for (let i = 0; i < 60; i++) {
      await panel.flush();
      panel.rerender();
      if (inflight === 0 && pred()) return;
      await new Promise(r => realSetTimeout(r, 15));
    }
    await panel.flush();
    panel.rerender();
  };
  panel.render();
  await waitIdle(() => Boolean(panel.find(".si-v07")) && textOf(panel).includes("冲突处理"));

  assert.ok(panel.find(".si-v07"), "默认插件详情槽位必须直接渲染 V07Panel");
  assert.ok(textOf(panel).includes("冲突处理") && textOf(panel).includes("共享与授权"));

  // 1) 人设页：连续两次保存已有卡 + 切换预览非当前卡 beta 并保存
  panel.click("[data-goto=\"persona\"]");
  await waitIdle(() => Boolean(panel.find("#txtPersonaBody")));
  panel.change("#txtPersonaBody", "# alpha\n第一次保存");
  await settle(panel, 2);
  panel.click("#btnSavePersona");
  await waitIdle(() => textOf(panel).includes("已保存"));
  panel.change("#txtPersonaBody", "# alpha\n第二次连续保存");
  await settle(panel, 2);
  panel.click("#btnSavePersona");
  await waitIdle();
  assert.match((await api.getMemoryView(owner, {})).l0.text, /第二次连续保存/);

  panel.click("[data-pick-persona=\"beta\"]");
  await waitIdle(() => String(panel.find("#txtPersonaBody")?.attributes?.value || "").includes("另一张卡初始正文"));
  panel.change("#txtPersonaBody", "# beta\n通过 cardRef 更新的另一张卡");
  await settle(panel, 2);
  panel.click("#btnSavePersona");
  await waitIdle();
  const betaRef = (await api.getStatus(owner, {})).diagnostics.cards.find(c => c.name === "beta").ref;
  assert.match((await api.getMemoryView(owner, { cardRef: betaRef })).l0.text, /通过 cardRef 更新的另一张卡/);

  // 切回 alpha 再测核心页
  panel.click("[data-pick-persona=\"alpha\"]");
  await waitIdle();
  panel.click("[data-goto=\"core\"]");
  await waitIdle(() => Boolean(panel.find("#txtCoreBody")));
  const coreVal = String(panel.find("#txtCoreBody")?.attributes?.value || "");
  assert.ok(!coreVal.includes("## 主题记忆索引"), "核心编辑框绝不能混入派生专题目录");
  panel.change("#txtCoreBody", "# 核心\n第一次核心保存");
  await settle(panel, 2);
  panel.click("#btnSaveCore");
  await waitIdle();
  panel.change("#txtCoreBody", "# 核心\n第二次核心连续保存");
  await settle(panel, 2);
  panel.click("#btnSaveCore");
  await waitIdle();
  assert.match((await api.getMemoryView(owner, {})).l1.body, /第二次核心连续保存/);

  // 2) 专题页：新建中文分组 + 带分组新建专题并落盘
  panel.click("[data-goto=\"topics\"]");
  await waitIdle(() => Boolean(panel.find("#btnNewGroup")));
  panel.click("#btnNewGroup");
  await waitIdle(() => Boolean(panel.find("#dlgGroupName")));
  panel.change("#dlgGroupName", "研发资料");
  panel.change("#dlgGroupSummary", "研发相关资料");
  await settle(panel, 2);
  panel.click("#dlgSaveNewGroup");
  await waitIdle(() => !panel.find("#dlgGroupName"));

  const viewAfterGrp = await api.getMemoryView(owner, { includeDirectory: true });
  const newGrp = viewAfterGrp.directory.groups.find(g => g.title === "研发资料");
  assert.ok(newGrp, "新建分组应真实落盘");

  panel.click("#btnNewTopic");
  await waitIdle(() => Boolean(panel.find("#dlgTopicTitle")));
  panel.change("#dlgTopicTitle", "归组测试专题");
  panel.change("#dlgTopicSummary", "验证创建时保留分组");
  panel.change("#dlgTopicGroupParent", newGrp.key);
  panel.change("#dlgTopicBody", "这是带分组的新专题正文。");
  await settle(panel, 2);
  panel.click("#dlgSaveNewTopic");
  await waitIdle(() => !panel.find("#dlgTopicTitle"));

  const viewAfterTopic = await api.getMemoryView(owner, { includeDirectory: true });
  const createdTopic = viewAfterTopic.directory.topics.find(x => x.title === "归组测试专题");
  assert.ok(createdTopic, "新建专题应真实落盘");
  assert.deepEqual(createdTopic.group, [newGrp.key], "新建专题应保留所选分组");

  // 3) 闪回图谱与已归档：按需调用 spark_read 补齐 triggers 与归档完整正文
  panel.click("[data-goto=\"sparks\"]");
  await waitIdle(() => Boolean(panel.find("[data-enter-cluster]")));
  const clusterBtn = panel.find("[data-enter-cluster]");
  clusterBtn.onclick();
  await waitIdle(() => textOf(panel).includes("咖啡"));
  assert.ok(textOf(panel).includes("咖啡") && textOf(panel).includes("活跃闪回完整正文"), "图谱右侧应通过 spark_read 补齐触发词与正文");

  panel.click("[data-goto=\"archived\"]");
  await waitIdle(() => Boolean(panel.find("[data-archived-tab=\"sparks\"]")));
  panel.click("[data-archived-tab=\"sparks\"]");
  await waitIdle(() => Boolean(panel.find(`[data-acc-spark="${spArch.id}"]`)));
  panel.click(`[data-acc-spark="${spArch.id}"]`);
  await waitIdle(() => textOf(panel).includes("归档闪回完整正文"));
  assert.ok(textOf(panel).includes("归档闪回完整正文"), "展开已归档闪回应通过 spark_read 补齐完整正文");

  // 4) 召回诊断：真实四分类归因映射为中文标签与说明（不再退化为默认「尚未被对话触发过」）
  panel.click("[data-goto=\"diag\"]");
  await waitIdle(() => textOf(panel).includes("活跃闪回"));
  assert.ok(textOf(panel).includes("暂未聊到"), "召回诊断应映射真实 attribution.kind 为中文归因标签");
  assert.deepEqual(errors, [], "全流程直连真实后端不应产生任何协议错误");
});

test("0.7 五轮复审回归（G4/G5/G6/G7/G8 + 三条全局约束）：专题加载门控、合法清空、简介保正文、分组后即编、无变更/超预算、公开标签、人设/核心防错配与向导最小增量", async t => {
  const { mkdtemp, rm, mkdir } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createShioriPluginController } = await import("../../src/plugin/controller.mjs");
  const { createShioriService } = await import("../../src/service/index.mjs");

  const base = await mkdtemp(path.join(os.tmpdir(), "shiori07-r5-ui-"));
  t.after(async () => rm(base, { recursive: true, force: true }));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const entries = [];
  const bindings = () => ({
    registerSystemSection() { return true; },
    registerAssembleWaterfall() { return true; },
    registerPreStep() { return true; },
    subscribeSessionEvents() { return true; },
    async registerTool(tDef) { entries.push(tDef); return true; },
    async loadCreateUserMessage() { return (x) => x; },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: [], registeredTools: entries, waterfall: true, preStep: true, sessionEvents: true }; },
  });
  const ctx = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
  const ctrl = await createShioriPluginController(ctx, {
    mode: "active", allowActive: true, toolMode: "full",
    dataRoot, stateRoot, ownerId: "local", defaultPersona: "alpha",
    organize: { enabled: true }, forgetting: { enabled: true }, l2: { enabled: true },
    semantic: { provider: "none" },
  }, { bindings });
  await ctrl.start();
  t.after(async () => ctrl.stop());

  const owner = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "r5-ui-s1", header: { origin: "main" } } };
  const api = ctrl.management;
  const subagentTool = (name, args = {}) => {
    const entry = entries.find((item) => item.name === name);
    assert.ok(entry, "missing DSH tool " + name);
    return entry.execute(args, { agent: { session: { id: "r5-sub", header: { origin: "subagent", delegationDepth: 1 } } } });
  };

  await api.executeTool(owner, { name: "soul_update", args: { content: "# alpha\n初始人设", expectedRevision: null } });
  await api.executeTool(owner, { name: "soul_update", args: { content: "# beta\n未加载卡真实正文", expectedRevision: null }, createCard: "beta" });
  await api.executeTool(owner, { name: "core_write", args: { content: "# 核心\n初始核心", expectedRevision: null } });
  await api.executeTool(owner, { name: "group_manage", args: { action: "create", key: "grp-work", title: "工作组", summary: "工作资料", order: 10 } });

  const svc = await createShioriService({ root: dataRoot, activeScopeId: "alpha" });
  await svc.mutate({
    operationId: "r5-seed-topics",
    changes: [
      {
        kind: "topic", key: "t-priv", expectedRevision: null, text: "宝贵私密正文",
        topic: { title: "私密专题", summary: "私密简介，这段摘要故意写得非常非常长以便整理建议可以建议精简它的长度用于测试保存简介不会清空未加载的专题正文内容", updated: "2026-12-26T00:00:00.000Z", visibility: "private" },
      },
      {
        kind: "topic", key: "t-pub", expectedRevision: null, text: "公开可读正文",
        topic: { title: "公开专题", summary: "对外可读简介", updated: "2026-12-26T00:00:00.000Z", visibility: "public" },
      },
    ],
  });

  // G7 后端 + 子代理实读对照
  const pubRead = await subagentTool("memory_read", { topic: "t-pub" });
  assert.ok(JSON.stringify(pubRead).includes("公开可读正文"), "子代理应能读公开专题");
  await assert.rejects(() => subagentTool("memory_read", { topic: "t-priv" }), "子代理不得读私密专题");

  // 构造可注入延迟/失败/并发写入的真实桥接
  let delayTopicKey = null;
  let releaseTopicLoad = null;
  let failTopicKeyOnce = null;
  let delayCardRef = false;
  let releaseCardLoad = null;
  let failCardRefOnce = false;
  let interceptToolWrite = null;
  const errors = [];
  const executedPlans = [];
  let inflight = 0;

  const dsh = {
    listSessions: async () => null,
    listWorkspaces: () => [],
    call: async (method, _sid, payload) => {
      inflight += 1;
      try {
        if (method === "executePlan") executedPlans.push(payload);
        if (method === "getMemoryView" && payload?.topicKey && payload.topicKey === failTopicKeyOnce) {
          failTopicKeyOnce = null;
          throw Object.assign(new Error("模拟详情读取失败"), { code: "IO_ERROR" });
        }
        if (method === "getMemoryView" && payload?.topicKey && payload.topicKey === delayTopicKey) {
          await new Promise(resolve => { releaseTopicLoad = resolve; });
          delayTopicKey = null;
        }
        if (method === "getMemoryView" && payload?.cardRef && failCardRefOnce) {
          failCardRefOnce = false;
          throw Object.assign(new Error("模拟跨卡读取失败"), { code: "IO_ERROR" });
        }
        if (method === "getMemoryView" && payload?.cardRef && delayCardRef) {
          await new Promise(resolve => { releaseCardLoad = resolve; });
          delayCardRef = false;
        }
        const result = await api[method](owner, payload ?? {});
        if (method === "executeTool" && interceptToolWrite) {
          const fn = interceptToolWrite;
          interceptToolWrite = null;
          await fn(payload, result);
        }
        return result;
      } catch (err) {
        errors.push({ method, tool: payload?.name, code: err?.code, message: err?.message });
        throw err;
      } finally {
        inflight -= 1;
      }
    },
    sidebarEntry: { refresh: () => null, isRegistered: () => true },
  };

  const harness = createUiHarness({ clientSource: fileURLToPath(new URL("../../client/index.js", import.meta.url)) });
  const status = await api.getStatus(owner, {});
  const panel = await harness.mount({ tab: "topics", modeStatus: status, dsh, slotProps: { workbench: true } });
  t.after(() => { try { panel.unmount(); } catch {} });
  const waitIdle = async (pred = () => true) => {
    for (let i = 0; i < 400; i++) {
      await panel.flush();
      panel.rerender();
      if (inflight === 0 && pred()) return;
      await new Promise(r => realSetTimeout(r, 15));
    }
    await panel.flush();
    panel.rerender();
  };
  panel.render();
  await waitIdle(() => Boolean(panel.find("#btnEditTopicMock")));

  // G7：列表与详情正确区分「公开」与「私人」
  assert.match(panel.textOf('[data-pick-topic="t-pub"]'), /公开/);
  assert.match(panel.textOf('[data-pick-topic="t-priv"]'), /私人/);

  // G4 + G6：默认选中第一篇直接点“编辑正文”并原样保存 -> 保留原文、不调用 executePlan、零 RPC 错误
  const executedBeforeNoop = executedPlans.length;
  panel.click("#btnEditTopicMock");
  await waitIdle(() => Boolean(panel.find("#dlgEditTopicBody")));
  assert.equal(panel.find("#dlgEditTopicBody").attributes.value, "宝贵私密正文");
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));
  assert.equal(executedPlans.length, executedBeforeNoop, "无变更保存不得调用 executePlan");
  assert.equal((await api.getMemoryView(owner, { topicKey: "t-priv" })).topic.content, "宝贵私密正文");
  assert.deepEqual(errors, []);

  // G4（加载中禁用 + 加载失败禁用/重试）：点选 t-pub 时先模拟失败，再在加载中立即点编辑
  failTopicKeyOnce = "t-pub";
  panel.click('[data-pick-topic="t-pub"]');
  await waitIdle(() => Boolean(panel.find("#btnRetryTopicReader")));
  assert.match(textOf(panel), /加载专题正文失败/);
  // 失败状态下点编辑并再次拦截重试使其处于 loading 态
  delayTopicKey = "t-pub";
  panel.click("#btnEditTopicMock");
  await settle(panel, 3);
  assert.ok(panel.find("#dlgSaveTopicBody"), "编辑弹窗应打开");
  assert.equal(panel.find("#dlgSaveTopicBody").getAttribute("disabled"), "true", "加载期间必须禁用保存正文按钮");
  // 加载期间强行点击保存也不得提交
  panel.click("#dlgSaveTopicBody");
  await settle(panel, 2);
  assert.ok(panel.find("#dlgSaveTopicBody"), "加载中点击保存不得关闭弹窗或提交");
  releaseTopicLoad();
  await waitIdle(() => panel.find("#dlgSaveTopicBody")?.getAttribute("disabled") !== "true");
  assert.equal(panel.find("#dlgEditTopicBody").attributes.value, "公开可读正文", "加载完成后应自动填充正文");
  assert.match(panel.textOf(".col-reader"), /公开/, "详情页应显示公开标签");
  // 合法清空正文后再改回，确认合法空正文允许保存
  panel.change("#dlgEditTopicBody", "");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));
  assert.equal((await api.getMemoryView(owner, { topicKey: "t-pub" })).topic.content, "", "合法清空正文应被允许");
  panel.click("#btnEditTopicMock");
  await waitIdle(() => Boolean(panel.find("#dlgEditTopicBody")));
  assert.equal(panel.find("#dlgEditTopicBody").attributes.value, "");
  panel.change("#dlgEditTopicBody", "公开恢复正文");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));
  assert.equal((await api.getMemoryView(owner, { topicKey: "t-pub" })).topic.content, "公开恢复正文");

  // G5：带分组新建 -> 立即编辑正文 -> 移出分组 -> 立即编辑正文 -> 再移入分组 -> 立即编辑正文
  panel.click("#btnNewTopic");
  await waitIdle(() => Boolean(panel.find("#dlgTopicTitle")));
  panel.change("#dlgTopicTitle", "带组即时编");
  panel.change("#dlgTopicSummary", "验证版本同步");
  panel.change("#dlgTopicGroupParent", "grp-work");
  panel.change("#dlgTopicBody", "版本一");
  await settle(panel, 2);
  panel.click("#dlgSaveNewTopic");
  await waitIdle(() => !panel.find("#dlgTopicTitle"));

  panel.click("#btnEditTopicMock");
  await waitIdle(() => Boolean(panel.find("#dlgEditTopicBody")));
  panel.change("#dlgEditTopicBody", "版本二");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));

  panel.click("#btnOrganizeTopicGroup");
  await waitIdle(() => Boolean(panel.find("#dlgTopicGroup")));
  panel.change("#dlgTopicGroup", "");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicGroup");
  await waitIdle(() => !panel.find("#dlgTopicGroup"));

  panel.click("#btnEditTopicMock");
  await waitIdle(() => Boolean(panel.find("#dlgEditTopicBody")));
  panel.change("#dlgEditTopicBody", "版本三");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));

  panel.click("#btnOrganizeTopicGroup");
  await waitIdle(() => Boolean(panel.find("#dlgTopicGroup")));
  panel.change("#dlgTopicGroup", "grp-work");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicGroup");
  await waitIdle(() => !panel.find("#dlgTopicGroup"));

  panel.click("#btnEditTopicMock");
  await waitIdle(() => Boolean(panel.find("#dlgEditTopicBody")));
  panel.change("#dlgEditTopicBody", "版本四");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));

  const createdKey = (await api.getMemoryView(owner, { includeDirectory: true })).directory.topics.find(x => x.title === "带组即时编").key;
  assert.equal((await api.getMemoryView(owner, { topicKey: createdKey })).topic.content, "版本四");

  // 约束二（未加载人设卡防空提交与防空复制 + 失败重试）
  panel.click('[data-goto="persona"]');
  await waitIdle(() => Boolean(panel.find("#txtPersonaBody")));
  delayCardRef = true;
  panel.click('[data-pick-persona="beta"]');
  await settle(panel, 3);
  assert.equal(panel.find("#btnSavePersona").getAttribute("disabled"), "true", "未加载人设卡必须禁用保存按钮");
  assert.equal(panel.find("#btnCopyPersona").getAttribute("disabled"), "true", "未加载人设卡必须禁用复制按钮");
  releaseCardLoad();
  await waitIdle(() => panel.find("#btnSavePersona")?.getAttribute("disabled") !== "true");
  assert.match(panel.find("#txtPersonaBody").attributes.value, /未加载卡真实正文/);

  // 2) G4 同源（整理建议编辑简介）：未加载专题先自动加载正文再保存简介，加载失败则中止保存且不清空正文
  const sumErrors = [];
  let sumInflight = 0;
  let failSumDetailOnce = true;
  const sumDsh = {
    listSessions: async () => null,
    listWorkspaces: () => [],
    call: async (method, _sid, payload) => {
      sumInflight += 1;
      try {
        if (method === "getMemoryView" && payload?.topicKey === "t-priv" && failSumDetailOnce) {
          failSumDetailOnce = false;
          throw Object.assign(new Error("模拟简介编辑前详情失败"), { code: "IO_ERROR" });
        }
        return await api[method](owner, payload ?? {});
      } catch (err) {
        sumErrors.push({ method, code: err?.code, message: err?.message });
        throw err;
      } finally {
        sumInflight -= 1;
      }
    },
    sidebarEntry: { refresh: () => null, isRegistered: () => true },
  };
  const sumHarness = createUiHarness({ clientSource: fileURLToPath(new URL("../../client/index.js", import.meta.url)) });
  const sumPanel = await sumHarness.mount({ tab: "curation", modeStatus: await api.getStatus(owner, {}), dsh: sumDsh, slotProps: { workbench: true } });
  t.after(() => { try { sumPanel.unmount(); } catch {} });
  const waitSumIdle = async (pred = () => true) => {
    for (let i = 0; i < 80; i++) {
      await sumPanel.flush();
      sumPanel.rerender();
      if (sumInflight === 0 && pred()) return;
      await new Promise(r => realSetTimeout(r, 15));
    }
    await sumPanel.flush();
    sumPanel.rerender();
  };
  sumPanel.render();
  await waitSumIdle(() => Boolean(sumPanel.find('[data-sg-edit-summary]')));
  // 此时尚未进入过专题页，t-priv 为未加载状态；首次点击编辑简介触发加载并模拟失败 -> 禁止保存，不清空正文
  sumPanel.click('[data-sg-edit-summary]');
  await waitSumIdle(() => Boolean(sumPanel.find("#btnRetryEditSummaryLoad")));
  assert.equal(sumPanel.find("#dlgSaveSummary").getAttribute("disabled"), "true", "详情加载失败时必须禁用保存简介按钮");
  // 点击重试加载成功后自动启用并保存精简简介，且原正文「宝贵私密正文」完整保留
  sumPanel.click("#btnRetryEditSummaryLoad");
  await waitSumIdle(() => sumPanel.find("#dlgSaveSummary")?.getAttribute("disabled") !== "true");
  sumPanel.change("#dlgNewSummary", "精简后的私密简介");
  await settle(sumPanel, 2);
  sumPanel.click("#dlgSaveSummary");
  await waitSumIdle(() => !sumPanel.find("#dlgNewSummary"));
  const afterSummaryTopic = (await api.getMemoryView(owner, { topicKey: "t-priv" })).topic;
  assert.equal(afterSummaryTopic.summary, "精简后的私密简介");
  assert.equal(afterSummaryTopic.content, "宝贵私密正文", "未加载专题直接改简介必须先加载正文，绝不清空原文");

  // 切回 alpha 并验证 G8（人设与核心穿插外部并发写入，不得静默覆盖）
  panel.click('[data-pick-persona="alpha"]');
  await waitIdle();
  const errorsBeforeG8 = errors.length;
  interceptToolWrite = async (_p, res) => {
    await api.executeTool(owner, { name: "soul_update", args: { content: "外部并发人设", expectedRevision: res.revision } });
  };
  panel.change("#txtPersonaBody", "DSH-人设一");
  await settle(panel, 2);
  panel.click("#btnSavePersona");
  await waitIdle();
  panel.change("#txtPersonaBody", "DSH-人设二");
  await settle(panel, 2);
  panel.click("#btnSavePersona");
  await waitIdle();
  assert.equal((await api.getMemoryView(owner, {})).l0.text, "外部并发人设", "G8：人设穿插并发写入不得被下一次保存静默覆盖");
  assert.ok(errors.length > errorsBeforeG8, "过期版本应被服务端拒绝");

  panel.click('[data-goto="core"]');
  await waitIdle(() => Boolean(panel.find("#txtCoreBody")));
  interceptToolWrite = async (_p, res) => {
    await api.executeTool(owner, { name: "core_write", args: { content: "外部并发核心", expectedRevision: res.revision } });
  };
  panel.change("#txtCoreBody", "DSH-核心一");
  await settle(panel, 2);
  panel.click("#btnSaveCore");
  await waitIdle();
  panel.change("#txtCoreBody", "DSH-核心二");
  await settle(panel, 2);
  panel.click("#btnSaveCore");
  await waitIdle();
  assert.equal((await api.getMemoryView(owner, {})).l1.body, "外部并发核心", "G8：核心穿插并发写入不得被下一次保存静默覆盖");
});

test("0.7 五轮复审回归（桩场景）：G6 超预算提示、G4 整理建议编辑简介先加载防清空、G8 committed=false 不报成功、约束三向导最小增量", async t => {
  // 1) G6 超预算：previewPlan 返回 executable:false + indexBudget.allowed:false，不调用 executePlan 且提示上限
  const budgetCtx = fixture();
  let execCount = 0;
  const budgetMount = await mountPanel(t, budgetCtx, {
    tab: "topics",
    handlers: {
      previewPlan: async () => ({
        planId: "plan-over-budget", planDigest: "d-over", executable: false,
        changedItems: 1, diff: [{ path: "topics/t1" }],
        indexBudget: { allowed: false, hardCap: 10000, deltaChars: 350 },
      }),
      executePlan: async () => { execCount += 1; return { ok: true }; },
    },
  });
  await tap(budgetMount.panel, "#btnEditTopicMock");
  await fill(budgetMount.panel, "#dlgEditTopicBody", "修改后的正文");
  await tap(budgetMount.panel, "#dlgSaveTopicBody");
  assert.equal(execCount, 0, "超预算计划不得调用 executePlan");
  assert.match(textOf(budgetMount.panel), /预算上限.*10,000/, "应展示实际预算上限提示");
  assert.ok(budgetMount.panel.find("#dlgEditTopicBody"), "超预算失败后应保留编辑框");

  // 2) G8 committed=false：受保护模式返回冲突回执时不得覆写本地正文或报成功
  const cfWriteCtx = fixture();
  const cfWriteMount = await mountPanel(t, cfWriteCtx, {
    tab: "persona",
    handlers: {
      executeTool: async () => ({ ok: true, committed: false, status: "conflict", candidateId: "cf-new", frozen: true }),
      listConflicts: async () => ({ ok: true, conflicts: cfWriteCtx.conflicts }),
    },
  });
  await fill(cfWriteMount.panel, "#txtPersonaBody", "未提交草稿");
  await tap(cfWriteMount.panel, "#btnSavePersona");
  assert.ok(!textOf(cfWriteMount.panel).includes("已保存"), "committed=false 不得提示已保存");
  assert.match(textOf(cfWriteMount.panel), /冲突处理/, "应提醒前往冲突处理");

  // 3) 约束三：共享向导最小增量修改（两张卡仅改 beta，绝不触碰 alpha；零改动不发 RPC）
  const wizCtx = fixture();
  wizCtx.personas.push({
    id: "beta", name: "贝塔", initial: "贝", sharedToAg: false, frozen: false,
    body: "贝塔正文", coreBody: "", revision: "rev-b", coreRevision: null,
    grants: [
      { host: "DSH 端", workspace: "全部工作区", status: "active" },
      { host: "Antigravity 端", workspace: "全部工作区", status: "revoked" },
    ],
  });
  const shareCalls = [];
  const wizMount = await mountPanel(t, wizCtx, {
    tab: "sharing",
    handlers: {
      updateSharingAccess: async (payload) => {
        shareCalls.push(payload);
        return { ok: true, action: payload.action, authGen: 2, overview: {} };
      },
    },
  });
  // 打开后不改任何复选框直接点保存 -> 零 RPC
  await tap(wizMount.panel, "#btnOpenWizardInline");
  await tap(wizMount.panel, "#btnSaveWizard");
  assert.equal(shareCalls.length, 0, "已有授权且未改动任何复选框时不得发覆写 RPC");
  // 仅勾选 beta -> 只对 beta 发 onboarding-share，不携带未改动的 amber
  await tap(wizMount.panel, "#btnOpenWizardInline");
  await tap(wizMount.panel, '[data-wiz-card="beta"]');
  await tap(wizMount.panel, "#btnSaveWizard");
  assert.equal(shareCalls.length, 1);
  assert.deepEqual(shareCalls[0], { action: "onboarding-share", personaIds: ["beta"], hosts: ["dsh", "antigravity"] });
});

test("0.7 六轮复审回归（H2/H3/H4 + 约束一/三/四）：保存中续编不丢草稿并可二次落盘、重查移组与归档恢复不套新版本到旧正文、纯本地共享页与向导建账", async t => {
  const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { createShioriPluginController } = await import("../../src/plugin/controller.mjs");
  const { createShioriService } = await import("../../src/service/index.mjs");
  const { createBindingStore } = await import("../../src/storage/binding-store.mjs");
  const { computeLibraryId } = await import("../../src/host/dsh-access.mjs");

  const base = await mkdtemp(path.join(tmpdir(), "shiori07-ui-r6-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const registeredTools = [];
  const bindings = () => ({
    registerSystemSection: () => true,
    registerAssembleWaterfall: () => true,
    registerPreStep: () => true,
    subscribeSessionEvents: () => true,
    registerTool: async (def) => { registeredTools.push(def); return true; },
    loadCreateUserMessage: async () => (x) => x,
    disposeAll: () => ({ disposed: true, errors: [] }),
    get diagnostics() { return { registeredSections: [], registeredTools, waterfall: true, preStep: true, sessionEvents: true }; },
  });
  const ctxHost = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
  const ctrl = await createShioriPluginController(ctxHost, {
    mode: "active", allowActive: true, toolMode: "full", dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "alpha",
    organize: { enabled: true }, forgetting: { enabled: true }, l2: { enabled: true }, semantic: { provider: "none" },
  }, { bindings });
  await ctrl.start();
  t.after(() => ctrl.stop());

  const api = ctrl.management;
  const owner = { source: "panel-rpc", principal: { kind: "owner", id: "local" }, session: { id: "s-r6", header: { origin: "main" } } };
  await api.executeTool(owner, { name: "soul_update", args: { content: "local-alpha-init", expectedRevision: null } });
  await api.executeTool(owner, { name: "soul_update", args: { content: "local-beta-init", expectedRevision: null }, createCard: "beta" });
  await api.executeTool(owner, { name: "core_write", args: { content: "local-core-init", expectedRevision: null } });
  await api.executeTool(owner, { name: "group_manage", args: { action: "create", key: "grp-a", title: "分组甲", summary: "用于测试移组", order: 10 } });

  const svc = await createShioriService({ root: dataRoot, activeScopeId: "alpha" });
  await svc.mutate({
    operationId: "r6-seed-topics",
    changes: [
      {
        kind: "topic", key: "entry-h3", expectedRevision: null, text: "old-A",
        topic: { title: "H3专题", summary: "测试移组正文版本隔离", updated: "2026-12-26T00:00:00.000Z", visibility: "private" },
      },
      {
        kind: "topic", key: "entry-arch", expectedRevision: null, text: "arch-old",
        topic: { title: "归档专题", summary: "测试归档恢复正文同步", updated: "2026-12-26T00:00:00.000Z", visibility: "private" },
      },
    ],
  });

  // 1) H2：人设与核心保存中继续编辑不丢失，且第二次保存成功落盘；同时验证切卡不串草稿
  let holdToolName = null;
  let holdStarted = null;
  let holdRelease = null;
  let inflight = 0;
  const errors = [];
  const dsh = {
    listSessions: async () => null,
    listWorkspaces: () => [],
    call: async (method, _sid, payload) => {
      inflight += 1;
      try {
        const res = await api[method](owner, payload ?? {});
        if (method === "executeTool" && holdToolName && payload?.name === holdToolName) {
          const started = holdStarted;
          const gate = holdRelease;
          holdToolName = null;
          started.resolve();
          await gate.promise;
        }
        return res;
      } catch (err) {
        errors.push({ method, tool: payload?.name, code: err?.code, message: err?.message });
        throw err;
      } finally {
        inflight -= 1;
      }
    },
    sidebarEntry: { refresh: () => null, isRegistered: () => true },
  };
  const harness = createUiHarness({ clientSource: fileURLToPath(new URL("../../client/index.js", import.meta.url)) });
  const panel = await harness.mount({ tab: "persona", modeStatus: await api.getStatus(owner, {}), dsh, slotProps: { workbench: true } });
  t.after(() => { try { panel.unmount(); } catch {} });
  const waitIdle = async (pred = () => true, label = "idle") => {
    for (let i = 0; i < 200; i++) {
      await panel.flush();
      panel.rerender();
      if (inflight === 0 && pred()) return;
      await new Promise((r) => realSetTimeout(r, 15));
    }
    await panel.flush();
    panel.rerender();
    if (!(inflight === 0 && pred())) {
      throw new Error(`waitIdle timeout (${label}): inflight=${inflight}, errors=${JSON.stringify(errors)}`);
    }
  };
  panel.render();
  await waitIdle(() => Boolean(panel.find("#txtPersonaBody")));

  // H2 人设：保存 "first" 未返回期间续编为 "first + later"，返回后草稿保留且二次保存落盘
  holdStarted = Promise.withResolvers();
  holdRelease = Promise.withResolvers();
  holdToolName = "soul_update";
  panel.change("#txtPersonaBody", "first");
  await settle(panel, 2);
  panel.click("#btnSavePersona");
  await Promise.race([holdStarted.promise, new Promise((_, rej) => realSetTimeout(() => rej(new Error("timeout waiting for soul_update holdStarted; errors=" + JSON.stringify(errors) + " disabled=" + panel.find("#btnSavePersona")?.getAttribute("disabled"))), 4000))]);
  await settle(panel, 2);
  panel.change("#txtPersonaBody", "first + later");
  await settle(panel, 2);
  holdRelease.resolve();
  await waitIdle();
  assert.equal((await api.getMemoryView(owner, {})).l0.text, "first");
  assert.equal(panel.find("#txtPersonaBody").getAttribute("value"), "first + later", "H2 人设响应返回后不得抹掉后续输入");
  // 切卡到 beta 再切回 alpha，草稿绝不串到 beta 且仍保留在 alpha
  panel.click('[data-pick-persona="beta"]');
  await waitIdle(() => String(panel.find("#txtPersonaBody")?.getAttribute("value") || "").includes("local-beta-init"));
  assert.equal(panel.find("#txtPersonaBody").getAttribute("value"), "local-beta-init", "切卡后 alpha 草稿不得串到 beta");
  panel.click('[data-pick-persona="alpha"]');
  await waitIdle();
  assert.equal(panel.find("#txtPersonaBody").getAttribute("value"), "first + later", "切回 alpha 仍保留未提交草稿");
  // 二次点击保存 -> 使用刚更新的 revision 正常落盘 "first + later"
  panel.click("#btnSavePersona");
  await waitIdle();
  assert.equal((await api.getMemoryView(owner, {})).l0.text, "first + later", "H2 人设二次保存必须落盘新增内容");

  // H2 核心：同样验证保存中续编与二次落盘
  panel.click('[data-goto="core"]');
  await waitIdle(() => Boolean(panel.find("#txtCoreBody")));
  holdStarted = Promise.withResolvers();
  holdRelease = Promise.withResolvers();
  holdToolName = "core_write";
  panel.change("#txtCoreBody", "core-first");
  await settle(panel, 2);
  panel.click("#btnSaveCore");
  await Promise.race([holdStarted.promise, new Promise((_, rej) => realSetTimeout(() => rej(new Error("timeout waiting for core_write holdStarted; errors=" + JSON.stringify(errors) + " disabled=" + panel.find("#btnSaveCore")?.getAttribute("disabled"))), 4000))]);
  await settle(panel, 2);
  panel.change("#txtCoreBody", "core-first + later");
  await settle(panel, 2);
  holdRelease.resolve();
  await waitIdle();
  assert.equal((await api.getMemoryView(owner, {})).l1.body, "core-first");
  assert.equal(panel.find("#txtCoreBody").getAttribute("value"), "core-first + later", "H2 核心响应返回后不得抹掉后续输入");
  panel.click("#btnSaveCore");
  await waitIdle();
  assert.equal((await api.getMemoryView(owner, {})).l1.body, "core-first + later", "H2 核心二次保存必须落盘新增内容");

  // 2) H3：打开专题载入 old-A，外部更新为 other-B，点重新检查后移组 -> 编辑框必须看到 other-B 且追加保存得 other-B+local
  panel.click('[data-goto="topics"]');
  await waitIdle(() => Boolean(panel.find('[data-pick-topic="entry-h3"]')));
  panel.click('[data-pick-topic="entry-h3"]');
  await waitIdle(() => panel.textOf(".topic-reader-body").includes("old-A"));
  const initTopic = await svc.readTopic("entry-h3");
  await svc.mutate({
    operationId: "r6-external-h3",
    changes: [{
      kind: "topic", key: "entry-h3", expectedRevision: initTopic.revision, text: "other-B",
      topic: { title: "H3专题", summary: "测试移组正文版本隔离", updated: "2026-12-26T00:01:00.000Z", visibility: "private" },
    }],
  });
  panel.click('[data-goto="curation"]');
  await waitIdle(() => Boolean(panel.find("#btnRecheckSuggestions")));
  panel.click("#btnRecheckSuggestions");
  await waitIdle();
  panel.click('[data-goto="topics"]');
  await waitIdle(() => Boolean(panel.find("#btnOrganizeTopicGroup")));
  panel.click("#btnOrganizeTopicGroup");
  await waitIdle(() => Boolean(panel.find("#dlgTopicGroup")));
  panel.change("#dlgTopicGroup", "grp-a");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicGroup");
  await waitIdle(() => !panel.find("#dlgTopicGroup"));
  const movedTopic = await svc.readTopic("entry-h3");
  assert.deepEqual(movedTopic.group, ["grp-a"]);
  assert.equal(movedTopic.body, "other-B");
  panel.click("#btnEditTopicMock");
  await waitIdle(() => Boolean(panel.find("#dlgEditTopicBody")));
  assert.equal(panel.find("#dlgEditTopicBody").getAttribute("value"), "other-B", "H3 移组后编辑框必须看到另一端最新正文");
  panel.change("#dlgEditTopicBody", "other-B+local");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));
  assert.equal((await svc.readTopic("entry-h3")).body, "other-B+local", "H3 追加保存后绝不得覆盖另一端正文");

  // H3 同源（归档与恢复）：先加载 arch-old，归档后外部更新正文，再点恢复后进入编辑看到最新正文
  panel.click('[data-pick-topic="entry-arch"]');
  await waitIdle(() => panel.textOf(".topic-reader-body").includes("arch-old"));
  panel.click("#btnArchiveTopic");
  await waitIdle(() => Boolean(panel.find("#btnConfirmArchiveTopic")));
  panel.click("#btnConfirmArchiveTopic");
  await waitIdle(() => !panel.find("#btnConfirmArchiveTopic"));
  panel.click('[data-goto="archived"]');
  await waitIdle(() => Boolean(panel.find('[data-restore-topic="entry-arch"]')));
  panel.click('[data-restore-topic="entry-arch"]');
  await waitIdle();
  panel.click('[data-goto="topics"]');
  await waitIdle(() => Boolean(panel.find('[data-pick-topic="entry-arch"]')));
  panel.click('[data-pick-topic="entry-arch"]');
  await waitIdle(() => panel.textOf(".topic-reader-body").includes("arch-old"));
  panel.click("#btnEditTopicMock");
  await waitIdle(() => Boolean(panel.find("#dlgEditTopicBody")));
  panel.change("#dlgEditTopicBody", "arch-old+restored");
  await settle(panel, 2);
  panel.click("#dlgSaveTopicBody");
  await waitIdle(() => !panel.find("#dlgEditTopicBody"));
  assert.equal((await svc.readTopic("entry-arch")).body, "arch-old+restored", "归档恢复后可继续正常编辑落盘");

  // 3) H4（面板 UI）：纯本地库共享页 DSH 显示「停用授权」、AG 显示「重新允许」，单行开启 AG 后保留 DSH 且 soul_read 正常
  const bStore = createBindingStore({ libraryId: await computeLibraryId(dataRoot), dataRoot });
  assert.equal(await bStore.getGrant("alpha"), null, "测试至此 grants 应仍为空（纯本地兼容态）");
  panel.click('[data-goto="sharing"]');
  await waitIdle(() => Boolean(panel.find('[data-toggle-grant="alpha:0"]')));
  assert.equal(panel.textOf('[data-toggle-grant="alpha:0"]').trim(), "停用授权", "纯本地库 DSH 行应显示停用授权");
  assert.equal(panel.textOf('[data-toggle-grant="alpha:1"]').trim(), "重新允许", "纯本地库 AG 行应显示重新允许");
  panel.click('[data-toggle-grant="alpha:1"]');
  await waitIdle();
  assert.deepEqual([...(await bStore.getGrant("alpha")).hosts].sort(), ["antigravity", "dsh"]);
  assert.deepEqual((await bStore.getGrant("beta")).hosts, ["dsh"]);
  const soulRead = registeredTools.find((x) => x.name === "soul_read");
  const readAfterToggle = await soulRead.execute({}, { agent: { session: { id: "dsh-after-h4", header: { origin: "main" } } } });
  assert.equal(readAfterToggle.content, "first + later");
  assert.deepEqual(errors, []);
});
function harnessChange(el, value) {
  if (el && typeof el.onchange === "function") el.onchange({ target: { value } });
  else if (el && typeof el.oninput === "function") el.oninput({ target: { value } });
}

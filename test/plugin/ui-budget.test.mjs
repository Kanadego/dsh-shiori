// 0.5 批次 13 · s2：设置页四子页（预算 / 温度 / 闪回卡片 / 向量召回）测试。
//
// 证据级别与 ui-temperature / ui-shell 一致：真实执行 client/index.js（harness 的
// fake window.__ModuleLoader__ + 有状态 react stub + 真实宿主 zod），mount() 走真实
// 重渲染循环（state 变更 → 重新执行组件函数 → DOM 更新）。SYNTHETIC，非浏览器实机。
//
// 覆盖任务书验收：
// - 四子页都能点开并渲染至少一个可见 data-role；默认预算页；未知 id 回落预算页
//   （上一版预览在这里出过「点某页空白」白屏 bug）；
// - 预算子页：L0「不计入水位」说明、四色占用条（绿=已用 / 橙=软水位 / 红=硬阀 /
//   灰=硬顶）与派生值断言；
// - 滑条夹紧 / 联动用派生值断言（期望值由夹具 + 规则算出，不抄字面量）；
// - 闪回卡片子页：5 个 budgets.spark 字段 + persona.maxChars 全部接线，与预算
//   子页共用同一份草稿；开关单独写入；
// - 温度子页：12 项中文主名和说明，不显示内部符号；
// - ErrorBox 两行口径不变：已知码人话在前 + 原文次要行；未知码只出原文。

import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { createUiHarness } from "./ui-harness.mjs";
import { DEFAULT_TEMPERATURE_PARAMS, PARAM_SPECS } from "../../src/forgetting/params.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKQ = join(HERE, "..", "..");
const CLIENT_SRC = join(WORKQ, "client", "index.js");

const harness = createUiHarness({ clientSource: CLIENT_SRC });
await harness.install();

test.after(() => {
  harness.restore();
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const FULL_BUDGETS = {
  core: { targetChars: 8000, hardCapChars: 10000, softChars: 7500, hardChars: 9000 },
  persona: { maxChars: 12000 },
  spark: { maxChars: 600, inlineMaxChars: 100, maxCards: 5, seedCount: 3, linkCount: 2 },
};

const SPARK_FIELDS = ["maxChars", "inlineMaxChars", "maxCards", "seedCount", "linkCount"];
const SETTINGS_PAGES = ["budget", "temp", "spark", "recall", "danger"];

// 温度 12 项的中文主名（任务书对照表；测试内独立一份，面板改名必须同步这里）。
const TEMPERATURE_LABELS = {
  s0Days: ["新专题降到一半所需天数", "新建时为 100 分。天数越多，闲置时降温越慢。"],
  sMaxDays: ["降温时间上限（天）", "多次使用会延缓降温。即使常用，降到一半最多也需要这么多天。"],
  consolidateGain: ["使用后延缓降温的程度", "越大，隔一段时间再读或修改后，热度保持得越久。"],
  readAlpha: ["阅读升温幅度", "每次有效阅读补回一部分热度。"],
  updatedFloor: ["修改后的最低热度", "修改正文后，低于这个分数就升到这里，已经更高则保持原分。"],
  readDedupHours: ["重复阅读间隔（小时）", "在这段时间内反复阅读同一专题，只升温一次。"],
  coolThreshold: ["冷却线", "低于此分数才可能自动归档。调高后，更多专题容易变冷。"],
  restoreThreshold: ["恢复线", "自动归档的专题达到这个分数才可能恢复，手动归档不受影响。"],
  minCooldownDays: ["归档前观察期（天）", "新专题至少保留这么多天。使用记录积累不足时也会暂缓归档。"],
  minRestoreGraceDays: ["恢复后保护期（天）", "刚恢复的专题在此期间不会再次自动归档。"],
  maxOpsPerRun: ["每轮最多处理（篇）", "限制一次自动整理能归档或恢复的总篇数。"],
  evaluateEveryHours: ["检查间隔（小时）", "距离上次成功检查至少这么久，才会再次自动检查。"]
};

// 真实占用（字符数）；占用条宽度 / 标记位置一律由它和草稿值派生。
const OCCUPANCY_CHARS = 2000;

const SEMANTIC_DTO = {
  enabled: true,
  provider: "local",
  model: "Xenova/bge-small-zh-v1.5",
  ready: false,
  modelInstalled: false,
  modelDir: "/data/models",
  vectors: 0,
  rebuild: { running: false, phase: "idle", done: 0, total: 0, error: null },
  download: { running: false, phase: "idle" },
};

function makeScope({ mutateReject } = {}) {
  const state = {
    revision: 1,
    value: {
      l2: {enabled:false,clustersVersion:3},
      budgets: clone(FULL_BUDGETS),
      temperature: clone(DEFAULT_TEMPERATURE_PARAMS),
    },
    mutateCalls: [],
  };
  const scope = {
    getSnapshot: () => ({ status: "ready", revision: state.revision, value: clone(state.value) }),
    mutate: async (ops, revision) => {
      state.mutateCalls.push({ ops: clone(ops), revision });
      if (mutateReject) throw mutateReject;
      for (const op of ops) {
        if (op.path.join(".") === "l2.enabled") state.value.l2.enabled = op.value;
        if (op.op === "set" && op.path[0] === "budgets") state.value.budgets = clone(op.value);
      }
      state.revision += 1;
      return true;
    },
  };
  return { state, scope };
}

function makeDsh({ scope } = {}) {
  const calls = [];
  const dsh = {
    call: async (method, sessionId, payload) => {
      calls.push({ method, sessionId, payload });
      if (method === "getStatus") {
        return {
          mode: "active",
          configured: true,
          scope: "amber",
          personas: [],
          capabilities: { l2: true, organize: true, forgetting: true, tools: true, sections: true },
          occupancy: { l0Chars: 0, l1Chars: OCCUPANCY_CHARS, l0Budget: FULL_BUDGETS.persona.maxChars, l1HardCap: FULL_BUDGETS.core.hardCapChars },
          diagnostics: { semantic: clone(SEMANTIC_DTO) },
        };
      }
      if (method === "getTemperatureSettings") {
        return {
          current: clone(DEFAULT_TEMPERATURE_PARAMS),
          defaults: clone(DEFAULT_TEMPERATURE_PARAMS),
          specs: clone(PARAM_SPECS),
          crossChecks: [],
          hysteresis: 10,
          audit: [],
        };
      }
      if (method === "executeTool") return {};
      return {};
    },
    configScope: () => scope,
    listSessions: async () => [{ sessionId: "session-A" }],
  };
  return { dsh, calls };
}

async function settle(panel, { rounds = 8 } = {}) {
  for (let i = 0; i < rounds; i += 1) {
    panel.rerender();
    await panel.flush();
  }
}

async function mountSettings(dsh) {
  const panel = await harness.mount({ tab: "budgets", dsh });
  await settle(panel);
  return panel;
}

async function openPage(panel, id) {
  assert.ok(panel.click(`[data-role="settings-tab-${id}"]`), "点击子页按钮：" + id);
  await settle(panel);
}

// data-path 里带点（core.softChars），harness 的简化选择器会把点误当 class——
// 统一按属性精确扫描，不拼选择器字符串。
function findInput(panel, path) {
  return panel.findAll("input").find((el) => el.getAttribute("data-path") === path) || null;
}

function inputValue(panel, path) {
  const input = findInput(panel, path);
  return input ? input.getAttribute("value") : null;
}

function changeInput(panel, path, value) {
  const input = findInput(panel, path);
  assert.ok(input, "input rendered for " + path);
  assert.equal(typeof input.onchange, "function", "input has onChange: " + path);
  input.onchange({ target: { value } });
}

// ---------------------------------------------------------------------------
// 子页骨架
// ---------------------------------------------------------------------------

test("子页切换：五按钮 + 默认预算页；每页至少一个可见 data-role；未知 id 回落预算页", async () => {
  const { scope } = makeScope();
  const { dsh } = makeDsh({ scope });
  const panel = await mountSettings(dsh);
  try {
    assert.ok(panel.find('[data-role="settings-seg"]'), "子页切换容器 settings-seg 渲染");
    for (const id of SETTINGS_PAGES) {
      assert.ok(panel.find(`[data-role="settings-tab-${id}"]`), "子页按钮存在：" + id);
    }
    // 默认预算页：只有预算页容器可见。
    const budgetTab = panel.find('[data-role="settings-tab-budget"]');
    assert.equal(budgetTab.getAttribute("aria-pressed"), "true", "默认高亮预算子页");
    assert.ok(panel.find('[data-role="settings-page-budget"]'), "默认渲染预算页");
    for (const id of SETTINGS_PAGES.filter((page) => page !== "budget")) {
      assert.equal(panel.find(`[data-role="settings-page-${id}"]`), null, "非当前页不渲染：" + id);
    }
    // 每页一个可见 data-role（预算页：占用条）。
    assert.ok(panel.find('[data-role="budget-occupancy"]'), "预算页可见 data-role=budget-occupancy");

    // 温度子页：温度卡片。
    await openPage(panel, "temp");
    assert.ok(panel.find('[data-role="settings-page-temp"]'), "温度页容器");
    assert.ok(panel.find('[data-role="temperature-settings"]'), "温度页可见 data-role=temperature-settings");

    // 闪回卡片子页：说明卡。
    await openPage(panel, "spark");
    assert.ok(panel.find('[data-role="settings-page-spark"]'), "闪回卡片页容器");
    assert.ok(panel.find('[data-role="settings-spark"]'), "闪回卡片页可见 data-role=settings-spark");

    // 向量召回子页：语义召回卡 + 两个按钮。
    await openPage(panel, "recall");
    assert.ok(panel.find('[data-role="settings-page-recall"]'), "向量召回页容器");
    assert.ok(panel.find('[data-role="semantic-recall"]'), "向量召回页可见 data-role=semantic-recall");
    assert.ok(panel.findAll("button").some((el) => panel.textOfEl(el) === "重建向量"), "重建向量按钮在场");
    assert.ok(panel.find('[data-role="settings-page-budget"]') === null, "切走后预算页不再渲染");

    // 数据与卸载子页：危险操作卡（0.5.0 从整理页折叠里搬出来，不再深藏）。
    await openPage(panel, "danger");
    assert.ok(panel.find('[data-role="settings-page-danger"]'), "数据与卸载页容器");
    assert.ok(panel.find('[data-role="settings-head-danger"]'), "数据与卸载页头");
    // 回归：settingsPageNode(id, body) 只收一个 body 节点——多段内容没包 fragment 时
    // StatusTab 会被静默丢掉，整页只剩说明句（真实 UI 白屏过）。
    const dangerText = panel.textOf('[data-role="settings-page-danger"]');
    // 合成 dsh 的 getStatus 不回显 dataRoot → StatusTab 出「加载中…」占位；两者都证明
    // 内嵌的 StatusTab 没被 settingsPageNode 丢掉。
    assert.ok(dangerText.includes("只删 dataRoot") || dangerText.includes("加载中…"),
      "danger 页内嵌 StatusTab 的危险操作卡可见（或加载中占位）");
    assert.ok(panel.find('[data-role="destroy-data-card"]') || dangerText.includes("加载中…"), "危险操作卡本体（或加载中占位）在");

    // 回预算页。
    await openPage(panel, "budget");
    assert.ok(panel.find('[data-role="settings-page-budget"]'), "可切回预算页");

    // 未知 id 回落预算页：直接篡改组件本地 state（不靠 UI 能点到不存在的页）。
    await openPage(panel, "temp");
    const stateIndex = panel.host.states.indexOf("temp");
    assert.ok(stateIndex >= 0, "子页状态存组件本地 state");
    panel.host.states[stateIndex] = "no-such-subpage";
    panel.rerender();
    await panel.flush();
    assert.ok(panel.find('[data-role="settings-page-budget"]'), "未知 id → 回落预算页（不白屏）");
    assert.equal(panel.find('[data-role="settings-page-temp"]'), null, "未知 id 不残留其它页");
    assert.ok(panel.find('[data-role="settings-seg"]'), "回落时切换控件仍在");
  } finally {
    panel.unmount();
  }
});

// ---------------------------------------------------------------------------
// 预算子页
// ---------------------------------------------------------------------------

test("预算子页：四色占用条（绿已用/橙软/红硬/灰硬顶）+ L0「不计入水位」；位置由占用与草稿派生", async () => {
  const { scope } = makeScope();
  const { dsh } = makeDsh({ scope });
  const panel = await mountSettings(dsh);
  try {
    const page = panel.find('[data-role="settings-page-budget"]');
    assert.ok(page, "预算页渲染");
    const text = panel.textOf('[data-role="settings-page-budget"]');
    assert.ok(text.includes("不计入水位"), "L0 人设卡注明不计入水位");
    assert.ok(panel.find('[data-role="persona-max-note"]'), "L0 说明有 data-role");

    const cap = FULL_BUDGETS.core.hardCapChars;
    const soft = FULL_BUDGETS.core.softChars;
    const hard = FULL_BUDGETS.core.hardChars;
    const pct = (value) => (value / cap) * 100 + "%";

    const fill = panel.find('[data-role="budget-occupancy-fill"]');
    assert.ok(fill, "已用填充段渲染");
    assert.equal(fill.style.width, pct(OCCUPANCY_CHARS), "已用宽度 = 占用/硬顶（派生）");
    assert.equal(fill.style.background, "var(--dshi-safe)", "未过软水位 → 绿色 token");

    const softMark = panel.find('[data-role="budget-occupancy-soft"]');
    assert.equal(softMark.style.left, pct(soft), "软水位刻度位置派生自 softChars");
    assert.ok(softMark.style.background.includes("--dshi-warn"), "软水位 = 橙色 token");
    assert.equal(softMark.getAttribute("title"), "软水位 " + soft + " 字符");

    const hardMark = panel.find('[data-role="budget-occupancy-hard"]');
    assert.equal(hardMark.style.left, pct(hard), "硬阀刻度位置派生自 hardChars");
    assert.ok(hardMark.style.background.includes("--dshi-danger"), "硬阀 = 红色 token");

    const capMark = panel.find('[data-role="budget-occupancy-cap"]');
    assert.ok(capMark, "硬顶刻度渲染");
    assert.equal(Number(capMark.style.right), 0, "硬顶刻度贴右端（100%）");
    assert.ok(capMark.style.background.includes("--dshi-text-dim"), "硬顶 = 灰色 token");
  } finally {
    panel.unmount();
  }
});

test("预算子页滑条：改硬顶后两滑条按夹紧规则联动（派生值断言，不写字面量）", async () => {
  const { scope } = makeScope();
  const { dsh } = makeDsh({ scope });
  const panel = await mountSettings(dsh);
  try {
    const sliders = panel.findAll('input[type="range"]');
    assert.equal(sliders.length, 2, "两条真滑条（软水位 / 硬阀）");
    assert.equal(findInput(panel, "core.softChars").getAttribute("min"), "1",
      "软水位滑条下限固定为 1（服务端要求 ≥1 字符）");

    // 改硬顶：硬阀被夹到「硬顶 - 1」，软水位被夹到「硬阀 - 1」。
    const newCap = Math.floor(FULL_BUDGETS.core.hardCapChars / 2);
    changeInput(panel, "core.hardCapChars", String(newCap));
    await settle(panel);
    const expectedHard = Math.min(FULL_BUDGETS.core.hardChars, newCap - 1);
    const expectedSoft = Math.min(FULL_BUDGETS.core.softChars, expectedHard - 1);

    assert.equal(inputValue(panel, "core.hardChars"), String(expectedHard), "硬阀滑条值 = min(原值, 硬顶-1)");
    assert.equal(inputValue(panel, "core.hardChars.num"), String(expectedHard), "硬阀数字框与滑条同源");
    assert.equal(findInput(panel, "core.hardChars").getAttribute("max"), String(newCap - 1),
      "硬阀滑条上限 = 硬顶 - 1");
    assert.equal(inputValue(panel, "core.softChars"), String(expectedSoft), "软水位 = min(原值, 硬阀-1)");
    assert.equal(inputValue(panel, "core.softChars.num"), String(expectedSoft), "软水位数字框与滑条同源");
    assert.equal(findInput(panel, "core.softChars").getAttribute("max"), String(expectedHard - 1),
      "软水位滑条上限 = 硬阀 - 1");

    // 百分比只显示、不落盘、不参与校验：由当前字符数 ÷ 硬顶现算（派生断言）。
    const pctOf = (chars, capValue) => (Math.round((chars / capValue) * 1000) / 10) + "%";
    assert.ok(panel.textOf('[data-role="water-percent-softChars"]').includes(pctOf(expectedSoft, newCap)),
      "软水位旁显示「字符数 + 占硬顶百分比」（派生自 softChars/hardCapChars）");
    assert.ok(panel.textOf('[data-role="water-percent-hardChars"]').includes(pctOf(expectedHard, newCap)),
      "硬阀旁显示「字符数 + 占硬顶百分比」（派生自 hardChars/hardCapChars）");

    // 反向联动：把硬阀再压低 → 软水位跟着压到「硬阀 - 1」。
    const lowerHard = Math.max(2, Math.floor(expectedHard / 2));
    changeInput(panel, "core.hardChars.num", String(lowerHard));
    await settle(panel);
    const expectedSoft2 = Math.min(expectedSoft, lowerHard - 1);
    assert.equal(inputValue(panel, "core.softChars"), String(expectedSoft2), "硬阀下调后软水位被夹到硬阀-1（派生）");
    assert.equal(findInput(panel, "core.softChars").getAttribute("max"), String(lowerHard - 1),
      "软水位滑条上限随硬阀同步");
  } finally {
    panel.unmount();
  }
});

test("ErrorBox 两行口径不变：已知码人话在前 + 原文次要行；未知码只出原文", async () => {
  // 已知码：INVALID_INPUT → 人话主行 + 原文弱化行。
  const known = makeScope({
    mutateReject: Object.assign(new Error("core.hardCapChars must be positive"), { code: "INVALID_INPUT" }),
  });
  const knownDsh = makeDsh({ scope: known.scope });
  const panel = await mountSettings(knownDsh.dsh);
  try {
    const form = panel.find("form");
    assert.ok(form && typeof form.onsubmit === "function", "预算保存表单可提交");
    form.onsubmit({ preventDefault() {} });
    await settle(panel);
    const boxes = panel.findAll(".dshi_error").filter((el) => panel.textOfEl(el).includes("输入参数被拒绝"));
    assert.equal(boxes.length, 1, "已知码出现人话主行");
    const boxText = panel.textOfEl(boxes[0]);
    assert.ok(boxText.startsWith("输入参数被拒绝"), "人话在前");
    assert.ok(boxText.includes("[INVALID_INPUT] core.hardCapChars must be positive"), "原文行保留 code + message");
    // 原文行是字号 11px 的次要行：在盒子子树里找带 [code] 的小字节点。
    const rawNode = (function findRaw(node) {
      if (!node || node.nodeType !== 1) return null;
      if (node.style && node.style.fontSize === "11px"
        && panel.textOfEl(node).includes("[INVALID_INPUT]")) return node;
      for (const kid of node.children) {
        const hit = findRaw(kid);
        if (hit) return hit;
      }
      return null;
    })(boxes[0]);
    assert.ok(rawNode, "原文以次要样式（11px）单独成行");
  } finally {
    panel.unmount();
  }

  // 未知码：只出原文，不加人话前缀。
  const unknown = makeScope({
    mutateReject: Object.assign(new Error("boom"), { code: "shiori/denied" }),
  });
  const unknownDsh = makeDsh({ scope: unknown.scope });
  const panel2 = await mountSettings(unknownDsh.dsh);
  try {
    const form2 = panel2.find("form");
    form2.onsubmit({ preventDefault() {} });
    await settle(panel2);
    const boxes = panel2.findAll(".dshi_error").filter((el) => panel2.textOfEl(el).includes("[shiori/denied]"));
    assert.equal(boxes.length, 1, "未知码原文照出");
    const boxText = panel2.textOfEl(boxes[0]);
    assert.equal(boxText, "[shiori/denied] boom", "未知码只出原文（不加前缀、不加人话）");
  } finally {
    panel2.unmount();
  }
});

// ---------------------------------------------------------------------------
// 闪回卡片子页
// ---------------------------------------------------------------------------

test("闪回卡片子页：5 个 budgets.spark 字段全接线（共用草稿），无占位和重复说明；persona.maxChars 只属预算页", async () => {
  const { scope } = makeScope();
  const { dsh } = makeDsh({ scope });
  const panel = await mountSettings(dsh);
  try {
    await openPage(panel, "spark");
    assert.ok(panel.find('[data-role="settings-page-spark"]'), "闪回卡片页渲染");
    for (const key of SPARK_FIELDS) {
      assert.equal(inputValue(panel, "spark." + key), String(FULL_BUDGETS.spark[key]),
        "接线 budgets.spark." + key);
    }
    // 0.5.0 转正：persona.maxChars 是 L0 字段，不再混进 L2 的闪回卡片子页。
    assert.equal(panel.find('[data-path="persona.maxChars"]'), null, "闪回卡片子页不再出现 L0 的 persona.maxChars");
    const text = panel.textOf('[data-role="settings-page-spark"]');
    assert.ok(text.includes("种子数 + 关联数不得超过单次最多卡片数"), "seedCount/linkCount 与 maxCards 的关系有说明");
    assert.doesNotMatch(text,/待后端提供|回看天数/);
    assert.equal(text.split("正文超过这个字数").length,2);

    // 13-5 去重：预算子页只留 L0/L1，L2 五个 spark 字段只在闪回卡片子页出现一次。
    await openPage(panel, "budget");
    const budgetSparkInputs = panel.findAll("input")
      .filter((el) => String(el.getAttribute("data-path") || "").startsWith("spark."));
    assert.equal(budgetSparkInputs.length, 0, "预算子页不再重复铺 5 个 spark 字段");
    assert.equal(inputValue(panel, "persona.maxChars"), String(FULL_BUDGETS.persona.maxChars),
      "persona.maxChars 归预算页接线（L0 只出现一次）");
    assert.equal(panel.find('[data-role="settings-page-budget"]').children.length > 0, true, "预算页仍有 L0/L1 内容（不留空容器）");

    // 草稿仍共用一份：闪回页改 maxCards → 切走再切回，改动保留（不因换页丢草稿）。
    await openPage(panel, "spark");
    const nextMaxCards = FULL_BUDGETS.spark.maxCards - 1;
    changeInput(panel, "spark.maxCards", String(nextMaxCards));
    await settle(panel);
    await openPage(panel, "temp");
    await openPage(panel, "spark");
    assert.equal(inputValue(panel, "spark.maxCards"), String(nextMaxCards), "切页签后草稿保留（同一份组件草稿）");
  } finally {
    panel.unmount();
  }
});

// ---------------------------------------------------------------------------
// 温度子页
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 评审补例：语义召回块同一时刻只在 DOM 一处（防两份同时轮询 / 两个重建按钮）
// ---------------------------------------------------------------------------

function countRole(panel, role) {
  return panel.findAll(`[data-role="${role}"]`).length;
}

function descendantsOf(el, predicate) {
  const out = [];
  (function walk(node) {
    for (const child of node.children || []) {
      if (predicate(child)) out.push(child);
      walk(child);
    }
  })(el);
  return out;
}

function clickSectionTab(panel, label) {
  const tab = panel.findAll("button").find((el) => panel.textOfEl(el) === label);
  assert.ok(tab, "页签按钮存在：" + label);
  tab.onclick();
}

test("语义召回块：只保留设置页向量召回子页一处；专题整理页不再渲染（下载 / 重建只在设置页）", async () => {
  const { scope } = makeScope();
  const { dsh } = makeDsh({ scope });
  // 13-5：语义召回卡从专题整理页裁撤，全客户端只剩设置页「向量召回」子页一处。
  const settingsPanel = await mountSettings(dsh);
  try {
    assert.equal(countRole(settingsPanel, "semantic-recall"), 0, "设置页默认子页（预算）没有语义召回卡");
    await openPage(settingsPanel, "recall");
    assert.equal(countRole(settingsPanel, "semantic-recall"), 1, "向量召回子页有且只有一份");
    const page = settingsPanel.find('[data-role="settings-page-recall"]');
    const inside = descendantsOf(page, (el) => el.nodeType === 1 && el.getAttribute("data-role") === "semantic-recall");
    assert.equal(inside.length, 1, "设置页那份在 settings-page-recall 容器内");
    assert.equal(settingsPanel.findAll("button").filter((el) => settingsPanel.textOfEl(el) === "重建向量").length, 1, "同一时刻只有一个「重建向量」可点");
    assert.equal(settingsPanel.find('[data-role="organize-tab"]'), null, "设置页没有专题整理容器");
  } finally {
    settingsPanel.unmount();
  }

  const organizePanel = await harness.mount({ tab: "candidates", dsh });
  await settle(organizePanel);
  try {
    assert.equal(countRole(organizePanel, "semantic-recall"), 0, "专题整理页不再渲染语义召回卡（全客户端只剩设置页一处）");
    assert.equal(organizePanel.find('[data-role="settings-page-recall"]'), null, "专题整理页没有设置页容器");
    const buttons = organizePanel.findAll("button").map((el) => organizePanel.textOfEl(el));
    assert.equal(buttons.includes("重建向量"), false, "专题整理页不留「重建向量」残留按钮");
    assert.equal(buttons.includes("下载模型") || buttons.includes("下载中…"), false, "专题整理页不留下载模型按钮");
    assert.equal(organizePanel.text().includes("向量召回"), false, "专题整理页不留向量召回提示行");
  } finally {
    organizePanel.unmount();
  }
});

test("闪回开关单独保存，保留分簇版本和未提交的预算修改", async () => {
  const {scope,state} = makeScope();
  const panel = await mountSettings(makeDsh({scope}).dsh);
  try {
    await openPage(panel,"spark");
    changeInput(panel,"spark.maxChars","480");
    await settle(panel);
    for (const enabled of [true,false]) {
      panel.click('[data-role="spark-toggle"]');
      await settle(panel);
      assert.deepEqual(state.value.l2,{enabled,clustersVersion:3});
      assert.equal(inputValue(panel,"spark.maxChars"),"480");
      assert.deepEqual(state.value.budgets,FULL_BUDGETS);
    }
  } finally {panel.unmount();}
});

test("温度子页：12 项中文说明，不显示内部名称", async () => {
  const { scope } = makeScope();
  const { dsh } = makeDsh({ scope });
  const panel = await mountSettings(dsh);
  try {
    await openPage(panel, "temp");
    const keys = Object.keys(PARAM_SPECS);
    assert.equal(keys.length, Object.keys(TEMPERATURE_LABELS).length, "中文名表覆盖 12 项");
    for (const key of keys) {
      const row = panel.find(`[data-temp-key="${key}"]`);
      assert.ok(row, "温度参数行：" + key);
      const rowText = panel.textOfEl(row);
      for (const copy of TEMPERATURE_LABELS[key]) assert.ok(rowText.includes(copy), key + " 缺少 " + copy);
      assert.ok(!rowText.includes(key));
      assert.doesNotMatch(rowText,/无量纲|Topic|read |auto |Smax/);
      assert.ok(rowText.includes("默认") && rowText.includes("范围"));
    }
  } finally {
    panel.unmount();
  }
});

// 0.5-13-4：温度审计分组已迁入「最近变更」，设置页不得再有温度审计。
test("设置页：温度子页不再渲染 temperature-audit（审计已迁最近变更）", async () => {
  const { scope } = makeScope();
  const { dsh } = makeDsh({ scope });
  const panel = await mountSettings(dsh);
  try {
    await openPage(panel, "temp");
    assert.ok(panel.find('[data-role="temperature-settings"]'), "温度子页仍渲染");
    assert.equal(panel.find('[data-role="temperature-audit"]'), null, "设置页没有 temperature-audit 分组");
    assert.equal(panel.findAll('[data-role="temperature-audit-entry"]').length, 0, "设置页没有审计条目");
    assert.equal(panel.text().includes("尚无参数变更审计"), false, "旧审计空态文案不再出现在设置页");
  } finally {
    panel.unmount();
  }
});

// ---------------------------------------------------------------------------
// 13-5：专题整理二级分页（记忆整理 / 候选审阅与执行）
// ---------------------------------------------------------------------------

const ORGANIZE_STATUS_DTO = {
  mode: "active",
  configured: true,
  scope: "amber",
  personas: [],
  capabilities: { l2: true, organize: true, forgetting: true, tools: true, sections: true },
  occupancy: { l0Chars: 0, l1Chars: 100, l0Budget: 12000, l1HardCap: 10000 },
  diagnostics: { semantic: clone(SEMANTIC_DTO) },
};

const ORGANIZE_AUTO_STATUS = {
  scope: "amber",
  enabled: true,
  mode: "suggest",
  lastEvaluatedAt: "2026-11-21T10:00:00.000Z",
  lastEvaluatedBy: "human-turn",
  nextTrigger: { dueAt: "2026-11-22T10:00:00.000Z", hoursRemaining: 24, requiresHumanTurn: true, softWatermarkArmed: false },
  fuse: { fused: false, reasons: [], statsValid: true, statsStartedAt: "2026-11-01T00:00:00.000Z", maxEventAt: "2026-11-21T09:00:00.000Z", eventCount: 42 },
  stats: { eventCount: 42, ledgerSkipped: 0, ledgerError: null },
  params: { maxOpsPerRun: 3, evaluateEveryHours: 24, coolThreshold: 0.25, restoreThreshold: 0.5, minCooldownDays: 7, minRestoreGraceDays: 1 },
  lastRuns: [],
};

const ORGANIZE_AUTO_EVAL = {
  scope: "amber",
  evaluatedAt: "2026-11-21T11:00:00.000Z",
  trigger: "manual",
  fused: false,
  fuse: ORGANIZE_AUTO_STATUS.fuse,
  stats: { eventCount: 42, ledgerSkipped: 0, ledgerError: null, topicRows: 2, rowsSkipped: 0 },
  replay: { topics: 2, groups: 0, alarms: [] },
  candidates: [
    { operationKind: "archive-topic", key: "project-alpha", scopeId: "amber", title: "项目 α", T: 0.12, tier: "cold", ageDays: 40, reason: "自动冷却候选：T=0.12 < coolThreshold=0.25" },
    { operationKind: "unarchive-topic", key: "topic-beta", scopeId: "amber", title: "β 专题", T: 0.61, tier: "cool", ageDays: 2, reason: "自动恢复候选：archiveOrigin=auto、T=0.61 ≥ restoreThreshold=0.5" },
  ],
  plan: { ops: [], truncated: false, groupRestore: [], counts: { cool: 1, restore: 1, total: 2 } },
};

test("13-5 专题整理二级分页：默认记忆整理；切到候选审阅再切回，自动评估勾选与结果不丢、不重复拉取", async () => {
  const { scope } = makeScope();
  const calls = [];
  const dsh = {
    call: async (method, sessionId, payload) => {
      calls.push({ method, sessionId, payload });
      if (method === "getStatus") return ORGANIZE_STATUS_DTO;
      if (method === "getAutoStatus") return ORGANIZE_AUTO_STATUS;
      if (method === "runAutoEvaluation") return ORGANIZE_AUTO_EVAL;
      if (method === "listCandidates") return { items: [], plans: [], queueRevision: 3 };
      if (method === "getGraph") return { nodes: [] };
      if (method === "getTemperatureSettings") return { current: null };
      return {};
    },
    configScope: () => scope,
  };
  const panel = await harness.mount({ tab: "candidates", dsh });
  await settle(panel);
  try {
    const countOf = (method) => calls.filter((c) => c.method === method).length;
    const organizeBtn = panel.find('[data-role="organize-subtab-organize"]');
    const candidatesBtn = panel.find('[data-role="organize-subtab-candidates"]');
    assert.ok(panel.find('[data-role="organize-subtabs"]'), "顶部二级页签容器存在");
    assert.ok(organizeBtn && candidatesBtn, "两个二级页签按钮齐备");
    assert.equal(organizeBtn.getAttribute("aria-pressed"), "true", "默认选「记忆整理」");
    assert.equal(candidatesBtn.getAttribute("aria-pressed"), "false");
    assert.equal(panel.find('[data-role="organize-pane-organize"]').getAttribute("aria-hidden"), "false", "记忆整理窗格可见");
    assert.equal(panel.find('[data-role="organize-pane-candidates"]').getAttribute("aria-hidden"), "true", "候选审阅窗格隐藏（仅 display 切换）");

    // 记下初始 RPC 次数，随后做一次评估并取消一条勾选。
    const autoStatusBefore = countOf("getAutoStatus");
    const listBefore = countOf("listCandidates");
    assert.equal(panel.click("[data-role=auto-evaluate]"), true, "点「立即评估」");
    await settle(panel);
    assert.ok(panel.find('[data-role="auto-eval-result"]'), "评估结果渲染");
    assert.equal(panel.findAll('[data-role="auto-candidate"]').length, 2, "两条候选");
    const evalBefore = countOf("runAutoEvaluation");
    assert.equal(evalBefore, 1, "恰发一次 runAutoEvaluation");

    let boxes = panel.findAll('[data-role="auto-candidate-pick"]');
    assert.equal(boxes.length, 2);
    boxes[0].onchange({ target: { value: boxes[0].getAttribute("value") } });
    await settle(panel);
    boxes = panel.findAll('[data-role="auto-candidate-pick"]');
    assert.equal(boxes[0].getAttribute("checked"), "false", "取消勾选第一条");
    assert.equal(boxes[1].getAttribute("checked"), "true", "第二条仍勾选");

    // 切到「候选审阅与执行」：只切 display，不卸载记忆整理窗格。
    candidatesBtn.onclick();
    await settle(panel);
    assert.equal(panel.find('[data-role="organize-subtab-candidates"]').getAttribute("aria-pressed"), "true", "切到候选审阅");
    assert.equal(panel.find('[data-role="organize-pane-organize"]').style.display, "none", "记忆整理窗格隐藏");
    assert.equal(panel.find('[data-role="organize-pane-candidates"]').style.display, "flex", "候选审阅窗格显示");
    assert.ok(panel.find('[data-role="organize-period-note"]'), "30 天周期说明在候选审阅窗格内");
    assert.equal(panel.findAll('[data-role="auto-card"]').length, 1, "隐藏窗格仍挂载（auto 卡未卸载）");

    // 切回「记忆整理」：勾选状态与评估结果仍在，且没有重复拉取自动状态/队列。
    panel.find('[data-role="organize-subtab-organize"]').onclick();
    await settle(panel);
    assert.equal(panel.find('[data-role="organize-pane-organize"]').getAttribute("aria-hidden"), "false", "切回记忆整理");
    boxes = panel.findAll('[data-role="auto-candidate-pick"]');
    assert.equal(boxes[0].getAttribute("checked"), "false", "切回后取消勾选仍保留");
    assert.equal(boxes[1].getAttribute("checked"), "true", "另一条勾选仍保留");
    assert.ok(panel.find('[data-role="auto-eval-result"]'), "切回后评估结果仍在");
    assert.equal(panel.findAll('[data-role="auto-card"]').length, 1, "auto 卡只有一份实例（单一 StatusTab）");
    assert.equal(countOf("runAutoEvaluation"), 1, "切页签不重新评估");
    assert.equal(countOf("getAutoStatus"), autoStatusBefore + 1, "仅挂载时取一次自动状态，切页签不重取");
    assert.equal(countOf("listCandidates"), listBefore, "切页签不重取候选队列");
  } finally {
    panel.unmount();
  }
});

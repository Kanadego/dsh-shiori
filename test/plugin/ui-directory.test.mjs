import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createUiHarness } from "./ui-harness.mjs";

const status = {
  scope: "amber",
  mode: "active",
  capabilities: { organize: true },
  diagnostics: { directoryVersion: 1, generation: 1, suggestionsVersion: 1 },
};
const note = {
  title: "工作台协作",
  key: "wb",
  group: [],
  archived: false,
  summary: "协作与验收",
  writableScope: true,
  updated: "2026-12-16",
};
const directory = { binding: "1".repeat(64), groups: [], topics: [note], history: [] };

async function mount(t, tab, handler, configScope, current = status, overrides = {}) {
  const harness = createUiHarness({
    clientSource: fileURLToPath(new URL("../../client/index.js", import.meta.url)),
  });
  const requests = [];
  const dsh = {
    configScope,
    listSessions: async () => null,
    listWorkspaces: () => [],
    call: async (method, sid, payload) => {
      requests.push({ method, payload });
      if (method === "getStatus") return current;
      return handler(method, payload);
    },
    ...overrides,
  };
  const panel = await harness.mount({ tab, modeStatus: current, dsh, slotProps: { legacy06: true } });
  t.after(() => panel.unmount());
  const next = async () => {
    await panel.flush();
    panel.rerender();
  };
  panel.render();
  await next();
  await next();
  await next();
  const click = async name => {
    const button = panel.findAll("button").find(b => panel.textOfEl(b) === name);
    assert.ok(button, name + " not found: " + panel.text().slice(-160));
    button.onclick();
    await next();
  };
  return { panel, next, click, requests };
}

test("概览直接展开快捷卡，专题数排除归档，建议数排除忽略，去掉旧状态面板", async t => {
  const { panel, requests } = await mount(t, "overview", async method => {
    if (method === "getGraph") return { scope: "amber", total: 7 };
    if (method === "getMemoryView") return { scope: "amber", directory: {
      ...directory, topics: [note, { ...note, key: "old", archived: true }],
      review: { items: [{ ignored: false }, { ignored: false }, { ignored: true }] },
    } };
    throw Error(method);
  }, undefined, { ...status, capabilities: { ...status.capabilities, l2: true } });
  assert.doesNotMatch(panel.text(), /运行状态与技术详情|已启用的能力|冷热分布/);
  for (const [key, label] of [["graph", "amber · 7 张卡片"], ["topics", "当前可见 · 1 篇"], ["suggestions", "2 条建议"]]) {
    const button = panel.find('[data-role="home-' + key + '"]');
    assert.ok(button && panel.textOfEl(button).includes(label), label);
  }
  assert.equal(requests.find(r => r.method === "getGraph").payload.level, 1);
  assert.equal(requests.find(r => r.method === "getMemoryView").payload.review, "normal");
  assert.ok(!requests.some(r => ["onboardingPreview", "getAutoStatus", "simulateTemperature"].includes(r.method)));
});

test("已有分组检查与忽略恢复不经过旧向导，统计不足时不默认收纳", async t => {
  let ignored = false;
  const id = "2".repeat(64);
  const { panel, click, requests, next } = await mount(t, "candidates", async (method, args) => {
    if (method === "onboardingMark") {
      assert.equal(args.expectedBinding, directory.binding);
      assert.equal(args.suggestionId, id);
      ignored = args.decision === "ignore";
      return { action: args.decision, flag: null, warning: null };
    }
    assert.equal(method, "getMemoryView");
    return { scope: "amber", directory: { ...directory,
      groups: [{ key: "g", title: "工作台", summary: "协作与交付" }],
      review: { signature: "3".repeat(64), chars: 100, soft: 1300, enough: false,
        items: [{ kind: "move", target: "g", id, title: "工作台", keys: ["wb"], ignored,
          usage: [{ key: "wb", reads: 0 }], reasons: ["标题含工作台"], stats: { delta: -31 } }] },
    } };
  });
  assert.match(panel.text(), /标题含工作台/);
  assert.doesNotMatch(panel.text(), /索引与分组|自动整理、原有|开启遗忘归档/);
  assert.equal(panel.find('[data-role="organize-subtabs"]'), null);
  assert.equal(requests.find(r => r.method === "getMemoryView").payload.review, "normal");
  await click("选择专题与分组");
  assert.match(panel.text(), /已选 0 篇/);
  assert.doesNotMatch(panel.text(), /没有可添加的专题/);
  await click("关闭");
  await click("忽略这条建议");
  await next();
  assert.doesNotMatch(panel.text(), /标题含工作台/);
  await click("已忽略 1");
  await click("恢复建议");
  await next();
  assert.equal(ignored, false);
  assert.ok(requests.every(r => ["getStatus", "getMemoryView", "onboardingMark"].includes(r.method)));
});

for (const tab of ["soul", "core"]) {
  test("新版编辑页仅挂载正文编辑器，移除注入顺序 · " + tab, async t => {
    const { panel } = await mount(t, tab, async () => ({
      l0: { text: "人设示例", budget: 12000 }, l1: { body: "核心示例", hardCap: 10000 },
    }));
    assert.ok(panel.find('[data-role="soul-editor"]'));
    assert.ok(panel.find('[data-role="soul-save"]'));
    assert.equal(panel.find('[data-role="soul-order-card"]'), null);
    assert.doesNotMatch(panel.text(), /每轮注入的顺序/);
    assert.equal(!!panel.find('[data-role="persona-card-btn"]'), tab === "soul");
  });
}

test("设置中的自动整理沿用配置版本，启停后回读，保留评估入口且不自动执行", async t => {
  const config = { forgetting: { enabled: false, autoMode: "suggest" } };
  const writes = [];
  const scope = {
    getSnapshot: () => ({ status: "ready", revision: writes.length + 1, value: structuredClone(config) }),
    mutate: async (ops, revision) => {
      writes.push({ ops, revision });
      config.forgetting.enabled = ops[0].value;
      return true;
    },
  };
  const { panel, click, next, requests } = await mount(t, "budgets", async method => {
    if (method === "getAutoStatus") return { mode: "suggest", enabled: config.forgetting.enabled, lastRuns: [] };
    return {};
  }, () => scope);
  await click("自动整理");
  await next();
  assert.ok(panel.find('[data-role="forgetting-enable"]'));
  assert.equal(panel.find('[data-role="auto-card"]'), null);
  await click("开启遗忘归档");
  await next();
  assert.ok(panel.find('[data-role="auto-mode-suggest"]'), panel.text().slice(-320) + JSON.stringify(writes));
  assert.match(panel.text(), /立即评估/);
  await click("关闭遗忘归档");
  await next();
  assert.ok(panel.find('[data-role="forgetting-enable"]'));
  assert.equal(panel.find('[data-role="auto-card"]'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [true, false].map((value, i) => ({
    ops: [{ op: "set", path: ["forgetting", "enabled"], value }], revision: i + 1,
  })));
  assert.equal(requests.some(r => ["onboardingPreview", "runAutoEvaluation", "applyAutoChanges"].includes(r.method)), false);
});

test("新版专题入口：旧 memory 别名、单独阅读和返回不调用模型工具", async t => {
  const { panel, requests, next } = await mount(t, "memory", async (method, args) => {
    assert.equal(method, "getMemoryView");
    return args.topicKey
      ? { scope: "amber", topic: { ...note, content: "交接验收正文", binding: directory.binding } }
      : { scope: "amber", directory };
  });
  assert.match(panel.text(), /工作台协作/);
  const entry = panel.findAll("button").find(b => panel.textOfEl(b).startsWith("工作台协作"));
  entry.onclick();
  await next();
  assert.match(panel.text(), /交接验收正文/);
  assert.ok(!requests.some(r => r.method === "executeTool"));
  assert.equal(requests.filter(r => r.payload.topicKey).length, 1);
});

test("已提交后读取失败，最近变更只能重试读取，不能二次写入", async t => {
  let committed = false,
    failed = false;
  const { panel, click, requests } = await mount(t, "timeline", async method => {
    if (method === "getMemoryView") {
      if (committed && !failed) {
        failed = true;
        throw Error("模拟读失败");
      }
      return {
        scope: "amber",
        directory: {
          ...directory,
          history: committed
            ? []
            : [{ planId: "source", canUndo: true, action: "move", at: "2026-12-16", summary: "调整 1 篇" }],
        },
      };
    }
    if (method === "previewPlan")
      return { planId: "reverse", planDigest: "2".repeat(64), executable: true, diff: [], summary: "准备撤销" };
    if (method === "executePlan") {
      committed = true;
      return { result: { committed: true } };
    }
    return {};
  });
  await click("撤销");
  await click("确认撤销");
  assert.match(panel.text(), /已保存，列表刷新失败/);
  await click("重试读取");
  assert.doesNotMatch(panel.text(), /列表刷新失败/);
  assert.equal(requests.filter(r => r.method === "executePlan").length, 1);
});

const cardStatus = {
  ...status,
  diagnostics: {
    ...status.diagnostics,
    cards: [
      { name: "amber", ref: "refA" },
      { name: "Mori", ref: "refM" },
    ],
  },
};
const loadCard = async (method, args) => {
  assert.equal(method, "getMemoryView");
  return {
    scope: args.cardRef === "refM" ? "Mori" : "amber",
    l0: { text: args.cardRef === "refM" ? "这是预览" : "当前正文", budget: 12000 },
    l1: { body: "只有正文", text: "只有正文与派生目录", hardCap: 10000, chars: 9 },
  };
};

test("人设管理：选卡只预览，确认操作才修改指定会话，保留其他会话", async t => {
  const writes = [];
  const config = () => ({
    getSnapshot: () => ({
      status: "ready",
      revision: 3,
      value: { sessionPersonas: [{ sessionId: "another", persona: "a" }] },
    }),
    mutate: async (ops, rev) => { writes.push({ ops, rev }); return true; },
  });
  const { panel, click, next, requests } = await mount(t, "soul", loadCard, config, cardStatus);
  assert.match(panel.text(), /新建人设卡/);
  const mori = panel.findAll("button").find(b => panel.textOfEl(b).includes("Mori"));
  mori.onclick();
  await next();
  await next();
  assert.ok(requests.some(r => r.payload.cardRef === "refM"));
  assert.match(panel.text(), /对话使用 amber/);
  await click("使用 Mori");
  assert.equal(writes.length, 0);
  assert.match(panel.text(), /下一轮/);
  await click("确认应用");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].rev, 3);
  assert.equal(writes[0].ops[0].path[0], "sessionPersonas");
  assert.equal(writes[0].ops[0].value[0].sessionId, "another");
  assert.equal(writes[0].ops[0].value[1].persona, "Mori");
});

test("编辑冲突保留草稿，用户重读对照后再用新版本提交", async t => {
  let version = "old";
  const receipts = [];
  const { panel, click, next } = await mount(t, "core", async (method, payload) => {
    if (method === "getMemoryView") return { scope:"amber", l1:{ body:version, revision:version, chars:3, hardCap:1000 } };
    receipts.push(payload.args.expectedRevision);
    if (payload.args.expectedRevision !== version) throw Object.assign(Error("过期"), { code:"REVISION_CONFLICT" });
    return {};
  }, null, cardStatus);
  panel.findAll("textarea")[0].onchange({ target:{ value:"保留的草稿" } });
  await next();
  version = "new";
  await click("保存修改");
  await next();
  const saveButton = () => panel.findAll("button").find(b => panel.textOfEl(b) === "保存修改");
  assert.equal(saveButton().attributes.disabled, "true");
  saveButton().onclick();
  await next();
  assert.deepEqual(receipts, ["old"]);
  await click("读取最新版本");
  await next();
  await next();
  assert.equal(panel.findAll("textarea")[0].attributes.value,"保留的草稿");
  assert.match(panel.text(),/已保存new草稿保留的草稿/);
  assert.deepEqual(receipts,["old"]);
  assert.equal(saveButton().attributes.disabled, "false");
  await click("保存修改");
  assert.deepEqual(receipts,["old","new"]);
});

test("旧核心深链只编辑正文，旧分组深链到专题", async t => {
  const { panel } = await mount(t, "soul/core", loadCard, null, cardStatus);
  assert.equal(panel.findAll("textarea")[0].attributes.value, "只有正文");
  const group = await mount(
    t,
    "candidates/groups",
    async () => ({ scope: "amber", directory }),
    null,
    cardStatus,
  );
  assert.match(group.panel.text(), /工作台协作/);
});

test("常规设置提供侧边栏开关，危险操作保留路径确认", async t => {
  const config = () => ({
    getSnapshot: () => ({ status: "ready", revision: 1, value: { ui: { sidebarEntry: true } } }),
  });
  const current = { ...cardStatus, diagnostics: { ...cardStatus.diagnostics, dataRoot: "/test/shiori" } };
  const { panel, click, next, requests } = await mount(t, "budgets", async () => ({}), config, current);
  assert.match(panel.text(), /侧边栏入口/);
  await click("数据与卸载");
  await next();
  assert.doesNotMatch(panel.text(), /关闭侧边栏入口/);
  await click("清除全部数据");
  assert.ok(panel.find('[data-role="destroy-confirm-input"]'));
  assert.ok(!requests.some(r => r.method === "destroyData"));
});

test("工具模式选中仅预览，重启前显示运行档和已保存档",async t=>{
  let current="full";
  const config=()=>({
    getSnapshot:()=>({status:"ready",revision:1,value:{toolMode:current}}),
    mutate:async (ops,rev)=>{
      assert.equal(rev,1);
      assert.deepEqual(JSON.parse(JSON.stringify(ops)),[{op:"set",path:["toolMode"],value:"standard"}]);
      current=ops[0].value;
    },
  });
  const profiles={full:{count:19,json:19088},standard:{count:12,json:9086},lite:{count:10,json:7486}};
  const modeStatus={...cardStatus,diagnostics:{...cardStatus.diagnostics,toolSurface:{mode:"full",profiles}}};
  const {panel,click,next}=await mount(t,"budgets",async()=>({}),config,modeStatus);
  panel.click('[data-role="tool-mode-standard"]');
  await next();
  assert.equal(current,"full");
  await click("保存工具模式");
  await next();
  assert.equal(current,"standard");
  assert.match(panel.text(),/已保存「标准」。重启 DSH 后生效，当前仍使用「完整」/);
  assert.match(panel.text(),/减少 52\.4%/);
});

test("召回诊断仅保留系统诊断与投递体检，概览无重复预览入口",async t=>{
  const modeStatus={...cardStatus,occupancy:{l0Chars:122,l1Chars:234,l1HardCap:10000},diagnostics:{
    ...cardStatus.diagnostics,toolSurface:{mode:"lite",profiles:{lite:{count:10,json:7582}}},
    contextPreview:{at:"2026-12-17T08:00:00.000Z",coreChars:200,indexChars:34,flash:null}
  }};
  const {panel}=await mount(t,"delivery",loadCard,undefined,modeStatus);
  assert.equal(panel.find('[data-role="context-preview"]'),null);
  assert.doesNotMatch(panel.text(),/助手看到的内容|刷新预览/);
  assert.match(panel.text(),/系统诊断/);
  assert.match(panel.text(),/投递体检/);
  const home=await mount(t,"overview",async method=>method==="getMemoryView"
    ? {scope:"amber",directory:{...directory,review:{items:[]}}} : {},undefined,modeStatus);
  assert.match(home.panel.text(),/记忆水位/);
  assert.doesNotMatch(home.panel.text(),/助手看到的内容/);
});

test("宿主拒绝人设绑定时保留确认框，不刷新或报成功", async t => {
  let accepted = false;
  const scope = () => ({
    getSnapshot: () => ({ status: "ready", revision: 1, value: {} }),
    mutate: async () => accepted,
  });
  const { panel, click, next, requests } = await mount(t, "soul", loadCard, scope, cardStatus);
  panel.findAll("button").find(b => panel.textOfEl(b).includes("Mori")).onclick();
  await next();
  await click("使用 Mori");
  const count = requests.length;
  await click("确认应用");
  await next();
  assert.match(panel.text(), /未保存.*确认应用|确认应用.*未保存/s);
  assert.doesNotMatch(panel.text(), /已保存，下一轮/);
  assert.equal(requests.length, count);
  accepted = true;
  await click("确认应用");
  await next();
  assert.doesNotMatch(panel.text(), /确认应用/);
  assert.match(panel.text(), /已保存，下一轮/);
});

test("召回保存拒绝保留草稿，成功后还能选回已有接口", async t => {
  let accepted = false;
  let semantic = { provider: "api", api: { endpoint: "https://example.invalid" }, local: {} };
  const scope = () => ({
    getSnapshot: () => ({ status: "ready", revision: 1, value: { semantic } }),
    mutate: async ops => {
      if (accepted) semantic = ops[0].value;
      return accepted;
    },
  });
  const { panel, click, next } = await mount(t, "budgets", async () => ({}), scope, cardStatus);
  await click("向量召回");
  const provider = () => panel.findAll("select").find(s => panel.textOfEl(s).includes("本地模型"));
  provider().onchange({ target: { value: "local" } });
  await next();
  await click("保存召回设置");
  assert.match(panel.text(), /未保存/);
  assert.doesNotMatch(panel.text(), /已保存。重启/);
  assert.equal(provider().attributes.value, "local");
  accepted = true;
  await click("保存召回设置");
  assert.equal(semantic.provider, "local");
  assert.match(panel.textOfEl(provider()), /已有接口配置/);
  provider().onchange({ target: { value: "api" } });
  await next();
  await click("保存召回设置");
  assert.equal(semantic.provider, "api");
  assert.equal(semantic.api.endpoint, "https://example.invalid");
});

const spaces = [{ workspaceId: "w", title: "项目", path: "D:/project", sessionIds: ["other", "session-A"] },
  { workspaceId: "later", title: "后加载", path: "D:/later", sessionIds: ["late"] }];
const byLabel = (panel, label) => panel.findAll("select").find(s => s.attributes["aria-label"] === label);

test("工作区列表晚到可恢复，选全部或同区不切到第一条对话", async t => {
  const sessions = [{ sessionId: "other" }, { sessionId: "session-A" }];
  const { panel, next } = await mount(t, "soul", loadCard, null, cardStatus, {
    listWorkspaces: () => spaces, listSessions: async () => sessions,
  });
  const choose = async value => {
    byLabel(panel, "工作区").onchange({ target: { value } });
    await next();
    await next();
  };
  await choose("");
  assert.equal(panel.host.states[1], "session-A");
  await choose("w");
  assert.equal(panel.host.states[1], "session-A");
  await choose("later");
  assert.match(panel.text(), /工作区还没有对话/);
  panel.host.states[3] = [...sessions, { sessionId: "late" }];
  panel.rerender();
  for (let i = 0; i < 5; i++) await next();
  assert.equal(panel.host.states[1], "late");
  assert.doesNotMatch(panel.text(), /工作区还没有对话/);
  assert.match(panel.text(), /新建人设卡/);
});

test("读取对话失败仍可手填会话", async t => {
  const { panel, next } = await mount(t, "soul", loadCard, null, cardStatus, { listWorkspaces: () => spaces });
  byLabel(panel, "工作区").onchange({ target: { value: "later" } });
  await next();
  await next();
  assert.ok(panel.findAll("input").some(i => i.attributes.placeholder === "session id"));
});

test("分组表单先预览再提交，新建并移入可选策略，删除非空组指定迁移目标", async t => {
  const dest = { key: "dest", title: "目标", summary: "接收" };
  const group = { key: "new", title: "工作台", summary: "验收" };
  let saved = false;
  const { panel, click, next, requests } = await mount(t, "memory", async (method, payload) => {
    if (method === "getMemoryView") return { scope: "amber", directory: { ...directory,
      groups: saved ? [group, dest] : [dest], topics: [{ ...note, group: saved ? ["new"] : [] }] } };
    if (method === "previewPlan") return { planId: payload.action, planDigest: "2".repeat(64), executable: true,
      diff: [{ path: "groups/new", oldText: "", newText: "工作台" }], summary: "预览变更" };
    assert.equal(method, "executePlan");
    assert.equal(payload.confirmed, true);
    saved = payload.planId === "create-and-move";
    return { result: { committed: true } };
  });
  const checks = () => panel.findAll("input").filter(i => i.attributes.type === "checkbox");
  checks()[0].onchange({ target: { checked: true } });
  await next();
  await click("新建分组并移入");
  const fields = () => panel.findAll("input").filter(i => !i.attributes.type);
  fields().at(-2).onchange({ target: { value: group.title } });
  await next();
  fields().at(-1).onchange({ target: { value: group.summary } });
  await next();
  checks()[0].onchange({ target: { checked: true } });
  await next();
  await click("生成预览");
  const preview = () => requests.filter(r => r.method === "previewPlan").at(-1).payload;
  assert.equal(preview().title, group.title);
  assert.equal(preview().summary, group.summary);
  assert.equal(preview().adoptRetention, true);
  assert.equal(preview().action, "create-and-move");
  assert.equal(saved, false);
  await click("确认保存");
  await next();
  assert.equal(saved, true);
  await click("编辑分组");
  await click("删除分组");
  assert.equal(panel.findAll("button").find(b => panel.textOfEl(b) === "生成预览").attributes.disabled, "true");
  byLabel(panel, "迁移目标").onchange({ target: { value: "dest" } });
  await next();
  await click("生成预览");
  assert.equal(preview().action, "delete-group");
  assert.equal(preview().groupKey, "new");
  assert.equal(preview().migrateTo, "dest");
  await click("确认保存");
  assert.equal(saved, false);
  assert.equal(requests.filter(r => r.method === "executePlan").length, 2);
});

test("保存后的状态回读跨越切卡时，旧卡成功提示不会出现在新卡", async t => {
  let saving = false;
  const refresh = Promise.withResolvers();
  const { panel, next, click } = await mount(t, "soul", loadCard, null, cardStatus, {
    call: async (method, sid, args) => {
      if (method === "getStatus") return saving ? refresh.promise : cardStatus;
      if (method === "executeTool") { saving = true; return {}; }
      return loadCard(method, args);
    },
  });
  panel.findAll("textarea")[0].onchange({ target: { value: "新正文" } });
  await next();
  await click("保存修改");
  assert.ok(saving);
  assert.doesNotMatch(panel.text(), /人设卡已保存/);
  panel.findAll("button").find(b => panel.textOfEl(b).includes("Mori")).onclick();
  await next();
  refresh.resolve(cardStatus);
  await next();
  await next();
  assert.equal(panel.findAll("textarea")[0].attributes.value, "这是预览");
  assert.doesNotMatch(panel.text(), /人设卡已保存/);
});

test("旧组问题可查，全部展开带快照预览，预算拒绝时禁止确认", async t => {
  const { panel, click, requests } = await mount(t, "topics", async (method, args) => {
    if (method === "getMemoryView") return { scope:"amber", directory: {
      ...directory, groups: [{ key:"wb1", title:"作台", summary:"旧分组", indexMode:"folded" }],
      expansion: { signature:"f".repeat(64), diagnostics:[
        { reason:"missing-group", topic:"wb", group:"lost" },
        { reason:"missing-summary", group:"empty" }, { reason:"key-conflict", group:"name" },
      ] },
    } };
    assert.equal(method, "previewPlan");
    assert.equal(args.action, "expand-all");
    assert.equal(args.expectedSignature, "f".repeat(64));
    return { executable:false, diff:[], summary:"展开 1 个分组",
      indexBudget:{ allowed:false, currentChars:8900, candidateChars:10200, hardCap:10000 } };
  });
  assert.match(panel.text(), /分组不存在/);
  assert.match(panel.text(), /缺少简介/);
  assert.match(panel.text(), /标识与专题相同/);
  await click("预览全部展开");
  assert.match(panel.text(), /8900.*10200/);
  assert.equal(panel.findAll("button").find(b => panel.textOfEl(b) === "确认保存").attributes.disabled, "true");
  assert.ok(!requests.some(r => r.method === "executePlan"));
});

test("本地语义匹配仅在整理页主动勾选后请求，可切回文字检查",async t=>{
  const {panel,requests,next}=await mount(t,"candidates",async (method,args)=>({scope:"amber",directory:{...directory,
    review:{items:[],chars:100,soft:1300,semanticGroups:!!args.semanticGroups,semanticNotice:args.semanticGroups?"模型已比较":""}}}));
  const toggle=()=>panel.findAll("input").find(x=>x.attributes["aria-label"]==="本地语义匹配");
  const last=()=>requests.filter(r=>r.method==="getMemoryView").at(-1).payload;
  assert.equal(last().semanticGroups,undefined);
  assert.match(panel.text(),/本地语义匹配/);
  toggle().onchange({target:{checked:true}}); await next();await next();
  assert.equal(last().semanticGroups,true);
  assert.match(panel.text(),/模型已比较/);
  toggle().onchange({target:{checked:false}});await next();await next();
  assert.equal(last().semanticGroups,undefined);
  assert.doesNotMatch(panel.text(),/模型已比较/);
});

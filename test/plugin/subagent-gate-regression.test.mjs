// 子代理注入门控 · 外部行为回归（subtask task-e9ea5f11a15d1c57-s2）。
//
// 与 s1 的 test/plugin/subagent-gate.test.mjs 判据独立：本文件**不 import
// isSubagentAgent，不做任何内部函数断言**，全部从「真实 controller 装配路径的
// 产物」判定——
//   1) 宿主拿到的两段文本：合成宿主先按真实时序求值同步 section provider 得到
//      waterfall 入口 assembly（真实宿主 dsh-system-prompt 同款：assemble 前把
//      注册 section 逐个渲染进 assembly.sections），跑完 waterfall 后读结果里
//      shiori:persona / shiori:core 的 text；
//   2) createUserMessage 调用次数：合成 bindings 的 dsh-llm 加载器包装计数。
//
// 判据（与 docs/plugin/SUBAGENT-INJECTION.md 口径一致）：
//   a) 子代理装配（header.origin='subagent' 或 delegationDepth>0）→ 两段为空、
//      waterfall 前后 sections 无新增；预热顶层缓存后仍为空（provider 门控 +
//      waterfall 门控缺任一即红，scope 按人设共享缓存，见 personaForSession）；
//   b) 子代理 pre-step：messages 里存在新鲜人类输入形状的消息也 0 次投递；
//   c) 顶层对照：同样形状下两段非空、投递正常（证明门控没有误伤、环境真的
//      具备投递能力——否则 a/b 的「空/零」是虚红）；
//   d) 普通 fork（header.parentSession 有值、无 origin/delegationDepth）→
//      照常注入。钉住「不用 parentSession 判定」：谁把判定改成看 parentSession
//      存在性，谁就让本用例变红（dsh-session 类型注释明确该字段不构成子代理
//      分类，普通 fork 历史也携带）。
//
// 合成 bindings + temp 目录；不依赖真实 DSH 包；DSH_HOME 注入临时目录（缺省根
// 会真实 mkdir，不注入会写到真实 ~/.dsh）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createShioriPluginController } from "../../src/plugin/controller.mjs";

const DSH_HOME_TMP = await mkdtemp(path.join(tmpdir(), "shiori-sg2-reg-dsh-"));
process.env.DSH_HOME = DSH_HOME_TMP;
test.after(() => rm(DSH_HOME_TMP, { recursive: true, force: true }));

const PERSONA_TEXT = "你是琥珀，顶层会话的常驻人设卡。";
const CORE_SNIPPET = "顶层核心规则：回答保持简短。";

/**
 * 合成 bindings：section 注册保留 def 全量（合成宿主装配时要逐个求值 text
 * provider），createUserMessage 走计数包装——「0 次/1 次」是本回归的投递判据。
 */
function gateBindingsFactory() {
  const registered = {
    sections: [], tools: [], waterfall: null, preStep: null, sessionEvents: null,
    createUserMessageCalls: 0, disposed: 0,
  };
  const factory = () => ({
    registerSystemSection(def) { registered.sections.push(def); return true; },
    registerAssembleWaterfall(h) { registered.waterfall = h; return true; },
    registerPreStep(h) { registered.preStep = h; return true; },
    subscribeSessionEvents(l) { registered.sessionEvents = l; return true; },
    async registerTool() { registered.tools.push("t"); return true; },
    async loadCreateUserMessage() {
      return (input) => {
        registered.createUserMessageCalls += 1;
        return {
          id: `msg-reg-${registered.createUserMessageCalls}-${Math.random().toString(16).slice(2, 8)}`,
          role: "user", content: input.content, source: input.source,
        };
      };
    },
    disposeAll() {
      registered.disposed += 1;
      registered.sections = []; registered.tools = [];
      registered.waterfall = null; registered.preStep = null; registered.sessionEvents = null;
      return { disposed: true, errors: [] };
    },
    get diagnostics() {
      return {
        registeredSections: registered.sections.map((d) => d?.name),
        registeredTools: registered.tools,
        waterfall: registered.waterfall !== null,
        preStep: registered.preStep !== null,
        sessionEvents: registered.sessionEvents !== null,
      };
    },
  });
  factory.registered = registered;
  return factory;
}

function fakeCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

async function tempRoots() {
  const base = await mkdtemp(path.join(tmpdir(), "shiori-sg2-reg-"));
  return {
    base,
    dataRoot: path.join(base, "data"),
    stateRoot: path.join(base, "state"),
    // Windows 后台写句柄未释放时单次 rm 会以 ENOTEMPTY/EBUSY 记红（清理竞态，
    // 与业务无关）——有界重试，同 controller.test.mjs。
    cleanup: () => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }),
  };
}

async function setup(t) {
  const roots = await tempRoots();
  t.after(roots.cleanup);
  await mkdir(path.join(roots.dataRoot, "persona"), { recursive: true });
  await writeFile(path.join(roots.dataRoot, "persona", "amber.md"), PERSONA_TEXT, "utf8");
  await writeFile(path.join(roots.dataRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");
  const bindings = gateBindingsFactory();
  const controller = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true,
    dataRoot: roots.dataRoot, stateRoot: roots.stateRoot,
    ownerId: "local", defaultPersona: "amber",
    l2: { enabled: true },
  }, { bindings });
  await controller.start();
  return { controller, bindings, roots };
}

/** 铺 L1 core 正文（core_write 首建 expectedRevision=null）。 */
async function seedCore(controller) {
  await controller.management.executeTool(
    { session: { id: "s-seed" }, source: "panel-rpc" },
    { name: "core_write", args: { content: `${CORE_SNIPPET}\n`, expectedRevision: null } },
  );
}

/** 铺一张 spark 卡（触发词命中，未门控的 pre-step 才可能投递）。 */
async function seedSpark(controller) {
  await controller.management.executeTool(
    { session: { id: "s-seed" }, source: "panel-rpc" },
    { name: "spark_save", args: { title: "出差票据", content: "东京出差的报销票据贴在蓝色封面本子里。", triggers: ["出差"], vitality: "evergreen" } },
  );
}

/** 新鲜人类输入形状（controller 扫描判据的外部同形：role=user + source.kind=user + 字符串 id）。 */
function humanMessage(id, text) {
  return { id, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] };
}

/**
 * 合成宿主的装配路径（真实 dsh-system-prompt 同款时序）：
 * 1) assemble 前把全部注册 section 按 provider 求值渲染进入口 assembly（本包两段
 *    之外再放一段宿主自有 section，验证 waterfall 只改写、不新增）；
 * 2) 跑 waterfall（next() 返回同一 assembly——宿主闭包语义）。
 * 返回入口与结果两个快照，判据全部读结果（宿主视角）。
 */
async function hostAssemble(bindings, agent) {
  const entry = {
    sections: [
      { name: "host:context", text: "HOST-CTX" },
      ...bindings.registered.sections.map((d) => ({ name: d.name, text: d.text({ agent }) })),
    ],
    contexts: [], tools: [], variables: {},
  };
  const result = await bindings.registered.waterfall(entry, { agent }, async () => entry);
  return { entryNames: entry.sections.map((s) => s.name), result };
}

function shioriText(result, name) {
  return result.sections.find((s) => s?.name === name)?.text;
}

const SECTION_NAMES = ["host:context", "shiori:persona", "shiori:core"];

// ── a) 子代理装配：两段为空、sections 无新增 ──────────────────────────────

test("a) 子代理装配（origin='subagent' / delegationDepth>0）：宿主拿到的两段为空、waterfall 前后 sections 无新增", async (t) => {
  const { controller, bindings } = await setup(t);
  await seedCore(controller);
  const preStep = bindings.registered.preStep;
  // 预热：同 scope（未知 sessionId 都落 defaultPersona 的 scope）先跑一轮顶层
  // 装配 + 一次顶层投递——把 sectionCache 填满。之后子代理装配的两段若非空，
  // 只能是门控失效（provider 读到共享缓存 / waterfall 改写了产物），不是
  // 「缓存本来就空」的虚绿。
  const topResult = (await hostAssemble(bindings, { session: { id: "s-top" } })).result;
  assert.equal(shioriText(topResult, "shiori:persona"), PERSONA_TEXT);
  assert.ok(shioriText(topResult, "shiori:core").includes(CORE_SNIPPET));

  for (const [label, subAgent] of [
    ["origin='subagent'", { session: { id: "s-sub", header: { origin: "subagent" } } }],
    ["delegationDepth=1", { session: { id: "s-depth", header: { delegationDepth: 1 } } }],
  ]) {
    const { result } = await hostAssemble(bindings, subAgent);
    assert.equal(
      shioriText(result, "shiori:persona"), "",
      `${label}: L0 persona must stay empty for subagent assemblies`,
    );
    assert.equal(
      shioriText(result, "shiori:core"), "",
      `${label}: L1 core must stay empty for subagent assemblies`,
    );
    // 无新增：结果 sections 名单与入口完全一致（waterfall 只改写既有段，
    // 不许自造新段——自证式实现的形状出口被这里堵住）。
    assert.deepEqual(result.sections.map((s) => s?.name), SECTION_NAMES, `${label}: sections must not grow`);
    assert.equal(shioriText(result, "host:context"), "HOST-CTX", `${label}: host section untouched`);
    // 同轮投递面也必须零：子代理装配轮伴随的 pre-step 不产生消息（a/b 共同
    // 底线，这里顺手钉住装配+投递同轮的组合行为）。
    await preStep(
      { agent: subAgent, messages: [humanMessage(`m-a-${label}`, "上次出差带的证件放在哪")] },
      async () => ({ kind: "enter", messages: [] }),
    );
    assert.equal(bindings.registered.createUserMessageCalls, 0, `${label}: no delivery alongside gated assembly`);
  }
  await controller.stop();
});

// ── b) 子代理 pre-step：新鲜人类输入形状 → 0 次投递 ───────────────────────

test("b) 子代理 pre-step：messages 含新鲜人类输入形状（有触发词命中）也 createUserMessage 0 次、零追加", async (t) => {
  const { controller, bindings } = await setup(t);
  await seedCore(controller);
  await seedSpark(controller);
  const subAgent = { session: { id: "s-sub", header: { origin: "subagent" } } };
  const nextDecision = { kind: "enter", messages: [] };
  const decision = await bindings.registered.preStep(
    { agent: subAgent, messages: [humanMessage("m-b-1", "我上次出差报账要哪些材料")] },
    async () => nextDecision,
  );
  assert.equal(bindings.registered.createUserMessageCalls, 0, "gated subagent round must not build any context message");
  assert.equal(decision.kind, "enter");
  assert.deepEqual(decision.messages, [], "no message appended for subagent rounds");
  // 换一条全新鲜 id 再来一轮：门控不是「首轮豁免」也非「逐条扫描后放行」。
  const decision2 = await bindings.registered.preStep(
    { agent: subAgent, messages: [humanMessage("m-b-2", "出差补贴怎么算")] },
    async () => ({ kind: "enter", messages: [] }),
  );
  assert.equal(bindings.registered.createUserMessageCalls, 0);
  assert.deepEqual(decision2.messages, []);
  await controller.stop();
});

// ── c) 顶层对照：两段非空、投递正常（门控不误伤 + 环境具备投递能力）────────

test("c) 顶层对照：同样消息形状下两段非空、createUserMessage 恰 1 次、独立消息正常追加", async (t) => {
  const { controller, bindings } = await setup(t);
  await seedCore(controller);
  await seedSpark(controller);
  const topAgent = { session: { id: "s-top" } };
  const { result } = await hostAssemble(bindings, topAgent);
  assert.equal(shioriText(result, "shiori:persona"), PERSONA_TEXT, "top-level L0 must be delivered");
  assert.ok(shioriText(result, "shiori:core").includes(CORE_SNIPPET), "top-level L1 must be delivered");

  const decision = await bindings.registered.preStep(
    { agent: topAgent, messages: [humanMessage("m-c-1", "我上次出差报账要哪些材料")] },
    async () => ({ kind: "enter", messages: [humanMessage("m-c-1", "我上次出差报账要哪些材料")] }),
  );
  assert.equal(decision.kind, "enter");
  assert.equal(decision.messages.length, 2, "original human message + one appended context message");
  assert.equal(bindings.registered.createUserMessageCalls, 1, "exactly one createUserMessage for one delivery");
  const delivered = decision.messages[1];
  assert.equal(delivered.source.kind, "shiori-sparks");
  assert.equal(delivered.source.form, "recall");
  assert.match(delivered.content[0].text, /出差/);
  await controller.stop();
});

// ── d) 普通 fork：parentSession 有值、无 origin → 照常注入 ────────────────

test("d) 普通 fork（header.parentSession 有值、无 origin/delegationDepth）：两段非空、投递照常（不用 parentSession 判定）", async (t) => {
  const { controller, bindings } = await setup(t);
  await seedCore(controller);
  await seedSpark(controller);
  const forkAgent = { session: { id: "s-fork", header: { parentSession: { id: "s-top" } } } };
  const { result } = await hostAssemble(bindings, forkAgent);
  assert.equal(shioriText(result, "shiori:persona"), PERSONA_TEXT, "fork must be injected like a top-level session");
  assert.ok(shioriText(result, "shiori:core").includes(CORE_SNIPPET), "fork must be injected like a top-level session");

  const decision = await bindings.registered.preStep(
    { agent: forkAgent, messages: [humanMessage("m-d-1", "我上次出差报账要哪些材料")] },
    async () => ({ kind: "enter", messages: [humanMessage("m-d-1", "我上次出差报账要哪些材料")] }),
  );
  assert.equal(decision.kind, "enter");
  assert.equal(decision.messages.length, 2, "fork must receive L2 delivery exactly like top-level");
  assert.equal(bindings.registered.createUserMessageCalls, 1, "fork delivery must call createUserMessage once");
  assert.equal(decision.messages[1].source.kind, "shiori-sparks");
  await controller.stop();
});

// ── e) 门控不晚于 L2 账本写入：子代理 pre-step 后 l2 账本零新增 ──────────────
//
// R1 判据（磁盘产物级）：子代理轮跑完后，<stateRoot>/l2/ 的账本文件集合与
// 内容必须与轮前逐字节同形——已扫描标记不新增、无该 session 的新 pending、
// hits/accepted/committed/seen/sessionEpochs 全部不增。
//
// 为什么用「重启 + 崩溃窗口」场景：全新环境里，把门控后移到 recoverL2 之后、
// listActive 之前（变异 D2）对外不可分辨——isScanned/sessionEpoch/seenKeys/
// pendingUnfinalized 全是纯读（createLedger.read 不建文件不落盘），resourcesFor
// 命中启动期预热缓存，recoverL2 无 pending 时零写。唯一能在 D2 位点落盘的是
// recoverL2 的崩溃窗口补齐（pending accepted 未 committed，或 B6 会话日志回查
// 命中 → recordAccepted + finalizeDelivery 写 hits/seen/committed）。因此本用例
// 先造一个「投递已落账、receipt 事件丢失」的未收尾 pending（实例 1），重启后
// （实例 2，恢复标志复位）让**同 session 的子代理轮**携带 deriveMessages 证据：
// 门控若晚于 recoverL2，补齐写入就发生在子代理轮内 → 账本变化 → 本用例红；
// 正确门控整轮零写 → 账本与轮前完全一致 → 绿。
//
// 判据全部来自磁盘账本与 decision/createUserMessage 计数，不 import
// isSubagentAgent、不断言门控行号。

// 前置条件（本用例判别力的来源，改动恢复路径前先读）：recoverL2 只在某 scope 的
// 首个 pre-step 懒执行（controller.mjs recoverL2 首行 resources.l2Recovered 短路），
// 因此实例 2 的 start() 不触恢复、恢复动作必然落在子代理轮内，D2 才可观测。
// 将来若把恢复提到启动期、或把 L2 触盘写移出 pre-step，本用例会静默常绿——
// 届时需改成显式前置断言（例如直接断言启动后 l2Recovered 未置位）。
test("e) 门控不晚于 L2 账本写入：子代理 pre-step 后 <stateRoot>/l2 账本零新增（崩溃窗口 pending 不被子代理轮补齐）", async (t) => {
  const roots = await tempRoots();
  t.after(roots.cleanup);
  await mkdir(path.join(roots.dataRoot, "persona"), { recursive: true });
  await writeFile(path.join(roots.dataRoot, "persona", "amber.md"), PERSONA_TEXT, "utf8");
  await writeFile(path.join(roots.dataRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");

  const sharedSettings = {
    mode: "active", allowActive: true,
    dataRoot: roots.dataRoot, stateRoot: roots.stateRoot,
    ownerId: "local", defaultPersona: "amber",
    l2: { enabled: true },
  };

  // ── 实例 1：顶层会话正常投递，但 receipt 事件永不发出（崩溃窗口）→ pending
  //    永久未收尾（unfinalized）。B6 铁律：不重发，等恢复补齐。
  const bindings1 = gateBindingsFactory();
  const controller1 = await createShioriPluginController(fakeCtx(), sharedSettings, { bindings: bindings1 });
  await controller1.start();
  await seedSpark(controller1);
  const agent1 = { session: { id: "s-e" } }; // 无 header：非子代理，照常投递
  const decision1 = await bindings1.registered.preStep(
    { agent: agent1, messages: [humanMessage("m-e-1", "我上次出差报账要哪些材料")] },
    async () => ({ kind: "enter", messages: [humanMessage("m-e-1", "我上次出差报账要哪些材料")] }),
  );
  assert.equal(decision1.kind, "enter");
  assert.equal(decision1.messages.length, 2);
  const deliveredId = decision1.messages[1].id;
  await controller1.stop();

  // ── 实例 2：同根重启（恢复标志复位）。基线 = 此刻 <stateRoot>/l2 的全部
  //    账本文件（集合 + 内容）。
  const bindings2 = gateBindingsFactory();
  const controller2 = await createShioriPluginController(fakeCtx(), sharedSettings, { bindings: bindings2 });
  await controller2.start();

  const readL2Ledgers = async () => {
    const dir = path.join(roots.stateRoot, "l2");
    let names = [];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
    } catch {
      // 目录不存在 = 账本从未写过，也是合法基线。
    }
    const ledgers = {};
    for (const name of names) {
      ledgers[name] = JSON.parse(await readFile(path.join(dir, name), "utf8"));
    }
    return ledgers;
  };
  const baseline = await readL2Ledgers();
  // 场景自检：崩溃窗口 pending 确实在账上（否则本用例的判别力是虚的）。
  const ledgerFiles = Object.keys(baseline);
  assert.equal(ledgerFiles.length, 1, "exactly the amber scope l2 ledger exists");
  const sole = baseline[ledgerFiles[0]];
  assert.equal(Object.values(sole.pending).length, 1, "crash-window pending is on the ledger");
  assert.equal(Object.values(sole.pending)[0].session, "s-e");
  assert.deepEqual(sole.hits, {});
  assert.deepEqual(sole.committed, {});
  assert.deepEqual(sole.accepted, {});

  // ── 子代理轮：同 session、带 origin='subagent' 头 + deriveMessages 证据。
  //    正确门控：整轮在 L2 链第一步之前放行，账本零写。
  const subAgent = {
    session: {
      id: "s-e",
      header: { origin: "subagent" },
      deriveMessages: () => [{ id: deliveredId }], // B6 回查证据：消息已在派生历史
    },
  };
  const decision2 = await bindings2.registered.preStep(
    { agent: subAgent, messages: [humanMessage("m-e-2", "出差补贴怎么算")] },
    async () => ({ kind: "enter", messages: [] }),
  );
  assert.equal(bindings2.registered.createUserMessageCalls, 0, "subagent round must not deliver");
  assert.equal(decision2.kind, "enter");

  // 判据本体：账本文件集合与内容与轮前完全一致（零新增条目、零新文件）。
  const after = await readL2Ledgers();
  assert.deepEqual(after, baseline, "subagent round must leave the l2 ledger byte-shape identical");
  // 最小判据逐条显式断言（评审 R1 口径：已扫描标记 / pending / hits）。
  assert.equal(Object.hasOwn(sole.scanned ?? {}, "m-e-2"), false, "subagent message must stay unscanned");
  assert.equal(Object.values(after[ledgerFiles[0]].pending).length, 1, "no new pending for the subagent round");
  assert.deepEqual(after[ledgerFiles[0]].hits, {}, "hits ledger must not grow");

  await controller2.stop();
});

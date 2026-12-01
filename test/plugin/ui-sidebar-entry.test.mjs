// #0cf9c4 / 0.5.2：面板「设置 → 数据与卸载」里的侧边栏入口开关（真值读写路径）。
// 0.5.1 的缺陷：宿主 dsh-settings 只投影 volatile 子树，ui 未标记 volatile →
// 客户端快照里没有 ui 键 → 开关恒判 false；也没有任何地方能改这个值。
// 这里锁：①写宿主设置层的路径/值/revision 都对（CAS）；②写后读回一致；
// ③宿主拒绝写入时如实报错、绝不显示成功；④快照未就绪时不给按钮、说明原因。
// apply 层的运行时注册/注销（slots disposer）见 ui-shell.test.mjs。

import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createUiHarness } from "./ui-harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKQ = join(HERE, "..", "..");
const CLIENT_SRC = join(WORKQ, "client", "index.js");

// 宿主 ConfigForm 同形桩：ready 快照 + subscribe + mutate（成功后通知订阅者，
// 与 dsh-client-ui-settings 的 ConfigForm.mutate → mirror.acceptView 一致）。
function liveScope(initialUi, options = {}) {
  const state = {
    revision: 1,
    ui: initialUi,
    listeners: new Set(),
    mutateCalls: [],
    reject: options.reject || null,
    status: options.status || "ready",
  };
  const scope = {
    getSnapshot: () => ({
      status: state.status,
      revision: state.revision,
      value: state.status === "ready" ? { ui: { ...state.ui } } : undefined,
    }),
    subscribe: (listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    mutate: async (ops, revision) => {
      state.mutateCalls.push({ ops: JSON.parse(JSON.stringify(ops)), revision });
      if (state.reject === "throw") {
        const error = new Error("宿主设置写入冲突");
        error.code = "SETTINGS_CONFLICT";
        throw error;
      }
      if (state.reject === "false") return false;
      for (const op of ops) {
        if (op.op === "set" && op.path.length === 2 && op.path[0] === "ui" && op.path[1] === "sidebarEntry") {
          state.ui = { sidebarEntry: op.value };
        }
      }
      state.revision += 1;
      for (const listener of [...state.listeners]) listener();
      return true;
    },
  };
  return { state, scope };
}

const harness = createUiHarness({ clientSource: CLIENT_SRC });
await harness.install();

test.after(() => {
  harness.restore();
});

async function settle(panel, { rounds = 10 } = {}) {
  for (let i = 0; i < rounds; i += 1) {
    panel.rerender();
    await panel.flush();
  }
}

// 打开面板 → 「设置 → 数据与卸载」子页，返回面板与 refresh 调用记录。
async function mountDanger(scope, extra = {}) {
  const refreshCalls = [];
  const dsh = {
    call: async () => ({}),
    configScope: () => scope,
    sidebarEntry: {
      refresh: () => {
        refreshCalls.push(true);
        if (extra.refreshError) return { registered: false, error: extra.refreshError };
        const snap = scope.getSnapshot();
        return { registered: Boolean(snap && snap.value && snap.value.ui && snap.value.ui.sidebarEntry), error: null };
      },
      isRegistered: () => true,
    },
    listSessions: async () => [{ sessionId: "session-A" }],
  };
  const panel = await harness.mount({ tab: "budgets", dsh });
  await settle(panel);
  assert.ok(panel.click('[data-role="settings-tab-danger"]'), "切到「数据与卸载」子页");
  await settle(panel);
  return { panel, refreshCalls };
}

test("面板开关：卡片在数据与卸载子页；false → 点击写 ui.sidebarEntry=true（带 revision）→ 读回一致并重同步槽位", async () => {
  const { state, scope } = liveScope({ sidebarEntry: false });
  const { panel, refreshCalls } = await mountDanger(scope);
  try {
    assert.ok(panel.find('[data-role="sidebar-entry-card"]'), "开关卡片渲染在数据与卸载子页");
    assert.equal(panel.textOf('[data-role="sidebar-entry-state"]'), "已关闭", "初始状态徽标=已关闭");
    const toggle = panel.find('[data-role="sidebar-entry-toggle"]');
    assert.ok(toggle, "开关按钮在场");
    assert.equal(panel.textOfEl(toggle), "开启侧边栏入口", "按钮文案随当前值");
    panel.click('[data-role="sidebar-entry-toggle"]');
    await settle(panel, { rounds: 16 });
    // 写宿主设置层：路径、值与 revision 都要对（CAS 依据快照 revision）。
    assert.equal(state.mutateCalls.length, 1, "只写一次（没有多余重试）");
    assert.deepEqual(state.mutateCalls[0].ops, [{ op: "set", path: ["ui", "sidebarEntry"], value: true }],
      "写入路径 ui.sidebarEntry=true");
    assert.equal(state.mutateCalls[0].revision, 1, "带当前快照 revision 做 CAS");
    // 真值落点：宿主状态层真的变了（跨重启保留的就是它）。
    assert.equal(state.ui.sidebarEntry, true, "宿主设置层已持久化 true");
    // 读回一致：徽标 / 反馈 / 按钮文案都跟着快照走。
    assert.equal(panel.textOf('[data-role="sidebar-entry-state"]'), "已开启", "写后读回=已开启");
    assert.ok(panel.textOf('[data-role="sidebar-entry-done"]').includes("已开启"), "一次性反馈说明入口已出现");
    assert.equal(refreshCalls.length, 1, "写成功后立即重同步侧边栏槽位（不依赖订阅时序）");
    // 再点一次 → 写回 false。
    panel.click('[data-role="sidebar-entry-toggle"]');
    await settle(panel, { rounds: 16 });
    assert.deepEqual(state.mutateCalls[1].ops, [{ op: "set", path: ["ui", "sidebarEntry"], value: false }],
      "再点写回 false");
    assert.equal(state.ui.sidebarEntry, false, "宿主设置层已写回 false");
    assert.equal(panel.textOf('[data-role="sidebar-entry-state"]'), "已关闭", "关掉后读回=已关闭");
  } finally {
    panel.unmount?.();
  }
});

test("面板开关：宿主拒绝写入（mutate→false）如实报错，不显示成功、不静默", async () => {
  const { state, scope } = liveScope({ sidebarEntry: false }, { reject: "false" });
  const { panel, refreshCalls } = await mountDanger(scope);
  try {
    panel.click('[data-role="sidebar-entry-toggle"]');
    await settle(panel, { rounds: 24 });
    assert.equal(state.ui.sidebarEntry, false, "宿主没接受，值保持 false");
    assert.equal(panel.textOf('[data-role="sidebar-entry-state"]'), "已关闭", "徽标不假装已开启");
    assert.equal(panel.find('[data-role="sidebar-entry-done"]'), null, "不出成功反馈");
    assert.equal(refreshCalls.length, 0, "写失败不重同步（入口状态未变）");
    const cardText = panel.textOf('[data-role="sidebar-entry-card"]');
    assert.ok(/失败|拒绝|未生效|冲突/.test(cardText), "卡片里出现失败说明：" + cardText.slice(0, 120));
    assert.ok(cardText.includes("shiori/ui-sidebar-entry-conflict"), "错误码可见，便于排查");
  } finally {
    panel.unmount?.();
  }
});

test("面板开关：写成功但回读值不一致时判为未确认（不假装成功）", async () => {
  const { state, scope } = liveScope({ sidebarEntry: false });
  // 宿主接受了写入但状态层没跟上（模拟镜像滞后）：mutate 返回 true、值不变。
  let calls = 0;
  scope.mutate = async (ops, revision) => {
    calls += 1;
    state.mutateCalls.push({ ops, revision });
    return true;
  };
  const { panel, refreshCalls } = await mountDanger(scope);
  try {
    panel.click('[data-role="sidebar-entry-toggle"]');
    await settle(panel, { rounds: 24 });
    assert.equal(calls, 1, "只写一次");
    assert.equal(panel.find('[data-role="sidebar-entry-done"]'), null, "不回读成功就不给成功反馈");
    const cardText = panel.textOf('[data-role="sidebar-entry-card"]');
    assert.ok(cardText.includes("写入未确认生效"), "如实报「未确认生效」：" + cardText.slice(0, 120));
    assert.ok(cardText.includes("shiori/ui-sidebar-entry-unconfirmed"), "错误码可见");
    assert.equal(refreshCalls.length, 0, "未确认时不重同步");
  } finally {
    panel.unmount?.();
  }
});

test("面板开关：快照非 ready 时不渲染按钮，如实说明不可用", async () => {
  const { scope } = liveScope({ sidebarEntry: true }, { status: "loading" });
  const { panel } = await mountDanger(scope);
  try {
    assert.equal(panel.find('[data-role="sidebar-entry-toggle"]'), null, "快照未就绪不渲染开关按钮");
    const hint = panel.textOf('[data-role="sidebar-entry-unavailable"]');
    assert.ok(hint.includes("status=loading"), "把真实快照状态说出来：" + hint);
  } finally {
    panel.unmount?.();
  }
});

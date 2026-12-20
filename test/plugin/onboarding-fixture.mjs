import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createShioriPluginController } from "../../src/plugin/controller.mjs";

export function fakeBindingsFactory() {
  const registered = { preStep: null, sessionEvents: null, waterfall: null, sections: [], tools: [] };
  const factory = () => ({
    registerSystemSection() { return true; },
    registerAssembleWaterfall(h) { registered.waterfall = h; return true; },
    registerPreStep(h) { registered.preStep = h; return true; },
    subscribeSessionEvents(l) { registered.sessionEvents = l; return true; },
    async registerTool(def) { registered.tools.push(def); return true; },
    async loadCreateUserMessage() { return (i) => ({ id: "m", role: "user", content: i.content, source: i.source }); },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() { return { registeredSections: [], registeredTools: [], waterfall: true, preStep: true, sessionEvents: true }; },
  });
  factory.registered = registered;
  return factory;
}

export function fakeCtx() {
  return { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {} };
}

/** 起 active controller（临时双根）+ 铺 N 个未分组 topic；返回 trusted 与根路径。 */
export async function setupController(t, { topics = 6, mode = "active", toolMode, l2, semantic } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "shiori-onboard-"));
  let controller;
  t.after(async () => {
    try { await controller?.stop(); }
    finally { await rm(base, { recursive: true, force: true }); }
  });
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  const bindings = fakeBindingsFactory();
  controller = await createShioriPluginController(fakeCtx(), {
    mode, allowActive: mode === "active",
    ...(toolMode !== undefined && { toolMode }), ...(l2 && { l2 }), ...(semantic && { semantic }),
    dataRoot, stateRoot,
    ownerId: "local", defaultPersona: "amber",
    organize: { enabled: true },
    forgetting: { enabled: true },
  }, { bindings });
  await controller.start();
  const trusted = { session: { id: "s-panel" }, source: "panel-rpc" };
  // shadow 只读挂载不能建 topic（工具层只读守卫）——仅 active 夹具铺题。
  if (mode === "active") {
    for (let i = 0; i < topics; i += 1) {
      const family = i < 3 ? "shiori" : "comfy";
      await controller.management.executeTool(trusted, {
        name: "topic_create",
        args: {
          topic: `${family}-t${i}`,
          title: `${family} 主题${i}`,
          summary: `${family} 系列条目${i}`,
        },
      });
    }
  }
  return { controller, trusted, dataRoot, stateRoot, base, registered: bindings.registered };
}

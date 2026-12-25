// P5 · 真实宿主跨 scope 人设回归（slot P；a3 返工）。
//
// 实机缺陷（owner 在真实 dsh 0.2.1-rc.2 复现）：desktop/web 默认配置的
// preset-minimal 子上下文注册了 complete:true 的 persona section；旧实现遍历
// layers.scoped 全部 scope 做「complete 探测」，把全局 L0/L1 一起判死 →
// controller 启动时零注册、l0l1Effective:false，人设卡与 core 永不进系统提示。
//
// 本文件用真实 @deepseek-ai/cordis + dsh-system-prompt + dsh-scope 构造与宿主
// 同构的注册表，验证两件事：
// 1) scope 侧 complete section 不影响本包 L0/L1 注册与 global 装配注入；
// 2) complete 遮蔽只对**它所属的那一次 assembly** 成立（宿主
//    dsh-system-prompt lib/index.js:380-403 的可见快照替换），且 diagnostics
//    如实记账（不谎报 l0l1Effective:true）。
//
// 发现策略与 host-contract.test.mjs 一致：解析不到真实包时 skip 并如实标注。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createShioriPluginController } from "../../src/plugin/controller.mjs";

let host = null;
try {
  const [{ Context }, systemPromptMod, scopeMod] = await Promise.all([
    import("@deepseek-ai/cordis"),
    import("@deepseek-ai/dsh-system-prompt"),
    import("@deepseek-ai/dsh-scope"),
  ]);
  host = {
    Context,
    SystemPrompt: systemPromptMod.default ?? systemPromptMod.SystemPrompt,
    createScope: scopeMod.createScope,
    scopeOf: scopeMod.scopeOf,
  };
} catch {
  host = null;
}

const CARD_TEXT = "CARD-TEXT-FROM-DISK";
const CORE_TEXT = "CORE-TEXT-FROM-DISK";

// Windows 清理重试（#6d8e1a B）：Defender/索引器瞬时持有 core.md，裸 rm 撞
// `EBUSY: resource busy or locked`。fs.rm 内建重试只处理 EBUSY/EMFILE/ENFILE/
// ENOTEMPTY/EPERM，其余照抛、耗尽仍抛（不吞错）。确定性判据见
// host-contract.test.mjs「外部持有 core.md 1000ms」用例。
const CLEANUP_RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };

function removeTree(base) {
  return rm(base, CLEANUP_RM_OPTS);
}

test("真实宿主：preset-minimal 的 complete persona 不误杀 L0/L1，global 装配含人设卡与 core；该 scope 装配如实记账", async (t) => {
  if (!host) {
    t.skip("real @deepseek-ai/{cordis,dsh-system-prompt,dsh-scope} not resolvable on this machine (RESULT.json marks this check not-run)");
    return;
  }
  const { Context, SystemPrompt, createScope, scopeOf } = host;
  assert.equal(typeof Context, "function");
  assert.equal(typeof SystemPrompt, "function");
  assert.equal(typeof createScope, "function");

  const base = await mkdtemp(path.join(tmpdir(), "shiori-p5-host-scope-"));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "amber"), { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "amber.md"), CARD_TEXT, "utf8");
  await writeFile(path.join(dataRoot, "scopes", "amber", "core.md"), CORE_TEXT, "utf8");
  await writeFile(path.join(dataRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");

  // 0.7-08 基线修复（二）：当前宿主 @deepseek-ai/dsh-system-prompt 的 registry
  // 形态升级为 ScopedLayers：layers.global.sections 与 layers.merge(scope, pick)
  // 的值是「同名注册数组 [{definition}]」而非 section 定义对象。本包 bindings 的
  // complete 探测（src/plugin/bindings.mjs detectCompletePromptSections /
  // detectCompleteSectionsForScope）按 0.2.x 的值形状读 section?.complete，若把
  // 未适配的宿主服务原样交给 controller，会对真实存在的 complete section 误报
  // "none"（global 扫描函数按 entries 得到数组；merge 结果值也是数组）。此处用
  // 透明视图只把只读探测面归一化为「name -> 当前生效 section 定义」（取该层最后
  // 一次注册），section()/assemble()/事件仍全部委托真实宿主服务；complete 遮蔽
  // 本身由宿主真实 assemble（completeSection → sections=[completeSection]）执行，
  // 不改测试意图，不删断言。
  const effectiveDefinition = (value) => {
    if (!Array.isArray(value)) return value;
    return value.length > 0 ? value[value.length - 1]?.definition : undefined;
  };
  const systemPromptLayersView = {
    get global() {
      const globalSections = root.systemPrompt.layers.global.sections;
      return { sections: new Map([...globalSections].map(([name, regs]) => [name, effectiveDefinition(regs)])) };
    },
    merge(scope, pick) {
      const merged = root.systemPrompt.layers.merge(scope, pick);
      return new Map([...merged].map(([name, value]) => [name, effectiveDefinition(value)]));
    },
  };
  const root = new Context();
  try {
    // 0.7-08 基线修复：当前宿主 SystemPrompt（@deepseek-ai/dsh-system-prompt）
    // 声明 static inject = ["sessionProjections"]，并在 [Service.init] 里调用
    // ctx.sessionProjections.register(sectionAdmissionsDefinition)。裸 new Context()
    // 不提供该服务时 Cordis 不会激活 systemPrompt，root.systemPrompt 恒为 undefined，
    // L76 的 assemble 断言在搭测试夹具前就失败（与 preset-minimal 缺陷无关）。
    // 这里提供与真实宿主同形的最小 sessionProjections 注册表夹具：只返回一个永不
    // 命中的 admission stateOf（sections: []），让真实 SystemPrompt 服务完成初始化；
    // 不使用 skip/删断言，complete 遮蔽回归仍走宿主真实 section/assemble 实现。
    root.provide("sessionProjections", {
      register: async () => ({
        stateOf: () => ({ sections: [], complete: false, needsRebuild: false }),
      }),
    });
    await root.plugin(SystemPrompt, {});
    assert.equal(typeof root.systemPrompt?.assemble, "function");
    const systemPromptForBindings = new Proxy(root.systemPrompt, {
      get(target, prop) {
        if (prop === "layers") return systemPromptLayersView;
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    // 宿主同构：desktop/web 的 preset-minimal 子上下文注册 complete:true persona。
    const preset = createScope(root, "preset-minimal");
    await preset.ctx.inject(["systemPrompt"], async (scoped) => {
      scoped.systemPrompt.section({ name: "persona", order: -1000, text: "HOST-COMPLETE-CARD", complete: true });
    });
    const presetScope = scopeOf(preset.ctx);
    assert.equal(presetScope, "preset-minimal");

    // 本包控制器：真实 systemPrompt 服务 + 捕获 tools.register / 真实事件总线。
    const registeredTools = [];
    const hybrid = {
      systemPrompt: systemPromptForBindings,
      tools: {
        register: (def) => {
          registeredTools.push(def.name);
          return () => {};
        },
      },
      on: root.on.bind(root),
    };
    const controller = await createShioriPluginController(hybrid, {
      mode: "active",
      allowActive: true,
      dataRoot,
      stateRoot,
      ownerId: "local",
      defaultPersona: "amber",
      l2: { enabled: false },
    }, {});
    try {
      const started = await controller.start();
      // 缺陷 A 修复点：跨 scope 的 complete 不参与启动期判定 → L0/L1 照常注册。
      assert.deepEqual(started.sections, ["shiori:persona", "shiori:core"]);
      assert.equal(started.completeProbe, "none");
      assert.deepEqual(started.completeShadowed, []);
      assert.equal(started.l0l1Effective, true);
      // 规格连带：工具面 17→19（0.5-5C spark_link/spark_unlink；白名单批复
      // wlreq-5b550817a9bf386d 边界 ②）。
      assert.equal(started.tools.length, 19);
      assert.equal(registeredTools.length, 19);

      // 1) global 装配（无 scope）：人设卡与 core 的真实文本必须出现在系统提示里。
      const globalAssembly = await root.systemPrompt.assemble({ agent: { session: { id: "s-real-global" } } });
      const globalNames = globalAssembly.sections.map((s) => s.name);
      assert.ok(globalNames.includes("shiori:persona"), `global assembly must carry shiori:persona, got: ${globalNames.join(" | ")}`);
      assert.ok(globalNames.includes("shiori:core"), `global assembly must carry shiori:core, got: ${globalNames.join(" | ")}`);
      const personaText = globalAssembly.sections.find((s) => s.name === "shiori:persona")?.text ?? "";
      const coreText = globalAssembly.sections.find((s) => s.name === "shiori:core")?.text ?? "";
      assert.ok(personaText.includes(CARD_TEXT), `persona section must carry the card text, got: ${JSON.stringify(personaText.slice(0, 120))}`);
      assert.ok(coreText.includes(CORE_TEXT), `core section must carry the core text, got: ${JSON.stringify(coreText.slice(0, 120))}`);
      let d = controller.diagnostics();
      assert.equal(d.counters.assemblies, 1);
      assert.equal(d.counters.assembliesRefreshed, 1);
      assert.equal(d.assemblyCompleteShadowed, 0);
      assert.equal(d.assemblyCompleteProbe, "none");
      assert.equal(d.l0l1Effective, true);

      // 2) preset-minimal 装配：宿主用 complete 快照整体替换 sections（只剩 persona）；
      //    本包必须如实记账这一次遮蔽，不得计入 refreshed、不得宣称 L0/L1 有效。
      const presetAssembly = await root.systemPrompt.assemble({ scope: presetScope, agent: { session: { id: "s-real-preset" } } });
      const presetNames = presetAssembly.sections.map((s) => s.name);
      assert.deepEqual(presetNames, ["persona"], "host must replace sections with the complete-section snapshot");
      d = controller.diagnostics();
      assert.equal(d.assemblyCompleteShadowed, 1);
      assert.equal(d.assemblyCompleteProbe, "ok");
      assert.equal(d.counters.assemblies, 1, "shadowed assembly must not be counted as refreshed");
      assert.ok(d.counters.assemblySkips.some((s) => s.startsWith("complete(")), "shadow must be diagnosed");
      assert.equal(d.l0l1Effective, "unknown", "不可判定 ≠ 有效");
    } finally {
      await controller.stop();
    }
  } finally {
    await removeTree(base);
  }
});

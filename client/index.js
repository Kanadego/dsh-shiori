/**
 * dsh-shiori — 浏览器半体（手写 ModuleLoader bundle，无构建步骤）。
 *
 * 结构与 dsh 生态真实 client bundle 一致：
 *   window.__ModuleLoader__.load({ id, factory(require) })，
 *   factory 内 require 注入依赖（react / zod），导出 { apply, inject }；
 *   apply(ctx) 先 await ctx.remote.$mount(TYPERT_REMOTE)（真实 Typert
 *   contribution），收集 disposer，再注册 plugins.bundle.config 槽位面板；
 *   卸载时逆序释放。
 *
 * wire（CONTRACTS §6 冻结）：namespace `shiori`，各方法 (sessionId, payload)。
 * 服务端为唯一权威；本 bundle 不携带业务状态，结果按 RemoteResult 渲染，
 * 失败显示 error.code，绝不把失败伪装成成功。全程 textContent 渲染
 * （React 文本子节点），不使用 innerHTML / dangerouslySetInnerHTML，
 * 不引用任何外部 CDN。
 *
 * vendored：createTypertRemoteInfo 按生态惯例从
 * @deepseek-ai/dsh-typert-protocol（DeepSEEK，Apache-2.0 同源发布）内联，
 * 与官方生成 client 逐字一致（生成物同样内联此段）；浏览器侧无法 import
 * 宿主服务端模块，此为第三方 client 的标准做法。
 */
window.__ModuleLoader__.load({
  id: "dsh-shiori",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var react = require("react");
    var h = react.createElement;
    var fragment = react.Fragment;
    var zod = require("zod");

    // ── CSS（与随包 client/shiori.css 保持一致；运行时使用本内嵌副本） ──────
    // U1 设计 token：全部挂在 .dshi_root 作用域上（--dshi-*），页面样式只允许
    // 引用 token、不写裸色值。语义色用于水位：safe=安全绿 / warn=警告黄 / danger=危险红；
    // l0/l1/l2/l3-soft 为四层标识淡色；bg-panel 与 bg-card 是两档灰底（面板底/卡片底）；
    // 圆角 / 间距 / 描边 / 字号各档一并收敛。token 本体回退到宿主 --dsw-alias 变量。
    var CSS = ".dshi_root{--dshi-accent:#e5484d;--dshi-safe:var(--dsw-alias-state-success-primary,#1a7f37);--dshi-warn:#b45309;--dshi-danger:var(--dsw-alias-state-error-primary,#f85149);--dshi-accent-a:#e5484d;--dshi-accent-b:#f5b83d;--dshi-gold-ink:#c98a1b;--dshi-l0:#e5484d;--dshi-l1:#d99a1f;--dshi-l2:#2f9e6b;--dshi-l3:#8b5cf6;--dshi-l0-soft:rgba(229,72,77,.16);--dshi-l1-soft:rgba(217,154,31,.18);--dshi-l2-soft:rgba(47,158,107,.16);--dshi-l3-soft:rgba(139,92,246,.16);--dshi-bg-panel:var(--dsw-alias-bg-layer-2,transparent);--dshi-bg-card:var(--dsw-alias-bg-layer-3,#fff);--dshi-text:var(--dsw-alias-label-primary);--dshi-text-dim:var(--dsw-alias-label-tertiary,#8b93a1);--dshi-stroke:1px solid var(--dsw-alias-border-l2,#dce2eb);--dshi-radius:10px;--dshi-radius-sm:8px;--dshi-radius-pill:999px;--dshi-space:12px;--dshi-space-sm:8px;--dshi-space-xs:4px;--dshi-font:13px;--dshi-font-sm:12px;--dshi-font-xs:11px;--dshi-font-title:14px}" +
      ".dshi_root{max-width:860px;display:flex;flex-direction:column;gap:12px;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-primary)}" +
      ".dshi_root *{box-sizing:border-box;min-width:0}" +
      ".dshi_tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--dsw-alias-border-l2,#dce2eb);padding-bottom:6px}" +
      ".dshi_tab{border:1px solid transparent;background:none;color:var(--dsw-alias-label-secondary);border-radius:8px;padding:4px 12px;font:inherit;font-size:12px;cursor:pointer}" +
      ".dshi_tab:hover:not(:disabled){color:var(--dsw-alias-label-primary)}" +
      ".dshi_tabOn{border-color:transparent;background:linear-gradient(135deg,var(--dshi-accent-a),var(--dshi-accent-b));color:#fff;font-weight:600;box-shadow:0 4px 14px rgba(229,72,77,.30)}" +
      ".dshi_card{border:1px solid var(--dsw-alias-border-l2,#dce2eb);background:var(--dsw-alias-bg-layer-3,#fff);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}" +
      ".dshi_cardTitle{font-size:12px;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap}" +
      ".dshi_cardTitle::before{content:\"\";flex:none;width:3px;height:14px;border-radius:2px;background:linear-gradient(180deg,var(--dshi-accent-a),var(--dshi-accent-b))}" +
      ".dshi_hint{font-size:11px;color:var(--dsw-alias-label-tertiary)}" +
      ".dshi_row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}" +
      ".dshi_kv{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;font-size:12px}" +
      ".dshi_kv dt{color:var(--dsw-alias-label-tertiary);white-space:nowrap}" +
      ".dshi_kv dd{margin:0;font-family:ui-monospace,Consolas,monospace;word-break:break-all}" +
      ".dshi_badge{border:1px solid var(--dshi-gold-ink,#c98a1b);color:var(--dshi-gold-ink,#c98a1b);border-radius:999px;padding:0 8px;font-size:10px;white-space:nowrap}" +
      ".dshi_badgeWarn{border-color:var(--dsw-alias-state-error-primary,#f85149);color:var(--dsw-alias-state-error-primary,#f85149)}" +
      ".dshi_badgeDim{border-color:var(--dsw-alias-border-l2,#dce2eb);color:var(--dsw-alias-label-tertiary)}" +
      ".dshi_badgeStale{border-color:var(--dshi-warn);color:var(--dshi-warn)}" +
      ".dshi_btn{border:1px solid var(--dsw-alias-border-l2,#dce2eb);background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-primary);border-radius:8px;padding:5px 12px;font:inherit;font-size:12px;cursor:pointer}" +
      ".dshi_btn:hover:not(:disabled){border-color:var(--dshi-accent-a,#e5484d)}" +
      ".dshi_btn:disabled{opacity:.5;cursor:default}" +
      ".dshi_btnPrimary{border-color:transparent;background:linear-gradient(135deg,var(--dshi-accent-a),var(--dshi-accent-b));color:#fff;font-weight:600;box-shadow:0 4px 14px rgba(229,72,77,.28)}" +
      ".dshi_btnDanger{border-color:var(--dsw-alias-state-error-primary,#f85149);color:var(--dsw-alias-state-error-primary,#f85149)}" +
      ".dshi_input,.dshi_select,.dshi_textarea{border:1px solid var(--dsw-alias-border-l2,#dce2eb);background:var(--dsw-alias-bg-layer-3,#fff);font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);border-radius:8px;padding:5px 8px}" +
      ".dshi_textarea{width:100%;min-height:120px;resize:vertical;font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.6;white-space:pre;overflow-wrap:normal;overflow-x:auto}" +
      ".dshi_label{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);display:flex;flex-direction:column;gap:3px}" +
      ".dshi_error{font-size:12px;color:var(--dsw-alias-state-error-primary,#f85149);border:1px solid var(--dsw-alias-state-error-primary,#f85149);border-radius:8px;padding:6px 10px;word-break:break-all}" +
      ".dshi_ok{font-size:12px;color:var(--dsw-alias-state-success-primary,#1a7f37);border:1px solid var(--dsw-alias-state-success-primary,#1a7f37);border-radius:8px;padding:6px 10px;word-break:break-all}" +
      "/* S2-5：中性提示条（warn 色）。可选能力缺失（如未装 @huggingface/transformers）" +
      "   不是故障，不该用 dshi_error 的红色误报；配色沿用 --dshi-warn 与 roBanner 同款底色。 */" +
      ".dshi_warn{font-size:12px;color:var(--dshi-warn);border:1px solid var(--dshi-warn);border-radius:8px;padding:6px 10px;word-break:break-all;background:rgba(180,83,9,.08)}" +
      ".dshi_loading{font-size:12px;color:var(--dsw-alias-label-tertiary)}" +
      ".dshi_pre{margin:0;font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,#dce2eb);border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-layer-2,transparent)}" +
      ".dshi_bar{height:8px;border-radius:4px;border:1px solid var(--dsw-alias-border-l2,#dce2eb);overflow:hidden;background:var(--dsw-alias-bg-layer-2,transparent)}" +
      ".dshi_barFill{height:100%;background:linear-gradient(90deg,var(--dshi-accent-a),var(--dshi-accent-b))}" +
      ".dshi_barFillSafe{background:var(--dshi-safe)}" +
      ".dshi_barFillWarn{background:var(--dshi-warn)}" +
      ".dshi_barFillDanger{background:var(--dshi-danger)}" +
      ".dshi_graphWrap{border:1px solid var(--dsw-alias-border-l2,#dce2eb);border-radius:10px;overflow:hidden;position:relative;user-select:none;cursor:grab;background:var(--dsw-alias-bg-layer-2,transparent)}" +
      ".dshi_graphSvg{display:block;width:100%;height:460px;touch-action:none}" +
      ".dshi_graphNode{cursor:pointer}" +
      ".dshi_graphNode:focus-visible{outline:2px solid var(--dshi-accent,#e5484d);outline-offset:2px}" +
      ".dshi_nodeEvergreen{fill:var(--dsw-alias-state-success-primary,#1a7f37)}" +
      ".dshi_nodeEphemeral{fill:var(--dsw-alias-state-business-primary,#3964fe)}" +
      ".dshi_nodeDim{fill:var(--dsw-alias-label-tertiary,#8b93a1)}" +
      ".dshi_nodeSel{stroke:var(--dsw-alias-state-error-primary,#f85149);stroke-width:2}" +
      ".dshi_nodeLabel{font-size:10px;fill:var(--dsw-alias-label-primary);pointer-events:none}" +
      ".dshi_edge{stroke:var(--dsw-alias-border-l2,#9aa4b2);stroke-width:1;fill:none}" +
      ".dshi_legend{display:flex;gap:12px;align-items:center;font-size:11px;color:var(--dsw-alias-label-tertiary);flex-wrap:wrap}" +
      ".dshi_dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px;vertical-align:-1px}" +
      ".dshi_items{display:flex;flex-direction:column;gap:6px}" +
      ".dshi_item{border:1px solid var(--dsw-alias-border-l2,#dce2eb);border-radius:8px;padding:6px 10px;display:flex;flex-direction:column;gap:4px;font-size:12px}" +
      ".dshi_itemHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}" +
      ".dshi_mono{font-family:ui-monospace,Consolas,monospace;font-size:11px;word-break:break-all}" +
      ".dshi_confirm{border:1px solid var(--dsw-alias-state-error-primary,#f85149);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}" +
      ".dshi_grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px}" +
      ".dshi_bgroup{border:var(--dshi-stroke);background:var(--dshi-bg-card);background-image:linear-gradient(180deg,rgba(229,72,77,.07),transparent 42%);border-radius:14px;padding:var(--dshi-space);display:flex;flex-direction:column;gap:var(--dshi-space-sm);box-shadow:0 2px 10px rgba(15,23,42,.05)}" +
      ".dshi_layerChip{border-radius:var(--dshi-radius-pill);padding:0 8px;font-size:var(--dshi-font-xs);font-weight:600;white-space:nowrap;border:1px solid transparent}" +
      ".dshi_layerL0{background:var(--dshi-l0-soft);color:var(--dshi-l0);border-color:var(--dshi-l0)}" +
      ".dshi_layerL1{background:var(--dshi-l1-soft);color:var(--dshi-l1);border-color:var(--dshi-l1)}" +
      ".dshi_layerL2{background:var(--dshi-l2-soft);color:var(--dshi-l2);border-color:var(--dshi-l2)}" +
      ".dshi_layerL3{background:var(--dshi-l3-soft);color:var(--dshi-l3);border-color:var(--dshi-l3)}" +
      ".dshi_bintro{font-size:var(--dshi-font-xs);color:var(--dshi-text-dim)}" +
      ".dshi_preview{border:var(--dshi-stroke);background:var(--dshi-bg-panel);border-radius:var(--dshi-radius);padding:var(--dshi-space);display:flex;flex-direction:column;gap:var(--dshi-space-sm)}" +
      ".dshi_track{position:relative;height:14px;border-radius:var(--dshi-radius-sm);border:var(--dshi-stroke);background:var(--dshi-bg-card);overflow:hidden}" +
      ".dshi_trackFill{position:absolute;top:0;left:0;bottom:0}" +
      ".dshi_trackMark{position:absolute;top:0;bottom:0;width:2px}" +
      ".dshi_trackLegend{display:flex;gap:var(--dshi-space-sm);flex-wrap:wrap;font-size:var(--dshi-font-xs);color:var(--dshi-text-dim)}" +
      ".dshi_sliderRow{display:flex;align-items:center;gap:var(--dshi-space-sm);flex-wrap:wrap;width:100%}" +
      ".dshi_slider{flex:1;min-width:160px;accent-color:var(--dshi-accent)}" +
      ".dshi_sliderNum{width:96px}" +
      ".dshi_fieldRow{display:flex;flex-direction:column;gap:var(--dshi-space-xs)}" +
      ".dshi_controlRow{display:flex;align-items:center;gap:var(--dshi-space-sm);flex-wrap:wrap}" +
      ".dshi_controlRow>.dshi_sliderRow{flex:1;min-width:220px}" +
      ".dshi_controlRow>.dshi_btn{flex:none}" +
      ".dshi_controlRow>.dshi_input{max-width:200px}" +
      ".dshi_modBadge{border:1px solid var(--dshi-warn);color:var(--dshi-warn);border-radius:var(--dshi-radius-pill);padding:0 8px;font-size:10px;white-space:nowrap}" +
      ".dshi_fieldError{font-size:var(--dshi-font-xs);color:var(--dshi-danger)}" +
      ".dshi_blockError{border:var(--dshi-stroke);border-color:var(--dshi-danger);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm);font-size:var(--dshi-font-sm);color:var(--dshi-danger)}" +
      ".dshi_fbWrap{position:relative;display:inline-flex}" +
      ".dshi_fbPop{position:absolute;right:0;bottom:calc(100% + 6px);z-index:60;width:320px;max-height:300px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,#dce2eb);border-radius:10px;background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-primary,#1f2937);box-shadow:0 10px 28px rgba(15,23,42,.20);padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;line-height:1.6;text-align:left}" +
      ".dshi_fbItem{display:flex;flex-direction:column;gap:2px;border-bottom:1px dashed var(--dsw-alias-border-l2,#dce2eb);padding-bottom:6px}" +
      ".dshi_fbItem:last-child{border-bottom:none;padding-bottom:0}" +
      ".dshi_fbMeta{font-size:10px;color:var(--dsw-alias-label-tertiary,#8b93a1);word-break:break-word}" +
      ".dshi_mdPreview{border:var(--dshi-stroke);background:var(--dshi-bg-panel);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm) var(--dshi-space);max-height:320px;overflow:auto;display:flex;flex-direction:column;gap:var(--dshi-space-xs);font-size:var(--dshi-font-sm)}" +
      ".dshi_mdH1{font-size:var(--dshi-font-title);font-weight:600;margin-top:var(--dshi-space-xs)}" +
      ".dshi_mdH2{font-size:var(--dshi-font);font-weight:600;margin-top:var(--dshi-space-xs)}" +
      ".dshi_mdH3{font-size:var(--dshi-font-sm);font-weight:600;margin-top:var(--dshi-space-xs)}" +
      ".dshi_mdP{white-space:pre-wrap;word-break:break-word}" +
      ".dshi_mdList{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:2px}" +
      ".dshi_mdQuote{margin:0;border-left:3px solid var(--dsw-alias-border-l2,#dce2eb);padding:2px 10px;color:var(--dshi-text-dim);white-space:pre-wrap;word-break:break-word}" +
      ".dshi_mdPre{margin:0;font-family:ui-monospace,Consolas,monospace;font-size:var(--dshi-font-xs);line-height:1.6;white-space:pre-wrap;word-break:break-word;background:var(--dshi-bg-panel);border:var(--dshi-stroke);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm)}" +
      ".dshi_mdCode{font-family:ui-monospace,Consolas,monospace;font-size:var(--dshi-font-xs);background:var(--dshi-bg-panel);border:var(--dshi-stroke);border-radius:var(--dshi-radius-sm);padding:0 4px;word-break:break-all}" +
      ".dshi_mdBold{font-weight:600}" +
      ".dshi_memEditor{min-height:320px}" +
      ".dshi_empty{font-size:var(--dshi-font-sm);color:var(--dshi-text-dim);border:1px dashed var(--dsw-alias-border-l2,#dce2eb);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm) var(--dshi-space);line-height:1.7}" +
      ".dshi_conflict{font-size:var(--dshi-font-sm);color:var(--dshi-warn);border:1px solid var(--dshi-warn);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm)}" +
      "/* U8 壳层：壳条（选择器 + tab 栏）、tab 内联 SVG 图标（CSS mask，不动按钮 DOM 形状）、" +
      "   toast 三态与需重启横幅（挂在 body 上，不在 .dshi_root 内，故 token 在" +
      "   .dshi_toasts/.dshi_restartBanner 上单独桥接一份）。" +
      "   S2-4：壳条整体不吸顶（去掉 position:sticky/top/z-index/投影）。理由：面板自身滚动" +
      "   容器（.dshi_rootMain overflow:auto）与侧边栏入口的宿主滚动容器嵌套，sticky 只能相对" +
      "   最近滚动祖先生效，实际表现为壳条悬浮压住下方卡片与 tab 内容（遮挡），且侧边栏入口" +
      "   顶部被裁时 top 偏移算不准；壳条合并为单行选择器后高度已降，固定收益小于遮挡代价。 */" +
      ".dshi_sticky{flex:none;display:flex;flex-direction:column;gap:12px;background:var(--dshi-bg-card);border-bottom:var(--dshi-stroke);padding-bottom:var(--dshi-space-sm)}" +
      ".dshi_tabIco::before{content:\"\";display:inline-block;width:12px;height:12px;margin-right:5px;vertical-align:-1px;background-color:currentColor;-webkit-mask:var(--dshi-tab-ico) center/contain no-repeat;mask:var(--dshi-tab-ico) center/contain no-repeat}" +
      ".dshi_tabIco-status{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Cpath d=%27M1 8h3l2-5 4 10 2-5h3%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%272%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E')}" +
      ".dshi_tabIco-memory{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Cpath d=%27M8 1l6 3-6 3-6-3z%27/%3E%3Cpath d=%27M2 8l6 3 6-3M2 12l6 3 6-3%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E')}" +
      ".dshi_tabIco-graph{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Ccircle cx=%273%27 cy=%273%27 r=%272.2%27/%3E%3Ccircle cx=%2713%27 cy=%273%27 r=%272.2%27/%3E%3Ccircle cx=%278%27 cy=%2713%27 r=%272.2%27/%3E%3Cpath d=%27M3 3h10M3 3l5 10M13 3l-5 10%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27/%3E%3C/svg%3E')}" +
      ".dshi_tabIco-candidates{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Crect x=%272%27 y=%272%27 width=%275%27 height=%275%27 rx=%271%27/%3E%3Crect x=%272%27 y=%279%27 width=%275%27 height=%275%27 rx=%271%27/%3E%3Cpath d=%27M9 4h5M9 12h5%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27/%3E%3C/svg%3E')}" +
      ".dshi_tabIco-topics{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Cpath d=%27M3 1h10v14l-5-4-5 4z%27/%3E%3C/svg%3E')}" +
      ".dshi_tabIco-budgets{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Cpath d=%27M1 4h14M1 8h14M1 12h14%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27/%3E%3Ccircle cx=%275%27 cy=%274%27 r=%272%27/%3E%3Ccircle cx=%2711%27 cy=%278%27 r=%272%27/%3E%3Ccircle cx=%276%27 cy=%2712%27 r=%272%27/%3E%3C/svg%3E')}" +
      ".dshi_tabIco-flashbacks{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Cpath d=%27M8 3a5 5 0 1 1-4.9 6%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27 stroke-linecap=%27round%27/%3E%3Cpath d=%27M3 2v3.2h3.2%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3Ccircle cx=%278%27 cy=%278%27 r=%271.4%27/%3E%3C/svg%3E')}" +
      ".dshi_toasts,.dshi_restartBanner{--dshi-safe:var(--dsw-alias-state-success-primary,#1a7f37);--dshi-warn:#b45309;--dshi-danger:var(--dsw-alias-state-error-primary,#f85149);--dshi-radius-sm:8px;--dshi-font-sm:12px;--dshi-font-xs:11px}" +
      ".dshi_toasts{position:fixed;right:16px;bottom:16px;z-index:1000;display:flex;flex-direction:column;gap:8px;max-width:340px}" +
      ".dshi_toast{display:flex;align-items:flex-start;gap:8px;border-radius:var(--dshi-radius-sm);padding:8px 10px;font-size:var(--dshi-font-sm);line-height:1.5;color:#fff}" +
      ".dshi_toastSuccess{background:var(--dshi-safe)}" +
      ".dshi_toastError{background:var(--dshi-danger)}" +
      ".dshi_toastRestart{background:var(--dshi-warn)}" +
      ".dshi_toastText{flex:1;word-break:break-word}" +
      ".dshi_toastClose{border:none;background:none;color:inherit;font:inherit;font-size:14px;line-height:1;cursor:pointer;padding:0}" +
      ".dshi_restartBanner{position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:1001;display:flex;align-items:center;gap:10px;max-width:640px;background:var(--dshi-warn);color:#fff;border-radius:0 0 var(--dshi-radius-sm) var(--dshi-radius-sm);padding:8px 14px;font-size:var(--dshi-font-sm);line-height:1.5}" +
      ".dshi_restartText{flex:1;word-break:break-word}" +
      ".dshi_restartClose{border:1px solid currentColor;background:none;color:inherit;font:inherit;font-size:var(--dshi-font-xs);border-radius:6px;padding:2px 8px;cursor:pointer}" +
      ".dshi_tabIco-timeline{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Ccircle cx=%278%27 cy=%278%27 r=%276.2%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27/%3E%3Cpath d=%27M8 4.6V8l2.4 1.6%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27 stroke-linecap=%27round%27/%3E%3C/svg%3E')}" +
      "/* 0.5-4D「投递体检」tab 图标（监护仪波形容器；URL 编码口径与既有图标一致）。 */" +
      ".dshi_tabIco-delivery{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Crect x=%271%27 y=%273%27 width=%2714%27 height=%2710%27 rx=%271.5%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27/%3E%3Cpath d=%27M3 8h2.2l1.3-2.4L9 10.4l1.3-2.4H13%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E')}" +
      ".dshi_roBanner{border:1px solid var(--dshi-warn);background:rgba(180,83,9,.10);color:var(--dshi-warn);border-radius:8px;padding:8px 12px;font-size:12px;line-height:1.5;word-break:break-word}" +
      ".dshi_roHint{font-size:11px;color:var(--dshi-warn);border:1px solid var(--dshi-warn);border-radius:8px;padding:4px 8px;word-break:break-word}" +
      ".dshi_tlScan{font-size:11px;color:var(--dshi-warn)}" +
      ".dshi_tlDedupe{border-color:var(--dshi-l3);color:var(--dshi-l3)}" +
      "/* U5 整理与遗忘页：筛选条（chips）、搜索框、kind 分组组头、就地预览 diff 区。" +
      "   只引用 --dshi-* token；diff 区最小高度 240px、可滚动、字号不小于 12px。" +
      "   与 client/index.js 内嵌 CSS 字符串保持逐条一致（client.test.mjs 压缩比对）。 */" +
      ".dshi_filterBar{display:flex;align-items:center;gap:var(--dshi-space-xs);flex-wrap:wrap}" +
      ".dshi_filterChip{border:1px solid var(--dsw-alias-border-l2,#dce2eb);background:var(--dshi-bg-card);color:var(--dshi-text-dim);border-radius:var(--dshi-radius-pill);padding:2px 10px;font:inherit;font-size:var(--dshi-font-xs);cursor:pointer}" +
      ".dshi_filterChip:hover{color:var(--dshi-text)}" +
      ".dshi_filterChipOn{border-color:transparent;background:linear-gradient(135deg,var(--dshi-accent-a),var(--dshi-accent-b));color:#fff;font-weight:600}" +
      ".dshi_searchInput{flex:1;min-width:160px;max-width:240px}" +
      ".dshi_groupHead{display:flex;align-items:center;gap:var(--dshi-space-xs);cursor:pointer;border:none;background:none;padding:2px 0;font:inherit;font-size:var(--dshi-font-sm);font-weight:600;color:var(--dshi-text);text-align:left}" +
      ".dshi_groupHead:hover{color:var(--dshi-accent)}" +
      ".dshi_groupCount{font-size:var(--dshi-font-xs);font-weight:400;color:var(--dshi-text-dim)}" +
      ".dshi_diffBox{display:flex;flex-direction:column;gap:var(--dshi-space-sm);min-height:240px;max-height:480px;overflow:auto;border:var(--dshi-stroke);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm)}" +
      ".dshi_diffBox .dshi_pre{font-size:var(--dshi-font-sm)}" +
      ".dshi_kindGroup{display:flex;flex-direction:column;gap:var(--dshi-space-xs)}" +
      ".dshi_advanced{display:flex;flex-direction:column;gap:var(--dshi-space-xs);margin-top:var(--dshi-space-xs)}" +
      "/* U5-e 过期候选：顶部提示条与重析按钮（底色沿用 dshi_roBanner 的" +
      "   rgba(180,83,9,.10)，不引入新色系）；行内「卡片已改」徽章 dshi_badgeStale" +
      "   在上方 dshi_badgeDim 之后，与内嵌 CSS 顺序一致。 */" +
      ".dshi_staleBar{display:flex;align-items:center;gap:var(--dshi-space-xs);flex-wrap:wrap;border:1px solid var(--dshi-warn);background:rgba(180,83,9,.10);color:var(--dshi-warn);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-xs) var(--dshi-space-sm);font-size:var(--dshi-font-sm)}" +
      ".dshi_staleBarBtn{border:1px solid var(--dshi-warn);background:none;color:var(--dshi-warn);font:inherit;font-size:var(--dshi-font-xs);border-radius:var(--dshi-radius-sm);padding:2px 10px;cursor:pointer}" +
      ".dshi_staleBarBtn:disabled{opacity:.5;cursor:default}" +
      "/* S4 统一分页页码条：上一页 / 页码 / 下一页 + 页码提示。页码按钮用小号胶囊，" +
      "   当前页反色（渐变主按钮同款），禁用态与 .dshi_btn 一致。 */" +
      ".dshi_pageBar{display:flex;align-items:center;gap:var(--dshi-space-xs);flex-wrap:wrap}" +
      ".dshi_pageNum{border:1px solid var(--dsw-alias-border-l2,#dce2eb);background:var(--dshi-bg-card);color:var(--dshi-text-dim);border-radius:var(--dshi-radius-sm);min-width:26px;padding:2px 6px;font:inherit;font-size:var(--dshi-font-xs);cursor:pointer}" +
      ".dshi_pageNum:hover:not(:disabled){color:var(--dshi-text)}" +
      ".dshi_pageNumOn{border-color:transparent;background:linear-gradient(135deg,var(--dshi-accent-a),var(--dshi-accent-b));color:#fff;font-weight:600}" +
      ".dshi_pageNum:disabled{opacity:.5;cursor:default}" +
      "/* S4 分组管理：组行内就地编辑表单（建组/改名/改摘要/调序共用一组输入行）。 */" +
      ".dshi_groupForm{display:flex;flex-direction:column;gap:var(--dshi-space-xs);border:1px dashed var(--dsw-alias-border-l2,#dce2eb);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm)}" +
      ".dshi_migration{border:1px solid var(--dshi-warn);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm);display:flex;flex-direction:column;gap:var(--dshi-space-xs)}" +
      "/* S4 选卡按钮行（会话顶部，对齐快照按钮形态的 .dshi_btn）与切换提示。 */" +
      ".dshi_personaRow{display:flex;align-items:center;gap:var(--dshi-space-xs);flex-wrap:wrap}" +
      "/* 卡名在按钮内截断（窄屏不横向溢出），全名走按钮的 title 属性。 */" +
      ".dshi_personaName{display:inline-block;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}" +
      "/* S2-3：壳条顶部选择器行——「选工作区」「选会话」「工作区默认卡」同一水平行，窄屏换行。" +
      "   flex-end 让各控件底边（输入框底）对齐；控件统一 28px 高度，修「记忆卡：amber」" +
      "   按钮与下拉高低不齐、基线错位。 */" +
      ".dshi_selectorRow{display:flex;align-items:flex-end;gap:var(--dshi-space-sm);flex-wrap:wrap}" +
      ".dshi_selectorRow .dshi_btn,.dshi_selectorRow .dshi_input,.dshi_selectorRow .dshi_select{height:28px;box-sizing:border-box}" +
      ".dshi_selectorRow .dshi_btn{padding-top:0;padding-bottom:0}" +
      "/* 13-5：工作区默认卡——卡名控件与「保存默认卡」收进同一内层行（同一水平线，" +
      "   修「按钮错半行」）；窄屏换行时按钮跟随自己的输入框，不飘到行外。 */" +
      ".dshi_personaDefault{max-width:100%}" +
      ".dshi_personaDefaultRow{display:flex;align-items:flex-end;gap:var(--dshi-space-sm);flex-wrap:wrap}" +
      ".dshi_personaDefaultRow .dshi_btn,.dshi_personaDefaultRow .dshi_input,.dshi_personaDefaultRow .dshi_select{height:28px;box-sizing:border-box}" +
      ".dshi_personaDefaultRow .dshi_btn{padding-top:0;padding-bottom:0}" +
      "/* S2 侧边栏 main 槽位全屏容器：仅 PanelView 挂到 main 槽位（props.workbench 为真）" +
      "   时追加在 .dshi_root 上；详情页窄卡片（max-width:860px）不加此类，布局不回归。" +
      "   高度 / padding / 自滚动口径照 dsh-email workbench 模板的 w-page[data-main=true]：" +
      "   放开 860px 限宽、吃满宿主高度、顶部与左侧让出宿主框架留白（frame clearance），" +
      "   内容宽度跟随宿主（1440 与 900 宽都不横向溢出，子元素一律 min-width:0 收缩）。" +
      "   box-sizing:border-box 必须显式写：根元素不被 .dshi_root * 的通配重置覆盖，" +
      "   宿主也没有全局重置——content-box 下 width/height:100% 再叠左右各 28px padding" +
      "   会横向溢出 56px、纵向底部 padding 区滚不到（attempt-1 评审阻塞项）。" +
      "   0.5.0 转正：宿主没给 --dsh-frame-top-clearance 时 24px 不够，hero 顶部会被宿主" +
      "   顶栏压掉约 40px（beta.1 试用实测），顶部改成 max(64px, 24px+clearance)。 */" +
      ".dshi_rootMain{box-sizing:border-box;max-width:none;width:100%;height:100%;min-height:0;padding:max(64px,calc(24px + var(--dsh-frame-top-clearance,0px))) 28px max(28px,var(--dsh-frame-bottom-clearance,0px)) max(28px,var(--dsh-frame-leading-clearance,0px));overflow:auto}" +
      "/* S2-4：壳条不再吸顶（见 .dshi_sticky 注释），原先让出框架顶部的 top 覆盖规则删除；" +
      "   上下留白统一由 .dshi_rootMain 的 padding 承担（底部补 max(28px, bottom-clearance)，" +
      "   修侧边栏入口打开时首尾被宿主框架裁切）。 */" +
      "/* S2 侧边栏「记忆」图标：sidebar.panellist 槽位渲染的内联 SVG 线稿（评审拍板：" +
      "   client bundle 拿不到自身资源 URL，不引包内 icon.png，png 留给市场与配置页），" +
      "   尺寸由宿主下发（props.size），display:block 防基线空隙撑破侧边栏布局。 */" +
      ".dshi_sideIcon{display:block}" +
      "/* 0.5 批次 4 · B 线：「记忆整理」12 项热度参数（设置页）——两列自适应网格，" +
      "   窄屏退化为单列；预览区与审计列表沿用既有 dshi_bgroup / dshi_item 形态。 */" +
      ".dshi_tempGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:var(--dshi-space-sm)}" +
      ".dshi_tempPreview{display:flex;flex-direction:column;gap:var(--dshi-space-xs);border:1px solid var(--dsw-alias-border-l2,#dce2eb);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm)}" +
      ".dshi_tabIco-overview{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Cpath d=%27M1 8h3l2-5 4 10 2-5h3%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%272%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E')}" +
      ".dshi_tabIco-soul{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Ccircle cx=%278%27 cy=%275%27 r=%272.5%27/%3E%3Cpath d=%27M2.5 14c0-3 2.5-4.5 5.5-4.5s5.5 1.5 5.5 4.5%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27 stroke-linecap=%27round%27/%3E%3C/svg%3E')}" +
      ".dshi_capTag{display:inline-flex;align-items:center;gap:4px;border-radius:999px;padding:2px 10px;font-size:11px;border:1px solid transparent;background:none}" +
      ".dshi_capTagOn{border-color:var(--dshi-accent-b);color:var(--dshi-accent-b);font-weight:600;box-shadow:0 0 0 3px rgba(245,184,61,.10) inset}" +
      ".dshi_capTagOff{border-color:var(--dsw-alias-border-l2,#dce2eb);color:var(--dsw-alias-label-tertiary,#8b93a1);cursor:default}" +
      ".dshi_hr{border:none;border-top:1px solid var(--dsw-alias-border-l2,#dce2eb);margin:2px 0;width:100%}" +
      ".dshi_tierGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}" +
      ".dshi_tierTile{border:1px solid var(--dsw-alias-border-l2,#dce2eb);border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:2px;background:linear-gradient(160deg,var(--dshi-tier-soft),transparent 78%)}" +
      ".dshi_tier-active{--dshi-tier-soft:var(--dshi-l0-soft);border-color:rgba(229,72,77,.38)}" +
      ".dshi_tier-cool{--dshi-tier-soft:var(--dshi-l1-soft);border-color:rgba(217,154,31,.38)}" +
      ".dshi_tier-cold{--dshi-tier-soft:var(--dshi-l2-soft);border-color:rgba(47,158,107,.34)}" +
      ".dshi_tier-frozen{--dshi-tier-soft:var(--dshi-l3-soft);border-color:rgba(139,92,246,.34)}" +
      ".dshi_tierHead{display:flex;align-items:baseline;gap:6px;font-size:12px;font-weight:600}" +
      ".dshi_tierKey{font-size:10px;font-weight:400;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Consolas,monospace}" +
      ".dshi_tierNum{font-size:22px;line-height:1.15;font-weight:700}" +
      ".dshi_tierNote{font-size:11px;color:var(--dsw-alias-label-tertiary)}" +
      ".dshi_organizeAcc{border:1px solid var(--dsw-alias-border-l2,#dce2eb);border-radius:10px;background:var(--dsw-alias-bg-layer-3,#fff)}" +
      ".dshi_organizeAccHead{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:pointer;border-radius:10px}" +
      ".dshi_organizeAccHead:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08))}" +
      ".dshi_organizeAccArrow{color:var(--dsw-alias-label-tertiary);font-size:11px;transition:transform .12s}" +
      ".dshi_organizeAccBody{display:flex;flex-direction:column;gap:8px;padding:0 12px 12px}" +
      ".dshi_organizeAccSub{font-size:11px;color:var(--dsw-alias-label-tertiary)}" +
      ".dshi_settingsSeg{display:flex;gap:4px;flex-wrap:wrap;border:1px solid var(--dsw-alias-border-l2,#dce2eb);background:linear-gradient(120deg,var(--dshi-l0-soft),var(--dshi-l1-soft) 55%,var(--dshi-l3-soft));border-radius:10px;padding:4px}" +
      ".dshi_settingsSeg .dshi_tab{border-radius:7px}" +
      ".dshi_settingsSeg .dshi_tabOn{box-shadow:0 4px 14px rgba(229,72,77,.26)}" +
      ".dshi_dangerZone{border:1px solid rgba(232,90,90,.5);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;background:linear-gradient(150deg,rgba(232,90,90,.10),transparent 70%)}" +
      ".dshi_settingsHead{display:flex;align-items:baseline;gap:8px;padding:8px 12px;border-radius:10px;border:1px solid rgba(245,184,61,.24);background:linear-gradient(110deg,var(--dshi-l0-soft),var(--dshi-l1-soft) 60%,transparent)}" +
      ".dshi_settingsHeadTitle{font-size:13px;font-weight:600}" +
      ".dshi_settingsHeadSub{font-size:11px;color:var(--dsw-alias-label-tertiary)}" +
      ".si-root{--paper:#fffefe;--bg:#fff9f4;--nav:#fff3e9;--text:#30232a;--dim:#806961;--line:#efdcd0;--hover:#ffecdd;--pick:#ffe6d7;--accent:#c11b28;--good:#08755b;--gold:#fff4d2;--goldtext:#9e4707;--r:11px;--dsw-alias-label-primary:var(--text);--dsw-alias-label-tertiary:var(--dim);--dsw-alias-label-secondary:var(--dim);--dsw-alias-border-l2:var(--line);--dsw-alias-bg-layer-2:var(--paper);--dsw-alias-bg-layer-1:var(--bg);--dsw-alias-bg-layer-3:var(--paper);--dshi-bg-card:var(--paper);--dshi-bg-panel:var(--bg);--dshi-text:var(--text);--dshi-text-dim:var(--dim);--dshi-stroke:1px solid var(--line);--dshi-gold-ink:var(--goldtext);--dshi-warn:var(--goldtext);--dshi-safe:var(--good);--dshi-accent:var(--accent);color-scheme:light;container:shiori / inline-size;width:100%;max-width:none;line-height:1.55;color:var(--text);background:var(--bg);font:14px/1.55 system-ui,\"Microsoft YaHei\",sans-serif}" +
      ".si-root[data-theme=\"dark\"]{color-scheme:dark;--paper:#2c282b;--bg:#201e22;--nav:#272225;--text:#fff3e7;--dim:#cbb7ae;--line:#524145;--hover:#583938;--pick:#682d2c;--accent:#ff9381;--good:#63d9b5;--gold:#4b341e;--goldtext:#ffcc70}" +
      ".si-root.dshi_rootMain{padding:var(--dsh-frame-top-clearance,0px) 0 var(--dsh-frame-bottom-clearance,0px) var(--dsh-frame-leading-clearance,0px);height:100%;overflow:auto}" +
      ".si-frame{display:flex;flex-direction:column;min-height:0;flex:auto;background:var(--bg);border-radius:var(--r);position:relative}" +
      ".si-frame:before{content:\"\";height:3px;flex:none;background:linear-gradient(95deg,#bc1124,#ff3034 47%,#ffcb29)}" +
      ".si-head,.si-line,.si-scope,.si-title,.si-filters,.si-info,.si-warn,.si-log,.si-feature,.si-check{display:flex;align-items:center;gap:9px;flex-wrap:wrap}" +
      ".si-head{padding:5px 18px;background:var(--paper);border-bottom:1px solid var(--line);min-height:52px}" +
      ".si-space{flex:1}" +
      ".si-root h2,.si-root h3,.si-root p,.si-root pre{margin:0;color:inherit;line-height:1.5;overflow-wrap:anywhere}" +
      ".si-root h2{font-size:21px;font-weight:700}" +
      ".si-root h3{font-size:16px;font-weight:650}" +
      ".si-root h3:before{content:\"\";display:inline-block;vertical-align:-2px;width:4px;height:16px;margin-right:8px;border-radius:3px;background:linear-gradient(#ce1329,#ffb70e)}" +
      ".si-root small,.si-root summary{color:var(--dim);font-size:12px}" +
      ".si-root button,.si-root summary,.si-root select,.si-root input[type=\"checkbox\"]{cursor:pointer}" +
      ".si-root button:disabled{cursor:not-allowed;opacity:.5}" +
      ".si-root :focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
      ".si-root :is(input:not([type=\"checkbox\"]),select,textarea,.si-btn){background:var(--paper);color:var(--text);border:1px solid var(--line);border-radius:8px;font:inherit;padding:6px 10px;max-width:100%}" +
      ".si-root input[type=\"checkbox\"]{width:16px;height:16px;accent-color:#cf182a;flex:none}" +
      ".si-root textarea{resize:vertical;line-height:1.8}" +
      ".si-root .si-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap;transition:background .12s,color .12s}" +
      ".si-root .si-btn:is(.link,.icon,.mobile,.fold,.brand),.si-root nav .si-btn,.si-root aside .si-btn{background:transparent;border-color:transparent}" +
      ".si-root .si-btn.link{padding:4px;color:var(--accent);font-size:13px}" +
      ".si-root .si-btn.danger{color:var(--accent)}" +
      ".si-root .si-btn.brand{color:#d21825;font:700 25px Georgia,serif;letter-spacing:-.7px;padding:0}" +
      ".si-root[data-theme=\"dark\"] .brand{color:var(--accent)}" +
      ".si-seal{width:32px;height:40px;background:var(--si-logo) 60% center/46px 46px no-repeat;filter:drop-shadow(0 1px 1px #60250640)}" +
      ".si-root .si-btn.mobile{display:none}" +
      ".si-root :is(.si-btn,.dshi_btn,.dshi_tab,summary,select):not(:disabled):hover,.si-row:hover{background:var(--hover);color:var(--accent)}" +
      ".si-root .si-btn.primary,.si-root nav .si-btn.active,.si-root .dshi_btnPrimary,.si-root .dshi_tabOn{background:linear-gradient(113deg,#bc1127,#df2423 68%,#ee421f);color:white;border-color:transparent;font-weight:600;box-shadow:0 3px 10px #bd191d19}" +
      ".si-root :is(.si-btn.primary,.si-btn.active,.dshi_btnPrimary,.dshi_tabOn):not(:disabled):hover{background:#aa1224;color:white}" +
      ".si-layout{display:grid;grid-template-columns:158px minmax(0,1fr);flex:auto;min-height:0;position:relative}" +
      ".si-layout nav{display:flex;flex-direction:column;gap:5px;background:var(--nav);padding:14px 9px;border-right:1px solid var(--line);overflow:auto}" +
      ".si-layout nav small{margin:12px 9px 2px;color:var(--goldtext)}" +
      ".si-layout nav .si-btn,.si-root aside .si-btn{justify-content:flex-start;width:100%;gap:10px}" +
      ".si-layout nav .si-btn.fold{justify-content:center;color:var(--dim)}" +
      ".si-layout nav .si-btn svg,.si-root .si-btn svg{flex:none}" +
      ".si-usage{border-top:1px solid var(--line);padding:14px 5px 0;color:var(--dim);font-size:12px;margin-top:12px}" +
      ".si-layout main{padding:0 18px 18px;overflow:auto;min-height:0;scrollbar-gutter:stable}" +
      ".si-scope{padding:10px 0;border-bottom:1px solid var(--line);color:var(--dim);font-size:13px;margin-bottom:14px}" +
      ".si-scope select{max-width:60%}" +
      ".si-home,.si-directory,.si-persona,.si-paper,.si-settings,.si-legacy{display:flex;flex-direction:column;gap:14px}" +
      ".si-ribbon{background:linear-gradient(104deg,#9a1b2b,#c42126);height:104px;display:flex;flex-direction:column;justify-content:center;padding:0 88px 0 24px;color:#ffeec1;position:relative;clip-path:polygon(0 0,100% 0,calc(100% - 35px) 50%,100% 100%,0 100%);border-radius:11px 0 0 11px;overflow:hidden}" +
      ".si-ribbon strong{font:700 32px/1.25 Georgia,serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".si-ribbon i{position:absolute;right:0;top:0;bottom:0;width:78px;background:linear-gradient(95deg,#ffc02d,#fff2b2);clip-path:polygon(35px 0,40px 0,5px 50%,40px 100%,35px 100%,0 50%)}" +
      ".si-ribbon i+i{right:-18px}" +
      ".si-ribbon i+i+i{right:-37px}" +
      ".si-paper,.si-reader,.si-root .dshi_card{background:var(--paper);border:1px solid var(--line);border-radius:var(--r);padding:16px 18px;overflow-wrap:anywhere}" +
      ".si-gauges,.si-shortcuts,.si-compare,.si-features{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}" +
      ".si-gauge+.si-gauge{border-left:1px solid var(--line);padding-left:18px}" +
      ".si-meter{height:9px;border-radius:6px;position:relative;margin:10px 0;background:var(--line)}" +
      ".si-meter i{display:block;height:100%;background:linear-gradient(105deg,#cc1433,#ffba19);border-radius:inherit}" +
      ".si-meter em{position:absolute;top:-2px;bottom:-2px;border-left:2px solid var(--dim)}" +
      ".si-usage .si-meter{height:5px}" +
      ".si-root .si-good,.si-root .si-info{background:color-mix(in srgb,var(--good) 10%,var(--paper));color:var(--good);border-radius:7px;padding:3px 8px}" +
      ".si-root .si-warn,.si-feature.on{background:var(--gold);color:var(--goldtext);border-radius:7px;padding:4px 9px}" +
      ".si-root div:is(.si-info,.si-warn){padding:9px 12px;overflow-wrap:anywhere}" +
      ".si-features{grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}" +
      ".si-root .si-feature{padding:10px 12px;border-radius:7px}" +
      ".si-feature:not(.on){background:color-mix(in srgb,var(--dim) 10%,var(--paper));color:var(--dim)}" +
      ".si-feature small{color:inherit}" +
      ".si-root .si-shortcuts .si-jump,.si-topic-jump{min-width:0;gap:12px;padding:14px 16px;border-radius:var(--r);text-align:left;justify-content:flex-start}" +
      ".si-topic-jump{display:flex;align-items:center;background:var(--paper);border:1px solid var(--line);position:relative}" +
      ".si-root .si-topic-jump .si-btn.jump-main{background:transparent;border:0;padding:0;gap:12px;text-align:left;min-width:0;justify-content:flex-start;flex:1}" +
      ".si-topic-jump .jump-main::after{content:\"\";position:absolute;inset:0;border-radius:var(--r)}" +
      ".si-topic-jump:has(.jump-main:hover){background:var(--hover)}" +
      ".si-shortcuts .si-caption{flex:1;min-width:0}" +
      ".si-shortcuts .si-caption>*{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".si-shortcuts .si-caption small{margin-top:3px}" +
      ".si-shortcuts svg{flex:none}" +
      ".si-shortcuts .si-jump>svg:first-child,.si-shortcuts .jump-main>svg{width:21px;height:21px;stroke-width:1.7}" +
      ".si-shortcuts .si-jump>svg:first-child{color:#c37908;fill:#ffdc62}" +
      ".si-shortcuts .jump-main>svg{color:var(--accent);fill:#ffab96}" +
      ".si-root[data-theme=\"dark\"] .si-shortcuts .si-jump>svg:first-child{color:#ffc451;fill:#995414}" +
      ".si-root[data-theme=\"dark\"] .si-shortcuts .jump-main>svg{fill:#923629}" +
      ".si-shortcuts .si-mini{color:color-mix(in srgb,var(--dim) 70%,var(--line))}" +
      ".si-shortcuts .si-arrow{font-size:21px;color:var(--dim);line-height:1}" +
      ".si-root .si-topic-jump .si-btn.suggest{position:relative;border-color:transparent;background:var(--gold);color:var(--goldtext);font-size:12px;padding:5px 8px;gap:5px}" +
      ".si-root .si-topic-jump .si-btn.suggest:hover{border-color:currentColor}" +
      "@container shiori (max-width:410px){.si-root .si-shortcuts .si-jump,.si-topic-jump{gap:7px;padding:12px}.si-shortcuts .si-mini{width:54px}.si-shortcuts .suggest svg{display:none}}" +
      ".si-filters input{flex:1;min-width:125px}" +
      ".si-filters select{max-width:180px}" +
      ".si-columns{display:grid;grid-template-columns:minmax(108px,14%) minmax(225px,35%) minmax(0,1fr);gap:14px;min-height:370px;height:clamp(390px,calc(100dvh - 285px),940px)}" +
      ".si-columns:not(.reading){grid-template-columns:minmax(145px,18%) minmax(0,1fr)}" +
      ".si-columns aside,.si-rows,.si-body,.si-scroll,.si-log,.si-reader,.si-compare pre{overflow:auto;scrollbar-width:thin;scrollbar-color:var(--dim) transparent;overscroll-behavior:contain}" +
      ".si-columns aside{border-right:1px solid var(--line);padding-right:9px}" +
      ".si-columns aside .si-btn{padding:9px;font-size:13px}" +
      ".si-columns aside span,.si-entry>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".si-list,.si-reader{display:flex;flex-direction:column;gap:10px;min-height:0}" +
      ".si-row{display:flex;align-items:center;gap:6px;border-bottom:1px solid var(--line);padding:7px 6px;min-height:59px}" +
      ".si-root .si-columns .chosen{background:var(--pick);box-shadow:inset 3px 0 var(--accent)}" +
      ".si-entry{display:flex;align-items:flex-start;flex-direction:column;flex:1;text-align:left;background:transparent;color:inherit;border:none;font:inherit;gap:2px}" +
      ".si-entry>*{display:block;width:100%}" +
      ".si-entry strong{font-size:15px}" +
      ".si-root .si-tags{color:var(--accent);font-size:11px}" +
      ".si-reader{height:100%;gap:12px}" +
      ".si-reader>*{flex:none}" +
      ".si-reader .si-summary{padding-bottom:11px;border-bottom:1px solid var(--line);color:var(--dim)}" +
      ".si-root pre{white-space:pre-wrap;font:inherit;line-height:1.9;overflow-wrap:anywhere}" +
      ".si-root .si-body{flex:1;min-height:150px;font-size:15px;padding-right:8px}" +
      ".si-root .si-columns.expanded{display:block}" +
      ".si-columns.expanded>*:not(article){display:none}" +
      ".si-columns.expanded article{max-width:900px;margin:auto}" +
      ".si-reader details[open]{width:100%}" +
      ".si-settings{gap:7px;padding-top:8px}" +
      ".si-root .si-dialog{inset:0;margin:auto;border:1px solid var(--line);background:var(--paper);color:var(--text);width:min(760px,94vw);border-radius:14px;max-height:88dvh;overflow:auto;box-shadow:0 18px 72px #27131a35;padding:22px;overflow-wrap:anywhere}" +
      ".si-dialog[open],.si-dialog label:not(.si-check){display:flex;flex-direction:column;gap:13px}" +
      ".si-dialog[open]>*{flex:none}" +
      ".si-dialog::backdrop{background:#190f186b}" +
      ".si-dialog label:not(.si-check){gap:5px}" +
      ".si-scroll,.si-compare pre{max-height:28dvh;border:1px solid var(--line);border-radius:8px;padding:10px;background:var(--bg)}" +
      ".si-scroll>div,.si-check,.si-log{padding:7px 0;border-bottom:1px solid var(--line)}" +
      ".si-compare pre{font-size:13px;max-height:34dvh}" +
      ".si-log{overflow-wrap:anywhere}" +
      ".si-idea{gap:10px}" +
      ".si-idea .si-caption{display:grid;gap:3px;min-width:0;flex:1 1 240px}" +
      ".si-idea .si-log{padding:10px 0}" +
      ".si-idea .si-log:first-child{border-top:1px solid var(--line)}" +
      ".si-idea .si-reason{font-size:13px;color:var(--dim);line-height:1.7}" +
      ".si-compare>div:only-child{grid-column:1/-1}" +
      ".si-compare pre{white-space:pre-wrap}" +
      ".si-log .si-btn{margin-left:auto}" +
      ".si-empty{text-align:center;padding:36px 10px;display:grid;justify-items:center;gap:12px;color:var(--dim)}" +
      ".si-legacy,.si-persona{margin:12px 0}" +
      ".si-persona .dshi_personaDefault{display:flex;flex-wrap:wrap;gap:8px}" +
      ".si-stack,.si-decks{display:flex;flex-direction:column;gap:14px;min-width:0;overflow-wrap:anywhere}" +
      ".si-decks{display:grid;grid-template-columns:minmax(172px,20%) minmax(0,1fr);align-items:start}" +
      ".si-library{gap:6px;max-height:73dvh;overflow:auto}" +
      ".si-library h3{margin-bottom:8px}" +
      ".si-root .si-btn.deck,.si-root .si-btn.result{justify-content:flex-start;text-align:left;white-space:normal;overflow-wrap:anywhere}" +
      ".si-root .si-btn.deck{padding:10px 8px;border-color:transparent}" +
      ".si-root .si-btn.deck[aria-pressed=true]{background:var(--pick);color:var(--accent);font-weight:600}" +
      ".si-root .si-btn.deck small{display:block;font-weight:400;margin-top:2px}" +
      ".si-initial{flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;color:#8d1722;background:linear-gradient(140deg,#ffdf89,#ffae62);font:700 18px Georgia,serif}" +
      ".si-root .si-editor{width:100%;min-height:clamp(240px,41dvh,580px);font-size:15px;padding:12px 16px;overflow:auto;scrollbar-gutter:stable}" +
      ".si-root .si-btn.find{color:var(--dim);background:var(--bg);font-size:13px;padding:6px 12px;gap:12px}" +
      ".si-btn.find small{padding:0 4px;border:1px solid var(--line);border-radius:4px}" +
      ".si-root .si-btn.result{display:grid;grid-template-columns:auto 1fr;padding:12px}" +
      ".si-root .si-btn.result span{grid-column:1/-1;color:var(--dim);font-size:13px;white-space:normal;overflow-wrap:anywhere}" +
      ".si-root button.si-feature{font:inherit;border:none;text-align:left}" +
      ".si-root button.si-feature:hover{box-shadow:inset 0 0 0 1px var(--accent)}" +
      ".si-root .dshi_settingsSeg{display:flex;flex-wrap:wrap;gap:5px;max-width:100%;background:var(--paper);padding:6px;border:1px solid var(--line)}" +
      ".si-root .dshi_settingsSeg .dshi_tab:not(.dshi_tabOn){color:var(--dim);background:transparent;border-color:transparent}" +
      ".si-root .dshi_edge{stroke:var(--accent);stroke-width:1.8}" +
      ".si-root .dshi_nodeLabel{fill:var(--text);font-size:12px}" +
      ".si-root .dshi_graphSvg{background:var(--bg);height:clamp(260px,50dvh,560px)}" +
      ".si-root .dshi_card,.si-root .dshi_row,.si-root .dshi_itemHead{min-width:0;overflow-wrap:anywhere}" +
      ".si-root .si-stack .dshi_itemHead{flex-wrap:wrap}" +
      ".si-root .si-session .si-btn{height:38px}" +
      ".si-persona .si-session{border-top:1px solid var(--line);padding-top:12px}" +
      ".si-root .si-persona .si-session>.dshi_label{flex:1 1 210px}" +
      ".si-root .si-persona .si-session select{width:100%}" +
      "@container shiori (max-width:930px){" +
      ".si-decks{grid-template-columns:1fr}" +
      ".si-library{flex-direction:row;flex-wrap:wrap;align-items:center;max-height:190px}" +
      ".si-library h3,.si-library>small{width:100%;margin:0}" +
      ".si-root .si-btn.deck{padding:4px 8px}" +
      "}" +
      "@container shiori (max-width:530px){" +
      ".si-head .si-btn.find small{display:none}" +
      ".si-root .si-btn.find{gap:5px;padding:6px}" +
      ".si-head .si-btn.brand{font-size:20px}" +
      ".si-root .dshi_row,.si-root .dshi_itemHead{flex-wrap:wrap}" +
      "}" +
      ".si-root .dshi_btn:not(.dshi_btnPrimary,.dshi_btnDanger){background:var(--paper);color:var(--text);border-color:var(--line)}" +
      ".si-root .dshi_btn:not(:disabled):not(.dshi_btnPrimary,.dshi_btnDanger):hover{background:var(--hover);color:var(--accent)}" +
      ".si-root :is(.dshi_btn,.si-btn):disabled{color:var(--dim);background:var(--bg);border-color:var(--line);box-shadow:none;opacity:.82;cursor:not-allowed}" +
      ".si-root .si-btn.deck:focus-visible,.si-root .si-btn.result:focus-visible{outline-offset:-2px}" +
      ".si-session{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}" +
      ".si-session>.dshi_label{min-width:0;max-width:100%}" +
      ".si-root .si-session :is(.dshi_select,.dshi_input,.dshi_btn){box-sizing:border-box;height:38px;max-width:100%;margin:0}" +
      ".si-session>.dshi_btn{display:inline-flex;align-items:center}" +
      ".si-root .si-auto-actions{min-width:0;margin:0;padding:0;border:0}" +
      ".si-legacy [data-role=\"soul-edit-card\"]>.dshi_row:first-child,.si-legacy [data-role=\"soul-edit-persona\"]{display:none}" +
      ".si-legacy .dshi_memEditor{width:100%;min-height:285px}" +
      ".si-root:not(.si-v07) .si-layout.compact{grid-template-columns:62px minmax(0,1fr)}" +
      ".si-root:not(.si-v07) .si-layout.compact nav :is(span,small,.si-usage){display:none}" +
      "@container shiori (max-width:1080px){" +
      ".si-root:not(.si-v07) .si-layout{grid-template-columns:62px minmax(0,1fr)}" +
      ".si-root:not(.si-v07) .si-layout nav :is(span,small,.si-usage,.fold){display:none}" +
      ".si-root:not(.si-v07) .si-columns aside{display:none}" +
      ".si-root:not(.si-v07) .si-columns,.si-root:not(.si-v07) .si-columns:not(.reading){grid-template-columns:minmax(0,1fr)}" +
      ".si-root:not(.si-v07) .si-columns.reading{grid-template-columns:minmax(235px,40%) minmax(0,1fr)}" +
      "}" +
      "@container shiori (max-width:775px){" +
      ".si-root:not(.si-v07) .si-layout,.si-root:not(.si-v07) .si-layout.compact{display:block}" +
      ".si-root:not(.si-v07) .si-btn.mobile{display:flex}" +
      ".si-root:not(.si-v07) .si-layout nav{display:none}" +
      ".si-root:not(.si-v07) .si-layout.opened nav{display:flex;position:absolute;inset:0 auto auto 0;width:190px;max-height:80vh;z-index:6;box-shadow:10px 14px 22px #190d1324}" +
      ".si-root:not(.si-v07) .si-layout.opened nav :is(span,small){display:inline}" +
      ".si-root:not(.si-v07) .si-layout main{padding:0 10px 12px;height:100%;scrollbar-gutter:auto}" +
      ".si-columns.reading{display:block}" +
      ".si-columns.reading .si-list{display:none}" +
      ".si-gauges,.si-compare,.si-shortcuts{grid-template-columns:1fr}" +
      ".si-gauge+.si-gauge{border:none;border-top:1px solid var(--line);padding:10px 0 0}" +
      ".si-features{grid-template-columns:repeat(2,minmax(0,1fr))}" +
      ".si-paper,.si-reader{padding:12px}" +
      ".si-root .si-dialog{padding:14px}" +
      ".si-title .si-btn,.si-filters .si-btn{font-size:12px;padding:6px}" +
      ".si-root .si-title h2{font-size:18px}" +
      ".si-head{padding:5px 9px}" +
      "}" +
      "@container shiori (max-width:450px){" +
      ".si-features{grid-template-columns:1fr}" +
      ".si-filters select{max-width:45%}" +
      ".si-root .si-title{gap:5px}" +
      ".si-root .si-title .si-btn{padding:5px}" +
      ".si-title small{display:none}" +
      "}" +
      "/* ===== Shiori 0.7 面板 v5：作用域 .si-v07（4 组合主题隔离 + v5 布局） ===== */" +
      ".si-v07.si-theme-scope,.si-v07.si-theme-scope[data-theme=\"light\"],.si-root[data-theme=\"light\"],.si-theme-scope[data-theme=\"light\"]{--paper:#fffefe;" +
      "  --bg:#fff9f4;" +
      "  --nav:#fff3e9;" +
      "  --text:#30232a;" +
      "  --dim:#806961;" +
      "  --line:#efdcd0;" +
      "  --hover:#ffecdd;" +
      "  --pick:#ffe6d7;" +
      "  --accent:#c11b28;" +
      "  --good:#08755b;" +
      "  --gold:#fff4d2;" +
      "  --goldtext:#9e4707;" +
      "  --danger-bg:#fdebec;" +
      "  --r:11px;" +
      "  --dsw-alias-state-success-primary:#1a7f37;" +
      "  --dsw-alias-state-error-primary:#d1242f;" +
      "  --dsw-alias-state-business-primary:#3964fe;" +
      "  --dsw-alias-state-warning-primary:#b45309;" +
      "  --v07-warn-bg:#fff7e0;" +
      "  --v07-warn-ink:#7a4a06;" +
      "  --v07-warn-border:#e6c36a;" +
      "  --dsw-alias-bg-layer-1:var(--bg);" +
      "  --dsw-alias-bg-layer-2:var(--paper);" +
      "  --dsw-alias-bg-layer-3:var(--paper);" +
      "  --dsw-alias-label-primary:var(--text);" +
      "  --dsw-alias-label-secondary:var(--dim);" +
      "  --dsw-alias-label-tertiary:var(--dim);" +
      "  --dsw-alias-border-l2:var(--line);" +
      "  color-scheme:light;}" +
      ".si-v07.si-theme-scope[data-theme=\"dark\"],.si-root[data-theme=\"dark\"],.si-theme-scope[data-theme=\"dark\"]{--paper:#2c282b;" +
      "  --bg:#201e22;" +
      "  --nav:#272225;" +
      "  --text:#fff3e7;" +
      "  --dim:#cbb7ae;" +
      "  --line:#524145;" +
      "  --hover:#583938;" +
      "  --pick:#682d2c;" +
      "  --accent:#ff9381;" +
      "  --good:#63d9b5;" +
      "  --gold:#4b341e;" +
      "  --goldtext:#ffcc70;" +
      "  --danger-bg:#472226;" +
      "  --dsw-alias-state-success-primary:#63d9b5;" +
      "  --dsw-alias-state-error-primary:#ff9381;" +
      "  --dsw-alias-state-business-primary:#82aaff;" +
      "  --dsw-alias-state-warning-primary:#ffcc70;" +
      "  --v07-warn-bg:#3c2f17;" +
      "  --v07-warn-ink:#ffd893;" +
      "  --v07-warn-border:#8b6a2e;" +
      "  --dsw-alias-bg-layer-1:var(--bg);" +
      "  --dsw-alias-bg-layer-2:var(--paper);" +
      "  --dsw-alias-bg-layer-3:var(--paper);" +
      "  --dsw-alias-label-primary:var(--text);" +
      "  --dsw-alias-label-secondary:var(--dim);" +
      "  --dsw-alias-label-tertiary:var(--dim);" +
      "  --dsw-alias-border-l2:var(--line);" +
      "  color-scheme:dark;}" +
      ".si-v07 *,.si-v07 *::before,.si-v07 *::after{box-sizing:border-box;min-width:0}" +
      ".si-v07.si-root{flex:1;min-height:0;width:100%;display:flex;flex-direction:column;color:var(--text);background:var(--bg);font:14px/1.55 system-ui,\"Microsoft YaHei\",\"PingFang SC\",sans-serif}" +
      ".si-v07 .si-frame{display:flex;flex-direction:column;min-height:0;flex:1;background:var(--bg);position:relative}" +
      ".si-v07 .si-frame::before{content:\"\";height:3px;flex:none;background:linear-gradient(95deg,#bc1124,#ff3034 47%,#ffcb29)}" +
      ".si-v07 .si-head{flex:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 18px;background:var(--paper);border-bottom:1px solid var(--line);min-height:52px}" +
      ".si-v07 .si-space{flex:1}" +
      ".si-v07 .si-brand{display:inline-flex;align-items:center;gap:7px;border:0;background:transparent;cursor:pointer;padding:0;color:#d21825;font:700 25px Georgia,serif;letter-spacing:-.7px}" +
      ".si-v07 .si-brand-logo{width:34px;height:34px;object-fit:contain;display:block;flex:none}" +
      ".si-v07.si-theme-scope[data-theme=\"dark\"] .si-brand{color:var(--accent)}" +
      ".si-v07 .si-ver{font:600 11px system-ui,sans-serif;letter-spacing:0;padding:1px 7px;border-radius:999px;background:var(--gold);color:var(--goldtext)}" +
      ".si-v07 h2,.si-v07 h3,.si-v07 h4,.si-v07 p,.si-v07 pre{margin:0;color:inherit;line-height:1.5;overflow-wrap:anywhere}" +
      ".si-v07 h2{font-size:21px;font-weight:700}" +
      ".si-v07 h3{font-size:15px;font-weight:650;display:flex;align-items:center;gap:8px}" +
      ".si-v07 h3::before{content:\"\";flex:none;width:4px;height:15px;border-radius:3px;background:linear-gradient(#ce1329,#ffb70e)}" +
      ".si-v07 small{color:var(--dim);font-size:12px}" +
      ".si-v07 button,.si-v07 select,.si-v07 summary,.si-v07 input[type=\"checkbox\"]{cursor:pointer}" +
      ".si-v07 button:disabled{cursor:not-allowed;opacity:.5}" +
      ".si-v07 :focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
      ".si-v07.si-theme-scope input:not([type=\"checkbox\"]):not([type=\"range\"]),.si-v07.si-theme-scope select,.si-v07.si-theme-scope option,.si-v07.si-theme-scope textarea,.si-v07.si-theme-scope .si-btn{background:var(--paper);color:var(--text);border:1px solid var(--line);" +
      "  border-radius:8px;font:inherit;padding:6px 10px;max-width:100%;color-scheme:inherit;}" +
      ".si-v07.si-theme-scope option{border:0;padding:4px 8px}" +
      ".si-v07 input[type=\"checkbox\"]{width:16px;height:16px;accent-color:#cf182a;flex:none}" +
      ".si-v07 input[type=\"range\"]{accent-color:#cf182a}" +
      ".si-v07 textarea{resize:vertical;line-height:1.8;width:100%}" +
      ".si-v07 .si-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;transition:background .12s,color .12s,border-color .12s;font-size:13px}" +
      ".si-v07 .si-btn:not(:disabled):hover{background:var(--hover);color:var(--accent)}" +
      ".si-v07 .si-btn.primary,.si-v07 .si-nav-btn.active,.si-v07 .si-chip.on,.si-v07 .si-seg-btn.on{background:linear-gradient(113deg,#bc1127,#df2423 68%,#ee421f);" +
      "  color:#fff;border-color:transparent;font-weight:600;box-shadow:0 3px 10px rgba(189,25,29,.18);}" +
      ".si-v07 .si-btn.primary:not(:disabled):hover,.si-v07 .si-nav-btn.active:hover,.si-v07 .si-chip.on:hover,.si-v07 .si-seg-btn.on:hover{background:#aa1224;color:#fff}" +
      ".si-v07 .si-btn.ghost{background:transparent;border-color:transparent}" +
      ".si-v07 .si-btn.link{background:transparent;border-color:transparent;padding:4px 6px;color:var(--accent);font-size:13px}" +
      ".si-v07 .si-btn.danger{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 45%,var(--line))}" +
      ".si-v07 .si-btn.danger:not(:disabled):hover{background:var(--danger-bg);color:var(--accent)}" +
      ".si-v07 .si-btn.sm{padding:4px 9px;font-size:12px}" +
      ".si-v07 .si-btn.find{color:var(--dim);background:var(--bg);font-size:13px;padding:5px 12px;gap:12px}" +
      ".si-v07 .si-btn.find kbd{font:inherit;font-size:11px;padding:0 5px;border:1px solid var(--line);border-radius:4px;background:var(--paper)}" +
      ".si-v07 .si-btn.icon{padding:6px 8px;background:transparent;border-color:transparent}" +
      ".si-v07 .si-layout{display:grid;grid-template-columns:172px minmax(0,1fr);flex:1;min-height:0;position:relative}" +
      ".si-v07 .si-layout.compact{grid-template-columns:60px minmax(0,1fr)}" +
      ".si-v07 .si-layout nav{display:flex;flex-direction:column;gap:4px;background:var(--nav);padding:12px 9px;border-right:1px solid var(--line);overflow:auto}" +
      ".si-v07 .si-layout nav small{margin:12px 9px 2px;color:var(--goldtext);font-weight:600;font-size:11px}" +
      ".si-v07 .si-nav-btn{display:flex;align-items:center;gap:9px;width:100%;padding:7px 10px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--text);font:inherit;font-size:13px;text-align:left}" +
      ".si-v07 .si-nav-btn:hover{background:var(--hover);color:var(--accent)}" +
      ".si-v07 .si-nav-btn svg{flex:none;width:16px;height:16px}" +
      ".si-v07 .si-nav-btn .nav-label{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".si-v07 .si-nav-badge{font-size:11px;font-weight:700;padding:0 6px;border-radius:999px;background:var(--accent);color:#fff;line-height:18px}" +
      ".si-v07 .si-nav-btn.active .si-nav-badge{background:#fff;color:#bc1127}" +
      ".si-v07 .si-layout.compact nav :is(.nav-label,small,.si-usage,.si-nav-badge){display:none}" +
      ".si-v07 .si-layout.compact .si-nav-btn{justify-content:center;padding:8px 0}" +
      ".si-v07 .si-usage{border-top:1px solid var(--line);padding:12px 6px 0;color:var(--dim);font-size:12px;margin-top:auto}" +
      ".si-v07 .si-fold-btn{margin-top:8px;width:100%;padding:6px;border:0;background:transparent;color:var(--dim);border-radius:8px;display:flex;justify-content:center}" +
      ".si-v07 .si-fold-btn:hover{background:var(--hover);color:var(--accent)}" +
      ".si-v07 main{padding:0 22px 28px;overflow:auto;min-height:0;scrollbar-gutter:stable}" +
      ".si-v07 .si-scope{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 0;border-bottom:1px solid var(--line);color:var(--dim);font-size:13px;margin-bottom:16px}" +
      ".si-v07 .si-scope select{padding:4px 9px;font-size:13px}" +
      ".si-v07 .si-stack{display:flex;flex-direction:column;gap:14px}" +
      ".si-v07 .si-row{display:flex;align-items:center;gap:9px;flex-wrap:wrap}" +
      ".si-v07 .si-between{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}" +
      ".si-v07 .si-paper{background:var(--paper);border:1px solid var(--line);border-radius:var(--r);padding:16px 18px;display:flex;flex-direction:column;gap:12px}" +
      ".si-v07 .si-ribbon{background:linear-gradient(104deg,#9a1b2b,#c42126);height:104px;" +
      "  display:flex;flex-direction:column;justify-content:center;padding:0 88px 0 24px;" +
      "  color:#ffeec1;position:relative;clip-path:polygon(0 0,100% 0,calc(100% - 35px) 50%,100% 100%,0 100%);" +
      "  border-radius:11px 0 0 11px;overflow:hidden;}" +
      ".si-v07 .si-ribbon strong{font:700 32px/1.25 Georgia,serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".si-v07 .si-ribbon i{position:absolute;right:0;top:0;bottom:0;width:78px;background:linear-gradient(95deg,#ffc02d,#fff2b2);clip-path:polygon(35px 0,40px 0,5px 50%,40px 100%,35px 100%,0 50%)}" +
      ".si-v07 .si-ribbon i+i{right:-18px}" +
      ".si-v07 .si-ribbon i+i+i{right:-37px}" +
      ".si-v07 .si-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:7px;font-size:12px;font-weight:500}" +
      ".si-v07 .si-pill.good{background:color-mix(in srgb,var(--good) 11%,var(--paper));color:var(--good)}" +
      ".si-v07 .si-pill.gold{background:var(--gold);color:var(--goldtext)}" +
      ".si-v07 .si-pill.danger{background:var(--danger-bg);color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 35%,transparent)}" +
      ".si-v07 .si-pill.dim{background:color-mix(in srgb,var(--dim) 11%,var(--paper));color:var(--dim)}" +
      ".si-v07 .si-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 14px;border-radius:9px;font-size:13px}" +
      ".si-v07 .si-banner.warn{background:var(--gold);color:var(--goldtext);border:1px solid color-mix(in srgb,var(--goldtext) 28%,transparent)}" +
      ".si-v07 .si-banner.danger{background:var(--danger-bg);color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 38%,transparent)}" +
      ".si-v07 .si-banner.good{background:color-mix(in srgb,var(--good) 10%,var(--paper));color:var(--good);border:1px solid color-mix(in srgb,var(--good) 28%,transparent)}" +
      ".si-v07 .si-gauges{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}" +
      ".si-v07 .si-gauge+.si-gauge{border-left:1px solid var(--line);padding-left:16px}" +
      ".si-v07 .si-meter{height:9px;border-radius:6px;position:relative;margin:10px 0;background:var(--line)}" +
      ".si-v07 .si-meter i{display:block;height:100%;background:linear-gradient(105deg,#cc1433,#ffba19);border-radius:inherit}" +
      ".si-v07 .si-meter em{position:absolute;top:-2px;bottom:-2px;border-left:2px solid var(--dim)}" +
      ".si-v07 .si-usage .si-meter{height:5px;margin:6px 0}" +
      ".si-v07 .si-features{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}" +
      ".si-v07 .si-feature{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-radius:8px;border:0;font:inherit;text-align:left;cursor:pointer}" +
      ".si-v07 .si-feature.on{background:var(--gold);color:var(--goldtext)}" +
      ".si-v07 .si-feature:not(.on){background:color-mix(in srgb,var(--dim) 10%,var(--paper));color:var(--dim)}" +
      ".si-v07 .si-feature:hover{box-shadow:inset 0 0 0 1px var(--accent)}" +
      ".si-v07 .si-feature .ft-l{display:inline-flex;align-items:center;gap:7px}" +
      ".si-v07 .si-feature svg{width:15px;height:15px;flex:none}" +
      ".si-v07 .si-shortcuts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}" +
      ".si-v07 .si-jump{display:flex;align-items:center;gap:12px;padding:14px 16px;border-radius:var(--r);border:1px solid var(--line);background:var(--paper);color:var(--text);text-align:left;font:inherit;cursor:pointer}" +
      ".si-v07 .si-jump:hover{background:var(--hover)}" +
      ".si-v07 .si-jump .cap{flex:1;min-width:0}" +
      ".si-v07 .si-jump .cap strong{display:block;font-size:15px}" +
      ".si-v07 .si-jump .cap small{display:block;margin-top:2px}" +
      ".si-v07 .si-decks{display:grid;grid-template-columns:208px minmax(0,1fr);gap:14px;align-items:start}" +
      ".si-v07 .si-deck-scroll{max-height:calc(100vh - 240px);overflow:auto;display:flex;flex-direction:column;gap:4px;padding-right:2px}" +
      ".si-v07 .si-deck-btn{display:flex;align-items:center;gap:10px;width:100%;padding:10px 9px;border-radius:9px;border:1px solid transparent;background:transparent;color:var(--text);text-align:left;font:inherit;flex:none}" +
      ".si-v07 .si-deck-btn:hover{background:var(--hover)}" +
      ".si-v07 .si-deck-btn.selected{background:var(--pick);color:var(--accent);font-weight:600}" +
      ".si-v07 .si-initial{flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;color:#8d1722;background:linear-gradient(140deg,#ffdf89,#ffae62);font:700 17px Georgia,serif}" +
      ".si-v07 .si-editor-persona{min-height:clamp(340px,calc(100vh - 435px),660px);line-height:1.85;font-size:14px}" +
      ".si-v07 .si-editor-core{min-height:clamp(420px,calc(100vh - 355px),740px);line-height:1.85;font-size:14px}" +
      ".si-v07 .si-columns{display:grid;grid-template-columns:152px 275px minmax(0,1fr);gap:14px;min-height:480px;height:calc(100vh - 245px)}" +
      ".si-v07 .si-columns.expanded{grid-template-columns:1fr}" +
      ".si-v07 .si-columns.expanded .col-groups,.si-v07 .si-columns.expanded .col-list{display:none}" +
      ".si-v07 .col-groups,.si-v07 .col-list{overflow:auto;min-height:0;border-right:1px solid var(--line);padding-right:10px;display:flex;flex-direction:column;gap:4px}" +
      ".si-v07 .col-reader{overflow:hidden;min-height:0;display:flex;flex-direction:column}" +
      ".si-v07 .topic-reader-body{flex:1;min-height:0;overflow:auto;white-space:pre-wrap;line-height:1.85;padding:12px 6px 12px 0;border-top:1px solid var(--line);font-size:14px}" +
      ".si-v07 .topic-reader-foot{flex:none;border-top:1px solid var(--line);padding-top:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}" +
      ".si-v07 .si-grp-btn{display:flex;align-items:center;justify-content:space-between;width:100%;" +
      "  padding:8px 10px;border-radius:8px;border:0;background:transparent;color:var(--text);" +
      "  font:inherit;font-size:13px;text-align:left;flex:none;}" +
      ".si-v07 .si-grp-btn:hover{background:var(--hover);color:var(--accent)}" +
      ".si-v07 .si-grp-btn.on{background:var(--pick);color:var(--accent);font-weight:650;box-shadow:inset 3px 0 var(--accent)}" +
      ".si-v07 .si-topic-item{width:100%;text-align:left;padding:9px 10px;border-radius:8px;flex:none;" +
      "  border:0;border-bottom:1px solid var(--line);background:transparent;color:var(--text);" +
      "  display:flex;flex-direction:column;gap:3px;font:inherit;}" +
      ".si-v07 .si-topic-item:hover{background:var(--hover)}" +
      ".si-v07 .si-topic-item.chosen{background:var(--pick);box-shadow:inset 3px 0 var(--accent)}" +
      ".si-v07 .conflict-shell{display:grid;grid-template-columns:225px minmax(0,1fr);gap:14px;align-items:start}" +
      ".si-v07 .conflict-queue-top{display:none}" +
      ".si-v07 .conflict-workspace{container-type:inline-size;min-width:0}" +
      ".si-v07 .diff-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}" +
      ".si-v07 .diff-col{border:1px solid var(--line);border-radius:9px;background:var(--bg);display:flex;flex-direction:column;overflow:hidden;min-width:0}" +
      ".si-v07 .diff-col.preview-col{border-color:color-mix(in srgb,var(--good) 55%,var(--line));background:color-mix(in srgb,var(--good) 4%,var(--paper))}" +
      ".si-v07 .diff-col.editing-col{border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 18%,transparent);background:var(--paper)}" +
      ".si-v07 .diff-head{padding:8px 10px;background:var(--nav);border-bottom:1px solid var(--line);font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}" +
      ".si-v07 .diff-col.preview-col .diff-head{background:color-mix(in srgb,var(--good) 12%,var(--paper));color:var(--good)}" +
      ".si-v07 .diff-col.editing-col .diff-head{background:color-mix(in srgb,var(--accent) 12%,var(--paper));color:var(--accent)}" +
      ".si-v07 .diff-body{padding:12px;font-size:13.5px;line-height:1.8;white-space:pre-wrap;overflow:auto;height:clamp(280px,calc(100vh - 470px),440px)}" +
      ".si-v07 .diff-textarea{border:0 !important;border-radius:0 !important;background:transparent !important;" +
      "  padding:12px !important;font-size:13.5px;line-height:1.8;height:clamp(250px,calc(100vh - 510px),400px);resize:none;outline:none;overflow:auto;}" +
      ".si-v07 .conflict-actions{padding-top:10px;border-top:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}" +
      "@media (max-width:1340px){.si-v07 .conflict-shell{grid-template-columns:1fr}" +
      ".si-v07 .conflict-queue-side{display:none}" +
      ".si-v07 .conflict-queue-top{display:flex;flex-direction:row;align-items:center;justify-content:space-between;" +
      "    gap:10px;flex-wrap:wrap;padding:10px 14px;}" +
      "}" +
      "@container (max-width:960px){.si-v07 .diff-grid{grid-template-columns:repeat(2,minmax(0,1fr))}" +
      ".si-v07 .diff-col.diff-result{grid-column:1 / -1}" +
      ".si-v07 .diff-body{height:245px}" +
      ".si-v07 .diff-col.diff-result .diff-body{height:240px}" +
      ".si-v07 .diff-col.diff-result .diff-textarea{height:230px}" +
      "}" +
      "@container (max-width:620px){.si-v07 .diff-grid{grid-template-columns:1fr}" +
      ".si-v07 .diff-col.diff-result{grid-column:auto}" +
      "}" +
      ".si-v07 .hl-conflict{background:color-mix(in srgb,var(--accent) 16%,transparent);border-left:3px solid var(--accent);padding:2px 6px;border-radius:4px;display:block;margin:3px 0}" +
      ".si-v07 .hl-ok{background:color-mix(in srgb,var(--good) 14%,transparent);border-left:3px solid var(--good);padding:2px 6px;border-radius:4px;display:block;margin:3px 0}" +
      ".si-v07 .si-pager{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:10px;border-top:1px solid var(--line)}" +
      ".si-v07 .si-pager-btns{display:flex;align-items:center;gap:5px;flex-wrap:wrap}" +
      ".si-v07 .si-table-wrap{width:100%;overflow-x:auto}" +
      ".si-v07 .spark-edge-list{max-height:165px;overflow:auto;display:flex;flex-direction:column;gap:6px;padding-right:4px}" +
      ".si-v07 .acc-item{border-top:1px solid var(--line);padding:10px 0;display:flex;flex-direction:column;gap:8px}" +
      ".si-v07 .acc-head{display:flex;align-items:center;gap:10px;cursor:pointer;" +
      "  padding:6px 8px;border-radius:8px;transition:background .12s;}" +
      ".si-v07 .acc-head:hover{background:var(--hover)}" +
      ".si-v07 .acc-box{width:17px;height:17px;border-radius:4px;flex:none;" +
      "  border:1.5px solid var(--line);background:var(--paper);" +
      "  display:inline-flex;align-items:center;justify-content:center;" +
      "  transition:all .12s;}" +
      ".si-v07 .acc-box.checked{background:#cf182a;border-color:#cf182a;color:#fff}" +
      ".si-v07 .acc-body{margin-left:28px;padding:12px 14px;border-radius:9px;" +
      "  border:1px solid var(--line);background:var(--bg);" +
      "  white-space:pre-wrap;line-height:1.85;font-size:14px;max-height:420px;overflow:auto;}" +
      ".si-v07 .link-pick-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;" +
      "  padding:9px 12px;border-radius:9px;" +
      "  background:var(--gold);color:var(--goldtext);" +
      "  border:1px solid color-mix(in srgb,var(--goldtext) 32%,transparent);" +
      "  font-size:13px;}" +
      ".si-v07 .si-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap}" +
      ".si-v07 .si-chip{border:1px solid var(--line);background:var(--paper);color:var(--text);border-radius:8px;padding:5px 11px;font:inherit;font-size:13px;cursor:pointer}" +
      ".si-v07 .si-chip:hover{background:var(--hover);color:var(--accent)}" +
      ".si-v07 .si-log-row{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--line)}" +
      ".si-v07 .si-settings-seg{display:flex;gap:5px;flex-wrap:wrap;background:var(--paper);border:1px solid var(--line);border-radius:10px;padding:6px}" +
      ".si-v07 .si-seg-btn{border:1px solid transparent;background:transparent;color:var(--dim);border-radius:7px;padding:5px 12px;font:inherit;font-size:13px;cursor:pointer}" +
      ".si-v07 .si-seg-btn:hover{background:var(--hover);color:var(--accent)}" +
      ".si-v07 .si-settings-head{padding:9px 14px;border-radius:10px;border:1px solid rgba(245,184,61,.26);" +
      "  background:linear-gradient(110deg,rgba(229,72,77,.14),rgba(217,154,31,.14) 58%,transparent);" +
      "  font-size:14px;font-weight:650;}" +
      ".si-v07 .tool-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}" +
      ".si-v07 .tool-card{border:1px solid var(--line);border-radius:10px;background:var(--paper);padding:14px;text-align:left;font:inherit;display:flex;flex-direction:column;gap:8px}" +
      ".si-v07 .tool-card:hover{border-color:color-mix(in srgb,var(--accent) 55%,var(--line))}" +
      ".si-v07 .tool-card.on{border-color:var(--accent);box-shadow:0 0 0 1px color-mix(in srgb,var(--accent) 40%,transparent)}" +
      ".si-v07 .tool-bar{height:6px;border-radius:4px;background:var(--line);overflow:hidden}" +
      ".si-v07 .tool-bar i{display:block;height:100%;background:linear-gradient(95deg,#cc1433,#f5b83d);border-radius:inherit}" +
      ".si-v07 .danger-zone{border:1px solid color-mix(in srgb,var(--accent) 50%,var(--line));border-radius:10px;padding:14px 16px;background:linear-gradient(150deg,rgba(232,90,90,.09),transparent 70%);display:flex;flex-direction:column;gap:10px}" +
      ".si-v07 .graph-box{border:1px solid var(--line);border-radius:10px;background:var(--bg);position:relative;overflow:hidden;height:420px}" +
      ".si-v07 .graph-box svg{width:100%;height:100%;display:block}" +
      ".si-v07 .g-node{cursor:pointer}" +
      ".si-v07 .g-node circle{transition:stroke-width .12s}" +
      ".si-v07 .g-node:hover circle{stroke-width:3.5}" +
      ".si-v07 .si-table{width:100%;border-collapse:collapse;font-size:13px}" +
      ".si-v07 .si-table th,.si-v07 .si-table td{padding:9px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle}" +
      ".si-v07 .si-table th{color:var(--dim);font-size:12px;font-weight:600;background:color-mix(in srgb,var(--nav) 60%,var(--paper))}" +
      ".si-v07 .health-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}" +
      ".si-v07 .health-tile{border:1px solid var(--line);border-radius:10px;padding:12px 14px;background:var(--bg);display:flex;flex-direction:column;gap:4px}" +
      ".si-v07 .health-tile .big{font-size:22px;font-weight:700;line-height:1.2}" +
      ".si-v07 dialog.si-dialog{inset:0;margin:auto;border:1px solid var(--line);background:var(--paper);color:var(--text);" +
      "  width:min(660px,92vw);border-radius:14px;max-height:86vh;overflow:auto;" +
      "  box-shadow:0 20px 68px rgba(39,19,26,.34);padding:22px;}" +
      ".si-v07 dialog.si-dialog::backdrop{background:rgba(25,15,24,.48);backdrop-filter:blur(2px)}" +
      ".si-v07 .toasts{position:fixed;right:18px;bottom:18px;z-index:1000;display:flex;flex-direction:column;gap:8px;max-width:360px}" +
      ".si-v07 .toast{padding:9px 13px;border-radius:9px;color:#fff;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.22)}" +
      ".si-v07 .toast.ok{background:#08755b}" +
      ".si-v07 .toast.warn{background:#b45309}" +
      ".si-v07 .toast.err{background:#c11b28}" +
      "@media (max-width:960px){.si-v07 .si-gauges,.si-v07 .si-shortcuts,.si-v07 .si-decks,.si-v07 .tool-cards,.si-v07 .health-grid{grid-template-columns:1fr}" +
      ".si-v07 .si-gauge+.si-gauge{border-left:0;border-top:1px solid var(--line);padding-left:0;padding-top:12px}" +
      ".si-v07 .si-features{grid-template-columns:repeat(2,minmax(0,1fr))}" +
      ".si-v07 .si-columns{grid-template-columns:1fr;height:auto}" +
      "}" +
      "" +
      "/* 弹窗遮罩（div role=dialog；独立主题作用域同步 data-theme） */" +
      ".si-v07 .si-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(25,15,24,.48)}" +
      ".si-v07 .si-overlay .si-dialog{width:min(660px,92vw);max-height:86vh;overflow:auto;border:1px solid var(--line);background:var(--paper);color:var(--text);border-radius:14px;box-shadow:0 20px 68px rgba(39,19,26,.34);padding:22px;display:flex;flex-direction:column;gap:14px}" +
      ".si-v07 .si-toasts{position:fixed;right:18px;bottom:18px;z-index:1100;display:flex;flex-direction:column;gap:8px;max-width:360px}" +
      ".si-v07 .si-toast{padding:9px 13px;border-radius:9px;color:#fff;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.22);background:#08755b}" +
      ".si-v07 .si-toast.warn{background:#b45309}" +
      ".si-v07 .si-toast.err{background:#c11b28}" +
      ".si-v07 .si-v07-banner{background:var(--v07-warn-bg);color:var(--v07-warn-ink);border:1px solid var(--v07-warn-border);border-radius:8px;padding:7px 10px;font-size:12px;margin-bottom:8px}";
    function ensureStyle() {
      try {
        if (document.getElementById("dsh-shiori-style")) return;
        var tag = document.createElement("style");
        tag.id = "dsh-shiori-style";
        tag.textContent = CSS;
        document.head.appendChild(tag);
      } catch (error) { /* 非 DOM 环境忽略 */ }
    }

    // ── U8 toast / 需重启横幅（纯 DOM，独立于 React 树） ─────────────────────
    // 三态语义：success 成功（约 3s 自动消失）/ error 失败（约 6s 或手动关闭）/
    // restart 需重启（约 6s 或手动关闭）。右下角浮层可叠多条；需重启另有页内横幅
    // （顶部强提示，手动关闭）。宿主面板滚动容器之外挂 body，不受 .dshi_root 影响。
    // 非 DOM 环境（测试/SSR）整体静默 no-op，绝不抛错。卸载时 disposeToastUi()
    // 统一清理全部定时器并摘除节点（不许泄漏），由 apply(ctx) 的 disposer 调用。
    var TOAST_TTL = { success: 3000, error: 6000, restart: 6000, warn: 6000 };
    var TOAST_KIND_CLASS = { success: "dshi_toastSuccess", error: "dshi_toastError", restart: "dshi_toastRestart", warn: "dshi_toastRestart" };
    var RESTART_HINT = "保存成功；新预算将在下次插件重载或宿主重启后生效。";
    var toastUi = null; // { host, banner, bannerText, entries: [{ el, timer }] }

    function toastDocument() {
      return typeof document === "undefined" ? null : document;
    }

    function ensureToastUi() {
      var doc = toastDocument();
      if (!doc || typeof doc.createElement !== "function" || !doc.body) return null;
      if (toastUi) return toastUi;
      var host = doc.createElement("div");
      host.className = "dshi_toasts";
      doc.body.appendChild(host);
      toastUi = { host: host, banner: null, bannerText: null, bannerTimer: null, entries: [] };
      return toastUi;
    }

    function removeToastEntry(ui, entry) {
      var index = ui.entries.indexOf(entry);
      if (index >= 0) ui.entries.splice(index, 1);
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (entry.el && entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
    }

    // 可复用调用入口：shioriToast(kind, text)，kind = "success" | "error" | "restart"。
    function shioriToast(kind, text) {
      var ui = ensureToastUi();
      if (!ui) return null;
      var doc = toastDocument();
      var normalizedKind = TOAST_KIND_CLASS[kind] ? kind : "error";
      var el = doc.createElement("div");
      el.className = "dshi_toast " + TOAST_KIND_CLASS[normalizedKind];
      el.setAttribute("data-kind", normalizedKind);
      var textEl = doc.createElement("span");
      textEl.className = "dshi_toastText";
      textEl.textContent = String(text === undefined || text === null ? "" : text);
      var close = doc.createElement("button");
      close.className = "dshi_toastClose";
      close.type = "button";
      close.setAttribute("aria-label", "关闭提示");
      close.textContent = "×";
      el.appendChild(textEl);
      el.appendChild(close);
      ui.host.appendChild(el);
      var entry = { el: el, timer: null };
      entry.timer = setTimeout(function () { removeToastEntry(ui, entry); }, TOAST_TTL[normalizedKind]);
      close.onclick = function () { removeToastEntry(ui, entry); };
      ui.entries.push(entry);
      return el;
    }

    // 需重启的页内强提示：顶部横幅，只保留一条，再次触发时刷新文案并重置计时；
    // 8 秒后自动收起，也可手动关闭（不常驻——挂太久会被当成关不掉的报错框）。
    var RESTART_BANNER_TTL = 8000;

    function hideRestartBanner() {
      var ui = toastUi;
      if (!ui) return;
      if (ui.bannerTimer) {
        clearTimeout(ui.bannerTimer);
        ui.bannerTimer = null;
      }
      if (ui.banner && ui.banner.parentNode) ui.banner.parentNode.removeChild(ui.banner);
      ui.banner = null;
      ui.bannerText = null;
    }

    function showRestartBanner(text) {
      var ui = ensureToastUi();
      if (!ui) return null;
      var doc = toastDocument();
      if (!ui.banner) {
        var banner = doc.createElement("div");
        banner.className = "dshi_restartBanner";
        banner.setAttribute("data-role", "restart-banner");
        var bannerText = doc.createElement("span");
        bannerText.className = "dshi_restartText";
        var close = doc.createElement("button");
        close.className = "dshi_restartClose";
        close.type = "button";
        close.setAttribute("aria-label", "关闭需重启提示");
        close.textContent = "知道了";
        banner.appendChild(bannerText);
        banner.appendChild(close);
        doc.body.appendChild(banner);
        close.onclick = function () { hideRestartBanner(); };
        ui.banner = banner;
        ui.bannerText = bannerText;
      }
      ui.bannerText.textContent = String(text === undefined || text === null ? RESTART_HINT : text);
      if (ui.bannerTimer) clearTimeout(ui.bannerTimer);
      ui.bannerTimer = setTimeout(function () { hideRestartBanner(); }, RESTART_BANNER_TTL);
      return ui.banner;
    }

    // 保存/执行成功但需重启才生效时的组合入口：「需重启」toast + 页内横幅。
    function notifyRestart(text) {
      shioriToast("restart", text === undefined ? RESTART_HINT : text);
      showRestartBanner(text === undefined ? RESTART_HINT : text);
    }

    function disposeToastUi() {
      if (!toastUi) return;
      var ui = toastUi;
      toastUi = null;
      var entries = ui.entries.slice(0);
      for (var i = 0; i < entries.length; i++) removeToastEntry(ui, entries[i]);
      if (ui.bannerTimer) clearTimeout(ui.bannerTimer);
      if (ui.banner && ui.banner.parentNode) ui.banner.parentNode.removeChild(ui.banner);
      if (ui.host && ui.host.parentNode) ui.host.parentNode.removeChild(ui.host);
      ui.banner = null;
      ui.bannerText = null;
      ui.host = null;
    }

    // ── vendored createTypertRemoteInfo（与官方生成 client 内联版本一致） ────
    function createTypertRemoteInfo(spec, z) {
      return new RemoteInfo(spec, z);
    }
    function optional(parameter) {
      return parameter.source === "json" && parameter.acceptsUndefined === true;
    }
    var RemoteInfo = class {
      constructor(spec, z) {
        this.spec = spec;
        this.z = z;
      }
      get package() {
        return this.spec.package;
      }
      get descriptors() {
        return this.resolve().descriptors;
      }
      get methods() {
        return this.resolve().methods;
      }
      resolve() {
        if (this.index !== undefined) return this.index;
        var z = this.z;
        var descriptors = [];
        var methods = Object.create(null);
        var entries = Object.entries(this.spec.methods);
        for (var i = 0; i < entries.length; i++) {
          var endpoint = entries[i][0];
          var definition = entries[i][1];
          var separator = endpoint.indexOf("/");
          var namespace = endpoint.slice(0, separator);
          var method = endpoint.slice(separator + 1);
          var parameters = definition.parameters.map(function (parameter) {
            return Object.assign({}, parameter, { wire: parameter.wire ?? parameter.name });
          });
          var descriptor = Object.assign({}, definition, {
            id: this.spec.package + "#" + endpoint,
            namespace: namespace,
            method: method,
            parameters: parameters,
            result: definition.result.description === undefined ? definition.result : new ResultValue(definition.result)
          });
          if (definition.invocation.kind === "direct") {
            (function (descriptor, namespace, method, definition, parameters) {
              var inputs = [];
              methods[endpoint] = Object.assign(descriptor, {
                input: function (options) {
                  var strict = options?.strict === true;
                  return inputs[strict ? 1 : 0] ??= new NamedInput(parameters, strict, z);
                },
                invoke: function (remote, input, signal) {
                  var named = input;
                  var values = parameters.map(function (parameter) { return named[parameter.wire]; });
                  if (definition.cancellation !== undefined) values.push(signal);
                  var receiver = Reflect.get(remote, namespace);
                  return Reflect.get(receiver, method).apply(receiver, values);
                }
              });
            })(descriptor, namespace, method, definition, parameters);
          }
          descriptors.push(descriptor);
        }
        return this.index = { descriptors: descriptors, methods: methods };
      }
    };
    var NamedInput = class {
      constructor(parameters, strict, z) {
        this.parameters = parameters;
        this.strict = strict;
        this.z = z;
      }
      codec(parameter) {
        return this.strict ? parameter.strictCodec : parameter.codec;
      }
      create = () => this.schema ??= this.z.strictObject(Object.fromEntries(this.parameters.map((parameter) => {
        var value = this.codec(parameter).create();
        return [parameter.wire, optional(parameter) ? value.optional() : value.nonoptional()];
      })));
      get jsonSchema() {
        return this.project().jsonSchema;
      }
      get jsonSchemaError() {
        return this.project().jsonSchemaError;
      }
      project() {
        if (this.projection !== undefined) return this.projection;
        var unavailable = this.parameters.find((parameter) => this.codec(parameter).jsonSchema === undefined);
        if (unavailable !== undefined) return this.projection = { jsonSchemaError: this.codec(unavailable).jsonSchemaError ?? "No JSON Schema for parameter " + unavailable.wire };
        return this.projection = { jsonSchema: {
          type: "object",
          properties: Object.fromEntries(this.parameters.map((parameter) => [parameter.wire, Object.assign({}, this.codec(parameter).jsonSchema, parameter.description === undefined ? {} : { description: parameter.description })])),
          required: this.parameters.filter((parameter) => !optional(parameter)).map((parameter) => parameter.wire),
          additionalProperties: false
        } };
      }
    };
    var ResultValue = class {
      constructor(spec) {
        this.spec = spec;
      }
      get mode() { return this.spec.mode; }
      get typeSymbol() { return this.spec.typeSymbol; }
      get create() { return this.spec.create; }
      get decode() { return this.spec.decode; }
      get encode() { return this.spec.encode; }
      get description() { return this.spec.description; }
      get jsonSchemaError() { return this.spec.jsonSchemaError; }
      get jsonSchema() {
        if (this.projection === undefined) {
          var schema = this.spec.jsonSchema;
          this.projection = { value: schema === undefined ? undefined : Object.assign({}, schema, { description: this.spec.description }) };
        }
        return this.projection.value;
      }
    };

    // ── 冻结 wire 定义（namespace shiori；参数 session→wire sessionId + payload） ──
    // 0.5 批次 4 · C 线：契约扩展 11 → 14（整理向导 onboardingPreview/Apply/Mark；
    // 输出权威在服务端 P protocol，客户端按原样 JSON 透传渲染）。
    // 0.5 批次 4 · B 线：契约扩展 14 → 17（热度参数三方法，追加在 onboardingMark 之后）。
    // 0.5 批次 5 · B 线：契约扩展 17 → 21（auto 待执行变更四方法 getAutoStatus /
    // runAutoEvaluation / applyAutoChanges / undoAutoRun，追加在 recordTemperatureChange
    // 之后；面板接线见 StatusTab 的 auto 卡，业务权威在服务端 forgetting/auto.mjs）。
    // 0.7 · T27：契约扩展 21 → 28（面板可信后端七方法 getPanelContext / listConflicts /
    // resolveConflict / getSharingOverview / updateSharingAccess / mutateSparkLink /
    // getRecallDiagnostics，追加在 undoAutoRun 之后，与服务端 CONTRACT_METHODS 逐字同序）。
    var RPC_METHODS = ["getStatus", "getMemoryView", "getGraph", "executeTool", "listCandidates", "analyze", "reviewCandidate", "previewPlan", "executePlan", "getTimeline", "destroyData", "onboardingPreview", "onboardingApply", "onboardingMark", "getTemperatureSettings", "simulateTemperature", "recordTemperatureChange", "getAutoStatus", "runAutoEvaluation", "applyAutoChanges", "undoAutoRun", "getPanelContext", "listConflicts", "resolveConflict", "getSharingOverview", "updateSharingAccess", "mutateSparkLink", "getRecallDiagnostics"];
    function sessionCodec() {
      return {
        mode: "strict",
        typeSymbol: "@deepseek-ai/dsh-session/types#SessionId",
        create: function () { return zod.z.string(); },
        jsonSchema: { type: "string" }
      };
    }
    function createPayloadSchema() {
      var z = zod.z;
      try { return z.record(z.string(), z.unknown()); } catch (error) { /* zod 形状回退 */ }
      try { return z.looseObject({}); } catch (error) { /* 同上 */ }
      return z.any();
    }
    function payloadCodec(symbol) {
      return {
        mode: "strict",
        typeSymbol: symbol,
        create: createPayloadSchema,
        jsonSchema: { type: "object" }
      };
    }
    function buildSpec() {
      var methods = {};
      for (var i = 0; i < RPC_METHODS.length; i++) {
        var method = RPC_METHODS[i];
        var endpoint = "shiori/" + method;
        methods[endpoint] = {
          service: "shiori.panel",
          description: "Shiori management method " + method + " (frozen wire: sessionId + payload).",
          invocation: { kind: "direct" },
          parameters: [
            {
              name: "session",
              wire: "sessionId",
              source: "lookup",
              lookup: "session",
              description: "Session identity resolved by the Host into a live Session object.",
              codec: sessionCodec(),
              strictCodec: sessionCodec()
            },
            {
              name: "payload",
              source: "json",
              description: "Business payload; validated server-side by the shiori protocol.",
              codec: payloadCodec("dsh-shiori#" + endpoint + ":payload"),
              strictCodec: payloadCodec("dsh-shiori#" + endpoint + ":payload")
            }
          ],
          cancellation: { parameter: "signal" },
          result: {
            mode: "strict",
            typeSymbol: "dsh-shiori#" + endpoint + ":result",
            // 输出权威在服务端（P 的 MANAGEMENT_METHODS 输出 schema）；客户端按
            // 原样 JSON 透传渲染，不在浏览器侧复制业务校验。
            create: function () { return zod.z.unknown(); }
          }
        };
      }
      return { package: "dsh-shiori", methods: methods };
    }
    var TYPERT_REMOTE = createTypertRemoteInfo(buildSpec(), zod.z);

    // ── 小工具 ──────────────────────────────────────────────────────────────
    function assign(target) {
      for (var i = 1; i < arguments.length; i++) {
        var source = arguments[i];
        if (source) for (var key in source) if (Object.prototype.hasOwnProperty.call(source, key)) target[key] = source[key];
      }
      return target;
    }
    function newId() {
      try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
      } catch (error) { /* 回退 */ }
      return "op-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    }
    function stableStringify(value) {
      return JSON.stringify(value, null, 2) ?? "null";
    }
    // C4（审计 P2-4）：候选/计划行的「原始数据（JSON）」details 在整表重渲时逐行重跑
    // JSON.stringify——搜索框逐键输入即对全部候选全量重序列化。这里按数据引用记忆化：
    // 同一份 DTO 快照渲染多少次都只序列化一次。
    // 失效条件（等价正确性论证，改动时逐条核对）：
    // 1. 键是对象引用：服务端每次响应都产生新对象，新数据必然重新序列化；
    // 2. 面板把 RPC 响应当不可变快照，从不在原地改写 item/plan（改动一律整表重拉，
    //    生成新对象）——所以「引用相同 ⇒ 内容相同」成立；凡是会被原地改写的对象
    //    （如 core 编辑区的 pristineLinks 对比）必须继续用 stableStringify，不得换本函数；
    // 3. WeakMap 弱键随 DTO 对象一起被 GC，缓存不延长快照生命周期；条目数超上限
    //    整体清空（换队列后旧键本可自然回收，清空只是防极端驻留的兜底）；
    // 4. 原始值（string/number/boolean/null/undefined）不缓存——序列化本身 O(1)；
    //    序列化抛错（循环引用等）不缓存、照常向上抛（与 stableStringify 同语义）。
    var STABLE_STRINGIFY_CACHE_MAX = 512;
    var stableStringifyCache = typeof WeakMap === "function" ? new WeakMap() : null;
    function stableStringifyCached(value) {
      if (stableStringifyCache === null || value === null || typeof value !== "object") return stableStringify(value);
      var hit = stableStringifyCache.get(value);
      if (hit !== undefined) return hit;
      var text = stableStringify(value);
      if (stableStringifyCache.size >= STABLE_STRINGIFY_CACHE_MAX) stableStringifyCache.clear();
      stableStringifyCache.set(value, text);
      return text;
    }
    // Q-C（owner work order）：diagnostics 里 P 本轮会新增 codec/transport 等字段，
    // 未来还可能继续加。状态 tab 必须容错：未知字段照常展示（key: value），值为
    // undefined 的键忽略（不显示 undefined / 伪装成 null），序列化抛错（循环引用等）
    // 降级为 String()，绝不崩。
    function safeDtoText(value) {
      if (value === undefined) return "";
      try { return stableStringify(value); } catch (error) { return String(value); }
    }

    // R3 守卫（owner review）：宿主 isRemoteJsonValue 拒绝含 undefined / 非 JSON
    // 值的 payload。发送前在客户端按同一规则检查，出现即抛带 code 的错误——
    // 不静默剥字段（把「缺数据」伪装成「合法空值」），也不发不可序列化对象。
    function losslessError(where, what) {
      var error = new Error("shiori UI: non-lossless JSON value at " + where + " (" + what + ")");
      error.code = "shiori/ui-invalid-payload";
      return error;
    }
    function ensureLosslessJson(value, path) {
      var where = path || "payload";
      if (value === undefined) throw losslessError(where, "undefined");
      if (value === null || typeof value === "boolean" || typeof value === "string") return value;
      if (typeof value === "number") {
        if (!Number.isFinite(value)) throw losslessError(where, String(value));
        return value;
      }
      if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
        throw losslessError(where, typeof value);
      }
      if (Array.isArray(value)) {
        for (var i = 0; i < value.length; i++) ensureLosslessJson(value[i], where + "[" + i + "]");
        return value;
      }
      var proto = Object.getPrototypeOf(value);
      if (proto === Object.prototype || proto === null) {
        for (var key of Object.keys(value)) ensureLosslessJson(value[key], where + "." + key);
        return value;
      }
      throw losslessError(where, proto && proto.constructor ? String(proto.constructor.name) : typeof value);
    }

    // ── remote 命名空间取用（Cordis 服务键 `remote.<ns>`） ──────────────────
    // 宿主把 remote 命名空间注册为 Cordis 服务键 "remote.<ns>"，消费方必须走
    // ctx.get("remote.<ns>")；直接读 ctx.remote.<ns> 在未 inject 时会命中 Cordis
    // 的未注入属性拦截（cannot get property "remote.<ns>" without inject）。
    // 注意：本插件自己通过 ctx.remote.$mount 提供 "remote.shiori"，绝不能把它写进
    // inject（会自锁 pending waiting for service）。取不到时回退旧属性直读以兼容
    // 已注入的 ctx / 旧宿主，但必须 try/catch（未注入时 getter 会抛错）。
    function remoteNamespace(ctx, name) {
      var service;
      if (ctx && typeof ctx.get === "function") {
        try { service = ctx.get("remote." + name); } catch (error) { /* 未注册 → 视为缺失 */ }
      }
      if (service !== undefined && service !== null) return service;
      try {
        return ctx && ctx.remote ? ctx.remote[name] : undefined;
      } catch (error) {
        return undefined;
      }
    }

    // ── 会话列表规范化（宿主真实 DTO，owner 实机 /api/session/list 抓包） ─────
    // 宿主 session.list → { ok:true, value:{ items:[item...] } }：
    //   - 标题在 item.projections.values.title（不是 item.title）；
    //   - 子代理会话带 parentSessionId 或 origin === "subagent"（面板不应展示，
    //     否则每个 tab 都会被 [session/agent-busy] 拒绝）；
    //   - 归档集合不在 session.list 里，只存在于宿主 Cordis 服务 "workspaces"
    //     （ClientWorkspaceModel）快照的 archivedSessionIds 里。
    // 以下规范化函数不抛错：服务缺失/快照异常一概当作「无归档」（不打日志）。
    function isSubagentSessionItem(item) {
      if (!item || typeof item !== "object") return false;
      if (item.origin === "subagent") return true;
      var parent = item.parentSessionId;
      return parent !== undefined && parent !== null && String(parent) !== "";
    }

    function archivedSessionIds(ctx) {
      var rawIds = null;
      try {
        var workspaces = ctx && typeof ctx.get === "function" ? ctx.get("workspaces") : undefined;
        var snapshot = null;
        if (workspaces && workspaces.list && typeof workspaces.list.getSnapshot === "function") {
          snapshot = workspaces.list.getSnapshot();
        } else if (workspaces && typeof workspaces.getSnapshot === "function") {
          snapshot = workspaces.getSnapshot();
        }
        if (snapshot && Array.isArray(snapshot.archivedSessionIds)) rawIds = snapshot.archivedSessionIds;
      } catch (error) {
        rawIds = null;
      }
      var ids = new Set();
      if (Array.isArray(rawIds)) {
        for (var i = 0; i < rawIds.length; i++) {
          if (rawIds[i] !== undefined && rawIds[i] !== null && String(rawIds[i]) !== "") ids.add(String(rawIds[i]));
        }
      }
      return ids;
    }

    function sessionTitleOf(item) {
      var direct = item.title;
      if (typeof direct === "string" && direct.trim() !== "") return direct;
      var projections = item.projections;
      var values = projections && typeof projections === "object" ? projections.values : null;
      var projected = values && typeof values === "object" ? values.title : undefined;
      if (typeof projected === "string" && projected.trim() !== "") return projected;
      return "";
    }

    function normalizeSessionItems(items, archivedIds, currentSessionId) {
      var normalized = [];
      // 当前会话（slot props.sessionId，或面板已选中的 sessionId）即使还是空壳也要保留：
      // 用户刚建新会话、还没说话就在该会话里打开面板时，下拉里必须看得到自己。
      var currentId = currentSessionId !== undefined && currentSessionId !== null
        ? String(currentSessionId)
        : "";
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        if (!item || typeof item !== "object") continue;
        if (isSubagentSessionItem(item)) continue;
        var sessionId = String(item.sessionId !== undefined && item.sessionId !== null
          ? item.sessionId
          : (item.id !== undefined && item.id !== null ? item.id : ""));
        if (sessionId === "") continue;
        // 空壳会话（item.blank === true，title:null）是宿主建过但没说过话的裸 session，
        // 混进下拉只会让用户选到一个永远 writer-held 的 id；当前会话例外。blank 缺失按 false 处理。
        if (item.blank === true && sessionId !== currentId) continue;
        if (archivedIds && archivedIds.has(sessionId)) continue;
        normalized.push({ sessionId: sessionId, title: sessionTitleOf(item), updatedAt: item.updatedAt });
      }
      return normalized;
    }

    // ── RPC 调用封装（RemoteResult → value / 抛出带 code 的错误） ────────────
    function buildApi(ctx) {
      return {
        call: async function (method, sessionId, payload) {
          var namespace = remoteNamespace(ctx, "shiori");
          if (!namespace || typeof namespace[method] !== "function") {
            var error = new Error("shiori namespace is not mounted (method " + method + ")");
            error.code = "shiori/ui-unavailable";
            throw error;
          }
          var result;
          try {
            result = await namespace[method](sessionId, ensureLosslessJson(payload === undefined ? {} : payload));
          } catch (error1) {
            error1.code = error1.code || "shiori/carrier";
            throw error1;
          }
          if (result && result.ok === false) {
            var failure = new Error((result.error && result.error.message) || "rpc failed");
            failure.code = (result.error && result.error.code) || "UNKNOWN";
            failure.details = result.error && result.error.details;
            throw failure;
          }
          return result ? result.value : undefined;
        },
        listSessions: async function (currentSessionId) {
          try {
            var sessionNamespace = remoteNamespace(ctx, "session");
            if (!sessionNamespace || typeof sessionNamespace.list !== "function") return null;
            var result = await sessionNamespace.list({});
            if (!result || !result.ok) return null;
            var items = result.value && result.value.items;
            // DTO 守卫：宿主 items 非数组时降级为空列表（渲染侧只做 .length/.map）。
            if (!Array.isArray(items)) return [];
            return normalizeSessionItems(items, archivedSessionIds(ctx), currentSessionId);
          } catch (error) {
            return null;
          }
        },
        // 工作区列表（读宿主 workspaces 快照）：会话下拉按工作区分组用。
        // 服务缺失 / 快照异常返回 null，面板退化成平铺会话下拉（与旧行为一致）。
        listWorkspaces: function () {
          try {
            var workspaces = ctx && typeof ctx.get === "function" ? ctx.get("workspaces") : undefined;
            var snapshot = null;
            if (workspaces && workspaces.list && typeof workspaces.list.getSnapshot === "function") {
              snapshot = workspaces.list.getSnapshot();
            } else if (workspaces && typeof workspaces.getSnapshot === "function") {
              snapshot = workspaces.getSnapshot();
            }
            if (!snapshot || !Array.isArray(snapshot.items)) return null;
            var out = [];
            for (var i = 0; i < snapshot.items.length; i++) {
              var item = snapshot.items[i];
              if (!item || typeof item !== "object") continue;
              var workspaceId = String(item.workspaceId !== undefined && item.workspaceId !== null
                ? item.workspaceId
                : (item.id !== undefined && item.id !== null ? item.id : ""));
              if (workspaceId === "") continue;
              var sessionIds = [];
              if (Array.isArray(item.sessionIds)) {
                for (var j = 0; j < item.sessionIds.length; j++) {
                  if (item.sessionIds[j] !== undefined && item.sessionIds[j] !== null) sessionIds.push(String(item.sessionIds[j]));
                }
              }
              var title = typeof item.title === "string" && item.title.trim() !== ""
                ? item.title
                : (typeof item.path === "string" && item.path !== "" ? item.path : workspaceId);
              out.push({
                workspaceId: workspaceId,
                title: title,
                path: typeof item.path === "string" ? item.path : "",
                sessionIds: sessionIds
              });
            }
            return out;
          } catch (error) {
            return null;
          }
        },
        configScope: function () {
          try { return ctx.configForms.get("shiori"); } catch (error) { return undefined; }
        }
      };
    }

    // ── React 组件 ──────────────────────────────────────────────────────────
    var useState = react.useState;
    var useEffect = react.useEffect;
    var useMemo = react.useMemo;
    var useRef = react.useRef;

    // ── 会话级不可用（宿主写句柄锁 / 子代理路由 / 会话不存在 / 无权解析） ─────
    // owner 实机（DSH 0.2.1-rc.2）：12 个会话抽样里 11 个 getStatus 返回
    // session/writer-held，每个数据 tab 就各刷一行红字。会话本身打不开不是各 tab 的
    // 业务错误，统一收敛为「自动跳过 + 面板级提示」；其他错误码照旧进对应 tab
    // 的 ErrorBox（绝不吞、绝不伪装成功）。
    var SESSION_UNAVAILABLE_CODES = {
      "session/writer-held": true,
      "session/agent-busy": true,
      "session/not-found": true,
      "shiori/invalid-session": true
    };
    var SESSION_PROBE_LIMIT = 5;
    function isSessionUnavailableCode(code) {
      return typeof code === "string" && SESSION_UNAVAILABLE_CODES[code] === true;
    }
    function isSessionUnavailableError(error) {
      return Boolean(error) && isSessionUnavailableCode(error.code);
    }
    // 面板 RPC 命名空间都没挂载时探测无法判定会话可用性（不是会话的错）：
    // 退回旧行为选中首条，由各 tab 如实显示 transport 错误。
    function isProbeInconclusiveError(error) {
      var code = error && error.code;
      return code === "shiori/ui-unavailable" || code === "shiori/carrier";
    }
    function sessionFailureOf(error) {
      return {
        code: (error && error.code) || "UNKNOWN",
        message: (error && error.message) || String(error)
      };
    }
    // 会话级不可用的人话文案（owner 指定）；代码本身必须可见，便于排查。
    // 集合内但不在这三条里的（shiori/invalid-session）保留 "[code] message" 原样。
    function sessionUnavailableText(failure) {
      var code = failure && failure.code ? String(failure.code) : "";
      if (code === "session/writer-held") return "宿主无法打开该会话：它正被另一个写句柄占用（可能有子代理或活跃代理正在写），已自动跳过。换一个会话，或稍后点刷新重试。（" + code + "）";
      if (code === "session/agent-busy") return "该会话由子代理路由持有，无法在面板内打开，已自动跳过。（" + code + "）";
      if (code === "session/not-found") return "会话不存在或已被删除，已自动跳过。（" + code + "）";
      return "[" + (code || "UNKNOWN") + "] " + ((failure && failure.message) || "");
    }
    // 会话级失败交回面板层缓存，tab 自身不渲染 ErrorBox（返回 true 表示已处理）。
    function reportSessionUnavailable(error, props, setError) {
      if (!isSessionUnavailableError(error)) return false;
      if (typeof setError === "function") setError(null);
      if (props && typeof props.onSessionUnavailable === "function") props.onSessionUnavailable(error);
      return true;
    }

    // ── R1（0.5 债）：全面板共用的错误→「人话 + 建议动作」映射（单一事实来源）────
    // ErrorBox 与 groupActionError（组入口）都必须走这里；调用点不许再写文案分支。
    // scene（可选，如 "group_manage"）只决定前导短语的拼法，映射表唯一：同一错误
    // （同码、同 details 形状）不带 scene 时输出逐字相同；带 scene 时去掉前导后的
    // 「人话 + 动作主体」与无 scene 版本逐字相同。未知码回退原样 code + message，
    // 不吞不猜。
    // INVALID_STATE 按 details 分流（判据来自服务端既有口径）：
    //   details.reason === "parameters-not-effective" → 宿主热提交时序（稍候重试有用）；
    //   message / details 自由文本带损坏标记（损坏 / 不是合法 UTF-8 / checksum /
    //   corrupt）→ 数据损坏（groups/journal/fsutil 的损坏类 INVALID_STATE 文案均带
    //   这些字样），此时不得诱导用户反复重试写操作；
    //   两者都没有 → 中性措辞。
    function invalidStateCorruptionOf(raw, details) {
      var haystack = String(raw || "");
      if (details && typeof details === "object") {
        var extra = [];
        if (details.error !== undefined && details.error !== null) extra.push(String(details.error));
        if (details.reason !== undefined && details.reason !== null) extra.push(String(details.reason));
        if (details.problem !== undefined && details.problem !== null) extra.push(String(details.problem));
        if (extra.length > 0) haystack += " " + extra.join(" ");
      }
      return /损坏|不是合法 UTF-8|checksum|corrupt/i.test(haystack);
    }
    function humanErrorOf(error, scene) {
      var code = error && error.code ? String(error.code) : "";
      var raw = (error && error.message) || String(error);
      var details = error && error.details && typeof error.details === "object" && error.details !== null ? error.details : null;
      var lead = "";
      var body = null;
      if (code === "INVALID_INPUT") {
        lead = scene ? scene + " 拒绝了参数：" : "输入参数被拒绝：";
        body = "请检查填写内容与参数格式（详见「原始错误信息」），修正后重试。";
      } else if (code === "INVALID_STATE") {
        if (details && String(details.reason || "") === "parameters-not-effective") {
          body = "服务端状态刚被修改（宿主写入尚未生效）：请稍候片刻再重试一次；反复出现请先刷新。";
        } else if (invalidStateCorruptionOf(raw, details)) {
          body = "数据疑似损坏：请不要反复重试写操作，先备份相关文件再排查（详见「原始错误信息」）。";
        } else {
          body = "服务端当前状态不接受这次操作：请刷新后重试；若反复出现，请携带「原始错误信息」排查。";
        }
      } else if (code === "NOT_FOUND") {
        body = "目标不存在或已被删除/过期：请刷新列表后重试；若确需该对象，请重新创建或找回。";
      } else if (code === "IO_ERROR") {
        body = "文件读写失败：请检查磁盘空间与文件是否被其他程序占用，然后重试（详见「原始错误信息」）。";
      } else if (code === "ENOENT") {
        body = "文件或目录不存在：请确认路径是否正确、对象是否已被移动或删除，然后重试。";
      } else if (code === "EACCES") {
        body = "没有权限访问该文件/目录：请检查文件权限或改用有权限的账号，然后重试。";
      } else if (code === "EBUSY") {
        body = "文件正被其他程序占用：请关闭占用它的程序，然后重试。";
      } else if (/^E_[A-Z0-9_]*$/.test(code)) {
        body = "系统级文件/资源错误（" + code + "）：请检查磁盘、权限与占用情况，然后重试（详见「原始错误信息」）。";
      } else if (code === "HOST_LOCKED") {
        body = "另一实例正在写入，当前只读：写操作已停用，等对方释放后再重试。";
      }
      if (body === null) {
        return { known: false, code: code, lead: "", message: raw, detail: raw };
      }
      return { known: true, code: code, lead: lead, message: lead + body, detail: raw };
    }

    function ErrorBox(error) {
      if (!error) return null;
      // U5：人话提示在盒子正文；服务端原始错误收进默认折叠的 details（排查用），
      // 不再把原始大红字直接顶出来。detail 由 candidateActionError 等映射层携带。
      var detail = error.detail !== undefined && error.detail !== null ? String(error.detail) : null;
      // R1（0.5 债）：未经上游映射层加工的原始错误（无 detail）经共用 humanErrorOf
      // 出「人话 + 建议动作」主行（人话在前）；原文行以次要样式（弱化色小字）随行
      // 保留——code 与原始 message 永远可见，便于排查。已带 detail 的错误是上游
      // 映射层的产出，保持既有渲染（[code] 人话 + 折叠原文）不动。未知码回退原样
      // code + message，不加前缀、不加人话。
      var rawText = (error.code ? "[" + error.code + "] " : "") + (error.message || String(error));
      var headline;
      var rawLine = null;
      if (detail === null) {
        var mapped = humanErrorOf(error);
        if (mapped.known) {
          headline = mapped.message;
          rawLine = h("div", { style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary,#8b93a1)" } }, rawText);
        } else {
          headline = rawText;
        }
      } else {
        headline = rawText;
      }
      return h("div", { className: "dshi_error" },
        headline,
        rawLine,
        detail ? h("details", { className: "dshi_details" },
          h("summary", { className: "dshi_hint" }, "原始错误信息"),
          h("pre", { className: "dshi_pre" }, detail)) : null);
    }
    // B2：conflict Error 挂了标准 cause（保留最后一次的原始错误对象）——上层
    // catch 拼 message 时若 cause 存在且 message 非空，追加「（原因：…）」；
    // cause 带 code 时连码一起亮出来（诊断时能看出被吞掉的归因，如 shiori/ui-scope）。
    function causeNoteOf(error) {
      var cause = error && error.cause;
      if (!cause || typeof cause.message !== "string" || cause.message === "") return "";
      return "（原因：" + (cause.code ? "[" + cause.code + "] " : "") + cause.message + "）";
    }

    // S2-1：区分「宿主拒绝写入」与「revision 过期」。宿主的 settings.mutate 对任何
    // 拒绝（含非 volatile 键、权限、schema 校验失败）都只回 false、不抛原因，客户端
    // 过去把一切失败都拼成「设置刚被其他窗口修改（revision 冲突）」，属错误归因。
    // conflictCauseOf：沿 cause 链找冲突类 code（宿主 SETTINGS_CONFLICT / REVISION_CONFLICT
    // 或任何 *conflict 码）。
    function conflictCauseOf(error) {
      var node = error;
      for (var depth = 0; node && typeof node === "object" && depth < 6; depth += 1) {
        var code = node.code ? String(node.code) : "";
        if (code === "SETTINGS_CONFLICT" || code === "REVISION_CONFLICT" || /conflict/i.test(code)) return node;
        node = node.cause;
      }
      return null;
    }
    // 读当前配置 revision（探测用）：读不到/未 ready 回 null，绝不让探测本身抛错。
    function scopeRevisionOf(scope) {
      try {
        var snap = scope && typeof scope.getSnapshot === "function" ? scope.getSnapshot() : null;
        if (!snap || snap.status !== "ready" || snap.revision === undefined || snap.revision === null) return null;
        return snap.revision;
      } catch (probeError) {
        return null;
      }
    }

    // 工作区路径归一：比较 workspacePersonas 的 workspace 键时忽略大小写、分隔符
    // 方向与尾部分隔符（与服务端 resolvePersona 的路径前缀口径一致）。
    function normalizeWorkspaceKey(value) {
      var text = typeof value === "string" ? value.trim() : "";
      if (text === "") return "";
      text = text.replace(/\\/g, "/").replace(/\/+$/, "");
      if (/^[a-zA-Z]:/.test(text)) text = text.toLowerCase();
      return text;
    }
    // key 必须是 target 的完整目录前缀（父目录名不能当作兄弟目录名的前缀）。
    function isWorkspacePrefix(key, target) {
      if (key === "" || target === "") return false;
      return target.indexOf(key.charAt(key.length - 1) === "/" ? key : key + "/") === 0;
    }

    // 0.4 P1#6（docs/0.4-REVIEW.md）：CAS 冲突重试公共函数——原 enableSave /
    // saveManualDir / saveDefaultPersona / personaWrite 四处同构实现收敛为唯一
    // 实现，四处调用点全部改走本函数。attempt() 每次重读快照并 scope.mutate
    // 一次，返回 true=成功；本函数保证 mutate 恰 ≤2 次调用（首次结果 !==true
    // ——返回 false 或抛错——才重试恰一次，第二次仍 !==true 直接抛 conflict，
    // 绝无第三次调用）。conflict 文案由 buildMessage(ctx) 按各调用点原样拼：
    // ctx.lastError = 最后一次抛出的原始错误对象（第二次未抛时为首次的错误，
    // 与原实现 lastError/lastFailMessage 的赋值时机一致）；ctx.lastMessage =
    // (lastError && lastError.message) || String(lastError)。code=conflictCode；
    // attachCause 为真且 lastError 非空时挂标准 cause（B2 归因，上层经
    // causeNoteOf 拼「（原因：…）」）。成功时返回 true（原四处成功路径只关心
    // 「没抛 conflict」，返回值形状等价）。
    //
    // S2-1：opts.readRevision 提供时，失败后据此判定归因——
    //   ① lastError 带冲突类 code，或两次尝试之间 revision 变了 → buildMessage
    //      （各调用点的「revision 冲突」文案，行为不变）；
    //   ② 否则 = 宿主拒绝写入：message 以「宿主拒绝写入：」开头、绝不出现
    //      「设置刚被其他窗口修改」，code 仍用 conflictCode（上层分支口径不变）。
    async function casMutate(attempt, conflictCode, buildMessage, attachCause, opts) {
      var readRevision = opts && typeof opts.readRevision === "function" ? opts.readRevision : null;
      var revisionBefore = readRevision ? readRevision() : null;
      var applied = false;
      var lastError = null; // B2：最后一次抛出的原始错误对象（conflict 挂 cause 用）
      try {
        applied = await attempt();
      } catch (firstError) {
        applied = false;
        lastError = firstError;
      }
      if (applied !== true) {
        try {
          applied = await attempt();
        } catch (secondError) {
          applied = false;
          lastError = secondError;
        }
        if (applied !== true) {
          var lastMessage = lastError !== null ? (lastError && lastError.message) || String(lastError) : "";
          var revisionAfter = readRevision ? readRevision() : null;
          var revisionMoved = revisionBefore !== null && revisionAfter !== null && revisionBefore !== revisionAfter;
          var isConflict = !readRevision ? true : !!(conflictCauseOf(lastError) || revisionMoved);
          var failure;
          if (isConflict) {
            failure = new Error(buildMessage({ lastError: lastError, lastMessage: lastMessage }));
          } else if (lastError && String(lastError.code || "") === "shiori/ui-scope") {
            // 写前自检失败（快照不可用），宿主根本没被叫到：如实说「写入未生效」。
            failure = new Error("写入未生效：" + lastMessage);
          } else {
            // S2-1：宿主拒绝写入——mutate 返回 false 且版本号没动，不是 revision 过期。
            // 宿主不回报拒绝原因，原文（若有）与这句事实并列，便于用户/工程师排查。
            failure = new Error("宿主拒绝写入：" + (lastMessage || "宿主未接受该写入（mutate 返回 false，版本号未变，不是 revision 过期）。")
              + "（设置未被修改：可能是该配置项不允许热更新，或宿主策略/校验拒绝；原文可能为空，可查看宿主日志。）");
          }
          failure.code = conflictCode;
          if (attachCause && lastError !== null) failure.cause = lastError; // B2：不吞原始归因（如 shiori/ui-scope）
          throw failure;
        }
      }
      return true;
    }

    // 0.4 P1#6：getStatus 轮询公共函数——原「重建向量」startRebuild 内联 for(;;)
    // 循环与 S5 pollDownloadLoop 两处同构实现收敛为唯一实现，两处调用点改走本
    // 函数。每轮先查 alive()（P1-1：会话镜像 ref 比对 + 卸载 cleanup，任一不满足
    // 即停），再拉 getStatus；查询失败 → onError(e)（调用点自拼原文案）后停止；
    // extract(fresh) 返回非空 → setStatus(fresh) + onSample(extracted)（返回
    // true = 已到终态，结束轮询，显示回落 diagnostics）；随后按 intervalMs 睡眠。
    // 守卫时机、setStatus 调用点、终态判定、错误文案全部留在调用点回调里原样
    // 保留，行为等价。
    async function pollStatus(opts) {
      for (;;) {
        if (!opts.alive()) return;
        var fresh;
        try {
          fresh = await opts.dsh.call("getStatus", opts.sid, {});
        } catch (e) {
          opts.onError(e);
          return;
        }
        var extracted = opts.extract(fresh);
        if (extracted !== null) {
          opts.setStatus(fresh);
          if (opts.onSample(extracted) === true) return;
        }
        await new Promise(function (resolve) { setTimeout(resolve, opts.intervalMs); });
      }
    }

    // 0.5 债 #40949b：下载轮询的唯一实现——StatusTab 与 SemanticRecallPanel 的
    // pollDownloadLoop 原先各持一份同构循环（间隔 / 终态 / 字段映射 / 错误文案
    // 逐字相同），现两处调用点都改走本函数，只保留各自的会话守卫、单飞 ref 与
    // setDlProgress。轮询间隔（DOWNLOAD_POLL_MS）、running===true 即终态、字段
    // 映射与「进度查询失败：」错误语义与收敛前一致。
    async function pollSemanticDownload(opts) {
      await pollStatus({
        dsh: opts.dsh,
        sid: opts.sid,
        intervalMs: DOWNLOAD_POLL_MS,
        alive: opts.alive,
        extract: function (fresh) {
          return fresh && fresh.diagnostics && fresh.diagnostics.semantic
            && fresh.diagnostics.semantic.download ? fresh.diagnostics.semantic : null;
        },
        setStatus: opts.setStatus,
        onSample: function (semantic) {
          var dl = semantic.download;
          opts.setDlProgress({
            running: dl.running === true,
            phase: dl.phase || "idle",
            percent: dl.percent !== undefined ? dl.percent : null,
            loadedBytes: dl.loadedBytes !== undefined ? dl.loadedBytes : 0,
            totalBytes: dl.totalBytes !== undefined ? dl.totalBytes : 0,
            filesDone: dl.filesDone !== undefined ? dl.filesDone : 0,
            filesTotal: dl.filesTotal !== undefined ? dl.filesTotal : 0,
            source: dl.source || null,
            error: dl.error || null,
            code: dl.code || null,
            installHint: dl.installHint || null,
          });
          return dl.running !== true;
        },
        onError: function (e) {
          opts.setDlProgress({
            running: false, phase: "error", percent: null, loadedBytes: 0, totalBytes: 0,
            error: "进度查询失败：" + ((e && e.message) ? String(e.message) : String(e)),
          });
        },
      });
    }

    // U3 水位三档具名常量：ratio < WATER_WARN_RATIO 正常、达到 WATER_WARN_RATIO 警示、
    // 达到 WATER_DANGER_RATIO 危险；WATER_FULL_RATIO 仅用于占满截断。颜色不在 JS 写死，
    // 档位只映射到 CSS token（--dshi-safe / --dshi-warn / --dshi-danger，与预算页预览条同批）。
    var WATER_WARN_RATIO = 0.7;
    var WATER_DANGER_RATIO = 0.9;
    var WATER_FULL_RATIO = 1;

    function Bar(label, used, limit, detail) {
      var usedNum = typeof used === "number" && Number.isFinite(used) ? used : 0;
      var limitNum = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : 0;
      var ratio = limitNum > 0 ? Math.min(WATER_FULL_RATIO, usedNum / limitNum) : 0;
      // 三档判定只此一处，StatusTab 与记忆页共用本函数，不另起第二套颜色逻辑。
      var tier = ratio >= WATER_DANGER_RATIO ? "danger" : (ratio >= WATER_WARN_RATIO ? "warn" : "safe");
      return h("div", { className: "dshi_card" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_hint" }, label),
          h("span", { className: "dshi_mono" }, usedNum + " / " + (limitNum || "?") + " UTF-16")),
        h("div", {
          className: "dshi_bar",
          role: "progressbar",
          "aria-label": label,
          "aria-valuemin": 0,
          "aria-valuemax": limitNum,
          "aria-valuenow": usedNum,
          "data-dshi-bar": tier
        },
          h("div", {
            className: "dshi_barFill " + (tier === "safe" ? "dshi_barFillSafe" : tier === "warn" ? "dshi_barFillWarn" : "dshi_barFillDanger"),
            style: { width: Math.round(ratio * 100) + "%" }
          })),
        detail ? h("div", { className: "dshi_hint" }, detail) : null);
    }

    // diagnostics 在宿主 DTO 中有两种形态：历史数组（[{code:"needs-configuration"}]）
    // 与真实对象（src/plugin/management.mjs getStatus：
    // { ownerId, generation, started }）。非数组对象没有 .some，历史上的直接调用
    // 会在真实 DTO 上抛 "status.diagnostics.some is not a function"，被 React 错误
    // 边界整块抹掉面板——这里统一收敛为对两种形态都安全的判定。
    function diagnosticsNeedsConfiguration(status) {
      if (!status || typeof status !== "object") return false;
      if (status.needsConfiguration === true) return true;
      var diagnostics = status.diagnostics;
      if (Array.isArray(diagnostics)) {
        return diagnostics.some(function (item) {
          return String(item && (item.code || item)).indexOf("needs-configuration") >= 0;
        });
      }
      if (diagnostics && typeof diagnostics === "object") {
        return String(diagnostics.code || "").indexOf("needs-configuration") >= 0;
      }
      if (typeof diagnostics === "string") return diagnostics.indexOf("needs-configuration") >= 0;
      return false;
    }

    // 状态页是给人看的，不是给调试看的：先给中文摘要（模式 / 作用域 / 占用 / 能力），
    // 原始字段（mode / scope / diagnostics）不再上屏：界面只给可读结论。
    var STATUS_MODE_LABELS = { active: "运行中", inactive: "未启用", disabled: "已停用", error: "异常" };
    var STATUS_CAPABILITY_LABELS = {
      l2: "闪回二级记忆",
      organize: "候选整理",
      forgetting: "遗忘归档",
      semantic: "语义召回",
      tools: "记忆工具",
      sections: "分区写入"
    };
    // 能力标签固定排布顺序（服务端键序不是展示契约）：已知键按此序，未知键追加在后。
    var STATUS_CAPABILITY_ORDER = ["l2", "organize", "forgetting", "semantic", "tools", "sections"];

    function statusModeText(mode) {
      if (mode === undefined || mode === null || mode === "") return "未知";
      return STATUS_MODE_LABELS[mode] || String(mode);
    }

    function statusScopeText(scope) {
      if (scope === undefined || scope === null || scope === "") return "";
      if (typeof scope === "object") return String(scope.scopeId ?? scope.persona ?? scope.id ?? stableStringify(scope));
      return String(scope);
    }

    function statusCapabilityText(value) {
      if (value === true) return "已开启";
      if (value === false) return "已关闭";
      if (value === undefined || value === null) return "—";
      if (typeof value === "object") return stableStringify(value);
      return String(value);
    }

    // ── 0.5 批次 5 · B 线：状态页 auto 卡的展示口径 ─────────────────────────
    // 与 forgetting/auto.mjs 的 getAutoStatus / runAutoEvaluation DTO 字段一一
    // 对应；全部纯函数，只做格式化，不触碰数据、不做本地业务推断（权威在服务端）。
    var AUTO_MODES = ["off", "suggest", "auto"];
    var AUTO_MODE_LABELS = { off: "关闭", suggest: "建议", auto: "自动" };
    // 0.5 第三波 suggest 双通道：建议档不再「只出清单」——不自动执行，但允许
    // 手动确认后执行（逐条勾选「应用选中」或「一键全应用」）。
    function autoModeText(mode) {
      if (mode === "off") return "关闭（只记账，不评估）";
      if (mode === "suggest") return "建议（不自动执行，确认后执行）";
      if (mode === "auto") return "自动（评估后自动执行，可一键撤销）";
      if (mode === undefined || mode === null || mode === "") return "未知";
      return String(mode);
    }
    // 0.5 第三波：候选勾选复合 id（operationKind + 分隔符 + key）。分隔符用「|」：
    // topic key 是 markdown 文件名（Windows 文件名不允许 |），不会与 key 内容撞分隔符。
    function autoCandidatePickId(candidate) {
      return String((candidate && candidate.operationKind) || "") + "|" + String((candidate && candidate.key) || "");
    }
    function autoTimeText(iso) {
      if (typeof iso !== "string" || iso === "") return null;
      var ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return String(iso);
      return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
    }
    function autoEvaluatedByText(by) {
      if (by === "manual") return "手动（面板 / 命令行）";
      if (by === "human-turn") return "人类轮自动触发";
      if (by === "soft-watermark") return "软水位触发";
      return by ? String(by) : null;
    }
    function autoNextTriggerText(nextTrigger) {
      if (!nextTrigger || typeof nextTrigger !== "object") return "未知";
      var dueAt = autoTimeText(nextTrigger.dueAt);
      var hours = typeof nextTrigger.hoursRemaining === "number" ? nextTrigger.hoursRemaining : null;
      if (dueAt !== null) {
        return "下次评估窗口 " + dueAt + (hours !== null ? "（约 " + hours + " 小时后）" : "");
      }
      if (nextTrigger.softWatermarkArmed === true) return "软水位已就绪：下次人类轮即评估";
      return "等待触发窗口（自动评估只在人类轮进行）";
    }
    function autoTriggerText(trigger) {
      if (trigger === "manual") return "手动";
      if (trigger === "human-turn") return "人类轮";
      if (trigger === "soft-watermark") return "软水位";
      return trigger ? String(trigger) : "—";
    }
    function autoFuseReasonsText(fuse) {
      if (!fuse || !Array.isArray(fuse.reasons) || fuse.reasons.length === 0) return "";
      return fuse.reasons.map(function (reason) {
        var code = reason && reason.code ? String(reason.code) : "";
        var detail = reason && reason.detail ? String(reason.detail) : "";
        return (code !== "" ? "[" + code + "] " : "") + detail;
      }).join("；");
    }
    function autoOpKindText(kind) {
      if (kind === "archive-topic") return "归档";
      if (kind === "unarchive-topic") return "恢复";
      return kind ? String(kind) : "—";
    }
    function autoOpStatusText(status) {
      if (status === "applied") return "已执行";
      if (status === "skipped") return "已跳过";
      if (status === "failed") return "失败";
      return status ? String(status) : "—";
    }

    // ── S2-2：人设卡下拉的数据与选项工具 ────────────────────────────────────
    // getStatus 顶层 personas: string[]（由服务端从 dataRoot/persona/*.md 派生）。
    // 契约要求客户端容忍缺失/非数组/空串 → 一律按空数组处理；空列表时调用方
    // 保持手填输入框回退（不锁死、不崩）。
    function personaOptionsFrom(status) {
      var raw = status && typeof status === "object" ? status.personas : undefined;
      if (!Array.isArray(raw)) return [];
      var out = [];
      for (var i = 0; i < raw.length; i++) {
        var name = typeof raw[i] === "string" ? raw[i].trim() : "";
        if (name === "") continue;
        if (out.indexOf(name) >= 0) continue;
        out.push(name);
      }
      return out;
    }
    // 下拉选项：保证当前值在列表里（服务端列表可能滞后于已保存配置，别让
    // value 落空导致 select 显示空白）；列表为空时返回空数组。
    function personaSelectValues(options, current) {
      var list = Array.isArray(options) ? options.slice() : [];
      var value = typeof current === "string" ? current.trim() : "";
      if (value !== "" && list.indexOf(value) < 0) list.push(value);
      return list;
    }

    function occupancyText(used, limit) {
      var usedNum = typeof used === "number" && Number.isFinite(used) ? used : null;
      var limitNum = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : null;
      if (usedNum === null) return "—";
      if (limitNum === null) return usedNum + " 字符";
      var pct = Math.round((usedNum / limitNum) * 1000) / 10;
      return usedNum + " / " + limitNum + " 字符（" + pct + "%）";
    }

    function statusRow(label, value, hint) {
      return h("div", { className: "dshi_row" },
        h("span", { className: "dshi_hint", style: { minWidth: 132 } }, label),
        h("span", null, value),
        hint ? h("span", { className: "dshi_hint" }, hint) : null);
    }

    // ── P1-2：tab 级会话守卫（CandidatesTab 现成 mark/isStale 思路的本文件局部
    // 抽用；不新增全局、不改导出面）────────────────────────────────────────────
    // 六个数据 tab（Status / Memory / Graph / Topics / Flashbacks / Timeline）的
    // load 都是异步的：响应回来时若用户已切换会话，旧响应会把别的作用域的数据
    // 写进当前页。holder 由调用方用 useState 存一个可变对象（跨渲染持久、充当
    // ref 使用，不占渲染状态语义）；track() 在渲染体里调用（早于任何 load 发起，
    // 不依赖 effect 是否真的执行），mark() 给本次加载发戳，isStale() 判过期。
    function makeTabSessionGuard(props, holder) {
      // holder 缺失 / 非对象（宿主 flat-state 仿真里 state 下标可能与其他组件撞位，
      // 读到 null）时兜底：守卫只是丢失跨渲染记忆，不能让整卡崩掉。
      if (!holder || typeof holder !== "object") holder = { sessionId: props.sessionId, gen: 0 };
      var track = function () {
        if (holder.sessionId !== props.sessionId) {
          holder.sessionId = props.sessionId;
          holder.gen += 1;
        }
      };
      return {
        track: track,
        mark: function () {
          track();
          // origin 记闭包自己的 props.sessionId（不是 holder）：旧闭包的 props
          // 停在旧会话，即使 holder 已 gen+1 也能按 sessionId 判过期。
          return { sessionId: props.sessionId, gen: holder.gen };
        },
        isStale: function (origin) {
          return holder.sessionId !== origin.sessionId || holder.gen !== origin.gen;
        },
      };
    }

    // ── S4 统一分页（前端切片，每页 10 条；不新增后端分页参数） ────────────────
    // 五处列表（最近变更 / 专题索引导航 / 专题页 topic 列表 / 闪回从未命中 /
    // 时间线翻页）共用同一套页码条；单页时不渲染页码条（不添乱）。
    var LIST_PAGE_SIZE = 10;

    // rows 切片：返回 { items, total, totalPages, page }；page 越界自动钳回
    // 1..totalPages（列表刷新变短后旧页码不丢状态、不空白）。rows 非数组按空处理。
    // size 缺省沿用全局 LIST_PAGE_SIZE；闪回两列表传专属 FLASHBACK_PAGE_SIZE。
    function paginateRows(rows, page, size) {
      var pageSize = Number.isInteger(size) && size > 0 ? size : LIST_PAGE_SIZE;
      var list = Array.isArray(rows) ? rows : [];
      var totalPages = Math.max(1, Math.ceil(list.length / pageSize));
      var current = Math.min(Math.max(1, page || 1), totalPages);
      var start = (current - 1) * pageSize;
      return {
        items: list.slice(start, start + pageSize),
        total: list.length,
        totalPages: totalPages,
        page: current
      };
    }

    // 统一页码条：上一页 / 1..N 页码 / 下一页 / 页码提示。goTo(n) 收 1 起页码；
    // totalPages<=1 返回 null（调用方不渲染）。size 与 paginateRows 同口径。
    function pageBar(page, totalPages, goTo, busy, size) {
      var pageSize = Number.isInteger(size) && size > 0 ? size : LIST_PAGE_SIZE;
      var current = Math.min(Math.max(1, page || 1), Math.max(1, totalPages));
      if (!totalPages || totalPages <= 1) return null;
      var nums = [];
      for (var i = 1; i <= totalPages; i++) nums.push(i);
      return h("div", { className: "dshi_pageBar" },
        h("button", {
          className: "dshi_btn",
          disabled: Boolean(busy) || current <= 1,
          onClick: function () { goTo(current - 1); }
        }, "上一页"),
        nums.map(function (n) {
          return h("button", {
            key: n,
            className: "dshi_pageNum" + (n === current ? " dshi_pageNumOn" : ""),
            disabled: Boolean(busy) || n === current,
            onClick: function () { goTo(n); }
          }, String(n));
        }),
        h("button", {
          className: "dshi_btn",
          disabled: Boolean(busy) || current >= totalPages,
          onClick: function () { goTo(current + 1); }
        }, "下一页"),
        h("span", { className: "dshi_hint" },
          "第 " + current + " / " + totalPages + " 页（每页 " + pageSize + " 条）"));
    }

    // ── S4 脱敏：专题索引导航里的机器串（updated 时间戳 + rev shiori-r1.<token>）──
    // 例：`2026-11-05T09:56:36.451Z rev shiori-r1.eyJ...`——正文只留友好日期
    //（YYYY-MM-DD），原始串整体由调用方放进 title 属性（悬停可见、可排查）。
    // 纯函数：任何形状（null / 数字 / 非日期前缀）都不抛错，取不出日期返回 ""。
    function topicFriendlyDay(value) {
      var text = String(value === undefined || value === null ? "" : value);
      var hit = text.match(/^\s*(\d{4}-\d{2}-\d{2})/);
      return hit ? hit[1] : "";
    }

    // 行的原始机器串（updated 原文 + revision token 原文，rev 前缀与老 UI 口径一致）；
    // 只进 title 属性，绝不进正文文本树。字段缺失时返回能取到的部分（可能为空串）。
    function topicMachineText(row) {
      var updated = row && row.updated !== undefined && row.updated !== null ? String(row.updated) : "";
      var revision = row && row.revision !== undefined && row.revision !== null ? String(row.revision) : "";
      if (updated !== "" && revision !== "") return updated + " rev " + revision;
      if (updated !== "") return updated;
      if (revision !== "") return "rev " + revision;
      return "";
    }

    // ── F1b：语义召回只读状态 + 重建向量按钮 ─────────────────────────────
    // 数据源：getStatus.diagnostics.semantic（wire 的 diagnostics 块是
    // additionalProperties:true，服务端纯增量注入；客户端不做结构假设——
    // 任何字段缺失都按「—」渲染，绝不崩）。
    // 触发通道：executeTool 的保留名 semantic_rebuild（不是宿主工具，服务端
    // dispatchTool 内部拦截；单飞：重建中再点只返回进度快照）。
    // 进度：点击后本地起一个轮询循环（getStatus 每 1.5s），直到 rebuild 不在
    // running；会话切换由渲染体同步的 sessionId 镜像 ref 比对终止，组件卸载由
    // 挂载 effect 的 cleanup 置停（P1-1）。
    var SEMANTIC_REBUILD_TOOL = "semantic_rebuild";
    var REBUILD_POLL_MS = 1500;
    var SEMANTIC_PHASE_LABELS = {
      idle: "空闲",
      starting: "启动中…",
      running: "重建中",
      done: "已完成",
      error: "失败",
      aborted: "已中止（宿主停止）"
    };

    function semanticProviderText(semantic) {
      if (!semantic) return "—";
      if (semantic.provider === "local") return "本地模型（" + String(semantic.model || "?") + "）";
      if (semantic.provider === "api") return "外部接口（本期未实现）";
      if (semantic.provider === "none") return "未开启";
      return String(semantic.provider);
    }

    // semanticReadyText 在下方 S5 块定义（区分「模型已安装」与「向量已生成」）。

    function rebuildPhaseText(semantic, localProgress) {
      var rebuild = (semantic && semantic.rebuild) || {};
      var running = localProgress ? localProgress.running : rebuild.running;
      var phase = localProgress ? localProgress.phase : rebuild.phase;
      var label = SEMANTIC_PHASE_LABELS[phase] || String(phase || "—");
      if (phase === "running" || phase === "starting") {
        var total = typeof rebuild.total === "number" ? rebuild.total : (localProgress && localProgress.total);
        var done = typeof rebuild.done === "number" ? rebuild.done : (localProgress && localProgress.done);
        if (typeof total === "number" && total > 0) {
          return label + " " + (typeof done === "number" ? done : 0) + " / " + total + " 张";
        }
        return label;
      }
      if (phase === "error") {
        var err = (localProgress && localProgress.error) || rebuild.error || "未知错误";
        return label + "：" + err;
      }
      return label;
    }

    // ── S5：模型下载（「下载模型」按钮 + 进度 + 报错卡片）────────────────
    // 数据源：diagnostics.semantic.download（服务端单飞任务态，前端轮询既有
    // getStatus 读，不新增 RPC）+ diagnostics.semantic.modelDir / modelInstalled
    //（目录口径 = <dataRoot>/models，「未安装」时按钮高亮）。触发通道：
    // executeTool 保留名 semantic_download（不是宿主工具，服务端 dispatchTool
    // 内部拦截；args.cancel=true 协作取消）。源地址等含 URL 的文案一律由服务端
    // installHint 下发——bundle 里不写死任何 http 字面量。
    var SEMANTIC_DOWNLOAD_TOOL = "semantic_download";
    var DOWNLOAD_POLL_MS = 1500;
    var DOWNLOAD_PHASE_LABELS = {
      idle: "空闲",
      starting: "启动中…",
      downloading: "下载中",
      verifying: "校验中（维度与文件名）",
      done: "已完成",
      error: "失败",
      cancelled: "已取消（状态回到未就绪）"
    };

    function semanticReadyText(semantic) {
      if (!semantic || !semantic.enabled) return "—";
      if (semantic.ready === true) return "已就绪";
      // S5：模型文件已齐备但还没成功生成过向量——如实区分「模型在」与「向量在」。
      if (semantic.modelInstalled === true) return "已就绪（模型已安装，首次使用或重建后生成向量）";
      if (semantic.ready === false) return "未就绪（模型未安装，还没有成功生成过向量）";
      return "未知";
    }

    // MB 文案（保留 1 位小数；未知/0 → null 不显示假数字）。
    function downloadMbText(bytes) {
      if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
      return (bytes / 1048576).toFixed(1);
    }

    function downloadPhaseText(dl) {
      if (!dl || !dl.phase || dl.phase === "idle") return "—";
      var label = DOWNLOAD_PHASE_LABELS[dl.phase] || String(dl.phase);
      var parts = [];
      if (dl.phase === "downloading" || dl.phase === "verifying" || dl.phase === "starting") {
        if (dl.percent !== null && dl.percent !== undefined) parts.push(String(dl.percent) + "%");
        var loaded = downloadMbText(dl.loadedBytes);
        var total = downloadMbText(dl.totalBytes);
        if (loaded !== null && total !== null) parts.push(loaded + "MB / " + total + "MB");
        else if (loaded !== null) parts.push(loaded + "MB");
        if (typeof dl.filesTotal === "number" && dl.filesTotal > 0) {
          parts.push((typeof dl.filesDone === "number" ? dl.filesDone : 0) + "/" + dl.filesTotal + " 个文件");
        }
        if (dl.source) parts.push("源 " + dl.source);
      }
      if (dl.phase === "error" && dl.error) return label + "：" + dl.error;
      return parts.length > 0 ? label + "：" + parts.join(" · ") : label;
    }

    // ── F1b 语义召回卡（受控渲染，唯一实现）──────────────────────────────
    // 0.5 批次 13 · s2：状态页与设置页「向量召回」子页共用这一份渲染（同一批
    // data-role / 同一文案），状态与动作各自持有、互不共享——不许复制第二份
    // 实现，也不许两处同时挂载（各页面只渲染当前 tab 的内容）。
    // 传入的 model 字段：semantic / dlView / dlRunning / rebuildRunning /
    // rebuildProgress / manualDirDraft / dlUiError / copyFeedback / configScopeNow
    // + 动作回调 onStartDownload / onCancelDownload / onStartRebuild /
    // onManualDirChange / onSaveManualDir / onCopyInstallHint。
    function SemanticRecallCard(model) {
      var readOnly = Boolean(model.readOnly);
      var semantic = model.semantic;
      var dlView = model.dlView;
      var dlRunning = model.dlRunning;
      var rebuildRunning = model.rebuildRunning;
      var rebuildProgress = model.rebuildProgress;
      var manualDirDraft = model.manualDirDraft;
      var dlUiError = model.dlUiError;
      var copyFeedback = model.copyFeedback;
      var configScopeNow = model.configScopeNow;
      return h("div", { className: "dshi_card", "data-role": "semantic-recall" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "语义召回"),
          h("span", { className: "dshi_badge" + (semantic.enabled ? "" : " dshi_badgeDim") },
            semantic.enabled ? "已开启" : "未开启"),
          // S5 后续：按钮常显，未开启语义召回时禁用并给原因——早前按
          // semantic.enabled 整体不渲染，用户开了面板找不到「下载模型」入口，
          // 以为按钮丢了（实机反馈）。
          h("div", { className: "dshi_row" },
            h("button", {
              className: semantic.modelInstalled === false && !dlRunning && semantic.enabled
                ? "dshi_btn dshi_btnPrimary" : "dshi_btn",
              onClick: model.onStartDownload,
              disabled: dlRunning || !semantic.enabled || readOnly,
              title: readOnly ? "当前访问为只读，不能下载模型" : (semantic.enabled ? undefined : "先在插件设置里把语义召回（semantic.provider）改成 local 并重启 DSH")
            }, dlRunning ? "下载中…" : "下载模型"),
            dlRunning ? h("button", {
              className: "dshi_btn dshi_btnDanger",
              onClick: model.onCancelDownload,
              disabled: readOnly,
              title: readOnly ? "当前访问为只读" : undefined
            }, "取消") : null,
            h("button", {
              className: "dshi_btn",
              onClick: model.onStartRebuild,
              disabled: rebuildRunning || !semantic.enabled || readOnly,
              title: readOnly ? "当前访问为只读，不能重建向量" : (semantic.enabled ? undefined : "先在插件设置里把语义召回（semantic.provider）改成 local 并重启 DSH")
            }, rebuildRunning ? "重建中…" : "重建向量"),
            semantic.enabled ? null : h("span", { className: "dshi_hint" }, "语义召回未开启（provider=none），开启后才能下载模型"))),
        h("div", { className: "dshi_items" },
          statusRow("模型目录", semantic.modelDir ? String(semantic.modelDir) : "—",
            "模型跟数据根走（<dataRoot>/models）：升级插件、重装包都不用重下"),
          statusRow("模型文件", semantic.modelInstalled === true ? "已安装"
            : (semantic.modelInstalled === false ? (semantic.enabled ? "未安装（点「下载模型」获取）" : "未安装") : "—")),
          // S5：下载进度（一条 pipeline 拉多个文件，进度由服务端按 total 字节
          // 加权聚合、按 file 去重；这里只如实显示快照）。
          (dlView && dlView.phase && dlView.phase !== "idle" && dlView.phase !== "error")
            ? h(fragment, null,
                statusRow("下载进度", downloadPhaseText(dlView)),
                h("div", {
                  className: "dshi_bar",
                  role: "progressbar",
                  "aria-label": "模型下载进度",
                  "aria-valuemin": 0,
                  "aria-valuemax": 100,
                  "aria-valuenow": typeof dlView.percent === "number" ? dlView.percent : 0
                },
                  h("div", {
                    className: "dshi_barFill",
                    style: { width: (typeof dlView.percent === "number" ? dlView.percent : 0) + "%" }
                  })))
            : null,
          statusRow("提供方", semanticProviderText(semantic), "provider=" + String(semantic.provider != null ? semantic.provider : "—")),
          statusRow("就绪状态", semanticReadyText(semantic)),
          statusRow("已建向量数", semantic.vectors === null || semantic.vectors === undefined ? "—" : String(semantic.vectors) + " 张卡片"),
          statusRow("重建进度", rebuildPhaseText(semantic, rebuildProgress),
            rebuildProgress !== null && rebuildProgress.phase === "error" ? "可再次点击「重建向量」重试（增量续传，已完成的卡片不会重算）" : null),
          dlView && dlView.phase === "done"
            ? h("div", { className: "dshi_ok" }, "模型已就绪（已通过维度与文件校验）；点「重建向量」建立/更新索引。")
            : null,
          dlView && dlView.phase === "cancelled"
            ? h("div", { className: "dshi_hint" }, "下载已取消，状态回到未就绪；需要时可再次点「下载模型」。")
            : null,
          semantic.lastError
            ? h("div", { className: "dshi_error" }, "上次召回错误：" + String(semantic.lastError))
            : null),
        // S5：双源都失败的报错卡片——说明原因、手动目录输入框、可一键复制的
        // 安装提示词（含规范目录写法；URL 由服务端 installHint 下发）。
        // S2-5：缺可选依赖不是故障——卡片用中性 warn 样式（不再红色 ErrorBox），
        // 文案说明「可选能力、只影响语义召回、其余功能不受影响」。
        dlView && dlView.phase === "error"
          ? h("div", {
              className: dlView.code === "DOWNLOAD_DEPENDENCY_MISSING" ? "dshi_warn" : "dshi_error",
              "data-role": "download-error",
              "data-tone": dlView.code === "DOWNLOAD_DEPENDENCY_MISSING" ? "warn" : "error"
            },
              h("div", null, "模型下载失败：" + (dlView.error
                ? String(dlView.error)
                : "两个下载源都不可达。")),
              h("div", { className: "dshi_hint" },
                // S5 复审 P1 + 0.4 收账遗留 1：归因文案按服务端下发的 code 分
                // 三支（本地常量与语义层错误码同字符串）——缺依赖 / 依赖已装
                // 但加载失败 / 其余（网络）。加载失败支明确「不是网络问题」，
                // 不复用缺依赖那句（装依赖没用）。
                // S2-5：缺依赖支改为「可选能力缺失」口径——这是插件没装可
                // 选依赖，不是故障也不是网络问题；缺它只影响语义召回（向量
                // 检索），关键词召回、记忆读写等其他功能照常可用。
                dlView.code === "DOWNLOAD_DEPENDENCY_MISSING"
                  ? "这不是插件故障：@huggingface/transformers 是可选依赖（未随插件包安装），缺它只影响语义召回（向量检索），关键词召回与其他记忆功能都不受影响。想要语义召回时，可在插件目录执行 npm i @huggingface/transformers 后重试，或用下方任一方式手动安装："
                  : dlView.code === "DOWNLOAD_RUNTIME_LOAD_FAILED"
                    ? "可选依赖已安装但加载失败（不是网络问题）：单纯 npm i @huggingface/transformers 不一定解决问题，请按上方错误信息处理，或用下方任一方式手动安装："
                    : "两个下载源都失败通常是网络原因（镜像 / 官方源均不可达，或代理未开）。请检查网络后点「下载模型」重试，或用下方任一方式手动安装："),
              h("div", { className: "dshi_hint" },
                "也可以手动指定已备好的模型缓存目录（目录结构必须是 <缓存根>/<org>/<model>/，保存后重新点「下载模型」即可，已存在的文件不会重下）："),
              h("div", { className: "dshi_row" },
                h("input", {
                  className: "dshi_input",
                  value: manualDirDraft,
                  placeholder: "例如 /data/hf-cache（其下有 Xenova/bge-small-zh-v1.5）",
                  disabled: readOnly,
                  onChange: function (event) { if (!readOnly) model.onManualDirChange(event.target.value); }
                }),
                h("button", {
                  className: "dshi_btn",
                  onClick: model.onSaveManualDir,
                  disabled: !configScopeNow || readOnly,
                  title: readOnly ? "当前访问为只读，不能修改模型目录" : undefined
                }, "保存目录")),
              configScopeNow ? null
                : h("div", { className: "dshi_hint" },
                    "设置命名空间不可用（configForms 缺席）：无法在此保存目录，请在宿主插件配置页设置 semantic.local.cacheDir。"),
              ErrorBox(dlUiError),
              dlView.installHint ? h("pre", { className: "dshi_pre" }, String(dlView.installHint)) : null,
              dlView.installHint ? h("div", { className: "dshi_row" },
                h("button", { className: "dshi_btn", onClick: model.onCopyInstallHint }, "复制安装提示词"),
                copyFeedback ? h("span", { className: "dshi_hint" }, copyFeedback) : null)
                : null)
          : null);
    }

    function StatusTab(props) {
      // 0.5-13-4：同一组件按 view 拆两处落地（评审口径：概览页只读，写操作全在
      // 专题整理页）。"overview"=只读部分；"organize"=写操作部分（作为
      // CandidatesTab 的顶部子块渲染）；缺省 "all" 保留旧直挂行为（仅测试直挂用，
      // 壳层永远显式传值）。
      // 0.5.0 转正追加 "danger"：只渲染「卸载并清除数据」一块，挂到设置页「数据与卸载」子页。
      // 新版自动整理页只复用遗忘归档配置和评估动作。
      var statusView = ["auto", "overview", "organize", "danger"].includes(props.view) ? props.view : "all";
      var showReadonly = statusView === "overview" || statusView === "all";
      var showWrites = statusView !== "overview";
      var state = useState(null);
      var status = state[0];
      var setStatus = state[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      // F1b：重建进度本地快照（null = 未在本次点击的轮询周期内；显示回落到
      // diagnostics.semantic.rebuild）。挂在既有 state 之后，不改变既有下标。
      var rebuildState = useState(null);
      var rebuildProgress = rebuildState[0];
      var setRebuildProgress = rebuildState[1];
      // P1-2：本 tab 的会话守卫 holder（新 state 一律追加在既有 state 之后）。
      var tabGuardState = useState({ sessionId: props.sessionId, gen: 0 });
      var tabGuard = makeTabSessionGuard(props, tabGuardState[0]);
      tabGuard.track(); // 每次渲染同步：会话一换，在途响应即刻过期
      // S1 启用入口（0.4）：configurationState 为 needs-persona / needs-active 时
      // 渲染初始化卡。新 state 一律追加在既有 state 之后（老测试 states 下标不变）。
      var personaDraftState = useState("");
      var personaDraft = personaDraftState[0];
      var setPersonaDraft = personaDraftState[1];
      var enableBusyState = useState(false);
      var enableBusy = enableBusyState[0];
      var setEnableBusy = enableBusyState[1];
      var enableErrorState = useState(null);
      var enableError = enableErrorState[0];
      var setEnableError = enableErrorState[1];
      // ── 0.5 批次 4 · C 线：整理向导（首启引导 + 纯规则候选组）────────────────
      // 新 state 一律追加在既有 state 之后（老测试 states 下标不变）。
      // ob：null=未载入 | {loading,error,data}——onboardingPreview 状态模式 DTO
      //（needed/reason/markedKind/counts/flag/proposal 由服务端五态判定给出）。
      var obState = useState(null);
      var ob = obState[0];
      var setOb = obState[1];
      // 向导草稿：null=未编辑 | {groups:[{key,title,members,defaultRetention,
      // overrides,skipped}]}——由规则提案深拷贝；改名/合并/跳过/逐条 retention
      // 全部就地改草稿，预览与应用都以草稿构建 payload。
      var obDraftState = useState(null);
      var obDraft = obDraftState[0];
      var setObDraft = obDraftState[1];
      // 预览结果：null | {loading,error,data}——预览模式 DTO（preview 块含
      // l1Preview / historical / coolingCandidates / diff / hash）。
      var obPreviewState = useState(null);
      var obPreview = obPreviewState[0];
      var setObPreview = obPreviewState[1];
      // 应用二次确认（就地展开确认行，不弹窗）与忙/错。
      var obConfirmState = useState(false);
      var obConfirm = obConfirmState[0];
      var setObConfirm = obConfirmState[1];
      var obBusyState = useState(false);
      var obBusy = obBusyState[0];
      var setObBusy = obBusyState[1];
      var obErrorState = useState(null);
      var obError = obErrorState[0];
      var setObError = obErrorState[1];
      // 服务端降级告警（R8/P2-7）：apply/mark 的标记位写盘失败会随回执出 warning
      //（数据已落地/或 dismissedAt 未写），必须渲染出来并注明可重试，否则用户
      // 只看到「点了没反应」。
      var obWarningState = useState(null);
      var obWarning = obWarningState[0];
      var setObWarning = obWarningState[1];
      // P1-1（重建轮询串会话）：当前 sessionId 的镜像 ref——渲染体同步，轮询每轮
      // 与发起时的 sid 比对。旧实现比对创建闭包里的 props.sessionId，props 对象
      // 不随重渲染更新，切换会话后比对恒等、轮询永不停止。pollAliveRef 由挂载
      // effect 置真、cleanup 置假，组件卸载即停，不依赖会话切换。
      var sidRef = useRef(props.sessionId);
      sidRef.current = props.sessionId;
      var pollAliveRef = useRef(false);
      useEffect(function () {
        pollAliveRef.current = true;
        return function () { pollAliveRef.current = false; };
      }, []);
      var load = async function () {
        var origin = tabGuard.mark();
        setError(null);
        try {
          var result = await props.dsh.call("getStatus", props.sessionId, {});
          if (tabGuard.isStale(origin)) return; // P1-2：会话已切换，丢弃旧响应
          setStatus(result);
          if (statusView === "auto" && props.refreshStatus && result?.diagnostics?.directoryVersion) props.refreshStatus(result);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setStatus(null); if (!reportSessionUnavailable(e, props, setError)) setError(e);
        }
      };
      useEffect(function () { load(); }, [props.sessionId]);
      // ── 0.5 批次 4 · C 线：整理向导取数与动作 ─────────────────────────────
      // 触发口径在服务端（needsOnboarding 五态）：面板只按 needed / dismissed
      // 决定卡片形态，不做本地推断。取数失败不占状态页版面（shadow / 未启动等
      // 场景服务端返回 UNSUPPORTED 属预期——向导是增量引导，不出错提示框）。
      var loadOnboarding = async function () {
        if (statusView === "auto") return;
        var origin = tabGuard.mark();
        setOb({ loading: true, error: null, data: null });
        try {
          var result = await props.dsh.call("onboardingPreview", props.sessionId, {});
          if (tabGuard.isStale(origin)) return; // 会话已切换，丢弃旧响应
          setOb({ loading: false, error: null, data: result });
          setObDraft(obDraftOf(result && result.proposal ? result.proposal : null));
          setObPreview(null);
          setObConfirm(false);
          // 注意：这里不清 obWarning——apply/mark 动作内部的刷新（loadOnboarding）
          // 必须保留刚从回执里取出的降级告警，否则 warning 永远渲染不出来
          //（R8/P2-7 的教训）。清空只发生在各动作入口。
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setOb({ loading: false, error: e, data: null });
        }
      };
      useEffect(function () { loadOnboarding(); }, [props.sessionId]);
      // R5（评审二轮）：切会话清降级告警——A 会话的自愈/写失败告警不得串味到
      // B 会话（动作内刷新仍保留告警：清空只挂会话变化）。
      useEffect(function () { setObWarning(null); }, [props.sessionId]);
      // 规则提案 → 可编辑草稿（深拷贝；overrides 克隆为普通对象；skipped=false）。
      var obDraftOf = function (proposal) {
        if (!proposal || !Array.isArray(proposal.groups) || proposal.groups.length === 0) return null;
        return {
          groups: proposal.groups.map(function (g) {
            return {
              key: String(g.key),
              title: String(g.title),
              summary: g.summary || "",
              members: Array.isArray(g.members) ? g.members.slice() : [],
              defaultRetention: g.defaultRetention === "historical" ? "historical" : "standing",
              overrides: Object.assign({}, g.overrides || {}),
              skipped: false,
            };
          }),
          ungrouped: Array.isArray(proposal.ungrouped) ? proposal.ungrouped.slice() : [],
        };
      };
      // 草稿 → 提案 payload：跳过组的成员并入 ungrouped；一个有效组都不剩时
      // 返回 null（预览/应用按钮禁用 + 提示）。
      var obPayloadOf = function (draft) {
        if (!draft) return null;
        var groups = [];
        var ungrouped = (draft.ungrouped || []).slice();
        (draft.groups || []).forEach(function (g) {
          if (g.skipped) {
            ungrouped = ungrouped.concat(g.members);
            return;
          }
          groups.push({
            key: String(g.key),
            title: String(g.title),
            ...(g.summary && g.summary.trim() ? { summary: g.summary.trim() } : {}),
            members: g.members.slice(),
            defaultRetention: g.defaultRetention,
            overrides: Object.assign({}, g.overrides || {}),
          });
        });
        if (groups.length === 0) return null;
        return { groups: groups, ungrouped: ungrouped };
      };
      // R2/P1：草稿一经编辑，旧预览立即作废（obPreview 存的 hash 绑定的是
      // 预览时的草稿内容；编辑后继续用旧 hash 应用必然 REVISION_CONFLICT，
      // 「请先生成预览」守卫也因 obPreview 未清而永不触发）。三个编辑器统一
      // 走 invalidatePreview：清预览与确认行，按钮文案回到「生成预览」。
      var invalidatePreview = function () {
        setObPreview(null);
        setObConfirm(false);
      };
      // 就地改草稿：组字段（title/defaultRetention/skipped）。
      var obSetGroupField = function (index, field, value) {
        setObDraft(function (prev) {
          if (!prev) return prev;
          var groups = prev.groups.map(function (g, i) {
            if (i !== index) return g;
            var next = Object.assign({}, g);
            next[field] = value;
            return next;
          });
          return Object.assign({}, prev, { groups: groups });
        });
        invalidatePreview();
      };
      // 就地改草稿：逐条 retention override（"" = 清除，回跟随组默认）。
      var obSetMemberOverride = function (groupIndex, member, value) {
        setObDraft(function (prev) {
          if (!prev) return prev;
          var groups = prev.groups.map(function (g, i) {
            if (i !== groupIndex) return g;
            var next = Object.assign({}, g, { overrides: Object.assign({}, g.overrides || {}) });
            if (value === "") delete next.overrides[member];
            else next.overrides[member] = value;
            return next;
          });
          return Object.assign({}, prev, { groups: groups });
        });
        invalidatePreview();
      };
      // 合并：把第 index 组并入第 index-1 组（成员与 overrides 随迁，组消失）。
      var obMergeUp = function (index) {
        setObDraft(function (prev) {
          if (!prev || index <= 0 || index >= prev.groups.length) return prev;
          var groups = prev.groups.map(function (g) {
            return Object.assign({}, g, { members: g.members.slice(), overrides: Object.assign({}, g.overrides || {}) });
          });
          var target = groups[index - 1];
          var source = groups[index];
          source.members.forEach(function (m) {
            if (target.members.indexOf(m) === -1) target.members.push(m);
            if (source.overrides[m] !== undefined) target.overrides[m] = source.overrides[m];
          });
          groups.splice(index, 1);
          return Object.assign({}, prev, { groups: groups });
        });
        invalidatePreview();
      };
      // 预览（零写入）：按当前草稿出「目标组布局投影 / historical / 冷却候选」预览。
      var obPreviewRun = async function () {
        var payload = obPayloadOf(obDraft);
        if (payload === null) {
          setObError("全部候选组都被跳过：至少保留一个组才能预览 / 应用。");
          return;
        }
        var origin = tabGuard.mark();
        setObBusy(true);
        setObError(null);
        setObPreview({ loading: true, error: null, data: null });
        try {
          var result = await props.dsh.call("onboardingPreview", props.sessionId, { proposal: payload });
          if (tabGuard.isStale(origin)) return;
          setObPreview({ loading: false, error: null, data: result });
          setObConfirm(false);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setObPreview({ loading: false, error: null, data: null });
          setObError(e);
        } finally {
          setObBusy(false);
        }
      };
      // 应用（二次确认后调用；服务端 hash 绑定 + confirmed:true + operationId 幂等）。
      // R8/P2-7：回执 warning（标记位写盘失败等降级）必须渲染并注明可重试。
      var obApplyRun = async function () {
        var payload = obPayloadOf(obDraft);
        var previewData = obPreview !== null && obPreview.data ? obPreview.data : null;
        if (payload === null || previewData === null || !previewData.preview) {
          setObError("请先生成预览，再确认应用。");
          return;
        }
        var origin = tabGuard.mark();
        setObBusy(true);
        setObError(null);
        setObWarning(null);
        try {
          var receipt = await props.dsh.call("onboardingApply", props.sessionId, {
            proposal: payload,
            hash: previewData.preview.hash,
            operationId: newId(),
            confirmed: true,
          });
          if (tabGuard.isStale(origin)) return;
          setObPreview(null);
          setObConfirm(false);
          await loadOnboarding(); // 标记位与五态刷新（completedAt 生效 → 卡片收起）
          await load(); // 占用/状态一并刷新
          // warning 在刷新之后置位：loadOnboarding 不清 warning，保证渲染。
          // R4（评审二轮）：逐字渲染服务端 warning，不加一刀切后缀——healed 与
          // 写失败语义不同、文案在服务端按语义分支，客户端承诺做不到的事只会
          // 误导（如「重试同一操作」在卡片收起后没有入口）。
          if (receipt && receipt.warning) {
            setObWarning(String(receipt.warning));
          }
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setObError(e);
        } finally {
          setObBusy(false);
        }
      };
      // 「以后再说」：写 dismissedAt（带当前提案 hash 供标记位比对），卡片收起。
      var obDismiss = async function () {
        var hash = ob !== null && ob.data && ob.data.proposal ? ob.data.proposal.hash : null;
        var origin = tabGuard.mark();
        setObBusy(true);
        setObError(null);
        setObWarning(null);
        try {
          var receipt = await props.dsh.call("onboardingMark", props.sessionId, hash ? { dismiss: true, hash: hash } : { dismiss: true });
          if (tabGuard.isStale(origin)) return;
          await loadOnboarding();
          if (receipt && receipt.warning) {
            setObWarning(String(receipt.warning));
          }
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setObError(e);
        } finally {
          setObBusy(false);
        }
      };
      // 「重新开始」：清 dismissedAt（completedAt 不动），向导恢复可触发态。
      var obRestart = async function () {
        var origin = tabGuard.mark();
        setObBusy(true);
        setObError(null);
        setObWarning(null);
        try {
          var receipt = await props.dsh.call("onboardingMark", props.sessionId, { restart: true });
          if (tabGuard.isStale(origin)) return;
          await loadOnboarding();
          if (receipt && receipt.warning) {
            setObWarning(String(receipt.warning));
          }
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setObError(e);
        } finally {
          setObBusy(false);
        }
      };
      var semantic = status && status.diagnostics && typeof status.diagnostics === "object" && !Array.isArray(status.diagnostics)
        ? (status.diagnostics.semantic && typeof status.diagnostics.semantic === "object" ? status.diagnostics.semantic : null)
        : null;
      var rebuildRunning = rebuildProgress !== null && rebuildProgress.running === true;
      // 「重建向量」：后台分批补（服务端每批 20 张、批间让出事件循环），进度
      // 写在 diagnostics.semantic.rebuild，这里轮询读取并原地显示。会话切换
      // （sidRef 镜像比对）与卸载（pollAliveRef cleanup）都会停轮询（P1-1）。
      var startRebuild = async function () {
        if (!semantic || !semantic.enabled || rebuildRunning) return;
        var sid = props.sessionId;
        setRebuildProgress({ running: true, phase: "starting", done: 0, total: null, error: null });
        try {
          await props.dsh.call("executeTool", sid, { name: SEMANTIC_REBUILD_TOOL, args: {} });
        } catch (e) {
          // 只读态 / 未开启语义 / 服务端拒绝：中文错误 + 可重试（按钮回到可点）。
          setRebuildProgress({ running: false, phase: "error", error: (e && e.message) ? String(e.message) : String(e) });
          return;
        }
        // P1#6：轮询骨架改走公共 pollStatus（原内联 for(;;) 已上移为模块级唯一
        // 实现）；alive / 终态判定 / 错误文案按原样留在回调里，行为等价。
        await pollStatus({
          dsh: props.dsh,
          sid: sid,
          intervalMs: REBUILD_POLL_MS,
          // P1-1：每轮比对镜像 ref（渲染体同步的当前会话）；组件已卸载（cleanup
          // 置假）同样停轮询。读闭包里的 props 判断不出会话切换，这里必须走 ref。
          alive: function () { return pollAliveRef.current && sidRef.current === sid; },
          extract: function (fresh) {
            return fresh && fresh.diagnostics && fresh.diagnostics.semantic ? fresh.diagnostics.semantic : null;
          },
          setStatus: setStatus,
          onSample: function (semantic) {
            var rebuild = semantic.rebuild || {};
            setRebuildProgress({
              running: rebuild.running === true,
              phase: rebuild.phase || "running",
              done: rebuild.done,
              total: rebuild.total,
              error: rebuild.error || null,
            });
            return rebuild.running !== true; // done / error / aborted：结束轮询，显示回落到 diagnostics
          },
          onError: function (e) {
            setRebuildProgress({ running: false, phase: "error", error: (e && e.message) ? "进度查询失败：" + String(e.message) : String(e) });
          },
        });
      };
      var occupancy = (status && status.occupancy) || {};
      var capabilities = status && status.capabilities && typeof status.capabilities === "object" ? status.capabilities : null;
      var startedFlag = status && status.diagnostics && typeof status.diagnostics === "object" && !Array.isArray(status.diagnostics)
        ? status.diagnostics.started : undefined;
      // ── S1 启用入口（0.4）─────────────────────────────────────────────────
      // configurationState 三态由服务端给出（前端不再自行推断）：
      //   needs-persona = 人设卡未指定（最优先）→ 输入框 + 「保存人设卡」；
      //   needs-active  = 人设卡已配置但 mode 非 active → 「启用记忆」按钮；
      //   configured    = 已配置且 active，本卡不渲染。
      var diagnosticsObj = status && status.diagnostics && typeof status.diagnostics === "object" && !Array.isArray(status.diagnostics)
        ? status.diagnostics : null;
      var configurationState = diagnosticsObj && typeof diagnosticsObj.configurationState === "string"
        ? diagnosticsObj.configurationState : undefined;
      var needsPersona = configurationState === "needs-persona";
      var needsActive = configurationState === "needs-active";
      // 设置命名空间（宿主 configForms）：缺席（旧宿主 / 无 ctx 的合成测试）时
      // 启用卡只回显服务端诊断，不出写入口（按钮禁用 + 一行说明）。
      var readConfigScope = function () {
        try {
          return props.dsh && typeof props.dsh.configScope === "function" ? props.dsh.configScope() : undefined;
        } catch (error) { return undefined; }
      };
      var configScopeNow = readConfigScope();
      var configValueNow = (function () {
        try {
          var snap = configScopeNow && typeof configScopeNow.getSnapshot === "function" ? configScopeNow.getSnapshot() : null;
          return snap && snap.status === "ready" && snap.value && typeof snap.value === "object" ? snap.value : null;
        } catch (error) { return null; }
      })();
      // 生效卡名：输入框草稿优先，空则回退当前配置值（needs-active 的服务端定义
      // 即「人设卡已配置」，配置里必有非空卡名可回退）。
      var configPersona = configValueNow && typeof configValueNow.defaultPersona === "string" ? configValueNow.defaultPersona : "";
      var effectivePersona = String(personaDraft ?? "").trim() || configPersona;
      var personaMissing = effectivePersona === "";
      // S2-2：人设卡下拉选项来自 getStatus.personas；列表为空（或旧宿主没这字段）
      // 时退回手填输入框，绝不锁死（契约：缺失/非数组按空数组处理）。
      var personaOptions = personaOptionsFrom(status);
      var enablePersonaValue = personaDraft !== "" ? String(personaDraft) : configPersona;
      var enablePersonaOptionList = personaSelectValues(personaOptions, enablePersonaValue);
      // 服务端 diagnostics 解析出的两个根只做回显确认（不写入配置——服务端只读派生）。
      var dataRootEcho = diagnosticsObj && diagnosticsObj.dataRoot !== undefined && diagnosticsObj.dataRoot !== null ? String(diagnosticsObj.dataRoot) : "—";
      var stateRootEcho = diagnosticsObj && diagnosticsObj.stateRoot !== undefined && diagnosticsObj.stateRoot !== null ? String(diagnosticsObj.stateRoot) : "—";
      // rootsSource 是对象 {dataRoot:"explicit"|"default", stateRoot:...}（校验在
      // src/plugin/scope.mjs），按字段拼显示；非对象/缺失回退 —，绝不 String 化
      // 整个对象（0.4 审查 P0#1：对象被 String 化后渲染成对象退化占位文本）。
      var rootsSourceEcho = (function () {
        var src = diagnosticsObj ? diagnosticsObj.rootsSource : undefined;
        if (!src || typeof src !== "object") return "—";
        var dataRoot = typeof src.dataRoot === "string" && src.dataRoot !== "" ? src.dataRoot : "—";
        var stateRoot = typeof src.stateRoot === "string" && src.stateRoot !== "" ? src.stateRoot : "—";
        return "dataRoot=" + dataRoot + " / stateRoot=" + stateRoot;
      })();
      // activate=true →「完成配置并启用」（needs-persona 首装）：一次性写 mode /
      // allowActive / defaultPersona 三个键（不多不少），点一次即落 configured；
      // activate=false →「启用记忆」（needs-active）：只写 mode / allowActive 两个键
      // ——该态下服务端必已有非空 defaultPersona，卡名只回显不改写，不得越态顺手改默认卡。
      // 绝不写 dataRoot / stateRoot / 其他键（settings 未知键会被服务端校验拒绝）。
      var enableSave = async function (activate) {
        var scope = readConfigScope();
        if (!scope || typeof scope.mutate !== "function") {
          setEnableError({ code: "shiori/ui-unsupported", message: "设置命名空间不可用（configForms 缺席），无法在面板里保存 / 启用；请在宿主插件配置页手动设置。" });
          return;
        }
        if (activate && effectivePersona === "") {
          setEnableError({ code: "shiori/ui-persona-required", message: "请先填写非空的默认人设卡名，再完成配置并启用。" });
          return;
        }
        var ops = [
          { op: "set", path: ["mode"], value: "active" },
          { op: "set", path: ["allowActive"], value: true }
        ];
        if (activate) ops.push({ op: "set", path: ["defaultPersona"], value: effectivePersona });
        // 与选卡 / 工作区默认卡同口径（评审 attempt-3 阻塞 B、attempt-4 阻塞 1）：
        // mutate 返回 applied=false 或抛错都算未成功——重读快照换 revision 重试
        // 恰一次（首次结果先落变量，只有 !==true 才再 attempt 一次；第二次仍
        // !==true 直接报 shiori/ui-enable-conflict，绝无第三次调用）。
        var attempt = function () {
          var snap = scope.getSnapshot();
          if (!snap || snap.status !== "ready" || !snap.value || typeof snap.value !== "object" || snap.revision === undefined || snap.revision === null) {
            var bad = new Error("设置快照不可用（status=" + String(snap && snap.status) + "）。");
            bad.code = "shiori/ui-scope";
            throw bad;
          }
          return scope.mutate(ops, snap.revision);
        };
        setEnableBusy(true);
        setEnableError(null);
        try {
          // P1#6：CAS 重试改走公共 casMutate（原内联两段 try/catch 已上移为
          // 模块级唯一实现）；mutate 恰 ≤2 次、conflict 文案 / code / cause
          // 挂载与原实现逐字等价。
          await casMutate(attempt, "shiori/ui-enable-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），已重试一次仍未成功；请再点一次。"
              + (ctx.lastMessage !== "" ? "（最近错误：" + ctx.lastMessage + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(scope); } });
          await load(); // 成功后刷新状态卡（configurationState 走向下一态 / configured）
        } catch (e) {
          setEnableError({ code: (e && e.code) || "shiori/ui-enable", message: "启用失败：" + ((e && e.message) || String(e)) + causeNoteOf(e) });
        } finally {
          setEnableBusy(false);
        }
      };
      // 首帧回填：把当前配置的卡名填进输入框（真实宿主 effect 可执行；合成测试里
      // effect 不自动跑，由 enableSave 的 effectivePersona 回退逻辑兜底）。
      useEffect(function () {
        if (personaDraft === "" && configPersona !== "") setPersonaDraft(configPersona);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      // ── S5：模型下载 ──────────────────────────────────────────────────────
      // 新 state 一律追加在既有 state 之后（老测试 states 下标不变）：
      // dlProgress = 本地进度快照（null = 不在本次轮询周期内，显示回落到
      // diagnostics.semantic.download——面板重开时直接看到服务端在跑的任务）；
      // manualDirDraft = 报错卡片里「手动指定模型目录」输入框草稿；
      // dlUiError / copyFeedback = 保存目录失败 / 复制提示词的一次性反馈。
      var dlProgressState = useState(null);
      var dlProgress = dlProgressState[0];
      var setDlProgress = dlProgressState[1];
      var manualDirState = useState("");
      var manualDirDraft = manualDirState[0];
      var setManualDirDraft = manualDirState[1];
      var dlUiErrorState = useState(null);
      var dlUiError = dlUiErrorState[0];
      var setDlUiError = dlUiErrorState[1];
      var copyFeedbackState = useState(null);
      var copyFeedback = copyFeedbackState[0];
      var setCopyFeedback = copyFeedbackState[1];
      // ── 0.4 S6「卸载并清除数据」危险按钮（新 state 追加在既有 state 之后，
      // 老测试 states 下标不变）：stage=null 隐藏确认框 / "confirm" 展开；
      // 二次确认必须输入 dataRoot 原文（逐字符相等），不一致时不发 RPC
      // （按钮禁用 + 处理函数双重拦截，不依赖任何一种单防线）。
      var destroyStageState = useState(null);
      var destroyStage = destroyStageState[0];
      var setDestroyStage = destroyStageState[1];
      var destroyDraftState = useState("");
      var destroyDraft = destroyDraftState[0];
      var setDestroyDraft = destroyDraftState[1];
      var destroyBusyState = useState(false);
      var destroyBusy = destroyBusyState[0];
      var setDestroyBusy = destroyBusyState[1];
      var destroyErrorState = useState(null);
      var destroyError = destroyErrorState[0];
      var setDestroyError = destroyErrorState[1];
      var destroyDoneState = useState(null);
      var destroyDone = destroyDoneState[0];
      var setDestroyDone = destroyDoneState[1];
      // ── 0.5 批次 4 · B 线：状态页「冷热分布」卡片（新 state 追加在既有 state
      // 之后，老测试 states 下标不变）。数据：getTemperatureSettings（参数视图）
      // + simulateTemperature({params: 当前值}) 的 base.tiers；任一失败整卡静默
      // 隐藏（shadow / 未启动属预期，不是错误）。
      var tempStatusState = useState(null); // null | {error, settings, sim}
      var tempStatus = tempStatusState[0];
      var setTempStatus = tempStatusState[1];
      useEffect(function () {
        if (statusView === "auto") return;
        var cancelled = false;
        (async function () {
          try {
            var settingsDto = await props.dsh.call("getTemperatureSettings", props.sessionId, {});
            if (cancelled) return;
            var params = settingsDto && settingsDto.current && typeof settingsDto.current === "object" ? settingsDto.current : null;
            if (params === null) { setTempStatus({ error: "no-current", settings: null, sim: null }); return; }
            var sim = null;
            try {
              sim = await props.dsh.call("simulateTemperature", props.sessionId, { params: params });
            } catch (e) {
              sim = null; // shadow / 未启动：不展示回放，但参数视图仍可展示
            }
            if (!cancelled) setTempStatus({ error: null, settings: settingsDto, sim: sim });
          } catch (e) {
            if (!cancelled) setTempStatus({ error: (e && e.message) || String(e), settings: null, sim: null });
          }
        })();
        return function () { cancelled = true; };
      }, [props.sessionId]);
      // ── 0.5 批次 5 · B 线：状态页「记忆整理」auto 卡（新 state 追加在既有 state
      // 之后，老测试 states 下标不变）。数据：getAutoStatus（模式 / 上次评估 /
      // 下次触发 / 保护期 / 最近 run）；动作三件套：立即评估（runAutoEvaluation，
      // 只读回放 + 记账评估锚）、执行本轮（applyAutoChanges，仅 mode=auto，
      // 服务端重新评估后逐条执行、operationId 幂等）、一键撤销（undoAutoRun，
      // 按 runId 回滚该轮变更，重复撤销幂等）。取数失败整卡静默隐藏（shadow /
      // 未启动 / 遗忘模块未开启属预期，与冷热分布卡同口径）。
      var autoStatusState = useState(null); // null | {loading,error,data}
      var autoStatus = autoStatusState[0];
      var setAutoStatus = autoStatusState[1];
      var autoEvalState = useState(null); // null | {loading,error,data}
      var autoEval = autoEvalState[0];
      var setAutoEval = autoEvalState[1];
      var autoApplyState = useState(null); // null | {busy,error,data}
      var autoApply = autoApplyState[0];
      var setAutoApply = autoApplyState[1];
      var autoUndoState = useState(null); // null | {busy,runId,error,data}
      var autoUndo = autoUndoState[0];
      var setAutoUndo = autoUndoState[1];
      var autoModeBusyState = useState(false);
      var autoModeBusy = autoModeBusyState[0];
      var setAutoModeBusy = autoModeBusyState[1];
      var autoModeErrorState = useState(null);
      var autoModeError = autoModeErrorState[0];
      var setAutoModeError = autoModeErrorState[1];
      // 刚写入但服务端尚未回读到的模式（宿主热提交前 getAutoStatus 仍回旧值）：
      // 渲染「已写入配置；服务端尚未生效」提示，服务端回读到即清空。
      var autoModePendingState = useState(null);
      var autoModePending = autoModePendingState[0];
      var setAutoModePending = autoModePendingState[1];
      var autoConfirmState = useState(false); // 「执行本轮」的就地二次确认行
      var autoConfirm = autoConfirmState[0];
      var setAutoConfirm = autoConfirmState[1];
      // 0.5 第三波 suggest 双通道：确认行由哪条执行入口打开（"selected"=应用选中 /
      // "all"=一键全应用；null=确认行关闭）。两个入口共用同一条确认行，确认按钮按
      // 通道组装 payload（selected → selection: 选中项数组；all → selection: null）。
      var autoConfirmChannelState = useState(null);
      var autoConfirmChannel = autoConfirmChannelState[0];
      var setAutoConfirmChannel = autoConfirmChannelState[1];
      // 0.5 第三波：勾选中的候选复合 id 清单（autoCandidatePickId 口径）。默认全选：
      // 每轮新评估回包到达时重置为全选（runAutoEval 成功路径统一收口）。
      var autoPicksState = useState([]);
      var autoPicks = autoPicksState[0];
      var setAutoPicks = autoPicksState[1];
      // 0.5.0 转正：遗忘模块（forgetting.enabled）开关卡的状态。追加在 StatusTab
      // 既有 useState 末尾，老测试按位预置的 states 下标全部不变。
      var forgetEnableState = useState({ busy: false, error: null, done: false, pendingRestart: false });
      var forgetEnable = forgetEnableState[0] || {};
      var setForgetEnable = forgetEnableState[1];
      var loadAutoStatus = async function () {
        var cfg = statusView === "auto" ? forgettingConfigNow() : null;
        if (cfg?.ready && !cfg.enabled) {
          setAutoStatus(null);
          return null;
        }
        var origin = tabGuard.mark();
        setAutoStatus({ loading: true, error: null, data: null });
        try {
          var result = await props.dsh.call("getAutoStatus", props.sessionId, {});
          if (tabGuard.isStale(origin)) return null; // 会话已切换，丢弃旧响应
          setAutoStatus({ loading: false, error: null, data: result });
          // 服务端已回读到刚写入的模式 → pending 提示收口（含手动「刷新」路径，
          // 不只挂在 setAutoMode 里：刷新按钮也要能清掉 pending）。
          setAutoModePending(function (prev) {
            return prev !== null && result && result.mode === prev ? null : prev;
          });
          return result;
        } catch (e) {
          if (tabGuard.isStale(origin)) return null;
          setAutoStatus({ loading: false, error: e, data: null });
          return null;
        }
      };
      useEffect(function () { loadAutoStatus(); }, [props.sessionId]);
      // R5 同款：切会话清一次性反馈（pending 提示 / 模式错误），不串味到别的会话。
      useEffect(function () { setAutoModePending(null); setAutoModeError(null); }, [props.sessionId]);
      // 三档模式开关：写宿主配置 forgetting.autoMode（configForms，与启用卡 /
      // 模型目录同一条 CAS 通道）。写后核对快照确已生效，再刷新 getAutoStatus——
      // 行值永远以服务端回包为准；服务端尚未热提交时以 pending 提示如实说明。
      var setAutoMode = async function (mode) {
        if (props.readOnly) return;
        var scope = readConfigScope();
        if (!scope || typeof scope.mutate !== "function") {
          setAutoModeError({ code: "shiori/ui-unsupported", message: "设置命名空间不可用（configForms 缺席），无法在面板里切换模式；请在宿主插件配置页设置 forgetting.autoMode。" });
          return;
        }
        var origin = tabGuard.mark();
        setAutoModeBusy(true);
        setAutoModeError(null);
        try {
          var attempt = function () {
            var snap = scope.getSnapshot();
            if (!snap || snap.status !== "ready" || !snap.value || typeof snap.value !== "object" || snap.revision === undefined || snap.revision === null) {
              var bad = new Error("设置快照不可用（status=" + String(snap && snap.status) + "）。");
              bad.code = "shiori/ui-scope";
              throw bad;
            }
            return scope.mutate([{ op: "set", path: ["forgetting", "autoMode"], value: mode }], snap.revision);
          };
          await casMutate(attempt, "shiori/ui-auto-mode-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），已重试一次仍未成功；请再点一次。"
              + (ctx.lastMessage !== "" ? "（最近错误：" + ctx.lastMessage + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(scope); } });
          if (tabGuard.isStale(origin)) return;
          // 快照回读确认（与服务端温度保存同口径）：写不进快照绝不报成功。
          var nextSnapshot = scope.getSnapshot();
          var appliedValue = nextSnapshot && nextSnapshot.status === "ready" && nextSnapshot.value
            && nextSnapshot.value.forgetting && typeof nextSnapshot.value.forgetting === "object"
            ? nextSnapshot.value.forgetting.autoMode : undefined;
          if (appliedValue !== mode) {
            setAutoModeError({ code: "shiori/ui-scope", message: "写入未确认生效——请重新打开本页核对当前模式。" });
            return;
          }
          // 刷新并按「新回包」判定（不能读渲染闭包里的 autoStatus——那是动作
          // 发起时的旧值）：服务端已回读到 → toast 收口；尚未回读 → pending 提示。
          var fresh = await loadAutoStatus();
          if (fresh !== null && fresh.mode === mode) {
            shioriToast("ok", "记忆整理模式已保存（" + AUTO_MODE_LABELS[mode] + "）");
          } else if (fresh !== null) {
            setAutoModePending(mode); // 服务端尚未热提交：提示行如实说明
          }
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setAutoModeError({ code: (e && e.code) || "shiori/ui-auto-mode", message: "模式切换失败：" + ((e && e.message) || String(e)) + causeNoteOf(e) });
        } finally {
          setAutoModeBusy(false);
        }
      };
      // 立即评估（只读回放；off 会被服务端拒绝——按钮禁用是前端预判，拒绝兜底照常展示）。
      // 新评估取代旧结论：清上一轮执行回执与确认行；勾选重置为全选（0.5 第三波
      // 默认全选口径：每轮新评估回包到达都重置，不复用上一轮的勾选残留）。
      var runAutoEval = async function () {
        if (props.readOnly) return;
        var origin = tabGuard.mark();
        setAutoEval({ loading: true, error: null, data: null });
        setAutoApply({ busy: false, error: null, data: null });
        setAutoConfirm(false);
        setAutoConfirmChannel(null);
        try {
          var result = await props.dsh.call("runAutoEvaluation", props.sessionId, {});
          if (tabGuard.isStale(origin)) return;
          setAutoEval({ loading: false, error: null, data: result });
          setAutoPicks((result !== null && result !== undefined && Array.isArray(result.candidates)
            ? result.candidates : []).map(function (candidate) { return autoCandidatePickId(candidate); }));
          await loadAutoStatus(); // 成功评估已记账锚：上次评估 / 下次触发随之刷新
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setAutoEval({ loading: false, error: e, data: null });
        }
      };
      // 执行本轮（0.5 第三波 suggest 双通道：suggest / auto 手动执行，off 被服务端
      // 拒绝——按钮禁用是前端预判）：channel="selected" 只执行勾选项（selection:
      // 选中项数组，按候选原顺序）；channel="all" 全量执行（selection: null）。服务端
      // 重新评估复算后逐条执行（CAS + operationId），每轮 ≤ maxOpsPerRun；保护期时
      // 服务端拒绝。二次确认后就地展开——执行写的是真实归档 / 恢复（可撤销），不是预览。
      var applyAutoRun = async function (channel) {
        if (props.readOnly) return;
        var origin = tabGuard.mark();
        setAutoApply({ busy: true, error: null, data: null });
        try {
          var payload = { operationId: newId(), selection: null };
          if (channel === "selected") {
            // 只发勾选中的候选（按当前评估清单原顺序映射为 { key, operationKind }）。
            payload.selection = (function () {
              var picked = [];
              for (var i = 0; i < autoEvalCandidates.length; i += 1) {
                var candidate = autoEvalCandidates[i];
                if (autoPicks.indexOf(autoCandidatePickId(candidate)) >= 0) {
                  picked.push({ key: String(candidate.key), operationKind: candidate.operationKind });
                }
              }
              return picked;
            })();
            // 0.5 债 #08c0c2：空选中不上发——服务端 wire selection 是 minItems:1，
            // 发 [] 只会变成一条报错回执。正常路径确认行在 N=0 时已自动收起且确认
            // 按钮 disabled；此分支是防御性分支，当前不可达（插桩 62 用例 0 命中，
            // #15c6a9① 口径），保留只为守住将来渲染条件改动时不误发空数组。
            if (payload.selection.length === 0) {
              setAutoApply({ busy: false, error: null, data: null });
              setAutoConfirm(false);
              setAutoConfirmChannel(null);
              return;
            }
          }
          var receipt = await props.dsh.call("applyAutoChanges", props.sessionId, payload);
          if (tabGuard.isStale(origin)) return;
          setAutoApply({ busy: false, error: null, data: receipt });
          setAutoConfirm(false);
          setAutoConfirmChannel(null);
          await loadAutoStatus(); // lastRuns / 保护期统计已刷新
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setAutoApply({ busy: false, error: e, data: null });
          setAutoConfirm(false);
          setAutoConfirmChannel(null);
        }
      };
      // 一键撤销：按 runId 回滚该轮全部变更（重复撤销幂等，回放首次结论不碰盘）。
      var undoAutoRunById = async function (runId) {
        if (props.readOnly) return;
        var origin = tabGuard.mark();
        setAutoUndo({ busy: true, runId: runId, error: null, data: null });
        try {
          var receipt = await props.dsh.call("undoAutoRun", props.sessionId, { runId: runId });
          if (tabGuard.isStale(origin)) return;
          setAutoUndo({ busy: false, runId: runId, error: null, data: receipt });
          await loadAutoStatus(); // lastRuns 的 undoneAt 已刷新
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setAutoUndo({ busy: false, runId: runId, error: e, data: null });
        }
      };
      // 显示口径：本地快照优先（点击后的即时反馈），否则回落服务端诊断——
      // 关闭面板再打开，任务仍在跑（服务端单飞不随面板走）。
      var serverDownload = semantic && typeof semantic.download === "object" && semantic.download !== null
        ? semantic.download : null;
      var dlView = dlProgress !== null ? dlProgress : serverDownload;
      var dlRunning = dlView !== null && dlView.running === true;
      var dlPollingRef = useRef(false);
      // 轮询循环（不发起新任务）：每轮比对镜像 ref（会话切换/卸载即停）；
      // 循环体由 pollSemanticDownload 唯一实现承担（#40949b 收敛）。
      var pollDownloadLoop = async function (sid) {
        if (dlPollingRef.current) return;
        dlPollingRef.current = true;
        try {
          await pollSemanticDownload({
            dsh: props.dsh,
            sid: sid,
            alive: function () { return pollAliveRef.current && sidRef.current === sid; },
            setStatus: setStatus,
            setDlProgress: setDlProgress,
          });
        } finally {
          dlPollingRef.current = false;
        }
      };
      var startDownload = async function () {
        if (!semantic || !semantic.enabled || dlRunning) return;
        var sid = props.sessionId;
        setDlProgress({
          running: true, phase: "starting", percent: null, loadedBytes: 0, totalBytes: 0,
          filesDone: 0, filesTotal: 0, source: null, error: null, installHint: null,
        });
        try {
          await props.dsh.call("executeTool", sid, { name: SEMANTIC_DOWNLOAD_TOOL, args: {} });
        } catch (e) {
          // 只读态 / 未开启语义 / 服务端拒绝：中文错误 + 可重试（按钮回到可点）。
          setDlProgress({
            running: false, phase: "error", percent: null, loadedBytes: 0, totalBytes: 0,
            error: (e && e.message) ? String(e.message) : String(e), installHint: null,
          });
          return;
        }
        await pollDownloadLoop(sid);
      };
      var cancelDownload = async function () {
        if (!dlRunning) return;
        var sid = props.sessionId;
        try {
          await props.dsh.call("executeTool", sid, { name: SEMANTIC_DOWNLOAD_TOOL, args: { cancel: true } });
        } catch (e) {
          setDlUiError("取消失败：" + ((e && e.message) ? String(e.message) : String(e)));
          return;
        }
        // 取消是协作式的：任务在服务端下一个检查点收场，轮询循环随后读到
        // running=false（cancelled 相）并结束；这里不本地猜终态。
      };
      // 面板重开时任务仍在跑：服务端 running 翻真即接续轮询（不发起新任务）。
      // 依赖是服务端 running 布尔（轮询中的 setStatus 重渲染不会重复触发）。
      var serverDlRunning = serverDownload !== null && serverDownload.running === true;
      useEffect(function () {
        if (serverDlRunning && semantic && semantic.enabled) pollDownloadLoop(props.sessionId);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [serverDlRunning]);
      // 「手动指定模型目录」：把已备好的缓存根写进 semantic.local.cacheDir
      //（单键 read-modify-write，CAS false/抛错重试恰一次，与启用卡同口径）。
      var saveManualDir = async function () {
        var dir = String(manualDirDraft ?? "").trim();
        if (dir === "") {
          setDlUiError("请先填写非空的模型缓存目录。");
          return;
        }
        var scope = readConfigScope();
        if (!scope || typeof scope.mutate !== "function") {
          setDlUiError("设置命名空间不可用（configForms 缺席），无法在面板里保存目录；请在宿主插件配置页手动设置 semantic.local.cacheDir。");
          return;
        }
        var ops = [{ op: "set", path: ["semantic", "local", "cacheDir"], value: dir }];
        var attempt = function () {
          var snap = scope.getSnapshot();
          if (!snap || snap.status !== "ready" || !snap.value || typeof snap.value !== "object" || snap.revision === undefined || snap.revision === null) {
            var bad = new Error("设置快照不可用（status=" + String(snap && snap.status) + "）。");
            bad.code = "shiori/ui-scope";
            throw bad;
          }
          return scope.mutate(ops, snap.revision);
        };
        setDlUiError(null);
        try {
          // P1#6：CAS 重试改走公共 casMutate；并补挂标准 cause（0.4-REVIEW
          // §2.4 问题 6 点名：B2 范围外的第四处补齐口径，conflict 文案不变，
          // catch 侧不读 cause，用户可见文案零变化）。
          await casMutate(attempt, "shiori/ui-dl-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），已重试一次仍未成功；请再点一次。"
              + (ctx.lastMessage !== "" ? "（最近错误：" + ctx.lastMessage + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(scope); } });
          await load(); // 保存成功刷新状态卡（新目录的 modelDir / modelInstalled 即时可见）
        } catch (e) {
          setDlUiError("保存目录失败：" + ((e && e.message) || String(e)));
        }
      };
      var copyInstallHint = async function () {
        var text = dlView && dlView.installHint ? String(dlView.installHint) : "";
        if (text === "") {
          setCopyFeedback("暂无安装提示词可复制。");
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
          setCopyFeedback("已复制到剪贴板。");
        } catch (e) {
          setCopyFeedback("复制失败：" + ((e && e.message) ? String(e.message) : String(e)) + "（请手动选择文本复制）");
        }
      };
      // ── 0.4 S6「卸载并清除数据」：二次确认（输入 dataRoot 原文）→ destroyData。
      // 与命令行 dsh-shiori-admin destroy 走同一个服务端 purge 模块，行为一致：
      // 只删 dataRoot，stateRoot 与 DSH 配置不受影响；失败如实显示错误码。
      // S2-6 根因：dataRootEcho 来自服务端 diagnostics 的 String() 原样回显，两端
      // 可能带不可见空白；而确认框逐字符比较原始字符串——用户照抄「可见字符」永远
      // 差那几个不可见字符，按钮就一直是灰的（截图 m01284 里输入框里的灰字其实就是
      // placeholder，同一原因让人误以为已经填好）。修法：placeholder 与比较同源
      // （都取 trim 后的 destroyRoot），草稿比较前也 trim；大小写仍严格区分。
      var destroyRootRaw = dataRootEcho !== "—" && dataRootEcho !== "" ? String(dataRootEcho) : null;
      var destroyRoot = destroyRootRaw !== null && destroyRootRaw.trim() !== "" ? destroyRootRaw.trim() : null;
      var destroyDraftText = String(destroyDraft ?? "").trim();
      var destroyMatches = destroyRoot !== null && destroyDraftText !== "" && destroyDraftText === destroyRoot;
      var startDestroyConfirm = function () {
        if (props.readOnly || destroyBusy) return;
        setDestroyError(null);
        setDestroyDone(null);
        setDestroyDraft("");
        setDestroyStage("confirm");
      };
      var cancelDestroy = function () {
        if (destroyBusy) return;
        setDestroyStage(null);
        setDestroyDraft("");
        setDestroyError(null);
      };
      var runDestroy = async function () {
        if (!destroyRoot || destroyBusy) return;
        // 二次确认硬闸：输入与 dataRoot 原文逐字符不等时，这里直接返回——
        // 绝不发 RPC（按钮 disabled 只是第一道，处理函数这道不依赖 UI 行为）。
        if (!destroyMatches) return;
        var sid = props.sessionId;
        setDestroyBusy(true);
        setDestroyError(null);
        try {
          // 服务端要求 confirm 与它自己的 dataRoot 逐字符一致：回传原文（不 trim）；
          // 只有本地比较忽略首尾空白（见 destroyMatches）。
          await props.dsh.call("destroyData", sid, { confirm: destroyRootRaw !== null ? destroyRootRaw : destroyRoot });
          setDestroyStage(null);
          setDestroyDraft("");
          setDestroyDone("已焚毁 dataRoot（" + destroyRoot + "）。只删 dataRoot，stateRoot 与 DSH 配置不受影响。插件仍在运行，重启后（或下一次访问数据）会用空目录重建 dataRoot。");
          await load(); // 成功后刷新状态页（根目录已清空，占用等回零）
        } catch (e) {
          // 失败必须显示错误码（如 INVALID_INPUT / UNSUPPORTED / NOT_CONFIGURED）
          setDestroyError({
            code: (e && e.code) || "shiori/ui-destroy",
            message: "清除失败：" + ((e && e.message) || String(e)),
          });
        } finally {
          setDestroyBusy(false);
        }
      };
      // 0.5.0 转正：危险操作从「专题整理」页底折叠里搬出来，单独成设置页子页
      // （view="danger"）——藏得太深等于没有入口。状态与确认逻辑仍留在本组件，
      // 保持既有 useState 下标与 RPC 行为不变。
      var renderDestroyCard = function () {
        if (!destroyRoot) return h("div", { className: "dshi_hint" }, "加载中…（dataRoot 由 getStatus 回显，取到后才能确认清除）");
        return h("div", { className: "dshi_card", "data-role": "destroy-data-card" },
            h("div", { className: "dshi_row" },
              h("span", { className: "dshi_cardTitle" }, props.modern ? "永久清除记忆数据" : "卸载并清除数据"),
              destroyStage === null ? h("button", {
                className: "dshi_btn dshi_btnDanger",
                disabled: destroyBusy || !!props.readOnly,
                onClick: startDestroyConfirm,
              }, props.modern ? "清除全部数据" : "卸载并清除数据") : null),
            h("div", { className: "dshi_hint" },
              "只删 dataRoot（" + destroyRoot + "）：stateRoot 与 DSH 配置不受影响。删除后全部记忆数据清空，不可恢复。"),
            destroyDone ? h("div", { className: "dshi_ok", "data-role": "destroy-done" }, destroyDone) : null,
            destroyError ? h("div", { className: "dshi_error", "data-role": "destroy-error" },
              destroyError.message + "（code: " + String(destroyError.code) + "）") : null,
            destroyStage === "confirm" ? h("div", { className: "dshi_confirm", "data-role": "destroy-confirm" },
              h("div", null, "危险操作：将永久删除整个 dataRoot 的全部内容（目录本身一并移除）。只删 dataRoot，stateRoot 与 DSH 配置不受影响。"),
              // 文案直说「照抄下面这串路径」并把路径整条摆出来：早前写「请输入 dataRoot
              // 原文」，用户照字面打了 dataRoot 五个字符，按钮永远是灰的（实机反馈）。
              h("div", { className: "dshi_hint" }, "请照抄下面这串完整路径以确认（逐字符一致才能执行，区分大小写、首尾空白忽略）："),
              h("code", { className: "dshi_code", "data-role": "destroy-root-echo" }, destroyRoot || "（服务端未回显 dataRoot，无法清除）"),
              h("input", {
                className: "dshi_input",
                "data-role": "destroy-confirm-input",
                value: destroyDraft,
                placeholder: destroyRoot,
                autoComplete: "off",
                spellCheck: false,
                onChange: function (event) { setDestroyDraft(event.target.value); }
              }),
              destroyDraftText !== "" && !destroyMatches
                ? h("div", { className: "dshi_hint", "data-role": "destroy-mismatch" },
                    "输入与上面那串路径不一致：需要逐字符一致才能执行。")
                : null,
              h("div", { className: "dshi_row" },
                h("button", {
                  className: "dshi_btn dshi_btnDanger",
                  disabled: destroyBusy || !!props.readOnly || !destroyMatches,
                  onClick: runDestroy
                }, destroyBusy ? "清除中…" : "确认清除"),
                h("button", {
                  className: "dshi_btn",
                  disabled: destroyBusy,
                  onClick: cancelDestroy
                }, "取消"))) : null);
      };
      // ── 0.5 批次 4 · C 线：整理向导卡片（状态页；不弹窗、不打断）────────────
      // 形态：needed → 提案编辑（改名/合并/跳过/组默认与逐条 retention）+ 预览
      // + 二次确认应用；dismissed → 折叠提示 + 重新开始；其余五态（completed /
      // grouped / has-historical / too-few-topics）与取数失败、shadow UNSUPPORTED
      // 一律不渲染。
      var renderObGroup = function (g, index) {
        var memberRows = g.members.map(function (m) {
          var override = Object.prototype.hasOwnProperty.call(g.overrides, m) ? g.overrides[m] : "";
          return h("div", { key: m, className: "dshi_row" },
            h("span", { className: "dshi_mono" }, m),
            h("select", {
              className: "dshi_select",
              "data-role": "onboarding-member-retention",
              value: override,
              disabled: obBusy,
              onChange: function (event) { obSetMemberOverride(index, m, event.target.value); }
            },
              h("option", { value: "" }, "跟随组默认"),
              h("option", { value: "standing" }, "standing（常驻）"),
              h("option", { value: "historical" }, "historical（历史档）")));
        });
        return h("div", { key: g.key, className: "dshi_item", "data-role": "onboarding-group" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_mono" }, g.key),
            h("input", {
              className: "dshi_input",
              "data-role": "onboarding-group-title",
              value: g.title,
              disabled: obBusy,
              onChange: function (event) { obSetGroupField(index, "title", event.target.value); }
            }),
            h("input", {
              className: "dshi_input", "data-role": "onboarding-group-summary",
              placeholder: "填简介折叠，留空逐篇显示", "aria-label": "给助手看的分组简介",
              value: g.summary || "", disabled: obBusy,
              onChange: function (event) { obSetGroupField(index, "summary", event.target.value); }
            }),
            h("select", {
              className: "dshi_select",
              "data-role": "onboarding-group-retention",
              value: g.defaultRetention,
              disabled: obBusy,
              onChange: function (event) { obSetGroupField(index, "defaultRetention", event.target.value); }
            },
              h("option", { value: "standing" }, "组默认 standing（常驻）"),
              h("option", { value: "historical" }, "组默认 historical（历史档）")),
            h("span", { style: { flex: 1 } }),
            index > 0 ? h("button", {
              className: "dshi_btn", disabled: obBusy, title: "把该组全部成员并入上一组，本组取消",
              onClick: function () { obMergeUp(index); }
            }, "并入上一组") : null,
            h("button", {
              className: "dshi_btn" + (g.skipped ? " dshi_btnDanger" : ""), disabled: obBusy,
              "data-role": "onboarding-group-skip",
              onClick: function () { obSetGroupField(index, "skipped", !g.skipped); }
            }, g.skipped ? "已跳过（恢复）" : "跳过")),
          g.skipped ? h("div", { className: "dshi_hint" },
            "该组已跳过：" + g.members.length + " 个成员（" + g.members.join("、") + "）将保持未分组。")
            : h("div", { className: "dshi_items" }, memberRows));
      };
      var renderObPreview = function (pv, payload) {
        return h("div", { className: "dshi_items", "data-role": "onboarding-preview" },
          // 口径镜像文案（勿单改一处）：本提示中「组行计数含已归档 / 向导只列未归档 /
          // 两处数字可能不同」的口径，与 src/host/tools.mjs 的 group_manage description
          // 互为镜像——两处必须同步改。不跨包引运行时常量（client 与 host 是两套 bundle）。
          h("div", { className: "dshi_hint", "data-role": "onboarding-preview-scope" }, "只按未归档专题提议分组（向导不为归档专题建组或挂载；归档不摘除已有挂载）。与分组管理的组行计数（含已归档专题、按主组计）口径不同，两处数字可能不同（存在已归档专题时），不是统计出错。"),
          h("div", { className: "dshi_item dshi_mono" }, pv.summary),
          pv.budget ? h("div", { className: "dshi_hint", "data-role": "onboarding-budget" },
            "核心与目录 " + pv.budget.currentChars + " → " + pv.budget.candidateChars + " 字符，"
            + (pv.budget.currentChars >= pv.budget.candidateChars ? "减少 " : "增加 ")
            + Math.abs(pv.budget.candidateChars - pv.budget.currentChars)
            + " 字符。剩余空间（负数表示超出） 软水位 " + (pv.budget.softAt - pv.budget.candidateChars)
            + "，硬水位 " + (pv.budget.hardAt - pv.budget.candidateChars)
            + "，上限 " + (pv.budget.hardCap - pv.budget.candidateChars)
            + (!pv.budget.allowed ? "。超出预算，请调整后重新预览。" : !pv.budget.promotable ? "。可保存，仍超上限，暂不能用于对话。" : "")) : null,
          typeof pv.l1Before === "string" ? h("details", null, h("summary", null, "查看整理前的常驻内容"),
            h("pre", { className: "dshi_pre" }, pv.l1Before)) : null,
          h("div", { className: "dshi_hint" }, pv.budget ? "整理后预计常驻内容（尚未保存）" : "旧版预览，请先更新插件再整理"),
          h("pre", { className: "dshi_pre" }, pv.l1Preview),
          h("div", { className: "dshi_hint" },
            "将标 historical（进冷却候选）" + pv.historical.length + " 条："
            + (pv.historical.length > 0 ? pv.historical.map(function (row) { return row.key; }).join("、") : "无")),
          h("div", { className: "dshi_hint" }, "变更 " + pv.changedItems + " 项（groups.json + 各 topic 元数据），diff 见控制台/原始信息。"),
          obConfirm ? h("div", { className: "dshi_migration", "data-role": "onboarding-confirm" },
            h("div", { className: "dshi_cardTitle" }, "确认应用"),
            h("div", { className: "dshi_hint" },
              "将新建 " + payload.groups.length + " 个组、把 " + payload.groups.reduce(function (n, g) { return n + g.members.length; }, 0)
              + " 个 topic 挂入分组，其中 " + pv.historical.length + " 条将按 historical 处理（进冷却候选）。确认后执行写入，本向导一次性。"),
            h("div", { className: "dshi_row" },
              h("button", {
                className: "dshi_btn dshi_btnDanger", disabled: obBusy || !pv.budget || !pv.budget.allowed, "data-role": "onboarding-apply-confirm",
                onClick: function () { obApplyRun(); }
              }, obBusy ? "应用中…" : "确认应用"),
              h("button", { className: "dshi_btn", disabled: obBusy, onClick: function () { setObConfirm(false); } }, "取消")))
            : h("div", { className: "dshi_row" },
              h("button", {
                className: "dshi_btn dshi_btnPrimary", disabled: obBusy || !pv.budget || !pv.budget.allowed, "data-role": "onboarding-apply-open",
                onClick: function () { setObConfirm(true); }
              }, "应用…")));
      };
      var renderOnboardingCard = function () {
        if (ob === null || ob.loading) return null;
        if (ob.error !== null) return null; // 取数失败不占版面（见 loadOnboarding 注）
        var data = ob.data;
        if (!data || typeof data !== "object") return null;
        // 已搁置：折叠卡 + 重新开始（completedAt 不受影响，分好组后自然不再触发）。
        if (data.reason === "marked" && data.markedKind === "dismissed") {
          return h("div", { className: "dshi_card", "data-role": "onboarding-card-dismissed" },
            h("div", { className: "dshi_row" },
              h("span", { className: "dshi_cardTitle" }, "首启整理向导"),
              h("span", { className: "dshi_badge dshi_badgeDim" }, "已搁置")),
            h("div", { className: "dshi_hint" },
              "「以后再说」已记录，向导不再自动提示。点「重新开始」可再次进入；分好组或标过 historical 后不会再触发。"),
            h("div", { className: "dshi_row" },
              h("button", {
                className: "dshi_btn", disabled: obBusy, "data-role": "onboarding-restart",
                onClick: function () { obRestart(); }
              }, obBusy ? "处理中…" : "重新开始"),
              data.flag && data.flag.dismissedAt ? h("span", { className: "dshi_hint dshi_mono" }, "dismissedAt " + String(data.flag.dismissedAt)) : null));
        }
        if (data.needed !== true || data.proposal === null || data.proposal === undefined) return null;
        var draft = obDraft;
        if (draft === null) return null;
        var payload = obPayloadOf(draft);
        var pv = obPreview !== null && obPreview.data && obPreview.data.preview ? obPreview.data.preview : null;
        var pvLoading = obPreview !== null && obPreview.loading === true;
        return h("div", { className: "dshi_card", "data-role": "onboarding-card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "首启整理向导"),
            h("span", { className: "dshi_badge dshi_badgeWarn" }, "建议分组"),
            h("span", { className: "dshi_hint" }, "当前 " + data.counts.topics + " 个未归档专题、尚未分组。")),
          h("div", { className: "dshi_hint" },
            "下面是按标题 / 摘要关键词聚出的候选组（纯规则，不写任何数据）：可改名、并入上一组、整组跳过；每组选默认保留档位（standing=常驻进 L1 索引，historical=历史档、之后由温度引擎自动冷却），组内条目可单独调整。预览确认前零写入。"),
          obError ? ErrorBox(obError) : null,
          h("div", { className: "dshi_items" }, draft.groups.map(renderObGroup)),
          h("div", { className: "dshi_row" },
            h("button", {
              className: "dshi_btn dshi_btnPrimary", disabled: obBusy || pvLoading || payload === null,
              "data-role": "onboarding-preview-run",
              onClick: function () { obPreviewRun(); }
            }, pvLoading ? "预览生成中…" : (pv ? "重新生成预览" : "生成预览")),
            h("button", { className: "dshi_btn", disabled: obBusy, "data-role": "onboarding-dismiss", onClick: function () { obDismiss(); } }, "以后再说"),
            payload === null ? h("span", { className: "dshi_hint" }, "全部组已跳过：至少保留一组才能预览 / 应用。") : null),
          pvLoading ? h("div", { className: "dshi_loading" }, "预览生成中…") : null,
          pv ? renderObPreview(pv, payload) : null);
      };
      // ── 0.5 批次 5 · B 线：状态页「记忆整理（auto）」卡的渲染层 ─────────────
      // 派生口径全部就地计算（每次渲染重算，不缓存）：autoData=getAutoStatus 回包；
      // 评估清单 / 计划来自 runAutoEvaluation 回包。动作按钮的禁用条件是前端预判
      //（服务端仍权威把关：off 评估拒绝、0.5 第三波起 suggest/auto 手动执行放行、
      // off 执行拒绝、保护期执行拒绝、只读宿主拒绝写路径）——禁用只为少一次注定
      // 失败的往返，不替服务端拍板。
      var autoData = autoStatus !== null && autoStatus.error === null && autoStatus.data
        && typeof autoStatus.data === "object" ? autoStatus.data : null;
      var autoModeValue = autoData !== null && typeof autoData.mode === "string" ? autoData.mode : null;
      var autoFuse = autoData !== null && autoData.fuse && typeof autoData.fuse === "object" ? autoData.fuse : null;
      var autoModeWritable = (function () {
        if (props.readOnly) return false;
        var scope = readConfigScope();
        return !!(scope && typeof scope.mutate === "function");
      })();
      var autoEvalData = autoEval !== null && autoEval.data && typeof autoEval.data === "object" ? autoEval.data : null;
      var autoEvalCandidates = autoEvalData !== null && Array.isArray(autoEvalData.candidates) ? autoEvalData.candidates : [];
      var autoEvalPlan = autoEvalData !== null && autoEvalData.plan && typeof autoEvalData.plan === "object" ? autoEvalData.plan : null;
      var autoEvalLoading = autoEval !== null && autoEval.loading === true;
      var autoApplyBusy = autoApply !== null && autoApply.busy === true;
      var autoApplyData = autoApply !== null && autoApply.data && typeof autoApply.data === "object" ? autoApply.data : null;
      var autoUndoBusy = autoUndo !== null && autoUndo.busy === true;
      var autoUndoData = autoUndo !== null && autoUndo.data && typeof autoUndo.data === "object" ? autoUndo.data : null;
      var autoLastRuns = autoData !== null && Array.isArray(autoData.lastRuns) ? autoData.lastRuns : [];
      // 0.5 第三波：执行门槛放开到 suggest（双通道拍板核心）——off / 保护期仍禁。
      // 禁用条件只剩：mode=off / 保护期 / enabled=false / busy / 对应数量为 0
      //（suggest 与 auto 都允许手动执行；自动调度仍只在 auto 跑，服务端权威）。
      var autoApplyAllowed = (autoModeValue === "suggest" || autoModeValue === "auto")
        && (autoFuse === null || autoFuse.fused !== true);
      // 勾选中的候选（按当前评估清单原顺序）：N 取「当前清单 ∩ 勾选集合」，
      // 不吃旧清单残留（勾选集合每轮评估已重置，这里再兜一层）。
      var autoPickedCandidates = (function () {
        var picked = [];
        for (var i = 0; i < autoEvalCandidates.length; i += 1) {
          if (autoPicks.indexOf(autoCandidatePickId(autoEvalCandidates[i])) >= 0) {
            picked.push(autoEvalCandidates[i]);
          }
        }
        return picked;
      })();
      var autoSelectedCount = autoPickedCandidates.length;
      // M：优先取本轮计划计数（服务端复算后 ≤ maxOpsPerRun 的真实执行规模），
      // 缺省（无 plan / 计数缺失）用候选数组长度。
      var autoTotalCount = (function () {
        if (autoEvalPlan !== null && autoEvalPlan.counts
          && typeof autoEvalPlan.counts.total === "number") {
          return autoEvalPlan.counts.total;
        }
        return autoEvalCandidates.length;
      })();
      // 0.5 债 #08c0c2：确认行只在「本轮确有可执行内容」时渲染。选择「N=0 自动
      // 收起」而不是「只禁用按钮」：空确认行没有可确认的东西，留着还会诱导用户点
      // 出空 selection（服务端 wire minItems:1 直接拒，用户看到报错而不是「没有选
      // 中项」）。状态由下方 effect 同步清掉（不只是渲染隐藏），否则重新勾选时旧
      // 确认行会幽灵重现；确认按钮的 disabled 与该渲染条件双重兜底。
      var autoConfirmOpen = autoConfirm
        && !(autoConfirmChannel === "selected" && autoSelectedCount === 0);
      // 0.5 债 #08c0c2：把「评估时就被本轮上限裁掉」的候选与「复算后消失」的候选
      // 分开。评估回包 plan.truncated=true 时，候选清单里不在 plan.ops 的条目即超限
      // 裁剪（语义 ≠ candidate-missing）；执行回执里 skipped 的 candidate-missing
      // 若命中这组 id，展示层改写为超限裁剪，不再冒充候选消失。
      // #15c6a9③：超限分类基于客户端评估快照，服务端复算后可能显示为候选已不存在。
      var autoOverCapIdentity = (function () {
        var overCap = {};
        if (autoEvalPlan === null || autoEvalPlan.truncated !== true) return overCap;
        var planned = {};
        var planOps = Array.isArray(autoEvalPlan.ops) ? autoEvalPlan.ops : [];
        for (var i = 0; i < planOps.length; i += 1) planned[autoCandidatePickId(planOps[i])] = true;
        for (var j = 0; j < autoEvalCandidates.length; j += 1) {
          var id = autoCandidatePickId(autoEvalCandidates[j]);
          if (planned[id] !== true) overCap[id] = true;
        }
        return overCap;
      })();
      var autoMaxOpsText = function () {
        var p = autoData !== null && autoData.params && typeof autoData.params === "object" ? autoData.params : null;
        var value = p !== null ? p.maxOpsPerRun : undefined;
        return value !== undefined && value !== null ? String(value) : "maxOpsPerRun";
      };
      useEffect(function () {
        if (autoConfirm && autoConfirmChannel === "selected" && autoSelectedCount === 0) {
          setAutoConfirm(false);
          setAutoConfirmChannel(null);
        }
      }, [autoConfirm, autoConfirmChannel, autoSelectedCount]);
      var toggleAutoPick = function (pickId) {
        setAutoPicks(function (prev) {
          var current = Array.isArray(prev) ? prev : [];
          if (current.indexOf(pickId) >= 0) {
            return current.filter(function (id) { return id !== pickId; });
          }
          return current.concat([pickId]);
        });
      };
      var renderAutoCandidateRow = function (candidate, index) {
        var tierText = candidate && candidate.tier ? String(candidate.tier) : "—";
        var tText = candidate && typeof candidate.T === "number" ? String(candidate.T) : "—";
        var ageText = candidate && typeof candidate.ageDays === "number" ? String(candidate.ageDays) : "—";
        var titleText = candidate && candidate.title ? String(candidate.title) : "";
        var pickId = autoCandidatePickId(candidate);
        var picked = autoPicks.indexOf(pickId) >= 0;
        return h("div", { key: (candidate && candidate.key ? String(candidate.key) : "idx-" + index) + ":" + index, className: "dshi_item", "data-role": "auto-candidate" },
          // 0.5 第三波：逐条勾选（默认全选；toggleAutoPick 翻转，选中集合见 autoPicks）。
          h("input", {
            type: "checkbox",
            checked: picked,
            value: pickId,
            "data-role": "auto-candidate-pick",
            "aria-label": "勾选候选 " + String((candidate && candidate.key) || "—"),
            onChange: function () { toggleAutoPick(pickId); },
          }),
          h("span", { className: "dshi_badge" }, autoOpKindText(candidate && candidate.operationKind) + "候选"),
          h("span", null, String((candidate && candidate.key) || "—") + (titleText !== "" ? "（" + titleText + "）" : "")),
          h("span", { className: "dshi_hint" },
            "T=" + tText + " · tier=" + tierText + " · ageDays=" + ageText
            + " · 理由：" + String((candidate && candidate.reason) || "—")),
          autoOverCapIdentity[pickId] === true
            ? h("span", { className: "dshi_hint", "data-role": "auto-candidate-over-cap" },
                "（超出本轮上限 " + autoMaxOpsText() + " 条/轮，本轮不执行）")
            : null);
      };
      var autoApplyOpReasonText = function (op) {
        var reason = op && op.reason ? String(op.reason) : "";
        // 0.5 债 #08c0c2：两类 skipped 的文案一眼可区分（评审拍板）——
        // 计划之外被裁掉的叫「超出本轮上限」，复算后确实消失的才叫「候选已不存在」；
        // 不许两类共用同一句，也不许把裁剪项显示成 candidate-missing。
        if (reason === "candidate-missing") {
          if (autoOverCapIdentity[autoCandidatePickId(op)] === true) {
            return "超出本轮上限（" + autoMaxOpsText() + " 条/轮），本轮未执行（超限裁剪）";
          }
          return "候选已不存在（candidate-missing）";
        }
        return reason;
      };
      var renderAutoApplyOpRow = function (op, index) {
        return h("div", { key: (op && op.key ? String(op.key) : "idx-" + index) + ":" + index, className: "dshi_item", "data-role": "auto-apply-op" },
          h("span", { className: "dshi_badge" }, autoOpKindText(op && op.operationKind)),
          h("span", null, String((op && op.key) || "—")),
          h("span", { className: "dshi_hint" },
            autoOpStatusText(op && op.status) + " · " + (autoApplyOpReasonText(op) || "—")
            + (op && op.status === "failed" && op.error ? " · " + String(op.error) : "")));
      };
      var renderAutoRunRow = function (run, index) {
        var runId = run && run.runId ? String(run.runId) : "";
        var atText = autoTimeText(run && run.at) || "—";
        var appliedCount = run && typeof run.applied === "number" ? run.applied : 0;
        var undoneAtText = run && typeof run.undoneAt === "string" && run.undoneAt !== ""
          ? (autoTimeText(run.undoneAt) || run.undoneAt) : null;
        return h("div", { key: runId !== "" ? runId : "run-" + index, className: "dshi_item", "data-role": "auto-run-row" },
          h("span", { className: "dshi_mono" }, runId !== "" ? runId : "—"),
          h("span", { className: "dshi_hint" },
            atText + " · " + autoTriggerText(run && run.trigger) + " · 已执行 " + String(appliedCount) + " 条"),
          undoneAtText !== null
            ? h("span", { className: "dshi_hint" }, "已撤销 " + String(undoneAtText))
            : h("button", {
                className: "dshi_btn dshi_btnDanger",
                "data-role": "auto-undo",
                disabled: autoUndoBusy || !!props.readOnly,
                onClick: function () { if (runId !== "") undoAutoRunById(runId); }
              }, autoUndoBusy && autoUndo !== null && autoUndo.runId === runId ? "撤销中…" : "一键撤销"));
      };
      // ── 0.5.0 转正：遗忘模块开关（forgetting.enabled）─────────────────────
      // getAutoStatus 在模块关闭时由 requireModule("forgetting") 直接拒绝，auto 卡
      // 按既有口径整卡静默（shadow / 未启动同款），于是「专题整理 → 记忆整理」
      // 只剩一个空壳：用户找不到任何入口知道去哪开（0.5.0-beta.1 试用反馈）。
      // 这里补一张只在模块关闭时出现的卡：读宿主配置快照的 forgetting.enabled，
      // 写入走与 autoMode 同一条 configForms CAS 通道，回读确认后才报成功；
      // 自动调度首次开启仍需重启 DSH（pre-step 注册只在 start 现读）。
      var forgettingConfigNow = function () {
        var scope = readConfigScope();
        var snap = scope && typeof scope.getSnapshot === "function" ? scope.getSnapshot() : null;
        if (!snap || snap.status !== "ready" || !snap.value || typeof snap.value !== "object") {
          return { scope: scope, ready: false, enabled: false, hasConfig: false };
        }
        var f = snap.value.forgetting && typeof snap.value.forgetting === "object" ? snap.value.forgetting : null;
        return { scope: scope, ready: true, enabled: !!(f && f.enabled === true), hasConfig: f !== null };
      };
      var setForgettingEnabled = async function (enabled) {
        if (props.readOnly || forgetEnable.busy) return;
        var cfg = forgettingConfigNow();
        var scope = cfg.scope;
        if (!scope || typeof scope.mutate !== "function") {
          setForgetEnable({ busy: false, error: { code: "shiori/ui-unsupported", message: "设置命名空间不可用（configForms 缺席）：无法在面板里开启遗忘归档，请在宿主插件配置页设置 forgetting.enabled。" }, done: false, pendingRestart: false });
          return;
        }
        var origin = tabGuard.mark();
        setForgetEnable({ busy: true, error: null, done: false, pendingRestart: false });
        try {
          var attempt = function () {
            var snap = scope.getSnapshot();
            if (!snap || snap.status !== "ready" || !snap.value || typeof snap.value !== "object" || snap.revision === undefined || snap.revision === null) {
              var bad = new Error("设置快照不可用（status=" + String(snap && snap.status) + "）。");
              bad.code = "shiori/ui-scope";
              throw bad;
            }
            return scope.mutate([{ op: "set", path: ["forgetting", "enabled"], value: enabled }], snap.revision);
          };
          await casMutate(attempt, "shiori/ui-forgetting-enable-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），已重试一次仍未成功；请再点一次。"
              + (ctx.lastMessage !== "" ? "（最近错误：" + ctx.lastMessage + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(scope); } });
          if (tabGuard.isStale(origin)) return;
          var written = forgettingConfigNow();
          if (!written.ready || written.enabled !== enabled) {
            setForgetEnable({ busy: false, error: { code: "shiori/ui-scope", message: "写入未确认生效——请重新打开本页核对 forgetting.enabled。" }, done: false, pendingRestart: false });
            return;
          }
          // 热刷新 auto 状态：模块闸热读生效时 auto 卡立刻出现；仍被拒绝则如实
          // 提示「已写入，重启后生效」，不谎报已经可用。
          if (statusView === "auto") {
            setAutoEval(null);
            setAutoApply(null);
            setAutoUndo(null);
            setAutoModePending(null);
            setAutoModeError(null);
            setAutoConfirm(false);
            setAutoPicks([]);
            if (!enabled) setAutoStatus(null);
            await load();
            if (tabGuard.isStale(origin)) return;
          }
          var fresh = enabled ? await loadAutoStatus() : null;
          if (tabGuard.isStale(origin)) return;
          setForgetEnable({ busy: false, error: null, done: true, pendingRestart: enabled && fresh === null });
          if (!enabled || fresh !== null) shioriToast("ok", enabled ? "遗忘归档已开启" : "遗忘归档已关闭");
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setForgetEnable({ busy: false, error: { code: (e && e.code) || "shiori/ui-forgetting-enable", message: "修改遗忘归档设置失败：" + ((e && e.message) || String(e)) + causeNoteOf(e) }, done: false, pendingRestart: false });
        }
      };
      var renderForgettingEnableCard = function () {
        if (!showWrites) return null;
        var cfg = forgettingConfigNow();
        if (cfg.enabled) return null; // 已开启：auto 卡接管
        return h("div", { className: "dshi_card", "data-role": "forgetting-enable-card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "遗忘归档"),
            h("span", { className: "dshi_badge dshi_badgeWarn" }, "未开启")),
          h("div", { className: "dshi_hint" },
            "遗忘归档关闭时，自动冷却 / 恢复、候选分析与「最近执行记录」都不可用，本页只剩运行状态。开启后这里会出现模式开关、立即评估与执行入口。"),
          h("div", { className: "dshi_items" },
            h("div", { className: "dshi_item dshi_mono" }, "forgetting.enabled: " + (cfg.ready ? (cfg.hasConfig ? String(cfg.enabled) : "未配置") : "—")),
            h("div", { className: "dshi_hint" }, cfg.ready
              ? "写入走宿主配置；自动调度的注册在重启 DSH 后才生效，面板里的「立即评估」开启后即可用。"
              : "设置快照不可用：请在宿主插件配置页设置 forgetting.enabled。")),
          ErrorBox(forgetEnable.error || null),
          forgetEnable.done
            ? h("div", { className: "dshi_ok", "data-role": "forgetting-enable-ok" },
                forgetEnable.pendingRestart
                  ? "已写入配置（forgetting.enabled=true）；服务端还没热生效，请重启 DSH 后再用自动整理。"
                  : "遗忘归档已开启。")
            : null,
          h("div", { className: "dshi_row" },
            h("button", {
              className: "dshi_btn dshi_btnPrimary",
              "data-role": "forgetting-enable",
              disabled: forgetEnable.busy === true || !cfg.ready,
              onClick: function () { setForgettingEnabled(true); }
            }, forgetEnable.busy ? "开启中…" : "开启遗忘归档")));
      };
      var renderAutoCard = function () {
        if (autoStatus === null || autoStatus.loading) return null;
        if (autoStatus.error !== null) return null; // shadow/未启动/模块关：整卡静默（与冷热分布卡同口径）
        if (autoData === null) return null;
        var modernAuto = statusView === "auto";
        var fuseFused = autoFuse !== null && autoFuse.fused === true;
        var fuseText = fuseFused
          ? "已进入保护期（本轮不出任何可执行候选）"
          : (autoFuse !== null && autoFuse.statsValid === true ? "正常" : "观察期（只挡冷却，不挡恢复）");
        var fuseReasons = autoFuseReasonsText(autoFuse);
        var params = autoData.params && typeof autoData.params === "object" ? autoData.params : {};
        var paramNames = ["maxOpsPerRun", "evaluateEveryHours", "coolThreshold", "restoreThreshold", "minCooldownDays", "minRestoreGraceDays"];
        var paramNodes = [];
        for (var pi = 0; pi < paramNames.length; pi += 1) {
          if (params[paramNames[pi]] !== undefined && params[paramNames[pi]] !== null) {
            paramNodes.push(h("span", { key: paramNames[pi] },
              (TEMPERATURE_LABELS[paramNames[pi]] || paramNames[pi]) + " " + String(params[paramNames[pi]]),
              modernAuto ? null : h("span", { className: "dshi_hint" }, "（" + paramNames[pi] + "）")));
          }
        }
        var planCounts = autoEvalPlan !== null && autoEvalPlan.counts && typeof autoEvalPlan.counts === "object"
          ? autoEvalPlan.counts : null;
        var lastEvaluatedText = autoData.lastEvaluatedAt
          ? (autoTimeText(autoData.lastEvaluatedAt)
            + (autoEvaluatedByText(autoData.lastEvaluatedBy) ? "（" + autoEvaluatedByText(autoData.lastEvaluatedBy) + "）" : ""))
          : null;
        return h("div", { className: "dshi_card", "data-role": "auto-card" },
          h("div", { className: "dshi_row" },
            modernAuto ? h("h3", null, "整理方式") : h("span", { className: "dshi_cardTitle" }, "记忆整理（自动冷却 / 恢复）"),
            h("span", {
              className: "dshi_badge" + (fuseFused ? " dshi_badgeWarn" : ""),
              "data-role": "auto-fuse-badge"
            }, fuseFused ? "保护期" : (autoFuse !== null && autoFuse.statsValid === true ? "统计健康" : "观察期"))),
          // 三档模式开关（off / suggest / auto）：写宿主配置 forgetting.autoMode；
          // 行值永远以 getAutoStatus 回包为准（服务端现读）。
          h("div", { className: "dshi_row", "data-role": "auto-mode-row" },
            !modernAuto && h("span", { className: "dshi_hint", style: { minWidth: 132 } }, "模式"),
            !modernAuto && h("span", null, autoModeText(autoModeValue)),
            AUTO_MODES.map(function (mode) {
              return h("button", {
                key: mode,
                className: "dshi_btn" + (autoModeValue === mode ? " dshi_btnPrimary" : ""),
                "data-role": "auto-mode-" + mode,
                disabled: autoModeBusy || !autoModeWritable || autoData.enabled === false,
                title: autoModeWritable && autoData.enabled !== false
                  ? undefined
                  : (autoData.enabled === false
                    ? "遗忘归档模块未开启：先在宿主插件配置页开启 forgetting.enabled"
                    : "设置命名空间不可用（configForms 缺席）：请在宿主插件配置页设置 forgetting.autoMode"),
                onClick: function () { setAutoMode(mode); },
                "aria-pressed": autoModeValue === mode,
              }, (modernAuto ? { off: "暂停评估", suggest: "仅建议", auto: "自动执行" } : AUTO_MODE_LABELS)[mode]
                  + (!modernAuto && autoModeValue === mode ? "（当前）" : ""));
            })),
          modernAuto && h("small", null, ({
            off: "保留使用记录，暂不评估或执行。",
            suggest: "先查看建议，确认后才会应用。",
            auto: "按规则自动归档和恢复，可从最近执行记录撤销。"
          })[autoModeValue] || autoModeText(autoModeValue)),
          autoData.enabled === false ? h("div", { className: "dshi_hint" }, "遗忘归档模块未开启（forgetting.enabled=false）：先在宿主插件配置页开启后再使用 auto。") : null,
          !autoModeWritable ? h("div", { className: "dshi_hint" }, "设置命名空间不可用（configForms 缺席）：无法在此切换模式；请在宿主插件配置页设置 forgetting.autoMode。") : null,
          autoModePending !== null && autoModeValue !== autoModePending
            ? h("div", { className: "dshi_hint", "data-role": "auto-mode-pending" },
                "已写入配置（forgetting.autoMode=" + autoModePending + "）；服务端当前仍是 "
                + String(autoModeValue === null ? "未知" : autoModeValue)
                + "——等宿主把新配置交给插件后点「刷新」即可生效。")
            : null,
          autoModeError ? ErrorBox(autoModeError) : null,
          h("div", { className: "dshi_items" },
            statusRow("上次评估", lastEvaluatedText !== null ? lastEvaluatedText : "尚未评估（本轮评估成功后开始记录）"),
            statusRow("下次触发条件", autoNextTriggerText(autoData.nextTrigger), modernAuto ? null : "自动评估只在人类轮进行；「立即评估」不受限"),
            statusRow("保护期状态", fuseText),
            modernAuto && paramNodes.length ? h("details", null,
              h("summary", null, "查看当前规则（可在「温度」中调整）"),
              h("div", { className: "dshi_items" }, paramNodes))
            : paramNodes.length > 0 ? statusRow("auto 参数", h("span", { className: "dshi_items" }, paramNodes), "12 项热度参数中与 auto 相关的六项（改参数去「设置」页）") : null),
          // 0.5.0 转正：保护期判定原始诊断不再铺进界面（fuseText 已给结论）。
          autoData.storeError ? h("div", { className: "dshi_warn", "data-role": "auto-store-error" }, "⚠ auto 记账存储异常（按无记账降级）：" + String(autoData.storeError)) : null,
          // 0.5 第三波：执行入口拆两条（共用同一条确认行）。禁用条件只剩 mode=off /
          // 保护期 / enabled=false / busy / 对应数量为 0——suggest 不再禁用。
          h("div", { className: "dshi_row" },
            h("button", {
              className: "dshi_btn dshi_btnPrimary",
              "data-role": "auto-evaluate",
              disabled: !!props.readOnly || autoEvalLoading || autoData.enabled === false || autoModeValue === "off",
              title: autoModeValue === "off" ? "mode=off 只记账不评估：先切到「建议」或「自动」" : undefined,
              onClick: function () { runAutoEval(); }
            }, autoEvalLoading ? "评估中…" : (autoEvalData !== null ? "重新评估" : "立即评估")),
            h("button", {
              className: "dshi_btn",
              "data-role": "auto-apply-selected",
              disabled: !!props.readOnly || autoApplyBusy || !autoApplyAllowed || autoData.enabled === false || autoSelectedCount === 0,
              title: !autoApplyAllowed
                ? (autoModeValue === "off"
                  ? "mode=off 只记账不执行：先切到「建议」或「自动」"
                  : (fuseFused ? "已进入保护期：本轮不出任何可执行候选" : undefined))
                : undefined,
              onClick: function () { setAutoConfirm(true); setAutoConfirmChannel("selected"); }
            }, autoApplyBusy && autoConfirmChannel === "selected" ? "执行中…" : "应用选中（" + String(autoSelectedCount) + " 条）"),
            h("button", {
              className: "dshi_btn",
              "data-role": "auto-apply-all",
              disabled: !!props.readOnly || autoApplyBusy || !autoApplyAllowed || autoData.enabled === false || autoTotalCount === 0,
              title: !autoApplyAllowed
                ? (autoModeValue === "off"
                  ? "mode=off 只记账不执行：先切到「建议」或「自动」"
                  : (fuseFused ? "已进入保护期：本轮不出任何可执行候选" : undefined))
                : undefined,
              onClick: function () { setAutoConfirm(true); setAutoConfirmChannel("all"); }
            }, autoApplyBusy && autoConfirmChannel === "all" ? "执行中…" : "一键全应用"),
            autoModeValue === "suggest" && (!modernAuto || autoEvalData) ? h("span", { className: "dshi_hint" }, "建议模式不会自动执行：勾选候选后点「应用选中」，或直接「一键全应用」。") : null),
          autoConfirmOpen ? h("div", { className: "dshi_confirm", "data-role": "auto-confirm" },
            // 确认文案按通道分清「选中的 N 条」与「本轮全部 M 条」。
            h("div", null, autoConfirmChannel === "selected"
              ? "将执行选中的 " + String(autoSelectedCount) + " 条候选：服务端会重新评估复算，每轮最多执行 "
                + autoMaxOpsText()
                + " 条——超出本轮上限的选中项按「超限裁剪」跳过（本轮不执行），只有复算后确实不存在的才记「候选已不存在（candidate-missing）」；归档 / 恢复均可撤销。这不是预览——确认后数据立即变化。"
              : "将执行本轮全部 " + String(autoTotalCount) + " 条候选：服务端会重新评估并逐条执行（复算后 ≤ "
                + String(params.maxOpsPerRun !== undefined ? params.maxOpsPerRun : "maxOpsPerRun")
                + " 条，归档 / 恢复均可撤销）。这不是预览——确认后数据立即变化。"),
            h("div", { className: "dshi_row" },
              h("button", {
                className: "dshi_btn dshi_btnDanger", "data-role": "auto-apply-confirm",
                // 兜底：确认行正常在 N=0 已收起；若状态清理尚未落地，空选中也不允许上发。
                disabled: !!props.readOnly || autoApplyBusy || (autoConfirmChannel === "selected" && autoSelectedCount === 0),
                onClick: function () { applyAutoRun(autoConfirmChannel); }
              }, autoApplyBusy ? "执行中…" : "确认执行"),
              h("button", {
                className: "dshi_btn", disabled: autoApplyBusy,
                "data-role": "auto-apply-cancel",
                onClick: function () { setAutoConfirm(false); setAutoConfirmChannel(null); }
              }, "取消"))) : null,
          autoEval ? ErrorBox(autoEval.error) : null,
          autoEvalData !== null ? (function () {
            var replay = autoEvalData.replay && typeof autoEvalData.replay === "object" ? autoEvalData.replay : {};
            return h("div", { className: "dshi_items", "data-role": "auto-eval-result" },
              h("div", { className: "dshi_item" },
                "评估时间 " + (autoTimeText(autoEvalData.evaluatedAt) || "—")
                + " · 触发 " + autoTriggerText(autoEvalData.trigger)
                + (autoEvalData.fused === true ? " · 已进入保护期：本轮无候选" : "")),
              h("div", { className: "dshi_item dshi_hint" },
                "回放规模：topics " + String(replay.topics !== undefined ? replay.topics : "—")
                + " · groups " + String(replay.groups !== undefined ? replay.groups : "—")
                + " · alarms " + String(replay.alarms !== undefined ? replay.alarms : "—")),
              // 0.5 第三波：候选区上方「全选 / 全不选」小按钮 + 勾选计数（候选存在时才出）。
              autoEvalCandidates.length === 0
                ? h("div", { className: "dshi_item dshi_hint" }, autoEvalData.fused === true ? "保护期中：本轮不出候选。" : "本轮无候选（全部专题都在阈内）。")
                : [h("div", { key: "auto-pick-tools", className: "dshi_item", "data-role": "auto-pick-tools" },
                    h("span", { className: "dshi_hint" },
                      "本轮共 " + String(autoTotalCount) + " 条候选 · 已勾选 " + String(autoSelectedCount) + " 条："),
                    h("button", { className: "dshi_btn", "data-role": "auto-select-all",
                      onClick: function () {
                        setAutoPicks(autoEvalCandidates.map(function (candidate) { return autoCandidatePickId(candidate); }));
                      }
                    }, "全选"),
                    h("button", { className: "dshi_btn", "data-role": "auto-select-none",
                      onClick: function () { setAutoPicks([]); }
                    }, "全不选"))]
                  .concat(autoEvalCandidates.map(renderAutoCandidateRow)),
              autoEvalPlan !== null && planCounts !== null
                ? h("div", { className: "dshi_item dshi_hint", "data-role": "auto-plan-counts" },
                    "本轮计划：冷却 " + String(planCounts.cool !== undefined ? planCounts.cool : 0)
                    + " + 恢复 " + String(planCounts.restore !== undefined ? planCounts.restore : 0)
                    + " = 共 " + String(planCounts.total !== undefined ? planCounts.total : 0)
                    + " 条（每轮上限 " + String(params.maxOpsPerRun !== undefined ? params.maxOpsPerRun : "—") + "）"
                    + (autoEvalPlan.truncated === true ? "（已截断：超出上限的候选本轮不执行）" : ""))
                : null);
          })() : null,
          autoApply ? ErrorBox(autoApply.error) : null,
          autoApplyData !== null ? (function () {
            var appliedCount2 = typeof autoApplyData.applied === "number" ? autoApplyData.applied : 0;
            var skippedCount = typeof autoApplyData.skipped === "number" ? autoApplyData.skipped : 0;
            var failedCount = typeof autoApplyData.failed === "number" ? autoApplyData.failed : 0;
            var opsList = Array.isArray(autoApplyData.ops) ? autoApplyData.ops : [];
            var groupRestore = Array.isArray(autoApplyData.groupRestore) ? autoApplyData.groupRestore : [];
            return h("div", { className: "dshi_items", "data-role": "auto-apply-result" },
              h("div", { className: "dshi_item" },
                (autoApplyData.replay === true ? "重复提交：回放首次执行结果（未二次执行）。" : "执行完成。")
                + " 已执行 " + String(appliedCount2) + " · 跳过 " + String(skippedCount) + " · 失败 " + String(failedCount)
                + (autoApplyData.truncated === true ? "（截断）" : "")
                + (autoApplyData.runId ? " · runId " + String(autoApplyData.runId) : "")),
              opsList.map(renderAutoApplyOpRow),
              groupRestore.length > 0 ? h("div", { className: "dshi_item dshi_hint" }, "连组恢复 " + String(groupRestore.length) + " 条（只恢复组导航，不连坐成员）。") : null,
              appliedCount2 > 0 ? h("div", { className: "dshi_item dshi_hint" }, "可在下方「最近执行记录」对本次执行一键撤销。") : null);
          })() : null,
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_hint" }, modernAuto ? "最近执行记录（最多 5 条）" : "最近执行记录（最多 5 条；执行本轮才落 run，评估不落）")),
          autoLastRuns.length === 0
            ? h("div", { className: "dshi_hint", "data-role": "auto-runs-empty" }, "还没有执行记录。")
            : h("div", { className: "dshi_items", "data-role": "auto-runs" }, autoLastRuns.map(renderAutoRunRow)),
          autoUndo ? ErrorBox(autoUndo.error) : null,
          autoUndoData !== null ? h("div", { className: "dshi_items", "data-role": "auto-undo-result" },
            h("div", { className: "dshi_item" },
              (autoUndoData.replay === true ? "重复撤销：回放首次结论（未改动数据）。" : "撤销完成。")
              + " 回滚 " + String(typeof autoUndoData.reverted === "number" ? autoUndoData.reverted : 0)
              + " · 已是撤销态 " + String(typeof autoUndoData.alreadyUndone === "number" ? autoUndoData.alreadyUndone : 0)
              + " · 跳过 " + String(typeof autoUndoData.skipped === "number" ? autoUndoData.skipped : 0)
              + " · 失败 " + String(typeof autoUndoData.failed === "number" ? autoUndoData.failed : 0)
              + (autoUndoData.runId ? " · runId " + String(autoUndoData.runId) : ""))) : null);
      };
      if (statusView === "danger") return renderDestroyCard();
      if (statusView === "auto" && !needsPersona && !needsActive) {
        const config = forgettingConfigNow();
        const enabled = config.ready ? config.enabled : !!autoData?.enabled;
        const waiting = forgetEnable.busy || autoModeBusy || autoApplyBusy || autoEvalLoading || autoUndoBusy;
        const writable = !props.readOnly && config.ready && typeof config.scope?.mutate === "function";
        return h(fragment, null,
          h("section", { className: "si-paper", "data-role": "forgetting-settings" },
            el06("line", h("h3", null, "遗忘归档"),
              h("small", { className: enabled ? "si-good" : "si-warn" }, enabled ? "已开启" : config.ready ? "未开启" : "状态未知"),
              el06("space"),
              btn06("刷新", () => { load(); loadAutoStatus(); }, "link", { disabled: waiting }),
              btn06(enabled ? "关闭遗忘归档" : "开启遗忘归档", () => setForgettingEnabled(!enabled),
                enabled ? "" : "primary", { disabled: !writable || waiting || autoStatus?.loading,
                  "data-role": enabled ? "forgetting-disable" : "forgetting-enable" })),
            h("p", null, "开启后可评估长期未用的专题。归档保留正文，可在「已归档」中恢复。手动归组不受这个开关影响。"),
            h("small", null, "首次开启后，请重启 DSH 让自动检查生效。想逐条确认时，选择「仅建议」。"),
            !writable && h("small", null, props.readOnly ? READONLY_HINT_TEXT : "暂时无法写入设置，请检查宿主插件配置。"),
            ErrorBox(error), ErrorBox(forgetEnable.error),
            enabled && autoStatus?.error && el06("warn", "已开启，但未能读取自动整理状态。请刷新或重启 DSH。")),
          enabled && h("fieldset", { className: "si-auto-actions", disabled: props.readOnly || forgetEnable.busy },
            renderAutoCard()));
      }
      return h("div", { className: "dshi_card" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "运行状态"),
          // 0.5.0 转正：本页只留这一个刷新入口——连同 auto / 整理状态一起重取，
          // 不再在 auto 卡里放第二个「刷新」按钮。
          h("button", {
            className: "dshi_btn",
            "data-role": "status-refresh",
            title: "重新读取运行状态与整理状态",
            onClick: function () { load(); if (showWrites) loadAutoStatus(); }
          }, "刷新")),
        ErrorBox(error),
        status === null && !error ? h("div", { className: "dshi_loading" }, "加载中…") : null,
        status ? h(fragment, null,
          diagnosticsNeedsConfiguration(status)
            // 徽标文案中文化，但仍原样带出 code 字面量（排查/测试按它定位）。
            ? h("span", { className: "dshi_badge dshi_badgeWarn" },
                "需要先完成配置，记忆才能工作（",
                "needs-configuration",
                "）")
            : null,
          // 能力标签（概览页顶部一排）：开启=橙色实心，关闭=灰色、可读不可点（span
          // 不是 button，天然不可点）；title 说明数据来源 getStatus.capabilities。
          showReadonly && capabilities ? (function () {
            var known = STATUS_CAPABILITY_ORDER.filter(function (key) {
              return Object.prototype.hasOwnProperty.call(capabilities, key);
            });
            var extra = Object.keys(capabilities).filter(function (key) {
              return STATUS_CAPABILITY_ORDER.indexOf(key) < 0;
            });
            return h("div", { className: "dshi_card", "data-role": "capability-card" },
              h("div", { className: "dshi_cardTitle" }, "已启用的能力"),
              h("div", { className: "dshi_row" }, known.concat(extra).map(function (key) {
                var on = capabilities[key] === true;
                return h("span", {
                  key: key,
                  className: "dshi_capTag " + (on ? "dshi_capTagOn" : "dshi_capTagOff"),
                  "data-role": "cap-tag-" + key,
                  "data-on": on ? "true" : "false",
                  "aria-disabled": on ? "false" : "true",
                  title: "来源：getStatus.capabilities." + key + "（" + (on ? "已开启" : "已关闭，只读展示") + "）"
                }, (STATUS_CAPABILITY_LABELS[key] || key) + "：" + statusCapabilityText(capabilities[key]));
              })));
          })() : null,
          showWrites && (needsPersona || needsActive) ? h("div", { className: "dshi_card", "data-role": "enable-card" },
            h("div", { className: "dshi_row" },
              h("span", { className: "dshi_cardTitle" }, needsPersona ? "完成初始配置：默认人设卡" : "启用记忆"),
              h("span", { className: "dshi_badge dshi_badgeWarn" }, configurationState)),
            h("div", { className: "dshi_hint" }, needsPersona
              ? "记忆还没有默认人设卡：填一个卡名（例如你的项目代号），点「完成配置并启用」一次写好配置并启用记忆，下一轮对话即注入。"
              : "人设卡已配置、记忆还是 shadow 只读。确认下方根路径无误后点「启用记忆」，下一轮对话即注入记忆。"),
            h("div", { className: "dshi_items" },
              h("div", { className: "dshi_item dshi_mono", title: dataRootEcho }, "数据根 dataRoot: " + dataRootEcho),
              h("div", { className: "dshi_item dshi_mono", title: stateRootEcho }, "状态根 stateRoot: " + stateRootEcho),
              h("div", { className: "dshi_item dshi_mono" }, "根来源 rootsSource: " + rootsSourceEcho),
              h("div", { className: "dshi_hint" }, "以上根路径来自服务端解析（只读回显确认，面板不会把它们写进配置）。")),
            configScopeNow ? null : h("div", { className: "dshi_hint" },
              "设置命名空间不可用（configForms 缺席）：无法在此保存 / 启用，请用宿主插件配置页。"),
            h("label", { className: "dshi_label" }, "默认人设卡名",
              personaOptions.length > 0
                ? h("select", {
                    className: "dshi_select",
                    "data-role": "persona-select",
                    value: enablePersonaValue,
                    // needs-active 态卡名只回显不改写（与输入框口径一致）：
                    // 只在服务端已有非空卡名时禁用，快照未就绪不锁死。
                    disabled: needsActive && configPersona !== "",
                    onChange: function (event) { setPersonaDraft(event.target.value); }
                  },
                  enablePersonaValue === "" ? h("option", { key: "__unset", value: "" }, "请选择人设卡") : null,
                  enablePersonaOptionList.map(function (name) {
                    return h("option", { key: name, value: name }, name);
                  }))
                : h("input", {
                    className: "dshi_input",
                    // 草稿为空时回显当前配置值（needs-active 阶段服务端必已有卡名）。
                    value: personaDraft !== "" ? personaDraft : configPersona,
                    placeholder: "例如 amber",
                    // needs-active 态卡名只回显不改写：启用按钮只写 mode/allowActive，
                    // 不在此态顺手改默认卡（越出该状态该做的事）。快照还没就绪
                    //（configPersona 为空）时不锁死输入，避免只读+禁用死锁。
                    readOnly: needsActive && configPersona !== "",
                    onChange: function (event) { setPersonaDraft(event.target.value); }
                  })),
            ErrorBox(enableError),
            h("div", { className: "dshi_row" },
              needsPersona ? h("button", {
                className: "dshi_btn dshi_btnPrimary",
                disabled: enableBusy || personaMissing || !configScopeNow,
                onClick: function () { enableSave(true); }
              }, enableBusy ? "配置并启用中…" : "完成配置并启用") : null,
              needsActive ? h("button", {
                className: "dshi_btn dshi_btnPrimary",
                // needs-active 不写卡名，卡名缺失不该禁用启用（快照未就绪的
                // 窄窗口也不死锁，评审 attempt-3 非阻塞）。
                disabled: enableBusy || !configScopeNow,
                onClick: function () { enableSave(false); }
              }, enableBusy ? "启用中…" : "启用记忆") : null,
              personaMissing && needsPersona ? h("span", { className: "dshi_hint" }, "先填写非空卡名。") : null))
            : null,
          showReadonly ? h("div", { className: "dshi_card", "data-role": "health-card" },
            h("div", { className: "dshi_cardTitle" }, "健康状况"),
            h("div", { className: "dshi_items" },
              statusRow("运行模式", statusModeText(status.mode),
                status.mode === "active" ? "记忆正在参与对话" : "记忆当前不注入上下文"),
              statusRow("记忆作用域", statusScopeText(status.scope) || "未指定", "记忆数据属于哪个人设"),
              statusRow("服务启动", startedFlag === true ? "已就绪" : (startedFlag === false ? "未就绪" : "未知"),
                startedFlag === true ? "" : "重启 DSH 或刷新可重新探测")),
            // U3：L0/L1 占用改为彩色水位条（共用 Bar 三档），occupancyText 的
            // 「used / limit（百分比）」可读文本保留在 detail 行，不只剩视觉条。
            Bar("人设卡占用（L0）", occupancy.l0Chars, occupancy.l0Budget,
              occupancyText(occupancy.l0Chars, occupancy.l0Budget) + " · 人设卡正文已用 / 上限（不计入水位：L0 不参与 L1 软 / 硬水位统计）"),
            Bar("记忆核心占用（L1）", occupancy.l1Chars, occupancy.l1HardCap,
              occupancyText(occupancy.l1Chars, occupancy.l1HardCap) + " · 记忆核心正文已用 / 硬上限")) : null,
          // 0.5 批次 4 · C 线：整理向导提示卡（needed 时出编辑/预览卡，dismissed
          // 时出「已搁置 + 重新开始」折叠卡；其余五态返回 null 不渲染）。
          showWrites ? renderOnboardingCard() : null,
          // R8/P2-7：服务端降级告警（标记位写盘失败等）渲染在向导区域外层——
          // 不随卡片形态切换丢失，不藏不吞，注明可重试。
          showWrites && obWarning ? h("div", { className: "dshi_hint", "data-role": "onboarding-warning" }, "⚠ " + obWarning) : null,
          // （能力标签块在「健康状况」之前，见上方 capability-card。）
          // 13-5：语义召回卡（下载模型 / 重建向量 / 进度）已从本页裁撤，全客户端
          // 只在设置页「向量召回」子页保留一处。下面这些 semantic / 下载 / 重建
          // 状态槽与动作函数保留不再可达，只为冻结既有 useState 下标（多个外部
          // 测试按位预置 StatusTab 状态），不要再接回渲染。
          // 0.5 批次 4 · B 线：冷热分布（simulateTemperature base.tiers）。
          // 0.5 批次 5 · B 线：上次评估 / 下次触发 / 保护期改由下方 auto 卡用
          // getAutoStatus 真实数据展示——原先的「尚未评估」占位行与
          // evaluateEveryHours 本地推算已随之移除（推算口径被服务端权威的
          // nextTrigger 取代，不再维护第二套推断逻辑）。
          showReadonly && tempStatus && tempStatus.error === null && tempStatus.settings ? (function () {
            var settingsDto = tempStatus.settings;
            var tiers = tempStatus.sim && tempStatus.sim.base && tempStatus.sim.base.tiers
              && typeof tempStatus.sim.base.tiers === "object" ? tempStatus.sim.base.tiers : null;
            var tierOf = function (key) { return soulCharText(tiers ? Number(tiers[key]) : undefined); };
            var tierNotes = [
              ["active", "热", "最近被高频命中/引用，继续按原样参与每轮注入。"],
              ["cool", "温", "热度开始下降，仍参与注入，但已接近冷却线。"],
              ["cold", "冷", "越过冷却线，只做冷归档；正文保留，可随时读回。"],
              ["frozen", "冻结", "长期无热度，进入冻结区，只保留可检索的索引。"]
            ];
            return h("div", { className: "dshi_card", "data-role": "temperature-status-card" },
              h("div", { className: "dshi_row" },
                h("span", { className: "dshi_cardTitle" }, "冷热分布")),
              tiers
                ? h("div", { className: "dshi_tierGrid", "data-role": "temperature-tiers" },
                    tierNotes.map(function (entry) {
                      return h("div", {
                        key: entry[0],
                        className: "dshi_tierTile dshi_tier-" + entry[0],
                        "data-role": "temperature-tier-" + entry[0]
                      },
                        h("div", { className: "dshi_tierHead" },
                          h("span", null, entry[1]),
                          h("span", { className: "dshi_tierKey" }, entry[0])),
                        h("div", { className: "dshi_tierNum" }, tierOf(entry[0])),
                        h("div", { className: "dshi_tierNote", "data-role": "temperature-tier-note-" + entry[0] }, entry[2]));
                    }))
                : null,
              h("div", { className: "dshi_hint" },
                tiers
                  ? "按当前参数回放账本得到的分级分布（只读，不代表已归档）。"
                  : "当前模式（shadow / 未启动）不支持回放模拟；切到 active 后可见。"));
          })() : null,
          // 0.5 批次 5 · B 线：记忆整理 auto 卡（三档模式开关 / 立即评估清单 /
          // 执行本轮 / 一键撤销 / 上次评估 / 下次触发 / 保护期状态）。取数失败整卡
          // 静默隐藏（shadow / 未启动属预期，不是错误）；遗忘模块未开启时由上面的
          // enable 卡顶上（0.5.0 转正：不再让整页只剩空壳）。
          showWrites ? renderForgettingEnableCard() : null,
          showWrites ? renderAutoCard() : null,
          // 0.4 S6 危险操作卡（卸载并清除数据）已迁到设置页「数据与卸载」子页
          //（renderDestroyCard + view="danger"）；概览/整理页不再出现该入口。
          // 0.5.0 转正：概览页不再展示「技术细节 / 完整 DTO」——原始字段对人没有信息量，
          // 排查走 RPC 日志与命令；界面只留可读结论。
        ) : null);
    }

    function normalizeGraph(value) {
      var nodes = [];
      var rawNodes = value && (value.nodes || value.cards || (value.graph && value.graph.nodes)) || [];
      if (!Array.isArray(rawNodes)) rawNodes = [];   // DTO 守卫：绝不把对象当数组遍历
      for (var i = 0; i < rawNodes.length; i++) {
        var raw = rawNodes[i];
        nodes.push({
          id: String(raw.id ?? raw.key ?? raw.cardId ?? i),
          title: String(raw.title ?? raw.key ?? raw.summary ?? raw.id ?? ("node-" + i)),
          vitality: String(raw.vitality ?? "ephemeral"),
          state: String(raw.state ?? "active"),
          revision: raw.revision,
          raw: raw
        });
      }
      var rawEdges = value && (value.edges || value.links || (value.graph && value.graph.edges)) || [];
      if (!Array.isArray(rawEdges)) rawEdges = [];   // DTO 守卫：同上
      var edges = [];
      for (var j = 0; j < rawEdges.length; j++) {
        var edge = rawEdges[j];
        var from = String(edge.from ?? edge.source ?? edge.a ?? "");
        var to = String(edge.to ?? edge.target ?? edge.b ?? "");
        if (from && to) edges.push({
          from: from,
          to: to,
          rel: edge.rel ?? edge.kind,
          // 5D 跨簇边约定（与 5C 对齐）：level 2 保留指向簇外的边时，随边带端点
          // 所属簇 key（服务端字段未就绪前客户端按此约定兼容；缺省 null → 外部
          // 端点只画静态小标记、不带跳转）。snake_case 别名一并容忍。
          fromCluster: edgeClusterRefOf(edge.fromCluster ?? edge.from_cluster),
          toCluster: edgeClusterRefOf(edge.toCluster ?? edge.to_cluster),
        });
      }
      return { nodes: nodes, edges: edges };
    }

    // 边的端点簇引用归一（5D 跨簇边约定）：非空字符串才有效，其余一律 null。
    function edgeClusterRefOf(value) {
      return typeof value === "string" && value !== "" ? value : null;
    }

    // getGraph 的节点 → { id: title }。候选页只拿到 64 位 hex id，
    // 用这张映射表把「是哪张卡」还原出来（拉不到就退化成短 id）。
    function titleMapOf(graph) {
      var normalized = normalizeGraph(graph);
      var map = {};
      for (var i = 0; i < normalized.nodes.length; i++) {
        var node = normalized.nodes[i];
        map[node.id] = node.title;
      }
      return map;
    }

    // 实体聚类的实体名：取 raw.entities[0]，字符串直接用；对象取 name/id/key。
    // 拿不到（undefined / 空数组 / 空串）返回 null → 中性色。
    function entityKeyOf(node) {
      var entities = node && node.raw && node.raw.entities;
      if (!Array.isArray(entities) || entities.length === 0) return null;
      var first = entities[0];
      var key = first && typeof first === "object" ? (first.name ?? first.id ?? first.key) : first;
      if (key === undefined || key === null) return null;
      var text = String(key);
      return text === "" ? null : text;
    }

    // FNV-1a 稳定哈希 → 固定 6 色调色板下标。同一实体名永远同色，无随机。
    // 调色板走 circle 内联 style（reviewer q-1ba8addcbcd85a30：不新增 dshi_* 类名）。
    var CLUSTER_PALETTE = ["#4c8bf5", "#d29922", "#8250df", "#1a7f37", "#bf3989", "#0969da"];
    var NEUTRAL_FILL = "var(--dsw-alias-label-secondary,#6b7280)";
    function clusterIndexOf(text) {
      var hash = 0x811c9dc5;
      for (var i = 0; i < text.length; i++) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
      }
      return hash % 6;
    }
    function clusterFillOf(node) {
      var entityKey = entityKeyOf(node);
      return entityKey === null ? NEUTRAL_FILL : CLUSTER_PALETTE[clusterIndexOf(entityKey)];
    }
    // 存续类型描边色：evergreen 绿、ephemeral 蓝、非 active 灰（填充让位给聚类色）。
    function vitalityStrokeOf(node) {
      return node.state !== "active" ? "var(--dsw-alias-label-tertiary,#8b93a1)"
        : node.vitality === "evergreen" ? "var(--dsw-alias-state-success-primary,#1a7f37)"
        : "var(--dsw-alias-state-business-primary,#3964fe)";
    }

    // 节点半径按重要度：r = 10 + min(8, 2*degree)，degree 缺失或非数字按 0。
    function nodeRadiusOf(node) {
      var raw = node && node.raw;
      var degree = raw ? Number(raw.degree) : 0;
      if (!Number.isFinite(degree) || degree < 0) degree = 0;
      return 10 + Math.min(8, 2 * degree);
    }

    // 手写 Fruchterman–Reingold 力导向布局（不引依赖、不加构建）。
    // 初始位置按节点稳定顺序摆到圆上（不用 Math.random，同一份数据两次调用结果完全一致）；
    // 120 轮迭代：点对斥力 k=sqrt(W*H/n)、边为弹簧、中心回归力，温度从 W/8 线性降到 0，
    // 位移限幅后夹在 [pad, W-pad] × [pad, H-pad] 内。
    // 迭代后：包围盒等比归一化到 [2*pad, W-2*pad] × [2*pad, H-2*pad] 并居中（防全图贴边），
    // 再做 ≤30 轮确定性分离收尾（两两距离拉到 r_i+r_j+6 以上，保证不重合、标签不叠），
    // 全程坐标保证有限值。（收敛三层修复见 review-rework a1：中心回归 / 归一化 / 分离。）
    // C3（审计 P2-3）：全流程是 O(n²)（120 轮点对斥力 + ≤60 轮两两分离），节点数无上限
    // 时大库会在主线程冻结秒级以上。超过上限即降级为「圆形静布」：直接返回初始圆环
    // 位置（确定性、无迭代、O(n)），GraphTab 顶部给出提示。阈值取 500 的依据：
    // - 主线程耗时预算：斥力 ≈ 120×n²/2 点对、分离 ≈ ≤60×n²/2 点对。n=500 时合计
    //   ≈2×10⁷ 次点对计算，主线程一次性开销约 0.1~0.3s，且布局 useMemo 只在图变化时
    //   重跑一次，可接受；n=1000 时计算量翻 4 倍起，进入秒级冻结区。
    // - 几何上限：800×380 画布、半径 ≥10 的圆，两两不重叠最多放几百个，超过后
    //   「不重合、标签不叠」的布局承诺本就放不下，力导向的精度优势失去意义。
    // - 既有 60/200 节点布局承诺（R8 用例）留有 2.5 倍余量，不受影响。
    var FORCE_LAYOUT_MAX_NODES = 500;
    function forceLayout(nodes, edges) {
      var W = 800;
      var H = 460;
      var PAD = 30;
      var ITERATIONS = 120;
      var positions = {};
      var count = nodes.length;
      if (count === 0) return positions;
      for (var i = 0; i < count; i++) {
        var angle = (2 * Math.PI * i) / count - Math.PI / 2;
        positions[nodes[i].id] = { x: 400 + 260 * Math.cos(angle), y: 230 + 140 * Math.sin(angle) };
      }
      // C3 降级路径：超上限跳过全部 O(n²) 迭代与分离，直接用初始圆环（确定性静布）。
      if (count > FORCE_LAYOUT_MAX_NODES) return positions;
      if (count === 1) { positions[nodes[0].id] = { x: 400, y: 230 }; return positions; }
      // 半径预计算：分离收尾按 r_i + r_j + 6 判定
      var radii = [];
      for (var r0 = 0; r0 < count; r0++) radii.push(nodeRadiusOf(nodes[r0]));
      var k = Math.sqrt((W * H) / count);
      // 边去重：同一对节点的多条边只算一根弹簧，保证布局稳定
      var pairSeen = {};
      var springs = [];
      for (var e = 0; e < edges.length; e++) {
        var from = edges[e].from;
        var to = edges[e].to;
        if (from === to || !positions[from] || !positions[to]) continue;
        var pair = from < to ? from + "\u0000" + to : to + "\u0000" + from;
        if (pairSeen[pair]) continue;
        pairSeen[pair] = true;
        springs.push({ from: from, to: to });
      }
      var disp = {};
      for (var iter = 0; iter < ITERATIONS; iter++) {
        var temp = (W / 8) * (1 - iter / ITERATIONS);   // W/8 线性降到 0
        for (var a = 0; a < count; a++) disp[nodes[a].id] = { x: 0, y: 0 };
        // 斥力：所有点对
        for (var u = 0; u < count; u++) {
          for (var v = u + 1; v < count; v++) {
            var pu = positions[nodes[u].id];
            var pv = positions[nodes[v].id];
            var dx = pu.x - pv.x;
            var dy = pu.y - pv.y;
            var dist = Math.sqrt(dx * dx + dy * dy);
            if (!Number.isFinite(dist) || dist < 0.01) {
              // 完全重合：给一个确定性的方向（按对下标取奇偶），避免 NaN 与随机
              dx = (u + v) % 2 === 0 ? 1 : -1;
              dy = (u * 3 + v * 7) % 2 === 0 ? 1 : -1;
              dist = 1;
            }
            var force = (k * k) / dist;
            var fx = (dx / dist) * force;
            var fy = (dy / dist) * force;
            disp[nodes[u].id].x += fx;
            disp[nodes[u].id].y += fy;
            disp[nodes[v].id].x -= fx;
            disp[nodes[v].id].y -= fy;
          }
        }
        // 引力：边为弹簧
        for (var s = 0; s < springs.length; s++) {
          var pf = positions[springs[s].from];
          var pt = positions[springs[s].to];
          var sdx = pt.x - pf.x;
          var sdy = pt.y - pf.y;
          var sdist = Math.sqrt(sdx * sdx + sdy * sdy);
          if (!Number.isFinite(sdist) || sdist < 0.01) continue;
          var attract = (sdist * sdist) / k;
          var ax = (sdx / sdist) * attract;
          var ay = (sdy / sdist) * attract;
          disp[springs[s].from].x += ax;
          disp[springs[s].from].y += ay;
          disp[springs[s].to].x -= ax;
          disp[springs[s].to].y -= ay;
        }
        // 中心回归力：把成分往画布中心轻轻拉，避免整图被斥力推到四边后被夹取压成一摞
        for (var c = 0; c < count; c++) {
          var cid = nodes[c].id;
          disp[cid].x += 0.02 * (W / 2 - positions[cid].x);
          disp[cid].y += 0.02 * (H / 2 - positions[cid].y);
        }
        // 限幅位移 + 夹取到画布内
        for (var b = 0; b < count; b++) {
          var id = nodes[b].id;
          var d = disp[id];
          var len = Math.sqrt(d.x * d.x + d.y * d.y);
          if (Number.isFinite(len) && len > temp && len > 0) {
            d.x = (d.x / len) * temp;
            d.y = (d.y / len) * temp;
          }
          var p = positions[id];
          p.x = Math.min(W - PAD, Math.max(PAD, p.x + (Number.isFinite(d.x) ? d.x : 0)));
          p.y = Math.min(H - PAD, Math.max(PAD, p.y + (Number.isFinite(d.y) ? d.y : 0)));
        }
      }
      // 迭代后归一化：包围盒等比缩放到 [2*PAD, W-2*PAD] × [2*PAD, H-2*PAD] 并居中，
      // 消掉「全图贴边」；退化（宽高都为 0 的单点团）直接置画布中心。
      var minX = Infinity;
      var minY = Infinity;
      var maxX = -Infinity;
      var maxY = -Infinity;
      for (var n1 = 0; n1 < count; n1++) {
        var p1 = positions[nodes[n1].id];
        if (p1.x < minX) minX = p1.x;
        if (p1.x > maxX) maxX = p1.x;
        if (p1.y < minY) minY = p1.y;
        if (p1.y > maxY) maxY = p1.y;
      }
      var bw = maxX - minX;
      var bh = maxY - minY;
      if (bw === 0 && bh === 0) {
        for (var z = 0; z < count; z++) {
          positions[nodes[z].id] = { x: W / 2, y: H / 2 };
        }
      } else {
        var scaleW = bw > 0 ? (W - 4 * PAD) / bw : Infinity;
        var scaleH = bh > 0 ? (H - 4 * PAD) / bh : Infinity;
        var scale = Math.min(scaleW, scaleH);
        var offsetX = bw > 0 ? (W - bw * scale) / 2 : W / 2;
        var offsetY = bh > 0 ? (H - bh * scale) / 2 : H / 2;
        for (var n2 = 0; n2 < count; n2++) {
          var pn = positions[nodes[n2].id];
          pn.x = bw > 0 ? (pn.x - minX) * scale + offsetX : W / 2;
          pn.y = bh > 0 ? (pn.y - minY) * scale + offsetY : H / 2;
        }
      }
      // 确定性分离收尾：≤30 轮，把距离 < (r_i + r_j + 6) 的点对沿连线各推一半
      // （dist≈0 给确定性方向），推完夹回画布。保证两两中心距离 > 6、圆面不叠。
      // 奇偶轮交替扫描方向（升序/降序都由下标决定，仍无随机），避免同一批最紧
      // 点对每轮都被后面的推挤侵蚀。
      var SEPARATION_ROUNDS = 30;
      for (var round = 0; round < SEPARATION_ROUNDS; round++) {
        var moved = false;
        var forward = round % 2 === 0;
        for (var u2 = 0; u2 < count; u2++) {
          var ui = forward ? u2 : count - 1 - u2;
          for (var v2 = ui + 1; v2 < count; v2++) {
            var qu = positions[nodes[ui].id];
            var qv = positions[nodes[v2].id];
            var qx = qu.x - qv.x;
            var qy = qu.y - qv.y;
            var qdist = Math.sqrt(qx * qx + qy * qy);
            var needed = radii[ui] + radii[v2] + 6;
            if (Number.isFinite(qdist) && qdist >= needed) continue;
            if (!Number.isFinite(qdist) || qdist < 0.01) {
              qx = (ui + v2) % 2 === 0 ? 1 : -1;
              qy = (ui * 3 + v2 * 7) % 2 === 0 ? 1 : -1;
              qdist = 1;
            }
            var push = (needed - qdist) / 2;
            var ux2 = (qx / qdist) * push;
            var uy2 = (qy / qdist) * push;
            qu.x += ux2;
            qu.y += uy2;
            qv.x -= ux2;
            qv.y -= uy2;
            moved = true;
          }
        }
        for (var c2 = 0; c2 < count; c2++) {
          var pc = positions[nodes[c2].id];
          pc.x = Math.min(W - PAD, Math.max(PAD, pc.x));
          pc.y = Math.min(H - PAD, Math.max(PAD, pc.y));
        }
        if (!moved) break;
      }
      // 末段兜底：只保「两两距离 > 6」的硬下限。r_i+r_j+6 的间距在超密图（数百节点）
      // 里几何上放不下，主分离跑完后仍可能有个别点对被挤穿 6——这里用小阈值继续
      // 纯推挤（固定 ≤30 轮、同款确定性方向与夹取），把下限顶回 6 以上。
      var FLOOR_ROUNDS = 30;
      for (var round2 = 0; round2 < FLOOR_ROUNDS; round2++) {
        var moved2 = false;
        var forward2 = round2 % 2 === 0;
        for (var w = 0; w < count; w++) {
          var wi = forward2 ? w : count - 1 - w;
          for (var w2 = wi + 1; w2 < count; w2++) {
            var rw = positions[nodes[wi].id];
            var rw2 = positions[nodes[w2].id];
            var wx = rw.x - rw2.x;
            var wy = rw.y - rw2.y;
            var wdist = Math.sqrt(wx * wx + wy * wy);
            if (Number.isFinite(wdist) && wdist >= 7) continue;
            if (!Number.isFinite(wdist) || wdist < 0.01) {
              wx = (wi + w2) % 2 === 0 ? 1 : -1;
              wy = (wi * 3 + w2 * 7) % 2 === 0 ? 1 : -1;
              wdist = 1;
            }
            var wpush = (7 - wdist) / 2;
            var wdx = (wx / wdist) * wpush;
            var wdy = (wy / wdist) * wpush;
            rw.x += wdx;
            rw.y += wdy;
            rw2.x -= wdx;
            rw2.y -= wdy;
            moved2 = true;
          }
        }
        for (var c3 = 0; c3 < count; c3++) {
          var pc3 = positions[nodes[c3].id];
          pc3.x = Math.min(W - PAD, Math.max(PAD, pc3.x));
          pc3.y = Math.min(H - PAD, Math.max(PAD, pc3.y));
        }
        if (!moved2) break;
      }
      return positions;
    }

    // ── 标签去重叠（0.2.3 实测反馈：节点被力导向挤在中间后，十来个标签全叠在一起）──
    // forceLayout 之后、渲染之前算一次确定性排布：无 Math.random、同一份数据两次
    // 调用结果完全一致。输入 nodes + layout + nodeRadiusOf（+ 强制画标签的节点 id
    // 清单），输出 id → { x, y, anchor, text, forced } 或 null（四锚皆撞不画）。
    // 字号 10px（.dshi_nodeLabel）：ASCII 按 6px、CJK/全角（以及其余非 ASCII）按
    // 10px 估宽，再加 4px 余量；高度按 12px。
    var LABEL_CHAR_WIDE = 10;
    var LABEL_CHAR_NARROW = 6;
    var LABEL_MARGIN = 4;
    var LABEL_HEIGHT = 12;
    var LABEL_MAX_WIDTH = 120;
    var LABEL_GAP = 2;       // 标签矩形之间至少留 2px 间距
    var LABEL_NODE_PAD = 2;  // 节点圆用 (x±(r+2), y±(r+2)) 方框近似
    // 0.3：SVG viewBox 尺寸唯一事实来源（GraphTab 的 viewBox 与标签画布判定共用，
    // 之前 800×380 只写在 viewBox 字符串里，标签排布不知道画布边界，四角标签被裁）。
    var GRAPH_VIEW_W = 800;
    var GRAPH_VIEW_H = 460;

    // 标签矩形是否完整落在画布内（viewBox 外的部分会被 SVG 裁掉，等于看不见）。
    function labelRectInCanvas(rect) {
      return rect.x >= 0 && rect.y >= 0
        && rect.x + rect.w <= GRAPH_VIEW_W && rect.y + rect.h <= GRAPH_VIEW_H;
    }
    // 把矩形平移钳回画布内（只平移、不缩放：标签最宽 120px / 高 12px，画布
    // 800×380 装得下，异常入参保守返回 null）。返回新矩形，不改入参。
    function clampLabelRectToCanvas(rect) {
      if (rect.w > GRAPH_VIEW_W || rect.h > GRAPH_VIEW_H) return null;
      var x = Math.min(Math.max(rect.x, 0), GRAPH_VIEW_W - rect.w);
      var y = Math.min(Math.max(rect.y, 0), GRAPH_VIEW_H - rect.h);
      if (x === rect.x && y === rect.y) return rect;
      return { x: x, y: y, w: rect.w, h: rect.h };
    }
    // 从（可能被钳回后的）矩形反推文本锚点坐标：与 labelRectOf 的展开方向互逆。
    function labelAnchorFromRect(rect, anchorKind) {
      return {
        x: anchorKind === "end" ? rect.x + rect.w : anchorKind === "middle" ? rect.x + rect.w / 2 : rect.x,
        y: rect.y + rect.h / 2,
        anchor: anchorKind
      };
    }

    function estimateLabelWidth(text) {
      var width = LABEL_MARGIN;
      for (var i = 0; i < text.length; i++) {
        width += text.charCodeAt(i) < 0x80 ? LABEL_CHAR_NARROW : LABEL_CHAR_WIDE;
      }
      return width;
    }

    // 估算宽度超过 120px 时按字符累加截断并补「…」；高代理项不收尾，避免在半个字上切。
    function truncateLabelText(title) {
      if (estimateLabelWidth(title) <= LABEL_MAX_WIDTH) return title;
      var kept = "";
      for (var i = 0; i < title.length; i++) {
        var code = title.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) continue;
        if (estimateLabelWidth(title.slice(0, i + 1) + "…") > LABEL_MAX_WIDTH) break;
        kept = title.slice(0, i + 1);
      }
      return kept + "…";
    }

    // 标签矩形：锚点 y 视作垂直居中（上下各 6px），x 按 text-anchor 方向展开。
    function labelRectOf(anchor, width) {
      var x = anchor.anchor === "end" ? anchor.x - width
        : anchor.anchor === "middle" ? anchor.x - width / 2 : anchor.x;
      return { x: x, y: anchor.y - LABEL_HEIGHT / 2, w: width, h: LABEL_HEIGHT };
    }

    // 矩形相交；gap>0 时两矩形净距不足 gap 也算相交（标签之间的 2px 间距）。
    function rectsCollide(a, b, gap) {
      return !(a.x >= b.x + b.w + gap || b.x >= a.x + a.w + gap
        || a.y >= b.y + b.h + gap || b.y >= a.y + a.h + gap);
    }

    // 度数读取口径与 nodeRadiusOf 一致（raw.degree，非数字按 0）。
    function nodeDegreeOf(node) {
      var raw = node && node.raw;
      var degree = raw ? Number(raw.degree) : 0;
      return Number.isFinite(degree) && degree > 0 ? degree : 0;
    }

    // 四个候选锚点：右侧（左对齐）、左侧（end 对齐）、下方（居中）、上方（居中）。
    function labelAnchorsOf(position, radius) {
      return [
        { x: position.x + radius + 4, y: position.y + 4, anchor: "start" },
        { x: position.x - radius - 4, y: position.y + 4, anchor: "end" },
        { x: position.x, y: position.y + radius + 14, anchor: "middle" },
        { x: position.x, y: position.y - radius - 8, anchor: "middle" }
      ];
    }

    function labelLayoutOf(nodes, layout, radiusOf, forcedIds) {
      var placements = {};
      var count = Array.isArray(nodes) ? nodes.length : 0;
      if (count === 0) return placements;
      var forced = {};
      if (Array.isArray(forcedIds)) {
        for (var f = 0; f < forcedIds.length; f++) {
          if (forcedIds[f] !== null && forcedIds[f] !== undefined) forced[String(forcedIds[f])] = true;
        }
      }
      // 所有节点圆的方框近似都参与碰撞判定
      var nodeBoxes = [];
      for (var n0 = 0; n0 < count; n0++) {
        var pos0 = layout[nodes[n0].id];
        if (!pos0) continue;
        var pad0 = radiusOf(nodes[n0]) + LABEL_NODE_PAD;
        nodeBoxes.push({ x: pos0.x - pad0, y: pos0.y - pad0, w: pad0 * 2, h: pad0 * 2 });
      }
      // 排序：度降序，再 id 升序——度大的节点先挑位，标签顺序与数据顺序解耦
      var order = nodes.slice().sort(function (a, b) {
        var byDegree = nodeDegreeOf(b) - nodeDegreeOf(a);
        if (byDegree !== 0) return byDegree;
        var ai = String(a.id);
        var bi = String(b.id);
        return ai < bi ? -1 : ai > bi ? 1 : 0;
      });
      var placedRects = [];
      for (var i = 0; i < order.length; i++) {
        var node = order[i];
        var id = String(node.id);
        if (forced[id]) continue;   // 强制标签最后单独画，不占普通排布
        var position = layout[node.id];
        if (!position) { placements[id] = null; continue; }
        var radius = radiusOf(node);
        var text = truncateLabelText(node.title);
        var width = estimateLabelWidth(text);
        var anchors = labelAnchorsOf(position, radius);
        var chosen = null;
        for (var a = 0; a < anchors.length && chosen === null; a++) {
          var rect = labelRectOf(anchors[a], width);
          // 0.3：画布边界纳入锚点判定——viewBox 外的矩形再干净也看不见。
          // 每个锚点先试原位（须完整在画布内），不行再试平移钳回画布后的位置；
          // 两条路都过碰撞检查，「标签两两不相交、不压节点圆」的承诺不变。
          var candidates = [];
          if (labelRectInCanvas(rect)) candidates.push({ rect: rect, anchor: anchors[a] });
          var clamped = clampLabelRectToCanvas(rect);
          if (clamped !== null && clamped !== rect) candidates.push({ rect: clamped, anchor: labelAnchorFromRect(clamped, anchors[a].anchor) });
          for (var c = 0; c < candidates.length; c++) {
            var candRect = candidates[c].rect;
            var hit = false;
            for (var p = 0; p < placedRects.length; p++) {
              if (rectsCollide(candRect, placedRects[p], LABEL_GAP)) { hit = true; break; }
            }
            for (var b = 0; !hit && b < nodeBoxes.length; b++) {
              if (rectsCollide(candRect, nodeBoxes[b], 0)) { hit = true; break; }
            }
            if (!hit) { chosen = candidates[c]; break; }
          }
        }
        if (!chosen) { placements[id] = null; continue; }   // 四锚（含钳回位置）皆撞：不渲染该标签
        placedRects.push(chosen.rect);
        placements[id] = {
          x: chosen.anchor.x, y: chosen.anchor.y, anchor: chosen.anchor.anchor,
          text: text, width: width, forced: false
        };
      }
      // hover / 选中节点的标签永远画：强制右侧、不参与碰撞判定、渲染在最上层。
      // 0.3：贴右缘时同样把矩形钳回画布内（只平移），不参与碰撞判定的口径不变。
      for (var j = 0; j < order.length; j++) {
        var node2 = order[j];
        var id2 = String(node2.id);
        if (!forced[id2]) continue;
        var position2 = layout[node2.id];
        if (!position2) { placements[id2] = null; continue; }
        var radius2 = radiusOf(node2);
        var text2 = truncateLabelText(node2.title);
        var width2 = estimateLabelWidth(text2);
        var anchor2 = { x: position2.x + radius2 + 4, y: position2.y + 4, anchor: "start" };
        var rect2 = clampLabelRectToCanvas(labelRectOf(anchor2, width2));
        var anchorOut = rect2 === null ? anchor2 : labelAnchorFromRect(rect2, "start");
        placements[id2] = {
          x: anchorOut.x, y: anchorOut.y, anchor: "start",
          text: text2, width: width2, forced: true
        };
      }
      return placements;
    }

    // hover 邻居高亮的邻接表：id → 直接邻居 id 集合。
    function adjacencyOf(normalized) {
      var adj = {};
      for (var i = 0; i < normalized.nodes.length; i++) adj[normalized.nodes[i].id] = {};
      for (var j = 0; j < normalized.edges.length; j++) {
        var from = normalized.edges[j].from;
        var to = normalized.edges[j].to;
        if (from === to || !adj[from] || !adj[to]) continue;
        adj[from][to] = true;
        adj[to][from] = true;
      }
      return adj;
    }

    // ── 0.4-S7 两级视图（闪回图谱方案 B）：首屏只画簇圆，点开进簇再画节点与连线 ──
    // 簇数据来自 getGraph level=1（clusters，服务端已按 count 降序、同数按 key 字典序）。
    // 单卡簇（count===1）降级成一个点：不画簇圆边框；空簇（count<=0）不渲染。
    var CLUSTER_DOT_RADIUS = 5;
    function clusterRadiusOf(count) {
      return Math.round(18 + Math.min(30, 4 * Math.sqrt(Math.max(1, count))));
    }
    // 确定性网格布点：按画布等分，不随机、不迭代（簇圆不参与力导向）。
    function clusterPositionsOf(clusters) {
      var positions = {};
      var count = Array.isArray(clusters) ? clusters.length : 0;
      if (count === 0) return positions;
      var cols = Math.max(1, Math.ceil(Math.sqrt(count)));
      var rows = Math.ceil(count / cols);
      for (var i = 0; i < count; i++) {
        var key = clusters[i] && clusters[i].key;
        if (key === undefined || key === null) continue;
        positions[String(key)] = {
          x: GRAPH_VIEW_W * ((i % cols) + 1) / (cols + 1),
          y: GRAPH_VIEW_H * (Math.floor(i / cols) + 1) / (rows + 1)
        };
      }
      return positions;
    }
    // 簇圆配色与节点实体聚类同源（同一主实体同一色），未分类走中性色。
    function clusterStrokeOf(key) {
      return key === "__unclustered__" ? NEUTRAL_FILL : CLUSTER_PALETTE[clusterIndexOf(String(key))];
    }
    // 5D 跨簇边：外部端点标记位置——从簇内端点沿「远离画布中心」方向推出固定
    // 距离并钳在画布内（确定性、无迭代、无随机）。
    function externalMarkerPos(internal) {
      var dx = internal.x - GRAPH_VIEW_W / 2;
      var dy = internal.y - GRAPH_VIEW_H / 2;
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var dist = 44;
      return {
        x: Math.max(14, Math.min(GRAPH_VIEW_W - 14, internal.x + (dx / len) * dist)),
        y: Math.max(14, Math.min(GRAPH_VIEW_H - 14, internal.y + (dy / len) * dist))
      };
    }
    // 外部端点标记的簇名可见文本（截断）；完整名进 <title> / aria-label。
    function shortClusterLabel(key) {
      var text = String(key ?? "");
      return text.length > 12 ? text.slice(0, 10) + "…" : text;
    }

    function GraphTab(props) {
      var state = useState(null);
      var graph = state[0];
      var setGraph = state[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var selectedState = useState(null);
      var selected = selectedState[0];
      var setSelected = selectedState[1];
      var viewState = useState({ x: 0, y: 0, k: 1 });
      var view = viewState[0];
      var setView = viewState[1];
      // hover 邻居高亮：当前悬停的节点 id（离开即置 null）。
      var hoverState = useState(null);
      var hoverId = hoverState[0];
      var setHoverId = hoverState[1];
      // 搜索定位：输入框文本 + 无匹配提示。
      var searchState = useState("");
      var search = searchState[0];
      var setSearch = searchState[1];
      var searchMissState = useState(false);
      var searchMiss = searchMissState[0];
      var setSearchMiss = searchMissState[1];
      // P1-2：本 tab 的会话守卫 holder（新 state 一律追加在既有 state 之后）。
      var tabGuardState = useState({ sessionId: props.sessionId, gen: 0 });
      var tabGuard = makeTabSessionGuard(props, tabGuardState[0]);
      tabGuard.track(); // 每次渲染同步：会话一换，在途响应即刻过期
      // 0.4-S7 两级视图：null = 首屏簇圆（getGraph level=1）；字符串 = 已进簇
      // （getGraph level=2，值是 cluster key）。新 state 追加在既有 state 之后。
      var activeClusterState = useState(null);
      var activeCluster = activeClusterState[0];
      var setActiveCluster = activeClusterState[1];
      // #9a026e：getGraph 在途标记。进簇/返回那一瞬间 graph 还是上一次响应（旧
      // level=1 数据），过渡期不能拿旧图渲染空态文案——渲染处按本标记走「加载中…」，
      // focusMiss 也不判 miss。初值 false：首帧 graph 本就是 null，走既有「加载中…」
      // 分支；首个 sessionId effect 里的 load() 会同步把它拉起。
      var graphLoadingState = useState(false);
      var graphLoading = graphLoadingState[0];
      var setGraphLoading = graphLoadingState[1];
      var dragRef = useRef(null);
      var wrapRef = useRef(null);
      // F7：只读态（另一实例在写）写按钮置灰；F4：时间线跳转目标（type 必须是 spark）。
      var ro = props.readOnly === true;
      var focusTarget = props.focusTarget && props.focusTarget.type === "spark" ? props.focusTarget : null;
      // 滚轮缩放：以指针位置为锚点，缩放范围与按钮一致（0.3~3）。
      // React 的 onWheel 在部分宿主里被登记成 passive（preventDefault 无效、滚轮会连带
      // 滚动整个面板），所以这里挂原生 listener 并显式 passive:false。
      useEffect(function () {
        var element = wrapRef.current;
        if (!element || typeof element.addEventListener !== "function") return undefined;
        var onWheel = function (event) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          var delta = Number(event && event.deltaY);
          if (!Number.isFinite(delta) || delta === 0) return;
          var factor = delta > 0 ? 1 / 1.12 : 1.12;
          var rect = typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
          var clientX = Number(event && event.clientX);
          var clientY = Number(event && event.clientY);
          setView(function (prev) {
            var current = prev && Number.isFinite(prev.k) ? prev : { x: 0, y: 0, k: 1 };
            var nextK = Math.min(3, Math.max(0.3, current.k * factor));
            if (nextK === current.k) return current;
            // 锚点默认取画布中心；拿得到指针位置时换算到 viewBox 坐标（800×380）。
            var pivot = { x: 400, y: 230 };
            if (rect && rect.width > 0 && rect.height > 0 && Number.isFinite(clientX) && Number.isFinite(clientY)) {
              pivot = {
                x: (clientX - rect.left) * 800 / rect.width,
                y: (clientY - rect.top) * GRAPH_VIEW_H / rect.height
              };
            }
            var ratio = nextK / current.k;
            return { x: pivot.x - (pivot.x - current.x) * ratio, y: pivot.y - (pivot.y - current.y) * ratio, k: nextK };
          });
        };
        element.addEventListener("wheel", onWheel, { passive: false });
        return function () {
          if (typeof element.removeEventListener === "function") element.removeEventListener("wheel", onWheel);
        };
      }, [graph]);
      // 0.4-S7：按视图层级拉取——首屏 level=1（只拿簇），进簇 level=2（簇内节点与边），
      // 时间线跳转 focusTarget 在途时走不带参数的全量兼容路径（跳转选中逻辑依赖节点）。
      // candidates 页的 id→title 映射继续走它自己的全量调用，与本函数无关。
      var load = async function (requestedCluster) {
        var origin = tabGuard.mark();
        setGraphLoading(true); // #9a026e：请求在途，过渡期渲染走「加载中…」
        setError(null);
        try {
          var clusterKey = requestedCluster === undefined ? activeCluster : requestedCluster;
          var payload = focusTarget ? {} : (clusterKey ? { level: 2, cluster: clusterKey } : { level: 1 });
          var result = await props.dsh.call("getGraph", props.sessionId, payload);
          if (tabGuard.isStale(origin)) return; // P1-2：会话已切换，丢弃旧响应
          setGraph(result);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setGraph(null); if (!reportSessionUnavailable(e, props, setError)) setError(e);
        } finally {
          // #9a026e：请求落地（成功或失败）清除在途标记。会话已切换（isStale）时
          // 不清——旧会话的迟到响应没资格动新会话 load() 刚设的加载态，否则 A 的
          // 响应会把 B 的「加载中…」误关，A 的加载态也由此不带进 B。
          if (!tabGuard.isStale(origin)) setGraphLoading(false);
        }
      };
      // 进簇：复位选中与视口，再拉 level=2（显式传 key，避免闭包读到旧 state）。
      var enterCluster = function (cluster) {
        var key = cluster && typeof cluster.key === "string" && cluster.key !== "" ? cluster.key : null;
        if (!key) return;
        setActiveCluster(key);
        setSelected(null);
        setView({ x: 0, y: 0, k: 1 });
        load(key);
      };
      // 返回首屏：复位选中与视口，重拉 level=1。
      var backToAll = function () {
        setActiveCluster(null);
        setSelected(null);
        setView({ x: 0, y: 0, k: 1 });
        load(null);
      };
      // P2（rework）：切会话时两级视图状态一并复位——旧会话的簇状态（activeCluster）
      // 不能带进新会话（否则会拿 A 的簇名请求 B 的 level=2，拿到空簇还挂着旧面包屑）。
      // 复位后重拉 level=1。挂载首跑时三处复位都是空转（初值即 null）。
      useEffect(function () {
        setActiveCluster(null);
        setSelected(null);
        setGraph(null);
        setGraphLoading(false); // #9a026e：切会话复位加载标记，别把 A 会话的加载态带进 B（随后 load(null) 重新拉起）
        load(null);
      }, [props.sessionId]);
      var normalized = useMemo(function () { return graph ? normalizeGraph(graph) : { nodes: [], edges: [] }; }, [graph]);
      // 0.4-S7 簇视图派生：level=1 响应带 clusters（无 nodes/edges）。空簇不渲染；
      // 簇布点是确定性网格（无随机无迭代），只在簇集变化时重算。
      var clusterView = !focusTarget && activeCluster === null && graph !== null && Array.isArray(graph.clusters);
      var visibleClusters = clusterView
        ? graph.clusters.filter(function (c) { return c && Number(c.count) > 0; })
        : [];
      var clusterPositions = useMemo(function () {
        return clusterView ? clusterPositionsOf(visibleClusters) : {};
        // eslint 禁：graph 引用稳定即可，簇布点不需要细粒度依赖
      }, [clusterView ? graph : null]);
      // 0.5 簇间连线：level=1 的 clusterEdges（服务端已按 weight 降序）。weight
      // 为 0 / 字段缺失 / 端点不在当前可见簇集时不画；旧响应没有该字段 →
      // 空数组，簇视图与改动前一致（零连线）。端点坐标复用簇圆布点，不另算。
      var clusterEdgeLines = clusterView && Array.isArray(graph.clusterEdges)
        ? graph.clusterEdges.filter(function (edge) {
            return edge && Number(edge.weight) > 0
              && clusterPositions[String(edge.source)] !== undefined
              && clusterPositions[String(edge.target)] !== undefined;
          })
        : [];
      // level=2 面包屑簇名：优先用响应里的 cluster.label（未分类簇给固定文案）。
      var clusterLabel = activeCluster !== null && graph && graph.cluster && typeof graph.cluster.label === "string"
        ? graph.cluster.label
        : activeCluster;
      // P4（rework）：level=2 簇为空（count 0，未知簇/空簇）是「簇暂无卡」，
      // 不是「scope 无卡」——两者空态文案要区分。
      var emptyClusterView = activeCluster !== null && graph !== null
        && graph.cluster !== undefined && graph.cluster !== null
        && Number(graph.cluster.count) === 0;
      // 力导向布局：normalized 不变就不重算。邻居表只服务 hover 高亮。
      var layout = useMemo(function () { return forceLayout(normalized.nodes, normalized.edges); }, [normalized]);
      var adjacency = useMemo(function () { return adjacencyOf(normalized); }, [normalized]);
      // 标签去重叠排布：normalized 不变就不重算；hover / 选中变化只重排一次
      // （强制标签不参与碰撞，普通标签位置不受 hover 抖动影响——只受障碍集影响）。
      var labelLayout = useMemo(function () {
        var forcedIds = [];
        if (hoverId !== null && hoverId !== undefined) forcedIds.push(hoverId);
        if (selected && selected.id !== hoverId) forcedIds.push(selected.id);
        return labelLayoutOf(normalized.nodes, layout, nodeRadiusOf, forcedIds);
      }, [normalized, layout, hoverId, selected]);
      // F4 时间线跳转：目标卡在图里 → 选中节点；不在（已删 / 已归档）→ 降级提示，
      // 不报错、不发必然失败的 RPC。deps 带 normalized：图谱刷新到货后重跑。
      // 跳转目标消费一次（consumed 标记，审查 P3①）：同一 seq 只处理一次，用户
      // 关掉详情后再刷新图谱不会被重新弹开；图谱未到货（graph===null）不消费，
      // 到货后 deps 重跑再决定。
      var consumedJumpSeq = useRef(null);
      useEffect(function () {
        if (!focusTarget || consumedJumpSeq.current === focusTarget.seq) return;
        if (graph === null) return;
        // P3（rework）：跳转到达时若还挂在簇视图，先复位回全量视图再消费——
        // 簇视图的节点集不全（面包屑还挂着旧簇名，目标卡在别的簇会误判 miss）。
        // 复位后 load() 因 focusTarget 在途走全量兼容路径，图到货后 deps 重跑再消费。
        if (activeCluster !== null) {
          setActiveCluster(null);
          load();
          return;
        }
        consumedJumpSeq.current = focusTarget.seq;
        var found = null;
        for (var i = 0; i < normalized.nodes.length; i++) {
          if (String(normalized.nodes[i].id) === focusTarget.id) { found = normalized.nodes[i]; break; }
        }
        setSelected(found);
      }, [focusTarget && focusTarget.seq, normalized]);
      var jumpConsumed = Boolean(focusTarget && consumedJumpSeq.current === focusTarget.seq);
      // #9a026e：graphLoading 在途时 graph 还是上一次响应（旧数据），不能拿它判
      // miss——否则进簇过渡期会先误弹「可能已删除或已归档」（卡片其实没丢）。
      var focusMiss = Boolean(focusTarget && !jumpConsumed && graph !== null && !graphLoading
        && !normalized.nodes.some(function (n) { return String(n.id) === focusTarget.id; }));
      var onPointerDown = function (event) {
        dragRef.current = { startX: event.clientX, startY: event.clientY, originX: view.x, originY: view.y, moved: false };
      };
      var onPointerMove = function (event) {
        var drag = dragRef.current;
        if (!drag) return;
        var dx = event.clientX - drag.startX;
        var dy = event.clientY - drag.startY;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        setView({ x: drag.originX + dx, y: drag.originY + dy, k: view.k });
      };
      var onPointerUp = function () { dragRef.current = null; };
      var zoomBy = function (factor) {
        setView({ x: view.x, y: view.y, k: Math.min(3, Math.max(0.3, view.k * factor)) });
      };
      // 节点类名沿用既有三态（evergreen/ephemeral/非 active/选中），颜色表达改走 circle
      // 内联 style（聚类填充 + 存续描边，reviewer q-1ba8addcbcd85a30：不新增类名）。
      var nodeClass = function (node) {
        var base = node.state !== "active" ? "dshi_nodeDim" : node.vitality === "evergreen" ? "dshi_nodeEvergreen" : "dshi_nodeEphemeral";
        return base + (selected && selected.id === node.id ? " dshi_nodeSel" : "");
      };
      // 搜索定位：忽略大小写匹配 title 与 id，回车选中第一个匹配并把它居中
      // （换算 view 让节点落在 800×380 中心，缩放保持）；无匹配只提示，不动图。
      var runSearch = function () {
        var query = String(search || "").trim().toLowerCase();
        if (!query) return;
        var found = null;
        for (var i = 0; i < normalized.nodes.length; i++) {
          var node = normalized.nodes[i];
          if (node.title.toLowerCase().indexOf(query) >= 0 || node.id.toLowerCase().indexOf(query) >= 0) { found = node; break; }
        }
        if (!found) { setSearchMiss(true); return; }
        setSearchMiss(false);
        setSelected(found);
        var position = layout[found.id];
        if (position) setView({ x: 400 - position.x * view.k, y: 230 - position.y * view.k, k: view.k });
      };
      return h("div", { className: "dshi_card" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, props.modern ? "活跃卡片" : "Spark 图谱（active）"),
          // 0.4-S7 面包屑「全部 › 簇名」+ 返回：进簇后可见，返回复位回首屏簇圆。
          h("button", { className: "dshi_btn", onClick: backToAll, disabled: activeCluster === null }, "返回"),
          h("span", { className: "dshi_hint" }, activeCluster !== null ? "全部 › " + clusterLabel : "全部"),
          h("button", { className: "dshi_btn", onClick: function () { load(); } }, "刷新"),
          h("button", { className: "dshi_btn", onClick: function () { zoomBy(1.2); } }, "放大 +"),
          h("button", { className: "dshi_btn", onClick: function () { zoomBy(1 / 1.2); } }, "缩小 −"),
          // 适应画布：重置缩放并回到居中（布局本身已居中，view 归零即居中）。
          h("button", {
            className: "dshi_btn",
            "data-role": "graph-fit",
            title: "适应画布：重置缩放并居中",
            onClick: function () { setView({ x: 0, y: 0, k: 1 }); }
          }, "适应画布"),
          h("button", { className: "dshi_btn", onClick: function () { setView({ x: 0, y: 0, k: 1 }); } }, "复位")),
        clusterView ? h("div", { className: "dshi_legend" },
          h("span", { className: "dshi_hint" }, "簇圆大小 = 簇内卡片数；单卡簇显示为点；点击簇圆进簇查看卡片与连线"))
          : h("div", { className: "dshi_legend" },
          h("span", null, h("i", { className: "dshi_dot", style: { background: "transparent", border: "2px solid var(--dsw-alias-state-success-primary,#1a7f37)" } }), props.modern ? "长期" : "evergreen"),
          h("span", null, h("i", { className: "dshi_dot", style: { background: "transparent", border: "2px solid var(--dsw-alias-state-business-primary,#3964fe)" } }), props.modern ? "短期" : "ephemeral"),
          h("span", null, h("i", { className: "dshi_dot", style: { background: "transparent", border: "2px solid var(--dsw-alias-label-tertiary,#8b93a1)" } }), props.modern ? "非活跃" : "非 active"),
          h("span", { className: "dshi_hint" }, props.modern ? "同色表示同类，边框表示保留时间" : "填充=实体聚类，描边=存续类型"),
          h("span", { className: "dshi_hint" }, "滚轮缩放 / 拖拽平移 / 点击节点查看详情与编辑")),
        ErrorBox(error),
        focusMiss ? h("div", { className: "dshi_roHint" }, "时间线跳转：卡片「" + shortId(focusTarget.id) + "」不在当前图谱（可能已删除或已归档）。") : null,
        ro ? h("div", { className: "dshi_roHint" }, READONLY_HINT_TEXT) : null,
        clusterView && visibleClusters.length === 0 && !error
          ? h("div", { className: "dshi_loading" }, graph ? (props.modern ? "这张人设卡暂无活跃闪回。" : "当前 scope 无 active 卡") : "加载中…") : null,
        clusterView && visibleClusters.length > 0 ? h("div", {
          className: "dshi_graphWrap",
          ref: wrapRef,
          onPointerDown: onPointerDown,
          onPointerMove: onPointerMove,
          onPointerUp: onPointerUp,
          onPointerLeave: onPointerUp
        },
          h("svg", { className: "dshi_graphSvg", viewBox: "0 0 " + GRAPH_VIEW_W + " " + GRAPH_VIEW_H },
            h("g", { transform: "translate(" + view.x + "," + view.y + ") scale(" + view.k + ")" },
              // 0.5 簇间连线画在簇圆下层：weight 映射线宽与透明度（单调、可测），
              // 只连两端都在可见簇集里的边；level=2 的节点/边渲染不动。
              clusterEdgeLines.map(function (edge) {
                var from = clusterPositions[String(edge.source)];
                var to = clusterPositions[String(edge.target)];
                var weight = Number(edge.weight);
                return h("line", {
                  key: "ce:" + String(edge.source) + "->" + String(edge.target),
                  className: "dshi_edge",
                  "data-role": "cluster-edge",
                  x1: from.x, y1: from.y, x2: to.x, y2: to.y,
                  style: {
                    strokeWidth: Math.min(4, (props.modern ? 1.8 : 1) + Math.log2(weight) * 0.6),
                    strokeOpacity: Math.min(0.9, (props.modern ? 0.65 : 0.35) + weight * 0.12)
                  }
                });
              }),
              visibleClusters.map(function (cluster) {
                var position = clusterPositions[String(cluster.key)] || { x: GRAPH_VIEW_W / 2, y: GRAPH_VIEW_H / 2 };
                var count = Number(cluster.count) > 0 ? Number(cluster.count) : 0;
                var isDot = count === 1;
                var radius = isDot ? CLUSTER_DOT_RADIUS : clusterRadiusOf(count);
                var color = clusterStrokeOf(cluster.key);
                return h("g", {
                  key: String(cluster.key),
                  className: "dshi_graphNode",
                  // C8 同款键盘可达：Tab 聚焦、Enter/Space 进簇。
                  tabIndex: 0,
                  role: "button",
                  "aria-label": cluster.label + "：" + count + " 张卡片，点击进簇",
                  onPointerUp: function () { enterCluster(cluster); },
                  onKeyDown: function (event) {
                    if (!event) return;
                    if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
                    if (typeof event.preventDefault === "function") event.preventDefault();
                    enterCluster(cluster);
                  }
                },
                  h("circle", {
                    cx: position.x, cy: position.y, r: radius,
                    // 单卡簇降级为点：只画填充、不画簇圆边框；普通簇圆大小按 count。
                    style: isDot
                      ? { fill: color, fillOpacity: 0.4, stroke: "none" }
                      : { fill: color, fillOpacity: 0.15, stroke: color, strokeWidth: 2 }
                  }),
                  h("text", { className: "dshi_nodeLabel", x: position.x, y: position.y + radius + 14, textAnchor: "middle" },
                    h("title", null, cluster.label + "（" + count + " 张）"), cluster.label),
                  h("text", { className: "dshi_nodeLabel", x: position.x, y: position.y + radius + 30, textAnchor: "middle" }, count + " 张"));
              }))))
        : null,
        !clusterView && emptyClusterView && !error
          ? h("div", { className: "dshi_loading" }, "该簇（" + clusterLabel + "）暂无卡片") : null,
        // #9a026e：getGraph 在途（graphLoading）一律显示「加载中…」，过渡期不闪
        // 上一份响应（旧 level=1）的「当前 scope 无 active 卡」假空态。
        !clusterView && !emptyClusterView && normalized.nodes.length === 0 && !error
          ? h("div", { className: "dshi_loading" }, graphLoading ? "加载中…" : (graph ? "当前 scope 无 active 卡" : "加载中…")) : null,
        // C3 降级提示：超上限改用圆形静布（不再跑 O(n²) 力导向），如实告知用户。
        normalized.nodes.length > FORCE_LAYOUT_MAX_NODES ? h("div", { className: "dshi_hint" },
          "节点数 " + normalized.nodes.length + " 超过力导向布局上限（" + FORCE_LAYOUT_MAX_NODES + "），已改用圆形静布以保证面板不冻结；要恢复精细布局请缩小 scope 或归档旧卡后刷新。") : null,
        normalized.nodes.length > 0 ? h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
          h("div", { className: "dshi_row" },
            h("input", {
              className: "dshi_input",
              placeholder: "搜索：按标题或 id 定位",
              value: search,
              onChange: function (event) { setSearch(event.target.value); setSearchMiss(false); },
              onKeyDown: function (event) { if (event && event.key === "Enter") runSearch(); }
            }),
            h("button", { className: "dshi_btn", onClick: function () { setSearch(""); setSearchMiss(false); } }, "清除"),
            searchMiss ? h("span", { className: "dshi_hint" }, "没有匹配的卡片") : null),
          h("div", {
          className: "dshi_graphWrap",
          ref: wrapRef,
          onPointerDown: onPointerDown,
          onPointerMove: onPointerMove,
          onPointerUp: onPointerUp,
          onPointerLeave: onPointerUp
        },
          h("svg", { className: "dshi_graphSvg", viewBox: "0 0 " + GRAPH_VIEW_W + " " + GRAPH_VIEW_H },
            h("g", { transform: "translate(" + view.x + "," + view.y + ") scale(" + view.k + ")" },
              normalized.edges.map(function (edge, index) {
                var from = layout[edge.from];
                var to = layout[edge.to];
                if (!from && !to) return null; // 两端都不在本簇节点集：不属于本视图
                // hover 高亮：高亮集 = 悬停节点 + 直接邻居；两端都在集内的边保持原样，
                // 其余淡出（内联 opacity + 过渡，reviewer q-1ba8addcbcd85a30）。
                var inHighlight = function (id) { return id === hoverId || Boolean(adjacency[hoverId] && adjacency[hoverId][id]); };
                var dimmed = Boolean(hoverId && !(inHighlight(edge.from) && inHighlight(edge.to)));
                if (!from || !to) {
                  // 5D 跨簇边：一端不在本簇节点集 → 不再静默丢弃，线画到外部端点
                  // 小标记；带端点簇信息（5C 约定 edges 带外部端点信息）时可点击/
                  // 回车跳到对应簇，缺信息时只画静态标记。
                  var externalCluster = from ? edge.toCluster : edge.fromCluster;
                  var internal = from || to;
                  var marker = externalMarkerPos(internal);
                  var markerColor = externalCluster !== null ? clusterStrokeOf(externalCluster) : NEUTRAL_FILL;
                  var markerTitle = externalCluster !== null ? "跳转到簇 " + externalCluster : "指向簇外的卡片";
                  return h("g", { key: "e" + index },
                    h("line", {
                      className: "dshi_edge",
                      x1: internal.x, y1: internal.y, x2: marker.x, y2: marker.y,
                      style: { opacity: dimmed ? 0.25 : 1, transition: "opacity .15s" }
                    }),
                    h("g", {
                      className: "dshi_graphNode",
                      tabIndex: 0,
                      role: "button",
                      "aria-label": markerTitle,
                      style: { opacity: dimmed ? 0.25 : 1, transition: "opacity .15s", cursor: externalCluster !== null ? "pointer" : "default" },
                      onPointerUp: externalCluster !== null
                        ? function () { enterCluster({ key: externalCluster, label: externalCluster }); }
                        : undefined,
                      onKeyDown: externalCluster !== null
                        ? function (event) {
                            if (!event) return;
                            if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
                            if (typeof event.preventDefault === "function") event.preventDefault();
                            enterCluster({ key: externalCluster, label: externalCluster });
                          }
                        : undefined,
                    },
                      h("circle", {
                        cx: marker.x, cy: marker.y, r: 5,
                        style: { fill: "transparent", stroke: markerColor, strokeWidth: 1.75, strokeDasharray: "3 2" }
                      }),
                      h("text", { className: "dshi_nodeLabel", x: marker.x, y: marker.y + 14, textAnchor: "middle" },
                        h("title", null, markerTitle),
                        externalCluster !== null ? shortClusterLabel(externalCluster) : "簇外")));
                }
                return h("line", {
                  key: "e" + index,
                  className: "dshi_edge",
                  x1: from.x, y1: from.y, x2: to.x, y2: to.y,
                  style: { opacity: dimmed ? 0.25 : 1, transition: "opacity .15s", strokeDasharray: String(edge.rel).startsWith("auto:") ? "6 4" : undefined }
                });
              }),
              normalized.nodes.map(function (node) {
                var position = layout[node.id] || { x: 400, y: 190 };
                var nodeDim = Boolean(hoverId && hoverId !== node.id && !(adjacency[hoverId] && adjacency[hoverId][node.id]));
                var isSelected = Boolean(selected && selected.id === node.id);
                var placement = labelLayout[node.id];
                return h("g", {
                  key: node.id,
                  className: "dshi_graphNode",
                  style: { opacity: nodeDim ? 0.25 : 1, transition: "opacity .15s" },
                  // C8（审计 P2-8）：键盘可达——Tab 聚焦、Enter/Space 选中（与 pointer-up
                  // 同走 setSelected）、role/aria-label 给出可访问名称（完整标题，不取
                  // 截断后的可见标签）。鼠标交互（pointer 三件套与 hover 语义）不动。
                  tabIndex: 0,
                  role: "button",
                  "aria-label": node.title,
                  onPointerEnter: function () { setHoverId(node.id); },
                  onPointerLeave: function () { setHoverId(null); },
                  onPointerUp: function () {
                    if (dragRef.current && dragRef.current.moved) return;
                    setSelected(node);
                  },
                  onKeyDown: function (event) {
                    if (!event) return;
                    if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
                    if (typeof event.preventDefault === "function") event.preventDefault();
                    setSelected(node);
                  }
                },
                  h("circle", {
                    className: nodeClass(node),
                    cx: position.x, cy: position.y, r: nodeRadiusOf(node),
                    // 填充=实体聚类（哈希→6 色，无实体中性色）；描边=存续类型，选中时让位红描边
                    style: {
                      fill: clusterFillOf(node),
                      stroke: isSelected ? "var(--dsw-alias-state-error-primary,#f85149)" : vitalityStrokeOf(node),
                      strokeWidth: isSelected ? 2 : 2.5
                    }
                  }),
                  // 去重叠后的标签：完整标题进 <title>（SVG 原生 tooltip），可见文本
                  // 是截断后的 text；四锚皆撞的节点（placement 为 null）不渲染标签。
                  placement && !placement.forced ? h("text",
                    { className: "dshi_nodeLabel", x: placement.x, y: placement.y, textAnchor: placement.anchor },
                    h("title", null, node.title), placement.text) : null);
              }),
              // hover / 选中节点的标签强制画在最上层：右侧锚点、不参与碰撞判定。
              normalized.nodes.map(function (node) {
                var placement = labelLayout[node.id];
                if (!placement || !placement.forced) return null;
                return h("text", { key: "label-" + node.id, className: "dshi_nodeLabel", x: placement.x, y: placement.y, textAnchor: placement.anchor },
                  h("title", null, node.title), placement.text);
              })))))
        : null,
        selected ? h(NodeDetail, { modern:props.modern,key:selected.id,node: selected, nodes: normalized.nodes, edges: normalized.edges, dsh: props.dsh, sessionId: props.sessionId, readOnly: ro, onClose: function () { setSelected(null); }, onSaved: load }) : null);
    }

    var VITALITY_LABELS = { evergreen: "长期卡", ephemeral: "短期卡" };
    var STATE_LABELS = { active: "生效中", archived: "已归档", superseded: "已被替代" };

    // spark_read / spark_update 的 links 形状：[{ target, rel }]，target 是另一张卡的 id。
    // rel 归一：null/undefined/空串（含纯空白）一律归成 "related"——服务端要求
    // rel 是 1..64 字符串，历史脏数据在读取时就地修好，保存时自然带上合法关系名；
    // 任何一条连线都不许静默丢掉。
    function normalizeLinkRel(rel) {
      var text = rel === undefined || rel === null ? "" : String(rel);
      text = text.trim();
      return text === "" ? "related" : text;
    }
    function cardLinksOf(card) {
      var raw = card && card.links;
      if (!Array.isArray(raw)) return [];
      var out = [];
      for (var i = 0; i < raw.length; i++) {
        var item = raw[i];
        if (!item) continue;
        if (typeof item === "string") { out.push({ target: item, rel: "related" }); continue; }
        var target = String(item.target ?? item.id ?? "");
        if (!target) continue;
        out.push({ target: target, rel: normalizeLinkRel(item.rel) });
      }
      return out;
    }

    function shortId(id) {
      var text = String(id ?? "");
      return text.length > 12 ? text.slice(0, 8) + "…" : text;
    }

    // revision token（shiori-r1.<base64>.<sha256>）动辄一百多字符；标题行只显示前缀，
    // 完整值放 title 属性。数字型 revision（如 spark 的 rev 1）原样返回。
    function shortRev(rev) {
      if (rev === undefined || rev === null) return "";
      var text = String(rev);
      return text.length > 16 ? text.slice(0, 12) + "…" : text;
    }

    // spark 卡片表单：triggers / entities 在工具里是字符串数组，面板里按「一行一条」编辑。
    function splitLines(text) {
      if (typeof text !== "string" || text === "") return [];
      var out = [];
      var rows = text.split(/\r?\n/);
      for (var i = 0; i < rows.length; i++) {
        var item = rows[i].trim();
        if (item !== "") out.push(item);
      }
      return out;
    }

    function formFromCard(card) {
      var source = card && typeof card === "object" ? card : {};
      return {
        title: typeof source.title === "string" ? source.title : "",
        summary: typeof source.summary === "string" ? source.summary : "",
        content: typeof source.content === "string" ? source.content : "",
        triggers: Array.isArray(source.triggers) ? source.triggers.join("\n") : "",
        entities: Array.isArray(source.entities) ? source.entities.join("\n") : "",
        vitality: typeof source.vitality === "string" && source.vitality ? source.vitality : "ephemeral"
      };
    }

    // 只把真正改过的字段放进 patch：未改动的字段不提交，避免把 null 摘要写成空串、或误触发其他校验。
    function cardFormPatch(card, form) {
      var source = card && typeof card === "object" ? card : {};
      var patch = {};
      var title = String(form.title || "").trim();
      if (title !== String(source.title ?? "")) patch.title = title;
      var summary = String(form.summary || "");
      if (summary !== String(source.summary ?? "")) patch.summary = summary;
      var content = String(form.content || "");
      if (content !== String(source.content ?? "")) patch.content = content;
      var triggers = splitLines(form.triggers);
      if (stableStringify(triggers) !== stableStringify(Array.isArray(source.triggers) ? source.triggers : [])) patch.triggers = triggers;
      var entities = splitLines(form.entities);
      if (stableStringify(entities) !== stableStringify(Array.isArray(source.entities) ? source.entities : [])) patch.entities = entities;
      var vitality = String(form.vitality || "");
      if (vitality !== String(source.vitality ?? "")) patch.vitality = vitality;
      return patch;
    }

    function Relations06({ props, card, reload, dirty }) {
      const [graph, setGraph] = useState(null),
        [error, setError] = useState("");
      const [target, setTarget] = useState(""),
        [rel, setRel] = useState(""),
        [preview, setPreview] = useState(null);
      const [busy, setBusy] = useState(false),
        [undo, setUndo] = useState(null),
        [notice, setNotice] = useState("");
      const id = props.node.id;
      useEffect(() => {
        let live = true;
        setGraph(null);
        setError("");
        setPreview(null);
        props.dsh
          .call("getGraph", props.sessionId, { relationsFor: id })
          .then(g => {
            if (live) setGraph(g);
          })
          .catch(e => {
            if (live) setError(e.message);
          });
        return () => {
          live = false;
        };
      }, [id, card]);
      const edges = graph?.relations || [],
        nodes = graph?.nodes || [];
      const title = k => nodes.find(n => n.id === k)?.title || k;
      const label = edge => title(edge.source) + " → " + title(edge.target);
      const auto = edge => edge.rel.startsWith("auto:");
      const exists = edges.some(
        e => e.source === id && e.target === target && e.rel === (rel.trim() || "related"),
      );
      const lock = props.readOnly || dirty || !card || busy || !graph;
      const apply = async change => {
        if (lock) return;
        setBusy(true);
        setNotice("");
        setError("");
        const { target, rel, revision, remove } = change;
        try {
          const receipt = await props.dsh.call("executeTool", props.sessionId, {
            name: remove ? "spark_unlink" : "spark_link",
            args: { id, target, rel, expectedRevision: revision },
          });
          setNotice(receipt.changed ? "连线已保存" : "连线未变化");
          setUndo(receipt.changed ? { ...change, revision: receipt.revision, remove: !remove } : null);
          setPreview(null);
          setTarget("");
          setRel("");
          await reload();
          props.onSaved?.();
        } catch (e) {
          setError(e.message);
        } finally {
          setBusy(false);
        }
      };
      const suggest = nodes
        .filter(n => n.id !== id && !edges.some(e => e.source === n.id || e.target === n.id))
        .map(n => ({ n, shared: n.entities.filter(e => card?.entities?.includes(e)) }))
        .filter(v => v.shared.length)
        .sort((a, b) => b.shared.length - a.shared.length)
        .slice(0, 3);
      return el06(
        "paper",
        el06(
          "line",
          h("h3", null, "关联卡片"),
          h("small", null, "只列直接关联"),
          el06("space"),
          btn06(
            "重新读取",
            () => {
              if (!dirty || window.confirm("重新读取会丢弃未保存的修改，继续吗？")) reload();
            },
            "link",
            { disabled: busy },
          ),
          !props.readOnly && btn06("归档闪回卡片", async () => {
            if (lock || !window.confirm("归档「"+props.node.title+"」？它将退出自动召回。归档后只能查看，暂不支持恢复。")) return;
            setBusy(true);
            try {
              await props.dsh.call("executeTool", props.sessionId, {
                name:"spark_forget",args:{id,mode:"archive",expectedRevision:card.revision}
              });
              props.onClose();
              props.onSaved?.();
            } catch (e) { setError(e.message); }
            finally { setBusy(false); }
          },"danger",{disabled:lock || !card.revision}),
          undo &&
            btn06("撤销上次连线操作", () => apply(undo), "link", {
              disabled: lock || card.revision !== undo.revision,
            }),
        ),
        error && el06("warn", error),
        notice && el06("info", notice),
        !edges.length && graph && h("small", null, "暂无直接关联"),
        edges.map(e =>
          el06(
            "line",
            h("small", null, e.source === id ? "指向" : "来自"),
            h("strong", null, title(e.source === id ? e.target : e.source)),
            h("small", null, auto(e) ? "自动" : e.rel === "related" ? "手动" : e.rel),
            !props.readOnly &&
              e.source === id &&
              !auto(e) &&
              btn06("移除", () => setPreview({ ...e, revision: card.revision, remove: true }), "link", {
                disabled: lock,
              }),
          ),
        ),
        !props.readOnly &&
          h(
            fragment,
            null,
            dirty && h("small", null, "请先保存卡片内容，再修改连线。"),
            suggest.length > 0 &&
              h(
                "details",
                null,
                h("summary", null, "检查漏连 · " + suggest.length + " 条建议"),
                suggest.map(({ n, shared }) =>
                  btn06(
                    n.title + " · 共同实体 " + shared.join("、"),
                    () => {
                      setTarget(n.id);
                      setPreview(null);
                    },
                    "link",
                    { key: n.id, disabled: lock },
                  ),
                ),
              ),
            el06(
              "line",
              h(
                "select",
                {
                  value: target,
                  "aria-label": "指向卡片",
                  onChange: e => {
                    setTarget(e.target.value);
                    setPreview(null);
                  },
                },
                option06("", "选择指向的卡片"),
                nodes.filter(n => n.id !== id).map(n => option06(n.id, n.title || n.id)),
              ),
              h("input", {
                value: rel,
                placeholder: "关系名（可选）",
                onChange: e => {
                  setRel(e.target.value);
                  setPreview(null);
                },
              }),
              btn06(
                exists ? "已经关联" : "预览连线",
                () => setPreview({ source: id, target, rel: rel.trim() || "related", revision: card.revision }),
                "",
                { disabled: lock || !target || exists || rel.trim().startsWith("auto:") },
              ),
            ),
            preview &&
              el06(
                "info",
                label(preview) + " · 反向关系不变",
                btn06(preview.remove ? "确认移除" : "确认添加", () => apply(preview), "primary", {
                  disabled: lock,
                }),
                btn06("取消", () => setPreview(null), "link"),
              ),
          ),
      );
    }

    function NodeDetail(props) {
      var node = props.node;
      var allNodes = Array.isArray(props.nodes) ? props.nodes : [];
      // 卡片正文编辑（spark_update）：表单里全是字符串，保存时再按行拆成 triggers / entities 数组。
      var formState = useState(null);
      var form = formState[0];
      var setForm = formState[1];
      var formBusyState = useState(false);
      var formBusy = formBusyState[0];
      var setFormBusy = formBusyState[1];
      var formErrorState = useState(null);
      var formError = formErrorState[0];
      var setFormError = formErrorState[1];
      var formOkState = useState(null);
      var formOk = formOkState[0];
      var setFormOk = formOkState[1];
      // R7 追加：关联连线编辑。新 state 一律追加在既有 state 之后。
      var cardState = useState(null);
      var card = cardState[0];
      var setCard = cardState[1];
      var linkTargetState = useState("");
      var linkTarget = linkTargetState[0];
      var setLinkTarget = linkTargetState[1];
      var linkRelState = useState("");
      var linkRel = linkRelState[0];
      var setLinkRel = linkRelState[1];
      var linksBusyState = useState(false);
      var linksBusy = linksBusyState[0];
      var setLinksBusy = linksBusyState[1];
      var linksErrorState = useState(null);
      var linksError = linksErrorState[0];
      var setLinksError = linksErrorState[1];
      var linksOkState = useState(null);
      var linksOk = linksOkState[0];
      var setLinksOk = linksOkState[1];
      // 读取那一刻的连线快照：本地加了又删、或者手滑删错时，用它一键还原（不影响服务端已保存的值）。
      var pristineState = useState(null);
      var pristineLinks = pristineState[0];
      var setPristineLinks = pristineState[1];
      // F7：只读态（另一实例在写）写按钮置灰（props.readOnly 由 GraphTab 透传）。
      var ro = props.readOnly === true;
      // 打开卡片就拉一次 spark_read：既拿到完整正文，也拿到现有 links 与最新 revision。
      // 必须先读再改——spark_update 的 patch.links 是整体替换，盲改会抹掉原有连线。
      var loadCard = async function () {
        setLinksBusy(true);
        setLinksError(null);
        setLinksOk(null);
        setFormError(null);
        setFormOk(null);
        try {
          var fresh = await props.dsh.call("executeTool", props.sessionId, { name: "spark_read", args: { id: node.id } });
          setCard(fresh);
          setPristineLinks(cardLinksOf(fresh));
          setForm(formFromCard(fresh));
        } catch (e) {
          setCard(null);
          setLinksError(e);
        } finally {
          setLinksBusy(false);
        }
      };
      useEffect(function () { loadCard(); }, [node.id]);
      var links = cardLinksOf(card);
      var titleOf = function (id) {
        for (var i = 0; i < allNodes.length; i++) if (allNodes[i].id === id) return allNodes[i].title;
        return null;
      };
      var addLink = function () {
        var target = String(linkTarget || "");
        if (!target) return;
        var duplicated = false;
        for (var i = 0; i < links.length; i++) if (links[i].target === target) duplicated = true;
        if (duplicated) return;
        // 空关系名不再发 null：留空按 related 落库（服务端要求 rel 是 1..64 字符串）。
        var next = links.concat([{ target: target, rel: normalizeLinkRel(linkRel) }]);
        setCard(function (prev) {
          var base = prev && typeof prev === "object" ? prev : {};
          return assign({}, base, { links: next });
        });
        setLinkTarget("");
        setLinkRel("");
        setLinksOk(null);
      };
      var removeLink = function (target) {
        var next = links.filter(function (link) { return link.target !== target; });
        setCard(function (prev) {
          var base = prev && typeof prev === "object" ? prev : {};
          return assign({}, base, { links: next });
        });
        setLinksOk(null);
      };
      var saveLinks = async function () {
        if (!card) return;
        // 提交前本地校验：rel 去首尾空白后为空填 related；超过 64 个 UTF-16 字
        // 不发请求，直接给人话错误（服务端要求 rel 是 1..64 字符串）。
        var checked = [];
        for (var i = 0; i < links.length; i++) {
          var rel = normalizeLinkRel(links[i].rel);
          if (rel.length > 64) { setLinksError(new Error("关系名最多 64 个字")); return; }
          checked.push({ target: links[i].target, rel: rel });
        }
        setLinksBusy(true);
        setLinksError(null);
        setLinksOk(null);
        try {
          var args = { id: node.id, patch: { links: checked } };
          if (card.revision !== undefined && card.revision !== null) args.expectedRevision = card.revision;
          await props.dsh.call("executeTool", props.sessionId, { name: "spark_update", args: args });
          setLinksOk("连线已保存");
          if (typeof props.onSaved === "function") props.onSaved();
          await loadCard();
        } catch (e) {
          setLinksError(e);
        } finally {
          setLinksBusy(false);
        }
      };
      var linksDirty = card !== null && pristineLinks !== null && stableStringify(links) !== stableStringify(pristineLinks);
      // 误操作撤回：把本地连线还原成读取时的样子（服务端还没写入，丢掉草稿即可）。
      var undoLinks = function () {
        if (pristineLinks === null) return;
        setCard(function (prev) {
          var base = prev && typeof prev === "object" ? prev : {};
          return assign({}, base, { links: pristineLinks.slice() });
        });
        setLinksOk(null);
        setLinksError(null);
      };
      var updateField = function (key, value) {
        setForm(function (prev) {
          var base = prev && typeof prev === "object" ? prev : formFromCard(card);
          var next = assign({}, base);
          next[key] = value;
          return next;
        });
        setFormOk(null);
      };
      var saveForm = async function () {
        if (!card || !form) return;
        var patch = cardFormPatch(card, form);
        if (Object.keys(patch).length === 0) { setFormOk("内容没有改动"); return; }
        if (patch.title !== undefined && patch.title === "") { setFormError(new Error("标题不能为空：清空标题会被服务端拒绝")); return; }
        if (patch.content !== undefined && patch.content === "") { setFormError(new Error("正文不能为空：清空正文会被服务端拒绝")); return; }
        setFormBusy(true);
        setFormError(null);
        setFormOk(null);
        try {
          var saveArgs = { id: node.id, patch: patch };
          if (card.revision !== undefined && card.revision !== null) saveArgs.expectedRevision = card.revision;
          await props.dsh.call("executeTool", props.sessionId, { name: "spark_update", args: saveArgs });
          setFormOk("卡片已保存");
          if (typeof props.onSaved === "function") props.onSaved();
          await loadCard();
        } catch (e) {
          setFormError(e);
        } finally {
          setFormBusy(false);
        }
      };
      return h("div", { className: "dshi_card" },
        h("div", { className: "dshi_itemHead" },
          h("span", { className: "dshi_cardTitle" }, "卡片详情：" + node.title),
          h("span", { className: "dshi_badge" + (node.vitality === "evergreen" ? "" : "Dim") }, VITALITY_LABELS[node.vitality] || node.vitality),
          h("span", { className: "dshi_badgeDim dshi_badge" }, STATE_LABELS[node.state] || node.state),
          !props.modern && node.revision !== undefined ? h("span", { className: "dshi_mono" }, "rev " + String(node.revision)) : null,
          h("button", { className: "dshi_btn", onClick: props.onClose }, "关闭")),
        ro ? h("div", { className: "dshi_roHint" }, READONLY_HINT_TEXT) : null,
        // 0.5.0 转正：原始节点 JSON 不再展示（人看不懂，排查走 RPC 日志）。

        props.modern ? h(fragment,null,ErrorBox(linksError),h(Relations06,{props,card,reload:loadCard,
          dirty:formBusy || linksBusy || !!(card && form && Object.keys(cardFormPatch(card,form)).length)})) :
        h("div", { className: "dshi_card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "关联连线"),
            h("button", { className: "dshi_btn", disabled: linksBusy, onClick: loadCard }, linksBusy ? "读取中…" : "重新读取"),
            h("button", { className: "dshi_btn", disabled: linksBusy || !linksDirty, onClick: undoLinks }, linksDirty ? "撤销修改" : "没有未保存的改动"),
            h("span", { style: { flex: 1 } }),
            h("span", { className: "dshi_hint" }, linksDirty ? "有未保存的改动" : "与服务端一致")),
          h("div", { className: "dshi_hint" }, "「添加连线」「移除」都只是本地改动，点「保存连线」才写入服务端；删错了点「撤销修改」退回读取时的样子。"),
          ErrorBox(linksError),
          linksOk ? h("div", { className: "dshi_ok" }, linksOk) : null,
          card === null
            ? h("div", { className: "dshi_loading" }, linksBusy ? "正在读取这张卡的连线…" : "还没读到这张卡，点「重新读取」")
            : (links.length === 0
              ? h("div", { className: "dshi_hint" }, "这张卡还没有连线。")
              : h("div", { className: "dshi_items" }, links.map(function (link) {
                  var title = titleOf(link.target);
                  return h("div", { key: link.target, className: "dshi_item" },
                    h("div", { className: "dshi_itemHead" },
                      h("span", null, title || ("（图谱里没有这张卡）")),
                      link.rel ? h("span", { className: "dshi_badgeDim dshi_badge" }, String(link.rel)) : null,
                      h("span", { className: "dshi_mono" }, shortId(link.target)),
                      h("span", { style: { flex: 1 } }),
                      h("button", { className: "dshi_btn dshi_btnDanger", onClick: function () { removeLink(link.target); } }, "移除")));
                }))),
          card === null ? null : h("div", { className: "dshi_row" },
            h("select", {
              className: "dshi_select",
              value: linkTarget,
              onChange: function (event) { setLinkTarget(event.target.value); }
            },
              h("option", { value: "" }, "— 选择要连到的卡 —"),
              allNodes.filter(function (item) { return item.id !== node.id; }).map(function (item) {
                return h("option", { key: item.id, value: item.id }, item.title + "（" + shortId(item.id) + "）");
              })),
            h("input", {
              className: "dshi_input",
              placeholder: "关系名（留空自动记为 related）",
              value: linkRel,
              onChange: function (event) { setLinkRel(event.target.value); }
            }),
            h("button", { className: "dshi_btn", disabled: !linkTarget || ro, onClick: addLink }, "添加连线"),
            h("button", { className: "dshi_btn dshi_btnPrimary", disabled: linksBusy || !card || ro, onClick: saveLinks }, linksBusy ? "保存中…" : "保存连线"))),

        // 卡片内容：只改 spark 卡片本身。人设卡 / 记忆核心在「记忆内容」页，
        // 主题在「专题」页——这里不再混进那四个记忆工具。
        h("div", { className: "dshi_card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "卡片内容"),
            formOk ? h("span", { className: "dshi_ok" }, formOk) : null,
            h("span", { style: { flex: 1 } }),
            h("button", { className: "dshi_btn dshi_btnPrimary", disabled: formBusy || !form || !card || ro, onClick: saveForm }, formBusy ? "保存中…" : "保存卡片")),
          ErrorBox(formError),
          form === null
            ? h("div", { className: "dshi_loading" }, linksBusy ? "正在读取卡片…" : "还没读到卡片，点上方「重新读取」")
            : h(fragment, null,
                h("label", { className: "dshi_label" }, "标题",
                  h("input", { className: "dshi_input", value: form.title, onChange: function (event) { updateField("title", event.target.value); } })),
                h("label", { className: "dshi_label" }, "摘要（一行，可空）",
                  h("input", { className: "dshi_input", value: form.summary, onChange: function (event) { updateField("summary", event.target.value); } })),
                h("label", { className: "dshi_label" }, "正文",
                  h("textarea", { className: "dshi_textarea", style: { minHeight: 160 }, value: form.content, onChange: function (event) { updateField("content", event.target.value); } })),
                h("div", { className: "dshi_grid2" },
                  h("label", { className: "dshi_label" }, "触发词（一行一条）",
                    h("textarea", { className: "dshi_textarea", style: { minHeight: 70 }, value: form.triggers, onChange: function (event) { updateField("triggers", event.target.value); } })),
                  h("label", { className: "dshi_label" }, "实体（一行一条）",
                    h("textarea", { className: "dshi_textarea", style: { minHeight: 70 }, value: form.entities, onChange: function (event) { updateField("entities", event.target.value); } }))),
                h("label", { className: "dshi_label" }, "重要度",
                  h("select", { className: "dshi_select", value: form.vitality, onChange: function (event) { updateField("vitality", event.target.value); } },
                    form.vitality !== "evergreen" && form.vitality !== "ephemeral"
                      ? h("option", { value: form.vitality }, VITALITY_LABELS[form.vitality] || form.vitality)
                      : null,
                    h("option", { value: "evergreen" }, "长期卡（evergreen）"),
                    h("option", { value: "ephemeral" }, "短期卡（ephemeral）"))),
                h("div", { className: "dshi_hint" }, "如果其他地方已修改这张卡，保存时会提示冲突，请先复制草稿再重新读取。"))));
    }

    // ── 遗忘页辅助 ──────────────────────────────────────────────────────────
    // revision token：executeTool memory_list_topics / memory_read 返回
    // `shiori-r1.<base64url>.<sha256>`（src/service/index.mjs tokenFor/parseToken）。
    // （U6 收尾：legacy 主题概念整体删除——数据层第一批起不再产生 legacy 行，
    //  isLegacyTopicRow / LEGACY_TOPIC_UPDATED 及各处过滤、提示均为死分支，已清。
    //  0.3 起合并流程裁撤：mergeBodyDraft / validateMergeFormLocal /
    //  validateOrganizeProposalLocal / proposalSkeleton 一并删除。
    //  0.4 S4 起专题行的 rev 前缀展示也随脱敏移除（topicRevisionPrefix 删除），
    //  机器串整体收敛进 title 属性，见上方 topicFriendlyDay / topicMachineText。）
    // Q-B：候选/计划脏数据的人话错误（保留原 code 便于排查）。
    // U5：服务端原文不再拼进 message 顶大红字——放 detail 字段，ErrorBox 收进
    // 默认折叠的 details。0.3 起本页只做遗忘、不再有「分析整理候选」按钮：
    // 候选操作出错指向「刷新」，计划执行冲突指向计划行的「预览遗忘计划」。
    function candidateActionError(error) {
      var code = error && error.code ? String(error.code) : "";
      var detail = (error && error.message) || String(error);
      if (code === "NOT_FOUND") {
        return { code: code, message: "该候选已不存在：该候选或计划已过期（源卡可能已被合并 / 归档，或计划已不存在）。请点「刷新」重新读取后再试。", detail: detail };
      }
      if (code === "INVALID_INPUT") {
        return { code: code, message: "服务端拒绝了这次操作：候选内容可能已变化，请点「刷新」重新读取后再试。", detail: detail };
      }
      if (code === "REVISION_CONFLICT") {
        return { code: code, message: "revision 冲突：队列已更新，不要重试旧预览（该计划可能已被执行，或专题 / 队列在此期间被修改）；计划请从行内「预览遗忘计划」重新生成预览后再执行。", detail: detail };
      }
      if (code === "UNSUPPORTED") {
        return { code: code, message: "服务端不支持该操作。", detail: detail };
      }
      return error;
    }
    // 真机 queueDto：items[i] = { candidate: {id, kind, scopeId, sources, evidence}, status }
    // （src/organize/queue.mjs item 结构 / src/plugin/management.mjs queueDto）。候选的
    // id / kind / sources / evidence 都在 item.candidate 里，不在 item 上。旧扁平形状
    // （{candidateId|id, kind, …}）仅作兼容读取；两者皆缺时返回 null，由调用方保证
    // 下标只用作渲染 key，绝不当业务 id 发 RPC。
    function queueItemCandidate(item) {
      if (!item || typeof item !== "object") return null;
      var nested = item.candidate && typeof item.candidate === "object" ? item.candidate : null;
      if (nested) return nested;
      var flatId = item.candidateId !== undefined && item.candidateId !== null
        ? item.candidateId
        : (item.id !== undefined && item.id !== null ? item.id : null);
      if (flatId === null) return null;
      return { id: flatId, kind: item.kind, sources: item.sources, evidence: item.evidence };
    }
    // 界面文案映射（只影响显示；协议字段与状态字面量一律不变：
    // doReview 仍发 "reviewed" / "dismissed"，previewPlan 的 kind 仍是 organize / forgetting）。
    // 未知 kind / status 保留原文，绝不吞掉服务端新增的分类。
    var CANDIDATE_KIND_LABELS = { cluster: "集群", isolated: "孤立卡", link: "可建链接" };
    var CANDIDATE_STATUS_LABELS = { pending: "待处理", reviewed: "已阅", dismissed: "已忽略" };
    // U5：状态筛选条（筛选只是前端视图，协议仍发 decision=reviewed / dismissed），
    // 「已阅」分组可切回。0.3 起 kind 分组随整理三组裁撤，只剩状态筛选。
    var CANDIDATE_FILTERS = [["all", "全部"], ["pending", "待处理"], ["reviewed", "已阅"], ["dismissed", "已忽略"]];
    var PLAN_STATE_LABELS = { open: "待执行", executed: "已执行", superseded: "已作废" };
    var PLAN_KIND_LABELS = { organize: "整理", forgetting: "遗忘" };
    // U5b：预览卡标题按计划类型翻成人话；未知类型原样显示，绝不吞掉、不崩。
    // 0.2.2 归档入口（rework a2）：planView.kind 恒为家族名 "organize"（服务端
    // protocol.mjs enum 只有 organize / forgetting），"archive-topic" 不在 kind enum
    // 里——专题归档卡由渲染处用发起时钉定的 preview.archiveTopic 直接给标题
    // 「专题归档」（方向在正文说明）。
    // 0.2.3 计划类型细分：planView 新增可选 proposalKind（link / merge-topic /
    // archive-topic），真实计划类型从它读；旧服务端不带该字段时回退
    // plan.kind（旧行为）。planKindOf 是唯一取值口，标题 / 正文 / 按钮一律经它。
    // （thin-core 已在 0.2.3 裁掉；link / merge-topic 标题随整理流程于 0.3 删除，
    // 遗忘预览补上人话标题。）
    var PLAN_PREVIEW_TITLES = { "forgetting": "遗忘归档" };
    function planKindOf(plan) {
      var proposal = plan && plan.proposalKind !== undefined && plan.proposalKind !== null
        ? String(plan.proposalKind) : "";
      if (proposal !== "") return proposal;
      return plan && plan.kind !== undefined && plan.kind !== null ? String(plan.kind) : "";
    }
    function planPreviewTitle(kind) {
      var text = String(kind ?? "");
      return PLAN_PREVIEW_TITLES[text] ?? text;
    }
    // U5b：候选行「理由」小字——把 evidence 翻成人话（纯展示）。evidence 缺失 /
    // 形状不对 / 未知 kind 返回 null：调用方不渲染该行，行本身绝不消失、绝不抛错。
    // 词条一律按纯文本拼接（React 文本节点，无 HTML 注入面）。
    function candidateReasonOf(candidate) {
      var kind = candidate && candidate.kind !== undefined && candidate.kind !== null ? String(candidate.kind) : "";
      var evidence = candidate && candidate.evidence
        && typeof candidate.evidence === "object" && !Array.isArray(candidate.evidence)
        ? candidate.evidence : null;
      if (evidence === null) return null;
      // 字段缺失按「空」处理；字段存在但不是数组按「形状不对」处理（返回 null）。
      var wordList = function (value) {
        if (value === undefined || value === null) return [];
        if (!Array.isArray(value)) return null;
        return value
          .filter(function (t) { return t !== null && t !== undefined && String(t) !== ""; })
          .map(function (t) { return String(t); });
      };
      var quoteList = function (words) {
        return words.map(function (w) { return "「" + w + "」"; }).join("");
      };
      if (kind === "link") {
        var entities = wordList(evidence.sharedEntities);
        var triggers = wordList(evidence.sharedTriggers);
        if (entities === null || triggers === null) return null;
        var parts = [];
        if (entities.length > 0) parts.push("两张卡都提到实体" + quoteList(entities));
        if (triggers.length > 0) parts.push("都带触发词" + quoteList(triggers));
        return parts.length > 0 ? parts.join("；") : "两张卡有共同关键词";
      }
      if (kind === "cluster") {
        var sources = candidate && Array.isArray(candidate.sources) ? candidate.sources : null;
        var field = evidence.field;
        var term = evidence.sharedTerm;
        if (sources === null || (field !== "entities" && field !== "triggers")) return null;
        if (term === undefined || term === null || String(term) === "") return null;
        var noun = field === "triggers" ? "触发词" : "实体";
        return sources.length + " 张卡都共享" + noun + "「" + String(term) + "」，可以合并成一个主题";
      }
      if (kind === "isolated") {
        var retired = wordList(evidence.ignoredRetiredTargets);
        if (retired === null) return null;
        var base = "这张卡没有和任何卡相连";
        return retired.length > 0 ? base + "（另有 " + retired.length + " 条指向已退休卡的旧连线）" : base;
      }
      return null;
    }
    function candidateKindLabel(kind) {
      var text = String(kind ?? "");
      return CANDIDATE_KIND_LABELS[text] ?? text;
    }
    function candidateStatusLabel(status) {
      var text = String(status ?? "");
      return CANDIDATE_STATUS_LABELS[text] ?? text;
    }
    function planStateLabel(state) {
      return PLAN_STATE_LABELS[state] ?? String(state);
    }
    function planKindLabel(kind) {
      var text = String(kind ?? "");
      return PLAN_KIND_LABELS[text] ?? text;
    }
    // （0.3：validateOrganizeProposalLocal / proposalSkeleton 已随整理流程删除——
    // organize proposal 的本地校验与骨架生成不再有调用方，协议校验仍以服务端为准。）

    function CandidatesTab(props) {
      var state = useState(null);
      var data = state[0];
      var setData = state[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      // B-Q2 槽位保留：手动 proposal 高级调试区已随整理流程一并裁撤（0.3 只做遗忘），
      // 此 state 不再读写；下标冻结以维持老测试的 states 布局
      //（data/error/busy/proposal/preview/previewError/guard）。
      var proposalState = useState("");
      var proposal = proposalState[0];
      var setProposal = proposalState[1];
      // R4（owner review）：preview 以 { sessionId, plan } 钉住来源会话；跨会话
      // 渲染与确认执行前都校验，不一致即拒绝，杜绝「A 会话预览在 B 会话执行」。
      var previewState = useState(null);
      var preview = previewState[0];
      var setPreview = previewState[1];
      var previewErrorState = useState(null);
      var previewError = previewErrorState[0];
      var setPreviewError = previewErrorState[1];
      // 会话/代际守卫 holder（状态对象跨渲染持久，充当 ref 使用）：props.sessionId
      // 变化时 gen+1 使一切在途异步结果作废，并清空会话绑定状态。
      var guardState = useState({ sessionId: props.sessionId, gen: 0 });
      var sessionGuard = guardState[0];
      // 0.3：整理流程裁撤后本页只做遗忘。topics 是「专题索引归档（手动）」卡的
      // 专题列表 { loading, error, topics, total }（取数逻辑沿用原合并流程，
      // 合并表单 / 新建主题不再存在）。
      var topicsState = useState(null);
      var topics = topicsState[0];
      var setTopics = topicsState[1];
      // R7 追加：候选卡片 id → 标题映射（拉不到图谱时保持空对象，行内退化成短 id）。
      var titlesState = useState({});
      var titles = titlesState[0];
      var setTitles = titlesState[1];
      // U5：filter：状态筛选（pending 默认——「稍后再说」后该行立即离开当前分组）；
      // search：纯前端搜索（标题 / 短 id）。kind 分组折叠已随整理三组裁撤。
      var filterState = useState("pending");
      var filter = filterState[0];
      var setFilter = filterState[1];
      var searchState = useState("");
      var search = searchState[0];
      var setSearch = searchState[1];
      // ── S3.4 分组管理（0.4）：组清单走 group_manage 工具（list/create/update/delete），
      // 不新开后端接口。新 state 一律追加在既有 state 之后（老测试 states 下标不变）。
      // groups: null=未载入 | {loading,error,groups,revision}；组行含 list 投影的 topics 计数。
      var groupsState = useState(null);
      var groups = groupsState[0];
      var setGroups = groupsState[1];
      // 就地表单：null 关闭 | {mode:"create"} | {mode:"edit", key, title, summary, order}（草稿均为字符串）。
      var groupFormState = useState(null);
      var groupForm = groupFormState[0];
      var setGroupForm = groupFormState[1];
      // 成员浏览：null 关闭 | {key, loading, error, rows}（rows=memory_list_topics 行，
      // 渲染复用平铺列表的 renderArchiveTopicRow，不做第二套交互）。
      var memberViewState = useState(null);
      var memberView = memberViewState[0];
      var setMemberView = memberViewState[1];
      // 迁移确认：null | {key, members:[topicKey], target, busy, error}。删非空组必经此卡。
      var migrationState = useState(null);
      var migration = migrationState[0];
      var setMigration = migrationState[1];
      // 组操作忙/错（独立于候选队列的 busy/error，互不牵连）。
      var groupBusyState = useState(false);
      var groupBusy = groupBusyState[0];
      var setGroupBusy = groupBusyState[1];
      var groupErrorState = useState(null);
      var groupError = groupErrorState[0];
      var setGroupError = groupErrorState[1];
      // 专题索引归档列表的前端分页页码（S4 列表②；刷新后钳回有效范围，状态可回退）。
      var archivePageState = useState(1);
      var archivePage = archivePageState[0];
      var setArchivePage = archivePageState[1];
      // 候选列表的前端分页页码（S4 统一口径兜底：候选同样每页 10 条）。
      var candidatesPageState = useState(1);
      var candidatesPage = candidatesPageState[0];
      var setCandidatesPage = candidatesPageState[1];
      // 分组成员列表的前端分页页码（S4 五处列表之末处：组内成员同样每页 10 条；
      // openMembers 展开/换组时复位 1）。
      var memberPageState = useState(1);
      var memberPage = memberPageState[0];
      var setMemberPage = memberPageState[1];
      // 13-5：专题整理页二级页签（记忆整理 / 候选审阅与执行）。追加在既有 state
      // 之后；两个窗格同时挂载、只切显隐——切页签不重新取数、不丢 auto 卡勾选与
      // 本轮评估结果（同一个 StatusTab 实例，不各 new 一份 RPC）。默认停「记忆整理」。
      // 手风琴当前展开块：null=都收起 | "archive" | "groups"（追加在既有 state 之后）。
      var organizeOpenState = useState("archive");
      var organizeOpenCard = organizeOpenState[0];
      var setOrganizeOpenCard = organizeOpenState[1];
      var organizeSubtabState = useState("organize");
      var organizeSubtab = organizeSubtabState[0] === "candidates" ? "candidates" : "organize";
      var setOrganizeSubtab = organizeSubtabState[1];
      // F7：只读态（另一实例在写）——analyze / review / preview / execute 与合并
      // 流程全部置灰（服务端 assertHostWritable 同口径），页内黄字说明原因。
      var ro = props.readOnly === true;

      var mark = function () {
        return { sessionId: props.sessionId, gen: sessionGuard.gen };
      };
      var isStale = function (origin) {
        return sessionGuard.sessionId !== origin.sessionId || sessionGuard.gen !== origin.gen;
      };

      useEffect(function () {
        if (sessionGuard.sessionId !== props.sessionId) {
          sessionGuard.sessionId = props.sessionId;
          sessionGuard.gen += 1;
          setData(null);
          setPreview(null);
          setPreviewError(null);
          setError(null);
          setBusy(false);
          // 专题列表是会话（scope）绑定的：切会话即清，等「专题索引归档」卡重新拉取
          setTopics(null);
          // 分组管理同样 scope 绑定：切会话即清（含就地表单 / 成员浏览 / 迁移确认）。
          setGroups(null);
          setGroupForm(null);
          setMemberView(null);
          setMigration(null);
          setGroupError(null);
        }
      }, [props.sessionId]);

      var queueRevision = data && typeof data.queueRevision === "number" ? data.queueRevision : null;
      // R3（owner review）：数据未加载（queueRevision 未知）前禁用全部写动作，
      // 而不是发送 expectedQueueRevision: undefined。
      var loaded = queueRevision !== null;
      // DTO 守卫：items / plans 只按数组渲染（对象形态不调 .length/.map）。
      var items = Array.isArray(data && data.items) ? data.items : [];
      var plans = Array.isArray(data && data.plans) ? data.plans : [];
      // 0.3：本页只做遗忘——整理类计划不再展示（「预览整理计划 / 合并进主题」
      // 入口已裁撤，遗留的 open organize 计划对用户不可执行，收起来不添乱）。
      var isForgettingPlan = function (p) {
        return Boolean(p) && (p.kind === undefined || String(p.kind) === "forgetting");
      };
      var visiblePlans = plans.filter(isForgettingPlan);

      var load = async function () {
        var origin = mark();
        setError(null);
        setPreview(null);
        setPreviewError(null);
        try {
          var result = await props.dsh.call("listCandidates", props.sessionId, {});
          if (isStale(origin)) return;
          setData(result);
        } catch (e) {
          if (isStale(origin)) return;
          setData(null);
          if (!reportSessionUnavailable(e, props, setError)) setError(e);
        }
        // 候选条目里只有 id（digest），没有卡片标题。顺手拉一次图谱建 id→标题映射，
        // 让每行看得出「是哪张卡」；图谱拉取失败不影响候选本身。
        try {
          var graph = await props.dsh.call("getGraph", props.sessionId, {});
          if (isStale(origin)) return;
          setTitles(titleMapOf(graph));
        } catch (e) {
          if (isStale(origin)) return;
          setTitles({});
        }
      };
      useEffect(function () { load(); }, [props.sessionId]);

      var guard = async function (action) {
        var origin = mark();
        setBusy(true);
        setError(null);
        try {
          await action();
          await load();
        } catch (e) {
          // Q-B：候选/计划脏数据给具体人话提示（保留原 code），不只显示原始 code
          if (!isStale(origin) && !reportSessionUnavailable(e, props, setError)) setError(candidateActionError(e));
        } finally {
          setBusy(false);
        }
      };

      // R3：expectedQueueRevision 仅在已加载时附带；绝不发送 undefined 值字段
      //（宿主 isRemoteJsonValue 拒绝非无损 JSON）。
      var withRevision = function (payload) {
        if (queueRevision !== null) payload.expectedQueueRevision = queueRevision;
        return payload;
      };

      var doAnalyze = function (kind) {
        var origin = mark();
        return guard(async function () {
          var result = await props.dsh.call("analyze", props.sessionId, withRevision({ kind: kind, operationId: newId() }));
          if (!isStale(origin)) setData(result);
        });
      };
      var doReview = function (candidateId, decision) {
        var origin = mark();
        return guard(async function () {
          var result = await props.dsh.call("reviewCandidate", props.sessionId, withRevision({ candidateId: candidateId, decision: decision, operationId: newId() }));
          if (!isStale(origin)) setData(result);
        });
      };
      var guardPreview = async function (action) {
        setBusy(true);
        setError(null);
        try {
          await action();
        } catch (e) {
          setPreview(null);
          if (!reportSessionUnavailable(e, props, setError)) setError(candidateActionError(e));
        } finally {
          setBusy(false);
        }
      };
      var doPreviewForgetting = function (planId) {
        setPreviewError(null);
        var origin = mark();
        guardPreview(async function () {
          var result = await props.dsh.call("previewPlan", props.sessionId, { kind: "forgetting", planId: planId });
          if (isStale(origin)) return;
          setPreview({ sessionId: props.sessionId, plan: result, targetId: String(planId) });
        });
      };
      // 0.2.2 归档入口：专题行「移出索引 / 恢复到索引」共用 archive-topic 计划
      // （服务端 previewPlan 新入参 { kind:'archive-topic', topicKey, archive }，返回与
      // organize 相同的 plan 视图；本组件不发明新 RPC）。预览落既有 preview 状态，
      // targetId 用 topicKey；方向与 topicKey 随调用钉进 preview（服务端 plan 视图不保证
      // 回显入参），供确认卡文案与 doExecute 成功后的列表刷新使用。出错走 guardPreview
      // 既有的 ErrorBox 路径。该调用不涉及候选队列，不带 expectedQueueRevision / operationId。
      var doArchiveTopicPreview = function (row, archive) {
        var key = String((row && row.key) ?? "");
        if (!key) return;
        var archiveFlag = archive === true;
        setPreviewError(null);
        var origin = mark();
        guardPreview(async function () {
          var result = await props.dsh.call("previewPlan", props.sessionId, { kind: "archive-topic", topicKey: key, archive: archiveFlag });
          if (isStale(origin)) return;
          setPreview({ sessionId: props.sessionId, plan: result, targetId: key, topicKey: key, archiveTopic: archiveFlag });
        });
      };
      // R4：确认执行前校验 preview 钉住的来源会话与当前会话一致，不一致拒绝发送
      // RPC（服务端 P 仍须独立校验 trusted session / plan / digest 绑定）。
      // Q-B：preview 同时钉定生成时的 queueRevision——刷新 / analyze 后队列前进，
      // 旧 preview 的 planDigest 对新队列不再可信，拒绝拿旧 preview 去 execute。
      var doExecute = function () {
        if (!preview || preview.sessionId !== props.sessionId) {
          setError({ code: "shiori/ui-stale-preview", message: "预览已过期（来源会话与当前会话不一致），请重新生成预览后再执行。" });
          return Promise.resolve();
        }
        if (preview.queueRevision !== undefined && preview.queueRevision !== null
          && queueRevision !== null && preview.queueRevision !== queueRevision) {
          setError({ code: "shiori/ui-stale-preview", message: "队列已变化（预览基于 revision " + preview.queueRevision + "，当前 " + queueRevision + "），旧预览已失效，请重新预览后再执行。" });
          return Promise.resolve();
        }
        var plan = preview.plan;
        // 0.2.2 归档入口（rework a2）：planView.kind 恒为家族名 "organize"，不能用
        // plan.kind === "archive-topic" 判定；改用发起时钉定的 preview.archiveTopic
        //（发起入口 doArchiveTopicPreview 无条件钉定，false 也算钉定——恢复方向）。
        var wasArchivePreview = Boolean(preview.archiveTopic !== undefined && preview.archiveTopic !== null);
        return guard(async function () {
          await props.dsh.call("executePlan", props.sessionId, { planId: plan.planId, planDigest: plan.planDigest, operationId: newId(), confirmed: true });
          // 0.2.2 归档入口：专题归档执行成功后专题的 archived 状态已变，重新拉
          // memory_list_topics 刷新列表，并清掉预览（失败路径不走这里，错误由 guard
          // 的 catch 经 ErrorBox 展示，预览保留）。普通 forgetting 预览不刷新专题
          // 列表，行为与既往一致。
          if (wasArchivePreview) {
            loadTopics();
            setPreview(null);
            // 成员浏览开着时同步刷新成员清单（归档/恢复已改变成员构成）。
            if (memberView && memberView.key) refreshMembers(memberView.key);
          }
        });
      };
      var actionsDisabled = busy || !loaded || ro;

      // ── 专题索引归档（手动）：原合并流程的专题列表取数保留，供「移出索引 /
      // 恢复到索引」使用；合并表单 / 新建主题不再存在（0.3 起本页只做遗忘）。
      var loadTopics = function () {
        var origin = mark();
        setTopics({ loading: true, error: null, topics: [], total: 0 });
        props.dsh.call("executeTool", props.sessionId, { name: "memory_list_topics", args: {} }).then(function (result) {
          if (isStale(origin)) return;
          var rows = Array.isArray(result && result.topics) ? result.topics : [];
          setTopics({ loading: false, error: null, topics: rows, total: rows.length });
        }, function (e) {
          if (isStale(origin)) return;
          setTopics({ loading: false, error: candidateActionError(e), topics: [], total: 0 });
        });
      };
      // ── S3.4 分组管理：组清单取数与 CRUD（全部走 group_manage 工具，不新开后端）──
      // 组操作错误的人话映射：R1（0.5 债）起走全面板共用的 humanErrorOf（单一事实
      // 来源），本入口只传 scene="group_manage"——INVALID_INPUT 的场景前导
      // 「group_manage 拒绝了参数：」收在共用函数内；调用点不再写任何文案分支。
      var groupActionError = function (error) {
        return humanErrorOf(error, "group_manage");
      };
      var callGroupManage = function (args) {
        return props.dsh.call("executeTool", props.sessionId, { name: "group_manage", args: args });
      };
      var groupFormField = function (field) {
        return groupForm && typeof groupForm[field] === "string" ? groupForm[field] : "";
      };
      var loadGroups = function () {
        var origin = mark();
        setGroups(function (prev) {
          return { loading: true, error: null, groups: prev && Array.isArray(prev.groups) ? prev.groups : [], revision: prev ? prev.revision : null };
        });
        callGroupManage({ action: "list" }).then(function (result) {
          if (isStale(origin)) return;
          var rows = Array.isArray(result && result.groups) ? result.groups : [];
          setGroups({ loading: false, error: null, groups: rows, revision: result && result.revision !== undefined && result.revision !== null ? result.revision : null });
        }, function (e) {
          if (isStale(origin)) return;
          setGroups({ loading: false, error: groupActionError(e), groups: [], revision: null });
        });
      };
      // 组行排序：order 升序，缺数按 0，同序按 key（与组清单模板的 10/20/30/40 口径一致）。
      var sortedGroups = groups && Array.isArray(groups.groups)
        ? groups.groups.slice().sort(function (a, b) {
            var oa = typeof (a && a.order) === "number" && Number.isFinite(a.order) ? a.order : 0;
            var ob = typeof (b && b.order) === "number" && Number.isFinite(b.order) ? b.order : 0;
            if (oa !== ob) return oa - ob;
            var ka = String((a && a.key) ?? "");
            var kb = String((b && b.key) ?? "");
            return ka < kb ? -1 : ka > kb ? 1 : 0;
          })
        : [];
      var doGroupCreate = async function () {
        var origin = mark();
        setGroupBusy(true);
        setGroupError(null);
        try {
          await callGroupManage({
            action: "create",
            key: groupFormField("key").trim(),
            title: groupFormField("title").trim(),
            summary: groupFormField("summary").trim(),
            order: Number(groupFormField("order")),
            operationId: newId()
          });
          setGroupForm(null);
          shioriToast("success", "分组已创建");
          loadGroups();
        } catch (e) {
          if (!isStale(origin)) setGroupError(groupActionError(e));
        } finally {
          if (!isStale(origin)) setGroupBusy(false);
        }
      };
      var doGroupUpdate = async function (key) {
        var origin = mark();
        setGroupBusy(true);
        setGroupError(null);
        try {
          await callGroupManage({
            action: "update",
            key: key,
            title: groupFormField("title").trim(),
            summary: groupFormField("summary").trim(),
            order: Number(groupFormField("order")),
            operationId: newId()
          });
          setGroupForm(null);
          shioriToast("success", "分组已更新");
          loadGroups();
        } catch (e) {
          if (!isStale(origin)) setGroupError(groupActionError(e));
        } finally {
          if (!isStale(origin)) setGroupBusy(false);
        }
      };
      // 相邻交换调序：与相邻组互换 order；两边等值时多挪一步，保证交换一定生效
      //（精细调序在编辑表单里直接改 order 数字）。
      var doGroupMove = async function (key, dir) {
        var index = -1;
        for (var gi = 0; gi < sortedGroups.length; gi++) {
          if (String(sortedGroups[gi] && sortedGroups[gi].key) === String(key)) { index = gi; break; }
        }
        var neighbor = sortedGroups[index + dir];
        if (index < 0 || !neighbor) return;
        var selfGroup = sortedGroups[index];
        var newSelf = typeof neighbor.order === "number" && Number.isFinite(neighbor.order) ? neighbor.order : 0;
        var newNeighbor = typeof selfGroup.order === "number" && Number.isFinite(selfGroup.order) ? selfGroup.order : 0;
        if (newSelf === newNeighbor) newSelf = newNeighbor + dir;
        var origin = mark();
        setGroupBusy(true);
        setGroupError(null);
        try {
          await callGroupManage({ action: "update", key: key, order: newSelf, operationId: newId() });
          try {
            await callGroupManage({ action: "update", key: String(neighbor.key), order: newNeighbor, operationId: newId() });
          } catch (secondErr) {
            // 调序是两次 update：第一次已生效、第二次失败时不能只报错不收场——
            // 按服务端实际顺序刷新清单，并提示用户重试（评审 rework 非阻塞 1）。
            if (!isStale(origin)) {
              loadGroups();
              setGroupError({
                code: (secondErr && secondErr.code) || "shiori/ui-group-move",
                message: "第一次调序已生效、第二次失败，已按服务端顺序刷新，请重试：" + ((secondErr && secondErr.message) || String(secondErr))
              });
            }
            return;
          }
          shioriToast("success", "分组顺序已更新");
          loadGroups();
        } catch (e) {
          if (!isStale(origin)) setGroupError(groupActionError(e));
        } finally {
          if (!isStale(origin)) setGroupBusy(false);
        }
      };
      // 成员浏览：拉 memory_list_topics（含 S3 的 group/pinned 字段）按组过滤，
      // 行渲染复用平铺列表的 renderArchiveTopicRow（同一套组件、同一套交互）。
      var openMembers = async function (key) {
        if (memberView && memberView.key === key) { setMemberView(null); return; }
        var origin = mark();
        setMemberPage(1); // 换组展开从第 1 页看起
        setMemberView({ key: key, loading: true, error: null, rows: [] });
        try {
          var listed = await props.dsh.call("executeTool", props.sessionId, { name: "memory_list_topics", args: {} });
          if (isStale(origin)) return;
          var rows = (Array.isArray(listed && listed.topics) ? listed.topics : [])
            // 主组口径（0.4 审查 P0#2 连带）：多组 topic 只归属主组 row.group[0]，
            // 与 group_manage list 的计数口径一致；indexOf 会把挂了该组的非主组
            // topic 也漏进来，导致成员列表条数与组行计数对不上。
            .filter(function (row) { return Array.isArray(row && row.group) && row.group[0] === key; });
          // B3：函数式更新——同会话换组时 A 组的迟到响应不得盖住 B 组
          //（渲染时捕获的 memberView 是旧值，闭包 key 直写会顶掉当前组）；
          // 仅当成员列表仍停在本组（prev.key === key）时写入，与 refreshMembers 同口径。
          setMemberView(function (prev) {
            return prev && prev.key === key ? { key: key, loading: false, error: null, rows: rows } : prev;
          });
        } catch (e) {
          if (isStale(origin)) return;
          setMemberView(function (prev) {
            // error 分支保留 prev.rows（与 refreshMembers 同口径）：已有行不因刷新失败清空。
            return prev && prev.key === key ? { key: key, loading: false, error: candidateActionError(e), rows: prev.rows } : prev;
          });
        }
      };
      // 成员浏览的原地刷新（不翻转开合）：移出 / 恢复索引执行成功后成员清单
      // 已变，开着成员列表时同步重拉（评审 attempt-3 非阻塞）。
      var refreshMembers = function (key) {
        var origin = mark();
        props.dsh.call("executeTool", props.sessionId, { name: "memory_list_topics", args: {} }).then(function (listed) {
          if (isStale(origin)) return;
          var rows = (Array.isArray(listed && listed.topics) ? listed.topics : [])
            // 主组口径，与 openMembers 同口径（refresh 后成员清单不得换一套口径）。
            .filter(function (row) { return Array.isArray(row && row.group) && row.group[0] === key; });
          // 函数式更新：迟到的回调不得把已关闭 / 已换组的成员列表重新顶开
          //（评审 attempt-4 非阻塞：渲染时捕获的 memberView 是旧值）。
          setMemberView(function (prev) {
            return prev && prev.key === key ? { key: key, loading: false, error: null, rows: rows } : prev;
          }); // 越界页码由 paginateRows 钳回
        }, function (e) {
          if (isStale(origin)) return;
          setMemberView(function (prev) {
            return prev && prev.key === key ? { key: key, loading: false, error: candidateActionError(e), rows: prev.rows } : prev;
          });
        });
      };
      // 删除入口：组内已有 topic（list 投影计数 > 0）先弹迁移确认（列成员 + 选目标组）；
      // 计数为 0 直接删。服务端仍会兜底拒绝——错误 details 带成员清单时自动转迁移确认。
      var startMigration = function (key, knownMembers) {
        var others = sortedGroups.filter(function (g) { return g && g.key !== key; });
        if (Array.isArray(knownMembers)) {
          setMigration({ key: key, members: knownMembers.map(String), target: others.length > 0 ? String(others[0].key) : "", busy: false, error: null });
          return;
        }
        var origin = mark();
        setMigration({ key: key, members: [], target: others.length > 0 ? String(others[0].key) : "", busy: true, error: null });
        props.dsh.call("executeTool", props.sessionId, { name: "memory_list_topics", args: {} }).then(function (result) {
          if (isStale(origin)) return;
          var members = (Array.isArray(result && result.topics) ? result.topics : [])
            .filter(function (row) { return Array.isArray(row && row.group) && row.group.indexOf(key) >= 0; })
            .map(function (row) { return String(row && row.key); });
          setMigration({ key: key, members: members, target: others.length > 0 ? String(others[0].key) : "", busy: false, error: null });
        }, function (e) {
          if (isStale(origin)) return;
          setMigration({ key: key, members: [], target: "", busy: false, error: candidateActionError(e) });
        });
      };
      var doDeleteGroup = async function (key) {
        var group = null;
        for (var gi = 0; gi < sortedGroups.length; gi++) {
          if (String(sortedGroups[gi] && sortedGroups[gi].key) === String(key)) { group = sortedGroups[gi]; break; }
        }
        if (group && Number(group.topics) > 0) { startMigration(key, null); return; }
        var origin = mark();
        setGroupBusy(true);
        setGroupError(null);
        try {
          await callGroupManage({ action: "delete", key: key, operationId: newId() });
          shioriToast("success", "分组已删除");
          loadGroups();
        } catch (e) {
          if (!isStale(origin)) {
            var members = e && e.details && Array.isArray(e.details.members) ? e.details.members : null;
            if (members !== null) startMigration(key, members);
            else setGroupError(groupActionError(e));
          }
        } finally {
          if (!isStale(origin)) setGroupBusy(false);
        }
      };
      // 迁移确认执行：delete 带 migrateTo，服务端同一提交里改挂全部成员后删组条目。
      var confirmMigration = async function () {
        if (!migration) return;
        var key = migration.key;
        var target = String(migration.target ?? "");
        if (target === "" || target === String(key)) {
          setMigration(function (prev) { return assign({}, prev, { error: { code: "shiori/ui-migrate-target", message: "先选择一个迁移目标组（不能是被删的组本身）。" } }); });
          return;
        }
        setMigration(function (prev) { return assign({}, prev, { busy: true, error: null }); });
        try {
          await callGroupManage({ action: "delete", key: key, migrateTo: target, operationId: newId() });
          shioriToast("success", "成员已迁到「" + target + "」，分组已删除");
          setMigration(null);
          if (memberView && memberView.key === key) setMemberView(null);
          loadGroups();
          loadTopics(); // 专题索引归档列表（若已载入）同步刷新
        } catch (e) {
          setMigration(function (prev) { return assign({}, prev, { busy: false, error: groupActionError(e) }); });
        }
      };
      // ── U5：筛选 / 搜索 / 就地预览（纯前端推导，协议与守卫不变）───
      // 候选人话标题：集群说共享词 + 卡数，链接说「A ↔ B」，孤立卡直接给源卡标题；
      // 都没有时退化成短 id（titles 拉不到图谱时为空对象）。
      var candidateTitleOf = function (candidate) {
        var sourceIds = candidate && Array.isArray(candidate.sources)
          ? candidate.sources.map(function (s) { return String(s && s.id); }).filter(Boolean) : [];
        var sourceTitles = sourceIds.map(function (id) { return titles[id] || shortId(id); });
        var evidence = candidate && candidate.evidence && typeof candidate.evidence === "object" ? candidate.evidence : {};
        var candidateKind = candidate && candidate.kind ? String(candidate.kind) : "";
        if (candidateKind === "cluster") {
          var sharedTerm = evidence.sharedTerm || evidence.field;
          return sharedTerm
            ? "合并「" + String(sharedTerm) + "」相关的 " + sourceIds.length + " 张卡"
            : "合并 " + sourceIds.length + " 张卡";
        }
        if (candidateKind === "link" && sourceTitles.length >= 2) return "连接：" + sourceTitles.join(" ↔ ");
        if (sourceTitles.length === 1) return sourceTitles[0];
        if (sourceTitles.length > 1) return sourceTitles.join("、");
        return null;
      };
      // 预览正文按计划类型翻人话（planKindOf：proposalKind 优先，回退 plan.kind）；
      // 未知类型返回空数组（原始 diff 都在「原始信息」里）。
      // 0.2.2 归档入口（rework a2）：planView.kind 恒为家族名 "organize"（服务端
      // enum 无 "archive-topic"），专题归档卡改用第二参 previewInfo（发起时钉进
      // preview 状态）里的 archiveTopic 作判据：有钉定即走归档分支。0.2.3 起
      // proposalKind === "archive-topic" 也算归档；方向永远取 archiveTopic
      //（未钉定时按 false＝恢复处理）；topicKey 同样取钉定值，缺失时退化为通用句，
      // 绝不抛错。0.3 起本页只做遗忘：link / merge-topic 的人话分支随整理流程裁撤。
      var previewBodyLines = function (plan, previewInfo) {
        var info = previewInfo && typeof previewInfo === "object" ? previewInfo : null;
        var isArchivePreview = Boolean(info && info.archiveTopic !== undefined && info.archiveTopic !== null);
        var kind = planKindOf(plan);
        var lines = [];
        if (isArchivePreview || kind === "archive-topic") {
          var archiveDir = info.archiveTopic === true;
          var archiveKey = info.topicKey !== undefined && info.topicKey !== null
            ? String(info.topicKey)
            : String((plan && plan.topicKey) ?? "");
          var archiveVerb = archiveDir ? "移出" : "恢复到";
          lines.push(archiveKey !== ""
            ? "把专题『" + archiveKey + "』" + archiveVerb + " L1 索引"
            : "把专题" + archiveVerb + " L1 索引（明细见下方「原始信息」）");
          lines.push("正文长度不变，随时可读。");
          return lines;
        }
        // forgetting 预览：要归档哪些卡在「原始信息」的 diff 里逐张可见。
        if (kind === "forgetting") {
          lines.push("按衰减分数把旧卡归档（每张卡的明细见下方「原始信息」）。");
          return lines;
        }
        return lines;
      };
      var statusOfItem = function (item) {
        return item && item.status ? String(item.status) : "pending";
      };
      var searchQuery = String(search ?? "").trim().toLowerCase();
      var rowVisible = function (item, candidate) {
        if (filter !== "all" && statusOfItem(item) !== filter) return false;
        if (searchQuery) {
          var id = candidate && candidate.id !== undefined && candidate.id !== null ? String(candidate.id) : "";
          var hay = ((candidateTitleOf(candidate) || "") + " " + id + " " + (id ? shortId(id) : "")).toLowerCase();
          if (hay.indexOf(searchQuery) === -1) return false;
        }
        return true;
      };
      var statusCounts = { all: items.length, pending: 0, reviewed: 0, dismissed: 0 };
      items.forEach(function (item) {
        var status = statusOfItem(item);
        if (status === "pending" || status === "reviewed" || status === "dismissed") statusCounts[status] += 1;
      });
      // 预览钉定的目标（计划 id）：有 targetId 且目标计划行可见 → 就地展开在
      // 该行正下方；targetId 缺失（旧状态 / 专题归档）或目标行已消失 → 回落到底部卡。
      var previewTargetId = preview && preview.targetId !== undefined && preview.targetId !== null
        ? String(preview.targetId) : null;
      var previewTargetVisible = false;
      if (previewTargetId !== null) {
        previewTargetVisible = visiblePlans.some(function (p) {
          var pid = p && p.planId !== undefined && p.planId !== null
            ? String(p.planId)
            : (p && p.id !== undefined && p.id !== null ? String(p.id) : null);
          return pid !== null && pid === previewTargetId;
        });
      }
      var showBottomPreview = preview !== null && preview.sessionId === props.sessionId
        && (previewTargetId === null || !previewTargetVisible);
      // 就地预览确认卡：U5b 起标题 / 正文翻人话（planPreviewTitle / previewBodyLines），
      // planId / planDigest / summary / 原始 diff 收进默认折叠的「原始信息」details
      // （link 的 JSON 不再默认铺开）；确认按钮文案按 kind 区分（link 不用 danger 红）。
      // doExecute 与 queueRevision / executed / superseded 守卫一字不动。
      var renderPreviewCard = function (key) {
        if (!preview || preview.sessionId !== props.sessionId) return null;
        var plan = preview.plan;
        var planKind = planKindOf(plan);
        var planIdText = plan && plan.planId !== undefined && plan.planId !== null ? String(plan.planId) : "";
        var planDigestText = plan && plan.planDigest !== undefined && plan.planDigest !== null ? String(plan.planDigest) : "";
        var bodyLines = previewBodyLines(plan, preview);
        // Q-B：预览对应的计划若已在 plans 列表里标记 executed / superseded，执行按钮禁用
        var rowLocked = (function () {
          var row = plans.find(function (p) { return String(p && p.planId) === String(plan && plan.planId); });
          return Boolean(row && (row.executed === true || row.superseded === true));
        })();
        // 0.2.2 归档入口（rework a2）：planView.kind 恒为家族名 "organize"，专题归档卡
        // 以 preview.archiveTopic 是否被钉定为判据（false 也算钉定——恢复方向）。
        // 0.2.3 起 proposalKind === "archive-topic" 同样算归档卡。两者都不满足
        //（普通 organize / forgetting 预览）绝不出现归档文案。归档可逆——移出
        // 方向明示「可随时恢复」，恢复方向短句。
        var isArchivePreview = Boolean(preview && preview.archiveTopic !== undefined && preview.archiveTopic !== null);
        var isArchiveCard = isArchivePreview || planKind === "archive-topic";
        var confirmLabel = isArchiveCard ? (preview.archiveTopic === true ? "确认移出索引（可随时恢复）" : "确认恢复")
          : "确认执行";
        return h("div", { key: key, className: "dshi_itemMerge", style: { minWidth: 0 } },
          h("div", { className: "dshi_confirm", style: { marginLeft: 12 } },
            h("div", { className: "dshi_cardTitle" }, isArchiveCard ? "专题归档" : planPreviewTitle(planKind)),
            bodyLines.map(function (line, index) {
              return h("div", { key: index, className: "dshi_hint" }, line);
            }),
            plan && plan.indexBudget ? h("div", { className: "dshi_hint" },
              "预计常驻 " + plan.indexBudget.currentChars + " → " + plan.indexBudget.candidateChars + " 字符"
              + (plan.indexBudget.allowed ? (plan.indexBudget.promotable ? "" : "，仍超过上限") : "，当前预算不允许此操作")) : null,
            // 未知 kind：翻不了人话，summary（服务端原始摘要）兜底展示，不空屏。
            bodyLines.length === 0 && plan && plan.summary ? h("div", { className: "dshi_hint" }, String(plan.summary)) : null,
            rowLocked ? h("div", { className: "dshi_hint" }, "该计划已执行或已被新预览作废（plans 列表标记），执行按钮已禁用。") : null,
            // planId / planDigest / summary / 原始 diff：默认折叠，点开才见。
            h("details", { className: "dshi_details" },
              h("summary", { className: "dshi_hint" }, "原始信息"),
              planIdText !== "" ? h("div", { className: "dshi_hint dshi_mono" }, "planId " + planIdText) : null,
              planDigestText !== "" ? h("div", { className: "dshi_hint dshi_mono" }, "planDigest " + planDigestText) : null,
              plan && plan.summary ? h("div", { className: "dshi_hint" }, String(plan.summary)) : null,
              Array.isArray(plan && plan.diff) && plan.diff.length > 0 ? h("div", { className: "dshi_diffBox" }, plan.diff.map(function (entry, index) {
                return h("div", { key: index, className: "dshi_item" },
                  h("div", { className: "dshi_mono" }, String((entry && entry.path) ?? index)),
                  h("div", { className: "dshi_hint" }, "old"),
                  h("pre", { className: "dshi_pre" }, String((entry && entry.oldText) ?? "")),
                  h("div", { className: "dshi_hint" }, "new"),
                  h("pre", { className: "dshi_pre" }, String((entry && entry.newText) ?? "")));
              })) : h("div", { className: "dshi_hint" }, "（无 diff 条目）")),
            h("div", { className: "dshi_row" },
              h("button", {
                className: "dshi_btn dshi_btnDanger",
                disabled: busy || ro || rowLocked,
                onClick: doExecute
              }, confirmLabel),
              h("button", { className: "dshi_btn", disabled: busy, onClick: function () { setPreview(null); } }, "取消"))));
      };
      var renderCandidateRow = function (item, index, candidate) {
        var businessId = candidate && candidate.id !== undefined && candidate.id !== null
          ? String(candidate.id) : null;
        var key = businessId !== null ? businessId : String(index);
        var rowDisabled = actionsDisabled || businessId === null;
        var candidateTitle = candidateTitleOf(candidate);
        // U5b：标题下「理由」小字——evidence 缺失 / 形状不对 / 未知 kind 时为 null，
        // 不渲染该行（行本身绝不消失），不抛错。
        var candidateReason = candidateReasonOf(candidate);
        // U5-e：过期候选就地标注——队列是快照，源卡在面板外被改动后 revision 前进，
        // 服务端在队列 item 上投影 stale 布尔（旧扁平形状兼容读 candidate.stale）。
        // 「稍后再说」「忽略」只改 status 不校验 revision，保持可用。
        var staleRow = item.stale === true || Boolean(candidate && candidate.stale === true);
        // 0.3：整理流程裁撤后行内只剩审阅动作（协议仍发 decision=reviewed / dismissed）。
        return h("div", { key: key, className: "dshi_item" },
          h("div", { className: "dshi_itemHead" },
            h("span", null, candidateTitle || "（未识别的卡片）"),
            h("span", { className: "dshi_mono" }, businessId !== null ? shortId(businessId) : "（缺少 candidate.id）"),
            candidate && candidate.kind ? h("span", { className: "dshi_badgeDim dshi_badge" }, candidateKindLabel(candidate.kind)) : null,
            item.status ? h("span", { className: "dshi_badge" }, candidateStatusLabel(item.status)) : null,
            staleRow ? h("span", { className: "dshi_badge dshi_badgeStale", title: "该候选绑定的卡片版本与分析时不一致" }, "卡片已改") : null,
            // U5 改名：「稍后再说」（协议仍发 decision=reviewed）——只是收起来，
            // 不删除任何记忆；点击后该行立即离开「待处理」分组，可在「已阅」分组切回来。
            h("button", { className: "dshi_btn", disabled: rowDisabled, title: "只是收起来，不会删除任何记忆", onClick: function () { doReview(businessId, "reviewed"); } }, "稍后再说"),
            h("button", { className: "dshi_btn", disabled: rowDisabled, title: "把候选状态置为 dismissed", onClick: function () { doReview(businessId, "dismissed"); } }, "忽略")),
          candidateReason !== null ? h("div", { className: "dshi_hint" }, "理由：" + candidateReason) : null,
          staleRow ? h("div", { className: "dshi_hint" }, "这条候选绑定的卡片在你上次分析之后被改过") : null,
          // 原始 JSON 默认折叠：details 不写 open，铺满屏幕的长串移出主视线。
          // C4：item 是服务端快照（不可变），按引用记忆化——搜索/筛选逐键重渲不再重序列化。
          h("details", { className: "dshi_details" },
            h("summary", { className: "dshi_hint" }, "原始数据（JSON）"),
            h("pre", { className: "dshi_pre" }, stableStringifyCached(item))));
      };
      var renderPlanRow = function (plan, index) {
        // 与候选行同一原则：下标只用作渲染 key，planId 缺失时禁用动作而非发下标。
        var businessPlanId = plan && plan.planId !== undefined && plan.planId !== null
          ? String(plan.planId)
          : (plan && plan.id !== undefined && plan.id !== null ? String(plan.id) : null);
        var planId = businessPlanId !== null ? businessPlanId : String(index);
        // Q-B：区分 open / executed / superseded（planStore list 投影的布尔；
        // superseded = 新预览作废旧 open 计划，P 侧 state.mjs 投影提供）。
        // operationId 仅在 DTO 提供时显示（当前投影只含 executed/superseded 布尔，向前兼容）。
        var executed = plan.executed === true;
        var superseded = plan.superseded === true;
        var executedWith = plan.executedWith ?? plan.operationId;
        var previewForThisPlan = previewTargetId !== null && businessPlanId !== null && previewTargetId === businessPlanId;
        var row = h("div", { key: planId, className: "dshi_item" },
          h("div", { className: "dshi_itemHead" },
            h("span", { className: "dshi_mono" }, businessPlanId !== null ? businessPlanId : "（缺少 planId）"),
            plan.kind ? h("span", { className: "dshi_badgeDim dshi_badge" }, planKindLabel(plan.kind)) : null,
            executed ? h("span", { className: "dshi_badge dshi_badgeWarn" }, planStateLabel("executed"))
              : superseded ? h("span", { className: "dshi_badge dshi_badgeWarn" }, planStateLabel("superseded"))
              : h("span", { className: "dshi_badgeDim dshi_badge" }, planStateLabel("open")),
            executedWith !== undefined && executedWith !== null ? h("span", { className: "dshi_hint dshi_mono" }, "op " + String(executedWith)) : null,
            executed ? null
              : h("button", { className: "dshi_btn", disabled: actionsDisabled || businessPlanId === null || superseded, onClick: function () { doPreviewForgetting(businessPlanId); } }, "预览遗忘计划")),
          executed ? h("div", { className: "dshi_hint" }, "该计划已执行：不可再次预览 / 执行；要再次遗忘请重新「分析遗忘候选」。")
            : superseded ? h("div", { className: "dshi_hint" }, "该计划已被新预览作废（superseded）：不可再预览 / 执行（服务端会拒绝并报 REVISION_CONFLICT），请使用最新计划。")
            : null,
          h("details", { className: "dshi_details" },
            h("summary", { className: "dshi_hint" }, "原始数据（JSON）"),
            h("pre", { className: "dshi_pre" }, stableStringifyCached(plan))));   // C4：同候选行，按引用记忆化
        return previewForThisPlan ? [row, renderPreviewCard("preview-" + planId)] : row;
      };
      // 0.3：手动归档入口——原合并卡里的专题列表独立成卡，只保留「移出索引 /
      // 恢复到索引」（0.2.2 归档入口，previewPlan kind=archive-topic，协议不变）。
      // S4 脱敏（0.4）：updated 时间戳 + rev shiori-r1.<token> 这类机器串不再进
      // 正文——只显示友好日期（YYYY-MM-DD），原始串整体进行的 title 属性（悬停可查）。
      // 分组管理卡的成员浏览复用本函数（同一套组件、同一套交互，不做第二套）。
      var renderArchiveTopicRow = function (row) {
        var key = String(row.key ?? "");
        var archived = row.archived === true;
        var machineText = topicMachineText(row);
        var friendlyDay = topicFriendlyDay(row && row.updated);
        return h("div", { key: key, className: "dshi_item" },
          h("div", { className: "dshi_itemHead" },
            h("span", { className: "dshi_mono" }, key),
            row.title ? h("span", { className: "dshi_badgeDim dshi_badge" }, String(row.title)) : null,
            archived ? h("span", { className: "dshi_badgeDim dshi_badge" }, "已归档") : null,
            machineText !== "" ? h("span", { className: "dshi_hint", title: machineText }, friendlyDay || "—") : null,
            archived ? h("button", {
              className: "dshi_btn",
              disabled: busy || ro,
              onClick: function () { doArchiveTopicPreview(row, false); }
            }, "恢复到索引")
              : h("button", {
                className: "dshi_btn",
                disabled: busy || ro,
                onClick: function () { doArchiveTopicPreview(row, true); }
              }, "移出索引")));
      };
      // U5：open 计划直接列出；executed / superseded 收进默认折叠的分组（数量在组头）。
      var activePlans = visiblePlans.filter(function (p) { return !(p && (p.executed === true || p.superseded === true)); });
      var archivedPlans = visiblePlans.filter(function (p) { return Boolean(p && (p.executed === true || p.superseded === true)); });
      // 筛选 / 搜索后的可见候选行（0.3 起 Flat 列表，不再按 kind 分组折叠）。
      var visibleRows = [];
      items.forEach(function (item, index) {
        var candidate = queueItemCandidate(item);
        if (!rowVisible(item, candidate)) return;
        visibleRows.push(renderCandidateRow(item, index, candidate));
      });
      // 二级页签按钮：形态与设置页子页签同款（同一份内联样式对象，不新增 CSS 规则）。
      var organizeSubtabButton = function (id, label) {
        var onPage = organizeSubtab === id;
        return h("button", {
          key: id, type: "button",
          style: {
            border: "1px solid " + (onPage ? "var(--dshi-warn)" : "transparent"),
            background: onPage ? "var(--dshi-bg-card)" : "none",
            color: onPage ? "var(--dshi-text)" : "var(--dshi-text-dim)",
            font: "inherit", fontSize: "12px", borderRadius: "6px",
            padding: "4px 12px", cursor: "pointer",
            fontWeight: onPage ? 600 : 400
          },
          "data-role": id === "candidates" ? "organize-subtab-candidates" : "organize-subtab-organize",
          "aria-pressed": onPage ? "true" : "false",
          onClick: function () { setOrganizeSubtab(id); }
        }, label);
      };
      // 0.5.0 转正：索引归档 / 分组管理互斥手风琴。同一时刻只展开一块，点另一块
      // 自动收起当前块（再点一次当前块可收起，回到两块都折叠）。
      var accSection = function (id, title, body) {
        var open = organizeOpenCard === id;
        return h("div", { className: "dshi_organizeAcc", "data-role": "organize-acc-" + id },
          h("div", {
            className: "dshi_organizeAccHead",
            role: "button",
            tabIndex: 0,
            "aria-expanded": open ? "true" : "false",
            "data-role": "organize-acc-head-" + id,
            onClick: function () { setOrganizeOpenCard(open ? null : id); }
          },
            h("span", { className: "dshi_organizeAccArrow" }, open ? "▾" : "▸"),
            h("span", { className: "dshi_cardTitle" }, title)),
          open ? h("div", { className: "dshi_organizeAccBody" }, body) : null);
      };
      // 两个窗格同时渲染、只切 display：StatusTab 实例与 auto 卡勾选/评估结果在切换
      // 中不卸载，天然不重取数（切页签不触发任何 effect 依赖变化）。
      var organizePaneStyle = function (active) {
        return active
          ? { display: "flex", flexDirection: "column", gap: "12px" }
          : { display: "none" };
      };
      return h("div", { "data-role": "organize-tab" },
        h("div", {
          style: {
            display: "flex", gap: "4px", flexWrap: "wrap",
            border: "1px solid var(--dsw-alias-border-l2,#dce2eb)",
            background: "var(--dsw-alias-bg-layer-2,transparent)",
            borderRadius: "8px", padding: "4px"
          },
          "data-role": "organize-subtabs"
        },
          organizeSubtabButton("organize", "记忆整理"),
          organizeSubtabButton("candidates", "索引与分组")),
        // 窗格一 · 记忆整理：启用卡、整理向导、auto 卡（含本轮候选勾选与执行）、
        // 危险操作——全部由 StatusTab 的 organize 视图渲染。
        h("div", {
          "data-role": "organize-pane-organize",
          "aria-hidden": organizeSubtab === "organize" ? "false" : "true",
          style: organizePaneStyle(organizeSubtab === "organize")
        },
          h(StatusTab, { dsh: props.dsh, sessionId: props.sessionId, view: "organize", onSessionUnavailable: props.onSessionUnavailable })),
        // 窗格二 · 索引与分组：周期提示 + 索引归档 + 分组管理（互斥手风琴）。
        // 0.5.0 转正：候选审阅与「计划」两块是 0.3 之前的遗留（自动评估的候选与执行
        // 已在「记忆整理」窗格的 auto 卡里，计划也由 auto 执行回执取代），整块下线。
        h("div", {
          "data-role": "organize-pane-candidates",
          "aria-hidden": organizeSubtab === "candidates" ? "false" : "true",
          style: organizePaneStyle(organizeSubtab === "candidates")
        },
        h("div", { className: "dshi_hint", "data-role": "organize-period-note" },
          "整理功能才启用不到 30 天，现在只做冷归档、不自动恢复。"),
        ErrorBox(error),
        ro ? h("div", { className: "dshi_roHint" }, READONLY_HINT_TEXT) : null,
        data ? h(fragment, null,
          // 0.3：手动归档入口（原在「合并进主题」卡里，独立成卡；连线编辑不在这里，
          // 在闪回图谱点节点打开的卡片详情里）。
          // 0.5.0 转正：索引归档与分组管理改互斥手风琴（开一块自动收另一块）。
          accSection("archive", "专题索引归档（手动）", h(fragment, null,
          h("div", { className: "dshi_row" },
            h("button", { className: "dshi_btn", disabled: busy || ro, onClick: loadTopics }, topics !== null && topics.loading ? "刷新中…" : "载入 / 刷新专题")),
          h("div", { className: "dshi_hint" }, "移出索引只影响每轮注入的 L1 索引条目，正文保留，memory_read(key) 随时可读，memory_search 仍能搜到；恢复到索引随时可逆。"),
          topics === null ? h("div", { className: "dshi_hint" }, "点「载入 / 刷新专题」列出当前 scope 的专题。") : null,
          topics !== null && topics.loading ? h("div", { className: "dshi_loading" }, "主题列表加载中…") : null,
          topics && topics.error ? ErrorBox(topics.error) : null,
          topics && !topics.loading && !topics.error ? (topics.topics.length === 0
            ? h("div", { className: "dshi_hint" }, "当前 scope 还没有专题。")
            : (function () {
              var sorted = sortTopicRows(topics.topics);
              var unarchivedCount = sorted.filter(function (row) { return !(row && row.archived === true); }).length;
              // S4 列表②：专题索引导航改前端分页（每页 10 条，统一页码条；
              // 不新增后端分页参数，刷新后页码钳回有效范围、状态可回退）。
              var archivePageData = paginateRows(sorted, archivePage);
              return h("div", { className: "dshi_items" },
                h("div", { className: "dshi_hint" }, "未归档 " + unarchivedCount + " 篇，共 " + sorted.length + " 篇。"),
                archivePageData.items.map(renderArchiveTopicRow),
                pageBar(archivePageData.page, archivePageData.totalPages, setArchivePage, busy));
            })()) : null)),
          // ── S3.4 分组管理（0.4）：组清单走 group_manage 工具（list/create/update/
          // delete），挂在专题索引归档卡下方；成员浏览复用 renderArchiveTopicRow。
          accSection("groups", "分组管理", h("div", {
            "data-role": "group-manage",
            style: { display: "flex", flexDirection: "column", gap: "8px" }
          },
            h("div", { className: "dshi_row" },
              h("button", { className: "dshi_btn", disabled: groupBusy, onClick: loadGroups }, groups !== null && groups.loading ? "刷新中…" : "载入 / 刷新组"),
              h("button", {
                className: "dshi_btn", disabled: groupBusy || ro,
                onClick: function () { setGroupForm({ mode: "create", key: "", title: "", summary: "", order: "50" }); }
              }, "建组"),
              groups !== null && !groups.loading && !groups.error && sortedGroups.length > 0
                ? h("span", { className: "dshi_hint" }, "共 " + sortedGroups.length + " 个组")
                : null),
            h("div", { className: "dshi_hint" }, "组是 topic 的归类标签（挂在 topic front-matter 的 group 字段，agent 侧 group_manage 工具同源）。这里建组、改名、改摘要、调序、删组；删非空组必须先给成员选一个迁移目标组。组行的 topic 计数含已归档专题（按主组计，多组挂载只在主组计一次）。"),
            groupError ? ErrorBox(groupError) : null,
            groups === null ? h("div", { className: "dshi_hint" }, "点「载入 / 刷新组」列出当前 scope 的组。") : null,
            groups !== null && groups.loading ? h("div", { className: "dshi_loading" }, "组清单加载中…") : null,
            groups !== null && groups.error ? ErrorBox(groups.error) : null,
            // 建组表单（就地展开；key/title 必填、order 数字，服务端二次校验）。
            groupForm !== null && groupForm.mode === "create" ? h("div", { className: "dshi_groupForm" },
              h("div", { className: "dshi_row" },
                h("input", {
                  className: "dshi_input", placeholder: "组 key（如 dev）", value: groupFormField("key"),
                  onChange: function (event) { setGroupForm(function (prev) { return assign({}, prev, { key: event.target.value }); }); }
                }),
                h("input", {
                  className: "dshi_input", placeholder: "标题（如 开发与配置）", value: groupFormField("title"),
                  onChange: function (event) { setGroupForm(function (prev) { return assign({}, prev, { title: event.target.value }); }); }
                })),
              h("div", { className: "dshi_row" },
                h("input", {
                  className: "dshi_input", placeholder: "摘要（可空）", value: groupFormField("summary"),
                  onChange: function (event) { setGroupForm(function (prev) { return assign({}, prev, { summary: event.target.value }); }); }
                }),
                h("input", {
                  className: "dshi_input", type: "number", placeholder: "排序", title: "排序（数字小的在前）",
                  value: groupFormField("order"),
                  onChange: function (event) { setGroupForm(function (prev) { return assign({}, prev, { order: event.target.value }); }); }
                })),
              h("div", { className: "dshi_row" },
                h("button", {
                  className: "dshi_btn dshi_btnPrimary", disabled: groupBusy || ro
                    || groupFormField("key").trim() === "" || groupFormField("title").trim() === ""
                    || !Number.isFinite(Number(groupFormField("order"))),
                  onClick: doGroupCreate
                }, groupBusy ? "创建中…" : "创建"),
                h("button", { className: "dshi_btn", disabled: groupBusy, onClick: function () { setGroupForm(null); } }, "取消"))) : null,
            // 组行：key / 标题 / 摘要 / topic 数 / 排序 + 成员 / 编辑 / 调序 / 删除。
            groups !== null && !groups.loading && !groups.error && sortedGroups.length === 0
              ? h("div", { className: "dshi_hint" }, "当前 scope 还没有组。点「建组」创建，或让 agent 用 group_manage 建。") : null,
            sortedGroups.length > 0 ? h("div", { className: "dshi_items" }, sortedGroups.map(function (group, index) {
              var groupKey = String((group && group.key) ?? "");
              var editing = groupForm !== null && groupForm.mode === "edit" && groupForm.key === groupKey;
              var isDeleting = migration !== null && migration.key === groupKey;
              return h("div", { key: groupKey, className: "dshi_item" },
                h("div", { className: "dshi_itemHead" },
                  h("span", { className: "dshi_mono" }, groupKey),
                  group && group.title ? h("span", { className: "dshi_badgeDim dshi_badge" }, String(group.title)) : null,
                  group && group.summary ? h("span", { className: "dshi_hint" }, String(group.summary)) : null,
                  h("span", { className: "dshi_hint" }, (group && Number.isInteger(group.topics) ? group.topics : 0) + " 个 topic"),
                  h("span", { className: "dshi_hint dshi_mono", title: "排序（数字小的在前）" }, "order " + String((group && group.order) ?? "—")),
                  h("span", { style: { flex: 1 } }),
                  h("button", { className: "dshi_btn", disabled: groupBusy, onClick: function () { openMembers(groupKey); } },
                    memberView && memberView.key === groupKey ? "收起成员" : "成员"),
                  h("button", {
                    className: "dshi_btn", disabled: groupBusy || ro,
                    onClick: function () { setGroupForm({ mode: "edit", key: groupKey, title: String((group && group.title) ?? ""), summary: String((group && group.summary) ?? ""), order: String((group && group.order) ?? "") }); }
                  }, "编辑"),
                  h("button", {
                    className: "dshi_btn", disabled: groupBusy || ro || index === 0, title: "与上一组交换排序",
                    onClick: function () { doGroupMove(groupKey, -1); }
                  }, "↑"),
                  h("button", {
                    className: "dshi_btn", disabled: groupBusy || ro || index === sortedGroups.length - 1, title: "与下一组交换排序",
                    onClick: function () { doGroupMove(groupKey, 1); }
                  }, "↓"),
                  h("button", {
                    className: "dshi_btn dshi_btnDanger", disabled: groupBusy || ro || isDeleting,
                    // 账本 #85ff4d（review-rework a2 顺带 2）：主组计数为 0 ≠ 空组——
                    // 只被当副组挂着的组在主组口径下显示 0 个 topic，删除仍要走
                    // 迁移确认，title 如实写，不写死「删除空组」。
                    title: group && Number(group.topics) > 0 ? "组内还有 topic：删除前需选择迁移目标组" : "0 个主组主题，仍需迁移确认",
                    onClick: function () { doDeleteGroup(groupKey); }
                  }, "删除")),
                // 成员浏览：与平铺列表同一套行组件（移出索引 / 恢复到索引同款交互）；
                // S4 五处列表之末处——成员也按每页 10 条前端分页（pageBar 统一样式）。
                memberView && memberView.key === groupKey ? h("div", null,
                  memberView.loading ? h("div", { className: "dshi_loading" }, "成员加载中…") : null,
                  memberView.error ? ErrorBox(memberView.error) : null,
                  !memberView.loading && !memberView.error ? (memberView.rows.length === 0
                    ? h("div", { className: "dshi_hint" }, "这个组还没有 topic。在 agent 侧用 topic_create / topic_append 的 group 参数归入（字符串数组，首个为主组，如 group: [\"<组key>\"]）；两个工具的 group 都要求组已存在，本组已满足。")
                    // ↑ 旧文案错把 memory_rewrite 说成有 group 参数（它只有
                    // content/topic/operationId，见 src/host/tools.mjs）；真实可
                    // 归组的是 topic_create（建新 topic 时挂组）与 topic_append
                    //（改挂已有 topic 的组），组本身由 group_manage action=create
                    // 创建（0.4-REVIEW P1#6）。
                    : h(fragment, { key: "members-page" },
                        h("div", { className: "dshi_items" },
                          paginateRows(memberView.rows, memberPage).items.map(renderArchiveTopicRow)),
                        pageBar(memberPage, paginateRows(memberView.rows, memberPage).totalPages,
                          function (target) { setMemberPage(target); }, false))) : null) : null,
                // 就地编辑表单：改名 / 改摘要 / 调序（order 数字）。
                editing ? h("div", { className: "dshi_groupForm" },
                  h("div", { className: "dshi_row" },
                    h("span", { className: "dshi_mono" }, groupKey),
                    h("input", {
                      className: "dshi_input", placeholder: "标题", value: groupFormField("title"),
                      onChange: function (event) { setGroupForm(function (prev) { return assign({}, prev, { title: event.target.value }); }); }
                    })),
                  h("div", { className: "dshi_row" },
                    h("input", {
                      className: "dshi_input", placeholder: "摘要（可空）", value: groupFormField("summary"),
                      onChange: function (event) { setGroupForm(function (prev) { return assign({}, prev, { summary: event.target.value }); }); }
                    }),
                    h("input", {
                      className: "dshi_input", type: "number", placeholder: "排序", title: "排序（数字小的在前）",
                      value: groupFormField("order"),
                      onChange: function (event) { setGroupForm(function (prev) { return assign({}, prev, { order: event.target.value }); }); }
                    })),
                  h("div", { className: "dshi_row" },
                    h("button", {
                      className: "dshi_btn dshi_btnPrimary", disabled: groupBusy || ro
                        || groupFormField("title").trim() === "" || !Number.isFinite(Number(groupFormField("order"))),
                      onClick: function () { doGroupUpdate(groupKey); }
                    }, groupBusy ? "保存中…" : "保存"),
                    h("button", { className: "dshi_btn", disabled: groupBusy, onClick: function () { setGroupForm(null); } }, "取消"))) : null);
            })) : null,
            // 迁移确认：删非空组必经——列出成员并让用户选 migrateTo 目标组；
            // 确认后走 group_manage delete {key, migrateTo}（服务端同一提交完成迁移+删组）。
            migration !== null ? h("div", { className: "dshi_migration", "data-role": "group-migration" },
              h("div", { className: "dshi_cardTitle" }, "删除分组前先迁移成员"),
              h("div", { className: "dshi_hint" },
                "组「" + String(migration.key) + "」内有 " + migration.members.length + " 个 topic："
                + (migration.members.length > 0 ? migration.members.join("、") : "（成员清单加载中或为空）")),
              migration.busy ? h("div", { className: "dshi_loading" }, "成员清单加载中…") : null,
              migration.error ? ErrorBox(migration.error) : null,
              h("label", { className: "dshi_label" }, "迁移目标组",
                h("select", {
                  className: "dshi_select", value: String(migration.target ?? ""),
                  onChange: function (event) { setMigration(function (prev) { return assign({}, prev, { target: event.target.value }); }); }
                },
                  h("option", { value: "" }, "— 选择目标组 —"),
                  sortedGroups.filter(function (g) { return g && g.key !== migration.key; }).map(function (g) {
                    return h("option", { key: String(g.key), value: String(g.key) },
                      String(g.key) + (g.title ? "（" + String(g.title) + "）" : ""));
                  }))),
              h("div", { className: "dshi_row" },
                h("button", {
                  className: "dshi_btn dshi_btnDanger", disabled: migration.busy || ro,
                  onClick: confirmMigration
                }, migration.busy ? "迁移中…" : "确认迁移并删除"),
                h("button", {
                  className: "dshi_btn", disabled: migration.busy,
                  onClick: function () { setMigration(null); }
                }, "取消"))) : null)),
        ) : null,
        previewError ? ErrorBox(previewError) : null,
        showBottomPreview ? renderPreviewCard("preview-bottom") : null));
    }

    // ── L3：主题（topic）记忆管理 ────────────────────────────────────────────
    // memory_list_topics 只回元数据（key/title/summary/chars/revision），正文必须
    // memory_read(topic) 单独拿——几十个主题一次性全读会拖慢面板，所以列表默认只显示名字，
    // 点「展开」才读正文。
    // U6：updated 只取 YYYY-MM-DD 展示（缺失或非日期前缀显示 —）；归档行（archived:true）
    // 加「已归档」徽章并把名称/摘要调灰弱化。
    // 0.2.2 归档入口：整理页专题列表排序——未归档在前、已归档整段排最后；组内按
    // updated 升序（最旧优先，空 / 缺失 updated 排该组末尾），updated 相同按 summary
    // 长度降序，再按 key（升序）。纯函数、不改入参，行对象形状异常按空值兜底。
    function compareTopicRows(a, b) {
      var aArchived = Boolean(a && a.archived === true);
      var bArchived = Boolean(b && b.archived === true);
      if (aArchived !== bArchived) return aArchived ? 1 : -1;
      var aUpdated = a && a.updated !== undefined && a.updated !== null ? String(a.updated) : "";
      var bUpdated = b && b.updated !== undefined && b.updated !== null ? String(b.updated) : "";
      if ((aUpdated === "") !== (bUpdated === "")) return aUpdated === "" ? 1 : -1;
      if (aUpdated !== bUpdated) return aUpdated < bUpdated ? -1 : 1;
      var aSummaryLen = a && a.summary !== undefined && a.summary !== null ? String(a.summary).length : 0;
      var bSummaryLen = b && b.summary !== undefined && b.summary !== null ? String(b.summary).length : 0;
      if (aSummaryLen !== bSummaryLen) return bSummaryLen - aSummaryLen;
      var aKey = String((a && a.key) ?? "");
      var bKey = String((b && b.key) ?? "");
      if (aKey !== bKey) return aKey < bKey ? -1 : 1;
      return 0;
    }
    function sortTopicRows(rows) {
      return (Array.isArray(rows) ? rows.slice() : []).sort(compareTopicRows);
    }
    function topicUpdatedDay(row) {
      var text = String((row && row.updated) ?? "");
      return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
    }
    function TopicsTab(props) {
      var listState = useState(null);
      var topics = listState[0];
      var setTopics = listState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var openedState = useState("");
      var opened = openedState[0];
      var setOpened = openedState[1];
      var detailState = useState(null);
      var detail = detailState[0];
      var setDetail = detailState[1];
      var detailBusyState = useState(false);
      var detailBusy = detailBusyState[0];
      var setDetailBusy = detailBusyState[1];
      var detailErrorState = useState(null);
      var detailError = detailErrorState[0];
      var setDetailError = detailErrorState[1];
      var editingState = useState(false);
      var editing = editingState[0];
      var setEditing = editingState[1];
      var draftState = useState("");
      var draft = draftState[0];
      var setDraft = draftState[1];
      var saveBusyState = useState(false);
      var saveBusy = saveBusyState[0];
      var setSaveBusy = saveBusyState[1];
      var saveErrorState = useState(null);
      var saveError = saveErrorState[0];
      var setSaveError = saveErrorState[1];
      var saveOkState = useState(null);
      var saveOk = saveOkState[0];
      var setSaveOk = saveOkState[1];
      // U6 追加：搜索（key/title/summary 子串，忽略大小写）+ 排序（默认更新时间倒序），
      // 写法对齐整理页的 filterBar / searchInput（U5，见 CandidatesTab 同名 state）。
      var searchState = useState("");
      var search = searchState[0];
      var setSearch = searchState[1];
      var sortState = useState("updated-desc");
      var sort = sortState[0];
      var setSort = sortState[1];
      // P1-2：本 tab 的会话守卫 holder（新 state 一律追加在既有 state 之后）。
      var tabGuardState = useState({ sessionId: props.sessionId, gen: 0 });
      var tabGuard = makeTabSessionGuard(props, tabGuardState[0]);
      tabGuard.track(); // 每次渲染同步：会话一换，在途响应即刻过期
      // S4 列表③：专题页 topic 列表前端分页页码（每页 10 条；搜索/排序后切片）。
      var topicsPageState = useState(1);
      var topicsPage = topicsPageState[0];
      var setTopicsPage = topicsPageState[1];
      // F7：只读态（另一实例在写）写按钮置灰。
      var ro = props.readOnly === true;
      // F4：时间线跳转目标（面板级 ref 传入；type 必须是 topic）。
      var focusTarget = props.focusTarget && props.focusTarget.type === "topic" ? props.focusTarget : null;
      // P1-3（详情串卡）：opened 的镜像 ref + 读请求在途序号。ref 在渲染体同步、
      // openTopic 切换时立即同步（不等下一轮渲染），readTopic 的响应回来时用它
      // 判断「发起时的专题是否还是当前专题」。
      var openedRef = useRef(opened);
      openedRef.current = opened;
      var detailReqSeqRef = useRef(0);

      var load = async function () {
        var origin = tabGuard.mark();
        setBusy(true);
        setError(null);
        try {
          var result = await props.dsh.call("executeTool", props.sessionId, { name: "memory_list_topics", args: {} });
          if (tabGuard.isStale(origin)) return; // P1-2：会话已切换，丢弃旧响应
          setTopics(Array.isArray(result && result.topics) ? result.topics : []);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setTopics(null);
          // C6（审计 P2-6）：与其他 tab 统一口径——会话级不可用交面板层缓存
          // （props.onSessionUnavailable），不重复吃同一条错误、不挂原始 ErrorBox。
          if (!reportSessionUnavailable(e, props, setError)) setError(e);
        } finally {
          // 过期请求不动 busy（新一轮 load 已接管 busy 的收尾）
          if (!tabGuard.isStale(origin)) setBusy(false);
        }
      };
      useEffect(function () { load(); }, [props.sessionId]);

      // F4 时间线跳转：目标主题在列表里 → 自动展开（列表到货后 deps 重跑再展开）；
      // 不在列表（已删 / 已归档）→ 只降级提示，不报错、不发必然失败的 RPC。
      // 跳转目标消费一次（consumed 标记，审查 P3①）：同一 seq 只处理一次，用户
      // 收起主题后再刷新列表不会被重新展开；列表未到货（topics 非数组）不消费。
      var consumedJumpSeq = useRef(null);
      useEffect(function () {
        if (!focusTarget || consumedJumpSeq.current === focusTarget.seq) return;
        if (!Array.isArray(topics)) return;
        consumedJumpSeq.current = focusTarget.seq;
        var found = topics.some(function (row) { return String(row && row.key) === focusTarget.id; });
        if (found && opened !== focusTarget.id) openTopic(focusTarget.id);
      }, [focusTarget && focusTarget.seq, topics]);
      var jumpConsumed = Boolean(focusTarget && consumedJumpSeq.current === focusTarget.seq);
      var focusMiss = Boolean(focusTarget && !jumpConsumed && Array.isArray(topics)
        && !topics.some(function (row) { return String(row && row.key) === focusTarget.id; }));

      var readTopic = async function (key) {
        // P1-3：发请求时记下在途序号；响应回来时若用户已切到别的专题（opened 变了）
        // 或已有更新的读请求在途，整包丢弃——不 setDetail、不 setDetailError，
        // 杜绝「点 A 立刻点 B，A 的响应晚到覆盖 B 的详情」。
        var mySeq = detailReqSeqRef.current + 1;
        detailReqSeqRef.current = mySeq;
        var isLatest = function () { return detailReqSeqRef.current === mySeq; };
        setDetailBusy(true);
        setDetailError(null);
        try {
          var result = await props.dsh.call("executeTool", props.sessionId, { name: "memory_read", args: { topic: key } });
          if (openedRef.current !== key || !isLatest()) return;
          setDetail(result);
        } catch (e) {
          if (openedRef.current !== key || !isLatest()) return;
          setDetail(null);
          // C6：详情读失败同样先过会话不可用守卫（口径与 load 一致）。
          if (!reportSessionUnavailable(e, props, setDetailError)) setDetailError(e);
        } finally {
          // 只有仍是最新一次读请求时才收 busy：过期请求不动 busy，交给在途的最新请求收尾。
          if (isLatest()) setDetailBusy(false);
        }
      };
      var openTopic = function (key) {
        if (opened === key) {
          openedRef.current = ""; // P1-3：镜像 ref 立即同步，不等下一轮渲染
          setOpened("");
          setDetail(null);
          setEditing(false);
          setDraft("");
          setSaveOk(null);
          setSaveError(null);
          return;
        }
        openedRef.current = key;
        setOpened(key);
        setDetail(null);
        setDetailError(null);
        setEditing(false);
        setDraft("");
        setSaveOk(null);
        setSaveError(null);
        readTopic(key);
      };
      var beginEdit = function () {
        if (!detail) return;
        setDraft(typeof detail.content === "string" ? detail.content : "");
        setEditing(true);
        setSaveOk(null);
        setSaveError(null);
      };
      var cancelEdit = function () { setEditing(false); setDraft(""); setSaveError(null); };
      var save = async function () {
        if (!detail) return;
        // P1-3：保存只认 opened 作为写目标。detail 是 memory_read 的响应快照，
        // 响应期间用户可能已切换专题——detail.topic 与 opened 不一致时直接不写，
        // 给中文提示，绝不把 A 专题的草稿写进 B 专题；expectedRevision 仍用 detail.revision。
        var key = opened;
        var detailTopic = detail.topic !== undefined && detail.topic !== null ? String(detail.topic) : "";
        if (detailTopic !== "" && detailTopic !== String(key)) {
          setSaveError("详情已切换，请重新打开该专题再保存");
          return;
        }
        setSaveBusy(true);
        setSaveError(null);
        setSaveOk(null);
        try {
          var args = { topic: key, content: draft };
          if (detail.revision !== undefined && detail.revision !== null) args.expectedRevision = detail.revision;
          await props.dsh.call("executeTool", props.sessionId, { name: "memory_rewrite", args: args });
          setEditing(false);
          setSaveOk("主题「" + key + "」已保存");
          await readTopic(key);
          await load();
        } catch (e) {
          // C6：保存失败也统一会话口径——会话级不可用上报面板层缓存，不上挂原始 error。
          if (!reportSessionUnavailable(e, props, setSaveError)) setSaveError(e);
        } finally {
          setSaveBusy(false);
        }
      };

      // U6：纯前端搜索（key/title/summary 子串，忽略大小写；空串显示全部）+ 排序。
      // 与整理页 rowVisible / searchQuery 同一写法口径。
      var searchQuery = String(search ?? "").trim().toLowerCase();
      var visibleTopics = Array.isArray(topics) ? topics.filter(function (row) {
        if (!searchQuery) return true;
        var hay = [row && row.key, row && row.title, row && row.summary]
          .map(function (v) { return v === undefined || v === null ? "" : String(v); })
          .join(" ")
          .toLowerCase();
        return hay.indexOf(searchQuery) !== -1;
      }) : topics;
      if (Array.isArray(visibleTopics)) {
        // 缺失日期（空串）无论升序降序都排最后；升/降序各写显式比较器，
        // 不用换参取反——那会把「缺失最后」在降序下翻转成「缺失最先」。
        var updatedDayOf = topicUpdatedDay;
        visibleTopics = visibleTopics.slice();
        if (sort === "updated-asc") visibleTopics.sort(function (a, b) {
          var da = updatedDayOf(a);
          var db = updatedDayOf(b);
          if (!da && !db) return 0;
          if (!da) return 1;
          if (!db) return -1;
          return da < db ? -1 : da > db ? 1 : 0;
        });
        else if (sort === "chars-desc") visibleTopics.sort(function (a, b) { return ((b && b.chars) ?? 0) - ((a && a.chars) ?? 0); });
        else if (sort === "title-asc") visibleTopics.sort(function (a, b) {
          var ta = String((a && a.title) || (a && a.key) || "");
          var tb = String((b && b.title) || (b && b.key) || "");
          return ta.localeCompare(tb, "zh-Hans-CN");
        });
        // 默认 updated-desc：更新时间倒序。
        else visibleTopics.sort(function (a, b) {
          var da = updatedDayOf(a);
          var db = updatedDayOf(b);
          if (!da && !db) return 0;
          if (!da) return 1;
          if (!db) return -1;
          return da < db ? 1 : da > db ? -1 : 0;
        });
      }
      var archivedStyle = { color: "var(--dsw-alias-label-tertiary)" };
      // S4 列表③：topic 列表前端分页（每页 10 条，统一页码条；搜索/排序后切片，
      // 页码越界自动钳回——筛选后列表变短不丢状态）。
      var topicsPageData = paginateRows(visibleTopics, topicsPage);

      return h("div", null,
        h("div", { className: "dshi_row", style: { marginBottom: 8 } },
          h("span", { className: "dshi_cardTitle" }, "L3 主题记忆（topic）"),
          h("button", { className: "dshi_btn", disabled: busy, onClick: load }, busy ? "刷新中…" : "刷新"),
          h("span", { style: { flex: 1 } }),
          h("span", { className: "dshi_hint" },
            topics === null ? "" : (searchQuery ? "显示 " + visibleTopics.length + "/" + topics.length + " 个主题" : "共 " + topics.length + " 个主题"))),
        h("div", { className: "dshi_hint" }, "L3 是跨会话的长期主题记忆，每条按 key 存一个文件。这里列表只显示名字和字数，点「展开」才读正文；编辑是整篇覆盖，保存走版本校验。"),
        // U6：搜索框 + 排序下拉（默认更新时间倒序），样式复用整理页的 filterBar。
        h("div", { className: "dshi_filterBar" },
          h("input", { className: "dshi_input dshi_searchInput", placeholder: "搜索：按 key / 标题 / 摘要", value: search, onChange: function (event) { setSearch(event.target.value); } }),
          h("select", { className: "dshi_select", value: sort, title: "排序方式", onChange: function (event) { setSort(event.target.value); } },
            h("option", { value: "updated-desc" }, "更新时间（新→旧）"),
            h("option", { value: "updated-asc" }, "更新时间（旧→新）"),
            h("option", { value: "chars-desc" }, "字数（多→少）"),
            h("option", { value: "title-asc" }, "标题序"))),
        ErrorBox(error),
        focusMiss ? h("div", { className: "dshi_roHint" }, "时间线跳转：主题「" + focusTarget.id + "」不在当前列表（可能已删除或已归档）。") : null,
        ro ? h("div", { className: "dshi_roHint" }, READONLY_HINT_TEXT) : null,
        busy && topics === null ? h("div", { className: "dshi_loading" }, "正在读取主题列表…") : null,
        topics !== null && topics.length === 0 ? h("div", { className: "dshi_hint" }, "这个作用域下还没有主题。") : null,
        topics !== null && topics.length > 0 && visibleTopics.length === 0 ? h("div", { className: "dshi_hint" }, "没有匹配的主题，试试调整搜索词。") : null,
        topics !== null ? h("div", null,
          h("div", { className: "dshi_items" }, topicsPageData.items.map(function (row) {
          var key = String(row.key);
          var archived = row.archived === true;
          var isOpen = opened === key;
          return h("div", { key: key, className: "dshi_item" },
            h("div", { className: "dshi_itemHead" },
              h("span", { className: "dshi_cardTitle", style: archived ? archivedStyle : undefined }, key),
              row.title ? h("span", { className: "dshi_hint", style: archived ? archivedStyle : undefined }, String(row.title)) : null,
              archived ? h("span", { className: "dshi_badge dshi_badgeWarn" }, "已归档") : null,
              h("span", { style: { flex: 1 } }),
              h("span", { className: "dshi_hint", title: "更新时间" }, topicUpdatedDay(row) || "—"),
              h("span", { className: "dshi_mono" }, (row.chars ?? 0) + " 字符"),
              h("button", { className: "dshi_btn", onClick: function () { openTopic(key); } }, isOpen ? "收起" : "展开")),
            isOpen
              ? h("div", null,
                  row.summary ? h("div", { className: "dshi_hint", style: archived ? archivedStyle : undefined }, String(row.summary)) : null,
                  detailBusy ? h("div", { className: "dshi_loading" }, "正在读取正文…") : null,
                  ErrorBox(detailError),
                  detail ? h("div", null,
                    h("div", { className: "dshi_row" },
                      h("span", { className: "dshi_mono", title: "完整版本号：" + String(detail.revision) }, "rev " + shortRev(detail.revision)),
                      h("span", { className: "dshi_hint" }, (detail.bytes ?? 0) + " 字节"),
                      detail.truncated ? h("span", { className: "dshi_badge dshi_badgeWarn" }, "正文过长，已截断") : null,
                      h("span", { style: { flex: 1 } }),
                      editing
                        ? h(fragment, null,
                            h("button", { className: "dshi_btn dshi_btnPrimary", disabled: saveBusy || ro, onClick: save }, saveBusy ? "保存中…" : "保存"),
                            h("button", { className: "dshi_btn", disabled: saveBusy, onClick: cancelEdit }, "取消"))
                        : h("button", { className: "dshi_btn", disabled: ro, onClick: beginEdit }, "编辑")),
                    saveOk ? h("div", { className: "dshi_ok" }, saveOk) : null,
                    ErrorBox(saveError),
                    editing
                      ? h("textarea", {
                          className: "dshi_textarea",
                          style: { minHeight: 220 },
                          value: draft,
                          onChange: function (event) { setDraft(event.target.value); }
                        })
                      : h("pre", { className: "dshi_pre" }, String(detail.content ?? "")))
                  : null)
              : null);
          })),
          pageBar(topicsPageData.page, topicsPageData.totalPages, setTopicsPage, busy)) : null);
    }

    // ── 0.5 批次 13 · s2：设置页四个子页（预算 / 温度 / 闪回卡片 / 向量召回）──
    // 只做页内重组：tab id 仍 budgets、tab 名仍「记忆预算」、不新增 RPC。
    // 自动整理随新版建议页迁入设置。旧面板继续从原位置进入。
    var SETTINGS_SUBPAGE_IDS = ["general", "budget", "auto", "temp", "spark", "recall", "danger"];
    var SETTINGS_SUBPAGE_LABELS = { general:"常规", budget: "预算", auto: "自动整理", temp: "温度", spark: "闪回卡片", recall: "向量召回", danger: "数据与卸载" };
    // 子页头（与页签同一套配色）：一句话说清这页管什么，避免每页开头都是一张裸卡片。
    var SETTINGS_SUBPAGE_META = {
      budget: ["预算", "人设卡上限 · 记忆核心水位"],
      auto: ["自动整理", "根据记忆的使用情况归档或恢复专题"],
      temp: ["热度参数", "专题多久变冷，怎样重新变热"],
      spark: ["闪回卡片", "在对话中自动带上相关记忆"],
      recall: ["向量召回", "模型、缓存与索引"],
      danger: ["数据与卸载", "只碰插件自己的数据目录"]
    };
    function settingsHead(id) {
      var meta = SETTINGS_SUBPAGE_META[id] || [SETTINGS_SUBPAGE_LABELS[id] || id, ""];
      return h("div", { className: "dshi_settingsHead", "data-role": "settings-head-" + id },
        h("span", { className: "dshi_settingsHeadTitle" }, meta[0]),
        meta[1] !== "" ? h("span", { className: "dshi_settingsHeadSub" }, meta[1]) : null);
    }
    function settingsPageOf(id) {
      var key = String(id == null ? "" : id);
      for (var i = 0; i < SETTINGS_SUBPAGE_IDS.length; i += 1) {
        if (SETTINGS_SUBPAGE_IDS[i] === key) return key;
      }
      return "budget";
    }

    // 审计和自动整理沿用既有参数名。设置表单使用面向用户的说明。
    var TEMPERATURE_LABELS = {
      s0Days: "新主题半衰期（天）",
      sMaxDays: "半衰期上限（天）",
      consolidateGain: "巩固增益",
      readAlpha: "读取加热系数",
      updatedFloor: "改动后保底温度",
      readDedupHours: "去重窗口（小时）",
      coolThreshold: "冷却线",
      restoreThreshold: "恢复线",
      minCooldownDays: "最短冷却天数",
      minRestoreGraceDays: "恢复后保护期（天）",
      maxOpsPerRun: "每轮最多执行（条）",
      evaluateEveryHours: "评估周期（小时）"
    };

    const heatFields = {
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
    const heatTiers = ["active","cool","cold","frozen"];
    const heatNames = { active:"热", cool:"温", cold:"冷", frozen:"冻结" };
    const heatColors = ["#e34234","#efa423","#26a48c","#8278d4"];
    function heatBar(label, parts, caption) {
      return h("div", { key:label, style:{display:"grid",gridTemplateColumns:"4em 1fr",alignItems:"center",gap:"4px 10px"} },
        h("strong",null,label),
        h("div",{ "aria-hidden":true, style:{display:"flex",height:10,gap:0,borderRadius:5,overflow:"hidden"} },
          parts.map((n,i) => h("span",{key:i,style:{flex:n,background:heatColors[i]}}))),
        h("span",{className:"dshi_hint",style:{gridColumn:"2"}},caption));
    }
    // 无读写示例只用自然衰减公式。实际专题始终交由服务端用完整活动记录回放。
    function idleTimeline(label, params) {
      const crossing = score => params.s0Days * Math.log2(100 / score);
      const warm = crossing(params.restoreThreshold), cold = crossing(params.coolThreshold);
      const edges = [0, warm, cold, crossing(10), Infinity].map(n => Math.min(n, 90));
      const days = Math.floor(cold + 1e-9) + 1;
      return heatBar(label, edges.slice(1).map((n,i) => n - edges[i]),
        "满 " + days + " 天时首次低于冷却线 · 30 天后 " + (100 * 2 ** (-30 / params.s0Days)).toFixed(1) + " 分");
    }
    function heatDistribution(label, tiers) {
      if (!tiers) return null;
      const counts = heatTiers.map(k => tiers[k] || 0);
      return heatBar(label, counts, heatTiers.map((k,i) => heatNames[k] + " " + counts[i]).join(" · "));
    }
    function heatValidation(params, specs, gap) {
      for (const key of Object.keys(specs || {})) {
        const { min,max,integer } = specs[key], n = params[key];
        if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n)))
          return "请将「" + heatFields[key][0] + "」设为 " + min + " 到 " + max + " 之间的" + (integer ? "整数。" : "数值。");
      }
      if (params.sMaxDays <= params.s0Days) return "降温时间上限必须大于新专题降到一半所需的天数。";
      if (params.restoreThreshold < params.coolThreshold + gap) return "恢复线至少要比冷却线高 " + gap + " 分，请将恢复线调至 " + (params.coolThreshold + gap) + " 分或更高。";
      if (params.minRestoreGraceDays > params.minCooldownDays) return "恢复后保护期不能长于归档前观察期。";
    }

    // ── U2 预算页重写（标杆页，其他页对齐它的标准） ─────────────────────────
    // - 命名三层分离：界面名主位；技术名只留在 tooltip（title）里；
    //   机制说明一律写成后果描述（例：超过这个长度就不再接受新增内容，只能删减）。
    // - 占比字段改水位：softRatio / hardRatio 不再直接编辑，改为字符数水位滑杆 +
    //   联动显示；软水位不得越过硬水位，互相钳制。
    // - 顶部实时预览条：当前占用 ─ 软水位 · 硬闸 · 硬顶，随任何字段修改实时变化；
    //   占用取 getStatus 返回的真实 occupancy（l1Chars），不写死示例值。
    // - 按人设卡（L0）/ 记忆核心（L1）/ 闪回卡片（L2）三组分组卡片，组头一句话介绍。
    // - 已修改字段标「已修改」徽章 + 单字段恢复默认；越界就地中文提示并禁用保存。
    // - targetChars 不在界面出现（D3：保留 schema、界面隐藏）；但它必须是
    //   softChars ≤ targetChars < hardChars 的合法值，所以随三个可调字段一起
    //   被收敛进区间（clampCoreWater），并在保存时写回——否则把硬顶调小到
    //   targetChars 以下时，保存会被一个界面上看不见的字段挡住（P1 修复点）。
    //   保存时把旧 ratio 字段清掉，避免双源真相。
    // - 层号纠错（U0）：记忆核心是 L1、人设卡是 L0（对齐状态页 686-687 行写法）。

    // 出厂默认值：与 src/core/config.mjs DEFAULT_CONFIG 一致；水位按
    // hardCapChars × ratio 四舍五入派生（与 src/plugin/config.mjs derivedWaterDefaults
    // 同一派生式）。浏览器 bundle 无构建步骤、拿不到服务端模块，只能在此落常数，
    // 改动 DEFAULT_CONFIG 时必须同步这里。
    var BUDGET_FACTORY_DEFAULTS = {
      core: { targetChars: 8000, hardCapChars: 10000, softChars: 7500, hardChars: 9000 },
      persona: { maxChars: 12000 },
      spark: { maxChars: 600, inlineMaxChars: 100, maxCards: 5, seedCount: 3, linkCount: 2 }
    };

    // 字段元数据：label=界面名（主位）；tech=技术名（进 tooltip）；hint=后果描述。
    // 上限与 src/plugin/config.mjs BUDGET_CEILINGS 保持一致。
    var BUDGET_FIELD_META = {
      "core.hardCapChars": {
        kind: "integer",
        label: "硬顶",
        tech: "core.hardCapChars",
        hint: "无论如何不能越过的总长度上限"
      },
      "persona.maxChars": {
        kind: "integer",
        // 与服务端 BUDGET_CEILINGS.persona.maxChars 保持一致（默认 12000）。
        max: 60000,
        label: "人设卡最大字符数",
        tech: "persona.maxChars（上限 60000）",
        hint: "人设卡正文超过这个长度，写入会被拒绝"
      },
      "spark.maxChars": {
        kind: "integer",
        max: 600,
        label: "单次投递长度上限",
        tech: "spark.maxChars（上限 600）",
        hint: "每轮附带的文字总量，包括卡片标题和来源。"
      },
      "spark.inlineMaxChars": {
        kind: "integer",
        max: 100,
        label: "直接带全文的门槛",
        tech: "spark.inlineMaxChars（上限 100）",
        hint: "正文超过这个字数时，只带摘要和卡片编号。"
      },
      "spark.maxCards": {
        kind: "integer",
        max: 5,
        label: "单次最多卡片数",
        tech: "spark.maxCards（上限 5）",
        hint: "每轮带给模型的卡片总数上限。"
      },
      "spark.seedCount": {
        kind: "integer",
        max: 3,
        label: "召回种子数",
        tech: "spark.seedCount（上限 3）",
        hint: "直接匹配对话内容的卡片数量上限。"
      },
      "spark.linkCount": {
        kind: "integer",
        max: 2,
        label: "关联链接数",
        tech: "spark.linkCount（上限 2）",
        hint: "从直接匹配的卡片出发，最多再带几张相连的卡片。"
      }
    };

    // 软/硬/目标三者一致性收敛：硬 < 硬顶、软 ≤ 硬、目标 ∈ [软, 硬-1]。
    // 界面只有硬顶/软水位/硬水位三个可调字段，而服务端 validateConfig 要求
    // softAt ≤ targetChars < hardAt < cap——隐藏的 targetChars 必须跟着水位走，
    // 不能反过来当用户改不动的硬约束。非整数的中间态直接跳过，交给校验报错。
    function clampCoreWater(core) {
      var next = assign({}, core);
      var cap = next.hardCapChars;
      if (Number.isInteger(cap) && cap > 0) {
        if (!Number.isInteger(next.hardChars) || next.hardChars > cap - 1) next.hardChars = cap - 1;
        // 软水位跟随时要留出「严格小于」这一格：钳到相等只会立刻触发
        // 「软水位必须小于硬水位」，等于把用户按在一个必然被拒的状态上。
        if (Number.isInteger(next.softChars) && Number.isInteger(next.hardChars)
          && next.softChars > next.hardChars - 1) next.softChars = Math.max(1, next.hardChars - 1);
      }
      if (Number.isInteger(next.softChars) && Number.isInteger(next.hardChars) && next.hardChars > next.softChars) {
        if (!Number.isInteger(next.targetChars) || next.targetChars < next.softChars) next.targetChars = next.softChars;
        if (next.targetChars > next.hardChars - 1) next.targetChars = next.hardChars - 1;
      }
      return next;
    }

    // 从宿主快照 value.budgets 提取可编辑草稿。老配置只有 ratio 时按
    // hardCapChars × ratio 四舍五入换算成水位（与服务端 normalizePluginConfig 同式）。
    function extractBudgetDraft(budgets) {
      var defaults = BUDGET_FACTORY_DEFAULTS;
      var core = budgets && budgets.core ? budgets.core : {};
      var persona = budgets && budgets.persona ? budgets.persona : {};
      var spark = budgets && budgets.spark ? budgets.spark : {};
      var cap = typeof core.hardCapChars === "number" ? core.hardCapChars : defaults.core.hardCapChars;
      var soft = typeof core.softChars === "number"
        ? core.softChars
        : (typeof core.softRatio === "number" ? Math.round(cap * core.softRatio) : defaults.core.softChars);
      var hard = typeof core.hardChars === "number"
        ? core.hardChars
        : (typeof core.hardRatio === "number" ? Math.round(cap * core.hardRatio) : defaults.core.hardChars);
      return {
        core: clampCoreWater({
          hardCapChars: cap,
          softChars: soft,
          hardChars: hard,
          // 不渲染、不直接编辑；快照缺该字段时回落工厂默认值，否则区间校验/
          // 收敛整段被跳过、滑杆能拉出必然被服务端拒绝的组合。
          targetChars: typeof core.targetChars === "number"
            ? core.targetChars
            : (defaults.core && typeof defaults.core.targetChars === "number" ? defaults.core.targetChars : null)
        }),
        persona: { maxChars: typeof persona.maxChars === "number" ? persona.maxChars : undefined },
        spark: {
          maxChars: typeof spark.maxChars === "number" ? spark.maxChars : undefined,
          inlineMaxChars: typeof spark.inlineMaxChars === "number" ? spark.inlineMaxChars : undefined,
          maxCards: typeof spark.maxCards === "number" ? spark.maxCards : undefined,
          seedCount: typeof spark.seedCount === "number" ? spark.seedCount : undefined,
          linkCount: typeof spark.linkCount === "number" ? spark.linkCount : undefined
        }
      };
    }

    // 改一个字段后返回新草稿；软/硬水位互相钳制：软 ≤ 硬 < 硬顶。
    function setBudgetDraftValue(currentDraft, path, fieldValue) {
      var parts = path.split(".");
      var next = {
        core: assign({}, currentDraft.core),
        persona: assign({}, currentDraft.persona),
        spark: assign({}, currentDraft.spark)
      };
      next[parts[0]][parts[1]] = fieldValue;
      // 硬顶/软/硬任一变动都把三者（含隐藏的 targetChars）重新收敛到合法区间。
      next.core = clampCoreWater(next.core);
      return next;
    }

    // 越界校验：全部中文文案、按字段就地提示；保存按钮据此禁用。
    function budgetDraftFieldErrors(draft) {
      var errors = {};
      var core = draft.core;
      if (!Number.isInteger(core.hardCapChars) || core.hardCapChars <= 0) {
        errors["core.hardCapChars"] = "硬顶必须是正整数。";
      } else {
        if (!Number.isInteger(core.softChars) || core.softChars < 1) {
          errors["core.softChars"] = "软水位至少为 1 字符（填 0 会被换算成 0 比例，加载时直接拒绝）。";
        }
        if (!Number.isInteger(core.hardChars) || core.hardChars < 2) {
          errors["core.hardChars"] = "硬水位至少为 2 字符（必须严格大于软水位）。";
        }
        if (errors["core.softChars"] === undefined && errors["core.hardChars"] === undefined) {
          if (core.softChars >= core.hardChars) {
            errors["core.softChars"] = "软水位（" + core.softChars + " 字符）必须小于硬水位（" + core.hardChars + " 字符）：相等会导致加载校验失败。";
          }
          if (core.hardChars >= core.hardCapChars) {
            errors["core.hardChars"] = "硬水位（" + core.hardChars + " 字符）必须小于硬顶（" + core.hardCapChars + " 字符）：硬闸之上要保留超限判定的空间。";
          }
        }
      }
      // 文案一律点名界面上看得见的中文字段名：面板里没有的技术名（如隐藏的
      // targetChars）不得出现在用户要读的错误里。
      var labelOf = function (path) {
        return BUDGET_FIELD_META[path] && BUDGET_FIELD_META[path].label ? BUDGET_FIELD_META[path].label : path;
      };
      if (!Number.isInteger(draft.persona.maxChars) || draft.persona.maxChars <= 0) {
        errors["persona.maxChars"] = labelOf("persona.maxChars") + "必须是正整数。";
      } else if (draft.persona.maxChars > 60000) {
        errors["persona.maxChars"] = labelOf("persona.maxChars") + "超过上限 60000。";
      }
      var sparkRules = [["maxChars", 600], ["inlineMaxChars", 100], ["maxCards", 5], ["seedCount", 3], ["linkCount", 2]];
      for (var i = 0; i < sparkRules.length; i++) {
        var key = sparkRules[i][0];
        var max = sparkRules[i][1];
        var v = draft.spark[key];
        if (!Number.isInteger(v) || v <= 0) errors["spark." + key] = labelOf("spark." + key) + "必须是正整数。";
        else if (v > max) errors["spark." + key] = labelOf("spark." + key) + "超过上限 " + max + "。";
      }
      if (Number.isInteger(draft.spark.inlineMaxChars) && Number.isInteger(draft.spark.maxChars)
        && draft.spark.inlineMaxChars > draft.spark.maxChars) {
        errors["spark.inlineMaxChars"] = "直接带全文的门槛不能超过单次投递长度上限。";
      }
      if (Number.isInteger(draft.spark.seedCount) && Number.isInteger(draft.spark.linkCount) && Number.isInteger(draft.spark.maxCards)
        && draft.spark.seedCount + draft.spark.linkCount > draft.spark.maxCards) {
        errors["spark.seedCount"] = "召回种子数 + 关联链接数（" + (draft.spark.seedCount + draft.spark.linkCount) + "）不能超过单次最多卡片数（" + draft.spark.maxCards + "）。";
      }
      return errors;
    }

    // 顶部实时预览条：当前占用 ─ 软水位 · 硬闸 · 硬顶。占用是真实数据
    // （getStatus occupancy.l1Chars），水位随草稿实时变化；占用颜色随水位分档
    // （安全绿 / 警告黄 / 危险红，只用 token）。
    function budgetPreviewBar(draft, occupancy) {
      var cap = draft.core.hardCapChars;
      var soft = draft.core.softChars;
      var hard = draft.core.hardChars;
      var used = occupancy && typeof occupancy.chars === "number" ? occupancy.chars : null;
      var pct = function (v) {
        return Number.isInteger(cap) && cap > 0 ? Math.max(0, Math.min(100, (v / cap) * 100)) : 0;
      };
      var level = used === null || !Number.isInteger(soft) || !Number.isInteger(hard)
        ? null
        : (used >= hard ? "danger" : used >= soft ? "warn" : "safe");
      var fillColor = level === "danger"
        ? "var(--dshi-danger)"
        : (level === "warn" ? "var(--dshi-warn)" : "var(--dshi-safe)");
      return h("div", { className: "dshi_preview", "data-role": "budget-occupancy" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "当前占用"),
          h("span", { className: "dshi_hint" },
            used === null
              ? "占用数据不可用（未取到 getStatus 的 occupancy；切换会话或刷新后重试）"
              : "记忆核心已用 " + used + " / " + cap + " 字符")),
        // 占用条四色（全部走 token）：绿=已用（按占用分档）、橙=软水位、红=硬阀、
        // 灰=硬顶（右上角的边界刻度，硬顶本身不可调整到占用之上）。
        h("div", { className: "dshi_track" },
          used !== null ? h("div", { className: "dshi_trackFill", "data-role": "budget-occupancy-fill", style: { width: pct(used) + "%", background: fillColor } }) : null,
          Number.isInteger(soft) ? h("div", { className: "dshi_trackMark", "data-role": "budget-occupancy-soft", style: { left: pct(soft) + "%", background: "var(--dshi-warn)" }, title: "软水位 " + soft + " 字符" }) : null,
          Number.isInteger(hard) ? h("div", { className: "dshi_trackMark", "data-role": "budget-occupancy-hard", style: { left: pct(hard) + "%", background: "var(--dshi-danger)" }, title: "硬闸 " + hard + " 字符" }) : null,
          h("div", { className: "dshi_trackMark", "data-role": "budget-occupancy-cap", style: { right: 0, background: "var(--dshi-text-dim)" }, title: "硬顶 " + (Number.isInteger(cap) ? cap : "—") + " 字符（不可越过）" })),
        h("div", { className: "dshi_trackLegend" },
          "软水位 " + soft, "·", "硬闸 " + hard, "·", "硬顶 " + cap,
          level === "warn" ? "—— 已过软水位：新增内容开始被压缩着写" : null,
          level === "danger" ? "—— 已过硬闸：只减不增" : null));
    }

    // #0cf9c4 / 0.5.2：「设置 → 数据与卸载」的侧边栏入口开关。
    // 真值来自宿主设置快照的 ui.sidebarEntry（src/plugin/config.mjs 已整块标记
    // volatile，快照里才有这个键）；写值走与温度/遗忘同一条 CAS 通道，成功后立即
    // 重同步侧边栏槽位（slots disposer，运行时增删，不用重启 DSH）。
    // 自带 hooks（忙态/错误/一次性反馈），不借用 BudgetsTab 与 StatusTab 的 state
    // 下标——那两处的顺序被既有测试冻结，本卡只能追加在它们之后渲染。
    function SidebarEntryPanel(props) {
      var readOnly = Boolean(props.readOnly);
      var dsh = props.dsh;
      var scope = null;
      try {
        scope = dsh && typeof dsh.configScope === "function" ? dsh.configScope() : undefined;
      } catch (scopeError) { scope = undefined; }
      var snapState = useState(null);
      var snapshot = snapState[0];
      var setSnapshot = snapState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var doneState = useState(null);
      var done = doneState[0];
      var setDone = doneState[1];
      var readSnapshot = function () {
        try {
          return scope && typeof scope.getSnapshot === "function" ? scope.getSnapshot() : null;
        } catch (snapError) { return null; }
      };
      useEffect(function () {
        setSnapshot(readSnapshot());
        if (!scope || typeof scope.subscribe !== "function") return undefined;
        var unsub = null;
        try {
          unsub = scope.subscribe(function () { setSnapshot(readSnapshot()); });
        } catch (subscribeError) {
          setError({ code: "ui/scope", message: "订阅设置变化失败：" + ((subscribeError && subscribeError.message) || String(subscribeError)) });
        }
        return typeof unsub === "function" ? unsub : undefined;
      }, []);
      var live = snapshot || readSnapshot();
      var ready = Boolean(live && live.status === "ready");
      var enabled = sidebarEntryFlagOfSnapshot(live);
      var toggle = async function () {
        if (busy || readOnly) return;
        setBusy(true);
        setError(null);
        setDone(null);
        var next = !enabled;
        try {
          var written = await writeSidebarEntryFlag(scope, next);
          if (written !== next) {
            // 写成功但回读值对不上：不假装已生效，把两个值都摆出来。
            setError({
              code: "shiori/ui-sidebar-entry-unconfirmed",
              message: "写入未确认生效：回读 ui.sidebarEntry=" + String(written) + "（期望 " + String(next) + "）。请重新打开本页核对。",
            });
            return;
          }
          var applied = dsh && dsh.sidebarEntry && typeof dsh.sidebarEntry.refresh === "function"
            ? dsh.sidebarEntry.refresh()
            : null;
          if (applied && applied.error) {
            setError(applied.error);
            return;
          }
          setDone(next ? "已开启：侧边栏「记忆」入口已出现。" : "已关闭：侧边栏「记忆」入口已移除。");
        } catch (writeError) {
          setError({ code: (writeError && writeError.code) || "shiori/ui-sidebar-entry", message: (writeError && writeError.message) || String(writeError) });
        } finally {
          setBusy(false);
        }
      };
      return h("div", { className: "dshi_card", "data-role": "sidebar-entry-card" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "侧边栏入口"),
          h("span", {
            className: "dshi_badge" + (enabled ? "" : " dshi_badgeDim"),
            "data-role": "sidebar-entry-state",
          }, enabled ? "已开启" : "已关闭")),
        h("div", { className: "dshi_hint" },
          "开启后宿主侧边栏出现「记忆」图标，点它直接打开本面板；关闭后图标消失。切换立即生效，不用重启 DSH。"),
        h("div", { className: "dshi_hint" },
          "开关值存在插件配置 ui.sidebarEntry（宿主设置层随 profile 持久化，重启后保留）；默认关闭。"),
        ready
          ? h("div", { className: "dshi_row" },
            h("button", {
              className: "dshi_btn",
              type: "button",
              "data-role": "sidebar-entry-toggle",
              disabled: busy || readOnly,
              title: readOnly ? "当前访问为只读，不能调整侧边栏入口" : undefined,
              onClick: toggle,
            }, busy ? "切换中…" : enabled ? "关闭侧边栏入口" : "开启侧边栏入口"))
          : h("div", { className: "dshi_hint", "data-role": "sidebar-entry-unavailable" },
            "设置命名空间不可用（快照 status=" + String(snapshot && snapshot.status) + "）：暂时无法读取或改写这个开关。"),
        done ? h("div", { className: "dshi_ok", "data-role": "sidebar-entry-done" }, done) : null,
        ErrorBox(error));
    }

    function SparkSwitch(props) {
      const {scope,value,snapshot,setSnapshot} = props;
      const [sparkWrite, setSparkWrite] = useState({});
      const sparkEnabled = value?.l2?.enabled ?? !!props.l2;
      const sparkPending = typeof props.l2 === "boolean" && sparkEnabled !== props.l2;
      async function toggleSpark() {
        if (!value || props.readOnly || sparkWrite.busy) return;
        setSparkWrite({ busy: true });
        try {
          await scope.mutate([{ op: "set", path: ["l2", "enabled"], value: !sparkEnabled }], snapshot.revision);
          const latest = scope.getSnapshot();
          setSnapshot(latest);
          if (latest?.status !== "ready" || latest.value?.l2?.enabled !== !sparkEnabled)
            throw new Error("未能确认开关状态。");
          setSparkWrite({ saved: true });
        } catch (e) {
          setSparkWrite({ error: "保存失败，请重新打开设置核对。" + (e?.message || "") });
        }
      }
      return (
        h("div", { className: "dshi_card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "自动投递闪回卡片"),
            h("button", { type: "button", role: "switch", "aria-checked": sparkEnabled,
              "aria-label": "自动投递闪回卡片", "data-role": "spark-toggle",
              className: "dshi_btn", style:{display:"inline-flex",alignItems:"center",gap:8},
              disabled: !value || !!props.readOnly || !!sparkWrite.busy || typeof scope.mutate !== "function",
              onClick: toggleSpark },
              h("span", { "aria-hidden":true, style:{width:32,height:18,borderRadius:12,padding:2,
                background:sparkEnabled ? "#df352a" : "#898683",boxSizing:"border-box"} },
                h("span",{style:{display:"block",width:14,height:14,borderRadius:8,background:"white",
                  marginLeft:sparkEnabled ? 14 : 0}})),
              sparkWrite.busy ? "保存中…" : sparkEnabled ? "已开启" : "已关闭")),
          h("div", { className: "dshi_hint" }, "开启后会根据对话内容挑选相关卡片。关闭不会删除已有卡片。开关单独保存。"),
          sparkPending ? h("div", { className: "dshi_warn", "data-role": "spark-restart" },
            "设置已保存。当前仍" + (props.l2 ? "在投递" : "未投递") + "，重启 DSH 后" + (sparkEnabled ? "开启。" : "关闭。"))
            : sparkWrite.saved ? h("div", { className: "dshi_ok" }, "开关已保存。") : null,
          sparkWrite.error ? h("div", { className: "dshi_error" }, sparkWrite.error) : null));
    }

    function BudgetsTab(props) {
      var scope = props.dsh.configScope();
      var state = useState(null);
      var snapshot = state[0];
      var setSnapshot = state[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var okState = useState(null);
      var okText = okState[0];
      var setOk = okState[1];
      // 编辑草稿：null=尚未改动（展示层直接用快照换算），一旦修改即持有整份草稿。
      var draftState = useState(null);
      var draftEdits = draftState[0];
      var setDraftEdits = draftState[1];
      // 真实占用（getStatus occupancy.l1Chars）；{chars:null}=不可用，如实显示。
      var occupancyState = useState(null);
      var occupancy = occupancyState[0];
      var setOccupancy = occupancyState[1];
      // ── 0.5 批次 4 · B 线：「记忆整理」热度参数（新 state 一律追加在既有 state
      // 之后，老测试预置的 states 下标不变）──
      // tempInfo = getTemperatureSettings 回包 {error,data}；tempEdits = 用户改动的
      // 部分 12 项；tempPreview = simulateTemperature 回包 {loading,error,data}；
      // tempSave = 保存/审计的忙态与一次性反馈。
      var tempInfoState = useState(null);
      var tempInfo = tempInfoState[0];
      var setTempInfo = tempInfoState[1];
      var tempEditsState = useState(null);
      var tempEdits = tempEditsState[0];
      var setTempEdits = tempEditsState[1];
      var tempPreviewState = useState(null);
      var tempPreview = tempPreviewState[0];
      var setTempPreview = tempPreviewState[1];
      var tempSaveState = useState(null);
      var tempSave = tempSaveState[0];
      var setTempSave = tempSaveState[1];
      // 0.5 批次 13 · s2：当前子页（组件本地 state，重渲染不丢；未知值由
      // settingsPageOf 回落预算页）。新 state 一律追加在既有 state 之后。
      var settingsPageState = useState(props.initial || "budget");
      var settingsPageRaw = settingsPageState[0];
      var setSettingsPageRaw = settingsPageState[1];
      var settingsPage = props.embedded ? settingsPageOf(props.initial) : settingsPageOf(settingsPageRaw);
      const previewRequest = useRef(0);
      const fieldGrid = { gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,275px),1fr))", gap: "18px 24px" };
      // S2-3：「工作区默认卡」编辑已移到壳条顶部选择器区（与「选工作区」「选会话」
      // 同一水平行），本页不再持有 persona 相关 state。老测试预置的 states[0..4]
      // 下标不变。
      useEffect(function () {
        try {
          setSnapshot(scope ? scope.getSnapshot() : null);
        } catch (e) {
          // C5（审计 P2-5）：第三方 dsh 的 rejection 可能是字符串或无 message 的对象，
          // 直接拼 e.message 会把字面量 undefined 上屏；回落 String(e)，与本仓既有的
          // (e && e.message) || String(e) 防御写法同口径。
          setError({ code: "ui/scope", message: "读取设置命名空间失败：" + ((e && e.message) || String(e)) });
        }
      }, []);
      useEffect(function () {
        var cancelled = false;
        props.dsh.call("getStatus", props.sessionId, {}).then(function (status) {
          if (cancelled) return;
          var occ = status && status.occupancy && typeof status.occupancy === "object" ? status.occupancy : null;
          setOccupancy({ chars: occ && typeof occ.l1Chars === "number" ? occ.l1Chars : null });
        }, function () {
          if (!cancelled) setOccupancy({ chars: null });
        });
        return function () { cancelled = true; };
      }, [props.sessionId]);
      // 0.5 批次 4 · B 线：热度参数只读视图（当前值/默认值/规格/交叉校验/审计）。
      useEffect(function () {
        var cancelled = false;
        props.dsh.call("getTemperatureSettings", props.sessionId, {}).then(function (dto) {
          if (!cancelled) setTempInfo({ error: null, data: dto });
        }, function (e) {
          if (!cancelled) setTempInfo({ error: e || { message: "读取热度参数失败" }, data: null });
        });
        return function () { cancelled = true; };
      }, [props.sessionId]);
      if (!scope) {
        return h("div", { className: "dshi_error" }, "[shiori/ui-unsupported] configForms 服务不可用：无法提供原生预算配置界面（工具模式仍可用）。");
      }
      var value = snapshot && snapshot.status === "ready" ? snapshot.value : null;
      // 展示用草稿：用户改过的字段优先，其余取快照换算值（老配置只有 ratio 时
      // 按 hardCapChars × ratio 换算成水位）。
      var snapshotDraft = value ? extractBudgetDraft(value.budgets) : null;
      // snapshotDraft 为空时忽略残留草稿（切会话 / 快照暂不可用时两者可能不同步，
      // 直接展开 null 会白屏）。
      var draft = draftEdits && snapshotDraft
        ? { core: assign({}, snapshotDraft.core, draftEdits.core), persona: assign({}, snapshotDraft.persona, draftEdits.persona), spark: assign({}, snapshotDraft.spark, draftEdits.spark) }
        : snapshotDraft;
      var fieldErrors = draft ? budgetDraftFieldErrors(draft) : {};
      var errorCount = Object.keys(fieldErrors).length;
      var change = function (path, fieldValue) {
        if (props.readOnly) return;
        var base = draft || snapshotDraft;
        if (!base) return;
        setDraftEdits(setBudgetDraftValue(base, path, fieldValue));
      };
      var resetField = function (path) {
        var parts = path.split(".");
        var factoryDefault = BUDGET_FACTORY_DEFAULTS[parts[0]] ? BUDGET_FACTORY_DEFAULTS[parts[0]][parts[1]] : undefined;
        change(path, factoryDefault);
      };
      // ── 0.5 批次 4 · B 线：「记忆整理」热度参数（12 项表单 + 预览 + 审计）─────
      // 当前值优先取宿主配置快照（scope.getSnapshot().value.temperature，与保存
      // 确认同源）；getTemperatureSettings 的 current 由服务端 liveRefs.temperature
      // 热读（已生效值），冻结的装配期 settings 只是热读失败时的兜底。
      var tempData = tempInfo && tempInfo.data ? tempInfo.data : null;
      var tempSpecs = tempData && tempData.specs && typeof tempData.specs === "object" ? tempData.specs : null;
      var tempDefaults = tempData && tempData.defaults && typeof tempData.defaults === "object" ? tempData.defaults : null;
      var tempAudit = tempData && Array.isArray(tempData.audit) ? tempData.audit : [];
      var configTemperature = value && value.temperature && typeof value.temperature === "object" ? value.temperature : null;
      var tempCurrent = configTemperature || (tempData && tempData.current) || null;
      var tempKeys = tempSpecs ? Object.keys(tempSpecs) : (tempCurrent ? Object.keys(tempCurrent) : []);
      var tempDraft = {};
      for (var tki = 0; tki < tempKeys.length; tki += 1) {
        var tk = tempKeys[tki];
        if (tempEdits && Object.prototype.hasOwnProperty.call(tempEdits, tk)) tempDraft[tk] = tempEdits[tk];
        else if (tempCurrent && Object.prototype.hasOwnProperty.call(tempCurrent, tk)) tempDraft[tk] = tempCurrent[tk];
        else if (tempDefaults) tempDraft[tk] = tempDefaults[tk];
      }
      var tempDirty = false;
      for (var tdj = 0; tdj < tempKeys.length; tdj += 1) {
        if (!tempCurrent || !Object.is(tempDraft[tempKeys[tdj]], tempCurrent[tempKeys[tdj]])) { tempDirty = true; break; }
      }
      var tempInvalid = tempPreview && tempPreview.error ? tempPreview.error : null;
      var tempNumberText = function (n) {
        return typeof n === "number" && isFinite(n) ? String(n) : "—";
      };
      var cacheTempPreview = function (params) {
        const request = ++previewRequest.current;
        const message = heatValidation(params, tempSpecs, tempData.hysteresis);
        if (message) return setTempPreview({ loading:false, error:{ message }, data:null });
        setTempPreview({ loading: true, error: null, data: null });
        return props.dsh.call("simulateTemperature", props.sessionId, { params: params }).then(function (dto) {
          if (request === previewRequest.current) setTempPreview({ loading: false, error: null, data: dto });
        }, function (e) {
          if (request === previewRequest.current) setTempPreview({ loading:false, error:{message:"暂时无法读取专题记录，请重试。"}, data:null });
        });
      };
      var changeTemp = function (tk, fieldValue) {
        if (props.readOnly) return;
        var merged = assign({}, tempEdits || {});
        merged[tk] = fieldValue;
        setTempEdits(merged);
        setTempSave(null);
        var next = assign({}, tempDraft);
        next[tk] = fieldValue;
        cacheTempPreview(next);
      };
      var resetTempDefaults = function () {
        if (props.readOnly || !tempDefaults) return;
        setTempEdits(assign({}, tempDefaults));
        setTempSave(null);
        cacheTempPreview(assign({}, tempDefaults));
      };
      // 保存顺序（任务书固定）：scope.mutate 写 ["temperature"] → 新快照确认已生效
      // → recordTemperatureChange（INVALID_STATE 最多重试 3 次、间隔 300ms）→ toast。
      // 任一步失败都如实提示，绝不「写入未确认却提示成功」。
      var saveTemperature = async function () {
        if (!scope || typeof scope.mutate !== "function") {
          setTempSave({ busy: false, error: { code: "ui/unsupported", message: "设置命名空间不可用（configForms 缺席），无法保存热度参数。" } });
          return;
        }
        if (props.readOnly || !tempDirty || !tempPreview?.data || tempInvalid || tempPreview.loading) return;
        var temperatureObject = assign({}, tempDraft);
        setTempSave({ busy: true, error: null, ok: null });
        try {
          var run = scope.mutate([{ op: "set", path: ["temperature"], value: temperatureObject }], scope.getSnapshot().revision);
          await run;
          var nextSnapshot = scope.getSnapshot();
          setSnapshot(nextSnapshot);
          var appliedValue = nextSnapshot && nextSnapshot.status === "ready" && nextSnapshot.value
            && nextSnapshot.value.temperature && typeof nextSnapshot.value.temperature === "object"
            ? nextSnapshot.value.temperature : null;
          var applied = appliedValue !== null;
          if (applied) {
            for (var ak = 0; ak < tempKeys.length; ak += 1) {
              if (!Object.is(appliedValue[tempKeys[ak]], temperatureObject[tempKeys[ak]])) { applied = false; break; }
            }
          }
          if (!applied) {
            setTempSave({ busy: false, error: { code: "ui/scope", message: "写入未确认生效——请重新打开本页核对当前值。" }, ok: null });
            return;
          }
          var operationId = "temp-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
          var sleepMs = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
          // 只有「参数尚未生效」这一类 INVALID_STATE 值得等宿主热提交后重试；
          // 优先读服务端机器可读标记 details.reason，旧版 message 子串仅作兼容兜底。
          // 审计账本 I/O 失败等同为 INVALID_STATE，但重试无用，须原样展示原因。
          var notEffectiveYet = function (e) {
            if (!e || String(e.code || "") !== "INVALID_STATE") return false;
            if (e.details && String(e.details.reason || "") === "parameters-not-effective") return true;
            return String(e.message || "").indexOf("尚未生效") >= 0;
          };
          var lastError = null;
          for (var attempt = 0; attempt < 3; attempt += 1) {
            var receipt;
            try {
              receipt = await props.dsh.call("recordTemperatureChange", props.sessionId, { params: temperatureObject, operationId: operationId });
            } catch (e) {
              lastError = e;
              if (!notEffectiveYet(e) || attempt === 2) break;
              await sleepMs(300);
              continue;
            }
            // 审计已落账：先按回执给出如实结论；刷新展示失败不得反报成审计失败。
            setTempEdits(null);
            setTempPreview(null);
            var changedCount = receipt && Array.isArray(receipt.changes) ? receipt.changes.length : 0;
            var okMessage;
            if (receipt && receipt.recorded === true) {
              okMessage = "已保存并记录审计（" + changedCount + " 项变更）。";
            } else if (receipt && receipt.replay === true) {
              okMessage = "参数已保存；本次重放既有审计，未新增审计记录。";
            } else {
              okMessage = "参数已保存；与上一条审计相比无变更，未新增审计记录。";
            }
            var refreshFailed = false;
            try {
              var refreshed = await props.dsh.call("getTemperatureSettings", props.sessionId, {});
              setTempInfo({ error: null, data: refreshed });
            } catch (e) {
              refreshFailed = true;
            }
            if (refreshFailed) {
              // 0.5-10（债 1④）：刷新失败分支的文案按回执拼——审计确实落账
              //（recorded:true）才说「参数与审计已保存」；recorded:false / replay
              // （未新增审计）只说「参数已保存」，不夸大。toast 同口径。
              var auditSaved = !!(receipt && receipt.recorded === true);
              var refreshMessage = (auditSaved ? "参数与审计已保存" : "参数已保存")
                + "；读取最新状态失败，请重新打开本页。";
              setTempSave({ busy: false, error: { code: "ui/refresh", message: refreshMessage }, ok: null });
              shioriToast("warn", (auditSaved ? "参数与审计已保存" : "参数已保存") + "，但读取最新状态失败");
            } else {
              setTempSave({ busy: false, error: null, ok: okMessage });
              shioriToast("ok", "记忆整理参数已保存");
            }
            return;
          }
          var shouldRetryHint = notEffectiveYet(lastError)
            ? "服务端尚未把新参数交给插件（INVALID_STATE）。设置本身已写入宿主配置；请等宿主热提交/重载插件后，重新打开本页再保存一次以补记审计。"
            : "保存已写入，但审计失败：" + ((lastError && lastError.message) || String(lastError));
          setTempSave({ busy: false, error: { code: (lastError && lastError.code) || "ui/audit", message: shouldRetryHint }, ok: null });
          shioriToast("error", "参数已写入，但审计未落账：" + shouldRetryHint);
        } catch (e) {
          setTempSave({ busy: false, error: e || { message: "保存失败" }, ok: null });
          shioriToast("error", "热度参数保存失败：" + ((e && e.message) || String(e)));
        }
      };
      var tempCooling = [];
      var tempRestoring = [];
      if (tempPreview && tempPreview.data && Array.isArray(tempPreview.data.transitions)) {
        for (var tti = 0; tti < tempPreview.data.transitions.length; tti += 1) {
          var transition = tempPreview.data.transitions[tti];
          if (!transition || typeof transition !== "object") continue;
          const shift = heatTiers.indexOf(transition.to) - heatTiers.indexOf(transition.from);
          if (shift > 0) tempCooling.push(transition);
          else if (shift < 0) tempRestoring.push(transition);
        }
      }
      const tempTransitionLine = t => h("div", {key:JSON.stringify([t.scopeId,t.key]), className:"dshi_item","data-role":"temperature-transition"},
        h("span",null,t.key),
        h("span",{className:"dshi_badge"},heatNames[t.from] + " → " + heatNames[t.to]),
        h("span",{className:"dshi_hint"}, t.T_from === t.T_to ? "热度未变，分界线改变" :
          "热度 " + t.T_from.toFixed(1) + " → " + t.T_to.toFixed(1)));
      // 字段行：界面名主位（技术名进 title tooltip）+ 后果描述 + 已修改徽章 +
      // 单字段恢复默认 + 就地中文错误。
      var integerField = function (path) {
        var meta = BUDGET_FIELD_META[path];
        var parts = path.split(".");
        var current = draft ? draft[parts[0]][parts[1]] : undefined;
        var original = snapshotDraft ? snapshotDraft[parts[0]][parts[1]] : undefined;
        var modified = current !== undefined && current !== original;
        // 三段式：字段名一行 → 输入框 + 恢复默认同一行 → 提示/错误各占一行。
        return h("div", { className: "dshi_fieldRow", key: path },
          h("label", { className: "dshi_label", title: meta.tech },
            meta.label,
            modified ? h("span", { className: "dshi_modBadge" }, "已修改") : null,
            h("div", { className: "dshi_controlRow" },
              h("input", {
              className: "dshi_input",
              type: "number",
              value: current === undefined || typeof current !== "number" ? "" : String(current),
              "data-path": path,
              disabled: !!props.readOnly,
              min: "0",
              max: meta.max !== undefined ? String(meta.max) : undefined,
              step: "1",
              onChange: function (event) {
                var text = String(event.target.value == null ? "" : event.target.value).trim();
                if (text === "") { change(path, undefined); return; }
                var parsed = Number(text);
                change(path, Number.isFinite(parsed) ? parsed : text);
              }
            }),
            h("button", {
              className: "dshi_btn", type: "button", title: "恢复出厂默认 " + meta.tech,
              disabled: !!props.readOnly,
              onClick: function () { resetField(path); }
            }, "恢复默认")),
            h("div", { className: "dshi_hint" }, meta.hint),
            fieldErrors[path] ? h("div", { className: "dshi_fieldError" }, fieldErrors[path]) : null));
      };
      // 水位字段行：滑杆 + 字符数联动显示；软/硬互相钳制（setBudgetDraftValue）。
      var waterField = function (key, label, tech, consequenceHint) {
        var path = "core." + key;
        var cap = draft ? draft.core.hardCapChars : 0;
        var current = draft ? draft.core[key] : undefined;
        var original = snapshotDraft ? snapshotDraft.core[key] : undefined;
        var modified = current !== undefined && current !== original;
        var other = key === "softChars" ? draft && draft.core.hardChars : draft && draft.core.softChars;
        // 滑杆边界与保存校验同口径：软 ∈ [1, 硬-1]，硬 ∈ [软+1, 硬顶-1]。
        // 隐藏的 targetChars 不再参与定界（它跟着收敛）：否则滑杆会停在一个
        // 界面上没有任何字段能解释的上限上。
        var softMax = Number.isInteger(draft && draft.core.hardChars)
          ? Math.max(1, draft.core.hardChars - 1)
          : Math.max(1, (cap || 2) - 2);
        var max = key === "softChars"
          ? softMax
          : Math.max(2, (Number.isInteger(cap) ? cap : 0) - 1);
        var min = key === "softChars" ? 1 : (Number.isInteger(other) ? Math.max(other + 1, 2) : 2);
        // 字段名一行 → 滑杆 + 数值 + 恢复默认同一行 → 后果说明一行。
        return h("div", { className: "dshi_fieldRow", key: path },
          h("label", { className: "dshi_label", title: tech },
            label,
            modified ? h("span", { className: "dshi_modBadge" }, "已修改") : null,
            h("div", { className: "dshi_controlRow" },
              h("div", { className: "dshi_sliderRow" },
              h("input", {
                className: "dshi_slider", type: "range",
                min: String(min), max: String(max), step: "1",
                value: Number.isInteger(current) ? String(current) : "0",
                "data-path": path,
                disabled: !!props.readOnly,
                onChange: function (event) { change(path, Number(event.target.value)); }
              }),
              h("input", {
                className: "dshi_input dshi_sliderNum", type: "number",
                min: "0", max: String(max), step: "1",
                value: Number.isInteger(current) ? String(current) : "",
                "data-path": path + ".num",
                disabled: !!props.readOnly,
                onChange: function (event) {
                  var text = String(event.target.value == null ? "" : event.target.value).trim();
                  if (text === "") { change(path, undefined); return; }
                  var parsed = Number(text);
                  change(path, Number.isFinite(parsed) ? parsed : text);
                }
              }),
              // 字符数 + 百分比（0.5 批次 13 评审口径）：百分比由
              // softChars|hardChars ÷ hardCapChars 现算，只显示、不落盘、
              // 不参与校验（保存仍是字符数权威）。
              h("span", { className: "dshi_hint", "data-role": "water-percent-" + key },
                (Number.isInteger(current) ? current + " 字符" : "—")
                + (Number.isInteger(current) && Number.isInteger(cap) && cap > 0
                  ? " · 占硬顶 " + (Math.round((current / cap) * 1000) / 10) + "%"
                  : "")
                + " / 硬顶 " + (Number.isInteger(cap) ? cap : "—"))),
              h("button", {
                className: "dshi_btn", type: "button", title: "恢复出厂默认 " + tech,
                disabled: !!props.readOnly,
                onClick: function () { resetField(path); }
              }, "恢复默认")),
            h("div", { className: "dshi_hint" }, consequenceHint),
            fieldErrors[path] ? h("div", { className: "dshi_fieldError" }, fieldErrors[path]) : null));
      };
      var groupCard = function (layer, title, intro, children) {
        return h("div", { className: "dshi_bgroup", key: layer },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_layerChip dshi_layer" + layer }, layer + " " + title),
            h("span", { className: "dshi_cardTitle" }, title)),
          h("div", { className: "dshi_bintro" }, intro),
          h("div", { className: "dshi_items" }, children));
      };
      var save = async function () {
        setError(null);
        setOk(null);
        if (!value || !draft) return;
        if (props.readOnly) return;
        if (errorCount > 0) return; // 越界禁用保存（按钮已 disabled，这里双保险）
        try {
          var budgetsObject = assign({}, value.budgets || {});
          ["core", "persona", "spark"].forEach(function (section) {
            budgetsObject[section] = assign({}, budgetsObject[section] || {});
          });
          // 水位为权威（U2 产出 4）：写 softChars/hardChars，清掉旧 ratio 字段，
          // 避免双源真相。targetChars 不在界面出现，但必须一起写回收敛后的值
          // （softChars ≤ targetChars < hardChars），否则服务端加载校验会被一个
          // 用户看不见的字段拦下。
          budgetsObject.core.hardCapChars = draft.core.hardCapChars;
          budgetsObject.core.softChars = draft.core.softChars;
          budgetsObject.core.hardChars = draft.core.hardChars;
          if (Number.isInteger(draft.core.targetChars)) budgetsObject.core.targetChars = draft.core.targetChars;
          delete budgetsObject.core.softRatio;
          delete budgetsObject.core.hardRatio;
          if (draft.persona.maxChars !== undefined) budgetsObject.persona.maxChars = draft.persona.maxChars;
          ["maxChars", "inlineMaxChars", "maxCards", "seedCount", "linkCount"].forEach(function (key) {
            if (draft.spark[key] !== undefined) budgetsObject.spark[key] = draft.spark[key];
          });
          // 单批一个 revision fence：整段 budgets 写入，避免逐字段各自 fence 被拒。
          var run;
          if (typeof scope.mutate === "function") {
            run = scope.mutate([{ op: "set", path: ["budgets"], value: budgetsObject }], scope.getSnapshot().revision);
          } else {
            run = scope.set("budgets", budgetsObject);
          }
          await run;
          var applied = true;
          var next = scope.getSnapshot();
          setSnapshot(next);
          setDraftEdits(null); // 以保存后的快照为新基准
          if (next.status === "ready" && next.value && next.value.budgets) {
            for (var section in budgetsObject) {
              for (var key in budgetsObject[section]) {
                if (!next.value.budgets[section] || next.value.budgets[section][key] !== budgetsObject[section][key]) applied = false;
              }
            }
          } else {
            applied = false;
          }
          setOk(applied
            ? "已保存（旧版占比字段已升级为水位；宿主 settings 命名空间 shiori；volatile 字段由宿主热提交，不触发插件重载）。新预算将在下次插件重载或宿主重启后生效。"
            : "写入未确认生效——请重新打开本页核对当前值。");
          // U8 需重启强提示：保存成功 = 写入已确认，但 budgets 由宿主热提交、
          // 需下次插件重载 / 宿主重启才完全生效 → 「需重启」toast + 页内横幅；
          // 写入未确认生效只发失败 toast，绝不发需重启提示。
          if (applied) {
            if (typeof props.notifyRestart === "function") props.notifyRestart(RESTART_HINT);
          } else {
            shioriToast("error", "预算写入未确认生效——请重新打开本页核对当前值。");
          }
        } catch (e) {
          setError({ code: (e && e.code) || "ui/save", message: (e && e.message) || String(e) });
          // U8：保存失败只发失败 toast，不发需重启提示。
          shioriToast("error", "预算保存失败：" + ((e && e.code) ? e.code + " " : "") + ((e && e.message) || String(e)));
        }
      };
      const projected = tempPreview?.data;
      const baselineHeat = tempData?.current || tempCurrent;
      const groupHeat = (title, list, role) => h("div", { "data-role":role },
        h("strong",null,title + "（" + list.length + "）"),
        list.length > 0 && h("div",{style:{maxHeight:160,overflowY:"auto"}},list.map(tempTransitionLine)));
      const temperatureCard = h("div", { className: "dshi_card", "data-role": "temperature-settings" },
        tempInfo && tempInfo.error
          ? h("div", { className: "dshi_error", "data-role": "temperature-load-error" },
              "读取热度参数失败：" + ((tempInfo.error && tempInfo.error.message) || String(tempInfo.error)))
          : null,
        !tempData || !baselineHeat || !tempSpecs
          ? !tempInfo?.error && h("div", { className: "dshi_loading" }, "加载中…")
          : h("div", { className: "dshi_items" },
              h("div",{ className:"dshi_tempPreview", "data-role":"temperature-example", style:{padding:16,gap:10} },
                h("div",{className:"dshi_row"},
                  h("span",{className:"dshi_cardTitle"},"降温模拟"),
                  h("span",{className:"dshi_titleSub"},"新专题连续 90 天无人阅读或修改"),
                  heatTiers.map((k,i) => h("span",{key:k,className:"dshi_hint"},
                    h("span",{style:{display:"inline-block",background:heatColors[i],width:9,height:9,borderRadius:3,marginRight:5}}),heatNames[k]))),
                idleTimeline("当前",baselineHeat),
                tempDirty && !tempInvalid && idleTimeline("调整后",tempDraft),
                h("div",{className:"dshi_hint"},"示例只看自然降温和分界线。实际归档还要看观察期、保护期和自动整理设置。"),
                h("div",{className:"dshi_row"},
                  h("span",{className:"dshi_cardTitle"},"我的专题"),
                  h("button",{type:"button",className:"dshi_btn","data-role":"temperature-run",
                    disabled:!!tempPreview?.loading || !!tempSave?.busy, onClick:()=>cacheTempPreview(tempDraft)},
                    tempPreview?.loading ? "模拟中…" : projected ? "重新模拟" : "用现有记录模拟"),
                  h("span",{className:"dshi_hint"},"调整后自动模拟。保存设置不会立即归档或恢复专题。")),
                tempInvalid && h("div",{className:"dshi_error","data-role":"temperature-invalid"},tempInvalid.message),
                projected && h("div", { "data-role":"temperature-preview","aria-live":"polite",style:{display:"grid",gap:8} },
                  heatDistribution("当前",projected.base?.tiers),
                  tempDirty && heatDistribution("调整后",projected.candidate?.tiers),
                  projected.warning && h("div",{className:"dshi_warn","data-role":"temperature-preview-warning"},projected.warning.replace(/ *topic */g,"专题")),
                  projected.base?.tiers && Object.values(projected.base.tiers).every(n => n === 0)
                    ? h("span",{className:"dshi_hint"},"暂无可模拟的专题，可以先看上方示例。")
                    : tempDirty && h(fragment,null,
                      tempCooling.length + tempRestoring.length > 0
                        ? h("div",{className:"dshi_tempGrid",style:fieldGrid},
                          groupHeat("降档",tempCooling,"temperature-cooling"),groupHeat("升档",tempRestoring,"temperature-restoring"))
                        : h("span",null,"现有专题的冷热分级没有变化。"),
                      h("div",{className:"dshi_hint","data-role":"temperature-l1-delta"},
                        "常驻目录预计变化 " + (projected.l1DeltaChars > 0 ? "+" : "") + tempNumberText(projected.l1DeltaChars) + " 字。分级变化不代表一定会执行归档或恢复。")))),
              h("div",{className:"dshi_row",style:{marginTop:10}},
                h("span",{className:"dshi_cardTitle"},"记忆整理"),
                h("span",{className:"dshi_titleSub"},"恢复线至少比冷却线高 " + tempData.hysteresis + " 分。检查间隔与每轮处理量只影响自动整理。")),
              h("div", { className: "dshi_tempGrid",style:fieldGrid }, tempKeys.map(function (key) {
                var spec = tempSpecs && tempSpecs[key] && typeof tempSpecs[key] === "object" ? tempSpecs[key] : {};
                var changed = tempCurrent ? !Object.is(tempDraft[key], tempCurrent[key]) : false;
                var min = spec.min !== undefined ? String(spec.min) : undefined;
                var max = spec.max !== undefined ? String(spec.max) : undefined;
                var range = (min !== undefined ? min : "—") + " ~ " + (max !== undefined ? max : "—");
                return h("div", { className: "dshi_fieldRow", key: key, "data-temp-key": key },
                  h("label", { className: "dshi_label", htmlFor:"heat-" + key, style:{flexDirection:"row",alignItems:"center",minHeight:20} },
                    heatFields[key][0],
                    changed ? h("span", { className: "dshi_modBadge" }, "已修改") : null),
                  h("div", { className: "dshi_hint" },
                    "当前 " + tempNumberText(tempCurrent ? tempCurrent[key] : undefined)
                    + " · 默认 " + tempNumberText(tempDefaults ? tempDefaults[key] : undefined)
                    + " · 范围 " + range),
                  h("div", { className: "dshi_controlRow" },
                    h("input", {
                      className: "dshi_input", type: "number",
                      min: min, max: max, step: spec.integer === true ? "1" : "any",
                      "data-path": "temperature." + key,
                      "data-temp-input": key, id:"heat-" + key, disabled:!!tempSave?.busy || !!props.readOnly,
                      value: tempDraft[key] === undefined ? "" : String(tempDraft[key]),
                      onChange: function (event) {
                        var text = String(event.target.value == null ? "" : event.target.value).trim();
                        var parsed = text === "" ? NaN : Number(text);
                        changeTemp(key, text !== "" && Number.isFinite(parsed) ? parsed : text);
                      }
                    }),
                    h("button", {
                      className: "dshi_btn", type: "button", title: "恢复该项默认值",
                      "data-role": "temperature-reset-field", "data-key": key,
                      disabled: !tempDefaults || !!tempSave?.busy || !!props.readOnly,
                      onClick: function () { changeTemp(key, tempDefaults ? tempDefaults[key] : undefined); }
                    }, "默认")),
                  h("div", { className: "dshi_hint" }, heatFields[key][1],
                    key === "readAlpha" && Number.isFinite(tempDraft[key]) && !tempInvalid
                      ? " 例如从 40 分升到 " + Number((40 + 60 * tempDraft[key]).toFixed(1)) + " 分。" : null));
              })),
              h("div", { className: "dshi_row" },
                h("button", { className: "dshi_btn", type: "button", "data-role": "temperature-reset-all", onClick: resetTempDefaults, disabled: !tempDefaults || !!tempSave?.busy || !!props.readOnly }, "恢复全部默认"),
                tempDirty ? h("button", {
                  className: "dshi_btn dshi_btnPrimary", type: "button",
                  "data-role": "temperature-save",
                  disabled: !!props.readOnly || !!tempSave?.busy || !!tempInvalid || !projected,
                  onClick: saveTemperature
                }, tempSave && tempSave.busy ? "保存中…" : "保存热度参数") : null),
              tempSave && tempSave.ok ? h("div", { className: "dshi_ok", "data-role": "temperature-saved" }, tempSave.ok) : null,
              tempSave && tempSave.error
                ? h("div", { className: "dshi_error", "data-role": "temperature-save-error" },
                    "保存失败：" + ((tempSave.error.message) || String(tempSave.error)))
                : null,
              // 0.5-13-4：温度审计分组已迁到「最近变更」页（与整理执行记录按时间
              // 归并成一条流）；设置页只保留参数表单与保存回执，不再渲染审计块。
              ));
      // 子页切换控件：四个按钮的 id 与显隐表一一对应；当前页高亮 + aria-pressed。
      // 样式走内联对象（不新增 CSS 规则：内嵌 CSS 与 client/shiori.css 有
      // 逐字节一致性测试，该文件不在本子任务白名单内）。
      var settingsTabButton = function (id) {
        var onPage = settingsPage === id;
        return h("button", {
          key: id, type: "button",
          className: "dshi_tab" + (onPage ? " dshi_tabOn" : ""),
          "data-role": "settings-tab-" + id,
          "aria-pressed": onPage ? "true" : "false",
          onClick: function () { setSettingsPageRaw(id); }
        }, SETTINGS_SUBPAGE_LABELS[id]);
      };
      // 预算子页：只留 L0 上限 + L1 硬顶/软水位/硬水位，另加 L0「不计入水位」
      // 说明与四色占用条（budgetPreviewBar 内）。L2 闪回 5 个字段归「闪回卡片」
      // 子页独占（13-5 去重，同一字段不再铺两遍）。
      var budgetPageBody = h("form", {
        className: "dshi_card",
        onSubmit: function (event) { event.preventDefault(); save(); }
      },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "记忆预算"),
          h("span", { className: "dshi_titleSub" }, "宿主原生配置；下次插件重载 / 宿主重启后生效")),
        h("div", { className: "dshi_hint" }, "水位决定记忆核心的压缩与闸门：过了软水位开始压缩着写，越过硬闸就只减不增。改动会实时反映在下面的水位条里。"),
        value && draft ? budgetPreviewBar(draft, occupancy) : null,
        value && draft ? h("div", { className: "dshi_items" },
          groupCard("L0", "人设卡", "写给模型的人设与约定，整段注入每次对话。", [
            integerField("persona.maxChars"),
            h("div", { className: "dshi_hint", "data-role": "persona-max-note" },
              "不计入水位：人设卡整段注入每次对话，不参与记忆核心（L1）的软 / 硬水位统计。")
          ]),
          groupCard("L1", "记忆核心", "模型长期维护的记忆正文：超过软水位开始压缩，越过硬闸只减不增。", [
            integerField("core.hardCapChars"),
            waterField("softChars", "软水位", "core.softChars（旧 core.softRatio，保存时清除）", "超过这个长度就不再原样接受新增内容，开始压缩着写。"),
            waterField("hardChars", "硬水位（硬闸）", "core.hardChars（旧 core.hardRatio，保存时清除）", "越过这道闸就不再接受新增内容，只能删减。")
          ])) : h("div", { className: "dshi_loading" }, snapshot && snapshot.status !== "ready" ? "设置命名空间不可用（服务端未注册 shiori 命名空间？）" : "加载中…"),
        errorCount > 0 ? h("div", { className: "dshi_blockError" },
          "有 " + errorCount + " 处越界，已禁用保存：", Object.keys(fieldErrors).map(function (path) {
            return h("div", { key: path }, fieldErrors[path]);
          })) : null,
        ErrorBox(error),
        okText ? h("div", { className: "dshi_ok" }, okText) : null,
        h("div", { className: "dshi_row" },
          h("button", {
            className: "dshi_btn dshi_btnPrimary", type: "submit",
            disabled: !value || !draft || errorCount > 0 || !!props.readOnly
          }, "保存预算")));
      // 开关单独保存。投递限制与预算页共用草稿。
      const sparkPageBody = h(fragment, null,
        h(SparkSwitch, {scope, value, snapshot, setSnapshot, l2:props.l2, readOnly:props.readOnly}),
        h("div", { className: "dshi_card", "data-role": "settings-spark" },
          h("span", { className: "dshi_cardTitle" }, "每轮投递限制"),
          h("div", { className: "dshi_hint" }, "种子数 + 关联数不得超过单次最多卡片数。"),
          value && draft ? h("div", { className: "dshi_tempGrid", style: fieldGrid, "data-role": Object.keys(fieldErrors).some(k => k.startsWith("spark.")) ? "spark-field-errors" : undefined },
            ["maxChars","inlineMaxChars","maxCards","seedCount","linkCount"].map(k => integerField("spark." + k)))
            : h("div", { className: "dshi_loading" }, "正在读取设置…"),
          Object.keys(fieldErrors).some(k => !k.startsWith("spark.")) &&
            h("div", { className: "dshi_error" }, "请先修正「预算」页的输入。"),
          ErrorBox(error),
          okText && h("div", { className: "dshi_ok" }, okText),
          h("div", { className: "dshi_row" },
            h("button", { type:"button", className:"dshi_btn dshi_btnPrimary", onClick:save,
              disabled: !draftEdits || !!props.readOnly || errorCount > 0 }, "保存预算"),
            h("span",{className:"dshi_hint"},"同时保存「预算」页的修改，重启 DSH 后生效。"))));
      // 设置页逐项挂载，未知 id 已在 settingsPageOf 回落 budget，
      // 这里再以 budget 兜底，保证任何输入都不会渲染出空白页。
      var settingsPageStyle = { display: "flex", flexDirection: "column", gap: "12px" };
      var settingsPageNode = function (id, body) {
        return h("div", { style: settingsPageStyle, "data-role": "settings-page-" + id, key: id },
          settingsHead(id),
          body);
      };
      var settingsPageElements = {
        general: settingsPageNode("general", h(fragment,null,
          props.toolSurface && h(ToolMode06,{scope,surface:props.toolSurface,readOnly:props.readOnly,setSnapshot,snap:snapshot}),
          h(SidebarEntryPanel,{dsh:props.dsh,sessionId:props.sessionId,readOnly:props.readOnly}))),
        budget: settingsPageNode("budget", budgetPageBody),
        auto: settingsPageNode("auto", h(StatusTab, {
          key: "auto-" + props.sessionId, dsh: props.dsh, sessionId: props.sessionId, view: "auto",
          readOnly: props.readOnly, refreshStatus: props.refreshStatus, onSessionUnavailable: props.onSessionUnavailable
        })),
        temp: settingsPageNode("temp", temperatureCard),
        spark: settingsPageNode("spark", sparkPageBody),
        recall: settingsPageNode("recall",
          h(fragment,null, props.modern && h(Model06,{scope,readOnly:props.readOnly,runtime:props.runtime}),
            h(SemanticRecallPanel, { dsh: props.dsh, sessionId: props.sessionId, scope: scope, readOnly: props.readOnly }))),
        // settingsPageNode(id, body) 只收一个 body 节点：多段内容必须包进 fragment，
        // 否则后面的节点会被静默丢掉（这里曾把 StatusTab 整个吞了）。
        danger: settingsPageNode("danger",
          h(fragment, null,
            h("div", { className: "dshi_hint" }, "卸载插件会保留记忆。只有确定不再需要所有人设和记忆时，才使用永久清除。"),
            h(StatusTab, { dsh: props.dsh, sessionId: props.sessionId, view: "danger", modern:props.modern, readOnly:props.readOnly, onSessionUnavailable: props.onSessionUnavailable }),
            // #0cf9c4 / 0.5.2：侧边栏入口开关（非破坏性，放在危险卡之后渲染——
            // 它自带 hooks，插在 StatusTab 之前会平移后者的 state 下标）。
            !props.modern && h(SidebarEntryPanel, { dsh: props.dsh, sessionId: props.sessionId, readOnly: props.readOnly })))
      };
      return h(fragment, null,
        !props.embedded && h("div", { className: "dshi_settingsSeg", "data-role": "settings-seg" },
          SETTINGS_SUBPAGE_IDS.filter(id => (id !== "auto" || props.continuous) && (id !== "general" || props.modern)).map(settingsTabButton)),
        settingsPageElements[settingsPage] || settingsPageElements.budget);
    }

    // ── 0.5 批次 13 · s2：设置页「向量召回」子页（F1b 块搬入）──────────────
    // 内容与 StatusTab 的语义召回卡同构：同一批模块级 helper（rebuildPhaseText /
    // downloadPhaseText / semanticProviderText / semanticReadyText）、同样的按钮
    // 文案与 data-role（download-error 等）、同一套 executeTool 保留名。状态由
    // 本组件自持——既有状态页的 hooks 顺序被外层测试按 states 下标冻结，不能把
    // 块里的 state 搬到别的组件再往回长。
    function SemanticRecallPanel(props) {
      var readOnly = Boolean(props.readOnly);
      var statusState = useState(null);
      var status = statusState[0];
      var setStatus = statusState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var rebuildState = useState(null);
      var rebuildProgress = rebuildState[0];
      var setRebuildProgress = rebuildState[1];
      var dlProgressState = useState(null);
      var dlProgress = dlProgressState[0];
      var setDlProgress = dlProgressState[1];
      var manualDirState = useState("");
      var manualDirDraft = manualDirState[0];
      var setManualDirDraft = manualDirState[1];
      var dlUiErrorState = useState(null);
      var dlUiError = dlUiErrorState[0];
      var setDlUiError = dlUiErrorState[1];
      var copyFeedbackState = useState(null);
      var copyFeedback = copyFeedbackState[0];
      var setCopyFeedback = copyFeedbackState[1];
      // 会话切换 / 卸载：镜像 ref 与存活 ref（同 StatusTab 的 P1-1 纪律）。
      var sidRef = useRef(props.sessionId);
      sidRef.current = props.sessionId;
      var aliveRef = useRef(false);
      useEffect(function () {
        aliveRef.current = true;
        return function () { aliveRef.current = false; };
      }, []);
      var aliveFor = function (sid) { return aliveRef.current && sidRef.current === sid; };
      var load = async function () {
        setError(null);
        try {
          var result = await props.dsh.call("getStatus", props.sessionId, {});
          setStatus(result);
        } catch (e) {
          setStatus(null);
          if (!reportSessionUnavailable(e, props, setError)) setError(e);
        }
      };
      useEffect(function () { load(); }, [props.sessionId]);
      var semantic = status && status.diagnostics && typeof status.diagnostics === "object" && !Array.isArray(status.diagnostics)
        ? (status.diagnostics.semantic && typeof status.diagnostics.semantic === "object" ? status.diagnostics.semantic : null)
        : null;
      var rebuildRunning = rebuildProgress !== null && rebuildProgress.running === true;
      var startRebuild = async function () {
        if (readOnly || !semantic || !semantic.enabled || rebuildRunning) return;
        var sid = props.sessionId;
        setRebuildProgress({ running: true, phase: "starting", done: 0, total: null, error: null });
        try {
          await props.dsh.call("executeTool", sid, { name: SEMANTIC_REBUILD_TOOL, args: {} });
        } catch (e) {
          setRebuildProgress({ running: false, phase: "error", error: (e && e.message) ? String(e.message) : String(e) });
          return;
        }
        await pollStatus({
          dsh: props.dsh,
          sid: sid,
          intervalMs: REBUILD_POLL_MS,
          alive: function () { return aliveFor(sid); },
          extract: function (fresh) {
            return fresh && fresh.diagnostics && fresh.diagnostics.semantic ? fresh.diagnostics.semantic : null;
          },
          setStatus: setStatus,
          onSample: function (freshSemantic) {
            var rebuild = freshSemantic.rebuild || {};
            setRebuildProgress({
              running: rebuild.running === true,
              phase: rebuild.phase || "running",
              done: rebuild.done,
              total: rebuild.total,
              error: rebuild.error || null,
            });
            return rebuild.running !== true;
          },
          onError: function (e) {
            setRebuildProgress({ running: false, phase: "error", error: (e && e.message) ? "进度查询失败：" + String(e.message) : String(e) });
          },
        });
      };
      // 下载态：本地快照优先，否则回落 diagnostics.semantic.download（面板重开
      // 时任务仍在跑 → 直接看到服务端在跑的进度）。
      var serverDownload = semantic && typeof semantic.download === "object" && semantic.download !== null
        ? semantic.download : null;
      var dlView = dlProgress !== null ? dlProgress : serverDownload;
      var dlRunning = dlView !== null && dlView.running === true;
      var dlPollingRef = useRef(false);
      // 与 StatusTab 的下载轮询共用 pollSemanticDownload（#40949b 收敛）；
      // 本处只负责会话守卫与单飞 ref。
      var pollDownloadLoop = async function (sid) {
        if (dlPollingRef.current) return;
        dlPollingRef.current = true;
        try {
          await pollSemanticDownload({
            dsh: props.dsh,
            sid: sid,
            alive: function () { return aliveFor(sid); },
            setStatus: setStatus,
            setDlProgress: setDlProgress,
          });
        } finally {
          dlPollingRef.current = false;
        }
      };
      var startDownload = async function () {
        if (readOnly || !semantic || !semantic.enabled || dlRunning) return;
        var sid = props.sessionId;
        setDlProgress({
          running: true, phase: "starting", percent: null, loadedBytes: 0, totalBytes: 0,
          filesDone: 0, filesTotal: 0, source: null, error: null, installHint: null,
        });
        try {
          await props.dsh.call("executeTool", sid, { name: SEMANTIC_DOWNLOAD_TOOL, args: {} });
        } catch (e) {
          setDlProgress({
            running: false, phase: "error", percent: null, loadedBytes: 0, totalBytes: 0,
            error: (e && e.message) ? String(e.message) : String(e), installHint: null,
          });
          return;
        }
        await pollDownloadLoop(sid);
      };
      var cancelDownload = async function () {
        if (readOnly || !dlRunning) return;
        var sid = props.sessionId;
        try {
          await props.dsh.call("executeTool", sid, { name: SEMANTIC_DOWNLOAD_TOOL, args: { cancel: true } });
        } catch (e) {
          setDlUiError("取消失败：" + ((e && e.message) ? String(e.message) : String(e)));
        }
      };
      var serverDlRunning = serverDownload !== null && serverDownload.running === true;
      useEffect(function () {
        if (serverDlRunning && semantic && semantic.enabled) pollDownloadLoop(props.sessionId);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [serverDlRunning]);
      // 「手动指定模型目录」：与状态页同一 CAS 口径（单键 read-modify-write）。
      var saveManualDir = async function () {
        if (readOnly) return;
        var dir = String(manualDirDraft ?? "").trim();
        if (dir === "") {
          setDlUiError("请先填写非空的模型缓存目录。");
          return;
        }
        var scope = props.scope;
        if (!scope || typeof scope.mutate !== "function") {
          setDlUiError("设置命名空间不可用（configForms 缺席），无法在面板里保存目录；请在宿主插件配置页手动设置 semantic.local.cacheDir。");
          return;
        }
        var ops = [{ op: "set", path: ["semantic", "local", "cacheDir"], value: dir }];
        var attempt = function () {
          var snap = scope.getSnapshot();
          if (!snap || snap.status !== "ready" || !snap.value || typeof snap.value !== "object" || snap.revision === undefined || snap.revision === null) {
            var bad = new Error("设置快照不可用（status=" + String(snap && snap.status) + "）。");
            bad.code = "shiori/ui-scope";
            throw bad;
          }
          return scope.mutate(ops, snap.revision);
        };
        setDlUiError(null);
        try {
          await casMutate(attempt, "shiori/ui-dl-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），已重试一次仍未成功；请再点一次。"
              + (ctx.lastMessage !== "" ? "（最近错误：" + ctx.lastMessage + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(scope); } });
          await load();
        } catch (e) {
          setDlUiError("保存目录失败：" + ((e && e.message) || String(e)));
        }
      };
      var copyInstallHint = async function () {
        var text = dlView && dlView.installHint ? String(dlView.installHint) : "";
        if (text === "") {
          setCopyFeedback("暂无安装提示词可复制。");
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
          setCopyFeedback("已复制到剪贴板。");
        } catch (e) {
          setCopyFeedback("复制失败：" + ((e && e.message) ? String(e.message) : String(e)) + "（请手动选择文本复制）");
        }
      };
      var configScopeNow = !!(props.scope && typeof props.scope.mutate === "function");
      if (!semantic) {
        return h("div", { className: "dshi_card", "data-role": "semantic-recall" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "语义召回")),
          ErrorBox(error),
          status === null && !error ? h("div", { className: "dshi_loading" }, "加载中…") : null,
          status !== null ? h("div", { className: "dshi_hint" },
            "当前宿主没有提供语义召回状态（旧版服务端）：升级插件后这里会显示 provider / 模型 / 重建与下载入口。") : null);
      }
      return h(fragment, null,
        ErrorBox(error),
        SemanticRecallCard({
          semantic: semantic,
          dlView: dlView,
          dlRunning: dlRunning,
          rebuildRunning: rebuildRunning,
          rebuildProgress: rebuildProgress,
          manualDirDraft: manualDirDraft,
          dlUiError: dlUiError,
          copyFeedback: copyFeedback,
          configScopeNow: configScopeNow,
          readOnly: readOnly,
          onStartDownload: startDownload,
          onCancelDownload: cancelDownload,
          onStartRebuild: startRebuild,
          onManualDirChange: setManualDirDraft,
          onSaveManualDir: saveManualDir,
          onCopyInstallHint: copyInstallHint
        }));
    }

    // ── F2 闪回命中（面板统计页）──────────────────────────────────────────
    // 数据来源：getStatus（capabilities.l2）+ getGraph（nodes.hitCount/lastHitAt/
    // createdAt + deliveries + deliveryStats）。三组内容：
    //   ① 从未命中（hitCount===0 且 lastHitAt===null）：标题 + 存续天数；
    //   ② 命中 top 榜：hitCount 降序前 10（平局按最近命中时间降序、id 升序）；
    //   ③ 投递吞吐：总投递张数 / 轮次 / 重复投递率（1 - uniqueCards/totalDelivered）。
    // 口径（如实标注）：命中次数只代表卡片进入过投递包，不代表被采用；吞吐统计
    // 来源于 L2 投递账本，只覆盖 L2 开启期间的记录。L2 关闭时整页给引导，不报错。
    function fbTimeText(iso) {
      return typeof iso === "string" && iso.length > 0
        ? iso.replace("T", " ").slice(0, 19)
        : "—";
    }
    function fbDaysText(createdAt) {
      var parsed = typeof createdAt === "string" ? Date.parse(createdAt) : NaN;
      if (!Number.isFinite(parsed)) return "存续天数未知";
      var days = Math.floor((Date.now() - parsed) / 86400000);
      if (days < 0) days = 0;
      return "存续 " + days + " 天";
    }
    // 13-5：闪回页「从未命中 / 最近命中」两个列表统一每页 5 条（全局
    // LIST_PAGE_SIZE=10 不动——最近变更时间线仍按 10 条切片显示）。
    var FLASHBACK_PAGE_SIZE = 5;
    function FlashbacksTab(props) {
      var dataState = useState(null);
      var data = dataState[0];
      var setData = dataState[1];
      var capsState = useState(null);
      var caps = capsState[0];
      var setCaps = capsState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      // P1-2：本 tab 的会话守卫 holder（新 state 一律追加在既有 state 之后）。
      var tabGuardState = useState({ sessionId: props.sessionId, gen: 0 });
      var tabGuard = makeTabSessionGuard(props, tabGuardState[0]);
      tabGuard.track(); // 每次渲染同步：会话一换，在途响应即刻过期
      // 闪回「从未命中」前端分页（13-5 起每页 5 条，统一页码条）。
      var neverHitPageState = useState(1);
      var neverHitPage = neverHitPageState[0];
      var setNeverHitPage = neverHitPageState[1];
      // 最近命中前端分页（与从未命中同口径每页 5 条；不足一页不显示页码条）。
      var hitPageState = useState(1);
      var hitPage = hitPageState[0];
      var setHitPage = hitPageState[1];
      var load = async function () {
        var origin = tabGuard.mark();
        setError(null);
        try {
          var status = await props.dsh.call("getStatus", props.sessionId, {});
          if (tabGuard.isStale(origin)) return; // P1-2：会话已切换，丢弃旧响应
          setCaps(status && status.capabilities && typeof status.capabilities === "object" ? status.capabilities : null);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setCaps(null); if (!reportSessionUnavailable(e, props, setError)) setError(e);
        }
        try {
          var graph = await props.dsh.call("getGraph", props.sessionId, {});
          if (tabGuard.isStale(origin)) return;
          setData(graph);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setData(null); if (!reportSessionUnavailable(e, props, setError)) setError(e);
        }
      };
      useEffect(function () { load(); }, [props.sessionId]);
      var nodes = data && Array.isArray(data.nodes) ? data.nodes : [];
      var stats = data && data.deliveryStats && typeof data.deliveryStats === "object" ? data.deliveryStats : null;
      // ① 从未命中：hitCount===0 且 lastHitAt===null。
      var neverHit = [];
      // ② 命中 top 榜：hitCount 降序取前 10。
      var hitList = [];
      for (var ni = 0; ni < nodes.length; ni++) {
        var node = nodes[ni] || {};
        var hitCount = Number.isInteger(node.hitCount) && node.hitCount >= 0 ? node.hitCount : 0;
        if (hitCount === 0 && node.lastHitAt == null) neverHit.push(node);
        else if (hitCount > 0) hitList.push(node);
      }
      // 最近命中：按 lastHitAt 降序（无时间的排最后），时间相同按命中次数降序、id 升序。
      hitList.sort(function (a, b) {
        var ta = typeof a.lastHitAt === "string" ? a.lastHitAt : "";
        var tb = typeof b.lastHitAt === "string" ? b.lastHitAt : "";
        if (ta !== tb) {
          if (ta === "") return 1;
          if (tb === "") return -1;
          return tb > ta ? 1 : -1;
        }
        if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
        return String(a.id) < String(b.id) ? -1 : 1;
      });
      var hitPageData = paginateRows(hitList, hitPage, FLASHBACK_PAGE_SIZE);
      var hitTotalPages = hitPageData.totalPages;
      var hitCurrentPage = hitPageData.page;
      var hitPageRows = hitPageData.items;
      var l2Off = caps !== null && caps.l2 !== true;
      var total = stats && Number.isInteger(stats.totalDelivered) && stats.totalDelivered >= 0 ? stats.totalDelivered : null;
      var unique = stats && Number.isInteger(stats.uniqueCards) && stats.uniqueCards >= 0 ? stats.uniqueCards : null;
      var rounds = stats && Number.isInteger(stats.rounds) && stats.rounds >= 0 ? stats.rounds : null;
      // 重复投递率：同一张卡被重复投进包里的比例（1 - 去重后/总张数）；
      // 无任何投递记录时不给 0%，如实显示「暂无投递」。
      var dedupText = total !== null && unique !== null && total > 0
        ? Math.round((1 - unique / total) * 100) + "%"
        : "暂无投递";
      return h("div", { className: "dshi_card" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "闪回命中"),
          h("button", { className: "dshi_btn", onClick: load }, "刷新")),
        h("div", { className: "dshi_hint" },
          "命中次数只代表卡片进入过投递包，不代表被采用；投递吞吐统计来自 L2 投递账本，只覆盖 L2 开启期间的记录（L2 关闭期无账可查）。"),
        ErrorBox(error),
        data === null && !error ? h("div", { className: "dshi_loading" }, "加载中…") : null,
        l2Off ? h("div", { className: "dshi_empty" },
          "L2 闪回投递未开启：本页统计的是闪回卡片的投递与命中情况，需要在配置里开启 L2 并重启后才会产生数据。当前显示的卡片统计不含投递计数。") : null,
        !l2Off && data !== null ? h(fragment, null,
          h("div", { className: "dshi_bgroup" },
            h("div", { className: "dshi_cardTitle" }, "从未命中（" + neverHit.length + " 张）"),
            neverHit.length > 0 ? (function () {
              // 从未命中卡片前端分页（每页 5 条，统一页码条）。
              var pageData = paginateRows(neverHit, neverHitPage, FLASHBACK_PAGE_SIZE);
              return h("div", null,
                h("div", { className: "dshi_items" }, pageData.items.map(function (node) {
                  return h("div", { key: node.id, className: "dshi_item" },
                    h("div", { className: "dshi_itemHead" },
                      h("span", null, typeof node.title === "string" && node.title !== "" ? node.title : String(node.id))),
                    h("span", { className: "dshi_hint" }, fbDaysText(node.createdAt)));
                })),
                pageBar(pageData.page, pageData.totalPages, setNeverHitPage, false, FLASHBACK_PAGE_SIZE));
            })() : h("div", { className: "dshi_empty" },
              nodes.length === 0
                ? props.modern ? "暂无活跃闪回，保存卡片后可在这里查看命中情况。" : "当前 scope 还没有 active 卡片：先用 spark_save 保存几张带触发词的卡片，再来看看命中情况。"
                : "所有卡片都命中过至少一次投递包。")),
          h("div", { className: "dshi_bgroup", "data-role": "flashback-hits" },
            h("div", { className: "dshi_cardTitle" }, "最近命中（" + hitList.length + " 张）"),
            hitPageRows.length > 0 ? h("div", null,
              h("div", { className: "dshi_items", "data-role": "flashback-hit-rows" }, hitPageRows.map(function (node) {
                return h("div", { key: node.id, className: "dshi_item", "data-role": "flashback-hit-row" },
                  h("div", { className: "dshi_itemHead" },
                    h("span", null, typeof node.title === "string" && node.title !== "" ? node.title : String(node.id)),
                    h("span", { className: "dshi_badge" }, "进入投递包 " + node.hitCount + " 次")),
                  h("span", { className: "dshi_hint" }, "最近进入投递包：" + fbTimeText(node.lastHitAt)));
              })),
              hitTotalPages > 1 ? h("div", { className: "dshi_pageBar", "data-role": "flashback-hits-page" },
                h("button", {
                  className: "dshi_btn",
                  "data-role": "flashback-hits-prev",
                  disabled: hitCurrentPage <= 1,
                  onClick: function () { setHitPage(hitCurrentPage - 1); }
                }, "上一页"),
                h("button", {
                  className: "dshi_btn",
                  "data-role": "flashback-hits-next",
                  disabled: hitCurrentPage >= hitTotalPages,
                  onClick: function () { setHitPage(hitCurrentPage + 1); }
                }, "下一页"),
                h("span", { className: "dshi_hint", "data-role": "flashback-hits-pageinfo" },
                  "第 " + hitCurrentPage + " / " + hitTotalPages + " 页（每页 " + FLASHBACK_PAGE_SIZE + " 条）")) : null)
              : h("div", { className: "dshi_empty" },
                "还没有任何卡片进入过投递包：卡片触发词与你的输入匹配后才会随投递包进入对话。")),
          h("div", { className: "dshi_bgroup" },
            h("div", { className: "dshi_cardTitle" }, "投递吞吐"),
            h("div", { className: "dshi_items" },
              h("div", { className: "dshi_item" },
                h("div", { className: "dshi_kv" },
                  h("dt", null, "总投递张数"), h("dd", null, total === null ? "—" : String(total)),
                  h("dt", null, "投递轮次"), h("dd", null, rounds === null ? "—" : String(rounds)),
                  h("dt", null, "重复投递率"), h("dd", null, dedupText)))),
            h("div", { className: "dshi_hint" },
              "口径：总投递张数按「进入投递包的卡片张数」累计（同一张卡重复进包会重复计）；重复投递率 = 1 − 去重后卡片数 ÷ 总投递张数；轮次 = 已收尾的投递包数。统计范围为 L2 投递账本的全部记录（仅覆盖 L2 开启期间），不是全生命周期口径。"))) : null);
    }

    // ── 0.5-13-4：人设与核心（soul，新页）──────────────────────────────
    // 两张卡：①编辑（人设卡 / 核心记忆；核心走 core_write expectedRevision
    // 校验）②每轮注入的顺序（数字全部取自 DTO，取不到写「—」，不编造）。
    // 选卡（工作区/会话/当前生效卡/默认人设卡）13-5 起并入面板壳条选择器区，
    // 本页不再渲染选卡整卡。
    var SOUL_INDEX_HEADER = "## 主题记忆索引 / Topic memory index";
    function soulIndexStats(l1Text) {
      var text = typeof l1Text === "string" ? l1Text : "";
      var at = text.indexOf(SOUL_INDEX_HEADER);
      if (at < 0) return null;
      var rest = text.slice(at + SOUL_INDEX_HEADER.length);
      var lines = rest.split(/\r\n|\n|\r/).filter(function (line) { return line.trim() !== ""; });
      if (lines.length === 0) return null;
      var chars = 0;
      for (var i = 0; i < lines.length; i += 1) chars += lines[i].length;
      return { lines: lines.length, chars: chars };
    }
    function soulCharText(value) {
      return typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
    }
    function SoulTab(props) {
      var statusState = useState(null);
      var status = statusState[0];
      var setStatus = statusState[1];
      var viewState = useState(null);
      var view = viewState[0];
      var setView = viewState[1];
      var loadErrorState = useState(null);
      var loadError = loadErrorState[0];
      var setLoadError = loadErrorState[1];
      var editKindState = useState(props.kind || "l0");
      var editKind = editKindState[0];
      var setEditKind = editKindState[1];
      var draftsState = useState({});
      var drafts = draftsState[0];
      var setDrafts = draftsState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var saveErrorState = useState(null);
      var saveError = saveErrorState[0];
      var setSaveError = saveErrorState[1];
      var saveOkState = useState("");
      var saveOk = saveOkState[0];
      var setSaveOk = saveOkState[1];
      var diffOpenState = useState(false);
      var diffOpen = diffOpenState[0];
      var setDiffOpen = diffOpenState[1];
      // 会话守卫：切会话丢弃在途响应（与其它数据 tab 同款）。
      var guardState = useState({ sessionId: props.sessionId, gen: 0 });
      var guard = guardState[0];
      if (guard.sessionId !== props.sessionId) {
        guard.sessionId = props.sessionId;
        guard.gen += 1;
      }
      // 13-5：「正在编辑」选择器换卡的一次性反馈（追加在既有 state 之后，
      // 老测试预置的前 10 个下标不变）。
      var switchBusyState = useState(false);
      var switchBusy = switchBusyState[0];
      var setSwitchBusy = switchBusyState[1];
      var switchErrorState = useState(null);
      var switchError = switchErrorState[0];
      var setSwitchError = switchErrorState[1];
      var switchOkState = useState("");
      var switchOk = switchOkState[0];
      var setSwitchOk = switchOkState[1];
      var ro = props.readOnly === true;
      var load = async function () {
        var gen = guard.gen;
        setLoadError(null);
        try {
          var statusDto = await props.dsh.call("getStatus", props.sessionId, {});
          if (gen !== guard.gen) return;
          setStatus(statusDto || null);
        } catch (e) {
          if (gen !== guard.gen) return;
          setStatus(null);
          setLoadError(e);
        }
        try {
          var memoryView = await props.dsh.call("getMemoryView", props.sessionId, {});
          if (gen !== guard.gen) return;
          setView(memoryView || null);
        } catch (e) {
          if (gen !== guard.gen) return;
          setView(null);
          if (!reportSessionUnavailable(e, props, setLoadError)) setLoadError(e);
        }
      };
      // refreshToken：壳条切卡成功后自增，让本页重取 getMemoryView 换新卡正文
      //（与「正在编辑」选择器的换卡路径共用同一条刷新语义）。
      useEffect(function () { load(); }, [props.sessionId, props.refreshToken]);
      var l0 = view && (view.l0 || view.persona);
      var l1 = view && (view.l1 || view.core);
      var l0Text = l0 && typeof l0.text === "string" ? l0.text : "";
      var l1Text = l1 && typeof l1.body === "string" ? l1.body : (l1 && typeof l1.text === "string" ? l1.text : "");
      var draftFor = function (kind) {
        return drafts && typeof drafts[kind] === "string" ? drafts[kind] : (kind === "l0" ? l0Text : l1Text);
      };
      var setDraftFor = function (kind, value) {
        setDrafts(function (prev) { var next = assign({}, prev); next[kind] = value; return next; });
      };
      var save = async function () {
        var kind = editKind;
        var layer = kind === "l0" ? l0 : l1;
        var baseText = kind === "l0" ? l0Text : l1Text;
        var draftText = draftFor(kind);
        setBusy(true);
        setSaveError(null);
        setSaveOk("");
        try {
          if (kind === "l0") {
            await props.dsh.call("executeTool", props.sessionId, { name: "soul_update", args: { content: draftText } });
          } else {
            await props.dsh.call("executeTool", props.sessionId, {
              name: "core_write",
              args: {
                content: draftText,
                expectedRevision: l1 && l1.revision !== undefined && l1.revision !== null ? l1.revision : null
              }
            });
          }
          setDrafts(function (prev) { var next = assign({}, prev); delete next[kind]; return next; });
          setSaveOk(kind === "l0" ? "人设卡已保存（下一轮对话即生效）" : "记忆核心已保存");
          await load();
        } catch (e) {
          // 冲突/失败都不丢草稿：错误如实上屏，草稿原样保留在编辑框里。
          setSaveError(e);
        } finally {
          setBusy(false);
        }
      };
      // 对比改动：草稿 vs 服务端当前已保存文本（逐行前缀，零新依赖）。
      var diffLines = function () {
        var before = (editKind === "l0" ? l0Text : l1Text).split(/\r\n|\n|\r/);
        var after = draftFor(editKind).split(/\r\n|\n|\r/);
        var out = [];
        var max = Math.max(before.length, after.length);
        for (var i = 0; i < max; i += 1) {
          var b = before[i];
          var a = after[i];
          if (b === a) { if (b !== undefined) out.push({ key: i, text: "  " + b }); continue; }
          if (b !== undefined) out.push({ key: i + "-", text: "− " + b });
          if (a !== undefined) out.push({ key: i + "+", text: "+ " + a });
        }
        return out;
      };
      var statusScope = status ? statusScopeText(status.scope) : "";
      var personas = personaOptionsFrom(status);
      var personaEditOptions = personaSelectValues(personas, statusScope);
      var occupancy = status && status.occupancy && typeof status.occupancy === "object" ? status.occupancy : null;
      var indexStats = !props.modern && l1 ? soulIndexStats(l1.text) : null;
      var revisionText = l1 && l1.revision ? shortRev(l1.revision) : "";
      var conflict = saveError && saveError.code === "REVISION_CONFLICT";
      // 13-5：「正在编辑」换卡——走壳层 props.onSwitchPersona（personaWrite 链路，
      // 写本会话 sessionPersonas 单键），成功后重取 getMemoryView 把编辑器换成
      // 新卡正文；成功 / 失败都给页内可见反馈（失败用 ErrorBox 口径）。
      var switchEditingPersona = async function (value) {
        var picked = String(value ?? "").trim();
        if (picked === "" || picked === statusScope) return;
        if (typeof props.onSwitchPersona !== "function") {
          setSwitchError({ code: "shiori/ui-unsupported", message: "当前面板没有接入切卡通道，无法在页内换卡。" });
          return;
        }
        setSwitchBusy(true);
        setSwitchError(null);
        setSwitchOk("");
        try {
          var result = await props.onSwitchPersona(picked);
          if (result && result.ok === false) {
            setSwitchError(result.error || { code: "shiori/ui-persona", message: "切换到「" + picked + "」失败。" });
            return;
          }
          // 新卡的正文与页面草稿无关：清草稿、清旧反馈，再重取 getMemoryView。
          setDrafts({});
          setSaveError(null);
          setSaveOk("");
          setSwitchOk("已切换到「" + picked + "」，编辑器已载入该卡正文。");
          await load();
        } catch (e) {
          setSwitchError(e || { code: "shiori/ui-persona", message: "切换到「" + picked + "」失败。" });
        } finally {
          setSwitchBusy(false);
        }
      };
      return h("div", { "data-role": "soul-tab" },
        ErrorBox(loadError),
        ro ? h("div", { className: "dshi_roHint" }, READONLY_HINT_TEXT) : null,
        // 卡①「选卡」整卡已删除（13-5）：工作区 / 会话 / 当前生效卡 / 默认人设卡
        // 全部由面板壳条顶部同一套选择器承担，本页只保留编辑与只读说明。
        // 卡② 编辑
        h("div", { className: "dshi_card", "data-role": "soul-edit-card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "编辑"),
            h("button", {
              className: "dshi_btn" + (editKind === "l0" ? " dshi_btnPrimary" : ""),
              "data-role": "soul-edit-tab-l0",
              onClick: function () { setEditKind("l0"); setDiffOpen(false); setSaveError(null); setSaveOk(""); setDrafts({}); }
            }, "人设卡"),
            h("button", {
              className: "dshi_btn" + (editKind === "l1" ? " dshi_btnPrimary" : ""),
              "data-role": "soul-edit-tab-l1",
              onClick: function () { setEditKind("l1"); setDiffOpen(false); setSaveError(null); setSaveOk(""); setDrafts({}); }
            }, "核心记忆"),
            revisionText ? h("span", { className: "dshi_badgeDim dshi_badge", title: "完整版本号：" + String(l1 && l1.revision) }, "rev " + revisionText) : null),
          // 正在编辑的是哪张卡：选项来自 getStatus.personas，选中项 = getStatus.scope；
          // 换选即切本会话人设卡（下一轮对话生效），编辑器随后换成新卡正文。
          h("label", { className: "dshi_label", "data-role": "soul-edit-persona" }, "正在编辑（换选即切本会话人设卡）",
            h("select", {
              className: "dshi_select",
              "data-role": "soul-edit-persona-select",
              value: statusScope !== "" && statusScope !== "global" ? statusScope : "",
              disabled: ro || switchBusy || personaEditOptions.length === 0,
              title: "选项来自 getStatus.personas；当前生效卡 = getStatus.scope",
              onChange: function (event) { switchEditingPersona(event.target.value); }
            },
              h("option", { key: "__current", value: "" }, statusScope !== "" ? "当前：" + statusScope : "— 未确定当前卡 —"),
              personaEditOptions.map(function (name) { return h("option", { key: name, value: name }, name); }))),
          switchBusy ? h("div", { className: "dshi_hint", "data-role": "soul-edit-persona-busy" }, "正在切换人设卡…") : null,
          switchOk ? h("div", { className: "dshi_ok", "data-role": "soul-edit-persona-ok" }, switchOk) : null,
          switchError ? ErrorBox(switchError) : null,
          h("div", { className: "dshi_hint" }, props.modern
            ? (editKind === "l0" ? "每轮对话都会带上这张人设卡，单独计算容量。" : "核心记忆和专题目录共用容量。保存冲突时会保留草稿。")
            : editKind === "l0"
            ? "人设卡（L0）：整段注入每次对话，不计入记忆核心水位。"
            : "核心记忆（L1）：计水位；保存带 revision 校验，别处先改会提示冲突并保留草稿。"),
          h("textarea", {
            className: "dshi_textarea dshi_memEditor",
            "data-role": "soul-editor",
            value: draftFor(editKind),
            onChange: function (event) {
              var value = event && event.target ? event.target.value : "";
              setDraftFor(editKind, value);
            }
          }),
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_hint", "data-role": "soul-char-count" },
              "当前 " + String(draftFor(editKind).length) + " 字 / 上限 " + (editKind === "l0"
                ? soulCharText(l0 && l0.budget) + " 字（不计入水位）"
                : soulCharText(l1 && (l1.hardCap !== undefined ? l1.hardCap : l1.budget)) + " 字（计水位）")),
            h("button", { className: "dshi_btn dshi_btnPrimary", "data-role": "soul-save", disabled: busy || ro, onClick: save }, busy ? "保存中…" : "保存"),
            h("button", { className: "dshi_btn", "data-role": "soul-diff-toggle", onClick: function () { setDiffOpen(!diffOpen); } }, diffOpen ? "收起改动" : "对比改动"),
            h("button", {
              className: "dshi_btn",
              "data-role": "soul-restore",
              disabled: ro,
              title: "把编辑框内容换回服务端当前已保存的版本（丢弃未保存的修改）",
              onClick: function () { setDraftFor(editKind, editKind === "l0" ? l0Text : l1Text); setSaveError(null); setSaveOk(""); }
            }, "恢复上一版")),
          diffOpen ? h("div", { className: "dshi_pre", "data-role": "soul-diff" }, diffLines().map(function (line) {
            return h("div", { key: line.key }, line.text);
          })) : null,
          saveOk ? h("div", { className: "dshi_ok", "data-role": "soul-save-ok" }, saveOk) : null,
          saveError ? ErrorBox(saveError) : null,
          conflict ? h("div", { className: "dshi_conflict", "data-role": "soul-conflict" },
            "记忆已在别处更新。草稿已保留，请刷新后对比改动再保存。") : null,
          props.modern && (conflict || loadError) ? btn06("刷新", load) : null),
        // 旧服务仍使用合并页。新版编辑器不挂载常驻内容说明卡。
        props.modern ? null : h("div", { className: "dshi_card", "data-role": "soul-order-card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "每轮注入的顺序"),
            h("button", { className: "dshi_btn", onClick: load }, "刷新")),
          l1 && l1.lastAssembly ? h("div", { className: "dshi_hint", "data-role": "index-assembly" },
            "本会话最近一次装配 · " + ({
              current: "使用当时的目录", fallback: "超限，沿用上次有效内容", overridden: "宿主完整提示词覆盖",
              placeholder: "超限，只有修复提示", unavailable: "未完成", unknown: "暂无记录"
            })[l1.lastAssembly] + "。装配结果不代表模型已收到。") : null,
          l1 && Array.isArray(l1.indexDiagnostics) ? l1.indexDiagnostics.map(function (d, i) {
            return h("div", { className: "dshi_hint", key: i }, d.group + " · "
              + (d.reason === "missing-summary" ? "补充分组简介后可申请折叠" :
                 d.reason === "invalid-label" ? "请检查分组标识与名称，名称应为单行" :
                 d.reason === "key-conflict" ? "与专题标识冲突，请迁移至其他组" : "分组不存在，请重新指定分组")
              + "。活跃专题仍可直读。");
          }) : null,
          h("div", { className: "dshi_hint" }, "只读说明：下面五个数字来自 getStatus occupancy 与 getMemoryView，取不到就显示「—」，不做本地推算。"),
          h("div", { className: "dshi_items" },
            h("div", { className: "dshi_item", "data-role": "soul-order-1" },
              h("span", null, "1 人设卡（" + soulCharText(occupancy ? occupancy.l0Chars : undefined) + " 字，不计水位）")),
            h("div", { className: "dshi_item", "data-role": "soul-order-2" },
              h("span", null, "2 核心记忆（" + soulCharText(occupancy ? occupancy.l1Chars : undefined) + " 字，计水位）")),
            h("div", { className: "dshi_item", "data-role": "soul-order-3" },
              h("span", null, "3 专题索引（" + (indexStats ? String(indexStats.lines) : "—") + " 行 " + (indexStats ? String(indexStats.chars) : "—") + " 字，超过上限时不截断）")),
            h("div", { className: "dshi_item", "data-role": "soul-order-4" },
              h("span", null, "4 冷专题提示（一行）")),
            h("div", { className: "dshi_item", "data-role": "soul-order-5" },
              h("span", null, "5 闪回（不进系统提示，只随消息附上）")))));
    }

    // ── F4：最近变更（getTimeline 时间线）────────────────────────────────
    // wire 不收 scope 入参：列表恒展示服务端按可信 scope 返回的条目（含 scope
    // 标签），前端不做跨 scope 过滤——要做得扩 wire，本期不做。
    // 分页每页 20 条（0.3 起：100 条一页太长，翻页找近期变更更直接）；hasMore=false 时禁用「下一页」。
    // scanLimited 提示里的 N 用下方 TIMELINE_SCAN_LIMIT：它是服务端
    // src/timeline/index.mjs TIMELINE_JOURNAL_SCAN_LIMIT（=4000）的手工同步副本
    //（审查 P3②；wire 不返回该值，前端拿不到真值只能落常数）。数据层一旦调整
    // 这个常量，必须同步改这里，否则「只扫描了最近 N 个文件」的数字会撒谎。
    var TIMELINE_PAGE_SIZE = 20;
    // 同步副本：与 src/timeline/index.mjs 的 TIMELINE_JOURNAL_SCAN_LIMIT（4000）一致。
    var TIMELINE_SCAN_LIMIT = 4000;
    var TIMELINE_ACTION_LABELS = {
      "core.write": "核心写入",
      "topic.write": "主题写入",
      "spark.save": "存卡",
      "spark.update": "改卡",
      "spark.archive": "卡片归档",
      "spark.supersede": "卡片替代",
      "spark.feedback": "使用反馈",
      "spark.links": "织网连线",
      "spark.retire": "合并退休"
    };
    var TIMELINE_SOURCE_LABELS = { core: "核心", topic: "主题", spark: "卡片" };

    function timelineTimeText(iso) {
      var ms = Date.parse(String(iso ?? ""));
      if (!Number.isFinite(ms)) return String(iso ?? "—");
      var d = new Date(ms);
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    function timelineTargetText(target) {
      if (!target || typeof target !== "object") return "—";
      var title = typeof target.title === "string" && target.title !== "" ? target.title : null;
      var id = String(target.id ?? "");
      return title || (id !== "" ? shortId(id) : "—");
    }

    function TimelineTab(props) {
      var pageState = useState(null);
      var page = pageState[0];
      var setPage = pageState[1];
      var offsetState = useState(0);
      var offset = offsetState[0];
      var setOffset = offsetState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      // P1-2：本 tab 的会话守卫 holder（新 state 一律追加在既有 state 之后）。
      var tabGuardState = useState({ sessionId: props.sessionId, gen: 0 });
      var tabGuard = makeTabSessionGuard(props, tabGuardState[0]);
      tabGuard.track(); // 每次渲染同步：会话一换，在途响应即刻过期
      // S4 列表①：最近变更每页 10 条（0.4）。wire 的 offset/limit 仍按整批
      // TIMELINE_PAGE_SIZE=20 取（冻结用例钉死 offset=20/limit=20，不改协议）；
      // 前端把每批切片成 LIST_PAGE_SIZE 的显示页：批内翻页纯本地，跨批才发请求。
      var subPageState = useState(0);
      var subPageRaw = subPageState[0];
      var setSubPage = subPageState[1];
      // 批缓存（评审 q-d294fa1570946fc4 ②）：跨批回退时若目标批就在本地缓存里，
      // 直接复用、不重复发请求。只缓存最近一份（上一批）。放在本 tab useState
      // 链末尾（合成测试的 useRef 不跨渲染持久，state 才行；既有用例只预置
      // page 一个下标，末尾追加不挪任何老下标）。
      var batchCacheState = useState(null);
      var batchCache = batchCacheState[0];
      var setBatchCache = batchCacheState[1];
      // 最近一次成功加载的 offset（与批缓存配套：缓存键必须与「当前页面显示的批」
      // 一致，命中回退时要一起同步，见 goToTimelinePage）。
      var lastOffsetState = useState(0);
      var lastLoadedOffset = lastOffsetState[0];
      var setLastLoadedOffset = lastOffsetState[1];
      // 缓存命中切批时跳过一次 load effect（setOffset 会触发 [offset] 依赖重取）。
      // （真实宿主 useRef 跨渲染持久，成立；合成 stub 的 ref 每渲染即弃，测试
      // 不覆盖缓存命中后的 effect 路径，不影响既有冻结用例。）
      var skipLoadOnceRef = useRef(false);
      // 0.5-13-4：温度审计 + 整理执行记录合并时间线（审计从设置页迁来）。
      // 两者都是 scope 绑定的有界列表；加载失败渲染「审计暂不可读」错误行，
      // 不整段静默隐藏（#46e4bd），也不影响 journal 主列表。
      var orgStreamState = useState(null); // null | {audit, runs, error}
      var orgStream = orgStreamState[0];
      var setOrgStream = orgStreamState[1];
      var orgUndoBusyState = useState("");
      var orgUndoBusy = orgUndoBusyState[0];
      var setOrgUndoBusy = orgUndoBusyState[1];
      var orgUndoErrorState = useState(null);
      var orgUndoError = orgUndoErrorState[0];
      var setOrgUndoError = orgUndoErrorState[1];
      var loadOrgStream = async function () {
        // 数据获取由壳层注入（props.loadOrgStream）——面板首屏经真实壳层路径加载；
        // 直接挂载本组件的既有测试没有这个回调，因此不会产生额外 RPC（零回归）。
        if (typeof props.loadOrgStream !== "function") return;
        var origin = tabGuard.mark();
        try {
          var results = await props.loadOrgStream(props.sessionId);
          if (tabGuard.isStale(origin)) return;
          var tempDto = Array.isArray(results) ? results[0] : null;
          var autoDto = Array.isArray(results) ? results[1] : null;
          setOrgStream({
            audit: tempDto && Array.isArray(tempDto.audit) ? tempDto.audit : [],
            runs: autoDto && Array.isArray(autoDto.lastRuns) ? autoDto.lastRuns : [],
            error: null
          });
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setOrgStream({ audit: [], runs: [], error: e });
        }
      };
      useEffect(function () { loadOrgStream(); }, [props.sessionId]);
      var undoOrgRun = async function (runId) {
        if (runId === "") return;
        setOrgUndoBusy(runId);
        setOrgUndoError(null);
        try {
          await props.dsh.call("undoAutoRun", props.sessionId, { runId: runId });
          await loadOrgStream();
        } catch (e) {
          setOrgUndoError(e);
        } finally {
          setOrgUndoBusy("");
        }
      };
      var load = async function (nextOffset) {
        var origin = tabGuard.mark();
        setBusy(true);
        setError(null);
        try {
          // 空批陷阱修复（0.4-REVIEW §2.4 问题 1 / P1#6；评审 attempt-2 阻塞 1）：
          // offset>0 拉回空批（items 空数组且 hasMore!==true）说明按 offset 切片
          // 已越过现存记录（历史缩短 / 扫描窗口前移）——空批≠「还没有任何变更」
          // 也不是末页。旧实现直接 setPage(空批)：页码条随 items.length>0 消失 +
          // 渲染误导性「还没有任何变更记录」，而「刷新」只重拉同 offset，用户只能
          // 切 tab/会话脱困。现在在同一 try/finally 里用循环逐批回退（offset-20）
          // 重拉，直到拉到非空批或落到首页；首页空批=真的没有任何变更，照旧渲染
          // 引导文案。评审 attempt-2 阻塞 1：不能写成 `return load(fallback)`——
          // async 函数里 return 一个 promise 会先求值再立刻执行 finally，外层
          // setBusy(false) 在回退请求还在飞时就把 busy 复位，「刷新」可再点、
          // 能并发第二次 load（tabGuard 只拦过期响应，不拦重复请求）。循环写法
          // 保证 busy 只由最终落地的那次请求收尾；offset 严格递减，有限终止。
          var landedOffset = nextOffset;
          var result = null;
          for (;;) {
            result = await props.dsh.call("getTimeline", props.sessionId, { offset: landedOffset, limit: TIMELINE_PAGE_SIZE });
            if (tabGuard.isStale(origin)) return; // P1-2：会话已切换，丢弃旧响应
            var emptyBatch = result && typeof result === "object" && Array.isArray(result.items)
              && result.items.length === 0 && result.hasMore !== true;
            if (!emptyBatch || landedOffset === 0) break; // 非空批 / 首页空批（真无记录）/ 服务端声明还有更多 → 落地
            // #54fe5d：下界钳——offset 现在恒为分批大小的倍数才侥幸不为负，加
            // Math.max(0, …) 把负数一律钳到 0；钳到 0 后下一轮按 landedOffset===0
            // 落地首页，不改步进语义与分批大小。
            landedOffset = Math.max(0, landedOffset - TIMELINE_PAGE_SIZE);
          }
          if (landedOffset !== nextOffset) {
            // 回退过：同步 offset 状态（页码条/绝对页号按落地批重算，后续翻页
            // 数学一致），并用 skipLoadOnceRef 抑制 [offset] effect 的重复拉取
            // （真实宿主 useRef 跨渲染持久）。
            skipLoadOnceRef.current = true;
            setOffset(landedOffset);
          }
          // 换了批次才把旧批入缓存（同 offset 的刷新不入）。缓存条目并入
          // sessionId：tabGuard 只拦过期响应，拦不住本地缓存回放——不分会话的
          // 话，切会话后回退一页会把上一会话的条目当缓存命中放出来（评审
          // attempt-3 阻塞 A）。命中分支据此校验。
          // 评审 attempt-2 需给证 3：缓存只收「未回退且 items 非空」的批——
          // 回退链上绝不写缓存（旧实现闭包里的 page/lastLoadedOffset 在回退后
          // 是已判定为空的批次/其陈旧内容，入缓存会被后续缓存命中回放）。
          var fellBack = landedOffset !== nextOffset;
          if (!fellBack && page !== null && lastLoadedOffset !== landedOffset
            && result && typeof result === "object" && Array.isArray(result.items) && result.items.length > 0) {
            setBatchCache({ sessionId: props.sessionId, offset: lastLoadedOffset, page: page });
          }
          setLastLoadedOffset(landedOffset);
          setPage(result && typeof result === "object" ? result : null);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setPage(null);
          if (!reportSessionUnavailable(e, props, setError)) setError(e);
        } finally {
          // 过期请求不动 busy（新一轮 load 已接管 busy 的收尾）
          if (!tabGuard.isStale(origin)) setBusy(false);
        }
      };
      useEffect(function () {
        // 缓存命中切批（skipLoadOnceRef）只换页不重取；其余情况照常按 offset 拉取。
        if (skipLoadOnceRef.current) { skipLoadOnceRef.current = false; return; }
        load(offset);
      }, [props.sessionId, offset]);
      var items = page && Array.isArray(page.items) ? page.items : [];
      var hasMore = Boolean(page && page.hasMore === true);
      var scanLimited = Boolean(page && page.scanLimited === true);
      var skipped = page && typeof page.skippedCorrupted === "number" ? page.skippedCorrupted : 0;
      // S4 列表①：显示层分页。批内子页越界（跨批回退后上一批条目更少）按当前批
      // 条目数钳回，绝不渲染空页。
      var subPagesInBatch = Math.max(1, Math.ceil(items.length / LIST_PAGE_SIZE));
      var subPage = Math.min(Math.max(0, subPageRaw), subPagesInBatch - 1);
      var visibleItems = items.slice(subPage * LIST_PAGE_SIZE, (subPage + 1) * LIST_PAGE_SIZE);
      var absolutePage = Math.floor(offset / LIST_PAGE_SIZE) + subPage + 1;
      var hasLocalNext = (subPage + 1) * LIST_PAGE_SIZE < items.length;
      var lastKnownPage = absolutePage + ((hasMore || hasLocalNext) ? 1 : 0);
      var goToTimelinePage = function (target) {
        var t = Math.min(Math.max(1, target), lastKnownPage);
        if (t === absolutePage) return;
        if (t === absolutePage + 1) {
          if (hasLocalNext) { setSubPage(subPage + 1); return; }
          setSubPage(0);
          setOffset(offset + TIMELINE_PAGE_SIZE);
          return;
        }
        // 回退到更早页：目标页所在批的 offset 是 TIMELINE_PAGE_SIZE 的整数倍；
        // 同批直接切子页（本地，状态可回退）；跨批先查批缓存（命中即复用，
        // 不重复请求），没有才发请求（limit 仍是整批 20）。
        var targetOffset = (t - 1) * LIST_PAGE_SIZE;
        var targetBatch = targetOffset - (targetOffset % TIMELINE_PAGE_SIZE);
        var targetSub = (targetOffset - targetBatch) / LIST_PAGE_SIZE;
        if (targetBatch === offset) { setSubPage(targetSub); return; }
        var cached = batchCache;
        // 命中前先校验会话：别的会话留下的缓存条目一律当未命中走真实请求
        //（切会话后回退一页不得回放前一会话的条目，评审 attempt-3 阻塞 A）。
        if (cached && cached.sessionId === props.sessionId && cached.offset === targetBatch && cached.page && typeof cached.page === "object") {
          skipLoadOnceRef.current = true;
          setPage(cached.page);
          setSubPage(targetSub);
          setOffset(targetBatch);
          // 命中回退时把 lastLoadedOffset 一并同步为目标批：缓存键与页面内容
          // 保持一致，随后点「刷新」不会把当前批错标成别的批（评审阻塞 3）。
          setLastLoadedOffset(targetBatch);
          return;
        }
        setSubPage(targetSub);
        setOffset(targetBatch);
      };
      var pageNumber = absolutePage;
      // 合并流：温度参数审计（设置页迁来）+ 整理执行记录（auto run）按时间倒序。
      // 只有既有撤销能力的 auto run 才给「撤销这次」；审计只展示（无撤销入口）。
      var orgEntries = [];
      if (orgStream !== null) {
        var orgAudit = Array.isArray(orgStream.audit) ? orgStream.audit : [];
        for (var oai = 0; oai < orgAudit.length; oai += 1) {
          orgEntries.push({ kind: "audit", at: orgAudit[oai] && orgAudit[oai].at, index: oai, entry: orgAudit[oai] });
        }
        var orgRuns = Array.isArray(orgStream.runs) ? orgStream.runs : [];
        for (var ori = 0; ori < orgRuns.length; ori += 1) {
          orgEntries.push({ kind: "run", at: orgRuns[ori] && orgRuns[ori].at, index: ori, entry: orgRuns[ori] });
        }
        orgEntries.sort(function (a, b) {
          var ta = Date.parse(String(a.at || ""));
          var tb = Date.parse(String(b.at || ""));
          if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
          if (!Number.isFinite(ta) && Number.isFinite(tb)) return 1;
          if (Number.isFinite(ta) && !Number.isFinite(tb)) return -1;
          return a.kind === b.kind ? 0 : (a.kind === "run" ? -1 : 1);
        });
      }
      var renderOrgRow = function (item) {
        var entry = item.entry || {};
        if (item.kind === "audit") {
          var changes = Array.isArray(entry.changes) ? entry.changes : [];
          return h("div", { key: "audit-" + (entry.operationId || item.index), className: "dshi_item", "data-role": "timeline-org-row", "data-kind": "audit" },
            h("div", { className: "dshi_itemHead" },
              h("span", { className: "dshi_mono" }, timelineTimeText(item.at)),
              h("span", null, "设置审计"),
              h("span", { className: "dshi_badgeDim dshi_badge" }, "热度参数")),
            // 温度审计条目沿用既有 data-role（从设置页迁来；外围分组名由
            // temperature-audit 更名为 timeline-org-stream，条目角色保持不变）。
            h("div", { className: "dshi_hint", "data-role": "temperature-audit-entry" }, changes.length === 0 ? "（无字段变更记录）" : changes.map(function (change) {
              return (TEMPERATURE_LABELS[change && change.key] || String((change && change.key) ?? ""))
                + "：" + soulCharText(change && change.from) + " → " + soulCharText(change && change.to)
                + "（" + String((change && change.key) ?? "") + "）";
            }).join("；")));
        }
        var runId = entry.runId ? String(entry.runId) : "";
        var undone = typeof entry.undoneAt === "string" && entry.undoneAt !== "";
        var appliedCount = typeof entry.applied === "number" ? entry.applied : 0;
        return h("div", { key: "run-" + (runId || item.index), className: "dshi_item", "data-role": "timeline-org-row", "data-kind": "run" },
          h("div", { className: "dshi_itemHead" },
            h("span", { className: "dshi_mono" }, timelineTimeText(item.at)),
            h("span", null, "整理执行"),
            h("span", { className: "dshi_hint" }, autoTriggerText(entry.trigger) + " · 已执行 " + String(appliedCount) + " 条"),
            undone
              ? h("span", { className: "dshi_hint" }, "已撤销 " + timelineTimeText(entry.undoneAt))
              : h("button", {
                  className: "dshi_btn dshi_btnDanger",
                  "data-role": "timeline-org-undo",
                  disabled: orgUndoBusy !== "" || runId === "",
                  onClick: function () { undoOrgRun(runId); }
                }, orgUndoBusy === runId ? "撤销中…" : "撤销这次")));
      };
      return h("div", null,
        h("div", { className: "dshi_row", style: { marginBottom: 8 } },
          h("span", { className: "dshi_cardTitle" }, "最近变更"),
          h("button", {
            className: "dshi_btn",
            "data-role": "timeline-refresh",
            title: "重新读取变更记录与审计流",
            disabled: busy,
            onClick: function () { load(offset); loadOrgStream(); }
          }, busy ? "刷新中…" : "刷新"),
          h("span", { className: "dshi_hint" }, "每次记忆改动一行：时间、动作、来源与涉及对象，最新的在最上面。")),
        ErrorBox(error),
        // 卡片条件含 error 分支（#46e4bd）：loadOrgStream reject 时 audit/runs 均
        // 为空、orgEntries 必为空——若只按条数开卡，错误行会随整卡静默消失，
        // 用户只能看到「没有记录」，分不清没数据还是读失败。
        // （orgEntries 非空必蕴涵 orgStream 非空，见上方合并逻辑；条件不涉分页。）
        (orgEntries.length > 0 || (orgStream !== null && orgStream.error))
          ? h("div", { className: "dshi_card", "data-role": "timeline-org-stream" },
              h("div", { className: "dshi_row" },
                // #7b8fc0 ②：失败时标题不带条数（「（0 条）」与「审计暂不可读」并列
                // 读起来像「没数据」），改为明示「读取失败」。
                h("span", { className: "dshi_cardTitle" }, "整理执行与设置审计（" + (orgStream.error ? "读取失败" : orgEntries.length + " 条") + "）")),
              h("div", { className: "dshi_hint" }, "整理执行记录与热度参数审计按时间倒序合并展示；只有整理执行（auto run）有既有撤销能力，审计只展示。"),
              // #7b8fc0 ①：壳层注入两路 RPC 都失败时，聚合错误带 errors 数组
              //（每项 {source,error}）——逐条渲染，两路失败原因都不缺席；
              // 单路失败仍是单行错误（错误 message 原样透出）。
              orgStream.error
                ? (Array.isArray(orgStream.error.errors) && orgStream.error.errors.length > 0
                  ? orgStream.error.errors.map(function (fail, failIdx) {
                      var failErr = fail && fail.error != null ? fail.error : fail;
                      var failText = String(failErr && failErr.message ? failErr.message : failErr);
                      var failSource = fail && typeof fail.source === "string" && fail.source !== "" ? fail.source + "：" : "";
                      return h("div", { key: "org-err-" + failIdx, className: "dshi_hint", "data-role": "temperature-audit-error" },
                        "审计暂不可读：" + failSource + failText);
                    })
                  : h("div", { className: "dshi_hint", "data-role": "temperature-audit-error" },
                      "审计暂不可读：" + String(orgStream.error && orgStream.error.message ? orgStream.error.message : orgStream.error)))
                : null,
              ErrorBox(orgUndoError),
              h("div", { className: "dshi_items" }, orgEntries.map(renderOrgRow)))
          : null,
        scanLimited ? h("div", { className: "dshi_tlScan" }, "只扫描了最近 " + TIMELINE_SCAN_LIMIT + " 个文件，更早的变更不可见。") : null,
        skipped > 0 ? h("div", { className: "dshi_hint" }, "有 " + skipped + " 条损坏记录已跳过，不影响其余历史。") : null,
        page === null && !error ? h("div", { className: "dshi_loading" }, "加载中…") : null,
        page !== null && items.length === 0
          ? h("div", { className: "dshi_empty" },
              "这个作用域还没有任何变更记录。写一条人设 / 记忆核心、存一张闪回卡，或整理一次候选之后，这里就会按时间列出每一次改动；点上方「刷新」查看最新。")
          : null,
        // 0.5.0 转正：审计流卡片与下面这份主列表原本首尾相接，读者会把主列表
        // 行误当成审计卡的内容。加一行分隔标题，明确这是本页的主变更列表。
        items.length > 0 ? h("div", { className: "dshi_row", style: { marginTop: 16, marginBottom: 6 }, "data-role": "timeline-main-list-head" },
          h("span", { className: "dshi_cardTitle" }, "记忆改动（" + items.length + " 条）"),
          h("span", { className: "dshi_hint" }, "本页主列表：人设 / 记忆 / 闪回卡的每次改动一行，最新的在最上面。")) : null,
        items.length > 0 ? h("div", { className: "dshi_items" }, visibleItems.map(function (item, index) {
          var action = String((item && item.action) ?? "");
          var target = item && item.target && typeof item.target === "object" ? item.target : null;
          var type = String((target && target.type) ?? "");
          var id = String((target && target.id) ?? "");
          var detail = item && item.detail && typeof item.detail === "object" ? item.detail : null;
          var deduped = Boolean(detail && Array.isArray(detail.dedupedWith) && detail.dedupedWith.length > 0);
          // 跳转仅专题 → 专题 tab、卡片 → 图谱 tab（任务边界）；核心写入没有
          // 对应 tab，不提供定位，提示去「记忆内容」页看。
          var jumpable = (type === "topic" || type === "spark") && id !== "" && typeof props.onJump === "function";
          return h("div", { key: String((item && item.at) ?? "") + "-" + index, className: "dshi_item" },
            h("div", { className: "dshi_itemHead" },
              h("span", { className: "dshi_mono" }, timelineTimeText(item && item.at)),
              h("span", { title: action }, TIMELINE_ACTION_LABELS[action] || action),
              h("span", { className: "dshi_badgeDim dshi_badge" }, TIMELINE_SOURCE_LABELS[type] || type),
              h("span", { className: "dshi_hint" }, "scope " + String((item && item.scope) ?? "—")),
              deduped ? h("span", { className: "dshi_badge dshi_tlDedupe", title: "同一操作在 journal 与 spark 账里各记了一条，已合并为一条展示" }, "已去重") : null,
              jumpable
                ? h("button", { className: "dshi_btn", onClick: function () { props.onJump(type, id); } }, "定位")
                : null),
            h("div", { className: "dshi_hint" },
              "涉及对象：" + timelineTargetText(target) + (type === "core" ? "（核心记忆在「记忆内容」页查看）" : "")));
        })) : null,
        items.length > 0 ? h("div", { className: "dshi_pageBar" },
          h("button", {
            className: "dshi_btn",
            disabled: busy || absolutePage <= 1,
            onClick: function () { goToTimelinePage(absolutePage - 1); }
          }, "上一页"),
          (function () {
            var nums = [];
            for (var pi = 1; pi <= lastKnownPage; pi++) nums.push(pi);
            return nums.map(function (n) {
              return h("button", {
                key: n,
                className: "dshi_pageNum" + (n === absolutePage ? " dshi_pageNumOn" : ""),
                disabled: busy || n === absolutePage,
                onClick: function () { goToTimelinePage(n); }
              }, String(n));
            });
          })(),
          h("button", {
            className: "dshi_btn",
            disabled: busy || (!hasMore && !hasLocalNext),
            onClick: function () { goToTimelinePage(absolutePage + 1); }
          }, "下一页"),
          // 页脚（评审 q-d294fa1570946fc4 ③）：给用户看的口径放前面（绝对页号 +
          // 界面每页 10 条）；冻结用例钉死的「（每页 20 条）」字面放最后、弱化样式
          // 并加 title 说明（底层单次读取 20 条），字面形式不许动。
          h("span", { className: "dshi_hint" },
            "第 " + absolutePage + " / " + lastKnownPage + " 页 · 界面每页显示 " + LIST_PAGE_SIZE + " 条"),
          h("span", { className: "dshi_hint", title: "底层单次读取 20 条" },
            "（每页 " + TIMELINE_PAGE_SIZE + " 条）")) : null);
    }

    // ── 0.5-4D：投递体检（getStatus.diagnostics.delivery）──────────────────
    // 回答「一张卡没触发，是那段时间没聊到，还是聊到了但没识别出来」：
    // 清单一「从未投递」（服务端三态归因）+ 清单二「高频投递但低使用」。
    // 「生成 spark_update 补丁」只拼参数进下方预览框（可复制），本页绝不调
    // executeTool——应用与否、改成什么内容，永远由用户核对后自行执行。
    // 数据口径：近 7 天有效召回轮次；「投递」= 卡片进入对话附件包，不代表被
    // 使用（used 只由 spark_feedback 记；面板 used 列为累计口径，见服务端
    // coverage.usedScope）。
    function deliveryAttributionText(attr) {
      if (!attr || typeof attr !== "object") return "—";
      if (attr.kind === "no-recall-rounds") {
        return "该卡创建以来还没有任何触发召回的输入（轮次 0）——那段时间没聊到，卡片无需修改。";
      }
      if (attr.kind === "below-threshold") {
        var scored = Number(attr.scoredRounds) || 0;
        var top = typeof attr.topScore === "number" && Number.isFinite(attr.topScore) ? attr.topScore.toFixed(2) : "—";
        return "有召回轮次但分数始终低于阈值（轮次 " + String(Number(attr.rounds) || 0)
          + "，被语义评分 " + scored + " 轮，最高分 " + top + "）。";
      }
      if (attr.kind === "not-scored") {
        // 评审 R14：从未被评分 ≠ 分数不达标；语义未开启（默认 provider=none）时
        // 状态页「重建向量」按钮是禁用的，不得指过去。
        return attr.semanticEnabled === true
          ? "有召回轮次但从未被语义评分（轮次 " + String(Number(attr.rounds) || 0)
            + "）——多半是向量索引过期/缺失，点状态页「重建向量」可修复。"
          : "有召回轮次但从未被语义评分（轮次 " + String(Number(attr.rounds) || 0)
            + "）——语义召回未开启（provider=none）或向量缺失；可在插件设置开启语义召回后再重建。";
      }
      if (attr.kind === "evidence-truncated") {
        // 评审 R6：明细封顶的代价要如实说——证据不足 ≠ 分数不达标。
        return "有召回轮次，但逐卡证据被明细封顶截断（轮次 " + String(Number(attr.rounds) || 0)
          + "，证据不足轮次 " + String(Number(attr.truncatedRounds) || 0)
          + "），无法精确归因；可缩小卡片规模后重看。";
      }
      if (attr.kind === "matched-not-delivered") {
        return "有命中轮次但从未投出（槽满 " + String(Number(attr.slotFullRounds) || 0)
          + " 轮 / 冷却 " + String(Number(attr.seenCooldownRounds) || 0)
          + " 轮）——卡已被识别，只是没挤进 3+2 名额。";
      }
      return String(attr.kind || "—");
    }

    function DeliveryCheckupTab(props) {
      var dataState = useState(null);
      var data = dataState[0];
      var setData = dataState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      // P1-2：本 tab 的会话守卫 holder（与既有数据 tab 同款）。
      var tabGuardState = useState({ sessionId: props.sessionId, gen: 0 });
      var tabGuard = makeTabSessionGuard(props, tabGuardState[0]);
      tabGuard.track();
      // 补丁预览：{ title, text } —— 只进预览框，绝不自动执行 spark_update。
      var patchState = useState(null);
      var patch = patchState[0];
      var setPatch = patchState[1];
      // 逐卡触发词草稿（从未投递卡补触发词用）：id → 输入框文本。
      var triggerDraftState = useState({});
      var triggerDrafts = triggerDraftState[0];
      var setTriggerDrafts = triggerDraftState[1];
      var copyState = useState("");
      var copyFeedback = copyState[0];
      var setCopyFeedback = copyState[1];
      // 两个清单各 10 条一页（与闪回命中同款 paginateRows/pageBar）。
      var neverPageState = useState(1);
      var neverPage = neverPageState[0];
      var setNeverPage = neverPageState[1];
      var lowUsePageState = useState(1);
      var lowUsePage = lowUsePageState[0];
      var setLowUsePage = lowUsePageState[1];

      var load = async function () {
        var origin = tabGuard.mark();
        setError(null);
        try {
          var status = await props.dsh.call("getStatus", props.sessionId, {});
          if (tabGuard.isStale(origin)) return;
          var delivery = status && status.diagnostics && typeof status.diagnostics === "object"
            && status.diagnostics.delivery && typeof status.diagnostics.delivery === "object"
            ? status.diagnostics.delivery
            : { available: false, reason: "服务端未返回 diagnostics.delivery（旧版本插件？）" };
          setData(delivery);
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setData(null); if (!reportSessionUnavailable(e, props, setError)) setError(e);
        }
      };
      useEffect(function () { load(); }, [props.sessionId]);

      var rounds = data && Number.isInteger(data.rounds) && data.rounds >= 0 ? data.rounds : null;
      var coverage = data && Array.isArray(data.coverage) ? data.coverage : [];
      var neverDelivered = data && Array.isArray(data.neverDelivered) ? data.neverDelivered : [];
      var lowUse = data && Array.isArray(data.highDeliveryLowUsage) ? data.highDeliveryLowUsage : [];
      var unavailable = data !== null && data.available === false;
      var writerFailed = data && data.writer && Number.isInteger(data.writer.failed) && data.writer.failed > 0
        ? data.writer.failed
        : null;

      var cardTitle = function (entry) {
        return typeof entry.title === "string" && entry.title !== "" ? entry.title : shortId(String((entry && entry.id) || ""));
      };

      // spark_update 补丁装配（纯本地字符串；绝不调用 executeTool）。
      var buildPatchText = function (entry, patchBody) {
        var args = { id: String((entry && entry.id) || ""), patch: patchBody };
        if (entry && Number.isInteger(entry.revision)) args.expectedRevision = entry.revision;
        return JSON.stringify(args, null, 2);
      };
      var setDraft = function (id, value) {
        var next = Object.assign({}, triggerDrafts);
        next[id] = value;
        setTriggerDrafts(next);
      };
      var makeTriggerPatch = function (entry) {
        var raw = String(triggerDrafts[entry.id] || "");
        var triggers = raw.split(/[,，;；\s]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s !== ""; });
        if (triggers.length === 0) {
          setPatch(null);
          setCopyFeedback("先在输入框里填至少一个新触发词，再生成补丁。");
          return;
        }
        setPatch({ title: "spark_update 补丁 · " + cardTitle(entry), text: buildPatchText(entry, { triggers: triggers }) });
        setCopyFeedback("");
      };
      var makeEphemeralPatch = function (entry) {
        setPatch({ title: "spark_update 补丁 · " + cardTitle(entry), text: buildPatchText(entry, { vitality: "ephemeral" }) });
        setCopyFeedback("");
      };
      var copyPatch = async function () {
        if (!patch || typeof patch.text !== "string" || patch.text === "") {
          setCopyFeedback("暂无补丁可复制。");
          return;
        }
        try {
          await navigator.clipboard.writeText(patch.text);
          setCopyFeedback("已复制到剪贴板。");
        } catch (e) {
          setCopyFeedback("复制失败：" + ((e && e.message) ? String(e.message) : String(e)) + "（请手动选择文本复制）");
        }
      };

      var neverPageData = paginateRows(neverDelivered, neverPage);
      var lowUsePageData = paginateRows(lowUse, lowUsePage);

      return h("div", { className: "dshi_card" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "投递体检"),
          h("button", { className: "dshi_btn", onClick: load }, "刷新")),
        h("div", { className: "dshi_hint" },
          "回答「一张卡没触发，是那段时间没聊到，还是聊到了但没识别出来」。口径：近 7 天有效召回轮次（有触发召回的输入才计一轮）；「投递」= 卡片进入对话附件包，不代表被使用（used 只由 spark_feedback 记）。"),
        ErrorBox(error),
        data === null && !error ? h("div", { className: "dshi_loading" }, "加载中…") : null,
        unavailable ? h("div", { className: "dshi_empty" },
          "投递体检数据暂不可用：" + (data.reason === "state-root-missing"
            ? "诊断账本未配置（stateRoot 缺失）"
            : data.reason === "scope-not-open" ? "记忆 scope 未打开"
            : String(data.reason || data.error || "未知原因"))
          + "（shadow / 只读宿主不落诊断账本；active 运行一段时间后这里才有数据。）") : null,
        data !== null && data.available === true ? h(fragment, null,
          h("div", { className: "dshi_hint" },
            "近 7 天有效召回轮次：" + (rounds === null ? "—" : String(rounds))
            + " · 覆盖卡片 " + coverage.length + " 张"
            + (writerFailed !== null ? " · 诊断落账失败 " + writerFailed + " 次（只告警，不影响投递）" : "")),
          h("div", { className: "dshi_bgroup" },
            h("div", { className: "dshi_cardTitle" }, "从未投递（" + neverDelivered.length + " 张）"),
            neverDelivered.length > 0 ? h("div", null,
              h("div", { className: "dshi_items" }, neverPageData.items.map(function (entry) {
                var attr = entry.attribution || {};
                var patchable = attr.kind !== "no-recall-rounds";
                return h("div", { key: entry.id, className: "dshi_item" },
                  h("div", { className: "dshi_itemHead" },
                    h("span", null, cardTitle(entry)),
                    h("span", { className: "dshi_badge" },
                      attr.kind === "no-recall-rounds" ? "没聊到"
                        : attr.kind === "below-threshold" ? "没识别出来"
                        : attr.kind === "not-scored" ? "从未被评分"
                        : attr.kind === "evidence-truncated" ? "证据不足" : "命中未投出")),
                  h("span", { className: "dshi_hint" }, deliveryAttributionText(attr)),
                  patchable ? h("div", { className: "dshi_row" },
                    h("input", {
                      className: "dshi_input",
                      placeholder: "补触发词（顿号/逗号/空格分隔），如：洋葱, 切菜",
                      value: String(triggerDrafts[entry.id] || ""),
                      onChange: function (e) { setDraft(entry.id, e.target.value); }
                    }),
                    h("button", { className: "dshi_btn", onClick: function () { makeTriggerPatch(entry); } },
                      "生成 spark_update 补丁"))
                  : null);
              })),
              pageBar(neverPageData.page, neverPageData.totalPages, setNeverPage, false))
            : h("div", { className: "dshi_empty" },
              coverage.length === 0
                ? props.modern ? "暂无活跃闪回，保存卡片后可在这里查看投递情况。" : "当前 scope 没有 active 卡片：先用 spark_save 保存几张卡，运行一段时间后再来体检。"
                : "窗口内每张卡都至少投出过一次。")),
          h("div", { className: "dshi_bgroup" },
            h("div", { className: "dshi_cardTitle" }, "高频投递但低使用（" + lowUse.length + " 张）"),
            lowUse.length > 0 ? h("div", null,
              h("div", { className: "dshi_items" }, lowUsePageData.items.map(function (entry) {
                return h("div", { key: entry.id, className: "dshi_item" },
                  h("div", { className: "dshi_itemHead" },
                    h("span", null, cardTitle(entry)),
                    h("span", { className: "dshi_badge" }, "投递 " + entry.deliveries + " 次 · used 0 次")),
                  h("span", { className: "dshi_hint" },
                    "窗口内被投进对话 ≥3 次但从未被标记 used。可考虑降为 ephemeral（更快衰减、减少无效投递）、精简触发词或归档。"),
                  h("div", { className: "dshi_row" },
                    h("button", { className: "dshi_btn", onClick: function () { makeEphemeralPatch(entry); } },
                      "生成 spark_update 补丁")));
              })),
              pageBar(lowUsePageData.page, lowUsePageData.totalPages, setLowUsePage, false))
            : h("div", { className: "dshi_empty" }, "没有「反复投递却从未被标记有用」的卡片。")),
          patch ? h("div", { className: "dshi_bgroup" },
            h("div", { className: "dshi_cardTitle" }, patch.title + "（预览，不自动写入）"),
            h("pre", { className: "dshi_hint", style: { whiteSpace: "pre-wrap", userSelect: "all", margin: "0" } }, patch.text),
            h("div", { className: "dshi_row" },
              h("button", { className: "dshi_btn", onClick: copyPatch }, "复制补丁"),
              copyFeedback !== "" ? h("span", { className: "dshi_hint" }, copyFeedback) : null),
            h("div", { className: "dshi_hint" },
              "核对无误后，请用命令行 spark_update 或「闪回图谱」的卡片编辑自行应用；本页绝不自动执行写操作。"))
          : null)
        : null);
    }

    // 0.5-13-4：九页签收敛为八页签（用户拍板的 0.5 信息架构）。
    // id 只改界面口径，wire 方法一律不变；旧 id 作为别名仍可挂载（见 TAB_ALIASES）。
    var TABS = [
      { id: "overview", label: "概览" },
      { id: "topics", label: "专题记忆" },
      { id: "candidates", label: "专题整理" },
      { id: "flashbacks", label: "闪回" },
      { id: "soul", label: "人设与核心" },
      { id: "delivery", label: "投递体检" },
      { id: "timeline", label: "最近变更" },
      { id: "budgets", label: "设置" }
    ];
    // 旧 id → 新 id 别名：既有用例/深链挂载 status / memory / graph 时仍渲染对应
    // 合并页（不发死路由、不出现灰 tab）。别名只影响渲染与高亮判定，tab 状态本身
    // 保留用户/测试传入的原值。
    var TAB_ALIASES = { status: "overview", memory: "topics", groups:"topics", "candidates/groups":"topics", "soul/core":"core", graph: "flashbacks" };
    function resolveTabId(id) {
      var raw = String(id == null ? "" : id);
      return Object.prototype.hasOwnProperty.call(TAB_ALIASES, raw) ? TAB_ALIASES[raw] : raw;
    }

    // R6 追加：inert / shadow 时数据 tab 一律渲染「未配置」占位——不让用户点进去
    // 吃 UNSUPPORTED/NOT_CONFIGURED 错误。getStatus 在三种模式下都可用，故以它探活。
    // （shadow 收窄语义：shadow 只用于装配期探活，不提供数据浏览。）
    function ModePlaceholder(mode) {
      var inert = mode === "inert";
      return h("div", { className: "dshi_card" },
        h("div", { className: "dshi_cardTitle" }, inert ? "未配置（inert）" : "shadow 模式——数据界面停用"),
        h("div", { className: "dshi_hint" }, inert
          ? "插件尚未配置 dataRoot / stateRoot（inert）：面板仅用于装配期探活，不提供数据浏览。配置根目录并重新加载后，记忆 / 图谱 / 候选界面才会启用。"
          : "shadow 模式仅用于装配期探活，不提供数据浏览（getStatus 除外，其余操作服务端一律拒绝且永不触盘）。配置 dataRoot / stateRoot 并切换 active 后启用。"));
    }

    // 宿主 session 列表拉取的自动重试（owner 实机：首帧拿列表时远端 session 命名空间
    // 尚未就绪 / session.list 一次瞬时失败，旧代码只拉一次就永久退化成手填输入框）。
    // 最多 3 次尝试，失败后分别等 300ms、900ms 再试；判定成功只看「拿到数组」——
    // 空数组也是一次明确的成功回答（宿主说“没有会话”），不能当失败继续重试。
    var SESSION_LIST_ATTEMPTS = 3;
    var SESSION_LIST_RETRY_DELAYS = [300, 900];
    // R3（0.5 债）：重试等待的 clock 依赖可注入（now / setTimeout / clearTimeout），
    // 默认真实现。测试注入假时钟推进时间验证重试节奏（到点才重试 / 未到点不重试 /
    // 成功后不再重试），不再依赖真等待；等待常量 [300, 900] 不变，不许靠调小时间「变快」。
    // clearTimeout 当前无取消路径消费（重试循环严格串行，无提前退出），随 clock
    // 面对齐全局 timer API 全量注入，供取消语义扩展时直接取用。
    var SESSION_RETRY_REAL_CLOCK = {
      now: function () { return Date.now(); },
      setTimeout: function (fn, ms) { return setTimeout(fn, ms); },
      clearTimeout: function (id) { return clearTimeout(id); }
    };
    var sessionRetryClock = SESSION_RETRY_REAL_CLOCK;
    // 测试注入入口：传完整三件套的假时钟生效；传 null/undefined 恢复真实现；
    // 形状不全返回 false 且不生效（防半截 clock 静默破坏重试节奏）。
    function setSessionRetryClock(next) {
      if (next === null || next === undefined) {
        sessionRetryClock = SESSION_RETRY_REAL_CLOCK;
        return true;
      }
      if (!next || typeof next.now !== "function" || typeof next.setTimeout !== "function" || typeof next.clearTimeout !== "function") return false;
      sessionRetryClock = next;
      return true;
    }
    function delayMs(ms) {
      return new Promise(function (resolve) { sessionRetryClock.setTimeout(resolve, ms); });
    }
    async function listSessionsWithRetry(dsh, currentSessionId) {
      for (var attempt = 0; attempt < SESSION_LIST_ATTEMPTS; attempt++) {
        if (attempt > 0) await delayMs(SESSION_LIST_RETRY_DELAYS[attempt - 1]);
        var items;
        try {
          items = await dsh.listSessions(currentSessionId);
        } catch (error) {
          items = null; // buildApi 设计上不抛；这里防御第三方 dsh 实现抛错
        }
        if (Array.isArray(items)) return items;
      }
      return null;
    }

    // 会话下拉文案：有标题 → 标题（超过 60 个字符按 code point 截断并加 "…"，不劈开
    // 中文/代理对）；没有标题 → sessionId。完整 sessionId 走 option 的 title 属性。
    var SESSION_LABEL_LIMIT = 60;
    function sessionOptionLabel(item) {
      var title = item && typeof item.title === "string" ? item.title : "";
      if (title === "") return String((item && item.sessionId) || "");
      var chars = Array.from(title);
      return chars.length > SESSION_LABEL_LIMIT
        ? chars.slice(0, SESSION_LABEL_LIMIT).join("") + "…"
        : title;
    }

    // ── F7 只读黄条（数据源：getStatus.diagnostics.readonly = guard.status()）──
    // 文案不是报错、不用红色；owner 缺字段回退 PID；末尾按拍板写明边界：
    // 预算等 profile 配置走宿主 configForms，不经过本插件的写锁。
    function readonlySinceText(holder) {
      var sinceMs = null;
      if (holder && Number.isFinite(holder.startedAt)) sinceMs = holder.startedAt;
      else if (holder && typeof holder.acquiredAt === "string" && Number.isFinite(Date.parse(holder.acquiredAt))) sinceMs = Date.parse(holder.acquiredAt);
      if (sinceMs === null) return null;
      var d = new Date(sinceMs);
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    function readonlyBannerText(info) {
      var holder = info && info.holder && typeof info.holder === "object" ? info.holder : null;
      var pid = holder && Number.isFinite(holder.pid) ? holder.pid : null;
      var hhmm = pid === null ? null : readonlySinceText(holder);
      var head = pid === null
        ? "另一实例正在写入，当前只读。"
        : (hhmm === null ? "另一实例正在写入，当前只读（PID " + pid + "）。" : "另一实例正在写入，当前只读（PID " + pid + " 自 " + hhmm + " 起）。");
      return head + "本插件的写操作已停用；profile 配置修改由宿主管理，不受此限制。";
    }

    // 各数据页置灰提示（按钮 disabled + 页内一行黄字说明原因）。
    var READONLY_HINT_TEXT = "另一实例正在写入，当前只读：写操作已停用，恢复后可再次编辑。";

    // 0.6 面板。旧宿主没有目录能力时仍走原面板，不向模型增加工具。
    const sections06 = [
      ["overview", "概览", "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z"],
      ["soul", "人设卡", "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21a8 8 0 0 1 16 0", "记忆管理"],
      ["core", "核心记忆", "M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15"],
      ["topics", "专题记忆", "M5 3h14v18l-7-5-7 5z"],
      ["flashbacks", "闪回图谱", "M14 2 4 14h7l-1 8 10-13h-7z"],
      ["candidates", "整理建议", "M10 4q0 9 8 9-8 0-8 9 0-9-8-9 8 0 8-9 M19 2v6m-3-3h6", "记忆维护"],
      ["archive", "已归档", "M3 4h18v5H3z M5 9v11h14V9 M10 13h4"],
      ["timeline", "最近变更", "M3 4v6h6 M3 10a9 9 0 1 1 1 7 M12 7v6l4 2", "活动与诊断"],
      ["delivery", "召回诊断", "M2 12h5l3-9 4 18 3-9h5"],
      [
        "budgets",
        "设置",
        "M3 6h6m4 0h8 M3 12h12m4 0h2 M3 18h3m4 0h11 M9 4h4v4H9z M15 10h4v4h-4z M6 16h4v4H6z",
        " ",
      ],
    ];
    function icon06(path) {
      return h(
        "svg",
        {
          "aria-hidden": true,
          width: 17,
          height: 17,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.65,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        },
        h("path", { d: path }),
      );
    }
    const el06 = (cls, ...children) => h("div", { className: "si-" + cls }, ...children);
    const btn06 = (label, click, cls = "", props = {}) =>
      h("button", { type: "button", className: "si-btn " + cls, onClick: click, ...props }, label);
    const option06 = (value, label) => h("option", { key: value, value }, label);
    const fmt06 = n => Number(n || 0).toLocaleString("en-US");
    // 定稿中的小图是入口标志。卡片数量来自本卡的簇概览，图上的圆点不代表实际记忆。
    function MiniGraph06() {
      return h("svg", { className: "si-mini", "aria-hidden": true, width: 69, height: 37, viewBox: "0 0 69 37" },
        h("path", { d: "M9 11 31 20 50 6M31 20 15 30M31 20 60 27", stroke: "currentColor", fill: "none", strokeWidth: 1.6 }),
        h("circle", { cx: 31, cy: 20, r: 6, fill: "var(--accent)" }),
        h("circle", { cx: 9, cy: 11, r: 4, fill: "#4584e7" }),
        h("circle", { cx: 15, cy: 30, r: 3.5, fill: "var(--good)" }),
        h("circle", { cx: 50, cy: 6, r: 4.5, fill: "#9562e2" }),
        h("circle", { cx: 60, cy: 27, r: 4, fill: "#4584e7" }));
    }

    function Home06({ status, go, library, dsh, sessionId, preview }) {
      const [cards, setCards] = useState(null);
      const enabled = status.capabilities.l2;
      useEffect(() => {
        setCards(null);
        if (!enabled) return;
        let active = true;
        dsh.call("getGraph", sessionId, { level: 1 }).then(graph => {
          if (active && graph?.scope === status.scope && Number.isInteger(graph.total)) setCards(graph.total);
        }).catch(() => {}); // 统计不可用时仍可进入图谱。
        return () => { active = false; };
      }, [sessionId, status.scope, enabled]);
      const pending = library?.review?.items?.filter(i => !i.ignored).length;
      const sparkText = !enabled ? "闪回已关闭" : cards === null ? "" : fmt06(cards) + " 张卡片";
      const caption = (title, text) => h("span", { className: "si-caption" },
        h("strong", null, title), h("small", null, text));
      const arrow = () => h("span", { className: "si-arrow", "aria-hidden": true }, "›");
      const o = status.occupancy || {},
        soft = status.diagnostics.coreSoftAt;
      function gauge(title, n, max, tab, threshold) {
        const p = max ? (n / max) * 100 : 0,
          warn = n >= threshold;
        return el06(
          "gauge",
          el06(
            "line",
            h("strong", null, title),
            h("small", { className: warn ? "si-warn" : "si-good" }, warn ? "建议整理" : "正常"),
            el06("space"),
            fmt06(n) + " / " + fmt06(max),
            h("b", null, p.toFixed(1) + "%"),
          ),
          el06(
            "meter",
            h("i", { style: { width: Math.min(100, p) + "%", background: warn ? "#ea7113" : "#0ba77e" } }),
            threshold < max && h("em", { style: { left: (threshold / max) * 100 + "%" } }),
          ),
          el06(
            "line",
            h("small", null, tab === "soul" ? "独立额度 · 不占核心空间" : "含专题目录 · 软水位 " + fmt06(soft)),
            el06("space"),
            btn06("查看 ›", () => go(tab), "link"),
          ),
        );
      }
      const features = [
        ["l2", "闪回记忆", 4],
        ["organize", "候选整理", 5],
        ["forgetting", "遗忘归档", 6],
        ["semantic", "语义召回", 8],
        ["tools", "记忆工具", 2],
        ["sections", "分区写入", 3],
      ];
      const active = features.filter(([k]) => status.capabilities[k]).length;
      return el06(
        "home",
        el06(
          "title",
          h("h2", null, "概览"),
          el06("space"),
          h("small", { className: "si-good" }, status.diagnostics.readonly?.writable === false ? "只读" : "运行中"),
        ),
        el06(
          "ribbon",
          h("span", null, preview ? "预览人设" : "当前人设"),
          h("strong", null, status.scope || "global"),
          h("i"),
          h("i"),
          h("i"),
        ),
        el06(
          "paper",
          el06("line", h("h3", null, "记忆水位"), el06("space"), h("small", null, "按 UTF-16 计数")),
          el06(
            "gauges",
            gauge("人设卡", o.l0Chars, o.l0Budget, "soul", o.l0Budget),
            gauge("核心记忆", o.l1Chars, o.l1HardCap, "core", soft),
          ),
        ),
        el06(
          "paper",
          el06(
            "line",
            h("h3", null, "功能状态"),
            h("small", null, "已启用 " + active + " / 6"),
            el06("space"),
            btn06("管理功能 ›", () => go("budgets"), "link"),
          ),
          el06(
            "features",
            features.map(([k, label, i]) =>
              h(
                ["semantic","l2","forgetting","tools"].includes(k) ? "button" : "div",
                { key: k, className: status.capabilities[k] ? "si-feature on" : "si-feature",
                  onClick: ["semantic","l2","forgetting","tools"].includes(k) ? ()=>go("budgets",({semantic:"recall",l2:"spark",forgetting:"auto",tools:"general"})[k]) : undefined },
                icon06(sections06[i][2]),
                label,
                el06("space"),
                h("small", null, status.capabilities[k] ? "开启" : "关闭"),
              ),
            ),
          ),
        ),
        el06(
          "shortcuts",
          btn06(h(fragment, null,
            icon06(sections06[4][2]),
            caption("闪回图谱", [status.scope, sparkText].filter(Boolean).join(" · ")),
            h(MiniGraph06), arrow()),
            () => go("flashbacks"), "si-jump", { "data-role": "home-graph" }),
          el06("topic-jump",
            btn06(h(fragment, null, icon06(sections06[3][2]),
              caption("专题记忆", library ? "当前可见 · " + fmt06(library.topics.filter(t => !t.archived).length) + " 篇" : "查看专题")),
              () => go("topics"), "jump-main", { "data-role": "home-topics" }),
            status.diagnostics.suggestionsVersion && btn06(h(fragment, null, icon06(sections06[5][2]),
              pending ? fmt06(pending) + " 条建议" : "整理建议"),
              () => go("candidates"), "suggest", { "data-role": "home-suggestions" }),
            arrow()),
        ),
      );
    }

    function Archived06({ call, scope, focus }) {
      const [list, setList] = useState(null),
        [id, setId] = useState(""),
        [detail, setDetail] = useState(null);
      const [error, setError] = useState(""),
        [q, setQ] = useState("");
      useEffect(() => {
        let live = true;
        call("getMemoryView", { archivedSparks: true })
          .then(v => {
            if (v.scope !== scope) throw Error("人设已变化，请刷新。");
            if (live) setList(v.archivedSparks);
          })
          .catch(e => {
            if (live) setError(e.message);
          });
        return () => {
          live = false;
        };
      }, [scope]);
      useEffect(() => {
        if (focus?.type === "spark") setId(focus.id);
      }, [focus?.seq]);
      useEffect(() => {
        if (!id) return;
        let live = true;
        setDetail(null);
        setError("");
        call("executeTool", { name: "spark_read", args: { id } })
          .then(card => {
            if (card.scope !== scope || card.state !== "archived") throw Error("该卡片已变化，请重新查找。");
            if (live) setDetail(card);
          })
          .catch(e => {
            if (live) setError(e.message);
          });
        return () => {
          live = false;
        };
      }, [id]);
      if (!list?.length && !id && !error) return null;
      return el06(
        "paper",
        el06("line", h("h3", null, "已归档闪回"), h("small", null, "仅供查看 · 当前版本不支持恢复")),
        error && el06("warn", error),
        list?.length > 0 &&
          h(
            "details",
            null,
            h("summary", null, "查看 " + list.length + " 张卡片"),
            h("input", { placeholder: "筛选已归档闪回", value: q, onChange: e => setQ(e.target.value) }),
            list
              .filter(s => (s.title + " " + s.summary).toLowerCase().includes(q.trim().toLowerCase()))
              .map(s => btn06(s.title, () => setId(s.id), "link", { key: s.id })),
          ),
        id &&
          h(
            Dialog06,
            { title: detail?.title || "已归档闪回", close: () => setId("") },
            error || (detail ? h("pre", { className: "si-body" }, detail.content) : "读取中…"),
          ),
      );
    }

    const toolLabels06 = {full:"完整",standard:"标准",lite:"轻量"};
    function ToolMode06({scope, surface, readOnly, setSnapshot, snap}) {
      const [draft, choose] = useState(null), [busy,setBusy] = useState(false), [error,setError] = useState("");
      if (!surface || surface.degraded) return null;
      const saved = snap?.value?.toolMode ?? surface.mode;
      const selected = draft || saved, profiles = surface.profiles;
      const costs = profiles[selected], base = profiles.full.json;
      const save = async () => {
        if (readOnly || busy || !draft || draft === saved) return;
        setBusy(true);
        setError("");
        try {
          const result = await scope.mutate([{op:"set",path:["toolMode"],value:draft}],snap.revision);
          const next = scope.getSnapshot();
          setSnapshot(next);
          if (result === false || next?.status !== "ready" || next.value?.toolMode !== draft)
            throw Error("请重新打开设置核对所选模式。");
          choose(null);
        } catch (e) { setError("未能确认保存。" + e.message); }
        finally { setBusy(false); }
      };
      return h("div",{className:"si-paper","data-role":"tool-mode"},
        el06("line",h("h3",null,"模型工具"),el06("space"),h("small",null,
          "运行中 · " + toolLabels06[surface.mode] + " · " + profiles[surface.mode].count + " 个")),
        h("small",null,"只调整模型可用的工具。记忆面板保留全部管理能力，三档都提醒助手主动记录长期记忆。"),
        h("div",{style:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,210px),1fr))",gap:12}},
          ["full","standard","lite"].map(key=>{
            const item = profiles[key], active = selected === key;
            return h("button",{type:"button",key,"data-role":"tool-mode-"+key,"aria-pressed":active,
              className:"si-btn", disabled:busy || readOnly, title: readOnly ? "当前访问为只读" : undefined, onClick:()=>{if(readOnly)return;choose(key);setError("");},
              style:{display:"block",textAlign:"left",whiteSpace:"normal",padding:14,
                borderColor:active?"var(--accent)":undefined,background:active?"var(--hover)":undefined}},
              el06("line",h("strong",null,toolLabels06[key] + " · " + item.count + " 个"),
                key==="standard" && h("small",{className:"si-good"},"推荐")),
              el06("meter",h("i",{style:{width:item.json/base*100+"%"}})),
              h("small",null,fmt06(item.json)+" 字符 · "+(key==="full"?"全部工具":"减少 "+((1-item.json/base)*100).toFixed(1)+"%")));
          })),
        h("div",null,({
          full:"保留全部工具，适合依赖原工具名称的工作流。",
          standard:"保留人设、核心、专题和闪回的日常读写。分组、连线、图谱和反馈通过面板管理。",
          lite:"在标准模式基础上，人设编辑和闪回归档也交给你在面板操作。"
        })[selected]),
        h("small",null,"工具说明 "+fmt06(costs.top)+" 字符 · 参数说明 "+fmt06(costs.params)+" 字符。上图统计名称、说明和输入格式的 JSON 长度，不含宿主包装，不计入核心水位。"),
        saved!==surface.mode && el06("warn","已保存「"+toolLabels06[saved]+"」。重启 DSH 后生效，当前仍使用「"+toolLabels06[surface.mode]+"」。"),
        error && el06("warn",error),
        el06("line",btn06(busy?"保存中…":"保存工具模式",save,"primary",{
          disabled:busy || readOnly || selected===saved || snap?.status!=="ready" || !scope?.mutate}),
          h("small",null,"重启 DSH 后生效，适用于所有工作区。")));
    }

    function Health06({ status, call }) {
      const [view, setView] = useState(null),
        [error, setError] = useState("");
      useEffect(() => {
        let live = true;
        call("getMemoryView", {})
          .then(v => {
            if (live && v.scope === status.scope) setView(v);
          })
          .catch(e => {
            if (live) setError(e.message);
          });
        return () => {
          live = false;
        };
      }, [status.scope]);
      const d = status.diagnostics,
        semantic = d.semantic;
      const labels = {
        current: "使用当时的目录",
        fallback: "沿用上次有效内容",
        overridden: "宿主完整提示词覆盖",
        placeholder: "超限，仅有修复提示",
        unavailable: "未完成",
        unknown: "暂无记录",
      };
      return el06(
        "paper",
        el06(
          "line",
          h("h3", null, "系统诊断"),
          h("small", null, d.started ? "服务已就绪" : "尚未就绪"),
          h("small", null, d.readonly?.writable === false ? "只读" : "可写"),
        ),
        error && el06("warn", error),
        view &&
          el06(
            "line",
            "最近装配",
            labels[view.l1.lastAssembly] || view.l1.lastAssembly || "暂无记录",
            h("small", null, "装配结果不代表已投递"),
          ),
        view?.l1.indexDiagnostics?.map((v, i) => h("small", { key: i }, v.message || v.code || String(v))),
        el06(
          "line",
          "语义召回",
          !semantic?.enabled
            ? "未启用"
            : semantic.lastError
              ? "处理失败"
              : !semantic.modelInstalled
                ? "缺少模型"
                : !semantic.ready
                  ? "模型尚未就绪"
                  : "已就绪",
          semantic?.enabled &&
            h("small", null, semantic.model + " · " + (semantic.vectors ?? "未知") + " 条向量"),
        ),
        h(
          "details",
          null,
          h("summary", null, "存储位置与写入权"),
          el06(
            "stack",
            "记忆目录 · " + (d.dataRoot || "未配置"),
            "运行记录 · " + (d.stateRoot || "未配置"),
            d.readonly?.writable === false && readonlyBannerText(d.readonly),
          ),
        ),
      );
    }

    function Model06({ scope, readOnly, runtime }) {
      const snap = scope?.getSnapshot?.(),
        cfg = snap?.value?.semantic;
      const [draft, setDraft] = useState(null),
        [notice, setNotice] = useState(""),
        [busy, setBusy] = useState(false);
      if (!cfg || snap.status !== "ready") return el06("warn", "暂时无法读取语义召回设置。");
      const presets = [
        ["Small · 标准", "Xenova/bge-small-zh-v1.5", 512, "fp32"],
        ["Small · 轻量", "Xenova/bge-small-zh-v1.5", 512, "q8"],
        ["Base · 量化", "Xenova/bge-base-zh-v1.5", 768, "q8"],
        ["M3 · 多语言", "Xenova/bge-m3", 1024, "q8"],
      ];
      const v = draft || { ...cfg.local, provider: cfg.provider, revision: snap.revision };
      const index = presets.findIndex(
        ([, model, dims, dtype]) => model === v.model && dims === v.dims && dtype === v.dtype,
      );
      const save = async () => {
        if (!draft || busy) return;
        setBusy(true);
        setNotice("");
        try {
          const local = { ...cfg.local, model: v.model, dims: v.dims, dtype: v.dtype };
          const saved = await scope.mutate(
            [{ op: "set", path: ["semantic"], value: { ...cfg, provider: v.provider, local } }],
            v.revision,
          );
          if (saved !== true) return setNotice("召回设置未保存，请刷新配置后重试。");
          setNotice("已保存。重启 DSH 后可下载所选模型并重建向量。");
          setDraft(null);
        } catch (e) {
          setNotice(e.message);
        } finally {
          setBusy(false);
        }
      };
      const pending =
        runtime &&
        (runtime.provider !== cfg.provider || ["model", "dtype", "dims"].some(k => runtime[k] !== cfg.local[k]));
      return el06(
        "paper",
        h("h3", null, "语义召回"),
        el06(
          "line",
          h(
            "label",
            null,
            "使用方式 ",
            h(
              "select",
              {
                value: v.provider,
                disabled: busy || readOnly,
                onChange: e => setDraft({ ...v, provider: e.target.value }),
              },
              option06("none", "关闭"),
              option06("local", "本地模型"),
              (cfg.provider === "api" || cfg.api?.endpoint) && option06("api", "已有接口配置"),
            ),
          ),
          h(
            "label",
            null,
            "向量模型 ",
            h(
              "select",
              {
                value: index,
                disabled: busy || readOnly,
                onChange: e => {
                  const [, model, dims, dtype] = presets[Number(e.target.value)];
                  setDraft({ ...v, model, dims, dtype });
                },
              },
              index === -1 && option06(-1, v.model + " · " + v.dtype),
              presets.map(([name, , dims, dtype], i) => option06(i, name + " · " + dims + " 维 / " + dtype)),
            ),
          ),
          btn06("保存召回设置", save, "primary", { disabled: busy || readOnly || !draft }),
        ),
        h("small", null, "当前运行时采用平均池化。切换模型后需要重启并重建索引。模型越大，通常占用的内存越多。"),
        (notice || pending) && el06("info", notice || "新设置将在重启 DSH 后生效。下方显示正在运行的配置。"),
      );
    }

    // 选卡只改变面板。仅保存默认卡或确认对话绑定时写宿主配置。
    function Cards06({ p, cards, shown, pick, editor, disabled, afterWrite, children }) {
      const [dialog, setDialog] = useState(null);
      const [name, setName] = useState(""),
        [body, setBody] = useState("");
      const [target, setTarget] = useState(""),
        [choice, setChoice] = useState("");
      const [error, setError] = useState(""),
        [pending, setPending] = useState(false);
      const scope = p.dsh.configScope?.(),
        snap = scope?.getSnapshot?.();
      const cfg = snap?.status === "ready" ? snap.value : null;
      const path = normalizeWorkspaceKey(p.workspaceTargetPath);
      const mapped = cfg?.sessionPersonas?.find(s => s.sessionId === p.sessionId);
      const spaces = cfg?.workspacePersonas || [];
      const exact = spaces.find(s => normalizeWorkspaceKey(s.workspace) === path);
      const inherited = spaces
        .filter(s => isWorkspacePrefix(normalizeWorkspaceKey(s.workspace), path))
        .sort((a, b) => b.workspace.length - a.workspace.length)[0];
      const fallback = exact || inherited;
      const base = (fallback ? fallback.persona : cfg?.defaultPersona) || "global";
      const lock = disabled || pending || p.readOnly;
      const open = type => {
        setName("");
        setBody(type === "copy" ? editor?.l0.text || "" : "");
        setError("");
        setDialog({ type, snap, destination: shown.name });
        setTarget(path ? "workspace" : "all");
        setChoice(path ? (exact ? exact.persona || "global" : "") : cfg?.defaultPersona || "global");
      };
      const close = () => {
        if (!pending) setDialog(null);
      };
      const save = async () => {
        if (lock) return;
        setPending(true);
        setError("");
        const type = dialog.type,
          fresh = type === "new" || type === "copy";
        try {
          if (fresh) {
            if (!name.trim() || !body.trim()) throw Error("请填写卡名和人设正文。");
            await p.dsh.call("executeTool", p.sessionId, {
              name: "soul_update",
              createCard: name.trim(),
              args: { content: body, expectedRevision: null },
            });
          } else {
            const before = dialog.snap,
              values = before.value;
            const patch = async (key, value) => {
              const saved = await scope.mutate([{ op: "set", path: [key], value }], before.revision);
              if (saved !== true) throw Error("人设设置未保存，请重新打开确认框并核对配置。");
            };
            const persona = value => (value === "global" ? null : value);
            if (type === "defaults") {
              if (target === "all") await patch("defaultPersona", persona(choice));
              else {
                const next = (values.workspacePersonas || []).filter(
                  s => normalizeWorkspaceKey(s.workspace) !== path,
                );
                if (choice) next.push({ workspace: p.workspaceTargetPath, persona: persona(choice) });
                await patch("workspacePersonas", next);
              }
            } else {
              const next = (values.sessionPersonas || []).filter(s => s.sessionId !== p.sessionId);
              if (type === "apply") next.push({ sessionId: p.sessionId, persona: persona(dialog.destination) });
              await patch("sessionPersonas", next);
            }
          }
          setDialog(null);
          await afterWrite(
            fresh ? "已创建人设卡，尚未应用到对话。" : "已保存，下一轮对话生效。",
            fresh ? name.trim() : null,
          );
        } catch (e) {
          setError(e.message || "保存失败，请刷新后重试");
        } finally {
          setPending(false);
        }
      };
      const options = [...new Set([...cards.map(c => c.name), base, cfg?.defaultPersona].filter(Boolean))];
      const type = dialog?.type;
      const session = p.sessions.find(s => s.sessionId === p.sessionId);
      return el06(
        "persona",
        el06(
          "line",
          h("h2", null, "人设卡"),
          el06("space"),
          btn06("复制人设", () => open("copy"), "", { disabled: lock || !editor?.l0.text }),
          btn06("新建人设卡", () => open("new"), "primary", { disabled: lock }),
        ),
        el06(
          "decks",
          el06(
            "paper si-library",
            h("h3", null, "我的人设卡"),
            cards.map(c =>
              btn06(
                h(
                  fragment,
                  null,
                  h("b", { className: "si-initial" }, Array.from(c.name)[0].toUpperCase()),
                  h(
                    "span",
                    null,
                    c.name,
                    h(
                      "small",
                      null,
                      [c.name === p.scope && "对话使用", c.name === base && "默认"].filter(Boolean).join(" · "),
                    ),
                  ),
                ),
                () => pick(c.name),
                "deck",
                { key: c.ref, "aria-pressed": shown.name === c.name },
              ),
            ),
            h("small", null, "选卡只预览，人设、核心和闪回会一起切换。保存修改会写入选中的卡。"),
          ),
          el06(
            "stack",
            el06(
              "paper",
              el06(
                "line",
                h("h3", null, path ? "工作区默认人设" : "默认人设"),
                h("strong", null, cfg ? base : "暂不可用"),
                path && !exact && h("small", null, inherited ? "继承上级工作区" : "跟随全局"),
                el06("space"),
                btn06("设置默认人设", () => open("defaults"), "", { disabled: lock || !cfg }),
              ),
              h(
                "div",
                {
                  className: "si-session",
                  onChangeCapture: e => {
                    if (disabled && !window.confirm("切换对话会放弃未保存的修改，继续吗？")) e.stopPropagation();
                  },
                },
                p.sessionControl,
                mapped && btn06("恢复默认", () => open("clear"), "", { disabled: lock }),
                btn06(
                  shown.name === p.scope ? "设为专属" : "使用 " + shown.name,
                  () => open("apply"),
                  "primary",
                  { disabled: lock || !cfg || (!!mapped && shown.name === p.scope) },
                ),
              ),
              h("small", null, "对话使用 " + p.scope + (mapped ? " · 对话专属" : " · 跟随默认")),
            ),
            children,
          ),
        ),
        dialog &&
          h(
            Dialog06,
            {
              title: {
                new: "新建人设卡",
                copy: "复制人设",
                apply: "切换对话人设",
                clear: "恢复默认人设",
                defaults: "设置默认人设",
              }[type],
              close,
            },
            type === "new" || type === "copy"
              ? h(
                  fragment,
                  null,
                  h(
                    "label",
                    null,
                    "卡名",
                    h("input", {
                      value: name,
                      onChange: e => setName(e.target.value),
                      maxLength: 128,
                      autoFocus: true,
                    }),
                  ),
                  h(
                    "label",
                    null,
                    "人设正文",
                    h("textarea", { value: body, rows: 9, onChange: e => setBody(e.target.value) }),
                  ),
                  h("small", null, "只创建人设正文，不复制记忆，也不会自动应用到对话。"),
                )
              : type === "defaults"
                ? h(
                    fragment,
                    null,
                    h(
                      "label",
                      null,
                      "使用范围",
                      h(
                        "select",
                        {
                          value: target,
                          onChange: e => {
                            setTarget(e.target.value);
                            setChoice(
                              e.target.value === "all"
                                ? cfg.defaultPersona || "global"
                                : exact
                                  ? exact.persona || "global"
                                  : "",
                            );
                          },
                        },
                        path && option06("workspace", "仅当前工作区"),
                        option06("all", "所有工作区的后备默认卡"),
                      ),
                    ),
                    h(
                      "label",
                      null,
                      "默认人设",
                      h(
                        "select",
                        { value: choice, onChange: e => setChoice(e.target.value) },
                        target === "workspace" && option06("", "跟随上级或全局"),
                        options.map(v => option06(v, v)),
                      ),
                    ),
                    h("small", null, "仅影响跟随默认的对话。生效卡变化时，下一轮会重建上下文缓存。"),
                  )
                : h(
                    fragment,
                    null,
                    h("strong", null, session?.title || p.sessionId),
                    el06("info", p.scope + " → " + (type === "clear" ? "跟随默认" : dialog.destination)),
                    h("p", null, "下一轮使用目标卡的人设、核心和闪回。原有记忆保留，换卡会重建上下文缓存。"),
                  ),
            error && el06("warn", error),
            btn06(
              pending
                ? "保存中…"
                : {
                    new: "创建人设卡",
                    copy: "创建人设卡",
                    defaults: "保存默认人设",
                    apply: "确认应用",
                    clear: "确认恢复默认",
                  }[type],
              save,
              "primary",
              { disabled: lock },
            ),
          ),
      );
    }

    function Editor06({ layer, view, shown, dirty, setChanged, readOnly, call, afterWrite, refresh }) {
      const [draft, setDraft] = useState(null),
        [diff, setDiff] = useState(false);
      const [error, setError] = useState(""),
        [pending, setPending] = useState(false);
      const [rejected, setRejected] = useState(null);
      const core = layer === "l1",
        data = view?.[layer];
      const original = (core ? data?.body : data?.text) || "",
        text = draft ?? original;
      const changed = text !== original;
      const conflicted = rejected !== null && rejected.revision === data?.revision;
      useEffect(() => {
        if (!data) return;
        dirty.current = changed;
        setChanged(changed);
      }, [data, changed]);
      const edit = value => {
        setDraft(value);
        dirty.current = value !== null && value !== original;
        setChanged(dirty.current);
        if (!conflicted) setError("");
      };
      useEffect(
        () => () => {
          dirty.current = false;
          setChanged(false);
        },
        [],
      );
      const save = async () => {
        if (conflicted || !changed || pending || readOnly || !data) return;
        setPending(true);
        setError("");
        try {
          await call("executeTool", {
            name: core ? "core_write" : "soul_update",
            cardRef: shown.ref,
            args: { content: text, expectedRevision: data.revision },
          });
          edit(null);
          setDiff(false);
          await afterWrite(core ? "核心记忆已保存。" : "人设卡已保存。", shown.name);
        } catch (e) {
          if (e.code === "REVISION_CONFLICT") setRejected({ revision: data.revision });
          setError(e.code === "REVISION_CONFLICT" ? "内容已变化，草稿已保留。请先读取最新版本并核对差异。" : e.message);
        } finally {
          setPending(false);
        }
      };
      return el06(
        "paper",
        el06(
          "line",
          h("h3", null, core ? "核心记忆" : "人设正文"),
          h("strong", null, shown.name),
          el06("space"),
          h("small", null, changed ? "有未保存的修改" : core ? "与专题目录共用容量" : "独立计算容量"),
        ),
        data &&
          h("textarea", {
            className: "si-editor",
            "aria-label": core ? "核心正文" : "人设正文",
            value: text,
            readOnly: readOnly || pending,
            onChange: e => edit(e.target.value),
          }),
        data &&
          el06(
            "line",
            btn06(pending ? "保存中…" : "保存修改", save, "primary", {
              disabled: conflicted || pending || readOnly || !changed,
            }),
            btn06(diff ? "收起改动" : "对比改动", () => setDiff(!diff)),
            btn06(
              "还原",
              () => {
                edit(null);
                setDiff(false);
              },
              "",
              { disabled: !changed || pending },
            ),
            el06("space"),
            h(
              "small",
              null,
              fmt06(text.length) +
                " / " +
                fmt06(core ? data.hardCap : data.budget) +
                " 字符" +
                (core ? " · 另有目录 " + fmt06(data.chars - original.length) + " 字符" : ""),
            ),
          ),
        error && el06("warn", error,
          btn06("读取最新版本", () => { setDiff(true); setError(""); refresh(); }, "link")),
        data && diff &&
          el06(
            "compare",
            el06("stack", h("strong", null, "已保存"), h("pre", null, original)),
            el06("stack", h("strong", null, "草稿"), h("pre", null, text)),
          ),
      );
    }

    function Find06({ call, close, visit, term, change, scope }) {
      const [rows, setRows] = useState(null),
        [issue, setIssue] = useState("");
      const q = term.trim();
      useEffect(() => {
        setRows(null);
        setIssue("");
        if (!q) return;
        let alive = true;
        const timer = setTimeout(
          () =>
            call("getMemoryView", { lookup: q })
              .then(view => {
                if (!alive) return;
                if (view.scope !== scope || !Array.isArray(view.results)) throw Error("会话已变化，请刷新。");
                setRows(view.results);
              })
              .catch(e => {
                if (alive) setIssue(e.message);
              }),
          180,
        );
        return () => {
          alive = false;
          clearTimeout(timer);
        };
      }, [q, scope]);
      return h(
        Dialog06,
        { title: "搜索记忆", close },
        h("input", {
          autoFocus: true,
          value: term,
          placeholder: "搜索人设、核心、专题和闪回",
          "aria-label": "搜索记忆",
          onChange: e => change(e.target.value),
        }),
        h("small", null, "当前对话 · " + scope + " · 含已归档记忆"),
        issue
          ? el06("warn", issue)
          : q &&
              (rows === null
                ? "正在查找…"
                : rows.length
                  ? rows.map(r =>
                      btn06(
                        h(
                          fragment,
                          null,
                          h(
                            "small",
                            null,
                            (r.archived ? "已归档 · " : "") +
                              { soul: "人设", core: "核心", topic: "专题", spark: "闪回" }[r.type],
                          ),
                          h("strong", null, r.title),
                          h("span", null, r.excerpt),
                        ),
                        () => visit(r),
                        "result",
                        { key: r.type + r.id },
                      ),
                    )
                  : "没有找到相关记忆"),
      );
    }

    var SHIORI_ICON_URL = "data:image/png;base64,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";

    // ===== Shiori 0.7 面板 v5（workbench 面板专用；旧 0.6 原生 UI 保留） =====
    var V07_HOSTS = {
      dsh: { id: "dsh", badge: "DSH 端", trustedAdmin: true, canSwitchSessionCard: true, publicOnly: false, revokedSession: false, notice: null },
      antigravity: { id: "antigravity", badge: "Antigravity 端", trustedAdmin: false, canSwitchSessionCard: false, publicOnly: false, revokedSession: false, notice: "当前在 Antigravity 端查看：已有对话不支持中途换卡；涉及跨端共享权限调整与人设冲突处理的操作已锁定，请在 DSH 端操作。" },
      public: { id: "public", badge: "仅看公开", trustedAdmin: false, canSwitchSessionCard: false, publicOnly: true, revokedSession: false, notice: "当前未验证私人管理权限，页面默认只展示公开记忆，不显示私人人设、私人专题与冲突详情。" },
      revoked: { id: "revoked", badge: "授权已停用", trustedAdmin: false, canSwitchSessionCard: false, publicOnly: false, revokedSession: true, notice: "这个文件夹对人设卡的访问权限已被停用。打开页面时已重新核对：私人记忆读写与冲突处理已停止。" }
    };

    function v07Clone(value) {
      try { return JSON.parse(JSON.stringify(value)); } catch (error) { return value; }
    }

    function v07Unwrap(result) {
      if (result && typeof result === "object" && result.ok !== false && Object.prototype.hasOwnProperty.call(result, "value")) return result.value;
      return result;
    }

    function v07PageOf(tab) {
      var map = { overview: "overview", status: "overview", persona: "persona", soul: "persona", core: "core", topics: "topics", memory: "topics", sparks: "sparks", graph: "sparks", flashbacks: "sparks", conflicts: "conflicts", sharing: "sharing", curation: "curation", suggestions: "curation", archived: "archived", archive: "archived", history: "history", timeline: "history", diag: "diag", diagnostics: "diag", settings: "settings", budgets: "settings" };
      return map[tab] || "overview";
    }

    function v07ThemeInitial() {
      try { return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch (error) { return "light"; }
    }

    function v07FreshModel(p) {
      return {
        scope: (p && p.scope) || "global",
        hostMode: "dsh", trustedAdmin: true,
        sessions: [], workspaces: [], previewPersona: (p && p.scope) || "global", globalFallbackPersona: "global",
        features: { sparks: true, curation: true, forgetting: false, semantic: true, tools: true, partitionWrite: true },
        personas: [], topicGroups: [], topics: [], archivedSparks: [], sparkClusters: [], sparks: [],
        conflicts: [], suggestions: [], history: [],
        diag: { days: 7, totalRounds: 0, deliveredRounds: 0, keywordFallbackRounds: 0, unconfirmedRounds: 0, neverDelivered: [], lowUse: [], recentRounds: [] },
        settings: { toolMode: "full", sidebarEntry: true, coreTarget: 7500, coreHardCap: 10000, personaCap: 12000, autoMode: "suggest", coolThreshold: 25, restoreThreshold: 50, evaluateHours: 24, sparkSeeds: 3, sparkLinks: 2, semanticProvider: "local", modelPreset: "small-fp32", loadedPreset: "small-fp32", minSimilarity: 0.60, explicitThreshold: false },
        degraded: false,
        ui: {
          theme: v07ThemeInitial(), page: v07PageOf(p && p.activeTab), compactNav: false,
          workspace: (p && p.workspaceId) || "all", sessionId: (p && p.sessionId) || "",
          previewPersona: (p && p.scope) || "global",
          coreTab: "edit", archivedTab: "topics", archivedTopicPage: 1, archivedSparkPage: 1, expandedArchivedTopicId: null, expandedArchivedSparkId: null,
          historyTab: "all", historyPage: 1, diagTab: "never", diagNeverPage: 1, diagLowPage: 1, diagRoundsPage: 1,
          sharingPage: 1, settingsTab: "general",
          selectedGroup: "all", selectedTopicId: "", topicSearch: "", topicExpanded: false,
          graphActiveCluster: null, graphZoom: 1, selectedSparkId: "", linkPickMode: false, linkSourceId: null, linkPickedTargetId: null, linkRelDraft: "", lastLinkUndo: null,
          selectedConflictId: "", conflictPreviewChoice: "keep-current", simulateStaleRace: false, staleBannerText: "",
          curationFilter: "全部",
          searchQuery: ""
        }
      };
    }

    function v07CoreBodyOf(l1) {
      if (!l1 || typeof l1 !== "object") return "";
      if (typeof l1.body === "string") return l1.body;
      var txt = typeof l1.text === "string" ? l1.text : "";
      var markerIdx = txt.indexOf("## 主题记忆索引");
      if (markerIdx < 0) markerIdx = txt.indexOf("## Topic memory index");
      return markerIdx >= 0 ? txt.slice(0, markerIdx).trimEnd() : txt;
    }

    function v07MapNeverDeliveredItem(x, sparks) {
      var node = typeof x === "string"
        ? (Array.isArray(sparks) ? sparks.find(function (sp) { return sp.id === x; }) : null)
        : x;
      var id = String((node && (node.id || node.sparkId)) || (x && x.id) || x || "");
      var title = (node && node.title) || "闪回卡片";
      var attr = node && node.attribution && typeof node.attribution === "object" ? node.attribution : null;
      var triggers = Array.isArray(node && node.triggers) ? node.triggers : null;
      var tag = (node && typeof node.tag === "string" && node.tag) || "";
      var reason = (node && typeof node.reason === "string" && node.reason) || "";
      if (!tag && !reason && attr && typeof attr.kind === "string") {
        var kind = attr.kind;
        if (kind === "no-recall-rounds") {
          tag = "暂未聊到";
          reason = "自这张卡片创建以来，还没有发生过相关对话召回轮次。";
        } else if (kind === "matched-not-delivered") {
          tag = "被名额或冷却拦截";
          var parts = [];
          if (attr.slotFullRounds > 0) parts.push("有 " + attr.slotFullRounds + " 次命中但单轮名额已满");
          if (attr.seenCooldownRounds > 0) parts.push("有 " + attr.seenCooldownRounds + " 次命中但仍在冷却期");
          reason = parts.length ? parts.join("，") + "，因此未能弹出。" : "曾经命中过候选，但因单轮名额已满或冷却期未被弹出。";
        } else if (kind === "below-threshold") {
          tag = "相似度低于门槛";
          var top = typeof attr.topScore === "number" ? "（最高相似度 " + attr.topScore.toFixed(2) + "）" : "";
          reason = "在 " + Number(attr.scoredRounds || 0) + " 次语义评分中都低于当前召回门槛" + top + "，可补充常用触发词或适度调低门槛。";
        } else if (kind === "evidence-truncated") {
          tag = "明细记录截断";
          reason = "近期的召回明细记录过长被截断，暂不足以判断具体未命中原因。";
        } else if (kind === "not-scored") {
          if (triggers && triggers.length === 0) {
            tag = "没有触发词";
            reason = "这张卡片目前没有设置触发词" + (attr.semanticEnabled ? "，且尚未进入语义评分范围，建议补充几个常用关键词。" : "，且未开启语义召回，建议补充几个平时会说的触发词。");
          } else {
            tag = "尚未命中";
            reason = attr.semanticEnabled
              ? "在 " + Number(attr.rounds || 0) + " 轮对话中尚未匹配到触发词或进入语义候选，可补充更贴近口语的触发词。"
              : "在 " + Number(attr.rounds || 0) + " 轮对话中尚未命中触发词（语义召回未开启），可补充常用关键词。";
          }
        }
      }
      if (!tag && triggers && triggers.length === 0) tag = "没有触发词";
      if (!reason) reason = "尚未被对话触发过";
      return {
        id: id,
        title: title,
        tag: tag,
        reason: reason,
        attribution: attr,
        draft: (node && typeof node.draft === "string") ? node.draft : ""
      };
    }

    function v07NormalizePersona(raw) {
      var item = raw && typeof raw === "object" ? raw : {};
      var grants = Array.isArray(item.grants) ? item.grants.map(function (g) { return { host: (g && g.host) || "DSH", workspace: (g && g.workspace) || "", status: (g && g.status) === "revoked" ? "revoked" : "active" }; }) : [];
      var shared = item.sharedToAg;
      if (shared === undefined) shared = grants.some(function (g) { return String(g.host).toLowerCase().indexOf("antigravity") >= 0 && g.status === "active"; });
      return {
        id: String(item.id !== undefined ? item.id : item.personaId || ""),
        name: item.name || item.id || "未命名人设",
        initial: item.initial || String(item.name || item.id || "?").slice(0, 1).toUpperCase(),
        sharedToAg: !!shared, frozen: !!item.frozen, frozenConflictId: item.frozenConflictId || null,
        body: typeof item.body === "string" ? item.body : "", coreBody: typeof item.coreBody === "string" ? item.coreBody : "",
        revision: item.revision !== undefined ? item.revision : null,
        coreRevision: item.coreRevision !== undefined ? item.coreRevision : null,
        cardRef: typeof item.cardRef === "string" && item.cardRef.length > 0 ? item.cardRef : null,
        _loaded: !!item._loaded,
        grants: grants
      };
    }

    function v07NormalizeTopic(raw) {
      var t = raw && typeof raw === "object" ? raw : {};
      var out = {
        id: String(t.id !== undefined ? t.id : t.topicKey || ""), title: t.title || t.name || "未命名专题", group: t.group || null,
        visibility: t.visibility === "public" ? "public" : "private", summary: t.summary || t.description || "",
        updated: t.updated || t.updatedAt || "", archived: !!t.archived, chars: Number(t.chars || (typeof t.body === "string" ? t.body.length : 0)),
        body: typeof t.body === "string" ? t.body : ""
      };
      if (t._version !== undefined) out._version = t._version;
      else if (t.version !== undefined) out._version = t.version;
      if (Array.isArray(t._rawGroup)) out._rawGroup = t._rawGroup.slice();
      return out;
    }

    function v07AdoptContext(S, raw, p) {
      var ctx = v07Unwrap(raw);
      if (!ctx || typeof ctx !== "object") return;
      if (ctx.panel && typeof ctx.panel === "object") ctx = ctx.panel;
      if (ctx.scope) S.scope = String(ctx.scope);
      else if (ctx.currentPersona) S.scope = String(ctx.currentPersona);
      if (ctx.hostMode) S.hostMode = String(ctx.hostMode);
      else if (ctx.host_mode) S.hostMode = String(ctx.host_mode);
      if (ctx.publicOnly === true) S.hostMode = "public";
      if (ctx.revokedSession === true) S.hostMode = "revoked";
      if (!V07_HOSTS[S.hostMode]) S.hostMode = "dsh";
      S.trustedAdmin = ctx.trustedAdmin !== undefined ? !!ctx.trustedAdmin : V07_HOSTS[S.hostMode].trustedAdmin;
      if (ctx.features && typeof ctx.features === "object") Object.keys(S.features).forEach(function (k) { if (ctx.features[k] !== undefined) S.features[k] = !!ctx.features[k]; });
      ["sessions", "workspaces", "topicGroups", "topics", "archivedSparks", "sparkClusters", "sparks", "suggestions", "history"].forEach(function (k) {
        if (Array.isArray(ctx[k])) S[k] = ctx[k];
      });
      if (Array.isArray(ctx.topics)) S.topics = ctx.topics.map(v07NormalizeTopic);
      if (Array.isArray(ctx.archivedTopics) && !Array.isArray(ctx.topics)) S.topics = ctx.archivedTopics.map(function (t) { var x = v07NormalizeTopic(t); x.archived = true; return x; });
      if (Array.isArray(ctx.personas)) S.personas = ctx.personas.map(v07NormalizePersona);
      if (ctx.settings && typeof ctx.settings === "object") Object.keys(ctx.settings).forEach(function (k) { if (ctx.settings[k] !== undefined) S.settings[k] = ctx.settings[k]; });
      if (ctx.diag && typeof ctx.diag === "object") v07AdoptDiagnostics(S, ctx.diag);
      if (Array.isArray(ctx.conflicts)) S.conflicts = ctx.conflicts.map(v07NormConflict);
      if (Array.isArray(ctx.suggestions)) S.suggestions = ctx.suggestions.map(v07NormSuggestion);
      if (ctx.globalFallbackPersona) S.globalFallbackPersona = String(ctx.globalFallbackPersona);
      if (ctx.previewPersona) S.ui.previewPersona = String(ctx.previewPersona);
      else if (ctx.scope) S.ui.previewPersona = String(ctx.scope);
      if (ctx.workspace) S.ui.workspace = String(ctx.workspace);
      else if (ctx.workspaceId) S.ui.workspace = String(ctx.workspaceId);
      else if (ctx.workspacePath) S.ui.workspace = String(ctx.workspacePath);
      if (ctx.sessionId) S.ui.sessionId = String(ctx.sessionId);
      if (ctx.scope && !S.ui.previewPersona) S.ui.previewPersona = S.scope;
    }

    function v07NormConflict(raw) {
      var c = raw && typeof raw === "object" ? raw : {};
      var cid = String(c.candidateId || c.id || c.conflictId || "");
      var srcA = c.sourceA && typeof c.sourceA === "object" ? (c.sourceA.label || "DSH 端") : (c.sourceA || c.host || "DSH 端");
      var srcB = c.sourceB && typeof c.sourceB === "object" ? (c.sourceB.label || "Antigravity 端") : (c.sourceB || c.otherSource || "Antigravity 端");
      var curRev = typeof c.currentRev === "string" && c.currentRev.length > 0 ? c.currentRev
        : (typeof c.currentRevision === "string" && c.currentRevision.length > 0 ? c.currentRevision : null);
      return {
        id: cid, candidateId: cid, kind: c.kind || c.type || "persona", targetId: c.targetId || c.target || c.cardRef || "amber",
        targetLabel: c.targetLabel || c.label || "人设卡", status: c.status || "pending", frozen: c.frozen !== false,
        sourceA: srcA, sourceB: srcB,
        currentRev: curRev,
        summary: c.summary || "两端同时修改了同一块内容，请确认要保留的版本。",
        current: typeof c.current === "string" ? c.current : "", proposed: typeof c.proposed === "string" ? c.proposed : "",
        rejectBothResult: typeof c.rejectBothResult === "string" ? c.rejectBothResult : (c.canRejectBoth === false || c.rejectBothResult === null ? null : (typeof c.current === "string" ? c.current : "")),
        canRejectBoth: c.canRejectBoth === false ? false : (c.rejectBothResult === null ? false : true),
        rejectBothReason: typeof c.rejectBothReason === "string" ? c.rejectBothReason : null,
        manualDraft: typeof c.manualDraft === "string" ? c.manualDraft : "",
        highlightCurrent: c.highlightCurrent || "", highlightUnrelated: c.highlightUnrelated || "", highlightProposed: c.highlightProposed || "",
        resolutionLabel: c.resolutionLabel || ""
      };
    }

    function v07NormSuggestion(raw) {
      var s = raw && typeof raw === "object" ? raw : {};
      return {
        id: String(s.id || s.suggestionId || ""), kind: s.kind || s.category || "move", category: s.category || s.kind || "move",
        targetGroupId: s.targetGroupId || s.groupId || "", targetGroupName: s.targetGroupName || "分组",
        targetTopicId: s.targetTopicId || s.topicId || "", title: s.title || "整理建议", groupDesc: s.groupDesc || "",
        delta: Number(s.delta || s.estimatedSavings || 0), breakEven: s.breakEven, reasons: s.reasons, stats: s.stats,
        status: s.status || "pending",
        items: Array.isArray(s.items) ? s.items.map(function (it) { return { key: String(it.key || it.topicId || it.id || ""), title: it.title || "专题", summary: it.summary || "", group: it.group || null, reads: it.reads, checked: it.checked !== false }; }) : []
      };
    }

    function v07AdoptConflicts(S, raw) {
      var value = v07Unwrap(raw);
      var list = Array.isArray(value) ? value : (value && Array.isArray(value.conflicts) ? value.conflicts : null);
      if (list) S.conflicts = list.map(v07NormConflict);
    }

    function v07AdoptSharing(S, raw) {
      var value = v07Unwrap(raw);
      if (!value || typeof value !== "object") return;
      S._sharingReady = true;
      var list = Array.isArray(value) ? value : (Array.isArray(value.personas) ? value.personas : null);
      if (list) {
        var existingById = {};
        (Array.isArray(S.personas) ? S.personas : []).forEach(function (item) { existingById[String(item.id)] = item; });
        list.forEach(function (item) {
          var pid = String(item.personaId || item.id || item.name || "");
          if (!pid) return;
          var prev = existingById[pid];
          var agGranted = Boolean((item.antigravity && (item.antigravity.granted || item.antigravity.hostAllowed)) || item.sharedToAg);
          var dshGranted = item.dsh ? Boolean(item.dsh.granted || item.dsh.hostAllowed) : true;
          var grants = Array.isArray(item.grants) ? item.grants.slice() : [
            { host: "DSH 端", workspace: "全部工作区", status: dshGranted ? "active" : "revoked" },
            { host: "Antigravity 端", workspace: "全部工作区", status: agGranted ? "active" : "revoked" }
          ];
          if (prev) {
            prev.sharedToAg = agGranted;
            prev.grants = grants;
          } else {
            var created = v07NormalizePersona({ id: pid, name: item.name || pid, sharedToAg: agGranted, cardRef: (S._cardRefMap && S._cardRefMap[pid]) || null, grants: grants });
            S.personas.push(created);
            existingById[pid] = created;
          }
        });
        if (value.globalFallbackPersona && typeof value.globalFallbackPersona === "object" && value.globalFallbackPersona.dsh) {
          S.globalFallbackPersona = String(value.globalFallbackPersona.dsh);
        }
        return;
      }
      if (Array.isArray(value.grants)) {
        S.personas.forEach(function (p) { p.grants = []; });
        value.grants.forEach(function (g) {
          var p = S.personas.find(function (x) { return x.id === String(g.personaId || g.persona || g.cardId); });
          if (p) p.grants.push({ host: g.host || "DSH", workspace: g.workspace || "", status: g.status === "revoked" ? "revoked" : "active" });
        });
      }
    }

    function v07AdoptDiagnostics(S, raw) {
      var value = v07Unwrap(raw);
      if (!value || typeof value !== "object") return;
      var d = value.diag && typeof value.diag === "object" ? value.diag : value;
      Object.keys(d).forEach(function (k) {
        if (k === "neverDelivered") {
          if (Array.isArray(d[k])) S.diag.neverDelivered = d[k].map(function (x) { return v07MapNeverDeliveredItem(x, S.sparks); });
        } else if (k === "lowUse" || k === "recentRounds") { if (Array.isArray(d[k])) S.diag[k] = d[k]; }
        else if (k === "neverTriggered" && Array.isArray(d[k])) {
          S.diag.neverDelivered = d[k].map(function (x) { return v07MapNeverDeliveredItem(x, S.sparks); });
        } else if (k === "highFrequencyLowUse" && Array.isArray(d[k])) {
          S.diag.lowUse = d[k].map(function (x) {
            return { id: String(x.id || x.sparkId || ""), title: x.title || "闪回卡片", deliveries: Number(x.deliveries || x.delivered || 0), reason: x.reason || "弹出过多次但没有被继续使用" };
          });
        } else if (k === "recentRecords" && d[k] && Array.isArray(d[k].items)) {
          S.diag.recentRounds = d[k].items.map(function (r) {
            return { time: r.at || "", host: "DSH 端", cards: Array.isArray(r.deliveredIds) ? r.deliveredIds.map(function (id) { var sp = S.sparks.find(function (x) { return x.id === String(id); }); return sp ? sp.title : String(id); }) : [], outcome: Array.isArray(r.deliveredIds) && r.deliveredIds.length ? "已送达" : "未命中", note: "", detail: "" };
          });
        } else if (d[k] !== undefined && typeof d[k] !== "object") S.diag[k] = d[k];
      });
    }
    function v07AdoptRealReview(Ss, view) {
      var dir = view && view.directory && typeof view.directory === "object" ? view.directory : {};
      var review = dir.review && typeof dir.review === "object" ? dir.review : {};
      Ss._reviewSignature = review.signature || "";
      Ss._reviewBinding = dir.binding || Ss._directoryBinding || Ss.scope;
      Ss.suggestions = (Array.isArray(review.items) ? review.items : []).map(function (it) {
        var kind = it.kind === "shorten" ? "shorten" : "move";
        var tg = Ss.topicGroups.find(function (g) { return g.id === (it.target || ""); });
        var tKey = it.kind === "shorten" ? String(it.target || (Array.isArray(it.keys) ? it.keys[0] : "")) : "";
        return v07NormSuggestion({ id: it.id, kind: kind, category: kind, targetGroupId: tg ? tg.id : (it.target || ""), targetGroupName: tg ? tg.name : kind === "move" ? "分组" : "", targetTopicId: tKey, title: it.title || it.summary || (kind === "shorten" ? "精简专题简介" : "整理归组建议"), groupDesc: tg ? tg.summary || "" : "", delta: it.stats && it.stats.delta || 0, status: it.ignored ? "ignored" : "pending", items: (Array.isArray(it.keys) ? it.keys : []).map(function (k, idx) { var tt = Ss.topics.find(function (x) { return x.id === k; }); var use = Array.isArray(it.usage) ? it.usage.find(function (u) { return u.key === k; }) : null; return { key: k, title: tt ? tt.title : k, summary: tt ? tt.summary : "", group: tt ? tt.group : null, reads: use ? use.reads : undefined, checked: idx === 0 }; }) });
      });
    }

    function V07Panel(p) {
      var aliveRef = useRef(true);
      var modelRef = useRef(null);
      if (!modelRef.current) modelRef.current = v07FreshModel(p);
      var dialogRef = useRef(null);
      var toastRef = useRef([]);
      var tickState = useState(0);
      var setTick = tickState[1];
      var S = modelRef.current;
      var ui = S.ui;
      var dsh = p && p.dsh;
      var sid = (p && p.sessionId) || S.ui.sessionId || "";

      function paint() { setTick(function (n) { return n + 1; }); }
      function toast(text, tone) {
        toastRef.current = toastRef.current.slice(-3);
        toastRef.current.push({ text: String(text), tone: tone || "ok" });
        paint();
      }
      function openDialog(kind, data) { dialogRef.current = { kind: kind, data: data || {} }; paint(); }
      function closeDialog() { dialogRef.current = null; paint(); }

      async function rpc(method, payload) {
        if (!dsh || typeof dsh.call !== "function") {
          var unavailable = new Error("面板服务不可用");
          unavailable.code = "shiori/ui-unavailable";
          throw unavailable;
        }
        return await dsh.call(method, sid, payload || {});
      }
      async function callV07(method, payload) {
        if (!dsh || typeof dsh.call !== "function") return { ok: false, unavailable: true, error: null };
        try {
          var value = await rpc(method, payload || {});
          return { ok: true, unavailable: false, value: value };
        } catch (error) {
          var code = error && typeof error.code === "string" ? error.code : "";
          var msg = String(error && error.message ? error.message : error || "");
          var unavailable = code === "shiori/ui-unavailable" || code === "shiori/unsupported" || code === "UNAVAILABLE" || msg.indexOf("unexpected RPC") >= 0 || msg.indexOf("is not mounted") >= 0;
          return { ok: false, unavailable: unavailable, error: error };
        }
      }
      function v07HostKey(rawHost) {
        var s = String(rawHost || "").toLowerCase();
        if (s.indexOf("antigravity") >= 0) return "antigravity";
        if (s.indexOf("dsh") >= 0) return "dsh";
        return null;
      }
      async function executeTool(name, args, extra) { return await rpc("executeTool", Object.assign({ name: name, args: args || {} }, extra || {})); }
      function scopeObj() {
        try { return dsh && typeof dsh.configScope === "function" ? dsh.configScope() : null; }
        catch (scopeError) { return null; }
      }
      function readConfig() {
        try {
          var sc = scopeObj();
          var snap = sc && typeof sc.getSnapshot === "function" ? sc.getSnapshot() : null;
          return snap && snap.status === "ready" && snap.value && typeof snap.value === "object" ? snap : null;
        } catch (snapError) { return null; }
      }
      async function mutateConfig(ops) {
        var sc = scopeObj();
        if (!sc || typeof sc.getSnapshot !== "function" || typeof sc.mutate !== "function") {
          var missing = new Error("设置服务不可用，无法保存这项设置");
          missing.code = "shiori/ui-unsupported";
          throw missing;
        }
        var snap = sc.getSnapshot();
        if (!snap || snap.status !== "ready") throw new Error("设置暂时不可读，请稍后再试");
        var saved = await sc.mutate(ops, snap.revision);
        if (saved !== true) throw new Error("保存没有生效，请刷新设置后重试");
        return snap;
      }
      function v07Error(error) { return plainTechText(String(error && error.message ? error.message : error || "操作没有完成")); }

      function applyConfigToModel(Ss, snap) {
        if (!snap || !snap.value) return;
        var cfg = snap.value, st = Ss.settings;
        if (cfg.toolMode) st.toolMode = cfg.toolMode;
        if (cfg.ui && typeof cfg.ui === "object") st.sidebarEntry = cfg.ui.sidebarEntry !== false;
        var b = cfg.budgets || {};
        if (b.core) {
          if (typeof b.core.hardCapChars === "number") st.coreHardCap = b.core.hardCapChars;
          if (typeof b.core.softChars === "number") st.coreTarget = b.core.softChars;
          else if (typeof b.core.targetChars === "number") st.coreTarget = b.core.targetChars;
        }
        if (b.persona && typeof b.persona.maxChars === "number") st.personaCap = b.persona.maxChars;
        var am = (cfg.forgetting && cfg.forgetting.autoMode) || (cfg.organize && cfg.organize.autoMode);
        if (am) st.autoMode = am;
        if (cfg.semantic && typeof cfg.semantic === "object") {
          st.semanticProvider = cfg.semantic.provider === "none" ? "none" : "local";
          var ms = typeof cfg.semantic.minSimilarity === "number" ? cfg.semantic.minSimilarity : 0.60;
          st.minSimilarity = ms;
          st.explicitThreshold = Math.abs(ms - 0.60) > 0.0005;
          if (cfg.semantic.local) {
            st.modelPreset = cfg.semantic.local.preset || st.modelPreset;
            st.loadedPreset = st.modelPreset;
          }
        }
        if (Array.isArray(cfg.sessionPersonas)) {
          cfg.sessionPersonas.forEach(function (row) {
            var x = Ss.sessions.find(function (s) { return s.id === row.sessionId; });
            if (x && row.persona) x.boundPersona = row.persona;
          });
        }
        if (Array.isArray(cfg.workspacePersonas)) Ss._workspacePersonas = cfg.workspacePersonas;
      }

      async function loadReal() {
        var status = await rpc("getStatus", {});
        S.rawStatus = status || {};
        S.scope = S.rawStatus.scope || (p && p.scope) || "global";
        S.hostMode = p.hostMode && V07_HOSTS[p.hostMode] ? p.hostMode : "dsh";
        S.trustedAdmin = !(S.rawStatus.readOnly === true || (S.rawStatus.diagnostics && S.rawStatus.diagnostics.readonly === true) || p.readOnly === true);
        var cfgSnap = readConfig();
        if (cfgSnap) applyConfigToModel(S, cfgSnap);
        var viewR = await rpc("getMemoryView", { includeDirectory: true, review: "all", archivedSparks: true });
        var results = await Promise.all([
          callV07("getPanelContext", { entry: "dsh-admin" }),
          callV07("listConflicts", { includeResolved: false }),
          rpc("getGraph", {}).then(function (v) { return { ok: true, value: v }; }, function (e) { return { ok: false, error: e }; }),
          rpc("getGraph", { level: 1 }).then(function (v) { return { ok: true, value: v }; }, function (e) { return { ok: false, error: e }; }),
          rpc("getTimeline", { offset: 0, limit: 100 }).then(function (v) { return { ok: true, value: v }; }, function (e) { return { ok: false, error: e }; }),
          rpc("getAutoStatus", {}).then(function (v) { return { ok: true, value: v }; }, function (e) { return { ok: false, error: e }; }),
          callV07("getSharingOverview", {}),
          callV07("getRecallDiagnostics", { days: 7 })
        ]);
        var view = v07Unwrap(viewR) || {};
        var statusCaps = S.rawStatus.capabilities || {};
        S.features = {
          sparks: statusCaps.l2 !== false, curation: statusCaps.organize !== false, forgetting: statusCaps.forgetting !== false,
          semantic: statusCaps.semantic !== false && S.settings.semanticProvider !== "none", tools: statusCaps.tools !== false,
          partitionWrite: statusCaps.partitionWrite === true || (statusCaps.partitionWrite === undefined && statusCaps.organize !== false)
        };
        var cardRefMap = {};
        var diagCards = S.rawStatus.diagnostics && Array.isArray(S.rawStatus.diagnostics.cards) ? S.rawStatus.diagnostics.cards : [];
        diagCards.forEach(function (c) {
          if (c && typeof c.name === "string" && typeof c.ref === "string" && c.ref.length > 0) cardRefMap[c.name] = c.ref;
        });
        S._cardRefMap = cardRefMap;
        var names = Array.isArray(S.rawStatus.personas) ? S.rawStatus.personas.slice() : [];
        diagCards.forEach(function (c) { if (c && typeof c.name === "string" && names.indexOf(c.name) < 0) names.push(c.name); });
        if (names.indexOf(S.scope) < 0) names.unshift(S.scope);
        if (S.globalFallbackPersona && names.indexOf(S.globalFallbackPersona) < 0) names.push(S.globalFallbackPersona);
        S.personas = names.map(function (n) {
          var cur = n === S.scope;
          return v07NormalizePersona({
            id: n, name: n,
            body: cur && view.l0 ? String(view.l0.text || "") : "",
            coreBody: cur && view.l1 ? v07CoreBodyOf(view.l1) : "",
            revision: cur && view.l0 && view.l0.revision !== undefined ? view.l0.revision : null,
            coreRevision: cur && view.l1 && view.l1.revision !== undefined ? view.l1.revision : null,
            cardRef: cardRefMap[n] || null,
            _loaded: cur,
            grants: []
          });
        });
        S.globalFallbackPersona = cfgSnap && cfgSnap.value.defaultPersona ? String(cfgSnap.value.defaultPersona) : S.scope;
        S.sessions = Array.isArray(p.sessions) && p.sessions.length ? p.sessions.map(function (s, i) {
          return { id: String(s.id || s.sessionId || ("s" + i)), title: s.title || s.name || "对话", host: "DSH", boundPersona: s.persona || s.boundPersona || S.scope };
        }) : [{ id: sid || "current", title: "当前对话", host: "DSH", boundPersona: S.scope }];
        S.ui.sessionId = (S.sessions.find(function (s) { return s.id === sid; }) || S.sessions[0]).id;
        S.sessions.forEach(function (s) { if (s.id === sid) s.boundPersona = S.scope; });
        S.workspaces = [];
        var knownWs = Array.isArray(p.workspaces) ? p.workspaces : [];
        knownWs.forEach(function (w) {
          var path = String(w.path || w.workspace || w.workspaceId || "");
          if (!path) return;
          S.workspaces.push({ path: path, label: w.label || w.title || w.name || path, defaultPersona: w.persona || S.scope, agDefaultPersona: w.persona || S.scope });
        });
        if (!S.workspaces.length) S.workspaces = [{ path: "all", label: "全部工作区", defaultPersona: S.scope, agDefaultPersona: S.scope }];
        if (cfgSnap && Array.isArray(cfgSnap.value.workspacePersonas)) {
          cfgSnap.value.workspacePersonas.forEach(function (row) {
            var ws = S.workspaces.find(function (w) { return w.path === row.workspace; });
            if (ws) ws.defaultPersona = row.persona || S.scope;
          });
        }
        S.ui.workspace = (S.workspaces.find(function (w) { return w.path === (p && p.workspaceTargetPath); }) || S.workspaces[0]).path;
        S.ui.previewPersona = S.scope;
        S.previewPersona = S.scope;
        var dir = view.directory && typeof view.directory === "object" ? view.directory : {};
        S._directoryBinding = dir.binding || view.scope || S.scope;
        S.topicGroups = (Array.isArray(dir.groups) ? dir.groups : []).map(function (g) { return { id: String(g.key || g.id || ""), name: g.title || g.name || "分组", summary: g.summary || "", order: g.order }; });
        var rawTopics = Array.isArray(dir.topics) ? dir.topics : [];
        S.topics = rawTopics.map(function (t) {
          var nt = v07NormalizeTopic({ id: t.key || t.id, title: t.title, summary: t.summary, body: t.content !== undefined ? t.content : t.body, archived: !!t.archived, updated: t.updated || t.updatedAt || "", group: Array.isArray(t.group) ? (t.group[0] || null) : t.group, visibility: t.indexVisibility === "public" || t.visibility === "public" ? "public" : "private" });
          nt._version = t.version === undefined ? null : t.version;
          nt._rawGroup = Array.isArray(t.group) ? t.group.slice() : (t.group ? [t.group] : []);
          return nt;
        });
        S.archivedSparks = (Array.isArray(view.archivedSparks) ? view.archivedSparks : []).map(function (x) { return { id: String(x.id || ""), title: x.title || "已归档闪回", summary: x.summary || "", content: x.content || "" }; });
        var review = dir.review && typeof dir.review === "object" ? dir.review : {};
        S._reviewMode = "all";
        S._reviewSignature = review.signature || "";
        S._reviewBinding = dir.binding || S._directoryBinding;
        S.suggestions = (Array.isArray(review.items) ? review.items : []).map(function (it) {
          var kind = it.kind === "shorten" ? "shorten" : "move";
          var tg = S.topicGroups.find(function (g) { return g.id === (it.target || ""); });
          var tKey = it.kind === "shorten" ? String(it.target || (Array.isArray(it.keys) ? it.keys[0] : "")) : "";
          return v07NormSuggestion({ id: it.id, kind: kind, category: kind, targetGroupId: tg ? tg.id : (it.target || ""), targetGroupName: tg ? tg.name : kind === "move" ? "分组" : "", targetTopicId: tKey, title: it.title || it.summary || (kind === "shorten" ? "精简专题简介" : "整理归组建议"), groupDesc: tg ? tg.summary || "" : "", delta: it.stats && it.stats.delta || 0, status: it.ignored ? "ignored" : "pending", items: (Array.isArray(it.keys) ? it.keys : []).map(function (k, idx) { var t = S.topics.find(function (x) { return x.id === k; }); var use = Array.isArray(it.usage) ? it.usage.find(function (u) { return u.key === k; }) : null; return { key: k, title: t ? t.title : k, summary: t ? t.summary : "", group: t ? t.group : null, reads: use ? use.reads : undefined, checked: idx === 0 }; }) });
        });
        var gFull = results[2].ok ? v07Unwrap(results[2].value) || {} : {};
        var gLevel = results[3].ok ? v07Unwrap(results[3].value) || {} : {};
        var rawClusters = Array.isArray(gLevel.clusters) ? gLevel.clusters : [];
        var clusterDetails = await Promise.all(rawClusters.map(function (c) { return rpc("getGraph", { level: 2, cluster: c.key || c.id }).then(v07Unwrap, function () { return null; }); }));
        var membership = {};
        clusterDetails.forEach(function (detail) { if (detail && Array.isArray(detail.nodes)) detail.nodes.forEach(function (n) { membership[String(n.id)] = String((detail.cluster && (detail.cluster.key || detail.cluster.id)) || ""); }); });
        S.sparkClusters = rawClusters.map(function (c, i) { return { id: String(c.key || c.id || ("c" + i)), name: c.label || c.name || "主题簇", count: c.count, color: i === 0 ? "#c11b28" : i === 1 ? "#08755b" : "#6d4bd1", soft: i === 0 ? "#f5d9dc" : i === 1 ? "#d7efe8" : "#e7ddf8", x: 140 + (i % 3) * 210, y: 120 + Math.floor(i / 3) * 140 }; });
        if (!S.sparkClusters.length) S.sparkClusters = [{ id: "all", name: "全部闪回", color: "#c11b28", soft: "#f5d9dc", x: 170, y: 150 }];
        var rawNodes = Array.isArray(gFull.nodes) ? gFull.nodes : [];
        var rawEdges = Array.isArray(gFull.edges) ? gFull.edges : [];
        var perCluster = {};
        S.sparks = rawNodes.map(function (n) {
          var cid = membership[String(n.id)] || S.sparkClusters[0].id;
          perCluster[cid] = (perCluster[cid] || 0) + 1;
          var idx = perCluster[cid] - 1;
          return { id: String(n.id), cluster: cid, title: n.title || "闪回卡片", vitality: n.vitality || "ephemeral", x: 120 + (idx % 4) * 140, y: 100 + Math.floor(idx / 4) * 130, triggers: Array.isArray(n.triggers) ? n.triggers.slice() : [], content: n.content || n.summary || "", revision: n.revision, manualLinks: [], autoLinks: [] };
        });
        rawEdges.forEach(function (e) {
          var src = S.sparks.find(function (x) { return x.id === String(e.source); });
          if (!src) return;
          var isAuto = typeof e.rel === "string" && e.rel.indexOf("auto:") === 0;
          if (isAuto) src.autoLinks.push(String(e.target)); else src.manualLinks.push({ target: String(e.target), rel: e.rel || "related" });
        });
        S.diag = S.diag || { days: 7 };
        S.diag.days = 7;
        S.diag.totalRounds = Number(gFull.deliveryStats && gFull.deliveryStats.rounds || 0);
        S.diag.deliveredRounds = Number(gFull.deliveryStats && gFull.deliveryStats.totalDelivered || 0);
        S.diag.keywordFallbackRounds = 0;
        S.diag.unconfirmedRounds = 0;
        var deliveries = Array.isArray(gFull.deliveries) ? gFull.deliveries : [];
        S.diag.recentRounds = deliveries.slice(0, 120).map(function (d) { return { time: d.at || "", host: d.host || "DSH 端", cards: (Array.isArray(d.cards) ? d.cards : []).map(function (c) { var sp = S.sparks.find(function (x) { return x.id === String(c.sparkId || c.id); }); return sp ? sp.title : String(c.title || c.sparkId || "卡片"); }), outcome: d.outcome || "已送达", note: d.note || "", detail: d.detail || "" }; });
        var deliveryDiag = S.rawStatus.diagnostics && S.rawStatus.diagnostics.delivery && typeof S.rawStatus.diagnostics.delivery === "object" ? S.rawStatus.diagnostics.delivery : {};
        S.diag.neverDelivered = (Array.isArray(deliveryDiag.neverDelivered) ? deliveryDiag.neverDelivered : []).map(function (x) { return v07MapNeverDeliveredItem(x, S.sparks); });
        S.diag.lowUse = (Array.isArray(deliveryDiag.highDeliveryLowUsage) ? deliveryDiag.highDeliveryLowUsage : Array.isArray(deliveryDiag.lowUse) ? deliveryDiag.lowUse : []).map(function (x) { return { id: String(x.id || x.sparkId || ""), title: x.title || "闪回卡片", deliveries: Number(x.deliveries || x.delivered || 0), reason: x.reason || "弹出过多次但没有被继续使用" }; });
        var timeline = results[4].ok ? v07Unwrap(results[4].value) || {} : {};
        var tlItems = Array.isArray(timeline) ? timeline : Array.isArray(timeline.items) ? timeline.items : Array.isArray(timeline.entries) ? timeline.entries : [];
        var TL_KIND_LABELS = {
          "core.write": "核心写入",
          "topic.write": "专题更新",
          "persona.write": "人设更新",
          "soul.write": "人设更新",
          "spark.save": "闪回新增",
          "spark.update": "闪回修改",
          "spark.archive": "闪回归档",
          "spark.supersede": "闪回替换",
          "spark.feedback": "闪回反馈",
          "spark.links": "闪回连线",
          "spark.retire": "闪回升华专题",
        };
        function fmtTlTime(rawAt) {
          if (typeof rawAt === "number") return new Date(rawAt).toISOString().slice(0, 16).replace("T", " ");
          var str = String(rawAt || "");
          if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str)) {
            var dt = new Date(str);
            if (!isNaN(dt.getTime())) {
              var pad = function (n) { return n < 10 ? "0" + n : String(n); };
              return dt.getFullYear() + "-" + pad(dt.getMonth() + 1) + "-" + pad(dt.getDate()) + " " + pad(dt.getHours()) + ":" + pad(dt.getMinutes());
            }
          }
          return str;
        }
        function fmtTlTarget(it) {
          var raw = it.target;
          if (raw && typeof raw === "object") {
            if (raw.type === "core") return "核心记忆";
            if (raw.type === "topic") {
              var tp = S.topics.find(function (x) { return x.id === String(raw.id || ""); });
              return (tp && tp.title) || raw.title || raw.id || "专题记忆";
            }
            if (raw.type === "spark") {
              var sp = S.sparks.find(function (x) { return x.id === String(raw.id || ""); });
              return raw.title || (sp && sp.title) || raw.id || "闪回卡片";
            }
            return String(raw.title || raw.label || raw.id || "记忆");
          }
          return String(raw || it.targetLabel || it.title || it.cardRef || it.topicKey || "记忆");
        }
        function fmtTlDetail(it, targetLabel) {
          if (typeof it.detail === "string" && it.detail.trim()) return it.detail.trim();
          if (typeof it.summary === "string" && it.summary.trim()) return it.summary.trim();
          var act = String(it.action || "");
          if (act === "core.write") return "已更新当前人设的核心记忆";
          if (act === "topic.write") return "已写入或更新专题「" + targetLabel + "」";
          if (act === "persona.write" || act === "soul.write") return "已更新人设卡「" + targetLabel + "」";
          if (act === "spark.save") return "已保存闪回卡片「" + targetLabel + "」";
          if (act === "spark.update") return "已更新闪回卡片「" + targetLabel + "」";
          if (act === "spark.archive") return "已归档闪回卡片「" + targetLabel + "」";
          if (act === "spark.supersede") return "已替换闪回卡片「" + targetLabel + "」";
          if (act === "spark.links") return "已更新 " + Number((it.detail && it.detail.changedItems) || 1) + " 张闪回卡片的关联连线";
          if (act === "spark.retire") return "已将闪回合并沉淀至专题「" + targetLabel + "」";
          if (act === "spark.feedback") return "已记录闪回使用反馈";
          return "";
        }
        S.history = tlItems.map(function (it, i) {
          var runId = it.runId || it.run_id || it.autoRunId || null;
          var at = it.at || it.time || it.createdAt || it.timestamp || "";
          var when = fmtTlTime(at);
          var act = it.action ? String(it.action) : "";
          var kind = it.kind || it.type || it.category || TL_KIND_LABELS[act] || (act || "记忆变更");
          var targetLabel = fmtTlTarget(it);
          var detailText = fmtTlDetail(it, targetLabel);
          return { id: String(it.id || ("tl-" + i)), time: when, _sortKey: String(at || when), host: it.host || "DSH 端", kind: kind, target: targetLabel, detail: detailText, status: it.undoneAt || it.undone ? "已撤销" : "已生效", canUndo: !!runId, undone: !!(it.undoneAt || it.undone), runId: runId };
        });
        var auto = results[5].ok ? v07Unwrap(results[5].value) || {} : {};
        (Array.isArray(auto.runs) ? auto.runs : []).forEach(function (run) {
          if (!run || !run.runId && !run.id) return;
          var runId = run.runId || run.id;
          if (S.history.some(function (hItem) { return hItem.runId === runId; })) return;
          var at = run.at || run.createdAt || run.time || "";
          S.history.push({ id: "run-" + runId, time: typeof at === "number" ? new Date(at).toISOString().slice(0, 16).replace("T", " ") : String(at), host: "DSH 端", kind: "自动整理", target: run.target || "专题记忆", detail: run.summary || run.detail || "按自动整理规则执行", status: run.undoneAt || run.undone ? "已撤销" : "已生效", canUndo: !run.undoneAt && !run.undone, undone: !!(run.undoneAt || run.undone), runId: runId });
        });
        S.history.sort(function (a, b) { return String(b._sortKey || b.time).localeCompare(String(a._sortKey || a.time)); });
        S.conflicts = [];
        if (results[0] && results[0].ok && results[0].value) {
          var pctx = v07Unwrap(results[0].value);
          if (pctx && typeof pctx === "object") {
            if (pctx.host === "antigravity") S.hostMode = "antigravity";
            else if (pctx.publicOnly === true) S.hostMode = "public";
            if (typeof pctx.trustedAdmin === "boolean") S.trustedAdmin = pctx.trustedAdmin && !(S.rawStatus.readOnly === true || p.readOnly === true);
          }
        }
        if (results[1] && results[1].ok && results[1].value) {
          v07AdoptConflicts(S, results[1].value);
          S.conflicts.forEach(function (cf) {
            if (cf.kind === "persona" && cf.status !== "resolved") {
              var ps = S.personas.find(function (x) { return x.id === cf.targetId; });
              if (ps) ps.frozen = true;
            }
          });
        }
        if (results[6] && results[6].ok && results[6].value) {
          v07AdoptSharing(S, results[6].value);
        }
        if (results[7] && results[7].ok && results[7].value) {
          v07AdoptDiagnostics(S, results[7].value);
        }
      }

      useEffect(function () {
        aliveRef.current = true;
        async function loadAll() {
          try {
            if (p && p.v07Context && typeof p.v07Context === "object") {
              v07AdoptContext(S, p.v07Context, p);
              S.rawStatus = p.status || (p.modeStatus && typeof p.modeStatus === "object" ? p.modeStatus : {});
              S.ui.hostMode = S.hostMode;
              if (Array.isArray(p.v07Context.history)) S.history = p.v07Context.history.map(function (x) { return v07Clone(x); });
              if (Array.isArray(p.v07Context.conflicts)) S.conflicts = p.v07Context.conflicts.map(v07NormConflict);
              if (Array.isArray(p.v07Context.sparks)) S.sparks = v07Clone(p.v07Context.sparks);
              if (Array.isArray(p.v07Context.archivedSparks)) S.archivedSparks = v07Clone(p.v07Context.archivedSparks);
              if (Array.isArray(p.v07Context.suggestions)) S.suggestions = p.v07Context.suggestions.map(v07NormSuggestion);
              if (Array.isArray(p.v07Context.topics)) S.topics = p.v07Context.topics.map(v07NormalizeTopic);
              if (Array.isArray(p.v07Context.personas)) S.personas = p.v07Context.personas.map(v07NormalizePersona);
              if (Array.isArray(p.v07Context.sessions)) S.sessions = v07Clone(p.v07Context.sessions);
              if (Array.isArray(p.v07Context.workspaces)) S.workspaces = v07Clone(p.v07Context.workspaces);
              if (Array.isArray(p.v07Context.sparkClusters)) S.sparkClusters = v07Clone(p.v07Context.sparkClusters);
              if (p.v07Context.diag) S.diag = v07Clone(p.v07Context.diag);
              if (p.v07Context.settings) Object.keys(p.v07Context.settings).forEach(function (k) { if (p.v07Context.settings[k] !== undefined) S.settings[k] = p.v07Context.settings[k]; });
              var injCfg = readConfig();
              if (injCfg) applyConfigToModel(S, injCfg);
              if (!S.ui.previewPersona) S.ui.previewPersona = S.scope || "global";
              if (!S.ui.workspace) S.ui.workspace = (p && p.workspaceId) || (S.workspaces[0] && S.workspaces[0].path) || "all";
              if (!S.ui.sessionId) S.ui.sessionId = (p && p.sessionId) || (S.sessions[0] && S.sessions[0].id) || "";
              S.previewPersona = S.ui.previewPersona;
              S.ui.hostMode = S.hostMode;
            } else {
              await loadReal();
            }
          } catch (error) {
            S.degraded = true;
          }
          if (!aliveRef.current) return;
          S.ui.loaded = true;
          paint();
        }
        loadAll();
        return function () { aliveRef.current = false; };
      }, []);

      useEffect(function () {
        if (typeof window === "undefined" || !window || typeof window.addEventListener !== "function") return undefined;
        function onShortcut(e) {
          if (!e || !(e.ctrlKey || e.metaKey)) return;
          var key = String(e.key || "").toLowerCase();
          if (key !== "k") return;
          if (e.preventDefault) e.preventDefault();
          openDialog("search", { query: "" });
        }
        window.addEventListener("keydown", onShortcut);
        return function () { if (window && typeof window.removeEventListener === "function") window.removeEventListener("keydown", onShortcut); };
      }, []);

      var hm = V07_HOSTS[S.hostMode] || V07_HOSTS[S.hostMode === undefined ? "dsh" : S.hostMode] || Object.assign({}, V07_HOSTS.dsh, { id: S.hostMode, badge: "受限访问", trustedAdmin: false, canSwitchSessionCard: false, notice: "当前访问权限受限，只能查看可用内容。" });
      function canAdmin() { return S.trustedAdmin === true && hm.trustedAdmin === true; }
      function restricted() { return hm.publicOnly || hm.revokedSession; }
      function switchToDsh() { toast("当前是受限访问，不能在这里切换身份；请在 DSH 桌面端重新打开此面板", "warn"); }

      function icon(kind, size) {
        var paths = {
          overview: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
          persona: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20c1-4 4-5 7-5s6 1 7 5",
          core: "M5 5h14v14H5zM8 9h8M8 12h8M8 15h5",
          topics: "M4 6h6l2 2h8v11H4z",
          sparks: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z",
          conflicts: "M13 2L5 13h6l-1 9 9-12h-6z",
          sharing: "M12 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM5 17a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 17a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM10 11l-3 5M14 11l3 5",
          curation: "M5 4h14v4H5zM5 10h14v4H5zM5 16h9v4H5z",
          archived: "M4 5h16v4H4zM6 9v10h12V9M10 13h4",
          history: "M4 12a8 8 0 1 0 2-5M4 4v4h4M12 8v5l3 2",
          diag: "M3 12h4l2-6 4 12 2-6h6",
          settings: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2",
          search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5",
          sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19",
          moon: "M20 14a8 8 0 1 1-10-10 7 7 0 0 0 10 10z",
          fold: "M4 6h16M4 12h10M4 18h16M18 9l3 3-3 3",
          check: "M5 12l4 4 10-10"
        };
        return h("svg", { width: size || 15, height: size || 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" }, h("path", { d: paths[kind] || paths.overview }));
      }

      function el(tag) {
        var kids = Array.prototype.slice.call(arguments, 2);
        return h.apply(null, [tag, arguments[1] || {}].concat(kids));
      }
      function btn(label, onclick, cls, extra) {
        var props = { type: "button", className: cls || "si-btn", onClick: onclick };
        if (extra) Object.keys(extra).forEach(function (k) { props[k] = extra[k]; });
        return h("button", props, label);
      }
      function pill(text, cls) { return h("span", { className: "si-pill " + (cls || "dim") }, text); }
      function small(text, props) { return h("small", props || {}, text); }
      function newOpId() { return "v07-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8); }

      function getPersona(id) {
        var found = S.personas.find(function (x) { return x.id === id; });
        if (found) return found;
        return S.personas.find(function (x) { return x.id === S.scope; }) || S.personas[0] || { id: id || "global", name: "未加载人设", initial: "?", sharedToAg: false, frozen: false, body: "", coreBody: "", grants: [] };
      }
      function personaName(id) { var f = S.personas.find(function (x) { return x.id === id; }); return f ? f.name : (id || "未选择"); }
      function visiblePersonas() {
        if (restricted()) return S.personas.filter(function (x) { return x.id === "global"; });
        return S.personas;
      }
      function visibleTopics(archivedOnly) {
        return S.topics.filter(function (t) {
          if (!!t.archived !== !!archivedOnly) return false;
          if (restricted()) return t.visibility === "public";
          return true;
        });
      }
      function groupNameOf(gid) {
        if (!gid) return "独立";
        if (restricted()) return "公开分组";
        var g = S.topicGroups.find(function (x) { return x.id === gid; });
        return g ? g.name : String(gid);
      }
      function currentWorkspaceObj() {
        return S.workspaces.find(function (w) { return w.path === ui.workspace; }) || S.workspaces[0] || { path: "all", label: "全部工作区", defaultPersona: "", agDefaultPersona: "" };
      }
      function currentSessionObj() {
        return S.sessions.find(function (s) { return s.id === ui.sessionId; }) || S.sessions[0] || { id: "", title: "当前对话", host: "DSH", boundPersona: S.scope };
      }
      function effectiveDefaultPersona() {
        if (restricted()) return "global";
        var ws = currentWorkspaceObj();
        if (ws.path === "all") return S.globalFallbackPersona || "global";
        var raw = S.hostMode === "antigravity" ? ws.agDefaultPersona : ws.defaultPersona;
        return raw || S.globalFallbackPersona || "global";
      }
      function unresolvedConflicts() { if (restricted()) return []; return S.conflicts.filter(function (c) { return c.status !== "resolved"; }); }
      function buildIndexLines() {
        var active = visibleTopics(false);
        var lines = [];
        active.filter(function (t) { return !t.group; }).forEach(function (t) { lines.push("- " + t.title + "（独立专题）：" + t.summary); });
        if (!restricted()) S.topicGroups.forEach(function (g) {
          var members = active.filter(function (t) { return t.group === g.id; });
          if (members.length > 0) lines.push("- [分组] " + g.name + "（收纳 " + members.length + " 篇）：" + g.summary);
        });
        return lines.length ? lines.join("\n") : "当前没有可见专题";
      }
      function coreCharsOf(persona) { return String(persona.coreBody || "").length + buildIndexLines().length; }

      function renderPager(total, curPage, pageSize, pagerKey) {
        var totalPages = Math.max(1, Math.ceil(total / pageSize));
        var safePage = Math.min(Math.max(1, curPage), totalPages);
        if (total <= pageSize) return h("div", { className: "si-pager" }, small("共 " + total + " 条"));
        var nums = [];
        for (var i = 1; i <= totalPages; i++) {
          if (i === 1 || i === totalPages || Math.abs(i - safePage) <= 1) nums.push(i);
          else if (nums[nums.length - 1] !== "...") nums.push("...");
        }
        return h("div", { className: "si-pager" },
          small("共 " + total + " 条 · 第 " + safePage + " / " + totalPages + " 页（每页 " + pageSize + " 条）"),
          h("div", { className: "si-pager-btns" },
            btn("上一页", function () { if (safePage > 1) goPager(pagerKey, safePage - 1); }, "si-btn sm", { disabled: safePage <= 1, "data-pager": pagerKey + ":" + (safePage - 1) }),
            nums.map(function (n, idx) {
              if (n === "...") return small("…", { key: "dots" + idx, style: { padding: "0 4px" } });
              return btn(String(n), function () { goPager(pagerKey, n); }, "si-btn sm" + (n === safePage ? " primary" : ""), { key: "p" + n, "data-pager": pagerKey + ":" + n });
            }),
            btn("下一页", function () { if (safePage < totalPages) goPager(pagerKey, safePage + 1); }, "si-btn sm", { disabled: safePage >= totalPages, "data-pager": pagerKey + ":" + (safePage + 1) })
          )
        );
      }

      function goPager(key, page) {
        var pg = Math.max(1, Number(page) || 1);
        if (key === "archTopic") { ui.archivedTopicPage = pg; ui.expandedArchivedTopicId = null; }
        else if (key === "archSpark") { ui.archivedSparkPage = pg; ui.expandedArchivedSparkId = null; }
        else if (key === "history") ui.historyPage = pg;
        else if (key === "diagNever") ui.diagNeverPage = pg;
        else if (key === "diagLow") ui.diagLowPage = pg;
        else if (key === "diagRounds") ui.diagRoundsPage = pg;
        else if (key === "sharing") ui.sharingPage = pg;
        paint();
      }
      function go(page) { ui.page = page; paint(); }
      function goTopic(tid) {
        ui.page = "topics"; ui.selectedGroup = "all"; ui.selectedTopicId = tid; ui.topicExpanded = false; paint();
      }

      var NAV_GROUPS = [
        { title: null, items: [{ id: "overview", label: "概览", icon: "overview" }] },
        { title: "记忆管理", items: [{ id: "persona", label: "人设卡", icon: "persona" }, { id: "core", label: "核心记忆", icon: "core" }, { id: "topics", label: "专题记忆", icon: "topics" }, { id: "sparks", label: "闪回图谱", icon: "sparks" }] },
        { title: "记忆维护", items: [{ id: "conflicts", label: "冲突处理", icon: "conflicts", badge: unresolvedConflicts().length }, { id: "sharing", label: "共享与授权", icon: "sharing" }, { id: "curation", label: "整理建议", icon: "curation", badge: restricted() ? 0 : S.suggestions.filter(function (x) { return x.status === "pending"; }).length }, { id: "archived", label: "已归档", icon: "archived" }] },
        { title: "活动与诊断", items: [{ id: "history", label: "最近变更", icon: "history" }, { id: "diag", label: "召回诊断", icon: "diag" }] },
        { title: null, items: [{ id: "settings", label: "设置", icon: "settings" }] }
      ];

      function renderNav() {
        var activePersona = getPersona(restricted() ? "global" : (S.previewPersona || S.scope));
        var cChars = coreCharsOf(activePersona);
        var corePct = Math.min(100, cChars / Math.max(1, S.settings.coreHardCap) * 100).toFixed(1);
        var nodes = [];
        NAV_GROUPS.forEach(function (g, gi) {
          if (g.title) nodes.push(small(g.title, { key: "g" + gi }));
          g.items.forEach(function (it) {
            var kids = [h("span", { className: "nav-ico", "aria-hidden": "true" }, icon(it.icon, 15)), h("span", { className: "nav-label" }, it.label)];
            if (it.badge && !restricted()) kids.push(h("span", { className: "si-nav-badge" }, String(it.badge)));
            nodes.push(btn(kids, function () { go(it.id); }, "si-nav-btn" + (ui.page === it.id ? " active" : ""), { key: it.id, title: it.label, "data-goto": it.id }));
          });
        });
        nodes.push(h("div", { className: "si-usage", key: "usage" },
          h("div", { className: "si-between" }, h("span", null, "核心占用"), h("span", null, corePct + "%")),
          h("div", { className: "si-meter" }, h("i", { style: { width: corePct + "%" } })),
          h("div", null, cChars.toLocaleString() + " / " + Number(S.settings.coreHardCap).toLocaleString() + " 字符")
        ));
        nodes.push(btn(icon("fold", 16), function () { ui.compactNav = !ui.compactNav; paint(); }, "si-fold-btn", { key: "fold", id: "btnFoldNav", title: ui.compactNav ? "展开侧边栏" : "折叠侧边栏" }));
        return h("nav", { className: "si-nav" + (ui.compactNav ? " compact" : ""), "aria-label": "面板导航" }, nodes);
      }

      function renderHeader() {
        return h("header", { className: "si-head" },
          btn([h("img", { className: "si-brand-logo", src: SHIORI_ICON_URL, alt: "Shiori" }), "Shiori"], function () { go("overview"); }, "si-brand", { id: "btnBrand", title: "回到概览" }),
          h("span", { className: "si-ver" }, "0.7"),
          h("span", { className: "si-pill " + (hm.id === "dsh" ? "good" : "gold"), "data-host-badge": "true" }, hm.badge),
          h("span", { className: "si-space" }),
          btn([icon("search", 14), " 搜索记忆 Ctrl K"], function () { openDialog("search", { query: "" }); }, "si-btn sm", { id: "btnSearch" }),
          btn([icon(ui.theme === "dark" ? "sun" : "moon", 14), ui.theme === "dark" ? " 切到浅色" : " 切到深色"], function () { ui.theme = ui.theme === "dark" ? "light" : "dark"; paint(); }, "si-btn sm", { id: "btnTheme", title: "切换亮暗主题" })
        );
      }

      function renderScopeBar() {
        var current = getPersona(restricted() ? "global" : (S.previewPersona || S.scope));
        return h("div", { className: "si-scope" },
          h("span", { className: "si-row", style: { gap: "6px" } },
            h("span", null, "工作区"),
            h("select", { id: "selWorkspace", value: restricted() ? "public" : ui.workspace, disabled: restricted(), onChange: function (e) { if (restricted()) return; ui.workspace = e && e.target ? e.target.value : ""; paint(); } },
              restricted()
                ? h("option", { value: "public", selected: true }, "公开内容")
                : (S.workspaces.length ? S.workspaces : [{ path: "all", label: "全部工作区" }]).map(function (w) {
                  return h("option", { key: w.path, value: w.path, selected: w.path === ui.workspace }, w.label || w.path);
                })
            )
          ),
          h("span", { className: "si-space" }),
          small("当前人设 · " + current.name)
        );
      }
      function renderOverview() {
        var persona = getPersona(restricted() ? "global" : (S.previewPersona || S.scope));
        var pChars = String(persona.body || "").length;
        var cChars = coreCharsOf(persona);
        var featureItems = [
          ["sparks", "闪回记忆", "spark"], ["curation", "候选整理", "auto"], ["forgetting", "遗忘归档", "auto"],
          ["semantic", "语义召回", "recall"], ["tools", "记忆工具", "general"], ["partitionWrite", "分区写入", "general"]
        ];
        var enabled = featureItems.filter(function (x) { return !!S.features[x[0]]; }).length;
        var sgCount = restricted() ? 0 : S.suggestions.filter(function (x) { return x.status === "pending"; }).length;
        var activeTopics = visibleTopics(false);
        var pPct = Math.min(100, pChars / Math.max(1, S.settings.personaCap) * 100);
        var cPct = Math.min(100, cChars / Math.max(1, S.settings.coreHardCap) * 100);
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" }, h("h2", null, "概览"), pill("运行中", "good")),
          h("div", { className: "si-ribbon" }, small("当前人设", { style: { color: "#ffe6b0" } }), h("strong", null, persona.name), h("i"), h("i"), h("i")),
          h("div", { className: "si-paper" },
            h("div", { className: "si-between" }, h("h3", null, "记忆水位"), small("按字符计数")),
            h("div", { className: "si-gauges" },
              h("div", { className: "si-gauge" },
                h("div", { className: "si-between" },
                  h("span", { className: "si-row" }, h("strong", null, "人设卡"), pill(persona.frozen ? "待处理冲突" : "正常", persona.frozen ? "danger" : "good")),
                  h("span", null, pChars.toLocaleString() + " / " + Number(S.settings.personaCap).toLocaleString(), h("strong", { style: { marginLeft: "5px" } }, pPct.toFixed(1) + "%"))
                ),
                h("div", { className: "si-meter" }, h("i", { style: { width: pPct + "%" } })),
                h("div", { className: "si-between" }, small("独立额度 · 不占核心空间"), btn("查看 ›", function () { go("persona"); }, "si-btn link", { "data-goto": "persona" }))
              ),
              h("div", { className: "si-gauge" },
                h("div", { className: "si-between" },
                  h("span", { className: "si-row" }, h("strong", null, "核心记忆"), pill("正常", "good")),
                  h("span", null, cChars.toLocaleString() + " / " + Number(S.settings.coreHardCap).toLocaleString(), h("strong", { style: { marginLeft: "5px" } }, cPct.toFixed(1) + "%"))
                ),
                h("div", { className: "si-meter" }, h("i", { style: { width: cPct + "%" } }), h("em", { style: { left: (S.settings.coreTarget / Math.max(1, S.settings.coreHardCap) * 100) + "%" } })),
                h("div", { className: "si-between" }, small("含专题目录 · 软水位 " + Number(S.settings.coreTarget).toLocaleString()), btn("查看 ›", function () { go("core"); }, "si-btn link", { "data-goto": "core" }))
              )
            )
          ),
          h("div", { className: "si-paper" },
            h("div", { className: "si-between" }, h("span", { className: "si-row" }, h("h3", null, "功能状态"), small("已启用 " + enabled + " / " + featureItems.length)), btn("管理功能 ›", function () { go("settings"); }, "si-btn link", { "data-goto": "settings" })),
            h("div", { className: "si-features" }, featureItems.map(function (it) {
              var on = !!S.features[it[0]];
              return btn(h("span", { className: "ft-l" }, h("span", null, it[1]), small(on ? "开启" : "关闭")), function () { ui.settingsTab = it[2]; ui.page = "settings"; paint(); }, "si-feature" + (on ? " on" : ""), { "data-open-settings": it[2] });
            }))
          ),
          h("div", { className: "si-shortcuts" },
            btn([
              h("span", { style: { color: "#c37908", display: "inline-flex" } }, icon("sparks", 16)),
              h("div", { className: "cap" }, h("strong", null, "闪回图谱"), small(persona.name + " · " + (restricted() ? 0 : S.sparks.length) + " 张卡片")),
              h("svg", { width: 58, height: 32, viewBox: "0 0 64 36", "aria-hidden": "true" },
                h("line", { x1: 12, y1: 12, x2: 32, y2: 18, stroke: "#e57373", strokeWidth: 1.5 }),
                h("line", { x1: 32, y1: 18, x2: 50, y2: 9, stroke: "#a78bfa", strokeWidth: 1.5 }),
                h("line", { x1: 32, y1: 18, x2: 52, y2: 27, stroke: "#60a5fa", strokeWidth: 1.5 }),
                h("circle", { cx: 12, cy: 12, r: 4, fill: "#60a5fa" }), h("circle", { cx: 32, cy: 18, r: 6, fill: "#e57373" }), h("circle", { cx: 50, cy: 9, r: 4.5, fill: "#a78bfa" })
              ),
              h("span", { style: { fontSize: "18px", color: "var(--dim)" } }, "›")
            ], function () { go("sparks"); }, "si-jump", { "data-goto": "sparks" }),
            h("div", { className: "si-jump", style: { cursor: "default" } },
              btn([h("span", { style: { color: "var(--accent)", display: "inline-flex" } }, icon("topics", 16)), h("div", { className: "cap" }, h("strong", null, "专题记忆"), small("当前可见 · " + activeTopics.length + " 篇"))], function () { go("topics"); }, "si-row si-jump-main", { style: { flex: 1, border: 0, background: "transparent", padding: 0, textAlign: "left", color: "inherit", font: "inherit", cursor: "pointer" }, "data-goto": "topics" }),
              sgCount ? btn(sgCount + " 条建议", function () { go("curation"); }, "si-btn sm", { style: { background: "var(--gold)", color: "var(--goldtext)", borderColor: "transparent" }, "data-goto": "curation" }) : null,
              h("span", { style: { fontSize: "18px", color: "var(--dim)" } }, "›")
            )
          )
        );
      }

      async function refreshPersonaCardRefs() {
        if (p && p.v07Context) return;
        try {
          var st = await rpc("getStatus", {});
          var cards = st && st.diagnostics && Array.isArray(st.diagnostics.cards) ? st.diagnostics.cards : [];
          if (!S._cardRefMap) S._cardRefMap = {};
          cards.forEach(function (c) {
            if (c && typeof c.name === "string" && typeof c.ref === "string" && c.ref.length > 0) {
              S._cardRefMap[c.name] = c.ref;
              var ps = S.personas.find(function (x) { return x.id === c.name; });
              if (ps) ps.cardRef = c.ref;
            }
          });
        } catch (err) { /* ignore */ }
      }

      async function loadPersonaCard(persona) {
        if (!persona || persona._loaded || persona._loading || (p && p.v07Context)) return;
        if (!persona.cardRef && persona.id !== S.scope) await refreshPersonaCardRefs();
        var ref = persona.cardRef;
        if (!ref && persona.id !== S.scope) return;
        persona._loading = true;
        try {
          var cardViewR = await rpc("getMemoryView", ref ? { cardRef: ref } : {});
          var cardView = v07Unwrap(cardViewR) || {};
          if (cardView.l0) {
            persona.body = String(cardView.l0.text || "");
            if (cardView.l0.revision !== undefined) persona.revision = cardView.l0.revision;
          }
          if (cardView.l1) {
            persona.coreBody = v07CoreBodyOf(cardView.l1);
            if (cardView.l1.revision !== undefined) persona.coreRevision = cardView.l1.revision;
          }
          persona._loaded = true;
          if (aliveRef.current) paint();
        } catch (err) {
          /* 保持当前已有内容，不阻塞页面 */
        } finally {
          persona._loading = false;
        }
      }

      async function loadTopicDetail(topicObj) {
        if (!topicObj || !topicObj.id || topicObj._detailLoaded || topicObj._detailLoading || (p && p.v07Context)) return;
        topicObj._detailLoading = true;
        try {
          var raw = await rpc("getMemoryView", { topicKey: topicObj.id });
          var unwrapped = v07Unwrap(raw) || {};
          var t = unwrapped.topic;
          if (t && typeof t === "object") {
            if (typeof t.content === "string") topicObj.body = t.content;
            if (t.version !== undefined) topicObj._version = t.version;
            if (typeof t.updated === "string") topicObj.updated = t.updated;
            if (typeof t.title === "string") topicObj.title = t.title;
            if (typeof t.summary === "string") topicObj.summary = t.summary;
          }
          topicObj._detailLoaded = true;
          if (aliveRef.current) paint();
        } catch (err) {
          /* 保持已有内容 */
        } finally {
          topicObj._detailLoading = false;
        }
      }

      async function loadSparkDetail(sparkObj) {
        if (!sparkObj || !sparkObj.id || sparkObj._detailLoaded || sparkObj._detailLoading || (p && p.v07Context)) return;
        sparkObj._detailLoading = true;
        try {
          var raw = await executeTool("spark_read", { id: sparkObj.id });
          var unwrapped = v07Unwrap(raw) || {};
          var card = unwrapped.card || unwrapped;
          if (card && typeof card === "object") {
            if (Array.isArray(card.triggers)) sparkObj.triggers = card.triggers.slice();
            if (typeof card.content === "string" && card.content.length > 0) sparkObj.content = card.content;
            if (card.revision !== undefined) sparkObj.revision = card.revision;
            if (typeof card.title === "string" && card.title.length > 0) sparkObj.title = card.title;
          }
          sparkObj._detailLoaded = true;
          if (aliveRef.current) paint();
        } catch (err) {
          /* 详情按需补齐失败时不阻塞页面 */
        } finally {
          sparkObj._detailLoading = false;
        }
      }

      async function startCopyPersona() {
        var p0 = getPersona(ui.previewPersona);
        if (!canAdmin() || hm.publicOnly || hm.revokedSession || !p0 || p0.id === "global") return;
        var copyName = p0.name + " 副本";
        var res;
        try { res = await executeTool("soul_update", { content: p0.body, expectedRevision: null }, { createCard: copyName }); }
        catch (error) { toast(v07Error(error), "err"); return; }
        var resVal = v07Unwrap(res) || {};
        var newRev = typeof resVal.revision === "string" ? resVal.revision : (resVal.card && resVal.card.revision !== undefined ? resVal.card.revision : null);
        var copy = v07NormalizePersona({ id: copyName, name: copyName, initial: p0.initial, sharedToAg: false, body: p0.body, coreBody: "", revision: newRev, coreRevision: null, _loaded: true, grants: [] });
        S.personas.push(copy);
        ui.previewPersona = copy.id; S.previewPersona = copy.id;
        ui.personaDraftId = null; ui.personaDraft = undefined;
        await refreshPersonaCardRefs();
        toast("已复制人设卡「" + copyName + "」");
      }
      function startNewPersona() {
        if (!canAdmin() || hm.publicOnly || hm.revokedSession) return;
        openDialog("newPersona", { name: "", error: "" });
      }

      function renderPersonaPage() {
        var list = visiblePersonas();
        var persona = list.find(function (x) { return x.id === ui.previewPersona; }) || list[0];
        if (!persona) {
          return h("div", { className: "si-stack" }, h("h2", null, "人设卡"), h("div", { className: "si-paper" }, small("当前没有人设卡数据。")));
        }
        if (ui.previewPersona !== persona.id) ui.previewPersona = persona.id;
        var ws = currentWorkspaceObj();
        var sess = currentSessionObj();
        var isAll = ws.path === "all";
        var defId = effectiveDefaultPersona();
        var same = persona.id === sess.boundPersona;
        var canEdit = canAdmin() && !hm.publicOnly && !hm.revokedSession && !persona.frozen;
        var draftPersona = ui.personaDraftId === persona.id && typeof ui.personaDraft === "string" ? ui.personaDraft : persona.body;
        var locked = hm.publicOnly || hm.revokedSession;
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" },
            h("h2", null, "人设卡"),
            h("div", { className: "si-row" },
              btn("复制人设", startCopyPersona, "si-btn", { id: "btnCopyPersona", disabled: locked || !canAdmin() || persona.id === "global" }),
              btn("新建人设卡", startNewPersona, "si-btn primary", { id: "btnNewPersona", disabled: !canAdmin() })
            )
          ),
          h("div", { className: "si-decks" },
            h("div", { className: "si-paper", style: { padding: "14px" } },
              h("h3", null, "我的人设卡"),
              h("div", { className: "si-deck-scroll" }, list.map(function (item) {
                var marks = [];
                if (item.id === sess.boundPersona) marks.push("对话使用");
                if (item.id === defId) marks.push("默认");
                if (item.frozen && !hm.publicOnly) marks.push("锁定中");
                return btn([
                  h("span", { className: "si-initial" }, item.initial || String(item.name || "?").slice(0, 1).toUpperCase()),
                  h("div", { style: { flex: 1, minWidth: 0 } }, h("div", null, item.name), small(marks.join(" · ")))
                ], function () { ui.previewPersona = item.id; S.previewPersona = item.id; ui.personaDraftId = null; ui.personaDraft = undefined; paint(); loadPersonaCard(item); }, "si-deck-btn" + (item.id === persona.id ? " selected" : ""), { "data-pick-persona": item.id, key: item.id });
              })),
              small("选卡只预览，人设、核心和闪回会一起切换。保存修改会写入选中的卡。", { style: { marginTop: "4px", lineHeight: 1.6, display: "block" } })
            ),
            h("div", { className: "si-stack" },
              h("div", { className: "si-paper" },
                h("div", { className: "si-between" },
                  h("span", { className: "si-row" }, h("h3", null, isAll ? "全局默认人设" : "工作区默认人设"), h("strong", null, personaName(defId))),
                  btn("设置默认人设", function () { if (!locked && canAdmin()) openDefaultsDialog(); }, "si-btn", { id: "btnOpenDefaultsDialog", disabled: locked || !canAdmin() })
                ),
                h("div", { className: "si-stack", style: { gap: "6px" } },
                  small("选择对话"),
                  h("div", { className: "si-row" },
                    h("select", { id: "selSession", value: sess.id, style: { flex: 1, minWidth: "240px" }, onChange: function (e) { ui.sessionId = e && e.target ? e.target.value : ""; paint(); } },
                      S.sessions.map(function (s, si) {
                        var bound = s.boundPersona;
                        return h("option", { key: "sess-" + si, value: s.id, selected: s.id === sess.id }, locked ? ("对话 " + (si + 1)) : (s.id + "（" + (s.title || "") + " · 当前 " + personaName(bound || S.scope) + "）"));
                      })
                    ),
                    hm.canSwitchSessionCard
                      ? (same ? btn("当前已使用 " + persona.name, function () {}, "si-btn", { id: "btnSwitchSessionPersona", disabled: true })
                        : btn("切换为 " + persona.name, function () { if (!canAdmin()) return; openDialog("switchPersona", { targetId: persona.id }); }, "si-btn primary", { id: "btnSwitchSessionPersona", disabled: !canAdmin(), title: canAdmin() ? "" : "当前访问不可更改对话人设" }))
                      : btn("不支持中途换卡", function () {}, "si-btn", { id: "btnSwitchSessionPersona", disabled: true, title: "Antigravity 已有对话不支持中途换卡" })
                  )
                )
              ),
              h("div", { className: "si-paper" },
                h("div", { className: "si-between" }, h("h3", null, "人设正文  " + persona.name), small("独立计算容量")),
                persona.frozen && !hm.publicOnly ? h("div", { className: "si-banner danger" }, h("span", null, "这张人设卡同时被两处改过，暂时锁定避免互相覆盖。处理完冲突后即可继续编辑。"), btn("去处理冲突", function () { go("conflicts"); }, "si-btn primary sm", { "data-goto": "conflicts" })) : null,
                hm.revokedSession ? h("div", { className: "si-banner danger" }, h("span", null, "访问权限已停用，当前无法查看或编辑私人人设正文。")) :
                  h("div", { className: "si-stack" },
                    h("textarea", { id: "txtPersonaBody", className: "si-editor-persona", rows: 16, value: draftPersona, readOnly: !canEdit, onChange: function (e) { if (!canEdit) return; ui.personaDraftId = persona.id; ui.personaDraft = e && e.target ? e.target.value : ""; paint(); } }, draftPersona),
                    h("div", { className: "si-between" },
                      h("div", { className: "si-row" },
                        btn("保存修改", function () { savePersonaDraft(persona); }, "si-btn primary", { id: "btnSavePersona", disabled: !canEdit }),
                        btn("还原", function () { if (!canEdit) return; ui.personaDraftId = null; ui.personaDraft = undefined; ui.personaDraft = persona.body; ui.personaDraftId = persona.id; paint(); toast("已还原为已保存的人设正文"); }, "si-btn", { id: "btnRestorePersona", disabled: !canEdit })
                      ),
                      small(Number(draftPersona.length).toLocaleString() + " / " + Number(S.settings.personaCap).toLocaleString() + " 字符")
                    )
                  )
              )
            )
          )
        );
      }

      async function savePersonaDraft(persona) {
        if (!canAdmin() || hm.publicOnly || hm.revokedSession || persona.frozen) return;
        var txt = ui.personaDraftId === persona.id && typeof ui.personaDraft === "string" ? ui.personaDraft : persona.body;
        var args = { content: txt, expectedRevision: persona.revision !== undefined ? persona.revision : null };
        var extra = {};
        if (persona.id !== S.scope) {
          if (!persona.cardRef && !(p && p.v07Context)) await refreshPersonaCardRefs();
          if (persona.cardRef) extra.cardRef = persona.cardRef;
        }
        var res;
        try { res = await executeTool("soul_update", args, extra); }
        catch (error) { toast(v07Error(error), "err"); return; }
        var resVal = v07Unwrap(res) || {};
        persona.body = txt;
        if (typeof resVal.revision === "string" && resVal.revision.length > 0) {
          persona.revision = resVal.revision;
        } else if (resVal.card && typeof resVal.card.revision === "string") {
          persona.revision = resVal.card.revision;
        }
        if (!(p && p.v07Context)) {
          try {
            var refView = v07Unwrap(await rpc("getMemoryView", extra.cardRef ? { cardRef: extra.cardRef } : {})) || {};
            if (refView.l0 && refView.l0.revision !== undefined) persona.revision = refView.l0.revision;
          } catch (refErr) { /* ignore */ }
        }
        ui.personaDraftId = null; ui.personaDraft = undefined;
        S.history.unshift({ id: "rpc-p-" + Date.now(), time: "刚刚", host: hm.badge, kind: "人设卡修改", target: "人设卡 · " + persona.name, detail: "在管理面板更新了人设正文", status: "已生效", canUndo: false, undone: false });
        toast("人设卡「" + persona.name + "」已保存");
      }

      function renderCorePage() {
        var persona = getPersona(restricted() ? "global" : (S.previewPersona || S.scope));
        var coreConflict = S.conflicts.find(function (c) { return c.kind === "core" && c.status !== "resolved"; });
        var indexLines = buildIndexLines();
        var total = String(persona.coreBody || "").length + indexLines.length;
        var draftCore = ui.coreDraftPersonaId === persona.id && typeof ui.coreDraft === "string" ? ui.coreDraft : persona.coreBody;
        var canEditCore = canAdmin() && !hm.publicOnly && !hm.revokedSession;
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" }, h("h2", null, "核心记忆 · " + persona.name), small("正文与目录合计 " + total + " / " + Number(S.settings.coreHardCap).toLocaleString() + " 字符")),
          coreConflict && !hm.publicOnly && !hm.revokedSession ? h("div", { className: "si-banner warn" }, h("span", null, "核心记忆有一处待确认的双端修改，未确认前不会影响日常对话。"), btn("查看并处理", function () { ui.selectedConflictId = coreConflict.id; ui.page = "conflicts"; ui.staleBannerText = ""; paint(); }, "si-btn primary sm", { "data-open-conflict": coreConflict.id })) : null,
          h("div", { className: "si-settings-seg" },
            btn("核心正文", function () { ui.coreTab = "edit"; paint(); }, "si-seg-btn" + (ui.coreTab === "edit" ? " on" : ""), { "data-core-tab": "edit" }),
            btn("专题目录预览（自动生成）", function () { ui.coreTab = "index"; paint(); }, "si-seg-btn" + (ui.coreTab === "index" ? " on" : ""), { "data-core-tab": "index" })
          ),
          ui.coreTab === "edit" ? h("div", { className: "si-paper" },
            h("h3", null, "核心正文"),
            hm.revokedSession ? h("div", { className: "si-banner danger" }, h("span", null, "访问权限已停用，当前无法查看私人核心记忆。")) :
              h("div", { className: "si-stack" },
                h("textarea", { id: "txtCoreBody", className: "si-editor-core", rows: 20, value: draftCore, readOnly: !canEditCore, onChange: function (e) { if (!canEditCore) return; ui.coreDraftPersonaId = persona.id; ui.coreDraft = e && e.target ? e.target.value : ""; paint(); } }, draftCore),
                h("div", { className: "si-between" },
                  btn("保存修改", function () { saveCoreDraft(persona); }, "si-btn primary", { id: "btnSaveCore", disabled: !canEditCore }),
                  small("正文 " + String(draftCore).length + " 字符")
                )
              )
          ) : h("div", { className: "si-paper" },
            h("div", { className: "si-between" }, h("h3", null, "专题目录预览（只读）"), small("独立专题直接列出；已归入分组的专题只显示分组摘要，助手查组时再看组内清单")),
            h("pre", { className: "diff-body", style: { height: "clamp(360px,calc(100vh - 340px),680px)" } }, indexLines)
          )
        );
      }

      async function saveCoreDraft(persona) {
        if (!canAdmin() || hm.publicOnly || hm.revokedSession || persona.frozen) return;
        var txt = ui.coreDraftPersonaId === persona.id && typeof ui.coreDraft === "string" ? ui.coreDraft : persona.coreBody;
        var args = { content: txt, expectedRevision: persona.coreRevision !== undefined ? persona.coreRevision : null };
        var extra = {};
        if (persona.id !== S.scope) {
          if (!persona.cardRef && !(p && p.v07Context)) await refreshPersonaCardRefs();
          if (persona.cardRef) extra.cardRef = persona.cardRef;
        }
        var res;
        try { res = await executeTool("core_write", args, extra); }
        catch (error) { toast(v07Error(error), "err"); return; }
        var resVal = v07Unwrap(res) || {};
        persona.coreBody = txt;
        if (typeof resVal.revision === "string" && resVal.revision.length > 0) {
          persona.coreRevision = resVal.revision;
        }
        if (!(p && p.v07Context)) {
          try {
            var refView = v07Unwrap(await rpc("getMemoryView", extra.cardRef ? { cardRef: extra.cardRef } : {})) || {};
            if (refView.l1 && refView.l1.revision !== undefined) persona.coreRevision = refView.l1.revision;
          } catch (refErr) { /* ignore */ }
        }
        ui.coreDraftPersonaId = null; ui.coreDraft = undefined;
        S.history.unshift({ id: "rpc-c-" + Date.now(), time: "刚刚", host: hm.badge, kind: "核心记忆修改", target: persona.name + " · 核心记忆", detail: "在管理面板更新了核心记忆正文", status: "已生效", canUndo: false, undone: false });
        toast("核心记忆已保存");
      }

      function renderTopicsPage() {
        var all = visibleTopics(false);
        var ungrouped = all.filter(function (t) { return !t.group; }).length;
        var q = String(ui.topicSearch || "").trim().toLowerCase();
        var filtered = all.filter(function (t) {
          var grpOk = ui.selectedGroup === "all" ? true : (ui.selectedGroup === "ungrouped" ? !t.group : t.group === ui.selectedGroup);
          var qOk = !q || String(t.title || "").toLowerCase().indexOf(q) >= 0 || String(t.summary || "").toLowerCase().indexOf(q) >= 0 || String(t.body || "").toLowerCase().indexOf(q) >= 0;
          return grpOk && qOk;
        });
        var selected = filtered.find(function (t) { return t.id === ui.selectedTopicId; }) || filtered[0] || null;
        if (selected) ui.selectedTopicId = selected.id;
        var locked = hm.publicOnly || hm.revokedSession || !canAdmin();
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" },
            h("div", { className: "si-row" }, h("h2", null, "专题记忆"), small(all.length + " 篇")),
            h("div", { className: "si-row" },
              btn("新建分组", function () { if (!locked && canAdmin()) openDialog("newGroup", { name: "" }); }, "si-btn", { id: "btnNewGroup", disabled: locked }),
              btn("+ 新建专题", function () { if (!locked && canAdmin()) openDialog("newTopic", { title: "", summary: "", body: "", visibility: "private", group: "" }); }, "si-btn primary", { id: "btnNewTopic", disabled: locked })
            )
          ),
          h("div", { className: "si-row" }, h("input", { id: "inpTopicSearch", type: "search", value: ui.topicSearch || "", placeholder: "搜索标题、简介或正文", style: { flex: 1, minWidth: "220px" }, onChange: function (e) { ui.topicSearch = e && e.target ? e.target.value : ""; paint(); } })),
          h("div", { className: "si-columns" + (ui.topicExpanded ? " expanded" : "") },
            h("div", { className: "col-groups" },
              btn([h("span", null, "全部专题"), h("small", { style: { color: "inherit" } }, String(all.length))], function () { ui.selectedGroup = "all"; paint(); }, "si-grp-btn" + (ui.selectedGroup === "all" ? " on" : ""), { "data-pick-group": "all" }),
              btn([h("span", null, "未分组"), h("small", { style: { color: "inherit" } }, String(ungrouped))], function () { ui.selectedGroup = "ungrouped"; paint(); }, "si-grp-btn" + (ui.selectedGroup === "ungrouped" ? " on" : ""), { "data-pick-group": "ungrouped" }),
              (restricted() ? [] : S.topicGroups).map(function (g) {
                var cnt = all.filter(function (t) { return t.group === g.id; }).length;
                return btn([h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, g.name), h("small", { style: { color: "inherit" } }, String(cnt))], function () { ui.selectedGroup = g.id; paint(); }, "si-grp-btn" + (ui.selectedGroup === g.id ? " on" : ""), { "data-pick-group": g.id, key: g.id });
              })
            ),
            h("div", { className: "col-list" }, filtered.length === 0 ? small("该分组下暂无专题", { style: { padding: "14px" } }) : filtered.map(function (t) {
              return btn([
                h("div", { className: "si-between" }, h("strong", null, t.title), pill(t.visibility === "public" ? "公开" : "私人", t.visibility === "public" ? "good" : "gold")),
                small(t.summary), small(groupNameOf(t.group), { style: { color: "var(--accent)" } })
              ], function () { ui.selectedTopicId = t.id; ui.topicExpanded = false; paint(); loadTopicDetail(t); }, "si-topic-item" + (selected && selected.id === t.id ? " chosen" : ""), { "data-pick-topic": t.id, key: t.id });
            })),
            h("article", { className: "si-paper col-reader" }, !selected ? small("点选左侧专题查看正文") : [
              h("div", { className: "si-between", style: { flex: "none" } },
                btn(ui.topicExpanded ? "‹ 返回列表" : "展开全文", function () { ui.topicExpanded = !ui.topicExpanded; paint(); }, "si-btn link", { id: "btnToggleExpand" }),
                h("div", { className: "si-row" }, btn("编辑正文", function () { if (!locked && canAdmin()) { loadTopicDetail(selected); openDialog("editTopic", { id: selected.id, value: selected.body }); } }, "si-btn sm", { id: "btnEditTopicMock", disabled: locked }))
              ),
              h("div", { style: { flex: "none" } }, h("h2", { style: { fontSize: "20px" } }, selected.title), small(selected.summary, { style: { display: "block", marginTop: "4px" } })),
              h("pre", { className: "topic-reader-body" }, selected.body),
              h("div", { className: "topic-reader-foot" },
                small("内容更新 · " + (selected.updated || "") + " · 归属：" + groupNameOf(selected.group) + (selected.group ? "（收纳在分组内，助手查组时可见）" : "（独立专题，直接写入常驻目录）")),
                h("div", { className: "si-row" },
                  btn("整理分组", function () { if (!locked && canAdmin()) openDialog("organizeTopic", { topicId: selected.id, group: selected.group || "" }); }, "si-btn", { id: "btnOrganizeTopicGroup", disabled: locked }),
                  btn("归档", function () { if (!locked && canAdmin()) openDialog("archiveTopic", { topicId: selected.id }); }, "si-btn danger", { id: "btnArchiveTopic", disabled: locked })
                )
              )
            ])
          )
        );
      }
      function manualOf(s) { return Array.isArray(s && s.manualLinks) ? s.manualLinks : []; }
      function targetOf(l) { return l && typeof l === "object" ? String(l.target !== undefined ? l.target : (l.toId !== undefined ? l.toId : l.to || "")) : String(l || ""); }
      function autoOf(s) { return Array.isArray(s && s.autoLinks) ? s.autoLinks.map(function (l) { return typeof l === "object" ? String(l.target || l.id || "") : String(l); }) : []; }
      function clusterPos(c, idx) {
        return { x: Number(c && c.x !== undefined ? c.x : 110 + (idx % 3) * 225), y: Number(c && c.y !== undefined ? c.y : 190) };
      }
      function enterCluster(id) {
        ui.graphActiveCluster = id;
        var first = null;
        if (!ui.linkPickMode) {
          first = S.sparks.find(function (s) { return s.cluster === id; });
          if (first) ui.selectedSparkId = first.id;
        }
        ui.graphZoom = 1;
        paint();
        if (first && (!first.triggers || !first.triggers.length || !first.content)) loadSparkDetail(first);
      }
      function pickSpark(id) {
        if (ui.linkPickMode && canAdmin()) {
          if (id === ui.linkSourceId) { toast("这是起点卡，请点击另一张卡（可切到其他簇选）", "warn"); return; }
          ui.linkPickedTargetId = id;
        }
        ui.selectedSparkId = id;
        paint();
        var pickedSp = S.sparks.find(function (x) { return x.id === id; });
        if (pickedSp && (!pickedSp.triggers || !pickedSp.triggers.length || !pickedSp.content)) loadSparkDetail(pickedSp);
      }
      function startPick() {
        if (!canAdmin() || !ui.selectedSparkId) return;
        ui.linkPickMode = true; ui.linkSourceId = ui.selectedSparkId; ui.linkPickedTargetId = null; ui.linkRelDraft = "";
        paint();
        toast("已进入选卡连线模式：直接点另一张卡，或返回簇总览切到其他簇再选");
      }
      function cancelPick() {
        ui.linkPickMode = false; ui.linkSourceId = null; ui.linkPickedTargetId = null; ui.linkRelDraft = "";
        paint();
      }
      async function confirmLink(srcId, tgtId) {
        if (!canAdmin() || restricted()) return;
        var src = S.sparks.find(function (x) { return x.id === srcId; });
        var tgt = S.sparks.find(function (x) { return x.id === tgtId; });
        if (!src || !tgt) return;
        var rel = String(ui.linkRelDraft || "").trim() || "手动关联";
        try {
          await executeTool("spark_link", { id: src.id, target: tgt.id, rel: rel });
        } catch (error) { toast("连线未保存：" + plainTechText(String(error && error.message ? error.message : error)), "err"); return; }
        if (!Array.isArray(src.manualLinks)) src.manualLinks = [];
        src.manualLinks.push({ target: tgt.id, rel: rel });
        ui.lastLinkUndo = { fromId: src.id, toId: tgt.id, rel: rel, wasAdd: true };
        ui.linkPickMode = false; ui.linkSourceId = null; ui.linkPickedTargetId = null; ui.linkRelDraft = "";
        paint();
        toast("已添加手动连线：" + src.title + " → " + tgt.title);
      }
      async function confirmUnlinkPair(srcId, tgtId) {
        if (!canAdmin() || restricted()) return;
        var src = S.sparks.find(function (x) { return x.id === srcId; });
        var tgt = S.sparks.find(function (x) { return x.id === tgtId; });
        if (!src || !tgt) return;
        var from = src, to = tgt, rel = "";
        var found = manualOf(src).find(function (l) { return targetOf(l) === tgt.id; });
        if (found) { rel = found.rel || "手动关联"; }
        else {
          var back = manualOf(tgt).find(function (l) { return targetOf(l) === src.id; });
          if (back) { from = tgt; to = src; rel = back.rel || "手动关联"; }
          else { cancelPick(); return; }
        }
        try {
          await executeTool("spark_unlink", { id: from.id, target: to.id, rel: rel });
        } catch (error) { toast("解开连线失败：" + plainTechText(String(error && error.message ? error.message : error)), "err"); return; }
        from.manualLinks = manualOf(from).filter(function (l) { return targetOf(l) !== to.id; });
        ui.lastLinkUndo = { fromId: from.id, toId: to.id, rel: rel, wasAdd: false };
        ui.linkPickMode = false; ui.linkSourceId = null; ui.linkPickedTargetId = null; ui.linkRelDraft = "";
        paint();
        toast("已解开连线：" + src.title + " × " + tgt.title);
      }
      async function removeDirectLink(fromId, toId) {
        if (!canAdmin() || restricted()) return;
        var cur = S.sparks.find(function (x) { return x.id === fromId; });
        if (!cur) return;
        var old = manualOf(cur).find(function (l) { return targetOf(l) === toId; });
        if (!old) return;
        var rel = old.rel || "手动关联";
        try {
          await executeTool("spark_unlink", { id: fromId, target: toId, rel: rel });
        } catch (error) { toast("解开连线失败：" + plainTechText(String(error && error.message ? error.message : error)), "err"); return; }
        cur.manualLinks = manualOf(cur).filter(function (l) { return targetOf(l) !== toId; });
        ui.lastLinkUndo = { fromId: fromId, toId: toId, rel: rel, wasAdd: false };
        paint();
        toast("已解开连线：" + cur.title + " × " + (S.sparks.find(function (x) { return x.id === toId; }) || {}).title);
      }
      async function undoLastLink() {
        if (!canAdmin() || restricted()) return;
        var u = ui.lastLinkUndo;
        if (!u) return;
        var op = u.wasAdd ? "remove" : "add";
        try {
          await executeTool(op === "add" ? "spark_link" : "spark_unlink", op === "add" ? { id: u.fromId, target: u.toId, rel: u.rel } : { id: u.fromId, target: u.toId, rel: u.rel });
        } catch (error) { toast("撤销连线失败：" + plainTechText(String(error && error.message ? error.message : error)), "err"); return; }
        var src = S.sparks.find(function (x) { return x.id === u.fromId; });
        if (src) {
          if (!Array.isArray(src.manualLinks)) src.manualLinks = [];
          if (u.wasAdd) src.manualLinks = src.manualLinks.filter(function (l) { return targetOf(l) !== u.toId; });
          else if (!src.manualLinks.some(function (l) { return targetOf(l) === u.toId; })) src.manualLinks.push({ target: u.toId, rel: u.rel });
        }
        ui.lastLinkUndo = null;
        paint();
        toast("已撤销上次连线操作");
      }

      function renderSparksPage() {
        if (hm.publicOnly || hm.revokedSession) return h("div", { className: "si-paper" }, h("h2", null, "闪回图谱"), h("p", null, "当前视角不可查看私人闪回卡片。"));
        var canLink = canAdmin();
        var activeCl = ui.graphActiveCluster ? S.sparkClusters.find(function (c) { return c.id === ui.graphActiveCluster; }) : null;
        var selectedSpark = S.sparks.find(function (s) { return s.id === ui.selectedSparkId; }) || S.sparks[0] || null;
        var positions = {};
        S.sparkClusters.forEach(function (c, idx) { positions[c.id] = clusterPos(c, idx); });
        var clusterPairCount = {};
        var seenPairs = {};
        S.sparks.forEach(function (s) {
          var targets = manualOf(s).map(targetOf).concat(autoOf(s));
          targets.forEach(function (tid) {
            var t = S.sparks.find(function (x) { return x.id === tid; });
            if (!t || !s.cluster || !t.cluster || t.cluster === s.cluster) return;
            var pk = [s.id, t.id].sort().join("::");
            if (seenPairs[pk]) return;
            seenPairs[pk] = true;
            var ck = [s.cluster, t.cluster].sort().join("::");
            clusterPairCount[ck] = (clusterPairCount[ck] || 0) + 1;
          });
        });
        var svgKids = [];
        var sideCard = null;
        var headLeft = null;
        if (!activeCl) {
          Object.keys(clusterPairCount).forEach(function (ck) {
            var ids = ck.split("::");
            var a = S.sparkClusters.find(function (c) { return c.id === ids[0]; });
            var b = S.sparkClusters.find(function (c) { return c.id === ids[1]; });
            if (!a || !b) return;
            var ap = positions[a.id], bp = positions[b.id];
            var mx = (ap.x + bp.x) / 2, my = (ap.y + bp.y) / 2;
            svgKids.push(h("line", { key: "cl" + ck, x1: ap.x, y1: ap.y, x2: bp.x, y2: bp.y, stroke: "#d6a5a5", strokeWidth: 2, strokeDasharray: "6 4" }));
            svgKids.push(h("rect", { key: "cr" + ck, x: mx - 28, y: my - 10, width: 56, height: 20, rx: 10, fill: "var(--paper)", stroke: "var(--line)" }));
            svgKids.push(h("text", { key: "ct" + ck, x: mx, y: my + 4, textAnchor: "middle", fill: "var(--dim)", fontSize: 11 }, "跨簇 " + clusterPairCount[ck] + " 条"));
          });
          S.sparkClusters.forEach(function (c) {
            var pos = positions[c.id];
            var cnt = S.sparks.filter(function (s) { return s.cluster === c.id; }).length;
            svgKids.push(h("g", { key: "cl" + c.id, className: "g-node", "data-enter-cluster": c.id, onClick: function () { enterCluster(c.id); }, style: { cursor: "pointer" } },
              h("circle", { cx: pos.x, cy: pos.y, r: 44, fill: c.soft || "#f3e8e8", stroke: c.color || "#c11b28", strokeWidth: 2 }),
              h("circle", { cx: pos.x, cy: pos.y, r: 23, fill: c.color || "#c11b28", fillOpacity: 0.78 }),
              h("text", { x: pos.x, y: pos.y + 4, textAnchor: "middle", fill: "#fff", fontSize: 13, fontWeight: 600 }, cnt + " 张"),
              h("text", { x: pos.x, y: pos.y + 62, textAnchor: "middle", fill: "var(--text)", fontSize: 13, fontWeight: 600 }, c.name)
            ));
          });
          sideCard = h("div", { className: "si-paper" },
            h("h3", null, "主题簇总览"),
            small("点击画布中任意圆簇展开第二层，查看簇内卡片、跨簇连线，以及手动连线和解开连线。"),
            h("div", { className: "si-stack", style: { gap: "6px" } }, S.sparkClusters.map(function (c) {
              var cnt = S.sparks.filter(function (s) { return s.cluster === c.id; }).length;
              return btn([h("span", null, c.name), pill(cnt + " 张 ›", "gold")], function () { enterCluster(c.id); }, "si-btn", { key: "sb" + c.id, style: { justifyContent: "space-between" }, "data-enter-cluster": c.id });
            }))
          );
          headLeft = [h("h2", { key: "gh" }, "闪回图谱"), btn("第一层：全部主题簇（点圆簇进入第二层）", function () {}, "si-btn link", { key: "back", style: { cursor: "default" }, disabled: true })];
        } else {
          var members = S.sparks.filter(function (s) { return s.cluster === activeCl.id; });
          var memberIds = {};
          members.forEach(function (m) { memberIds[m.id] = true; });
          var cur = (selectedSpark && members.find(function (m) { return m.id === selectedSpark.id; })) || members[0] || null;
          if (cur) ui.selectedSparkId = cur.id;
          var srcCard = ui.linkPickMode ? S.sparks.find(function (x) { return x.id === ui.linkSourceId; }) : null;
          var pickedTarget = ui.linkPickMode && ui.linkPickedTargetId ? S.sparks.find(function (x) { return x.id === ui.linkPickedTargetId; }) : null;
          var externalList = [];
          var externalMap = {};
          var internalEdges = [];
          var crossEdges = [];
          var seen = {};
          members.forEach(function (s) {
            manualOf(s).forEach(function (ml) {
              var tid = targetOf(ml);
              if (memberIds[tid]) {
                var k = [s.id, tid].sort().join("-m-");
                if (!seen[k]) { seen[k] = true; var tb = members.find(function (x) { return x.id === tid; }); if (tb) internalEdges.push({ a: s, b: tb, manual: true }); }
              } else {
                var t = S.sparks.find(function (x) { return x.id === tid; });
                var extCl = t ? S.sparkClusters.find(function (c) { return c.id === t.cluster; }) : null;
                if (extCl && !externalMap[extCl.id]) {
                  var ex = { cluster: extCl, x: 585, y: 115 + externalList.length * 145 };
                  externalMap[extCl.id] = ex; externalList.push(ex);
                }
                if (extCl) crossEdges.push({ a: s, ext: externalMap[extCl.id], manual: true });
              }
            });
            autoOf(s).forEach(function (tid) {
              if (memberIds[tid]) {
                var k = [s.id, tid].sort().join("-a-");
                if (!seen[k]) { seen[k] = true; var tb = members.find(function (x) { return x.id === tid; }); if (tb) internalEdges.push({ a: s, b: tb, manual: false }); }
              } else {
                var t = S.sparks.find(function (x) { return x.id === tid; });
                var extCl = t ? S.sparkClusters.find(function (c) { return c.id === t.cluster; }) : null;
                if (extCl && !externalMap[extCl.id]) {
                  var ex = { cluster: extCl, x: 585, y: 115 + externalList.length * 145 };
                  externalMap[extCl.id] = ex; externalList.push(ex);
                }
                if (extCl) crossEdges.push({ a: s, ext: externalMap[extCl.id], manual: false });
              }
            });
          });
          internalEdges.forEach(function (e, idx) {
            svgKids.push(h("line", { key: "ie" + idx, x1: e.a.x, y1: e.a.y, x2: e.b.x, y2: e.b.y, stroke: "#d98a8a", strokeWidth: e.manual ? 2.1 : 1.5, strokeDasharray: e.manual ? undefined : "5 4" }));
          });
          crossEdges.forEach(function (e, idx) {
            svgKids.push(h("line", { key: "ce" + idx, x1: e.a.x, y1: e.a.y, x2: e.ext.x - 56, y2: e.ext.y, stroke: e.ext.cluster.color || "#c11b28", strokeWidth: e.manual ? 2.1 : 1.6, strokeDasharray: e.manual ? undefined : "6 4", strokeOpacity: 0.75 }));
          });
          externalList.forEach(function (ex) {
            svgKids.push(h("g", { key: "ext" + ex.cluster.id, className: "g-node", "data-enter-cluster": ex.cluster.id, onClick: function () { enterCluster(ex.cluster.id); }, style: { cursor: "pointer" } },
              h("rect", { x: ex.x - 56, y: ex.y - 18, width: 112, height: 36, rx: 18, fill: ex.cluster.soft || "#f3e8e8", stroke: ex.cluster.color || "#c11b28", strokeWidth: 1.6, strokeDasharray: "4 3" }),
              h("text", { x: ex.x, y: ex.y - 2, textAnchor: "middle", fill: "var(--text)", fontSize: 11, fontWeight: 600 }, "跨簇 → " + ex.cluster.name),
              h("text", { x: ex.x, y: ex.y + 12, textAnchor: "middle", fill: "var(--dim)", fontSize: 10 }, "点此跳转")
            ));
          });
          members.forEach(function (s) {
            var isSrc = !!(srcCard && s.id === srcCard.id);
            var isTgt = !!(pickedTarget && s.id === pickedTarget.id);
            var on = !ui.linkPickMode && cur && s.id === cur.id;
            var ring = isSrc ? "#c11b28" : (isTgt ? "#08755b" : ((s.vitality === "long" || s.vitality === "evergreen") ? "#52b788" : ((s.vitality === "short" || s.vitality === "ephemeral") ? "#60a5fa" : "#9ca3af")));
            var rad = (on || isSrc || isTgt) ? 17 : 13;
            svgKids.push(h("g", { key: "sp" + s.id, className: "g-node", "data-pick-spark": s.id, onClick: function () { pickSpark(s.id); }, style: { cursor: "pointer" } },
              h("circle", { cx: s.x, cy: s.y, r: rad, fill: activeCl.color || "#c11b28", fillOpacity: 0.78, stroke: ring, strokeWidth: (on || isSrc || isTgt) ? 4 : 2.5 }),
              h("text", { x: s.x + 20, y: s.y + 4, fill: "var(--text)", fontSize: 12, fontWeight: (on || isSrc || isTgt) ? 700 : 500 }, s.title + (isSrc ? "（起点）" : (isTgt ? "（终点）" : "")))
            ));
          });
          var directEdges = [];
          if (cur) {
            manualOf(cur).forEach(function (ml) {
              var t = S.sparks.find(function (x) { return x.id === targetOf(ml); });
              if (t) directEdges.push({ dir: "指向", other: t, kind: "手动", rel: ml.rel || "手动关联", removable: true });
            });
            autoOf(cur).forEach(function (tid) {
              var t = S.sparks.find(function (x) { return x.id === tid; });
              if (t) directEdges.push({ dir: "指向", other: t, kind: "自动", rel: "自动关联", removable: false });
            });
            S.sparks.forEach(function (other) {
              if (!cur || other.id === cur.id) return;
              manualOf(other).forEach(function (ml) {
                if (targetOf(ml) === cur.id) directEdges.push({ dir: "来自", other: other, kind: "手动", rel: ml.rel || "手动关联", removable: false });
              });
            });
          }
          sideCard = cur ? h("div", { className: "si-paper" },
            h("h3", null, cur.title),
            h("div", { className: "si-row" }, (cur.triggers || []).map(function (t, i) { return pill(String(t), "gold"); })),
            h("p", { style: { fontSize: "13px" } }, cur.content),
            h("div", { className: "si-stack", style: { borderTop: "1px solid var(--line)", paddingTop: "10px" } },
              h("div", { className: "si-between" },
                h("strong", { style: { fontSize: "13px" } }, "关联卡片（" + directEdges.length + "）"),
                ui.lastLinkUndo && canLink ? btn("撤销上次连线", undoLastLink, "si-btn link sm", { id: "btnUndoLink" }) : null
              ),
              h("div", { className: "spark-edge-list" }, directEdges.length === 0 ? small("暂无直接关联") : directEdges.map(function (e, idx) {
                return h("div", { className: "si-between", style: { fontSize: "12px" }, key: "de" + idx },
                  h("span", null, small(e.dir + " "), h("strong", null, e.other.title), small(" · " + (e.kind === "手动" ? e.rel : "自动"))),
                  e.removable ? btn("解开连线", function () { removeDirectLink(cur.id, e.other.id); }, "si-btn link sm", { "data-unlink": cur.id + ":" + e.other.id, disabled: !canLink }) : null
                );
              }))
            ),
            h("div", { className: "si-stack", style: { borderTop: "1px solid var(--line)", paddingTop: "10px" } },
              h("strong", { style: { fontSize: "13px" } }, "手动连线 / 断连"),
              small("无需在长列表里翻找：点下方按钮后，直接在画布里点另一张卡（支持切到其他簇再点）。"),
              ui.linkPickMode ? btn("退出选卡连线模式", cancelPick, "si-btn", { id: "btnCancelLinkPick" }) : btn("以此卡为起点，去画布选第二张卡", startPick, "si-btn primary sm", { id: "btnStartLinkPick", disabled: !canLink, title: canLink ? "" : "当前访问只能查看图谱，不能修改连线" })
            )
          ) : h("div", { className: "si-paper" }, small("这个主题簇里还没有闪回卡片。"));
          headLeft = [btn("返回簇总览", function () { ui.graphActiveCluster = null; ui.graphZoom = 1; paint(); }, "si-btn", { key: "back", id: "btnGraphBack" }), small("全部 › " + activeCl.name, { key: "path" })];
        }
        var pickBar = null;
        if (ui.linkPickMode && ui.linkSourceId) {
          var src = S.sparks.find(function (x) { return x.id === ui.linkSourceId; });
          var tgt = ui.linkPickedTargetId ? S.sparks.find(function (x) { return x.id === ui.linkPickedTargetId; }) : null;
          if (src && !tgt) {
            pickBar = h("div", { className: "link-pick-bar" },
              h("span", null, "连线模式：起点卡「" + src.title + "」已选中 → 请在画布点击另一张卡（可点「返回簇总览」切到其他簇再选）"),
              btn("取消", cancelPick, "si-btn sm", { id: "btnCancelLinkPickTop" })
            );
          } else if (src && tgt) {
            var fwd = manualOf(src).find(function (l) { return targetOf(l) === tgt.id; });
            var bwd = !fwd ? manualOf(tgt).find(function (l) { return targetOf(l) === src.id; }) : null;
            var linked = !!(fwd || bwd);
            pickBar = h("div", { className: "link-pick-bar" },
              h("span", null, linked ? ["当前已手动连线：" + src.title + " ↔ " + tgt.title, pill("已连线", "good")] : ["已选起点「" + src.title + "」和终点「" + tgt.title + "」"]),
              linked ? btn("解开这条连线", function () { confirmUnlinkPair(src.id, tgt.id); }, "si-btn danger sm", { id: "btnConfirmUnlinkPair", disabled: !canAdmin() }) :
                h("input", { id: "inpLinkRel", type: "text", value: ui.linkRelDraft || "", placeholder: "关系说明（可选）", onChange: function (e) { ui.linkRelDraft = e && e.target ? e.target.value : ""; paint(); } }),
              h("span", { className: "si-space" }),
              btn("重选第二张", function () { ui.linkPickedTargetId = null; ui.linkRelDraft = ""; paint(); }, "si-btn sm", { id: "btnRepickTarget" }),
              btn("确认连线", function () { confirmLink(src.id, tgt.id); }, "si-btn primary sm", { id: "btnConfirmLinkPair", disabled: !canAdmin(), style: linked ? { display: "none" } : undefined }),
              btn("取消", cancelPick, "si-btn sm", { id: "btnCancelLinkPickTop" })
            );
          }
        }
        var graphSvg = h("svg", { viewBox: "0 0 680 400", style: { transform: "scale(" + ui.graphZoom + ")", transformOrigin: "center" } }, svgKids);
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" },
            h("div", { className: "si-row" }, headLeft || h("h2", null, "闪回图谱")),
            h("div", { className: "si-row" },
              btn("放大 +", function () { ui.graphZoom = Math.min(1.6, +(ui.graphZoom + 0.15).toFixed(2)); paint(); }, "si-btn sm", { id: "btnZoomIn" }),
              btn("缩小 -", function () { ui.graphZoom = Math.max(0.7, +(ui.graphZoom - 0.15).toFixed(2)); paint(); }, "si-btn sm", { id: "btnZoomOut" }),
              btn("复位", function () { ui.graphZoom = 1; paint(); }, "si-btn sm", { id: "btnZoomReset" })
            )
          ),
          pickBar,
          h("div", { className: "si-decks", style: { gridTemplateColumns: "minmax(0,1fr) 290px" } },
            h("div", { className: "si-stack" },
              h("div", { className: "si-paper graph-box" },
                h("div", { className: "si-between" }, h("h3", null, activeCl ? "簇内卡片 · " + activeCl.name : "活跃卡片"), small(activeCl ? "实线为手动连线，虚线为自动关联；先点卡片，再点「以此卡为起点」" : "第一层：全部主题簇（点圆簇进入第二层）")),
                graphSvg,
                h("div", { className: "si-between" }, small("── 实线：手动连线　╌╌ 虚线：自动关联"), small("缩放 " + Math.round(ui.graphZoom * 100) + "%"))
              )
            ),
            sideCard
          )
        );
      }
      function checkNext(e, current) {
        if (e && e.target && typeof e.target.checked === "boolean") return e.target.checked;
        if (e && e.target && e.target.value !== undefined) {
          var v = String(e.target.value);
          if (v === "true" || v === "on" || v === "1") return true;
          if (v === "false" || v === "off" || v === "0" || v === "") return false;
        }
        return !current;
      }

      function hlText(text, red, green) {
        var src = String(text || "");
        var r = String(red || ""), g = String(green || "");
        if ((!r && !g) || !src) return src;
        var marks = [];
        var i = 0, k = 0;
        for (k = 0; k < src.length; k++) marks.push(0);
        if (r) { i = 0; while ((i = src.indexOf(r, i)) >= 0) { for (k = i; k < i + r.length; k++) marks[k] = 1; i += r.length; } }
        if (g) { i = 0; while ((i = src.indexOf(g, i)) >= 0) { for (k = i; k < i + g.length; k++) { if (!marks[k]) marks[k] = 2; } i += g.length; } }
        var parts = [];
        var start = 0;
        while (start < src.length) {
          var m = marks[start];
          var end = start + 1;
          while (end < src.length && marks[end] === m) end++;
          var seg = src.slice(start, end);
          if (m === 1) parts.push(h("span", { key: "hlc" + start, className: "hl-conflict" }, seg));
          else if (m === 2) parts.push(h("span", { key: "hlg" + start, className: "hl-ok" }, seg));
          else parts.push(seg);
          start = end;
        }
        return parts;
      }

      function conflictPlanLabel(choice) {
        if (choice === "accept-proposed") return "改用另一端修改";
        if (choice === "reject-both") return "只还原冲突句";
        if (choice === "manual-merge") return "自己合并修改";
        return "保留目前内容";
      }
      function conflictChoiceText(c, choice) {
        if (choice === "accept-proposed") return String(c.proposed || "");
        if (choice === "reject-both") return String(c.rejectBothResult || c.current || "");
        if (choice === "manual-merge") return typeof c.manualDraft === "string" ? c.manualDraft : "";
        return String(c.current || "");
      }
      function conflictStatusPill(c) {
        if (c.status === "resolved") return pill("已处理：" + (c.resolutionLabel || "已保存"), "good");
        if (c.status === "deferred") return pill("先放着（等待稍后处理）", "gold");
        return pill("等待选择", "gold");
      }

      function renderConflictsPage() {
        if (hm.publicOnly || hm.revokedSession) {
          return h("div", { className: "si-paper" }, h("h2", null, "冲突处理"), h("p", null, "当前视角不可查看或处理冲突，请回到已授权的 DSH 端操作。"));
        }
        var live = unresolvedConflicts();
        var c = live.find(function (x) { return x.id === ui.selectedConflictId; }) || live[0] || null;
        if (!c) {
          return h("div", { className: "si-stack" },
            h("div", { className: "si-between" }, h("h2", null, "冲突处理"), pill("0 条待处理", "good")),
            h("div", { className: "si-paper" }, small("当前没有待处理的冲突，所有内容都已保持一致。"))
          );
        }
        if (ui.selectedConflictId !== c.id) ui.selectedConflictId = c.id;
        var choice = ui.conflictPreviewChoice || "keep-current";
        if (choice === "reject-both" && c.canRejectBoth === false) {
          choice = "keep-current";
          ui.conflictPreviewChoice = "keep-current";
        }
        var needsDsh = c.kind === "persona" && !hm.trustedAdmin;
        var canResolveThis = S.trustedAdmin === true && (c.kind === "persona" ? hm.trustedAdmin === true : true);
        var resolved = c.status === "resolved";
        var isManual = choice === "manual-merge" && canResolveThis && !resolved;
        var idx = live.findIndex(function (x) { return x.id === c.id; });
        var leftCol = null;
        var rightCol = null;
        var mergeCol = null;

        if (needsDsh) {
          leftCol = btn("请在 DSH 桌面端打开此面板", switchToDsh, "si-btn", { id: "btnOpenOnDshDesktop", title: "当前端只读；权限相关处理需要在 DSH 桌面端重新打开此面板" });
        }

        if (isManual) {
          var draftVal = typeof c.manualDraft === "string" ? c.manualDraft : "";
          mergeCol = h("div", { className: "diff-col diff-result editing-col" },
            h("div", { className: "diff-head" }, h("h4", null, "合并后预览（可编辑）"), small("会保存为你编辑后的内容")),
            h("textarea", { id: "txtInlineMerge", className: "diff-textarea", value: draftVal, onChange: function (e) { c.manualDraft = e && e.target ? e.target.value : ""; paint(); } }, draftVal),
            h("div", { className: "si-row" },
              btn("填入目前内容", function () { c.manualDraft = String(c.current || ""); paint(); toast("已把目前保存的内容填入编辑框"); }, "si-btn sm", { id: "btnFillFromCurrent" }),
              btn("追加另一端修改", function () { c.manualDraft = String(c.manualDraft || "") + "\n" + String(c.highlightProposed || c.proposed || ""); paint(); toast("已把另一端修改追加到末尾"); }, "si-btn sm", { id: "btnAppendProposed" })
            )
          );
        } else {
          var pv = choice === "keep-current" ? c.current : (choice === "accept-proposed" ? c.proposed : (choice === "reject-both" ? c.rejectBothResult : (typeof c.manualDraft === "string" && c.manualDraft ? c.manualDraft : c.proposed)));
          mergeCol = h("div", { className: "diff-col diff-result preview-col" },
            h("div", { className: "diff-head" }, h("h4", null, "合并后预览（只读）"), small("选「自己合并修改」后可在这里就地编辑")),
            h("div", { className: "diff-body" }, hlText(String(pv || ""), "", ""))
          );
        }

        var leftBody = hlText(String(c.current || ""), c.highlightCurrent || "", c.highlightUnrelated || "");
        var rightBody = hlText(String(c.proposed || ""), c.highlightProposed || "", "");

        var actions = h("div", { className: "si-stack", style: { borderTop: "1px solid var(--line)", paddingTop: "10px" } },
          h("div", { className: "si-row", style: { gap: "8px", flexWrap: "wrap" } },
            btn("保留目前内容", function () { if (!canResolveThis || resolved || needsDsh) return; ui.conflictPreviewChoice = "keep-current"; paint(); }, "si-btn" + (choice === "keep-current" ? " primary" : ""), { "data-choose-plan": "keep-current", disabled: !canResolveThis || resolved || needsDsh }),
            btn("改用另一端修改", function () { if (!canResolveThis || resolved || needsDsh) return; ui.conflictPreviewChoice = "accept-proposed"; paint(); }, "si-btn" + (choice === "accept-proposed" ? " primary" : ""), { "data-choose-plan": "accept-proposed", disabled: !canResolveThis || resolved || needsDsh }),
            btn("两边都不要（只还原冲突句）", function () { if (!canResolveThis || resolved || needsDsh || c.canRejectBoth === false) return; ui.conflictPreviewChoice = "reject-both"; paint(); }, "si-btn" + (choice === "reject-both" ? " primary" : ""), { "data-choose-plan": "reject-both", disabled: !canResolveThis || resolved || needsDsh || c.canRejectBoth === false, title: c.canRejectBoth === false ? "这条冲突缺少共同基准或段落结构已重排，请改用「保留目前内容」或「自己合并修改」" : undefined }),
            btn("自己合并修改", function () { if (!canResolveThis || resolved || needsDsh) return; ui.conflictPreviewChoice = "manual-merge"; paint(); }, "si-btn" + (choice === "manual-merge" ? " primary" : ""), { "data-choose-plan": "manual-merge", disabled: !canResolveThis || resolved || needsDsh })
          ),
          h("div", { className: "si-row" },
            btn("先放着", function () {
              if (!canResolveThis || resolved || needsDsh) return;
              deferConflict(c);
            }, "si-btn", { "data-resolve-defer": "1", disabled: !canResolveThis || resolved || needsDsh }),
            h("span", { className: "si-space" }),
            btn("确认保存", function () { if (canResolveThis && !resolved && !needsDsh) applyConflict(c, ui.conflictPreviewChoice || "keep-current"); }, "si-btn primary", { id: "btnApplyConflict", disabled: !canResolveThis || resolved || needsDsh })
          )
        );

        var queueItems = live.map(function (item, i) {
          return btn([
            h("div", { className: "si-between" }, h("strong", null, item.targetLabel || item.targetId), item.kind === "persona" ? pill("人设", "gold") : null),
            small(item.summary || ""),
            small(item.sourceA + " ↔ " + item.sourceB)
          ], function () { ui.selectedConflictId = item.id; ui.conflictPreviewChoice = "keep-current"; ui.staleBannerText = ""; paint(); }, "si-deck-btn" + (item.id === c.id ? " selected" : ""), { "data-pick-conflict": item.id, key: item.id });
        });

        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" },
            h("div", { className: "si-row" }, h("h2", null, "冲突处理"), pill(live.length + " 条待处理", live.length ? "gold" : "good")),
          ),
          ui.staleBannerText ? h("div", { className: "si-banner warn", role: "status" },
            h("span", null, ui.staleBannerText),
            btn("知道了", function () { ui.staleBannerText = ""; paint(); }, "si-btn sm", { id: "btnDismissStale" })
          ) : null,
          h("div", { className: "si-paper conflict-queue-top", style: { padding: "10px 12px" } },
            h("div", { className: "si-between" },
              h("h3", { style: { margin: 0 } }, "待处理清单"),
              small("第 " + (idx + 1) + " / " + live.length + " 条")
            ),
            h("div", { className: "si-row", style: { marginTop: "6px" } },
              h("select", { id: "selConflictTop", value: c.id, style: { flex: 1, minWidth: 0 }, onChange: function (e) { ui.selectedConflictId = e && e.target ? e.target.value : c.id; ui.conflictPreviewChoice = "keep-current"; ui.staleBannerText = ""; paint(); } },
                live.map(function (item, i) { return h("option", { key: item.id, value: item.id, selected: item.id === c.id }, (i + 1) + ". " + (item.targetLabel || item.targetId) + "（" + (item.status === "deferred" ? "先放着" : "待处理") + "）"); })
              ),
              btn("上一条", function () { if (idx > 0) { ui.selectedConflictId = live[idx - 1].id; ui.conflictPreviewChoice = "keep-current"; ui.staleBannerText = ""; paint(); } }, "si-btn sm", { id: "btnPrevConflict", disabled: idx <= 0 }),
              btn("下一条", function () { if (idx < live.length - 1) { ui.selectedConflictId = live[idx + 1].id; ui.conflictPreviewChoice = "keep-current"; ui.staleBannerText = ""; paint(); } }, "si-btn sm", { id: "btnNextConflict", disabled: idx >= live.length - 1 })
            )
          ),
          h("div", { className: "conflict-shell" },
            h("div", { className: "si-paper conflict-queue-side" },
              h("h3", null, "待处理清单"),
              h("div", { className: "si-stack", style: { gap: "6px" } }, queueItems)
            ),
            h("div", { className: "si-paper conflict-workspace" },
              h("div", { className: "si-between" }, h("h3", null, c.targetLabel || c.targetId), conflictStatusPill(c)),
              h("div", { className: "si-stack", style: { gap: "4px" } },
                small("原因：" + (c.summary || "")),
                h("div", { className: "si-row" }, pill("A：" + c.sourceA, "dim"), small("→"), pill("B：" + c.sourceB, "dim"), h("span", { className: "si-space" }), small("已选方案：" + conflictPlanLabel(choice)))
              ),
              needsDsh ? h("div", { className: "si-banner warn" },
                h("span", null, "人设卡冲突需要在 DSH 端确认处理，当前端已锁定按钮。"),
                leftCol
              ) : null,
              h("div", { className: "diff-grid" },
                h("div", { className: "diff-col" }, h("div", { className: "diff-head" }, h("h4", null, "目前保存的内容"), small("来自 " + c.sourceA)), h("div", { className: "diff-body" }, c.current ? leftBody : small("（目前保存的内容为空）"))),
                h("div", { className: "diff-col" }, h("div", { className: "diff-head" }, h("h4", null, "另一端发来的修改"), small("来自 " + c.sourceB)), h("div", { className: "diff-body" }, c.proposed ? rightBody : small("（另一端没有传来新内容）"))),
                mergeCol
              ),
              actions
            )
          )
        );
      }

      async function deferConflict(c) {
        if (!c || c.status === "resolved" || restricted() || S.trustedAdmin !== true || (c.kind === "persona" && hm.trustedAdmin !== true)) return;
        var cid = String(c.candidateId || c.id || "");
        var expectedRev = typeof c.currentRev === "string" && c.currentRev.length > 0 ? c.currentRev : null;
        var payload = { candidateId: cid, resolution: "defer", expectedRev: expectedRev, operationId: newOpId() };
        if (typeof S.scope === "string" && S.scope.length > 0) payload.scopeId = S.scope;
        var res = await callV07("resolveConflict", payload);
        if (!res.ok) {
          toast("暂存冲突失败：" + (res.unavailable ? "面板服务暂不可用，未保存更改" : v07Error(res.error)), "err");
          return;
        }
        if (res.ok && res.value && res.value.ok === false) {
          if (res.value.latestCandidate) {
            var updated = v07NormConflict(res.value.latestCandidate);
            Object.keys(updated).forEach(function (k) { c[k] = updated[k]; });
          }
          ui.staleBannerText = res.value.staleMessage || "内容在确认期间已有更新，请刷新后再确认。";
          paint();
          toast(ui.staleBannerText, "warn");
          return;
        }
        c.status = "deferred";
        paint();
        toast("已先放着这条冲突，稍后再处理即可", "warn");
      }

      async function applyConflict(c, choice) {
        if (!c || c.status === "resolved" || restricted() || S.trustedAdmin !== true || (c.kind === "persona" && hm.trustedAdmin !== true)) return;
        var text = choice === "manual-merge" ? String(c.manualDraft || "") : conflictChoiceText(c, choice);
        var label = conflictPlanLabel(choice);
        var cid = String(c.candidateId || c.id || "");
        var expectedRev = typeof c.currentRev === "string" && c.currentRev.length > 0 ? c.currentRev : null;
        var payload = {
          candidateId: cid,
          resolution: choice,
          expectedRev: expectedRev,
          operationId: newOpId()
        };
        if (choice === "manual-merge") payload.manualBody = text;
        if (typeof S.scope === "string" && S.scope.length > 0) payload.scopeId = S.scope;
        var res = await callV07("resolveConflict", payload);
        if (!res.ok) {
          toast("保存冲突处理失败：" + (res.unavailable ? "面板服务暂不可用，未保存更改" : v07Error(res.error)), "err");
          return;
        }
        if (res.ok && res.value && res.value.ok === false) {
          if (res.value.latestCandidate) {
            var updated = v07NormConflict(res.value.latestCandidate);
            Object.keys(updated).forEach(function (k) { c[k] = updated[k]; });
          }
          ui.staleBannerText = res.value.staleMessage || "内容在确认期间已有更新，请刷新后再确认。";
          paint();
          toast(ui.staleBannerText, "warn");
          return;
        }
        c.status = "resolved";
        c.resolutionLabel = label;
        if (choice === "accept-proposed") c.current = String(c.proposed || "");
        else if (choice === "manual-merge") c.current = text;
        else if (choice === "reject-both") c.current = String(c.rejectBothResult || c.current || "");
        if (c.kind === "persona" || c.kind === "core") {
          var ps = S.personas.find(function (x) { return x.id === c.targetId; });
          if (ps) {
            if (c.kind === "persona") ps.body = text;
            else ps.coreBody = text;
            var stillLocked = S.conflicts.some(function (x) { return x.id !== c.id && x.kind === "persona" && x.targetId === ps.id && x.status !== "resolved"; });
            if (!stillLocked) ps.frozen = false;
          }
        } else if (c.kind === "topic") {
          var tp = S.topics.find(function (x) { return x.id === c.targetId; });
          if (tp) tp.body = text;
        }
        S.history.unshift({ id: "local-cf-" + Date.now() + "-" + S.history.length, time: "刚刚", host: hm.badge, kind: "冲突处理", target: "冲突与授权 · " + (c.targetLabel || c.targetId), detail: "已按「" + label + "」保存", status: "已生效", canUndo: false, undone: false });
        S.ui.conflictPreviewChoice = "keep-current";
        S.ui.staleBannerText = "";
        paint();
        toast("已按「" + label + "」保存冲突处理结果");
      }

      async function toggleGrant(persona, idx) {
        var g = persona.grants && persona.grants[idx];
        if (!g || !canAdmin() || g.workspace === "全部公开") return;
        var next = g.status === "active" ? "revoked" : "active";
        var hostKey = v07HostKey(g.host);
        var payload = { action: "toggle-grant", personaId: String(persona.id), granted: next === "active" };
        if (hostKey) payload.hosts = [hostKey];
        if (typeof g.workspace === "string" && g.workspace.length > 0 && g.workspace !== "all" && g.workspace !== "全部公开" && g.workspace !== "全部工作区" && g.workspace !== "默认全部") {
          payload.workspaces = [g.workspace];
        }
        var res = await callV07("updateSharingAccess", payload);
        if (!res.ok) {
          toast("调整授权失败：" + (res.unavailable ? "面板服务暂不可用，未保存更改" : v07Error(res.error)), "err");
          return;
        }
        if (res.ok && res.value && res.value.overview && Array.isArray(res.value.overview.personas)) {
          v07AdoptSharing(S, res.value.overview);
        } else {
          g.status = next;
          if (hostKey === "antigravity") persona.sharedToAg = next === "active";
        }
        paint();
        toast(next === "revoked" ? "已停用「" + persona.name + "」在 " + g.workspace + " 的授权" : "已重新允许「" + persona.name + "」在 " + g.workspace + " 的授权");
      }

      async function saveWizard() {
        if (!canAdmin() || restricted()) return;
        var cards = S.personas.filter(function (x) { return x.id !== "global"; });
        var sharedIds = cards.filter(function (x) { return !!x.sharedToAg; }).map(function (x) { return String(x.id); });
        var unsharedIds = cards.filter(function (x) { return !x.sharedToAg; }).map(function (x) { return String(x.id); });
        var lastOverview = null;
        if (sharedIds.length > 0) {
          var resShare = await callV07("updateSharingAccess", { action: "onboarding-share", personaIds: sharedIds, hosts: ["dsh", "antigravity"] });
          if (!resShare.ok) {
            toast("保存共享选择失败：" + (resShare.unavailable ? "面板服务暂不可用，未保存更改" : v07Error(resShare.error)), "err");
            return;
          }
          if (resShare.ok && resShare.value && resShare.value.overview && Array.isArray(resShare.value.overview.personas)) lastOverview = resShare.value.overview;
        }
        for (var uiIdx = 0; uiIdx < unsharedIds.length; uiIdx++) {
          var resLimit = await callV07("updateSharingAccess", { action: "toggle-grant", personaId: unsharedIds[uiIdx], granted: false, hosts: ["antigravity"] });
          if (!resLimit.ok) {
            toast("保存共享选择失败：" + (resLimit.unavailable ? "面板服务暂不可用，未保存更改" : v07Error(resLimit.error)), "err");
            return;
          }
          if (resLimit.ok && resLimit.value && resLimit.value.overview && Array.isArray(resLimit.value.overview.personas)) lastOverview = resLimit.value.overview;
        }
        if (lastOverview) {
          v07AdoptSharing(S, lastOverview);
        } else {
          S.personas.forEach(function (x) {
            if (x.id !== "global" && Array.isArray(x.grants)) {
              x.grants.forEach(function (g) {
                if (String(g.host).toLowerCase().indexOf("antigravity") >= 0 && g.workspace !== "全部公开") g.status = x.sharedToAg ? "active" : "revoked";
              });
            }
          });
        }
        closeDialog();
        toast("已保存共享选择：勾选的人设卡会共享给 Antigravity 使用");
      }

      function renderSharingPage() {
        if (restricted()) return h("div", { className: "si-stack" }, h("h2", null, "共享与授权"), h("div", { className: "si-paper" }, small("当前仅可查看公开内容，不展示私人人设、工作区路径与授权清单。")));
        if (!S._sharingReady && !(p.v07Context && p.v07Context.hostMode)) return h("div", { className: "si-stack" }, h("h2", null, "共享与授权"), h("div", { className: "si-paper" }, small("当前宿主尚未提供跨端共享授权数据，请升级另一端的共享服务后再查看或调整。")));
        var rows = [];
        S.personas.forEach(function (persona) {
          (Array.isArray(persona.grants) ? persona.grants : []).forEach(function (g, gi) { rows.push({ persona: persona, grant: g, gi: gi }); });
        });
        var per = 10;
        var totalPages = Math.max(1, Math.ceil(rows.length / per));
        var pg = Math.min(Math.max(1, Number(ui.sharingPage) || 1), totalPages);
        var view = rows.slice((pg - 1) * per, pg * per);
        var admin = canAdmin();
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" },
            h("div", { className: "si-row" }, h("h2", null, "共享与授权"), small("按人设卡和文件夹控制哪一端能用")),
            btn("勾选可共享的人设卡", function () { if (admin) openDialog("wizard", {}); }, "si-btn primary", { id: "btnOpenWizardInline", disabled: !admin })
          ),
          h("div", { className: "si-paper" },
            h("div", { className: "si-between" }, h("h3", null, "各端与文件夹访问权限"), small("公开内容默认共享；私人文件夹可逐个停用或重新允许。")),
            !admin ? h("div", { className: "si-banner warn" }, "当前端只能查看授权情况，调整权限请回到 DSH 端操作。") : null,
            h("div", { className: "si-table-wrap" },
              h("table", { className: "si-table" },
                h("thead", null, h("tr", null, h("th", null, "人设卡"), h("th", null, "应用端"), h("th", null, "授权文件夹"), h("th", null, "状态"), h("th", null, "操作"))),
                h("tbody", null, view.length === 0 ? h("tr", null, h("td", { colSpan: 5 }, small("暂未设置端与文件夹授权"))) : view.map(function (r, i) {
                  var active = r.grant.status === "active";
                  return h("tr", { key: "gr" + (pg * per + i) },
                    h("td", null, h("strong", null, r.persona.name)),
                    h("td", null, pill(String(r.grant.host || "DSH"), "dim")),
                    h("td", null, r.grant.workspace === "全部公开" ? small("公开默认") : String(r.grant.workspace || "")),
                    h("td", null, pill(active ? "已允许" : "已停用", active ? "good" : "danger")),
                    h("td", null, r.grant.workspace === "全部公开" ? small("公开默认，不可单独停用") :
                      btn(active ? "停用授权" : "重新允许", function () { toggleGrant(r.persona, r.gi); }, active ? "si-btn danger sm" : "si-btn primary sm", { "data-toggle-grant": r.persona.id + ":" + r.gi, disabled: !admin, title: admin ? "" : "请在 DSH 端调整权限" }))
                  );
                }))
              )
            ),
            renderPager(rows.length, pg, per, "sharing")
          )
        );
      }      async function commitPlan(fields, content) {
        var useSig = fields.action !== "edit-topic" && S._reviewSignature;
        var request = fields.kind === "archive-topic" ? fields : Object.assign({ kind: "group-adjustment", expectedBinding: S._reviewBinding || S._directoryBinding || S.scope }, useSig ? { expectedSignature: S._reviewSignature } : {}, fields);
        var plan = await rpc("previewPlan", request);
        if (!plan || !plan.planId) throw new Error("整理方案预览失败");
        var payload = { operationId: newOpId(), planId: plan.planId, planDigest: plan.planDigest, confirmed: true };
        if (fields.action === "edit-topic") payload.content = content;
        var receipt = await rpc("executePlan", payload);
        try {
          var freshView = await rpc("getMemoryView", { includeDirectory: true, review: S._reviewMode || "all", archivedSparks: false });
          v07AdoptRealReview(S, freshView);
        } catch (refreshError) { /* 刷新签名失败不掩盖已成功提交 */ }
        return receipt;
      }
      async function recheckSuggestions() {
        if (restricted() || !canAdmin()) return;
        try {
          var view = await rpc("getMemoryView", { includeDirectory: true, review: S._reviewMode || "all", archivedSparks: true });
          v07AdoptRealReview(S, view);
          ui.curationRecheck = false;
          paint();
          toast("已重新检查最近记录");
        } catch (error) { toast("重新检查失败：" + v07Error(error), "err"); }
      }
      async function setSuggestionAct(sg, next) {
        if (restricted() || !canAdmin()) return;
        if (sg.status === "ignored" && next === "pending") {
          try { await rpc("onboardingMark", { expectedBinding: S._reviewBinding || S._directoryBinding || S.scope, review: S._reviewMode || "all", suggestionId: sg.id, decision: "restore" }); }
          catch (error) { toast("恢复建议失败：" + v07Error(error), "err"); return; }
        } else if (next === "ignored") {
          try { await rpc("onboardingMark", { expectedBinding: S._reviewBinding || S._directoryBinding || S.scope, review: S._reviewMode || "all", suggestionId: sg.id, decision: "ignore" }); }
          catch (error) { toast("忽略建议失败：" + v07Error(error), "err"); return; }
        }
        sg.status = next;
        paint();
        if (next === "later") toast("已把这条建议放到「稍后处理」");
        else if (next === "ignored") toast("已忽略这条整理建议");
        else toast("已放回待处理清单");
      }
      function suggestionFilterKey() {
        var f = ui.curationFilter || "全部";
        return f === "all" ? "全部" : f;
      }
      function matchSuggestion(s, filter) {
        if (filter === "全部") return s.status === "pending";
        if (filter === "稍后处理") return s.status === "later";
        if (filter === "已忽略") return s.status === "ignored";
        if (s.status !== "pending") return false;
        if (filter === "建议归组") return s.kind === "move";
        if (filter === "精简简介") return s.kind === "shorten";
        if (filter === "疑似重复") return s.category === "duplicate" || s.kind === "duplicate";
        if (filter === "长期未用") return s.category === "unused" || s.kind === "unused";
        return true;
      }
      function renderCurationPage() {
        var locked = hm.publicOnly || hm.revokedSession;
        if (locked) return h("div", { className: "si-stack" }, h("h2", null, "整理建议"), h("div", { className: "si-paper" }, small("当前仅可查看公开内容，不展示私人整理建议。")));
        var noWrite = locked || !canAdmin();
        var filter = suggestionFilterKey();
        var buckets = ["全部", "建议归组", "精简简介", "疑似重复", "长期未用", "稍后处理", "已忽略"];
        var list = S.suggestions.filter(function (s) { return matchSuggestion(s, filter); });
        function checkedCount(sg) { return (sg.items || []).filter(function (it) { return it.checked; }).length; }
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" },
            h("div", { className: "si-row" }, h("h2", null, "整理建议"), small("都是可以放心忽略的省心建议，确认前不会改动任何专题")),
            h("div", { className: "si-row" },
              h("label", { className: "si-row", style: { fontSize: "13px", gap: "5px" } },
                h("input", { id: "chkRecheckGroups", type: "checkbox", checked: !!ui.curationRecheck, disabled: noWrite, onClick: function (e) { if (noWrite) return; ui.curationRecheck = checkNext(e, !!ui.curationRecheck); paint(); }, onChange: function (e) { if (noWrite) return; ui.curationRecheck = checkNext(e, !!ui.curationRecheck); paint(); } }),
                h("span", null, "重新检查已有分组")
              ),
              btn("重新检查", function () { recheckSuggestions(); }, "si-btn", { id: "btnRecheckSuggestions", disabled: noWrite }),
              btn("手动整理专题", function () { go("topics"); }, "si-btn", { "data-goto": "topics", disabled: locked })
            )
          ),
          h("div", { className: "si-row", style: { gap: "6px", flexWrap: "wrap" } },
            buckets.map(function (b) { return btn(b, function () { ui.curationFilter = b; ui.curationRecheck = false; paint(); }, "si-seg-btn" + (filter === b ? " on" : ""), { "data-curation-filter": b, key: b }); })
          ),
          h("div", { className: "si-stack" }, list.length === 0 ? h("div", { className: "si-paper" }, small("这个分类下暂时没有整理建议。")) : list.map(function (sg) {
            var pending = sg.status === "pending";
            var chosen = checkedCount(sg);
            var rc = (sg.items || []).filter(function (it) { return it.checked; }).length;
            return h("div", { className: "si-paper si-stack", key: sg.id, style: { gap: "8px" } },
              h("div", { className: "si-between" },
                h("div", { className: "si-row" }, h("h3", { style: { margin: 0 } }, sg.title), pill(sg.kind === "shorten" ? "精简简介" : "建议归组", "gold")),
                small("每轮约减少 " + Number(sg.delta || 0) + " 字")
              ),
              small((sg.kind === "shorten" ? "要精简的专题简介" : "建议移入「" + sg.targetGroupName + "」") + (sg.groupDesc ? " · " + sg.groupDesc : ""), { style: { display: "block" } }),
              h("div", { className: "si-stack", style: { gap: "4px" } }, (sg.items || []).map(function (it, idx) {
                var ck = String(sg.id) + ":" + idx;
                return h("div", { className: "si-between", key: ck, style: { border: "1px solid var(--line)", borderRadius: "8px", padding: "6px 8px" } },
                  h("label", { className: "si-row", style: { flex: 1, minWidth: 0, gap: "8px" } },
                    sg.kind === "move" ? h("input", { type: "checkbox", checked: !!it.checked, "data-sg-chk": ck, disabled: noWrite || !pending, onClick: function (e) { if (noWrite || !pending) return; it.checked = checkNext(e, !!it.checked); paint(); }, onChange: function (e) { if (noWrite || !pending) return; it.checked = checkNext(e, !!it.checked); paint(); } }) : null,
                    h("div", { style: { minWidth: 0 } },
                      h("strong", null, it.title),
                      sg.kind === "shorten" && it.summary ? small("当前简介：" + it.summary, { style: { display: "block" } }) : null,
                      h("small", null, (it.group ? "分组：" + (S.topicGroups.find(function (g) { return g.id === it.group; }) || {}).name || it.group : "独立专题") + (it.reads !== undefined ? " · 读取 " + it.reads + " 次" : ""))
                    )
                  ),
                  btn("前往查看", function () { goTopic(it.key); }, "si-btn link sm", { "data-goto-topic": it.key })
                );
              })),
              h("div", { className: "si-row", style: { flexWrap: "wrap" } },
                sg.kind === "move" ? btn("确认移入「" + sg.targetGroupName + "」（已选 " + chosen + " 篇）", function () { if (!noWrite && pending && chosen > 0) openDialog("moveSuggestion", { sgId: sg.id }); }, "si-btn primary", { "data-sg-confirm-move": sg.id, disabled: noWrite || !pending || chosen === 0 }) : null,
                sg.kind === "shorten" ? btn("修改简介…", function () { if (!noWrite && pending) openDialog("editSummary", { sgId: sg.id }); }, "si-btn primary", { "data-sg-edit-summary": sg.id, disabled: noWrite || !pending }) : null,
                h("span", { className: "si-space" }),
                pending ? btn("稍后处理", function () { setSuggestionAct(sg, "later"); }, "si-btn", { "data-sg-act": "later:" + sg.id, disabled: noWrite }) : null,
                pending ? btn("忽略这条建议", function () { setSuggestionAct(sg, "ignored"); }, "si-btn", { "data-sg-act": "ignored:" + sg.id, disabled: noWrite }) : null,
                !pending ? btn("放回待处理", function () { setSuggestionAct(sg, "pending"); }, "si-btn", { "data-sg-act": "pending:" + sg.id, disabled: noWrite }) : null
              ),
              !pending ? small(sg.status === "applied" ? "已处理" : (sg.status === "ignored" ? "已忽略" : "稍后处理")) : null
            );
          }))
        );
      }

      async function restoreTopic(t) {
        if (!canAdmin() || hm.publicOnly || hm.revokedSession) return;
        var fields = { kind: "archive-topic", topicKey: t.id, archive: false };
        if (S._directoryBinding) fields.expectedBinding = S._directoryBinding;
        if (t._version !== undefined && t._version !== null) fields.expectedVersion = t._version;
        try { await commitPlan(fields, null); }
        catch (error) { toast("恢复专题失败：" + v07Error(error), "err"); return; }
        t.archived = false;
        ui.expandedArchivedTopicId = null;
        paint();
        toast("已把「" + t.title + "」恢复到活跃专题");
      }
      function renderArchivedPage() {
        var locked = hm.publicOnly || hm.revokedSession;
        var tab = ui.archivedTab === "sparks" && !locked ? "sparks" : "topics";
        var topics = visibleTopics(true);
        var sparks = locked ? [] : S.archivedSparks;
        var useSparks = tab === "sparks";
        var allList = useSparks ? sparks : topics;
        var per = 6;
        var totalPages = Math.max(1, Math.ceil(allList.length / per));
        var cur = useSparks ? (Number(ui.archivedSparkPage) || 1) : (Number(ui.archivedTopicPage) || 1);
        cur = Math.min(Math.max(1, cur), totalPages);
        var pagerKey = useSparks ? "archSpark" : "archTopic";
        var view = allList.slice((cur - 1) * per, cur * per);
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" }, h("h2", null, "已归档"), small("归档只是收起，不占日常常驻空间；需要时可以恢复到活跃。")),
          h("div", { className: "si-settings-seg" },
            btn("已归档专题（" + topics.length + "）", function () { ui.archivedTab = "topics"; ui.archivedTopicPage = 1; ui.expandedArchivedTopicId = null; ui.expandedArchivedSparkId = null; paint(); }, "si-seg-btn" + (!useSparks ? " on" : ""), { "data-archived-tab": "topics" }),
            btn("已归档闪回（" + sparks.length + "）", function () { if (locked) return; ui.archivedTab = "sparks"; ui.archivedSparkPage = 1; ui.expandedArchivedTopicId = null; ui.expandedArchivedSparkId = null; paint(); }, "si-seg-btn" + (useSparks ? " on" : ""), { "data-archived-tab": "sparks", disabled: locked })
          ),
          view.length === 0 ? h("div", { className: "si-paper" }, small(useSparks ? "还没有已归档的闪回卡片。" : "还没有已归档的专题。")) : h("div", { className: "si-stack" }, view.map(function (item) {
            var expanded = useSparks ? ui.expandedArchivedSparkId === item.id : ui.expandedArchivedTopicId === item.id;
            return h("div", { className: "acc-item", key: item.id },
              h("div", { className: "acc-head", "data-acc-topic": useSparks ? undefined : item.id, "data-acc-spark": useSparks ? item.id : undefined, onClick: function () {
                if (useSparks) {
                  ui.expandedArchivedSparkId = expanded ? null : item.id;
                  if (!expanded && !item.content) loadSparkDetail(item);
                } else {
                  ui.expandedArchivedTopicId = expanded ? null : item.id;
                  if (!expanded && !item.body) loadTopicDetail(item);
                }
                paint();
              } },
                h("span", { className: "acc-box" + (expanded ? " checked" : "") }, expanded ? h("svg", { width: 12, height: 12, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.6, "aria-hidden": "true" }, h("path", { d: "M5 12l4 4 10-10" })) : null),
                h("div", { style: { flex: 1, minWidth: 0 } },
                  h("strong", null, item.title),
                  small(useSparks ? (item.summary || "") : ((item.summary || "") + " · 原归属：" + groupNameOf(item.group) + " · 约 " + Number(item.chars || String(item.body || "").length) + " 字"), { style: { display: "block", marginTop: "2px" } })
                ),
                useSparks ? small("当前版本不支持恢复") : btn("恢复到活跃", function (e) { if (e && e.stopPropagation) e.stopPropagation(); restoreTopic(item); }, "si-btn sm", { "data-restore-topic": item.id, disabled: locked || !canAdmin() })
              ),
              expanded ? h("pre", { className: "acc-body" }, useSparks ? (item.content || "") : (item.body || "")) : null
            );
          })),
          renderPager(allList.length, cur, per, pagerKey)
        );
      }

      function historyTabLabel(k) {
        if (k === "persona") return "人设与核心";
        if (k === "topic") return "专题记忆";
        if (k === "spark") return "闪回卡片";
        if (k === "access") return "冲突与授权";
        return "全部";
      }
      function matchHistory(hItem, tab) {
        var kind = String(hItem.kind || ""), target = String(hItem.target || "");
        if (tab === "persona") return kind.indexOf("人设") >= 0 || target.indexOf("核心") >= 0 || kind.indexOf("核心") >= 0;
        if (tab === "topic") return kind.indexOf("专题") >= 0 || target.indexOf("专题") >= 0;
        if (tab === "spark") return kind.indexOf("闪回") >= 0 || target.indexOf("闪回") >= 0;
        if (tab === "access") return kind.indexOf("冲突") >= 0 || kind.indexOf("授权") >= 0 || target.indexOf("授权") >= 0;
        return true;
      }
      function historyTabKey() {
        var k = ui.historyTab || "all";
        return ["all", "persona", "topic", "spark", "access"].indexOf(k) >= 0 ? k : "all";
      }
      function renderHistoryPage() {
        var locked = hm.publicOnly || hm.revokedSession;
        if (locked) return h("div", { className: "si-stack" }, h("h2", null, "最近变更"), h("div", { className: "si-paper" }, small("当前仅可查看公开内容，不展示私人变更记录。")));
        var tab = historyTabKey();
        var tabs = ["all", "persona", "topic", "spark", "access"];
        var list = S.history.filter(function (item) { return matchHistory(item, tab); });
        var per = 8;
        var totalPages = Math.max(1, Math.ceil(list.length / per));
        var cur = Math.min(Math.max(1, Number(ui.historyPage) || 1), totalPages);
        var view = list.slice((cur - 1) * per, cur * per);
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" }, h("h2", null, "最近变更"), small("所有会影响记忆内容的保存与撤销记录，按时间倒序排列。")),
          h("div", { className: "si-settings-seg" }, tabs.map(function (k) {
            var cnt = S.history.filter(function (item) { return matchHistory(item, k); }).length;
            return btn(historyTabLabel(k) + "（" + cnt + "）", function () { ui.historyTab = k; ui.historyPage = 1; paint(); }, "si-seg-btn" + (tab === k ? " on" : ""), { "data-history-tab": k, key: k });
          })),
          h("div", { className: "si-paper" },
            h("div", { className: "si-table-wrap" },
              h("table", { className: "si-table" },
                h("thead", null, h("tr", null, ["时间", "来源", "类型", "对象", "变更说明", "状态", "操作"].map(function (t) { return h("th", { key: t }, t); }))),
                h("tbody", null, view.length === 0 ? h("tr", null, h("td", { colSpan: 7 }, small("暂无变更记录"))) : view.map(function (item) {
                  var statusText = item.undone ? "已撤销" : (item.host === "Antigravity 端" || item.kind.indexOf("授权") >= 0 ? (item.status || "已生效") : (item.status || "已生效"));
                  var danger = statusText.indexOf("停用") >= 0 || statusText.indexOf("拒绝") >= 0;
                  return h("tr", { key: item.id },
                    h("td", null, small(item.time || "")),
                    h("td", null, pill(item.host || "DSH 端", "dim")),
                    h("td", null, pill(item.kind || "变更", "gold")),
                    h("td", null, h("strong", null, item.target || "")),
                    h("td", null, small(item.detail || "")),
                    h("td", null, pill(statusText, item.undone ? "dim" : (danger ? "danger" : "good"))),
                    h("td", null, item.canUndo && !item.undone ? btn("撤销", function () { undoHistory(item, locked); }, "si-btn sm", { "data-undo": item.id, disabled: locked || !canAdmin() }) : "—")
                  );
                }))
              )
            ),
            renderPager(list.length, cur, per, "history")
          )
        );
      }

      function diagTabKey() {
        var k = ui.diagTab || "never";
        return ["never", "lowUse", "rounds"].indexOf(k) >= 0 ? k : "never";
      }
      async function addTriggerTerm(item) {
        if (!canAdmin() || hm.publicOnly || hm.revokedSession) return;
        var v = String(item.draft || "").trim();
        if (!v) { toast("请先输入一两个你平时会说的关键词", "warn"); return; }
        try {
          var raw = await executeTool("spark_read", { id: item.id });
          var unwrapped = v07Unwrap(raw) || {};
          var card = unwrapped.card || unwrapped;
          var triggers = Array.isArray(card.triggers) ? card.triggers.slice() : [];
          if (triggers.indexOf(v) < 0) triggers.push(v);
          await executeTool("spark_update", { id: item.id, patch: { triggers: triggers }, expectedRevision: card.revision });
        } catch (error) { toast("补充触发词失败：" + v07Error(error), "err"); return; }
        item.draft = "";
        item.tag = "已补充";
        item.reason = "已补充触发词：" + v;
        var sp = S.sparks.find(function (x) { return x.id === item.id; });
        if (sp && sp.triggers.indexOf(v) < 0) sp.triggers.push(v);
        paint();
        toast("已为「" + item.title + "」补充触发词：" + v);
      }
      async function undoHistory(item, locked) {
        if (locked || !canAdmin() || !item || item.undone || !item.canUndo) return;
        if (!item.runId) { toast("这条变更没有可撤销的自动整理记录", "warn"); return; }
        try { await rpc("undoAutoRun", { runId: item.runId }); }
        catch (error) { toast("撤销失败：" + v07Error(error), "err"); return; }
        item.undone = true;
        item.status = "已撤销";
        paint();
        toast("已撤销「" + (item.target || "") + "」的改动");
      }
      function plainTechText(value) {
        var txt = typeof value === "string" ? value : JSON.stringify(value || {}, null, 2);
        return txt.replace(/authGen/gi, "授权生成").replace(/handed_to_host/gi, "交给宿主").replace(/matched/gi, "命中").replace(/threshold/gi, "门槛").replace(/budget/gi, "名额").replace(/\brev\b/gi, "修订").replace(/\bstale\b/gi, "已过期");
      }
      function renderDiagPage() {
        if (hm.publicOnly || hm.revokedSession) return h("div", { className: "si-stack" }, h("h2", null, "召回诊断"), h("div", { className: "si-paper" }, small("当前仅可查看公开内容，不展示私人召回记录。")));
        var d = S.diag || {};
        var days = Number(d.days || 7);
        var total = Number(d.totalRounds || 0);
        var delivered = Number(d.deliveredRounds || 0);
        var fallback = Number(d.keywordFallbackRounds || 0);
        var unconfirmed = Number(d.unconfirmedRounds || 0);
        var never = Array.isArray(d.neverDelivered) ? d.neverDelivered : [];
        var low = Array.isArray(d.lowUse) ? d.lowUse : [];
        var rounds = Array.isArray(d.recentRounds) ? d.recentRounds : [];
        var tab = diagTabKey();
        var locked = hm.publicOnly || hm.revokedSession;
        var body = null;
        if (tab === "never") {
          var per = 5;
          var pages = Math.max(1, Math.ceil(never.length / per));
          var pg = Math.min(Math.max(1, Number(ui.diagNeverPage) || 1), pages);
          var rows = never.slice((pg - 1) * per, pg * per);
          body = h("div", { className: "si-stack" },
            h("div", { className: "si-paper" },
              h("h3", null, "从未触发过的闪回卡片（" + never.length + " 张）"),
              rows.length === 0 ? small("所有闪回卡片都至少触发过一次，状态很好。") : h("div", { className: "si-stack" }, rows.map(function (item, i) {
                var noTag = !item.tag || item.tag === "没有标签" || item.tag === "没有触发词" || item.tag === "尚未命中" || item.tag === "相似度低于门槛" || String(item.tag).indexOf("没识别") >= 0;
                return h("div", { key: item.id || ("nv" + i), style: { borderTop: i ? "1px solid var(--line)" : "none", paddingTop: i ? "10px" : 0 } },
                  h("div", { className: "si-between" },
                    h("div", { className: "si-row" }, h("strong", null, item.title), pill(item.tag || "没识别出来", noTag ? "gold" : "dim")),
                    small("")
                  ),
                  item.reason ? small(item.reason, { style: { display: "block", marginTop: "2px" } }) : null,
                  noTag ? h("div", { className: "si-row", style: { marginTop: "6px" } },
                    h("input", { type: "text", "data-trig-draft": item.id, value: item.draft || "", disabled: locked || !canAdmin(), placeholder: "例如：琥珀、猫猫、绘本…（一两个平时会说的词）", style: { flex: 1, minWidth: "200px" }, onChange: function (e) { if (locked || !canAdmin()) return; item.draft = e && e.target ? e.target.value : ""; paint(); } }),
                    btn("补充触发词", function () { addTriggerTerm(item); }, "si-btn primary sm", { "data-add-trig": item.id, disabled: locked || !canAdmin() })
                  ) : null
                );
              })),
              renderPager(never.length, pg, per, "diagNever")
            )
          );
        } else if (tab === "lowUse") {
          var perL = 5;
          var pagesL = Math.max(1, Math.ceil(low.length / perL));
          var pgL = Math.min(Math.max(1, Number(ui.diagLowPage) || 1), pagesL);
          var rowsL = low.slice((pgL - 1) * perL, pgL * perL);
          body = h("div", { className: "si-paper" },
            h("h3", null, "经常弹出但很少用到的卡片（" + low.length + " 张）"),
            rowsL.length === 0 ? small("暂无这类卡片。") : h("div", { className: "si-stack" }, rowsL.map(function (item, i) {
              return h("div", { key: item.id || ("lu" + i), className: "si-between", style: { borderTop: i ? "1px solid var(--line)" : "none", paddingTop: i ? "10px" : 0 } },
                h("div", { style: { flex: 1, minWidth: 0 } },
                  h("div", { className: "si-row" }, h("strong", null, item.title), pill("送出 " + Number(item.deliveries || 0) + " 次 · 未被采用", "gold")),
                  item.reason ? small(item.reason, { style: { display: "block", marginTop: "2px" } }) : null
                ),
                btn("去调整卡片", function () { go("sparks"); }, "si-btn sm", { "data-goto": "sparks" })
              );
            })),
            renderPager(low.length, pgL, perL, "diagLow")
          );
        } else {
          var perR = 8;
          var pagesR = Math.max(1, Math.ceil(rounds.length / perR));
          var pgR = Math.min(Math.max(1, Number(ui.diagRoundsPage) || 1), pagesR);
          var rowsR = rounds.slice((pgR - 1) * perR, pgR * perR);
          body = h("div", { className: "si-paper" },
            h("h3", null, "最近召回记录（" + rounds.length + " 条）"),
            rowsR.length === 0 ? small("最近还没有召回记录。") : h("div", { className: "si-stack" }, rowsR.map(function (item, i) {
              var cards = Array.isArray(item.cards) ? item.cards.map(function (c) { return typeof c === "object" ? (c.title || c.id || "") : String(c); }) : [];
              var ok = item.outcome === "已送达" || item.outcome === "delivered";
              return h("div", { key: "rd" + i, style: { borderTop: i ? "1px solid var(--line)" : "none", paddingTop: i ? "10px" : 0 } },
                h("div", { className: "si-between" },
                  h("div", { className: "si-row" }, h("strong", null, item.time || ""), pill(item.host || "DSH 端", "dim"), pill(ok ? "已送达" : (item.outcome || "未命中"), ok ? "good" : "gold")),
                  small("召回：" + (cards.length ? cards.join("、") : "（无卡片）"))
                ),
                item.note ? small(item.note, { style: { display: "block", marginTop: "2px" } }) : null,
                h("details", null, h("summary", null, "查看技术细节"), h("div", { className: "diff-body", style: { marginTop: "6px" } }, plainTechText(item.detail)))
              );
            })),
            renderPager(rounds.length, pgR, perR, "diagRounds")
          );
        }
        var semDiag = S.rawStatus && S.rawStatus.diagnostics && S.rawStatus.diagnostics.semantic && typeof S.rawStatus.diagnostics.semantic === "object"
          ? S.rawStatus.diagnostics.semantic
          : null;
        var semLabel = "正常共用中", semCls = "big good", semHint = "DSH 与 Antigravity 正共用 1 份模型内存";
        if (semDiag) {
          if (semDiag.provider === "none" || semDiag.enabled === false) {
            semLabel = "未启用";
            semCls = "big";
            semHint = "当前仅按关键词触发，可在设置 → 向量召回开启语义匹配";
          } else if (semDiag.ready === true) {
            semLabel = "正常共用中";
            semCls = "big good";
            semHint = "DSH 与 Antigravity 正共用 1 份模型内存";
          } else if (semDiag.modelInstalled === false) {
            semLabel = "未安装模型";
            semCls = "big goldtext";
            semHint = "请先到设置 → 向量召回下载本地语义模型";
          } else {
            semLabel = "待加载";
            semCls = "big goldtext";
            semHint = "模型已安装，触发语义召回或重建向量时自动加载";
          }
        }
        return h("div", { className: "si-stack" },
          h("div", { className: "si-between" }, h("h2", null, "召回诊断"), small("只用大白话看运行状态，技术细节默认收起。")),
          h("div", { className: "si-paper" },
            h("h3", null, "近 " + days + " 天运行体检"),
            h("div", { className: "health-grid" },
              h("div", { className: "health-tile" }, small("记忆召回成功率"), h("strong", { className: "big good" }, delivered + " / " + total + " 次"), small("有主动召回并送出卡片的轮次")),
              h("div", { className: "health-tile" }, small("快速兜底与待确认"), h("strong", { className: "big goldtext" }, fallback + " 次兜底"), small("另有 " + unconfirmed + " 次待确认")),
              h("div", { className: "health-tile" }, small("本地语义模型"), h("strong", { className: semCls }, semLabel), small(semHint))
            )
          ),
          h("div", { className: "si-settings-seg" },
            btn("从未触发卡片（" + never.length + "）", function () { ui.diagTab = "never"; ui.diagNeverPage = 1; paint(); }, "si-seg-btn" + (tab === "never" ? " on" : ""), { "data-diag-tab": "never" }),
            btn("高频低用卡片（" + low.length + "）", function () { ui.diagTab = "lowUse"; ui.diagLowPage = 1; paint(); }, "si-seg-btn" + (tab === "lowUse" ? " on" : ""), { "data-diag-tab": "lowUse" }),
            btn("最近召回记录（" + rounds.length + "）", function () { ui.diagTab = "rounds"; ui.diagRoundsPage = 1; paint(); }, "si-seg-btn" + (tab === "rounds" ? " on" : ""), { "data-diag-tab": "rounds" })
          ),
          body
        );
      }
      async function saveThresholdSetting() {
        if (!canAdmin() || restricted()) return;
        var s = S.settings;
        var val = Math.min(0.85, Math.max(0.40, Number(s.minSimilarity) || 0.60));
        val = Math.round(val * 100) / 100;
        try { await mutateConfig([{ op: "set", path: ["semantic", "minSimilarity"], value: val }]); }
        catch (error) { toast("召回门槛保存失败：" + v07Error(error), "err"); return; }
        s.minSimilarity = val;
        s.explicitThreshold = Math.abs(val - 0.60) > 0.0005;
        paint();
        toast("语义召回门槛已保存为 " + val.toFixed(2));
      }
      async function resetThresholdSetting() {
        if (!canAdmin() || restricted()) return;
        try { await mutateConfig([{ op: "set", path: ["semantic", "minSimilarity"], value: 0.60 }]); }
        catch (error) { toast("恢复默认门槛失败：" + v07Error(error), "err"); return; }
        S.settings.minSimilarity = 0.60;
        S.settings.explicitThreshold = false;
        paint();
        toast("已恢复默认门槛 0.60");
      }
      function thresholdPanel() {
        var s = S.settings;
        var ro = restricted() || !canAdmin();
        return h("div", { className: "si-paper", key: "v07-threshold", "data-role": "v07-recall-threshold" },
          h("h3", null, "语义匹配门槛"),
          small("只有相似度超过门槛的候选才会交给助手参考。默认 0.60，可在这里按自己的说话习惯微调。"),
          h("div", { className: "si-row", style: { marginTop: "8px" } },
            h("label", { style: { minWidth: "96px" } }, "匹配门槛"),
            h("input", { id: "rngThreshold", type: "range", min: 0.40, max: 0.80, step: 0.01, value: Number(s.minSimilarity), disabled: ro, "data-role": "v07-threshold-range", style: { flex: 1, maxWidth: "260px" }, onChange: function (e) {
              if (ro) return;
              var v = Number(e && e.target ? e.target.value : s.minSimilarity);
              s.minSimilarity = Math.round(v * 100) / 100;
              s.explicitThreshold = Math.abs(s.minSimilarity - 0.60) > 0.0005;
              paint();
            } }),
            h("strong", null, Number(s.minSimilarity).toFixed(2)),
            pill(s.explicitThreshold ? "自定义值（升级保留）" : "默认 0.60", s.explicitThreshold ? "gold" : "good")
          ),
          h("div", { className: "si-row", style: { marginTop: "8px" } },
            btn("保存门槛设置", saveThresholdSetting, "si-btn primary", { id: "btnSaveRecall", disabled: ro }),
            s.explicitThreshold ? btn("恢复默认 0.60", resetThresholdSetting, "si-btn", { id: "btnResetThreshold", disabled: ro }) : null,
            small("升级不会覆盖你手动调过的数值。")
          )
        );
      }
      function recallMemoryNotice() {
        var ss = readConfig();
        var live = ss && ss.value && ss.value.semantic && typeof ss.value.semantic === "object" ? ss.value.semantic : null;
        var st0 = S.rawStatus || {};
        var run = st0.diagnostics && typeof st0.diagnostics === "object" && st0.diagnostics.semantic ? st0.diagnostics.semantic : null;
        if (!live || !run) return null;
        var cp = live.provider === "none" ? "none" : (live.provider || "local");
        var rp = run.provider || (run.enabled === false ? "none" : "local");
        var cl = live.local || {};
        var changed = cp !== rp || (cp === "local" && (cl.model !== run.model || (run.dtype && cl.dtype !== run.dtype) || (run.dims && cl.dims !== run.dims)));
        if (changed) {
          return h("div", { className: "si-banner warn", "data-role": "v07-recall-model-notice", key: "v07-model-notice" },
            small("提示：切换为其他模型后，会额外启动一个本地推理服务并多占一点内存，原有向量索引也会自动重新生成。"));
        }
        return h("div", { className: "si-paper", "data-role": "v07-recall-model-notice", key: "v07-model-notice" }, small("当前与正在运行的共享模型一致，DSH 与 Antigravity 共用一份内存。"));
      }
      function renderSettingsPage() {
        var tabs = [["general", "常规"], ["budget", "预算"], ["auto", "自动整理"], ["temp", "温度"], ["spark", "闪回卡片"], ["recall", "向量召回"], ["danger", "数据与卸载"]];
        var tab = ui.settingsTab || "general";
        if (!tabs.some(function (x) { return x[0] === tab; })) tab = "general";
        var curLabel = (tabs.find(function (x) { return x[0] === tab; }) || tabs[0])[1];
        var st = S.rawStatus || {};
        var diag = st.diagnostics && typeof st.diagnostics === "object" ? st.diagnostics : {};
        var caps = st.capabilities && typeof st.capabilities === "object" ? st.capabilities : {};
        var scope = scopeObj();
        var nativeProps = {
          key: "v07-native-" + tab + "-" + (st.scope || ""),
          embedded: true,
          initial: tab,
          dsh: dsh,
          sessionId: sid,
          modern: true,
          continuous: true,
          readOnly: !canAdmin(),
          l2: caps.l2 !== false,
          toolSurface: diag.toolSurface || null,
          runtime: diag.semantic || null,
          refreshStatus: function () {}
        };
        if (!scope) {
          return h("div", { className: "si-stack" },
            h("div", { className: "si-between" }, h("h2", null, "设置"), small("沿用 0.6 原生设置")),
            h("div", { className: "si-settings-seg" }, tabs.map(function (pair) { return btn(pair[1], function () { ui.settingsTab = pair[0]; paint(); }, "si-seg-btn" + (tab === pair[0] ? " on" : ""), { "data-settings-tab": pair[0], key: pair[0] }); })),
            h("div", { className: "si-settings-head" }, curLabel),
            h("div", { className: "si-paper", id: "v07SettingsUnavailable" }, small("当前宿主没有提供设置命名空间，暂时无法读取或修改设置。面板的预算、温度、自动整理与数据清除都复用 0.6 原生设置组件。"))
          );
        }
        return h("div", { className: "si-stack", id: "v07SettingsNative" },
          h("div", { className: "si-between" }, h("h2", null, "设置"), small("沿用 0.6 原生设置与保存逻辑")),
          h("div", { className: "si-settings-seg" }, tabs.map(function (pair) {
            return btn(pair[1], function () { ui.settingsTab = pair[0]; paint(); }, "si-seg-btn" + (tab === pair[0] ? " on" : ""), { "data-settings-tab": pair[0], key: pair[0] });
          })),
          h("div", { className: "si-settings-head" }, curLabel),
          h(BudgetsTab, nativeProps),
          tab === "recall" ? recallMemoryNotice() : null,
          tab === "recall" ? thresholdPanel() : null
        );
      }      function openDefaultsDialog() {
        if (!canAdmin() || restricted()) return;
        var ws = currentWorkspaceObj();
        var hasWs = ws.path !== "all";
        var scopeTarget = hasWs ? "workspace" : "all";
        var choice = hasWs ? ws.defaultPersona : String(S.globalFallbackPersona || "global");
        openDialog("defaults", { scope: scopeTarget, choice: choice || (scopeTarget === "workspace" ? "" : S.globalFallbackPersona || "global"), hasWs: hasWs });
      }

      async function confirmSwitchPersona(dlg) {
        var target = getPersona(dlg.data.targetId);
        if (!hm.canSwitchSessionCard || !canAdmin()) { closeDialog(); toast("Antigravity 已有对话不支持中途换卡，请在 DSH 端操作", "warn"); return; }
        var sess = currentSessionObj();
        var snap = readConfig();
        if (!snap) { toast("设置暂时不可读，请稍后再试", "err"); return; }
        var cur = Array.isArray(snap.value.sessionPersonas) ? snap.value.sessionPersonas.slice() : [];
        var found = false;
        var next = cur.map(function (row) { if (row && row.sessionId === sess.id) { found = true; return { sessionId: sess.id, persona: target.id }; } return row; });
        if (!found) next.push({ sessionId: sess.id, persona: target.id });
        try { await mutateConfig([{ op: "set", path: ["sessionPersonas"], value: next }]); }
        catch (error) { toast("切换会话人设失败：" + v07Error(error), "err"); return; }
        sess.boundPersona = target.id;
        closeDialog();
        toast("已将该对话切换为「" + target.name + "」，下一轮对话生效");
      }

      async function saveDefaultsDialog(d, ws, scopeTarget) {
        if (!canAdmin() || restricted()) return;
        var choice = String(d.choice || "");
        var snap = readConfig();
        if (!snap) { toast("设置暂时不可读，请稍后再试", "err"); return; }
        try {
          if (scopeTarget === "all") {
            await mutateConfig([{ op: "set", path: ["defaultPersona"], value: choice || "global" }]);
          } else {
            var list = (Array.isArray(snap.value.workspacePersonas) ? snap.value.workspacePersonas : []).filter(function (row) { return row && row.workspace !== ws.path; });
            if (choice) list.push({ workspace: ws.path, persona: choice });
            await mutateConfig([{ op: "set", path: ["workspacePersonas"], value: list }]);
          }
        } catch (error) { toast("保存默认人设失败：" + v07Error(error), "err"); return; }
        var defaultHost = S.hostMode === "antigravity" ? "antigravity" : "dsh";
        var defPayload = scopeTarget === "all"
          ? { action: "set-default", host: defaultHost, personaId: choice || "global" }
          : { action: "set-default", host: defaultHost, personaId: choice ? choice : null, workspacePath: ws.path };
        var resDef = await callV07("updateSharingAccess", defPayload);
        if (!resDef.ok) {
          toast("本机默认已保存，但跨端授权同步失败：" + (resDef.unavailable ? "面板服务暂不可用" : v07Error(resDef.error)), "warn");
          return;
        }
        if (scopeTarget === "all") {
          S.globalFallbackPersona = choice || "global";
          closeDialog();
          toast("已保存所有工作区的后备默认卡：" + personaName(S.globalFallbackPersona));
        } else {
          ws.defaultPersona = choice || "";
          closeDialog();
          toast("已保存工作区「" + (ws.label || ws.path) + "」的默认人设");
        }
      }

      async function createPersonaFromDialog(d) {
        if (!canAdmin() || restricted()) return;
        var name = String(d.name || "").trim();
        if (!name) { toast("请填写人设卡名称", "warn"); return; }
        var body = String(d.body || "");
        var res;
        try { res = await executeTool("soul_update", { content: body, expectedRevision: null }, { createCard: name }); }
        catch (error) { toast("新建人设卡失败：" + v07Error(error), "err"); return; }
        var resVal = v07Unwrap(res) || {};
        var newRev = typeof resVal.revision === "string" ? resVal.revision : (resVal.card && resVal.card.revision !== undefined ? resVal.card.revision : null);
        var id = name;
        S.personas.push(v07NormalizePersona({ id: id, name: name, body: body, revision: newRev, coreRevision: null, _loaded: true, sharedToAg: false, grants: [] }));
        ui.previewPersona = id;
        S.previewPersona = id;
        ui.personaDraftId = null; ui.personaDraft = undefined;
        await refreshPersonaCardRefs();
        closeDialog();
        toast("已新建人设卡「" + name + "」");
      }

      function v07SlugKey(prefix, rawText, existingIds) {
        var ascii = String(rawText || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
        var base = ascii && /^[a-z0-9]/.test(ascii) ? ascii : (prefix + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
        var taken = {};
        (existingIds || []).forEach(function (item) { taken[String(item)] = true; });
        var candidate = base;
        var suffix = 2;
        while (taken[candidate]) {
          candidate = base + "-" + suffix;
          suffix += 1;
        }
        return candidate;
      }

      async function createGroupFromDialog(d) {
        if (!canAdmin() || restricted()) return;
        var name = String(d.name || "").trim();
        if (!name) { toast("请填写分组名称", "warn"); return; }
        var summary = String(d.summary || ("收纳与「" + name + "」相关的专题")).replace(/[\r\n]+/g, " ").trim();
        var existingKeys = S.topicGroups.map(function (g) { return g.id; }).concat(S.topics.map(function (t) { return t.id; }));
        var key = v07SlugKey("grp", name, existingKeys);
        var maxOrder = 0;
        S.topicGroups.forEach(function (g) {
          var ord = Number(g && g.order);
          if (Number.isFinite(ord) && ord > maxOrder) maxOrder = ord;
        });
        var order = maxOrder > 0 ? maxOrder + 10 : (S.topicGroups.length + 1) * 10;
        var res;
        try { res = await executeTool("group_manage", { action: "create", key: key, title: name, summary: summary, order: order }); }
        catch (error) { toast("新建分组失败：" + v07Error(error), "err"); return; }
        var resVal = v07Unwrap(res) || {};
        var id = String((resVal.group && resVal.group.key) || resVal.key || key);
        S.topicGroups.push({ id: id, name: name, summary: summary, order: order });
        closeDialog();
        toast("已新建分组「" + name + "」");
      }

      async function createTopicFromDialog(d) {
        if (!canAdmin() || restricted()) return;
        var title = String(d.title || "").trim();
        if (!title) { toast("请填写专题标题", "warn"); return; }
        var summary = String(d.summary || "").trim();
        var body = String(d.body || "");
        var id = "topic-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        var fields = { action: "edit-topic", topicKey: id, expectedVersion: null, title: title, summary: summary, content: body };
        var createReceipt;
        try { createReceipt = await commitPlan(fields, body); }
        catch (error) { toast("新建专题失败：" + v07Error(error), "err"); return; }
        var assignedGroup = null;
        if (d.group) {
          try {
            await commitPlan({ action: "move", topicKeys: [id], groupKey: d.group }, null);
            assignedGroup = d.group;
          } catch (moveErr) {
            toast("专题已创建，但移入分组失败：" + v07Error(moveErr), "warn");
          }
        }
        var createdVer = createReceipt && createReceipt.result && Array.isArray(createReceipt.result.changes) && createReceipt.result.changes[0]
          ? (createReceipt.result.changes[0].afterRevision ?? null) : null;
        var nt = v07NormalizeTopic({ id: id, title: title, summary: summary, body: body, group: assignedGroup, visibility: "private", updated: "刚刚" });
        nt._version = createdVer;
        nt._rawGroup = assignedGroup ? [assignedGroup] : [];
        nt._detailLoaded = true;
        S.topics.push(nt);
        ui.selectedGroup = "all"; ui.selectedTopicId = id; ui.topicExpanded = false;
        closeDialog();
        toast("已新建专题「" + title + "」");
      }

      async function saveEditedTopic(et, value) {
        if (!et || !canAdmin() || restricted() || et.visibility !== "private" && restricted()) return;
        if (!(p && p.v07Context) && (et._version === null || et._version === undefined)) {
          await loadTopicDetail(et);
        }
        var body = String(value === undefined ? et.body : value);
        var fields = { action: "edit-topic", topicKey: et.id, expectedVersion: et._version !== undefined ? et._version : null, title: et.title, summary: et.summary, content: body };
        var editReceipt;
        try { editReceipt = await commitPlan(fields, body); }
        catch (error) { toast("保存专题正文失败：" + v07Error(error), "err"); return; }
        et.body = body; et.updated = "刚刚";
        if (editReceipt && editReceipt.result && Array.isArray(editReceipt.result.changes) && editReceipt.result.changes[0] && editReceipt.result.changes[0].afterRevision) {
          et._version = editReceipt.result.changes[0].afterRevision;
        }
        closeDialog();
        toast("已保存专题「" + et.title + "」的正文");
      }

      async function saveOrganizeTopic(ot, gid) {
        if (!ot || !canAdmin() || restricted()) return;
        var fields = { action: gid ? "move" : "remove-all", topicKeys: [ot.id] };
        if (gid) fields.groupKey = gid;
        try { await commitPlan(fields, null); }
        catch (error) { toast("整理分组失败：" + v07Error(error), "err"); return; }
        ot.group = gid || null;
        closeDialog();
        toast("「" + ot.title + "」已调整为：" + groupNameOf(ot.group));
      }

      async function confirmArchiveTopic(at) {
        if (!at || !canAdmin() || restricted()) return;
        var fields = { kind: "archive-topic", topicKey: at.id, archive: true };
        if (S._directoryBinding) fields.expectedBinding = S._directoryBinding;
        if (at._version !== undefined && at._version !== null) fields.expectedVersion = at._version;
        try { await commitPlan(fields, null); }
        catch (error) { toast("归档专题失败：" + v07Error(error), "err"); return; }
        at.archived = true;
        closeDialog();
        toast("已归档「" + at.title + "」，随时可在「已归档」恢复");
      }

      async function confirmMoveSuggestion(sg, picked) {
        if (!sg || !canAdmin() || restricted()) return;
        var keys = picked.map(function (it) { return it.key; });
        if (!keys.length) return;
        var fields = { action: "move", topicKeys: keys, groupKey: sg.targetGroupId };
        try { await commitPlan(fields, null); }
        catch (error) { toast("移入分组失败：" + v07Error(error), "err"); return; }
        picked.forEach(function (it) { var tp = S.topics.find(function (x) { return x.id === it.key; }); if (tp) tp.group = sg.targetGroupId; });
        sg.status = "applied";
        closeDialog();
        toast("已将 " + picked.length + " 篇专题移入「" + (sg.targetGroupName || groupNameOf(sg.targetGroupId)) + "」");
      }

      async function saveSummaryEdit(sg2, topic, val) {
        if (!sg2 || !topic || !canAdmin() || restricted()) return;
        var fields = { action: "edit-topic", topicKey: topic.id, expectedVersion: topic._version !== undefined ? topic._version : null, title: topic.title, summary: val, content: topic.body || "" };
        try { await commitPlan(fields, topic.body || ""); }
        catch (error) { toast("保存简介失败：" + v07Error(error), "err"); return; }
        topic.summary = val;
        sg2.status = "applied";
        closeDialog();
        toast("已更新「" + topic.title + "」的简介");
      }

      function renderDialogBody(dlg) {
        var kind = dlg.kind, d = dlg.data || {};
        if (kind === "defaults") {
          var ws = currentWorkspaceObj();
          var scopeTarget = d.scope || (d.hasWs ? "workspace" : "all");
          var choice = typeof d.choice === "string" ? d.choice : "";
          var hasWs = !!d.hasWs;
          return {
            title: "设置默认人设",
            body: [
              h("label", { className: "si-stack", style: { gap: "5px" }, key: "scope" },
                small("使用范围"),
                h("select", { id: "dlgDefScope", value: scopeTarget, onChange: function (e) {
                  var v = e && e.target ? e.target.value : scopeTarget;
                  d.scope = v;
                  d.choice = v === "all" ? String(S.globalFallbackPersona || "global") : (ws.defaultPersona || "");
                  paint();
                } },
                  hasWs ? h("option", { value: "workspace", selected: scopeTarget === "workspace" }, "仅当前工作区（" + (ws.label || ws.path) + "）") : null,
                  h("option", { value: "all", selected: scopeTarget === "all" }, "所有工作区的后备默认卡")
                )
              ),
              h("label", { className: "si-stack", style: { gap: "5px" }, key: "choice" },
                small("默认人设"),
                h("select", { id: "dlgDefChoice", value: choice, onChange: function (e) { d.choice = e && e.target ? e.target.value : choice; paint(); } },
                  scopeTarget === "workspace" ? h("option", { value: "", selected: choice === "" }, "跟随全局后备默认（" + personaName(S.globalFallbackPersona || "global") + "）") : null,
                  S.personas.map(function (item) { return h("option", { key: item.id, value: item.id, selected: choice === item.id }, item.name); })
                )
              ),
              small("仅影响之后新建或跟随默认的对话，不会改动已有对话的绑定。"),
              h("div", { className: "si-row", key: "buttons" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("保存默认人设", function () { saveDefaultsDialog(d, ws, scopeTarget); }, "si-btn primary", { id: "dlgSaveDef" })
              )
            ]
          };
        }
        if (kind === "switchPersona") {
          var target = getPersona(d.targetId);
          var sess = currentSessionObj();
          return {
            title: "确认切换对话人设",
            body: [
              h("strong", { key: "sess" }, (sess.title || "当前对话") + "（" + (sess.id || "") + "）"),
              h("div", { className: "si-banner good", key: "arrow" }, h("span", null, personaName(sess.boundPersona || S.scope) + " → " + target.name)),
              h("p", { style: { fontSize: "13px" }, key: "note" }, "下一轮对话起将使用「" + target.name + "」的人设、核心记忆和闪回卡片。原有记忆完整保留。"),
              h("div", { className: "si-row", key: "buttons" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("确认切换为 " + target.name, function () { confirmSwitchPersona(dlg); }, "si-btn primary", { id: "dlgConfirmSwitch" })
              )
            ]
          };
        }
        if (kind === "newPersona") {
          return {
            title: "新建人设卡",
            body: [
              h("input", { id: "dlgPersonaName", type: "text", placeholder: "人设卡名称（如：琥珀）", value: d.name || "", onChange: function (e) { d.name = e && e.target ? e.target.value : ""; paint(); } }),
              h("textarea", { id: "dlgPersonaBody", rows: 6, placeholder: "人设正文（之后也可以继续修改）", value: d.body || "", onChange: function (e) { d.body = e && e.target ? e.target.value : ""; paint(); } }),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("创建人设卡", function () { createPersonaFromDialog(d); }, "si-btn primary", { id: "dlgSaveNewPersona" })
              )
            ]
          };
        }
        if (kind === "newGroup") {
          return {
            title: "新建分组",
            body: [
              h("input", { id: "dlgGroupName", type: "text", placeholder: "分组名称（如：项目与代码）", value: d.name || "", onChange: function (e) { d.name = e && e.target ? e.target.value : ""; paint(); } }),
              h("input", { id: "dlgGroupSummary", type: "text", placeholder: "分组简介（可选）", value: d.summary || "", onChange: function (e) { d.summary = e && e.target ? e.target.value : ""; paint(); } }),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn", { id: "dlgCancelNewGroup" }),
                btn("创建分组", function () { createGroupFromDialog(d); }, "si-btn primary", { id: "dlgSaveNewGroup" })
              )
            ]
          };
        }
        if (kind === "newTopic") {
          return {
            title: "新建专题",
            body: [
              h("input", { id: "dlgTopicTitle", type: "text", placeholder: "专题标题", value: d.title || "", onChange: function (e) { d.title = e && e.target ? e.target.value : ""; paint(); } }),
              h("input", { id: "dlgTopicSummary", type: "text", placeholder: "一句话简介（会进常驻目录）", value: d.summary || "", onChange: function (e) { d.summary = e && e.target ? e.target.value : ""; paint(); } }),
              h("select", { id: "dlgTopicGroupParent", value: d.group || "", onChange: function (e) { d.group = e && e.target ? e.target.value : ""; paint(); } },
                h("option", { value: "", selected: !d.group }, "未分组（独立专题）"),
                S.topicGroups.map(function (g) { return h("option", { key: g.id, value: g.id, selected: d.group === g.id }, g.name); })
              ),
              h("textarea", { id: "dlgTopicBody", rows: 6, placeholder: "专题正文", value: d.body || "", onChange: function (e) { d.body = e && e.target ? e.target.value : ""; paint(); } }),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("创建专题", function () { createTopicFromDialog(d); }, "si-btn primary", { id: "dlgSaveNewTopic" })
              )
            ]
          };
        }
        if (kind === "editTopic") {
          var et = S.topics.find(function (x) { return x.id === d.id; }) || null;
          if (et && typeof d.value !== "string") d.value = et.body || "";
          return {
            title: "编辑专题正文" + (et ? " · " + et.title : ""),
            body: [
              h("textarea", { id: "dlgEditTopicBody", rows: 10, value: typeof d.value === "string" ? d.value : "", onChange: function (e) { d.value = e && e.target ? e.target.value : ""; paint(); } }),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("保存正文", function () { saveEditedTopic(et, typeof d.value === "string" ? d.value : et && et.body); }, "si-btn primary", { id: "dlgSaveTopicBody" })
              )
            ]
          };
        }
        if (kind === "organizeTopic") {
          var ot = S.topics.find(function (x) { return x.id === d.topicId; }) || null;
          if (typeof d.group !== "string") d.group = ot && ot.group ? ot.group : "";
          return {
            title: "整理分组" + (ot ? " · " + ot.title : ""),
            body: [
              small("选择「未分组（独立）」时，本专题会直接出现在常驻目录；收纳进分组后，常驻目录只展示该分组摘要。"),
              h("select", { id: "dlgTopicGroup", value: d.group || "", onChange: function (e) { d.group = e && e.target ? e.target.value : ""; paint(); } },
                h("option", { value: "", selected: !d.group }, "未分组（独立专题）"),
                S.topicGroups.map(function (g) { return h("option", { key: g.id, value: g.id, selected: d.group === g.id }, g.name); })
              ),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("确认保存", function () { saveOrganizeTopic(ot, d.group || ""); }, "si-btn primary", { id: "dlgSaveTopicGroup" })
              )
            ]
          };
        }
        if (kind === "archiveTopic") {
          var at = S.topics.find(function (x) { return x.id === d.topicId; }) || null;
          return {
            title: "归档专题",
            body: [
              h("p", { style: { fontSize: "13px" } }, "确定要归档「", h("strong", null, at ? at.title : ""), "」吗？归档后不会再出现在常驻目录或分组里，完整正文会保留在「已归档」，随时可以恢复。"),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("确认归档", function () { confirmArchiveTopic(at); }, "si-btn primary", { id: "btnConfirmArchiveTopic" })
              )
            ]
          };
        }
        if (kind === "moveSuggestion") {
          var sg = S.suggestions.find(function (x) { return x.id === d.sgId; });
          var picked = sg ? sg.items.filter(function (it) { return it.checked; }) : [];
          var groupLabel = sg ? (sg.targetGroupName || groupNameOf(sg.targetGroupId)) : "";
          return {
            title: "确认移入分组「" + groupLabel + "」",
            body: [
              h("p", { style: { fontSize: "13px" } }, "以下 " + picked.length + " 篇独立专题将收纳进「" + groupLabel + "」，收纳后常驻目录仅保留分组摘要："),
              h("div", { className: "si-paper", style: { padding: "10px 12px" } }, picked.map(function (it) { return h("div", { key: it.key }, "• ", h("strong", null, it.title)); })),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("确认移入", function () { confirmMoveSuggestion(sg, picked); }, "si-btn primary", { id: "dlgDoMove" })
              )
            ]
          };
        }
        if (kind === "editSummary") {
          var sg2 = S.suggestions.find(function (x) { return x.id === d.sgId; });
          var topic = sg2 ? S.topics.find(function (x) { return x.id === sg2.targetTopicId; }) : null;
          if (!topic && sg2 && sg2.items.length) topic = S.topics.find(function (x) { return x.id === sg2.items[0].key; }) || null;
          if (typeof d.value !== "string") d.value = topic ? topic.summary || "" : "";
          return {
            title: "修改专题简介" + (topic ? " · " + topic.title : ""),
            body: [
              small("修改后立即更新专题简介，缩短常驻目录长度。"),
              h("textarea", { id: "dlgNewSummary", rows: 3, value: d.value, onChange: function (e) { d.value = e && e.target ? e.target.value : ""; paint(); } }),
              h("div", { className: "si-row" },
                h("span", { className: "si-space" }),
                btn("取消", closeDialog, "si-btn"),
                btn("保存简介", function () {
                  var val = String(d.value || "").trim();
                  if (!val) { toast("简介不能为空", "warn"); return; }
                  saveSummaryEdit(sg2, topic, val);
                }, "si-btn primary", { id: "dlgSaveSummary" })
              )
            ]
          };
        }
        if (kind === "wizard") {
          var cards = S.personas.filter(function (x) { return x.id !== "global"; });
          return {
            title: "首次接入 Antigravity · 选择允许共享的人设卡",
            body: [
              h("p", { style: { fontSize: "13px", color: "var(--dim)" } }, "只有勾选的人设卡才会共享给 Antigravity 使用；未勾选的人设卡仅限 DSH 使用。"),
              h("div", { className: "si-stack" }, cards.map(function (item) {
                return h("label", { className: "si-paper", key: item.id, style: { flexDirection: "row", alignItems: "center", cursor: "pointer", padding: "12px", display: "flex", gap: "10px" } },
                  h("input", { type: "checkbox", "data-wiz-card": item.id, checked: !!item.sharedToAg, onClick: function (e) { item.sharedToAg = checkNext(e, !!item.sharedToAg); paint(); }, onChange: function (e) { item.sharedToAg = checkNext(e, !!item.sharedToAg); paint(); } }),
                  h("span", { className: "si-initial" }, item.initial || String(item.name || "?").slice(0, 1)),
                  h("div", { style: { flex: 1, minWidth: 0 } },
                    h("strong", null, item.name),
                    h("div", null, small(String(item.body || "").split("\n")[0]))
                  ),
                  pill(item.sharedToAg ? "DSH + Antigravity 共享" : "仅限 DSH", item.sharedToAg ? "good" : "dim")
                );
              })),
              h("div", { className: "si-between" },
                small("之后随时可以在「共享与授权」里按文件夹停用或重新允许。"),
                btn("保存选择", saveWizard, "si-btn primary", { id: "btnSaveWizard" })
              )
            ]
          };
        }
        if (kind === "search") {
          var q = String(d.query || "").trim().toLowerCase();
          var results = [];
          if (q) {
            visiblePersonas().forEach(function (pp) { if ((pp.name + " " + pp.body + " " + pp.coreBody).toLowerCase().indexOf(q) >= 0) results.push("人设卡 · " + pp.name); });
            S.topics.filter(function (tt) { return !restricted() || tt.visibility === "public"; }).forEach(function (tt) { if ((tt.title + " " + tt.summary + " " + tt.body).toLowerCase().indexOf(q) >= 0) results.push((restricted() ? "公开专题 · " : "专题记忆 · ") + tt.title); });
            if (!restricted()) {
              S.sparks.forEach(function (ss) { if ((ss.title + " " + ss.content).toLowerCase().indexOf(q) >= 0) results.push("闪回卡片 · " + ss.title); });
              S.archivedSparks.forEach(function (ss) { if ((ss.title + " " + ss.content).toLowerCase().indexOf(q) >= 0) results.push("已归档闪回 · " + ss.title); });
              S.conflicts.forEach(function (cc) { if (cc.status !== "resolved" && ((cc.targetLabel || "") + " " + cc.summary).toLowerCase().indexOf(q) >= 0) results.push("待处理冲突 · " + cc.targetLabel); });
            }
          }
          return {
            title: "搜索记忆",
            body: [
              h("input", { id: "searchInput", type: "search", placeholder: restricted() ? "搜索可见的公开人设与公开专题..." : "输入关键词搜索专题、人设、闪回卡片或待处理冲突...", value: d.query || "", onChange: function (e) { d.query = e && e.target ? e.target.value : ""; paint(); } }),
              h("div", { id: "searchResults", className: "si-stack" }, !q ? small("输入关键词开始搜索") : (results.length ? results.map(function (label, i) { return h("div", { key: "sr" + i, className: "si-paper", style: { padding: "8px 10px", fontSize: "13px" } }, label); }) : small("没有找到匹配的记忆")))
            ]
          };
        }
        return { title: "提示", body: [small("操作不可用")] };
      }

      function renderDialog() {
        var dlg = dialogRef.current;
        if (!dlg) return null;
        var spec = renderDialogBody(dlg);
        var closable = dlg.kind !== "wizard";
        return h("div", { className: "si-overlay si-v07 si-theme-scope", "data-theme": ui.theme, "data-dialog": dlg.kind, onClick: function (e) { if (closable && e && e.target === e.currentTarget) closeDialog(); } },
          h("div", { className: "si-dialog si-theme-scope si-v07", "data-theme": ui.theme, role: "dialog", "aria-modal": "true" },
            h("div", { className: "si-between" }, h("h3", null, spec.title), closable ? btn("关闭", closeDialog, "si-btn sm") : null),
            h("div", { className: "si-stack" }, spec.body)
          )
        );
      }

      function renderPage() {
        if (ui.page === "persona") return renderPersonaPage();
        if (ui.page === "core") return renderCorePage();
        if (ui.page === "topics") return renderTopicsPage();
        if (ui.page === "sparks") return renderSparksPage();
        if (ui.page === "conflicts") return renderConflictsPage();
        if (ui.page === "sharing") return renderSharingPage();
        if (ui.page === "curation") return renderCurationPage();
        if (ui.page === "archived") return renderArchivedPage();
        if (ui.page === "history") return renderHistoryPage();
        if (ui.page === "diag") return renderDiagPage();
        if (ui.page === "settings") return renderSettingsPage();
        return renderOverview();
      }

      return h("div", { className: "si-root si-v07 si-theme-scope dshi_rootMain", "data-main": true, "data-theme": ui.theme === "dark" ? "dark" : "light" },
        h("div", { className: "si-frame" },
          renderHeader(),
          h("div", { className: "si-layout" + (ui.compactNav ? " compact" : "") },
            renderNav(),
            h("main", null,
              renderScopeBar(),
              S.degraded ? h("div", { className: "si-banner warn", id: "v07DegradedBanner", style: { margin: "8px 0" } }, h("span", null, "新版面板的部分功能暂时无法连接，当前仅展示可用内容；请稍后重试或升级另一端后再操作。")) : null,
              hm.notice ? h("div", { className: "si-banner " + (hm.revokedSession ? "danger" : "warn"), id: "v07HostNotice", style: { marginBottom: "14px" } },
                h("span", null, hm.notice),
                hm.id !== "dsh" ? small("请在 DSH 桌面端打开此面板处理权限相关操作。") : null
              ) : null,
              h("div", { id: "pageBody" }, ui.loaded ? renderPage() : h("div", { className: "si-paper" }, small("正在读取面板数据…")))
            )
          )
        ),
        toastRef.current.length ? h("div", { className: "si-toasts" }, toastRef.current.map(function (t, i) {
          return h("div", { key: "ts" + i, className: "si-toast toast " + (t.tone || "ok"), role: "status" }, t.text);
        })) : null,
        renderDialog()
      );
    }


    function Library(p) {
      return p && p.legacy06 === true ? h(Library06, p) : h(V07Panel, p);
    }

    function Library06(p) {      const [dark, setDark] = useState(
        () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches,
      );
      const [open, setOpen] = useState(false),
        [compact, setCompact] = useState(false);
      const [data, setData] = useState(null),
        [err, setErr] = useState(null),
        [reload, setReload] = useState(0);
      const [query, setQuery] = useState("");
      const ws = p.workspaceId;
      const targetSession = ws && p.sessions.find(s => p.workspaceOfSession[s.sessionId] === ws);
      const empty = !!ws && p.haveSessions && !targetSession;
      const switching = targetSession && p.workspaceOfSession[p.sessionId] !== ws;
      useEffect(() => {
        if (switching && !p.busy && !dirty.current) p.pickWorkspace(ws, targetSession.sessionId);
      }, [ws, targetSession?.sessionId, switching, p.busy]);
      const root = useRef(null),
        dirty = useRef(false),
        search = useRef(null);
      const id = JSON.stringify([p.workspaceId, p.sessionId, p.scope, p.status.diagnostics.generation]);
      const current = useRef(id),
        readNo = useRef(0);
      current.current = id;
      useEffect(() => {
        setQuery("");
      }, [id]);
      const tab = p.activeTab,
        ready = !p.busy && !empty && !switching;
      const reviewing = tab === "candidates" && !!p.status.diagnostics.suggestionsVersion;
      const directory = data?.id === id && (!reviewing || data.directory?.review) ? data.directory : null;
      const readDirectory = (mode, semanticGroups = false) => {
        const overview = tab === "overview" && p.status.diagnostics.suggestionsVersion;
        return call("getMemoryView", {
          includeDirectory: true,
          ...(reviewing || overview ? { review: mode || "normal" } : {}),
          ...(reviewing && semanticGroups ? { semanticGroups: true } : {}),
        });
      };
      const call = (method, args) => p.dsh.call(method, p.sessionId, args);
      const confirmLeave = () => !dirty.current || window.confirm("有尚未保存的修改。放弃这些修改吗？");
      const cards = p.status.diagnostics.cards;
      const [picked, setPicked] = useState(null),
        [memory, setMemory] = useState(null);
      const [flash, setFlash] = useState(""),
        [finding, setFinding] = useState(false);
      const [term, setTerm] = useState(""),
        [result, setResult] = useState(null);
      const [settings, setSettings] = useState("general");
      const locations = useRef(new Map());
      const [changed, setChanged] = useState(false);
      const shown =
        cards?.find(c => picked?.id === id && c.name === picked.name) || cards?.find(c => c.name === p.scope);
      const preview = shown && shown.name !== p.scope;
      const cardId = id + (shown?.ref || "");
      const now = useRef(cardId);
      now.current = cardId;
      const editor = memory?.id === cardId ? memory.view : null;
      const pick = name => {
        if (!confirmLeave()) return;
        dirty.current = false;
        setPicked({ id, name });
        setFlash("");
        setResult(null);
      };
      const afterWrite = async (message, name) => {
        if (now.current !== cardId) return;
        try {
          const fresh = await call("getStatus", {});
          if (now.current !== cardId) return;
          setFlash(message);
          setPicked(name ? { id, name } : null);
          setMemory(null);
          setReload(n => n + 1);
          p.refreshStatus(fresh);
        } catch (e) {
          if (now.current === cardId) setErr("已保存，刷新失败，请重新读取。");
        }
      };
      useEffect(() => {
        setResult(null);
        setFinding(false);
        setTerm("");
        setPicked(null);
        setFlash("");
        setErr(null);
        locations.current.clear();
        dirty.current = false;
      }, [id]);
      useEffect(() => {
        if (!ready || !shown || !(["soul", "core"].includes(tab) || (preview && tab === "overview"))) return;
        let live = true;
        setMemory(null);
        setErr(null);
        call("getMemoryView", { cardRef: shown.ref })
          .then(view => {
            if (view.scope !== shown.name) throw Error("人设已变化，请刷新。");
            if (live) setMemory({ id: cardId, view });
          })
          .catch(e => {
            if (live) setErr(e.message);
          });
        return () => {
          live = false;
        };
      }, [cardId, ready, tab, reload]);
      const editPage = shown && ["soul", "core"].includes(tab);
      const field =
        editPage &&
        h(Editor06, {
          key: cardId + tab + (result?.seq || ""),
          layer: tab === "core" ? "l1" : "l0",
          view: editor,
          shown,
          dirty,
          setChanged,
          refresh: () => setReload(n => n + 1),
          readOnly: p.readOnly,
          call,
          afterWrite,
        });
      const selectedPage =
        tab === "soul"
          ? h(Cards06, { key: id, p, cards, shown, pick, editor, disabled: changed, afterWrite }, field)
          : field;
      const visit = r => {
        if (!confirmLeave()) return;
        dirty.current = false;
        setFlash("");
        setFinding(false);
        setQuery("");
        setPicked(null);
        setResult({ ...r, seq: (result?.seq || 0) + 1 });
        p.setTab(
          r.archived ? "archive" : r.type === "topic" ? "topics" : r.type === "spark" ? "flashbacks" : r.type,
        );
      };
      const find = () => {
        if (ready && !root.current?.querySelector("dialog[open]")) setFinding(true);
      };
      const activeGraph = shown && tab === "flashbacks";
      const cardApi = !shown
        ? p.dsh
        : {
            call(method, sid, args) {
              if (preview && method !== "getGraph" && !(method === "executeTool" && args.name === "spark_read"))
                return Promise.reject(Error("预览模式下请先切换到这张卡。"));
              return p.dsh.call(
                method,
                sid,
                method === "getGraph" || method === "executeTool" ? { ...args, cardRef: shown.ref } : args,
              );
            },
          };
      const present =
        preview && editor
          ? {
              ...p.status,
              scope: shown.name,
              occupancy: {
                l0Chars: editor.l0.chars,
                l1Chars: editor.l1.chars,
                l0Budget: editor.l0.budget,
                l1HardCap: editor.l1.hardCap,
              },
            }
          : p.status;

      const go = (tabId, section) => {
        if (tabId === tab) {
          setOpen(false);
          return;
        }
        if (!confirmLeave()) return;
        dirty.current = false;
        setOpen(false);
        if (tabId === "budgets") setSettings(section || "general");
        setResult(null);
        setFlash("");
        p.setTab(tabId);
      };
      useEffect(() => {
        if (!ready || (!reviewing && !["overview", "topics", "archive", "timeline"].includes(tab))) return;
        let alive = true;
        const request = ++readNo.current;
        setErr(null);
        readDirectory()
          .then(view => {
            if (request !== readNo.current) return;
            if (alive && view.scope === p.scope) setData({ id, directory: view.directory });
            else if (alive) setErr("人设已切换，请刷新");
          })
          .catch(e => {
            if (alive && request === readNo.current) setErr(e.message || "读取目录失败");
          });
        return () => {
          alive = false;
          readNo.current++;
        };
      }, [id, reload, ready, tab, reviewing]);
      useEffect(() => {
        const leave = e => {
          if (dirty.current) {
            e.preventDefault();
            e.returnValue = "";
          }
        };
        window.addEventListener?.("beforeunload", leave);
        return () => window.removeEventListener?.("beforeunload", leave);
      }, []);
      const refresh = async (mode, semanticGroups = directory?.review?.semanticGroups) => {
        const request = ++readNo.current;
        const view = await readDirectory(mode || (directory?.review?.recheck ? "all" : "normal"), semanticGroups);
        if (request !== readNo.current || current.current !== id || view.scope !== p.scope)
          throw Error("当前会话已变化");
        setData({ id, directory: view.directory });
        setErr(null);
        call("getStatus", {})
          .then(s => {
            if (current.current === id) p.refreshStatus(s);
          })
          .catch(() => {});
        return view.directory;
      };
      const initialSpace = useRef(false);
      useEffect(() => {
        if (!initialSpace.current && p.workspaceOptions.length && !p.busy) {
          initialSpace.current = true;
          const initial = p.workspaceOfSession[p.sessionId];
          if (!ws && initial && !dirty.current) p.pickWorkspace(initial, p.sessionId);
        }
      }, [p.workspaceOptions.length, p.sessionId, p.busy]);
      const choose = e => {
        if (!confirmLeave()) return;
        const key = e.target.value;
        initialSpace.current = true;
        dirty.current = false;
        setFlash("");
        setQuery("");
        p.pickWorkspace(key);
      };
      const switchWorkspace = el06(
        "scope",
        icon06("M2 6h8l2 2h10v12H2z"),
        "工作区",
        h(
          "select",
          { value: ws, onChange: choose, "aria-label": "工作区" },
          option06("", "全部工作区"),
          p.workspaceOptions.map(s => option06(s.workspaceId, s.title)),
        ),
        el06("space"),
        ["core", "flashbacks", "delivery", "archive", "timeline", "topics"].includes(tab) &&
          h(
            "small",
            null,
            preview && ["core", "flashbacks"].includes(tab)
              ? "预览人设 · " + shown.name
              : "当前人设 · " + p.scope,
          ),
        preview &&
          ["overview", "core", "flashbacks", "soul"].includes(tab) &&
          btn06("返回 " + p.scope, () => pick(p.scope), "link"),
      );
      const o =
        preview && ["overview", "soul", "core", "flashbacks"].includes(tab)
          ? editor
            ? present.occupancy
            : null
          : p.status.occupancy;

      const title = sections06.find(r => r[0] === tab)?.[1];
      const folderPages = reviewing || ["topics", "archive", "timeline"].includes(tab);
      return h(
        "div",
        {
          className: "dshi_root si-root" + (p.workbench ? " dshi_rootMain" : ""),
          "data-main": p.workbench ? "true" : undefined,
          ref: root,
          "data-theme": dark ? "dark" : "light",
          onKeyDown: e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.defaultPrevented) {
              if (!dirty.current && !root.current?.querySelector("dialog[open]")) {
                e.preventDefault();
                if (shown) find();
                else {
                  go("topics");
                  setTimeout(() => search.current?.focus(), 60);
                }
              }
            }
            if (e.key === "Escape") setOpen(false);
          },
        },
        el06(
          "frame",
          el06(
            "head",
            btn06(icon06("M3 5h18M3 12h18M3 19h18"), () => setOpen(!open), "mobile", {
              title: "导航",
              "aria-label": "导航",
            }),
            btn06(
              h(
                fragment,
                null,
                h("span", {
                  className: "si-seal",
                  style: {
                    "--si-logo":
                      "url(" + SHIORI_ICON_URL + ")",
                  },
                }),
                "Shiori",
              ),
              () => go("overview"),
              "brand",
            ),
            el06("space"),
            shown &&
              btn06(
                h(
                  fragment,
                  null,
                  icon06("M17 17l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0"),
                  "搜索记忆",
                  h("small", null, "Ctrl K"),
                ),
                find,
                "find",
                { disabled: !ready },
              ),
            btn06(
              icon06(
                dark
                  ? "M12 6a6 6 0 1 0 .1 0M12 1v2m0 18v2M1 12h2m18 0h2"
                  : "M20 15A9 9 0 1 1 9 3a9 9 0 0 0 11 12Z",
              ),
              () => setDark(!dark),
              "icon",
              { title: "切换明暗主题", "aria-label": "切换明暗主题" },
            ),
          ),
          h(
            "div",
            { className: "si-layout" + (compact ? " compact" : "") + (open ? " opened" : "") },
            h(
              "nav",
              { "aria-label": "记忆面板" },
              sections06.map(([key, label, path, heading]) =>
                h(
                  fragment,
                  { key },
                  heading && h("small", null, heading),
                  btn06(
                    h(fragment, null, icon06(path), h("span", null, label)),
                    () => go(key),
                    tab === key ? "active" : "",
                    { title: label, "aria-label": label, "aria-current": tab === key ? "page" : undefined },
                  ),
                ),
              ),
              el06("space"),
              o &&
                el06(
                  "usage",
                  el06("line", "核心占用", el06("space"), ((o.l1Chars / o.l1HardCap) * 100).toFixed(1) + "%"),
                  el06(
                    "meter",
                    h("i", { style: { width: Math.min(100, (o.l1Chars / o.l1HardCap) * 100) + "%" } }),
                  ),
                  fmt06(o.l1Chars) + " / " + fmt06(o.l1HardCap) + " 字符",
                ),
              btn06(icon06("M3 4h18v16H3z M9 4v16"), () => setCompact(!compact), "fold", {
                title: compact ? "展开导航" : "折叠导航",
                "aria-label": "切换导航宽度",
              }),
            ),
            h(
              "main",
              null,
              switchWorkspace,
              ready &&
                finding &&
                h(Find06, {
                  key: id,
                  call,
                  scope: p.scope,
                  term,
                  change: setTerm,
                  visit,
                  close: () => setFinding(false),
                }),
              ready && result && btn06("← 返回搜索结果", find, "link"),
              flash && h("p", { role: "status", className: "si-good" }, flash),
              p.readOnly && el06("warn", readonlyBannerText(p.readonlyInfo)),
              err &&
                el06(
                  "warn",
                  err,
                  btn06("刷新", async () => {
                    try {
                      const next = await call("getStatus", {});
                      if (current.current === id) {
                        p.refreshStatus(next);
                        setReload(n => n + 1);
                      }
                    } catch (e) {
                      if (current.current === id) setErr(e.message);
                    }
                  }),
                ),
              !ready
                ? el06("paper", empty ? "工作区还没有对话，请先在 DSH 新建对话。" : "正在切换会话…")
                : tab === "overview"
                  ? preview && !editor
                    ? "正在读取预览…"
                    : h(Home06, {
                        key: cardId,
                        go,
                        preview,
                        status: present,
                        library: directory,
                        dsh: cardApi,
                        sessionId: p.sessionId,
                      })
                  : h(
                      fragment,
                      null,
                      editPage && selectedPage,
                      activeGraph &&
                        el06(
                          "stack",
                          el06(
                            "line",
                            h("h2", null, "闪回图谱"),
                            h("small", null, preview ? "预览只读" : "实线为手动关联，虚线为自动关联"),
                          ),
                          h(GraphTab, {
                            key: cardId + (result?.seq || ""),
                            modern: true,
                            dsh: cardApi,
                            sessionId: p.sessionId,
                            onSessionUnavailable: p.onSessionUnavailable,
                            readOnly: p.readOnly || preview,
                            focusTarget: result?.type === "spark" ? result : preview ? null : p.focus,
                          }),
                          !preview &&
                            h(FlashbacksTab, {
                              modern: true,
                              key: id,
                              dsh: cardApi,
                              sessionId: p.sessionId,
                              onSessionUnavailable: p.onSessionUnavailable,
                              readOnly: p.readOnly,
                            }),
                        ),
                      shown &&
                        tab === "archive" &&
                        h(Archived06, { key: id, call, scope: p.scope, focus: result }),
                      !shown &&
                        tab === "soul" &&
                        el06(
                          "persona",
                          h("h2", null, "人设卡"),
                          el06("paper", h("h3", null, ws ? "工作区默认人设" : "默认人设"), p.defaultControl),
                          el06(
                            "paper",
                            h("h3", null, "对话人设"),
                            el06("session", p.sessionControl, p.cardControl),
                            p.cardForm,
                            h("small", null, "仅在确认切换后改变对话。下一轮生效，会重新构建上下文。"),
                          ),
                        ),
                      folderPages &&
                        (directory
                          ? h(Directory06, {
                              key: id + tab + (result?.seq || ""),
                              tab,
                              directory,
                              refresh,
                              call,
                              dirty,
                              search,
                              query,
                              setQuery,
                              sessions: p.sessions,
                              locations,
                              focus: result || p.focus,
                              readOnly: p.readOnly,
                              go,
                              organize: p.status.capabilities.organize,
                            })
                          : !err && "正在读取专题…"),
                      !reviewing &&
                        tab === "candidates" &&
                        el06(
                          "line",
                          h("h2", null, "整理建议"),
                          el06("space"),
                          btn06("手动整理分组", () => go("topics")),
                        ),
                      !editPage &&
                        !activeGraph &&
                        !reviewing &&
                        !["topics", "archive"].includes(tab) &&
                        (tab !== "timeline" || directory || err) &&
                        el06(
                          "legacy",
                          tab !== "soul" && tab !== "candidates" && h("h2", null, title),
                          shown && tab === "delivery" && h(Health06, { key: id, status: p.status, call }),
                          shown && tab === "budgets"
                            ? h(BudgetsTab, {
                                ...p.settingsProps,
                                key: id,
                                modern: true,
                                initial: settings,
                                runtime: p.status.diagnostics.semantic,
                                l2: p.status.capabilities.l2,
                                toolSurface: p.status.diagnostics.toolSurface,
                              })
                            : p.classicBody,
                        ),
                    ),
            ),
          ),
        ),
      );
    }

    function Dialog06({ title, close, children }) {
      const ref = useRef(null);
      useEffect(() => {
        const dialog = ref.current;
        dialog?.showModal?.();
        return () => dialog?.close?.();
      }, []);
      return h(
        "dialog",
        {
          className: "si-dialog",
          ref,
          "aria-label": title,
          onCancel: e => {
            e.preventDefault();
            close();
          },
        },
        el06("line", h("h2", null, title), el06("space"), btn06("关闭", close)),
        children,
      );
    }

    const actionNames06 = {
      move: "移到分组",
      attach: "添加附加归属",
      "remove-all": "移出全部分组",
      "create-and-move": "新建分组并移入",
      "create-group": "新建分组",
      "update-group": "编辑分组",
      "expand-all": "全部展开",
      "delete-group": "删除分组",
      pin: "置顶保护",
      visibility: "显示方式",
      retention: "保留策略",
      lock: "锁定归属",
      undo: "撤销整理",
      "edit-topic": "保存专题",
      archive: "归档专题",
      restore: "恢复专题",
      pick: "从专题库添加",
    };
    function Suggestions06({ directory, refresh, call, go, busy, open, prepare, organize, onEdit }) {
      const { topics, groups, binding, review } = directory;
      const [filter, setFilter] = useState("全部"),
        [skipped, setSkipped] = useState([]),
        [selected, setSelected] = useState([]),
        [reading, setReading] = useState(null),
        [pending, setPending] = useState(false),
        [error, setError] = useState("");
      const mounted = useRef(true);
      useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
      }, []);
      useEffect(() => {
        setSelected([]);
        setReading(null);
      }, [review.signature, review.recheck]);
      const note = key => topics.find(t => t.key === key);
      const group = key => groups.find(g => g.key === key);
      const mode = review.recheck ? "all" : "normal";
      const categories = { create: "建议归组", move: "建议归组", rename: "建议归组", direct: "建议归组",
        choose: "建议归组", shorten: "精简简介", duplicate: "疑似重复", cold: "长期未用" };
      const bucket = item => item.ignored ? "已忽略" : skipped.includes(item.id) ? "稍后处理" : categories[item.kind];
      const matching = f => review.items.filter(i => f === "全部" ? !i.ignored && !skipped.includes(i.id) : bucket(i) === f);
      const shown = matching(filter);
      const act = async task => {
        if (pending) return;
        setPending(true);
        setError("");
        try { await task(); }
        catch (e) { if (mounted.current) setError(String(e.message || e)); }
        finally { if (mounted.current) setPending(false); }
      };
      const check = (next, semantic) => act(async () => {
        await refresh(next, semantic);
        setSkipped([]);
        setFilter("全部");
        setSelected([]);
      });
      const decide = i => act(async () => {
        await call("onboardingMark", {
          expectedBinding: binding, review: mode, suggestionId: i.id, decision: i.ignored ? "restore" : "ignore",
        });
        setSelected([]);
        await refresh(mode);
      });
      const read = (i, edit = false) => act(async () => {
        const notes = await Promise.all(i.keys.map(async key => (await call("getMemoryView", { topicKey: key })).topic));
        if (!mounted.current) return;
        if (notes.some(t => t.binding !== binding)) throw Error("人设已切换，请重新检查");
        if (edit) onEdit(notes[0]);
        else setReading(notes);
      });
      const action = (name, click, style = "") => btn06(name, click, style, { disabled: pending || busy });
      const pick = (i, keys = i.keys) => {
        if (i.kind === "rename") return open("update-group", [], i.target, { title: i.title });
        if (i.kind === "direct") return prepare({ action: "visibility", topicKeys: keys, indexVisibility: "direct" });
        if (i.kind === "create") return open("create-and-move", keys, "", { original: i.keys, title: i.title, summary: i.summary });
        open("move", keys, i.target || "", { original: i.keys });
      };
      const card = i => {
        const { kind, keys, stats } = i;
        const grouping = ["move", "choose", "create"].includes(kind);
        const later = skipped.includes(i.id);
        const heading = ({ create: "新建「" + i.title + "」", move: "移入「" + i.title + "」",
          rename: "改名为「" + i.title + "」" })[kind] || i.title;
        const change = stats && (stats.delta === 0 ? "目录长度不变" :
          (stats.delta < 0 ? "每轮减少 " : "每轮增加 ") + Math.abs(stats.delta) + " 字符");
        return h("section", { key: i.id, className: "si-paper si-idea" },
          el06("line", h("h3", null, heading), h("small", null, keys.length + " 篇"), el06("space"),
            stats && h("small", { className: stats.delta < 0 ? "si-good" : "si-warn" }, change)),
          i.target && group(i.target) && h("small", null, "现有组 · ", group(i.target).title, " · ", group(i.target).summary),
          el06("ideas", i.usage.map(({ key, reads }) => {
            const t = note(key);
            const checked = selected.includes(key);
            return h("div", { key, className: "si-log" },
              grouping && !later && !i.ignored && h("input", {
                type: "checkbox", checked, disabled: pending || busy, "aria-label": "选择" + t.title,
                onChange: () => setSelected(checked ? selected.filter(x => x !== key) : [...selected, key]),
              }),
              h("div", { className: "si-caption" }, h("strong", null, t.title),
                h("small", null, t.summary)),
              h("small", null, group(t.group[0])?.title || "独立", " · 读取 ", reads, " 次"),
              btn06("查看", () => read({ keys: [key] }), "link", { disabled: pending }));
          })),
          h("div", null, i.reasons.map((r, j) => h("p", { key: j, className: "si-reason" }, r))),
          stats && kind !== "direct" && el06("line",
            i.caution && h("small", { className: "si-warn" }, i.caution),
            i.target && h("small", null, "该组目录读取 ", i.groupReads, " 次"),
            i.breakEven != null && h("details", null, h("summary", null, "收纳成本估算"),
              h("small", null, "按本建议全部收纳，一次额外查组的成员信息约 ", stats.memberChars,
                " 字符，约需 ", i.breakEven, " 轮节省抵消。直接读专题或复用目录时无需这次查询。未计工具封装和缓存。",
                i.net !== null && i.net !== undefined && h("p", null, "按近 30 天的 ", i.sampled, " 次水位采样估算，扣除原有查组增加的成员信息后，净节省 ", i.net, " 字符。若额外查组一次，净节省 ", i.net - stats.memberChars, " 字符。负数表示增加。")))),
          el06("line", i.ignored
            ? action("恢复建议", () => decide(i))
            : later ? btn06("放回待处理", () => setSkipped(skipped.filter(x => x !== i.id)))
            : h(fragment, null,
                kind === "shorten" ? action("编辑简介", () => read(i, true), "primary")
                : kind === "duplicate" ? btn06("对照正文", () => read(i), "primary", { disabled: pending })
                : kind === "cold" ? btn06("阅读并判断", () => read(i), "primary", { disabled: pending })
                : action(grouping ? (kind === "choose" ? "选择分组" : "选择专题与分组") : "查看调整",
                    () => pick(i, grouping ? keys.filter(k => selected.includes(k)) : keys), "primary"),
                btn06("稍后处理", () => {
                  setSkipped([...skipped, i.id]);
                  setSelected(selected.filter(k => !keys.includes(k)));
                }, "link", { disabled: pending }),
                !i.semantic && action("忽略这条建议", () => decide(i), "link"))));
      };
      return h(fragment, null,
        el06("line", h("h2", null, "整理建议"), el06("space"),
          btn06("手动整理", () => go("topics"), "link"),
          btn06("重新检查", () => check(mode), "", { disabled: pending })),
        el06("line", h("small", null, "仅在本机分析 · 近 30 天 · 当前目录与核心正文 ", fmt06(review.chars),
          " / 软水位 ", fmt06(review.soft), " 字符"),
          el06("space"), h("label", { className: "si-check" },
            h("input", { type: "checkbox", checked: review.recheck, disabled: pending,
              onChange: e => check(e.target.checked ? "all" : "normal") }), "重新检查已有分组")),
        typeof review.semanticGroups === "boolean" && el06("line", h("label", { className: "si-check" },
            h("input", { type: "checkbox", "aria-label": "本地语义匹配", checked: !!review.semanticGroups, disabled: pending || busy,
              onChange: e => check(mode, e.target.checked) }), "本地语义匹配"),
          h("small", { role: "status" }, pending ? "正在处理…" : review.semanticNotice ||
            "仅本次整理使用。按标题和简介补充已有分组建议，确认前不会移动专题。")),
        el06("line", ["全部", "建议归组", "精简简介", "疑似重复", "长期未用", "稍后处理", "已忽略"].map(f =>
          btn06(f + " " + matching(f).length, () => { setFilter(f); setSelected([]); },
            f === filter ? "primary" : "", { key: f, disabled: pending, "aria-pressed": f === filter }))),
        error && el06("warn", error),
        !review.enough && h("small", null, review.skipped ? "访问记录不完整，读取次数可能偏低，已暂停长期未用建议。" : "暂无足够记录判断长期未用。新专题、常用专题可保持独立。"),
        selected.length > 0 && el06("info", "已选 " + selected.length + " 篇",
          action("移入已有分组", () => open("move", selected, "")),
          action("新建分组并移入", () => open("create-and-move", selected)),
          action("保持当前归属", () => prepare({ action: "lock", topicKeys: selected, groupLocked: true })),
          btn06("取消选择", () => setSelected([]), "link")),
        pending && h("small", { role: "status" }, "正在更新…"),
        shown.length ? shown.map(card) : el06("empty", h("strong", null,
          filter === "全部" ? "暂时没有需要处理的建议" : "此分类暂无建议"),
          h("small", null, "独立专题可以继续保留。新增或修改专题后可重新检查。")),
        filter === "已忽略" && h("small", null, "忽略仅对当前人设生效。专题或相关分组变化后可再次出现。"),
        reading && h(Dialog06, { title: reading.length > 1 ? "对照正文" : "专题详情",
          close: () => setReading(null),
          children: el06("compare", reading.map(t => h("div", { key: t.key },
            h("h3", null, t.title), h("small", null, t.key), h("p", null, t.summary), h("pre", null, t.content),
            !t.archived && t.writableScope && action("编辑专题", () => { setReading(null); onEdit(t); }),
            !t.archived && t.writableScope && organize && action("预览归档", () => {
              setReading(null);
              prepare({ kind: "archive-topic", topicKey: t.key, archive: true, expectedBinding: binding, expectedVersion: t.version });
            })))) }),
      );
    }

    function Directory06({
      tab,
      directory,
      refresh,
      call,
      dirty,
      search,
      query,
      setQuery,
      focus,
      sessions,
      locations,
      readOnly,
      go,
      organize,
    }) {
      const { topics, groups, history, binding } = directory;
      const archive = tab === "archive",
        timeline = tab === "timeline";
      const [filter, setFilter] = useState(""),
        [page, setPage] = useState(0),
        [selected, setSelected] = useState([]);
      const [detail, setDetail] = useState(null),
        [wide, setWide] = useState(false),
        [draft, setDraft] = useState(null);
      const [form, setForm] = useState(null),
        [preview, setPreview] = useState(null),
        [matches, setMatches] = useState(null);
      const [pending, setPending] = useState(false),
        [issue, setIssue] = useState(""),
        [notice, setNotice] = useState(null);
      const [failed, setFailed] = useState(false),
        [compare, setCompare] = useState(null);
      const anchor = useRef(""),
        seq = useRef(0),
        alive = useRef(true),
        sending = useRef(false);
      const row = k => topics.find(t => t.key === k),
        group = k => groups.find(g => g.key === k);
      const titles = new Map();
      for (const t of topics) titles.set(t.title, (titles.get(t.title) || 0) + 1);
      const current = group(filter),
        active = topics.filter(t => t.archived === archive);
      const groupName = k => group(k)?.title || k || "独立";
      const keysOf = list => list.filter(t => t.writableScope).map(t => t.key);
      const q = query.trim().toLowerCase();
      const filtered = active.filter(
        t =>
          (!filter || (filter === ":none" ? !t.group.length : t.group.includes(filter))) &&
          (!q ||
            [t.key, t.title, t.summary].some(x => x.toLowerCase().includes(q)) ||
            (matches?.q === q && matches.keys.includes(t.key))),
      );
      const limit = 24,
        max = Math.max(0, Math.ceil(filtered.length / limit) - 1),
        pos = Math.min(page, max);
      const visible = filtered.slice(pos * limit, pos * limit + limit);
      const hidden = selected.filter(k => !filtered.some(t => t.key === k)).length;
      const error = e => String(e?.message || e?.code || e || "操作失败");
      const busy = readOnly || pending || failed;
      const button = (text, click, cls = "", disabled = false) =>
        btn06(text, click, cls, { disabled: busy || disabled, title: readOnly ? "当前宿主只读" : undefined });
      const ensureClean = () => !dirty.current || window.confirm("放弃尚未保存的修改吗？");
      const edit = value => {
        dirty.current = !!value;
        setDraft(value);
        setCompare(null);
      };
      const close = () => {
        if (pending || (draft && !ensureClean())) return;
        edit(null);
        setForm(null);
        setIssue("");
        setPreview(null);
      };
      const load = async k => {
        const n = ++seq.current;
        setDetail({ key: k, loading: true });
        try {
          const r = await call("getMemoryView", { topicKey: k });
          if (!alive.current || seq.current !== n) return;
          if (r.topic.binding !== binding) throw Error("会话已切换，请刷新。");
          setDetail(r.topic);
        } catch (e) {
          if (n === seq.current) setDetail({ key: k, error: error(e) });
        }
      };
      useEffect(() => {
        alive.current = true;
        return () => {
          alive.current = false;
          seq.current++;
          dirty.current = false;
        };
      }, []);
      useEffect(() => {
        if (["topics","archive"].includes(tab) && focus?.type === "topic") {
          if (row(focus.id)?.archived === archive) { setFilter(""); setPage(Math.floor(active.findIndex(t=>t.key===focus.id)/limit)); load(focus.id); }
          else setIssue("该专题已移动或不存在，请在专题和归档中查找。");
        }
      }, [focus?.seq]);
      useEffect(() => {
        if (!q || timeline || tab === "candidates") return;
        let ok = true;
        const timer = setTimeout(
          () =>
            call("getMemoryView", { searchText: q })
              .then(v => {
                if (ok) setMatches({ q, keys: v.matches || [] });
              })
              .catch(e => {
                if (ok) setIssue(error(e));
              }),
          180,
        );
        return () => {
          ok = false;
          clearTimeout(timer);
        };
      }, [q, directory]);
      function toggle(k, shift) {
        const add = !selected.includes(k),
          i = filtered.findIndex(t => t.key === anchor.current),
          j = filtered.findIndex(t => t.key === k);
        const range = shift && i >= 0 ? keysOf(filtered.slice(Math.min(i, j), Math.max(i, j) + 1)) : [k];
        setSelected(add ? Array.from(new Set([...selected, ...range])) : selected.filter(x => !range.includes(x)));
        anchor.current = k;
      }
      function chooseFilter(k) {
        setFilter(k);
        setPage(0);
        setWide(false);
        anchor.current = "";
      }
      const open = (action, keys = [], target = current?.key || groups[0]?.key || "", preset = {}) => {
        setIssue("");
        setPreview(null);
        setForm({
          action,
          keys,
          original: keys,
          target,
          title: "",
          summary: "",
          mode: "folded",
          ...(action === "update-group"
            ? {
                title: group(target).title,
                summary: group(target).summary,
                mode: group(target).indexMode || "expanded",
              }
            : {}),
          ...preset,
        });
      };
      async function prepare(fields) {
        if (sending.current) return;
        sending.current = true;
        setPending(true);
        setIssue("");
        try {
          const request =
            fields.kind === "archive-topic"
              ? fields
              : { kind: "group-adjustment", expectedBinding: binding,
                  ...(tab === "candidates" && !["undo", "edit-topic"].includes(fields.action)
                    ? { expectedSignature: directory.review.signature } : {}), ...fields };
          const plan = await call("previewPlan", request);
          if (alive.current) setPreview({ plan, fields, operationId: newId() });
        } catch (e) {
          setIssue(error(e));
          if (fields.action === "edit-topic" && fields.expectedVersion) {
            try {
              const live = await call("getMemoryView", { topicKey: fields.topicKey });
              if (live.topic.binding === binding && live.topic.version !== fields.expectedVersion)
                setCompare(live.topic);
            } catch {}
          }
        } finally {
          setPending(false);
          sending.current = false;
        }
      }
      async function sync(k, committed = false) {
        setFailed(false);
        try {
          const latest = await refresh();
          if (!alive.current) return;
          if (filter && filter !== ":none" && !latest.groups.some(g => g.key === filter)) chooseFilter("");
          if (k && latest.topics.some(t => t.key === k && t.archived === archive)) load(k);
          else {
            seq.current++;
            setDetail(null);
            setWide(false);
          }
        } catch (e) {
          if (committed) setFailed(true);
          else setIssue("刷新失败 · " + error(e));
        }
      }
      async function commit() {
        if (!preview || sending.current) return;
        const { fields, operationId, plan } = preview;
        sending.current = true;
        setPending(true);
        setIssue("");
        try {
          const receipt = await call("executePlan", {
            operationId,
            planId: plan.planId,
            planDigest: plan.planDigest,
            confirmed: true,
            ...(fields.action === "edit-topic" ? { content: fields.content } : {}),
          });
          if (!alive.current) return;
          const created = fields.action === "create-group" || fields.action === "create-and-move";
          const newGroup = created ? plan.diff.find(d => d.path.startsWith("groups/"))?.path.slice(7) : null;
          setNotice({
            retry: receipt.result?.recordingPending ? preview : null,
            text: receipt.result?.warning || (fields.action === "undo" ? "已撤销整理" : "已保存"),
            undo: receipt.result?.undoPlanId,
            add: fields.action === "create-group" ? newGroup : null,
          });
          setPreview(null);
          setForm(null);
          setSelected([]);
          edit(null);
          if (newGroup) chooseFilter(newGroup);
          if (fields.action === "edit-topic" && !fields.expectedVersion) {
            chooseFilter("");
            setQuery("");
          }
          await sync(fields.topicKey || detail?.key, true);
        } catch (e) {
          setIssue(error(e));
        } finally {
          setPending(false);
          sending.current = false;
        }
      }
      const undo = sourcePlanId => prepare({ action: "undo", sourcePlanId });
      const select = (value, opts, change, label) =>
        h("select", { value, "aria-label": label, onChange: e => change(e.target.value) }, opts);
      function formView() {
        const { action, keys, target } = form;
        const update = patch => setForm({ ...form, ...patch });
        const pick = action === "pick",
          remove = action === "delete-group";
        const choices = ["move", "attach", "create-and-move", "remove-all"];
        const creating = action === "create-group" || action === "create-and-move" || action === "update-group";
        const affected = topics.filter(t => t.writableScope && t.group.includes(target));
        const list = pick
          ? topics.filter(t => !t.archived && t.writableScope && t.group[0] !== target)
          : form.original.map(row).filter(Boolean);
        const submit = () => {
          const a = pick ? "move" : action,
            fields = { action: a };
          if (pick || choices.includes(a)) fields.topicKeys = keys;
          if (["move", "attach", "delete-group", "update-group"].includes(a)) fields.groupKey = target;
          if (creating) Object.assign(fields, { title: form.title, summary: form.summary, indexMode: form.mode });
          if (remove && form.to) fields.migrateTo = form.to;
          if ((a === "move" || a === "create-and-move") && form.adopt) fields.adoptRetention = true;
          prepare(fields);
        };
        return h(
          fragment,
          null,
          choices.includes(action) &&
            select(
              action,
              choices.map(k => option06(k, actionNames06[k])),
              a => update({ action: a }),
              "整理方式",
            ),
          (action === "move" || action === "attach") &&
            h(
              "label",
              null,
              "目标分组",
              select(
                target,
                [option06("", "请选择"), ...groups.map(g => option06(g.key, g.title +
                  (groups.filter(x => x.title === g.title).length > 1 ? " · " + g.key : "")))],
                k => update({ target: k, adopt: false }),
                "目标分组",
              ),
            ),
          (action === "move" || action === "attach") && group(target) && h("small", null,
            group(target).summary, " · 成员 ", topics.filter(t => t.group.includes(target))
              .slice(0, 4).map(t => t.title).join("、") || "暂无"),
          pick && h("strong", null, "添加到「" + groupName(target) + "」"),
          ((action === "move" && target) || action === "create-and-move") &&
            h(
              "label",
              { className: "si-check" },
              h("input", {
                type: "checkbox",
                checked: !!form.adopt,
                onChange: e => update({ adopt: e.target.checked }),
              }),
              "采用目标组的保留策略（" +
                (action === "move" && group(target)?.retention === "historical" ? "可冷却" : "常驻") +
                "），默认保留各篇原策略",
            ),
          creating &&
            h(
              fragment,
              null,
              h(
                "label",
                null,
                "分组名称",
                h("input", { value: form.title, onChange: e => update({ title: e.target.value }) }),
              ),
              h(
                "label",
                null,
                "给助手看的简介",
                h("input", {
                  value: form.summary,
                  onChange: e => update({ summary: e.target.value }),
                  placeholder: "用一句话概括这些专题",
                }),
              ),
              select(
                form.mode,
                [option06("folded", "折叠为一行"), option06("expanded", "逐篇显示")],
                mode => update({ mode }),
                "目录显示",
              ),
            ),
          action === "update-group" && button("删除分组", () => open("delete-group", [], target), "danger"),
          remove &&
            h(
              fragment,
              null,
              h("strong", null, "删除「" + groupName(target) + "」"),
              affected.length > 0 &&
                select(
                  form.to || "",
                  [
                    option06("", "请选择成员迁移目标"),
                    ...groups.filter(g => g.key !== target).map(g => option06(g.key, g.title)),
                  ],
                  to => update({ to }),
                  "迁移目标",
                ),
              el06(
                "scroll",
                affected.map(t =>
                  h(
                    "div",
                    { key: t.key },
                    t.group[0] === target ? "主组 · " : "附加归属 · ",
                    t.title,
                    t.archived ? "（已归档）" : "",
                  ),
                ),
              ),
            ),
          (choices.includes(action) || pick) &&
            h(
              fragment,
              null,
              h("strong", null, "已选 " + keys.length + " 篇"),
              el06(
                "scroll",
                list.length
                  ? list.map(t =>
                      h(
                        "label",
                        { className: "si-check", key: t.key },
                        h("input", {
                          type: "checkbox",
                          checked: keys.includes(t.key),
                          onChange: e =>
                            update({ keys: e.target.checked ? [...keys, t.key] : keys.filter(k => k !== t.key) }),
                        }),
                        t.title,
                        h("small", null, groupName(t.group[0])),
                      ),
                    )
                  : "没有可添加的专题",
              ),
            ),
          action === "remove-all" && el06("warn", "将清空主组和所有附加归属，正文保留。"),
          button(
            "生成预览",
            submit,
            "primary",
            ((choices.includes(action) || pick) && !keys.length) ||
              (["move", "attach"].includes(action) && !target) ||
              (creating && (!form.title.trim() || (form.mode === "folded" && !form.summary.trim()))) ||
              (remove && affected.length > 0 && !form.to),
          ),
        );
      }
      function previewView() {
        const { plan, fields } = preview,
          b = plan.indexBudget;
        const delta = b ? b.candidateChars - b.currentChars : 0;
        const names = {
          group: "归属",
          pinned: "置顶",
          indexVisibility: "显示",
          groupLocked: "锁定",
          retention: "保留",
          title: "标题",
          summary: "简介",
          chars: "正文字符数",
          indexMode: "目录",
        };
        const translate = value =>
          new Map(
            Object.entries({
              standing: "常驻",
              historical: "可冷却",
              follow: "跟随分组",
              direct: "单独显示",
              true: "是",
              false: "否",
              folded: "折叠",
              expanded: "展开",
            }),
          ).get(String(value)) ?? value;
        const describe = text => {
          try {
            const obj = JSON.parse(text);
            if (!obj) return "无";
            return Object.keys(obj)
              .filter(k => names[k])
              .map(
                k =>
                  names[k] +
                  " · " +
                  (k === "group"
                    ? obj[k]
                        .map(key =>
                          groupName(key) === key && fields.action === "create-and-move"
                            ? fields.title
                            : groupName(key),
                        )
                        .join("、") || "独立"
                    : translate(obj[k])),
              )
              .join("，");
          } catch {
            return text;
          }
        };
        return h(
          fragment,
          null,
          fields.kind === "archive-topic"
            ? el06(
                "warn",
                fields.archive ? "归档后将从常驻目录移除，仍可在已归档中阅读。" : "恢复后将重新参与目录显示。",
                row(fields.topicKey)?.title,
              )
            : h(
                fragment,
                null,
                h("strong", null, plan.summary),
                fields.action === "expand-all" && h("small", null,
                  "作用于当前卡的所有折叠组。确认后，助手会逐篇看到常驻专题。可在「最近变更」撤销。"),
                el06(
                  "scroll",
                  plan.diff.map(d => fields.action === "expand-all"
                    ? h("div", { key: d.path }, h("strong", null, groupName(d.path.slice(7))),
                        " · ", topics.filter(t => t.group[0] === d.path.slice(7) && !t.archived).length, " 篇未归档专题")
                    : h(
                      "div",
                      { key: d.path },
                      h(
                        "strong",
                        null,
                        row(d.path.slice(7))?.title || (d.path.startsWith("groups/") ? "分组" : "专题"),
                      ),
                      h("div", null, describe(d.oldText), " → ", describe(d.newText)),
                    ),
                  ),
                  plan.unchanged?.map(k => h("small", { key: k }, row(k)?.title, " · 不变 ")),
                ),
                el06(
                  "compare",
                  ["l1Before", "l1Preview"].map((key, i) =>
                    h(
                      "section",
                      { key },
                      h("strong", null, i ? "调整后目录" : "当前目录"),
                      h("pre", null, plan[key] || "（空）"),
                    ),
                  ),
                ),
              ),
          fields.action === "edit-topic" &&
            h(
              "details",
              null,
              h("summary", null, "检查即将保存的正文"),
              h("pre", { className: "si-scroll" }, fields.content || "（空正文）"),
            ),
          b &&
            el06(
              b.allowed ? "info" : "warn",
              "常驻空间 " +
                b.currentChars +
                " → " +
                b.candidateChars +
                "（" +
                (delta > 0 ? "+" : "") +
                delta +
                " 字符）",
              !b.allowed
                ? fields.action === "expand-all"
                  ? " · 超出可用预算，已保留原目录。请先减少常驻内容。"
                  : " · 超出可用预算，请缩短简介或减少常驻内容"
                : b.candidateChars >= b.softAt
                  ? " · 已达软水位"
                  : "",
            ),
          el06(
            "line",
            btn06(
              form || draft ? "返回修改" : "取消",
              () => {
                setPreview(null);
                setIssue("");
              },
              "",
              { disabled: pending },
            ),
            el06("space"),
            button(
              pending
                ? "提交中…"
                : "确认" +
                    (fields.kind === "archive-topic"
                      ? fields.archive
                        ? "归档"
                        : "恢复"
                      : fields.action === "undo"
                        ? "撤销"
                        : "保存"),
              commit,
              "primary",
              plan.executable === false || b?.allowed === false,
            ),
          ),
        );
      }
      function editor() {
        const field = (key, label, multi = false) =>
          h(
            "label",
            null,
            label,
            h(multi ? "textarea" : "input", {
              value: draft[key],
              rows: 12,
              maxLength: key === "summary" ? 60 : key === "title" ? 200 : undefined,
              onChange: e => setDraft({ ...draft, [key]: e.target.value }),
            }),
          );
        return h(
          fragment,
          null,
          !draft.expectedVersion && field("topicKey", "专题标识（可修改，保存后固定）"),
          field("title", "标题"),
          field("summary", "给助手看的简介（最多 60 字符）"),
          field("content", "专题正文", true),
          compare &&
            el06(
              "paper",
              h("strong", null, "最新版本 · " + compare.title),
              h("p", null, compare.summary),
              h("pre", null, compare.content),
              btn06("保留草稿，与此版本重新比较", () => {
                setDraft({ ...draft, expectedVersion: compare.version });
                setCompare(null);
                setIssue("");
              }),
            ),
          button(
            "预览修改",
            () => prepare(draft),
            "primary",
            !draft.title.trim() || !draft.summary.trim() || !draft.topicKey.trim(),
          ),
        );
      }
      const dialog =
        preview || draft || form
          ? h(Dialog06, {
              title: preview
                ? "确认调整"
                : draft
                  ? draft.expectedVersion
                    ? "编辑专题"
                    : "新建专题"
                  : actionNames06[form.action],
              close,
              children: h(
                fragment,
                null,
                issue && el06("warn", issue),
                preview ? previewView() : draft ? editor() : formView(),
              ),
            })
          : null;
      const feedback = h(
        fragment,
        null,
        !dialog &&
          issue &&
          el06(
            "warn",
            issue,
            btn06("关闭", () => setIssue(""), "link"),
          ),
        notice &&
          el06(
            "info",
            notice.text,
            notice.retry && btn06("补记回执", () => setPreview(notice.retry), "link"),
            notice.undo && button("撤销", () => undo(notice.undo), "link"),
            notice.add && button("从专题库添加", () => open("pick", [], notice.add), "link"),
            btn06("关闭", () => setNotice(null), "link"),
          ),
        failed &&
          el06(
            "warn",
            "已保存，列表刷新失败",
            btn06("重试读取", () => sync(detail?.key, true)),
          ),
      );
      if (tab === "candidates") return el06("directory", feedback, dialog,
        h(Suggestions06, {
          directory, refresh, call, go, busy, open, prepare, organize,
          onEdit: t => edit({ action: "edit-topic", topicKey: t.key, title: t.title, summary: t.summary,
            expectedVersion: t.version, content: t.content }),
        }));
      if (timeline)
        return el06(
          "paper",
          h("h3", null, "专题整理记录"),
          feedback,
          dialog,
          history.length
            ? history.map(r =>
                h(
                  "div",
                  { key: r.planId, className: "si-log" },
                  h("strong", null, actionNames06[r.action]),
                  r.summary,
                  h("small", null, new Date(r.at).toLocaleString()),
                  r.canUndo ? button("撤销", () => undo(r.planId)) : h("small", null, r.reason),
                ),
              )
            : "当前会话没有整理记录。若记录已丢失，无法撤销。",
        );
      const picked = detail && row(detail.key);
      const selectedGroup = group(filter);
      const moveKeys = (keys, target) => open(groups.length ? "move" : "create-and-move", keys, target);
      const toggleSetting = (action, field, value) => prepare({ action, topicKeys: [picked.key], [field]: value });
      function reader(t) {
        return h(
          "article",
          { className: "si-reader" },
          el06(
            "line",
            btn06(
              "‹ 返回列表",
              () => {
                setDetail(null);
                setWide(false);
                seq.current++;
              },
              "link",
            ),
            el06("space"),
            btn06(wide ? "分栏" : "展开全文", () => setWide(!wide), "link"),
            !archive &&
              t.writableScope &&
              button(
                "编辑",
                () =>
                  edit({
                    action: "edit-topic",
                    topicKey: t.key,
                    expectedVersion: detail.version,
                    title: detail.title,
                    summary: detail.summary,
                    content: detail.content,
                  }),
                "link",
                !!detail.loading || !!detail.error,
              ),
          ),
          detail.loading
            ? "读取中…"
            : detail.error
              ? el06("warn", detail.error)
              : h(
                  fragment,
                  null,
                  h("h2", null, detail.title),
                  el06(
                    "line",
                    h("small", null, t.key),
                    btn06(
                      "复制标识",
                      () =>
                        navigator.clipboard
                          .writeText(t.key)
                          .then(() => setNotice({ text: "标识已复制" }))
                          .catch(() => setIssue("复制失败，请手动选择标识")),
                      "link",
                    ),
                  ),
                  archive &&
                    el06(
                      "info",
                      detail.archiveOrigin === "auto-inactive" ? "自动归档 · 长期未使用" : detail.archiveKnown === false ? "归档原因未记录" : "手动归档",
                      detail.archivedAt && new Date(detail.archivedAt).toLocaleString(),
                    ),
                  h("p", { className: "si-summary" }, detail.summary),
                  h("pre", { key: t.key, className: "si-body", tabIndex: 0,
                    ref:node=>{if(node)node.scrollTop=locations.current.get(binding+t.key) || 0;},
                    onScroll:e=>locations.current.set(binding+t.key,e.currentTarget.scrollTop)
                  }, detail.content || "尚未填写正文"),
                  h("small", null, "内容更新 · " + detail.updated.slice(0, 10)),
                  h("small",null,detail.origin ? ["创建于 "+(detail.origin.created?.slice(0,10) || "未知日期"),
                    sessions?.find(s=>s.sessionId===detail.origin.session)?.title || detail.origin.session,
                    detail.origin.harness || "宿主未知"].join(" · ") : "创建来源未记录"),
                  !t.writableScope
                    ? h("small", null, "此专题来自其他记忆范围，仅可查看。")
                    : el06(
                        "line",
                        !archive && button("整理分组", () => moveKeys([t.key])),
                        !archive &&
                          h(
                            "details",
                            null,
                            h("summary", null, "显示与保护"),
                            el06(
                              "settings",
                              button(t.indexVisibility === "direct" ? "跟随分组" : "在目录中单独显示", () =>
                                toggleSetting(
                                  "visibility",
                                  "indexVisibility",
                                  t.indexVisibility === "direct" ? "follow" : "direct",
                                ),
                              ),
                              button(t.groupLocked ? "解除归属锁定" : "锁定归属", () =>
                                toggleSetting("lock", "groupLocked", !t.groupLocked),
                              ),
                              button(t.pinned ? "取消置顶" : "置顶并防止冷却", () =>
                                toggleSetting("pin", "pinned", !t.pinned),
                              ),
                              button(t.retention === "historical" ? "设为常驻" : "允许冷却", () =>
                                toggleSetting(
                                  "retention",
                                  "retention",
                                  t.retention === "historical" ? "standing" : "historical",
                                ),
                              ),
                            ),
                          ),
                        organize
                          ? button(
                              archive ? "恢复" : "归档",
                              () =>
                                prepare({
                                  kind: "archive-topic",
                                  topicKey: t.key,
                                  archive: !archive,
                                  expectedBinding: binding,
                                  expectedVersion: detail.version,
                                }),
                              "link",
                            )
                          : h("small", null, "候选整理关闭，归档暂不可用"),
                      ),
                ),
        );
      }
      const counts = k => active.filter(t => t.group[0] === k).length;
      const expansion = directory.expansion;
      const issues = expansion?.diagnostics || [];
      const issueLabels = {
        "missing-group": "分组不存在于当前卡",
        "missing-summary": "缺少简介",
        "invalid-label": "分组名称或标识无效",
        "key-conflict": "分组标识与专题相同",
      };
      const folders = [
        ["", "全部专题", active.length],
        [":none", "未分组", counts(undefined)],
        ...groups.map(g => [g.key, g.title, counts(g.key)]),
      ];
      const selectAll = list => setSelected(Array.from(new Set([...selected, ...keysOf(list)])));
      return el06(
        "directory",
        el06(
          "title",
          h("h2", null, archive ? "已归档" : "专题记忆"),
          h("small", null, active.length + " 篇"),
          el06("space"),
          !archive && expansion && groups.some(g => g.indexMode === "folded") &&
            button("预览全部展开", () => prepare({ action: "expand-all", expectedSignature: expansion.signature }), "link"),
          !archive && button("新建分组", () => open("create-group")),
          !archive &&
            button(
              "＋ 新建专题",
              () =>
                edit({
                  action: "edit-topic",
                  topicKey: "topic-" + newId().slice(-10),
                  expectedVersion: null,
                  title: "",
                  summary: "",
                  content: "",
                }),
              "primary",
            ),
        ),
        feedback,
        dialog,
        !archive && issues.length > 0 && h("details", { className: "si-warn" },
          h("summary", null, "有 " + issues.length + " 处未能按组显示，相关专题仍可单独阅读"),
          el06("scroll", issues.map((item, i) => h("div", { key: i },
            item.topic ? (row(item.topic)?.title || item.topic) + " · " : "",
            groupName(item.group), " · ", issueLabels[item.reason] || "请检查分组设置",
          ))),
        ),
        el06(
          "filters",
          select(
            filter,
            folders.map(([key, name, n]) => option06(key, name + " · " + n)),
            chooseFilter,
            "按分组筛选",
          ),
          h("input", {
            ref: search,
            placeholder: "搜索标题、简介或正文",
            type: "search",
            value: query,
            "aria-label": "搜索专题",
            onChange: e => {
              setQuery(e.target.value);
              setPage(0);
            },
          }),
          !archive && current && button("从专题库添加", () => open("pick", [], filter)),
          !archive && current && button("编辑分组", () => open("update-group", [], filter)),
          btn06("刷新", () => sync(detail?.key), "link", { disabled: pending }),
        ),
        selected.length > 0 &&
          el06(
            "info",
            "已选 " + selected.length + " 篇" + (hidden ? "，含筛选外 " + hidden + " 篇" : ""),
            button("移到分组", () => moveKeys(selected), "primary"),
            button("新建分组并移入", () => open("create-and-move", selected)),
            button("移出全部分组", () => open("remove-all", selected)),
            button("批量置顶", () => prepare({ action: "pin", topicKeys: selected, pinned: true })),
            btn06("清除选择", () => setSelected([]), "link"),
          ),
        h(
          "div",
          { className: "si-columns" + (picked ? " reading" : "") + (wide ? " expanded" : "") },
          h(
            "aside",
            { "aria-label": "专题分组" },
            folders.map(([key, label, n]) =>
              btn06(
                h(fragment, null, h("span", null, label), el06("space"), n),
                () => chooseFilter(key),
                filter === key ? "chosen" : "",
                {
                  key,
                  title: label + " · 主组 " + n + " 篇",
                  onDragOver: e => {
                    if (key && !archive) e.preventDefault();
                  },
                  onDrop: e => {
                    e.preventDefault();
                    const k = e.dataTransfer.getData("application/x-shiori");
                    if (!busy && key && row(k))
                      key === ":none"
                        ? open("remove-all", selected.includes(k) ? selected : [k])
                        : moveKeys(selected.includes(k) ? selected : [k], key);
                  },
                },
              ),
            ),
          ),
          el06(
            "list",
            !archive &&
              visible.length > 0 &&
              el06(
                "line",
                button("本页全选", () => selectAll(visible), "link"),
                button("选中全部匹配项", () => selectAll(filtered), "link"),
                el06("space"),
                h("small", null, filtered.length + " 篇"),
              ),
            el06(
              "rows",
              visible.length
                ? visible.map(t =>
                    h(
                      "div",
                      {
                        key: t.key,
                        className: "si-row" + (picked?.key === t.key ? " chosen" : ""),
                        draggable: !busy && !archive && t.writableScope,
                        onDragStart: e => e.dataTransfer.setData("application/x-shiori", t.key),
                        onContextMenu: e => {
                          if (!busy && !archive && t.writableScope) {
                            e.preventDefault();
                            moveKeys(selected.includes(t.key) ? selected : [t.key]);
                          }
                        },
                      },
                      !archive &&
                        h("input", {
                          type: "checkbox",
                          "aria-label": "选择 " + t.title,
                          disabled: !t.writableScope || busy,
                          checked: selected.includes(t.key),
                          onChange: e => toggle(t.key, e.nativeEvent?.shiftKey),
                        }),
                      h(
                        "button",
                        {
                          type: "button",
                          className: "si-entry",
                          title: t.title + " · " + t.key,
                          onClick: () => load(t.key),
                        },
                        h("strong", null, t.title),
                        h("small", null, titles.get(t.title) > 1 ? t.key + " · " : "", t.summary),
                        h(
                          "small",
                          { className: "si-tags" },
                          [
                            groupName(t.group[0]) + (t.group.length > 1 ? " +" + (t.group.length - 1) : ""),
                            t.pinned ? "置顶" : "",
                            t.indexVisibility === "direct" ? "单独显示" : "",
                            t.groupLocked ? "已锁定" : "",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                        ),
                      ),
                      !archive &&
                        t.writableScope &&
                        btn06("⋯", () => moveKeys([t.key]), "link", {
                          disabled: busy,
                          "aria-label": "整理 " + t.title,
                          title: "整理分组",
                        }),
                    ),
                  )
                : el06(
                    "empty",
                    q ? "没有找到匹配的专题" : archive ? "暂无已归档专题" : "这里还没有专题",
                    current && !archive && button("从专题库添加", () => open("pick", [], filter)),
                  ),
            ),
            max > 0 &&
              el06(
                "line",
                btn06("上一页", () => setPage(pos - 1), "", { disabled: !pos }),
                pos + 1 + " / " + (max + 1),
                btn06("下一页", () => setPage(pos + 1), "", { disabled: pos === max }),
              ),
          ),
          picked && reader(picked),
        ),
      );
    }

    function ShioriSection(props) {
      ensureStyle();
      var tabState = useState("overview");
      var tab = tabState[0];
      var setTab = tabState[1];
      // 别名路由：status → overview / memory → topics / graph → flashbacks。
      // 渲染、模式门槛与 tab 高亮统一用解析后的 id；tab 状态本身保留原值。
      var activeTab = resolveTabId(tab);
      var sessionState = useState("");
      var sessionId = sessionState[0];
      var setSessionId = sessionState[1];
      var manualState = useState("");
      var manual = manualState[0];
      var setManual = manualState[1];
      var sessionsState = useState(undefined);
      var sessions = sessionsState[0];
      var setSessions = sessionsState[1];
      // 模式探测：undefined=检测中，null=getStatus 不可用（回退到旧行为，逐 tab 报错），
      // 否则为 getStatus DTO（mode: inert | shadow | active）。
      var modeState = useState(undefined);
      var modeStatus = modeState[0];
      var setModeStatus = modeState[1];
      // 会话可用性缓存（Q 槽健壮性）：同一 sessionId 的会话级失败缓存于此，
      // 切 tab 不再重复发同一 RPC，也不把会话级错误渲染成 tab 的 ErrorBox；
      // 「刷新」清空缓存并强制重新探测。
      //   { sessionId, blocked, error, probeError, skipped, probing, done }
      var availabilityState = useState({ sessionId: "", blocked: false, error: null, probeError: null, skipped: 0, probing: false, done: false });
      var availability = availabilityState[0];
      var setAvailability = availabilityState[1];
      // 刷新重试的强制探测信号（sessionId 不变时靠它重新触发探测 effect）。
      var probeTickState = useState(0);
      var probeTick = probeTickState[0];
      var setProbeTick = probeTickState[1];
      // 工作区列表：undefined=尚未拉取，null=宿主没有该服务（面板退化为平铺会话下拉），
      // 数组=可用。追加在末尾，老测试预置的 states[0..6] 下标不变。
      var workspacesState = useState(undefined);
      var workspaces = workspacesState[0];
      var setWorkspaces = workspacesState[1];
      // 会话下拉的工作区过滤："" = 全部工作区。
      var workspaceState = useState("");
      var workspaceId = workspaceState[0];
      var setWorkspaceId = workspaceState[1];
      // ── S4 选卡（0.4，评审 q-b8f480de923fa65d 拍板）────────────────────────
      // 落点=面板 sticky 壳条（面板自己的「会话顶部」），形态对齐 .dshi_btn；
      // 写目标=本会话 sessionPersonas 条目（{sessionId, persona} 两键，read-modify-
      // write 单键 set，其余键原样保留；清卡=persona 写 null 不删条目）；
      // defaultPersona 不在这条链上改（那是插件设置页「工作区默认卡」的事）。
      // 注意：选卡 UI 的本地状态挂在既有 availability state 对象的附加字段
      // availability.persona 上（open/draft/busy/error/switched），**不新增面板级
      // useState**——ui-timeline / ui-memory / ui-readonly / ui-0.3 / client 五个
      // 既有测试文件都把「面板恰好 9 个 useState」冻进 PANEL_STATES=9，多一个
      // useState 会整体平移所有 tab 的状态下标。切会话时既有探测 effect 会整体
      // 重写 availability，选卡行状态随之自动复位（不用另写 effect）。
      var personaUi = availability && availability.persona && typeof availability.persona === "object"
        ? availability.persona : {};
      var personaCardOpen = personaUi.open === true;
      var personaDraft = typeof personaUi.draft === "string" ? personaUi.draft : "";
      var personaBusy = personaUi.busy === true;
      var personaError = personaUi.error || null;
      var personaSwitched = personaUi.switched === true;
      // 局部更新 persona 子对象（函数式更新，保住 probing/done 等探测字段）。
      var setPersonaUi = function (patch) {
        setAvailability(function (prev) {
          var base = prev && typeof prev === "object" ? prev : {};
          return assign({}, base, { persona: assign({}, base.persona || {}, patch) });
        });
      };
      // 会话列表拉取的并发守卫（useRef 不占 useState 下标，老测试的 states[0..6] 不变）：
      // 首帧 effect 与「刷新」可能同时触发，只允许一个请求在飞。
      var sessionsRequestRef = useRef({ pending: false });
      // F4 时间线跳转目标（useRef 不占 useState 下标）：{ tab, type, id, seq }。
      // seq 供目标 tab 的 effect 识别「同一目标再次跳转」。
      var jumpRef = useRef(null);
      var jumpFromTimeline = function (type, id) {
        var kind = String(type ?? "");
        var targetId = String(id ?? "");
        if ((kind !== "topic" && kind !== "spark") || targetId === "") return;
        var prev = jumpRef.current && typeof jumpRef.current === "object" ? jumpRef.current : null;
        jumpRef.current = {
          tab: kind === "topic" ? "topics" : "graph",
          type: kind,
          id: targetId,
          seq: ((prev && prev.seq) || 0) + 1
        };
        setTab(jumpRef.current.tab);
      };

      var noteAvailability = function (next) { setAvailability(next); };

      // 探测式自动选中：最多 SESSION_PROBE_LIMIT 个候选（跳过 value 为空的占位项）。
      // 成功 → 选中；会话级不可用 → 记住跳过并试下一个；其他错误 → 也试下一个，
      // 但错误原样留在面板提示里（不吞，见 D）。全部不可用 → 保持占位项。
      var probeCandidates = async function (items) {
        var candidates = Array.isArray(items) ? items.slice(0, SESSION_PROBE_LIMIT) : [];
        var skipped = 0;
        var lastSessionError = null;
        var ordinaryError = null;
        var inconclusive = 0;
        var attempted = 0;
        var firstId = "";
        if (candidates.length === 0) {
          noteAvailability({ sessionId: "", blocked: false, error: null, probeError: null, skipped: 0, probing: false, done: true });
          return;
        }
        noteAvailability({ sessionId: "", blocked: false, error: null, probeError: null, skipped: 0, probing: true, done: false });
        for (var i = 0; i < candidates.length; i++) {
          var candidate = candidates[i] || {};
          var id = String(candidate.sessionId !== undefined && candidate.sessionId !== null
            ? candidate.sessionId
            : (candidate.id !== undefined && candidate.id !== null ? candidate.id : ""));
          if (id === "") continue; // 占位项不探测
          if (firstId === "") firstId = id;
          attempted += 1;
          try {
            var status = await props.dsh.call("getStatus", id, {});
            setModeStatus(status && typeof status === "object" ? status : null);
            setSessionId(id);
            noteAvailability({
              sessionId: id,
              blocked: false,
              error: lastSessionError,
              probeError: ordinaryError,
              skipped: skipped,
              probing: false,
              done: true
            });
            return;
          } catch (error) {
            skipped += 1;
            if (isSessionUnavailableError(error)) {
              lastSessionError = sessionFailureOf(error);
            } else if (isProbeInconclusiveError(error)) {
              inconclusive += 1;
            } else if (!ordinaryError) {
              ordinaryError = sessionFailureOf(error);
            }
          }
        }
        if (attempted > 0 && inconclusive === attempted) {
          // transport 不可用：探测无法判定会话可用性，退回旧行为选中首条，
          // 由各 tab 的 ErrorBox 如实显示 shiori/ui-unavailable。
          setModeStatus(null);
          setSessionId(firstId);
          noteAvailability({ sessionId: firstId, blocked: false, error: null, probeError: null, skipped: 0, probing: false, done: true });
          return;
        }
        // 全部不可用：保持占位项（value 为空 / selectedIndex 0），sessionId 置空，
        // 面板不渲染任何 tab 的数据请求。
        setSessionId("");
        noteAvailability({
          sessionId: "",
          blocked: false,
          error: lastSessionError,
          probeError: ordinaryError,
          skipped: skipped,
          probing: false,
          done: true
        });
      };

      // 拉会话列表（带 3 次自动重试）并落地：
      //   成功（数组，空数组也算成功）→ 立刻 setSessions；有候选且当前没有选中会话
      //   （或来自「列表失败后手动刷新」）时立刻 probeCandidates，不额外延迟；
      //   三次都失败 → sessions=null，保持旧兜底（手填输入框 + 不可用提示 + 刷新）。
      // 读宿主工作区快照（同步）：失败/服务缺失一律当 null，面板不渲染工作区下拉。
      var loadWorkspaces = function () {
        var items = props.dsh && typeof props.dsh.listWorkspaces === "function" ? props.dsh.listWorkspaces() : null;
        setWorkspaces(Array.isArray(items) && items.length > 0 ? items : null);
      };

      var loadSessions = function (forceProbe) {
        if (sessionsRequestRef.current && sessionsRequestRef.current.pending) return;
        sessionsRequestRef.current = { pending: true };
        noteAvailability({ sessionId: sessionId, blocked: false, error: null, probeError: null, skipped: 0, probing: true, done: false });
        // 当前会话 id 透传给 normalize：blank 的当前会话不能被过滤掉
        // （用户在刚建的新会话里打开面板，下拉仍需看得到自己）。
        listSessionsWithRetry(props.dsh, props.sessionId || sessionId).then(function (items) {
          if (sessionsRequestRef.current) sessionsRequestRef.current.pending = false;
          if (Array.isArray(items)) {
            setSessions(items);
            if (items.length > 0 && (forceProbe || !sessionId)) {
              probeCandidates(items);
              return;
            }
            noteAvailability({ sessionId: sessionId, blocked: false, error: null, probeError: null, skipped: 0, probing: false, done: true });
            return;
          }
          // 明确失败：只在这里置 null（undefined=首帧未出结果，不显示不可用提示）。
          setSessions(null);
          noteAvailability({ sessionId: sessionId, blocked: false, error: null, probeError: null, skipped: 0, probing: false, done: true });
        });
      };

      useEffect(function () {
        loadWorkspaces();
        loadSessions(false);
      }, []);

      // 5D：聊天侧消息按钮的跳转总线接手（可选增强：props.jump 缺席时静默跳过）。
      // 收到 push 即走同一套 jumpFromTimeline（切页 + focusTarget），跳转唯一事实
      // 来源不变；setHandler 是覆盖语义（stub 不比较 deps，effect 重跑不叠加监听），
      // dispose 由 harness/React effect 清理链接管。放在首帧列表 effect 之后：
      // 合成测试约定 effects[0] = 首帧列表 effect（bootPanel 只跳过它）。
      useEffect(function () {
        var jump = props.jump;
        if (!jump || typeof jump.setHandler !== "function") return;
        return jump.setHandler(function (type, id) { jumpFromTimeline(type, id); });
      }, [props.jump]);

      // 手动选择 / 刷新后的单会话探测：会话级失败进缓存并阻断该会话的数据请求，
      // 其他错误不缓存、不吞（回退旧行为，由对应 tab 的 ErrorBox 显示）。
      useEffect(function () {
        if (!sessionId) return undefined;
        if (availability && availability.sessionId === sessionId && availability.done && !availability.probing) return undefined;
        var cancelled = false;
        setAvailability({ sessionId: sessionId, blocked: false, error: null, probeError: null, skipped: 0, probing: true, done: false });
        props.dsh.call("getStatus", sessionId, {}).then(function (status) {
          if (cancelled) return;
          setModeStatus(status && typeof status === "object" ? status : null);
          setAvailability({ sessionId: sessionId, blocked: false, error: null, probeError: null, skipped: 0, probing: false, done: true });
        }, function (error) {
          if (cancelled) return;
          setModeStatus(null);
          if (isSessionUnavailableError(error)) {
            setAvailability({ sessionId: sessionId, blocked: true, error: sessionFailureOf(error), probeError: null, skipped: 1, probing: false, done: true });
          } else {
            // 非会话级错误：不缓存、不吞，让 tab 照旧挂载并自行显示错误（见 D）。
            setAvailability({ sessionId: sessionId, blocked: false, error: null, probeError: null, skipped: 0, probing: false, done: true });
          }
        });
        return function () { cancelled = true; };
      }, [sessionId, probeTick]);

      // tab 内部发现会话级失败（探测后会话被别的写句柄抢走等）：缓存到面板层，
      // 后续切 tab 不再重复发同一 RPC。
      var noteSessionUnavailable = function (error) {
        var previous = availability || {};
        var wasBlocked = Boolean(previous.blocked && previous.sessionId === sessionId);
        setAvailability({
          sessionId: sessionId,
          blocked: true,
          error: sessionFailureOf(error),
          probeError: null,
          // 该会话本身也算一次「不可用跳过」，与自动探测累计的跳过数合并。
          skipped: (previous.skipped || 0) + (wasBlocked ? 0 : 1),
          probing: false,
          done: true
        });
      };

      var retryProbe = function () {
        if (sessionsRequestRef.current && sessionsRequestRef.current.pending) return;
        setModeStatus(undefined);
        setAvailability({ sessionId: "", blocked: false, error: null, probeError: null, skipped: 0, probing: true, done: false });
        // 列表没拿到（null）或为空：先重新拉列表（同样带 3 次自动重试），成功后再探测。
        // 旧代码只有 sessions 非空才 probeCandidates，且从不重新拉列表，一次失败后
        // 「刷新」救不回来（只能刷新整页）——这是 owner 实机反馈的根因。
        if (sessions === null || sessions === undefined || !Array.isArray(sessions) || sessions.length === 0) {
          loadSessions(true);
          return;
        }
        if (sessionId === "") {
          probeCandidates(sessions);
          return;
        }
        setProbeTick(probeTick + 1);
      };

      // ── S4 选卡逻辑：当前卡名回显 + sessionPersonas 单键 read-modify-write ──
      // 当前卡名来自 getStatus.scope（scopeId = persona 名；无卡 → 'global' 原样显示）。
      var personaScopeNow = modeStatus && typeof modeStatus.scope === "string" && modeStatus.scope !== ""
        ? modeStatus.scope
        : "global";
      var personaScopeRead = function () {
        return props.dsh && typeof props.dsh.configScope === "function" ? props.dsh.configScope() : undefined;
      };
      // 切卡行的候选项（getStatus.personas）：有卡给下拉（带自定义出口），没卡才手输。
      var personaCardOptions = personaOptionsFrom(modeStatus);
      var personaCardCustom = personaCardOptions.length === 0 || personaUi.cardCustom === true;
      // ── S2-3「工作区默认卡」：从设置页底部搬到壳条顶部选择器区 ─────────────────
      // 语义不变：单键 read-modify-write 只 set defaultPersona（其余配置键原样
      // 保留）；trim 后空串拒绝；CAS false/抛错重试恰一次（casMutate）。
      // UI 状态挂 availability.persona 子对象（不新增面板级 useState，
      // PANEL_STATES=9 冻结），切会话时探测 effect 重写 availability 自动复位。
      var workspacePersonaScope = personaScopeRead();
      var workspacePersonaConfig = (function () {
        try {
          var snap = workspacePersonaScope && typeof workspacePersonaScope.getSnapshot === "function"
            ? workspacePersonaScope.getSnapshot() : null;
          return snap && snap.status === "ready" && snap.value && typeof snap.value === "object" ? snap.value : null;
        } catch (e) { return null; }
      })();
      // 默认卡分两级（服务端解析顺序：会话专属卡 > 工作区路径最长前缀 > defaultPersona）：
      // 'all' 写 defaultPersona（所有工作区的兜底卡）；'workspace' 写 workspacePersonas
      // 里当前工作区那条。UI 只在该工作区有绝对路径时开放工作区范围。
      var workspaceTargetPath = (function () {
        // 注意：这里用 workspaces（useState，6060 行）而不是下方的 workspaceOptions
        // （6570 行才声明，var 提升后此处是 undefined——早先引用它导致范围恒不可选）。
        if (!workspaceId || !Array.isArray(workspaces)) return "";
        for (var i = 0; i < workspaces.length; i++) {
          if (workspaces[i] && String(workspaces[i].workspaceId) === String(workspaceId)) {
            return typeof workspaces[i].path === "string" ? workspaces[i].path : "";
          }
        }
        return "";
      })();
      // 范围选择器三态：personaUi.scopeTarget 为 "all"/"workspace" 时是用户显式选择；
// 未选（null/undefined）时跟随工作区选择器——选了具体工作区就默认存到该工作区，
// 选「全部工作区」才回落到全局默认卡。早前默认恒为 all，用户选了工作区也还是存全局，
// 看着像「保存默认卡不按工作区」。
var personaScopeExplicit = personaUi.scopeTarget === "all" || personaUi.scopeTarget === "workspace";
var personaScopeTarget = personaScopeExplicit
  ? (personaUi.scopeTarget === "workspace" && workspaceTargetPath !== "" ? "workspace" : "all")
  : (workspaceTargetPath !== "" ? "workspace" : "all");
      var configuredDefaultPersona = (function (cfg) {
        if (!cfg || typeof cfg !== "object") return "";
        if (personaScopeTarget === "all") {
          return typeof cfg.defaultPersona === "string" ? cfg.defaultPersona : "";
        }
        var target = normalizeWorkspaceKey(workspaceTargetPath);
        var exact = "";
        var prefixValue = "";
        var bestLen = -1;
        var list = Array.isArray(cfg.workspacePersonas) ? cfg.workspacePersonas : [];
        for (var i = 0; i < list.length; i++) {
          var entry = list[i];
          if (!entry || typeof entry.workspace !== "string" || typeof entry.persona !== "string") continue;
          var key = normalizeWorkspaceKey(entry.workspace);
          if (key === "") continue;
          if (key === target) { exact = entry.persona; continue; }
          if (isWorkspacePrefix(key, target) && key.length > bestLen) { bestLen = key.length; prefixValue = entry.persona; }
        }
        return exact !== "" ? exact : prefixValue;
      })(workspacePersonaConfig);
      // S2-2：下拉选项来自 getStatus.personas（缺失/非数组 → 空数组 → 手填回退）。
      var workspacePersonaOptions = personaOptionsFrom(modeStatus);
      // 三态：undefined=用户还没动过（跟配置值）；string=用户正在编辑（含空串）。
      // 早前把空串当成「没编辑过」回落到配置值，导致一清空输入框就被填回 amber。
      var defaultPersonaDraft = typeof personaUi.defaultDraft === "string" ? personaUi.defaultDraft : null;
      var workspacePersonaValue = defaultPersonaDraft !== null ? defaultPersonaDraft : configuredDefaultPersona;
      var workspacePersonaOptionList = personaSelectValues(workspacePersonaOptions, workspacePersonaValue);
      // 实机反馈：库里有卡时希望「直接点选」，库里没有（或想填一张还没建的卡）
      // 时又要能手输。所以候选非空 → select（末尾带「自定义（手输卡名）」出口）；
      // 候选为空 → 直接手输框。不会出现「选项里只有一张卡、手输被回弹」的死锁。
      var CUSTOM_PERSONA_OPTION = "__custom__";
      var defaultPersonaCustom = workspacePersonaOptions.length === 0 || personaUi.defaultCustom === true;
      var defaultPersonaBusy = personaUi.defaultBusy === true;
      var defaultPersonaError = personaUi.defaultError || null;
      var defaultPersonaOk = typeof personaUi.defaultOk === "string" ? personaUi.defaultOk : "";
      // 一次写入尝试：target='all' 写 defaultPersona 单键；target='workspace' 时
      // read-modify-write workspacePersonas（条目严格 {workspace, persona} 两键，
      // 未知键会被 config 校验拒），精确命中当前工作区则替换，否则追加一条。
      var workspacePersonaSaveAttempt = async function (persona, target) {
        var scope = personaScopeRead();
        if (!scope || typeof scope.mutate !== "function" || typeof scope.getSnapshot !== "function") {
          var unsupported = new Error("设置命名空间不可用（configForms 缺席），无法保存默认卡。");
          unsupported.code = "shiori/ui-unsupported";
          throw unsupported;
        }
        var snap = scope.getSnapshot();
        var val = snap && snap.status === "ready" && snap.value && typeof snap.value === "object" ? snap.value : null;
        if (!val) {
          var missing = new Error("设置快照不可用（status=" + String(snap && snap.status) + "）。");
          missing.code = "shiori/ui-scope";
          throw missing;
        }
        if (target !== "workspace") {
          return scope.mutate([{ op: "set", path: ["defaultPersona"], value: persona }], snap.revision);
        }
        var path = workspaceTargetPath;
        if (path === "") {
          var noPath = new Error("当前工作区没有可用的绝对路径，无法按工作区保存。");
          noPath.code = "shiori/ui-unsupported";
          throw noPath;
        }
        var key = normalizeWorkspaceKey(path);
        var current = Array.isArray(val.workspacePersonas) ? val.workspacePersonas : [];
        var next = current.slice();
        var hit = -1;
        for (var i = 0; i < next.length; i++) {
          if (next[i] && typeof next[i].workspace === "string" && normalizeWorkspaceKey(next[i].workspace) === key) { hit = i; break; }
        }
        var entry = { workspace: path, persona: persona };
        if (hit >= 0) next[hit] = entry; else next.push(entry);
        return scope.mutate([{ op: "set", path: ["workspacePersonas"], value: next }], snap.revision);
      };
      var saveWorkspacePersona = async function () {
        var persona = String(workspacePersonaValue ?? "").trim();
        setPersonaUi({ defaultOk: "", defaultError: null });
        if (persona === "") {
          setPersonaUi({ defaultError: { code: "shiori/ui-persona-empty", message: "卡名不能为空。" } });
          return;
        }
        if (!workspacePersonaScope) {
          setPersonaUi({ defaultError: { code: "shiori/ui-unsupported", message: "设置命名空间不可用，无法保存默认卡。" } });
          return;
        }
        setPersonaUi({ defaultBusy: true });
        try {
          await casMutate(function () { return workspacePersonaSaveAttempt(persona, personaScopeTarget); }, "shiori/ui-persona-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），请再点一次「保存默认卡」。"
              + (ctx.lastError && ctx.lastError.message ? "（最近错误：" + ctx.lastError.message + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(personaScopeRead()); } });
          setPersonaUi({
            defaultBusy: false,
            defaultOk: personaScopeTarget === "workspace"
              ? "工作区「" + workspaceTargetPath + "」的默认人设卡已保存为「" + persona + "」；该工作区下没有会话专属卡时用它。"
              : "工作区默认人设卡已保存为「" + persona + "」；下一轮对话按选卡优先级解析（会话专属卡 > 工作区路径 > 默认卡）。"
          });
        } catch (e) {
          setPersonaUi({ defaultBusy: false, defaultError: { code: (e && e.code) || "shiori/ui-persona", message: "保存失败：" + ((e && e.message) || String(e)) + causeNoteOf(e) } });
        }
      };
      // 一次写入尝试：每次都重读最新快照再算 next（CAS 重试不吃旧列表）。
      // 只 set sessionPersonas 一个键，其余配置键原样保留（评审 B 硬约束）。
      var personaWriteAttempt = async function (personaValue) {
        var scope = props.dsh && typeof props.dsh.configScope === "function" ? props.dsh.configScope() : undefined;
        if (!scope || typeof scope.mutate !== "function" || typeof scope.getSnapshot !== "function") {
          var err = new Error("设置命名空间不可用（configForms 缺席），无法切换人设卡。");
          err.code = "shiori/ui-unsupported";
          throw err;
        }
        var snapshot = scope.getSnapshot();
        var value = snapshot && snapshot.status === "ready" && snapshot.value && typeof snapshot.value === "object"
          ? snapshot.value : null;
        if (!value) {
          var err2 = new Error("设置快照不可用（status=" + String(snapshot && snapshot.status) + "）。");
          err2.code = "shiori/ui-scope";
          throw err2;
        }
        var sid = String(sessionId);
        var current = Array.isArray(value.sessionPersonas) ? value.sessionPersonas : [];
        var index = -1;
        for (var i = 0; i < current.length; i++) {
          if (current[i] && String(current[i].sessionId) === sid) { index = i; break; }
        }
        // 条目只许 {sessionId, persona} 两键（config 严格拒绝未知键）；清卡=persona
        // 写 null、保留条目（评审 B：避免并发写丢行）。
        var entry = { sessionId: sid, persona: personaValue };
        var next = current.slice();
        if (index >= 0) next[index] = entry;
        else next.push(entry);
        return scope.mutate([{ op: "set", path: ["sessionPersonas"], value: next }], snapshot.revision);
      };
      // 写入 + 一次 CAS 重试：revision 冲突（mutate 返回 false 或抛错）重读快照重试
      // 一次，仍失败把错误原文亮出来提示用户重试，绝不强行覆盖（评审 B/D）。
      // options.keepViewToken：调用方自己负责刷新 SoulTab 正文时不递增 viewToken，
      // 避免壳层再触发一次 load（#40949b 双取数收敛）。
      var personaWrite = async function (personaValue, isClear, options) {
        setPersonaUi({ busy: true, error: null, switched: false }); // 新一次写入先清上一轮提示
        try {
          // B1：与 enableSave 同口径——mutate 恰好 ≤2 次（首次结果 !==true 才
          // 重试一次，重读快照换 fence），第二次的原始错误文本拼进 conflict
          // message，绝不第三次调用。P1#6：重试骨架改走公共 casMutate，
          // conflict 文案 / code / cause 与原实现逐字等价。
          await casMutate(function () { return personaWriteAttempt(personaValue); }, "shiori/ui-persona-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），已重试一次仍未成功；请点「切换」再试一次。"
              + (ctx.lastError && ctx.lastError.message ? "（最近错误：" + ctx.lastError.message + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(personaScopeRead()); } });
          // 「记忆已随人设卡切换」提示：组件内状态，只出一次（评审 D：不落 localStorage）；
          // 切会话时探测 effect 重写 availability，提示随之复位。
          // viewToken 自增：壳条切换人设卡成功后，SoulTab 的加载 effect 依赖它，
          // 重新 getMemoryView 让编辑器跟着换成新卡。#40949b 收敛约定：页内
          // 「正在编辑」选择器换卡时传 keepViewToken——该路径在 onSwitchPersona
          // 返回后自己 await load() 一次，壳层不再重复触发（同一动作只取数一次）。
          var nextPersonaUi = { switched: true, open: false, busy: false };
          if (!(options && options.keepViewToken)) {
            nextPersonaUi.viewToken = (Number(personaUi.viewToken) || 0) + 1;
          }
          setPersonaUi(nextPersonaUi);
          // 成功后刷一次 getStatus，让壳条按钮的当前卡名回显跟上（评审 C）。
          props.dsh.call("getStatus", sessionId, {}).then(function (status) {
            if (status && typeof status === "object") setModeStatus(status);
          }, function () { /* 回显刷新失败不打断：下一轮探测会再拉 */ });
          return { ok: true };
        } catch (e) {
          // 失败把错误原文显示出来，不许静默吞掉（评审 C）；cause 存在时追
          // 加「（原因：…）」（B2）。同时把结构化错误返回给调用方（SoulTab 的
          // 「正在编辑」选择器据 result.ok=false + error 渲染 ErrorBox）。
          var failure = { code: (e && e.code) || "shiori/ui-persona", message: (isClear ? "清除专属卡失败：" : "切换失败：") + ((e && e.message) || String(e)) + causeNoteOf(e) };
          setPersonaUi({ busy: false, error: failure });
          return { ok: false, error: failure };
        }
      };
      // 切卡：输入框 trim，空串直接拒并提示「卡名不能为空」（评审 C）。
      var personaSwitch = function () {
        var persona = String(personaDraft ?? "").trim();
        if (persona === "") {
          setPersonaUi({ error: { code: "shiori/ui-persona-empty", message: "卡名不能为空。" } });
          return;
        }
        personaWrite(persona, false);
      };
      // 清掉本会话专属卡：persona 写 null（保留条目），解析回落工作区默认链。
      var personaClear = function () {
        personaWrite(null, true);
      };
      var mode = modeStatus && typeof modeStatus.mode === "string" ? modeStatus.mode : null;
      // F7 只读态：来自 getStatus.diagnostics.readonly（guard.status()；
      // inert/shadow/未 start 时为 null）。writable===false 才算只读（黄条判据）。
      var readonlyInfo = modeStatus && modeStatus.diagnostics && typeof modeStatus.diagnostics === "object" && !Array.isArray(modeStatus.diagnostics)
        ? modeStatus.diagnostics.readonly : null;
      var readonlyNow = Boolean(readonlyInfo && readonlyInfo.writable === false);
      // 黄条自动消失：只在已知只读态时轮询 getStatus（拍板：8 秒；setTimeout
      // 递归防请求堆积；document.hidden 暂停，重新可见立刻拉一次）。恢复正常
      // （writable 回 true）立即停止，不常驻轮询。
      useEffect(function () {
        if (!sessionId || !readonlyNow) return undefined;
        var stopped = false;
        var timer = null;
        var hidden = function () { return typeof document !== "undefined" && document.hidden === true; };
        var schedule = function () {
          if (stopped) return;
          timer = setTimeout(function () {
            if (stopped) return;
            if (hidden()) { schedule(); return; }
            props.dsh.call("getStatus", sessionId, {}).then(function (status) {
              if (stopped) return;
              if (status && typeof status === "object") setModeStatus(status);
              var next = status && status.diagnostics && typeof status.diagnostics === "object" && !Array.isArray(status.diagnostics)
                ? status.diagnostics.readonly : null;
              if (next && next.writable === false) schedule(); // 仍只读：下一轮
              // 恢复可写：setModeStatus 已让 readonlyNow 翻 false → effect 清理停轮询
            }, function () { if (!stopped) schedule(); }); // 单次失败静默，下一轮重试
          }, 8000);
        };
        var onVisibility = function () {
          if (hidden()) return;
          if (timer !== null) { clearTimeout(timer); timer = null; }
          props.dsh.call("getStatus", sessionId, {}).then(function (status) {
            if (stopped || !status || typeof status !== "object") return;
            setModeStatus(status);
          }, function () { /* 静默 */ });
        };
        schedule();
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("visibilitychange", onVisibility);
        }
        return function () {
          stopped = true;
          if (timer !== null) clearTimeout(timer);
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
            document.removeEventListener("visibilitychange", onVisibility);
          }
        };
      }, [sessionId, readonlyNow]);
      var sessionBlocked = Boolean(availability && availability.blocked && availability.sessionId === sessionId);
      var sessionProbing = Boolean(availability && availability.probing);
      var hintLines = [];
      if (availability && availability.probeError) hintLines.push(sessionUnavailableText(availability.probeError));
      if (availability && availability.error) hintLines.push(sessionUnavailableText(availability.error));
      if (availability && availability.skipped > 0) hintLines.push("已跳过 " + availability.skipped + " 个宿主不可用的会话。");
      var sessionHint = sessionProbing
        ? h("div", { className: "dshi_hint" }, "正在探测会话可用性…")
        : hintLines.length > 0
          ? h("div", { className: "dshi_hint" },
              hintLines.join(" "),
              h("button", { className: "dshi_btn", style: { marginLeft: 8 }, onClick: retryProbe }, "刷新"))
          : null;
      // 工作区 → 会话 反查表：宿主 session 列表不带 workspaceId，用 workspaces 快照的
      // sessionIds 补上，才能「先选工作区、再选会话」。
      var workspaceOptions = Array.isArray(workspaces) ? workspaces : [];
      var workspaceOfSession = {};
      for (var wi = 0; wi < workspaceOptions.length; wi++) {
        var wsItem = workspaceOptions[wi];
        var wsIds = Array.isArray(wsItem.sessionIds) ? wsItem.sessionIds : [];
        for (var wj = 0; wj < wsIds.length; wj++) workspaceOfSession[String(wsIds[wj])] = wsItem.workspaceId;
      }
      // 每个工作区里「当前列表可见」的会话数（会话列表没拿到时不显示计数，避免写 0）。
      var workspaceSessionCount = {};
      var haveSessions = Array.isArray(sessions);
      if (haveSessions) {
        for (var ci = 0; ci < sessions.length; ci++) {
          var ownerWs = workspaceOfSession[String(sessions[ci].sessionId)];
          if (ownerWs !== undefined) workspaceSessionCount[ownerWs] = (workspaceSessionCount[ownerWs] || 0) + 1;
        }
      }
      // 会话下拉的可见项：选了工作区就只列该工作区的会话；当前会话始终保留，
      // 否则切工作区后选中项会从下拉里消失，看起来像「会话丢了」。
      var visibleSessions = haveSessions ? sessions : [];
      if (workspaceId !== "") {
        var filteredSessions = [];
        for (var vi = 0; vi < visibleSessions.length; vi++) {
          var visibleOne = visibleSessions[vi];
          var visibleId = String(visibleOne.sessionId !== undefined && visibleOne.sessionId !== null ? visibleOne.sessionId : "");
          if (workspaceOfSession[visibleId] === workspaceId || (sessionId !== "" && visibleId === sessionId)) filteredSessions.push(visibleOne);
        }
        visibleSessions = filteredSessions;
      }
      // S2：main 槽位全屏模式——slots.register 的 inject 下发 workbench:true 时，
      // 根容器追加 scope class（.dshi_rootMain，见 shiori.css 末尾）并标 data-main。
      // 详情页 plugins.bundle.config 槽位没有该 prop，布局保持 860px 窄卡片不回归。
      var workbench = !!props.workbench;
      // U8 壳条：工作区/会话选择器、工作区默认卡与 tab 栏包进 .dshi_sticky 容器。
      // S2-4：壳条不吸顶（见 CSS 注释：嵌套滚动容器下 sticky 会遮挡内容），只作为
      // 一块不透明底 + 底边线的普通布局块；提示行留在壳条之后。
      // data-main 只在 workbench 模式输出（详情页根不挂该属性）。
      var rootProps = { className: workbench ? "dshi_root dshi_rootMain" : "dshi_root" };
      if (workbench) rootProps["data-main"] = "true";
      var workspaceControl = workspaceOptions.length > 0
              ? h("label", { className: "dshi_label" }, "工作区（先选工作区，再选会话）",
                  h("select", {
                    className: "dshi_select",
                    value: workspaceId,
                    onChange: function (event) {
                      setWorkspaceId(event.target.value);
                      // 切工作区后范围选择复位成「跟随工作区」：选了具体工作区就默认存到
                      // 该工作区，避免上一次的显式选择（尤其 all）继续生效误导用户。
                      setPersonaUi({ scopeTarget: null, defaultDraft: null, defaultOk: "", defaultError: null });
                    }
                  },
                    h("option", { value: "" }, "— 全部工作区（不按工作区设卡）—"),
                    workspaceOptions.map(function (item) {
                      var count = workspaceSessionCount[item.workspaceId];
                      var label = count !== undefined ? item.title + "（" + count + " 个会话）" : item.title;
                      return h("option", { key: item.workspaceId, value: item.workspaceId, title: item.path || item.workspaceId }, label);
                    })))
              : null;
      var sessionControl = h("label", { className: "dshi_label" }, modeStatus?.diagnostics?.directoryVersion ? "选择对话" : "会话（宿主解析，owner 授权）",
              sessions === null || sessions === undefined
                ? h("input", { className: "dshi_input", placeholder: "session id", value: sessionId || manual, onChange: function (event) { setManual(event.target.value); setSessionId(event.target.value); } })
                : h("select", {
                    className: "dshi_select",
                    value: sessionId,
                    onChange: function (event) { setSessionId(event.target.value); }
                  },
                    h("option", { value: "" }, "— 选择会话 —"),
                    visibleSessions.map(function (item) {
                      var id = String(item.sessionId ?? item.id ?? "");
                      // 有标题显示标题（超长截断），无标题回退 sessionId；
                      // option 的 title 属性放完整 sessionId，便于悬停排查。
                      return h("option", { key: id, value: id, title: id }, sessionOptionLabel(item));
                    })));
      var cardControl = h("button", {
              className: "dshi_btn",
              "data-role": "persona-card-btn",
              disabled: sessionId === "",
              title: "当前记忆卡：" + personaScopeNow + "（点击切换，下一轮对话生效）",
              onClick: function () {
                // 再展开时复位上一轮的「已切换」提示与错误（评审 attempt-3 非阻塞：
                // switched 提示不复位会一直挂着）。
                setPersonaUi({ open: !personaCardOpen, draft: personaScopeNow === "global" ? "" : personaScopeNow, error: null, switched: false });
              }
            }, h("span", { className: "dshi_personaName" }, (modeStatus?.diagnostics?.directoryVersion ? "切换人设 · " : "记忆卡：") + personaScopeNow));
      var defaultControl = h("label", {
              className: "dshi_label dshi_personaDefault",
              "data-role": "default-persona",
              title: personaScopeTarget === "workspace"
                ? "只在当前工作区生效（workspacePersonas，服务端按路径最长前缀解析）"
                : "所有工作区共用的兜底卡（defaultPersona）"
            },
              h("span", { className: "dshi_row" },
                h("select", {
                  className: "dshi_select",
                  "data-role": "default-persona-scope",
                  value: personaScopeTarget,
                  disabled: workspaceTargetPath === "",
                  title: workspaceTargetPath === "" ? "先在左侧选定一个工作区，才能按工作区设卡" : "这张默认卡的生效范围",
                  onChange: function (event) {
                    setPersonaUi({ scopeTarget: String(event.target.value ?? "all"), defaultDraft: null, defaultOk: "", defaultError: null });
                  }
                },
                  h("option", { value: "all", "data-role": "persona-scope-option" }, "所有工作区（默认卡）"),
                  h("option", { value: "workspace", "data-role": "persona-scope-option" }, "仅当前工作区")),
                h("span", {
                  title: personaScopeTarget === "workspace"
                    ? "写入 workspacePersonas，服务端按工作区路径最长前缀解析"
                    : "写入 defaultPersona，所有工作区共用的兜底卡"
                },
                  personaScopeTarget === "workspace" && workspaceTargetPath !== ""
                    ? "当前工作区的默认人设卡"
                    : "所有工作区共用的默认人设卡")),
              // 卡名控件 + 保存按钮包进同一条内层行：两者始终同一水平线，窄屏
              // 换行时按钮跟着自己的输入框一起走（13-5 修「按钮错半行 / 飘到行外」）。
              // 有候选 → 下拉直接点选（末尾留一个「自定义」出口，选中换手输框）；
              // 没候选 → 直接手输。早前纯 select 只有一张卡时把手输锁死（实机反馈
              // 「ctrl+a 输入预设名立刻被回弹」），datalist 又没有可点的下拉感，两头都
              // 不满足。这个形态两种都能走。
              h("div", { className: "dshi_personaDefaultRow" },
                defaultPersonaCustom
                  ? h("input", {
                      className: "dshi_input",
                      "data-role": "default-persona-input",
                      value: workspacePersonaValue,
                      placeholder: "手输卡名（如 amber）",
                      autoComplete: "off",
                      onChange: function (event) { setPersonaUi({ defaultDraft: event.target.value }); }
                    })
                  : h("select", {
                      className: "dshi_select",
                      "data-role": "default-persona-select",
                      value: workspacePersonaValue,
                      onChange: function (event) {
                        var picked = String(event.target.value ?? "");
                        if (picked === CUSTOM_PERSONA_OPTION) {
                          setPersonaUi({ defaultCustom: true, defaultDraft: "" });
                          return;
                        }
                        setPersonaUi({ defaultCustom: false, defaultDraft: picked });
                      }
                    },
                      workspacePersonaOptionList.map(function (name) {
                        return h("option", { key: name, value: name }, name);
                      }),
                      h("option", { key: CUSTOM_PERSONA_OPTION, value: CUSTOM_PERSONA_OPTION }, "自定义（手输卡名）")),
                h("button", {
                  className: "dshi_btn",
                  "data-role": "default-persona-save",
                  disabled: defaultPersonaBusy || !workspacePersonaScope,
                  onClick: saveWorkspacePersona
                }, defaultPersonaBusy ? "保存中…" : "保存默认卡")));
      var controls = h("div", { className: "dshi_selectorRow", "data-role": "selector-row" },
        workspaceControl, sessionControl, cardControl, defaultControl);
      var cardForm =
          // 选卡行（展开时）：输入卡名即切（scope 名 = persona 名，切卡=换整套记忆）；
          // 「清除专属卡」把本会话条目的 persona 写成 null（回落默认解析链）。
          personaCardOpen && sessionId !== "" ? h("div", { className: "dshi_personaRow", "data-role": "persona-card-row" },
            h("label", { className: "dshi_label" }, "切换到卡名（切卡即换整套记忆，下一轮对话生效；老会话内容留在原 scope）",
              personaCardCustom
                ? h("input", {
                    className: "dshi_input",
                    value: personaDraft,
                    placeholder: "手输卡名（如 amber）",
                    onChange: function (event) { setPersonaUi({ draft: event.target.value }); }
                  })
                : h("select", {
                    className: "dshi_select",
                    value: personaDraft,
                    onChange: function (event) {
                      var picked = String(event.target.value ?? "");
                      if (picked === CUSTOM_PERSONA_OPTION) {
                        setPersonaUi({ cardCustom: true, draft: "" });
                        return;
                      }
                      setPersonaUi({ cardCustom: false, draft: picked });
                    }
                  },
                    personaDraft === "" ? h("option", { key: "__unset", value: "" }, "请选择卡名") : null,
                    personaSelectValues(personaCardOptions, personaDraft).map(function (name) {
                      return h("option", { key: name, value: name }, name);
                    }),
                    h("option", { key: CUSTOM_PERSONA_OPTION, value: CUSTOM_PERSONA_OPTION }, "自定义（手输卡名）"))),
            h("button", { className: "dshi_btn dshi_btnPrimary", disabled: personaBusy, onClick: personaSwitch }, personaBusy ? "切换中…" : "切换"),
            h("button", {
              className: "dshi_btn", disabled: personaBusy,
              title: "清掉本会话的专属卡（条目保留、persona 置 null），回落工作区默认卡解析",
              onClick: personaClear
            }, "清除专属卡"),
            h("button", { className: "dshi_btn", disabled: personaBusy, onClick: function () { setPersonaUi({ open: false }); } }, "取消"),
            personaError ? ErrorBox(personaError) : null) : null;
      const useLibrary = modeStatus?.diagnostics?.directoryVersion && mode === "active" && !sessionBlocked && sessionId;
      var classicBody = h(fragment, null,
        // S2-3：工作区默认卡的结果提示放在壳条之外（壳条保持纯选择器，不塞提示行）。
        defaultPersonaOk ? h("div", { className: "dshi_ok", "data-role": "default-persona-ok" }, defaultPersonaOk) : null,
        defaultPersonaError ? ErrorBox(defaultPersonaError) : null,
        // S4 切卡提示：组件内状态，一次写入成功只出现一条（评审 D：不落 localStorage）。
        personaSwitched ? h("div", { className: "dshi_ok", "data-role": "persona-switched" }, "记忆已随人设卡切换") : null,
        // 只有确定失败（null）才提示；undefined=首帧结果未出，不误报「不可用」。
        sessions === null
          ? h("div", { className: "dshi_hint" },
              "宿主 session 列表不可用（remote.session 服务未挂载）；请手动输入 session id。",
              h("button", {
                className: "dshi_btn",
                style: { marginLeft: 8 },
                disabled: Boolean(availability && availability.probing),
                onClick: retryProbe
              }, "刷新"))
          : null,
        // 会话下拉下方的一行提示：自动跳过的原因 / 跳过数量 / 当前会话被判定不可用。
        sessionHint,
        workspaceId !== "" && haveSessions && visibleSessions.length === 0
          ? h("div", { className: "dshi_hint" }, "该工作区下没有可显示的会话，切到「全部工作区」看看。")
          : null,
        sessionProbing
          ? h("div", { className: "dshi_loading" }, "正在探测会话可用性…")
          : sessionId === ""
            ? h("div", { className: "dshi_hint" }, availability && availability.done && availability.skipped > 0
                ? "未选择会话：已尝试的会话均被宿主判定为不可用。换一个会话、稍后点上方「刷新」重试，或手动输入会话 id。选择或输入会话后展示（状态/记忆/图谱/候选均按该会话的可信 scope 解析）。"
                : "未选择会话。选择或输入会话后展示（状态/记忆/图谱/候选均按该会话的可信 scope 解析）。")
            : sessionBlocked
              ? h("div", { className: "dshi_hint" }, "当前会话被宿主标记为不可用，已暂停对该会话的数据请求。换一个会话，或点上方「刷新」强制重试。")
                : h(fragment, null,
                  // 概览（overview，承接原状态页的只读部分；status 为旧 id 别名）。
                  // 0.5-13-4 评审口径：概览页只读——能力标签 / 水位条 / 健康状况 /
                  // 冷热分布 / 技术细节；一切写操作（整理向导、启用、auto 三档、评估、
                  // 执行、撤销、危险操作）全部落在「专题整理」页。
                  activeTab === "overview" && !useLibrary ? h(StatusTab, { dsh: props.dsh, sessionId: sessionId, view: "overview", onSessionUnavailable: noteSessionUnavailable }) : null,
                  activeTab === "budgets" ? h(BudgetsTab, {
                    dsh: props.dsh, sessionId: sessionId, notifyRestart: notifyRestart,
                    continuous: !!modeStatus?.diagnostics?.suggestionsVersion, readOnly: readonlyNow,
                    refreshStatus: function (next) {
                      setModeStatus(previous => previous === modeStatus ? next : previous);
                    }, onSessionUnavailable: noteSessionUnavailable
                  }) : null,
                  // 数据 tab（专题记忆/闪回/专题整理/人设与核心/投递体检/最近变更）：
                  // 模式探测中或非 active 时以占位替代，不发数据请求。
                  activeTab !== "overview" && activeTab !== "budgets" && modeStatus === undefined
                    ? h("div", { className: "dshi_loading" }, "能力探测中…") : null,
                  activeTab !== "overview" && activeTab !== "budgets" && modeStatus !== undefined && mode !== "active"
                    ? ModePlaceholder(mode) : null,
                  // 专题记忆 = 专题索引（旧 id memory 走别名落在这里）。L0/L1 编辑段
                  // 已并入「人设与核心」页；本页不再挂载记忆内容编辑（13-5 收口）。
                  activeTab === "topics" && (modeStatus === null || mode === "active")
                    ? h("div", { "data-role": "topic-view", key: "topic-view" },
                        h("div", { "data-role": "topic-view-index" },
                          h(TopicsTab, { dsh: props.dsh, sessionId: sessionId, onSessionUnavailable: noteSessionUnavailable, readOnly: readonlyNow, focusTarget: jumpRef.current && jumpRef.current.tab === "topics" ? jumpRef.current : null })))
                    : null,
                  // 闪回 = 原「闪回图谱」+「闪回命中」同页两段（图谱 + 最近命中）。
                  // 旧 id graph 走别名落在这里。
                  activeTab === "flashbacks" && (modeStatus === null || mode === "active")
                    ? h("div", { "data-role": "flashback-view", key: "flashback-view" },
                        h("div", { "data-role": "flashback-view-graph" },
                          h(GraphTab, { dsh: props.dsh, sessionId: sessionId, onSessionUnavailable: noteSessionUnavailable, readOnly: readonlyNow, focusTarget: jumpRef.current && (jumpRef.current.tab === "graph" || jumpRef.current.tab === "flashbacks") ? jumpRef.current : null })),
                        h("div", { "data-role": "flashback-view-hits" },
                          h(FlashbacksTab, { dsh: props.dsh, sessionId: sessionId, onSessionUnavailable: noteSessionUnavailable, readOnly: readonlyNow })))
                    : null,
                  // 专题整理（原「遗忘」）：页内二级页签——「记忆整理」= 启用卡 /
                  // 整理向导 / auto 卡 / 危险操作（StatusTab view="organize"）；「候选
                  // 审阅与执行」= 队列 / 候选 / 归档 / 分组。
                  activeTab === "candidates" && !modeStatus?.diagnostics?.suggestionsVersion && (modeStatus === null || mode === "active") ? h(CandidatesTab, { dsh: props.dsh, sessionId: sessionId, onSessionUnavailable: noteSessionUnavailable, readOnly: readonlyNow }) : null,
                  // 人设与核心（新页）：编辑 / 每轮注入顺序两张卡（选卡 13-5 已并入壳条）。
                  (activeTab === "soul" || activeTab === "core") && (modeStatus === null || mode === "active")
                    ? h(SoulTab, {
                      key: activeTab + sessionId, kind: activeTab === "core" ? "l1" : "l0", modern: !!modeStatus?.diagnostics?.directoryVersion,
                      dsh: props.dsh,
                      sessionId: sessionId,
                      onSessionUnavailable: noteSessionUnavailable,
                      readOnly: readonlyNow,
                      // 壳条切卡成功后 viewToken 自增 → 本页重取 getMemoryView（壳条发起的那条路径）。
                      refreshToken: Number(personaUi.viewToken) || 0,
                      // 「正在编辑」换卡复用壳层同一条 personaWrite 链路（写本会话
                      // sessionPersonas 单键，CAS 重试一次）；keepViewToken 让壳层
                      // 不再自增令牌——页内 switchEditingPersona 成功后自己 load()
                      // 一次，换卡只取数一次（#40949b）。返回 {ok,error} 供页内反馈。
                      onSwitchPersona: function (name) { return personaWrite(name, false, { keepViewToken: true }); }
                    }) : null,
                  // 0.5-4D：投递体检（数据源 getStatus.diagnostics.delivery；页面无写操作按钮）。
                  activeTab === "delivery" && (modeStatus === null || mode === "active") ? h(DeliveryCheckupTab, { modern:!!modeStatus?.diagnostics?.cards, dsh: props.dsh, sessionId: sessionId, onSessionUnavailable: noteSessionUnavailable }) : null,
                  // key=sessionId：切会话整组件重挂，分页/批缓存状态一并归零
                  //（评审 attempt-3 阻塞 A 的宿主侧兜底；stub 直渲 tab 不走此路径）。
                  activeTab === "timeline" && (modeStatus === null || mode === "active") ? h(TimelineTab, {
                    key: sessionId,
                    dsh: props.dsh,
                    sessionId: sessionId,
                    onSessionUnavailable: noteSessionUnavailable,
                    onJump: jumpFromTimeline,
                    // 最近变更页的「整理执行 + 设置审计」合并流：由壳层加载后注入，
                    // 保持 TimelineTab 直挂测试零额外 RPC。任一审计 RPC 失败必须
                    // 原样 reject——消费端把 rejection 渲染成「审计暂不可读」错误行
                    //（#46e4bd：不再 catch 吞错成 null，那会让失败区块静默消失，
                    // 用户分不清「没数据」还是「读失败」）。
                    // #7b8fc0 ①：两路改用 allSettled 一起等，两路同时失败时把
                    // 各自原因聚合成一条错误（errors 数组逐条渲染）；Promise.all
                    // 只保留第一个 rejection，第二路失败原因对用户不可见。
                    loadOrgStream: function (sid) {
                      var orgSources = ["温度设置", "整理执行"];
                      return Promise.allSettled([
                        props.dsh.call("getTemperatureSettings", sid, {}),
                        props.dsh.call("getAutoStatus", sid, {})
                      ]).then(function (settled) {
                        var values = [];
                        var failures = [];
                        for (var si = 0; si < settled.length; si += 1) {
                          if (settled[si] && settled[si].status === "fulfilled") {
                            values[si] = settled[si].value;
                          } else {
                            failures.push({ source: orgSources[si], error: settled[si] && settled[si].reason });
                          }
                        }
                        if (failures.length === 0) return values;
                        // 单路失败维持既有语义：原错误原样 reject（code 不变）。
                        // #a86f55：reject(undefined) 时兜一个带来源名的 Error——
                        // 否则消费端 orgStream.error 为假值会判成「没数据」，错误行
                        // 与整卡一起消失（标题也不再标「读取失败」）。
                        if (failures.length === 1) {
                          throw failures[0].error ?? new Error(failures[0].source + "：读取失败");
                        }
                        var combined = new Error("温度设置与整理执行两路数据均读取失败："
                          + failures.map(function (fail) {
                            var failErr = fail.error != null ? fail.error : fail;
                            return fail.source + "：" + String(failErr && failErr.message ? failErr.message : failErr);
                          }).join("；"));
                        combined.code = "shiori/org-stream";
                        combined.errors = failures;
                        throw combined;
                      });
                    }
                  }) : null));
      // 能力探测完成前不要挂载旧导航或发起旧页请求。空会话及失败仍可进入恢复入口。
      if (modeStatus === undefined && !sessionBlocked && (sessionId || sessions === undefined || sessionProbing)) {
        return h("div", { ...rootProps, className: rootProps.className + " si-root", role: "status",
          "data-theme": typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" },
          h("small", { style: { padding: 18 } }, "正在打开 Shiori…"));
      }
      if (useLibrary) {
        return h(Library, {
          hostMode: props.hostMode, v07Context: props.v07Context, legacy06: props.legacy06,
          dsh: props.dsh, status: modeStatus, sessionId, workspaceId, workbench, activeTab, setTab,
          workspaceTargetPath, settingsProps:{dsh:props.dsh,sessionId,notifyRestart,continuous:true,readOnly:readonlyNow,
            refreshStatus:setModeStatus,onSessionUnavailable:noteSessionUnavailable},
          sessionControl, cardControl, defaultControl, cardForm, classicBody, scope: personaScopeNow, readOnly: readonlyNow, readonlyInfo,
          workspaceOptions, workspaceOfSession, haveSessions, sessions: haveSessions ? sessions : [],
          busy: sessionProbing || availability.sessionId !== sessionId,
          focus: jumpRef.current, onSessionUnavailable: noteSessionUnavailable,
          pickWorkspace: function (id, sid) {
            setWorkspaceId(id);
            setPersonaUi({ scopeTarget: null, defaultDraft: null, defaultOk: "", defaultError: null });
            if (sid) setSessionId(sid);
          },
          refreshStatus: setModeStatus
        });
      }
      return h("div", rootProps,
        h("div", { className: "dshi_sticky" },
          // F7 黄条：只读态横幅（非报错、非红色；恢复写后随轮询自动消失）。
          readonlyNow ? h("div", { className: "dshi_roBanner", "data-role": "readonly-banner" }, readonlyBannerText(readonlyInfo)) : null,
          // S2-3：选择器统一成一条水平行（窄屏 flex-wrap 换行）：
          // 选工作区 / 选会话 / 记忆卡按钮 / 工作区默认卡（S2-3 从预算页搬来）。
          controls, cardForm,
          h("div", { className: "dshi_tabs" }, TABS.map(function (entry) {
            return h("button", {
              key: entry.id,
              // U8 tab 图标：CSS mask 内联 SVG（dshi_tabIco-<id>，见 var CSS 尾部），
              // 纯装饰伪元素、不进按钮子节点——label 文本仍是唯一 children，
              // 既有标签断言与 DOM 形状零改动。
              className: "dshi_tab dshi_tabIco dshi_tabIco-" + entry.id + (activeTab === entry.id ? " dshi_tabOn" : ""),
              onClick: function () { setTab(entry.id); }
            }, entry.label);
          }))),
        mode==="active" && modeStatus && !modeStatus.diagnostics?.directoryVersion && activeTab==="topics" ?
          h("div",{className:"dshi_hint"},"当前服务端未提供新版目录接口，手动归组需升级或重新加载插件。") : null,
        classicBody);
    }

    // ── F2 消息底部按钮（conversation.chat.assistant-actions 插槽，5D 重做）──
    // 参考 @deepseek-ai/dsh-client-ui-message-feedback（0.2.1-rc.4）的注册形态：
    // ctx.slots.inject(name, () => ctx.slots.register({name, id, order, inject}, Component))。
    // 关联精度（0.5-5D，§11.5 第 1 条）：5C 约定 getGraph 的 deliveries[] 投影
    // sourceMessageId（与 recordPending 同源，字段名已定死）。匹配口径分两类：
    //   ① 投递记录带 sourceMessageId（新记录）→ 只与宿主给的 assistant 消息 id
    //      （props.messageId）精确匹配——同一次投递只出现在它来源的那条消息下，
    //      不再在会话所有消息下重复出现；
    //   ② 投递记录不带 sourceMessageId（旧记录，5C 未合并/历史账本），或宿主没给
    //      messageId（无法精确归因）→ 回落「本会话最近一次投递（限 10 分钟内）」
    //      的近似口径，浮层如实标注，绝不假装精确到具体消息。
    // 两类并存时精确命中优先。
    var DELIVERY_RECENCY_MS = 10 * 60 * 1000;
    var FLASHBACK_SOURCE_TEXT = { seed: "种子", related: "一跳关联", semantic: "语义补位" };
    // 匹配「当前这条 assistant 消息」的投递：新记录按 sourceMessageId 精确匹配，
    // 旧记录按 10 分钟窗口回落；精确命中优先于窗口近似。
    function flashbackDeliveryFor(graph, sessionId, nowMs, messageId) {
      var deliveries = graph && Array.isArray(graph.deliveries) ? graph.deliveries : [];
      var precise = null;
      var preciseAt = NaN;
      var windowed = null;
      var windowedAt = NaN;
      for (var i = 0; i < deliveries.length; i++) {
        var entry = deliveries[i];
        if (!entry || typeof entry !== "object") continue;
        if (entry.sessionId !== sessionId) continue;
        var at = typeof entry.at === "string" ? Date.parse(entry.at) : NaN;
        var attributable = typeof entry.sourceMessageId === "string" && entry.sourceMessageId !== ""
          && typeof messageId === "string" && messageId !== "";
        if (attributable) {
          // 新记录：只认来源消息；别的消息不显示它（同一次投递不再重复出现）。
          if (entry.sourceMessageId !== messageId) continue;
          if (precise === null || (Number.isFinite(at) && (!Number.isFinite(preciseAt) || at > preciseAt))) {
            precise = entry;
            preciseAt = Number.isFinite(at) ? at : preciseAt;
          }
          continue;
        }
        // 旧记录 / 无法归因：10 分钟窗口近似（窗口外不显示；时钟偏移按绝对值判）。
        if (!Number.isFinite(at)) continue;
        if (nowMs - at > DELIVERY_RECENCY_MS || at - nowMs > DELIVERY_RECENCY_MS) continue;
        if (windowed === null || at > windowedAt) { windowed = entry; windowedAt = at; }
      }
      return precise !== null ? precise : windowed;
    }
    // 跨组件跳转总线（最小可用）：聊天侧消息按钮把 sparkId push 进来，面板
    // ShioriSection 用 setHandler 接住并走既有 jumpFromTimeline 链路（切图谱页
    // 并选中节点）。单 handler 覆盖语义——重复 setHandler 只替换不叠加（合成
    // stub 不比较 effect deps，effect 重跑不会把监听器翻倍）；无 handler 时
    // push 是无害空转。
    function createJumpBus() {
      var handler = null;
      return {
        push: function (type, id) {
          if (!handler) return;
          try { handler(type, id); } catch { /* 面板侧消费出错不反噬聊天侧 */ }
        },
        setHandler: function (fn) {
          handler = typeof fn === "function" ? fn : null;
          return function () {
            if (handler === fn) handler = null;
          };
        },
      };
    }
    // 摘要一行：折叠空白 + 截断（浮层卡片里的「摘要一行」口径）。
    function flashbackOneLine(text, max) {
      var collapsed = String(text ?? "").replace(/\s+/g, " ").trim();
      var limit = typeof max === "number" && max > 0 ? max : 60;
      return collapsed.length > limit ? collapsed.slice(0, limit) + "…" : collapsed;
    }
    // 语义相似分显示：cosine 保留两位小数；非有限数不显示。
    function flashbackScoreText(score) {
      return typeof score === "number" && Number.isFinite(score) ? Number(score).toFixed(2) : null;
    }
    // F2 线稿图标：viewBox 24 / stroke currentColor / 1.75 / round，参数与侧边栏
    // ShioriIcon 同一套（配色沿用侧边栏描边纪律）；图形取「历史/回溯」意象。
    function FlashbackIcon(props) {
      var size = typeof props.size === "number" && props.size > 0 ? props.size : 16;
      return h("svg", {
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.75,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
        focusable: false,
      },
        h("path", { d: "M3 12a9 9 0 1 0 2.64-6.36L3 8" }),
        h("path", { d: "M3 3v5h5" }),
        h("path", { d: "M12 7v5l4 2" }));
    }
    // 浮层尺寸唯一事实来源。样式纪律（0.5-5D）：全部 React 内联 style，不依赖
    // className 注入——已知缺陷正是 .dshi_fbPop 的 className 样式在该插槽里没
    // 作用到 DOM，浮层（absolute 版本）参与布局把按钮顶到上一行；改 position:fixed
    // + getBoundingClientRect 后彻底脱离宿主容器布局。client/shiori.css 与内嵌
    // CSS 里的 .dshi_fb* 规则因此不再被组件引用（保留只为 CSS 等价测试两侧同步，
    // shiori.css 不在本单白名单内）。
    var FLASHBACK_POP_WIDTH = 320;
    var FLASHBACK_POP_MAX_HEIGHT = 320;
    var FLASHBACK_BTN_MIN_HEIGHT = "24px";
    // R2（0.5 债）：浮层背板——fixed 铺满视口、透明、zIndex 低于浮层（60）高于页面
    // 内容；点击浮层外部即落在背板上，统一走 requestClose("outside")。fixed 脱离
    // 文档流，与浮层同口径不参与合成布局模型的 offsetTop/offsetHeight。
    var FLASHBACK_BACKDROP_STYLE = {
      position: "fixed",
      zIndex: 50,
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      background: "transparent",
    };
    // R2 默认草稿探针（hasDraft 缺省时按内容检测）：扫浮层容器内 input/textarea
    // 是否带未保存内容。真实 DOM 与合成 DOM 同构（children 树 + tagName），一条
    // 实现两边通用；拿不到容器 → false。闪回浮层没有输入元素，探针恒 false。
    function flashbackPopupHasDraftInput(root) {
      if (!root || typeof root.tagName !== "string") return false;
      var stack = [root];
      while (stack.length > 0) {
        var el = stack.pop();
        if (!el || typeof el !== "object") continue;
        var tag = String(el.tagName || "").toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA") {
          var value = el.value === undefined || el.value === null ? "" : String(el.value);
          if (value !== "") return true;
        }
        var children = el.children;
        if (children && typeof children.length === "number") {
          for (var i = 0; i < children.length; i += 1) stack.push(children[i]);
        }
      }
      return false;
    }
    // R2 失焦内外判定：沿 parentNode 上溯判 relatedTarget 是否仍在浮层容器内
    // （容器内子元素间移动焦点不算失焦）。真实 DOM 与合成 DOM 都有 parentNode 链。
    function flashbackNodeInside(node, root) {
      var cur = node;
      for (var depth = 0; cur && typeof cur === "object" && depth < 32; depth += 1) {
        if (cur === root) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    // 浮层定位：按钮右缘对齐、浮层底缘悬在按钮上方 6px——旧版
    // bottom:calc(100% + 6px) 的 fixed 等价物；translateY(-100%) 不需要视口高度，
    // 沙箱与真机行为一致。ref 拿不到（react stub / 旧宿主）→ 不写定位四值，
    // 浮层停留在自然位置（布局修复不受影响：fixed 始终脱离文档流）。
    function flashbackPopupStyle(rect) {
      var style = {
        position: "fixed",
        zIndex: 60,
        width: FLASHBACK_POP_WIDTH + "px",
        maxHeight: FLASHBACK_POP_MAX_HEIGHT + "px",
        overflow: "auto",
        boxSizing: "border-box",
        border: "1px solid var(--dsw-alias-border-l2,#dce2eb)",
        borderRadius: "10px",
        background: "var(--dsw-alias-bg-layer-3,#fff)",
        color: "var(--dsw-alias-label-primary,#1f2937)",
        boxShadow: "0 10px 28px rgba(15,23,42,.20)",
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        fontSize: "12px",
        lineHeight: 1.6,
        textAlign: "left",
      };
      if (rect && Number.isFinite(rect.right) && Number.isFinite(rect.top)) {
        style.left = Math.max(8, rect.right - FLASHBACK_POP_WIDTH) + "px";
        style.top = (rect.top - 6) + "px";
        style.transform = "translateY(-100%)";
      }
      return style;
    }
    function FlashbackActions(props) {
      var openState = useState(false);
      var open = openState[0];
      var setOpen = openState[1];
      var resultState = useState(undefined); // undefined=未拉取；{delivery, matchedPrecise, nodes, error}=已拉取
      var result = resultState[0];
      var setResult = resultState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var rectState = useState(null); // 开合时按钮的 getBoundingClientRect 快照（浮层 fixed 定位）
      var rect = rectState[0];
      var feedbackDoneState = useState(null); // sparkId → "used"|"notused"；已反馈置灰防重复
      var feedbackDone = feedbackDoneState[0];
      // R2（0.5 债）：草稿确认态——有草稿的浮层在自动关闭前先要求确认，不许静默丢草稿。
      // 追加在既有槽位之后，不挪既有 useState 下标。
      var closeConfirmState = useState(false);
      var closeConfirm = closeConfirmState[0];
      var setCloseConfirm = closeConfirmState[1];
      var anchorRef = useRef(null);           // 挂按钮元素；真机由 React 接线，stub/沙箱由 harness 接线
      var popupRef = useRef(null);            // R2：挂浮层容器元素；失焦判定与默认草稿探针用
      var loadedSessionRef = useRef(null);    // 已拉过 getGraph 的会话 id（防 effect 重跑重复拉取）
      // R2 评审判据 ③：闪回浮层关闭策略显式声明（不靠「当前没人有草稿」这种隐含
      // 前提），两者分开写——
      //   OVERLAY_DISMISSIBLE：允许 ESC / 外部点击 / 失焦「自动关」（rework R2-button-
      //   not-trapped：闸门只限这三条路径；button 是用户明确意图，不过该闸门——
      //   dismissible=false 意为「只允许按钮关」，不是把按钮也锁死困住用户；
      //   本浮层无破坏性操作取 true，props 覆写仅供复用方/测试注入）。
      //   hasDraft：含未保存输入的浮层在自动关前必须先确认；默认按内容检测（扫容器
      //   内 input/textarea），本浮层没有输入元素 → 恒 false；props 覆写同理。
      var OVERLAY_DISMISSIBLE = props.overlayDismissible !== undefined ? props.overlayDismissible === true : true;
      var overlayHasDraft = typeof props.hasDraft === "function"
        ? props.hasDraft
        : function () { return flashbackPopupHasDraftInput(popupRef.current); };
      // R2 rework（R2-close-reentry）：关闭重入 guard——closeOverlay 里同步
      // trigger.focus() 在真实浏览器会同步发 focusout，popup 的 onBlur 判为移出并
      // 再次 requestClose("blur")：有草稿时确认态被重新置 true（重开浮层立刻显示
      // 「草稿未保存」），无草稿时 onClose 双发。closingRef 在关闭窗口内拦掉一切
      // 重入，toggle 重新打开时复位。合成 DOM 的 focus 是桩，必须由测试显式模拟
      // focusout 才能覆盖（ui-onboarding 新增两条）。
      var closingRef = useRef(false);
      // R2：唯一关闭入口。按钮 / ESC / 外部点击 / 失焦 / 确认关闭全部经 requestClose——
      // hasDraft 决策只在这里做（对全部路径生效，含 button），任何路径不许绕过它
      // 直接 setOpen(false)，否则漏一条就是静默丢草稿。真正关闭集中在 closeOverlay：
      // 关浮层 + 清确认态 + 焦点还原到触发元素（还原失败降级 body）+ 通知 onClose。
      var closeOverlay = function (reason) {
        if (closingRef.current) return;
        closingRef.current = true;
        setOpen(false);
        setCloseConfirm(false);
        var trigger = anchorRef.current;
        if (trigger && typeof trigger.focus === "function") {
          trigger.focus();
        } else {
          var body = typeof document !== "undefined" && document ? document.body : null;
          if (body && typeof body.focus === "function") body.focus();
        }
        if (typeof props.onClose === "function") props.onClose(reason);
      };
      var requestClose = function (reason) {
        if (closingRef.current) return;
        if (reason === "confirm-discard") { closeOverlay(reason); return; }
        if (reason === "cancel-discard") { setCloseConfirm(false); return; }
        // 草稿闸门：对所有关闭路径生效（含 button）。
        if (overlayHasDraft()) {
          setCloseConfirm(true);
          return;
        }
        // 自动关闸门只限 ESC / 外部点击 / 失焦；button 是用户明确意图，不过闸门。
        if (reason !== "button" && !OVERLAY_DISMISSIBLE) return;
        closeOverlay(reason);
      };
      var load = async function () {
        var dsh = props.dsh;
        var sessionId = typeof props.shioriSessionId === "string" ? props.shioriSessionId : "";
        if (!dsh || typeof dsh.call !== "function" || sessionId === "") {
          setResult({ delivery: null, matchedPrecise: false, nodes: [], error: "无法确定当前会话，闪回关联不可用。" });
          return;
        }
        busyState[1](true);
        try {
          var graph = await dsh.call("getGraph", sessionId, {});
          var entry = flashbackDeliveryFor(
            graph,
            sessionId,
            Date.now(),
            typeof props.messageId === "string" && props.messageId !== "" ? props.messageId : null);
          setResult({
            delivery: entry,
            // 匹配口径快照（review R2）：「精确关联」必须同时满足——宿主给了
            // messageId，且命中的投递就是它来源的那条（sourceMessageId === messageId）。
            // 宿主缺 messageId 时即使命中带 sourceMessageId 的记录，也是窗口回落，
            // 只能标近似口径，不许误标「已精确关联」。
            matchedPrecise: Boolean(entry
              && typeof entry.sourceMessageId === "string" && entry.sourceMessageId !== ""
              && typeof props.messageId === "string" && props.messageId !== ""
              && entry.sourceMessageId === props.messageId),
            nodes: graph && Array.isArray(graph.nodes) ? graph.nodes : [],
            error: null,
          });
        } catch (error) {
          setResult({ delivery: null, matchedPrecise: false, nodes: [], error: "闪回数据拉取失败：" + String((error && error.code) || (error && error.message) || error) });
        } finally {
          busyState[1](false);
        }
      };
      // 5D：挂载即拉一次 getGraph——徽标 N 与「无投递不占位」都要在未展开时知道
      // 本轮投递；会话切换（deps 变化）重跑。失败也记为已拉，不无限重试。
      useEffect(function () {
        var sid = typeof props.shioriSessionId === "string" ? props.shioriSessionId : "";
        if (loadedSessionRef.current === sid) return;
        loadedSessionRef.current = sid;
        load();
      }, [props.shioriSessionId]);
      // 量按钮：事件拿得到（真机 onClick）用 currentTarget，拿不到（沙箱 click）
      // 退回 ref；两路都没有 → null（浮层用自然位置）。
      var measureAnchor = function (event) {
        var el = event && event.currentTarget;
        if (!el || typeof el.getBoundingClientRect !== "function") el = anchorRef.current;
        if (el && typeof el.getBoundingClientRect === "function") {
          var box = el.getBoundingClientRect();
          if (box && Number.isFinite(box.top) && Number.isFinite(box.right)) return box;
        }
        return null;
      };
      var toggle = function (event) {
        // R2：开→关走唯一关闭入口（与 ESC/外点/失焦同一条 requestClose 路径）；
        // 关→开保持原逻辑（量按钮锚点 + 首次拉取），并复位关闭重入 guard
        //（R2-close-reentry：上一轮关闭窗口已结束，新一轮开合重新允许关闭）。
        // 0.5 第三波 R3 守卫收口后，这里不再兜底首次拉取——守卫保证按钮渲染时
        // result 必已定义（拉取只由挂载 effect 承担）。
        if (open) { requestClose("button"); return; }
        closingRef.current = false;
        rectState[1](measureAnchor(event));
        setOpen(true);
      };
      var nodeOf = function (sparkId) {
        var nodes = (result && result.nodes) || [];
        for (var i = 0; i < nodes.length; i++) {
          if (nodes[i] && nodes[i].id === sparkId) return nodes[i];
        }
        return null;
      };
      var titleOf = function (sparkId) {
        var node = nodeOf(sparkId);
        if (node && typeof node.title === "string" && node.title !== "") return node.title;
        return sparkId;
      };
      // 有用/没用 → executeTool 调 spark_feedback（used:true/false）。sourceEventId
      // 带上投递 id（服务端幂等键口径）；本地记一次防手滑重复反馈。
      var sendFeedback = async function (sparkId, deliveryId, used) {
        if (feedbackDone && feedbackDone[sparkId]) return;
        var dsh = props.dsh;
        var sessionId = typeof props.shioriSessionId === "string" ? props.shioriSessionId : "";
        if (!dsh || typeof dsh.call !== "function" || sparkId === "" || sessionId === "") return;
        try {
          var args = { id: sparkId, used: used === true };
          if (deliveryId) args.sourceEventId = deliveryId;
          await dsh.call("executeTool", sessionId, { name: "spark_feedback", args: args });
          var next = assign({}, feedbackDone || {});
          next[sparkId] = used === true ? "used" : "notused";
          feedbackDoneState[1](next);
        } catch { /* 反馈失败不打断浮层；按钮保持可点可重试 */ }
      };
      // 点卡片标题 → 跳图谱节点：复用面板既有 jumpFromTimeline 链路（jump 总线，
      // ShioriSection 订阅后切图谱页并选中节点）；总线缺席时静默跳过。
      var jumpToSpark = function (sparkId) {
        var jump = props.jump;
        if (!jump || typeof jump.push !== "function") return;
        if (typeof sparkId !== "string" || sparkId === "") return;
        jump.push("spark", sparkId);
      };
      var delivery = result ? result.delivery : null;
      var cards = delivery && Array.isArray(delivery.cards) ? delivery.cards : [];
      // 徽标 N 与底部汇总共用口径：N = 本轮投递卡数；触发词命中 = seed/related，
      // 语义补位 = semantic（5C 语义命中约定值），其余来源不计入两个分桶。
      var badgeCount = delivery ? cards.length : null;
      var triggerHits = 0;
      var semanticHits = 0;
      for (var i = 0; i < cards.length; i++) {
        var cardSource = cards[i] && cards[i].source;
        if (cardSource === "seed" || cardSource === "related") triggerHits += 1;
        else if (cardSource === "semantic") semanticHits += 1;
      }
      var matchedPrecise = Boolean(result && result.matchedPrecise);
      // §11.5 收口（0.5 第三波 R3，2026-11-22 拍板「没有可看的投递就完全不显示，
      // 不占位、不留灰度入口」）：只有「已拉取（result !== undefined）&& 有投递
      //（delivery !== null）&& 至少一张卡（cards.length > 0）」且浮层关闭时才渲染
      // 按钮；加载中 / 拉取失败 / 无投递 / 投递存在但 0 卡一律整位不渲染，诊断信
      // 息只在面板「投递体检」页签（本组件不再展示）。
      // 0.5 债 #18fde8：原 `!result.error` 合取是冗余的，已删——load 的两条失败
      // 路径都把 delivery 置 null（error 态必无投递），cards.length > 0 也覆不到
      // 错误态；错误结果仍由 delivery===null 拦下，行为不变（ui-flashbacks 有用例）。
      // 浮层打开时不拦——浮层内部「无投递 / 该次投递没有携带卡片」兜底分支保留
      //（竞态窗口：浮层开着时数据被重新拉取，投递/卡片可能消失），仍可被单测覆盖。
      var flashbackHasCards = result !== undefined && delivery !== null && cards.length > 0;
      if (!flashbackHasCards && !open) return null;
      return h("div", { style: { display: "inline-flex", alignItems: "center" } },
        // 浮层挂在按钮前面（position:fixed 不参与布局，DOM 顺序不影响视觉）；
        // 顺序如此只为让合成布局模型的 offsetTop 断言对「浮层参与布局」敏感。
        // R2：ESC / 失焦关闭（焦点真移出容器才算）；closeConfirm 时先出草稿确认行。
        // 背板排在浮层之后——ui-flashback 既有 findPopup 以「第一个 fixed div」定位
        // 浮层，背板若在前会顶掉它（白名单外既有断言不动）。
        open ? h("div", {
            ref: popupRef,
            style: flashbackPopupStyle(rect),
            role: "dialog",
            "aria-label": "闪回投递详情",
            tabIndex: -1,
            onKeyDown: function (event) {
              if (!event || event.key !== "Escape") return;
              if (typeof event.preventDefault === "function") event.preventDefault();
              requestClose("esc");
            },
            onBlur: function (event) {
              // R2：失焦关闭——relatedTarget 仍在浮层容器内（子元素间移动焦点）不关；
              // 缺席（合成事件/焦点落到非焦点区）按移出处理。
              var related = event && event.relatedTarget;
              if (related && flashbackNodeInside(related, popupRef.current)) return;
              requestClose("blur");
            },
          },
          closeConfirm ? h("div", {
              "data-role": "flashback-draft-confirm",
              style: { display: "flex", gap: "6px", alignItems: "center", borderBottom: "1px dashed var(--dsw-alias-border-l2,#dce2eb)", paddingBottom: "6px" },
            },
            h("span", { style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary,#6b7280)", flex: "1", wordBreak: "break-word" } }, "草稿未保存，确认关闭？"),
            h("button", {
              style: { font: "inherit", fontSize: "11px", padding: "1px 8px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border-l2,#dce2eb)", background: "var(--dsw-alias-bg-layer-3,#fff)", color: "var(--dsw-alias-label-secondary,#6b7280)", cursor: "pointer", minHeight: FLASHBACK_BTN_MIN_HEIGHT },
              onClick: function () { requestClose("cancel-discard"); },
            }, "继续编辑"),
            h("button", {
              style: { font: "inherit", fontSize: "11px", padding: "1px 8px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border-l2,#dce2eb)", background: "var(--dsw-alias-bg-layer-3,#fff)", color: "var(--dsw-alias-label-primary,#1f2937)", cursor: "pointer", minHeight: FLASHBACK_BTN_MIN_HEIGHT },
              onClick: function () { requestClose("confirm-discard"); },
            }, "确认关闭"))
            : null,
          h("div", { style: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary,#8b93a1)", wordBreak: "break-word" } },
            matchedPrecise
              ? "已精确关联本轮回复（sourceMessageId）"
              : "最近一次投递（10 分钟内）· 按会话近似关联，无法精确到单条消息"),
          result === undefined || busy
            ? h("div", { style: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary,#8b93a1)" } }, "加载中…")
            : result.error
              ? h("div", { style: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary,#8b93a1)" } }, result.error)
              : delivery === null
                ? h("div", { style: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary,#8b93a1)" } }, "最近 10 分钟内本会话没有投递记录。")
                : cards.length === 0
                  ? h("div", { style: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary,#8b93a1)" } }, "该次投递没有携带卡片。")
                  : cards.map(function (card, index) {
                      var sparkId = card && typeof card.sparkId === "string" ? card.sparkId : "";
                      var trigger = card && typeof card.trigger === "string" && card.trigger !== "" ? card.trigger : null;
                      var source = card ? card.source : null;
                      var scoreText = flashbackScoreText(card && card.score);
                      var summaryText = sparkId !== "" ? (function () {
                        var node = nodeOf(sparkId);
                        return node && typeof node.summary === "string" ? flashbackOneLine(node.summary) : "";
                      })() : "";
                      var doneMark = feedbackDone && feedbackDone[sparkId];
                      var deliveryId = delivery && typeof delivery.deliveryId === "string" ? delivery.deliveryId : "";
                      return h("div", { key: sparkId || String(index), style: { display: "flex", flexDirection: "column", gap: "2px", borderBottom: "1px dashed var(--dsw-alias-border-l2,#dce2eb)", paddingBottom: "6px" } },
                        h("div", {
                          role: "button",
                          tabIndex: 0,
                          "aria-label": "查看图谱节点：" + titleOf(sparkId),
                          style: { cursor: "pointer", fontWeight: 600, fontSize: "12px", color: "var(--dsw-alias-label-primary,#1f2937)" },
                          onClick: function () { jumpToSpark(sparkId); },
                          onKeyDown: function (event) {
                            if (!event) return;
                            if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
                            if (typeof event.preventDefault === "function") event.preventDefault();
                            jumpToSpark(sparkId);
                          },
                        }, sparkId !== "" ? titleOf(sparkId) : "未知卡片"),
                        summaryText !== "" ? h("div", { style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary,#6b7280)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, summaryText) : null,
                        h("div", { style: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary,#8b93a1)", wordBreak: "break-word" } },
                          "命中触发词：" + (trigger ?? "未记录")
                          + " · 来源：" + (FLASHBACK_SOURCE_TEXT[source] || "未记录")
                          + (scoreText !== null ? " · 语义分 " + scoreText : "")),
                        h("div", { style: { display: "flex", gap: "6px", marginTop: "4px" } },
                          h("button", {
                            style: { font: "inherit", fontSize: "11px", padding: "1px 8px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border-l2,#dce2eb)", background: "var(--dsw-alias-bg-layer-3,#fff)", color: "var(--dsw-alias-label-secondary,#6b7280)", cursor: doneMark ? "default" : "pointer", minHeight: FLASHBACK_BTN_MIN_HEIGHT },
                            disabled: Boolean(doneMark),
                            onClick: function () { sendFeedback(sparkId, deliveryId, true); },
                          }, doneMark === "used" ? "已反馈有用" : "有用"),
                          h("button", {
                            style: { font: "inherit", fontSize: "11px", padding: "1px 8px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border-l2,#dce2eb)", background: "var(--dsw-alias-bg-layer-3,#fff)", color: "var(--dsw-alias-label-secondary,#6b7280)", cursor: doneMark ? "default" : "pointer", minHeight: FLASHBACK_BTN_MIN_HEIGHT },
                            disabled: Boolean(doneMark),
                            onClick: function () { sendFeedback(sparkId, deliveryId, false); },
                          }, doneMark === "notused" ? "已反馈没用" : "没用")));
                    }).concat([
                      h("div", { key: "fb-summary", style: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary,#8b93a1)", borderTop: "1px solid var(--dsw-alias-border-l2,#dce2eb)", paddingTop: "6px" } },
                        "本轮 " + cards.length + " 张 / 触发词命中 " + triggerHits + " / 语义补位 " + semanticHits),
                    ]))
          : null,
        // R2：透明背板垫在浮层下——点击浮层外部落在背板上，统一走 requestClose("outside")。
        // fixed 脱离布局，与浮层同口径不参与合成布局模型；排在浮层之后（见上注释）。
        open ? h("div", {
          style: FLASHBACK_BACKDROP_STYLE,
          "data-role": "flashback-backdrop",
          "aria-hidden": "true",
          onClick: function () { requestClose("outside"); },
        }) : null,
        h("button", {
          ref: anchorRef,
          onClick: toggle,
          onKeyDown: function (event) {
            // R2：焦点停在触发按钮上时按 ESC 也关浮层（浮层容器 onKeyDown 覆盖
            // 焦点在浮层内的情形）；关闭统一走 requestClose。
            if (!event || event.key !== "Escape" || !open) return;
            if (typeof event.preventDefault === "function") event.preventDefault();
            requestClose("esc");
          },
          "aria-label": "闪回" + (badgeCount !== null ? " " + badgeCount : ""),
          title: matchedPrecise ? "已精确关联本轮回复" : "本会话最近一次投递（10 分钟内近似关联）",
          style: { minHeight: FLASHBACK_BTN_MIN_HEIGHT, display: "inline-flex", alignItems: "center", gap: "4px", font: "inherit", fontSize: "12px", padding: "2px 8px", borderRadius: "8px", border: "1px solid var(--dsw-alias-border-l2,#dce2eb)", background: "var(--dsw-alias-bg-layer-3,#fff)", color: "var(--dsw-alias-label-secondary,#6b7280)", cursor: "pointer" },
        },
          h(FlashbackIcon, { size: 16 }),
          // 文案「闪回」必须是按钮的直接字符串子节点（ui-flashbacks 既有 findButton
          // 按「直接子节点 join 后 includes」定位按钮；嵌套 span 会让它找不到）。
          "闪回",
          badgeCount !== null
            ? h("span", { style: { fontSize: "10px", lineHeight: "14px", padding: "0 5px", borderRadius: "999px", border: "1px solid var(--dsw-alias-border-l2,#dce2eb)", background: "var(--dsw-alias-bg-layer-2,#eef1f5)", color: "var(--dsw-alias-label-secondary,#6b7280)" } }, String(badgeCount))
            : null));
    }

    // S2 侧边栏「记忆」图标：sidebar.panellist 槽位渲染，size 由宿主下发（默认 20，
    // 侧边栏收窄时宿主会传更小值）。内联 SVG 线稿（评审 q-315cc6110122fd8d 拍板：
    // client bundle 经 __ModuleLoader__ 注入拿不到自身资源 URL，img 引包内 icon.png
    // 实机大概率 404，破图比不引用更难看；icon.png 仍留在包里供插件市场与配置页）。
    // 描边参数与宿主图标同一套（viewBox 24 / stroke currentColor / 1.75 / round），
    // 图形取「记忆」意象：摊开的书页 + 书脊（shiori=栞，书页签）。
    function ShioriIcon(props) {
      var size = typeof props.size === "number" && props.size > 0 ? props.size : 20;
      return h("svg", {
        className: "dshi_sideIcon",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.75,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
        focusable: false,
      },
        h("path", { d: "M12 6c-1.8-1.6-4.6-2-8-2v14c3.4 0 6.2.4 8 2 1.8-1.6 4.6-2 8-2V4c-3.4 0-6.2.4-8 2z" }),
        h("path", { d: "M12 6v14" }));
    }

    // #0cf9c4 / 0.5.2：侧边栏「记忆」入口开关读宿主配置快照 ui.sidebarEntry。
    // 0.5.1 开关恒 false 的根因不在读法而在 schema：宿主 dsh-settings 的 form 只
    // 投影 volatile 子树（lib/index.js volatileForm + projectForm），ui 没标
    // volatile 时 describe 的 value 里根本没有 ui 键，这里读到的永远是 undefined。
    // 0.5.2 起 ui 整块 volatile（src/plugin/config.mjs），快照里才有真实值。
    // 快照读不到（旧宿主 / 合成测试 / configForms 缺席 / 非 ready）一律按 false
    // ——默认不注册入口；只有显式 true 才注册。读快照必须防抛（冻结 ctx / 宿主
    // 接口形状不符），读失败同样落到 false，绝不能挡住 apply。
    function sidebarEntryFlagOfSnapshot(snap) {
      try {
        var value = snap && snap.status === "ready" && snap.value && typeof snap.value === "object"
          ? snap.value
          : null;
        var ui = value && value.ui && typeof value.ui === "object" ? value.ui : null;
        return Boolean(ui && ui.sidebarEntry === true);
      } catch (error) {
        return false;
      }
    }

    function sidebarEntryScopeOf(ctx) {
      return ctx && ctx.configForms && typeof ctx.configForms.get === "function"
        ? ctx.configForms.get("shiori")
        : undefined;
    }

    function readSidebarEntryFlag(ctx) {
      try {
        var scope = sidebarEntryScopeOf(ctx);
        return sidebarEntryFlagOfSnapshot(scope && typeof scope.getSnapshot === "function" ? scope.getSnapshot() : null);
      } catch (error) {
        return false;
      }
    }

    // #0cf9c4 / 0.5.2：侧边栏入口的运行时增删——唯一注册/注销点。0.5.1 只在 apply
    // 时按快照判一次，注册与否被冻结到插件重载；现在面板切换、宿主热提交都走
    // 这里的 sync()，经 slots 的 disposer 即时增删（不重启 DSH）。
    //   · main 槽位缺席（旧宿主）时不注册——避免留下点了没有落点的死按钮；
    //   · 注销用注册时拿到的 disposer，释放失败不影响状态机（槽位随宿主销毁时
    //     释放会抛，属预期）；
    //   · 注册失败如实回 error，不吞成「已开启」。
    function createSidebarEntryController(ctx, isWorkbenchReady) {
      var disposer = null;
      var registered = false;
      function release() {
        var fn = disposer;
        disposer = null;
        registered = false;
        if (typeof fn !== "function") return;
        try {
          var out = fn();
          if (out && typeof out.then === "function") out.catch(function () { /* 释放失败不阻断后续同步 */ });
        } catch (error) { /* 同上：槽位已随宿主销毁 */ }
      }
      function sync(enabled) {
        var want = enabled === true && isWorkbenchReady() === true;
        if (!want) {
          release();
          return { registered: false, error: null };
        }
        if (registered) return { registered: true, error: null };
        try {
          var fn = ctx.slots.inject("sidebar.panellist", function () {
            return ctx.slots.register(
              { name: "sidebar.panellist", id: "shiori", order: 60, label: "记忆" },
              function (slotProps) {
                return h(ShioriIcon, slotProps || {});
              });
          });
          if (typeof fn !== "function") {
            return {
              registered: false,
              error: {
                code: "shiori/sidebar-entry",
                message: "宿主 sidebar.panellist 插槽没有返回释放函数，侧边栏入口未注册。",
              },
            };
          }
          disposer = fn;
          registered = true;
          return { registered: true, error: null };
        } catch (error) {
          return {
            registered: false,
            error: {
              code: (error && error.code) || "shiori/sidebar-entry",
              message: "注册侧边栏入口失败：" + ((error && error.message) || String(error)),
            },
          };
        }
      }
      return {
        sync: sync,
        isRegistered: function () { return registered; },
        dispose: release,
      };
    }

    // #0cf9c4 / 0.5.2：面板开关的写值通道——宿主 settings 同一命名空间的 CAS 写入
    // （与温度/遗忘共用 casMutate：冲突重试一次，仍失败如实抛），成功后回读快照
    // 把真实值交给调用方核对。写失败绝不静默：调用方拿到 rejection 原文上屏。
    async function writeSidebarEntryFlag(scope, next) {
      if (!scope || typeof scope.getSnapshot !== "function" || typeof scope.mutate !== "function") {
        var unavailable = new Error("设置快照不可用：宿主没有为该命名空间提供可写的 configForms scope。");
        unavailable.code = "shiori/ui-scope";
        throw unavailable;
      }
      var attempt = function () {
        var snap = scope.getSnapshot();
        if (!snap || snap.status !== "ready" || snap.revision === undefined || snap.revision === null) {
          var notReady = new Error("设置快照未就绪（status=" + String(snap && snap.status) + "），无法写入 ui.sidebarEntry。");
          notReady.code = "shiori/ui-scope";
          throw notReady;
        }
        return scope.mutate([{ op: "set", path: ["ui", "sidebarEntry"], value: next }], snap.revision);
      };
      await casMutate(attempt, "shiori/ui-sidebar-entry-conflict",
        function () { return "设置刚被其他窗口改动（revision 冲突），已自动重试一次仍未成功；请再点一次开关。"; },
        true,
        { readRevision: function () { return scopeRevisionOf(scope); } });
      return sidebarEntryFlagOfSnapshot(scope.getSnapshot());
    }

    // ── 客户端入口：$mount → 槽位注册，全部 disposer 逆序释放 ────────────────
    var inject = ["remote", "slots", "configForms"];

    async function apply(ctx) {
      var disposers = [];
      var api = buildApi(ctx);
      // 5D：跨组件跳转总线（可选入口，U8 shioriNotify 同款纪律）：聊天侧消息按钮
      // （FlashbackActions）push sparkId，面板（ShioriSection）订阅后走既有
      // jumpFromTimeline 链路。真机 ctx 只读时赋值会抛——可选便利入口，静默跳过。
      var jumpBus = createJumpBus();
      try {
        if (!ctx.shioriJump) {
          ctx.shioriJump = { push: jumpBus.push, setHandler: jumpBus.setHandler };
        }
      } catch { /* 只读 ctx：这是可选入口，静默跳过 */ }
      // U8 可复用通知入口（需求 b/c 的「通过 ctx 传下去」形态）：后续页面/宿主
      // 可经 ctx.shioriNotify 调 toast 三态与需重启组合提示；dispose 供卸载清理。
      // 只增不改，不覆盖宿主已有字段。
      // 真机宿主（桌面端 / web）的 ctx 可能是冻结的只读对象：直接赋值会抛
      // TypeError 让 apply 变红。这是可选便利入口，拿不到就跳过；页面内部本来
      // 就走 props.notifyRestart 的同一条通路。
      try {
        if (!ctx.shioriNotify) {
          ctx.shioriNotify = { toast: shioriToast, restart: notifyRestart, dispose: disposeToastUi };
        }
      } catch { /* 只读 ctx：这是可选入口，静默跳过 */ }
      try {
        disposers.push(await ctx.remote.$mount(TYPERT_REMOTE));
      } catch (error) {
        for (var i = disposers.length - 1; i >= 0; i--) {
          try { await disposers[i](); } catch (cleanupError) { /* 逆序尽力释放 */ }
        }
        throw error;
      }
      // F2 消息底部按钮：assistant-actions 插槽。可选增强——插槽缺席（旧宿主）、
      // slots 服务形状不符或注册抛错时静默跳过，绝不让 apply 失败；注册成功时
      // disposer 收进统一清理链。注意注册顺序：先注册消息按钮、后注册面板槽
      // （bundle.config 必须是最后一次 register 调用——宿主与既有测试的
      // 「同一插槽上下文里最后一次 register 获胜」语义都以面板插槽收尾）。
      try {
        var flashbackDisposer = ctx.slots.inject("conversation.chat.assistant-actions", function () {
          return ctx.slots.register({
            name: "conversation.chat.assistant-actions",
            id: "shiori-flashbacks",
            order: 20,
            inject: function (sessionId) {
              return { shioriSessionId: typeof sessionId === "string" ? sessionId : "" };
            },
          }, function (slotProps) {
            return h(FlashbackActions, assign({ dsh: api, jump: jumpBus }, slotProps || {}));
          });
        });
        if (typeof flashbackDisposer === "function") disposers.push(flashbackDisposer);
      } catch (flashbackSlotError) { /* 插槽不可用：静默跳过，不影响面板 */ }
      // S2 侧边栏独立入口：main 全屏槽位 + sidebar.panellist 图标入口。
      // 槽位写法照 dsh-email 的 workbench register 模板（lib/client.js:136-141）：
      // main 槽位 inject 带 workbench:true，渲染复用现有 ShioriSection（PanelView），
      // 由它自己切换全屏 scope class；sidebar.panellist 出「记忆」图标直达面板。
      // 两个槽位都是可选增强——旧宿主缺槽位或注册抛错时静默跳过，详情页入口不受影响。
      // 注册顺序仍以 plugins.bundle.config 收尾（「同一插槽上下文里最后一次
      // register 获胜」的既有宿主与测试语义不变）。
      var workbenchSlotReady = false;
      try {
        var mainDisposer = ctx.slots.inject("main", function () {
          return ctx.slots.register(
            { name: "main", key: "shiori", inject: function () { return { workbench: true }; } },
            function (slotProps) {
              return h(ShioriSection, assign({ dsh: api }, slotProps || {}));
            });
        });
        if (typeof mainDisposer === "function") {
          disposers.push(mainDisposer);
          workbenchSlotReady = true;
        }
      } catch (mainSlotError) { /* main 槽位不可用：静默跳过，详情页入口照常 */ }
      // 宿主缺 main 槽位时不挂侧边栏图标（评审 attempt-1 顺带项）：避免留下
      // 点了没有落点的「记忆」死按钮——侧边栏入口只有面板槽位可用时才有意义。
      // #0cf9c4：再叠加 ui.sidebarEntry 开关（默认 false 不注册）；未注册时不产生
      // disposer、不留空槽位，main 槽位与详情页入口行为不变。
      // #0cf9c4 / 0.5.2：开关的运行时同步。首帧按快照判定一次（0.5.1 的装配期语义
      // 不变，默认 false 不注册），之后订阅设置快照——面板开关写值 / 宿主热提交都会
      // 触发重同步，经 slots disposer 即时增删入口，不用重启 DSH。
      var sidebarCtl = createSidebarEntryController(ctx, function () { return workbenchSlotReady; });
      var sidebarSync = sidebarCtl.sync(readSidebarEntryFlag(ctx));
      var sidebarUnsubscribe = null;
      var sidebarScope = sidebarEntryScopeOf(ctx);
      if (sidebarScope && typeof sidebarScope.subscribe === "function") {
        try {
          var unsubscribe = sidebarScope.subscribe(function () {
            sidebarSync = sidebarCtl.sync(readSidebarEntryFlag(ctx));
          });
          if (typeof unsubscribe === "function") sidebarUnsubscribe = unsubscribe;
        } catch (sidebarSubscribeError) { /* 订阅不可用：保留启动期判定，不假装能热切换 */ }
      }
      // 面板卡片的双向口：refresh() 立即按当前快照重同步（写值后主动核对，不依赖
      // 订阅时序）并回 {registered,error}；isRegistered() 供诊断/测试观察真实状态。
      api.sidebarEntry = {
        refresh: function () {
          sidebarSync = sidebarCtl.sync(readSidebarEntryFlag(ctx));
          return sidebarSync;
        },
        isRegistered: function () { return sidebarCtl.isRegistered(); }
      };
      var slotDisposer;
      try {
        slotDisposer = ctx.slots.inject("plugins.bundle.config", function () {
          return ctx.slots.register({ name: "plugins.bundle.config", key: "dsh-shiori" }, function (props) {
            return h(ShioriSection, assign({ dsh: api, jump: jumpBus }, props));
          });
        });
      } catch (error) {
        for (var j = disposers.length - 1; j >= 0; j--) {
          try { await disposers[j](); } catch (cleanupError) { /* 同上 */ }
        }
        throw error;
      }
      return async function () {
        if (typeof slotDisposer === "function") {
          try { await slotDisposer(); } catch (cleanupError) { /* 同上 */ }
        }
        // #0cf9c4 / 0.5.2：先断开设置订阅，再释放侧边栏入口（否则释放期间还可能被
        // 快照回调重新注册），最后走统一的逆序清理链。
        if (typeof sidebarUnsubscribe === "function") {
          try { sidebarUnsubscribe(); } catch (cleanupError) { /* 同上 */ }
          sidebarUnsubscribe = null;
        }
        sidebarCtl.dispose();
        for (var k = disposers.length - 1; k >= 0; k--) {
          try { await disposers[k](); } catch (cleanupError) { /* 同上 */ }
        }
        // U8：卸载即清理 toast/横幅的全部定时器与节点（不许泄漏）。
        disposeToastUi();
      };
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.TYPERT_REMOTE = TYPERT_REMOTE;
    // 纯函数导出：宿主侧可直接验证 payload 无损性（R3 守卫，isRemoteJsonValue 同规则）
    exports.ensureLosslessJson = ensureLosslessJson;
    // R3（0.5 债）：会话列表重试 clock 注入入口（测试用假时钟推进重试点，删真等待）。
    exports.setSessionRetryClock = setSessionRetryClock;
    return module.exports;
  }
});

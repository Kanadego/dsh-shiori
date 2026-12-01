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
".dshi_title{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:600}" +
".dshi_titleSub{font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary)}" +
".dshi_hero{flex:none;position:relative;overflow:hidden;display:flex;align-items:center;gap:var(--dshi-space);border:1px solid rgba(245,184,61,.30);border-radius:14px;padding:12px 14px;background:radial-gradient(120% 160% at 0% 0%,rgba(229,72,77,.34),rgba(229,72,77,0) 58%),radial-gradient(130% 170% at 96% 10%,rgba(245,184,61,.30),rgba(245,184,61,0) 62%),linear-gradient(115deg,rgba(229,72,77,.20),rgba(139,92,246,.12) 52%,rgba(245,184,61,.20));box-shadow:0 10px 26px rgba(229,72,77,.10)}" +
".dshi_hero::after{content:\"\";position:absolute;right:-30px;bottom:-90px;width:220px;height:220px;border-radius:50%;background:radial-gradient(circle,rgba(245,184,61,.26),transparent 70%);filter:blur(8px);pointer-events:none}" +
".dshi_logo{flex:none;width:36px;height:36px;border-radius:12px;display:grid;place-items:center;font-size:16px;font-weight:700;color:#fff;background:linear-gradient(135deg,var(--dshi-accent-a),var(--dshi-accent-b));box-shadow:0 6px 16px rgba(229,72,77,.34)}" +
".dshi_heroText{display:flex;flex-direction:column;gap:2px;min-width:0}" +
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
".dshi_tabIco-delivery{--dshi-tab-ico:url('data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 16 16%27%3E%3Crect x=%271%27 y=%273%27 width=%2714%27 height=%2710%27 rx=%271.5%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27/%3E%3Cpath d=%27M3 8h2.2l1.3-2.4L9 10.4l1.3-2.4H13%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.5%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E')}" +
".dshi_roBanner{border:1px solid var(--dshi-warn);background:rgba(180,83,9,.10);color:var(--dshi-warn);border-radius:8px;padding:8px 12px;font-size:12px;line-height:1.5;word-break:break-word}" +
".dshi_roHint{font-size:11px;color:var(--dshi-warn);border:1px solid var(--dshi-warn);border-radius:8px;padding:4px 8px;word-break:break-word}" +
".dshi_tlScan{font-size:11px;color:var(--dshi-warn)}" +
".dshi_tlDedupe{border-color:var(--dshi-l3);color:var(--dshi-l3)}" +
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
".dshi_staleBar{display:flex;align-items:center;gap:var(--dshi-space-xs);flex-wrap:wrap;border:1px solid var(--dshi-warn);background:rgba(180,83,9,.10);color:var(--dshi-warn);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-xs) var(--dshi-space-sm);font-size:var(--dshi-font-sm)}" +
".dshi_staleBarBtn{border:1px solid var(--dshi-warn);background:none;color:var(--dshi-warn);font:inherit;font-size:var(--dshi-font-xs);border-radius:var(--dshi-radius-sm);padding:2px 10px;cursor:pointer}" +
".dshi_staleBarBtn:disabled{opacity:.5;cursor:default}" +
".dshi_pageBar{display:flex;align-items:center;gap:var(--dshi-space-xs);flex-wrap:wrap}" +
".dshi_pageNum{border:1px solid var(--dsw-alias-border-l2,#dce2eb);background:var(--dshi-bg-card);color:var(--dshi-text-dim);border-radius:var(--dshi-radius-sm);min-width:26px;padding:2px 6px;font:inherit;font-size:var(--dshi-font-xs);cursor:pointer}" +
".dshi_pageNum:hover:not(:disabled){color:var(--dshi-text)}" +
".dshi_pageNumOn{border-color:transparent;background:linear-gradient(135deg,var(--dshi-accent-a),var(--dshi-accent-b));color:#fff;font-weight:600}" +
".dshi_pageNum:disabled{opacity:.5;cursor:default}" +
".dshi_groupForm{display:flex;flex-direction:column;gap:var(--dshi-space-xs);border:1px dashed var(--dsw-alias-border-l2,#dce2eb);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm)}" +
".dshi_migration{border:1px solid var(--dshi-warn);border-radius:var(--dshi-radius-sm);padding:var(--dshi-space-sm);display:flex;flex-direction:column;gap:var(--dshi-space-xs)}" +
".dshi_personaRow{display:flex;align-items:center;gap:var(--dshi-space-xs);flex-wrap:wrap}" +
".dshi_personaName{display:inline-block;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}" +
".dshi_selectorRow{display:flex;align-items:flex-end;gap:var(--dshi-space-sm);flex-wrap:wrap}" +
".dshi_selectorRow .dshi_btn,.dshi_selectorRow .dshi_input,.dshi_selectorRow .dshi_select{height:28px;box-sizing:border-box}" +
".dshi_selectorRow .dshi_btn{padding-top:0;padding-bottom:0}" +
".dshi_personaDefault{max-width:100%}" +
".dshi_personaDefaultRow{display:flex;align-items:flex-end;gap:var(--dshi-space-sm);flex-wrap:wrap}" +
".dshi_personaDefaultRow .dshi_btn,.dshi_personaDefaultRow .dshi_input,.dshi_personaDefaultRow .dshi_select{height:28px;box-sizing:border-box}" +
".dshi_personaDefaultRow .dshi_btn{padding-top:0;padding-bottom:0}" +
".dshi_rootMain{box-sizing:border-box;max-width:none;width:100%;height:100%;min-height:0;padding:max(64px,calc(24px + var(--dsh-frame-top-clearance,0px))) 28px max(28px,var(--dsh-frame-bottom-clearance,0px)) max(28px,var(--dsh-frame-leading-clearance,0px));overflow:auto}" +
".dshi_sideIcon{display:block}" +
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
".dshi_settingsHeadSub{font-size:11px;color:var(--dsw-alias-label-tertiary)}";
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
    var RPC_METHODS = ["getStatus", "getMemoryView", "getGraph", "executeTool", "listCandidates", "analyze", "reviewCandidate", "previewPlan", "executePlan", "getTimeline", "destroyData", "onboardingPreview", "onboardingApply", "onboardingMark", "getTemperatureSettings", "simulateTemperature", "recordTemperatureChange", "getAutoStatus", "runAutoEvaluation", "applyAutoChanges", "undoAutoRun"];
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
              disabled: dlRunning || !semantic.enabled,
              title: semantic.enabled ? undefined : "先在插件设置里把语义召回（semantic.provider）改成 local 并重启 DSH"
            }, dlRunning ? "下载中…" : "下载模型"),
            dlRunning ? h("button", {
              className: "dshi_btn dshi_btnDanger",
              onClick: model.onCancelDownload
            }, "取消") : null,
            h("button", {
              className: "dshi_btn",
              onClick: model.onStartRebuild,
              disabled: rebuildRunning || !semantic.enabled,
              title: semantic.enabled ? undefined : "先在插件设置里把语义召回（semantic.provider）改成 local 并重启 DSH"
            }, rebuildRunning ? "重建中…" : "重建向量"),
            semantic.enabled ? null : h("span", { className: "dshi_hint" }, "语义召回未开启（provider=none），开启后才能下载模型"))),
        h("div", { className: "dshi_items" },
          statusRow("模型目录", semantic.modelDir ? String(semantic.modelDir) : "—",
            "模型跟数据根走（<dataRoot>/models）：升级插件、重装包都不用重下"),
          statusRow("模型文件", semantic.modelInstalled === true ? "已安装"
            : (semantic.modelInstalled === false ? "未安装（点「下载模型」获取）" : "—")),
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
                  onChange: function (event) { model.onManualDirChange(event.target.value); }
                }),
                h("button", {
                  className: "dshi_btn",
                  onClick: model.onSaveManualDir,
                  disabled: !configScopeNow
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
      var statusView = props.view === "overview" || props.view === "organize" || props.view === "danger" ? props.view : "all";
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
        if (destroyBusy) return;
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
              h("span", { className: "dshi_cardTitle" }, "卸载并清除数据"),
              destroyStage === null ? h("button", {
                className: "dshi_btn dshi_btnDanger",
                disabled: destroyBusy,
                onClick: startDestroyConfirm,
              }, "卸载并清除数据") : null),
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
                  disabled: destroyBusy || !destroyMatches,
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
          // R4/P2-2：生产 L1 渲染（readCoreView）尚不传 groups——这里给的是
          // 组目录投影（既有组 + 提案组），如实标注，不冒称「应用后 L1」。
          h("div", { className: "dshi_hint" }, "目标组布局（0.5 B 线组目录，尚未接入 L1 渲染；应用后组目录即此形状，未写入）："),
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
                className: "dshi_btn dshi_btnDanger", disabled: obBusy, "data-role": "onboarding-apply-confirm",
                onClick: function () { obApplyRun(); }
              }, obBusy ? "应用中…" : "确认应用"),
              h("button", { className: "dshi_btn", disabled: obBusy, onClick: function () { setObConfirm(false); } }, "取消")))
            : h("div", { className: "dshi_row" },
              h("button", {
                className: "dshi_btn dshi_btnPrimary", disabled: obBusy, "data-role": "onboarding-apply-open",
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
                disabled: autoUndoBusy,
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
      var enableForgetting = async function () {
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
            return scope.mutate([{ op: "set", path: ["forgetting", "enabled"], value: true }], snap.revision);
          };
          await casMutate(attempt, "shiori/ui-forgetting-enable-conflict", function (ctx) {
            return "设置刚被其他窗口修改（revision 冲突），已重试一次仍未成功；请再点一次。"
              + (ctx.lastMessage !== "" ? "（最近错误：" + ctx.lastMessage + "）" : "");
          }, true, { readRevision: function () { return scopeRevisionOf(scope); } });
          if (tabGuard.isStale(origin)) return;
          if (forgettingConfigNow().enabled !== true) {
            setForgetEnable({ busy: false, error: { code: "shiori/ui-scope", message: "写入未确认生效——请重新打开本页核对 forgetting.enabled。" }, done: false, pendingRestart: false });
            return;
          }
          // 热刷新 auto 状态：模块闸热读生效时 auto 卡立刻出现；仍被拒绝则如实
          // 提示「已写入，重启后生效」，不谎报已经可用。
          var fresh = await loadAutoStatus();
          if (tabGuard.isStale(origin)) return;
          setForgetEnable({ busy: false, error: null, done: true, pendingRestart: fresh === null });
          if (fresh !== null) shioriToast("ok", "遗忘归档已开启");
        } catch (e) {
          if (tabGuard.isStale(origin)) return;
          setForgetEnable({ busy: false, error: { code: (e && e.code) || "shiori/ui-forgetting-enable", message: "开启遗忘归档失败：" + ((e && e.message) || String(e)) + causeNoteOf(e) }, done: false, pendingRestart: false });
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
              onClick: enableForgetting
            }, forgetEnable.busy ? "开启中…" : "开启遗忘归档")));
      };
      var renderAutoCard = function () {
        if (autoStatus === null || autoStatus.loading) return null;
        if (autoStatus.error !== null) return null; // shadow/未启动/模块关：整卡静默（与冷热分布卡同口径）
        if (autoData === null) return null;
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
              h("span", { className: "dshi_hint" }, "（" + paramNames[pi] + "）")));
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
            h("span", { className: "dshi_cardTitle" }, "记忆整理（自动冷却 / 恢复）"),
            h("span", {
              className: "dshi_badge" + (fuseFused ? " dshi_badgeWarn" : ""),
              "data-role": "auto-fuse-badge"
            }, fuseFused ? "保护期" : (autoFuse !== null && autoFuse.statsValid === true ? "统计健康" : "观察期"))),
          // 三档模式开关（off / suggest / auto）：写宿主配置 forgetting.autoMode；
          // 行值永远以 getAutoStatus 回包为准（服务端现读）。
          h("div", { className: "dshi_row", "data-role": "auto-mode-row" },
            h("span", { className: "dshi_hint", style: { minWidth: 132 } }, "模式"),
            h("span", null, autoModeText(autoModeValue)),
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
                onClick: function () { setAutoMode(mode); }
              }, AUTO_MODE_LABELS[mode] + (autoModeValue === mode ? "（当前）" : ""));
            })),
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
            statusRow("下次触发条件", autoNextTriggerText(autoData.nextTrigger), "自动评估只在人类轮进行；「立即评估」不受限"),
            statusRow("保护期状态", fuseText),
            paramNodes.length > 0 ? statusRow("auto 参数", h("span", { className: "dshi_items" }, paramNodes), "12 项热度参数中与 auto 相关的六项（改参数去「设置」页）") : null),
          // 0.5.0 转正：保护期判定原始诊断不再铺进界面（fuseText 已给结论）。
          autoData.storeError ? h("div", { className: "dshi_warn", "data-role": "auto-store-error" }, "⚠ auto 记账存储异常（按无记账降级）：" + String(autoData.storeError)) : null,
          // 0.5 第三波：执行入口拆两条（共用同一条确认行）。禁用条件只剩 mode=off /
          // 保护期 / enabled=false / busy / 对应数量为 0——suggest 不再禁用。
          h("div", { className: "dshi_row" },
            h("button", {
              className: "dshi_btn dshi_btnPrimary",
              "data-role": "auto-evaluate",
              disabled: autoEvalLoading || autoData.enabled === false || autoModeValue === "off",
              title: autoModeValue === "off" ? "mode=off 只记账不评估：先切到「建议」或「自动」" : undefined,
              onClick: function () { runAutoEval(); }
            }, autoEvalLoading ? "评估中…" : (autoEvalData !== null ? "重新评估" : "立即评估")),
            h("button", {
              className: "dshi_btn",
              "data-role": "auto-apply-selected",
              disabled: autoApplyBusy || !autoApplyAllowed || autoData.enabled === false || autoSelectedCount === 0,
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
              disabled: autoApplyBusy || !autoApplyAllowed || autoData.enabled === false || autoTotalCount === 0,
              title: !autoApplyAllowed
                ? (autoModeValue === "off"
                  ? "mode=off 只记账不执行：先切到「建议」或「自动」"
                  : (fuseFused ? "已进入保护期：本轮不出任何可执行候选" : undefined))
                : undefined,
              onClick: function () { setAutoConfirm(true); setAutoConfirmChannel("all"); }
            }, autoApplyBusy && autoConfirmChannel === "all" ? "执行中…" : "一键全应用"),
            autoModeValue === "suggest" ? h("span", { className: "dshi_hint" }, "建议模式不会自动执行：勾选候选后点「应用选中」，或直接「一键全应用」。") : null),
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
                disabled: autoApplyBusy || (autoConfirmChannel === "selected" && autoSelectedCount === 0),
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
            h("span", { className: "dshi_hint" }, "最近执行记录（最多 5 条；执行本轮才落 run，评估不落）")),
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
          h("span", { className: "dshi_cardTitle" }, "Spark 图谱（active）"),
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
          h("span", null, h("i", { className: "dshi_dot", style: { background: "transparent", border: "2px solid var(--dsw-alias-state-success-primary,#1a7f37)" } }), "evergreen"),
          h("span", null, h("i", { className: "dshi_dot", style: { background: "transparent", border: "2px solid var(--dsw-alias-state-business-primary,#3964fe)" } }), "ephemeral"),
          h("span", null, h("i", { className: "dshi_dot", style: { background: "transparent", border: "2px solid var(--dsw-alias-label-tertiary,#8b93a1)" } }), "非 active"),
          h("span", { className: "dshi_hint" }, "填充=实体聚类，描边=存续类型"),
          h("span", { className: "dshi_hint" }, "滚轮缩放 / 拖拽平移 / 点击节点查看详情与编辑")),
        ErrorBox(error),
        focusMiss ? h("div", { className: "dshi_roHint" }, "时间线跳转：卡片「" + shortId(focusTarget.id) + "」不在当前图谱（可能已删除或已归档）。") : null,
        ro ? h("div", { className: "dshi_roHint" }, READONLY_HINT_TEXT) : null,
        clusterView && visibleClusters.length === 0 && !error
          ? h("div", { className: "dshi_loading" }, graph ? "当前 scope 无 active 卡" : "加载中…") : null,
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
                    strokeWidth: Math.min(4, 1 + Math.log2(weight) * 0.6),
                    strokeOpacity: Math.min(0.9, 0.35 + weight * 0.12)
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
                  style: { opacity: dimmed ? 0.25 : 1, transition: "opacity .15s" }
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
        selected ? h(NodeDetail, { node: selected, nodes: normalized.nodes, edges: normalized.edges, dsh: props.dsh, sessionId: props.sessionId, readOnly: ro, onClose: function () { setSelected(null); }, onSaved: load }) : null);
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
          node.revision !== undefined ? h("span", { className: "dshi_mono" }, "rev " + String(node.revision)) : null,
          h("button", { className: "dshi_btn", onClick: props.onClose }, "关闭")),
        ro ? h("div", { className: "dshi_roHint" }, READONLY_HINT_TEXT) : null,
        // 0.5.0 转正：原始节点 JSON 不再展示（人看不懂，排查走 RPC 日志）。

        // 关联连线：把这张卡和别的卡连起来，图谱上会画出来。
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
                h("div", { className: "dshi_hint" }, "保存走版本校验：别处刚改过这张卡会提示冲突，点「重新读取」再改。人设卡 / 记忆核心在「记忆内容」页改，主题在「专题」页改。"))));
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
    // 显隐表显式覆盖四个 id；未知 id 一律回落预算页——上一版预览在这里出过
    // 「点某页空白」的 bug（显隐表漏项 → 四页全部不渲染 → 白屏）。
    var SETTINGS_SUBPAGE_IDS = ["budget", "temp", "spark", "recall", "danger"];
    var SETTINGS_SUBPAGE_LABELS = { budget: "预算", temp: "温度", spark: "闪回卡片", recall: "向量召回", danger: "数据与卸载" };
    // 子页头（与页签同一套配色）：一句话说清这页管什么，避免每页开头都是一张裸卡片。
    var SETTINGS_SUBPAGE_META = {
      budget: ["预算", "人设卡上限 · 记忆核心水位"],
      temp: ["热度参数", "12 项衰减 / 冷却 / 恢复"],
      spark: ["闪回卡片", "L2 投递与召回阈值"],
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

    // 温度参数中文主名（界面名主位；symbol 名缩成小字放同一行）。键集合与
    // src/forgetting/params.mjs 的 12 项一一对应；未知键回落显示原键名。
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
        hint: "一轮投递的闪回卡片文本总长超过它就发不出去"
      },
      "spark.inlineMaxChars": {
        kind: "integer",
        max: 100,
        label: "直接带全文的门槛",
        tech: "spark.inlineMaxChars（上限 100）",
        hint: "卡片正文短于它就整篇带上，长于它只发摘要 + id"
      },
      "spark.maxCards": {
        kind: "integer",
        max: 5,
        label: "单次最多卡片数",
        tech: "spark.maxCards（上限 5）",
        hint: "一轮投递最多带这么多张闪回卡，超过会截断，防止刷屏"
      },
      "spark.seedCount": {
        kind: "integer",
        max: 3,
        label: "召回种子数",
        tech: "spark.seedCount（上限 3）",
        hint: "每轮最多召回的种子素材条数"
      },
      "spark.linkCount": {
        kind: "integer",
        max: 2,
        label: "关联链接数",
        tech: "spark.linkCount（上限 2）",
        hint: "每轮最多附带的 1 跳关联条数"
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
        if (busy) return;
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
              disabled: busy,
              onClick: toggle,
            }, busy ? "切换中…" : enabled ? "关闭侧边栏入口" : "开启侧边栏入口"))
          : h("div", { className: "dshi_hint", "data-role": "sidebar-entry-unavailable" },
            "设置命名空间不可用（快照 status=" + String(snapshot && snapshot.status) + "）：暂时无法读取或改写这个开关。"),
        done ? h("div", { className: "dshi_ok", "data-role": "sidebar-entry-done" }, done) : null,
        ErrorBox(error));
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
      var settingsPageState = useState("budget");
      var settingsPageRaw = settingsPageState[0];
      var setSettingsPageRaw = settingsPageState[1];
      var settingsPage = settingsPageOf(settingsPageRaw);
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
        setTempPreview({ loading: true, error: null, data: null });
        return props.dsh.call("simulateTemperature", props.sessionId, { params: params }).then(function (dto) {
          setTempPreview({ loading: false, error: null, data: dto });
        }, function (e) {
          setTempPreview({ loading: false, error: e || { message: "预览失败（服务端未返回原因）" }, data: null });
        });
      };
      var changeTemp = function (tk, fieldValue) {
        var merged = assign({}, tempEdits || {});
        merged[tk] = fieldValue;
        setTempEdits(merged);
        setTempSave(null);
        var next = assign({}, tempDraft);
        next[tk] = fieldValue;
        cacheTempPreview(next);
      };
      var resetTempDefaults = function () {
        if (!tempDefaults) return;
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
        if (!tempDirty || tempInvalid || (tempPreview && tempPreview.loading)) return;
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
          if (Number(transition.T_to) < Number(transition.T_from)) tempCooling.push(transition);
          else if (Number(transition.T_to) > Number(transition.T_from)) tempRestoring.push(transition);
        }
      }
      var tempTransitionLine = function (transition) {
        return h("div", { key: String(transition.key) + ":" + String(transition.scopeId || ""), className: "dshi_item", "data-role": "temperature-transition" },
          h("span", null, String(transition.key)),
          h("span", { className: "dshi_badge" }, String(transition.from) + " → " + String(transition.to)),
          h("span", { className: "dshi_hint" },
            "T " + tempNumberText(transition.T_from) + " → " + tempNumberText(transition.T_to)
            + " · 字符 " + (typeof transition.chars === "number" ? String(transition.chars) : "0")
            + " · 理由：" + String(transition.reason || "")));
      };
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
                onChange: function (event) { change(path, Number(event.target.value)); }
              }),
              h("input", {
                className: "dshi_input dshi_sliderNum", type: "number",
                min: "0", max: String(max), step: "1",
                value: Number.isInteger(current) ? String(current) : "",
                "data-path": path + ".num",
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
      var temperatureCard = h("div", { className: "dshi_card", "data-role": "temperature-settings" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "记忆整理"),
          h("span", { className: "dshi_titleSub" }, "12 项热度参数；先预览后保存，保存当刻不触发任何自动整理")),
        h("div", { className: "dshi_hint" },
          "改动任一参数会立即用服务端回放模拟「会冷却 / 会恢复」的影响（不写盘）；确认后才写入设置并记录一条审计。"
          + (tempData && Number.isInteger(tempData.hysteresis) ? "恢复线须比冷却线高至少 " + tempData.hysteresis + "。" : "")),
        tempInfo && tempInfo.error
          ? h("div", { className: "dshi_error", "data-role": "temperature-load-error" },
              "读取热度参数失败：" + ((tempInfo.error && tempInfo.error.message) || String(tempInfo.error)))
          : null,
        !tempData
          ? h("div", { className: "dshi_loading" }, "加载中…")
          : h("div", { className: "dshi_items" },
              h("div", { className: "dshi_tempGrid" }, tempKeys.map(function (key) {
                var spec = tempSpecs && tempSpecs[key] && typeof tempSpecs[key] === "object" ? tempSpecs[key] : {};
                var changed = tempCurrent ? !Object.is(tempDraft[key], tempCurrent[key]) : false;
                var min = spec.min !== undefined ? String(spec.min) : undefined;
                var max = spec.max !== undefined ? String(spec.max) : undefined;
                var range = (min !== undefined ? min : "—") + " ~ " + (max !== undefined ? max : "—");
                return h("div", { className: "dshi_fieldRow", key: key, "data-temp-key": key },
                  // 中文主名在左（界面名主位）；符号名 + 单位缩成小字同一行，
                  // 方便对照文档 / 服务端参数名，又不抢视觉主位。
                  h("label", { className: "dshi_label", title: spec.description || key },
                    TEMPERATURE_LABELS[key] || String(key),
                    h("span", { style: { fontSize: "11px", color: "var(--dshi-text-dim)", fontWeight: 400 } },
                      " " + String(key) + (spec.unit ? "（" + spec.unit + "）" : "")),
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
                      "data-temp-input": key,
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
                      disabled: !tempDefaults,
                      onClick: function () { changeTemp(key, tempDefaults ? tempDefaults[key] : undefined); }
                    }, "默认")),
                  spec.description ? h("div", { className: "dshi_hint" }, String(spec.description)) : null);
              })),
              h("div", { className: "dshi_row" },
                h("button", { className: "dshi_btn", type: "button", "data-role": "temperature-reset-all", onClick: resetTempDefaults, disabled: !tempDefaults }, "恢复全部默认"),
                tempDirty ? h("button", {
                  className: "dshi_btn dshi_btnPrimary", type: "button",
                  "data-role": "temperature-save",
                  disabled: !!(tempSave && tempSave.busy) || !!tempInvalid || !!(tempPreview && tempPreview.loading),
                  onClick: saveTemperature
                }, tempSave && tempSave.busy ? "保存中…" : "保存热度参数") : null),
              tempPreview && tempPreview.loading ? h("div", { className: "dshi_loading" }, "预览计算中…") : null,
              tempInvalid
                ? h("div", { className: "dshi_error", "data-role": "temperature-invalid" },
                    "参数不合法：" + ((tempInvalid.message) || String(tempInvalid)))
                : null,
              tempPreview && tempPreview.data && tempDirty
                ? h("div", { className: "dshi_tempPreview", "data-role": "temperature-preview" },
                    h("div", { className: "dshi_cardTitle" }, "预览（不写盘）"),
                    h("div", { className: "dshi_hint" },
                      "分级分布（候选）：active " + String(tempPreview.data.candidate && tempPreview.data.candidate.tiers ? tempPreview.data.candidate.tiers.active : 0)
                      + " · cool " + String(tempPreview.data.candidate && tempPreview.data.candidate.tiers ? tempPreview.data.candidate.tiers.cool : 0)
                      + " · cold " + String(tempPreview.data.candidate && tempPreview.data.candidate.tiers ? tempPreview.data.candidate.tiers.cold : 0)
                      + " · frozen " + String(tempPreview.data.candidate && tempPreview.data.candidate.tiers ? tempPreview.data.candidate.tiers.frozen : 0)),
                    // 0.5-10（债 14e）：服务端跳过告警（已跳过 N 个无法读取的 topic 文件…）
                    // 必须渲染进预览块——预览少算时用户有权知道。无 warning 不出空节点。
                    typeof tempPreview.data.warning === "string" && tempPreview.data.warning !== ""
                      ? h("div", { className: "dshi_warn", "data-role": "temperature-preview-warning" }, "⚠ " + tempPreview.data.warning)
                      : null,
                    h("div", { className: "dshi_bgroup", "data-role": "temperature-cooling" },
                      h("div", { className: "dshi_cardTitle" }, "会冷却（" + tempCooling.length + "）"),
                      tempCooling.length > 0
                        ? h("div", { className: "dshi_items" }, tempCooling.map(tempTransitionLine))
                        : h("div", { className: "dshi_empty" }, "没有专题会因此降温。")),
                    h("div", { className: "dshi_bgroup", "data-role": "temperature-restoring" },
                      h("div", { className: "dshi_cardTitle" }, "会恢复（" + tempRestoring.length + "）"),
                      tempRestoring.length > 0
                        ? h("div", { className: "dshi_items" }, tempRestoring.map(tempTransitionLine))
                        : h("div", { className: "dshi_empty" }, "没有专题会因此回升。")),
                    h("div", { className: "dshi_hint", "data-role": "temperature-l1-delta" },
                      "L1 字符净变化（预估）：" + (typeof tempPreview.data.l1DeltaChars === "number"
                        ? (tempPreview.data.l1DeltaChars > 0 ? "+" : "") + String(tempPreview.data.l1DeltaChars)
                        : "0") + "（正=预计移回 L1，负=预计移出 L1；仅为估算）"))
                : null,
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
            disabled: !value || !draft || errorCount > 0
          }, "保存预算")));
      // 闪回卡片子页：只接线后端已有字段（budgets.spark 5 项），与预算子页共用
      // 同一份草稿（在哪页改都同步；保存仍在预算子页一次写入）。persona.maxChars
      // 属 L0，只在预算子页的「人设卡」卡里出现一次（0.5.0 转正去重）。
      // 越界提示直接复用 budgetDraftFieldErrors 的 spark.* 结果（#989e51），
      // 阈值与文案只有那一处，不另写一套。
      var sparkFieldErrors = Object.keys(fieldErrors).filter(function (path) {
        return path.indexOf("spark.") === 0;
      });
      var sparkPageBody = h("div", { className: "dshi_card", "data-role": "settings-spark" },
        h("div", { className: "dshi_row" },
          h("span", { className: "dshi_cardTitle" }, "闪回卡片"),
          h("span", { className: "dshi_titleSub" }, "L2 独立记忆卡；下面每一项都直接影响召回与投递")),
        h("div", { className: "dshi_hint" },
          "这些值与「预算」子页共用同一份草稿：在哪页修改都会同步；保存请回「预算」子页一次写入。"),
        value && draft ? h("div", { className: "dshi_items" },
          integerField("spark.maxChars"),
          h("div", { className: "dshi_hint" }, "一轮投递的闪回卡片文本总长超过它就发不出去（超出即改走外置摘要 / 分批）。"),
          integerField("spark.inlineMaxChars"),
          h("div", { className: "dshi_hint" }, "卡片正文短于它就整篇投递；长于它只发摘要 + 卡片 id。"),
          integerField("spark.maxCards"),
          h("div", { className: "dshi_hint" }, "一轮投递最多带这么多张闪回卡，超出的会被截断，防止刷屏。"),
          integerField("spark.seedCount"),
          h("div", { className: "dshi_hint" }, "每轮最多召回的种子素材条数；种子数 + 关联数不得超过单次最多卡片数。"),
          integerField("spark.linkCount"),
          h("div", { className: "dshi_hint" }, "每轮最多附带的 1 跳关联条数；种子数 + 关联数不得超过单次最多卡片数。"),
          h("div", { className: "dshi_hint", "data-role": "spark-pending-backend" },
            "回看天数等其余闪回卡片设置：待后端提供。"))
          : h("div", { className: "dshi_loading" }, snapshot && snapshot.status !== "ready" ? "设置命名空间不可用（服务端未注册 shiori 命名空间？）" : "加载中…"),
        sparkFieldErrors.length > 0
          ? h("div", { className: "dshi_blockError", "data-role": "spark-field-errors" },
            "闪回卡片有 " + sparkFieldErrors.length + " 处越界（保存按钮在「预算」页，越界期间不可用）：",
            sparkFieldErrors.map(function (path) {
              return h("div", { key: path }, fieldErrors[path]);
            }))
          : null);
      // 显隐表：四个 id 一一对应页面容器；未知 id 已在 settingsPageOf 回落 budget，
      // 这里再以 budget 兜底，保证任何输入都不会渲染出空白页。
      var settingsPageStyle = { display: "flex", flexDirection: "column", gap: "12px" };
      var settingsPageNode = function (id, body) {
        return h("div", { style: settingsPageStyle, "data-role": "settings-page-" + id, key: id },
          settingsHead(id),
          body);
      };
      var settingsPageElements = {
        budget: settingsPageNode("budget", budgetPageBody),
        temp: settingsPageNode("temp", temperatureCard),
        spark: settingsPageNode("spark", sparkPageBody),
        recall: settingsPageNode("recall",
          h(SemanticRecallPanel, { dsh: props.dsh, sessionId: props.sessionId, scope: scope })),
        // settingsPageNode(id, body) 只收一个 body 节点：多段内容必须包进 fragment，
        // 否则后面的节点会被静默丢掉（这里曾把 StatusTab 整个吞了）。
        danger: settingsPageNode("danger",
          h(fragment, null,
            h("div", { className: "dshi_hint" }, "这里的操作只动插件自己的记忆数据目录，日常用不到；平铺在这里是因为它本来就该能被找到，而不是藏在整理页的折叠里。"),
            h(StatusTab, { dsh: props.dsh, sessionId: props.sessionId, view: "danger", onSessionUnavailable: props.onSessionUnavailable }),
            // #0cf9c4 / 0.5.2：侧边栏入口开关（非破坏性，放在危险卡之后渲染——
            // 它自带 hooks，插在 StatusTab 之前会平移后者的 state 下标）。
            h(SidebarEntryPanel, { dsh: props.dsh, sessionId: props.sessionId })))
      };
      return h(fragment, null,
        h("div", { className: "dshi_settingsSeg", "data-role": "settings-seg" },
          SETTINGS_SUBPAGE_IDS.map(settingsTabButton)),
        settingsPageElements[settingsPage] || settingsPageElements.budget);
    }

    // ── 0.5 批次 13 · s2：设置页「向量召回」子页（F1b 块搬入）──────────────
    // 内容与 StatusTab 的语义召回卡同构：同一批模块级 helper（rebuildPhaseText /
    // downloadPhaseText / semanticProviderText / semanticReadyText）、同样的按钮
    // 文案与 data-role（download-error 等）、同一套 executeTool 保留名。状态由
    // 本组件自持——既有状态页的 hooks 顺序被外层测试按 states 下标冻结，不能把
    // 块里的 state 搬到别的组件再往回长。
    function SemanticRecallPanel(props) {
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
        if (!semantic || !semantic.enabled || rebuildRunning) return;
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
        if (!semantic || !semantic.enabled || dlRunning) return;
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
        if (!dlRunning) return;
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
                ? "当前 scope 还没有 active 卡片：先用 spark_save 保存几张带触发词的卡片，再来看看命中情况。"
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
      var editKindState = useState("l0");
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
      var indexStats = l1 ? soulIndexStats(l1.text) : null;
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
          h("div", { className: "dshi_hint" }, editKind === "l0"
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
            "记忆已在别处更新：你的草稿仍保留在编辑框里；点下方「刷新」取回最新版本后再保存。") : null),
        // 卡③ 每轮注入的顺序（数字来自 DTO，取不到写 —）
        h("div", { className: "dshi_card", "data-role": "soul-order-card" },
          h("div", { className: "dshi_row" },
            h("span", { className: "dshi_cardTitle" }, "每轮注入的顺序"),
            h("button", { className: "dshi_btn", onClick: load }, "刷新")),
          h("div", { className: "dshi_hint" }, "只读说明：下面五个数字来自 getStatus occupancy 与 getMemoryView，取不到就显示「—」，不做本地推算。"),
          h("div", { className: "dshi_items" },
            h("div", { className: "dshi_item", "data-role": "soul-order-1" },
              h("span", null, "1 人设卡（" + soulCharText(occupancy ? occupancy.l0Chars : undefined) + " 字，不计水位）")),
            h("div", { className: "dshi_item", "data-role": "soul-order-2" },
              h("span", null, "2 核心记忆（" + soulCharText(occupancy ? occupancy.l1Chars : undefined) + " 字，计水位）")),
            h("div", { className: "dshi_item", "data-role": "soul-order-3" },
              h("span", null, "3 专题索引（" + (indexStats ? String(indexStats.lines) : "—") + " 行 " + (indexStats ? String(indexStats.chars) : "—") + " 字，超硬水位从尾部截断）")),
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
                ? "当前 scope 没有 active 卡片：先用 spark_save 保存几张卡，运行一段时间后再来体检。"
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
    var TAB_ALIASES = { status: "overview", memory: "topics", graph: "flashbacks" };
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
      return h("div", rootProps,
        h("div", { className: "dshi_hero" },
          h("span", { className: "dshi_logo" }, "栞"),
          h("div", { className: "dshi_heroText" },
            h("div", { className: "dshi_title" }, "Shiori 记忆面板"),
            h("div", { className: "dshi_titleSub" }, "dsh-shiori · 原生 bundle 面板 · 记忆的分层视图"))),
        h("div", { className: "dshi_sticky" },
          // F7 黄条：只读态横幅（非报错、非红色；恢复写后随轮询自动消失）。
          readonlyNow ? h("div", { className: "dshi_roBanner", "data-role": "readonly-banner" }, readonlyBannerText(readonlyInfo)) : null,
          // S2-3：选择器统一成一条水平行（窄屏 flex-wrap 换行）：
          // 选工作区 / 选会话 / 记忆卡按钮 / 工作区默认卡（S2-3 从预算页搬来）。
          h("div", { className: "dshi_selectorRow", "data-role": "selector-row" },
            workspaceOptions.length > 0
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
              : null,
            h("label", { className: "dshi_label" }, "会话（宿主解析，owner 授权）",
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
                    }))),
            // S4 选卡按钮（评审 q-b8f480de923fa65d A）：壳条内的「会话顶部」，形态
            // 对齐既有 .dshi_btn；显示当前卡名（getStatus.scope），global 原样显示；
            // 窄屏卡名截断、全名走 title。不挤掉 / 不重排壳条既有按钮。
            h("button", {
              className: "dshi_btn",
              "data-role": "persona-card-btn",
              disabled: sessionId === "",
              title: "当前记忆卡：" + personaScopeNow + "（点击切换，下一轮对话生效）",
              onClick: function () {
                // 再展开时复位上一轮的「已切换」提示与错误（评审 attempt-3 非阻塞：
                // switched 提示不复位会一直挂着）。
                setPersonaUi({ open: !personaCardOpen, draft: personaScopeNow === "global" ? "" : personaScopeNow, error: null, switched: false });
              }
            }, h("span", { className: "dshi_personaName" }, "记忆卡：" + personaScopeNow)),
            // S2-3 工作区默认卡：与「选工作区」「选会话」同一水平行；人员卡列表
            // （getStatus.personas）非空时是下拉，空列表退回手填输入框（不锁死）。
            h("label", {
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
                }, defaultPersonaBusy ? "保存中…" : "保存默认卡")))),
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
            personaError ? ErrorBox(personaError) : null) : null,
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
                  activeTab === "overview" ? h(StatusTab, { dsh: props.dsh, sessionId: sessionId, view: "overview", onSessionUnavailable: noteSessionUnavailable }) : null,
                  activeTab === "budgets" ? h(BudgetsTab, { dsh: props.dsh, sessionId: sessionId, notifyRestart: notifyRestart }) : null,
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
                  activeTab === "candidates" && (modeStatus === null || mode === "active") ? h(CandidatesTab, { dsh: props.dsh, sessionId: sessionId, onSessionUnavailable: noteSessionUnavailable, readOnly: readonlyNow }) : null,
                  // 人设与核心（新页）：编辑 / 每轮注入顺序两张卡（选卡 13-5 已并入壳条）。
                  activeTab === "soul" && (modeStatus === null || mode === "active")
                    ? h(SoulTab, {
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
                  activeTab === "delivery" && (modeStatus === null || mode === "active") ? h(DeliveryCheckupTab, { dsh: props.dsh, sessionId: sessionId, onSessionUnavailable: noteSessionUnavailable }) : null,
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

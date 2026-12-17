import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createUiHarness } from "./ui-harness.mjs";

const harness = createUiHarness({ clientSource: fileURLToPath(new URL("../../client/index.js", import.meta.url)) });
test.after(() => harness.restore());

// 以实际挂载后的页签和页面独有内容验证别名，避免只测路由表本身。
const routes = [
  ["overview", "概览", "运行状态", "status"],
  ["topics", "专题记忆", "L3 主题记忆", "memory"],
  ["candidates", "专题整理", "索引与分组"],
  ["flashbacks", "闪回", "图谱", "graph"],
  ["soul", "人设与核心", "每轮注入的顺序"],
  ["delivery", "投递体检", "召回"],
  ["timeline", "最近变更", "每次记忆改动"],
  ["budgets", "设置", "数据与卸载"],
];

for (const [id, label, content, alias] of routes) {
  for (const tab of [id, alias].filter(Boolean)) {
    test("旧面板入口 " + tab + " → " + label, async () => {
      const scope = { getSnapshot: () => ({ status: "ready", revision: 1, value: {} }) };
      const dsh = { call: async () => ({}), configScope: () => scope };
      const panel = await harness.mount({ tab, dsh });
      try {
        panel.render();
        const buttons = panel.findAll("button").filter(button => {
          const classes = (button.getAttribute("class") || "").split(" ");
          return classes.includes("dshi_tabIco") && classes.includes("dshi_tabOn");
        });
        assert.deepEqual(buttons.map(button => panel.textOfEl(button)), [label]);
        assert.ok(panel.text().includes(content), panel.text().slice(-230));
        if (tab === "budgets") {
          for (const sub of ["budget", "temp", "spark", "recall", "danger"]) {
            assert.ok(panel.find('[data-role="settings-tab-' + sub + '"]'), sub);
          }
        }
      } finally {
        panel.unmount();
      }
    });
  }
}

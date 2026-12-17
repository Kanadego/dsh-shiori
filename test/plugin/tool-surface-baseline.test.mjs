import { test } from "node:test";
import assert from "node:assert/strict";
import { setupController } from "./onboarding-fixture.mjs";

// 只取控制器实际交给宿主的三字段，排除输出 schema、执行函数和管理 RPC。
function measure(tools) {
  let top = 0;
  let params = 0;
  for (const { description, inputSchema } of tools) {
    top += description.length;
    JSON.stringify(inputSchema, (key, value) => {
      if (key === "description" && typeof value === "string") params += value.length;
      return value;
    });
  }
  return { count: tools.length, top, params, total: top + params, json: JSON.stringify(tools).length };
}

test("0.6-01 基线模拟：完整注册顺序与仅过滤工具的开销（实际三档见 tool-modes）", async t => {
  const { registered } = await setupController(t, { topics: 0 });
  const full = registered.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  assert.deepEqual(full.map(tool => tool.name), [
    "soul_read", "soul_update", "memory_read", "memory_search", "memory_append", "memory_rewrite",
    "core_write", "topic_append", "topic_create", "memory_list_topics", "group_manage",
    "spark_save", "spark_read", "spark_update", "spark_forget", "spark_feedback", "spark_graph",
    "spark_link", "spark_unlink",
  ]);
  const hidden = new Set(["core_write", "topic_append", "group_manage", "spark_graph",
    "spark_link", "spark_unlink", "spark_feedback"]);
  const standard = full.filter(tool => !hidden.has(tool.name));
  const lite = standard.filter(tool => !["soul_update", "spark_forget"].includes(tool.name));
  for (const name of ["memory_append", "spark_save"]) {
    assert.match(lite.find(tool => tool.name === name).description, /proactively/i);
  }
  const result = [full, standard, lite].map(measure);
  t.diagnostic("UTF-16（实际注册 / 模拟标准 / 模拟轻量）" + JSON.stringify(result));
  // 0.6-07：三个 topic 参数改为省略字段，避免把两个别名误读成一个文件路径。
  // 本测试仅按工具名筛选，三档均比初始基线少 75 个字符。实际声明压缩见 tool-modes.test.mjs。
  assert.deepEqual(result, [
    { count: 19, top: 9725, params: 4387, total: 14112, json: 19088 },
    { count: 12, top: 4743, params: 2639, total: 7382, json: 10239 },
    { count: 10, top: 4198, params: 2364, total: 6562, json: 8876 },
  ]);
});

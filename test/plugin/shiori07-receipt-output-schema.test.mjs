// 0.7.0 回归：受保护事务（txMode + conflictMode）下的真实 DSH output 校验。
//
// 0.7.0 上线时写工具回执仍用 0.6 的 writeReceiptSchema，而 service 在受保护模式下
// 已返回 status/committed/error/refresh/baseline/dependencies/冲突编排字段；真实
// DSH runner 会先做 lossless JSON 检查，再按 additionalProperties:false 拒收。
// 本文件用本机真实 @deepseek-ai/dsh-tools 的 defineTool + validateJsonSchemaValue
// 覆盖：六种写工具成功回执、刷新失败 error/lastError、merged、candidate-saved、
// budget-exceeded、persona frozen，以及冲突候选存在时 memory_read/search 的
// candidates/conflictHint。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";

import { createShioriService } from "../../src/service/index.mjs";
import { createPersonaAdapter } from "../../src/plugin/persona.mjs";
import { createCompatTools, createTopicCreateTool } from "../../src/host/tools.mjs";
import { TOOL_OUTPUT_SCHEMAS, renderToolOutput } from "../../src/plugin/tool-schemas.mjs";

const GLOBAL_DSH_TOOLS = process.env.APPDATA
  ? path.join(process.env.APPDATA, "npm", "node_modules", "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai", "dsh-tools", "lib", "index.js")
  : null;

let dshTools = null;
try {
  dshTools = process.env.DSH_TOOLS_PATH
    ? await import(pathToFileURL(process.env.DSH_TOOLS_PATH).href)
    : await import("@deepseek-ai/dsh-tools");
} catch {
  if (GLOBAL_DSH_TOOLS && existsSync(GLOBAL_DSH_TOOLS)) {
    dshTools = await import(pathToFileURL(GLOBAL_DSH_TOOLS).href);
  }
}

const CLEANUP_RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };

function debugValue(value) {
  return JSON.stringify(value, (_key, v) => (v === undefined ? "[undefined]" : v));
}

test("0.7 真实 DSH output 校验：事务写回执与冲突候选提示全分支", async (t) => {
  if (!dshTools) {
    t.skip("real @deepseek-ai/dsh-tools not resolvable on this machine");
    return;
  }
  const { defineTool, validateJsonSchemaValue } = dshTools;
  assert.equal(typeof defineTool, "function");
  assert.equal(typeof validateJsonSchemaValue, "function");

  const base = await mkdtemp(path.join(tmpdir(), "shiori-07-receipt-schema-"));
  t.after(() => rm(base, CLEANUP_RM_OPTS));

  const root = path.join(base, "data");
  const scopeId = "amber";
  const sessionId = "schema-session";
  const personaAdapter = createPersonaAdapter({ dir: path.join(root, "persona"), scopeId, maxChars: 12000 });
  const service = await createShioriService({
    root, activeScopeId: scopeId, personaAdapter, txMode: true, conflictMode: true,
    // 仅指定 operationId 前缀触发刷新失败，其余写正常返回 committed。
    async refresh({ operationId }) {
      if (!operationId.startsWith("schema-refresh-fail")) return;
      const error = new Error("projection unavailable during schema regression");
      error.code = "PROJECTION_UNAVAILABLE";
      error.details = { operationId, retryable: true };
      throw error;
    },
  });
  const getSessionInfo = () => ({ sessionId, scopeId });
  const tools = [
    ...createCompatTools({
      service, getSessionInfo, config: { persona: { maxChars: 12000 } },
      editBaselineTracker: service.editBaselineTracker,
    }),
    createTopicCreateTool({ service, getSessionInfo }),
  ];
  const compiled = new Map();
  for (const tool of tools) {
    const defined = defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      isConcurrencySafe: () => false,
      async execute(args) {
        return tool.execute(args, { agent: { session: { id: sessionId } } });
      },
      output: { schema: TOOL_OUTPUT_SCHEMAS[tool.name], render: renderToolOutput },
    });
    compiled.set(tool.name, defined);
  }

  async function exec(name, args = {}) {
    const defined = compiled.get(name);
    assert.ok(defined, `${name} must be compiled by real defineTool`);
    const value = await defined.execute(args, { agent: { session: { id: sessionId } } });
    const violations = validateJsonSchemaValue(defined.output.schema, value, "value");
    assert.deepEqual(
      violations, [],
      `${name} output must pass the real DSH runner schema: ${JSON.stringify(violations)}; value=${debugValue(value)}`,
    );
    return value;
  }

  // ── 1) 六种写工具的 committed 回执：全部带事务字段且过真实校验 ──
  await exec("soul_read");
  const soulUpdated = await exec("soul_update", { content: "# 新卡\n正文", operationId: "schema-persona-commit" });
  assert.equal(soulUpdated.status, "committed");
  assert.equal(soulUpdated.committed, true);
  assert.equal(typeof soulUpdated.generation, "number");
  assert.equal(soulUpdated.error, null);
  assert.equal(soulUpdated.refresh.required, true);
  assert.equal(soulUpdated.refresh.ok, true);
  assert.equal(soulUpdated.refresh.attempts, 1);
  assert.equal(typeof soulUpdated.refresh.refreshedAt, "string");
  assert.ok(Array.isArray(soulUpdated.baseline) && soulUpdated.baseline.length > 0);
  assert.ok(Array.isArray(soulUpdated.dependencies) && soulUpdated.dependencies.length > 0);
  assert.equal(soulUpdated.conflictStatus, "none");

  const initialCore = await exec("memory_read");
  const coreWritten = await exec("core_write", {
    content: "甲\n\n乙", expectedRevision: initialCore.revision, operationId: "schema-core-write",
  });
  assert.equal(coreWritten.status, "committed");

  await exec("memory_read");
  const coreRewritten = await exec("memory_rewrite", { content: "甲改\n\n乙", operationId: "schema-core-rewrite" });
  assert.equal(coreRewritten.status, "committed");
  await exec("memory_read");
  const coreAppended = await exec("memory_append", { section: "追加", content: "更多。", operationId: "schema-core-append" });
  assert.equal(coreAppended.status, "committed");

  const topicCreated = await exec("topic_create", {
    topic: "schema-topic", title: "Schema 回归", summary: "输出 schema 回归专题", operationId: "schema-topic-create",
  });
  assert.equal(topicCreated.status, "committed");
  assert.equal(topicCreated.created, true);
  await exec("memory_read", { topic: "schema-topic" });
  const topicAppended = await exec("topic_append", {
    topic: "schema-topic", section: "节", content: "内容", operationId: "schema-topic-append",
  });
  assert.equal(topicAppended.status, "committed");
  await exec("memory_read", { topic: "schema-topic" });
  const topicRewritten = await exec("memory_rewrite", { topic: "schema-topic", content: "改内容", operationId: "schema-topic-rewrite" });
  assert.equal(topicRewritten.status, "committed");

  // ── 2) 提交成功但刷新失败：error + refresh.lastError 对象也必须过校验 ──
  await exec("memory_read");
  const refreshFailed = await exec("memory_rewrite", {
    content: "刷新失败后的正文。\n\n保留段。", operationId: "schema-refresh-fail-1",
  });
  assert.equal(refreshFailed.status, "committed_refresh_failed");
  assert.equal(refreshFailed.committed, true);
  assert.equal(refreshFailed.projection, "written-pending-projection");
  assert.equal(refreshFailed.error.code, "PROJECTION_UNAVAILABLE");
  assert.match(refreshFailed.error.message, /projection unavailable/);
  assert.deepEqual(refreshFailed.error.details, { operationId: "schema-refresh-fail-1", retryable: true });
  assert.equal(refreshFailed.refresh.required, true);
  assert.equal(refreshFailed.refresh.ok, false);
  assert.equal(refreshFailed.refresh.lastError.code, "PROJECTION_UNAVAILABLE");
  assert.equal(refreshFailed.refresh.refreshedAt, null);
  assert.match((await exec("memory_read")).content, /刷新失败后的正文/);

  // ── 3) stale baseline + 改不同段：安全合并回执（merged） ──
  const mergeBase = await exec("memory_read");
  await service.mutate({
    operationId: "schema-external-merge", editor: { actor: "dsh", sessionId: "other" },
    changes: [{ kind: "core", text: "刷新失败后的正文（外部）。\n\n保留段。", expectedRevision: mergeBase.revision }],
  });
  const merged = await exec("memory_rewrite", {
    content: "刷新失败后的正文。\n\n保留段。（本端）", operationId: "schema-safe-merge",
  });
  assert.equal(merged.status, "committed");
  assert.equal(merged.conflictStatus, "merged");
  assert.equal(merged.mergeAttempts, 1);
  assert.equal(merged.autoRetries, 0);

  // ── 4) 冲突落候选：candidate-saved 回执 + memory_read/search 的候选提示 ──
  const resetBase = await exec("memory_read");
  await exec("core_write", { content: "甲原\n\n乙原\n\n丙原", expectedRevision: resetBase.revision, operationId: "schema-reset-core" });
  const conflictBase = await exec("memory_read");
  await service.mutate({
    operationId: "schema-external-conflict", editor: { actor: "dsh", sessionId: "other" },
    changes: [{ kind: "core", text: "甲外\n\n乙原\n\n丙原", expectedRevision: conflictBase.revision }],
  });
  const candidate = await exec("memory_rewrite", {
    content: "甲端\n\n乙原\n\n丙原", operationId: "schema-conflict-candidate",
  });
  assert.equal(candidate.status, "conflict");
  assert.equal(candidate.committed, false);
  assert.equal(candidate.projection, "not-written");
  assert.equal(candidate.generation, null);
  assert.equal(candidate.conflictStatus, "candidate-saved");
  assert.equal(typeof candidate.candidateId, "string");
  assert.equal(candidate.frozen, false);
  assert.deepEqual(candidate.changes, []);
  assert.ok(Array.isArray(candidate.hunks) && candidate.hunks.length > 0);
  assert.ok(candidate.hunks.some((hunk) => hunk.type === "conflict"));

  const readWithCandidate = await exec("memory_read");
  assert.ok(Array.isArray(readWithCandidate.candidates) && readWithCandidate.candidates.length > 0);
  assert.ok(readWithCandidate.candidates.some((entry) => entry.marker === "conflict-candidate"
    && entry.candidateId === candidate.candidateId && entry.target === "core" && entry.status === "pending"));
  assert.equal(typeof readWithCandidate.conflictHint, "string");

  const searchWithCandidate = await exec("memory_search", { query: "核心" });
  assert.ok(Array.isArray(searchWithCandidate.candidates) && searchWithCandidate.candidates.length > 0);
  assert.ok(searchWithCandidate.candidates.some((entry) => entry.candidateId === candidate.candidateId));
  assert.equal(typeof searchWithCandidate.conflictHint, "string");

  // ── 5) 预算超限：未提交回执（generation=null、actualChars/maxChars/merged=null） ──
  await exec("memory_read");
  const budget = await exec("memory_rewrite", { content: "超".repeat(60000), operationId: "schema-budget-exceeded" });
  assert.equal(budget.status, "budget-exceeded");
  assert.equal(budget.committed, false);
  assert.equal(budget.projection, "not-written");
  assert.equal(budget.generation, null);
  assert.equal(budget.conflictStatus, "budget-exceeded");
  assert.equal(budget.maxChars, 10000);
  assert.equal(typeof budget.actualChars, "number");
  assert.ok(budget.actualChars > budget.maxChars);
  assert.equal(budget.merged, null);
  assert.deepEqual(budget.changes, []);

  // ── 6) 人格卡并发冲突：冻结回执（frozen=true、resolved 字段缺省） ──
  const personaBase = await exec("soul_read");
  await service.mutate({
    operationId: "schema-external-persona", editor: { actor: "dsh", sessionId: "other" },
    changes: [{ kind: "persona", text: "# 新卡\n外部改", expectedRevision: personaBase.revision }],
  });
  const frozen = await exec("soul_update", { content: "# 新卡\n本端改", operationId: "schema-persona-conflict" });
  assert.equal(frozen.status, "conflict");
  assert.equal(frozen.committed, false);
  assert.equal(frozen.projection, "not-written");
  assert.equal(frozen.generation, null);
  assert.equal(frozen.conflictStatus, "frozen");
  assert.equal(frozen.frozen, true);
  assert.equal(typeof frozen.candidateId, "string");
  assert.deepEqual(frozen.changes, []);
});

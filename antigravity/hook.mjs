// Shiori 0.7-02 · Antigravity 生命周期钩子入口（SessionStart / PreInvocation）。
//
// 契约：
// - 从 stdin 读取宿主发送的 camelCase JSON；
// - stdout 严格只输出单个 JSON 对象（{} 或 { injectSteps: [...] }），绝不输出诊断日志；
// - 缺策略（SHIORI_POLICY_MODULE 未配置）或缺宿主凭据时默认拒绝私有注入（输出 {}）；
// - 绝不创建写席位、绝不写 Shiori 业务库、同轮不重复注入。

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function resolveHostModule(relPath) {
  const localCandidate = path.resolve(HERE, "..", relPath);
  if (existsSync(localCandidate)) {
    return pathToFileURL(localCandidate).href;
  }
  const repoRoot = process.env.SHIORI_REPO_ROOT;
  if (typeof repoRoot === "string" && repoRoot.length > 0) {
    const envCandidate = path.resolve(repoRoot, relPath);
    if (existsSync(envCandidate)) {
      return pathToFileURL(envCandidate).href;
    }
  }
  return pathToFileURL(localCandidate).href;
}

export async function loadPolicyFromEnv(env = process.env) {
  const modPath = env.SHIORI_POLICY_MODULE;
  if (typeof modPath !== "string" || modPath.trim().length === 0) {
    return null;
  }
  const href = modPath.startsWith("file://") ? modPath : pathToFileURL(path.resolve(modPath)).href;
  const mod = await import(href);
  const rawCfg = typeof env.SHIORI_POLICY_CONFIG === "string" && env.SHIORI_POLICY_CONFIG.trim().length > 0
    ? JSON.parse(env.SHIORI_POLICY_CONFIG)
    : {};
  if (typeof mod.createBindingPolicy === "function") {
    return await mod.createBindingPolicy(rawCfg);
  }
  if (mod.bindingPolicy && typeof mod.bindingPolicy === "object") {
    return mod.bindingPolicy;
  }
  return null;
}

export async function createHookRuntimeFromEnv(env = process.env) {
  const [{ createAntigravityAdapter }, { createAntigravityReader }] = await Promise.all([
    import(resolveHostModule("src/host/antigravity-adapter.mjs")),
    import(resolveHostModule("src/host/antigravity-reader.mjs")),
  ]);

  const dataRoot = typeof env.SHIORI_DATA_ROOT === "string" && env.SHIORI_DATA_ROOT.trim().length > 0
    ? env.SHIORI_DATA_ROOT.trim()
    : null;
  const reader = dataRoot ? createAntigravityReader({ dataRoot }) : null;
  let libraryId = typeof env.SHIORI_LIBRARY_ID === "string" && env.SHIORI_LIBRARY_ID.trim().length > 0
    ? env.SHIORI_LIBRARY_ID.trim()
    : null;
  if (libraryId === null && reader !== null) {
    try {
      const meta = await reader.inspectMeta();
      libraryId = meta.libraryId;
    } catch {
      libraryId = null;
    }
  }
  const storeId = typeof env.SHIORI_STORE_ID === "string" && env.SHIORI_STORE_ID.trim().length > 0
    ? env.SHIORI_STORE_ID.trim()
    : null;
  const stateDir = typeof env.SHIORI_AG_STATE_DIR === "string" && env.SHIORI_AG_STATE_DIR.trim().length > 0
    ? env.SHIORI_AG_STATE_DIR.trim()
    : (typeof env.PLUGIN_DATA === "string" && env.PLUGIN_DATA.trim().length > 0 ? env.PLUGIN_DATA.trim() : null);
  const toolMode = typeof env.SHIORI_TOOL_MODE === "string" && env.SHIORI_TOOL_MODE.trim().length > 0
    ? env.SHIORI_TOOL_MODE.trim()
    : "standard";
  const l2Enabled = env.SHIORI_L2_ENABLED === "true" || env.SHIORI_L2_ENABLED === "1";

  const bindingPolicy = await loadPolicyFromEnv(env);
  return createAntigravityAdapter({
    bindingPolicy,
    reader,
    toolMode,
    libraryId,
    storeId,
    stateDir,
    l2Enabled,
  });
}

export async function runHookStdin({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env, adapter } = {}) {
  const chunks = [];
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) {
    stdout.write("{}\n");
    return {};
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    stderr.write("[shiori-hook] invalid JSON on stdin\n");
    stdout.write("{}\n");
    return {};
  }

  try {
    const hostAdapter = adapter ?? (await createHookRuntimeFromEnv(env));
    const outcome = await hostAdapter.handleHook(payload);
    const result = outcome?.hookResult && typeof outcome.hookResult === "object" ? outcome.hookResult : {};
    stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  } catch (error) {
    stderr.write(`[shiori-hook] error: ${error instanceof Error ? error.message : String(error)}\n`);
    stdout.write("{}\n");
    return {};
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  await runHookStdin();
}

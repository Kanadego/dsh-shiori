// Shiori 0.7-02 · Antigravity 生命周期钩子入口（SessionStart / PreInvocation）。
//
// 契约：
// - 从 stdin 读取宿主发送的 camelCase JSON；
// - stdout 严格只输出单个 JSON 对象（{} 或 { injectSteps: [...] }），绝不输出诊断日志；
// - 缺策略（SHIORI_POLICY_MODULE 未配置）或缺宿主凭据时默认拒绝私有注入（输出 {}）；
// - 绝不创建写席位、绝不写 Shiori 业务库、同轮不重复注入。

import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE_NAME = "shiori-antigravity.json";
const DEFAULT_AG_STORE_ID = "antigravity-local";

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function resolveConfigPath(env = process.env) {
  return nonEmptyString(env.SHIORI_AG_CONFIG)
    ?? (nonEmptyString(env.PLUGIN_DATA) ? path.join(env.PLUGIN_DATA.trim(), CONFIG_FILE_NAME) : path.join(HERE, CONFIG_FILE_NAME));
}

export function resolveSuggestedDataRoot(env = process.env) {
  return nonEmptyString(env.PLUGIN_DATA)
    ? path.join(env.PLUGIN_DATA.trim(), "shiori-data")
    : path.join(HERE, ".shiori-local-data");
}

/**
 * 读取可选的 Antigravity 插件本地配置文件（环境变量始终优先于配置文件）。
 * 查找顺序：SHIORI_AG_CONFIG（若显式指定则仅读该路径） -> <PLUGIN_DATA>/shiori-antigravity.json -> <插件目录>/shiori-antigravity.json。
 */
export function readAntigravityConfig(env = process.env) {
  const explicit = nonEmptyString(env.SHIORI_AG_CONFIG);
  const candidates = explicit
    ? [explicit]
    : [
        nonEmptyString(env.PLUGIN_DATA) ? path.join(env.PLUGIN_DATA.trim(), CONFIG_FILE_NAME) : null,
        path.join(HERE, CONFIG_FILE_NAME),
      ].filter(Boolean);
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function parsePersonaMaxChars(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(num) || num < 1 || num > 60000) return null;
  return num;
}

/**
 * 同步只读探测给定目录是否为已就绪的 Shiori 0.7 记忆库（不写盘、不跟随符号链接）。
 */
function hasValidV07LibrarySync(dirPath) {
  if (typeof dirPath !== "string" || dirPath.length === 0 || !path.isAbsolute(dirPath)) return false;
  try {
    const rootStat = lstatSync(dirPath);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return false;
    const manifestPath = path.join(dirPath, ".shiori-library.json");
    const manifestStat = lstatSync(manifestPath);
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) return false;
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    return parsed.schema === "shiori-library"
      && parsed.formatVersion === 2
      && parsed.productVersion === "0.7"
      && parsed.state === "ready"
      && typeof parsed.updatedAt === "string"
      && parsed.updatedAt.length > 0;
  } catch {
    return false;
  }
}

// Bound both hand-edited settings and changes from the panel to the same recall limits.
export function sparkBudgetSettings(cfg = {}) {
  const source = cfg.sparkBudgets ?? {};
  const within = (n, min, max, fallback) => Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  return {
    seedCount: within(source.seedCount, 1, 3, 3),
    linkCount: within(source.linkCount, 0, 2, 2),
    maxChars: within(source.maxChars, 1, 6000, 600),
  };
}

export function resolveRuntimeSettings(env = process.env) {
  const cfg = readAntigravityConfig(env);
  const suggestedDataRoot = resolveSuggestedDataRoot(env);
  const explicitDataRoot = nonEmptyString(env.SHIORI_DATA_ROOT) ?? nonEmptyString(cfg.dataRoot);
  const dataRoot = explicitDataRoot ?? (hasValidV07LibrarySync(suggestedDataRoot) ? suggestedDataRoot : null);
  const libraryId = nonEmptyString(env.SHIORI_LIBRARY_ID) ?? nonEmptyString(cfg.libraryId);
  const storeId = nonEmptyString(env.SHIORI_STORE_ID) ?? nonEmptyString(cfg.storeId);
  const stateDir = nonEmptyString(env.SHIORI_AG_STATE_DIR)
    ?? nonEmptyString(cfg.stateDir)
    ?? nonEmptyString(env.PLUGIN_DATA);
  const bindingRoot = nonEmptyString(env.SHIORI_BINDING_ROOT) ?? nonEmptyString(cfg.bindingRoot);
  const toolMode = nonEmptyString(env.SHIORI_TOOL_MODE) ?? nonEmptyString(cfg.toolMode) ?? "standard";
  const l2Enabled = env.SHIORI_L2_ENABLED !== undefined
    ? (env.SHIORI_L2_ENABLED === "true" || env.SHIORI_L2_ENABLED === "1")
    : cfg.l2Enabled === true;
  const repoRoot = nonEmptyString(env.SHIORI_REPO_ROOT) ?? nonEmptyString(cfg.repoRoot);
  const writeMode = nonEmptyString(env.SHIORI_WRITE_MODE)
    ?? nonEmptyString(env.SHIORI_AG_WRITE_MODE)
    ?? nonEmptyString(cfg.writeMode)
    ?? "";
  const writeEnabled = nonEmptyString(env.SHIORI_WRITE_ENABLED)
    ?? (cfg.writeEnabled === true ? "true" : "");
  const defaultPersona = nonEmptyString(env.SHIORI_DEFAULT_PERSONA) ?? nonEmptyString(cfg.defaultPersona);
  const personaMaxChars = parsePersonaMaxChars(env.SHIORI_PERSONA_MAX_CHARS)
    ?? parsePersonaMaxChars(cfg.personaMaxChars)
    ?? parsePersonaMaxChars(cfg.persona?.maxChars);
  return {
    cfg,
    dataRoot,
    dataRootConfigured: explicitDataRoot !== null,
    libraryId,
    storeId,
    stateDir,
    bindingRoot,
    toolMode,
    l2Enabled,
    repoRoot,
    writeMode,
    writeEnabled,
    defaultPersona,
    personaMaxChars,
    configPath: resolveConfigPath(env),
    suggestedDataRoot,
  };
}

export function resolveHostModule(relPath, env = process.env, cfg = null) {
  const localCandidate = path.resolve(HERE, "..", relPath);
  if (existsSync(localCandidate)) {
    return pathToFileURL(localCandidate).href;
  }
  const repoRoot = nonEmptyString(env?.SHIORI_REPO_ROOT) ?? nonEmptyString(cfg?.repoRoot);
  if (repoRoot !== null) {
    const envCandidate = path.resolve(repoRoot, relPath);
    if (existsSync(envCandidate)) {
      return pathToFileURL(envCandidate).href;
    }
  }
  return pathToFileURL(localCandidate).href;
}

export async function loadPolicyFromEnv(env = process.env, { dataRoot = null, libraryId = null, bindingRoot = null, cfg = null } = {}) {
  const modPath = nonEmptyString(env.SHIORI_POLICY_MODULE);
  if (modPath !== null) {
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
  if (env.SHIORI_POLICY_DISABLED === "1" || env.SHIORI_POLICY_DISABLED === "true") {
    return null;
  }
  const effDataRoot = nonEmptyString(dataRoot);
  const effLibraryId = nonEmptyString(libraryId);
  const effBindingRoot = nonEmptyString(bindingRoot) ?? nonEmptyString(env.SHIORI_BINDING_ROOT) ?? nonEmptyString(cfg?.bindingRoot);
  // 真实部署自动挂载：当 dataRoot 下已有 DSH 面板写出的 .shiori-binding 授权目录
  // （或显式配置了 SHIORI_BINDING_ROOT）时，自动创建真实 bindingStore + bindingPolicy；
  // 否则保持 null（fail-closed，兼容无策略单测）。
  const hasBindingStore = effBindingRoot !== null
    ? existsSync(effBindingRoot)
    : (effDataRoot !== null && existsSync(path.join(effDataRoot, ".shiori-binding")));
  if (effDataRoot !== null && effLibraryId !== null && hasBindingStore) {
    const [{ createBindingStore }, { createBindingPolicy }] = await Promise.all([
      import(resolveHostModule("src/storage/binding-store.mjs", env, cfg)),
      import(resolveHostModule("src/host/binding.mjs", env, cfg)),
    ]);
    const store = createBindingStore({
      libraryId: effLibraryId,
      dataRoot: effDataRoot,
      ...(effBindingRoot !== null ? { bindingRoot: effBindingRoot } : {}),
    });
    return createBindingPolicy({ store });
  }
  return null;
}

export async function createHookRuntimeFromEnv(env = process.env) {
  const settings = resolveRuntimeSettings(env);
  const [{ createAntigravityAdapter }, { createAntigravityReader }] = await Promise.all([
    import(resolveHostModule("src/host/antigravity-adapter.mjs", env, settings.cfg)),
    import(resolveHostModule("src/host/antigravity-reader.mjs", env, settings.cfg)),
  ]);

  const dataRoot = settings.dataRoot;
  const reader = dataRoot ? createAntigravityReader({ dataRoot }) : null;
  let libraryId = settings.libraryId;
  if (libraryId === null && reader !== null) {
    try {
      const meta = await reader.inspectMeta();
      libraryId = meta.libraryId;
    } catch {
      libraryId = null;
    }
  }
  const bindingPolicy = await loadPolicyFromEnv(env, {
    dataRoot,
    libraryId,
    bindingRoot: settings.bindingRoot,
    cfg: settings.cfg,
  });
  const storeId = settings.storeId ?? (bindingPolicy !== null ? DEFAULT_AG_STORE_ID : null);
  return createAntigravityAdapter({
    bindingPolicy,
    reader,
    toolMode: settings.toolMode,
    libraryId,
    storeId,
    stateDir: settings.stateDir,
    l2Enabled: settings.l2Enabled,
    sparkBudgets: sparkBudgetSettings(settings.cfg),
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

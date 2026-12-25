// Shiori 0.7-02 · Antigravity 标准输入输出只读 MCP Server。
//
// 契约：
// - stdio JSON-RPC 2.0 传输：stdout 严格只写 JSON-RPC 响应行，非协议信息一律走 stderr；
// - 只暴露受 toolMode 约束的纯只读工具；写工具、切卡与授权管理在声明和后端均拒绝；
// - 模型参数禁止传入身份/作用域字段；身份仅取 params._meta 与可信宿主配置；
// - 缺策略或宿主凭据时默认拒绝私有访问，不回退模拟身份。

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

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

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.rpcCode = code;
    this.data = data;
  }
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function mcpToolError(code, message) {
  const payload = { ok: false, error: { code, message } };
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: true,
  };
}

/**
 * 构造无传输层耦合的 MCP 请求处理器（供 stdio 与单测共同使用）。
 */
export function createMcpHandler({ adapter, serverInfo = { name: "shiori", version: "0.7.0" } } = {}) {
  if (!adapter || typeof adapter.listTools !== "function" || typeof adapter.executeTool !== "function") {
    throw new TypeError("createMcpHandler requires an antigravity adapter instance");
  }

  async function handleMethod(method, params) {
    const p = params === undefined || params === null ? {} : params;
    if (!isPlainRecord(p)) {
      throw new RpcError(-32602, "params must be a JSON object");
    }

    if (method === "initialize") {
      const protocolVersion = typeof p.protocolVersion === "string" && p.protocolVersion.length > 0
        ? p.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
      return {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo,
      };
    }

    if (method === "ping") {
      return {};
    }

    if (method === "tools/list") {
      return { tools: adapter.listTools() };
    }

    if (method === "resources/list") {
      return { resources: [] };
    }

    if (method === "resources/templates/list") {
      return { resourceTemplates: [] };
    }

    if (method === "tools/call") {
      if (typeof p.name !== "string" || p.name.length === 0) {
        throw new RpcError(-32602, "tools/call requires non-empty string `name`");
      }
      const args = p.arguments === undefined ? {} : p.arguments;
      if (!isPlainRecord(args)) {
        throw new RpcError(-32602, "tools/call `arguments` must be an object");
      }
      const meta = isPlainRecord(p._meta) ? p._meta : {};

      try {
        const result = await adapter.executeTool(p.name, args, meta);
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (error) {
        const code = typeof error?.code === "string" ? error.code : "INTERNAL_ERROR";
        const message = error instanceof Error ? error.message : String(error);
        if (code === "INVALID_INPUT" || code === "FORBIDDEN" || code === "NOT_FOUND") {
          if (code === "NOT_FOUND" && error?.details?.key !== undefined && error?.details?.tool === undefined) {
            // 专题/Spark 资源不存在属于业务只读结果，返回工具错误而非 JSON-RPC 参数错误
            return mcpToolError(code, message);
          }
          throw new RpcError(-32602, message, { code });
        }
        return mcpToolError(code, message);
      }
    }

    throw new RpcError(-32601, `Method not found: ${String(method)}`);
  }

  async function processMessage(request) {
    if (!isPlainRecord(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: isPlainRecord(request) && Object.hasOwn(request, "id") ? request.id : null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }

    const hasId = Object.hasOwn(request, "id") && request.id !== undefined;
    if (!hasId) {
      // JSON-RPC 2.0 通知（如 notifications/initialized）不产生响应。
      return null;
    }

    try {
      const result = await handleMethod(request.method, request.params);
      return { jsonrpc: "2.0", id: request.id, result };
    } catch (error) {
      if (error instanceof RpcError) {
        return {
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: error.rpcCode,
            message: error.message,
            ...(error.data !== undefined ? { data: error.data } : {}),
          },
        };
      }
      return {
        jsonrpc: "2.0",
        id: request.id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  return { processMessage, handleMethod };
}

export async function createServerAdapterFromEnv(env = process.env) {
  const hookMod = await import(pathToFileURL(path.join(HERE, "hook.mjs")).href);
  const settings = hookMod.resolveRuntimeSettings(env);
  const resolveMod = (relPath) => hookMod.resolveHostModule(relPath, env, settings.cfg);
  const [{ createAntigravityAdapter }, { createAntigravityReader }] = await Promise.all([
    import(resolveMod("src/host/antigravity-adapter.mjs")),
    import(resolveMod("src/host/antigravity-reader.mjs")),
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
  const bindingPolicy = await hookMod.loadPolicyFromEnv(env, {
    dataRoot,
    libraryId,
    bindingRoot: settings.bindingRoot,
    cfg: settings.cfg,
  });
  const storeId = settings.storeId ?? (bindingPolicy !== null ? "antigravity-local" : null);
  const stateDir = settings.stateDir;
  const toolMode = settings.toolMode;

  // 0.7 缺省只读；环境变量或本地配置显式要求时装配受控双向写协调器。
  const rawWriteMode = settings.writeMode;
  const writeFlag = settings.writeEnabled.toLowerCase();
  const WRITE_ON = new Set(["controlled", "dual", "write", "enabled", "on", "true", "1"]);
  const WRITE_OFF = new Set(["read-only", "readonly", "off", "false", "0", ""]);
  const writeModeNorm = rawWriteMode.toLowerCase();
  if (writeModeNorm.length > 0 && !WRITE_ON.has(writeModeNorm) && !WRITE_OFF.has(writeModeNorm)) {
    throw new Error("unsupported SHIORI_WRITE_MODE: " + rawWriteMode);
  }
  const writeRequested = WRITE_ON.has(writeModeNorm) || WRITE_ON.has(writeFlag);
  let writeCoordinator = null;
  let writeMode = "read-only";
  if (writeRequested) {
    if (dataRoot === null) {
      throw new Error("SHIORI_WRITE_MODE=controlled requires SHIORI_DATA_ROOT");
    }
    // 0.7 版本守卫：受控写路径先检查库版本，未升级的 0.6 库一律 fail-closed 拒绝写入。
    const {
      inspectLibrary,
      libraryStateError,
      UPGRADE_REQUIRED_CODE,
      LIBRARY_STATE_UNKNOWN_CODE,
    } = await import(resolveMod("src/storage/version-guard.mjs"));
    const inspected = await inspectLibrary(dataRoot);
    if (inspected.kind === "legacy-0.6" || inspected.kind === "upgrade-incomplete") {
      throw libraryStateError(
        UPGRADE_REQUIRED_CODE,
        inspected.kind === "legacy-0.6" ? "legacy-library-requires-copy-upgrade" : (inspected.reason ?? "upgrade-incomplete"),
        `refusing Antigravity controlled writes to un-upgraded library at ${inspected.root ?? dataRoot}`,
        { root: inspected.root ?? dataRoot, kind: inspected.kind },
      );
    }
    if (inspected.kind !== "v07" && inspected.kind !== "empty" && inspected.kind !== "root-missing") {
      throw libraryStateError(
        LIBRARY_STATE_UNKNOWN_CODE,
        inspected.reason ?? inspected.kind,
        `refusing Antigravity controlled writes to unverified library (${inspected.kind})`,
        { root: inspected.root ?? dataRoot, kind: inspected.kind },
      );
    }
    // 0.7-08：统一到 dataRoot/.shiori-tx + dataRoot/.shiori-lock（与 createFileStore 的
    // tx-coordinator 共用协调目录）。先按 tx-coordinator schema 初始化共享 state.json
    // （幂等；已有协调目录只校验不重建），再交给 write-coordinator 做外层短事务串行化。
    await mkdir(dataRoot, { recursive: true });
    const [{ openTxCoordinator }, { createWriteCoordinator }] = await Promise.all([
      import(resolveMod("src/storage/tx-coordinator.mjs")),
      import(resolveMod("src/host/write-coordinator.mjs")),
    ]);
    await openTxCoordinator({ root: dataRoot });
    const coordinator = await createWriteCoordinator({ dataRoot });
    writeCoordinator = coordinator;
    writeMode = "controlled";
    // 兼容占位：旧版本把 AG 外层锁放在 .shiori-ag-tx；现仅保留空目录以兼容既有诊断/
    // 回归断言，实际锁与协调状态全部落在 .shiori-tx / .shiori-lock，此处不再取任何锁。
    await mkdir(path.join(dataRoot, ".shiori-ag-tx"), { recursive: true });
  }
  return createAntigravityAdapter({
    bindingPolicy,
    reader,
    toolMode,
    libraryId,
    storeId,
    stateDir,
    writeCoordinator,
    writeMode,
  });
}

export async function startMcpServer({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env, adapter } = {}) {
  const hostAdapter = adapter ?? (await createServerAdapterFromEnv(env));
  const handler = createMcpHandler({ adapter: hostAdapter });

  const rl = createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      continue;
    }
    try {
      const response = await handler.processMessage(parsed);
      if (response !== null) {
        stdout.write(`${JSON.stringify(response)}\n`);
      }
    } catch (error) {
      stderr.write(`[shiori-mcp] unexpected error: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  await startMcpServer();
}

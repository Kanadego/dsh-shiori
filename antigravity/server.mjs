// Shiori 0.7 · Antigravity 标准输入输出 MCP Server（含可选 MCP App 管理面板协议）。
//
// 契约：
// - stdio JSON-RPC 2.0 传输：stdout 严格只写 JSON-RPC 响应行，非协议信息一律走 stderr；
// - 业务工具受 toolMode 与 writeMode 约束；高危管理/切卡/授权/裁决仍对模型永久禁止；
// - 模型参数禁止传入身份/作用域字段；身份仅取 params._meta 与可信宿主配置；
// - 缺策略或宿主凭据时默认拒绝私有访问，不回退模拟身份；
// - 挂载 appBackend 时遵循 SEP-1865 MCP Apps + Antigravity 扩展协议暴露 ui://shiori/panel.html、
//   shiori_open_panel 与仅 UI 可见的 shiori_app_rpc。

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

export const PANEL_RESOURCE_URI = "ui://shiori/panel.html";
export const PANEL_RESOURCE_MIME = "text/html;profile=mcp-app";
export const OPEN_PANEL_TOOL_NAME = "shiori_open_panel";
export const APP_RPC_TOOL_NAME = "shiori_app_rpc";

const PANEL_RESOURCE_DEF = Object.freeze({
  uri: PANEL_RESOURCE_URI,
  name: "shiori-panel",
  title: "Shiori 0.7 记忆管理面板",
  description: "Shiori 0.7 记忆管理面板（独立初始化、人设卡、核心记忆、专题、闪回图谱、冲突处理、共享授权与设置）",
  mimeType: PANEL_RESOURCE_MIME,
  _meta: {
    ui: { prefersBorder: false },
  },
});

const OPEN_PANEL_TOOL_DEF = Object.freeze({
  name: OPEN_PANEL_TOOL_NAME,
  description: "打开 Shiori 0.7 记忆管理面板（支持独立初始化、人设卡、核心记忆、专题、闪回图谱、冲突处理、共享授权与设置）",
  inputSchema: {
    type: "object",
    properties: {
      tab: { type: "string" },
    },
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  _meta: {
    ui: { resourceUri: PANEL_RESOURCE_URI },
    "com.google.antigravity/ui": {
      entrypoints: [
        { type: "aux_pane", title: "Shiori 记忆", hideFloatingComposer: true },
        { type: "global", title: "Shiori 记忆" },
      ],
    },
  },
});

const APP_RPC_TOOL_DEF = Object.freeze({
  name: APP_RPC_TOOL_NAME,
  description: "Shiori 0.7 MCP App 面板内部管理通道（仅界面可见与调用）",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string" },
      payload: { type: "object" },
    },
    required: ["action"],
    additionalProperties: false,
  },
  _meta: {
    ui: { visibility: ["app"] },
  },
});

const FRIENDLY_APP_ERROR_BY_CODE = Object.freeze({
  INVALID_INPUT: "提交的参数格式不正确，请检查后重试。",
  NOT_FOUND: "目标内容不存在或已被移除，请刷新后重试。",
  NOT_INITIALIZED: "记忆库尚未初始化，请先完成初始化。",
  UPGRADE_REQUIRED: "检测到 0.6 旧版记忆库，请先通过「复制升级」创建独立的 0.7 新库。",
  CONFLICT_LOCKED: "该人设存在未处理的并发冲突并已冻结，请先完成冲突裁决。",
  PERSONA_FROZEN: "该人设已冻结，请先完成冲突裁决后再编辑。",
  REVISION_CONFLICT: "内容刚刚被其他端更新过，请刷新后重试。",
  LIBRARY_CHANGED: "当前连接的记忆库已切换为另一份库，本次修改已拦截且未写入目标库；请刷新面板核对当前库后再操作。",
  ALREADY_EXISTS: "同名项目已存在，请更换标识或直接编辑。",
  BUDGET_REJECTED: "内容超出容量上限，请精简后再保存。",
  BUDGET_EXCEEDED: "内容超出容量上限，请精简后再保存。",
  LOCK_BUSY: "记忆库正在被另一端写入，请稍后重试。",
  UNAUTHORIZED: "当前操作未被授权，请刷新后重试。",
  UNSUPPORTED: "当前操作不受支持，请改用其他方案后重试。",
  READ_ONLY: "当前处于仅只读模式，已禁止通过面板修改记忆库；如需编辑，请先在「设置」中切回受控双向写入。",
});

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

function friendlyAppErrorMessage(code, rawMessage) {
  if (typeof rawMessage === "string" && /[\u4e00-\u9fff]/.test(rawMessage)) {
    return rawMessage;
  }
  return FRIENDLY_APP_ERROR_BY_CODE[code] ?? (rawMessage || "操作未能完成，请刷新后重试。");
}

/**
 * 构造无传输层耦合的 MCP 请求处理器（供 stdio 与单测共同使用）。
 * 未传入 appBackend 时保持与 0.7-02 只读/受控 MCP 契约逐字节兼容。
 */
export function createMcpHandler({
  adapter,
  getAdapter,
  appBackend = null,
  env = process.env,
  panelHtmlPath = null,
  serverInfo = { name: "shiori", version: "0.7.0" },
} = {}) {
  const resolveAdapter = typeof getAdapter === "function" ? getAdapter : () => adapter;
  const initialAdapter = resolveAdapter();
  if (!initialAdapter || typeof initialAdapter.listTools !== "function" || typeof initialAdapter.executeTool !== "function") {
    throw new TypeError("createMcpHandler requires an antigravity adapter instance");
  }
  const hasApp = appBackend !== null && appBackend !== undefined && typeof appBackend.handleAction === "function";

  function resolvePanelHtmlFile() {
    if (typeof panelHtmlPath === "string" && panelHtmlPath.trim().length > 0) {
      return panelHtmlPath.trim();
    }
    if (typeof env?.SHIORI_AG_PANEL_HTML === "string" && env.SHIORI_AG_PANEL_HTML.trim().length > 0) {
      return env.SHIORI_AG_PANEL_HTML.trim();
    }
    return path.join(HERE, "panel.html");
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
      const capabilities = hasApp
        ? {
            tools: { listChanged: true },
            resources: { subscribe: false, listChanged: false },
            extensions: {
              "io.modelcontextprotocol/ui": {
                mimeTypes: [PANEL_RESOURCE_MIME],
              },
            },
          }
        : {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          };
      return {
        protocolVersion,
        capabilities,
        serverInfo,
      };
    }

    if (method === "ping") {
      return {};
    }

    if (method === "tools/list") {
      const liveAdapter = resolveAdapter();
      const baseTools = liveAdapter.listTools();
      if (!hasApp) {
        return { tools: baseTools };
      }
      return {
        tools: [...baseTools, OPEN_PANEL_TOOL_DEF, APP_RPC_TOOL_DEF],
      };
    }

    if (method === "resources/list") {
      if (!hasApp) {
        return { resources: [] };
      }
      return { resources: [PANEL_RESOURCE_DEF] };
    }

    if (method === "resources/read") {
      if (!hasApp) {
        throw new RpcError(-32601, "Method not found: resources/read");
      }
      if (typeof p.uri !== "string" || p.uri.length === 0) {
        throw new RpcError(-32602, "resources/read requires non-empty string `uri`");
      }
      if (p.uri !== PANEL_RESOURCE_URI) {
        throw new RpcError(-32602, `Unknown resource URI: ${p.uri}`, { code: "NOT_FOUND" });
      }
      const htmlPath = resolvePanelHtmlFile();
      let text;
      try {
        text = await readFile(htmlPath, "utf8");
      } catch (error) {
        throw new RpcError(-32603, `Unable to read panel HTML asset: ${error instanceof Error ? error.message : String(error)}`);
      }
      return {
        contents: [
          {
            uri: PANEL_RESOURCE_URI,
            mimeType: PANEL_RESOURCE_MIME,
            text,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      };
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

      if (hasApp && p.name === OPEN_PANEL_TOOL_NAME) {
        for (const key of Object.keys(args)) {
          if (key !== "tab") {
            throw new RpcError(-32602, `${OPEN_PANEL_TOOL_NAME}: unknown argument "${key}"`, { code: "INVALID_INPUT" });
          }
        }
        if (args.tab !== undefined && typeof args.tab !== "string") {
          throw new RpcError(-32602, `${OPEN_PANEL_TOOL_NAME}: \`tab\` must be a string`, { code: "INVALID_INPUT" });
        }
        const launch = {
          ok: true,
          opened: true,
          tab: typeof args.tab === "string" && args.tab.trim().length > 0 ? args.tab.trim() : "overview",
          panelUri: PANEL_RESOURCE_URI,
        };
        return {
          content: [{ type: "text", text: "Shiori 0.7 管理面板已打开。" }],
          structuredContent: launch,
        };
      }

      if (hasApp && p.name === APP_RPC_TOOL_NAME) {
        for (const key of Object.keys(args)) {
          if (key !== "action" && key !== "payload") {
            throw new RpcError(-32602, `${APP_RPC_TOOL_NAME}: unknown argument "${key}"`, { code: "INVALID_INPUT" });
          }
        }
        if (typeof args.action !== "string" || args.action.length === 0) {
          throw new RpcError(-32602, `${APP_RPC_TOOL_NAME} requires non-empty string \`action\``, { code: "INVALID_INPUT" });
        }
        if (args.payload !== undefined && !isPlainRecord(args.payload)) {
          throw new RpcError(-32602, `${APP_RPC_TOOL_NAME}: \`payload\` must be an object`, { code: "INVALID_INPUT" });
        }
        try {
          const res = await appBackend.handleAction(args.action, args.payload ?? {});
          return {
            content: [{ type: "text", text: JSON.stringify(res) }],
            structuredContent: res,
          };
        } catch (error) {
          const code = typeof error?.code === "string" ? error.code : "INTERNAL_ERROR";
          const raw = error instanceof Error ? error.message : String(error);
          return mcpToolError(code, friendlyAppErrorMessage(code, raw));
        }
      }

      const meta = isPlainRecord(p._meta) ? p._meta : {};
      const liveAdapter = resolveAdapter();

      try {
        const result = await liveAdapter.executeTool(p.name, args, meta);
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

export async function createServerAdapterFromEnv(env = process.env, editSession = {}) {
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
    editSession,
    bindingPolicy,
    reader,
    toolMode,
    libraryId,
    storeId,
    stateDir,
    personaMaxChars: settings.personaMaxChars,
    writeCoordinator,
    writeMode,
  });
}

async function createSafeAdapterForAppServer(env, editSession) {
  try {
    return await createServerAdapterFromEnv(env, editSession);
  } catch (error) {
    // 独立 MCP App 模式遇到 0.6 旧库或待升级目录时，降级为只读 adapter 保持服务可启动，
    // 让管理面板顺利弹出 0.6 复制升级向导，同时绝不开放受控写入。
    if (error?.code === "UPGRADE_REQUIRED" || error?.code === "LIBRARY_STATE_UNKNOWN") {
      return createServerAdapterFromEnv({
        ...env,
        SHIORI_WRITE_MODE: "read-only",
        SHIORI_WRITE_ENABLED: "false",
      }, editSession);
    }
    throw error;
  }
}

/**
 * 构造可热重载的独立 MCP App 运行时（供 startMcpServer 与测试复用）。
 */
export async function createStandaloneMcpRuntime({ env = process.env, panelHtmlPath = null } = {}) {
  const appBackendPath = path.join(HERE, "app-backend.mjs");
  const { createAppBackend } = await import(pathToFileURL(appBackendPath).href);
  const editSession = {};
  let liveAdapter = await createSafeAdapterForAppServer(env, editSession);
  const appBackend = createAppBackend({
    env,
    onReload: async (nextEnv) => {
      liveAdapter = await createSafeAdapterForAppServer(nextEnv, editSession);
    },
  });
  const handler = createMcpHandler({
    getAdapter: () => liveAdapter,
    appBackend,
    env,
    panelHtmlPath,
  });
  return {
    handler,
    appBackend,
    getAdapter: () => liveAdapter,
  };
}

export async function startMcpServer({
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  env = process.env,
  adapter,
  appBackend,
  enableApp,
  panelHtmlPath = null,
} = {}) {
  const appBackendFile = path.join(HERE, "app-backend.mjs");
  const appDisabled = enableApp === false || env?.SHIORI_APP_DISABLED === "1" || env?.SHIORI_APP_DISABLED === "true";
  const shouldAttachApp = appBackend !== undefined
    ? appBackend !== null
    : (!appDisabled && existsSync(appBackendFile));

  const editSession = {};
  let liveAdapter = adapter ?? (shouldAttachApp
    ? await createSafeAdapterForAppServer(env, editSession)
    : await createServerAdapterFromEnv(env));

  let resolvedAppBackend = null;
  if (appBackend !== undefined) {
    resolvedAppBackend = appBackend;
  } else if (shouldAttachApp) {
    const { createAppBackend } = await import(pathToFileURL(appBackendFile).href);
    resolvedAppBackend = createAppBackend({
      env,
      onReload: async (nextEnv) => {
        liveAdapter = await createSafeAdapterForAppServer(nextEnv, editSession);
      },
    });
  }

  const handler = createMcpHandler({
    getAdapter: () => liveAdapter,
    appBackend: resolvedAppBackend,
    env,
    panelHtmlPath,
  });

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

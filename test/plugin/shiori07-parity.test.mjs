// 0.7-01 (T03) · 新旧入口逐项对照测试（主会话 / 子代理 / 跨会话 / 缺证据）
//
// 独立性：GOLDEN 是在改动前的基线 commit 481fff9 上用独立脚本 t03-capture.mjs 捕获的
// 原路径输出，原样内嵌在下方（只在内嵌 JSON 里保留当时随机生成的 spark id 作为对照样本）。
// 本测试在同一份合成夹具上同时跑：
//   旧路径 = controller 注册的 section providers / waterfall / pre-step / 直接工具执行 / management 读；
//   新入口 = dsh-adapter.readDshContext → controller.readContext → host/read-context.mjs；
// 再与 GOLDEN 逐项比较，并断言新入口不产生额外计数、不新增投递、不写库（文件树摘要不变）。
// 归一化（排除非业务差异）：spk-<16 hex> 随机 id → spk-<SPARK>；话题正文时间戳标题 → <TS>。

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createShioriPluginController } from "../../src/plugin/controller.mjs";
import { readDshContext, dshReadGate } from "../../src/host/dsh-adapter.mjs";
import { READ_SITES } from "../../src/host/read-context.mjs";

const DSH_HOME = await mkdtemp(path.join(tmpdir(), "shiori-t03-parity-dsh-"));
process.env.DSH_HOME = DSH_HOME;
const cleanups = [];
after(async () => {
  for (const run of cleanups) await run().catch(() => {});
  await rm(DSH_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
});

// ── 基线金样（commit 481fff9 旧路径独立捕获，未在新代码上重录） ─────────────────
const GOLDEN = {
  "start": {
    "sections": [
      "shiori:persona",
      "shiori:core"
    ],
    "toolCount": 19,
    "completeProbe": "unavailable",
    "l0l1Effective": "unknown"
  },
  "assemblies": [
    {
      "key": "main",
      "entryPersona": "GOLDEN-PERSONA-AMBER：你是琥珀。",
      "entryCore": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n\n\n## 主题记忆索引 / Topic memory index\n- ta [amber] — 甲摘要\n- tb [amber] — 乙摘要\n- tc [amber] — 丙摘要",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "GOLDEN-PERSONA-AMBER：你是琥珀。",
        "shiori:core": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n\n\n## 主题记忆索引 / Topic memory index\n- ta [amber] — 甲摘要\n- tb [amber] — 乙摘要\n- tc [amber] — 丙摘要"
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 1,
        "assembliesRefreshed": 1,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "main",
      "entryPersona": "GOLDEN-PERSONA-AMBER：你是琥珀。",
      "entryCore": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n\n\n## 主题记忆索引 / Topic memory index\n- ta [amber] — 甲摘要\n- tb [amber] — 乙摘要\n- tc [amber] — 丙摘要",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "GOLDEN-PERSONA-AMBER：你是琥珀。",
        "shiori:core": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n\n\n## 主题记忆索引 / Topic memory index\n- ta [amber] — 甲摘要\n- tb [amber] — 乙摘要\n- tc [amber] — 丙摘要"
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 1,
        "assembliesRefreshed": 1,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "subOrigin",
      "entryPersona": "",
      "entryCore": "",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "",
        "shiori:core": ""
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 1,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "subDepth",
      "entryPersona": "",
      "entryCore": "",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "",
        "shiori:core": ""
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 1,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "fork",
      "entryPersona": "GOLDEN-PERSONA-AMBER：你是琥珀。",
      "entryCore": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n\n\n## 主题记忆索引 / Topic memory index\n- ta [amber] — 甲摘要\n- tb [amber] — 乙摘要\n- tc [amber] — 丙摘要",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "GOLDEN-PERSONA-AMBER：你是琥珀。",
        "shiori:core": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n\n\n## 主题记忆索引 / Topic memory index\n- ta [amber] — 甲摘要\n- tb [amber] — 乙摘要\n- tc [amber] — 丙摘要"
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 1,
        "assembliesRefreshed": 1,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "sessionB",
      "entryPersona": "GOLDEN-PERSONA-COBALT：钴蓝人格卡。",
      "entryCore": "GOLDEN-COBALT-CORE：钴蓝核心规则。\n\n\n## 主题记忆索引 / Topic memory index\n- td [cobalt] — 丁摘要",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "GOLDEN-PERSONA-COBALT：钴蓝人格卡。",
        "shiori:core": "GOLDEN-COBALT-CORE：钴蓝核心规则。\n\n\n## 主题记忆索引 / Topic memory index\n- td [cobalt] — 丁摘要"
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 1,
        "assembliesRefreshed": 1,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "sessionB",
      "entryPersona": "GOLDEN-PERSONA-COBALT：钴蓝人格卡。",
      "entryCore": "GOLDEN-COBALT-CORE：钴蓝核心规则。\n\n\n## 主题记忆索引 / Topic memory index\n- td [cobalt] — 丁摘要",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "GOLDEN-PERSONA-COBALT：钴蓝人格卡。",
        "shiori:core": "GOLDEN-COBALT-CORE：钴蓝核心规则。\n\n\n## 主题记忆索引 / Topic memory index\n- td [cobalt] — 丁摘要"
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 1,
        "assembliesRefreshed": 1,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "missingNoId",
      "entryPersona": "",
      "entryCore": "",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "",
        "shiori:core": ""
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 1,
        "subagentGateSkips": 0,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "key": "nullAgent",
      "entryPersona": "",
      "entryCore": "",
      "result": {
        "host:context": "HOST-CTX",
        "shiori:persona": "",
        "shiori:core": ""
      },
      "names": [
        "host:context",
        "shiori:persona",
        "shiori:core"
      ],
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 1,
        "subagentGateSkips": 0,
        "preSteps": 0,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    }
  ],
  "assemblyFinal": {
    "assemblies": 5,
    "assembliesRefreshed": 5,
    "assembliesDiagnosticOnly": 2,
    "subagentGateSkips": 2,
    "preSteps": 0,
    "preStepDeliveries": 0,
    "preStepEmpty": 0,
    "toolCalls": 9,
    "workingDirectoryLookups": 0,
    "assemblyCompleteShadowed": 0,
    "assemblySkips": [],
    "assemblyProbe": "unavailable"
  },
  "preStep": [
    {
      "label": "subOrigin",
      "calls": 0,
      "decision": {
        "kind": "enter",
        "appended": []
      },
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 1,
        "preSteps": 1,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "label": "subDepth",
      "calls": 0,
      "decision": {
        "kind": "enter",
        "appended": []
      },
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 1,
        "preSteps": 1,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "label": "main-first",
      "calls": 1,
      "decision": {
        "kind": "enter",
        "appended": [
          {
            "id": "msg-cap-1",
            "role": "user",
            "source": {
              "kind": "shiori-sparks",
              "form": "recall",
              "deliveryId": "0fe2091c864c22aa141b68f5b990336435687185673e6ee0168ce5f47cda53d3",
              "scopeId": "amber",
              "sparkIds": [
                "spk-97d46c17f29a3951"
              ]
            },
            "text": "【记忆卡·非用户发言】\n[spark:spk-97d46c17f29a3951 rev1] 出差票据\n东京出差的报销票据放在蓝色封面的本子里。"
          }
        ]
      },
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 1,
        "preStepDeliveries": 1,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "label": "main-same-id-again",
      "calls": 0,
      "decision": {
        "kind": "enter",
        "appended": []
      },
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 1,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "label": "sessionB-empty",
      "calls": 0,
      "decision": {
        "kind": "enter",
        "appended": []
      },
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 1,
        "preStepDeliveries": 0,
        "preStepEmpty": 1,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "label": "missing",
      "calls": 0,
      "decision": {
        "kind": "enter",
        "appended": []
      },
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 1,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    },
    {
      "label": "nonHuman",
      "calls": 0,
      "decision": {
        "kind": "enter",
        "appended": []
      },
      "delta": {
        "assemblies": 0,
        "assembliesRefreshed": 0,
        "assembliesDiagnosticOnly": 0,
        "subagentGateSkips": 0,
        "preSteps": 1,
        "preStepDeliveries": 0,
        "preStepEmpty": 0,
        "toolCalls": 0,
        "workingDirectoryLookups": 0,
        "assemblyCompleteShadowed": 0
      }
    }
  ],
  "preStepAfterStop": {
    "calls": 0,
    "decision": {
      "kind": "enter",
      "appended": 0
    }
  },
  "toolModes": {
    "full": {
      "names": [
        "soul_read",
        "soul_update",
        "memory_read",
        "memory_search",
        "memory_append",
        "memory_rewrite",
        "core_write",
        "topic_append",
        "topic_create",
        "memory_list_topics",
        "group_manage",
        "spark_save",
        "spark_read",
        "spark_update",
        "spark_forget",
        "spark_feedback",
        "spark_graph",
        "spark_link",
        "spark_unlink"
      ],
      "profile": {
        "count": 19,
        "top": 9725,
        "params": 4387,
        "total": 14112,
        "json": 19088
      },
      "jsonLen": 19088
    },
    "standard": {
      "names": [
        "soul_read",
        "soul_update",
        "memory_read",
        "memory_search",
        "memory_append",
        "memory_rewrite",
        "topic_create",
        "memory_list_topics",
        "spark_save",
        "spark_read",
        "spark_update",
        "spark_forget"
      ],
      "profile": {
        "count": 12,
        "top": 3666,
        "params": 2563,
        "total": 6229,
        "json": 9086
      },
      "jsonLen": 9086
    },
    "lite": {
      "names": [
        "soul_read",
        "memory_read",
        "memory_search",
        "memory_append",
        "memory_rewrite",
        "topic_create",
        "memory_list_topics",
        "spark_save",
        "spark_read",
        "spark_update"
      ],
      "profile": {
        "count": 10,
        "top": 2884,
        "params": 2288,
        "total": 5172,
        "json": 7486
      },
      "jsonLen": 7486
    }
  },
  "readOld": {
    "amber": {
      "scope": "amber",
      "l0": {
        "text": "GOLDEN-PERSONA-AMBER：你是琥珀。",
        "chars": 26
      },
      "l1": {
        "text": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n\n\n## 主题记忆索引 / Topic memory index\n- ta [amber] — 甲摘要\n- tb [amber] — 乙摘要\n- tc [amber] — 丙摘要",
        "body": "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n",
        "chars": 123
      }
    },
    "cobalt": {
      "scope": "cobalt",
      "l0": {
        "text": "GOLDEN-PERSONA-COBALT：钴蓝人格卡。",
        "chars": 28
      },
      "l1": {
        "text": "GOLDEN-COBALT-CORE：钴蓝核心规则。\n\n\n## 主题记忆索引 / Topic memory index\n- td [cobalt] — 丁摘要",
        "body": "GOLDEN-COBALT-CORE：钴蓝核心规则。\n",
        "chars": 79
      }
    }
  },
  "toolReads": {
    "topics": [
      {
        "key": "ta",
        "title": "甲主题",
        "summary": "甲摘要",
        "scopeId": "amber",
        "bodyChars": null
      },
      {
        "key": "tb",
        "title": "乙主题",
        "summary": "乙摘要",
        "scopeId": "amber",
        "bodyChars": null
      },
      {
        "key": "tc",
        "title": "丙主题",
        "summary": "丙摘要",
        "scopeId": "amber",
        "bodyChars": null
      }
    ],
    "readContent": "## 2026-12-21 18:15 — 正文\n\n甲主题正文内容\n",
    "delta": {
      "assemblies": 0,
      "assembliesRefreshed": 0,
      "assembliesDiagnosticOnly": 0,
      "subagentGateSkips": 0,
      "preSteps": 0,
      "preStepDeliveries": 0,
      "preStepEmpty": 0,
      "toolCalls": 2,
      "workingDirectoryLookups": 0,
      "assemblyCompleteShadowed": 0
    }
  },
  "managementReadDelta": {
    "assemblies": 0,
    "assembliesRefreshed": 0,
    "assembliesDiagnosticOnly": 0,
    "subagentGateSkips": 0,
    "preSteps": 0,
    "preStepDeliveries": 0,
    "preStepEmpty": 0,
    "toolCalls": 0,
    "workingDirectoryLookups": 0,
    "assemblyCompleteShadowed": 0
  },
  "boundary": {
    "injectScope": {
      "ok": false,
      "code": "INVALID_INPUT",
      "message": "tool:memory_read: dangerous identity field \"scopeId\" cannot be passed in payloads; identity is resolved from trusted host evidence only"
    },
    "missingExec": {
      "ok": false,
      "code": "INVALID_INPUT",
      "message": "tool execution lacks trusted session evidence (exec.agent.session.id)"
    },
    "unknownTopic": {
      "ok": false,
      "code": "NOT_FOUND",
      "message": "topic \"zz\" 在可见 scope 中不存在（如需查看现有 topic 清单，请使用 memory_list_topics；传组 key 可读组成员目录）"
    },
    "liteSoulUpdate": {
      "registered": false
    },
    "liteSparkForget": {
      "registered": false
    },
    "standardCoreWrite": {
      "registered": false
    },
    "liteSoulRead": {
      "ok": true,
      "value": "{\"exists\":true,\"persona\":\"amber\",\"content\":\"GOLDEN-PERSONA-AMBER：你是琥珀。\",\"revision\":\"d300a2465a7f040360f1e9e8992676fea477a4402c8e43a7f0ce3e8a4aec30b6\"}"
    },
    "afterStop": {
      "ok": false,
      "code": "INVALID_STATE",
      "message": "controller is stopped or not started; tool dispatch refused"
    }
  }
};

const ALL_NAMES = GOLDEN.toolModes.full.names;
const PERSONA_AMBER = "GOLDEN-PERSONA-AMBER：你是琥珀。";
const PERSONA_COBALT = "GOLDEN-PERSONA-COBALT：钴蓝人格卡。";
const CORE_AMBER = "GOLDEN-AMBER-CORE：琥珀核心规则。\n- 回答简短。\n";
const CORE_COBALT = "GOLDEN-COBALT-CORE：钴蓝核心规则。\n";
const MSG = "我上次出差报账需要哪些票据？";
const humanMessage = (id, text) => ({ id, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] });

function normalizeVolatile(value) {
  if (typeof value === "string") {
    return value
      .replace(/spk-[0-9a-f]{16}/g, "spk-<SPARK>")
      .replace(/shiori-r\d+\.[A-Za-z0-9_-]+\.[0-9a-f]+/g, "shiori-r<VER>.<REV>")
      .replace(/## \d{4}-\d{2}-\d{2} \d{2}:\d{2} — /g, "## <TS> — ");
  }
  if (Array.isArray(value)) return value.map(normalizeVolatile);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) out[key] = normalizeVolatile(entry);
    return out;
  }
  return value;
}

function captureBindings() {
  const registered = { sections: [], tools: [], waterfall: null, preStep: null, sessionEvents: null, createUserMessageCalls: 0 };
  const factory = () => ({
    registerSystemSection(def) { registered.sections.push(def); return true; },
    registerAssembleWaterfall(handler) { registered.waterfall = handler; return true; },
    registerPreStep(handler) { registered.preStep = handler; return true; },
    subscribeSessionEvents(listener) { registered.sessionEvents = listener; return true; },
    async registerTool(def) { registered.tools.push(def); return true; },
    async loadCreateUserMessage() {
      return (input) => {
        registered.createUserMessageCalls += 1;
        return { id: `msg-cap-${registered.createUserMessageCalls}`, role: "user", content: input.content, source: input.source };
      };
    },
    disposeAll() { return { disposed: true, errors: [] }; },
    get diagnostics() {
      return {
        registeredSections: registered.sections.map((d) => d.name),
        registeredTools: registered.tools.map((t) => t.name),
        waterfall: true, preStep: true, sessionEvents: true,
      };
    },
  });
  factory.registered = registered;
  return factory;
}
const fakeCtx = (extra = {}) => ({ systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} }, on: () => () => {}, ...extra });

async function fixture(extra = {}, { seed = true, ctx = null } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "shiori-t03-parity-"));
  cleanups.push(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(dataRoot, "persona", "amber.md"), PERSONA_AMBER, "utf8");
  await writeFile(path.join(dataRoot, "persona", "cobalt.md"), PERSONA_COBALT, "utf8");
  await writeFile(path.join(dataRoot, ".shiori-library.json"), `${JSON.stringify({
    schema: "shiori-library", productVersion: "0.7", formatVersion: 2,
    state: "ready", origin: "fresh", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z",
  }, null, 2)}\n`, "utf8");
  const bindings = captureBindings();
  const controller = await createShioriPluginController(ctx ?? fakeCtx(), {
    mode: "active", allowActive: true, dataRoot, stateRoot, ownerId: "local", defaultPersona: "amber",
    sessionPersonas: [{ sessionId: "s-b", persona: "cobalt" }], l2: { enabled: true }, ...extra,
  }, { bindings });
  const started = await controller.start();
  const owner = (sid) => ({ session: { id: sid }, source: "panel-rpc", principal: { kind: "owner" } });
  if (seed) {
    const call = (sid, name, args) => controller.management.executeTool(owner(sid), { name, args });
    await call("s-main", "core_write", { content: CORE_AMBER, expectedRevision: null });
    await call("s-main", "topic_create", { topic: "ta", title: "甲主题", summary: "甲摘要" });
    await call("s-main", "topic_create", { topic: "tb", title: "乙主题", summary: "乙摘要" });
    await call("s-main", "topic_create", { topic: "tc", title: "丙主题", summary: "丙摘要" });
    await call("s-main", "topic_append", { topic: "ta", section: "正文", content: "甲主题正文内容" });
    await call("s-main", "spark_save", { title: "出差票据", content: "东京出差的报销票据放在蓝色封面的本子里。", triggers: ["出差", "票据"], vitality: "evergreen" });
    await call("s-main", "spark_save", { title: "会议纪要", content: "每周一上午整理上上周的会议纪要。", triggers: ["会议"], vitality: "evergreen" });
    await call("s-b", "core_write", { content: CORE_COBALT, expectedRevision: null });
    await call("s-b", "topic_create", { topic: "td", title: "丁主题", summary: "丁摘要" });
  }
  return { base, dataRoot, stateRoot, bindings, registered: bindings.registered, controller, started };
}

const AGENTS = {
  main: { session: { id: "s-main" } },
  subOrigin: { session: { id: "s-sub-origin", header: { origin: "subagent" } } },
  subDepth: { session: { id: "s-sub-depth", header: { delegationDepth: 2 } } },
  fork: { session: { id: "s-fork", header: { parentSession: { id: "s-main" } } } },
  sessionB: { session: { id: "s-b" } },
  missingNoId: { session: {} },
};

async function hostAssemble(registered, agent) {
  const entry = { sections: [{ name: "host:context", text: "HOST-CTX" }, ...registered.sections.map((d) => ({ name: d.name, text: d.text({ agent }) }))], contexts: [], tools: [], variables: {} };
  const result = await registered.waterfall(entry, { agent }, async () => entry);
  const pick = (r) => Object.fromEntries(r.sections.map((s) => [s.name, s.text]));
  return { entry: pick(entry), result: pick(result), names: result.sections.map((s) => s.name) };
}
const counters = (controller) => {
  const d = controller.diagnostics();
  const c = d.counters ?? d;
  return {
    assemblies: c.assemblies, assembliesRefreshed: c.assembliesRefreshed, assembliesDiagnosticOnly: c.assembliesDiagnosticOnly,
    subagentGateSkips: c.subagentGateSkips, preSteps: c.preSteps, preStepDeliveries: c.preStepDeliveries, preStepEmpty: c.preStepEmpty,
    toolCalls: c.toolCalls, workingDirectoryLookups: c.workingDirectoryLookups, assemblyCompleteShadowed: c.assemblyCompleteShadowed,
  };
};
const delta = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, (typeof a[k] === "number" ? (b[k] ?? 0) - a[k] : null)]));
const zerosOf = (a) => Object.fromEntries(Object.keys(a).map((k) => [k, 0]));

async function treeDigest(root) {
  const out = {};
  async function walk(dir, rel) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { await walk(abs, relative); continue; }
      const bytes = await readFile(abs);
      out[relative] = `${createHash("sha256").update(bytes).digest("hex")}:${bytes.length}`;
    }
  }
  await walk(root, "");
  return out;
}

async function attempt(fn) {
  try {
    const value = await fn();
    return { ok: true, value: typeof value === "string" ? value : JSON.stringify(value).slice(0, 160) };
  } catch (error) {
    return { ok: false, code: error.code, message: error.message };
  }
}

const RUNTIME_ACTIVE = { started: true, banned: false, l2Enabled: true, completeShadowed: false, degraded: false };

// ── A. 装配 / 两块 section / waterfall 门控：旧路径 == 金样，新入口 == 旧路径可见性 ──
test("新旧对照 A：装配两块 section、作用域、门控与金样一致（主会话/子代理/跨会话/缺证据）", async () => {
  const f = await fixture();
  try {
    const startedView = { sections: f.started.sections, toolCount: f.started.tools.length, completeProbe: f.started.completeProbe, l0l1Effective: f.started.l0l1Effective };
    assert.deepEqual(normalizeVolatile(startedView), GOLDEN.start);
    const seq = ["main", "main", "subOrigin", "subDepth", "fork", "sessionB", "sessionB", "missingNoId", "nullAgent"];
    const treeBefore = await treeDigest(f.base);
    const cBefore = counters(f.controller);
    const callsBefore = f.registered.createUserMessageCalls;
    const actualAssemblies = [];
    for (const key of seq) {
      const agent = key === "nullAgent" ? null : AGENTS[key];
      const before = counters(f.controller);
      const old = await hostAssemble(f.registered, agent);
      const after = counters(f.controller);
      actualAssemblies.push({ key, entryPersona: old.entry["shiori:persona"], entryCore: old.entry["shiori:core"], result: old.result, names: old.names, delta: delta(before, after) });
      // 新入口：同一份可信 agent，一次只读快照（仍不投递、不写库）。逐次隔离新旧路径的影响。
      const snapTreeBefore = await treeDigest(f.base);
      const snapCounterBefore = counters(f.controller);
      const snapCallsBefore = f.registered.createUserMessageCalls;
      const snap = await readDshContext(f.controller, { agent, kind: "context", message: MSG });
      assert.deepEqual(delta(snapCounterBefore, counters(f.controller)), zerosOf(snapCounterBefore), `readContext 不应改计数（${key}）`);
      assert.equal(f.registered.createUserMessageCalls - snapCallsBefore, 0, `readContext 不应投递（${key}）`);
      assert.deepEqual(await treeDigest(f.base), snapTreeBefore, `readContext 不应写库（${key}）`);
      assert.equal(snap.gates.personaSection.site, "section:persona");
      assert.equal(snap.gates.coreSection.site, "section:core");
      assert.equal(snap.gates.assemble.site, "assemble");
      assert.equal(snap.gates.preStep.site, "pre-step");
      assert.equal(snap.gates.read.site, "read");
      if (key === "subOrigin" || key === "subDepth") {
        // 0.7 T05 新边界（0.6 旧值对比）：
        // 0.6 基线曾允许子代理在只读查询返回 amber 人设、core 与 3 个私有 topic（snap.persona.name="amber",
        // snap.directory.topics.length=3）；0.7 T05 收紧为子代理零注入、零私有元信息、仅查显式 visibility="public" Topic。
        assert.equal(snap.gates.personaSection.decision, "skip");
        assert.equal(snap.gates.personaSection.gate, "subagent");
        assert.equal(snap.gates.coreSection.decision, "skip");
        assert.equal(snap.gates.assemble.decision, "skip");
        assert.equal(snap.gates.assemble.counter, "subagentGateSkips");
        assert.equal(old.entry["shiori:persona"], "");
        assert.equal(old.entry["shiori:core"], "");
        assert.equal(old.result["shiori:persona"], "");
        assert.equal(old.result["shiori:core"], "");
        assert.equal(snap.gates.preStep.gate, "subagent");
        assert.equal(snap.gates.read.decision, "allow");
        assert.equal(snap.sparkPlan.skipped, "subagent");
        assert.equal(snap.sparkPlan.text, "");
        assert.equal(snap.scope, null);
        assert.equal(snap.persona, null);
        assert.equal(snap.core, null);
        assert.equal(snap.directory.topics.length, 0);
        assert.equal(snap.directory.total, 0);
      } else if (key === "missingNoId" || key === "nullAgent") {
        // 0.6 诊断装配：两块 section 空、waterfall 不计 assemblies 只计 diagnosticOnly；新入口拒绝读业务。
        assert.equal(snap.gates.personaSection.gate, "missing-evidence");
        assert.equal(snap.gates.coreSection.gate, "missing-evidence");
        assert.equal(snap.gates.assemble.gate, "missing-evidence");
        assert.equal(snap.gates.assemble.counter, "assembliesDiagnosticOnly");
        assert.equal(snap.gates.preStep.gate, "missing-evidence");
        assert.equal(snap.gates.read.decision, "deny");
        assert.equal(snap.gates.read.gate, "missing-evidence");
        assert.equal(snap.scope, null);
        assert.equal(snap.persona, null);
        assert.equal(snap.core, null);
        assert.equal(snap.directory, null);
        assert.equal(snap.sparkPlan, null);
        assert.deepEqual(snap.tools, { mode: "full", names: ALL_NAMES });
        assert.equal(old.entry["shiori:persona"], "");
        assert.equal(old.result["shiori:persona"], "");
        assert.equal(old.result["shiori:core"], "");
      } else {
        const expectScope = key === "sessionB" ? "cobalt" : "amber";
        const expectKeys = expectScope === "amber" ? ["ta", "tb", "tc"] : ["td"];
        // 逐项：作用域、人设 L0、Core L1、专题目录、工具、Spark 计划。
        assert.equal(snap.scope.sessionId, AGENTS[key].session.id);
        assert.equal(snap.scope.persona, expectScope);
        assert.equal(snap.scope.scopeId, expectScope);
        assert.equal(snap.scope.ownerId, "local");
        assert.equal(snap.scope.source, "read-context");
        assert.equal(snap.scope.workspace, null);
        assert.equal(snap.gates.personaSection.decision, "allow");
        assert.equal(snap.gates.coreSection.decision, "allow");
        assert.equal(snap.gates.assemble.decision, "allow");
        assert.equal(snap.gates.preStep.decision, "allow");
        assert.equal(snap.gates.read.decision, "allow");
        assert.equal(old.entry["shiori:persona"], snap.persona.text);
        assert.equal(old.result["shiori:persona"], snap.persona.text);
        assert.equal(old.entry["shiori:core"], snap.core.text);
        assert.equal(old.result["shiori:core"], snap.core.text);
        assert.equal(snap.core.text.length, snap.core.chars ?? snap.core.text.length);
        assert.deepEqual(snap.directory.topics.map((t) => t.key), expectKeys);
        assert.deepEqual(snap.directory.topics.map((t) => t.scopeId), expectKeys.map(() => expectScope));
        assert.deepEqual([...snap.tools.names], f.registered.tools.map((t) => t.name));
        if (expectScope === "amber") {
          assert.equal(snap.sparkPlan.skipped, null);
          assert.equal(snap.sparkPlan.delivered.length, 1);
          assert.equal(snap.sparkPlan.delivered[0].revision, 1);
          assert.equal(snap.sparkPlan.text, `【记忆卡·非用户发言】\n[spark:${snap.sparkPlan.delivered[0].id} rev1] 出差票据\n东京出差的报销票据放在蓝色封面的本子里。`);
          assert.equal(snap.sparkPlan.chars, snap.sparkPlan.text.length);
        } else {
          assert.equal(snap.sparkPlan.skipped, null);
          assert.equal(snap.sparkPlan.text, "");
          assert.equal(snap.sparkPlan.chars, 0);
          assert.deepEqual(snap.sparkPlan.delivered, []);
        }
      }
    }
    const d = f.controller.diagnostics();
    const actualFinal = { ...counters(f.controller), assemblySkips: d.counters?.assemblySkips ?? d.assemblySkips ?? [], assemblyProbe: d.counters?.assemblyCompleteProbe ?? d.assemblyCompleteProbe };
    assert.deepEqual(normalizeVolatile(actualAssemblies), normalizeVolatile(GOLDEN.assemblies));
    assert.deepEqual(normalizeVolatile(actualFinal), normalizeVolatile(GOLDEN.assemblyFinal));
    // 旧路径装配产生的计数已由金样逐项核对；新入口逐次零副作用已在上方循环内断言。
    assert.equal(f.registered.createUserMessageCalls - callsBefore, 0);
  } finally { await f.controller.stop(); }
});

// ── B. pre-step 投递计划、子代理跳过、去重与金样 ─────────────────────────────
test("新旧对照 B：Spark 投递计划、子代理与缺证据跳过、同 id 去重与金样一致", async () => {
  const f = await fixture();
  try {
    const pre = f.registered.preStep;
    const treeBefore = await treeDigest(f.base);
    const cBefore = counters(f.controller);
    const callsBefore = f.registered.createUserMessageCalls;
    // 新入口在旧路径投递前先给出计划；重复读取也不累积副作用。
    const planMain0 = await readDshContext(f.controller, { agent: AGENTS.main, kind: "spark-plan", message: MSG });
    const planMain1 = await readDshContext(f.controller, { agent: AGENTS.main, kind: "spark-plan", message: MSG });
    const planFork = await readDshContext(f.controller, { agent: AGENTS.fork, kind: "spark-plan", message: MSG });
    const planSubOrigin = await readDshContext(f.controller, { agent: AGENTS.subOrigin, kind: "spark-plan", message: MSG });
    const planSubDepth = await readDshContext(f.controller, { agent: AGENTS.subDepth, kind: "spark-plan", message: MSG });
    const planMissing = await readDshContext(f.controller, { agent: { session: {} }, kind: "spark-plan", message: MSG });
    const planNull = await readDshContext(f.controller, { agent: null, kind: "spark-plan", message: MSG });
    const mainFirstGolden = GOLDEN.preStep.find((s) => s.label === "main-first").decision.appended[0];
    assert.equal(normalizeVolatile(planMain0.sparkPlan.text), normalizeVolatile(mainFirstGolden.text));
    assert.deepEqual(planMain0.sparkPlan.delivered.map((d) => d.revision), [1]);
    assert.equal(planMain0.sparkPlan.chars, planMain0.sparkPlan.text.length);
    assert.deepEqual(planMain0.sparkPlan.dropped, []);
    assert.deepEqual(planMain1.sparkPlan, planMain0.sparkPlan);
    assert.equal(planMain0.sparkPlan.skipped, null);
    assert.equal(planFork.gates.assemble.decision, "allow"); // parentSession 只是普通 fork，不是子代理
    assert.equal(planFork.sparkPlan.text, planMain0.sparkPlan.text);
    for (const snap of [planSubOrigin, planSubDepth]) {
      assert.equal(snap.gates.personaSection.decision, "skip");
      assert.equal(snap.gates.assemble.gate, "subagent");
      assert.equal(snap.gates.preStep.gate, "subagent");
      assert.equal(snap.gates.read.decision, "allow");
      assert.deepEqual(snap.sparkPlan, { text: "", chars: 0, delivered: [], dropped: [], skipped: "subagent" });
    }
    for (const snap of [planMissing, planNull]) {
      assert.equal(snap.gates.assemble.gate, "missing-evidence");
      assert.equal(snap.gates.preStep.gate, "missing-evidence");
      assert.equal(snap.gates.read.gate, "missing-evidence");
      assert.equal(snap.scope, null);
      assert.equal(snap.sparkPlan, null);
    }
    assert.deepEqual(delta(cBefore, counters(f.controller)), zerosOf(cBefore));
    assert.equal(f.registered.createUserMessageCalls - callsBefore, 0);
    assert.deepEqual(await treeDigest(f.base), treeBefore);

    // 旧路径 pre-step 逐步执行（与基线捕获脚本同一序列）。
    const steps = [];
    const step = async (label, agent, msg) => {
      const before = counters(f.controller);
      const localCallsBefore = f.registered.createUserMessageCalls;
      const decision = await pre({ agent, messages: [msg] }, async () => ({ kind: "enter", messages: [] }));
      const after = counters(f.controller);
      const record = {
        label,
        calls: f.registered.createUserMessageCalls - localCallsBefore,
        decision: { kind: decision.kind, appended: decision.messages.map((m) => ({ id: m.id, role: m.role, source: m.source, text: m.content?.[0]?.text })) },
        delta: delta(before, after),
      };
      steps.push(record);
      return record;
    };
    const subOriginStep = await step("subOrigin", AGENTS.subOrigin, humanMessage("m-sub-1", MSG));
    const subDepthStep = await step("subDepth", AGENTS.subDepth, humanMessage("m-sub-2", MSG));
    const firstStep = await step("main-first", AGENTS.main, humanMessage("m-main-1", MSG));
    const dupStep = await step("main-same-id-again", AGENTS.main, humanMessage("m-main-1", MSG));
    await step("sessionB-empty", AGENTS.sessionB, humanMessage("m-b-1", "钴蓝核心规则是什么"));
    await step("missing", undefined, humanMessage("m-missing", MSG));
    await step("nonHuman", AGENTS.main, { id: "m-sys", role: "system", content: [{ type: "text", text: MSG }] });
    assert.deepEqual(normalizeVolatile(steps), normalizeVolatile(GOLDEN.preStep));
    // 不重复投递：重复同 id 与子代理轮都不追加消息；首轮投递与事先拿到的新入口计划逐字同源。
    assert.equal(subOriginStep.calls, 0);
    assert.equal(subDepthStep.calls, 0);
    assert.equal(dupStep.calls, 0);
    assert.equal(firstStep.calls, 1);
    assert.equal(firstStep.decision.appended.length, 1);
    const appended = firstStep.decision.appended[0];
    assert.equal(appended.text, planMain0.sparkPlan.text);
    assert.deepEqual(appended.source.sparkIds, planMain0.sparkPlan.delivered.map((d) => d.id));
    assert.equal(appended.source.deliveryId, mainFirstGolden.source.deliveryId);
    assert.equal(appended.source.scopeId, "amber");
    assert.equal(appended.source.form, "recall");

    await f.controller.stop();
    const beforeStopCalls = f.registered.createUserMessageCalls;
    const decision = await pre({ agent: AGENTS.main, messages: [humanMessage("m-main-2", MSG)] }, async () => ({ kind: "enter", messages: [] }));
    const afterStop = { calls: f.registered.createUserMessageCalls - beforeStopCalls, decision: { kind: decision.kind, appended: decision.messages.length } };
    assert.deepEqual(afterStop, GOLDEN.preStepAfterStop);
    // 停用后的新入口：门控拒绝读，不抛错、不读业务；工具目录枚举仍可用（纯能力）。
    const stopped = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(stopped.gates.read.decision, "deny");
    assert.equal(stopped.gates.read.gate, "not-active");
    assert.equal(stopped.scope, null);
    assert.equal(stopped.persona, null);
    assert.equal(stopped.core, null);
    assert.equal(stopped.directory, null);
    assert.equal(stopped.sparkPlan, null);
    const stoppedTools = await readDshContext(f.controller, { agent: AGENTS.main, kind: "tools" });
    assert.deepEqual(stoppedTools.tools, { mode: "full", names: ALL_NAMES });
  } finally { await f.controller.stop().catch(() => {}); }
});

// ── C. 三档工具枚举：实际注册 == 新入口可见名单 == 金样 ───────────────────────
test("新旧对照 C：full/standard/lite 三档注册、声明尺寸、新入口名单与金样一致", async () => {
  for (const mode of ["full", "standard", "lite"]) {
    const f = await fixture({ toolMode: mode }, { seed: false });
    try {
      const names = f.registered.tools.map((t) => t.name);
      const status = await f.controller.management.getStatus({ session: { id: "s-main" }, source: "panel-rpc" }, {});
      const wire = f.registered.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
      const old = { names, profile: status.diagnostics.toolSurface.profiles[mode], jsonLen: JSON.stringify(wire).length };
      assert.deepEqual(normalizeVolatile(old), normalizeVolatile(GOLDEN.toolModes[mode]));
      assert.equal(names.includes("core_write"), mode === "full");
      assert.equal(names.includes("soul_update"), mode !== "lite");
      assert.equal(names.includes("spark_forget"), mode !== "lite");
      // 0.7 T05 工具能力投影（0.6 旧值对比）：
      // 0.6 对 subOrigin 亦返回全部 names；0.7 T05 子代理只允许查显式 public Topic 的三只读工具，
      // 其余写入/裁决/人设/Core/Spark 工具对子代理一律裁剪与拦截。
      for (const [label, agent] of [["main", AGENTS.main], ["subOrigin", AGENTS.subOrigin], ["missingNoId", { session: {} }], ["null", null]]) {
        const snap = await readDshContext(f.controller, { agent, kind: "tools" });
        const expectedNames = label === "subOrigin"
          ? names.filter((n) => ["memory_read", "memory_search", "memory_list_topics"].includes(n))
          : names;
        assert.deepEqual(snap.tools, { mode, names: expectedNames }, `${mode}/${label}`);
        if (label === "main" || label === "subOrigin") assert.equal(snap.gates.read.decision, "allow");
        else assert.equal(snap.gates.read.gate, "missing-evidence");
      }
      // 工具执行边界门控：19 个目录名中，注册的放行、隐藏的 mode-hidden（与 0.6 注册面一致）。
      for (const name of ALL_NAMES) {
        const decision = dshReadGate(READ_SITES.TOOL_EXEC, AGENTS.main, { runtime: RUNTIME_ACTIVE, tool: { mode, name } });
        if (names.includes(name)) {
          assert.equal(decision.decision, "allow", `${mode}/${name}`);
        } else {
          assert.equal(decision.decision, "deny", `${mode}/${name}`);
          assert.equal(decision.gate, "mode-hidden", `${mode}/${name}`);
        }
      }
    } finally { await f.controller.stop(); }
  }
});

// ── D. 只读查询 / 管理读 / 直接工具边界 / 写库副作用 ──────────────────────────
test("新旧对照 D：人设/Core/目录/管理读、边界拒绝与金样一致，且新入口零写库零计数", async () => {
  const f = await fixture();
  const extraControllers = [];
  try {
    const api = f.controller.management;
    const trusted = (sid) => ({ session: { id: sid }, source: "panel-rpc" });
    const view = async (sid) => {
      const v = await api.getMemoryView(trusted(sid), {});
      return { scope: v.scope, l0: { text: v.l0.text, chars: v.l0.chars }, l1: { text: v.l1.text, body: v.l1.body, chars: v.l1.chars } };
    };
    assert.deepEqual(normalizeVolatile({ amber: await view("s-main"), cobalt: await view("s-b") }), normalizeVolatile(GOLDEN.readOld));

    const tool = (name) => f.registered.tools.find((t) => t.name === name);
    const beforeTools = counters(f.controller);
    const listOut = await tool("memory_list_topics").execute({}, { agent: AGENTS.main });
    const readOut = await tool("memory_read").execute({ topic: "ta" }, { agent: AGENTS.main });
    const afterTools = counters(f.controller);
    // 捕获脚本 JSON.stringify 会丢掉 undefined 字段：旧工具输出未标 archived 时保留缺省形状对照金样；
    // 另建归一视图（archived 布尔化）用于与新入口目录快照逐项比较。
    const oldTopics = listOut.topics.map((t) => ({ key: t.key, title: t.title, summary: t.summary, scopeId: t.scopeId, ...(t.archived !== undefined ? { archived: t.archived } : {}), bodyChars: typeof t.body === "string" ? t.body.length : null }));
    const oldTopicsView = listOut.topics.map((t) => ({ key: t.key, title: t.title, summary: t.summary, scopeId: t.scopeId, archived: t.archived === true }));
    assert.deepEqual(normalizeVolatile({ topics: oldTopics, readContent: readOut.content, delta: delta(beforeTools, afterTools) }), normalizeVolatile(GOLDEN.toolReads));
    const oldMgmtBefore = counters(f.controller);
    await api.getMemoryView(trusted("s-main"), {});
    assert.deepEqual(delta(oldMgmtBefore, counters(f.controller)), GOLDEN.managementReadDelta);

    // 0.7 T05（0.6 旧值对比）：
    // 0.6 子代理调用 memory_list_topics 曾返回 3 个私有主题；0.7 T05 先按 visibility==="public" 过滤，
    // 私有主题库中返回空列表且 total=0，私有读取/人设/写入统一 UNAUTHORIZED。
    const listSubPrivate = await tool("memory_list_topics").execute({}, { agent: AGENTS.subOrigin });
    assert.deepEqual(listSubPrivate.topics, []);
    assert.equal(listSubPrivate.topics.length, 0);
    await assert.rejects(
      () => tool("memory_read").execute({ topic: "ta" }, { agent: AGENTS.subOrigin }),
      (e) => e.code === "UNAUTHORIZED",
    );
    await assert.rejects(
      () => tool("soul_read").execute({}, { agent: AGENTS.subOrigin }),
      (e) => e.code === "UNAUTHORIZED",
    );

    // 新入口只读快照：与旧路径读到的 L0/L1/目录/工具/计划逐项比对。
    const treeBefore = await treeDigest(f.base);
    const cBefore = counters(f.controller);
    const callsBefore = f.registered.createUserMessageCalls;
    const snapMain = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    const snapMainAgain = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    const snapCobalt = await readDshContext(f.controller, { agent: AGENTS.sessionB, kind: "context", message: MSG });
    const snapSub = await readDshContext(f.controller, { agent: AGENTS.subOrigin, kind: "context", message: MSG });
    assert.equal(snapMain.persona.text, GOLDEN.readOld.amber.l0.text);
    assert.equal(snapMain.persona.name, "amber");
    assert.equal(snapMain.core.text, GOLDEN.readOld.amber.l1.text);
    assert.equal(snapMain.core.body, GOLDEN.readOld.amber.l1.body);
    assert.equal(snapMain.core.text.length, GOLDEN.readOld.amber.l1.chars);
    assert.equal(snapMain.persona.text.length, GOLDEN.readOld.amber.l0.chars);
    assert.deepEqual(snapMain.scope, { sessionId: "s-main", workspace: null, persona: "amber", scopeId: "amber", ownerId: "local", generation: 1, source: "read-context" });
    assert.deepEqual(snapMain.directory.topics, oldTopicsView);
    assert.deepEqual(snapMain.tools, { mode: "full", names: f.registered.tools.map((t) => t.name) });
    assert.equal(snapMain.sparkPlan.skipped, null);
    assert.equal(snapMain.sparkPlan.delivered.length, 1);
    assert.equal(snapMain.sparkPlan.delivered[0].revision, 1);
    assert.equal(snapMain.sparkPlan.text, `【记忆卡·非用户发言】\n[spark:${snapMain.sparkPlan.delivered[0].id} rev1] 出差票据\n东京出差的报销票据放在蓝色封面的本子里。`);
    assert.equal(snapMain.sparkPlan.chars, snapMain.sparkPlan.text.length);
    assert.deepEqual(normalizeVolatile(snapMainAgain), normalizeVolatile(snapMain));
    // 跨会话（sessionPersonas s-b → cobalt）：人设、Core、目录、计划都独立且与旧路径一致。
    assert.equal(snapCobalt.persona.text, GOLDEN.readOld.cobalt.l0.text);
    assert.equal(snapCobalt.core.text, GOLDEN.readOld.cobalt.l1.text);
    assert.equal(snapCobalt.core.body, GOLDEN.readOld.cobalt.l1.body);
    assert.equal(snapCobalt.core.text.length, GOLDEN.readOld.cobalt.l1.chars);
    assert.equal(snapCobalt.scope.scopeId, "cobalt");
    assert.deepEqual(snapCobalt.directory.topics.map((t) => t.key), ["td"]);
    assert.equal(snapCobalt.sparkPlan.text, "");
    assert.deepEqual(snapCobalt.sparkPlan.delivered, []);
    // 子代理（0.7 T05 口径，0.6 旧值：snapSub.persona=amber L0、snapSub.core=amber L1、topics=3）：
    // read 门放行但零 scope/零 persona/零 core，未标 public 的私有目录被预过滤为空。
    assert.equal(snapSub.gates.personaSection.decision, "skip");
    assert.equal(snapSub.gates.assemble.gate, "subagent");
    assert.equal(snapSub.gates.preStep.gate, "subagent");
    assert.equal(snapSub.gates.read.decision, "allow");
    assert.equal(snapSub.scope, null);
    assert.deepEqual(snapSub.directory.topics, []);
    assert.equal(snapSub.directory.total, 0);
    assert.equal(snapSub.persona, null);
    assert.equal(snapSub.core, null);
    assert.equal(snapSub.sparkPlan.skipped, "subagent");
    // 全程零计数、零消息、零写盘。
    assert.equal(f.registered.createUserMessageCalls - callsBefore, 0);
    assert.deepEqual(delta(cBefore, counters(f.controller)), zerosOf(cBefore));
    assert.deepEqual(await treeDigest(f.base), treeBefore);

    // T05 真实磁盘公开 Topic 正向对照（与上方私有拒绝形成对照，不污染前述 treeDigest 窗口）：
    const pubFile = path.join(f.dataRoot, "scopes", "amber", "topics", "pub-parity.md");
    await writeFile(
      pubFile,
      [
        "---",
        "key: pub-parity",
        "title: 公开对齐主题",
        "summary: 供子代理读取的显式公开卡",
        "scopeId: amber",
        "updated: 2026-12-21T00:00:00.000Z",
        "visibility: public",
        "---",
        "",
        "这是显式 visibility=public 的公开正文。",
      ].join("\n"),
      "utf8",
    );
    const listSubPublic = await tool("memory_list_topics").execute({}, { agent: AGENTS.subOrigin });
    assert.equal(listSubPublic.topics.length, 1);
    assert.deepEqual(listSubPublic.topics.map((t) => t.key), ["pub-parity"]);
    const readSubPublic = await tool("memory_read").execute({ topic: "pub-parity" }, { agent: AGENTS.subOrigin });
    assert.match(readSubPublic.content, /显式 visibility=public/);
    const snapSubPublic = await readDshContext(f.controller, { agent: AGENTS.subOrigin, kind: "context", message: MSG });
    assert.equal(snapSubPublic.persona, null);
    assert.equal(snapSubPublic.core, null);
    assert.equal(snapSubPublic.directory.total, 1);
    assert.deepEqual(snapSubPublic.directory.topics.map((t) => t.key), ["pub-parity"]);
    await unlink(pubFile);

    // 新入口给出的计划 == 旧 pre-step 随后真实投出的消息（同一夹具、同一随机 spark id）。
    const decision = await f.registered.preStep({ agent: AGENTS.main, messages: [humanMessage("m-plan-1", MSG)] }, async () => ({ kind: "enter", messages: [] }));
    assert.equal(decision.kind, "enter");
    assert.equal(decision.messages.length, 1);
    const delivered = decision.messages[0];
    assert.equal(f.registered.createUserMessageCalls - callsBefore, 1);
    assert.equal(delivered.content[0].text, snapMain.sparkPlan.text);
    assert.deepEqual(delivered.source.sparkIds, snapMain.sparkPlan.delivered.map((d) => d.id));
    assert.equal(delivered.source.form, "recall");

    // 边界拒绝（旧路径错误码/文案与金样逐字一致；新入口不 throw、以门控拒绝 + 空快照表达）。
    const boundaries = {
      injectScope: await attempt(() => tool("memory_read").execute({ scopeId: "other" }, { agent: AGENTS.main })),
      missingExec: await attempt(() => tool("memory_read").execute({}, {})),
      unknownTopic: await attempt(() => tool("memory_read").execute({ topic: "zz" }, { agent: AGENTS.main })),
    };
    const fLite = await fixture({ toolMode: "lite" }, { seed: false });
    extraControllers.push(fLite.controller);
    try {
      const lt = (n) => fLite.registered.tools.find((t) => t.name === n);
      boundaries.liteSoulUpdate = { registered: lt("soul_update") !== undefined };
      boundaries.liteSparkForget = { registered: lt("spark_forget") !== undefined };
      const fStd = await fixture({ toolMode: "standard" }, { seed: false });
      extraControllers.push(fStd.controller);
      try {
        boundaries.standardCoreWrite = { registered: fStd.registered.tools.find((t) => t.name === "core_write") !== undefined };
      } finally { await fStd.controller.stop(); }
      boundaries.liteSoulRead = await attempt(() => lt("soul_read").execute({}, { agent: AGENTS.main }));
    } finally { await fLite.controller.stop(); }
    const fLite2 = await fixture({ toolMode: "lite" }, { seed: false });
    extraControllers.push(fLite2.controller);
    try {
      const lt2 = (n) => fLite2.registered.tools.find((t) => t.name === n);
      // 新模式门控同样拒绝隐藏工具执行边界（即使被绕过注册直接调用）。
      boundaries.liteSoulUpdate = { registered: lt2("soul_update") !== undefined };
    } finally { await fLite2.controller.stop(); }
    await f.controller.stop();
    boundaries.afterStop = await attempt(() => tool("memory_read").execute({}, { agent: AGENTS.main }));
    assert.deepEqual(normalizeVolatile(boundaries), normalizeVolatile(GOLDEN.boundary));

    // 停用后 / 缺证据：新入口 read 门拒绝（不抛错），工具目录仍可枚举。
    const stopped = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(stopped.gates.read.gate, "not-active");
    assert.equal(stopped.scope, null);
    assert.equal(stopped.sparkPlan, null);
    assert.deepEqual((await readDshContext(f.controller, { agent: AGENTS.main, kind: "tools" })).tools, { mode: "full", names: ALL_NAMES });

    // 新入口不把外部请求字段当授权：夹带 sessionId/scopeId/persona/ownerId/subagent 全被忽略。
    const f2 = await fixture();
    extraControllers.push(f2.controller);
    const spoofed = await readDshContext(f2.controller, {
      agent: AGENTS.main, kind: "context", message: MSG,
      sessionId: "s-b", scopeId: "cobalt", persona: "cobalt", ownerId: "evil", subagent: true,
    });
    assert.equal(spoofed.subject.sessionId, "s-main");
    assert.equal(spoofed.subject.subagent, false);
    assert.equal(spoofed.scope.sessionId, "s-main");
    assert.equal(spoofed.scope.scopeId, "amber");
    assert.equal(spoofed.scope.persona, "amber");
    assert.equal(spoofed.persona.text, GOLDEN.readOld.amber.l0.text);
    assert.equal(spoofed.core.text, GOLDEN.readOld.amber.l1.text);
    assert.equal(spoofed.sparkPlan.skipped, null);
    // 直接拿带身份字段的请求喂给 readOnlyContext 等价入口同样不越权（controller.readContext 忽略 request 身份键）。
    const direct = await f2.controller.readContext({ subject: { sessionId: "s-main", subagent: false }, request: { kind: "directory", scopeId: "cobalt", sessionId: "s-b", persona: "cobalt" } });
    assert.equal(direct.scope.scopeId, "amber");
    assert.deepEqual(direct.directory.topics.map((t) => t.key), ["ta", "tb", "tc"]);
    assert.equal(direct.persona, null);
    assert.equal(direct.sparkPlan, null);
    // 缺证据（无/空 agent）对任何读请求都拒绝并返回空快照。
    for (const badAgent of [undefined, null, {}, { session: {} }, { session: { id: "" } }]) {
      const snap = await readDshContext(f2.controller, { agent: badAgent, kind: "context", message: MSG });
      assert.equal(snap.subject.sessionId, null);
      assert.equal(snap.gates.read.decision, "deny");
      assert.equal(snap.gates.read.gate, "missing-evidence");
      assert.equal(snap.scope, null);
      assert.equal(snap.persona, null);
      assert.equal(snap.sparkPlan, null);
    }
    // 新入口对无 readContext 的旧 controller 形状明确报 INVALID_INPUT，而不是静默降级。
    await assert.rejects(
      () => readDshContext({ management: {}, diagnostics() {} }, { agent: AGENTS.main }),
      (error) => error.code === "INVALID_INPUT" && /readContext/.test(error.message),
    );
  } finally {
    for (const controller of extraControllers) await controller.stop().catch(() => {});
    await f.controller.stop().catch(() => {});
  }
});

// ── E–I. 评审返工 R1–R5 回归：只读入口在 shadow / inert / degraded / 未预热作用域均不写库不泄漏 ──

test("返工 R1：shadow 双根已配置时只读入口显式拒绝，不建 scope 资源、不写任何文件", async () => {
  const f = await fixture({ mode: "shadow", allowActive: false }, { seed: false });
  try {
    assert.equal(f.started.mode, "shadow");
    assert.equal(f.controller.diagnostics().started, true, "shadow start 后 started=true，必须另有 active 门");
    const treeBefore = await treeDigest(f.base);
    const calls = [
      ["dsh", () => readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG })],
      ["direct", () => f.controller.readContext({ subject: { sessionId: "s-main", subagent: false }, request: { kind: "context", message: MSG } })],
    ];
    for (const [label, invoke] of calls) {
      const snap = await invoke();
      assert.equal(snap.gates.read.decision, "deny", label);
      assert.equal(snap.gates.read.gate, "not-active", label);
      assert.equal(snap.scope, null, label);
      assert.equal(snap.unavailable, null, label);
      for (const key of ["persona", "core", "directory", "sparkPlan"]) assert.equal(snap[key], null, label + "/" + key);
      assert.deepEqual(snap.tools, { mode: "full", names: ALL_NAMES }, label + " 纯工具目录仍可枚举");
      assert.deepEqual(await treeDigest(f.base), treeBefore, label + " 不得写盘");
    }
    const tools = await readDshContext(f.controller, { agent: AGENTS.main, kind: "tools" });
    assert.deepEqual(tools.tools, { mode: "full", names: ALL_NAMES });
    assert.equal(tools.gates.read.decision, "deny");
  } finally { await f.controller.stop(); }
});

test("返工 R2：active 热切 liveRefs 到未预热作用域不写盘，返回 scope-not-ready 且不泄漏其他卡", async () => {
  let current = "amber";
  const ref = { get: () => current };
  const f = await fixture({ liveRefs: { defaultPersona: ref } });
  try {
    assert.equal(f.controller.diagnostics().mode, "active");
    current = "delta";
    const treeBefore = await treeDigest(f.base);
    assert.equal(Object.keys(treeBefore).some((relative) => relative.includes("delta")), false, "切卡本身不应产生 delta 文件");
    const cBefore = counters(f.controller);
    const callsBefore = f.registered.createUserMessageCalls;
    const snap = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(snap.gates.read.decision, "allow", "运行态允许只读，但作用域未就绪应显式不可读");
    assert.equal(snap.scope.scopeId, "delta");
    assert.equal(snap.scope.persona, "delta");
    assert.equal(snap.scope.workspace, null);
    assert.equal(snap.unavailable, "scope-not-ready");
    for (const key of ["persona", "core", "directory", "sparkPlan"]) assert.equal(snap[key], null, "未就绪不得返回其他卡或任何业务字段：" + key);
    assert.deepEqual(snap.tools, { mode: "full", names: ALL_NAMES });
    assert.deepEqual(delta(cBefore, counters(f.controller)), zerosOf(cBefore));
    assert.equal(f.registered.createUserMessageCalls - callsBefore, 0);
    assert.deepEqual(await treeDigest(f.base), treeBefore, "首次读取未预热作用域不得建目录/groups/state");
    // 再读一次仍稳定不可读、仍零写盘（反复探测不会偷偷初始化）。
    const snapAgain = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.deepEqual(normalizeVolatile(snapAgain), normalizeVolatile(snap));
    assert.deepEqual(await treeDigest(f.base), treeBefore);
    // 切回已预热作用域：仍能正常读到原卡，未就绪守卫不伤正常读取。
    current = "amber";
    const normal = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(normal.unavailable, null);
    assert.equal(normal.scope.scopeId, "amber");
    assert.equal(normal.persona.name, "amber");
    assert.equal(normal.persona.text, GOLDEN.readOld.amber.l0.text);
    assert.equal(normal.core.text, GOLDEN.readOld.amber.l1.text);
    assert.deepEqual(normal.directory.topics.map((t) => t.key), ["ta", "tb", "tc"]);
    assert.equal(normal.sparkPlan.delivered.length, 1);
    assert.deepEqual(await treeDigest(f.base), treeBefore);
  } finally { await f.controller.stop(); }
});

test("返工 R3：inert / degraded / stopped 的只读入口都是显式拒绝快照，不抛底层 INVALID_INPUT、不写盘", async () => {
  // inert：shadow 且双根缺省 → start 返回 mode=inert，但 started 仍会被置 true。
  const bindings = captureBindings();
  const inert = await createShioriPluginController(fakeCtx(), { mode: "shadow" }, { bindings });
  const inertStarted = await inert.start();
  try {
    assert.equal(inertStarted.mode, "inert");
    assert.equal(inert.diagnostics().started, true);
    for (const [label, invoke] of [
      ["dsh", () => readDshContext(inert, { agent: AGENTS.main, kind: "context", message: MSG })],
      ["direct", () => inert.readContext({ subject: { sessionId: "s-main", subagent: false }, request: { kind: "directory" } })],
    ]) {
      const snap = await invoke();
      assert.equal(snap.gates.read.decision, "deny", label);
      assert.equal(snap.gates.read.gate, "not-configured", label);
      assert.equal(snap.scope, null, label);
      assert.equal(snap.unavailable, null, label);
      for (const key of ["persona", "core", "directory", "sparkPlan"]) assert.equal(snap[key], null, label + "/" + key);
    }
    assert.deepEqual(bindings.registered.sections, []);
    assert.deepEqual(bindings.registered.tools, []);
    const inertTools = await readDshContext(inert, { agent: AGENTS.main, kind: "tools" });
    assert.deepEqual(inertTools.tools, { mode: "full", names: ALL_NAMES });
    assert.equal(inertTools.gates.read.gate, "not-configured");
  } finally { await inert.stop(); }

  // degraded：active 配置但 dataRoot 穿过普通文件（ENOTDIR）→ start 降级、started=false。
  const base = await mkdtemp(path.join(tmpdir(), "shiori-t03-r3-degraded-"));
  cleanups.push(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const blocker = path.join(base, "blocker");
  await writeFile(blocker, "not a directory", "utf8");
  const degradedBindings = captureBindings();
  const degraded = await createShioriPluginController(fakeCtx(), {
    mode: "active", allowActive: true, dataRoot: path.join(blocker, "data"), stateRoot: path.join(base, "state"),
    ownerId: "local", defaultPersona: "amber", l2: { enabled: true },
  }, { bindings: degradedBindings });
  const degradedStarted = await degraded.start();
  try {
    assert.equal(degradedStarted.degraded, true);
    assert.equal(degraded.diagnostics().started, false);
    const treeBefore = await treeDigest(base);
    const before = counters(degraded);
    const snap = await readDshContext(degraded, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(snap.gates.read.decision, "deny");
    assert.equal(snap.gates.read.gate, "degraded");
    assert.equal(snap.scope, null);
    assert.equal(snap.unavailable, null);
    for (const key of ["persona", "core", "directory", "sparkPlan"]) assert.equal(snap[key], null, key);
    assert.deepEqual(delta(before, counters(degraded)), zerosOf(before));
    assert.deepEqual(await treeDigest(base), treeBefore, "降级挂载下的只读入口不得写盘");
  } finally { await degraded.stop().catch(() => {}); }

  // stopped：正常启动并领过作用域后 stop，只读入口拒绝且不重开任何资源。
  const f = await fixture();
  try {
    await f.controller.stop();
    const treeBefore = await treeDigest(f.base);
    const snap = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(snap.gates.read.decision, "deny");
    assert.equal(snap.gates.read.gate, "not-active");
    assert.equal(snap.scope, null);
    assert.equal(snap.unavailable, null);
    for (const key of ["persona", "core", "directory", "sparkPlan"]) assert.equal(snap[key], null, key);
    assert.deepEqual(snap.tools, { mode: "full", names: ALL_NAMES });
    assert.deepEqual(await treeDigest(f.base), treeBefore);
  } finally { await f.controller.stop().catch(() => {}); }
});

test("返工 R4：缺证据装配命中运行期 complete 遮蔽不写 null 键，127 个真实会话后 s-panel 仍为 overridden", async () => {
  const f = await fixture();
  try {
    const waterfall = f.registered.waterfall;
    const entries = () => ({ sections: [{ name: "shiori:persona", text: "stale-l0" }, { name: "shiori:core", text: "stale-l1" }], contexts: [], tools: [], variables: {} });
    const shadowEntry = () => {
      const entry = entries();
      entry.sections.push({ name: "host:complete-snapshot", text: "HOST-COMPLETE", complete: true });
      return entry;
    };
    const trustedPanel = { session: { id: "s-panel" }, source: "panel-rpc" };
    // 1) 首个真实会话 s-panel：运行期命中 entry complete → overridden。
    const panelEntry = shadowEntry();
    await waterfall(panelEntry, { agent: { session: { id: "s-panel" } } }, async () => panelEntry);
    assert.equal((await f.controller.management.getMemoryView(trustedPanel, {})).l1.lastAssembly, "overridden");
    // 2) 再 127 个不同真实会话正常装配：indexAssembly 正好积累到 128 条（达到驱逐阈值大小）。
    for (let i = 0; i < 127; i += 1) {
      const id = "s-r4-session-" + i;
      const entry = entries();
      const result = await waterfall(entry, { agent: { session: { id } } }, async () => entry);
      assert.equal(result.sections.find((s) => s.name === "shiori:core").text.length > 0, true, id + " 正常会话应刷新 core");
    }
    // 3) 缺证据（无 agent）装配再命中运行期 complete 遮蔽：旧码会 noteIndex(null) 挤掉最老的 s-panel。
    const missingEntry = shadowEntry();
    const missingResult = await waterfall(missingEntry, { agent: null }, async () => missingEntry);
    assert.deepEqual(missingResult, missingEntry, "诊断装配不改写 host sections");
    // 4) s-panel 记录未被挤出；遮蔽诊断仍只计两次（s-panel + 缺证据各一次）。
    assert.equal(counters(f.controller).assemblyCompleteShadowed, 2);
    assert.equal((await f.controller.management.getMemoryView(trustedPanel, {})).l1.lastAssembly, "overridden");
    // 5) 缺证据没有制造任何 indexAssembly 条目：从未装配过的会话仍是 unknown。
    const unknownView = await f.controller.management.getMemoryView({ session: { id: "s-never-assembled" }, source: "panel-rpc" }, {});
    assert.equal(unknownView.l1.lastAssembly, "unknown");
  } finally { await f.controller.stop(); }
});

test("返工 R5：standalone readContext 按 workingDirectory 选对 workspace 作用域且不增任何计数，旧路径仍计数", async () => {
  const workspaceRoot = path.resolve(tmpdir(), "shiori-t03-r5-workspace");
  const sessionDir = path.join(workspaceRoot, "packages", "app");
  const workingDirectory = { get: (session) => (session?.id === "s-main" ? sessionDir : null) };
  const f = await fixture(
    { workspacePersonas: [{ workspace: workspaceRoot, persona: "cobalt" }] },
    { ctx: fakeCtx({ workingDirectory }) },
  );
  try {
    const treeBefore = await treeDigest(f.base);
    const before = counters(f.controller);
    const callsBefore = f.registered.createUserMessageCalls;
    const snap = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(snap.gates.read.decision, "allow");
    assert.equal(snap.unavailable, null);
    // s-main 经 workspace 最长前缀映射到 cobalt（不是 defaultPersona amber）：证明 workingDirectory 投影生效。
    assert.equal(snap.scope.sessionId, "s-main");
    assert.equal(snap.scope.workspace, sessionDir);
    assert.equal(snap.scope.persona, "cobalt");
    assert.equal(snap.scope.scopeId, "cobalt");
    assert.equal(snap.persona.name, "cobalt");
    assert.equal(snap.persona.text, GOLDEN.readOld.cobalt.l0.text);
    assert.equal(snap.core.text, GOLDEN.readOld.cobalt.l1.text);
    assert.deepEqual(snap.directory.topics.map((t) => t.key), ["td"]);
    assert.deepEqual(delta(before, counters(f.controller)), zerosOf(before), "只读入口不得增加 workingDirectoryLookups 或其他计数");
    assert.equal(f.registered.createUserMessageCalls - callsBefore, 0);
    assert.deepEqual(await treeDigest(f.base), treeBefore);

    // 直接调 controller.readContext（带可信 subject.agent）同样投影正确、计数不变。
    const direct = await f.controller.readContext({
      subject: { sessionId: "s-main", subagent: false, agent: { session: { id: "s-main" } } },
      request: { kind: "persona" },
    });
    assert.equal(direct.scope.workspace, sessionDir);
    assert.equal(direct.scope.scopeId, "cobalt");
    assert.equal(direct.persona.name, "cobalt");
    assert.equal(direct.unavailable, null);
    assert.deepEqual(delta(before, counters(f.controller)), zerosOf(before));

    // 旧生产路径（同步 section provider → workspaceForAgent）保持原计数口径：成功投影一次记一次。
    const personaSection = f.registered.sections.find((section) => section.name === "shiori:persona");
    personaSection.text({ agent: AGENTS.main });
    assert.equal(counters(f.controller).workingDirectoryLookups - before.workingDirectoryLookups, 1);
    assert.deepEqual(await treeDigest(f.base), treeBefore);
  } finally { await f.controller.stop(); }
});

// ── 返工 T1/T2：公共只读入口零写入（缺 state/current.json 不得自愈写指针） ──────
const POINTER_REL = "data/state/current.json";
const CORE_TOKEN_RE = /^shiori-r1\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/;
async function pointerAbsent(dataRoot) {
  await assert.rejects(access(path.join(dataRoot, "state", "current.json")), (error) => error.code === "ENOENT");
}

test("返工 T1/T2：新鲜空库经新入口分别读 core/directory/context 不创建指针且全树/计数不变", async () => {
  for (const kind of ["core", "directory", "context"]) {
    const f = await fixture({}, { seed: false });
    try {
      await pointerAbsent(f.dataRoot);
      const before = await treeDigest(f.base);
      assert.equal(Object.hasOwn(before, POINTER_REL), false);
      const countersBefore = counters(f.controller);
      const snap = await readDshContext(f.controller, {
        agent: AGENTS.main, kind, ...(kind === "context" ? { message: MSG } : {}),
      });
      assert.equal(snap.gates.read.decision, "allow", kind);
      assert.equal(snap.unavailable, null, kind);
      assert.equal(snap.scope.scopeId, "amber", kind);
      if (kind === "core") {
        assert.equal(snap.core.text, "");
        assert.equal(snap.core.body, "");
        assert.match(snap.core.revision, CORE_TOKEN_RE);
      } else if (kind === "directory") {
        assert.deepEqual(snap.directory.topics, []);
      } else {
        assert.equal(snap.persona.name, "amber");
        assert.equal(snap.core.text, "");
        assert.equal(snap.core.body, "");
        assert.deepEqual(snap.directory.topics, []);
        assert.ok(snap.sparkPlan !== null);
      }
      await pointerAbsent(f.dataRoot);
      assert.deepEqual(await treeDigest(f.base), before, kind + " 读后全树（含 data/state/current.json）不得变化");
      assert.deepEqual(delta(countersBefore, counters(f.controller)), zerosOf(countersBefore), kind + " 只读计数不变");
      assert.equal(f.registered.createUserMessageCalls, 0);
      // 同一路径重复读仍零写（不能第一次只碰内存、第二次落盘）。
      const again = await readDshContext(f.controller, {
        agent: AGENTS.main, kind, ...(kind === "context" ? { message: MSG } : {}),
      });
      assert.equal(again.unavailable, null, kind);
      if (kind === "core") assert.match(again.core.revision, CORE_TOKEN_RE);
      await pointerAbsent(f.dataRoot);
      assert.deepEqual(await treeDigest(f.base), before, kind + " 重复读后全树不得变化");
      assert.deepEqual(delta(countersBefore, counters(f.controller)), zerosOf(countersBefore));
    } finally { await f.controller.stop(); }
  }
});

test("返工 T1/T2：已有暖数据但缺 state/current.json 时新入口仍零写，core/directory 与金样一致", async () => {
  const f = await fixture();
  try {
    const pointer = path.join(f.dataRoot, "state", "current.json");
    await access(pointer); // seed 阶段旧写路径正常产生指针
    await unlink(pointer);
    const before = await treeDigest(f.base);
    assert.equal(Object.hasOwn(before, POINTER_REL), false);
    const countersBefore = counters(f.controller);
    const core = await readDshContext(f.controller, { agent: AGENTS.main, kind: "core" });
    assert.equal(core.unavailable, null);
    assert.equal(core.core.text, GOLDEN.readOld.amber.l1.text);
    assert.equal(core.core.body, GOLDEN.readOld.amber.l1.body);
    assert.match(core.core.revision, CORE_TOKEN_RE);
    await pointerAbsent(f.dataRoot);
    assert.deepEqual(await treeDigest(f.base), before, "core 读取不得重建指针或改动任何文件");
    const directory = await readDshContext(f.controller, { agent: AGENTS.main, kind: "directory" });
    assert.equal(directory.unavailable, null);
    assert.deepEqual(directory.directory.topics.map((t) => [t.key, t.title, t.summary, t.scopeId, t.archived]), [
      ["ta", "甲主题", "甲摘要", "amber", false],
      ["tb", "乙主题", "乙摘要", "amber", false],
      ["tc", "丙主题", "丙摘要", "amber", false],
    ]);
    await pointerAbsent(f.dataRoot);
    assert.deepEqual(await treeDigest(f.base), before, "directory 读取不得重建指针或改动任何文件");
    const context = await readDshContext(f.controller, { agent: AGENTS.main, kind: "context", message: MSG });
    assert.equal(context.unavailable, null);
    assert.equal(context.persona.name, "amber");
    assert.equal(context.persona.text, GOLDEN.readOld.amber.l0.text);
    assert.equal(context.core.text, GOLDEN.readOld.amber.l1.text);
    assert.equal(context.core.body, GOLDEN.readOld.amber.l1.body);
    assert.deepEqual(context.directory.topics.map((t) => t.key), ["ta", "tb", "tc"]);
    await pointerAbsent(f.dataRoot);
    assert.deepEqual(await treeDigest(f.base), before, "context 读取不得重建指针或改动任何文件");
    assert.deepEqual(delta(countersBefore, counters(f.controller)), zerosOf(countersBefore));
    assert.equal(f.registered.createUserMessageCalls, 0);
  } finally { await f.controller.stop(); }
});

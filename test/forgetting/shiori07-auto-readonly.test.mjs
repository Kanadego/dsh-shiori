// C-BUG-10 回归：只读 / 恢复挂起状态下 autoEngine.evaluate 纯只读零写盘，
// 绝不调用 leaseGuardChecker.check("write") 且绝不落盘 markEvaluated()；
// assertWritableForAuto 实时复核 readonlyGuard.assertWritable()，不盲信过期缓存。

import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createAutoEngine } from "../../src/forgetting/auto.mjs";
import { createWriteCoordinator } from "../../src/host/write-coordinator.mjs";
import { createStateStore } from "../../src/plugin/state.mjs";

const NOW = "2026-12-26T12:00:00.000Z";
const SEED_AT = "2026-01-01T00:00:00.000Z";

function makeReplaySource() {
  return {
    readTopics: async () => ({
      rows: [{
        key: "cold-topic",
        scopeId: "amber",
        updated: "2026-06-01T00:00:00.000Z",
        retention: "historical",
        pinned: false,
        group: [],
        title: "冷专题",
      }],
      skipped: 0,
    }),
    readGroups: async () => [],
    readLedger: async () => ({
      events: [{ at: SEED_AT, scopeId: "amber", kind: "search_hit", topicKey: "__seed__" }],
      skipped: 0,
      error: null,
    }),
  };
}

test("C-BUG-10 回归：readonlyGuard 缓存只读态下 evaluate 仅做纯只读评估，绝不调 leaseGuard 写校验或写 auto-organize.json", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori-cbug10-ro-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {}));
  const stateRoot = path.join(base, "state");
  await mkdir(stateRoot, { recursive: true });
  const state = createStateStore({ stateRoot });

  let leaseCalls = 0;
  const diags = [];
  const engine = createAutoEngine({
    nowIso: () => NOW,
    mode: () => "suggest",
    params: () => ({}),
    replaySource: makeReplaySource(),
    serviceFor: async () => { throw new Error("evaluate must not touch serviceFor"); },
    store: state.autoStore,
    readonlyGuard: () => ({
      status: () => ({ writable: false, reason: "recovery-pending", holder: null }),
      assertWritable: () => {
        const err = new Error("HOST_LOCKED");
        err.code = "HOST_LOCKED";
        throw err;
      },
    }),
    verifyTerm: async () => {
      leaseCalls += 1;
      return true;
    },
    onDiagnostics: (entry) => diags.push(entry),
  });

  const view = await engine.evaluate({ scopeId: "amber", trigger: "manual" });
  assert.equal(view.fused, false);
  assert.equal(view.candidates.length, 1);
  assert.equal(leaseCalls, 0, "只读态 evaluate 绝不得触发 leaseGuardChecker.check('write')");
  assert.deepEqual(await readdir(stateRoot), [], "只读态 evaluate 绝不得在 stateRoot 写入 auto-organize.json");
  assert.equal(diags.some((d) => d.kind === "auto-eval-readonly"), true);
});

test("C-BUG-10 回归：协调器缓存滞后但磁盘已置 recovery-pending 时，evaluate 实时检测只读零落盘且 apply 拒写", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "shiori-cbug10-live-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {}));
  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  await mkdir(dataRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  const coord = await createWriteCoordinator({ dataRoot });
  t.after(() => coord.stop());
  assert.equal(coord.status().writable, true);

  // 通过另一个协调器实例写下 recovery-pending，令原 coord.status().writable 仍停留在过期缓存 true！
  const externalCoord = await createWriteCoordinator({ dataRoot });
  t.after(() => externalCoord.stop());
  await externalCoord.markRecoveryPending("cbug10-stale-cache");
  assert.equal(coord.status().writable, true, "前提：旧实例缓存尚未刷新，仍显示 writable=true");

  const state = createStateStore({ stateRoot });
  let leaseCalls = 0;
  const engine = createAutoEngine({
    nowIso: () => NOW,
    mode: () => "suggest",
    params: () => ({}),
    replaySource: makeReplaySource(),
    serviceFor: async () => { throw new Error("must not execute"); },
    store: state.autoStore,
    readonlyGuard: () => coord.guard,
    verifyTerm: async () => {
      leaseCalls += 1;
      return true;
    },
  });

  // evaluate 必须经 guard.assertWritable() 实时发现 recovery-pending，走纯只读返回且零落盘
  const view = await engine.evaluate({ scopeId: "amber", trigger: "manual" });
  assert.equal(view.fused, false);
  assert.equal(view.candidates.length, 1);
  assert.equal(leaseCalls, 0, "实时检测到恢复挂起时绝不得调用 leaseGuardChecker.check('write')");
  assert.deepEqual(await readdir(stateRoot), [], "实时检测到恢复挂起时 stateRoot 必须零文件");

  // apply 也必须拒绝执行
  await assert.rejects(
    () => engine.apply({ scopeId: "amber", trigger: "manual", operationId: "op-cbug10-blocked" }),
    (err) => err.code === "INVALID_STATE",
  );
  assert.deepEqual(await readdir(stateRoot), [], "apply 被拒后 stateRoot 仍必须零文件");

  // 清除恢复挂起标记后，无需重启即可恢复正常记账
  await externalCoord.completeRecovery();
  const afterRecovery = await engine.evaluate({ scopeId: "amber", trigger: "manual" });
  assert.equal(afterRecovery.fused, false);
  assert.equal(leaseCalls, 1, "恢复可写后 evaluate 正常走租约校验并记账");
  assert.equal((await readdir(stateRoot)).includes("auto-organize.json"), true);
});

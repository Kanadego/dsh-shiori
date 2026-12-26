// Shiori 0.7-02 (T04/T06) · 会话绑定、共享授权、Windows Junction、并发竞争与跨进程持久测试
//
// 仅使用独立临时目录与合成数据，不读写真实库、不改写 0.6 正文、偏好或 stateRoot。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createBindingAdmin,
  createBindingPolicy,
  createHostAdminAuthority,
} from "../../src/host/binding.mjs";
import { createBindingStore } from "../../src/storage/binding-store.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BINDING_MODULE_URL = pathToFileURL(path.join(REPO_ROOT, "src/host/binding.mjs")).href;
const RM_OPTS = { recursive: true, force: true, maxRetries: 8, retryDelay: 50 };

function makeCtx(overrides = {}) {
  return {
    libraryId: "lib-synth-01",
    host: "antigravity",
    storeId: "ag-store-main",
    sessionId: "sess-1",
    rootSessionId: null,
    role: "main",
    workspace: { kind: "none" },
    event: "session-start",
    turnId: "turn-1",
    ...overrides,
  };
}

async function seedSyntheticSandbox(t) {
  const base = await mkdtemp(path.join(tmpdir(), "shiori07-binding-test-"));
  t.after(() => rm(base, RM_OPTS));

  const dataRoot = path.join(base, "data");
  const stateRoot = path.join(base, "state");
  const projA = path.join(base, "proj-a");
  const projB = path.join(base, "proj-b");
  const projSub = path.join(projA, "packages", "core");
  const junctionProjA = path.join(base, "junction-proj-a");
  const junctionDataRoot = path.join(base, "junction-data");
  const sharedRoot = path.join(base, "shared-binding");
  const localRootA = path.join(base, "local-profile-a");
  const localRootB = path.join(base, "local-profile-b");

  await mkdir(path.join(dataRoot, "persona"), { recursive: true });
  await mkdir(path.join(dataRoot, "scopes", "jia", "topics"), { recursive: true });
  await mkdir(path.join(stateRoot, "ledger"), { recursive: true });
  await mkdir(projSub, { recursive: true });
  await mkdir(projB, { recursive: true });

  await writeFile(path.join(dataRoot, "persona", "jia.md"), "# 甲人设\n合成人设甲\n", "utf8");
  await writeFile(path.join(dataRoot, "persona", "yi.md"), "# 乙人设\n合成人设乙\n", "utf8");
  await writeFile(path.join(dataRoot, "scopes", "jia", "core.md"), "# 甲核心\n合成 Core\n", "utf8");
  await writeFile(path.join(stateRoot, "ledger", "marker.json"), "{\"ok\":true}\n", "utf8");

  await symlink(projA, junctionProjA, process.platform === "win32" ? "junction" : "dir");
  await symlink(dataRoot, junctionDataRoot, process.platform === "win32" ? "junction" : "dir");

  return {
    base,
    dataRoot,
    stateRoot,
    projA,
    projB,
    projSub,
    junctionProjA,
    junctionDataRoot,
    sharedRoot,
    localRootA,
    localRootB,
  };
}

async function snapshotDirTree(root) {
  const out = {};
  async function walk(abs, relParts) {
    const entries = await readdir(abs, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        await walk(full, [...relParts, entry.name]);
      } else if (entry.isFile()) {
        out[[...relParts, entry.name].join("/")] = await readFile(full, "utf8");
      }
    }
  }
  await walk(root, []);
  return createHash("sha256").update(JSON.stringify(out)).digest("hex");
}

function runChildScript(script, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`child exited ${code}: ${stderr}\nstdout: ${stdout}`));
      } else {
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      }
    });
  });
}

test("T04：预览无写入、两端不同默认卡、修改默认只影响新绑定、反重力首启绑定且禁切、DSH 受权可切", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const dataHashBefore = await snapshotDirTree(env.dataRoot);
  const stateHashBefore = await snapshotDirTree(env.stateRoot);

  const authority = createHostAdminAuthority();
  const adminCap = authority.issue("panel-owner");
  const store = createBindingStore({
    libraryId: "lib-synth-01",
    dataRoot: env.dataRoot,
    bindingRoot: path.join(env.base, "binding-store"),
  });
  const policy = createBindingPolicy({ store });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });

  // 授权甲、乙两张卡。
  await admin.grant(adminCap, { personaId: "jia" });
  await admin.grant(adminCap, { personaId: "yi" });

  // 两端对同一工作区设置不同默认卡：DSH -> jia，Antigravity -> yi。
  await admin.setWorkspaceDefault(adminCap, { host: "dsh", workspacePath: env.projA, personaId: "jia" });
  await admin.setWorkspaceDefault(adminCap, { host: "antigravity", workspacePath: env.projA, personaId: "yi" });

  // 1) Antigravity 预览不落盘；随后更改默认卡为 jia，再 bind 应拿到最新默认 jia。
  const agCtx1 = makeCtx({
    host: "antigravity",
    storeId: "ag-store-1",
    sessionId: "ag-s1",
    workspace: { kind: "single", path: env.projA },
    event: "session-start",
  });
  const preview1 = await policy.preview(agCtx1);
  assert.equal(preview1.allowed, true);
  assert.deepEqual(preview1.binding, { scopeId: "yi", personaId: "yi", epoch: 1 });
  assert.equal(await store.getSessionBinding({ host: "antigravity", storeId: "ag-store-1", sessionId: "ag-s1" }), null);

  await admin.setWorkspaceDefault(adminCap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });
  const bound1 = await policy.bind(agCtx1);
  assert.equal(bound1.allowed, true);
  assert.deepEqual(bound1.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  // 2) 再次变更默认卡为 yi：已绑定的 ag-s1 在 resume / compact / turn 仍沿用 jia；新会话 ag-s2 取 yi。
  await admin.setWorkspaceDefault(adminCap, { host: "antigravity", workspacePath: env.projA, personaId: "yi" });
  const resumed1 = await policy.bind({ ...agCtx1, event: "resume" });
  assert.equal(resumed1.allowed, true);
  assert.deepEqual(resumed1.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });
  const compacted1 = await policy.bind({ ...agCtx1, event: "compact" });
  assert.equal(compacted1.allowed, true);
  assert.deepEqual(compacted1.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  const agCtx2 = makeCtx({
    host: "antigravity",
    storeId: "ag-store-1",
    sessionId: "ag-s2",
    workspace: { kind: "single", path: env.projA },
    event: "session-start",
  });
  const bound2 = await policy.bind(agCtx2);
  assert.equal(bound2.allowed, true);
  assert.deepEqual(bound2.binding, { scopeId: "yi", personaId: "yi", epoch: 1 });

  // 3) Antigravity 未经 session-start 的 turn/tool 不得绑定；且中途 switchPersona 后端拒绝。
  const agNoStart = await policy.bind(makeCtx({
    host: "antigravity",
    storeId: "ag-store-1",
    sessionId: "ag-s-never-started",
    workspace: { kind: "single", path: env.projA },
    event: "turn",
  }));
  assert.equal(agNoStart.allowed, false);
  assert.equal(agNoStart.reason, "antigravity-requires-session-start");
  assert.equal(agNoStart.binding, null);

  const agSwitch = await policy.switchPersona(agCtx1, "yi");
  assert.equal(agSwitch.allowed, false);
  assert.equal(agSwitch.reason, "host-switch-forbidden");
  assert.equal(agSwitch.binding, null);

  // 4) DSH 首次按工作区默认绑 jia，且允许受权切卡到 yi，但拒绝切到未授权卡 "bing"。
  const dshCtx = makeCtx({
    host: "dsh",
    storeId: "dsh-store-1",
    sessionId: "dsh-s1",
    workspace: { kind: "single", path: env.projA },
    event: "session-start",
  });
  const dshBound = await policy.bind(dshCtx);
  assert.equal(dshBound.allowed, true);
  assert.deepEqual(dshBound.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  const dshDeniedSwitch = await policy.switchPersona(dshCtx, "bing");
  assert.equal(dshDeniedSwitch.allowed, false);
  assert.equal(dshDeniedSwitch.binding, null);

  const dshSwitched = await policy.switchPersona(dshCtx, "yi");
  assert.equal(dshSwitched.allowed, true);
  assert.deepEqual(dshSwitched.binding, { scopeId: "yi", personaId: "yi", epoch: 1 });

  // 验证 0.6 正文与 stateRoot 零改动。
  assert.equal(await snapshotDirTree(env.dataRoot), dataHashBefore);
  assert.equal(await snapshotDirTree(env.stateRoot), stateHashBefore);
});

test("T04：显式无目录用全局默认、初装为空白；身份缺失、未知目录、未映射与多根/别名冲突不回退私有卡", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const authority = createHostAdminAuthority();
  const cap = authority.issue("owner");
  const store = createBindingStore({
    libraryId: "lib-synth-01",
    dataRoot: env.dataRoot,
    bindingRoot: path.join(env.base, "binding-store"),
  });
  const policy = createBindingPolicy({ store });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });

  await admin.grant(cap, { personaId: "jia" });
  await admin.grant(cap, { personaId: "yi" });
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });

  // 初装全球默认为空白（null）：显式 workspace=none 绑定空白，不给私有权限。
  const noneCtx1 = makeCtx({ sessionId: "ag-none-1", workspace: { kind: "none" } });
  const nonePreview = await policy.preview(noneCtx1);
  assert.equal(nonePreview.allowed, false);
  assert.equal(nonePreview.binding, null);
  assert.equal(nonePreview.blank, true);

  const noneBind1 = await policy.bind(noneCtx1);
  assert.equal(noneBind1.allowed, false);
  assert.equal(noneBind1.binding, null);
  assert.equal(noneBind1.blank, true);

  // 设置全局默认卡为 yi：旧空白会话仍空白，新无目录会话绑定 yi。
  await admin.setGlobalDefault(cap, { host: "antigravity", personaId: "yi" });
  const noneStillBlank = await policy.bind({ ...noneCtx1, event: "resume" });
  assert.equal(noneStillBlank.allowed, false);
  assert.equal(noneStillBlank.binding, null);

  const noneBind2 = await policy.bind(makeCtx({ sessionId: "ag-none-2", workspace: { kind: "none" } }));
  assert.equal(noneBind2.allowed, true);
  assert.deepEqual(noneBind2.binding, { scopeId: "yi", personaId: "yi", epoch: 1 });

  // 即使全局默认是 yi，以下情形绝不回退私有卡：
  // 1) 身份缺失（libraryId / storeId / sessionId 为 null 或 host 非法）
  for (const bad of [
    { libraryId: null },
    { storeId: null },
    { sessionId: null },
    { host: "other" },
    { role: "unknown" },
  ]) {
    const res = await policy.bind(makeCtx(bad));
    assert.equal(res.allowed, false);
    assert.equal(res.binding, null);
  }

  // 2) workspace=unknown / 相对路径 / 空多根
  for (const ws of [
    { kind: "unknown" },
    { kind: "single", path: "relative/proj-a" },
    { kind: "multi", paths: [] },
  ]) {
    const res = await policy.bind(makeCtx({ sessionId: "ag-bad-ws", workspace: ws }));
    assert.equal(res.allowed, false);
    assert.equal(res.binding, null);
  }

  // 3) 未授权项目 projB（未映射工作区）不回退全局默认 yi！
  const unmappedRes = await policy.bind(makeCtx({ sessionId: "ag-proj-b", workspace: { kind: "single", path: env.projB } }));
  assert.equal(unmappedRes.allowed, false);
  assert.equal(unmappedRes.binding, null);

  // 4) 多根映射冲突（projA -> jia 与 projB -> 未映射，或 projA -> jia 与 projB -> yi）
  const multiConflict1 = await policy.bind(makeCtx({
    sessionId: "ag-multi-1",
    workspace: { kind: "multi", paths: [env.projA, env.projB] },
  }));
  assert.equal(multiConflict1.allowed, false);
  assert.equal(multiConflict1.binding, null);

  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projB, personaId: "yi" });
  const multiConflict2 = await policy.bind(makeCtx({
    sessionId: "ag-multi-2",
    workspace: { kind: "multi", paths: [env.projA, env.projB] },
  }));
  assert.equal(multiConflict2.allowed, false);
  assert.equal(multiConflict2.binding, null);

  // 5) 多根若是同一物理根目录的 Junction 别名，无冲突可绑 jia。
  const multiAliasSame = await policy.bind(makeCtx({
    sessionId: "ag-multi-alias",
    workspace: { kind: "multi", paths: [env.projA, env.junctionProjA] },
  }));
  assert.equal(multiAliasSame.allowed, true);
  assert.deepEqual(multiAliasSame.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });
});

test("Windows Junction 路径归一化、同库不同 Profile 共享授权、独立会话存储同名会话不碰撞", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const authority = createHostAdminAuthority();
  const cap = authority.issue("owner");

  // Profile A 使用真实 dataRoot + localRootA；Profile B 使用 Junction dataRoot + localRootB。
  // 两者共享同一物理库，故 sharedDir 与文件锁自动落在同一真实物理目录！
  const storeProfileA = createBindingStore({
    libraryId: "lib-shared",
    dataRoot: env.dataRoot,
    localRoot: env.localRootA,
  });
  const storeProfileB = createBindingStore({
    libraryId: "lib-shared",
    dataRoot: env.junctionDataRoot,
    localRoot: env.localRootB,
  });
  assert.equal(storeProfileA.sharedDir, storeProfileB.sharedDir);
  assert.notEqual(storeProfileA.localDir, storeProfileB.localDir);

  const adminA = createBindingAdmin({ store: storeProfileA, verifyAdmin: authority.verify });
  const policyA = createBindingPolicy({ store: storeProfileA });
  const adminB = createBindingAdmin({ store: storeProfileB, verifyAdmin: authority.verify });
  const policyB = createBindingPolicy({ store: storeProfileB });

  // Profile A 授权 jia；Profile B 通过 Junction 路径也能立刻读到授权并绑定！
  await adminA.grant(cap, { personaId: "jia" });
  await adminA.grant(cap, { personaId: "yi" });
  await adminA.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });
  await adminB.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });

  // 经 Junction 与子路径与 Windows 扩展路径绑定同一会话存储里的不同会话。
  const viaJunction = await policyA.bind(makeCtx({
    libraryId: "lib-shared",
    storeId: "shared-store",
    sessionId: "s-junction",
    workspace: { kind: "single", path: env.junctionProjA },
  }));
  assert.equal(viaJunction.allowed, true);
  assert.deepEqual(viaJunction.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  const viaSubAndExtended = await policyB.bind(makeCtx({
    libraryId: "lib-shared",
    storeId: "shared-store",
    sessionId: "s-sub",
    workspace: {
      kind: "single",
      path: process.platform === "win32" ? `\\\\?\\${env.projSub}` : env.projSub,
    },
  }));
  assert.equal(viaSubAndExtended.allowed, true);
  assert.deepEqual(viaSubAndExtended.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  // Profile A 撤权 jia，Profile B 立即阻断。
  await adminA.revoke(cap, { personaId: "jia" });
  const bCheck = await policyB.authorize(makeCtx({
    libraryId: "lib-shared",
    storeId: "shared-store",
    sessionId: "s-sub",
    workspace: { kind: "single", path: env.projSub },
  }), { action: "read", resource: { kind: "topic", key: "restricted-x", visibility: "private" } });
  assert.equal(bCheck.allowed, false);
  assert.equal(bCheck.reason, "persona-revoked");
  assert.equal(bCheck.binding, null);

  // 独立会话存储（storeId 不同）中的同名会话 "same-session-id" 互不碰撞。
  await adminA.setWorkspaceDefault(cap, { host: "dsh", workspacePath: env.projA, personaId: "yi" });
  await adminA.setWorkspaceDefault(cap, { host: "dsh", workspacePath: env.projB, personaId: "jia" });
  await adminA.grant(cap, { personaId: "jia" }); // 重授 jia（epoch=3）

  const sStore1 = await policyA.bind(makeCtx({
    libraryId: "lib-shared",
    host: "dsh",
    storeId: "store-alpha",
    sessionId: "same-session-id",
    workspace: { kind: "single", path: env.projA },
  }));
  const sStore2 = await policyA.bind(makeCtx({
    libraryId: "lib-shared",
    host: "dsh",
    storeId: "store-beta",
    sessionId: "same-session-id",
    workspace: { kind: "single", path: env.projB },
  }));
  assert.equal(sStore1.binding.personaId, "yi");
  assert.equal(sStore2.binding.personaId, "jia");
});

test("首次竞争并发不重复绑定/覆盖，跨进程重开能复用且断点重启不丢失状态", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const authority = createHostAdminAuthority();
  const cap = authority.issue("owner");
  const bindingRoot = path.join(env.base, "binding-root");

  const store = createBindingStore({ libraryId: "lib-proc", bindingRoot });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });
  await admin.grant(cap, { personaId: "jia" });
  await admin.grant(cap, { personaId: "yi" });
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });

  // 两个真实子进程并发首次绑定同一逻辑会话，同时修改默认卡，绝不覆盖或重复写。
  const childScript = `
    import { createBindingPolicy } from ${JSON.stringify(BINDING_MODULE_URL)};
    const policy = createBindingPolicy({ libraryId: "lib-proc", bindingRoot: process.env.TEST_BINDING_ROOT });
    const res = await policy.bind({
      libraryId: "lib-proc",
      host: "antigravity",
      storeId: "proc-store",
      sessionId: "race-session",
      rootSessionId: null,
      role: "main",
      workspace: { kind: "single", path: process.env.TEST_WS },
      event: "session-start",
      turnId: "t1",
    });
    console.log(JSON.stringify(res));
  `;
  const childEnv = { TEST_BINDING_ROOT: bindingRoot, TEST_WS: env.projA };
  const [r1, r2] = await Promise.all([
    runChildScript(childScript, childEnv),
    runChildScript(childScript, childEnv),
  ]);
  const parsed1 = JSON.parse(r1.stdout);
  const parsed2 = JSON.parse(r2.stdout);
  assert.equal(parsed1.allowed, true);
  assert.equal(parsed2.allowed, true);
  assert.equal(parsed1.binding.personaId, "jia");
  assert.equal(parsed2.binding.personaId, "jia");
  assert.equal([parsed1.reused, parsed2.reused].filter((v) => v === false).length, 1);
  assert.equal([parsed1.reused, parsed2.reused].filter((v) => v === true).length, 1);

  // 更改默认卡并模拟残留 .tmp-* 崩溃文件，新进程重开仍复用 jia。
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "yi" });
  await writeFile(path.join(store.sharedDir, ".grants.json.tmp-crash"), "{partial", "utf8");

  const reopenScript = `
    import { createBindingPolicy } from ${JSON.stringify(BINDING_MODULE_URL)};
    const policy = createBindingPolicy({ libraryId: "lib-proc", bindingRoot: process.env.TEST_BINDING_ROOT });
    const res = await policy.bind({
      libraryId: "lib-proc",
      host: "antigravity",
      storeId: "proc-store",
      sessionId: "race-session",
      rootSessionId: null,
      role: "main",
      workspace: { kind: "single", path: process.env.TEST_WS },
      event: "resume",
      turnId: "t2",
    });
    const auth = await policy.authorize({
      libraryId: "lib-proc",
      host: "antigravity",
      storeId: "proc-store",
      sessionId: "race-session",
      rootSessionId: null,
      role: "main",
      workspace: { kind: "single", path: process.env.TEST_WS },
      event: "turn",
      turnId: "t2",
    }, { action: "read", resource: { kind: "core", key: null, visibility: "private" }, expectedEpoch: null });
    console.log(JSON.stringify({ res, auth }));
  `;
  const reopened = JSON.parse((await runChildScript(reopenScript, childEnv)).stdout);
  assert.equal(reopened.res.binding.personaId, "jia");
  assert.equal(reopened.res.reused, true);
  assert.equal(reopened.auth.allowed, true);
  assert.equal(reopened.auth.binding.personaId, "jia");
});

test("存储损坏时 fail-closed（绝不回退默认或放行私有权限）", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const authority = createHostAdminAuthority();
  const cap = authority.issue("owner");
  const bindingRoot = path.join(env.base, "binding-corrupt");
  const store = createBindingStore({ libraryId: "lib-corrupt", bindingRoot });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });
  const policy = createBindingPolicy({ store });

  await admin.grant(cap, { personaId: "jia" });
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });
  await policy.bind(makeCtx({
    libraryId: "lib-corrupt",
    workspace: { kind: "single", path: env.projA },
  }));

  // 破坏 grants.json：authorize 必须显式失败，绝不静默当未授权或放行。
  await writeFile(path.join(store.sharedDir, "grants.json"), "{broken-json", "utf8");
  await assert.rejects(
    () => policy.authorize(makeCtx({
      libraryId: "lib-corrupt",
      workspace: { kind: "single", path: env.projA },
    }), { action: "read", resource: { kind: "core", key: null, visibility: "private" } }),
    (err) => err.code === "INVALID_STATE",
  );

  // 数组元素非字符串也必须按 INVALID_STATE 显式失败（不抛 TypeError）。
  await writeFile(path.join(store.sharedDir, "grants.json"), JSON.stringify({
    schemaVersion: 1,
    libraryId: "lib-corrupt",
    canonicalDataRoot: null,
    personas: {
      jia: {
        granted: true,
        epoch: 1,
        hosts: ["antigravity"],
        workspaces: null,
        revokedWorkspaces: [123],
      },
    },
  }), "utf8");
  await assert.rejects(
    () => policy.authorize(makeCtx({
      libraryId: "lib-corrupt",
      workspace: { kind: "single", path: env.projA },
    }), { action: "read", resource: { kind: "core", key: null, visibility: "private" } }),
    (err) => err.code === "INVALID_STATE",
  );
});

test("Junction 越出已授权父目录不得继承父映射；存储存在别名冲突时不猜测私有卡", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const authority = createHostAdminAuthority();
  const cap = authority.issue("owner");
  const bindingRoot = path.join(env.base, "binding-junc-conflict");
  const store = createBindingStore({ libraryId: "lib-junc", bindingRoot });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });
  const policy = createBindingPolicy({ store });

  await admin.grant(cap, { personaId: "jia" });
  await admin.grant(cap, { personaId: "yi" });
  await admin.setGlobalDefault(cap, { host: "antigravity", personaId: "yi" });
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });

  // 在已授权目录 projA 内部放置指向未授权目录 projB 的 Junction：必须解析到 projB，绝不能套用 projA 的 jia 映射！
  const linkInsideA = path.join(env.projA, "link-to-b");
  await symlink(env.projB, linkInsideA, process.platform === "win32" ? "junction" : "dir");
  const escapeAttempt = await policy.bind(makeCtx({
    libraryId: "lib-junc",
    sessionId: "s-junc-escape",
    workspace: { kind: "single", path: linkInsideA },
  }));
  assert.equal(escapeAttempt.allowed, false);
  assert.equal(escapeAttempt.reason, "workspace-unmapped");
  assert.equal(escapeAttempt.binding, null);

  // 若存储中出现两条规范化后指向同一物理路径却映射不同人设的记录（如人工/外部写入的 Junction 别名冲突），不得猜测。
  const defaultsFile = path.join(store.localDir, "defaults", "antigravity.json");
  const defaultsDoc = JSON.parse(await readFile(defaultsFile, "utf8"));
  defaultsDoc.workspaces.push({
    workspace: env.junctionProjA,
    canonicalPath: env.junctionProjA,
    personaId: "yi",
    updatedAt: "2026-12-21T00:00:00.000Z",
    updatedBy: "external",
  });
  await writeFile(defaultsFile, JSON.stringify(defaultsDoc, null, 2), "utf8");

  const conflictPreview = await policy.preview(makeCtx({
    libraryId: "lib-junc",
    sessionId: "s-junc-conflict",
    workspace: { kind: "single", path: env.projA },
  }));
  assert.equal(conflictPreview.allowed, false);
  assert.equal(conflictPreview.reason, "workspace-mapping-conflict");
  assert.equal(conflictPreview.binding, null);

  const conflictBind = await policy.bind(makeCtx({
    libraryId: "lib-junc",
    sessionId: "s-junc-conflict",
    workspace: { kind: "single", path: env.junctionProjA },
  }));
  assert.equal(conflictBind.allowed, false);
  assert.equal(conflictBind.reason, "workspace-mapping-conflict");
  assert.equal(conflictBind.binding, null);
});

test("R1 回归：多根首次一致绑定后仅改一侧引发冲突，重启后 resume 的 bind/preview/authorize 一致拒绝；单根改默认不影响原会话", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const authority = createHostAdminAuthority();
  const cap = authority.issue("owner");
  const bindingRoot = path.join(env.base, "binding-r1");
  const store = createBindingStore({ libraryId: "lib-r1", bindingRoot });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });
  const policy = createBindingPolicy({ store });

  await admin.grant(cap, { personaId: "jia" });
  await admin.grant(cap, { personaId: "yi" });
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projB, personaId: "jia" });

  // 1) 多根 A+B 同映甲：首次绑定成功。
  const multiCtx = makeCtx({
    libraryId: "lib-r1",
    sessionId: "s-multi-r1",
    workspace: { kind: "multi", paths: [env.projA, env.projB] },
  });
  const firstBind = await policy.bind(multiCtx);
  assert.equal(firstBind.allowed, true);
  assert.deepEqual(firstBind.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  // 同时建一个单根对照会话（仅绑定 projA -> jia）。
  const singleCtx = makeCtx({
    libraryId: "lib-r1",
    sessionId: "s-single-r1",
    workspace: { kind: "single", path: env.projA },
  });
  const singleBind = await policy.bind(singleCtx);
  assert.equal(singleBind.allowed, true);

  // 2) 仅将 B 改为 yi：A+B 变为冲突；重启（新建 store/policy）后 resume 的 bind、preview、authorize 均必须拒绝，且不改绑原记录。
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projB, personaId: "yi" });
  const reopenedStore = createBindingStore({ libraryId: "lib-r1", bindingRoot });
  const reopenedPolicy = createBindingPolicy({ store: reopenedStore });

  const resumeConflict = await reopenedPolicy.bind({ ...multiCtx, event: "resume", turnId: "t2" });
  assert.equal(resumeConflict.allowed, false);
  assert.equal(resumeConflict.reason, "workspace-multi-conflict");
  assert.equal(resumeConflict.binding, null);

  const previewConflict = await reopenedPolicy.preview({ ...multiCtx, event: "turn", turnId: "t2" });
  assert.equal(previewConflict.allowed, false);
  assert.equal(previewConflict.reason, "workspace-multi-conflict");
  assert.equal(previewConflict.binding, null);

  const authConflict = await reopenedPolicy.authorize({ ...multiCtx, event: "turn", turnId: "t2" }, {
    action: "read",
    resource: { kind: "core", key: null, visibility: "private" },
  });
  assert.equal(authConflict.allowed, false);
  assert.equal(authConflict.reason, "workspace-multi-conflict");
  assert.equal(authConflict.binding, null);

  // 存储原绑定仍保持 jia 未被覆盖；恢复 B->jia 后原会话 resume 可再次复用 jia。
  const storedRaw = await reopenedStore.getSessionBinding({
    host: "antigravity",
    storeId: multiCtx.storeId,
    sessionId: multiCtx.sessionId,
  });
  assert.equal(storedRaw.personaId, "jia");
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projB, personaId: "jia" });
  const recovered = await reopenedPolicy.bind({ ...multiCtx, event: "resume", turnId: "t3" });
  assert.equal(recovered.allowed, true);
  assert.deepEqual(recovered.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });

  // 3) 正反对照：单根改默认（projA -> yi）不影响已绑定的 s-single-r1（resume / preview / authorize 均保持 jia）。
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "yi" });
  const singleResume = await reopenedPolicy.bind({ ...singleCtx, event: "resume", turnId: "t4" });
  assert.equal(singleResume.allowed, true);
  assert.deepEqual(singleResume.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });
  const singlePreview = await reopenedPolicy.preview(singleCtx);
  assert.equal(singlePreview.allowed, true);
  assert.deepEqual(singlePreview.binding, { scopeId: "jia", personaId: "jia", epoch: 1 });
});

test("R3 回归：bindings.json 条目损坏 fail-closed（INVALID_STATE）且原型属性名不泄漏或抛 DataCloneError", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const authority = createHostAdminAuthority();
  const cap = authority.issue("owner");
  const bindingRoot = path.join(env.base, "binding-r3");
  const store = createBindingStore({ libraryId: "lib-r3", bindingRoot });
  const admin = createBindingAdmin({ store, verifyAdmin: authority.verify });
  const policy = createBindingPolicy({ store });

  await admin.grant(cap, { personaId: "jia" });
  await admin.setWorkspaceDefault(cap, { host: "antigravity", workspacePath: env.projA, personaId: "jia" });
  await policy.bind(makeCtx({
    libraryId: "lib-r3",
    sessionId: "s-valid",
    workspace: { kind: "single", path: env.projA },
  }));

  // 1) 原型属性名查询：getGrant / getSessionBinding 返回 null，不抛 DataCloneError 也不返回 {}。
  for (const protoKey of ["toString", "constructor", "__proto__", "valueOf", "hasOwnProperty"]) {
    assert.equal(await store.getGrant(protoKey), null);
    assert.equal(await store.getSessionBinding({ host: "antigravity", storeId: "ag-store-main", sessionId: protoKey }), null);
  }
  await assert.rejects(
    () => store.bindSessionIfAbsent({
      host: "antigravity",
      storeId: "ag-store-main",
      sessionId: "__proto__",
      createBinding: async () => ({}),
    }),
    (err) => err.code === "INVALID_INPUT",
  );

  // 2) bindings.json 各类条目损坏（非字符串路径、身份不匹配、负代次、__proto__ 键）均必须抛 INVALID_STATE。
  const bindingsDir = path.join(store.localDir, "bindings");
  const [bindingFileName] = await readdir(bindingsDir);
  const bindingFile = path.join(bindingsDir, bindingFileName);
  const goodDoc = JSON.parse(await readFile(bindingFile, "utf8"));

  const corruptedDocs = [
    (() => {
      const d = structuredClone(goodDoc);
      d.sessions["s-valid"].workspaceCanonicalPaths = [123];
      return d;
    })(),
    (() => {
      const d = structuredClone(goodDoc);
      d.sessions["s-valid"].scopeId = "yi";
      return d;
    })(),
    (() => {
      const d = structuredClone(goodDoc);
      d.sessions["s-valid"].sessionId = "tampered";
      return d;
    })(),
    (() => {
      const d = structuredClone(goodDoc);
      d.sessions["s-valid"].boundEpoch = -1;
      return d;
    })(),
    '{"schemaVersion":1,"libraryId":"lib-r3","host":"antigravity","storeId":"ag-store-main","sessions":{"__proto__":{"libraryId":"lib-r3"}}}',
  ];

  for (const bad of corruptedDocs) {
    const content = typeof bad === "string" ? bad : JSON.stringify(bad);
    await writeFile(bindingFile, content, "utf8");
    await assert.rejects(
      () => policy.authorize(makeCtx({
        libraryId: "lib-r3",
        sessionId: "s-valid",
        workspace: { kind: "single", path: env.projA },
      }), { action: "read", resource: { kind: "core", key: null, visibility: "private" } }),
      (err) => err.code === "INVALID_STATE",
    );
  }
});

test("0.7 七轮复审回归（J2/J3）：mutateGrantsAtomic 单锁单写、双向并发不复活撤权、真实落盘失败零半成品与工作区限制保真", async (t) => {
  const { mkdirSync } = await import("node:fs");
  const env = await seedSyntheticSandbox(t);

  // 1) 空表过滤保留字/global/空串去重、expectedEpoch 校验失败零触盘、单次原子落盘
  const root1 = path.join(env.base, "atomic-1");
  const store1 = createBindingStore({ libraryId: "lib-atomic-1", bindingRoot: root1 });

  // 空表时 expectedEpoch > 0 报 REVISION_CONFLICT 且磁盘不留下任何半成品
  await assert.rejects(
    () => store1.mutateGrantsAtomic({
      seedLocalPersonas: ["beta", "alpha", "global", "GLOBAL", "__proto__", "constructor", "", "  ", "alpha"],
      seedHost: "dsh",
      operations: [{ op: "patch", personaId: "alpha", addHosts: ["antigravity"], expectedEpoch: 1 }],
      actorId: "admin-1",
    }),
    (err) => err.code === "REVISION_CONFLICT",
  );
  assert.deepEqual(await store1.listGrants(), {}, "校验失败时不得向磁盘写入半成品");

  // 多条操作中后一条失败（如第二条 expectedEpoch 冲突），前一条修改也不得落盘
  await assert.rejects(
    () => store1.mutateGrantsAtomic({
      seedLocalPersonas: ["alpha", "beta"],
      seedHost: "dsh",
      operations: [
        { op: "patch", personaId: "alpha", addHosts: ["antigravity"], expectedEpoch: 0 },
        { op: "revoke", personaId: "beta", host: "dsh", expectedEpoch: 9 },
      ],
      actorId: "admin-1",
    }),
    (err) => err.code === "REVISION_CONFLICT",
  );
  assert.deepEqual(await store1.listGrants(), {}, "中途操作失败时整批必须零触盘");

  // 空表时 expectedEpoch: 0 放行，seed 与操作合并单次落盘
  const initRes = await store1.mutateGrantsAtomic({
    seedLocalPersonas: ["beta", "alpha", "global", "GLOBAL", "__proto__", "prototype", "", "beta"],
    seedHost: "dsh",
    operations: [{ op: "patch", personaId: "alpha", addHosts: ["antigravity"], expectedEpoch: 0 }],
    actorId: "admin-1",
  });
  assert.equal(initRes.wasEmpty, true);
  assert.deepEqual(initRes.seeded, ["alpha", "beta"]);
  assert.deepEqual(initRes.personas.alpha.hosts, ["antigravity", "dsh"]);
  assert.equal(initRes.personas.alpha.epoch, 1);
  assert.deepEqual(initRes.personas.beta.hosts, ["dsh"]);
  assert.equal(initRes.personas.beta.epoch, 1);

  // 既有非空授权表绝不自动为未在 operations 中的缺失卡（gamma）补授权
  const nonEmptyRes = await store1.mutateGrantsAtomic({
    seedLocalPersonas: ["alpha", "beta", "gamma"],
    seedHost: "dsh",
    operations: [{ op: "revoke", personaId: "beta", host: "dsh", expectedEpoch: 1 }],
    actorId: "admin-1",
  });
  assert.equal(nonEmptyRes.wasEmpty, false);
  assert.deepEqual(nonEmptyRes.seeded, []);
  assert.equal(await store1.getGrant("gamma"), null, "非空表不得为未操作缺失卡自动补授权");
  assert.equal((await store1.getGrant("beta")).granted, false);
  assert.deepEqual((await store1.getGrant("beta")).hosts, []);
  assert.equal((await store1.getGrant("beta")).epoch, 2);

  // 2) F3b + R1：既有表下 onboarding-share 绝不复活已禁 DSH，且完整保留 workspaces / revokedWorkspaces
  const wsSub = path.join(env.projA, "packages", "core");
  await store1.setGrant({ personaId: "alpha", granted: true, hosts: ["antigravity"], workspaces: [env.projA], actorId: "admin-1" });
  await store1.revokeGrant({ personaId: "alpha", workspacePath: wsSub, actorId: "admin-1" });
  await store1.mutateGrantsAtomic({
    seedLocalPersonas: ["alpha", "beta", "gamma"],
    seedHost: "dsh",
    operations: [{ op: "onboarding-share", personaIds: ["alpha"], hosts: ["dsh", "antigravity"] }],
    actorId: "dsh-admin",
  });
  const alphaAfterOnboard = await store1.getGrant("alpha");
  assert.deepEqual(alphaAfterOnboard.hosts, ["antigravity"], "F3b：向导不得复活已禁的 DSH");
  assert.equal(alphaAfterOnboard.workspaces.length, 1, "R1：向导必须保留 workspaces 白名单");
  assert.equal(alphaAfterOnboard.revokedWorkspaces.length, 1, "R1：向导必须保留 revokedWorkspaces");
  assert.equal(await store1.getGrant("gamma"), null);

  // 3) J2 真实并发争抢：两个独立 store 实例同时竞争首次初始化（一端共享 alpha，一端撤权 beta）
  for (const round of [1, 2, 3, 4]) {
    const raceRoot = path.join(env.base, `atomic-race-${round}`);
    const sDsh = createBindingStore({ libraryId: `lib-race-${round}`, bindingRoot: raceRoot });
    const sAg = createBindingStore({ libraryId: `lib-race-${round}`, bindingRoot: raceRoot });
    const opDsh = () => sDsh.mutateGrantsAtomic({
      seedLocalPersonas: ["alpha", "beta"],
      seedHost: "dsh",
      operations: [{ op: "patch", personaId: "alpha", addHosts: ["antigravity"] }],
      actorId: "dsh",
    });
    const opAg = () => sAg.mutateGrantsAtomic({
      seedLocalPersonas: ["alpha", "beta"],
      seedHost: "dsh",
      operations: [{ op: "revoke", personaId: "beta", host: "dsh" }],
      actorId: "ag",
    });
    const [r1, r2] = round % 2 === 1
      ? await Promise.all([opDsh(), opAg()])
      : await Promise.all([opAg(), opDsh()]);
    assert.equal([r1.wasEmpty, r2.wasEmpty].filter(Boolean).length, 1, "并发初始化只能有一方看到 wasEmpty=true");
    const finalAlpha = await sDsh.getGrant("alpha");
    const finalBeta = await sDsh.getGrant("beta");
    assert.equal(finalAlpha.granted, true);
    assert.deepEqual(finalAlpha.hosts, ["antigravity", "dsh"]);
    assert.equal(finalBeta.granted, false, "并发下 beta 撤权绝不能被另一端覆盖复活");
    assert.deepEqual(finalBeta.hosts, []);
  }

  // 4) J3 真实底层落盘故障注入 + 重试：在 readGrantsDoc 后、atomicReplace 前制造磁盘写失败，确保零半成品且重试完整落盘
  const faultRoot = path.join(env.base, "atomic-fault");
  let injectFault = true;
  let grantsFilePath = null;
  const faultyStore = createBindingStore({
    libraryId: "lib-fault",
    bindingRoot: faultRoot,
    nowIso: () => {
      if (injectFault && grantsFilePath) {
        injectFault = false;
        // 用同名目录占住 grants.json，迫使 atomicReplace 真实触发系统级写入错误
        mkdirSync(grantsFilePath, { recursive: true });
      }
      return "2026-12-26T00:00:00.000Z";
    },
  });
  grantsFilePath = path.join(faultyStore.sharedDir, "grants.json");

  await assert.rejects(
    () => faultyStore.mutateGrantsAtomic({
      seedLocalPersonas: ["alpha", "beta"],
      seedHost: "dsh",
      operations: [{ op: "patch", personaId: "alpha", addHosts: ["antigravity"] }],
      actorId: "dsh",
    }),
  );
  // 移除故障占位目录，确认磁盘没有任何半成品 grants.json
  await rm(grantsFilePath, RM_OPTS);
  assert.deepEqual(await faultyStore.listGrants(), {}, "底层落盘失败后必须保持空表（零半成品）");

  // 正常重试必须一次性把 alpha 与 beta 完整落盘
  const recovered = await faultyStore.mutateGrantsAtomic({
    seedLocalPersonas: ["alpha", "beta"],
    seedHost: "dsh",
    operations: [{ op: "patch", personaId: "alpha", addHosts: ["antigravity"] }],
    actorId: "dsh",
  });
  assert.equal(recovered.wasEmpty, true);
  assert.deepEqual(recovered.seeded, ["alpha", "beta"]);
  assert.deepEqual((await faultyStore.getGrant("alpha")).hosts, ["antigravity", "dsh"]);
  assert.deepEqual((await faultyStore.getGrant("beta")).hosts, ["dsh"]);
});

test("Track B 回归（C-BUG-02/03/05 & revoke 二维约束）：setWorkspaces/clearWorkspaces/onlyIfNonEmptyAndAbsent 与 revoke(host+workspace) 拦截", async (t) => {
  const env = await seedSyntheticSandbox(t);
  const store = createBindingStore({
    libraryId: "lib-track-b",
    bindingRoot: path.join(env.base, "track-b-binding"),
  });

  // C-BUG-05 原语：空表下 onlyIfNonEmptyAndAbsent 不落盘、保持纯本地空表
  const emptyEnsure = await store.mutateGrantsAtomic({
    operations: [{
      op: "set",
      personaId: "gamma",
      granted: true,
      hosts: ["dsh"],
      workspaces: null,
      onlyIfNonEmptyAndAbsent: true,
    }],
    actorId: "dsh-owner",
  });
  assert.equal(emptyEnsure.wasEmpty, true);
  assert.deepEqual(await store.listGrants(), {}, "空表时 onlyIfNonEmptyAndAbsent 不得提前写入 grants.json");

  // 建立非空共享表：alpha 不限工作区（workspaces: null）且双宿主
  await store.setGrant({
    personaId: "alpha",
    granted: true,
    hosts: ["dsh", "antigravity"],
    workspaces: null,
    actorId: "dsh-owner",
  });
  await store.revokeGrant({ personaId: "alpha", workspacePath: env.projB, actorId: "dsh-owner" });

  // 非空表下 onlyIfNonEmptyAndAbsent 自动为缺失新卡建立仅 DSH 授权，且不覆写已有卡
  await store.mutateGrantsAtomic({
    operations: [
      { op: "set", personaId: "gamma", granted: true, hosts: ["dsh"], workspaces: null, onlyIfNonEmptyAndAbsent: true },
      { op: "set", personaId: "alpha", granted: true, hosts: ["dsh"], workspaces: null, onlyIfNonEmptyAndAbsent: true },
    ],
    actorId: "dsh-owner",
  });
  assert.deepEqual((await store.getGrant("gamma")).hosts, ["dsh"]);
  assert.deepEqual((await store.getGrant("alpha")).hosts, ["antigravity", "dsh"], "已有条目不得被 onlyIfNonEmptyAndAbsent 覆盖");

  // C-BUG-02：base.workspaces === null 时 patch setWorkspaces 收窄白名单，绝不吞掉，并移除恢复项的 revokedWorkspaces
  const epochBeforeNarrow = (await store.getGrant("alpha")).epoch;
  const narrowed = await store.patchGrant({
    personaId: "alpha",
    addHosts: ["antigravity"],
    setWorkspaces: [env.projB],
    actorId: "dsh-owner",
  });
  assert.equal(narrowed.granted, true);
  assert.deepEqual(narrowed.hosts, ["antigravity", "dsh"], "setWorkspaces 必须保留原有 dsh 宿主");
  assert.equal(Array.isArray(narrowed.workspaces), true);
  assert.equal(narrowed.workspaces.length, 1);
  assert.deepEqual(narrowed.revokedWorkspaces, [], "恢复进入白名单的目录应从 revokedWorkspaces 移除");
  assert.ok(narrowed.epoch > epochBeforeNarrow, "从 null 收窄为白名单必须推进 epoch");

  // C-BUG-03：clearWorkspaces=true + addHosts:["antigravity"] 清除工作区限制且保留 dsh 宿主
  await store.revokeGrant({ personaId: "alpha", workspacePath: env.projSub, actorId: "dsh-owner" });
  const cleared = await store.mutateGrantsAtomic({
    operations: [{
      op: "patch",
      personaId: "alpha",
      addHosts: ["antigravity"],
      clearWorkspaces: true,
    }],
    actorId: "dsh-owner",
  });
  assert.deepEqual(cleared.personas.alpha.hosts, ["antigravity", "dsh"], "clearWorkspaces 不得误删 dsh 宿主");
  assert.equal(cleared.personas.alpha.workspaces, null);
  assert.deepEqual(cleared.personas.alpha.revokedWorkspaces, []);

  // 已显式关闭 dsh 的卡使用 clearWorkspaces + addHosts:["antigravity"] 时绝不复活 dsh
  await store.revokeGrant({ personaId: "alpha", host: "dsh", actorId: "dsh-owner" });
  await store.patchGrant({ personaId: "alpha", setWorkspaces: [env.projA], actorId: "dsh-owner" });
  const clearedAgOnly = await store.patchGrant({
    personaId: "alpha",
    addHosts: ["antigravity"],
    clearWorkspaces: true,
    actorId: "dsh-owner",
  });
  assert.deepEqual(clearedAgOnly.hosts, ["antigravity"], "已显式禁用 dsh 时不得复活 dsh");
  assert.equal(clearedAgOnly.workspaces, null);

  // 互斥参数校验：clearWorkspaces 与 setWorkspaces 不能同时传入
  await assert.rejects(
    () => store.patchGrant({ personaId: "alpha", setWorkspaces: [env.projA], clearWorkspaces: true, actorId: "dsh-owner" }),
    (err) => err.code === "INVALID_INPUT",
  );

  // revokeGrant 与 mutateGrantsAtomic(op:"revoke") 不支持 host + workspacePath 二维组合，必须 fail-closed 拒绝
  await assert.rejects(
    () => store.revokeGrant({ personaId: "alpha", host: "antigravity", workspacePath: env.projA, actorId: "dsh-owner" }),
    (err) => err.code === "INVALID_INPUT",
  );
  await assert.rejects(
    () => store.mutateGrantsAtomic({
      operations: [{ op: "revoke", personaId: "alpha", host: "antigravity", workspacePath: env.projA }],
      actorId: "dsh-owner",
    }),
    (err) => err.code === "INVALID_INPUT",
  );
});

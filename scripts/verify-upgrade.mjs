// 仓库内的跨版本演练。只使用固定 Git 提交和临时双根，无需访问已安装的宿主或用户记忆。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createShioriPluginController } from "../src/plugin/controller.mjs";
import { fakeBindingsFactory, fakeCtx } from "../test/plugin/onboarding-fixture.mjs";

const root = await mkdtemp(join(tmpdir(), "shiori-upgrade-"));
const repo = fileURLToPath(new URL("../", import.meta.url));
const baseline = "e310121ff6e8708e4bd5250e82ff7a1ad07ea5ca";
const hash = data => createHash("sha256").update(data).digest("hex");
async function fingerprint(dir) {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const pairs = await Promise.all(files.filter(f => f.isFile()).map(async f => {
    const file = join(f.parentPath, f.name);
    return [file.slice(dir.length), hash(await readFile(file))];
  }));
  return Object.fromEntries(pairs);
}

async function legacyController() {
  const archive = join(root, "legacy.tar");
  execFileSync("git", ["archive", "--format=tar", "-o", archive, baseline, "src", "package.json"], { cwd: repo });
  execFileSync("tar", ["-xf", archive, "-C", root]);
  assert.equal(JSON.parse(await readFile(join(root, "package.json"), "utf8")).version, "0.5.3");
  const base = pathToFileURL(join(root, "src")).href + "/";
  // 两版使用同一组已安装的宿主依赖，临时目录不执行安装或包脚本。
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(base) && specifier.startsWith("@deepseek-ai/")) {
        return next(specifier, { ...context, parentURL: import.meta.url });
      }
      return next(specifier, context);
    },
  });
  try {
    const { normalizePluginConfig } = await import(base + "plugin/config.mjs");
    assert.throws(() => normalizePluginConfig({ toolMode: "full" }), { code: "INVALID_INPUT", message: /toolMode/ });
    console.log("PASS 已确认 0.5.3 拒绝 toolMode，降级前需移除该字段");
    return (await import(base + "plugin/controller.mjs")).createShioriPluginController;
  } finally { hook.deregister(); }
}

const trusted = { session: { id: "upgrade-test" }, source: "panel-rpc" };
const work = join(root, "fixture");
const config = { mode: "active", allowActive: true, ownerId: "local", defaultPersona: "amber" };
async function boot(factory, dir, run) {
  const bindings = fakeBindingsFactory();
  const controller = await factory(fakeCtx(), {
    ...JSON.parse(await readFile(join(dir, "config.json"), "utf8")),
    dataRoot: join(dir, "data"), stateRoot: join(dir, "state"),
  }, { bindings });
  try {
    await controller.start();
    const api = controller.management;
    const call = (name, args = {}) => api.executeTool(trusted, { name, args });
    const index = async () => {
      const input = { sections: [{ name: "shiori:core", text: "stale" }], contexts: [], tools: [], variables: {} };
      const result = await bindings.registered.waterfall(input, { agent: { session: trusted.session } }, async () => input);
      const text = result.sections.find(s => s.name === "shiori:core").text;
      assert.equal(text, (await call("memory_read")).content);
      return text;
    };
    assert.equal(bindings.registered.tools.length, 19);
    await run({ api, call, index });
  } finally { await controller.stop(); }
}

async function drill(old) {
  for (const name of ["data", "state"]) await mkdir(join(work, name), { recursive: true });
  await writeFile(join(work, "config.json"), JSON.stringify(config));
  const scope = join(work, "data", "scopes", "amber");
  const keys = ["handoff", "review", "test"];
  const bodies = new Map();
  let original, grouped, expanded;
  await boot(old, work, async ({ call, index }) => {
    await call("topic_create", { topic: "daily", title: "常用规则", summary: "每日使用，保持独立" });
    original = await index();
  });
  const plain = await fingerprint(scope);
  await boot(createShioriPluginController, work, async ({ index }) => assert.equal(await index(), original));
  assert.deepEqual(await fingerprint(scope), plain);
  console.log("PASS 旧版未分组库，升级后装配和专题文件一致");
  await boot(old, work, async ({ call, index }) => {
    await call("group_manage", { action: "create", key: "wb", title: "作台", summary: "", order: 20 });
    for (const topic of keys) {
      await call("topic_create", { topic, title: "工作台 " + topic, summary: "工作流交接、检查和验收规范", group: ["wb"] });
      await call("memory_rewrite", { topic, content: "演练正文 " + topic + "\n".repeat(2) + "验收记录".repeat(400) });
      bodies.set(topic, hash((await call("memory_read", { topic })).content));
    }
    grouped = await index();
  });
  const backup = join(root, "snapshot");
  await cp(work, backup, { recursive: true, errorOnExist: true, force: false });
  const previous = await fingerprint(work);
  assert.deepEqual(await fingerprint(backup), previous);
  const topics = await fingerprint(join(scope, "topics"));
  await boot(createShioriPluginController, work, async ({ api, index, call }) => {
    assert.equal(await index(), grouped);
    const directory = async () => (await api.getMemoryView(trusted, { includeDirectory: true })).directory;
    const legacy = (await directory()).groups.find(g => g.key === "wb");
    assert.equal(legacy.title, "作台");
    assert.equal(legacy.indexMode, undefined);
    assert.deepEqual(await fingerprint(scope), await fingerprint(join(backup, "data", "scopes", "amber")));
    const preview = action => api.previewPlan(trusted, { kind: "group-adjustment", ...action });
    const commit = ({ planId, planDigest }) => api.executePlan(trusted, { planId, planDigest, operationId: randomUUID(), confirmed: true });
    const fold = await preview({ action: "update-group", groupKey: "wb", title: "工作台", summary: "协作验收", indexMode: "folded" });
    assert.equal(await index(), grouped);
    await commit(fold);
    assert.equal(await index(), fold.l1Preview);
    assert.ok(fold.l1Preview.includes("工作台") && fold.l1Preview.includes("daily"));
    assert.equal((await call("memory_read", { topic: "wb" })).members.length, keys.length);
    const plan = await preview({ action: "expand-all" });
    assert.ok(plan.executable && plan.indexBudget.allowed);
    expanded = plan.l1Preview;
    assert.equal(expanded, grouped);
    await commit(plan);
    assert.equal(await index(), expanded);
    assert.deepEqual(await fingerprint(join(scope, "topics")), topics);
    console.log("PASS 保留旧组键，预览、提交和装配一致。展开 / 折叠 / 回退", grouped.length, fold.l1Preview.length, expanded.length);
    await call("topic_create", { topic: "added", title: "新增记录", summary: "升级后新增" });
    await call("memory_rewrite", { topic: "added", content: "回退前应保护的正文" });
    bodies.set("added", hash((await call("memory_read", { topic: "added" })).content));
    expanded = await index();
  });
  const copy = join(root, "downgrade");
  const upgraded = await fingerprint(work);
  await cp(work, copy, { recursive: true });
  assert.deepEqual(await fingerprint(copy), upgraded);
  await boot(old, copy, async ({ call, index }) => {
    assert.equal(await index(), expanded);
    for (const [topic, digest] of bodies) assert.equal(hash((await call("memory_read", { topic })).content), digest);
    assert.equal((await call("memory_read", { topic: "wb" })).members.length, keys.length);
  });
  console.log("PASS 0.5.3 在副本中读回目录、组成员、原文及升级后新增正文");
  const groupFile = join(copy, "data", "scopes", "amber", "groups.json");
  const wb = async () => JSON.parse(await readFile(groupFile, "utf8")).groups.find(g => g.key === "wb");
  assert.equal((await wb()).indexMode, "expanded");
  await boot(old, copy, async ({ call }) => {
    await call("group_manage", { action: "update", key: "wb", title: "旧版修改" });
  });
  assert.equal((await wb()).indexMode, undefined);
  console.log("PASS 已确认 0.5.3 重写分组会丢弃新版目录模式，原库保持独立");
  const restored = join(root, "restored");
  await cp(backup, restored, { recursive: true });
  assert.deepEqual(await fingerprint(restored), previous);
  await boot(old, restored, async ({ index }) => assert.equal(await index(), grouped));
  assert.deepEqual(await fingerprint(work), upgraded);
  console.log("PASS 配置、数据和状态快照逐文件哈希一致，恢复副本独立启动，升级后的库完整保留");
}

try { await drill(await legacyController()); }
finally { await rm(root, { recursive: true, force: true, maxRetries: 4 }); }

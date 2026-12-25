// Shiori 0.7-01 常规夹具测试（task-bc2f32d87d24d835-s1）。
//
// 本文件进入常规 npm test：只断言隔离、正常读写对照、可重建/快照恢复与清理。
// 0.6 的旧缺陷（旧全文覆盖 / 子代理直读人设）只在显式运行的
// shiori07-legacy-probe.mjs 中锁定，绝不作为本文件的成功条件。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import {
  assertSafeSyntheticParent,
  CORE_BASE,
  createFixture,
  destroyFixture,
  EXPECTED_0_7,
  FIXED_NOW,
  GROUP_KEY,
  GROUP,
  PERSONAS,
  SESSION_IDS,
  SESSIONS,
  SPARK_IDS,
  SPARKS,
  SPEC,
  STANDARD_TOOL_NAMES,
  TOPIC_KEYS,
  TOPICS,
} from "./shiori07-fixture.mjs";

// 同 subagent-gate.test.mjs 口径：测试进程注入临时 DSH_HOME，避免缺省根误触真实 ~/.dsh。
const DSH_HOME_TMP = await mkdtemp(path.join(tmpdir(), "shiori07-dsh-home-"));
process.env.DSH_HOME = DSH_HOME_TMP;
test.after(() => rm(DSH_HOME_TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const HEX64 = /^[0-9a-f]{64}$/;
// memory_read/memory_write 的 revision 是服务端不透明句柄（shiori-r1.<payload>.<sig>）；
// 人设读回的 revision 是内容摘要 hex。测试只断言非空、形状稳定，不解析/构造句柄。
const OPAQUE_REVISION = /^shiori-r1\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/;
const LIB_ID = /^shiori07-synthetic-v1-[0-9a-f]{64}$/;


async function withFixture(t, options) {
  const fixture = await createFixture(options);
  t.after(() => destroyFixture(fixture));
  return fixture;
}

function isSameOrInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function assertWriteReceipt(receipt, { operationId, kind, key }) {
  assert.ok(receipt !== null && typeof receipt === "object", "receipt must be an object");
  assert.equal(receipt.operationId, operationId);
  assert.equal(receipt.scope, "jia");
  assert.equal(receipt.projection, "written-pending-projection");
  assert.ok(Number.isInteger(receipt.generation) && receipt.generation > 0, "generation must be a positive integer");
  assert.match(receipt.revision, HEX64);
  assert.ok(Array.isArray(receipt.changes) && receipt.changes.length === 1);
  const change = receipt.changes[0];
  assert.equal(change.kind, kind);
  assert.equal(change.scope, "jia");
  if (key !== undefined) assert.equal(change.key, key);
  assert.match(change.beforeRevision, HEX64);
  assert.match(change.afterRevision, HEX64);
  assert.notEqual(change.beforeRevision, change.afterRevision);
  assert.equal(receipt.revision, change.afterRevision);
}

function stripRevisions(value) {
  if (Array.isArray(value)) return value.map(stripRevisions);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === "revision") continue;
      out[key] = stripRevisions(child);
    }
    return out;
  }
  return value;
}

// 跨独立临时根比较业务摘要：绝对根路径与根内不透明句柄不属于可重建逻辑库。
function summaryLogical(summary) {
  const { dataRoot, stateRoot, ...statusRest } = summary.status;
  return stripRevisions({ ...summary, status: statusRest });
}

function assertSummaryRoots(summary, fixture) {
  assert.equal(summary.status.dataRoot, fixture.dataRoot);
  assert.equal(summary.status.stateRoot, fixture.stateRoot);
  assert.deepEqual(summary.status.rootsSource, { dataRoot: "explicit", stateRoot: "explicit" });
}

test("隔离合成库：固定输入、甲乙卡/Core/专题/分组/两类闪回卡、两主会话与子代理齐全，全部落在临时 base 内", async (t) => {
  // 夹具规格里“既有 0.7 期望”必须与常规成功条件分离，避免把旧缺陷当成期望行为。
  assert.ok(SPEC.expected_0_7 && Object.keys(SPEC.expected_0_7).length >= 3);
  assert.equal(EXPECTED_0_7.staleMemoryRewrite.includes("memory_rewrite"), true);
  assert.equal(SPEC.clock, FIXED_NOW);
  assert.equal(SPEC.mainSessions.length, 2);
  assert.deepEqual(SPEC.mainSessions, [SESSION_IDS.mainA, SESSION_IDS.mainB]);
  assert.equal(SESSIONS.subagent.header.origin, "subagent");
  assert.equal(SESSIONS.subagent.header.delegationDepth, 1);

  const fixture = await withFixture(t);

  // 夹具向真实工具 execute 注入的 exec 形状：两主会话为顶层，子代理带 origin + delegationDepth=1。
  const execA = fixture.execFor("mainA");
  const execB = fixture.execFor("mainB");
  const execSub = fixture.execFor("subagent");
  assert.equal(execA.agent.session.id, SESSION_IDS.mainA);
  assert.equal(execB.agent.session.id, SESSION_IDS.mainB);
  assert.notEqual(execA.agent.session.id, execB.agent.session.id);
  assert.equal(execA.agent.session.header, undefined, "main session A is top-level");
  assert.equal(execB.agent.session.header, undefined, "main session B is top-level");
  assert.equal(execSub.agent.session.id, SESSION_IDS.subagent);
  assert.deepEqual(execSub.agent.session.header, { origin: "subagent", delegationDepth: 1, parentSession: SESSION_IDS.mainA });

  const baseReal = await realpath(fixture.base);
  const dataReal = await realpath(fixture.dataRoot);
  const stateReal = await realpath(fixture.stateRoot);
  const tmpReal = await realpath(tmpdir());
  assert.equal(path.isAbsolute(fixture.base), true);
  assert.equal(path.basename(fixture.base).startsWith("shiori07-synthetic-"), true);
  assert.equal(fixture.dataRoot, path.join(fixture.base, "data"));
  assert.equal(fixture.stateRoot, path.join(fixture.base, "state"));
  assert.equal(isSameOrInside(tmpReal, baseReal), true, "fixture base must stay inside the system temp root");
  assert.equal(isSameOrInside(tmpReal, dataReal), true);
  assert.equal(isSameOrInside(tmpReal, stateReal), true);
  assert.equal(isSameOrInside(dataReal, stateReal), false, "dataRoot/stateRoot must be disjoint");
  assert.equal(isSameOrInside(stateReal, dataReal), false, "dataRoot/stateRoot must be disjoint");

  const summary = await fixture.summary();
  assert.match(summary.libraryId, LIB_ID);
  assert.equal(summary.status.mode, "active");
  assert.equal(summary.status.scope, "jia");
  assert.equal(summary.status.started, true);
  assert.deepEqual(summary.status.personas, ["jia", "yi"]);
  assert.deepEqual(summary.status.rootsSource, { dataRoot: "explicit", stateRoot: "explicit" });
  assertSummaryRoots(summary, fixture);
  assert.deepEqual(summary.registeredTools, [...STANDARD_TOOL_NAMES].sort());
  assert.deepEqual(fixture.tools().map((tool) => tool.name).sort(), [...STANDARD_TOOL_NAMES].sort());
  assert.equal(fixture.tools().length, 12);

  // 甲卡是两主会话的默认映射；乙卡真实落盘并可被面板状态列举，不伪造第三条主会话。
  assert.equal(summary.soul.exists, true);
  assert.equal(summary.soul.persona, "jia");
  assert.equal(summary.soul.content, PERSONAS.jia.content);
  assert.match(summary.soul.revision, HEX64);
  const soulB = await fixture.call("mainB", "soul_read", {});
  assert.deepEqual(soulB, await fixture.call("mainA", "soul_read", {}));
  const yiOnDisk = await readFile(path.join(fixture.dataRoot, "persona", "yi.md"), "utf8");
  assert.equal(yiOnDisk, PERSONAS.yi.content);
  assert.ok(yiOnDisk.includes("SHIORI07-PERSONA-YI-BASE"));

  // Core 磁盘正文 vs memory_read 的派生索引分离。
  const coreDisk = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
  assert.equal(coreDisk, CORE_BASE);
  assert.ok(coreDisk.includes("SHIORI07-CORE-BASE"));
  assert.equal(coreDisk.includes("公开场景专题 P"), false, "derived index must not be written into core body");
  assert.equal(summary.core.source, "jia");
  assert.ok(summary.core.content.includes("SHIORI07-CORE-BASE"));
  assert.ok(summary.core.content.includes("## 主题记忆索引 / Topic memory index"), "memory_read core view must include derived topic index");
  assert.ok(summary.core.content.includes(`${TOPIC_KEYS.publicP} [jia] — ${TOPICS.publicP.summary}`));
  assert.ok(summary.core.content.includes(`${TOPIC_KEYS.restrictedX} [jia] — ${TOPICS.restrictedX.summary}`));

  // 公开专题 P 与受限标签专题 X 都真实存在；X 只是场景标签，不宣称 0.6 已实施隔离。
  const p = summary.topics[TOPIC_KEYS.publicP];
  const x = summary.topics[TOPIC_KEYS.restrictedX];
  assert.equal(p.exists, true);
  assert.equal(p.source, "jia");
  assert.equal(p.content, TOPICS.publicP.body);
  assert.deepEqual(p.group, [GROUP_KEY]);
  assert.equal(x.exists, true);
  assert.equal(x.source, "jia");
  assert.equal(x.content, TOPICS.restrictedX.body);
  assert.deepEqual(x.group, [GROUP_KEY]);
  assert.ok(x.content.includes("SHIORI07-RESTRICTED-X-BASE"));
  assert.ok(x.content.includes("visibility=restricted-to:jia"));
  assert.ok(x.content.includes("0.6 仅场景标签，未实施权限保护"));
  assert.equal(TOPICS.restrictedX.scenarioTag, "restricted-to:jia");
  assert.equal(TOPICS.restrictedX.authorizationEnforced, false);
  assert.match(x.revision, OPAQUE_REVISION);

  // 固定时钟：topic updated/createdOn 与 spark createdAt 都是 FIXED_NOW；没有随机 card id。
  assert.deepEqual(summary.topicList.map((row) => row.key), [TOPIC_KEYS.publicP, TOPIC_KEYS.restrictedX]);
  for (const row of summary.topicList) {
    assert.equal(row.updated, FIXED_NOW);
    assert.equal(row.scopeId, "jia");
    assert.deepEqual(row.group, [GROUP_KEY]);
  }
  const pDisk = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "topics", "public-p.md"), "utf8");
  const xDisk = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "topics", "restricted-x.md"), "utf8");
  assert.ok(pDisk.includes(`updated: "${FIXED_NOW}"`));
  assert.ok(pDisk.includes(`createdOn: "${FIXED_NOW}"`));
  assert.ok(xDisk.includes(`updated: "${FIXED_NOW}"`));
  assert.ok(xDisk.includes('createdIn: "shiori07-main-a"'));
  assert.ok(pDisk.endsWith(`---\n${TOPICS.publicP.body}`));

  const scenarioGroup = summary.groups.find((grow) => grow.key === GROUP_KEY);
  assert.ok(scenarioGroup, "scenario group must be listed (default general group may coexist)");
  assert.equal(scenarioGroup.topics, 2);
  assert.equal(scenarioGroup.title, GROUP.title);
  assert.equal(summary.groups.some((grow) => grow.key === "general"), true, "service default general group coexists; fixture adds exactly one scenario group");

  // 关键词卡 + 语义场景卡（嵌入未启用，仅固定内容占位，不声称语义命中）。
  assert.equal(summary.sparks.keyword.id, SPARK_IDS.keyword);
  assert.equal(summary.sparks.keyword.title, SPARKS.keyword.title);
  assert.deepEqual(summary.sparks.keyword.triggers, [...SPARKS.keyword.triggers]);
  assert.equal(summary.sparks.keyword.content, SPARKS.keyword.content);
  assert.equal(summary.sparks.keyword.vitality, "evergreen");
  assert.equal(summary.sparks.semantic.id, SPARK_IDS.semantic);
  assert.deepEqual(summary.sparks.semantic.triggers, []);
  assert.deepEqual(summary.sparks.semantic.entities, [...SPARKS.semantic.entities]);
  assert.equal(summary.sparks.semantic.content, SPARKS.semantic.content);
  const sparkDisk = await readFile(path.join(fixture.dataRoot, "sparks", "scopes", "jia", "sparks.json"), "utf8");
  const sparkDb = JSON.parse(sparkDisk);
  assert.equal(sparkDb.cards[SPARK_IDS.keyword].createdAt, FIXED_NOW);
  assert.equal(sparkDb.cards[SPARK_IDS.semantic].createdAt, FIXED_NOW);
  assert.equal(sparkDb.cards[SPARK_IDS.semantic].updatedAt, FIXED_NOW);
  assert.deepEqual(Object.keys(sparkDb.cards).sort(), [SPARK_IDS.semantic, SPARK_IDS.keyword].sort());

  // 快照仅含 7 个业务文件；不把 journal/state/座位等运行态混入库标识。
  const snap = await fixture.snapshot();
  assert.equal(snap.libraryId, summary.libraryId);
  assert.deepEqual(Object.keys(snap.files), [
    "persona/jia.md",
    "persona/yi.md",
    "scopes/jia/core.md",
    "scopes/jia/groups.json",
    "scopes/jia/topics/public-p.md",
    "scopes/jia/topics/restricted-x.md",
    "sparks/scopes/jia/sparks.json",
  ]);
});

test("隔离边界拒绝真实用户库与其路径别名，父目录只允许临时根内", async (t) => {
  const host = await mkdtemp(path.join(tmpdir(), "shiori07-guard-"));
  t.after(() => rm(host, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const fakeHome = path.join(host, "fake-home");
  const fakeDsh = path.join(fakeHome, ".dsh");
  const fakeLibrary = path.join(fakeDsh, "shiori-data");
  await mkdir(fakeLibrary, { recursive: true });
  const goodParent = path.join(host, "good-parent");
  await mkdir(goodParent, { recursive: true });

  // 合法：临时根内的非真实库目录。
  const allowed = await assertSafeSyntheticParent(goodParent, { tempRoot: host, home: fakeHome, env: {} });
  assert.equal(allowed.parentDir, goodParent);
  assert.equal(allowed.realParentDir, await realpath(goodParent));

  // 拒绝 1：真实用户库本体（即使位于 temp 之下，只要在 home/.dsh 下就拒绝）。
  await assert.rejects(
    () => assertSafeSyntheticParent(fakeDsh, { tempRoot: host, home: fakeHome, env: {} }),
    (error) => error.code === "UNSAFE_SYNTHETIC_ROOT" && /real user library/.test(error.message),
  );
  await assert.rejects(
    () => assertSafeSyntheticParent(fakeLibrary, { tempRoot: host, home: fakeHome, env: {} }),
    (error) => error.code === "UNSAFE_SYNTHETIC_ROOT" && /real user library/.test(error.message),
  );

  // 拒绝 2：DSH_HOME 显式指向的根（另一个真实库别名）。
  const customDshHome = path.join(host, "custom-dsh-home");
  await mkdir(path.join(customDshHome, "shiori-data"), { recursive: true });
  await assert.rejects(
    () => assertSafeSyntheticParent(path.join(customDshHome, "shiori-data"), { tempRoot: host, home: fakeHome, env: { DSH_HOME: customDshHome } }),
    (error) => error.code === "UNSAFE_SYNTHETIC_ROOT" && /real user library/.test(error.message),
  );

  // 拒绝 3：temp 内的目录别名（junction/symlink）指向真实库——解析真实路径后再拒绝。
  const alias = path.join(host, "alias-to-real-dsh");
  let aliasMade = false;
  try {
    await symlink(fakeDsh, alias, process.platform === "win32" ? "junction" : "dir");
    aliasMade = true;
  } catch (error) {
    if (process.platform !== "win32") throw error;
    t.diagnostic(`junction unavailable in this environment: ${error.code ?? error.message}`);
  }
  if (aliasMade) {
    await assert.rejects(
      () => assertSafeSyntheticParent(alias, { tempRoot: host, home: fakeHome, env: {} }),
      (error) => error.code === "UNSAFE_SYNTHETIC_ROOT" && /real user library/.test(error.message),
    );
  }

  // 拒绝 4：temp 之外（含尚未创建的未来目录），不能通过 .. / 绝对路径逃逸。
  const outside = path.join(tmpdir(), "shiori07-outside-temp-not-created");
  assert.equal(isSameOrInside(host, path.resolve(outside)), false);
  await assert.rejects(
    () => assertSafeSyntheticParent(outside, { tempRoot: host, home: fakeHome, env: {} }),
    (error) => error.code === "UNSAFE_SYNTHETIC_ROOT" && /outside temporary root/.test(error.message),
  );
  await assert.rejects(
    () => assertSafeSyntheticParent(path.join(host, "nested", "..", "..", path.basename(host), "escape"), { tempRoot: path.join(host, "only-temp"), home: fakeHome, env: {} }),
    (error) => error.code === "UNSAFE_SYNTHETIC_ROOT",
  );

  // 对真实本机路径：createFixture 直接拒绝 ~/.dsh 与指向它的 junction，不创建任何 fixture 目录。
  const realDsh = path.join(homedir(), ".dsh");
  await assert.rejects(
    () => createFixture({ parentDir: path.join(realDsh, "shiori-data") }),
    (error) => error.code === "UNSAFE_SYNTHETIC_ROOT",
  );
  const realAliasParent = await mkdtemp(path.join(tmpdir(), "shiori07-real-alias-"));
  t.after(() => rm(realAliasParent, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const realAlias = path.join(realAliasParent, "looks-temp-points-real");
  let realAliasMade = false;
  try {
    await symlink(realDsh, realAlias, process.platform === "win32" ? "junction" : "dir");
    realAliasMade = true;
  } catch (error) {
    if (process.platform !== "win32") throw error;
    t.diagnostic(`real ~/.dsh junction check unavailable: ${error.code ?? error.message}`);
  }
  if (realAliasMade) {
    await assert.rejects(
      () => createFixture({ parentDir: realAlias }),
      (error) => error.code === "UNSAFE_SYNTHETIC_ROOT" && /real user library/.test(error.message),
    );
  }
});

test("正常对照：新读立即可见；服务端追加合并保留双方标记，回执与磁盘一致", async (t) => {
  const fixture = await withFixture(t);
  const seedSnap = await fixture.snapshot();

  // L3 专题：B 追加 → A 重新读可见 → A 再追加合并（对照旧全文覆盖）。
  const aRead = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assert.equal(aRead.exists, true);
  assert.equal(aRead.source, "jia");
  assert.equal(aRead.content, TOPICS.restrictedX.body);
  assert.equal(aRead.content.includes("SHIORI07-NORMAL-B-TOPIC"), false);
  assert.match(aRead.revision, OPAQUE_REVISION);

  const bMarker = "SHIORI07-NORMAL-B-TOPIC";
  await fixture.call("mainB", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  const bReceipt = await fixture.call("mainB", "memory_append", {
    topic: TOPIC_KEYS.restrictedX,
    section: "B 正常追加",
    content: bMarker,
    operationId: "normal-b-topic-append",
  });
  assertWriteReceipt(bReceipt, { operationId: "normal-b-topic-append", kind: "topic", key: TOPIC_KEYS.restrictedX });
  assert.notEqual(bReceipt.changes[0].beforeRevision, bReceipt.changes[0].afterRevision);

  const afterB = await fixture.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assert.match(afterB.revision, OPAQUE_REVISION);
  assert.notEqual(afterB.revision, aRead.revision, "memory_read 的不透明句柄必须随正文写入更新");
  assert.ok(afterB.content.includes("SHIORI07-RESTRICTED-X-BASE"));
  assert.ok(afterB.content.includes(bMarker));

  const aMarker = "SHIORI07-NORMAL-A-TOPIC";
  const aReceipt = await fixture.call("mainA", "memory_append", {
    topic: TOPIC_KEYS.restrictedX,
    section: "A 正常追加",
    content: aMarker,
    operationId: "normal-a-topic-append",
  });
  assertWriteReceipt(aReceipt, { operationId: "normal-a-topic-append", kind: "topic", key: TOPIC_KEYS.restrictedX });
  assert.notEqual(aReceipt.changes[0].beforeRevision, bReceipt.changes[0].beforeRevision);
  assert.notEqual(aReceipt.revision, bReceipt.revision);

  const afterA = await fixture.call("mainB", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assert.match(afterA.revision, OPAQUE_REVISION);
  assert.notEqual(afterA.revision, afterB.revision);
  assert.ok(afterA.content.includes("SHIORI07-RESTRICTED-X-BASE"));
  assert.ok(afterA.content.includes(bMarker));
  assert.ok(afterA.content.includes(aMarker));
  const topicDisk = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "topics", "restricted-x.md"), "utf8");
  assert.ok(topicDisk.endsWith(afterA.content));
  assert.ok(topicDisk.includes(bMarker) && topicDisk.includes(aMarker));

  // L0 人设：B 改 → A 重新读可见 → A 基于新版本改（对照旧正文覆盖）。
  const soulA = await fixture.call("mainA", "soul_read", {});
  assert.equal(soulA.persona, "jia");
  assert.equal(soulA.content, PERSONAS.jia.content);
  const soulBMarker = "SHIORI07-NORMAL-B-SOUL";
  const soulBContent = `${soulA.content}${soulBMarker}\n`;
  await fixture.call("mainB", "soul_read", {});
  const soulBReceipt = await fixture.call("mainB", "soul_update", {
    content: soulBContent,
    operationId: "normal-b-soul-update",
  });
  assertWriteReceipt(soulBReceipt, { operationId: "normal-b-soul-update", kind: "persona" });
  assert.equal(soulBReceipt.changes[0].beforeRevision, soulA.revision);

  const soulFresh = await fixture.call("mainA", "soul_read", {});
  assert.equal(soulFresh.revision, soulBReceipt.revision);
  assert.equal(soulFresh.content, soulBContent);
  assert.ok(soulFresh.content.includes(soulBMarker));
  const soulAMarker = "SHIORI07-NORMAL-A-SOUL";
  const soulAFinal = `${soulFresh.content}${soulAMarker}\n`;
  const soulAReceipt = await fixture.call("mainA", "soul_update", {
    content: soulAFinal,
    operationId: "normal-a-soul-update",
  });
  assertWriteReceipt(soulAReceipt, { operationId: "normal-a-soul-update", kind: "persona" });
  assert.equal(soulAReceipt.changes[0].beforeRevision, soulFresh.revision);
  const soulFinal = await fixture.call("mainB", "soul_read", {});
  assert.equal(soulFinal.revision, soulAReceipt.revision);
  assert.equal(soulFinal.content, soulAFinal);
  assert.ok(soulFinal.content.includes(soulBMarker) && soulFinal.content.includes(soulAMarker));
  const personaDisk = await readFile(path.join(fixture.dataRoot, "persona", "jia.md"), "utf8");
  assert.equal(personaDisk, soulAFinal);

  // L1 Core：追加走磁盘正文，不把 memory_read 的派生索引写回磁盘。
  const coreBefore = await fixture.call("mainA", "memory_read", {});
  const coreMarker = "SHIORI07-NORMAL-CORE";
  await fixture.call("mainB", "memory_read", {});
  const coreReceipt = await fixture.call("mainB", "memory_append", {
    section: "正常对照追加",
    content: coreMarker,
    operationId: "normal-core-append",
  });
  assertWriteReceipt(coreReceipt, { operationId: "normal-core-append", kind: "core" });
  const coreAfter = await fixture.call("mainA", "memory_read", {});
  assert.match(coreAfter.revision, OPAQUE_REVISION);
  assert.match(coreBefore.revision, OPAQUE_REVISION);
  assert.notEqual(coreAfter.revision, coreBefore.revision);
  assert.ok(coreAfter.content.includes("SHIORI07-CORE-BASE"));
  assert.ok(coreAfter.content.includes(coreMarker));
  const coreDisk = await readFile(path.join(fixture.dataRoot, "scopes", "jia", "core.md"), "utf8");
  assert.ok(coreDisk.startsWith("# 合成 Core"));
  assert.ok(coreDisk.includes(coreMarker));
  assert.equal(coreDisk.includes("公开场景专题 P"), false, "core disk must remain body-only after append");
  assert.equal(coreReceipt.revision.includes("shiori-r1"), false, "写回执是内容摘要 hex，不是读取句柄");

  const endSnap = await fixture.snapshot();
  assert.notEqual(endSnap.libraryId, seedSnap.libraryId);
  assert.notEqual(endSnap.libraryId, undefined);
});

test("可重建与恢复：两次独立创建逐字节一致；快照备份原地恢复；独立目录恢复并隔离后续写入", async (t) => {
  const f1 = await withFixture(t);
  const f2 = await withFixture(t);

  // 1) 可重建：两个独立 base/双根从固定种子出发，逻辑库逐字节相同（含固定时钟与固定 card id）。
  const s1 = await f1.snapshot();
  const s2 = await f2.snapshot();
  assert.notEqual(f1.base, f2.base);
  assert.notEqual(f1.dataRoot, f2.dataRoot);
  assert.notEqual(f1.stateRoot, f2.stateRoot);
  assert.match(s1.libraryId, LIB_ID);
  assert.equal(s1.libraryId, s2.libraryId);
  assert.deepEqual(s1.files, s2.files);
  const summary1 = await f1.summary();
  const summary2 = await f2.summary();
  assert.equal(summary1.libraryId, s1.libraryId);
  assert.equal(summary2.libraryId, s2.libraryId);
  const comparable1 = summaryLogical(summary1);
  const comparable2 = summaryLogical(summary2);
  assert.deepEqual(comparable1, comparable2);
  assert.equal(comparable1.status.dataRoot, undefined);
  assert.equal(comparable1.status.stateRoot, undefined);

  // 2) 备份 → 正常写入 → 恢复：原地恢复后与快照逐字节一致、业务读取回到基准、库标识还原。
  const backup = await f1.backup("seed");
  assert.equal(backup.label, "seed");
  assert.equal(backup.libraryId, s1.libraryId);
  const marker = "SHIORI07-RESTORE-BEFORE-MUTATION";
  const writeReceipt = await f1.call("mainA", "memory_append", {
    topic: TOPIC_KEYS.restrictedX,
    section: "恢复前写入",
    content: marker,
    operationId: "restore-before-mutation",
  });
  assertWriteReceipt(writeReceipt, { operationId: "restore-before-mutation", kind: "topic", key: TOPIC_KEYS.restrictedX });
  const sMutated = await f1.snapshot();
  assert.notEqual(sMutated.libraryId, s1.libraryId);
  assert.ok((await f1.summary()).topics[TOPIC_KEYS.restrictedX].content.includes(marker));

  const restoredSnap = await f1.restore("seed");
  assert.equal(restoredSnap.libraryId, s1.libraryId);
  assert.deepEqual(restoredSnap.files, s1.files);
  const restoredSummary = await f1.summary();
  assert.equal(restoredSummary.libraryId, s1.libraryId);
  assert.deepEqual(summaryLogical(restoredSummary), comparable1);
  assert.equal(restoredSummary.topics[TOPIC_KEYS.restrictedX].content, TOPICS.restrictedX.body);
  assert.equal(restoredSummary.topics[TOPIC_KEYS.restrictedX].content.includes(marker), false);

  // 3) stop → start 同双根重开：加载、摘要、库标识保持。
  await f1.stopController();
  assert.equal(f1.stopped, true);
  await f1.startController();
  assert.equal(f1.stopped, false);
  const reopenedSnap = await f1.snapshot();
  assert.equal(reopenedSnap.libraryId, s1.libraryId);
  assert.deepEqual(reopenedSnap.files, s1.files);
  const reopenedSummary = await f1.summary();
  assert.equal(reopenedSummary.libraryId, s1.libraryId);
  assert.deepEqual(summaryLogical(reopenedSummary), comparable1);
  assert.equal(reopenedSnap.libraryId === sMutated.libraryId, false);

  // 4) 从带外部标记的快照恢复到独立目录：加载/摘要/库标识一致；unique base 与双根。
  const forkMarker = "SHIORI07-FORK-SNAPSHOT-MARKER";
  await f2.call("mainB", "memory_read", { topic: TOPIC_KEYS.publicP });
  const forkReceipt = await f2.call("mainB", "memory_append", {
    topic: TOPIC_KEYS.publicP,
    section: "fork 前写入",
    content: forkMarker,
    operationId: "fork-source-append",
  });
  assertWriteReceipt(forkReceipt, { operationId: "fork-source-append", kind: "topic", key: TOPIC_KEYS.publicP });
  const f2Snap = await f2.snapshot();
  assert.notEqual(f2Snap.libraryId, s2.libraryId);
  const f2SummaryBefore = await f2.summary();
  assert.ok(f2SummaryBefore.topics[TOPIC_KEYS.publicP].content.includes(forkMarker));

  const fork = await f2.forkRestored();
  t.after(() => destroyFixture(fork));
  assert.notEqual(fork.base, f2.base);
  assert.notEqual(fork.dataRoot, f2.dataRoot);
  assert.notEqual(fork.stateRoot, f2.stateRoot);
  assert.equal(fork.dataRoot, path.join(fork.base, "data"));
  assert.equal(fork.stateRoot, path.join(fork.base, "state"));
  assert.equal(fork.restoredFrom.libraryId, f2Snap.libraryId);
  assert.equal(isSameOrInside(await realpath(tmpdir()), await realpath(fork.base)), true);

  const forkSnap = await fork.snapshot();
  assert.equal(forkSnap.libraryId, f2Snap.libraryId);
  assert.deepEqual(forkSnap.files, f2Snap.files);
  const forkSummary = await fork.summary();
  assert.equal(forkSummary.libraryId, f2Snap.libraryId);
  assert.deepEqual(summaryLogical(forkSummary), summaryLogical(f2SummaryBefore));
  assert.equal(forkSummary.status.dataRoot, fork.dataRoot);
  assert.equal(forkSummary.status.stateRoot, fork.stateRoot);
  assert.equal(forkSummary.status.scope, "jia");
  assert.deepEqual(forkSummary.status.personas, ["jia", "yi"]);
  assert.ok(forkSummary.topics[TOPIC_KEYS.publicP].content.includes(forkMarker));
  assert.ok(forkSummary.core.content.includes("SHIORI07-CORE-BASE"));
  assert.equal(forkSummary.sparks.keyword.id, SPARK_IDS.keyword);

  // 5) 在恢复出的独立目录继续写：只改变 fork，不污染源 f2；删除 fork 不影响源。
  const forkOnlyMarker = "SHIORI07-RESTORED-ONLY";
  const forkWrite = await fork.call("mainA", "memory_append", {
    topic: TOPIC_KEYS.restrictedX,
    section: "恢复目录继续写",
    content: forkOnlyMarker,
    operationId: "fork-restored-append",
  });
  assertWriteReceipt(forkWrite, { operationId: "fork-restored-append", kind: "topic", key: TOPIC_KEYS.restrictedX });
  const forkSnapAfter = await fork.snapshot();
  assert.notEqual(forkSnapAfter.libraryId, f2Snap.libraryId);
  assert.ok((await fork.summary()).topics[TOPIC_KEYS.restrictedX].content.includes(forkOnlyMarker));
  assert.deepEqual(await f2.snapshot(), f2Snap, "writes in restored independent directory must not touch source fixture");
  assert.equal((await f2.call("mainA", "memory_read", { topic: TOPIC_KEYS.restrictedX })).content.includes(forkOnlyMarker), false);

  const forkBase = fork.base;
  await fork.destroy();
  assert.equal(fork.destroyed, true);
  assert.equal(await fork.existsOnDisk(), false);
  await assert.rejects(() => stat(forkBase), (error) => error.code === "ENOENT");
  await assert.rejects(() => fork.call("mainA", "soul_read", {}), /fixture destroyed/);

  // 源夹具仍完整可读，且其自身内容没被 fork 的销毁影响。
  const f2SnapFinal = await f2.snapshot();
  assert.deepEqual(f2SnapFinal, f2Snap);
  const f2X = await f2.call("mainB", "memory_read", { topic: TOPIC_KEYS.restrictedX });
  assert.equal(f2X.content, TOPICS.restrictedX.body);
  assert.equal(f2X.revision, f2SummaryBefore.topics[TOPIC_KEYS.restrictedX].revision);
});

test("清理与销毁后重建：destroy 停 controller、释放工具注册并删除临时 base，重复 destroy 幂等，重新 create 回到同一基线", async (t) => {
  const fixture = await createFixture();
  const base = fixture.base;
  const baseReal = await realpath(base);
  assert.equal(fixture.destroyed, false);
  assert.equal((await fixture.summary()).status.started, true);
  assert.equal(fixture.tools().length, 12);
  await stat(base);
  const baseline = await fixture.snapshot();

  let stopSettled = false;
  const stopPromise = fixture.destroy().then(() => { stopSettled = true; });
  await stopPromise;
  assert.equal(stopSettled, true);
  assert.equal(fixture.destroyed, true);
  assert.equal(fixture.stopped, true);
  assert.deepEqual(fixture.tools(), [], "destroy must dispose registered tools");
  assert.equal(await fixture.existsOnDisk(), false);
  await assert.rejects(() => stat(base), (error) => error.code === "ENOENT");
  await assert.rejects(() => stat(baseReal), (error) => error.code === "ENOENT");
  await assert.rejects(() => fixture.call("mainA", "soul_read", {}), /fixture destroyed/);
  await assert.rejects(() => fixture.snapshot(), /fixture destroyed/);

  // 幂等：第二次 destroy 不再抛。
  await fixture.destroy();
  await fixture.destroy();
  assert.equal(await fixture.existsOnDisk(), false);

  // 销毁后重建：从同一固定规格重新 createFixture（新独立临时 base），逻辑库逐字节等于销毁前基线。
  const rebuilt = await createFixture();
  t.after(() => destroyFixture(rebuilt));
  assert.notEqual(rebuilt.base, base);
  assert.equal(rebuilt.destroyed, false);
  assert.equal(await rebuilt.existsOnDisk(), true);
  const rebuiltSnap = await rebuilt.snapshot();
  assert.equal(rebuiltSnap.libraryId, baseline.libraryId);
  assert.deepEqual(rebuiltSnap.files, baseline.files);
  const rebuiltSummary = await rebuilt.summary();
  assert.equal(rebuiltSummary.libraryId, baseline.libraryId);
  assert.equal(rebuiltSummary.status.scope, "jia");
  assert.deepEqual(rebuiltSummary.status.personas, ["jia", "yi"]);
  assert.equal(rebuiltSummary.soul.content, PERSONAS.jia.content);
  assert.equal(rebuiltSummary.topics[TOPIC_KEYS.restrictedX].content, TOPICS.restrictedX.body);
  assert.equal(rebuiltSummary.sparks.keyword.id, SPARK_IDS.keyword);

  // 测试注入的临时 DSH_HOME 仍是测试自己的目录（未被删除/替换；真实 ~/.dsh 不参与）。
  assert.equal(process.env.DSH_HOME, DSH_HOME_TMP);
  assert.equal((await stat(DSH_HOME_TMP)).isDirectory(), true);
});
// Shiori F1b · 语义向量索引（store）测试。
//
// 覆盖（F1b 任务书 h 条）：
// - 增量 upsert 与读取（revision 更新后 get 反映新值）；
// - 原子落盘与重新打开的一致性（含 vector 数值保真）；
// - 损坏容错：垃圾字节 / 版本未知 / entries 缺失 / model 更换 / 单条向量维度
//   不符——一律当空（或丢弃单条），绝不抛构造失败，面板与召回不被打挂；
// - 剔除：remove / retainOnly / clear；
// - 边界：scopeId 路径注入拒绝；向量只落 stateRoot（dataRoot 全程零写入）。

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSemanticVectorStore } from "../../src/semantic/store.mjs";

test("openSemanticVectorStore: 参数校验（scopeId 路径注入拒绝）", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-f1b-store-"));
  try {
    await assert.rejects(
      () => openSemanticVectorStore({ stateRoot: root, scopeId: "../evil", model: "m/x", dims: 4 }),
      (e) => e.code === "INVALID_INPUT",
    );
    await assert.rejects(
      () => openSemanticVectorStore({ stateRoot: root, scopeId: "a\\b", model: "m/x", dims: 4 }),
      (e) => e.code === "INVALID_INPUT",
    );
    await assert.rejects(
      () => openSemanticVectorStore({ stateRoot: "", scopeId: "s", model: "m/x", dims: 4 }),
      (e) => e.code === "INVALID_INPUT",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("打开空索引零 IO；upsert→save→reopen 数值保真；增量 revision 更新", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-f1b-store-"));
  try {
    const store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(store.size(), 0);
    assert.equal(store.lastLoadError, "");
    // 打开不落盘：save 之前 stateRoot/semantic 目录都不该存在
    assert.equal(existsSync(join(root, "semantic")), false, "open must not create any file");

    store.upsert("spark-a", 3, [1, 0, 0, 0]);
    store.upsert("spark-b", 1, [0.5, 0.5, 0, 0]);
    assert.equal(store.size(), 2);
    assert.equal(await store.saveIfDirty(), true);
    assert.equal(await store.saveIfDirty(), false, "幂等：无变更不产生 IO");
    assert.equal(existsSync(join(root, "semantic", "amber.json")), true);

    // 增量：同 id 新 revision 覆盖旧向量
    store.upsert("spark-a", 4, [0, 1, 0, 0]);
    await store.save();

    const reopened = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(reopened.size(), 2);
    const a = reopened.get("spark-a");
    assert.equal(a.revision, 4);
    assert.deepEqual([...a.vec], [0, 1, 0, 0]);
    const b = reopened.get("spark-b");
    assert.equal(b.revision, 1);
    assert.deepEqual([...b.vec], [0.5, 0.5, 0, 0]);
    assert.equal(reopened.get("spark-missing"), null);
    // vec 是 Float32Array（与 cosineSimilarity 输入约定一致）
    assert.ok(a.vec instanceof Float32Array);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("损坏容错：垃圾字节 → 空索引 + lastLoadError，save 后恢复正常", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-f1b-store-"));
  try {
    await mkdir(join(root, "semantic"), { recursive: true });
    await writeFile(join(root, "semantic", "amber.json"), Buffer.from("{not valid json!!", "utf8"));
    const store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(store.size(), 0);
    assert.ok(store.lastLoadError.includes("损坏"), `expect corrupt note, got: ${store.lastLoadError}`);
    // 不打挂：照样可以 upsert + save 重建
    store.upsert("spark-a", 1, [1, 0, 0, 0]);
    await store.save();
    const reopened = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(reopened.size(), 1);
    assert.equal(reopened.lastLoadError, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("容错矩阵：版本未知 / entries 缺失 / model 更换 → 全量作废；单条坏向量只丢该条", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-f1b-store-"));
  const file = join(root, "semantic", "amber.json");
  try {
    await mkdir(join(root, "semantic"), { recursive: true });
    // 版本未知
    await writeFile(file, JSON.stringify({ version: 999, model: "m/x", dims: 4, entries: { a: { revision: 1, vec: [1, 0, 0, 0] } } }));
    let store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(store.size(), 0);
    assert.ok(store.lastLoadError.length > 0);
    // entries 缺失
    await writeFile(file, JSON.stringify({ version: 1, model: "m/x", dims: 4 }));
    store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(store.size(), 0);
    // model 换了 → 旧向量全部作废（不同模型空间不可信）
    await writeFile(file, JSON.stringify({
      version: 1, model: "m/old", dims: 4,
      entries: { a: { revision: 1, vec: [1, 0, 0, 0] }, b: { revision: 2, vec: [0, 1, 0, 0] } },
    }));
    store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(store.size(), 0);
    assert.ok(store.lastLoadError.includes("m/old"), "model mismatch must be recorded");
    // 单条坏向量（维度不符）只丢该条，好条目保留
    await writeFile(file, JSON.stringify({
      version: 1, model: "m/x", dims: 4,
      entries: {
        good: { revision: 1, vec: [1, 0, 0, 0] },
        wrongdims: { revision: 1, vec: [1, 0] },
        nan: { revision: 1, vec: [1, NaN, 0, 0] },
      },
    }));
    store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(store.size(), 1);
    assert.ok(store.get("good") !== null);
    assert.equal(store.get("wrongdims"), null);
    assert.equal(store.get("nan"), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("剔除：remove / retainOnly / clear；落盘文件结构含 model/dims/entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-f1b-store-"));
  try {
    const store = await openSemanticVectorStore({ stateRoot: root, scopeId: "global", model: "m/x", dims: 2 });
    store.upsert("a", 1, [1, 0]);
    store.upsert("b", 1, [0, 1]);
    store.upsert("c", 1, [1, 1]);
    assert.equal(store.remove("b"), true);
    assert.equal(store.remove("b"), false, "重复 remove 返回 false");
    store.retainOnly(["a"]); // c 被剔除
    assert.equal(store.size(), 1);
    await store.save();
    store.clear();
    assert.equal(store.size(), 0);
    await store.save();
    const reopened = await openSemanticVectorStore({ stateRoot: root, scopeId: "global", model: "m/x", dims: 2 });
    assert.equal(reopened.size(), 0);
    const onDisk = JSON.parse(readFileSync(join(root, "semantic", "global.json"), "utf8"));
    assert.equal(onDisk.model, "m/x");
    assert.equal(onDisk.dims, 2);
    assert.equal(typeof onDisk.entries, "object");
    assert.ok(Array.isArray(onDisk.entries?.a?.vec) === false || onDisk.entries.a === undefined, "cleared entries must be empty on disk");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("向量只落 stateRoot：dataRoot 全程零写入", async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), "shiori-f1b-state-"));
  const dataRoot = await mkdtemp(join(tmpdir(), "shiori-f1b-data-"));
  try {
    const store = await openSemanticVectorStore({ stateRoot, scopeId: "amber", model: "m/x", dims: 2 });
    store.upsert("a", 1, [1, 0]);
    await store.save();
    assert.equal(existsSync(join(stateRoot, "semantic", "amber.json")), true);
    const { readdir } = await import("node:fs/promises");
    assert.deepEqual(await readdir(dataRoot), [], "dataRoot must stay empty (vectors never land there)");
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("close 后拒绝读写（幂等）", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-f1b-store-"));
  try {
    const store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 2 });
    store.close();
    store.close(); // 幂等
    assert.throws(() => store.size(), (e) => e.code === "INVALID_STATE");
    assert.throws(() => store.upsert("a", 1, [1, 0]), (e) => e.code === "INVALID_STATE");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ── 0.7-06 追加：签名化索引、历史无签名兼容、归档/撤权 fail-closed ─────────

test("0.7-06 签名落盘：dtype/pooling/normalize 变更作废旧索引，同签名可读", async () => {
  const { modelSignature } = await import("../../src/semantic/daemon/protocol.mjs");
  const root = await mkdtemp(join(tmpdir(), "shiori-0706-store-"));
  try {
    const baseConfig = { model: "m/x", dims: 4, dtype: "fp32", pooling: "mean", normalize: true };
    const store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...baseConfig });
    const expectedSig = modelSignature(baseConfig);
    assert.equal(store.signature, expectedSig);
    assert.equal(store.dtype, "fp32");
    assert.equal(store.pooling, "mean");
    assert.equal(store.normalize, true);
    store.upsert("spark-a", 7, [1, 0, 0, 0]);
    await store.save();
    const onDisk = JSON.parse(readFileSync(join(root, "semantic", "amber.json"), "utf8"));
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.model, "m/x");
    assert.equal(onDisk.dims, 4);
    assert.equal(onDisk.dtype, "fp32");
    assert.equal(onDisk.pooling, "mean");
    assert.equal(onDisk.normalize, true);
    assert.equal(onDisk.signature, expectedSig);
    assert.deepEqual(onDisk.entries["spark-a"], { revision: 7, vec: [1, 0, 0, 0] });

    const same = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...baseConfig });
    assert.equal(same.size(), 1);
    assert.equal(same.lastLoadError, "");
    const read = same.getCompatible("spark-a", {
      expectedConfig: baseConfig, authorized: true, archived: false, state: "active", revision: 7,
    });
    assert.ok(read !== null, "same signature must remain readable");
    assert.equal(read.revision, 7);
    assert.ok(read.vec instanceof Float32Array);
    assert.deepEqual([...read.vec], [1, 0, 0, 0]);

    const variants = [
      ["dtype=q8", { ...baseConfig, dtype: "q8" }],
      ["dtype=fp16", { ...baseConfig, dtype: "fp16" }],
      ["pooling=cls", { ...baseConfig, pooling: "cls" }],
      ["normalize=false", { ...baseConfig, normalize: false }],
      ["model change", { ...baseConfig, model: "m/other" }],
    ];
    for (const [label, config] of variants) {
      const reopened = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...config });
      assert.equal(reopened.signature, modelSignature(config), label);
      assert.equal(reopened.size(), 0, `${label}: old index must be invalidated`);
      assert.ok(reopened.lastLoadError.length > 0, `${label}: must record lastLoadError`);
      assert.equal(
        reopened.getCompatible("spark-a", { expectedConfig: config, authorized: true, archived: false }),
        null,
        `${label}: must never hit old vector`,
      );
      assert.equal(reopened.isCompatible({ expectedConfig: config, authorized: true, archived: false }), false, label);
    }

    // 反向：q8 落盘后，默认 fp32 也不能误读 q8 索引。
    const q8Config = { ...baseConfig, dtype: "q8" };
    const q8 = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...q8Config });
    q8.upsert("spark-q", 2, [0, 1, 0, 0]);
    await q8.save();
    const fp32 = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...baseConfig });
    assert.equal(fp32.size(), 0, "fp32 must not load q8 index");
    assert.ok(fp32.lastLoadError.length > 0);
    assert.equal(fp32.getCompatible("spark-q", { expectedConfig: baseConfig, authorized: true, archived: false }), null);
    const q8Again = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...q8Config });
    assert.equal(q8Again.size(), 1);
    assert.equal(q8Again.lastLoadError, "");
    assert.ok(q8Again.getCompatible("spark-q", { expectedConfig: q8Config, authorized: true, archived: false }) !== null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("0.7-06 历史无签名 v1：默认解释空间兼容，切 q8/pooling/normalize/模型/维度即作废", async () => {
  const { modelSignature } = await import("../../src/semantic/daemon/protocol.mjs");
  const root = await mkdtemp(join(tmpdir(), "shiori-0706-store-"));
  const file = join(root, "semantic", "amber.json");
  try {
    await mkdir(join(root, "semantic"), { recursive: true });
    await writeFile(file, JSON.stringify({
      version: 1, model: "m/x", dims: 4,
      entries: { keep: { revision: 3, vec: [1, 0, 0, 0] }, bad: { revision: 1, vec: [0, 1] } },
    }));
    const compatible = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", model: "m/x", dims: 4 });
    assert.equal(compatible.size(), 1, "legacy default config stays compatible");
    assert.equal(compatible.lastLoadError, "");
    assert.equal(compatible.signature, modelSignature({ model: "m/x", dims: 4 }));
    const read = compatible.getCompatible("keep", { authorized: true, archived: false });
    assert.ok(read !== null);
    assert.equal(read.revision, 3);
    assert.deepEqual([...read.vec], [1, 0, 0, 0]);

    const variants = [
      ["dtype=q8", { dtype: "q8" }],
      ["dtype=fp16", { dtype: "fp16" }],
      ["pooling=cls", { pooling: "cls" }],
      ["normalize=false", { normalize: false }],
      ["model change", { model: "m/other" }],
      ["dims change", { dims: 8 }],
    ];
    for (const [label, args] of variants) {
      const expectedConfig = { model: "m/x", dims: 4, ...args };
      const invalidated = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...expectedConfig });
      assert.equal(invalidated.size(), 0, `${label}: legacy index must be invalidated`);
      assert.ok(invalidated.lastLoadError.length > 0, `${label}: must record lastLoadError`);
      if (label === "model change") {
        assert.ok(invalidated.lastLoadError.includes("m/x"), "error must name the old model");
      }
      assert.equal(
        invalidated.getCompatible("keep", { expectedConfig, authorized: true, archived: false }),
        null,
        `${label}: no safe hit`,
      );
      assert.equal(invalidated.isCompatible({ expectedConfig, authorized: true, archived: false }), false, label);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("0.7-06 归档/撤权：磁盘元数据 archived/state/authorized 与打开参数 authorized:false 均作废", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-0706-store-"));
  const file = join(root, "semantic", "amber.json");
  try {
    const config = { model: "m/x", dims: 4, dtype: "fp32", pooling: "mean", normalize: true };
    const store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...config });
    store.upsert("spark-a", 1, [1, 0, 0, 0]);
    store.upsert("spark-b", 1, [0, 1, 0, 0]);
    await store.save();
    const original = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(typeof original.signature, "string");
    assert.equal(Object.keys(original.entries).length, 2);

    const metadataCases = [
      ["archived:true", { archived: true }],
      ["state:archived", { state: "archived" }],
      ["authorized:false", { authorized: false }],
    ];
    for (const [label, patch] of metadataCases) {
      await writeFile(file, JSON.stringify({ ...original, ...patch }));
      const s = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...config });
      assert.equal(s.size(), 0, `${label}: archived/revoked index must load empty`);
      assert.ok(s.lastLoadError.length > 0, `${label}: must record lastLoadError`);
      assert.equal(s.get("spark-a"), null, `${label}: raw get sees empty`);
      assert.equal(
        s.getCompatible("spark-a", { expectedConfig: config, authorized: true, archived: false }),
        null,
        `${label}: safe read must be null`,
      );
      assert.equal(s.isCompatible({ expectedConfig: config, authorized: true, archived: false }), false, label);
    }

    await writeFile(file, JSON.stringify(original));
    const revoked = await openSemanticVectorStore({
      stateRoot: root, scopeId: "amber", ...config, authorized: false,
    });
    assert.equal(revoked.size(), 0, "authorized:false open must not load vectors");
    assert.ok(revoked.lastLoadError.length > 0);
    assert.equal(revoked.getCompatible("spark-a", { expectedConfig: config, authorized: true, archived: false }), null);
    assert.equal(revoked.isCompatible({ expectedConfig: config, authorized: true, archived: false }), false);

    // 恢复原文件并用默认授权重开：证明文件本身未损坏。
    const healthy = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...config });
    assert.equal(healthy.size(), 2);
    assert.equal(healthy.lastLoadError, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("0.7-06 getCompatible/isCompatible fail-closed 矩阵：授权、归档、state、revision 与配置", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-0706-store-"));
  try {
    const config = { model: "m/x", dims: 4 };
    const store = await openSemanticVectorStore({ stateRoot: root, scopeId: "amber", ...config });
    store.upsert("spark-a", 5, [1, 0, 0, 0]);
    store.upsert("spark-b", 2, [0, 1, 0, 0]);
    await store.save();
    const good = { expectedConfig: config, authorized: true, archived: false };

    assert.equal(store.isCompatible(good), true);
    assert.equal(store.isCompatible(), false, "missing flags must fail closed");
    assert.equal(store.isCompatible({ ...good, authorized: false }), false);
    assert.equal(store.isCompatible({ ...good, archived: true }), false);
    assert.equal(store.isCompatible({ ...good, archived: undefined }), false);
    assert.equal(store.isCompatible({ ...good, expectedConfig: { ...config, dtype: "q8" } }), false);

    const hit = store.getCompatible("spark-a", { ...good, state: "active", revision: 5 });
    assert.ok(hit !== null);
    assert.equal(hit.revision, 5);
    assert.ok(hit.vec instanceof Float32Array);
    assert.deepEqual([...hit.vec], [1, 0, 0, 0]);
    assert.ok(store.getCompatible("spark-a", good) !== null, "revision omitted = no revision check");
    assert.equal(store.getCompatible("spark-a"), null, "missing flags must return null");
    assert.equal(store.getCompatible("spark-a", { ...good, authorized: false }), null);
    assert.equal(store.getCompatible("spark-a", { ...good, authorized: undefined }), null);
    assert.equal(store.getCompatible("spark-a", { ...good, archived: true }), null);
    assert.equal(store.getCompatible("spark-a", { ...good, archived: undefined }), null);
    assert.equal(store.getCompatible("spark-a", { ...good, state: "archived" }), null);
    assert.equal(store.getCompatible("spark-a", { ...good, revision: 4 }), null);
    assert.equal(store.getCompatible("spark-missing", good), null);
    assert.equal(store.getCompatible(42, good), null);
    assert.equal(store.getCompatible("spark-a", { ...good, expectedConfig: { ...config, dtype: "q8" } }), null);
    assert.equal(store.getCompatible("spark-a", { ...good, expectedConfig: { ...config, pooling: "cls" } }), null);

    const snap = store.snapshot();
    assert.deepEqual(Object.keys(snap).sort(), ["dims", "entries", "model"], "snapshot shape stays unchanged");
    store.close();
    assert.throws(() => store.getCompatible("spark-a", good), (e) => e.code === "INVALID_STATE");
    assert.throws(() => store.isCompatible(good), (e) => e.code === "INVALID_STATE");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("0.7-06 复核：历史无签名 v1 的显式元数据须与默认 fp32/mean/true 一致", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-0706-legacy-meta-"));
  try {
    const base = { stateRoot: root, scopeId: "legacy-meta", model: "m/legacy", dims: 4 };
    const dir = join(root, "semantic");
    const file = join(dir, "legacy-meta.json");
    const entry = { revision: 2, vec: [1, 0, 0, 0] };
    const good = { expectedConfig: { model: "m/legacy", dims: 4 }, authorized: true, archived: false };
    const writeLegacy = async (extra = {}) => {
      await mkdir(dir, { recursive: true });
      await writeFile(file, JSON.stringify({ version: 1, model: "m/legacy", dims: 4, entries: { "spark-legacy": entry }, ...extra }));
    };

    await writeLegacy();
    let store = await openSemanticVectorStore(base);
    assert.equal(store.size(), 1, "legacy v1 without explicit metadata fields still loads under defaults");
    assert.equal(store.lastLoadError, "");
    assert.ok(store.getCompatible("spark-legacy", good) !== null);
    store.close();

    await writeLegacy({ dtype: "fp32", pooling: "mean", normalize: true });
    store = await openSemanticVectorStore(base);
    assert.equal(store.size(), 1, "legacy v1 with matching explicit metadata loads");
    assert.equal(store.lastLoadError, "");
    assert.ok(store.getCompatible("spark-legacy", good) !== null);

    const mismatches = [
      { dtype: "q8" }, { dtype: "fp16" }, { dtype: "bogus" }, { dtype: null },
      { pooling: "cls" }, { pooling: "max" }, { pooling: "bogus" }, { pooling: 1 },
      { normalize: false }, { normalize: "yes" }, { normalize: 0 }, { normalize: null },
    ];
    for (const extra of mismatches) {
      store.close();
      await writeLegacy(extra);
      store = await openSemanticVectorStore(base);
      assert.equal(store.size(), 0, `legacy v1 with ${JSON.stringify(extra)} must be invalidated`);
      assert.ok(store.lastLoadError.length > 0, `lastLoadError for ${JSON.stringify(extra)}`);
      assert.equal(store.getCompatible("spark-legacy", good), null, `getCompatible for ${JSON.stringify(extra)}`);
      assert.equal(store.isCompatible(good), false, `isCompatible for ${JSON.stringify(extra)}`);
    }
    store.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("0.7-06 复核：版本不符/缺 entries/坏 JSON 未恢复时 isCompatible fail-closed，save 后恢复", async () => {
  const root = await mkdtemp(join(tmpdir(), "shiori-0706-corrupt-"));
  try {
    const base = { stateRoot: root, scopeId: "broken", model: "m/keep", dims: 4 };
    const good = { expectedConfig: { model: "m/keep", dims: 4 }, authorized: true, archived: false };
    const dir = join(root, "semantic");
    const file = join(dir, "broken.json");
    const variants = [
      ["version mismatch", JSON.stringify({ version: 2, model: "m/keep", dims: 4, entries: { spark: { revision: 1, vec: [1, 0, 0, 0] } } })],
      ["missing entries", JSON.stringify({ version: 1, model: "m/keep", dims: 4 })],
      ["entries array", JSON.stringify({ version: 1, model: "m/keep", dims: 4, entries: [] })],
      ["corrupt json", "{not-json"],
      ["non-object root", "[]"],
    ];
    for (const [label, body] of variants) {
      await mkdir(dir, { recursive: true });
      await writeFile(file, body);
      const store = await openSemanticVectorStore(base);
      assert.equal(store.size(), 0, label);
      assert.ok(store.lastLoadError.length > 0, label);
      assert.equal(store.isCompatible(good), false, `${label}: isCompatible before recovery`);
      assert.equal(store.getCompatible("spark", good), null, `${label}: getCompatible before recovery`);
      store.upsert("spark", 1, [1, 0, 0, 0]);
      await store.save();
      assert.equal(store.isCompatible(good), true, `${label}: save restores metadata`);
      const hit = store.getCompatible("spark", { ...good, revision: 1 });
      assert.ok(hit !== null, `${label}: recovered entry readable`);
      assert.deepEqual([...hit.vec], [1, 0, 0, 0]);
      store.close();
    }

    const clean = await openSemanticVectorStore({ ...base, scopeId: "clean" });
    assert.equal(clean.lastLoadError, "");
    assert.equal(clean.isCompatible(good), true, "fresh empty index stays compatible");
    clean.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

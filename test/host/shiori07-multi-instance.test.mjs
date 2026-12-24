// Shiori 0.7-05（T19）· 多实例归属、存储来源归一脱敏与逻辑轮次严格单次投递
// 全部使用合成数据、独立临时目录与临时 stateRoot，不触真实库、不联网。
// 跨进程场景使用真实 node 子进程（Desktop / 另一 Profile / 独立存储），非同进程模拟。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createStateStore } from '../../src/plugin/state.mjs';
import { createTurnSnapshotStore } from '../../src/host/turn-snapshot.mjs';
import { sha256Buffer, stableStringify } from '../../src/storage/fsutil.mjs';
import {
  createInstanceIdentity,
  createLogicalTurnCoordinator,
  logicalSessionKey,
  logicalTurnKey,
  resolveSessionStorageSource,
} from '../../src/host/instance-context.mjs';

const testFile = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(testFile), '..', '..');
const NL = String.fromCharCode(10);

function linkDir(target, linkPath) {
  symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // 临时目录清理失败不影响断言结论；下一次运行用新的 mkdtemp 目录。
  }
}

test('T19 实例身份：同进程 Web 双标签共享实例但通道不同；跨实例/重启独立；路径式输入脱敏', () => {
  // 同进程同一 host/surface 的默认身份稳定：两个标签页入口拿到同一 instanceId。
  const web = createInstanceIdentity({ host: 'dsh', surface: 'web' });
  const webAgain = createInstanceIdentity({ host: 'dsh', surface: 'web' });
  assert.equal(Object.isFrozen(web), true);
  assert.match(web.instanceId, /^inst-[0-9a-f]{24}$/);
  assert.equal(web.instanceId, webAgain.instanceId);
  assert.equal(web.host, 'dsh');
  assert.equal(web.surface, 'web');

  const tabA = web.deriveClientChannel('tab-A');
  const tabAObj = web.deriveClientChannel({ tabId: 'tab-A' });
  const tabB = web.deriveClientChannel({ tabId: 'tab-B' });
  assert.match(tabA, /^ch-[0-9a-f]{20}$/);
  assert.equal(tabA, tabAObj);
  assert.notEqual(tabA, tabB);
  assert.equal(tabA, web.deriveClientChannel('tab-A'));
  assert.notEqual(tabA, web.deriveClientChannel('tab-C'));
  assert.equal(web.describe().instanceId, webAgain.describe().instanceId);
  assert.equal(web.describe('tab-A').channelId, tabA);
  assert.equal(web.surfaceView({ tabId: 'tab-B' }).channelId, tabB);
  assert.equal(web.surfaceView('tab-B').instanceId, web.instanceId);

  // 不同进程身份：换 pid / startedAt（模拟另一进程或重启）得到不同 instanceId；
  // 同 pid/startedAt 的重复构造保持稳定。
  const other = createInstanceIdentity({ host: 'dsh', surface: 'web', pid: process.pid + 1, startedAt: 1700000000000 });
  const otherTwin = createInstanceIdentity({ host: 'dsh', surface: 'web', pid: process.pid + 1, startedAt: 1700000000000 });
  assert.notEqual(web.instanceId, other.instanceId);
  assert.equal(other.instanceId, otherTwin.instanceId);
  assert.notEqual(tabA, other.deriveClientChannel({ tabId: 'tab-A' }));

  const desktop = createInstanceIdentity({ host: 'dsh', surface: 'desktop' });
  assert.notEqual(desktop.instanceId, web.instanceId);
  assert.equal(desktop.deriveClientChannel(), desktop.channelId);
  assert.equal(desktop.deriveClientChannel(), desktop.deriveClientChannel());
  assert.match(desktop.deriveClientChannel(), /^ch-[0-9a-f]{20}$/);
  const ephemeralA = web.deriveClientChannel();
  const ephemeralB = web.deriveClientChannel();
  assert.notEqual(ephemeralA, ephemeralB);

  // 显式 instanceId：合法短标签原样保留；含路径的输入只留不可逆摘要，绝不泄路径。
  const fixed = createInstanceIdentity({ instanceId: 'inst-fixed-01', host: 'dsh', surface: 'web' });
  assert.equal(fixed.instanceId, 'inst-fixed-01');
  const odd = createInstanceIdentity({
    instanceId: 'C:' + path.sep + 'secret' + path.sep + 'inst',
    host: 'C:' + path.sep + 'Users' + path.sep + 'secret',
    surface: 'web',
  });
  assert.match(odd.instanceId, /^inst-h-[0-9a-f]{16}$/);
  const oddJson = JSON.stringify(odd.describe()) + JSON.stringify(odd);
  assert.equal(oddJson.includes('secret'), false);
  assert.equal(oddJson.includes('Users'), false);
  assert.equal(JSON.stringify(web.describe()).includes('tab-A'), false);
});

test('T19 存储来源归一：路径大小写/尾随分隔符/Junction 别名/Profile 目录同源，独立目录与 storeId 隔离，无证据 fail-closed', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'shiori07-mi-src-'));
  try {
    const realStore = path.join(root, 'shared', 'RealSessions');
    mkdirSync(realStore, { recursive: true });
    const alias = path.join(root, 'shared-alias');
    linkDir(realStore, alias);
    const profileDir = path.join(root, 'profile-a');
    mkdirSync(profileDir, { recursive: true });
    linkDir(realStore, path.join(profileDir, 'sessions'));
    const privateStore = path.join(root, 'private', 'OtherSessions');
    mkdirSync(privateStore, { recursive: true });

    const base = resolveSessionStorageSource({ host: 'dsh', surface: 'web', sessionStorePath: realStore });
    assert.equal(base.kind, 'path');
    assert.equal(base.evidence, 'sessionStorePath');
    assert.equal(base.host, 'dsh');
    assert.equal(base.surface, 'web');
    assert.match(base.storageSourceId, /^ss-[0-9a-f]{24}$/);
    assert.equal(base.logicalSessionKey('S1'), logicalSessionKey(base.storageSourceId, 'S1'));
    assert.equal(Object.isFrozen(base), true);

    const variants = [
      { sessionStorePath: realStore + path.sep },
      { sessionStorePath: alias },
      { sessionStorePath: alias + path.sep },
      { profileDir },
      { profileDir: profileDir + path.sep },
      { sessionStorePath: path.join(realStore, '.') },
    ];
    if (process.platform === 'win32') variants.push({ sessionStorePath: realStore.toUpperCase() });
    for (const variant of variants) {
      const source = resolveSessionStorageSource({ host: 'dsh', surface: 'web', ...variant });
      assert.equal(source.storageSourceId, base.storageSourceId, JSON.stringify(variant));
      assert.equal(source.kind, 'path');
      assert.equal(source.logicalSessionKey('S1'), base.logicalSessionKey('S1'));
    }
    const viaProfile = resolveSessionStorageSource({ profileDir });
    assert.equal(viaProfile.evidence, 'profileDir');
    assert.equal(viaProfile.storageSourceId, base.storageSourceId);

    const priv = resolveSessionStorageSource({ host: 'dsh', surface: 'web', sessionStorePath: privateStore });
    assert.notEqual(priv.storageSourceId, base.storageSourceId);
    assert.notEqual(priv.logicalSessionKey('S1'), base.logicalSessionKey('S1'));

    const turn = { sessionId: 'S1', scopeId: 'alpha', contextEpoch: 1, turnId: 't1' };
    const sharedTurnKey = base.logicalTurnKey(turn);
    assert.equal(sharedTurnKey, logicalTurnKey(base.storageSourceId, { ...turn }));
    assert.match(sharedTurnKey, /^lt-[0-9a-f]{24}$/);
    assert.notEqual(base.logicalTurnKey(turn), priv.logicalTurnKey(turn));
    assert.notEqual(base.logicalTurnKey(turn), base.logicalTurnKey({ ...turn, scopeId: 'beta' }));
    assert.notEqual(base.logicalTurnKey(turn), base.logicalTurnKey({ ...turn, contextEpoch: 2 }));
    assert.notEqual(base.logicalTurnKey(turn), base.logicalTurnKey({ ...turn, turnId: 't2' }));
    assert.notEqual(base.logicalTurnKey(turn), base.logicalTurnKey({ ...turn, sessionId: 'S2' }));
    assert.equal(
      base.logicalTurnKey({ sessionId: 'S1', turnId: 't1' }),
      base.logicalTurnKey({ sessionId: 'S1', turnId: 't1', scopeId: 'default', contextEpoch: 0 }),
    );
    assert.equal(base.logicalSessionKey('S1') === base.logicalSessionKey('S2'), false);
    assert.match(base.logicalSessionKey('S1'), /^ls-[0-9a-f]{24}$/);

    const storeA = resolveSessionStorageSource({ storeId: 'store-A' });
    const storeA2 = resolveSessionStorageSource({ storeId: 'store-A' });
    const storeB = resolveSessionStorageSource({ storeId: 'store-B' });
    assert.equal(storeA.kind, 'store');
    assert.equal(storeA.evidence, 'storeId');
    assert.equal(storeA.storageSourceId, storeA2.storageSourceId);
    assert.notEqual(storeA.storageSourceId, storeB.storageSourceId);
    assert.notEqual(storeA.storageSourceId, base.storageSourceId);
    assert.notEqual(storeA.logicalSessionKey('S1'), base.logicalSessionKey('S1'));
    const pathLikeStore = resolveSessionStorageSource({ storeId: realStore });
    assert.notEqual(pathLikeStore.storageSourceId, base.storageSourceId);

    const diag = base.diagnostics({
      sessionId: 'S1',
      turnKey: { ...turn },
    });
    assert.equal(diag.logicalSessionKey, base.logicalSessionKey('S1'));
    assert.equal(diag.logicalTurnKey, sharedTurnKey);
    assert.match(diag.logicalTurnKey, /^lt-[0-9a-f]{24}$/);
    const serialized = JSON.stringify(base) + JSON.stringify(diag) + JSON.stringify(Object.keys(base));
    for (const secret of [root, realStore, privateStore, 'RealSessions', 'OtherSessions']) {
      assert.equal(serialized.toLowerCase().includes(secret.toLowerCase()), false, `leaked ${secret}`);
    }
    assert.equal('canonicalPath' in base, false);
    assert.equal('file' in base, false);

    assert.throws(() => resolveSessionStorageSource({}), (error) => error.code === 'E_STORAGE_SOURCE_UNRESOLVED');
    assert.throws(() => resolveSessionStorageSource({ profileDir: '' }), (error) => error.code === 'E_STORAGE_SOURCE_UNRESOLVED');
    assert.throws(() => base.logicalSessionKey(''), (error) => error.code === 'E_SESSION_ID_INVALID');
    assert.throws(() => logicalTurnKey(base.storageSourceId, { sessionId: 'S1', turnId: 't1', contextEpoch: -1 }), (error) => error.code === 'E_TURN_IDENTITY_INVALID');
    assert.throws(() => logicalTurnKey('', turn), (error) => error.code === 'E_STORAGE_SOURCE_INVALID');
  } finally {
    cleanup(root);
  }
});

test('T19 逻辑轮次协调器与 l2 账本：同轮跨标签跨入口单次投递、独立存储不互耗名额、S1 持锁不阻塞 S2、旧键保持不变', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'shiori07-mi-coord-'));
  try {
    const stateRoot = path.join(root, 'state');
    const storeA = path.join(root, 'store-a');
    const storeB = path.join(root, 'store-b');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(storeA, { recursive: true });
    mkdirSync(storeB, { recursive: true });
    const stateStore = createStateStore({ stateRoot });
    const identity = createInstanceIdentity({ host: 'dsh', surface: 'web' });
    const coordinator = createLogicalTurnCoordinator({ instance: identity, stateStore });
    const sourceA = resolveSessionStorageSource({ sessionStorePath: storeA }).storageSourceId;
    const sourceB = resolveSessionStorageSource({ sessionStorePath: storeB }).storageSourceId;
    const sharedInput = { sessionId: 'S1', scopeId: 'alpha', contextEpoch: 2, turnId: 'turn-1' };

    let sharedCount = 0;
    const [rA, rB] = await Promise.all([
      coordinator.deliverTurn({ ...sharedInput, tabId: 'tab-A', sessionStorePath: storeA }, () => { sharedCount += 1; return 'A'; }),
      coordinator.deliverTurn({ ...sharedInput, tabId: 'tab-B', sessionStorePath: storeA }, () => { sharedCount += 1; return 'B'; }),
    ]);
    assert.equal(sharedCount, 1);
    const winners = [rA, rB].filter((result) => result.delivered);
    assert.equal(winners.length, 1);
    assert.equal(winners[0].slotsConsumed, 1);
    const loser = [rA, rB].find((result) => !result.delivered);
    assert.equal(loser.deduplicated, true);
    assert.equal(loser.slotsConsumed, 0);
    assert.equal(rA.instanceId, identity.instanceId);
    assert.equal(rB.instanceId, identity.instanceId);
    assert.equal(rA.channelId, identity.deriveClientChannel('tab-A'));
    assert.equal(rB.channelId, identity.deriveClientChannel('tab-B'));
    assert.notEqual(rA.channelId, rB.channelId);
    assert.equal(rA.storageSourceId, sourceA);
    assert.equal(rA.storageSourceId, rB.storageSourceId);
    assert.equal(rA.logicalSessionKey, rB.logicalSessionKey);
    assert.equal(rA.logicalTurnKey, rB.logicalTurnKey);
    assert.equal(rA.host, 'dsh');
    assert.equal(rA.surface, 'web');
    assert.equal(JSON.stringify([rA, rB]).includes(root), false);

    const identity2 = createInstanceIdentity({ host: 'dsh', surface: 'web', pid: process.pid + 1, startedAt: 1700000000001 });
    assert.notEqual(identity2.instanceId, identity.instanceId);
    const stateStore2 = createStateStore({ stateRoot });
    const coordinator2 = createLogicalTurnCoordinator({ instance: identity2, stateStore: stateStore2 });
    let secondCoordinatorCount = 0;
    const rC = await coordinator2.deliverTurn({ ...sharedInput, tabId: 'tab-C', sessionStorePath: storeA }, () => { secondCoordinatorCount += 1; return 'C'; });
    assert.equal(secondCoordinatorCount, 0);
    assert.equal(rC.delivered, false);
    assert.equal(rC.deduplicated, true);
    assert.equal(rC.dedupSource, 'state');
    assert.equal(rC.slotsConsumed, 0);
    assert.equal(rC.logicalTurnKey, rA.logicalTurnKey);
    assert.notEqual(rC.instanceId, rA.instanceId);
    assert.equal(sharedCount, 1);

    let privateCount = 0;
    const rPrivate = await coordinator2.deliverTurn({ ...sharedInput, tabId: 'tab-C', sessionStorePath: storeB }, () => { privateCount += 1; return 'private'; });
    assert.equal(privateCount, 1);
    assert.equal(rPrivate.delivered, true);
    assert.equal(rPrivate.slotsConsumed, 1);
    assert.notEqual(rPrivate.storageSourceId, sourceA);
    assert.notEqual(rPrivate.logicalTurnKey, rA.logicalTurnKey);
    assert.notEqual(rPrivate.logicalSessionKey, rA.logicalSessionKey);

    const inspectedShared = await coordinator.inspectTurn({ ...sharedInput, sessionStorePath: storeA });
    const inspectedPrivate = await coordinator.inspectTurn({ ...sharedInput, sessionStorePath: storeB });
    assert.equal(inspectedShared.claimed, true);
    assert.equal(inspectedPrivate.claimed, true);
    assert.equal(inspectedShared.record.logicalTurnKey, rA.logicalTurnKey);
    assert.equal(inspectedPrivate.record.logicalTurnKey, rPrivate.logicalTurnKey);
    assert.equal(inspectedShared.record.instanceId, identity.instanceId);
    assert.equal(inspectedPrivate.record.instanceId, identity2.instanceId);
    assert.equal(inspectedShared.record.storageSourceId, sourceA);
    assert.equal(inspectedPrivate.record.storageSourceId, sourceB);
    assert.match(inspectedShared.record.claimedAt, /^[0-9]{4}-[0-9]{2}-[0-9]{2}T/);

    const readerStore = createStateStore({ stateRoot });
    assert.equal(await readerStore.l2Store.logicalTurnSlots('alpha', sourceA), 1);
    assert.equal(await readerStore.l2Store.logicalTurnSlots('alpha', sourceB), 1);
    const ledgerDiag = await readerStore.l2Store.diagnostics('alpha');
    assert.equal(Object.keys(ledgerDiag.logicalTurns).length, 2);
    assert.deepEqual(ledgerDiag.logicalTurnSlots, { [sourceA]: 1, [sourceB]: 1 });
    assert.equal(JSON.stringify(ledgerDiag).includes(root), false);
    assert.equal(JSON.stringify(ledgerDiag).includes('turn-1'), false);
    assert.equal(JSON.stringify(ledgerDiag).includes('S1'), false);

    // S1 持锁期间：同存储 S2 与独立存储同名 S1 都不等待；同存储同 S1 的第二个任务必须排队。
    let releaseGate;
    const gate = new Promise((resolve) => { releaseGate = resolve; });
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const events = [];
    const p1 = coordinator.runExclusive({ tabId: 'tab-A', sessionStorePath: storeA, sessionId: 'S1' }, async () => {
      events.push('A-S1-start');
      markStarted();
      await gate;
      events.push('A-S1-end');
    });
    await withTimeout(started, 2000, 'S1 start');
    await withTimeout(coordinator.runExclusive({ tabId: 'tab-A', sessionStorePath: storeA, sessionId: 'S2' }, async () => {
      events.push('A-S2');
    }), 2000, 'S2 run');
    await withTimeout(coordinator.runExclusive({ tabId: 'tab-A', sessionStorePath: storeB, sessionId: 'S1' }, async () => {
      events.push('B-S1');
    }), 2000, 'other store S1 run');
    let secondS1Ran = false;
    const pSecond = coordinator.runExclusive({ tabId: 'tab-B', sessionStorePath: storeA, sessionId: 'S1' }, async () => {
      secondS1Ran = true;
      events.push('A-S1-second');
    });
    await sleep(40);
    assert.equal(secondS1Ran, false);
    releaseGate();
    await withTimeout(Promise.all([p1, pSecond]), 2000, 'S1 release');
    assert.equal(secondS1Ran, true);
    assert.deepEqual(events, ['A-S1-start', 'A-S2', 'B-S1', 'A-S1-end', 'A-S1-second']);

    // deliverFn 抛错后轮次名额已消耗：同进程与另一入口都不得重试投递（at-most-once）。
    let failingCalls = 0;
    const errorInput = { sessionStorePath: storeA, sessionId: 'S1', scopeId: 'beta', contextEpoch: 0, turnId: 'turn-fail' };
    await assert.rejects(
      coordinator2.deliverTurn(errorInput, () => { failingCalls += 1; throw new Error('delivery exploded'); }),
      /delivery exploded/,
    );
    let retryCalls = 0;
    const retrySame = await coordinator2.deliverTurn(errorInput, () => { retryCalls += 1; return 'retry'; });
    assert.equal(retrySame.delivered, false);
    assert.equal(retrySame.deduplicated, true);
    assert.equal(retrySame.slotsConsumed, 0);
    const retryOther = await coordinator.deliverTurn(errorInput, () => { retryCalls += 1; return 'retry-other'; });
    assert.equal(retryOther.delivered, false);
    assert.equal(retryOther.dedupSource, 'state');
    assert.equal(failingCalls, 1);
    assert.equal(retryCalls, 0);
    assert.equal(await readerStore.l2Store.logicalTurnSlots('beta', sourceA), 1);

    // 旧 l2 接口与键格式保持：无 storageSourceId 时 seen/epoch 旧键、deliveryIdFor v1 逐字节不变。
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2), []);
    await stateStore.l2Store.addSeenKeys('alpha', 'S1', 2, ['k1', 'k2']);
    await stateStore.l2Store.addSeenKeys('alpha', 'S1', 2, ['k2', 'k3']);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2), ['k1', 'k2', 'k3']);
    const legacyId = stateStore.l2Store.deliveryIdFor({ scopeId: 'alpha', sessionId: 'S1', sourceMessageId: 'm1', contextEpoch: 2 });
    const expectedLegacy = sha256Buffer(Buffer.from(stableStringify({ v: 1, scopeId: 'alpha', sessionId: 'S1', sourceMessageId: 'm1', contextEpoch: 2 }), 'utf8'));
    assert.equal(legacyId, expectedLegacy);
    const scopedA = stateStore.l2Store.deliveryIdFor({ scopeId: 'alpha', sessionId: 'S1', sourceMessageId: 'm1', contextEpoch: 2, storageSourceId: sourceA });
    const scopedB = stateStore.l2Store.deliveryIdFor({ scopeId: 'alpha', sessionId: 'S1', sourceMessageId: 'm1', contextEpoch: 2, storageSourceId: sourceB });
    assert.notEqual(scopedA, legacyId);
    assert.notEqual(scopedA, scopedB);
    assert.equal(scopedA, stateStore.l2Store.deliveryIdFor({ scopeId: 'alpha', sessionId: 'S1', sourceMessageId: 'm1', contextEpoch: 2, storageSourceId: sourceA }));
    assert.equal(scopedA, sha256Buffer(Buffer.from(stableStringify({ v: 2, scopeId: 'alpha', sessionId: 'S1', sourceMessageId: 'm1', contextEpoch: 2, storageSourceId: sourceA }), 'utf8')));

    await stateStore.l2Store.addSeenKeys('alpha', 'S1', 2, ['scoped-A'], sourceA);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2, sourceA), ['scoped-A']);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2, { storageSourceId: sourceA }), ['scoped-A']);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2, sourceB), []);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2), ['k1', 'k2', 'k3']);
    await stateStore.l2Store.addSeenKeys('alpha', 'S1', 2, ['scoped-B'], sourceB);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2, sourceB), ['scoped-B']);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2, sourceA), ['scoped-A']);
    await stateStore.l2Store.addSeenKeys('alpha', 'S1', 2, ['k4']);
    assert.deepEqual(await stateStore.l2Store.seenKeys('alpha', 'S1', 2), ['k1', 'k2', 'k3', 'k4']);

    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S1'), 0);
    await stateStore.l2Store.bumpSessionEpoch('alpha', 'S7');
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7'), 1);
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7', sourceA), 0);
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7', sourceB), 0);
    await stateStore.l2Store.bumpSessionEpoch('alpha', 'S7', sourceA);
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7', sourceA), 1);
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7', sourceB), 0);
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7'), 1);
    await stateStore.l2Store.bumpSessionEpoch('alpha', 'S7', sourceA);
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7', sourceA), 2);
    assert.equal(await stateStore.l2Store.sessionEpoch('alpha', 'S7'), 1);

    // 跨 stateStore 实例（模拟另一进程）：读不命中陈旧进程内缓存，写不覆盖别处新值。
    const writer1 = createStateStore({ stateRoot });
    const writer2 = createStateStore({ stateRoot });
    await writer1.l2Store.addSeenKeys('cross', 's', 0, ['a']);
    await writer1.l2Store.seenKeys('cross', 's', 0);
    await writer2.l2Store.addSeenKeys('cross', 's', 0, ['b']);
    assert.deepEqual(await writer1.l2Store.seenKeys('cross', 's', 0), ['a', 'b']);
    await writer1.l2Store.addSeenKeys('cross', 's', 0, ['c']);
    assert.deepEqual(await writer2.l2Store.seenKeys('cross', 's', 0), ['a', 'b', 'c']);
  } finally {
    cleanup(root);
  }
});

function spawnActor(scriptPath, payload) {
  const child = spawn(process.execPath, [scriptPath, JSON.stringify(payload)], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('child ' + payload.label + ' timed out; stderr=' + stderr));
    }, 25000);
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
  });
  return { child, done };
}

async function waitForFile(filePath, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(filePath)) return;
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + label);
    await sleep(10);
  }
}

test('T19 真实多进程：Desktop/另一 Profile/Web 双标签共享 S1 跨进程仅投递一次；独立存储同名 S1 不互耗名额', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'shiori07-mi-proc-'));
  const actors = [];
  try {
    const stateRoot = path.join(root, 'state');
    const sharedStore = path.join(root, 'shared', 'RealSessions');
    const profileDir = path.join(root, 'profile-b');
    const privateStore = path.join(root, 'private', 'OtherSessions');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(sharedStore, { recursive: true });
    mkdirSync(profileDir, { recursive: true });
    mkdirSync(privateStore, { recursive: true });
    // 另一 Profile 的 sessions 目录是指向共享会话存储的 Junction；Desktop 走原始路径（Windows 另测大小写差异）。
    linkDir(sharedStore, path.join(profileDir, 'sessions'));
    const logFile = path.join(root, 'deliveries.log');
    const goFile = path.join(root, 'go.flag');
    writeFileSync(logFile, '', 'utf8');

    const childSource = [
      "import fs from 'node:fs';",
      "const payload = JSON.parse(process.argv[2]);",
      "const instanceMod = await import(payload.instanceModule);",
      "const stateMod = await import(payload.stateModule);",
      "const identity = instanceMod.createInstanceIdentity({ host: payload.host, surface: payload.surface });",
      "const stateStore = stateMod.createStateStore({ stateRoot: payload.stateRoot });",
      "const coordinator = instanceMod.createLogicalTurnCoordinator({ instance: identity, stateStore });",
      "const baseInput = payload.profileDir",
      "  ? { tabId: payload.tabId, profileDir: payload.profileDir, sessionId: payload.sessionId, scopeId: payload.scopeId, contextEpoch: payload.contextEpoch, turnId: payload.turnId }",
      "  : { tabId: payload.tabId, sessionStorePath: payload.sessionStorePath, sessionId: payload.sessionId, scopeId: payload.scopeId, contextEpoch: payload.contextEpoch, turnId: payload.turnId };",
      "const diag = coordinator.describeContext(baseInput);",
      "fs.writeFileSync(payload.readyFile, 'ready');",
      "const deadline = Date.now() + 20000;",
      "while (!fs.existsSync(payload.goFile)) {",
      "  if (Date.now() > deadline) { process.stderr.write('timed out waiting for go'); process.exit(2); }",
      "  await new Promise((resolve) => setTimeout(resolve, 10));",
      "}",
      "const deliver = async () => {",
      "  fs.appendFileSync(payload.logFile, JSON.stringify({ label: payload.label, instanceId: diag.instanceId, channelId: diag.channelId, storageSourceId: diag.storageSourceId, logicalTurnKey: diag.logicalTurnKey }) + String.fromCharCode(10));",
      "  return payload.label;",
      "};",
      "const results = await Promise.all([0, 1].map(() => coordinator.deliverTurn(baseInput, deliver)));",
      "process.stdout.write(JSON.stringify({ label: payload.label, identity: identity.describe(), diag, results }));",
    ].join(NL);
    const scriptPath = path.join(root, 'child-actor.mjs');
    writeFileSync(scriptPath, childSource, 'utf8');
    const instanceModule = pathToFileURL(path.join(repoRoot, 'src', 'host', 'instance-context.mjs')).href;
    const stateModule = pathToFileURL(path.join(repoRoot, 'src', 'plugin', 'state.mjs')).href;
    const sharedInput = { sessionId: 'S1', scopeId: 'alpha', contextEpoch: 1, turnId: 'turn-race' };
    const desktopStorePath = process.platform === 'win32' ? path.resolve(sharedStore).toUpperCase() + path.sep : sharedStore + path.sep;
    const specs = [
      { label: 'desktop', host: 'dsh', surface: 'desktop', sessionStorePath: desktopStorePath },
      { label: 'profile', host: 'dsh', surface: 'web', profileDir, tabId: 'profile-tab-1' },
      { label: 'independent', host: 'dsh', surface: 'web', sessionStorePath: privateStore, tabId: 'independent-tab-1' },
    ];
    for (const spec of specs) {
      const payload = {
        ...spec, ...sharedInput, instanceModule, stateModule, stateRoot, logFile, goFile,
        readyFile: path.join(root, 'ready-' + spec.label + '.flag'),
      };
      actors.push({ spec, handle: spawnActor(scriptPath, payload) });
    }
    await withTimeout(Promise.all(actors.map((actor) => waitForFile(path.join(root, 'ready-' + actor.spec.label + '.flag'), 15000, 'ready-' + actor.spec.label))), 16000, 'children ready');
    writeFileSync(goFile, 'go', 'utf8');

    const parentIdentity = createInstanceIdentity({ host: 'dsh', surface: 'web' });
    const parentStateStore = createStateStore({ stateRoot });
    const parentCoordinator = createLogicalTurnCoordinator({ instance: parentIdentity, stateStore: parentStateStore });
    const webTabs = ['tab-A', 'tab-B'];
    const webResults = await Promise.all(webTabs.map((tab) => parentCoordinator.deliverTurn(
      { ...sharedInput, tabId: tab, sessionStorePath: sharedStore },
      async (ctx) => {
        appendFileSync(logFile, JSON.stringify({ label: 'web-' + tab, instanceId: ctx.instanceId, channelId: ctx.channelId, storageSourceId: ctx.storageSourceId, logicalTurnKey: ctx.logicalTurnKey }) + NL);
        return 'web-' + tab;
      },
    )));

    const actorOutputs = [];
    for (const actor of actors) {
      const outcome = await withTimeout(actor.handle.done, 25000, 'child ' + actor.spec.label);
      assert.equal(outcome.code, 0, actor.spec.label + ' exited ' + outcome.code + ': ' + outcome.stderr);
      actorOutputs.push(JSON.parse(outcome.stdout));
    }
    const byLabel = Object.fromEntries(actorOutputs.map((output) => [output.label, output]));
    const desktopOut = byLabel.desktop;
    const profileOut = byLabel.profile;
    const independentOut = byLabel.independent;

    assert.notEqual(desktopOut.identity.instanceId, parentIdentity.instanceId);
    assert.notEqual(profileOut.identity.instanceId, parentIdentity.instanceId);
    assert.notEqual(desktopOut.identity.instanceId, profileOut.identity.instanceId);
    assert.notEqual(independentOut.identity.instanceId, desktopOut.identity.instanceId);
    assert.equal(desktopOut.identity.surface, 'desktop');
    assert.equal(profileOut.identity.surface, 'web');
    assert.equal(desktopOut.identity.channelId, desktopOut.diag.channelId);
    assert.match(profileOut.diag.channelId, /^ch-[0-9a-f]{20}$/);
    assert.notEqual(profileOut.diag.channelId, desktopOut.diag.channelId);
    assert.match(independentOut.diag.channelId, /^ch-[0-9a-f]{20}$/);

    const sharedSource = resolveSessionStorageSource({ sessionStorePath: sharedStore });
    const privateSource = resolveSessionStorageSource({ sessionStorePath: privateStore });
    const sharedTurnKey = logicalTurnKey(sharedSource.storageSourceId, sharedInput);
    const privateTurnKey = logicalTurnKey(privateSource.storageSourceId, sharedInput);
    const sharedSessionKey = logicalSessionKey(sharedSource.storageSourceId, 'S1');
    const privateSessionKey = logicalSessionKey(privateSource.storageSourceId, 'S1');
    assert.notEqual(sharedSource.storageSourceId, privateSource.storageSourceId);
    assert.notEqual(sharedTurnKey, privateTurnKey);
    assert.notEqual(sharedSessionKey, privateSessionKey);
    assert.equal(desktopOut.diag.storageSourceId, sharedSource.storageSourceId);
    assert.equal(profileOut.diag.storageSourceId, sharedSource.storageSourceId);
    assert.equal(independentOut.diag.storageSourceId, privateSource.storageSourceId);
    assert.equal(desktopOut.diag.logicalTurnKey, sharedTurnKey);
    assert.equal(profileOut.diag.logicalTurnKey, sharedTurnKey);
    assert.equal(independentOut.diag.logicalTurnKey, privateTurnKey);
    assert.equal(desktopOut.diag.logicalSessionKey, sharedSessionKey);
    assert.equal(profileOut.diag.logicalSessionKey, sharedSessionKey);
    assert.equal(independentOut.diag.logicalSessionKey, privateSessionKey);

    const sharedResults = [
      ...webResults.map((result, index) => ({ entry: 'web-' + webTabs[index], result })),
      ...desktopOut.results.map((result) => ({ entry: 'desktop', result })),
      ...profileOut.results.map((result) => ({ entry: 'profile', result })),
    ];
    assert.equal(sharedResults.length, 6);
    for (const { result } of sharedResults) {
      assert.equal(result.storageSourceId, sharedSource.storageSourceId);
      assert.equal(result.logicalSessionKey, sharedSessionKey);
      assert.equal(result.logicalTurnKey, sharedTurnKey);
      assert.equal(result.delivered, !result.deduplicated);
      assert.equal(result.slotsConsumed, result.delivered ? 1 : 0);
    }
    for (const result of webResults) assert.equal(result.instanceId, parentIdentity.instanceId);
    for (const result of desktopOut.results) { assert.equal(result.instanceId, desktopOut.identity.instanceId); assert.equal(result.channelId, desktopOut.diag.channelId); }
    for (const result of profileOut.results) { assert.equal(result.instanceId, profileOut.identity.instanceId); assert.equal(result.channelId, profileOut.diag.channelId); }
    assert.notEqual(webResults[0].channelId, webResults[1].channelId);
    assert.equal(sharedResults.filter(({ result }) => result.delivered).length, 1);
    assert.equal(sharedResults.reduce((sum, { result }) => sum + result.slotsConsumed, 0), 1);

    const privateResults = independentOut.results;
    assert.equal(privateResults.length, 2);
    for (const result of privateResults) {
      assert.equal(result.storageSourceId, privateSource.storageSourceId);
      assert.equal(result.logicalSessionKey, privateSessionKey);
      assert.equal(result.logicalTurnKey, privateTurnKey);
      assert.equal(result.instanceId, independentOut.identity.instanceId);
      assert.equal(result.delivered, !result.deduplicated);
    }
    assert.equal(privateResults.filter((result) => result.delivered).length, 1);
    assert.equal(privateResults.reduce((sum, result) => sum + result.slotsConsumed, 0), 1);

    const logLines = readFileSync(logFile, 'utf8').split(NL).filter((line) => line.trim().length > 0).map((line) => JSON.parse(line));
    const sharedLines = logLines.filter((line) => line.label.startsWith('web-') || line.label === 'desktop' || line.label === 'profile');
    const privateLines = logLines.filter((line) => line.label === 'independent');
    assert.equal(sharedLines.length, 1, 'shared S1 logical turn must be physically delivered exactly once across processes');
    assert.equal(privateLines.length, 1);
    assert.equal(sharedLines[0].logicalTurnKey, sharedTurnKey);
    assert.equal(privateLines[0].logicalTurnKey, privateTurnKey);
    assert.notEqual(sharedLines[0].storageSourceId, privateLines[0].storageSourceId);

    const freshStore = createStateStore({ stateRoot });
    const sharedRecord = await freshStore.l2Store.getLogicalTurn({ scopeId: 'alpha', storageSourceId: sharedSource.storageSourceId, sessionId: 'S1', contextEpoch: 1, turnId: 'turn-race' });
    const privateRecord = await freshStore.l2Store.getLogicalTurn({ scopeId: 'alpha', storageSourceId: privateSource.storageSourceId, sessionId: 'S1', contextEpoch: 1, turnId: 'turn-race' });
    assert.equal(sharedRecord.logicalTurnKey, sharedTurnKey);
    assert.equal(privateRecord.logicalTurnKey, privateTurnKey);
    assert.equal(sharedRecord.instanceId, sharedLines[0].instanceId);
    assert.equal(sharedRecord.channelId, sharedLines[0].channelId);
    assert.equal(privateRecord.instanceId, privateLines[0].instanceId);
    assert.equal(await freshStore.l2Store.logicalTurnSlots('alpha', sharedSource.storageSourceId), 1);
    assert.equal(await freshStore.l2Store.logicalTurnSlots('alpha', privateSource.storageSourceId), 1);

    const ledgerFile = path.join(stateRoot, 'l2', Buffer.from('alpha', 'utf8').toString('hex') + '.json');
    const ledgerText = readFileSync(ledgerFile, 'utf8');
    const allOutputText = JSON.stringify(sharedResults) + JSON.stringify(actorOutputs) + JSON.stringify(sharedLines) + JSON.stringify(privateLines);
    for (const secret of [root, sharedStore, privateStore, 'RealSessions', 'OtherSessions']) {
      assert.equal(allOutputText.toLowerCase().includes(secret.toLowerCase()), false, 'leaked in diagnostics: ' + secret);
      assert.equal(ledgerText.toLowerCase().includes(secret.toLowerCase()), false, 'leaked in ledger: ' + secret);
    }
    assert.equal(ledgerText.includes('turn-race'), false);
    assert.equal(ledgerText.includes('"S1"'), false);
  } finally {
    for (const actor of actors) {
      try { if (actor.handle.child.exitCode === null) actor.handle.child.kill(); } catch {}
    }
    cleanup(root);
  }
});

test('T19 turn-snapshot：storageSourceId 隔离同名会话的冻结视图与 Spark 防重，显式来源优先于 storeId，旧 storeId 路径不变', async () => {
  const store = createTurnSnapshotStore();
  const srcA = 'ss-' + 'a'.repeat(24);
  const srcB = 'ss-' + 'b'.repeat(24);
  store.onSessionEvent({ type: 'turn/start', sessionId: 'S1', storageSourceId: srcA, turn: 1 });
  store.onSessionEvent({ type: 'turn/start', sessionId: 'S1', storageSourceId: srcB, turn: 1 });
  const evA = store.resolveTurnEvidence({ sessionId: 'S1', storageSourceId: srcA, context: { turn: 1 }, recordMissing: false });
  const evB = store.resolveTurnEvidence({ sessionId: 'S1', storageSourceId: srcB, context: { turn: 1 }, recordMissing: false });
  assert.equal(evA.turnId, 'turn:1');
  assert.equal(evB.turnId, 'turn:1');
  assert.equal(evA.source, 'host-turn-seq');
  assert.equal(evA.freezeEligible, true);
  assert.equal(store.diagnostics().activeSessions, 2);

  const viewA1 = await store.getOrFreezePromptView({ sessionId: 'S1', storageSourceId: srcA, turnEvidence: evA, scopeId: 'alpha', authEpoch: 1, compute: async () => 'VIEW-A1' });
  assert.equal(viewA1.hit, false);
  assert.equal(viewA1.frozen, true);
  assert.equal(viewA1.view, 'VIEW-A1');
  const viewB1 = await store.getOrFreezePromptView({ sessionId: 'S1', storageSourceId: srcB, turnEvidence: evB, scopeId: 'alpha', authEpoch: 1, compute: async () => 'VIEW-B1' });
  assert.equal(viewB1.hit, false, 'storageSourceId B must not hit storageSourceId A frozen view');
  assert.equal(viewB1.frozen, true);
  assert.equal(viewB1.view, 'VIEW-B1');
  const viewA2 = await store.getOrFreezePromptView({ sessionId: 'S1', storageSourceId: srcA, turnEvidence: evA, scopeId: 'alpha', authEpoch: 1, compute: async () => { throw new Error('should hit frozen A'); } });
  assert.equal(viewA2.hit, true);
  assert.equal(viewA2.view, 'VIEW-A1');
  const viewB2 = await store.getOrFreezePromptView({ sessionId: 'S1', storageSourceId: srcB, turnEvidence: evB, scopeId: 'alpha', authEpoch: 1, compute: async () => { throw new Error('should hit frozen B'); } });
  assert.equal(viewB2.hit, true);
  assert.equal(viewB2.view, 'VIEW-B1');
  assert.equal(store.diagnostics().hits, 2);
  assert.equal(store.diagnostics().misses, 2);

  const spark = { id: 'sp-1', scopeId: 'alpha', key: 'r1', revision: 1 };
  assert.equal(store.markSparksDelivered({ sessionId: 'S1', storageSourceId: srcA, turnEvidence: evA, sparks: [spark] }), 1);
  assert.deepEqual(store.filterUndeliveredSparks({ sessionId: 'S1', storageSourceId: srcA, turnEvidence: evA, sparks: [spark] }), []);
  assert.equal(store.filterUndeliveredSparks({ sessionId: 'S1', storageSourceId: srcB, turnEvidence: evB, sparks: [spark] }).length, 1);
  assert.equal(store.markSparksDelivered({ sessionId: 'S1', storageSourceId: srcB, turnEvidence: evB, sparks: [spark] }), 1);
  assert.deepEqual(store.filterUndeliveredSparks({ sessionId: 'S1', storageSourceId: srcB, turnEvidence: evB, sparks: [spark] }), []);
  assert.equal(store.diagnostics().sparkDedupSkips, 2);

  assert.equal(store.invalidateSession({ sessionId: 'S1', storageSourceId: srcA }), true);
  const freshSpark = { id: 'sp-2', scopeId: 'alpha', key: 'r2', revision: 1 };
  assert.equal(store.filterUndeliveredSparks({ sessionId: 'S1', storageSourceId: srcA, turnEvidence: evA, sparks: [freshSpark] }).length, 1);
  const viewB3 = await store.getOrFreezePromptView({ sessionId: 'S1', storageSourceId: srcB, turnEvidence: evB, scopeId: 'alpha', authEpoch: 1, compute: async () => { throw new Error('B frozen view must survive A invalidation'); } });
  assert.equal(viewB3.hit, true);
  assert.equal(viewB3.view, 'VIEW-B1');
  const viewA3 = await store.getOrFreezePromptView({ sessionId: 'S1', storageSourceId: srcA, turnEvidence: evA, scopeId: 'alpha', authEpoch: 1, compute: async () => 'VIEW-A2' });
  assert.equal(viewA3.hit, false);
  assert.equal(viewA3.frozen, true);
  assert.equal(viewA3.view, 'VIEW-A2');

  const store2 = createTurnSnapshotStore();
  store2.onSessionEvent({ type: 'turn/start', sessionId: 'S2', storeId: 'legacy-store', turn: 3 }, { storageSourceId: srcA });
  const evX = store2.resolveTurnEvidence({ sessionId: 'S2', storageSourceId: srcA, storeId: 'legacy-store', context: { turn: 3 }, recordMissing: false });
  assert.equal(evX.turnId, 'turn:3');
  const first = await store2.getOrFreezePromptView({ sessionId: 'S2', storageSourceId: srcA, storeId: 'legacy-store', turnEvidence: evX, scopeId: 'alpha', authEpoch: 1, compute: async () => 'X-VIEW' });
  assert.equal(first.hit, false);
  assert.equal(first.frozen, true);
  const second = await store2.getOrFreezePromptView({ sessionId: 'S2', storageSourceId: srcA, storeId: 'legacy-store', turnEvidence: evX, scopeId: 'alpha', authEpoch: 1, compute: async () => { throw new Error('should hit namespace srcA'); } });
  assert.equal(second.hit, true);
  assert.equal(second.view, 'X-VIEW');
  const otherStoreView = await store2.getOrFreezePromptView({ sessionId: 'S2', storageSourceId: srcB, storeId: 'legacy-store', turnEvidence: evX, scopeId: 'alpha', authEpoch: 1, compute: async () => 'Y-VIEW' });
  assert.equal(otherStoreView.hit, false);
  assert.equal(otherStoreView.view, 'Y-VIEW');
  const legacyView = await store2.getOrFreezePromptView({ sessionId: 'S2', storeId: 'legacy-store', turnEvidence: evX, scopeId: 'alpha', authEpoch: 1, compute: async () => 'LEGACY-VIEW' });
  assert.equal(legacyView.hit, false);
  assert.equal(legacyView.view, 'LEGACY-VIEW');
  assert.equal(store2.diagnostics().activeSessions, 3);

  const store3 = createTurnSnapshotStore();
  store3.onSessionEvent({ type: 'turn/start', sessionId: 'S3', storageSourceId: srcA, turn: 1 });
  const evS3 = store3.resolveTurnEvidence({ sessionId: 'S3', storageSourceId: srcA, context: { turn: 1 }, recordMissing: false });
  const s3a = await store3.getOrFreezePromptView({ sessionId: 'S3', storageSourceId: srcA, turnEvidence: evS3, scopeId: 'alpha', authEpoch: 1, compute: async () => 'S3-A' });
  const s3b = await store3.getOrFreezePromptView({ sessionId: 'S3', storageSourceId: srcA, turnEvidence: evS3, scopeId: 'alpha', authEpoch: 1, compute: async () => { throw new Error('should hit S3 A'); } });
  assert.equal(s3a.hit, false);
  assert.equal(s3b.hit, true);
  assert.equal(s3b.view, 'S3-A');

  const store4 = createTurnSnapshotStore();
  store4.onSessionEvent({ type: 'turn/start', sessionId: 'S9', storeId: 'st-1', turn: 1 });
  const evLegacy = store4.resolveTurnEvidence({ sessionId: 'S9', storeId: 'st-1', context: { turn: 1 }, recordMissing: false });
  const l1 = await store4.getOrFreezePromptView({ sessionId: 'S9', storeId: 'st-1', turnEvidence: evLegacy, scopeId: 'alpha', authEpoch: 1, compute: async () => 'LEGACY-1' });
  const l2 = await store4.getOrFreezePromptView({ sessionId: 'S9', storeId: 'st-1', turnEvidence: evLegacy, scopeId: 'alpha', authEpoch: 1, compute: async () => { throw new Error('legacy frozen view should hit'); } });
  assert.equal(l1.hit, false);
  assert.equal(l2.hit, true);
  assert.equal(l2.view, 'LEGACY-1');
  const l3 = await store4.getOrFreezePromptView({ sessionId: 'S9', storeId: 'st-2', turnEvidence: evLegacy, scopeId: 'alpha', authEpoch: 1, compute: async () => 'LEGACY-2' });
  assert.equal(l3.hit, false);
  assert.equal(store4.diagnostics().activeSessions, 2);
});


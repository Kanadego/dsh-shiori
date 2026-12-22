// 0.7-03 T10 transaction receipts, lost receipt replay, refresh separation and revocation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig } from '../../src/core/index.mjs';
import { createShioriService } from '../../src/service/index.mjs';
import { createTxReceiptStore, TX_RECEIPT_STATUSES, isCommittedReceiptStatus } from '../../src/service/tx-receipt.mjs';
import { createEditBaselineTracker } from '../../src/host/edit-baseline.mjs';
import { createPersonaAdapter } from '../../src/plugin/persona.mjs';
const config = validateConfig({});
const fixedNow = () => new Date('2026-12-22T09:00:00.000Z');
async function mkRoot(t, prefix = 'shiori07-tx-') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith(prefix));
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}
const coreWrite = (operationId, text, expectedRevision) => ({ operationId, changes: [{ kind: 'core', text, expectedRevision }] });
const txService = (root, extra = {}) => createShioriService({ root, activeScopeId: 'amber', config, now: fixedNow, txMode: true, ...extra });

test('tx receipt store persists scoped records and authorizes before reading or listing', async (t) => {
  const root = await mkRoot(t);
  assert.ok(TX_RECEIPT_STATUSES.includes('committed_refresh_failed'));
  assert.equal(TX_RECEIPT_STATUSES.length, 5);
  assert.equal(isCommittedReceiptStatus('committed'), true);
  assert.equal(isCommittedReceiptStatus('unchanged'), true);
  assert.equal(isCommittedReceiptStatus('committed_refresh_failed'), true);
  assert.equal(isCommittedReceiptStatus('conflict'), false);
  assert.equal(isCommittedReceiptStatus('rejected'), false);
  const calls = [];
  let allowed = true;
  const store = createTxReceiptStore({
    dir: path.join(root, 'receipts'), scopeId: 'amber', now: fixedNow,
    authorize: (ctx) => { calls.push({ action: ctx.action, operationId: ctx.operationId, scopeId: ctx.scopeId }); return allowed; },
  });
  const record = {
    version: 1, operationId: 'receipt-op-1', scopeId: 'amber', requestHash: 'hash-1', status: 'committed',
    committed: true, result: { status: 'committed', changes: [{ kind: 'core', secret: 'top-secret-body' }] },
    error: null, refresh: { required: false, ok: true, attempts: 0 }, baseline: [{ target: 'core' }], dependencies: [],
  };
  const stored = await store.put(record);
  assert.equal(stored.operationId, 'receipt-op-1');
  const file = store.receiptPath('receipt-op-1');
  assert.ok(file.startsWith(path.join(root, 'receipts', Buffer.from('amber').toString('base64url'), 'receipts')));
  assert.equal(await fs.stat(file).then(() => true), true);
  assert.match(await fs.readFile(file, 'utf8'), /top-secret-body/);
  await assert.rejects(() => store.put({ ...record, operationId: 'bad-status', status: 'mystery' }), { name: 'TypeError' });
  await assert.rejects(() => store.put({ ...record, scopeId: 'other' }), { code: 'INVALID_INPUT' });
  const got = await store.get('receipt-op-1');
  assert.deepEqual(got.result, record.result);
  got.result.changes[0].secret = 'mutated-caller-copy';
  const gotAgain = await store.get('receipt-op-1');
  assert.equal(gotAgain.result.changes[0].secret, 'top-secret-body');
  assert.equal((await store.list()).length, 1);
  assert.equal(calls.at(-2).action, 'receipt.read');
  assert.equal(calls.at(-2).operationId, 'receipt-op-1');
  assert.equal(calls.at(-1).action, 'receipt.list');
  allowed = false;
  for (const fn of [() => store.get('receipt-op-1'), () => store.list()]) {
    await assert.rejects(fn, (error) => {
      assert.equal(error.code, 'UNAUTHORIZED');
      assert.equal(error.message.includes('top-secret-body'), false);
      assert.equal(JSON.stringify(error.details).includes('top-secret-body'), false);
      return true;
    });
  }
  // bindingPolicy.authorize 接口：拒绝时同样默认不读出内容
  const policyCalls = [];
  const policyStore = createTxReceiptStore({ dir: path.join(root, 'policy-receipts'), scopeId: 'amber', now: fixedNow });
  await policyStore.put({ ...record, operationId: 'policy-op' });
  const policy = { authorize: async (ctx, request) => { policyCalls.push({ ctx, request }); return { allowed: false, reason: 'revoked' }; } };
  await assert.rejects(() => policyStore.get('policy-op', { bindingPolicy: policy, policyCtx: { actor: 'a' }, expectedEpoch: 7 }), (error) => {
    assert.equal(error.code, 'UNAUTHORIZED');
    assert.equal(error.message.includes('top-secret-body'), false);
    return true;
  });
  assert.equal(policyCalls.length, 1);
  assert.equal(policyCalls[0].request.resource.kind, 'receipt');
  assert.equal(policyCalls[0].request.resource.visibility, 'private');
  assert.equal(policyCalls[0].request.expectedEpoch, 7);
  await assert.rejects(() => policyStore.get('policy-op', { bindingPolicy: {} }), { code: 'UNAUTHORIZED' });
});

test('tx memory commit persists receipt, replays same args once, rejects different args and recovers lost receipt', async (t) => {
  const root = await mkRoot(t);
  const receipts = createTxReceiptStore({ dir: path.join(root, '.tx-receipts'), scopeId: 'amber', now: fixedNow });
  let refreshCalls = 0;
  const refreshed = [];
  const service = await txService(root, { txReceipts: receipts, refresh: async (args) => { refreshCalls += 1; refreshed.push(args); } });
  await service.mutate(coreWrite('seed-tx', 'base core', null));
  refreshCalls = 0;
  refreshed.length = 0;
  const read = await service.readCore();
  const first = await service.mutate(coreWrite('tx-op-1', 'A body', read.revision));
  assert.equal(first.status, 'committed');
  assert.equal(first.committed, true);
  assert.equal(first.refresh.required, true);
  assert.equal(first.refresh.ok, true);
  assert.equal(first.refresh.attempts, 1);
  assert.equal(refreshCalls, 1);
  const afterFirst = await service.readCore();
  assert.equal(afterFirst.text, 'A body');
  const revA = afterFirst.revision;
  const receipt1 = await service.queryReceipt('tx-op-1');
  assert.equal(receipt1.status, 'committed');
  assert.equal(receipt1.committed, true);
  assert.match(receipt1.result.changes[0].afterRevision, /^[0-9a-f]{64}$/);
  const rawA = receipt1.result.changes[0].afterRevision;
  assert.equal(receipt1.baseline[0].target, 'core');
  assert.equal(receipt1.dependencies[0].target, 'core');
  assert.equal(receipt1.dependencies[0].currentRevision, receipt1.dependencies[0].baseRevision);
  assert.equal(receipt1.dependencies[0].changed, false);
  assert.notEqual(receipt1.dependencies[0].baseRevision, rawA);
  const again = await service.mutate(coreWrite('tx-op-1', 'A body', read.revision));
  assert.equal(again.status, 'unchanged');
  assert.equal(again.committed, true);
  assert.equal(again.replayed, true);
  assert.equal(refreshCalls, 1);
  assert.equal((await service.readCore()).text, 'A body');
  assert.equal((await service.readCore()).revision, revA);
  await assert.rejects(() => service.mutate(coreWrite('tx-op-1', 'different args', read.revision)), { code: 'REVISION_CONFLICT' });
  assert.equal((await service.readCore()).text, 'A body');
  assert.equal((await service.readCore()).revision, revA);
  assert.equal(refreshCalls, 1);
  const preserved = await service.queryReceipt('tx-op-1');
  assert.equal(preserved.status, 'committed');
  assert.equal(preserved.result.changes[0].afterRevision, rawA);
  // 故意丢回执文件，保留 effect marker；重放不得重复正文/版本/副作用
  await fs.rm(receipts.receiptPath('tx-op-1'));
  assert.equal(await receipts.get('tx-op-1'), null);
  const recovered = await service.mutate(coreWrite('tx-op-1', 'A body', read.revision));
  assert.equal(recovered.status, 'unchanged');
  assert.equal(recovered.committed, true);
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.refresh.ok, true);
  assert.equal(refreshCalls, 1);
  assert.equal(refreshed.length, 1);
  assert.equal((await service.readCore()).text, 'A body');
  assert.equal((await service.readCore()).revision, revA);
  const rebuilt = await service.queryReceipt('tx-op-1');
  assert.ok(rebuilt);
  assert.equal(rebuilt.status, 'committed');
  assert.equal(rebuilt.refresh.attempts, 1);
  assert.equal(rebuilt.result.changes[0].afterRevision, rawA);
  assert.equal((await receipts.readEffectRaw('tx-op-1')).state, 'done');
  // 丢回执后同号异参仍拒绝
  await assert.rejects(() => service.mutate(coreWrite('tx-op-1', 'different after loss', read.revision)), { code: 'REVISION_CONFLICT' });
  assert.equal((await service.readCore()).text, 'A body');
});

test('refresh failure is reported separately from commit and explicit retry does not resubmit', async (t) => {
  const root = await mkRoot(t);
  const receipts = createTxReceiptStore({ dir: path.join(root, '.tx-receipts'), scopeId: 'amber', now: fixedNow });
  let refreshCalls = 0;
  let failRefresh = false;
  const payloads = [];
  const service = await txService(root, { txReceipts: receipts, refresh: async (args) => {
    refreshCalls += 1;
    payloads.push(args);
    if (failRefresh) { const e = new Error('projection refresh down'); e.code = 'REFRESH_DOWN'; throw e; }
  } });
  await service.mutate(coreWrite('seed-refresh', 'seed', null));
  refreshCalls = 0;
  payloads.length = 0;
  failRefresh = true;
  const read = await service.readCore();
  const failed = await service.mutate(coreWrite('tx-op-refresh', 'committed despite refresh fail', read.revision));
  assert.equal(failed.status, 'committed_refresh_failed');
  assert.equal(failed.committed, true);
  assert.equal(failed.refresh.required, true);
  assert.equal(failed.refresh.ok, false);
  assert.equal(failed.refresh.attempts, 1);
  assert.equal(failed.error.code, 'REFRESH_DOWN');
  assert.equal(refreshCalls, 1);
  const afterCommit = await service.readCore();
  assert.equal(afterCommit.text, 'committed despite refresh fail');
  const committedRev = afterCommit.revision;
  const stored = await service.queryReceipt('tx-op-refresh');
  assert.equal(stored.status, 'committed_refresh_failed');
  assert.equal(stored.committed, true);
  assert.match(stored.result.changes[0].afterRevision, /^[0-9a-f]{64}$/);
  const storedRaw = stored.result.changes[0].afterRevision;
  assert.equal(stored.error.code, 'REFRESH_DOWN');
  assert.equal(stored.refresh.ok, false);
  assert.equal((await receipts.readRaw('tx-op-refresh')).status, 'committed_refresh_failed');
  // 同号同参重放：仍报告已提交但刷新失败，不自动重试刷新也不重复提交
  const replay = await service.mutate(coreWrite('tx-op-refresh', 'committed despite refresh fail', read.revision));
  assert.equal(replay.status, 'committed_refresh_failed');
  assert.equal(replay.committed, true);
  assert.equal(replay.refresh.ok, false);
  assert.equal(refreshCalls, 1);
  assert.equal((await service.readCore()).revision, committedRev);
  // 刷新恢复后显式补刷新：不再提交，只重跑投影刷新
  failRefresh = false;
  const retried = await service.retryRefresh('tx-op-refresh');
  assert.equal(retried.status, 'committed');
  assert.equal(retried.committed, true);
  assert.equal(retried.refresh.ok, true);
  assert.equal(retried.refresh.attempts, 2);
  assert.equal(retried.error, null);
  assert.equal(refreshCalls, 2);
  assert.equal(payloads[1].resultRecord.operationId, 'tx-op-refresh');
  assert.equal(payloads[1].result.changes[0].afterRevision, storedRaw);
  assert.equal((await service.readCore()).text, 'committed despite refresh fail');
  assert.equal((await service.readCore()).revision, committedRev);
  const retriedAgain = await service.retryRefresh('tx-op-refresh');
  assert.equal(retriedAgain.status, 'committed');
  assert.equal(refreshCalls, 2);
  assert.equal((await service.queryReceipt('tx-op-refresh')).status, 'committed');
  const afterRetryReplay = await service.mutate(coreWrite('tx-op-refresh', 'committed despite refresh fail', read.revision));
  assert.equal(afterRetryReplay.status, 'unchanged');
  assert.equal(afterRetryReplay.committed, true);
  assert.equal(refreshCalls, 2);
  assert.equal((await service.readCore()).revision, committedRev);
});

test('revocation rejects receipt query, replay and refresh without leaking committed content', async (t) => {
  const root = await mkRoot(t);
  let allowed = true;
  const authCalls = [];
  const receipts = createTxReceiptStore({
    dir: path.join(root, '.tx-receipts'), scopeId: 'amber', now: fixedNow,
    authorize: (ctx) => { authCalls.push({ action: ctx.action, operationId: ctx.operationId }); return allowed; },
  });
  let refreshCalls = 0;
  const service = await txService(root, { txReceipts: receipts, refresh: async () => { refreshCalls += 1; } });
  await service.mutate(coreWrite('seed-revoke', 'seed revoke', null));
  const read = await service.readCore();
  await service.mutate(coreWrite('tx-secret-op', 'top-secret-body', read.revision));
  refreshCalls = 0;
  const firstSecretReceipt = await service.queryReceipt('tx-secret-op');
  assert.match(firstSecretReceipt.result.changes[0].afterRevision, /^[0-9a-f]{64}$/);
  allowed = false;
  for (const fn of [
    () => service.queryReceipt('tx-secret-op'),
    () => service.readReceipt('tx-secret-op'),
    () => service.listReceipts(),
    () => service.retryRefresh('tx-secret-op'),
    () => service.mutate(coreWrite('tx-secret-op', 'top-secret-body', read.revision)),
  ]) {
    await assert.rejects(fn, (error) => {
      assert.equal(error.code, 'UNAUTHORIZED');
      assert.equal(error.message.includes('top-secret-body'), false);
      assert.equal(JSON.stringify(error.details ?? {}).includes('top-secret-body'), false);
      return true;
    });
  }
  assert.equal(refreshCalls, 0);
  assert.equal((await service.readCore()).text, 'top-secret-body');
  assert.ok(authCalls.some((call) => call.action === 'receipt.read' && call.operationId === 'tx-secret-op'));
  allowed = true;
  const visibleAgain = await service.queryReceipt('tx-secret-op');
  assert.equal(visibleAgain.status, 'committed');
  assert.equal(visibleAgain.result.changes[0].afterRevision, firstSecretReceipt.result.changes[0].afterRevision);
});

test('two services share physical library, commit different targets concurrently and stale replay cannot wipe B', async (t) => {
  const root = await mkRoot(t);
  const tracker = createEditBaselineTracker({ now: fixedNow });
  const serviceA = await txService(root, { editBaselineTracker: tracker });
  const serviceB = await txService(root, { editBaselineTracker: tracker });
  for (const key of ['alpha', 'beta']) {
    await serviceA.mutate({ operationId: 'seed-' + key, changes: [{ kind: 'topic', key, expectedRevision: null, text: key + ' base', topic: { title: key, summary: key + ' summary', updated: '2026-12-01T00:00:00.000Z' } }] });
  }
  // 两个会话各自读取并捕获对应专题基准
  const readA = await serviceA.readTopic('alpha', { actor: 'worker-a', sessionId: 'sess-a' });
  const readB = await serviceB.readTopic('beta', { actor: 'worker-b', sessionId: 'sess-b' });
  const [resA, resB] = await Promise.all([
    serviceA.mutate({ operationId: 'concurrent-alpha', editor: { actor: 'worker-a', sessionId: 'sess-a' }, editBaseline: { source: 'session', actor: 'worker-a', sessionId: 'sess-a', target: 'topic:alpha' }, changes: [{ kind: 'topic', key: 'alpha', text: 'alpha from A', expectedRevision: readA.revision, topic: {} }] }),
    serviceB.mutate({ operationId: 'concurrent-beta', editor: { actor: 'worker-b', sessionId: 'sess-b' }, editBaseline: { source: 'session', actor: 'worker-b', sessionId: 'sess-b', target: 'topic:beta' }, changes: [{ kind: 'topic', key: 'beta', text: 'beta from B', expectedRevision: readB.revision, topic: {} }] }),
  ]);
  assert.equal(resA.status, 'committed');
  assert.equal(resB.status, 'committed');
  assert.equal((await serviceA.readTopic('alpha')).body, 'alpha from A');
  assert.equal((await serviceA.readTopic('beta')).body, 'beta from B');
  // 同号同参重放不重复写
  const revAlpha = (await serviceA.readTopic('alpha')).revision;
  const revBeta = (await serviceA.readTopic('beta')).revision;
  assert.equal((await serviceA.mutate({ operationId: 'concurrent-alpha', changes: [{ kind: 'topic', key: 'alpha', text: 'alpha from A', expectedRevision: readA.revision, topic: {} }] })).status, 'unchanged');
  assert.equal((await serviceA.readTopic('alpha')).revision, revAlpha);
  assert.equal((await serviceA.readTopic('beta')).revision, revBeta);
  // alpha 旧基准全文过期：B 写过期后旧全文重放被拒，beta 保留
  const alphaReadOld = await serviceA.readTopic('alpha');
  const alphaB = await serviceB.readTopic('alpha');
  await serviceB.mutate({ operationId: 'writer-b-alpha', changes: [{ kind: 'topic', key: 'alpha', text: 'alpha from B', expectedRevision: alphaB.revision, topic: {} }] });
  await assert.rejects(() => serviceA.mutate({ operationId: 'stale-alpha', changes: [{ kind: 'topic', key: 'alpha', text: 'old A full text', expectedRevision: alphaReadOld.revision, topic: {} }] }), (error) => {
    assert.equal(error.code, 'REVISION_CONFLICT');
    assert.ok(error.details.currentRevision);
    assert.ok(error.details.baseline);
    assert.ok(Array.isArray(error.details.dependencies));
    return true;
  });
  assert.equal((await serviceA.readTopic('alpha')).body, 'alpha from B');
  assert.equal((await serviceA.readTopic('beta')).body, 'beta from B');
  // 缺基准同号新操作直接拒绝且不落盘
  await assert.rejects(() => serviceA.mutate({ operationId: 'missing-base-alpha', changes: [{ kind: 'topic', key: 'alpha', text: 'blind write' }] }), { code: 'BASELINE_REQUIRED' });
  assert.equal((await serviceA.readTopic('alpha')).body, 'alpha from B');
});

test('factory-level receipt authorization cannot be overridden by per-call access', async (t) => {
  const root = await mkRoot(t);
  const secret = 'leak-check-payload';
  const baseRecord = {
    version: 1, scopeId: 'amber', requestHash: 'hash-factory', status: 'committed',
    committed: true, result: { status: 'committed', changes: [{ kind: 'core', afterRevision: 'raw', secret }] },
    error: null, refresh: { required: false, ok: true, attempts: 0 }, baseline: [{ target: 'core' }], dependencies: [],
  };
  const leaks = (error) => {
    assert.equal(error.code, 'UNAUTHORIZED');
    assert.equal(error.message.includes(secret), false);
    assert.equal(JSON.stringify(error.details ?? {}).includes(secret), false);
    return true;
  };
  // tx-receipt store 工厂 authorize 必须永远先跑，nested access.authorizeReceipt 不能绕过。
  let accessCalls = 0;
  const deniedStore = createTxReceiptStore({
    dir: path.join(root, 'denied-store'), scopeId: 'amber', now: fixedNow, authorize: () => false,
  });
  await deniedStore.put({ ...baseRecord, operationId: 'denied-op' });
  await assert.rejects(() => deniedStore.authorize({
    action: 'receipt.read', operationId: 'denied-op',
    access: { authorizeReceipt: () => { accessCalls += 1; return true; } },
  }), leaks);
  assert.equal(accessCalls, 0);

  // store 工厂 bindingPolicy + policyCtx + expectedEpoch 不得被单次 access 覆盖。
  const observed = [];
  let overrideCalls = 0;
  const revokedPolicy = {
    authorize: async (ctx, request) => { observed.push({ ctx, request }); return { allowed: false, reason: 'revoked' }; },
  };
  const policyStore = createTxReceiptStore({
    dir: path.join(root, 'policy-store'), scopeId: 'amber', now: fixedNow,
    bindingPolicy: revokedPolicy, policyCtx: { role: 'factory' }, expectedEpoch: 3,
  });
  await policyStore.put({ ...baseRecord, operationId: 'policy-op' });
  const allowPolicy = { authorize: async () => { overrideCalls += 1; return { allowed: true }; } };
  await assert.rejects(() => policyStore.get('policy-op', {
    bindingPolicy: allowPolicy, policyCtx: { role: 'caller' }, expectedEpoch: 99,
  }), leaks);
  assert.equal(overrideCalls, 0);
  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0].ctx, { role: 'factory' });
  assert.equal(observed[0].request.expectedEpoch, 3);
  assert.equal(observed[0].request.resource.key, 'policy-op');

  let factoryContextSeen = null;
  let methodOverrideCalls = 0;
  const revokedMethod = {
    authorizeReceipt: async (ctx) => { factoryContextSeen = ctx; return { allowed: false, reason: 'revoked' }; },
  };
  const methodStore = createTxReceiptStore({
    dir: path.join(root, 'method-store'), scopeId: 'amber', now: fixedNow,
    bindingPolicy: revokedMethod, policyCtx: { role: 'factory' }, expectedEpoch: 5,
  });
  await methodStore.put({ ...baseRecord, operationId: 'method-op' });
  await assert.rejects(() => methodStore.get('method-op', {
    bindingPolicy: { authorizeReceipt: async () => { methodOverrideCalls += 1; return { allowed: true }; } },
    policyCtx: { role: 'caller' }, expectedEpoch: 99,
  }), leaks);
  assert.equal(methodOverrideCalls, 0);
  assert.deepEqual(factoryContextSeen.policyCtx, { role: 'factory' });
  assert.equal(factoryContextSeen.expectedEpoch, 5);

  // service 工厂 authorizeReceipt 先跑，单次 access.callback 不得绕过。
  const serviceRoot = await mkRoot(t, 'shiori07-tx-factory-auth-');
  let factoryCalls = 0;
  let serviceOverrideCalls = 0;
  const deniedService = await txService(serviceRoot, {
    authorizeReceipt: () => { factoryCalls += 1; return false; },
  });
  await deniedService.mutate(coreWrite('seed-factory-auth', 'seed', null));
  const rev = (await deniedService.readCore()).revision;
  await deniedService.mutate(coreWrite('factory-auth-op', secret, rev));
  for (const fn of [
    () => deniedService.readReceipt('factory-auth-op', { authorizeReceipt: () => { serviceOverrideCalls += 1; return true; } }),
    () => deniedService.listReceipts({ authorizeReceipt: () => { serviceOverrideCalls += 1; return true; } }),
  ]) {
    await assert.rejects(fn, leaks);
  }
  assert.equal(serviceOverrideCalls, 0);
  assert.equal(factoryCalls, 2);

  // service 工厂 bindingPolicy 撤回后，即使单次 access 传 allowPolicy 也一律拒绝。
  const policyRoot = await mkRoot(t, 'shiori07-tx-factory-policy-');
  let policyAllowed = false;
  let allowCallCount = 0;
  const serviceSeen = [];
  const servicePolicy = {
    authorize: async (ctx, request) => {
      serviceSeen.push({ ctx, request });
      return { allowed: policyAllowed, reason: policyAllowed ? 'ok' : 'revoked' };
    },
  };
  const policyService = await txService(policyRoot, {
    bindingPolicy: servicePolicy, policyCtx: { role: 'factory' }, expectedEpoch: 42,
  });
  await policyService.mutate(coreWrite('seed-service-policy', 'seed', null));
  const policyRev = (await policyService.readCore()).revision;
  await policyService.mutate(coreWrite('service-policy-op', secret, policyRev));
  const allowServicePolicy = { authorize: async () => { allowCallCount += 1; return { allowed: true }; } };
  const override = { bindingPolicy: allowServicePolicy, policyCtx: { role: 'caller' }, expectedEpoch: 99 };
  for (const fn of [
    () => policyService.readReceipt('service-policy-op', override),
    () => policyService.listReceipts(override),
    () => policyService.retryRefresh('service-policy-op', override),
    () => policyService.mutate(coreWrite('service-policy-op', secret, policyRev)),
  ]) {
    await assert.rejects(fn, leaks);
  }
  assert.equal(allowCallCount, 0);
  assert.equal(serviceSeen.length, 4);
  for (const seen of serviceSeen) {
    assert.deepEqual(seen.ctx, { role: 'factory' });
    assert.equal(seen.request.expectedEpoch, 42);
  }
  assert.equal((await policyService.readCore()).text, secret);
  policyAllowed = true;
  const visible = await policyService.readReceipt('service-policy-op');
  assert.equal(visible.status, 'committed');
});

test('revoked replay of a lost receipt is denied without rebuilding receipt or refreshing', async (t) => {
  const root = await mkRoot(t);
  let allowed = true;
  let authCalls = 0;
  let refreshCalls = 0;
  const receipts = createTxReceiptStore({
    dir: path.join(root, '.tx-receipts'), scopeId: 'amber', now: fixedNow,
    authorize: (ctx) => {
      authCalls += 1;
      if (ctx.action === 'receipt.replay') return allowed;
      return true;
    },
  });
  const service = await txService(root, { txReceipts: receipts, refresh: async () => { refreshCalls += 1; } });
  await service.mutate(coreWrite('seed-r1-revoked', 'seed', null));
  const read = await service.readCore();
  await service.mutate(coreWrite('r1-revoked-op', 'r1 body', read.revision));
  refreshCalls = 0;
  const committedRevision = (await service.readCore()).revision;
  const receiptFile = receipts.receiptPath('r1-revoked-op');
  await fs.rm(receiptFile);
  allowed = false;
  const authBefore = authCalls;
  await assert.rejects(() => service.mutate(coreWrite('r1-revoked-op', 'r1 body', read.revision)), (error) => {
    assert.equal(error.code, 'UNAUTHORIZED');
    assert.equal(JSON.stringify(error.details ?? {}).includes('r1 body'), false);
    return true;
  });
  assert.ok(authCalls > authBefore);
  assert.equal(await fs.stat(receiptFile).then(() => true, () => false), false);
  assert.equal(refreshCalls, 0);
  assert.equal((await service.readCore()).text, 'r1 body');
  assert.equal((await service.readCore()).revision, committedRevision);
  // 恢复授权后重放：只重建回执，不重复提交/刷新。
  allowed = true;
  const replayed = await service.mutate(coreWrite('r1-revoked-op', 'r1 body', read.revision));
  assert.equal(replayed.status, 'unchanged');
  assert.equal(replayed.committed, true);
  assert.equal(refreshCalls, 0);
  assert.equal((await service.readCore()).revision, committedRevision);
  const rebuilt = await receipts.get('r1-revoked-op');
  assert.equal(rebuilt.status, 'committed');
  assert.match(rebuilt.result.changes[0].afterRevision, /^[0-9a-f]{64}$/);
});

test('concurrent different-payload retry never overwrites committed memory or persona receipts', async (t) => {
  // memory
  const root = await mkRoot(t);
  const actual = createTxReceiptStore({ dir: path.join(root, '.tx-receipts'), scopeId: 'amber', now: fixedNow });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let signalPreRead;
  const preRead = new Promise((resolve) => { signalPreRead = resolve; });
  let firstRead = true;
  const delayed = {
    ...actual,
    async readRaw(operationId) {
      if (operationId === 'race-memory' && firstRead) {
        firstRead = false;
        const snapshot = await actual.readRaw(operationId);
        signalPreRead();
        await gate;
        return snapshot;
      }
      return actual.readRaw(operationId);
    },
  };
  const serviceA = await txService(root, { txReceipts: actual });
  const serviceB = await txService(root, { txReceipts: delayed });
  await serviceA.mutate(coreWrite('seed-race-memory', 'seed race', null));
  const rev = (await serviceA.readCore()).revision;
  const bPending = serviceB.mutate(coreWrite('race-memory', 'payload B', rev)).then(
    (value) => ({ ok: true, value }), (error) => ({ ok: false, error }),
  );
  await preRead;
  const aResult = await serviceA.mutate(coreWrite('race-memory', 'payload A', rev));
  assert.equal(aResult.status, 'committed');
  const rawA = aResult.result.changes[0].afterRevision;
  const committedA = await actual.readRaw('race-memory');
  assert.equal(committedA.status, 'committed');
  release();
  const bOutcome = await bPending;
  assert.equal(bOutcome.ok, false);
  assert.equal(bOutcome.error.code, 'REVISION_CONFLICT');
  const afterRace = await actual.readRaw('race-memory');
  assert.equal(afterRace.status, 'committed');
  assert.equal(afterRace.requestHash, committedA.requestHash);
  assert.equal(afterRace.result.changes[0].afterRevision, rawA);
  assert.equal((await serviceA.readCore()).text, 'payload A');

  // persona：A 先提交，B 锁外早读快照为 null，随后同号异参冲突不得把 A 的 committed 回执改写成 conflict。
  const personaRoot = await mkRoot(t, 'shiori07-tx-persona-race-');
  const personaReceipts = createTxReceiptStore({
    dir: path.join(personaRoot, '.tx-receipts'), scopeId: 'amber', now: fixedNow,
  });
  let releasePersona;
  const personaGate = new Promise((resolve) => { releasePersona = resolve; });
  let signalPersonaRead;
  const personaPreRead = new Promise((resolve) => { signalPersonaRead = resolve; });
  let firstPersonaRead = true;
  const delayedPersona = {
    ...personaReceipts,
    async readRaw(operationId) {
      if (operationId === 'race-persona' && firstPersonaRead) {
        firstPersonaRead = false;
        const snapshot = await personaReceipts.readRaw(operationId);
        signalPersonaRead();
        await personaGate;
        return snapshot;
      }
      return personaReceipts.readRaw(operationId);
    },
  };
  const adapter = createPersonaAdapter({
    dir: path.join(personaRoot, 'persona'), scopeId: 'amber',
    maxChars: config.persona.maxChars, lockTimeoutMs: 5000, retryMs: 10,
  });
  const personaA = await txService(personaRoot, { personaAdapter: adapter, txReceipts: personaReceipts });
  const personaB = await txService(personaRoot, { personaAdapter: adapter, txReceipts: delayedPersona });
  const seedPersona = await adapter.read();
  const personaPending = personaB.mutate({
    operationId: 'race-persona',
    changes: [{ kind: 'persona', text: '# persona B payload', expectedRevision: seedPersona.revision }],
  }).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));
  await personaPreRead;
  const personaResult = await personaA.mutate({
    operationId: 'race-persona',
    changes: [{ kind: 'persona', text: '# persona A payload', expectedRevision: seedPersona.revision }],
  });
  assert.equal(personaResult.status, 'committed');
  const committedPersona = await personaReceipts.readRaw('race-persona');
  assert.equal(committedPersona.status, 'committed');
  releasePersona();
  const personaOutcome = await personaPending;
  assert.equal(personaOutcome.ok, false);
  assert.equal(personaOutcome.error.code, 'REVISION_CONFLICT');
  const personaAfter = await personaReceipts.readRaw('race-persona');
  assert.equal(personaAfter.status, 'committed');
  assert.equal(personaAfter.requestHash, committedPersona.requestHash);
  assert.equal(personaAfter.result.changes[0].afterRevision, committedPersona.result.changes[0].afterRevision);
  assert.equal((await adapter.read()).text, '# persona A payload');
});

test('invalid or missing operationId fails with coded INVALID_INPUT before writes', async (t) => {
  const root = await mkRoot(t);
  const receipts = createTxReceiptStore({ dir: path.join(root, '.tx-receipts'), scopeId: 'amber', now: fixedNow });
  const service = await txService(root, { txReceipts: receipts });
  await service.mutate(coreWrite('seed-invalid-op', 'stable core', null));
  for (const bad of [undefined, '', 123]) {
    const request = { changes: [{ kind: 'core', text: 'must not write', expectedRevision: null }] };
    if (bad !== undefined) request.operationId = bad;
    await assert.rejects(() => service.mutate(request), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'INVALID_INPUT');
      return true;
    });
  }
  assert.equal((await service.readCore()).text, 'stable core');
  for (const bad of [undefined, '', 123]) {
    await assert.rejects(() => receipts.get(bad), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'INVALID_INPUT');
      return true;
    });
  }
});

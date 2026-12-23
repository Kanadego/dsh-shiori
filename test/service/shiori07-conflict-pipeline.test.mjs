// 0.7-04 T14–T18 conflict pipeline: conservative local merge, candidate store,
// Core budget/directory rebuild, persona freeze, five resolutions and bounded retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig } from '../../src/core/index.mjs';
import { createShioriService } from '../../src/service/index.mjs';
import { createPersonaAdapter } from '../../src/plugin/persona.mjs';
import { createCompatTools } from '../../src/host/tools.mjs';
import { writeGroups } from '../../src/storage/groups.mjs';
import { openSparkStore } from '../../src/sparks/store.mjs';
import { createInMemoryConflictStore } from '../../src/service/conflict-pipeline.mjs';

const config = validateConfig({});
const fixedNow = () => new Date('2026-12-22T09:00:00.000Z');

async function mkRoot(t, prefix = 'shiori07-conflict-') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith(prefix));
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

async function mkService(t, extra = {}, serviceConfig = config) {
  const root = extra.root ?? await mkRoot(t);
  const service = await createShioriService({
    root, activeScopeId: 'amber', config: serviceConfig, now: fixedNow, txMode: true, conflictMode: true,
    ...extra,
  });
  return { root, service };
}

const editor = (actor, sessionId = 'sess-' + actor) => ({ actor, sessionId });
async function seedTopic(service, key, body, topic = {}) {
  await service.mutate({
    operationId: 'seed-' + key,
    changes: [{
      kind: 'topic', key, expectedRevision: null, text: body,
      topic: { title: topic.title ?? key, summary: topic.summary ?? key + ' summary', updated: '2026-12-01T00:00:00.000Z', ...topic },
    }],
  });
  return service.readTopic(key);
}
async function seedCore(service, text) {
  await service.mutate({ operationId: 'seed-core', changes: [{ kind: 'core', expectedRevision: null, text }] });
  return service.readCore();
}
function topicEdit(service, operationId, key, ed, expectedRevision, text, extraTopic = {}) {
  return service.mutate({
    operationId, editor: ed,
    changes: [{ kind: 'topic', key, expectedRevision, text, topic: extraTopic }],
  });
}
function coreEdit(service, operationId, ed, expectedRevision, text) {
  return service.mutate({ operationId, editor: ed, changes: [{ kind: 'core', expectedRevision, text }] });
}
function personaEdit(service, operationId, ed, expectedRevision, text) {
  return service.mutate({ operationId, editor: ed, changes: [{ kind: 'persona', expectedRevision, text }] });
}
async function makeOverlapCandidate(service, key, { base, aBody, bBody, prefix = key, meta = {} } = {}) {
  await seedTopic(service, key, base, meta);
  const readA = await service.readTopic(key, editor('alice'));
  const readB = await service.readTopic(key, editor('bob'));
  const first = await topicEdit(service, prefix + '-a', key, editor('alice'), readA.revision, aBody);
  assert.equal(first.status, 'committed');
  const bRequest = {
    operationId: prefix + '-b', editor: editor('bob'),
    changes: [{ kind: 'topic', key, expectedRevision: readB.revision, text: bBody, topic: {} }],
  };
  const conflict = await service.mutate(bRequest);
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.committed, false);
  assert.equal(conflict.conflictStatus, 'candidate-saved');
  assert.ok(conflict.candidateId);
  return { conflict, candidateId: conflict.candidateId, bRequest };
}

test('T14 topic independent edits/append dedupe auto-merge; overlap saves candidate + read/search hints only', async (t) => {
  const { root, service } = await mkService(t);
  const base = '# Notes\n\n## A\nalpha\n\n## B\nbeta\n';
  const seeded = await seedTopic(service, 'notes', base);
  const readA = await service.readTopic('notes', editor('alice'));
  const readB = await service.readTopic('notes', editor('bob'));
  assert.equal(seeded.revision, readA.revision);

  const aBody = base.replace('alpha', 'alpha alice');
  const bBody = base.replace('beta', 'beta bob');
  const first = await topicEdit(service, 't14-independent-a', 'notes', editor('alice'), readA.revision, aBody);
  assert.equal(first.status, 'committed');
  assert.equal(first.mergeAttempts, 0);
  assert.equal(first.autoRetries, 0);
  assert.equal(first.conflictStatus, 'none');
  const merged = await topicEdit(service, 't14-independent-b', 'notes', editor('bob'), readB.revision, bBody);
  assert.equal(merged.committed, true);
  assert.equal(merged.mergeAttempts, 1);
  assert.equal(merged.autoRetries, 0);
  assert.equal(merged.conflictStatus, 'merged');
  const afterMerge = await service.readTopic('notes');
  assert.match(afterMerge.body, /alpha alice/);
  assert.match(afterMerge.body, /beta bob/);
  assert.equal((await service.listConflictCandidates()).length, 0);

  // 独立追加：同一追加段并发重放，按追加去重为 unchanged，不重复写入。
  const appendBase = 'line one\n';
  await seedTopic(service, 'journal', appendBase);
  const ja = await service.readTopic('journal', editor('alice'));
  const jb = await service.readTopic('journal', editor('bob'));
  const withSameAddition = appendBase + '\n\nsame addition\n';
  assert.equal((await topicEdit(service, 't14-append-a', 'journal', editor('alice'), ja.revision, withSameAddition)).status, 'committed');
  const dedup = await topicEdit(service, 't14-append-b', 'journal', editor('bob'), jb.revision, withSameAddition);
  assert.equal(dedup.status, 'unchanged');
  assert.equal(dedup.conflictStatus, 'unchanged');
  assert.equal(dedup.autoRetries, 0);
  assert.equal((await service.readTopic('journal')).body.split('same addition').length - 1, 1);

  // 同一段重叠改写：不覆盖当前，保存候选（三版本 hunks）。
  const overlapBase = '# Overlap\n\n## A\nalpha\n\n## B\nbeta\n';
  const { conflict, candidateId, bRequest } = await makeOverlapCandidate(service, 'overlap', {
    base: overlapBase,
    aBody: overlapBase.replace('alpha', 'alpha from alice'),
    bBody: overlapBase.replace('alpha', 'alpha from bob'),
  });
  assert.equal(conflict.reason, 'overlap');
  assert.equal(conflict.autoRetries, 0);
  assert.ok(Array.isArray(conflict.hunks) && conflict.hunks.some((h) => h.type === 'conflict'));
  assert.equal((await service.readTopic('overlap')).body, overlapBase.replace('alpha', 'alpha from alice'));
  const active = await service.listConflictCandidates();
  assert.equal(active.length, 1);
  assert.equal(active[0].candidateId, candidateId);
  assert.equal(active[0].target, 'topic:overlap');
  assert.equal(active[0].hint.includes(candidateId), true);
  assert.equal(Object.hasOwn(active[0], 'base'), false, 'summary must not carry candidate bodies');

  const detail = await service.readConflictCandidate(candidateId);
  assert.equal(detail.base, overlapBase);
  assert.equal(detail.current, overlapBase.replace('alpha', 'alpha from alice'));
  assert.equal(detail.proposed, overlapBase.replace('alpha', 'alpha from bob'));
  assert.ok(detail.hunks.length >= 1);

  // 同 operationId 同 payload 重放：同一候选，不叠加新候选。
  // 锁外早重放按原 requestHash 命中即回放；逐字重用原始 request。
  const replay = await service.mutate(bRequest);
  assert.equal(replay.status, 'conflict');
  assert.equal(replay.replayed, true);
  assert.equal(replay.candidateId, candidateId);
  assert.equal((await service.listConflictCandidates()).length, 1);
  // 同 operationId 不同 payload 必须拒绝。
  const newerTopic = await service.readTopic('overlap', editor('bob'));
  await assert.rejects(
    () => service.mutate({ ...bRequest, changes: [{ ...bRequest.changes[0], expectedRevision: newerTopic.revision }] }),
    (error) => error.code === 'REVISION_CONFLICT' && error.details?.reason === 'operation-id-payload-mismatch',
  );

  const tools = createCompatTools({
    service, config, now: fixedNow,
    getSessionInfo: () => ({ sessionId: 'host-session', actor: 'host', scopeId: 'amber' }),
  });
  const read = await tools.find((x) => x.name === 'memory_read').execute({ topic: 'overlap' });
  assert.match(read.content, /alpha from alice/);
  assert.equal(read.candidates.length, 1);
  assert.equal(read.candidates[0].candidateId, candidateId);
  assert.equal(read.candidates[0].marker, 'conflict-candidate');
  assert.match(read.conflictHint, new RegExp(candidateId));
  const search = await tools.find((x) => x.name === 'memory_search').execute({ query: 'overlap', limit: 5 });
  assert.equal(search.matches[0].key, 'overlap');
  assert.equal(search.candidates.some((c) => c.candidateId === candidateId), true);
  assert.match(search.conflictHint, new RegExp(candidateId));

  // 驻留提示/投影与无关读绝不携带候选正文或 id。
  assert.equal(JSON.stringify(await service.readCoreView()).includes(candidateId), false);
  assert.equal(JSON.stringify(await service.readIndexSnapshot()).includes(candidateId), false);
  const other = await tools.find((x) => x.name === 'memory_read').execute({ topic: 'journal' });
  assert.equal(other.candidates, undefined);
  assert.equal(other.conflictHint, undefined);

  // 分组并发分歧：绝不自动重组，当前保持，保存 group-conflict 候选。
  const groupsRoot = await mkRoot(t, 'shiori07-conflict-groups-');
  await writeGroups({ dataRoot: groupsRoot, scopeId: 'amber', groups: [
    { key: 'g1', title: 'G1', summary: '', order: 10 },
    { key: 'g2', title: 'G2', summary: '', order: 20 },
    { key: 'g3', title: 'G3', summary: '', order: 30 },
  ], expectedRevision: null });
  const { service: gsvc } = await mkService(t, { root: groupsRoot });
  const gBase = '# G\n\n## A\nalpha\n\n## B\nbeta\n';
  await seedTopic(gsvc, 'grouped', gBase, { group: ['g1'] });
  const ga = await gsvc.readTopic('grouped', editor('alice'));
  const gb = await gsvc.readTopic('grouped', editor('bob'));
  const gFirst = await topicEdit(gsvc, 't14-group-a', 'grouped', editor('alice'), ga.revision,
    gBase.replace('alpha', 'alpha alice'), { group: ['g2'] });
  assert.equal(gFirst.status, 'committed');
  const gConflict = await topicEdit(gsvc, 't14-group-b', 'grouped', editor('bob'), gb.revision,
    gBase.replace('beta', 'beta bob'), { group: ['g3'] });
  assert.equal(gConflict.status, 'conflict');
  assert.equal(gConflict.reason, 'group-conflict');
  assert.equal(gConflict.autoRetries, 0);
  assert.ok(gConflict.candidateId);
  const gNow = await gsvc.readTopic('grouped');
  assert.deepEqual(gNow.group, ['g2']);
  assert.equal(gNow.body, gBase.replace('alpha', 'alpha alice'));
  const gDetail = await gsvc.readConflictCandidate(gConflict.candidateId);
  assert.deepEqual(gDetail.group, { base: ['g1'], current: ['g2'], proposed: ['g3'] });
});

test('T15 core merge keeps raw body, rebuilds index from latest scope, budget is atomic, doubt saves candidate + hint', async (t) => {
  const { service } = await mkService(t);
  const coreBase = '# Core\n\n## Rules\nalpha\n\n## Notes\nbeta\n';
  await seedCore(service, coreBase);
  const readA = await service.readCore(editor('alice'));
  const readB = await service.readCore(editor('bob'));
  assert.equal((await coreEdit(service, 't15-core-a', editor('alice'), readA.revision, coreBase.replace('alpha', 'alpha alice'))).status, 'committed');
  // 目录在 B 提交前独立变化：合并提交必须重建索引并包含最新目录。
  await seedTopic(service, 'fresh-directory', 'fresh body', { title: 'Fresh Directory', summary: 'new topic' });
  const merged = await coreEdit(service, 't15-core-b', editor('bob'), readB.revision, coreBase.replace('beta', 'beta bob'));
  assert.equal(merged.committed, true);
  assert.equal(merged.mergeAttempts, 1);
  assert.equal(merged.autoRetries, 0);
  assert.equal(merged.conflictStatus, 'merged');
  assert.equal((await service.readCore()).text, coreBase.replace('alpha', 'alpha alice').replace('beta', 'beta bob'));
  const snap = await service.readIndexSnapshot();
  assert.equal(snap.coreText, coreBase.replace('alpha', 'alpha alice').replace('beta', 'beta bob'));
  assert.equal(snap.topics.some((x) => x.key === 'fresh-directory'), true);
  assert.match(JSON.stringify(snap.projection), /fresh-directory/);
  assert.match(JSON.stringify(snap.projection), /new topic/);

  // 预算超限：零半提交、磁盘保持当前版本、无候选、其他独立写入继续。
  const smallRoot = await mkRoot(t, 'shiori07-conflict-budget-');
  const smallConfig = validateConfig({ core: { targetChars: 80, hardCapChars: 200, softRatio: 0.2, hardRatio: 0.8 } });
  const { service: small } = await mkService(t, { root: smallRoot }, smallConfig);
  const budgetBase = 'S1: aaaa\n\nS2: bbbb';
  await seedCore(small, budgetBase);
  const sa = await small.readCore(editor('alice'));
  const sb = await small.readCore(editor('bob'));
  const beforeA = budgetBase.replace('aaaa', 'aaaaa');
  assert.equal((await coreEdit(small, 't15-budget-a', editor('alice'), sa.revision, beforeA)).status, 'committed');
  const revisionBeforeOverflow = (await small.readCore()).revision;
  const overflow = budgetBase.replace('bbbb', 'b'.repeat(250));
  const rejected = await coreEdit(small, 't15-budget-b', editor('bob'), sb.revision, overflow);
  assert.equal(rejected.status, 'budget-exceeded');
  assert.equal(rejected.committed, false);
  assert.equal(rejected.conflictStatus, 'budget-exceeded');
  assert.equal(rejected.mergeAttempts, 1);
  assert.equal(rejected.autoRetries, 0);
  assert.ok(rejected.actualChars > rejected.maxChars);
  assert.equal(rejected.maxChars, 200);
  assert.equal(rejected.merged, null);
  assert.equal((await small.readCore()).revision, revisionBeforeOverflow);
  assert.equal(await fs.readFile(path.join(smallRoot, 'scopes', 'amber', 'core.md'), 'utf8'), beforeA);
  assert.equal((await small.listConflictCandidates()).length, 0);
  const independent = await seedTopic(small, 'still-writable', 'independent write continues');
  assert.equal(independent.key, 'still-writable');

  // 对齐存疑/重叠：保存 core 候选；显式 memory_read(core)/search 有 hint，驻留视图没有。
  const overlapBase = '# Core\n\n## One\nbase one\n\n## Two\nbase two\n';
  const { service: c2 } = await mkService(t);
  await seedCore(c2, overlapBase);
  const ca = await c2.readCore(editor('alice'));
  const cb = await c2.readCore(editor('bob'));
  await coreEdit(c2, 't15-doubt-a', editor('alice'), ca.revision, overlapBase.replace('base one', 'alice one'));
  const doubt = await coreEdit(c2, 't15-doubt-b', editor('bob'), cb.revision, overlapBase.replace('base one', 'bob one'));
  assert.equal(doubt.status, 'conflict');
  assert.equal(doubt.reason, 'overlap');
  assert.equal(doubt.autoRetries, 0);
  assert.equal(doubt.target, 'core');
  assert.ok(doubt.candidateId);
  assert.equal((await c2.readCore()).text, overlapBase.replace('base one', 'alice one'));
  const readTools = createCompatTools({
    service: c2, config, now: fixedNow,
    getSessionInfo: () => ({ sessionId: 'host-session', actor: 'host', scopeId: 'amber' }),
  });
  const coreRead = await readTools.find((x) => x.name === 'memory_read').execute({});
  assert.equal(coreRead.candidates.some((c) => c.candidateId === doubt.candidateId), true);
  assert.match(coreRead.conflictHint, new RegExp(doubt.candidateId));
  const coreSearch = await readTools.find((x) => x.name === 'memory_search').execute({ query: 'core one', limit: 5 });
  assert.equal(coreSearch.candidates.some((c) => c.candidateId === doubt.candidateId), true);
  assert.equal(JSON.stringify(await c2.readCoreView()).includes(doubt.candidateId), false);
  assert.equal((await c2.readCoreView()).text.includes('alice one'), true);
});

test('T16 persona differing concurrent edits freeze with one candidate; later writes reject; spark cards stay isolated', async (t) => {
  const root = await mkRoot(t, 'shiori07-conflict-persona-');
  const adapter = createPersonaAdapter({
    dir: path.join(root, 'persona'), scopeId: 'amber',
    maxChars: config.persona.maxChars, lockTimeoutMs: 5000, retryMs: 10,
  });
  const { service } = await mkService(t, { root, personaAdapter: adapter });
  const base = '# Persona\n\n## Tone\nwarm\n\n## Habits\nquiet\n';
  await personaEdit(service, 't16-seed', editor('system'), null, base);

  // 相同提案并发：第二次识别为 unchanged，不冻结不产生候选。
  const pa = await service.readPersona(editor('alice'));
  const pb = await service.readPersona(editor('bob'));
  const sameNext = base.replace('warm', 'warm same');
  assert.equal((await personaEdit(service, 't16-same-a', editor('alice'), pa.revision, sameNext)).status, 'committed');
  const sameAgain = await personaEdit(service, 't16-same-b', editor('bob'), pb.revision, sameNext);
  assert.equal(sameAgain.status, 'unchanged');
  assert.equal(sameAgain.autoRetries, 0);
  assert.equal(await service.conflictStore.isPersonaFrozen('amber'), false);
  assert.equal((await service.listConflictCandidates()).length, 0);

  // 不同并发提案（即使改的是不同段落）：保存唯一候选并冻结，当前卡保持。
  const aBase = (await adapter.read()).text;
  const ra = await service.readPersona(editor('alice'));
  const rb = await service.readPersona(editor('bob'));
  const aText = aBase.replace('warm same', 'warm alice');
  const bText = aBase.replace('quiet', 'quiet bob');
  assert.equal((await personaEdit(service, 't16-freeze-a', editor('alice'), ra.revision, aText)).status, 'committed');
  const frozen = await personaEdit(service, 't16-freeze-b', editor('bob'), rb.revision, bText);
  assert.equal(frozen.status, 'conflict');
  assert.equal(frozen.committed, false);
  assert.equal(frozen.conflictStatus, 'frozen');
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.kind, 'persona');
  assert.equal(frozen.autoRetries, 0);
  assert.ok(frozen.candidateId);
  assert.equal((await adapter.read()).text, aText);
  assert.equal(await service.conflictStore.isPersonaFrozen('amber'), true);
  const personaCandidates = await service.listConflictCandidates();
  assert.equal(personaCandidates.length, 1);
  assert.equal(personaCandidates[0].candidateId, frozen.candidateId);
  assert.equal(personaCandidates[0].frozen, true);
  assert.equal(personaCandidates[0].status, 'pending');

  // 后续人格写入拒绝 PERSONA_FROZEN，不叠加候选，不动人格卡。
  const rc = await service.readPersona(editor('carol'));
  await assert.rejects(
    () => personaEdit(service, 't16-later-c', editor('carol'), rc.revision, aText.replace('quiet', 'quiet carol')),
    (error) => error.code === 'PERSONA_FROZEN',
  );
  assert.equal((await service.listConflictCandidates({ kind: 'persona' })).length, 1);
  assert.equal((await adapter.read()).text, aText);

  // 人格候选详情是管理面：普通读/默认 access 拒绝，显式 management 才可看。
  await assert.rejects(() => service.readConflictCandidate(frozen.candidateId), (error) => error.code === 'UNAUTHORIZED');
  const detail = await service.readConflictCandidate(frozen.candidateId, { management: true });
  assert.equal(detail.base, aBase);
  assert.equal(detail.current, aText);
  assert.equal(detail.proposed, bText);
  assert.equal(detail.frozen, true);

  // 人设候选摘要/提示绝不进入普通记忆读与检索结果（M11）。
  const safeTools = createCompatTools({ service, config, now: fixedNow, getSessionInfo: () => ({ sessionId: 'host-session', actor: 'host', scopeId: 'amber' }) });
  const safeCoreRead = await safeTools.find((x) => x.name === 'memory_read').execute({});
  const safeSearch = await safeTools.find((x) => x.name === 'memory_search').execute({ query: 'warm' });
  assert.equal(safeCoreRead.candidates, undefined);
  assert.equal(safeSearch.candidates, undefined);
  assert.equal(JSON.stringify([safeCoreRead, safeSearch]).includes(frozen.candidateId), false);

  // 其他记忆写入不受冻结影响。
  const coreSeed = await seedCore(service, 'core remains writable');
  assert.equal(coreSeed.revision !== undefined, true);

  // Spark：独立卡片各自 CAS；不同卡互不阻塞；旧提交/归档/替代不复活已归档或已替代卡。
  const sparkRoot = await mkRoot(t, 'shiori07-conflict-spark-');
  const spark = await openSparkStore({ root: sparkRoot, scopeId: 'amber' });
  t.after(() => spark.close?.());
  const card = (id, title = id) => ({ id, title, summary: 'summary ' + id, content: 'content ' + id, triggers: [id + '-wake'], vitality: 'evergreen' });
  const savedA = await spark.save(card('spark-a'), { operationId: 'spark-save-a' });
  await spark.save(card('spark-b'), { operationId: 'spark-save-b' });
  assert.equal(savedA.revision, 1);
  const updA = await spark.update('spark-a', { title: 'spark-a v2' }, { expectedRevision: 1, operationId: 'spark-update-a' });
  assert.equal(updA.revision, 2);
  await assert.rejects(
    () => spark.update('spark-a', { title: 'stale write' }, { expectedRevision: 1 }),
    (error) => error.code === 'REVISION_CONFLICT' && error.details?.currentRevision === 2,
  );
  const updB = await spark.update('spark-b', { title: 'spark-b v2' }, { expectedRevision: 1, operationId: 'spark-update-b' });
  assert.equal(updB.revision, 2, 'other active card is not blocked by a stale card conflict');
  const aAfterStale = await spark.read('spark-a');
  assert.equal(aAfterStale.revision, 2);
  assert.equal(aAfterStale.title, 'spark-a v2');
  const archived = await spark.forget('spark-a', { mode: 'archive', expectedRevision: 2, operationId: 'spark-archive-a' });
  assert.equal(archived.state, 'archived');
  assert.equal(archived.revision, 3);
  await assert.rejects(() => spark.update('spark-a', { title: 'resurrect' }), (error) => error.code === 'INVALID_STATE');
  await assert.rejects(() => spark.save(card('spark-a', 'old submit')), (error) => error.code === 'REVISION_CONFLICT');
  const replayUpdate = await spark.update('spark-a', { title: 'spark-a v2' }, { expectedRevision: 1, operationId: 'spark-update-a' });
  assert.equal(replayUpdate.revision, 2, 'replayed old update reports its original snapshot');
  const archivedFinal = await spark.read('spark-a');
  assert.equal(archivedFinal.state, 'archived');
  assert.equal(archivedFinal.revision, 3, 'old submit/replay never resurrects archived card');
  await spark.save(card('spark-old'), { operationId: 'spark-save-old' });
  await spark.save(card('spark-new'), { operationId: 'spark-save-new' });
  const superseded = await spark.forget('spark-old', { mode: 'supersede', replacementId: 'spark-new', operationId: 'spark-supersede-old' });
  assert.equal(superseded.state, 'superseded');
  assert.equal(superseded.supersededBy, 'spark-new');
  await assert.rejects(() => spark.update('spark-old', { title: 'resurrect superseded' }), (error) => error.code === 'INVALID_STATE');
  await assert.rejects(() => spark.save(card('spark-old', 'old submit again')), (error) => error.code === 'REVISION_CONFLICT');
  assert.equal((await spark.read('spark-old')).state, 'superseded');
  assert.equal((await spark.read('spark-new')).state, 'active');
});

test('T17 five resolutions: keep-current/accept-proposed/reject-both/manual/defer, stale, revocation, idempotency', async (t) => {
  let allowed = true;
  const authCalls = [];
  const { service } = await mkService(t, {
    authorizeReceipt: (ctx) => { authCalls.push({ action: ctx.action, operationId: ctx.operationId }); return allowed; },
  });

  // accept-proposed + 同 operationId 幂等重放 + resolved 后拒绝再次裁决。
  const base = '# R\n\n## A\nalpha\n\n## B\nbeta\n';
  const { candidateId: cAccept } = await makeOverlapCandidate(service, 'accept', {
    base, aBody: base.replace('alpha', 'alpha A'), bBody: base.replace('alpha', 'alpha B'),
  });
  const accepted = await service.resolveConflictCandidate({ candidateId: cAccept, resolution: 'accept-proposed', operationId: 'res-accept-1' });
  assert.equal(accepted.status, 'resolved');
  assert.equal(accepted.resolved, true);
  assert.equal(accepted.unfreeze, false, 'topic resolution never claims to remove a persona freeze');
  assert.equal(accepted.merged, base.replace('alpha', 'alpha B'));
  assert.ok(accepted.mergedRevision);
  assert.equal((await service.readTopic('accept')).body, base.replace('alpha', 'alpha B'));
  assert.equal((await service.listConflictCandidates()).length, 0);
  assert.equal((await service.listResolutionHistory({ candidateId: cAccept })).length, 1);
  const replay = await service.resolveConflictCandidate({ candidateId: cAccept, resolution: 'accept-proposed', operationId: 'res-accept-1' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.mergedRevision, accepted.mergedRevision);
  assert.match(accepted.mergedRevision, /^[0-9a-f]{64}$/);
  await assert.rejects(
    () => service.resolveConflictCandidate({ candidateId: cAccept, resolution: 'manual', manualBody: 'different', operationId: 'res-accept-1' }),
    (error) => error.code === 'OPERATION_CONFLICT',
  );
  await assert.rejects(
    () => service.resolveConflictCandidate({ candidateId: cAccept, resolution: 'keep-current', operationId: 'res-accept-2' }),
    (error) => error.code === 'CANDIDATE_RESOLVED',
  );
  const toolsAfterResolve = createCompatTools({ service, config, now: fixedNow, getSessionInfo: () => ({ sessionId: 'host-session', actor: 'host', scopeId: 'amber' }) });
  const readAfterResolve = await toolsAfterResolve.find((x) => x.name === 'memory_read').execute({ topic: 'accept' });
  assert.equal(readAfterResolve.candidates, undefined);
  assert.equal(readAfterResolve.conflictHint, undefined);

  // keep-current：保留当前文本，裁决落账并清除 active hint。
  const { candidateId: cKeep } = await makeOverlapCandidate(service, 'keep', {
    base, aBody: base.replace('beta', 'beta keep A'), bBody: base.replace('beta', 'beta keep B'),
  });
  const kept = await service.resolveConflictCandidate({ candidateId: cKeep, resolution: 'keep-current', operationId: 'res-keep-1' });
  assert.equal(kept.status, 'resolved');
  assert.equal(kept.merged, base.replace('beta', 'beta keep A'));
  assert.equal((await service.readTopic('keep')).body, kept.merged);
  assert.equal((await service.listConflictCandidates()).length, 0);
  assert.equal((await service.listResolutionHistory({ candidateId: cKeep }))[0].resolution, 'keep-current');

  // manual：人工正文落盘。
  const { candidateId: cManual } = await makeOverlapCandidate(service, 'manual', {
    base, aBody: base.replace('alpha', 'manual A'), bBody: base.replace('alpha', 'manual B'),
  });
  const manualBody = base.replace('alpha', 'manual merged').replace('beta', 'beta edited too');
  const manual = await service.resolveConflictCandidate({ candidateId: cManual, resolution: 'manual', manualBody, operationId: 'res-manual-1' });
  assert.equal(manual.status, 'resolved');
  assert.equal(manual.merged, manualBody);
  assert.equal((await service.readTopic('manual')).body, manualBody);
  assert.equal((await service.listResolutionHistory({ candidateId: cManual })).length, 1);

  // reject-both：只把争议段恢复到 base，保留之后对无关段的新编辑。
  const { candidateId: cReject, conflict: rejectConflict } = await makeOverlapCandidate(service, 'reject', {
    base, aBody: base.replace('alpha', 'reject A'), bBody: base.replace('alpha', 'reject B'),
  });
  assert.equal(rejectConflict.status, 'conflict');
  const latestBefore = await service.readTopic('reject', editor('carol'));
  const unrelatedEdit = latestBefore.body.replace('beta', 'beta carol extra');
  assert.equal((await topicEdit(service, 't17-unrelated', 'reject', editor('carol'), latestBefore.revision, unrelatedEdit)).status, 'committed');
  const rejected = await service.resolveConflictCandidate({ candidateId: cReject, resolution: 'reject-both', operationId: 'res-reject-1' });
  assert.equal(rejected.status, 'resolved');
  assert.equal(rejected.resolved, true);
  const rejectFinal = await service.readTopic('reject');
  assert.equal(rejectFinal.body, base.replace('beta', 'beta carol extra'));
  assert.match(rejectFinal.body, /alpha/);
  assert.doesNotMatch(rejectFinal.body, /reject A|reject B|beta carol extra\nbeta/);
  assert.match(rejectFinal.body, /beta carol extra/);

  // 页面打开后争议段被并发再改：stale + 重算 hunks，不立即覆盖；随后可重新裁决。
  const { candidateId: cStale } = await makeOverlapCandidate(service, 'stale', {
    base, aBody: base.replace('alpha', 'stale A'), bBody: base.replace('alpha', 'stale B'),
  });
  const staleRead = await service.readTopic('stale', editor('carol'));
  const disputeMoved = staleRead.body.replace('stale A', 'stale C');
  assert.equal((await topicEdit(service, 't17-stale-race', 'stale', editor('carol'), staleRead.revision, disputeMoved)).status, 'committed');
  const stale = await service.resolveConflictCandidate({ candidateId: cStale, resolution: 'accept-proposed', operationId: 'res-stale-1' });
  assert.equal(stale.status, 'stale');
  assert.equal(stale.resolved, false);
  assert.equal(stale.unfreeze, false);
  assert.match(stale.reason, /changed-dispute/);
  assert.ok(stale.hunks.some((h) => h.type === 'conflict' && h.current.includes('stale C')));
  assert.equal((await service.readTopic('stale')).body, disputeMoved);
  const staleCandidateDetail = await service.readConflictCandidate(cStale);
  assert.equal(staleCandidateDetail.status, 'pending');

  // 撤权：拒绝裁决/查看候选，磁盘与候选状态不变，且不落失败回执覆盖。
  const { candidateId: cRevoke } = await makeOverlapCandidate(service, 'revoke', {
    base, aBody: base.replace('alpha', 'revoke A'), bBody: base.replace('alpha', 'revoke B'),
  });
  const revokeBefore = await service.readTopic('revoke');
  allowed = false;
  await assert.rejects(
    () => service.resolveConflictCandidate({ candidateId: cRevoke, resolution: 'accept-proposed', operationId: 'res-revoke-1' }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  await assert.rejects(() => service.readConflictCandidate(cRevoke), (error) => error.code === 'UNAUTHORIZED');
  allowed = true;
  assert.equal((await service.readTopic('revoke')).revision, revokeBefore.revision);
  assert.equal((await service.readConflictCandidate(cRevoke)).status, 'pending');
  assert.equal(authCalls.some((c) => c.action === 'conflict.resolve' && c.operationId === 'res-revoke-1'), true);

  // persona defer 保持冻结；正式裁决解冻、审计并停止 active hint。
  const pRoot = await mkRoot(t, 'shiori07-conflict-persona-resolve-');
  const adapter = createPersonaAdapter({
    dir: path.join(pRoot, 'persona'), scopeId: 'amber',
    maxChars: config.persona.maxChars, lockTimeoutMs: 5000, retryMs: 10,
  });
  const { service: ps } = await mkService(t, { root: pRoot, personaAdapter: adapter });
  const pBase = '# P\n\n## Tone\nbase\n\n## Style\ncalm\n';
  await personaEdit(ps, 't17-p-seed', editor('system'), null, pBase);
  const pa = await ps.readPersona(editor('alice'));
  const pb = await ps.readPersona(editor('bob'));
  await personaEdit(ps, 't17-p-a', editor('alice'), pa.revision, pBase.replace('base', 'alice tone'));
  const pConflict = await personaEdit(ps, 't17-p-b', editor('bob'), pb.revision, pBase.replace('calm', 'bob style'));
  assert.equal(pConflict.conflictStatus, 'frozen');
  assert.ok(pConflict.candidateId);
  await assert.rejects(
    () => ps.resolveConflictCandidate({ candidateId: pConflict.candidateId, resolution: 'defer', operationId: 'p-res-no-admin' }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  assert.equal(await ps.conflictStore.isPersonaFrozen('amber'), true);
  const deferred = await ps.resolveConflictCandidate({ candidateId: pConflict.candidateId, resolution: 'defer', operationId: 'p-res-defer', access: { admin: true } });
  assert.equal(deferred.status, 'deferred');
  assert.equal(deferred.resolved, false);
  assert.equal(deferred.unfreeze, false);
  assert.equal(deferred.frozen, true);
  assert.equal(await ps.conflictStore.isPersonaFrozen('amber'), true);
  const stillFrozen = await ps.readPersona(editor('carol'));
  await assert.rejects(
    () => personaEdit(ps, 't17-p-c', editor('carol'), stillFrozen.revision, pBase.replace('base', 'carol tone')),
    (error) => error.code === 'PERSONA_FROZEN',
  );
  const acceptedPersona = await ps.resolveConflictCandidate({ candidateId: pConflict.candidateId, resolution: 'accept-proposed', operationId: 'p-res-accept', access: { trustedAdmin: true } });
  assert.equal(acceptedPersona.status, 'resolved');
  assert.equal(acceptedPersona.resolved, true);
  assert.equal(acceptedPersona.unfreeze, true);
  assert.equal(acceptedPersona.merged, pBase.replace('calm', 'bob style'));
  assert.equal((await adapter.read()).text, pBase.replace('calm', 'bob style'));
  assert.equal(await ps.conflictStore.isPersonaFrozen('amber'), false);
  assert.equal((await ps.listConflictCandidates()).length, 0);
  const pHistory = await ps.listResolutionHistory({ candidateId: pConflict.candidateId }, { admin: true });
  assert.equal(pHistory.some((r) => 'merged' in r || 'body' in r || 'proposed' in r), false);
  assert.deepEqual(pHistory.map((r) => r.resolution), ['defer', 'accept-proposed']);
  const audit = ps.conflictStore.auditTrail('amber');
  assert.equal(audit.some((a) => a.type === 'persona-frozen'), true);
  assert.equal(audit.some((a) => a.type === 'resolution-deferred'), true);
  assert.equal(audit.some((a) => a.type === 'persona-unfrozen'), true);
  assert.equal(audit.some((a) => a.type === 'resolution-applied'), true);
  const afterUnfreeze = await ps.readPersona(editor('carol'));
  const next = await personaEdit(ps, 't17-p-after', editor('carol'), afterUnfreeze.revision,
    afterUnfreeze.text.replace('bob style', 'carol style'));
  assert.equal(next.committed, true);
  assert.match((await adapter.read()).text, /carol style/);
});

test('T18 safe merge resubmit retries at most maxSafeMergeRetries; conflicts/budget/frozen retry zero', async (t) => {
  const base = 'S1: one\n\nS2: two\n\nS3: three\n';
  const aBody = base.replace('S1: one', 'S1: one alice');
  const bBody = base.replace('S2: two', 'S2: two bob');

  // 确定性重跑竞争：首次重提交前从盘外改无关段，提交 CAS 失败内部重试一次后合并成功。
  let hookCalls = 0;
  const hookLog = [];
  const root = await mkRoot(t, 'shiori07-conflict-retry-');
  const { service } = await mkService(t, {
    root,
    beforeMergeResubmit: async (ctx) => {
      hookCalls += 1;
      hookLog.push({ ...ctx });
      if (hookCalls === 1) {
        const external = 'S1: one external\n\nS2: two\n\nS3: three\n';
        await fs.writeFile(path.join(root, 'scopes', 'amber', 'core.md'), external, 'utf8');
      }
    },
  });
  await seedCore(service, base);
  const ra = await service.readCore(editor('alice'));
  const rb = await service.readCore(editor('bob'));
  assert.equal((await coreEdit(service, 't18-race-a', editor('alice'), ra.revision, aBody)).status, 'committed');
  const retried = await coreEdit(service, 't18-race-b', editor('bob'), rb.revision, bBody);
  assert.equal(retried.status, 'committed');
  assert.equal(retried.committed, true);
  assert.equal(retried.mergeAttempts, 2);
  assert.equal(retried.autoRetries, 1);
  assert.equal(retried.conflictStatus, 'merged');
  assert.equal(hookCalls, 2);
  assert.equal(hookLog[0].kind, 'core');
  assert.equal(hookLog[0].attempt, 1);
  assert.equal(hookLog[0].autoRetries, 0);
  assert.equal(hookLog[1].attempt, 2);
  assert.equal(hookLog[1].autoRetries, 1);
  assert.equal((await service.readCore()).text, 'S1: one external\n\nS2: two bob\n\nS3: three\n');
  assert.equal((await service.listConflictCandidates()).length, 0);

  // 重试耗尽：持续外部竞争，最多 1 次自动重试（共 2 次合并尝试），然后保存候选停下。
  let boundCalls = 0;
  const boundRoot = await mkRoot(t, 'shiori07-conflict-retry-bound-');
  const boundBase = 'S1: one\n\nS2: two\n\nS3: three\n\nS4: four\n';
  const { service: bounded } = await mkService(t, {
    root: boundRoot,
    beforeMergeResubmit: async () => {
      boundCalls += 1;
      const external = 'S1: race' + boundCalls + '\n\nS2: two\n\nS3: three\n\nS4: four\n';
      await fs.writeFile(path.join(boundRoot, 'scopes', 'amber', 'core.md'), external, 'utf8');
    },
  });
  await seedCore(bounded, boundBase);
  const ba = await bounded.readCore(editor('alice'));
  const bb = await bounded.readCore(editor('bob'));
  assert.equal((await coreEdit(bounded, 't18-bound-a', editor('alice'), ba.revision, boundBase.replace('S1: one', 'S1: one alice'))).status, 'committed');
  const exhausted = await coreEdit(bounded, 't18-bound-b', editor('bob'), bb.revision, boundBase.replace('S2: two', 'S2: two bob'));
  assert.equal(exhausted.status, 'conflict');
  assert.equal(exhausted.committed, false);
  assert.equal(exhausted.conflictStatus, 'candidate-saved');
  assert.ok(exhausted.candidateId);
  assert.equal(exhausted.mergeAttempts, 2);
  assert.equal(exhausted.autoRetries, 1);
  assert.equal(exhausted.reason, 'safe-merge-retry-exhausted');
  assert.equal(boundCalls, 2);
  assert.equal((await bounded.readCore()).text, 'S1: race2\n\nS2: two\n\nS3: three\n\nS4: four\n');
  assert.equal((await bounded.listConflictCandidates()).length, 1);
  assert.equal((await bounded.readConflictCandidate(exhausted.candidateId)).target, 'core');

  // maxSafeMergeRetries=0 可配置：首次重提交冲突即停，不自动重试。
  let zeroCalls = 0;
  const zeroRoot = await mkRoot(t, 'shiori07-conflict-retry-zero-');
  const { service: zero } = await mkService(t, {
    root: zeroRoot, maxSafeMergeRetries: 0,
    beforeMergeResubmit: async () => {
      zeroCalls += 1;
      const external = 'S1: zero-race\n\nS2: two\n\nS3: three\n\nS4: four\n';
      await fs.writeFile(path.join(zeroRoot, 'scopes', 'amber', 'core.md'), external, 'utf8');
    },
  });
  await seedCore(zero, boundBase);
  const za = await zero.readCore(editor('alice'));
  const zb = await zero.readCore(editor('bob'));
  await coreEdit(zero, 't18-zero-a', editor('alice'), za.revision, boundBase.replace('S1: one', 'S1: one alice'));
  const zeroResult = await coreEdit(zero, 't18-zero-b', editor('bob'), zb.revision, boundBase.replace('S2: two', 'S2: two bob'));
  assert.equal(zeroResult.status, 'conflict');
  assert.equal(zeroResult.mergeAttempts, 1);
  assert.equal(zeroResult.autoRetries, 0);
  assert.equal(zeroResult.reason, 'safe-merge-retry-exhausted');
  assert.equal(zeroCalls, 1);
  assert.ok(zeroResult.candidateId);
  assert.equal((await zero.readCore()).text, 'S1: zero-race\n\nS2: two\n\nS3: three\n\nS4: four\n');
});
test('T17c conflict listings authorize; history redacts merged bodies; service opId is actor-bound', async (t) => {
  let allowed = true;
  const calls = [];
  const { service } = await mkService(t, { authorizeReceipt: (ctx) => { calls.push(ctx.action); return allowed; } });
  const base = '# S\n\n## A\nalpha\n\n## B\nbeta\n';
  const { candidateId } = await makeOverlapCandidate(service, 'secure', {
    base, aBody: base.replace('alpha', 'alpha A'), bBody: base.replace('alpha', 'alpha B'),
  });
  allowed = false;
  await assert.rejects(() => service.listConflictCandidates(), (error) => error.code === 'UNAUTHORIZED');
  await assert.rejects(() => service.listResolutionHistory({ candidateId }), (error) => error.code === 'UNAUTHORIZED');
  allowed = true;
  assert.equal((await service.listConflictCandidates()).length, 1);
  assert.equal((await service.listResolutionHistory({ candidateId })).length, 0);
  const accepted = await service.resolveConflictCandidate({ candidateId, resolution: 'accept-proposed', operationId: 't17c-secure-res' });
  assert.equal(accepted.status, 'resolved');
  assert.equal(accepted.audited, true);
  await assert.rejects(
    () => service.resolveConflictCandidate({ candidateId, resolution: 'accept-proposed', operationId: 't17c-secure-res', actor: 'other-actor' }),
    (error) => error.code === 'OPERATION_CONFLICT',
  );
  const history = await service.listResolutionHistory({ candidateId });
  assert.equal(history.length, 1);
  assert.equal(history[0].resolution, 'accept-proposed');
  assert.equal(JSON.stringify(history).includes('alpha B'), false);
  assert.equal(history.some((row) => ['merged', 'mergedBody', 'body', 'proposed'].some((key) => key in row)), false);
  allowed = false;
  await assert.rejects(() => service.listConflictCandidates(), (error) => error.code === 'UNAUTHORIZED');
  await assert.rejects(() => service.listResolutionHistory({ candidateId }), (error) => error.code === 'UNAUTHORIZED');
  assert.equal(calls.includes('conflict.list'), true);
  assert.equal(calls.includes('conflict.history'), true);
});

test('T15b rendered L1 over hard cap returns structured budget-exceeded with raw body under cap and zero half-commit', async (t) => {
  const capConfig = validateConfig({ core: { targetChars: 80, hardCapChars: 200, softRatio: 0.2, hardRatio: 0.8 } });
  const { root, service } = await mkService(t, {}, capConfig);
  const baseCore = 'header\n';
  await seedCore(service, baseCore);
  await seedTopic(service, 'alpha', 'alpha body\n', { title: 'alpha', summary: 's'.repeat(60) });
  const ra = await service.readCore(editor('alice'));
  const rb = await service.readCore(editor('bob'));
  const aliceText = baseCore + '\nAlice block ' + 'x'.repeat(24) + '\n';
  const bobText = baseCore + '\nBob block ' + 'y'.repeat(124) + '\n';
  assert.equal((await coreEdit(service, 't15b-alice', editor('alice'), ra.revision, aliceText)).status, 'committed');
  const beforeView = await service.readCoreView();
  const coreFile = path.join(root, 'scopes', 'amber', 'core.md');
  const beforeDisk = await fs.readFile(coreFile, 'utf8');
  assert.ok(beforeView.text.length < 160);
  // 合并后的原始核心正文仍低于 hardCapChars；超限来自渲染后的 Core + 主题索引 L1。
  assert.ok((aliceText + '\n' + 'Bob block ' + 'y'.repeat(124) + '\n').length < 200);
  const res = await coreEdit(service, 't15b-bob', editor('bob'), rb.revision, bobText);
  assert.equal(res.status, 'budget-exceeded');
  assert.equal(res.committed, false);
  assert.equal(res.conflictStatus, 'budget-exceeded');
  assert.equal(res.reason, 'over-hard-cap');
  assert.equal(res.merged, null);
  assert.ok(res.actualChars > res.maxChars);
  assert.equal(res.maxChars, 200);
  assert.equal(res.changes.length, 0);
  assert.equal((await service.readCore()).text, aliceText);
  assert.equal(await fs.readFile(coreFile, 'utf8'), beforeDisk);
  assert.equal((await service.readCoreView()).text, beforeView.text);
  assert.equal((await service.listConflictCandidates()).length, 0);
});

test('T17d topic resolution keeps current group when group was not in conflict or changed after candidate', async (t) => {
  const root = await mkRoot(t, 'shiori07-conflict-group-resolve-');
  await writeGroups({ dataRoot: root, scopeId: 'amber', groups: [
    { key: 'g1', title: 'G1', summary: '', order: 10 },
    { key: 'g2', title: 'G2', summary: '', order: 20 },
    { key: 'g3', title: 'G3', summary: '', order: 30 },
  ], expectedRevision: null });
  const { service } = await mkService(t, { root });
  const base = '# G\n\n## A\nalpha\n\n## B\nbeta\n';
  // Case A：alice 改组 g1→g2 并改 A；bob 的重叠候选仍提议 g1。不是 group-conflict，accept-proposed 不得把 g2 重置回 g1。
  await seedTopic(service, 'group-a', base, { group: ['g1'] });
  const aRead = await service.readTopic('group-a', editor('alice'));
  const bRead = await service.readTopic('group-a', editor('bob'));
  assert.equal((await topicEdit(service, 't17d-a1', 'group-a', editor('alice'), aRead.revision, base.replace('alpha', 'alpha alice'), { group: ['g2'] })).status, 'committed');
  const c1 = await topicEdit(service, 't17d-b1', 'group-a', editor('bob'), bRead.revision, base.replace('alpha', 'alpha bob'), { group: ['g1'] });
  assert.equal(c1.status, 'conflict');
  assert.notEqual(c1.reason, 'group-conflict');
  const detail1 = await service.readConflictCandidate(c1.candidateId);
  assert.deepEqual(detail1.group?.current, ['g2']);
  const accepted = await service.resolveConflictCandidate({ candidateId: c1.candidateId, resolution: 'accept-proposed', operationId: 't17d-res-a' });
  assert.equal(accepted.status, 'resolved');
  const afterA = await service.readTopic('group-a');
  assert.equal(afterA.body, base.replace('alpha', 'alpha bob'));
  assert.deepEqual(afterA.group, ['g2']);
  // Case B：候选成形后 carol 把组改为 g3 并改无关段；reject-both 只恢复争议正文，保留 g3 与无关编辑。
  await seedTopic(service, 'group-b', base, { group: ['g1'] });
  const b2Read = await service.readTopic('group-b', editor('bob'));
  const a2Read = await service.readTopic('group-b', editor('alice'));
  assert.equal((await topicEdit(service, 't17d-a2', 'group-b', editor('alice'), a2Read.revision, base.replace('alpha', 'alpha alice'), {})).status, 'committed');
  const c2 = await topicEdit(service, 't17d-b2', 'group-b', editor('bob'), b2Read.revision, base.replace('alpha', 'alpha bob'), {});
  assert.equal(c2.status, 'conflict');
  const carolRead = await service.readTopic('group-b', editor('carol'));
  assert.equal((await topicEdit(service, 't17d-carol', 'group-b', editor('carol'), carolRead.revision, carolRead.body.replace('beta', 'beta carol'), { group: ['g3'] })).status, 'committed');
  const rejected = await service.resolveConflictCandidate({ candidateId: c2.candidateId, resolution: 'reject-both', operationId: 't17d-res-b' });
  assert.equal(rejected.status, 'resolved');
  const afterB = await service.readTopic('group-b');
  assert.deepEqual(afterB.group, ['g3']);
  assert.equal(afterB.body, base.replace('beta', 'beta carol'));
});

test('T18b beforeCommit guard runs inside merge resubmit lock; revocation blocks commit', async (t) => {
  let revoked = false;
  const { root, service } = await mkService(t, { beforeMergeResubmit: async () => { revoked = true; } });
  const base = 'S1: one\n\nS2: two\n\nS3: three\n';
  await seedCore(service, base);
  const ra = await service.readCore(editor('alice'));
  const rb = await service.readCore(editor('bob'));
  assert.equal((await coreEdit(service, 't18b-a', editor('alice'), ra.revision, base.replace('S1: one', 'S1: one alice'))).status, 'committed');
  const calls = [];
  await assert.rejects(
    () => service.mutate({ operationId: 't18b-b', editor: editor('bob'), changes: [{ kind: 'core', expectedRevision: rb.revision, text: base.replace('S2: two', 'S2: two bob') }] }, async () => {
      calls.push('beforeCommit');
      if (revoked) { const error = new Error('authorization revoked before commit'); error.code = 'UNAUTHORIZED'; throw error; }
    }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  assert.equal(revoked, true);
  assert.equal(calls.length, 2);
  assert.equal((await service.readCore()).text, base.replace('S1: one', 'S1: one alice'));
  assert.equal(await fs.readFile(path.join(root, 'scopes', 'amber', 'core.md'), 'utf8'), base.replace('S1: one', 'S1: one alice'));
});

test('T18c persona adapter commit rechecks external beforeCommit; denial blocks card write', async (t) => {
  const root = await mkRoot(t, 'shiori07-conflict-persona-commit-');
  const adapter = createPersonaAdapter({
    dir: path.join(root, 'persona'), scopeId: 'amber',
    maxChars: config.persona.maxChars, lockTimeoutMs: 5000, retryMs: 10,
  });
  const { service } = await mkService(t, { root, personaAdapter: adapter });
  const pBase = '# P\n\n## Tone\nbase\n\n## Style\ncalm\n';
  await personaEdit(service, 't18c-seed', editor('system'), null, pBase);
  const pa = await service.readPersona(editor('alice'));
  const pb = await service.readPersona(editor('bob'));
  assert.equal((await personaEdit(service, 't18c-a', editor('alice'), pa.revision, pBase.replace('base', 'alice tone'))).committed, true);
  const calls = [];
  await assert.rejects(
    () => service.mutate({ operationId: 't18c-b', editor: editor('bob'), changes: [{ kind: 'persona', expectedRevision: pb.revision, text: pBase.replace('calm', 'bob style') }] }, async (ctx) => {
      calls.push(ctx?.mode ?? null);
      const error = new Error('authorization revoked before persona commit'); error.code = 'UNAUTHORIZED'; throw error;
    }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0], 'commit');
  assert.match((await adapter.read()).text, /alice tone/);
  assert.doesNotMatch((await adapter.read()).text, /bob style/);
  assert.equal(await service.conflictStore.isPersonaFrozen('amber'), false);
});

test('T19 uncommitted conflict receipts through tools never claim projected writes or emit updated activity', async (t) => {
  const { service } = await mkService(t);
  const base = '# Doc\n\n## A\nalpha\n\n## B\nbeta\n';
  await seedTopic(service, 'doc', base);
  const aliceEvents = [];
  const bobEvents = [];
  const toolsFor = (actor, events) => createCompatTools({
    service, config: validateConfig({}), now: fixedNow,
    activity: { append: (event) => events.push(event) },
    getSessionInfo: () => ({ sessionId: 'tool-' + actor, actor, scopeId: 'amber' }),
  });
  const aliceTools = toolsFor('alice', aliceEvents);
  const bobTools = toolsFor('bob', bobEvents);
  assert.match((await aliceTools.find((x) => x.name === 'memory_read').execute({ topic: 'doc' })).content, /alpha/);
  assert.match((await bobTools.find((x) => x.name === 'memory_read').execute({ topic: 'doc' })).content, /alpha/);
  const committed = await aliceTools.find((x) => x.name === 'memory_rewrite').execute({ topic: 'doc', operationId: 't19-alice', content: base.replace('alpha', 'alpha alice') });
  assert.equal(committed.committed, true);
  assert.equal(committed.projection, 'written-pending-projection');
  assert.equal(aliceEvents.filter((e) => e.kind === 'updated').length, 1);
  const conflict = await bobTools.find((x) => x.name === 'memory_rewrite').execute({ topic: 'doc', operationId: 't19-bob', content: base.replace('alpha', 'alpha bob') });
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.committed, false);
  assert.equal(conflict.conflictStatus, 'candidate-saved');
  assert.ok(conflict.candidateId);
  assert.equal(conflict.projection, 'not-written');
  assert.equal(conflict.changes.length, 0);
  assert.equal(bobEvents.filter((e) => e.kind === 'updated').length, 0);
  assert.equal((await service.readTopic('doc')).body, base.replace('alpha', 'alpha alice'));
});

test('T17b in-memory conflict port: freeze stacking, auth before replay, applyWrite(mergedBody, meta), op conflict, scoped unfreeze', async () => {
  let allow = true;
  const store = createInMemoryConflictStore({ now: fixedNow, authorize: () => allow });
  const candidate = {
    kind: 'persona', target: 'persona', base: 'base', current: 'A', proposed: 'B',
    baseRevision: 'r0', currentRevision: 'r1', hunks: [], group: null, reason: 'persona-concurrent',
  };
  const first = await store.recordPersonaConflictAndFreeze({ scopeId: 'amber', operationId: 'pf-1', actor: 'a', candidate });
  assert.ok(first.candidateId);
  assert.equal(await store.isPersonaFrozen('amber'), true);
  await assert.rejects(
    async () => await store.recordPersonaConflictAndFreeze({ scopeId: 'amber', operationId: 'pf-2', actor: 'b', candidate: { ...candidate, current: 'C', proposed: 'D' } }),
    (error) => error.code === 'PERSONA_FROZEN',
  );
  assert.equal((await store.listCandidateSummaries({ scopeId: 'amber' })).length, 1);

  allow = false;
  await assert.rejects(
    () => store.readCandidateDetail({ scopeId: 'amber', candidateId: first.candidateId, access: { admin: true } }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => store.resolveCandidate({
      scopeId: 'amber', candidateId: first.candidateId, latestCurrent: 'A', latestRevision: 'r1',
      resolution: 'accept-proposed', operationId: 'rr-1', access: { admin: true },
      applyWrite: async () => { throw new Error('denied resolution must never write'); },
    }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  allow = true;
  let seen = null;
  const resolved = await store.resolveCandidate({
    scopeId: 'amber', candidateId: first.candidateId, latestCurrent: 'A', latestRevision: 'r1',
    resolution: 'accept-proposed', operationId: 'rr-1', access: { admin: true },
    applyWrite: async (...input) => {
      seen = { types: [typeof input[0], typeof input[1]], meta: input[1], body: input[0] };
      return { changes: [{ afterRevision: 'newrev' }] };
    },
  });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.unfreeze, true);
  assert.equal(await store.isPersonaFrozen('amber'), false);
  assert.deepEqual(seen.types, ['string', 'object']);
  assert.equal(seen.body, 'B');
  assert.equal(seen.meta.kind, 'persona');
  assert.equal(seen.meta.key, null);

  allow = false;
  await assert.rejects(
    () => store.resolveCandidate({
      scopeId: 'amber', candidateId: first.candidateId, latestCurrent: 'A', latestRevision: 'r1',
      resolution: 'accept-proposed', operationId: 'rr-1', access: { admin: true },
    }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  allow = true;
  const replay = await store.resolveCandidate({
    scopeId: 'amber', candidateId: first.candidateId, latestCurrent: 'A', latestRevision: 'r1',
    resolution: 'accept-proposed', operationId: 'rr-1', access: { admin: true },
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.status, 'resolved');
  await assert.rejects(
    () => store.resolveCandidate({
      scopeId: 'amber', candidateId: first.candidateId, latestCurrent: 'A', latestRevision: 'r1',
      resolution: 'accept-proposed', operationId: 'rr-1', actor: 'different-actor', access: { admin: true },
      applyWrite: async () => { throw new Error('actor mismatch must not write'); },
    }),
    (error) => error.code === 'OPERATION_CONFLICT',
  );
  await assert.rejects(
    () => store.resolveCandidate({
      scopeId: 'amber', candidateId: first.candidateId, latestCurrent: 'A', latestRevision: 'r1',
      resolution: 'manual', manualBody: 'other payload', operationId: 'rr-1', access: { admin: true },
      applyWrite: async () => { throw new Error('different payload must not write'); },
    }),
    (error) => error.code === 'OPERATION_CONFLICT',
  );

  const topicStore = createInMemoryConflictStore({ now: fixedNow });
  const topicCandidate = await topicStore.recordCandidate({
    scopeId: 'amber', kind: 'topic', target: 'topic:x', base: 'base', current: 'cur', proposed: 'pro',
    hunks: [], reason: 'overlap', operationId: 'tc-1', actor: 'a',
  });
  const topicResolved = await topicStore.resolveCandidate({
    scopeId: 'amber', candidateId: topicCandidate.candidateId, latestCurrent: 'cur', latestRevision: 'r2',
    resolution: 'keep-current', operationId: 'tr-1', access: {},
    applyWrite: async () => ({ changes: [{ afterRevision: 'r3' }] }),
  });
  assert.equal(topicResolved.status, 'resolved');
  assert.equal(topicResolved.unfreeze, false);
  await assert.rejects(
    () => topicStore.resolveCandidate({
      scopeId: 'amber', candidateId: topicCandidate.candidateId, latestCurrent: 'cur', latestRevision: 'r2',
      resolution: 'accept-proposed', operationId: 'tr-1', access: {},
      applyWrite: async () => ({ changes: [{ afterRevision: 'r4' }] }),
    }),
    (error) => error.code === 'OPERATION_CONFLICT',
  );
});


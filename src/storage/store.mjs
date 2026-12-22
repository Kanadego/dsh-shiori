// Shiori P0-STORAGE · 文件仓库核心实现
//
// 磁盘布局（root 内，全部由本模块创建）：
//   scopes/global/core.md | topics/<key>.md     共享 scope（只被 active=global 时写入）
//   scopes/<scopeId>/core.md | topics/<key>.md  私有 scope（写只落这里）
//   journal/<operationId>.json                  持久 prepare/commit/recovery 日志
//   state/current.json                          {generation} 提交代指针（可由 journal 推导重建）
//   staging/<operationId>/                      提交暂存（after/backup 字节）
//   .shiori-lock                                跨进程文件锁
//
// 提交协议（全程持锁）：
//   CAS 校验 → 注入 policy 预算评估（完整可见快照渲染）→ staging 写入+fsync
//   → journal(prepared) → 目标备份 → journal(committing) → 逐文件 rename（rename 前
//   复核哈希，发现手改冲突立即中止回滚）→ journal(committed) → generation 指针 → 清理
//
// 恢复（recover 或任意操作前的自动补账，均持锁）：
//   - prepared 且无应用痕迹 → 干净中止，目标保持 before 态；
//   - committing/部分应用 → 从 staging 补完 rename，补完成功才推进 generation；
//   - 目标出现第三方新内容（哈希既非 before 也非 after）→ 冲突：绝不覆盖新内容，
//     已应用的条目从备份回滚，operation 记为 aborted-with-conflicts；
//   - journal(committed) 但指针落后 → 推进指针。
//   原则：宁可暂留重复内容，绝不丢失已存在的更新内容。

import { promises as fsp } from 'node:fs';
import path from 'node:path';

import {
  StorageError, invalidInput, revisionConflict, budgetRejected, invalidState, notFound, wrapIoError, lockBusy,
} from './errors.mjs';
import {
  sha256Buffer, readFileOrNull, hashFileOrNull, writeFileSynced,
  atomicReplace, fsyncDirBestEffort, isCanonicalIso, isIsoDateOrTimestamp,
  sleep, stableStringify,
} from './fsutil.mjs';
import {
  validateKey, validateScopeId, validateOperationId,
  assertNoCaseCollision, assertNoEscapeViaSymlink, assertRealInsideRoot, joinUnder,
  groupsFilePath,
} from './paths.mjs';
import { withLock } from './lockfile.mjs';
import {
  createTxCoordinator, openTxCoordinator, recoveryIncompleteError, receiptFromJournal,
} from './tx-coordinator.mjs';
import { serializeTopicFile, parseTopicFile, patchTopicIndex } from './frontmatter.mjs';
import {
  computePayloadHash, readJournal, saveJournal, listJournals, newJournal,
} from './journal.mjs';
import { assertEncodableUtf8, decodeUtf8Strict } from './fsutil.mjs';
// S3 分组（0.4）+ P1#7 解环（0.5-1A）：commit 侧组存在性校验复用 core/groups.mjs
// 的纯逻辑（assertGroupsExist / validateGroupsData / 序列化，语义不变）；
// readGroups 的文件 I/O 已下沉到本目录 groups.mjs（锁与原子写与 store 同一套地基）。
// 依赖方向收敛为 storage → core 纯逻辑单向：core/groups.mjs 不再 import 任何
// ../storage/* 模块，依赖图无环。
// 锁可重入（lockfile.mjs withLock 对同 root 的嵌套调用直接执行），commit 持锁
// 期间调用 readGroups 不会死锁。
import {
  assertGroupsExist, GROUPS_VERSION, validateGroupsData, serializeGroupsFile, parseGroupsFile,
} from '../core/groups.mjs';
import { buildIndexProjection } from '../core/index-projection.mjs';
// 0.5 批次 2 A 线：retention/archiveOrigin 枚举与默认值以 core/topics.mjs 为唯一
// 权威（storage → core 单向依赖，与 groups 同向；frontmatter.mjs 已同款引用）。
import { RETENTION_VALUES, ARCHIVE_ORIGIN_VALUES } from '../core/topics.mjs';

// 旧断点（prepare/backup/first-rename/renames/marker）保持兼容；
// 0.7-03 增补 generation（代次更新后）、committed（完成记录/回执落盘后）、before-receipt（返回回执前）。
const FAULT_POINTS = new Set([
  'prepare', 'backup', 'first-rename', 'renames', 'marker',
  'generation', 'committed', 'before-receipt',
]);

function creationFields(meta) {
  return Object.fromEntries(['createdIn', 'createdOn', 'createdByHost']
    .filter(key => meta[key] !== undefined).map(key => [key, meta[key]]));
}

function crashNow() {
  // 故障注入：模拟进程在持久阶段被强杀（仅当 factory 显式传入 faultAfter 时可达）
  process.kill(process.pid, 'SIGKILL');
}

function isHex64(v) {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
}

export async function createFileStore({
  root, activeScopeId, policy, renderL1, config,
  lockTimeoutMs = 10_000, retryMs = 50, faultAfter = null,
  stateRoot = null, txCoordinator = null, beforeCommit = null,
}) {
  if (typeof root !== 'string' || root.trim() === '') {
    throw invalidInput('root 必须显式提供（无隐式 home 默认值）');
  }
  if (!path.isAbsolute(root)) {
    throw invalidInput('root 必须是绝对路径', { root });
  }
  validateScopeId(activeScopeId ?? '');
  if (typeof policy !== 'function') {
    throw invalidInput('policy（A.evaluateMutation 或等价 stub）必须显式注入');
  }
  if (typeof renderL1 !== 'function') {
    throw invalidInput('renderL1（A.renderL1 或等价 stub）必须显式注入');
  }
  validateConfigShape(config);
  if (faultAfter !== null && !FAULT_POINTS.has(faultAfter)) {
    throw invalidInput(`faultAfter 只支持 ${[...FAULT_POINTS].join('/')}`, { faultAfter });
  }
  if (beforeCommit !== null && typeof beforeCommit !== 'function') {
    throw invalidInput('beforeCommit 必须注入为函数（或 null）');
  }
  if (stateRoot !== null && (typeof stateRoot !== 'string' || stateRoot.length === 0)) {
    throw invalidInput('stateRoot 显式提供时必须是非空路径字符串；不参与数据锁归属');
  }

  await fsp.mkdir(root, { recursive: true });
  // 物理根经 path-canon 归一（Windows 大小写 / Junction / 尾分隔符）；协调目录与锁
  // 只认这个物理 dataRoot，绝不按各宿主自己的 stateRoot 分裂成两套。
  const rootReal = createTxCoordinator({ root }).rootReal;

  // R4：任何创建/读写之前，先验证已存在的管理路径没有越根 symlink/junction。
  // scopes/<active>、topics、journal、state、staging 都可能被预先植入链接。
  const managedRels = [
    ['scopes'],
    ['scopes', 'global'],
    ['scopes', 'global', 'topics'],
    ['scopes', activeScopeId],
    ['scopes', activeScopeId, 'topics'],
    ['journal'],
    ['state'],
    ['staging'],
  ];
  for (const rel of managedRels) {
    const p = joinUnder(rootReal, ...rel);
    try {
      await fsp.access(p);
    } catch {
      continue; // 不存在：将由下方 mkdir 以普通目录创建
    }
    await assertNoEscapeViaSymlink(rootReal, p);
  }
  // scopes/ 目录大小写互斥：Windows 下 scopes/Amber 会与既有 scopes/amber 合并
  const scopesDir = joinUnder(rootReal, 'scopes');
  try {
    await fsp.access(scopesDir);
    await assertNoCaseCollision(scopesDir, activeScopeId);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const dirs = {
    globalScope: joinUnder(rootReal, 'scopes', 'global'),
    activeScope: joinUnder(rootReal, 'scopes', activeScopeId),
    journal: joinUnder(rootReal, 'journal'),
    state: joinUnder(rootReal, 'state'),
    staging: joinUnder(rootReal, 'staging'),
  };
  for (const dir of [dirs.globalScope, dirs.activeScope, dirs.journal, dirs.state, dirs.staging]) {
    await fsp.mkdir(dir, { recursive: true });
  }
  await fsp.mkdir(path.join(dirs.globalScope, 'topics'), { recursive: true });
  await fsp.mkdir(path.join(dirs.activeScope, 'topics'), { recursive: true });

  // 创建后 realpath 复核（防 TOCTOU / mkdir 跟随竞态链接）
  for (const rel of managedRels) {
    const p = joinUnder(rootReal, ...rel);
    // eslint-disable-next-line no-await-in-loop
    const real = await fsp.realpath(p);
    assertRealInsideRoot(rootReal, real);
  }

  let coordinator = txCoordinator;
  if (coordinator === null || coordinator === undefined) {
    coordinator = await openTxCoordinator({ rootReal, beforeCommit });
  } else {
    if (typeof coordinator !== 'object' || typeof coordinator.readState !== 'function') {
      throw invalidInput('txCoordinator 注入对象必须提供 readState 等协调接口');
    }
    if (typeof coordinator.ensureInitialized === 'function') await coordinator.ensureInitialized();
  }

  return new FileStore({
    rootReal, activeScopeId, policy, renderL1, config,
    lockTimeoutMs, retryMs, faultAfter, dirs,
    stateRoot, coordinator, beforeCommit,
  });
}

function validateConfigShape(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw invalidInput('config 必须是已校验的完整配置对象');
  }
  const core = config.core;
  if (!core || typeof core !== 'object') {
    throw invalidInput('config.core 缺失（B 只做结构健全性检查，业务校验属 A）');
  }
  for (const field of ['targetChars', 'hardCapChars', 'softRatio', 'hardRatio']) {
    const v = core[field];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw invalidInput(`config.core.${field} 必须为正数`, { got: v });
    }
  }
}

class FileStore {
  constructor({ rootReal, activeScopeId, policy, renderL1, config, lockTimeoutMs, retryMs, faultAfter, dirs, stateRoot, coordinator, beforeCommit }) {
    this.rootReal = rootReal;
    this.stateRoot = stateRoot;
    this.coordinator = coordinator;
    this.txCoordinator = coordinator;
    this.beforeCommit = beforeCommit;
    this.activeScopeId = activeScopeId;
    this.policy = policy;
    this.renderL1 = renderL1;
    this.config = config;
    this.lockTimeoutMs = lockTimeoutMs;
    this.retryMs = retryMs;
    this.faultAfter = faultAfter;
    this.dirs = dirs;
    /** @type {{shadow: Array, legacy: Array}} 最近一次扫描的异常清单（legacy 恒为空：裸 md 现已直接抛错） */
    this.lastScan = { shadow: [], legacy: [] };
  }

  // ---------- 路径 ----------

  coreFile(scopeId) {
    return joinUnder(this.rootReal, 'scopes', scopeId, 'core.md');
  }

  topicsDir(scopeId) {
    return joinUnder(this.rootReal, 'scopes', scopeId, 'topics');
  }

  topicFile(scopeId, key) {
    return joinUnder(this.rootReal, 'scopes', scopeId, 'topics', `${key}.md`);
  }

  pointerFile() {
    return joinUnder(this.rootReal, 'state', 'current.json');
  }

  // ---------- 锁 ----------

  withLock(fn) {
    return withLock(this.rootReal, { timeoutMs: this.lockTimeoutMs, retryMs: this.retryMs }, fn);
  }

  /**
   * 无锁乐观读：读取本身不获取跨进程锁，只观察协调状态 seq。写方在修改任何正文前
   * 进入 committing/recovering 并推进 seq，结束后回 idle 再推进；读方发现 seq 或状态
   * 变化即重试，因此拿到的 core/topics/groups/generation 属于同一完整代。
   * 只读路径永不取恢复锁、永不调用 recover()；遇到非稳定协调状态只等待写方回 idle，超时抛 LOCK_BUSY。
   */
  async #withReadView(fn) {
    const deadline = Date.now() + Math.max(this.lockTimeoutMs, 1);
    const hasMarker = async () => (typeof this.coordinator.hasRecoveryMarker === 'function'
      ? await this.coordinator.hasRecoveryMarker() : false);
    for (;;) {
      const st = await this.coordinator.readState();
      const marker = await hasMarker();
      if (st.status === 'idle' && !marker) {
        let result;
        try {
          result = await fn(st);
        } catch (err) {
          const after = await this.coordinator.readState().catch(() => null);
          if (after && (after.seq !== st.seq || after.status !== 'idle')) {
            if (Date.now() >= deadline) {
              throw lockBusy('并发提交期间读取重试超时（读取未持有写锁）', { phase: 'read-retry' });
            }
            continue;
          }
          throw err;
        }
        const after = await this.coordinator.readState();
        if (after.status === 'idle' && after.seq === st.seq) return result;
        if (Date.now() >= deadline) {
          throw lockBusy('并发提交期间读取重试超时（读取未持有写锁）', { phase: 'read-retry', seqBefore: st.seq, seqAfter: after.seq });
        }
        continue;
      }
      // 恢复未完成的稳定终态，或 idle + 持久恢复标记（外部标记/异常残留）：写方一律被阻止。
      // 读方只按同一 seq 乐观读当前磁盘视图，绝不隐式调用 recover() 或清除标记。
      if (st.status === 'recovery-incomplete' || (st.status === 'idle' && marker)) {
        let result;
        try {
          result = await fn(st);
        } catch (err) {
          const after = await this.coordinator.readState().catch(() => null);
          if (after && (after.seq !== st.seq || after.status !== st.status)) {
            if (Date.now() >= deadline) {
              throw lockBusy('恢复状态变化期间读取重试超时（读取未持有写锁）', { phase: 'read-retry', stateStatus: st.status });
            }
            continue;
          }
          throw err;
        }
        const after = await this.coordinator.readState();
        if (after.status === st.status && after.seq === st.seq) return result;
        if (Date.now() >= deadline) {
          throw lockBusy('恢复状态变化期间读取重试超时（读取未持有写锁）', {
            phase: 'read-retry', stateStatus: st.status, seqBefore: st.seq, seqAfter: after.seq,
          });
        }
        continue;
      }
      if (marker) {
        // 标记在场但状态非稳定终态：恢复未完成只能显式 recover() 处理，只读路径不得清标记。
        if (Date.now() >= deadline) {
          throw lockBusy('恢复未完成且带恢复标记，读取等待超时（不隐式清理标记）', {
            phase: 'read-wait', stateStatus: st.status, seq: st.seq, operationId: st.operationId ?? null, recoveryIncomplete: true,
          });
        }
        await sleep(this.retryMs);
        continue;
      }
      if (Date.now() >= deadline) {
        throw lockBusy('协调器尚未空闲，读取等待超时（读取未持有写锁）', {
          phase: 'read-wait', stateStatus: st.status, seq: st.seq, operationId: st.operationId ?? null,
        });
      }
      // 提交/恢复持锁的极短窗口：只读路径绝不调用 recover()（不取锁、不改协调态、不清标记），
      // 仅等待写方回到 idle/recovery-incomplete 后由上方分支按乐观 seq 读取。
      await sleep(this.retryMs);
    }
  }

  /** 只读代次（不修复/不写盘），供无锁读取路径使用。 */
  async #readGenerationReadOnly() {
    const raw = await readFileOrNull(this.pointerFile());
    if (raw !== null) {
      try {
        const p = JSON.parse(raw.toString('utf8'));
        if (Number.isInteger(p.generation) && p.generation >= 0) return p.generation;
      } catch { /* 推导 */ }
    }
    const journals = await listJournals(this.rootReal);
    let max = 0;
    for (const j of journals) {
      if (!j.corrupted && j.phase === 'committed' && Number.isInteger(j.generationAfter)) {
        max = Math.max(max, j.generationAfter);
      }
    }
    return max;
  }

  // ---------- 读取 ----------

  /**
   * 当前可见快照：core（含 active→global fallback）+ 可见 topics（active 优先去重、
   * 稳定 key 排序）。必须在锁内调用。不可解析文件记入 lastScan.shadow，不中断列举；
   * legacy 裸 md（无 front-matter）属非法数据，直接抛错（见下方扫描分支）。
   */
  async #effectiveView() {
    const shadow = [];

    // core：active 不存在才 fallback global；空文件不触发 fallback。
    // 磁盘字节严格 UTF-8 解码：损坏文件显式 INVALID_STATE，不静默替换（R6）。
    const activeCoreFile = this.coreFile(this.activeScopeId);
    await assertNoEscapeViaSymlink(this.rootReal, activeCoreFile);
    const activeBytes = await readFileOrNull(activeCoreFile);
    let core;
    if (activeBytes !== null) {
      core = {
        text: decodeUtf8Strict(activeBytes, `core.md(${this.activeScopeId})`),
        revision: sha256Buffer(activeBytes),
        scopeId: this.activeScopeId,
      };
    } else if (this.activeScopeId !== 'global') {
      const globalCoreFile = this.coreFile('global');
      await assertNoEscapeViaSymlink(this.rootReal, globalCoreFile);
      const globalBytes = await readFileOrNull(globalCoreFile);
      if (globalBytes !== null) {
        core = {
          text: decodeUtf8Strict(globalBytes, 'core.md(global)'),
          revision: sha256Buffer(globalBytes),
          scopeId: 'global',
        };
      } else {
        core = { text: '', revision: null, scopeId: this.activeScopeId };
      }
    } else {
      core = { text: '', revision: null, scopeId: 'global' };
    }

    // topics：global 先扫、active 后扫（同 key 由 active 覆盖 global）
    const scopesToList = this.activeScopeId === 'global'
      ? ['global'] : ['global', this.activeScopeId];
    const byKey = new Map();
    for (const scopeId of scopesToList) {
      const dir = this.topicsDir(scopeId);
      await assertNoEscapeViaSymlink(this.rootReal, dir);
      let names;
      try {
        names = await fsp.readdir(dir);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw wrapIoError(`readdir ${dir}`, err);
      }
      for (const name of names) {
        if (!name.endsWith('.md')) {
          shadow.push({ file: path.join(dir, name), reason: '非 .md 文件，已跳过' });
          continue;
        }
        const stem = name.slice(0, -3);
        const file = path.join(dir, name);
        let key;
        try {
          key = validateKey(stem);
        } catch (err) {
          shadow.push({ file, reason: `文件名不符合 key 规范: ${err.message}` });
          continue;
        }
        // 单个 topic 文件也可能是越根链接：越界的进影子报告并跳过（R4）
        try {
          await assertNoEscapeViaSymlink(this.rootReal, file);
        } catch (err) {
          shadow.push({ file, reason: `越根 symlink/junction: ${err.message}` });
          continue;
        }
        const raw = await readFileOrNull(file);
        if (raw === null) continue;
        const revision = sha256Buffer(raw);
        let parsed;
        try {
          parsed = parseTopicFile(raw); // 内部严格解码（R6）
        } catch (err) {
          shadow.push({ file, reason: `front-matter 无法解析: ${err.message}` });
          continue;
        }
        if (!parsed.hasFrontMatter) {
          // legacy 裸 md（无 front-matter）属非法数据：不提供只读兼容、不静默跳过，
          // 直接抛错（错误带文件名与完整路径），阻止整个加载。
          throw invalidState(
            `topic 文件 "${name}"（${file}）缺少 front-matter，属非法数据；`
            + '请补全 YAML front-matter 或移除该文件后重试',
          );
        }
        // S3：group/pinned 是一等可选字段（parseTopicFile 缺省补 [] / false），
        // 0.5 A 线：retention/archiveOrigin 同款缺省读取（standing / manual），
        // 不回写磁盘——老文件 front-matter 原样保留。
        const { meta, body, group, pinned, retention, archiveOrigin } = parsed;
        if (meta.key !== key) {
          shadow.push({ file, reason: `front-matter key "${meta.key}" 与文件名 "${key}" 不一致，已跳过` });
          continue;
        }
        if (meta.scopeId !== scopeId) {
          shadow.push({ file, reason: `front-matter scopeId "${meta.scopeId}" 与所在 scope "${scopeId}" 不一致，已跳过` });
          continue;
        }
        if (meta.summary.length > 60) {
          shadow.push({ file, reason: `summary 超 60 UTF16（${meta.summary.length}），手改无效，已跳过` });
          continue;
        }
        if (meta.summary.includes('\n') || meta.summary.includes('\r')) {
          shadow.push({ file, reason: 'summary 含换行（会破坏索引行结构），已跳过' });
          continue;
        }
        // 归档标记读取降级（P2-2/A2）：手改的 archivedAt 若不是规范 ISO 串，
        // 不照收成归档时间——按「未归档」处理（字段省略），与写入侧同口径。
        byKey.set(key, {
          key, title: meta.title, summary: meta.summary, scopeId,
          revision, updated: meta.updated, body, group, pinned,
          ...creationFields(meta),
          ...(meta.archiveRecord ? { archiveRecord: meta.archiveRecord } : {}),
          ...(meta.groupLocked === 'true' ? { groupLocked: true } : {}),
          ...(meta.indexVisibility ? { indexVisibility: meta.indexVisibility } : {}),
          ...(meta.visibility === 'public' ? { visibility: 'public' } : {}),
          // 0.5 A 线：保留策略两字段随解析结果透传（缺省即 standing / manual）
          retention, archiveOrigin,
          ...(isCanonicalIso(meta.archivedAt) ? { archivedAt: meta.archivedAt } : {}),
        });
      }
    }
    const topics = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    this.lastScan = { shadow, legacy: [] };
    return { core, topics };
  }

  async readCore() {
    return this.#withReadView(async () => {
      const { core } = await this.#effectiveView();
      return { text: core.text, revision: core.revision, scopeId: core.scopeId };
    });
  }

  async listTopics() {
    return this.#withReadView(async () => {
      const { topics } = await this.#effectiveView();
      return topics;
    });
  }

  async readTopic(key) {
    validateKey(key);
    return this.#withReadView(async () => {
      for (const scopeId of this.activeScopeId === 'global' ? ['global'] : [this.activeScopeId, 'global']) {
        const file = this.topicFile(scopeId, key);
        await assertNoEscapeViaSymlink(this.rootReal, file);
        const raw = await readFileOrNull(file);
        if (raw === null) continue;
        const parsed = parseTopicFile(raw); // 内部严格解码（R6）
        if (!parsed.hasFrontMatter) {
          // legacy 裸 md（无 front-matter）属非法数据：不提供只读兼容，直接抛错
          throw invalidState(
            `topic 文件 "${path.basename(file)}"（${file}）缺少 front-matter，属非法数据；`
            + '请补全 YAML front-matter 或移除该文件后重试',
          );
        }
        const { meta, body } = parsed;
        if (meta.key !== key) {
          throw invalidState(`topic "${key}" 的 front-matter key "${meta.key}" 与文件名不一致`, { file });
        }
        if (meta.scopeId !== scopeId) {
          throw invalidState(`topic "${key}" 的 front-matter scopeId "${meta.scopeId}" 与所在 scope 不一致`, { file });
        }
        if (meta.summary.length > 60) {
          throw invalidState(`topic "${key}" 的 summary 超 60 UTF16（手改无效）`, { file });
        }
        if (meta.summary.includes('\n') || meta.summary.includes('\r')) {
          throw invalidState(`topic "${key}" 的 summary 含换行（破坏索引行结构）`, { file });
        }
        // 归档标记读取降级（P2-2/A2）：手改的垃圾串按「未归档」处理，不照收。
        // S3：group/pinned 随解析结果返回（缺省 [] / false，不回写磁盘）。
        // 0.5 A 线：retention/archiveOrigin 同款（缺省 standing / manual）。
        return {
          key, title: meta.title, summary: meta.summary, scopeId,
          revision: sha256Buffer(raw), updated: meta.updated, body,
          ...creationFields(meta),
          ...(meta.archiveRecord ? { archiveRecord: meta.archiveRecord } : {}),
          group: parsed.group, pinned: parsed.pinned,
          ...(parsed.meta.groupLocked === 'true' ? { groupLocked: true } : {}),
          ...(parsed.meta.indexVisibility ? { indexVisibility: parsed.meta.indexVisibility } : {}),
          ...(parsed.meta.visibility === 'public' ? { visibility: 'public' } : {}),
          retention: parsed.retention, archiveOrigin: parsed.archiveOrigin,
          ...(isCanonicalIso(meta.archivedAt) ? { archivedAt: meta.archivedAt } : {}),
        };
      }
      throw notFound(`topic "${key}" 在可见 scope 中不存在`, { key, activeScopeId: this.activeScopeId });
    });
  }

  // 读组清单不取跨进程锁（与无锁读取同一栅栏）：groups.json 本身是原子替换的单文件，
  // 多文件一致性由协调器 state.seq 保证。写路径仍在 store lock 内调用本方法。
  async #groupsLocked() {
    const file = groupsFilePath(this.rootReal, this.activeScopeId);
    await assertNoEscapeViaSymlink(this.rootReal, file);
    const raw = await readFileOrNull(file);
    if (raw === null) return { groups: [], groupsRevision: null };
    const data = parseGroupsFile(raw, `groups.json(${this.activeScopeId})`);
    return { groups: data.groups, groupsRevision: sha256Buffer(raw) };
  }

  async snapshot({ includeGroups = false } = {}) {
    return this.#withReadView(async () => {
      const generation = await this.#readGenerationReadOnly();
      const { core, topics } = await this.#effectiveView();
      return {
        generation,
        ...(includeGroups ? await this.#groupsLocked() : {}),
        core: { text: core.text, revision: core.revision, scopeId: core.scopeId },
        topics,
      };
    });
  }

  async legacyReport() {
    return this.#withReadView(async () => {
      await this.#effectiveView();
      return { shadow: this.lastScan.shadow, legacy: this.lastScan.legacy };
    });
  }

  async diagnostics() {
    const generation = await this.#readGenerationReadOnly();
    const journals = await listJournals(this.rootReal);
    const state = await this.coordinator.readState();
    return {
      root: this.rootReal,
      activeScopeId: this.activeScopeId,
      stateRoot: this.stateRoot,
      generation,
      journalCount: journals.length,
      lastScan: this.lastScan,
      faultAfter: this.faultAfter,
      coordinator: { status: state.status, seq: state.seq, operationId: state.operationId ?? null },
    };
  }

  // ---------- generation 指针 ----------

  async #readGenerationLocked() {
    const raw = await readFileOrNull(this.pointerFile());
    if (raw !== null) {
      try {
        const p = JSON.parse(raw.toString('utf8'));
        if (Number.isInteger(p.generation) && p.generation >= 0) return p.generation;
      } catch { /* 损坏 → 推导 */ }
    }
    // 指针缺失/损坏：从 committed journal 推导并修复
    const journals = await listJournals(this.rootReal);
    let max = 0;
    for (const j of journals) {
      if (!j.corrupted && j.phase === 'committed' && Number.isInteger(j.generationAfter)) {
        max = Math.max(max, j.generationAfter);
      }
    }
    await this.#writeGenerationLocked(max, 'derived');
    return max;
  }

  async #writeGenerationLocked(generation, lastOperationId) {
    await atomicReplace(this.pointerFile(), Buffer.from(JSON.stringify({
      generation, lastOperationId, updatedAt: new Date().toISOString(),
    }, null, 2), 'utf8'));
  }

  // ---------- 提交 ----------

  // 只允许同一范围、同一已确认请求取回回执。普通事务仍走完整 payloadHash 比对。
  async readApprovedCommit(operationId, approvalDigest) {
    validateOperationId(operationId);
    if (!isHex64(approvalDigest)) throw invalidInput('invalid approval digest');
    return this.withLock(async () => {
      const entry = await readJournal(this.rootReal, operationId);
      if (!entry || entry.phase !== 'committed') return null;
      if (entry.scopeId !== this.activeScopeId || entry.operationId !== operationId ||
          entry.approvalDigest !== approvalDigest) {
        throw revisionConflict('operationId 已被其他请求使用', { operationId });
      }
      if (!isCanonicalIso(entry.approvedAt) || !Array.isArray(entry.result?.changes)) {
        throw invalidState('已提交的确认回执不完整', { operationId });
      }
      return { approvedAt: entry.approvedAt, result: entry.result };
    });
  }

  #viewFingerprint(generation, view, prior) {
    const topics = view.topics.map((t) => ({ key: t.key, scopeId: t.scopeId, revision: t.revision }))
      .sort((a, b) => (a.key === b.key ? (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0) : (a.key < b.key ? -1 : 1)));
    return sha256Buffer(stableStringify({
      scopeId: this.activeScopeId,
      generation,
      core: { scopeId: view.core.scopeId, revision: view.core.revision },
      topics,
      groupsRevision: prior.groupsRevision ?? null,
    }));
  }

  async #runBeforeCommit(hooks, ctx) {
    const ordered = Array.isArray(hooks) ? hooks : [hooks];
    for (const hook of ordered) {
      if (typeof hook !== 'function') continue;
      const result = await hook(ctx);
      if (result === false || (result && typeof result === 'object' && result.allowed === false)) {
        const code = result && typeof result.code === 'string' && result.code.length > 0
          ? result.code : 'TX_BEFORE_COMMIT_REJECTED';
        const message = result && typeof result.reason === 'string' && result.reason.length > 0
          ? result.reason : 'beforeCommit 复核拒绝提交（未写入任何正文/日志）';
        const extra = result && result.details && typeof result.details === 'object' ? result.details : {};
        throw new StorageError(code, message, { phase: 'before-commit', operationId: ctx.operationId, ...extra });
      }
    }
  }

  #beforeCommitContext({ hookPhase, operationId, expectedGeneration, generation, payloadHash, changes, approvalDigest, approvedAt, entries, existing, journal }) {
    return {
      phase: hookPhase,
      replay: hookPhase === 'replay',
      operationId,
      scopeId: this.activeScopeId,
      rootReal: this.rootReal,
      stateRoot: this.stateRoot,
      expectedGeneration: expectedGeneration ?? null,
      currentGeneration: generation,
      gatingGeneration: generation,
      payloadHash,
      changes,
      approvalDigest: approvalDigest ?? null,
      approvedAt: approvedAt ?? null,
      entries: entries.map((e) => ({
        index: e.index, kind: e.kind, key: e.key ?? null, file: e.file,
        beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
      })),
      existing: existing ? {
        operationId: existing.operationId, phase: existing.phase, payloadHash: existing.payloadHash,
        generationBefore: existing.generationBefore ?? null, generationAfter: existing.generationAfter ?? null,
        result: existing.result ?? null,
      } : null,
      journal: journal ? { operationId: journal.operationId, generationBefore: journal.generationBefore, generationAfter: journal.generationAfter } : null,
    };
  }

  /**
   * 锁外准备：在无锁乐观读视图里完成 CAS/格式/组/渲染/预算（policy/render/checkIndex 可慢、可思考）。
   * 不写任何盘；真正落盘在短锁内再次复核代次、指纹与 CAS 后执行。
   */
  async #prepareCommit({ operationId, expectedGeneration, changes, groupsRequest, payloadHash, approvalDigest, approvedAt, checkIndex }) {
    const base = await this.#withReadView(async () => {
      const generation = await this.#readGenerationReadOnly();
      if (expectedGeneration !== undefined && expectedGeneration !== null && expectedGeneration !== generation) {
        throw revisionConflict('generation 已前进（expectedGeneration 与当前不一致）', {
          expectedGeneration, currentGeneration: generation,
        });
      }
      const seenTargets = new Set();
      const entries = [];
      let coreChangeCount = 0;
      for (let i = 0; i < changes.length; i += 1) {
        const change = changes[i];
        if (!change || typeof change !== 'object' || Array.isArray(change)) {
          throw invalidInput(`changes[${i}] 必须是对象`);
        }
        if (change.scopeId !== undefined) {
          throw invalidInput(`changes[${i}].scopeId 不允许出现在工具 payload（写只到 active scope）`);
        }
        if (change.kind !== 'core' && change.kind !== 'topic') {
          throw invalidInput(`changes[${i}].kind 只支持 "core" | "topic"`, { kind: change.kind });
        }
        if (change.kind === 'core') coreChangeCount += 1;
        if (coreChangeCount > 1) throw invalidInput('一次提交最多一个 core 变更');
        if (!('expectedRevision' in change)) {
          throw invalidInput(`changes[${i}].expectedRevision 必须显式提供（新文件为 null）`);
        }
        const exp = change.expectedRevision;
        if (exp !== null && !isHex64(exp)) {
          throw invalidInput(`changes[${i}].expectedRevision 必须是 null 或 64 位 hex`, { got: exp });
        }
        let file; let buffer; let key;
        if (change.kind === 'core') {
          if (typeof change.text !== 'string') throw invalidInput(`changes[${i}].text（core 正文）必须是字符串`);
          assertEncodableUtf8(change.text, `changes[${i}].text`);
          file = this.coreFile(this.activeScopeId);
          buffer = Buffer.from(change.text, 'utf8');
        } else {
          if (typeof change.key !== 'string') throw invalidInput(`changes[${i}].key（topic）必须是字符串`);
          key = validateKey(change.key);
          file = this.topicFile(this.activeScopeId, key);
          if (change.indexPatch === undefined) buffer = this.#buildTopicBuffer(i, key, change);
          else if (exp === null || 'text' in change || 'topic' in change) {
            throw invalidInput('目录调整只能修改已有专题的元数据');
          }
        }
        const targetId = `${change.kind}:${key ?? ''}`;
        if (seenTargets.has(targetId)) throw invalidInput(`changes[${i}] 与同批其他变更重复（${targetId}）`);
        seenTargets.add(targetId);
        await assertNoEscapeViaSymlink(this.rootReal, file);
        if (change.kind === 'topic') await assertNoCaseCollision(path.dirname(file), path.basename(file));
        const current = await hashFileOrNull(file);
        if (current === null && exp !== null) {
          throw revisionConflict('目标文件不存在但 expectedRevision 非 null', { file, expectedRevision: exp, actualRevision: null });
        }
        if (current !== null && exp === null) {
          throw revisionConflict('目标文件已存在但 expectedRevision 为 null（已有文件必须提供哈希）', { file, actualRevision: current });
        }
        if (current !== null && exp !== null && current !== exp) {
          throw revisionConflict('revision CAS 失败：磁盘内容与期望哈希不一致（含手改检测）', {
            file, expectedRevision: exp, actualRevision: current,
          });
        }
        if (change.kind === 'topic' && change.indexPatch !== undefined) {
          const raw = await readFileOrNull(file);
          if (!raw || sha256Buffer(raw) !== exp) throw revisionConflict('专题已变化，请重新预览');
          buffer = patchTopicIndex(raw, change.indexPatch, key, this.activeScopeId);
        }
        entries.push({
          change, index: i, kind: change.kind, key, file, buffer,
          beforeRevision: current, afterRevision: sha256Buffer(buffer),
          stagingFile: joinUnder(this.rootReal, 'staging', operationId, `after-${i}.bin`),
          backupFile: joinUnder(this.rootReal, 'staging', operationId, `backup-${i}.bin`),
        });
      }

      let groupsEntry = null;
      if (groupsRequest !== null) {
        const file = groupsFilePath(this.rootReal, this.activeScopeId);
        await assertNoEscapeViaSymlink(this.rootReal, file);
        const raw = await readFileOrNull(file);
        const current = raw === null ? null : sha256Buffer(raw);
        if (current !== groupsRequest.expectedRevision) {
          throw revisionConflict('groups.json revision CAS 失败：磁盘内容与期望哈希不一致（含手改检测）', {
            file, expectedRevision: groupsRequest.expectedRevision, actualRevision: current,
          });
        }
        const beforeData = raw === null
          ? { version: GROUPS_VERSION, groups: [] }
          : parseGroupsFile(raw, `groups.json(${this.activeScopeId})`);
        const buffer = serializeGroupsFile(groupsRequest.data);
        groupsEntry = {
          change: { kind: 'groups' }, index: entries.length, kind: 'groups', key: undefined, file, buffer,
          beforeGroups: beforeData.groups, afterGroups: groupsRequest.data.groups,
          beforeRevision: current, afterRevision: sha256Buffer(buffer),
          stagingFile: joinUnder(this.rootReal, 'staging', operationId, `after-${entries.length}.bin`),
          backupFile: joinUnder(this.rootReal, 'staging', operationId, `backup-${entries.length}.bin`),
        };
        entries.push(groupsEntry);
      }
      const prior = groupsEntry
        ? { groups: groupsEntry.beforeGroups, groupsRevision: groupsEntry.beforeRevision }
        : await this.#groupsLocked();
      const view = await this.#effectiveView();
      const fingerprint = this.#viewFingerprint(generation, view, prior);
      return { generation, entries, groupsEntry, prior, view, fingerprint };
    });

    const { generation, entries, groupsEntry, prior, view, fingerprint } = base;
    const beforeGroups = prior.groups;
    const afterGroups = groupsEntry?.afterGroups ?? beforeGroups;
    if (checkIndex) checkIndex({ ...view, ...prior, generation });
    this.#assertCommitGroupsExist(entries, { version: GROUPS_VERSION, groups: afterGroups });

    const currentRendered = buildIndexProjection({
      activeScopeId: this.activeScopeId, coreText: view.core.text, topics: view.topics, groups: beforeGroups,
    }, this.renderL1);
    if (!currentRendered || typeof currentRendered.text !== 'string') {
      throw invalidInput('renderL1 必须返回 {text,chars,bytes,indexText}');
    }
    const candidateCoreText = entries.some((e) => e.kind === 'core')
      ? entries.find((e) => e.kind === 'core').change.text
      : view.core.text;
    const topicMap = new Map(view.topics.map((t) => [t.key, t]));
    for (const e of entries) {
      if (e.kind !== 'topic') continue;
      const parsed = parseTopicFile(e.buffer);
      const meta = parsed.hasFrontMatter ? parsed.meta : null;
      topicMap.set(e.key, {
        key: e.key, title: meta ? meta.title : e.key, summary: meta ? meta.summary : '',
        scopeId: this.activeScopeId, revision: e.afterRevision, updated: meta ? meta.updated : null,
        body: parsed.hasFrontMatter ? parsed.body : e.buffer.toString('utf8'),
        group: parsed.group, pinned: parsed.pinned,
        ...(meta?.groupLocked === 'true' ? { groupLocked: true } : {}),
        ...(meta?.indexVisibility ? { indexVisibility: meta.indexVisibility } : {}),
        ...(meta?.visibility === 'public' ? { visibility: 'public' } : {}),
        retention: parsed.retention, archiveOrigin: parsed.archiveOrigin,
        ...(meta?.archivedAt ? { archivedAt: meta.archivedAt } : {}),
      });
    }
    const candidateTopics = [...topicMap.values()]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    if (groupsEntry !== null) {
      const afterKeys = new Set(groupsEntry.afterGroups.map((g) => g.key));
      const removedKeys = groupsEntry.beforeGroups.map((g) => g.key).filter((k) => !afterKeys.has(k));
      if (removedKeys.length > 0) {
        const offenders = candidateTopics
          .filter((t) => t.scopeId === this.activeScopeId && t.group.some((g) => removedKeys.includes(g)))
          .map((t) => ({ key: t.key, group: t.group }));
        if (offenders.length > 0) {
          throw invalidState(
            `组 "${removedKeys.join('、')}" 正在本事务删除，但提交复核发现仍有 topic 挂载`
            + `（${offenders.map((o) => o.key).join('、')}）——本事务整体回滚（改挂与删组均未生效），`
            + '请重跑删组（重跑会把这些新成员一并迁移）',
            { removedKeys, offenders },
          );
        }
      }
    }
    const oldKeys = new Set(beforeGroups.map((g) => g.key));
    const newKeys = new Set(afterGroups.map((g) => g.key));
    const originalTopics = new Set(view.topics.map((t) => t.key));
    for (const t of candidateTopics) {
      if (newKeys.has(t.key) && (!oldKeys.has(t.key) || !originalTopics.has(t.key))) {
        throw invalidInput('专题和分组不能共用标识，请更换标识', { key: t.key });
      }
    }
    const candidateRendered = buildIndexProjection({
      activeScopeId: this.activeScopeId, coreText: candidateCoreText, topics: candidateTopics, groups: afterGroups,
    }, this.renderL1);
    if (!candidateRendered || typeof candidateRendered.text !== 'string') {
      throw invalidInput('renderL1 必须返回 {text,chars,bytes,indexText}');
    }
    const policyResult = await this.policy({
      currentText: currentRendered.text, candidateText: candidateRendered.text, config: this.config,
    });
    if (!policyResult || typeof policyResult.allowed !== 'boolean') {
      throw invalidInput('policy 必须返回含布尔 allowed 的结果');
    }
    const budget = {
      ...policyResult,
      currentChars: policyResult.currentChars ?? currentRendered.text.length,
      candidateChars: policyResult.candidateChars ?? candidateRendered.text.length,
    };
    if (policyResult.allowed !== true) {
      throw budgetRejected(`预算策略拒绝本次提交: ${policyResult.reason ?? '未提供原因'}`, { budget });
    }

    const journal = newJournal({
      operationId,
      scopeId: this.activeScopeId,
      payloadHash,
      generationBefore: generation,
      generationAfter: generation + 1,
      changes: entries.map((e) => ({
        index: e.index, kind: e.kind, key: e.key, file: e.file,
        stagingFile: e.stagingFile, backupFile: e.backupFile,
        beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
      })),
    });
    if (approvedAt !== undefined) {
      journal.approvalDigest = approvalDigest;
      journal.approvedAt = approvedAt;
    }
    journal.budget = budget;
    return { generation, entries, groupsEntry, prior, view, fingerprint, journal };
  }

  async commit(plan, checkIndex, commitOptions = {}) {
    const { operationId, expectedGeneration, changes, groups, approvalDigest, approvedAt, beforeCommit } = plan ?? {};
    validateOperationId(operationId);
    if (approvedAt !== undefined && (!isCanonicalIso(approvedAt) || !isHex64(approvalDigest))) {
      throw invalidInput('invalid approval metadata');
    }
    if (expectedGeneration !== undefined && expectedGeneration !== null
        && (!Number.isInteger(expectedGeneration) || expectedGeneration < 0)) {
      throw invalidInput('expectedGeneration 必须是非负整数、null 或 undefined', { expectedGeneration });
    }
    if (!Array.isArray(changes) || (changes.length === 0 && groups === undefined)) {
      throw invalidInput('changes 必须是非空数组');
    }
    let groupsRequest = null;
    if (groups !== undefined) {
      if (groups === null || typeof groups !== 'object' || Array.isArray(groups)) {
        throw invalidInput('groups 变更必须是对象 {expectedRevision, groups}', { got: typeof groups });
      }
      if (!('expectedRevision' in groups)) {
        throw invalidInput('groups.expectedRevision 必须显式提供（groups.json 不存在为 null）');
      }
      if (groups.expectedRevision !== null && !isHex64(groups.expectedRevision)) {
        throw invalidInput('groups.expectedRevision 必须是 null 或 64 位 hex sha256', { got: groups.expectedRevision });
      }
      groupsRequest = {
        expectedRevision: groups.expectedRevision,
        data: validateGroupsData({ version: GROUPS_VERSION, groups: groups.groups }, 'groups.json(待写入)'),
      };
    }
    const payloadHash = computePayloadHash({
      scopeId: this.activeScopeId,
      expectedGeneration,
      ...(approvalDigest !== undefined ? { approvalDigest } : {}),
      changes: groupsRequest !== null
        ? [...changes, { kind: 'groups', expectedRevision: groupsRequest.expectedRevision, groups: groupsRequest.data.groups }]
        : changes,
    });
    // 实例注入的 beforeCommit 是强制复核闸门，调用方附加钩子只能排在它之后，绝不能覆盖跳过。
    const hooks = [];
    if (typeof this.beforeCommit === 'function') hooks.push(this.beforeCommit);
    for (const extraHook of [beforeCommit, commitOptions?.beforeCommit]) {
      if (extraHook === null || extraHook === undefined) continue;
      if (typeof extraHook !== 'function') {
        throw invalidInput('beforeCommit 必须注入为函数、null 或 undefined');
      }
      if (!hooks.includes(extraHook)) hooks.push(extraHook);
    }
    const conflictError = (existing) => {
      const err = revisionConflict(
        `operationId "${operationId}" 已被不同 payload 使用（重放必须逐字段重复原调用；作用域也参与操作身份）`,
        { operationId, recordedPhase: existing.phase, recordedScopeId: existing.scopeId ?? null,
          txCode: 'OPERATION_CONFLICT', reasonCode: 'OPERATION_CONFLICT' },
      );
      return err;
    };

    for (let attempt = 0; attempt < 16; attempt += 1) {
      // 快路径（短锁）：恢复残留 + 命中已提交重放/冲突；不跑 policy/render。
      const fast = await this.withLock(async () => {
        await this.#ensureCleanForCommitLocked();
        const existing = await readJournal(this.rootReal, operationId);
        if (existing && !existing.corrupted) {
          if (existing.payloadHash !== payloadHash) throw conflictError(existing);
          if (existing.phase === 'committed') {
            const generation = await this.#readGenerationLocked();
            if (typeof this.coordinator.probeReceipts === 'function') await this.coordinator.probeReceipts(operationId);
            if (typeof this.coordinator.syncReceiptForJournal === 'function') await this.coordinator.syncReceiptForJournal(existing);
            await this.#runBeforeCommit(hooks, this.#beforeCommitContext({
              hookPhase: 'replay', operationId, expectedGeneration, generation, payloadHash, changes,
              approvalDigest, approvedAt, journal: existing, existing,
              entries: (Array.isArray(existing.changes) ? existing.changes : []).map((e, i) => ({
                index: e.index ?? i, kind: e.kind, key: e.key ?? null, file: e.file,
                beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
              })),
            }));
            return { replay: true, result: existing.result };
          }
        }
        return null;
      });
      if (fast) return fast.result;

      // 锁外重准备：CAS/渲染/预算可能很慢或等待模型，全程不持锁。
      const prep = await this.#prepareCommit({
        operationId, expectedGeneration, changes, groupsRequest, payloadHash, approvalDigest, approvedAt, checkIndex,
      });

      const outcome = await this.withLock(async () => {
        await this.#ensureCleanForCommitLocked();
        const existing = await readJournal(this.rootReal, operationId);
        if (existing && !existing.corrupted) {
          if (existing.payloadHash !== payloadHash) throw conflictError(existing);
          if (existing.phase === 'committed') {
            const generation = await this.#readGenerationLocked();
            if (typeof this.coordinator.probeReceipts === 'function') await this.coordinator.probeReceipts(operationId);
            if (typeof this.coordinator.syncReceiptForJournal === 'function') await this.coordinator.syncReceiptForJournal(existing);
            await this.#runBeforeCommit(hooks, this.#beforeCommitContext({
              hookPhase: 'replay', operationId, expectedGeneration, generation, payloadHash, changes,
              approvalDigest, approvedAt, existing, journal: existing,
              entries: (Array.isArray(existing.changes) ? existing.changes : prep.entries).map((e, i) => ({
                index: e.index ?? i, kind: e.kind, key: e.key ?? null, file: e.file,
                beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
              })),
            }));
            return { kind: 'done', result: existing.result };
          }
          if (existing.phase === 'prepared' || existing.phase === 'committing') {
            throw recoveryIncompleteError('存在未完成的同 operationId 事务，恢复尚未完成', {
              operationId, recordedPhase: existing.phase, txCode: 'RECOVERY_INCOMPLETE',
            });
          }
        }
        const generation = await this.#readGenerationLocked();
        if (expectedGeneration !== undefined && expectedGeneration !== null && expectedGeneration !== generation) {
          throw revisionConflict('generation 已前进（expectedGeneration 与当前不一致）', {
            expectedGeneration, currentGeneration: generation,
          });
        }
        // 短锁内 CAS/视图指纹复核：准备期间若有并发提交或手改，释放锁重做锁外准备。
        const curView = await this.#effectiveView();
        const curPrior = await this.#groupsLocked();
        const curFingerprint = this.#viewFingerprint(generation, curView, curPrior);
        if (generation !== prep.generation || curFingerprint !== prep.fingerprint) {
          return { kind: 'stale' };
        }
        for (const e of prep.entries) {
          const cur = await hashFileOrNull(e.file);
          if (cur !== e.beforeRevision) return { kind: 'stale' };
        }

        // 协调目录写权限（尤其回执目录）必须在动正文前实证；单次正常提交只探测一次，
        // 失败抛 TX_COORDINATOR_UNAVAILABLE 且尚未触达正文/staging/journal。
        if (typeof this.coordinator.probeReceipts === 'function') await this.coordinator.probeReceipts(operationId);

        // 写盘前最后一刻的授权/代次/任期/目标/依赖版本复核（仍在短锁临界区，未动盘）。
        const hookCtx = this.#beforeCommitContext({
          hookPhase: 'commit', operationId, expectedGeneration, generation, payloadHash, changes,
          approvalDigest, approvedAt, entries: prep.entries, existing, journal: prep.journal,
        });
        await this.#runBeforeCommit(hooks, hookCtx);
        let entered = false;
        let journal = prep.journal;
        const { entries } = prep;
        const stagingDir = joinUnder(this.rootReal, 'staging', operationId);
        try {
          await this.coordinator.beginCommit({ operationId, scopeId: this.activeScopeId });
          entered = true;
          try {
            await fsp.mkdir(stagingDir, { recursive: true });
          } catch (err) {
            throw wrapIoError(`mkdir ${stagingDir}`, err);
          }
          for (const e of entries) await writeFileSynced(e.stagingFile, e.buffer);
          await saveJournal(this.rootReal, journal);
          if (this.faultAfter === 'prepare') crashNow();

          for (const e of entries) {
            if (e.beforeRevision === null) continue;
            const bytes = await readFileOrNull(e.file);
            if (bytes !== null) await writeFileSynced(e.backupFile, bytes);
          }
          if (this.faultAfter === 'backup') crashNow();

          journal.phase = 'committing';
          await saveJournal(this.rootReal, journal);

          const applied = [];
          for (const [n, e] of entries.entries()) {
            const cur = await hashFileOrNull(e.file);
            if (cur === e.afterRevision) { applied.push(e); continue; }
            if (cur !== e.beforeRevision) {
              await this.#abortMidCommit(journal, entries, applied, stagingDir, {
                index: e.index, file: e.file, expected: e.beforeRevision, observed: cur,
              });
            }
            await atomicReplace(e.file, e.buffer);
            await fsyncDirBestEffort(path.dirname(e.file));
            applied.push(e);
            if (n === 0 && this.faultAfter === 'first-rename') crashNow();
          }
          if (this.faultAfter === 'renames') crashNow();

          journal.phase = 'committed';
          journal.result = {
            operationId,
            generation: journal.generationAfter,
            changes: entries.map((e) => ({
              kind: e.kind, ...(e.key !== undefined ? { key: e.key } : {}),
              beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
            })),
            budget: prep.journal.budget,
          };
          await saveJournal(this.rootReal, journal);
          if (this.faultAfter === 'marker' || this.faultAfter === 'committed') crashNow();

          await this.#writeGenerationLocked(journal.generationAfter, operationId);
          if (this.faultAfter === 'generation') crashNow();
          if (this.faultAfter === 'before-receipt') crashNow();

          try {
            await fsp.rm(stagingDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          } catch (err) {
            throw wrapIoError(`rm ${stagingDir}`, err);
          }
          await this.coordinator.writeReceipt(receiptFromJournal(journal));
          await this.coordinator.finishIdle({ lastOperationId: operationId, lastGeneration: journal.generationAfter });
          return { kind: 'done', result: journal.result };
        } catch (err) {
          if (entered) {
            try {
              const rep = await this.#recoverUnderLock();
              if (rep && rep.recoveryIncomplete) err.recoveryIncomplete = true;
            } catch (recoveryErr) {
              err.recoveryError = { code: recoveryErr?.code ?? null, message: recoveryErr?.message ?? String(recoveryErr) };
              try {
                await this.coordinator.markRecoveryIncomplete({
                  reason: 'commit-error-recovery-failed', operationId,
                  error: err?.message ?? String(err),
                });
              } catch { /* 保留原始提交错误，同时 fail-closed 状态已尽力标记 */ }
            }
          }
          throw err;
        }
      });
      if (outcome.kind === 'stale') continue;
      return outcome.result;
    }
    throw revisionConflict('并发提交导致准备视图反复过期，提交未生效，请重试', { operationId, attempts: 16 });
  }

  /** 结构化 topic / 裸文本 topic → 目标文件字节（写入前完成全部格式校验）。 */
  #buildTopicBuffer(index, key, change) {
    const hasText = 'text' in change && change.text !== undefined;
    const hasTopic = 'topic' in change && change.topic !== undefined;
    if (hasText && hasTopic) {
      throw invalidInput(`changes[${index}] 的 text 与 topic 只能二选一`);
    }
    if (hasText) {
      if (typeof change.text !== 'string') {
        throw invalidInput(`changes[${index}].text 必须是字符串`);
      }
      assertEncodableUtf8(change.text, `changes[${index}].text`);
      const parsed = parseTopicFile(Buffer.from(change.text, 'utf8'));
      if (!parsed.hasFrontMatter) {
        throw invalidInput(`changes[${index}].text 必须带严格 front-matter（旧 Markdown 不能作为写入格式）`);
      }
      this.#validateTopicMeta(index, key, parsed.meta, change.text);
      return Buffer.from(change.text, 'utf8');
    }
    if (!hasTopic || !change.topic || typeof change.topic !== 'object' || Array.isArray(change.topic)) {
      throw invalidInput(`changes[${index}] 的 topic 变更需要提供 topic 对象或 text`);
    }
    const t = change.topic;
    // S3（0.4 防静默丢字段）：topic 对象出现未识别键一律 INVALID_INPUT 并列出
    // 键名。此前未识别键被静默忽略——group/pinned 接线前正是这样丢数据的。
    // 0.5 A 线：白名单扩 retention/archiveOrigin（写路径继承，防 rewrite 丢字段）。
    const allowedTopicKeys = ['key', 'title', 'summary', 'updated', 'scopeId', 'archivedAt', 'body', 'extra', 'group', 'pinned', 'indexVisibility', 'groupLocked', 'retention', 'archiveOrigin'];
    const unknownKeys = Object.keys(t).filter((k) => !allowedTopicKeys.includes(k));
    if (unknownKeys.length > 0) {
      throw invalidInput(
        `changes[${index}].topic 存在未识别字段: ${unknownKeys.map((k) => `"${k}"`).join('、')}`
        + `（允许的字段: ${allowedTopicKeys.map((k) => `"${k}"`).join(' ')}）`,
        { unknownKeys },
      );
    }
    if (t.key !== undefined && t.key !== key) {
      throw invalidInput(`changes[${index}].topic.key 与 change.key 不一致`, { topicKey: t.key, key });
    }
    if (t.scopeId !== undefined && t.scopeId !== this.activeScopeId) {
      throw invalidInput(`changes[${index}].topic.scopeId 不得指定其他 scope（写只到 active scope）`, {
        got: t.scopeId, activeScopeId: this.activeScopeId,
      });
    }
    const meta = {
      key,
      title: t.title,
      summary: t.summary,
      updated: t.updated,
      scopeId: this.activeScopeId,
    };
    if (t.archivedAt !== undefined) {
      if (typeof t.archivedAt !== 'string') {
        throw invalidInput(`changes[${index}].topic.archivedAt 必须是字符串（ISO 时间串；空串 = 取消归档）`);
      }
      meta.archivedAt = t.archivedAt; // serializeTopicFile：空省略，非空校验 ISO
    }
    // S3 分组（0.4）：group（组 key 数组，首个是主组；空数组 = 未分组）与
    // pinned（布尔钉住）。形状在这里给出可读报错，序列化层（serializeTopicFile）
    // 与组存在性校验（#assertCommitGroupsExist）随后再各自把关。
    if (t.group !== undefined) {
      if (!Array.isArray(t.group) || t.group.some((g) => typeof g !== 'string' || g.length === 0)) {
        throw invalidInput(`changes[${index}].topic.group 必须是非空字符串数组（空数组 = 未分组）`, {
          got: t.group,
        });
      }
      meta.group = t.group;
    }
    if (t.groupLocked !== undefined) meta.groupLocked = t.groupLocked;
    if (t.indexVisibility !== undefined) meta.indexVisibility = t.indexVisibility;
    if (t.pinned !== undefined) {
      if (typeof t.pinned !== 'boolean') {
        throw invalidInput(`changes[${index}].topic.pinned 必须是布尔值（缺省 false）`, { got: t.pinned });
      }
      meta.pinned = t.pinned;
    }
    // 0.5 A 线保留策略：retention/archiveOrigin 与 archivedAt 同款继承语义——
    // undefined = 继承（service 层已从 token meta 补齐）；'' = 清除（序列化层
    // 空值省略整行，磁盘回到缺省口径）；非空字符串必须是合法枚举（校验在
    // #validateTopicMeta，此处只做类型把关并放进 meta）。
    if (t.retention !== undefined) {
      if (typeof t.retention !== 'string') {
        throw invalidInput(`changes[${index}].topic.retention 必须是字符串枚举标量（'' = 清除为缺省）`, { got: t.retention });
      }
      meta.retention = t.retention;
    }
    if (t.archiveOrigin !== undefined) {
      if (typeof t.archiveOrigin !== 'string') {
        throw invalidInput(`changes[${index}].topic.archiveOrigin 必须是字符串枚举标量（'' = 清除为缺省）`, { got: t.archiveOrigin });
      }
      meta.archiveOrigin = t.archiveOrigin;
    }
    this.#validateTopicMeta(index, key, meta, t);
    let extra;
    if (t.extra !== undefined) {
      if (!t.extra || typeof t.extra !== 'object' || Array.isArray(t.extra)) {
        throw invalidInput(`changes[${index}].topic.extra 必须是字符串映射对象`);
      }
      extra = {};
      for (const [k, v] of Object.entries(t.extra)) {
        if (typeof v !== 'string') throw invalidInput(`changes[${index}].topic.extra.${k} 必须是字符串`);
        extra[k] = v;
      }
    }
    const body = t.body === undefined ? '' : t.body;
    if (typeof body !== 'string') {
      throw invalidInput(`changes[${index}].topic.body 必须是字符串`);
    }
    return serializeTopicFile({ ...meta, extra }, body);
  }

  /**
   * S3 分组（0.4 §S3.1）：本批提交落盘后携带的 group（结构化 topic 与裸 text 的
   * front-matter 都覆盖——统一以最终 buffer 解析结果为准）必须已存在于 active
   * scope 的组清单；清单缺失时视为「无任何组」，非空 group 一律拒绝。
   * P2#12b（0.5-1A）：本事务自带组清单变更时，校验
   * 对照「提交后」的清单而非磁盘现状——迁移改挂只引用存活组。
   * 必须在锁内调用：readGroups 与 store 共用同一把跨进程锁，重入安全；
   * 读路径绝不写盘（组清单的初始化由宿主激活路径显式调 ensureGroupsFile）。
   */
  #assertCommitGroupsExist(entries, data) {
    const groupKeys = new Set();
    for (const e of entries) {
      if (e.kind !== 'topic') continue;
      const parsed = parseTopicFile(e.buffer);
      if (parsed.hasFrontMatter) {
        for (const g of parsed.group) groupKeys.add(g);
      }
    }
    if (groupKeys.size === 0) return;
    assertGroupsExist(data, [...groupKeys], 'changes 的 group');
  }

  #validateTopicMeta(index, key, meta, source) {
    const where = `changes[${index}]`;
    for (const field of ['title', 'summary', 'updated']) {
      if (typeof meta[field] !== 'string') {
        throw invalidInput(`${where} 的 ${field} 必须是字符串`);
      }
      assertEncodableUtf8(meta[field], `${where}.${field}`);
    }
    if (meta.title.length === 0 || meta.title.length > 1000) {
      throw invalidInput(`${where} 的 title 必须为 1-1000 字符`);
    }
    // 与 A.validateTopic 一致：summary 允许空串，但 ≤60 且不得含换行（R7/R8）
    if (meta.summary.length > 60) {
      throw invalidInput(`${where} 的 summary 超 60 UTF16（${meta.summary.length}）`);
    }
    if (meta.summary.includes('\n') || meta.summary.includes('\r')) {
      throw invalidInput(`${where} 的 summary 不得含换行（会破坏索引行结构）`);
    }
    if (meta.updated.length === 0) {
      throw invalidInput(`${where} 的 updated 必须为非空字符串`);
    }
    // updated 写入校验（P2-3/A3）：必须是 ISO 8601 形态（完整规范 UTC 时间戳或
    // date-only YYYY-MM-DD），拒绝宽松解析放行的英文日期/裸年份/滚动假日期；
    // date-only 是仓库既有合法形态，须继续接受（见 fsutil.isIsoDateOrTimestamp）。
    if (!isIsoDateOrTimestamp(meta.updated)) {
      throw invalidInput(`${where} 的 updated 必须是 ISO 8601 时间串`
        + `（完整 UTC 如 "2026-11-07T00:00:00.000Z"，或 date-only 如 "2026-11-07"），收到: "${meta.updated.slice(0, 60)}"`);
    }
    // 归档标记：非空时必须是规范 ISO 时间串（空串 = 取消归档，允许）。
    // P2-1/A1：不用 V8 宽松解析（Date.parse 接受英文日期/裸年份/滚动假日期），
    // 与报错文案承诺的 ISO 8601 保持一致。
    if (meta.archivedAt !== undefined && meta.archivedAt !== ''
        && !isCanonicalIso(meta.archivedAt)) {
      throw invalidInput(`${where} 的 archivedAt 必须是规范 UTC ISO 8601 时间串`
        + `（如 "2026-11-07T00:00:00.000Z"），收到: "${meta.archivedAt.slice(0, 60)}"`);
    }
    // 0.5 A 线保留策略：非空时必须是合法枚举成员（'' = 清除为缺省，允许）。
    // 覆盖结构化 topic 与裸 text（front-matter 自带字段）两条写路径；
    // 枚举常量引 core/topics.mjs 唯一权威，不许静默纠正。
    for (const [field, values] of [
      ['retention', RETENTION_VALUES],
      ['archiveOrigin', ARCHIVE_ORIGIN_VALUES],
    ]) {
      if (meta[field] !== undefined && meta[field] !== ''
          && !values.includes(meta[field])) {
        throw invalidInput(`${where} 的 ${field} 必须是 ${values.map((v) => `"${v}"`).join(' | ')} 之一`
          + `（'' = 清除为缺省），收到: "${String(meta[field]).slice(0, 60)}"`);
      }
    }
    if (meta.key !== key) {
      throw invalidInput(`${where} front-matter key 与 change.key 不一致`, { metaKey: meta.key, key });
    }
    // scopeId 以落盘 front-matter 为准直接校验（裸 text 的 meta 同样覆盖）：
    // 拒绝任何指向其他 scope 的写入（K/缺陷 7——此前仅校验 source 对象字段，
    // 裸 text 路径绕过了该检查）
    if (meta.scopeId !== this.activeScopeId) {
      throw invalidInput(`${where} front-matter scopeId "${meta.scopeId}" 不得指向其他 scope（写只到 ${this.activeScopeId}）`, {
        metaScopeId: meta.scopeId, activeScopeId: this.activeScopeId,
      });
    }
    if (source && typeof source === 'object' && source.scopeId !== undefined
        && source.scopeId !== this.activeScopeId) {
      throw invalidInput(`${where} scopeId 不得指定其他 scope`);
    }
  }

  /** 提交中途发现目标被第三方修改：回滚已应用条目，中止，不覆盖新内容。 */
  async #abortMidCommit(journal, entries, applied, stagingDir, conflict) {
    const rolledBack = [];
    for (const e of applied) {
      const cur = await hashFileOrNull(e.file);
      if (cur !== e.afterRevision) continue; // 已被第三方再改：不碰
      if (e.beforeRevision === null) {
        await fsp.unlink(e.file).catch(() => {});
        rolledBack.push({ index: e.index, action: 'removed-created' });
      } else {
        const backup = await readFileOrNull(e.backupFile);
        if (backup !== null && sha256Buffer(backup) === e.beforeRevision) {
          await atomicReplace(e.file, backup);
          rolledBack.push({ index: e.index, action: 'restored-backup' });
        } else {
          rolledBack.push({ index: e.index, action: 'kept-no-backup' });
        }
      }
    }
    journal.phase = 'aborted';
    journal.abortedReason = 'target-changed-during-commit';
    journal.conflicts = [conflict];
    journal.rolledBack = rolledBack;
    await saveJournal(this.rootReal, journal);
    // staging 保留（含 after 字节），供人工挽回；由 recover 报告指出
    throw revisionConflict('提交期间目标文件被外部修改，已回滚本次变更且不覆盖新内容', {
      operationId: journal.operationId,
      conflict,
      rolledBack,
      stagingKept: stagingDir,
    });
  }

  // ---------- 恢复 ----------

  /**
   * 补账（必须在锁内调用）：处理全部未完成 journal、清理孤儿 staging、推进指针。
   * 损坏/无法校验的 journal 记为 blocked：保留其 staging 证据，不当作无主垃圾。
   */
  async #reconcileLocked() {
    const report = { operations: [], orphansRemoved: [], pointerAdvanced: false };
    const journals = await listJournals(this.rootReal);
    const blockedStems = new Set();

    for (const j of journals) {
      if (j.corrupted) {
        // R3/J1：损坏（JSON 或协议形状）journal 的状态不明确，
        // staging（含备份证据）按可信文件 stem 保留，绝不当作无主垃圾清除
        const stem = j.stem ?? j.file.replace(/\.json$/, '');
        blockedStems.add(stem);
        let stagingKept = false;
        try {
          await fsp.access(path.join(this.dirs.staging, stem));
          stagingKept = true;
        } catch { /* 无 staging */ }
        report.operations.push({
          operationId: null, file: j.file, reason: j.reason,
          action: 'blocked-corrupted-journal', stagingKept,
        });
        continue;
      }
      if (j.phase !== 'prepared' && j.phase !== 'committing') continue;

      // R4：journal 内引用的路径必须与本模块从 (scopeId, kind, key, index)
      // 推导的权威路径一致，且不得越根；不一致视为不可校验事务并阻塞。
      const pathIssues = [];
      if (typeof j.scopeId !== 'string' || j.scopeId.length === 0) {
        pathIssues.push('journal 缺少可信 scopeId（旧版本日志，无法校验操作身份）');
      }
      const checked = [];
      if (pathIssues.length === 0) {
        for (let i = 0; i < j.changes.length; i += 1) {
          const entry = j.changes[i];
          try {
            // P2#12b：groups 条目（组清单）与 core/topic 同一恢复路径——目标文件
            // 由 (scopeId, kind) 权威推导，防 journal 内伪造路径越界。
            const expectedFile = entry.kind === 'core'
              ? this.coreFile(j.scopeId)
              : entry.kind === 'groups'
                ? groupsFilePath(this.rootReal, j.scopeId)
                : this.topicFile(j.scopeId, validateKey(entry.key));
            const expectedStaging = joinUnder(this.rootReal, 'staging', j.operationId, `after-${i}.bin`);
            const expectedBackup = joinUnder(this.rootReal, 'staging', j.operationId, `backup-${i}.bin`);
            if (entry.file !== expectedFile || entry.stagingFile !== expectedStaging
                || entry.backupFile !== expectedBackup) {
              pathIssues.push(`changes[${i}] 路径与权威推导不一致`);
              continue;
            }
            await assertNoEscapeViaSymlink(this.rootReal, entry.file);
            checked.push(entry);
          } catch (err) {
            pathIssues.push(`changes[${i}]: ${err.message}`);
          }
        }
      }
      if (pathIssues.length > 0) {
        blockedStems.add(j.operationId);
        report.operations.push({
          operationId: j.operationId, phase: j.phase,
          action: 'blocked-invalid-journal', issues: pathIssues,
        });
        continue;
      }

      /** @type {{entry, state: 'applied'|'at-before'|'conflict', observed?}[]} */
      const decisions = [];
      for (const entry of checked) {
        // eslint-disable-next-line no-await-in-loop
        const cur = await hashFileOrNull(entry.file);
        if (cur === entry.afterRevision) {
          decisions.push({ entry, state: 'applied' });
        } else if ((entry.beforeRevision === null && cur === null) || cur === entry.beforeRevision) {
          decisions.push({ entry, state: 'at-before' });
        } else {
          decisions.push({ entry, state: 'conflict', observed: cur });
        }
      }
      const conflicts = decisions.filter((d) => d.state === 'conflict');
      const applied = decisions.filter((d) => d.state === 'applied');
      const atBefore = decisions.filter((d) => d.state === 'at-before');

      if (conflicts.length > 0) {
        // 第三方新内容在场：绝不覆盖；回滚我们已应用的条目
        const rolledBack = [];
        for (const d of applied) {
          rolledBack.push(await this.#rollbackEntry(d.entry));
        }
        j.phase = 'aborted';
        j.abortedReason = 'recovered-with-conflicts';
        j.conflicts = conflicts.map((c) => ({
          index: c.entry.index, file: c.entry.file, expected: c.entry.beforeRevision, observed: c.observed,
        }));
        j.rolledBack = rolledBack;
        await saveJournal(this.rootReal, j);
        report.operations.push({
          operationId: j.operationId, phase: j.phase, action: 'aborted-with-conflicts',
          conflicts: j.conflicts, rolledBack,
        });
        continue;
      }

      if (j.phase === 'prepared' && applied.length === 0) {
        j.phase = 'aborted';
        j.abortedReason = 'recovered-before-apply';
        await saveJournal(this.rootReal, j);
        await fsp.rm(path.join(this.rootReal, 'staging', j.operationId),
          { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
        report.operations.push({ operationId: j.operationId, phase: 'prepared', action: 'aborted-clean' });
        continue;
      }

      // 补完：at-before 且 staging 字节可用 → rename；之后全部 applied 才提交
      let completionFailed = false;
      for (const d of atBefore) {
        const staged = await readFileOrNull(d.entry.stagingFile);
        if (staged !== null && sha256Buffer(staged) === d.entry.afterRevision) {
          await atomicReplace(d.entry.file, staged);
          await fsyncDirBestEffort(path.dirname(d.entry.file));
          d.state = 'applied';
        } else {
          completionFailed = true;
          d.state = 'unrecoverable';
        }
      }

      const finalApplied = decisions.filter((d) => d.state === 'applied');
      if (!completionFailed && finalApplied.length === checked.length) {
        j.phase = 'committed';
        j.result = {
          operationId: j.operationId,
          generation: j.generationAfter,
          changes: j.changes.map((e) => ({
            kind: e.kind, ...(e.key !== undefined ? { key: e.key } : {}),
            beforeRevision: e.beforeRevision, afterRevision: e.afterRevision,
          })),
          budget: j.budget ?? null,
        };
        await saveJournal(this.rootReal, j);
        if ((await this.#readGenerationLocked()) < j.generationAfter) {
          await this.#writeGenerationLocked(j.generationAfter, j.operationId);
          report.pointerAdvanced = true;
        }
        await fsp.rm(path.join(this.rootReal, 'staging', j.operationId),
          { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
        report.operations.push({ operationId: j.operationId, phase: 'committing', action: 'completed' });
        continue;
      }

      // 无法补完：回滚已应用条目并中止
      const rolledBack = [];
      for (const d of finalApplied) {
        rolledBack.push(await this.#rollbackEntry(d.entry));
      }
      j.phase = 'aborted';
      j.abortedReason = completionFailed ? 'recovered-incomplete-staging' : 'recovered-mixed';
      j.rolledBack = rolledBack;
      await saveJournal(this.rootReal, j);
      report.operations.push({
        operationId: j.operationId, phase: j.phase, action: 'aborted-incomplete',
        rolledBack,
      });
    }

    // 指针与已提交 journal 对齐（崩溃落在 committed 标记之后、指针写入之前的情形）
    let maxCommitted = 0; let maxCommittedOp = null;
    for (const j of journals) {
      if (!j.corrupted && j.phase === 'committed' && Number.isInteger(j.generationAfter)
          && j.generationAfter > maxCommitted) {
        maxCommitted = j.generationAfter;
        maxCommittedOp = j.operationId;
      }
    }
    if (maxCommitted > 0 && (await this.#readGenerationLocked()) < maxCommitted) {
      await this.#writeGenerationLocked(maxCommitted, maxCommittedOp);
      report.pointerAdvanced = true;
    }

    // 孤儿 staging：没有对应未完成 journal 的暂存目录。
    // 例外（R3）：blocked（损坏/不可校验）与 aborted-with-conflicts / kept-no-backup
    // 的操作，staging 保留证据供人工挽回，不当作无主垃圾清除。
    const preserveStaging = new Set(blockedStems);
    for (const j of journals) {
      if (!j.corrupted && j.phase === 'aborted'
        && ((Array.isArray(j.conflicts) && j.conflicts.length > 0)
          || (Array.isArray(j.rolledBack) && j.rolledBack.some((r) => r.action === 'kept-no-backup')))) {
        preserveStaging.add(j.operationId);
      }
    }
    let stagingNames = [];
    try {
      stagingNames = await fsp.readdir(this.dirs.staging);
    } catch { /* 不存在 */ }
    const openOps = new Set(
      journals.filter((j) => !j.corrupted && (j.phase === 'prepared' || j.phase === 'committing'))
        .map((j) => j.operationId),
    );
    for (const name of stagingNames) {
      if (!openOps.has(name) && !preserveStaging.has(name)) {
        await fsp.rm(path.join(this.dirs.staging, name),
          { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
        report.orphansRemoved.push(name);
      }
    }
    return report;
  }

  /** 回滚单个已应用条目：优先备份恢复；新文件删除；无备份保留并报告。 */
  async #rollbackEntry(entry) {
    const cur = await hashFileOrNull(entry.file);
    if (cur !== entry.afterRevision) {
      return { index: entry.index, action: 'kept-externally-modified' };
    }
    if (entry.beforeRevision === null) {
      await fsp.unlink(entry.file).catch(() => {});
      return { index: entry.index, action: 'removed-created' };
    }
    const backup = await readFileOrNull(entry.backupFile);
    if (backup !== null && sha256Buffer(backup) === entry.beforeRevision) {
      await atomicReplace(entry.file, backup);
      return { index: entry.index, action: 'restored-backup' };
    }
    return { index: entry.index, action: 'kept-no-backup' };
  }

  /** 必须在 withLock 内调用：进入 recovering → 补账/回执 → 全清才回 idle 并清 marker。 */
  async #recoverUnderLock() {
    await this.coordinator.beginRecovery();
    let report = { operations: [], orphansRemoved: [], pointerAdvanced: false };
    try {
      report = await this.#reconcileLocked();
      const journals = await listJournals(this.rootReal);
      for (const j of journals) {
        if (!j.corrupted && (j.phase === 'committed' || j.phase === 'aborted')) {
          await this.coordinator.syncReceiptForJournal(j);
        }
      }
      const incomplete = report.operations.filter((op) => {
        const action = String(op.action);
        return action.startsWith('blocked-') || action === 'aborted-incomplete';
      });
      if (incomplete.length > 0) {
        const hasAbortedIncomplete = incomplete.some((op) => String(op.action) === 'aborted-incomplete');
        await this.coordinator.markRecoveryIncomplete({
          reason: hasAbortedIncomplete ? 'aborted-incomplete' : 'reconcile-blocked', operations: report.operations,
        });
        report.recoveryIncomplete = true;
      } else {
        await this.coordinator.finishIdle();
        report.recoveryIncomplete = false;
      }
      return report;
    } catch (err) {
      report.recoveryIncomplete = true;
      try {
        await this.coordinator.markRecoveryIncomplete({
          reason: 'recovery-failed',
          error: String(err?.message ?? err),
          operations: report.operations ?? [],
        });
        report.operations.push({ operationId: null, action: 'recovery-error', message: String(err?.message ?? err) });
      } catch (markErr) {
        report.markError = String(markErr?.message ?? markErr);
      }
      throw err;
    }
  }

  /** 提交前短锁内自检：无标记的崩溃残留可自动恢复；recovery-incomplete 标记/状态必须显式 recover() 成功后才能写入。 */
  async #ensureCleanForCommitLocked() {
    const state = await this.coordinator.readState();
    const markerPresent = await this.coordinator.hasRecoveryMarker();
    // 协调状态是写事务栅栏：idle 且无恢复标记即没有未完成写入，免去每次正常提交对历史 journal 的 O(N) 扫描；
    // 非 idle / 带标记才列 journal 判定待恢复项（也避免损坏 journal 在健康路径被反复读取）。
    let journals = [];
    if (state.status !== 'idle' || markerPresent) journals = await listJournals(this.rootReal);
    const pending = journals.some((j) => j.corrupted || j.phase === 'prepared' || j.phase === 'committing');
    if (state.status === 'recovery-incomplete' || markerPresent) {
      let marker = null;
      if (markerPresent && typeof this.coordinator.readRecoveryMarker === 'function') {
        try { marker = await this.coordinator.readRecoveryMarker(); } catch { marker = null; }
      }
      const markerReason = marker && !marker.corrupted ? (marker.reason ?? null) : null;
      const markerOps = marker && !marker.corrupted && Array.isArray(marker.operations) ? marker.operations : [];
      // 只有“reconcile 遇损坏/非法 journal 而 blocked”的既有 legacy 阻塞可在证据清除后自检恢复；
      // aborted-incomplete、冲突或任何其它/无操作的标记一律要求显式 store.recover()。
      const onlyBlockedOps = markerOps.length > 0 && markerOps.every((op) => op
        && typeof op.action === 'string' && op.action.startsWith('blocked-'));
      // 既有 boundaries 契约：blocked 恢复遗留的损坏 journal 未清除前，拒绝仍以 INVALID_STATE 表示；
      // 人工移除该证据后允许短锁自检完成清理（兼容既有“移除损坏 journal 后恢复可写”用例）。
      const resetFromBlocked = state.status === 'recovery-incomplete' && markerPresent
        && markerReason === 'reconcile-blocked' && onlyBlockedOps;
      if (resetFromBlocked && pending) {
        throw invalidState('存在损坏或无法校验的 journal/恢复未完成，提交被阻止（状态不明确时不得无提示开放写入）', {
          blocked: journals.filter((j) => j.corrupted).map((j) => ({ file: j.file, stem: j.stem, reason: j.reason })),
          recoveryIncomplete: true, txCode: 'RECOVERY_INCOMPLETE', reasonCode: 'RECOVERY_INCOMPLETE',
          hint: '人工核验磁盘状态后修复或移除对应 journal 文件，并显式调用 recover() 成功后再重试',
        });
      }
      const resolvedBlockedRecovery = resetFromBlocked && !pending;
      if (!resolvedBlockedRecovery) {
        // recovery-incomplete.json / state=recovery-incomplete 是恢复未完成的持久闸门：
        // 只有显式 store.recover() 完整成功才可清除，commit() 不得隐式调用恢复或清标记。
        throw recoveryIncompleteError('恢复尚未完成（recovery-incomplete 标记/状态在场），必须先显式调用 recover() 成功后才能写入', {
          phase: 'pre-write', recoveryIncomplete: true,
          txCode: 'RECOVERY_INCOMPLETE', reasonCode: 'RECOVERY_INCOMPLETE',
          stateStatus: state.status, stateOperationId: state.operationId ?? null,
          markerReason: marker && !marker.corrupted ? markerReason : (markerPresent ? 'corrupted-or-unreadable' : null),
          hint: '人工核验并清理损坏 journal 后显式调用 store.recover()，待 healthy=true 且恢复标记清除后再写入',
        });
      }
    }
    let report = null;
    if (state.status !== 'idle' || markerPresent || pending) report = await this.#recoverUnderLock();
    if (report && report.recoveryIncomplete) {
      const blocked = report.operations.filter((op) => String(op.action).startsWith('blocked-'));
      const err = invalidState('存在损坏或无法校验的 journal/恢复未完成，提交被阻止（状态不明确时不得无提示开放写入）', {
        blocked, recoveryIncomplete: true, txCode: 'RECOVERY_INCOMPLETE', reasonCode: 'RECOVERY_INCOMPLETE',
        hint: '人工核验磁盘状态后修复或移除对应 journal 文件，再重试',
      });
      throw err;
    }
    const stNow = await this.coordinator.readState();
    if (stNow.status !== 'idle' || (await this.coordinator.hasRecoveryMarker())) {
      throw recoveryIncompleteError('事务协调器未回到 idle，必须先完成恢复才能写入', {
        phase: 'pre-write', stateStatus: stNow.status, stateOperationId: stNow.operationId ?? null,
        recoveryIncomplete: true, txCode: 'RECOVERY_INCOMPLETE', reasonCode: 'RECOVERY_INCOMPLETE',
      });
    }
  }
  async recover() {
    return this.withLock(async () => {
      const report = await this.#recoverUnderLock();
      await this.#effectiveView();
      report.shadow = this.lastScan.shadow;
      report.legacy = this.lastScan.legacy;
      report.generation = await this.#readGenerationLocked();
      report.healthy = !report.recoveryIncomplete && report.operations.every((op) => !String(op.action).includes('conflict')
        && !String(op.action).startsWith('blocked-'));
      return report;
    });
  }

  /** 查看某 operationId 的正文/日志/回执状态（committed / aborted / conflict / pending / unknown / corrupt）。 */
  async inspectOperation(operationId) {
    return this.coordinator.inspectOperation(operationId);
  }
}

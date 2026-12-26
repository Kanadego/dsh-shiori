import { createHash, randomUUID } from "node:crypto";
import { fail } from "../core/errors.mjs";
import { validateGroupEntry, migrateGroupArray } from "../core/groups.mjs";
import { buildIndexProjection } from "../core/index-projection.mjs";
import { evaluateMutation } from "../core/budget.mjs";
import { isSubagentAgent } from "./scope.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const conflict = message => fail("REVISION_CONFLICT", message + "，请重新预览");
const invalid = message => fail("INVALID_INPUT", message);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const diffRow = (path, before, after) => ({ path, oldText: JSON.stringify(before), newText: JSON.stringify(after) });

export function adjustmentBinding(scope, trusted) {
  if (isSubagentAgent(trusted.agent) || isSubagentAgent({ session: trusted.session }) ||
      (trusted.principal && trusted.principal.kind !== "owner") || trusted.signal?.aborted) {
    fail("AUTHORIZATION_REQUIRED", "仅允许已授权的主会话调整分组");
  }
  return digest([scope.ownerId, scope.sessionId, scope.workspace, scope.scopeId, scope.generation]);
}

function verify(entry, binding) {
  if (!entry || entry.kind !== "group-adjustment" || entry.plan.binding !== binding) {
    fail("NOT_FOUND", "当前会话没有可用的分组记录，记录丢失或已切换工作区、人设卡");
  }
  if (entry.planDigest !== digest(entry.plan) || entry.planId !== entry.plan.id) conflict("计划内容已变化");
}

function groupDefinition(input, previous, snapshot) {
  const title = input.title?.trim() ?? previous?.title ?? "";
  const summary = input.summary?.trim() ?? previous?.summary ?? "";
  const mode = input.indexMode ?? previous?.indexMode ?? (previous ? undefined : "folded");
  if (!title.trim() || /[\r\n]/.test(title)) invalid("请输入单行分组名");
  if (mode === "folded" && !summary.trim()) invalid("折叠显示需要一句话简介");
  if (input.title && snapshot.groups.some(g => g.key !== previous?.key && g.title.trim() === title)) invalid("分组名称已存在");
  const base = previous ?? {
    key: "g-" + randomUUID().slice(0, 12),
    order: snapshot.groups.reduce((n, g) => Math.max(n, g.order), 0) + 10,
  };
  if (!previous && snapshot.topics.some(t => t.key === base.key)) conflict("分组标识冲突");
  return validateGroupEntry({ ...base, title, summary, ...(mode ? { indexMode: mode } : {}) }, "分组");
}

function move(group, to) {
  return [to, ...group.slice(1).filter(key => key !== to)];
}

// 只保留被修改字段的前值。撤销时检查实际提交的文件版本，不用正文更新时间代替 CAS。
export function directoryForPanel(snapshot, entries, binding) {
  const history = entries.map(entry => {
    let reason = null;
    if (entry.plan.topicEdit) reason = "内容编辑不支持归组撤销";
    else if (entry.undoneBy) reason = "已撤销";
    else if (entry.plan.undoOf) reason = "撤销记录";
    else {
      try { inverse(entry, snapshot, binding); }
      catch (error) { reason = error.message; }
    }
    return {
      planId: entry.planId, operationId: entry.executedWith, action: entry.plan.action,
      at: entry.executedAt, summary: entry.summary, canUndo: reason === null, reason,
    };
  });
  return {
    binding, groups: snapshot.groups,
    expansion: { signature: snapshot.signature, diagnostics: snapshot.projection.diagnostics },
    topics: snapshot.topics.map(t => ({
      key: t.key, title: t.title, summary: t.summary, updated: t.updated, group: t.scopeId === snapshot.activeScopeId ? t.group : [],
      visibility: (t.visibility === "public" || t.extra?.visibility === "public") ? "public" : "private",
      indexVisibility: t.indexVisibility ?? "follow", groupLocked: t.groupLocked ?? false,
      pinned: t.pinned, archived: !!t.archivedAt, retention: t.retention,
      version: t.revision,
      writableScope: t.scopeId === snapshot.activeScopeId,
    })),
    history,
  };
}

function inverse(source, snapshot, binding) {
  verify(source, binding);
  if (!source.executed || source.plan.topicEdit || !source.receipt || source.plan.undoOf || source.undoneBy) conflict("记录不可撤销");
  for (const row of source.receipt.changes) {
    const actual = row.kind === "groups" ? snapshot.groupsRevision : snapshot.topicRevisions[row.key];
    if (actual !== row.afterRevision || (row.kind === "topic" && !snapshot.topics.some(t => t.key === row.key && t.scopeId === snapshot.activeScopeId))) conflict("提交后专题或分组已修改");
  }
  const { groupChange, edits, memberGuard } = source.plan;
  if (memberGuard && members(snapshot, memberGuard.key).some(k => !memberGuard.keys.includes(k))) {
    conflict("目标组已有新成员");
  }
  const restoredGroups = groupChange?.before ?? snapshot.groups;
  for (const edit of edits) {
    if (edit.before.group?.some(key => !restoredGroups.some(g => g.key === key))) conflict("原分组已不存在");
  }
  return {
    patches: new Map(edits.map(e => [e.key, e.before])),
    groups: restoredGroups,
    targetKey: groupChange?.key,
  };
}

function members({ topics, activeScopeId }, key) {
  return topics.filter(t => t.scopeId === activeScopeId && t.group.includes(key)).map(t => t.key);
}

function forward(input, snapshot) {
  const { action, groupKey, migrateTo } = input;
  let groups = snapshot.groups;
  const find = key => groups.find(g => g.key === key) ?? fail("NOT_FOUND", "分组不存在，请刷新后重试");
  let target = groupKey ? find(groupKey) : null;
  let keys = input.topicKeys ?? [];
  if (new Set(keys).size !== keys.length) invalid("重复选择专题");
  if (action === "expand-all") {
    groups = groups.map(g => g.indexMode === "folded" ? { ...g, indexMode: "expanded" } : g);
  } else if (action === "create-group" || action === "create-and-move") {
    target = groupDefinition(input, null, snapshot);
    groups = [...groups, target];
  } else if (action === "update-group") {
    const updated = groupDefinition(input, target, snapshot);
    groups = groups.map(g => g === target ? updated : g);
  } else if (action === "delete-group") {
    keys = members(snapshot, groupKey);
    if (keys.length && !migrateTo) invalid("删除有成员的组需要指定迁移目标");
    if (migrateTo === groupKey) invalid("不能迁移到原分组");
    if (migrateTo) find(migrateTo);
    groups = groups.filter(g => g !== target);
  }
  const patches = new Map();
  const rows = new Map(snapshot.topics.map(t => [t.key, t]));
  for (const key of keys) {
    const row = rows.get(key);
    if (!row) fail("NOT_FOUND", "选中的专题已不存在，请刷新");
    const { group } = row;
    let patch;
    switch (action) {
      case "move":
      case "create-and-move":
        patch = { group: move(group, target.key) };
        if (input.adoptRetention) patch.retention = target.retention ?? "standing";
        break;
      case "attach": patch = { group: group.includes(groupKey) ? group : [...group, groupKey] }; break;
      case "remove-all": patch = { group: [] }; break;
      case "delete-group":
        patch = { group: group[0] === groupKey ? move(group, migrateTo) : migrateGroupArray(group, groupKey, migrateTo) };
        break;
      case "retention": patch = { retention: input.retention }; break;
      case "pin": patch = { pinned: input.pinned }; break;
      case "visibility": patch = { indexVisibility: input.indexVisibility }; break;
      case "lock": patch = { groupLocked: input.groupLocked }; break;
      default: invalid("未知的分组调整");
    }
    patches.set(key, patch);
  }
  return { groups, patches, targetKey: target?.key, destination: migrateTo ?? target?.key };
}

export async function previewAdjustment({ service, plans, scope, binding, input, budgets, now }) {
  if (input.expectedBinding !== undefined && input.expectedBinding !== binding) conflict("当前记忆范围已切换");
  const source = input.action === "undo" ? await plans.get(scope.scopeId, input.sourcePlanId) : null;
  const snapshot = await service.readIndexSnapshot();
  if (input.expectedSignature && input.expectedSignature !== snapshot.signature) conflict("整理依据已发生变化，请重新检查");
  const { groups, patches, targetKey, destination } = input.action === "undo"
    ? inverse(source, snapshot, binding) : forward(input, snapshot);
  const diff = [], unchanged = [], edits = [];
  const rows = new Map(snapshot.topics.map(t => [t.key, t]));
  // 只保存内容摘要和审批版本，确认时由原编辑器重发相同正文。
  let topicEdit = null;
  if (input.action === "edit-topic") {
    const key = input.topicKey, row = rows.get(key);
    if ((row ? snapshot.topicRevisions[key] : null) !== input.expectedVersion) conflict("专题已被其他操作修改");
    if (row && (row.scopeId !== scope.scopeId || row.archivedAt)) invalid("当前专题不可编辑");
    if (!row && groups.some(g => g.key === key)) invalid("标识与已有组冲突");
    const title = input.title.trim(), summary = input.summary.trim();
    if (!title || title.length > 200 || /[\r\n]/.test(title) || !summary) invalid("请填写单行标题和简介");
    if (row?.title === title && row.summary === summary && row.body === input.content) unchanged.push(key);
    else {
      const topic = { title, summary, updated: now() };
      topicEdit = { key, topic, expectedRevision: row?.revision ?? null, contentHash: digest(input.content) };
      diff.push(diffRow("topics/" + key, row ? { title: row.title, summary: row.summary, chars: row.body.length } : null,
        { title, summary, chars: input.content.length }));
      rows.set(key, { key, group: [], revision: "preview", scopeId: scope.scopeId, ...row, ...topic });
    }
  }
  for (const [key, patch] of patches) {
    const row = rows.get(key);
    if (!row) conflict("专题已不存在");
    if (row.scopeId !== scope.scopeId) invalid("专题来自其他记忆范围，无法在当前卡修改归属");
    const values = { indexVisibility: "follow", groupLocked: false, ...row };
    const before = {}, after = {};
    for (const [field, value] of Object.entries(patch)) {
      if (same(values[field], value)) continue;
      before[field] = values[field];
      after[field] = value;
    }
    if (!Object.keys(after).length) { unchanged.push(key); continue; }
    if ((after.group ?? row.group).some(k => !groups.some(g => g.key === k))) conflict("专题引用了不存在的分组");
    edits.push({ key, expectedRevision: row.revision, before, after });
    diff.push(diffRow("topics/" + key, before, after));
    rows.set(key, { ...row, ...after });
  }
  let groupChange = null;
  if (!same(snapshot.groups, groups)) {
    groupChange = { key: targetKey, before: snapshot.groups, after: groups, expectedRevision: snapshot.groupsRevision };
    const before = new Map(snapshot.groups.map(g => [g.key, g]));
    const after = new Map(groups.map(g => [g.key, g]));
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(key) ?? null, next = after.get(key) ?? null;
      if (!same(old, next)) diff.push(diffRow("groups/" + key, old, next));
    }
  }
  const topics = [...rows.values()];
  const l1Before = snapshot.projection.text;
  const l1Preview = buildIndexProjection({ activeScopeId: snapshot.activeScopeId, coreText: snapshot.coreText, groups, topics }).text;
  const budget = evaluateMutation({ currentText: l1Before, candidateText: l1Preview, config: budgets });
  const executable = diff.length > 0 && budget.allowed;
  const plan = {
    id: "group-" + randomUUID(), binding, signature: snapshot.signature, action: input.action,
    undoOf: source?.planId ?? null, edits, groupChange, topicEdit,
    memberGuard: destination && (input.action === "create-group" || edits.some(e => e.after.group))
      ? { key: destination, keys: members({ topics, activeScopeId: snapshot.activeScopeId }, destination) } : null,
    executable, budgetHash: digest(budgets),
  };
  const summary = input.action === "expand-all" ? "展开 " + diff.length + " 个分组，保留全部归属和专题正文" :
    topicEdit ? (topicEdit.expectedRevision ? "编辑专题" : "新建专题") + " · " + topicEdit.topic.title : (input.action === "remove-all" ? "清空所选专题的全部归属。 " : "") +
    "调整 " + edits.length + " 篇专题、" + (diff.length - edits.length) + " 个分组，" + unchanged.length + " 篇不变";
  const view = {
    kind: "group-adjustment", planId: plan.id, planDigest: digest(plan), queueRevision: null,
    diff, unchanged, changedItems: diff.length, summary, executable, l1Before, l1Preview,
    indexBudget: { ...budget, hardCap: budgets.core.hardCapChars, deltaChars: l1Preview.length - l1Before.length },
  };
  // 计划账不保存正文或目录。空操作和预算拒绝均不给执行资格。
  if (executable) await plans.save(scope.scopeId, plan.id, {
    kind: view.kind, planDigest: view.planDigest, diff, unchanged, changedItems: diff.length, summary, plan,
  });
  return view;
}

export async function executeAdjustment({ service, plans, scope, binding, entry, payload, budgets, check, record }) {
  verify(entry, binding);
  const { plan, planId, planDigest } = entry;
  const { operationId } = payload;
  const edit = plan.topicEdit;
  if (edit && (typeof payload.content !== "string" || digest(payload.content) !== edit.contentHash)) conflict("确认正文与预览不一致");
  await check();
  if (entry.executed && entry.executedWith !== operationId) conflict("该计划已执行");
  let receipt = entry.receipt;
  let warning, recordingPending = false;
  if (!receipt) {
    if (!plan.executable || plan.budgetHash !== digest(budgets)) conflict("预算或执行条件已变化");
    const group = plan.groupChange;
    receipt = await service.mutate({
      operationId, approvalDigest: planDigest, expectedIndexSignature: plan.signature,
      changes: edit ? [{ kind: "topic", key: edit.key, expectedRevision: edit.expectedRevision,
        text: payload.content, topic: edit.topic, ...(edit.expectedRevision === null ? { createdIn: scope.sessionId } : {}) }] : plan.edits.map(e => ({ kind: "topic", key: e.key, expectedRevision: e.expectedRevision, indexPatch: e.after })),
      ...(group ? { groups: { expectedRevision: group.expectedRevision, groups: group.after } } : {}),
    }, check);
    try {
      await plans.markExecuted(scope.scopeId, planId, operationId, receipt);
    } catch {
      recordingPending = true;
      warning = "整理已提交，记录暂未保存。请使用同一操作标识重试以恢复记录。";
    }
    if (edit && !warning) {
      try {
        const saved = await record({ kind: "updated", scopeId: scope.scopeId, topicKey: edit.key });
        if (saved?.ok === false) warning = "内容已保存，暂未记录活动。";
      }
      catch { warning = "内容已保存，暂未记录活动。"; }
    }
  }
  return { planId, planDigest, operationId, result: {
    ...receipt, committed: true, recordingPending, unchanged: entry.unchanged ?? [],
    undoPlanId: warning || edit || plan.undoOf || entry.undoneBy ? null : planId,
    ...(warning ? { warning } : {}),
  } };
}

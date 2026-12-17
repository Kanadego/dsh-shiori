import { renderL1 } from "./render.mjs";
import { validateGroupsData, GROUPS_VERSION } from "./groups.mjs";
import { validateTopic } from "./topics.mjs";
import { fail } from "./errors.mjs";

// 只用可见快照中的主组。旧组没有 indexMode 时保持原展开效果。
// 归档行交给 renderL1 统一计数，整组归档另给出按组检索的线索。
export function buildIndexProjection({ coreText, topics, groups = [], activeScopeId }, render = renderL1) {
  const entries = validateGroupsData({ version: GROUPS_VERSION, groups }, "groups.json", { legacy: true }).groups;
  const byKey = new Map(entries.map(g => [g.key, []]));
  const keys = new Set();
  const diagnostics = [];
  const hidden = new Set();
  const folded = [];
  let archivedCount = 0;
  for (const topic of topics) {
    validateTopic(topic, "projection.topic");
    if (keys.has(topic.key)) fail("INVALID_INPUT", "duplicate topic key: " + topic.key);
    keys.add(topic.key);
    if (topic.archivedAt !== undefined) archivedCount++;
    const primary = topic.group?.[0];
    if (!primary) continue;
    const members = activeScopeId && topic.scopeId !== activeScopeId ? undefined : byKey.get(primary);
    if (members) members.push(topic);
    else diagnostics.push({ reason: "missing-group", group: primary, topic: topic.key });
  }
  for (const group of entries) {
    const members = byKey.get(group.key);
    if (!members.length) continue;
    if (group.key.trim() !== group.key || !group.title.trim() || /[\r\n]/.test(group.title)) {
      diagnostics.push({ reason: "invalid-label", group: group.key });
      continue;
    }
    if (keys.has(group.key)) {
      diagnostics.push({ reason: "key-conflict", group: group.key });
      continue;
    }
    if (!group.summary.trim()) {
      diagnostics.push({ reason: "missing-summary", group: group.key });
      continue;
    }
    if (group.indexMode !== "folded") continue;
    const active = members.filter(m => m.archivedAt === undefined);
    const ordinary = active.filter(m => !m.pinned && m.indexVisibility !== "direct");
    if (active.length && !ordinary.length) continue;
    for (const m of ordinary) hidden.add(m.key);
    folded.push({
      ...group,
      members: (active.length ? active : members).map(m => ({
        key: m.key, archived: m.archivedAt !== undefined,
      })),
    });
  }
  const visible = topics.filter(t => !hidden.has(t.key));
  const result = render({ coreText, topics: visible, ...(folded.length ? { groups: folded } : {}) });
  return {
    ...result, archivedCount, diagnostics,
    direct: visible.filter(t => t.archivedAt === undefined).map(t => t.key).sort(),
    folded: folded.map(g => g.key).sort(),
  };
}

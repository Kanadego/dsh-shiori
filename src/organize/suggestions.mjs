// 本地、只读。每个新组必须有共同短语，不通过传递闭包扩展成员。
import { cosineSimilarity } from "../semantic/index.mjs";
import { createHash } from "node:crypto";
import { buildIndexProjection } from "../core/index-projection.mjs";
import { evaluateTopics } from "../forgetting/topic-temperature.mjs";
import { toFormulaParams } from "../forgetting/params.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const byKey = (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
const words = new Intl.Segmenter("zh", { granularity: "word" });
const common = new Set(("的 与 和 及 用于 使用 关于 如何 在 以及 相关 默认 设置 通用 未分类 未归类 项目 程序 工作 工作流 文档 说明 基础 规范 协作 " +
  "测试 规则 流程 配置 工具 开发 部署 指南 手册 操作 执行 审阅 验收 记录 管理 数据 记忆 方案 设计 版本 任务 问题 处理 系统 功能 复现 步骤 测试用例 " +
  "api sdk cli http https url sql test tests config docs role review task workflow rules guide notes tool setup project general uncategorized the for and").split(" "));

function terms(row) {
  const out = new Map();
  function add(raw, field, latin) {
    const key = raw.toLowerCase();
    if (common.has(key) || key.length < 2 || (latin && key.length < 3) || /^\d+$/.test(key)) return;
    if (!out.has(key)) out.set(key, { raw, field, latin });
  }
  for (const field of ["title", "summary", "key"]) {
    const text = (row[field] || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
    for (const [chunk] of text.matchAll(/[A-Za-z][A-Za-z0-9]*|\p{Script=Han}+/gu)) {
      if (/^[a-z]/i.test(chunk)) { add(chunk, field, true); continue; }
      // 保留完整词边界。分词器会把“工作台”拆成“工作”和“台”，故同时保留连续词。
      const parts = Array.from(words.segment(chunk), s => s.segment);
      for (let i = 0; i < parts.length; i++) {
        let phrase = "";
        for (let j = i; j < parts.length && j < i + 6; j++) {
          const p = parts[j];
          if (common.has(p) && !(p === "工作" && j === i)) break;
          phrase += p;
          if (phrase.length > 18) break;
          if (p.length === 1 && j + 1 < parts.length && parts[j + 1].length === 1) continue;
          add(phrase, field, false);
        }
      }
    }
  }
  return out;
}
const label = field => ({ title: "标题", summary: "简介", key: "标识" })[field];
const protectedRow = t => t.pinned || t.groupLocked || t.indexVisibility === "direct";
const strength = v => v.field === "title" ? 6 : v.field === "summary" ? 4 : 1;
const rank = (a, b) => b.score - a.score || byKey(a, b);

function collect(rows, index) {
  const result = new Map();
  for (const row of rows) {
    for (const [k, value] of index.get(row.key)) {
      if (!result.has(k)) result.set(k, []);
      result.get(k).push({ row, ...value });
    }
  }
  return result;
}

function shared(rows, index) {
  const result = [];
  for (const [key, hits] of collect(rows, index)) {
    const named = hits.filter(h => h.field !== "key");
    if (named.length < 2 || (key.length < 3 && named.filter(h => h.field === "title").length < 2)) continue;
    const best = named.sort((a, b) => strength(b) - strength(a) || byKey(a.row, b.row))[0];
    result.push({ key, hits: named, title: best.raw,
      score: strength(best) + Math.min(key.length, 12) + Math.min(named.length, 5) * 2 });
  }
  return result.sort(rank);
}

function groupProfile(g, rows, index) {
  const members = rows.filter(t => t.group.includes(g.key));
  const counts = collect(members, index);
  const names = terms(g);
  const title = g.title.toLowerCase().trim();
  if (title.length >= 3 && !common.has(title)) names.set(title, { raw: g.title, field: "title" });
  return { ...g, members, counts, names };
}

function match(t, profile, index) {
  const reasons = [];
  let score = 0;
  for (const [k, v] of index.get(t.key)) {
    const name = profile.names.get(k);
    const members = profile.counts.get(k);
    const exact = name?.field === "title";
    const consensus = members && members.length >= 2;
    if (!exact && !consensus && name?.field !== "summary") continue;
    if (k.length < 3 && !(exact && v.field === "title")) continue;
    if (v.field === "key" && (!consensus || k.length < 4)) continue;
    // 不能把同一词组的连续子串叠加成多个证据。
    const points = exact ? 16 + strength(v) : consensus ? 7 + strength(v) : 2 + strength(v);
    reasons.push({ key: k, score: points, text: label(v.field) + "含「" + v.raw + "」，" +
      (exact ? "与组名对应" : consensus ? "与组内 " + members.length + " 篇相同" : "与分组简介一致") });
  }
  const independent = [];
  for (const r of reasons.sort(rank)) {
    if (independent.some(i => i.key.includes(r.key) || r.key.includes(i.key))) continue;
    independent.push(r);
    score += r.score;
    if (independent.length === 3) break;
  }
  return { key: profile.key, title: profile.title, score, reasons: independent.map(r => r.text) };
}

const frequentReads = 3;

function groupIdeas(rows, groups, index, recheck, reads) {
  const profiles = groups.filter(g => !["general", "uncategorized"].includes(g.key) ||
    !["通用", "未归类"].includes(g.title)).map(g => groupProfile(g, rows, index));
  const result = [], buckets = new Map(), free = [];
  for (const g of profiles) {
    // 仅提示可验证的截短，绝不直接改已有名称。
    const full = shared(g.members, index).find(c => c.hits.length === g.members.length &&
      c.title.length > g.title.length && c.title.endsWith(g.title) && !groups.some(x => x.title === c.title));
    if (full && g.title.length === 2 && !full.hits[0].latin)
      result.push({ kind: "rename", title: full.title, target: g.key, keys: g.members.map(t => t.key),
        reasons: ["组内所有专题都含「" + full.title + "」，原组名「" + g.title + "」可能被截短"] });
  }
  for (const t of rows) {
    // 保留组内常用成员作为匹配依据，只排除对它们的收纳和改组建议。
    if (protectedRow(t) || (t.group.length && !recheck) || reads.get(t.key) >= frequentReads) continue;
    const ranked = profiles.map(g => match(t, g, index)).filter(x => x.score >= 11).sort(rank);
    const best = ranked[0];
    if (!best) { if (!t.group.length) free.push(t); continue; }
    if (t.group.includes(best.key)) continue;
    const close = ranked.filter(x => best.score - x.score <= 3);
    if (close.length > 1 || best.score < 13) {
      result.push({ kind: "choose", title: "需要确认归属", keys: [t.key],
        alternatives: close.map(x => x.key), reasons: close.map(x => x.title + " · " + x.reasons.join("、")) });
      continue;
    }
    if (!buckets.has(best.key)) buckets.set(best.key, {
      kind: "move", target: best.key, title: best.title, keys: [], reasons: [],
    });
    const idea = buckets.get(best.key);
    idea.keys.push(t.key);
    idea.reasons.push(t.title + " · " + best.reasons.join("、"));
  }
  result.push(...buckets.values());
  const used = new Set();
  for (const c of shared(free, index)) {
    const hits = c.hits.filter(h => !used.has(h.row.key));
    if (hits.length < 2 || groups.some(g => g.title.toLowerCase() === c.key)) continue;
    const keys = hits.map(h => h.row.key).sort();
    for (const k of keys) used.add(k);
    result.push({ kind: "create", title: c.title, keys,
      summary: hits.slice(0, 3).map(h => h.row.title).join("、").slice(0, 60),
      reasons: [hits.every(h => h.field === "title") ? "标题共同包含「" + c.title + "」" :
        "标题或简介共同包含「" + c.title + "」"] });
  }
  return result;
}

function impact(snapshot, idea) {
  const { groups, topics, coreText } = snapshot;
  const keys = new Set(idea.keys);
  let key = idea.target;
  let afterGroups = groups;
  if (idea.kind === "create") {
    key = "g-" + hash(idea.keys).slice(0, 12);
    afterGroups = [...groups, { key, title: idea.title, summary: idea.summary, indexMode: "folded",
      order: groups.reduce((n, g) => Math.max(n, g.order), 0) + 10 }];
  }
  const after = topics.map(t => !keys.has(t.key) ? t : idea.kind === "direct"
    ? { ...t, indexVisibility: "direct" }
    : { ...t, group: [key, ...t.group.slice(1).filter(k => k !== key)] });
  const projection = buildIndexProjection({ activeScopeId: snapshot.activeScopeId, coreText, topics: after, groups: afterGroups });
  const delta = projection.text.length - snapshot.projection.text.length;
  const size = list => JSON.stringify(list.filter(t => t.scopeId === snapshot.activeScopeId && t.group.includes(key)).map(t => ({
    key: t.key, title: t.title, summary: t.summary, retention: t.retention ?? "standing",
    archived: !!t.archivedAt, updated: t.updated, chars: (t.body ?? "").length,
  }))).length;
  const memberChars = size(after);
  return { delta, memberChars, extraChars: Math.max(0, memberChars - size(topics)), folded: projection.folded.includes(key) };
}

export function reviewDirectory(snapshot, { events = [], samples = [], skipped = 0, now, params, soft, recheck = false, ignored = [], supplemental = [] }) {
  const { activeScopeId, groups, signature } = snapshot;
  const rows = snapshot.topics.filter(t => t.scopeId === activeScopeId && !t.archivedAt).sort(byKey);
  const index = new Map(rows.map(t => [t.key, terms(t)]));
  const end = Date.parse(now), start = end - 30 * 86400000;
  const local = events.filter(e => e.scopeId === activeScopeId && Date.parse(e.at) <= end &&
    ["read", "group_list", "updated", "search_hit"].includes(e.kind));
  const enough = !skipped && local.some(e => Date.parse(e.at) <= start);
  const recent = local.filter(e => Date.parse(e.at) >= start);
  const sampled = samples.filter(s => Date.parse(s?.at) >= start && Date.parse(s?.at) <= end).length;
  const counts = kind => {
    const map = new Map();
    for (const e of recent) if (e.kind === kind) {
      const id = kind === "read" ? e.topicKey : e.groupKey;
      map.set(id, (map.get(id) || 0) + 1);
    }
    return map;
  };
  const reads = counts("read"), lists = counts("group_list");
  const ideas = groupIdeas(rows, groups, index, recheck, reads).concat(supplemental);
  const thermal = evaluateTopics({ topics: rows, groups, events: local, now, params: toFormulaParams(params) });
  const cooled = new Map(thermal.topics.map(t => [t.key, t]));
  const seen = new Map();
  for (const t of rows) {
    const count = reads.get(t.key) || 0;
    if (!protectedRow(t) && count >= frequentReads && t.group.length && !snapshot.projection.direct.includes(t.key)) {
      ideas.push({ kind: "direct", title: "在目录中单独显示", keys: [t.key], target: t.group[0],
        reasons: ["近 30 天读取 " + count + " 次，单独显示可保留分组并直接看到这篇专题"] });
    }
    if (t.summary.length >= 48) ideas.push({ kind: "shorten", title: "精简简介", keys: [t.key],
      reasons: ["简介占 " + t.summary.length + " 字符，编辑后再预览实际变化"] });
    for (const field of ["title", "summary"]) {
      const text = t[field].toLowerCase().replace(/[\s\p{P}]/gu, "");
      if (text.length < (field === "title" ? 3 : 10)) continue;
      const k = field + text, other = seen.get(k);
      if (!other) seen.set(k, t.key);
      else {
        ideas.push({ kind: "duplicate", title: "疑似重复", keys: [other, t.key],
          reasons: [(field === "title" ? "标题" : "简介") + "忽略标点和空格后相同，请核对正文"] });
        break;
      }
    }
    const cold = cooled.get(t.key);
    if (enough && cold?.canCool && !t.pinned && !count) ideas.push({
      kind: "cold", title: "长期未用", keys: [t.key], reasons: [cold.reason, "近 30 天无读取，归档后可恢复"],
    });
  }
  const chars = snapshot.projection.text.length;
  const byId = new Map(rows.map(t => [t.key, t]));
  const ignoredIds = new Set(ignored);
  const items = ideas.map(idea => {
    const targets = new Set(idea.alternatives ?? (idea.target ? [idea.target] : []));
    const chosen = new Set(idea.keys);
    const sources = rows.filter(t => chosen.has(t.key) || t.group.some(k => targets.has(k)));
    const id = hash([1, activeScopeId, idea.kind, idea.title, idea.keys, groups.filter(g => targets.has(g.key)),
      sources.map(t => [t.key, snapshot.topicRevisions[t.key]])]);
    const usage = idea.keys.map(k => ({ key: k, reads: reads.get(k) || 0 }));
    const stats = ["move", "create", "direct"].includes(idea.kind) ? impact(snapshot, idea) : null;
    const known = enough && idea.keys.every(k => Date.parse(byId.get(k).updated) <= start);
    const frequent = usage.some(r => r.reads >= frequentReads);
    // 无会话级缓存/调用链证据。用一次额外查目录的成员长度估算回本次数，不将直读计作目录调用。
    const breakEven = stats?.delta < 0 && stats.folded ? Math.ceil(stats.memberChars / -stats.delta) : null;
    // 只外推实际水位采样次数。已发生的查组只扣新增成员，未知的额外调用按 0/1 次分别展示。
    const groupReads = lists.get(idea.target) || 0;
    const net = known && sampled && breakEven ? -stats.delta * sampled - stats.extraChars * groupReads : null;
    const caution = frequent ? "经常读取，建议保留直接入口" : !known ? "暂无足够记录，按需选择" :
      stats?.delta >= 0 ? "没有节省目录空间" : net !== null && net < stats.memberChars ?
      "一次额外查组就可能抵消收益" : chars < soft ? "当前水位较低，可保持独立" : null;
    return { ...idea, id, ignored: ignoredIds.has(id), usage, stats, breakEven, caution,
      groupReads, sampled, net };
  });
  items.sort((a, b) => Number(a.ignored) - Number(b.ignored) ||
    (chars >= soft ? Number(!!a.caution) - Number(!!b.caution) || (a.stats?.delta ?? 0) - (b.stats?.delta ?? 0) : 0));
  return { items, signature, chars, soft, enough, skipped, recheck };
}

// 本次请求内计算，不写入闪回索引。优先已有文字建议，包括被忽略的建议。
export async function semanticGroupIdeas(snapshot, review, { events = [], now, skipped }, embed) {
  const occupied = new Set(review.items.filter(i => ["move","choose","create"].includes(i.kind)).flatMap(i => i.keys));
  const reads = new Map(), end = Date.parse(now);
  for (const e of events) {
    const age = end - Date.parse(e.at);
    if (e.scopeId === snapshot.activeScopeId && e.kind === "read" && age >= 0 && age <= 30 * 86400000)
      reads.set(e.topicKey, (reads.get(e.topicKey) || 0) + 1);
  }
  const groups = snapshot.groups.filter(g => !["general","uncategorized"].includes(g.key)
    && !["通用","未归类"].includes(g.title) && g.title.trim()).sort(byKey);
  const topics = snapshot.topics.filter(t => t.scopeId === snapshot.activeScopeId && !t.archivedAt &&
    !t.group.length && !protectedRow(t) && !occupied.has(t.key) && !(reads.get(t.key) >= frequentReads)).sort(byKey);
  const empty = notice => ({ ideas: [], notice });
  if (skipped) return empty("读取记录不完整，已暂停语义匹配。");
  if (!groups.length) return empty("请先创建一个有明确名称的分组。");
  if (!topics.length) return empty("没有需要补充匹配的独立专题。");
  if (groups.length + topics.length > 128) return empty("待比较的专题与分组合计超过 128 项，本次只显示文字建议。");
  const vector = row => embed([row.title, row.summary].filter(Boolean).join("。").slice(0, 512));
  const profiles = [];
  for (const group of groups) profiles.push({ group, vec: await vector(group) });
  const buckets = new Map();
  let matches = 0;
  for (const topic of topics) {
    const vec = await vector(topic);
    const [first, second] = profiles.map(p => ({ group: p.group, score: cosineSimilarity(vec, p.vec) }))
      .sort((a,b) => b.score - a.score);
    if (!(first.score >= 0.60) || (second && first.score - second.score < 0.07)) continue;
    const { key, title } = first.group;
    if (!buckets.has(key)) buckets.set(key, { kind: "move", semantic: true, target: key, title, keys: [], reasons: [] });
    const item = buckets.get(key);
    item.keys.push(topic.key);
    item.reasons.push(topic.title + " · 本地模型判断标题和简介与「" + title + "」意思相近，请核对后再移动。");
    matches++;
  }
  return { ideas: [...buckets.values()], notice: "已在本机比较 " + topics.length + " 篇独立专题，补充 " + matches + " 篇建议。" };
}

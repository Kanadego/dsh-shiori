// Shiori F1b · 语义召回合并（字面命中优先，向量只做补位）。
//
// 先按原始消息取字面结果。仅在有空位且有正文时调用一次 embed；失败时
// 只记录错误，保留字面结果。向量索引只读，跳过缺失、过期、已冷却的卡。
// 相似度决定哪些卡补位，同批按 id 展示。两路共用选卡与单跳扩散逻辑，
// 已占用的字面种子、锚点和关联先排除，关联也只填剩余名额。
// 不再构造合成 trigger 或重扫查询，避免截句、分块引入虚假的字面命中。
//
// 阈值拍板（SEMANTIC_SIMILARITY_THRESHOLD = 0.45，实测校准）：
//   模型 Xenova/bge-small-zh-v1.5（512 维，MIT）。用 F1a 的 24 条夹具
//   （test/semantic/eval-fixtures.json，卡片仅以 title 作被嵌文本——这是
//   最弱表示；真实卡片还有 summary/content，分界只会更宽）实测余弦分布：
//     负样本（24 句 × 9 张非目标卡）：p50≈0.31–0.34，p95≈0.41–0.43，max≈0.51；
//     正样本（目标卡）：p25≈0.48，转述对（paraphrase 12 条）q8 0.417–0.711、
//     fp32 0.415–0.694。
//   0.45 取两分布之间的实测谷底（负样本 p95 之上、正样本 p25 之下）。
//   校准脚本对 0.40–0.75 扫描：q8 在 0.45 处向量 recall@5 = 22/24，0.50 处
//   掉到 18/24；再低（0.40）就会放进成批 p90 段负样本。偏保守的代价是漏补
//   （字面兜底仍在），放太开的代价是误投占满 3+2 名额——取谷底偏上。
//   实测数据随 dtype/模型版本会漂移；换模型后应重跑 scripts/eval-recall.mjs
//   重新校准。该常量只在召回层生效，不影响 matchSparks 任何行为。

import { prepareSparkRecall } from "./match.mjs";
import { semanticQuery } from "./query-text.mjs";
import { cosineSimilarity } from "../semantic/index.mjs";

export const SEMANTIC_SIMILARITY_THRESHOLD = 0.45;

/**
 * 字面 + 向量合并召回。
 *
 * @param {object} args 与 matchSparks 完全相同的召回参数（scopeId / userText /
 *   sparks / seenKeys / sessionId / contextEpoch / maxSeeds / maxRelated），外加：
 * @param {object|null} args.provider F1a 契约 provider（null = 语义召回关闭）。
 * @param {((sparkId: string) => {revision:number, vec:Float32Array}|null)|null} args.vectorsFor
 *   向量索引读取口（controller 注入；null = 无索引）。返回的 vec 须已归一化或
 *   至少同空间——cosineSimilarity 自带归一化处理，两种都成立。
 * @param {number} [args.threshold] 相似度阈值（默认 SEMANTIC_SIMILARITY_THRESHOLD）。
 * @returns {Promise<{match: object, semantic: object}>}
 *   match：投递层消费的合并结果（provider 为 null / 不可用时 = 纯字面结果本体）；
 *   semantic：诊断块 {enabled, used, threshold, candidates, error, topScore,
 *   scored, cooledIds}（controller 转存进 getStatus.diagnostics.semantic，并随
 *   0.5-4D 投递诊断账本逐轮落账；不进入 match，不影响投递层）。0.5-4D 新增：
 *   topScore = 本轮实际评分的最高余弦（无人被评分时 null，越线与否都如实记，
 *   「差多少才命中」由此回答）；scored = { sparkId: 余弦分 }（本轮真正被评分的
 *   逐卡分数——只含合格且向量新鲜且未 seen 的卡，是投递诊断
 *   semantic_below_threshold 归因与最高分证明的数据源）；cooledIds = 语义可行
 *   （合格 + 向量新鲜）但被 seen 冷却预过滤掉的卡 id（投递诊断 seen_cooldown
 *   归因的语义侧证据；字面侧来自 match.anchors）。
 */
export async function mergeSemanticRecall({
  scopeId,
  userText,
  sparks,
  seenKeys,
  sessionId,
  contextEpoch,
  maxSeeds = 3,
  maxRelated = 2,
  provider = null,
  vectorsFor = null,
  threshold = SEMANTIC_SIMILARITY_THRESHOLD,
} = {}) {
  // 与 matchSparks 共用入参校验，编程错误原样抛出。
  const { literal, blocks, eligible, isSeen, freeSlots, selectVectors } = prepareSparkRecall({
    scopeId, userText, sparks, seenKeys, sessionId, contextEpoch, maxSeeds, maxRelated,
  });

  const diag = {
    enabled: provider !== null && vectorsFor !== null,
    used: false,
    threshold,
    candidates: 0,
    error: null,
    // 0.5-4D：逐卡评分证据（见 @returns）。所有 return 路径形状一致——
    // 未走到评分段的路径 scored 恒空 / topScore 恒 null / cooledIds 恒空。
    topScore: null,
    scored: {},
    cooledIds: [],
  };
  if (!diag.enabled || !freeSlots) return { match: literal, semantic: diag };
  const text = semanticQuery(blocks);
  if (!text) return { match: literal, semantic: diag };

  let query;
  try {
    query = await provider.embed(text);
  } catch (error) {
    // provider 不可用（模型没装 / 下载失败 / 推理异常）：与纯字面逐字节等价，
    // 错误经 diag 上报诊断，不外溢、不打挂 pre-step。
    diag.error = error instanceof Error ? error.message : String(error);
    return { match: literal, semantic: diag };
  }

  // 候选收集：合格卡片 + 新鲜向量 + 未 seen + 不在字面结果里。
  const takenIds = new Set();
  for (const item of [...literal.seeds, ...literal.anchors, ...literal.related]) takenIds.add(item.id);
  const ranked = [];
  for (const card of eligible) {
    if (takenIds.has(card.id)) continue;
    // revision 必须是合法整数（seenKeyFor / 向量新鲜度比对的前提）；
    // matchSparks 对无 revision 的卡也不给种子，这里提前跳过保持一致。
    if (!Number.isInteger(card.revision) || card.revision < 0) continue;
    const entry = vectorsFor(card.id);
    if (entry === null || entry.revision !== card.revision) continue; // 缺失/过期：重建负责
    if (entry.vec.length !== query.length) continue; // 维度不符：索引与模型错配，跳过不抛
    if (isSeen(card)) {
      // 0.5-4D：语义可行但被冷却——seen_cooldown 归因的语义侧证据。
      diag.cooledIds.push(card.id);
      continue; // 闸门一（预过滤）：已冷却的卡绝不因相似度翻红
    }
    let cos;
    try {
      cos = cosineSimilarity(query, entry.vec);
    } catch {
      continue; // 维度/数值异常已在上面防住；再兜一层，不让单条坏数据炸掉召回
    }
    diag.scored[card.id] = cos; // 0.5-4D：逐卡评分证据（阈值上下都记）
    if (cos >= threshold) ranked.push({ card, cos });
  }
  diag.candidates = ranked.length;
  // 0.5-4D：本轮最高余弦（阈值越没越线都如实记——「差多少才命中」的依据）。
  const scoredValues = Object.values(diag.scored);
  if (scoredValues.length > 0) diag.topScore = Math.max(...scoredValues);
  if (ranked.length === 0) {
    return { match: literal, semantic: diag };
  }
  ranked.sort((a, b) => (b.cos !== a.cos ? b.cos - a.cos : (a.card.id < b.card.id ? -1 : a.card.id > b.card.id ? 1 : 0)));
  const picked = ranked.slice(0, freeSlots).map(({ card }) => card);
  const vector = selectVectors(picked, takenIds);
  diag.used = vector.seeds.length > 0;
  const match = {
    ...literal,
    seeds: [...literal.seeds, ...vector.seeds],
    related: [...literal.related, ...vector.related],
  };
  return { match, semantic: diag };
}

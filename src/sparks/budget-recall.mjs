import { fail, requireObject } from "../core/errors.mjs";
import { matchSparks, MAX_SEEDS } from "./match.mjs";
import { mergeSemanticRecall, SEMANTIC_SIMILARITY_THRESHOLD } from "./semantic-recall.mjs";

export const DEFAULT_SEMANTIC_BUDGET_MS = 150;

// 一次调用只有一个截止时间。即使 provider 不支持中止，返回结果也不等它结束。
// timing 是返回瞬间的快照；此后可通过 onLateSettlement 观察迟到的原始推理结果。
export async function recallWithBudget(input) {
  requireObject(input, "input");
  const {
    clock = input.timers?.now ? input.timers : performance,
    timers = clock?.setTimeout ? clock : globalThis,
    budgetMs = DEFAULT_SEMANTIC_BUDGET_MS, matchFn = matchSparks, recallFn = mergeSemanticRecall,
    signal, onLateSettlement, ...args
  } = input;
  if ((typeof clock !== "function" && typeof clock?.now !== "function")
    || typeof timers?.setTimeout !== "function" || typeof timers.clearTimeout !== "function") {
    fail("INVALID_INPUT", "Invalid clock or timers");
  }
  const now = typeof clock === "function" ? clock : () => clock.now();
  const startedAt = now();
  if (!Number.isFinite(budgetMs) || budgetMs < 0) fail("INVALID_INPUT", "Expected non-negative budgetMs");
  const elapsed = () => now() - startedAt;
  const expired = () => elapsed() >= budgetMs;
  const literal = matchFn(args); // 在 try 之外保留入参校验错误，也把字面扫描算进预算。
  const { provider, vectorsFor, maxSeeds = MAX_SEEDS, threshold = SEMANTIC_SIMILARITY_THRESHOLD } = args;
  const enabled = provider != null && vectorsFor != null;
  const diagnostics = {
    enabled, used: false, threshold, candidates: 0, error: null, topScore: null, scored: {}, cooledIds: [],
  };
  const controller = new AbortController();
  function timing(degradedReason, lateResolved = false) {
    return {
      startedAt, budgetMs, elapsedMs: elapsed(), timedOut: degradedReason === "timeout",
      lateResolved, aborted: controller.signal.aborted, degradedReason,
    };
  }
  const text = typeof args.userText === "string" ? args.userText : args.userText?.role === "user" && args.userText.text;
  if (!enabled || !budgetMs || !text || literal.seeds.length >= Math.min(maxSeeds, MAX_SEEDS)) {
    return { match: literal, semantic: diagnostics, timing: timing(null) };
  }

  let settled = false;
  let startedEmbed = false;
  let observed = false;
  let timer;
  const result = Promise.withResolvers();
  function finish(outcome) {
    settled = true;
    if (timer !== undefined) timers.clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    result.resolve(outcome);
  }
  function degrade(reason, error, lateResolved = false) {
    if (settled) return;
    if (reason === "timeout" || reason === "aborted") controller.abort();
    finish({ match: literal, semantic: { ...diagnostics, error }, timing: timing(reason, lateResolved) });
  }
  function cancel() { degrade("aborted", "ABORTED"); }
  function timeout() { degrade("timeout", "SEMANTIC_TIMEOUT"); }
  function observe(status) {
    if (observed || !onLateSettlement) return;
    observed = true;
    const event = Object.freeze({ elapsedMs: elapsed(), status });
    // 观测钩子的异常不能成为未处理的拒绝，也不向钩子交出卡片或向量。
    Promise.resolve().then(() => onLateSettlement(event)).catch(() => {});
  }

  // 直接包装 embed：mergeSemanticRecall 会捕获 provider 异常，因此必须在它
  // 捕获之前区分迟到成功/失败；过期向量不得再进入打分与索引读取。
  const wrapped = Object.create(provider);
  Object.defineProperty(wrapped, "embed", { value: async (query, options) => {
    if (startedEmbed || settled || expired()) fail("SEMANTIC_UNAVAILABLE", "Request no longer active");
    startedEmbed = true;
    let vector;
    try {
      vector = await provider.embed(query, { ...options, signal: controller.signal });
    } catch (error) {
      if (settled || expired()) {
        if (!settled) degrade("timeout", "SEMANTIC_TIMEOUT", false);
        observe("rejected");
      } else if (error?.code === "SEMANTIC_TIMEOUT") degrade("timeout", error.message);
      throw error;
    }
    if (settled || expired()) {
      if (!settled) degrade("timeout", "SEMANTIC_TIMEOUT", true);
      observe("fulfilled");
      fail("SEMANTIC_TIMEOUT", "Late vector discarded");
    }
    return vector;
  } });

  async function run() {
    try {
      const response = await recallFn({ ...args, provider: wrapped, signal: controller.signal });
      if (settled) {
        if (!startedEmbed) observe("fulfilled");
        return;
      }
      if (expired()) return degrade("timeout", "SEMANTIC_TIMEOUT", true);
      if (response.semantic.error != null) return degrade("error", response.semantic.error);
      finish({ ...response, timing: timing(null) });
    } catch (error) {
      if (settled) {
        if (!startedEmbed) observe("rejected");
      } else if (expired() || error?.code === "SEMANTIC_TIMEOUT") timeout();
      else degrade("error", error instanceof Error ? error.message : String(error));
    }
  }

  if (signal?.aborted) cancel();
  else if (expired()) timeout();
  else {
    signal?.addEventListener("abort", cancel, { once: true });
    // Node 对超过 32 位范围的延迟会改成 1ms；按剩余预算分段，避免提前超时。
    function arm() {
      const remaining = budgetMs - elapsed();
      if (remaining <= 0) timeout();
      else timer = timers.setTimeout(arm, Math.min(Math.ceil(remaining), 2 ** 31 - 1));
    }
    arm();
    void run();
  }
  return result.promise;
}

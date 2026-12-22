import { fail } from "../../core/errors.mjs";
import { checkTimeout, rpcError } from "./protocol.mjs";

// 单个调度器只服务一份模型。高优先级只影响空闲槽的分配，不抢占正在运行的推理。
export function createScheduler({ concurrency = 1, maxBackgroundQueue = 64 } = {}) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1
    || !Number.isSafeInteger(maxBackgroundQueue) || maxBackgroundQueue < 0) {
    fail("INVALID_INPUT", "Invalid scheduler capacity");
  }
  const foreground = new Set(), background = new Set();
  let active = 0, timeouts = 0;

  function pump() {
    while (active < concurrency && (foreground.size || background.size)) {
      const queue = foreground.size ? foreground : background;
      const job = queue.values().next().value;
      queue.delete(job);
      active++;
      void execute(job);
    }
  }

  async function execute(job) {
    try {
      const result = await job.run(job.controller.signal);
      job.finish(null, result);
    } catch (error) {
      job.finish(error ?? rpcError("SEMANTIC_UNAVAILABLE"));
    } finally {
      // 底层若忽略 signal，仍须等它真正结束才能复用槽。
      active--;
      pump();
    }
  }

  async function schedule(run, { priority = "foreground", signal, timeoutMs } = {}) {
    if (typeof run !== "function" || !["foreground", "background"].includes(priority)) {
      fail("INVALID_INPUT", "Invalid inference request");
    }
    if (timeoutMs !== undefined) checkTimeout(timeoutMs);
    if (signal?.aborted) throw rpcError("ABORTED");
    const queue = priority === "foreground" ? foreground : background;
    if (queue === background && active >= concurrency && queue.size >= maxBackgroundQueue) {
      throw rpcError("QUEUE_FULL");
    }
    const controller = new AbortController();
    const result = Promise.withResolvers();
    let done = false;
    const job = { run, controller, finish };
    const abort = () => cancel(signal.reason?.code === "SEMANTIC_TIMEOUT" ? "SEMANTIC_TIMEOUT" : "ABORTED");
    const timer = timeoutMs === undefined ? null : setTimeout(() => cancel("SEMANTIC_TIMEOUT"), Math.ceil(timeoutMs));
    function finish(error, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) result.reject(error);
      else result.resolve(value);
    }
    function cancel(code) {
      if (done) return;
      if (code === "SEMANTIC_TIMEOUT") timeouts++;
      queue.delete(job);
      const error = rpcError(code);
      finish(error);
      controller.abort(error);
    }
    signal?.addEventListener("abort", abort, { once: true });
    queue.add(job);
    pump();
    return result.promise;
  }

  return {
    schedule,
    stats: () => ({ foregroundQueued: foreground.size, backgroundQueued: background.size, active, timeouts }),
  };
}

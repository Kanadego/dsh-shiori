// T09/T11/T12 子进程夹具：真实独立进程提交（可故障强杀/慢思考/barrier）或持锁。
// 用法：node shiori07-tx-child.mjs <commit|hold-lock> --job <job.json> --result <result.json>
// commit job: {root, stateRoot?, activeScopeId?, lockTimeoutMs?, faultAfter?, plan,
//              ready?, barrier?, policyReady?, policyDelayMs?, renderDelayMs?, renderReady?}
// hold-lock job: {root, holdMs?, ready?, release?, done?}

import { promises as fsp } from 'node:fs';
import { createFileStore } from '../../../src/storage/store.mjs';
import { withLock } from '../../../src/storage/lockfile.mjs';
import { stubRenderL1, stubEvaluateMutation, TEST_CONFIG } from '../helpers.mjs';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
const mode = process.argv[2];
const jobFile = arg('job');
const resultFile = arg('result');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = async (file) => {
  try { await fsp.access(file); return true; } catch { return false; }
};

async function writeResult(obj) {
  await fsp.writeFile(resultFile, JSON.stringify(obj, null, 2), 'utf8');
}

try {
  const job = JSON.parse(await fsp.readFile(jobFile, 'utf8'));
  if (mode === 'hold-lock') {
    try {
      await withLock(job.root, { timeoutMs: job.lockTimeoutMs ?? 20_000, retryMs: 20 }, async () => {
        if (job.ready) await fsp.writeFile(job.ready, 'held', 'utf8');
        const deadline = Date.now() + (job.holdMs ?? 4_000);
        while (Date.now() < deadline) {
          if (job.release && await exists(job.release)) break;
          await sleep(20);
        }
      });
      if (job.done) await fsp.writeFile(job.done, 'done', 'utf8');
      await writeResult({ ok: true });
      process.exit(0);
    } catch (err) {
      await writeResult({ ok: false, code: err.code, message: err.message, details: err.details });
      process.exit(1);
    }
  }

  if (mode !== 'commit') throw new Error(`unknown mode: ${mode}`);

  let policy = stubEvaluateMutation;
  if (job.policyDelayMs || job.policyRelease) {
    policy = async (input) => {
      if (job.policyReady) await fsp.writeFile(job.policyReady, 'thinking', 'utf8');
      if (job.policyRelease) {
        const deadline = Date.now() + (job.policyDelayMs ?? 10_000);
        while (!(await exists(job.policyRelease))) {
          if (Date.now() >= deadline) break;
          await sleep(20);
        }
      } else if (job.policyDelayMs) {
        await sleep(job.policyDelayMs);
      }
      return stubEvaluateMutation(input);
    };
  }
  let renderL1 = stubRenderL1;
  if (job.renderDelayMs) {
    renderL1 = (input) => {
      if (job.renderReady) {
        try { void fsp.writeFile(job.renderReady, 'rendering', 'utf8'); } catch { /* ignore */ }
      }
      const out = stubRenderL1(input);
      if (job.renderDelayMs) {
        // renderL1 在契约里是同步函数；锁外测试用 policyDelayMs，render 这里保持同步。
      }
      return out;
    };
  }
  const options = {
    root: job.root,
    activeScopeId: job.activeScopeId ?? 'amber',
    policy,
    renderL1,
    config: TEST_CONFIG,
    lockTimeoutMs: job.lockTimeoutMs ?? 15_000,
    faultAfter: job.faultAfter ?? null,
  };
  if (job.stateRoot !== undefined) options.stateRoot = job.stateRoot;
  const store = await createFileStore(options);
  if (job.ready) await fsp.writeFile(job.ready, 'ready', 'utf8');
  if (job.barrier) {
    const deadline = Date.now() + 15_000;
    while (!(await exists(job.barrier))) {
      if (Date.now() > deadline) throw new Error('barrier timeout');
      await sleep(10);
    }
  }
  try {
    const result = await store.commit(job.plan);
    await writeResult({ ok: true, returned: true, result });
  } catch (err) {
    await writeResult({
      ok: false, returned: false, code: err.code, message: err.message, details: err.details,
    });
  }
  process.exit(0);
} catch (err) {
  if (resultFile) {
    try { await writeResult({ ok: false, fatal: String(err?.stack ?? err) }); } catch { /* ignore */ }
  }
  process.exit(1);
}

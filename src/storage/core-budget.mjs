// DSH 在配置生效时发布。只共享记忆核心的四项限制，不共享人设、授权或宿主运行参数。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_CONFIG, validateConfig } from "../core/config.mjs";
import { fail, isPlainRecord } from "../core/errors.mjs";
import { atomicReplace } from "./fsutil.mjs";

const FILE = ".shiori-core-budget.json";
const FIELDS = ["hardCapChars", "targetChars", "softRatio", "hardRatio"];

function limits(core) {
  const fields = Object.fromEntries(FIELDS.map(key => [key, core[key]]));
  validateConfig({ core: fields });
  return fields;
}

export async function publishCoreBudget(root, core, coordinator) {
  const file = join(root, FILE);
  const content = JSON.stringify({ version: 1, core: limits(core) }) + "\n";
  try {
    if (await readFile(file, "utf8") === content) return;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  await coordinator.runTransaction(() => atomicReplace(file, content));
}

// 旧库和独立库没有文件时使用原有默认值。损坏的配置不能静默退回更宽松的限制。
export async function readCoreBudget(root) {
  let raw;
  try {
    raw = await readFile(join(root, FILE), "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    return { shared: false, core: limits(DEFAULT_CONFIG.core) };
  }
  try {
    const doc = JSON.parse(raw);
    if (doc?.version === 1 && isPlainRecord(doc.core) && FIELDS.every(key => Number.isFinite(doc.core[key]))) {
      return { shared: true, core: limits(doc.core) };
    }
  } catch { /* 统一报错，不将文件内容带入面板或工具回执。 */ }
  fail("INVALID_STATE", "共享核心记忆预算无效，请在 DSH 中检查预算并重载插件。");
}

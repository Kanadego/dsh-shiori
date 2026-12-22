import { fail, requireObject } from "./errors.mjs";

function check(ok, message) {
  if (!ok) fail("INVALID_INPUT", message);
}

function validate(input) {
  requireObject(input, "input");
  const { kind, base, current, proposed, maxChars = null } = input;
  check(["topic", "core", "persona"].includes(kind), "Invalid kind");
  check(base == null || typeof base === "string", "Invalid base");
  check(typeof current === "string" && typeof proposed === "string", "Expected string bodies");
  check(maxChars === null || (Number.isSafeInteger(maxChars) && maxChars > 0), "Invalid maxChars");
}

// 每块保留前置分隔符，逐列 join("") 可无损还原原稿，包括 CRLF 和行尾空格。
// 空行或 ATX 标题才开启新块；段内换行不会把同一段拆成多个独立修改。
function blocks(text) {
  const result = [];
  const boundary = /(?:\r?\n)(?:[ \t]*\r?\n)+|\r?\n(?= {0,3}#{1,6}[ \t])/g;
  let start = 0;
  for (const match of text.matchAll(boundary)) {
    if (match.index > start && match.index + match[0].length < text.length) {
      result.push(text.slice(start, match.index));
      start = match.index;
    }
  }
  result.push(text.slice(start));
  return result;
}

function hunk(base, current, proposed) {
  let type = "conflict";
  if (current === proposed) type = current === base ? "common" : "both";
  else if (base === current) type = "proposed";
  else if (base === proposed) type = "current";
  return { type, base, current, proposed };
}

const heading = block => /^ {0,3}#{1,6}[ \t]+[^\r\n]+/.exec(block.trimStart())?.[0] ?? null;

// 只接受一对一定位。重复段落、旧段出现在新位置、标题层次或标题更名都需人工检查。
function aligned(base, other) {
  if (base.length !== other.length) return false;
  const positions = new Map(base.map((block, i) => [block.trim(), i]));
  if (positions.size !== base.length || new Set(other.map(s => s.trim())).size !== other.length) return false;
  return other.every((block, i) => {
    const origin = positions.get(block.trim());
    return block.trim() && (origin === undefined || origin === i) && heading(base[i]) === heading(block);
  });
}

// 结构变化仍禁止自动合并。若剩余唯一锚点能证明只删去一个非首段，
// 或基准末段仍为原位置的锚点，可为人工裁决保留空位和独立追加段。
function project(base, other) {
  if (aligned(base, other)) return { parts: other, tail: "" };
  if (other.length > base.length && other[base.length - 1] === base.at(-1)) {
    const parts = other.slice(0, base.length);
    const rest = other.slice(base.length);
    const anchors = new Set(base.map(s => s.trim()));
    if (aligned(base, parts) && rest.every(s => !anchors.has(s.trim()))) {
      return { parts, tail: rest.join("") };
    }
  }
  if (other.length === base.length - 1 && aligned(base, base)) {
    const index = base.findIndex((s, i) => s !== other[i]);
    if (index > 0 && other.slice(index).every((s, j) => s === base[index + 1 + j])) {
      const parts = other.slice();
      parts.splice(index, 0, "");
      return { parts, tail: "" };
    }
  }
  return null;
}

function diff(base, current, proposed, kind) {
  if (base != null) {
    const b = blocks(base);
    const c = project(b, blocks(current)), p = project(b, blocks(proposed));
    if (c && p) {
      const hunks = b.map((part, i) => hunk(part, c.parts[i], p.parts[i]));
      if (c.tail || p.tail) hunks.push(hunk("", c.tail, p.tail));
      const persona = kind === "persona" && current !== base && proposed !== base;
      for (const part of hunks) {
        if (part.current !== part.proposed && (persona || !part.current || !part.proposed)) part.type = "conflict";
      }
      // 追加的单边尾段属于独立内容；结构变动自身依旧不能触发自动改写。
      if (!persona && (!!c.tail !== !!p.tail)) hunks.at(-1).type = c.tail ? "current" : "proposed";
      const structural = !!(c.tail || p.tail) || c.parts.includes("") || p.parts.includes("");
      return { aligned: !structural, localized: true, hunks };
    }
  }
  // 对齐存疑时仅展示完整三稿，不推测删除点或移动方向。
  return { aligned: false, hunks: [hunk(base ?? null, current, proposed)] };
}

function groups(group) {
  if (group === null) return { group: null, conflict: false };
  requireObject(group, "group");
  for (const key of ["base", "current", "proposed"]) {
    const list = group[key];
    check(Array.isArray(list) && [...list].every(s => typeof s === "string"), "Expected string group arrays");
  }
  const { base, current, proposed } = group;
  const equal = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
  if (equal(current, proposed) || equal(base, proposed)) return { group: [...current], conflict: false };
  if (equal(current, base)) return { group: [...proposed], conflict: false };
  return { group: null, conflict: true };
}

function budget(result, maxChars) {
  if (maxChars == null || result.merged.length <= maxChars) return result;
  return {
    ...result, status: "budget-exceeded", reason: "budget-exceeded", merged: null,
    actualChars: result.merged.length, maxChars,
  };
}

// append 的 proposed 是完整 base + 原样后缀。只去重完整追加段，不能用子串吞掉“乙方”中的“乙”。
function append(base, current, proposed) {
  const suffix = proposed.slice(base.length);
  const added = suffix.replace(/^(?:[ \t]*\r?\n)+/, "");
  if (!current) return added;
  const start = current.startsWith(base) ? base.length : 0;
  const tail = current.slice(start);
  if (tail.endsWith(suffix) && (/^\r?\n/.test(suffix) || tail.startsWith(suffix))) return current;
  if (added) {
    let at = current.indexOf(added, start);
    while (at !== -1) {
      const end = at + added.length;
      if ((at === 0 || current[at - 1] === "\n") && (end === current.length || /[\r\n]/.test(current[end]))) return current;
      at = current.indexOf(added, at + 1);
    }
  }
  if (base === "" && !/^\r?\n/.test(suffix)) return current + "\n\n" + suffix;
  return current + suffix;
}

export function mergeThreeWay(input) {
  validate(input);
  const { kind, base, current, proposed, mode = "rewrite", maxChars = null, group = null } = input;
  check(mode === "rewrite" || mode === "append", "Invalid mode");
  const metadata = groups(group);
  const { hunks, aligned, localized } = diff(base, current, proposed, kind);
  const common = { group: metadata.group, hunks, freezeRecommended: false };
  const conflict = reason => ({
    ...common, status: "conflict", reason, merged: null, freezeRecommended: kind === "persona",
  });
  const success = (status, merged) => budget({ ...common, status, reason: null, merged }, maxChars);

  if (base == null && current !== proposed) return conflict("missing-base");
  if (metadata.conflict) return conflict("group-conflict");
  if (current === proposed || proposed === base) return success("unchanged", current);
  if (mode === "append" && !proposed.startsWith(base)) return conflict("invalid-append");
  if (current === base) return success("fast-forward", proposed);
  if (kind === "persona") return conflict("persona-concurrent");
  if (mode === "append") {
    if (current.startsWith(base)) {
      const merged = append(base, current, proposed);
      common.hunks = [
        hunk(base, base, base),
        hunk("", current.slice(base.length), ""),
        hunk("", "", proposed.slice(base.length)),
      ];
      return success(merged === current ? "unchanged" : "merged", merged);
    }
    if (!current || !localized) return conflict("ambiguous-alignment");
    if (hunks.some(h => h.type === "conflict")) return conflict("overlap");
    const merged = hunks.map(h => h.type === "proposed" ? h.proposed : h.current).join("");
    return success(merged === current ? "unchanged" : "merged", merged);
  }
  if (!aligned) return conflict("ambiguous-alignment");
  if (hunks.some(h => h.type === "conflict")) return conflict("overlap");
  return success("merged", hunks.map(h => h.type === "proposed" ? h.proposed : h.current).join(""));
}

// 新稿若增段，只允许旧段按原顺序完整出现一次。不能可靠定位时交上层重显差异。
function locate(current, latest) {
  if (aligned(current, latest)) return current.map((_, i) => i);
  if (latest.length <= current.length) return null;
  const positions = new Map();
  latest.forEach((part, i) => {
    const key = part.trim();
    positions.set(key, positions.has(key) ? -1 : i);
  });
  const indexes = current.map(part => positions.get(part.trim()));
  return indexes.every((index, i) => index >= 0 && (!i || index > indexes[i - 1])) ? indexes : null;
}

const separator = part => /^(?:[ \t]*\r?\n)*/.exec(part)[0];

export function resolveConflict(input) {
  validate(input);
  const { kind, base, current, proposed, latestCurrent = current, resolution, manualBody, maxChars = null } = input;
  check(typeof latestCurrent === "string", "Invalid latestCurrent");
  check(["keep-current", "accept-proposed", "reject-both", "manual", "defer"].includes(resolution), "Invalid resolution");
  if (resolution === "manual") check(typeof manualBody === "string", "Invalid manualBody");

  const changed = latestCurrent !== current;
  const original = diff(base, current, proposed, kind);
  const hunks = changed ? diff(base, latestCurrent, proposed, kind).hunks : original.hunks;
  const pending = { hunks, resolved: false, unfreeze: false, freezeRecommended: kind === "persona" };
  const stale = reason => ({ ...pending, status: "stale", reason, merged: null });
  const finish = body => {
    const result = budget({ ...pending, status: "resolved", reason: null, merged: body }, maxChars);
    if (result.status === "budget-exceeded") return result;
    return { ...result, resolved: true, unfreeze: true, freezeRecommended: false };
  };

  const latest = changed ? blocks(latestCurrent) : original.hunks.map(h => h.current);
  let indexes = original.hunks.map((_, i) => i);
  if (changed) {
    if (kind === "persona" || !original.localized || resolution === "manual") return stale("changed-current");
    indexes = locate(original.hunks.map(h => h.current), latest);
    if (!indexes) return stale("ambiguous-alignment");
    for (const [i, h] of original.hunks.entries()) {
      if (h.type !== "conflict" && !(resolution === "accept-proposed" && h.type === "proposed")) continue;
      const next = latest[indexes[i]];
      // 在文首插入新段会把原首段变为后续段，只忽略这次新增的段间分隔符。
      const comparable = i === 0 && indexes[i] > 0 ? next.slice(separator(next).length) : next;
      if (h.current !== comparable) return stale("changed-dispute");
    }
  }

  if (resolution === "defer") return { ...pending, status: "deferred", reason: null, merged: latestCurrent };
  if (resolution === "keep-current") return finish(latestCurrent);
  if (resolution === "manual") return finish(manualBody);
  if (!original.localized) {
    if (resolution === "accept-proposed") return finish(proposed);
    return stale(base == null ? "missing-base" : "ambiguous-alignment");
  }

  for (const [i, h] of original.hunks.entries()) {
    const disputed = h.type === "conflict" || (kind === "persona" && h.current !== h.proposed);
    if (!disputed && !(resolution === "accept-proposed" && h.type === "proposed")) continue;
    const index = indexes[i];
    const prefix = i === 0 && index > 0 ? separator(latest[index]) : "";
    latest[index] = prefix + (resolution === "accept-proposed" ? h.proposed : h.base);
  }
  return finish(latest.join(""));
}

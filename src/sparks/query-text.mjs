// Spark 只分析本轮用户消息的副本。关键词可见全文，语义查询只看连续正文块。

const QUERY_LIMIT = 192;
// 只认行首的时间戳（可带日期、毫秒和时区）紧接常用级别，且至少两行相邻。
// 单行报错、自然语言中提及时间或 ERROR 等词均保留。
const LOG = /^\s*\[?(?:\d{4}-\d\d-\d\d[ T])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?\]?\s+\[?(?:TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|CRITICAL)\b/i;

// 引用和围栏（行首 ``` 或 ~~~，按 CommonMark 围栏规则处理）允许行首 0～3 个空格。
// 围栏只由同符号、不短于开头且无尾注的独立行结束；未闭合时直到消息末尾均为材料。
// 行内代码和普通引号仍属正文。
export function bodyBlocks(text) {
  if (!text) return [];
  const lines = text.split(/(\r\n?|\n)/); // 偶数项为行，奇数项为原换行符。
  const blocks = [];
  function pushBlock(lo, hi) {
    while (lo <= hi && !lines[lo].trim()) lo += 2;
    while (hi >= lo && !lines[hi].trim()) hi -= 2;
    if (lo <= hi) blocks.push(lines.slice(lo, hi + 1).join(""));
  }
  let start = 0;
  let fence = null;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i];
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1].startsWith(fence)) fence = null;
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (open && (open[1][0] === "~" || !open[2].includes("`"))) {
        fence = open[1];
      } else if (!/^ {0,3}>/.test(line)) {
        const logBlock = LOG.test(line) && (LOG.test(lines[i - 2] ?? "") || LOG.test(lines[i + 2] ?? ""));
        if (!logBlock) continue;
      }
    }
    // 只保留原文中真正连续的区间，并去掉材料邻接的空行碎片。不能在删除材料后拿拼接结果做关键词匹配。
    if (start < i) pushBlock(start, i - 2);
    start = i + 2;
  }
  if (start === 0) return [text];
  if (start < lines.length) pushBlock(start, lines.length - 1);
  return blocks;
}

// 长文按换行或常见中英文句末标点分句。末尾保留右引号与右括号；
// 紧跟 ASCII 字母/数字/下划线或路径分隔符的点（如版本号、文件名、标识符、域名、相对路径）不分句。
// 只需记住末三句：倒数第二句若为短问或双问，仍能带上它的前一句。
function lastSentences(text) {
  const sentences = [];
  let start = 0;
  function append(end, question) {
    const sentence = text.slice(start, end).trim();
    if (sentence) {
      sentences.push({ start, end, sentence, question });
      if (sentences.length > 3) sentences.shift();
    }
    start = end;
  }
  const boundary = /[\r\n]+|(?:[。！？!?…]|(?<!\.)\.+(?![A-Za-z0-9_./\\]))+["'”’」』）)\]]*/gu;
  for (const match of text.matchAll(boundary)) {
    append(match.index + match[0].length, /[?？]/.test(match[0]));
  }
  append(text.length, false);
  return sentences;
}

// 仅认句首的明确请求，不在叙述句中搜索零散的“请”等字样。
const REQUEST = /^(?:请(?:帮|你|问|给|把|为|用|将|告诉|说明|介绍|解释|比较|对比|分析|列出|总结|推荐|提供|写|做|查|看)|帮我|帮忙|麻烦(?:你|帮)|能否|可不可以|能不能|please\b|(?:could|can|would) you\b)/i;

function withinLimit(text, limit) {
  return text.length <= limit || (text.length <= limit * 2 && [...text].length <= limit);
}

export function semanticQuery(blocks) {
  const body = blocks.join("\n");
  if (!body.trim()) return "";
  if (withinLimit(body, QUERY_LIMIT)) return body;

  const sentences = lastSentences(body);
  const selected = sentences.slice(-2).findLast(s => s.question || REQUEST.test(s.sentence)) ?? sentences.at(-1);
  const previous = sentences[sentences.indexOf(selected) - 1];
  const includePrevious = selected.question && previous && (previous.question || withinLimit(selected.sentence, 9));
  const text = body.slice(includePrevious ? previous.start : selected.start, selected.end).trim();
  // 只展开可能被选中的尾部；每个 Unicode 码点最多占两个 UTF-16 码元。
  return [...text.slice(-2 * QUERY_LIMIT)].slice(-QUERY_LIMIT).join("");
}

// P5-Q 包清单测试：复用 scripts/verify-package.mjs 的纯函数核查 + tarball 白名单断言。
// tarball 检查执行真实 `npm pack --dry-run --json`（本地、离线、不产出文件）。
//
// R5（owner review r-596f3955）：单槽 / 组合两种验收模式必须显式。
//   - single：本工作副本（基线 + Q）。expected-from-P 只作 pending 信息，
//     complete=false 如实标注「不可独立发行」。
//   - combined：任何生产相对 import 缺失即失败；用 temp 合成树（SYNTHETIC 标注）
//     验证模式语义，真实 P 组合闭包由 dsh-smoke 的 combined 路径覆盖（immutable
//     P 提交存在时运行，否则如实 not-run）。
//
// R6（owner review r-abffad61）：断言不得把「Q 单槽提交态」硬编码成产品不变量。
//   最终合成树（P 的 controller.mjs / protocol.mjs 在位）里 WORKQ 自身就是完整
//   闭包，原两条 WORKQ 断言必然翻红。因此按树内实际状态自适应：
//   - hasPFiles=false（单槽提交树）→ 保留 single 断言（expectedFromP 恰为两文件、
//     complete=false、combined 对 WORKQ 必须失败）；
//   - hasPFiles=true（owner 合并树）→ 断言 WORKQ 即完整闭包（complete=true、
//     expectedFromP=[]、combined 通过）。两种形态都有 temp 树证据分支，互不依赖
//     WORKQ 的提交形态。

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  runChecks,
  checkPackageJson,
  checkPatchYml,
  checkClientBundle,
  checkTarball,
  checkTarballCollect,
  checkImports,
  checkAntigravityPackage,
  checkAntigravityImports,
  checkReleasePrivacy,
  COLLECT_FLOOR,
  EXPECTED_FROM_P,
} from "../../scripts/verify-package.mjs";

const WORKQ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkg = JSON.parse(readFileSync(join(WORKQ, "package.json"), "utf8"));

// #c83851：version 等值判据的期望值来源。`CHANGELOG.md` 里最新的一条 `### vX.Y.Z` 标题
// 就是发版号，发版时「在 CHANGELOG 顶部加一条 + 改 package.json」是同一步；任何一边漏改
// 都会让下方用例变红，因此不需要在测试里再硬编码一份版本数字。
const CHANGELOG_FILE = join(WORKQ, "CHANGELOG.md");

function comparePrerelease(left, right) {
  if (left.length === 0 || right.length === 0) return right.length - left.length; // 正式版 > 同号预发布
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    if (left[i] === right[i]) continue;
    const leftNumeric = /^\d+$/.test(left[i]);
    const rightNumeric = /^\d+$/.test(right[i]);
    if (leftNumeric && rightNumeric) return Number(left[i]) - Number(right[i]);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return left[i] < right[i] ? -1 : 1;
  }
  return left.length - right.length;
}

function compareReleaseVersions(left, right) {
  for (let i = 0; i < 3; i += 1) if (left.nums[i] !== right.nums[i]) return left.nums[i] - right.nums[i];
  return comparePrerelease(left.pre, right.pre);
}

// CHANGELOG 里的版本标题（`### v0.5.1 · 2026-12-01（…）`）就是发版号的唯一声明处。
const RELEASE_HEADING_RE = /^#{2,4}\s+v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/gm;

function parseChangelogReleases(text) {
  return [...text.matchAll(RELEASE_HEADING_RE)].map((match) => ({
    version: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ""}`,
    nums: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".") : [],
  }));
}

const changelogText = existsSync(CHANGELOG_FILE) ? readFileSync(CHANGELOG_FILE, "utf8") : "";
const latestRelease = parseChangelogReleases(changelogText).sort(compareReleaseVersions).at(-1) ?? null;

test("package.json：version 等于 CHANGELOG 最新条目（#c83851）", () => {
  assert.ok(latestRelease, "CHANGELOG.md must contain at least one \"### vX.Y.Z\" heading (the expected-version source)");
  assert.equal(pkg.version, latestRelease.version,
    `package.json version (${pkg.version}) must equal the newest CHANGELOG entry v${latestRelease.version}; bump both in the same change`);
  assert.ok(changelogText.includes(`v${latestRelease.version}`),
    `CHANGELOG.md must carry a heading for v${latestRelease.version}`);
});

// 树形态判定（R6）：两个跨槽生产文件是否已在树内。owner 合并树 = true。
const hasPFilesInTree = existsSync(join(WORKQ, "src", "plugin", "controller.mjs"))
  && existsSync(join(WORKQ, "src", "plugin", "protocol.mjs"));

// owner 归档的 immutable P 提交（board submissions 目录；绝不读 P 工作副本）。
// 取最新（attempt/createdAt 排序），供 temp 真实叠加树用；不可用时返回 null，
// 相关用例如实 not-run。
function findLatestPSubmission() {
  const submissionsDir = join(WORKQ, "..", "..", "submissions", "P");
  if (!existsSync(submissionsDir)) return null;
  const candidates = [];
  for (const entry of readdirSync(submissionsDir)) {
    const manifestPath = join(submissionsDir, entry, "manifest.json");
    const filesDir = join(submissionsDir, entry, "files");
    if (!existsSync(join(filesDir, "src", "plugin", "controller.mjs"))) continue;
    if (!existsSync(join(filesDir, "src", "plugin", "protocol.mjs"))) continue;
    let attempt = 0;
    let createdAt = "";
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      attempt = Number(manifest.attempt) || 0;
      createdAt = String(manifest.createdAt ?? "");
    } catch { /* 无法解析的清单按最旧处理 */ }
    candidates.push({ entry, files: filesDir, attempt, createdAt });
  }
  candidates.sort((a, b) => (b.attempt - a.attempt) || b.createdAt.localeCompare(a.createdAt) || b.entry.localeCompare(a.entry));
  return candidates[0] ?? null;
}

const pSubmission = findLatestPSubmission();

test("package.json：包名/版本/license 如实标注（公开发布态）", () => {
  assert.equal(pkg.name, "dsh-shiori");
  // 这里只校验 semver 形状（允许 -beta.N 这类预发布后缀）；version 的等值判据在下方
  // #c83851 用例——期望值读自 docs/releases 最新发版记录，不在此硬编码第二份。
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  assert.equal(pkg.private, undefined, "publishing requires the private flag to be gone");
  assert.equal(pkg.license, "CC-BY-NC-SA-4.0", "license is CC BY-NC-SA 4.0, matching the LICENSE file");
  assert.equal(pkg.type, "module");
});

// #d0705b：dsh peer/engines/compatibility 范围必须是预发布感知的复合串（reviewer
// q-ecc0c414f21e5586 拍板五处一并统一：engines.dsh、3 个 @deepseek-ai/dsh-* peer、
// dsh.compatibility.dsh——后者仓内不读、是宿主侧兼容门控声明，与 peer 同一失败模式，
// 留旧串会自相矛盾）。旧窄范围 ">=0.2.1-rc.2 <0.3.0" 踩 semver 的预发布排除规则
// （比较器集中没有同 [major,minor,patch] 元组的预发布比较器时，任何预发布版本都不
// 匹配），实测 satisfies('0.2.2-rc.1', 旧范围) === false，rc 构建被静默排除
// （DSH contributing.md 明确警告）。|| 右支补 0.2.2 预发布元组。
// 第三支 >=0.3.0-rc.1 <0.4.0-0 接纳 0.3.0 预发布系列（0.3.0-rc.* 与 0.3.0 正式版）；
// 前两支的 <-0 上界仍把 0.2.x 与 0.3.x 分开，0.4.0 及以后不会被误接纳。
// 包本身零 dependencies（verify-package 强制 peers only），装包环境不保证有
// semver：可用则对五组版本做真实 satisfies 判定；不可用则退化为下方
// 「范围字符串逐字相等」断言（它恒在，两种环境都兜住）。
const DSH_RANGE = ">=0.2.1-rc.2 <0.3.0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0";

test("package.json：dsh peer/engines/compatibility 五处统一复合范围并实测预发布判定（#d0705b）", async () => {
  for (const name of ["@deepseek-ai/dsh-system-prompt", "@deepseek-ai/dsh-tools", "@deepseek-ai/dsh-typert-protocol"]) {
    assert.equal(pkg.peerDependencies?.[name], DSH_RANGE, `peerDependencies.${name} is the unified prerelease-aware range`);
  }
  assert.equal(pkg.engines?.dsh, DSH_RANGE, "engines.dsh carries the same unified range");
  assert.equal(pkg.dsh?.compatibility?.dsh, DSH_RANGE, "dsh.compatibility.dsh (host-side gate) carries the same unified range");

  let satisfies = null;
  try {
    const mod = await import("semver");
    const semver = mod.satisfies ? mod : mod.default;
    satisfies = semver?.satisfies ?? null;
  } catch { /* 装包环境可能无 semver（包零 dependencies）→ 走逐字相等退化 */ }
  if (!satisfies) {
    assert.ok(true, "semver unavailable: range semantics degrade to the literal-equality assertions above (real satisfies runs wherever semver resolves)");
    return;
  }
  for (const [version, expected] of [
    ["0.2.1-rc.2", true],
    ["0.2.2-rc.1", true],
    ["0.2.2", true],
    ["0.2.0", false],
    ["0.3.0-0", false],
    ["0.3.0-rc.1", true],
    ["0.3.0-rc.2", true],
    ["0.3.0", true],
    ["0.4.0-alpha.1", false],
    ["0.4.0-rc.1", true],
    ["0.4.0", true],
    ["0.5.0-rc.1", false],
  ]) {
    assert.equal(satisfies(version, DSH_RANGE), expected, `satisfies(${version}, dsh range) must be ${expected}`);
  }
});

test("package.json：npm test 显式纳入 test/plugin 且保留旧域脚本", () => {
  assert.ok(pkg.scripts.test.includes("test/plugin/*.test.mjs"), "npm test covers test/plugin");
  for (const domain of ["test/core", "test/host", "test/storage", "test/service", "test/integration", "test/runtime", "test/completion", "test/acceptance", "test/sparks", "test/organize", "test/forgetting"]) {
    assert.ok(pkg.scripts.test.includes(domain), `npm test keeps ${domain}`);
  }
  assert.ok(pkg.scripts["test:p5"].includes("test/plugin"));
  assert.ok(pkg.scripts["verify:package"].includes("verify-package.mjs"));
});

test("package.json：files 收入 antigravity 与发版必需文件，排除 docs/DESIGN/AGENTS/凭据", () => {
  for (const required of ["index.mjs", "icon.png", "bin", "src", "client", "antigravity", "scripts", "test", "cordis.patch.yml", "README.md", "CHANGELOG.md", "LICENSE"]) {
    assert.ok(pkg.files.includes(required), "files must include " + required);
  }
  for (const entry of pkg.files) {
    assert.ok(!/^docs(?:\/|$)/i.test(entry), "files must not include docs: " + entry);
    assert.ok(!/(^|\/)(?:DESIGN|AGENTS)\.md$/i.test(entry), "files must not include repo-only docs: " + entry);
    assert.ok(!/\.token(?:\.|$)/i.test(entry), "files must not include token files: " + entry);
  }
});

// R6：按树形态自适应（不把「Q 单槽提交态」当不变量）。
//   - 单槽提交树：expectedFromP 恰为两个跨槽文件且 complete=false（诚实标注不可独立发行）；
//   - owner 合并树（P 文件在位）：WORKQ 即完整闭包，complete=true、expectedFromP=[]。
test("imports 核查：按树内 P 文件在位与否自适应（single 模式全部通过）", () => {
  const checks = runChecks({ withTarball: false, mode: "single" });
  for (const check of checks) {
    assert.deepEqual(check.detail, [], `${check.name}: ${check.detail.join("; ")}`);
  }
  for (const name of ["antigravity package", "antigravity imports", "release privacy"]) {
    const check = checks.find((candidate) => candidate.name === name);
    assert.ok(check && check.ok, name + " must run and pass in single mode");
  }
  const imports = checks.find((c) => c.name === "relative imports");
  if (!hasPFilesInTree) {
    assert.deepEqual(imports.expectedFromP.map((line) => line.split(" ")[0]).sort(), [...EXPECTED_FROM_P].sort(),
      "单槽提交树：expected-from-P 恰为两个跨槽文件（owner 组合后必须在包内）");
    assert.equal(imports.complete, false, "single-slot package is not distributable on its own");
  } else {
    assert.deepEqual(imports.expectedFromP, [], "合并树：跨槽文件已在位，无 pending-from-P");
    assert.equal(imports.complete, true, "合并树即完整闭包，single 模式下也必须 complete");
  }
});

test("combined 模式（temp 合成树）：import 闭包完整则通过；缺任一生产文件即失败", async () => {
  const root = mkdtempSync(join(tmpdir(), "shiori-q-pkg-combined-"));
  try {
    // temp 组合树：Q 全部生产文件 + SYNTHETIC 占位的 P 跨槽文件（仅测模式语义，不发布）
    for (const entry of ["package.json", "index.mjs", "src", "client", "cordis.patch.yml"]) {
      cpSync(join(WORKQ, entry), join(root, entry), { recursive: true });
    }
    writeFileSync(join(root, "src", "plugin", "controller.mjs"),
      "// SYNTHETIC TEST STUB (combined-mode packaging semantics only; NOT shipped).\nexport async function createShioriPluginController() { return {}; }\n");
    writeFileSync(join(root, "src", "plugin", "protocol.mjs"),
      "// SYNTHETIC TEST STUB (combined-mode packaging semantics only; NOT shipped).\nexport const MANAGEMENT_METHODS = {};\nexport function validateManagementPayload() {}\n");
    const ok = checkImports(root, { mode: "combined" });
    assert.equal(ok.ok, true, `combined closure must pass: ${ok.detail.join("; ")}`);
    assert.equal(ok.complete, true);
    assert.deepEqual(ok.expectedFromP, [], "no pending-from-P left in combined tree");

    // 删除任一生产文件 → combined 校验必须失败（不完整包不得视为可发行）
    rmSync(join(root, "src", "plugin", "client-rpc.mjs"));
    const broken = checkImports(root, { mode: "combined" });
    assert.equal(broken.ok, false);
    assert.ok(broken.detail.some((line) => line.includes("client-rpc.mjs")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// R6：WORKQ 断言按树形态自适应——单槽树 combined 必须失败；合并树 combined 必须通过。
test("combined 模式对 WORKQ：单槽树失败 / 合并树通过（按树内 P 文件自适应）", () => {
  const result = checkImports(WORKQ, { mode: "combined" });
  if (!hasPFilesInTree) {
    assert.equal(result.ok, false, "combined mode without P files must fail");
    for (const file of EXPECTED_FROM_P) {
      assert.ok(result.detail.some((line) => line.includes(file)), `combined failure mentions ${file}`);
    }
  } else {
    assert.equal(result.ok, true, `merged tree is a complete combined closure: ${result.detail.join("; ")}`);
    assert.equal(result.complete, true);
    assert.deepEqual(result.expectedFromP, []);
  }
});

// R6 要求 2：两种形态都要有 temp 树证据，且不依赖 WORKQ 的提交形态。
//   - 缺席形态：Q 生产文件 + 无 P → combined 失败并点名两个跨槽文件；
//   - 在位形态：叠加 owner 归档最新 P 提交的真实生产文件（绝不写 stub）→ combined 通过。
test("combined 模式（temp 双形态树）：缺 P 失败、叠真实 P 提交通过（范式切换正确）", () => {
  const absent = mkdtempSync(join(tmpdir(), "shiori-q-pkg-absent-"));
  const present = pSubmission ? mkdtempSync(join(tmpdir(), "shiori-q-pkg-present-")) : null;
  try {
    for (const entry of ["package.json", "index.mjs", "src", "client", "cordis.patch.yml"]) {
      cpSync(join(WORKQ, entry), join(absent, entry), { recursive: true });
    }
    // absent 形态与树形态无关：合并树里 cpSync 会带上在位的 P 文件，这里显式移除，
    // 保证「缺 P 必失败」分支在任何提交形态下都真实成立
    rmSync(join(absent, "src", "plugin", "controller.mjs"), { force: true });
    rmSync(join(absent, "src", "plugin", "protocol.mjs"), { force: true });
    const missing = checkImports(absent, { mode: "combined" });
    assert.equal(missing.ok, false, "Q-only temp tree must fail combined");
    for (const file of EXPECTED_FROM_P) {
      assert.ok(missing.detail.some((line) => line.includes(file)), `combined failure mentions ${file}`);
    }

    if (!present) {
      assert.ok(true, "owner 归档 P 提交不可用：真实叠加分支如实 not-run（合成树分支已覆盖语义）");
      return;
    }
    for (const entry of ["package.json", "index.mjs", "src", "client", "cordis.patch.yml"]) {
      cpSync(join(WORKQ, entry), join(present, entry), { recursive: true });
    }
    // 只叠 P 提交的 src 子树（生产文件）；不碰 package.json（P 不持有它）
    cpSync(join(pSubmission.files, "src"), join(present, "src"), { recursive: true });
    const merged = checkImports(present, { mode: "combined" });
    assert.equal(merged.ok, true, `real-P overlay temp tree must pass combined: ${merged.detail.join("; ")}`);
    assert.equal(merged.complete, true);
    assert.deepEqual(merged.expectedFromP, []);
    // 叠加的是真实 P 提交字节（不是 stub）：与 immutable 提交逐字节一致
    assert.equal(readFileSync(join(present, "src", "plugin", "controller.mjs"), "utf8"),
      readFileSync(join(pSubmission.files, "src", "plugin", "controller.mjs"), "utf8"),
      "overlaid controller.mjs must be the real P submission content");
    assert.ok(!readFileSync(join(present, "src", "plugin", "controller.mjs"), "utf8").includes("SYNTHETIC TEST STUB"));
  } finally {
    rmSync(absent, { recursive: true, force: true });
    if (present) rmSync(present, { recursive: true, force: true });
  }
});

// 0.4 分层收口二期：files 白名单新增 scripts/ 与 test/（包内可测——装包后
// npm test 才有运行器可找）。排除清单同步收窄：test 不再排除（review 口径
// q-43e1a0ca62aa1859：改的是「test 不再排除」，不是把整条断言删掉或放宽）。
test("tarball：真实 npm pack --dry-run 白名单", () => {
  const result = checkTarball();
  assert.deepEqual(result.detail, [], result.detail.join("; "));
  assert.ok(result.files.includes("index.mjs"));
  assert.ok(result.files.includes("client/index.js"));
  assert.ok(result.files.includes("cordis.patch.yml"));
  assert.ok(result.files.includes("src/plugin/config.mjs"));
  assert.ok(result.files.includes("icon.png"), "tarball carries the package icon");
  // 包内可测三件套：运行器 / 核查脚本 / 共享 stage 脚手架必须随包发布
  assert.ok(result.files.includes("scripts/run-tests.mjs"), "tarball ships the in-package test runner");
  assert.ok(result.files.includes("scripts/verify-package.mjs"), "tarball ships the package verifier");
  assert.ok(result.files.includes("test/fixtures/stage.mjs"), "tarball ships the shared stage scaffold");
  for (const file of ["antigravity/plugin.json", "antigravity/hooks.json", "antigravity/mcp_config.json", "antigravity/hook.mjs", "antigravity/server.mjs"]) {
    assert.ok(result.files.includes(file), "tarball ships native Antigravity plugin file " + file);
  }
  for (const file of result.files) {
    assert.ok(!/^(phase\d|collab|_backup|node_modules|docs\/)/i.test(file), `tarball excludes ${file}`);
    assert.ok(!/(^|\/)(DESIGN|AGENTS)\.md$/i.test(file), `tarball excludes repo-only doc ${file}`);
    assert.ok(!/REPORT\.md|RESULT\.json|\.tgz$|\.log$/i.test(file), `tarball excludes ${file}`);
    assert.ok(!/\.token([.]|$)|(^|\/)(invite|invitation)([._-]|$)/i.test(file), `tarball excludes credentials ${file}`);
  }
});

// 0.4 收尾（rework attempt 2）：checkTarballCollect 是「先验证再交付」的闸门，
// 必须有自己的自动化覆盖。真实 npm pack → tar 解包到临时目录 → 在包内跑
// `node scripts/run-tests.mjs dev --collect-only`（纯本地操作，无网也能跑；
// 实测约 2-3s，允许耗时，不用 skip/timeout 绕开）。
test("tarball collect：真实 npm pack 解包后包内测试可被自带运行器收集", () => {
  const result = checkTarballCollect();
  assert.deepEqual(result.detail, [], `tarball collect problems: ${result.detail.join("; ")}`);
  assert.equal(result.ok, true, `tarball collect must pass: ${result.detail.join("; ")}`);
  assert.ok(result.collected >= COLLECT_FLOOR,
    `in-package dev collect ${result.collected} test files must be >= floor ${COLLECT_FLOOR}`);
});


// 宿主图标契约（dsh-app-boot MAX_ICON_BYTES = 256 * 1024，材料只认 svg/png/jpg/jpeg/webp，
// 且 icon 必须是包目录内的相对路径，最终转 data URL）。owner 提供的原始 PNG 超限，
// 这里锁定压缩后的成品仍满足上限与格式。
test("icon：包根 icon.png 为 ≤256KiB 的 PNG，package.json.icon 声明且进 files 白名单", () => {
  const iconPath = join(WORKQ, "icon.png");
  assert.ok(existsSync(iconPath), "icon.png present at package root");
  const bytes = readFileSync(iconPath);
  assert.ok(bytes.length > 0 && bytes.length <= 256 * 1024, `icon within 262144 bytes (got ${bytes.length})`);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG magic");
  // PNG IHDR：宽度/高度为大端 uint32，位于偏移 16 / 20
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert.equal(width, 512, "icon width 512");
  assert.equal(height, 512, "icon height 512");
  assert.ok(width >= 256 && height >= 256, "never below the 256x256 floor");
  // PNG IHDR 布局：width@16、height@20、bitDepth@24、colorType@25（即 IHDR 第 10 字节）。
  // 图标现为透明背景版本，colorType 必须是 6（RGBA，带 alpha 通道），否则会退回白底/丢透明。
  assert.equal(bytes[25], 6, `icon colorType must be 6 (RGBA / alpha channel), got ${bytes[25]}`);
  assert.equal(pkg.icon, "./icon.png", "package.json icon is the relative package-root path");
  assert.ok(pkg.files.includes("icon.png"), "icon.png whitelisted in files");
  // 图标路径必须留在包目录内（宿主拒绝越界相对路径）
  const resolved = new URL(pkg.icon, "file:///" + WORKQ.replaceAll("\\", "/") + "/package.json");
  const rootUrl = new URL("file:///" + WORKQ.replaceAll("\\", "/") + "/");
  assert.ok(resolved.href.startsWith(rootUrl.href), "icon path stays inside the package directory");
});

test("antigravity 原生插件包：三份 JSON 合法、相对路径在位、运行时模块 import 闭包完整", () => {
  const packageCheck = checkAntigravityPackage();
  assert.equal(packageCheck.ok, true, packageCheck.detail.join("; "));
  assert.deepEqual(packageCheck.detail, []);
  const imports = checkAntigravityImports();
  assert.equal(imports.ok, true, imports.detail.join("; "));
  assert.deepEqual(imports.detail, []);
  for (const file of [
    "antigravity/hook.mjs",
    "antigravity/server.mjs",
    "src/host/antigravity-adapter.mjs",
    "src/host/antigravity-reader.mjs",
    "src/storage/lockfile.mjs",
  ]) {
    assert.ok(imports.files.includes(file), "antigravity closure must include " + file);
  }
  const privacy = checkReleasePrivacy();
  assert.equal(privacy.ok, true, privacy.detail.join("; "));
  assert.deepEqual(privacy.detail, []);
  assert.ok(privacy.scanned > 100, "packed manifest should be scanned");
  assert.ok(privacy.scannedContent > 0, "shipped runtime/docs content should be scanned");
});

test("antigravity/隐私核查坏输入：坏 JSON、缺相对路径、缺运行时模块、断相对 import、凭据与机器路径均失败", () => {
  const agTmp = mkdtempSync(join(tmpdir(), "shiori-pkg-bad-ag-"));
  try {
    const agDir = join(agTmp, "antigravity");
    cpSync(join(WORKQ, "antigravity"), agDir, { recursive: true });
    writeFileSync(join(agDir, "hooks.json"), "{not json", "utf8");
    let result = checkAntigravityPackage(agTmp);
    assert.equal(result.ok, false);
    assert.ok(result.detail.some((line) => line.includes("antigravity/hooks.json") && line.includes("invalid JSON")), result.detail.join("; "));

    const badHooks = JSON.parse(readFileSync(join(WORKQ, "antigravity", "hooks.json"), "utf8"));
    badHooks.shiori.SessionStart[0].command = "node ./missing-hook.mjs";
    writeFileSync(join(agDir, "hooks.json"), JSON.stringify(badHooks, null, 2), "utf8");
    result = checkAntigravityPackage(agTmp);
    assert.equal(result.ok, false);
    assert.ok(result.detail.some((line) => line.includes("relative path not found: ./missing-hook.mjs")), result.detail.join("; "));

    const badMcp = JSON.parse(readFileSync(join(WORKQ, "antigravity", "mcp_config.json"), "utf8"));
    badMcp.mcpServers.shiori.args = ["../outside-server.mjs"];
    writeFileSync(join(agDir, "mcp_config.json"), JSON.stringify(badMcp, null, 2), "utf8");
    result = checkAntigravityPackage(agTmp);
    assert.equal(result.ok, false);
    assert.ok(result.detail.some((line) => line.includes("relative path escapes antigravity plugin directory: ../outside-server.mjs")), result.detail.join("; "));
  } finally {
    rmSync(agTmp, { recursive: true, force: true });
  }

  const importsTmp = mkdtempSync(join(tmpdir(), "shiori-pkg-bad-imports-"));
  try {
    cpSync(join(WORKQ, "package.json"), join(importsTmp, "package.json"));
    cpSync(join(WORKQ, "antigravity"), join(importsTmp, "antigravity"), { recursive: true });
    cpSync(join(WORKQ, "src"), join(importsTmp, "src"), { recursive: true });
    rmSync(join(importsTmp, "src", "storage", "lockfile.mjs"));
    let broken = checkAntigravityImports(importsTmp);
    assert.equal(broken.ok, false);
    assert.ok(broken.detail.some((line) => line.includes("src/storage/lockfile.mjs")), broken.detail.join("; "));

    cpSync(join(WORKQ, "src", "storage", "lockfile.mjs"), join(importsTmp, "src", "storage", "lockfile.mjs"));
    const readerPath = join(importsTmp, "src", "host", "antigravity-reader.mjs");
    const readerSource = readFileSync(readerPath, "utf8");
    writeFileSync(readerPath, 'import "./missing-helper.mjs";' + String.fromCharCode(10) + readerSource, "utf8");
    broken = checkAntigravityImports(importsTmp);
    assert.equal(broken.ok, false);
    assert.ok(broken.detail.some((line) => line.includes("src/host/missing-helper.mjs")), broken.detail.join("; "));
  } finally {
    rmSync(importsTmp, { recursive: true, force: true });
  }

  const privacyTmp = mkdtempSync(join(tmpdir(), "shiori-pkg-bad-privacy-"));
  try {
    writeFileSync(join(privacyTmp, "leak.mjs"), 'export const home = "C:/Users/example/private";', "utf8");
    writeFileSync(join(privacyTmp, "leak2.mjs"), 'export const ai = "D:/AIagent/secret";', "utf8");
    writeFileSync(join(privacyTmp, "leak-escaped.json"), JSON.stringify({ dataDir: "C:\\Users\\example\\data", toolDir: "D:\\AIagent\\secret" }), "utf8");
    writeFileSync(join(privacyTmp, "leak-pem.mjs"), 'export const key = "-----BEGIN PRIVATE KEY-----";', "utf8");
    writeFileSync(join(privacyTmp, "safe.mjs"), '// D:/AIagent/out is only a comment' + String.fromCharCode(10) + 'export const ok = true;', "utf8");
    const packedFiles = ["leak.mjs", "leak2.mjs", "leak-escaped.json", "leak-pem.mjs", "safe.mjs", "credentials.token", "invite-code.json", "docs/guide.md", "DESIGN.md", "AGENTS.md", "test/fixture-ok.md", "scripts/verify-package.mjs"];
    const result = checkReleasePrivacy(privacyTmp, { packedFiles });
    assert.equal(result.ok, false);
    for (const expected of [
      "packed path forbidden (token/credential file): credentials.token",
      "packed path forbidden (invitation credential): invite-code.json",
      "packed path forbidden (internal workspace dir): docs/guide.md",
      "packed path forbidden (repository-only doc): DESIGN.md",
      "packed path forbidden (repository-only doc): AGENTS.md",
      "leak.mjs:1: machine path pattern (Windows user directory)",
      "leak2.mjs:1: machine path pattern (AIagent directory)",
      "leak-escaped.json:1: machine path pattern (Windows user directory)",
      "leak-escaped.json:1: machine path pattern (AIagent directory)",
      "leak-pem.mjs:1: machine path pattern (PEM private key header)",
    ]) {
      assert.ok(result.detail.includes(expected), "missing expected privacy problem: " + expected + "; got " + result.detail.join("; "));
    }
    assert.ok(!result.detail.some((line) => line.includes("safe.mjs")), "comment-only machine path must not be flagged: " + result.detail.join("; "));
  } finally {
    rmSync(privacyTmp, { recursive: true, force: true });
  }
});

test("单项核查函数可独立复用（坏输入报错）", () => {
  const broken = checkPackageJson({ ...pkg, name: "other", dsh: {} });
  assert.equal(broken.ok, false);
  assert.ok(broken.detail.some((line) => line.includes("name")));
  const badPatch = checkPatchYml("# nothing");
  assert.equal(badPatch.ok, false);
  const badBundle = checkClientBundle("export default {};");
  assert.equal(badBundle.ok, false);
});

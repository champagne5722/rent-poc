// shadcn 指令的擋法（#1365，S2-11）。
// 為什麼：`init`、`apply`、`add --overwrite`、`add --all` 會整批蓋掉後台元件與設定，`shadcn@latest` 會執行網路上最新的程式（ADR-0119）。
// 做法：正面表列。只要認得出是在執行 shadcn，就只接受下面這張清單，其他一律擋下：
//   一、執行的版本是專案固定的版本（package.json 的 shadcn，不寫死在程式）：寫了版本時必須等於它；沒寫版本時，
//       必須在專案內，而且 package.json、package-lock.json、node_modules 裡裝的版本三者相同（npx 只有在本機有裝時才用本機的，否則下載最新版）。
//   二、子指令與旗標：`add <元件>`（不帶 --overwrite、-o、--all、-a）、`info`、`docs`、`search`（別名 list）、`view`、
//       `preset resolve|info|decode|url|open`、`help`、`-h`、`-v`。每個子指令只認表裡的旗標，旗標算不出來一律擋下。
// 只是文字提到時不處理：echo、grep、rg、git commit 訊息、gh 留言本文、寫檔的 heredoc。
// 拆解不了（變數展開不出來、包在不認得的程式裡）而且含有執行 shadcn 的樣子時擋下。
// 不連網路，不依賴 Claude Code。檔案讀取可注入（fsx），測試不碰真實檔案。
import fs from 'node:fs';
import path from 'node:path';
import { findOperations } from './command-ops.mjs';
import { scanComments } from './merge-form.mjs';
import { argsOf, expandWord, rawOf, shellWords, stdinOf } from './shell-text.mjs';

export const CHECK_ID = 'S2-11';

/** 巢狀的包裝（sh -c 裡的 sh -c）最多看幾層。超過時當作拆解不了。 */
const MAX_DEPTH = 5;

/** 只有指令文字含有這個字，才往下拆解。去掉引號與反斜線之後比對，`sha""dcn` 這類拆字也算。 */
export const mentionsShadcn = (command) => /shadcn/i.test(String(command ?? '').replace(/['"\\]/g, ''));

// ---------------------------------------------------------------------------
// 檔案存取

const realFs = {
  read(file) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
  exists(file) {
    try {
      fs.accessSync(file);
      return true;
    } catch {
      return false;
    }
  },
};

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** 往上找 npm 認得的專案資料夾（有 package.json 或 node_modules 的最近一層）。找不到回傳 null。 */
export function projectRoot(cwd, fsx) {
  let dir = path.resolve(cwd);
  for (;;) {
    if (fsx.exists(path.join(dir, 'package.json')) || fsx.exists(path.join(dir, 'node_modules'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** package.json 固定的 shadcn 版本（dependencies 或 devDependencies，必須是精確版本）。讀不到回傳 null。 */
function pinnedVersion(root, fsx) {
  try {
    const pkg = JSON.parse(fsx.read(path.join(root, 'package.json')));
    const v = pkg?.dependencies?.shadcn ?? pkg?.devDependencies?.shadcn;
    return typeof v === 'string' && EXACT_VERSION.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** 鎖定檔與 node_modules 裡的 shadcn 版本。不用 JSON.parse 整份鎖定檔（約 500 KB），只讀 shadcn 那一段。 */
function lockedVersion(root, fsx) {
  const text = fsx.read(path.join(root, 'package-lock.json'));
  return text?.match(/"node_modules\/shadcn":\s*\{\s*"version":\s*"([^"]+)"/)?.[1] ?? null;
}
function installedVersion(root, fsx) {
  try {
    return JSON.parse(fsx.read(path.join(root, 'node_modules', 'shadcn', 'package.json')))?.version ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 結果

const COPY = [
  '  npx --no-install shadcn info --json',
  '  npx --no-install shadcn docs <元件>',
  '  npx --no-install shadcn add <元件> --dry-run',
  '  npx --no-install shadcn add <元件> -c src/components/reui/official',
].join('\n');

const finding = (reason, why) => ({ verdict: 'block', reason, why });
const allow = () => ({ verdict: 'allow' });

function blockResult(found) {
  const first = found[0];
  const whys = [...new Set(found.map((f) => f.why))];
  return {
    kind: 'block',
    reason: first.reason,
    message: [
      `shadcn 指令被擋下（${CHECK_ID}，#1365）：${whys.join('；')}`,
      '規則：只准專案固定的版本（package.json 的 shadcn），子指令只准 `add <元件>`（不帶 --overwrite、-o、--all、-a）、`info`、`docs`、`search`、`view`、`preset resolve`；`init`、`apply`、`add --overwrite`、`add --all` 會整批蓋掉後台元件與設定，一律不准。',
      '可以直接照抄：',
      COPY,
      '使用者在提示寫 `[skip-flow]` 時，得放行這一次指令。',
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// shadcn 的子指令與旗標表（取自固定版本 4.24.1 的原始碼，node_modules/shadcn/dist/index.js 的 Command 定義）

/** 旗標型別：b 是布林、v 是帶值、o 是可帶值（`--diff [path]`）。short 是短旗標對應的長旗標。 */
const OPTIONS = {
  add: {
    long: { '--yes': 'b', '--silent': 'b', '--dry-run': 'b', '--diff': 'o', '--view': 'o', '--cwd': 'v', '--path': 'v', '--overwrite': 'b', '--all': 'b' },
    short: { y: '--yes', s: '--silent', c: '--cwd', p: '--path', o: '--overwrite', a: '--all' },
  },
  info: { long: { '--json': 'b', '--cwd': 'v' }, short: { c: '--cwd' } },
  docs: { long: { '--json': 'b', '--cwd': 'v', '--base': 'v' }, short: { c: '--cwd', b: '--base' } },
  search: { long: { '--json': 'b', '--cwd': 'v', '--query': 'v', '--type': 'v', '--limit': 'v', '--offset': 'v' }, short: { c: '--cwd', q: '--query', t: '--type', l: '--limit', o: '--offset' } },
  view: { long: { '--cwd': 'v' }, short: { c: '--cwd' } },
  'preset-resolve': { long: { '--json': 'b', '--cwd': 'v' }, short: { c: '--cwd' } },
  'preset-decode': { long: { '--json': 'b' }, short: {} },
  'preset-url': { long: {}, short: {} },
  'preset-open': { long: {}, short: {} },
};
const ALIAS = { list: 'search' };
const PRESET_SUB = { resolve: 'preset-resolve', info: 'preset-resolve', decode: 'preset-decode', url: 'preset-url', open: 'preset-open' };
/** 會改寫設定或整批覆蓋元件的子指令。擋下的訊息單獨寫原因。 */
const DESTRUCTIVE = new Set(['init', 'create', 'apply']);
/** 固定版本 4.24.1 的所有子指令名稱與別名（index.js 的 Command 定義）。 */
const KNOWN_SUBCOMMANDS = new Set(['init', 'create', 'add', 'apply', 'build', 'diff', 'docs', 'eject', 'info', 'mcp', 'migrate', 'preset', 'registry', 'search', 'list', 'view']);
const GLOBAL_FLAGS = new Set(['-h', '--help', '-v', '--version']);

/** 一個 token：{ t: 文字, known: 是不是完全算得出來 }。 */
const lit = (tok) => tok.known;

/**
 * 依旗標表拆解子指令之後的字。回傳 { positionals, flags: Map(長旗標 -> 值或 true), problems: [finding] }。
 * 短旗標可以合併（`-yo`）：布林旗標逐字認，帶值的旗標吃掉後面的字（`-cfoo`），其餘字元算不出來。
 * `--` 之後都是位置參數。
 */
function parseOptions(tokens, table) {
  const out = { positionals: [], flags: new Map(), problems: [] };
  const bad = (why) => out.problems.push(finding('shadcn-flag', why));
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const t = tok.t;
    if (t === '--') {
      for (const rest of tokens.slice(i + 1)) out.positionals.push(rest);
      break;
    }
    if (!t.startsWith('-') || t === '-') {
      out.positionals.push(tok);
      continue;
    }
    if (!lit(tok)) {
      bad(`旗標 ${t} 含有算不出來的變數`);
      continue;
    }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = eq > 0 ? t.slice(0, eq) : t;
      const kind = table.long[name];
      if (!kind) {
        bad(`旗標 ${name} 不在這個子指令的清單裡`);
        continue;
      }
      if (kind === 'b') {
        if (eq > 0) bad(`旗標 ${name} 不帶值`);
        else out.flags.set(name, true);
      } else if (kind === 'v') {
        const value = eq > 0 ? { t: t.slice(eq + 1), known: true } : tokens[i + 1];
        if (eq <= 0) i += 1;
        if (!value || (eq <= 0 && value.t.startsWith('-'))) bad(`旗標 ${name} 缺值`);
        else out.flags.set(name, value);
      } else if (eq > 0) out.flags.set(name, { t: t.slice(eq + 1), known: true });
      else {
        // 可帶值的旗標：下一個字不是以 - 開頭時，commander 把它當成值
        const next = tokens[i + 1];
        if (next && !next.t.startsWith('-')) {
          out.flags.set(name, next);
          i += 1;
        } else out.flags.set(name, true);
      }
      continue;
    }
    // 短旗標，可合併
    for (let k = 1; k < t.length; k += 1) {
      const long = table.short[t[k]];
      if (!long) {
        bad(`短旗標 -${t[k]} 不在這個子指令的清單裡`);
        break;
      }
      const kind = table.long[long];
      if (kind === 'b') out.flags.set(long, true);
      else {
        const glued = t.slice(k + 1);
        if (glued) out.flags.set(long, { t: glued, known: true });
        else {
          const value = tokens[i + 1];
          i += 1;
          if (!value || value.t.startsWith('-')) bad(`旗標 -${t[k]} 缺值`);
          else out.flags.set(long, value);
        }
        break;
      }
    }
  }
  return out;
}

const COMPONENT_NAME = /^[a-z0-9][a-z0-9._-]*$/i;
const NAMESPACED = /^@[a-z0-9_-]+\/[a-z0-9._/-]+$/i;

/**
 * `add` 的目標資料夾：沒寫 -c 時是目前的資料夾。必須在專案內，而且有 package.json 與 components.json。
 * 原因：固定版本的 `add` 在資料夾裡沒有 package.json 或 components.json 時，會先建立新專案或設定檔，連 --dry-run 也一樣
 * （index.js 的 add 動作，`on(r)` 回報錯誤 1、3 時先建檔，之後才判斷 dry-run）。
 */
function addTargetProblem(cwdFlag, ctx) {
  const base = ctx.cwd;
  const root = projectRoot(base, ctx.fsx);
  if (!root) return finding('shadcn-not-in-project', '不在專案內執行（往上找不到 package.json）');
  let dir = base;
  if (cwdFlag && cwdFlag !== true) {
    if (!lit(cwdFlag) || /[~$`]/.test(cwdFlag.t)) return finding('shadcn-cwd', '`-c` 的資料夾含有算不出來的變數');
    dir = path.resolve(base, cwdFlag.t);
  }
  const rel = path.relative(root, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return finding('shadcn-cwd', '`-c` 的資料夾不在專案內');
  if (!ctx.fsx.exists(path.join(dir, 'package.json')) || !ctx.fsx.exists(path.join(dir, 'components.json'))) {
    return finding('shadcn-cwd', '目標資料夾沒有 package.json 或 components.json，`add` 會先建立新專案或設定檔（連 --dry-run 也一樣）');
  }
  return null;
}

/** 子指令之後的字是否都在表裡。回傳 problems。 */
function checkSubcommand(args, ctx) {
  if (args.length === 0) return [];
  const first = args[0];
  if (!lit(first)) return [finding('shadcn-subcommand', '子指令含有算不出來的變數')];
  const t = first.t;
  if (t.startsWith('-')) {
    if (args.every((a) => lit(a) && GLOBAL_FLAGS.has(a.t))) return [];
    return [finding('shadcn-flag', `子指令前面只准 -h、-v，不准 ${t}`)];
  }
  if (t === 'help') return [];
  // `<子指令> --help`：commander 印出說明就結束，不執行動作。只准後面全是 -h 或 --help
  if (KNOWN_SUBCOMMANDS.has(t) && args.length > 1 && args.slice(1).every((a) => lit(a) && (a.t === '-h' || a.t === '--help'))) return [];
  if (DESTRUCTIVE.has(t)) return [finding('shadcn-destructive-command', `\`${t}\` 會改寫設定或整批覆蓋元件`)];
  let name = ALIAS[t] ?? t;
  let rest = args.slice(1);
  if (name === 'preset') {
    const sub = rest[0];
    if (!sub) return [];
    if (!lit(sub) || !PRESET_SUB[sub.t]) return [finding('shadcn-subcommand', '`preset` 只准 resolve、info、decode、url、open')];
    name = PRESET_SUB[sub.t];
    rest = rest.slice(1);
  }
  const table = OPTIONS[name];
  if (!table) return [finding('shadcn-subcommand', `子指令 \`${t}\` 不在准許的清單裡`)];
  const parsed = parseOptions(rest, table);
  const problems = [...parsed.problems];
  if (name === 'add') {
    if (parsed.flags.has('--overwrite')) problems.unshift(finding('shadcn-overwrite', '`add` 帶 --overwrite（-o）會覆蓋已經調好的元件（連 --dry-run 也不准，預覽不需要它）'));
    if (parsed.flags.has('--all')) problems.unshift(finding('shadcn-add-all', '`add` 帶 --all（-a）會一次裝上全部元件'));
    if (parsed.positionals.length === 0) problems.push(finding('shadcn-add-target', '`add` 沒有寫元件名稱'));
    for (const p of parsed.positionals) {
      if (!lit(p) || !(COMPONENT_NAME.test(p.t) || NAMESPACED.test(p.t))) problems.push(finding('shadcn-add-target', `\`add\` 的目標 ${p.t} 不是元件名稱（只准 button 這類名稱與 @命名空間/名稱，不准網址、路徑與算不出來的字）`));
    }
    if (problems.length === 0) {
      const p = addTargetProblem(parsed.flags.get('--cwd'), ctx);
      if (p) problems.push(p);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 執行方式

const base = (t) => String(t).replace(/^.*\//, '');
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
/** 把後面的指令原樣執行的程式：略過它的旗標，找後面第一個認得的程式。 */
const PASS = new Set(['env', 'command', 'exec', 'sudo', 'doas', 'time', 'nohup', 'nice', 'timeout', 'setsid', 'stdbuf', 'builtin', 'caffeinate', 'corepack', 'volta', 'fnm', 'mise', 'asdf', 'direnv']);
/** 會在後面加上算不出來的參數、或在別處執行的包裝。裡面有 shadcn 就擋下。 */
const FANOUT = new Set(['xargs', 'find', 'parallel', 'watch', 'ssh', 'su', 'docker', 'script', 'unbuffer', 'flock', 'chroot', 'podman']);
const LAUNCHERS = new Set(['npx', 'pnpx', 'bunx', 'npm', 'pnpm', 'yarn', 'bun']);
/** 只印、只搜尋、只讀的程式。參數裡的 shadcn 只是文字。 */
const TEXT_PROGRAMS = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'sed', 'awk', 'head', 'tail', 'wc', 'sort', 'uniq', 'ls', 'git', 'gh', 'tee', 'test', '[', '[[', 'true', 'false', 'less', 'jq', 'cut', 'tr', 'diff', 'mkdir', 'rm', 'cp', 'mv', 'touch', 'cd', 'pushd', 'popd', 'open', 'find-text', 'stat', 'file', 'ln', 'chmod', 'basename', 'dirname', 'realpath', 'readlink', 'which', 'type', 'wait', 'sleep', 'export', 'unset', 'local', 'declare', 'readonly', 'set', 'shift', 'return', 'exit', 'read']);

const SPEC = /^(@[^/@]+\/[^@]+|[^@]+?)(?:@(.*))?$/;
/** 套件規格（shadcn@4.24.1）。回傳 { name, version }。 */
const parseSpec = (s) => {
  const m = String(s).match(SPEC);
  return m ? { name: m[1], version: m[2] ?? null } : { name: String(s), version: null };
};
const isShadcnName = (name) => name === 'shadcn';
/** 規格看起來是 shadcn 這個工具（含舊名 shadcn-ui，與 @shadcn/ 範圍、網址、github: 這類別處來源）。shadcn-vue 這類別的專案不算。 */
function shadcnSpecKind(s) {
  const { name } = parseSpec(s);
  if (isShadcnName(name)) return 'shadcn';
  if (name === 'shadcn-ui') return 'other';
  if (/shadcn/i.test(name) && /[:/]/.test(name) && !/^shadcn-(vue|svelte|solid|angular|docs)/i.test(name.replace(/^.*\//, ''))) return 'other';
  return null;
}

/** 這段字（文字）有沒有執行 shadcn 的樣子。拆解不了時的備案。 */
const SHAPES = [
  /(?:\b(?:npx|pnpx|bunx|dlx|exec)\b|\.bin\/|npm:|node_modules\/shadcn)[^\n;&|]*\bshadcn(?:-ui)?\b/i,
  /\bshadcn(?:-ui)?(?:@[^\s'"]+)?\s+(?:init|apply|add|create|build|migrate|eject|mcp|registry|diff)\b/i,
];
const hasShape = (text) => SHAPES.some((re) => re.test(String(text).replace(/['"\\]/g, '')));
/**
 * 不認得的程式（python、node、perl 等）要真的在「執行」才算：執行的呼叫（os.system、subprocess、execSync、exec @ARGV 等）
 * 後面 200 字以內出現執行 shadcn 的樣子。只是改文件、把指令寫進字串的腳本不算。
 */
const EXEC_CALL = /(?:\bos\.system\s*\(|\bsubprocess\.|\bpopen\s*\(|\bexecSync\s*\(|\bexecFileSync\s*\(|\bspawnSync?\s*\(|\bchild_process\b|\bexec(?:v|ve|vp|l|le|lp)?\s*\(|\bexec\s+@ARGV|\bsystem\s*\(|\bKernel\.|\bOpen3\.|\bshell_exec\s*\(|\bpassthru\s*\(|\bproc_open\s*\(|%x[({])[^]{0,200}?(?:npx|pnpx|bunx|dlx|\.bin\/|npm:|\bshadcn)/i;
const execShape = (text) => hasShape(text) && EXEC_CALL.test(String(text).replace(/['"\\]/g, ''));

/**
 * 專案內執行的本機版本是否可用（沒寫版本、`--no-install`、bin 路徑都走這裡）。
 * noInstall：npx 不會下載，本機沒裝時只會失敗，所以不查 node_modules 裡裝的版本。
 */
function localProblem(ctx, { noInstall = false } = {}) {
  const root = projectRoot(ctx.cwd, ctx.fsx);
  if (!root) return finding('shadcn-not-in-project', '沒有寫版本，又不在專案內執行（往上找不到 package.json），算不出執行的是哪一版');
  const pinned = pinnedVersion(root, ctx.fsx);
  if (!pinned) return finding('shadcn-pin-unreadable', `${root}/package.json 沒有精確版本的 shadcn，算不出固定的版本`);
  const locked = lockedVersion(root, ctx.fsx);
  if (locked !== pinned) return finding('shadcn-lock-mismatch', `package.json 固定 ${pinned}，鎖定檔寫 ${locked ?? '（沒有）'}，兩者不同`);
  if (!noInstall) {
    const installed = installedVersion(root, ctx.fsx);
    if (installed !== pinned) return finding('shadcn-not-installed', `node_modules 裡裝的是 ${installed ?? '（沒有）'}，不是固定的 ${pinned}；沒裝時 npx 會下載最新版（先用 npm ci 照鎖定檔安裝）`);
  }
  return null;
}

/** 寫了版本時：必須等於 package.json 固定的版本。固定的版本取自這個目錄的專案，不在專案內時取自 hook 所在的專案。 */
function specProblem(spec, ctx) {
  const { name, version } = parseSpec(spec);
  if (!isShadcnName(name)) return finding('shadcn-package', `套件 ${name} 不是專案固定的 shadcn`);
  if (version === null) return localProblem(ctx);
  // 固定的版本以這個專案（hook 所在的專案）為準；hook 的專案讀不到時，才看目前資料夾所在的專案
  const here = projectRoot(ctx.cwd, ctx.fsx);
  const pinned = (ctx.rootDir ? pinnedVersion(ctx.rootDir, ctx.fsx) : null) ?? (here ? pinnedVersion(here, ctx.fsx) : null);
  if (!pinned) return finding('shadcn-pin-unreadable', '讀不到 package.json 固定的 shadcn 版本');
  return version === pinned ? null : finding('shadcn-version', `版本 ${version} 不是專案固定的 ${pinned}`);
}

/** 找到 shadcn 工具本體之後：先查子指令與旗標，再查版本。 */
function shadcnInvocation(args, versionProblem, ctx) {
  const problems = [...checkSubcommand(args, ctx)];
  if (versionProblem) problems.push(versionProblem);
  return problems.length > 0 ? problems : [allow()];
}

const NPX_PKG_OPTS = new Set(['-p', '--package']);
const NPX_CALL_OPTS = new Set(['-c', '--call']);
const NO_INSTALL = new Set(['--no-install', '--no', '--offline']);
const RETARGET = new Set(['--prefix', '-C', '--dir', '--cwd', '-w', '--workspace', '--workspaces', '--filter', '-F']);
const VALUE_OPTS = new Set(['--registry', '--cache', '--userconfig', '--loglevel', '--node-options', '--script-shell', '--shell']);

/**
 * npx、npm exec、bunx、pnpm dlx 等的前置旗標。回傳 { pkgs, call, noInstall, retarget, unknown, rest }。
 * rest 是第一個不是旗標的字（要執行的程式）起的所有字。
 */
function parseRunnerOptions(tokens) {
  const r = { pkgs: [], call: null, noInstall: false, retarget: false, unknown: false, rest: [] };
  let i = 0;
  for (; i < tokens.length; i += 1) {
    const t = tokens[i].t;
    if (t === '--') {
      i += 1;
      break;
    }
    if (!t.startsWith('-')) break;
    const eq = t.indexOf('=');
    const name = eq > 0 ? t.slice(0, eq) : t;
    const take = () => (eq > 0 ? t.slice(eq + 1) : tokens[++i]?.t);
    if (NPX_PKG_OPTS.has(name)) r.pkgs.push(take() ?? '');
    else if (NPX_CALL_OPTS.has(name)) r.call = take() ?? '';
    else if (NO_INSTALL.has(name)) r.noInstall = true;
    else if (RETARGET.has(name)) {
      r.retarget = true;
      take();
    } else if (VALUE_OPTS.has(name)) take();
    else if (!/^(?:-y|--yes|--no-yes|-q|--quiet|--silent|--prefer-online|--prefer-offline|--ignore-scripts|--bun|--verbose|-d|--no-progress|--no-fund|--no-audit|--include-workspace-root|-i|--install)$/.test(name)) r.unknown = true;
  }
  r.rest = tokens.slice(i);
  return r;
}

// ---------------------------------------------------------------------------
// 拆解

/** 把一段 shell 文字拆成陳述，逐一判斷。回傳 finding 的陣列（空陣列代表沒有 shadcn）。 */
function analyzeScript(text, ctx, depth) {
  if (depth > MAX_DEPTH) return hasShape(text) || mentionsShadcn(text) ? [finding('shadcn-unparsed', '包裝太多層，拆解不了')] : [];
  const scanned = scanComments(text);
  const source = scanned.unbalanced ? text : scanned.text;
  let ops;
  try {
    ops = findOperations(source, classifyStatement, { cwd: ctx.cwd, readFile: (f) => ctx.fsx.read(f) });
  } catch {
    return hasShape(source) ? [finding('shadcn-unparsed', '指令切不開，拆解不了，又含有執行 shadcn 的樣子')] : [];
  }
  if (scanned.unbalanced && hasShape(source)) return [finding('shadcn-unparsed', '指令裡有沒配對的引號，拆解不了，又含有執行 shadcn 的樣子')];
  const found = [];
  for (const op of ops) found.push(...analyzeStatement(op, ctx, depth));
  return found;
}

/** 讓 findOperations 追蹤變數與 cd：只有純指定、cd、export 這類狀態陳述不當成要檢查的操作。 */
const STATE_WORDS = new Set(['cd', 'pushd', 'export', 'local', 'declare', 'readonly', 'unset', 'set', 'read', 'for', 'popd']);
function classifyStatement(text) {
  const words = shellWords(text).filter((w) => w.parts);
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rawOf(words[i])) || ['then', 'else', 'elif', 'do', '{', '!', 'if', 'while', 'until'].includes(rawOf(words[i])))) i += 1;
  if (i >= words.length) return null; // 純指定或只有區塊字
  return STATE_WORDS.has(rawOf(words[i])) ? null : 'stmt';
}

const BLOCK_WORDS = new Set(['then', 'else', 'elif', 'do', '{', '!', 'if', 'while', 'until']);

function analyzeStatement(op, ctx, depth) {
  const here = { ...ctx, cwd: op.cwd };
  const wctx = { cwd: op.cwd, readFile: (f) => ctx.fsx.read(f), written: op.written, vars: op.vars, cache: op.cache, heredoc: op.heredoc, piped: op.piped };
  const words = shellWords(op.text);
  const found = [];
  // 雙引號裡的 $( ) 與反引號：裡面的指令照樣執行
  for (const w of words) {
    for (const p of w.parts ?? []) {
      const inner = p.sub !== undefined ? p.sub : typeof p.raw === 'string' && p.raw.startsWith('`') ? p.raw.slice(1).replace(/`$/, '') : null;
      if (inner !== null && mentionsShadcn(inner)) found.push(...analyzeScript(inner, here, depth + 1));
    }
  }
  // 變數展開的結果有空白時，shell 會切成多個字（X="npx -y shadcn@4.24.1"; $X --version）
  let tokens = argsOf(words).flatMap((w) => {
    const e = expandWord(w, wctx);
    const known = e.unknownAt < 0;
    const expanded = (w.parts ?? []).some((p) => p.name !== undefined || p.sub !== undefined);
    return known && expanded && /\s/.test(e.text.trim()) ? e.text.trim().split(/\s+/).map((t) => ({ t, known: true })) : [{ t: e.text, known }];
  });
  while (tokens.length > 0 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0].t) || BLOCK_WORDS.has(tokens[0].t))) tokens = tokens.slice(1);
  if (tokens.length === 0) return found;
  found.push(...analyzeTokens(tokens, { op, words, wctx, here, depth }));
  return found;
}

const PASS_VALUE_FLAGS = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-S', '-s', '-k', '-n', '-i', '-o', '-e']);
const XARGS_VALUE_FLAGS = new Set(['-I', '-n', '-P', '-L', '-l', '-d', '-E', '-s', '-a', '-J']);
/** 包裝程式（sudo、env、timeout、xargs…）要執行的程式在第幾個字：略過旗標、旗標的值、變數指定與時間長度。找不到回傳 -1。 */
function programIndex(tokens, valueFlags) {
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i].t;
    if (t.startsWith('-')) {
      if (valueFlags.has(t)) i += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || /^\d+(?:\.\d+)?[smhd]?$/.test(t)) continue;
    return i;
  }
  return -1;
}

/** 這個字是不是 analyzeTokens 認得的程式（包裝、執行器、shadcn 本體）。 */
const SHADCN_BIN = /^(?:shadcn|(?:.*\/)?node_modules\/\.bin\/shadcn|(?:.*\/)?node_modules\/shadcn\/dist\/index\.js)$/;
function isKnownProgram(tok) {
  const b = base(tok.t);
  return LAUNCHERS.has(b) || SHELLS.has(b) || b === 'eval' || SHADCN_BIN.test(tok.t) || PASS.has(b) || FANOUT.has(b) || b === 'node';
}

function analyzeTokens(tokens, c) {
  const { op, here, depth } = c;
  const head = tokens[0];
  if (!head.known) return hasShape(op.text) || mentionsShadcn(op.text) ? [finding('shadcn-unparsed', '指令的程式名稱算不出來，又含有 shadcn')] : [];
  const prog = base(head.t);
  const rest = tokens.slice(1);

  if (PASS.has(prog)) {
    const idx = programIndex(tokens, PASS_VALUE_FLAGS);
    if (idx > 0) return analyzeTokens(tokens.slice(idx), c);
    return shapeFallback(tokens, op);
  }
  if (SHELLS.has(prog)) return shellCase(tokens, c);
  if (prog === 'eval') {
    const joined = rest.map((t) => t.t).join(' ');
    if (!mentionsShadcn(joined)) return [];
    return rest.every((t) => t.known) ? analyzeScript(joined, here, depth + 1) : [finding('shadcn-unparsed', 'eval 的內容含有算不出來的變數，又含有 shadcn')];
  }
  if (prog === 'source' || prog === '.') return fileCase(rest[0], c);
  if (FANOUT.has(prog)) {
    let idx = -1;
    if (prog === 'xargs') idx = programIndex(tokens, XARGS_VALUE_FLAGS);
    else if (prog === 'find') idx = tokens.findIndex((t) => ['-exec', '-execdir', '-ok', '-okdir'].includes(t.t)) + 1 || -1;
    if (idx <= 0) idx = tokens.findIndex((t, i) => i > 0 && t.known && isKnownProgram(t));
    if (idx > 0 && tokens[idx].known && (isKnownProgram(tokens[idx]) || /\/shadcn$/.test(tokens[idx].t)) && analyzeTokens(tokens.slice(idx), c).length > 0) return [finding('shadcn-wrapper-args', `包在 ${prog} 裡執行 shadcn，會再加上算不出來的參數或在別處執行，無法確認子指令與版本`)];
    return shapeFallback(tokens, op);
  }
  if (LAUNCHERS.has(prog)) return launcherCase(prog, rest, c);
  if (prog === 'shadcn') return binCase(head, rest, c);
  if (prog === 'node' || prog === 'tsx' || prog === 'deno') {
    const entry = rest.find((t) => !t.t.startsWith('-'));
    if (entry && /(?:^|\/)shadcn\/dist\/index\.js$/.test(entry.t)) return binCase(entry, rest.slice(rest.indexOf(entry) + 1), c);
    // 執行的檔案算不出來（node "$B"），而整個指令前面找過 shadcn 的執行檔路徑：拆解不了
    if (entry && !entry.known && c.here.whole && /shadcn\/dist\/index\.js|\.bin\/shadcn/.test(c.here.whole)) return [finding('shadcn-unparsed', `執行的檔案 ${entry.t} 算不出來，而指令前面找過 shadcn 的執行檔`)];
    return shapeFallback(tokens, op);
  }
  if (TEXT_PROGRAMS.has(prog)) return [];
  return shapeFallback(tokens, op);
}

/** 不認得的程式：只在文字有執行 shadcn 的樣子時擋下（python -c "os.system('npx shadcn init')" 這類）。 */
function shapeFallback(tokens, op) {
  const raw = `${op.text}\n${op.heredoc ?? ''}`;
  return execShape(raw) ? [finding('shadcn-unparsed', `${base(tokens[0].t)} 的內容含有執行 shadcn 的樣子，拆解不了`)] : [];
}

/** 直接執行 shadcn 的執行檔（node_modules/.bin/shadcn、node_modules/shadcn/dist/index.js、PATH 上的 shadcn）。 */
function binCase(head, args, c) {
  const { here } = c;
  if (!head.known) return [finding('shadcn-unparsed', '執行檔路徑含有算不出來的變數')];
  const p = head.t;
  if (here.binVersion) return shadcnInvocation(args, here.binVersion.local ? localProblem(here) : here.binVersion.problem, here);
  if (!p.includes('/')) return shadcnInvocation(args, finding('shadcn-bare-bin', 'PATH 上的 shadcn 可能是全域安裝，版本算不出來（用 npx --no-install shadcn）'), here);
  if (/[~$`]/.test(p)) return shadcnInvocation(args, finding('shadcn-bare-bin', '執行檔路徑含有算不出來的符號'), here);
  const root = projectRoot(here.cwd, here.fsx);
  const abs = path.resolve(here.cwd, p);
  const inside = root && (abs === path.join(root, 'node_modules', '.bin', 'shadcn') || abs === path.join(root, 'node_modules', 'shadcn', 'dist', 'index.js'));
  if (!inside) return shadcnInvocation(args, finding('shadcn-bare-bin', `執行檔 ${p} 不是這個專案的 node_modules 裡的 shadcn，版本算不出來`), here);
  return shadcnInvocation(args, localProblem(here), here);
}

/** 找到「要執行的程式」之後（npx 的 rest）。回傳 findings。 */
function runCommand(opts, c, { alwaysFetch = false } = {}) {
  const { here, op } = c;
  const specs = opts.pkgs.filter((s) => shadcnSpecKind(s));
  const specProblems = specs.map((s) => specProblem(s, here)).filter(Boolean);
  const first = opts.rest[0];
  // -c / --call：裡面是一段 shell，本機的 bin 在 PATH 上；指定了 -p 時，裡面的 shadcn 用那一版
  if (opts.call !== null) {
    if (!mentionsShadcn(opts.call) && specs.length === 0) return [];
    let binVersion = { local: true };
    if (specs.length > 0) binVersion = { problem: specProblems[0] ?? null };
    else if (opts.retarget || alwaysFetch) binVersion = { problem: finding('shadcn-not-in-project', '算不出執行的是哪一版') };
    return analyzeScript(opts.call, { ...here, binVersion }, c.depth + 1);
  }
  if (!first) return specs.length > 0 ? [finding('shadcn-unparsed', '指定了 shadcn 套件卻沒有要執行的程式')] : [];
  if (!first.known) return mentionsShadcn(op.text) ? [finding('shadcn-unparsed', '要執行的套件或程式含有算不出來的變數，又含有 shadcn')] : [];
  const kind = shadcnSpecKind(first.t);
  if (kind === 'other') return [finding('shadcn-package', `套件 ${parseSpec(first.t).name} 不是專案固定的 shadcn`)];
  if (kind === 'shadcn') {
    const { version } = parseSpec(first.t);
    let problem;
    if (opts.retarget) problem = finding('shadcn-not-in-project', '用 --prefix、--workspace 這類旗標改了專案資料夾，算不出執行的是哪一版');
    else if (specs.length > 0 && version === null) problem = specProblems[0] ?? null; // -p 指定的套件版本優先（npx -p shadcn@x shadcn …）
    else if (version === null) problem = alwaysFetch ? finding('shadcn-version', '沒有寫版本，`dlx` 會執行網路上最新版') : localProblem(here, { noInstall: opts.noInstall });
    else problem = specProblem(first.t, here);
    return shadcnInvocation(opts.rest.slice(1), problem, here);
  }
  // 要執行的是別的程式，但 -p 指定了 shadcn 套件（npx -p shadcn@x sh -c '…'）：裡面的 shadcn 用那一版
  if (specs.length > 0) return analyzeTokens(opts.rest, { ...c, here: { ...here, binVersion: { problem: specProblems[0] ?? null } } });
  // 別的程式。前置旗標認不得，而且後面又出現 shadcn 的規格時，當作拆解不了
  if (opts.unknown && opts.rest.some((t) => t.known && shadcnSpecKind(t.t) && !t.t.includes('/'))) return [finding('shadcn-unparsed', '前置旗標認不得，無法確認執行的是不是 shadcn')];
  return isKnownProgram(first) ? analyzeTokens(opts.rest, c) : [];
}

function launcherCase(prog, rest, c) {
  if (prog === 'npx') return runCommand(parseRunnerOptions(rest), c);
  if (prog === 'bunx') return runCommand(parseRunnerOptions(rest), c);
  if (prog === 'pnpx') return runCommand(parseRunnerOptions(rest), c, { alwaysFetch: true });
  // 子指令在前面旗標之後。npm、pnpm、yarn、bun 的全域旗標（-C、--dir、--filter）先略過
  const pre = parseRunnerOptions(rest);
  const sub = pre.rest[0];
  if (!sub) return [];
  if (!sub.known) return mentionsShadcn(c.op.text) ? [finding('shadcn-unparsed', '子指令含有算不出來的變數，又含有 shadcn')] : [];
  const s = sub.t;
  const after = pre.rest.slice(1);
  const merged = () => {
    const o = parseRunnerOptions(after);
    return { ...o, pkgs: [...pre.pkgs, ...o.pkgs], retarget: pre.retarget || o.retarget };
  };
  if ((prog === 'npm' && (s === 'exec' || s === 'x')) || (prog === 'bun' && s === 'x')) return runCommand(merged(), c);
  if ((prog === 'pnpm' || prog === 'yarn') && s === 'dlx') return runCommand(merged(), c, { alwaysFetch: true });
  if ((prog === 'pnpm' || prog === 'yarn') && s === 'exec') return runCommand(merged(), c);
  // `pnpm shadcn …`、`yarn shadcn …`、`bun shadcn …`：本機的 bin
  if ((prog === 'pnpm' || prog === 'yarn' || prog === 'bun') && s === 'shadcn') return runCommand({ ...pre, rest: [sub, ...after], call: null }, c);
  // 其他子指令（npm run、npm test、pnpm install…）不執行 shadcn。文字裡的 shadcn 只是參數
  return [];
}

function shellCase(tokens, c) {
  const { op, words, wctx, here, depth } = c;
  let i = 1;
  let script = null;
  let file = null;
  for (; i < tokens.length; i += 1) {
    const t = tokens[i].t;
    if (t === '--') {
      file = tokens[i + 1] ?? null;
      break;
    }
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t)) {
      script = tokens[i + 1] ?? null;
      break;
    }
    if (t === '-o' || t === '-O' || t === '+o' || t === '+O') {
      i += 1;
      continue;
    }
    if (t.startsWith('-') || t.startsWith('+')) continue;
    file = tokens[i];
    break;
  }
  if (script) {
    if (!mentionsShadcn(script.t)) return [];
    return script.known ? analyzeScript(script.t, here, depth + 1) : [finding('shadcn-unparsed', 'sh -c 的內容含有算不出來的變數，又含有 shadcn')];
  }
  if (file) return fileCase(file, c);
  // 沒有 -c 也沒有檔案：從標準輸入讀（heredoc、here-string、管線）
  const input = stdinOf(words, wctx);
  const raw = `${op.heredoc ?? ''}\n${op.piped?.text ?? ''}\n${op.piped?.heredoc ?? ''}`;
  if (input && input.unknownAt < 0) return mentionsShadcn(input.text) ? analyzeScript(input.text, here, depth + 1) : [];
  return mentionsShadcn(raw) || hasShape(raw) ? [finding('shadcn-unparsed', '送進 shell 的內容算不出來，又含有 shadcn')] : [];
}

/** `bash 檔案`、`source 檔案`：檔案讀得到而且提到 shadcn 時，當成一段 shell 往下看。 */
function fileCase(file, c) {
  if (!file) return [];
  const { here, wctx, depth } = c;
  if (!file.known || /[~$`]/.test(file.t)) return [];
  const abs = path.resolve(here.cwd, file.t);
  const written = wctx.written?.get(abs);
  const text = typeof written === 'string' ? written : here.fsx.read(abs);
  if (typeof text !== 'string' || !mentionsShadcn(text)) return [];
  return analyzeScript(text, here, depth + 1);
}

// ---------------------------------------------------------------------------
// 對外

/**
 * 檢查一個 Bash 指令。回傳：
 *   { kind: 'none' }                       不是在執行 shadcn（或只是文字提到）
 *   { kind: 'allow' }                      在執行 shadcn，符合清單
 *   { kind: 'block', reason, message }     不符合清單
 * opts：{ cwd, rootDir（hook 所在的專案，不在專案內執行時取固定版本用）, fsx（{ read, exists }） }。
 */
export function checkShadcn(command, { cwd = process.cwd(), rootDir = null, fsx = realFs } = {}) {
  if (typeof command !== 'string' || !mentionsShadcn(command)) return { kind: 'none' };
  const found = analyzeScript(command, { cwd, rootDir, fsx, whole: command }, 0);
  if (found.length === 0) return { kind: 'none' };
  const blocks = found.filter((f) => f.verdict === 'block');
  return blocks.length > 0 ? blockResult(blocks) : { kind: 'allow' };
}

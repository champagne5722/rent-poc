// shadcn 指令的擋法（#1365，S2-11）。
// 為什麼：`init`、`apply`、`add --overwrite`、`add --all` 會整批蓋掉後台元件與設定，`shadcn@latest` 會執行網路上最新的程式（ADR-0119）。
// 做法：正面表列。只要認得出是在執行 shadcn，就只接受下面這張清單，其他一律擋下（旗標、版本或變數算不出來也擋下）：
//   一、執行方式只有三種：`npx --no-install shadcn …`、`npx [-y] shadcn@<固定版本> …`、`npx shadcn …`（沒寫版本時，
//       package.json、package-lock.json、node_modules 裡裝的版本三者相同才接受）。固定版本讀自 package.json，不寫死在程式。
//       pnpm、yarn、bun、bunx、pnpx、npm exec、npx -p／-c、直接執行 .bin/shadcn 或 node …/index.js 都擋下，訊息給 `npx --no-install shadcn …`。
//   二、子指令：`add <元件>`（不帶 --overwrite、-o、--all、-a；項目不是 index、style、font-*、theme-*、.json；標準輸入不是管線或檔案）、
//       `info`、`docs`、`search`（別名 list）、`view`、`preset resolve|info|decode|url|open`、`help`、`<子指令> --help`。
//   三、例外：`npx [-y] shadcn@<固定版本> init|apply … -c <完整路徑>`，路徑在 repo 與所有工作樹之外（見 outsideProblem）。
// 只是文字提到時不處理：echo、grep、rg、git commit 訊息、gh 留言本文、寫檔的 heredoc。
// 不連網路，不依賴 Claude Code。檔案存取可注入（fsx），測試不碰真實檔案。
import fs from 'node:fs';
import path from 'node:path';
import { findOperations } from './command-ops.mjs';
import { scanComments } from './merge-form.mjs';
import { argsOf, expandWord, rawOf, shellWords, stdinOf } from './shell-text.mjs';

export const CHECK_ID = 'S2-11';
const MAX_DEPTH = 5;

/** 只有指令文字含這個字，才往下拆解。去掉引號與反斜線之後比對，`sha""dcn` 這類拆字也算。 */
export const mentionsShadcn = (command) => /shadcn/i.test(String(command ?? '').replace(/['"\\]/g, ''));

// ---------------------------------------------------------------------------
// 檔案存取

const attempt = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};
const realFs = {
  read: (f) => attempt(() => fs.readFileSync(f, 'utf8')),
  exists: (f) => attempt(() => (fs.accessSync(f), true)) ?? false,
  realpath: (f) => attempt(() => fs.realpathSync.native(f)), // native：不分大小寫的檔案系統也取回真實的大小寫
  readdir: (d) => attempt(() => fs.readdirSync(d)),
};

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** 往上找 npm 認得的專案資料夾（有 package.json 或 node_modules 的最近一層）。 */
function projectRoot(cwd, fsx) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (fsx.exists(path.join(dir, 'package.json')) || fsx.exists(path.join(dir, 'node_modules'))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/** package.json 固定的 shadcn 版本（必須是精確版本）。讀不到回傳 null。 */
function pinnedVersion(root, fsx) {
  const pkg = attempt(() => JSON.parse(fsx.read(path.join(root, 'package.json'))));
  const v = pkg?.dependencies?.shadcn ?? pkg?.devDependencies?.shadcn;
  return typeof v === 'string' && EXACT_VERSION.test(v) ? v : null;
}
/** 鎖定檔只讀 shadcn 那一段，不 JSON.parse 整份（約 500 KB）。 */
const lockedVersion = (root, fsx) => fsx.read(path.join(root, 'package-lock.json'))?.match(/"node_modules\/shadcn":\s*\{\s*"version":\s*"([^"]+)"/)?.[1] ?? null;
const installedVersion = (root, fsx) => attempt(() => JSON.parse(fsx.read(path.join(root, 'node_modules', 'shadcn', 'package.json'))))?.version ?? null;

// ---------------------------------------------------------------------------
// 結果

const COPY = [
  '  npx --no-install shadcn info --json',
  '  npx --no-install shadcn docs <元件>',
  '  npx --no-install shadcn add <元件> --dry-run',
  '  npx --no-install shadcn add <元件> -c src/components/reui/official',
  '  repo 外的空白專案看官方原樣：npx -y shadcn@<固定版本> init -c <完整路徑>（資料夾已存在、有 package.json、不在 repo 與工作樹裡）',
].join('\n');

const finding = (reason, why) => ({ verdict: 'block', reason, why });
const ALLOW = { verdict: 'allow' };

function blockResult(found) {
  const whys = [...new Set(found.map((f) => f.why))];
  return {
    kind: 'block',
    reason: found[0].reason,
    message: [
      `shadcn 指令被擋下（${CHECK_ID}，#1365）：${whys.join('；')}`,
      '規則：執行方式只准 `npx --no-install shadcn …` 或 `npx [-y] shadcn@<固定版本> …`；子指令只准 `add <元件>`（不帶 --overwrite、-o、--all、-a）、`info`、`docs`、`search`（`list`）、`view`、`preset resolve|info|decode|url|open`、`help`、`<子指令> --help`；`init`、`apply`、`add --overwrite`、`add --all` 會整批蓋掉後台元件與設定，只有 repo 外的空白專案例外。',
      '可以直接照抄：',
      COPY,
      '使用者在提示寫 `[skip-flow]` 時，得放行這一次指令。',
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// 子指令與旗標表（取自固定版本 4.24.1 的原始碼：node_modules/shadcn/dist/index.js 的 Command 定義）
// 旗標型別：b 布林、v 帶值、o 可帶值（`--diff [path]`）。short 是短旗標對應的長旗標。

const opts = (long, short) => ({ long, short });
const INIT_LONG = { '--yes': 'b', '--defaults': 'b', '--force': 'b', '--cwd': 'v', '--silent': 'b', '--css-variables': 'b', '--no-css-variables': 'b', '--rtl': 'b', '--no-rtl': 'b', '--pointer': 'b', '--no-pointer': 'b', '--reinstall': 'b', '--no-reinstall': 'b', '--no-monorepo': 'b', '--preset': 'o', '--template': 'v', '--base': 'v' };
const OPTIONS = {
  add: opts({ '--yes': 'b', '--silent': 'b', '--dry-run': 'b', '--diff': 'o', '--view': 'o', '--cwd': 'v', '--path': 'v', '--overwrite': 'b', '--all': 'b' }, { y: '--yes', s: '--silent', c: '--cwd', p: '--path', o: '--overwrite', a: '--all' }),
  info: opts({ '--json': 'b', '--cwd': 'v' }, { c: '--cwd' }),
  docs: opts({ '--json': 'b', '--cwd': 'v', '--base': 'v' }, { c: '--cwd', b: '--base' }),
  search: opts({ '--json': 'b', '--cwd': 'v', '--query': 'v', '--type': 'v', '--limit': 'v', '--offset': 'v' }, { c: '--cwd', q: '--query', t: '--type', l: '--limit', o: '--offset' }),
  view: opts({ '--cwd': 'v' }, { c: '--cwd' }),
  'preset-resolve': opts({ '--json': 'b', '--cwd': 'v' }, { c: '--cwd' }),
  'preset-decode': opts({ '--json': 'b' }, {}),
  'preset-url': opts({}, {}),
  'preset-open': opts({}, {}),
  // init 與 apply 只在 repo 外的例外用。沒有 --name、--monorepo（會建新專案）
  init: opts(INIT_LONG, { y: '--yes', d: '--defaults', f: '--force', c: '--cwd', s: '--silent', p: '--preset', t: '--template', b: '--base' }),
  apply: opts({ '--yes': 'b', '--cwd': 'v', '--silent': 'b', '--preset': 'v', '--only': 'o' }, { y: '--yes', c: '--cwd', s: '--silent' }),
};
const ALIAS = { list: 'search', create: 'init' };
const PRESET_SUB = { resolve: 'preset-resolve', info: 'preset-resolve', decode: 'preset-decode', url: 'preset-url', open: 'preset-open' };
const KNOWN_SUBCOMMANDS = new Set(['init', 'create', 'add', 'apply', 'build', 'diff', 'docs', 'eject', 'info', 'mcp', 'migrate', 'preset', 'registry', 'search', 'list', 'view']);
const GLOBAL_FLAGS = new Set(['-h', '--help', '-v', '--version']);

/**
 * 依旗標表拆解子指令之後的字。回傳 { positionals, flags: Map(長旗標 -> 值或 true), counts, problems }。
 * 短旗標可合併（`-yo`）：布林旗標逐字認，帶值的旗標吃掉後面的字（`-cfoo`），其餘字元算不出來。`--` 之後都是位置參數。
 */
function parseOptions(tokens, table) {
  const out = { positionals: [], flags: new Map(), counts: new Map(), problems: [] };
  const bad = (why) => out.problems.push(finding('shadcn-flag', why));
  const set = (name, value) => {
    out.flags.set(name, value);
    out.counts.set(name, (out.counts.get(name) ?? 0) + 1);
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const { t, known } = tokens[i];
    if (t === '--') {
      out.positionals.push(...tokens.slice(i + 1));
      break;
    }
    if (!t.startsWith('-') || t === '-') {
      out.positionals.push(tokens[i]);
      continue;
    }
    if (!known) {
      bad(`旗標 ${t} 含有算不出來的變數`);
      continue;
    }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = eq > 0 ? t.slice(0, eq) : t;
      const kind = table.long[name];
      const next = tokens[i + 1];
      if (!kind) bad(`旗標 ${name} 不在這個子指令的清單裡`);
      else if (kind === 'b' && eq > 0) bad(`旗標 ${name} 不帶值`);
      else if (kind === 'b') set(name, true);
      else if (eq > 0) set(name, { t: t.slice(eq + 1), known: true });
      else if (kind === 'v' && (!next || next.t.startsWith('-'))) bad(`旗標 ${name} 缺值`);
      else if (next && !next.t.startsWith('-')) {
        set(name, next);
        i += 1;
      } else set(name, true);
      continue;
    }
    for (let k = 1; k < t.length; k += 1) {
      const long = table.short[t[k]];
      if (!long) {
        bad(`短旗標 -${t[k]} 不在這個子指令的清單裡`);
        break;
      }
      if (table.long[long] === 'b') {
        set(long, true);
        continue;
      }
      const glued = t.slice(k + 1);
      const next = tokens[i + 1];
      if (glued) set(long, { t: glued, known: true });
      else if (table.long[long] === 'o' && (!next || next.t.startsWith('-'))) set(long, true); // 可帶值的旗標：後面是旗標時不當成值
      else if (!next || (next.t.startsWith('-') && table.long[long] === 'v')) bad(`旗標 -${t[k]} 缺值`);
      else {
        set(long, next);
        i += 1;
      }
      break;
    }
  }
  return out;
}

const COMPONENT_NAME = /^[a-z0-9][a-z0-9._-]*$/i;
const NAMESPACED = /^@[a-z0-9_-]+\/[a-z0-9._/-]+$/i;
/** 會改寫 CSS 變數與全站 layout 的項目（registry:base、style、theme、font；index 是樣式的底，font-* 是字型，原始碼見 README）。 */
const GLOBAL_ITEM = /^(?:@shadcn\/)?(?:index|style|font-.*|theme-.*)$/;

/** `add` 的目標資料夾：必須在專案內，而且有 package.json 與 components.json（缺時 add 會先建新專案或設定檔，連 --dry-run 也一樣）。 */
function addTargetProblem(cwdFlag, ctx) {
  const root = projectRoot(ctx.cwd, ctx.fsx);
  if (!root) return finding('shadcn-not-in-project', '不在專案內執行（往上找不到 package.json）');
  let dir = ctx.cwd;
  if (cwdFlag && cwdFlag !== true) {
    if (!cwdFlag.known || /[~$`]/.test(cwdFlag.t)) return finding('shadcn-cwd', '`-c` 的資料夾含有算不出來的變數');
    dir = path.resolve(ctx.cwd, cwdFlag.t);
  }
  const rel = path.relative(root, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return finding('shadcn-cwd', '`-c` 的資料夾不在專案內');
  if (!ctx.fsx.exists(path.join(dir, 'package.json')) || !ctx.fsx.exists(path.join(dir, 'components.json'))) return finding('shadcn-cwd', '目標資料夾沒有 package.json 或 components.json，`add` 會先建立新專案或設定檔（連 --dry-run 也一樣）');
  return null;
}

/** repo 與所有工作樹的根（取真實路徑）。工作樹清單讀共用 .git 的 worktrees 底下各資料夾的 gitdir，不呼叫 git；任何一項讀不到回傳 null。 */
function repoRoots(rootDir, fsx) {
  if (!rootDir) return null;
  const dotGit = path.join(rootDir, '.git');
  const text = fsx.read(dotGit);
  // 工作樹的 .git 是檔案：gitdir: <共用 .git>/worktrees/<名稱>
  const common = typeof text === 'string' ? (text.startsWith('gitdir:') && path.isAbsolute(text.slice(7).trim()) ? path.dirname(path.dirname(text.slice(7).trim())) : null) : fsx.exists(dotGit) ? dotGit : null;
  const names = common ? fsx.readdir(path.join(common, 'worktrees')) : null;
  if (!names) return null;
  const roots = [rootDir, path.dirname(common)];
  for (const name of names) {
    const gitdir = fsx.read(path.join(common, 'worktrees', name, 'gitdir'));
    if (typeof gitdir !== 'string' || !path.isAbsolute(gitdir.trim())) return null;
    roots.push(path.dirname(gitdir.trim()));
  }
  return roots.map((r) => fsx.realpath(r) ?? r);
}

/**
 * repo 外的例外：`init`、`apply` 的 -c 路徑必須是字面的完整路徑（不含 ~ $ 反引號 萬用字元 . .. 段），資料夾已存在而且有 package.json，
 * 取真實路徑後不在 repo 與任何工作樹裡面，也不是它們的上層。不符回傳說明，符合回傳 null。執行方式與標準輸入由呼叫端查。
 */
function outsideProblem(parsed, ctx) {
  const cwd = parsed.flags.get('--cwd');
  if (parsed.counts.get('--cwd') !== 1 || !cwd?.known || cwd.expanded) return '沒有寫一個 `-c <完整路徑>`';
  if (!/^\/[^\s~$`*?[\]{}\\;&|<>()]*$/.test(cwd.t) || cwd.t.split('/').some((seg) => seg === '.' || seg === '..')) return '`-c` 的路徑不是字面的完整路徑（不准 ~、變數、萬用字元、. 與 ..）';
  const real = ctx.fsx.realpath(cwd.t);
  if (!real || !ctx.fsx.exists(path.join(real, 'package.json'))) return '`-c` 的資料夾不存在或沒有 package.json';
  const roots = repoRoots(ctx.rootDir, ctx.fsx);
  if (!roots) return '讀不到工作樹清單，無法確認資料夾不在 repo 與工作樹裡';
  const within = (a, b) => a === b || a.startsWith(b === '/' ? '/' : `${b}/`);
  if (roots.some((r) => within(real, r) || within(r, real))) return '`-c` 的資料夾在 repo 或工作樹裡面，或是它們的上層';
  return null;
}

/** 子指令之後的字是否都在表裡。exact：執行方式是 `npx [-y] shadcn@<固定版本>`（init、apply 的例外只認這種）。fed：標準輸入來自管線或檔案。 */
function checkSubcommand(args, ctx, { exact, fed }) {
  if (args.length === 0) return [];
  const first = args[0];
  if (!first.known) return [finding('shadcn-subcommand', '子指令含有算不出來的變數')];
  const t = first.t;
  if (t.startsWith('-')) return args.every((a) => a.known && GLOBAL_FLAGS.has(a.t)) ? [] : [finding('shadcn-flag', `子指令前面只准 -h、-v，不准 ${t}`)];
  if (t === 'help') return [];
  // `<子指令> --help`：commander 印出說明就結束，不執行動作
  if (KNOWN_SUBCOMMANDS.has(t) && args.length > 1 && args.slice(1).every((a) => a.known && (a.t === '-h' || a.t === '--help'))) return [];
  let name = ALIAS[t] ?? t;
  let rest = args.slice(1);
  if (name === 'preset') {
    if (!rest[0]) return [];
    if (!rest[0].known || !PRESET_SUB[rest[0].t]) return [finding('shadcn-subcommand', '`preset` 只准 resolve、info、decode、url、open')];
    name = PRESET_SUB[rest[0].t];
    rest = rest.slice(1);
  }
  const table = OPTIONS[name];
  if (!table || !KNOWN_SUBCOMMANDS.has(t)) return [finding('shadcn-subcommand', `子指令 \`${t}\` 不在准許的清單裡`)];
  const parsed = parseOptions(rest, table);
  const problems = [...parsed.problems];
  if (name === 'init' || name === 'apply') {
    const why = `\`${t}\` 會改寫設定或整批覆蓋元件`;
    const positionalsOk = parsed.positionals.every((p) => p.known && /^[\w-]+$/.test(p.t));
    const outside = !exact ? '執行方式不是 `npx [-y] shadcn@<固定版本>`' : !positionalsOk || problems.length > 0 ? '旗標或參數不在清單裡' : outsideProblem(parsed, ctx);
    if (outside) return [finding('shadcn-destructive-command', `${why}（repo 外的例外不成立：${outside}）`)];
    return fed ? [finding('shadcn-stdin', '標準輸入來自管線、檔案或 heredoc，回答 y 等於覆蓋')] : [];
  }
  if (name === 'add') {
    if (parsed.flags.has('--overwrite')) problems.unshift(finding('shadcn-overwrite', '`add` 帶 --overwrite（-o）會覆蓋已經調好的元件（連 --dry-run 也不准，預覽不需要它）'));
    if (parsed.flags.has('--all')) problems.unshift(finding('shadcn-add-all', '`add` 帶 --all（-a）會一次裝上全部元件'));
    if (fed) problems.push(finding('shadcn-stdin', '`add` 的標準輸入來自管線、檔案或 heredoc，回答 y 等於覆蓋已有的檔'));
    if (parsed.positionals.length === 0) problems.push(finding('shadcn-add-target', '`add` 沒有寫元件名稱'));
    for (const p of parsed.positionals) {
      const ok = p.known && (COMPONENT_NAME.test(p.t) || NAMESPACED.test(p.t)) && !/\.json$/i.test(p.t) && !GLOBAL_ITEM.test(p.t);
      if (!ok) problems.push(finding('shadcn-add-target', `\`add\` 的項目 ${p.t} 不准：只准 button 這類名稱與 @命名空間/名稱，不准網址、路徑、.json，也不准 index、style、font-*、theme-*（會改寫 CSS 變數與全站 layout）`));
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
/** 把後面的指令原樣執行的程式：略過它的旗標，找後面第一個程式。 */
const PASS = new Set(['env', 'command', 'exec', 'sudo', 'doas', 'time', 'nohup', 'nice', 'timeout', 'setsid', 'stdbuf', 'builtin', 'caffeinate', 'corepack']);
/** 會在後面加上算不出來的參數、或在別處執行的包裝。裡面有 shadcn 就擋下。 */
const FANOUT = new Set(['xargs', 'find', 'parallel', 'watch', 'ssh', 'su', 'docker', 'podman', 'script', 'flock', 'chroot']);
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'bunx', 'pnpx']);
const TEXT_PROGRAMS = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'sed', 'awk', 'head', 'tail', 'wc', 'sort', 'uniq', 'ls', 'git', 'gh', 'tee', 'test', '[', '[[', 'true', 'false', 'less', 'jq', 'cut', 'tr', 'diff', 'mkdir', 'rm', 'cp', 'mv', 'touch', 'cd', 'pushd', 'popd', 'open', 'stat', 'file', 'ln', 'chmod', 'basename', 'dirname', 'realpath', 'readlink', 'which', 'type', 'wait', 'sleep', 'export', 'unset', 'local', 'declare', 'readonly', 'set', 'shift', 'return', 'exit', 'read', 'yes']);
const BLOCK_WORDS = new Set(['then', 'else', 'elif', 'do', '{', '!', 'if', 'while', 'until']);
const STATE_WORDS = new Set(['cd', 'pushd', 'export', 'local', 'declare', 'readonly', 'unset', 'set', 'read', 'for', 'popd']);
const XARGS_VALUE_FLAGS = new Set(['-I', '-n', '-P', '-L', '-l', '-d', '-E', '-s', '-a', '-J', '--arg-file', '--max-args', '--max-procs', '--max-lines', '--max-chars', '--delimiter', '--eof', '--process-slot-var']);
/** 包裝（script、flock、docker、ssh 等）後面逐字找的執行程式：npx、npm 類、sh 類、node、eval、shadcn 本體。 */
const isExecProgram = (t) => ['npx', 'node', 'tsx', 'deno', 'eval'].includes(base(t)) || RUNNERS.has(base(t)) || SHELLS.has(base(t)) || (isShadcnToken(t) && t.includes('/')) || /^\.{0,2}\/(?:.*\/)?shadcn$/.test(t);
const PASS_VALUE_FLAGS = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-S', '-s', '-k', '-n', '-i', '-o', '-e']);

const SPEC = /^(@[^/@]+\/[^@]+|[^@]+?)(?:@(.*))?$/;
const parseSpec = (s) => {
  const m = String(s).match(SPEC);
  return { name: m ? m[1] : String(s), version: m?.[2] ?? null };
};
/** 套件規格是不是 shadcn 這個工具：'shadcn'（本體）、'other'（舊名 shadcn-ui、@shadcn/ 範圍、github:shadcn-ui/ui、含 shadcn 的網址）。shadcn-vue 這類別的專案與一般路徑不算。 */
function shadcnSpecKind(s) {
  const { name, version } = parseSpec(s);
  if (version !== null && !/^[\w.^~-]+$/.test(version)) return null; // shadcn@latest|x 這種不是版本
  if (name === 'shadcn') return 'shadcn';
  return /^(?:shadcn-ui$|(?:github:)?shadcn-ui\/|@shadcn\/)|^(?:https?:|git\+[a-z]+:|npm:).*shadcn/i.test(name) ? 'other' : null;
}
/** 這個字本身就是在叫 shadcn：套件規格或執行檔路徑。 */
const isShadcnToken = (t) => shadcnSpecKind(t) !== null || /(?:^|\/)node_modules\/\.bin\/shadcn$|(?:^|\/)shadcn\/dist\/index\.js$/.test(t);

const SHAPES = [
  /(?:\b(?:npx|pnpx|bunx|dlx|exec)\b|\.bin\/|npm:|node_modules\/shadcn)[^\n;&|]*\bshadcn(?:-ui)?\b/i,
  /\bshadcn(?:-ui)?(?:@[^\s'"]+)?\s+(?:init|apply|add|create|build|migrate|eject|mcp|registry|diff)\b/i,
];
const hasShape = (text) => SHAPES.some((re) => re.test(String(text).replace(/['"\\]/g, '')));
/**
 * 不認得的程式（python、node、perl 等）要真的在「執行」才算：執行的呼叫（os.system(、subprocess.run(、execSync(、exec @ARGV 等）
 * 的第一個參數是字串或清單（引號可以是單引號、雙引號、反引號或三引號，前面可有反斜線與 f、r 前綴；引號後面可有空白或換行，接著是指令的開頭：字母、數字、. / $ ~ ( { [ -），而且 200 字內出現執行 shadcn 的樣子。只是改文件、把指令寫進字串的腳本不算，連正規式的原始碼本身也不算。例外：字串裡寫出完整的執行呼叫（例如 os.system("npx shadcn…")）時會擋，不論腳本是在改文件還是在執行；出路是改用編輯工具。
 */
// 反引號寫成跳脫字元：下面的正規式放在 String.raw 的樣板字串裡，直接寫反引號會結束樣板字串
const BACKTICK = '\u0060';
const TARGET = String.raw`[^]{0,200}?(?:npx|pnpx|bunx|dlx|\.bin\/|npm:|\bshadcn)`;
const EXEC_CALL = new RegExp(
  String.raw`(?:\bos\.(?:system|popen)\s*\(|\bsubprocess\.\w+\s*\(|\b(?:popen|execSync|execFileSync|spawn(?:Sync)?|exec(?:v|ve|vp|l|le|lp)?|system|shell_exec|passthru|proc_open)\s*\(|\b(?:Open3|Kernel)\.\w+\s*\()\s*(?:[\[(]\s*)?[fFrRbBuU]{0,2}(?:\\*['"${BACKTICK}]){1,3}(?=\s*[\w./$~({\[-])${TARGET}` +
    `|\\bexec\\s+@ARGV['"]${TARGET}|%x[({]${TARGET}`,
  'i',
);
const shapeFallback = (tokens, op) => {
  const raw = `${op.text}\n${op.heredoc ?? ''}`;
  return hasShape(raw) && EXEC_CALL.test(raw) ? [finding('shadcn-unparsed', `${base(tokens[0].t)} 的內容含有執行 shadcn 的樣子，拆解不了`)] : [];
};

/** 沒寫版本時：必須在專案內，而且 package.json、鎖定檔、node_modules 三處版本相同（npx 沒裝時會下載最新版；--no-install 不會，所以不查 node_modules）。 */
function localProblem(ctx, { noInstall }) {
  const root = projectRoot(ctx.cwd, ctx.fsx);
  if (!root) return finding('shadcn-not-in-project', '沒有寫版本，又不在專案內執行（往上找不到 package.json），算不出執行的是哪一版');
  const pinned = pinnedVersion(root, ctx.fsx);
  if (!pinned) return finding('shadcn-pin-unreadable', `${root}/package.json 沒有精確版本的 shadcn，算不出固定的版本`);
  const locked = lockedVersion(root, ctx.fsx);
  if (locked !== pinned) return finding('shadcn-lock-mismatch', `package.json 固定 ${pinned}，鎖定檔寫 ${locked ?? '（沒有）'}，兩者不同`);
  const installed = noInstall ? pinned : installedVersion(root, ctx.fsx);
  return installed === pinned ? null : finding('shadcn-not-installed', `node_modules 裡裝的是 ${installed ?? '（沒有）'}，不是固定的 ${pinned}；沒裝時 npx 會下載最新版（先用 npm ci 照鎖定檔安裝）`);
}

/** 固定版本以 hook 所在的專案為準，讀不到時才用目前資料夾所在的專案。 */
function pinnedFor(ctx) {
  const here = projectRoot(ctx.cwd, ctx.fsx);
  return (ctx.rootDir ? pinnedVersion(ctx.rootDir, ctx.fsx) : null) ?? (here ? pinnedVersion(here, ctx.fsx) : null);
}

const runner = (why) => [finding('shadcn-runner', `${why}；執行方式只准 \`npx --no-install shadcn …\` 或 \`npx [-y] shadcn@<固定版本> …\``)];

/** `npx` 之後的字。只認 --no-install、-y、--yes 三個旗標。 */
function npxCase(rest, c) {
  const { here, op } = c;
  let i = 0;
  let noInstall = false;
  for (; i < rest.length && rest[i].t.startsWith('-'); i += 1) {
    if (rest[i].t === '--no-install') noInstall = true;
    else if (rest[i].t !== '-y' && rest[i].t !== '--yes') return mentionsShadcn(op.text) ? runner(`npx 的旗標 ${rest[i].t} 不在清單裡（只認 --no-install、-y、--yes）`) : [];
  }
  const spec = rest[i];
  if (!spec) return [];
  if (!spec.known) return mentionsShadcn(op.text) ? [finding('shadcn-unparsed', '要執行的套件含有算不出來的變數，又含有 shadcn')] : [];
  const kind = shadcnSpecKind(spec.t);
  if (kind === null) return [];
  if (kind === 'other') return [finding('shadcn-package', `套件 ${parseSpec(spec.t).name} 不是專案固定的 shadcn`)];
  const { version } = parseSpec(spec.t);
  const pinned = pinnedFor(here);
  let problem = null;
  if (version === null) problem = localProblem(here, { noInstall });
  else if (!pinned) problem = finding('shadcn-pin-unreadable', '讀不到 package.json 固定的 shadcn 版本');
  else if (version !== pinned) problem = finding('shadcn-version', `版本 ${version} 不是專案固定的 ${pinned}`);
  const exact = version !== null && version === pinned && !noInstall;
  const found = checkSubcommand(rest.slice(i + 1), here, { exact, fed: c.fed });
  if (problem) found.push(problem);
  return found.length > 0 ? found : [ALLOW];
}

/** 包裝程式要執行的程式在第幾個字：略過旗標、旗標的值、變數指定與時間長度。找不到回傳 -1。 */
function programIndex(tokens, valueFlags) {
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i].t;
    if (t.startsWith('-')) i += valueFlags.has(t) ? 1 : 0;
    else if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) && !/^\d+(?:\.\d+)?[smhd]?$/.test(t)) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// 拆解

/** 把一段 shell 文字拆成陳述，逐一判斷。回傳 finding 的陣列（空陣列代表沒有 shadcn）。 */
function analyzeScript(text, ctx, depth) {
  if (depth > MAX_DEPTH) return mentionsShadcn(text) ? [finding('shadcn-unparsed', '包裝太多層，拆解不了')] : [];
  const scanned = scanComments(text);
  const source = scanned.unbalanced ? text : scanned.text;
  let ops;
  try {
    ops = findOperations(source, classifyStatement, { cwd: ctx.cwd, readFile: (f) => ctx.fsx.read(f) });
  } catch {
    return hasShape(source) ? [finding('shadcn-unparsed', '指令切不開，拆解不了，又含有執行 shadcn 的樣子')] : [];
  }
  if (scanned.unbalanced && hasShape(source)) return [finding('shadcn-unparsed', '指令裡有沒配對的引號，拆解不了，又含有執行 shadcn 的樣子')];
  return ops.flatMap((op) => analyzeStatement(op, ctx, depth));
}

/** 讓 findOperations 追蹤變數與 cd：只有純指定、cd、export 這類狀態陳述不當成要檢查的操作。 */
function classifyStatement(text) {
  const words = shellWords(text).filter((w) => w.parts);
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rawOf(words[i])) || BLOCK_WORDS.has(rawOf(words[i])))) i += 1;
  return i >= words.length || STATE_WORDS.has(rawOf(words[i])) ? null : 'stmt';
}

/** 這個陳述的標準輸入來自管線、檔案或 heredoc（`< /dev/null` 除外）。 */
function stdinFed(op, words) {
  if (op.piped) return true;
  return words.some((w, i) => w.op === '<<' || w.op === '<<<' || (w.op === '<' && rawOf(words[i + 1]) !== '/dev/null'));
}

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
    return known && expanded && /\s/.test(e.text.trim()) ? e.text.trim().split(/\s+/).map((t) => ({ t, known: true, expanded })) : [{ t: e.text, known, expanded }];
  });
  while (tokens.length > 0 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0].t) || BLOCK_WORDS.has(tokens[0].t))) tokens = tokens.slice(1);
  if (tokens.length > 0) found.push(...analyzeTokens(tokens, { op, words, wctx, here, depth, fed: stdinFed(op, words) || Boolean(ctx.fed) }));
  return found;
}

function analyzeTokens(tokens, c) {
  const { op, here, depth } = c;
  const head = tokens[0];
  if (!head.known) return mentionsShadcn(op.text) ? [finding('shadcn-unparsed', '指令的程式名稱算不出來，又含有 shadcn')] : [];
  const prog = base(head.t);
  const rest = tokens.slice(1);
  if (PASS.has(prog)) {
    const idx = programIndex(tokens, PASS_VALUE_FLAGS);
    return idx > 0 ? analyzeTokens(tokens.slice(idx), c) : shapeFallback(tokens, op);
  }
  if (SHELLS.has(prog)) return shellCase(tokens, c);
  if (prog === 'eval') {
    const joined = rest.map((t) => t.t).join(' ');
    if (!mentionsShadcn(joined)) return [];
    return rest.every((t) => t.known) ? analyzeScript(joined, { ...here, fed: c.fed }, depth + 1) : [finding('shadcn-unparsed', 'eval 的內容含有算不出來的變數，又含有 shadcn')];
  }
  if (FANOUT.has(prog)) {
    // 內層程式：find 是每一個 -exec 之後，xargs 是旗標（含帶值的長旗標）之後的第一個字，其他包裝逐字找認得的執行程式。
    // 用同一個判斷往下看：內層在執行 shadcn 就擋下，內層只是搜尋文字的程式（grep 等）不處理
    let starts;
    if (prog === 'find') starts = tokens.flatMap((t, i) => (/^-(?:exec|execdir|ok|okdir)$/.test(t.t) ? [i + 1] : []));
    else if (prog === 'xargs') starts = [programIndex(tokens, XARGS_VALUE_FLAGS)];
    else starts = tokens.flatMap((t, i) => (i > 0 && t.known && (isExecProgram(t.t) || (t.t === 'shadcn' && (KNOWN_SUBCOMMANDS.has(tokens[i + 1]?.t) || GLOBAL_FLAGS.has(tokens[i + 1]?.t) || tokens[i + 1]?.t === 'help'))) ? [i] : []));
    const hit = starts.some((i) => i > 0 && i < tokens.length && analyzeTokens(tokens.slice(i), { ...c, fed: true }).length > 0);
    if (hit) return [finding('shadcn-wrapper-args', `包在 ${prog} 裡執行 shadcn，會再加上算不出來的參數或在別處執行，無法確認子指令與版本`)];
    return starts.length > 0 && starts.every((i) => i <= 0) && tokens.some((t) => isShadcnToken(t.t)) ? [finding('shadcn-unparsed', `${prog} 要執行的程式找不出來，又含有 shadcn`)] : shapeFallback(tokens, op);
  }
  if (prog === 'npx') return npxCase(rest, c);
  if (RUNNERS.has(prog)) {
    // npm exec、pnpm dlx、yarn exec、bun x、pnpm shadcn、bunx shadcn、pnpx shadcn
    const calls = prog === 'bunx' || prog === 'pnpx' || rest.some((t) => ['exec', 'x', 'dlx'].includes(t.t)) || (rest[0] && isShadcnToken(rest[0].t));
    return calls && mentionsShadcn(rest.map((t) => t.t).join(' ')) ? runner(`不准用 ${prog} 執行 shadcn`) : [];
  }
  if (isShadcnToken(head.t) || prog === 'shadcn') return runner('不准直接執行 shadcn 的執行檔（PATH 上的 shadcn、.bin/shadcn）');
  if (prog === 'node' || prog === 'tsx' || prog === 'deno') {
    const entry = rest.find((t) => !t.t.startsWith('-'));
    if (entry && isShadcnToken(entry.t)) return runner('不准用 node 執行 shadcn 的 dist/index.js');
    // 執行的檔案算不出來（node "$B"），而整個指令前面找過 shadcn 的執行檔：拆解不了
    if (entry && !entry.known && here.whole && /shadcn\/dist\/index\.js|\.bin\/shadcn/.test(here.whole)) return [finding('shadcn-unparsed', `執行的檔案 ${entry.t} 算不出來，而指令前面找過 shadcn 的執行檔`)];
  }
  return TEXT_PROGRAMS.has(prog) ? [] : shapeFallback(tokens, op);
}

function shellCase(tokens, c) {
  const { op, words, wctx, here, depth } = c;
  let script = null;
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i].t;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t)) {
      script = tokens[i + 1] ?? null;
      break;
    }
    if (t === '-o' || t === '-O' || t === '+o' || t === '+O') i += 1;
    else if (!t.startsWith('-') && !t.startsWith('+')) return []; // bash 檔案：只看指令文字，不讀檔
  }
  if (script) {
    if (!mentionsShadcn(script.t)) return [];
    return script.known ? analyzeScript(script.t, { ...here, fed: c.fed }, depth + 1) : [finding('shadcn-unparsed', 'sh -c 的內容含有算不出來的變數，又含有 shadcn')];
  }
  // 沒有 -c 也沒有檔案：從標準輸入讀（heredoc、here-string、管線）。內容是腳本，不是給指令的回答
  const input = stdinOf(words, wctx);
  if (input && input.unknownAt < 0) return mentionsShadcn(input.text) ? analyzeScript(input.text, { ...here, fed: false }, depth + 1) : [];
  const raw = `${op.heredoc ?? ''}\n${op.piped?.text ?? ''}\n${op.piped?.heredoc ?? ''}`;
  return mentionsShadcn(raw) || hasShape(raw) ? [finding('shadcn-unparsed', '送進 shell 的內容算不出來，又含有 shadcn')] : [];
}

// ---------------------------------------------------------------------------
// 對外

/**
 * 檢查一個 Bash 指令。回傳：
 *   { kind: 'none' }                       不是在執行 shadcn（或只是文字提到）
 *   { kind: 'allow' }                      在執行 shadcn，符合清單
 *   { kind: 'block', reason, message }     不符合清單
 * opts：{ cwd, rootDir（hook 所在的專案）, fsx（{ read, exists, realpath, readdir }） }。
 */
export function checkShadcn(command, { cwd = process.cwd(), rootDir = null, fsx = realFs } = {}) {
  if (typeof command !== 'string' || !mentionsShadcn(command)) return { kind: 'none' };
  const found = analyzeScript(command, { cwd, rootDir, fsx, whole: command, fed: false }, 0);
  const blocks = found.filter((f) => f.verdict === 'block');
  if (blocks.length > 0) return blockResult(blocks);
  return found.length > 0 ? { kind: 'allow' } : { kind: 'none' };
}

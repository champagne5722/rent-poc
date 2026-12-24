// 找出一個 Bash 指令裡的每個 git commit 與 git add，算出各自在哪個資料夾執行（#1304）。
// 為什麼：commit 前的檢查原本只看事件的目錄（對話的目錄）。事故的寫法是 `cd <工作樹的完整路徑> && git commit …`：
// 對話在主資料夾，檢查看到主資料夾的暫存區（空的），判成沒有受保護檔案。`git -C <路徑> commit` 連 commit 都認不出。
// 沿用 command-ops.mjs 的 splitStatements（陳述切分）、shell-text.mjs 的 shellWords，
// 以及 merge-form.mjs 的 scanComments（註解裡沒配對的引號不吃掉後面的 commit）。
// 第 3 輪改方向（和 #1364 一樣）：只接受簡單、算得準的寫法，其餘擋下並給可以照抄的寫法。資料夾在這裡自己算，不動共用的 findOperations。
// 接受：commit 在最外層；`git -C <完整路徑>` 直接用；沒有 -C 時，前面沒有 cd，或只有最外層以 &&、;、換行串接的字面路徑 cd。
// 前面有 cd、pushd、popd 寫在括號、命令替換、管線、背景、條件、迴圈、用 || 串接，而 commit 沒有用 -C：認不出來，不去算影響。
// 不依賴 Claude Code：輸入指令與目錄，輸出判斷用的資料。路徑認不出來時不猜，標成 problem，由呼叫端擋下。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { splitStatements } from './command-ops.mjs';
import { scanComments } from './merge-form.mjs';
import { ASSIGN_WORD, PREFIX_WORDS, TooDeep, argsOf, commandName, rawOf, shellWords, skipDouble, skipParen, skipPrefix, skipSingle, stripQuoted } from './shell-text.mjs';

/** 一個陳述切成字，每個字帶在陳述文字裡的位置。 */
function wordSpans(s) {
  const spans = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) {
      i += 1;
      continue;
    }
    const start = i;
    while (i < s.length && !/\s/.test(s[i])) {
      const c = s[i];
      if (c === '\\') i += 2;
      else if (c === "'") i = skipSingle(s, i);
      else if (c === '"') i = skipDouble(s, i);
      else if (c === '$' && s[i + 1] === '(') i = skipParen(s, i + 2);
      else if (c === '`') {
        const k = s.indexOf('`', i + 1);
        i = k < 0 ? s.length : k + 1;
      } else i += 1;
    }
    spans.push({ start, end: Math.min(i, s.length) });
  }
  return spans;
}

/** 字 = { raw, word, start, end }。raw 是引號與反斜線處理後的原樣（變數與命令替換不展開）。 */
function wordsOf(text) {
  const out = [];
  for (const sp of wordSpans(text)) {
    const parsed = shellWords(text.slice(sp.start, sp.end));
    // 反斜線換行（行接續）讀出來是空的：不是字，丟掉。下一行的縮排因此不影響位置（#1304 審查 A）
    if (parsed.length === 0) continue;
    const word = parsed.length === 1 && parsed[0].parts ? parsed[0] : { parts: [{ text: text.slice(sp.start, sp.end) }] };
    out.push({ raw: rawOf(word), word, start: sp.start, end: sp.end });
  }
  return out;
}

const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);
// git commit 的選項裡，下一個字是值的：短旗標（叢集裡出現就吃掉其餘或下一個字）與長旗標（沒有 = 時）
const COMMIT_SHORT_WITH_VALUE = new Set(['m', 'F', 'C', 'c', 't']);
const COMMIT_SHORT_OPTIONAL = new Set(['u', 'S']); // 值只能接在旗標後面
const COMMIT_LONG_WITH_VALUE = new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date', '--cleanup', '--trailer', '--fixup', '--squash', '--pathspec-from-file']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'source', '.']);
// 這些程式會執行後面接的指令：後面出現 git commit 時，看不出路徑也寫不進紀錄
const WRAPPERS = new Set(['xargs', 'timeout', 'nice', 'ionice', 'stdbuf', 'setsid', 'flock', 'caffeinate', 'watch', 'find', 'parallel', 'script', 'chronic', 'arch']);
const ENV_GIT_PATH = /^(?:GIT_DIR|GIT_WORK_TREE)=/;

/** 略過開頭的前綴字與環境變數指定。回傳 { index, envGit }：index 是第一個指令字，envGit 表示指定了 GIT_DIR 或 GIT_WORK_TREE。 */
function skipLeading(words) {
  let i = 0;
  let envGit = false;
  for (;;) {
    const raw = words[i]?.raw;
    if (raw === undefined) break;
    if (raw === 'function') {
      // `function name {` 後面接的才是第一個指令（#1413：`function f { git commit …; }` 的 commit 也認得；前面可有 { 或別的 function）
      const open = words.findIndex((w, k) => k > i && w.raw === '{');
      if (open < 0) break;
      i = open + 1;
    } else if (ASSIGN_WORD.test(raw)) {
      if (ENV_GIT_PATH.test(raw)) envGit = true;
      i += 1;
    } else if (PREFIX_WORDS.has(raw)) {
      i += 1;
      // env、sudo 等後面接的旗標（-i、-E）跟著略過
      while (words[i] && /^-[A-Za-z]+$/.test(words[i].raw) && ['env', 'sudo', 'nohup', 'command', 'time'].includes(raw)) i += 1;
    } else break;
  }
  return { index: i, envGit };
}

/**
 * 解析一個陳述。不是 git 指令時回傳 null。
 * 回傳 { sub, subWord, after, dirs, dirProblem }：
 * sub 是子指令（commit、add、log…），subWord 是它的字（含位置），after 是子指令後面的字。
 * dirs 是 -C 的值（字），dirProblem 是路徑認不出來的原因（--git-dir、--work-tree、GIT_DIR、GIT_WORK_TREE）或 null。
 */
function parseGitStatement(text) {
  let words;
  try {
    words = wordsOf(text);
  } catch (e) {
    if (e instanceof TooDeep) return null;
    throw e;
  }
  const { index, envGit } = skipLeading(words);
  if (commandName(words[index]?.word) !== 'git') return null;
  let i = index + 1;
  const dirs = [];
  let dirProblem = envGit ? 'env' : null;
  while (i < words.length && words[i].raw.startsWith('-')) {
    const raw = words[i].raw;
    const eq = raw.indexOf('=');
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    if (GIT_OPTS_WITH_VALUE.has(flag)) {
      const value = eq > 0 ? null : words[i + 1];
      if (flag === '-C') {
        if (value) dirs.push({ word: value.word, src: text.slice(value.start, value.end) });
        else dirProblem = dirProblem ?? 'option';
      }
      if (flag === '--git-dir' || flag === '--work-tree') dirProblem = dirProblem ?? 'option';
      i += eq > 0 ? 1 : 2;
    } else if (/^-C./.test(raw)) {
      dirProblem = dirProblem ?? 'option'; // -Cpath 的寫法不當成路徑
      i += 1;
    } else i += 1;
  }
  const subWord = words[i];
  if (!subWord) return null;
  return { sub: subWord.raw, subWord, after: words.slice(i + 1), dirs, dirProblem };
}

/** git commit 後面的字有沒有 -a、--all（跳過 -m 等選項的值）。 */
function commitsAllWords(after) {
  for (let i = 0; i < after.length; i += 1) {
    const raw = after[i].raw;
    if (raw === '--') return false;
    if (raw === '--all') return true;
    if (raw.startsWith('--')) {
      const eq = raw.indexOf('=');
      if (eq < 0 && COMMIT_LONG_WITH_VALUE.has(raw)) i += 1;
      continue;
    }
    if (/^-[A-Za-z]/.test(raw)) {
      for (let k = 1; k < raw.length; k += 1) {
        const letter = raw[k];
        if (letter === 'a') return true;
        if (COMMIT_SHORT_OPTIONAL.has(letter)) break;
        if (COMMIT_SHORT_WITH_VALUE.has(letter)) {
          if (k === raw.length - 1) i += 1;
          break;
        }
      }
    }
  }
  return false;
}

// 讀起來像 git commit 的字樣：引號沒配對、切不開的指令用它決定要不要擋
const LOOSE_COMMIT = /\bgit\b[^\n;&|]*\bcommit\b(?!-)/;

// ---- 包裝類（第 3 輪：內文出現 git、可有全域選項、再接 commit 這個子指令，不論有沒有變數，一律擋下） ----
const GIT_OPT = String.raw`(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)|-c\s+(?:"[^"]*"|'[^']*'|\S+)|--[\w-]+(?:=(?:"[^"]*"|'[^']*'|\S+))?|-[A-Za-z]+)`;
const GIT_COMMIT_TEXT = new RegExp(String.raw`(?:^|[\s;&|("'\x60=])(?:\S*/)?git(?:\s+${GIT_OPT})*\s+commit(?![\w-])`);
const mentionsGitCommit = (text) => typeof text === 'string' && GIT_COMMIT_TEXT.test(text);

/**
 * 這個陳述把一段文字當成指令執行（bash -c、eval、xargs、餵給 shell 的 heredoc 與 here-string、管線），而且文字裡有 git commit。
 * words 是 wordsOf 的結果，lead 是第一個指令字的位置，info 是 { heredoc, piped }：這個陳述同一行的 heredoc 內文與管線前一個陳述。
 */
function wrappedHit(text, words, lead, info) {
  const prog = commandName(words[lead]?.word);
  if (!prog || prog === 'git') return false;
  const rest = text.slice(words[lead].end);
  if (prog === 'eval' || WRAPPERS.has(prog)) return mentionsGitCommit(rest);
  if (!SHELLS.has(prog)) return false;
  const c = words.findIndex((w, k) => k > lead && /^-[A-Za-z]*c[A-Za-z]*$/.test(w.raw));
  if (c >= 0) return mentionsGitCommit(text.slice(words[c].end));
  // 沒有 -c：標準輸入是腳本。帶了腳本檔（不是 -s、/dev/stdin、-）時不是
  let args = [];
  try {
    args = skipPrefix(argsOf(shellWords(text)), true).map((w) => rawOf(w));
  } catch {
    args = [];
  }
  const files = args.slice(1).filter((a) => !a.startsWith('-') && a !== '/dev/stdin');
  if (files.length > 0 && !args.includes('-s')) return false;
  return [info.heredoc, info.piped?.heredoc, info.piped?.text, rest.includes('<<<') ? rest : null].some(mentionsGitCommit);
}

/** 雙引號或反引號裡的命令替換有沒有 git commit。不加引號的 `$( )` 已被切成獨立的陳述，不在這裡。 */
function nestedHit(text, pick) {
  let parsed;
  try {
    parsed = shellWords(text);
  } catch {
    return false;
  }
  return parsed.some((w) =>
    (w.parts ?? []).some((p) => {
      const inner = p.sub !== undefined ? p.sub : typeof p.raw === 'string' && p.raw.startsWith('`') ? p.raw.replace(/^`|`$/g, '') : null;
      return inner !== null && pick(inner);
    }),
  );
}

/** 雙引號或反引號的命令替換裡的指令：裡面有 git commit（含包裝類、看不懂）才算。只是文字（cat 的 heredoc、echo）不算。 */
function substitutionRunsCommit(inner, depth) {
  const q = parseCommitCommand(inner, { depth: depth + 1 });
  return q.ops.some((o) => o.kind === 'commit') || q.wrapped || q.unparsable || q.unrecognized;
}

/**
 * 命令替換（雙引號或反引號裡）的指令有沒有 cd、pushd、popd。用陳述判斷，heredoc 內文與 commit 訊息裡獨立一行的 cd 不算。
 */
function substitutionHasCd(inner) {
  let inner_statements;
  try {
    inner_statements = splitStatements(inner);
  } catch {
    return CD_WORDS.test(inner);
  }
  return inner_statements.some((st) => {
    let w;
    try {
      w = wordsOf(st.text.trim());
    } catch {
      return false;
    }
    const l = skipLeading(w);
    const k = w[l.index] && commandName(w[l.index].word) === 'builtin' ? l.index + 1 : l.index;
    const name = commandName(w[k]?.word);
    return ['cd', 'pushd', 'popd'].includes(name) || (['eval', 'source', '.'].includes(name) && CD_WORDS.test(st.text));
  });
}

// ---- 資料夾 ----
const BASELINE = /(^|[;&|(\n]\s*)git\s+commit\b/; // 基準版（2fa5277d4）的偵測正規式，只當保底
const OPENERS = new Set(['if', 'while', 'until', 'for', 'select', 'case', 'function', '{']);
const LEADERS = new Set(['then', 'else', 'elif', 'do']);
const CLOSERS = new Set(['fi', 'done', 'esac', '}']);

/**
 * 陳述的位置追蹤（#1304 的 commit 與 #1413 的開票共用）：依序餵每個陳述，回傳這個陳述有沒有在還沒關的
 * 函式、大括號、迴圈、條件、case 區塊裡（inCompound），以及它在區塊開頭字之後的第一個指令字的位置（lead）。
 * 陳述必須依原文的順序，每個陳述呼叫一次 place，再呼叫 after。括號與命令替換（st.depth）不算區塊，由呼叫端自己看。
 */
export function createPlacementTracker() {
  let blockDepth = 0; // 迴圈、條件、函式、大括號群組的深度
  let pendingFunction = false; // 前一個陳述是 `function name`（括號把 `{` 切到下一個陳述）：下一個陳述開頭的 { 屬於它，不另算一層
  return {
    place(st, words) {
      const lead = skipLeading(words);
      const first = words[0]?.raw;
      const headRaws = words.slice(0, lead.index).map((w) => w.raw);
      const isCloser = CLOSERS.has(first);
      const counted = isCloser ? { n: 0, header: false } : countOpens(words, pendingFunction);
      const opens = counted.n;
      pendingFunction = counted.header;
      const isLeader = headRaws.some((r) => LEADERS.has(r));
      if (isCloser) blockDepth = Math.max(0, blockDepth - 1);
      const inCompound = blockDepth > 0 || opens > 0 || isLeader;
      return { lead, first, isCloser, opens, isOpener: opens > 0, isLeader, inCompound };
    },
    after(placed) {
      blockDepth += placed.opens;
    },
  };
}

/**
 * 一個陳述開幾層區塊（#1413：`{ if … ` 與 `function f { if …` 一個陳述開兩層，不是一層）。
 * 從開頭依序看：前綴字與環境變數指定略過；if、while、until、{ 各開一層，後面還可以接指令，繼續看；
 * for、case、select 開一層，後面是它的參數，停止；function 開一層，名稱略過，名稱後面的 { 屬於它，不另算。
 * 括號把函式的 { 切到下一個陳述（`function f() {`、`f() {`）時：`function f` 自己開一層，下一個陳述開頭的 { 不另算（skipBrace）。
 */
function countOpens(words, skipBrace) {
  let n = 0;
  let skip = skipBrace;
  let header = false; // 最後一個是沒有 { 的 function name（括號把 { 切到下一個陳述）
  for (let i = 0; i < words.length; i += 1) {
    const raw = words[i].raw;
    if (PREFIX_WORDS.has(raw) && !['if', 'while', 'until', '{'].includes(raw)) continue;
    if (ASSIGN_WORD.test(raw)) continue;
    if (raw === '{') {
      if (skip) skip = false;
      else n += 1;
    } else if (['if', 'while', 'until'].includes(raw)) n += 1;
    else if (['for', 'case', 'select'].includes(raw)) return { n: n + 1, header };
    else if (raw === 'function') {
      n += 1;
      i += 1; // 函式名稱
      if (words[i + 1]?.raw === '{') i += 1; // 名稱後面的 { 屬於這個函式
      else header = true;
    } else return { n, header };
  }
  return { n, header };
}

/** 陳述文字切成字（placement 與外部呼叫端用）。切不開時回傳空陣列。 */
export function wordsOfStatement(text) {
  try {
    return wordsOf(text);
  } catch {
    return [];
  }
}
const CD_WORDS = /(?:^|[\s;&|("'\x60])(?:cd|pushd|popd)(?=[\s"'\x60]|$)/;
const isDir = (d) => {
  try {
    return fs.statSync(d).isDirectory();
  } catch {
    return false;
  }
};

/** 引號外有 * ? [ { 或 ~名稱（shell 會展開）。`${名稱}` 與 `$名稱` 不是展開。 */
const expandsInShell = (src) => /[*?[{]|(?:^|\s)~[^/\s]/.test(stripQuoted(src).replace(/\$\{[^}]*\}/g, '').replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, ''));

/** 字的值：字面的字與同一個指令前面用字面值指定過的變數。算不出來回傳 null。 */
function valueOf(word, vars) {
  let text = '';
  for (const p of word.parts) {
    if (p.text !== undefined) text += p.text;
    else if (p.name === 'HOME') text += os.homedir();
    else if (p.name !== undefined && vars.has(p.name)) text += vars.get(p.name);
    else return null;
  }
  if (text === '~' || text.startsWith('~/')) return os.homedir() + text.slice(1);
  return text.startsWith('~') ? null : text;
}

/** cd 的目標。cd 不帶參數是家目錄。算不出來（多個運算元、`cd -`、變數、萬用字元）回傳 null。 */
function cdTarget(words, li, text, vars, curDir) {
  const operands = words.slice(li + 1).filter((w) => !['--', '-P', '-L', '-e', '-@'].includes(w.raw) && !/^\d*[<>]/.test(w.raw));
  if (operands.length === 0) return os.homedir();
  if (operands.length > 1 || operands[0].raw === '-') return null;
  if (expandsInShell(text.slice(operands[0].start, operands[0].end))) return null;
  const v = valueOf(operands[0].word, vars);
  return v === null ? null : path.resolve(curDir, v);
}

/**
 * git -C 的路徑：完整路徑，或同一個指令前面用字面值指定過的變數，直接用它，不看前面的 cd。
 * 相對路徑相對於目前的目錄（事件的目錄加上前面最外層的字面 cd）；前面有算不準的 cd 時不認。後面的 -C 相對於前一個。
 */
function dashCDir(git, vars, curDir, badCd) {
  let dir = null;
  for (const { word, src } of git.dirs) {
    if (expandsInShell(src)) return null;
    const v = valueOf(word, vars);
    if (v === null) return null;
    if (dir === null) {
      if (!v.startsWith('/') && badCd) return null;
      dir = path.resolve(curDir, v);
    } else dir = path.resolve(dir, v);
  }
  return dir;
}

/**
 * 解析整個指令。回傳：
 *   source        去掉註解之後的指令（改寫指令時用這份，位置才對得上）
 *   ops           每個 git add 與 git commit：{ kind, text, dir, problem, all, insertAt }
 *                 problem：null；'nested'（commit 在括號、命令替換、迴圈、條件、函式、背景裡）；'cd'（前面有算不準的 cd）；
 *                 'dash-c'（-C 的路徑不是完整路徑，或算不出來）；'option'（--git-dir、--work-tree、GIT_DIR）；'missing'（資料夾不存在）
 *                 insertAt 是 trailer 要插入的位置（commit 這個字之後，在 source 裡的位置）
 *   wrapped       有 commit 寫在 bash -c、eval、xargs、命令替換、餵給 shell 的 heredoc 等包裝裡
 *   unparsable    看不懂（引號沒配對、切不開），而且讀起來像 git commit
 *   unrecognized  基準版的正規式命中引號外的 git commit，但新解析沒有認出來，也不是包裝類（保底：擋下，要求改寫；另一條路：git 陳述被沒加引號的命令替換切斷、還沒讀到子指令，而同層後面的陳述以 commit 開頭）
 * cwd 是事件的目錄。
 */
export function parseCommitCommand(command, { cwd = process.cwd(), depth = 0 } = {}) {
  const original = String(command ?? '');
  const out = { source: original, ops: [], wrapped: false, unparsable: false, unrecognized: false };
  if (depth > 3 || !/\bgit\b/.test(original) || !/\bcommit\b/.test(original)) return out;
  const scanned = scanComments(original);
  if (scanned.unbalanced) {
    out.unparsable = LOOSE_COMMIT.test(original);
    return out;
  }
  const source = scanned.text;
  out.source = source;
  // 分析用的副本：`2>&1`、`&>` 的 & 換成 _（長度不變），不要被當成背景執行
  const analysis = source.replace(/(?<=[<>])&|&(?=>)/g, '_');
  let stmts;
  try {
    stmts = splitStatements(analysis);
  } catch {
    out.unparsable = LOOSE_COMMIT.test(source);
    return out;
  }
  // 每個陳述前面的串接符號：start、seq（; 或換行）、and（&&）、or（||）、pipe、amp（單獨的 &）
  const joiners = stmts.map((st, i) => {
    if (i === 0) return 'start';
    const prev = stmts[i - 1];
    const gap = analysis.slice(prev.begin + prev.text.trim().length, st.begin).trim();
    if (/&&$/.test(gap)) return 'and';
    if (/\|\|$/.test(gap)) return 'or';
    if (/\|$/.test(gap)) return 'pipe';
    if (/&$/.test(gap)) return 'amp';
    return 'seq';
  });
  const vars = new Map();
  let curDir = cwd;
  let curMissing = false;
  let badCd = false; // 前面有 cd、pushd、popd 寫在算不準的地方
  let pendingCut = null; // git 陳述被沒加引號的命令替換切斷、還沒讀到子指令：同層後面接 commit 開頭的陳述時認不出來
  const placement = createPlacementTracker();
  let chainConditionalCd = false; // 這串 && 裡有 cd 接在別的指令後面：這串結束之後，目前的目錄就不準
  let chainHasOr = false;
  let chainCds = 0;
  stmts.forEach((st, i) => {
    const text = st.text.trim();
    let words = [];
    try {
      words = wordsOf(text);
    } catch {
      words = [];
    }
    const j = joiners[i];
    const next = joiners[i + 1] ?? 'end';
    if (j === 'start' || j === 'seq') {
      if (chainConditionalCd) badCd = true; // 前一串的 cd 可能沒執行（前面的指令失敗），這串開始時目錄不準
      chainConditionalCd = false;
      chainHasOr = false;
      chainCds = 0;
    }
    if (j === 'or') chainHasOr = true;
    const placed = placement.place(st, words);
    const { lead, first, inCompound } = placed;
    const li = words[lead.index] && commandName(words[lead.index].word) === 'builtin' ? lead.index + 1 : lead.index;
    const prog = commandName(words[li]?.word);
    const top = st.depth === 0 && !inCompound && !st.background && !st.pipeOut && !st.pipedFrom;
    // 整串 && 在背景執行：這串裡的 cd 都沒有影響到目前的 shell
    if (st.background && chainCds > 0) badCd = true;

    // 變數：只認最外層、字面值的指定。其他寫法讓變數變成算不出來
    const assignWords = ['export', 'local', 'declare', 'readonly'].includes(prog) ? words.slice(li + 1) : words.slice(0, lead.index === words.length ? words.length : 0);
    const assignOnly = assignWords.length > 0 && assignWords.every((w) => ASSIGN_WORD.test(w.raw)) && (lead.index === words.length || ['export', 'local', 'declare', 'readonly'].includes(prog));
    if (assignOnly) {
      for (const w of assignWords) {
        const name = w.raw.slice(0, w.raw.indexOf('='));
        const parts = w.word.parts;
        const literal = parts.every((p) => p.text !== undefined);
        if (top && literal && !st.cut) vars.set(name, parts.map((p) => p.text).join('').slice(name.length + 1));
        else vars.delete(name);
      }
    } else if (first === 'for' && words[1]) vars.delete(words[1].raw);
    else if (prog === 'read') for (const w of words.slice(li + 1)) vars.delete(w.raw);

    if (prog === 'cd' || prog === 'pushd' || prog === 'popd') {
      const joinOk = (j === 'start' || j === 'seq' || j === 'and') && !chainHasOr;
      const target = prog === 'cd' && top && !st.cut && joinOk && ['end', 'seq', 'and'].includes(next) ? cdTarget(words, li, text, vars, curDir) : null;
      if (target !== null) {
        if (chainCds === 0 && !(j === 'start' || j === 'seq')) chainConditionalCd = true; // 接在別的指令後面
        curDir = target;
        curMissing = !isDir(target);
        chainCds += 1;
      } else badCd = true;
    } else {
      if ((['eval', 'source', '.'].includes(prog) && CD_WORDS.test(text)) || nestedHit(text, substitutionHasCd)) badCd = true;
    }

    const g = parseGitStatement(text);
    if (pendingCut && st.depth <= pendingCut.depth) {
      if (st.depth === pendingCut.depth && words[lead.index]?.raw === 'commit') out.unrecognized = true;
      pendingCut = null;
    }
    if (!g && st.cut && commandName(words[li]?.word) === 'git') pendingCut = { depth: st.depth };
    if (g && (g.sub === 'commit' || g.sub === 'add')) {
      if (g.sub === 'add') {
        out.ops.push({ kind: 'add', text, dir: curDir, problem: null, all: false, insertAt: -1 });
      } else {
        let dir = curDir;
        let problem = null;
        const commitTop = st.depth === 0 && !inCompound && !st.background;
        if (!commitTop) problem = 'nested';
        else if (g.dirProblem) problem = 'option';
        else if (g.dirs.length > 0) {
          dir = dashCDir(g, vars, curDir, badCd);
          if (dir === null) problem = 'dash-c';
        } else if (badCd) problem = 'cd';
        else if (curMissing) problem = 'missing';
        if (!problem && !isDir(dir)) problem = 'missing';
        out.ops.push({ kind: 'commit', text, dir: dir ?? curDir, problem, all: commitsAllWords(g.after), insertAt: st.begin + g.subWord.end });
      }
    } else if (!g) {
      const info = { heredoc: st.heredoc, piped: st.pipedFrom };
      if (wrappedHit(text, words, li, info) || nestedHit(text, (inner) => substitutionRunsCommit(inner, depth))) out.wrapped = true;
      else if (BASELINE.test(stripQuoted(text))) out.unrecognized = true;
    }
    placement.after(placed);
  });
  return out;
}

/** 在每個 commit 這個字之後插入對應的 trailer 參數。injections：[{ insertAt, trailers }]。 */
export function spliceTrailers(source, injections) {
  let result = source;
  const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  for (const { insertAt, trailers } of [...injections].sort((a, b) => b.insertAt - a.insertAt)) {
    const args = trailers.map((t) => `--trailer ${quote(t)}`).join(' ');
    result = `${result.slice(0, insertAt)} ${args}${result.slice(insertAt)}`;
  }
  return result;
}

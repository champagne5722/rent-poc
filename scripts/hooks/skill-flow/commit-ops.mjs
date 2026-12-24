// 找出一個 Bash 指令裡的每個 git commit 與 git add，算出各自在哪個資料夾執行（#1304）。
// 為什麼：commit 前的檢查原本只看事件的目錄（對話的目錄）。事故的寫法是 `cd <工作樹的完整路徑> && git commit …`：
// 對話在主資料夾，檢查看到主資料夾的暫存區（空的），判成沒有受保護檔案。`git -C <路徑> commit` 連 commit 都認不出。
// 沿用 command-ops.mjs 的 findOperations（陳述切分、cd 的目錄推算、變數）、shell-text.mjs 的 shellWords，
// 以及 merge-form.mjs 的 scanComments（註解裡沒配對的引號不吃掉後面的 commit）。不另寫一套。
// 不依賴 Claude Code：輸入指令與目錄，輸出判斷用的資料。路徑認不出來時不猜，標成 problem，由呼叫端擋下。
import { findOperations } from './command-ops.mjs';
import { scanComments } from './merge-form.mjs';
import fs from 'node:fs';
import { ASSIGN_WORD, PREFIX_WORDS, TooDeep, commandName, expandWord, pathOfWord, rawOf, shellWords, skipDouble, skipParen, skipSingle, stripQuoted } from './shell-text.mjs';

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
    if (ASSIGN_WORD.test(raw)) {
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

/** 一段文字當成指令讀，裡面有沒有 git commit（深度加一，最多三層）。 */
const hasCommit = (text, depth) => parseCommitCommand(text, { depth: depth + 1 }).ops.some((o) => o.kind === 'commit');

/**
 * 餵給 shell 的標準輸入（heredoc、here-string、管線前面的 heredoc）當成指令讀，裡面有沒有 git commit（#1304 審查 D）。
 * shell 帶了腳本檔（不是 -s、/dev/stdin、-）時，標準輸入不是指令。
 */
function stdinScriptHasCommit(words, index, depth, info) {
  const operands = words.slice(index + 1).filter((w) => !w.raw.startsWith('-') && !/^[<>]/.test(w.raw) && !/^\d?[<>]/.test(w.raw));
  const hereStringAt = words.findIndex((w) => w.raw === '<<<');
  const stringTexts = [];
  if (hereStringAt >= 0 && words[hereStringAt + 1]) stringTexts.push(expandWord(words[hereStringAt + 1].word, {}).text);
  for (const w of words) if (w.raw.startsWith('<<<') && w.raw.length > 3) stringTexts.push(w.raw.slice(3));
  const stringOperand = hereStringAt >= 0 ? words[hereStringAt + 1] : null;
  const files = operands.filter((w) => w !== stringOperand && !['/dev/stdin', '-'].includes(w.raw));
  if (files.length > 0 && !words.some((w) => w.raw === '-s')) return false;
  const bodies = [info.heredoc, info.piped?.heredoc, ...stringTexts].filter((b) => typeof b === 'string');
  return bodies.some((b) => hasCommit(b, depth));
}

/** 雙引號或反引號裡的命令替換有沒有 git commit。不加引號的 `$( )` 已被切成獨立的陳述，不在這裡（#1304 審查 D）。 */
function nestedHasCommit(text, depth) {
  if (depth > 2) return false;
  let words;
  try {
    words = shellWords(text);
  } catch {
    return false;
  }
  for (const w of words) {
    for (const p of w.parts ?? []) {
      const inner = p.sub !== undefined ? p.sub : typeof p.raw === 'string' && p.raw.startsWith('`') ? p.raw.replace(/^`|`$/g, '') : null;
      if (inner && hasCommit(inner, depth)) return true;
    }
  }
  return false;
}

/** 包裝類：shell 的 -c 字串、eval、xargs 等後面接的指令裡有 git commit。 */
function isWrappedCommit(text, depth, info = {}) {
  if (depth > 2) return false;
  let words;
  try {
    words = wordsOf(text);
  } catch {
    return false;
  }
  const { index } = skipLeading(words);
  const prog = commandName(words[index]?.word);
  if (!prog || prog === 'git') return false;
  if (SHELLS.has(prog)) {
    const c = words.findIndex((w, k) => k > index && /^-[A-Za-z]*c[A-Za-z]*$/.test(w.raw));
    const inner = c >= 0 ? words[c + 1] : null;
    if (inner) {
      const { text: innerText, unknownAt } = expandWord(inner.word, {});
      return unknownAt < 0 && hasCommit(innerText, depth);
    }
    return stdinScriptHasCommit(words, index, depth, info);
  }
  if (prog === 'eval') {
    const joined = words.slice(index + 1).map((w) => expandWord(w.word, {}).text).join(' ');
    return hasCommit(joined, depth);
  }
  if (WRAPPERS.has(prog)) {
    for (let g = index + 1; g < words.length; g += 1) {
      if (commandName(words[g].word) === 'git' && parseGitStatement(words.slice(g).map((w) => text.slice(w.start, w.end)).join(' '))?.sub === 'commit') return true;
    }
  }
  return false;
}

/** 陳述的種類：commit、add、wrapped，不是時 null。info 是 findOperations 給的 { heredoc, piped }。 */
const classifyStatement = (text, depth, info) => {
  const g = parseGitStatement(text);
  if (g) return g.sub === 'commit' ? 'commit' : g.sub === 'add' ? 'add' : null;
  return isWrappedCommit(text, depth, info) || nestedHasCommit(text, depth) ? 'wrapped' : null;
};

// 讀起來像 git commit 的字樣：引號沒配對、切不開的指令用它決定要不要擋
const LOOSE_COMMIT = /\bgit\b[^\n;&|]*\bcommit\b(?!-)/;

/** 引號外有 * ? [ { 或 ~名稱（shell 會展開）。 */
const expandsInShell = (src) => /[*?[{]|(?:^|\s)~[^/\s]/.test(stripQuoted(src));

/**
 * 這個 commit 在哪個資料夾執行。從 findOperations 的目錄（cd 推算的）加上 -C。
 * 回傳 { dir, problem }：problem 是 null、'cd'（cd 的目標算不出來，含萬用字元）、'dash-c'（-C 的值算不出來，含變數或萬用字元）、
 * 'option'（--git-dir、--work-tree、GIT_DIR）或 'missing'（算出來的資料夾不存在，或不是資料夾）。
 */
function resolveDir(op, git) {
  let dir = op.cwd;
  let known = op.cwdKnown !== false;
  if (git.dirProblem) return { dir, problem: 'option' };
  for (const { word, src } of git.dirs) {
    const ctx = { cwd: dir, vars: op.vars, written: op.written, cache: op.cache, heredoc: op.heredoc, piped: op.piped };
    const r = pathOfWord(word, ctx);
    const text = expandWord(word, ctx).text;
    if (!r.known || expandsInShell(src) || !(known || /^[/~]/.test(text))) return { dir, problem: 'dash-c' };
    dir = r.file;
    known = true;
  }
  if (!known) return { dir, problem: 'cd' };
  try {
    if (!fs.statSync(dir).isDirectory()) return { dir, problem: 'missing' };
  } catch {
    return { dir, problem: 'missing' };
  }
  return { dir, problem: null };
}

/**
 * 解析整個指令。回傳：
 *   source      去掉註解之後的指令（改寫指令時用這份，位置才對得上）
 *   ops         每個 git add 與 git commit：{ kind, text, dir, problem, all, insertAt }
 *               insertAt 是 trailer 要插入的位置（commit 這個字之後，在 source 裡的位置）
 *   wrapped     有 commit 寫在 bash -c、eval、xargs 等包裝裡
 *   unparsable  看不懂（引號沒配對、切不開），而且讀起來像 git commit
 * cwd 是事件的目錄。
 */
export function parseCommitCommand(command, { cwd = process.cwd(), depth = 0 } = {}) {
  const original = String(command ?? '');
  const out = { source: original, ops: [], wrapped: false, unparsable: false };
  if (!/\bgit\b/.test(original) || !/\bcommit\b/.test(original)) return out;
  const scanned = scanComments(original);
  if (scanned.unbalanced) {
    out.unparsable = LOOSE_COMMIT.test(original);
    return out;
  }
  const source = scanned.text;
  out.source = source;
  let found;
  try {
    found = findOperations(source, (t, info) => classifyStatement(t, depth, info), { cwd });
  } catch {
    out.unparsable = LOOSE_COMMIT.test(source);
    return out;
  }
  for (const op of found) {
    if (op.kind === 'wrapped') {
      out.wrapped = true;
      continue;
    }
    const git = parseGitStatement(op.text);
    if (!git) continue;
    const { dir, problem } = resolveDir(op, git);
    out.ops.push({
      kind: op.kind,
      text: op.text,
      dir,
      problem,
      all: op.kind === 'commit' ? commitsAllWords(git.after) : false,
      insertAt: op.start + git.subWord.end,
    });
  }
  return out;
}

/** 在每個 commit 這個字之後插入對應的 trailer 參數。injections：[{ insertAt, trailers }]。 */
export function spliceTrailers(source, injections) {
  let out = source;
  const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  for (const { insertAt, trailers } of [...injections].sort((a, b) => b.insertAt - a.insertAt)) {
    const args = trailers.map((t) => `--trailer ${quote(t)}`).join(' ');
    out = `${out.slice(0, insertAt)} ${args}${out.slice(insertAt)}`;
  }
  return out;
}

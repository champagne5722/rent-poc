// 把一個 Bash 指令切成各個陳述，找出每個受檢查的操作（#372）。
// 為什麼：一個指令常含 cd、變數指定、heredoc 與多個 gh 操作。只看整串文字的第一個比對，會漏掉後面的操作。
// 不依賴 Claude Code。切不開時呼叫端退回整串比對。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BLOCK_LEADERS, BLOCK_OPENERS, HEREDOC, TooDeep, argsOf, commandName, expandWord, outputOf, pathOfWord, rawOf, readFileOnce, shellWords, skipDouble, skipHeredocBody, skipPrefix, skipSingle, stdinOf, stripQuoted, underDirMark } from './shell-text.mjs';

/**
 * 切成陳述。每個陳述是 { text, heredoc, pipedFrom, cut, end }。heredoc 是同一行 `<<` 帶的內文（沒有時是 null）。
 * pipedFrom 是管線的前一個陳述（沒有管線時是 null，#1270）。cut 是 true 時，這個陳述在沒有引號的 `$(` 被切斷。
 * end 是結束這個陳述的字元：`)`、`;`、`&`、`|`、`(`、換行（換行之後緊接 `)` 時算 `)`），輸入結束時是空字串（#1270 複查）。
 * 分隔符：; & | 換行 ( ) 與 $( 。引號、反斜線之後的字元、heredoc 內文不切。
 */
export function splitStatements(command) {
  const s = String(command);
  const stmts = [];
  const fresh = (pipedFrom = null) => ({ text: '', heredoc: null, pipedFrom, cut: false, end: '', inParen: false, depth: 0, pipeOut: false, background: false, begin: -1 });
  let cur = fresh();
  let line = []; // 這一行內的陳述，heredoc 內文給整行的陳述
  let pending = [];
  let paren = 0; // 還沒關的 ( 與 $( 的數量（#1364：陳述在子殼層、群組或命令替換裡時 inParen 是 true）
  const push = (end = '') => {
    if (!cur.text.trim()) {
      cur.begin = -1; // 分隔符不是陳述的開頭（#1304）
      return; // 空的陳述不留，管線的來源留給下一個（管線之後換行）
    }
    cur.end = end;
    cur.inParen = paren > 0;
    cur.depth = paren; // 括號的深度：子殼層與命令替換裡的 cd 離開括號就還原（#1304）
    stmts.push(cur);
    line.push(cur);
    cur = fresh();
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (cur.begin < 0 && cur.text.trim() === '' && !/\s/.test(c)) cur.begin = i; // 陳述在原文的開頭位置（#1304，改寫指令時用）
    if (c === '\\') {
      cur.text += s.slice(i, i + 2);
      i += 2;
    } else if (c === "'") {
      const j = skipSingle(s, i);
      cur.text += s.slice(i, j);
      i = j;
    } else if (c === '"') {
      let j;
      try {
        j = skipDouble(s, i);
      } catch (e) {
        if (!(e instanceof TooDeep)) throw e;
        j = s.length; // 巢狀太深：剩下的字留在這個陳述，讀內文時當作讀不到
      }
      cur.text += s.slice(i, j);
      i = j;
    } else if (c === '`') {
      const k = s.indexOf('`', i + 1);
      const j = k < 0 ? s.length : k + 1;
      cur.text += s.slice(i, j);
      i = j;
    } else if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      const m = s.slice(i).match(HEREDOC);
      if (m) {
        pending.push(m[2] ?? m[3] ?? m[4]);
        cur.text += m[0];
        i += m[0].length;
      } else {
        cur.text += '<<';
        i += 2;
      }
    } else if (c === '\n') {
      const last = stmts.length;
      push('\n');
      const ended = stmts.length > last ? stmts.at(-1) : null;
      i += 1;
      for (const tag of pending) {
        const { body, end } = skipHeredocBody(s, i, tag);
        for (const st of line) st.heredoc = st.heredoc === null ? body : `${st.heredoc}\n${body}`;
        i = end;
      }
      if (ended && /^\s*\)/.test(s.slice(i))) ended.end = ')'; // $(cat <<EOF … EOF 換行 ) 的收尾
      pending = [];
      line = [];
    } else if (c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
      // 前一個陳述是空的（例如括號群組）時，來源當成算不出來的指令
      const source = cur.text.trim() ? cur : { text: '', heredoc: null };
      push('|');
      if (source.text.trim()) source.pipeOut = true; // 管線兩邊都在子殼層執行，裡面的 cd 不影響後面（#1304）
      cur = fresh(source);
      i += 1;
    } else if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      const before = stmts.length;
      push(c);
      // 單獨的 &（不是 &&，也不是 2>&1、&> 的一部分）是背景執行：整個陳述在子殼層（#1304）
      if (c === '&' && stmts.length > before && s[i + 1] !== '&' && s[i - 1] !== '&' && s[i - 1] !== '>' && s[i - 1] !== '<' && s[i + 1] !== '>') stmts.at(-1).background = true;
      if (c === '(') paren += 1;
      else if (c === ')') paren = Math.max(0, paren - 1);
      i += 1;
    } else if (c === '$' && s[i + 1] === '(') {
      cur.cut = true;
      push();
      paren += 1;
      i += 2;
    } else {
      cur.text += c;
      i += 1;
    }
  }
  push();
  return stmts;
}

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=/;

/** 記下 `NAME=值`。值算不出來時記原樣，標成從頭就算不出來。for 與 read 指定的變數也算不出來。 */
function trackVars(words, st, vars, ctx) {
  const parted = skipPrefix(words.filter((w) => w.parts)); // do、then、{ 等前綴不影響指定（#1270 複查）
  const names = parted.map(rawOf);
  if (names[0] === 'for' || names[0] === 'read') {
    for (const n of names.slice(1)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) vars.delete(n);
    return;
  }
  const items = ['export', 'local', 'declare', 'readonly'].includes(names[0]) ? parted.slice(1) : parted;
  if (items.length === 0 || !items.every((w) => ASSIGN.test(rawOf(w)))) return;
  items.forEach((w, i) => {
    const name = rawOf(w).match(ASSIGN)[1];
    if (st.cut && i === items.length - 1) {
      vars.delete(name); // NAME=$(…) 的值在 $( 被切斷
      return;
    }
    const v = expandWord(w, ctx);
    const skip = name.length + 1;
    vars.set(name, { text: v.text.slice(skip), unknownAt: v.unknownAt < 0 ? -1 : v.unknownAt - skip });
  });
}

/** 記下這個陳述寫入的檔案。開頭就算不出來的內容記 null。 */
function trackWrites(words, written, ctx) {
  const store = (word, value, append) => {
    const { file } = pathOfWord(word, ctx);
    if (!append) {
      written.set(file, value);
      return;
    }
    // 附加：前面的內容在同一個指令寫過，或已經在磁碟上
    // 在資料夾記號底下、又沒有較晚的寫入時，附加前的內容不明
    const before = written.has(file) ? written.get(file) : underDirMark(file, written) ? null : readExisting(file, ctx);
    written.set(file, before === null || (value === null && before.trim() === '') ? null : before + (value ?? ''));
  };
  const plain = (r) => (r === null || (r.unknownAt >= 0 && r.text.slice(0, r.unknownAt).trim() === '') ? null : r.text);
  words.forEach((w, i) => {
    if ((w.op === '>' || w.op === '>>') && words[i + 1]?.parts) store(words[i + 1], plain(outputOf(words, ctx)), w.op === '>>');
  });
  const args = skipPrefix(argsOf(words), true);
  const name = commandName(args[0]);
  if (name === 'tee') {
    const append = args.some((w) => rawOf(w) === '-a');
    for (const w of args.slice(1)) if (!rawOf(w).startsWith('-')) store(w, plain(stdinOf(words, ctx)), append);
  }
  markRewritten(name, args.slice(1), written, ctx);
}

/** perl 的旗標是不是 -i（-pi、-i.bak）。-M、-I、-e 等會吃掉字的其餘部分，之後的 i 不算。 */
function perlInPlace(flag) {
  if (!/^-[^-]/.test(flag)) return false;
  for (const c of flag.slice(1)) {
    if (c === 'i') return true;
    if ('MmIdDVxCFeE'.includes(c)) return false;
  }
  return false;
}

/** 資料夾記號：先清掉底下較早的寫入記錄（它們已被蓋過），再記整個資料夾內容不明。 */
function markDir(written, marker) {
  for (const key of [...written.keys()]) if (key.startsWith(marker)) written.delete(key);
  written.set(marker, null);
}

const COPIERS = new Set(['cp', 'mv', 'ln', 'install', 'rsync']);
const isDirWord = (text, file) => /(?:^|\/)\.{0,2}$/.test(text) || (() => {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
})();

/**
 * cp、mv、ln、install、rsync 的目的地，以及 sed -i、perl -i 改的檔，內容不明，記 null（#1270 審查）。
 * 目的地是資料夾時，記資料夾底下同名的檔。mv 的來源也記 null，因為搬走之後就不在原處。
 */
function markRewritten(name, rest, written, ctx) {
  const positional = rest.filter((w) => !rawOf(w).startsWith('-'));
  if ((name === 'sed' && rest.some((w) => /^-[A-Za-z]*i/.test(rawOf(w)) || rawOf(w).startsWith('--in-place'))) || (name === 'perl' && rest.some((w) => perlInPlace(rawOf(w))))) {
    for (const w of positional) written.set(pathOfWord(w, ctx).file, null);
    return;
  }
  if (!COPIERS.has(name) || positional.length < 2) return;
  const dest = positional.at(-1);
  const sources = positional.slice(0, -1);
  const { file } = pathOfWord(dest, ctx);
  written.set(file, null);
  const destIsDir = isDirWord(rawOf(dest), file);
  if (destIsDir) for (const src of sources) written.set(path.join(file, path.basename(pathOfWord(src, ctx).file)), null);
  // 來源有資料夾時，目的地底下的檔案都內容不明：用結尾是 / 的記號（readTarget 比對前綴）
  // 帶遞迴旗標（-r、-R、-a、--recursive、--archive）時，來源不論存不存在都當資料夾
  const recursive = rest.some((w) => /^-[A-Za-z]*[rRa]/.test(rawOf(w)) && !rawOf(w).startsWith('--')) || rest.some((w) => ['--recursive', '--archive'].includes(rawOf(w)));
  const dirs = sources.filter((src) => recursive || isDirWord(rawOf(src), pathOfWord(src, ctx).file));
  if (dirs.length > 0) markDir(written, `${file.replace(/\/+$/, '')}/`);
  if (name === 'mv') {
    for (const src of sources) written.set(pathOfWord(src, ctx).file, null);
    for (const src of dirs) markDir(written, `${pathOfWord(src, ctx).file.replace(/\/+$/, '')}/`);
  }
}

const CLOSER_OF = { fi: ['if'], done: ['while', 'until', 'for', 'select'], esac: ['case'] };

/**
 * 條件與迴圈區塊（#1270 第三輪）：區塊裡不一定每個分支都會跑，所以結束（fi、done、esac）之後，
 * 區塊裡改過的變數與檔案都內容不明。同一個分支裡先改再讀仍照內容判斷。
 * 回傳這個陳述的開頭關鍵字讓區塊開始、換分支或結束的動作。
 */
function blockSignal(words) {
  const heads = [];
  for (const w of words) {
    if (!w.parts) break;
    const t = rawOf(w);
    if (BLOCK_OPENERS.has(t) || BLOCK_LEADERS.has(t)) heads.push(t);
    else break;
  }
  const first = words.find((w) => w.parts);
  return { opens: heads.filter((t) => BLOCK_OPENERS.has(t)), branch: heads.some((t) => t === 'else' || t === 'elif'), closer: first ? rawOf(first) : '' };
}

/** 兩份記錄之間，值不同或被刪掉的鍵。 */
const changedKeys = (before, after) => {
  const out = new Set();
  for (const [k, v] of after) if (!before.has(k) || before.get(k) !== v) out.add(k);
  for (const k of before.keys()) if (!after.has(k)) out.add(k);
  return out;
};

/** NAME=$( 在 $( 被切斷時的變數名稱（前綴照 skipPrefix，與 export 等宣告字）。不是這種陳述時回傳 null。 */
function cutAssignment(words) {
  const parted = skipPrefix(words.filter((w) => w.parts)).map(rawOf);
  if (['export', 'local', 'declare', 'readonly'].includes(parted[0])) parted.shift();
  return parted.length === 1 ? parted[0].match(/^([A-Za-z_][A-Za-z0-9_]*)=$/)?.[1] ?? null : null;
}

/** 附加之前的內容。檔案不存在或不是一般檔案時當作空的。 */
export function readExisting(file, ctx = {}) {
  return readFileOnce(file, ctx) ?? '';
}

/**
 * 找出每個受檢查的操作。classify(陳述文字) 回傳操作種類或 null。
 * 回傳 [{ kind, text, heredoc, cwd, written, vars, piped }]。
 * cwd：這個操作執行時的目錄，依前面的 cd 或 pushd 推算（參數含變數或 ~ 時不更新）。
 * written：同一個指令前面寫入的檔案（絕對路徑到內容），內文檔案讀得到時以它為準。
 *   heredoc、cat、echo、printf 寫的內容算得出來。其他指令寫的檔案記 null，代表內容不明（#1270）。
 * 呼叫端得傳入 written，把前面指令寫過的檔案帶進來（試跑用）。readFile 可注入。
 * vars：同一個指令前面指定的變數。piped：管線的前一個陳述。
 */
export function findOperations(command, classify, { cwd = process.cwd(), readFile, written = new Map() } = {}) {
  const ops = [];
  const vars = new Map();
  const cache = new Map(); // 同一個指令裡同一個檔只讀一次
  let dir = cwd;
  let dirKnown = true; // cd 的目標算不出來（變數、命令替換、cd -）時是 false，之後的操作標 cwdKnown: false（#1304）
  let assigning = null; // NAME=$( 被切斷時的變數名稱，值是下一個陳述的輸出
  const scopes = []; // 進入括號時的目錄，離開時還原
  let depthNow = 0;
  const frames = []; // 條件與迴圈區塊：每個區塊裡改過的變數與檔案
  const forget = (frame) => {
    for (const n of frame.vars) vars.delete(n);
    for (const f of frame.files) written.set(f, null);
  };
  let prevCut = false; // 前一個陳述在 $( 被切斷：這個陳述結尾的 ) 屬於那個 $( )，不是 case 的樣式
  for (const st of splitStatements(command)) {
    const text = st.text.trim();
    // 子殼層與命令替換（括號）裡的 cd 離開括號就還原（#1304）
    while (depthNow > st.depth) {
      ({ dir, dirKnown } = scopes.pop() ?? { dir, dirKnown });
      depthNow -= 1;
    }
    while (depthNow < st.depth) {
      scopes.push({ dir, dirKnown });
      depthNow += 1;
    }
    const signal = blockSignal(shellWords(text));
    const top = frames.at(-1);
    // case 區塊裡以 ) 結束的陳述是樣式（done)、fi) 也是）：換分支，不開不關區塊
    const isPattern = top?.kind === 'case' && st.end === ')' && !prevCut && signal.closer !== 'case';
    prevCut = st.cut;
    if (isPattern) forget(top);
    else {
      if (signal.branch && top) forget(top); // else、elif 的分支看不到前一個分支的值（先於同一行的 else if 開新區塊）
      for (const kind of signal.opens) frames.push({ kind, vars: new Set(), files: new Set() });
      if (CLOSER_OF[signal.closer]?.includes(frames.at(-1)?.kind)) {
        const frame = frames.pop();
        forget(frame);
        if (frames.length > 0) {
          for (const n of frame.vars) frames.at(-1).vars.add(n);
          for (const f of frame.files) frames.at(-1).files.add(f);
        }
      }
    }
    const varsBefore = frames.length > 0 ? new Map(vars) : null;
    const writtenBefore = frames.length > 0 ? new Map(written) : null;
    const ctx = { cwd: dir, readFile, written, vars, cache, heredoc: st.heredoc, piped: st.pipedFrom };
    const kind = classify(text, { heredoc: st.heredoc, piped: st.pipedFrom });
    if (kind) {
      ops.push({ kind, text, heredoc: st.heredoc, cwd: dir, cwdKnown: dirKnown, start: st.begin, written: new Map(written), vars: new Map(vars), cache, piped: st.pipedFrom });
      assigning = null;
      continue;
    }
    const words = shellWords(text);
    if (assigning) {
      // $( ) 裡只有一個陳述時，它的輸出才是值。`A | B`、`A; B` 只取到 A 的輸出，不是全文（#1270 複查）
      const out = st.end === ')' ? outputOf(words, ctx) : null;
      if (out) vars.set(assigning, { ...out, text: out.text.replace(/\n+$/, '') });
      assigning = null;
    }
    // cd、pushd、popd：目標算得出來就更新目錄；算不出來（變數、命令替換、`cd -`、`popd`）時記成不明（#1304）
    const cdArgs = skipPrefix(argsOf(words), true);
    const cdName = commandName(cdArgs[0]);
    if (cdName === 'cd' || cdName === 'pushd' || cdName === 'popd') {
      // 管線與背景執行的陳述在子殼層，裡面的 cd 不影響後面的目錄（#1304）
      if (st.pipeOut || st.pipedFrom || st.background) continue;
      const operands = cdArgs.slice(1).filter((w) => !['--', '-P', '-L', '-e', '-@'].includes(rawOf(w)));
      const target = operands[0];
      if (cdName === 'popd' || (cdName === 'pushd' && !target) || (target && rawOf(target) === '-')) dirKnown = false;
      else if (!target) dir = os.homedir(); // cd 不帶參數回家目錄
      else if (target.parts) {
        const resolved = pathOfWord(target, ctx);
        const expanded = expandWord(target, ctx).text;
        // 引號外的 * ? [ { 與 ~名稱 會被 shell 展開，算不出目錄
        const operandText = text.replace(/^(?:(?:then|else|elif|do|if|while|until|time|command|exec|env|nohup|sudo|\{|!)\s+)*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:cd|pushd)\b/, '');
        const expands = /[*?[{]|(?:^|\s)~[^/\s]/.test(stripQuoted(operandText));
        if (resolved.known && !expands && (dirKnown || /^[/~]/.test(expanded))) {
          dir = resolved.file;
          dirKnown = true;
        } else dirKnown = false;
      }
      continue;
    }
    trackVars(words, st, vars, ctx);
    trackWrites(words, written, ctx);
    if (st.cut) assigning = cutAssignment(words);
    if (frames.length > 0) {
      const frame = frames.at(-1);
      for (const n of changedKeys(varsBefore, vars)) frame.vars.add(n);
      for (const f of changedKeys(writtenBefore, written)) frame.files.add(f);
    }
  }
  return ops;
}

/**
 * findOperations 的安全版。切不開（丟錯）時，退回整串指令比對一次。
 * 整串比對的結果只有一個操作，heredoc 內文與前面的 cd 都不處理。
 * 呼叫端不再各自寫備案。
 */
export function findOperationsOrWhole(command, classify, { cwd = process.cwd(), readFile, written } = {}) {
  try {
    return findOperations(command, classify, { cwd, readFile, written });
  } catch {
    const kind = classify(command);
    return kind ? [wholeOperation(kind, command, cwd)] : [];
  }
}

/** 整串指令當作一個操作（備案與呼叫端補操作都用它，備案的寫法只有這一份）。 */
export function wholeOperation(kind, command, cwd = process.cwd()) {
  return { kind, text: command, heredoc: null, cwd, cwdKnown: true, start: 0, written: new Map(), vars: new Map(), piped: null };
}

// 讀 shell 指令的文字：引號、$( )、heredoc、變數與重導向（#1270，從 command-ops.mjs 搬出掃描的函式）。
// 用途：不執行指令，算出一個參數、標準輸入或寫檔的內容。算不出來時回傳 null 或標出從哪裡開始算不出來，不猜。
// 不依賴 Claude Code。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 巢狀的 $( ) 與雙引號超過這個深度時，當作讀不到（#1270 審查）。 */
export const MAX_DEPTH = 64;
export class TooDeep extends Error {}

/** 讀檔只讀開頭的位元組數。階段標記與依據段都在開頭。 */
export const READ_LIMIT = 256 * 1024;

/** 只讀一般檔案的開頭。裝置檔、具名管道、資料夾與讀不到的檔回傳 null。 */
export function readFileHead(file) {
  let fd;
  try {
    if (!fs.statSync(file).isFile()) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    if (!fs.fstatSync(fd).isFile()) return null;
    const buf = Buffer.alloc(READ_LIMIT);
    const n = fs.readSync(fd, buf, 0, READ_LIMIT, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * 讀檔，同一個指令裡同一個檔只讀一次（ctx.cache）。ctx.readFile 可注入，測試不碰真實檔案。讀不到回傳 null。
 */
export function readFileOnce(file, ctx = {}) {
  if (ctx.cache?.has(file)) return ctx.cache.get(file);
  let text = null;
  if (ctx.readFile) {
    try {
      text = String(ctx.readFile(file));
    } catch {
      text = null;
    }
  } else text = readFileHead(file);
  ctx.cache?.set(file, text);
  return text;
}

// heredoc 內文要略過，引號與 $( ) 內的分隔符不算分隔。
export const HEREDOC = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/;

export function skipSingle(s, i) {
  const j = s.indexOf("'", i + 1);
  return j < 0 ? s.length : j + 1;
}

/** 從 i（指向開頭的 "）找到對應的結尾引號之後的位置。引號內的 $( ) 一併跳過。 */
export function skipDouble(s, i, depth = 0) {
  if (depth > MAX_DEPTH) throw new TooDeep('巢狀太深');
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') j += 2;
    else if (c === '"') return j + 1;
    else if (c === '$' && s[j + 1] === '(') j = skipParen(s, j + 2, depth + 1);
    else if (c === '`') {
      const k = s.indexOf('`', j + 1);
      j = k < 0 ? s.length : k + 1;
    } else j += 1;
  }
  return s.length;
}

/** 從 `$(` 之後的位置找到對應的 `)` 之後的位置。處理巢狀引號與 heredoc。 */
export function skipParen(s, i, nest = 0) {
  if (nest > MAX_DEPTH) throw new TooDeep('巢狀太深');
  let depth = 1;
  let j = i;
  let tag = null;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') j += 2;
    else if (c === "'") j = skipSingle(s, j);
    else if (c === '"') j = skipDouble(s, j, nest + 1);
    else if (c === '<' && s[j + 1] === '<' && s[j + 2] !== '<') {
      const m = s.slice(j).match(HEREDOC);
      if (m) {
        tag = m[2] ?? m[3] ?? m[4];
        j += m[0].length;
      } else j += 2;
    } else if (c === '\n' && tag) {
      j = skipHeredocBody(s, j + 1, tag).end;
      tag = null;
    } else if (c === '(') {
      depth += 1;
      j += 1;
    } else if (c === ')') {
      depth -= 1;
      j += 1;
      if (depth === 0) return j;
    } else j += 1;
  }
  return s.length;
}

/** 從 i（下一行開頭）讀 heredoc 內文，直到只含結尾標記的那一行。回傳內文與結束位置。 */
export function skipHeredocBody(s, i, tag) {
  let j = i;
  const lines = [];
  while (j < s.length) {
    let k = s.indexOf('\n', j);
    if (k < 0) k = s.length;
    const line = s.slice(j, k);
    j = Math.min(k + 1, s.length);
    if (line.trim() === tag) return { body: lines.join('\n'), end: j };
    lines.push(line);
  }
  return { body: lines.join('\n'), end: s.length };
}


const VAR = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})/;

/** 讀 $ 開頭的一段。回傳 { part, end }，不是變數或 $( ) 時回傳 null。 */
function readDollar(s, i) {
  if (s[i + 1] === '(') {
    let end;
    try {
      end = skipParen(s, i + 2);
    } catch (e) {
      if (!(e instanceof TooDeep)) throw e;
      return { part: { raw: s.slice(i) }, end: s.length }; // 太深：剩下的字當作讀不到
    }
    return { part: { sub: s.slice(i + 2, end - 1), raw: s.slice(i, end) }, end };
  }
  const m = s.slice(i).match(VAR);
  if (m) return { part: { name: m[1] ?? m[2], raw: m[0] }, end: i + m[0].length };
  if (s[i + 1] === '{') {
    const k = s.indexOf('}', i);
    const end = k < 0 ? s.length : k + 1;
    return { part: { raw: s.slice(i, end) }, end };
  }
  if (/[0-9@*#?$!]/.test(s[i + 1] ?? '')) return { part: { raw: s.slice(i, i + 2) }, end: i + 2 };
  return null;
}

function readBacktick(s, i) {
  const k = s.indexOf('`', i + 1);
  const end = k < 0 ? s.length : k + 1;
  return { part: { raw: s.slice(i, end) }, end };
}

/** 雙引號或不加引號的 heredoc 裡的文字，切成固定的字與要展開的部分。 */
function expandable(s, escapes) {
  const parts = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '\n') i += 2;
    else if (c === '\\' && escapes.includes(s[i + 1])) {
      parts.push({ text: s[i + 1] });
      i += 2;
    } else {
      const r = c === '$' ? readDollar(s, i) : c === '`' ? readBacktick(s, i) : null;
      if (r) {
        parts.push(r.part);
        i = r.end;
      } else {
        parts.push({ text: c });
        i += 1;
      }
    }
  }
  return parts;
}

const ANSI = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };
const ansi = (t) => t.replace(/\\([ntr\\'"])/g, (_, c) => ANSI[c]);

/**
 * 把一個陳述切成字。每個字是 { parts }，重導向是 { op, tag?, quoted? }（op：<、<<、<<<、>、>>）。
 * parts 的每一項是 { text }（固定的字）、{ name, raw }（變數）、{ sub, raw }（$( )）或 { raw }（其他要展開的部分）。
 */
export function shellWords(statement) {
  const s = String(statement);
  const out = [];
  let cur = null;
  const add = (...parts) => (cur ??= { parts: [] }).parts.push(...parts);
  const flush = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      if (s[i + 1] !== '\n' && i + 1 < s.length) add({ text: s[i + 1] });
      i += 2;
    } else if (/\s/.test(c)) {
      flush();
      i += 1;
    } else if (c === "'") {
      const j = skipSingle(s, i);
      add({ text: s.slice(i + 1, s[j - 1] === "'" && j - 1 > i ? j - 1 : j) });
      i = j;
    } else if (c === '"') {
      let j;
      try {
        j = skipDouble(s, i);
      } catch (e) {
        if (!(e instanceof TooDeep)) throw e;
        add({ raw: s.slice(i) }); // 太深：剩下的字當作讀不到
        break;
      }
      add({ text: '' }, ...expandable(s.slice(i + 1, s[j - 1] === '"' && j - 1 > i ? j - 1 : j), '"\\$`'));
      i = j;
    } else if (c === '$' && s[i + 1] === "'") {
      let j = i + 2;
      while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1;
      add({ text: ansi(s.slice(i + 2, j)) });
      i = j + 1;
    } else if (c === '$' || c === '`') {
      const r = c === '$' ? readDollar(s, i) : readBacktick(s, i);
      add(r ? r.part : { text: c });
      i = r ? r.end : i + 1;
    } else if (c === '<' || c === '>') {
      // 2> 這類檔案代號只影響輸出的去處
      const fd = c === '>' && cur && /^\d$/.test(cur.parts.map((p) => p.text ?? 'x').join('')) ? cur.parts[0].text : null;
      if (fd !== null) cur = null;
      flush();
      if (s.startsWith('<<<', i)) {
        out.push({ op: '<<<' });
        i += 3;
      } else if (s.startsWith('<<', i)) {
        const m = s.slice(i).match(HEREDOC);
        out.push({ op: '<<', tag: m ? (m[2] ?? m[3] ?? m[4]) : null, quoted: Boolean(m && !m[4]) });
        i += m ? m[0].length : 2;
      } else {
        const op = s.startsWith('>>', i) ? '>>' : c;
        out.push(fd === null || fd === '1' ? { op } : { op: 'fd' });
        i += op.length;
      }
    } else {
      add({ text: c });
      i += 1;
    }
  }
  flush();
  return out;
}

/** 字的原樣（變數與 $( ) 不展開）。 */
export const rawOf = (word) => (word?.parts ?? []).map((p) => p.text ?? p.raw).join('');

/**
 * 展開的結果是 { text, unknownAt }。unknownAt 是第一個算不出來的部分在 text 的位置，全部算得出來時是 -1。
 * 算不出來的部分在 text 裡保留原樣。
 * ctx：{ cwd, readFile, vars: Map(名稱 -> 展開的結果), written: Map(絕對路徑 -> 內容或 null), heredoc, piped }。
 */
function expandParts(parts, ctx) {
  let text = '';
  let unknownAt = -1;
  for (const p of parts) {
    let v = null;
    if (p.text !== undefined) v = { text: p.text, unknownAt: -1 };
    else if (p.name !== undefined) v = varOf(p.name, ctx);
    else if (p.sub !== undefined) v = commandOutput(p.sub, ctx);
    if (v === null) v = { text: p.raw, unknownAt: 0 };
    else if (p.sub !== undefined) v = { ...v, text: v.text.replace(/\n+$/, '') };
    if (v.unknownAt >= 0 && unknownAt < 0) unknownAt = text.length + v.unknownAt;
    text += v.text;
  }
  return { text, unknownAt };
}
export const expandWord = (word, ctx) => expandParts(word.parts, ctx);

function varOf(name, ctx) {
  if (ctx.vars?.has(name)) return ctx.vars.get(name);
  if (name === 'HOME') return { text: os.homedir(), unknownAt: -1 };
  return null;
}

/** 一個路徑的字對應的絕對路徑。含算不出來的變數時，照原樣的字當路徑（同一個指令先寫後讀時對得上）。 */
export function pathOfWord(word, ctx) {
  const { text, unknownAt } = expandWord(word, ctx);
  return { file: path.resolve(ctx.cwd ?? process.cwd(), text.replace(/^~(?=\/|$)/, os.homedir())), known: unknownAt < 0 };
}

/**
 * 檔案是不是在資料夾記號（結尾是 /）底下：整個資料夾被複製或搬動過，底下的檔案內容不明。
 * 這個檔自己有較晚的寫入記錄時不算（資料夾記號設下的當下，會清掉底下比它早的記錄，見 command-ops 的 markDir）。
 */
export function underDirMark(file, written) {
  if (!written || written.has(file)) return false;
  for (const [key, value] of written) if (value === null && key.endsWith('/') && file.startsWith(key)) return true;
  return false;
}

/** 讀檔。同一個指令前面寫過的檔案以寫的內容為準。讀不到回傳 null。 */
export function readTarget({ file, known }, ctx) {
  if (underDirMark(file, ctx.written)) return null;
  if (ctx.written?.has(file)) {
    const text = ctx.written.get(file);
    return typeof text === 'string' ? { text, unknownAt: -1 } : null;
  }
  if (!known) return null;
  const text = readFileOnce(file, ctx);
  return text === null ? null : { text, unknownAt: -1 };
}

const joinAll = (list) => {
  if (list.some((x) => x === null)) return null;
  return list.reduce((a, b) => ({ text: a.text + b.text, unknownAt: a.unknownAt >= 0 ? a.unknownAt : b.unknownAt >= 0 ? a.text.length + b.unknownAt : -1 }), { text: '', unknownAt: -1 });
};

/** 標準輸入的內容。words 是這個陳述的字。讀不到回傳 null。 */
export function stdinOf(words, ctx) {
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const { op, quoted } = words[i];
    if (op === '<<<') return words[i + 1]?.parts ? expandWord(words[i + 1], ctx) : null;
    if (op === '<') return words[i + 1]?.parts ? readTarget(pathOfWord(words[i + 1], ctx), ctx) : null;
    if (op === '<<') {
      if (typeof ctx.heredoc !== 'string') return null;
      return quoted ? { text: ctx.heredoc, unknownAt: -1 } : expandParts(expandable(ctx.heredoc, '\\$`'), ctx);
    }
  }
  if (ctx.piped !== undefined && ctx.piped !== null) return statementOutput(ctx.piped, ctx);
  return typeof ctx.heredoc === 'string' ? { text: ctx.heredoc, unknownAt: -1 } : null;
}

// 指令名稱前面的字：複合指令的關鍵字、command、sudo 等。找 gh 與判斷寫檔、改檔、變數指定都用同一份（#1270 複查）。
// 區塊的開頭字與分支字（#1270 第四輪）：前綴清單只有這一份，findOperations 的區塊追蹤也用它
export const BLOCK_OPENERS = new Set(['if', 'while', 'until', 'for', 'select', 'case']);
export const BLOCK_LEADERS = new Set(['then', 'else', 'elif', 'do', '{', '!']);
export const PREFIX_WORDS = new Set([...BLOCK_LEADERS, 'if', 'while', 'until', 'time', 'command', 'exec', 'env', 'nohup', 'sudo']);
export const ASSIGN_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** 略過開頭的前綴字。withAssignments 為 true 時，開頭的 NAME=值 也略過（指令名稱之前的環境變數）。 */
export function skipPrefix(args, withAssignments = false) {
  let i = 0;
  while (i < args.length && (PREFIX_WORDS.has(rawOf(args[i])) || (withAssignments && ASSIGN_WORD.test(rawOf(args[i]))))) i += 1;
  return args.slice(i);
}

/** 指令名稱，取路徑的最後一段（/bin/cp 與 cp 相同）。 */
export const commandName = (word) => (word ? rawOf(word).replace(/^.*\//, '') : '');

/** 去掉重導向與它的目標，只留指令與參數。 */
export function argsOf(words) {
  const args = [];
  for (let i = 0; i < words.length; i += 1) {
    if (!words[i].op) args.push(words[i]);
    else if (words[i].op !== '<<' && words[i + 1]?.parts) i += 1;
  }
  return args;
}

/** cat、echo、printf 的輸出。其他指令一律算不出來，回傳 null。 */
export function outputOf(words, ctx) {
  const args = skipPrefix(argsOf(words), true);
  const name = commandName(args[0]);
  const rest = args.slice(1);
  if (name === '' && words[0]?.op === '<') return stdinOf(words, ctx); // $(< 檔案)
  if (name === 'cat') {
    const files = rest.filter((w) => !/^-./.test(rawOf(w)));
    if (files.length === 0) return stdinOf(words, ctx);
    return joinAll(files.map((w) => (rawOf(w) === '-' ? stdinOf(words, ctx) : readTarget(pathOfWord(w, ctx), ctx))));
  }
  const values = rest.map((w) => expandWord(w, ctx));
  if (name === 'echo') {
    let k = 0;
    while (/^-[neE]+$/.test(values[k]?.text ?? '')) k += 1;
    const body = joinAll(values.slice(k).flatMap((v, i) => (i === 0 ? [v] : [{ text: ' ', unknownAt: -1 }, v])));
    return { ...body, text: `${body.text}\n` };
  }
  if (name === 'printf' && values.length > 0) {
    const fmt = values[0];
    if (fmt.unknownAt >= 0) return fmt;
    const queue = values.slice(1);
    const out = [];
    // 格式重複套用到參數用完；格式沒有取用參數時只套一次（%% 是字面的 %，不取參數）
    for (;;) {
      let used = 0;
      for (const piece of ansi(fmt.text).split(/(%%|%[sb])/)) {
        if (piece === '%s' || piece === '%b') {
          used += 1;
          out.push(queue.shift() ?? { text: '', unknownAt: -1 });
        } else if (/%[^%]/.test(piece)) return null;
        else out.push({ text: piece === '%%' ? '%' : piece, unknownAt: -1 });
      }
      if (used === 0 || queue.length === 0) break;
    }
    return joinAll(out);
  }
  return null;
}

/** 管線前一個陳述的輸出。 */
const statementOutput = (st, ctx) => outputOf(shellWords(st.text), { ...ctx, heredoc: st.heredoc ?? null, piped: st.pipedFrom ?? null });

/** `$( )` 裡單一指令的輸出。含多個指令時算不出來。 */
function commandOutput(inner, ctx) {
  let text = inner;
  let heredoc = null;
  const nl = inner.indexOf('\n');
  const m = inner.match(/<<-?\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/);
  if (m && nl > m.index) {
    const { body, end } = skipHeredocBody(inner, nl + 1, m[1] ?? m[2] ?? m[3]);
    if (inner.slice(end).trim()) return null;
    text = inner.slice(0, nl);
    heredoc = body;
  }
  // 引號外有分隔符或換行：不只一個指令
  if (/[;&|()\n]/.test(text.trim().replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, ''))) return null;
  return outputOf(shellWords(text), { ...ctx, heredoc, piped: null });
}

/** 去掉引號、命令替換與反斜線之後的字元，只留引號外的字。判斷引號外有沒有萬用字元用（#1304）。 */
export function stripQuoted(text) {
  const s = String(text);
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    try {
      if (c === '\\') i += 2;
      else if (c === "'") i = skipSingle(s, i);
      else if (c === '"') i = skipDouble(s, i);
      else if (c === '$' && s[i + 1] === '(') i = skipParen(s, i + 2);
      else if (c === '`') {
        const k = s.indexOf('`', i + 1);
        i = k < 0 ? s.length : k + 1;
      } else {
        out += c;
        i += 1;
      }
    } catch (e) {
      if (!(e instanceof TooDeep)) throw e;
      break;
    }
  }
  return out;
}

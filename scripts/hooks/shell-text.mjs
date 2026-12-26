// 讀 shell 指令的文字：引號、$( ) 與 heredoc（#1270）。不執行指令，也不展開變數。guard-process-list.mjs 用它切開命令。

/** 巢狀的 $( ) 與雙引號超過這個深度時，當作讀不到（#1270 審查）。 */
const MAX_DEPTH = 64;
class TooDeep extends Error {}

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

export const BLOCK_LEADERS = new Set(['then', 'else', 'elif', 'do', '{', '!']);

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

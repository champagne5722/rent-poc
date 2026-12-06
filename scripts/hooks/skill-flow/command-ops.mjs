// 把一個 Bash 指令切成各個陳述，找出每個受檢查的操作（#372）。
// 為什麼：一個指令常含 cd、變數指定、heredoc 與多個 gh 操作。只看整串文字的第一個比對，會漏掉後面的操作。
// 不依賴 Claude Code。切不開時呼叫端退回整串比對。
import path from 'node:path';

// heredoc 內文要略過，引號與 $( ) 內的分隔符不算分隔。
const HEREDOC = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/;

function skipSingle(s, i) {
  const j = s.indexOf("'", i + 1);
  return j < 0 ? s.length : j + 1;
}

/** 從 i（指向開頭的 "）找到對應的結尾引號之後的位置。引號內的 $( ) 一併跳過。 */
function skipDouble(s, i) {
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') j += 2;
    else if (c === '"') return j + 1;
    else if (c === '$' && s[j + 1] === '(') j = skipParen(s, j + 2);
    else if (c === '`') {
      const k = s.indexOf('`', j + 1);
      j = k < 0 ? s.length : k + 1;
    } else j += 1;
  }
  return s.length;
}

/** 從 `$(` 之後的位置找到對應的 `)` 之後的位置。處理巢狀引號與 heredoc。 */
function skipParen(s, i) {
  let depth = 1;
  let j = i;
  let tag = null;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') j += 2;
    else if (c === "'") j = skipSingle(s, j);
    else if (c === '"') j = skipDouble(s, j);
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
function skipHeredocBody(s, i, tag) {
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

/**
 * 切成陳述。每個陳述是 { text, heredoc }。heredoc 是同一行 `<<` 帶的內文（沒有時是 null）。
 * 分隔符：; & | 換行 ( ) 與 $( 。引號、反斜線之後的字元、heredoc 內文不切。
 */
export function splitStatements(command) {
  const s = String(command);
  const stmts = [];
  let cur = { text: '', heredoc: null };
  let line = []; // 這一行內的陳述，heredoc 內文給整行的陳述
  let pending = [];
  const push = () => {
    if (cur.text.trim()) {
      stmts.push(cur);
      line.push(cur);
    }
    cur = { text: '', heredoc: null };
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      cur.text += s.slice(i, i + 2);
      i += 2;
    } else if (c === "'") {
      const j = skipSingle(s, i);
      cur.text += s.slice(i, j);
      i = j;
    } else if (c === '"') {
      const j = skipDouble(s, i);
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
      push();
      i += 1;
      for (const tag of pending) {
        const { body, end } = skipHeredocBody(s, i, tag);
        for (const st of line) st.heredoc = st.heredoc === null ? body : `${st.heredoc}\n${body}`;
        i = end;
      }
      pending = [];
      line = [];
    } else if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      push();
      i += 1;
    } else if (c === '$' && s[i + 1] === '(') {
      push();
      i += 2;
    } else {
      cur.text += c;
      i += 1;
    }
  }
  push();
  return stmts;
}

const unquote = (t) => t.replace(/^["']|["']$/g, '');

/**
 * 找出每個受檢查的操作。classify(陳述文字) 回傳操作種類或 null。
 * 回傳 [{ kind, text, heredoc, cwd, written }]。
 * cwd：這個操作執行時的目錄，依前面的 cd 或 pushd 推算（參數含變數或 ~ 時不更新）。
 * written：同一個指令前面用 heredoc 寫入的檔案（絕對路徑到內容），內文檔案讀得到時以它為準。
 */
export function findOperations(command, classify, { cwd = process.cwd() } = {}) {
  const ops = [];
  const written = new Map();
  let dir = cwd;
  for (const st of splitStatements(command)) {
    const text = st.text.trim();
    const cd = text.match(/^(?:cd|pushd)\s+("[^"]*"|'[^']*'|[^\s]+)/);
    if (cd) {
      const arg = unquote(cd[1]);
      if (!/[$~`]/.test(arg)) dir = path.resolve(dir, arg);
      continue;
    }
    if (st.heredoc !== null) {
      const w = text.match(/^(?:cat|tee)\b[^<]*?(?:>>?\s*|\btee\s+(?:-a\s+)?)("[^"]+"|'[^']+'|[^\s<]+)/);
      if (w) written.set(path.resolve(dir, unquote(w[1])), st.heredoc);
    }
    const kind = classify(text);
    if (kind) ops.push({ kind, text, heredoc: st.heredoc, cwd: dir, written });
  }
  return ops;
}

/**
 * findOperations 的安全版。切不開（丟錯）時，退回整串指令比對一次。
 * 整串比對的結果只有一個操作，heredoc 內文與前面的 cd 都不處理。
 * 呼叫端不再各自寫備案。
 */
export function findOperationsOrWhole(command, classify, { cwd = process.cwd() } = {}) {
  try {
    return findOperations(command, classify, { cwd });
  } catch {
    const kind = classify(command);
    return kind ? [{ kind, text: command, heredoc: null, cwd, written: new Map() }] : [];
  }
}

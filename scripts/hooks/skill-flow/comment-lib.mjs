// 留言的辨認（#1270）：哪些指令會送出留言、留言的內文是什麼、內文是不是某個階段的留言。
// 判斷「是不是階段留言」只有這裡的 startsWithMarker。其他檢查都呼叫它，不各自比對標記。
// 不依賴 Claude Code，也不執行指令。
import { splitStatements } from './command-ops.mjs';
import { argsOf, expandWord, pathOfWord, rawOf, readTarget, shellWords, stdinOf } from './shell-text.mjs';

export const FINAL_MARKER = '【定案】';
export const RETRO_MARKER = '【回顧】';
export const AUDIT_MARK = '【決定查核】';
export const WRONG_AUDIT_MARK = '【查核】';

// ---------- 階段標記 ----------

// 開頭的排版：空白、標題符號、引用符號、粗體與斜體。清單符號（後面接空白的 * 與 -）不算。
const DECORATION = /^(?:[\s#>]|\*(?!\s)|_(?!\s))+/;

/** 去掉留言開頭的排版符號。 */
export const stripDecoration = (body) => String(body).replace(DECORATION, '');

/** 略過標記（【略過：<階段>】）列出的階段。不是略過標記時回傳 null。 */
export function skipTargets(body) {
  if (!startsWithMarker(body, '【略過')) return null;
  const m = stripDecoration(body).match(/^【略過[:：]\s*([^】]+)】/);
  return m ? m[1].split(/[、,，\s]+/).filter(Boolean) : null;
}

/** 留言是不是以這個標記開頭。標記前面得有標題符號、粗體或引用符號。標記在句子中間、引號或反引號裡時不算。 */
export const startsWithMarker = (body, marker) => typeof body === 'string' && stripDecoration(body).startsWith(marker);

// ---------- 送出留言的指令 ----------

const PREFIX_WORDS = new Set(['do', 'then', 'else', 'if', 'while', 'until', '!', '{', 'time', 'command', 'exec', 'env', 'nohup']);
const API_VALUE_FLAGS = new Set(['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview']);
const REPO = '^/?repos/[^/]+/[^/]+';
// [端點, 編輯既有留言時的留言編號在第幾組]
const API_COMMENTS = [
  [new RegExp(`${REPO}/issues/[^/]+/comments$`), 0],
  [new RegExp(`${REPO}/issues/comments/([^/]+)$`), 1],
  [new RegExp(`${REPO}/pulls/[^/]+/(?:comments|reviews)$`), 0],
  [new RegExp(`${REPO}/pulls/[^/]+/comments/[^/]+/replies$`), 0],
  [new RegExp(`${REPO}/pulls/comments/([^/]+)$`), 1],
  [new RegExp(`${REPO}/pulls/[^/]+/reviews/([^/]+)(?:/events)?$`), 1],
];

/** 指令是 gh 時，回傳 gh 之後的參數（字的陣列）。不是時回傳 null。 */
function ghArgs(text) {
  if (!/\bgh\b/.test(text)) return null;
  const args = argsOf(shellWords(text));
  let i = 0;
  while (i < args.length && (PREFIX_WORDS.has(rawOf(args[i])) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawOf(args[i])))) i += 1;
  return args[i] && /^(?:.*\/)?gh$/.test(rawOf(args[i])) ? args.slice(i + 1) : null;
}

/** 前兩個子指令，例如 ['issue', 'comment']。 */
function subcommand(args) {
  const out = [];
  for (let i = 0; i < args.length && out.length < 2; i += 1) {
    const t = rawOf(args[i]);
    if (t === '-R' || t === '--repo') i += 1;
    else if (!t.startsWith('-')) out.push(t);
  }
  return out;
}

/** `gh api` 的端點、方法與是否帶欄位。 */
function apiCall(args) {
  let endpoint = null;
  let method = null;
  let writes = false;
  for (let i = args.findIndex((w) => rawOf(w) === 'api') + 1; i < args.length; i += 1) {
    const t = rawOf(args[i]);
    const next = args[i + 1] ? rawOf(args[i + 1]) : '';
    const m = t.match(/^(?:-X=?|--method=)(.+)$/);
    if (m) method = m[1];
    else if (t === '-X' || t === '--method') method = next;
    if (/^(?:-[fF]|--(?:raw-)?field|--input)(?:$|=)|^-[fF]./.test(t)) writes = true;
    if (API_VALUE_FLAGS.has(t)) i += 1;
    else if (!t.startsWith('-')) endpoint ??= t.replace(/^https:\/\/api\.github\.com/, '').replace(/\?.*$/, '');
  }
  return { endpoint: endpoint ?? '', method: (method ?? (writes ? 'POST' : 'GET')).toUpperCase() };
}

/**
 * 一個陳述會不會送出或編輯留言。會時回傳 { via, commentId }，不會時回傳 null。
 * via：'issue'（gh issue comment）、'pr'（gh pr comment）、'review'（gh pr review）、'api'。
 * commentId：用 gh api 編輯既有留言時的留言編號，其他情況是 null。
 * 讀取與刪除留言不算。限制：GraphQL、`bash -c "…"` 與雙引號裡的 $( ) 看不到。
 */
export function commentOperation(text) {
  const args = ghArgs(String(text));
  if (!args) return null;
  const [group, action] = subcommand(args);
  const has = (...flags) => args.some((w) => flags.includes(rawOf(w)));
  if (group === 'api') {
    const { endpoint, method } = apiCall(args);
    if (!['POST', 'PATCH', 'PUT'].includes(method)) return null;
    for (const [re, group1] of API_COMMENTS) {
      const m = endpoint.match(re);
      if (m) return { via: 'api', commentId: group1 && /^\d+$/.test(m[group1]) ? m[group1] : null };
    }
    return null;
  }
  const via = { 'issue comment': 'issue', 'pr comment': 'pr', 'pr review': 'review' }[`${group} ${action}`];
  return via && !has('--delete-last', '--help', '-h') ? { via, commentId: null } : null;
}

/** 沒有寫內文，改用瀏覽器（--web、-w）、編輯器（--editor、-e）寫，或只有 --edit-last：內文由人在別處打，指令裡沒有。 */
export function interactiveWithoutBody(text) {
  const args = ghArgs(String(text));
  if (!args || !commentOperation(text)) return false;
  const flags = args.map(rawOf);
  if (flags.some((f) => /^(?:--body|-[acr]*b|--body-file|-[acr]*F)(?:=|$)/.test(f))) return false;
  return flags.some((f) => ['--web', '-w', '--editor', '-e', '--edit-last'].includes(f));
}

/** 指令開頭是 gh 時為 true（呼叫端用它找出送出內文的那個陳述）。 */
export const isGhStatement = (text) => ghArgs(String(text)) !== null;

/** 整個指令裡有沒有任何一個陳述送出留言。 */
export const hasCommentOperation = (command) => splitStatements(command).some((st) => commentOperation(st.text) !== null);

// ---------- 內文 ----------

/** 找出內文的來源：{ word }（直接寫）、{ file }、{ stdin }、{ json: 來源 }，沒有寫內文時回傳 null。重複時取最後一個。 */
function bodySource(args, flags) {
  const isApi = subcommand(args)[0] === 'api';
  let found = null;
  const fromPath = (word) => (rawOf(word) === '-' || rawOf(word) === '/dev/stdin' ? { stdin: true } : { file: word });
  const cutHead = (word, n) => {
    // 去掉字開頭的 n 個固定字元（旗標名稱或 body=）
    const parts = [...word.parts];
    let left = n;
    while (left > 0 && parts.length > 0) {
      const t = parts[0].text ?? '';
      if (t.length <= left) {
        left -= t.length;
        parts.shift();
        if (parts.length === 0) break;
      } else {
        parts[0] = { text: t.slice(left) };
        left = 0;
      }
    }
    return { parts };
  };
  for (let i = 0; i < args.length; i += 1) {
    const t = rawOf(args[i]);
    const take = (re) => {
      // 旗標的值：同一個字（--x=值、-x值）或下一個字
      const m = t.match(re);
      if (!m) return null;
      if (m[0].length < t.length) return cutHead(args[i], m[0].length);
      return m[0].endsWith('=') ? { parts: [] } : (args[(i += 1)] ?? null);
    };
    if (isApi) {
      const input = take(/^--input(?:=|$)/);
      if (input) return { json: fromPath(input) };
      const typed = /^(?:-F|--field)/.test(t);
      const field = take(/^(?:-[fF]=?|--(?:raw-)?field(?:=|$))/);
      if (!field || !rawOf(field).startsWith('body=')) continue;
      const value = cutHead(field, 5);
      found = typed && rawOf(value).startsWith('@') ? fromPath(cutHead(value, 1)) : { word: value };
      continue;
    }
    const inline = take(flags.inline);
    if (inline) {
      found = { word: inline };
      continue;
    }
    const file = flags.file ? take(flags.file) : null;
    if (file) found = fromPath(file);
  }
  return found;
}

const BODY_FLAGS = { inline: /^(?:--body(?:=|$)|-[acr]*b=?)/, file: /^(?:--body-file(?:=|$)|-[acr]*F=?)/ };
const CLOSE_FLAGS = { inline: /^(?:--comment(?:=|$)|-c=?)/, file: null };

/** 開頭算得出來嗎：排版符號之後，第一個算不出來的部分之前必須有字，而且不是還沒寫完的標記。 */
function headIsKnown({ text, unknownAt }) {
  if (unknownAt < 0) return true;
  const known = stripDecoration(text.slice(0, unknownAt));
  return known !== '' && !/^【[^】]*$/.test(known);
}

/**
 * 一個操作送出的內文全文。op 是 findOperations 的一筆：{ text, heredoc, cwd, written, vars, piped }。
 * 開頭讀不到（變數、檔案不存在、其他指令的輸出、不是 JSON 的 --input）時回傳 null。
 * 內文中間的變數保留原樣。gh pr review 與 gh api 沒有帶內文時，回傳空字串：那次操作沒有本文。
 */
export function operationBody(op, { readFile } = {}) {
  const words = shellWords(op.text);
  const ctx = { cwd: op.cwd ?? process.cwd(), readFile, written: op.written, vars: op.vars, cache: op.cache, heredoc: op.heredoc ?? null, piped: op.piped ?? null };
  const args = ghArgs(op.text) ?? argsOf(words);
  const [group, action] = subcommand(args);
  const source = bodySource(args, action === 'close' ? CLOSE_FLAGS : BODY_FLAGS);
  if (source === null) return (group === 'api' || action === 'review') && !interactiveWithoutBody(op.text) ? '' : null;
  const read = (s) => (s.word ? expandWord(s.word, ctx) : s.stdin ? stdinOf(words, ctx) : readTarget(pathOfWord(s.file, ctx), ctx));
  let value = read(source.json ?? source);
  if (value !== null && source.json) {
    try {
      const body = JSON.parse(value.text)?.body;
      // JSON 裡有算不出來的部分時，內文以變數或 $( ) 開頭才算讀不到
      const text = typeof body === 'string' ? body : '';
      const at = value.unknownAt < 0 ? -1 : text.search(/\$[\w{(]|`/);
      value = { text, unknownAt: at };
    } catch {
      value = null;
    }
  }
  return value === null || !headIsKnown(value) ? null : value.text;
}

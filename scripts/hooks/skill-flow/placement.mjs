// 陳述的位置追蹤（#1413，只給 S2-05 開票檢查用）。
// 為什麼：開票本文讀不到時，要看這個 gh issue create 在不在函式、大括號、迴圈、條件、case 的區塊裡（在區塊裡就擋，最外層放行）。
// 提交檢查（commit-ops.mjs）有自己的判斷，這張票不動它；這個模組不依賴它。
// 做法：陳述依原文順序餵進來，追蹤還沒關的區塊深度。一個陳述開幾層就加幾層，關閉字（fi、done、esac、}）減一層。
// 略過的前綴只有一份規則：`!`、`time`（後面可接 `-p`）、環境變數指定（NAME=值）。
// then、else、elif、do 是區塊裡的分支字，出現在陳述開頭表示這個陳述在區塊裡。
// 括號與命令替換（$( )）不算區塊，由呼叫端自己看。不依賴 Claude Code。
import { ASSIGN_WORD, rawOf, shellWords } from './shell-text.mjs';

const LEADERS = new Set(['then', 'else', 'elif', 'do']);
const CLOSERS = new Set(['fi', 'done', 'esac', '}']);
const NEST_AND_CONTINUE = new Set(['if', 'while', 'until', '{']); // 開一層，後面還可以接指令
const NEST_AND_STOP = new Set(['for', 'case', 'select']); // 開一層，後面是它的參數

/** 陳述文字切成字（只留字，不留重新導向）。每個字 { raw }。切不開時回傳空陣列。 */
export function wordsOfStatement(text) {
  try {
    return shellWords(text).filter((w) => w.parts).map((w) => ({ raw: rawOf(w) }));
  } catch {
    return [];
  }
}

/**
 * 一個陳述開幾層區塊。回傳 { n, header, leader }。
 * 從開頭依序看：分支字（then、else、elif、do）記 leader；前綴（`!`、`time`、`time -p`、環境變數指定）略過；
 * if、while、until、{ 各開一層，後面可以再接；for、case、select 開一層，後面是參數，停止；
 * function 開一層，名稱略過，名稱後面的 { 屬於它不另算；括號把 { 切到下一個陳述（`function f() {`）時 header 是 true，
 * 下一個陳述開頭的 { 不另算（skipBrace）。
 */
function scan(words, skipBrace) {
  let n = 0;
  let skip = skipBrace;
  let header = false;
  let leader = false;
  for (let i = 0; i < words.length; i += 1) {
    const raw = words[i].raw;
    if (LEADERS.has(raw)) leader = true;
    else if (raw === '!' || ASSIGN_WORD.test(raw)) continue;
    else if (raw === 'time') {
      if (words[i + 1]?.raw === '-p') i += 1;
    } else if (raw === '{') {
      if (skip) skip = false;
      else n += 1;
    } else if (NEST_AND_CONTINUE.has(raw)) n += 1;
    else if (NEST_AND_STOP.has(raw)) return { n: n + 1, header, leader };
    else if (raw === 'function') {
      n += 1;
      i += 1; // 函式名稱
      if (words[i + 1]?.raw === '{') i += 1; // 名稱後面的 { 屬於這個函式
      else header = true;
    } else return { n, header, leader };
  }
  return { n, header, leader };
}

/**
 * 位置追蹤器。陳述必須依原文順序，每個陳述呼叫一次 place，再呼叫 after。
 * place 回傳 { opens, leader, inCompound }：inCompound 是 true 表示這個陳述在還沒關的區塊裡，或自己開了區塊、或以分支字開頭。
 */
export function createPlacementTracker() {
  let depth = 0;
  let pendingFunction = false;
  return {
    place(words) {
      const closer = CLOSERS.has(words[0]?.raw);
      const found = closer ? { n: 0, header: false, leader: false } : scan(words, pendingFunction);
      pendingFunction = found.header;
      if (closer) depth = Math.max(0, depth - 1);
      return { opens: found.n, leader: found.leader, inCompound: depth > 0 || found.n > 0 || found.leader };
    },
    after(placed) {
      depth += placed.opens;
    },
  };
}

/**
 * 一個陳述的字（只有原樣文字）裡，第一個指令字的位置。略過：分支字（then、else、elif、do）、`!`、`time`（後面可接 `-p`）、
 * 環境變數指定、if、while、until、{，以及 `function 名稱 {`（可接好幾層）。和 place 用同一份前綴規則，所以辨識與位置不會各說各話。
 * 後面是 for、case、select 的參數時，沒有指令，回傳 raws.length。
 */
export function commandStart(raws) {
  let i = 0;
  while (i < raws.length) {
    const raw = raws[i];
    if (LEADERS.has(raw) || raw === '!' || ASSIGN_WORD.test(raw) || NEST_AND_CONTINUE.has(raw)) i += 1;
    else if (raw === 'time') i += raws[i + 1] === '-p' ? 2 : 1;
    else if (raw === 'function') {
      const open = raws.indexOf('{', i + 1);
      if (open < 0) return raws.length;
      i = open + 1;
    } else if (NEST_AND_STOP.has(raw)) return raws.length;
    else break;
  }
  return i;
}

/** 陳述文字開頭的前綴（同一份規則）去掉之後的文字。環境變數指定留著（讀本文時要用）。 */
export function stripLeadingText(text) {
  const lead = String(text).match(/^(?:\s*(?:then|else|elif|do|!|\{|if|while|until|time(?:\s+-p)?)(?=\s))*/)[0];
  let rest = String(text).slice(lead.length);
  for (;;) {
    const m = rest.match(/^\s*function\s+\S+\s*\{\s*/);
    if (!m) break;
    rest = rest.slice(m[0].length).replace(/^(?:\s*(?:then|else|elif|do|!|\{|if|while|until|time(?:\s+-p)?)(?=\s))*/, '');
  }
  return rest.replace(/^\s+/, '');
}

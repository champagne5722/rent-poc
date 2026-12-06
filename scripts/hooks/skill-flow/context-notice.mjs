// R-06（#676，規格 #658）：對話的 context 超過 15 萬 token 時，在階段的邊界提示主控開新對話。
// 這是提示，不是檢查。它不擋下任何操作，所以沒有「擋下」的狀態，也沒有試跑。
// context 總量取自對話紀錄檔（事件的 transcript_path）：最後一筆主對話 assistant 項目的 usage，
// input_tokens、cache_creation_input_tokens、cache_read_input_tokens 三項相加。
// 由 checkpoint-gate.mjs 呼叫。判斷紀錄用 runCheck 寫，欄位 check 是 R-06。
import fs from 'node:fs';
import { runCheck } from './check-lib.mjs';
import { commentBodyHead, detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';

export const CONTEXT_LIMIT = 150000;
const CHECK_ID = 'R-06';
const TAIL_BYTES = 2 * 1024 * 1024;
const FINAL_MARKER = '【定案】';
const TICKETS_DONE_MARKER = '拆票完成';
const BOUNDARY_NAMES = {
  'comment-final': '送出定案留言',
  close: '關票',
  'tickets-done': '拆票完成',
  pr: '開 PR',
  merge: '合併 PR',
};

/** 一次工具呼叫落在哪幾種階段的邊界。沒有時回傳空陣列。建立規格 issue 不算邊界。 */
export function detectBoundaries(event) {
  const command = event?.tool_input?.command;
  if (event?.tool_name !== 'Bash' || typeof command !== 'string') return [];
  const cwd = event.cwd || process.cwd();
  let ops;
  try {
    ops = findOperations(command, detectCheckpoint, { cwd });
  } catch {
    const kind = detectCheckpoint(command);
    ops = kind ? [{ kind, text: command, heredoc: null, cwd, written: new Map() }] : [];
  }
  const found = [];
  for (const op of ops) {
    if (op.kind === 'close' || op.kind === 'pr' || op.kind === 'merge') found.push(op.kind);
    else if (op.kind === 'comment') {
      const head = commentBodyHead(op.text, { cwd: op.cwd, heredoc: op.heredoc, written: op.written });
      if (typeof head !== 'string') continue;
      if (head.startsWith(FINAL_MARKER)) found.push('comment-final');
      else if (head.startsWith(TICKETS_DONE_MARKER)) found.push('tickets-done');
    }
  }
  return [...new Set(found)];
}

/**
 * 對話目前的 context 總量（token）。讀不到時回傳 null。
 * 子代理自己的項目（isSidechain）不算。總量以最後一筆有 usage 的主對話 assistant 項目為準。
 */
export function contextTokens(transcriptPath) {
  if (typeof transcriptPath !== 'string' || transcriptPath === '') return null;
  let fd;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // 第一行可能被截斷
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"usage"')) continue;
      let entry;
      try {
        entry = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      const u = entry?.message?.usage;
      if (entry?.type !== 'assistant' || entry.isSidechain === true || !u) continue;
      const parts = [u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens].map((n) => (Number.isFinite(n) ? n : 0));
      return parts[0] + parts[1] + parts[2];
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function noticeMessage(tokens, boundaries) {
  const names = boundaries.map((b) => BOUNDARY_NAMES[b]).join('、');
  return [
    `對話長度提示：這個對話的 context 目前約 ${tokens} token，上限是 ${CONTEXT_LIMIT} token。`,
    `現在是階段的邊界（${names}）。在這個邊界結束對話。下一個對話從地圖與票重新讀起。`,
    '這個提示不擋下任何操作。這個操作照常執行，執行完之後，回覆必須寫出「該開新對話」與下一個指令。',
  ].join('\n');
}

/**
 * 在邊界且超過上限時回傳 { boundary, tokens, message, action }，其他情況回傳 null。
 * 不在邊界、讀不到總量、沒超過上限時，不留紀錄。超過上限時留一筆判斷紀錄（check: R-06，reason: over-limit）。
 * action 只會是 warn，R-06 沒有擋下的狀態。
 */
export async function contextNotice(event, map, { env = process.env } = {}) {
  const boundaries = detectBoundaries(event);
  if (boundaries.length === 0) return null;
  const tokens = contextTokens(event?.transcript_path);
  // 讀不到或沒超過上限時不提示，也不留紀錄：既有閘門的紀錄筆數不因此改變
  if (tokens === null || tokens <= CONTEXT_LIMIT) return null;
  const check = { id: CHECK_ID, evaluate: () => ({ violation: true, reason: 'over-limit', message: noticeMessage(tokens, boundaries) }) };
  // 登記成 block 也不擋下：提示固定當成 log-only 判斷
  const result = await runCheck(check, event, { ...map, checks: { ...(map?.checks ?? {}), [CHECK_ID]: { status: 'log-only' } } }, { env });
  if (result.reason !== 'over-limit') return null;
  return { boundary: boundaries[0], boundaries, tokens, message: result.message, action: 'warn' };
}

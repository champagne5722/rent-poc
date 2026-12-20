// 緊急出口 [skip-flow]（#312）。規格是 #298。
// 偵測：UserPromptSubmit hook。只有使用者親自送出的提示（hook_event_name 是 UserPromptSubmit，
// 欄位 prompt）含 [skip-flow] 時，才寫一筆放行授權。模型自己寫的文字、工具輸入與輸出、檔案內容
// 都不是 UserPromptSubmit 事件，不會產生授權。
// 來源（#1145）：使用者本人的訊息（決定卡）也算使用者的回覆，見 promptSource。
// 例外（#447）：子代理的回報、其他對話的訊息與背景工作的通知，送達時也是沒有 agent_id 的
// UserPromptSubmit，欄位與使用者輸入相同。這時改用訊息固定的包裝標記判斷（isRelayedMessage），
// 判為轉送就不授權、不讓既有授權失效，只留一筆 skip-flow-ignored 紀錄。
// 消耗：閘門要擋下或警告時，呼叫 consumeSkipFlow。有未消耗的授權就放行該次操作並記錄，授權用掉即失效。
// 授權在使用者送出下一則提示時也失效。授權只給沒有 agent_id 的事件（子代理的操作不消耗）。
// 紀錄放在 <session_id>.skip-flow.jsonl，不記提示全文。統計見 skip-flow-stats.mjs。
// 輸入：標準輸入的 JSON。輸出：結束碼一律 0。出錯、逾時、讀不到資料時一律放行並在 errors.jsonl 留一筆紀錄。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAnswerPrompt } from './answer-checks.mjs';
import { extractMattSlash, mattSkillFiles, recordMattRead } from './matt-files.mjs';
import { appendRecord, baseRecord, defaultLogDir, extractSlashLoad, loadLogPath, loadMapChecked, logError, readStdinJson } from './lib.mjs';

export const MARKER = '[skip-flow]';
const HOOK = 'skip-flow';

export const skipFlowLogPath = (logDir, sessionId) => loadLogPath(logDir, sessionId).replace(/\.jsonl$/, '.skip-flow.jsonl');

/** 提示是否含標記。反引號包住的程式碼（行內與圍欄）不算，讓使用者能在說明文字裡討論這個標記。 */
export function hasMarker(prompt) {
  if (typeof prompt !== 'string') return false;
  const stripped = prompt.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  return stripped.toLowerCase().includes(MARKER);
}

/** 只有使用者親自送出的提示事件算數。 */
export const isUserPromptEvent = (event) =>
  Boolean(event) && event.hook_event_name === 'UserPromptSubmit' && typeof event.prompt === 'string' && !event.agent_id;

/**
 * 提示的來源（#1145）。事件欄位分辨不出來，所以看包裝標記。反引號包住的不算，讓使用者能討論這些名稱。
 * - typed：使用者在這個對話親手打的字。
 * - principal：伺服器標明是使用者本人的訊息，即決定卡的選擇。包括專案對話的 wake 訊息
 *   （`<message ... from="human" trust="principal">`）與轉述裡伺服器附的 `<cited author="user">`。
 *   轉述的 `<note>` 是協調者寫的，裡面出現的這兩種標記不算。
 * - relayed：其他轉送的訊息（子代理回報、其他對話的訊息、背景工作通知、協調者的轉述 `<relay>`）。
 * 限制：包裝標記改版後，判斷會失效，要更新這份清單。
 */
const RELAY_PATTERNS = [
  /^\s*Another Claude session sent a message/i,
  /^\s*\[SYSTEM NOTIFICATION/i,
  /^\s*<system-reminder>/i,
  /<(agent-message|cross-session-message|task-notification|relay|wake)[\s>]/i,
];
const stripCode = (prompt) => prompt.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
const stripNotes = (text) => text.replace(/<note[\s>][\s\S]*?<\/note>/gi, ' ');
const PRINCIPAL_MESSAGE = /<message\b(?=[^>]*\bfrom="human")(?=[^>]*\btrust="principal")[^>]*>([\s\S]*?)<\/message>/gi;
const CITED_USER = /<cited\b(?=[^>]*\bauthor="user")[^>]*>([\s\S]*?)<\/cited>/gi;

/** 使用者本人訊息的內文（不含協調者的 note）。沒有時回傳空陣列。 */
export function principalTexts(prompt) {
  if (typeof prompt !== 'string') return [];
  const outside = stripNotes(stripCode(prompt));
  return [...outside.matchAll(PRINCIPAL_MESSAGE), ...outside.matchAll(CITED_USER)].map((m) => m[1]);
}

/** 回傳 'typed'、'principal' 或 'relayed'。 */
export function promptSource(prompt) {
  if (typeof prompt !== 'string') return 'relayed';
  if (principalTexts(prompt).length > 0) return 'principal';
  const stripped = stripCode(prompt);
  return RELAY_PATTERNS.some((re) => re.test(stripped)) ? 'relayed' : 'typed';
}

/** 提示是否是轉送的訊息。使用者本人的訊息（決定卡）不算轉送。 */
export const isRelayedMessage = (prompt) => promptSource(prompt) === 'relayed';

/** 這則提示裡算數的 [skip-flow]：親手打字看全文，使用者本人的訊息只看使用者寫的內文。 */
function sourceHasMarker(prompt, source) {
  if (source === 'typed') return hasMarker(prompt);
  if (source === 'principal') return principalTexts(prompt).some(hasMarker);
  return false;
}

/**
 * 不可復原的操作（#1145）：刪除檔案（rm、unlink、shred、git rm、find -delete）、強制推送、刪分支、刪票或刪 repo、硬重設、資料庫的刪表與刪資料，
 * 以及名稱含 delete 的 MCP 工具。資料庫的判斷要指令裡有資料庫用戶端，只在訊息文字裡提到這些字不算。決定卡的 [skip-flow] 不放行這些操作。
 */
const IRREVERSIBLE_BASH = [
  /(^|[\n;&|({]\s*|\b(sudo|xargs|then|do|else|exec)\s+)(rm|unlink|shred)\s/m,
  /\bgit\s+rm\b/,
  /\bfind\b[^;&|\n]*\s-delete\b/,
  /\bgit\s+push\b[^;&|]*(\s--force(-with-lease)?\b|\s-f\b|\s--delete\b|\s-d\b|\s\+\S|\s:\S)/,
  /\bgit\s+branch\b[^;&|]*\s(-D|-d|--delete)\b/,
  /\bgit\s+reset\b[^;&|]*\s--hard\b/,
  /\bgit\s+clean\b[^;&|]*\s-\w*f/,
  /\bgh\s+(issue|repo|release|label|pr)\s+delete\b/,
  /\bgh\s+api\b[^;&|]*(-X|--method)\s+DELETE\b/i,
  /\b(psql|mysql|sqlite3|pg_dump|prisma|drizzle-kit|supabase)\b[\s\S]*\b(drop\s+(table|database|schema)|delete\s+from|truncate)\b/i,
  /(^|[\n;&|]\s*)truncate\s/m,
];
export function isIrreversibleCall(event) {
  const tool = event?.tool_name ?? '';
  if (/^mcp__.*delete/i.test(tool)) return true;
  if (tool !== 'Bash') return false;
  const command = event?.tool_input?.command;
  return typeof command === 'string' && IRREVERSIBLE_BASH.some((re) => re.test(command));
}

function readRecords(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** 目前未消耗、未被取代的授權。沒有時回傳 null。 */
export function activeGrant(logDir, sessionId) {
  const records = readRecords(skipFlowLogPath(logDir, sessionId));
  let grant = null;
  for (const r of records) {
    if (r.type === 'skip-flow-grant') grant = r;
    else if ((r.type === 'skip-flow-use' || r.type === 'skip-flow-reset') && grant && r.grant_id === grant.id) grant = null;
  }
  return grant;
}

/**
 * 處理一則使用者提示。含標記時寫授權。不含標記時，若有未消耗的授權就寫一筆取代紀錄。
 * 回傳 'granted'、'reset'、'ignored'（轉送的訊息含標記）或 'none'。
 */
export function handlePrompt(logDir, event) {
  if (!isUserPromptEvent(event)) return 'none';
  const file = skipFlowLogPath(logDir, event.session_id);
  const source = promptSource(event.prompt);
  if (source === 'relayed') {
    // 轉送的訊息：不授權，也不讓使用者先前沒用掉的授權失效
    if (!hasMarker(event.prompt)) return 'none';
    appendRecord(file, { ...baseRecord('skip-flow-ignored', event), reason: 'relayed-message', prompt_chars: event.prompt.length });
    return 'ignored';
  }
  const open = activeGrant(logDir, event.session_id);
  if (open) appendRecord(file, { ...baseRecord('skip-flow-reset', event), grant_id: open.id });
  if (!sourceHasMarker(event.prompt, source)) return open ? 'reset' : 'none';
  appendRecord(file, { ...baseRecord('skip-flow-grant', event), id: randomUUID(), source, prompt_chars: event.prompt.length });
  return 'granted';
}

/**
 * 閘門要擋下或警告某次操作時呼叫。有授權就消耗並回傳 true，閘門必須放行該次操作。
 * gate 是閘門名稱，detail 是被放行的內容（例如檔案路徑），兩者寫進使用紀錄。
 * 子代理的事件（有 agent_id）不消耗。消耗失敗或讀不到紀錄時回傳 false，由閘門照常處理。
 * event 是被擋的工具呼叫。授權來自決定卡（principal）而這個呼叫不可復原時不放行，授權保留，
 * 寫一筆 skip-flow-refused（#1145）。
 */
export function consumeSkipFlow(logDir, event, gate, detail = {}) {
  try {
    if (!event?.session_id || event.agent_id) return false;
    const grant = activeGrant(logDir, event.session_id);
    if (!grant) return false;
    const file = skipFlowLogPath(logDir, event.session_id);
    if (grant.source === 'principal' && isIrreversibleCall(event)) {
      appendRecord(file, { ...baseRecord('skip-flow-refused', event), grant_id: grant.id, gate, reason: 'irreversible-needs-typed', ...detail });
      return false;
    }
    const nonce = randomUUID();
    appendRecord(file, { ...baseRecord('skip-flow-use', event), grant_id: grant.id, nonce, gate, ...detail });
    // 並行的閘門可能同時消耗。同一個授權只有檔案中第一筆使用紀錄有效。
    const first = readRecords(file).find((r) => r.type === 'skip-flow-use' && r.grant_id === grant.id);
    return first?.nonce === nonce;
  } catch {
    return false;
  }
}

/** 活動 user-reply：使用者親自送出或決定卡的提示，source 記來源（#1145）。answerLike 是 S1-07 的用詞判斷結果（#675），只記是或否，不記提示內容。 */
export function recordUserReply(logDir, event, map) {
  appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('activity', event), kind: 'user-reply', source: promptSource(event.prompt), answerLike: isAnswerPrompt(event.prompt, map) });
}

export async function main(env = process.env, out = process.stdout) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, HOOK, null, input.error);
      return 0;
    }
    const logDir = defaultLogDir(env);
    const parts = [];
    if (handlePrompt(logDir, event) === 'granted') {
      parts.push(
        promptSource(event.prompt) === 'principal'
          ? 'skill-flow：使用者在決定卡寫了 [skip-flow]。閘門只放行下一個被擋下的操作，之後照常檢查。刪除資料與不可復原的操作不放行，要使用者在這個對話親手打字。'
          : 'skill-flow：使用者寫了 [skip-flow]。閘門只放行下一個被擋下的操作，之後照常檢查。',
      );
    }
    // 斜線指令啟動的 skill 算一次載入（#660）。判斷「親自送出」的方式與 [skip-flow] 相同。
    if (isUserPromptEvent(event) && !isRelayedMessage(event.prompt)) {
      // 活動紀錄（#665）：使用者的回覆。先寫回覆再寫載入，斜線啟動 skill 的那則提示不算載入之後的回覆。
      const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
      recordUserReply(logDir, event, map);
      if (!map) logError(env, HOOK, event, error);
      const load = extractSlashLoad(event.prompt, map);
      if (load) appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('load', event), ...load });
      // R-01（#670）：斜線指令啟動 Matt 的 skill，算讀過 SKILL.md 的全文。對照表沒有的 skill 也記。
      const matt = extractMattSlash(event.prompt, mattSkillFiles(env.SKILL_FLOW_HOME || undefined));
      if (matt) recordMattRead(logDir, event, matt);
    }
    if (parts.length > 0) {
      out.write(
        `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: parts.join('\n') } })}\n`,
      );
    }
  } catch (e) {
    logError(env, HOOK, event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}

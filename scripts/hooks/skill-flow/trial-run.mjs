// 上線前試跑（#663，規格 #658「上線前試跑」與 #658 第二則留言「主控的處理」第 2 點）。
// 用法：node scripts/hooks/skill-flow/trial-run.mjs --check <檢查模組> [--days 7] [--dir <紀錄資料夾>] [--json]
// 檢查模組的預設匯出是 { id, evaluate }，與 runCheck 收的檢查相同。
// 有狀態的模組改匯出 createCheck()，回傳 { check, summary }，由這裡在試跑開始時建立。
// 程式讀這台電腦最近 N 天的對話紀錄檔，把每個工具呼叫與每則回覆交給檢查。
// 輸出只有：次數、原因代號、對話的識別碼、時間。輸出不含對話的內容，也不含紀錄檔的路徑。
// 這個程式只在使用者的電腦執行，CI 不執行。判斷紀錄寫進暫存目錄，跑完刪除，不寫進 repo。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractActivity, extractProofActivities } from './activity.mjs';
import { runCheck } from './check-lib.mjs';
import { appendRecord, baseRecord, extractLoad, extractSlashLoad, loadLogPath, loadMap } from './lib.mjs';
import { extractMattRead, extractMattSlash, mattSkillFiles, recordMattRead } from './matt-files.mjs';
import { isRelayedMessage } from './skip-flow.mjs';
import { isAnswerPrompt } from './answer-checks.mjs';
import { recordQuestionAsked } from './stop-lib.mjs';

export const DEFAULT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 預設的紀錄資料夾：Claude Code 放對話紀錄檔的地方。 */
export const defaultTranscriptDir = (env = process.env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

/** 列出資料夾底下所有 .jsonl，且修改時間在期限內。 */
export function listTranscripts(dir, sinceMs) {
  const out = [];
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          if (fs.statSync(p).mtimeMs >= sinceMs) out.push(p);
        } catch {
          // 讀不到就略過
        }
      }
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * 把一行紀錄轉成 hook 事件。一行可能含多個工具呼叫與一則回覆。
 * 使用者親自送出的提示（純文字、不是子代理的、不是工具結果）轉成 UserPromptSubmit 事件，只用來算斜線載入。
 * 子代理的紀錄（isSidechain，或放在 subagents 資料夾）帶 agent_id，載入只算子代理自己的。
 */
export function eventsFromLine(line, sessionId, agentId = null, toolNames = new Map()) {
  const content = line?.message?.content;
  const agent = line?.isSidechain || agentId ? line?.agentId || agentId || 'sidechain' : null;
  const base = { session_id: sessionId, ...(typeof line?.cwd === 'string' ? { cwd: line.cwd } : {}), ...(agent ? { agent_id: agent } : {}) };
  // 提問工具的回答（#665）：工具結果對得到 AskUserQuestion 的呼叫、沒有出錯，算使用者的回答。
  if (line?.type === 'user' && !agent && Array.isArray(content)) {
    const answered = content.filter((b) => b?.type === 'tool_result' && !b.is_error && toolNames.get(b.tool_use_id) === 'AskUserQuestion');
    if (answered.length > 0) return [{ ...base, hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: {} }];
  }
  if (line?.type === 'user' && !agent && !line.isMeta) {
    const prompt = typeof content === 'string' ? content : Array.isArray(content) && content.every((b) => b?.type === 'text') ? content.map((b) => b.text).join('\n') : null;
    return typeof prompt === 'string' ? [{ ...base, hook_event_name: 'UserPromptSubmit', prompt }] : [];
  }
  if (line?.type !== 'assistant' || !Array.isArray(content)) return [];
  const events = [];
  const texts = [];
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text);
    if (block?.type === 'tool_use' && block.id) toolNames.set(block.id, block.name);
    if (block?.type === 'tool_use') events.push({ ...base, hook_event_name: 'PreToolUse', tool_name: block.name, tool_input: block.input ?? {} });
  }
  // stop_reason 是 end_turn 才是回合的結尾。結束回合的檢查（#668）只看回合的結尾，其他回覆標 turn_end: false。
  const turnEnd = typeof line.message?.stop_reason === 'string' ? { turn_end: line.message.stop_reason === 'end_turn' } : {};
  if (texts.length) events.push({ ...base, hook_event_name: 'Stop', last_assistant_message: texts.join('\n'), ...turnEnd });
  return events;
}

/**
 * 一行紀錄的去重用識別。對話識別碼、時間與工具呼叫的識別碼都有時才算得出來，否則回傳 null（不去重）。
 * 同一個對話被接續或複製時，同一行會出現在兩個紀錄檔，識別相同的行只算一次。
 * 沒有工具呼叫的行用 uuid 代替工具呼叫的識別碼。
 */
export function lineKey(line, session) {
  if (typeof line?.timestamp !== 'string') return null;
  const content = line?.message?.content;
  const toolIds = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_use' && typeof b.id === 'string').map((b) => b.id) : [];
  const third = toolIds.length > 0 ? toolIds.join(',') : typeof line.uuid === 'string' ? line.uuid : null;
  return third === null ? null : `${session}|${line.timestamp}|${third}`;
}

/**
 * 試跑一道檢查。回傳 { transcripts, events, blocked, byReason, blocks: [{ session, ts, reason }] }。
 * 檢查一律以「擋下」狀態、enforce 為 true 計算。
 */
export async function trialRun(check, { dir = defaultTranscriptDir(), days = DEFAULT_DAYS, now = Date.now(), map = loadMap() } = {}) {
  const sinceMs = now - days * DAY_MS;
  const trialMap = { ...(map ?? {}), enforce: true, checks: { ...(map?.checks ?? {}), [check.id]: { status: 'block' } } };
  const result = { transcripts: 0, events: 0, blocked: 0, byReason: {}, blocks: [] };
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-trial-'));
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: logDir };
  const seen = new Set();
  let cachedFiles = null;
  const mattFiles = () => (cachedFiles ??= mattSkillFiles(env.SKILL_FLOW_HOME || undefined));
  try {
    for (const file of listTranscripts(dir, sinceMs)) {
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      result.transcripts += 1;
      const fallbackId = path.basename(file, '.jsonl');
      const toolNames = new Map();
      const fileAgent = path.basename(path.dirname(file)) === 'subagents' ? fallbackId : null;
      for (const raw of text.split('\n')) {
        if (!raw) continue;
        let line;
        try {
          line = JSON.parse(raw);
        } catch {
          continue;
        }
        const ts = Date.parse(line?.timestamp);
        if (Number.isFinite(ts) && ts < sinceMs) continue;
        const session = typeof line?.sessionId === 'string' ? line.sessionId : fallbackId;
        const key = lineKey(line, session);
        if (key !== null) {
          if (seen.has(key)) continue;
          seen.add(key);
        }
        for (const event of eventsFromLine(line, session, fileAgent, toolNames)) {
          const isPrompt = event.hook_event_name === 'UserPromptSubmit';
          const isAnswer = event.hook_event_name === 'PostToolUse';
          if (!isPrompt && !isAnswer) result.events += 1;
          if (!isPrompt && !isAnswer) {
            const r = await runCheck(check, event, trialMap, { env });
            if (r.action === 'block') {
              result.blocked += 1;
              result.byReason[r.reason] = (result.byReason[r.reason] ?? 0) + 1;
              result.blocks.push({ session, ts: Number.isFinite(ts) ? new Date(ts).toISOString() : null, reason: r.reason });
            }
          }
          // 活動紀錄照正式的 hook（#665）：使用者親自送出的提示，提問的回答，改術語表與決策紀錄。
          // 先寫回覆再寫載入，與 skip-flow.mjs 的順序相同。
          const activity = isPrompt ? (isRelayedMessage(event.prompt) ? null : { kind: 'user-reply', answerLike: isAnswerPrompt(event.prompt, trialMap) }) : extractActivity(event, trialMap);
          if (activity) appendRecord(loadLogPath(logDir, session), { ...baseRecord('activity', event), ...activity });
          // S1-07（#675）：主控的回覆有提問段落，記 question-asked，與 stop-lib.mjs 一致。
          if (event.hook_event_name === 'Stop') recordQuestionAsked(logDir, event);
          // 證明登記表的活動（#668）：試跑沒有 PostToolUse，用工具呼叫代替，所以失敗的呼叫也會算。
          if (!isPrompt && !isAnswer) for (const a of extractProofActivities(event, trialMap)) appendRecord(loadLogPath(logDir, session), { ...baseRecord('activity', event), ...a });
          // 載入的規則照正式的 hook。
          // Read 讀 SKILL.md 與 Skill 工具照 load-recorder。使用者親自送出的斜線提示照 skip-flow。
          const load = event.hook_event_name === 'UserPromptSubmit' ? (isRelayedMessage(event.prompt) ? null : extractSlashLoad(event.prompt, trialMap)) : extractLoad(event, trialMap);
          if (load) appendRecord(loadLogPath(logDir, session), { ...baseRecord('load', event), ...load });
          // R-01（#670）：讀 Matt 的檔與斜線啟動，也照正式的 hook 記一筆 matt-read。
          const matt = event.hook_event_name === 'UserPromptSubmit' ? (isRelayedMessage(event.prompt) ? null : extractMattSlash(event.prompt, mattFiles())) : extractMattRead(event, { files: event.tool_name === 'Skill' ? mattFiles() : new Map() });
          if (matt) recordMattRead(logDir, event, matt);
        }
      }
    }
  } finally {
    fs.rmSync(logDir, { recursive: true, force: true });
  }
  return result;
}

/** 輸出的欄位只有四種：次數、原因代號、對話的識別碼、時間。 */
export function formatReport(checkId, r) {
  const lines = [
    `檢查：${checkId}`,
    `試跑的對話紀錄檔數：${r.transcripts}`,
    `試跑的筆數：${r.events}`,
    `會被擋下的筆數：${r.blocked}`,
  ];
  for (const [reason, n] of Object.entries(r.byReason).sort()) lines.push(`原因 ${reason}：${n}`);
  for (const b of r.blocks) lines.push(`擋下 對話 ${b.session} 時間 ${b.ts ?? '未知'} 原因 ${b.reason}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const a = { days: DEFAULT_DAYS, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check') a.check = argv[++i];
    else if (argv[i] === '--days') a.days = Number(argv[++i]);
    else if (argv[i] === '--dir') a.dir = argv[++i];
    else if (argv[i] === '--json') a.json = true;
  }
  return a;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  if (env.CI) {
    process.stderr.write('CI 不執行試跑。試跑只在使用者的電腦做。\n');
    return 1;
  }
  const args = parseArgs(argv);
  if (!args.check || !Number.isFinite(args.days) || args.days <= 0) {
    process.stderr.write('用法：node scripts/hooks/skill-flow/trial-run.mjs --check <檢查模組> [--days 7] [--dir <紀錄資料夾>] [--json]\n');
    return 1;
  }
  const mod = await import(pathToFileURL(path.resolve(args.check)).href);
  // 有狀態的檢查模組匯出 createCheck()：每次試跑建一份新的狀態，summary() 印到標準錯誤輸出（#1270）
  const made = typeof mod.createCheck === 'function' ? mod.createCheck() : null;
  const check = made?.check ?? mod.default ?? mod.check;
  if (!check?.id || typeof check.evaluate !== 'function') {
    process.stderr.write('檢查模組的預設匯出必須是 { id, evaluate }。\n');
    return 1;
  }
  const r = await trialRun(check, { dir: args.dir || defaultTranscriptDir(env), days: args.days });
  process.stdout.write(`${args.json ? JSON.stringify({ check: check.id, ...r }, null, 2) : formatReport(check.id, r)}\n`);
  if (typeof made?.summary === 'function') process.stderr.write(`${made.summary()}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}

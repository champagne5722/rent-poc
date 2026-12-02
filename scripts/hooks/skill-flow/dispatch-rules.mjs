// 派工規則（#305）：派工指令的格式檢查、指派紀錄的寫入與查詢。
// 規格是 #298。這些函式不依賴 Claude Code，輸入事件與對照表，輸出決策，用固定事件樣本就能測。
//
// 派工指令必須有下列幾行（行首的標籤，冒號可用半形或全形，標籤不分大小寫）：
//   skill：<對照表的 skill 名稱>，多個用逗號分隔。確實不需要 skill 時寫「skill：none，理由」，或另寫一行「理由：…」。
//   票號：#<n>（或 ticket：#<n>）。skill 含 implement 或 implement-spec 時必填。
//   類別：金流、契約、法律、資料遷移任一類，由主控標註。沒有就不寫這行，或寫「類別：無」。
//   起點：完整流程，或小改動。類別有高風險項目時，起點必須是完整流程。
//
// 指派紀錄：派工通過（含 enforce 為 false 時只記錄的情況）後，追加一筆到 <logDir>/assignments.jsonl。
// 工人啟動時，mark-worker.mjs 的 SubagentStart 路徑追加一筆 assignment-bound，把 agent_id 綁到最早一筆未綁定的指派。
// 完成檢查用 findAssignment 查詢「這個工人被指派哪個 skill 與哪張票」。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendRecord, baseRecord, decideDispatch, describeMap, isEnforced, patternToRegex, resolveSkillMd } from './lib.mjs';

export const HIGH_RISK_CATEGORIES = ['金流', '契約', '法律', '資料遷移'];
export const IMPLEMENT_SKILLS = ['implement', 'implement-spec'];
export const TEMPLATE_PATH = 'scripts/hooks/skill-flow/dispatch-template.md';
export const assignmentLogPath = (logDir) => path.join(logDir, 'assignments.jsonl');

const NONE_REASON_MIN = 4;
const labelLine = (prompt, labels) => {
  const m = prompt.match(new RegExp(`^[ \\t>*-]*(?:${labels.join('|')})[ \\t]*[:：][ \\t]*(.+)$`, 'im'));
  return m ? m[1].trim() : null;
};

/** 從派工指令取出結構化欄位。取不到的欄位是 null 或空陣列。 */
export function parseDispatch(prompt) {
  const skillLine = labelLine(prompt, ['skills?']);
  let skills = [];
  let noneReason = null;
  let none = false;
  if (skillLine) {
    if (/^none(?![A-Za-z0-9-])/i.test(skillLine)) {
      none = true;
      noneReason = skillLine.replace(/^none/i, '').replace(/^[\s,，、;；:：—–-]+/, '').trim();
      if (!noneReason) noneReason = labelLine(prompt, ['理由', 'reason']) ?? '';
    } else {
      skills = skillLine
        .split(/[,，、]/)
        .map((s) => s.trim().split(/[\s（(]/)[0].replace(/^.*:/, ''))
        .filter(Boolean);
    }
  }
  const ticketLine = labelLine(prompt, ['票號', 'tickets?']);
  const ticketMatch = ticketLine?.match(/#(\d+)/);
  const categoryLine = labelLine(prompt, ['類別', 'category']);
  const categories = categoryLine ? HIGH_RISK_CATEGORIES.filter((c) => categoryLine.includes(c)) : [];
  const startLine = labelLine(prompt, ['起點', 'start']);
  let start = null;
  if (startLine) start = /完整|full/i.test(startLine) ? 'full' : /小改動|small/i.test(startLine) ? 'small' : 'unknown';
  return { skills, none, noneReason, ticket: ticketMatch ? Number(ticketMatch[1]) : null, categories, start };
}

function blockResult(level, reason, skill, lines, map, home) {
  return {
    action: level,
    reason,
    skill,
    message: [
      ...lines,
      `派工指令只給輸入：skill 名稱、票號、SKILL.md 位置、完成條件。範本在 ${TEMPLATE_PATH}。不要重寫做法。`,
      '對照表：',
      describeMap(map, home),
    ].join('\n'),
  };
}

/**
 * 判斷一次派工。回傳 { action: allow | warn | block, reason?, skill?, message?, parsed? }。
 * enforce 不是 true 時，違規回傳 warn（只記錄，不擋下）。
 */
export function evaluateDispatch(event, map, { home = os.homedir() } = {}) {
  const tool = event?.tool_name;
  if (tool !== 'Agent' && tool !== 'Task') return { action: 'allow' };
  const prompt = event?.tool_input?.prompt;
  if (typeof prompt !== 'string' || !map) return { action: 'allow' };
  const level = isEnforced(map) ? 'block' : 'warn';
  const parsed = parseDispatch(prompt);
  const fail = (reason, skill, lines) => ({ ...blockResult(level, reason, skill, lines, map, home), parsed });

  if (parsed.none) {
    if (parsed.noneReason.length < NONE_REASON_MIN) {
      return fail('none-without-reason', 'none', ['派工被擋下：寫了 skill：none，但沒有理由。', '格式：「skill：none，理由」，理由必須寫出為什麼這件事不需要 skill。']);
    }
  } else if (parsed.skills.length === 0) {
    const legacy = decideDispatch(event, map, { home });
    if (legacy.action !== 'allow') return { ...legacy, parsed };
    return fail('no-skill', null, ['派工被擋下：指令沒有「skill：<名稱>」這一行。', '必須從對照表選一個 skill。確實不需要 skill 的查詢，寫「skill：none，理由」。']);
  } else {
    const names = new Set(map.skills.map((e) => e.name));
    const unknown = parsed.skills.filter((n) => !names.has(n));
    if (unknown.length > 0) {
      return fail('unknown-skill', unknown[0], [`派工被擋下：skill 名稱「${unknown.join('、')}」不在對照表。`, '必須用對照表裡的名稱。']);
    }
    for (const name of parsed.skills) {
      const entry = map.skills.find((e) => e.name === name);
      const found = resolveSkillMd(entry.skillMd, home);
      if (found.length === 0) {
        return fail('skill-md-not-found', name, [`派工被擋下：對照表要求用 ${name}，但找不到它的 SKILL.md（樣式 ${entry.skillMd}）。`, '不要派工。請把這件事回報給主控，確認外掛是否已安裝。']);
      }
      const tilde = prompt.split(home).join('~');
      if (!(patternToRegex(entry.skillMd, home).test(tilde) || found.some((f) => prompt.includes(f)))) {
        return fail('missing-skill', name, [`派工被擋下：指令寫了 skill「${name}」，但沒有寫它的 SKILL.md 位置。`, `SKILL.md：${found[found.length - 1]}`]);
      }
    }
  }

  if (parsed.skills.some((s) => IMPLEMENT_SKILLS.includes(s)) && parsed.ticket === null) {
    return fail('missing-ticket', parsed.skills[0], ['派工被擋下：實作派工必須帶票號。', '在指令加一行「票號：#<n>」，n 是 GitHub issue 編號。']);
  }
  if (parsed.categories.length > 0 && parsed.start !== 'full') {
    return fail('high-risk-not-full-flow', parsed.skills[0] ?? 'none', [
      `派工被擋下：類別是「${parsed.categories.join('、')}」，必須走完整流程，指令必須寫「起點：完整流程」。`,
      parsed.start === null ? '指令沒有「起點」這一行。' : `指令的起點不是完整流程（${parsed.start === 'small' ? '小改動' : '無法辨識'}）。`,
    ]);
  }
  return { action: 'allow', parsed };
}

/** 把一筆指派追加到指派紀錄。不記提示全文，只記解析後的欄位與 description。 */
export function recordAssignment(logDir, event, parsed, { level = 'allow' } = {}) {
  const id = crypto.randomUUID();
  appendRecord(assignmentLogPath(logDir), {
    ...baseRecord('assignment', event),
    assignment_id: id,
    skill: parsed.none ? 'none' : (parsed.skills[0] ?? null),
    skills: parsed.none ? [] : parsed.skills,
    none_reason: parsed.none ? parsed.noneReason : null,
    source: parsed.ticket,
    category: parsed.categories,
    start: parsed.start,
    description: typeof event?.tool_input?.description === 'string' ? event.tool_input.description.slice(0, 120) : null,
    level,
  });
  return id;
}

function readAssignmentLog(logDir) {
  try {
    return fs
      .readFileSync(assignmentLogPath(logDir), 'utf8')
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

/**
 * SubagentStart 時呼叫：把 agent_id 綁到最早一筆未綁定的指派（同一個派工者 session_id）。
 * 找不到未綁定的指派時回傳 null。
 */
export function bindAssignment(logDir, { agentId, sessionId }) {
  if (!agentId) return null;
  const records = readAssignmentLog(logDir);
  const bound = new Set(records.filter((r) => r.type === 'assignment-bound').map((r) => r.assignment_id));
  const pending = records.find((r) => r.type === 'assignment' && !bound.has(r.assignment_id) && (!sessionId || r.session_id === sessionId));
  if (!pending) return null;
  appendRecord(assignmentLogPath(logDir), {
    type: 'assignment-bound',
    ts: new Date().toISOString(),
    assignment_id: pending.assignment_id,
    agent_id: agentId,
    session_id: sessionId ?? null,
  });
  return pending.assignment_id;
}

/**
 * 查這個工人被指派的 skill 與票號，只找綁定該 agent_id 的指派。
 * 回傳 { assignment_id, skill, skills, source, start, category, none_reason } 或 null。
 */
export function findAssignment(logDir, { agentId } = {}) {
  if (!agentId) return null;
  const records = readAssignmentLog(logDir);
  const bind = [...records].reverse().find((r) => r.type === 'assignment-bound' && r.agent_id === agentId);
  if (!bind) return null;
  const a = records.find((r) => r.type === 'assignment' && r.assignment_id === bind.assignment_id);
  if (!a) return null;
  const { assignment_id, skill, skills, source, start, category, none_reason } = a;
  return { assignment_id, skill, skills, source, start, category, none_reason };
}

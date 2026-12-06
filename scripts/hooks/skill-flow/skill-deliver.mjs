// 由程式把 SKILL.md 全文交給工人（#319）。規格是 #298。
// 做法：SubagentStart hook（mark-worker.mjs）綁定指派後，呼叫 buildDelivery 組出要注入的文字，
// 用 hookSpecificOutput.additionalContext 交給子代理。這個欄位官方上限是 10,000 字元，超過只留預覽，
// 所以整段文字（含起訖標記）超過上限的 skill，改成只給位置並要求先讀。
// 這個模組不依賴 Claude Code，輸入指派與對照表，輸出文字與結果，用假 SKILL.md 就能測。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mattFileKey, recordMattRead } from './matt-files.mjs';
import { appendRecord, baseRecord, defaultRoot, loadLogPath, resolveSkillMd } from './lib.mjs';

export const CONTEXT_LIMIT = 10000;
export const deliveryLogPath = (logDir) => path.join(logDir, 'skill-deliveries.jsonl');

const startMark = (name, file, chars) => `===== skill-flow 程式交付開始：${name}（${chars} 字元，來源 ${file}）=====`;
const endMark = (name) => `===== skill-flow 程式交付結束：${name} =====`;
const HEADER = '以下內容由 skill-flow 程式交付，不是主控寫的。起訖標記之間是 SKILL.md 全文，必須照它做。';

/**
 * 組出要交給工人的文字。
 * skills 是指派的 skill 名稱陣列。回傳 { context, results }。
 * results 每項是 { skill, outcome, path, chars }，outcome 是 delivered、too-large、not-found、read-error、unknown-skill。
 * 沒有任何可交付或可提示的項目時，context 是 null。
 */
export function buildDelivery({ skills, map, home = os.homedir(), root = defaultRoot(), limit = CONTEXT_LIMIT }) {
  const results = [];
  const blocks = [];
  const notes = [];
  let used = HEADER.length + 2;
  for (const name of skills ?? []) {
    const entry = map?.skills?.find((e) => e.name === name);
    if (!entry) {
      results.push({ skill: name, outcome: 'unknown-skill', path: null, chars: null });
      continue;
    }
    const found = resolveSkillMd(entry.skillMd, home, root);
    const file = found[found.length - 1];
    if (!file) {
      results.push({ skill: name, outcome: 'not-found', path: null, chars: null });
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      results.push({ skill: name, outcome: 'read-error', path: file, chars: null });
      notes.push(`skill「${name}」：程式讀不到全文，必須先自己讀 ${file}。`);
      continue;
    }
    const block = `${startMark(name, file, text.length)}\n${text}\n${endMark(name)}`;
    if (used + block.length + 2 > limit) {
      results.push({ skill: name, outcome: 'too-large', path: file, chars: text.length });
      notes.push(`skill「${name}」：全文太長，程式沒有交付。必須先讀 ${file}，再開工。`);
      continue;
    }
    used += block.length + 2;
    blocks.push(block);
    results.push({ skill: name, outcome: 'delivered', path: file, chars: text.length });
  }
  const parts = [];
  if (blocks.length > 0) parts.push(HEADER, ...blocks);
  if (notes.length > 0) parts.push(`skill-flow 程式提示：\n${notes.map((n) => `- ${n}`).join('\n')}`);
  const context = parts.length > 0 ? parts.join('\n\n') : null;
  return { context: context && context.length > limit ? context.slice(0, limit) : context, results };
}

/** 寫載入紀錄（來源是程式交付，與工人自己讀取分開）與交付紀錄。只記名稱、路徑、字元數，不記內容。 */
export function recordDelivery(logDir, event, results) {
  for (const r of results) {
    appendRecord(deliveryLogPath(logDir), { ...baseRecord('skill-delivery', event), skill: r.skill, outcome: r.outcome, path: r.path, chars: r.chars });
    if (r.outcome === 'delivered') {
      appendRecord(loadLogPath(logDir, event.session_id), { ...baseRecord('load', event), skill: r.skill, via: 'hook-inject', path: r.path, delivered_by: 'program', full: true });
      const key = mattFileKey(r.path);
      if (key) recordMattRead(logDir, event, { key, via: 'hook-inject', path: r.path, full: true });
    }
  }
}

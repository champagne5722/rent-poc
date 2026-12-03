// SessionStart hook：對話開始時檢查對照表的每個 SKILL.md 位置都找得到（#304）。
// 找不到時，把警告放進 additionalContext（開場內容），要求主控在第一則回覆轉述給使用者。
// 全部找得到時不輸出任何內容。永遠結束碼 0：出錯、對照表讀不到時放行，並在 errors.jsonl 留一筆紀錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendRecord,
  baseRecord,
  decisionLogPath,
  defaultLogDir,
  defaultRoot,
  loadMapChecked,
  logError,
  readStdinJson,
  resolveSkillMd,
} from './lib.mjs';
import os from 'node:os';
import { isController, readCard } from './first-step-card.mjs';

// SessionStart 的 additionalContext 每個欄位上限 10,000 字元。留餘裕。
export const MAX_CONTEXT_CHARS = 9000;
const WRAPPER_FILE = '包裝檔';

/**
 * 檢查對照表的位置。每個 skill 檢查自己的 SKILL.md，包裝 skill（wraps）再檢查它所指的原檔。
 * 回傳 { missing }。missing 的每一項是 { skill, pattern, via }，via 是 null（自己的位置）或包裝它的 skill 名稱。
 */
export function checkLocations(map, { home = os.homedir(), root = defaultRoot() } = {}) {
  const byName = new Map(map.skills.map((e) => [e.name, e]));
  const missing = [];
  const seen = new Set();
  const note = (skill, pattern, via) => {
    const key = `${via ?? ''}>${skill}`;
    if (seen.has(key)) return;
    seen.add(key);
    missing.push({ skill, pattern, via });
  };
  for (const entry of map.skills) {
    if (resolveSkillMd(entry.skillMd, home, root).length === 0) note(entry.name, entry.skillMd, null);
    // 包裝 skill（#306）：包裝檔必須存在，它指向的原檔（skillMd）上一行已檢查。
    if (entry.wrapperMd && resolveSkillMd(entry.wrapperMd, home, root).length === 0) note(entry.name, entry.wrapperMd, WRAPPER_FILE);
    for (const wrapped of entry.wraps ?? []) {
      const target = byName.get(wrapped);
      if (!target) note(wrapped, '(對照表沒有這個 skill)', entry.name);
      else if (resolveSkillMd(target.skillMd, home, root).length === 0) note(target.name, target.skillMd, entry.name);
    }
  }
  return { missing };
}

/** 把缺少的位置整理成開場警告。不超過 MAX_CONTEXT_CHARS。 */
export function buildWarning(missing) {
  const lines = missing.map((m) =>
    m.via === WRAPPER_FILE
      ? `- ${m.skill}：包裝 skill 的檔案找不到，位置 ${m.pattern}`
      : `- ${m.skill}${m.via ? `（${m.via} 包裝的原檔）` : ''}：找不到，樣式 ${m.pattern}`,
  );
  const head = [
    '[skill-flow 警告] 對照表內有 SKILL.md 位置找不到。',
    '主控必須在第一則回覆把這份警告轉述給使用者，並說明受影響的 skill 暫時不能派工。',
    '不要猜路徑，也不要自行安裝或改外掛。找不到的位置：',
  ].join('\n');
  let text = `${head}\n${lines.join('\n')}`;
  if (text.length > MAX_CONTEXT_CHARS) {
    const kept = [];
    let size = head.length + 1;
    for (const l of lines) {
      if (size + l.length + 1 > MAX_CONTEXT_CHARS - 80) break;
      kept.push(l);
      size += l.length + 1;
    }
    text = `${head}\n${kept.join('\n')}\n（另有 ${lines.length - kept.length} 項未列出）`;
  }
  return text;
}

export async function main(env = process.env, write = (s) => process.stdout.write(s)) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, 'session-start-check', null, input.error);
      return 0;
    }
    const parts = [];
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, 'session-start-check', event, error);
    } else {
      const home = env.SKILL_FLOW_HOME || os.homedir();
      const { missing } = checkLocations(map, { home, root: defaultRoot(env) });
      if (missing.length > 0) {
        appendRecord(decisionLogPath(defaultLogDir(env), event.session_id), {
          ...baseRecord('location-check', event),
          missing: missing.map((m) => ({ skill: m.skill, via: m.via })),
        });
        parts.push(buildWarning(missing));
      }
    }
    // 流程第一步卡（#573）：只給主控。卡的來源是說明文件，讀不到時只記錄。
    if (isController(defaultLogDir(env), event)) {
      const card = readCard(env, event);
      if (card) parts.push(card);
    }
    if (parts.length === 0) return 0;
    write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: parts.join('\n\n') } })}\n`);
  } catch (e) {
    logError(env, 'session-start-check', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}

// SessionStart hook：對話開始時做兩項檢查。
// 一、對照表的每個 SKILL.md 位置都找得到（#304）。
// 二、旗標檢查（#704，規格 #699）：對照表 flagSkills 名單內每個 skill 的每個已安裝外掛版本，檔頭不能有
//     `disable-model-invocation: true`。外掛更新可能把旗標蓋回來，蓋回來時警告附上重套指令。
// 有問題時，把警告放進 additionalContext（開場內容），要求主控在第一則回覆轉述給使用者。兩項警告合成同一則。
// 全部乾淨時不輸出任何內容。一個外掛版本都找不到時，不另外警告旗標。
// 永遠結束碼 0：出錯、對照表讀不到時放行，並在 errors.jsonl 留一筆紀錄。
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
import fs from 'node:fs';
import { isController, readCard } from './first-step-card.mjs';
import { findSkillFile, flagSkillNames, inspect, installedVersions } from './reapply-flags.mjs';

// SessionStart 的 additionalContext 每個欄位上限 10,000 字元。留餘裕。
export const MAX_CONTEXT_CHARS = 9000;

/**
 * 檢查對照表的位置。每個 skill 檢查自己的 SKILL.md，內含其他 skill 的項目（wraps）再檢查被內含的 skill 的原檔。
 * 回傳 { missing }。missing 的每一項是 { skill, pattern, via }，via 是 null（自己的位置）或內含它的 skill 名稱。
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
    for (const wrapped of entry.wraps ?? []) {
      const target = byName.get(wrapped);
      if (!target) note(wrapped, '(對照表沒有這個 skill)', entry.name);
      else if (resolveSkillMd(target.skillMd, home, root).length === 0) note(target.name, target.skillMd, entry.name);
    }
  }
  return { missing };
}

export const REAPPLY_COMMAND = 'npm run skill-flow:reapply-flags';

/**
 * 旗標檢查。對名單內每個 skill 的每個已安裝外掛版本讀 frontmatter，找出仍有旗標的檔案。
 * 回傳 { flagged }。flagged 的每一項是 { skill, versions }，versions 已排序、不重複。
 * 一個外掛版本都找不到時 flagged 是空陣列。單一檔案讀不到時略過，並呼叫 onError。
 */
export function checkFlags(map, { home = os.homedir(), onError = () => {} } = {}) {
  const names = flagSkillNames(map);
  const versions = installedVersions(home);
  const flagged = [];
  if (names.length === 0 || versions.length === 0) return { flagged };
  for (const skill of names) {
    const hit = new Set();
    for (const v of versions) {
      const file = findSkillFile(v.skillsDir, skill);
      if (!file) continue;
      try {
        if (inspect(fs.readFileSync(file).toString('latin1')).status === 'flagged') hit.add(v.version);
      } catch (e) {
        onError(e);
      }
    }
    if (hit.size > 0) flagged.push({ skill, versions: [...hit].sort() });
  }
  return { flagged };
}

/**
 * 把缺少的位置與仍有旗標的 skill 整理成同一則開場警告。不超過 MAX_CONTEXT_CHARS。
 * flagged 是 checkFlags 的回傳項目。兩者都空時回傳空字串。
 * 超過字元上限時，旗標段落優先保留，各段寫出未列出的筆數。
 */
export function buildWarning(missing = [], flagged = []) {
  const locItems = missing.map((m) => `- ${m.skill}${m.via ? `（${m.via} 內含的原檔）` : ''}：找不到，樣式 ${m.pattern}`);
  const flagItems = flagged.map((f) => `- ${f.skill}（版本 ${f.versions.join('、')}）`);
  const flagRules = [
    '重套之前，主控改讀 skill 原檔全文做事，工作不停。',
    '主控不自己執行重套指令，除非使用者要求。',
    '仍有旗標的 skill 與版本：',
  ];
  const locIntro = [
    '主控必須在第一則回覆把這份警告轉述給使用者，並說明受影響的 skill 暫時不能派工。',
    '不要猜路徑，也不要自行安裝或改外掛。找不到的位置：',
  ];
  const sections = [];
  let lead;
  if (locItems.length > 0 && flagItems.length > 0) {
    lead = ['[skill-flow 警告] 開場檢查有兩項問題。主控必須在第一則回覆把這份警告轉述給使用者。'];
    sections.push({
      intro: ['一、對照表內有 SKILL.md 位置找不到。受影響的 skill 暫時不能派工。不要猜路徑，也不要自行安裝或改外掛。找不到的位置：'],
      items: locItems,
      more: (n) => `（另有 ${n} 項未列出）`,
    });
    sections.push({
      intro: [
        `二、外掛更新把 skill 檔頭的旗標 disable-model-invocation: true 蓋回來了。轉述時附上重套指令：${REAPPLY_COMMAND}`,
        ...flagRules,
      ],
      items: flagItems,
      more: (n) => `（另有 ${n} 筆旗標未列出）`,
    });
  } else if (locItems.length > 0) {
    lead = ['[skill-flow 警告] 對照表內有 SKILL.md 位置找不到。'];
    sections.push({ intro: locIntro, items: locItems, more: (n) => `（另有 ${n} 項未列出）` });
  } else if (flagItems.length > 0) {
    lead = ['[skill-flow 警告] 外掛更新把 skill 檔頭的旗標 disable-model-invocation: true 蓋回來了。'];
    sections.push({
      intro: [`主控必須在第一則回覆把這份警告轉述給使用者，並附上重套指令：${REAPPLY_COMMAND}`, ...flagRules],
      items: flagItems,
      more: (n) => `（另有 ${n} 筆旗標未列出）`,
    });
  } else {
    return '';
  }
  const fixed = [...lead, ...sections.flatMap((s) => s.intro)].join('\n').length + sections.length * 80;
  // 旗標段落優先配額：先從最後一段（旗標）開始分配字元，剩下的給前面的段落。
  let budget = MAX_CONTEXT_CHARS - fixed;
  const kept = sections.map(() => 0);
  for (let i = sections.length - 1; i >= 0; i--) {
    for (const item of sections[i].items) {
      if (item.length + 1 > budget) break;
      budget -= item.length + 1;
      kept[i] += 1;
    }
  }
  const out = [...lead];
  sections.forEach((sec, i) => {
    out.push(...sec.intro, ...sec.items.slice(0, kept[i]));
    if (kept[i] < sec.items.length) out.push(sec.more(sec.items.length - kept[i]));
  });
  return out.join('\n');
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
      }
      let flagged = [];
      try {
        flagged = checkFlags(map, { home, onError: (e) => logError(env, 'session-start-check', event, e) }).flagged;
      } catch (e) {
        logError(env, 'session-start-check', event, e);
      }
      if (flagged.length > 0) {
        appendRecord(decisionLogPath(defaultLogDir(env), event.session_id), {
          ...baseRecord('flag-check', event),
          flagged,
        });
      }
      if (missing.length > 0 || flagged.length > 0) parts.push(buildWarning(missing, flagged));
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

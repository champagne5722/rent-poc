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
import { compareProgress } from './progress-sheet.mjs';
import { isController, readCard } from './first-step-card.mjs';
import { flagSkillNames, reapply } from './reapply-flags.mjs';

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
  const { results } = reapply({ home, names: flagSkillNames(map), check: true });
  const hits = new Map();
  for (const r of results) {
    if (r.cause) onError(r.cause);
    if (r.status !== 'flagged') continue;
    if (!hits.has(r.name)) hits.set(r.name, new Set());
    hits.get(r.name).add(r.version);
  }
  return { flagged: [...hits].map(([skill, versions]) => ({ skill, versions: [...versions].sort() })) };
}

/**
 * 把缺少的位置與仍有旗標的 skill 整理成同一則開場警告。不超過 MAX_CONTEXT_CHARS。
 * flagged 是 checkFlags 的回傳項目。兩者都空時回傳空字串。
 * 超過字元上限時，旗標段落優先保留，各段寫出未列出的筆數。
 */
export function buildWarning(missing = [], flagged = []) {
  const relay = '主控必須在第一則回覆把這份警告轉述給使用者';
  const locFix = '不要猜路徑，也不要自行安裝或改外掛。找不到的位置：';
  const locCause = '對照表內有 SKILL.md 位置找不到。';
  const flagCause = '外掛更新把 skill 檔頭的旗標 disable-model-invocation: true 蓋回來了。';
  const flagRules = [
    '重套之前，主控改讀 skill 原檔全文做事，工作不停。',
    '主控不自己執行重套指令，除非使用者要求。',
    '仍有旗標的 skill 與版本：',
  ];
  // 每一段有兩種寫法：單獨出現（alone，自己帶標頭與轉述句）與兩段並存（paired，編號，轉述句放在總標頭）。
  const all = [
    {
      items: missing.map((m) => `- ${m.skill}${m.via ? `（${m.via} 內含的原檔）` : ''}：找不到，樣式 ${m.pattern}`),
      more: (n) => `（另有 ${n} 項未列出）`,
      alone: { lead: locCause, intro: [`${relay}，並說明受影響的 skill 暫時不能派工。`, locFix] },
      paired: { intro: [`一、${locCause}受影響的 skill 暫時不能派工。${locFix}`] },
    },
    {
      items: flagged.map((f) => `- ${f.skill}（版本 ${f.versions.join('、')}）`),
      more: (n) => `（另有 ${n} 筆旗標未列出）`,
      alone: { lead: flagCause, intro: [`${relay}，並附上重套指令：${REAPPLY_COMMAND}`, ...flagRules] },
      paired: { intro: [`二、${flagCause}轉述時附上重套指令：${REAPPLY_COMMAND}`, ...flagRules] },
    },
  ].filter((sec) => sec.items.length > 0);
  if (all.length === 0) return '';
  const paired = all.length > 1;
  const lead = [`[skill-flow 警告] ${paired ? `開場檢查有兩項問題。${relay}。` : all[0].alone.lead}`];
  const sections = all.map((sec) => ({ ...sec, intro: paired ? sec.paired.intro : sec.alone.intro }));
  const fixed = [...lead, ...sections.flatMap((sec) => sec.intro)].join('\n').length + sections.length * 80;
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

const PROGRESS_WARNING = {
  'no-write': '這台電腦還沒有寫入進度表的紀錄，程式不知道進度表是不是最新。',
  stale: '最近一次寫入進度表的內容，和票現在算出的不同（進度表過期）。',
};

/** 對話開始時比對一次專案進度（#677，S2-01）。對得上、查不到 GitHub 或出錯時回傳 null，出錯與查不到只記錄。 */
export async function progressWarning(env, event, deps = {}) {
  try {
    const r = await compareProgress({ logDir: defaultLogDir(env), cwd: defaultRoot(env), ...deps });
    appendRecord(decisionLogPath(defaultLogDir(env), event?.session_id), { ...baseRecord('progress-check', event), state: r.state });
    if (!PROGRESS_WARNING[r.state]) return null;
    return [
      '[skill-flow 警告] 專案進度和票對不上。',
      `${PROGRESS_WARNING[r.state]}主控必須在第一則回覆轉述給使用者。`,
      '補法：執行 `node scripts/hooks/skill-flow/progress-sheet.mjs`，把輸出的 payload（只改 base）用 Claude Docs 連接器的 update 寫進「rent-poc 專案管理」。說明在 docs/agents/pm-dashboard.md。',
    ].join('\n');
  } catch (e) {
    logError(env, 'session-start-check', event, e);
    return null;
  }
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
    // 專案進度比對（#677，S2-01）：進度表和票對不上時，警告主控。對照表有登記 S2-01 才查。
    if (map?.checks?.['S2-01'] && env.SKILL_FLOW_NO_PROGRESS !== '1') {
      const w = await progressWarning(env, event);
      if (w) parts.push(w);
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

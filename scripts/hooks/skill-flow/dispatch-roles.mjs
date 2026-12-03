// 派工分工與巢狀 skill 規則（#314）。規格是 #298。
// 在 #305 的派工規則之上再加三條，輸入事件與對照表，輸出決策，不依賴 Claude Code：
//   一、判斷派工來源（主控、工作對話、子代理），讓三種來源的派工都經過同一道閘門，並在決策紀錄標出來源。
//   二、對照表標為只能在主對話執行的 skill（立地圖、關票、對打收斂、定案、交接），派給工作對話或子代理時擋下。
//   三、對照表標了 reportRequired 的調研 skill，派工指令必須用「報告位置：<絕對路徑>」指定報告放哪裡。
// 共用函式留在 lib.mjs 與 dispatch-rules.mjs，這裡只放 #314 的新邏輯。
import os from 'node:os';
import { roleOf } from './artifact-gate-lib.mjs';
import { evaluateDispatch } from './dispatch-rules.mjs';
import { dispatchMessage, isEnforced } from './lib.mjs';
import { checkPreconditions } from './precondition-lib.mjs';

export const EXECUTORS = ['主對話', '工作對話', '子代理', 'CI'];
export const MAIN_ONLY_MESSAGE_HINT = '需要使用者決定的問題，由主控在主對話問使用者。';

/** 對照表一項的執行者清單。`runIn` 可寫成「工作對話或子代理」或「工作對話當協調者」，取其中出現的標記。 */
export function executorsOf(entry) {
  const text = typeof entry?.runIn === 'string' ? entry.runIn : '';
  return EXECUTORS.filter((x) => text.includes(x));
}

/** 只能在主對話執行的 skill 名稱：執行者只有「主對話」。 */
export function mainOnlySkills(map) {
  return (map?.skills ?? []).filter((e) => {
    const ex = executorsOf(e);
    return ex.length === 1 && ex[0] === '主對話';
  }).map((e) => e.name);
}

/**
 * 派工來源。事件有 agent_id 是子代理（含子代理再派出的下一層，hook 在每一層都會執行）。
 * 沒有 agent_id 但對話有工作對話標記是工作對話。其餘一律視為主控。
 */
export function dispatchSource(logDir, event) {
  if (event?.agent_id) return 'subagent';
  try {
    return roleOf(logDir, event) === 'worker' ? 'worker' : 'controller';
  } catch {
    return 'controller';
  }
}

/** 取出派工指令的「報告位置：」。沒有、是範本佔位字、或不是絕對路徑（`/` 或 `~/` 開頭）時回傳 null。 */
export function parseReportLocation(prompt) {
  if (typeof prompt !== 'string') return null;
  const m = prompt.match(/^[ \t>*-]*(?:報告位置|報告路徑|report(?:[ _-]?(?:path|location))?)[ \t]*[:：][ \t]*(.+)$/im);
  if (!m) return null;
  const value = m[1].trim();
  if (/[<>＜＞]/.test(value)) return null;
  return value.startsWith('/') || value.startsWith('~/') ? value : null;
}

function violation(map, home, level, reason, skill, lines) {
  return {
    action: level,
    reason,
    skill,
    message: dispatchMessage(map, { head: lines, skill, home }),
  };
}

/**
 * 判斷一次派工：先套 #305 的派工規則，通過後再套來源標示、主對話限定與報告位置。
 * 回傳 { action: allow | warn | block, reason?, skill?, message?, parsed?, source }。enforce 不是 true 時，違規回傳 warn。
 */
export function evaluateDispatchRoles(event, map, { home = os.homedir(), logDir, fetchTicket } = {}) {
  const base = evaluateDispatch(event, map, { home });
  const source = dispatchSource(logDir, event);
  if (base.action !== 'allow' || !base.parsed || !map) return { ...base, source };
  const level = isEnforced(map) ? 'block' : 'warn';
  const { parsed } = base;
  const entries = parsed.skills.map((name) => map.skills.find((e) => e.name === name)).filter(Boolean);

  const mainOnly = mainOnlySkills(map);
  const wrong = entries.find((e) => mainOnly.includes(e.name));
  if (wrong) {
    return {
      ...violation(map, home, level, 'main-conversation-only', wrong.name, [
        `派工被擋下：skill「${wrong.name}」（${wrong.stage ?? wrong.scenario}）必須留在主對話，不能派給工作對話或子代理。`,
        '立地圖、關票、對打收斂、定案與交接都留在主對話，由主控自己執行。',
        MAIN_ONLY_MESSAGE_HINT,
      ]),
      parsed,
      source,
    };
  }

  const needsReport = entries.find((e) => e.reportRequired === true);
  if (needsReport && !parseReportLocation(event.tool_input.prompt)) {
    return {
      ...violation(map, home, level, 'missing-report-location', needsReport.name, [
        `派工被擋下：skill「${needsReport.name}」是調研，指令必須寫明報告放在哪裡。`,
        '在指令加一行「報告位置：<絕對路徑>」，路徑放在共用筆記資料夾，以 / 或 ~/ 開頭。不寫報告位置時，報告會落在工作目錄。',
      ]),
      parsed,
      source,
    };
  }

  // 前置檢查（#574）：調研、原型與規格的派工必須掛在地圖或規格底下。出錯一律放行。
  let pre = null;
  try {
    pre = checkPreconditions(parsed, map, { fetchTicket });
  } catch {
    pre = { status: 'unknown', reason: 'precondition-error', skill: parsed.skills[0] };
  }
  if (pre?.status === 'block') {
    return { ...violation(map, home, level, pre.reason, pre.skill, pre.lines), parsed, source };
  }
  const precondition = pre ? { reason: pre.reason, skill: pre.skill, action: pre.status === 'ok' ? 'allow' : 'note' } : undefined;
  return { ...base, source, ...(precondition ? { precondition } : {}) };
}

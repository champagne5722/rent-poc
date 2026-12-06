// 派工分工與巢狀 skill 規則（#314）。規格是 #298。
// 在 #305 的派工規則之上再加三條，輸入事件與對照表，輸出決策，不依賴 Claude Code：
//   一、判斷派工來源（主控、工作對話、子代理），讓三種來源的派工都經過同一道閘門，並在決策紀錄標出來源。
//   二、對照表標為只能在主對話執行的 skill（立地圖、關票、對打收斂、定案、handoff、wizard），派給工作對話或子代理時擋下。
//   三、對照表標了 reportRequired 的調研 skill，派工指令必須用「報告位置：docs/research/<檔名>」指定報告放哪裡（#629）。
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

export const REPORT_DIR = 'docs/research/';

/** 取出派工指令的「報告位置：」。沒有寫這一行（或值是空的）時回傳 null。值原樣回傳，是否合格由 classifyReportLocation 判斷。 */
export function parseReportLocation(prompt) {
  if (typeof prompt !== 'string') return null;
  const m = prompt.match(/^[ \t>*-]*(?:報告位置|報告路徑|report(?:[ _-]?(?:path|location))?)[ \t]*[:：][ \t]*(.+)$/im);
  return m ? m[1].trim() : null;
}

/**
 * 判斷報告位置（#629）。回傳 ok、placeholder（佔位文字）、home（家目錄開頭）、absolute（絕對路徑）、other-folder（其他資料夾）。
 * 只有 repo 的 docs/research/ 下、且檔名不為空、路徑不含 `..` 的相對路徑是 ok。
 */
export function classifyReportLocation(value) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (/[<>＜＞]/.test(v)) return 'placeholder';
  if (v.startsWith('~')) return 'home';
  if (v.startsWith('/')) return 'absolute';
  const parts = v.split('/');
  if (v.startsWith(REPORT_DIR) && !parts.includes('..') && !parts.includes('.') && parts.at(-1) !== '') return 'ok';
  return 'other-folder';
}

const REPORT_PROBLEM = {
  placeholder: '報告位置還是範本的佔位文字。',
  home: '報告位置是家目錄開頭的路徑。',
  absolute: '報告位置是絕對路徑。',
  'other-folder': `報告位置不在 ${REPORT_DIR} 下，是其他資料夾的路徑。`,
};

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
      ...violation(map, home, level, 'main-conversation-only', wrong.name, wrong.startedBy
        ? [
          `派工被擋下：skill「${wrong.name}」（${wrong.stage ?? wrong.scenario}）只能由${wrong.startedBy}啟動，不能派給工作對話或子代理。`,
          `派工指令不指名它。${wrong.startedBy}下指令時，才在主對話執行。`,
        ]
        : [
          `派工被擋下：skill「${wrong.name}」（${wrong.stage ?? wrong.scenario}）必須留在主對話，不能派給工作對話或子代理。`,
          '立地圖、關票、對打收斂與定案都留在主對話，由主控自己執行。',
          MAIN_ONLY_MESSAGE_HINT,
        ]),
      parsed,
      source,
    };
  }

  const needsReport = entries.find((e) => e.reportRequired === true);
  if (needsReport) {
    const location = parseReportLocation(event.tool_input.prompt);
    if (location === null) {
      return {
        ...violation(map, home, level, 'missing-report-location', needsReport.name, [
          `派工被擋下：skill「${needsReport.name}」是調研，指令必須寫明報告放在哪裡。`,
          `在指令加一行「報告位置：${REPORT_DIR}<檔名>.md」，值是 repo 的 ${REPORT_DIR} 下的相對路徑。不寫報告位置時，報告會落在工作目錄。`,
        ]),
        parsed,
        source,
      };
    }
    const kind = classifyReportLocation(location);
    if (kind !== 'ok') {
      return {
        ...violation(map, home, level, 'invalid-report-location', needsReport.name, [
          `派工被擋下：skill「${needsReport.name}」是調研，${REPORT_PROBLEM[kind]}`,
          `正確的寫法：「報告位置：${REPORT_DIR}<檔名>.md」。值必須是 repo 的 ${REPORT_DIR} 下的相對路徑，不含 ..。`,
        ]),
        parsed,
        source,
      };
    }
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

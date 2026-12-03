// 流程第一步卡與提示提醒（#573）。規格是 #298。
// 卡只有一個來源：README.md 最前面，起訖標記之間的文字。開場交付與測試都從那裡讀。
// 這個檔案的函式永遠不丟例外：出錯時回傳 null 或 false，呼叫端放行，使用者的提示與對話開場不受影響。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roleOf } from './artifact-gate-lib.mjs';
import { logError } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CARD_START = '<!-- first-step-card:start -->';
export const CARD_END = '<!-- first-step-card:end -->';
export const MAX_REMINDER_CHARS = 400;
export const REMINDER =
  'skill-flow 提醒：先判斷這則提示在流程的哪一步。它是新需求時，先查有沒有涵蓋它的地圖，再照「流程第一步卡」選第一個 skill，之後才動手或派工。卡在 scripts/hooks/skill-flow/README.md 最前面，開場已交付全文。這則提示只是接續目前的工作時，照原計畫做。';

/** 卡的檔案。測試用 SKILL_FLOW_CARD_FILE 指到別處。 */
export const cardFile = (env = process.env) => env.SKILL_FLOW_CARD_FILE || path.join(here, 'README.md');

/**
 * 讀卡的全文（不含起訖標記）。讀不到檔案或沒有標記時回傳 null，並在 errors.jsonl 留一筆紀錄。
 */
export function readCard(env = process.env, event = null) {
  try {
    const text = fs.readFileSync(cardFile(env), 'utf8');
    const start = text.indexOf(CARD_START);
    const end = text.indexOf(CARD_END);
    if (start === -1 || end === -1 || end < start) {
      logError(env, 'first-step-card', event, `說明文件沒有流程第一步卡的起訖標記：${cardFile(env)}`);
      return null;
    }
    return text.slice(start + CARD_START.length, end).trim() || null;
  } catch (e) {
    logError(env, 'first-step-card', event, e);
    return null;
  }
}

/** 這個事件的發出者是不是主控。工作對話與子代理不是。讀標記失敗時當作不是，不交付。 */
export function isController(logDir, event) {
  try {
    return !event?.agent_id && roleOf(logDir, event) === 'controller';
  } catch {
    return false;
  }
}

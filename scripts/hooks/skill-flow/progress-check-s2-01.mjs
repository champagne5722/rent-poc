// 上線前試跑用的檢查模組（#677）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/progress-check-s2-01.mjs
// 試跑讀過去的對話紀錄，沒辦法還原當時票的狀態，所以摘要值不能比。試跑改查它的必要條件：
// 這個回合有五種觸發之一時，觸發之後必須寫過進度表。
// 寫進度表的活動是 progress-write，由 extractProofActivities 從工具呼叫重建。
// 試跑的結果因此是「正式檢查最少會擋下的回合」。不連線，不讀 GitHub。
import { PROGRESS_TRIGGER_KINDS } from './progress-checks.mjs';

const check = {
  id: 'S2-01',
  evaluate: (event, ctx) => {
    if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
    const acts = ctx.records().filter((r) => r?.type === 'activity');
    const lastTrigger = acts.findLastIndex((r) => PROGRESS_TRIGGER_KINDS.includes(r.kind));
    if (lastTrigger < 0) return { violation: false, reason: 'no-trigger' };
    const lastWrite = acts.findLastIndex((r) => ['progress-write', 'progress-update'].includes(r.kind));
    if (lastWrite > lastTrigger) return { violation: false, reason: 'write-after-trigger' };
    return { violation: true, reason: 'no-write', message: 'S2-01 試跑：觸發之後沒有寫進度表。' };
  },
};

export default check;

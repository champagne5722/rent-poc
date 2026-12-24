// 上線前試跑用的檢查模組（#678）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/atlas-fresh-check-s2-02.mjs
// 結束回合的回覆一律改在目前這個 repo 判斷（對話紀錄裡的 cwd 常是已刪除的 worktree），所以試跑反映的是這台電腦現在的目錄與頁面。
// 試跑的紀錄時間是試跑當下，查不出「這個對話開始之後才有的提交」，所以「提交後沒發佈」那一條試跑看不到，由單元測試覆蓋。
// 工具呼叫只交給輸出工具表有 S2-02 的工具（與正式的 tool-gate.mjs 一致），結束回合的回覆照樣交給檢查。
import { createAtlasFreshCheck } from './atlas-fresh-checks.mjs';
import { findOutputTool } from './tool-gate.mjs';

const inner = createAtlasFreshCheck().s202;

const check = {
  id: inner.id,
  evaluate: (event, ctx) => {
    if (event?.hook_event_name !== 'Stop' && !findOutputTool(ctx?.map, event?.tool_name)?.checks?.includes(inner.id)) return { violation: false, reason: 'not-applicable' };
    // 試跑把狀態設成 block，結束回合的部分會被當成「由 S1-06 查」而略過，所以對檢查本身把狀態還原成 log-only
    const asLog = { ...ctx, map: { ...ctx?.map, checks: { ...ctx?.map?.checks, [inner.id]: { status: 'log-only' } } } };
    return inner.evaluate(event?.hook_event_name === 'Stop' ? { ...event, cwd: process.cwd() } : event, asLog);
  },
};

export default check;

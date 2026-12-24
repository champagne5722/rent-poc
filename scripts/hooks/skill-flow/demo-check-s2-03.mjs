// 上線前試跑用的檢查模組（#679）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/demo-check-s2-03.mjs
// 試跑讀的是過去的對話紀錄，沒辦法還原當時票與 demo 的狀態。
// 所以 GitHub 的部分用「現在」的狀態判斷。結束回合的回覆一律改在目前這個 repo 判斷。
// 條件不變：這個回合寫過進度表才查。試跑的結果因此是「這些回合若現在結束，會被擋下幾次」。
import { createDemoCheck } from './demo-checks.mjs';

const inner = createDemoCheck();

const check = {
  id: inner.id,
  evaluate: (event, ctx) => inner.evaluate(event?.hook_event_name === 'Stop' ? { ...event, cwd: process.cwd() } : event, ctx),
};

export default check;

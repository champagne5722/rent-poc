// 上線前試跑用的檢查模組（#1364）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/review-check-s2-10.mjs
// 試跑用 gh 唯讀查真實的 PR 與留言（已合併的 PR 照樣查得到，比對基準用合併前的 dev）。
// 紀錄裡的工作目錄（worktree）多半已經不存在，所以試跑一律用目前的目錄查；環境檢查（gh、工作目錄存在）只在閘門做。
import review from './review-checks.mjs';

const trialCheck = { id: review.id, evaluate: (event) => review.evaluate({ ...event, cwd: process.cwd() }) };

export default trialCheck;

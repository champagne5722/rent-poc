// 上線前試跑用的檢查模組（#1365）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/shadcn-check-s2-11.mjs
// 紀錄裡的工作目錄（worktree）多半已經不存在，不存在時用目前的目錄判斷「在不在專案內」與固定的版本。
import fs from 'node:fs';
import check from './shadcn-checks.mjs';

const trialCheck = {
  id: check.id,
  evaluate: (event, ctx) => check.evaluate({ ...event, cwd: event.cwd && fs.existsSync(event.cwd) ? event.cwd : process.cwd() }, ctx),
};

export default trialCheck;

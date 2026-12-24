// 上線前試跑用的檢查模組（#1364）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/review-check-s2-10.mjs
// 試跑用 gh 唯讀查真實的 PR 與留言（已合併的 PR 照樣查得到，比對基準用合併前的 dev）。查不到的算放行。
export { default } from './review-checks.mjs';

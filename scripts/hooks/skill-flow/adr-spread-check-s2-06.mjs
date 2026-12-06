// 上線前試跑用的檢查模組（#682）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/adr-spread-check-s2-06.mjs
// 試跑會用 gh 查真實的 PR 與票（已合併的 PR 照樣查得到）。票的狀態是現在的，不是當時的。查不到的算放行。
export { default } from './adr-spread-checks.mjs';

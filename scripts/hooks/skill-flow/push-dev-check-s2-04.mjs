// 上線前試跑用的檢查模組（#680）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/push-dev-check-s2-04.mjs
// 試跑的事件沒有 cwd，所以沒寫分支的推送一律放行（原因代號 branch-unknown）。只有明寫 dev 的推送會被算成擋下。
export { default } from './push-dev-checks.mjs';

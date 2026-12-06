// 上線前試跑用的檢查模組（#686）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/error-log-check-s2-09.mjs
import { createErrorLogCheck } from './error-log-checks.mjs';

export default createErrorLogCheck();

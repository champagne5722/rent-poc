// 上線前試跑用的檢查模組（#674）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/ticket-text-check-r05.mjs
import { createQuestionChecks } from './ticket-text-checks.mjs';

export default createQuestionChecks().r05;

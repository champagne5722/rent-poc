// 上線前試跑用的檢查模組（#675）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/answer-check-s1-07.mjs
import { createAnswerCheck } from './answer-checks.mjs';

export default createAnswerCheck();

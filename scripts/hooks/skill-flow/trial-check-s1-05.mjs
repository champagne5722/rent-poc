// 試跑用的入口（#665）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/trial-check-s1-05.mjs
import { createFinalCommentChecks } from './final-comment-checks.mjs';

export default createFinalCommentChecks().s105;

// 試跑用的入口（#665）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/trial-check-s1-04.mjs
import { createFinalCommentChecks } from './final-comment-checks.mjs';

export default createFinalCommentChecks().s104;

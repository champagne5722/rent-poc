// 上線前試跑用的檢查模組（#681）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/spec-edit-check-s2-05.mjs
import { createSpecEditCheck } from './spec-edit-checks.mjs';

export default createSpecEditCheck();

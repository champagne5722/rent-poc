// 上線前試跑用的檢查模組（#681）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/basis-line-check-s2-05.mjs
import { createBasisLineCheck } from './basis-line-checks.mjs';

export default createBasisLineCheck();

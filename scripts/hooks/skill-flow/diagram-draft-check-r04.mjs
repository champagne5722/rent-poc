// 上線前試跑用的檢查模組（#673）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/diagram-draft-check-r04.mjs
import { createDiagramDraftCheck } from './diagram-draft-checks.mjs';

export default createDiagramDraftCheck();

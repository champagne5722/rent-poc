// 主控結束回合的檢查清單（#668）。新的檢查把自己的 { id, evaluate } 加進 createStopChecks 的回傳陣列。
// 擋下的次數（同一個回合最多 2 次）與 [skip-flow] 由 stop-lib.mjs 的 runStopChecks 共用，檢查自己不處理。
// 做法：1. 對照表的 checks 登記狀態 log-only。2. 在下面的陣列加一筆。3. 在 README 的檢查表加一列。
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './atlas-checks.mjs';
import { createAnswerCheck } from './answer-checks.mjs';
import { createAtlasFreshCheck } from './atlas-fresh-checks.mjs';
import { createChatCommandCheck } from './chat-command-check.mjs';
import { createAuditCheck } from './decision-audit-checks.mjs';
import { createDemoCheck } from './demo-checks.mjs';
import { createDiagramDraftCheck } from './diagram-draft-checks.mjs';
import { createErrorLogCheck } from './error-log-checks.mjs';
import { createProgressCheck } from './progress-checks.mjs';
import { PROOF_REGISTRY, createProofChecks, parseProofRegistry } from './proof-checks.mjs';
import { createSpecEditCheck } from './spec-edit-checks.mjs';
import { createQuestionChecks } from './ticket-text-checks.mjs';

/** 證明登記表有名稱以 name 開頭、而且已生效的列。讀不到登記表時回傳 false。 */
function rowInEffect(event, deps, name) {
  try {
    const cwd = event?.cwd || process.cwd();
    const text = deps.readRegistry ? deps.readRegistry({ cwd }) : fs.readFileSync(path.join(repoRoot(cwd), PROOF_REGISTRY), 'utf8');
    return parseProofRegistry(text).some((r) => r.inEffect && r.name.startsWith(name));
  } catch {
    return false;
  }
}

/**
 * 包一道檢查：對照表登記它是 block，而且 S1-06 有對應的列擋下時，這裡不判斷，回報 covered-by-s1-06。
 * 其他情況照原本的判斷（log-only 時只記錄）。covered(event, ctx) 預設永遠成立，登記表的列要看條件時才傳。
 */
function coveredByS106(check, covered = () => true) {
  return {
    id: check.id,
    evaluate: (event, ctx) => (ctx.map?.checks?.[check.id]?.status === 'block' && covered(event, ctx) ? { violation: false, reason: 'covered-by-s1-06' } : check.evaluate(event, ctx)),
  };
}

/** deps 只給測試注入假的 GitHub 查詢與讀檔函式。 */
export function createStopChecks(deps = {}) {
  // S2-01（#677）：block 時由 S1-06 的專案進度列擋下
  const progress = coveredByS106(createProgressCheck(deps.progress));
  // S2-03（#679）：block 時由 S1-06 的產品 demo 列擋下
  const demo = coveredByS106(createDemoCheck(deps.demo));
  // S2-07（#685）：證明登記表的「查核報告」列生效、而且 S2-07 是 block 時，由 S1-06 的那一列擋下
  const audit = coveredByS106(createAuditCheck(deps.audit), (event) => rowInEffect(event, deps, '查核報告'));
  // S2-09（#686）：證明登記表的「出錯紀錄」列生效、而且 S2-09 是 block 時，由 S1-06 的那一列擋下
  const errorLog = coveredByS106(createErrorLogCheck(deps), (event) => rowInEffect(event, deps, '出錯紀錄'));
  return [createProofChecks({ ...deps, errorLog: { readLog: deps.readLog } }).s106, progress, demo, createChatCommandCheck(), createQuestionChecks(deps).r05, createDiagramDraftCheck(deps), createAnswerCheck(), errorLog, createAtlasFreshCheck(deps.fresh ? { deps: deps.fresh } : {}).s202, createSpecEditCheck(deps), audit];
}

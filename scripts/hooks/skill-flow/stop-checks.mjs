// 主控結束回合的檢查清單（#668）。之後 R-03、R-04、R-05、S1-07 各把自己的 { id, evaluate } 加進這裡。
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

function auditRowInEffect(event, deps) {
  try {
    const cwd = event?.cwd || process.cwd();
    const text = deps.readRegistry ? deps.readRegistry({ cwd }) : fs.readFileSync(path.join(repoRoot(cwd), PROOF_REGISTRY), 'utf8');
    return parseProofRegistry(text).some((r) => r.inEffect && r.name.startsWith('查核報告'));
  } catch {
    return false;
  }
}

/** deps 只給測試注入假的 GitHub 查詢與讀檔函式。 */
export function createStopChecks(deps = {}) {
  // S2-01（#677）：block 時由 S1-06 的專案進度列擋下，這裡只在 log-only 時記錄
  const s201 = createProgressCheck(deps.progress);
  const progress = {
    id: s201.id,
    evaluate: (event, ctx) => (ctx.map?.checks?.['S2-01']?.status === 'block' ? { violation: false, reason: 'covered-by-s1-06' } : s201.evaluate(event, ctx)),
  };
  // S2-03（#679）：block 時由 S1-06 的產品 demo 列擋下，這裡只在 log-only 時記錄
  const s203 = createDemoCheck(deps.demo);
  const demo = {
    id: s203.id,
    evaluate: (event, ctx) => (ctx.map?.checks?.['S2-03']?.status === 'block' ? { violation: false, reason: 'covered-by-s1-06' } : s203.evaluate(event, ctx)),
  };
  // S2-07（#685）：證明登記表的「查核報告」列生效、而且 S2-07 是 block 時，由 S1-06 的那一列擋下，這裡只在其他情況判斷
  const s207 = createAuditCheck(deps.audit);
  const audit = {
    id: s207.id,
    evaluate: (event, ctx) => (ctx.map?.checks?.['S2-07']?.status === 'block' && auditRowInEffect(event, deps) ? { violation: false, reason: 'covered-by-s1-06' } : s207.evaluate(event, ctx)),
  };
  return [createProofChecks(deps).s106, progress, demo, createChatCommandCheck(), createQuestionChecks(deps).r05, createDiagramDraftCheck(deps), createAnswerCheck(), createErrorLogCheck(deps), createAtlasFreshCheck(deps.fresh ? { deps: deps.fresh } : {}).s202, createSpecEditCheck(deps), audit];
}

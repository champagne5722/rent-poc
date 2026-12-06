// S2-05（#681）第三條：圖冊的更新紀錄，這次提交新增的每一筆必須寫出新增或改掉的決定（票號 #<n> 或 ADR-<n>）。
// 在 git commit 之前查，與 S1-10 同一個時間點。只看這次提交新增的紀錄行，舊的紀錄不查。
// 不依賴 Claude Code。讀 diff 的函式可注入，測試不碰 git。
import { ATLAS_README, COMMIT_ALL, commitOps, git, repoRoot } from './atlas-checks.mjs';

export const CHECK_ID = 'S2-05';
const RECORD = /^-\s+\d{4}-\d{2}-\d{2}[：:]/;
const HAS_DECISION = /(?:^|[^A-Za-z0-9])#\d+\b|\bADR[-\s]?\d{1,4}\b/i;

/** 預設的讀取：這次提交新增的更新紀錄行。沒有改圖冊 README 時回傳 []。 */
export function gitAddedRecords({ cwd, command = '' }) {
  const root = repoRoot(cwd);
  const staged = git(root, ['diff', '--cached', '-U0', '--', ATLAS_README]);
  if (staged.error || staged.status !== 0) throw new Error('git diff --cached 失敗');
  let diff = staged.stdout;
  if (!diff.trim() && COMMIT_ALL.test(command)) {
    const all = git(root, ['diff', '-U0', '--', ATLAS_README]);
    if (all.error || all.status !== 0) throw new Error('git diff 失敗');
    diff = all.stdout;
  }
  return diff
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1))
    .filter((l) => RECORD.test(l));
}

/** readAdded({ cwd, command })：回傳這次提交新增的更新紀錄行。 */
export function createAtlasUpdateCheck({ readAdded = gitAddedRecords } = {}) {
  return {
    id: CHECK_ID,
    evaluate: (event) => {
      const ops = commitOps(event);
      if (ops.length === 0) return { violation: false, reason: 'not-commit' };
      const added = readAdded({ cwd: ops[0].cwd, command: ops[0].text });
      if (added.length === 0) return { violation: false, reason: 'no-new-record' };
      const bad = added.filter((l) => !HAS_DECISION.test(l));
      if (bad.length === 0) return { violation: false, reason: 'atlas-record-ok' };
      return {
        violation: true,
        reason: 'atlas-record-no-decision',
        message: [
          `提交被擋下（S2-05）：圖冊的更新紀錄有 ${bad.length} 筆沒有寫出這次新增或改掉的決定。`,
          ...bad.slice(0, 5).map((l) => `- ${l.slice(0, 60)}${l.length > 60 ? '…' : ''}`),
          '缺少：票號（例如 `#604`）或決策紀錄編號（例如 `ADR-0009`）。',
          '補法：在每一筆新增的更新紀錄寫出依據的票號或 ADR 編號，再重新提交。',
        ].join('\n'),
      };
    },
  };
}

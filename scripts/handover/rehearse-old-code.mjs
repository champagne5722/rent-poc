// 舊版程式配新資料庫實跑（#1594 預審必改 2，docs/deployment.md「委託結束的換手」）。
//
// 部署時 migration 先跑、流量後切，中間服務的是舊版程式；退版時也是舊版程式配新資料庫。這支腳本把那個組合真的跑一次：
//   1. 在暫存目錄開一份舊版程式（git worktree，預設 origin/dev）。
//   2. 把這個分支新增或改過的 migration 放進去，測試資料庫因此是新的結構。
//   3. 放進 scripts/handover/old-code/ 的測試與它用到的測試工具，用舊版的 route handler 執行。
// 換手與換回用 scripts/handover/ 的 SQL，和 npm run db:handover 相同。資料庫是 PGlite，不需要 Docker，也不連任何外部服務。
// 結束時移除暫存的工作目錄。成功以 0 結束。
//
// 用法：node scripts/handover/rehearse-old-code.mjs [舊版的 ref]
//   記憶體排程照常適用（scripts/heavy.sh）。合併之後 origin/dev 已經含這張的程式，要演練時改給合併前的 commit。
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ref = process.argv[2] ?? 'origin/dev';
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

const work = mkdtempSync(path.join(os.tmpdir(), 'handover-old-code-'));
const tree = path.join(work, 'tree');
let code = 1;
try {
  const base = git('merge-base', ref, 'HEAD');
  git('worktree', 'add', '--detach', tree, ref);
  console.log(`舊版程式：${ref}（${git('rev-parse', '--short', ref)}）。新資料庫：這個工作目錄的 db/migrations。`);

  // 這個分支相對共同祖先新增或改過的 migration（含還沒提交的）
  const changed = [
    ...git('diff', '--name-only', '--diff-filter=AMR', base, '--', 'db/migrations').split('\n'),
    ...git('ls-files', '--others', '--exclude-standard', '--', 'db/migrations').split('\n'),
  ].filter(Boolean);
  for (const file of changed) cpSync(path.join(root, file), path.join(tree, file));
  console.log(`放進舊版的 migration：${changed.map((f) => path.basename(f)).join('、')}`);

  const testDir = path.join(tree, 'src/app/api/cases');
  mkdirSync(testDir, { recursive: true });
  cpSync(path.join(root, 'scripts/handover/old-code/old-code-new-db.route.test.ts'), path.join(testDir, 'old-code-new-db.route.test.ts'));
  cpSync(path.join(root, 'src/lib/case-store/handover-test-kit.ts'), path.join(tree, 'src/lib/case-store/handover-test-kit.ts'));
  symlinkSync(path.join(root, 'node_modules'), path.join(tree, 'node_modules'), 'dir');

  const run = spawnSync(
    path.join(root, 'scripts/heavy.sh'),
    ['rehearse-old-code', 'npx', 'vitest', 'run', 'src/app/api/cases/old-code-new-db.route.test.ts', '--reporter=verbose'],
    { cwd: tree, stdio: 'inherit', env: { ...process.env, HANDOVER_SQL_DIR: path.join(root, 'scripts/handover') } },
  );
  code = run.status ?? 1;
} finally {
  try {
    git('worktree', 'remove', '--force', tree);
  } catch {
    // 工作目錄沒有建成時沒有東西要移除
  }
  rmSync(work, { recursive: true, force: true });
}
process.exit(code);

// 系統目錄快照與比對（ADR-0111 決議 2，#855）。在記憶體的 PGlite 套完一個 migration 目錄，匯出快照或與舊快照比對。
// 不連線到任何資料庫。
// 用法：
//   npm run db:catalog -- snapshot --out <檔案> [--dir <目錄> | --ref <git 版本>]
//   npm run db:catalog -- compare [--dir <目錄> | --ref <git 版本>] [--before <快照>] [--allow <白名單>] [--verbose]
// compare 有名單外的差異，或名單上有沒發生的項目，就以碼 1 結束。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { allowedDigest, diffSnapshots, judgeDifferences, takeCatalogSnapshot } from '../../src/lib/pg/catalog-snapshot.ts';
import { migrate } from '../../src/lib/pg/migrate.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string', default: path.join(ROOT, 'db/migrations') },
    ref: { type: 'string' },
    out: { type: 'string' },
    before: { type: 'string', default: path.join(ROOT, 'db/baseline/catalog-before-reset.json') },
    allow: { type: 'string', default: path.join(ROOT, 'db/baseline/allowed-differences.json') },
    verbose: { type: 'boolean', default: false },
  },
});

async function snapshotOf(dir) {
  const db = new PGlite();
  try {
    await migrate(db, { dir, runAs: 'app_owner' });
    return await takeCatalogSnapshot(db);
  } finally {
    await db.close();
  }
}

/** --ref 指定時，從 git 取出那一版的 db/migrations 到暫存目錄。 */
async function currentSnapshot() {
  if (!values.ref) return snapshotOf(values.dir);
  const tmp = mkdtempSync(path.join(tmpdir(), 'rentpoc-catalog-'));
  try {
    const tar = execFileSync('git', ['-C', ROOT, 'archive', values.ref, 'db/migrations'], { maxBuffer: 64 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', tmp], { input: tar });
    return await snapshotOf(path.join(tmp, 'db/migrations'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const command = positionals[0];
if (command === 'snapshot' && values.out) {
  const snapshot = await currentSnapshot();
  writeFileSync(values.out, `${JSON.stringify(snapshot, null, 1)}\n`);
  console.log(`已寫入 ${values.out}，${Object.keys(snapshot).length} 項`);
} else if (command === 'compare') {
  const before = JSON.parse(readFileSync(values.before, 'utf8'));
  const allowed = JSON.parse(readFileSync(values.allow, 'utf8'));
  const after = await currentSnapshot();
  const diffs = diffSnapshots(before, after);
  const { unexpected, unused } = judgeDifferences(diffs, allowed);
  const comments = diffs.filter((d) => d.change === 'comment');
  console.log(`比對前 ${Object.keys(before).length} 項，比對後 ${Object.keys(after).length} 項`);
  console.log(`差異 ${diffs.length - comments.length} 項，其中名單外 ${unexpected.length} 項；名單上沒有發生 ${unused.length} 項；只差函式本體註解 ${comments.length} 項`);
  const shown = values.verbose ? diffs : unexpected;
  for (const d of shown) {
    console.log(`\n[${d.change}] ${d.key}${d.change === 'changed' ? `（摘要 ${allowedDigest(d.after)}）` : ''}`);
    if (d.change !== 'added') printLines('-', d.before, d.after);
    if (d.change !== 'removed') printLines('+', d.after, d.before);
  }
  for (const item of unused) console.log(`\n[名單上沒有發生] ${item}`);
  process.exitCode = unexpected.length + unused.length > 0 ? 1 : 0;
} else {
  console.error('用法：catalog.mjs snapshot --out <檔案> | compare，參數見檔頭');
  process.exitCode = 64;
}

/** 只印另一邊沒有的行。 */
function printLines(mark, text, other) {
  const same = new Set((other ?? '').split('\n'));
  for (const line of text.split('\n')) if (!same.has(line)) console.log(`${mark} ${line}`);
}

// 系統目錄快照與比對（ADR-0111 決議 2，#855）。在記憶體的 PGlite 套完一個 migration 目錄，匯出快照或與舊快照比對。
// 不連線到任何資料庫。
// 用法：
//   npm run db:catalog -- snapshot --out <檔案> [--dir <目錄> | --ref <git 版本>]
//   npm run db:catalog -- compare [--dir <目錄> | --ref <git 版本>] [--before <快照>] [--allow <白名單>] [--verbose]
//   npm run db:catalog -- refresh --ref origin/dev
// compare 有名單外的差異，或名單上有沒發生的項目，就以碼 1 結束。
//
// 後來新增的 migration（dev 還是舊目錄、基準還沒併入的期間）怎麼處理：
//   1. 執行 git fetch origin，把 origin/dev 併進這個分支。
//   2. 執行 refresh --ref origin/dev。它一次做完：列出上次之後新增的 migration、用那一版重產舊快照、比對這個目錄。
//      來源的 commit 與檔名記在 db/baseline/catalog-before-reset.source.json。
//   3. 有新增的檔時，逐一把結構、函式與平台預設資料寫進對應的領域檔，並刪掉併入時帶進來的原檔。
//      只替既有資料回填的 migration 不寫進基準：空資料庫沒有資料可填，比對不會有差異。
//      檔名與理由記在白名單的 omittedMigrations，原檔一樣要刪。
//   4. 再執行一次 refresh，直到以碼 0 結束。原檔還在，或有名單外的差異，都以碼 1 結束。
//   基準併入 dev 之後不再執行 refresh：新的 dev 已經沒有舊目錄，指令會拒絕。
//
// 建庫時隨機產生的密值（control.listing_location_secret）不會進快照與輸出，只留長度。欄位型別由 column 項目比對。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

/** 從 git 取出某一版的 db/migrations 到暫存目錄，套完後匯出快照。 */
async function snapshotOfRef(ref) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'rentpoc-catalog-'));
  try {
    const tar = execFileSync('git', ['-C', ROOT, 'archive', ref, 'db/migrations'], { maxBuffer: 64 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', tmp], { input: tar });
    return await snapshotOf(path.join(tmp, 'db/migrations'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const currentSnapshot = () => (values.ref ? snapshotOfRef(values.ref) : snapshotOf(values.dir));

const SOURCE = path.join(ROOT, 'db/baseline/catalog-before-reset.source.json');
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
const migrationsAt = (ref) => git('ls-tree', '--name-only', `${ref}:db/migrations`).split('\n').filter((n) => n.endsWith('.sql'));

/** 新舊目錄同名而且內容相同的檔。其餘的舊檔名出現在新目錄，代表原檔沒有刪。 */
const SHARED = new Set(['0001_roles_and_schemas.sql', '0031_section_code_data.sql']);

const command = positionals[0];
if (command === 'snapshot' && values.out) {
  const snapshot = await currentSnapshot();
  writeSnapshot(values.out, snapshot);
} else if (command === 'refresh' && values.ref) {
  const commit = git('rev-parse', values.ref);
  const old = migrationsAt(values.ref);
  if (old.includes('0010_accounts_and_audit.sql')) throw new Error(`${values.ref} 已經是基準結構，沒有舊目錄可以比對`);
  const known = new Set(JSON.parse(readFileSync(SOURCE, 'utf8')).migrations);
  const added = old.filter((n) => !known.has(n));
  const here = new Set(readdirSync(values.dir));
  const leftover = old.filter((n) => here.has(n) && !SHARED.has(n));
  console.log(`舊結構取自 ${values.ref}（${commit}），共 ${old.length} 個 migration`);
  console.log(added.length === 0 ? '上次之後沒有新增的 migration' : `上次之後新增的 migration：\n${added.join('\n')}`);
  if (leftover.length > 0) console.log(`原檔還在 ${path.relative(ROOT, values.dir)}，內容寫進領域檔之後必須刪掉：\n${leftover.join('\n')}`);
  writeSnapshot(values.before, await snapshotOfRef(values.ref));
  writeFileSync(SOURCE, `${JSON.stringify({ commit, migrations: old }, null, 1)}\n`);
  const passed = compareWithBefore(await snapshotOf(values.dir));
  process.exitCode = passed && leftover.length === 0 ? 0 : 1;
} else if (command === 'compare') {
  process.exitCode = compareWithBefore(await currentSnapshot()) ? 0 : 1;
} else {
  console.error('用法：catalog.mjs snapshot --out <檔案> | compare | refresh --ref <版本>，參數見檔頭');
  process.exitCode = 64;
}

function writeSnapshot(file, snapshot) {
  writeFileSync(file, `${JSON.stringify(snapshot, null, 1)}\n`);
  console.log(`已寫入 ${path.relative(process.cwd(), file)}，${Object.keys(snapshot).length} 項`);
}

/** 印出與舊快照的差異。沒有名單外的差異，名單也全部發生時回 true。 */
function compareWithBefore(after) {
  const before = JSON.parse(readFileSync(values.before, 'utf8'));
  const allowed = JSON.parse(readFileSync(values.allow, 'utf8'));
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
  return unexpected.length + unused.length === 0;
}

/** 只印另一邊沒有的行。 */
function printLines(mark, text, other) {
  const same = new Set((other ?? '').split('\n'));
  for (const line of text.split('\n')) if (!same.has(line)) console.log(`${mark} ${line}`);
}

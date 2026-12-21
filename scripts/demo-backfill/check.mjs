// 本機演練的檢查（#1091）。用法：
//   ADMIN_URL=... node check.mjs snapshot <輸出.json>          記下每個組織每張表與稽核鏈的筆數、帳號與組織的筆數
//   ADMIN_URL=... node check.mjs same <前.json> <後.json>       兩份必須完全相同（第二次執行沒有任何寫入）
//   ADMIN_URL=... node check.mjs grow <前.json> <後.json>       後面每一項都不得比前面少（只補不刪），使用者自己的組織必須完全相同
//   ADMIN_URL=... node check.mjs rows <輸出.json>              記下每張組織表每一列的內容（雜湊）
//   ADMIN_URL=... node check.mjs kept <前.json> <後.json>       前面的每一列都還在，內容有變的只有走到生效的仲介成交租約與它自動下架的刊登（#1214）
//   ADMIN_URL=... node check.mjs history                        補上的示範案件資料：件數，以及日期和案件的租期一致（#1214）
//   DATABASE_URL=...(種子身分) DOTTEDSIGN_API_BASE=... node check.mjs verify   簽署中的文件都是點點簽任務、取得得到簽署連結、稽核鏈驗證通過
// ADMIN_URL 是資料庫的超級使用者，只用來數筆數（繞過 RLS），不寫任何資料。輸出只有筆數與類別。
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';

const [command, a, b] = process.argv.slice(2);
const STRANGER = '路人甲的屋主組織';
const fail = (message) => {
  console.error(`失敗：${message}`);
  process.exit(1);
};

async function snapshot(path) {
  const client = new pg.Client({ connectionString: process.env.ADMIN_URL });
  await client.connect();
  try {
    const out = {};
    const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'org' AND c.relkind = 'r' ORDER BY 1`)).rows.map((r) => r.relname);
    const orgs = (await client.query('SELECT id, name FROM control.orgs WHERE NOT is_platform ORDER BY name')).rows;
    for (const t of tables) {
      const rows = (await client.query(`SELECT org_id, count(*)::int AS n FROM org.${t} GROUP BY org_id`)).rows;
      for (const org of orgs) out[`${org.name}/${t}`] = rows.find((r) => r.org_id === org.id)?.n ?? 0;
    }
    out['audit/events'] = (await client.query('SELECT count(*)::int AS n FROM audit.events')).rows[0].n;
    out['control/parties'] = (await client.query('SELECT count(*)::int AS n FROM control.parties')).rows[0].n;
    out['control/users'] = (await client.query('SELECT count(*)::int AS n FROM control.users')).rows[0].n;
    out['control/orgs'] = orgs.length;
    writeFileSync(path, JSON.stringify(out, null, 1));
    console.log(`已記下 ${Object.keys(out).length} 項筆數`);
  } finally {
    await client.end();
  }
}

async function admin(fn) {
  const client = new pg.Client({ connectionString: process.env.ADMIN_URL });
  await client.connect();
  try {
    return await fn(async (sql) => (await client.query(sql)).rows);
  } finally {
    await client.end();
  }
}

/** 每一列的內容雜湊，和它屬於哪一件案件。 */
const rows = (path) => admin(async (query) => {
  const out = {};
  const tables = (await query(`SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'org' AND c.relkind = 'r' ORDER BY 1`)).map((r) => r.t);
  for (const t of tables) {
    for (const { row } of await query(`SELECT to_jsonb(x) AS row FROM org.${t} x`)) {
      const text = JSON.stringify(row);
      const hash = createHash('sha256').update(text).digest('hex');
      out[`${t}/${row.id ?? hash}`] = { hash, caseId: t === 'cases' ? row.id : (row.case_id ?? null), state: t === 'cases' ? row.state : t === 'listings' ? row.status : null };
    }
  }
  // 列的順序固定，兩份檔案才能直接比
  writeFileSync(path, JSON.stringify(Object.fromEntries(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)))));
  console.log(`已記下 ${Object.keys(out).length} 列的內容`);
});

function kept(beforePath, afterPath) {
  const before = JSON.parse(readFileSync(beforePath, 'utf8'));
  const after = JSON.parse(readFileSync(afterPath, 'utf8'));
  const gone = Object.keys(before).filter((k) => !after[k]);
  if (gone.length > 0) fail(`既有的列不見了 ${gone.length} 列，類別：${[...new Set(gone.map((k) => k.split('/')[0]))].join('、')}`);
  const finished = new Set(Object.entries(before).filter(([k, v]) => k.startsWith('cases/') && v.state === 'draft' && after[k].state === 'active').map(([, v]) => v.caseId));
  const changed = Object.keys(before).filter((k) => before[k].hash !== after[k].hash);
  const delisted = (k) => k.startsWith('listings/') && before[k].state === 'published' && after[k].state === 'unlisted';
  const outside = changed.filter((k) => !finished.has(before[k].caseId) && !delisted(k));
  if (outside.length > 0) fail(`其他既有的列被改動 ${outside.length} 列，類別：${[...new Set(outside.map((k) => k.split('/')[0]))].join('、')}`);
  console.log(`通過：既有的 ${Object.keys(before).length} 列都還在；內容有變的 ${changed.length} 列，只屬於走到生效的仲介成交租約 ${finished.size} 件與自動下架的刊登 ${changed.filter(delisted).length} 則`);
}

const history = () => admin(async (query) => {
  const [r] = await query(`SELECT
    (SELECT count(*)::int FROM org.inspection_records WHERE kind = 'move_in' AND state = 'confirmed') AS move_ins,
    (SELECT count(*)::int FROM org.inspection_records r JOIN org.cases c ON c.id = r.case_id WHERE r.kind = 'move_in' AND r.state = 'confirmed' AND r.inspected_on <> c.term_start) AS move_in_off,
    (SELECT count(*)::int FROM org.receipt_confirmations) AS receipts,
    (SELECT count(*)::int FROM org.receipt_confirmations r JOIN org.cases c ON c.id = r.case_id WHERE r.value_date < c.term_start OR r.value_date > c.term_end) AS receipt_off,
    (SELECT count(*)::int FROM org.documents WHERE document_type = 'property_disclosure' AND status = 'completed') AS disclosures,
    (SELECT count(*)::int FROM org.repair_records WHERE report_channel = 'platform' AND record_kind = 'repair') AS repairs,
    (SELECT count(*)::int FROM org.co_owner_consents WHERE contract_id IS NOT NULL AND request_id IS NULL) AS consents`);
  if (r.move_in_off > 0) fail(`入住點交日和案件的租期開始日不同：${r.move_in_off} 件`);
  if (r.receipt_off > 0) fail(`入帳日不在案件的租期內：${r.receipt_off} 筆`);
  for (const key of ['move_ins', 'receipts', 'disclosures', 'repairs', 'consents']) if (r[key] === 0) fail(`沒有補上：${key}`);
  console.log(`通過：承租人已確認的入住點交 ${r.move_ins} 件，點交日都是租期開始日；入帳 ${r.receipts} 筆，入帳日都在租期內；完成的不動產說明書 ${r.disclosures} 份；承租人回報的修繕 ${r.repairs} 筆；租約的共有人同意書 ${r.consents} 份`);
});

if (command === 'snapshot') await snapshot(a);
else if (command === 'rows') await rows(a);
else if (command === 'kept') kept(a, b);
else if (command === 'history') await history();
else if (command === 'same' || command === 'grow') {
  const before = JSON.parse(readFileSync(a, 'utf8'));
  const after = JSON.parse(readFileSync(b, 'utf8'));
  const diffs = Object.keys({ ...before, ...after }).filter((k) => (command === 'same' ? (before[k] ?? 0) !== (after[k] ?? 0) : (after[k] ?? 0) < (before[k] ?? 0)));
  if (diffs.length > 0) fail(`${command === 'same' ? '筆數有變' : '筆數減少'}的項目 ${diffs.length} 項，類別：${[...new Set(diffs.map((d) => d.split('/')[1]))].join('、')}`);
  if (command === 'grow') {
    const stranger = Object.keys(before).filter((k) => k.startsWith(`${STRANGER}/`) && before[k] !== after[k]);
    if (stranger.length > 0) fail('使用者自己的組織有資料變動');
  }
  console.log(command === 'same' ? '通過：兩次的筆數完全相同，沒有任何寫入' : '通過：沒有任何筆數減少，使用者自己的組織完全不變');
} else if (command === 'verify') {
  const { registerTsHooks } = await import('../ts-hooks.mjs');
  registerTsHooks();
  const { withTx } = await import('../../src/lib/pg/database.ts');
  const { getPgPool } = await import('../../src/lib/pg/drivers.ts');
  const { verifyChain } = await import('../../src/lib/audit/index.ts');
  const { createContractSubscriber } = await import('../../src/lib/contract-signing.ts');
  const { createCaseDocumentSubscriber } = await import('../../src/lib/case-documents/subscriber.ts');
  const { createDottedSignProvider } = await import('../../src/lib/signing-module/dottedsign-adapter.ts');
  const { createSigningModule } = await import('../../src/lib/signing-module/module.ts');
  const { createDsFetch } = await import('../../src/lib/dottedsign.ts');
  const { createLocalFileStore } = await import('../../src/lib/file-store/local-file-store.ts');
  const env = { DOTTEDSIGN_CLIENT_ID: 'rehearsal', DOTTEDSIGN_CLIENT_SECRET: 'rehearsal', DOTTEDSIGN_API_BASE: process.env.DOTTEDSIGN_API_BASE };
  try {
    const provider = createDottedSignProvider({ request: createDsFetch(env), clientSecret: 'rehearsal' });
    const orgs = await withTx({ kind: 'control' }, async (tx) => (await tx.query('SELECT id, name FROM control.orgs WHERE NOT is_platform ORDER BY name')).rows);
    let inProgress = 0;
    let links = 0;
    for (const org of orgs) {
      const tasks = await withTx({ kind: 'org', orgId: org.id }, async (tx) => (await tx.query(`SELECT subject_type, subject_id, provider FROM org.sign_tasks WHERE org_id = current_setting('app.org_id', true) AND status = 'in_progress'`)).rows);
      for (const task of tasks) {
        inProgress += 1;
        if (task.provider !== 'dottedsign') fail(`簽署中的${task.subject_type}還掛在 ${task.provider}`);
        const site = createSigningModule({
          provider,
          subscribers: { contract: createContractSubscriber(), sublease_consent: createCaseDocumentSubscriber('sublease_consent') },
          files: createLocalFileStore(process.env.FILES_LOCAL_DIR ?? '/tmp/rehearsal-files'),
          db: { requestOrg: async () => ({ kind: 'org', orgId: org.id }), inOrg: (c, fn) => withTx(c, fn), inControl: (fn) => withTx({ kind: 'control' }, fn) },
        });
        const link = await site.getSignLink({ type: task.subject_type, id: task.subject_id });
        if (!/^http:\/\/127\.0\.0\.1:\d+\/sign\/\d+$/.test(link.url)) fail('取得的簽署連結不是沙盒的連結');
        links += 1;
      }
      const report = await withTx({ kind: 'org', orgId: org.id }, (tx) => verifyChain(tx));
      if (!report.ok) fail(`稽核鏈驗證沒有通過（${report.issues?.length ?? '?'} 項問題）`);
    }
    const acceptance = orgs.find((o) => o.name === '周先生');
    if (!acceptance) fail('驗收專用組織不存在');
    const drafts = await withTx({ kind: 'org', orgId: acceptance.id }, async (tx) => Number((await tx.query(`SELECT count(*) AS n FROM org.contracts WHERE status = 'draft' AND org_id = current_setting('app.org_id', true)`)).rows[0].n));
    if (drafts !== 20) fail(`驗收專用組織的待送簽合約是 ${drafts} 份，必須是 20 份`);
    if (inProgress === 0) fail('沒有任何簽署中的文件，演練沒有涵蓋到');
    console.log(`通過：簽署中的文件 ${inProgress} 份都是點點簽任務、${links} 份取得得到沙盒連結；${orgs.length} 個組織的稽核鏈驗證通過；驗收專用組織存在，待送簽的合約 ${drafts} 份`);
  } finally {
    await getPgPool().end();
  }
} else fail('用法：check.mjs snapshot|same|grow|rows|kept|history|verify');

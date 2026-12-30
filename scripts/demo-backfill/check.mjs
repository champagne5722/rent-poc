// 本機演練的檢查（#1091）。用法：
//   ADMIN_URL=... node check.mjs snapshot <輸出.json>          記下每個組織每張表與稽核鏈的筆數、帳號與組織的筆數
//   ADMIN_URL=... node check.mjs same <前.json> <後.json>       兩份必須完全相同（第二次執行沒有任何寫入）
//   ADMIN_URL=... node check.mjs grow <前.json> <後.json>       後面每一項都不得比前面少（只補不刪），使用者自己的組織必須完全相同
//   ADMIN_URL=... node check.mjs rows <輸出.json>              記下每張組織表每一列的內容（雜湊）
//   ADMIN_URL=... node check.mjs kept <前.json> <後.json>       前面的每一列都還在，內容有變的只有走到生效的仲介成交租約與它自動下架的刊登（#1214）；
//                                                              例外：換掉的示範刊登照片（列可以不見）與刊登說明（只有說明與更新時間可以變）（#1327）
//   ADMIN_URL=... node check.mjs listings                       示範刊登的照片與說明（#1327）：換了的、使用者改動過而保留的、沒有實景照片而維持舊說明的，各幾筆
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
      // 刊登換照片時，說明與更新時間會變（#1327）。其餘欄位的雜湊另記，kept 用它確認只有這兩欄變
      const rest = { ...row };
      delete rest.description;
      delete rest.updated_at;
      const restHash = t === 'listings' ? createHash('sha256').update(JSON.stringify(rest)).digest('hex') : null;
      out[`${t}/${row.id ?? hash}`] = { hash, restHash, caseId: t === 'cases' ? row.id : (row.case_id ?? null), listingId: t === 'listing_photos' ? row.listing_id : null, state: t === 'cases' ? row.state : t === 'listings' ? row.status : null };
    }
  }
  // 列的順序固定，兩份檔案才能直接比
  writeFileSync(path, JSON.stringify(Object.fromEntries(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)))));
  console.log(`已記下 ${Object.keys(out).length} 列的內容`);
});

/** 演練的預期：換了照片與說明的示範刊登筆數，與它們消失的舊示意圖張數（LS-01 的 4 張加 LS-02 的 3 張加 LS-04 與 LS-05 各 4 張，共 15 張）。 */
const EXPECTED_SWAPPED = { listings: 4, photos: 15 };

function kept(beforePath, afterPath) {
  const before = JSON.parse(readFileSync(beforePath, 'utf8'));
  const after = JSON.parse(readFileSync(afterPath, 'utf8'));
  // 換掉的示範刊登照片：舊的示意圖的資料列移除（#1327）。其他表的列都不得不見
  const replacedPhotos = Object.keys(before).filter((k) => k.startsWith('listing_photos/') && !after[k]);
  const gone = Object.keys(before).filter((k) => !after[k] && !k.startsWith('listing_photos/'));
  if (gone.length > 0) fail(`既有的列不見了 ${gone.length} 列，類別：${[...new Set(gone.map((k) => k.split('/')[0]))].join('、')}`);
  const finished = new Set(Object.entries(before).filter(([k, v]) => k.startsWith('cases/') && v.state === 'draft' && after[k].state === 'active').map(([, v]) => v.caseId));
  // 換掉的示範刊登照片（#1327）已不在 after，不算內容有變
  const changed = Object.keys(before).filter((k) => after[k] && before[k].hash !== after[k].hash);
  const delisted = (k) => k.startsWith('listings/') && before[k].state === 'published' && after[k].state === 'unlisted';
  const described = (k) => k.startsWith('listings/') && before[k].restHash !== null && before[k].restHash === after[k].restHash;
  // 演練的預期（#1327）：4 筆公開的示範刊登換掉示意圖與說明。王先生的那一筆被使用者動過，整筆不動。消失的照片與改變的說明只能是那 4 筆
  const describedKeys = changed.filter(described);
  const describedIds = new Set(describedKeys.map((k) => k.split('/')[1]));
  if (describedKeys.length !== EXPECTED_SWAPPED.listings) fail(`換了說明的刊登是 ${describedKeys.length} 筆，預期 ${EXPECTED_SWAPPED.listings} 筆`);
  if (replacedPhotos.length !== EXPECTED_SWAPPED.photos) fail(`換掉的示意圖是 ${replacedPhotos.length} 張，預期 ${EXPECTED_SWAPPED.photos} 張`);
  const strayPhotos = replacedPhotos.filter((k) => !describedIds.has(before[k].listingId));
  if (strayPhotos.length > 0) fail(`消失的照片有 ${strayPhotos.length} 張不屬於換了說明的那幾筆刊登`);
  const outside = changed.filter((k) => !finished.has(before[k].caseId) && !delisted(k) && !described(k));
  if (outside.length > 0) fail(`其他既有的列被改動 ${outside.length} 列，類別：${[...new Set(outside.map((k) => k.split('/')[0]))].join('、')}`);
  console.log(`通過：既有的 ${Object.keys(before).length} 列都還在；內容有變的 ${changed.length} 列，只屬於走到生效的仲介成交租約 ${finished.size} 件、自動下架的刊登 ${changed.filter(delisted).length} 則與換了說明的刊登 ${changed.filter(described).length} 則；換掉的示範刊登照片 ${replacedPhotos.length} 張（資料列移除，同時放了新照片）`);
}

/**
 * 示範刊登的照片與說明（#1327）。演練由使用者（王先生）移除過自己那一筆示範刊登的一張照片，所以那一筆整筆不動：
 * 照片少一張、說明還是舊說明。其他有實景照片的刊登換成新說明；沒有實景照片的（下架的三筆）維持舊說明。
 */
const listings = () => admin(async (query) => {
  const { registerTsHooks } = await import('../ts-hooks.mjs');
  registerTsHooks();
  const { OLD_DEMO_DESCRIPTION, PHOTO_DEMO_DESCRIPTION } = await import('../../src/lib/demo-seed/mock-data/seed/listing-photos.ts');
  const rows = await query(`SELECT o.name AS org, l.status, l.description, (SELECT count(*)::int FROM org.listing_photos p WHERE p.listing_id = l.id) AS photos FROM org.listings l JOIN control.orgs o ON o.id = l.org_id WHERE l.description IN ('${OLD_DEMO_DESCRIPTION}', '${PHOTO_DEMO_DESCRIPTION}')`);
  const fresh = rows.filter((r) => r.description === PHOTO_DEMO_DESCRIPTION);
  const old = rows.filter((r) => r.description === OLD_DEMO_DESCRIPTION);
  const wang = rows.find((r) => r.org === '王先生' && r.status === 'published');
  if (fresh.length === 0) fail('沒有任何示範刊登換成新說明');
  if (!wang || wang.description !== OLD_DEMO_DESCRIPTION) fail('使用者動過照片的那一筆示範刊登的說明被改了');
  if (wang.photos !== 4) fail(`使用者動過照片的那一筆示範刊登，照片應該維持 4 張，現在是 ${wang.photos} 張`);
  console.log(`通過：示範刊登 ${rows.length} 筆：換成新說明 ${fresh.length} 筆（照片 ${fresh.map((r) => r.photos).sort().join('、')} 張）；舊說明 ${old.length} 筆（下架的沒有實景照片，加上使用者動過照片的 1 筆）；使用者動過照片的那一筆整筆不動`);
});

const EXPECTED = { moveIns: 4, deposits: 6, disclosures: 2, repairs: 3, consents: 1, proxies: 2, mandateDrafts: 1, partners: 2, unpaid: 1 };

/**
 * 補上的示範案件資料，逐項和預期的件數比。演練由使用者改動林小姐的案件，所以入住點交與押金各少一件。
 * 租金的筆數隨建置日變，改看「建置日為止到期、還沒付的期別」：有押金入帳的案件只剩一期（規格留著逾期的那一期）。
 */
const history = () => admin(async (query) => {
  const [r] = await query(`WITH paid AS (SELECT DISTINCT case_id FROM org.receipt_confirmations WHERE purpose = 'security_deposit')
    SELECT
    (SELECT count(*)::int FROM org.inspection_records WHERE kind = 'move_in' AND state = 'confirmed') AS "moveIns",
    (SELECT count(*)::int FROM org.inspection_records r JOIN org.cases c ON c.id = r.case_id WHERE r.kind = 'move_in' AND r.state = 'confirmed' AND r.inspected_on <> c.term_start) AS "moveInOff",
    (SELECT count(*)::int FROM org.receipt_confirmations WHERE purpose = 'security_deposit') AS deposits,
    (SELECT count(*)::int FROM org.receipt_confirmations WHERE purpose = 'rent') AS rents,
    (SELECT count(*)::int FROM org.receipt_confirmations r JOIN org.cases c ON c.id = r.case_id WHERE r.value_date < c.term_start OR r.value_date > c.term_end) AS "receiptOff",
    (SELECT count(*)::int FROM org.receivable_periods p JOIN paid ON paid.case_id = p.case_id JOIN control.orgs o ON o.id = p.org_id
      WHERE p.state = 'active' AND p.due_date <= (o.created_at AT TIME ZONE 'Asia/Taipei')::date
        AND p.amount > coalesce((SELECT sum(a.amount) FROM org.receipt_allocations a WHERE a.period_id = p.id AND a.active), 0)) AS unpaid,
    (SELECT count(*)::int FROM org.documents WHERE document_type = 'property_disclosure' AND status = 'completed') AS disclosures,
    (SELECT count(*)::int FROM org.repair_records WHERE report_channel = 'platform' AND record_kind = 'repair') AS repairs,
    (SELECT count(*)::int FROM org.co_owner_consents WHERE contract_id IS NOT NULL AND request_id IS NULL) AS consents,
    (SELECT count(*)::int FROM audit.events WHERE action = 'request.proxy_create') AS proxies,
    (SELECT count(*)::int FROM org.cases c JOIN control.orgs o ON o.id = c.org_id WHERE o.name = '小日子租賃工作室' AND c.case_kind = 'management' AND c.state = 'draft') AS "mandateDrafts",
    (SELECT count(*)::int FROM audit.events e JOIN control.orgs o ON o.id = e.chain_id WHERE o.name = '小日子租賃工作室' AND e.action = 'titleholder.create') AS partners,
    (SELECT count(*)::int FROM org.sign_tasks WHERE status = 'completed') AS completed,
    (SELECT count(*)::int FROM org.sign_tasks t WHERE t.status = 'completed' AND NOT EXISTS (SELECT 1 FROM org.sign_task_files f WHERE f.sign_task_id = t.id AND f.kind = 'signed_pdf' AND f.status = 'saved')) AS "noPdf"`);
  if (r.moveInOff > 0) fail(`入住點交日和案件的租期開始日不同：${r.moveInOff} 件`);
  if (r.receiptOff > 0) fail(`入帳日不在案件的租期內：${r.receiptOff} 筆`);
  const wrong = Object.entries(EXPECTED).filter(([key, n]) => r[key] !== n);
  if (wrong.length > 0) fail(`補上的件數和預期不同：${wrong.map(([key, n]) => `${key} 是 ${r[key]}，預期 ${n}`).join('；')}`);
  if (r.completed === 0 || r.noPdf > 0) fail(`已完成的文件 ${r.completed} 份，沒有已簽 PDF 的 ${r.noPdf} 份`);
  console.log(`通過：件數都和預期相同。入住點交 ${r.moveIns} 件，點交日都是租期開始日；押金 ${r.deposits} 筆、租金 ${r.rents} 筆，入帳日都在租期內，到期未付只有 ${r.unpaid} 期；不動產說明書 ${r.disclosures} 份；承租人回報的修繕 ${r.repairs} 筆；租約的同意書 ${r.consents} 份；代辦申請 ${r.proxies} 筆與委託管理草稿 ${r.mandateDrafts} 件；合夥人 ${r.partners} 位`);
  console.log(`通過：已完成的文件 ${r.completed} 份都有已簽 PDF`);
});

if (command === 'snapshot') await snapshot(a);
else if (command === 'rows') await rows(a);
else if (command === 'kept') kept(a, b);
else if (command === 'history') await history();
else if (command === 'listings') await listings();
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
  const { unattendedOrg } = await import('../../src/lib/pg/with-tx.ts');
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
      const tasks = await withTx(unattendedOrg(org.id), async (tx) => (await tx.query(`SELECT subject_type, subject_id, provider FROM org.sign_tasks WHERE org_id = current_setting('app.org_id', true) AND status = 'in_progress'`)).rows);
      for (const task of tasks) {
        inProgress += 1;
        if (task.provider !== 'dottedsign') fail(`簽署中的${task.subject_type}還掛在 ${task.provider}`);
        const site = createSigningModule({
          provider,
          subscribers: { contract: createContractSubscriber(), sublease_consent: createCaseDocumentSubscriber('sublease_consent') },
          files: createLocalFileStore(process.env.FILES_LOCAL_DIR ?? '/tmp/rehearsal-files'),
          db: { requestOrg: async () => unattendedOrg(org.id), inOrg: (c, fn) => withTx(c, fn), inControl: (fn) => withTx({ kind: 'control' }, fn) },
        });
        const link = await site.getSignLink({ type: task.subject_type, id: task.subject_id });
        if (!/^http:\/\/127\.0\.0\.1:\d+\/sign\/\d+$/.test(link.url)) fail('取得的簽署連結不是沙盒的連結');
        links += 1;
      }
      const report = await withTx(unattendedOrg(org.id), (tx) => verifyChain(tx));
      if (!report.ok) fail(`稽核鏈驗證沒有通過（${report.issues?.length ?? '?'} 項問題）`);
    }
    const acceptance = orgs.find((o) => o.name === '周先生');
    if (!acceptance) fail('驗收專用組織不存在');
    const drafts = await withTx(unattendedOrg(acceptance.id), async (tx) => Number((await tx.query(`SELECT count(*) AS n FROM org.contracts WHERE status = 'draft' AND org_id = current_setting('app.org_id', true)`)).rows[0].n));
    if (drafts !== 20) fail(`驗收專用組織的待送簽合約是 ${drafts} 份，必須是 20 份`);
    if (inProgress === 0) fail('沒有任何簽署中的文件，演練沒有涵蓋到');
    console.log(`通過：簽署中的文件 ${inProgress} 份都是點點簽任務、${links} 份取得得到沙盒連結；${orgs.length} 個組織的稽核鏈驗證通過；驗收專用組織存在，待送簽的合約 ${drafts} 份`);
  } finally {
    await getPgPool().end();
  }
} else fail('用法：check.mjs snapshot|same|grow|rows|kept|history|listings|verify');

// 本機演練的檢查（#1091）。用法：
//   ADMIN_URL=... node check.mjs snapshot <輸出.json>          記下每個組織每張表與稽核鏈的筆數、帳號與組織的筆數
//   ADMIN_URL=... node check.mjs same <前.json> <後.json>       兩份必須完全相同（第二次執行沒有任何寫入）
//   ADMIN_URL=... node check.mjs grow <前.json> <後.json>       後面每一項都不得比前面少（只補不刪），使用者自己的組織必須完全相同
//   DATABASE_URL=...(種子身分) DOTTEDSIGN_API_BASE=... node check.mjs verify   簽署中的文件都是點點簽任務、取得得到簽署連結、稽核鏈驗證通過
// ADMIN_URL 是資料庫的超級使用者，只用來數筆數（繞過 RLS），不寫任何資料。輸出只有筆數與類別。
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

if (command === 'snapshot') await snapshot(a);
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
} else fail('用法：check.mjs snapshot|same|grow|verify');

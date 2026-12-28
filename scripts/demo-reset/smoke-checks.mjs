// 示範站換新版後的資料庫層冒煙（#860）。DATABASE_URL 必須是 app_rw，與應用程式相同，所以 RLS 照常生效。
// 檢查：有組織、五種業務各至少一個案件、每條稽核鏈的本地驗證通過。
// 任何一項不符以 1 結束。HTTP 層的檢查（/api/health、登入）在 reset-demo.sh，因為要打已部署的服務。
import { registerTsHooks } from '../ts-hooks.mjs';
import { redactSecrets } from './lib.mjs';

if (!process.env.DATABASE_URL) {
  console.error('缺少環境變數 DATABASE_URL');
  process.exit(1);
}

registerTsHooks();
const { withTx } = await import('../../src/lib/pg/database.ts');
const { unattendedOrg } = await import('../../src/lib/pg/with-tx.ts');
const { getPgPool } = await import('../../src/lib/pg/drivers.ts');
const { runVerifyAudit } = await import('../../src/lib/audit/anchor/verify-audit.ts');

// 預設要求五種業務都有案件（#860 驗收條件）。SMOKE_REQUIRED_KINDS 用逗號分隔，只在種子還沒補齊的演練時縮小範圍
const ALL_KINDS = ['lease', 'management', 'master_lease', 'sublease', 'letting_mandate'];
const KINDS = process.env.SMOKE_REQUIRED_KINDS ? process.env.SMOKE_REQUIRED_KINDS.split(',').map((k) => k.trim()) : ALL_KINDS;
if (KINDS.length < ALL_KINDS.length) console.log(`注意：只要求 ${KINDS.join('、')}（SMOKE_REQUIRED_KINDS）`);
const problems = [];
const check = (ok, okText, badText) => {
  console.log(`${ok ? '通過' : '失敗'}：${ok ? okText : badText}`);
  if (!ok) problems.push(badText);
};

try {
  const orgIds = (await withTx({ kind: 'control' }, (tx) => tx.query('SELECT id FROM control.orgs ORDER BY id'))).rows.map((r) => r.id);
  check(orgIds.length > 0, `有 ${orgIds.length} 個組織`, '沒有任何組織');

  const kindsSeen = new Map();
  for (const orgId of orgIds) {
    const rows = (await withTx(unattendedOrg(orgId), (tx) => tx.query('SELECT case_kind, count(*) AS n FROM org.cases GROUP BY 1'))).rows;
    for (const r of rows) kindsSeen.set(r.case_kind, Math.max(kindsSeen.get(r.case_kind) ?? 0, Number(r.n)));
  }
  for (const kind of KINDS) check((kindsSeen.get(kind) ?? 0) > 0, `業務 ${kind} 有案件（單一組織可見 ${kindsSeen.get(kind)} 件）`, `業務 ${kind} 沒有案件`);

  const audit = await runVerifyAudit({ withTx, providers: {}, logger: { log: (level, message) => console.log(`  [${level}] ${message}`) } }, new Date());
  check(audit.chains > 0, `有 ${audit.chains} 條稽核鏈`, '沒有任何稽核鏈');
  check(audit.failed.length === 0 && audit.errors === 0, `稽核鏈本地驗證：${audit.ok}/${audit.chains} 通過`, `稽核鏈驗證失敗 ${audit.failed.length} 條、出錯 ${audit.errors} 條`);
} catch (e) {
  // 錯誤訊息可能帶連線字串。輸出前遮掉連線字串裡的密碼，以及 DATABASE_URL 的密碼本身
  const secrets = [];
  try { secrets.push(decodeURIComponent(new URL(process.env.DATABASE_URL).password)); } catch { /* 不是 URL 就沒有可遮的 */ }
  console.error('冒煙執行出錯：', redactSecrets(e instanceof Error ? e.message : String(e), secrets));
  problems.push('執行出錯');
} finally {
  await getPgPool().end();
}
process.exit(problems.length === 0 ? 0 : 1);

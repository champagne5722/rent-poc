// 委託結束的換手：部署前數件數、上線後補換手、出事時停下與換回（#1594，ADR-0124）。
// 步驟與時機見 docs/deployment.md「委託結束的換手」。每一段 SQL 在 scripts/handover/，測試在 src/lib/case-store/handover-ops.test.ts
// 與 handover-script.pg.test.ts（對真實 PostgreSQL 執行這支腳本）。
//
// 用法：DATABASE_URL=postgres://... npm run db:handover -- <指令>
//   count                      只讀。現在執行換手會交給屋主幾件，與不換的原因。還沒跑新 migration 的資料庫也能執行（部署前）；
//                              連資料表都還沒有的全新資料庫印一句說明，以 0 結束
//   status                     只讀。兩個開關、現在由屋主經手的件數，與待處理的件數（還不能交給屋主的，依原因分開）
//   run                        把委託已經無效的既有案件整批交給屋主。新版上線、流量切換之後執行。不是屋主能處理的前提：
//                              沒有執行時，新版程式的第一個交易就會補上（registry.settle_handovers）
//   disable <handover|timer|all>   關掉換手、每日對帳的計時器，或兩個都關。立刻生效，不必重新部署
//   enable  <handover|timer|all>   打開
//   revert --confirm           關掉換手，並把因為委託結束而交給屋主、還沒結束的案件換回業者。沒帶 --confirm 時只印會換回幾件
// 連線身分必須是資料表擁有者（和 npm run db:migrate 相同的 app_owner；用管理者連線時自動切成 app_owner）。
// 這個 repo 與部署紀錄是公開的：只印件數，不印編號、姓名與地址。成功時以 0 結束，用法錯誤是 2，其他錯誤是 1。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const SWITCHES = { handover: ['handover:mandate_ended'], timer: ['timer:mandate_handover'], all: ['handover:mandate_ended', 'timer:mandate_handover'] };
const SWITCH_LABELS = { 'handover:mandate_ended': '換手', 'timer:mandate_handover': '每日對帳的計時器' };

const usage = () => {
  console.error('用法：npm run db:handover -- <count | status | run | disable <handover|timer|all> | enable <handover|timer|all> | revert [--confirm]>');
  return 2;
};

const sqlOf = (name) => readFile(path.join(here, 'handover', `${name}.sql`), 'utf8');

/** 執行 scripts/handover/<name>.sql，回它留在連線設定裡的結果。 */
async function runSql(client, name) {
  await client.query(await sqlOf(name));
  const { rows } = await client.query(`SELECT current_setting('handover.result', true)::jsonb AS result`);
  return rows[0].result;
}

/** 一個指令一個交易。readOnly 時資料庫自己擋下任何寫入。用管理者連線時切成 app_owner，和 migration 相同。 */
async function inTx(client, readOnly, fn) {
  await client.query(readOnly ? 'BEGIN TRANSACTION READ ONLY' : 'BEGIN');
  try {
    const { rows } = await client.query(`SELECT current_user <> 'app_owner' AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') AS switch`);
    if (rows[0].switch) await client.query('SET LOCAL ROLE app_owner');
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

async function setSwitches(client, names, enabled) {
  for (const name of names) {
    await client.query(
      `INSERT INTO control.switches (name, enabled) VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
      [name, enabled],
    );
    console.log(`${SWITCH_LABELS[name]}：${enabled ? '已打開' : '已關掉'}`);
  }
}

/** 資料庫有沒有案件與經手紀錄的表。還沒跑過任何 migration 的資料庫沒有。 */
async function hasCases(client) {
  const { rows } = await client.query(`SELECT to_regclass('org.case_custodies') IS NOT NULL AND to_regclass('registry.request_cases') IS NOT NULL AS ready`);
  return rows[0].ready;
}

const describeCount = (c) =>
  `現在執行換手，會交給屋主 ${c.hand_over} 件（委託已終止 ${c.terminated}、已到期 ${c.expired}、期間已過還沒標成到期 ${c.term_passed}）。` +
  `不換：同一家業者接續 ${c.continues}、代辦帳號 ${c.proxy_owner}、找不到屋主的組織 ${c.no_owner_org}、出租人不是委託人 ${c.lessor_not_mandator}`;

export async function main(argv, client) {
  const [command, ...rest] = argv;
  switch (command) {
    case 'count': {
      // 全新的資料庫（第一次部署、重建示範站）還沒有任何結構：沒有案件，也就沒有要換的。不讓這一步擋下部署
      const counted = await inTx(client, true, async () => ((await hasCases(client)) ? runSql(client, 'count') : null));
      console.log(counted ? describeCount(counted) : '資料庫還沒有案件的資料表，沒有案件會換手');
      return 0;
    }
    case 'status': {
      const s = await inTx(client, true, () => runSql(client, 'status'));
      console.log(`換手：${s.handover_enabled ? '開著' : '關掉'}。每日對帳的計時器：${s.timer_enabled ? '開著' : '關掉'}。`);
      console.log(`因為委託結束、現在由屋主經手、還沒結束的案件 ${s.handled_by_owner} 件。換回業者、仍由業者經手的 ${s.reverted} 件。`);
      console.log(
        `待處理（委託已經無效、還沒交給屋主，業者也不能結束）：等下一個交易補上 ${s.pending_to_settle} 件` +
          `${s.handover_enabled ? '' : '（換手關著，不會補）'}、找不到屋主的組織 ${s.pending_no_owner_org} 件、出租人不是委託人 ${s.pending_lessor_changed} 件。` +
          `屋主使用代辦帳號、由業者的管理員結束的 ${s.proxy_owner} 件。沒有連到任何委託的代管租賃案件 ${s.pending_no_mandate} 件（舊資料，要人工處理）。`,
      );
      return 0;
    }
    case 'run': {
      const r = await inTx(client, false, () => runSql(client, 'run'));
      console.log(`委託已經無效的案件，由屋主接手 ${r.handed_over} 件`);
      return 0;
    }
    case 'enable':
    case 'disable': {
      const names = SWITCHES[rest[0]];
      if (!names || rest.length !== 1) return usage();
      await inTx(client, false, () => setSwitches(client, names, command === 'enable'));
      return 0;
    }
    case 'revert': {
      if (rest.some((a) => a !== '--confirm')) return usage();
      if (!rest.includes('--confirm')) {
        const s = await inTx(client, true, () => runSql(client, 'status'));
        console.log(`會關掉換手，並把 ${s.handled_by_owner} 件案件換回業者。確定要執行時加上 --confirm`);
        return 2;
      }
      const r = await inTx(client, false, async () => {
        await setSwitches(client, SWITCHES.handover, false);
        return runSql(client, 'revert');
      });
      console.log(`換回業者 ${r.reverted} 件`);
      return 0;
    }
    default:
      return usage();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('缺少環境變數 DATABASE_URL');
    process.exit(1);
  }
  const client = new pg.Client({ connectionString: url });
  let code = 1;
  try {
    await client.connect();
    code = await main(process.argv.slice(2), client);
  } catch (error) {
    console.error('執行失敗：', error instanceof Error ? error.message : error);
  } finally {
    await client.end().catch(() => undefined);
  }
  process.exit(code);
}

import { ownerTransactions, type CaseCustodiesEnv } from '../case-store/case-custodies-suite';
import { useTxDriver as installTxDriver } from '../pg/database';
import { pgDriver, pgliteDriver } from '../pg/drivers';
import type { TxDriver } from '../pg/executor';
import { createPgTestDatabase } from '../pg/pg-database-kit';
import { asRole, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';

// 這個目錄的共用測試怎麼取得資料庫。只給測試用。
// 兩個組織（甲、乙）已建好，應用程式的預設連線指到同一個資料庫，close() 時還原。

/** 另外能以 app_owner 的身分整份執行一個 migration（多個敘述）。 */
export interface CustodyRecordEnv extends CaseCustodiesEnv {
  execAsOwner(sql: string): Promise<void>;
}

type EnvParts = Pick<CustodyRecordEnv, 'asOwner' | 'execAsOwner' | 'orgA' | 'orgB' | 'close'>;

function envOf(driver: TxDriver, parts: EnvParts): CustodyRecordEnv {
  installTxDriver(driver);
  return {
    ...parts,
    withTx: createWithTx(driver),
    close: async () => {
      installTxDriver(undefined);
      await parts.close();
    },
  };
}

const TWO_ORGS = `INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`;

export async function openPgliteEnv(testDb: TestDb): Promise<CustodyRecordEnv> {
  const db = await testDb.fresh();
  const [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query(TWO_ORGS, [orgA, orgB]));
  const asOwner = ownerTransactions((sql, params) => db.query(sql, params));
  const execAsOwner = (sql: string) => asOwner(() => db.exec(sql)).then(() => undefined);
  return envOf(pgliteDriver(db), { asOwner, execAsOwner, orgA, orgB, close: () => db.close() });
}

/** 連線池只開 1 條：每個交易重用同一條連線，換組織的設定外洩到下一個交易時測試會失敗。 */
export async function openPgEnv(adminUrl: string): Promise<CustodyRecordEnv> {
  const dbh = await createPgTestDatabase(adminUrl, 1);
  const [orgA, orgB] = [newUlid(), newUlid()];
  await dbh.owner.query(TWO_ORGS, [orgA, orgB]);
  const asOwner = ownerTransactions(async (sql, params) => ({ rows: (await dbh.owner.query(sql, params)).rows }));
  return envOf(pgDriver(dbh.pool), {
    asOwner,
    execAsOwner: (sql) => asOwner(() => dbh.owner.query(sql)).then(() => undefined),
    orgA,
    orgB,
    close: () => dbh.close(),
  });
}

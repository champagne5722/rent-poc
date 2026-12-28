import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite, type PGliteInterface } from '@electric-sql/pglite';
import { onTestFinished } from 'vitest';
import { migrate, quoteIdent } from './migrate';
import { newUlid } from './ulid';

/**
 * vitest 用的 PGlite harness（ADR-0012 決議 13、Action Item 5）。
 *
 * 陷阱：clone() 之後 current_user 會回到 postgres，而 postgres 繞過 RLS，
 * RLS 測試會全部假通過。所以測試一律用 fresh() 取得連線，不要直接呼叫 base.clone()。
 * fresh() 每次都重新 SET ROLE app_rw。
 *
 * 記憶體（MIL-163）：每個副本是一個完整的 PGlite 實例，約佔數十到上百 MB。
 * 副本由 harness 追蹤並關閉，呼叫端不用各自記得關：
 * - 在 test 或 beforeEach 內取得的副本，測試結束後（afterEach 之後）自動關閉。
 * - 在 beforeAll 這類沒有目前測試的位置取得的副本，留到 testDb.close() 關閉。
 * - 呼叫端自己 close() 也可以，副本的 close() 可重複呼叫，已關閉就什麼都不做。
 * 一個測試內同時拿多個副本沒有限制。
 */

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../../db/migrations', import.meta.url));

export const DEMO_SEEDER_SQL = fileURLToPath(new URL('../../../db/demo-seeder.sql', import.meta.url));

export const APP_ROLE = 'app_rw';

export interface TestDb {
  /** 已跑完 migration 的母體，身分是 postgres。只用來 clone 與查系統目錄，不要拿來測行為。 */
  base: PGlite;
  /** 隔離的副本，current_user 是 app_rw。測試結束後由 harness 關閉。 */
  fresh(): Promise<PGliteInterface>;
  /** 母體的副本，current_user 是 postgres（繞過 RLS）。給需要超級使用者身分的測試，生命週期同 fresh()。 */
  raw(): Promise<PGliteInterface>;
  /** 關閉母體與所有還開著的副本。 */
  close(): Promise<void>;
}

// 測試的固定使用者與 party（時間部分全 0，不會和真實 ULID 撞號）。route-test-kit 的 actAs 用它們。
export const TEST_USER_ID = '00000000000000000000000003';
export const TEST_PARTY_ID = '00000000000000000000000004';

/**
 * 展開進組織脈絡，讓 withTx 不在開頭確認成員資格。只給兩種測試用：
 *   - 資料庫函式與政策自己也要擋不是成員的人：不跳過的話，人在走到那一層之前就被 withTx 拒絕，那一層就測不到。
 *   - 模擬 withCaseMemberTx 授權之後的脈絡（資料所在的組織加上案件成員本人），或只看稽核記的是誰。
 */
export const PAST_MEMBERSHIP_CHECK = { membership: 'settling' } as const;

/** 由下面的 provisionTestMember 建帳號的當事人：測試只把他當成「某個組織的成員」用，沒有自己安排帳號。 */
const shorthandMembers = new Set<string>([TEST_PARTY_ID]);

/**
 * 測試的資料準備：用一個「沒有帳號的當事人」（或 TEST_PARTY_ID）開組織交易，等於說「這個組織的隨便一位成員」，這裡先替他建帳號與成員資格。
 *
 * 為什麼在這裡：withTx 在動資料的交易裡確認成員資格（議題 #1789），而既有的測試大多直接寫一個當事人編號，沒有建帳號。
 * 測試自己建過帳號的，資格就照測試寫的：沒有成員資格、或成員資格被移除的人，照樣被拒絕，不會被補回來。
 * 要測「不是成員」或「被移除」時，用自己建帳號的人。組織不存在時不補。
 */
export async function provisionTestMember(query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>, beginSql: string): Promise<void> {
  const asked = /control\.hold_org_membership\('([0-9A-Z]{26})', '([0-9A-Z]{26})', (?:'(admin|staff|viewer)'|NULL)/.exec(beginSql);
  if (!asked) return;
  const [, orgId, partyId, role] = asked;
  // 這種當事人的角色也跟著測試寫的走：交易開頭會確認角色和請求當下相同
  if (role && shorthandMembers.has(partyId)) {
    await query(`UPDATE control.org_memberships m SET role = $3 FROM control.users u WHERE u.id = m.user_id AND m.org_id = $1 AND u.party_id = $2 AND m.role <> $3`, [orgId, partyId, role]);
  }
  const { rows } = await query(
    `SELECT EXISTS (SELECT 1 FROM control.users u WHERE u.party_id = $2) AS account FROM control.orgs o
      WHERE o.id = $1 AND NOT EXISTS (SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 AND u.party_id = $2)`,
    [orgId, partyId],
  );
  if (rows.length === 0) return;
  if ((rows[0] as { account: boolean }).account && !shorthandMembers.has(partyId)) return;
  shorthandMembers.add(partyId);
  await query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [partyId, `${partyId.toLowerCase()}@example.com`, '測試成員']);
  await query('INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [partyId === TEST_PARTY_ID ? TEST_USER_ID : newUlid(), partyId]);
  await query(
    `INSERT INTO control.org_memberships (id, org_id, user_id, role) SELECT $1, $2, u.id, $4 FROM control.users u WHERE u.party_id = $3 ON CONFLICT DO NOTHING`,
    [newUlid(), orgId, partyId, role ?? 'staff'],
  );
}

/** 先等該實例已排隊的查詢跑完再關閉（PGlite issue #1128：關閉時有進行中的語句會讓 CPU 跑滿）。已關閉就略過。 */
async function closeCopy(db: PGliteInterface): Promise<void> {
  if (db.closed) return;
  await db.runExclusive(async () => {});
  if (!db.closed) await db.close();
}

/** 每個測試檔呼叫一次：建一個 PGlite，跑完全部 migration。 */
export async function createTestDb(): Promise<TestDb> {
  const base = new PGlite();
  await base.waitReady;
  await migrate(base, { dir: MIGRATIONS_DIR, runAs: 'app_owner' });
  // 測試的建置步驟：建立種子角色（#856，ADR-0115）。migration 不建它，所以這裡明確建
  await base.exec(readFileSync(DEMO_SEEDER_SQL, 'utf8'));
  // 母體只讀不寫，副本由它複製。先 checkpoint，副本啟動時就不必重放 migration 的 WAL（約 13 MB），每個副本約快三成（#845）
  await base.exec('CHECKPOINT');

  const copies = new Set<PGliteInterface>();
  /** 登記副本。在測試內取得就掛到該測試的結尾，沒有目前測試就留給 close()。 */
  const track = <T extends PGliteInterface>(db: T): T => {
    copies.add(db);
    // 副本可能已被 harness 在測試結束時關掉，呼叫端稍後（afterAll、kit.close()）再 close() 不該丟錯
    const originalClose = db.close.bind(db);
    db.close = async () => {
      if (!db.closed) await originalClose();
    };
    const release = async () => {
      copies.delete(db);
      await closeCopy(db);
    };
    try {
      onTestFinished(release);
    } catch {
      // 不在測試內（beforeAll 之類），由 close() 收
    }
    return db;
  };

  return {
    base,
    raw: async () => track(await base.clone()),
    fresh: async () => {
      const db = await base.clone();
      track(db);
      await db.exec(`SET ROLE ${quoteIdent(APP_ROLE)}`);
      // 不信任約定，當場確認：current_user 不是 app_rw 就不把連線交出去
      const { rows } = await db.query<{ u: string }>('SELECT current_user AS u');
      if (rows[0].u !== APP_ROLE) throw new Error(`測試連線的 current_user 是 ${rows[0].u}，不是 ${APP_ROLE}`);
      const exec = db.exec.bind(db);
      db.exec = async (sql, options) => {
        await provisionTestMember((text, params) => db.query(text, params), sql);
        return exec(sql, options);
      };
      return db;
    },
    close: async () => {
      for (const db of [...copies]) {
        copies.delete(db);
        await closeCopy(db);
      }
      await base.close();
    },
  };
}

/**
 * 暫時換成種子的身分（session_user 是 demo_seeder，權限與 app_rw 相同）做事，做完或丟錯都回到 app_rw。
 * 資料庫只對種子的身分收過去與未來的時間（#856，control.clock_ok）。測試要撥時間、寫過去的資料時用它。
 * 種子的身分不是 app_owner 的成員，所以 callback 內不能 SET ROLE app_owner，要寫備資料的列請在 asSeed 之外做。
 */
export async function asSeed<T>(db: PGliteInterface, fn: () => Promise<T>): Promise<T> {
  await db.exec('SET SESSION AUTHORIZATION demo_seeder');
  try {
    return await fn();
  } finally {
    // PGlite 的 RESET SESSION AUTHORIZATION 不會回到原本的身分，所以明確指定登入時的 postgres
    await db.exec('SET SESSION AUTHORIZATION postgres');
    await db.exec(`SET ROLE ${quoteIdent(APP_ROLE)}`);
  }
}

/** 暫時換成別的角色做事（建表、授權），做完或丟錯都回到 app_rw。 */
export async function asRole<T>(db: PGliteInterface, role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${quoteIdent(role)}`);
  try {
    return await fn();
  } finally {
    await db.exec(`SET ROLE ${quoteIdent(APP_ROLE)}`);
  }
}

/** 測試用的來源申請編號：只用來讓案件「有來源申請」，不對應任何一份申請。 */
export const TEST_SOURCE_REQUEST_ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

/**
 * 測試的資料準備：把案件標成「來自已接受的申請」。
 * 包租案件的出租人只有在案件來自申請時才當成屋主本人；沒有來源申請時分不出是屋主還是業者的人，照員工關係處理（migration 0610）。
 * 直接寫入包租案件、又要讓屋主以成員身分讀它的測試，在建好案件後呼叫。規則只看案件有沒有來源申請，所以不另外建一整份申請；
 * 要測申請本身的請用 request-test-kit 的 seedRequest。
 * 來源申請建立後不得修改（觸發器擋下所有角色），這裡用超級使用者身分、暫時不執行觸發器。做完回到 app_rw。
 */
export async function markCaseSourcedOn(db: PGliteInterface, caseId: string): Promise<void> {
  await db.exec('SET ROLE postgres');
  try {
    await db.exec('SET session_replication_role = replica');
    await db.query('UPDATE org.cases SET source_request_id = $2 WHERE id = $1', [caseId, TEST_SOURCE_REQUEST_ID]);
  } finally {
    await db.exec('SET session_replication_role = origin');
    await db.exec(`SET ROLE ${quoteIdent(APP_ROLE)}`);
  }
}

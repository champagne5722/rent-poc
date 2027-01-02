import type { PGliteInterface } from '@electric-sql/pglite';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../pg/test-harness';

// 守門：當事人的名稱（control.parties.display_name）是帳號名稱，一律由 email 推導，那張表不分組織（migration 0611）。
// 組織替案件成員填的姓名在主辦組織自己的表，只有它自己的交易讀得到；讀案件裡某個人的姓名一律經 org.case_member_name（party-name-sql.ts）。
// 直接取當事人名稱的程式與資料庫函式必須登記在這裡，寫明顯示的是誰的帳號名稱。沒有登記的新讀取會讓這個測試失敗。

const SRC = join(__dirname, '..', '..'); // src/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}
const rel = (path: string) => relative(SRC, path).split(sep).join('/');
const isTestSupport = (path: string) => /\.test\.tsx?$|-suite\.ts$|test-kit|-kit\.ts$|test-cases|test-parties|test-env|\/rls-cases\/|\/demo-seed\//.test(path);

const SQL_KEYWORDS = new Set(['where', 'on', 'set', 'values', 'for', 'order', 'join', 'left', 'inner', 'using', 'as', 'to', 'from', 'and', 'or', 'limit', 'group']);

/** 這個檔有沒有直接讀當事人的名稱：`<別名>.display_name`（別名綁在 control.parties），或沒有別名的 SELECT display_name ... FROM control.parties。 */
function readsPartyName(source: string): boolean {
  const aliases = new Set(
    [...source.matchAll(/control\.parties\s+(?:AS\s+)?([a-z][a-z0-9_]*)\b/gi)].map((m) => m[1].toLowerCase()).filter((a) => !SQL_KEYWORDS.has(a)),
  );
  for (const alias of aliases) if (new RegExp(`\\b${alias}\\.display_name\\b`).test(source)) return true;
  return /SELECT\b[^;`]*\bdisplay_name\b[^;`]*\bFROM\s+control\.parties\s+WHERE\b/i.test(source);
}

/** 直接讀帳號名稱的程式。值是「顯示的是誰的名稱」。 */
const ALLOWED_FILES: Record<string, string> = {
  'lib/auth/account-service.ts': '本人的帳號',
  'lib/auth/whoami.ts': '本人的帳號',
  'lib/orgs/members.ts': '自己組織的成員（都是有帳號的人）',
  'lib/contracts/create-draft.ts': '建約的人自己（受託人姓名）',
  'lib/case-store/party-name-sql.ts': '入帳的登錄者（有帳號，#1591 定出租人看得到），主辦組織與出租人讀到的都是帳號名稱',
};

/** 直接讀帳號名稱的資料庫函式。 */
const ALLOWED_FUNCTIONS: Record<string, string> = {
  'org.case_member_name': '規則本身：自己那一列與自己組織的人是帳號名稱；主辦組織看承租人與共同承租人不回帳號名稱',
  'org.case_party_name': '不是案件成員的人（主辦組織的承辦人員、記錄的人），只給主辦組織自己開的交易與本人；成員交給 org.case_member_name',
  'org.org_party_name': '自己組織的成員，以及沒有成員列的人（離開組織的同事），只給那個組織自己開的交易與本人；案件成員交給 org.case_member_name',
  'org.brokering_tasks': '被指派的經紀人（執業人員，有帳號）',
  'registry.org_employments': '自己組織的執業人員（有帳號）',
  'registry.party_signer_candidates': '執業主體的當事人簽署人，取自組織成員（有帳號）',
  'registry.signing_view': '簽章席位上的執業人員（有帳號）',
  'registry.request_manager': '業者自己的管理人員（有帳號）',
  'registry.request_principal': '送出申請的屋主（有帳號）。代辦帳號的名稱是業者在代辦申請填的',
  'registry.proxy_confirm_begin': '建立代辦帳號，名稱取自業者在代辦申請填的屋主姓名（寫入，不是讀取）',
  'registry.review_queue': '平台營運者的審核台：執業人員的名稱',
  'registry.review_item_detail': '平台營運者的審核台：執業人員的名稱',
};

describe('程式：直接讀當事人名稱的檔案', () => {
  const files = sourceFiles(SRC).filter((f) => !isTestSupport(rel(f)));

  it('有掃到 src 底下的檔案', () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it('只有登記過的檔案直接讀 control.parties.display_name', () => {
    const offenders = files.filter((f) => readsPartyName(readFileSync(f, 'utf8'))).map(rel).sort();
    // 修法：案件裡的人改用 CASE_MEMBER_NAME_SQL 或 CASE_PARTY_NAME_SQL（src/lib/case-store/party-name-sql.ts）；確定顯示的是有帳號的人自己的名稱時才登記
    expect(offenders.filter((f) => !Object.hasOwn(ALLOWED_FILES, f))).toEqual([]);
    expect(Object.keys(ALLOWED_FILES).filter((f) => !offenders.includes(f)).sort()).toEqual([]);
  });

  it('偵測得到三種寫法（別名、AS 別名、沒有別名）', () => {
    expect(readsPartyName('SELECT p.display_name FROM org.x m JOIN control.parties p ON p.id = m.party_id')).toBe(true);
    expect(readsPartyName('LEFT JOIN control.parties AS rp ON true ... rp.display_name')).toBe(true);
    expect(readsPartyName('SELECT display_name, email FROM control.parties WHERE id = $1')).toBe(true);
    expect(readsPartyName('SELECT org.case_member_name(m.id) AS display_name, p.email FROM control.parties p')).toBe(false);
    expect(readsPartyName('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)')).toBe(false);
  });
});

// 主辦組織填的姓名在它自己的表（org.case_member_names），別的組織與案件成員的交易讀不到：這一層由資料庫擋，不靠程式遮。
// 這裡只守「顯示姓名的規則不分岔」：碰這張表的程式集中在一個檔，其他地方一律經 party-name-sql.ts。
const touchesOwnNames = (source: string): boolean => /\borg\.case_member_names\b/.test(source);
const ALLOWED_OWN_NAME_FILES: Record<string, string> = {
  'lib/case-store/repository.ts': '寫入與改姓名；更正 Email、續約帶入共同承租人時，把自己填的姓名帶到新的一列',
};

describe('程式：直接碰主辦組織填的姓名的檔案', () => {
  it('只有登記過的檔案讀寫 org.case_member_names', () => {
    const offenders = sourceFiles(SRC).filter((f) => !isTestSupport(rel(f)) && touchesOwnNames(readFileSync(f, 'utf8'))).map(rel).sort();
    expect(offenders).toEqual(Object.keys(ALLOWED_OWN_NAME_FILES).sort());
  });
});

describe('資料庫：直接讀當事人名稱的函式', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  beforeAll(async () => {
    testDb = await createTestDb();
    db = await testDb.raw();
  });
  afterAll(async () => {
    await db.close();
    await testDb.close();
  });

  it('只有登記過的函式讀 control.parties 的名稱', async () => {
    const { rows } = await db.query<{ key: string }>(
      `SELECT DISTINCT n.nspname || '.' || p.proname AS key FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('org', 'registry', 'control', 'audit', 'vault') AND p.prosrc ~ 'parties' AND p.prosrc ~ 'display_name'`,
    );
    const found = rows.map((r) => r.key).sort();
    expect(found.filter((k) => !Object.hasOwn(ALLOWED_FUNCTIONS, k))).toEqual([]);
    expect(Object.keys(ALLOWED_FUNCTIONS).filter((k) => !found.includes(k)).sort()).toEqual([]);
  });

  it('網站的連線不能修改或刪除當事人，新增時名稱由觸發器決定：帳號名稱沒有別人能改的路徑', async () => {
    const { rows } = await db.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE table_schema = 'control' AND table_name = 'parties' AND grantee = 'app_rw' ORDER BY privilege_type`,
    );
    expect(rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);
    const triggers = await db.query<{ tgname: string }>(
      `SELECT t.tgname FROM pg_trigger t WHERE t.tgrelid = 'control.parties'::regclass AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgtype & 7 = 7`,
    );
    // tgtype 的位元：1 是每一列、2 是之前、4 是新增
    expect(triggers.rows.map((r) => r.tgname)).toEqual(['parties_account_name']);
  });

  it('收款帳戶：持有人是當事人時資料庫不讓存姓名，查不出來源的名稱沒有地方可以抄進去', async () => {
    const { rows } = await db.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'payment_accounts_holder_name_source' AND convalidated`);
    expect(rows.map((r) => r.def)).toEqual(['CHECK (((holder_party_id IS NULL) = (holder_name IS NOT NULL)))']);
  });

  it('留著原名的兩張表，網站的連線沒有任何權限', async () => {
    const { rows } = await db.query(
      `SELECT 1 FROM information_schema.role_table_grants WHERE table_schema = 'control' AND table_name IN ('party_unverified_names', 'payment_account_unverified_names') AND grantee IN ('app_rw', 'PUBLIC')`,
    );
    expect(rows).toEqual([]);
  });
});

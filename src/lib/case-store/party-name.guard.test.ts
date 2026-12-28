import type { PGliteInterface } from '@electric-sql/pglite';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../pg/test-harness';

// 守門：當事人的名稱（control.parties.display_name）是帳號名稱，一律由 email 推導，那張表不分組織（migration 0611）。
// 組織替案件成員填的姓名在成員列，只給主辦組織；讀案件裡某個人的姓名一律經 org.case_member_name（party-name-sql.ts）。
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
  'lib/case-store/party-name-sql.ts': '入帳的登錄者（有帳號，#1591 定出租人看得到），給別的組織時只給帳號名稱',
};

/** 直接讀帳號名稱的資料庫函式。 */
const ALLOWED_FUNCTIONS: Record<string, string> = {
  'org.case_member_name': '規則本身：主辦組織填的姓名只給主辦組織；承租人與共同承租人不回帳號名稱',
  'org.case_party_name': '不是案件成員的人（主辦組織的承辦人員、記錄的人）；成員交給 org.case_member_name',
  'org.org_party_name': '自己組織的成員（有帳號）；案件成員交給 org.case_member_name',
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

// 主辦組織填的姓名（org.case_members.display_name）不得繞過 org.case_member_name 直接讀：讀的人可能是別的組織或承租人。
/** 這個檔有沒有從成員列讀 display_name。寫入（INSERT 的欄位清單、UPDATE ... SET）不算。 */
function readsTypedName(source: string): boolean {
  return [...source.matchAll(/`[^`]*\borg\.case_members\b[^`]*`/g)].some(([sql]) => {
    const reads = sql.replace(/INSERT INTO org\.case_members\s*\([^)]*\)/gi, '').replace(/SET display_name = \S+/gi, '').replace(/\)?\s*AS display_name\b/gi, '');
    return /\bdisplay_name\b/i.test(reads);
  });
}
const ALLOWED_TYPED_NAME_FILES: Record<string, string> = {
  'lib/case-store/repository.ts': '改姓名時比對舊值（主辦組織自己的交易）',
  'lib/case-store/renewal.ts': '續約案件帶入共同承租人時抄姓名（主辦組織自己的交易）',
};

describe('程式：直接讀主辦組織填的姓名的檔案', () => {
  it('只有登記過的檔案直接讀 org.case_members.display_name', () => {
    const offenders = sourceFiles(SRC).filter((f) => !isTestSupport(rel(f)) && readsTypedName(readFileSync(f, 'utf8'))).map(rel).sort();
    expect(offenders).toEqual(Object.keys(ALLOWED_TYPED_NAME_FILES).sort());
  });

  it('偵測得到讀取，不把寫入算進來', () => {
    expect(readsTypedName('`SELECT m.display_name FROM org.case_members m`')).toBe(true);
    expect(readsTypedName('`SELECT id FROM org.case_members WHERE display_name IS NOT NULL`')).toBe(true);
    expect(readsTypedName('`SELECT org.case_member_name(m.id) AS display_name FROM org.case_members m`')).toBe(false);
    expect(readsTypedName('`INSERT INTO org.case_members (id, display_name) VALUES ($1, $2)`')).toBe(false);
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

  it('留著原名的表，網站的連線沒有任何權限', async () => {
    const { rows } = await db.query(
      `SELECT 1 FROM information_schema.role_table_grants WHERE table_schema = 'control' AND table_name = 'party_unverified_names' AND grantee IN ('app_rw', 'PUBLIC')`,
    );
    expect(rows).toEqual([]);
  });
});

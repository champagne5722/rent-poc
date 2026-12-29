import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lockCase } from '@/lib/case-store/case-lock';
import { setTenantMemberName } from '@/lib/case-store';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { DATA_DIR } from '@/lib/db';
import { seedCertificateCase } from '@/lib/inspection-certificates/test-kit';
import { readPdfItems, squash } from '@/lib/pdf-text-kit';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/database';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '@/lib/pg/pg-database-kit';
import { actAs, actAsContext, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { MIGRATIONS_DIR } from '@/lib/pg/test-harness';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { certificateSubject, signing } from '@/lib/signing-module';
import { enqueueSignTaskCreation } from '@/lib/signing-module/outbox';
import { loadPaymentAccountList } from '@/lib/payment-accounts/load';
import { deliveryTargetOf } from '@/lib/sublease-consent-delivery/target';
import { GET as getHolderOptions } from '../payment-accounts/holder-options/route';
import { GET as getAccounts, POST as postAccount } from '../payment-accounts/route';
import { GET as getAccount, PUT as putAccount } from '../payment-accounts/[id]/route';
import { GET as getCases } from './route';
import { GET as getCase } from './[id]/route';
import { PATCH as patchMember } from './[id]/members/[memberId]/route';
import { POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { POST as postCheck } from './[id]/inspections/[inspectionId]/certificates/[certId]/check/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { GET as tenantGetOne } from '../tenant/cases/[id]/route';

// 上線前就有的資料，套上 0611 之後從 route 把日常流程走完（#1783），真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
// 資料用 0611 之前的結構寫入：代管的屋主（在別的組織）、更正過 Email 的承租人、共同承租人，姓名都只留在當事人那一列。
// 走的是 route handler：找人（清單、詳情）、選收款帳戶持有人、點交送簽（讀簽署服務實際收到的 PDF）、附件二的收件人、補填姓名。
// 另有兩個交易真的重疊的案例：改姓名與點交送簽同時發生，兩種先後都不會送出和資料不一致的姓名。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'party-names-flow-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const adminUrl = process.env.TEST_DATABASE_URL;
const MIGRATION = '0611_case_member_names.sql';
const HIDDEN = '沒有權限看姓名';
const CHEN = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' };
const WANG = { name: '王建國', email: 'wang.jianguo@beichen.example.com' };

describe.skipIf(!adminUrl)('真實 PostgreSQL：上線前的資料走完日常流程', () => {
  let dbh: PgTestDatabase;
  const [orgA, orgB] = [newUlid(), newUlid()];
  // 代管租賃：屋主在乙組織，承租人更正過一次 Email，另有一位共同承租人
  const managed = { caseId: newUlid(), contractId: newUlid(), owner: newUlid(), lessee: [newUlid(), newUlid()], co: newUlid() };
  // 轉租：承租人更正過一次 Email，另有一位共同承租人。點交送簽與附件二走這一件
  const sublet = { caseId: newUlid(), contractId: newUlid(), lessee: [newUlid(), newUlid()], co: newUlid() };

  const owner = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await dbh.owner.query<T>(sql, params)).rows;
  const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
  const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const req = (method: string, payload?: unknown) =>
    new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const caseCtx = (id: string) => ({ params: Promise.resolve({ id }) });
  const memberCtx = (id: string, memberId: string) => ({ params: Promise.resolve({ id, memberId }) });
  const certCtx = (id: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id, inspectionId, certId }) });
  const memberIdOf = (caseId: string, relation: string) =>
    inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = $2 AND upper_inf(valid_period)`, [caseId, relation])).rows[0].id);
  const rename = async (caseId: string, relation: string, name: string) => patchMember(req('PATCH', { name }), memberCtx(caseId, await memberIdOf(caseId, relation)));
  const membersOf = async (caseId: string) =>
    ((await json(await getCase(req('GET'), caseCtx(caseId)))).data.members as { relation: string; displayName: string; validUntil: string | null }[]).filter((m) => m.validUntil === null).map((m) => `${m.relation} [${m.displayName}]`).sort();
  const taskCount = (certId: string) => inA(async (tx) => (await tx.query(`SELECT 1 FROM org.sign_tasks WHERE subject_type = 'handover_certificate' AND subject_id = $1`, [certId])).rows.length);
  async function sentPdfText(certId: string): Promise<string> {
    const ref = await inA(async (tx) => (await tx.query<{ provider_task_ref: string }>(`SELECT provider_task_ref FROM org.sign_tasks WHERE subject_type = 'handover_certificate' AND subject_id = $1`, [certId])).rows[0].provider_task_ref);
    const pages = await readPdfItems(new Uint8Array(fs.readFileSync(path.join(DATA_DIR, 'mock-signing', `${ref}.pdf`))));
    return squash(pages.flat().map((i) => i.str).join(''));
  }
  /** 結果還沒出來（另一個交易還握著鎖）。 */
  const pending = async (p: Promise<unknown>) => (await Promise.race([p.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 400))])) === true;
  function gate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  }

  /** 上線前的一件案件：完成的契約、更正過一次 Email 的承租人、一位共同承租人。照 0611 之前的程式留下的樣子寫入。 */
  async function seedLegacyCase(c: { caseId: string; contractId: string; lessee: string[]; co: string }, kind: 'lease' | 'sublease', label: string, landlord: { name: string; email: string }) {
    await owner(
      `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
       VALUES ($1, $2, 'active', $3, $4, '2026-01-01', '2026-12-31', 20000, $5)`,
      [c.caseId, orgA, kind === 'lease' ? 'managed' : null, `${label}案件`, kind],
    );
    const emails = [`${label}-first@example.com`, `${label}-second@example.com`];
    await owner(`INSERT INTO org.contracts (id, org_id, case_id, contract_type, status, fields) VALUES ($1, $2, $3, $4, 'completed', $5)`, [
      c.contractId,
      orgA,
      c.caseId,
      kind,
      JSON.stringify({
        landlordName: landlord.name,
        landlordEmail: landlord.email,
        tenantName: `${label}合約上的承租人`,
        tenantEmail: emails[0],
        equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }],
      }),
    ]);
    await owner(ATTACH_CONTRACT_SQL, [c.caseId, c.contractId]);
    const at = ['2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z'];
    for (const [i, partyId] of c.lessee.entries()) {
      // 當事人的名稱是別的組織先填的，和這個組織的合約不同
      await owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, emails[i], '別的組織先填的承租人']);
      await owner(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessee', tstzrange($5::timestamptz, $6::timestamptz, '[)'))`, [newUlid(), orgA, c.caseId, partyId, at[i], at[i + 1] ?? null]);
    }
    await owner('SET session_replication_role = replica');
    await owner(`INSERT INTO org.case_events (id, org_id, case_id, type, payload, occurred_at) VALUES ($1, $2, $3, 'member_replaced', $4::jsonb, $5)`, [
      newUlid(),
      orgA,
      c.caseId,
      JSON.stringify({ relation: 'lessee', fromPartyId: c.lessee[0], toPartyId: c.lessee[1] }),
      at[1],
    ]);
    await owner('SET session_replication_role = origin');
    await owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [c.co, `${label}-co@example.com`, '別的組織先填的共同承租人']);
    await owner(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'co_lessee', tstzrange($5::timestamptz, NULL, '[)'))`, [newUlid(), orgA, c.caseId, c.co, at[0]]);
    return emails;
  }

  // 上線前的收款帳戶：舊的選單把當事人的名稱（可能是別的組織填的）抄進持有人姓名，自動補的現金帳戶名稱也帶著它
  const accounts = { owner: newUlid(), ownerCash: newUlid(), co: newUlid(), coCash: newUlid(), other: newUlid(), otherCash: newUlid(), staff: newUlid(), closed: newUlid() };
  const staff = { party: newUlid(), user: newUlid() };
  async function seedLegacyAccounts() {
    const add = (id: string, name: string, kind: string, partyId: string | null, holderName: string, last4: string | null) =>
      owner(
        `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_party_id, holder_name, account_kind, bank_code, account_last4)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, orgA, name, kind, partyId, holderName, last4 === null ? 'cash' : 'general', last4 === null ? null : '812', last4],
      );
    await add(accounts.owner, '收租帳戶', 'lessor', managed.owner, '別的組織先填的屋主', '1111');
    await add(accounts.ownerCash, '別的組織先填的屋主 現金收取', 'lessor', managed.owner, '別的組織先填的屋主', null);
    await add(accounts.co, '退款帳戶', 'lessor', managed.co, '別的組織先填的共同承租人', '2222');
    await add(accounts.coCash, '別的組織先填的共同承租人 現金收取', 'lessor', managed.co, '別的組織先填的共同承租人', null);
    await add(accounts.other, '自己登錄的帳戶', 'other', null, '自己填的陳先生', '3333');
    await add(accounts.otherCash, '自己填的陳先生 現金收取', 'other', null, '自己填的陳先生', null);
    await add(accounts.closed, '停用的帳戶', 'owner', managed.owner, '別的組織先填的屋主', '5555');
    await owner('UPDATE org.payment_accounts SET deactivated_at = now() WHERE id = $1', [accounts.closed]);
    // 離開組織的同事：不是任何案件的成員
    await owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [staff.party, 'former-staff@example.com', '別的組織先填的同事']);
    await add(accounts.staff, '同事的帳戶', 'manager', staff.party, '別的組織先填的同事', '4444');
    // 屋主的帳戶已經收過款：有分錄引用，持有人鎖定
    const journalId = newUlid();
    await owner('SET session_replication_role = replica');
    await owner(`INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES ($1, $2, $3, $4, 1, $5, 20000, 0)`, [newUlid(), orgA, managed.caseId, journalId, `asset.bank.${accounts.owner}`]);
    await owner('SET session_replication_role = origin');
  }
  /** 帳戶除了姓名與自動名稱以外的每一欄。 */
  const accountFacts = () =>
    owner(
      `SELECT id, org_id, holder_kind, holder_party_id, account_kind, bank_code, account_last4, created_at, deactivated_at, registered_by_org_id, locked_at_handover FROM org.payment_accounts
        WHERE id = ANY($1) ORDER BY id`,
      [Object.values(accounts)],
    );
  let accountsBefore: unknown;

  let subletEmails: string[] = [];
  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8, { stopBefore: MIGRATION });
    installTxDriver(pgDriver(dbh.pool));
    await owner(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲代管'), ($2, '屋主的組織')`, [orgA, orgB]);
    await owner(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
    await owner(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號'), ($2, 'house-owner@example.com', '別的組織先填的屋主')`, [TEST_PARTY_ID, managed.owner]);
    await seedLegacyCase(managed, 'lease', '代管', { name: '代管合約上的屋主', email: 'house-owner@example.com' });
    await owner(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessor', tstzrange('2026-01-01T00:00:00Z', NULL, '[)'))`, [newUlid(), orgA, managed.caseId, managed.owner]);
    subletEmails = await seedLegacyCase(sublet, 'sublease', '轉租', WANG);
    await owner(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessor', tstzrange('2026-01-01T00:00:00Z', NULL, '[)'))`, [newUlid(), orgA, sublet.caseId, TEST_PARTY_ID]);
    await seedLegacyAccounts();
    accountsBefore = await accountFacts();
    await owner(`SELECT set_config('app.org_id', '', false)`);
    await dbh.migrateRest();
    actAs(orgA);
  }, 180_000);

  afterAll(async () => {
    installTxDriver(undefined);
    await dbh?.close();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());

  it('找人：清單與詳情看得到合約上的姓名（更正過 Email 的承租人、代管的屋主）；共同承租人顯示未填，不是別的組織先填的', async () => {
    const list = (await json(await getCases(req('GET')))).data as { id: string; lesseeNames: string | null }[];
    expect(list.find((k) => k.id === managed.caseId)!.lesseeNames).toBe('代管合約上的承租人');
    expect(list.find((k) => k.id === sublet.caseId)!.lesseeNames).toBe('轉租合約上的承租人');
    expect(await membersOf(managed.caseId)).toEqual(['co_lessee []', 'lessee [代管合約上的承租人]', 'lessor [代管合約上的屋主]']);
    const all = JSON.stringify([list, await json(await getCase(req('GET'), caseCtx(managed.caseId))), await json(await getCase(req('GET'), caseCtx(sublet.caseId)))]);
    expect(all).not.toContain('別的組織先填的');
  });

  it('選收款帳戶持有人：屋主與承租人用合約上的姓名選得到；沒有姓名的共同承租人不在選單，回應指到要補填的案件', async () => {
    const body = await json(await getHolderOptions());
    const options = body.data as { partyId: string; displayName: string }[];
    expect(options.find((o) => o.partyId === managed.owner)).toEqual({ partyId: managed.owner, displayName: '代管合約上的屋主' });
    expect(options.find((o) => o.partyId === managed.lessee[1])).toEqual({ partyId: managed.lessee[1], displayName: '代管合約上的承租人' });
    expect(options.some((o) => o.partyId === managed.co || o.partyId === sublet.co)).toBe(false);
    expect((body.missingNames as { caseId: string }[]).map((m) => m.caseId).sort()).toEqual([managed.caseId, sublet.caseId].sort());
    const created = await postAccount(req('POST', { name: '屋主的帳戶', holderKind: 'lessor', holderPartyId: managed.owner, holderName: '代管合約上的屋主', method: 'bank', bankCode: '812', accountLast4: '0123' }));
    expect(created.status).toBe(201);
  });

  it('上線前就登錄的收款帳戶：列表、API、編輯回填與自動補的現金帳戶都沒有別的組織先填的姓名；帳務關聯與自己填的不動', async () => {
    type Account = { id: string; name: string; holderName: string; holderPartyId: string | null; locked: boolean; holderKind: string };
    const listed = (await json(await getAccounts())).data as Account[];
    const page = await loadPaymentAccountList();
    expect(page).toEqual({ kind: 'ok', items: listed });
    const byId = (id: string) => listed.find((a) => a.id === id)!;
    const one = async (id: string) => (await json(await getAccount(req('GET'), caseCtx(id)))).data as Account;
    expect(JSON.stringify(listed)).not.toContain('別的組織先填的');
    // 屋主：主辦組織自己的合約上有姓名，用那一個。共同承租人：沒有自己的來源，空白（畫面顯示未填姓名）
    expect(byId(accounts.owner)).toMatchObject({ name: '收租帳戶', holderName: '代管合約上的屋主', holderPartyId: managed.owner, locked: true });
    expect(byId(accounts.ownerCash)).toMatchObject({ name: '代管合約上的屋主 現金收取', holderName: '代管合約上的屋主' });
    expect(byId(accounts.co)).toMatchObject({ name: '退款帳戶', holderName: '', holderPartyId: managed.co });
    expect(byId(accounts.coCash)).toMatchObject({ name: '現金收取', holderName: '' });
    expect(byId(accounts.closed)).toMatchObject({ holderName: '代管合約上的屋主' });
    // 離開的同事不是承租人：是帳號名稱
    expect(byId(accounts.staff)).toMatchObject({ holderName: 'former-staff' });
    // 沒有當事人的持有人是這個組織自己打的，來源清楚
    expect(byId(accounts.other)).toMatchObject({ name: '自己登錄的帳戶', holderName: '自己填的陳先生' });
    expect(byId(accounts.otherCash)).toMatchObject({ name: '自己填的陳先生 現金收取', holderName: '自己填的陳先生' });
    expect(await one(accounts.co)).toEqual(byId(accounts.co));
    await owner(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
    expect(await accountFacts()).toEqual(accountsBefore);
    await owner(`SELECT set_config('app.org_id', '', false)`);

    // 編輯畫面把讀到的值原樣送回來：沒有姓名的、已有分錄鎖定的，都只改得了名稱，持有人不變
    for (const id of [accounts.co, accounts.owner]) {
      const a = byId(id) as Account & { bankCode: string; accountLast4: string };
      const res = await putAccount(req('PUT', { name: `${a.name}（改名）`, method: 'bank', holderKind: a.holderKind, holderPartyId: a.holderPartyId, holderName: a.holderName, bankCode: a.bankCode, accountLast4: a.accountLast4 }), caseCtx(id));
      expect(res.status).toBe(200);
      expect(await one(id)).toMatchObject({ name: `${a.name}（改名）`, holderName: a.holderName, holderPartyId: a.holderPartyId });
    }
  });

  it('上線後替還沒有姓名的共同承租人登錄帳戶：帳戶與自動補的現金帳戶都沒有借用帳號名稱或請求帶來的姓名', async () => {
    const created = await postAccount(req('POST', { name: '另一個退款帳戶', holderKind: 'lessor', holderPartyId: sublet.co, holderName: '請求帶來的姓名', method: 'bank', bankCode: '812', accountLast4: '7777' }));
    expect(created.status).toBe(201);
    const { id, cashAccountId } = (await json(created)).data;
    expect((await json(await getAccount(req('GET'), caseCtx(id)))).data).toMatchObject({ holderName: '', holderPartyId: sublet.co });
    expect((await json(await getAccount(req('GET'), caseCtx(cashAccountId)))).data).toMatchObject({ name: '現金收取', holderName: '' });
  });

  it('收款帳戶的既有資料處理：原來的姓名留在網站讀不到的表，再跑一次什麼都不變，觸發器照舊擋', async () => {
    const kept = await owner<{ account_id: string; holder_name: string; account_name: string }>('SELECT account_id, holder_name, account_name FROM control.payment_account_unverified_names ORDER BY account_id');
    expect(kept.map((r) => r.account_id)).toEqual([accounts.owner, accounts.ownerCash, accounts.co, accounts.coCash, accounts.staff, accounts.closed].sort());
    expect(kept.find((r) => r.account_id === accounts.coCash)).toMatchObject({ holder_name: '別的組織先填的共同承租人', account_name: '別的組織先填的共同承租人 現金收取' });
    await expect(dbh.pool.query('SELECT 1 FROM control.payment_account_unverified_names')).rejects.toMatchObject({ code: '42501' });

    const state = async () => {
      await owner(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
      const rows = JSON.stringify([await owner('SELECT * FROM org.payment_accounts ORDER BY id'), await owner('SELECT * FROM control.payment_account_unverified_names ORDER BY account_id')]);
      await owner(`SELECT set_config('app.org_id', '', false)`);
      return rows;
    };
    const before = await state();
    const block = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION), 'utf8').split('-- account-names-data:start')[1].split('-- account-names-data:end')[0];
    await dbh.owner.query(block);
    expect(await state()).toBe(before);
    await expect(inA((tx) => tx.query(`UPDATE org.payment_accounts SET holder_kind = 'owner' WHERE id = $1`, [accounts.owner]))).rejects.toThrow(/停用並新增/);
  });

  it('屋主（別的組織）與承租人端：讀不到主辦組織之後補填的姓名；自己那一列是自己的帳號名稱', async () => {
    // 代管租賃的成員 route 要有委託的連結才放行，這份舊資料沒有建委託案件：補填直接走同一個寫入函式
    expect(await inA(async (tx) => setTenantMemberName(tx, managed.caseId, await memberIdOfTx(tx, managed.caseId, 'co_lessee'), '主辦補填的共同承租人'))).toMatchObject({ ok: true, changed: true });
    actAsContext({ kind: 'org', orgId: orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: managed.owner, role: 'admin', requestId: 't' });
    // 完成的租約是屋主自己簽的：看得到合約上的承租人；共同承租人不在合約上
    expect(await membersOf(managed.caseId)).toEqual([`co_lessee [${HIDDEN}]`, 'lessee [代管合約上的承租人]', 'lessor [house-owner]']);
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: managed.co, requestId: 't' });
    const detail = await json(await tenantGetOne(req('GET'), caseCtx(managed.caseId)));
    expect(detail.data.lessorNames).toEqual([HIDDEN]);
    expect(JSON.stringify(detail)).not.toContain('主辦補填的');
    actAs(orgA);
    expect(await membersOf(managed.caseId)).toEqual(['co_lessee [主辦補填的共同承租人]', 'lessee [代管合約上的承租人]', 'lessor [代管合約上的屋主]']);
    // 補填之後，他的收款帳戶跟著顯示，不必另外改帳戶
    expect(((await json(await getAccount(req('GET'), caseCtx(accounts.co)))).data as { holderName: string }).holderName).toBe('主辦補填的共同承租人');
  });

  describe('點交送簽與附件二（轉租案件）', () => {
    let recordId = '';
    let certId = '';
    const check = () => postCheck(req('POST', { practitioner: CHEN }), certCtx(sublet.caseId, recordId, certId));
    const send = () => postSend(req('POST', { practitioner: CHEN }), certCtx(sublet.caseId, recordId, certId));
    const generate = async () => {
      const res = await postGenerate(req('POST'), { params: Promise.resolve({ id: sublet.caseId, inspectionId: recordId }) });
      expect(res.status).toBe(201);
      return (await json(res)).data.id as string;
    };

    beforeAll(async () => {
      // 點交是上線後才做的動作：在舊案件上建一筆兩位承租人都確認過的點交紀錄
      const seeded = await seedCertificateCase({ orgA } as RouteDb, {
        variant: 'sublease',
        existing: { caseId: sublet.caseId, contractId: sublet.contractId },
        lessees: [
          { email: subletEmails[1], name: '' },
          { email: '轉租-co@example.com', name: '' },
        ],
      });
      recordId = seeded.recordId;
      certId = await generate();
    });

    it('共同承租人沒有姓名：送簽被擋，原因指到案件成員補填；附件二的收件人看得到承租人在合約上的姓名', async () => {
      const blocked = await send();
      expect(blocked.status).toBe(400);
      const reason = (await json(blocked)).reasons.find((r: { code: string }) => r.code === 'lessee_name_missing');
      expect(reason.action).toEqual({ label: '到案件成員填寫姓名', href: `/cases/${sublet.caseId}#case-members` });
      const target = await inA((tx) => deliveryTargetOf(tx, sublet.caseId));
      expect(target!.recipients.map((r) => [r.relation, r.name])).toEqual([['lessee', '轉租合約上的承租人'], ['co_lessee', '']]);
    });

    it('補填之後：檢查通過，簽署人與送出的 PDF 是合約上的承租人姓名加上補填的共同承租人姓名', async () => {
      // 主辦組織另外替承租人填的姓名不印在證明上：有完成的合約就用合約上的
      expect((await rename(sublet.caseId, 'lessee', '主辦另外填的承租人')).status).toBe(200);
      expect((await rename(sublet.caseId, 'co_lessee', '補填的共同承租人')).status).toBe(200);
      const checked = (await json(await check())).data;
      expect(checked).toMatchObject({ ok: true, reasons: [] });
      expect(checked.signers.filter((s: { role: string }) => s.role === 'party_b').map((s: { name: string }) => s.name)).toEqual(['轉租合約上的承租人', '補填的共同承租人']);
      expect((await send()).status).toBe(200);
      const text = await sentPdfText(certId);
      expect(text).toContain('承租人：轉租合約上的承租人');
      expect(text).toContain('承租人：補填的共同承租人');
      expect(text).not.toMatch(/主辦另外填的|別的組織先填的/);
      expect((await signing.getProgress(certificateSubject(certId)))!.signers.filter((s) => s.role === 'party_b').map((s) => s.name)).toEqual(['轉租合約上的承租人', '補填的共同承租人']);
      const target = await inA((tx) => deliveryTargetOf(tx, sublet.caseId));
      expect(target!.recipients.map((r) => [r.relation, r.name])).toEqual([['lessee', '主辦另外填的承租人'], ['co_lessee', '補填的共同承租人']]);
    });

    describe('改姓名與點交送簽同時發生', () => {
      beforeAll(async () => {
        // 上一份已送簽：撤掉簽署任務之外的做法是另產一份。這裡把舊的作廢後重新產出
        await inA(async (tx) => {
          await tx.query(`UPDATE org.inspection_certificates SET state = 'lapsed', lapse_reason = 'voided', lapsed_at = now() WHERE id = $1`, [certId]);
        });
        certId = await generate();
      });

      it('改姓名的交易先開始、還沒提交：送簽等它；提交後送簽發現資料變了，不送，請人重新確認', async () => {
        const held = gate();
        const renaming = inA(async (tx) => {
          const result = await setTenantMemberName(tx, sublet.caseId, await memberIdOfTx(tx, sublet.caseId, 'co_lessee'), '同時改的共同承租人');
          await held.opened;
          return result;
        });
        // 等改姓名的交易握住案件的鎖
        await new Promise((resolve) => setTimeout(resolve, 200));
        const sending = send();
        expect(await pending(sending)).toBe(true);
        held.open();
        expect(await renaming).toMatchObject({ ok: true, changed: true });
        const res = await sending;
        expect(res.status).toBe(409);
        expect(await json(res)).toMatchObject({ code: 'members_changed' });
        expect(await taskCount(certId)).toBe(0);
      });

      it('送簽的交易先開始、還沒提交：改姓名等它；送簽處理中改姓名被擋，送出的是送簽當下的姓名', async () => {
        const held = gate();
        // 送簽的第一個交易：鎖案件、核對資料、留下處理中的那一列
        const sendingTx = inA(async (tx) => {
          await lockCase(tx, sublet.caseId);
          const id = await enqueueSignTaskCreation(tx, certificateSubject(certId));
          await held.opened;
          return id;
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        const renaming = rename(sublet.caseId, 'co_lessee', '處理中改的');
        expect(await pending(renaming)).toBe(true);
        held.open();
        const outboxId = await sendingTx;
        const res = await renaming;
        expect(res.status).toBe(409);
        expect(await json(res)).toMatchObject({ code: 'certificate_sending' });
        // 那次送簽沒有完成（服務商沒有回來）：標成失敗之後，重新送出的是資料庫現在的姓名
        await inA((tx) => tx.query(`UPDATE org.outbox SET status = 'failed' WHERE id = $1`, [outboxId]));
        expect((await send()).status).toBe(200);
        const text = await sentPdfText(certId);
        expect(text).toContain('承租人：同時改的共同承租人');
        expect(text).not.toContain('處理中改的');
      });
    });
  });
});

async function memberIdOfTx(tx: OrgTx, caseId: string, relation: string): Promise<string> {
  return (await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = $2 AND upper_inf(valid_period)`, [caseId, relation])).rows[0].id;
}

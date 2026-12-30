import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTxDriver } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, markCaseSourcedPg, type PgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import type { RequestContext } from '../request-context';
import { loadContractDocForMember } from './member-load';

// 案件成員讀文件頁的縮減檢視，真實 PostgreSQL 版（#952，ADR-0117）。
// PGlite 的完整行為測試在 member-load.test.ts。這裡驗證三件在真實 PostgreSQL 才可靠的事：
// 1. 成員讀得到縮減檢視，序列化結果沒有主辦專屬的內容（簽署人名稱與 email、合約欄位的姓名與金額）。
// 2. 不是成員、關係已結束、草稿、轉租的屋主、其他關係，與不存在的合約是同一個結果。
// 3. 成員路徑讀不到別案件的合約：同一個組織的另一件案件（成員不在裡面）、別的組織的案件，都是 not_found。
// 連線池只開 1 條，每個交易重用同一條連線。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('案件成員的文件頁縮減檢視（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  const host = newUlid();
  const otherHost = newUlid();
  const owner = newUlid();
  const ended = newUlid();
  const outsider = newUlid();
  const subOwner = newUlid();
  const caseMine = newUlid();
  const caseSibling = newUlid(); // 同一個主辦組織的另一件案件，owner 不是成員
  const caseOther = newUlid(); // 別的組織的案件
  const caseSublease = newUlid();
  const cMine = newUlid();
  const cDraft = newUlid();
  const cSibling = newUlid();
  const cOther = newUlid();
  const cSublease = newUlid();
  const SECRET = ['陳秘密名', 'secret-signer@example.com', '99999', '林甲屋主'];

  const rcOf = (partyId: string): Extract<RequestContext, { kind: 'org' }> => ({
    kind: 'org',
    orgId: newUlid(),
    hasPracticeEntity: false,
    userId: newUlid(),
    partyId,
    role: 'admin',
    requestId: 't',
  });

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 1);
    useTxDriver(pgDriver(dbh.pool));
    const o = dbh.owner;
    await o.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '業者'), ($2, '別家業者')`, [host, otherHost]);
    for (const id of [owner, ended, outsider, subOwner]) await o.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '屋主甲')`, [id, `${id.toLowerCase()}@example.com`]);
    const kase = (id: string, org: string, kind: string, title: string) =>
      o.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, $3, 'signing', $4)`, [id, org, kind, title]);
    await kase(caseMine, host, 'master_lease', '我的包租案件');
    await kase(caseSibling, host, 'master_lease', '同業者的別件案件');
    await kase(caseOther, otherHost, 'master_lease', '別家的案件');
    await kase(caseSublease, host, 'sublease', '轉租案件');
    // 包租案件來自已接受的申請：出租人才是屋主本人（migration 0610）
    for (const id of [caseMine, caseSibling, caseOther]) await markCaseSourcedPg(o, id);
    const member = (caseId: string, org: string, party: string, relation: string, ended = false) =>
      o.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation${ended ? ', valid_period' : ''}) VALUES ($1, $2, $3, $4, $5${ended ? ", tstzrange(now() - interval '2 days', now() - interval '1 day', '[)')" : ''})`,
        [newUlid(), org, caseId, party, relation],
      );
    await member(caseMine, host, owner, 'lessor');
    await member(caseMine, host, ended, 'lessor', true);
    await member(caseSibling, host, outsider, 'lessor');
    await member(caseOther, otherHost, outsider, 'lessor');
    await member(caseSublease, host, subOwner, 'owner');
    const fields = JSON.stringify({ landlordName: '林甲屋主', tenantName: '張乙', rent: 99999 });
    const contract = async (id: string, org: string, caseId: string, type: string, status: string) => {
      await o.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, $2, $3, $4::jsonb, '[]'::jsonb, $5)`, [id, org, type, fields, caseId]);
      if (status !== 'draft') await o.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [id, status]);
    };
    await contract(cMine, host, caseMine, 'master_lease', 'awaiting_landlord');
    await contract(cDraft, host, caseMine, 'master_lease', 'draft');
    await contract(cSibling, host, caseSibling, 'master_lease', 'awaiting_landlord');
    await contract(cOther, otherHost, caseOther, 'master_lease', 'awaiting_landlord');
    await contract(cSublease, host, caseSublease, 'sublease', 'awaiting_landlord');
    const taskId = newUlid();
    await o.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id, status) VALUES ($1, $2, 'mock', $3, 'contract', $4, 'in_progress')`, [taskId, host, `ref-${taskId}`, cMine]);
    await o.query(
      `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email, status, signed_at)
       VALUES ($1, $2, $3, 0, 'party_b', '陳秘密名', 'secret-signer@example.com', 'signed', now()), ($4, $2, $3, 1, 'party_a', '林甲屋主', 'b@example.com', 'pending', NULL)`,
      [newUlid(), host, taskId, newUlid()],
    );
  }, 120_000);

  afterAll(async () => {
    useTxDriver(undefined);
    await dbh?.close();
  });

  const missing = { kind: 'not_found' };

  it('屋主讀得到縮減檢視：只有稱謂與簽署進度，沒有主辦專屬的內容', async () => {
    const result = await loadContractDocForMember(rcOf(owner), cMine);
    expect(result.kind).toBe('member');
    if (result.kind !== 'member') return;
    expect(Object.keys(result.doc).sort()).toEqual(['caseId', 'caseTitle', 'contractDate', 'documentName', 'id', 'nextStep', 'parties', 'signedPdfHref', 'signing', 'statusLabel']);
    expect(result.doc.caseTitle).toBe('我的包租案件');
    expect(result.doc.signing).toHaveLength(2);
    const json = JSON.stringify(result);
    for (const secret of SECRET) expect(json, secret).not.toContain(secret);
  });

  it('草稿、不存在、非成員、關係已結束、轉租的屋主：都與不存在相同', async () => {
    expect(await loadContractDocForMember(rcOf(owner), newUlid())).toEqual(missing);
    expect(await loadContractDocForMember(rcOf(owner), cDraft)).toEqual(missing);
    expect(await loadContractDocForMember(rcOf(outsider), cMine)).toEqual(missing);
    expect(await loadContractDocForMember(rcOf(ended), cMine)).toEqual(missing);
    expect(await loadContractDocForMember(rcOf(subOwner), cSublease)).toEqual(missing);
  });

  it('成員路徑讀不到別案件的合約：同組織的別件案件、別的組織的案件', async () => {
    // owner 只是 caseMine 的成員
    expect(await loadContractDocForMember(rcOf(owner), cSibling)).toEqual(missing);
    expect(await loadContractDocForMember(rcOf(owner), cOther)).toEqual(missing);
    // outsider 是別件案件的成員，讀不到 caseMine 的合約，讀得到自己案件的合約
    expect(await loadContractDocForMember(rcOf(outsider), cMine)).toEqual(missing);
    expect((await loadContractDocForMember(rcOf(outsider), cSibling)).kind).toBe('member');
  });
});

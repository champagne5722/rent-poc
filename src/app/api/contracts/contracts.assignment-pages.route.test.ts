import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCaseMember, findOrCreateParty, listCaseMembers, replaceTenantMemberEmail } from '@/lib/case-store';
import { seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { bindTemplate, LEASE_TEMPLATE_V7 } from '@/lib/clause-library';
import { createContract, getContract, getContractCaseId, setDraftSigningMethod } from '@/lib/contracts';
import { withPayeeAccount } from '@/lib/contracts/payee-account';
import { contractPreviewPageMap } from '@/lib/contracts/preview-pdf';
import { DATA_DIR } from '@/lib/db';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '@/lib/lease-notice/premises-fixtures';
import { FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { maskAccountNumber } from '@/lib/lease-payment-terms/terms';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { pageMapFromTexts, type PdfPageMap } from '@/lib/pdf-layout';
import { pageText, readPdfItems } from '@/lib/pdf-text-kit';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { ensureTestCase } from '@/lib/practitioner-assignment/case-seat-test-kit';
import { signing } from '@/lib/signing-module';
import { defaultStatusAnnex } from '@/lib/status-annex';
import type { Contract, ContractFields, SignatureField } from '@/lib/types';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { GET as getOne, PUT as putContract } from './[id]/route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkSend, checkThenSend } from './send-check-test-kit';

// 指派執業人員時算的附件頁碼和送簽的合約相同，而且回應與合約欄位都沒有完整的收款帳號（#1567）。
// 只有舊的轉租租賃合約同時有現況確認附件與收款帳號（轉租契約 v4 起改附轉租公告的附件一），所以直接建這種合約，不走建約 API。
// 連線是 PGlite 的 app_rw，RLS 生效。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-assignment-pages-')) };
});
// 包一層記下算頁碼用的內容，其他行為不變
vi.mock('@/lib/contracts/preview-pdf', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/contracts/preview-pdf')>();
  return { ...original, contractPreviewPageMap: vi.fn(original.contractPreviewPageMap) };
});
// 包一層記下有沒有讀完整帳號，其他行為不變
vi.mock('@/lib/contracts/payee-account', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/contracts/payee-account')>();
  return { ...original, withPayeeAccount: vi.fn(original.withPayeeAccount) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  await kit.reset();
  // 管理人員和當事人簽署人是不同的人，席位不合併
  await seedPracticeOrg(kit, { orgId: kit.orgA, managerPartyId: newUlid() });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown, query = '') => new NextRequest(`http://localhost/api/x${query}`, { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const asHost = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);

/** 假帳號。「1」比遮罩的「*」窄，字數相同但字寬不同，換行的位置就可能不同。 */
const ACCOUNT = '1'.repeat(20);
const MASKED = maskAccountNumber(ACCOUNT);
/** 金融機構的長度湊到帳號剛好在一行的尾端：完整帳號與遮罩的行數不同。 */
const TRANSFER = { ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'transfer' as const, transferBank: `測試銀行${'信'.repeat(27)}`, transferAccountName: '林房東', transferAccount: ACCOUNT };
const extraOf = (lines: number) => Array(lines).fill('補充').join('\n');
const ANNEX_MISSING = 'status_annex_signature_missing';

/** 舊的轉租租賃合約：範本 v7，掛在轉租案件下，收款帳號走存草稿的 API 存進去。 */
async function createOldSubleaseLease(): Promise<string> {
  const annex = defaultStatusAnnex();
  const fields = {
    ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }),
    routing: { caseKind: 'sublease', brokerMediated: false },
    propertyName: '測試物件',
    propertyAddress: '台北市中正區測試路 1 號',
    propertyType: '整層住家',
    propertySize: 25,
    equipmentAnnex: [],
    // 舊合約的甲方是業者的簽署人。租賃契約沒有另存簽署人姓名，指派只帶入 Email，姓名要本來就相同
    landlordName: '路由測試帳號',
    landlordEmail: 'landlord@example.com',
    tenantName: '王租客',
    tenantEmail: 'tenant@example.com',
    rent: 21000,
    deposit: 42000,
    startDate: '2026-09-01',
    endDate: '2027-08-31',
    payDay: 5,
    extra: '',
    leaseTerms: FILLED_LEASE_NOTICE_TERMS,
    conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
    tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX,
    ...FILLED_LEASE_PREMISES_FIELDS,
    statusAnnex: { ...annex, rows: annex.rows.map((r) => ({ ...r, status: 'normal' })) },
  } as unknown as ContractFields;
  const propertyId = await createVerifiedProperty(kit);
  const id = await asHost(async (tx) => {
    const made = await createContract(tx, { property_id: propertyId, contract_type: 'lease', fields, signature_fields: [] });
    await ensureTestCase(tx, made);
    await setDraftSigningMethod(tx, made, 'online');
    return made;
  });
  await save(id, { fields: { paymentTerms: TRANSFER } });
  return id;
}

async function save(id: string, body: Record<string, unknown>): Promise<void> {
  const res = await putContract(req('PUT', body), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
}
const read = async (id: string): Promise<Contract> => (await json(await getOne(req('GET'), ctx(id)))).data;
const practitionersOf = async (id: string) => {
  const res = await getPractitioners(req('GET'), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
  return (await json(res)).data;
};
/** 指派第一位可選的管理人員，回傳 PUT 的回應。 */
async function assign(id: string): Promise<Response> {
  const seat = (await practitionersOf(id)).options.seats[0];
  const entity = seat.entities[0];
  const res = await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
  return res;
}

/** 用讀回的草稿（完整帳號）與只有遮罩的同一份草稿各算一次頁面地圖。 */
async function pageMaps(contract: Contract, extra: string): Promise<{ full: PdfPageMap; masked: PdfPageMap }> {
  const { paymentTerms, ...fields } = contract.fields as unknown as { paymentTerms: Record<string, unknown> };
  const { transferAccount, ...maskedTerms } = paymentTerms;
  const mapOf = async (terms: Record<string, unknown>) => (await contractPreviewPageMap({ ...contract, fields: { ...fields, extra, paymentTerms: terms } } as unknown as Contract, []))!;
  expect(transferAccount).toBe(ACCOUNT);
  expect(maskedTerms.transferAccountMasked).toBe(MASKED);
  return { full: await mapOf(paymentTerms), masked: await mapOf(maskedTerms) };
}

/** 備註加到最後一頁剛好滿：完整帳號多出一頁，遮罩還沒多。條數由測試自己找，範本改版後頁數會變。條數愈多頁數只增不減，所以用二分法。 */
async function fillToPageEdge(id: string): Promise<{ full: PdfPageMap; masked: PdfPageMap }> {
  const contract = await read(id);
  const start = (await pageMaps(contract, '')).full.pageCount;
  let [lo, hi] = [0, 64];
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await pageMaps(contract, extraOf(mid))).full.pageCount > start) hi = mid;
    else lo = mid + 1;
  }
  const maps = await pageMaps(contract, extraOf(lo));
  expect(maps.full.statusAnnexPage, '找不到完整帳號與遮罩的附件頁碼不同的內容：範本改版後要重新湊 TRANSFER.transferBank 的長度').not.toBe(maps.masked.statusAnnexPage);
  await save(id, { fields: { extra: extraOf(lo) } });
  return maps;
}

/** 簽名頁每位一個框，管理人員另有一個框在 `annexPage`。 */
async function placeBoxes(id: string, signaturePage: number, annexPage: number): Promise<void> {
  const box = (fieldId: string, signer: SignatureField['signer'], page: number, x: number): SignatureField => ({ id: fieldId, signer, slot: `lease.master_lease.${signer}`, page, x, y: 0.8, w: 0.2, h: 0.1 });
  await save(id, {
    signature_fields: [box('b', 'party_b', signaturePage, 0.1), box('p', 'practitioner', signaturePage, 0.4), box('a', 'party_a', signaturePage, 0.7), box('annex', 'practitioner', annexPage, 0.4)],
  });
}
const codesOf = (reasons: { code: string }[]) => reasons.map((r) => r.code);

describe('指派執業人員時算的附件頁碼', () => {
  it('和同一份合約送簽時相同：框在送簽的附件頁時不列缺少，框在遮罩算出的那一頁時列出缺少', { timeout: 60_000 }, async () => {
    const id = await createOldSubleaseLease();
    await assign(id);
    const { full, masked } = await fillToPageEdge(id);

    // 框在遮罩算出的附件頁：送簽的合約那一頁不是附件頁，兩邊都要列出缺少
    await placeBoxes(id, full.signaturePage, masked.statusAnnexPage!);
    await deliverDraft(id);
    const refused = await checkThenSend(id);
    expect(codesOf(refused.check.reasons)).toEqual([ANNEX_MISSING]);
    expect(codesOf((await practitionersOf(id)).evaluation.reasons)).toEqual([ANNEX_MISSING]);

    // 框在送簽的附件頁：兩邊都不列，送得出去，而且送出的 PDF 上附件就在那一頁
    await placeBoxes(id, full.signaturePage, full.statusAnnexPage!);
    await deliverDraft(id);
    expect((await practitionersOf(id)).evaluation).toMatchObject({ ok: true, reasons: [] });
    const send = vi.spyOn(signing, 'send');
    const sent = await checkThenSend(id);
    expect(sent.res.status, await sent.res.clone().text()).toBe(200);
    const texts = (await readPdfItems(new Uint8Array(send.mock.calls[0][1].pdf))).map(pageText);
    expect(pageMapFromTexts(texts).statusAnnexPage).toBe(full.statusAnnexPage);
    send.mockRestore();
  });

  it('算頁碼用的內容和送簽前檢查相同：案件更正過的承租人 Email 與完整帳號都帶入，草稿存的不變', async () => {
    const id = await createOldSubleaseLease();
    await assign(id);
    await asHost(async (tx) => {
      const caseId = (await getContractCaseId(tx, id))!;
      await addCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, 'tenant@example.com', '王租客'), relation: 'lessee' });
      const member = (await listCaseMembers(tx, caseId)).find((m) => m.relation === 'lessee')!;
      expect(await replaceTenantMemberEmail(tx, caseId, member.id, { email: 'fixed@example.com' })).toMatchObject({ ok: true });
    });
    const pageMap = vi.mocked(contractPreviewPageMap);
    const measuredBy = async (call: () => Promise<unknown>) => {
      pageMap.mockClear();
      await call();
      expect(pageMap).toHaveBeenCalledTimes(1);
      return pageMap.mock.calls[0][0].fields;
    };
    const assigned = await measuredBy(() => practitionersOf(id));
    expect(assigned).toEqual(await measuredBy(() => checkSend(id)));
    expect(assigned).toMatchObject({ tenantEmail: 'fixed@example.com', paymentTerms: { transferAccount: ACCOUNT } });
    expect((await asHost((tx) => getContract(tx, id)))!.fields).toMatchObject({ tenantEmail: 'tenant@example.com' });
  });

  it('指派的回應（PUT 與 GET）與合約欄位都沒有完整帳號', async () => {
    const id = await createOldSubleaseLease();
    const written = await (await assign(id)).text();
    const listed = JSON.stringify(await practitionersOf(id));
    const { fields, account } = await asHost(async (tx) => ({
      fields: (await tx.query<{ f: string }>('SELECT fields::text AS f FROM org.contracts WHERE id = $1', [id])).rows[0].f,
      account: (await tx.query<{ a: string }>('SELECT account_number AS a FROM org.contract_payee_accounts WHERE contract_id = $1', [id])).rows.map((r) => r.a),
    }));
    for (const text of [written, listed, fields]) expect(text).not.toContain(ACCOUNT);
    // 指派真的寫過合約欄位（出租人的 Email 換成所選簽署人的），遮罩留著，帳號表不變
    expect(JSON.parse(fields)).toMatchObject({ landlordEmail: 'route-test@example.com', paymentTerms: { transferAccountMasked: MASKED } });
    expect(account).toEqual([ACCOUNT]);
  });

  it('只要簽署欄印的人（?only=printed）時不讀完整帳號，也不算頁碼；印的人和完整回應相同', async () => {
    const id = await createOldSubleaseLease();
    await assign(id);
    const account = vi.mocked(withPayeeAccount);
    const pageMap = vi.mocked(contractPreviewPageMap);
    account.mockClear();
    const { printed } = await practitionersOf(id);
    expect(Object.keys(printed)).toHaveLength(1);
    expect(account).toHaveBeenCalledTimes(1);

    account.mockClear();
    pageMap.mockClear();
    const res = await getPractitioners(req('GET', undefined, '?only=printed'), ctx(id));
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await json(res)).data).toEqual({ printed });
    expect(account).not.toHaveBeenCalled();
    expect(pageMap).not.toHaveBeenCalled();
  });
});

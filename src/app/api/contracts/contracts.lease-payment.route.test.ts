import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { saveDraft, setDraftSigningMethod } from '@/lib/contracts';
import { withPayeeAccount } from '@/lib/contracts/payee-account';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '@/lib/lease-notice/premises-fixtures';
import { FAKE_ACCOUNT, FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { PAYMENT_TERM_LABELS as P } from '@/lib/lease-payment-terms/terms';
import { signing } from '@/lib/signing-module';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, seedSeat, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import type { Contract, SignatureField } from '@/lib/types';
import { loadContractWizard } from '@/lib/contract-wizard-load';
import { contractPreviewPageCount, contractPreviewPageMap, renderContractPreviewPdf } from '@/lib/contracts/preview-pdf';
import { POST as copyRoute } from './[id]/copy/route';
import { GET as pdfRoute } from './[id]/pdf/route';
import { DELETE as deleteRoute, GET as getOne, PUT } from './[id]/route';
import { POST as voidRoute } from './[id]/void/route';
import { POST as createRoute } from './route';
import { readyToSend } from './signature-page-test-kit';
import { checkSend, checkThenSend } from './send-check-test-kit';

// 住宅租賃契約 v7 的租金支付、費用與稅費（#1336）：新簽約頁要用的介面。讀、存草稿、送簽前檢查、送簽、PDF 與收款帳號的保護。
// 新草稿目前綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP）；測試用環境變數 NEW_DRAFT_TEMPLATE_VERSIONS 指定 v7（contracts/unopened-template.ts）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-lease-payment-')),
  };
});

// 存簽名框時量頁數用的內容（#1521）：包一層記下呼叫的內容，測試看量的那一份印什麼
vi.mock('@/lib/contracts/preview-pdf', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/contracts/preview-pdf')>();
  return { ...original, contractPreviewPageCount: vi.fn(original.contractPreviewPageCount), contractPreviewPageMap: vi.fn(original.contractPreviewPageMap) };
});

// 帳號寫入之後的兩個寫入（#1567）：包一層，測試讓它們回報沒有寫到
vi.mock('@/lib/contracts', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/contracts')>();
  return { ...original, saveDraft: vi.fn(original.saveDraft), setDraftSigningMethod: vi.fn(original.setDraftSigningMethod) };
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
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const READY = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
  deposit: 42000,
  // v7 的草稿不預填每月繳款日（#1336）
  payDay: 5,
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  // 附件一與附件三填好（#1338）：這個檔只看租金支付、費用與稅費，附件的檢查在 contracts.lease-annexes.route.test.ts
  conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
  tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX,
  // 租賃標的與當事人聯絡資料也填好（#1337）：這個檔只看租金支付、費用與稅費，它們的檢查在 contracts.lease-premises.route.test.ts
  ...FILLED_LEASE_PREMISES_FIELDS,
};
const BOXES: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const TRANSFER = { ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'transfer' as const, transferBank: '測試銀行信義分行', transferAccountName: '林房東', transferAccount: FAKE_ACCOUNT };
/** 拿掉一個鍵的副本。 */
const omit = <T extends object>(value: T, key: string): Record<string, unknown> => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
const MASKED = '****-****-6789';

async function create(templateVersion: 6 | 7 = 7): Promise<string> {
  // 還沒開放的 v7 用環境變數指定（contracts/unopened-template.ts，#1492）；v6 是新草稿目前綁的版本
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', templateVersion === 7 ? 'lease:7' : '');
  const res = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: await createVerifiedProperty(kit), case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id as string;
}
const put = (id: string, fields: Record<string, unknown>) =>
  PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields, signature_fields: BOXES, signing_method: 'online' }) }), ctx(id));
const read = async (id: string) => (await json(await getOne(new NextRequest('http://localhost/api/contracts/x'), ctx(id)))).data;
const pdfText = async (id: string) => {
  const res = await pdfRoute(new NextRequest('http://localhost/api/contracts/x/pdf'), ctx(id));
  expect(res.status).toBe(200);
  return squash((await readPdfItems(new Uint8Array(await res.arrayBuffer()))).map(pageText).join('\n'));
};
type Q = { query: <R>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };
/** 主辦組織的交易內查資料（測試觀察用）。 */
const asHost = <T,>(fn: (tx: Q) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => fn(tx as unknown as Q));

describe('送簽前還差', () => {
  it('v7 沒選的租金支付與五項費用逐項列出，field 就是標籤；送簽被擋下的文字列同一批', async () => {
    const id = await create();
    expect((await put(id, READY)).status).toBe(200);
    await readyToSend(id);
    const { res, check } = await checkThenSend(id);
    const fields = [P.rentPayment, P.managementFee, P.waterFee, P.electricityFee, P.gasFee, P.internetFee];
    expect(check.reasons.filter((r) => r.code === 'fields_missing')).toEqual(fields.map((f) => ({ code: 'fields_missing', field: f, message: `${f}還沒填` })));
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(`請先完成欄位：${fields.join('、')}`);
  });

  it('每月繳款日清空時列出；轉帳沒填帳號、同意公證沒填公證費時列出下一層', async () => {
    const id = await create();
    const noAccount = omit(TRANSFER, 'transferAccount');
    await put(id, {
      ...READY,
      payDay: null,
      leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, notarization: 'agreed', enforcement: 'not_agreed' },
      paymentTerms: { ...noAccount, managementFee: 'party_b' },
    });
    await readyToSend(id);
    expect((await checkSend(id)).reasons.map((r) => r.field)).toEqual([P.payDay, P.transferAccount, P.managementFeeMonthly, P.notarizationFee, P.notarizationFeePayer]);
  });

  it('v6 的草稿不檢查這些項目', async () => {
    const id = await create(6);
    await put(id, { ...READY, leaseTerms: undefined });
    await readyToSend(id);
    expect((await checkSend(id)).reasons.map((r) => r.field)).not.toContain(P.rentPayment);
  });
});

describe('存草稿與讀草稿', () => {
  it('選好的值存得進去並讀回；全部選好後送簽成功；PDF 印選的內容', async () => {
    const id = await create();
    const terms = { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b' as const, managementFeeMonthly: 1500, otherFeesNote: '清潔費每月 300 元' };
    expect((await put(id, { ...READY, paymentTerms: terms })).status).toBe(200);
    expect((await read(id)).fields.paymentTerms).toEqual(terms);
    const text = await pdfText(id);
    expect(text).toContain(squash('每期應繳納1個月租金，並於■每月5日'));
    expect(text).toContain(squash('■由承租人負擔。租賃住宅每月1,500元整。'));
    expect(text).toContain(squash('（六）其他費用及其支付方式：清潔費每月 300 元。'));
    await readyToSend(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons).toEqual([]);
    expect(res.status).toBe(200);
  });

  it.each([
    [{ rentPayment: 'cheque' }, `${P.rentPayment}的選項有誤`],
    [{ electricityFee: 'other' }, `${P.electricityFee}的選項有誤`],
    [{ managementFeeMonthly: -5 }, `${P.managementFeeMonthly}必須是 0 以上的整數`],
    [{ transferAccount: 'ABC' }, `${P.transferAccount}只能有數字與「-」，數字 4 到 20 碼，含「-」最多 30 個字元`],
    [{ hacked: true }, '租金支付、費用與稅費有不認得的欄位'],
    ['transfer', '租金支付、費用與稅費的格式有誤'],
  ])('形狀不對時回 400 與說明，草稿不變：%j', async (bad, error) => {
    const id = await create();
    await put(id, READY);
    const res = await put(id, { paymentTerms: bad });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(error);
    expect((await read(id)).fields.paymentTerms).toBeUndefined();
  });
});

describe('送簽的 PDF 印完整帳號', () => {
  it('送給簽署模組的實際檔案印完整帳號，不是遮罩；合約欄位仍只有遮罩', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    await readyToSend(id);
    const send = vi.spyOn(signing, 'send');
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const sentPdf = send.mock.calls[0][1].pdf;
    const text = squash((await readPdfItems(new Uint8Array(sentPdf))).map(pageText).join('\n'));
    expect(text).toContain(squash(`帳號：${FAKE_ACCOUNT}`));
    expect(text).not.toContain(MASKED);
    expect((await read(id)).fields.paymentTerms.transferAccountMasked).toBe(MASKED);
    send.mockRestore();
  });
});

describe('收款帳號的保護', () => {
  it('主辦組織讀得到完整帳號；合約欄位、稽核事件與合約歷程都沒有帳號的明文', async () => {
    const id = await create();
    expect((await put(id, { ...READY, paymentTerms: TRANSFER })).status).toBe(200);
    const terms = (await read(id)).fields.paymentTerms;
    expect(terms).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED });
    expect(await pdfText(id)).toContain(squash(`■轉帳繳付：金融機構：測試銀行信義分行，戶名：林房東，帳號：${FAKE_ACCOUNT}。`));
    await readyToSend(id);
    expect((await checkThenSend(id)).res.status).toBe(200);
    const digits = FAKE_ACCOUNT.replace(/-/g, '');
    const stored = await asHost(async (tx) => ({
      fields: (await tx.query<{ f: string }>('SELECT fields::text AS f FROM org.contracts WHERE id = $1', [id])).rows[0].f,
      audit: (await tx.query<{ p: string }>('SELECT payload::text AS p FROM audit.events')).rows.map((r) => r.p).join('\n'),
      events: (await tx.query<{ n: string | null }>('SELECT note AS n FROM org.contract_events WHERE contract_id = $1', [id])).rows.map((r) => r.n ?? '').join('\n'),
    }));
    for (const text of [stored.fields, stored.audit, stored.events]) {
      expect(text).not.toContain(FAKE_ACCOUNT);
      expect(text.replace(/-/g, '')).not.toContain(digits);
    }
    expect(stored.fields).toContain(MASKED);
  });

  it('同組織的唯讀角色也是主辦組織，讀得到完整帳號；別的組織讀不到這份合約', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 't' });
    expect((await read(id)).fields.paymentTerms.transferAccount).toBe(FAKE_ACCOUNT);
    actAs(kit.orgB);
    expect((await getOne(new NextRequest('http://localhost/api/contracts/x'), ctx(id))).status).toBe(404);
  });

  it('案件的經紀業者讀得到合約但只拿到遮罩，承租人拿到完整帳號（資料庫的讀取政策決定）', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    const broker = newUlid();
    const lessee = newUlid();
    const caseId = await asHost(async (tx) => {
      const caseId = (await tx.query<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [id])).rows[0].case_id;
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [lessee, `lessee-1336@example.com`, 'lessee']);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), kit.orgA, caseId, lessee]);
      return caseId;
    });
    // 經紀人是簽章席位：要帶席位欄，當事人要是執業主體所屬組織的成員才算數（migration 0610）
    await seedSeat(kit, { orgId: kit.orgA, caseId, relation: 'broker', partyId: broker });
    const asParty = (partyId: string) =>
      withTx({ kind: 'party', partyId }, async (tx) => {
        const visible = (await tx.query<Contract>('SELECT id, contract_type, fields FROM org.contracts WHERE id = $1', [id])).rows[0];
        return (await withPayeeAccount(tx as never, visible)).fields as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      });
    const brokerView = await asParty(broker);
    expect(brokerView.paymentTerms.transferAccountMasked).toBe(MASKED);
    expect(brokerView.paymentTerms.transferAccount).toBeUndefined();
    expect((await asParty(lessee)).paymentTerms.transferAccount).toBe(FAKE_ACCOUNT);
  });

  it('帳號沒改時帶回遮罩也不動；帳號改了換版本號、清空交付日；送 null 刪掉帳號', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    const first = (await read(id)).fields.paymentTerms;
    await readyToSend(id);
    // 讀回的整包原樣送回（含遮罩與版本號），內容沒變，交付日留著
    await put(id, { paymentTerms: first });
    expect((await read(id)).fields.paymentTerms.transferAccountRevision).toBe(first.transferAccountRevision);
    expect((await read(id)).review_delivered_on).not.toBeNull();
    // 沒帶帳號的鍵：帳號不變，請求帶的遮罩丟掉
    const withoutAccount = omit(first, 'transferAccount');
    await put(id, { paymentTerms: { ...withoutAccount, transferAccountMasked: '****0000' } });
    expect((await read(id)).fields.paymentTerms).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED });
    // 改帳號：版本號換新，交付日被清空（審閱期重算）
    await put(id, { paymentTerms: { ...first, transferAccount: '9999-0000-1234' } });
    const changed = await read(id);
    expect(changed.fields.paymentTerms).toMatchObject({ transferAccount: '9999-0000-1234', transferAccountMasked: '****-****-1234' });
    expect(changed.fields.paymentTerms.transferAccountRevision).not.toBe(first.transferAccountRevision);
    expect(changed.review_delivered_on).toBeNull();
    // 刪掉帳號：送簽前又列出帳號
    await put(id, { paymentTerms: { ...first, transferAccount: null } });
    expect((await read(id)).fields.paymentTerms.transferAccountMasked).toBeUndefined();
    expect(await asHost(async (tx) => (await tx.query('SELECT 1 FROM org.contract_payee_accounts')).rows)).toEqual([]);
    expect((await checkSend(id)).reasons.map((r) => r.field)).toContain(P.transferAccount);
  });

  it('送簽之後帳號不得再改；撤回後複製的新草稿帶著同一個帳號', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    await readyToSend(id);
    expect((await checkThenSend(id)).res.status).toBe(200);
    await expect(asHost((tx) => tx.query(`UPDATE org.contract_payee_accounts SET account_number = '1111-2222'`))).rejects.toThrow(/已送簽的合約不得改收款帳號/);
    expect((await voidRoute(new NextRequest('http://localhost/api/contracts/x/void', { method: 'POST', body: JSON.stringify({ reason: '改租金' }) }), ctx(id))).status).toBe(200);
    const copied = await copyRoute(new NextRequest('http://localhost/api/contracts/x/copy', { method: 'POST' }), ctx(id));
    expect(copied.status).toBe(201);
    const newId = (await json(copied)).data.id as string;
    expect((await read(newId)).fields.paymentTerms).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED });
  });
});

describe('存簽名框時量頁數的內容（#1521）', () => {
  const MOVED: SignatureField[] = BOXES.map((box) => ({ ...box, y: box.y - 0.05 }));
  const putBoxes = (id: string, fields: Record<string, unknown>, boxes: SignatureField[]) =>
    PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields, signature_fields: boxes }) }), ctx(id));
  const measure = vi.mocked(contractPreviewPageCount);
  const lastMeasured = () => (measure.mock.calls.at(-1)![0].fields as unknown as { paymentTerms?: Record<string, unknown> }).paymentTerms;
  const accountRows = () => asHost(async (tx) => (await tx.query<{ a: string }>('SELECT account_number AS a FROM org.contract_payee_accounts')).rows.map((r) => r.a));
  beforeEach(() => {
    measure.mockClear();
  });

  it('同一個請求改帳號又改簽名框：量一次就成功，量的內容印這次的完整帳號，請求自己帶的遮罩與版本號不影響', async () => {
    const id = await create();
    const res = await put(id, { ...READY, paymentTerms: { ...TRANSFER, transferAccountMasked: '****0000', transferAccountRevision: 'forged' } });
    expect(res.status).toBe(200);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(lastMeasured()).toMatchObject({ transferAccount: FAKE_ACCOUNT });
    expect(lastMeasured()?.transferAccountRevision).toBeUndefined();
    const stored = (await read(id)).fields.paymentTerms;
    expect(stored).toMatchObject({ transferAccountMasked: MASKED, transferAccount: FAKE_ACCOUNT });
    expect(stored.transferAccountRevision).not.toBe('forged');
  });

  it('請求沒帶帳號的鍵、草稿存過帳號：量的內容印草稿存的完整帳號', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    measure.mockClear();
    const withoutAccount = omit(TRANSFER, 'transferAccount');
    expect((await putBoxes(id, { paymentTerms: { ...withoutAccount, transferAccountMasked: '****0000' } }, MOVED)).status).toBe(200);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(lastMeasured()).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED });
  });

  it('請求沒帶 paymentTerms、草稿存過帳號：量的內容印草稿存的完整帳號', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    measure.mockClear();
    expect((await putBoxes(id, {}, MOVED)).status).toBe(200);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(lastMeasured()).toMatchObject({ transferAccount: FAKE_ACCOUNT });
    expect((await read(id)).fields.paymentTerms).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED });
  });

  it('送簽前檢查量存著的簽名框頁數時，也印完整帳號（和送簽的 PDF 相同）', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    // 送簽前檢查的頁數與附件頁位置取自同一份 PDF（#1536 的 contractPreviewPageMap）
    const pageMap = vi.mocked(contractPreviewPageMap);
    pageMap.mockClear();
    await checkSend(id);
    expect(pageMap).toHaveBeenCalled();
    expect((pageMap.mock.calls.at(-1)![0].fields as unknown as { paymentTerms?: Record<string, unknown> }).paymentTerms).toMatchObject({ transferAccount: FAKE_ACCOUNT });
  });

  it('簽名框檢查不通過回 400 時，帳號表與合約欄位都沒有被改動', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    const before = await read(id);
    const offPage = BOXES.map((box) => ({ ...box, page: 99 }));
    const res = await putBoxes(id, { paymentTerms: { ...TRANSFER, transferAccount: '9999-0000-1234' } }, offPage);
    expect(res.status).toBe(400);
    expect(await accountRows()).toEqual([FAKE_ACCOUNT]);
    expect((await read(id)).fields.paymentTerms).toEqual(before.fields.paymentTerms);
  });
});

// 帳號先寫、合約欄位後寫。後面的寫入沒寫到時整筆還原，不留下只改一半的資料（#1567）
describe('帳號寫入之後，合約寫不進去', () => {
  const OTHER = '9999-0000-1234';
  /** 主辦組織直接從資料庫讀兩邊存的內容。 */
  const storedOf = (id: string) =>
    asHost(async (tx) => ({
      contract: (await tx.query('SELECT fields, signature_fields, signing_method, updated_at FROM org.contracts WHERE id = $1', [id])).rows[0],
      accounts: (await tx.query<{ a: string }>('SELECT account_number AS a FROM org.contract_payee_accounts WHERE contract_id = $1', [id])).rows.map((r) => r.a),
    }));

  it.each([
    ['合約欄位沒寫到，改帳號', () => vi.mocked(saveDraft).mockResolvedValueOnce(false), { transferAccount: OTHER }],
    ['合約欄位沒寫到，刪帳號', () => vi.mocked(saveDraft).mockResolvedValueOnce(false), { transferAccount: null }],
    ['簽署方式沒寫到，改帳號', () => vi.mocked(setDraftSigningMethod).mockResolvedValueOnce(false), { transferAccount: OTHER }],
  ])('%s：回 404，帳號與合約都和存檔前相同', async (_name, failNext, change) => {
    const id = await create();
    expect((await put(id, { ...READY, paymentTerms: TRANSFER })).status).toBe(200);
    const before = await storedOf(id);
    expect(before.accounts).toEqual([FAKE_ACCOUNT]);
    failNext();
    const res = await PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields: { paymentTerms: { ...TRANSFER, ...change } }, signing_method: 'paper' }) }), ctx(id));
    expect(await storedOf(id)).toEqual(before);
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: '合約不存在' });
  });
});

// #1536 與 #1336：量頁數的途中，另一個請求改了收款帳號
describe('存簽名框的途中，收款帳號被改', () => {
  const measure = vi.mocked(contractPreviewPageCount);
  const send = (id: string, body: unknown) => PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify(body) }), ctx(id));
  const boxOn = (page: number): SignatureField => ({ id: 'n1', signer: 'party_a', page, x: 0.1, y: 0.2, w: 0.2, h: 0.1 });
  /** 存簽名框；第一次量頁數的途中，另一個請求先存完 `other`。回存簽名框的結果與量了幾次。 */
  async function saveBoxesWhile(id: string, boxes: SignatureField[], other: unknown) {
    const actual = await vi.importActual<typeof import('@/lib/contracts/preview-pdf')>('@/lib/contracts/preview-pdf');
    let otherStatus: number | null = null;
    measure.mockClear();
    measure.mockImplementation(async (...args) => {
      if (otherStatus === null) otherStatus = (await send(id, other)).status;
      return actual.contractPreviewPageCount(...args);
    });
    try {
      const res = await send(id, { signature_fields: boxes });
      return { status: res.status, body: await json(res), otherStatus, measured: measure.mock.calls.length };
    } finally {
      measure.mockImplementation(actual.contractPreviewPageCount);
    }
  }

  it('同時存收款帳號與簽名框（兩個請求）：兩個都成功，兩邊的內容都在', async () => {
    const id = await create();
    await put(id, READY);
    const saved = await saveBoxesWhile(id, [boxOn(0)], { fields: { paymentTerms: TRANSFER } });
    expect(saved).toMatchObject({ status: 200, otherStatus: 200, measured: 2 });
    const after = await read(id);
    expect(after.signature_fields).toEqual([boxOn(0)]);
    expect(after.fields.paymentTerms).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED });
  });

  it('只改帳號而且遮罩相同（末四碼一樣）：比對仍看得出來，照新的帳號重量', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    const other = '9991-2345-6789';
    const saved = await saveBoxesWhile(id, [boxOn(0)], { fields: { paymentTerms: { ...TRANSFER, transferAccount: other } } });
    expect(saved).toMatchObject({ status: 200, otherStatus: 200, measured: 2 });
    const measuredAccounts = measure.mock.calls.map(([contract]) => (contract.fields as unknown as { paymentTerms: Record<string, unknown> }).paymentTerms.transferAccount);
    expect(measuredAccounts).toEqual([FAKE_ACCOUNT, other]);
    expect((await read(id)).fields.paymentTerms).toMatchObject({ transferAccount: other, transferAccountMasked: MASKED });
  });

  it('別人把帳號改短、合約少一頁：不拿舊頁數放行，簽名框不寫入，回應不含帳號', async () => {
    const id = await create();
    const short = '00012345';
    const long = `${'1'.repeat(10)}${'-1'.repeat(10)}`;
    // 備註與金融機構的長度要湊到帳號那一行剛好會多一行、最後一頁剛好會多一頁。備註條數由測試自己找（範本改版後頁數會變），
    // 找的時候直接呼叫量頁數的函式，不經路由；找到後再用 PDF 路由確認
    const terms = { ...TRANSFER, transferBank: '測'.repeat(33) };
    const extraOf = (n: number) => Array.from({ length: n }, (_, i) => `第${i + 1}條備註`).join('\n');
    await send(id, { fields: READY });
    const base = await read(id);
    const actual = await vi.importActual<typeof import('@/lib/contracts/preview-pdf')>('@/lib/contracts/preview-pdf');
    const countWith = async (n: number, transferAccount: string) =>
      actual.contractPreviewPageCount({ ...base, fields: { ...base.fields, ...READY, extra: extraOf(n), paymentTerms: { ...terms, transferAccount } } }, []);
    // 條數愈多頁數只增不減。長帳號最先多出一頁的條數，短帳號通常還沒多，所以用二分法找到它，再往後找幾條確認
    const MAX_EXTRA = 80;
    const longFirst = (await countWith(0, long)) ?? 0;
    let [lo, hi] = [0, MAX_EXTRA];
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (((await countWith(mid, long)) ?? 0) > longFirst) hi = mid;
      else lo = mid + 1;
    }
    let extraCount = -1;
    for (let n = lo; n <= Math.min(lo + 5, MAX_EXTRA) && extraCount < 0; n++) {
      const [shortCount, longCount] = [await countWith(n, short), await countWith(n, long)];
      if (shortCount !== null && longCount === shortCount + 1) extraCount = n;
    }
    expect(extraCount, '找不到備註條數讓長帳號比短帳號剛好多一頁（0 到 80 條）；範本版面變了時，調整金融機構名稱的長度').toBeGreaterThanOrEqual(0);
    const extra = extraOf(extraCount);
    const pagesWith = async (transferAccount: string) => {
      expect((await send(id, { fields: { ...READY, extra, paymentTerms: { ...terms, transferAccount } } })).status).toBe(200);
      return (await readPdfItems(new Uint8Array(await (await pdfRoute(new NextRequest('http://localhost/api/contracts/x/pdf'), ctx(id))).arrayBuffer()))).length;
    };
    const shortPages = await pagesWith(short);
    const longPages = await pagesWith(long);
    expect(longPages, '長帳號要比短帳號多一頁，這個案例才有意義').toBe(shortPages + 1);

    const saved = await saveBoxesWhile(id, [boxOn(longPages - 1)], { fields: { paymentTerms: { ...terms, transferAccount: short } } });
    expect(saved).toMatchObject({ status: 400, otherStatus: 200, measured: 2, body: { code: 'signature_field_off_page' } });
    expect(saved.body.error).toContain(`合約只有 ${shortPages} 頁`);
    expect(JSON.stringify(saved.body)).not.toMatch(/00012345|1-1-1/);
    const after = await read(id);
    expect(after.signature_fields).toEqual([]);
    expect(after.fields.paymentTerms).toMatchObject({ transferAccount: short });
  });
});

describe('草稿編輯頁的載入', () => {
  it('主辦組織載入草稿時帶入完整帳號，和 GET /api/contracts/{id} 相同', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    const loaded = await loadContractWizard(id);
    expect(loaded.kind).toBe('ok');
    expect(loaded.kind === 'ok' && (loaded.contract.fields as unknown as Record<string, any>).paymentTerms).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED }); // eslint-disable-line @typescript-eslint/no-explicit-any
  });
});

describe('預覽 PDF 的帳號（GET /api/contracts/{id}/pdf）', () => {
  it('讀得到帳號的身分（主辦組織、案件的承租人）印完整帳號，讀不到的身分（案件的經紀業者）印遮罩', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    // 路由只開給組織身分，主辦組織的每個角色都讀得到完整帳號
    expect(await pdfText(id)).toContain(squash(`帳號：${FAKE_ACCOUNT}`));
    // 案件成員沒有走這條路由，但預覽的做法相同：withPayeeAccount 依資料庫的讀取政策放回帳號，再由 renderContractPreviewPdf 產出
    const broker = newUlid();
    const lessee = newUlid();
    const caseId = await asHost(async (tx) => {
      const caseId = (await tx.query<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [id])).rows[0].case_id;
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [lessee, `lessee-pdf-1336@example.com`, 'lessee']);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), kit.orgA, caseId, lessee]);
      return caseId;
    });
    // 經紀人是簽章席位：要帶席位欄，當事人要是執業主體所屬組織的成員才算數（migration 0610）
    await seedSeat(kit, { orgId: kit.orgA, caseId, relation: 'broker', partyId: broker });
    const previewAs = (partyId: string) =>
      withTx({ kind: 'party', partyId }, async (tx) => {
        const visible = (await tx.query<Contract>('SELECT * FROM org.contracts WHERE id = $1', [id])).rows[0];
        const pdf = await renderContractPreviewPdf(await withPayeeAccount(tx as never, visible), {}, []);
        return squash((await readPdfItems(pdf!)).map(pageText).join('\n'));
      });
    const brokerText = await previewAs(broker);
    expect(brokerText).toContain(squash(`帳號：${MASKED}`));
    expect(brokerText).not.toContain(FAKE_ACCOUNT);
    expect(await previewAs(lessee)).toContain(squash(`帳號：${FAKE_ACCOUNT}`));
  });
});

describe('收款帳號表的守門（0500）', () => {
  const insertAccount = (contractId: string, account: string) =>
    asHost((tx) => tx.query(`INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, contractId, account]));
  const rowCount = (contractId: string) => asHost(async (tx) => (await tx.query('SELECT 1 FROM org.contract_payee_accounts WHERE contract_id = $1', [contractId])).rows.length);
  const sendIt = async (id: string) => {
    await readyToSend(id);
    expect((await checkThenSend(id)).res.status).toBe(200);
  };

  it('送簽後不能新增、刪除帳號；不能把已送簽的列改掛到草稿，也不能把草稿的列改掛到已送簽的合約', async () => {
    const sentWith = await create();
    await put(sentWith, { ...READY, paymentTerms: TRANSFER });
    await sendIt(sentWith);
    const sentWithout = await create();
    await put(sentWithout, { ...READY, paymentTerms: { ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'cash' } });
    await sendIt(sentWithout);
    const draft = await create();
    await put(draft, { ...READY, paymentTerms: TRANSFER });
    const blocked = /已送簽的合約不得改收款帳號/;
    await expect(insertAccount(sentWithout, '1111-2222')).rejects.toThrow(blocked);
    await expect(asHost((tx) => tx.query('DELETE FROM org.contract_payee_accounts WHERE contract_id = $1', [sentWith]))).rejects.toThrow(blocked);
    await expect(asHost((tx) => tx.query('UPDATE org.contract_payee_accounts SET contract_id = $2 WHERE contract_id = $1', [sentWith, draft]))).rejects.toThrow(blocked);
    await expect(asHost((tx) => tx.query('UPDATE org.contract_payee_accounts SET contract_id = $2 WHERE contract_id = $1', [draft, sentWithout]))).rejects.toThrow(blocked);
    expect(await rowCount(sentWith)).toBe(1);
    expect(await rowCount(draft)).toBe(1);
  });

  it('刪除草稿時帳號一起刪', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    expect(await rowCount(id)).toBe(1);
    expect((await deleteRoute(new NextRequest('http://localhost/api/contracts/x', { method: 'DELETE' }), ctx(id))).status).toBe(200);
    expect(await rowCount(id)).toBe(0);
  });

  it('帳號含「-」總長度最多 30 個字元（資料庫的檢查）', async () => {
    const id = await create();
    await put(id, READY);
    await expect(insertAccount(id, `${'1'.repeat(10)}${'-1'.repeat(10)}-`)).rejects.toThrow();
    await insertAccount(id, `${'1'.repeat(10)}${'-1'.repeat(10)}`);
    expect(await rowCount(id)).toBe(1);
  });
});

describe('帳號表和欄位不一致時（有遮罩、沒有帳號列）', () => {
  const dropAccountRow = (id: string) => asHost((tx) => tx.query('DELETE FROM org.contract_payee_accounts WHERE contract_id = $1', [id]));

  it('v7 選轉帳：送簽前檢查確認完整帳號真的存在，沒有時和沒填帳號一樣擋下', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    await readyToSend(id);
    expect((await checkSend(id)).reasons.map((r) => r.field)).not.toContain(P.transferAccount);
    await dropAccountRow(id);
    expect((await checkSend(id)).reasons.map((r) => r.field)).toContain(P.transferAccount);
    expect((await checkThenSend(id)).res.status).not.toBe(200);
  });

  it('v6 的草稿帶轉帳與遮罩、沒有帳號列時，不列出帳號缺漏（帳號缺列只對 v7 檢查）', async () => {
    const id = await create(6);
    await put(id, { ...READY, leaseTerms: undefined, paymentTerms: TRANSFER });
    await dropAccountRow(id);
    await readyToSend(id);
    expect((await read(id)).fields.paymentTerms.transferAccountMasked).toBe(MASKED);
    expect((await checkSend(id)).reasons.map((r) => r.field)).not.toContain(P.transferAccount);
  });

  it('複製為新草稿：來源有遮罩、沒有帳號列時，新草稿不留遮罩與版本號', async () => {
    const id = await create();
    await put(id, { ...READY, paymentTerms: TRANSFER });
    await readyToSend(id);
    expect((await checkThenSend(id)).res.status).toBe(200);
    expect((await voidRoute(new NextRequest('http://localhost/api/contracts/x/void', { method: 'POST', body: JSON.stringify({ reason: '改租金' }) }), ctx(id))).status).toBe(200);
    // 守門觸發器不讓已送簽的帳號被刪，這裡用擁有者身分暫時停掉那個觸發器，造出資料不一致的來源
    await kit.asOwner(async (db) => {
      await db.query('ALTER TABLE org.contract_payee_accounts DISABLE TRIGGER contract_payee_accounts_guard');
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query('DELETE FROM org.contract_payee_accounts WHERE contract_id = $1', [id]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
      await db.query('ALTER TABLE org.contract_payee_accounts ENABLE TRIGGER contract_payee_accounts_guard');
    });
    expect(await asHost(async (tx) => (await tx.query('SELECT 1 FROM org.contract_payee_accounts WHERE contract_id = $1', [id])).rows)).toEqual([]);
    const copied = await copyRoute(new NextRequest('http://localhost/api/contracts/x/copy', { method: 'POST' }), ctx(id));
    expect(copied.status).toBe(201);
    const terms = (await read((await json(copied)).data.id as string)).fields.paymentTerms;
    expect(terms.transferAccountMasked).toBeUndefined();
    expect(terms.transferAccountRevision).toBeUndefined();
    expect(terms.transferBank).toBe('測試銀行信義分行');
  });
});

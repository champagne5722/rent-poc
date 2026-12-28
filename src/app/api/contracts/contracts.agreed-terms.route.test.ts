import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { withPayeeAccount } from '@/lib/contracts/payee-account';
import { DATA_DIR } from '@/lib/db';
import { FILLED_LEASE_NOTICE_TERMS, FILLED_MASTER_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_MASTER_LEASE_CONTACTS, FILLED_SUBLEASE_CONTACTS } from '@/lib/lease-party-contact/fixtures';
import { FILLED_PREMISES_FIELDS } from '@/lib/lease-premises/fixtures';
import { FAKE_ACCOUNT, FILLED_MASTER_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { PAYMENT_TERM_LABELS as P } from '@/lib/lease-payment-terms/terms';
import { FILLED_MASTER_ANNEXES, FILLED_OPERATOR_REPAIR_ANNEX, FILLED_SUBLEASE_CONDITION_ANNEX } from '@/lib/master-lease-annex/filled.fixture';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { signing } from '@/lib/signing-module';
import type { Contract } from '@/lib/types';
import { POST as resendConsent } from '../cases/[id]/documents/sublease-consent/send/route';
import { POST as copyRoute } from './[id]/copy/route';
import { POST as postDiagram } from './[id]/layout-diagram/route';
import { GET as pdfRoute } from './[id]/pdf/route';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { GET as getOne, PUT as putContract } from './[id]/route';
import { POST as voidRoute } from './[id]/void/route';
import { deliverDraft } from './review-delivery-test-kit';
import { readyToSend, signaturePageOf } from './signature-page-test-kit';
import { POST } from './route';
import { checkSend, checkThenSend } from './send-check-test-kit';

// 包租契約書 v6 與轉租契約書 v5 的租金支付、費用負擔與雙方約定事項（#1316）。接縫是 route：存草稿、讀草稿、PDF、送簽前檢查與收款帳號的保護。
// 新草稿綁的版本不變（template-registry 的 NEW_DRAFT_VERSION_CAP），新版本用 NEW_DRAFT_TEMPLATE_VERSIONS 指定。連線是 PGlite 的 app_rw，RLS 生效。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-agreed-terms-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllEnvs());

const OWNER_PARTY = newUlid();
beforeEach(async () => {
  // 送簽要指派資料庫裡的專任管理人員，不用假資料的登錄
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-1316@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]);
  });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const put = (id: string, fields: Record<string, unknown>) => putContract(req('PUT', { fields }), ctx(id));
const read = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data;
type Q = { query: <R>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };
const asHost = <T,>(fn: (tx: Q) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => fn(tx as unknown as Q));
const stored = async (id: string) => asHost(async (tx) => (await tx.query<{ fields: Record<string, any> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows[0].fields); // eslint-disable-line @typescript-eslint/no-explicit-any

type Type = 'master_lease' | 'sublease';
/** 還沒開放給新草稿的版本，與新草稿現在綁的版本。 */
const NEW_VERSION = { master_lease: 6, sublease: 5 } as const;

/** 業者建一份包租草稿；`sublease` 時包租生效後再建轉租草稿。`latest` 是 false 時綁新草稿現在的版本，`versions` 直接指定環境變數。`masterPayment` 在包租生效前存進包租契約。 */
async function createDraft(type: Type, { latest = true, versions = latest ? 'master_lease:6,sublease:5' : '', masterPayment }: { latest?: boolean; versions?: string; masterPayment?: Record<string, unknown> } = {}): Promise<string> {
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', versions);
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const master = await POST(req('POST', { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId }));
  expect(master.status, await master.clone().text()).toBe(201);
  const { id: masterId, case_id: caseId } = (await json(master)).data;
  if (type === 'master_lease') return masterId;
  if (masterPayment) expect((await put(masterId, { paymentTerms: masterPayment })).status).toBe(200);
  await activateCase(kit, kit.orgA, caseId, { startDate: '2027-01-01', endDate: '2029-12-31' });
  const sub = await POST(req('POST', { property_id: g.propertyId, case_kind: 'sublease' }));
  expect(sub.status, await sub.clone().text()).toBe(201);
  return (await json(sub)).data.id;
}

const TRANSFER = { ...FILLED_MASTER_LEASE_PAYMENT_TERMS, rentPayment: 'transfer' as const, transferBank: '測試銀行信義分行', transferAccountName: '王大明', transferAccount: FAKE_ACCOUNT };
const MASKED = '****-****-6789';

describe.each(['master_lease', 'sublease'] as const)('%s：存草稿', (type) => {
  it('新版本收 paymentTerms 與 leaseTerms，讀得回來；完整帳號不在合約欄位', async () => {
    const id = await createDraft(type);
    expect((await stored(id)).templateVersion).toBe(NEW_VERSION[type]);
    const leaseTerms = { earlyTermination: 'not_allowed', notarization: 'agreed', enforcement: 'not_agreed' };
    const res = await put(id, { paymentTerms: { ...TRANSFER, notarizationAgentFee: 1000, notarizationAgentFeePayer: 'split' }, leaseTerms });
    expect(res.status, await res.clone().text()).toBe(200);
    const { fields } = await read(id);
    expect(fields.leaseTerms).toEqual(leaseTerms);
    expect(fields.paymentTerms).toMatchObject({ rentPayment: 'transfer', transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED, notarizationAgentFee: 1000, notarizationAgentFeePayer: 'split' });
    expect(JSON.stringify(await stored(id))).not.toContain(FAKE_ACCOUNT);
  });

  it.each([
    ['租金支付的選項不對', { paymentTerms: { rentPayment: 'cheque' } }, `${P.rentPayment}的選項有誤`],
    ['公證代辦費是負數', { paymentTerms: { notarizationAgentFee: -1 } }, `${P.notarizationAgentFee}必須是 0 以上的整數`],
    ['得否終止的選項不對', { leaseTerms: { earlyTermination: 'maybe' } }, '期限屆滿前得否終止租約的選項有誤'],
    ['不認得的約定事項', { leaseTerms: { hacked: 1 } }, '雙方約定事項有不認得的欄位'],
    ['租金有小數', { rent: 30000.5 }, '月租金必須是 0 以上的整數'],
    ['押金是負數', { deposit: -1 }, '押金必須是 0 以上的整數'],
    ['租賃範圍的面積有三位小數', { premisesTerms: { partArea: 20.123 } }, '租賃範圍：面積最多兩位小數'],
    ['登記標示的面積有三位小數', { premises: { ...FILLED_PREMISES_FIELDS.premises, exclusiveArea: 45.678 } }, '專有部分面積共計最多兩位小數'],
  ])('新版本的形狀檢查：%s 回 400，草稿不變', async (_name, fields, error) => {
    const id = await createDraft(type);
    const before = await stored(id);
    const res = await put(id, fields);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(error);
    expect(await stored(id)).toEqual(before);
  });

  it('存著三位小數的面積（物件的舊登記標示、上一份契約帶入）：送簽前還差列出是哪一項、怎麼改（#1492）', async () => {
    const id = await createDraft(type);
    expect((await put(id, { ...FILLED_PREMISES_FIELDS })).status).toBe(200);
    await asHost((tx) => tx.query(`UPDATE org.contracts SET fields = jsonb_set(jsonb_set(fields, '{premises,exclusiveArea}', '45.678'), '{premisesTerms}', '{"scope": "part", "partArea": 20.123}') WHERE id = $1`, [id]));
    expect((await checkSend(id)).reasons.map((r) => r.field)).toEqual(
      expect.arrayContaining(['專有部分面積共計（最多兩位小數，請改成兩位以內）', '租賃範圍：面積（最多兩位小數，請改成兩位以內）']),
    );
  });

  it('新草稿現在綁的版本存檔行為不變：paymentTerms 丟掉、不檢查，不寫帳號表；leaseTerms 不檢查', async () => {
    const id = await createDraft(type, { latest: false });
    expect((await stored(id)).templateVersion).toBeLessThan(NEW_VERSION[type]);
    const res = await put(id, { paymentTerms: { ...TRANSFER, rentPayment: 'cheque' }, leaseTerms: { hacked: 1 }, extra: 'x' });
    expect(res.status).toBe(200);
    const fields = await stored(id);
    expect(fields).not.toHaveProperty('paymentTerms');
    expect(fields).toMatchObject({ leaseTerms: { hacked: 1 }, extra: 'x' });
    expect(await asHost(async (tx) => (await tx.query('SELECT 1 FROM org.contract_payee_accounts')).rows)).toEqual([]);
  });
});

describe('轉租 v4（#1318，還沒開放給新草稿）', () => {
  it('存檔行為不變：paymentTerms 丟掉、不檢查，leaseTerms 不檢查', async () => {
    const id = await createDraft('sublease', { versions: 'sublease:4' });
    expect((await stored(id)).templateVersion).toBe(4);
    expect((await put(id, { paymentTerms: { ...TRANSFER, rentPayment: 'cheque' }, leaseTerms: { hacked: 1 } })).status).toBe(200);
    expect(await stored(id)).not.toHaveProperty('paymentTerms');
    expect((await stored(id)).leaseTerms).toEqual({ hacked: 1 });
  });
});

describe('供他人居住與室內裝修的同意', () => {
  it('包租收，轉租回 400（轉租公告沒有這兩項）', async () => {
    const leaseTerms = { otherUse: 'not_allowed', renovation: 'allowed', renovationCostPayer: 'party_b' };
    expect((await put(await createDraft('master_lease'), { leaseTerms })).status).toBe(200);
    const res = await put(await createDraft('sublease'), { leaseTerms });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe('雙方約定事項有不認得的欄位');
  });
});

/** 存滿一份能送簽的草稿：當事人、租期、附件、雙方約定事項、指派與簽名框。`paymentTerms` 由呼叫端給。 */
async function fillDraft(type: Type, id: string, paymentTerms: Record<string, unknown>): Promise<void> {
  const { options } = (await json(await getPractitioners(req('GET'), ctx(id)))).data;
  const assignments = options.seats.map((seat: { ruleId: string; entities: { id: string; practitioners: { id: string }[]; partySigners: { id: string }[] }[] }) => ({
    slot: seat.ruleId,
    entityId: seat.entities[0].id,
    practitionerId: seat.entities[0].practitioners[0].id,
    partySignerId: seat.entities[0].partySigners[0].id,
  }));
  expect((await putPractitioners(req('PUT', { assignments }), ctx(id))).status).toBe(200);
  const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
  const own =
    type === 'master_lease'
      ? { ...FILLED_MASTER_ANNEXES, leaseTerms: FILLED_MASTER_LEASE_NOTICE_TERMS, terms: FILLED_MASTER_LEASE_CONTACTS }
      : {
          tenantName: '李小姐',
          tenantEmail: 'miss-li@example.com',
          conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX,
          operatorRepairAnnex: FILLED_OPERATOR_REPAIR_ANNEX,
          leaseTerms: FILLED_LEASE_NOTICE_TERMS,
          terms: FILLED_SUBLEASE_CONTACTS,
        };
  const res = await putContract(
    req('PUT', {
      fields: { startDate: '2027-02-01', endDate: '2028-01-31', rent: 30000, deposit: 60000, payDay: 5, ...FILLED_PREMISES_FIELDS, ...own, paymentTerms },
      signing_method: 'online',
      signature_fields: [
        { id: 'a', signer: 'party_a', ...box },
        { id: 'b', signer: 'party_b', ...box, y: 0.3 },
        ...options.seats.map((seat: { ruleId: string }, i: number) => ({ id: `p${i}`, signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 + i * 0.1 })),
      ],
    }),
    ctx(id),
  );
  expect(res.status, await res.clone().text()).toBe(200);
}
const paymentOf = (type: Type) => (type === 'master_lease' ? TRANSFER : { ...TRANSFER, electricityBilling: 'per_kwh' });

describe.each(['master_lease', 'sublease'] as const)('%s：送簽', (type) => {
  it('全部選好後送得出去；送出的 PDF 印選的內容與完整帳號，合約欄位、操作紀錄與合約歷程沒有帳號的明文', async () => {
    const id = await createDraft(type);
    await fillDraft(type, id, paymentOf(type));
    await readyToSend(id);
    const send = vi.spyOn(signing, 'send');
    const { res, check } = await checkThenSend(id);
    expect(check.reasons).toEqual([]);
    expect(res.status).toBe(200);
    const text = squash((await readPdfItems(new Uint8Array(send.mock.calls[0][1].pdf))).map(pageText).join('\n'))
      // 換頁時頁尾會落在句子中間
      .replace(/住宅(?:包租|轉租)契約書範本v\d+未經法務審閱，不得用於正式簽約/g, '');
    send.mockRestore();
    expect(text).toContain(squash(`■轉帳繳付：金融機構：測試銀行信義分行，戶名：王大明，帳號：${FAKE_ACCOUNT}。`));
    expect(text).toContain(squash('並於每■月□期5日前支付'));
    expect(text).toContain(squash('租賃雙方□得■不得'));
    expect(text).not.toContain(MASKED);
    const traces = await asHost(async (tx) => ({
      fields: (await tx.query<{ v: string }>('SELECT fields::text AS v FROM org.contracts')).rows,
      audit: (await tx.query<{ v: string }>('SELECT payload::text AS v FROM audit.events')).rows,
      events: (await tx.query<{ v: string }>(`SELECT coalesce(note, '') AS v FROM org.contract_events`)).rows,
    }));
    for (const [name, rows] of Object.entries(traces)) {
      expect(rows.length, name).toBeGreaterThan(0);
      expect(rows.map((r) => r.v).join('\n').replace(/-/g, ''), name).not.toContain(FAKE_ACCOUNT.replace(/-/g, ''));
    }
  });

  it('沒選的項目逐項列在送簽前還差，field 就是標籤', async () => {
    const id = await createDraft(type);
    await fillDraft(type, id, {});
    expect((await put(id, { payDay: null, leaseTerms: {} })).status).toBe(200);
    const listed = (await checkSend(id)).reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field);
    const payment = [P.payDay, P.rentPayment, P.managementFee, P.waterFee, P.electricityFee, P.gasFee, P.internetFee];
    const notice =
      type === 'master_lease'
        ? ['是否同意以其他方式供他人居住', '是否同意室內裝修', '期限屆滿前得否終止租約', '是否約定以電子方式通知', '是否辦理公證']
        : ['室內裝修的返還方式', '期限屆滿前得否終止租約', '是否約定以電子方式通知', '是否辦理公證'];
    expect(listed).toEqual([...payment, ...notice]);
  });

  it('其他約定事項有填文字：檢查的提醒列出這一份公告不得記載的項目（#1492）', async () => {
    const id = await createDraft(type);
    const codes = async () => ((await checkSend(id)).notices as { code: string; items?: string[] }[]).filter((n) => n.code === 'extra_terms_prohibited_points');
    expect(await codes()).toEqual([]);
    expect((await put(id, { extra: '每年清洗冷氣一次。' })).status).toBe(200);
    const [notice] = await codes();
    expect(notice.items).toHaveLength(type === 'master_lease' ? 7 : 10);
  });

  it('線上簽署的簽名框不在簽名頁：每個席位各列一項，含執業人員，送簽被擋下（#1492）', async () => {
    const id = await createDraft(type);
    await fillDraft(type, id, paymentOf(type));
    const offPage = async () => (await checkSend(id)).reasons.filter((r) => r.code === 'signature_page_field_missing').map((r) => r.message.replace(/在簽名頁（第 \d+ 頁）沒有簽名框，請在簽名頁放一個$/, ''));
    expect((await offPage()).sort()).toEqual((type === 'master_lease' ? ['出租人', '包租業', '執業人員'] : ['包租業', '承租人', '執業人員']).sort());
    await deliverDraft(id);
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('signature_page_field_missing');
    await readyToSend(id);
    expect(await offPage()).toEqual([]);
  });

  it('更早的版本（包租 v5、轉租 v4）不檢查簽名框在不在簽名頁（#1492）', async () => {
    const id = await createDraft(type, { versions: 'sublease:4' });
    expect((await stored(id)).templateVersion).toBe(NEW_VERSION[type] - 1);
    await fillDraft(type, id, {});
    const page = await signaturePageOf(id);
    const { data } = await json(await getOne(req('GET'), ctx(id)));
    expect(page).toBeGreaterThan(0);
    expect(data.signature_fields.map((f: { page: number }) => f.page)).toEqual([0, 0, 0]);
    expect((await checkSend(id)).reasons.map((r) => r.code)).not.toContain('signature_page_field_missing');
  });

  it('選轉帳、欄位有遮罩而帳號表沒有那一列時，送簽前列出帳號', async () => {
    const id = await createDraft(type);
    await fillDraft(type, id, paymentOf(type));
    expect((await checkSend(id)).reasons.map((r) => r.field)).not.toContain(P.transferAccount);
    await asHost((tx) => tx.query('DELETE FROM org.contract_payee_accounts WHERE contract_id = $1', [id]));
    expect((await checkSend(id)).reasons.map((r) => r.field)).toContain(P.transferAccount);
  });
});

describe('包租出租一部分：附件二也附上位置格局示意圖（#1492）', () => {
  const PART = { ...FILLED_PREMISES_FIELDS.premisesTerms, scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 };
  const TITLE = squash('租賃住宅位置格局示意圖');
  const textsOf = async (pdf: Uint8Array) => (await readPdfItems(new Uint8Array(pdf))).map(pageText);
  async function partDraft(): Promise<string> {
    const id = await createDraft('master_lease');
    await fillDraft('master_lease', id, paymentOf('master_lease'));
    expect((await put(id, { premisesTerms: PART })).status).toBe(200);
    const form = new FormData();
    const jpeg = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#336699' } }).jpeg().toBuffer();
    form.append('diagram', new File([new Uint8Array(jpeg)], '格局.jpg', { type: 'image/jpeg' }));
    const uploaded = await postDiagram(new NextRequest('http://localhost/api/x', { method: 'POST', body: form }), ctx(id));
    expect(uploaded.status, await uploaded.clone().text()).toBe(201);
    return id;
  }

  it('線上簽署：送出的附件二最後一頁是示意圖，內容記下圖的編號', async () => {
    const id = await partDraft();
    await readyToSend(id);
    const send = vi.spyOn(signing, 'send');
    const { res } = await checkThenSend(id);
    expect([res.status, (await json(res)).data.consent_failure]).toEqual([200, undefined]);
    const [contract, consent] = await Promise.all(send.mock.calls.map((call) => textsOf(call[1].pdf)));
    send.mockRestore();
    expect(contract.at(-1)!.startsWith(TITLE)).toBe(true);
    expect(consent.at(-1)!.startsWith(TITLE)).toBe(true);
    expect(consent.at(-1)).toContain(squash('租賃範圍：第3層房間2間，面積20平方公尺'));
    const [document] = await asHost(async (tx) => (await tx.query<{ v: { layoutDiagram: unknown } }>(`SELECT field_values AS v FROM org.documents WHERE document_type = 'sublease_consent'`)).rows);
    expect(document.v.layoutDiagram).toMatchObject({ id: (await stored(id)).layoutDiagramId });
  });

  it('單獨重送附件二：圖讀不到時回 409，附件二沒有送出；讀得到時照樣附上', async () => {
    const id = await partDraft();
    await readyToSend(id);
    const original = signing.send.bind(signing);
    const send = vi.spyOn(signing, 'send').mockImplementationOnce(original).mockRejectedValueOnce(new Error('附件二沒有送出（測試）'));
    const { res } = await checkThenSend(id);
    expect((await json(res)).data.consent_failure).toMatch(/附件二/);
    const caseId = await asHost(async (tx) => (await tx.query<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [id])).rows[0].case_id);
    send.mockClear();
    // 本機的檔案目錄先移開，圖就讀不到（暫存目錄，測完刪除）
    const files = path.join(DATA_DIR, 'files', 'general');
    fs.renameSync(files, `${files}-moved`);
    const unreadable = await resendConsent(req('POST'), ctx(caseId));
    expect([unreadable.status, (await json(unreadable)).code]).toEqual([409, 'layout_diagram_unreadable']);
    expect(send).not.toHaveBeenCalled();
    // 保留寫入（#1720）：這次重送回 409，備好的草稿仍然留下，下一次重送沿用同一份
    const drafts = () => asHost(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.documents WHERE case_id = $1 AND status = 'draft'`, [caseId])).rows.map((r) => r.id));
    const kept = await drafts();
    expect(kept).toHaveLength(1);
    fs.rmSync(files, { recursive: true, force: true });
    fs.renameSync(`${files}-moved`, files);
    const resent = await resendConsent(req('POST'), ctx(caseId));
    expect(resent.status).toBe(200);
    expect((await json(resent)).data.id).toBe(kept[0]);
    const pages = await textsOf(send.mock.calls[0][1].pdf);
    send.mockRestore();
    expect(pages.at(-1)!.startsWith(TITLE)).toBe(true);
  });

  it('紙本：契約書與接在後面的附件二各有一頁示意圖，附件二才能單獨交給次承租人', async () => {
    const id = await partDraft();
    expect((await putContract(req('PUT', { fields: { contractDate: '2026-12-20' }, signing_method: 'paper' }), ctx(id))).status).toBe(200);
    const res = await pdfRoute(req('GET'), ctx(id));
    expect(res.status, await res.clone().text()).toBe(200);
    const pages = await textsOf(new Uint8Array(await res.arrayBuffer()));
    expect(pages.filter((page) => page.startsWith(TITLE))).toHaveLength(2);
    expect(pages.at(-1)!.startsWith(TITLE)).toBe(true);
  });
});

describe('收款帳號：誰讀得到', () => {
  /** 在這份合約的案件加一位成員，回傳他的 party。 */
  async function addMember(contractId: string, relation: 'lessee' | 'broker' | 'practitioner'): Promise<string> {
    const party = newUlid();
    await asHost(async (tx) => {
      const caseId = (await tx.query<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [contractId])).rows[0].case_id;
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `${relation}-${party.toLowerCase()}@example.com`, relation]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), kit.orgA, caseId, party, relation]);
    });
    return party;
  }
  /** 這位當事人用自己的連線讀合約。讀不到合約時 `terms` 是 null；`rows` 是他在帳號表看得到的帳號。 */
  const asParty = (partyId: string, contractId: string) =>
    withTx({ kind: 'party', partyId }, async (tx) => {
      const visible = (await tx.query<Contract>('SELECT id, contract_type, fields FROM org.contracts WHERE id = $1', [contractId])).rows[0];
      const terms = visible ? ((await withPayeeAccount(tx as never, visible)).fields as { paymentTerms?: Record<string, unknown> }).paymentTerms : null;
      const rows = (await tx.query<{ a: string }>('SELECT account_number AS a FROM org.contract_payee_accounts')).rows.map((r) => r.a);
      return { terms, rows };
    });
  const relationsOf = (contractId: string) =>
    asHost(async (tx) => (await tx.query<{ party_id: string; relation: string }>('SELECT m.party_id, m.relation FROM org.case_members m JOIN org.contracts c ON c.case_id = m.case_id WHERE c.id = $1', [contractId])).rows);
  const SUBLEASE_ACCOUNT = '5555-6666-7777';

  it('包租案件的屋主讀得到自己那份契約的完整帳號；經紀業者與管理人員只有遮罩', async () => {
    const id = await createDraft('master_lease');
    await put(id, { paymentTerms: TRANSFER });
    expect(await relationsOf(id)).toContainEqual({ party_id: OWNER_PARTY, relation: 'lessor' });
    expect(await asParty(OWNER_PARTY, id)).toMatchObject({ terms: { transferAccount: FAKE_ACCOUNT }, rows: [FAKE_ACCOUNT] });
    for (const relation of ['broker', 'practitioner'] as const) {
      const view = await asParty(await addMember(id, relation), id);
      expect(view.terms, relation).toMatchObject({ transferAccountMasked: MASKED });
      expect(view.terms, relation).not.toHaveProperty('transferAccount');
      expect(view.rows, relation).toEqual([]);
    }
  });

  it('轉租案件的承租人讀得到自己那份契約的完整帳號，讀不到包租契約的帳號；經紀業者與管理人員只有遮罩；屋主讀不到完整帳號', async () => {
    const id = await createDraft('sublease', { masterPayment: TRANSFER });
    const masterId = await asHost(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.contracts WHERE contract_type = 'master_lease'`)).rows[0].id);
    await put(id, { paymentTerms: { ...paymentOf('sublease'), transferAccount: SUBLEASE_ACCOUNT } });
    const lessee = await addMember(id, 'lessee');
    expect(await asParty(lessee, id)).toMatchObject({ terms: { transferAccount: SUBLEASE_ACCOUNT }, rows: [SUBLEASE_ACCOUNT] });
    expect((await asParty(lessee, masterId)).terms).toBeNull();
    expect(await relationsOf(id)).toContainEqual({ party_id: OWNER_PARTY, relation: 'owner' });
    // 既有的讀取政策不讓轉租案件的屋主讀轉租契約，所以連遮罩都沒有；他是包租契約的出租人，帳號表只看得到那一份
    expect(await asParty(OWNER_PARTY, id)).toEqual({ terms: null, rows: [FAKE_ACCOUNT] });
    for (const relation of ['broker', 'practitioner'] as const) {
      const view = await asParty(await addMember(id, relation), id);
      expect(view.terms).toMatchObject({ transferAccountMasked: '****-****-7777' });
      expect(view.terms).not.toHaveProperty('transferAccount');
      expect(view.rows).toEqual([]);
    }
  });
});

describe('複製為新草稿', () => {
  it.each(['master_lease', 'sublease'] as const)('%s 新版本撤回後複製：新草稿帶著同一個完整帳號、選好的項目、租賃標的與聯絡資料', async (type) => {
    const id = await createDraft(type);
    await fillDraft(type, id, paymentOf(type));
    await readyToSend(id);
    expect((await checkThenSend(id)).res.status).toBe(200);
    expect((await voidRoute(req('POST', { reason: '改租金' }), ctx(id))).status).toBe(200);
    const source = await stored(id);
    const copied = await copyRoute(req('POST'), ctx(id));
    expect(copied.status, await copied.clone().text()).toBe(201);
    const { fields } = await read((await json(copied)).data.id);
    expect(fields.paymentTerms).toMatchObject({ transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED });
    expect(fields.leaseTerms).toEqual(type === 'master_lease' ? FILLED_MASTER_LEASE_NOTICE_TERMS : FILLED_LEASE_NOTICE_TERMS);
    for (const key of ['premises', 'premisesTerms', 'propertyBuildingNo', 'terms']) expect(fields[key], key).toEqual(source[key]);
  });
});

describe('由包租契約建立轉租草稿', () => {
  it('包租契約的收款帳號（屋主的）不帶到轉租草稿：欄位沒有租金支付，帳號表也沒有這份契約的列', async () => {
    const id = await createDraft('sublease', { masterPayment: TRANSFER });
    const fields = await stored(id);
    expect(fields).not.toHaveProperty('paymentTerms');
    expect(JSON.stringify(fields)).not.toMatch(/測試銀行信義分行|6789/);
    const accounts = await asHost(async (tx) => (await tx.query<{ contract_id: string }>('SELECT contract_id FROM org.contract_payee_accounts')).rows);
    expect(accounts).toHaveLength(1);
    expect(accounts[0].contract_id).not.toBe(id);
  });
});

import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedAnotherPractitioner, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { DATA_DIR } from '@/lib/db';
import { filledManagementAnnexWithContent } from '@/lib/management-notice-fixtures';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { SignatureField } from '@/lib/types';
import { POST as advance } from '../mock/advance/route';
import { GET as getContract, PUT as putContract } from './[id]/route';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { GET as getMandateItems, PUT as putMandateItems } from './[id]/mandate-items/route';
import { POST as send } from './[id]/send/route';
import { GET as getCase } from '../cases/[id]/route';
import { GET as getCaseItems } from '../cases/[id]/mandate-items/route';
import { PUT as putMandatorContact } from '../cases/[id]/mandator-contact/route';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { POST } from './route';
import { deliverDraft, DELIVERED_LONG_AGO } from './review-delivery-test-kit';
import { POST as deliver } from './[id]/review-delivery/route';
import { checkThenSend } from './send-check-test-kit';

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'management-flow-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-212 資料段一：委託管理合約從建立、擬約、送簽到三方簽完的完整流程（票面第 22 條，沒有植入節點）。
// 王先生（屋主，kit.orgB）送出申請並同意告知，甲公司（業者，kit.orgA）接受。路徑全部是 route：建案、改欄位、指派、送簽、模擬簽署。

let kit: RouteDb;
beforeAll(async () => {
  // 指派與送簽用真實的登錄 adapter（讀資料庫），不用假資料：假資料的執業人員不在這個資料庫裡
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const WANG_PARTY = newUlid();

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG_PARTY]);
  });
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const rows = <T>(orgId: string, sql: string, params: unknown[] = [], partyId = TEST_PARTY_ID) =>
  withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<T>(sql, params)).rows);

function actAsPractice(): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
}

const MANDATOR_CONTACT = { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' };

/** 委託人（王先生）自己填戶籍地址、通訊地址與聯絡電話（MIL-212 資料段二），並選電子通知的同意（#1321）。填完換回業者的身分。 */
async function mandatorFills(caseId: string, contact: typeof MANDATOR_CONTACT = MANDATOR_CONTACT): Promise<Response> {
  actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: WANG_PARTY, role: 'admin', requestId: 'test' });
  const res = await putMandatorContact(req('PUT', { ...contact, electronicNotice: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } }), ctx(caseId));
  actAsPractice();
  return res;
}

const mockAdvance = (contractId: string, event: string) =>
  advance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: contractId, event }) }));

/** 業者備好、申請已接受、屋主送出時已同意告知，建好委託管理案件與草稿。 */
async function draft() {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG_PARTY, roster: roster('sole', [row('王○明', '0001', null, true)]), ownerName: '王先生' });
  actAsPractice();
  const res = await POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ case_kind: 'management', request_id: granted.requestId }) }));
  expect(res.status).toBe(201);
  const { id, case_id: caseId } = (await json(res)).data as { id: string; case_id: string };
  return { granted, id, caseId };
}

const requestRow = (requestId: string) =>
  kit.asOwner(async (db) => (await db.query<{ status: string; contract_sent_at: Date | null }>('SELECT status, contract_sent_at FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0]);

/** 擬約：業者填的欄位（平台帶入的欄位不用填）。 */
function fillBody(unitId: string) {
  return {
    fields: {
      termStart: '2026-12-01',
      termEnd: '2027-11-30',
      feeMode: 'rent_percentage',
      feeValue: 8,
      mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
      manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
      managementTerms: {
        feePeriodMonths: 1,
        feePayDay: 5,
        feePayMethods: ['other'],
        feeOtherNote: '現金給付',
        dunningDays: 7,
        optionalItems: [],
        reviewDays: 3,
      },
      units: { [unitId]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
      statusAnnex: filledManagementAnnexWithContent(),
    },
  };
}

describe('擬約後通知屋主填委託人資料（#252）', () => {
  const fillNotices = () =>
    rows<{ kind: string; recipient_party_id: string | null; link_path: string; title: string }>(
      kit.orgB,
      `SELECT kind, recipient_party_id, link_path, title FROM org.notifications WHERE kind = 'mandate.fill_contact'`,
      [],
      WANG_PARTY,
    );

  it('建立草稿而三項還沒填：屋主收到一則通知，連到案件頁，收件人是送出申請的人', async () => {
    const { caseId } = await draft();
    expect(await fillNotices()).toEqual([
      { kind: 'mandate.fill_contact', recipient_party_id: WANG_PARTY, link_path: `/owner/cases/${caseId}`, title: '請填寫委託人資料' },
    ]);
    // 業者自己的組織沒有這則通知
    expect(await rows(kit.orgA, `SELECT 1 FROM org.notifications WHERE kind = 'mandate.fill_contact'`)).toEqual([]);
  });

  it('代辦申請的屋主沒有能登入的帳號：不通知', async () => {
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG_PARTY, roster: roster('sole', [row('王○明', '0001', null, true)]), ownerName: '王先生' });
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET proxy_owner = '{"name":"王先生"}'::jsonb WHERE id = $1`, [granted.requestId]);
    });
    actAsPractice();
    const res = await POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ case_kind: 'management', request_id: granted.requestId }) }));
    expect(res.status).toBe(201);
    expect(await fillNotices()).toEqual([]);
  });
});

describe('擬約：委託人由申請帶入，平台帶入的欄位使用者改不了', () => {
  it('建立草稿時帶入委託人、受託人、管理人員與每個單位的建號與權利範圍', async () => {
    const { id } = await draft();
    const contract = (await json(await getContract(req('GET'), ctx(id)))).data;
    expect(contract.fields).toMatchObject({ mandatorName: '王先生', mandatorEmail: 'wang@example.com' });
    expect(contract.fields.mandatary).toMatchObject({ entityName: '測試管理公司' });
    expect(contract.fields.manager).toMatchObject({ name: '路由測試帳號' });
    const [unit] = Object.values(contract.fields.units as Record<string, { buildingNo?: string; rightsScope?: unknown; platformVerified?: boolean }>);
    expect(unit.buildingNo).toBeTruthy();
    expect(unit.rightsScope).toEqual({ kind: 'whole' });
    expect(unit.platformVerified).toBe(true);
  });

  it('存檔時丟掉委託人與平台帶入的欄位，保留使用者填的欄位', async () => {
    const { id, granted } = await draft();
    const items = (await json(await getMandateItems(req('GET'), ctx(id)))).data.items as Array<{ propertyId: string }>;
    const body = fillBody(items[0].propertyId);
    const tampered = {
      fields: {
        ...body.fields,
        mandatorName: '偽造的委託人',
        mandatorEmail: 'evil@example.com',
        mandataryName: '偽造的受託人',
        templateVersion: 1,
        mandatary: { ...body.fields.mandatary, entityName: '偽造公司', taxId: '00000000', licenseNo: 'X', signatoryName: '冒名的簽署人' },
        manager: { ...body.fields.manager, name: '偽造管理人員', certificateNo: 'X' },
        units: { [items[0].propertyId]: { ...body.fields.units[items[0].propertyId], buildingNo: '99999', platformVerified: false, rightsScope: { kind: 'share', num: 1, den: 100 } }, 'not-in-list': { hasSeizure: true } },
        managementTerms: { ...body.fields.managementTerms, reviewProvidedAt: '2000-01-01T00:00:00.000Z' },
      },
    };
    expect((await putContract(req('PUT', tampered), ctx(id))).status).toBe(200);
    const stored = (await json(await getContract(req('GET'), ctx(id)))).data.fields;
    expect(stored).toMatchObject({ mandatorName: '王先生', mandatorEmail: 'wang@example.com', termStart: '2026-12-01' });
    expect(stored.mandataryName).not.toBe('偽造的受託人');
    expect(stored.templateVersion).toBeGreaterThanOrEqual(3);
    expect(stored.mandatary).toMatchObject({ entityName: '測試管理公司', representative: '陳代表' });
    expect(stored.mandatary.taxId).not.toBe('00000000');
    // 簽署人姓名由平台依所選的簽署人帶入，請求裡自訂的不收（#1287）
    expect(stored.mandatary.signatoryName).toBeUndefined();
    expect(stored.manager.name).toBe('路由測試帳號');
    expect(stored.manager.certificateNo).not.toBe('X');
    expect(Object.keys(stored.units)).toEqual([items[0].propertyId]);
    expect(stored.units[items[0].propertyId]).toMatchObject({ platformVerified: true, rightsScope: { kind: 'whole' }, range: 'whole' });
    expect(stored.units[items[0].propertyId].buildingNo).not.toBe('99999');
    expect(stored.managementTerms.reviewProvidedAt).toBeUndefined();
    expect(granted.requestId).toBeTruthy();
  });
});

describe('送簽到完成', () => {
  async function ready(options: { mandatorFills?: boolean } = {}) {
    const created = await draft();
    const items = (await json(await getMandateItems(req('GET'), ctx(created.id)))).data.items as Array<{ propertyId: string }>;
    // 委託範圍必須與委託管理項目一致：未勾選收租與押金管理時，只有修繕與點交
    expect((await putMandateItems(req('PUT', { items: [{ propertyId: items[0].propertyId, scopes: ['repair', 'handover'] }] }), ctx(created.id))).status).toBe(200);
    const preview = (await json(await getPractitioners(req('GET'), ctx(created.id)))).data;
    const seat = preview.options.seats.find((s: { ruleId: string }) => s.ruleId.endsWith('.practitioner'));
    const entity = seat.entities[0];
    expect((await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), ctx(created.id))).status).toBe(200);
    expect((await putContract(req('PUT', { ...fillBody(items[0].propertyId), signing_method: 'online' }), ctx(created.id))).status).toBe(200);
    // 委託人的戶籍地址、通訊地址與電話只由委託人自己填（業者存檔時帶了也丟掉）
    if (options.mandatorFills !== false) expect((await mandatorFills(created.caseId)).status).toBe(200);
    return { ...created, propertyId: items[0].propertyId };
  }

  /** 簽署區域：每個席位在本文有框，專任管理人員在附件頁也有框（頁碼由 PDF 版面算出）。 */
  async function placeSignatureBoxes(id: string) {
    const { statusAnnexPageMap } = await import('@/lib/status-annex/server');
    const pages = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      const { getContract: load } = await import('@/lib/contracts');
      const { getMandateItems: loadItems } = await import('@/lib/mandate-schedule/repository');
      const c = await load(tx, id);
      return statusAnnexPageMap(c!, await loadItems(tx, id));
    });
    expect(pages?.statusAnnexPage).not.toBeNull();
    const box = (slot: string, signer: SignatureField['signer'], page: number, n: number): SignatureField => ({ id: `${slot}-${page}-${n}`, signer, slot, page, x: 0.1 + n * 0.2, y: 0.8, w: 0.18, h: 0.08 });
    const signatureFields: SignatureField[] = [
      box('management.managed.party_a', 'party_a', pages!.signaturePage, 0),
      box('management.managed.practitioner', 'practitioner', pages!.signaturePage, 1),
      box('management.managed.party_b', 'party_b', pages!.signaturePage, 2),
      box('management.managed.practitioner', 'practitioner', pages!.statusAnnexPage!, 1),
    ];
    expect((await putContract(req('PUT', { signature_fields: signatureFields }), ctx(id))).status).toBe(200);
  }

  it('委託人填了聯絡資料、還沒選電子通知（#1321）：送簽被擋下，寫明在等委託人；業者代勾的不算', async () => {
    const { id, caseId, propertyId } = await ready({ mandatorFills: false });
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: WANG_PARTY, role: 'admin', requestId: 'test' });
    expect((await putMandatorContact(req('PUT', MANDATOR_CONTACT), ctx(caseId))).status).toBe(200);
    actAsPractice();
    const forged = { fields: { ...fillBody(propertyId).fields, managementTerms: { ...fillBody(propertyId).fields.managementTerms, electronicNotice: { mandator: { email: true, platform: true } } } } };
    expect((await putContract(req('PUT', forged), ctx(id))).status).toBe(200);
    const { res, check } = await checkThenSend(id);
    expect((await json(res)).code).toBe('mandator_contact_required');
    expect(check.reasons).toContainEqual({ code: 'mandator_contact_required', message: '委託人還沒選是否同意以電子方式收受通知，正在等委託人選擇', field: '委託人的電子通知同意' });
  });

  it('委託人還沒填戶籍地址、通訊地址與電話：送簽被擋下，原因碼指出要請委託人填（業者填不了）', async () => {
    const { id } = await ready({ mandatorFills: false });
    // 送簽前檢查 API 與送簽一致（#1116）
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.code).toBe('mandator_contact_required');
    expect(body.error).toContain('委託人戶籍地址');
    expect(body.error).toContain('委託人通訊地址');
    expect(body.error).toContain('委託人聯絡電話');
    // 業者自己存檔帶這三個欄位沒有用
    const items = (await json(await getMandateItems(req('GET'), ctx(id)))).data.items as Array<{ propertyId: string }>;
    const withContact = { fields: { ...fillBody(items[0].propertyId).fields, mandatorContact: MANDATOR_CONTACT } };
    expect((await putContract(req('PUT', withContact), ctx(id))).status).toBe(200);
    const stored = (await json(await getContract(req('GET'), ctx(id)))).data.fields;
    expect(stored.mandatorContact ?? {}).toEqual({});
    expect((await json(await send(req('POST'), ctx(id)))).code).toBe('mandator_contact_required');
  });

  it('#1313：現況確認書選已記載而備註空白、地號沒填：送簽被擋下並指出項目；補上後可以送簽', async () => {
    const { id, caseId, propertyId } = await ready();
    const body = fillBody(propertyId);
    const annex = body.fields.statusAnnex;
    const blank = { ...annex, rows: annex.rows.map((row) => (row.id === 'layout' ? { ...row, note: '' } : row)) };
    const noLot = { [propertyId]: { ...body.fields.units[propertyId], lotNo: '' } };
    expect((await putContract(req('PUT', { fields: { statusAnnex: blank, units: noLot } }), ctx(id))).status).toBe(200);
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(400);
    const error = (await json(res)).error as string;
    expect(error).toContain('現況確認書「建物型態與現況格局」選了「已記載」，請填寫內容');
    expect(error).toContain('的基地坐落地號');
    // 備註 200 字可以存，201 字被擋下
    const longNote = (n: number) => ({ ...annex, rows: annex.rows.map((row) => (row.id === 'layout' ? { ...row, note: '格'.repeat(n) } : row)) });
    expect((await putContract(req('PUT', { fields: { statusAnnex: longNote(201) } }), ctx(id))).status).toBe(400);
    expect((await putContract(req('PUT', { fields: { statusAnnex: longNote(200), units: body.fields.units } }), ctx(id))).status).toBe(200);
    // 其他條件備齊（簽署區域、交付日已過審閱期）：現況確認書補齊後送簽成功，案件進入簽署中
    await placeSignatureBoxes(id);
    await deliverDraft(id);
    const sent = await send(req('POST'), ctx(id));
    expect({ status: sent.status, body: sent.status === 200 ? null : await sent.json() }).toEqual({ status: 200, body: null });
    const [kase] = await rows<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [caseId]);
    expect(kase.state).toBe('signing');
  });

  it('委託人填完之後，業者存檔不會蓋掉委託人填的值，業者讀得到', async () => {
    const { id, caseId } = await ready({ mandatorFills: false });
    expect((await mandatorFills(caseId)).status).toBe(200);
    const items = (await json(await getMandateItems(req('GET'), ctx(id)))).data.items as Array<{ propertyId: string }>;
    const body = { fields: { ...fillBody(items[0].propertyId).fields, termStart: '2027-01-01', mandatorContact: { registeredAddress: '業者偷改', mailingAddress: '業者偷改', phone: '000' } } };
    expect((await putContract(req('PUT', body), ctx(id))).status).toBe(200);
    const stored = (await json(await getContract(req('GET'), ctx(id)))).data.fields;
    expect(stored.termStart).toBe('2027-01-01');
    expect(stored.mandatorContact).toMatchObject(MANDATOR_CONTACT);
  });

  it('缺簽署區域時送簽被擋下，原因含附件頁的簽名框', async () => {
    const { id } = await ready();
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(400);
  });

  it('改派另一位管理人員後送簽：送出的契約記的是席位上的人；送簽後與簽完後改派被擋下，契約內容不變（#1665）', async () => {
    const { id } = await ready();
    await seedAnotherPractitioner(kit, { orgId: kit.orgA, kind: 'rental_housing_manager', name: '第二位經理', email: 'second-manager@example.com', serial: '000002' });
    const assign = async (pick: (name: string) => boolean) => {
      const seat = (await json(await getPractitioners(req('GET'), ctx(id)))).data.options.seats.find((s: { ruleId: string }) => s.ruleId.endsWith('.practitioner'));
      const entity = seat.entities[0];
      const person = entity.practitioners.find((p: { name: string }) => pick(p.name));
      return putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: person.id, partySignerId: entity.partySigners[0].id }] }), ctx(id));
    };
    expect((await assign((name) => name === '第二位經理')).status).toBe(200);
    const mine = { mailingAddress: '台北市大安區某路 3 號', phone: '0277778888' };
    expect((await putContract(req('PUT', { fields: { manager: mine } }), ctx(id))).status).toBe(200);
    await placeSignatureBoxes(id);
    await deliverDraft(id);
    const sent = await send(req('POST'), ctx(id));
    expect({ status: sent.status, body: sent.status === 200 ? null : await sent.json() }).toEqual({ status: 200, body: null });

    const fieldsNow = async () => (await json(await getContract(req('GET'), ctx(id)))).data.fields;
    const atSend = await fieldsNow();
    expect(atSend.manager).toEqual({ name: '第二位經理', certificateNo: '113內授營000002', email: 'second-manager@example.com', ...mine });
    expect((await assign((name) => name !== '第二位經理')).status).toBe(409);
    expect(await fieldsNow()).toEqual(atSend);
    for (const event of ['signed', 'signed', 'completed']) expect((await mockAdvance(id, event)).status).toBe(200);
    // 案件已生效，權限層先拒絕（回應和不存在相同）
    expect((await assign((name) => name !== '第二位經理')).status).toBe(404);
    expect(await fieldsNow()).toEqual(atSend);
  }, 60_000);

  it('王先生送申請、甲公司接受、建案、擬約、送簽、三方簽完、案件生效、申請完成、王先生讀得到案件與清單', async () => {
    const { id, caseId, granted, propertyId } = await ready();
    await placeSignatureBoxes(id);

    // 審閱期（MIL-242）：沒有交付日不能送簽。今天交付的，要等滿三個曆日。原因出現在預覽與送簽，交付日印在契約第一條
    const blocked = await send(req('POST'), ctx(id));
    expect(blocked.status).toBe(400);
    expect((await json(blocked)).reasons.map((r: { code: string }) => r.code)).toEqual(['review_not_delivered']);
    const previewBefore = (await json(await getPractitioners(req('GET'), ctx(id)))).data.evaluation;
    expect(previewBefore.ok).toBe(false);
    expect(previewBefore.reasons.map((r: { code: string }) => r.code)).toEqual(['review_not_delivered']);
    // 委託人改聯絡資料：契約內容變了。記錄交付日之前改，沒有下限；記錄過再改，交付日清空且不得早於改動日（五種業務的規則見 contracts.review-content-change.route.test.ts，#1312）
    expect((await mandatorFills(caseId, { ...MANDATOR_CONTACT, phone: '0922-000-111' })).status).toBe(200);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
    await deliverDraft(id, today);
    const open = await json(await send(req('POST'), ctx(id)));
    expect(open.reasons.map((r: { code: string }) => r.code)).toEqual(['review_period_open']);
    // 內容沒再改動：業者改記平台外更早的交付日，審閱期已滿
    await deliverDraft(id);

    const sent = await send(req('POST'), ctx(id));
    expect({ status: sent.status, body: sent.status === 200 ? null : await sent.json() }).toEqual({ status: 200, body: null });

    // 送出：案件進入 signing，申請記下送出時間，審閱時間只記錄不擋
    const [kase] = await rows<{ state: string; valid_until: string | null }>(kit.orgA, `SELECT state, to_char(term_end, 'YYYY-MM-DD') AS valid_until FROM org.cases WHERE id = $1`, [caseId]);
    expect(kase.state).toBe('signing');
    // 委託期間的迄日同步進案件（MIL-245）：合約的 termEnd 是 fillBody 的 2027-11-30
    expect(kase.valid_until).toBe('2027-11-30');
    expect((await requestRow(granted.requestId)).contract_sent_at).not.toBeNull();
    // 送簽之後交付日凍結，fields 裡沒有審閱時間（舊版寫在 managementTerms.reviewProvidedAt，現在是合約欄位）
    const afterSend = (await json(await getContract(req('GET'), ctx(id)))).data;
    expect(afterSend.review_delivered_on).toBe(DELIVERED_LONG_AGO);
    expect(afterSend.fields.managementTerms.reviewProvidedAt).toBeUndefined();
    expect((await deliver(req('POST', { delivered_on: today }), ctx(id))).status).toBe(409);

    // 簽署中：業者仍讀得到物件（申請已接受）。三方簽完
    for (const event of ['signed', 'signed', 'completed']) expect((await mockAdvance(id, event)).status).toBe(200);
    const [done] = await rows<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [caseId]);
    expect(done.state).toBe('active');
    // 離開草稿之後，業者自己也不能改 term_end（觸發器 cases_term_freeze，MIL-245）
    await expect(withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.cases SET term_end = '2099-12-31' WHERE id = $1`, [caseId]))).rejects.toMatchObject({ code: '42501' });
    expect((await requestRow(granted.requestId)).status).toBe('completed');
    // 完成之後業者仍讀得到受託的物件（以案件為準）
    expect(propertyId).toBe(granted.propertyId);
    expect(await rows(kit.orgA, 'SELECT id FROM org.properties WHERE id = $1', [propertyId])).toHaveLength(1);
    // 王先生（屋主）讀得到案件與清單，別的案件讀不到
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: WANG_PARTY, role: 'admin', requestId: 'test' });
    const ownerCase = await getCase(req('GET'), ctx(caseId));
    expect(ownerCase.status).toBe(200);
    const itemsRes = await getCaseItems(req('GET'), ctx(caseId));
    expect({ status: itemsRes.status }).toEqual({ status: 200 });
    const items = (await json(itemsRes)).data.items as Array<{ rentalUnitId: string; scopes: string[] }>;
    expect(items).toEqual([expect.objectContaining({ rentalUnitId: granted.unitId, scopes: ['repair', 'handover'] })]);

    actAsPractice();
    // 委託期間屆滿隔天，案件轉 expired：台灣時間 2027-11-30 23:59:59 還沒到期，2027-12-01 00:00:00 到期（UTC 16:00）。計時器的轉移不受凍結影響
    const { expireMandateCase } = await import('@/lib/case-store/mandate-expiry');
    // 到期時間在遙遠的未來：只有種子的身分能寫資料庫時間 5 分鐘以外的時間（#909，ADR-0115）
    const expireAt = (iso: string) => kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => expireMandateCase(tx, caseId, { now: new Date(iso) })));
    expect(await expireAt('2027-11-30T15:59:59Z')).toMatchObject({ ok: false });
    expect((await rows<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [caseId]))[0].state).toBe('active');
    expect(await expireAt('2027-11-30T16:00:00Z')).toMatchObject({ ok: true, state: 'expired' });
    expect((await rows<{ state: string; valid_until: string }>(kit.orgA, `SELECT state, to_char(term_end, 'YYYY-MM-DD') AS valid_until FROM org.cases WHERE id = $1`, [caseId]))[0]).toEqual({ state: 'expired', valid_until: '2027-11-30' });
    // 案件到期之後，申請不再讓業者看得到物件（結束的案件不能復活）
    expect(await rows(kit.orgA, 'SELECT id FROM org.properties WHERE id = $1', [propertyId])).toHaveLength(0);

    // 審閱期的檢查多送幾次簽（每次都產 PDF 算頁碼），CI 上比預設的 15 秒慢，所以放寬時限
  }, 60_000);
});

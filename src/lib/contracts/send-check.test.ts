import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindTemplate, LEASE_TEMPLATE_V7 } from '../clause-library';
import { CONTRACT_TYPES, initialFieldsFor } from '../contract-types';
import { createContract, getContract, setDraftSigningMethod } from '../contracts';
import { deliverContractAs } from './review-delivery-test-kit';
import { withTx } from '../pg/database';
import { createVerifiedProperty } from '../ownership/test-kit';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import { getProperty } from '../properties';
import { routingFactsOf } from '../signature-routing';
import type { Contract, ContractFields, SignatureField } from '../types';
import { defaultStatusAnnex } from '../status-annex';
import { contractPreviewPageMap } from './preview-pdf';
import { checkContractSend, evaluateContractSend, loadSendFacts, sendCheckReasons, type SendCheckReason, type SendEvaluation, type SendFacts } from './send-check';

// 數產了幾份合約 PDF（#1536）：照常產出，只記下次數、印的欄位與簽署方式
const rendered = vi.hoisted(() => ({ count: 0, fields: [] as unknown[], methods: [] as unknown[] }));
vi.mock('../contract-pdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contract-pdf')>();
  return {
    ...actual,
    contractPdfRenderer: (...args: Parameters<typeof actual.contractPdfRenderer>) => {
      const renderer = actual.contractPdfRenderer(...args);
      if (!renderer) return null;
      const counted = <A extends unknown[], R>(fn: (...a: A) => R) => (...a: A) => {
        rendered.count += 1;
        rendered.fields.push(a[0]);
        rendered.methods.push((a[2] as { signingMethod?: unknown } | undefined)?.signingMethod);
        return fn(...a);
      };
      return { ...renderer, render: counted(renderer.render), renderWithPages: counted(renderer.renderWithPages) };
    },
  };
});

// 送簽前檢查的同一份判斷（#1116）。合約層的每一種擋下條件至少一個案例；送簽前檢查（send-preconditions）的各原因碼
// 另有自己的測試，這裡只驗它們併入清單。送簽 API 與檢查 API 的一致在 route 測試（contracts.send-check.route.test.ts 等）。
// 難以用 route 布置的事實（期間重疊、仲介成交說明書未完成）直接改 facts，判斷本身與資料怎麼讀無關。

const NOW = new Date('2026-11-09T12:00:00+08:00');
const SIGNATURE_FIELDS: SignatureField[] = [
  { id: 'b', signer: 'party_b', slot: 'lease.self_managed.party_b', page: 1, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'a', signer: 'party_a', slot: 'lease.self_managed.party_a', page: 1, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
];
const READY = { landlordName: '王大明', landlordEmail: 'landlord@example.com', tenantName: '李小華', tenantEmail: 'tenant@example.com', startDate: '2026-12-01', endDate: '2027-11-30', rent: 20000 };

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());
afterEach(() => vi.unstubAllEnvs());

const OVERLAP = { case_kind: 'lease', rule: 'same_unit', occupied_by: 'whole_unit', unit_label: null, start: '2026-12-01', end: '2027-03-31' } as const;

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

async function factsOf(
  fields: object = READY,
  { deliver = true, signatureFields = SIGNATURE_FIELDS, signingMethod = 'online' }: { deliver?: boolean; signatureFields?: SignatureField[]; signingMethod?: 'online' | 'paper' | null } = {},
): Promise<SendFacts> {
  const propertyId = await createVerifiedProperty(kit);
  const id = await inA((tx) => createContract(tx, { property_id: propertyId, fields: { ...bindTemplate(), ...fields } as ContractFields, signature_fields: signatureFields }));
  if (signingMethod) await inA((tx) => setDraftSigningMethod(tx, id, signingMethod));
  if (deliver) await deliverContractAs(kit.orgA, id);
  return inA(async (tx) => loadSendFacts(tx, (await getContract(tx, id))!));
}

const codes = (e: SendEvaluation) => sendCheckReasons(e).map((r) => r.code);
const firstResponse = (e: SendEvaluation) => {
  if (e.ok) throw new Error('預期被擋下');
  return e.blocks[0].response;
};

describe('evaluateContractSend', () => {
  it('全部通過：ok，帶送簽要用的簽署人', async () => {
    const e = await evaluateContractSend(await factsOf(), 'online', NOW);
    expect(e.ok).toBe(true);
    expect(codes(e)).toEqual([]);
  });

  it('不是草稿：只有 not_draft，409', async () => {
    const facts = await factsOf();
    const e = await evaluateContractSend({ ...facts, contract: { ...facts.contract, status: 'awaiting_tenant' } as Contract }, 'online', NOW);
    expect(codes(e)).toEqual(['not_draft']);
    expect(firstResponse(e)).toMatchObject({ kind: 'refused', status: 409, extra: { code: 'not_draft' } });
  });

  it('仲介成交、不動產說明書還沒完成：disclosure_required，409', async () => {
    const facts = await factsOf();
    const e = await evaluateContractSend({ ...facts, disclosurePending: true }, 'online', NOW);
    expect(codes(e)).toEqual(['disclosure_required']);
    expect(firstResponse(e)).toMatchObject({ status: 409, extra: { code: 'disclosure_required' } });
  });

  it('欄位缺漏：一個欄位一項 fields_missing，送簽回同一個代碼與「請先完成欄位」', async () => {
    const e = await evaluateContractSend(await factsOf({ ...READY, rent: null, tenantName: '' }), 'online', NOW);
    const reasons = sendCheckReasons(e).filter((r) => r.code === 'fields_missing');
    expect(reasons.map((r) => r.field)).toEqual(expect.arrayContaining(['承租人姓名', '租金']));
    expect(reasons.every((r) => r.message.endsWith('還沒填'))).toBe(true);
    expect(firstResponse(e)).toMatchObject({ kind: 'refused', status: 400, extra: { code: 'fields_missing' } });
    expect((firstResponse(e) as { message: string }).message).toMatch(/^請先完成欄位：/);
  });

  it('期間重疊：term_overlap，409。租約與包租並存的說明不變，不帶 blocked_by', async () => {
    const facts = await factsOf();
    const e = await evaluateContractSend({ ...facts, termOverlap: { case_kind: 'lease', rule: 'lease_master' } }, 'online', NOW);
    expect(codes(e)).toEqual(['term_overlap']);
    expect(firstResponse(e)).toEqual({ kind: 'refused', status: 409, message: '這個租賃單位在這段期間已經有包租，租約與包租的期間不得並存，請調整期間', extra: { code: 'term_overlap' } });
  });

  it('兩份租約或兩份轉租重疊：說明寫期間與佔著的單位，extra 的 blocked_by 說是哪一邊（#1260、#1605）', async () => {
    const facts = await factsOf();
    const whole = await evaluateContractSend({ ...facts, termOverlap: { ...OVERLAP, case_kind: 'sublease', rule: 'whole_sublet' } }, 'online', NOW);
    expect(codes(whole)).toEqual(['term_overlap']);
    const wholeMessage = '這個物件的整戶在 2026-12-01 到 2027-03-31 已經有轉租，期間不得重疊';
    expect(firstResponse(whole)).toEqual({ kind: 'refused', status: 409, message: wholeMessage, extra: { code: 'term_overlap', blocked_by: 'whole_unit' } });
    expect(sendCheckReasons(whole)).toEqual([{ code: 'term_overlap', message: wholeMessage }]);
    const sublet = await evaluateContractSend({ ...facts, termOverlap: { ...OVERLAP, occupied_by: 'sublet_unit', unit_label: '301', end: null } }, 'online', NOW);
    expect(firstResponse(sublet)).toEqual({ kind: 'refused', status: 409, message: '這個物件的分租單位「301」在 2026-12-01 起已經有租約，期間不得重疊', extra: { code: 'term_overlap', blocked_by: 'sublet_unit' } });
  });

  it('審閱期沒交付：review_not_delivered；紙本不擋', async () => {
    const facts = await factsOf(READY, { deliver: false });
    expect(codes(await evaluateContractSend(facts, 'online', NOW))).toEqual(['review_not_delivered']);
    expect((await evaluateContractSend(facts, 'paper', NOW)).ok).toBe(true);
  });

  it('正式金鑰下範本沒審閱：template_not_reviewed 併入原因清單，送簽回 reasons', async () => {
    vi.stubEnv('DOTTEDSIGN_VERIFY_SIGNERS', '1');
    const e = await evaluateContractSend(await factsOf(), 'online', NOW);
    expect(codes(e)).toContain('template_not_reviewed');
    expect(firstResponse(e)).toMatchObject({ kind: 'reasons', status: 400 });
  });

  it('分流條件有誤：routing_invalid；紙本另列 paper_not_supported', async () => {
    const facts = await factsOf();
    const broken: SendFacts = {
      ...facts,
      contract: { ...facts.contract, fields: { ...facts.contract.fields, routing: { caseKind: 'nonsense' } } } as unknown as Contract,
      inputs: { ...facts.inputs, routing: { ok: false, code: 'invalid_routing', reason: '分流條件不完整' } },
    };
    expect(codes(await evaluateContractSend(broken, 'online', NOW))).toContain('routing_invalid');
    expect(codes(await evaluateContractSend(broken, 'paper', NOW))).toEqual(expect.arrayContaining(['routing_invalid', 'paper_not_supported']));
  });

  it('線上送簽時席位沒有簽署區域：每個席位一項 signature_field_missing，和其他原因一起列；紙本不擋', async () => {
    const facts = await factsOf({ ...READY, rent: null }, { signatureFields: [] });
    const online = await evaluateContractSend(facts, 'online', NOW);
    const missing = sendCheckReasons(online).filter((r) => r.code === 'signature_field_missing');
    expect(missing.map((r) => r.message)).toEqual(['請至少為承租人設定一個簽署區域', '請至少為出租人設定一個簽署區域']);
    expect(codes(online)).toContain('fields_missing');
    expect(codes(await evaluateContractSend(facts, 'paper', NOW))).not.toContain('signature_field_missing');
  });

  it('全部列出，不在第一項就停：說明書、欄位、期間、審閱期一起列，順序就是送簽回應的優先順序', async () => {
    const facts = await factsOf({ ...READY, rent: null }, { deliver: false });
    const e = await evaluateContractSend({ ...facts, disclosurePending: true, termOverlap: OVERLAP }, 'online', NOW);
    expect(codes(e)).toEqual(['disclosure_required', 'fields_missing', 'term_overlap', 'review_not_delivered']);
    expect(firstResponse(e)).toMatchObject({ extra: { code: 'disclosure_required' } });
  });
});

// 還沒選簽署方式（#1137）：第一項是「選簽署方式」，其他只列兩種方式都有的項目。
describe('還沒選簽署方式', () => {
  const keyOf = (r: SendCheckReason) => JSON.stringify([r.code, r.message, r.field ?? null, r.seatRuleId ?? null]);
  const withMethod = (facts: SendFacts, signing_method: 'online' | 'paper' | null): SendFacts => ({ ...facts, contract: { ...facts.contract, signing_method } as Contract });

  /** 五種類型都從資料庫讀一份空白草稿的形狀，再換成該類型的初始欄位與分流事實。期間另設為重疊，確認共同項目不只有欄位。 */
  async function typedFacts(type: (typeof CONTRACT_TYPES)[number]): Promise<SendFacts> {
    const base = await factsOf(READY, { deliver: false, signatureFields: [], signingMethod: null });
    const property = (await inA((tx) => getProperty(tx, base.contract.property_id!)))!;
    const fields = initialFieldsFor(type, { property });
    const contract = { ...base.contract, contract_type: type, fields } as Contract;
    const routing = routingFactsOf(type, (fields as { routing?: unknown }).routing);
    if (!routing.ok) throw new Error(routing.reason);
    return { ...base, contract, termOverlap: OVERLAP, mandateItems: type === 'management' ? [] : undefined, inputs: { routing: { ok: true, contractType: type, facts: routing.facts }, assignments: [] } };
  }

  it.each(CONTRACT_TYPES)('%s：第一項是選簽署方式，其他項目正好是線上與紙本都有的那些', async (type) => {
    const facts = await typedFacts(type);
    const unchosen = sendCheckReasons(await evaluateContractSend(facts, null, NOW));
    const online = sendCheckReasons(await evaluateContractSend(withMethod(facts, 'online'), null, NOW));
    const paper = sendCheckReasons(await evaluateContractSend(withMethod(facts, 'paper'), null, NOW));

    expect(unchosen[0]).toEqual({ code: 'signing_method_required', message: '選簽署方式' });
    const [onlineKeys, paperKeys] = [online.map(keyOf), paper.map(keyOf)];
    const rest = unchosen.slice(1).map(keyOf);
    expect(rest).toEqual(onlineKeys.filter((k) => paperKeys.includes(k)));
    // 比對不是空的：缺欄位與期間重疊兩種方式都有，簽名框只有線上有
    expect(unchosen.map((r) => r.code)).toEqual(expect.arrayContaining(['fields_missing', 'term_overlap']));
    expect(online.map((r) => r.code)).toContain('signature_field_missing');
    expect(unchosen.map((r) => r.code)).not.toContain('signature_field_missing');
    expect([...online, ...paper].map((r) => r.code)).not.toContain('signing_method_required');
  });

  it('只屬於線上的（簽名框、交付日）與只屬於紙本的都不列；資料填齊時只剩選簽署方式', async () => {
    const facts = await factsOf(READY, { deliver: false, signatureFields: [], signingMethod: null });
    expect(codes(await evaluateContractSend(facts, null, NOW))).toEqual(['signing_method_required']);
    expect(codes(await evaluateContractSend(withMethod(facts, 'online'), null, NOW))).toEqual(['signature_field_missing', 'signature_field_missing', 'review_not_delivered']);
    expect((await evaluateContractSend(withMethod(facts, 'paper'), null, NOW)).ok).toBe(true);
  });

  it.each([null, 'online', 'paper'] as const)('請求帶 %s：都擋下，送簽回 400 與 signing_method_required', async (requested) => {
    const e = await evaluateContractSend(await factsOf(READY, { signingMethod: null }), requested, NOW);
    expect(codes(e)).toEqual(['signing_method_required']);
    expect(firstResponse(e)).toEqual({ kind: 'refused', status: 400, message: '請先選簽署方式', extra: { code: 'signing_method_required' } });
  });

  it('沒有帶 signing_method 的合約也是還沒選；檢查結果的 method 是 null', async () => {
    const facts = await factsOf(READY, { signingMethod: null });
    const contract = { ...facts.contract } as Contract;
    delete (contract as { signing_method?: unknown }).signing_method;
    expect(await checkContractSend({ ...facts, contract }, null, NOW)).toMatchObject({ sendable: false, method: null });
  });

  it('不是草稿時只有 not_draft，不列選簽署方式', async () => {
    const facts = await factsOf(READY, { signingMethod: null });
    expect(codes(await evaluateContractSend({ ...facts, contract: { ...facts.contract, status: 'completed' } as Contract }, null, NOW))).toEqual(['not_draft']);
  });

  it('選過之後沒有指定方式時用草稿的選擇，指定時用指定的', async () => {
    const facts = await factsOf(READY, { signingMethod: 'paper' });
    expect((await checkContractSend(facts, null, NOW)).method).toBe('paper');
    expect((await checkContractSend(facts, 'online', NOW)).method).toBe('online');
  });
});

describe('一次檢查產幾份合約 PDF（#1536）', () => {
  // 轉租案件的租賃合約要附現況確認附件，所以附件頁的檢查與簽名框頁碼的檢查都要看 PDF
  const annex = defaultStatusAnnex();
  const ANNEX_FIELDS = { ...READY, routing: { caseKind: 'sublease', brokerMediated: false }, statusAnnex: { ...annex, rows: annex.rows.map((r) => ({ ...r, status: 'normal' as const })) } };
  const slots = (page: number): SignatureField[] => [
    { id: 'b', signer: 'party_b', slot: 'lease.master_lease.party_b', page, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
    { id: 'a', signer: 'party_a', slot: 'lease.master_lease.party_a', page: 1, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  ];
  const countOf = async (facts: SendFacts, method: 'online' | 'paper' | null) => {
    rendered.count = 0;
    rendered.fields = [];
    const evaluation = await evaluateContractSend(facts, method, NOW);
    return { pdfs: rendered.count, codes: codes(evaluation) };
  };

  it('線上、要附件頁、有簽名框：只產一份，附件頁與頁碼兩項檢查都照列', async () => {
    const facts = await factsOf(ANNEX_FIELDS, { signatureFields: slots(99) });
    const online = await countOf(facts, 'online');
    expect(online.pdfs).toBe(1);
    expect(online.codes).toEqual(expect.arrayContaining(['status_annex_signature_missing', 'signature_field_off_page']));
  });

  it('還沒選簽署方式：兩種方式都判斷，也只產一份', async () => {
    expect((await countOf(await factsOf(ANNEX_FIELDS, { signatureFields: slots(1), signingMethod: null }), null)).pdfs).toBe(1);
  });

  it('紙本要附件頁的合約產一份；不必附件頁而且沒有簽名框的合約不產', async () => {
    expect((await countOf(await factsOf(ANNEX_FIELDS, { signatureFields: slots(1) }), 'paper')).pdfs).toBe(1);
    const plain = await factsOf(READY, { signatureFields: [] });
    expect((await countOf(plain, 'online')).pdfs).toBe(0);
    expect((await countOf(await factsOf(), 'paper')).pdfs).toBe(0);
    expect((await countOf(await factsOf(), 'online')).pdfs).toBe(1);
  });

  // #1492 第 10 項：附件頁在第幾頁照送簽要用的簽署方式算。兩種方式印的內容不同（例如紙本多印統一編號的空格），頁碼可能不同
  it.each(['online', 'paper'] as const)('住宅租賃契約 v7（%s）：現況確認附件的頁碼用這一種簽署方式的版面算', async (method) => {
    const v7 = { ...ANNEX_FIELDS, ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }) };
    const facts = await factsOf(v7, { signingMethod: method, signatureFields: slots(0) });
    rendered.methods = [];
    await evaluateContractSend(facts, method, NOW);
    expect(rendered.methods).toEqual([method]);
    if (method === 'paper') return;
    // 線上：框放在線上版面的附件頁就不列，放在別頁就列
    const page = (await contractPreviewPageMap({ ...facts.contract, signing_method: 'online' }, []))!.statusAnnexPage!;
    const missing = async (at: number) => {
      const boxes: SignatureField[] = [...slots(0), { id: 'p', signer: 'practitioner', slot: 'lease.master_lease.practitioner', page: at, x: 0.1, y: 0.5, w: 0.2, h: 0.1 }];
      return codes(await evaluateContractSend({ ...facts, contract: { ...facts.contract, signature_fields: boxes } as Contract }, 'online', NOW)).includes('status_annex_signature_missing');
    };
    expect(await missing(page)).toBe(false);
    expect(await missing(page - 1)).toBe(true);
  });

  // #1336：送簽的 PDF 印完整的收款帳號，算頁數與附件頁位置的這一份也要一樣
  it.each([
    ['線上、只查簽名框頁碼', READY, 'online'],
    ['線上、要附件頁', ANNEX_FIELDS, 'online'],
    ['紙本、要附件頁', ANNEX_FIELDS, 'paper'],
    ['還沒選簽署方式、要附件頁', ANNEX_FIELDS, null],
  ] as const)('%s：只產一份，印 previewContract 的完整帳號', async (_label, fields, method) => {
    const facts = await factsOf(fields, { signingMethod: method });
    const printed = { ...facts.contract, fields: { ...facts.contract.fields, paymentTerms: { rentPayment: 'transfer', transferAccount: '0001-2345-6789' } } } as Contract;
    expect((await countOf({ ...facts, previewContract: printed }, method)).pdfs).toBe(1);
    expect(rendered.fields).toEqual([printed.fields]);
  });
});

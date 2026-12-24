import { describe, expect, it } from 'vitest';
import type { SendCheckReason } from '../contracts/send-check';
import { DEFAULT_TEMPLATE, bindTemplate } from '../clause-library';
import { initialFieldsFor } from '../contract-types';
import { NOTICE_FIELDS_V5, NOTICE_ITEMS } from '../management-notice-fixtures';
import type { Contract } from '../types';
import { checkIsFresh, draftFieldAnchors, draftSendState, localDraftReasons, mergeDraftBlockers } from './send-blockers';

// 草稿續編頁的「送簽前還差」（#1167）：送簽前檢查（send-check）的原因，與畫面即時算的缺項（欄位、簽名框、審閱期）合併成同一份清單。
// 原因相同以送簽前檢查為準、不重複列；有送簽前檢查回的原因就不是「可以送簽」。

const ID = '01HZ0000000000000000ABCDEF';
const lease = (over: Partial<Contract> = {}, f: Record<string, unknown> = {}): Contract =>
  ({
    id: ID,
    property_id: 'PROP1',
    contract_type: 'lease',
    status: 'draft',
    fields: { ...initialFieldsFor('lease', { property: { name: '大安區兩房', address: '台北市大安區某路 1 號', type: 'apartment', size: 20, default_rent: null } as never, routing: { brokerMediated: false } as never }), ...f },
    review_delivered_on: null,
    signing_method: 'online',
    signature_fields: [],
    ...over,
  }) as unknown as Contract;
const reason = (code: string, message: string, field?: string): SendCheckReason => ({ code, message, ...(field ? { field } : {}) }) as SendCheckReason;
const merge = (check: SendCheckReason[] | null, local: SendCheckReason[], contract = lease()) => mergeDraftBlockers({ contract, mandateItems: null, caseId: 'CASE1', check: check ? { reasons: check } : null, local });

describe('mergeDraftBlockers', () => {
  it('送簽前檢查回多項原因：全部列出，每項帶去處', () => {
    const { items } = merge([reason('no_primary_authority', '沒有出租權源'), reason('practitioner_not_assigned', '尚未指派執業人員'), reason('disclosure_required', '請先完成不動產說明書')], []);
    expect(items.map((i) => i.text)).toEqual(['沒有出租權源', '尚未指派執業人員', '請先完成不動產說明書']);
    expect(items.map((i) => [i.href, i.linkLabel, i.owner])).toEqual([
      ['/properties/PROP1', '查看物件', null],
      ['#practitioner-area', '繼續編輯', null],
      ['/cases/CASE1', '前往案件', null],
    ]);
  });

  it('同一個欄位缺項：以送簽前檢查為準，不重複列', () => {
    const { items } = merge([reason('fields_missing', '月租金還沒填', '月租金')], [reason('fields_missing', '月租金還沒填', '月租金'), reason('fields_missing', '押金還沒填', '押金')]);
    expect(items.map((i) => i.text)).toEqual(['月租金還沒填', '押金還沒填']);
  });

  it('委託人聯絡資料：檢查給 mandator_contact_required，畫面算的同一欄位不重複', () => {
    const { items } = merge([reason('mandator_contact_required', '委託人戶籍地址還沒填，請委託人填寫', '委託人戶籍地址')], [reason('fields_missing', '委託人戶籍地址還沒填', '委託人戶籍地址')]);
    expect(items.map((i) => i.text)).toEqual(['委託人戶籍地址還沒填，請委託人填寫']);
  });

  it('審閱期：檢查與畫面各給一項時只列一項，用檢查的說明', () => {
    const { items } = merge([reason('review_not_delivered', '請先記錄交付契約全文的日期')], [reason('review_not_delivered', '還沒記錄交付契約全文的日期')]);
    expect(items.map((i) => i.text)).toEqual(['請先記錄交付契約全文的日期']);
  });

  it('畫面算得出、檢查還沒更新（剛改過）的缺項補在後面', () => {
    const { items } = merge([reason('no_primary_authority', '沒有出租權源')], [reason('signature_field_missing', '承租人還沒有簽名框')]);
    expect(items.map((i) => i.text)).toEqual(['沒有出租權源', '承租人還沒有簽名框']);
    expect(items[1].href).toBe('#signature-area');
  });

  it('同頁的連結只帶錨點；欄位缺項標出欄位', () => {
    const { items, anchors } = merge([reason('fields_missing', '月租金還沒填', '月租金'), reason('review_not_delivered', '請先記錄交付日期')], []);
    expect(items.map((i) => i.href)).toEqual(['#f-rent', '#f-review-delivery']);
    expect([...anchors].sort()).toEqual(['f-rent', 'f-review-delivery']);
  });

  it('檢查失敗（null）：只列畫面算的缺項', () => {
    expect(merge(null, [reason('fields_missing', '租金還沒填', '租金')]).items).toHaveLength(1);
  });

  it('未知的原因碼：顯示說明、不連、找平台營運人員', () => {
    const { items } = merge([reason('future_code', '還沒取得電子通知同意')], []);
    expect(items).toMatchObject([{ text: '還沒取得電子通知同意', href: null, owner: '平台營運人員' }]);
  });
});

describe('mergeDraftBlockers：簽名框每個席位各列一項', () => {
  const two = [reason('signature_field_missing', '承租人還沒有簽名框'), reason('signature_field_missing', '出租人還沒有簽名框')];
  it('檢查失敗時，畫面算的兩個席位都列', () => {
    expect(merge(null, two).items.map((i) => i.text)).toEqual(['承租人還沒有簽名框', '出租人還沒有簽名框']);
  });
  it('檢查列了簽名框：以檢查為準，畫面算的簽名框整類不重複', () => {
    const { items } = merge([reason('signature_field_missing', '請至少為承租人設定一個簽署區域')], two);
    expect(items.map((i) => i.text)).toEqual(['請至少為承租人設定一個簽署區域']);
  });
});

describe('mergeDraftBlockers：欄位旁的標記', () => {
  it('期間重疊只連到起日，不把起日標成沒填', () => {
    const { items, anchors } = merge([reason('term_overlap', '期間重疊')], []);
    expect(items[0].href).toBe('#f-startDate');
    expect(anchors.has('f-startDate')).toBe(false);
  });
  it('委託人自己填的欄位：沒有連結，欄位照舊標記', () => {
    const c = { ...lease(), contract_type: 'management', fields: initialFieldsFor('management', {}) } as unknown as Contract;
    const { items, anchors } = merge([reason('mandator_contact_required', '委託人戶籍地址還沒填，請委託人填寫', '委託人戶籍地址')], [], c);
    expect(items[0].href).toBeNull();
    expect(anchors.has('r-mc-reg')).toBe(true);
  });
});

describe('draftSendState：什麼時候畫面說「可以送簽」', () => {
  const ok = { sendable: true, reasons: [] as SendCheckReason[] };
  it('檢查回可以送簽、畫面沒有缺項、沒有未存檔：可以送簽', () => {
    expect(draftSendState({ items: [], check: ok, fresh: true })).toBe('sendable');
  });
  it('檢查回任何原因：不是可以送簽', () => {
    expect(draftSendState({ items: [], check: { sendable: false, reasons: [reason('future_code', 'x')] }, fresh: true })).toBe('blocked');
  });
  it('畫面有缺項：不是可以送簽，即使檢查說可以', () => {
    const { items } = merge([], [reason('fields_missing', '租金還沒填', '租金')]);
    expect(draftSendState({ items, check: ok, fresh: true })).toBe('blocked');
  });
  it('有未存檔的變更或檢查更新中：還不能說可以送簽', () => {
    expect(draftSendState({ items: [], check: ok, fresh: false })).toBe('pending');
  });
  it('檢查失敗：不說可以送簽', () => {
    expect(draftSendState({ items: [], check: null, fresh: true })).toBe('unknown');
  });
});

describe('localDraftReasons', () => {
  it('必填欄位沒填：fields_missing，一個欄位一項', () => {
    const reasons = localDraftReasons({ contract: lease(), mandateItems: null, method: 'online', pages: null, now: new Date('2027-01-01T00:00:00+08:00') });
    expect(reasons.filter((r) => r.code === 'fields_missing').length).toBeGreaterThan(0);
    expect(reasons.filter((r) => r.code === 'fields_missing').every((r) => r.message === `${r.field}還沒填`)).toBe(true);
  });
  it('線上送簽沒有交付日：review_not_delivered；紙本不列', () => {
    const online = localDraftReasons({ contract: lease(), mandateItems: null, method: 'online', pages: null, now: new Date() });
    expect(online.some((r) => r.code === 'review_not_delivered')).toBe(true);
    const paper = localDraftReasons({ contract: lease(), mandateItems: null, method: 'paper', pages: null, now: new Date() });
    expect(paper.some((r) => r.code.startsWith('review_'))).toBe(false);
  });
  it('委託人還沒選電子通知（#1321）：寫明在等委託人，排在記錄交付日之前；沒有連結，唯讀列標記', () => {
    const fields = { ...NOTICE_FIELDS_V5, managementTerms: { ...NOTICE_FIELDS_V5.managementTerms, electronicNotice: { mandator: { email: true, platform: true } } } };
    const contract = { ...lease(), contract_type: 'management', fields } as unknown as Contract;
    const local = localDraftReasons({ contract, mandateItems: NOTICE_ITEMS, method: 'online', pages: null, now: new Date() });
    const notice = local.findIndex((r) => r.field === '委託人的電子通知同意');
    expect(local[notice]).toEqual({ code: 'mandator_contact_required', message: '委託人還沒選是否同意以電子方式收受通知，正在等委託人選擇', field: '委託人的電子通知同意' });
    expect(notice).toBeLessThan(local.findIndex((r) => r.code === 'review_not_delivered'));
    const { items, anchors } = mergeDraftBlockers({ contract, mandateItems: NOTICE_ITEMS, caseId: 'CASE1', check: null, local });
    const item = items.find((i) => i.text.startsWith('委託人還沒選'))!;
    expect([item.href, item.owner]).toEqual([null, null]);
    expect(anchors.has('r-mc-notice')).toBe(true);
  });
  it('住宅租賃 v6 的草稿：押金超過二個月租金、租期少於三十日時列為缺項（#1335）；剛好二個月與三十日不列', () => {
    const filled = { landlordName: '王大明', landlordEmail: 'owner@example.com', tenantName: '李小姐', tenantEmail: 'lee@example.com', rent: 30000, startDate: '2027-02-01' };
    const fieldsOf = (over: Record<string, unknown>) =>
      localDraftReasons({ contract: lease({}, { ...filled, ...over, ...bindTemplate([], { template: DEFAULT_TEMPLATE }) }), mandateItems: null, method: 'paper', pages: null, now: new Date() })
        .filter((r) => r.code === 'fields_missing')
        .map((r) => r.field);
    expect(fieldsOf({ deposit: 90000, endDate: '2027-02-20' })).toEqual(['租期（不得少於三十日）', '押金（最高不得超過二個月租金）']);
    expect(fieldsOf({ deposit: 60000, endDate: '2027-03-02' })).toEqual([]);
  });
  it('席位沒有簽名框：signature_field_missing', () => {
    const reasons = localDraftReasons({ contract: lease({}, { routing: undefined }), mandateItems: null, method: 'online', pages: null, now: new Date() });
    expect(reasons.filter((r) => r.code === 'signature_field_missing').map((r) => r.message)).toEqual(expect.arrayContaining([expect.stringMatching(/還沒有簽名框$/)]));
  });
});

// 欄位旁的標記（#1281）：檢查結果不是最新時，只採畫面即時算的缺項；清單照舊以檢查為準。
describe('draftFieldAnchors', () => {
  const staleCheck = { reasons: [reason('fields_missing', '承租人 Email還沒填', '承租人 Email')] };
  const input = (contract: Contract, fresh: boolean) => ({
    contract,
    mandateItems: null,
    caseId: 'CASE1',
    check: staleCheck,
    local: localDraftReasons({ contract, mandateItems: null, method: 'online', pages: null, now: new Date('2026-12-21T12:00:00+08:00') }),
    fresh,
  });
  const fixed = lease({}, { tenantName: '陳小姐', tenantEmail: 'chen@example.com' });
  const broken = lease({}, { tenantName: '陳小姐', tenantEmail: 'chen-at-example' });

  it('檢查結果過期而畫面的值已正確：欄位旁不標，清單仍列檢查的項目', () => {
    expect(draftFieldAnchors(input(fixed, false)).has('f-tenantEmail')).toBe(false);
    const list = mergeDraftBlockers({ contract: fixed, mandateItems: null, caseId: 'CASE1', check: staleCheck, local: input(fixed, false).local });
    expect(list.items.map((i) => i.text)).toContain('承租人 Email還沒填');
  });

  it('檢查結果過期，畫面算出仍然不對：欄位旁標出', () => {
    expect(draftFieldAnchors(input(broken, false)).has('f-tenantEmail')).toBe(true);
  });

  it('檢查結果是最新的：照檢查的結果標', () => {
    expect(draftFieldAnchors(input(fixed, true)).has('f-tenantEmail')).toBe(true);
  });
});

describe('承租人 Email 格式不對：草稿目前沒有承租人 Email（#1281）', () => {
  const now = new Date('2026-12-21T12:00:00+08:00');
  const bad = lease({}, { tenantName: '陳小姐', tenantEmail: 'chen a@example.com' });
  const good = lease({}, { tenantName: '陳小姐', tenantEmail: 'chen@example.com' });
  const localOf = (contract: Contract) => localDraftReasons({ contract, mandateItems: null, method: 'online', pages: null, now });

  it('畫面即時算的缺項把它當成缺，和空白相同的項目', () => {
    expect(localOf(bad).map((r) => r.message)).toContain('承租人 Email還沒填');
    expect(localOf(good).map((r) => r.message)).not.toContain('承租人 Email還沒填');
  });

  it('檢查結果還是舊的（回可以送簽、沒有原因）的空檔，畫面不說可以送簽', () => {
    const list = mergeDraftBlockers({ contract: bad, mandateItems: null, caseId: 'CASE1', check: { reasons: [] }, local: localOf(bad) });
    expect(draftSendState({ items: list.items, check: { sendable: true, reasons: [] }, fresh: false })).toBe('blocked');
    expect(draftSendState({ items: list.items, check: { sendable: true, reasons: [] }, fresh: true })).toBe('blocked');
  });
});

describe('draftFieldAnchors：承租人 Email 格式不對', () => {
  it('送簽前的檢查規則放行、但不會存進草稿的值（含空白），欄位旁也標出', () => {
    const contract = lease({}, { tenantName: '陳小姐', tenantEmail: 'chen a@example.com' });
    const local = localDraftReasons({ contract, mandateItems: null, method: 'online', pages: null, now: new Date('2026-12-21T12:00:00+08:00') });
    expect(draftFieldAnchors({ contract, mandateItems: null, caseId: 'CASE1', check: null, local, fresh: true }).has('f-tenantEmail')).toBe(true);
  });
  it('說明書鎖定時承租人不在表單上，不標', () => {
    const contract = lease({}, { tenantName: '陳小姐', tenantEmail: 'chen a@example.com' });
    expect(draftFieldAnchors({ contract, mandateItems: null, caseId: 'CASE1', check: null, local: [], fresh: true, tenantLock: 'signing' }).has('f-tenantEmail')).toBe(false);
  });
});

describe('checkIsFresh：執業人員的指派（#1282）', () => {
  const base = { checkedVersion: 3, checkVersion: 3, methodBusy: false, save: { kind: 'saved' }, assign: { kind: 'saved' } };
  it('欄位與指派都存好、檢查跟上：最新', () => {
    expect(checkIsFresh(base)).toBe(true);
    expect(checkIsFresh({ ...base, assign: { kind: 'idle' } })).toBe(true);
  });
  it.each(['saving', 'error', 'incomplete', 'reread_failed'])('指派是 %s：不是最新，畫面不得說可以送簽', (kind) => {
    expect(checkIsFresh({ ...base, assign: { kind } })).toBe(false);
    expect(draftSendState({ items: [], check: { sendable: true, reasons: [] }, fresh: checkIsFresh({ ...base, assign: { kind } }) })).toBe('pending');
  });
  it('欄位還沒存好或檢查還沒跟上：照舊不是最新', () => {
    expect(checkIsFresh({ ...base, save: { kind: 'dirty' } })).toBe(false);
    expect(checkIsFresh({ ...base, checkedVersion: 2 })).toBe(false);
    expect(checkIsFresh({ ...base, methodBusy: true })).toBe(false);
  });
});

// 簽署方式的三種狀態（#1137）。選了之後檢查要等存檔完成才更新，這段空檔的清單也必須是新選擇的。
describe('簽署方式：還沒選、線上、紙本', () => {
  const now = new Date('2026-12-21T12:00:00+08:00');
  const REQUIRED = reason('signing_method_required', '選簽署方式');
  const listOf = (method: 'online' | 'paper' | null, check: SendCheckReason[] | null) => {
    const contract = lease({ signing_method: method }, { routing: undefined });
    const local = localDraftReasons({ contract, mandateItems: null, method, pages: null, now });
    return merge(check, local, contract).items;
  };
  const codesOf = (items: { code: string }[]) => [...new Set(items.map((i) => i.code))];

  it('還沒選：第一項是選簽署方式，連到簽署區；不列簽名框與交付日', () => {
    for (const check of [null, [REQUIRED, reason('term_overlap', '期間重疊')]]) {
      const items = listOf(null, check);
      expect(items[0]).toMatchObject({ code: 'signing_method_required', text: '選簽署方式', href: '#signature-area', owner: null });
      expect(items.filter((i) => i.code === 'signing_method_required')).toHaveLength(1);
      expect(codesOf(items)).toContain('fields_missing');
      expect(codesOf(items)).not.toContain('signature_field_missing');
      expect(codesOf(items)).not.toContain('review_not_delivered');
    }
  });

  it('剛選線上，檢查還是還沒選時的結果：選簽署方式消失，簽名框與交付日立刻出現，兩種方式都有的留著', () => {
    const codes = codesOf(listOf('online', [REQUIRED, reason('term_overlap', '期間重疊')]));
    expect(codes).not.toContain('signing_method_required');
    expect(codes).toEqual(expect.arrayContaining(['term_overlap', 'signature_field_missing', 'review_not_delivered']));
  });

  it('從線上改選紙本，檢查還是線上的結果：只屬於線上的項目立刻消失', () => {
    const online = [
      reason('signature_field_missing', '請至少為承租人設定一個簽署區域'),
      reason('status_annex_signature_missing', '附件頁還沒有簽名框'),
      reason('review_period_open', '審閱期還沒滿'),
      reason('proxy_owner_online_sign_unavailable', '代辦帳號不能線上簽署'),
      reason('term_overlap', '期間重疊'),
    ];
    const codes = codesOf(listOf('paper', online));
    expect(codes).toContain('term_overlap');
    for (const r of online.slice(0, 4)) expect(codes).not.toContain(r.code);
  });

  it('從紙本改選線上，檢查還是紙本的結果：只屬於紙本的項目立刻消失', () => {
    const codes = codesOf(listOf('online', [reason('paper_not_supported', '不支援紙本簽署'), reason('paper_no_counterparty', '沒有需要確認的對方'), reason('term_overlap', '期間重疊')]));
    expect(codes).toContain('term_overlap');
    expect(codes).not.toContain('paper_not_supported');
    expect(codes).not.toContain('paper_no_counterparty');
  });

  it('檢查的方式和目前的選擇相同：檢查說的原因全部照列，不過濾（#1137）', () => {
    const online = [reason('signature_field_missing', '請至少為承租人設定一個簽署區域'), reason('review_period_open', '審閱期還沒滿'), reason('term_overlap', '期間重疊')];
    const items = (method: 'online' | 'paper' | null, checked: 'online' | 'paper' | null, reasons: SendCheckReason[]) => {
      const contract = lease({ signing_method: method }, { routing: undefined });
      return mergeDraftBlockers({ contract, mandateItems: null, caseId: 'CASE1', check: { method: checked, reasons }, local: [] }).items;
    };
    expect(codesOf(items('online', 'online', online))).toEqual(['signature_field_missing', 'review_period_open', 'term_overlap']);
    // 紙本的檢查本來就不會列線上才有的項目；萬一列了，方式相同就是檢查的判斷，畫面不改它
    expect(codesOf(items('paper', 'paper', online))).toEqual(['signature_field_missing', 'review_period_open', 'term_overlap']);
    // 方式不同才過濾
    expect(codesOf(items('paper', 'online', online))).toEqual(['term_overlap']);
    expect(codesOf(items('online', 'paper', [reason('paper_not_supported', '不支援紙本簽署'), reason('term_overlap', '期間重疊')]))).toEqual(['term_overlap']);
    expect(codesOf(items('paper', null, [REQUIRED, reason('term_overlap', '期間重疊')]))).toEqual(['term_overlap']);
    expect(codesOf(items(null, null, [REQUIRED, reason('term_overlap', '期間重疊')]))).toEqual(['signing_method_required', 'term_overlap']);
  });

  it('只剩選簽署方式一項：不說可以送簽', () => {
    expect(draftSendState({ items: merge([REQUIRED], [], lease({ signing_method: null })).items, check: { sendable: false, reasons: [REQUIRED] }, fresh: true })).toBe('blocked');
  });
});

describe('委託管理範本 v5 的新規則（#1313）：地號與選「已記載」的內容', () => {
  const managementV5 = (units: Record<string, unknown>, layoutNote: string): Contract => {
    const annex = NOTICE_FIELDS_V5.statusAnnex!;
    const statusAnnex = { ...annex, rows: annex.rows.map((row) => (row.id === 'layout' ? { ...row, note: layoutNote } : row)) };
    return { ...lease(), contract_type: 'management', fields: { ...NOTICE_FIELDS_V5, units: { ...NOTICE_FIELDS_V5.units, ...units }, statusAnnex } } as unknown as Contract;
  };
  const local = (contract: Contract) => localDraftReasons({ contract, mandateItems: NOTICE_ITEMS, method: 'paper', pages: null, now: new Date('2027-01-01T00:00:00+08:00') });
  const LOT = '信義小宅的基地坐落地號';
  const LAYOUT = '現況確認書「建物型態與現況格局」選了「已記載」，請填寫內容';

  it('缺地號：列出缺項，連結的錨點指向該欄位', () => {
    const contract = managementV5({ '7': { ...NOTICE_FIELDS_V5.units?.['7'], lotNo: '' } }, '三房兩廳');
    const reasons = local(contract).filter((r) => r.code === 'fields_missing');
    expect(reasons.map((r) => r.field)).toEqual([LOT]);
    const { items, anchors } = mergeDraftBlockers({ contract, mandateItems: NOTICE_ITEMS, caseId: 'CASE1', check: null, local: reasons });
    expect(items.map((i) => i.text)).toEqual([`${LOT}還沒填`]);
    expect(items[0].href).toMatch(/^#f-/);
    expect(anchors.has(items[0].href!.slice(1))).toBe(true);
  });

  it('選「已記載」而內容空白：列出是哪一項', () => {
    const reasons = local(managementV5({}, ''));
    expect(reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field)).toEqual([LAYOUT]);
  });

  it('地號與內容都補齊：沒有這兩項缺項', () => {
    expect(local(managementV5({}, '三房兩廳')).filter((r) => r.code === 'fields_missing')).toEqual([]);
  });
});

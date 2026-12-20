import { describe, expect, it } from 'vitest';
import type { Contract } from '../types';
import { draftSendPlan } from './send-plan';

// 草稿的送簽前判斷（#945）：還差哪些項目，與送簽確認視窗要列的簽署順序。純函式，和送簽 API 用同一組檢查函式。

const NOW = new Date('2026-12-20T04:00:00.000Z');

const fields = {
  landlordName: '陳大明',
  landlordEmail: 'a@example.com',
  tenantName: '林小華',
  tenantEmail: 'b@example.com',
  propertyName: '大安區溫馨兩房',
  propertyAddress: '台北市大安區某路 1 號',
  propertyType: 'apartment',
  propertySize: 20,
  rent: 25000,
  deposit: 50000,
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  payDay: 5,
  extra: '',
  templateVersion: 6,
};

function lease(over: Partial<Contract> = {}, f: Record<string, unknown> = {}): Contract {
  return {
    id: '01HZ00000000000000ABCDEF00',
    property_id: null,
    status: 'draft',
    signature_fields: [
      { id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 },
      { id: 'b', signer: 'party_b', page: 0, x: 0.1, y: 0.2, w: 0.2, h: 0.05 },
    ],
    declined_reason: null,
    derived_from: null,
    review_delivered_on: '2026-12-10',
    review_delivered_at: null,
    created_at: '2026-12-01T02:00:00.000Z',
    updated_at: null,
    contract_type: 'lease',
    fields: { ...fields, ...f },
    ...over,
  } as Contract;
}

describe('draftSendPlan', () => {
  it('不是草稿沒有送簽前判斷', () => {
    expect(draftSendPlan({ contract: lease({ status: 'awaiting_tenant' }), mandateItems: null, now: NOW })).toBeNull();
  });

  it('填齊且可簽日已到：沒有缺項；簽署順序依規則表，姓名取合約欄位（承租人先簽，出租人後簽）', () => {
    const plan = draftSendPlan({ contract: lease(), mandateItems: null, now: NOW })!;
    expect(plan.blockers).toEqual([]);
    expect(plan.signers.map((s) => [s.order, s.role, s.name])).toEqual([
      [1, '承租人', '林小華'],
      [2, '出租人', '陳大明'],
    ]);
  });

  it('欄位沒填齊：列出缺的欄位，一項一條', () => {
    const plan = draftSendPlan({ contract: lease({}, { tenantName: '', rent: null }), mandateItems: null, now: NOW })!;
    expect(plan.blockers.length).toBeGreaterThanOrEqual(2);
    expect(plan.blockers.join('|')).toContain('租金還沒填');
  });

  it('還沒記錄交付日，或交付後還沒滿三個曆日：列為還差一項，並寫出可簽日', () => {
    const notDelivered = draftSendPlan({ contract: lease({ review_delivered_on: null }), mandateItems: null, now: NOW })!;
    expect(notDelivered.blockers.some((b) => b.includes('交付'))).toBe(true);
    const open = draftSendPlan({ contract: lease({ review_delivered_on: '2026-12-19' }), mandateItems: null, now: NOW })!;
    expect(open.blockers.some((b) => b.includes('2026-12-23'))).toBe(true);
  });

  it('欄位形狀壞掉時當成沒填完，不讓整頁壞掉', () => {
    const broken = lease({ contract_type: 'management' } as Partial<Contract>, {});
    expect(() => draftSendPlan({ contract: broken, mandateItems: null, now: NOW })).not.toThrow();
  });

  describe('缺項的「繼續編輯」連結（#949）', () => {
    it('每個缺項有一個連結，帶到草稿續編頁對應的欄位', () => {
      const plan = draftSendPlan({ contract: lease({}, { rent: null }), mandateItems: null, now: NOW })!;
      const index = plan.blockers.findIndex((b) => b === '租金還沒填');
      expect(plan.links![index]).toBe('/contracts/01HZ00000000000000ABCDEF00/edit#f-rent');
      expect(plan.links!).toHaveLength(plan.blockers.length);
    });

    it('審閱期的缺項帶到記錄交付日的欄位', () => {
      const plan = draftSendPlan({ contract: lease({ review_delivered_on: null }), mandateItems: null, now: NOW })!;
      expect(plan.links!).toEqual(['/contracts/01HZ00000000000000ABCDEF00/edit#f-review-delivery']);
    });

    it('找不到對應欄位的缺項，連結帶到續編頁頂端，不帶錨點', () => {
      const plan = draftSendPlan({ contract: lease({}, { propertyAddress: '' }), mandateItems: null, now: NOW })!;
      expect(plan.links!.every((l) => l === null || l.startsWith('/contracts/01HZ00000000000000ABCDEF00/edit'))).toBe(true);
    });

    it('包租契約書附件的缺項連到附件頁', () => {
      const contract = lease({ contract_type: 'master_lease' as never }, { templateId: 'master-lease-agreement', templateVersion: 4, contractDate: '' });
      const plan = draftSendPlan({ contract, mandateItems: null, now: NOW })!;
      const annex = plan.blockers.findIndex((b) => b.startsWith('現況確認書第'));
      expect(annex).toBeGreaterThanOrEqual(0);
      expect(plan.links![annex]).toBe('/contracts/01HZ00000000000000ABCDEF00/attachments/condition');
    });
  });

  describe('簽名框缺項（#950）', () => {
    it('沒有簽名框：每位簽署人一條缺項，連結帶到簽署區', () => {
      const plan = draftSendPlan({ contract: lease({ signature_fields: [] }), mandateItems: null, now: NOW })!;
      expect(plan.blockers).toEqual(['承租人還沒有簽名框', '出租人還沒有簽名框']);
      expect(plan.links).toEqual(['/contracts/01HZ00000000000000ABCDEF00/edit#signature-area', '/contracts/01HZ00000000000000ABCDEF00/edit#signature-area']);
    });

    it('簽名框缺項排在欄位缺項之後、審閱期之前', () => {
      const plan = draftSendPlan({ contract: lease({ signature_fields: [], review_delivered_on: null }, { rent: null }), mandateItems: null, now: NOW })!;
      expect(plan.blockers.slice(0, 3)).toEqual(['租金還沒填', '承租人還沒有簽名框', '出租人還沒有簽名框']);
      expect(plan.blockers.at(-1)).toContain('交付');
    });
  });

  describe('簽署方式與現況確認附件頁的簽名框（#951）', () => {
    const base = '/contracts/01HZ00000000000000ABCDEF00';
    const box = (signer: string, id: string, page = 0) => ({ id, signer, page, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
    const sublease = (over: Partial<Contract> = {}) =>
      lease({ contract_type: 'sublease' as never, signature_fields: [box('party_a', 'a'), box('party_b', 'b'), box('practitioner', 'p')] as never, ...over }, { routing: { caseKind: 'sublease', brokerMediated: false } });

    it('沒設定簽署方式是線上；草稿設為紙本時 method 是 paper，確認視窗據此寫列印簽章', () => {
      expect(draftSendPlan({ contract: lease(), mandateItems: null, now: NOW })!.method).toBe('online');
      expect(draftSendPlan({ contract: lease({ signing_method: 'paper' } as never), mandateItems: null, now: NOW })!.method).toBe('paper');
    });

    it('紙本不擋審閱期、不需要簽名框（和送簽 API 一致）', () => {
      const plan = draftSendPlan({ contract: lease({ signing_method: 'paper', signature_fields: [], review_delivered_on: null } as never), mandateItems: null, now: NOW })!;
      expect(plan.blockers).toEqual([]);
    });

    it('傳入頁面地圖時，附件頁缺簽名框列為缺項，連結帶到簽署區（預覽就在那裡）', () => {
      const plan = draftSendPlan({ contract: sublease(), mandateItems: null, now: NOW, pages: { statusAnnexPage: 3 } })!;
      const i = plan.blockers.findIndex((b) => b.includes('現況確認') && b.includes('簽名框'));
      expect(i).toBeGreaterThanOrEqual(0);
      expect(plan.links![i]).toBe(`${base}/edit#signature-area`);
    });

    it('附件頁也有框就沒有這一項', () => {
      const withAnnex = sublease({ signature_fields: [box('party_a', 'a'), box('party_b', 'b'), box('practitioner', 'p'), box('practitioner', 'q', 3), box('party_a', 'r', 3), box('party_b', 's', 3)] as never });
      const plan = draftSendPlan({ contract: withAnnex, mandateItems: null, now: NOW, pages: { statusAnnexPage: 3 } })!;
      expect(plan.blockers.filter((b) => b.includes('簽名框'))).toEqual([]);
    });
  });
});

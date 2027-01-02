import { describe, expect, it } from 'vitest';
import type { SendCheckReason } from '../contracts/send-check';
import type { Contract } from '../types';
import { missingFieldsForSendOf } from '../contract-types';
import { NOTICE_FIELDS_V5, NOTICE_ITEMS } from '../management-notice-fixtures';
import { draftSendPlan } from './send-plan';

// 草稿的送簽前判斷（#945、#1116）：還差哪些項目，與送簽確認視窗要列的簽署順序。
// 還差的項目是送簽前檢查（lib/contracts/send-check）的原因，判斷本身的測試在 send-check.test.ts 與送簽前檢查 API 的 route 測試；
// 這裡測原因怎麼換成畫面的一條一條、各連到哪裡。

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
    signing_method: 'online',
    created_at: '2026-12-01T02:00:00.000Z',
    updated_at: null,
    contract_type: 'lease',
    fields: { ...fields, ...f },
    ...over,
  } as Contract;
}

const ID = '01HZ00000000000000ABCDEF00';
const base = `/contracts/${ID}`;
const ready = { reasons: [], caseId: 'CASE1' };
const blocked = (...reasons: SendCheckReason[]) => ({ reasons, caseId: 'CASE1' });

describe('draftSendPlan', () => {
  it('不是草稿沒有送簽前判斷', () => {
    expect(draftSendPlan({ contract: lease({ status: 'awaiting_tenant' }), mandateItems: null, check: ready })).toBeNull();
  });

  it('送簽前檢查沒有原因：沒有缺項；簽署順序依規則表，姓名取合約欄位（承租人先簽，出租人後簽）', () => {
    const plan = draftSendPlan({ contract: lease(), mandateItems: null, check: ready })!;
    expect(plan.blockers).toEqual([]);
    expect(plan.signers.map((s) => [s.order, s.role, s.name])).toEqual([
      [1, '承租人', '林小華'],
      [2, '出租人', '陳大明'],
    ]);
  });

  it('缺項就是送簽前檢查的原因，一項一條，順序不變', () => {
    const plan = draftSendPlan({
      contract: lease(),
      mandateItems: null,
      check: blocked({ code: 'fields_missing', message: '租金還沒填', field: '租金' }, { code: 'practitioner_not_assigned', message: '尚未指派執業人員' }, { code: 'review_not_delivered', message: '請先記錄交付契約全文的日期' }),
    })!;
    expect(plan.blockers).toEqual(['租金還沒填', '尚未指派執業人員', '請先記錄交付契約全文的日期']);
    expect(plan.links).toHaveLength(3);
    expect(plan.linkLabels).toHaveLength(3);
  });

  it('method 照草稿的選擇：線上、紙本，還沒選是 null（#1137）。確認視窗據此寫簽署方式', () => {
    const methodOf = (over: Partial<Contract>) => draftSendPlan({ contract: lease(over), mandateItems: null, check: ready })!.method;
    expect(methodOf({ signing_method: 'online' })).toBe('online');
    expect(methodOf({ signing_method: 'paper' })).toBe('paper');
    expect(methodOf({ signing_method: null })).toBeNull();
    expect(methodOf({ signing_method: undefined })).toBeNull();
  });

  it('欄位形狀壞掉時不讓整頁壞掉', () => {
    const broken = lease({ contract_type: 'management' } as Partial<Contract>, {});
    expect(() => draftSendPlan({ contract: broken, mandateItems: null, check: blocked({ code: 'fields_missing', message: '合約欄位還沒填', field: '合約欄位' }) })).not.toThrow();
  });

  describe('每一項連到哪裡（#949、#1116）：有對應位置的才連', () => {
    const one = (reason: SendCheckReason, contract = lease()) => {
      const plan = draftSendPlan({ contract, mandateItems: null, check: blocked(reason) })!;
      return { href: plan.links![0], label: plan.linkLabels![0] };
    };

    it('缺的欄位：連到草稿續編頁對應的欄位', () => {
      expect(one({ code: 'fields_missing', message: '租金還沒填', field: '租金' })).toEqual({ href: `${base}/edit#f-rent`, label: '繼續編輯' });
    });

    it('找不到對應欄位：連到續編頁頂端，不帶錨點', () => {
      expect(one({ code: 'fields_missing', message: '不存在的欄位還沒填', field: '不存在的欄位' }).href).toBe(`${base}/edit`);
    });

    it('包租契約書附件的缺項連到附件頁', () => {
      const contract = lease({ contract_type: 'master_lease' as never }, { templateId: 'master-lease-agreement', templateVersion: 4 });
      expect(one({ code: 'fields_missing', message: '現況確認書第 1 項還沒填', field: '現況確認書第 1 項' }, contract).href).toBe(`${base}/attachments/condition`);
    });

    it('簽署區域與附件頁的簽名框：連到簽署區', () => {
      expect(one({ code: 'signature_field_missing', message: '請至少為承租人設定一個簽署區域' }).href).toBe(`${base}/edit#signature-area`);
      expect(one({ code: 'status_annex_signature_missing', message: '現況確認附件頁沒有簽名框' }).href).toBe(`${base}/edit#signature-area`);
      // 存著的舊框落在不存在的頁上、或簽署人不是這份合約的席位（#1521）
      expect(one({ code: 'signature_field_off_page', message: '承租人的簽名框在第 4 頁，合約只有 3 頁，請刪除或重新放置這個簽名框' }).href).toBe(`${base}/edit#signature-area`);
      expect(one({ code: 'signature_field_unknown_seat', message: '第 1 頁執業人員的簽名框不是這份合約的簽署席位，請刪除或重新放置這個簽名框' }).href).toBe(`${base}/edit#signature-area`);
    });

    it('還沒選簽署方式：連到草稿續編頁的簽署區（#1137）', () => {
      const plan = draftSendPlan({ contract: lease({ signing_method: null }), mandateItems: null, check: blocked({ code: 'signing_method_required', message: '選簽署方式' }) })!;
      expect(plan).toMatchObject({ blockers: ['選簽署方式'], links: [`${base}/edit#signature-area`], linkLabels: ['繼續編輯'], owners: [null] });
    });

    it('審閱期：連到記錄交付日的欄位', () => {
      expect(one({ code: 'review_not_delivered', message: '請先記錄交付契約全文的日期' }).href).toBe(`${base}/edit#f-review-delivery`);
      expect(one({ code: 'review_period_open', message: '可簽日是 2026-12-23' }).href).toBe(`${base}/edit#f-review-delivery`);
    });

    it('期間重疊：連到租期起日', () => {
      expect(one({ code: 'term_overlap', message: '期間重疊' }).href).toBe(`${base}/edit#f-startDate`);
    });

    it('出租權源與物件核對：連到物件頁', () => {
      const contract = lease({ property_id: 'PROP1' } as Partial<Contract>);
      expect(one({ code: 'property_not_verified', message: '物件尚未通過平台的文件核對' }, contract)).toEqual({ href: '/properties/PROP1', label: '查看物件' });
      expect(one({ code: 'primary_authority_lapsed', message: '出租權源已失效' }, contract).href).toBe('/properties/PROP1');
    });

    it('不動產說明書與附件二：連到案件頁', () => {
      expect(one({ code: 'disclosure_required', message: '請先完成不動產說明書的簽署' })).toEqual({ href: '/cases/CASE1', label: '前往案件' });
      expect(one({ code: 'consent_not_sendable', message: '上一份附件二還在簽署中，請先撤回' }).href).toBe('/cases/CASE1');
    });

    it('出租人離開組織：連到案件頁，放棄案件在那裡（#1783）', () => {
      expect(one({ code: 'lessor_left', message: '出租人已經不是組織成員' })).toEqual({ href: '/cases/CASE1', label: '前往案件' });
    });

    it('缺指派或指派對不上：連到草稿的執業人員簽章區（#1282）', () => {
      for (const code of ['practitioner_not_assigned', 'entity_not_selected', 'practitioner_not_found', 'party_signer_not_assigned', 'party_signer_mismatch']) {
        expect(one({ code, message: '尚未指派' } as SendCheckReason)).toEqual({ href: `${base}/edit#practitioner-area`, label: '繼續編輯' });
      }
    });

    it('畫面上沒有業者能補的位置：不連（執業人員資格、委託人自己填的聯絡資料、共有人同意）', () => {
      expect(one({ code: 'credential_not_signable', message: '證書已過期' })).toEqual({ href: null, label: null });
      expect(one({ code: 'mandator_contact_required', message: '委託人戶籍地址還沒填，請委託人填寫', field: '委託人戶籍地址' }).href).toBeNull();
      expect(one({ code: 'co_owner_consent_below_threshold', message: '共有人同意未達門檻' }).href).toBeNull();
    });
  });

  describe('沒有去處的項目寫明找誰處理（#1167）', () => {
    const ownerOf = (reason: SendCheckReason) => draftSendPlan({ contract: lease(), mandateItems: null, check: blocked(reason) })!.owners![0];

    it('執業人員的資格與指派：找執業人員或所屬組織的管理者', () => {
      expect(ownerOf({ code: 'credential_not_signable', message: '證書已過期' })).toBe('執業人員或所屬組織的管理者');
    });

    it('共有人同意：找屋主與共有人', () => {
      expect(ownerOf({ code: 'co_owner_consent_below_threshold', message: '共有人同意未達門檻' })).toBe('屋主與共有人');
    });

    it('委託人自己填的資料：訊息已寫請委託人填寫，不重複', () => {
      expect(ownerOf({ code: 'mandator_contact_required', message: '委託人戶籍地址還沒填，請委託人填寫', field: '委託人戶籍地址' })).toBeNull();
    });

    it.each(['owner_name_missing', 'owner_name_masked', 'owner_name_mismatch'] as const)('屋主的契約姓名（%s）：訊息已寫明誰能處理，不另加一句（#1286）', (code) => {
      expect(ownerOf({ code, message: '「大安一號」核對過的屋主姓名「林○華」含遮罩字元' })).toBeNull();
    });

    it('有連結的項目不另寫找誰', () => {
      expect(ownerOf({ code: 'fields_missing', message: '租金還沒填', field: '租金' })).toBeNull();
    });

    it('未知的原因碼（例如 #1120 合併後才有的）：顯示送簽前檢查的說明、不連，找平台營運人員', () => {
      const plan = draftSendPlan({ contract: lease(), mandateItems: null, check: blocked({ code: 'future_code' as never, message: '還沒取得電子通知同意' }) })!;
      expect(plan.blockers).toEqual(['還沒取得電子通知同意']);
      expect(plan.links).toEqual([null]);
      expect(plan.owners).toEqual(['平台營運人員']);
    });

    it('代辦帳號不能線上簽署：連到簽署區改成紙本', () => {
      const plan = draftSendPlan({ contract: lease(), mandateItems: null, check: blocked({ code: 'proxy_owner_online_sign_unavailable', message: '代辦帳號不能線上簽署' }) })!;
      expect(plan.links![0]).toBe(`${base}/edit#signature-area`);
    });
  });
});

describe('文件頁的送簽前還差：委託管理範本 v5 的新規則（#1313）', () => {
  // 缺項標籤與送簽 API 同一個函式算出，文件頁（send-check 的原因）原樣列出
  const planOf = (units: Record<string, unknown>, layoutNote: string) => {
    const annex = NOTICE_FIELDS_V5.statusAnnex!;
    const statusAnnex = { ...annex, rows: annex.rows.map((row) => (row.id === 'layout' ? { ...row, note: layoutNote } : row)) };
    const contract = lease({ contract_type: 'management' as never }, { ...NOTICE_FIELDS_V5, units: { ...NOTICE_FIELDS_V5.units, ...units }, statusAnnex });
    const reasons = missingFieldsForSendOf(contract, { mandateItems: [...NOTICE_ITEMS] }).map((field) => ({ code: 'fields_missing' as const, message: `${field}還沒填`, field }));
    return draftSendPlan({ contract, mandateItems: NOTICE_ITEMS, check: blocked(...reasons) })!;
  };

  it('缺地號：列出缺項，連到續編頁', () => {
    const plan = planOf({ '7': { ...NOTICE_FIELDS_V5.units?.['7'], lotNo: '' } }, '三房兩廳');
    expect(plan.blockers).toEqual(['信義小宅的基地坐落地號還沒填']);
    expect(plan.links![0]).toContain(`${base}/edit`);
  });

  it('選「已記載」而內容空白：列出是哪一項', () => {
    const plan = planOf({}, '');
    expect(plan.blockers.join('|')).toContain('現況確認書「建物型態與現況格局」選了「已記載」，請填寫內容');
    expect(plan.blockers).toHaveLength(1);
  });
});

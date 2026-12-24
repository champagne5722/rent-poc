import { describe, expect, it } from 'vitest';
import { contractTypeDefinition, initialFieldsFor } from './index';
import { NOTICE_FIELDS, NOTICE_ITEMS } from '../management-notice-fixtures';
import type { ManagementContractFields } from '../types';

// 委託管理合約的欄位檢核（MIL-238）：wizard 的檢核不因公告欄位而變，送簽前的檢核加上公告的必填欄位。

const definition = contractTypeDefinition('management');

/** 剛建立的 v3 草稿，兩方當事人與期間、報酬填好。 */
function draftV3(): ManagementContractFields {
  return {
    ...(initialFieldsFor('management', {}) as ManagementContractFields),
    mandatorName: '陳屋主',
    mandatorEmail: 'owner@example.com',
    mandataryName: '王建國',
    mandataryEmail: 'wang@beichen.example.com',
    termStart: '2027-01-01',
    termEnd: '2027-12-31',
    feeMode: 'monthly_fixed',
    feeValue: 3000,
  };
}

describe('委託管理合約：範本 v3 的必填檢核', () => {
  it('新建立的草稿綁最新範本（v4 起標題改名，v5 起標示與現況確認書不留空白，v6 起委託人的電子通知只印本人的選擇）', () => {
    expect(draftV3().templateVersion).toBe(6);
  });

  it('wizard 的檢核只看舊欄位：公告欄位還沒填不擋第②步', () => {
    expect(definition.missingFields(draftV3(), { mandateItems: NOTICE_ITEMS })).toEqual([]);
  });

  it('送簽前的檢核加上公告欄位', () => {
    const missing = definition.missingFieldsForSend(draftV3(), { mandateItems: NOTICE_ITEMS });
    expect(missing).toContain('委託人戶籍地址');
    expect(missing).toContain('受託人統一編號');
    expect(missing).toContain('租賃住宅管理人員證書字號');
    expect(missing).toContain('現況確認書尚有 12 項未填狀態');
    expect(missing).toContain('信義小宅的建號（平台核對後帶入）');
  });

  it('全部填完：兩個檢核都沒有問題', () => {
    expect(definition.missingFields(NOTICE_FIELDS, { mandateItems: NOTICE_ITEMS })).toEqual([]);
    expect(definition.missingFieldsForSend(NOTICE_FIELDS, { mandateItems: NOTICE_ITEMS })).toEqual([]);
  });

  it('wizard 的檢核也擋下有填但不合法的值：審閱日數不足三日、特別約定含不得記載事項', () => {
    const fields: ManagementContractFields = { ...NOTICE_FIELDS, extra: '受託人之廣告僅供參考。', managementTerms: { reviewDays: 1 } };
    expect(definition.missingFields(fields)).toEqual(['審閱日數（至少 3 日）', '其他約定事項（不得記載廣告僅供參考）']);
  });

  it('舊欄位的檢核不變：缺受託人姓名與委託期間照樣列出', () => {
    const fields = { ...draftV3(), mandataryName: '', termEnd: '' };
    expect(definition.missingFields(fields)).toEqual(['受託人姓名', '委託期間迄日']);
  });

  it('範本 v2 的合約：送簽前的檢核與 wizard 的檢核相同，不看公告欄位', () => {
    const v2 = { ...draftV3(), templateVersion: 2 };
    expect(definition.missingFieldsForSend(v2, { mandateItems: NOTICE_ITEMS })).toEqual(definition.missingFields(v2, { mandateItems: NOTICE_ITEMS }));
    expect(definition.missingFieldsForSend(v2, { mandateItems: NOTICE_ITEMS })).toEqual([]);
  });

  it('送簽支援（MIL-212 開放）', () => {
    expect(definition.sendSupported).toBe(true);
  });
});

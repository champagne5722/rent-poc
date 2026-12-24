import { describe, expect, it } from 'vitest';
import { FILLED_SUBLEASE_CONDITION_ANNEX } from '../master-lease-annex/filled.fixture';
import { subleaseConditionAnnexOf } from '../master-lease-annex';
import { defaultStatusAnnex, statusAnnexOf, statusAnnexRequired } from '../status-annex';
import { currentTemplate } from '../template-registry';
import type { SubleaseContractFields } from '../types';
import { contractTypeDefinition } from './index';

// 住宅轉租契約書範本 v4 附上公告的附件一（#1318）。接縫是合約類型定義（initialFields、missingFields）與現況確認附件的必附判斷。
// 附件一的新填寫畫面完成前，新草稿仍綁 v3；v4 的行為用明確指定 templateVersion: 4 的欄位驗。
// v3 以下已建立的合約（含草稿）維持原本的現況確認附件，內容與版面不變（ADR-0005）。

const definition = contractTypeDefinition('sublease');
const property = { id: 'P1', rental_unit_id: 'U1', name: '整戶', address: '台北市大安區某路 1 號', type: '整層住家', size: 20, default_rent: 30000, note: '' };
const initial = () => definition.initialFields({ property, equipmentAnnex: [{ movableId: 'M1', kind: '家電', name: '冷氣', quantity: 2, provider: 'host' }] } as never) as SubleaseContractFields;
const filledParties = (f: SubleaseContractFields): SubleaseContractFields => ({
  ...f,
  landlordName: '乙公司',
  landlordEmail: 'b@example.com',
  tenantName: '李小華',
  tenantEmail: 't@example.com',
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  terms: { ...f.terms, partyA: { representative: '王代表' }, partyB: { mailingAddress: '台北市信義區某路 2 號' } },
});
const v4 = (): SubleaseContractFields => {
  const f = filledParties(initial());
  return { ...f, templateVersion: 4, conditionAnnex: subleaseConditionAnnexOf(undefined, f.equipmentAnnex ?? []) };
};

describe('新草稿仍綁 v3（新畫面完成前）', () => {
  it('現行範本是 v3，新草稿沒有附件一', () => {
    expect(currentTemplate('sublease')?.version).toBe(3);
    const fields = initial();
    expect(fields.templateVersion).toBe(3);
    expect(fields.conditionAnnex).toBeUndefined();
  });
});

describe('明確綁 v4 的轉租合約', () => {
  it('不再附平台自訂的現況確認附件', () => {
    const fields = v4();
    expect(statusAnnexRequired(fields.routing, 'sublease', fields)).toBe(false);
    expect(statusAnnexOf('draft', 'sublease', fields)).toBeNull();
  });

  it('附件一沒填完的項目列在缺漏（送簽前還差），填完就不列', () => {
    const fields = v4();
    for (const missing of [definition.missingFields(fields), definition.missingFieldsForSend(fields)]) {
      expect(missing.some((m) => m.startsWith('現況確認書第 1 項'))).toBe(true);
      expect(missing.some((m) => m.startsWith('現況確認附件'))).toBe(false);
    }
    expect(definition.missingFieldsForSend({ ...fields, conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX })).toEqual([]);
  });
});

describe('v3 的轉租合約不變', () => {
  it('仍附現況確認附件，缺漏照舊，有 conditionAnnex 也不看', () => {
    const fields = { ...filledParties(initial()), conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX };
    expect(statusAnnexRequired(fields.routing, 'sublease', fields)).toBe(true);
    expect(statusAnnexOf('draft', 'sublease', fields)).toEqual(defaultStatusAnnex());
    expect(definition.missingFieldsForSend(fields)).toEqual([`現況確認附件尚有 ${defaultStatusAnnex().rows.length} 項未填狀態`]);
  });
});

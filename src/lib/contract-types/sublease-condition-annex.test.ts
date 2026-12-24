import { describe, expect, it } from 'vitest';
import { FILLED_SUBLEASE_CONDITION_ANNEX } from '../master-lease-annex/filled.fixture';
import { defaultStatusAnnex, statusAnnexOf, statusAnnexRequired } from '../status-annex';
import { currentTemplate } from '../template-registry';
import type { SubleaseContractFields } from '../types';
import { contractTypeDefinition } from './index';

// 住宅轉租契約書範本 v4 起附上公告的附件一（#1318）。接縫是合約類型定義（initialFields、missingFields）與現況確認附件的必附判斷。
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
  terms: { ...f.terms, partyB: { mailingAddress: '台北市信義區某路 2 號' } },
});

describe('新建的轉租合約綁範本 v4，附上附件一', () => {
  it('現行範本是 v4；新合約的附件一由設備清單帶入第 12 項，其他空白', () => {
    expect(currentTemplate('sublease')?.version).toBe(4);
    const fields = initial();
    expect(fields.templateVersion).toBe(4);
    expect(fields.conditionAnnex?.choices).toEqual({ 'equipment:冷氣': 'on' });
    expect(fields.conditionAnnex?.values).toEqual({ 'equipment:冷氣': '2' });
  });

  it('v4 不再附平台自訂的現況確認附件', () => {
    const fields = initial();
    expect(statusAnnexRequired(fields.routing, 'sublease', fields)).toBe(false);
    expect(statusAnnexOf('draft', 'sublease', fields)).toBeNull();
  });

  it('附件一沒填完的項目列在缺漏，填完就不列', () => {
    const fields = filledParties(initial());
    const missing = definition.missingFieldsForSend(fields);
    expect(missing.some((m) => m.startsWith('現況確認書第 1 項'))).toBe(true);
    expect(missing.some((m) => m.startsWith('現況確認附件'))).toBe(false);
    expect(definition.missingFieldsForSend({ ...fields, conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX })).toEqual([]);
  });
});

describe('v3 以下已建立的轉租合約不變', () => {
  const v3 = (): SubleaseContractFields => ({ ...filledParties(initial()), templateVersion: 3, conditionAnnex: undefined });

  it('仍附現況確認附件，缺漏照舊', () => {
    const fields = v3();
    expect(statusAnnexRequired(fields.routing, 'sublease', fields)).toBe(true);
    expect(statusAnnexOf('draft', 'sublease', fields)).toEqual(defaultStatusAnnex());
    expect(definition.missingFieldsForSend(fields)).toEqual([`現況確認附件尚有 ${defaultStatusAnnex().rows.length} 項未填狀態`]);
  });
});

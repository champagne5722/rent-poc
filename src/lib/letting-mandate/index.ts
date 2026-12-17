// 房屋委託租賃契約書（#862、ADR-0112）的入口。純函式，client 端也能引用。PDF 在 pdf.ts，只有伺服器端引用。

import { LETTING_MANDATE_TEMPLATE } from '../clause-library';
import type { LettingMandateFields } from './types';

export * from './clauses';
export * from './fields';
export * from './notes';
export type * from './types';

/** 什麼都沒填的欄位，綁目前的範本版本。印出來就是範本的空白契約。 */
export function blankLettingMandate(): LettingMandateFields {
  return {
    templateId: LETTING_MANDATE_TEMPLATE.id,
    templateVersion: LETTING_MANDATE_TEMPLATE.version,
    mandatorName: '',
    mandatorEmail: '',
    mandatorContact: { phone: '', mailingAddress: '', registeredAddress: '' },
    mandataryName: '',
    mandataryEmail: '',
    mandatary: { phone: '', mailingAddress: '', registeredAddress: '', representative: '', taxId: '' },
    broker: { name: '', phone: '', mailingAddress: '', registeredAddress: '', certificateNo: '' },
    property: {
      owners: '', address: '', completedOn: '', mainArea: null, annexArea: null, sharedArea: null, buildingNo: '', rightsScope: '',
      sharedBuildingNo: '', sharedRightsScope: '', encumbrance: '', occupancy: '', note: '',
    },
    parking: null,
    use: { wholeHouse: false, floor: '', rooms: '', roomNo: '', parking: null, parkingTime: '', other: '' },
    condition: { kind: null, tenantName: '', tenancyEnd: '', note: '' },
    equipment: [],
    termStart: '',
    termEnd: '',
    rent: null,
    collectEvery: null,
    paymentMethod: null,
    paymentNote: '',
    deposit: null,
    keyMoney: null,
    purpose: '',
    subletting: null,
    leaseTerm: null,
    otherTerms: '',
    feeMonths: null,
    feeOnSigningPercent: null,
    feeOnDeliveryPercent: null,
    exclusive: false,
    mandatorSubleasing: null,
    handoverItems: '',
    depositCollection: null,
    forfeitedDepositPercent: null,
    advertising: null,
    dispute: null,
  };
}

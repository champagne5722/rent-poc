import type { Contract, LeaseTermsFields, ManagementContractFields, LettingMandateContractFields } from '../types';

/** 合約欄位裡的兩方姓名：甲方、乙方依合約類型。案件成員還沒確認時用它。 */
export function fieldNames(contract: Contract): [string, string] {
  switch (contract.contract_type) {
    case 'management':
    case 'letting_mandate': {
      const f = contract.fields as ManagementContractFields | LettingMandateContractFields;
      return [f.mandatorName, f.mandataryName];
    }
    default: {
      const f = contract.fields as LeaseTermsFields;
      return [f.landlordName, f.tenantName];
    }
  }
}


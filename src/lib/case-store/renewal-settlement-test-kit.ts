import { createContract } from '../contracts';
import type { OrgTx } from '../pg/with-tx';
import type { ContractFields } from '../types';

export { attachContract } from './commands';

// 續約結束上一件的測試用的合約（#1557）。只給測試用。

export function createContractForTest(tx: OrgTx, caseId: string, o: { startDate: string; endDate: string; deposit: number; rent: number }): Promise<string> {
  const fields = { landlordName: '測試屋主', landlordEmail: 'landlord@example.com', tenantName: '測試承租人', tenantEmail: 'tenant@example.com', propertyName: '', propertyAddress: '', payDay: 5, extra: '', ...o };
  return createContract(tx, { property_id: null, contract_type: 'lease', fields: fields as unknown as ContractFields, case_id: caseId });
}

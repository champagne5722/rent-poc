// 合約與合約子表。
import { newUlid } from '../ulid';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

const orgTables: Record<string, OrgTableCase> = {
  'org.contracts': {
    async seed(tx, orgId) {
      const id = newUlid();
      await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [id, orgId]);
      return id;
    },
  },
  'org.contract_events': {
    appendOnly: true,
    async seed(tx, orgId) {
      const contractId = newUlid();
      await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.contract_events (id, org_id, contract_id, type, actor) VALUES ($1, $2, $3, 'created', 'landlord')`,
        [id, orgId, contractId],
      );
      return id;
    },
  },
  'org.contract_mandate_items': {
    async seed(tx, orgId) {
      // 父列：合約。業務鍵 (org_id, contract_id, position) 的 contract_id 是新的 ULID，position 固定
      const contractId = newUlid();
      await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
      // 清單的列指向租賃單位（MIL-212）。租賃單位是 registry 的父列，在這裡一併建立
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '滲透測試地址']);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, rental_unit_id)
         VALUES ($1, $2, $3, 0, 'penetration-property', '滲透測試物件', '滲透測試地址', $4)`,
        [id, orgId, contractId, unitId],
      );
      return id;
    },
  },
  'org.contract_payee_accounts': {
    async seed(tx, orgId) {
      // 父列：合約（草稿）。業務鍵 (org_id, contract_id) 的 contract_id 是新的 ULID
      const contractId = newUlid();
      await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
      const id = newUlid();
      await tx.query(`INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, '0000-1111-2222')`, [id, orgId, contractId]);
      return id;
    },
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.contracts': {
    readableBy: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker', 'mandator', 'mandatary'],
    note: '轉租案件的 owner 讀不到合約（P0-09 AC5）',
  },
  'org.contract_events': { readableBy: [], note: '合約歷程。成員讀取未開放，承租人端不需要（MIL-121）' },
  'org.contract_mandate_items': {
    readableBy: ['mandator'],
    note: '委託標的清單（MIL-74）。合約子表，沒有 case_id，讀取政策 mandator_read 經合約找案件：只有自己是 mandator 的案件的清單，其他關係與非成員讀不到（MIL-212）',
  },
  'org.contract_payee_accounts': {
    readableBy: ['lessor', 'lessee', 'co_lessee'],
    note: '合約上的租金收款帳號（#1336）。合約子表，沒有 case_id，讀取政策 member_read 經合約找案件：只有案件的當事人讀得到，經紀業者與管理人員等其他成員讀不到',
  },
};

export const contractsRls: RlsRegistration = { orgTables, caseScopedReads };

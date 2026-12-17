// 出租權源（#855 丙段，migration 0324）。
import { newUlid } from '../ulid';
import type { OrgTableCase, RlsRegistration } from './types';

const orgTables: Record<string, OrgTableCase> = {
  // 守門觸發器先擋「登錄後只能改成失效」，所以改 org_id 的錯誤是觸發器的訊息。業務鍵是租賃單位，兩個組織各自建自己的單位
  'org.leasing_authorities': {
    blockedUpdateMessage: /只能改成失效/,
    async seed(tx, orgId) {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '滲透測試權源地址']);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, registered_at) VALUES ($1, $2, $3, 'ownership', true, now())`,
        [id, orgId, unitId],
      );
      return id;
    },
  },
};

export const leasingAuthoritiesRls: RlsRegistration = { orgTables };

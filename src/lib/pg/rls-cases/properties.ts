// 物件與設備詞彙。
import { newUlid } from '../ulid';
import type { OrgTableCase, RlsRegistration } from './types';

const orgTables: Record<string, OrgTableCase> = {
  'org.properties': {
    async seed(tx, orgId) {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '滲透測試地址']);
      const id = newUlid();
      await tx.query(
        'INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)',
        [id, orgId, unitId, '滲透測試物件', '滲透測試地址'],
      );
      return id;
    },
  },
  // 刪除與修改性質由觸發器擋下（#508）。探測 3 改 org_id 時，觸發器不攔，錯誤仍來自 RLS 的 WITH CHECK。
  'org.movable_categories': {
    async seed(tx, orgId) {
      const id = newUlid();
      await tx.query('INSERT INTO org.movable_categories (id, org_id, name, nature, is_custom) VALUES ($1, $2, $3, $4, true)', [
        id,
        orgId,
        '滲透測試類別',
        'physical',
      ]);
      return id;
    },
  },
  'org.equipment_vocabulary': {
    async seed(tx, orgId) {
      const categoryId = newUlid();
      await tx.query('INSERT INTO org.movable_categories (id, org_id, name, nature, is_custom) VALUES ($1, $2, $3, $4, true)', [
        categoryId,
        orgId,
        '滲透測試設備類別',
        'physical',
      ]);
      const id = newUlid();
      await tx.query('INSERT INTO org.equipment_vocabulary (id, org_id, name, is_custom, category_id) VALUES ($1, $2, $3, true, $4)', [
        id,
        orgId,
        '滲透測試設備',
        categoryId,
      ]);
      return id;
    },
  },
  // 守門觸發器擋下改編號與組織（#509），所以探測 3 的錯誤是觸發器的訊息。別的組織看不到列，UPDATE 不觸發它，探測 2 仍是 0 列。
  'org.movables': {
    blockedUpdateMessage: /不得修改/,
    async seed(tx, orgId) {
      const categoryId = newUlid();
      await tx.query('INSERT INTO org.movable_categories (id, org_id, name, nature, is_custom) VALUES ($1, $2, $3, $4, true)', [
        categoryId,
        orgId,
        '滲透測試動產類別',
        'physical',
      ]);
      const kindId = newUlid();
      await tx.query('INSERT INTO org.equipment_vocabulary (id, org_id, name, is_custom, category_id) VALUES ($1, $2, $3, true, $4)', [
        kindId,
        orgId,
        '滲透測試動產種類',
        categoryId,
      ]);
      const id = newUlid();
      await tx.query('INSERT INTO org.movables (id, org_id, kind_id, name) VALUES ($1, $2, $3, $4)', [id, orgId, kindId, '滲透測試動產']);
      return id;
    },
  },
};

export const propertiesRls: RlsRegistration = { orgTables };

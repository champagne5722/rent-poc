// 刊登與前台讀的發布快照（#760）。
import { newUlid } from '../ulid';
import type { ControlTableException, OrgTableCase, RlsRegistration } from './types';

const orgTables: Record<string, OrgTableCase> = {
  // 守門觸發器擋下改編號與組織，所以探測 3 的錯誤是觸發器的訊息。
  'org.listings': {
    blockedUpdateMessage: /不得修改/,
    async seed(tx, orgId) {
      const unitId = newUlid();
      const propertyId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '滲透測試刊登地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [
        propertyId,
        orgId,
        unitId,
        '滲透測試刊登物件',
        '滲透測試刊登地址',
      ]);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type, lister_label)
         VALUES ($1, $2, $3, $4, '滲透測試刊登', 10000, 20000, '臺北市', '大安區', '某路', '套房', '屋主')`,
        [id, orgId, propertyId, unitId],
      );
      return id;
    },
  },
};

const controlTables: Record<string, ControlTableException> = {
  'control.published_listings': {
    reason: '前台免登入讀的發布快照，只有刊登中的公開欄位（#570 定案）。由 org.listings 的觸發器寫入，app_rw 只能讀。不含組織',
    appRw: ['SELECT'],
  },
  'control.published_listing_routes': {
    reason: '刊登中的刊登屬於哪個組織，給前台送出詢問的定義者函式找收件組織（#761）。由觸發器寫入，app_rw 沒有任何權限',
    appRw: [],
  },
};

export const listingsRls: RlsRegistration = { orgTables, controlTables };

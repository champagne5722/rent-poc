// 契約的位置格局示意圖（#1337，migration 0520）。
import { newUlid } from '../ulid';
import type { OrgTableCase, RlsRegistration } from './types';

const orgTables: Record<string, OrgTableCase> = {
  // 建立後不得改寫，所以改組織被守門觸發器擋下（探測 3 的訊息是觸發器的）。
  'org.contract_layout_diagrams': {
    blockedUpdateMessage: /不得修改/,
    async seed(tx, orgId) {
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.contract_layout_diagrams (id, org_id, object_key, sha256, width, height)
         VALUES ($1, $2, $3, repeat('a', 64), 800, 600)`,
        [id, orgId, `org/${orgId}/layout-diagram/${id}.jpg`],
      );
      return id;
    },
  },
};

export const layoutDiagramsRls: RlsRegistration = { orgTables };

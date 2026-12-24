// 刊登與前台讀的發布快照（#760）。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { ControlTableException, OrgTableCase, RegistryFunctionCase, RlsRegistration } from './types';

async function seedListing(tx: OrgTx, orgId: string): Promise<string> {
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
}

const orgTables: Record<string, OrgTableCase> = {
  // 守門觸發器擋下改編號與組織，所以探測 3 的錯誤是觸發器的訊息。
  'org.listings': {
    blockedUpdateMessage: /不得修改/,
    seed: seedListing,
  },
  // 詢問（#761）：小林填的內容不得改，守門觸發器擋下改組織。
  'org.listing_inquiries': {
    blockedUpdateMessage: /不得修改/,
    async seed(tx, orgId) {
      const listingId = await seedListing(tx, orgId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.listing_inquiries (id, org_id, listing_id, name, phone, email, notice_version, consented_at)
         VALUES ($1, $2, $3, '小林', '0912345678', 'lin@example.com', 'v', now())`,
        [id, orgId, listingId],
      );
      return id;
    },
  },
  // 刊登照片（#866）：除了順序都不得改，所以改組織被守門觸發器擋下。
  'org.listing_photos': {
    blockedUpdateMessage: /不得修改/,
    async seed(tx, orgId) {
      const listingId = await seedListing(tx, orgId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.listing_photos (id, org_id, listing_id, position, card_key, card_sha256, full_key, full_sha256)
         VALUES ($1, $2, $3, 1, $4, repeat('a', 64), $5, repeat('b', 64))`,
        [id, orgId, listingId, `org/${orgId}/listing/${listingId}/a-card.webp`, `org/${orgId}/listing/${listingId}/a-full.webp`],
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
  'control.published_listing_photos': {
    reason: '前台免登入讀的照片編號與順序（#866，ADR-0114）。由觸發器寫入，app_rw 只能讀。不含組織與檔案位置',
    appRw: ['SELECT'],
  },
  'control.listing_location_secret': {
    reason: '算大概位置的偏移量用的隨機密值（#820，ADR-0109）。只有同步公開刊登的觸發器讀得到，app_rw 沒有任何權限。不屬於任何組織',
    appRw: [],
  },
  'control.front_usage_events': {
    reason: '前台的匿名使用紀錄（#824，ADR-0109 決議 5）。不含組織、刊登與個資，只能經 control.record_front_usage 新增，app_rw 讀不到',
    appRw: [],
  },
};

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.owner_visible_listings': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.owner_visible_listings($1)', [unitId]),
    reason:
      '屋主唯讀業者憑包租或委託租賃案件刊登在自己租賃單位上的刊登（#1024）。判斷只有 registry.listing_viewer_is_owner 一個。單位不是自己的、不相關的組織、草稿與不存在都是零列。行為測試在 listings/hosted-read-suite.ts',
    disclosure: {
      kind: 'none',
      reason:
        '只回刊登的公開欄位（標題、租金、公開地址、刊登者標示、狀態與時間），不回案件、申請與刊登者組織的編號、標的位置座標、照片檔案與指定的經紀人。不含任何個人的姓名、電話、email、證號與地址',
    },
  },
  'registry.unit_outside_flow': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.unit_outside_flow(ARRAY[$1]::text[])', [unitId]),
    reason:
      '受委託的業者讀別的組織造成的流動狀況（#1114）：只問呼叫者持有的租賃單位（registry.org_holds_unit），只回狀態碼（rented、listed）。單位不是自己持有的、委託結束、不存在與沒有狀況都是零列。行為測試在 asset-list/outside-flow-suite.ts',
    disclosure: {
      kind: 'none',
      reason: '只回租賃單位編號與兩種狀態碼，不回案件、申請與組織的編號、案件種類與狀態、期間、金額與刊登的內容。不含任何個人的姓名、電話、email、證號與地址',
    },
  },
};

export const listingsRls: RlsRegistration = { orgTables, controlTables, registryFunctions };

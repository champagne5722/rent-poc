import { expect, type Browser, type Page } from '@playwright/test';
import { createPracticeOrg, newUserContext, signIn } from '../baseline/session';
import { INQUIRY_NOTICE_VERSION } from '../../src/lib/inquiries/notice';
import { FILLED_LEASE_NOTICE_TERMS } from '../../src/lib/lease-notice/fixtures';

// 測試資料的準備。這些只是「前置條件」，被測的行為一律走畫面。
// 資料每次執行都重新建立，名稱帶隨機尾碼，不依賴既有資料，也不依賴測試的執行順序。
// 用 page.request：與瀏覽器共用登入 cookie，等於同一位使用者呼叫應用程式自己的 API。

/** 隨機尾碼，讓同一次執行內的資料名稱互不相同。 */
export function uniqueSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

export interface SeededProperty {
  id: string;
  name: string;
  address: string;
  /** 登錄時用的建號（不含分號）。審核台的列用「建號 N-000」找這個物件的項目。 */
  buildingNo: string;
}

/** 登錄物件時建號必填（ADR-0028 決議 9）。隨機建號，同一個組織重複用同一個鍵會得到既有的那一筆。 */
export function uniqueBuildingNo(): string {
  return String(10_000 + Math.floor(Math.random() * 89_999));
}

export async function seedProperty(page: Page, name: string, address = '台北市大安區和平東路二段 100 號 3 樓'): Promise<SeededProperty> {
  const buildingNo = uniqueBuildingNo();
  const response = await page.request.post('/api/properties', {
    data: {
      name,
      address,
      default_rent: 20000,
      anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo, subNo: '' } },
    },
  });
  if (!response.ok()) throw new Error(`建立物件失敗：${response.status()} ${await response.text()}`);
  const body = (await response.json()) as { data: { id: string } };
  return { id: body.data.id, name, address, buildingNo };
}

// 物件通過平台的文件核對後才能建立合約與送簽（ADR-0028 決議 5，MIL-205）。
// 前置條件走既有的 API：物件的使用者同意個資告知、上傳謄本，平台營運者在審核台判定通過。
// 營運者的登入要 PLATFORM_OPERATOR_EMAILS，外殼 scripts/e2e/run-e2e.sh 替 flows、visual 與 baseline 設定。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';

/** 最小的 PDF 檔頭。伺服器端以內容判斷類型，只認開頭的 %PDF。 */
const TRANSCRIPT = { name: '第二類謄本.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%E2E 測試用謄本\n') };

/** 每個瀏覽器只登入營運者一次。測試內的資料準備共用這個營運者頁面。 */
const operatorPages = new WeakMap<Browser, Promise<Page>>();

function operatorPageOf(browser: Browser): Promise<Page> {
  let pending = operatorPages.get(browser);
  if (!pending) {
    pending = (async () => {
      const context = await newUserContext(browser);
      const page = await context.newPage();
      await signIn(page, OPERATOR_EMAIL);
      return page;
    })();
    operatorPages.set(browser, pending);
  }
  return pending;
}

async function okJson<T>(response: Awaited<ReturnType<Page['request']['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}：${response.status()} ${(await response.text()).slice(0, 300)}`);
  return (await response.json()) as T;
}

/**
 * 讓已登錄的物件通過文件核對：同意個資告知、上傳謄本、營運者判定通過。
 * `page` 是物件所屬組織的成員。`submitOnly` 為 true 時只送出謄本，物件停在待核對（測核對畫面用）。
 */
/** 謄本的所有權部（MIL-223）。預設是單獨所有，申請人一列。 */
export interface SeedRoster {
  ownership_type: 'sole' | 'common';
  rows: Array<{ registration_seq: string; holder_masked: string; share_num: number | null; share_den: number | null; is_applicant: boolean }>;
}

const SOLE_ROSTER: SeedRoster = {
  ownership_type: 'sole',
  rows: [{ registration_seq: '0001', holder_masked: '王○明', share_num: null, share_den: null, is_applicant: true }],
};

/** 兩人各二分之一的分別共有，申請人是第 1 列（王○明），第 2 列是王○華。共有人同意書要對照它。 */
export const TWO_HALVES_ROSTER: SeedRoster = {
  ownership_type: 'common',
  rows: [
    { registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
    { registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, is_applicant: false },
  ],
};

export async function verifyPropertyViaApi(page: Page, browser: Browser, property: SeededProperty, options: { submitOnly?: boolean; roster?: SeedRoster } = {}): Promise<void> {
  // 同意時要帶讀到的告知版本，不是現行版會被拒絕（MIL-262）
  const ownership = await okJson<{ data: { consent: { version: number } } }>(await page.request.get(`/api/properties/${property.id}/ownership`), '讀取個資告知');
  const consent = await page.request.post(`/api/properties/${property.id}/ownership/consent`, {
    data: { decision: 'agree', version: ownership.data.consent.version },
  });
  if (!consent.ok()) throw new Error(`同意個資告知失敗：${consent.status()} ${await consent.text()}`);
  const upload = await page.request.post(`/api/properties/${property.id}/ownership`, {
    multipart: { claimed_owner: '王大明', acquired_at: '2026-01-15', file: TRANSCRIPT },
  });
  if (upload.status() !== 201) throw new Error(`上傳謄本失敗：${upload.status()} ${await upload.text()}`);
  if (options.submitOnly) return;

  const operator = await operatorPageOf(browser);
  const queue = await okJson<{ data: { items: Array<{ id: string; type: string; summary: { claimedKey?: { buildingNo: string } } }> } }>(
    await operator.request.get('/api/desk/queue?status=open'),
    '讀審核台佇列',
  );
  const item = queue.data.items.find(
    (i) => i.type === 'leasing_authority' && new RegExp(`^0*${property.buildingNo}$`).test(i.summary.claimedKey?.buildingNo ?? ''),
  );
  if (!item) throw new Error(`審核台找不到建號 ${property.buildingNo} 的出租權源項目`);
  const decision = await okJson<{ data: { outcome: string } }>(
    await operator.request.post(`/api/desk/ownership/${item.id}/decision`, {
      data: {
        key_match: true,
        holder_match: true,
        holder_masked: '王○明',
        reason: 'E2E 資料準備，文件相符',
        // 兩項都相符時必須填謄本的所有權部（MIL-223）。預設單獨所有，申請人一列
        roster: { printed_on: '2026-11-20', ...(options.roster ?? SOLE_ROSTER) },
      },
    }),
    '營運者判定',
  );
  expect(decision.data.outcome).toBe('verified');
  // 核對通過會通知物件的使用者。資料準備不該留下未讀通知：側欄的未讀數會進截圖基準
  const read = await page.request.post('/api/notifications/read-all');
  if (!read.ok()) throw new Error(`標示通知已讀失敗：${read.status()} ${await read.text()}`);
}

/**
 * 替目前登入的組織送一則站內通知（走 demo 測試通知 API，e2e 的 Mailer 是 log adapter）。
 * 通知列是未讀，會改未讀數，所以只給全新帳號的測試用，不要用共用登入狀態的帳號。
 */
export async function seedNotification(page: Page, title: string, body = 'E2E 資料準備的測試通知。'): Promise<void> {
  const response = await page.request.post('/api/demo/notify', { data: { title, body } });
  if (response.status() !== 201) throw new Error(`建立通知失敗：${response.status()} ${await response.text()}`);
}

/** 登錄物件並讓它通過核對。建立合約與送簽的流程用這個。 */
export async function seedVerifiedProperty(
  page: Page,
  browser: Browser,
  name: string,
  address = '台北市大安區和平東路二段 100 號 3 樓',
): Promise<SeededProperty> {
  const property = await seedProperty(page, name, address);
  await verifyPropertyViaApi(page, browser, property);
  return property;
}

export const READY_FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  // 住宅租賃契約 v7 的雙方約定事項（#1335），沒選時送簽前會擋下
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
};

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

/** 建立一份草稿，只帶物件，其餘欄位維持預設。 */
export async function seedDraft(page: Page, propertyId: string): Promise<string> {
  const response = await page.request.post('/api/contracts', { data: { property_id: propertyId, case_kind: 'lease' } });
  if (!response.ok()) throw new Error(`建立合約草稿失敗：${response.status()} ${await response.text()}`);
  return ((await response.json()) as { data: { id: string } }).data.id;
}

/**
 * 建立一份欄位齊全、選好線上簽署（#1137）、簽名框設好的草稿。簽名框要在 PDF 上拖曳放置，測試不重複走那一步，
 * 所以直接用 API 備好。送簽這個動作本身仍然走畫面。
 */
export async function seedSendableDraft(page: Page, propertyId: string): Promise<string> {
  const id = await seedDraft(page, propertyId);
  const response = await page.request.put(`/api/contracts/${id}`, {
    data: { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' },
  });
  if (!response.ok()) throw new Error(`補齊草稿欄位失敗：${response.status()} ${await response.text()}`);
  return id;
}

const TINY_PNG =Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/**
 * 用新的 email 登入，建立執業主體組織，並送出一個業別的登錄（待營運者核對）。
 * 執業主體頁的業別表因此有一列帶送件時間。統編隨機 8 碼，同一次執行內不重複。
 */
export async function seedPracticeWithLicense(page: Page, options: { email: string; name: string }): Promise<void> {
  await signIn(page, options.email);
  const taxId = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
  await createPracticeOrg(page, { name: options.name, taxId, entityType: 'company', kinds: ['management'] });
  const response = await page.request.post('/api/practice/licenses', {
    multipart: { kind: 'management', permitNo: '北市租管字第 9999 號', files: { name: 'permit.png', mimeType: 'image/png', buffer: TINY_PNG } },
  });
  if (!response.ok()) throw new Error(`送件失敗：${response.status()} ${await response.text()}`);
}

/** 替已核對的物件建立並發布一筆有位置的刊登。前台找租屋頁要有資料才看得到地圖（#822）。 */
export async function seedPublishedListing(page: Page, propertyId: string, photos: readonly Buffer[] = []): Promise<string> {
  const data = { title: 'E2E 找租屋頁的刊登', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5435 };
  const created = await page.request.post(`/api/properties/${propertyId}/listing`, { data });
  if (!created.ok()) throw new Error(`建立刊登失敗：${created.status()} ${await created.text()}`);
  const { id } = ((await created.json()) as { data: { id: string } }).data;
  for (const buffer of photos) {
    const uploaded = await page.request.post(`/api/listings/${id}/photos`, { multipart: { photo: { name: 'photo.png', mimeType: 'image/png', buffer } } });
    if (!uploaded.ok()) throw new Error(`上傳照片失敗：${uploaded.status()} ${await uploaded.text()}`);
  }
  const published = await page.request.post(`/api/listings/${id}/publish`);
  if (!published.ok()) throw new Error(`發布刊登失敗：${published.status()} ${await published.text()}`);
  return id;
}

/** 從前台對一筆刊登送出詢問，回傳詢問 ID。刊登必須是目前登入的組織發布的。 */
export async function seedInquiry(page: Page, listingId: string): Promise<string> {
  const sent = await page.request.post(`/api/rent/listings/${listingId}/inquiries`, {
    data: {
      name: '小林', phone: '0912-345-678', email: `inquiry-${uniqueSuffix()}@example.com`, viewing_note: '平日晚上', message: '可以養貓嗎',
      consent: true, notice_version: INQUIRY_NOTICE_VERSION,
    },
  });
  if (!sent.ok()) throw new Error(`送出詢問失敗：${sent.status()} ${await sent.text()}`);
  const { data } = (await (await page.request.get('/api/inquiries')).json()) as { data: { id: string; listing_id: string }[] };
  const inquiry = data.find((i) => i.listing_id === listingId);
  if (!inquiry) throw new Error('列表找不到剛送出的詢問');
  return inquiry.id;
}

/**
 * 把共有人同意書的個資告知退回「還沒同意」。個資告知記在使用者所屬的當事人上，不分合約，也不隨測試結束清掉：
 * 同一個資料庫裡別的測試（例如 design-system-info）已同意過，之後新建的合約也直接是已同意，畫面不會出現「同意／不同意」。
 * 再記一筆「不同意」（紀錄只增不改，取最後一筆）就回到告知前的樣子，之後的測試再同意即可。
 */
export async function resetCoOwnerNotice(page: Page, contractId: string): Promise<void> {
  const listed = await okJson<{ data: { notice: { version: number } } }>(await page.request.get(`/api/contracts/${contractId}/co-owner-consents`), '讀取共有人同意書的個資告知');
  const notice = await page.request.post(`/api/contracts/${contractId}/co-owner-consents/notice`, { data: { decision: 'object', version: listed.data.notice.version } });
  if (!notice.ok()) throw new Error(`退回共有人同意書的個資告知失敗：${notice.status()} ${await notice.text()}`);
}

/**
 * 替已核對的共有物件的草稿合約上傳一份共有人同意書，讓審核台有一筆共有人同意書待核對（MIL-227 資料段一）。
 * `page` 是物件所屬組織的成員。先同意共有人同意書的個資告知（帶讀到的告知版本），再上傳涵蓋第 2 列（王○華）的同意書。
 */
export async function seedCoOwnerConsent(page: Page, contractId: string): Promise<void> {
  const listed = await okJson<{ data: { notice: { version: number } } }>(await page.request.get(`/api/contracts/${contractId}/co-owner-consents`), '讀取共有人同意書的個資告知');
  const notice = await page.request.post(`/api/contracts/${contractId}/co-owner-consents/notice`, { data: { decision: 'agree', version: listed.data.notice.version } });
  if (!notice.ok()) throw new Error(`同意共有人同意書的個資告知失敗：${notice.status()} ${await notice.text()}`);
  const upload = await page.request.post(`/api/contracts/${contractId}/co-owner-consents`, {
    multipart: {
      kind: 'consent_letter',
      covered_rows: JSON.stringify([{ row_no: 2, holder_masked: '王○華' }]),
      file: { name: '共有人同意書.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%E2E 測試用同意書\n') },
    },
  });
  if (upload.status() !== 201) throw new Error(`上傳共有人同意書失敗：${upload.status()} ${await upload.text()}`);
}

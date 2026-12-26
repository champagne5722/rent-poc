import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { FILLED_MASTER_ANNEXES } from '../../src/lib/master-lease-annex/filled.fixture';
import { defaultStatusAnnex } from '../../src/lib/status-annex';
import { resetCoOwnerNotice, seedCoOwnerConsent, seedInquiry, seedProperty, seedPublishedListing, seedVerifiedProperty, TWO_HALVES_ROSTER, uniqueSuffix, verifyPropertyViaApi } from '../helpers/api';
import { acceptedRequest, addPractitioner, advanceContract, assignPractitioner, createDraft, deliverReview, managerEmploymentId, must, ownerProperty, pdfPageCount, practitionerSeat, sendContract, signBox, startOwner, startPractice, taipeiDate, type Actor, type PracticeActor } from '../helpers/business';
import { frameViolations } from '../helpers/frame';
import { OFFICIAL_SHELL_PARTS, officialPartProblems } from '../helpers/official-parts';
import { axeCounts, invisibleFocusCount, smallTouchTargetCount } from '../helpers/usability';
import { clickUntil } from '../helpers/ui';
import { waitForButtonOrReload } from '../helpers/wait-for-button';
import { muteDevServerReload } from '../baseline/session';

// 可用性基準的渲染檢查（usability-baseline skill，第 1 層，前台與後台共用）。
// 每一頁量三件事：axe 的 WCAG 2.2 A 與 AA 違規（含 24px 的 target-size）、前台 44px 的觸控目標、Tab 走過時焦點看不到的次數。
// 後台頁另外量外框的捲動結構（frame: 開頭，對齊 Linear，docs/ui/linear-parity.md），基準是 0。
// 結果和 usability-baseline.json 比對：多於基準報錯（新增的違規），少於基準也報錯（改好了要把基準降下來）。
// 更新基準：USABILITY_UPDATE_BASELINE=1 npm run e2e -- e2e/flows/usability.e2e.ts，並在 PR 寫明原因。
// 新頁面加進下面的清單，並在 usability-pages.json 寫它的 page.tsx。
// USABILITY_ONLY（JSON 的名稱清單）：只量這些畫面，由 CI 依改動算出。沒設時量全部。沒量的畫面仍然執行 prepare，
// 所以每個畫面量測時的資料狀態和量全部時相同，同一份基準通用。

const BASELINE_FILE = path.join(__dirname, 'usability-baseline.json');
// 每個量測畫面對應的 page.tsx（#1239）。CI 靠它算出一次改動影響哪些畫面（scripts/ci/affected.mjs）。新增畫面時一起加
const PAGES_FILE = path.join(__dirname, 'usability-pages.json');

interface Target {
  /** 基準檔裡的名稱 */
  name: string;
  path: string | ((seeded: Seeded) => string);
  /** 觸控為主的畫面（前台）：另外量 44px 的觸控目標（front-site-ui C3）。後台的 24px 由 axe 的 target-size 檢查 */
  touch?: boolean;
  viewport?: { width: number; height: number };
  /** 不帶登入狀態 */
  anonymous?: boolean;
  /** 後台外框：量捲動結構 */
  frame?: boolean;
  /** 官方外框（sidebar-07）：量外框各元素的尺寸（和展示站同一份目標值）與視窗不捲動，基準是 0 */
  official?: boolean;
  /** 等這個名稱的按鈕出現才量。給頁面載入後才出現的內容用，例如地圖的租金標籤 */
  waitForButton?: string;
  /** 等這段文字出現才量。給用測試資料組網址的頁用：開到「找不到」的頁不會有這段文字，所以量到零違規也不會被當成通過 */
  waitForText?: string | RegExp;
  /**
   * 量完之後留一張 1280 寬的圖給人看（#1394）：檔名寫在這裡（e2e/screenshots/design-system-*.png，CI 隨 design-system-screenshots 產物上傳，不進版控）。
   * 這張圖不是截圖基準，不比對。拍圖在所有量測之後，拍完把視窗改回原來的大小，量測的結果與下一個畫面都不受影響。
   */
  screenshot?: string;
  /** 載入後點列表的這一列，量右側摘要開著的樣子。值是列的文字 */
  openRow?: RegExp;
  /** 用業者的身分開（包租合約屬於業者組織，預設登入的組織看不到）。沒寫是預設登入的組織 */
  as?: 'practice';
  /** 量之前先把資料推到這個狀態（依清單的順序執行，前一個狀態的結果會留著）。共有人同意的各個狀態用 */
  prepare?: (page: Page, seeded: Seeded) => Promise<void>;
}

/** 測試開頭建立的資料：一個通過核對的物件、一份草稿合約與它所屬的案件、一筆還沒約看屋的詢問 */
interface Seeded {
  propertyId: string;
  contractId: string;
  caseId: string;
  /** 有照片的刊登 */
  listingId: string;
  inquiryId: string;
  /** 兩位共有人（各二分之一）的物件所屬的草稿案件（#1052）。測試建立的共有物件，不是種子資料 */
  coOwnedCaseId: string;
  coOwnedContractId: string;
  /** 業者的包租合約（#986）：草稿，附件一與附件三可填。測試建立的，不是種子資料 */
  masterLeaseDraftId: string;
  /** 業者的包租合約：已送簽，內容固定 */
  masterLeaseSentId: string;
  /** 附件二的下載頁（#1053）：業者替次承租人取得的連結 */
  consentLinkPath: string;
  /** 附件二交付的案件詳情（#1051）：同一件轉租案件，業者身分開 */
  consentCaseId: string;
}

const BACKOFFICE = { frame: true };
/** 換成官方外觀的頁（docs/agents/ui.md 的「正式頁登記使用官方外框」）：外框是官方的 sidebar-07，不量後台外框（frame），改量官方外框的尺寸與視窗不捲動（official）。 */
const OFFICIAL = { official: true };

/** 建立一份草稿合約，回傳合約與它所屬的案件（建立合約的回應帶案件編號） */
async function seedDraftWithCase(page: Page, propertyId: string): Promise<{ contractId: string; caseId: string }> {
  const response = await page.request.post('/api/contracts', { data: { property_id: propertyId, case_kind: 'lease' } });
  if (!response.ok()) throw new Error(`建立合約草稿失敗：${response.status()} ${await response.text()}`);
  const { data } = (await response.json()) as { data: { id: string; case_id: string } };
  return { contractId: data.id, caseId: data.case_id };
}

/** 同意共有人同意書的個資告知（帶讀到的告知版本）。上傳表單要同意後才出現 */
async function agreeCoOwnerNotice(page: Page, contractId: string): Promise<void> {
  const listed = (await (await page.request.get(`/api/contracts/${contractId}/co-owner-consents`)).json()) as { data: { notice: { version: number } } };
  const response = await page.request.post(`/api/contracts/${contractId}/co-owner-consents/notice`, { data: { decision: 'agree', version: listed.data.notice.version } });
  if (!response.ok()) throw new Error(`同意共有人同意書的個資告知失敗：${response.status()} ${await response.text()}`);
}

/**
 * 業者組織的包租合約：屋主與業者各一個身分，業者接受申請後建立草稿，補齊欄位與簽署區；send 為 true 時再送簽。
 * 做法和 five-businesses.e2e.ts 的 masterLeaseUntilConsentPending 相同（建立入口 #946 做好前走與畫面相同的 API，#955）。
 */
async function seedMasterLease(browser: Browser, owner: Actor, practice: PracticeActor, managerId: string, label: string, send: boolean): Promise<{ contractId: string; caseId: string; practicePropertyId: string }> {
  // 草稿留一個必填項沒填（現況確認書第 4 項的其他消防設施），附件頁才量得到「還差的項目」清單；送簽的合約必須填齊
  const choices = Object.fromEntries(Object.entries(FILLED_MASTER_ANNEXES.conditionAnnex?.choices ?? {}).filter(([key]) => key !== 'fireEquipment'));
  const annexes = send ? FILLED_MASTER_ANNEXES : { ...FILLED_MASTER_ANNEXES, conditionAnnex: { ...FILLED_MASTER_ANNEXES.conditionAnnex, choices } };
  const pp = practice.page;
  const property = await ownerProperty(browser, owner, `E2E 可用性 ${label} ${uniqueSuffix()}`);
  const { requestId, practicePropertyId } = await acceptedRequest(owner, practice, { kind: 'master_lease', property, employmentId: managerId });
  const { contractId, caseId } = await createDraft(pp, { case_kind: 'master_lease', property_id: practicePropertyId, request_id: requestId });
  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const box = { page: 0, x: 0.1, y: 0.1, ...signBox };
  await must(pp, '補包租契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { startDate: taipeiDate(0), endDate: taipeiDate(3 * 365), rent: 30000, deposit: 60000, payDay: 5, ...annexes, contractDate: taipeiDate(0), terms: { partyB: { representative: '王代表' } } },
      signing_method: 'online',
      signature_fields: [
        { id: 'a', signer: 'party_a', ...box },
        { id: 'b', signer: 'party_b', ...box, y: 0.3 },
        { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 },
      ],
    },
  });
  if (send) await sendContract(pp, contractId);
  return { contractId, caseId, practicePropertyId };
}

/**
 * 附件二的下載頁（#1053）：包租契約書與附件二都簽完、轉租契約書送簽之後，業者替次承租人取得連結。回傳連結的站內路徑。
 * 欄位與簽署區的填法和 five-businesses.e2e.ts 的 subleaseSent 相同。
 */
async function seedConsentLink(browser: Browser, owner: Actor, practice: PracticeActor, managerId: string): Promise<{ linkPath: string; caseId: string }> {
  const pp = practice.page;
  const master = await seedMasterLease(browser, owner, practice, managerId, '包租生效', true);
  await advanceContract(pp, master.contractId, 'completed');
  // 每次簽一位。附件二只有出租人簽，所以一次就完成
  const detail = await must<{ data: { documents: { type: string; id: string }[] } }>(pp, '讀案件文件', 'GET', `/api/cases/${master.caseId}`);
  const consent = detail.data.documents.find((d) => d.type === 'sublease_consent')!;
  await must(pp, '簽完附件二', 'POST', `/api/cases/${master.caseId}/documents/${consent.id}/advance`, { data: { event: 'signed' } });

  const { contractId, caseId } = await createDraft(pp, { case_kind: 'sublease', property_id: master.practicePropertyId });
  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const annex = defaultStatusAnnex();
  await must(pp, '補轉租欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: {
        tenantName: '李小姐', tenantEmail: `sub-tenant-${uniqueSuffix()}@example.com`, startDate: taipeiDate(1), endDate: taipeiDate(365), rent: 20000, deposit: 40000, payDay: 5,
        terms: { scope: 'whole', partyA: { representative: '王代表' }, partyB: { mailingAddress: '台北市士林區某路 3 號' } },
        statusAnnex: { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const })) },
      },
    },
  });
  const lastPage = (await pdfPageCount(pp, contractId)) - 1;
  const prefix = seat.ruleId.replace(/\.[^.]+$/, '');
  const field = (signer: 'party_a' | 'party_b' | 'practitioner', pageNo: number, n: number) => ({ id: `${signer}-${pageNo}`, signer, slot: `${prefix}.${signer}`, page: pageNo, x: 0.1 + n * 0.2, y: 0.8, ...signBox });
  await must(pp, '補簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: { signing_method: 'online', signature_fields: [field('party_a', 0, 0), field('practitioner', 0, 1), field('party_b', 0, 2), field('practitioner', lastPage, 1)] },
  });
  await deliverReview(pp, contractId);
  await sendContract(pp, contractId);

  const status = await must<{ data: { recipients: { partyId: string }[] } }>(pp, '讀附件二的交付狀態', 'GET', `/api/cases/${caseId}/sublease-consent-delivery`);
  const link = await must<{ data: { link_path: string } }>(pp, '取得附件二的連結', 'POST', `/api/cases/${caseId}/sublease-consent-delivery/link`, {
    data: { recipient_party_id: status.data.recipients[0].partyId },
  });
  return { linkPath: link.data.link_path, caseId };
}

const FRONT = { touch: true, viewport: { width: 390, height: 844 }, anonymous: true };

const TARGETS: Target[] = [
  { name: '登入', path: '/login', anonymous: true },
  // 登入後的簡單落點頁（#1520）：一張置中的官方卡片，沒有側欄，所以不標 frame 與 official
  { name: '首頁（登入後的簡單落點）', path: '/home' },
  // 讀資料庫的我的待辦（#910）：測試開頭建立的草稿案件與一筆新的詢問都在清單裡。
  // 案件的待辦點一下直接開到案件詳情（#874），所以摘要用不是案件的待辦（詢問）量
  { name: '我的待辦', path: '/', ...BACKOFFICE },
  { name: '我的待辦的摘要', path: '/', ...BACKOFFICE, openRow: /回覆詢問/ },
  // 案件列表換成官方外觀（#1392）：點一列直接進案件詳情，沒有側邊摘要，所以「新版案件列表的摘要」拿掉。
  // 外框是官方的 sidebar-07，不是後台外框的浮起工作區卡片，所以不量後台外框的卡片邊距與捲軸寬度（workspace 模式）；在下面的 officialShellViolations 量官方外框的各元素尺寸，以及 official 模式的捲動結構（視窗不捲動、單一捲動區、頁首不動，e2e/helpers/frame.ts）（OFFICIAL），官方外框的尺寸另在 case-list-official.e2e.ts 以 1280 與 1440 寬量
  { name: '新版案件列表', path: '/cases', ...OFFICIAL },
  // 案件詳情一律讀資料庫（#913、#986）：示範代號的網址已是找不到，原本的 /cases/L-05c 併入這一筆（開測試開頭建立的草稿案件）
  // 案件詳情換成官方外觀（#1394）：和案件列表一樣量官方外框（OFFICIAL），不量後台外框；下面四筆案件詳情同上
  // 這一筆量完留一張 1280 寬的圖，給 PR 附（#1394）
  { name: '新版案件詳情（真實案件）', path: (s) => `/cases/${s.caseId}`, ...OFFICIAL, waitForText: /和平東路二段 100 號 3 樓/, screenshot: 'design-system-case-detail-real-1280.png' },
  // 共有人同意區（#1052）：用測試建立的共有物件。個資告知記在當事人上，別的測試可能已同意過，所以告知前要先退回再量。依序量告知前、同意告知後的上傳表單、已有待核對的同意書。
  // 業者主辦與送簽後的樣子沒有量：沒有互動元件，結構與下面這三個狀態共用同一組元素
  { name: '新版案件詳情的共有人同意（告知前）', path: (s) => `/cases/${s.coOwnedCaseId}`, ...OFFICIAL, prepare: (p, s) => resetCoOwnerNotice(p, s.coOwnedContractId), waitForButton: '不同意' },
  {
    name: '新版案件詳情的共有人同意（上傳表單）',
    path: (s) => `/cases/${s.coOwnedCaseId}`,
    ...OFFICIAL,
    prepare: (p, s) => agreeCoOwnerNotice(p, s.coOwnedContractId),
    waitForButton: '上傳同意書',
  },
  {
    name: '新版案件詳情的共有人同意（待核對）',
    path: (s) => `/cases/${s.coOwnedCaseId}`,
    ...OFFICIAL,
    prepare: (p, s) => seedCoOwnerConsent(p, s.coOwnedContractId),
    waitForButton: '撤下',
  },
  // 文件頁與附件頁一律讀資料庫（#986）：示範代號的網址已是找不到。原本的 /contracts/L-05b（生效中的租賃合約）、P-03 與 P-04
  // 改開測試開頭建立的業者包租合約：文件頁開送簽後的合約，附件頁開草稿與送簽後各一份
  { name: '新版文件頁', path: (s) => `/contracts/${s.masterLeaseSentId}`, as: 'practice', ...BACKOFFICE, waitForText: /包租契約書/ },
  { name: '新版附件一現況確認書', path: (s) => `/contracts/${s.masterLeaseDraftId}/attachments/condition`, as: 'practice', ...BACKOFFICE, waitForText: /附件一/ },
  { name: '新版附件一現況確認書（送簽後）', path: (s) => `/contracts/${s.masterLeaseSentId}/attachments/condition`, as: 'practice', ...BACKOFFICE, waitForText: /附件一/ },
  { name: '新版附件三修繕費用確認書', path: (s) => `/contracts/${s.masterLeaseDraftId}/attachments/repair`, as: 'practice', ...BACKOFFICE, waitForText: /附件三/ },
  { name: '新版附件三修繕費用確認書（送簽後）', path: (s) => `/contracts/${s.masterLeaseSentId}/attachments/repair`, as: 'practice', ...BACKOFFICE, waitForText: /附件三/ },
  // 資料庫的合約（#914）：網址是合約的 ID，草稿沒有簽署人
  { name: '新版文件頁（資料庫）', path: (s) => `/contracts/${s.contractId}`, ...BACKOFFICE, waitForText: /住宅租賃契約書/ },
  // 新版草稿續編（#949）：租賃草稿的欄位、缺項清單與審閱期
  { name: '新版草稿續編', path: (s) => `/contracts/${s.contractId}/edit`, ...BACKOFFICE, waitForText: /契約書/ },
  // 草稿續編的執業人員簽章區（#1282）：業者的包租草稿，簽署序列有執業人員席位，候選清單讀到後才有選單
  { name: '新版草稿續編（執業人員簽章區）', path: (s) => `/contracts/${s.masterLeaseDraftId}/edit`, as: 'practice', ...BACKOFFICE, waitForText: /每個席位選完執業主體與執業人員/ },
  // 我的待辦、資產列表與資產總覽一律讀資料庫（#986）：原本帶 account 的示範網址與不帶的網址相同，已合併
  { name: '新版資產列表（資料庫）', path: '/properties', ...BACKOFFICE },
  // 資產詳情一律讀資料庫（#915、#986）：示範代號的網址已是找不到，原本的 /properties/RE-05 與它的案件分頁併入下面兩筆（開測試開頭建立的物件）
  { name: '新版資產詳情（資料庫）', path: (s) => `/properties/${s.propertyId}`, ...BACKOFFICE, waitForText: /和平東路二段 100 號 3 樓/ },
  { name: '新版資產詳情（資料庫）的案件分頁', path: (s) => `/properties/${s.propertyId}?tab=cases`, ...BACKOFFICE, waitForText: /和平東路二段 100 號 3 樓/ },
  { name: '新版資產列表的摘要（資料庫）', path: '/properties', ...BACKOFFICE, openRow: /^台北市大安區和平東路二段 100 號 3 樓/ },
  // 屋主端殼層（OwnerShell）不是後台外框，不量外框的捲動結構
  { name: '新版資產總覽', path: '/owner' },
  { name: '新增物件', path: '/properties/new', ...BACKOFFICE },
  // 舊的合約網址導到新頁（#955）：列表導到案件列表，建立合約導到資產的案件分頁，量的是導向後的頁面
  // 導到 /cases，外框是官方的（#1392）
  { name: '舊網址：合約列表', path: '/contracts', ...OFFICIAL },
  { name: '舊網址：建立合約', path: (s) => `/contracts/new?property=${s.propertyId}&kind=lease`, ...BACKOFFICE, waitForText: /和平東路二段 100 號 3 樓/ },
  { name: '詢問', path: '/inquiries', ...BACKOFFICE },
  { name: '詢問詳情', path: (s) => `/inquiries/${s.inquiryId}`, ...BACKOFFICE, waitForText: '詢問內容' },
  { name: '通知', path: '/notifications', ...BACKOFFICE },
  { name: '成員', path: '/settings/members', ...BACKOFFICE },
  { name: '前台首頁', path: '/rent', ...FRONT },
  { name: '前台搜尋', path: '/rent/search', ...FRONT, waitForButton: 'NT$ 18,000' },
  { name: '前台搜尋（桌機）', path: '/rent/search', ...FRONT, viewport: { width: 1440, height: 900 }, waitForButton: 'NT$ 18,000' },
  { name: '前台租屋頁', path: (s) => `/rent/listings/${s.listingId}`, ...FRONT, waitForText: /NT\$\s?18,000/ },
  { name: '前台租屋頁（桌機）', path: (s) => `/rent/listings/${s.listingId}`, ...FRONT, viewport: { width: 1440, height: 900 }, waitForText: /NT\$\s?18,000/ },
  // 轉租案件詳情的「轉租同意確認書的交付」區（#1051）：轉租契約書送簽後、業者取得了承租人的連結。測試環境不寄信，狀態是已取得連結，能再取得連結；案件成員區有更正 Email 的入口
  { name: '新版案件詳情的轉租同意確認書交付', path: (s) => `/cases/${s.consentCaseId}`, as: 'practice', ...OFFICIAL, waitForText: '轉租同意確認書的交付' },
  // 附件二的公開下載頁（#1053）：次承租人用手機開，不必登入，所以量觸控目標
  { name: '轉租同意確認書下載頁', path: (s) => s.consentLinkPath, ...FRONT, waitForText: '下載文件（PDF）' },
  { name: '轉租同意確認書下載頁（連結失效）', path: `/sublease-consent/${'A'.repeat(43)}`, ...FRONT, waitForText: '連結無法使用' },
  // 紙本簽署確認頁與代辦確認頁（#1537）：連結失效的畫面。可處理的畫面造不出連結（需要已簽的合約與代傳的謄本），改在 e2e/flows/design-system-public-confirm.e2e.ts 用固定的 API 回應量
  { name: '紙本簽署確認頁（連結失效）', path: `/confirm/${'A'.repeat(43)}`, ...FRONT, waitForText: '連結無法使用' },
  // 代辦確認頁讀不到確認連結時再讀補填連結（GET /api/proxy-confirm/<碼>/contact）。這支 API 在 src/lib/auth/session-gate.ts 的免登入規則內（#1687），沒有登入時也回 404，所以畫面顯示「連結無法使用」
  { name: '代辦確認頁（連結失效）', path: `/proxy-confirm/${'A'.repeat(43)}`, ...FRONT, waitForText: '連結無法使用' },
  // 屋主的申請連結頁（#1538）：連結失效的畫面。可處理的畫面要業者產生連結、屋主登入，改在 e2e/flows/design-system-owner-request.e2e.ts 走真的流程量
  { name: '屋主申請連結頁（連結失效）', path: `/request/${'A'.repeat(43)}`, ...FRONT, waitForText: '連結無法使用' },
];

/** 地圖的圖資改成空的，結果才不受外部服務影響。標籤、按鈕與說明都是頁面自己的元素，照常量得到。 */
async function stubMapTiles(page: Page): Promise<void> {
  await page.route('https://tiles.openfreemap.org/**', (route) =>
    route.request().url().endsWith('/planet')
      ? route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/empty/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14, attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> 資料來自 <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' } })
      : route.fulfill({ body: '' }),
  );
}

type Counts = Record<string, Record<string, number>>;

// next dev 的已用堆積超過上限的 80% 時會自行重啟（next/dist/server/lib/start-server.js）。
// 重啟當下的請求收到空回應或連線重設，也可能一直沒有回應，直到整個測試逾時（#834）。
// 這是開發伺服器的行為，不是頁面的錯，所以對這三種情況重試一次：空回應與連線錯誤，以及 goto 逾時。
// goto 逾時取 90 秒：正常首次編譯最慢約數十秒。第二次仍失敗，就讓測試失敗並寫出網址。其他錯誤直接丟出。
const GOTO_TIMEOUT_MS = 90_000;
const DEV_RESTART_ERRORS = /ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED|Timeout \d+ms exceeded/;

async function gotoSurvivingDevRestart(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url, { timeout: GOTO_TIMEOUT_MS });
  } catch (e) {
    if (!DEV_RESTART_ERRORS.test(String(e))) throw e;
    await page.waitForTimeout(3000);
    try {
      await page.goto(url, { timeout: GOTO_TIMEOUT_MS });
    } catch (second) {
      throw new Error(`開啟 ${url} 失敗：重試一次後仍沒有回應或連線失敗（${GOTO_TIMEOUT_MS / 1000} 秒逾時）。${String(second)}`);
    }
  }
}

/** 官方外框的違規：每個尺寸不對的元素算一項（official:元素名稱），捲動結構用 frame: 開頭的名稱（和後台外框同一份量法，只量視窗不捲動、單一捲動區、頁首不動）。基準全部是 0 */
async function officialShellViolations(page: Page, name: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const problem of await officialPartProblems(page, OFFICIAL_SHELL_PARTS)) {
    (officialFindings[name] ??= []).push(problem);
    const key = `official:${problem.startsWith('根字級') ? '根字級' : problem.split('：')[0]}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  // 捲動結構和後台外框同一份量法（e2e/helpers/frame.ts 的 official 模式）：視窗不捲動、只有一個主要捲動區、頁首捲動時不動
  Object.assign(counts, await frameViolations(page, 'official'));
  return counts;
}

/** 焦點不可見的元素清單（依頁面名稱）。失敗訊息附上，讓人不用開 trace 就知道是哪個元件 */
const focusFindings: Record<string, string[]> = {};
/** axe 違規的元素清單（依頁面名稱）：多於基準時附在失敗訊息上 */
const axeFindings: Record<string, string[]> = {};
/** 官方外框不符的部位與值（依頁面名稱）：official: 的項目多於基準時附在失敗訊息上，例如「組織：內距 …，官方 …」 */
const officialFindings: Record<string, string[]> = {};

async function measure(page: Page, target: Target, seeded: Seeded): Promise<Record<string, number>> {
  if (target.viewport) await page.setViewportSize(target.viewport);
  const load = async () => {
    await gotoSurvivingDevRestart(page, typeof target.path === 'string' ? target.path : target.path(seeded));
    await page.waitForLoadState('networkidle');
  };
  await load();
  if (target.waitForButton) await waitForButtonOrReload(page, { pageName: target.name, button: target.waitForButton, reload: load });
  if (target.waitForText) {
    const wait = () => page.getByText(target.waitForText as string | RegExp).first().waitFor({ timeout: 30_000 });
    try {
      await wait();
    } catch {
      // 開發伺服器重啟後資料可能還沒恢復：重新載入一次，仍等不到才失敗
      await load();
      await wait().catch((error: unknown) => {
        throw new Error(`「${target.name}」等不到文字 ${String(target.waitForText)}：開到的可能不是這一頁。${String(error)}`, { cause: error });
      });
    }
  }
  if (target.openRow) {
    const row = page.getByRole('button', { name: target.openRow });
    const panel = page.getByRole('dialog');
    await clickUntil(row, panel);
    // 摘要淡入時文字半透明，對比會量到中途的值。等動畫結束才量
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    // 清單保持可見：摘要開著時，點的那一列還在畫面上
    await expect(row).toBeVisible();
  }
  const axeFound: string[] = [];
  const counts: Record<string, number> = await axeCounts(page, axeFound);
  if (axeFound.length > 0) axeFindings[target.name] = axeFound;
  if (target.touch) {
    const small = await smallTouchTargetCount(page);
    if (small > 0) counts['touch-target-under-44px'] = small;
  }
  if (target.frame) Object.assign(counts, await frameViolations(page));
  if (target.official) Object.assign(counts, await officialShellViolations(page, target.name));
  const focusFound: string[] = [];
  const focus = await invisibleFocusCount(page, 30, focusFound);
  if (focus > 0) focusFindings[target.name] = focusFound;
  if (focus > 0) counts['focus-not-visible'] = focus;
  if (target.screenshot) await keepScreenshot(page, target.screenshot);
  return counts;
}

/** 量完之後拍一張 1280 寬的圖（#1394）。拍不成只印警告，不影響量測；不論成敗都把視窗改回原來的大小。 */
async function keepScreenshot(page: Page, file: string): Promise<void> {
  const original = page.viewportSize();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => document.fonts.ready);
    const dir = path.join(__dirname, '..', 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, file) });
  } catch (error) {
    console.warn(`留圖失敗（${file}），量測結果不受影響：${String(error)}`);
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

/** 這次要量的畫面。名稱對不上清單時失敗，不會默默少量。 */
function selectTargets(): Target[] {
  if (!process.env.USABILITY_ONLY) return TARGETS;
  const only = JSON.parse(process.env.USABILITY_ONLY) as string[];
  const selected = TARGETS.filter((t) => only.includes(t.name));
  expect(selected.map((t) => t.name).sort(), 'USABILITY_ONLY 的名稱必須都在清單裡，而且至少一個').toEqual([...only].sort());
  expect(only.length).toBeGreaterThan(0);
  return selected;
}

test('可用性基準：WCAG 2.2 AA、點擊目標、焦點可見', async ({ page, browser }) => {
  test.setTimeout(600_000);
  const pages = JSON.parse(fs.readFileSync(PAGES_FILE, 'utf8')) as Record<string, string[]>;
  expect(Object.keys(pages).sort(), '量測清單與 usability-pages.json 的畫面必須相同').toEqual(TARGETS.map((t) => t.name).sort());
  const targets = selectTargets();
  // 逐頁量測時，其他路由第一次編譯會讓 next dev 對開著的頁面送熱更新而整頁重載，
  // 打斷按 Tab 量焦點的 page.evaluate（Execution context was destroyed）。做法同五種業務（#940）。
  await muteDevServerReload(page.context());
  const property = await seedVerifiedProperty(page, browser, `E2E 可用性 ${uniqueSuffix()}`);
  const draft = await seedDraftWithCase(page, property.id);

  // 刊登掛在另一個物件，物件詳情量的仍然是沒有刊登的樣子
  // 地址不同於上一個物件：資產列表的摘要靠地址找列（#912）
  const listed = await seedVerifiedProperty(page, browser, `E2E 找租屋 ${uniqueSuffix()}`, '台北市大安區和平東路二段 101 號 3 樓');
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#8aa' } }).png().toBuffer();
  const listingId = await seedPublishedListing(page, listed.id, [photo, photo, photo]);
  const seeded: Seeded = { propertyId: property.id, ...draft, listingId, inquiryId: await seedInquiry(page, listingId), coOwnedCaseId: '', coOwnedContractId: '', masterLeaseDraftId: '', masterLeaseSentId: '', consentLinkPath: '', consentCaseId: '' };

  // 共有物件：第 2 列（王○華）是共有人。每次執行都新建，名稱帶隨機尾碼
  const coOwned = await seedProperty(page, `E2E 共有 ${uniqueSuffix()}`, '台北市大安區和平東路二段 102 號 3 樓');
  await verifyPropertyViaApi(page, browser, coOwned, { roster: TWO_HALVES_ROSTER });
  const coOwnedDraft = await seedDraftWithCase(page, coOwned.id);
  seeded.coOwnedCaseId = coOwnedDraft.caseId;
  seeded.coOwnedContractId = coOwnedDraft.contractId;

  // 業者的包租合約：屋主與業者各開一個身分，業者的身分給 as: 'practice' 的頁面用
  const owner = await startOwner(browser, 'usability');
  const practice = await startPractice(browser, { tag: 'usability', kinds: ['management', 'master_lease'] });
  try {
    await addPractitioner(browser, practice, 'rental_housing_manager');
    const managerId = await managerEmploymentId(practice);
    seeded.masterLeaseDraftId = (await seedMasterLease(browser, owner, practice, managerId, '包租草稿', false)).contractId;
    seeded.masterLeaseSentId = (await seedMasterLease(browser, owner, practice, managerId, '包租送簽', true)).contractId;
    const consent = await seedConsentLink(browser, owner, practice, managerId);
    seeded.consentLinkPath = consent.linkPath;
    seeded.consentCaseId = consent.caseId;

    await measureAll(targets, page, practice.page, browser, seeded);
  } finally {
    for (const actor of [owner, practice]) await actor.context.close().catch(() => undefined);
  }
});

/** targets 是這次要量的畫面（selectTargets）。沒選到的畫面仍執行 prepare，資料狀態才會和量全部時相同 */
async function measureAll(targets: Target[], page: Page, practicePage: Page, browser: Browser, seeded: Seeded): Promise<void> {
  const actual: Counts = {};
  for (const target of TARGETS) {
    if (target.prepare) await target.prepare(page, seeded);
    if (!targets.includes(target)) continue;
    if (target.anonymous) {
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
      await muteDevServerReload(context);
      const anon = await context.newPage();
      await stubMapTiles(anon);
      actual[target.name] = await measure(anon, target, seeded);
      await context.close();
    } else {
      const who = target.as === 'practice' ? practicePage : page;
      await who.setViewportSize({ width: 1440, height: 900 });
      actual[target.name] = await measure(who, target, seeded);
    }
  }

  if (process.env.USABILITY_UPDATE_BASELINE) {
    fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }

  const baseline: Counts = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const diffs: string[] = [];
  for (const target of targets) {
    const now = actual[target.name] ?? {};
    const before = baseline[target.name] ?? {};
    for (const key of new Set([...Object.keys(now), ...Object.keys(before)])) {
      const a = now[key] ?? 0;
      const b = before[key] ?? 0;
      if (a > b) diffs.push(`${target.name}：${key} 從 ${b} 增加到 ${a}，請修正（見 usability-baseline 的 checklist）${key === 'focus-not-visible' ? `。元素：${(focusFindings[target.name] ?? []).join('；')}` : key.startsWith('axe:') ? `。元素：${(axeFindings[target.name] ?? []).filter((x) => x.startsWith(key)).join('；')}` : key.startsWith('official:') ? `。不符：${(officialFindings[target.name] ?? []).filter((x) => x.startsWith(key.slice('official:'.length))).join('；')}` : ''}`);
      if (a < b) diffs.push(`${target.name}：${key} 從 ${b} 降到 ${a}，請把基準降下來`);
    }
  }
  expect(diffs, diffs.join('\n')).toEqual([]);
}

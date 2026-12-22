import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { checkItem, deskQueue, submitLicense } from '../baseline/seed';
import { createOwnerOrg, createPracticeOrg, newUserContext, signIn } from '../baseline/session';
import { seedVerifiedProperty, uniqueSuffix, type SeededProperty } from './api';

// 五種業務端到端測試（#857）的資料準備。
// 前置條件（登入、組織、業別核對、物件核對、申請的接受）走應用程式自己的 API；被測的行為走畫面，或走與畫面相同的 API。
// 每次執行的資料庫都是全新的記憶體 PGlite。名稱帶隨機尾碼，不依賴既有資料，也不依賴測試的執行順序。
// 所有時間由伺服器在寫入當下取，請求不帶時間（ADR-0115）；日期欄位（租期、交付日）相對於「今天」計算，不寫死年份。

/** API 呼叫的逾時：dev server 第一次編譯路由要數十秒，預設的 30 秒不夠。 */
const API_TIMEOUT = 120_000;

export interface Actor {
  context: BrowserContext;
  page: Page;
  email: string;
  orgName: string;
}

export interface PracticeActor extends Actor {
  taxId: string;
}

export type LicenseKind = 'management' | 'master_lease' | 'brokerage';
export type CertificateKind = 'rental_housing_manager' | 'real_estate_broker';

export interface ApiResult<T = Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  status: number;
  ok: boolean;
  body: T;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** 呼叫應用程式自己的 API，回狀態碼與 JSON。不丟例外，由呼叫端決定要不要接受。 */
export async function call<T = Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
  page: Page,
  method: Method,
  path: string,
  options: { data?: unknown; multipart?: Record<string, string | { name: string; mimeType: string; buffer: Buffer }> } = {},
): Promise<ApiResult<T>> {
  // dev server 記憶體接近門檻時會自己重啟，進行中的請求會斷線（ECONNRESET）。只有斷線才重試，等它重啟完。
  let response: Awaited<ReturnType<typeof page.request.fetch>> | undefined;
  for (let attempt = 1; !response; attempt += 1) {
    try {
      response = await page.request.fetch(path, { method, data: options.data, multipart: options.multipart, timeout: API_TIMEOUT });
    } catch (error) {
      if (attempt >= 4 || !/ECONNRESET|socket hang up|ECONNREFUSED/.test(String(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
  // E2E 的資料庫只有一條連線（PG_POOL_MAX=1）。編譯大頁面時請求會排隊，借連線逾時回 500。讀取可以安全重試。
  for (let attempt = 1; method === 'GET' && response.status() >= 500 && attempt <= 3; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    response = await page.request.fetch(path, { method, timeout: API_TIMEOUT });
  }
  const text = await response.text();
  let body: unknown = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  return { status: response.status(), ok: response.ok(), body: body as T };
}

/** 呼叫並要求成功。失敗時訊息帶出步驟名稱、狀態碼與回應。 */
export async function must<T = Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
  page: Page,
  what: string,
  method: Method,
  path: string,
  options: Parameters<typeof call>[3] = {},
): Promise<T> {
  const result = await call<T>(page, method, path, options);
  if (!result.ok) throw new Error(`${what}：${result.status} ${JSON.stringify(result.body).slice(0, 500)}`);
  return result.body;
}

const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' });

/** 臺北日期（YYYY-MM-DD），今天加上 `days` 天。 */
export function taipeiDate(days = 0): string {
  return dateFormat.format(new Date(Date.now() + days * 86_400_000));
}

// ---------------------------------------------------------------------------
// 平台營運者：業別與證書的核對

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const operatorPages = new WeakMap<Browser, Promise<Page>>();

function operatorOf(browser: Browser): Promise<Page> {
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

/** 營運者核對審核台上符合條件的未結項目，直到沒有為止。至少要核對一筆，否則等到逾時。 */
async function drainDesk(
  browser: Browser,
  type: 'license' | 'certificate' | 'employment',
  matches: (summary: { taxId?: string; partyName?: string }) => boolean,
): Promise<void> {
  const operator = await operatorOf(browser);
  let checked = 0;
  await expect(async () => {
    const items = (await deskQueue(operator)).filter((i) => i.type === type && matches(i.summary ?? {}));
    for (const item of items) {
      await checkItem(operator, item.id, type === 'license' ? 'license' : 'credential');
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  }).toPass({ timeout: 60_000 });
  // 同一個登錄人可能還有後續項目（證書核對後才會出現任職項目），再掃一輪
  const rest = (await deskQueue(operator)).filter((i) => i.type === type && matches(i.summary ?? {}));
  for (const item of rest) await checkItem(operator, item.id, type === 'license' ? 'license' : 'credential');
}

// ---------------------------------------------------------------------------
// 登入與組織

/** emailLocal：email @ 之前的部分。帳號的顯示名稱取自它（沒有改名的 API），所以走查給像人名的值。 */
export async function startOwner(browser: Browser, tag: string, emailLocal?: string): Promise<Actor> {
  const context = await newUserContext(browser);
  const page = await context.newPage();
  const email = `${emailLocal ?? `e2e-biz-owner-${tag}-${uniqueSuffix()}`}@example.com`;
  const orgName = `E2E 屋主 ${tag} ${uniqueSuffix()}`;
  await signIn(page, email);
  await createOwnerOrg(page, orgName);
  return { context, page, email, orgName };
}

let taxIdCounter = 0;
function uniqueTaxId(): string {
  taxIdCounter += 1;
  return String((Date.now() % 90_000_000) + 10_000_000 + taxIdCounter).slice(-8);
}

/** 業者組織：登錄執業主體，送出業別的登錄，平台營運者核對相符。 */
export async function startPractice(browser: Browser, options: { tag: string; kinds: LicenseKind[]; emailLocal?: string }): Promise<PracticeActor> {
  const context = await newUserContext(browser);
  const page = await context.newPage();
  const email = `${options.emailLocal ?? `e2e-biz-practice-${options.tag}-${uniqueSuffix()}`}@example.com`;
  const orgName = `E2E 業者 ${options.tag} ${uniqueSuffix()}`;
  const taxId = uniqueTaxId();
  await signIn(page, email);
  await createPracticeOrg(page, { name: orgName, taxId, entityType: 'company', kinds: options.kinds });
  for (const kind of options.kinds) await submitLicense(page, kind, `北市字第 ${taxId}${kind} 號`);
  await drainDesk(browser, 'license', (s) => s.taxId === taxId);
  return { context, page, email, orgName, taxId };
}

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let certificateCounter = 0;

/** 業者登錄一位專任人員的證書與任職，平台營運者核對證書與任職。 */
export async function addPractitioner(browser: Browser, practice: PracticeActor, kind: CertificateKind): Promise<void> {
  certificateCounter += 1;
  const serial = String(Date.now() % 1_000_000).padStart(6, '0') + String(certificateCounter % 10);
  const me = await must<{ data: { notice: { version: number } } }>(practice.page, '讀個資告知版本', 'GET', '/api/practitioner/me');
  await must(practice.page, '同意個資告知', 'POST', '/api/practitioner/consent', { data: { decision: 'agree', version: me.data.notice.version } });
  await must(practice.page, `登錄證書 ${kind}`, 'POST', '/api/practitioner/certificates', {
    multipart: {
      certificateKind: kind,
      certYear: '112',
      certWord: kind === 'real_estate_broker' ? '北市經紀' : '內授營',
      certSerial: serial,
      issuedOn: '2026-06-30',
      validUntil: '2030-06-30',
      startedOn: '2026-07-01',
      files: { name: 'cert.png', mimeType: 'image/png', buffer: TINY_PNG },
    },
  });
  const partyName = practice.email.split('@')[0];
  // 證書核對之後，任職項目才能核對，所以分兩輪
  await drainDesk(browser, 'certificate', (s) => s.partyName === partyName);
  await drainDesk(browser, 'employment', (s) => s.partyName === partyName);
}

/** 業者的租賃住宅管理人員任職 ID（接受委託管理、包租申請時指派）。 */
export async function managerEmploymentId(practice: PracticeActor): Promise<string> {
  const body = await must<{ data: Array<{ employment_id: string }> }>(practice.page, '管理人員候選', 'GET', '/api/mandate-requests/manager-candidates');
  expect(body.data.length, '業者要有可簽章的管理人員').toBeGreaterThan(0);
  return body.data[0].employment_id;
}

/** 業者的不動產經紀人任職 ID（接受委託租賃申請、發布刊登時指派）。 */
export async function brokerEmploymentId(practice: PracticeActor): Promise<string> {
  const body = await must<{ data: Record<string, any> }>(practice.page, '我的證書', 'GET', '/api/practitioner/me'); // eslint-disable-line @typescript-eslint/no-explicit-any
  const employments = (body.data.employments ?? body.data.orgEmployments ?? []) as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const broker = employments.find((e) => (e.certificateKind ?? e.certificate_kind) === 'real_estate_broker' && (e.state ?? e.status) === 'verified');
  if (!broker) throw new Error(`找不到已驗證的經紀人任職：${JSON.stringify(body.data).slice(0, 600)}`);
  return (broker.employmentId ?? broker.id) as string;
}

// ---------------------------------------------------------------------------
// 物件與申請

export async function ownerProperty(browser: Browser, owner: Actor, name: string, address = '台北市大安區和平東路二段 100 號 3 樓'): Promise<SeededProperty> {
  // dev server 記憶體接近門檻時會自己重啟，seedVerifiedProperty 的直接請求會斷線（ECONNRESET）。斷線時等它重啟完，換個名字重做一次
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await seedVerifiedProperty(owner.page, browser, attempt === 1 ? name : `${name} 重試${attempt}`, address);
    } catch (error) {
      if (attempt >= 3 || !/ECONNRESET|socket hang up|ECONNREFUSED/.test(String(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
}

export interface AcceptedRequest {
  requestId: string;
  /** 業者組織自己的物件 ID（接受申請後出現，來源是這份申請）。 */
  practicePropertyId: string;
}

/**
 * 業者產生申請連結，屋主綁定、同意送出者資料告知、選租賃單位送出，業者接受並指派專任人員。
 * 回傳時申請是「已接受」，業者組織已有來源是這份申請的物件。
 */
export async function acceptedRequest(
  owner: Actor,
  practice: PracticeActor,
  options: { kind: 'management' | 'master_lease' | 'letting_mandate'; property: SeededProperty; employmentId: string },
): Promise<AcceptedRequest> {
  const created = await must<{ data: { id: string; link_path: string } }>(practice.page, '產生申請連結', 'POST', '/api/mandate-requests', {
    data: { kind: options.kind },
  });
  const requestId = created.data.id;
  const code = created.data.link_path.split('/').pop() as string;
  await must(owner.page, '屋主綁定連結', 'POST', `/api/mandate-requests/link/${code}/claim`, { data: {} });
  const notice = await must<{ data: { version: number } }>(owner.page, '讀送出者資料告知', 'GET', `/api/mandate-requests/${requestId}/principal-notice`);
  await must(owner.page, '同意送出者資料告知', 'POST', `/api/mandate-requests/${requestId}/principal-notice`, {
    data: { decision: 'agree', version: notice.data.version },
  });
  const groups = await must<{ data: Array<{ units: Array<{ name: string; rental_unit_id: string }> }> }>(owner.page, '屋主的物件列表', 'GET', '/api/properties?group=object');
  const unit = groups.data.flatMap((g) => g.units).find((u) => u.name === options.property.name);
  if (!unit) throw new Error(`屋主的物件列表找不到 ${options.property.name}`);
  await must(owner.page, '屋主送出申請', 'POST', `/api/mandate-requests/${requestId}/submit`, { data: { unit_ids: [unit.rental_unit_id] } });
  await must(practice.page, '業者接受申請', 'POST', `/api/mandate-requests/${requestId}/accept`, { data: { manager_employment_id: options.employmentId } });
  const list = await must<{ data: Array<{ id: string; source: { request_id: string } | null }> }>(practice.page, '業者的物件列表', 'GET', '/api/properties');
  const mine = list.data.find((p) => p.source?.request_id === requestId);
  if (!mine) throw new Error(`業者的物件列表沒有來源是申請 ${requestId} 的物件：${JSON.stringify(list.data).slice(0, 400)}`);
  return { requestId, practicePropertyId: mine.id };
}

// ---------------------------------------------------------------------------
// 合約：欄位、簽署區、審閱期、送簽、簽署

export interface PractitionerSeat {
  ruleId: string;
  entityId: string;
  practitionerId: string;
  partySignerId: string;
}

/** 送簽預覽裡可指派的專任人員席位。 */
export async function practitionerSeat(page: Page, contractId: string, seatMatch?: (ruleId: string) => boolean): Promise<PractitionerSeat> {
  const body = await must<{ data: { options: { seats: Array<{ ruleId: string; entities: Array<{ id: string; practitioners: Array<{ id: string }>; partySigners: Array<{ id: string }> }> }> } } }>(
    page,
    '指派選項',
    'GET',
    `/api/contracts/${contractId}/practitioners`,
  );
  const seat = body.data.options.seats.find((s) => (seatMatch ? seatMatch(s.ruleId) : true));
  const entity = seat?.entities.find((e) => e.practitioners.length > 0 && e.partySigners.length > 0);
  if (!seat || !entity) throw new Error(`沒有可指派的專任人員：${JSON.stringify(body.data.options).slice(0, 600)}`);
  return { ruleId: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id };
}

export async function assignPractitioner(page: Page, contractId: string, seat: PractitionerSeat): Promise<void> {
  await must(page, '指派專任人員', 'PUT', `/api/contracts/${contractId}/practitioners`, {
    data: { assignments: [{ slot: seat.ruleId, entityId: seat.entityId, practitionerId: seat.practitionerId, partySignerId: seat.partySignerId }] },
  });
}

/** 記錄交付契約全文的日期。瀏覽器的時間固定在 2026-11-10（playwright.config.ts），畫面用它判審閱期，所以交付日要早得多。租賃、轉租、委託管理與委託租賃的線上送簽要滿三個曆日。 */
export async function deliverReview(page: Page, contractId: string): Promise<void> {
  await must(page, '記錄交付日', 'POST', `/api/contracts/${contractId}/review-delivery`, { data: { delivered_on: taipeiDate(-60) } });
}

export async function pdfPageCount(page: Page, contractId: string): Promise<number> {
  const response = await page.request.get(`/api/contracts/${contractId}/pdf`, { timeout: API_TIMEOUT });
  if (!response.ok()) throw new Error(`讀合約 PDF 失敗：${response.status()}`);
  return (await PDFDocument.load(await response.body())).getPageCount();
}

export const signBox = { w: 0.2, h: 0.06 };

/**
 * 建立案件與第一份合約草稿：與畫面的建立入口送出的請求相同（POST /api/contracts，#955）。
 * 舊的建約精靈與申請頁的擬約按鈕不再有畫面入口，新版的建立入口由 #946 補上；在那之前資料準備走 API。
 */
export async function createDraft(
  page: Page,
  body: { case_kind: 'lease' | 'master_lease' | 'sublease' | 'management' | 'letting_mandate'; property_id?: string; request_id?: string; rental_unit_id?: string },
): Promise<{ contractId: string; caseId: string }> {
  const created = await must<{ data: { id: string; case_id: string } }>(page, `建立${body.case_kind}案件與草稿`, 'POST', '/api/contracts', { data: body });
  return { contractId: created.data.id, caseId: created.data.case_id };
}

export async function sendContract(page: Page, contractId: string): Promise<void> {
  await must(page, '合約送簽', 'POST', `/api/contracts/${contractId}/send`);
}

/** 模擬簽署服務商的事件（mock 模式）。 */
export async function advanceContract(page: Page, contractId: string, event: 'signed' | 'completed' | 'declined'): Promise<void> {
  await must(page, `模擬簽署事件 ${event}`, 'POST', '/api/mock/advance', { data: { contract_id: contractId, event } });
}

export interface CaseSummary {
  id: string;
  state: string;
  kind?: string;
}

export async function caseState(page: Page, caseId: string): Promise<string> {
  const body = await must<{ data: { case?: { state: string }; state?: string } }>(page, '讀案件', 'GET', `/api/cases/${caseId}`);
  return (body.data.case?.state ?? body.data.state) as string;
}

/** 讀得出來的單頁 PDF。不動產說明書上傳時，伺服器會檢查檔案讀得開。 */
export async function blankPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage();
  return Buffer.from(await doc.save());
}

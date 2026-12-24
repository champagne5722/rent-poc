import { expect, type Page } from '@playwright/test';
import { deskMissingMessage } from '../../scripts/ci/demo-walkthrough-core.mjs';
import { seedProperty } from '../helpers/api';
import { must, taipeiDate } from '../helpers/business';
import { chooseOption, clickUntil, visit } from '../helpers/ui';
import { unitEntries, type FieldEntry } from './draft-ui';

// 走查（#1278）共用的步驟。五種業務走查（five-businesses.walk.ts）、屋主自租走查（self-rental.walk.ts）與委託代管走查（managed-lease.walk.ts）
// 做同一件事的地方只寫一份，放在這裡：
// - 案件的建立入口與送簽、生效的畫面操作（createFlowSteps）。
// - 委託人填聯絡資料、委託管理草稿的欄位清單。
// - 屋主登錄物件、平台營運者核對（屋主自租與委託代管的前兩段）。
// - 一段畫面步驟走不通時，記成失敗並用 API 接續（screenGroup）。
// 選擇器只用角色、文字與 label（docs/agents/implementing.md「寫新測試的規則」）。

/** 一個業務的步驟記錄器（scripts/ci/demo-walkthrough-core.mjs 的 business 回呼參數）。 */
export interface Walk {
  skip(label: string, reason: string): void;
  step(label: string, mode: 'screen' | 'api', run: () => Promise<void>, options?: { shot?: boolean; shotId?: string; gap?: string; timeoutMs?: number; keepGoing?: boolean }): Promise<boolean>;
}

/** 一段畫面步驟：依序走，任一步失敗就記成失敗，接著用 API 補完這一段（標明「用 API 接續」），後面的段照走。 */
export async function screenGroup(
  b: Walk,
  steps: Array<[label: string, run: () => Promise<void>, options?: { shotId?: string; timeoutMs?: number }]>,
  fallback: { label: string; run: () => Promise<void> },
): Promise<boolean> {
  for (const [label, run, options] of steps) {
    if (!(await b.step(label, 'screen', run, { shot: true, keepGoing: true, ...options }))) {
      await b.step(`用 API 接續：${fallback.label}`, 'api', fallback.run, { gap: `「${label}」在畫面上走不通，用 API 接續（這一步仍記成失敗）` });
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// 讀回資料（不是被驗收的步驟）

/** 合約所屬的案件編號。 */
export async function caseOfContract(page: Page, contractId: string): Promise<string> {
  const list = await must<{ data: Array<{ id: string }> }>(page, '案件列表', 'GET', '/api/cases');
  for (const row of list.data) {
    const detail = await must<{ data: { contracts?: Array<{ id: string }> } }>(page, '讀案件', 'GET', `/api/cases/${row.id}`);
    if ((detail.data.contracts ?? []).some((c) => c.id === contractId)) return row.id;
  }
  throw new Error(`找不到合約 ${contractId} 所屬的案件`);
}

export async function caseState(page: Page, caseId: string): Promise<string> {
  return (await must<{ data: { case: { state: string } } }>(page, '讀案件', 'GET', `/api/cases/${caseId}`)).data.case.state;
}

// ---------------------------------------------------------------------------
// 案件的建立入口、送簽與生效。on：讓步驟的截圖用這個頁面。

export function createFlowSteps(on: (page: Page) => Page) {
  /** 案件詳情載入完成：「文件項目」區出現。 */
  async function openCase(page: Page, caseId: string): Promise<void> {
    await visit(on(page), `/cases/${caseId}`);
    await expect(page.getByText('文件項目').first()).toBeVisible({ timeout: 60_000 });
  }

  async function contractIdFromUrl(page: Page): Promise<string> {
    await page.waitForURL(/\/contracts\/[^/?#]+/, { timeout: 60_000 });
    return new URL(page.url()).pathname.split('/')[2];
  }

  /** 資產列表：列尾的「發起流動」選單。回傳選單打開的狀態；選項由呼叫端點。 */
  async function openListFlowMenu(page: Page, address: string): Promise<void> {
    await visit(on(page), '/properties');
    const row = page.locator('[data-list-row]').filter({ hasText: address }).first();
    await expect(row).toBeVisible({ timeout: 60_000 });
    await row.getByRole('button', { name: /^發起流動/ }).click();
    await expect(page.getByRole('menuitem').first()).toBeVisible();
  }

  /** 資產詳情：頁首的「發起流動」選單。 */
  async function openDetailFlowMenu(page: Page, assetId: string): Promise<void> {
    await visit(on(page), `/properties/${assetId}`);
    await page.getByRole('button', { name: '發起流動', exact: true }).click();
    await expect(page.getByRole('menuitem').first()).toBeVisible();
  }

  /** 選選單項目，打開「新增案件」對話框。 */
  async function openCreateDialog(page: Page, kindLabel: string): Promise<void> {
    const item = page.getByRole('menuitem', { name: `新增${kindLabel}` });
    await expect(item, `選單沒有「新增${kindLabel}」`).toBeVisible();
    await item.click();
    await expect(page.getByRole('dialog', { name: '新增案件' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: '新增案件' }).getByRole('button', { name: `新增${kindLabel}`, exact: true }), `「新增${kindLabel}」按鈕沒有啟用`).toBeEnabled({ timeout: 60_000 });
  }

  /** 在對話框按建立，導到新草稿的文件頁，回傳合約編號。 */
  async function submitCreate(page: Page, kindLabel: string): Promise<string> {
    await page.getByRole('dialog', { name: '新增案件' }).getByRole('button', { name: `新增${kindLabel}`, exact: true }).click();
    const id = await contractIdFromUrl(page);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
    return id;
  }

  /** 文件頁按「送簽」，打開確認視窗（截圖要看得到視窗）。 */
  async function openSendConfirm(page: Page, contractId: string): Promise<void> {
    await visit(on(page), `/contracts/${contractId}`);
    await page.getByRole('button', { name: '送簽', exact: true }).click();
    await expect(page.getByRole('alertdialog').getByRole('button', { name: '確認送簽' })).toBeVisible();
  }

  /** 按「確認送簽」，案件進入簽署中，文件頁換成送出後的畫面。 */
  async function confirmSend(page: Page, caseId: string): Promise<void> {
    await page.getByRole('alertdialog').getByRole('button', { name: '確認送簽' }).click();
    await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('signing');
    await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 30_000 });
  }

  /** 案件頁寫「生效中」。 */
  async function expectActiveOnScreen(page: Page, caseId: string): Promise<void> {
    await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('active');
    await openCase(page, caseId);
    // 只比對案件自己的狀態標示（頁首的標籤，整段文字就是「生效中」）：全頁文字比對會被其他處的「生效中」蓋過，
    // 例如轉租頁的前提案件。標籤必須在頁面上方，在「文件項目」之前。
    const badge = page.getByText('生效中', { exact: true }).first();
    await expect(badge).toBeVisible();
    const [badgeBox, itemsBox] = [await badge.boundingBox(), await page.getByText('文件項目').first().boundingBox()];
    expect(badgeBox && itemsBox && badgeBox.y < itemsBox.y, '案件自己的狀態標示在「文件項目」之前').toBe(true);
  }

  return { openCase, contractIdFromUrl, openListFlowMenu, openDetailFlowMenu, openCreateDialog, submitCreate, openSendConfirm, confirmSend, expectActiveOnScreen };
}

// ---------------------------------------------------------------------------
// 委託管理：委託人填聯絡資料、草稿欄位

export const STATUS_ANNEX: FieldEntry = { path: ['statusAnnex'], value: 'all-normal', kind: 'status-annex' };

/**
 * 委託人本人在自己的案件頁填聯絡資料、選電子通知的同意（#1321）：業者不能代選，所以走屋主的畫面。
 * 呼叫前，頁面已經在委託人的案件頁（只用角色、文字與 label 找。這一頁只有委託人資料卡能填，欄位名稱不重複）。
 */
export async function fillMandatorContact(op: Page): Promise<void> {
  const registered = op.getByLabel('戶籍地址', { exact: true });
  await expect(registered, '委託人資料卡的欄位出現').toBeEditable({ timeout: 30_000 });
  await registered.fill('台北市中正區某路 1 號');
  await op.getByLabel('通訊地址', { exact: true }).fill('台北市中正區某路 2 號');
  await op.getByLabel('聯絡電話', { exact: true }).fill('0912-345-678');
  // antd 的單選：原生 input 隱藏在樣式之下，照 e2e/flows/ownership-review.e2e.ts 用角色加名稱 check()
  await op.getByRole('radiogroup', { name: '以契約記載的電子郵件信箱收受通知' }).getByRole('radio', { name: '同意', exact: true }).check();
  await op.getByRole('radiogroup', { name: '以平台的站內通知收受通知' }).getByRole('radio', { name: '不同意', exact: true }).check();
  await op.getByRole('button', { name: /儲\s?存/ }).click();
  await expect(op.getByRole('status').filter({ hasText: '已儲存' }), '存檔後顯示已儲存').toBeVisible({ timeout: 30_000 });
}

/** 委託管理草稿要填的契約欄位。委託管理的租賃單位欄位的編號在畫面上，所以要讀畫面（unitEntries）。 */
export async function managementFieldEntries(pp: Page): Promise<FieldEntry[]> {
  return [
    { path: ['termStart'], value: taipeiDate(0) },
    { path: ['termEnd'], value: taipeiDate(364) },
    { path: ['feeMode'], value: 'rent_percentage' },
    { path: ['feeValue'], value: 8 },
    { path: ['managementTerms', 'feePeriodMonths'], value: 1 },
    { path: ['managementTerms', 'feePayDay'], value: 5 },
    { path: ['managementTerms', 'feePayMethods'], value: ['other'], kind: 'checks' },
    { path: ['managementTerms', 'feeOtherNote'], value: '現金給付' },
    { path: ['managementTerms', 'dunningDays'], value: 7 },
    { path: ['managementTerms', 'reviewDays'], value: 3 },
    { path: ['mandatary', 'representative'], value: '陳代表' },
    { path: ['mandatary', 'registeredAddress'], value: '台北市信義區某路 2 號' },
    { path: ['mandatary', 'phone'], value: '0223456789' },
    { path: ['manager', 'mailingAddress'], value: '台北市信義區某路 2 號' },
    { path: ['manager', 'phone'], value: '0223456789' },
    ...(await unitEntries(pp)),
    STATUS_ANNEX,
  ];
}

// ---------------------------------------------------------------------------
// 屋主登錄物件、平台營運者核對（屋主自租與委託代管的前兩段）

/** 最小的 PDF 檔頭。伺服器端以內容判斷類型，只認開頭的 %PDF。 */
export const TRANSCRIPT = { name: '測試用第二類謄本.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%E2E 測試用謄本\n') };
/** 屋主主張的所有權人，與審核台判定時填的遮罩姓名。 */
export const CLAIMED_OWNER = '王大明';
export const HOLDER_MASKED = '王○明';

export interface PropertyRegistration {
  /** 讓步驟的截圖用這個頁面。 */
  on: (page: Page) => Page;
  /** 屋主目前用的頁面。步驟逾時時會換新頁，所以每次讀當下的值。 */
  ownerPage: () => Page;
  propertyName: string;
  address: string;
  buildingNo: string;
  shotIds: { form: string; sent: string };
  /** 登錄申請建好（畫面或 API）時呼叫。 */
  onRegistered: (property: { id: string; buildingNo: string }) => void;
  /** 目前登錄的物件。還沒登錄時 id 是空字串。 */
  current: () => { id: string; buildingNo: string };
}

/** 屋主登錄物件：填資料、同意個資告知、上傳謄本。走不通時用 API 接續。 */
export async function runPropertyRegistration(b: Walk, input: PropertyRegistration): Promise<boolean> {
  const { on, ownerPage, propertyName, address, buildingNo, shotIds } = input;
  const label = '1.';
  return screenGroup(
    b,
    [
      [`${label} 資產列表按「新增物件」：登錄物件頁`, async () => {
        const page = on(ownerPage());
        await visit(page, '/properties');
        await clickUntil(page.getByRole('link', { name: '新增物件' }).or(page.getByRole('button', { name: '新增物件' })).first(), page.getByRole('heading', { name: '登錄物件' }));
        await expect(page).toHaveURL(/\/properties\/new/);
      }],
      [`${label} 填基本資料與建號`, async () => {
        const page = ownerPage();
        await page.getByLabel('物件名稱').fill(propertyName);
        await page.getByLabel('完整地址').fill(address);
        await page.getByLabel('預設租金（元/月）').fill('18000');
        await chooseOption(page.getByLabel('縣市'), '臺北市');
        await chooseOption(page.getByLabel('鄉鎮市區'), '大安區');
        await chooseOption(page.getByLabel('段小段'), /（0021）$/);
        await page.getByLabel('建號').fill(buildingNo);
        // 座標選填。填了，刊登的位置欄才有「使用這個位置」的建議
        await page.getByLabel('緯度（選填）').fill('25.0262');
        await page.getByLabel('經度（選填）').fill('121.5435');
        await page.getByLabel('經度（選填）').blur();
      }, { shotId: shotIds.form }],
      [`${label} 按「送出登錄申請」：登錄申請詳情`, async () => {
        const page = ownerPage();
        await page.getByRole('button', { name: '送出登錄申請' }).click();
        await page.waitForURL(/\/registrations\/[^/?#]+/, { timeout: 60_000 });
        input.onRegistered({ id: new URL(page.url()).pathname.split('/')[2], buildingNo });
        await expect(page.getByText('這是一份登錄申請')).toBeVisible({ timeout: 60_000 });
      }],
      [`${label} 個資告知按「同意並繼續」`, async () => {
        const page = ownerPage();
        await clickUntil(page.getByRole('button', { name: '同意並繼續' }), page.getByText(/你已同意「/));
      }],
      [`${label} 選謄本檔、填所有權人與取得時間，按「送出謄本」：等待平台核對`, async () => {
        const page = ownerPage();
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: '選擇檔案' }).click();
        await (await chooser).setFiles(TRANSCRIPT);
        await page.getByLabel('你主張的所有權人').fill(CLAIMED_OWNER);
        // 日期欄位按 Enter 會直接送出表單，所以填完改用失去焦點讓日期生效（同 e2e/flows/ownership-review.e2e.ts）
        await page.getByLabel('謄本取得時間').fill(taipeiDate(-3));
        await page.getByLabel('謄本取得時間').blur();
        await page.getByRole('button', { name: '送出謄本' }).click();
        await expect(page.getByText('文件已送出，等待平台核對').first()).toBeVisible({ timeout: 60_000 });
      }, { shotId: shotIds.sent }],
    ],
    {
      label: '登錄物件並送出謄本',
      run: async () => {
        const page = ownerPage();
        if (!input.current().id) {
          const seeded = await seedProperty(page, propertyName, address);
          input.onRegistered({ id: seeded.id, buildingNo: seeded.buildingNo });
        }
        const propertyId = input.current().id;
        const own = await must<{ data: { consent: { version: number; agreed: boolean }; can_submit: boolean } }>(page, '讀出租權源', 'GET', `/api/properties/${propertyId}/ownership`);
        if (!own.data.consent.agreed) await must(page, '同意個資告知', 'POST', `/api/properties/${propertyId}/ownership/consent`, { data: { decision: 'agree', version: own.data.consent.version } });
        if (own.data.can_submit) await must(page, '上傳謄本', 'POST', `/api/properties/${propertyId}/ownership`, { multipart: { claimed_owner: CLAIMED_OWNER, acquired_at: taipeiDate(-3), file: TRANSCRIPT } });
      },
    },
  );
}

export interface OperatorVerification {
  on: (page: Page) => Page;
  /** 營運者目前用的頁面。 */
  deskPage: () => Page;
  /** 屋主組織的名稱：審核台的待核對沒有搜尋，用它找到這次自己建的那一列。 */
  owner: () => { orgName: string };
  current: () => { buildingNo: string };
  confirmShotId: string;
}

/** 平台營運者在審核台判定出租權源相符。走不通時用 API 接續。 */
export async function runOperatorVerification(b: Walk, input: OperatorVerification): Promise<boolean> {
  const { on, deskPage } = input;
  const label = '2.';
  return screenGroup(
    b,
    [
      [`${label} 營運者的審核台：待核對有這一筆`, async () => {
        const page = on(deskPage());
        const owner = input.owner();
        await visit(page, '/desk');
        // 待核對最多 200 筆、舊的在前，畫面沒有搜尋或篩選：找不到時寫明清單筆數，不讓人以為只是慢
        const mine = page.getByRole('listitem').filter({ hasText: owner.orgName }).first();
        if (!(await mine.waitFor({ timeout: 60_000 }).then(() => true, () => false))) {
          const queue = await must<{ data: { items: unknown[] } }>(page, '讀審核台佇列', 'GET', '/api/desk/queue?status=open');
          throw new Error(deskMissingMessage(owner.orgName, queue.data.items.length));
        }
      }],
      [`${label} 開核對畫面，判定建號與名義人相符、填所有權部與理由，按「送出判定」：確認視窗`, async () => {
        const page = deskPage();
        const owner = input.owner();
        await page.getByRole('listitem').filter({ hasText: owner.orgName }).first().getByRole('link').first().click();
        await page.waitForURL(/\/desk\/ownership\//, { timeout: 60_000 });
        await expect(page.getByRole('heading', { name: '出租權源核對' })).toBeVisible({ timeout: 60_000 });
        await page.getByRole('radio', { name: '建號相符' }).check();
        await page.getByRole('radio', { name: '名義人相符' }).check();
        await page.getByLabel('謄本列印日期').fill(taipeiDate(-3));
        await page.getByRole('radio', { name: '單獨所有' }).check();
        await page.getByLabel('第 1 列的登記次序').fill('0001');
        await page.getByLabel('第 1 列的遮罩姓名').fill(HOLDER_MASKED);
        await page.getByLabel('判定理由').fill('測試資料：建號與名義人都和謄本相符');
        await page.getByRole('button', { name: '送出判定' }).click();
        await expect(page.getByRole('dialog', { name: '確認判定結果' }).getByRole('button', { name: '確認送出判定' })).toBeVisible({ timeout: 30_000 });
      }, { shotId: input.confirmShotId }],
      [`${label} 按「確認送出判定」：回到審核台`, async () => {
        const page = deskPage();
        const owner = input.owner();
        await page.getByRole('dialog', { name: '確認判定結果' }).getByRole('button', { name: '確認送出判定' }).click();
        await page.waitForURL(/\/desk$/, { timeout: 60_000 });
        await expect(page.getByRole('listitem').filter({ hasText: owner.orgName })).toHaveCount(0, { timeout: 30_000 });
      }],
    ],
    {
      label: '營運者判定通過',
      run: async () => {
        const page = deskPage();
        const owner = input.owner();
        const { buildingNo } = input.current();
        const queue = await must<{ data: { items: Array<{ id: string; type: string; summary: { claimedKey?: { buildingNo: string }; claimantOrgName?: string } }> } }>(page, '讀審核台佇列', 'GET', '/api/desk/queue?status=open');
        // 只判定這次自己建的屋主組織送的項目：示範站的審核台有別人的待核對項目，建號可能相同
        const item = queue.data.items.find((i) => i.type === 'leasing_authority' && i.summary.claimantOrgName === owner.orgName && new RegExp(`^0*${buildingNo}$`).test(i.summary.claimedKey?.buildingNo ?? ''));
        if (!item) throw new Error(`${deskMissingMessage(owner.orgName, queue.data.items.length)}（建號 ${buildingNo}）`);
        await must(page, '營運者判定', 'POST', `/api/desk/ownership/${item.id}/decision`, {
          data: { key_match: true, holder_match: true, holder_masked: HOLDER_MASKED, reason: '測試資料：文件相符', roster: { printed_on: taipeiDate(-3), ownership_type: 'sole', rows: [{ registration_seq: '0001', holder_masked: HOLDER_MASKED, share_num: null, share_den: null, is_applicant: true }] } },
        });
      },
    },
  );
}

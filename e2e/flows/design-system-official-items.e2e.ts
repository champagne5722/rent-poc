import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createPracticeOrg, newUserContext, signIn } from '../baseline/session';
import { submitLicense } from '../baseline/seed';
import { READY_FIELDS, uniqueSuffix } from '../helpers/api';
import { defaultManagementStatusAnnex } from '../../src/lib/status-annex';
import {
  acceptedRequest,
  addPractitioner,
  advanceContract,
  assignPractitioner,
  createDraft,
  deliverReview,
  managerEmploymentId,
  must,
  ownerProperty,
  pdfPageCount,
  practitionerSeat,
  sendContract,
  signBox,
  startOwner,
  startPractice,
  taipeiDate,
  type Actor,
  type PracticeActor,
} from '../helpers/business';
import { PROTOTYPES } from '../../src/lib/design-system/catalog';
import { NO_ITEM_PROTOTYPES, OFFICIAL_ITEM_PROTOTYPES, itemLayoutProblems, itemStyles, officialItemProblems, restoreOldItemRules, unscopeItemRules } from '../helpers/official-items';
import { pageShot } from '../helpers/visual-baseline';
import { visit } from '../helpers/ui';

// 清單元件（Item、ItemGroup）的外觀（#1709）。
// theme-reui.css 的四條清單規則改成排除有 data-official 的頁：這些頁的清單回到官方元件的間距、邊框與圓角，其他頁維持舊外觀。
// 這裡量瀏覽器算出的樣式：
// 1. 正式的案件詳情（唯一有 data-official 又畫清單的正式頁）與展示站的原型，清單等於官方元件的值。
// 2. 沒有 data-official 的頁（審核台，舊外觀）維持原樣：有沒有排除條件，算出來的樣式都一樣。
// 每一種量測都有「故意弄壞會失敗」的自我檢查：把排除條件從建置出的樣式拿掉（等於修改前），官方頁的量測必須失敗。
// 同一個做法也拍正式頁「修改前」的截圖，和「修改後」並排看。假資料，只建草稿與 mock 送簽。
// 截圖存成 e2e/screenshots/design-system-official-items-*.png，由 CI 的 design-system-screenshots 產物上傳。

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

const WIDTHS = [1280, 1440] as const;
const sfx = uniqueSuffix();
let owner: Actor;
let practice: PracticeActor;
let operator: { context: BrowserContext; page: Page };
const contexts: BrowserContext[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  owner = await startOwner(browser, 'items');
  contexts.push(owner.context);
  const context = await newUserContext(browser, { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  contexts.push(context);
  const page = await context.newPage();
  await signIn(page, process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com');
  operator = { context, page };
});

test.afterAll(async () => {
  for (const context of [...contexts, practice?.context].filter(Boolean)) await context!.close().catch(() => undefined);
});

/** 用 2 倍的視窗開同一個登入身分，截圖給人看。 */
async function sharp(browser: Browser, actor: Actor): Promise<Page> {
  const context = await newUserContext(browser, { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  contexts.push(context);
  await context.addCookies(await actor.context.cookies());
  return context.newPage();
}

/**
 * 一種正式頁的量測與截圖：修改後量官方值與版面，修改前（樣式弄回舊的）量測必須失敗。
 * 兩次都在 1280 與 1440 寬拍整頁。
 */
async function checkFormalPage(page: Page, name: string, expected: { sections: readonly string[] }): Promise<void> {
  for (const section of expected.sections) await expect(page.getByRole('heading', { name: section, level: 2 })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-official] [data-slot="item"]').first()).toBeVisible();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect.soft(await officialItemProblems(page), `${name} ${width}：清單不是官方元件的值`).toEqual([]);
    expect.soft(await itemLayoutProblems(page), `${name} ${width}：清單擠壞、重疊或雙重邊框`).toEqual([]);
    await pageShot(page, { path: `e2e/screenshots/design-system-official-items-${name}-after-${width}.png` });
  }
  await restoreOldItemRules(page);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await officialItemProblems(page), `${name} ${width}：自我檢查。把排除條件拿掉之後，量測應該抓到`).not.toEqual([]);
    await pageShot(page, { path: `e2e/screenshots/design-system-official-items-${name}-before-${width}.png` });
  }
}

test('正式頁的案件詳情（屋主主辦）：草稿與簽署中的文件項目是官方清單', async ({ browser }) => {
  test.setTimeout(600_000);
  const draft = await leaseCase(browser, `清單草稿${sfx}`, false);
  const signing = await leaseCase(browser, `清單簽署中${sfx}`, true);
  for (const [name, caseId] of [['host-draft', draft], ['host-signing', signing]] as const) {
    const page = await sharp(browser, owner);
    await visit(page, `/cases/${caseId}`);
    await checkFormalPage(page, name, { sections: ['到簽約的文件項目'] });
  }
});

test('正式頁的案件詳情（業者主辦）：成員看到的合約文件、主辦看到的前提案件是官方清單', async ({ browser }) => {
  test.setTimeout(900_000);
  practice = await startPractice(browser, { tag: 'items', kinds: ['management'] });
  await addPractitioner(browser, practice, 'rental_housing_manager');
  const managerId = await managerEmploymentId(practice);
  const property = await ownerProperty(browser, owner, `清單委託${sfx}`);
  const accepted = await acceptedRequest(owner, practice, { kind: 'management', property, employmentId: managerId });
  const { caseId, contractId } = await sendManagement(practice, owner, accepted.requestId);
  // 簽完成，委託管理才生效，受託的物件上才建得了租賃
  await advanceContract(practice.page, contractId, 'completed');

  // 屋主是這件案件的成員：看到「合約文件」清單
  const member = await sharp(browser, owner);
  await visit(member, `/cases/${caseId}`);
  await checkFormalPage(member, 'member', { sections: ['合約文件'] });

  // 業者在受託的物件上建租賃：主辦看到「前提案件」清單
  const lease = await createDraft(practice.page, { case_kind: 'lease', property_id: accepted.practicePropertyId });
  const host = await sharp(browser, practice);
  await visit(host, `/cases/${lease.caseId}`);
  await checkFormalPage(host, 'host-prerequisite', { sections: ['前提案件', '到簽約的文件項目'] });
});

test('展示站的原型：清單和正式頁一樣是官方元件的值', async () => {
  test.setTimeout(300_000);
  const page = operator.page;
  for (const path of OFFICIAL_ITEM_PROTOTYPES) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await visit(page, path);
    await expect(page.locator('[data-official] [data-slot="item"]').first(), path).toBeVisible({ timeout: 60_000 });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      expect.soft(await officialItemProblems(page), `${path} ${width}`).toEqual([]);
    }
    await restoreOldItemRules(page);
    expect(await officialItemProblems(page), `${path}：自我檢查。把排除條件拿掉之後，量測應該抓到`).not.toEqual([]);
  }
});

test('展示站的原型：沒有清單的頁真的打開了，而且沒有清單', async () => {
  test.setTimeout(120_000);
  const page = operator.page;
  for (const { path, ready } of NO_ITEM_PROTOTYPES) {
    await visit(page, path);
    await expect(page.locator('[data-official]').getByRole('button', { name: ready, exact: true }), path).toBeVisible({ timeout: 60_000 });
    // 這一頁之後有了清單，這裡會失敗：把它移到 OFFICIAL_ITEM_PROTOTYPES，讓清單的外觀有人量
    await expect(page.locator('[data-slot="item"]'), `${path}：有清單了，改登記到 OFFICIAL_ITEM_PROTOTYPES`).toHaveCount(0);
  }
});

test('資產這組原型的每一頁都登記了有沒有清單', () => {
  const pages = PROTOTYPES.map((item) => item.href).filter((href) => href.includes('/prototypes/asset-'));
  const registered = [...OFFICIAL_ITEM_PROTOTYPES, ...NO_ITEM_PROTOTYPES.map((item) => item.path)].map((path) => path.split('?')[0]).filter((path) => path.includes('/prototypes/asset-'));
  expect(registered.sort()).toEqual(pages.sort());
});

test('沒有 data-official 的頁（審核台）：清單維持舊外觀', async ({ browser }) => {
  test.setTimeout(300_000);
  // 送一筆業別登錄、不核對，審核台上才有一列
  const applicant = await newUserContext(browser);
  contexts.push(applicant);
  const form = await applicant.newPage();
  await signIn(form, `e2e-items-applicant-${sfx}@example.com`);
  await createPracticeOrg(form, { name: `E2E 業者 清單 ${sfx}`, taxId: String(Date.now()).slice(-8), entityType: 'company', kinds: ['management'] });
  await submitLicense(form, 'management', `北市字第 ${sfx} 號`);
  const page = operator.page;
  const open = async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await visit(page, '/desk');
    await expect(page.locator('[data-slot="item-group"] [data-slot="item"]').first()).toBeVisible({ timeout: 60_000 });
  };
  await open();
  await expect(page.locator('[data-official], [data-theme="reui"]')).toHaveCount(0);
  const now = await itemStyles(page);
  // 舊外觀原本的值（theme-linear.css）：左右 8px、上下 0、四邊 1px 的透明框、圓角 8px、列與列之間沒有空隙
  expect([...new Set(now.items)]).toEqual(['0px 8px | 0px | 1px 1px 1px 1px | 8px | rgba(0, 0, 0, 0)']);
  expect([...new Set(now.groupGaps)]).toEqual(['0px']);
  // 排除條件拿掉（等於修改前），審核台的清單一樣
  await restoreOldItemRules(page);
  expect(await itemStyles(page), '修改前後，審核台的清單樣式不同').toEqual(now);
  // 自我檢查：清單規則如果漏到舊外觀的頁，量測要抓得到
  await open();
  await unscopeItemRules(page);
  expect(await itemStyles(page), '自我檢查：清單規則對每一頁生效時，量測應該抓到').not.toEqual(now);
});

/** 屋主主辦的租賃案件。send 時走到簽署中。回案件編號。 */
async function leaseCase(browser: Browser, name: string, send: boolean): Promise<string> {
  const page = owner.page;
  const property = await ownerProperty(browser, owner, name);
  const { contractId, caseId } = await createDraft(page, { case_kind: 'lease', property_id: property.id });
  await must(page, '補欄位與簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...READY_FIELDS, startDate: taipeiDate(0), endDate: taipeiDate(364) },
      signing_method: 'online',
      signature_fields: [
        { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, ...signBox },
        { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, ...signBox },
      ],
    },
  });
  if (send) {
    await deliverReview(page, contractId);
    await sendContract(page, contractId);
  }
  return caseId;
}

/** 業者把屋主的委託管理契約補到能送簽並送出（和五種業務端到端同一組步驟）。 */
async function sendManagement(practiceActor: PracticeActor, ownerActor: Actor, requestId: string): Promise<{ caseId: string; contractId: string }> {
  const page = practiceActor.page;
  const { contractId, caseId } = await createDraft(page, { case_kind: 'management', request_id: requestId });
  const items = await must<{ data: { items: Array<{ propertyId: string }> } }>(page, '委託項目', 'GET', `/api/contracts/${contractId}/mandate-items`);
  const unitId = items.data.items[0].propertyId;
  await must(page, '勾選委託範圍', 'PUT', `/api/contracts/${contractId}/mandate-items`, { data: { items: [{ propertyId: unitId, scopes: ['repair', 'handover'] }] } });
  const seat = await practitionerSeat(page, contractId, (rule) => rule.endsWith('.practitioner'));
  await assignPractitioner(page, contractId, seat);
  const annex = defaultManagementStatusAnnex();
  await must(page, '補契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: {
        termStart: taipeiDate(0),
        termEnd: taipeiDate(364),
        feeMode: 'rent_percentage',
        feeValue: 8,
        mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
        manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
        managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
        units: { [unitId]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
        statusAnnex: { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const, note: ['layout', 'parking', 'bylaws', 'fees', 'equipment'].includes(row.id) ? '示範內容：依現況記載' : '' })) },
      },
    },
  });
  await must(ownerActor.page, '委託人填聯絡資料', 'PUT', `/api/cases/${caseId}/mandator-contact`, {
    data: { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678', electronicNotice: { email: true, platform: true, textVersion: 1 } },
  });
  const pages = await pdfPageCount(page, contractId);
  const box = (slot: string, signer: 'party_a' | 'party_b' | 'practitioner', pageNo: number, n: number) => ({ id: `${slot}-${pageNo}-${n}`, signer, slot, page: pageNo, x: 0.1 + n * 0.2, y: 0.8, ...signBox });
  await must(page, '補簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      signing_method: 'online',
      signature_fields: [
        box('management.managed.party_a', 'party_a', pages - 2, 0),
        box('management.managed.practitioner', 'practitioner', pages - 2, 1),
        box('management.managed.party_b', 'party_b', pages - 2, 2),
        box('management.managed.practitioner', 'practitioner', pages - 1, 1),
      ],
    },
  });
  await deliverReview(page, contractId);
  await sendContract(page, contractId);
  return { caseId, contractId };
}

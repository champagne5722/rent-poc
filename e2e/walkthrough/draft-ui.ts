import { expect, type Locator, type Page } from '@playwright/test';
import { CONDITION_ANNEX_ITEMS } from '../../src/lib/master-lease-annex/definition';
import { annexTokens } from '../../src/lib/master-lease-annex/form-tokens';
import { formatFullDate } from '../../src/lib/labels/review-period-labels';
import type { ConditionAnnex } from '../../src/lib/master-lease-annex';
import type { RepairAnnex } from '../../src/lib/master-lease-annex/types';
import { fieldId } from '../../scripts/ci/walkthrough-fields.mjs';
import { visit as visitPage } from '../helpers/ui';

// 五種業務走查（#1278）的草稿續編頁操作：選簽署方式、填契約欄位、指派執業人員、放簽名框、記錄交付契約全文的日期。
// 全部走畫面，選擇器依元件原始碼的角色、label 與 id（src/components/contract-draft/）。不呼叫任何寫入的 API。
// 找不到欄位或畫面卡住時丟出錯誤，錯誤第一行帶「送簽前還差」的清單，摘要才看得出缺什麼。

export interface FieldEntry {
  path: string[];
  value: unknown;
  kind?: 'period' | 'items' | 'checks' | 'presence' | 'status-annex';
}

const STATUS_TEXT = /^(已儲存|變更會自動儲存)$/;

/** 「送簽前還差」的清單，一行文字。 */
export async function missingList(page: Page): Promise<string> {
  const items = await page.getByRole('region', { name: '送簽前還差' }).getByRole('listitem').allInnerTexts().catch(() => []);
  return items.length > 0 ? items.map((t) => t.replace(/\s+/g, ' ').trim()).join('；') : '（清單是空的）';
}

/** 頁首的儲存狀態文字。 */
const statusOf = (page: Page): Locator => page.locator('[aria-live="polite"]').filter({ hasText: /儲存|選完|讀取/ }).first();

/** 欄位或簽名框存完：頁首寫「已儲存」。先等一下，讓去抖動的存檔先變成「還沒儲存」。 */
export async function waitSaved(page: Page): Promise<void> {
  await page.waitForTimeout(1_200);
  await expect(statusOf(page), '頁首的儲存狀態').toHaveText(STATUS_TEXT, { timeout: 60_000 });
}

/**
 * 等頁面載入完，跟一般使用者看到畫面才動手的速度一樣。
 * 頁面還在載入就點連結時，後台的內容區有時會一直空白（#1801，產品的問題，另外修）。這裡不重試、不重新整理：等過之後仍然空白就照樣失敗。
 */
async function settled(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
}

/** 換到指定頁面，等載入完才回傳。屋主自租的走查一律用這個，不直接用 helpers/ui 的 visit。 */
export async function visit(page: Page, path: string): Promise<void> {
  await visitPage(page, path);
  await settled(page);
}

/** 點會換頁的連結：先等所在的頁面載入完。在頁面內換頁之後接著點連結時也要等。 */
export async function openLink(link: Locator): Promise<void> {
  await link.waitFor({ timeout: 60_000 });
  await settled(link.page());
  await link.click();
}

/** 從文件頁進入草稿續編頁（點「繼續編輯」）。 */
export async function openEditor(page: Page, contractId: string): Promise<void> {
  await openLink(page.getByRole('link', { name: '繼續編輯' }).first());
  await page.waitForURL(new RegExp(`/contracts/${contractId}/edit`), { timeout: 60_000 });
  await expect(page.getByRole('heading', { name: '簽署區與預覽' })).toBeVisible({ timeout: 60_000 });
}

/** 只屬於線上簽署的缺項：簽名框（signature-blockers.ts）與交付契約全文的日期（review-field.ts）。 */
const ONLINE_ONLY = /簽名框|簽署區域|交付契約全文/;

/**
 * 選線上簽署（#1137）。選之前：「送簽前還差」有「選簽署方式」，沒有簽名框與交付日的項目，兩個選項都沒勾。
 * 選之後：「選簽署方式」消失，簽名框的項目出現；受審閱期管的業務也出現交付日的項目，包租不受管，所以沒有。
 * 任一項不符就是失敗，不改走別的分支。
 */
export async function chooseOnline(page: Page, options: { reviewRequired: boolean }): Promise<void> {
  const items = page.getByRole('region', { name: '送簽前還差' }).getByRole('listitem');
  const choose = items.filter({ hasText: '選簽署方式' });
  const online = page.getByRole('radio', { name: '線上簽署' });
  await expect(choose, '選之前，「送簽前還差」有「選簽署方式」').toHaveCount(1, { timeout: 30_000 });
  await expect(items.filter({ hasText: ONLINE_ONLY }), '選之前，沒有簽名框與交付日的項目').toHaveCount(0);
  await expect(online, '選之前，線上簽署沒勾').not.toBeChecked();
  await expect(page.getByRole('radio', { name: '紙本簽署' }), '選之前，紙本簽署沒勾').not.toBeChecked();
  await online.click();
  await expect(online, '線上簽署已勾').toBeChecked();
  // 儲存期間兩個選項停用，存好才能再選
  await expect(online, '簽署方式存好').toBeEnabled({ timeout: 30_000 });
  await expect(choose, '選之後，「選簽署方式」消失').toHaveCount(0, { timeout: 30_000 });
  await expect(items.filter({ hasText: /簽名框|簽署區域/ }).first(), '選之後，出現簽名框的項目').toBeVisible({ timeout: 30_000 });
  const review = items.filter({ hasText: /交付契約全文/ });
  await expect(review, options.reviewRequired ? '選之後，出現交付日的項目' : '包租不受審閱期管，沒有交付日的項目').toHaveCount(options.reviewRequired ? 1 : 0, { timeout: 30_000 });
}

async function setOne(page: Page, entry: FieldEntry): Promise<boolean> {
  const id = fieldId(entry.path);
  const el = page.locator(`[id="${id}"]`).first();
  if ((await el.count()) === 0) return false;
  const value = entry.value;
  switch (entry.kind) {
    case 'status-annex': {
      const selects = el.locator('select');
      for (let i = 0; i < (await selects.count()); i += 1) {
        if ((await selects.nth(i).inputValue()) === '') await selects.nth(i).selectOption('normal');
      }
      // 委託管理範本 v5（#1313）：選「已記載」的項目必須寫內容
      const notes = el.getByLabel('選「已記載」時必填');
      for (let i = 0; i < (await notes.count()); i += 1) {
        if ((await notes.nth(i).inputValue()) === '') await notes.nth(i).fill('示範內容：依現況記載');
      }
      return true;
    }
    case 'period': {
      const period = value as { unit: string; count: number };
      await el.getByRole('spinbutton').fill(String(period.count));
      await el.getByRole('combobox').selectOption(period.unit);
      return true;
    }
    case 'items': {
      const rows = value as Array<{ name: string; quantity: number }>;
      const names = el.getByRole('textbox');
      while ((await names.count()) < rows.length) await el.getByRole('button', { name: '新增設備' }).click();
      for (let i = 0; i < rows.length; i += 1) {
        await el.getByLabel(`第 ${i + 1} 項設備的名稱`).fill(rows[i].name);
        await el.getByLabel(`第 ${i + 1} 項設備的數量`).fill(String(rows[i].quantity));
      }
      return true;
    }
    case 'checks': {
      for (const option of value as string[]) {
        const box = page.locator(`[id="${id}-${option}"]`);
        if ((await box.getAttribute('aria-checked')) !== 'true') await box.click();
      }
      return true;
    }
    default:
  }
  const tag = await el.evaluate((node) => node.tagName.toLowerCase());
  if (tag === 'select') {
    await el.selectOption(String(value));
  } else if (tag === 'button') {
    const want = entry.kind === 'presence' ? true : Boolean(value);
    if ((await el.getAttribute('aria-checked')) === 'true' !== want) await el.click();
  } else {
    await el.fill(String(value));
    await el.blur();
  }
  return true;
}

/**
 * 逐欄填寫。畫面上有些欄位要等前一欄填了才出現（勾「其他」才出現說明欄），所以多跑幾輪，每輪只填還沒填到的。
 * 畫面上沒有的欄位（由平台帶入或由別人填的）略過，回傳這些路徑。缺不缺由「送簽前還差」判斷。
 */
export async function fillFields(page: Page, entries: FieldEntry[]): Promise<string[]> {
  const pending = [...entries];
  for (let pass = 0; pass < 4 && pending.length > 0; pass += 1) {
    for (const entry of [...pending]) {
      if (await setOne(page, entry)) pending.splice(pending.indexOf(entry), 1);
    }
  }
  await waitSaved(page);
  return pending.map((e) => e.path.join('.'));
}

/** 委託管理的每個租賃單位有七個必填欄位（地號、面積、主建物、車位有無、他項權利、查封、範圍）。單位編號在欄位 id 裡，從畫面讀。 */
export async function unitEntries(page: Page): Promise<FieldEntry[]> {
  const ids = await page.locator('[id^="f-units-"][id$="-hasEncumbrance"]').evaluateAll((nodes) => nodes.map((n) => n.id));
  return ids.flatMap((id) => {
    const key = id.slice('f-units-'.length, -'-hasEncumbrance'.length);
    return [
      { path: ['units', key, 'lotNo'], value: '示範段 1 地號' },
      { path: ['units', key, 'totalArea'], value: 45.5 },
      { path: ['units', key, 'mainBuilding'], value: '五層 45.5 平方公尺，用途住家' },
      { path: ['units', key, 'hasParking'], value: false },
      { path: ['units', key, 'hasEncumbrance'], value: false },
      { path: ['units', key, 'hasSeizure'], value: false },
      { path: ['units', key, 'range'], value: 'whole' },
    ];
  });
}

// ---------------------------------------------------------------------------
// 執業人員簽章區

const AREA = '#practitioner-area';

async function pickFirst(select: Locator): Promise<void> {
  await expect(select).toBeEnabled({ timeout: 30_000 });
  const value = await select.evaluate((el) => [...(el as HTMLSelectElement).options].find((o) => o.value && !o.disabled)?.value ?? '');
  if (!value) throw new Error('執業人員簽章區的選單沒有可選的人');
  await select.selectOption(value);
}

/** 只選每個席位的執業主體，故意不選完（人與當事人簽署人都留空）。 */
export async function pickEntityOnly(page: Page): Promise<void> {
  const selects = page.locator(`${AREA} select`);
  await expect(selects.first()).toBeVisible({ timeout: 60_000 });
  await pickFirst(selects.first());
  await expect(statusOf(page)).toHaveText('執業人員還沒選完，尚未儲存', { timeout: 30_000 });
  // 截圖要同時看得到頁首狀態與「送簽前還差」，而且清單有指派的項目（send-preconditions/check.ts 的「尚未指派…」、practitioner-assignment/service.ts 第 234 行的「尚未指派…的當事人簽署人」）
  const list = page.getByRole('region', { name: '送簽前還差' });
  await expect(list, '「送簽前還差」區塊').toBeVisible({ timeout: 30_000 });
  // toBeVisible 不會捲動：把清單捲進畫面，截圖才拍得到。頁首狀態在固定的右欄（WorkspaceFrame.tsx 第 223 到 225 行，版面第一列），捲動後仍看得到
  await list.scrollIntoViewIfNeeded();
  await expect(list.getByRole('listitem').filter({ hasText: /尚未指派/ }).first(), `「送簽前還差」有尚未指派的項目（目前：${await missingList(page)}）`).toBeVisible({ timeout: 30_000 });
}

/** 把每個席位選完（執業主體、需要時的當事人簽署人、執業人員），等存完並讀回。 */
export async function pickAll(page: Page): Promise<void> {
  const selects = page.locator(`${AREA} select`);
  await expect(selects.first()).toBeVisible({ timeout: 60_000 });
  for (let i = 0; i < 12; i += 1) {
    const count = await selects.count();
    let chose = false;
    for (let k = 0; k < count; k += 1) {
      const select = selects.nth(k);
      if ((await select.inputValue()) !== '') continue;
      await pickFirst(select);
      chose = true;
      break; // 選了執業主體之後其他選單才會啟用，重新讀一次
    }
    if (!chose) break;
  }
  await waitAssignSettled(page);
}

/** 指派存完：儲存中、讀取中的提示都消失，頁首回到「已儲存」或「變更會自動儲存」。 */
export async function waitAssignSettled(page: Page): Promise<void> {
  await page.waitForTimeout(1_200);
  await expect(statusOf(page), '頁首的儲存狀態').toHaveText(STATUS_TEXT, { timeout: 60_000 });
  await expect(page.locator(AREA)).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
}

/** 每個席位的三個選單都有值。重新整理後用它確認指派還在。 */
export async function expectAssigned(page: Page): Promise<void> {
  const selects = page.locator(`${AREA} select`);
  await expect(selects.first()).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    const values = await selects.evaluateAll((nodes) => nodes.map((n) => (n as HTMLSelectElement).value));
    expect(values.length).toBeGreaterThan(0);
    expect(values.every((v) => v !== '')).toBe(true);
  }).toPass({ timeout: 30_000 });
}

// ---------------------------------------------------------------------------
// 簽名框

/** 每個簽署席位至少一個簽名框，需要現況確認附件頁簽名框的席位也補在附件頁。 */
export async function placeSignatureBoxes(page: Page): Promise<void> {
  const summary = page.getByRole('list', { name: '每位簽署人的簽名框' });
  await expect(summary).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('img', { name: '合約第 1 頁' })).toBeVisible({ timeout: 120_000 });
  const heads = await page.locator('span.text-xs.text-muted-foreground').filter({ hasText: /^第 \d+ 頁/ }).allInnerTexts();
  const pages = heads.map((t) => ({ n: Number(/^第 (\d+) 頁/.exec(t)?.[1]), sig: t.includes('範本簽名頁'), annex: t.includes('現況確認附件頁') }));
  const sigPage = pages.find((p) => p.sig)?.n ?? pages[pages.length - 1].n;
  const annexPage = pages.find((p) => p.annex)?.n;
  for (let i = 0; i < 20; i += 1) {
    const rows = await summary.getByRole('listitem').evaluateAll((nodes) =>
      nodes.map((n) => ({ label: n.querySelector('span')?.textContent?.trim() ?? '', empty: n.textContent?.includes('還沒有簽名框') ?? false, annex: n.textContent?.includes('現況確認附件頁還沒有') ?? false })),
    );
    const todo = rows.find((r) => r.empty || r.annex);
    if (!todo) break;
    if (todo.annex && !todo.empty && annexPage === undefined) throw new Error(`「${todo.label}」需要現況確認附件頁的簽名框，但預覽沒有附件頁`);
    const at = todo.empty ? sigPage : (annexPage as number);
    await page.getByRole('button', { name: `新增${todo.label}簽名框（第 ${at} 頁）`, exact: true }).click();
    await page.waitForTimeout(400);
  }
  await expect(summary.getByText(/還沒有簽名框|現況確認附件頁還沒有/), '簽名框都放好').toHaveCount(0, { timeout: 10_000 });
  await waitSaved(page);
}

// ---------------------------------------------------------------------------
// 交付契約全文的日期、送簽前檢查、離開

/**
 * 填交付日並記錄。日期欄是 type="date"，Tab 只在年月日三段之間移動，欄位不會失焦（CI run 51051238079 的失敗截圖），
 * 所以用使用者做得到的 Enter 記錄（DraftFields.tsx 的 ReviewDeliveryField，onKeyDown 的 Enter 呼叫 commit，第 516 到 521 行）。
 * 只等「已記錄。」不夠：訊息存在 ContractDraftForm.tsx 的 reviewMessage（第 345 到 346 行設定），交付日被清空時不會消失，
 * 第二次記錄（委託租賃）會讀到第一次留下的訊息而誤過。交付日記錄後才會出現「交付日」那一列（DraftFields.tsx 第 531 到 534 行，
 * 只在 review.on 有值時畫），所以另外確認那一列寫的是這次填的日期。
 */
export async function recordReviewDate(page: Page, date: string): Promise<void> {
  const input = page.locator('#f-review-delivery');
  const field = input.locator('xpath=..');
  await input.fill(date);
  await input.press('Enter');
  await expect(field.locator('dd').first(), `交付日記錄為 ${date}`).toHaveText(formatFullDate(date), { timeout: 60_000 });
  await expect(field.getByText(/已記錄。/).first()).toBeVisible({ timeout: 60_000 });
  await expect(field.getByRole('alert'), '記錄交付日沒有錯誤提示').toHaveCount(0);
}

/**
 * 內容改動使已記錄的交付日被清空：畫面寫「內容已改動，請重新記錄交付日」（review-period-labels.ts 第 24 行，DraftFields.tsx 第 493 與 526 到 530 行），
 * 欄位回到空白（ContractDraftForm 換 key 重新掛載，DraftFields.tsx 第 590 行）。沒有清空就是失敗，不改走別的分支。
 */
export async function expectReviewCleared(page: Page): Promise<void> {
  await expect(page.getByText('內容已改動，請重新記錄交付日'), '交付日被清空的提示').toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#f-review-delivery'), '交付日欄位回到空白').toHaveValue('');
}

/**
 * 清空之後填回改動前的舊日期（#1312）：被擋下，畫面寫原因與最早能填的日期，欄位沒有記錄（沒有「交付日」那一列）。
 * 擋下就是通過，記錄成功就是失敗。
 */
export async function expectOldReviewDateBlocked(page: Page, date: string): Promise<void> {
  const input = page.locator('#f-review-delivery');
  const field = input.locator('xpath=..');
  await input.fill(date);
  await input.press('Enter');
  await expect(field.getByRole('alert').filter({ hasText: '最早能填' }), '填回舊日期被擋下，說明最早能填的日期').toBeVisible({ timeout: 30_000 });
  await expect(field.locator('dd'), '沒有記錄交付日').toHaveCount(0);
}

export async function expectSendable(page: Page): Promise<void> {
  try {
    await expect(page.getByText('沒有缺項，可以回到文件頁送簽。')).toBeVisible({ timeout: 60_000 });
  } catch {
    throw new Error(`送簽前還差：${await missingList(page)}`);
  }
}

export async function finishDraft(page: Page, contractId: string): Promise<void> {
  await page.getByRole('button', { name: '儲存並回到文件頁' }).click();
  await page.waitForURL(new RegExp(`/contracts/${contractId}(\\?|#|$)`), { timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
}

// ---------------------------------------------------------------------------
// 包租的附件一與附件三

async function saveAnnex(page: Page): Promise<void> {
  await expect(page.getByText('都已填完，可以隨契約書送簽。'), `附件還差：${await page.getByRole('region', { name: '還差的項目' }).innerText().then((t) => t.replace(/\s+/g, ' ').slice(0, 200)).catch(() => '')}`).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(page.getByText('已儲存', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
}

export async function fillConditionAnnex(page: Page, annex: ConditionAnnex): Promise<void> {
  await expect(page.getByRole('region', { name: '第 1 項', exact: true })).toBeVisible({ timeout: 60_000 });
  await page.locator('#annex-filled-on').fill(annex.filledOn);
  for (const { no, content } of CONDITION_ANNEX_ITEMS) {
    const section = page.getByRole('region', { name: `第 ${no} 項`, exact: true });
    const tokens = annexTokens(content);
    const radios = tokens.filter((t) => t.type === 'choice' && t.single);
    const boxes = tokens.filter((t) => t.type === 'choice' && !t.single);
    for (const token of tokens) {
      if (token.type === 'choice' && annex.choices[token.key] === token.value) {
        if (token.single) await section.getByRole('radio').nth(radios.indexOf(token)).click();
        else {
          const box = section.getByRole('checkbox').nth(boxes.indexOf(token));
          if ((await box.getAttribute('aria-checked')) !== 'true') await box.click();
        }
      } else if (token.type === 'input' && annex.values[token.key]) {
        await section.getByLabel(`第 ${no} 項 ${token.label}`).first().fill(annex.values[token.key]);
      }
    }
  }
  await saveAnnex(page);
}

export async function fillRepairAnnex(page: Page, annex: RepairAnnex): Promise<void> {
  await expect(page.getByRole('radiogroup', { name: '修繕聯絡方式' })).toBeVisible({ timeout: 60_000 });
  for (const [key, entry] of Object.entries(annex.entries)) {
    const [area, item] = key.split(':');
    const row = page.getByRole('region', { name: area, exact: true }).getByRole('row').filter({ hasText: item });
    if (entry.quantity) await row.getByPlaceholder('數量').fill(entry.quantity);
    const selects = row.locator('select');
    if (entry.handover) await selects.nth(0).selectOption(entry.handover);
    if (entry.damage) await selects.nth(1).selectOption(entry.damage);
    if (entry.cost) await selects.nth(2).selectOption(entry.cost);
  }
  if (annex.contact === 'clause') await page.getByRole('radiogroup', { name: '修繕聯絡方式' }).getByRole('radio').first().click();
  await saveAnnex(page);
}

/** 從附件頁回到文件頁（頁尾「同一份契約的文件」的第一個連結）。 */
export async function backToDocument(page: Page): Promise<void> {
  await page.getByRole('region', { name: '同一份契約的文件' }).getByRole('link').first().click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
}

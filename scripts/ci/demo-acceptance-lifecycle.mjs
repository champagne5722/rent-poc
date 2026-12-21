// 部署後驗收：租期中與結束的每一步經畫面走一遍（#1045）。
// 案件是「簽完到合約生效」那一項剛生效的案件（驗收專用組織，租賃自管，每次驗收用掉一份種子備好的合約），所以每次驗收都從同樣的起點走，重跑不衝突，
// 也不碰使用者自己建立的資料與示範代號的案件（示範代號的案件頁讀的是示範資料，不是資料庫）。
// 每一步各一個驗收項目：入住點交、報修處理、收租登錄、退租到結案。操作名稱照畫面實際用詞（見 UI），
// 頁籤名稱照 #1046：概況、帳務、點交與修繕、結算、事件。UI 的字串由 demo-acceptance-lifecycle.test.mjs 對照應用程式的原始檔，
// 畫面改字時測試會失敗，提醒同步改這裡。
// 動作都經畫面按；只有「讀回結果」與「備好收款帳戶」走 API（和既有的驗收項目一樣只呼叫示範站自己的 API）。
// 本檔是獨立的 Node 模組，不 import 應用程式碼。page 與 api 由呼叫端傳入，所以單元測試能用假的。

/** 畫面上的字。改畫面用字時，demo-acceptance-lifecycle.test.mjs 會失敗。 */
export const UI = {
  tabs: { billing: '帳務', handover: '點交與修繕', settlement: '結算' },
  moveIn: {
    region: '入住點交',
    create: '建立入住點交',
    date: '點交日期',
    electricity: '電表度數',
    gas: '瓦斯表度數',
    rowCondition: '例如：正常、損壞',
    submit: '送出',
    confirmSubmit: '確認送出',
    onSite: '記錄現場確認',
    onSiteDone: '現場確認，記錄人',
  },
  moveOut: {
    region: '退租點交',
    start: '發起退租',
    startConfirm: '確認發起',
    create: '建立退租點交',
  },
  repair: {
    region: '修繕紀錄列表',
    create: '登錄修繕',
    description: '報修內容',
    channel: '報修管道',
    channelOption: '電話',
    submit: '登錄',
    start: '開始處理',
    startConfirm: '確認開始',
    complete: '完成',
    cost: '費用',
    payer: '付款方',
    payerOption: '出租人',
    completeSubmit: '送出完成資料',
    completeConfirm: '確認完成',
    stateReported: '已報修',
    stateInProgress: '處理中',
    stateCompleted: '已完成',
  },
  ledger: {
    open: '登錄收租',
    amount: '金額',
    account: '收款帳戶',
    submit: '登錄',
    confirm: '確認登錄',
    done: '已登錄收租',
  },
  settlement: {
    note: '備註',
    reason: '未結原因',
    submit: '記錄並結案',
    confirm: '記錄並結案',
    done: '已記錄系統外結算，案件已結案。',
  },
};

export const ACCEPTANCE_NO_CASE = '驗收案件沒有取得（「簽完到合約生效」這一項沒有通過）：該項失敗的訊息寫出補法';

/** 台北日期 YYYY-MM-DD。表單的日期欄只收這個格式，而且「不能晚於今天」是用台北日期算。 */
export function taipeiToday(now = Date.now()) {
  return new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** GET /api/cases/[id]/inspections 的 data（每筆有 record.kind、record.state）裡找某一種點交。 */
export function inspectionOf(views, kind) {
  return (Array.isArray(views) ? views : []).find((v) => v?.record?.kind === kind && v?.record?.state !== 'withdrawn')?.record ?? null;
}

/** GET /api/cases/[id]/repairs 的 data 裡的修繕紀錄（排除只記轉知的）。 */
export function repairRecords(views) {
  return (Array.isArray(views) ? views : []).map((v) => v?.record).filter((r) => r && r.kind === 'repair');
}

/** 回傳條件成立前輪詢；逾時丟出 describe()。fn 回真值代表成立。 */
export async function waitUntil(fn, describe, { timeoutMs = 20_000, intervalMs = 1_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const started = now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (now() - started > timeoutMs) throw new Error(describe());
    await sleep(intervalMs);
  }
}

/** 開案件頁並切到頁籤（點頁籤名稱，不改網址）。頁籤沒有出現就失敗，寫出案件現在有哪些頁籤。 */
async function openTab(page, caseId, name) {
  await page.goto(`/cases/${caseId}`);
  await page.locator('h1').first().waitFor({ timeout: 20_000 });
  const tab = page.getByRole('tab', { name, exact: true });
  try {
    await tab.waitFor({ timeout: 15_000 });
  } catch {
    const names = await page.getByRole('tab').allInnerTexts();
    throw new Error(`案件頁沒有「${name}」頁籤（現有：${names.join('、') || '沒有頁籤列'}）`);
  }
  await tab.click();
}

const region = (page, name) => page.getByRole('region', { name, exact: true });
const ok = (res, what) => {
  if (res.status !== 200) throw new Error(`${what}回應 ${res.status} ${String(res.body?.error ?? '').slice(0, 120)}`.trim());
  return res.body?.data;
};

/**
 * 入住點交：建立、填表、送出、記錄承租人現場確認。完成條件是點交紀錄已確認。
 * api.inspections(caseId) 回 { status, body }。
 */
export async function moveInFlow({ page, api, caseId, today, poll }) {
  await openTab(page, caseId, UI.tabs.handover);
  const area = region(page, UI.moveIn.region);
  await area.getByRole('button', { name: UI.moveIn.create, exact: true }).click();
  await area.getByLabel(UI.moveIn.date).waitFor({ timeout: 20_000 });
  await area.getByLabel(UI.moveIn.date).fill(today);
  await area.getByLabel(UI.moveIn.electricity, { exact: true }).fill('100');
  await area.getByLabel(UI.moveIn.gas, { exact: true }).fill('100');
  // 合約有設備附件時，每一列都要填狀態
  for (const input of await area.getByPlaceholder(UI.moveIn.rowCondition).all()) await input.fill('正常');
  await area.getByRole('button', { name: UI.moveIn.submit, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.moveIn.confirmSubmit, exact: true }).click();
  // 送出後草稿表單換成唯讀紀錄，「已送出」的提示跟著消失；用「記錄現場確認」按鈕出現當作送出成功
  const onSite = area.getByRole('button', { name: new RegExp(`^${UI.moveIn.onSite}：`) }).first();
  await onSite.waitFor({ timeout: 20_000 });
  await onSite.click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.moveIn.onSite, exact: true }).click();
  await area.getByText(UI.moveIn.onSiteDone).first().waitFor({ timeout: 20_000 });
  await waitUntil(
    async () => inspectionOf(ok(await api.inspections(caseId), '點交列表'), 'move_in')?.state === 'confirmed',
    () => '畫面顯示已記錄現場確認，但點交列表的入住點交不是已確認',
    poll,
  );
  return { detail: '入住點交已確認' };
}

/** 報修處理：代承租人登錄報修、開始處理、完成（費用 0、付款方出租人）。完成條件是修繕紀錄已完成。 */
export async function repairFlow({ page, api, caseId, poll }) {
  await openTab(page, caseId, UI.tabs.handover);
  const area = region(page, UI.repair.region);
  await area.getByRole('button', { name: UI.repair.create, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(UI.repair.description).fill('驗收：水龍頭滴水');
  await dialog.getByLabel(UI.repair.channel).selectOption({ label: UI.repair.channelOption });
  await dialog.getByRole('button', { name: UI.repair.submit, exact: true }).click();
  await area.getByText(UI.repair.stateReported).first().waitFor({ timeout: 20_000 });
  await area.getByRole('button', { name: UI.repair.start, exact: true }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.repair.startConfirm, exact: true }).click();
  await area.getByText(UI.repair.stateInProgress).first().waitFor({ timeout: 20_000 });
  await area.getByRole('button', { name: UI.repair.complete, exact: true }).first().click();
  const complete = page.getByRole('dialog');
  await complete.getByLabel(UI.repair.cost).fill('0');
  await complete.getByLabel(UI.repair.payer).selectOption({ label: UI.repair.payerOption });
  await complete.getByRole('button', { name: UI.repair.completeSubmit, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.repair.completeConfirm, exact: true }).click();
  await area.getByText(UI.repair.stateCompleted).first().waitFor({ timeout: 20_000 });
  await waitUntil(
    async () => repairRecords(ok(await api.repairs(caseId), '修繕列表')).some((r) => r.state === 'completed'),
    () => '畫面顯示已完成，但修繕列表沒有已完成的紀錄',
    poll,
  );
  return { detail: '報修已登錄、處理並完成' };
}

/**
 * 收租登錄：必要時先備好收款帳戶（現金收取，驗收組織只備一次），再在帳務頁籤登錄一筆租金。完成條件是入帳紀錄多一筆。
 * api.ensureAccount() 確保有可用的收款帳戶（沒有時由呼叫端建立），沒有回傳值。
 */
export async function receiptFlow({ page, api, caseId, poll }) {
  await api.ensureAccount();
  const before = ok(await api.ledger(caseId), '帳務')?.receipts?.length ?? 0;
  await openTab(page, caseId, UI.tabs.billing);
  const open = page.getByRole('button', { name: UI.ledger.open, exact: true });
  await open.waitFor({ timeout: 20_000 });
  await open.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(UI.ledger.amount).fill('1000');
  // 預設帳戶沒有時，帳戶欄是空的：選第一個真的帳戶（第 0 個選項是「請選擇」）
  const account = dialog.getByLabel(UI.ledger.account);
  if ((await account.inputValue()) === '') await account.selectOption({ index: 1 });
  await dialog.getByRole('button', { name: UI.ledger.submit, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.ledger.confirm, exact: true }).click();
  await page.getByText(UI.ledger.done).first().waitFor({ timeout: 20_000 });
  await waitUntil(
    async () => (ok(await api.ledger(caseId), '帳務')?.receipts?.length ?? 0) > before,
    () => '畫面顯示已登錄收租，但帳務的入帳紀錄沒有增加',
    poll,
  );
  return { detail: '已登錄一筆租金' };
}

/**
 * 退租到結案：發起退租、建立並送出退租點交、記錄承租人現場確認（案件進結算中）、在結算頁籤記錄並結案。完成條件是案件已結案。
 * 租賃自管沒有點交證明，所以現場確認後案件直接進結算中。
 */
export async function moveOutFlow({ page, api, caseId, today, poll }) {
  await openTab(page, caseId, UI.tabs.handover);
  await region(page, UI.moveOut.start).getByRole('button', { name: UI.moveOut.start, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: UI.moveOut.start, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.moveOut.startConfirm, exact: true }).click();
  const area = region(page, UI.moveOut.region);
  await area.getByRole('button', { name: UI.moveOut.create, exact: true }).click();
  await area.getByLabel(UI.moveIn.date).waitFor({ timeout: 20_000 });
  await area.getByLabel(UI.moveIn.date).fill(today);
  await area.getByLabel(UI.moveIn.electricity, { exact: true }).fill('200');
  await area.getByLabel(UI.moveIn.gas, { exact: true }).fill('200');
  for (const input of await area.getByPlaceholder(UI.moveIn.rowCondition).all()) await input.fill('正常');
  await area.getByRole('button', { name: UI.moveIn.submit, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.moveIn.confirmSubmit, exact: true }).click();
  // 送出後草稿表單換成唯讀紀錄，「已送出」的提示跟著消失；用「記錄現場確認」按鈕出現當作送出成功
  const onSite = area.getByRole('button', { name: new RegExp(`^${UI.moveIn.onSite}：`) }).first();
  await onSite.waitFor({ timeout: 20_000 });
  await onSite.click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.moveIn.onSite, exact: true }).click();
  // 案件進結算中：結算頁籤出現
  const tab = page.getByRole('tab', { name: UI.tabs.settlement, exact: true });
  await tab.waitFor({ timeout: 30_000 });
  await tab.click();
  // 必填欄的標籤帶 aria-hidden 的星號，用可存取名稱比對
  await page.getByRole('textbox', { name: UI.settlement.note, exact: true }).fill('驗收：系統外結算，押金已結清');
  // 押金餘額不是 0 時多一欄未結原因（必填）
  const reason = page.getByLabel(UI.settlement.reason);
  if ((await reason.count()) > 0) await reason.fill('驗收：示範資料，押金不實際收付');
  await page.getByRole('button', { name: UI.settlement.submit, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: UI.settlement.confirm, exact: true }).click();
  await page.getByText(UI.settlement.done).first().waitFor({ timeout: 30_000 });
  await waitUntil(
    async () => ok(await api.caseDetail(caseId), '案件')?.case?.state === 'closed',
    () => '畫面顯示案件已結案，但案件狀態不是 closed',
    poll,
  );
  return { detail: '退租點交已確認，結算已記錄，案件已結案' };
}

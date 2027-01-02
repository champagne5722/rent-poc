// 部署後驗收：簽完之後到退租結案的每一步經畫面走一遍（#1045、#1772）。
// 案件是「簽完到合約生效」那一項剛生效的案件（驗收專用組織，租賃自管，每次驗收用掉一份種子備好的合約），所以每次驗收都從同樣的起點走，重跑不衝突，
// 也不碰使用者自己建立的資料。案件頁一律讀資料庫（#986），已經沒有示範代號的網址。
// 每一步各一個驗收項目，登記在最下面的 registerLeaseChecks。操作名稱照畫面實際用詞（見 UI），
// 頁籤名稱照 #1046：概況、帳務、點交與修繕、結算、事件。UI 的字串由 demo-acceptance-lifecycle.test.mjs 對照應用程式的原始檔，
// 畫面改字時測試會失敗，提醒同步改這裡。
// 動作都經畫面按；API 只用來讀期望值與讀回結果，例外是「備好收款帳戶」（驗收組織只備一次）。
// 本檔是獨立的 Node 模組，不 import 應用程式碼。page 與 api 由呼叫端傳入，所以單元測試能用假的。
// 同一次驗收只有一件案件，所以退租一律走「提前終止」（它也涵蓋發起退租）。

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
    reporter: '報修人',
    cancelRecord: '取消這筆紀錄',
  },
  ledger: {
    open: '登錄收租',
    amount: '金額',
    account: '收款帳戶',
    submit: '登錄',
    confirm: '確認登錄',
    done: '已登錄收租',
    holderConfirm: '確認並登錄',
    purpose: '用途',
    purposeDeposit: '押金',
    valueDate: '入帳日',
    futureDate: '入帳日必須是今天或更早的日期',
    periods: '應收期別',
    deposit: '押金',
    depositAgreed: '約定金額',
    depositReceived: '累計已收',
    depositShort: '尚未收足',
    depositFull: '已收足',
    receipts: '入帳紀錄',
    prepaid: '預收租金',
    unpaid: '未入帳',
    partial: '部分入帳',
    paid: '已入帳',
    cancelled: '已取消',
  },
  contract: {
    send: '送簽',
    confirmSend: '確認送簽',
    completed: '已完成',
    download: '下載已簽 PDF',
  },
  tenant: {
    tab: '修繕',
    open: '我要報修',
    description: '報修內容',
    submit: '送出報修',
    done: '已送出報修',
  },
  notification: { title: '有一筆新的報修' },
  termination: {
    reasonKind: '結束原因（選填）',
    early: '提前終止',
    date: '終止日',
    reason: '提前終止的原因',
    saveDraft: '儲存草稿',
    draftSaved: '草稿已儲存',
    cancel: '取消退租',
    cancelConfirm: '確認取消退租',
    cancelPeriodsRegion: '取消終止日之後的應收期別',
    cancelPeriods: '取消應收期別',
    cancelPeriodsConfirm: '確認取消',
    cancelPeriodsDone: '已取消',
  },
  state: { active: '生效中', moveOut: '退租中', closed: '已結案' },
  settlement: {
    settledOn: '結算日',
    record: '已記錄的系統外結算',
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

// ---- 共用：讀畫面上的值 ----

const exact = (name) => ({ name, exact: true });
export const money = (n) => `$${Number(n).toLocaleString('zh-TW')}`;
/** 畫面上的金額。「—」是 0。 */
export const parseMoney = (text) => Number(String(text).replace(/[^0-9]/g, '') || 0);
export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
function must(cond, message) {
  if (!cond) throw new Error(message);
}

/** 應收期別表格一列的儲存格文字 → 物件。欄位順序：期別、涵蓋日期、到期日、應收金額、已入帳、差額、狀態。 */
export function periodRow(cells) {
  const [start, end] = String(cells[1]).split('至').map((t) => t.trim());
  return { key: String(cells[0]).trim(), start, end, amount: parseMoney(cells[3]), allocated: parseMoney(cells[4]), outstanding: parseMoney(cells[5]), status: String(cells[6]).trim() };
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const isLeapYear = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
export function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}
/** 與 src/lib/receivables/periods.ts 的 prorate 相同：月租乘日數除以該月日數，半數進位到元。 */
export function prorateRent(monthlyRent, days, monthDays) {
  if (days === monthDays) return monthlyRent;
  return Math.floor((2 * monthlyRent * days + monthDays) / (2 * monthDays));
}
function parseYmd(date) {
  const m = DATE_RE.exec(String(date ?? ''));
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** 合約的租期、租金對到畫面上的應收期別：單一曆月切分、首尾相接蓋滿整個租期、整月是月租、不足月照日數比例。回傳第一個不符的說明，都對就回 null。 */
export function periodMismatch(periods, { startDate, endDate, rent }) {
  if (periods.length === 0) return '沒有任何應收期別';
  if (periods[0].start !== startDate) return `第一期從 ${periods[0].start} 開始，租期從 ${startDate} 開始`;
  if (periods.at(-1).end !== endDate) return `最後一期到 ${periods.at(-1).end}，租期到 ${endDate}`;
  for (let i = 0; i < periods.length; i += 1) {
    const p = periods[i];
    const start = parseYmd(p.start);
    const end = parseYmd(p.end);
    if (!start || !end) return `${p.key} 的起訖日期格式不合法（${p.start} 至 ${p.end}）`;
    if (p.start > p.end) return `${p.key} 起日 ${p.start} 晚於迄日 ${p.end}`;
    const startYm = p.start.slice(0, 7);
    const endYm = p.end.slice(0, 7);
    if (startYm !== endYm) return `${p.key} 跨越不同月份（${p.start} 至 ${p.end}）`;
    if (p.key !== startYm) return `${p.key} 期別與涵蓋日期 ${p.start} 至 ${p.end} 不符`;
    if (i > 0) {
      if (p.start !== addDays(periods[i - 1].end, 1)) return `${p.key} 沒有接著上一期`;
      if (p.key === periods[i - 1].key) return `${p.key} 重複切分同一個月`;
    }
    const monthDays = daysInMonth(start.year, start.month);
    const days = end.day - start.day + 1;
    const expected = prorateRent(rent, days, monthDays);
    if (p.amount !== expected) {
      return days === monthDays
        ? `${p.key} 應收 ${money(p.amount)}，月租是 ${money(rent)}`
        : `${p.key}（${days}/${monthDays} 天）應收 ${money(p.amount)}，依比例應為 ${money(expected)}`;
    }
  }
  return null;
}

/**
 * 分兩次登錄租金的金額（照 F06-C04 E01 的比例：30000 的租約先收 12000、再收 25000）。
 * 第一筆讓第一期部分入帳；第二筆補足第一期，剩下的進第二期。
 */
export function partialReceipts(first, second) {
  const a = Math.round(first * 0.4);
  const rest = Math.round((second * 7) / 30);
  return { a, b: first - a + rest, firstShort: first - a, secondPaid: rest, secondShort: second - rest };
}

async function readPeriods(page) {
  const table = page.getByRole('table', exact(UI.ledger.periods));
  await table.waitFor({ timeout: 20_000 });
  const periods = [];
  for (const row of await table.getByRole('row').all()) {
    const cells = await row.getByRole('cell').allInnerTexts();
    if (cells.length >= 7) periods.push(periodRow(cells));
  }
  return periods;
}

/** 押金區塊的約定金額、累計已收、尚未收足。 */
export function depositBlock(text) {
  const after = (label) => new RegExp(`${label}\\s*(\\S+)`).exec(text)?.[1] ?? '';
  return { agreed: parseMoney(after(UI.ledger.depositAgreed)), received: parseMoney(after(UI.ledger.depositReceived)), short: after(UI.ledger.depositShort) };
}
const readDeposit = async (page) => depositBlock(await region(page, UI.ledger.deposit).innerText());

async function receiptCount(page) {
  const table = page.getByRole('table', exact(UI.ledger.receipts));
  if ((await table.count()) === 0) return 0;
  return (await table.getByRole('row').count()) - 1;
}

/** 案件頁的狀態標籤。 */
async function expectState(page, caseId, label) {
  await page.goto(`/cases/${caseId}`);
  await page.locator('h1').first().waitFor({ timeout: 20_000 });
  await page.getByText(label, { exact: true }).first().waitFor({ timeout: 20_000 }).catch(() => {
    throw new Error(`案件頁沒有顯示「${label}」`);
  });
}

/** 讀合約欄位（期望值）。 */
async function contractFields(api, contractId) {
  const fields = ok(await api.contract(contractId), '合約')?.fields;
  must(fields?.tenantEmail && fields.rent > 0 && fields.deposit > 0 && fields.startDate && fields.endDate, '合約缺少承租人 email、租金、押金或租期');
  return fields;
}

// ---- 簽完之後（F05-C04） ----

/** 在合約頁按送簽（不由程式代送）。回 { status, body }，和原本的 API 呼叫同一個形狀，交給「簽完到合約生效」判斷。 */
export async function sendOnScreen(page, contractId) {
  await page.goto(`/contracts/${contractId}`);
  await page.getByRole('button', exact(UI.contract.send)).click({ timeout: 30_000 });
  const confirm = page.getByRole('alertdialog').getByRole('button', exact(UI.contract.confirmSend));
  await confirm.waitFor({ timeout: 20_000 });
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/contracts/${contractId}/send`, { timeout: 120_000 }),
    confirm.click(),
  ]);
  return { status: response.status(), body: await response.json().catch(() => null) };
}

/** 屋主在合約頁看到已完成，按下載拿到已簽 PDF。readFile(path) 讀下載的檔。 */
export async function signedPdfFlow({ page, contractId, readFile, isPdf }) {
  await page.goto(`/contracts/${contractId}`);
  await page.locator('h1').first().waitFor({ timeout: 20_000 });
  await page.getByText(UI.contract.completed, { exact: true }).first().waitFor({ timeout: 20_000 });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('link', exact(UI.contract.download)).first().click(),
  ]);
  const path = await download.path();
  must(path && isPdf(await readFile(path)), '下載到的檔不是 PDF');
  return { detail: '屋主按下載拿到已簽 PDF' };
}

/** 生效後自動建立的押金約定與應收期別，在帳務頁籤對合約的數字。 */
export async function openedLedgerFlow({ page, api, caseId, contractId }) {
  const terms = await contractFields(api, contractId);
  await expectState(page, caseId, UI.state.active);
  await openTab(page, caseId, UI.tabs.billing);
  const periods = await readPeriods(page);
  const mismatch = periodMismatch(periods, terms);
  must(!mismatch, `應收期別和合約不符：${mismatch}`);
  const touched = periods.find((p) => p.status !== UI.ledger.unpaid);
  must(!touched, `還沒收款，${touched?.key} 卻是「${touched?.status}」`);
  const deposit = await readDeposit(page);
  must(deposit.agreed === terms.deposit && deposit.received === 0, `押金約定 ${money(deposit.agreed)}、已收 ${money(deposit.received)}，合約押金是 ${money(terms.deposit)}`);
  return { detail: `押金約定 ${money(deposit.agreed)}、${periods.length} 期應收、月租 ${money(terms.rent)}` };
}

// ---- 修繕（F06-C02） ----

const TENANT_REPORT = '驗收：冷氣不冷、主臥';
const OWNER_REPORT = '驗收：水龍頭滴水';
const repairItem = (page, description) => region(page, UI.repair.region).getByRole('listitem').filter({ hasText: description });

/**
 * 承租人在自己的案件頁報修；屋主從站內通知進案件，按開始處理。
 * 承租人送出當下有沒有看到「已送出報修」記在 journey.tenantSawDone，由下一項判定（#1777 曾讓這一項失敗）；
 * 這一項改用重新整理後清單上的紀錄確認承租人送出去了。
 */
export async function tenantRepairFlow({ tenantPage, page, api, caseId, poll, journey }) {
  await tenantPage.goto('/tenant');
  await tenantPage.locator(`a[href^="/tenant/cases/${caseId}"]`).first().click({ timeout: 30_000 });
  await tenantPage.getByRole('tab', exact(UI.tenant.tab)).click({ timeout: 20_000 });
  await tenantPage.getByRole('button', exact(UI.tenant.open)).click({ timeout: 20_000 });
  await tenantPage.getByLabel(UI.tenant.description).fill(TENANT_REPORT);
  await tenantPage.getByRole('button', exact(UI.tenant.submit)).click();
  journey.tenantSawDone = await tenantPage.getByText(UI.tenant.done).first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
  await tenantPage.reload();
  await tenantPage.getByRole('tab', exact(UI.tenant.tab)).click({ timeout: 20_000 });
  await tenantPage.getByText(TENANT_REPORT).first().waitFor({ timeout: 20_000 }).catch(() => {
    throw new Error('承租人重新整理後，清單沒有這筆報修');
  });
  await page.goto('/notifications');
  await page.locator(`a[href^="/cases/${caseId}"]`).filter({ hasText: UI.notification.title }).first().click({ timeout: 30_000 });
  await page.waitForURL((url) => url.pathname === `/cases/${caseId}`, { timeout: 20_000 });
  await openTab(page, caseId, UI.tabs.handover);
  const item = repairItem(page, TENANT_REPORT);
  await item.getByText(UI.repair.stateReported, { exact: true }).waitFor({ timeout: 20_000 });
  await item.getByRole('button', exact(UI.repair.start)).click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.repair.startConfirm)).click();
  await item.getByText(UI.repair.stateInProgress, { exact: true }).waitFor({ timeout: 20_000 });
  await waitUntil(
    async () => repairRecords(ok(await api.repairs(caseId), '修繕列表')).some((r) => r.description === TENANT_REPORT && r.state === 'in_progress'),
    () => '畫面顯示處理中，但修繕列表沒有這筆處理中的紀錄',
    poll,
  );
  return { detail: '承租人自己送出報修，屋主收到站內通知並開始處理' };
}

/** 承租人按送出當下看得到已送出。 */
export async function tenantFeedbackFlow({ journey }) {
  must(journey.tenantSawDone === true, `按「送出報修」後沒有出現「${UI.tenant.done}」，表單沒有收起`);
  return { detail: '承租人送出後看到已送出報修' };
}

/**
 * 代登：報修人是那位承租人、管道電話。完成時缺費用或付款方送不出去，費用填 0 可以；完成後沒有退回或修改的按鈕。
 */
export async function repairFlow({ page, api, caseId, contractId, poll }) {
  const { tenantName } = await contractFields(api, contractId);
  await openTab(page, caseId, UI.tabs.handover);
  await region(page, UI.repair.region).getByRole('button', exact(UI.repair.create)).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(UI.repair.description).fill(OWNER_REPORT);
  await dialog.getByLabel(UI.repair.channel).selectOption({ label: UI.repair.channelOption });
  const reporter = dialog.getByLabel(UI.repair.reporter);
  const choice = (await reporter.locator('option').allInnerTexts()).find((t) => t.startsWith(tenantName));
  must(choice, `報修人選單沒有承租人「${tenantName}」`);
  await reporter.selectOption({ label: choice });
  await dialog.getByRole('button', exact(UI.repair.submit)).click();
  const item = repairItem(page, OWNER_REPORT);
  await item.getByText(UI.repair.stateReported, { exact: true }).waitFor({ timeout: 20_000 });
  for (const text of [tenantName, UI.repair.channelOption]) {
    must((await item.innerText()).includes(text), `這筆紀錄沒有顯示「${text}」`);
  }
  await item.getByRole('button', exact(UI.repair.start)).click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.repair.startConfirm)).click();
  await item.getByText(UI.repair.stateInProgress, { exact: true }).waitFor({ timeout: 20_000 });

  await item.getByRole('button', exact(UI.repair.complete)).click();
  const complete = page.getByRole('dialog');
  const send = complete.getByRole('button', exact(UI.repair.completeSubmit));
  // 缺哪一欄都送不出去：確認視窗不出現，欄位標成錯誤
  const blocked = async (what) => {
    await send.click();
    await complete.locator('[aria-invalid="true"]').first().waitFor({ timeout: 10_000 }).catch(() => {
      throw new Error(`${what}時沒有擋下`);
    });
    must((await page.getByRole('alertdialog').count()) === 0, `${what}時仍跳出完成確認`);
  };
  await blocked('費用與付款方都沒填');
  await complete.getByLabel(UI.repair.cost).fill('0');
  await blocked('沒選付款方');
  await complete.getByLabel(UI.repair.cost).fill('');
  await complete.getByLabel(UI.repair.payer).selectOption({ label: UI.repair.payerOption });
  await blocked('沒填費用');
  await complete.getByLabel(UI.repair.cost).fill('0');
  await send.click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.repair.completeConfirm)).click();
  await item.getByText(UI.repair.stateCompleted, { exact: true }).waitFor({ timeout: 20_000 });
  for (const name of [UI.repair.start, UI.repair.complete, UI.repair.cancelRecord]) {
    must((await item.getByRole('button', exact(name)).count()) === 0, `已完成的紀錄還有「${name}」按鈕`);
  }
  await waitUntil(
    async () => repairRecords(ok(await api.repairs(caseId), '修繕列表')).some((r) => r.description === OWNER_REPORT && r.state === 'completed' && r.reportChannel === 'phone'),
    () => '畫面顯示已完成，但修繕列表沒有這筆電話報修的已完成紀錄',
    poll,
  );
  return { detail: '代承租人登錄電話報修；缺欄擋下、費用 0 完成；完成後沒有修改按鈕' };
}

// ---- 收租與押金（F06-C04） ----

/** 在帳務頁籤按「登錄收租」填一筆。等這次 POST 完成且對話框關閉，避免匹配前一筆殘留的「已登錄收租」提示。 */
async function registerReceipt(page, caseId, { amount, deposit = false }) {
  await page.getByRole('button', exact(UI.ledger.open)).click({ timeout: 20_000 });
  const dialog = page.getByRole('dialog');
  if (deposit) await dialog.getByLabel(UI.ledger.purpose).selectOption({ label: UI.ledger.purposeDeposit });
  await dialog.getByLabel(UI.ledger.amount).fill(String(amount));
  // 預設帳戶沒有時，帳戶欄是空的：選第一個真的帳戶（第 0 個選項是「請選擇」）
  const account = dialog.getByLabel(UI.ledger.account);
  if ((await account.inputValue()) === '') await account.selectOption({ index: 1 });
  await dialog.getByRole('button', exact(UI.ledger.submit)).click();
  const isReceiptPost = (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/cases/${caseId}/receipts`;
  const [firstRes] = await Promise.all([
    page.waitForResponse(isReceiptPost, { timeout: 20_000 }),
    page.getByRole('alertdialog').getByRole('button', exact(UI.ledger.confirm)).click(),
  ]);
  // 押金的帳戶持有人和出租人不同時，後端回 409 holder_ack_required，多一個確認視窗
  if (firstRes.status() === 409 && (await firstRes.json().catch(() => null))?.code === 'holder_ack_required') {
    const holder = page.getByRole('alertdialog').getByRole('button', exact(UI.ledger.holderConfirm));
    await holder.waitFor({ timeout: 20_000 });
    await Promise.all([
      page.waitForResponse(isReceiptPost, { timeout: 20_000 }),
      holder.click(),
    ]);
  }
  await dialog.waitFor({ state: 'detached', timeout: 20_000 });
  await page.getByText(UI.ledger.done).first().waitFor({ timeout: 20_000 });
}

const describePeriod = (p) => `${p.key} ${p.status}，差 ${money(p.outstanding)}`;

/**
 * 收租登錄：先登錄押金（只算押金，不沖租金），入帳日填未來日期被擋下，再分兩次登錄租金，每次在畫面讀回哪幾期沒收足。
 */
export async function receiptFlow({ page, api, caseId, today }) {
  await api.ensureAccount();
  await openTab(page, caseId, UI.tabs.billing);
  const before = await readPeriods(page);
  const { agreed } = await readDeposit(page);

  await registerReceipt(page, caseId, { amount: agreed, deposit: true });
  await waitUntil(async () => (await readDeposit(page)).short === UI.ledger.depositFull, () => '登錄押金後，押金區塊沒有顯示已收足');
  must((await readDeposit(page)).received === agreed, '押金累計已收和登錄的金額不同');
  const afterDeposit = await readPeriods(page);
  must(afterDeposit.every((p) => p.status === UI.ledger.unpaid), '登錄押金後，有租金期別不是未入帳：押金沖到租金了');
  must((await receiptCount(page)) === 1, '登錄押金後，入帳紀錄不是 1 筆');

  await page.getByRole('button', exact(UI.ledger.open)).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(UI.ledger.amount).fill('1000');
  // 讀表單預填日並加 2 天，避免跨台北午夜 00:00 競態造成「今天 + 1」變成新一天
  const prefilledDate = (await dialog.getByLabel(UI.ledger.valueDate).inputValue()) || today;
  const futureDate = addDays(prefilledDate, 2);
  await dialog.getByLabel(UI.ledger.valueDate).fill(futureDate);
  await dialog.getByRole('button', exact(UI.ledger.submit)).click();
  await dialog.getByText(UI.ledger.futureDate).first().waitFor({ timeout: 10_000 }).catch(() => {
    throw new Error(`入帳日填未來日期（${futureDate}）沒有被擋下`);
  });
  must((await page.getByRole('alertdialog').count()) === 0, `入帳日填未來日期（${futureDate}）仍跳出確認視窗`);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 10_000 });
  must((await receiptCount(page)) === 1, `入帳日填未來日期（${futureDate}）後，入帳紀錄多了一筆`);

  const [p1, p2] = before;
  const plan = partialReceipts(p1.amount, p2.amount);
  await registerReceipt(page, caseId, { amount: plan.a });
  let now;
  await waitUntil(
    async () => ((now = await readPeriods(page)), now[0].status === UI.ledger.partial && now[0].outstanding === plan.firstShort),
    () => `收 ${money(plan.a)} 後第一期必須部分入帳、差 ${money(plan.firstShort)}，畫面是 ${describePeriod(now[0])}`,
  );
  must(now.slice(1).every((p) => p.status === UI.ledger.unpaid), '第一筆租金沖到第一期以外');
  await registerReceipt(page, caseId, { amount: plan.b });
  await waitUntil(
    async () => ((now = await readPeriods(page)), now[0].status === UI.ledger.paid && now[1].status === UI.ledger.partial && now[1].allocated === plan.secondPaid && now[1].outstanding === plan.secondShort),
    () => `再收 ${money(plan.b)} 後第一期必須收足、第二期收 ${money(plan.secondPaid)} 差 ${money(plan.secondShort)}，畫面是 ${describePeriod(now[0])}；${describePeriod(now[1])}`,
  );
  must(now.slice(2).every((p) => p.status === UI.ledger.unpaid), '第三期以後不是未入帳');
  must((await receiptCount(page)) === 3, '入帳紀錄不是 3 筆');
  return { detail: `押金 ${money(agreed)} 收足不沖租金；租金分兩筆後第一期收足、第二期差 ${money(plan.secondShort)}；入帳日填未來日期（${futureDate}）被擋下` };
}

// ---- 退租（F06-C05、F06-C03） ----

/** 選「提前終止」填終止日與原因，按到確認發起。 */
async function startEarlyTermination(page, caseId, terminationDate) {
  await openTab(page, caseId, UI.tabs.handover);
  await region(page, UI.moveOut.start).getByRole('button', exact(UI.moveOut.start)).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(UI.termination.reasonKind).selectOption({ label: UI.termination.early });
  await dialog.getByLabel(UI.termination.date).fill(terminationDate);
  await dialog.getByLabel(UI.termination.reason).fill('驗收：承租人調職');
  await dialog.getByRole('button', exact(UI.moveOut.start)).click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.moveOut.startConfirm)).click();
}

async function fillMoveOutDraft(area, today) {
  await area.getByLabel(UI.moveIn.date).waitFor({ timeout: 20_000 });
  await area.getByLabel(UI.moveIn.date).fill(today);
  await area.getByLabel(UI.moveIn.electricity, { exact: true }).fill('200');
  await area.getByLabel(UI.moveIn.gas, { exact: true }).fill('200');
  for (const input of await area.getByPlaceholder(UI.moveIn.rowCondition).all()) await input.fill('正常');
}

/** 終止日取第三期的第 15 天：它和之前的期別保留，之後的要取消。 */
export function terminationDateOf(periods) {
  must(periods.length >= 4, `應收期別只有 ${periods.length} 期，不夠驗取消終止日之後的期別`);
  return addDays(periods[2].start, 14);
}

/**
 * 租期外的終止日被擋下；提前終止發起後取消，案件回到生效中、點交草稿保留；再發起一次。
 */
export async function restartMoveOutFlow({ page, api, caseId, contractId, today, journey }) {
  const { endDate } = await contractFields(api, contractId);
  await openTab(page, caseId, UI.tabs.billing);
  journey.periods = await readPeriods(page);
  journey.terminationDate = terminationDateOf(journey.periods);

  await startEarlyTermination(page, caseId, addDays(endDate, 1));
  await page.getByRole('dialog').getByRole('alert').first().waitFor({ timeout: 20_000 }).catch(() => {
    throw new Error('終止日填在租期外沒有被擋下');
  });
  await expectState(page, caseId, UI.state.active);

  await startEarlyTermination(page, caseId, journey.terminationDate);
  await page.getByText(UI.state.moveOut, { exact: true }).first().waitFor({ timeout: 20_000 });
  const area = region(page, UI.moveOut.region);
  await area.getByRole('button', exact(UI.moveOut.create)).click();
  await fillMoveOutDraft(area, today);
  await area.getByRole('button', exact(UI.termination.saveDraft)).click();
  await area.getByText(UI.termination.draftSaved).first().waitFor({ timeout: 20_000 });

  await page.getByRole('button', exact(UI.termination.cancel)).click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.termination.cancelConfirm)).click();
  await page.getByText(UI.state.active, { exact: true }).first().waitFor({ timeout: 20_000 });
  await expectState(page, caseId, UI.state.active);

  await startEarlyTermination(page, caseId, journey.terminationDate);
  await page.getByText(UI.state.moveOut, { exact: true }).first().waitFor({ timeout: 20_000 });
  await openTab(page, caseId, UI.tabs.handover);
  const kept = await region(page, UI.moveOut.region).getByLabel(UI.moveIn.electricity, { exact: true }).inputValue();
  must(kept === '200', `重新發起後退租點交草稿沒有保留（電表度數是「${kept}」）`);
  return { detail: `租期外的終止日被擋下；取消後回生效中、草稿保留；以終止日 ${journey.terminationDate} 再發起` };
}

/** 送出退租點交、記錄現場確認（案件進結算中），取消終止日之後的應收期別，在帳務頁籤核對。 */
export async function cancelPeriodsFlow({ page, caseId, today, journey }) {
  await openTab(page, caseId, UI.tabs.handover);
  const area = region(page, UI.moveOut.region);
  await fillMoveOutDraft(area, today);
  await area.getByRole('button', exact(UI.moveIn.submit)).click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.moveIn.confirmSubmit)).click();
  const onSite = area.getByRole('button', { name: new RegExp(`^${UI.moveIn.onSite}：`) }).first();
  await onSite.waitFor({ timeout: 20_000 });
  await onSite.click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.moveIn.onSite)).click();
  // 案件進結算中：結算頁籤出現
  const tab = page.getByRole('tab', exact(UI.tabs.settlement));
  await tab.waitFor({ timeout: 30_000 });
  await tab.click();
  const cancel = region(page, UI.termination.cancelPeriodsRegion);
  await cancel.getByRole('button', exact(UI.termination.cancelPeriods)).click({ timeout: 20_000 });
  await page.getByRole('alertdialog').getByRole('button', exact(UI.termination.cancelPeriodsConfirm)).click();
  await page.getByText(UI.termination.cancelPeriodsDone).first().waitFor({ timeout: 20_000 });

  await openTab(page, caseId, UI.tabs.billing);
  const after = await readPeriods(page);
  const wrong = periodsAfterCancel(journey.periods, after, journey.terminationDate);
  must(!wrong, `取消之後的應收不對：${wrong}`);
  return { detail: `終止日 ${journey.terminationDate} 之後的 ${after.filter((p) => p.status === UI.ledger.cancelled).length} 期已取消，終止日所在期別金額不變` };
}

const VALID_KEPT_STATUSES = new Set([UI.ledger.unpaid, UI.ledger.partial, UI.ledger.paid]);

/** 終止日之後才開始的期別已取消；其他期別沒取消、狀態與先前相同且屬合法的未取消狀態、金額不變。回傳第一個不符的說明。 */
export function periodsAfterCancel(before, after, terminationDate) {
  if (before.length !== after.length) return `期數從 ${before.length} 變成 ${after.length}`;
  for (let i = 0; i < after.length; i += 1) {
    const shouldCancel = before[i].start > terminationDate;
    const cancelled = after[i].status === UI.ledger.cancelled;
    if (cancelled !== shouldCancel) return `${after[i].key}（${after[i].start} 起）狀態是「${after[i].status}」`;
    if (!shouldCancel) {
      if (after[i].status !== before[i].status) return `${after[i].key} 保留期別狀態從「${before[i].status}」變成「${after[i].status}」`;
      if (!VALID_KEPT_STATUSES.has(after[i].status)) return `${after[i].key} 保留期別狀態不是合法的未取消狀態：「${after[i].status}」`;
    }
    if (after[i].amount !== before[i].amount) return `${after[i].key} 應收金額從 ${money(before[i].amount)} 變成 ${money(after[i].amount)}`;
  }
  return null;
}

/** 一次登錄超過剩下應收的金額：各期收足，多的記為預收租金。 */
export async function prepaidFlow({ page, caseId }) {
  const extra = 10_000;
  await openTab(page, caseId, UI.tabs.billing);
  const before = (await readPeriods(page)).filter((p) => p.status !== UI.ledger.cancelled);
  const due = before.reduce((sum, p) => sum + p.outstanding, 0);
  await registerReceipt(page, caseId, { amount: due + extra });
  await waitUntil(
    async () => (await readPeriods(page)).filter((p) => p.status !== UI.ledger.cancelled).every((p) => p.status === UI.ledger.paid && p.outstanding === 0),
    () => '登錄超過應收的金額後，還有期別沒收足',
  );
  const summary = await region(page, UI.ledger.periods).innerText();
  must(new RegExp(`${UI.ledger.prepaid}\\s*\\${money(extra)}`).test(summary), `帳務頁沒有顯示預收租金 ${money(extra)}`);
  return { detail: `剩下 ${money(due)} 收 ${money(due + extra)}：${before.length} 期收足，預收租金 ${money(extra)}` };
}

/** 結算頁籤記錄系統外結清的日期與備註後結案，再讀回紀錄。 */
export async function settleFlow({ page, api, caseId, today, poll }) {
  const note = '驗收：系統外結算，押金已結清';
  await openTab(page, caseId, UI.tabs.settlement);
  // 必填欄的標籤帶 aria-hidden 的星號，用可存取名稱比對
  const noteField = page.getByRole('textbox', exact(UI.settlement.note));
  await noteField.waitFor({ timeout: 20_000 });
  await page.getByLabel(UI.settlement.settledOn).fill(today);
  await noteField.fill(note);
  // 押金餘額不是 0 時多一欄未結原因（必填）
  const reason = page.getByLabel(UI.settlement.reason);
  if ((await reason.count()) > 0) await reason.fill('驗收：示範資料，押金不實際收付');
  await page.getByRole('button', exact(UI.settlement.submit)).click();
  await page.getByRole('alertdialog').getByRole('button', exact(UI.settlement.confirm)).click();
  await page.getByText(UI.settlement.done).first().waitFor({ timeout: 30_000 });
  await expectState(page, caseId, UI.state.closed);
  await openTab(page, caseId, UI.tabs.settlement);
  const record = region(page, UI.settlement.record);
  await record.waitFor({ timeout: 20_000 });
  const text = await record.innerText();
  must(text.includes(today) && text.includes(note), '結算紀錄沒有顯示結算日與備註');
  await waitUntil(
    async () => ok(await api.caseDetail(caseId), '案件')?.case?.state === 'closed',
    () => '畫面顯示案件已結案，但案件狀態不是 closed',
    poll,
  );
  return { detail: '系統外結清的日期與備註已記錄，案件已結案' };
}

// ---- 登記 ----

export const SEND_ON_SCREEN_CHECK = '點點簽沙盒：簽完到合約生效';

export const CHECKS = {
  pdf: '下載已簽 PDF',
  opened: '案件生命週期：生效後自動建立押金與應收',
  moveIn: '案件生命週期：入住點交',
  tenantRepair: '案件生命週期：承租人自己報修，屋主收到通知',
  tenantFeedback: '案件生命週期：承租人送出報修後看到已送出',
  repair: '案件生命週期：報修處理',
  receipt: '案件生命週期：收租登錄',
  restart: '案件生命週期：退租取消後再發起',
  cancelPeriods: '案件生命週期：取消終止日之後的應收',
  prepaid: '案件生命週期：超收記預收租金',
  settle: '案件生命週期：退租到結案',
};

/**
 * 租期五件事（F05-C04、F06-C02、F06-C03、F06-C04、F06-C05）這次沒涵蓋或只驗一部分的例子，
 * 逐條核對 docs/decisions/register.json 與產品程式，分成「做好了、這次沒驗」（not_verified）與「產品還沒做」（not_built），
 * 與 docs/deployment.md「部署後驗收」逐條對應；驗收摘要分兩個數字印出，避免把全部通過讀成全部例子都做得到，也避免把已做好項目誤寫成還沒做。
 */
export const UNCOVERED_LEASE_EXAMPLES = [
  { id: 'F05-C04 E03', title: '承租人按「沒簽過」，合約變拒簽不生效', status: 'not_verified', partial: false, ticket: null, note: '後端已做好、這次沒從畫面走（還沒開票；#1774 僅涵蓋 F05-C03 紙本確認，未涵蓋拒簽）' },
  { id: 'F06-C04 E04', title: '押金登錄超過約定金額被擋下', status: 'not_verified', partial: false, ticket: 1746, note: '產品已擋下，這次沒從畫面驗（見 register.json I25）' },
  { id: 'F06-C03 E02', title: '提前終止後取消之後的應收，帳只算一次', status: 'not_verified', partial: true, ticket: 1784, note: '預收釋出已做好（#1784），這次只驗未入帳期別取消、未從畫面驗預繳租金後釋出預收' },
  { id: 'F06-C04 E03', title: '過了寬限期才把這一期標成逾期', status: 'not_built', partial: false, ticket: 223, note: '產品還沒做：逾期判定與寬限天數尚未實作（國定假日順延見 #1795，見 register.json I27、I40）' },
  { id: 'F06-C04 E06', title: '逾期時屋主能記催告，紀錄不能改', status: 'not_built', partial: false, ticket: 223, note: '產品還沒做：欠租催告紀錄尚未實作（見 register.json I27、I28）' },
  { id: 'F06-C05 E04', title: '點交送出後取消退租要每個人同意', status: 'not_built', partial: false, ticket: 1602, note: '產品還沒做：點交送出後目前仍允許出租方自行取消（見 register.json S03、I30）' },
  { id: 'F06-C03 E03', title: '提早搬走時租金與押金結清算得對', status: 'not_built', partial: false, ticket: 1769, note: '產品還沒做：押金與當月租金結清算式與畫面尚未實作（見 register.json I22、I23、I42）' },
  { id: 'F06-C03 E04', title: '沒先通知就任意終止最多賠一個月', status: 'not_built', partial: false, ticket: 1603, note: '產品還沒做：依約任意終止通知不足一個月與賠償上限提醒尚未併入（以 #1603 為主，結清計算另見 #1769，見 register.json S26、I31）' },
];

/** 依狀態彙總未涵蓋例子數量：做好了、這次沒驗 vs 產品還沒做。 */
export function uncoveredCounts(examples = UNCOVERED_LEASE_EXAMPLES) {
  return {
    notVerified: examples.filter((e) => e.status === 'not_verified').length,
    notBuilt: examples.filter((e) => e.status === 'not_built').length,
  };
}

const fakeJson = (status, body = '{"data":{}}') => (route) => route.fulfill({ status, contentType: 'application/json', body });

/**
 * 每個流程的「故意弄壞」條件清單（供本機／CI 故意弄壞執行使用）：
 * 單元測試只守這份清單齊全（畫面送簽＋11 項租期檢查各有至少一個條件，且路徑對應到現有 API 檔），
 * 不在單元測試內實跑瀏覽器流程；各流程遇到條件時真的會失敗，仍由本機／CI 實際執行故意弄壞模式驗證。
 * during（選填）：攔截發生的步驟名稱；省略時等同 check。
 */
export const LEASE_FAULTS = [
  { check: SEND_ON_SCREEN_CHECK, what: '送簽請求沒有到伺服器，只回成功', method: 'POST', pattern: /^\/api\/contracts\/[^/]+\/send$/, samplePath: '/api/contracts/C1/send', handle: fakeJson(200) },
  { check: CHECKS.pdf, what: '下載回來的不是 PDF', method: 'GET', pattern: /^\/api\/contracts\/[^/]+\/signed-pdf$/, samplePath: '/api/contracts/C1/signed-pdf', handle: (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="broken.pdf"' }, body: 'not a pdf' }) },
  {
    check: CHECKS.opened,
    what: '帳務資料少一期應收',
    method: 'GET',
    pattern: /^\/api\/cases\/[^/]+\/ledger$/,
    samplePath: '/api/cases/K1/ledger',
    handle: async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.periods = body.data.periods.slice(0, -1);
      await route.fulfill({ response, json: body });
    },
  },
  { check: CHECKS.moveIn, what: '入住點交現場確認沒有寫進伺服器', method: 'POST', pattern: /^\/api\/cases\/[^/]+\/inspections\/[^/]+\/on-site-confirm$/, samplePath: '/api/cases/K1/inspections/I1/on-site-confirm', handle: fakeJson(200) },
  { check: CHECKS.tenantRepair, what: '承租人的報修沒有存進去', method: 'POST', pattern: /^\/api\/tenant\/cases\/[^/]+\/repairs$/, samplePath: '/api/tenant/cases/K1/repairs', handle: fakeJson(201) },
  {
    check: CHECKS.tenantFeedback,
    during: CHECKS.tenantRepair,
    what: '承租人報修已送進伺服器，但前端收到錯誤而沒顯示「已送出報修」',
    method: 'POST',
    pattern: /^\/api\/tenant\/cases\/[^/]+\/repairs$/,
    samplePath: '/api/tenant/cases/K1/repairs',
    handle: async (route) => {
      await route.fetch();
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"模擬送出後提示失敗"}' });
    },
  },
  { check: CHECKS.repair, what: '代登的電話報修沒有存進去', method: 'POST', pattern: /^\/api\/cases\/[^/]+\/repairs$/, samplePath: '/api/cases/K1/repairs', handle: fakeJson(201) },
  { check: CHECKS.receipt, what: '收租沒有存進去', method: 'POST', pattern: /^\/api\/cases\/[^/]+\/receipts$/, samplePath: '/api/cases/K1/receipts', handle: fakeJson(201) },
  { check: CHECKS.restart, what: '取消退租沒有生效', method: 'POST', pattern: /^\/api\/cases\/[^/]+\/move-out\/cancel$/, samplePath: '/api/cases/K1/move-out/cancel', handle: fakeJson(200) },
  { check: CHECKS.cancelPeriods, what: '取消應收期別沒有生效', method: 'POST', pattern: /^\/api\/cases\/[^/]+\/ledger\/cancel-periods$/, samplePath: '/api/cases/K1/ledger/cancel-periods', handle: fakeJson(200) },
  { check: CHECKS.prepaid, what: '超收的那一筆沒有存進去', method: 'POST', pattern: /^\/api\/cases\/[^/]+\/receipts$/, samplePath: '/api/cases/K1/receipts', handle: fakeJson(201) },
  { check: CHECKS.settle, what: '結算沒有存進去', method: 'POST', pattern: /^\/api\/cases\/[^/]+\/settlement$/, samplePath: '/api/cases/K1/settlement', handle: fakeJson(200) },
];

const DEFAULT_FLOWS = {
  pdf: signedPdfFlow,
  opened: openedLedgerFlow,
  moveIn: moveInFlow,
  tenantRepair: tenantRepairFlow,
  tenantFeedback: tenantFeedbackFlow,
  repair: repairFlow,
  receipt: receiptFlow,
  restart: restartMoveOutFlow,
  cancelPeriods: cancelPeriodsFlow,
  prepaid: prepaidFlow,
  settle: settleFlow,
};

/**
 * 登記這一段的全部驗收項目。deps：check（runCheck 的包裝）、after（前置項目名稱）、lease()（{ caseId, contractId } 或 null）、
 * ownerPage()、signInAs(email) → page、get(page, path) 與 post(page, path, data) → { status, body }、readFile(path)、isPdf(bytes)、
 * flows（選填，單元測試用假的流程函式測註冊與前置相依）。
 */
export async function registerLeaseChecks({ check, after, lease, ownerPage, signInAs, get, post, readFile, isPdf, flows = DEFAULT_FLOWS }) {
  const journey = {};
  const run = (name, flow, requires = []) =>
    check(name, async () => {
      const target = lease();
      if (!target?.caseId) throw new Error(ACCEPTANCE_NO_CASE);
      const page = ownerPage();
      const read = (path) => get(page, path);
      return flow({
        page,
        ...target,
        journey,
        today: taipeiToday(),
        readFile,
        isPdf,
        api: {
          contract: (id) => read(`/api/contracts/${id}`),
          inspections: (id) => read(`/api/cases/${id}/inspections`),
          repairs: (id) => read(`/api/cases/${id}/repairs`),
          caseDetail: (id) => read(`/api/cases/${id}`),
          // 驗收組織沒有可用的收款帳戶時，備一個現金收取的帳戶。有就不再建，所以只建一次
          ensureAccount: async () => {
            const list = await read('/api/payment-accounts');
            if (list.status !== 200) throw new Error(`收款帳戶列表回應 ${list.status}`);
            if ((list.body?.data ?? []).some((a) => a.active)) return;
            const created = await post(page, '/api/payment-accounts', { name: '收款帳戶', holderKind: 'lessor', holderName: '周○生', method: 'cash' });
            if (created.status !== 201) throw new Error(`備收款帳戶回應 ${created.status} ${String(created.body?.error ?? '').slice(0, 120)}`.trim());
          },
        },
      });
    }, [after, ...requires]);

  await run(CHECKS.pdf, flows.pdf);
  await run(CHECKS.opened, flows.opened);
  await run(CHECKS.moveIn, flows.moveIn);
  await run(CHECKS.tenantRepair, async (ctx) => {
    const { tenantEmail } = await contractFields(ctx.api, ctx.contractId);
    return flows.tenantRepair({ ...ctx, tenantPage: await signInAs(tenantEmail) });
  });
  await run(CHECKS.tenantFeedback, flows.tenantFeedback, [CHECKS.tenantRepair]);
  await run(CHECKS.repair, flows.repair);
  await run(CHECKS.receipt, flows.receipt);
  // 退租點交對照入住點交，所以入住點交沒有通過時不走
  await run(CHECKS.restart, flows.restart, [CHECKS.moveIn]);
  await run(CHECKS.cancelPeriods, flows.cancelPeriods, [CHECKS.restart]);
  await run(CHECKS.prepaid, flows.prepaid, [CHECKS.cancelPeriods]);
  await run(CHECKS.settle, flows.settle, [CHECKS.cancelPeriods]);
}

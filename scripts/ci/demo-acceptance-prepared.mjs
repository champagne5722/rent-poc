// 部署後驗收：「要先備好起點」的幾件事（#1774）。共有人同意書（F01-C05）、租約到期房子沒還（F06-C08）、
// 房子換屋主（F01-C07）、紙本簽署（F05-C03）。每一項照使用者的方式從畫面按到底，再核對結果。
// 起點由種子備好（src/lib/demo-seed/mock-data/seed/acceptance-prepared.ts），用的是驗收專用組織與一般名字。
// 不呼叫點點簽：共有人同意的檢查不送簽，需要送簽的兩件走紙本簽署，不用簽署沙盒的份數。
// 會被用掉的起點（同意書、到期租約、紙本草稿）每次取最舊的一件；用完時判失敗並寫出補法，不略過。
// 換屋主沒有備好的房子：每次從畫面登錄一間新的建號。
//
// broken（本機與 CI 的「先失敗」用，示範站不得用）：每一項少做那一件讓它成立的事，用來證明檢查抓得到。
// 本檔是獨立的 Node 模組，不 import 應用程式碼。page 與讀取用的 get 由呼叫端傳入。
import { UI as LIFECYCLE_UI, taipeiToday, waitUntil, inspectionOf } from './demo-acceptance-lifecycle.mjs';

/** 驗收專用組織的管理員。和 acceptance-prepared.ts 的常數相同（demo-acceptance-prepared.test.mjs 對照）。 */
export const PREPARED_ACCOUNTS = {
  coOwner: 'hu@example.com',
  holdover: 'kang@example.com',
  operatorHost: 'fang@example.com',
  seller: 'shih@example.com',
  buyer: 'yao@example.com',
};

export const ORG_NAMES = { seller: '石先生', buyer: '姚先生' };

/** 起點物件名稱裡的一段，各自唯一。 */
export const PROPERTY = {
  half: '和平東路三段 72 號',
  thirds: '和平東路三段 74 號',
  major: '和平東路三段 76 號',
  joint: '和平東路三段 78 號',
  holdover: '和平東路三段 80 號',
  masterHoldover: '和平東路三段 82 號',
  paper: '和平東路三段 84 號',
};

const COOWNER_NAME = '高○華';

/** 畫面上的字。改畫面用字時，demo-acceptance-prepared.test.mjs 會失敗。 */
export const UI = {
  contract: { blockers: '送簽前還差', send: '送簽', confirmSend: '確認送簽' },
  consent: {
    region: '共有人同意',
    met: '已達門檻',
    notMet: '還沒完成',
    metText: '共有人的同意已完成。',
    noticeAgree: '同意',
    form: '上傳同意書',
    file: '同意書檔案',
    uploaded: '已上傳。等待平台營運者核對。',
    pendingBadge: '待核對',
  },
  consentDesk: { verify: '通過核對', decide: '送出判定', confirm: '確認通過', done: '已通過核對。這份同意書開始計入共有人同意的門檻' },
  holdover: { phrase: '還沒點交歸還', master: '不能包租給業者' },
  paper: {
    form: '上傳掃描檔',
    file: '掃描檔（PDF）',
    signedOn: '簽署日',
    submit: '上傳掃描檔',
    confirmUpload: '確認上傳',
    warning: '簽署日早於可簽日',
    signableOn: '最早可簽日是',
    linksTitle: '確認連結',
    linkExpires: '期限',
    getLink: '的確認連結',
    ack: '我已閱讀個人資料告知',
    confirmButton: '這是我簽的契約',
    reviewTitle: '再確認一次',
    submitConfirm: '送出確認',
    done: '已記錄你的確認',
  },
  register: {
    name: '物件名稱',
    address: '完整地址',
    city: '縣市',
    town: '鄉鎮市區',
    section: '段小段',
    buildingNo: '建號',
    submit: '送出登錄申請',
    agree: '同意並繼續',
    claimedOwner: '你主張的所有權人',
    acquiredAt: '謄本取得時間',
    send: '送出謄本',
  },
  review: {
    keyMatch: '建號相符',
    holderMatch: '名義人相符',
    printedOn: '謄本列印日期',
    sole: '單獨所有',
    seq: '第 1 列的登記次序',
    holder: '第 1 列的遮罩姓名',
    reason: '判定理由',
    decide: '送出判定',
    changedTitle: '所有權部更換',
    changedCheck: '我已確認新謄本是最新的，並了解上列組織會失效',
    confirm: '確認送出判定',
    done: '已判定通過',
  },
  sale: {
    noticeTitle: '物件的所有權登記已變更',
    noticeBody: '平台已將這個物件的所有權登記標為已變更。物件改為唯讀。',
    addUnit: '新增分租單位',
    unitNo: '房號',
    add: '新增',
    notEstablished: '物件尚未成立，要等平台核對通過才能新增分租單位與照片',
    ownershipRegion: '所有權部',
  },
};

/** 檢查項目的名稱。括號裡是需求例子編號，PR 本文的對照表由主控接回 capabilities.json。 */
export const CHECKS = {
  consentBlocked: '共有人同意：同意不夠時合約送不出去，寫出還差誰（F01-C05-E03）',
  consentUpload: '共有人同意：屋主上傳同意書、平台核對後才算同意（F01-C05-E01）',
  consentShare: '共有人同意：持分門檻，四分之三一人即可、三人各三分之一兩人即可（F01-C05-E02）',
  consentJoint: '共有人同意：公同共有要全體同意，過半數不夠（F01-C05-E04）',
  holdoverBlocked: '到期沒點交：送簽下一份租約被擋，不透露是誰（F06-C08-E01）',
  holdoverReleased: '到期沒點交：退租點交現場確認後，下一份租約能送簽（F06-C08-E02）',
  holdoverMaster: '到期沒點交：房子不能包租給業者（F06-C08-E03）',
  saleNotice: '換屋主：新屋主核對通過後，舊屋主收到通知且物件唯讀，新屋主看到自己單獨所有（F01-C07-E01）',
  saleReadonly: '換屋主：舊屋主對唯讀物件的寫入被擋下（F01-C07-E02）',
  salePrivacy: '換屋主：舊屋主看不到新屋主是誰、何時送件（F01-C07-E03）',
  paperEarly: '紙本簽署：簽署日早於可簽日仍能上傳，畫面警示可簽日（F05-C03-E04）',
  paperConfirm: '紙本簽署：上傳掃描檔、承租人用確認連結確認後合約完成（F05-C03-E02）',
};

export const FIXTURE_HINT = '到 GitHub Actions 執行 demo-backfill（分支 demo）補驗收起點（src/lib/demo-seed/mock-data/seed/acceptance-prepared.ts 的 PREPARED_COUNT，docs/deployment.md「補示範資料」）';

// 可以當附件上傳的最小 PDF：伺服器依檔頭判斷類型
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const pdfFile = (name) => ({ name, mimeType: 'application/pdf', buffer: PDF });
const DAY = 86_400_000;
const dayBefore = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) - days * DAY).toISOString().slice(0, 10);

/** 這次登錄用的建號。10000 到 89999，避開種子用的 98xxx；每秒換一個，同一次執行固定。 */
export const saleBuildingNo = (now = Date.now()) => String(10000 + (Math.floor(now / 1000) % 80000));

const ok = (res, what) => {
  if (res.status !== 200) throw new Error(`${what}回應 ${res.status} ${String(res.body?.error ?? '').slice(0, 120)}`.trim());
  return res.body?.data;
};
const must = (condition, message) => {
  if (!condition) throw new Error(message);
};

/**
 * 註冊 12 項檢查。
 * check(name, fn, requires) 由呼叫端的 runCheck 提供；login(key) 登入 PREPARED_ACCOUNTS 或 'operator' 並放進 sessions；
 * get(page, path) 回 { status, body }；newContext() 給沒登入的承租人用。
 */
export async function preparedAcceptance({ check, login, sessions, get, newContext, origin, remaining, requires = [], broken = false }) {
  const unused = {};
  const report = (kind, n) => {
    unused[kind] = n;
    remaining.prepared = Math.min(...Object.values(unused));
  };
  async function pageOf(key) {
    if (!sessions[key]) await login(key);
    return sessions[key].page;
  }
  async function goto(page, path) {
    await page.goto(path);
    await page.locator('h1').first().waitFor({ timeout: 30_000 });
  }

  /** 起點物件底下的租賃案件（建立時間舊到新）。 */
  async function casesOf(page, part, kind = 'lease') {
    const groups = ok(await get(page, '/api/properties?group=object'), '物件列表') ?? [];
    const group = groups.find((g) => String(g.address ?? '').includes(part));
    must(group, `找不到起點物件「${part}」，示範站可能還沒補驗收起點：${FIXTURE_HINT}`);
    const units = new Set(group.units.map((u) => u.id));
    const rows = ok(await get(page, '/api/cases'), '案件列表') ?? [];
    return rows.filter((c) => units.has(c.propertyId) && c.caseKind === kind).sort((a, b) => (a.id < b.id ? -1 : 1));
  }
  async function contractOf(page, caseId) {
    const data = ok(await get(page, `/api/cases/${caseId}`), '案件詳情');
    const id = data?.contracts?.[0]?.id;
    must(id, '起點案件沒有合約');
    return id;
  }
  const consentsOf = async (page, contractId) => ok(await get(page, `/api/contracts/${contractId}/co-owner-consents`), '同意書列表')?.consents ?? [];
  const sendReasons = async (page, contractId) => ok(await get(page, `/api/contracts/${contractId}/send-check`), '送簽前檢查')?.reasons ?? [];
  const hasConsentReason = (reasons) => reasons.some((r) => r.code === 'co_owner_consent_below_threshold');

  /** 這間房子底下最舊、還沒人上傳過同意書的草稿。順便回報剩幾件。 */
  async function untouchedDraft(page, part, kind) {
    const drafts = (await casesOf(page, part)).filter((c) => c.contractStatus === 'draft');
    for (let i = 0; i < drafts.length; i += 1) {
      const contractId = await contractOf(page, drafts[i].id);
      if ((await consentsOf(page, contractId)).length === 0) {
        if (kind) report(kind, drafts.length - i);
        return { caseId: drafts[i].id, contractId };
      }
    }
    if (kind) report(kind, 0);
    throw new Error(`「${part}」沒有還能用的草稿：${FIXTURE_HINT}`);
  }

  /** 合約頁的送簽缺項清單。回傳文字；沒有缺項時是空字串。 */
  async function blockersOnPage(page, contractId) {
    await goto(page, `/contracts/${contractId}`);
    const heading = page.getByText(UI.contract.blockers, { exact: true });
    const button = page.getByRole('button', { name: UI.contract.send, exact: true });
    await heading.or(button).first().waitFor({ timeout: 30_000 });
    if ((await heading.count()) === 0) return { text: '', sendable: true };
    return { text: await heading.first().locator('xpath=..').innerText(), sendable: (await button.count()) > 0 };
  }

  const consentRegion = (page) => page.getByRole('region', { name: UI.consent.region, exact: true });

  /** 屋主在案件頁上傳一份共有人同意書，涵蓋指定的共有人。 */
  async function uploadConsent(page, caseId) {
    await goto(page, `/cases/${caseId}`);
    const area = consentRegion(page);
    await area.waitFor({ timeout: 30_000 });
    const form = area.getByRole('form', { name: UI.consent.form, exact: true });
    const agree = area.getByRole('button', { name: UI.consent.noticeAgree, exact: true });
    await form.or(agree).first().waitFor({ timeout: 30_000 });
    if ((await form.count()) === 0) await agree.click();
    await form.waitFor({ timeout: 20_000 });
    await form.getByLabel(UI.consent.file).setInputFiles(pdfFile('consent.pdf'));
    await form.getByRole('checkbox', { name: new RegExp(COOWNER_NAME) }).check();
    await form.getByRole('button', { name: UI.consent.form, exact: true }).click();
    await area.getByText(UI.consent.uploaded).waitFor({ timeout: 30_000 });
    await area.getByText(UI.consent.pendingBadge, { exact: true }).first().waitFor({ timeout: 20_000 });
  }

  /** 平台營運者在審核台通過這份同意書。 */
  async function approveConsent(consentId) {
    const page = await pageOf('operator');
    await goto(page, `/desk/co-owner-consents/${consentId}`);
    await page.getByRole('radio', { name: UI.consentDesk.verify, exact: true }).check();
    for (const box of await page.getByRole('checkbox').all()) await box.check();
    await page.getByRole('button', { name: UI.consentDesk.decide, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: UI.consentDesk.confirm, exact: true }).click();
    await page.getByText(UI.consentDesk.done).first().waitFor({ timeout: 30_000 });
  }

  const pendingConsent = async (page, contractId) => {
    const found = (await consentsOf(page, contractId)).find((c) => c.status === 'pending_review');
    must(found, '上傳後同意書列表沒有待核對的同意書');
    return found.id;
  };

  const AUTH = [...requires];

  await check(CHECKS.consentBlocked, async () => {
    const page = await pageOf('coOwner');
    // broken：改看四分之三那一間（本來就能送），應該找不到缺項
    const target = broken ? await untouchedDraft(page, PROPERTY.major) : await untouchedDraft(page, PROPERTY.half, 'half');
    const { text, sendable } = await blockersOnPage(page, target.contractId);
    must(text.includes('人數還差 1 位') && text.includes(COOWNER_NAME), `合約頁沒有寫出還差 1 位與要找的共有人（看到：${text.slice(0, 80) || '沒有缺項清單'}）`);
    must(!sendable, '同意不夠時仍出現「送簽」按鈕');
    must(!text.includes('無效'), '缺項文字提到「無效」');
    return { detail: '合約頁寫出還差 1 位與共有人，沒有送簽按鈕' };
  }, AUTH);

  await check(CHECKS.consentUpload, async () => {
    const page = await pageOf('coOwner');
    const target = await untouchedDraft(page, PROPERTY.half, 'half');
    must(hasConsentReason(await sendReasons(page, target.contractId)), '上傳前送簽檢查已經沒有共有人同意的缺項');
    await uploadConsent(page, target.caseId);
    must(hasConsentReason(await sendReasons(page, target.contractId)), '還沒核對就算同意了');
    const consentId = await pendingConsent(page, target.contractId);
    if (!broken) await approveConsent(consentId); // broken：平台不核對
    await goto(page, `/cases/${target.caseId}`);
    await consentRegion(page).getByText(UI.consent.metText).waitFor({ timeout: 20_000 });
    await consentRegion(page).getByText(UI.consent.met, { exact: true }).first().waitFor({ timeout: 20_000 });
    must(!hasConsentReason(await sendReasons(page, target.contractId)), '核對通過後送簽檢查仍有共有人同意的缺項');
    const { text, sendable } = await blockersOnPage(page, target.contractId);
    must(sendable && !text, `核對通過後合約仍不能送簽（${text.slice(0, 80)}）`);
    return { detail: '待核對時不算數，平台通過後達門檻、出現送簽按鈕' };
  }, AUTH);

  await check(CHECKS.consentShare, async () => {
    const page = await pageOf('coOwner');
    const major = await untouchedDraft(page, PROPERTY.major);
    must((await consentsOf(page, major.contractId)).length === 0, '四分之三那一間的合約已經有同意書');
    must(!hasConsentReason(await sendReasons(page, major.contractId)), '一人持四分之三、沒有任何同意書時仍被共有人同意擋下');
    const thirds = await untouchedDraft(page, PROPERTY.thirds, 'thirds');
    must(hasConsentReason(await sendReasons(page, thirds.contractId)), '三人各三分之一、只有一人時沒有擋下');
    // broken：不上傳第二人的同意書
    if (!broken) {
      await uploadConsent(page, thirds.caseId);
      await approveConsent(await pendingConsent(page, thirds.contractId));
    }
    must(!hasConsentReason(await sendReasons(page, thirds.contractId)), '三人各三分之一、兩人同意後仍被擋');
    await goto(page, `/cases/${thirds.caseId}`);
    await consentRegion(page).getByText(UI.consent.metText).waitFor({ timeout: 20_000 });
    return { detail: '四分之三一人即達門檻；三人各三分之一，一人被擋、兩人通過' };
  }, AUTH);

  await check(CHECKS.consentJoint, async () => {
    const page = await pageOf('coOwner');
    // broken：改用分別共有的三分之一那一間，兩人同意就過，所以「仍被擋」不成立
    const target = broken ? await untouchedDraft(page, PROPERTY.thirds) : await untouchedDraft(page, PROPERTY.joint, 'joint');
    await uploadConsent(page, target.caseId);
    await approveConsent(await pendingConsent(page, target.contractId));
    must(hasConsentReason(await sendReasons(page, target.contractId)), '公同共有兩人同意（共三人）就過了門檻');
    const { text, sendable } = await blockersOnPage(page, target.contractId);
    must(text.includes('全體公同共有人') && text.includes('還差 1 位'), `合約頁沒有寫出要全體同意、還差 1 位（看到：${text.slice(0, 80)}）`);
    must(!sendable, '公同共有同意不足時仍出現「送簽」按鈕');
    return { detail: '公同共有三人，兩人同意仍不能送簽' };
  }, AUTH);

  // ---- 到期沒點交 ----

  /** 最舊、舊約還沒發起退租、下一份草稿還在的一組。 */
  async function holdoverPair(page, record) {
    const cases = await casesOf(page, PROPERTY.holdover);
    const byUnit = new Map();
    for (const c of cases) byUnit.set(c.propertyId, [...(byUnit.get(c.propertyId) ?? []), c]);
    const today = taipeiToday();
    const pairs = [...byUnit.values()]
      .filter(([old, next]) => old?.state === 'active' && old.termEnd < today && next?.contractStatus === 'draft')
      .sort((a, b) => (a[0].id < b[0].id ? -1 : 1));
    let found = null;
    let fresh = 0;
    for (const [old, next] of pairs) {
      const views = ok(await get(page, `/api/cases/${old.id}/inspections`), '點交列表');
      if (inspectionOf(views, 'move_out')) continue;
      fresh += 1;
      if (!found) {
        found = { old: old.id, next: next.id };
        if (!record) break;
      }
    }
    if (record) report('holdover', fresh);
    must(found, `沒有到期沒點交、下一份還沒送出的起點：${FIXTURE_HINT}`);
    return found;
  }

  let pair = null;
  await check(CHECKS.holdoverBlocked, async () => {
    const page = await pageOf('holdover');
    pair = await holdoverPair(page, true);
    // broken：改看紙本簽署那間的草稿（沒有到期沒還的舊約），不該出現缺項
    const caseId = broken ? (await untouchedPaperDraft(page)).caseId : pair.next;
    const contractId = await contractOf(page, caseId);
    const { text, sendable } = await blockersOnPage(page, contractId);
    must(text.includes(UI.holdover.phrase), `合約頁沒有寫出「${UI.holdover.phrase}」（看到：${text.slice(0, 80) || '沒有缺項清單'}）`);
    must(!sendable, '房子還沒點交歸還時仍出現「送簽」按鈕');
    must(!/邱怡君|old-tenant/.test(text), '缺項文字透露了原承租人');
    return { detail: '合約頁寫出還沒點交歸還、不透露是誰，沒有送簽按鈕' };
  }, AUTH);

  /** 在舊案件發起退租、建立並送出退租點交、記錄現場確認。 */
  async function moveOut(page, caseId) {
    await goto(page, `/cases/${caseId}`);
    const tabName = LIFECYCLE_UI.tabs.handover;
    await page.getByRole('tab', { name: tabName, exact: true }).click();
    await page.getByRole('region', { name: LIFECYCLE_UI.moveOut.start, exact: true }).getByRole('button', { name: LIFECYCLE_UI.moveOut.start, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: LIFECYCLE_UI.moveOut.start, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: LIFECYCLE_UI.moveOut.startConfirm, exact: true }).click();
    const area = page.getByRole('region', { name: LIFECYCLE_UI.moveOut.region, exact: true });
    await area.getByRole('button', { name: LIFECYCLE_UI.moveOut.create, exact: true }).click();
    await area.getByLabel(LIFECYCLE_UI.moveIn.date).waitFor({ timeout: 20_000 });
    await area.getByLabel(LIFECYCLE_UI.moveIn.date).fill(taipeiToday());
    await area.getByLabel(LIFECYCLE_UI.moveIn.electricity, { exact: true }).fill('200');
    await area.getByLabel(LIFECYCLE_UI.moveIn.gas, { exact: true }).fill('200');
    for (const input of await area.getByPlaceholder(LIFECYCLE_UI.moveIn.rowCondition).all()) await input.fill('正常');
    await area.getByRole('button', { name: LIFECYCLE_UI.moveIn.submit, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: LIFECYCLE_UI.moveIn.confirmSubmit, exact: true }).click();
    const onSite = area.getByRole('button', { name: new RegExp(`^${LIFECYCLE_UI.moveIn.onSite}：`) }).first();
    await onSite.waitFor({ timeout: 20_000 });
    if (broken) return; // broken：停在送出，不記現場確認
    await onSite.click();
    await page.getByRole('alertdialog').getByRole('button', { name: LIFECYCLE_UI.moveIn.onSite, exact: true }).click();
    await page.getByRole('tab', { name: LIFECYCLE_UI.tabs.settlement, exact: true }).waitFor({ timeout: 30_000 });
  }

  await check(CHECKS.holdoverReleased, async () => {
    const page = await pageOf('holdover');
    pair = pair ?? (await holdoverPair(page, true));
    const contractId = await contractOf(page, pair.next);
    must((await sendReasons(page, contractId)).some((r) => r.code === 'term_overlap'), '退租點交前送簽檢查就沒有擋');
    await moveOut(page, pair.old);
    const { text, sendable } = await blockersOnPage(page, contractId);
    must(sendable && !text, `退租點交後下一份租約仍不能送簽（${text.slice(0, 80)}）`);
    await page.getByRole('button', { name: UI.contract.send, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: UI.contract.confirmSend, exact: true }).click();
    await page.waitForURL(/notice=sent_paper/, { timeout: 60_000 });
    const task = ok(await get(page, `/api/contracts/${contractId}/paper-signing`), '紙本簽署狀態');
    must(task?.stage === 'awaiting_scan', `送簽後紙本簽署階段是 ${task?.stage}`);
    return { detail: '現場確認後案件進結算中，下一份租約以紙本送出' };
  }, AUTH);

  await check(CHECKS.holdoverMaster, async () => {
    const key = broken ? 'holdover' : 'operatorHost';
    const page = await pageOf(key);
    // broken：改看屋主自己的紙本草稿，不是包租
    const target = broken ? await untouchedPaperDraft(page) : null;
    let contractId = target?.contractId;
    if (!broken) {
      const rows = ok(await get(page, '/api/cases'), '案件列表') ?? [];
      const found = rows.find((c) => c.caseKind === 'master_lease' && c.contractStatus === 'draft' && c.isHost !== false);
      must(found, `包租業者沒有備好的包租草稿：${FIXTURE_HINT}`);
      contractId = await contractOf(page, found.id);
    }
    const { text, sendable } = await blockersOnPage(page, contractId);
    must(text.includes(UI.holdover.master), `包租合約頁沒有寫出「${UI.holdover.master}」（看到：${text.slice(0, 80) || '沒有缺項清單'}）`);
    must(!sendable, '房子還沒點交歸還時包租合約仍出現「送簽」按鈕');
    return { detail: '包租合約頁寫出房子還沒點交歸還、不能包租給業者' };
  }, AUTH);

  // ---- 換屋主 ----

  const buildingNo = saleBuildingNo();
  const saleName = `臺北市大安區和平東路三段 ${buildingNo} 之 1 號`;
  let sale = null;

  /** antd 的下拉選單：打開、打字找、點選。name 是 null 時點第一項。 */
  async function choose(page, label, name) {
    const box = page.getByRole('combobox', { name: label });
    await box.click();
    if (name !== null) await box.fill(name);
    // 只在這個欄位自己的下拉裡找：上一個欄位的下拉收合中仍在畫面上
    const list = await box.getAttribute('aria-controls');
    const options = page.locator('.ant-select-dropdown').filter({ has: page.locator(`[id="${list}"]`) }).locator('.ant-select-item-option');
    await (name === null ? options : options.filter({ hasText: name })).first().click({ timeout: 20_000 });
  }

  /** 屋主登錄物件、上傳謄本。回傳登錄申請的 ID（也是物件 ID）。 */
  async function registerAs(key, ownerName, acquiredOn) {
    const page = await pageOf(key);
    await goto(page, '/properties/new');
    await page.getByLabel(UI.register.name).fill(saleName);
    await page.getByLabel(UI.register.address).fill(saleName);
    await choose(page, UI.register.city, '臺北市');
    await choose(page, UI.register.town, '大安區');
    await choose(page, UI.register.section, null);
    await page.getByLabel(UI.register.buildingNo).fill(buildingNo);
    await page.getByRole('button', { name: UI.register.submit }).click();
    await page.waitForURL(/\/registrations\/[0-9A-HJKMNP-TV-Z]{26}/, { timeout: 30_000 });
    const id = new URL(page.url()).pathname.split('/').pop();
    const agree = page.getByRole('button', { name: UI.register.agree });
    const claimed = page.getByLabel(UI.register.claimedOwner);
    await agree.or(claimed).first().waitFor({ timeout: 30_000 });
    if ((await agree.count()) > 0) await agree.click();
    await page.locator('input[type="file"]').first().setInputFiles(pdfFile('transcript.pdf'));
    await claimed.fill(ownerName);
    const acquired = page.getByLabel(UI.register.acquiredAt);
    await acquired.fill(acquiredOn);
    // 用 Tab 收起日期欄：按 Enter 會連整張表單一起送出，之後就按不到按鈕
    await acquired.press('Tab');
    must((await acquired.inputValue()) === acquiredOn, `「${UI.register.acquiredAt}」沒有留住填的日期`);
    await page.getByRole('button', { name: UI.register.send }).click();
    await page.getByRole('button', { name: UI.register.send }).waitFor({ state: 'detached', timeout: 30_000 });
    return id;
  }

  /** 平台營運者判定通過這家組織送的謄本。 */
  async function verifyAs(orgName, holderMasked, printedOn, expectChange) {
    const page = await pageOf('operator');
    const item = await waitUntil(
      async () => {
        const items = ok(await get(page, '/api/desk/queue?status=open'), '審核台')?.items ?? [];
        return items.find((i) => i.summary?.claimantOrgName === orgName && String(i.summary?.claimedKey?.buildingNo ?? '').replace(/^0+/, '') === buildingNo);
      },
      () => `審核台找不到 ${orgName} 剛送的謄本`,
    );
    await goto(page, `/desk/ownership/${item.id}`);
    await page.getByRole('radio', { name: UI.review.keyMatch, exact: true }).check();
    await page.getByRole('radio', { name: UI.review.holderMatch, exact: true }).check();
    await page.getByLabel(UI.review.printedOn).fill(printedOn);
    await page.getByRole('radio', { name: UI.review.sole }).check();
    await page.getByLabel(UI.review.seq).fill('0001');
    await page.getByLabel(UI.review.holder).fill(holderMasked);
    await page.getByLabel(UI.review.reason).fill('驗收：謄本與主張相符');
    await page.getByRole('button', { name: UI.review.decide }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: UI.review.confirm }).waitFor({ timeout: 30_000 });
    if (expectChange) {
      must((await dialog.innerText()).includes(UI.review.changedTitle), '新屋主核對時沒有出現「所有權部更換」的提示');
      await dialog.getByRole('checkbox', { name: UI.review.changedCheck }).check();
    }
    await dialog.getByRole('button', { name: UI.review.confirm }).click();
    await page.getByText(UI.review.done).first().waitFor({ timeout: 30_000 });
  }

  await check(CHECKS.saleNotice, async () => {
    const today = taipeiToday();
    const sellerId = await registerAs('seller', '石大明', dayBefore(today, 3));
    await verifyAs(ORG_NAMES.seller, '石○明', dayBefore(today, 3), false);
    const seller = await pageOf('seller');
    const before = ok(await get(seller, `/api/properties/${sellerId}`), '舊屋主的物件');
    must(before?.stage === 'property', `舊屋主核對通過後物件階段是 ${before?.stage}`);
    const buyerId = await registerAs('buyer', '姚大生', today);
    // broken：平台不核對新屋主
    if (!broken) await verifyAs(ORG_NAMES.buyer, '姚○生', today, true);
    sale = { sellerId, buyerId, printedOn: today };
    await goto(seller, '/notifications');
    // 舊屋主每次驗收都會多一則通知：只認指到這一次這間房子的那一則
    const link = seller.locator(`a[href="/properties/${sellerId}"]`).filter({ hasText: UI.sale.noticeTitle }).first();
    await link.waitFor({ timeout: 20_000 });
    must((await seller.locator('main').innerText()).includes(UI.sale.noticeBody), '通知沒有寫出物件改為唯讀');
    await link.click();
    await seller.waitForURL(new RegExp(`/properties/${sellerId}`), { timeout: 20_000 });
    const after = ok(await get(seller, `/api/properties/${sellerId}`), '舊屋主的物件');
    must(after?.stage === 'ownership_changed', `舊屋主的物件階段是 ${after?.stage}`);
    const buyer = await pageOf('buyer');
    await goto(buyer, `/properties/${buyerId}`);
    await buyer.getByText(UI.review.sole).first().waitFor({ timeout: 20_000 });
    return { detail: '舊屋主收到通知、物件唯讀；新屋主看到單獨所有' };
  }, AUTH);

  // 下面兩項只要房子登錄好就能跑：換屋主那一項的核對結果失敗時，這兩項照樣各自驗
  await check(CHECKS.saleReadonly, async () => {
    must(sale, '前面沒有登錄好驗收用的房子');
    const page = await pageOf('seller');
    await goto(page, `/properties/${sale.sellerId}`);
    const before = ok(await get(page, '/api/properties?group=object'), '物件列表').find((g) => g.id === sale.sellerId)?.units?.length ?? 1;
    await page.getByRole('button', { name: UI.sale.addUnit }).first().click();
    await page.getByLabel(UI.sale.unitNo).fill('1 號房');
    await page.getByRole('button', { name: UI.sale.add, exact: true }).click();
    await page.getByText(UI.sale.notEstablished).first().waitFor({ timeout: 20_000 });
    const after = ok(await get(page, '/api/properties?group=object'), '物件列表').find((g) => g.id === sale.sellerId)?.units?.length ?? 1;
    must(after === before, '唯讀物件的分租單位數目改變了');
    return { detail: '新增分租單位被擋下' };
  }, AUTH);

  await check(CHECKS.salePrivacy, async () => {
    must(sale, '前面沒有登錄好驗收用的房子');
    // broken：改用新屋主自己的登入去找，應該找得到自己的資料而判失敗
    const page = await pageOf(broken ? 'buyer' : 'seller');
    const secrets = [ORG_NAMES.buyer, '姚大生', '姚○生', sale.buyerId];
    const seen = [];
    for (const path of ['/notifications', `/properties/${broken ? sale.buyerId : sale.sellerId}`]) {
      await goto(page, path);
      seen.push(await page.locator('body').innerText());
    }
    for (const path of ['/api/notifications', `/api/properties/${broken ? sale.buyerId : sale.sellerId}`, '/api/properties?group=object']) {
      seen.push(JSON.stringify((await get(page, path)).body));
    }
    const all = seen.join('\n');
    const leaked = secrets.filter((s) => all.includes(s));
    must(leaked.length === 0, `看得到新屋主的資料（${leaked.length} 項）`);
    // 新屋主的登錄與送件（含送件時間）：舊屋主直接讀也讀不到
    for (const path of [`/api/properties/${sale.buyerId}`, `/api/properties/${sale.buyerId}/ownership`]) {
      const { status } = await get(page, path);
      must(status === 404 || status === 403, `舊屋主讀得到新屋主的資料（${path.split('/').slice(-1)[0] === 'ownership' ? '送件' : '物件'}回應 ${status}）`);
    }
    return { detail: '舊屋主的畫面與回應沒有新屋主的姓名、組織與物件編號，直接讀新屋主的物件與送件也讀不到' };
  }, AUTH);

  // ---- 紙本簽署 ----

  /** 最舊、還沒送出的紙本草稿。 */
  async function untouchedPaperDraft(page, record) {
    const drafts = (await casesOf(page, PROPERTY.paper)).filter((c) => c.contractStatus === 'draft');
    if (record) report('paper', drafts.length);
    must(drafts.length > 0, `沒有還能用的紙本草稿：${FIXTURE_HINT}`);
    return { caseId: drafts[0].id, contractId: await contractOf(page, drafts[0].id) };
  }

  let paper = null;
  await check(CHECKS.paperEarly, async () => {
    const page = await pageOf('holdover');
    const target = await untouchedPaperDraft(page, true);
    await goto(page, `/contracts/${target.contractId}`);
    await page.getByRole('button', { name: UI.contract.send, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: UI.contract.confirmSend, exact: true }).click();
    await page.waitForURL(/notice=sent_paper/, { timeout: 60_000 });
    const contract = ok(await get(page, `/api/contracts/${target.contractId}`), '合約');
    must(contract?.review_delivered_on, '起點合約沒有交付日');
    const form = page.getByRole('form', { name: UI.paper.form, exact: true });
    await form.waitFor({ timeout: 30_000 });
    await form.getByLabel(UI.paper.file).setInputFiles(pdfFile('scan.pdf'));
    // 交付隔天就簽：早於可簽日（交付日加 4 日）。broken 填今天，不該有警示
    await form.getByLabel(UI.paper.signedOn).fill(broken ? taipeiToday() : dayBefore(contract.review_delivered_on, -1));
    for (const box of await form.getByRole('checkbox').all()) await box.check();
    await form.getByRole('button', { name: UI.paper.submit, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: UI.paper.confirmUpload, exact: true }).click();
    await page.getByText(UI.paper.linksTitle, { exact: true }).first().waitFor({ timeout: 30_000 });
    paper = { contractId: target.contractId };
    const warning = page.getByText(UI.paper.warning).first();
    must((await warning.count()) > 0, '上傳後沒有「簽署日早於可簽日」的警示');
    const signableOn = dayBefore(contract.review_delivered_on, -4);
    must((await warning.innerText()).includes(`${UI.paper.signableOn} ${signableOn}`), `警示沒有寫出最早可簽日 ${signableOn}`);
    return { detail: `上傳成功，警示最早可簽日是 ${signableOn}` };
  }, AUTH);

  await check(CHECKS.paperConfirm, async () => {
    must(paper, '上一項沒有上傳成功，沒有確認連結');
    const page = await pageOf('holdover');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const button = page.getByRole('button', { name: new RegExp(UI.paper.getLink) }).first();
    await button.click();
    const url = await page.evaluate(() => navigator.clipboard.readText());
    const path = new URL(url).pathname;
    must(path.startsWith('/confirm/'), '複製到的不是確認連結');
    const issued = ok(await get(page, `/api/contracts/${paper.contractId}/paper-signing`), '紙本簽署狀態');
    const expires = Date.parse(issued?.seats?.[0]?.expires_at ?? '');
    const days = (expires - Date.now()) / DAY;
    must(days > 6.9 && days <= 7.01, `確認連結的期限不是 7 天（剩 ${Number.isFinite(days) ? days.toFixed(2) : '未知'} 天）`);
    const context = await newContext();
    try {
      const tenant = await context.newPage();
      tenant.setDefaultTimeout(15_000);
      await tenant.goto(path);
      await tenant.getByRole('checkbox', { name: UI.paper.ack }).check();
      await tenant.getByRole('button', { name: UI.paper.confirmButton, exact: true }).click();
      await tenant.getByText(UI.paper.reviewTitle).first().waitFor({ timeout: 20_000 });
      // broken：停在「再確認一次」，不送出
      if (!broken) {
        await tenant.getByRole('button', { name: UI.paper.submitConfirm, exact: true }).click();
        await tenant.getByText(UI.paper.done).first().waitFor({ timeout: 30_000 });
      }
    } finally {
      await context.close();
    }
    const after = ok(await get(page, `/api/contracts/${paper.contractId}/paper-signing`), '紙本簽署狀態');
    must(after?.stage === 'completed', `紙本簽署階段是 ${after?.stage}`);
    const contract = ok(await get(page, `/api/contracts/${paper.contractId}`), '合約');
    must(contract?.status === 'completed', `合約狀態是 ${contract?.status}`);
    return { detail: '承租人確認後合約完成，連結期限 7 天' };
  }, AUTH);
}

import { expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { ACKNOWLEDGE_LABEL, CONFIRM_BUTTON_LABEL, CONFIRM_TEXT, DONE_TITLES } from '../../src/lib/paper-signing/screen-texts';
import { must, taipeiDate, type Actor } from '../helpers/business';
import { clickUntil } from '../helpers/ui';
import { chooseOnline, expectOldReviewDateBlocked, expectReviewCleared, fillFields, finishDraft, missingList, openEditor, openLink, recordReviewDate, visit, waitSaved } from './draft-ui';
import {
  decideOnDesk,
  expectInAssets,
  expectInRegistrations,
  failFirst,
  fillRegistration,
  fillTranscript,
  fillViewing,
  inquiryRow,
  openDeskItem,
  sendInquiry,
  submitRegistration,
  verify,
  type Example,
  type Walk,
} from './self-rental-ui';

// 屋主自租走查的第二條（#1767）：擋得住的規則、加單位、紙本簽。九步主線（self-rental.walk.ts）走得通的路不在這裡重複。
// 規則：
// - 被驗的動作都在畫面上做，不用 API 代送。只有一處備資料用 API：登記動產沒有畫面入口（步驟標明「用 API 代替」）。
// - 每個檢查寫成 Example：改壞模式（WALK_BREAK=1）先在條件還沒具備時跑一次，必須因為指定的原因失敗，再照正常條件跑。
// - 畫面還做不到的例子照原本的說法檢查，標成 knownGap 並附票號，不改寫例子。
// - 不送線上簽署，所以對示範站執行時不用點點簽沙盒的額度。資料都是這次新建的假資料。

export interface RulesContext {
  b: Walk;
  /** 改壞模式。 */
  broken: boolean;
  /** 屋主。 */
  owner: Actor;
  /** 只填同一個建號、不交謄本的另一位屋主。 */
  other: Actor;
  desk: () => Page;
  tenant: () => Page;
  ownerPage: () => Page;
  otherPage: () => Page;
  /** 指定接下來截圖的頁面。 */
  on: (page: Page) => Page;
  observe: (step: string, text: string) => void;
  sfx: string;
  listingTitle: string;
  /** 示範站用真的地圖。 */
  realMap: boolean;
  buildingNos: { wrong: string; shared: string; second: string; broken: string };
  /** 登錄的物件：結束前收拾刊登用。 */
  onProperty: (id: string) => void;
}

const DESCRIPTION_BANNED = '廣告僅供參考';
/** 照片檔裡的裝置與拍攝地點。前台拿到的檔案不得留下它們。 */
const CAMERA = 'WalkPhoneMaker';
const PHOTO_NAME = '屋主手機原檔名';
const GPS = { GPSLatitudeRef: 'N', GPSLatitude: '25/1 2/1 1/1', GPSLongitudeRef: 'E', GPSLongitude: '121/1 32/1 36/1' };

async function photo(index: number): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const image = sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 40 + index * 15, g: 120, b: 200 - index * 12 } } });
  const buffer = await image.withExif({ IFD0: { Make: CAMERA, Model: 'X1' }, IFD3: GPS }).jpeg().toBuffer();
  return { name: `${PHOTO_NAME}-${index}.jpg`, mimeType: 'image/jpeg', buffer };
}

/** 照片檔裡還留著哪些不該公開的資料。沒有就是空陣列。 */
async function privateDataIn(bytes: Buffer): Promise<string[]> {
  const found: string[] = [];
  const meta = await sharp(bytes).metadata();
  if (meta.exif) found.push('EXIF（拍攝地點與裝置）');
  if (bytes.includes(Buffer.from(CAMERA))) found.push('手機廠牌');
  if (bytes.includes(Buffer.from(PHOTO_NAME))) found.push('原檔名');
  return found;
}

export async function walkRules(ctx: RulesContext): Promise<void> {
  const { b, broken, owner, on, sfx, buildingNos } = ctx;
  const A = ctx.ownerPage;
  const NAME = { first: `測試 分租甲屋 ${sfx}`, second: `測試 紙本乙屋 ${sfx}`, other: `測試 只填建號 ${sfx}`, broken: `測試 改壞丙屋 ${sfx}` };
  const addressOf = (no: number, floor: number) => `台北市大安區和平東路二段 ${no} 號 ${floor} 樓（測試 ${sfx}）`;
  const ADDRESS = { first: addressOf(153, 2), second: addressOf(155, 4), other: addressOf(157, 6), broken: addressOf(159, 8) };
  const TENANT = { name: `測試紙本承租人${sfx}`, phone: '0912-345-678', email: `walk-rules-tenant-${sfx}@example.com` };
  const form = {
    first: { name: NAME.first, address: ADDRESS.first, rent: 18000, buildingNo: buildingNos.wrong },
    second: { name: NAME.second, address: ADDRESS.second, rent: 20000, area: '12.5', buildingNo: buildingNos.second },
    other: { name: NAME.other, address: ADDRESS.other, rent: 18000, buildingNo: buildingNos.shared },
    broken: { name: NAME.broken, address: ADDRESS.broken, rent: 18000, buildingNo: buildingNos.broken },
  };
  /** 改壞模式才有的第三間：讓「改壞的條件」真的發生，不動到要驗的那兩間。 */
  let brokenId = '';

  // ---- 登錄申請（F01-C01） ----
  const openNew = async () => {
    await visit(on(A()), '/properties/new');
    await expect(A().getByRole('heading', { name: '登錄物件' })).toBeVisible({ timeout: 60_000 });
  };
  const noBuildingNo = (target: typeof form.first) => async () => {
    await openNew();
    await fillRegistration(A(), target);
    await A().getByRole('button', { name: '送出登錄申請' }).click();
    await expect(A().getByText('請填建號').first(), '沒填建號按送出，畫面寫明「請填建號」').toBeVisible({ timeout: 10_000 });
    expect(new URL(A().url()).pathname, '沒填建號按送出，停在登錄頁').toBe('/properties/new');
    await expectInRegistrations(A(), target.name, null);
  };
  const missingNo: Example = {
    checks: ['rules-reg-missing-bno'],
    label: '登錄：沒填建號送不出去，寫明建號必填，不會多一筆申請',
    broken: '把建號填上再送出',
    because: /請填建號/,
    check: noBuildingNo({ ...form.first, buildingNo: '' }),
  };
  await failFirst(b, broken, missingNo, noBuildingNo(form.broken));
  if (broken) {
    await A().waitForURL(/\/registrations\/[^/?#]+/, { timeout: 60_000 });
    brokenId = new URL(A().url()).pathname.split('/')[2];
  }
  await verify(b, missingNo);

  await b.step('登錄頁不問型態與預設租金', 'screen', async () => {
    await openNew();
    await expect(A().getByLabel('物件名稱')).toBeVisible();
    const asked = [];
    for (const label of ['型態', '預設租金（元/月）']) if (await A().getByLabel(label).isVisible()) asked.push(label);
    expect(asked, `登錄頁還在問：${asked.join('、')}`).toEqual([]);
  }, {
    keepGoing: true,
    checks: ['rules-reg-no-type-rent'],
    knownGap: { issue: '#1618、#1614', what: '登錄頁還在問型態與預設租金，登錄完也沒有問「現在誰在用」', because: /^登錄頁還在問：型態、預設租金（元\/月）$/ },
  });

  let otherId = '';
  await b.step('另一位屋主只填同一個建號，沒有交謄本', 'screen', async () => {
    await visit(on(ctx.otherPage()), '/properties/new');
    await fillRegistration(ctx.otherPage(), form.other);
    otherId = await submitRegistration(ctx.otherPage());
  }, { shot: true, keepGoing: true, checks: ['rules-other-reg-shared-bno'] });

  let firstId = '';
  const registered: Example = {
    checks: ['rules-reg-pending'],
    label: '登錄申請清單有這間，狀態是「待交謄本」',
    broken: '還沒送出就檢查',
    because: /登錄申請清單有/,
    check: () => expectInRegistrations(on(A()), NAME.first, '待交謄本'),
  };
  await failFirst(b, broken, registered);
  await b.step('登錄甲屋（建號先填錯一碼），按「送出登錄申請」', 'screen', async () => {
    await openNew();
    await fillRegistration(A(), form.first);
    firstId = await submitRegistration(A());
    ctx.onProperty(firstId);
  }, { shot: true });
  await verify(b, registered);
  await b.step('還沒成立時，不動產清單沒有這間', 'screen', () => expectInAssets(on(A()), ADDRESS.first, false), {
    keepGoing: true,
    checks: ['rules-reg-not-in-assets'],
    knownGap: { issue: '#1776', what: '不動產清單把還沒成立的申請列在「尚未成立」一組', because: /不動產清單沒有/ },
  });

  // ---- 上傳謄本（F01-C02） ----
  const openRegistration = async (id: string, page = A()) => {
    await visit(on(page), `/registrations/${id}`);
    await expect(page.getByText('這是一份登錄申請')).toBeVisible({ timeout: 60_000 });
  };
  const agree = (page = A()) => clickUntil(page.getByRole('button', { name: '同意並繼續' }), page.getByText(/你已同意「/));
  const noConsent = (page: () => Page, id: () => string) => async () => {
    await openRegistration(id(), page());
    await expect(page().getByText('同意個資告知後，才能上傳謄本。'), '沒同意個資告知時，畫面寫明同意後才能上傳').toBeVisible({ timeout: 10_000 });
    await expect(page().getByRole('button', { name: '選擇檔案' }), '沒同意個資告知時，不能選檔').toBeDisabled();
    await expect(page().getByRole('button', { name: '送出謄本' }), '沒同意個資告知時，不能送出').toBeDisabled();
  };
  const consentFirst: Example = {
    checks: ['rules-consent-required'],
    label: '謄本：沒同意個資告知，不能選檔也不能送出',
    broken: '另一位屋主先按「同意並繼續」再檢查',
    because: /沒同意個資告知時/,
    check: noConsent(A, () => firstId),
  };
  await failFirst(b, broken, consentFirst, async () => {
    // 同意是整個帳號一次，不是每間各一次：用另一位屋主做，甲屋的屋主才仍是「沒同意過」
    await openRegistration(otherId, ctx.otherPage());
    await agree(ctx.otherPage());
    await noConsent(ctx.otherPage, () => otherId)();
  });
  await verify(b, consentFirst);
  await b.step('甲屋的個資告知按「同意並繼續」', 'screen', () => agree());

  const TRUST = ['登記所有權人', '信託關係人', '信託登記狀態', '出租權限條款'];
  const trustMissing = (id: () => string, fill: number) => async () => {
    await openRegistration(id());
    await fillTranscript(A());
    await A().getByRole('checkbox', { name: '謄本顯示信託登記' }).check();
    for (const label of TRUST.slice(0, fill)) await A().getByLabel(label).fill('測試資料');
    await A().getByRole('button', { name: '送出謄本' }).click();
    await expect(A().getByText('請填出租權限條款').first(), '信託登記四項少填一項，畫面指出缺「出租權限條款」').toBeVisible({ timeout: 10_000 });
    await openRegistration(id());
    await expect(A().getByRole('button', { name: '送出謄本' }), '少填一項沒有送出去，重新整理後仍可送').toBeVisible();
  };
  const trust: Example = {
    checks: ['rules-trust-missing-field'],
    label: '謄本：勾信託登記，四項少填一項送不出去，指出缺哪一項',
    broken: '四項都填',
    because: /信託登記四項少填一項/,
    check: trustMissing(() => firstId, 3),
  };
  await failFirst(b, broken, trust, trustMissing(() => brokenId, 4));
  if (broken) {
    // 改壞的那間送出了謄本：先讓營運者判定完，審核台上這位屋主才只剩要驗的那一筆
    await b.step('改壞模式：營運者判定丙屋相符', 'screen', async () => {
      await openDeskItem(on(ctx.desk()), owner.orgName);
      await decideOnDesk(ctx.desk(), true);
    });
  }
  await verify(b, trust);

  const inReview: Example = {
    checks: ['rules-transcript-in-review'],
    label: '送出後是「平台核對中」，核對期間不能再送第二份，也不能改建號',
    broken: '還沒送出謄本就檢查',
    because: /送出後寫明等待平台核對/,
    check: async () => {
      await openRegistration(firstId);
      await expect(A().getByText('文件已送出，等待平台核對').first(), '送出後寫明等待平台核對').toBeVisible({ timeout: 10_000 });
      await expect(A().getByText('平台核對中', { exact: true }).first(), '狀態是「平台核對中」').toBeVisible();
      await expect(A().getByRole('button', { name: /送出謄本/ }), '核對期間沒有送出第二份的按鈕').toHaveCount(0);
      await expect(A().getByText('平台正在核對文件，核對完成後才能修正建號。'), '核對期間不能改建號').toBeVisible();
      await expect(A().getByRole('button', { name: '修正建號' }), '核對期間沒有「修正建號」按鈕').toHaveCount(0);
    },
  };
  await failFirst(b, broken, inReview);
  await b.step('甲屋選謄本檔，填所有權人與取得時間，按「送出謄本」', 'screen', async () => {
    await openRegistration(firstId);
    await fillTranscript(A());
    await A().getByRole('button', { name: '送出謄本' }).click();
    await expect(A().getByText('文件已送出，等待平台核對').first()).toBeVisible({ timeout: 60_000 });
  }, { shot: true, checks: ['rules-transcript-submit'] });
  await verify(b, inReview);

  // ---- 核對結果（F01-C03）與同一個建號（F01-C01-E03） ----
  const mismatch: Example = {
    checks: ['rules-mismatch-message'],
    label: '建號不符：屋主看到「建號與你的謄本不符，請修正」',
    broken: '營運者還沒判定就檢查',
    because: /屋主看到建號不符的固定訊息/,
    check: async () => {
      await openRegistration(firstId);
      await expect(A().getByText('建號與你的謄本不符，請修正').first(), '屋主看到建號不符的固定訊息').toBeVisible({ timeout: 10_000 });
    },
  };
  await failFirst(b, broken, mismatch);
  await b.step('營運者在審核台判定甲屋建號不符', 'screen', async () => {
    await openDeskItem(on(ctx.desk()), owner.orgName);
    await decideOnDesk(ctx.desk(), false);
  }, { shot: true });
  await verify(b, mismatch);
  await b.step('屋主修正建號並重新送出謄本：回到「平台核對中」', 'screen', async () => {
    await openRegistration(firstId);
    await A().getByRole('button', { name: '修正建號' }).click();
    const dialog = A().getByRole('dialog');
    await dialog.getByLabel('建號').fill(buildingNos.shared);
    await dialog.getByRole('button', { name: /儲\s*存|確\s*定|送\s*出/ }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await openRegistration(firstId);
    await fillTranscript(A());
    await A().getByRole('button', { name: '重新送出謄本' }).click();
    await expect(A().getByText('文件已送出，等待平台核對').first(), '重新送出後回到等待平台核對').toBeVisible({ timeout: 60_000 });
  }, { shot: true, keepGoing: true, checks: ['rules-resubmit-building-no'] });

  const established: Example = {
    checks: ['rules-established-shared-bno'],
    label: '別人先填同一個建號擋不住：核對通過後，物件成立在交謄本的屋主名下，另一位仍是待交謄本',
    broken: '營運者還沒判定通過就檢查',
    because: /登錄申請清單沒有/,
    check: async () => {
      await expectInRegistrations(on(A()), NAME.first, null);
      await visit(A(), `/properties/${firstId}`);
      await expect(A().getByRole('heading', { level: 1, name: ADDRESS.first }), '甲屋成立在交謄本的屋主名下').toBeVisible({ timeout: 30_000 });
      await expect(A().getByRole('button', { name: '新增分租單位' })).toBeVisible();
      await expectInRegistrations(ctx.otherPage(), NAME.other, '待交謄本');
    },
  };
  await failFirst(b, broken, established);
  await b.step('營運者判定甲屋相符', 'screen', async () => {
    await openDeskItem(on(ctx.desk()), owner.orgName);
    await decideOnDesk(ctx.desk(), true);
  }, { shot: true });
  await verify(b, established);
  b.skip('核對逾時（收件 1 個工作日沒有結論）', '示範站與本機都不能等 1 個工作日，也不能改時間。現有證據只有單元測試 src/lib/ownership/business-days.test.ts', { checks: ['rules-review-timeout'] });

  // ---- 分租單位（F01-C04） ----
  const openAsset = async (id: string) => {
    await visit(on(A()), `/properties/${id}`);
    await expect(A().getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  };
  const addUnit = async (id: string, room: string) => {
    await openAsset(id);
    const dialog = A().getByRole('dialog', { name: '新增分租單位' });
    await clickUntil(A().getByRole('button', { name: '新增分租單位' }), dialog);
    await dialog.getByLabel('房號').fill(room);
    await dialog.getByRole('button', { name: '新增', exact: true }).click();
  };
  const expectUnit = async (suffix: string) => {
    try {
      await expect(A().getByRole('status').filter({ hasText: `已新增分租單位，後綴 ${suffix}` })).toBeVisible({ timeout: 10_000 });
    } catch {
      // GitHub Actions 執行 52585101021 在 0002 失敗過一次，本機重現不出來。把當下的畫面寫進訊息，不看截圖也查得到原因
      const texts = async (role: 'status' | 'alert') => (await A().getByRole(role).allInnerTexts()).filter((t) => t.trim()).join('、') || '沒有';
      const open = await A().getByRole('dialog', { name: '新增分租單位' }).isVisible();
      throw new Error(`新增後單位編號是 ${suffix}：10 秒內沒有出現。畫面的提示：${await texts('status')}；錯誤：${await texts('alert')}；新增的對話框${open ? '還開著' : '已關閉'}`);
    }
  };
  const units: Example = {
    checks: ['rules-add-units'],
    label: '新增分租單位：填房號 301 得到 0001，再加一間得到 0002',
    broken: '房號留白',
    because: /新增後單位編號是 0001/,
    check: async () => {
      await addUnit(firstId, '301');
      await expectUnit('0001');
      await addUnit(firstId, '302');
      await expectUnit('0002');
      await openAsset(firstId);
      for (const room of ['301', '302']) await expect(A().getByRole('region', { name: '租賃單位' }).getByText(room).first(), `租賃單位清單有 ${room}`).toBeVisible();
    },
  };
  await failFirst(b, broken, units, async () => {
    await addUnit(firstId, '');
    await expectUnit('0001');
  });
  await verify(b, units);

  const lockedBefore = (page: () => Page, url: () => string): Promise<void> => (async () => {
    await visit(on(page()), url());
    await expect(page().getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
    await expect(page().getByRole('button', { name: '新增分租單位' }), '還沒核對通過時，沒有「新增分租單位」').toHaveCount(0);
    await expect(page().getByText('物件成立後才能使用').first(), '寫明物件成立後才能使用').toBeVisible();
  })();
  const notVerified: Example = {
    checks: ['rules-unit-blocked-unverified'],
    label: '還沒核對通過的房子不能新增分租單位，寫明物件成立後才能使用',
    broken: '改看已核對通過的甲屋',
    because: /還沒核對通過時/,
    check: async () => {
      await lockedBefore(ctx.otherPage, () => `/registrations/${otherId}`);
    },
  };
  await failFirst(b, broken, notVerified, () => lockedBefore(A, () => `/properties/${firstId}`));
  await verify(b, notVerified);

  // ---- 乙屋：刊登、詢問、草稿、紙本簽都用這一間 ----
  let secondId = '';
  await b.step('登錄乙屋（預設租金 20000）、交謄本，營運者判定相符', 'screen', async () => {
    await openNew();
    await fillRegistration(A(), form.second);
    secondId = await submitRegistration(A());
    ctx.onProperty(secondId);
    // 個資告知在甲屋已經同意過，同一個帳號不再問
    await fillTranscript(A());
    await A().getByRole('button', { name: '送出謄本' }).click();
    await expect(A().getByText('文件已送出，等待平台核對').first()).toBeVisible({ timeout: 60_000 });
    await openDeskItem(ctx.desk(), owner.orgName);
    await decideOnDesk(ctx.desk(), true);
    await openAsset(secondId);
  }, { shot: true, timeoutMs: 240_000 });

  // ---- 刊登（F17-C01） ----
  const listing = () => A().getByRole('region', { name: '刊登', exact: true });
  const editor = () => A().getByRole('dialog', { name: /^(建立|修改)刊登$/ });
  const openListingForm = async (assetId: string) => {
    await openAsset(assetId);
    await clickUntil(listing().getByRole('button', { name: /^(建立刊登|修改)$/ }), editor());
  };
  const fillListing = async (deposit: string, description: string) => {
    await editor().getByLabel('標題', { exact: true }).fill(ctx.listingTitle);
    await editor().getByLabel('租金', { exact: true }).fill('18000');
    await editor().getByLabel('押金', { exact: true }).fill(deposit);
    await editor().getByLabel('說明', { exact: true }).fill(description);
  };
  const save = () => editor().getByRole('button', { name: '儲存', exact: true }).click();
  const listingRules = (assetId: string, deposit: string, description: string) => async () => {
    await openListingForm(assetId);
    await fillListing(deposit, '測試用刊登');
    await save();
    await expect(editor().getByRole('alert').filter({ hasText: '押金' }), '月租 18000 時押金 36001 存不進去').toBeVisible({ timeout: 10_000 });
    await fillListing('36000', description);
    await save();
    await expect(editor().getByRole('alert').filter({ hasText: DESCRIPTION_BANNED }), `說明寫「${DESCRIPTION_BANNED}」存不進去，並說出是哪一句`).toBeVisible({ timeout: 10_000 });
    await openAsset(assetId);
    await expect(listing().getByRole('button', { name: '建立刊登' }), '不合法的刊登沒有存進去，重整後仍可看到「建立刊登」').toBeVisible({ timeout: 30_000 });
    await expect(listing().getByRole('button', { name: '修改' }), '不合法的刊登沒有存進去，重整後沒有「修改」按鈕').toHaveCount(0);
  };
  const listingGuard: Example = {
    checks: ['rules-listing-guard'],
    label: '刊登：押金 36001（超過兩個月）存不進去；說明寫「廣告僅供參考」存不進去並說出哪一句',
    broken: '押金改成 36000',
    because: /押金 36001 存不進去/,
    check: listingRules(secondId, '36001', DESCRIPTION_BANNED),
  };
  // 改壞那兩次會真的存下合法草稿，改用丙屋（brokenId）執行，避免污染乙屋（secondId）影響正常檢查
  await failFirst(b, broken, listingGuard, listingRules(brokenId, '36000', DESCRIPTION_BANNED));
  await failFirst(b, broken, { ...listingGuard, broken: '說明改成正常的文字', because: /說明寫「廣告僅供參考」存不進去/ }, listingRules(brokenId, '36001', '測試用刊登'));
  await verify(b, listingGuard);

  await b.step('刊登：填正確的租金、押金、屋齡與法定用途，標位置，儲存', 'screen', async () => {
    await openListingForm(secondId);
    await fillListing('36000', '測試用刊登');
    await editor().getByLabel('屋齡（年）').fill('12');
    await editor().getByLabel('法定用途').fill('住家用');
    if (ctx.realMap) {
      await editor().getByRole('button', { name: '標在地圖中心' }).click({ timeout: 60_000 });
    } else {
      const suggestion = editor().getByRole('button', { name: '使用這個位置' });
      if (await suggestion.isVisible().catch(() => false)) await suggestion.click();
      else await editor().getByRole('button', { name: '標在地圖中心' }).click({ timeout: 60_000 });
    }
    await expect(editor().getByText('已標位置。再點一次地圖能改位置。')).toBeVisible({ timeout: 30_000 });
    await save();
    await expect(editor()).toHaveCount(0, { timeout: 30_000 });
  }, { shot: true });

  const photos = () => A().getByRole('region', { name: '照片', exact: true });
  const upload = async (from: number, count: number) => {
    const files = [];
    for (let i = 0; i < count; i += 1) files.push(await photo(from + i));
    await photos().getByLabel('新增照片').setInputFiles(files);
  };
  await b.step('刊登：上傳第 1 張照片（檔案帶拍攝地點、手機型號與原檔名）', 'screen', async () => {
    await openAsset(secondId);
    // 沒接手前選檔不會有反應：等按鈕可用、頁面閒下來
    await A().waitForLoadState('networkidle');
    await upload(1, 1);
    await expect(photos().getByRole('heading', { name: '照片（1 / 10）' })).toBeVisible({ timeout: 60_000 });
  }, { shot: true });
  let uploaded = 1;
  const tenPhotos = (extra: number) => async () => {
    await openAsset(secondId);
    await A().waitForLoadState('networkidle');
    const adding = 10 - uploaded + extra;
    await upload(uploaded + 1, adding);
    const expected = Math.min(10, uploaded + adding);
    await expect(photos().getByRole('heading', { name: `照片（${expected} / 10）` }), `照片存了 ${expected} 張`).toBeVisible({ timeout: 90_000 });
    uploaded = expected;
    await expect(photos().getByText('超過 10 張，沒有上傳'), '第 11 張傳不上去，畫面寫明超過 10 張').toBeVisible({ timeout: 10_000 });
    await expect(photos().getByText('已有 10 張，移除後才能再新增'), '滿 10 張後寫明要先移除').toBeVisible();
  };
  const eleventh: Example = {
    checks: ['rules-photo-limit-10'],
    label: '刊登照片：第 11 張傳不上去',
    broken: '只傳到第 9 張',
    because: /第 11 張傳不上去/,
    check: tenPhotos(1),
    timeoutMs: 180_000,
  };
  await failFirst(b, broken, eleventh, tenPhotos(-1));
  await verify(b, eleventh);

  let listingId = '';
  await b.step('刊登：按「發布」並確認', 'screen', async () => {
    await openAsset(secondId);
    await clickUntil(listing().getByRole('button', { name: '發布', exact: true }), A().getByRole('alertdialog', { name: '確定發布這筆刊登？' }));
    await A().getByRole('alertdialog').getByRole('button', { name: '發布', exact: true }).click();
    await expect(listing().getByRole('status').filter({ hasText: '已發布' })).toBeVisible({ timeout: 60_000 });
    listingId = (await must<{ data: { id: string } }>(A(), '讀刊登編號', 'GET', `/api/properties/${secondId}/listing`)).data.id;
  }, { shot: true });

  const T = ctx.tenant;
  const publicPhoto = async (): Promise<Buffer> => {
    await visit(on(T()), `/rent/listings/${listingId}`);
    const img = T().getByRole('region', { name: '租屋照片', exact: true }).locator('img').first();
    await expect(img).toBeVisible({ timeout: 60_000 });
    const src = (await img.getAttribute('src')) ?? '';
    expect(src, '前台照片的網址沒有原檔名').not.toContain(PHOTO_NAME);
    const res = await T().request.get(src);
    expect(res.ok(), '讀得到前台照片').toBe(true);
    expect(decodeURIComponent(JSON.stringify(res.headers())), '前台照片的標頭沒有原檔名').not.toContain(PHOTO_NAME);
    return res.body();
  };
  const cleanPhoto = (read: () => Promise<Buffer>) => async () => {
    const found = await privateDataIn(await read());
    expect(found, `前台照片還留著：${found.join('、')}`).toEqual([]);
  };
  const photoPrivacy: Example = {
    checks: ['rules-photo-privacy'],
    label: '刊登照片：前台拿到的檔案沒有拍攝地點、手機型號與原檔名',
    broken: '改檢查屋主手機的原檔',
    because: /前台照片還留著：EXIF/,
    check: cleanPhoto(publicPhoto),
  };
  await failFirst(b, broken, photoPrivacy, cleanPhoto(async () => (await photo(1)).buffer));
  await verify(b, photoPrivacy);

  await b.step('租屋頁寫出面積、屋齡、樓層別、法定用途四項', 'screen', async () => {
    await visit(on(T()), `/rent/listings/${listingId}`);
    const main = T().getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
    const text = await main.innerText();
    const items: Array<[string, RegExp]> = [
      ['面積', /12\.5\s*坪/],
      ['屋齡', /屋齡\s*12\s*年/],
      ['樓層別', /樓層/],
      ['法定用途', /法定用途[：:]\s*住家用/],
    ];
    const missing = items.filter(([, pattern]) => !pattern.test(text)).map(([label]) => label);
    expect(missing, `租屋頁沒有寫：${missing.join('、')}`).toEqual([]);
  }, {
    keepGoing: true,
    checks: ['rules-listing-four-specs'],
    knownGap: { issue: '#1771', what: '租屋頁沒有樓層別', because: /^租屋頁沒有寫：樓層別$/ },
  });

  // ---- 看屋時間擋得住的輸入（F17-C02-E03） ----
  await b.step('承租人在租屋頁送出詢問', 'screen', () => sendInquiry(on(T()), listingId, TENANT), { shot: true });
  const openInquiry = async (name: string) => {
    await visit(on(A()), '/inquiries');
    await openLink(inquiryRow(A(), name).getByRole('link', { name: '查看' }));
    await A().waitForURL(/\/inquiries\/[^/?#]+/, { timeout: 60_000 });
    await expect(A().getByRole('button', { name: '記下並寄信給承租人' })).toBeVisible({ timeout: 60_000 });
  };
  const badViewing = (name: string, at: string, place = '') => async () => {
    await openInquiry(name);
    await fillViewing(A(), at, '捷運大安站 2 號出口');
    await expect(A().getByText('看屋時間必須晚於現在').first(), '過去的看屋時間存不進去').toBeVisible({ timeout: 10_000 });
    await fillViewing(A(), '2030-12-20T14:00', place);
    await expect(A().getByText('請填會合地點').first(), '會合地點空白存不進去').toBeVisible({ timeout: 10_000 });
    // 欄位本身只收 200 字：第 201 個字打不進去
    const placeField = A().getByLabel(/會合地點/);
    await placeField.fill('');
    await placeField.pressSequentially('站'.repeat(201), { delay: 0 });
    expect((await placeField.inputValue()).length, '會合地點超過 200 字打不進去').toBe(200);
    await visit(A(), '/inquiries');
    await expect(inquiryRow(A(), name).getByText('待聯絡', { exact: true }), '都沒有存進去，詢問仍是「待聯絡」').toBeVisible({ timeout: 30_000 });
  };
  const viewingGuard: Example = {
    checks: ['rules-viewing-guard'],
    label: '看屋：過去的時間、空白地點、超過 200 字都存不進去，詢問狀態不變',
    broken: '時間改填未來的時間',
    because: /過去的看屋時間存不進去/,
    check: badViewing(TENANT.name, '2020-01-01T10:00'),
  };
  if (broken) {
    const others = ['甲', '乙'].map((no, i) => ({ ...TENANT, name: `改壞詢問人${no}${sfx}`, email: `walk-rules-broken-${i}-${sfx}@example.com` }));
    await b.step('改壞模式：另外兩位承租人送出詢問', 'screen', async () => {
      for (const person of others) await sendInquiry(on(T()), listingId, person);
    });
    await failFirst(b, broken, viewingGuard, badViewing(others[0].name, '2030-12-20T14:00'));
    await failFirst(b, broken, { ...viewingGuard, broken: '會合地點改填正確的地點', because: /會合地點空白存不進去/ }, badViewing(others[1].name, '2020-01-01T10:00', '捷運大安站'));
  }
  await verify(b, viewingGuard);
  b.skip('刊登下架 90 天後刪除詢問人的聯絡資料', '示範站與本機都不能等 90 天，也不能改時間。現有證據只有自動測試 src/app/api/inquiries/inquiries.route.test.ts（下架第 89 天還在、第 91 天已刪）', { checks: ['rules-inquiry-90days-delete'] });

  // ---- 從核對過的房子建立租賃案件（F05-C01） ----
  await b.step('備資料：乙屋登記一台冷氣', 'api', async () => {
    const asset = await must<{ data: { rental_unit_id: string } }>(A(), '讀物件', 'GET', `/api/properties/${secondId}`);
    const kinds = await must<{ data: Array<{ id: string; name: string }> }>(A(), '讀設備種類', 'GET', '/api/equipment-vocabulary');
    const kind = kinds.data.find((k) => k.name.includes('冷氣')) ?? kinds.data[0];
    await must(A(), '登記動產', 'POST', '/api/movables', { data: { kind_id: kind.id, name: '測試冷氣', quantity: 1, rental_unit_id: asset.data.rental_unit_id } });
  }, { gap: '登記動產還沒有畫面入口（規格 #461）', checks: ['rules-movable-register'] });
  let contractId = '';
  let brokenContractId = '';
  const createDraft = async (assetId: string): Promise<string> => {
    await openAsset(assetId);
    await clickUntil(A().getByRole('button', { name: '發起流動', exact: true }), A().getByRole('menuitem', { name: '新增租賃案件' }));
    await A().getByRole('menuitem', { name: '新增租賃案件' }).click();
    const dialog = A().getByRole('dialog', { name: '新增案件' });
    await expect(dialog.getByRole('button', { name: '新增租賃案件', exact: true })).toBeEnabled({ timeout: 60_000 });
    await dialog.getByRole('button', { name: '新增租賃案件', exact: true }).click();
    await A().waitForURL(/\/contracts\/[^/?#]+$/, { timeout: 60_000 });
    const id = new URL(A().url()).pathname.split('/')[2];
    await openEditor(A(), id);
    return id;
  };
  const expectPrefilled = async () => {
    await expect(A().getByLabel('月租金'), '草稿帶入預設租金 20000').toHaveValue('20000', { timeout: 10_000 });
    await expect(A().getByLabel(/^押金/), '草稿帶入押金 40000').toHaveValue('40000');
    await expect(A().getByRole('main').getByText(ADDRESS.second).first(), '草稿帶入乙屋的地址').toBeVisible();
    await expect(A().getByRole('region', { name: '設備附件' }).getByRole('row').filter({ hasText: '冷氣' }), '草稿帶入房子裡的設備').toHaveCount(1);
  };
  const prefilled: Example = {
    checks: ['rules-draft-prefilled'],
    label: '草稿帶入乙屋的地址、預設租金 20000、押金 40000 與設備',
    broken: '改從預設租金 18000 的丙屋建立',
    because: /草稿帶入預設租金 20000/,
    check: expectPrefilled,
  };
  await failFirst(b, broken, prefilled, async () => {
    brokenContractId = await createDraft(brokenId);
    await expectPrefilled();
  });
  await b.step('從核對過的乙屋按「發起流動」建立租賃案件，進入草稿', 'screen', async () => {
    contractId = await createDraft(secondId);
  }, { shot: true, checks: ['rules-create-draft-from-asset'] });
  await verify(b, prefilled);

  // ---- 送簽前列出的缺項（F05-C03-E03、F05-C01-E03） ----
  await b.step('草稿：選線上簽署', 'screen', () => chooseOnline(A(), { reviewRequired: true }));
  const missing = () => A().getByRole('region', { name: '送簽前還差' }).getByRole('listitem');
  const expectNoSend = async () => {
    await finishDraft(A(), contractId);
    await expect(A().getByRole('button', { name: '送簽', exact: true }), '還有缺項時沒有「送簽」按鈕').toHaveCount(0);
  };
  const dates = (days: number) => [
    { path: ['startDate'], value: taipeiDate(0) },
    { path: ['endDate'], value: taipeiDate(days - 1) },
  ];
  const listsAll = (tenantName: string, rent: string | number = '') => async () => {
    await fillFields(on(A()), [{ path: ['rent'], value: rent }, { path: ['tenantName'], value: tenantName }]);
    const blockers = async () => (await missing().allInnerTexts()).join('；');
    await expect.poll(blockers, { message: '缺承租人姓名時列出承租人姓名', timeout: 10_000 }).toMatch(/承租人姓名/);
    await expect.poll(blockers, { message: '缺租金時同時列出租金', timeout: 10_000 }).toMatch(/租金/);
    ctx.observe('缺租金與承租人姓名時，一次列出的缺項', await missingList(A()));
    await expectNoSend();
    await openEditor(A(), contractId);
  };
  const allBlockers: Example = {
    checks: ['rules-all-blockers-listed'],
    label: '缺租金與承租人姓名時，一次列出全部缺項，也沒有送簽按鈕',
    broken: '把承租人姓名填上',
    because: /缺承租人姓名時列出承租人姓名/,
    check: listsAll('', ''),
  };
  await failFirst(b, broken, allBlockers, listsAll(TENANT.name, ''));
  await failFirst(b, broken, { ...allBlockers, broken: '把租金填上', because: /缺租金時同時列出租金/ }, listsAll('', 20000));
  await verify(b, allBlockers);
  b.skip('缺項同時列出「房子沒核對」', '沒核對的房子在畫面上不能建立案件，所以走不到這一項（見「還沒核對通過的房子」那一步）', { checks: ['rules-unverified-blocker'] });

  const legal = (deposit: number, days: number) => async () => {
    await fillFields(on(A()), [{ path: ['rent'], value: 30000 }, { path: ['deposit'], value: deposit }, ...dates(days)]);
    const blockers = async () => (await missing().allInnerTexts()).join('；');
    await expect.poll(blockers, { message: '押金超過兩個月租金時列出押金', timeout: 10_000 }).toMatch(/押金（最高不得超過二個月租金）/);
    await expect.poll(blockers, { message: '租期少於 30 天時列出租期', timeout: 10_000 }).toMatch(/租期（不得少於三十日）/);
    ctx.observe('月租 30000、押金 63000、租期 29 天時的缺項', await missingList(A()));
    await expectNoSend();
    await openEditor(A(), contractId);
  };
  const legalLimits: Example = {
    checks: ['rules-legal-limits'],
    label: '月租 30000、押金 63000、租期 29 天：兩項都列出，不能送簽',
    broken: '押金改成 60000、租期改成一年',
    because: /押金超過兩個月租金時列出押金/,
    check: legal(63000, 29),
  };
  await failFirst(b, broken, legalLimits, legal(60000, 365));
  await failFirst(b, broken, { ...legalLimits, broken: '只把租期改成一年', because: /租期少於 30 天時列出租期/ }, legal(63000, 365));
  await verify(b, legalLimits);

  // ---- 審閱期（F05-C02） ----
  await b.step('草稿：填好承租人、租期、租金與押金', 'screen', async () => {
    await fillFields(on(A()), [{ path: ['tenantName'], value: TENANT.name }, { path: ['tenantEmail'], value: TENANT.email }, { path: ['rent'], value: 20000 }, { path: ['deposit'], value: 40000 }, ...dates(365)]);
  });
  const delivery = () => A().locator('#f-review-delivery');
  const withoutDelivery = (days: number) => async () => {
    await expect(missing().filter({ hasText: '交付契約全文' }), '沒記交付日時列為缺項').toHaveCount(1, { timeout: 10_000 });
    await delivery().fill(taipeiDate(days));
    await delivery().press('Enter');
    await expect(A().getByText('交付日不得晚於今天，請選擇今天或更早的日期。').first(), '交付日填明天存不進去').toBeVisible({ timeout: 10_000 });
    await expect(missing().filter({ hasText: '交付契約全文' }), '填明天沒有記錄，仍是缺項').toHaveCount(1);
    await A().reload();
    await expect(delivery(), '重新整理後交付日仍是空白').toHaveValue('', { timeout: 30_000 });
    await expectNoSend();
    await openEditor(A(), contractId);
  };
  const noDelivery: Example = {
    checks: ['rules-no-delivery-blocked'],
    label: '沒記交付日不能送簽；交付日填明天存不進去',
    broken: '先記好交付日再檢查',
    because: /沒記交付日時列為缺項/,
    check: withoutDelivery(1),
  };
  // 這一項先照正常條件跑：記過交付日就回不到「沒記過」，改壞的那一次放在後面
  await verify(b, noDelivery);
  await failFirst(b, broken, { ...noDelivery, broken: '交付日改填今天', because: /交付日填明天存不進去/ }, withoutDelivery(0));
  await failFirst(b, broken, noDelivery, async () => {
    await recordReviewDate(A(), taipeiDate(-4));
    // 等缺項清單跟著更新，才開始檢查
    await expect(missing().filter({ hasText: '交付契約全文' })).toHaveCount(0, { timeout: 20_000 });
    await noDelivery.check();
  });

  const cleared = (change: boolean) => async () => {
    await recordReviewDate(on(A()), taipeiDate(-4));
    if (change) await fillFields(A(), [{ path: ['endDate'], value: taipeiDate(370) }]);
    await expectReviewCleared(A());
    await expectOldReviewDateBlocked(A(), taipeiDate(-4));
  };
  const changedContent: Example = {
    checks: ['rules-delivery-cleared-on-edit'],
    label: '記過交付日後改租期迄日：交付日清空、要重新交付，不能填改動日以前',
    broken: '記過之後不改內容',
    because: /交付日被清空的提示/,
    check: cleared(true),
  };
  await failFirst(b, broken, changedContent, cleared(false));
  await verify(b, changedContent);
  const deliverySaved: Example = {
    checks: ['rules-redelivery-earliest-date'],
    label: '回到文件頁後，寫明照新的交付日算出的最早可簽日',
    broken: '還沒重新記交付日就檢查',
    because: /文件頁寫明最早可簽日/,
    check: async () => {
      await visit(on(A()), `/contracts/${contractId}`);
      await expect(A().getByText(`最早可簽日是 ${taipeiDate(4)}`).first(), '文件頁寫明最早可簽日是交付日加 4 天').toBeVisible({ timeout: 10_000 });
    },
  };
  await failFirst(b, broken, deliverySaved);
  await b.step('重新交付：交付日記今天，按「儲存並回到文件頁」', 'screen', async () => {
    await visit(on(A()), `/contracts/${contractId}`);
    await openEditor(A(), contractId);
    await recordReviewDate(on(A()), taipeiDate(0));
    await finishDraft(A(), contractId);
  }, { shot: true, checks: ['rules-redelivery-record'] });

  await verify(b, deliverySaved);

  // ---- 紙本簽（F05-C03-E02、E04） ----
  const paper = () => A().getByRole('region', { name: '紙本簽署' });
  const sendAsPaper = async (id: string) => {
    await visit(on(A()), `/contracts/${id}`);
    await openEditor(A(), id);
    await A().getByRole('radio', { name: '紙本簽署' }).click();
    await waitSaved(A());
    await finishDraft(A(), id);
    await A().getByRole('button', { name: '送簽', exact: true }).click();
    await expect(A().getByRole('alertdialog').getByText('紙本簽署').first()).toBeVisible();
    await A().getByRole('alertdialog').getByRole('button', { name: '確認送簽' }).click();
    await expect(A().getByRole('status').filter({ hasText: '已用紙本方式送出' }), '寫明已用紙本方式送出').toBeVisible({ timeout: 60_000 });
  };
  const uploadPaperScan = async (signedOn: string, testDeclarations: boolean) => {
    await paper().getByLabel('掃描檔（PDF）').setInputFiles({ name: '測試用掃描檔.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%E2E 測試用掃描檔\n') });
    await paper().getByLabel('簽署日').fill(signedOn);
    if (testDeclarations) {
      await paper().getByRole('button', { name: '上傳掃描檔', exact: true }).click();
      await expect(paper().getByRole('alert').first(), '沒勾聲明時送不出去').toBeVisible({ timeout: 10_000 });
      await expect(A().getByRole('alertdialog')).toHaveCount(0);
    }
    const boxes = paper().getByRole('checkbox');
    expect(await boxes.count(), '有三項聲明').toBe(3);
    for (let i = 0; i < 3; i += 1) await boxes.nth(i).check();
    await paper().getByRole('button', { name: '上傳掃描檔', exact: true }).click();
    await A().getByRole('alertdialog').getByRole('button', { name: '確認上傳' }).click();
    await expect(paper().getByText('已上傳掃描檔，已產生確認連結。')).toBeVisible({ timeout: 60_000 });
  };
  await b.step('草稿改選紙本簽署，回文件頁按「送簽」並確認：寫明已用紙本方式送出', 'screen', () => sendAsPaper(contractId), { shot: true, checks: ['rules-paper-send'], timeoutMs: 180_000 });
  const signableOn = taipeiDate(4);
  const earlyCheck = (expectedSignableOn: string) => async () => {
    await expect(paper().getByText(new RegExp(`簽署日早於可簽日.*最早可簽日是 ${expectedSignableOn}`)), '畫面警示最早可簽日').toBeVisible({ timeout: 10_000 });
    await expect(paper().getByText('已上傳掃描檔，已產生確認連結。'), '仍然上傳成功').toBeVisible();
  };
  const early: Example = {
    checks: ['rules-paper-early-warning'],
    label: '紙本簽署日早於可簽日：仍能上傳，畫面警示可簽日',
    broken: '還沒上傳就檢查',
    because: /畫面警示最早可簽日/,
    check: earlyCheck(signableOn),
  };
  await failFirst(b, broken, early);
  await failFirst(b, broken, { ...early, broken: '交付日填 4 天前、今天簽署（非提早簽署不應警示）', because: /畫面警示最早可簽日/ }, async () => {
    await visit(on(A()), `/contracts/${brokenContractId}`);
    await openEditor(A(), brokenContractId);
    await fillFields(A(), [{ path: ['tenantName'], value: TENANT.name }, { path: ['tenantEmail'], value: TENANT.email }, { path: ['rent'], value: 18000 }, { path: ['deposit'], value: 36000 }, ...dates(365)]);
    await recordReviewDate(A(), taipeiDate(-4));
    await sendAsPaper(brokenContractId);
    await uploadPaperScan(taipeiDate(0), false);
    await earlyCheck(taipeiDate(0))();
  });
  await b.step('上傳雙方簽好的 PDF：三項聲明沒勾送不出去，勾了才能上傳', 'screen', async () => {
    await visit(on(A()), `/contracts/${contractId}`);
    await uploadPaperScan(taipeiDate(0), true);
  }, { shot: true, checks: ['rules-paper-upload'] });
  await verify(b, early);

  let link = '';
  await b.step('取得給承租人的確認連結，畫面寫期限（7 天）', 'screen', async () => {
    await A().context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await paper().getByRole('button', { name: new RegExp(`^取得${TENANT.name}的`) }).click();
    await expect(paper().getByText(new RegExp(`已複製${TENANT.name}的`))).toBeVisible({ timeout: 10_000 });
    link = await A().evaluate(() => navigator.clipboard.readText());
    expect(new URL(link).pathname, '複製到的是確認頁的連結').toMatch(/^\/confirm\//);
    await expect(paper().getByText(new RegExp(`期限：${taipeiDate(7)}`)).first(), '連結期限是 7 天後').toBeVisible();
  }, { shot: true, checks: ['rules-paper-confirm-link'] });

  const completed: Example = {
    checks: ['rules-paper-completed'],
    label: '承租人按「這是我簽的契約」後，合約完成',
    broken: '承租人還沒確認就檢查',
    because: /寫明對方已全部確認/,
    check: async () => {
      await visit(on(A()), `/contracts/${contractId}`);
      await expect(paper().getByText('對方已全部確認。'), '寫明對方已全部確認').toBeVisible({ timeout: 15_000 });
      await expect(A().getByText('已完成', { exact: true }).first(), '合約狀態是「已完成」').toBeVisible();
    },
  };
  await failFirst(b, broken, completed);
  await b.step('承租人打開確認連結（沒有登入），勾已閱讀，按「這是我簽的契約」並送出', 'screen', async () => {
    await visit(on(T()), new URL(link).pathname);
    await T().getByRole('checkbox', { name: ACKNOWLEDGE_LABEL }).check();
    await T().getByRole('button', { name: CONFIRM_BUTTON_LABEL }).click();
    await T().getByRole('button', { name: CONFIRM_TEXT.submitConfirm }).click();
    await expect(T().getByText(DONE_TITLES.confirmed).first()).toBeVisible({ timeout: 60_000 });
  }, { shot: true, checks: ['rules-paper-tenant-confirm'] });
  await verify(b, completed);

  // ---- 租約中加單位、封存後不能加（F01-C04） ----
  const inTerm = (id: () => string, room: string) => async () => {
    await addUnit(id(), room);
    const dialog = A().getByRole('dialog', { name: '新增分租單位' });
    await expect(dialog.getByText('整戶仍在租期內'), '整戶租約未到期時先提醒').toBeVisible({ timeout: 10_000 });
    await expect(A().getByText(/已新增分租單位/), '確認前沒有建立').toHaveCount(0);
    await dialog.getByRole('button', { name: '仍要新增' }).click();
    await expectUnit('0001');
  };
  const duringLease: Example = {
    checks: ['rules-unit-during-lease'],
    label: '整戶租約未到期時新增分租單位：先提醒，按「仍要新增」才建立',
    broken: '改在沒有租約的甲屋新增',
    because: /整戶租約未到期時先提醒/,
    check: inTerm(() => secondId, '401'),
  };
  await failFirst(b, broken, duringLease, inTerm(() => firstId, '303'));
  await verify(b, duringLease);

  const archived: Example = {
    checks: ['rules-unit-blocked-archived'],
    label: '封存後的房子不能新增分租單位',
    broken: '還沒封存就檢查',
    because: /頁首標示「已封存」/,
    check: async () => {
      await openAsset(firstId);
      await expect(A().getByText('已封存', { exact: true }).first(), '頁首標示「已封存」').toBeVisible({ timeout: 10_000 });
      await expect(A().getByRole('button', { name: '新增分租單位' }), '封存後沒有「新增分租單位」').toHaveCount(0);
    },
  };
  await failFirst(b, broken, archived);
  await b.step('甲屋按「封存」並確認', 'screen', async () => {
    await openAsset(firstId);
    await clickUntil(A().getByRole('button', { name: '封存', exact: true }), A().getByRole('alertdialog'));
    await A().getByRole('alertdialog').getByRole('button', { name: '封存', exact: true }).click();
    await expect(A().getByText('物件已封存').first()).toBeVisible({ timeout: 30_000 });
  }, { shot: true });
  await verify(b, archived);
}

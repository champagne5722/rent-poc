import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clauseNumeral } from './contract-clauses';
import { buildManagementClauses } from './management-clauses';
import {
  MANAGEMENT_NOTICE_POINTS,
  MANAGEMENT_PROHIBITED_POINTS,
  MANAGEMENT_FIXED_ITEM_CODES,
  MANAGEMENT_OPTIONAL_ITEM_CODES,
  UNFILLED_TEXT,
  prohibitedPointsIn,
  usesManagementNotice,
} from './management-notice';
import { buildManagementNoticeClauses } from './management-notice-clauses';
import { NOTICE_FIELDS, NOTICE_FIELDS_CO_OWNED, NOTICE_FIELDS_V5, NOTICE_ITEMS, NOTICE_REVIEW_DELIVERED_ON } from './management-notice-fixtures';
import type { ManagementContractFields } from './types';

// 委託管理契約範本 v3（MIL-238）：逐點涵蓋公告的應記載事項十五點，並且不含不得記載事項五點。
// 公告原文在 docs/research/asset-mgmt-platform/legal-sources/management-notice-text.md
// （108 年 9 月 5 日台內地字第 1080264470 號公告）。

const ORIGINAL = readFileSync('docs/research/asset-mgmt-platform/legal-sources/management-notice-text.md', 'utf-8');

/** 比對用：去掉全部空白，半形括號換成全形。公告 PDF 轉文字的換行與括號寫法不影響比對。 */
const squash = (text: string) => text.replace(/\s+/g, '').replace(/\(/g, '（').replace(/\)/g, '）');
const ORIGINAL_SQUASHED = squash(ORIGINAL);

const clauses = (fields: ManagementContractFields = NOTICE_FIELDS, deliveredOn: string | null = NOTICE_REVIEW_DELIVERED_ON) =>
  buildManagementNoticeClauses(fields, NOTICE_ITEMS, deliveredOn);
const bodyOf = (point: number, fields: ManagementContractFields = NOTICE_FIELDS, deliveredOn: string | null = NOTICE_REVIEW_DELIVERED_ON) =>
  clauses(fields, deliveredOn)[point - 1].body;
const allText = (fields: ManagementContractFields = NOTICE_FIELDS) =>
  clauses(fields)
    .map((c) => `${c.title}\n${c.body}`)
    .join('\n');

// 每一點必須出現的公告用語。用語取自公告原文，條文只把「第 X 點」改寫成「第 X 條」，其餘照抄。
// 測試同時核對公告原文的轉錄檔含這些用語，條文與原文的差異才不會悄悄出現。
const REQUIRED_PHRASES: Record<number, string[]> = {
  1: ['經委託人攜回審閱', '契約審閱期間至少三日'],
  2: ['租賃住宅標示', '門牌', '基地坐落', '專有部分建號', '權利範圍', '面積共計', '主建物', '附屬建物', '共有部分', '車位', '他項權利', '查封登記', '委託管理範圍', '租賃附屬設備', '詳如附件', '委託管理標的現況確認書'],
  3: ['委託管理期間自'],
  4: ['給付報酬予受託人', '非有正當理由不得拖延或拒絕', '非有正當理由亦不得要求調漲報酬', '前項報酬給付方式', '於代為收取之租金內扣付', '轉帳繳付', '金融機構', '戶名', '帳號'],
  5: [
    '屋況與設備點交',
    '居住者身分之確認',
    '租金及相關費用',
    '日常修繕維護事項',
    '租賃住宅及其附屬設備檢查及維護',
    '修繕費用通報及修繕或督促修繕',
    '糾紛協調處理',
    '結算相關費用',
    '督促承租人返還租賃住宅並遷出戶籍或其他登記',
    '收取租金',
    '收取押金',
    '管理押金',
    '墊付相關費用',
    '處理委託管理標的專有部分之共用空間清潔業務',
    '遺留物之處理',
    '租購家具、電器設備',
  ],
  6: ['承租人如有變更用途、未遵守公寓大廈規約或其他住戶應遵行事項', '違法使用、存放有爆炸性或易燃性物品', '影響公共安全、公共衛生或居住安寧', '應予制止', '提出處理方式之建議'],
  7: ['約定由委託人負責修繕者，得委由受託人修繕', '其費用，由委託人負擔', '約定由承租人負責修繕及負擔費用者，得由受託人代為督促之', '受託人應代為協調'],
  8: [
    '應據實提供附件之委託管理標的現況確認書相關資訊',
    '確保合於租賃契約所約定居住使用之狀態',
    '應出示有權委託管理本租賃住宅之證明文件、國民身分證或其他足資證明身分之文件，供受託人核對',
    '並應提供交付之方式',
    '說明租賃契約約定應由委託人負責修繕之項目、範圍、有修繕必要時之聯絡方式及其他相關事項',
    '以書面方式告知承租人本契約相關事項',
  ],
  9: [
    '應出示租賃住宅服務業登記證影本，供委託人核對',
    '督促承租人以善良管理人之注意，保管、使用租賃住宅',
    '製作代收代付清單',
    '賸餘押金返還承租人',
    '應製作執行紀錄，提供委託人查詢或取閱',
    '應包括承租人使用委託管理標的之糾紛',
    '不得超過三十日',
    '但委任雙方另訂有保管約定者，依其約定',
    '不得動支',
    '開立統一發票或掣給收據',
    '減徵稅捐',
    '不得委託他代管業執行租賃住宅管理業務',
    '應負賠償責任',
  ],
  10: ['應即結算相關費用，督促承租人將租賃住宅返還委託人，並遷出戶籍或其他登記', '應負賠償責任'],
  11: ['得提前終止本契約', '定相當期間催告，仍不於期限內處理', '仍不於期限內交付', '委託他代管業執行租賃住宅管理業務', '租賃關係消滅', '全部滅失，或一部滅失且其存餘部分難以繼續居住', '撤銷、廢止許可或租賃住宅服務業登記'],
  12: ['得提前終止本契約', '無法繼續管理委託標的', '租賃關係消滅且已完成'],
  13: ['以郵寄為之者，應以本契約所記載之地址為準', '以第一次郵遞之日期推定為到達日', '電子郵件信箱'],
  14: ['委任雙方', '之廣告及相關附件視為本契約之一部分'],
  15: ['戶籍地址', '通訊地址', '聯絡電話', '公司名稱', '代表人姓名', '統一編號', '登記證字號', '營業地址', '電子郵件信箱', '證書字號'],
};

// 不得記載事項五點：每一點給一組不得出現在條文的樣式。與正式程式碼的檢查樣式分開寫，兩邊各自守住。
const PROHIBITED_PATTERNS: Record<number, RegExp[]> = {
  1: [/拋棄[^。\n]*審閱/, /放棄[^。\n]*審閱/, /免除[^。\n]*審閱/, /無需審閱|無須審閱/],
  2: [/廣告[^。\n]*僅供參考/, /僅供參考/],
  3: [/繳回[^。\n]*契約/, /返還契約書/, /契約書[^。\n]*(?:繳回|收回)/],
  4: [/僅以電話/, /僅得以電話/, /以電話為限/, /以電話方式為之/],
  5: [/違反強制/, /排除[^。\n]*強制規定/, /違反[^。\n]*禁止規定/],
};

describe('委託管理契約範本 v3：應記載事項涵蓋', () => {
  it('公告應記載事項十五點，每一點恰有一條條文，條號與點次相同，並帶點次', () => {
    expect(MANAGEMENT_NOTICE_POINTS).toHaveLength(15);
    const built = clauses();
    expect(built).toHaveLength(15);
    built.forEach((clause, index) => {
      const point = MANAGEMENT_NOTICE_POINTS[index];
      expect(point.point).toBe(index + 1);
      expect(clause.title).toBe(`第${clauseNumeral(index + 1)}條　${point.title}`);
      expect(clause.notice).toBe(`應記載事項第${clauseNumeral(index + 1)}點`);
    });
  });

  it('公告各點的標題與原文轉錄檔一致', () => {
    for (const point of MANAGEMENT_NOTICE_POINTS) {
      expect(ORIGINAL_SQUASHED, `原文缺少第 ${point.point} 點標題：${point.title}`).toContain(squash(`${clauseNumeral(point.point)}、${point.title}`));
    }
    for (const point of MANAGEMENT_PROHIBITED_POINTS) {
      expect(ORIGINAL_SQUASHED, `原文缺少不得記載第 ${point.point} 點：${point.title}`).toContain(squash(`${clauseNumeral(point.point)}、${point.title}。`));
    }
  });

  it.each(MANAGEMENT_NOTICE_POINTS.map((p) => [p.point, p.title] as const))('第 %i 點「%s」的公告用語都在條文與公告原文裡', (point) => {
    const body = bodyOf(point);
    for (const phrase of REQUIRED_PHRASES[point]) {
      expect(body, `第 ${point} 點條文缺少：${phrase}`).toContain(phrase);
      expect(ORIGINAL_SQUASHED, `第 ${point} 點的用語不在公告原文：${phrase}`).toContain(squash(phrase));
    }
  });

  it('REQUIRED_PHRASES 涵蓋每一點', () => {
    expect(Object.keys(REQUIRED_PHRASES).map(Number).sort((a, b) => a - b)).toEqual(MANAGEMENT_NOTICE_POINTS.map((p) => p.point));
  });

  it('公告內「第 X 點」的引用改寫成「第 X 條」，且引用的條號存在', () => {
    const text = allText();
    expect(text).not.toMatch(/第[〇一二三四五六七八九十]+點/);
    for (const match of text.matchAll(/第([一二三四五六七八九十]+)條/g)) {
      const referenced = MANAGEMENT_NOTICE_POINTS.findIndex((_, i) => clauseNumeral(i + 1) === match[1]);
      expect(referenced, `引用不存在的條號：第${match[1]}條`).toBeGreaterThanOrEqual(0);
    }
  });

  it('第九條引用的款次對得上第五條與第九條自己的款次', () => {
    const nine = bodyOf(9);
    expect(nine).toContain('依第五條第（一）款規定，代為執行屋況與設備點交者');
    expect(nine).toContain('依第五條第（三）款規定，代為向承租人催收（繳）租金及相關費用者');
    expect(nine).toContain('依第五條第（四）款或第（八）款第 5 目規定');
    expect(nine).toContain('依第五條第（五）款規定');
    expect(nine).toContain('依第五條第（八）款第 1 目或第 2 目規定');
    expect(nine).toContain('依第五條第（八）款第 3 目規定');
    expect(bodyOf(11)).toContain('違反第九條第一項第六款');
    expect(bodyOf(11)).toContain('違反第九條第一項第七款');
    expect(bodyOf(11)).toContain('違反第九條第一項第十一款');
    expect(bodyOf(12)).toContain('違反第七條第一項、第八條第一項或第三項後段規定');
    expect(bodyOf(12)).toContain('已完成第十條第一項規定事項');
  });

  it('文件上不印「甲方」「乙方」，用法定稱謂委託人與受託人', () => {
    const text = allText();
    expect(text).not.toContain('甲方');
    expect(text).not.toContain('乙方');
    expect(text).toContain('委託人');
    expect(text).toContain('受託人');
  });

  it('沒有舊用詞', () => {
    const text = allText();
    for (const legacy of ['房東', '租客', '房客', '業主', '經理人']) {
      expect(text).not.toContain(legacy);
    }
  });
});

describe('委託管理契約範本 v3：欄位帶入', () => {
  it('標示：每個租賃單位印門牌、建號、權利範圍、面積、主附建物、共有部分、車位、他項權利與查封登記', () => {
    const body = bodyOf(2);
    expect(body).toContain('信義小宅，門牌：台北市信義區松仁路 1 號 5 樓（基地坐落地號：信義段一小段 45 地號）');
    expect(body).toContain('專有部分建號：信義段一小段 123 建號，權利範圍：全部，面積共計：58.2 平方公尺');
    expect(body).toContain('主建物：五層 45.5 平方公尺，用途住家。附屬建物：陽台 6.5 平方公尺');
    expect(body).toContain('共有部分：信義段一小段 124 建號，權利範圍十分之一，持分面積 6.2 平方公尺。車位：有（汽車停車位 1 個、機車停車位 0 個）');
    expect(body).toContain('他項權利：無。查封登記：無。');
    expect(body).toContain('大安套房，門牌：台北市大安區和平東路 2 號 3 樓');
    expect(body).toContain('他項權利：有，權利種類：抵押權。查封登記：無。');
    expect(body).toContain('車位：無');
  });

  it('標示：共有的租賃單位印應有部分，謄本寫法的「N分之M」', () => {
    expect(bodyOf(2, NOTICE_FIELDS_CO_OWNED)).toContain('權利範圍：2分之1');
  });

  it('標示：平台與委託人都沒填的欄位印「未填」，不留空白也不留底線讓人事後補寫', () => {
    const bare: ManagementContractFields = { ...NOTICE_FIELDS, units: {} };
    const body = bodyOf(2, bare);
    expect(body).toContain(`專有部分建號：${UNFILLED_TEXT}，權利範圍：${UNFILLED_TEXT}，面積共計：${UNFILLED_TEXT}`);
    expect(body).toContain(`主建物：${UNFILLED_TEXT}。附屬建物：${UNFILLED_TEXT}`);
    expect(body).toContain(`共有部分：${UNFILLED_TEXT}。車位：${UNFILLED_TEXT}`);
    expect(body).toContain(`他項權利：${UNFILLED_TEXT}。查封登記：${UNFILLED_TEXT}`);
    expect(body).toContain(`基地坐落地號：${UNFILLED_TEXT}`);
    expect(body).not.toContain('＿');
    expect(body).toContain(`信義小宅：${UNFILLED_TEXT}`);
  });

  it('委託管理範圍：全部或一部，一部時印說明', () => {
    const body = bodyOf(2);
    expect(body).toContain('信義小宅：租賃住宅全部。');
    expect(body).toContain('大安套房：租賃住宅一部：三樓主臥室一間，面積 12 平方公尺。');
  });

  it('沒有委託標的清單時，標示與範圍印「尚未列入委託標的清單」', () => {
    const body = buildManagementNoticeClauses(NOTICE_FIELDS, [])[1].body;
    expect(body).toContain('尚未列入委託標的清單');
  });

  it('審閱期間：印交付日（合約的 review_delivered_on）與日數，日數沒填印三日', () => {
    expect(bodyOf(1)).toContain('全文於 2026 年 12 月 20 日提供予委託人，經委託人攜回審閱 5 日');
    const noDays = { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, reviewDays: undefined } };
    expect(bodyOf(1, noDays)).toContain('攜回審閱 3 日');
  });

  it('審閱期間：日期取自傳入的交付日，不讀 fields 裡的值', () => {
    expect(bodyOf(1, NOTICE_FIELDS, '2027-01-05')).toContain('全文於 2027 年 01 月 05 日提供予委託人');
    const stale = { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, reviewProvidedAt: '2000-01-01T00:00:00.000Z' } as never };
    expect(bodyOf(1, stale, '2027-01-05')).toContain('2027 年 01 月 05 日');
    expect(bodyOf(1, stale, '2027-01-05')).not.toContain('2000');
  });

  it('審閱期間：沒有交付日時印底線', () => {
    expect(bodyOf(1, NOTICE_FIELDS, null)).toContain('全文於 ＿＿年＿＿月＿＿日提供予委託人');
  });

  it('委託管理期間、報酬與給付方式', () => {
    expect(bodyOf(3)).toBe('委託管理期間自 2027 年 01 月 01 日起至 2027 年 12 月 31 日止。');
    const fee = bodyOf(4);
    expect(fee).toContain('委託人應按月給付報酬予受託人；其報酬為委託管理標的月租金額百分之 8，委託人應於每月 10 日前給付');
    expect(fee).toContain('前項報酬給付方式：於代為收取之租金內扣付；轉帳繳付：金融機構：第一銀行信義分行，戶名：陳屋主，帳號：123-45-678901。');
  });

  it('報酬：固定金額、按期給付、其他方式', () => {
    const fixed: ManagementContractFields = {
      ...NOTICE_FIELDS,
      feeMode: 'monthly_fixed',
      feeValue: 3000,
      managementTerms: { ...NOTICE_FIELDS.managementTerms, feePeriodMonths: 3, feePayDay: 5, feePayMethods: ['cash', 'other'], feeOtherNote: '支票' },
    };
    const fee = bodyOf(4, fixed);
    expect(fee).toContain('委託人應按期（3個月）給付報酬予受託人；其報酬為新臺幣 3,000 元整，委託人應於每期 5 日前給付');
    expect(fee).toContain('前項報酬給付方式：現金繳付；其他：支票。');
  });

  it('報酬的週期、日、方式沒填時印「未填」，不印空白', () => {
    const bare: ManagementContractFields = { ...NOTICE_FIELDS, feeMode: null, feeValue: null, managementTerms: {} };
    const fee = bodyOf(4, bare);
    expect(fee).toContain(`按${UNFILLED_TEXT}給付報酬`);
    expect(fee).toContain(`其報酬為${UNFILLED_TEXT}`);
    expect(fee).toContain(`前項報酬給付方式：${UNFILLED_TEXT}。`);
  });

  it('委託管理項目：固定七項一定列出，選配七項逐項印委託或不委託，收取租金與押金印交付方式', () => {
    expect(MANAGEMENT_FIXED_ITEM_CODES).toHaveLength(7);
    expect(MANAGEMENT_OPTIONAL_ITEM_CODES).toHaveLength(7);
    const body = bodyOf(5);
    expect(body).toContain('（一）屋況與設備點交。');
    expect(body).toContain('（七）租賃關係消滅時，督促承租人返還租賃住宅並遷出戶籍或其他登記。');
    expect(body).toContain('1、收取租金：委託，交付方式：每月十五日前匯入委託人指定帳戶。');
    expect(body).toContain('2、收取押金：委託，交付方式：收受後三日內匯入委託人指定帳戶。');
    expect(body).toContain('3、管理押金：委託。');
    expect(body).toContain('4、墊付相關費用：不委託。');
    expect(body).toContain('7、租購家具、電器設備：不委託。');
    const none = { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, optionalItems: [] } };
    expect(bodyOf(5, none)).toContain('1、收取租金：不委託。');
    expect(bodyOf(5, none)).toContain('其他項目：均不委託。');
  });

  it('受託人的義務：催收與交付的日數印欄位值，沒填印底線，交付日數印不得超過三十日', () => {
    expect(bodyOf(9)).toContain('應於繳款期限屆滿後 5 日內催收（繳）');
    expect(bodyOf(9)).toContain('於代為收取之日起 15 日（不得超過三十日）內交付委託人');
    const bare = { ...NOTICE_FIELDS, managementTerms: {} };
    expect(bodyOf(9, bare)).toContain('應於繳款期限屆滿後 ＿＿ 日內催收（繳）');
    expect(bodyOf(9, bare)).toContain('於代為收取之日起 ＿＿ 日（不得超過三十日）內交付委託人');
  });

  it('有權委託的證明：全部租賃單位通過平台核對才印「委託人已出示有權委託管理之證明文件，受託人已核對」', () => {
    const sentence = '委託人已出示有權委託管理之證明文件，受託人已核對。';
    expect(bodyOf(8)).toContain(sentence);
    // 其中一個租賃單位沒有核對
    const partly: ManagementContractFields = {
      ...NOTICE_FIELDS,
      units: { ...NOTICE_FIELDS.units, '9': { ...NOTICE_FIELDS.units?.['9'], platformVerified: false } },
    };
    expect(bodyOf(8, partly)).not.toContain(sentence);
    // 完全沒有核對結果
    expect(bodyOf(8, { ...NOTICE_FIELDS, units: {} })).not.toContain(sentence);
    // 公告原本的義務句仍在
    expect(bodyOf(8, { ...NOTICE_FIELDS, units: {} })).toContain('應出示有權委託管理本租賃住宅之證明文件');
  });

  it('共有：只有共有的租賃單位才印「委託人依民法第八百二十條第一項經共有人同意」', () => {
    const sentence = '委託人依民法第八百二十條第一項經共有人同意';
    expect(bodyOf(8)).not.toContain('民法第八百二十條');
    const co = bodyOf(8, NOTICE_FIELDS_CO_OWNED);
    expect(co).toContain(sentence);
    expect(co).toContain('信義小宅為共有之租賃住宅');
    expect(co).not.toContain('大安套房為共有');
    // 第八條原本三項的款次不變：額外的句子都在第三項之後
    const paragraphs = co.split('\n');
    expect(paragraphs[0]).toContain('應據實提供附件');
    expect(paragraphs[1]).toContain('簽訂本契約時，委託人應出示');
    expect(paragraphs[2]).toContain('以書面方式告知承租人本契約相關事項');
  });

  it('通知：委託人與受託人各自勾選 email 與平台通知，沒勾視為不同意，並記錄各自的 email', () => {
    const body = bodyOf(13);
    expect(body).toContain('委託人同意以本契約所記載之電子郵件信箱（owner@example.com）、同意以平台站內通知，作為書面通知。');
    expect(body).toContain('受託人同意以本契約所記載之電子郵件信箱（wang@beichen.example.com）、不同意以平台站內通知，作為書面通知。');
    expect(body).toContain('並得隨時以書面通知他方停止採用電子通知');
    const none = { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, electronicNotice: undefined } };
    expect(bodyOf(13, none)).toContain('委託人不同意以本契約所記載之電子郵件信箱（owner@example.com）、不同意以平台站內通知');
    expect(bodyOf(13, none)).toContain('受託人不同意以本契約所記載之電子郵件信箱');
  });

  describe('範本 v6：委託人的同意只認委託人本人的選擇（#1321）', () => {
    const v6 = (mandator: unknown, mandatorEmail = NOTICE_FIELDS.mandatorEmail): ManagementContractFields => ({
      ...NOTICE_FIELDS_V5,
      templateVersion: 6,
      mandatorEmail,
      managementTerms: { ...NOTICE_FIELDS.managementTerms, electronicNotice: { mandator: mandator as never, mandatary: { email: true, platform: false } } },
    });
    const RECORDED = { email: false, platform: true, textVersion: 1, partyId: '01JTESTMANDATOR00000000000', chosenAt: '2026-12-19T02:00:00.000Z' };

    it('委託人選過：照選擇印同意或不同意', () => {
      expect(bodyOf(13, v6(RECORDED))).toContain('委託人不同意以本契約所記載之電子郵件信箱（owner@example.com）、同意以平台站內通知，作為書面通知。');
      expect(bodyOf(13, v6(RECORDED))).toContain('受託人同意以本契約所記載之電子郵件信箱（wang@beichen.example.com）、不同意以平台站內通知');
    });

    it('還沒選，或只有業者代勾的舊勾選：不印同意，也不印不同意', () => {
      for (const mandator of [undefined, { email: true, platform: true }]) {
        const body = bodyOf(13, v6(mandator));
        expect(body).toContain('委託人尚未選擇是否同意以電子方式收受通知。');
        expect(body).not.toMatch(/委託人(不)?同意以本契約所記載之電子郵件信箱/);
      }
    });

    it('委託人是代辦帳號：寫以郵寄通知，不印電子郵件信箱', () => {
      const body = bodyOf(13, v6(RECORDED, 'owner-01jtest@proxy.invalid'));
      expect(body).toContain('委託人未約定以電子方式收受通知，受託人對委託人之通知以郵寄為之。');
      expect(body).not.toContain('proxy.invalid');
    });

    it('v5 以下的條文不變（ADR-0005）', () => {
      const v5 = { ...NOTICE_FIELDS_V5, managementTerms: { ...NOTICE_FIELDS.managementTerms, electronicNotice: { mandator: { email: true, platform: true } } } };
      expect(bodyOf(13, v5)).toContain('委託人同意以本契約所記載之電子郵件信箱（owner@example.com）、同意以平台站內通知，作為書面通知。');
    });
  });

  it('其他約定事項收在第十四條，條號不受影響', () => {
    const withExtra = { ...NOTICE_FIELDS, extra: '受託人應每季提供收支報告。' };
    expect(bodyOf(14, withExtra)).toContain('不得牴觸本契約各條之約定：受託人應每季提供收支報告。');
    expect(bodyOf(14)).toContain('不得牴觸本契約各條之約定：無。');
    expect(buildManagementNoticeClauses(withExtra, NOTICE_ITEMS)).toHaveLength(15);
  });

  it('當事人資料：委託人、受託人（公司）與管理人員逐項印出', () => {
    const body = bodyOf(15);
    expect(body).toContain('委託人之姓名（名稱）：陳屋主，戶籍地址：新北市板橋區文化路 3 號，通訊地址：台北市中山區南京東路 4 號，聯絡電話：0912-345-678，電子郵件信箱：owner@example.com');
    expect(body).toContain('受託人之公司名稱：北辰租賃住宅管理股份有限公司，代表人姓名：林代表，統一編號：12345678，登記證字號：北市租管字第 0001 號，營業地址：台北市大安區復興南路 5 號，聯絡電話：02-2345-6789，電子郵件信箱：wang@beichen.example.com');
    expect(body).toContain('租賃住宅管理人員之姓名：陳怡君，證書字號：(110)租管證字第 000123 號，通訊地址：台北市大安區復興南路 5 號，聯絡電話：02-2345-6790，電子郵件信箱：manager@beichen.example.com');
  });

  it('受託人的公司名稱沒有平台帶入時退回乙方欄位的姓名', () => {
    const noEntity = { ...NOTICE_FIELDS, mandatary: { ...NOTICE_FIELDS.mandatary, entityName: undefined } };
    expect(bodyOf(15, noEntity)).toContain('受託人之公司名稱：王建國');
  });

  it('同樣的欄位產出同樣的條文，不讀其他狀態', () => {
    expect(clauses()).toEqual(clauses({ ...NOTICE_FIELDS }));
  });
});

describe('委託管理契約範本 v3：不得記載事項反向檢查', () => {
  it('公告不得記載事項五點都有檢查樣式', () => {
    expect(MANAGEMENT_PROHIBITED_POINTS).toHaveLength(5);
    expect(Object.keys(PROHIBITED_PATTERNS).map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it.each(MANAGEMENT_PROHIBITED_POINTS.map((p) => [p.point, p.title] as const))('不得記載第 %i 點：%s', (point) => {
    // 預設值與各種選項組合下，條文都不含這一點禁止的記載
    const variants: ManagementContractFields[] = [
      NOTICE_FIELDS,
      NOTICE_FIELDS_CO_OWNED,
      { ...NOTICE_FIELDS, extra: '無。', managementTerms: {}, units: {} },
      { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, electronicNotice: undefined, optionalItems: [] } },
    ];
    for (const fields of variants) {
      for (const pattern of PROHIBITED_PATTERNS[point]) {
        expect(allText(fields)).not.toMatch(pattern);
      }
    }
  });

  it('正面寫出相反的約定', () => {
    const text = allText();
    // 1 審閱期間至少三日，日數低於三日的欄位值由檢核擋下
    expect(text).toContain('契約審閱期間至少三日');
    // 2 廣告視為契約之一部分
    expect(text).toContain('受託人之廣告及相關附件視為本契約之一部分');
    // 3 委任雙方各自留存一份電子檔
    expect(text).toContain('委任雙方各自留存一份電子檔');
    // 4 通知有郵寄與電子通知
    expect(text).toContain('以郵寄為之者');
    expect(text).toContain('電子郵件信箱');
    // 5 其他約定事項依法令辦理
    expect(text).toContain('其他約定事項，應依相關法令規定辦理');
  });

  it('自由填寫的欄位含不得記載的內容時，檢查樣式逐點攔下', () => {
    const samples: Record<number, string> = {
      1: '委託人拋棄契約審閱期間。',
      2: '受託人之廣告僅供參考。',
      3: '契約簽訂後委託人須繳回契約書。',
      4: '本契約之通知僅以電話為之，以電話方式為之。',
      5: '本約定得違反強制規定。',
    };
    for (const point of MANAGEMENT_PROHIBITED_POINTS) {
      expect(prohibitedPointsIn(samples[point.point]).map((p) => p.point), `第 ${point.point} 點沒有被攔下`).toContain(point.point);
    }
    expect(prohibitedPointsIn('受託人應每季提供收支報告。')).toEqual([]);
  });
});

describe('範本版本分派', () => {
  it('v3 以上用公告條文，v2 以下維持八條示意條文', () => {
    expect(usesManagementNotice({ templateVersion: 3 })).toBe(true);
    expect(usesManagementNotice({ templateVersion: 2 })).toBe(false);
    expect(usesManagementNotice({})).toBe(false);
    expect(buildManagementClauses(NOTICE_FIELDS, NOTICE_ITEMS)).toHaveLength(15);
    expect(buildManagementClauses({ ...NOTICE_FIELDS, templateVersion: 2 }, NOTICE_ITEMS)).toHaveLength(8);
    expect(buildManagementClauses({ ...NOTICE_FIELDS, templateVersion: 1 }, NOTICE_ITEMS)).toHaveLength(8);
  });

  it('v2 以下的合約有 v3 的欄位也不印', () => {
    const v2 = buildManagementClauses({ ...NOTICE_FIELDS, templateVersion: 2 }, NOTICE_ITEMS);
    const text = v2.map((c) => c.title + c.body).join('');
    expect(text).not.toContain('門牌');
    expect(text).not.toContain('證書字號');
    expect(text).not.toContain('電子郵件信箱');
  });
});

// #1313：範本 v5 起，附屬建物與共有部分沒有時印「無」，不印「未填」。v4 以下維持原樣，已建立的合約條文不變（ADR-0005）。
describe('委託管理契約範本 v5：沒有附屬建物與共有部分印「無」（#1313）', () => {
  it('大安套房沒有附屬建物與共有部分：印「無」', () => {
    const body = bodyOf(2, NOTICE_FIELDS_V5);
    expect(body).toContain('大安套房，門牌：台北市大安區和平東路 2 號 3 樓（基地坐落地號：大安段二小段 12 地號）');
    expect(body).toContain('面積共計：32.5 平方公尺');
    expect(body).toContain('主建物：三層 32.5 平方公尺，用途住家。附屬建物：無。');
    expect(body).toContain('共有部分：無。車位：無');
  });

  it('填完的欄位照原樣印', () => {
    expect(bodyOf(2, NOTICE_FIELDS_V5)).toContain('主建物：五層 45.5 平方公尺，用途住家。附屬建物：陽台 6.5 平方公尺');
  });

  it('v5 填完全部必填欄位的合約，標示不再印「未填」', () => {
    expect(bodyOf(2, NOTICE_FIELDS_V5)).not.toContain(UNFILLED_TEXT);
  });

  it('v5 還沒填的必填欄位仍印「未填」（草稿預覽）：只有附屬建物與共有部分改印「無」', () => {
    const body = bodyOf(2, { ...NOTICE_FIELDS_V5, units: {} });
    expect(body).toContain(`基地坐落地號：${UNFILLED_TEXT}`);
    expect(body).toContain(`面積共計：${UNFILLED_TEXT}`);
    expect(body).toContain(`主建物：${UNFILLED_TEXT}。附屬建物：無。`);
    expect(body).toContain(`共有部分：無。車位：${UNFILLED_TEXT}`);
  });

  it('v4 以下：同樣的欄位仍印「未填」，條文不變', () => {
    const v4 = { ...NOTICE_FIELDS_V5, templateVersion: 4 };
    expect(bodyOf(2, v4)).toContain(`附屬建物：${UNFILLED_TEXT}`);
    expect(bodyOf(2, v4)).toContain(`共有部分：${UNFILLED_TEXT}`);
    expect(bodyOf(2, { ...NOTICE_FIELDS, templateVersion: 3 })).toContain(`附屬建物：${UNFILLED_TEXT}`);
  });
});

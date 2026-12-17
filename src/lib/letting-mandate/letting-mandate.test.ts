import { describe, expect, it } from 'vitest';
import { LETTING_MANDATE_TEMPLATE } from '../clause-library';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import { findSignaturePage, signatureBlockLayout } from '../pdf-layout';
import { pageText, readPdfItems, squash } from '../pdf-text-kit';
import { REVIEW_PERIOD_DAYS } from '../review-period';
import { unreviewedNotice } from '../template-registry';
import { TEMPLATE_NOT_REVIEWED_CODE, templateReviewBlockOf } from '../template-review';
import {
  LETTING_FEE_CAP_HINT,
  LETTING_MANDATE_DEVIATIONS,
  LETTING_MANDATE_FIELDS,
  blankLettingMandate,
  buildLettingMandateClauses,
  lettingMandateIssues,
  lettingMandateNotes,
  lettingMandatePreamble,
  lettingMandateReviewText,
  lettingMandateSendIssues,
} from './index';
import { LETTING, REVIEW_DELIVERED_ON } from './fixtures';
import golden from './letting-mandate.golden.json';
import { OFFICIAL_ARTICLES, OFFICIAL_NOTES, OFFICIAL_PREAMBLE, OFFICIAL_PROPERTY_LABELS, OFFICIAL_REVIEW } from './official.fixture';
import { generateLettingMandatePdf } from './pdf';
import type { LettingMandateFields } from './types';

// 房屋委託租賃契約書（#862、ADR-0112）。

const bodyOf = (fields: LettingMandateFields, article: number, method: 'online' | 'paper' = 'online') =>
  buildLettingMandateClauses(fields, method)[article - 1].body;

describe('條文對得回官方原文', () => {
  const blankClauses = buildLettingMandateClauses(blankLettingMandate(), 'online');

  it('18 條，條號連續，每一條都留官方條號，標題與官方相同', () => {
    expect(blankClauses.map((c) => c.article)).toEqual(Array.from({ length: 18 }, (_v, i) => i + 1));
    expect(blankClauses.map((c) => c.title)).toEqual(OFFICIAL_ARTICLES.map((a) => `${a.article}　${a.title}`));
    expect(blankClauses.map((c) => c.notice)).toEqual(OFFICIAL_ARTICLES.map((a) => `房屋委託租賃契約書範本${a.article}`));
  });

  it.each(OFFICIAL_ARTICLES.slice(1).map((a, i) => [a.article, i + 1, a.body] as const))('%s 逐字相同，差異都有登記', (article, index, official) => {
    expect(canonical(blankClauses[index].body)).toBe(withDeviations(official, article, LETTING_MANDATE_DEVIATIONS));
    // 紙本簽署用範本原文
    expect(canonical(buildLettingMandateClauses(blankLettingMandate(), 'paper')[index].body)).toBe(canonical(official));
  });

  it('第一條：房屋標示的每一欄都在，其餘逐字相同', () => {
    const body = canonical(blankClauses[0].body);
    for (const label of OFFICIAL_PROPERTY_LABELS) expect(body).toContain(canonical(label));
    const official = canonical(OFFICIAL_ARTICLES[0].body);
    expect(body.startsWith(official.slice(0, official.indexOf('二、')))).toBe(true);
    expect(body.endsWith(official.slice(official.indexOf('二、車位')))).toBe(true);
  });

  it('前言與契約審閱權逐字相同，審閱期是三日', () => {
    expect(canonical(lettingMandatePreamble(blankLettingMandate()))).toBe(canonical(OFFICIAL_PREAMBLE));
    expect(canonical(lettingMandateReviewText(null).join(''))).toBe(canonical(OFFICIAL_REVIEW));
    expect(REVIEW_PERIOD_DAYS).toBe(3);
  });

  it('簽約注意事項 12 點逐字相同，差異都有登記', () => {
    const notes = lettingMandateNotes();
    expect(notes.map((n) => n.no)).toEqual(OFFICIAL_NOTES.map((n) => n.no));
    OFFICIAL_NOTES.forEach((official, i) => {
      const where = `簽約注意事項第${official.no}點`;
      expect(canonical(notes[i].text), where).toBe(withDeviations(`${official.title}${official.body}`, where, LETTING_MANDATE_DEVIATIONS));
    });
  });

  it('審閱權的依據改引用現行條文，契約不宣稱是專任', () => {
    const text = lettingMandateNotes().map((n) => n.text).join('');
    expect(text).toContain('（消費者保護法第十一條之一）');
    expect(text).not.toContain('消費者保護法施行細則第十一條');
    expect(text).not.toContain('本範本係屬專任');
  });
});

describe('專任委託', () => {
  const CLAUSE = '在委託期間內，不得自行出租或另行委託其他第三者從事與受託人同樣的仲介行為';

  it('範本注意事項第三點列了這一段條文', () => {
    expect(OFFICIAL_NOTES[2].body).toContain(CLAUSE);
  });

  it('預設是一般委託，條文不出現；勾選專任才加入第六條', () => {
    expect(blankLettingMandate().exclusive).toBe(false);
    expect(buildLettingMandateClauses(LETTING, 'online').map((c) => c.body).join('')).not.toContain(CLAUSE);
    expect(bodyOf({ ...LETTING, exclusive: true }, 6)).toBe(`${bodyOf(LETTING, 6)}\n四、委託人${CLAUSE}。`);
    expect(LETTING_MANDATE_DEVIATIONS.some((d) => d.where === '第六條（勾選專任時）')).toBe(true);
  });
});

describe('填寫', () => {
  it('欄位值印在官方的填寫處', () => {
    expect(bodyOf(LETTING, 1)).toContain('■現有陳小姐承租，租期至116年1月31日屆滿');
    expect(bodyOf(LETTING, 2)).toContain('■冷氣2台');
    expect(bodyOf(LETTING, 2)).toContain('■其他空氣清淨機×1。');
    expect(bodyOf(LETTING, 3)).toBe('委託期間自民國116年1月1日起至116年6月30日止。');
    expect(bodyOf(LETTING, 4)).toContain('每個月新台幣30,000元整，每期收款□＿＿＿年■1個月份租金以■現金');
    expect(bodyOf(LETTING, 5)).toContain('實際成交租金之1個月（最高不得超過中央主管機關之規定）');
    expect(bodyOf(LETTING, 8)).toContain('委託人■同意□不同意授權受託人代為收受租屋定金。');
    expect(bodyOf(LETTING, 16)).toContain('■除專屬管轄');
  });
});

describe('欄位檢核', () => {
  const issuesWith = (over: Partial<LettingMandateFields>) => lettingMandateIssues({ ...LETTING, ...over }).map((i) => i.message);

  it('填完沒有問題', () => {
    expect(lettingMandateIssues(LETTING)).toEqual([]);
  });

  it('空白的契約列出每一個必填欄位，訊息帶欄位名稱，鍵對得到欄位定義', () => {
    const issues = lettingMandateIssues(blankLettingMandate());
    const keys = LETTING_MANDATE_FIELDS.map((f) => f.key);
    for (const issue of issues) expect(keys).toContain(issue.key);
    const messages = issues.map((i) => i.message);
    for (const expected of ['請填委託人姓名', '請填受託人名稱', '請填經紀人姓名', '請填經紀人證書字號', '請填委託期間起日', '請填租金', '請填服務報酬的月數', '請選是否同意張貼租賃廣告', '請選爭議處理的方式']) {
      expect(messages).toContain(expected);
    }
  });

  it.each([1.6, 2, 6])('服務報酬 %s 個月超過上限', (feeMonths) => {
    expect(issuesWith({ feeMonths })).toEqual(['委託人的服務報酬不得超過一個半月租金']);
  });

  it('服務報酬剛好一個半月可以', () => {
    expect(issuesWith({ feeMonths: 1.5 })).toEqual([]);
  });

  it('服務報酬欄位旁說明雙方合計的上限，並寫明平台不檢查承租人那一方', () => {
    expect(LETTING_FEE_CAP_HINT).toContain('向雙方收取的合計不得超過一個半月租金');
    expect(LETTING_FEE_CAP_HINT).toContain('平台不檢查');
    expect(LETTING_MANDATE_FIELDS.find((f) => f.key === 'feeMonths')?.hint).toBe(LETTING_FEE_CAP_HINT);
  });

  it.each<[string, Partial<LettingMandateFields>, string]>([
    ['兩次支付的百分比合計不是一百', { feeOnSigningPercent: 50, feeOnDeliveryPercent: 40 }, '簽約時與交屋時支付的服務報酬百分比合計必須是 100'],
    ['沒收定金的百分比超過一百', { forfeitedDepositPercent: 101 }, '沒收定金支付受託人的百分比必須在 0 到 100 之間'],
    ['擔保金超過二個月租金', { deposit: 60001 }, '擔保金不得超過二個月租金'],
    ['負的服務報酬', { feeMonths: -1 }, '服務報酬的月數不得小於 0'],
    ['租金是 0', { rent: 0, deposit: null }, '租金必須大於 0'],
    ['委託迄日早於起日', { termEnd: '2026-12-01' }, '委託期間迄日不得早於起日'],
    ['不存在的日期', { termEnd: '2027-02-30' }, '委託期間迄日不是正確的日期'],
    ['現有承租人但沒寫姓名', { condition: { kind: 'tenanted', tenantName: '', tenancyEnd: '2027-01-31', note: '' } }, '請填現有承租人的姓名'],
    ['押租金沒選是否另收租金', { deposit: null, keyMoney: { amount: 60000, extraRent: null } }, '請選收押租金時是否另收租金'],
    ['押租金超過二個月租金', { deposit: null, keyMoney: { amount: 60001, extraRent: true } }, '押租金不得超過二個月租金'],
    ['擔保金與押租金合計超過二個月租金', { deposit: 30000, keyMoney: { amount: 30001, extraRent: true } }, '擔保金與押租金合計不得超過二個月租金'],
    ['不另收租金時一定超過上限', { deposit: null, keyMoney: { amount: 60000, extraRent: false } }, '押租金不得超過二個月租金，只用押租金的利息當租金一定超過上限，請改選另收租金'],
  ])('%s', (_name, over, message) => {
    expect(issuesWith(over)).toEqual([message]);
  });

  it('擔保金與押租金合計剛好二個月租金可以', () => {
    expect(issuesWith({ deposit: 30000, keyMoney: { amount: 30000, extraRent: true } })).toEqual([]);
  });
});

describe('送簽前：審閱期至少三日', () => {
  const at = (iso: string) => new Date(iso);

  it('沒有交付日、審閱期未滿都擋下，滿三日放行', () => {
    expect(lettingMandateSendIssues(LETTING, { reviewDeliveredOn: null, now: at('2026-12-20T00:00:00+08:00') })[0]).toContain('請先記錄交付契約全文的日期');
    expect(lettingMandateSendIssues(LETTING, { reviewDeliveredOn: '2026-12-18', now: at('2026-12-21T23:59:59+08:00') })[0]).toContain('2026-12-22');
    expect(lettingMandateSendIssues(LETTING, { reviewDeliveredOn: '2026-12-18', now: at('2026-12-22T00:00:00+08:00') })).toEqual([]);
  });
});

describe('PDF', () => {
  const read = async (fields: LettingMandateFields, signingMethod: 'online' | 'paper' = 'online') => {
    const { pdf, pages } = await generateLettingMandatePdf(fields, { reviewDeliveredOn: REVIEW_DELIVERED_ON, signingMethod });
    const items = await readPdfItems(pdf);
    return { items, texts: items.map(pageText), pages };
  };

  it('對照檔：逐字位置', async () => {
    expect((await read(LETTING)).items).toEqual(golden);
  });

  it('封面印審閱日期與雙方簽署欄，落點在回報的位置', async () => {
    const { items, texts, pages } = await read(LETTING);
    expect(texts[0]).toContain('房屋委託租賃契約書');
    expect(texts[0]).toContain(squash('本契約於中華民國115年12月18日經委託人攜回審閱。（契約審閱期間至少為三日）'));
    expect(pages.coverStamps.map((s) => s.role)).toEqual(['party_b', 'party_a']);
    const drawn = items[0].filter((i) => i.str.endsWith('簽章：'));
    expect(drawn.map((i) => i.str)).toEqual(['受託人簽章：', '委託人簽章：']);
    drawn.forEach((i, n) => expect(i.y).toBeCloseTo(pages.coverStamps[n].stampBaseline, 1));
  });

  it('簽名頁有委託人、受託人、經紀人三欄，落點和簽署欄的版面常數相同，不印甲方乙方', async () => {
    const { items, texts, pages } = await read(LETTING);
    expect(findSignaturePage(texts)).toBe(pages.signaturePage);
    expect(texts[pages.signaturePage]).toMatch(/委託人：林屋主.*簽章：.*受託人：.*簽章：.*經紀人：張經紀.*簽章：/);
    const spots = signatureBlockLayout([{ role: 'party_a' }, { role: 'party_b' }, { role: 'practitioner' }]);
    expect(items[pages.signaturePage].filter((i) => i.str === '簽章：').map((i) => i.y)).toEqual(spots.map((s) => Math.round(s.stampBaseline * 100) / 100));
    expect(texts.join('')).not.toMatch(/甲方|乙方/);
  });

  it('18 條、三方基本資料與 12 點注意事項都在，不印已停用的營利事業登記證', async () => {
    const all = (await read(LETTING)).texts.join('');
    for (const a of OFFICIAL_ARTICLES) expect(all).toContain(`${a.article}${a.title}`);
    for (const label of ['負責人：', '統一編號：', '經紀人證書字號：', '通訊住址：', '地址：', '電話：']) expect(all).toContain(label);
    for (const n of OFFICIAL_NOTES) expect(all).toContain(`${n.no}、`);
    expect(all).not.toContain('營利事業登記證');
    expect(all).not.toContain('國民身分證統一編號');
    expect(all).toContain('第三點、第四點、第六點、第七點的文字與公告的範本不同');
  });

  it('線上簽署印電子文件的條文，紙本簽署印範本原文與日期的填寫處', async () => {
    const online = (await read(LETTING)).texts.join('');
    expect(online).toContain('本契約以電子文件作成，經雙方以電子簽章簽署，雙方各自下載保存，效力相同，並自簽約日起生效。');
    expect(online).not.toContain('壹式貳份');
    const paper = (await read(LETTING, 'paper')).texts.join('');
    expect(paper).toContain('本契約壹式貳份，由雙方各執乙份為憑，並自簽約日起生效。');
    expect(paper).toContain(squash('中華民國＿＿年＿＿月＿＿日'));
    expect(paper).not.toContain('電子簽署完成日');
  });

  it('每一頁都印「未經法務審閱」，正式金鑰下擋下送簽', async () => {
    for (const text of (await read(LETTING)).texts) expect(text).toContain(squash(unreviewedNotice(LETTING_MANDATE_TEMPLATE)!));
    expect(templateReviewBlockOf(LETTING_MANDATE_TEMPLATE, { DOTTEDSIGN_VERIFY_SIGNERS: '1' })?.code).toBe(TEMPLATE_NOT_REVIEWED_CODE);
  });
});

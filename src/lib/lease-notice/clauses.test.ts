import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, OPTIONAL_CLAUSES, RETIRED_FROM_V7, bindTemplate } from '../clause-library';
import { clauseNumeral } from '../contract-clauses';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import type { SigningMethod } from '../signing-module/provider';
import type { LeaseContractFields } from '../types';
import { LEASE_PROHIBITED_POINTS, LEASE_RECORDED_POINTS, buildLeaseNoticeClauses } from './clauses';
import { LEASE_NOTICE_DEVIATIONS, LEASE_NOTICE_NOT_PROVIDED, LEASE_NOTICE_PENDING, LEASE_SUBLEASE_DIFFERENCES, POINT_TO_ARTICLE_WHERE } from './deviations';
import { FILLED_LEASE_NOTICE_TERMS } from './fixtures';
import { OFFICIAL_PROHIBITED_POINTS, OFFICIAL_RECORDED_POINTS } from './official.fixture';
import * as shared from './shared';

// 住宅租賃契約範本 v7（#1335）：條文逐點對應內政部「住宅租賃定型化契約應記載及不得記載事項」（114 年 4 月 18 日修正）。
// 空白草稿的條文和公告原文逐字比對，差異都登記在 deviations.ts。

const BLANK: LeaseContractFields = {
  landlordName: '',
  landlordEmail: '',
  tenantName: '',
  tenantEmail: '',
  propertyName: '',
  propertyAddress: '',
  propertyType: '',
  propertySize: null,
  equipmentAnnex: [],
  rent: null,
  deposit: null,
  startDate: '',
  endDate: '',
  payDay: null,
  extra: '',
  ...bindTemplate([], { template: LEASE_TEMPLATE_V7, library: [] }),
};

const FILLED: LeaseContractFields = {
  ...BLANK,
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  rightsScope: { kind: 'whole' },
  equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' }],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
};

const clauses = (fields: LeaseContractFields, method: SigningMethod = 'online', deliveredOn: string | null = null) =>
  buildLeaseNoticeClauses(fields, { reviewDeliveredOn: deliveredOn, signingMethod: method });
const bodyOf = (point: number, fields: LeaseContractFields = FILLED, method: SigningMethod = 'online') => clauses(fields, method)[point - 1].body;
const allText = (fields: LeaseContractFields = FILLED, method: SigningMethod = 'online') =>
  clauses(fields, method)
    .map((c) => `${c.title}\n${c.body}`)
    .join('\n');

/** 公告原文套用登記的差異：全文的點次改條次，再套用這一點、這種簽署方式的差異。 */
function expectedBody(point: number, method: SigningMethod): string {
  const official = OFFICIAL_RECORDED_POINTS[point - 1].body.replace(/第([一二三四五六七八九十]+)點/g, '第$1條');
  const where = `第${clauseNumeral(point)}點`;
  return withDeviations(official, where, LEASE_NOTICE_DEVIATIONS.filter((d) => !d.methods || d.methods.includes(method)));
}

describe('住宅租賃契約 v7：應記載事項逐點對應', () => {
  it('二十三點各一條，條次就是點次，標題與公告相同', () => {
    expect(LEASE_RECORDED_POINTS.map((p) => p.title)).toEqual(OFFICIAL_RECORDED_POINTS.map((p) => p.title));
    const built = clauses(BLANK);
    expect(built).toHaveLength(23);
    built.forEach((clause, i) => {
      expect(clause.title).toBe(`第${clauseNumeral(i + 1)}條　${OFFICIAL_RECORDED_POINTS[i].title}`);
      expect(clause.notice).toBe(`應記載事項第${clauseNumeral(i + 1)}點`);
    });
  });

  it.each(OFFICIAL_RECORDED_POINTS.map((p) => [p.point, p.title] as const))('第 %i 點「%s」：紙本與線上都和公告逐字相同，差異都有登記', (point) => {
    for (const method of ['paper', 'online'] as const) {
      expect(canonical(clauses(BLANK, method)[point - 1].body), `${method}`).toBe(expectedBody(point, method));
    }
  });

  it('點次改條次的差異有登記，條文不留「第Ｘ點」，引用的條次都存在', () => {
    expect(LEASE_NOTICE_DEVIATIONS.some((d) => d.where === POINT_TO_ARTICLE_WHERE)).toBe(true);
    const text = allText();
    expect(text).not.toMatch(/第[一二三四五六七八九十]+點/);
    for (const m of text.matchAll(/第([一二三四五六七八九十]+)條/g)) {
      expect(LEASE_RECORDED_POINTS.some((p) => clauseNumeral(p.point) === m[1]), `第${m[1]}條`).toBe(true);
    }
  });

  it('每一筆差異都寫了理由，而且只在一個地方', () => {
    for (const d of LEASE_NOTICE_DEVIATIONS) {
      expect(d.reason.length).toBeGreaterThan(10);
      expect(d.where === POINT_TO_ARTICLE_WHERE || /^第[一二三四五六七八九十]+點$/.test(d.where)).toBe(true);
    }
  });
});

describe('住宅租賃契約 v7：欄位帶入', () => {
  it('印出審閱期的交付日、地址、權利範圍、期間、租金、付款日與押金', () => {
    const text = allText(FILLED, 'online');
    expect(clauses(FILLED, 'online', '2027-01-20')[0].body).toContain('於民國116年1月20日經承租人攜回審閱');
    expect(text).toContain('門牌：臺北市（示範）信義區測試路 1 號 5 樓');
    expect(text).toContain('權利範圍全部');
    expect(text).toContain('租賃期間自民國116年2月1日起至民國117年1月31日止。');
    expect(text).toContain('承租人每月租金為新臺幣（下同）32,000元整');
    expect(text).toContain('並於■每月10日□每期');
    expect(text).toContain('押金由租賃雙方約定為2個月租金，金額為64,000元整');
    expect(text).toContain('■有□無附屬設備');
  });

  it('沒有設備時勾「無」，沒有付款日時兩個框都不勾', () => {
    expect(bodyOf(2, { ...FILLED, equipmentAnnex: [] })).toContain('□有■無附屬設備');
    expect(bodyOf(4, { ...FILLED, payDay: null })).toContain('並於□每月＿＿＿日□每期');
  });

  it('其他約定事項與勾選的選用條款印在第二十一條最後，條數不變', () => {
    const withExtra = { ...FILLED, extra: '承租人得養一隻貓。', ...bindTemplate(['pet'], { template: LEASE_TEMPLATE_V7 }) };
    const body = bodyOf(21, withExtra);
    expect(body).toContain('其他約定事項：承租人得養一隻貓。');
    expect(body).toContain('寵物飼養：承租人經出租人書面同意後');
    expect(clauses(withExtra)).toHaveLength(23);
    expect(bodyOf(21)).toContain('其他約定事項：無。');
  });
});

describe('住宅租賃契約 v7：雙方選擇的項目', () => {
  it('沒有選過的項目一個框都不勾', () => {
    const none = { ...FILLED, leaseTerms: undefined };
    expect(bodyOf(10, none)).toContain('應□負責回復原狀□現況返還□其他');
    expect(bodyOf(14, none)).toContain('租賃雙方□得□不得任意終止租約');
    expect(bodyOf(20, none)).toContain('□電子郵件信箱：＿＿＿□手機簡訊□即時通訊軟體');
    expect(bodyOf(21, none)).toContain('□同意□不同意辦理公證');
    expect(bodyOf(21, none)).toContain('租賃雙方□不同意；□同意公證書載明');
  });

  it('選了之後勾選對應的框', () => {
    const t = { ...FILLED_LEASE_NOTICE_TERMS };
    expect(bodyOf(10)).toContain('應■負責回復原狀□現況返還□其他');
    expect(bodyOf(14)).toContain('租賃雙方□得■不得任意終止租約');
    expect(bodyOf(20)).toContain('■電子郵件信箱：出租人 owner@example.com、承租人 lee@example.com□手機簡訊□即時通訊軟體');
    expect(bodyOf(21)).toContain('□同意■不同意辦理公證');
    const other = { ...FILLED, leaseTerms: { ...t, restoreOnReturn: 'other' as const, restoreOtherNote: '拆除層板' } };
    expect(bodyOf(10, other)).toContain('□負責回復原狀□現況返還■其他：拆除層板。');
    const allowed = { ...FILLED, leaseTerms: { ...t, earlyTermination: 'allowed' as const, electronicNotice: 'agreed' as const, electronicNoticeWays: ['sms' as const, 'messaging' as const] } };
    expect(bodyOf(14, allowed)).toContain('租賃雙方■得□不得任意終止租約');
    expect(bodyOf(20, allowed)).toContain('□電子郵件信箱：＿＿＿■手機簡訊■即時通訊軟體');
  });

  it('不約定電子通知時，三種方式都不勾，即使留著先前勾的方式', () => {
    const notAgreed = { ...FILLED, leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, electronicNotice: 'not_agreed' as const, electronicNoticeWays: ['email' as const] } };
    expect(bodyOf(20, notAgreed)).toContain('□電子郵件信箱：＿＿＿□手機簡訊□即時通訊軟體');
  });

  it('公證：同意辦理且同意逕受強制執行時勾選各款；不辦理公證時第二項不勾', () => {
    const notarized = { ...FILLED, leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, notarization: 'agreed' as const, enforcement: 'agreed' as const, enforcementItems: ['vacate' as const, 'deposit' as const] } };
    const body = bodyOf(21, notarized);
    expect(body).toContain('■同意□不同意辦理公證');
    expect(body).toContain('租賃雙方□不同意；■同意公證書載明');
    expect(body).toContain('■一、承租人如於租期屆滿後不返還租賃住宅。');
    expect(body).toContain('□二、承租人未依約給付之欠繳租金');
    expect(body).toContain('■三、出租人如於租期屆滿或本契約終止時');
    const stale = { ...FILLED, leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, notarization: 'not_agreed' as const, enforcement: 'agreed' as const, enforcementItems: ['vacate' as const] } };
    expect(bodyOf(21, stale)).toContain('租賃雙方□不同意；□同意公證書載明');
    expect(bodyOf(21, stale)).toContain('□一、承租人如於租期屆滿後');
  });
});

describe('住宅租賃契約 v7：線上與紙本', () => {
  it('兩種簽署方式印出的條文相同，只有第二十二條第一項的作成方式不同', () => {
    const online = clauses(FILLED, 'online');
    const paper = clauses(FILLED, 'paper');
    online.forEach((c, i) => {
      // 第二十二條的作成方式不同；第二十三條紙本多一格統一編號，線上不印（見下一個測試）
      if (i === 21 || i === 22) return;
      expect(paper[i]).toEqual(c);
    });
    const withoutId = (body: string) => body.replaceAll('統一編號（身分證明文件編號）：＿＿＿、', '');
    expect(withoutId(paper[22].body)).toBe(online[22].body);
    expect(paper[22].body).toContain('統一編號（身分證明文件編號）：＿＿＿、');
    expect(online[22].body).not.toContain('統一編號');
    expect(online[21].body.split('\n')[1]).toBe(paper[21].body.split('\n')[1]);
    expect(paper[21].body).toContain('本契約自簽約日起生效，租賃雙方各執一份契約正本。');
    expect(online[21].body).toContain('自租賃雙方完成電子簽署之日（簽約日）起生效');
  });
});

describe('住宅租賃契約 v7：其他票處理的點不印成雙方已經約定', () => {
  it('列出每一點由哪一張票處理', () => {
    // 第二、二十、二十三點已由 #1337 補上（premises-clause.ts）。第六點的停車位金額還沒接上車位欄位
    expect(LEASE_NOTICE_PENDING.map((p) => p.point)).toEqual([6]);
    expect(new Set(LEASE_NOTICE_PENDING.map((p) => p.ticket))).toEqual(new Set([1492]));
  });

  it('第八點第四項的附件二「不提供」：不掛在任何票上，寫了理由與使用者決定的出處，條文照公告不改', () => {
    expect(LEASE_NOTICE_NOT_PROVIDED.map((p) => p.point)).toEqual([8]);
    const [annex2] = LEASE_NOTICE_NOT_PROVIDED;
    expect(annex2.what).toContain('附件二');
    expect(annex2.reason).toContain('不得轉租');
    expect(annex2.decidedBy).toContain('issues/1511#issuecomment-8044488532');
    expect(Object.keys(annex2)).not.toContain('ticket');
    expect(LEASE_NOTICE_PENDING.some((p) => p.point === 8)).toBe(false);
    expect(canonical(bodyOf(8))).toBe(expectedBody(8, 'online'));
  });

  it('費用、稅費與當事人資料沒有勾選任何框，也沒有填任何值', () => {
    for (const point of [6, 7]) {
      expect(bodyOf(point)).not.toContain('■');
      expect(canonical(bodyOf(point))).toBe(expectedBody(point, 'online'));
    }
    // 當事人的姓名是合約本來就有的欄位，空白草稿才沒有值
    for (const method of ['online', 'paper'] as const) {
      expect(bodyOf(23, BLANK, method)).not.toContain('■');
      expect(canonical(bodyOf(23, BLANK, method))).toBe(expectedBody(23, method));
    }
  });

  it('租賃標的只勾附屬設備的有無，租金只勾已填的每月付款日', () => {
    expect(bodyOf(2).match(/■/g)).toHaveLength(1);
    expect(bodyOf(2)).toContain('■有□無附屬設備');
    expect(bodyOf(4).match(/■/g)).toHaveLength(1);
    expect(bodyOf(4)).toContain('租金支付方式：□現金繳付□轉帳繳付');
  });
});

// 不得記載事項十點：每一點給一組不得出現在條文的樣式。和轉租契約書的反向測試相同的做法。
const PROHIBITED_PATTERNS: Record<number, RegExp[]> = {
  1: [/拋棄審閱期間/, /放棄審閱/, /不須審閱/],
  2: [/廣告[^。\n]*僅供參考/, /僅供參考/],
  3: [/不得申報/],
  4: [/不得遷入戶籍/, /不得設籍/],
  5: [/稅[^。\n]*增加[^。\n]*由承租人負擔/, /較出租前增加/],
  6: [/免除[^。\n]*瑕疵擔保/, /限制[^。\n]*瑕疵擔保/, /不負瑕疵擔保/],
  7: [/繳回[^。\n]*契約/],
  8: [/僅以電話/, /僅得以電話/],
  9: [/違反強制/],
  10: [/不得申請租金補貼/, /放棄[^。\n]*租金補貼/],
};

describe('住宅租賃契約 v7：不得記載事項', () => {
  it('十點都有檢查樣式，名稱和公告相同', () => {
    expect(LEASE_PROHIBITED_POINTS.map((p) => p.title)).toEqual(OFFICIAL_PROHIBITED_POINTS.map((p) => p.title));
    expect(Object.keys(PROHIBITED_PATTERNS).map(Number)).toEqual(OFFICIAL_PROHIBITED_POINTS.map((p) => p.point));
  });

  it.each(OFFICIAL_PROHIBITED_POINTS.map((p) => [p.point, p.title] as const))('不得記載第 %i 點：%s', (point) => {
    const variants: LeaseContractFields[] = [
      BLANK,
      FILLED,
      { ...FILLED, leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, earlyTermination: 'allowed', notarization: 'agreed', enforcement: 'agreed', enforcementItems: ['vacate', 'arrears', 'deposit'], restoreOnReturn: 'as_is' } },
      { ...FILLED, ...bindTemplate(['pet'], { template: LEASE_TEMPLATE_V7 }) },
    ];
    for (const fields of variants) for (const method of ['online', 'paper'] as const) {
      for (const pattern of PROHIBITED_PATTERNS[point]) expect(allText(fields, method)).not.toMatch(pattern);
    }
  });

  it('文件上不印「甲方」「乙方」與舊用詞', () => {
    const text = allText();
    for (const word of ['甲方', '乙方', '房東', '房客', '租客', '包租業']) expect(text).not.toContain(word);
  });
});

// 和轉租契約書共用的段落（shared.ts）：兩份公告的文字都要真的有這一段（只換稱謂）。不同的段落逐項登記，兩份公告都要真的有登記的原文。
const subleaseOfficial = canonical(
  readFileSync('docs/research/asset-mgmt-platform/legal-sources/sublease-notice-text.md', 'utf8')
    .split('\n')
    .filter((line) => !/^\s*\d+\s*$/.test(line))
    .join(''),
);
const leaseOfficial = canonical(OFFICIAL_RECORDED_POINTS.map((p) => p.body).join(''));
const asPoints = (text: string) => canonical(text.replace(/第([一二三四五六七八九十]+)條/g, '第$1點'));
const LEASE_TITLES = { lessor: '出租人', lessee: '承租人' };
const SUBLEASE_TITLES = { lessor: '包租業', lessee: '承租人' };

function sharedTexts(titles: shared.NoticeTitles): string[] {
  return [
    shared.residentialUseParagraph(titles),
    ...shared.repairParagraphs(titles),
    ...shared.renovationParagraphs(titles),
    ...shared.lesseeDutyParagraphs(titles),
    shared.partialLossParagraph(titles),
    shared.DEEMED_HANDOVER_PARAGRAPH,
    ...shared.lessorTerminationArrearsAndUse(titles),
    ...shared.lessorTerminationDamageAndRenovation(titles),
    ...shared.lesseeTerminationReasons(titles),
    shared.heirTerminationParagraph(titles),
    shared.leftoverCostParagraph(titles),
    ...shared.enforcementItems(titles),
  ];
}

describe('住宅租賃契約 v7：已停用的選用條款不印', () => {
  it('合約快照帶著提前解約違約金、禁止轉租、水電費分擔時，條文不含它們；其他選用條款照印', () => {
    const snapshots = bindTemplate(['early-exit', 'sublet', 'utilities', 'pet'], { template: LEASE_TEMPLATE_V7, library: OPTIONAL_CLAUSES }).clauses;
    expect(snapshots.map((c) => c.id)).toEqual(expect.arrayContaining([...RETIRED_FROM_V7]));
    const text = allText({ ...FILLED, clauses: snapshots });
    for (const id of RETIRED_FROM_V7) {
      const clause = snapshots.find((c) => c.id === id)!;
      expect(text).not.toContain(clause.title);
      expect(text).not.toContain(clause.body);
    }
    const pet = snapshots.find((c) => c.id === 'pet')!;
    expect(text).toContain(`${pet.title}：${pet.body}`);
  });
});

describe('和住宅轉租契約共用的寫法', () => {
  it('共用的段落在兩份公告都逐字存在，只換稱謂', () => {
    for (const text of sharedTexts(LEASE_TITLES)) expect(leaseOfficial, text).toContain(asPoints(text));
    for (const text of sharedTexts(SUBLEASE_TITLES)) expect(subleaseOfficial, text).toContain(asPoints(text));
  });

  it('共用的段落都印在租賃契約書 v7 裡', () => {
    const text = canonical(allText(BLANK));
    for (const t of sharedTexts(LEASE_TITLES)) expect(text, t).toContain(canonical(t));
  });

  it.each(LEASE_SUBLEASE_DIFFERENCES.map((d) => [d.lease, d.sublease, d] as const))('租賃%s／轉租%s 的不同之處兩份公告都查得到', (_l, _s, d) => {
    expect(leaseOfficial).toContain(canonical(d.leaseText));
    expect(subleaseOfficial).toContain(canonical(d.subleaseText));
    expect(leaseOfficial).not.toContain(canonical(d.subleaseText));
  });
});

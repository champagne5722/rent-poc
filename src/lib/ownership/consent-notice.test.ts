import { describe, expect, it } from 'vitest';
import {
  CONSENT_BASIS,
  CONSENT_CLOSING,
  CONSENT_NOTICE_TITLE_BELOW_THRESHOLD,
  CONSENT_SIGNER_NOT_ON_ROSTER_LINE,
  consentNoticeOfEvaluation,
  consentNoticeOfFacts,
  consentNoticeOfReason,
  consentNoticeOfReasons,
  consentNoticeSignerNotOnRoster,
  consentWhoOf,
  isCoOwnerConsentReason,
  type ConsentNotice,
} from './consent-notice';
import { CONSENT_STATUTE, CO_OWNER_CONSENT_NOT_MET_MESSAGE, evaluateConsent, type CoOwnerConsentFacts, type ConsentEvaluation } from './consent-threshold';
import { consentRows, type CaseShare } from './consent-threshold-cases';

// 共有人同意門檻的畫面訊息（MIL-226 畫面段）。文字組字是純函式，元件只排版。

function evaluation(shares: CaseShare[], signer = 1, covered: number[] = []): ConsentEvaluation {
  return evaluateConsent({ rows: consentRows(shares), signerRowNo: signer, coveredRowNos: covered });
}

function factsOf(shares: CaseShare[], signer = 1): CoOwnerConsentFacts {
  const rows = consentRows(shares);
  return { status: 'evaluated', ownershipType: shares.length === 1 ? 'sole' : 'common', signerRowNo: signer, signerRow: rows[signer - 1], evaluation: evaluateConsent({ rows, signerRowNo: signer, coveredRowNos: [] }) };
}

const allLines = (n: ConsentNotice): string[] => [n.title, ...n.basis, ...n.gaps, ...(n.who ? [n.who.lead, ...n.who.candidates] : []), ...(n.closing ? [n.closing] : [])];

describe('consentNoticeOfEvaluation：唯一的最小集合', () => {
  const notice = consentNoticeOfEvaluation(evaluation([[1, 2], [1, 2]]));

  it('寫依據、通過的兩個條件與民法第 820 條第 1 項', () => {
    expect(notice.basis[0]).toBe(CONSENT_BASIS);
    expect(notice.basis.join('')).toContain(CONSENT_STATUTE);
    expect(notice.basis.join('')).toContain('應有部分合計逾 1/2');
    expect(notice.basis.join('')).toContain('應有部分合計逾 2/3');
  });

  it('寫人數與應有部分的差距', () => {
    expect(notice.gaps).toContain('目前同意的共有人有 1 位，全部共有人有 2 位。');
    expect(notice.gaps).toContain('人數過半至少要 2 位，還差 1 位。');
    expect(notice.gaps).toContain('應有部分合計 1/2，剛好 1/2，必須逾 1/2。');
    expect(notice.gaps).toContain('只看應有部分時，要增加逾 1/6，才逾 2/3。');
  });

  it('需要誰同意：寫遮罩姓名，不列候選', () => {
    expect(notice.who).toEqual({ lead: '依最新核對的謄本，需要你與共有人○2同意。', candidates: [] });
  });

  it('最後一句請上傳共有人同意書', () => {
    expect(notice.closing).toBe(CONSENT_CLOSING);
    expect(CONSENT_CLOSING).toBe('取得同意後，請上傳共有人同意書。');
  });

  it('門檻已達到仍沒有通過（信託受託人還沒全體同意）：寫還必須取得誰的同意，不寫是信託，也不寫已達門檻；一般情形沒有這一句（#484）', () => {
    const missing = { rowNo: 2, holderMasked: '共有人○2', shareNum: 1, shareDen: 4 };
    const n = consentNoticeOfEvaluation({ ...evaluation([[3, 4], [1, 4]]), met: false, byRule: null, minimalMore: 1, candidates: [missing], minimalRows: [missing] });
    expect(n.gaps.at(-1)).toBe('除了人數與應有部分的條件，還必須取得下列共有人的同意。');
    expect(allLines(n).join('')).not.toMatch(/信託|已達門檻|平台另外要求/);
    // 公同共有 4 人有 3 人同意：全體同意是法律的要求，同一句話也成立
    const joint = consentNoticeOfEvaluation(evaluateConsent({ rows: consentRows([[1, 4], [1, 4], [1, 4], [1, 4]]), signerRowNo: 1, coveredRowNos: [2, 3], allRequired: true }));
    expect(joint.gaps.at(-1)).toBe('除了人數與應有部分的條件，還必須取得下列共有人的同意。');
    expect(allLines(joint).join('')).not.toMatch(/已達門檻|平台另外要求/);
    expect(notice.gaps.join('')).not.toContain('還必須取得');
  });

  it('標題是未達門檻', () => {
    expect(notice.title).toBe(CONSENT_NOTICE_TITLE_BELOW_THRESHOLD);
  });

  it('最小集合有兩位時，用頓號接在你的後面', () => {
    const e = evaluation([[1, 4], [1, 4], [1, 4], [1, 4]], 1);
    // 四人各 1/4：人數要 3 位，候選是其餘三位中任選兩位，有多種組合
    expect(consentWhoOf(e)?.candidates).toHaveLength(3);
    const three = evaluation([[1, 6], [1, 6], [4, 6]], 1);
    // 還要 1 位：只有 4/6 那一位能達標，唯一
    expect(consentWhoOf(three)).toEqual({ lead: '依最新核對的謄本，需要你與共有人○3同意。', candidates: [] });
  });
});

describe('consentNoticeOfEvaluation：多種組合', () => {
  const e = evaluation([[1, 3], [1, 3], [1, 3]]);
  const notice = consentNoticeOfEvaluation(e);

  it('寫「下列共有人當中再有 N 位同意」，並列出候選的遮罩姓名與應有部分', () => {
    expect(notice.who).toEqual({ lead: '下列共有人當中再有 1 位同意：', candidates: ['共有人○2（1/3）', '共有人○3（1/3）'] });
  });

  it('需要兩位時寫 2 位', () => {
    const four = consentNoticeOfEvaluation(evaluation([[1, 4], [1, 4], [1, 4], [1, 4]]));
    expect(four.who?.lead).toBe('下列共有人當中再有 2 位同意：');
    expect(four.who?.candidates).toEqual(['共有人○2（1/4）', '共有人○3（1/4）', '共有人○4（1/4）']);
  });
});

describe('consentNoticeOfEvaluation：用詞與揭露', () => {
  const notices = [
    consentNoticeOfEvaluation(evaluation([[1, 2], [1, 2]])),
    consentNoticeOfEvaluation(evaluation([[1, 3], [1, 3], [1, 3]])),
    consentNoticeOfEvaluation(evaluation([[1, 4], [1, 4], [1, 4], [1, 4]])),
    consentNoticeOfEvaluation(evaluation([[1, 5], [1, 5], [3, 5]])),
  ];

  it('不寫契約無效、租約無效，不提其他共有人有沒有使用平台，不提供聯絡方式', () => {
    for (const n of notices) {
      for (const line of allLines(n)) {
        expect(line).not.toMatch(/無效|租約|平台|加入|email|Email|電話|通知對方|聯絡/);
      }
    }
  });

  it('每一句 40 字以內（候選清單與標題除外）', () => {
    for (const n of notices) {
      for (const line of [...n.basis, ...n.gaps, ...(n.who ? [n.who.lead] : []), ...(n.closing ? [n.closing] : [])]) {
        expect(line.length, line).toBeLessThanOrEqual(40);
      }
    }
  });

  it('不用分號與破折號', () => {
    for (const n of notices) {
      for (const line of allLines(n)) expect(line).not.toMatch(/[；;—]/);
    }
  });
});

describe('consentNoticeSignerNotOnRoster：簽約人不在所有權部上', () => {
  const notice = consentNoticeSignerNotOnRoster();

  it('只放資料段的固定句子，沒有依據、候選與上傳同意書', () => {
    expect(notice.gaps).toEqual([CONSENT_SIGNER_NOT_ON_ROSTER_LINE]);
    expect(notice.basis).toEqual([]);
    expect(notice.who).toBeNull();
    expect(notice.closing).toBeNull();
    expect(notice.code).toBe('co_owner_consent_signer_not_on_roster');
  });

  it('不寫契約無效', () => {
    for (const line of allLines(notice)) expect(line).not.toMatch(/無效|租約/);
  });
});

describe('consentNoticeOfReason：從送簽原因組說明', () => {
  it('未達門檻帶結構化欄位：與直接組字相同', () => {
    const e = evaluation([[1, 2], [1, 2]]);
    expect(consentNoticeOfReason({ code: 'co_owner_consent_below_threshold', message: '句子', coOwnerConsent: e })).toEqual(consentNoticeOfEvaluation(e));
  });

  it('未達門檻沒有結構化欄位：退回原因的句子，不編造差距', () => {
    const notice = consentNoticeOfReason({ code: 'co_owner_consent_below_threshold', message: '原因的句子' });
    expect(notice?.gaps).toEqual(['原因的句子']);
    expect(notice?.who).toBeNull();
  });

  it('簽約人不在所有權部', () => {
    expect(consentNoticeOfReason({ code: 'co_owner_consent_signer_not_on_roster', message: '句子' })?.code).toBe('co_owner_consent_signer_not_on_roster');
  });

  it('其他原因回 null，也不算共有人同意的原因', () => {
    expect(consentNoticeOfReason({ code: 'duplicate_email', message: '重複' })).toBeNull();
    expect(isCoOwnerConsentReason({ code: 'duplicate_email' })).toBe(false);
    expect(isCoOwnerConsentReason({ code: 'co_owner_consent_below_threshold' })).toBe(true);
  });

  it('一組原因裡取第一則共有人同意的說明', () => {
    const e = evaluation([[1, 2], [1, 2]]);
    const notice = consentNoticeOfReasons([
      { code: 'duplicate_email', message: '重複' },
      { code: 'co_owner_consent_below_threshold', message: '句子', coOwnerConsent: e },
    ]);
    expect(notice?.code).toBe('co_owner_consent_below_threshold');
    expect(consentNoticeOfReasons([{ code: 'duplicate_email', message: '重複' }])).toBeNull();
    expect(consentNoticeOfReasons([])).toBeNull();
  });
});

describe('consentNoticeOfFacts：業者因為申請持有物件（MIL-210 後半資料段二）', () => {
  it('沒達標：只有固定句子，沒有差距、名單與上傳同意書的結尾', () => {
    const notice = consentNoticeOfFacts({ status: 'practice', met: false }, 'master_lease');
    expect(notice).toEqual({
      code: 'co_owner_consent_below_threshold',
      title: CONSENT_NOTICE_TITLE_BELOW_THRESHOLD,
      basis: [],
      gaps: [CO_OWNER_CONSENT_NOT_MET_MESSAGE],
      who: null,
      closing: null,
    });
  });

  it('達標、轉租：沒有說明', () => {
    expect(consentNoticeOfFacts({ status: 'practice', met: true }, 'master_lease')).toBeNull();
    expect(consentNoticeOfFacts({ status: 'practice', met: false }, 'sublease')).toBeNull();
  });
});

describe('consentNoticeOfFacts：合約詳情頁用的事實', () => {
  it('未達門檻的租賃、包租、委託管理：有說明', () => {
    for (const type of ['lease', 'master_lease', 'management']) {
      expect(consentNoticeOfFacts(factsOf([[1, 2], [1, 2]]), type)?.code).toBe('co_owner_consent_below_threshold');
    }
  });

  it('已達門檻：沒有說明', () => {
    expect(consentNoticeOfFacts(factsOf([[3, 4], [1, 8], [1, 8]]), 'lease')).toBeNull();
  });

  it('單獨所有：沒有任何共有的文字', () => {
    expect(consentNoticeOfFacts(factsOf([[1, 1]]), 'lease')).toBeNull();
  });

  it('轉租：不檢查，沒有說明', () => {
    expect(consentNoticeOfFacts(factsOf([[1, 2], [1, 2]]), 'sublease')).toBeNull();
  });

  it('簽約人不在所有權部：有固定句子', () => {
    expect(consentNoticeOfFacts({ status: 'signer_not_on_roster' }, 'lease')?.code).toBe('co_owner_consent_signer_not_on_roster');
  });

  it('沒有所有權部、不適用、沒有事實：沒有說明', () => {
    expect(consentNoticeOfFacts({ status: 'no_roster' }, 'lease')).toBeNull();
    expect(consentNoticeOfFacts({ status: 'not_applicable' }, 'lease')).toBeNull();
    expect(consentNoticeOfFacts(undefined, 'lease')).toBeNull();
  });
});

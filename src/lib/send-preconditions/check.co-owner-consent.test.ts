import { describe, expect, it } from 'vitest';
import { CONSENT_STATUTE, coOwnerConsentFactsOf, evaluateConsent, type CoOwnerConsentFacts } from '../ownership/consent-threshold';
import { consentRows, type CaseShare } from '../ownership/consent-threshold-cases';
import type { RoutingFacts } from '../signature-routing';
import { checkSendPreconditions, type SendPreconditionFacts } from './check';

// 送簽前提的共有人同意門檻（MIL-226，民法第 820 條第 1 項）。純函式：事實由 loadCoOwnerConsentFacts 載入。

const LEASE: RoutingFacts = { documentType: 'lease', caseKind: 'lease', businessType: 'self_managed', brokerMediated: false };
const AT = '2026-11-29T12:00:00+08:00';

function evaluated(shares: CaseShare[], signer: number, covered: number[] = []): CoOwnerConsentFacts {
  const rows = consentRows(shares);
  return { status: 'evaluated', ownershipType: shares.length === 1 ? 'sole' : 'common', signerRowNo: signer, signerRow: rows[signer - 1], evaluation: evaluateConsent({ rows, signerRowNo: signer, coveredRowNos: covered }) };
}

function facts(coOwnerConsent: CoOwnerConsentFacts | undefined, routing: RoutingFacts = LEASE): SendPreconditionFacts {
  return { routing, at: AT, entities: {}, registryAvailable: true, signers: [], ...(coOwnerConsent ? { coOwnerConsent } : {}) };
}

const codes = (f: SendPreconditionFacts) => checkSendPreconditions(f).reasons.map((r) => r.code);

describe('checkSendPreconditions：共有人的同意門檻', () => {
  it('沒有傳事實：不檢查', () => {
    expect(codes(facts(undefined))).toEqual([]);
  });

  it('各 1/2 兩人，王先生一個人出面：擋下，原因寫條號、差距與弟弟那一列的遮罩姓名', () => {
    const result = checkSendPreconditions(facts(evaluated([[1, 2], [1, 2]], 1)));
    expect(result.ok).toBe(false);
    expect(result.reasons.map((r) => r.code)).toEqual(['co_owner_consent_below_threshold']);
    const [reason] = result.reasons;
    expect(reason.message).toContain(CONSENT_STATUTE);
    expect(reason.message).toContain('人數還差 1 位。');
    expect(reason.message).toContain('需要你與共有人○2（1/2）同意。');
    expect(reason.message).not.toMatch(/無效|租約/);
    expect(reason.coOwnerConsent).toMatchObject({ met: false, countGap: 1, minimalMore: 1 });
  });

  it('各 1/3 三人，一人出面：擋下，列候選', () => {
    const [reason] = checkSendPreconditions(facts(evaluated([[1, 3], [1, 3], [1, 3]], 1))).reasons;
    expect(reason.code).toBe('co_owner_consent_below_threshold');
    expect(reason.message).toContain('人選在下列之中：共有人○2（1/3）、共有人○3（1/3）');
  });

  it('逾三分之二的一人出面：通過，沒有任何原因', () => {
    expect(codes(facts(evaluated([[3, 4], [1, 8], [1, 8]], 1)))).toEqual([]);
  });

  it('單獨所有：通過，沒有任何提示', () => {
    expect(checkSendPreconditions(facts(evaluated([[1, 1]], 1)))).toEqual({ ok: true, reasons: [], notices: [] });
  });

  it('同意書涵蓋的列讓門檻達標（MIL-227 的接點）：通過', () => {
    expect(codes(facts(evaluated([[1, 2], [1, 2]], 1, [2])))).toEqual([]);
  });

  it('出面簽約人不在最新所有權部：擋下，固定的句子，不提任何其他共有人', () => {
    const result = checkSendPreconditions(facts({ status: 'signer_not_on_roster' }));
    expect(result.reasons.map((r) => r.code)).toEqual(['co_owner_consent_signer_not_on_roster']);
    expect(result.reasons[0]).not.toHaveProperty('coOwnerConsent');
    // 固定句子：同樣的事實得到逐字相同的結果
    expect(JSON.stringify(checkSendPreconditions(facts({ status: 'signer_not_on_roster' })))).toBe(JSON.stringify(result));
  });

  it('沒有所有權部的舊物件與呼叫者不是已核對的所有權人：不擋', () => {
    expect(codes(facts({ status: 'no_roster' }))).toEqual([]);
    expect(codes(facts({ status: 'not_applicable' }))).toEqual([]);
  });

  it('包租與委託管理用同一個前提', () => {
    const below = evaluated([[1, 2], [1, 2]], 1);
    expect(codes(facts(below, { documentType: 'lease', caseKind: 'master_lease', brokerMediated: false }))).toContain('co_owner_consent_below_threshold');
    expect(codes(facts(below, { documentType: 'management', caseKind: 'management', brokerMediated: false } as RoutingFacts))).toContain('co_owner_consent_below_threshold');
  });

  it('轉租不檢查：事實傳了也忽略', () => {
    const below = evaluated([[1, 2], [1, 2]], 1);
    expect(codes(facts(below, { documentType: 'lease', caseKind: 'sublease', brokerMediated: false }))).not.toContain('co_owner_consent_below_threshold');
    expect(codes(facts({ status: 'signer_not_on_roster' }, { documentType: 'lease', caseKind: 'sublease', brokerMediated: false }))).not.toContain('co_owner_consent_signer_not_on_roster');
  });

  it('其他共有人在不在平台上不是輸入：資料庫回傳的同一份所有權部得到同一份原因', () => {
    const raw = {
      status: 'evaluated' as const,
      ownership_type: 'common' as const,
      signer_row_no: 1,
      signer_row: { row_no: 1, holder_masked: '共有人○1', share_num: 1, share_den: 2 },
      met: false,
      by_rule: null,
      agreed_count: 1,
      total: 2,
      required_count: 2,
      agreed_share: { num: '1', den: '2' },
      share_over_half: false,
      share_over_two_thirds: false,
      count_gap: 1,
      share_gap_to_half: { num: '0', den: '1' },
      share_gap_to_two_thirds: { num: '1', den: '6' },
      minimal_more: 1,
      candidates: [{ row_no: 2, holder_masked: '共有人○2', share_num: 1, share_den: 2 }],
      minimal_rows: [{ row_no: 2, holder_masked: '共有人○2', share_num: 1, share_den: 2 }],
    };
    const fromDb = checkSendPreconditions(facts(coOwnerConsentFactsOf(raw)));
    const fromPure = checkSendPreconditions(facts(evaluated([[1, 2], [1, 2]], 1)));
    expect(fromDb).toEqual(fromPure);
  });
});

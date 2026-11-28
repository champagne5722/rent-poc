import type { OwnershipConflictView, OwnershipRosterReview } from '@/lib/types';

// 個案畫面的測試資料（MIL-225 畫面段二）。只給測試用。

export const ITEM_ID = '01JITEM000000000000000001';

export function conflictView(over: Partial<OwnershipConflictView> = {}): OwnershipConflictView {
  return {
    id: '01JCONFLICT0000000000000001',
    itemId: ITEM_ID,
    status: 'open',
    createdAt: '2026-11-26T01:00:00.000Z',
    decision: null,
    decisionBasis: null,
    decisionReason: null,
    affectedCaseCount: null,
    decidedBy: null,
    decidedAt: null,
    claimedKey: { cityCode: 'F', townCode: '18', sectionCode: '0001', buildingNo: '00001', subNo: '000' },
    later: { orgId: 'ORG-LATER', orgName: '陳家', nodeId: 'N-LATER', submissionId: 'S-LATER', holderMasked: '陳○生', verifiedAt: null, acquiredAt: null },
    earlier: {
      orgId: 'ORG-EARLIER',
      orgName: '王家',
      nodeId: 'N-EARLIER',
      submissionId: 'S-EARLIER',
      holderMasked: '王○明',
      verifiedAt: '2026-11-20T02:00:00.000Z',
      acquiredAt: '2026-11-19T00:00:00.000Z',
    },
    contacts: [],
    openReason: 'change_ambiguous',
    earlierLiveCount: 2,
    unlinkedLiveCount: 1,
    existingRoster: {
      printedOn: '2026-11-20',
      ownershipType: 'common',
      rows: [
        { rowNo: 1, registrationSeq: '0001', holderMasked: '王○明', shareNum: 1, shareDen: 2, sharePresumed: false, link: 'live' },
        { rowNo: 2, registrationSeq: '0002', holderMasked: '王○華', shareNum: 1, shareDen: 4, sharePresumed: false, link: 'lapsed' },
        { rowNo: 3, registrationSeq: '0003', holderMasked: '王○芳', shareNum: 1, shareDen: 4, sharePresumed: false, link: null },
      ],
    },
    ...over,
  };
}

const row = (n: number, seq: string, holder: string, num: number, den: number, applicant: boolean): OwnershipRosterReview['rows'][number] => ({
  row_no: n,
  registration_seq: seq,
  holder_masked: holder,
  share_num: num,
  share_den: den,
  share_presumed: false,
  is_applicant: applicant,
  registered_on: null,
  cause_occurred_on: null,
  registration_reason: null,
  registration_reason_other: null,
});

/** 後來的一方的草稿：第 1 列相同，第 2 列換成申請人，第 3 列不同。 */
export const draftRoster: OwnershipRosterReview = {
  status: 'draft',
  ownership_type: 'common',
  printed_on: '2026-11-25',
  rows: [row(1, '0001', '王○明', 1, 2, false), row(2, '0002', '陳○生', 1, 4, true), row(3, '0003', '王○芳', 1, 3, false)],
};

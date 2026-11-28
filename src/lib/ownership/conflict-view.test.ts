import { describe, expect, it } from 'vitest';
import { OPEN_REASONS } from './conflict-decision';
import { CONFLICT_OPEN_REASON_MESSAGES } from './messages';
import { comparisonSummary, compareRosters, earlierLiveSummary, linkLabel, openReasonText, recordedByText, rowDiffText } from './conflict-view';

// 審核台個案畫面的顯示規則（MIL-225 畫面段二）。

const existingRows = [
  { holderMasked: '王○明', registrationSeq: '0001', shareNum: 1, shareDen: 2 },
  { holderMasked: '王○華', registrationSeq: '0002', shareNum: 1, shareDen: 2 },
];
const draftRow = (holder: string, seq: string | null, num: number, den: number, applicant = false) => ({
  row_no: 1,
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

describe('開個案的原因', () => {
  it('六個值各有一句說明，每句 40 字以內', () => {
    expect(Object.keys(CONFLICT_OPEN_REASON_MESSAGES).sort()).toEqual([...OPEN_REASONS].sort());
    for (const reason of OPEN_REASONS) {
      const text = openReasonText(reason);
      expect(text).toBe(CONFLICT_OPEN_REASON_MESSAGES[reason]);
      expect(text.length).toBeLessThanOrEqual(40);
    }
  });

  it('六句說明互不相同', () => {
    expect(new Set(OPEN_REASONS.map(openReasonText)).size).toBe(6);
  });

  it('空值顯示「未記錄」', () => {
    expect(openReasonText(null)).toBe('未記錄');
    expect(openReasonText(undefined)).toBe('未記錄');
  });
});

describe('先前一方的節點數', () => {
  it('寫出有效的登錄數與沒有對應的數量', () => {
    expect(earlierLiveSummary({ earlierLiveCount: 2, unlinkedLiveCount: 1 })).toBe('先前的一方還有 2 個有效的登錄，其中 1 個在所有權部上沒有對應。');
    expect(earlierLiveSummary({ earlierLiveCount: 1, unlinkedLiveCount: 0 })).toContain('其中 0 個');
  });
});

describe('對應狀態的文字', () => {
  it('三種狀態各一句文字', () => {
    expect(linkLabel('live')).toBe('有活的對應');
    expect(linkLabel('lapsed')).toBe('對應已失效');
    expect(linkLabel(null)).toBe('沒有對應');
  });
});

describe('兩份所有權部逐列比較', () => {
  it('完全相同：沒有差異，應有部分用交叉相乘比較（2/4 等於 1/2）', () => {
    const c = compareRosters(
      { ownershipType: 'common', rows: existingRows },
      { ownership_type: 'common', rows: [draftRow('王○明', '0001', 2, 4), draftRow('王○華', '0002', 1, 2)] },
    );
    expect(c.differingCount).toBe(0);
    expect(c.existing).toEqual(['same', 'same']);
    expect(c.draft).toEqual(['same', 'same']);
    expect(comparisonSummary(c)).toBe('兩份所有權部的內容相同。');
  });

  it('不同的列兩邊各自標出，沒有差異的列不標', () => {
    const c = compareRosters(
      { ownershipType: 'common', rows: existingRows },
      { ownership_type: 'common', rows: [draftRow('王○明', '0001', 1, 2), draftRow('陳○生', '0002', 1, 2, true)] },
    );
    expect(c.existing).toEqual(['same', 'different']);
    expect(c.draft).toEqual(['same', 'different']);
    expect(c.differingCount).toBe(1);
    expect(comparisonSummary(c)).toBe('兩份所有權部有 1 列不同。');
  });

  it('登記次序與應有部分不同也算不同', () => {
    const c = compareRosters(
      { ownershipType: 'common', rows: existingRows },
      { ownership_type: 'common', rows: [draftRow('王○明', '0009', 1, 2), draftRow('王○華', '0002', 1, 3)] },
    );
    expect(c.differingCount).toBe(2);
  });

  it('列數不同：多出的位置算不同，文字寫明另一邊沒有這一列', () => {
    const c = compareRosters({ ownershipType: 'common', rows: existingRows }, { ownership_type: 'common', rows: [draftRow('王○明', '0001', 1, 2)] });
    expect(c.existing).toEqual(['same', 'missing']);
    expect(c.draft).toEqual(['same']);
    expect(c.differingCount).toBe(1);
    expect(rowDiffText('missing', '草稿')).toBe('草稿沒有這一列');
  });

  it('共有的類型不同要寫在總結裡', () => {
    const c = compareRosters(
      { ownershipType: 'common', rows: existingRows },
      { ownership_type: 'joint', rows: [draftRow('王○明', '0001', 1, 2), draftRow('王○華', '0002', 1, 2)] },
    );
    expect(c.typeDiffers).toBe(true);
    expect(comparisonSummary(c)).toBe('兩份所有權部共有的類型不同。');
  });

  it('標示文字：相同沒有文字，不同寫出對方是哪一份', () => {
    expect(rowDiffText('same', '既有')).toBe('');
    expect(rowDiffText('different', '既有')).toBe('與既有不同');
    expect(rowDiffText('different', '草稿')).toBe('與草稿不同');
  });
});

describe('記錄的人', () => {
  it('編號只顯示末碼，名稱照原樣，沒有值是破折號', () => {
    expect(recordedByText('01HZX3Q8Z2K4M6N8P0R2S4T6V8')).toBe('S4T6V8');
    expect(recordedByText('營運者甲')).toBe('營運者甲');
    expect(recordedByText('')).toBe('—');
    expect(recordedByText(null)).toBe('—');
  });
});

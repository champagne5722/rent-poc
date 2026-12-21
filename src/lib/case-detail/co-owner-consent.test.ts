import { describe, expect, it } from 'vitest';
import type { CoOwnerConsentView, PropertyOwnershipRoster } from '../types';
import { CO_OWNER_GAP_TEXT, coOwnerGapOf, coOwnerRowsOf, ownerCaseConsentMode, uploadErrorsOf } from './co-owner-consent';

// 案件詳情的共有人同意（#1052）：沒完成的三種原因、屋主端每位共有人一列、哪些案件顯示這一區。純函式，沒有 I/O。

const roster = (rows: Array<Partial<PropertyOwnershipRoster['rows'][number]> & { row_no: number }>): Pick<PropertyOwnershipRoster, 'rows'> => ({
  rows: rows.map((r) => ({ registration_seq: null, holder_masked: `王○${r.row_no}`, share_num: 1, share_den: rows.length, share_presumed: false, is_mine: false, ...r })) as PropertyOwnershipRoster['rows'],
});

const consent = (over: Partial<CoOwnerConsentView> & { seq: number }): CoOwnerConsentView => ({
  id: `C${over.seq}`,
  kind: 'consent_letter',
  status: 'pending_review',
  covered_row_nos: [],
  file_name: 'a.pdf',
  content_type: 'application/pdf',
  byte_size: 1,
  uploaded_at: '2026-12-01T00:00:00.000Z',
  reject_reason: null,
  ended_reason: null,
  resolved_at: null,
  period_start: null,
  period_end: null,
  ...over,
});

describe('coOwnerGapOf：沒完成的原因分開，分不出時不斷定', () => {
  it('完成時沒有原因', () => {
    expect(coOwnerGapOf(true, 'evaluated')).toBeNull();
  });
  it('屋主端的摘要是 evaluated 而且沒達標：才斷定還缺共有人同意', () => {
    expect(coOwnerGapOf(false, 'evaluated')).toBe('consent_missing');
  });
  it('沒有摘要（業者端、唯讀成員、屋主在業者主辦的案件）：false 分不出原因，寫成原因不明，不斷定缺同意', () => {
    expect(coOwnerGapOf(false, null)).toBe('unclear');
    expect(coOwnerGapOf(false, 'not_applicable')).toBe('unclear');
    expect(CO_OWNER_GAP_TEXT.unclear).toBe('共有人同意還沒完成。可能還缺共有人同意，或出面的屋主不在最新的所有權部上。');
  });
  it('出面的屋主不在最新的所有權部上：和缺同意分開，優先於缺同意', () => {
    expect(coOwnerGapOf(false, 'signer_not_on_roster')).toBe('signer_not_on_roster');
  });
  it('沒有答案（來源申請已經無效）：不當成還缺同意', () => {
    expect(coOwnerGapOf(null, null)).toBe('source_invalid');
  });
  it('四種原因的文字各不相同，只有缺同意那一種叫人取得共有人的同意', () => {
    const texts = Object.values(CO_OWNER_GAP_TEXT);
    expect(new Set(texts).size).toBe(4);
    expect(CO_OWNER_GAP_TEXT.consent_missing).toContain('共有人同意');
    for (const other of [CO_OWNER_GAP_TEXT.signer_not_on_roster, CO_OWNER_GAP_TEXT.source_invalid, CO_OWNER_GAP_TEXT.unclear]) expect(other).not.toMatch(/簽名|上傳同意書/);
    expect(CO_OWNER_GAP_TEXT.signer_not_on_roster).toContain('所有權部');
    expect(CO_OWNER_GAP_TEXT.source_invalid).toContain('來源申請');
  });
});

describe('coOwnerRowsOf：每位共有人一列，只有遮罩姓名', () => {
  it('每一列寫遮罩姓名與應有部分；簽約人自己標「你」，沒有同意書的列是尚未取得同意', () => {
    const rows = coOwnerRowsOf(roster([{ row_no: 1, is_mine: true }, { row_no: 2 }, { row_no: 3 }]), []);
    expect(rows.map((r) => [r.rowNo, r.holder, r.share, r.status])).toEqual([
      [1, '王○1', '1/3', 'self'],
      [2, '王○2', '1/3', 'none'],
      [3, '王○3', '1/3', 'none'],
    ]);
    expect(rows[0].label).toContain('你');
    expect(rows[1].label).toBe('尚未取得同意');
  });

  it('同意書涵蓋的列：待核對、已通過、退回與原因、失效與原因各自顯示在涵蓋的列上', () => {
    const rows = coOwnerRowsOf(roster([{ row_no: 1, is_mine: true }, { row_no: 2 }, { row_no: 3 }, { row_no: 4 }, { row_no: 5 }]), [
      consent({ seq: 1, status: 'verified', covered_row_nos: [2] }),
      consent({ seq: 2, status: 'pending_review', covered_row_nos: [3] }),
      consent({ seq: 3, status: 'rejected', reject_reason: 'unreadable', covered_row_nos: [4] }),
      consent({ seq: 4, status: 'ended', ended_reason: 'lease_consent_withdrawn', covered_row_nos: [5] }),
    ]);
    const byNo = Object.fromEntries(rows.map((r) => [r.rowNo, r]));
    expect([byNo[2].status, byNo[2].label]).toEqual(['verified', '已通過']);
    expect([byNo[3].status, byNo[3].label]).toEqual(['pending_review', '待核對']);
    expect([byNo[4].status, byNo[4].label, byNo[4].detail]).toEqual(['rejected', '已退回', '退回原因：無法辨識。']);
    expect([byNo[5].status, byNo[5].label, byNo[5].detail]).toEqual(['ended', '已失效', '失效原因：共有人撤回出租同意。']);
  });

  it('同一列有多份同意書時，通過優先於待核對，待核對優先於退回；已撤下的不算', () => {
    const rows = coOwnerRowsOf(roster([{ row_no: 1, is_mine: true }, { row_no: 2 }, { row_no: 3 }]), [
      consent({ seq: 1, status: 'rejected', reject_reason: 'unreadable', covered_row_nos: [2, 3] }),
      consent({ seq: 2, status: 'pending_review', covered_row_nos: [2] }),
      consent({ seq: 3, status: 'verified', covered_row_nos: [2] }),
      consent({ seq: 4, status: 'withdrawn', covered_row_nos: [3] }),
    ]);
    expect(rows.find((r) => r.rowNo === 2)!.status).toBe('verified');
    expect(rows.find((r) => r.rowNo === 3)!.status).toBe('rejected');
  });

  it('沒有任何聯絡資料的欄位：列只有列號、遮罩姓名、應有部分、狀態與原因', () => {
    const [row] = coOwnerRowsOf(roster([{ row_no: 2 }]), []);
    expect(Object.keys(row).sort()).toEqual(['detail', 'holder', 'label', 'rowNo', 'share', 'status']);
  });
});

describe('ownerCaseConsentMode：哪些案件顯示這一區', () => {
  const base = { caseKind: 'lease', hasContract: true };
  it('屋主主辦、標的有多位所有權人：屋主處理', () => {
    expect(ownerCaseConsentMode({ ...base, summaryStatus: 'evaluated', total: 3 })).toBe('manage');
  });
  it('單獨所有（只有一列）與沒有所有權部：不顯示', () => {
    expect(ownerCaseConsentMode({ ...base, summaryStatus: 'evaluated', total: 1 })).toBeNull();
    expect(ownerCaseConsentMode({ ...base, summaryStatus: 'no_roster' })).toBeNull();
  });
  it('出面的屋主不在最新的所有權部上：屋主處理，畫面寫原因', () => {
    expect(ownerCaseConsentMode({ ...base, summaryStatus: 'signer_not_on_roster' })).toBe('manage');
  });
  it('業者主辦（不是所有權人）：只顯示狀態', () => {
    expect(ownerCaseConsentMode({ ...base, summaryStatus: 'not_applicable' })).toBe('status');
  });
  it('租賃以外的案件（包租、委託管理、轉租）沒有案件自己的同意書：只顯示狀態', () => {
    expect(ownerCaseConsentMode({ caseKind: 'master_lease', hasContract: true, summaryStatus: 'not_applicable' })).toBe('status');
  });
  it('屋主主辦但案件還沒有合約：沒有可上傳的對象，只顯示狀態', () => {
    expect(ownerCaseConsentMode({ caseKind: 'lease', hasContract: false, summaryStatus: null })).toBe('status');
  });
});

describe('uploadErrorsOf：內容未完成時不得送出，錯誤各屬於一個欄位', () => {
  const MAX = 10 * 1024 * 1024;
  it('沒選檔案、沒選共有人：兩個欄位各一個錯誤', () => {
    const errors = uploadErrorsOf({ file: undefined, covered: [] }, MAX);
    expect(errors.file).toContain('請選擇同意書檔案');
    expect(errors.covered).toBe('請選這份文件涵蓋的共有人。');
  });
  it('檔案類型不對與過大：寫在檔案欄位', () => {
    expect(uploadErrorsOf({ file: { name: 'a.docx', size: 1 }, covered: [2] }, MAX)).toEqual({ file: '同意書必須是 PDF、PNG 或 JPEG。請換一個檔案。' });
    expect(uploadErrorsOf({ file: { name: 'a.pdf', size: MAX + 1 }, covered: [2] }, MAX).file).toContain('不得超過');
  });
  it('內容齊全：沒有錯誤', () => {
    expect(uploadErrorsOf({ file: { name: 'a.pdf', size: 10 }, covered: [2] }, MAX)).toEqual({});
  });
});

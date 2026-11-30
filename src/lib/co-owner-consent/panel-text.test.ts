import { describe, expect, it } from 'vitest';
import type { CoOwnerConsentSummary, CoOwnerConsentView } from '../types';
import {
  coverOptions,
  coveredRowsPayload,
  consentRowView,
  fileProblemText,
  notCountedNote,
  panelVisible,
  panelVisibleFor,
  REQUEST_NOT_OPEN_TEXT,
  REQUEST_PANEL_INTRO,
  parseConsentList,
  parseRoster,
  ruleLines,
  summaryHeadline,
  summaryItems,
  templateDownload,
  uploadFailure,
  withdrawFailureText,
} from './panel-text';
import { CONSENT_FILE_MAX_BYTES, COVERED_ROWS_MESSAGES } from './rules';

// 屋主端共有人同意書面板的文字與規則（MIL-227 畫面段乙）。純函式。

const MAX = CONSENT_FILE_MAX_BYTES;

const evaluated = (over: Partial<CoOwnerConsentSummary> = {}): CoOwnerConsentSummary => ({
  status: 'evaluated',
  verified_count: 1,
  agreed_count: 2,
  total: 3,
  required_count: 2,
  agreed_share: { num: '2', den: '3' },
  met: true,
  share_over_half: true,
  share_over_two_thirds: false,
  ...over,
});

const consent = (over: Partial<CoOwnerConsentView> = {}): CoOwnerConsentView => ({
  id: 'C1',
  seq: 1,
  kind: 'consent_letter',
  status: 'pending_review',
  covered_row_nos: [2],
  file_name: '同意書.pdf',
  content_type: 'application/pdf',
  byte_size: 100,
  uploaded_at: '2026-11-20T01:00:00.000Z',
  reject_reason: null,
  ended_reason: null,
  resolved_at: null,
  period_start: null,
  period_end: null,
  ...over,
});

describe('panelVisible：顯示條件', () => {
  it('已評估而且共有人多於一位才顯示', () => {
    expect(panelVisible(evaluated())).toBe(true);
    expect(panelVisible(evaluated({ total: 2 }))).toBe(true);
  });

  it('單獨所有（total 是 1）隱藏', () => {
    expect(panelVisible(evaluated({ total: 1 }))).toBe(false);
  });

  it('不是 evaluated 隱藏：不適用、沒有所有權部、簽約人不在所有權部、業者持有', () => {
    for (const status of ['not_applicable', 'no_roster', 'signer_not_on_roster', 'practice'] as const) {
      expect(panelVisible({ status } as CoOwnerConsentSummary)).toBe(false);
    }
    expect(panelVisible(undefined)).toBe(false);
  });
});

describe('summaryItems：人數與應有部分合計', () => {
  it('六項：已核對、同意、全部、至少要、合計、是否達標，沒有姓名與列號', () => {
    const items = summaryItems(evaluated());
    expect(items?.map((i) => [i.label, i.value])).toEqual([
      ['已核對的共有人', '1 位'],
      ['同意的人數（含你）', '2 位'],
      ['全部共有人', '3 位'],
      ['人數至少要', '2 位'],
      ['應有部分合計', '2/3'],
      ['是否達標', '已達標'],
    ]);
  });

  it('未達標與分母是 1 的分數', () => {
    const items = summaryItems(evaluated({ met: false, agreed_share: { num: '1', den: '1' } }));
    expect(items?.find((i) => i.key === 'met')?.value).toBe('尚未達標');
    expect(items?.find((i) => i.key === 'share')?.value).toBe('1');
  });

  it('不是 evaluated 或欄位缺少回 null', () => {
    expect(summaryItems({ status: 'no_roster' })).toBeNull();
    expect(summaryItems({ status: 'evaluated' })).toBeNull();
  });

  it('標題句與規則文字沿用說明元件的常數', () => {
    expect(summaryHeadline(true)).toBe('共有人的同意已達門檻');
    expect(summaryHeadline(false)).toBe('共有人的同意還沒達門檻');
    expect(ruleLines()).toHaveLength(3);
    expect(ruleLines().join('')).toContain('逾 2/3');
  });

  it('每句 40 字以內', () => {
    for (const line of [...ruleLines().flatMap((l) => l.split('。')), summaryHeadline(true)]) expect(line.length).toBeLessThanOrEqual(40);
  });
});

describe('notCountedNote：已通過但目前不計入', () => {
  it('已通過的同意書涵蓋的人數比計入的多時說明', () => {
    const note = notCountedNote(evaluated({ verified_count: 1 }), [consent({ status: 'verified', covered_row_nos: [2, 3] })]);
    expect(note).toBe('已通過的同意書涵蓋 2 位，目前計入 1 位。所有權部換新後對不上的共有人不計入。');
  });

  it('人數相同、沒有已通過的同意書時沒有說明', () => {
    expect(notCountedNote(evaluated({ verified_count: 2 }), [consent({ status: 'verified', covered_row_nos: [2, 3] })])).toBeNull();
    expect(notCountedNote(evaluated({ verified_count: 0 }), [consent()])).toBeNull();
  });
});

describe('fileProblemText：檔案欄位', () => {
  it('沒選檔案、副檔名不對、太大', () => {
    expect(fileProblemText(undefined, MAX)).toContain('請勿上傳身分證影本');
    expect(fileProblemText({ name: '同意書.docx', size: 10 }, MAX)).toBe('同意書必須是 PDF、PNG 或 JPEG。請換一個檔案。');
    expect(fileProblemText({ name: '同意書.pdf', size: MAX + 1 }, MAX)).toBe('檔案不得超過 10 MB。請換一個較小的檔案。');
  });

  it('PDF、PNG、JPG、JPEG 通過，大小上限用 API 回的值', () => {
    for (const name of ['a.pdf', 'a.PNG', 'a.jpg', 'a.jpeg']) expect(fileProblemText({ name, size: 1 }, MAX)).toBeNull();
    expect(fileProblemText({ name: 'a.pdf', size: 3 * 1024 * 1024 }, 2 * 1024 * 1024)).toBe('檔案不得超過 2 MB。請換一個較小的檔案。');
  });
});

describe('涵蓋的共有人', () => {
  const roster = {
    rows: [
      { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 3, share_presumed: false, is_mine: true },
      { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 3, share_presumed: false, is_mine: false },
      { row_no: 3, registration_seq: null, holder_masked: '王○美', share_num: 1, share_den: 3, share_presumed: true, is_mine: false },
    ],
  } as Parameters<typeof coverOptions>[0];

  it('排除自己那一列，顯示遮罩姓名與應有部分，推定均等會註明', () => {
    expect(coverOptions(roster)).toEqual([
      { value: 2, label: '王○華（應有部分 1/3）' },
      { value: 3, label: '王○美（應有部分 1/3，平台推定均等）' },
    ]);
  });

  it('covered_rows 帶列號與遮罩姓名，依列號排序，名單沒有的列號略過', () => {
    expect(JSON.parse(coveredRowsPayload([3, 2, 9], roster))).toEqual([
      { row_no: 2, holder_masked: '王○華' },
      { row_no: 3, holder_masked: '王○美' },
    ]);
  });
});

describe('uploadFailure：錯誤碼對應固定文字', () => {
  it('所有權部換新（name_mismatch）：固定說明、對到涵蓋欄位、要重讀名單', () => {
    expect(uploadFailure(400, 'name_mismatch', MAX)).toEqual({ text: COVERED_ROWS_MESSAGES.name_mismatch, field: 'covered', rereadRoster: true, reloadList: false });
  });

  it('其他涵蓋列的問題：固定文字，不重讀名單', () => {
    for (const code of ['malformed', 'none_selected', 'duplicate_row', 'signer_row'] as const) {
      expect(uploadFailure(400, code, MAX)).toMatchObject({ text: COVERED_ROWS_MESSAGES[code], field: 'covered', rereadRoster: false });
    }
  });

  it('檔案的三種錯誤對到檔案欄位', () => {
    expect(uploadFailure(400, 'file_empty', MAX)).toMatchObject({ field: 'file' });
    expect(uploadFailure(400, 'file_too_large', MAX).text).toContain('10 MB');
    expect(uploadFailure(400, 'file_bad_type', MAX).text).toBe('同意書必須是 PDF、PNG 或 JPEG。請換一個檔案。');
  });

  it('409 與 403 的狀態：待核對、已送簽、所有權人、沒有所有權部、簽約人不在名單、沒同意告知', () => {
    expect(uploadFailure(409, 'pending_exists', MAX)).toMatchObject({ text: '已有一份待核對的同意書。請先撤下，再重新上傳。', reloadList: true });
    expect(uploadFailure(409, 'not_draft', MAX)).toMatchObject({ text: '合約已送簽，不能再上傳同意書。', reloadList: true });
    expect(uploadFailure(409, 'not_owner', MAX).text).toContain('所有權還沒通過核對');
    expect(uploadFailure(409, 'no_roster', MAX).text).toContain('沒有所有權部');
    expect(uploadFailure(409, 'signer_not_on_roster', MAX).text).toContain('找不到你的那一列');
    expect(uploadFailure(403, 'consent_required', MAX)).toMatchObject({ text: '請先閱讀並同意個資告知。', reloadList: true });
  });

  it('不認得的狀態與網路錯誤用同一句固定文字，不顯示伺服端的訊息', () => {
    expect(uploadFailure(500, undefined, MAX).text).toBe('上傳失敗。請檢查連線後再試一次。');
    expect(uploadFailure(0, undefined, MAX).text).toBe('上傳失敗。請檢查連線後再試一次。');
    expect(uploadFailure(409, '不認得的碼', MAX).text).toBe('上傳失敗。請檢查連線後再試一次。');
  });

  it('撤下的錯誤', () => {
    expect(withdrawFailureText(409, 'not_pending')).toBe('這份同意書已經不在待核對，不能撤下。');
    expect(withdrawFailureText(500, undefined)).toBe('撤下失敗。請檢查連線後再試一次。');
  });
});

describe('consentRowView：已上傳的清單', () => {
  it('只顯示涵蓋的人數，不帶列號與姓名', () => {
    const view = consentRowView(consent({ covered_row_nos: [2, 3, 4] }));
    expect(view.coveredText).toBe('涵蓋 3 位');
    expect(JSON.stringify(view)).not.toContain('王');
    expect(view.canWithdraw).toBe(true);
    expect(view.detail).toBe('等待平台營運者核對。');
  });

  it('退回顯示退回原因的固定文字，失效顯示失效原因的固定文字', () => {
    expect(consentRowView(consent({ status: 'rejected', reject_reason: 'address_mismatch' })).detail).toBe('退回原因：房屋門牌不符。');
    expect(consentRowView(consent({ status: 'ended', ended_reason: 'pii_consent_withdrawn' })).detail).toBe('失效原因：共有人撤回個人資料處理的同意。');
  });

  it('原因碼不在清單內時不顯示碼本身', () => {
    expect(consentRowView(consent({ status: 'rejected', reject_reason: '自由文字' })).detail).toBeNull();
    expect(consentRowView(consent({ status: 'ended', ended_reason: null })).detail).toBeNull();
  });

  it('只有待核對能撤下，通過時顯示文件期間', () => {
    expect(consentRowView(consent({ status: 'verified' })).canWithdraw).toBe(false);
    expect(consentRowView(consent({ status: 'withdrawn' })).canWithdraw).toBe(false);
    expect(consentRowView(consent({ status: 'verified', period_start: '2026-11-01', period_end: null })).detail).toBe('文件期間：2026-11-01 至 未載明。');
  });
});

describe('回應的檢查', () => {
  it('形狀不對回 null', () => {
    expect(parseConsentList(null)).toBeNull();
    expect(parseConsentList({ data: { consents: [] } })).toBeNull();
    expect(parseRoster({ data: {} })).toBeNull();
  });

  it('形狀正確時原樣回傳', () => {
    const data = { consents: [], summary: { status: 'no_roster' }, notice: { agreed: false, text: 'x' }, max_bytes: 1 };
    expect(parseConsentList({ data })).toBe(data);
    expect(parseRoster({ data: { rows: [] } })).toEqual({ rows: [] });
  });
});

describe('申請目標（MIL-227 畫面段丙）', () => {
  it('固定文字照主控定案的原文', () => {
    expect(REQUEST_PANEL_INTRO).toBe('這個物件有其他共有人。業者送出合約前，需要其他共有人的同意書或管理約定。請在這裡上傳。');
    expect(REQUEST_NOT_OPEN_TEXT).toBe('這份申請目前不能上傳同意書。請重新整理頁面確認申請的狀態。');
  });

  it('上傳回 not_open：顯示固定文字，不重讀清單，不對到欄位', () => {
    expect(uploadFailure(409, 'not_open', MAX, 'request')).toEqual({ text: REQUEST_NOT_OPEN_TEXT, field: null, rereadRoster: false, reloadList: false });
  });

  it('找不到：申請目標寫申請，合約目標維持原文', () => {
    expect(uploadFailure(404, undefined, MAX, 'request').text).toBe('找不到這份申請。請回到申請列表。');
    expect(uploadFailure(404, undefined, MAX).text).toBe('找不到這份合約。請回到合約列表。');
  });

  it('panelVisibleFor：能上傳時照 panelVisible，唯讀時只看有沒有同意書', () => {
    const evaluated = { status: 'evaluated', total: 3 } as CoOwnerConsentSummary;
    const single = { status: 'evaluated', total: 1 } as CoOwnerConsentSummary;
    expect(panelVisibleFor({ summary: evaluated, consents: [] }, false)).toBe(true);
    expect(panelVisibleFor({ summary: single, consents: [{}] }, false)).toBe(false);
    expect(panelVisibleFor({ summary: evaluated, consents: [] }, true)).toBe(false);
    expect(panelVisibleFor({ summary: single, consents: [{}] }, true)).toBe(true);
  });
});

describe('templateDownload：範本下載連結（MIL-269）', () => {
  it('共有人同意書有連結，指向下載 route', () => {
    expect(templateDownload('consent_letter')).toEqual({ href: '/api/co-owner-consents/template', label: '下載同意書範本' });
  });

  it('管理約定沒有平台範本，沒有連結', () => {
    expect(templateDownload('management_agreement')).toBeNull();
  });
});

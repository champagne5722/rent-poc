import { describe, expect, it } from 'vitest';
import type { PaperIssuedLinkData, PaperSeatData } from './paper-signing-api';
import {
  confirmedCount,
  validateUploadForm,
  mergeIssuedLinks,
  pruneIssuedLinks,
  scanFileIssue,
  seatActions,
  seatLabel,
  toIssuedLink,
} from './paper-signing-view';

const seat = (over: Partial<PaperSeatData> = {}): PaperSeatData => ({
  signer_id: 'S1',
  role: 'party_b',
  role_title: '承租人',
  name: '王承租',
  status: 'pending',
  confirmation_id: 'C1',
  expires_at: '2026-12-07T00:00:00.000Z',
  outcome_at: null,
  notice_version: null,
  statement_version: null,
  ...over,
});

const apiLink = (over: Partial<PaperIssuedLinkData> = {}): PaperIssuedLinkData => ({
  confirmation_id: 'C1',
  signer_id: 'S1',
  role: 'party_b',
  role_title: '承租人',
  name: '王承租',
  code: 'secret',
  path: '/confirm/secret',
  expires_at: '2026-12-07T00:00:00.000Z',
  ...over,
});

describe('席位動作', () => {
  it('待確認：重發與作廢', () => {
    expect(seatActions('pending')).toEqual(['reissue', 'revoke']);
  });

  it('沒有連結與已過期：只能重發', () => {
    expect(seatActions('no_link')).toEqual(['reissue']);
    expect(seatActions('expired')).toEqual(['reissue']);
  });

  it('已確認與已否認：結果寫入後不能改，沒有動作', () => {
    expect(seatActions('confirmed')).toEqual([]);
    expect(seatActions('declined')).toEqual([]);
  });

  it('已確認的人數不含已否認', () => {
    expect(confirmedCount([seat({ status: 'confirmed' }), seat({ status: 'declined' }), seat({ status: 'pending' })])).toBe(1);
  });

  it('對方的顯示名是稱謂加姓名', () => {
    expect(seatLabel(seat())).toBe('承租人 王承租');
  });
});

describe('新發出的連結', () => {
  it('完整網址用目前的網域加 API 回的站內路徑', () => {
    expect(toIssuedLink('https://rent.example.com', apiLink()).url).toBe('https://rent.example.com/confirm/secret');
  });

  it('同一位對方只留最新的連結', () => {
    const first = toIssuedLink('https://x', apiLink());
    const second = toIssuedLink('https://x', apiLink({ confirmation_id: 'C2', path: '/confirm/new' }));
    const other = toIssuedLink('https://x', apiLink({ signer_id: 'S2', confirmation_id: 'C9' }));
    const merged = mergeIssuedLinks([first, other], [second]);
    expect(merged.map((link) => link.confirmationId)).toEqual(['C9', 'C2']);
  });

  it('狀態更新後只留仍然有效的連結', () => {
    const a = toIssuedLink('https://x', apiLink());
    const b = toIssuedLink('https://x', apiLink({ signer_id: 'S2', confirmation_id: 'C2' }));
    const status = {
      stage: 'awaiting_confirmation' as const,
      seats: [seat(), seat({ signer_id: 'S2', confirmation_id: 'C2', status: 'confirmed' })],
    };
    // S2 已確認，連結不再顯示
    expect(pruneIssuedLinks([a, b], status)).toEqual([a]);
    // 被新連結取代（確認紀錄編號不同）的舊連結不顯示
    expect(pruneIssuedLinks([a], { ...status, seats: [seat({ confirmation_id: 'C7' })] })).toEqual([]);
    // 作廢後席位沒有連結
    expect(pruneIssuedLinks([a], { ...status, seats: [seat({ status: 'no_link', confirmation_id: null })] })).toEqual([]);
  });

  it('上傳前讀到的舊狀態不清掉剛發出的連結，合約結束後全部清掉', () => {
    const a = toIssuedLink('https://x', apiLink());
    expect(pruneIssuedLinks([a], { stage: 'awaiting_scan' as const, seats: [seat({ status: 'no_link', confirmation_id: null })] })).toEqual([a]);
    expect(pruneIssuedLinks([a], { stage: 'completed' as const, seats: [seat({ status: 'confirmed' })] })).toEqual([]);
  });
});

describe('掃描檔的檢查', () => {
  const MAX = 10 * 1024 * 1024;
  it('沒有選檔案或空檔案', () => {
    expect(scanFileIssue(null, MAX)).toBe('fileRequired');
    expect(scanFileIssue({ size: 0, type: 'application/pdf', name: 'a.pdf' }, MAX)).toBe('fileRequired');
  });

  it('超過上限', () => {
    expect(scanFileIssue({ size: MAX + 1, type: 'application/pdf', name: 'a.pdf' }, MAX)).toBe('fileTooLarge');
    expect(scanFileIssue({ size: MAX, type: 'application/pdf', name: 'a.pdf' }, MAX)).toBeNull();
  });

  it('不是 PDF：類型與副檔名都不像', () => {
    expect(scanFileIssue({ size: 10, type: 'image/png', name: 'a.png' }, MAX)).toBe('notPdf');
    expect(scanFileIssue({ size: 10, type: '', name: 'SCAN.PDF' }, MAX)).toBeNull();
  });
});

describe('validateUploadForm（上傳表單送出前的檢查）', () => {
  const pdf = { size: 1024, type: 'application/pdf', name: 'scan.pdf' };
  const ok = { file: pdf, signedOn: '2026-12-18', declarationsChecked: [true, true, true], today: '2026-12-20' };
  const MAX = 10 * 1024 * 1024;
  it('全部符合時沒有錯誤', () => {
    expect(validateUploadForm(ok, MAX)).toEqual({});
  });
  it('三項聲明少勾一項就不能送出', () => {
    expect(validateUploadForm({ ...ok, declarationsChecked: [true, false, true] }, MAX).declarations).toBe('請勾選全部三項聲明。');
  });
  it('檔案超過 10 MB、不是 PDF、沒選檔都寫出原因', () => {
    expect(validateUploadForm({ ...ok, file: { ...pdf, size: MAX + 1 } }, MAX).file).toBe('掃描檔不得超過 10 MB，請壓縮後再選。');
    expect(validateUploadForm({ ...ok, file: { size: 5, type: 'image/png', name: 'a.png' } }, MAX).file).toBe('掃描檔必須是 PDF，請改選 PDF 檔。');
    expect(validateUploadForm({ ...ok, file: null }, MAX).file).toBe('請選擇掃描檔。');
  });
  it('簽署日必填，不得晚於今天', () => {
    expect(validateUploadForm({ ...ok, signedOn: '' }, MAX).signedOn).toBe('請選擇簽署日。');
    expect(validateUploadForm({ ...ok, signedOn: '2026-12-21' }, MAX).signedOn).toBe('簽署日不得晚於今天，請選擇今天或更早的日期。');
  });
});

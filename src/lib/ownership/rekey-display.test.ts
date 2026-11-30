import { describe, expect, it } from 'vitest';
import { currentNotice, NOTICE_CATALOG } from '../consent/notices';
import type { AnchorRekeyBlocker, AnchorRekeyKey, PropertyAnchorRekey } from '../types';
import { REKEY_BLOCKER_MESSAGES, REKEY_NEEDS_TRANSCRIPT_MESSAGE, REKEY_REJECT_DEFAULT_REASON } from './messages';
import {
  REKEY_APPLICANT_TEXT,
  REKEY_DEFAULT_REASON_BLOCKERS,
  REKEY_REASON_DEFAULT_NOTICE,
  REKEY_REASON_NOTICE,
  borrowedNames,
  canSubmitRekey,
  rekeyApplicantKeyText,
  rekeyApplicantView,
  rekeyConfirmLines,
  rekeyDeskKeyText,
  rekeyDeskMode,
  rekeyKeyRows,
  rekeyReasonLocked,
  rekeyResolution,
  validateRekeyReasonText,
} from './rekey-display';
import { validateRekeyReason } from './rekey';

// 修正建號的畫面文字與判斷（MIL-219 畫面段）。每個狀態各有一個測試。

const key = (over: Partial<AnchorRekeyKey> = {}): AnchorRekeyKey => ({ city_code: 'F', town_code: '18', section_code: '0001', building_no: '00123', sub_no: '000', ...over });

const state = (over: Partial<PropertyAnchorRekey>): PropertyAnchorRekey => ({
  status: 'none',
  claimed_key: null,
  has_transcript: false,
  transcript_file_name: null,
  reject_reason: null,
  decided_at: null,
  message: null,
  ...over,
});

describe('rekeyReasonLocked：兩種情況鎖成預設文字', () => {
  it('新建號已有人持有與有開啟中的衝突個案', () => {
    expect(rekeyReasonLocked('key_in_use')).toBe(true);
    expect(rekeyReasonLocked('conflict_open')).toBe(true);
  });

  it('其他擋下原因與沒有擋下原因不鎖', () => {
    const others = (Object.keys(REKEY_BLOCKER_MESSAGES) as AnchorRekeyBlocker[]).filter((b) => !REKEY_DEFAULT_REASON_BLOCKERS.includes(b));
    expect(others.length).toBeGreaterThan(0);
    for (const blocker of others) expect(rekeyReasonLocked(blocker)).toBe(false);
    expect(rekeyReasonLocked(null)).toBe(false);
  });

  it('伺服器給營運者的說明已寫明這兩種情況會改用預設原因', () => {
    expect(REKEY_BLOCKER_MESSAGES.key_in_use).toContain('預設原因');
    expect(REKEY_BLOCKER_MESSAGES.conflict_open).toContain('預設原因');
  });
});

describe('validateRekeyReasonText：與伺服器端 validateRekeyReason 的規則相同', () => {
  const samples = [
    undefined,
    '',
    '   ',
    REKEY_REJECT_DEFAULT_REASON,
    '謄本的建號與申請的不同',
    '甲'.repeat(200),
    '甲'.repeat(201),
    '第一行\n第二行',
    '含制表\t字元',
    '身分證 A123456789',
    '編號 123456 不符',
    '編號 12345 不符',
    '  前後有空白  ',
  ];

  it.each(samples.map((s, i) => [i, s] as const))('樣本 %i 的通過與否一致', (_, sample) => {
    const server = validateRekeyReason(sample);
    const client = validateRekeyReasonText(sample);
    expect(client === null).toBe(server.ok);
    if (!server.ok) expect(client).toBe(server.message);
  });

  it('預設文字通過檢查', () => {
    expect(validateRekeyReasonText(REKEY_REJECT_DEFAULT_REASON)).toBeNull();
  });
});

describe('rekeyDeskMode：審核台的三種模式', () => {
  it('開著而且沒有擋下原因：可以核准', () => {
    expect(rekeyDeskMode({ status: 'open' }, { blocker: null })).toBe('decide');
  });

  it('開著但有擋下原因：只能駁回', () => {
    expect(rekeyDeskMode({ status: 'open' }, { blocker: 'no_transcript' })).toBe('reject_only');
  });

  it('已結案：唯讀', () => {
    expect(rekeyDeskMode({ status: 'resolved' }, { blocker: null })).toBe('resolved');
    expect(rekeyDeskMode({ status: 'resolved' }, { blocker: 'in_use' })).toBe('resolved');
  });
});

describe('rekeyResolution', () => {
  it('match 是核准，mismatch 是駁回，其他是被取代', () => {
    expect(rekeyResolution('match')).toBe('approved');
    expect(rekeyResolution('mismatch')).toBe('rejected');
    expect(rekeyResolution('superseded')).toBe('superseded');
    expect(rekeyResolution(null)).toBe('superseded');
  });
});

describe('rekeyConfirmLines：確認視窗的說明', () => {
  const keys = { current: 'F 18 0001 建號 00123-000', claimed: 'F 18 0001 建號 00456-000' };

  it('核准：寫出新舊建號、通知與不能更改', () => {
    const lines = rekeyConfirmLines({ verdict: 'approve' }, keys);
    expect(lines).toContain(`現在的建號：${keys.current}`);
    expect(lines).toContain(`申請的新建號：${keys.claimed}`);
    expect(lines).toContain('申請人會收到站內通知。');
    expect(lines).toContain('決定送出後不能更改。');
  });

  it('駁回：建號維持原樣，申請人能再送一次', () => {
    const lines = rekeyConfirmLines({ verdict: 'reject', reason: '原因', reasonLocked: false }, keys);
    expect(lines[0]).toContain(`維持 ${keys.current}`);
    expect(lines).toContain('申請人能修正後再送一次。');
    expect(lines.join('')).not.toContain('預設文字');
  });

  it('駁回而且原因被鎖：說明採用預設文字', () => {
    const lines = rekeyConfirmLines({ verdict: 'reject', reason: REKEY_REJECT_DEFAULT_REASON, reasonLocked: true }, keys);
    expect(lines).toContain('原因是預設文字，不採用你輸入的原因。');
  });

  it('每一句都在 40 字以內', () => {
    const all = [
      ...rekeyConfirmLines({ verdict: 'approve' }, keys),
      ...rekeyConfirmLines({ verdict: 'reject', reason: 'x', reasonLocked: true }, keys),
      REKEY_REASON_NOTICE,
      REKEY_REASON_DEFAULT_NOTICE,
    ];
    for (const line of all) for (const sentence of line.split('。')) expect(Array.from(sentence).length).toBeLessThanOrEqual(40);
  });
});

describe('rekeyApplicantView：申請人的五種狀態', () => {
  it('沒送過與讀不到：none，能送出修正', () => {
    expect(rekeyApplicantView(null)).toEqual({ kind: 'none' });
    expect(rekeyApplicantView(undefined)).toEqual({ kind: 'none' });
    expect(rekeyApplicantView(state({ status: 'none' }))).toEqual({ kind: 'none' });
    expect(canSubmitRekey({ kind: 'none' })).toBe(true);
  });

  it('審核中而且還沒補傳：提示補傳，不能再送', () => {
    const view = rekeyApplicantView(state({ status: 'pending', claimed_key: key(), message: REKEY_NEEDS_TRANSCRIPT_MESSAGE }));
    expect(view).toEqual({ kind: 'pending_needs_transcript', message: REKEY_NEEDS_TRANSCRIPT_MESSAGE });
    expect(canSubmitRekey(view)).toBe(false);
  });

  it('審核中而且 API 沒帶提示：用固定文字，不留空', () => {
    const view = rekeyApplicantView(state({ status: 'pending', claimed_key: key(), message: null }));
    expect(view).toMatchObject({ kind: 'pending_needs_transcript', message: REKEY_NEEDS_TRANSCRIPT_MESSAGE });
  });

  it('審核中而且已補傳：顯示檔名，不能再送', () => {
    const view = rekeyApplicantView(state({ status: 'pending', claimed_key: key(), has_transcript: true, transcript_file_name: '新謄本.pdf' }));
    expect(view).toEqual({ kind: 'pending_has_transcript', fileName: '新謄本.pdf' });
    expect(canSubmitRekey(view)).toBe(false);
  });

  it('已核准：顯示決定時間，能再送修正', () => {
    const view = rekeyApplicantView(state({ status: 'approved', claimed_key: key(), decided_at: '2026-11-30T01:00:00.000Z' }));
    expect(view).toEqual({ kind: 'approved', decidedAt: '2026-11-30T01:00:00.000Z' });
    expect(canSubmitRekey(view)).toBe(true);
  });

  it('已駁回：顯示原因，能再送一次', () => {
    const view = rekeyApplicantView(state({ status: 'rejected', claimed_key: key(), reject_reason: '請確認謄本', decided_at: '2026-11-30T01:00:00.000Z' }));
    expect(view).toEqual({ kind: 'rejected', reason: '請確認謄本', decidedAt: '2026-11-30T01:00:00.000Z' });
    expect(canSubmitRekey(view)).toBe(true);
  });

  it('已駁回而且原因是 null：用預設文字，不留空', () => {
    expect(rekeyApplicantView(state({ status: 'rejected', reject_reason: null }))).toMatchObject({ reason: REKEY_REJECT_DEFAULT_REASON });
  });
});

describe('鍵的顯示', () => {
  it('申請人：縣市、鄉鎮市區、段小段相同時只寫建號', () => {
    const current = { city_code: 'F', town_code: '18', section_code: '0001' };
    expect(rekeyApplicantKeyText(key({ building_no: '00456' }), current)).toBe('建號 00456-000');
  });

  it('申請人：段小段不同時加註也有修正', () => {
    const current = { city_code: 'F', town_code: '18', section_code: '0002' };
    expect(rekeyApplicantKeyText(key(), current)).toContain('也有修正');
  });

  it('營運者：一行文字帶代碼與建號', () => {
    expect(rekeyDeskKeyText(key())).toBe('F 18 0001 建號 00123-000');
  });

  it('四列：有名稱顯示名稱，沒有時顯示代碼', () => {
    const rows = rekeyKeyRows(key(), { cityName: '臺北市', townName: '大安區', sectionName: '龍泉', sectionSubName: '一' });
    expect(rows.map((r) => r.value)).toEqual(['臺北市', '大安區', '龍泉 一', '00123-000']);
    expect(rekeyKeyRows(key(), null).map((r) => r.value)).toEqual(['F', '18', '0001', '00123-000']);
  });

  it('現在的建號只借用代碼相同的那幾層的名稱', () => {
    const names = { cityName: '臺北市', townName: '大安區', sectionName: '龍泉', sectionSubName: '一' };
    expect(borrowedNames(key(), key({ building_no: '9' }), names)).toEqual(names);
    expect(borrowedNames(key(), key({ section_code: '0002' }), names)).toEqual({ cityName: '臺北市', townName: '大安區', sectionName: null, sectionSubName: null });
    expect(borrowedNames(key(), key({ town_code: '19' }), names)).toEqual({ cityName: '臺北市', townName: null, sectionName: null, sectionSubName: null });
    expect(borrowedNames(key(), key({ city_code: 'A' }), names)).toEqual({ cityName: null, townName: null, sectionName: null, sectionSubName: null });
  });
});

describe('謄本個資告知的標題', () => {
  it('畫面備用標題與現行告知版本的標題相同', () => {
    expect(REKEY_APPLICANT_TEXT.consentTitleFallback).toBe(currentNotice(NOTICE_CATALOG, 'transcript_id_pii').title);
  });
});

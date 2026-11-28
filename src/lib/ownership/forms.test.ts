import { describe, expect, it } from 'vitest';
import { EVIDENCE_MAX_BYTES } from '../practice-entities/rules';
import {
  TRANSCRIPT_FILE_RULE_TEXT,
  TRANSCRIPT_MAX_BYTES,
  TRANSCRIPT_MAX_MB,
  TRUST_FIELDS,
  parseAcquiredAt,
  validateCheckForm,
  validateTranscriptForm,
} from './forms';

const NOW = new Date('2026-11-10T02:00:00Z');
const base = { claimedOwner: '王大明', acquiredAt: '2026-11-09', hasTrust: false };
const trust = {
  hasTrust: true,
  trustRegisteredOwner: '王大明',
  trustRelatedParties: '受託人某某銀行',
  trustRegistrationStatus: '信託登記中',
  trustLeaseClause: '受託人得出租',
};

describe('謄本送件表單', () => {
  it('沒有信託登記：只收所有權人與取得時間', () => {
    const r = validateTranscriptForm(base, NOW);
    expect(r).toEqual({ ok: true, value: { claimedOwner: '王大明', acquiredAt: new Date('2026-11-08T16:00:00Z'), trust: null } });
  });

  it('所有權人與取得時間必填', () => {
    expect(validateTranscriptForm({ ...base, claimedOwner: '  ' }, NOW)).toMatchObject({ ok: false, field: 'claimedOwner' });
    expect(validateTranscriptForm({ ...base, acquiredAt: '' }, NOW)).toMatchObject({ ok: false, field: 'acquiredAt' });
    expect(validateTranscriptForm({ ...base, acquiredAt: 'abc' }, NOW)).toMatchObject({ ok: false, field: 'acquiredAt' });
  });

  it('取得時間不得晚於現在', () => {
    expect(validateTranscriptForm({ ...base, acquiredAt: '2026-11-11' }, NOW)).toMatchObject({ ok: false, field: 'acquiredAt' });
  });

  it('謄本顯示信託登記：四項齊全才通過', () => {
    const r = validateTranscriptForm({ ...base, ...trust }, NOW);
    expect(r).toMatchObject({ ok: true, value: { trust: { registeredOwner: '王大明', leaseClause: '受託人得出租' } } });
  });

  it.each(TRUST_FIELDS.map((f, i) => [f, ['trustRegisteredOwner', 'trustRelatedParties', 'trustRegistrationStatus', 'trustLeaseClause'][i]] as const))(
    '信託缺 %s：列出缺件',
    (field, key) => {
      const r = validateTranscriptForm({ ...base, ...trust, [key]: '' }, NOW);
      expect(r).toMatchObject({ ok: false, field: 'trust', missing: [field] });
      expect((r as { message: string }).message).toContain('必須補上');
    },
  );

  it('信託四項都缺：一次列出全部', () => {
    const r = validateTranscriptForm({ ...base, hasTrust: true }, NOW);
    expect(r).toMatchObject({ ok: false, missing: [...TRUST_FIELDS] });
  });

  it('沒勾信託時忽略信託欄位', () => {
    const r = validateTranscriptForm({ ...base, trustRegisteredOwner: '不該收' }, NOW);
    expect(r).toMatchObject({ ok: true, value: { trust: null } });
  });

  it('接受表單字串 true 與 on', () => {
    expect(validateTranscriptForm({ ...base, ...trust, hasTrust: 'true' }, NOW).ok).toBe(true);
    expect(validateTranscriptForm({ ...base, hasTrust: 'on' }, NOW)).toMatchObject({ ok: false, field: 'trust' });
  });

  it('取得時間接受完整 ISO 時間', () => {
    expect(parseAcquiredAt('2026-11-09T10:00:00+08:00')).toEqual(new Date('2026-11-09T02:00:00Z'));
    expect(parseAcquiredAt(123)).toBeNull();
  });
});

describe('審核台判定表單', () => {
  const ok = { keyMatch: true, holderMatch: false, holderMasked: '王○明', reason: '名義人與主張人不同' };

  it('接受布林值與已遮罩的名義人', () => {
    expect(validateCheckForm(ok)).toEqual({ ok: true, value: ok });
  });

  it('兩項比對必須是布林值，字串不收', () => {
    expect(validateCheckForm({ ...ok, keyMatch: 'true' })).toMatchObject({ ok: false, field: 'keyMatch' });
    expect(validateCheckForm({ ...ok, holderMatch: undefined })).toMatchObject({ ok: false, field: 'holderMatch' });
  });

  it('名義人與理由必填', () => {
    expect(validateCheckForm({ ...ok, holderMasked: ' ' })).toMatchObject({ ok: false, field: 'holderMasked' });
    expect(validateCheckForm({ ...ok, reason: '' })).toMatchObject({ ok: false, field: 'reason' });
  });

  it('名義人含身分證字號或長串數字：拒絕', () => {
    expect(validateCheckForm({ ...ok, holderMasked: 'A123456789' })).toMatchObject({ ok: false, field: 'holderMasked' });
    expect(validateCheckForm({ ...ok, holderMasked: '王大明 12345678' })).toMatchObject({ ok: false, field: 'holderMasked' });
    expect(validateCheckForm({ ...ok, holderMasked: '某某股份有限公司' }).ok).toBe(true);
  });

  it('長度上限', () => {
    expect(validateCheckForm({ ...ok, reason: 'a'.repeat(501) })).toMatchObject({ ok: false, field: 'reason' });
    expect(validateCheckForm({ ...ok, holderMasked: '字'.repeat(41) })).toMatchObject({ ok: false, field: 'holderMasked' });
  });
});

describe('謄本檔案的限制（畫面顯示用）', () => {
  it('上限與 route 檢查用的證據檔上限相同，說明文字帶出數字', () => {
    expect(TRANSCRIPT_MAX_BYTES).toBe(EVIDENCE_MAX_BYTES);
    expect(TRANSCRIPT_MAX_MB).toBe(10);
    expect(TRANSCRIPT_FILE_RULE_TEXT).toContain('10 MB');
    expect(TRANSCRIPT_FILE_RULE_TEXT).toContain('PDF');
  });
});

describe('validateCheckForm：所有權部（MIL-223）', () => {
  const NOW2 = new Date('2026-11-28T02:00:00Z');
  const ok = { keyMatch: true, holderMatch: true, reason: '謄本相符' };
  const roster = {
    printed_on: '2026-11-20',
    ownership_type: 'common',
    rows: [
      { holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
      { holder_masked: '王○華', share_num: 1, share_den: 2 },
    ],
  };

  it('兩項都相符而且帶了所有權部：登記名義人取自申請人那一列，不必另填', () => {
    const r = validateCheckForm({ ...ok, roster }, { requireRoster: true, now: NOW2 });
    expect(r).toMatchObject({ ok: true, value: { holderMasked: '王○明', roster: { ownership_type: 'common' } } });
  });

  it('同時送了 holderMasked：與申請人那一列相同才收，不同就拒絕（兩邊不一致的資料不收）', () => {
    expect(validateCheckForm({ ...ok, holderMasked: '王○明', roster }, { requireRoster: true, now: NOW2 }).ok).toBe(true);
    expect(validateCheckForm({ ...ok, holderMasked: '王○華', roster }, { requireRoster: true, now: NOW2 })).toMatchObject({
      ok: false,
      field: 'holderMasked',
      code: 'holder_masked_mismatch',
    });
  });

  it('要求所有權部時，兩項都相符卻沒帶：拒絕，欄位是 roster', () => {
    expect(validateCheckForm({ ...ok, holderMasked: '王○明' }, { requireRoster: true })).toMatchObject({ ok: false, field: 'roster', code: 'roster_required' });
    expect(validateCheckForm({ ...ok, holderMasked: '王○明', roster: null }, { requireRoster: true })).toMatchObject({ ok: false, field: 'roster', code: 'roster_required' });
  });

  it('不要求所有權部時（既有的呼叫端），沒帶也照舊收，holderMasked 必填', () => {
    expect(validateCheckForm({ ...ok, holderMasked: '王○明' })).toEqual({ ok: true, value: { keyMatch: true, holderMatch: true, holderMasked: '王○明', reason: '謄本相符' } });
    expect(validateCheckForm({ ...ok })).toMatchObject({ ok: false, field: 'holderMasked' });
  });

  it('所有權部有誤：欄位是 roster，帶穩定的錯誤碼與出錯的列', () => {
    const bad = { ...roster, rows: [roster.rows[0], { holder_masked: 'A123456789', share_num: 1, share_den: 2 }] };
    expect(validateCheckForm({ ...ok, roster: bad }, { requireRoster: true, now: NOW2 })).toMatchObject({
      ok: false,
      field: 'roster',
      code: 'holder_masked_invalid',
      rowIndex: 1,
    });
    const sum = { ...roster, rows: [roster.rows[0], { holder_masked: '王○華', share_num: 1, share_den: 3 }] };
    expect(validateCheckForm({ ...ok, roster: sum }, { requireRoster: true, now: NOW2 })).toMatchObject({ ok: false, field: 'roster', code: 'shares_sum' });
  });

  it('任一項不符：不要求也不看所有權部，holderMasked 照舊必填', () => {
    expect(validateCheckForm({ keyMatch: false, holderMatch: true, holderMasked: '王○明', reason: '不符' }, { requireRoster: true })).toMatchObject({
      ok: true,
      value: { holderMasked: '王○明' },
    });
    const withBad = validateCheckForm({ keyMatch: true, holderMatch: false, holderMasked: '王○明', reason: '不符', roster: { nonsense: true } }, { requireRoster: true });
    expect(withBad).toMatchObject({ ok: true });
    expect(withBad.ok && withBad.value.roster).toBeUndefined();
  });
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHECK_FAILED_MESSAGES,
  CONSENT_TEMPLATE_VERSIONS,
  CURRENT_CONSENT_TEMPLATE_VERSION,
  END_REASONS,
  REJECT_REASONS,
  REJECT_REASON_LABELS,
  END_REASON_LABELS,
  isIsoDate,
  validateDecisionForm,
  validateEndForm,
} from './review';

// MIL-227 資料段二甲：核對表單與固定原因碼的純規則。資料庫的對應在 src/lib/pg/co-owner-consent-review.test.ts。

const migration = readFileSync(path.join(process.cwd(), 'db/migrations/0100_co_owner_consents.sql'), 'utf8');

describe('固定原因碼與資料庫的 CHECK 一致', () => {
  it('退回原因：migration 的清單與這裡逐項相同（順序也相同）', () => {
    const block = migration.match(/co_owner_consent_resolutions_reject_reason CHECK \(([\s\S]*?)\),\n\s+-- 通過/);
    expect(block, '找不到 reject_reason 的 CHECK').not.toBeNull();
    const codes = [...block![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).filter((c) => c !== 'rejected');
    expect(codes).toEqual([...REJECT_REASONS]);
  });

  it('撤回原因：migration 的清單與這裡逐項相同', () => {
    const block = migration.match(/reason_code\s+text NOT NULL CHECK \(reason_code IN \(([^)]*)\)\)/);
    expect(block).not.toBeNull();
    expect([...block![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...END_REASONS]);
  });

  it('每個原因碼都有顯示名稱，名稱不空白', () => {
    for (const code of REJECT_REASONS) expect(REJECT_REASON_LABELS[code]).toBeTruthy();
    for (const code of END_REASONS) expect(END_REASON_LABELS[code]).toBeTruthy();
  });

  it('通過條件沒滿足的 detail 碼：資料庫會回的每一個都有說明', () => {
    for (const detail of ['template_version', 'not_template', 'sign_lease', 'sign_pii', 'id_number', 'no_lease_grant', 'period', 'note']) {
      expect(migration, detail).toContain(`'${detail}'`);
      expect(CHECK_FAILED_MESSAGES[detail], detail).toBeTruthy();
    }
  });

  it('簽名項沒過的訊息說得通：沒有本人的簽名，以及未成年人、受監護或輔助宣告的人、法定代理人或輔助人代簽，一律退回（#484）', () => {
    const message = CHECK_FAILED_MESSAGES.sign_lease;
    for (const word of ['本人', '未成年人', '受監護', '受輔助', '法定代理人', '輔助人代簽', '請退回']) expect(message, word).toContain(word);
    expect(message).not.toContain('法人');
  });

  it('目前的範本版本在清單裡', () => {
    expect(CONSENT_TEMPLATE_VERSIONS).toContain(CURRENT_CONSENT_TEMPLATE_VERSION);
  });
});

describe('validateDecisionForm', () => {
  const ok = { verdict: 'verify', template_version: 'v1', is_template: true, sign_lease: true, sign_pii: true, no_id_number: true };

  it('通過：欄位原樣帶出，沒填的是 null', () => {
    const r = validateDecisionForm({ ...ok, period_start: '2026-11-01', scope_note: '  文件另寫  ' });
    expect(r).toEqual({
      ok: true,
      value: {
        verdict: 'verify', rejectReason: null, isTemplate: true, signLease: true, signPii: true, noIdNumber: true, grantsLease: null,
        templateVersion: 'v1', periodStart: '2026-11-01', periodEnd: null, scopeNote: '文件另寫',
      },
    });
  });

  it('退回：只收固定原因碼', () => {
    expect(validateDecisionForm({ verdict: 'reject', reject_reason: 'unreadable' })).toMatchObject({ ok: true, value: { verdict: 'reject', rejectReason: 'unreadable', templateVersion: null } });
    expect(validateDecisionForm({ verdict: 'reject', reject_reason: '自由文字' })).toMatchObject({ ok: false, error: { field: 'reject_reason' } });
    expect(validateDecisionForm({ verdict: 'reject' })).toMatchObject({ ok: false, error: { field: 'reject_reason' } });
  });

  it.each([
    ['is_template', true], ['sign_lease', true], ['sign_pii', true], ['no_id_number', true], ['grants_lease', true],
    ['template_version', 'v1'], ['period_start', '2026-11-01'], ['period_end', '2026-12-01'], ['scope_note', '備註'],
  ])('退回夾帶 %s：被拒', (field, value) => {
    expect(validateDecisionForm({ verdict: 'reject', reject_reason: 'unreadable', [field]: value })).toMatchObject({ ok: false, error: { field } });
  });

  it('通過夾帶退回原因被拒；verdict 不是 verify 或 reject 被拒', () => {
    expect(validateDecisionForm({ ...ok, reject_reason: 'unreadable' })).toMatchObject({ ok: false, error: { field: 'reject_reason' } });
    expect(validateDecisionForm({ ...ok, verdict: 'maybe' })).toMatchObject({ ok: false, error: { field: 'verdict' } });
    expect(validateDecisionForm({})).toMatchObject({ ok: false, error: { field: 'verdict' } });
  });

  it.each([
    ['核對項目不是布林', { is_template: 'yes' }, 'is_template'],
    ['範本版本不在清單', { template_version: 'v9' }, 'template_version'],
    ['日期格式不對', { period_start: '2026/11/01' }, 'period_start'],
    ['日期不存在', { period_end: '2026-02-30' }, 'period_end'],
    ['結束日早於開始日', { period_start: '2026-12-01', period_end: '2026-11-01' }, 'period_end'],
    ['範圍備註不是文字', { scope_note: 5 }, 'scope_note'],
    ['範圍備註超過 200 字', { scope_note: '字'.repeat(201) }, 'scope_note'],
    ['範圍備註含身分證字號的格式', { scope_note: '備註 A123456789' }, 'scope_note'],
  ])('通過的欄位錯誤：%s', (_name, extra, field) => {
    expect(validateDecisionForm({ ...ok, ...extra })).toMatchObject({ ok: false, error: { field } });
  });

  it('範圍備註全是空白視為沒填', () => {
    expect(validateDecisionForm({ ...ok, scope_note: '   ' })).toMatchObject({ ok: true, value: { scopeNote: null } });
  });
});

describe('validateEndForm', () => {
  it('原因碼在清單、日期不晚於今天', () => {
    expect(validateEndForm({ reason: 'lease_consent_withdrawn', requested_on: '2026-11-29' }, '2026-11-29')).toEqual({ ok: true, value: { reason: 'lease_consent_withdrawn', requestedOn: '2026-11-29' } });
    expect(validateEndForm({ reason: 'pii_consent_withdrawn', requested_on: '2026-01-01' }, '2026-11-29')).toMatchObject({ ok: true });
  });

  it.each([
    ['原因碼不在清單', { reason: '共有人不高興', requested_on: '2026-11-29' }, 'reason'],
    ['沒有請求日期', { reason: 'lease_consent_withdrawn' }, 'requested_on'],
    ['日期格式不對', { reason: 'lease_consent_withdrawn', requested_on: '29/11/2026' }, 'requested_on'],
    ['請求日期晚於今天', { reason: 'lease_consent_withdrawn', requested_on: '2026-11-30' }, 'requested_on'],
    ['請求日期太早', { reason: 'lease_consent_withdrawn', requested_on: '1999-12-31' }, 'requested_on'],
  ])('%s', (_name, raw, field) => {
    expect(validateEndForm(raw, '2026-11-29')).toMatchObject({ ok: false, error: { field } });
  });
});

describe('isIsoDate', () => {
  it('不存在的日期與格式不對的字串是 false', () => {
    expect(isIsoDate('2026-11-29')).toBe(true);
    expect(isIsoDate('2024-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('2026-1-1')).toBe(false);
    expect(isIsoDate(20261129)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  KIND_LABELS,
  buildRejectBody,
  buildVerifyBody,
  checkItems,
  closedReasonText,
  consentReviewView,
  consentStatusOf,
  endDoneText,
  fieldErrorFromApi,
  postDecision,
  postEnd,
  validateEndFormValues,
  validateReviewForm,
} from './desk-view';
import { REJECT_REASONS, validateDecisionForm } from './review';

// 審核台共有人同意書核對頁的畫面規則（MIL-227 畫面段甲）。

const respond = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
const calls = (): { fetcher: typeof fetch; log: Array<{ url: string; body: unknown }> } => {
  const log: Array<{ url: string; body: unknown }> = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    log.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ data: { outcome: 'verified' } }), { status: 200 });
  }) as typeof fetch;
  return { fetcher, log };
};

describe('狀態與種類名稱', () => {
  it('依判定結果與是否失效決定狀態', () => {
    expect(consentStatusOf({ resolution: null, ended: false })).toBe('pending_review');
    expect(consentStatusOf({ resolution: 'verified', ended: false })).toBe('verified');
    expect(consentStatusOf({ resolution: 'verified', ended: true })).toBe('ended');
    expect(consentStatusOf({ resolution: 'rejected', ended: false })).toBe('rejected');
    expect(consentStatusOf({ resolution: 'withdrawn', ended: false })).toBe('withdrawn');
  });

  it('種類名稱', () => {
    expect(KIND_LABELS.consent_letter).toBe('共有人同意書');
    expect(KIND_LABELS.management_agreement).toBe('管理約定');
  });
});

describe('核對項依種類不同', () => {
  it('同意書：範本、同意出租的簽名、同意平台處理個資的簽名、不含身分證字號與影本', () => {
    expect(checkItems('consent_letter').map((i) => i.key)).toEqual(['is_template', 'sign_lease', 'sign_pii', 'no_id_number']);
  });

  it('同意出租的簽名項提醒營運者：未成年人、受監護或輔助宣告的人與法定代理人、輔助人代簽一律不勾，法人由代表人簽名不在此限（#484）', () => {
    const label = checkItems('consent_letter').find((i) => i.key === 'sign_lease')?.label ?? '';
    for (const word of ['本人', '未成年人', '受監護', '受輔助', '法定代理人', '輔助人代簽', '一律不勾', '法人由代表人簽名不在此限']) expect(label, word).toContain(word);
    // 法定代理關係（#483）完成之前沒有核對過的代理關係，所以不提供例外
    expect(label).not.toContain('除非');
  });

  it('管理約定：明文授權簽約人出租、不含身分證字號與影本', () => {
    expect(checkItems('management_agreement').map((i) => i.key)).toEqual(['grants_lease', 'no_id_number']);
  });

  it('通過的 body 只帶這個種類有的核對項，通過的 body 能通過伺服端的格式檢查', () => {
    const letter = buildVerifyBody('consent_letter', { checks: ['is_template', 'sign_lease', 'sign_pii', 'no_id_number'], templateVersion: 'v1' });
    expect(letter).toEqual({ verdict: 'verify', is_template: true, sign_lease: true, sign_pii: true, no_id_number: true, template_version: 'v1' });
    expect(validateDecisionForm(letter).ok).toBe(true);
    const agreement = buildVerifyBody('management_agreement', { checks: ['grants_lease', 'no_id_number'], templateVersion: 'v1' });
    expect(agreement).toEqual({ verdict: 'verify', grants_lease: true, no_id_number: true });
    expect(validateDecisionForm(agreement).ok).toBe(true);
  });

  it('期間與備註有填才送，備註去掉前後空白', () => {
    const body = buildVerifyBody('management_agreement', { checks: ['grants_lease', 'no_id_number'], periodStart: '2026-01-01', periodEnd: '', scopeNote: '  文件寫三年  ' });
    expect(body).toMatchObject({ period_start: '2026-01-01', scope_note: '文件寫三年' });
    expect(body).not.toHaveProperty('period_end');
  });
});

describe('核對表單的檢查', () => {
  const all = ['is_template', 'sign_lease', 'sign_pii', 'no_id_number'] as const;

  it('沒選判定時要求選擇', () => {
    expect(validateReviewForm('consent_letter', {})).toMatchObject({ ok: false, error: { field: 'verdict' } });
  });

  it('通過時缺任何一項核對項都不能送出，訊息寫出還缺幾項', () => {
    const result = validateReviewForm('consent_letter', { verdict: 'verify', checks: ['is_template', 'sign_lease'], templateVersion: 'v1' });
    expect(result).toMatchObject({ ok: false, error: { field: 'checks' } });
    expect(result.ok === false && result.error.message).toContain('還有 2 項');
  });

  it('同意書通過必須有範本版本，管理約定不需要', () => {
    expect(validateReviewForm('consent_letter', { verdict: 'verify', checks: [...all] })).toMatchObject({ ok: false, error: { field: 'templateVersion' } });
    expect(validateReviewForm('management_agreement', { verdict: 'verify', checks: ['grants_lease', 'no_id_number'] }).ok).toBe(true);
  });

  it('期間的結束日早於開始日時，錯誤在結束日欄位', () => {
    const result = validateReviewForm('consent_letter', { verdict: 'verify', checks: [...all], templateVersion: 'v1', periodStart: '2026-05-01', periodEnd: '2026-04-01' });
    expect(result).toMatchObject({ ok: false, error: { field: 'periodEnd' } });
  });

  it('範圍備註含身分證字號的格式時擋下，訊息不含備註內容', () => {
    const result = validateReviewForm('consent_letter', { verdict: 'verify', checks: [...all], templateVersion: 'v1', scopeNote: '共有人 A123456789 同意' });
    expect(result).toMatchObject({ ok: false, error: { field: 'scopeNote' } });
    expect(JSON.stringify(result)).not.toContain('A123456789');
  });

  it('退回只收原因，原因必須在固定清單內', () => {
    expect(validateReviewForm('consent_letter', { verdict: 'reject' })).toMatchObject({ ok: false, error: { field: 'rejectReason' } });
    expect(validateReviewForm('consent_letter', { verdict: 'reject', rejectReason: '自己寫的原因' })).toMatchObject({ ok: false, error: { field: 'rejectReason' } });
    for (const reason of REJECT_REASONS) {
      expect(validateReviewForm('consent_letter', { verdict: 'reject', rejectReason: reason, scopeNote: '不會送出', periodStart: '2026-01-01' })).toEqual({ ok: true, body: buildRejectBody(reason) });
    }
  });
});

describe('撤回同意的表單檢查', () => {
  const today = '2026-11-29';

  it('原因與日期都必填', () => {
    expect(validateEndFormValues({}, today)).toMatchObject({ ok: false, error: { field: 'endReason' } });
    expect(validateEndFormValues({ endReason: 'lease_consent_withdrawn' }, today)).toMatchObject({ ok: false, error: { field: 'requestedOn' } });
  });

  it('請求日期不得晚於今天，今天與過去都可以', () => {
    const late = validateEndFormValues({ endReason: 'pii_consent_withdrawn', requestedOn: '2026-11-30' }, today);
    expect(late).toMatchObject({ ok: false, error: { field: 'requestedOn', message: '請求日期不得晚於今天' } });
    expect(validateEndFormValues({ endReason: 'pii_consent_withdrawn', requestedOn: today }, today)).toEqual({ ok: true, body: { reason: 'pii_consent_withdrawn', requested_on: today } });
    expect(validateEndFormValues({ endReason: 'lease_consent_withdrawn', requestedOn: '2026-11-01' }, today).ok).toBe(true);
  });

  it('簽約後撤回時說明已簽的合約不受影響，只記錄', () => {
    expect(endDoneText(true)).toContain('已簽的合約不受影響');
    expect(endDoneText(true)).toContain('只記錄');
    expect(endDoneText(false)).not.toContain('已簽的合約');
  });
});

describe('API 欄位錯誤對到畫面欄位', () => {
  it('核對欄位都對到核對項，伺服端的技術訊息換成固定文字', () => {
    expect(fieldErrorFromApi('sign_lease', 'sign_lease 必須是布林值')).toEqual({ field: 'checks', message: '核對項沒有填寫完整' });
    expect(fieldErrorFromApi('period_end', '期間的結束日不得早於開始日')).toEqual({ field: 'periodEnd', message: '期間的結束日不得早於開始日' });
    expect(fieldErrorFromApi('requested_on', 'requested_on 必須是 YYYY-MM-DD')).toEqual({ field: 'requestedOn', message: '請填當事人通知平台的日期' });
  });

  it('不認得的欄位回 null', () => {
    expect(fieldErrorFromApi('whatever', 'x')).toBeNull();
    expect(fieldErrorFromApi(undefined, undefined)).toBeNull();
  });
});

describe('送出判定', () => {
  it('打 decision route，body 照原樣送出', async () => {
    const { fetcher, log } = calls();
    const result = await postDecision(fetcher, 'ITEM1', buildRejectBody('unreadable'));
    expect(result).toEqual({ kind: 'ok', outcome: 'verified' });
    expect(log).toEqual([{ url: '/api/desk/co-owner-consents/ITEM1/decision', body: { verdict: 'reject', reject_reason: 'unreadable' } }]);
  });

  it('422 通過的條件沒滿足：用固定文字', async () => {
    const result = await postDecision(respond(422, { error: 'x', code: 'checks_failed', detail: 'sign_pii' }), 'I', {});
    expect(result).toEqual({ kind: 'failure', failure: { kind: 'checks_failed', message: '同意平台處理個人資料處沒有簽名不能通過，請退回' } });
  });

  it('422 重驗不過：用固定文字，並標成重驗失敗', async () => {
    const result = await postDecision(respond(422, { error: 'x', code: 'recheck_failed', problem: 'rows_unmapped' }), 'I', {});
    expect(result).toMatchObject({ kind: 'failure', failure: { kind: 'recheck_failed' } });
    expect(JSON.stringify(result)).toContain('所有權部已換新');
  });

  it('409 已判定、404 不存在、403 沒權限、網路失敗各有固定說明', async () => {
    expect(await postDecision(respond(409, { error: 'x' }), 'I', {})).toMatchObject({ failure: { kind: 'stale' } });
    expect(await postDecision(respond(404, { error: 'x' }), 'I', {})).toMatchObject({ failure: { kind: 'error', message: '審核項目不存在，請回審核台重新選擇' } });
    expect(await postDecision(respond(403, { error: 'x' }), 'I', {})).toMatchObject({ failure: { kind: 'error', message: '只有平台營運者身分能執行這個動作' } });
    const down = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    expect(await postDecision(down, 'I', {})).toMatchObject({ failure: { kind: 'error', message: '網路連線失敗，請檢查連線後再送出' } });
  });

  it('400 的欄位錯誤對到畫面欄位', async () => {
    const result = await postDecision(respond(400, { error: '範圍備註不得含身分證字號的格式', field: 'scope_note' }), 'I', {});
    expect(result).toEqual({ kind: 'failure', failure: { kind: 'field', field: 'scopeNote', message: '範圍備註不得含身分證字號的格式' } });
  });

  it('伺服器錯誤不洩漏伺服端的訊息', async () => {
    const result = await postDecision(respond(500, { error: 'duplicate key value violates' }), 'I', {});
    expect(JSON.stringify(result)).not.toContain('duplicate key');
  });
});

describe('送出記錄撤回同意', () => {
  it('成功時帶回 after_signing', async () => {
    expect(await postEnd(respond(200, { data: { outcome: 'ended', after_signing: true } }), 'I', { reason: 'lease_consent_withdrawn', requested_on: '2026-11-01' })).toEqual({ kind: 'ok', afterSigning: true });
    expect(await postEnd(respond(200, { data: { outcome: 'ended', after_signing: false } }), 'I', { reason: 'lease_consent_withdrawn', requested_on: '2026-11-01' })).toEqual({ kind: 'ok', afterSigning: false });
  });

  it('409 已記錄過與不是已通過，都請畫面重新載入', async () => {
    expect(await postEnd(respond(409, { error: 'x', code: 'already_ended' }), 'I', { reason: 'pii_consent_withdrawn', requested_on: '2026-11-01' })).toMatchObject({ failure: { kind: 'stale', message: expectString('已經記錄過撤回') } });
    expect(await postEnd(respond(409, { error: 'x', code: 'not_verified' }), 'I', { reason: 'pii_consent_withdrawn', requested_on: '2026-11-01' })).toMatchObject({ failure: { kind: 'stale', message: expectString('已通過核對') } });
  });

  it('400 請求日期錯誤對到日期欄位', async () => {
    const result = await postEnd(respond(400, { error: '請求日期不得晚於今天', field: 'requested_on' }), 'I', { reason: 'pii_consent_withdrawn', requested_on: '2099-01-01' });
    expect(result).toEqual({ kind: 'failure', failure: { kind: 'field', field: 'requestedOn', message: '請求日期不得晚於今天' } });
  });
});

function expectString(part: string) {
  return expect.stringContaining(part);
}

describe('closedReasonText', () => {
  it('退回顯示退回原因的固定文字，失效顯示失效原因的固定文字', () => {
    expect(closedReasonText('rejected', { rejectReason: 'unreadable', endedReason: null })).toEqual({ label: '退回原因', text: '無法辨識' });
    expect(closedReasonText('ended', { rejectReason: null, endedReason: 'lease_consent_withdrawn' })).toEqual({ label: '失效原因', text: '共有人撤回出租同意' });
  });

  it('其他狀態沒有原因，不在清單內的碼不顯示', () => {
    expect(closedReasonText('verified', { rejectReason: 'unreadable', endedReason: null })).toBeNull();
    expect(closedReasonText('pending_review', { rejectReason: null, endedReason: null })).toBeNull();
    expect(closedReasonText('rejected', { rejectReason: '自由文字', endedReason: null })).toBeNull();
    expect(closedReasonText('ended', { rejectReason: null, endedReason: null })).toBeNull();
  });
});

describe('核對頁的下一步與表單（依狀態）', () => {
  const preview = (extra: Partial<Parameters<typeof consentReviewView>[0]> = {}) => ({
    resolution: null,
    ended: false,
    problem: null,
    contractId: 'C1',
    requestId: null,
    ...extra,
  });

  it('待核對：判定表單，下一步是核對原檔', () => {
    expect(consentReviewView(preview())).toEqual({
      status: 'pending_review',
      step: { headline: '核對同意書原檔並判定', owner: '平台營運者', detail: '開啟原檔，對照下方涵蓋的共有人，逐項確認後通過或退回。' },
      form: 'review',
      problem: null,
      forRequest: false,
    });
  });

  it('已通過：記錄撤回同意的表單', () => {
    const view = consentReviewView(preview({ resolution: 'verified' }));
    expect(view.form).toBe('end');
    expect(view.step).toEqual({ headline: '已通過核對，不需要處理', owner: '平台營運者', detail: '共有人通知撤回同意時，在下方記錄。' });
  });

  it('已退回、已失效、屋主已撤下：沒有表單，各有下一步', () => {
    const rejected = consentReviewView(preview({ resolution: 'rejected' }));
    const ended = consentReviewView(preview({ resolution: 'verified', ended: true }));
    const withdrawn = consentReviewView(preview({ resolution: 'withdrawn' }));
    expect([rejected.form, ended.form, withdrawn.form]).toEqual([null, null, null]);
    expect(rejected.step).toEqual({ headline: '已退回，等待屋主重新上傳', owner: '屋主', detail: '退回的同意書不計入門檻。' });
    expect(ended.step).toEqual({ headline: '已記錄撤回同意，不需要處理', owner: '平台營運者', detail: '這份同意書不再計入門檻。' });
    expect(withdrawn.step).toEqual({ headline: '屋主已撤下，不需要處理', owner: '屋主', detail: '撤下的同意書不計入門檻，原檔不能開啟。' });
  });

  it('重驗的問題只在待核對時算數：有問題時只能退回', () => {
    expect(consentReviewView(preview({ problem: 'roster_changed' })).problem).toBe('roster_changed');
    expect(consentReviewView(preview({ problem: 'roster_changed', resolution: 'verified' })).problem).toBeNull();
    expect(consentReviewView(preview({ problem: 'roster_changed', resolution: 'rejected' })).problem).toBeNull();
  });

  it('綁的目標：只有申請、沒有合約時是委託申請的同意書', () => {
    expect(consentReviewView(preview({ contractId: null, requestId: 'R1' })).forRequest).toBe(true);
    expect(consentReviewView(preview({ contractId: 'C1', requestId: 'R1' })).forRequest).toBe(false);
    expect(consentReviewView(preview({ contractId: null, requestId: null })).forRequest).toBe(false);
  });
});

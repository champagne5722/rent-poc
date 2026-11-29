import { describe, expect, it } from 'vitest';
import type { OwnerMandateRequest } from '../types';
import { PRINCIPAL_NOTICE_REQUIRED_MESSAGE } from './messages';
import {
  backfillObjectedText,
  backfillView,
  noticeAllowsSubmit,
  noticeFailureText,
  parseNoticeResponse,
  principalNoticeRequired,
  submitNoticeHint,
  submitNoticePhase,
  type PrincipalNoticeState,
  type SubmitNoticePhase,
} from './principal-notice';

// 「申請送出者資料告知」的畫面規則（MIL-210 畫面段）：送出前的階段、補同意的顯示條件、409 之後重新讀的判斷。

const notice = (agreed: boolean): PrincipalNoticeState => ({ notice_type: 'request_principal_sharing', version: 1, title: '申請送出者資料告知', text: '全文', agreed });

describe('送出前的告知階段', () => {
  const phase = (input: Partial<Parameters<typeof submitNoticePhase>[0]>) => submitNoticePhase({ canConsent: true, state: null, loadFailed: false, answer: 'none', ...input });

  it('viewer 一律是 viewer，不論有沒有讀到告知', () => {
    expect(phase({ canConsent: false })).toBe('viewer');
    expect(phase({ canConsent: false, state: notice(true), answer: 'agree' })).toBe('viewer');
  });

  it('還沒讀到是 loading，讀失敗是 failed', () => {
    expect(phase({})).toBe('loading');
    expect(phase({ loadFailed: true })).toBe('failed');
  });

  it('讀到未同意是 ask，讀到已同意是 agreed', () => {
    expect(phase({ state: notice(false) })).toBe('ask');
    expect(phase({ state: notice(true) })).toBe('agreed');
  });

  it('本頁按了鍵之後，以按的鍵為準：同意是 agreed，不同意是 objected（仍能改按同意）', () => {
    expect(phase({ state: notice(false), answer: 'agree' })).toBe('agreed');
    expect(phase({ state: notice(true), answer: 'object' })).toBe('objected');
    expect(phase({ state: notice(false), answer: 'object' })).toBe('objected');
  });

  it('只有 agreed 能送出，其餘的階段都停用並各有一句說明', () => {
    const phases: SubmitNoticePhase[] = ['viewer', 'loading', 'failed', 'ask', 'agreed', 'objected'];
    expect(phases.filter(noticeAllowsSubmit)).toEqual(['agreed']);
    for (const p of phases.filter((x) => x !== 'agreed')) expect(submitNoticeHint(p), p).toBeTruthy();
    expect(submitNoticeHint('agreed')).toBeNull();
  });

  it('沒同意時寫「送出申請前，請先閱讀並同意」，不同意時寫本平台不會送出申請', () => {
    expect(submitNoticeHint('ask')).toBe(PRINCIPAL_NOTICE_REQUIRED_MESSAGE);
    expect(submitNoticeHint('ask')).toBe('送出申請前，請先閱讀並同意「申請送出者資料告知」');
    expect(submitNoticeHint('objected')).toContain('你不同意時，本平台不會送出你的申請');
  });
});

describe('送出得到 409 之後', () => {
  it('只有 principal_notice_required 要重新讀告知狀態', () => {
    expect(principalNoticeRequired('principal_notice_required')).toBe(true);
    for (const code of ['property_not_established', 'units_unavailable', 'not_pending', undefined]) expect(principalNoticeRequired(code)).toBe(false);
  });
});

describe('API 回應的解析', () => {
  it('讀取與表態的回應形狀相同：取出文字、版本與是否同意', () => {
    const data = { notice_type: 'request_principal_sharing', version: 1, title: '申請送出者資料告知', text: '【待法務確認】全文', agreed: false };
    expect(parseNoticeResponse({ data })).toEqual(data);
  });

  it('形狀不對回 null', () => {
    for (const bad of [null, {}, { data: {} }, { data: { title: 't', text: 'x', agreed: 'yes', version: 1 } }, { error: '找不到這份申請' }]) {
      expect(parseNoticeResponse(bad)).toBeNull();
    }
  });

  it('表態失敗：伺服端的訊息照原文，沒有訊息用預設', () => {
    expect(noticeFailureText('只有送出這份申請的人能對告知表態')).toBe('只有送出這份申請的人能對告知表態。');
    expect(noticeFailureText(undefined)).toBe('表態失敗。請稍後再按一次。');
  });
});

describe('補同意的顯示條件', () => {
  const request = (status: OwnerMandateRequest['status'], recorded: boolean, is_submitter: boolean | null) => ({ status, principal_notice: { recorded, is_submitter } });

  it('已送出而且申請上沒有告知版本：送出者有按鈕', () => {
    expect(backfillView(request('pending_practice', false, true), true)).toBe('ask');
    expect(backfillView(request('accepted', false, true), true)).toBe('ask');
  });

  it('不是送出者：只有「請由送出申請的人同意」的說明，沒有按鈕', () => {
    expect(backfillView(request('accepted', false, false), true)).toBe('not_submitter');
    expect(backfillView(request('accepted', false, false), false)).toBe('not_submitter');
  });

  it('viewer：只有說明，沒有按鈕', () => {
    expect(backfillView(request('accepted', false, true), false)).toBe('viewer');
  });

  it('申請上已有告知版本：不顯示，不論是不是送出者', () => {
    for (const isSubmitter of [true, false, null]) expect(backfillView(request('accepted', true, isSubmitter), true)).toBe('hidden');
  });

  it('還沒送出或已結束的申請、讀不到送出者：不顯示', () => {
    for (const status of ['pending_owner', 'declined', 'withdrawn', 'ended', 'completed', 'expired'] as const) expect(backfillView(request(status, false, true), true), status).toBe('hidden');
    expect(backfillView(request('accepted', false, null), true)).toBe('hidden');
  });

  it('按了不同意：已接受的申請指向結束申請，待業者接受的申請指向收回申請，兩者都寫業者不能擬定契約', () => {
    expect(backfillObjectedText('accepted')).toContain('業者看不到你的資料，所以不能擬定契約');
    expect(backfillObjectedText('accepted')).toContain('結束申請');
    expect(backfillObjectedText('pending_practice')).toContain('不能擬定契約');
    expect(backfillObjectedText('pending_practice')).toContain('收回申請');
  });
});

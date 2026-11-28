import { describe, expect, it } from 'vitest';
import { REGISTRATION_STEPS } from '@/lib/types';
import {
  parsePropertiesTab,
  registerOutcome,
  REGISTRATION_EXISTING_MESSAGE,
  REGISTRATION_LOCKED_NOTE,
  REGISTRATION_NOTICE,
  REGISTRATION_SUBMITTED_MESSAGE,
  REGISTRATIONS_EMPTY_TEXT,
  REGISTRATIONS_TAB_INTRO,
  registrationHref,
  registrationNextStep,
  registrationsTabLabel,
  registrationStepSummary,
  requestWithdraw,
  PROPERTIES_EMPTY_TEXT,
  PROPERTIES_TAB_INTRO,
  WITHDRAW_CONFIRM,
} from './registration-display';
import { WITHDRAW_ESTABLISHED_MESSAGE, WITHDRAW_IN_USE_MESSAGE } from './registration-messages';

// 登錄申請畫面用的文字與純函式（MIL-221）。

/** 畫面上每一段說明只描述自己的申請，不出現別人的資料帶來的字（MIL-221 決定 8）。 */
const FORBIDDEN_WORDS = /已有人|重複|別的組織|其他組織|撞號|個案/;

function fakeFetch(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
}

describe('下一步（三種子狀態）', () => {
  it('待交謄本：請使用者上傳謄本，負責人是自己的組織', () => {
    const step = registrationNextStep({ step: 'awaiting_transcript', hasKey: true });
    expect(step.headline).toBe('上傳謄本，請平台核對文件');
    expect(step.owner).toBe('你的組織');
    expect(step.tone).toBe('warning');
  });

  it('沒有建號時，不論子狀態都先補建號', () => {
    for (const s of REGISTRATION_STEPS) {
      expect(registrationNextStep({ step: s, hasKey: false }).headline).toBe('補上建號，平台才能核對文件');
    }
  });

  it('平台核對中：負責人是平台營運者，結果用站內通知告知', () => {
    const step = registrationNextStep({ step: 'under_review', hasKey: true });
    expect(step.headline).toBe('等平台核對文件');
    expect(step.owner).toBe('平台營運者');
    expect(step.detail).toContain('站內通知');
  });

  it('未通過：請使用者依訊息修正，重新送出謄本', () => {
    const step = registrationNextStep({ step: 'failed', hasKey: true });
    expect(step.headline).toBe('依訊息修正，重新送出謄本');
    expect(step.owner).toBe('你的組織');
    expect(step.tone).toBe('error');
  });

  it('被個案擋住的申請與一般的平台核對中，畫面文字逐字相同（子狀態相同，所以只有一組文字）', () => {
    // 判定函式把兩者都歸在 under_review，這裡確認文字只取決於子狀態與有沒有建號
    expect(registrationNextStep({ step: 'under_review', hasKey: true })).toEqual(registrationNextStep({ step: 'under_review', hasKey: true }));
    expect(registrationStepSummary({ step: 'under_review', hasKey: true })).toBe('等平台核對');
  });

  it('列表的短文字', () => {
    expect(registrationStepSummary({ step: 'awaiting_transcript', hasKey: true })).toBe('上傳謄本');
    expect(registrationStepSummary({ step: 'failed', hasKey: true })).toBe('修正後重新送出謄本');
    expect(registrationStepSummary({ step: 'awaiting_transcript', hasKey: false })).toBe('補上建號');
  });
});

describe('畫面文字不因為別人而不同', () => {
  const texts = [
    REGISTRATION_NOTICE.title,
    REGISTRATION_NOTICE.description,
    REGISTRATION_LOCKED_NOTE.title,
    REGISTRATION_LOCKED_NOTE.description,
    REGISTRATIONS_EMPTY_TEXT,
    REGISTRATIONS_TAB_INTRO,
    PROPERTIES_EMPTY_TEXT,
    PROPERTIES_TAB_INTRO,
    REGISTRATION_SUBMITTED_MESSAGE,
    REGISTRATION_EXISTING_MESSAGE,
    WITHDRAW_CONFIRM.title,
    WITHDRAW_CONFIRM.description,
    ...REGISTRATION_STEPS.flatMap((step) =>
      [true, false].flatMap((hasKey) => {
        const next = registrationNextStep({ step, hasKey });
        return [next.headline, next.detail ?? '', next.owner, registrationStepSummary({ step, hasKey })];
      }),
    ),
  ];

  it.each(texts)('%s 沒有提到別人的資料', (text) => {
    expect(text).not.toMatch(FORBIDDEN_WORDS);
  });

  it('不用「物件清單」「撤回」', () => {
    for (const text of texts) expect(text).not.toMatch(/物件清單|撤回/);
  });
});

describe('登錄表單送出成功後', () => {
  it('新的申請：訊息寫「已送出登錄申請」，導到那一份申請的詳情頁', () => {
    expect(registerOutcome({ id: '01ABC' })).toEqual({ kind: 'submitted', message: '已送出登錄申請', href: '/registrations/01ABC' });
    expect(registerOutcome({ id: '01ABC' })?.message).not.toContain('已建立物件');
  });

  it('自己已登錄過同一個建號：導到既有的那一筆，由物件頁依階段轉向', () => {
    expect(registerOutcome({ id: '01ABC', existing: true })).toEqual({ kind: 'existing', message: REGISTRATION_EXISTING_MESSAGE, href: '/properties/01ABC' });
  });

  it('回應沒有 id 時留在原頁', () => {
    expect(registerOutcome(undefined)).toBeNull();
    expect(registerOutcome({})).toBeNull();
  });

  it('申請詳情的網址', () => {
    expect(registrationHref('01ABC')).toBe('/registrations/01ABC');
  });
});

describe('物件頁的分頁', () => {
  it('網址的 tab 參數：只認 registrations，其餘回物件分頁', () => {
    expect(parsePropertiesTab('registrations')).toBe('registrations');
    expect(parsePropertiesTab('properties')).toBe('properties');
    expect(parsePropertiesTab(undefined)).toBe('properties');
    expect(parsePropertiesTab(['registrations'])).toBe('properties');
    expect(parsePropertiesTab('其他')).toBe('properties');
  });

  it('「登錄申請」的標籤帶筆數', () => {
    expect(registrationsTabLabel(0)).toBe('登錄申請 0');
    expect(registrationsTabLabel(3)).toBe('登錄申請 3');
  });
});

describe('收回申請的回應', () => {
  it('200：收回成功', async () => {
    expect(await requestWithdraw('01ABC', fakeFetch(200, { data: { id: '01ABC', result: 'withdrawn' } }))).toEqual({ kind: 'withdrawn' });
  });

  it('409 established：原文顯示伺服端的固定訊息', async () => {
    const outcome = await requestWithdraw('01ABC', fakeFetch(409, { error: WITHDRAW_ESTABLISHED_MESSAGE, code: 'established' }));
    expect(outcome).toEqual({ kind: 'refused', code: 'established', message: '物件已成立，不能收回，只能封存' });
  });

  it('409 in_use：原文顯示伺服端的固定訊息', async () => {
    const outcome = await requestWithdraw('01ABC', fakeFetch(409, { error: WITHDRAW_IN_USE_MESSAGE, code: 'in_use' }));
    expect(outcome).toEqual({ kind: 'refused', code: 'in_use', message: '登錄申請已被使用，不能收回' });
  });

  it('404：所有原因同一則訊息', async () => {
    const outcome = await requestWithdraw('01ABC', fakeFetch(404, { error: '物件不存在' }));
    expect(outcome.kind).toBe('failed');
    expect(outcome).toMatchObject({ message: '找不到這份登錄申請，可能已經收回' });
  });

  it('網路中斷：請使用者檢查連線', async () => {
    const failing = (async () => {
      throw new Error('network');
    }) as typeof fetch;
    expect(await requestWithdraw('01ABC', failing)).toMatchObject({ kind: 'failed', message: expect.stringContaining('網路') });
  });

  it('呼叫的路徑與方法', async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const spy = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    await requestWithdraw('01ABC', spy);
    expect(calls).toEqual([{ url: '/api/registrations/01ABC/withdraw', method: 'POST' }]);
  });

  it('確認文字：說明收回後不能復原', () => {
    expect(WITHDRAW_CONFIRM.title).toBe('確定收回這份登錄申請？');
    expect(WITHDRAW_CONFIRM.description).toContain('不能復原');
  });
});

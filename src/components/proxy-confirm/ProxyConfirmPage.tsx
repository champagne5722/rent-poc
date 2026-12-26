'use client';

import { useEffect, useReducer, useRef } from 'react';
import { loadProxyConfirmation, submitProxyAnswer, submitProxyContact, type Answer } from './api';
import ProxyConfirmScreen from './ProxyConfirmScreen';
import { focusFirstContactError } from './ProxyContactFields';
import type { ScreenHandlers } from './screen-types';
import { confirmReducer, contactIssues, initialState, trimmedContact } from './state';

// 代辦申請的公開確認頁（MIL-258 畫面段乙）。網址是 /proxy-confirm/<碼>，屋主沒有帳號，也不必登入。
// 載入時打 GET /api/proxy-confirm/<碼>，確認與否認打同一個碼底下的 confirm 與 decline。
// 不顯示後台的選單與任何登入的入口。已登入的人打開也看到同一個頁面：API 不看登入狀態。
// 頁面不讀也不寫 cookie 與任何瀏覽器儲存，不放第三方的資源與追蹤。

export default function ProxyConfirmPage({ code }: { code: string }) {
  const [state, dispatch] = useReducer(confirmReducer, initialState);
  // 同一個畫面更新之前，連按兩下不會送出兩次
  const inFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void loadProxyConfirmation(code).then((load) => {
      if (!cancelled) dispatch({ type: 'loaded', load });
    });
    return () => {
      cancelled = true;
    };
  }, [code]);

  const submit = (answer: Answer) => {
    if (state.phase !== 'ready' || state.submitting || inFlight.current) return;
    if (answer === 'confirmed' ? !state.consented || state.step !== 'choose' : state.step !== 'decline') return;
    const { view } = state;
    // 委託管理申請：屋主要填三項，不合格就不送出（MIL-265）
    const withContact = answer === 'confirmed' && view.kind === 'management';
    if (withContact) {
      const errors = contactIssues(state.contact);
      if (Object.keys(errors).length > 0) {
        dispatch({ type: 'contactInvalid', errors });
        focusFirstContactError(errors);
        return;
      }
    }
    inFlight.current = true;
    dispatch({ type: 'submitting', answer });
    void submitProxyAnswer(code, view, answer, withContact ? trimmedContact(state.contact) : undefined)
      .then(async (result) => {
        dispatch({ type: 'answered', result });
        // 409：告知或確認文字的版本過期。重新讀一次，請對方從頭再讀。
        if (result.kind === 'stale') dispatch({ type: 'reloaded', load: await loadProxyConfirmation(code) });
      })
      .catch(() => dispatch({ type: 'reloaded', load: { kind: 'failed' } }))
      .finally(() => {
        inFlight.current = false;
      });
  };

  const submitContact = () => {
    if (state.phase !== 'contact' || state.submitting || inFlight.current || !state.consented) return;
    const errors = contactIssues(state.contact);
    if (Object.keys(errors).length > 0) {
      dispatch({ type: 'contactInvalid', errors });
      focusFirstContactError(errors);
      return;
    }
    inFlight.current = true;
    dispatch({ type: 'submittingContact' });
    void submitProxyContact(code, state.view, trimmedContact(state.contact))
      .then(async (result) => {
        dispatch({ type: 'answeredContact', result });
        // 409：告知版本過期。重新讀一次，請對方從頭再讀。
        if (result.kind === 'stale') dispatch({ type: 'reloaded', load: await loadProxyConfirmation(code) });
      })
      .catch(() => dispatch({ type: 'reloaded', load: { kind: 'failed' } }))
      .finally(() => {
        inFlight.current = false;
      });
  };

  const handlers: ScreenHandlers = {
    onConsent: (checked) => dispatch({ type: 'consent', checked }),
    onConfirm: () => submit('confirmed'),
    onStartDecline: () => dispatch({ type: 'startDecline' }),
    onSubmitDecline: () => submit('declined'),
    onBack: () => dispatch({ type: 'back' }),
    onReload: () => window.location.reload(),
    onContactChange: (key, value) => dispatch({ type: 'contact', key, value }),
    onContactBlur: (key) => dispatch({ type: 'contactBlur', key }),
    onSubmitContact: submitContact,
  };

  return <ProxyConfirmScreen state={state} handlers={handlers} />;
}

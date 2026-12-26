'use client';

import { useEffect, useReducer, useRef } from 'react';
import { loadConfirmation, scanPath, submitAnswer, type Answer } from './api';
import OfficialConfirmScreen from './OfficialConfirmScreen';
import type { ScreenHandlers } from './screen-types';
import { confirmReducer, initialState } from './state';

// 紙本簽署的公開確認頁（MIL-250 畫面段乙，驗收 6 到 10）。網址是 /confirm/<碼>，對方沒有帳號，也不必登入。
// 載入時打 GET /api/paper-confirm/<碼>，確認與否認打同一個碼底下的 confirm 與 decline。
// 不顯示後台的選單與任何登入的入口。已登入的人打開也看到同一個頁面：API 不看登入狀態，帶不帶 cookie 都不影響畫面。
// 頁面不放第三方的資源與追蹤。掃描檔的連結是同網域的相對路徑，碼不會帶到別的網域。

export default function ConfirmPage({ code }: { code: string }) {
  const [state, dispatch] = useReducer(confirmReducer, initialState);
  // 同一個畫面更新之前，連按兩下不會送出兩次
  const inFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void loadConfirmation(code).then((load) => {
      if (!cancelled) dispatch({ type: 'loaded', load });
    });
    return () => {
      cancelled = true;
    };
  }, [code]);

  const handlers: ScreenHandlers = {
    onAcknowledge: (checked) => dispatch({ type: 'acknowledge', checked }),
    onStart: (answer: Answer) => dispatch({ type: 'start', answer }),
    onReason: (reason) => dispatch({ type: 'reason', reason }),
    onBack: () => dispatch({ type: 'back' }),
    onReload: () => window.location.reload(),
    onSubmit: () => {
      if (state.phase !== 'ready' || !state.review || state.review.submitting || inFlight.current) return;
      const { view, review } = state;
      inFlight.current = true;
      dispatch({ type: 'submitting' });
      void submitAnswer(code, view, review.answer, review.reason)
        .then((result) => dispatch({ type: 'answered', result }))
        .finally(() => {
          inFlight.current = false;
        });
    },
  };

  return <OfficialConfirmScreen scanHref={scanPath(code)} state={state} handlers={handlers} />;
}

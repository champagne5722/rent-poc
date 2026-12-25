'use client';

import { useEffect, useReducer, useRef, useState } from 'react';
import {
  PAPER_CONFIRM_FAKE_DELAY_MS,
  PAPER_CONFIRM_INVALID_MESSAGE,
  PAPER_CONFIRM_RELOAD_DELAY_MS,
  PAPER_CONFIRM_SCAN_HREF,
  PAPER_CONFIRM_STALE_MESSAGE,
  paperConfirmDemoView,
  paperConfirmFakeResult,
  paperConfirmSituationOf,
  type PaperConfirmSituation,
} from '@/lib/design-system/prototype-paper-confirm';
import { parseView, type Answer, type AnswerResult, type PageLoad } from './api';
import OfficialConfirmScreen from './OfficialConfirmScreen';
import type { ScreenHandlers, ScreenState } from './screen-types';
import { confirmReducer, initialState } from './state';

// 紙本簽署確認頁的展示站原型（#1537）：同一個畫面元件（OfficialConfirmScreen）、同一個狀態轉移（confirmReducer），只有資料與送出是假的。
// 載入用假資料（不打 GET /api/paper-confirm），送出等一下再回假的結果（不打 POST）；掃描檔的連結開啟展示站的示範合約。
// 送出中不能重複送出，也不能返回（和正式頁同一個 reducer 與同一個 inFlight 擋法）。
// 換狀況就整個重新開始（外層用狀況當 key）：上一種狀況的勾選、選擇與原因不留下來。

const noop = () => undefined;
/** 假的載入中不接受任何操作。 */
const NO_HANDLERS: ScreenHandlers = { onAcknowledge: noop, onStart: noop, onReason: noop, onBack: noop, onSubmit: noop, onReload: noop };

/** 這一種狀況進頁時的載入結果。 */
function loadOf(situation: PaperConfirmSituation): PageLoad | null {
  const view = paperConfirmDemoView(situation);
  // 資料的形狀照正式頁的檢查走一遍：形狀不對時，和正式頁一樣是載入失敗
  const checked = view ? parseView(view) : null;
  if (checked) return { kind: 'ready', view: checked };
  if (situation === 'invalid') return { kind: 'invalid', message: PAPER_CONFIRM_INVALID_MESSAGE };
  if (situation === 'failed') return { kind: 'failed' };
  return null;
}

/** 這一種狀況進頁時的畫面。載入中停在骨架，不再往下走。 */
export function initialScreen(situation: PaperConfirmSituation): ScreenState {
  const load = loadOf(situation);
  return load ? confirmReducer(initialState, { type: 'loaded', load }) : initialState;
}

function fakeAnswer(situation: PaperConfirmSituation, answer: Answer, attempt: number): Promise<AnswerResult> {
  const result = paperConfirmFakeResult(situation, PAPER_CONFIRM_STALE_MESSAGE, attempt);
  return new Promise((resolve) => {
    setTimeout(() => resolve(result.kind === 'done' ? { kind: 'done', outcome: answer } : result), PAPER_CONFIRM_FAKE_DELAY_MS);
  });
}

function Flow({ situation, onReload }: { situation: PaperConfirmSituation; onReload: () => void }) {
  const [state, dispatch] = useReducer(confirmReducer, situation, initialScreen);
  // 同一個畫面更新之前，連按兩下不會送出兩次
  const inFlight = useRef(false);
  // 這個畫面第幾次送出：送出失敗的狀況第一次失敗，再按一次成功
  const attempts = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const handlers: ScreenHandlers = {
    onAcknowledge: (checked) => dispatch({ type: 'acknowledge', checked }),
    onStart: (answer) => dispatch({ type: 'start', answer }),
    onReason: (reason) => dispatch({ type: 'reason', reason }),
    onBack: () => dispatch({ type: 'back' }),
    onReload,
    onSubmit: () => {
      if (state.phase !== 'ready' || !state.review || state.review.submitting || inFlight.current) return;
      const { answer } = state.review;
      inFlight.current = true;
      attempts.current += 1;
      dispatch({ type: 'submitting' });
      void fakeAnswer(situation, answer, attempts.current)
        .then((result) => {
          if (alive.current) dispatch({ type: 'answered', result });
        })
        .finally(() => {
          inFlight.current = false;
        });
    },
  };

  return <OfficialConfirmScreen scanHref={PAPER_CONFIRM_SCAN_HREF} state={state} handlers={handlers} embedded />;
}

export default function PrototypeFlow({ state }: { state?: string | string[] }) {
  const situation = paperConfirmSituationOf(state);
  // run 變了就整個重新開始；reloading 是「重新整理頁面」之後假的載入中
  const [run, setRun] = useState(0);
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    if (!reloading) return;
    const timer = setTimeout(() => {
      setRun((n) => n + 1);
      setReloading(false);
    }, PAPER_CONFIRM_RELOAD_DELAY_MS);
    return () => clearTimeout(timer);
  }, [reloading]);

  if (reloading) return <OfficialConfirmScreen scanHref={PAPER_CONFIRM_SCAN_HREF} state={initialState} handlers={NO_HANDLERS} embedded />;
  return <Flow key={`${situation}-${run}`} situation={situation} onReload={() => setReloading(true)} />;
}

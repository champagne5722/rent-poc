'use client';

import { useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';

// 操作結果與焦點（#1566）：被刪的那一列或那個框、按過的重新讀取按鈕不見了，焦點移到結果文字，輔助科技讀出焦點所在的文字。
// 「要刪除才能送簽」的清單、合約頁面上的簽名框與重新讀取共用這一份，不各寫一份。
// 不是 live region：每頁只留一個，由使用的頁面決定（frontend-guidance 的 A8）。

export function useRemovalNotice() {
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const [notice, setNotice] = useState('');
  /** 先把新的文字畫出來再移焦點，否則焦點落在空的或上一次的文字上。remove 裡可以一併設定結果欄放在哪裡。 */
  const removeWithNotice = (name: string, remove: () => void) => {
    flushSync(() => {
      remove();
      setNotice(`已刪除${name}`);
    });
    noticeRef.current?.focus();
  };
  /** 結果文字不再適用時清掉，例如接著新增了簽名框。 */
  const clearNotice = () => setNotice('');
  return { noticeRef, notice, removeWithNotice, clearNotice };
}

export function ResultNotice({ noticeRef, notice }: { noticeRef: RefObject<HTMLParagraphElement | null>; notice: string }) {
  return (
    <p ref={noticeRef} tabIndex={-1} className="text-sm text-muted-foreground empty:sr-only">
      {notice}
    </p>
  );
}

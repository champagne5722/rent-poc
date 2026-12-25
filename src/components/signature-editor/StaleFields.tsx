'use client';

import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { signerRoleTitle, type ContractType } from '@/lib/labels';
import type { StaleSignatureField } from '@/lib/signature-fields-check';

// 不會被接受的簽名框（#1536）：落在不存在的頁上（預覽上看不到），或簽署人不是這份合約的席位。
// 哪些框算，由規則層的 staleSignatureFields 判斷，和送簽前檢查同一份。只列出，使用者按下才刪。
export default function StaleFields({ stale, contractType, onRemove }: { stale: readonly StaleSignatureField[]; contractType: ContractType; onRemove: (id: string) => void }) {
  const titleId = useId();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const [notice, setNotice] = useState('');
  return (
    <>
      {/* 刪除之後那一列不見了，焦點移到這裡，輔助科技讀出焦點所在的文字。不是 live region：每頁只留一個，由使用的頁面決定（frontend-guidance 的 A8） */}
      <p ref={noticeRef} tabIndex={-1} className="text-sm text-muted-foreground empty:sr-only">
        {notice}
      </p>
      {stale.length > 0 && (
        <Alert variant="destructive" role="group" aria-labelledby={titleId}>
          <AlertTitle id={titleId}>{stale.length} 個簽名框要刪除才能送簽</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {stale.map(({ field, reason }) => {
                const name = `第 ${field.page + 1} 頁${signerRoleTitle(field.signer, contractType)}的簽名框`;
                return (
                  <li key={field.id} className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0">{reason}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`刪除${name}`}
                      onClick={() => {
                        // 先把新的文字畫出來再移焦點，否則焦點落在空的或上一次的文字上
                        flushSync(() => {
                          onRemove(field.id);
                          setNotice(`已刪除${name}`);
                        });
                        noticeRef.current?.focus();
                      }}
                    >
                      刪除
                    </Button>
                  </li>
                );
              })}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

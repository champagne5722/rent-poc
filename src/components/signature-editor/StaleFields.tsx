'use client';

import { useId } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { signerRoleTitle, type ContractType } from '@/lib/labels';
import type { StaleSignatureField } from '@/lib/signature-fields-check';
import { RemovalNotice, useRemovalNotice } from './RemovalNotice';

// 不會被接受的簽名框（#1536）：落在不存在的頁上（預覽上看不到），或簽署人不是這份合約的席位。
// 哪些框算，由規則層的 staleSignatureFields 判斷，和送簽前檢查同一份。只列出，使用者按下才刪。
export default function StaleFields({ stale, contractType, onRemove }: { stale: readonly StaleSignatureField[]; contractType: ContractType; onRemove: (id: string) => void }) {
  const titleId = useId();
  const { noticeRef, notice, removeWithNotice } = useRemovalNotice();
  const baseNames = stale.map(({ field }) => `第 ${field.page + 1} 頁${signerRoleTitle(field.signer, contractType)}的簽名框`);
  /** 同一頁、同一位簽署人有兩個以上時加序號，每顆刪除按鈕的名稱才不同。寫法和合約頁上的框相同。 */
  const nameAt = (index: number) => {
    const name = baseNames[index];
    return baseNames.filter((n) => n === name).length > 1 ? `${name}（${baseNames.slice(0, index + 1).filter((n) => n === name).length}）` : name;
  };
  return (
    <>
      <RemovalNotice noticeRef={noticeRef} notice={notice} />
      {stale.length > 0 && (
        <Alert variant="destructive" role="group" aria-labelledby={titleId}>
          <AlertTitle id={titleId}>{stale.length} 個簽名框要刪除才能送簽</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {stale.map(({ field, reason }, index) => {
                const name = nameAt(index);
                return (
                  <li key={field.id} className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0">{reason}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`刪除${name}`}
                      onClick={() => removeWithNotice(name, () => onRemove(field.id))}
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

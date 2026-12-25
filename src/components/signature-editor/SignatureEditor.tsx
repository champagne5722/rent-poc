'use client';

import { useEffect, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Spinner } from '@/components/reui/official/ui/spinner';
import type { ContractType } from '@/lib/labels';
import type { SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import type { PdfPageMap } from '@/lib/pdf-layout';
import { canPlaceSignatureFields, staleSignatureFields } from '@/lib/signature-fields-check';
import type { SeatView } from '@/lib/signature-routing';
import type { SignatureField } from '@/lib/types';
import { focusIsFree, reloadResultShown } from './pdf-reload';
import { ResultNotice } from './ResultNotice';
import EditorPages, { type ChangeFields } from './EditorPages';
import StaleFields from './StaleFields';
import { usePdfPages } from './use-pdf-pages';

export { default as SeatSummary } from './SeatSummary';

// 簽名框編輯器（#950、#1536）：在合約 PDF 的預覽上放每位簽署人的簽名框。
// 獨立的元件（ADR-0121 決議 3）：輸入只有資料與回呼，不知道自己放在哪一頁，也不存檔。
// 不得匯入 antd、src/components/reui/ui/ 的自製元件、舊主題與任何頁面的元件，由 signature-editor.test.ts 讀檔檢查。
// - 每個簽署席位至少一個簽名框才算完成；SeatSummary 列出每位簽署人的數量，由使用的頁面決定放哪裡。
// - 紙本簽署不需要簽名框：印出的 PDF 有「立契約書人」簽署欄，只顯示預覽。
// - 還沒選簽署方式（#1137）：只顯示預覽，不能放簽名框。複製來的草稿已有的簽名框留在資料裡，選線上之後才畫出來。

export interface SignatureEditorProps {
  /** 合約 PDF 的網址。內容變了就換網址（例如加版本參數），編輯器會重新讀。還沒有網址時是 null，顯示載入中。 */
  source: string | null;
  fields: SignatureField[];
  /** 簽署序列的席位。分流條件算不出序列時是 null，不能放框。 */
  seats: readonly SeatView[] | null;
  /** 說明裡簽署人的稱謂依合約類型。 */
  contractType: ContractType;
  /** 簽署方式。只有線上能放簽名框；紙本與還沒選（null）只看預覽。 */
  method: SigningMethodChoice | null;
  readOnly: boolean;
  onChange: (next: SignatureField[]) => void;
  /** PDF 讀完回報頁面地圖（簽名頁與現況確認附件頁）。必須是穩定的函式。 */
  onPageMap?: (pages: PdfPageMap) => void;
}

// 讀取中仍留在畫面上（只改文字、不重複觸發），按鈕才不會在按下的瞬間消失而丟掉鍵盤焦點。
function ReloadButton({ reloading, onReload }: { reloading: boolean; onReload: (focusWasHere: boolean) => void }) {
  return (
    <Button type="button" size="sm" variant="outline" aria-disabled={reloading} onClick={(e) => !reloading && onReload(typeof document !== 'undefined' && document.activeElement === e.currentTarget)}>
      {reloading ? '重新讀取中…' : '重新讀取'}
    </Button>
  );
}

export default function SignatureEditor({ source, fields, seats, contractType, method, readOnly, onChange, onPageMap }: SignatureEditorProps) {
  const { pages, pageMap, current, error, reload, reloading } = usePdfPages(source, onPageMap);
  // 在「重新讀取」上按下時記住是哪個來源；讀完的當下焦點沒人要才移到結果文字，別處有焦點就不搶（#1566）
  const [pending, setPending] = useState<string | null>(null);
  const reloadNoticeRef = useRef<HTMLParagraphElement>(null);
  const reloaded = reloadResultShown({ pending, source, error, reloading, current });
  useEffect(() => {
    if (reloaded && focusIsFree(document.activeElement)) reloadNoticeRef.current?.focus();
  }, [reloaded]);
  const reloadFrom = (focusWasHere: boolean) => {
    setPending(focusWasHere ? source : null);
    reload();
  };
  // 還沒重新渲染就連續改兩次時，第二次接著第一次的結果
  const latest = useRef(fields);
  useEffect(() => {
    latest.current = fields;
  }, [fields]);
  const change: ChangeFields = (update) => {
    latest.current = update(latest.current);
    onChange(latest.current);
  };

  const editable = canPlaceSignatureFields(readOnly, method);
  const stale = editable ? staleSignatureFields(fields, { pageCount: current && pageMap ? pageMap.pageCount : null, seats, contractType }) : [];

  return (
    <div className="flex flex-col gap-3">
      <ResultNotice noticeRef={reloadNoticeRef} notice={reloaded ? '合約已重新讀取' : ''} />
      {editable && <StaleFields stale={stale} contractType={contractType} onRemove={(id) => change((all) => all.filter((f) => f.id !== id))} />}
      {pages ? (
        <>
          <div className="flex min-h-6 flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-busy={!current && (!error || reloading)}>
            <p>{error && !reloading ? '預覽沒有更新，畫面上是上一次讀到的合約。' : current ? ' ' : '預覽更新中…'}</p>
            {error && <ReloadButton reloading={reloading} onReload={reloadFrom} />}
          </div>
          <EditorPages pages={pages} pageMap={pageMap} fields={readOnly || method !== null ? fields : []} seats={seats} editable={editable} change={change} />
        </>
      ) : error ? (
        <Alert variant="destructive">
          <AlertTitle>合約預覽讀不到</AlertTitle>
          <AlertDescription>
            <p>網路可能暫時不通，或合約還沒準備好。{editable && '你放好的簽名框都還在。'}按「重新讀取」再試一次。</p>
            <ReloadButton reloading={reloading} onReload={reloadFrom} />
          </AlertDescription>
        </Alert>
      ) : (
        <div role="progressbar" aria-label="載入合約 PDF" className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden role={undefined} aria-label={undefined} /> 載入合約 PDF…
        </div>
      )}
    </div>
  );
}

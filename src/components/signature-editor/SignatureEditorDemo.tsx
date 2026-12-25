'use client';

import { useState } from 'react';
import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/reui/official/ui/card';
import type { PdfPageMap } from '@/lib/pdf-layout';
import { canPlaceSignatureFields } from '@/lib/signature-fields-check';
import SignatureEditor, { SeatSummary, type SignatureEditorProps } from './SignatureEditor';

export type SignatureEditorDemoProps = Omit<SignatureEditorProps, 'onChange' | 'onPageMap'> & {
  title: string;
  /** 有值時多一顆「換一份合約」：按了就換成這個網址（每次加版本參數），用來看換來源之後的預覽。 */
  otherSource?: string;
};

// 展示站的示範（#1536）：把編輯器與簽署人清單接在一起，變更只留在這個畫面，不存檔。
export default function SignatureEditorDemo({ title, fields: initial, otherSource, source: first, ...props }: SignatureEditorDemoProps) {
  const [fields, setFields] = useState(initial);
  const [pageMap, setPageMap] = useState<PdfPageMap | null>(null);
  const [version, setVersion] = useState(0);
  const source = otherSource && version > 0 ? `${otherSource}?v=${version}` : first;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {canPlaceSignatureFields(props.readOnly, props.method) && props.seats && <SeatSummary seats={props.seats} fields={fields} pages={pageMap} />}
        {otherSource && (
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => setVersion((v) => v + 1)}>
              換一份合約
            </Button>
          </div>
        )}
        <SignatureEditor {...props} source={source} fields={fields} onChange={setFields} onPageMap={setPageMap} />
      </CardContent>
    </Card>
  );
}

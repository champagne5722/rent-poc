'use client';

import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/reui/official/ui/card';
import type { PdfPageMap } from '@/lib/pdf-layout';
import { canPlaceSignatureFields } from '@/lib/signature-fields-check';
import SignatureEditor, { SeatSummary, type SignatureEditorProps } from './SignatureEditor';

export type SignatureEditorDemoProps = Omit<SignatureEditorProps, 'onChange' | 'onPageMap'> & { title: string };

// 展示站的示範（#1536）：把編輯器與簽署人清單接在一起，變更只留在這個畫面，不存檔。
export default function SignatureEditorDemo({ title, fields: initial, ...props }: SignatureEditorDemoProps) {
  const [fields, setFields] = useState(initial);
  const [pageMap, setPageMap] = useState<PdfPageMap | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {canPlaceSignatureFields(props.readOnly, props.method) && props.seats && <SeatSummary seats={props.seats} fields={fields} pages={pageMap} />}
        <SignatureEditor {...props} fields={fields} onChange={setFields} onPageMap={setPageMap} />
      </CardContent>
    </Card>
  );
}

'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import SignatureEditorDemo from '@/components/signature-editor/SignatureEditorDemo';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { signatureEditorDemo, signatureEditorPrototype } from '@/lib/design-system/prototype-signature-editor';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 展示站的簽名框編輯器（#1536）：示範合約與示範席位，不讀資料庫、不存檔。只選版型並傳資料（G5）。
export default function SignatureEditorPrototype({ state, forbidden = false }: { state?: string | string[]; forbidden?: boolean }) {
  const { id, ...demo } = signatureEditorDemo(state);
  return <PrototypeTemplate {...signatureEditorPrototype(state)} content={<SignatureEditorDemo key={id} {...demo} />} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}

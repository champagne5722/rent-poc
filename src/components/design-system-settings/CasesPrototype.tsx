'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { caseDetailPrototype, prototypeDocument, prototypeListRow } from '@/lib/design-system/prototype-case-detail';
import { NEW_CASE_ID, casePagePrototype, casesPrototype } from '@/lib/design-system/prototype-cases';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 案件的原型（#1222、#1353）：假資料，不讀資料庫。只選版型並傳資料（G5）。
// 沒有 caseId 是列表；caseId 是案件詳情（「新增案件」是寫明尚未製作的暫用頁）；documentId 是文件項目連到的暫用頁。
export default function CasesPrototype({
  forbidden = false,
  state,
  tab,
  caseId,
  documentId,
}: {
  forbidden?: boolean;
  state?: string | string[];
  tab?: string | string[];
  caseId?: string;
  documentId?: string;
}) {
  const view =
    documentId !== undefined
      ? prototypeDocument(documentId)
      : caseId === undefined
        ? casesPrototype(state, prototypeListRow)
        : caseId === NEW_CASE_ID
          ? casePagePrototype(caseId)
          : caseDetailPrototype(caseId, state, tab);
  return <PrototypeTemplate {...view} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}

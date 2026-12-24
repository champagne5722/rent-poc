'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { createCaseDialog } from '@/lib/design-system/prototype-case-create';
import { caseDetailPrototype, prototypeDocument, prototypeListRow } from '@/lib/design-system/prototype-case-detail';
import { NEW_CASE_ID, casesPrototype, casesPrototypeHref, prototypeViewerOf } from '@/lib/design-system/prototype-cases';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 案件的原型（#1222、#1353、#1354）：假資料，不讀資料庫。只選版型並傳資料（G5）。
// 沒有 caseId 是列表，頁首的「新增案件」打開對話框（FormDialogTemplate，資料在 prototype-case-create.ts）；caseId 是 new 時是列表加上打開的對話框，state 是對話框的狀況；
// 其他 caseId 是案件詳情；documentId 是文件項目連到的暫用頁。viewer 是列表由誰看（業者或自租的屋主，#1468）；詳情由案件決定，不讀它。
export default function CasesPrototype({
  forbidden = false,
  state,
  tab,
  caseId,
  documentId,
  viewer,
}: {
  forbidden?: boolean;
  state?: string | string[];
  tab?: string | string[];
  caseId?: string;
  documentId?: string;
  viewer?: string | string[];
}) {
  const notice = forbidden ? FORBIDDEN_NOTICE : undefined;
  if (documentId !== undefined) return <PrototypeTemplate {...prototypeDocument(documentId)} account={ACCOUNT} notice={notice} />;
  if (caseId !== undefined && caseId !== NEW_CASE_ID) return <PrototypeTemplate {...caseDetailPrototype(caseId, state, tab)} account={ACCOUNT} notice={notice} />;
  const creating = caseId === NEW_CASE_ID;
  const seenBy = prototypeViewerOf(viewer);
  return (
    <PrototypeTemplate
      {...casesPrototype(creating ? undefined : state, prototypeListRow, creating ? state : undefined, seenBy)}
      account={ACCOUNT}
      notice={notice}
      listDialog={{ ...createCaseDialog(creating ? state : undefined, creating, casesPrototypeHref(seenBy)), resetKey: creating ? `new-${String(state)}` : 'list' }}
    />
  );
}

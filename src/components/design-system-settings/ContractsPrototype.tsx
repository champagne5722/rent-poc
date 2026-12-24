'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { prototypeDocument } from '@/lib/design-system/prototype-case-detail';
import { contractCaseOf } from '@/lib/design-system/prototype-contract-case';
import { contractDocPrototype } from '@/lib/design-system/prototype-contract-doc';
import { contractDraftPrototype, type ContractParams } from '@/lib/design-system/prototype-contract-draft';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 屋主自租簽約流程的原型（#1468）：合約文件頁（詳情）與擬約頁（整頁表單）。假資料，不讀資料庫、不寫入資料。只選版型並傳資料（G5）。
// 案件詳情的文件項目連到這裡；不是租賃案件的住宅租賃契約書時，沿用寫明「尚未製作」的暫用頁（prototypeDocument）。
export default function ContractsPrototype({ forbidden = false, documentId, page, params = {} }: { forbidden?: boolean; documentId: string; page: 'doc' | 'draft'; params?: ContractParams }) {
  const notice = forbidden ? FORBIDDEN_NOTICE : undefined;
  if (!contractCaseOf(documentId)) return <PrototypeTemplate {...prototypeDocument(documentId)} account={ACCOUNT} notice={notice} />;
  const props = page === 'draft' ? contractDraftPrototype(documentId, params) : contractDocPrototype(documentId, params);
  return <PrototypeTemplate {...props} account={ACCOUNT} notice={notice} />;
}

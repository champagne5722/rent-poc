'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { casePagePrototype, casesPrototype } from '@/lib/design-system/prototype-cases';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 案件列表的原型（#1222）：假資料，不讀資料庫。只選版型並傳資料（G5）。
// caseId：點一列或按「新增案件」之後的暫用頁；沒有寫是列表。
export default function CasesPrototype({ forbidden = false, state, caseId }: { forbidden?: boolean; state?: string | string[]; caseId?: string }) {
  const view = caseId === undefined ? casesPrototype(state) : casePagePrototype(caseId);
  return <PrototypeTemplate {...view} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}

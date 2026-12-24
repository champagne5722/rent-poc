'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { propertyNewPrototype } from '@/lib/design-system/prototype-property-new';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 登錄物件的原型（#1354）：表單頁的第一頁。假資料，不讀資料庫、不寫入資料。只選版型並傳資料（G5）。
// state 是要看的狀況：invalid、submitting、failed、forbidden；沒有或不認得時是一般。
export default function PropertiesPrototype({ forbidden = false, state }: { forbidden?: boolean; state?: string | string[] }) {
  return <PrototypeTemplate {...propertyNewPrototype(state)} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}

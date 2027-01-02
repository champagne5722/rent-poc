'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import SecondAdminDemo from '@/components/second-admin/SecondAdminDemo';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { secondAdminHref, secondAdminPrototype, secondAdminView, type SecondAdminParams } from '@/lib/design-system/prototype-second-admin';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 只有一位管理員的提醒的原型（#1788）：假資料，不讀資料庫。只選版型並傳資料（G5）。params 是已經解析好的一種組合。
export default function SecondAdminPrototype({ params, forbidden = false }: { params: SecondAdminParams; forbidden?: boolean }) {
  return (
    <PrototypeTemplate
      {...secondAdminPrototype(params)}
      content={<SecondAdminDemo key={secondAdminHref(params)} view={secondAdminView(params)} />}
      account={ACCOUNT}
      notice={forbidden ? FORBIDDEN_NOTICE : undefined}
    />
  );
}

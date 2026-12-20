import type { ReactNode } from 'react';
import { ItemGroup } from '@/components/reui/ui/item';

// 組合元件：列的清單（#1130）。固定的清單語意與名稱，列由 ListRow 提供。
export default function RowGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ItemGroup aria-label={label} className="px-(--content-padding-x) py-2">
      {children}
    </ItemGroup>
  );
}

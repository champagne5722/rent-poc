// 麵包屑：官方元件原樣使用，只在最前面補上更上層。後台共用的外框（page-shell.tsx）目前只收一個上層，
// 而後台的規則是「列表名稱 › 上層 › 這一筆的名稱」，至多三層，所以在原型這裡補，不改正式程式。
import { createContext, use, type ComponentProps } from 'react';
import Link from 'next/link';
import { BreadcrumbItem, BreadcrumbLink, BreadcrumbList as OfficialList, BreadcrumbSeparator } from '@/components/reui/official/ui/breadcrumb';

export * from '@/components/reui/official/ui/breadcrumb';

export const Above = createContext<{ label: string; href: string } | null>(null);

export function BreadcrumbList({ children, ...props }: ComponentProps<typeof OfficialList>) {
  const above = use(Above);
  return (
    <OfficialList {...props}>
      {above && (
        <>
          <BreadcrumbItem className="hidden md:block">
            <BreadcrumbLink asChild>
              <Link href={above.href}>{above.label}</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator className="hidden md:block" />
        </>
      )}
      {children}
    </OfficialList>
  );
}

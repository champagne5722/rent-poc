import { Fragment } from 'react';
import Link from 'next/link';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/reui/ui/breadcrumb';
import ModeSwitch, { type ModeSwitchProps } from './ModeSwitch';
import type { Breadcrumb as Crumb } from './PageFrame';
import ThemeSwitch from './ThemeSwitch';
import type { DsTheme } from './theme';

// 展示站專用的一列（#1222）：應用組合的 ReUI 版整頁是官方外框，頁首照官方只放標題與動作，
// 回設計系統的路、尺寸切換、勾選方式切換移到內容的最下面，不干擾和官方原圖的對照。
export default function ShowcaseBar({ title, crumb, theme, modes }: { title: string; crumb: Omit<Crumb, 'current'>; theme: DsTheme; modes?: ModeSwitchProps }) {
  return (
    <div data-slot="showcase-bar" className="mt-auto flex flex-wrap items-center gap-2 border-t px-4 py-3 lg:px-6">
      <Breadcrumb aria-label="展示站的位置" className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          {[{ label: crumb.label, href: crumb.href }, ...(crumb.trail ?? [])].map((step) => (
            <Fragment key={step.href}>
              <BreadcrumbItem className="shrink-0">
                <BreadcrumbLink asChild>
                  <Link href={step.href}>{step.label}</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
            </Fragment>
          ))}
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate">{title}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <div className="flex shrink-0 items-center gap-2">
        {modes && <ModeSwitch {...modes} />}
        <ThemeSwitch theme={theme} />
      </div>
    </div>
  );
}

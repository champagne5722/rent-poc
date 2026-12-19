'use client';

import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/ui/tabs';
import { CASE_TAB_PARAM } from '@/lib/case-detail/tabs';
import type { CaseTabKey, CaseTabSpec } from '@/lib/case-detail-tabs';

// 新版案件詳情的頂層頁籤列（#1046，backoffice-ui「頁籤」：2 到 6 個，標籤 2 到 6 個中文字，並列關係）。
// 目前的頁籤寫進網址的 tab 參數，重新整理與分享連結時停在同一個頁籤；網址在頁內換掉（例如下一步的連結）時跟著走。
// 沒有顯示的頁籤不會傳進來，所以它的內容不掛載，也不呼叫它的 API。這個元件只在有 2 個以上頁籤時使用。

export interface CaseDetailTabsProps {
  specs: readonly CaseTabSpec[];
  defaultKey: CaseTabKey;
  /** 每個頁籤的內容。頁籤內的區段由上而下，區段之間用 gap-8。 */
  panes: Readonly<Record<CaseTabKey, ReactNode>>;
}

/** 網址的 tab 參數對得上某個頁籤就用它，否則開預設頁籤。 */
export function resolveCaseTab(tabs: readonly CaseTabSpec[], param: string | null, defaultKey: CaseTabKey): CaseTabKey {
  return (tabs.find((t) => t.key === param) ?? tabs.find((t) => t.key === defaultKey) ?? tabs[0]).key;
}

/**
 * 把頁籤寫進網址的 tab 參數，不重新載入伺服器資料。
 * 第一個參數必須是 null：window.history.state 帶 Next.js 的內部鍵時，Next.js 會把這個呼叫當成自己發出的，
 * 不更新 router 內部的網址，之後 router.refresh() 就用舊網址把 tab 參數洗掉。
 */
function writeTabToUrl(key: CaseTabKey): void {
  const url = new URL(window.location.href);
  url.searchParams.set(CASE_TAB_PARAM, key);
  window.history.replaceState(null, '', url);
}

export default function CaseDetailTabs({ specs, defaultKey, panes }: CaseDetailTabsProps) {
  const searchParams = useSearchParams();
  const fromUrl = resolveCaseTab(specs, searchParams.get(CASE_TAB_PARAM), defaultKey);
  const [active, setActive] = useState<CaseTabKey>(fromUrl);
  // 網址在頁內換掉或上一頁時跟著網址走。網址變了就在這次渲染內改，不用 effect
  const [seenUrl, setSeenUrl] = useState<CaseTabKey>(fromUrl);
  if (seenUrl !== fromUrl) {
    setSeenUrl(fromUrl);
    setActive(fromUrl);
  }

  return (
    <Tabs
      value={active}
      onValueChange={(value) => {
        const key = value as CaseTabKey;
        setActive(key);
        writeTabToUrl(key);
      }}
      className="gap-6"
    >
      <TabsList variant="line" aria-label="案件內容" className="h-10 w-full justify-start border-b">
        {specs.map((t) => (
          <TabsTrigger key={t.key} value={t.key} className="min-h-9 flex-none px-3 text-sm">
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {specs.map((t) => (
        <TabsContent key={t.key} value={t.key} className="flex flex-col gap-8">
          {panes[t.key]}
        </TabsContent>
      ))}
    </Tabs>
  );
}

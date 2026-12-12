'use client';

import { Col, Flex, Row, Tabs } from 'antd';
import { useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import PageHeader, { type PageHeaderProps } from './PageHeader';

// 詳情頁版型（MIL-175、ADR-0090、#259）：頁首、提醒、「下一步」區塊，其下是內容。
// 內容有兩種寫法，只能選一種：
// 1. 單欄或兩欄：children 是主要內容，aside 是屬性側欄，wide 是橫跨全寬的區段。
// 2. 頂層頁籤：傳 tabs。頁籤列在「下一步」之下，橫跨全寬，沒有底色。用頁籤時不畫側欄，型別不接受 aside 與 wide。
// 只組合 antd 的 Flex、Row、Col、Tabs 與 PageHeader，不覆寫外觀。參考 ant-design-pro 的 profile/advanced，
// 只取版面的組合：頁首在上，狀態與下一步緊接在下。
// 標記為 client component：PageHeader 用了 @ant-design/icons；server component 仍然能渲染它。
// 資料與操作由頁面決定，這個元件只排版。用法見 docs/ui/composite-components.md。

/** 頁籤的網址參數名稱。重新整理與分享連結時停在同一個頁籤。 */
export const DETAIL_TAB_PARAM = 'tab';

export interface DetailTabItem {
  /** 寫進網址 `tab` 參數的值。 */
  key: string;
  /** 頁籤標題，2 到 6 個中文字。 */
  label: string;
  /** 頁籤內容：卡片至多 5 張，每張有標題。頁籤沒有底色，內容必須在卡片裡。 */
  children: ReactNode;
}

export interface DetailTabsConfig {
  /** 2 到 6 個頁籤，依序排列。網址沒有 `tab` 參數或參數無效時，開 `defaultKey` 指的頁籤，沒給或對不上時開第一個。 */
  items: readonly DetailTabItem[];
  /** 預設開的頁籤，例如案件詳情依狀態決定（#260）。只在網址沒有有效的 `tab` 參數時生效。 */
  defaultKey?: string;
}

interface DetailPageBaseProps {
  /** 傳給 PageHeader。詳情頁必須給 `back`。 */
  header: PageHeaderProps;
  /** 「下一步」區塊上方的提醒：至多一個 Alert，多個原因合併在同一個 Alert 裡。 */
  notices?: ReactNode;
}

interface DetailPageSectionsProps extends DetailPageBaseProps {
  /** 頁首下方的「下一步」區塊，用 NextStep。必填（K5）：沒有待辦時也要傳，寫出目前沒有下一步的原因。 */
  nextStep: ReactNode;
  tabs?: undefined;
  /** 主要內容：依重要性由上而下排列的區段。 */
  children: ReactNode;
  /** 屬性側欄。沒有屬性時傳 null，主要內容占滿全寬。 */
  aside: ReactNode;
  /** 兩欄下方、橫跨全寬的區段。放本身很高的內容，例如合約 PDF 預覽，才不會讓主要內容欄比側欄高出一截。 */
  wide?: ReactNode;
}

interface DetailPageTabsProps extends DetailPageBaseProps {
  /** 用頁籤時「下一步」區塊必須給。 */
  nextStep: ReactNode;
  /** 頂層頁籤。用頁籤時不接受 children、aside 與 wide。 */
  tabs: DetailTabsConfig;
  children?: never;
  aside?: never;
  wide?: never;
}

export type DetailPageProps = DetailPageSectionsProps | DetailPageTabsProps;

// 主要內容與側欄的欄寬（24 欄制）。窄於 xl 時側欄排到主要內容下方。
const MAIN_SPAN = 16;
const ASIDE_SPAN = 8;

/** 網址的 `tab` 參數對得上某個頁籤就用它，否則開預設頁籤（`defaultKey`），預設也對不上時開第一個。 */
export function resolveDetailTab(items: readonly DetailTabItem[], param: string | null, defaultKey?: string): string {
  return (items.find((item) => item.key === param) ?? items.find((item) => item.key === defaultKey) ?? items[0]).key;
}

/**
 * 把頁籤寫進網址的 tab 參數，不重新載入伺服器資料。
 * 第一個參數必須是 null：window.history.state 帶 Next.js 的內部鍵，Next.js 會把帶這些鍵的呼叫當成自己發出的，
 * 不更新 router 內部的網址，之後 router.refresh() 就用舊網址把 tab 參數洗掉。
 */
export function writeTabToUrl(key: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set(DETAIL_TAB_PARAM, key);
  window.history.replaceState(null, '', url);
}

export function DetailTabs({ items, defaultKey }: DetailTabsConfig) {
  const searchParams = useSearchParams();
  const fromUrl = resolveDetailTab(items, searchParams.get(DETAIL_TAB_PARAM), defaultKey);
  const [active, setActive] = useState(fromUrl);
  // 網址在頁內換頁（例如提醒裡的連結帶了 ?tab=）或上一頁時，跟著網址走。網址變了就在這次渲染內改，不用 effect
  const [seenUrl, setSeenUrl] = useState(fromUrl);
  if (seenUrl !== fromUrl) {
    setSeenUrl(fromUrl);
    setActive(fromUrl);
  }

  const change = (key: string) => {
    setActive(key);
    writeTabToUrl(key);
  };

  return (
    <Tabs
      activeKey={active}
      onChange={change}
      items={items.map((item) => ({
        key: item.key,
        label: item.label,
        children: (
          <Flex vertical gap="large">
            {item.children}
          </Flex>
        ),
      }))}
    />
  );
}

export default function DetailPage(props: DetailPageProps) {
  const { header, nextStep, notices } = props;
  const top = (
    <>
      <PageHeader {...header} />
      {notices}
      {nextStep}
    </>
  );
  if (props.tabs) {
    return (
      <Flex vertical gap="large">
        {top}
        <DetailTabs items={props.tabs.items} defaultKey={props.tabs.defaultKey} />
      </Flex>
    );
  }
  const { children, aside, wide } = props;
  return (
    <Flex vertical gap="large">
      {top}
      <Row gutter={[24, 24]}>
        <Col xs={24} xl={aside === null ? 24 : MAIN_SPAN}>
          <Flex vertical gap="large">
            {children}
          </Flex>
        </Col>
        {aside !== null && (
          <Col xs={24} xl={ASIDE_SPAN}>
            <Flex vertical gap="large">
              {aside}
            </Flex>
          </Col>
        )}
      </Row>
      {wide}
    </Flex>
  );
}

import OverviewTemplate from '@/components/reui/templates/OverviewTemplate';
import type { AssetOverview } from '@/lib/asset-overview/derive';
import { assetOverviewView } from '@/lib/asset-overview/view';

// 資產總覽（#889，ADR-0113 決議 2 到 4）：屋主的入口。頁面類型是「總覽」（設計系統 v2），放在後台外框裡。
// 這個檔只選範本並傳資料：件數與健康度由 lib/asset-overview/derive.ts 推導，換成範本的形狀在 view.ts，外觀在範本與主題。
// 這裡不得寫樣式、類別或原生元素（eslint 的 rent/ds-page-composes-only）。
// 示範站與正式站用同一套畫面（#981）：沒有帳號切換與「示範資料」標示，連結不帶 ?account=。

export interface AssetOverviewNextProps {
  overview: AssetOverview;
}

export default function AssetOverviewNext({ overview }: AssetOverviewNextProps) {
  return <OverviewTemplate {...assetOverviewView(overview)} />;
}

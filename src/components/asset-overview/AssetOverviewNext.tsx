import OverviewTemplate from '@/components/reui/templates/OverviewTemplate';
import type { AssetOverviewFacts } from '@/lib/asset-overview/facts';
import { assetOverviewView } from '@/lib/asset-overview/view';

// 資產總覽（#889，ADR-0113 決議 2 到 4）：屋主的入口。頁面類型是「總覽」（設計系統 v2），放在後台外框裡。
// 這個檔只選範本並傳資料：每件不動產的事實在 lib/asset-overview/facts.ts，換成範本的形狀與畫面上的字在 view.ts，外觀在範本與主題。
// 這裡不得寫樣式、類別或原生元素（eslint 的 rent/ds-page-composes-only）。
// 示範站與正式站用同一套畫面（#981）：沒有帳號切換與「示範資料」標示，連結不帶 ?account=。

export interface AssetOverviewNextProps {
  overview: AssetOverviewFacts;
  /** 登入的不是組織身分（承租人、營運者）時是 false：沒有資產，空狀態不放去處。 */
  canHoldAssets?: boolean;
}

export default function AssetOverviewNext({ overview, canHoldAssets }: AssetOverviewNextProps) {
  return <OverviewTemplate {...assetOverviewView(overview, { canHoldAssets })} />;
}

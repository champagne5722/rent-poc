import { deriveAssetOverview, type AssetOverview } from '../../asset-overview/derive';
import type { AssetListRow } from '../../asset-list/row';
import { assetDetailAccountsFor } from './asset-detail';
import { demoAssetRows } from './asset-list-rows';
import type { AccountEmail } from './codes';
import type { SpecDate } from './dates';
import { MOVABLES } from './movables';
import { propertyOfUnit } from './views';

// 資產總覽的示範資料（#889）：資產列表的列加上「點一列開到哪裡」。只有純函式，不連資料庫。
// 不動產開到新版資產詳情（#888）。動產沒有自己的詳情頁，所以開到它放的那件物件的詳情；沒有位置，或那件物件這個帳號看不到時，沒有連結。

const detailHref = (property: string, email: AccountEmail) => `/properties/${encodeURIComponent(property)}?ui=next&account=${encodeURIComponent(email)}`;

export function demoAssetOverview(email: AccountEmail, today: SpecDate): AssetOverview {
  const hrefOf = (row: AssetListRow): string | null => {
    if (row.view === 'property') return row.established ? detailHref(row.id, email) : null;
    const unit = MOVABLES.find((m) => m.code === row.id)?.unit;
    if (!unit) return null;
    const property = propertyOfUnit(unit);
    return assetDetailAccountsFor(property).some((a) => a.email === email) ? detailHref(property, email) : null;
  };
  return deriveAssetOverview(demoAssetRows(email, today), hrefOf);
}

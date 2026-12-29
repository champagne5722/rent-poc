import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { REGISTRATION_SUBMITTED_MESSAGE } from '@/lib/properties/registration-display';
import { assetHomeOf } from './prototype-asset/pages';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_MARK, prototypeHref, prototypeShell } from './prototype-cases';

// 還沒做原型的頁（#1354）：原型裡的連結照正式頁的網址接在 prototypes/ 後面（prototypeHref），到了這裡寫明「尚未製作」，給一條回去的路。
// 依據：專案指示「送出後要去的頁還沒做時，放寫明尚未製作的暫用頁」，比照 documents/[id]（#1353）。
// 認得的只有原型會連到的幾種頁；其他網址同樣寫明尚未製作，回到案件列表的原型。

const PROPERTY_NEW_HREF = prototypeHref('/properties/new');

interface PendingPage {
  title: string;
  /** 側欄選到的項目。 */
  selected: string;
  /** 哪一頁的原型確認之後才做這一頁。 */
  after: string;
  back: { label: string; href: string };
  result?: string;
  /** 空狀態的標題。沒寫時是「〈標題〉頁尚未製作」。 */
  pendingTitle?: string;
}

const TO_CASES = { label: backTo(NAV_LABEL.cases), href: CASES_PROTOTYPE_HREF };
const TO_FORM = { label: '返回登錄物件', href: PROPERTY_NEW_HREF };

/** 資產主頁與賣掉這棟連得到、還沒做的頁（#1709）。 */
const ASSET_PAGES: Readonly<Record<string, string>> = { matters: '正在辦的事', money: '現金帳', 'money/new': '記一筆', docs: '文件', title: '登記', who: '登記誰在用', existing: '補登合約', rent: '合約', mandate: '委託' };
/** properties/house-〈起點〉/…：回到同一個起點的資產主頁。其他網址回 null。 */
function assetPageOf([segment = '', ...rest]: readonly string[]): PendingPage | null {
  const home = assetHomeOf(segment);
  const title = ASSET_PAGES[rest.join('/')] ?? ASSET_PAGES[rest[0] ?? ''];
  return home && title ? { title, selected: 'properties', after: '資產主頁', back: { label: '返回資產主頁', href: home } } : null;
}

function pageOf(path: readonly string[]): PendingPage {
  const [first, ...rest] = path;
  const asset = first === 'properties' ? assetPageOf(rest) : null;
  if (asset) return asset;
  switch (first) {
    // 登錄物件送出成功後到那一份登錄申請（正式頁 /registrations/<id>）
    case 'registrations':
      return { title: '登錄申請', selected: 'properties', after: '登錄物件', back: { label: backTo(NAV_LABEL.properties), href: prototypeHref('/properties') }, result: REGISTRATION_SUBMITTED_MESSAGE };
    case 'properties':
      return rest.length === 0 ? { title: NAV_LABEL.properties, selected: 'properties', after: '登錄物件', back: TO_FORM } : { title: '物件', selected: 'properties', after: '新增案件', back: TO_CASES };
    case 'requests':
      return { title: NAV_LABEL.requests, selected: 'requests', after: '新增案件', back: TO_CASES };
    case 'practice':
      return { title: NAV_LABEL.practice, selected: 'practice', after: '新增案件', back: TO_CASES };
    default:
      return { title: '尚未製作', pendingTitle: '這一頁尚未製作', selected: 'cases', after: '新增案件', back: TO_CASES };
  }
}

/** path 是 prototypes/ 後面的每一段（網址上原樣的值，不解碼）。 */
export function pendingPrototype(path: readonly string[]): PrototypeTemplateProps {
  const page = pageOf(path);
  return {
    title: page.title,
    mark: PROTOTYPE_MARK,
    shell: prototypeShell(page.selected),
    parent: page.back,
    pending: { title: page.pendingTitle ?? `${page.title}頁尚未製作`, description: `${page.after}確認之後，才做這一頁。`, back: page.back, result: page.result },
  };
}

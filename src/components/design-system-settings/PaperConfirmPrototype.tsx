'use client';

import PrototypeFlow from '@/components/paper-confirm/PrototypeFlow';
import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { paperConfirmPrototype } from '@/lib/design-system/prototype-paper-confirm';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 展示站的紙本簽署確認頁（#1537）：簽署人用手機打開信件或簡訊的連結看到的整頁，沒有後台的側欄與頁首。假資料，送出用假的回應，不呼叫 API。
// 外框是 PrototypeTemplate 的 standalone 變體；內容是正式頁會用的畫面元件，由主元件傳入（版型不匯入業務元件，ADR-0118 決議 1）。只選版型並傳資料（G5）。
// state 是要看的狀況：no-address、long、loading、invalid、failed、submit-failed、stale；沒有或不認得時是可以確認。
export default function PaperConfirmPrototype({ state, forbidden = false }: { state?: string | string[]; forbidden?: boolean }) {
  return <PrototypeTemplate {...paperConfirmPrototype(state)} standalone={<PrototypeFlow state={state} />} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}

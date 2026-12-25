'use client';

import { useState } from 'react';
import PrototypeFlow from '@/components/paper-confirm/PrototypeFlow';
import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { paperConfirmPrototype } from '@/lib/design-system/prototype-paper-confirm';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 展示站的紙本簽署確認頁（#1537）：簽署人用手機打開信件或簡訊的連結看到的整頁，沒有後台的側欄與頁首。假資料，送出用假的回應，不呼叫 API。
// 外框是 PrototypeTemplate 的 standalone 變體；內容是正式頁會用的畫面元件，由主元件傳入（版型不匯入業務元件，ADR-0118 決議 1）。只選版型並傳資料（G5）。
// state 是要看的狀況：no-address、long、loading、invalid、failed、submit-failed、stale；沒有或不認得時是可以確認。
// 走完一次之後，再按一次目前的狀況就回到開頭（run 換了就整個重新開始）。只在這一頁處理，共用的切換對其他原型頁照舊。
export default function PaperConfirmPrototype({ state, forbidden = false }: { state?: string | string[]; forbidden?: boolean }) {
  const [run, setRun] = useState(0);
  const config = paperConfirmPrototype(state);
  const { situations } = config;
  const restart = () => setRun((n) => n + 1);
  return (
    <PrototypeTemplate
      {...config}
      situations={situations && 'options' in situations ? { ...situations, onReselect: restart } : situations}
      standalone={<PrototypeFlow key={run} state={state} />}
      notice={forbidden ? FORBIDDEN_NOTICE : undefined}
    />
  );
}

'use client';

import { useEffect, useState } from 'react';
import { loadConsentLink, type PageLoad } from './api';
import ConsentLinkScreen from './ConsentLinkScreen';

// 附件二的合約交付連結頁（#1053，ADR-0100）。網址是 /sublease-consent/<碼>，次承租人沒有帳號，也不必登入。
export default function ConsentLinkPage({ code }: { code: string }) {
  const [load, setLoad] = useState<PageLoad | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadConsentLink(code).then((result) => {
      if (!cancelled) setLoad(result);
    });
    return () => {
      cancelled = true;
    };
  }, [code]);

  return <ConsentLinkScreen code={code} load={load} onReload={() => window.location.reload()} />;
}

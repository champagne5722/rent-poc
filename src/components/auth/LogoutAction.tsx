'use client';

import { useState } from 'react';
import { LogOutIcon } from 'lucide-react';
import { Button } from '@/components/reui/official/ui/button';
import BusyIcon from './BusyIcon';
import { logout } from '@/components/shell/shell-data';

// 登出（官方元件版，#1520）：POST /api/auth/logout 刪除 session 列並清掉 cookie，成功後整頁導向登入頁。
// 登出中按鈕顯示進行中而且不能重複按；失敗時保持原頁，按鈕恢復可按。
export default function LogoutAction({ label = '登出', variant = 'outline', className }: { label?: string; variant?: 'outline' | 'ghost'; className?: string }) {
  const [loading, setLoading] = useState(false);
  return (
    <Button
      type="button"
      variant={variant}
      className={className}
      disabled={loading}
      aria-busy={loading || undefined}
      onClick={() => {
        setLoading(true);
        void logout().then((ok) => {
          if (!ok) setLoading(false);
        });
      }}
    >
      {loading ? <BusyIcon /> : <LogOutIcon data-icon="inline-start" aria-hidden />}
      {label}
    </Button>
  );
}

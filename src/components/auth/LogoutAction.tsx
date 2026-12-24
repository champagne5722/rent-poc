'use client';

import { useState } from 'react';
import { LogOutIcon } from 'lucide-react';
import { Button } from '@/components/reui/official/ui/button';
import { Spinner } from '@/components/reui/official/ui/spinner';
import { logout } from '@/components/shell/shell-data';

// 登出（官方元件版，#1520）：POST /api/auth/logout 刪除 session 列並清掉 cookie，成功後整頁導向登入頁。
// 登出中按鈕顯示進行中而且不能重複按；失敗時保持原頁，按鈕恢復可按。
export default function LogoutAction({ label = '登出', variant = 'outline' }: { label?: string; variant?: 'outline' | 'ghost' }) {
  const [loading, setLoading] = useState(false);
  return (
    <Button
      type="button"
      variant={variant}
      disabled={loading}
      aria-busy={loading || undefined}
      onClick={() => {
        setLoading(true);
        void logout().then((ok) => {
          if (!ok) setLoading(false);
        });
      }}
    >
      {loading ? <Spinner aria-label="登出中" data-icon="inline-start" /> : <LogOutIcon data-icon="inline-start" aria-hidden />}
      {label}
    </Button>
  );
}

'use client';

import { useState } from 'react';
import { Button } from 'antd';
import { LogoutOutlined } from '@ant-design/icons';
import { logout } from './shell/shell-data';

// 登出（MIL-103）：POST /api/auth/logout 刪除 session 列並清掉 cookie，成功後整頁導向登入頁。
// 屋主端殼層用這個 antd 版；後台側欄的登出在 shell/AdminSidebar 的帳號選單。失敗時保持原頁，按鈕恢復可按。
export default function LogoutButton({ type = 'text', label = '登出' }: { type?: 'text' | 'default'; label?: string }) {
  const [loading, setLoading] = useState(false);
  return (
    <Button
      type={type}
      icon={<LogoutOutlined />}
      loading={loading}
      onClick={() => {
        setLoading(true);
        void logout().then((ok) => {
          if (!ok) setLoading(false);
        });
      }}
    >
      {label}
    </Button>
  );
}

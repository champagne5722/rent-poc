'use client';

import { Layout } from 'antd';
import AccountBar from './AccountBar';
import styles from './ShellHeader.module.css';

// 後台與屋主端共用的頂部列（MIL-173）。只組合 antd 的 Layout.Header，外觀來自 legacy-antd-theme.yaml 的 Layout 與 Menu token。
// 左側 start 放品牌或頁面標題，中間 nav 放屋主端的頂部選單，右側固定是帳號列（名稱、身分切換器、登出；屋主端多一個成員）。
// accountName 有值時直接顯示（屋主端已在 server 端讀到）；省略時由帳號列自己向 /api/auth/me 取（後台）。
export default function ShellHeader({
  start,
  nav,
  accountName,
  showMembers,
}: {
  start: React.ReactNode;
  nav?: React.ReactNode;
  accountName?: string;
  /** 帳號列是否放「成員」按鈕。只有屋主端要，後台的成員入口在側邊選單。 */
  showMembers?: boolean;
}) {
  return (
    <Layout.Header className={styles.bar}>
      <div className={styles.start}>{start}</div>
      {nav && <div className={styles.nav}>{nav}</div>}
      <div className={styles.account}>
        <AccountBar knownName={accountName} showMembers={showMembers} />
      </div>
    </Layout.Header>
  );
}

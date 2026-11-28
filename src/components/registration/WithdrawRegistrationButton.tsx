'use client';

// 登錄申請詳情的「收回申請」按鈕（MIL-221，ADR-0031）。按下先確認，確認後呼叫 POST /api/registrations/[id]/withdraw。
// 結果：
// - 成功：訊息「已收回登錄申請」，回到物件頁的「登錄申請」分頁。
// - 被拒（物件已成立、申請已被使用）：原文顯示伺服端的固定訊息，並重新載入頁面。物件已成立時，頁面會導到物件詳情。
// - 其他失敗：顯示失敗訊息，留在原頁。
// 訊息只描述這一份申請，不提別的組織。

import { useState } from 'react';
import { App as AntApp, Button, Popconfirm } from 'antd';
import { useRouter } from 'next/navigation';
import { REGISTRATIONS_TAB_HREF, REGISTRATION_WITHDRAWN_MESSAGE, requestWithdraw, WITHDRAW_CONFIRM } from '@/lib/properties/registration-display';
import styles from './registration.module.css';

export interface WithdrawRegistrationButtonProps {
  id: string;
}

export default function WithdrawRegistrationButton({ id }: WithdrawRegistrationButtonProps) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const withdraw = async () => {
    setBusy(true);
    try {
      const outcome = await requestWithdraw(id);
      if (outcome.kind === 'withdrawn') {
        message.success(REGISTRATION_WITHDRAWN_MESSAGE);
        router.push(REGISTRATIONS_TAB_HREF);
        return;
      }
      message.error(outcome.message);
      if (outcome.kind === 'refused') router.refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popconfirm
      title={WITHDRAW_CONFIRM.title}
      description={WITHDRAW_CONFIRM.description}
      okText={WITHDRAW_CONFIRM.ok}
      cancelText={WITHDRAW_CONFIRM.cancel}
      okButtonProps={{ danger: true }}
      onConfirm={() => void withdraw()}
    >
      <Button danger loading={busy} className={styles.touchTarget}>
        收回申請
      </Button>
    </Popconfirm>
  );
}

'use client';

import type { FormEvent } from 'react';
import { Alert, Button, Flex, Modal, Typography } from 'antd';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import styles from './proxy-requests.module.css';

// 作廢與重發確認連結的確認視窗（MIL-258 畫面段甲）。送出動作用原生的送出按鈕（htmlType="submit"），
// 放在 <form> 裡，不用 onOk，這樣 Enter 與按鈕走同一條路（前端指引 F14）。
// 兩個動作都讓已交給屋主的連結立刻失效，所以都要確認。視窗有標題與看得見的關閉鈕，Esc 能關閉（H15）。

export type ProxyLinkDialogKind = 'revoke' | 'reissue' | 'contact';

const COPY: Record<ProxyLinkDialogKind, { title: string; body: string; submit: string; danger: boolean }> = {
  revoke: { title: T.revokeDialogTitle, body: T.revokeDialogBody, submit: T.revokeDialogSubmit, danger: true },
  reissue: { title: T.reissueDialogTitle, body: T.reissueDialogBody, submit: T.reissueDialogSubmit, danger: false },
  contact: { title: T.contactDialogTitle, body: T.contactDialogBody, submit: T.contactDialogSubmit, danger: false },
};

export interface ProxyLinkDialogFormProps {
  kind: ProxyLinkDialogKind;
  /** 上一次送出失敗的原因。 */
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}

/** 視窗內的表單。獨立出來，測試不需要開啟浮層就能檢查標記。 */
export function ProxyLinkDialogForm({ kind, error, pending, onCancel, onSubmit }: ProxyLinkDialogFormProps) {
  const copy = COPY[kind];
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <form onSubmit={handleSubmit} aria-label={copy.title}>
      <Flex vertical gap="middle">
        <Typography.Paragraph>{copy.body}</Typography.Paragraph>
        {error && <Alert type="error" showIcon title={error} />}
        <Flex justify="flex-end" gap="small" className={styles.dialogActions}>
          <Button htmlType="button" onClick={onCancel} disabled={pending}>
            {T.dialogCancel}
          </Button>
          <Button type="primary" danger={copy.danger} htmlType="submit" loading={pending}>
            {copy.submit}
          </Button>
        </Flex>
      </Flex>
    </form>
  );
}

export interface ProxyLinkDialogProps extends Omit<ProxyLinkDialogFormProps, 'kind'> {
  /** 要開哪一個視窗。null 時關閉。 */
  kind: ProxyLinkDialogKind | null;
}

export default function ProxyLinkDialog({ kind, ...rest }: ProxyLinkDialogProps) {
  return (
    <Modal open={kind !== null} title={kind ? COPY[kind].title : undefined} footer={null} onCancel={rest.onCancel} destroyOnHidden>
      {kind && <ProxyLinkDialogForm kind={kind} {...rest} />}
    </Modal>
  );
}

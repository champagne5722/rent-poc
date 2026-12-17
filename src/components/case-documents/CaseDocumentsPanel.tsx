'use client';

// 案件頁的「其他簽署文件」（#855）：包租案件的附件二、仲介成交租約的不動產說明書。只給主辦組織。
// 契約書在同一頁的「合約」區。送簽、撤回與模擬簽署都打 API，成功後重新載入頁面資料。

import { useState } from 'react';
import { App as AntApp, Button, Card, Flex, Space, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import ConfirmButton from '../inspection/ConfirmButton';
import type { CaseDocumentView } from '@/lib/case-documents/view';
import { DOCUMENT_NAMES, documentHint, documentStatusText } from './document-labels';

const SEND_PATH: Record<CaseDocumentView['type'], string> = { sublease_consent: 'sublease-consent/send', property_disclosure: 'property-disclosure/send' };

export default function CaseDocumentsPanel({ caseId, documents, canEdit, mockSigning }: { caseId: string; documents: CaseDocumentView[]; canEdit: boolean; mockSigning: boolean }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const post = async (path: string, done: string, body?: unknown): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/documents/${path}`, {
        method: 'POST',
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        message.error(json.error ?? '操作失敗，請稍後再試');
        return false;
      }
      message.success(done);
      router.refresh();
      return true;
    } catch {
      message.error('網路連線失敗，請檢查連線後再試。');
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card size="small" title="其他簽署文件">
      <Flex vertical gap="middle">
        {documents.map((document) => {
          const hint = documentHint(document);
          const name = DOCUMENT_NAMES[document.type];
          return (
            <Flex key={document.type} vertical gap="small">
              <Flex wrap gap="small" align="center" justify="space-between">
                <span>
                  <Typography.Text strong>{name}</Typography.Text>　{documentStatusText(document)}
                  {document.fileName && <Typography.Text type="secondary">　{document.fileName}</Typography.Text>}
                </span>
                <Space wrap>
                  {document.status === 'completed' && <Button href={`/api/cases/${caseId}/documents/${document.id}/file`}>下載{name}</Button>}
                  {canEdit && document.canSend && (
                    <Button loading={busy} onClick={() => void post(SEND_PATH[document.type], `${name}已送簽`)}>
                      送簽{name}
                    </Button>
                  )}
                  {canEdit && mockSigning && document.status === 'signing' && (
                    <>
                      <Button loading={busy} onClick={() => void post(`${document.id}/advance`, '已模擬簽署', { event: 'signed' })}>
                        模擬目前的簽署人簽署
                      </Button>
                      <Button loading={busy} onClick={() => void post(`${document.id}/advance`, '已模擬拒簽', { event: 'declined' })}>
                        模擬拒簽
                      </Button>
                    </>
                  )}
                  {canEdit && document.status === 'signing' && (
                    <ConfirmButton
                      danger
                      dangerTrigger
                      label={`撤回${name}`}
                      title={`撤回${name}？`}
                      body="撤回後，這一份簽署作廢，已簽的人要重新簽。"
                      okText="撤回"
                      cancelText="先不要"
                      loading={busy}
                      onConfirm={() => post(`${document.id}/void`, `${name}已撤回`)}
                    />
                  )}
                </Space>
              </Flex>
              {hint && <Typography.Text type="secondary">{hint}</Typography.Text>}
            </Flex>
          );
        })}
      </Flex>
    </Card>
  );
}

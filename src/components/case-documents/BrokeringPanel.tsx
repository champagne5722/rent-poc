'use client';

// 經紀業者的委託租賃案件頁：仲介成交的租約（#855，ADR-0106 決議 7、8）。
// 只做兩件事：指派自家的經紀人、上傳不動產說明書。不顯示承租人、租金與出租人那一邊的其他資料。

import { useState } from 'react';
import { App as AntApp, Button, Card, Flex, Form, Select, Typography, Upload } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import { useRouter } from 'next/navigation';
import type { BrokeringView } from '@/lib/case-documents/view';
import { shortUlid } from '@/lib/pg/ulid';
import { documentStatusText } from './document-labels';

export default function BrokeringPanel({ caseId, view, canEdit }: { caseId: string; view: BrokeringView; canEdit: boolean }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const call = async (path: string, init: RequestInit, done: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/brokering/${path}`, init);
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        message.error(json.error ?? '操作失敗，請稍後再試');
        return;
      }
      message.success(done);
      router.refresh();
    } catch {
      message.error('網路連線失敗，請檢查連線後再試。');
    } finally {
      setBusy(false);
    }
  };

  const upload = (leaseCaseId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return call(`${leaseCaseId}/disclosure`, { method: 'POST', body: form }, '不動產說明書已上傳');
  };

  return (
    <Card size="small" title="仲介成交的租賃案件">
      <Flex vertical gap="large">
        {view.tasks.map((task) => {
          const editable = canEdit && task.state === 'draft';
          const locked = task.disclosureStatus === 'signing' || task.disclosureStatus === 'completed';
          return (
            <Form key={task.leaseCaseId} layout="vertical" size="small" component="section" aria-label={`租賃案件 ${shortUlid(task.leaseCaseId)}`}>
              <Typography.Paragraph strong>租賃案件 {shortUlid(task.leaseCaseId)}</Typography.Paragraph>
              <Form.Item label="簽章的經紀人" extra={editable && view.candidates.length === 0 ? '目前沒有可簽章的經紀人，請先到執業主體頁完成人員的核對。' : undefined}>
                {editable ? (
                  <Select
                    aria-label="簽章的經紀人"
                    placeholder="請選自家的經紀人"
                    disabled={busy}
                    value={task.brokerEmploymentId ?? undefined}
                    options={view.candidates.map((c) => ({ value: c.employmentId, label: c.name }))}
                    onChange={(employmentId: string) =>
                      void call(
                        `${task.leaseCaseId}/broker`,
                        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employment_id: employmentId }) },
                        '已指派經紀人',
                      )
                    }
                  />
                ) : (
                  <Typography.Text>{task.brokerName ?? '沒有指派'}</Typography.Text>
                )}
              </Form.Item>
              <Form.Item
                label="不動產說明書"
                extra={editable && !locked ? '只收 PDF，10 MB 以內；經紀人、出租人、承租人依序簽完後，租賃合約才能送簽。' : undefined}
              >
                <Flex wrap gap="small" align="center">
                  <Typography.Text>
                    {task.disclosureFileName ? `${task.disclosureFileName}（${documentStatusText({ type: 'property_disclosure', status: task.disclosureStatus })}）` : '還沒上傳'}
                  </Typography.Text>
                  {editable && !locked && (
                    <Upload
                      accept="application/pdf"
                      showUploadList={false}
                      beforeUpload={(file) => {
                        void upload(task.leaseCaseId, file);
                        return false;
                      }}
                    >
                      <Button icon={<UploadOutlined />} loading={busy}>
                        {task.disclosureFileName ? '換一份不動產說明書' : '上傳不動產說明書'}
                      </Button>
                    </Upload>
                  )}
                </Flex>
              </Form.Item>
            </Form>
          );
        })}
      </Flex>
    </Card>
  );
}

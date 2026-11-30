'use client';

// 登錄申請詳情頁（MIL-221，ADR-0031）：/registrations/[id]。
// 資料由 server component 載入後傳進來，操作成功後呼叫 router.refresh() 重新載入。
// 畫面規則：
// - 最上方寫明這是一份登錄申請，平台核對通過後才會成為物件。
// - 「下一步」照子狀態：補建號、上傳謄本、等平台核對、依固定的原因修正後重送。
// - 得修改申請的內容與建號。申請階段改建號不用審核，直接儲存。
// - 不出現新增分租單位、設備、照片與建立案件的入口，在原本的位置用一段說明代替。
// - 每一段文字只描述這一份申請，不提別的組織有沒有登錄過同一個建號。
// - 屋主多半用手機：主要按鈕至少 44px 高，長文字換行。

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useState, useTransition } from 'react';
import { Alert, App as AntApp, Button, Card, Descriptions, Flex, Typography } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import { useRouter } from 'next/navigation';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import AnchorPanel from '@/components/property/AnchorPanel';
import WithdrawRegistrationButton from '@/components/registration/WithdrawRegistrationButton';
import OwnershipPanel from '@/components/OwnershipPanel';
import PropertyEditorModal from '@/components/PropertyEditorModal';
import StatusTag from '@/components/StatusTag';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { shortUlid } from '@/lib/pg/ulid';
import { REGISTRATION_LOCKED_NOTE, REGISTRATION_NOTICE, REGISTRATIONS_TAB_HREF, registrationNextStep } from '@/lib/properties/registration-display';
import type { Registration, RegistrationDetail as RegistrationDetailData } from '@/lib/types';
import styles from './registration/registration.module.css';

export interface RegistrationDetailProps {
  registration: RegistrationDetailData;
}

/** 申請內容。申請階段沒有設備：設備與分租單位、照片一樣，物件成立後才能使用。 */
function ContentSection({ registration }: { registration: Registration }) {
  return (
    <Descriptions
      column={1}
      size="small"
      bordered
      items={[
        { key: 'name', label: '名稱', children: <span className={styles.wrap}>{registration.name}</span> },
        { key: 'type', label: '型態', children: registration.type },
        { key: 'size', label: '坪數', children: registration.size ?? '—' },
        { key: 'rent', label: '預設租金', children: registration.default_rent != null ? `$${registration.default_rent.toLocaleString('en-US')}` : '—' },
        { key: 'note', label: '備註', children: <span className={styles.wrap}>{registration.note || '—'}</span> },
      ]}
    />
  );
}

function RegistrationDetailInner({ registration }: RegistrationDetailProps) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [editing, setEditing] = useState(false);
  const archived = Boolean(registration.archived_at);
  const reload = () => startRefresh(() => router.refresh());
  const { ownership } = registration;

  const next = registrationNextStep({ step: registration.step, hasKey: ownership.has_key });

  return (
    <>
      <DetailPage
        header={{
          title: registration.name,
          tag: <StatusTag kind="registrationStep" value={registration.step} />,
          extra: !archived && (
            <>
              <Button icon={<EditOutlined />} className={styles.touchTarget} onClick={() => setEditing(true)}>
                編輯申請內容
              </Button>
              <WithdrawRegistrationButton id={registration.id} />
            </>
          ),
          back: { href: REGISTRATIONS_TAB_HREF, label: backTo(NAV_LABEL.properties) },
        }}
        notices={<Alert type="info" showIcon title={REGISTRATION_NOTICE.title} description={REGISTRATION_NOTICE.description} />}
        nextStep={<NextStep headline={next.headline} owner={next.owner} detail={next.detail} tone={next.tone} />}
        aside={
          <Card size="small" title="申請屬性">
            <Descriptions
              column={1}
              size="small"
              items={[
                { key: 'address', label: '地址', children: <span className={styles.wrap}>{registration.address}</span> },
                { key: 'created', label: '送出時間', children: formatTaipeiDateTime(registration.created_at) },
                {
                  key: 'id',
                  label: '申請 ID 末碼',
                  children: (
                    <Typography.Text type="secondary" code>
                      {shortUlid(registration.id)}
                    </Typography.Text>
                  ),
                },
              ]}
            />
          </Card>
        }
      >
        {/* 原本是案件區與「新增分租單位」的位置：申請階段沒有入口，用一段說明代替 */}
        <Alert type="warning" showIcon title={REGISTRATION_LOCKED_NOTE.title} description={REGISTRATION_LOCKED_NOTE.description} />
        <Flex vertical gap="small">
          <h2 className="type-section-title">申請內容</h2>
          <ContentSection registration={registration} />
        </Flex>
        <Flex vertical gap="small">
          <h2 className="type-section-title">建號</h2>
          <AnchorPanel property={registration} onChanged={reload} />
        </Flex>
        <Flex vertical gap="small">
          <h2 className="type-section-title">謄本</h2>
          <OwnershipPanel ownership={ownership} archived={archived} registrationStep={registration.step} onChanged={reload} />
        </Flex>
      </DetailPage>
      <PropertyEditorModal editing={editing ? registration : null} vocabulary={[]} onClose={() => setEditing(false)} onSaved={reload} />
    </>
  );
}

export default function RegistrationDetail(props: RegistrationDetailProps) {
  return (
    <AntApp>
      <RegistrationDetailInner {...props} />
    </AntApp>
  );
}

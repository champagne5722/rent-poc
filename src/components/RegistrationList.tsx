'use client';

import { Button, Flex, Typography } from 'antd';
import Link from 'next/link';
import ListPage from '@/components/page/ListPage';
import StatusTag from '@/components/StatusTag';
import { anchorSummary } from '@/lib/properties/anchor-display';
import {
  REGISTER_PROPERTY_HREF,
  REGISTRATIONS_EMPTY_TEXT,
  registrationHref,
  registrationStepSummary,
} from '@/lib/properties/registration-display';
import type { Registration } from '@/lib/types';
import styles from './RegistrationList.module.css';

// 物件列表的「登錄申請」分頁（MIL-221，ADR-0031）：每一份申請一列，新的在前。
// 內容：名稱、地址、建號、子狀態（待交謄本、平台核對中、未通過）、下一步。
// 被個案擋住的申請與一般的平台核對中，子狀態相同，所以這裡的畫面也完全相同。
// 屋主多半用手機：名稱、地址、建號與下一步合成一欄，只有三欄，375px 寬不必橫向捲動。
// 資料由 server component 載入後傳進來。申請的操作都在詳情頁。

export interface RegistrationListProps {
  registrations: Registration[];
  /** 有登錄物件的權限（property.manage）。沒有時空狀態只留說明，沒有動作（#288） */
  canRegister: boolean;
}

/** 這一份申請有沒有建號。沒填建號的舊資料是 false。 */
const hasKey = (registration: Registration): boolean => registration.anchor?.building_no != null;

export default function RegistrationList({ registrations, canRegister }: RegistrationListProps) {
  return (
    <ListPage<Registration>
      empty={{
        description: REGISTRATIONS_EMPTY_TEXT,
        action: canRegister ? (
          <Button className={styles.touchTarget} href={REGISTER_PROPERTY_HREF}>
            登錄物件
          </Button>
        ) : undefined,
      }}
      table={{
        rowKey: 'id',
        dataSource: registrations,
        columns: [
          {
            title: '登錄申請',
            render: (_, registration) => (
              <Flex vertical gap="var(--space-xxs)">
                <Link href={registrationHref(registration.id)} className={styles.nameLink}>
                  {registration.name}
                </Link>
                <Typography.Text type="secondary">{registration.address}</Typography.Text>
                <Typography.Text type="secondary">{anchorSummary(registration.anchor)}</Typography.Text>
                <Typography.Text>下一步：{registrationStepSummary({ step: registration.step, hasKey: hasKey(registration) })}</Typography.Text>
              </Flex>
            ),
          },
          { title: '狀態', width: 128, render: (_, registration) => <StatusTag kind="registrationStep" value={registration.step} /> },
          {
            title: '操作',
            width: 96,
            render: (_, registration) => (
              <Link href={registrationHref(registration.id)} className={styles.viewLink} aria-label={`查看${registration.name}`}>
                查看
              </Link>
            ),
          },
        ],
      }}
    />
  );
}

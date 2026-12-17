'use client';

import { PlusOutlined } from '@ant-design/icons';
import { Button, Flex } from 'antd';
import PageHeader from '@/components/page/PageHeader';
import RegistrationList from '@/components/RegistrationList';
import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { REGISTER_PROPERTY_HREF } from '@/lib/properties/registration-display';
import type { Registration } from '@/lib/types';
import styles from './RegistrationsPage.module.css';

// 登錄申請頁（#832）：網址 /properties?tab=registrations，物件列表的「登錄申請」連結打開這一頁。
// 物件列表改成新版後，登錄申請沒有自己的分頁，所以獨立成一頁：頁首有回到物件列表的連結，列表沿用 RegistrationList。
// 有登錄物件的權限（property.manage）時，頁首有「登錄物件」；沒有時整頁都沒有登錄入口（#288）。
// 登錄是送出登錄申請，在獨立的頁面（/properties/new，#273）。

export interface RegistrationsPageProps {
  registrations: Registration[];
  /** 有登錄物件的權限（property.manage）。沒有時頁首與空狀態都沒有「登錄物件」 */
  canRegister: boolean;
}

export default function RegistrationsPage({ registrations, canRegister }: RegistrationsPageProps) {
  return (
    <Flex vertical gap="large">
      <PageHeader
        title="登錄申請"
        back={{ href: '/properties', label: backTo(NAV_LABEL.properties) }}
        extra={
          canRegister ? (
            <Button type="primary" className={styles.touchTarget} icon={<PlusOutlined />} href={REGISTER_PROPERTY_HREF}>
              登錄物件
            </Button>
          ) : undefined
        }
      />
      <RegistrationList registrations={registrations} canRegister={canRegister} />
    </Flex>
  );
}

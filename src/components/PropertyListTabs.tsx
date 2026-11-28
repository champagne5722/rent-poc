'use client';

import { useState, useTransition } from 'react';
import { App as AntApp, Button, Tabs } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useRouter } from 'next/navigation';
import PageHeader from '@/components/page/PageHeader';
import PropertyEditorModal from '@/components/PropertyEditorModal';
import PropertyList from '@/components/PropertyList';
import RegistrationList from '@/components/RegistrationList';
import { documentNameOf } from '@/lib/labels';
import { REGISTRATIONS_TAB_HREF, registrationsTabLabel, type PropertiesTab } from '@/lib/properties/registration-display';
import { MANAGEMENT_ENTRY_HREF } from '@/lib/property-case-entry';
import type { EquipmentVocabularyItem, PropertyGroup, PropertyGroupUnit, Registration } from '@/lib/types';
import styles from './PropertyListTabs.module.css';

// 物件頁（MIL-221，ADR-0031）：兩個分頁，「物件」與「登錄申請」。不新增側欄的項目。
// 「登錄申請」的標籤帶筆數。兩個分頁各有自己的空狀態與說明。
// 頁首、登錄表單與編輯表單由這裡持有，兩個分頁共用：登錄物件是送出登錄申請，成功後導到那一份申請的詳情頁。
// 分頁寫進網址的 tab 參數，重新整理或分享連結時停在同一個分頁。

export interface PropertyListTabsProps {
  groups: PropertyGroup[];
  registrations: Registration[];
  vocabulary: EquipmentVocabularyItem[];
  initialTab: PropertiesTab;
}

function PropertyListTabsInner({ groups, registrations, vocabulary, initialTab }: PropertyListTabsProps) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [tab, setTab] = useState<PropertiesTab>(initialTab);
  const [editing, setEditing] = useState<PropertyGroupUnit | 'new' | null>(null);
  const refresh = () => startRefresh(() => router.refresh());

  const changeTab = (key: string) => {
    const next: PropertiesTab = key === 'registrations' ? 'registrations' : 'properties';
    setTab(next);
    // 只改網址，不重新載入資料
    window.history.replaceState(null, '', next === 'registrations' ? REGISTRATIONS_TAB_HREF : '/properties');
  };

  return (
    <div className={styles.page}>
      <PageHeader
        title="物件列表"
        extra={
          <>
            {/* 委託管理合約不綁單一物件，從物件建立屬於 MIL-212。在那之前保留原本的建立方式，放在次要動作（MIL-209） */}
            <Button className={styles.touchTarget} onClick={() => router.push(MANAGEMENT_ENTRY_HREF)}>
              建立{documentNameOf('management')}
            </Button>
            <Button type="primary" className={styles.touchTarget} icon={<PlusOutlined />} onClick={() => setEditing('new')}>
              登錄物件
            </Button>
          </>
        }
      />
      <Tabs
        activeKey={tab}
        onChange={changeTab}
        items={[
          {
            key: 'properties',
            label: '物件',
            children: (
              <PropertyList
                groups={groups}
                onEdit={setEditing}
                onRegister={() => setEditing('new')}
                registrationCount={registrations.length}
                onOpenRegistrations={() => changeTab('registrations')}
              />
            ),
          },
          {
            key: 'registrations',
            label: registrationsTabLabel(registrations.length),
            children: <RegistrationList registrations={registrations} onRegister={() => setEditing('new')} />,
          },
        ]}
      />
      <PropertyEditorModal editing={editing} vocabulary={vocabulary} onClose={() => setEditing(null)} onSaved={refresh} />
    </div>
  );
}

export default function PropertyListTabs(props: PropertyListTabsProps) {
  return (
    <AntApp>
      <PropertyListTabsInner {...props} />
    </AntApp>
  );
}

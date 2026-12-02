'use client';

import { useState } from 'react';
import { App as AntApp, Button, Card, ConfigProvider, Flex, Form, theme, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import { AnchorSection } from '@/components/AnchorFields';
import PageHeader from '@/components/page/PageHeader';
import PropertyBasicFields from '@/components/PropertyBasicFields';
import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { buildPropertyPayload, EQUIPMENT_AFTER_ESTABLISHED_NOTE, saveErrorMessage } from '@/lib/properties/editor-form';
import { registerOutcome } from '@/lib/properties/registration-display';
import styles from './PropertyNewPage.module.css';

// 登錄物件的獨立表單頁（#273，規格 #271）。原本是物件列表上的彈出視窗，登錄時有 13 個欄位，所以改成獨立頁。
// 頁面類型是表單：PageHeader 加一張卡片，卡片內用 h2 小標題分「基本資料」與「建號」，送出鈕在卡片底部靠左。
// 欄位與驗證和 PropertyEditorModal 相同（共用 PropertyBasicFields 與 AnchorSection），離開欄位時才顯示錯誤，
// 送出失敗時焦點移到第一個錯誤欄位（docs/agents/frontend-guidance.md F8、F9）。
// 登錄是送出登錄申請，不是建立物件（ADR-0031）：送出成功後導到那一份申請的詳情頁，訊息寫「已送出登錄申請」。
// 自己已登錄過同一個建號時，導到既有的那一筆。去向與訊息由 registerOutcome 決定。
// 設備與分租單位、照片一樣，物件成立後才能使用：登錄時只放一行說明，送出的設備是空陣列（MIL-222）。

// 預設型態是整層住家
const INITIAL_VALUES = { type: '整層住家' };

function PropertyNewPageBody() {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { token } = theme.useToken();

  // 驗證由 Form 在送出時做，失敗時 scrollToFirstError 把焦點移到第一個錯誤欄位
  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      const res = await fetch('/api/properties', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPropertyPayload('new', values)),
      });
      if (!res.ok) {
        message.error(saveErrorMessage(await res.json().catch(() => null)));
        return;
      }
      const json = (await res.json().catch(() => ({}))) as { data?: { id?: string; existing?: boolean } };
      const registered = registerOutcome(json.data);
      if (registered) {
        // 自己已登錄過同一個建號時，導到既有的那一筆
        if (registered.kind === 'existing') message.info(registered.message);
        else message.success(registered.message);
        router.push(registered.href);
        return;
      }
      // 回應沒有 id：留在這一頁，不清空欄位，使用者能再送一次
      message.error(saveErrorMessage(null));
    } catch {
      // 網路錯誤：fetch 拋錯時也要告訴使用者，欄位內容保留
      message.error(saveErrorMessage(null));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flex vertical gap="large">
      <PageHeader title="登錄物件" back={{ href: '/properties', label: backTo(NAV_LABEL.properties) }} />
      <Card size="small">
        {/* 欄位之間留出錯誤訊息的位置：錯誤文字不貼著下一個欄位的標籤。間距用 antd 的 token，不選取 antd 內部 class（C4） */}
        <ConfigProvider theme={{ components: { Form: { itemMarginBottom: token.marginLG + token.marginXS } } }}>
          <Form
            form={form}
            layout="vertical"
            initialValues={INITIAL_VALUES}
            validateTrigger="onBlur"
            scrollToFirstError={{ focus: true }}
            onFinish={(values) => void save(values)}
          >
            {/* 卡片維持全寬，欄位區限制寬度並靠左（同建約精靈的內容寬度） */}
            <Flex vertical gap="middle" className={styles.fields}>
              <h2 className={`type-section-title ${styles.groupTitle}`}>基本資料</h2>
              <div>
                <PropertyBasicFields columns />
                {/* 登錄時不能編輯設備：沒有編輯器，用同一個欄位標籤放說明原文 */}
                <Form.Item label="附屬設備">
                  <Typography.Text type="secondary">{EQUIPMENT_AFTER_ESTABLISHED_NOTE}</Typography.Text>
                </Form.Item>
              </div>
              <div>
                <AnchorSection form={form} heading={<h2 className={`type-section-title ${styles.groupTitle} ${styles.anchorTitle}`}>建號</h2>} />
              </div>
              <Flex gap="small">
                <Button type="primary" htmlType="submit" loading={saving}>
                  送出登錄申請
                </Button>
                <Button href="/properties">取消</Button>
              </Flex>
            </Flex>
          </Form>
        </ConfigProvider>
      </Card>
    </Flex>
  );
}

// 不自己包 AntApp：送出成功後馬上換頁，頁面自己的 App 會連同訊息一起卸載，使用者看不到「已送出登錄申請」。
// 訊息放在後台殼層的 App（AppShell），換頁後仍然顯示。
export default function PropertyNewPage() {
  return <PropertyNewPageBody />;
}

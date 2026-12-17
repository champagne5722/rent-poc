'use client';

import { useMemo, useState } from 'react';
import { App as AntApp, Form, Modal, Typography } from 'antd';
import type { PropertyGroupUnit, Registration } from '@/lib/types';
import PropertyBasicFields from '@/components/PropertyBasicFields';
import { buildPropertyPayload, propertyEditorMode, saveErrorMessage } from '@/lib/properties/editor-form';
import { REGISTRATION_UPDATED_MESSAGE } from '@/lib/properties/registration-display';

// 已成立的物件與登錄申請的編輯表單（MIL-177、MIL-221）。從物件列表拆出來：列表只管列與篩選，表單的狀態與 API 呼叫都在這裡。
// 登錄新物件在獨立的頁面（PropertyNewPage，#273），不在這裡。基本資料欄位與登錄頁共用 PropertyBasicFields。
// 設備不在這裡改：設備是放在租賃單位裡的動產，建約時從動產帶入（#527）。
// 欄位錯誤在離開欄位時才顯示，送出失敗時焦點移到第一個錯誤欄位（docs/agents/frontend-guidance.md F8、F9）。
// 成功後呼叫 onSaved，由列表或詳情請 server component 重新載入。建號在詳情頁查看與修正，這裡不改。

export interface PropertyEditorModalProps {
  /** 要編輯的單位或登錄申請。null 表示關閉。 */
  editing: PropertyGroupUnit | Registration | null;
  onClose: () => void;
  /** 儲存成功後呼叫，列表藉此重新載入。 */
  onSaved: () => void;
}

export default function PropertyEditorModal({ editing, onClose, onSaved }: PropertyEditorModalProps) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  // 表單每次開啟都重新掛載，初始值是目前要編輯的單位。建號不在這裡改：補建號與修正建號在詳情頁。
  // 不用 Modal 的 forceRender：它會在 hydration 時渲染 server 沒有輸出的 portal，造成 hydration 不一致（MIL-190）
  const mode = editing === null ? null : propertyEditorMode(editing);
  const registration = mode === 'registration';
  const initialValues = useMemo(() => {
    if (editing === null) return {};
    const { unit: _unit, archived_at: _archivedAt, equipment: _equipment, ...rest } = editing;
    void _equipment;
    void _unit;
    void _archivedAt;
    return rest;
  }, [editing]);

  const save = async () => {
    const values = await form.validateFields().catch((error: { errorFields?: Array<{ name: Parameters<typeof form.scrollToField>[0] }> }) => {
      const first = error.errorFields?.[0];
      if (first) form.scrollToField(first.name, { focus: true });
      return null;
    });
    if (!values) return;
    if (editing === null) return;
    const payload = buildPropertyPayload(editing, values);
    setSaving(true);
    try {
      const res = await fetch(`/api/properties/${(editing as PropertyGroupUnit).id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        // 後端擋下分租單位時（409，property_not_established）回固定訊息，原文顯示
        message.error(saveErrorMessage(await res.json().catch(() => null)));
        return;
      }
      onClose();
      message.success(registration ? REGISTRATION_UPDATED_MESSAGE : '物件已更新');
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={registration ? '編輯登錄申請' : '編輯物件'}
      open={editing !== null}
      onOk={() => void save()}
      confirmLoading={saving}
      onCancel={onClose}
      okText="儲存"
      cancelText="取消"
      width={720}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" initialValues={initialValues} validateTrigger="onBlur">
        <PropertyBasicFields />
        <Typography.Text type="secondary">{registration ? '建號在詳情頁的「建號」區塊查看與修正。' : '建號在物件詳情頁查看與修正。'}</Typography.Text>
      </Form>
    </Modal>
  );
}

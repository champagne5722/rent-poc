'use client';

import { useCallback, useState } from 'react';
import { Button } from '@/components/reui/official/ui/button';
import FormDialogTemplate from '@/components/reui/templates/FormDialogTemplate';
import type { FormValues } from '@/components/reui/templates/form-fields';
import { NEW_CASE_TITLE, createCaseFormView } from '@/lib/case-create/dialog-state';
import { submitNewCase } from '@/lib/case-create/submit';
import { useCreateCaseData } from './use-create-case-data';

// 案件列表的「新增案件」（#1392）：使用者 2026-12-24 認可的對話框原型（FormDialogTemplate，ADR-0119 決議 8）接上真實資料。
// 欄位、選項、原因與送出的規則和原型、資產頁的對話框同一份（lib/case-create/dialog-state.ts），讀資料和資產頁的對話框同一份（use-create-case-data.ts）。
// 還沒選資產時送出鈕仍可按，按下後資產欄位顯示錯誤（照原型，frontend-guidance F10）。
// 送出打 POST /api/contracts，成功後到新案件的合約草稿（/contracts/<id>），和資產頁的入口相同。

const START: FormValues = { asset: '', kind: 'lease', source: '' };

export default function CaseCreateFormDialog({ canCreate }: { canCreate?: boolean }) {
  const [open, setOpen] = useState(false);
  const [asset, setAsset] = useState('');
  const { data, reset, retryFacts } = useCreateCaseData({ open, hasFixedAsset: false, targetId: asset });
  const all = { ...data, canCreate };
  const onValuesChange = useCallback((values: FormValues) => setAsset(values.asset ?? ''), []);
  return (
    <FormDialogTemplate
      trigger={<Button>{NEW_CASE_TITLE}</Button>}
      idPrefix="create-case"
      start={{ values: START }}
      view={(values, ctx) => createCaseFormView(all, values, { ...ctx, canRetry: true })}
      submit={async (values) => {
        const { body } = createCaseFormView(all, values, { pending: false, notice: null });
        if (!body) return { kind: 'failed', notice: { message: '建立失敗，請再試一次' } };
        const result = await submitNewCase(body);
        return result.ok ? { kind: 'done', href: result.href } : { kind: 'failed', notice: { message: result.message, ...(result.next ? { link: result.next } : {}) } };
      }}
      cancel="取消"
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
      onValuesChange={onValuesChange}
      onRetry={retryFacts}
    />
  );
}

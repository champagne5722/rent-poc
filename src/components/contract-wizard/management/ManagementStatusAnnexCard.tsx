'use client';

// 委託管理標的現況確認書的編輯卡（MIL-212 畫面段甲，公告應記載事項第八點第一項的附件）。
// 十二個項目由平台定義，業者逐項選狀態、有瑕疵時填備註。編輯表格與租賃的現況確認附件共用同一個元件（StatusAnnexEditor），
// 差別只有每列能選的狀態與用字。
// 未完成的項目不在卡片裡畫提示，由「委託內容」步驟合併成一個提示框（#261）。有瑕疵必須填備註、十二項必須填完，
// 這兩件事由提示框逐項說明（status-annex 的未完成項目），所以卡片標題下的常駐說明不留。

import { Card, Flex, Typography } from 'antd';
import type { NoticeItem } from '@/components/ContractNotice';
import { MANAGEMENT_WIZARD_CARDS } from '@/lib/labels/management-wizard-labels';
import { defaultManagementStatusAnnex, managementStatusAnnexIssues, type StatusAnnex } from '@/lib/status-annex';
import type { ManagementContractFields } from '@/lib/types';
import StatusAnnexEditor from '../StatusAnnexEditor';
import { managementStatusOptions } from './management-status-options';

interface Props {
  fields: ManagementContractFields;
  onChange: (annex: StatusAnnex) => void;
}

/** 現況確認書還有未完成的項目時的提示項目。 */
export function statusAnnexNotice(fields: ManagementContractFields): NoticeItem | null {
  const issues = managementStatusAnnexIssues(fields.statusAnnex ?? defaultManagementStatusAnnex());
  if (issues.length === 0) return null;
  return {
    key: 'status-annex',
    type: 'warning',
    title: '現況確認書還有未完成的項目',
    body: (
      <Flex vertical>
        {issues.map((issue) => (
          <Typography.Text key={issue}>{issue}</Typography.Text>
        ))}
      </Flex>
    ),
  };
}

export default function ManagementStatusAnnexCard({ fields, onChange }: Props) {
  const annex = fields.statusAnnex ?? defaultManagementStatusAnnex();
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.statusAnnex}>
      <StatusAnnexEditor annex={annex} onChange={onChange} statusOptionsOf={managementStatusOptions} />
    </Card>
  );
}

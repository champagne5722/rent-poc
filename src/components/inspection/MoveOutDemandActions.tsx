'use client';

import { Flex } from 'antd';
import type { InspectionView } from '@/lib/inspection-records/types';
import DeemCompleteButton from './DeemCompleteButton';
import DemandNoticeForm from './DemandNoticeForm';

// 退租點交的出租人操作（MIL-136 畫面段）：記催告與標記視為完成。
// 只在退租點交待承租人確認、而且使用者有寫入權限時顯示。其他狀態與唯讀的人只看得到催告列表。

export interface MoveOutDemandActionsProps {
  caseId: string;
  view: InspectionView;
  onChanged: (view: InspectionView) => void;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
}

export default function MoveOutDemandActions({ caseId, view, onChanged, today }: MoveOutDemandActionsProps) {
  return (
    <Flex vertical gap="middle">
      <DeemCompleteButton caseId={caseId} view={view} onChanged={onChanged} />
      <DemandNoticeForm caseId={caseId} inspectionId={view.record.id} onChanged={onChanged} today={today} />
    </Flex>
  );
}

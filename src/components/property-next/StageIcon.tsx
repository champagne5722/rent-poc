import { CircleAlert, CircleCheck } from 'lucide-react';
import type { ListedPropertyStage } from '@/lib/properties/group-list';
import { stageLabel } from '@/lib/properties/list-view';

// 物件階段的圖示（#778）：已成立是勾，所有權已變更是警示。文字用狀態呈現表的名稱，給輔助技術讀。
export default function StageIcon({ stage, className = 'size-4' }: { stage: ListedPropertyStage; className?: string }) {
  return stage === 'property' ? (
    <CircleCheck className={`${className} shrink-0 text-status-done`} aria-label={stageLabel(stage)} />
  ) : (
    <CircleAlert className={`${className} shrink-0 text-status-warn`} aria-label={stageLabel(stage)} />
  );
}


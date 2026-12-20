import { NAV_LABEL } from '@/lib/nav/labels';
import InfoSkeleton from '@/components/reui/templates/InfoSkeleton';

// 共有人同意書核對載入中：資訊頁版型的骨架（#1131），不整頁轉圈（MIL-227）。
export default function Loading() {
  return <InfoSkeleton list={{ label: NAV_LABEL.desk, href: '/desk' }} title="共有人同意書核對" />;
}

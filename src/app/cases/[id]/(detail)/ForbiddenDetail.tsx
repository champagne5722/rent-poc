import CaseDetailNext from '@/components/case-detail/CaseDetailNext';

// 目前的身分不能看案件時的畫面（#1394）：官方外框裡的同一個詳情元件，寫出原因與回到案件列表的路。
export default function ForbiddenDetail() {
  return <CaseDetailNext status="forbidden" />;
}

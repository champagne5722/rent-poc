import CaseDetailNext from '@/components/case-detail/CaseDetailNext';

// 找不到案件時的畫面（#1394：官方外框裡的同一個詳情元件）。格式錯誤的 ID、別的組織的 ID、不存在的 ID 與不是成員，都是同一個畫面（P0-02 AC1）。
export default function CaseNotFound() {
  return <CaseDetailNext status="not_found" />;
}

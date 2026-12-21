import { TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';

// 範本還沒經法務審閱時的標示（#1195）。文字由 lib 的 unreviewedNotice 產生，和 PDF 每頁印的是同一句。
// 影響整頁用途的限制，一頁一個（backoffice-ui：說明文字）。文件頁與附件頁共用。
export default function LegalReviewNotice({ notice }: { notice: string | null | undefined }) {
  if (!notice) return null;
  return (
    <Alert role="status">
      <TriangleAlert aria-hidden />
      <AlertDescription>{notice}</AlertDescription>
    </Alert>
  );
}

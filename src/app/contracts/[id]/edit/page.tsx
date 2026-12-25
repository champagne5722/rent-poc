import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ContractDraftForm from '@/components/contract-draft/ContractDraftForm';
import { loadDraftEdit } from '@/lib/contract-draft/load';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from '../(detail)/ForbiddenDetail';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('繼續編輯草稿') };

// 新版草稿續編（#949）：五種業務的合約欄位，自動存草稿。網址 /contracts/[id]/edit，缺項的「繼續編輯」連結帶 #欄位錨點。
// 草稿以外的狀態只能看，不能改（欄位停用、不存檔；API 也擋）。沒有寫入權限的人（viewer、案件成員）導回文件頁。
// 示範資料的案件代號沒有可編輯的草稿，導回文件頁。找不到、別的組織與沒有權限對外是同一個結果。
export default async function EditContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUlid(id)) redirect(`/contracts/${encodeURIComponent(id)}`);
  let result;
  try {
    result = await loadDraftEdit(id);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}/edit`)}`);
  }
  if (result.kind === 'forbidden') return <ForbiddenDetail />;
  if (result.kind !== 'ok') notFound();
  const { view } = result;
  if (!view.canWrite) redirect(`/contracts/${encodeURIComponent(id)}`);
  return (
    <ContractDraftForm
      contract={view.contract}
      documentName={view.documentName}
      statusLabel={view.statusLabel}
      mandateItems={view.mandateItems}
      caseId={view.caseId}
      caseTitle={view.caseTitle}
      caseName={view.caseName}
      initialCheck={view.sendCheck}
      tenantLock={view.tenantLock}
      canAssignPractitioners={view.canAssignPractitioners}
    />
  );
}

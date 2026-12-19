import { redirect } from 'next/navigation';

// 舊的草稿續編網址（#955）。新版的草稿續編（#949）做好之前沒有續編頁，導到合約的文件頁；
// 文件頁的「繼續編輯」同樣在 #949 之前不顯示，所以不會有按了回到這裡的循環。
export default async function EditContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/contracts/${encodeURIComponent(id)}`);
}

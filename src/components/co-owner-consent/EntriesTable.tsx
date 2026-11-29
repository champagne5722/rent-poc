import { formatShare } from '@/lib/ownership/roster-form';
import type { CoOwnerPreview } from '@/lib/ownership/co-owner-desk';
import styles from './EntriesTable.module.css';

// 審核台核對頁的「涵蓋的共有人」表格（MIL-227 畫面段甲）。唯讀，顯示同意書涵蓋的每一筆：
// 上傳時的列號、現在最新所有權部上的列號、登記次序、遮罩姓名與應有部分。只有遮罩姓名，沒有身分證字號。
// 現在的列號對不上時用文字說明，不只靠顏色。

/** 現在的列號對不上最新所有權部時顯示的文字。 */
export const ROW_UNMAPPED_TEXT = '已對不上最新所有權部';

export default function EntriesTable({ entries }: { entries: CoOwnerPreview['entries'] }) {
  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <caption>同意書涵蓋的共有人（共 {entries.length} 位）</caption>
        <thead>
          <tr>
            <th scope="col">上傳時的列號</th>
            <th scope="col">現在的列號</th>
            <th scope="col">登記次序</th>
            <th scope="col">遮罩姓名</th>
            <th scope="col">應有部分</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.recordedRowNo}>
              <th scope="row">第 {e.recordedRowNo} 列</th>
              <td>{e.currentRowNo === null ? <span className={styles.unmapped}>{ROW_UNMAPPED_TEXT}</span> : `第 ${e.currentRowNo} 列`}</td>
              <td>{e.registrationSeq ?? '—'}</td>
              <td>{e.holderMasked}</td>
              <td>{e.share ? formatShare(e.share.num, e.share.den) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

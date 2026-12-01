// 共有人同意門檻的說明（MIL-226 畫面段）。建約精靈的確認頁與合約詳情頁（草稿）共用。
// 文字由 src/lib/ownership/consent-notice.ts 組好，這裡只排版。不提供聯絡方式、輸入對方 email 的欄位或通知對方的按鈕。
// 上傳共有人同意書的面板是 CoOwnerConsentPanel（MIL-227 畫面段乙）。合約詳情頁傳 uploadHref 時，說明的最後多一個連結「前往上傳同意書」。
// 建約精靈裡不傳 uploadHref，維持純文字。
import { Alert } from 'antd';
import Link from 'next/link';
import type { ConsentNotice } from '@/lib/ownership/consent-notice';
import styles from './CoOwnerConsentNotice.module.css';

/** 送簽按鈕的 aria-describedby 指向這個 id。同一頁只會有一則說明。 */
export const CO_OWNER_CONSENT_NOTICE_ID = 'co-owner-consent-notice';

export const UPLOAD_LINK_LABEL = '前往上傳同意書';

/** 說明的內文：依據、差距、需要誰同意與上傳連結。合約詳情頁把它放進合併後的提醒（#259），精靈與預設版本放進自己的 Alert。 */
export function CoOwnerConsentBody({ notice, uploadHref }: { notice: ConsentNotice; uploadHref?: string }) {
  return (
    <div className={styles.body}>
      {notice.basis.length > 0 && <p className={styles.line}>{notice.basis.join('')}</p>}
      {notice.gaps.length > 0 && (
        <ul className={styles.group}>
          {notice.gaps.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {notice.who && (
        <>
          <p className={styles.line}>{notice.who.lead}</p>
          {notice.who.candidates.length > 0 && (
            <ul className={styles.candidates}>
              {notice.who.candidates.map((candidate) => (
                <li key={candidate}>{candidate}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {notice.closing && <p className={styles.line}>{notice.closing}</p>}
      {notice.closing && uploadHref && (
        <p className={styles.line}>
          <Link href={uploadHref}>{UPLOAD_LINK_LABEL}</Link>
        </p>
      )}
    </div>
  );
}

export default function CoOwnerConsentNotice({ notice, uploadHref }: { notice: ConsentNotice; uploadHref?: string }) {
  return (
    <div id={CO_OWNER_CONSENT_NOTICE_ID} className={styles.wrap} data-consent-code={notice.code}>
      <Alert type="warning" showIcon title={notice.title} description={<CoOwnerConsentBody notice={notice} uploadHref={uploadHref} />} />
    </div>
  );
}

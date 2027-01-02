// 起租前解除寄給承租人的信（#1561，ADR-0125 決議 11）。純函式，沒有 I/O。
// 這是主控定的保守做法，不是使用者的決定。
// 不放姓名、地址與屋主填的原因。不得寫成「沒有同意就不能離開」，也不替承租人說他已經簽名。

export const CANCELLATION_MAIL_KINDS = { proposed: 'before_start_cancellation.proposed', agreed: 'before_start_cancellation.agreed' } as const;
export type NoticeEvent = keyof typeof CANCELLATION_MAIL_KINDS;

const RIGHTS = '這封信只說明平台上的紀錄，不影響任一方依契約或法律得主張的權利。';

/** 日期都是 YYYY-MM-DD。 */
export function cancellationMail(event: NoticeEvent, input: { termStart: string; expiresOn: string }): { subject: string; text: string } {
  if (event === 'proposed') {
    return {
      subject: '出租人送出了起租前解除，租約現在照舊有效',
      text: [
        `出租人想在起租日（${input.termStart}）之前解除你的租約，已在平台送出。`,
        '現在還沒有解除，租約照舊有效。你可以同意，也可以不同意。',
        '',
        '同意時：每一位承租人與共同承租人都和出租人在同一張紙上簽名，再由出租人上傳。少一位沒有簽名，租約就不會解除。',
        '不同意時：不要簽名，並告訴出租人。',
        `${input.expiresOn} 結束前沒有全部簽名並上傳，這一份就失效，租約照舊有效。`,
        '',
        '全部簽名並上傳之後，租約當下結束，不能復原。平台會再寄一封信給你，並附上出租人上傳的文件。',
        '',
        RIGHTS,
      ].join('\n'),
    };
  }
  return {
    subject: '租約已在起租前解除，請核對簽名的文件',
    text: [
      `出租人上傳了起租前解除的簽名文件，並註明每一位承租人與共同承租人都已簽名。原定 ${input.termStart} 起租的這份租約已經結束，應收租金全部取消。`,
      '',
      '出租人上傳的文件附在這封信，不必向出租人索取。請打開附件，核對上面的簽名是不是你簽的。平台沒有核對簽名是不是本人。',
      '',
      '你沒有簽過，或簽名不是你的：',
      '1. 留下這封信與附件。',
      '2. 儘快用書面告訴出租人，你沒有同意解除，不承認這份文件。留下寄送的證明，例如存證信函。',
      '3. 出租人不處理時，向租屋所在地的直轄市或縣（市）政府詢問租賃糾紛的處理方式。',
      '',
      RIGHTS,
    ].join('\n'),
  };
}

/** 通知沒有到承租人手上的原因。 */
export type UndeliveredReason = 'no_email' | 'mail_off' | 'mailbox_rejected' | 'retrying' | 'service_failed' | 'joined_later';

/** 給出租人看的固定句子，不帶寄信服務的錯誤原文與 Email。 */
export const UNDELIVERED_TEXT: Readonly<Record<UndeliveredReason, string>> = {
  no_email: '沒有能用的 Email',
  mail_off: '平台現在沒有寄信功能',
  mailbox_rejected: '收件信箱無法投遞',
  retrying: '寄送失敗，系統會再試',
  service_failed: '寄送失敗，系統不會再試',
  joined_later: '送出之後才加入，沒有收到通知',
};

export const UNDELIVERED_ADVICE: Readonly<Record<NoticeEvent, string>> = {
  proposed: '請自行告訴他們：出租人已送出起租前解除，租約現在照舊有效，沒有簽名就不算同意。',
  agreed: '請把雙方簽名的文件印出來交給他們，並告訴他們租約已經結束。',
};

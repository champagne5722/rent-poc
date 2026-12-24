// 補示範資料入口最後一道防線（#1414）：沒接住的例外與 promise 拒絕，Node 預設會印完整訊息與呼叫堆疊，
// 訊息可能含連線資訊、email 或 ID，而 Actions 的紀錄是公開的。這裡只印例外類別與錯誤碼。
// 必須是入口第一個 import：後面的 import 與動態 import 失敗也接得住。
/** @param {unknown} error */
function describe(error) {
  const name = error instanceof Error ? error.constructor.name : '未知例外';
  const code = /** @type {{ code?: unknown } | null} */ (error)?.code;
  return `補示範資料失敗：${name}${typeof code === 'string' || typeof code === 'number' ? `（錯誤碼 ${code}）` : ''}`;
}

/** @param {unknown} error */
function die(error) {
  try {
    process.stderr.write(`${describe(error)}\n`);
  } finally {
    process.exit(1);
  }
}

process.on('uncaughtException', die);
process.on('unhandledRejection', die);

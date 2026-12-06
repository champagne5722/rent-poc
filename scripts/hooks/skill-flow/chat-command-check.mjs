// R-03：對話的指令不得放在終端機指令的區塊（#672，規格 #658）。
// 主控結束回合時讀回覆全文。標成 bash 等終端機語言的區塊裡，任何一行以「斜線加 skill 或對話指令的名稱」開頭就違規。
// 判斷方式：斜線後面的第一個詞（到空白或行尾為止）在 skill 名稱或對話指令清單裡。檔案路徑（/usr/bin、/retro/notes.md）的第一個詞含斜線，或不在清單裡，不算。
// 不連 GitHub、不讀檔，不依賴 Claude Code。
import { capMessage } from './lib.mjs';

const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'terminal']);
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*([^\s`]*)[^\n]*$/;

/** 取出回覆裡所有區塊：[{ lang, lines }]。沒收尾的區塊讀到回覆結尾。 */
export function extractFences(text) {
  const blocks = [];
  let cur = null;
  for (const line of String(text ?? '').split('\n')) {
    const m = FENCE_RE.exec(line);
    if (!cur) {
      if (m) cur = { marker: m[1], lang: m[2].toLowerCase(), lines: [] };
    } else if (m && m[1][0] === cur.marker[0] && m[1].length >= cur.marker.length && !m[2]) {
      blocks.push(cur);
      cur = null;
    } else cur.lines.push(line);
  }
  if (cur) blocks.push(cur);
  return blocks;
}

/** 已知的名稱：對照表的 skill 名稱（含外掛前綴與不含）、wraps、加上 stopChecks.chatCommands。 */
export function knownCommandNames(map) {
  const names = new Set();
  const add = (n) => {
    if (typeof n !== 'string' || !n) return;
    names.add(n);
    if (n.includes(':')) names.add(n.split(':').pop());
  };
  for (const s of map?.skills ?? []) {
    add(s.name);
    for (const w of s.wraps ?? []) add(w);
  }
  for (const c of map?.stopChecks?.chatCommands ?? []) add(c);
  return names;
}

/** 這一行是不是對話的指令。回傳指令名稱，不是時回傳 null。允許前面有縮排與 `$`、`>` 提示符號。 */
export function chatCommandOfLine(line, names) {
  const m = /^[ \t]*(?:[$>][ \t]*)?\/([A-Za-z0-9][A-Za-z0-9:_-]*)(?=\s|$)/.exec(line);
  if (!m) return null;
  const word = m[1];
  return names.has(word) || names.has(word.split(':').pop()) ? word : null;
}

export function createChatCommandCheck() {
  return {
    id: 'R-03',
    evaluate: async (event, ctx) => {
      if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
      const reply = String(event.last_assistant_message ?? '');
      if (!reply) return { violation: false, reason: 'no-reply' };
      const names = knownCommandNames(ctx?.map);
      const found = [];
      for (const b of extractFences(reply)) {
        if (!SHELL_LANGS.has(b.lang)) continue;
        for (const line of b.lines) {
          const c = chatCommandOfLine(line, names);
          if (c) found.push({ c, line: line.trim() });
        }
      }
      if (found.length === 0) return { violation: false, reason: 'no-chat-command' };
      const list = [...new Set(found.map((f) => `/${f.c}`))].join('、');
      return {
        violation: true,
        reason: 'chat-command-in-bash',
        message: capMessage([
          `回覆把對話的指令（${list}）放進標成 bash 的區塊。使用者按下執行時，指令會送到終端機，不是對話。`,
          '補法：把那一行改放到標成 text 的區塊，再結束回合。檔案路徑與真正的終端機指令留在 bash 區塊。',
        ]),
      };
    },
  };
}

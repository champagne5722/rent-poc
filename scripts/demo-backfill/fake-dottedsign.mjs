// 本機演練用的假點點簽沙盒（#1091）。只在 127.0.0.1 聽，演練不得碰真的沙盒。
// 認得種子與簽署模組用到的四個端點：token、建立任務、簽署連結、作廢。GET /__stats 回收到的呼叫數。
// 用法：node scripts/demo-backfill/fake-dottedsign.mjs <port>
import http from 'node:http';

const port = Number(process.argv[2]);
if (!port) {
  console.error('用法：node fake-dottedsign.mjs <port>');
  process.exit(2);
}
let nextTask = 7000;
const stats = { created: 0, voided: 0, links: 0 };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const send = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/__stats') return send(stats);
    if (url.pathname === '/v1/oauth/token') return send({ access_token: 'rehearsal-token', expires_in: 3600 });
    if (url.pathname === '/v1/sign_tasks' && req.method === 'POST') {
      stats.created += 1;
      return send({ data: { task_id: nextTask++ } });
    }
    if (url.pathname === '/v1/sign_tasks/share_link') {
      stats.links += 1;
      return send({ data: { share_link: `http://127.0.0.1:${port}/sign/${url.searchParams.get('task_ids') ?? ''}` } });
    }
    if (url.pathname === '/v1/sign_tasks/void') {
      stats.voided += 1;
      return send({ data: {} });
    }
    return send({ error: `假的點點簽不認得：${req.method} ${url.pathname}` }, 404);
  });
});
server.listen(port, '127.0.0.1');

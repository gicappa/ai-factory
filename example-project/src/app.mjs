// Scheletro dell'app: un server HTTP senza dipendenze.
// Le storie della factory lo faranno crescere una fetta verticale alla volta.
import http from 'node:http';

export function createApp() {
  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
}

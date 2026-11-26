import http from 'node:http';
import { randomUUID } from 'node:crypto';

// The worker receives only a short-lived capability. No login state enters the spec or config file.
export async function openAccountChannel(defaultState, accounts, readAccount) {
  const token = randomUUID(), names = new Set(accounts.map(row => row.account));
  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'POST' || request.url !== '/' || request.headers.origin ||
        request.headers.authorization !== 'Bearer ' + token) { response.writeHead(403).end(); return; }
    try {
      const name = decodeURIComponent(request.headers['x-workbench-account'] || '');
      if (name && !names.has(name)) { response.writeHead(403).end(); return; }
      const state = name ? await readAccount(name) : defaultState;
      response.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify(state));
    } catch { response.writeHead(409).end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { env: { WORKBENCH_ACCOUNT_PORT: String(server.address().port), WORKBENCH_ACCOUNT_ACCESS: token },
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

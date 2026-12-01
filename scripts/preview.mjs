// Isolated local-demo preview. Never serves production credentials/configuration.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

const root = resolve('dist');
const port = Number(process.env.PREVIEW_PORT ?? 4187);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).replace(/^\/vitruvian(?=\/|$)/, '');
    if (pathname === '/supabase-config.json') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end('{"mode":"local"}');
      return;
    }
    if (pathname === '/favicon.ico') { response.writeHead(204).end(); return; }
    const path = resolve(root, `.${pathname || '/'}`, pathname.endsWith('/') || !pathname ? 'index.html' : '');
    if (!path.startsWith(root + sep) || !(await stat(path).catch(() => null))?.isFile()) {
      response.writeHead(404).end('Not found'); return;
    }
    response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(await readFile(path));
  } catch { response.writeHead(400).end('Bad request'); }
});
server.listen(port, '127.0.0.1', () => console.log(`Browser-local demo only: http://127.0.0.1:${port}/`));
server.on('error', error => { console.error(error.message); process.exitCode = 1; });

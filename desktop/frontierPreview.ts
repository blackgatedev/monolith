import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { bookingUrl } from './src/integrations/gowild/fares.ts';

/** Browser previews use the same public booking flow as the desktop command. */
export function frontierPreview(): Plugin {
  let active = false;
  const middleware = async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const params = new URL(request.url ?? '/', 'http://localhost');
    if (params.pathname !== '/__monolith/gowild') return next();
    const send = (status: number, text: string) => {
      response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.end(text);
    };
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')
      || request.headers['sec-fetch-site'] === 'cross-site' || request.headers['sec-fetch-site'] === 'same-site') {
      return send(403, 'GoWild preview search is available on this computer.');
    }
    if (request.method !== 'GET') return send(405, 'Use GET.');
    const origin = params.searchParams.get('origin') ?? '';
    const destination = params.searchParams.get('destination') ?? '';
    const date = params.searchParams.get('date') ?? '';
    if (!/^[A-Z]{3}$/.test(origin) || !/^[A-Z]{3}$/.test(destination) || origin === destination
      || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) return send(400, 'Invalid route or date.');
    if (active) return send(429, 'One Frontier search is already running.');
    active = true;
    const unavailable = 'Frontier did not serve a booking results page.';
    try {
      const signal = AbortSignal.timeout(20_000);
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      const jar = new Map<string, string>();
      let url = new URL(bookingUrl({ origin, destination, date }));
      let page = await fetch(url, { redirect: 'manual', signal, headers });
      for (let hop = 0; page.status >= 300 && page.status < 400 && hop < 4; hop++) {
        for (const cookie of page.headers.getSetCookie()) {
          const [name, ...value] = (cookie.split(';')[0] ?? '').split('=');
          if (name?.trim()) jar.set(name.trim(), value.join('=').trim());
        }
        const next = new URL(page.headers.get('location') ?? '', url);
        await page.body?.cancel();
        if (next.protocol !== 'https:' || next.host !== url.host) return send(502, unavailable);
        url = next;
        const Cookie = [...jar].map(([name, value]) => name + '=' + value).join('; ');
        page = await fetch(url, { redirect: 'manual', signal, headers: { ...headers, Cookie } });
      }
      if ([403, 406, 429].includes(page.status)) return send(429, 'Frontier is limiting requests. Wait a minute before trying again.');
      if (!page.ok || !page.body) return send(502, unavailable);
      const reader = page.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      let html = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > 4 * 1024 * 1024) {
          await reader.cancel();
          return send(502, 'Frontier’s response was too large to read.');
        }
        html += decoder.decode(value, { stream: true });
      }
      return send(200, html + decoder.decode());
    } catch {
      return send(502, unavailable);
    } finally {
      active = false;
    }
  };
  return {
    name: 'monolith-gowild-preview',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

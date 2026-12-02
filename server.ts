import { transfer } from './lib/transfers.ts';
import { sandboxSnapshot } from './lib/sandbox.ts';
import { MAX_DRAFT_TRADES, SANDBOX_CURRENCY, SANDBOX_SYMBOL } from './shared/sandbox.ts';
import { previewTradeImport, importTrades } from './lib/trade-import.ts';
import { reconcileStatement } from './lib/reconciliation.ts';
import { listFollowups, saveFollowup } from './lib/decision-followups.ts';
import * as thesisReviews from './lib/thesis-reviews.ts';
import { latestFiling } from './lib/filing-evidence.ts';
/*
 * FINSIGHT // PERSONAL TERMINAL  -  backend
 * ----------------------------------------------------------------------------
 * Zero-dependency Node.js server (built-in http + native fetch, Node 24+;
 * Node runs this TypeScript directly, `npm run typecheck` checks it).
 *   - Proxies FREE, no-key data sources (Yahoo Finance, World Bank, FRED)
 *   - Stores your portfolio locally in data/portfolio.json
 *   - Serves the terminal UI from public/
 * Logic lives in lib/; this file is only the HTTP layer.
 *
 * Run:   node server.ts          then open http://localhost:8000
 */

import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';

import { PORT, HOST, PUBLIC_DIR, PORTFOLIO_FILE } from './lib/config.ts';
import { persistNow } from './lib/cache.ts';
import { exposureReport } from './lib/holdings.ts';
import { isCalendarDate } from './shared/lookthrough.ts';
import { getQuotes, getQuoteDetails, getHistory, search, getMarkets, getNews, getCategories, getFundProfile } from './lib/market.ts';
import { worldBank, getFred, getCalendar } from './lib/macro.ts';
import {
  buy, sell, del, listAccounts, accountAdd, accountRename, accountRemove, portfolioWithQuotes, fxRisk, setCash,
  watchlistWithQuotes, watchAdd, watchRemove, alertAdd, alertUpdate, alertRemove, evaluateAlerts,
  alertsWithStatus, importCsv, resetPortfolio,
} from './lib/portfolio.ts';
import { dividendsReport, upcomingEvents, setWithholding } from './lib/dividends.ts';
import { discover } from './lib/discover.ts';
import * as guardrails from './lib/guardrails.ts';
import * as theses from './lib/theses.ts';
import type { FxGap } from './shared/theses.ts';
import { report as decisionsReport } from './lib/decisions.ts';
import { costsReport } from './lib/costs.ts';
import * as costbasis from './lib/costbasis.ts';
import { radarReport } from './lib/radar.ts';
import * as digest from './lib/digest.ts';
import * as backtest from './lib/backtest.ts';
import { chartTrades, ledger, editBuy, deleteBuy, realizedReport } from './lib/ledger.ts';
import { undo, undoInfo, loadPortfolio } from './lib/store.ts';
import * as charts from './lib/charts.ts';
import * as journal from './lib/journal.ts';
import { portfolioPerformance } from './lib/performance.ts';
import {
  sessions, failState, loadAuth, setPin, verifyPin, newSession, sessionValid, getCookie, setSessionCookie, PIN_RE, sameOriginWrite,
} from './lib/auth.ts';
import * as agentlink from './lib/agentlink.ts';
import * as agentproc from './lib/agentproc.ts';
import { activeBook, bookChanges, chosenBook, chooseBook, isBook, withBook } from './lib/book.ts';
import * as paper from './lib/paper.ts';

/** A parsed JSON request body: untrusted, {} when missing or malformed. The lib functions validate it. */
type Body = Record<string, any>;

// --------------------------------------------------------------------------
// HTTP server
// --------------------------------------------------------------------------
function sendJson(res: ServerResponse, status: number, obj: unknown): void {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req: IncomingMessage): Promise<Body> {
  return new Promise((resolve) => {
    // Collect Buffers, not strings: a multi-byte UTF-8 character split across
    // two chunks would be corrupted if each chunk were decoded on its own.
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const finish = (v: Body) => { if (!done) { done = true; resolve(v); } }; // always settle, even on teardown
    const MAX = 25e6; // big enough for full broker statements
    req.on('data', (c: Buffer) => { chunks.push(c); size += c.length; if (size > MAX) { req.destroy(); finish({}); } });
    req.on('end', () => {
      try { const body = Buffer.concat(chunks).toString('utf8'); finish(body ? JSON.parse(body) : {}); }
      catch { finish({}); }
    });
    req.on('aborted', () => finish({}));
    req.on('error', () => finish({}));
    req.on('close', () => finish({}));
  });
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
};
// Content-hashed build chunks (esbuild's 8-character hash) never change under
// the same URL, so the browser may keep them without asking again (H1).
const HASHED_CHUNK = /^\/app\/chunks\/[^/]+-[A-Z0-9]{8}\.(js|css)$/;
function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): void {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  // Structural containment: a plain prefix check would also accept sibling
  // directories like <root>/publicx. path.relative leaves only via ".." or an
  // absolute jump.
  const relCheck = path.relative(PUBLIC_DIR, filePath);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) { res.writeHead(403); return void res.end('Forbidden'); }
  fs.stat(filePath, (serr, st) => {
    if (serr || !st.isFile()) { res.writeHead(404); return void res.end('Not found'); }
    // no-cache = revalidate each load, so UI updates (and sw.js) are never stuck;
    // the ETag lets an unchanged file answer 304 with no body.
    const etag = 'W/"' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '"';
    const cache = HASHED_CHUNK.test(rel) ? 'public, max-age=31536000, immutable' : 'no-cache';
    const head = { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': cache, ETag: etag };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return void res.end(); }
    fs.readFile(filePath, (err, buf) => {
      if (err) { res.writeHead(404); return void res.end('Not found'); }
      res.writeHead(200, head);
      res.end(buf);
    });
  });
}

// Book edits refused in PAPER mode (orders are the only way in). Watchlist,
// alerts, charts and the journal stay editable.
const PAPER_READONLY = /^\/api\/(portfolio\/(buy|sell|delete|import|reset|transfer)|accounts\/(add|rename|remove)|cash|ledger\/(edit|delete)|undo|settings\/withholding|costbasis\/set)$/;

// Server-sent events: paper order, ticket and sync events, stream status, and
// the REAL/PAPER choice, which every open terminal must follow.
const paperClients = new Set<ServerResponse>();
const broadcast = (e: unknown) => { const line = `data: ${JSON.stringify(e)}\n\n`; for (const r of paperClients) r.write(line); };
paper.bus.on('change', broadcast);
bookChanges.on('change', (book: string) => broadcast({ kind: 'book-choice', book, at: Date.now() }));
setInterval(() => { for (const r of paperClients) r.write(': ping\n\n'); }, 25_000).unref();
function paperStream(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`data: ${JSON.stringify({ kind: 'hello', at: Date.now() })}\n\n`);
  paperClients.add(res);
  req.on('close', () => paperClients.delete(res));
}

// Symbol lists from ?symbols=a,b,c: trimmed and de-duplicated ignoring case, capped per request
// (BOOKRACE-001; the same cap as /api/history/batch). Fetches are also bounded in lib/market.ts.
// The first spelling is kept, because callers match the returned symbol against what they sent.
const MAX_SYMBOLS = 200;
const symbolList = (u: URL): string[] => {
  const seen = new Map<string, string>();
  for (const s of (u.searchParams.get('symbols') || '').split(',').map((x) => x.trim()).filter(Boolean)) if (!seen.has(s.toUpperCase())) seen.set(s.toUpperCase(), s);
  return [...seen.values()];
};

// FEAT-017/015: whole-book weights (% of net worth) and the guardrail report, shared by several panels.
type BookView = Awaited<ReturnType<typeof portfolioWithQuotes>>;
function bookWeights(all: BookView) {
  return all.positions.map((x) => ({ symbol: x.symbol, weight: all.summary.netWorth > 0 ? (x.marketValue / all.summary.netWorth) * 100 : 0, last: x.last, currency: x.currency }));
}
// Held currencies with no rate to base. Their amounts were counted one-for-one,
// so net worth and every weight are wrong; a currency seen only in past sells is not.
function fxGap(all: BookView): FxGap {
  const held = new Set([...all.positions.map((x) => x.currency), ...all.cash.filter((c) => c.amount !== 0).map((c) => c.ccy)].map((c) => c.toUpperCase()));
  return { base: all.base, missing: all.fxMissing.filter((c) => held.has(c.toUpperCase())) };
}
async function guardrailReport(base: string) {
  const all = await portfolioWithQuotes(base, 'ALL');
  const accounts = [];
  for (const a of listAccounts().accounts) accounts.push({ id: a.id, name: a.name, netWorth: (await portfolioWithQuotes(base, a.id)).summary.netWorth });
  return guardrails.evaluate({ base: all.base, positions: all.positions, cash: all.cash, accounts, fxMissing: fxGap(all).missing }, guardrails.loadLimits());
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Applied to every response: the terminal must not be framed or MIME-sniffed.
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // DNS-rebinding defense: when bound to loopback, only answer requests whose
  // Host is this machine (a rebound origin would not carry the session cookie,
  // but rejecting the host outright closes the class). HOST=0.0.0.0 is a
  // deliberate LAN exposure and opts out of this check.
  if (HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost') {
    const h = String(req.headers.host || '').toLowerCase();
    const name = h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0];
    if (name !== 'localhost' && name !== '127.0.0.1' && name !== '[::1]' && name !== '::1') {
      res.writeHead(403);
      return void res.end('Forbidden');
    }
  }
  const u = new URL(req.url!, `http://${req.headers.host}`); // always set on a server request
  const p = u.pathname;
  // CSRF: SameSite=Strict still sends the cookie from another port on
  // localhost (same site), so a browser write must come from this origin.
  // Non-browser clients (the agent's bearer token, tests) send neither header.
  if (p.startsWith('/api/') && req.method !== 'GET' && req.method !== 'HEAD' && !sameOriginWrite(req)) {
    return sendJson(res, 403, { error: 'Cross-origin request refused' });
  }
  try {
    if (p === '/api/health') return sendJson(res, 200, { ok: true, time: Date.now() });

    // ---- auth (always reachable) ----
    if (p === '/api/auth/status') {
      return sendJson(res, 200, { pinSet: !!loadAuth(), authed: sessionValid(getCookie(req, 'sid')), book: chosenBook() });
    }
    if (p === '/api/auth/setup' && req.method === 'POST') {
      if (loadAuth()) return sendJson(res, 400, { error: 'A PIN is already set' });
      const b = await readBody(req); const pin = String(b.pin || '');
      if (!PIN_RE.test(pin)) return sendJson(res, 400, { error: 'PIN must be 4–12 digits' });
      await setPin(pin); setSessionCookie(res, newSession());
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || 'unknown';
      const f = failState(ip);
      if (Date.now() < f.until) return sendJson(res, 429, { error: `Too many tries — wait ${Math.ceil((f.until - Date.now()) / 1000)}s` });
      const b = await readBody(req);
      if (await verifyPin(String(b.pin || ''))) {
        f.n = 0; setSessionCookie(res, newSession());
        if (isBook(b.book)) chooseBook(b.book); // the lock screen's REAL / PAPER choice
        return sendJson(res, 200, { ok: true, book: chosenBook() });
      }
      f.n++;
      if (f.n >= 5) f.until = Date.now() + Math.min(300, 15 * (f.n - 4)) * 1000;
      return sendJson(res, 401, { error: 'Wrong PIN' });
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      const t = getCookie(req, 'sid'); if (t) sessions.delete(t);
      res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/auth/change' && req.method === 'POST') {
      const b = await readBody(req);
      if (!sessionValid(getCookie(req, 'sid'))) return sendJson(res, 401, { error: 'Locked' });
      if (!(await verifyPin(String(b.current || '')))) return sendJson(res, 401, { error: 'Current PIN is wrong' });
      if (!PIN_RE.test(String(b.pin || ''))) return sendJson(res, 400, { error: 'New PIN must be 4–12 digits' });
      await setPin(String(b.pin));
      // A PIN rotation must invalidate every existing session (a stolen cookie
      // would otherwise survive the change). Re-issue one for this client.
      sessions.clear();
      setSessionCookie(res, newSession());
      return sendJson(res, 200, { ok: true });
    }
    // ---- gate everything else under /api/ behind a valid session ----
    // NOTE: the gate must fail CLOSED. When no PIN exists yet (fresh install, or
    // after deleting auth.json to reset a forgotten PIN) every /api route would
    // otherwise be wide open — so an unauthenticated caller is rejected here too.
    // The local agent's bearer token may read a fixed GET allowlist without a
    // session; a token on any other method or path is refused outright.
    const agentToken = p.startsWith('/api/') ? agentlink.tokenCheck(req, p) : 'none';
    if (agentToken === 'deny') return sendJson(res, 403, { error: 'Agent token not allowed here' });
    // Fails closed before a PIN exists, for the token too.
    if (p.startsWith('/api/') && (!loadAuth() || (agentToken !== 'ok' && !sessionValid(getCookie(req, 'sid'))))) {
      return sendJson(res, 401, { error: 'Locked. Enter your PIN.' });
    }

    if (p === '/api/agent-status' && req.method === 'GET') return sendJson(res, 200, agentproc.status());

    // A terminal states the book it is showing on writes; one left behind by a
    // switch elsewhere is refused rather than writing into the other book.
    const shown = req.headers['x-finsight-book'];
    if (p.startsWith('/api/') && req.method !== 'GET' && shown !== undefined && shown !== activeBook() && p !== '/api/book') {
      return sendJson(res, 409, { error: `The portfolio is now ${activeBook().toUpperCase()}. This tab is reloading; nothing was changed.` });
    }

    // ---- REAL / PAPER book (FEAT-012) ----
    if (p === '/api/book' && req.method === 'GET') return sendJson(res, 200, { book: chosenBook() });
    if (p === '/api/book' && req.method === 'POST') {
      const b = await readBody(req);
      if (!isBook(b.book)) return sendJson(res, 400, { error: 'Mode must be real or paper' });
      return sendJson(res, 200, { book: chooseBook(b.book) });
    }
    if (p.startsWith('/api/paper/')) {
      try {
        if (p === '/api/paper/state' && req.method === 'GET') return sendJson(res, 200, await paper.paperState());
        if (p === '/api/paper/settings' && req.method === 'GET') return sendJson(res, 200, paper.getSettings());
        if (p === '/api/paper/stream' && req.method === 'GET') return paperStream(req, res);
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
        const b = await readBody(req);
        // The agent token reaches only orders and cancels (lib/agentlink.ts); everything else is the user's.
        if (p === '/api/paper/orders') {
          return sendJson(res, 200, agentToken === 'ok'
            ? await paper.placeKestrelOrder(b, typeof b.threadId === 'string' ? b.threadId.slice(0, 64) : undefined)
            : await paper.placeUserOrder(b));
        }
        if (p === '/api/paper/orders/cancel') return sendJson(res, 200, await paper.cancelOrder(b.id, agentToken === 'ok' ? 'kestrel' : 'user'));
        if (p === '/api/paper/tickets/decide') return sendJson(res, 200, await paper.decideTicket(b.id, b.approve === true));
        if (p === '/api/paper/settings') return sendJson(res, 200, paper.setSettings(b));
        if (p === '/api/paper/connect') return sendJson(res, 200, await paper.connect(b.keyId, b.secret));
        if (p === '/api/paper/disconnect') return sendJson(res, 200, paper.disconnect());
        if (p === '/api/paper/sync') return sendJson(res, 200, await paper.sync());
      } catch (err) {
        const status = (err as { status?: number }).status;
        return sendJson(res, status && status >= 500 ? 502 : 400, { error: String(err && (err as Error).message || err) });
      }
      return sendJson(res, 404, { error: 'Unknown endpoint' });
    }
    // The PAPER book mirrors Alpaca: only orders change it.
    if (activeBook() === 'paper' && req.method === 'POST' && PAPER_READONLY.test(p)) {
      return sendJson(res, 409, { error: 'PAPER mode mirrors your Alpaca paper account. Place an order instead, or switch to REAL to edit your own portfolio.' });
    }
    // ---- chat panel -> local agent service (session-gated proxy, SSE passthrough) ----
    if (p.startsWith('/api/agent/')) return agentlink.proxy(req, res, p, u.search);

    // ---- chart workspace (drawings, layouts) + trade journal ----
    if (p.startsWith('/api/charts/') || p.startsWith('/api/journal')) {
      try {
        if (p === '/api/charts/drawings' && req.method === 'GET') return sendJson(res, 200, { drawings: charts.getDrawings(u.searchParams.get('symbol')) });
        if (p === '/api/charts/drawings' && req.method === 'POST') { const b = await readBody(req); return sendJson(res, 200, { ok: true, count: charts.putDrawings(b.symbol, b.drawings) }); }
        if (p === '/api/charts/layouts' && req.method === 'GET') return sendJson(res, 200, charts.getLayouts());
        if (p === '/api/charts/current' && req.method === 'POST') { const b = await readBody(req); charts.putCurrent(b.cfg); return sendJson(res, 200, { ok: true }); }
        if (p === '/api/charts/layouts/save' && req.method === 'POST') { const b = await readBody(req); charts.saveLayout(b.name, b.cfg); return sendJson(res, 200, charts.getLayouts()); }
        if (p === '/api/charts/layouts/delete' && req.method === 'POST') { const b = await readBody(req); charts.deleteLayout(b.name); return sendJson(res, 200, charts.getLayouts()); }
        if (p === '/api/journal' && req.method === 'GET') {
          const entries = journal.list(), byKind: Record<string, ReturnType<typeof journal.stats>> = {};
          journal.KINDS.forEach((k) => { byKind[k] = journal.stats(entries.filter((e) => e.kind === k)); });
          return sendJson(res, 200, { entries, stats: journal.stats(entries), byKind });
        }
        if (p === '/api/journal/create' && req.method === 'POST') return sendJson(res, 200, { entry: journal.create(await readBody(req)) });
        if (p === '/api/journal/update' && req.method === 'POST') { const b = await readBody(req); return sendJson(res, 200, { entry: journal.update(b.id, b.entry) }); }
        if (p === '/api/journal/delete' && req.method === 'POST') { const b = await readBody(req); return sendJson(res, 200, { ok: journal.remove(b.id) }); }
        if (p === '/api/journal/image' && req.method === 'POST') { const b = await readBody(req); journal.saveImage(b.id, b.dataUrl); return sendJson(res, 200, { ok: true }); }
        if (p === '/api/journal/image' && req.method === 'GET') {
          const f = journal.imagePath(u.searchParams.get('id'));
          if (!f) return sendJson(res, 404, { error: 'No image' });
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
          return void fs.createReadStream(f).pipe(res);
        }
        if (p === '/api/journal/csv' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="finsight-journal.csv"', 'Cache-Control': 'no-store' });
          return void res.end(journal.toCsv(journal.list()));
        }
      } catch (err) {
        return sendJson(res, 400, { error: String(err && (err as Error).message || err) });
      }
    }

    if (p === '/api/fund') {
      const symbol = (u.searchParams.get('symbol') || '').trim();
      if (!/^[A-Za-z0-9.^=-]{1,24}$/.test(symbol)) return sendJson(res, 400, { error: 'symbol required' });
      try { return sendJson(res, 200, await getFundProfile(symbol)); }
      catch (e) { return sendJson(res, 404, { error: String((e as Error).message || e).slice(0, 200) }); }
    }
    if (p === '/api/quote') {
      const symbols = symbolList(u);
      if (!symbols.length) return sendJson(res, 400, { error: 'symbols required' });
      if (symbols.length > MAX_SYMBOLS) return sendJson(res, 400, { error: `at most ${MAX_SYMBOLS} symbols` });
      return sendJson(res, 200, { quotes: await getQuotes(symbols) });
    }
    // Earnings and dividend dates for any symbols (not only holdings).
    if (p === '/api/quote-details') {
      const symbols = (u.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
      if (!symbols.length) return sendJson(res, 400, { error: 'symbols required' });
      return sendJson(res, 200, { details: await getQuoteDetails(symbols) });
    }
    if (p === '/api/history') {
      const symbol = u.searchParams.get('symbol');
      if (!symbol) return sendJson(res, 400, { error: 'symbol required' });
      return sendJson(res, 200, await getHistory(symbol, u.searchParams.get('range') || '1mo', u.searchParams.get('interval') || '1d'));
    }
    // Many symbols in one call (strategy scans): shares the history cache, bounded fan-out.
    if (p === '/api/history/batch') {
      const symbols = [...new Set((u.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean))];
      if (!symbols.length) return sendJson(res, 400, { error: 'symbols required' });
      if (symbols.length > 200) return sendJson(res, 400, { error: 'at most 200 symbols' });
      const range = u.searchParams.get('range') || '1y', interval = u.searchParams.get('interval') || '1d';
      const results: Record<string, unknown> = {}; let i = 0;
      await Promise.all(Array.from({ length: Math.min(6, symbols.length) }, async () => {
        while (i < symbols.length) {
          const s = symbols[i++]!;
          try { results[s.toUpperCase()] = await getHistory(s, range, interval); }
          catch (e) { results[s.toUpperCase()] = { error: String(e && (e as Error).message || e) }; }
        }
      }));
      return sendJson(res, 200, { range, interval, results });
    }
    if (p === '/api/search') {
      const q = u.searchParams.get('q') || '';
      if (q.length < 1) return sendJson(res, 200, []);
      return sendJson(res, 200, await search(q));
    }
    if (p === '/api/markets') return sendJson(res, 200, await getMarkets());
    if (p === '/api/worldbank') {
      const country = u.searchParams.get('country') || 'WLD';
      const indicator = u.searchParams.get('indicator') || 'NY.GDP.MKTP.CD';
      return sendJson(res, 200, await worldBank(country, indicator));
    }
    if (p === '/api/fred') {
      return sendJson(res, 200, await getFred(
        u.searchParams.get('series') || 'DGS10',
        u.searchParams.get('transform') || 'lin',
        u.searchParams.get('start') || '2015-01-01'));
    }

    const base = u.searchParams.get('base') || 'SGD';
    const acct = u.searchParams.get('account') || undefined; // undefined -> active account

    // accounts
    if (p === '/api/accounts' && req.method === 'GET') return sendJson(res, 200, listAccounts());
    if (p === '/api/accounts/add' && req.method === 'POST') {
      const b = await readBody(req); const id = await accountAdd(b.name, b.type);
      return sendJson(res, 200, { ...listAccounts(), newId: id });
    }
    if (p === '/api/accounts/rename' && req.method === 'POST') {
      const b = await readBody(req); await accountRename(b.id, b.name, b.type);
      return sendJson(res, 200, listAccounts());
    }
    if (p === '/api/accounts/remove' && req.method === 'POST') {
      const b = await readBody(req); await accountRemove(b.id);
      return sendJson(res, 200, listAccounts());
    }

    if (p === '/api/portfolio/sandbox' && req.method === 'GET') {
      const currency = u.searchParams.get('currency') || '';
      const symbols = u.searchParams.getAll('symbol');
      if (!acct || acct === 'ALL' || !SANDBOX_CURRENCY.test(currency)) {
        return sendJson(res, 400, { error: 'Choose one account and a currency.' });
      }
      if (symbols.length > MAX_DRAFT_TRADES || symbols.some((s) => !SANDBOX_SYMBOL.test(s))) {
        return sendJson(res, 400, { error: 'Enter valid symbols for up to 20 draft trades.' });
      }
      const snapshot = await sandboxSnapshot(acct, currency, symbols);
      return snapshot ? sendJson(res, 200, snapshot) : sendJson(res, 404, { error: 'Account not found.' });
    }
    if (p === '/api/portfolio' && req.method === 'GET') return sendJson(res, 200, await portfolioWithQuotes(base, acct));
    if (p === '/api/portfolio/buy' && req.method === 'POST') {
      const b = await readBody(req); await buy(b.symbol, b.quantity, b.price, b.date ? Date.parse(b.date) : null, acct, base);
      return sendJson(res, 200, await portfolioWithQuotes(base, acct));
    }
    if (p === '/api/portfolio/transfer' && req.method === 'POST') {
      const b = await readBody(req); await transfer(b.symbol, b.quantity, acct, b.toAccount);
      return sendJson(res, 200, await portfolioWithQuotes(base, acct));
    }
    if (p === '/api/portfolio/reconcile' && req.method === 'POST') {
      if (activeBook() !== 'real') return sendJson(res, 409, { error: 'Switch to REAL to compare an IBKR statement.' });
      if (!acct || acct === 'ALL') return sendJson(res, 400, { error: 'Choose one account to reconcile.' });
      const b = await readBody(req);
      const account = loadPortfolio({ backupCorrupt: false }).accounts.find((a) => a.id === acct);
      if (!account) return sendJson(res, 404, { error: 'Account not found.' });
      try { return sendJson(res, 200, reconcileStatement(account, b?.csv, b?.cutoff, b?.confirmed)); }
      catch (e) { return sendJson(res, 400, { error: (e as Error).message }); }
    }
    if (p === '/api/portfolio/import-preview' && req.method === 'POST') {
      const b = await readBody(req); return sendJson(res, 200, previewTradeImport(b.csv, acct));
    }
    if (p === '/api/portfolio/sell' && req.method === 'POST') {
      const b = await readBody(req); const r = await sell(b.symbol, b.quantity, b.price, acct, base, b.date ? Date.parse(b.date) : null);
      const pf = { ...await portfolioWithQuotes(base, acct), lastRealized: r.realized };
      return sendJson(res, 200, pf);
    }
    if (p === '/api/portfolio/delete' && req.method === 'POST') {
      const b = await readBody(req); await del(b.symbol, acct);
      return sendJson(res, 200, await portfolioWithQuotes(base, acct));
    }
    if (p === '/api/portfolio/import' && req.method === 'POST') {
      const b = await readBody(req); const preview = previewTradeImport(b.csv, acct);
      if (preview.kind === 'trades' && b.replace) throw new Error('Trade imports preserve history; turn off Replace');
      const r = preview.kind === 'trades' ? await importTrades(b.csv, b.previewToken, acct, base) : await importCsv(b.csv, !!b.replace, acct, base);
      const pf = { ...await portfolioWithQuotes(base, acct), imported: r };
      return sendJson(res, 200, pf);
    }
    if (p === '/api/portfolio/reset' && req.method === 'POST') {
      await resetPortfolio(acct); return sendJson(res, 200, await portfolioWithQuotes(base, acct));
    }

    // watchlist
    if (p === '/api/watchlist' && req.method === 'GET') return sendJson(res, 200, { watchlist: await watchlistWithQuotes() });
    if (p === '/api/watchlist/add' && req.method === 'POST') {
      const b = await readBody(req); await watchAdd(b.symbol);
      return sendJson(res, 200, { watchlist: await watchlistWithQuotes() });
    }
    if (p === '/api/watchlist/remove' && req.method === 'POST') {
      const b = await readBody(req); await watchRemove(b.symbol);
      return sendJson(res, 200, { watchlist: await watchlistWithQuotes() });
    }

    // alerts
    if (p === '/api/alerts' && req.method === 'GET') return sendJson(res, 200, { alerts: await alertsWithStatus() });
    if (p === '/api/alerts/add' && req.method === 'POST') {
      const b = await readBody(req); await alertAdd(b);
      return sendJson(res, 200, { alerts: await alertsWithStatus() });
    }
    if (p === '/api/alerts/update' && req.method === 'POST') {
      const b = await readBody(req); await alertUpdate(b);
      return sendJson(res, 200, { alerts: await alertsWithStatus() });
    }
    if (p === '/api/alerts/remove' && req.method === 'POST') {
      const b = await readBody(req); await alertRemove(b.id);
      return sendJson(res, 200, { alerts: await alertsWithStatus() });
    }

    // news
    if (p === '/api/news') return sendJson(res, 200, { news: await getNews(u.searchParams.get('symbol') || '') });

    // categories (sector) + portfolio performance (charts/heatmap)
    if (p === '/api/categories') {
      const symbols = symbolList(u);
      if (!symbols.length) return sendJson(res, 200, {});
      if (symbols.length > MAX_SYMBOLS) return sendJson(res, 400, { error: `at most ${MAX_SYMBOLS} symbols` });
      return sendJson(res, 200, await getCategories(symbols));
    }
    if (p === '/api/dividends') {
      return sendJson(res, 200, await dividendsReport(base, acct));
    }
    if (p === '/api/guardrails' || p === '/api/guardrails/limits') {
      // FEAT-017: whole-book exposures against the user's own limits (read-only; flags, never orders).
      if (p === '/api/guardrails/limits' && req.method === 'POST') {
        try { guardrails.saveLimits((await readBody(req)).limits); }
        catch (e) { return sendJson(res, 400, { error: (e as Error).message }); }
      }
      return sendJson(res, 200, await guardrailReport(base));
    }
    if (p === '/api/thesis-reviews' || p.startsWith('/api/thesis-reviews/')) {
      try {
        const body = req.method === 'POST' ? await readBody(req) : undefined;
        const symbol = thesisReviews.reviewSymbol(u.searchParams.get('symbol'));
        if (req.method === 'GET' && p === '/api/thesis-reviews') return sendJson(res, 200, thesisReviews.history(symbol));
        if (req.method === 'GET' && p === '/api/thesis-reviews/filing') return sendJson(res, 200, await latestFiling(symbol));
        if (req.method === 'POST' && p === '/api/thesis-reviews/preview') return sendJson(res, 200, thesisReviews.previewReview(symbol, body));
        if (req.method === 'POST' && p === '/api/thesis-reviews/save') return sendJson(res, 200, thesisReviews.saveReview(symbol, body));
        return sendJson(res, 404, { error: 'Unknown endpoint' });
      } catch (e) { return sendJson(res, 400, { error: (e as Error).message }); }
    }
    if (p === '/api/theses' || p.startsWith('/api/theses/')) {
      // FEAT-017 §2: owner-written theses joined with whole-book holdings.
      if (req.method === 'POST') {
        const b = await readBody(req);
        try {
          if (p === '/api/theses/save') theses.upsert(b.thesis);
          else if (p === '/api/theses/delete') theses.remove(b.symbol);
          else if (p === '/api/theses/check') theses.addCheck(b.symbol, b.check);
          else return sendJson(res, 404, { error: 'Unknown endpoint' });
        } catch (e) { return sendJson(res, 400, { error: (e as Error).message }); }
      } else if (p !== '/api/theses') return sendJson(res, 404, { error: 'Unknown endpoint' });
      const all = await portfolioWithQuotes(base, 'ALL');
      return sendJson(res, 200, theses.report(bookWeights(all), theses.list(), Date.now(), fxGap(all)));
    }
    if (p === '/api/costs') return sendJson(res, 200, await costsReport(base, acct, u.searchParams.get('range') || 'max')); // FEAT-015 §1
    if (p === '/api/costbasis' || p.startsWith('/api/costbasis/')) {
      // FEAT-015 §3: flags suspect costs; only a cost the owner types is written (ledger + undo).
      if (req.method === 'POST') {
        const b = await readBody(req);
        try {
          if (p === '/api/costbasis/mark') costbasis.setMark(b.account, b.symbol, b.status, b.note);
          else if (p === '/api/costbasis/set') await costbasis.setAverageCost(b.account, b.symbol, b.avgCost);
          else return sendJson(res, 404, { error: 'Unknown endpoint' });
        } catch (e) { return sendJson(res, 400, { error: (e as Error).message }); }
      } else if (p !== '/api/costbasis') return sendJson(res, 404, { error: 'Unknown endpoint' });
      const all = await portfolioWithQuotes(base, 'ALL');
      const unquoted = new Set(all.positions.filter((x) => !x.quoted).map((x) => x.symbol.toUpperCase()));
      return sendJson(res, 200, await costbasis.costReview({ unquoted, check: req.method === 'GET' && u.searchParams.get('check') === '1' }));
    }
    if (p === '/api/radar') {
      // FEAT-015 §4: upcoming events joined with the owner's own records (prompts, never trades).
      const all = await portfolioWithQuotes(base, 'ALL');
      const w = bookWeights(all), fx = fxGap(all);
      const days = Math.min(90, Math.max(7, Number(u.searchParams.get('days')) || 30));
      return sendJson(res, 200, await radarReport({ weights: Object.fromEntries(w.map((x) => [x.symbol.toUpperCase(), x.weight])),
        theses: theses.report(w, theses.list(), Date.now(), fx).rows, guardrails: (await guardrailReport(base)).checks, fx }, days));
    }
    if (p === '/api/digest' || p === '/api/digest/save') {
      // FEAT-015 §5: generated on request only; saving writes DATA_DIR/digests. No schedule, no delivery.
      if (p === '/api/digest/save' && req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
      const all = await portfolioWithQuotes(base, 'ALL');
      const w = bookWeights(all), fx = fxGap(all);
      const safe = <T,>(f: () => Promise<T> | T): Promise<T | null> => Promise.resolve().then(f).catch(() => null);
      const [perf, gr, cr] = await Promise.all([safe(() => portfolioPerformance('1mo', base, 'ALL', 'none')), safe(() => guardrailReport(base)),
        safe(() => costbasis.costReview({ unquoted: new Set(all.positions.filter((x) => !x.quoted).map((x) => x.symbol.toUpperCase())) }))]);
      const th = await safe(() => theses.report(w, theses.list(), Date.now(), fx));
      const rd = await safe(() => radarReport({ weights: Object.fromEntries(w.map((x) => [x.symbol.toUpperCase(), x.weight])), theses: th?.rows ?? [], guardrails: gr?.checks ?? [], fx }, 14));
      const now = Date.now();
      const d = digest.compose({ now, base: all.base, week: perf ? digest.weekFrom((perf as { points: { t: number; value: number; invested: number }[] }).points, now) : null,
        guardrails: gr, theses: th, decisions: await safe(() => decisionsReport()), radar: rd, costReview: cr, fx });
      return sendJson(res, 200, { ...d, savedAs: p === '/api/digest/save' ? digest.save(d) : null });
    }
    if (p.startsWith('/api/backtest/')) {
      // FEAT-015 §6: research runs and an owner-recorded "paper" status (forward tracking only; never orders).
      try {
        if (p === '/api/backtest/strategies' && req.method === 'GET') {
          const all = await portfolioWithQuotes(base, 'ALL');
          const universe = [...new Set([...all.positions.filter((x) => x.quoted).map((x) => x.symbol.toUpperCase()), ...loadPortfolio().watchlist.map((x) => x.toUpperCase())])]
            .filter((x) => !/[=^]/.test(x) && !/-USD$/.test(x)).slice(0, backtest.MAX_SYMBOLS);
          return sendJson(res, 200, { strategies: backtest.strategies(), defaultUniverse: universe, gate: backtest.GATE });
        }
        if (p === '/api/backtest/paper' && req.method === 'GET') return sendJson(res, 200, { tracks: await backtest.paperTracks() });
        if (req.method === 'POST') {
          const b = await readBody(req);
          if (p === '/api/backtest/run') return sendJson(res, 200, await backtest.backtest(b.strategy, b.symbols, b.range));
          if (p === '/api/backtest/promote') return sendJson(res, 200, { record: await backtest.promote(b.strategy, b.symbols, b.range, b.note), strategies: backtest.strategies() });
          if (p === '/api/backtest/status') { backtest.setStatus(b.strategy, b.status); return sendJson(res, 200, { strategies: backtest.strategies() }); }
        }
      } catch (e) { return sendJson(res, 400, { error: (e as Error).message }); }
      return sendJson(res, 404, { error: 'Unknown endpoint' });
    }
    if (p === '/api/decision-followups') {
      if (req.method === 'GET') return sendJson(res, 200, listFollowups());
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      try { return sendJson(res, 200, saveFollowup(await readBody(req))); }
      catch (e) { return sendJson(res, 400, { error: (e as Error).message }); }
    }
    if (p === '/api/decisions' && req.method === 'GET') return sendJson(res, 200, decisionsReport()); // FEAT-017 §3, read-only
    if (p === '/api/events') return sendJson(res, 200, await upcomingEvents(acct));
    if (p === '/api/discover') return sendJson(res, 200, await discover(acct));
    if (p === '/api/settings/withholding' && req.method === 'POST') {
      const b = await readBody(req); return sendJson(res, 200, { withholding: await setWithholding(b.market, b.pct) });
    }
    if (p === '/api/cash' && req.method === 'POST') {
      const b = await readBody(req); await setCash(b.ccy, b.amount, acct);
      return sendJson(res, 200, await portfolioWithQuotes(base, acct));
    }

    // ledger, realized report, undo
    if (p === '/api/chart-trades' && req.method === 'GET') return sendJson(res, 200, chartTrades(u.searchParams.get('symbol'), acct));
    if (p === '/api/ledger' && req.method === 'GET') return sendJson(res, 200, await ledger(base, acct));
    if (p === '/api/ledger/edit' && req.method === 'POST') {
      const b = await readBody(req); return sendJson(res, 200, await editBuy(b.id, b, base));
    }
    if (p === '/api/ledger/delete' && req.method === 'POST') {
      const b = await readBody(req); return sendJson(res, 200, await deleteBuy(b.id));
    }
    if (p === '/api/realized') return sendJson(res, 200, await realizedReport(base, acct));
    if (p === '/api/undo' && req.method === 'GET') return sendJson(res, 200, undoInfo());
    if (p === '/api/undo' && req.method === 'POST') return sendJson(res, 200, await undo());
    if (p === '/api/portfolio/performance') {
      return sendJson(res, 200, await portfolioPerformance(u.searchParams.get('range') || '1y', base, acct, u.searchParams.get('benchmark') || undefined));
    }
    // FEAT-018 look-through: read-only, from DATA_DIR/etf-holdings snapshots.
    if (p === '/api/exposure' && req.method === 'GET') {
      const asOf = u.searchParams.get('asOf');
      if (asOf !== null && !isCalendarDate(asOf)) return sendJson(res, 400, { error: 'asOf must be a real date as YYYY-MM-DD' });
      return sendJson(res, 200, await exposureReport(base, acct, asOf ?? undefined));
    }
    if (p === '/api/fx-risk') {
      return sendJson(res, 200, await fxRisk(base, acct));
    }
    if (p === '/api/calendar') {
      return sendJson(res, 200, await getCalendar());
    }

    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown endpoint' });
    return serveStatic(req, res, p);
  } catch (err) {
    const status = (err as { status?: number }).status; // e.g. 404 for an unknown account
    return sendJson(res, status && status >= 400 && status < 500 ? status : 500, { error: String(err && (err as Error).message || err) });
  }
}
// Each request stays on the book chosen when it arrived: a write awaits quotes
// between load and save, and a switch in that gap must not move it to the other book.
const server = http.createServer((req, res) => {
  const book = chosenBook();
  res.setHeader('X-FinSight-Book', book); // lets every caller see which book answered
  return withBook(book, () => handle(req, res));
});

// Background alert checker — evaluates alerts on a timer and fires desktop
// notifications even when no browser is open. Override cadence with ALERT_INTERVAL (seconds).
const ALERT_INTERVAL = Math.max(15, Number(process.env.ALERT_INTERVAL) || 60) * 1000;
setInterval(() => { withBook(chosenBook(), () => evaluateAlerts(true)).catch(() => console.warn('Alert evaluation failed; see application diagnostics.')); }, ALERT_INTERVAL);

agentlink.ensureLink(); // creates DATA_DIR/agent-link.json (0600) for the optional local agent
// PORT may be a numeric string from the environment; listen() accepts that.
server.listen(PORT as number, HOST, () => {
  // A second launch on the same port must not recover the running server's active tickets.
  paper.startPaper();
  console.log(`\n  FINSIGHT // PERSONAL TERMINAL`);
  console.log(`  running at  http://localhost:${PORT}  (bound to ${HOST})`);
  console.log(`  portfolio   ${PORTFOLIO_FILE}`);
  console.log(`  data        free / no-key (Yahoo Finance, World Bank, FRED)`);
  console.log(`  alerts      background check every ${ALERT_INTERVAL / 1000}s` +
    (process.env.NOTIFY === '0' ? ' (desktop notifications off)' : ' → macOS notifications'));
  agentproc.start(PORT).then((s) => {
    const msg = ({ running: `started (log: ${agentproc.status().logFile})`, external: s.message, disabled: 'off (AGENT_AUTOSTART=0)', 'not-installed': 'not installed: run  npm run agent:install' } as Record<string, string>)[s.status] || s.message;
    console.log(`  agent       ${msg}\n`);
  }).catch((e) => console.log(`  agent       failed to start: ${e.message}\n`));
});

// A busy port must not crash-loop under launchd KeepAlive; explain and exit cleanly.
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`FINSIGHT failed to start: port ${PORT} is already in use.\n` +
      `  Is another instance running? Try:  PORT=9000 node server.ts`);
    process.exit(1);
  }
  console.error('FINSIGHT server error:', e.message);
  process.exit(1);
});

// Graceful shutdown so in-flight requests finish and no temp files are stranded.
function shutdown(sig: string) {
  console.log(`\n${sig} received — closing server…`);
  persistNow(); // keep the warm cache for the next start
  agentproc.stop().finally(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 4000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGHUP', () => shutdown('SIGHUP')); // Terminal window closed: stop the agent too

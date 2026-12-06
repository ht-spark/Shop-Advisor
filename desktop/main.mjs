import { app, BrowserWindow, dialog, Menu, protocol, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const clean = __SHOP_ADVISOR_CLEAN__;
const scheme = clean ? 'shop-advisor-workspace' : 'shop-advisor';
const home = `${scheme}://app/`;
const assets = join(app.getAppPath(), 'dist');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const contentPolicy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

if (clean) {
  const profile = app.commandLine.getSwitchValue('user-data-dir') || join(app.getPath('appData'), '小店参谋（桌面版）');
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}

protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const userData = app.getPath('userData');
if (clean) process.env.PI_CODING_AGENT_DIR = join(userData, 'agent');
const { createPiHandler } = await import('./pi-handler.mjs');
const token = randomBytes(32).toString('hex');
const handlePi = createPiHandler(token, undefined, userData);
const piServer = createServer((request, response) => {
  void handlePi(request, response, () => {
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: '暂时无法连接分析服务，请重新打开小店参谋。' }));
  });
});

async function serve(request) {
  if (!request.url.startsWith(home)) return new Response(null, { status: 404 });
  const { pathname, search } = new URL(request.url);
  if (pathname.startsWith('/api/pi/') || pathname.startsWith('/api/semantics/')) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    try {
      return await fetch(`http://127.0.0.1:${piServer.address().port}${pathname}${search}`, {
        method: 'POST',
        headers: {
          'Content-Type': request.headers.get('content-type') ?? '',
          'X-Shop-Client': request.headers.get('x-shop-client') ?? '',
          'X-Shop-Desktop': token,
        },
        body: request.body,
        duplex: 'half',
        signal: request.signal,
      });
    } catch {
      return Response.json({ message: '无法连接本机服务，请重新打开小店参谋。' }, { status: 503 });
    }
  }

  if (request.method !== 'GET') return new Response(null, { status: 405 });
  try {
    const file = resolve(assets, decodeURIComponent(pathname).slice(1) || 'index.html');
    const type = types[extname(file)];
    if (!file.startsWith(`${assets}${sep}`) || !type) return new Response(null, { status: 404 });
    return new Response(await readFile(file), { headers: {
      'Content-Type': type,
      'Content-Security-Policy': contentPolicy,
      'X-Content-Type-Options': 'nosniff',
    } });
  } catch {
    return new Response(null, { status: 404 });
  }
}

async function openWindow(url = home) {
  const window = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 560,
    minHeight: 620,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(home)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (URL.canParse(url) && ['https:', 'http:'].includes(new URL(url).protocol)) {
      void shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  window.once('ready-to-show', () => window.show());
  await window.loadURL(url);
}

function startupError(error) {
  dialog.showErrorBox('小店参谋无法启动', error.message);
  app.quit();
}

function setMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : [{ role: 'fileMenu' }]),
    { role: 'editMenu' },
    { role: 'viewMenu' },
    ...(!clean ? [{ label: '演示场景', submenu: Object.entries({ orders: '订单量下滑', ticket: '客单价下滑', channel: '门店渠道下滑', missing: '明细数据不足', failure: '查询失败与重试' }).map(([scene, label]) => ({
      label,
      click(_item, window) {
        const url = scene === 'orders' ? home : `${home}?scene=${scene}`;
        const next = window instanceof BrowserWindow ? window.loadURL(url) : openWindow(url);
        void next.catch(startupError);
      },
    })) }] : []),
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  await once(piServer.listen(0, '127.0.0.1'), 'listening');
  protocol.handle(scheme, serve);
  setMenu();
  await openWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void openWindow().catch(startupError);
  });
}).catch(startupError);

app.on('will-quit', () => {
  piServer.close();
  piServer.closeAllConnections();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

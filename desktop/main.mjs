import { app, BrowserWindow, Menu, Tray, dialog, nativeImage, shell } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, createWriteStream, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktopDir = dirname(fileURLToPath(import.meta.url));
const appRoot = app.isPackaged ? app.getAppPath() : resolve(desktopDir, '..');
const runtimeDir = app.isPackaged ? join(process.resourcesPath, 'runtime') : join(appRoot, 'build', 'desktop-runtime');
const assetDir = app.isPackaged ? join(process.resourcesPath, 'desktop-assets') : join(appRoot, 'assets', 'desktop');
const nodeExecutable = join(runtimeDir, process.platform === 'win32' ? 'node.exe' : 'node');
const serverEntry = join(appRoot, 'dist', 'cli.js');
const iconPath = join(assetDir, 'icon.png');
const userDataDir = app.getPath('userData');
const dataDir = join(userDataDir, 'data');
const logDir = join(userDataDir, 'logs');
const logPath = join(logDir, 'desktop-api.log');
const envPath = process.env.REPROLENS_ENV_FILE
  ?? (app.isPackaged ? join(userDataDir, '.env') : (existsSync(join(appRoot, '.env')) ? join(appRoot, '.env') : join(userDataDir, '.env')));

let mainWindow = null;
let tray = null;
let serverProcess = null;
let serverUrl = '';
let logStream = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && quitting) app.quit();
  });
  app.on('activate', () => {
    if (mainWindow) mainWindow.show();
    else void boot();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('io.reprolens.desktop');
    Menu.setApplicationMenu(buildMenu());
    void boot().catch((error) => void failStartup(error));
  }).catch((error) => void failStartup(error));
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'ReproLens',
      submenu: [
        { label: '刷新工作台', accelerator: 'CmdOrCtrl+R', click: () => mainWindow?.reload() },
        { label: '在浏览器中打开', click: () => { if (serverUrl) void shell.openExternal(serverUrl); } },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: '帮助',
      submenu: [
        { label: 'ReproLens 项目主页', click: () => void shell.openExternal('https://github.com/niuxh1/ReproLens') },
        { label: '关于 ReproLens', click: () => void dialog.showMessageBox({
          type: 'info', title: '关于 ReproLens', message: 'ReproLens 复现镜',
          detail: '主张驱动、规则核验、证据优先的论文实验复现工作台。',
        }) },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#102A2E',
    title: 'ReproLens · 复现镜',
    icon: iconPath,
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!serverUrl || !url.startsWith(serverUrl)) event.preventDefault();
  });
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    mainWindow.hide();
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
}

async function boot() {
  if (serverProcess) {
    mainWindow?.show();
    return;
  }

  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  await ensureDesktopEnv();
  createWindow();
  await mainWindow.loadURL(splashDocument());

  if (!existsSync(nodeExecutable)) throw new Error(`桌面运行时缺失：${nodeExecutable}。请先运行 npm run desktop:prepare。`);
  if (!existsSync(serverEntry)) throw new Error(`服务端构建缺失：${serverEntry}。请先运行 npm run build。`);

  const port = await freePort();
  serverUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    REPROLENS_ADDR: `127.0.0.1:${port}`,
    REPROLENS_DATA_DIR: dataDir,
    REPROLENS_ENV_FILE: envPath,
    REPROLENS_DESKTOP: '1',
    REPROLENS_ALLOW_REMOTE: 'false',
    NODE_ENV: 'production',
  };
  serverProcess = spawn(nodeExecutable, [serverEntry, 'serve'], {
    cwd: appRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  logStream = createWriteStream(logPath, { flags: 'a' });
  serverProcess.stdout?.on('data', (chunk) => logStream?.write(chunk));
  serverProcess.stderr?.on('data', (chunk) => logStream?.write(chunk));
  serverProcess.on('exit', (code, signal) => {
    logStream?.write(`\n[desktop] API exited code=${code} signal=${signal}\n`);
    if (!quitting && code !== 0 && serverProcess) {
      void dialog.showMessageBox({ type: 'error', title: 'ReproLens API 已停止', message: `本地服务异常退出（${code ?? signal}）`, detail: `日志：${logPath}` });
    }
  });

  await waitForReady(serverUrl, serverProcess, 60_000);
  await mainWindow.loadURL(serverUrl);
  mainWindow.show();
  createTray();
}

async function ensureDesktopEnv() {
  if (existsSync(envPath)) return;
  const template = [
    '# ReproLens desktop-local settings. Configure your model endpoint here.',
    'REPROLENS_LLM_BASE_URL=',
    'REPROLENS_LLM_API_KEY=',
    'REPROLENS_LLM_MODEL=',
    'REPROLENS_RUNNER=local',
    'REPROLENS_ENABLE_GPU=false',
    'REPROLENS_AUTH_ENABLED=false',
    '',
  ].join('\n');
  await writeFile(envPath, template, { encoding: 'utf8', flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });
}

function createTray() {
  if (tray) return;
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip('ReproLens · 复现镜');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 ReproLens', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
    { label: '在浏览器中打开', click: () => { if (serverUrl) void shell.openExternal(serverUrl); } },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => { mainWindow?.show(); mainWindow?.focus(); });
}

function splashDocument() {
  const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="16" fill="#102A2E"/><path d="M17 13h19l11 11v27H17z" fill="#F7FBFA"/><path d="M36 13v11h11" fill="none" stroke="#A7F3E8" stroke-width="2"/><path d="M22 23h9M22 29h7" stroke="#8FA3AE" stroke-width="2" stroke-linecap="round"/><circle cx="39" cy="39" r="10" fill="none" stroke="#2DD4BF" stroke-width="4"/><circle cx="39" cy="39" r="3.4" fill="#2DD4BF"/><path d="M47 47l5 5" stroke="#2DD4BF" stroke-width="4" stroke-linecap="round"/></svg>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta charset="utf-8"><style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#102A2E;color:#F7FBFA;font:14px system-ui,"Microsoft YaHei",sans-serif}.card{display:flex;align-items:center;gap:18px;padding:28px 32px;border:1px solid #27585e;border-radius:18px;background:#122f34;box-shadow:0 24px 80px rgba(0,0,0,.28)}img{width:64px;height:64px}.name{font-size:22px;font-weight:700;letter-spacing:-.03em}.sub{margin-top:4px;color:#8da3aa;font-size:12px}.bar{width:220px;height:3px;margin-top:18px;overflow:hidden;border-radius:99px;background:#23464c}.bar:after{content:"";display:block;width:42%;height:100%;border-radius:99px;background:#2DD4BF;animation:load 1.2s ease-in-out infinite alternate}@keyframes load{from{transform:translateX(-90%)}to{transform:translateX(210%)}}</style></head><body><main class="card">${logo}<div><div class="name">ReproLens <span style="color:#2DD4BF">/</span> 复现镜</div><div class="sub">正在启动本地证据引擎…</div><div class="bar"></div></div></main></body></html>`)}`;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close(() => {
        if (port) resolvePort(port);
        else reject(new Error('无法分配本地 API 端口'));
      });
    });
  });
}

async function waitForReady(baseUrl, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`本地 API 启动失败，退出码 ${child.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/readyz`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch {
      // The socket is not ready yet; keep polling until the deadline.
    }
    await delay(250);
  }
  throw new Error(`本地 API 启动超时：${baseUrl}`);
}

async function failStartup(error) {
  console.error('[ReproLens desktop]', error);
  await dialog.showMessageBox({
    type: 'error', title: 'ReproLens 启动失败', message: '本地服务未能启动',
    detail: `${error instanceof Error ? error.message : String(error)}\n\n日志：${logPath}`,
  });
  quitting = true;
  app.quit();
}

async function stopServer() {
  if (!serverProcess || serverProcess.exitCode !== null) return;
  serverProcess.kill('SIGTERM');
  await Promise.race([once(serverProcess, 'exit'), delay(5000)]);
  if (serverProcess.exitCode === null && process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(serverProcess.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else if (serverProcess.exitCode === null) {
    serverProcess.kill('SIGKILL');
  }
}

app.on('will-quit', (event) => {
  if (!serverProcess || serverProcess.exitCode !== null) return;
  event.preventDefault();
  quitting = true;
  void stopServer().finally(() => {
    logStream?.end();
    serverProcess = null;
    app.quit();
  });
});
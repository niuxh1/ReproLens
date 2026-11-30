import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { TuiApi } from './api.js';

export interface TuiServerHandle {
  started: boolean;
  child: ChildProcess | null;
  stop(): Promise<void>;
}

export async function ensureTuiServer(serverUrl: string, startServer = true): Promise<TuiServerHandle> {
  const api = new TuiApi(serverUrl);
  if (await api.ready()) {
    return { started: false, child: null, stop: async () => undefined };
  }
  if (!startServer) {
    throw new Error(`ReproLens API 不可达：${serverUrl}。请先运行 npm run serve，或去掉 --no-start-server。`);
  }
  const target = new URL(serverUrl);
  const address = `${target.hostname}:${target.port || (target.protocol === 'https:' ? '443' : '80')}`;
  const entry = process.argv[1];
  if (!entry) throw new Error('无法定位 ReproLens CLI 入口');
  const child = spawn(process.execPath, [...process.execArgv, entry, 'serve'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      REPROLENS_ADDR: address,
      REPROLENS_DESKTOP: '1',
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`ReproLens API 启动失败，退出码 ${child.exitCode}`);
    if (await api.ready()) {
      return {
        started: true,
        child,
        stop: async () => {
          if (child.exitCode !== null) return;
          child.kill('SIGTERM');
          for (let i = 0; i < 20 && child.exitCode === null; i += 1) await delay(150);
          if (child.exitCode === null) child.kill('SIGKILL');
        },
      };
    }
    await delay(300);
  }
  child.kill('SIGKILL');
  throw new Error(`ReproLens API 启动超时：${serverUrl}`);
}
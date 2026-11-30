import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'build', 'desktop-runtime');
const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';

await mkdir(output, { recursive: true });
await copyFile(process.execPath, join(output, nodeName));
await chmod(join(output, nodeName), 0o755).catch(() => undefined);

const envExample = join(root, '.env.example');
if (existsSync(envExample)) await copyFile(envExample, join(output, '.env.example'));

await writeFile(join(output, 'runtime.json'), JSON.stringify({
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  prepared_at: new Date().toISOString(),
}, null, 2), 'utf8');

console.log(`[ReproLens] desktop runtime prepared: ${join(output, nodeName)} (${process.version})`);
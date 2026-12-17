// Shared by tools/shot.mjs and tools/context-check.mjs: build dist/ when stale, serve it with
// `vite preview` on a free port, and stop the server again.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Newest modification time under a path (files only). */
function newest(p) {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  let t = 0;
  for (const e of fs.readdirSync(p)) t = Math.max(t, newest(path.join(p, e)));
  return t;
}

export function ensureBuild() {
  const built = fs.existsSync(path.join(root, 'dist', 'index.html')) ? newest(path.join(root, 'dist')) : 0;
  // Everything that ends up in dist/: sources, served assets, build config and tooling.
  const inputs = ['src', 'public', 'index.html', 'vite.config.ts', 'package.json', 'tools'];
  const sources = Math.max(...inputs.map((p) => newest(path.join(root, p))));
  if (built && built >= sources) return;
  console.log('preview: building dist/ ...');
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('vite build failed');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, child, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`vite preview exited with code ${child.exitCode}`);
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('vite preview did not start in time');
}

/** Builds if stale and starts `vite preview`; `stop()` always ends the server. */
export async function startPreview() {
  ensureBuild();
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const stop = async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
  };
  const base = `http://127.0.0.1:${port}/`;
  try {
    await waitForServer(base, child);
  } catch (e) {
    await stop();
    throw e;
  }
  return { base, stop, stderr: () => err };
}

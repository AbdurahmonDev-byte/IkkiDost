/**
 * Packs the offline till server into src-tauri/server/:
 *   node(.exe)        Node runtime copied from the building machine
 *   launcher.cjs      starts embedded PostgreSQL + the API
 *   dist/main.js      the API bundle (apps/api, webpack)
 *   seed.cjs          first-run data (menu, rooms, payment methods)
 *   prisma/           schema + SQL migrations
 *   node_modules/     production dependencies for THIS platform
 *
 * Run from the repo root after `npm ci`:  node legacy/cashier-desktop/local-server/build.mjs
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const api = path.join(root, 'apps/api');
const out = path.resolve(here, '../src-tauri/server');
const run = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: 'inherit', env: process.env });

console.log('▶ API bundle');
run(`npx prisma generate --schema "${path.join(api, 'prisma/schema.prisma')}"`);
run('npm run build -w @ikki-dost/api');

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ikki-server-'));
console.log('▶ staging in', stage);
fs.cpSync(path.join(api, 'dist'), path.join(stage, 'dist'), { recursive: true });
fs.cpSync(path.join(api, 'prisma'), path.join(stage, 'prisma'), { recursive: true, filter: (p) => !p.includes('.pgdata') });
fs.copyFileSync(path.join(here, 'launcher.cjs'), path.join(stage, 'launcher.cjs'));

console.log('▶ seed bundle');
run(
  `npx esbuild "${path.join(api, 'scripts/seed.ts')}" --bundle --platform=node --format=cjs --target=node20 ` +
    `--external:@prisma/client --external:argon2 --outfile="${path.join(stage, 'seed.cjs')}"`,
);

// Exact versions from the workspace lockfile, so the till gets what was tested.
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
const version = (name) => lock[`node_modules/${name}`]?.version ?? lock[`apps/api/node_modules/${name}`]?.version;
const apiPkg = JSON.parse(fs.readFileSync(path.join(api, 'package.json'), 'utf8'));
const names = [
  ...Object.keys(apiPkg.dependencies).filter((n) => !n.startsWith('@ikki-dost/') && n !== 'prisma'),
  'embedded-postgres',
  'pg',
];
const deps = Object.fromEntries(names.map((n) => [n, version(n) ?? '*']));
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify(
    { name: 'ikki-dost-local-server', private: true, version: '1.0.0', dependencies: deps, allowScripts: rootPkg.allowScripts ?? {} },
    null,
    2,
  ),
);
console.log('▶ production dependencies', deps);
run('npm install --omit=dev --no-audit --no-fund --no-package-lock', stage);

// Native postinstall steps (argon2, sharp, prisma, embedded-postgres symlinks)
// may be skipped by npm's script policy — run the ones that matter explicitly.
const epDir = path.join(stage, 'node_modules/@embedded-postgres');
for (const name of fs.existsSync(epDir) ? fs.readdirSync(epDir) : []) {
  const script = path.join(epDir, name, 'scripts/hydrate-symlinks.js');
  if (fs.existsSync(script)) run(`node "${script}"`, path.join(epDir, name));
}

console.log('▶ prisma client for this platform');
run(`npx prisma generate --schema "${path.join(stage, 'prisma/schema.prisma')}"`);

console.log('▶ dropping binaries for other platforms');
// Native modules ship prebuilt files for every OS/CPU; keep only this one.
// (Foreign binaries also break the Linux AppImage bundler.)
const keep = `${process.platform}-${process.arch}`;
const prune = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (/musl/i.test(entry.name)) {
      fs.rmSync(p, { recursive: true, force: true });
      continue;
    }
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (entry.name === 'prebuilds') {
      for (const sub of fs.readdirSync(p)) if (!sub.startsWith(keep)) fs.rmSync(path.join(p, sub), { recursive: true, force: true });
      prune(p); // e.g. linux-x64/argon2.musl.node
      continue;
    }
    prune(p);
  }
};
prune(path.join(stage, 'node_modules'));

console.log('▶ node runtime');
fs.copyFileSync(process.execPath, path.join(stage, process.platform === 'win32' ? 'node.exe' : 'node'));
fs.mkdirSync(path.join(stage, 'no-mini-app'), { recursive: true });

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(stage, out, { recursive: true, verbatimSymlinks: true });
fs.rmSync(stage, { recursive: true, force: true });
console.log('✅ server packed into', out);

// Single-file build: the Rust side embeds this archive into the exe.
const archive = path.resolve(out, '..', 'server.tar.gz');
fs.rmSync(archive, { force: true });
// On Windows use the built-in bsdtar (Git's GNU tar misreads "C:" as a host).
const tarBin = process.platform === 'win32' ? `"${process.env.SystemRoot}\\System32\\tar.exe"` : 'tar';
run(`${tarBin} -czf "${archive}" -C "${out}" .`);
console.log('✅ archive for the exe:', archive, Math.round(fs.statSync(archive).size / 1e6), 'MB');

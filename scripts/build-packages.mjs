import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');
const DIST_PACKAGES = path.join(ROOT, 'dist', 'packages');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function cloneAndCheckout(repo, commit, dest) {
  run('git', ['clone', '--no-checkout', repo, dest], { stdio: 'pipe' });
  run('git', ['-C', dest, 'checkout', '--detach', commit], { stdio: 'pipe' });
}

function buildPackageEntry(entry, workDir) {
  if (!entry.repo || !entry.commit) {
    throw new Error(`Package '${entry.id}' is missing repo or commit`);
  }

  const pkgDir = path.join(workDir, entry.id);
  console.log(`\nBuilding ${entry.id}@${entry.version} (${entry.commit.slice(0, 7)})...`);
  cloneAndCheckout(entry.repo, entry.commit, pkgDir);

  const lockFile = path.join(pkgDir, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: pkgDir });
  } else {
    run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: pkgDir });
  }

  run('npm', ['run', 'build'], { cwd: pkgDir });

  const builtFile = path.join(pkgDir, `${entry.id}.gdpkg`);
  if (!fs.existsSync(builtFile)) {
    throw new Error(`Expected built artifact not found: ${builtFile}`);
  }

  const outFile = path.join(DIST_PACKAGES, `${entry.id}.gdpkg`);
  fs.copyFileSync(builtFile, outFile);
  const buf = fs.readFileSync(outFile);
  console.log(`Built packages/${entry.id}.gdpkg (${sha256(buf).slice(0, 12)}, ${buf.length} bytes)`);
}

fs.mkdirSync(DIST_PACKAGES, { recursive: true });
const files = fs.readdirSync(PACKAGES_DIR).filter((f) => f.endsWith('.json')).sort();
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-pkg-build-'));

let builtCount = 0;
try {
  for (const file of files) {
    const entry = JSON.parse(fs.readFileSync(path.join(PACKAGES_DIR, file), 'utf8'));
    if (!entry.official) continue;
    buildPackageEntry(entry, workDir);
    builtCount += 1;
  }
  console.log(`\nBuilt ${builtCount} official package artifact(s).`);
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}

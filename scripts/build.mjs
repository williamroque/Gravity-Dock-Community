import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function listDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => d.name)
    .sort();
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function buildThemes() {
  const outDir = path.join(DIST, 'themes');
  ensureDir(outDir);
  const srcDir = path.join(ROOT, 'themes');
  for (const name of listDirs(srcDir)) {
    const themePath = path.join(srcDir, name, 'theme.json');
    if (!fs.existsSync(themePath)) continue;
    const raw = fs.readFileSync(themePath);
    const outFile = path.join(outDir, `${name}.gdtheme`);
    fs.writeFileSync(outFile, raw);
    console.log(`Built themes/${name}.gdtheme (${sha256(raw).slice(0, 12)})`);
  }
}

function buildSnippets() {
  const outDir = path.join(DIST, 'snippets');
  ensureDir(outDir);
  const srcDir = path.join(ROOT, 'snippets');
  for (const name of listDirs(srcDir)) {
    const packPath = path.join(srcDir, name, 'pack.json');
    if (!fs.existsSync(packPath)) continue;
    const raw = fs.readFileSync(packPath);
    const outFile = path.join(outDir, `${name}.gdsnip`);
    fs.writeFileSync(outFile, raw);
    console.log(`Built snippets/${name}.gdsnip (${sha256(raw).slice(0, 12)})`);
  }
}

function buildStamps() {
  const outDir = path.join(DIST, 'stamps');
  ensureDir(outDir);
  const srcDir = path.join(ROOT, 'stamps');
  for (const name of listDirs(srcDir)) {
    const packDir = path.join(srcDir, name);
    const manifestPath = path.join(packDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const zip = new AdmZip();
    zip.addLocalFile(manifestPath);
    for (const stamp of manifest.stamps || []) {
      const svgPath = path.join(packDir, stamp.file);
      if (fs.existsSync(svgPath)) {
        const zipFolder = path.posix.dirname(stamp.file.replace(/\\/g, '/'));
        zip.addLocalFile(svgPath, zipFolder === '.' ? '' : zipFolder);
      }
    }
    const buf = zip.toBuffer();
    const outFile = path.join(outDir, `${name}.gdstamps`);
    fs.writeFileSync(outFile, buf);
    console.log(`Built stamps/${name}.gdstamps (${sha256(buf).slice(0, 12)})`);
  }
}

fs.rmSync(DIST, { recursive: true, force: true });
ensureDir(DIST);
buildThemes();
buildSnippets();
buildStamps();
console.log('Build complete.');

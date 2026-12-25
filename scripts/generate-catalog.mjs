import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const BASE_DOWNLOAD_URL = process.env.RELEASE_BASE_URL || '';

function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    size: buf.length,
  };
}

function listDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => d.name)
    .sort();
}

function listJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.json'))
    .map((d) => d.name)
    .sort();
}

function collectPackages() {
  const dir = path.join(ROOT, 'packages');
  return listJsonFiles(dir).map((file) => {
    const entry = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const artifact = sha256File(path.join(DIST, 'packages', `${entry.id}.gdpkg`));
    return {
      ...entry,
      nodeCount: Array.isArray(entry.nodes) ? entry.nodes.length : 0,
      trustTier: entry.permissions.length === 0 ? 'sandboxed-pure' : 'permissions-required',
      downloadUrl: artifact && BASE_DOWNLOAD_URL ? `${BASE_DOWNLOAD_URL}/${entry.id}.gdpkg` : null,
      sha256: artifact?.sha256 || null,
      size: artifact?.size || null,
    };
  });
}

function collectThemes() {
  const dir = path.join(ROOT, 'themes');
  return listDirs(dir).map((name) => {
    const theme = JSON.parse(fs.readFileSync(path.join(dir, name, 'theme.json'), 'utf8'));
    const artifact = sha256File(path.join(DIST, 'themes', `${name}.gdtheme`));
    return {
      id: theme.id,
      name: theme.name,
      version: theme.version,
      author: theme.author,
      description: theme.description || '',
      license: theme.license || 'MIT',
      previewSwatches: theme.previewSwatches || [],
      downloadUrl: artifact && BASE_DOWNLOAD_URL ? `${BASE_DOWNLOAD_URL}/${name}.gdtheme` : null,
      sha256: artifact?.sha256 || null,
      size: artifact?.size || null,
    };
  });
}

function collectSnippets() {
  const dir = path.join(ROOT, 'snippets');
  return listDirs(dir).map((name) => {
    const data = JSON.parse(fs.readFileSync(path.join(dir, name, 'pack.json'), 'utf8'));
    const artifact = sha256File(path.join(DIST, 'snippets', `${name}.gdsnip`));
    const hasScripts = (data.snippets || []).some((s) => s.templateType === 'script');
    return {
      id: data.pack.id || name,
      name: data.pack.name,
      version: data.pack.version || '1.0.0',
      author: data.pack.author || '',
      description: data.pack.description || '',
      count: (data.snippets || []).length,
      hasScripts,
      downloadUrl: artifact && BASE_DOWNLOAD_URL ? `${BASE_DOWNLOAD_URL}/${name}.gdsnip` : null,
      sha256: artifact?.sha256 || null,
      size: artifact?.size || null,
    };
  });
}

function collectStamps() {
  const dir = path.join(ROOT, 'stamps');
  return listDirs(dir).map((name) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, name, 'manifest.json'), 'utf8'));
    const artifact = sha256File(path.join(DIST, 'stamps', `${name}.gdstamps`));
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author || '',
      description: manifest.description || '',
      defaultCategory: manifest.defaultCategory || 'General',
      count: (manifest.stamps || []).length,
      downloadUrl: artifact && BASE_DOWNLOAD_URL ? `${BASE_DOWNLOAD_URL}/${name}.gdstamps` : null,
      sha256: artifact?.sha256 || null,
      size: artifact?.size || null,
    };
  });
}

const catalog = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  packages: collectPackages(),
  themes: collectThemes(),
  snippets: collectSnippets(),
  stamps: collectStamps(),
};

fs.mkdirSync(DIST, { recursive: true });
const outPath = path.join(DIST, 'catalog.json');
fs.writeFileSync(outPath, JSON.stringify(catalog, null, 2) + '\n');
console.log(
  `Wrote catalog.json: ${catalog.packages.length} packages, ${catalog.themes.length} themes, ${catalog.snippets.length} snippet packs, ${catalog.stamps.length} stamp packs.`
);

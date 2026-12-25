import fs from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { validateSvgContent, isSafeRelativePath } from './lib/packUtils.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const STRICT = process.argv.includes('--strict');

const ajv = new Ajv2020({ allErrors: true });

function loadSchema(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas', name), 'utf8'));
}

const validators = {
  package: ajv.compile(loadSchema('package-entry.schema.json')),
  theme: ajv.compile(loadSchema('theme.schema.json')),
  snippet: ajv.compile(loadSchema('snippet-pack.schema.json')),
  stamp: ajv.compile(loadSchema('stamp-pack.schema.json')),
};

const BUILTIN_STAMP_TRIGGERS = new Set([
  'axes2d',
  'axes3d',
  'numline',
  'unitcircle',
  'venn2',
  'venn3',
  'comm',
  'map',
]);

const UNSAFE_CSS_VALUE = /url\s*\(|@import|expression\s*\(|[;{}]|javascript:/i;
const errors = [];
const warnings = [];

function fail(scope, msg) {
  errors.push(`[${scope}] ${msg}`);
}

function warn(scope, msg) {
  warnings.push(`[${scope}] ${msg}`);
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

function validatePackages() {
  const dir = path.join(ROOT, 'packages');
  const seen = new Set();
  for (const file of listJsonFiles(dir)) {
    const scope = `packages/${file}`;
    const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!validators.package(data)) {
      for (const err of validators.package.errors || []) {
        fail(scope, `${err.instancePath || '/'} ${err.message}`);
      }
      continue;
    }
    if (`${data.id}.json` !== file) {
      fail(scope, `filename must match id (${data.id}.json)`);
    }
    if (seen.has(data.id)) {
      fail(scope, `duplicate package id: ${data.id}`);
    }
    seen.add(data.id);
    if (data.permissions.includes('shell:exec') || data.permissions.includes('fs:delete')) {
      if (data.official) {
        console.log(`INFO  [${scope}] official package declares high-risk permissions: ${data.permissions.join(', ')}`);
      } else {
        warn(scope, `declares high-risk permissions: ${data.permissions.join(', ')}`);
      }
    }
  }
}

function validateThemes() {
  const dir = path.join(ROOT, 'themes');
  for (const name of listDirs(dir)) {
    const scope = `themes/${name}`;
    const themePath = path.join(dir, name, 'theme.json');
    if (!fs.existsSync(themePath)) {
      fail(scope, 'missing theme.json');
      continue;
    }
    const stat = fs.statSync(themePath);
    if (stat.size > 65536) {
      fail(scope, 'theme.json exceeds 64 KB limit');
    }
    const data = JSON.parse(fs.readFileSync(themePath, 'utf8'));
    if (!validators.theme(data)) {
      for (const err of validators.theme.errors || []) {
        fail(scope, `${err.instancePath || '/'} ${err.message}`);
      }
      continue;
    }
    if (data.id !== name) {
      fail(scope, `folder name (${name}) must match id (${data.id})`);
    }
    for (const [k, v] of Object.entries(data.variables || {})) {
      if (typeof v === 'string' && UNSAFE_CSS_VALUE.test(v)) {
        fail(scope, `unsafe CSS value for ${k}: ${v}`);
      }
    }
  }
}

function validateSnippets() {
  const dir = path.join(ROOT, 'snippets');
  for (const name of listDirs(dir)) {
    const scope = `snippets/${name}`;
    const packPath = path.join(dir, name, 'pack.json');
    if (!fs.existsSync(packPath)) {
      fail(scope, 'missing pack.json');
      continue;
    }
    const data = JSON.parse(fs.readFileSync(packPath, 'utf8'));
    if (!validators.snippet(data)) {
      for (const err of validators.snippet.errors || []) {
        fail(scope, `${err.instancePath || '/'} ${err.message}`);
      }
      continue;
    }
    for (const snip of data.snippets || []) {
      if (snip.triggerType === 'regex') {
        try {
          new RegExp(snip.keyword);
        } catch (err) {
          fail(scope, `invalid regex trigger in "${snip.name}": ${err.message}`);
        }
      }
      if (snip.templateType === 'script') {
        warn(scope, `snippet "${snip.name}" uses templateType="script" (requires manual review)`);
      }
    }
  }
}

function validateStamps() {
  const dir = path.join(ROOT, 'stamps');
  for (const name of listDirs(dir)) {
    const scope = `stamps/${name}`;
    const packDir = path.join(dir, name);
    const manifestPath = path.join(packDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      fail(scope, 'missing manifest.json');
      continue;
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!validators.stamp(manifest)) {
      for (const err of validators.stamp.errors || []) {
        fail(scope, `${err.instancePath || '/'} ${err.message}`);
      }
      continue;
    }
    if (manifest.id !== name) {
      fail(scope, `folder name (${name}) must match manifest id (${manifest.id})`);
    }
    const seenTriggers = new Set();
    for (const stamp of manifest.stamps || []) {
      if (!isSafeRelativePath(stamp.file)) {
        fail(scope, `unsafe file path: ${stamp.file}`);
        continue;
      }
      const svgPath = path.join(packDir, stamp.file);
      if (!fs.existsSync(svgPath)) {
        fail(scope, `missing SVG file: ${stamp.file}`);
        continue;
      }
      const svgContent = fs.readFileSync(svgPath, 'utf8');
      const res = validateSvgContent(stamp.file, svgContent);
      if (res && Array.isArray(res.errors)) {
        for (const e of res.errors) fail(scope, `${stamp.file}: ${e}`);
      }
      if (res && Array.isArray(res.warnings)) {
        for (const w of res.warnings) warn(scope, `${stamp.file}: ${w}`);
      }
      if (stamp.trigger) {
        if (BUILTIN_STAMP_TRIGGERS.has(stamp.trigger)) {
          warn(scope, `trigger "${stamp.trigger}" collides with a built-in stamp`);
        }
        if (seenTriggers.has(stamp.trigger)) {
          fail(scope, `duplicate trigger "${stamp.trigger}"`);
        }
        seenTriggers.add(stamp.trigger);
      }
    }
  }
}

validatePackages();
validateThemes();
validateSnippets();
validateStamps();

for (const w of warnings) console.warn(`WARN  ${w}`);
for (const e of errors) console.error(`ERROR ${e}`);

console.log(`Validation finished: ${errors.length} error(s), ${warnings.length} warning(s).`);
if (errors.length > 0 || (STRICT && warnings.length > 0)) {
  process.exit(1);
}

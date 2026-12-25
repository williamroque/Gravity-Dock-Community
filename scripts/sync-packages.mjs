import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { extractPackageNodes } from './lib/extractNodes.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');
const SIBLING_PACKAGES_DIR = path.resolve(ROOT, '..', 'Packages');

const args = new Set(process.argv.slice(2));
const useRemote = args.has('--remote');
const useTags = args.has('--tags');
const forceLocal = args.has('--local');
const localMode = forceLocal || (!useRemote && fs.existsSync(SIBLING_PACKAGES_DIR));

function loadLocalPackageMap() {
    const map = new Map();
    if (!fs.existsSync(SIBLING_PACKAGES_DIR)) return map;

    for (const dirent of fs.readdirSync(SIBLING_PACKAGES_DIR, { withFileTypes: true })) {
        if (!dirent.isDirectory() || dirent.name === 'types') continue;
        const dir = path.join(SIBLING_PACKAGES_DIR, dirent.name);
        const manifestPath = path.join(dir, 'manifest.json');
        if (!fs.existsSync(manifestPath)) continue;
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const commit = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        map.set(manifest.id, { dir, manifest, commit });
    }
    return map;
}

function resolveRemoteCommit(repo) {
    if (useTags) {
        const out = execFileSync('git', ['ls-remote', '--tags', '--refs', '--sort=-v:refname', repo, 'refs/tags/v*'], { encoding: 'utf8' }).trim();
        const first = out.split('\n').find(Boolean);
        if (first) {
            const [sha, ref] = first.split(/\s+/);
            return { commit: sha, ref: ref.replace('refs/tags/', '') };
        }
    }
    const out = execFileSync('git', ['ls-remote', repo, 'HEAD'], { encoding: 'utf8' }).trim();
    const sha = out.split(/\s+/)[0];
    if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
        throw new Error(`Could not resolve remote HEAD for ${repo}`);
    }
    return { commit: sha, ref: null };
}

const localMap = localMode ? loadLocalPackageMap() : new Map();
const files = fs.readdirSync(PACKAGES_DIR).filter((f) => f.endsWith('.json')).sort();

let updatedCount = 0;
console.log(`Sync mode: ${localMode ? 'local (../Packages)' : `remote (${useTags ? 'latest v* tag' : 'HEAD'})`}`);

for (const file of files) {
    const filePath = path.join(PACKAGES_DIR, file);
    const entry = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!entry.official) continue;

    const oldShort = (entry.commit || '').slice(0, 7) || 'none';
    const next = { ...entry };

    if (localMode) {
        const found = localMap.get(entry.id);
        if (!found) {
            throw new Error(`No sibling folder in ../Packages matched official package '${entry.id}'`);
        }
        const { dir, manifest, commit } = found;
        next.commit = commit;
        next.version = manifest.version || entry.version;
        next.ref = `v${next.version}`;
        if (manifest.description !== undefined) next.description = manifest.description;
        if (manifest.license !== undefined) next.license = manifest.license;
        if (manifest.minAppVersion !== undefined) next.minAppVersion = manifest.minAppVersion;
        if (Array.isArray(manifest.permissions)) next.permissions = manifest.permissions;
        const nodes = extractPackageNodes(dir);
        if (nodes.length > 0) next.nodes = nodes;
    } else {
        const { commit, ref } = resolveRemoteCommit(entry.repo);
        next.commit = commit;
        if (ref) next.ref = ref;
    }

    const oldJson = JSON.stringify(entry, null, 2) + '\n';
    const newJson = JSON.stringify(next, null, 2) + '\n';
    const newShort = (next.commit || '').slice(0, 7);

    if (oldJson !== newJson) {
        fs.writeFileSync(filePath, newJson);
        updatedCount += 1;
        console.log(`UPDATED    ${entry.id}: ${oldShort} -> ${newShort} (${next.version})`);
    } else {
        console.log(`unchanged  ${entry.id}: ${oldShort} (${next.version})`);
    }
}

console.log(`\nSync complete: ${updatedCount} package pointer(s) updated.`);

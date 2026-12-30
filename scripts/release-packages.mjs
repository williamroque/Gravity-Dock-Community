import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SIBLING_PACKAGES_DIR = path.resolve(ROOT, '..', 'Packages');

const BUMPS = new Set(['patch', 'minor', 'major']);
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function usage(exitCode = 1) {
    console.log('Usage: npm run release:packages -- <PackageDir...> [patch|minor|major|x.y.z] [--dry-run] [--no-push]');
    process.exit(exitCode);
}

function parseArgs(argv) {
    const flags = { dryRun: false, noPush: false };
    const positional = [];

    for (const arg of argv) {
        if (arg === '--dry-run') flags.dryRun = true;
        else if (arg === '--no-push') flags.noPush = true;
        else if (arg === '-h' || arg === '--help') usage(0);
        else positional.push(arg);
    }

    if (positional.length === 0) usage(1);

    let bump = 'patch';
    const last = positional[positional.length - 1];
    if (BUMPS.has(last) || SEMVER_RE.test(last)) {
        bump = positional.pop();
    }

    if (positional.length === 0) usage(1);
    return { packages: positional, bump, flags };
}

function nextVersion(current, bump) {
    if (SEMVER_RE.test(bump)) return bump;
    const match = SEMVER_RE.exec(current);
    if (!match) throw new Error(`Invalid current semver version: ${current}`);
    let [major, minor, patch] = match.slice(1).map(Number);
    if (bump === 'major') {
        major += 1;
        minor = 0;
        patch = 0;
    } else if (bump === 'minor') {
        minor += 1;
        patch = 0;
    } else {
        patch += 1;
    }
    return `${major}.${minor}.${patch}`;
}

function run(cmd, args, cwd, dryRun = false) {
    if (dryRun) {
        console.log(`  [dry-run] (${path.basename(cwd)}) ${cmd} ${args.join(' ')}`);
        return '';
    }
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'inherit' });
}

function readJson(filePath) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
    fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function tagExists(dir, tag) {
    try {
        execFileSync('git', ['-C', dir, 'rev-parse', '-q', '--verify', `refs/tags/${tag}`], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

const { packages, bump, flags } = parseArgs(process.argv.slice(2));
const released = [];

for (const pkgName of packages) {
    const dir = path.join(SIBLING_PACKAGES_DIR, pkgName);
    const manifestPath = path.join(dir, 'manifest.json');
    const pkgJsonPath = path.join(dir, 'package.json');

    if (!fs.existsSync(manifestPath) || !fs.existsSync(pkgJsonPath)) {
        throw new Error(`Missing manifest.json or package.json in ${dir}`);
    }

    const manifest = readJson(manifestPath);
    const pkgJson = readJson(pkgJsonPath);
    const current = manifest.version || pkgJson.version || '1.0.0';
    const next = nextVersion(current, bump);
    const tag = `v${next}`;

    if (tagExists(dir, tag)) {
        throw new Error(`Tag '${tag}' already exists in ${pkgName}. Choose a different bump or remove the existing tag.`);
    }

    console.log(`\n=== ${pkgName} (${manifest.id}): ${current} -> ${next} ===`);

    if (!flags.dryRun) {
        manifest.version = next;
        pkgJson.version = next;
        writeJson(manifestPath, manifest);
        writeJson(pkgJsonPath, pkgJson);
    }

    run('git', ['add', '-A'], dir, flags.dryRun);
    run('git', ['commit', '-m', `Release ${tag}`], dir, flags.dryRun);
    run('git', ['tag', tag], dir, flags.dryRun);

    if (!flags.noPush) {
        run('git', ['push'], dir, flags.dryRun);
        run('git', ['push', 'origin', tag], dir, flags.dryRun);
    }

    released.push({ name: pkgName, id: manifest.id, version: next, tag });
}

console.log('\n=== Syncing & validating Gravity-Dock-Community ===');
run('npm', ['run', 'sync:packages'], ROOT, flags.dryRun);
run('npm', ['run', 'validate:strict'], ROOT, flags.dryRun);
run('npm', ['run', 'catalog'], ROOT, flags.dryRun);

if (released.length > 0) {
    const summary = released.map((r) => `${r.name}@${r.version}`).join(', ');
    if (flags.dryRun) {
        console.log(`\n[dry-run] Would commit and push Gravity-Dock-Community: Update packages (${summary})`);
    } else {
        const status = execFileSync('git', ['-C', ROOT, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
        if (status) {
            run('git', ['add', '-A'], ROOT);
            run('git', ['commit', '-m', `Update packages (${summary})`], ROOT);
            if (!flags.noPush) {
                run('git', ['push'], ROOT);
            }
        } else {
            console.log('Gravity-Dock-Community already up to date.');
        }
    }
}

console.log('\nDone:');
for (const r of released) {
    console.log(`  - ${r.id} (${r.name}) -> ${r.tag}`);
}

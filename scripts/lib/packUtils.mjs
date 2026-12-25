import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const PACKS_DIR = path.join(REPO_ROOT, 'packs');
export const DIST_DIR = path.join(REPO_ROOT, 'dist');

export const MAX_SVG_BYTES = 512 * 1024;
export const MAX_SVG_NODES = 2000;
export const MAX_PACK_STAMPS = 500;

export const PACK_ID_RE = /^[a-zA-Z0-9._-]+$/;
export const TRIGGER_STYLE_RE = /^[a-z0-9][a-z0-9_-]*$/;

export const BUILTIN_TRIGGERS = new Set([
    'axes2d',
    'axes3d',
    'numline',
    'unitcircle',
    'venn2',
    'venn3',
    'comm',
    'map',
]);

export const DANGEROUS_TAGS = new Set([
    'script',
    'foreignobject',
    'iframe',
    'object',
    'embed',
    'animate',
    'animatetransform',
    'animatemotion',
    'set',
    'audio',
    'video',
    'canvas',
    'link',
    'meta',
]);

export function discoverPacks(filterIds = null) {
    if (!fs.existsSync(PACKS_DIR)) return [];
    const entries = fs
        .readdirSync(PACKS_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort();

    if (!filterIds || filterIds.length === 0) return entries;
    const requested = new Set(filterIds);
    const missing = filterIds.filter((id) => !entries.includes(id));
    if (missing.length > 0) {
        throw new Error(`Unknown pack(s): ${missing.join(', ')}`);
    }
    return entries.filter((id) => requested.has(id));
}

export function isSafeRelativePath(rel) {
    if (!rel || typeof rel !== 'string') return false;
    if (rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:/.test(rel)) return false;
    const parts = rel.replace(/\\/g, '/').split('/');
    return !parts.some((p) => p === '..' || p === '' || p.startsWith('.'));
}

function collectSvgFiles(rootDir, currentDir = rootDir, out = []) {
    if (!fs.existsSync(currentDir)) return out;
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
            collectSvgFiles(rootDir, full, out);
        } else if (entry.name.toLowerCase().endsWith('.svg')) {
            out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
        }
    }
    return out.sort();
}

export function validateSvgContent(filePath, content) {
    const errors = [];
    const warnings = [];
    const byteLength = Buffer.byteLength(content, 'utf8');

    if (byteLength === 0) {
        errors.push(`${filePath}: SVG file is empty`);
        return { errors, warnings, nodeCount: 0, byteLength };
    }
    if (byteLength > MAX_SVG_BYTES) {
        errors.push(`${filePath}: exceeds ${Math.round(MAX_SVG_BYTES / 1024)} KB limit (${byteLength} bytes)`);
    }

    const stripped = content.replace(/<!--[\s\S]*?-->/g, '');
    const openSvgMatch = stripped.match(/<svg\b([^>]*)>/i);
    if (!openSvgMatch) {
        errors.push(`${filePath}: missing root <svg> element`);
        return { errors, warnings, nodeCount: 0, byteLength };
    }

    const rootAttrs = openSvgMatch[1];
    const vbMatch = rootAttrs.match(/\bviewBox\s*=\s*["']([^"']+)["']/i);
    if (!vbMatch) {
        warnings.push(`${filePath}: missing viewBox attribute on root <svg>`);
    } else {
        const nums = vbMatch[1].trim().split(/[\s,]+/).map(Number);
        if (nums.length !== 4 || !nums.every(Number.isFinite) || nums[2] <= 0 || nums[3] <= 0) {
            errors.push(`${filePath}: invalid viewBox "${vbMatch[1]}"`);
        }
    }

    if (/\b(?:fill|stroke|stroke-width)\s*=/i.test(rootAttrs)) {
        warnings.push(`${filePath}: move fill/stroke attributes from root <svg> onto an inner <g> so raw SVG mode preserves them`);
    }

    const tagRe = /<\s*([a-zA-Z][\w:-]*)(\s[^>]*)?>/g;
    let match;
    let nodeCount = 0;
    while ((match = tagRe.exec(stripped)) !== null) {
        nodeCount += 1;
        const tag = match[1].toLowerCase();
        const attrs = match[2] || '';

        if (DANGEROUS_TAGS.has(tag)) {
            errors.push(`${filePath}: forbidden <${tag}> element`);
        }
        if (/\bon[a-z]+\s*=/i.test(attrs)) {
            errors.push(`${filePath}: inline event handler attribute in <${tag}>`);
        }
        if (/(?:href|xlink:href)\s*=\s*["']\s*(?:https?:|\/\/|javascript:|vbscript:|data:text\/html)/i.test(attrs)) {
            errors.push(`${filePath}: forbidden external or script URL in <${tag}>`);
        }
        if (/url\s*\(\s*['"]?\s*(?:https?:|javascript:|data:text)/i.test(attrs) || /@import|expression\s*\(/i.test(attrs)) {
            errors.push(`${filePath}: forbidden CSS url/@import/expression in <${tag}>`);
        }
    }

    if (nodeCount > MAX_SVG_NODES) {
        errors.push(`${filePath}: exceeds ${MAX_SVG_NODES} node limit (${nodeCount} nodes)`);
    }

    if (!/<\/svg\s*>/i.test(stripped)) {
        errors.push(`${filePath}: missing closing </svg> tag`);
    }

    return { errors, warnings, nodeCount, byteLength };
}

export function validatePack(packId) {
    const packDir = path.join(PACKS_DIR, packId);
    const manifestPath = path.join(packDir, 'manifest.json');
    const errors = [];
    const warnings = [];

    if (!fs.existsSync(manifestPath)) {
        errors.push('Missing manifest.json');
        return { packId, packDir, manifest: null, errors, warnings, triggers: [] };
    }

    let manifest;
    try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
        errors.push(`Invalid JSON in manifest.json: ${err.message}`);
        return { packId, packDir, manifest: null, errors, warnings, triggers: [] };
    }

    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        errors.push('manifest.json must be a JSON object');
        return { packId, packDir, manifest: null, errors, warnings, triggers: [] };
    }

    if (typeof manifest.id !== 'string' || manifest.id.length < 1 || manifest.id.length > 80 || !PACK_ID_RE.test(manifest.id)) {
        errors.push('manifest.id must be 1–80 chars matching ^[a-zA-Z0-9._-]+$');
    } else if (manifest.id !== packId) {
        errors.push(`manifest.id "${manifest.id}" does not match folder name "${packId}"`);
    }

    if (typeof manifest.name !== 'string' || manifest.name.length < 1 || manifest.name.length > 120) {
        errors.push('manifest.name must be a non-empty string (max 120 chars)');
    }
    if (typeof manifest.version !== 'string' || manifest.version.length < 1 || manifest.version.length > 32) {
        errors.push('manifest.version must be a non-empty string (max 32 chars)');
    }
    if (manifest.author !== undefined && (typeof manifest.author !== 'string' || manifest.author.length > 120)) {
        errors.push('manifest.author must be a string (max 120 chars)');
    }
    if (manifest.description !== undefined && (typeof manifest.description !== 'string' || manifest.description.length > 500)) {
        errors.push('manifest.description must be a string (max 500 chars)');
    }
    if (manifest.defaultCategory !== undefined && (typeof manifest.defaultCategory !== 'string' || manifest.defaultCategory.length > 80)) {
        errors.push('manifest.defaultCategory must be a string (max 80 chars)');
    }

    const stamps = manifest.stamps;
    const referencedFiles = new Set();
    const seenTriggers = new Set();
    const triggers = [];

    if (!Array.isArray(stamps) || stamps.length === 0) {
        errors.push('manifest.stamps must be a non-empty array');
    } else {
        if (stamps.length > MAX_PACK_STAMPS) {
            errors.push(`manifest.stamps exceeds max ${MAX_PACK_STAMPS} stamps (${stamps.length})`);
        }

        stamps.forEach((stamp, idx) => {
            const label = `stamps[${idx}]`;
            if (!stamp || typeof stamp !== 'object' || Array.isArray(stamp)) {
                errors.push(`${label}: must be an object`);
                return;
            }
            if (typeof stamp.file !== 'string' || stamp.file.length < 1 || stamp.file.length > 260) {
                errors.push(`${label}.file: must be a non-empty string (max 260 chars)`);
                return;
            }
            const normalizedFile = stamp.file.replace(/\\/g, '/');
            if (!isSafeRelativePath(normalizedFile) || !normalizedFile.toLowerCase().endsWith('.svg')) {
                errors.push(`${label}.file: "${stamp.file}" must be a safe relative .svg path`);
                return;
            }
            if (referencedFiles.has(normalizedFile)) {
                warnings.push(`${label}.file: "${normalizedFile}" is referenced multiple times`);
            }
            referencedFiles.add(normalizedFile);

            if (stamp.name !== undefined && (typeof stamp.name !== 'string' || stamp.name.length < 1 || stamp.name.length > 120)) {
                errors.push(`${label}.name: must be 1–120 chars`);
            }
            if (stamp.trigger !== undefined) {
                if (typeof stamp.trigger !== 'string' || stamp.trigger.length < 1 || stamp.trigger.length > 64) {
                    errors.push(`${label}.trigger: must be 1–64 chars`);
                } else {
                    if (!TRIGGER_STYLE_RE.test(stamp.trigger)) {
                        warnings.push(`${label}.trigger: "${stamp.trigger}" should be lowercase alphanumeric with - or _`);
                    }
                    if (seenTriggers.has(stamp.trigger)) {
                        errors.push(`${label}.trigger: duplicate trigger "${stamp.trigger}" within pack`);
                    }
                    seenTriggers.add(stamp.trigger);
                    triggers.push(stamp.trigger);
                    if (BUILTIN_TRIGGERS.has(stamp.trigger)) {
                        warnings.push(`${label}.trigger: "${stamp.trigger}" overlaps with a Gravity Dock built-in stamp`);
                    }
                }
            }
            if (stamp.category !== undefined && (typeof stamp.category !== 'string' || stamp.category.length > 80)) {
                errors.push(`${label}.category: must be a string (max 80 chars)`);
            }
            if (stamp.colorMode !== undefined && stamp.colorMode !== 'semantic' && stamp.colorMode !== 'preserve') {
                errors.push(`${label}.colorMode: must be 'semantic' or 'preserve'`);
            }
            if (stamp.mode !== undefined && stamp.mode !== 'convert' && stamp.mode !== 'raw') {
                errors.push(`${label}.mode: must be 'convert' or 'raw'`);
            }
            if (stamp.scale !== undefined && (typeof stamp.scale !== 'number' || !Number.isFinite(stamp.scale) || stamp.scale < 0.1 || stamp.scale > 10)) {
                errors.push(`${label}.scale: must be a number between 0.1 and 10`);
            }

            const absSvg = path.join(packDir, normalizedFile);
            if (!fs.existsSync(absSvg)) {
                errors.push(`${label}.file: missing file "${normalizedFile}"`);
            } else {
                const svgContent = fs.readFileSync(absSvg, 'utf8');
                const svgCheck = validateSvgContent(normalizedFile, svgContent);
                errors.push(...svgCheck.errors);
                warnings.push(...svgCheck.warnings);
            }
        });
    }

    const diskSvgs = collectSvgFiles(packDir);
    for (const rel of diskSvgs) {
        if (!referencedFiles.has(rel)) {
            warnings.push(`Orphaned SVG not listed in manifest.json: ${rel}`);
        }
    }

    return { packId, packDir, manifest, errors, warnings, triggers };
}

export function validateAllPacks(filterIds = null) {
    const packIds = discoverPacks(filterIds);
    const results = packIds.map((id) => validatePack(id));
    const globalTriggers = new Map();

    for (const res of results) {
        for (const trig of res.triggers) {
            const owner = globalTriggers.get(trig);
            if (owner && owner !== res.packId) {
                res.warnings.push(`Trigger "${trig}" also used by pack "${owner}"`);
            } else {
                globalTriggers.set(trig, res.packId);
            }
        }
    }

    return results;
}

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

// Pure-Node deterministic ZIP writer (PKZIP 2.0, deflate) so builds require zero external binaries or deps.
export function createZipBuffer(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    // Fixed DOS timestamp (2026-01-01 00:00:00) for reproducible .gdstamps builds.
    const dosTime = 0x0000;
    const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
        const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
        const compressed = zlib.deflateRawSync(dataBuf, { level: 9 });
        const useStore = compressed.length >= dataBuf.length;
        const payload = useStore ? dataBuf : compressed;
        const method = useStore ? 0 : 8;
        const checksum = crc32(dataBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0x0800, 6);
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(dosTime, 10);
        localHeader.writeUInt16LE(dosDate, 12);
        localHeader.writeUInt32LE(checksum, 14);
        localHeader.writeUInt32LE(payload.length, 18);
        localHeader.writeUInt32LE(dataBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, payload);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0x0800, 8);
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(dosTime, 12);
        centralHeader.writeUInt16LE(dosDate, 14);
        centralHeader.writeUInt32LE(checksum, 16);
        centralHeader.writeUInt32LE(payload.length, 20);
        centralHeader.writeUInt32LE(dataBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + payload.length;
    }

    const centralDir = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralDir, eocd]);
}

export function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
}

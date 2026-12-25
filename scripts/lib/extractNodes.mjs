import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function unescapeStringLiteral(raw) {
    return raw
        .replace(/\\'/g, '\'')
        .replace(/\\"/g, '"')
        .replace(/\\n/g, ' ')
        .replace(/\\\\/g, '\\')
        .trim();
}

function collectSourceFiles(dir, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectSourceFiles(full, out);
        } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
            out.push(full);
        }
    }
    return out;
}

function extractStringProp(block, propName) {
    const re = new RegExp(`\\b${propName}\\s*[:=]\\s*(?:'((?:\\\\.|[^'\\\\])*)'|"((?:\\\\.|[^"\\\\])*)")`);
    const match = block.match(re);
    if (!match) return '';
    return unescapeStringLiteral(match[1] ?? match[2] ?? '');
}

function extractSourceMetadata(srcDir) {
    const descriptionMap = new Map();
    const fallbackNodes = [];
    const files = collectSourceFiles(srcDir);

    for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        const typeIdRe = /\b(?:readonly\s+)?typeId\s*[:=]\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")/g;
        const matches = [];
        let m;
        while ((m = typeIdRe.exec(content)) !== null) {
            matches.push({
                index: m.index,
                typeId: unescapeStringLiteral(m[1] ?? m[2] ?? ''),
            });
        }

        for (let i = 0; i < matches.length; i += 1) {
            const { index, typeId } = matches[i];
            if (!typeId) continue;
            const nextIndex = i + 1 < matches.length ? matches[i + 1].index : content.length;
            const snippet = content.slice(index, Math.min(nextIndex, index + 2500));
            const description = extractStringProp(snippet, 'description');
            if (description) {
                descriptionMap.set(typeId, description);
            }
            const displayName = extractStringProp(snippet, 'displayName') || typeId;
            fallbackNodes.push({
                typeId,
                displayName,
                description,
                category: 'General',
                nodeInterface: 'normal',
                inputs: [],
                outputs: [],
            });
        }
    }

    return { descriptionMap, fallbackNodes };
}

function normalizeNode(n) {
    const inputs = (Array.isArray(n?.inputs) ? n.inputs : []).map((i) => ({
        name: String(i?.name || ''),
        type: Array.isArray(i?.acceptsType) ? i.acceptsType.join(' | ') : String(i?.acceptsType || 'any'),
    }));
    const outputs = (Array.isArray(n?.outputs) ? n.outputs : []).map((o) => ({
        name: String(o?.name || ''),
        type: String(o?.outputType || 'any'),
    }));
    const allowedInterfaces = new Set(['normal', 'execute', 'render', 'event', 'interactive']);
    const nodeInterface = allowedInterfaces.has(n?.nodeInterface) ? n.nodeInterface : 'normal';
    const categoryRaw = typeof n?.category === 'string' ? n.category : (n?.category?.name || 'General');

    return {
        typeId: String(n?.typeId || '').slice(0, 120),
        displayName: String(n?.displayName || n?.typeId || '').slice(0, 120),
        description: typeof n?.description === 'string' ? n.description.trim().slice(0, 300) : '',
        category: String(categoryRaw || 'General').slice(0, 80),
        nodeInterface,
        inputs,
        outputs,
    };
}

function runBundleInSandbox(bundlePath) {
    const code = fs.readFileSync(bundlePath, 'utf8');
    const captured = [];
    const noop = () => {};
    const asyncNoop = async () => null;

    const apiStub = {
        registerNodes: (list) => {
            if (Array.isArray(list)) {
                for (const item of list) {
                    if (item && item.typeId) captured.push(item);
                }
            }
        },
        registerPreviewers: noop,
        registerExporters: noop,
        registerThemeSections: noop,
        emitEvent: noop,
        progress: noop,
        onEvaluateNode: noop,
        fs: {
            readFile: asyncNoop,
            writeFile: asyncNoop,
            listDir: async () => [],
            stat: asyncNoop,
            copy: asyncNoop,
            move: asyncNoop,
            trash: asyncNoop,
            mkdir: asyncNoop,
            zip: asyncNoop,
            unzip: asyncNoop,
            watch: async () => '',
            unwatch: asyncNoop,
            onWatchEvent: () => noop,
            getHomeDir: async () => '',
            getTempDir: async () => '',
            showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
            showSaveDialog: async () => ({ canceled: true }),
        },
        dialog: {
            showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
            showSaveDialog: async () => ({ canceled: true }),
        },
        net: { fetch: asyncNoop },
        query: {
            getTemplates: async () => [],
            getTemplate: asyncNoop,
            getRecords: async () => [],
            getRecord: asyncNoop,
            getRecordById: asyncNoop,
            createRecord: asyncNoop,
            getFreeNote: asyncNoop,
            createFreeNote: asyncNoop,
            addFreeNoteCells: asyncNoop,
            updateFreeNoteCell: asyncNoop,
            deleteFreeNoteCell: asyncNoop,
            watchTemplate: () => noop,
        },
        settings: { get: asyncNoop },
        image: { decodeNative: asyncNoop },
        document: { printHtmlToPdf: async () => new Uint8Array() },
        shell: { run: asyncNoop, abort: async () => false, onChunk: () => noop },
    };

    const dummyEl = () => ({
        style: {},
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        setAttribute: noop,
        getAttribute: () => null,
        appendChild: noop,
        removeChild: noop,
        addEventListener: noop,
        removeEventListener: noop,
        getContext: () => null,
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
        childNodes: [],
        children: [],
    });

    const sandbox = {
        console: { log: noop, info: noop, warn: noop, error: noop, debug: noop },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        TextDecoder: globalThis.TextDecoder,
        URL: globalThis.URL,
        URLSearchParams: globalThis.URLSearchParams,
        performance: globalThis.performance,
        atob: globalThis.atob,
        btoa: globalThis.btoa,
        structuredClone: globalThis.structuredClone,
        setTimeout: () => 0,
        clearTimeout: noop,
        setInterval: () => 0,
        clearInterval: noop,
        queueMicrotask: noop,
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: noop,
        navigator: { userAgent: 'node' },
        location: { href: 'about:blank', protocol: 'about:', host: '', hostname: '', pathname: '' },
        document: {
            createElement: dummyEl,
            createElementNS: dummyEl,
            createTextNode: () => ({}),
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            head: dummyEl(),
            body: dummyEl(),
            documentElement: dummyEl(),
            addEventListener: noop,
            removeEventListener: noop,
        },
        addEventListener: noop,
        removeEventListener: noop,
        dispatchEvent: () => true,
        Event: class Event { constructor(t) { this.type = t; } },
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        gravityDock: apiStub,
    };

    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;

    const context = vm.createContext(sandbox);
    vm.runInContext(code, context, { filename: bundlePath, timeout: 2000 });
    return captured;
}

export function extractPackageNodes(packageDir) {
    const manifestPath = path.join(packageDir, 'manifest.json');
    let mainRel = 'dist/index.js';
    if (fs.existsSync(manifestPath)) {
        try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (typeof manifest.main === 'string') mainRel = manifest.main;
        } catch {}
    }

    const srcDir = path.join(packageDir, 'src');
    const { descriptionMap, fallbackNodes } = extractSourceMetadata(srcDir);
    const bundlePath = path.join(packageDir, mainRel);

    let nodes = [];
    if (fs.existsSync(bundlePath)) {
        try {
            const rawCaptured = runBundleInSandbox(bundlePath);
            nodes = rawCaptured.map(normalizeNode);
        } catch {
            nodes = [];
        }
    }

    if (nodes.length === 0) {
        const seen = new Set();
        for (const n of fallbackNodes) {
            if (!seen.has(n.typeId)) {
                seen.add(n.typeId);
                nodes.push(normalizeNode(n));
            }
        }
    }

    for (const node of nodes) {
        const srcDesc = descriptionMap.get(node.typeId);
        if (srcDesc) {
            node.description = srcDesc.slice(0, 300);
        }
    }

    nodes.sort((a, b) => a.category.localeCompare(b.category) || a.displayName.localeCompare(b.displayName));
    return nodes;
}

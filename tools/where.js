#!/usr/bin/env node
// Deterministic navigation CLI for py2Dmol-uw (Acorn + bundle.py + inventory.py).
//
//   node tools/where.js symbol <name> [--json]
//   node tools/where.js file <path> [--top <N>] [--json]
//   node tools/where.js test <id-or-owner> [--json]
//   node tools/where.js bundle <target> [--json]
//   node tools/where.js changed [--json]
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.dirname(__dirname);

let acorn;
try {
    acorn = require('acorn');
} catch (e) {
    console.error('acorn is required (run `npm ci`): ' + e.message);
    process.exit(2);
}

function loadMeta() {
    const py = [
        'import json, sys',
        'sys.path.insert(0, sys.argv[1])',
        'sys.path.insert(0, sys.argv[2])',
        'import bundle, inventory',
        'mods = [{"name": m.name, "path": m.path, "standalone": m.standalone} for m in bundle.MODULES]',
        'bundles = {k: bundle.bundle_paths(k) for k in bundle.BUNDLES}',
        'tests = [{',
        '  "id": t["id"], "file": t["file"], "owner": t["owner"], "lane": t["lane"],',
        '  "command": t["command"], "fixtures": list(t["fixtures"]),',
        '  "serial": t["restrictions"]["serial"],',
        '  "timeout": t["restrictions"]["timeout"],',
        '  "gate": t["restrictions"]["gate"],',
        '  "gate_fast": t["restrictions"]["gate_fast"],',
        '  "needs_bundles": t["restrictions"].get("needs_bundles", True),',
        '} for t in inventory.TESTS]',
        'print(json.dumps({"modules": mods, "bundles": bundles, "tests": tests}))',
    ].join('\n');
    const out = execFileSync('python3', ['-c', py, path.join(ROOT, 'tools'), path.join(ROOT, 'tests')],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return JSON.parse(out);
}

function bundlesForFile(meta, rel) {
    const hits = [];
    for (const [target, paths] of Object.entries(meta.bundles)) {
        if (paths.includes(rel)) hits.push(target);
    }
    return hits;
}

const OWNER_HINTS = [
    ['src/io/bcif', 'loaders'],
    ['src/io/parse', 'loaders'],
    ['src/io/bonds', 'loaders'],
    ['src/io/worker_pool', 'loaders'],
    ['src/surface/', 'surface'],
    ['src/parts/surface', 'surface'],
    ['src/parts/camera', 'camera'],
    ['src/parts/orient', 'camera'],
    ['src/parts/clip', 'camera'],
    ['src/parts/focus', 'camera'],
    ['src/parts/plugins', 'plugins'],
    ['src/panels/', 'panels'],
    ['src/parts/slots', 'panels'],
    ['src/cartoon/', 'cartoon'],
    ['src/core/mol', 'renderer'],
    ['src/parts/', 'renderer'],
    ['src/app/', 'renderer'],
    ['py2Dmol/', 'python'],
    ['tools/', 'bundles'],
];

function ownerHintForFile(rel) {
    for (const [prefix, owner] of OWNER_HINTS) {
        if (rel.startsWith(prefix)) return owner;
    }
    return null;
}

function testsForFile(meta, rel) {
    const stem = path.basename(rel).replace(/\.(js|py)$/, '');
    const direct = meta.tests.filter((t) =>
        t.id === stem || t.id.startsWith(stem + '_') || t.file === `${stem}.js` || t.file === `${stem}.py`);
    const owner = ownerHintForFile(rel);
    const ownerGate = owner
        ? meta.tests.filter((t) => t.owner === owner && (t.gate || t.gate_fast))
        : [];
    const seen = new Set();
    const out = [];
    for (const t of [...direct, ...ownerGate]) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        out.push(t);
    }
    return out.slice(0, 12);
}

function keyName(node) {
    if (!node) return null;
    if (node.type === 'Identifier') return node.name;
    if (node.type === 'Literal') return String(node.value);
    return null;
}

function isFnExpr(node) {
    return node && (node.type === 'FunctionExpression'
        || node.type === 'ArrowFunctionExpression'
        || node.type === 'ClassExpression');
}

function unwrapIifeCall(node) {
    if (!node) return null;
    if (node.type === 'CallExpression' && isFnExpr(node.callee) && node.callee.body && node.callee.body.type === 'BlockStatement') {
        return node.callee.body;
    }
    return null;
}

function collectJsSymbols(rel) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return [];
    const text = fs.readFileSync(abs, 'utf8');
    let ast;
    try {
        ast = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
    } catch (e) {
        return [];
    }
    const syms = [];
    const push = (name, kind, node, extra) => {
        if (!name || !node || !node.loc) return;
        syms.push({
            name,
            kind,
            file: rel,
            startLine: node.loc.start.line,
            endLine: node.loc.end.line,
            ...(extra || {}),
        });
    };

    function walk(node, depth, ctxClass) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            for (const c of node) walk(c, depth, ctxClass);
            return;
        }
        if (depth === 0 && node.type === 'ExpressionStatement') {
            const body = unwrapIifeCall(node.expression);
            if (body) {
                walk(body.body, 0, ctxClass);
                return;
            }
        }
        switch (node.type) {
            case 'FunctionDeclaration':
                if (node.id) {
                    push(node.id.name, depth === 0 ? 'function' : 'inner-fn', node);
                }
                walk(node.body, depth + 1, ctxClass);
                return;
            case 'ClassDeclaration':
                if (node.id) push(node.id.name, 'class', node);
                walk(node.body, depth + 1, node.id ? node.id.name : ctxClass);
                return;
            case 'MethodDefinition': {
                const nm = keyName(node.key);
                const kind = node.static
                    ? (node.kind === 'get' ? 'static-get' : 'static-method')
                    : (node.kind === 'get' ? 'getter' : (node.kind === 'set' ? 'setter' : 'method'));
                if (nm) push(nm, kind, node, ctxClass ? { cls: ctxClass } : undefined);
                if (node.value && node.value.body) walk(node.value.body, depth + 1, ctxClass);
                return;
            }
            case 'VariableDeclaration':
                for (const d of node.declarations) {
                    if (d.id && d.id.type === 'Identifier') {
                        if (depth === 0 && isFnExpr(d.init)) {
                            const k = d.init.type === 'ClassExpression' ? 'class' : 'function';
                            push(d.id.name, k, d);
                            if (d.init.body) walk(d.init.body, depth + 1, d.init.type === 'ClassExpression' ? d.id.name : ctxClass);
                            continue;
                        }
                        const iifeBody = depth === 0 ? unwrapIifeCall(d.init) : null;
                        if (iifeBody) {
                            push(d.id.name, node.kind, d);
                            walk(iifeBody.body, 0, ctxClass);
                            continue;
                        }
                        if (depth <= 1) {
                            const kind = depth === 0 ? node.kind : `local-${node.kind}`;
                            push(d.id.name, kind, d);
                        }
                    }
                    if (d.init) walk(d.init, depth + 1, ctxClass);
                }
                return;
            case 'Property':
                // Capture py2dmolMolParts proto/statics members cleanly.
                if (depth <= 4 && node.value
                    && (node.value.type === 'FunctionExpression' || node.value.type === 'ArrowFunctionExpression')) {
                    const nm = keyName(node.key);
                    if (nm) push(nm, node.kind === 'get' ? 'getter' : 'proto-method', node);
                }
                if (node.value) walk(node.value, depth + 1, ctxClass);
                return;
            case 'AssignmentExpression':
                if (depth <= 2 && node.left.type === 'MemberExpression'
                    && !node.left.computed
                    && node.left.object.type === 'Identifier'
                    && node.left.object.name === 'window'
                    && node.left.property.type === 'Identifier') {
                    push(`window.${node.left.property.name}`, 'export', node);
                }
                walk(node.right, depth + 1, ctxClass);
                return;
            case 'Program':
            case 'BlockStatement':
            case 'ClassBody':
            case 'ObjectExpression':
            case 'ArrayExpression':
            case 'ExpressionStatement':
            case 'CallExpression':
            case 'SequenceExpression':
                for (const k of Object.keys(node)) {
                    if (k === 'type' || k === 'start' || k === 'end' || k === 'loc') continue;
                    walk(node[k], depth, ctxClass);
                }
                return;
            default:
                for (const k of Object.keys(node)) {
                    if (k === 'type' || k === 'start' || k === 'end' || k === 'loc') continue;
                    walk(node[k], depth + 1, ctxClass);
                }
        }
    }
    walk(ast, 0, null);
    return syms;
}

function collectPySymbols(rel) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return [];
    const py = [
        'import ast, json, sys',
        'src = open(sys.argv[1], encoding="utf-8").read()',
        'tree = ast.parse(src)',
        'out = []',
        'for n in tree.body:',
        '    if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):',
        '        out.append({"name": n.name, "kind": "def", "startLine": n.lineno, "endLine": n.end_lineno})',
        '    elif isinstance(n, ast.ClassDef):',
        '        out.append({"name": n.name, "kind": "class", "startLine": n.lineno, "endLine": n.end_lineno})',
        '        for m in n.body:',
        '            if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)):',
        '                out.append({"name": m.name, "kind": "method", "cls": n.name, "startLine": m.lineno, "endLine": m.end_lineno})',
        'print(json.dumps(out))',
    ].join('\n');
    try {
        const out = execFileSync('python3', ['-c', py, abs], { encoding: 'utf8' });
        return JSON.parse(out).map((s) => ({ ...s, file: rel }));
    } catch (e) {
        return [];
    }
}

function listAllSourceFiles(meta) {
    const files = meta.modules.map((m) => m.path);
    const pyDir = path.join(ROOT, 'py2Dmol');
    if (fs.existsSync(pyDir)) {
        for (const entry of fs.readdirSync(pyDir)) {
            if (entry.endsWith('.py')) files.push(`py2Dmol/${entry}`);
        }
    }
    return [...new Set(files)];
}

function changedFiles() {
    const out = new Set();
    try {
        const st = execFileSync('git', ['-C', ROOT, 'status', '--porcelain'], { encoding: 'utf8' });
        for (const line of st.split('\n')) {
            if (!line || line.length < 4) continue;
            const pathPart = line.slice(3).split(' -> ').pop().trim();
            if (pathPart) out.add(pathPart);
        }
    } catch (e) { /* fall through */ }
    if (!out.size) {
        try {
            const dt = execFileSync('git', ['-C', ROOT, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], { encoding: 'utf8' });
            for (const line of dt.split('\n')) {
                const p = line.trim();
                if (p) out.add(p);
            }
        } catch (e) { /* empty */ }
    }
    return [...out].sort();
}

function usage() {
    console.error('usage:');
    console.error('  node tools/where.js symbol <name> [--json]');
    console.error('  node tools/where.js file <path> [--top <N>] [--json]');
    console.error('  node tools/where.js test <id-or-owner> [--json]');
    console.error('  node tools/where.js bundle <target> [--json]');
    console.error('  node tools/where.js changed [--json]');
    process.exit(2);
}

const rawArgs = process.argv.slice(2);
const asJson = rawArgs.includes('--json');
let topN = 0;
const pos = [];
for (let i = 0; i < rawArgs.length; i++) {
    if (rawArgs[i] === '--json') continue;
    if (rawArgs[i] === '--top' && i + 1 < rawArgs.length) {
        topN = Math.max(0, parseInt(rawArgs[++i], 10) || 0);
        continue;
    }
    pos.push(rawArgs[i]);
}
if (pos.length < 1 || (pos[0] !== 'changed' && pos.length < 2)) usage();
const [cmd, arg] = pos;
const meta = loadMeta();

if (cmd === 'changed') {
    const files = changedFiles();
    const bundleSet = new Set();
    const testMap = new Map();
    let fullGate = false;
    for (const rel of files) {
        if (rel.startsWith('tools/') || rel === 'tests/run.py' || rel === 'tests/inventory.py'
            || rel === 'src/core/mol.js' || rel === 'src/core/scheduler.js') {
            fullGate = true;
        }
        for (const b of bundlesForFile(meta, rel)) bundleSet.add(b);
        for (const t of testsForFile(meta, rel)) {
            if (!testMap.has(t.id)) testMap.set(t.id, t);
        }
    }
    const gateTests = [...testMap.values()].filter((t) => t.gate || t.gate_fast).map((t) => t.id);
    const allTests = [...testMap.values()].map((t) => t.id);
    const payload = {
        files,
        bundles: [...bundleSet],
        owners: [...new Set(files.map(ownerHintForFile).filter(Boolean))],
        fullGate,
        gateTests,
        tests: allTests,
    };
    if (asJson) {
        console.log(JSON.stringify(payload, null, 2));
    } else {
        console.log(`changed (${files.length}): ${files.join(', ') || '(none)'}`);
        console.log(`bundles: ${payload.bundles.join(', ') || '(none)'}`);
        console.log(`owners:  ${payload.owners.join(', ') || '(none)'}`);
        console.log(`fullGate: ${payload.fullGate}`);
        console.log(`gateTests (${gateTests.length}): ${gateTests.join(', ') || '(none)'}`);
    }
} else if (cmd === 'bundle') {
    const paths = meta.bundles[arg];
    if (!paths) {
        console.error(`unknown bundle target: ${arg} (expected one of: ${Object.keys(meta.bundles).join(', ')})`);
        process.exit(2);
    }
    const payload = { target: arg, count: paths.length, modules: paths };
    if (asJson) {
        console.log(JSON.stringify(payload, null, 2));
    } else {
        console.log(`${arg} (${paths.length} files):`);
        for (const p of paths) console.log(`  ${p}`);
    }
} else if (cmd === 'test') {
    const exact = meta.tests.filter((t) => t.id === arg);
    const matches = exact.length ? exact : meta.tests.filter((t) => t.owner === arg);
    if (!matches.length) {
        console.error(`no test or owner matching: ${arg}`);
        process.exit(1);
    }
    if (asJson) {
        console.log(JSON.stringify(matches, null, 2));
    } else {
        for (const t of matches) {
            const cmdStr = t.command ? t.command.join(' ') : '(library)';
            const flags = [
                t.serial ? 'serial' : 'parallel',
                t.needs_bundles ? 'bundles' : 'no-bundles',
                t.gate_fast ? 'gate-fast' : (t.gate ? 'gate' : ''),
                `timeout=${t.timeout}s`,
            ].filter(Boolean).join(', ');
            console.log(`${t.id} [${t.lane}/${t.owner}] (${flags})`);
            console.log(`  cmd: ${cmdStr}`);
            if (t.fixtures.length) console.log(`  fixtures: ${t.fixtures.join(', ')}`);
        }
    }
} else if (cmd === 'file') {
    const rel = arg.replace(/^\.\//, '');
    if (!fs.existsSync(path.join(ROOT, rel))) {
        console.error(`file not found: ${rel}`);
        process.exit(1);
    }
    const syms = rel.endsWith('.py') ? collectPySymbols(rel)
        : (rel.endsWith('.js') ? collectJsSymbols(rel) : []);
    const outlineAll = syms.filter((s) =>
        ['method', 'static-get', 'static-method', 'proto-method', 'getter', 'setter',
         'function', 'class', 'def', 'export'].includes(s.kind));
    const outline = topN > 0
        ? [...outlineAll].sort((a, b) => (b.endLine - b.startLine) - (a.endLine - a.startLine)).slice(0, topN)
        : outlineAll;
    const bundles = bundlesForFile(meta, rel);
    const tests = testsForFile(meta, rel);
    const payload = { file: rel, bundles, tests: tests.map((t) => t.id), totalSymbols: outlineAll.length, symbols: outline };
    if (asJson) {
        console.log(JSON.stringify(payload, null, 2));
    } else {
        const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').length;
        console.log(`${rel} (${lines} lines)`);
        console.log(`  bundles: ${bundles.length ? bundles.join(', ') : '(none)'}`);
        console.log(`  tests:   ${tests.length ? tests.map((t) => t.id).join(', ') : '(none)'}`);
        const label = topN > 0 ? `${outline.length} of ${outlineAll.length}, largest first` : String(outline.length);
        console.log(`  symbols (${label}):`);
        for (const s of outline) {
            const cls = s.cls ? `${s.cls}.` : '';
            const span = s.endLine - s.startLine + 1;
            console.log(`    ${String(s.startLine).padStart(5)}-${String(s.endLine).padEnd(5)} (${String(span).padStart(4)}L) ${s.kind.padEnd(13)} ${cls}${s.name}`);
        }
    }
} else if (cmd === 'symbol') {
    const hits = [];
    for (const rel of listAllSourceFiles(meta)) {
        const syms = rel.endsWith('.py') ? collectPySymbols(rel) : collectJsSymbols(rel);
        for (const s of syms) {
            if (s.name === arg || s.name === `window.${arg}`) {
                hits.push({
                    ...s,
                    bundles: bundlesForFile(meta, rel),
                    tests: testsForFile(meta, rel).map((t) => t.id).slice(0, 6),
                });
            }
        }
    }
    if (!hits.length) {
        console.error(`symbol not found: ${arg}`);
        process.exit(1);
    }
    if (asJson) {
        console.log(JSON.stringify(hits, null, 2));
    } else {
        for (const h of hits) {
            const cls = h.cls ? `${h.cls}.` : '';
            console.log(`${h.file}:${h.startLine}-${h.endLine}  ${h.kind} ${cls}${h.name}`);
            console.log(`  bundles: ${h.bundles.length ? h.bundles.join(', ') : '(none)'}`);
            console.log(`  tests:   ${h.tests.length ? h.tests.join(', ') : '(none)'}`);
        }
    }
} else {
    usage();
}

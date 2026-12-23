// Synthetic packaging-integrity checks for the plugin artifact.
//
// No dependencies, Rune host, install or network are used. The test pins the release allowlist,
// manifest/stores/capability declaration, asset integrity, module require graph and exported
// callbacks, and translation-key coverage. It reads repository files only.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

const ROOT = path.resolve(__dirname, "..");

// The complete runtime package allowlist. Tests, docs and developer metadata are development-only
// and are not part of a release artifact.
const RELEASE_FILES = Object.freeze([
    "plugin.toml",
    "init.js",
    "model.js",
    "view.js",
    "hover.js",
    "reply.js",
    "history.js",
    "history-entry.js",
    "history-view.js",
    "locales/en.json",
    "icons/filter.svg",
    "icons/inbox.svg",
    "icons/radar.svg",
]);

const RELEASE_JS = Object.freeze(RELEASE_FILES.filter(function (file) {
    return file.endsWith(".js");
}));

const EXPECTED_STORES = Object.freeze(["buttonHidden", "buttonPosition", "recentDays"]);
const EXPECTED_CAPABILITIES = Object.freeze(["server-write"]);
const HOST_MODULES = new Set(["@opencode/plugin", "@opencode/ui"]);
const ALLOWED_ROOT_DEV = new Set(["README.md", ".gitignore"]);
const ALLOWED_ROOT_DIRS = new Set(["docs", "tests", "locales", "icons"]);
// Developer/vcs metadata at the plugin root, like a worktree's .git file, .slim folder or ignored
// schema folder: never read or descend into these trees.
const METADATA_ROOT = new Set([".git", ".slim", ".types"]);
const FORBIDDEN_NAME = /(?:~|\.bak|\.orig|\.rej|\.swp|\.swo|\.tmp|\.temp|\.luau|\.lua|\.pem|\.key|\.p12|\.DS_Store|Thumbs\.db)$/i;
const SECRET_PATTERNS = [
    /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bghp_[A-Za-z0-9]{20,}\b/,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
    /\bsk-[A-Za-z0-9]{20,}\b/,
];

function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function walk(rel, out) {
    const abs = path.join(ROOT, rel);
    for (const name of fs.readdirSync(abs).sort()) {
        const childRel = rel === "" ? name : rel + "/" + name;
        if (rel === "" && METADATA_ROOT.has(name)) {
            continue;
        }
        const stat = fs.lstatSync(path.join(ROOT, childRel));
        if (stat.isSymbolicLink()) {
            out.push({ rel: childRel, symlink: true });
        } else if (stat.isDirectory()) {
            walk(childRel, out);
        } else if (stat.isFile()) {
            out.push({ rel: childRel, symlink: false });
        }
    }
    return out;
}

function stripManifestComment(line) {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
            if (c === "\\") {
                i++;
            } else if (c === quote) {
                quote = null;
            }
        } else if (c === '"' || c === "'") {
            quote = c;
        } else if (c === "#") {
            return line.slice(0, i);
        }
    }
    return line;
}

function parseTomlValue(raw, line) {
    const value = raw.trim();
    if (value.startsWith('"')) {
        assert.ok(value.endsWith('"'), "malformed string in plugin.toml: " + line);
        return JSON.parse(value);
    }
    if (value.startsWith("[")) {
        assert.ok(value.endsWith("]"), "malformed array in plugin.toml: " + line);
        const inner = value.slice(1, -1).trim();
        if (inner === "") {
            return [];
        }
        return inner.split(",").map(function (part) {
            const item = part.trim();
            assert.ok(item.startsWith('"') && item.endsWith('"'), "non-string array item in plugin.toml: " + line);
            return JSON.parse(item);
        });
    }
    throw new Error("unsupported plugin.toml value: " + line);
}

function parseManifest(text) {
    const out = { stores: [] };
    let store = null;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = stripManifestComment(rawLine).trim();
        if (line === "") {
            continue;
        }
        if (line === "[[stores]]") {
            store = {};
            out.stores.push(store);
            continue;
        }
        const match = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
        assert.ok(match, "unsupported plugin.toml line: " + line);
        const key = match[1];
        const value = parseTomlValue(match[2], line);
        const target = store || out;
        assert.equal(Object.prototype.hasOwnProperty.call(target, key), false, "duplicate manifest key: " + key);
        target[key] = value;
    }
    return out;
}

function extractCallArgs(src, marker) {
    const args = [];
    let index = 0;
    while (true) {
        index = src.indexOf(marker, index);
        if (index === -1) {
            break;
        }
        const before = index === 0 ? "" : src[index - 1];
        if (/[A-Za-z0-9_]/.test(before)) {
            index += marker.length;
            continue;
        }
        let i = index + marker.length;
        let depth = 1;
        let arg = "";
        while (i < src.length && depth > 0) {
            const c = src[i];
            if (c === '"' || c === "'" || c === "`") {
                const quote = c;
                const start = i;
                i++;
                while (i < src.length) {
                    if (src[i] === "\\") {
                        i += 2;
                        continue;
                    }
                    if (src[i] === quote) {
                        i++;
                        break;
                    }
                    i++;
                }
                arg += src.slice(start, i);
                continue;
            }
            if (c === "/" && src[i + 1] === "/") {
                while (i < src.length && src[i] !== "\n") {
                    i++;
                }
                continue;
            }
            if (c === "/" && src[i + 1] === "*") {
                i += 2;
                while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
                    i++;
                }
                i += 2;
                continue;
            }
            if (c === "(" || c === "[" || c === "{") {
                depth++;
                arg += c;
                i++;
                continue;
            }
            if (c === ")" || c === "]" || c === "}") {
                depth--;
                if (depth === 0) {
                    i++;
                    break;
                }
                arg += c;
                i++;
                continue;
            }
            arg += c;
            i++;
        }
        args.push(arg);
        index = i;
    }
    return args;
}

function firstArgument(arg) {
    let depth = 0;
    for (let i = 0; i < arg.length; i++) {
        const c = arg[i];
        if (c === '"' || c === "'" || c === "`") {
            const quote = c;
            i++;
            while (i < arg.length) {
                if (arg[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (arg[i] === quote) {
                    break;
                }
                i++;
            }
            continue;
        }
        if (c === "(" || c === "[" || c === "{") {
            depth++;
        } else if (c === ")" || c === "]" || c === "}") {
            depth--;
        } else if (c === "," && depth === 0) {
            return arg.slice(0, i);
        }
    }
    return arg;
}

function unquote(raw) {
    if (raw[0] === '"') {
        return JSON.parse(raw);
    }
    const inner = raw.slice(1, -1);
    return inner.replace(/\\(['\\])/g, "$1").replace(/\\n/g, "\n");
}

// Literal keys passed directly to I18n.T, including ternary branches, excluding comparison values.
function i18nKeysInSource(src, file) {
    const keys = [];
    for (const arg of extractCallArgs(src, "I18n.T(")) {
        const first = firstArgument(arg);
        const literal = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
        let match;
        while ((match = literal.exec(first))) {
            const before = first.slice(0, match.index).trimEnd();
            if (/(?:===|!==|==|!=)$/.test(before)) {
                continue;
            }
            const value = unquote(match[0]);
            if (/^[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*$/.test(value)) {
                keys.push({ file: file, key: value });
            }
        }
    }
    return keys;
}

function requireTargets(src, file) {
    const targets = [];
    const literal = /\brequire\s*\(\s*(["'])([^"']+)\1\s*\)/g;
    let match;
    while ((match = literal.exec(src))) {
        targets.push(match[2]);
    }
    const allCalls = src.match(/\brequire\s*\(/g) || [];
    assert.equal(targets.length, allCalls.length, file + " contains a non-literal require()");
    return targets;
}

test("manifest declares the 0.5.0 candidate, contract 1.15, stores and only server-write", function () {
    const text = read("plugin.toml");
    const manifest = parseManifest(text);
    const allowedKeys = new Set(["id", "name", "version", "contract", "description", "capabilities", "stores"]);
    for (const key of Object.keys(manifest)) {
        assert.ok(allowedKeys.has(key), "unexpected plugin.toml key: " + key);
    }
    assert.equal(manifest.id, "inbox-pill");
    assert.match(manifest.id, /^[a-z][a-z0-9-]{0,63}$/);
    assert.equal(manifest.name, "Opencode Activity");
    assert.equal(manifest.version, "0.5.0");
    assert.match(manifest.contract, /^\d+\.\d+$/);
    assert.equal(manifest.contract, "1.15");
    assert.equal(typeof manifest.description, "string");
    assert.ok(manifest.description.length > 0);
    assert.deepEqual(manifest.capabilities, EXPECTED_CAPABILITIES);
    assert.deepEqual(manifest.stores, EXPECTED_STORES.map(function (name) {
        return { name: name };
    }));
    assert.equal(text.indexOf("capabilities"), text.lastIndexOf("capabilities"));
});

test("release allowlist matches the artifact and excludes tests, backups, secrets and Luau", function () {
    const seen = new Set();
    for (const file of RELEASE_FILES) {
        assert.equal(seen.has(file), false, "duplicate release manifest entry: " + file);
        seen.add(file);
        const abs = path.join(ROOT, file);
        assert.ok(fs.existsSync(abs), "missing release asset: " + file);
        const stat = fs.lstatSync(abs);
        assert.equal(stat.isFile(), true, "release asset is not a regular file: " + file);
        assert.equal(stat.isSymbolicLink(), false, "release asset is a symlink: " + file);
        assert.ok(stat.size > 0, "empty release asset: " + file);
        assert.doesNotMatch(file, /^(?:tests|docs)\//, "tests/docs belong outside the release manifest: " + file);
        assert.doesNotMatch(file, FORBIDDEN_NAME, "forbidden file in release manifest: " + file);
        assert.doesNotMatch(file, /^\.env(?:\.|$)/, "secret file in release manifest: " + file);
    }

    for (const entry of walk("", [])) {
        if (entry.symlink) {
            assert.fail("symlink in plugin tree: " + entry.rel);
        }
        const rel = entry.rel;
        assert.doesNotMatch(rel, FORBIDDEN_NAME, "forbidden working/backup/Luau file: " + rel);
        assert.doesNotMatch(path.posix.basename(rel), /^\.env(?:\.|$)/, "secret file: " + rel);
        if (rel.startsWith("tests/")) {
            assert.match(rel, /^tests\/[^/]+\.test\.cjs$/, "unexpected tests asset: " + rel);
            continue;
        }
        if (rel.startsWith("docs/")) {
            assert.match(rel, /^docs\/[^/]+\.(?:png|jpg|jpeg|webp)$/, "unexpected docs asset: " + rel);
            continue;
        }
        if (rel.startsWith("locales/")) {
            assert.ok(seen.has(rel), "locale outside release manifest: " + rel);
            continue;
        }
        if (rel.startsWith("icons/")) {
            assert.ok(seen.has(rel), "icon outside release manifest: " + rel);
            continue;
        }
        if (ALLOWED_ROOT_DEV.has(rel) || seen.has(rel)) {
            continue;
        }
        assert.fail("unexpected file outside release allowlist: " + rel);
    }

    const rootDirs = fs.readdirSync(ROOT).filter(function (name) {
        if (METADATA_ROOT.has(name)) {
            return false;
        }
        return fs.lstatSync(path.join(ROOT, name)).isDirectory();
    });
    for (const dir of rootDirs) {
        assert.ok(ALLOWED_ROOT_DIRS.has(dir), "unexpected directory in plugin root: " + dir);
    }

    for (const file of RELEASE_FILES) {
        const src = read(file);
        for (const pattern of SECRET_PATTERNS) {
            assert.doesNotMatch(src, pattern, "possible secret material in " + file);
        }
    }
});

test("release modules have a closed require graph, valid syntax and wired exports", function () {
    const graph = new Map();
    for (const file of RELEASE_JS) {
        const src = read(file);
        assert.doesNotThrow(function () {
            new vm.Script(src, { filename: file });
        }, "syntax error in " + file);
        assert.match(src, /\bmodule\.exports\b/, file + " does not export anything");
        assert.doesNotMatch(src, /\bprocess\s*\.|\bBuffer\s*\(|(?<!\.)\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/, file + " references an unexpected runtime API");
        const requests = requireTargets(src, file);
        graph.set(file, requests);
        for (const request of requests) {
            if (request.startsWith("@self/")) {
                const name = request.slice("@self/".length);
                assert.match(name, /^[a-z0-9-]+$/, "malformed self import in " + file + ": " + request);
                const target = name + ".js";
                assert.ok(RELEASE_JS.indexOf(target) !== -1, "self import is not in release allowlist: " + request + " from " + file);
            } else {
                assert.ok(HOST_MODULES.has(request), "unexpected host module import in " + file + ": " + request);
            }
        }
    }

    const reachable = new Set();
    const pending = ["init.js"];
    while (pending.length > 0) {
        const file = pending.pop();
        if (reachable.has(file)) {
            continue;
        }
        reachable.add(file);
        for (const request of graph.get(file) || []) {
            if (request.startsWith("@self/")) {
                pending.push(request.slice("@self/".length) + ".js");
            }
        }
    }
    for (const file of RELEASE_JS) {
        assert.ok(reachable.has(file), "release module is unreachable from init.js: " + file);
    }

    assert.match(read("init.js"), /\bhistoryEntry\s*\(\s*ctx\s*(?:,|\))/, "history entry is not registered from init.js");
    assert.match(read("history-entry.js"), /\bhistory\.createController\s*\(/, "history controller is not created");
    assert.match(read("history-entry.js"), /\bview\.render\s*\(/, "history view is not rendered");
    assert.match(read("history-entry.js"), /\bview\.renderProject\s*\(/, "history project view is not rendered");
    assert.match(read("view.js"), /\bmodel\.folder\s*\(/, "view does not use the model");
    assert.match(read("view.js"), /\breply\.options\s*\(/, "view does not use reply options");

    const originalLoad = Module._load;
    const loaded = {};
    try {
        Module._load = function (request, parent, isMain) {
            if (request === "@opencode/plugin") {
                return { defineWindow: function (fn) { return fn; } };
            }
            if (request === "@opencode/ui") {
                return {};
            }
            if (request.startsWith("@self/")) {
                const target = path.join(ROOT, request.slice("@self/".length) + ".js");
                delete require.cache[require.resolve(target)];
                return require(target);
            }
            return originalLoad.call(this, request, parent, isMain);
        };
        for (const file of RELEASE_JS) {
            const abs = path.join(ROOT, file);
            delete require.cache[require.resolve(abs)];
            loaded[file] = require(abs);
        }
    } finally {
        Module._load = originalLoad;
    }

    assert.equal(typeof loaded["init.js"], "function");
    assert.equal(typeof loaded["history-entry.js"], "function");
    assert.equal(typeof loaded["model.js"].sections, "function");
    assert.equal(typeof loaded["model.js"].digest, "function");
    assert.equal(typeof loaded["view.js"].render, "function");
    assert.equal(typeof loaded["view.js"].key, "function");
    assert.equal(typeof loaded["hover.js"].step, "function");
    assert.equal(typeof loaded["reply.js"].answer, "function");
    assert.equal(typeof loaded["history.js"].createController, "function");
    assert.equal(typeof loaded["history.js"].rowOf, "function");
    assert.equal(typeof loaded["history-view.js"].render, "function");
    assert.equal(typeof loaded["history-view.js"].renderProject, "function");
});

test("declared stores match Store.Value use and locale keys cover every I18n.T reference", function () {
    const storeNames = [];
    const sessionStores = [];
    let literalStoreCalls = 0;
    let allStoreCalls = 0;
    for (const file of RELEASE_JS) {
        const src = read(file);
        allStoreCalls += (src.match(/\bStore\.(?:Value|SessionValue)\s*\(/g) || []).length;
        const valueRe = /Store\.Value\s*\(\s*(["'])([^"']+)\1/g;
        let match;
        while ((match = valueRe.exec(src))) {
            storeNames.push(match[2]);
            literalStoreCalls += 1;
        }
        const sessionRe = /Store\.SessionValue\s*\(\s*(["'])([^"']+)\1/g;
        while ((match = sessionRe.exec(src))) {
            sessionStores.push(match[2]);
            literalStoreCalls += 1;
        }
    }
    assert.equal(literalStoreCalls, allStoreCalls, "store access must use a literal key");
    assert.deepEqual(sessionStores, [], "no session-scoped store is declared in plugin.toml");
    assert.deepEqual(Array.from(new Set(storeNames)).sort(), EXPECTED_STORES.slice().sort());

    const localeRaw = read("locales/en.json");
    const locale = JSON.parse(localeRaw);
    assert.ok(locale != null && typeof locale === "object" && !Array.isArray(locale));
    const duplicateKeys = [];
    const keyRe = /^\s*"((?:[^"\\]|\\.)*)"\s*:/gm;
    const declared = [];
    let keyMatch;
    while ((keyMatch = keyRe.exec(localeRaw))) {
        const key = JSON.parse('"' + keyMatch[1] + '"');
        if (declared.indexOf(key) !== -1) {
            duplicateKeys.push(key);
        }
        declared.push(key);
    }
    assert.deepEqual(duplicateKeys, [], "duplicate locale keys");
    for (const [key, value] of Object.entries(locale)) {
        assert.equal(typeof value, "string", "locale value is not a string: " + key);
        assert.ok(value.trim().length > 0, "empty locale value: " + key);
        const opens = (value.match(/\{\{/g) || []).length;
        const closes = (value.match(/\}\}/g) || []).length;
        assert.equal(opens, closes, "unbalanced placeholder in locale key: " + key);
        assert.doesNotMatch(value, /\{\{\s*\}\}/, "empty placeholder in locale key: " + key);
    }

    const references = [];
    const namespaces = new Set(Object.keys(locale).map(function (k) {
        return k.split(".")[0];
    }));
    namespaces.add("permission");
    for (const file of RELEASE_JS) {
        const src = read(file);
        references.push(...i18nKeysInSource(src, file));
        const dotted = /"([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)"/g;
        let match;
        while ((match = dotted.exec(src))) {
            // Server event names compared against are not translation keys.
            const before = src.slice(0, match.index).trimEnd();
            if (/(?:===|!==|==|!=)$/.test(before)) {
                continue;
            }
            if (namespaces.has(match[1].split(".")[0])) {
                references.push({ file: file, key: match[1] });
            }
        }
    }
    const missing = [];
    for (const ref of references) {
        if (!Object.prototype.hasOwnProperty.call(locale, ref.key)) {
            missing.push(ref.file + ": " + ref.key);
        }
    }
    assert.deepEqual(Array.from(new Set(missing)).sort(), [], "I18n.T keys missing from locales/en.json");
});

test("icon assets are local SVGs without scripts or external references", function () {
    const icons = RELEASE_FILES.filter(function (file) {
        return file.startsWith("icons/");
    });
    assert.ok(icons.length > 0, "no icons in release manifest");
    for (const file of icons) {
        const svg = read(file);
        assert.match(svg, /^\s*<svg[\s>]/, file + " is not an SVG document");
        assert.match(svg, /<\/svg>\s*$/, file + " is not a closed SVG document");
        assert.doesNotMatch(svg, /<script\b/i, file + " contains a script element");
        assert.doesNotMatch(svg, /\son[a-z]+\s*=/i, file + " contains an inline event handler");
        assert.doesNotMatch(svg, /javascript:/i, file + " contains a javascript URL");
        assert.doesNotMatch(svg, /\b(?:href|xlink:href)\s*=\s*["'](?:https?:)?\/\//i, file + " references an external resource");
    }
});

// Synthetic contract checks for the Inbox button that the plugin itself draws in the session
// header and the sidebar header (not Rune's own titlebar item).
//
// No Rune host runs here: `@opencode/ui` is stubbed with node factories, `@opencode/plugin`
// returns the window body, and every window service is a small fake. The tests pin the things a
// hand-written trigger gets wrong: a footprint that grows with the count, a count that disappears
// in a compact header, an open state the plugin has to track itself (the host dismisses the
// popover on Esc or a click elsewhere, so a plugin flag would stay lit), and a memo that never
// rebuilds as the popover opens.
//
// The open state comes from `Popover.IsOpen`, which Rune records as this slot's dependency and
// redraws when it changes (public dev.548: `plugin_host/services/ui.rs:127-132` records
// `Dep::Popover(plugin,id)`; `ui/surfaces.rs:102-105,141-143` hashes the actual open state;
// `plugin_host/mod.rs:127-137,169-188` hashes it per Session Header / Sidebar scope). So the
// trigger must read it on every render outside `view.Memo` and put it in the memo's version.

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const STAGE = path.resolve(__dirname, "..");
const PLUGIN = STAGE;
const INIT = path.join(PLUGIN, "init.js");
const NOW = 1765000000000;
const model = require(path.join(PLUGIN, "model.js"));
const recorded = { envs: [] };

// ---------------------------------------------------------------------------------------------
// Stubs

function node(kind, props, children) {
    return { kind: kind, props: props || {}, children: (children || []).filter(function (c) { return c != null && c !== false; }) };
}

const ui = {
    row: function (a, b, c) {
        if (Array.isArray(a) || a == null) {
            return node("row", {}, a);
        }
        if (Array.isArray(b) || b == null) {
            return node("row", a, b);
        }
        return node("row", Object.assign({}, a, b), c);
    },
    col: function (a, b, c) {
        if (Array.isArray(a) || a == null) {
            return node("col", {}, a);
        }
        if (Array.isArray(b) || b == null) {
            return node("col", a, b);
        }
        return node("col", Object.assign({}, a, b), c);
    },
    box: function (a, b, c) {
        if (Array.isArray(a) || a == null) {
            return node("box", {}, a);
        }
        if (Array.isArray(b) || b == null) {
            return node("box", a, b);
        }
        return node("box", Object.assign({}, a, b), c);
    },
    text: function (content, props) {
        return node("text", Object.assign({}, props || {}, { text: content }));
    },
    icon: function (name, props) {
        return node("icon", Object.assign({}, props || {}, { name: name }));
    },
    select: function (props) { return node("select", props); },
    field: function (props) { return node("field", props); },
    loader: function (props) { return node("loader", props); },
    divider: function () { return node("divider"); },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === "@opencode/ui") {
        return ui;
    }
    if (request === "@opencode/plugin") {
        return { defineWindow: function (body) { return body; } };
    }
    if (request === "@self/model") {
        return require(path.join(PLUGIN, "model.js"));
    }
    if (request === "@self/view") {
        // The popover's own view is not under test here; record the environment it is handed.
        return {
            render: function (_v, env) { recorded.envs.push(env); return null; },
            key: function () { return "k"; },
        };
    }
    if (request === "@self/hover") {
        return require(path.join(PLUGIN, "hover.js"));
    }
    if (request === "@self/reply") {
        return require(path.join(PLUGIN, "reply.js"));
    }
    if (request === "@self/history-entry") {
        return function () {};
    }
    return originalLoad.call(this, request, parent, isMain);
};

// Rune's window scripts get `task` as a host global. Each boot gets its own scheduler, so
// releasing one fixture's scheduled second cannot wake a loop parked by an older fixture.
function createTask() {
    const waits = [];
    return {
        waits: waits,
        defer: function (fn) { setImmediate(fn); return { cancel: function () {} }; },
        delay: function (_seconds, fn) { setImmediate(fn); return { cancel: function () {} }; },
        wait: function () {
            return new Promise(function (resolve) { waits.push(resolve); });
        },
        spawn: function (fn) { Promise.resolve().then(fn); return { cancel: function () {} }; },
        releaseWait: function () {
            const parked = waits.splice(0);
            for (const resolve of parked) {
                resolve();
            }
        },
    };
}

globalThis.task = createTask();

const tick = function () {
    return new Promise(function (resolve) { setImmediate(resolve); });
};

function signal() {
    let version = 0;
    const listeners = [];
    return {
        Fire: function () { version += 1; for (const fn of listeners) fn(); },
        Version: function () { return version; },
        Connect: function (fn) { listeners.push(fn); return { Disconnect: function () {} }; },
        Once: function (fn) { listeners.push(fn); return { Disconnect: function () {} }; },
    };
}

function storeValue(initial) {
    let value = initial;
    const listeners = [];
    return {
        Get: function () { return value; },
        Set: function (v) { value = v; for (const fn of listeners) fn(v); },
        Changed: { Connect: function (fn) { listeners.push(fn); return { Disconnect: function () {} }; } },
    };
}

function editor() {
    let text = "";
    const listeners = { changed: [], keys: [], submitted: [], focus: [] };
    return {
        Text: function () { return text; },
        SetText: function (v) { text = v; for (const fn of listeners.changed) fn(v); },
        Version: function () { return text.length; },
        Focus: function () {},
        Blur: function () {},
        Focused: function () { return false; },
        Changed: { Connect: function (fn) { listeners.changed.push(fn); return { Disconnect: function () {} }; } },
        Submitted: { Connect: function (fn) { listeners.submitted.push(fn); return { Disconnect: function () {} }; } },
        FocusChanged: { Connect: function (fn) { listeners.focus.push(fn); return { Disconnect: function () {} }; } },
        KeyPressed: { Connect: function (fn) { listeners.keys.push(fn); return { Disconnect: function () {} }; } },
        listeners: listeners,
    };
}

function session(id, status) {
    return {
        id: id,
        serverId: "local",
        status: status,
        busy: status === "busy",
        created: NOW - 3600000,
        updated: NOW - 600000,
        location: { directory: "/work/alpha" },
        title: "Session " + id,
    };
}

function sessionsFor(needs, working) {
    const list = [];
    for (let i = 0; i < needs; i++) {
        list.push(session("needs" + i, "waiting-permission"));
    }
    for (let i = 0; i < working; i++) {
        list.push(session("work" + i, "busy"));
    }
    return list;
}

// The catalog's live English entry, formatted the way the host formats it.
const CATALOG = {
    "inbox": "Inbox",
    "pill.title": "Inbox: {{count}} to catch up, {{working}} working",
};
const I18N = {
    T: function (key, args) {
        const template = CATALOG[key] == null ? key : CATALOG[key];
        if (args == null) {
            return template;
        }
        return template.replace(/\{\{(\w+)\}\}/g, function (_m, name) { return String(args[name]); });
    },
    Locale: function () { return { id: "en" }; },
};

// One window: the plugin body run once against the fakes, then driven directly.
function boot(options) {
    const o = options || {};
    const task = createTask();
    globalThis.task = task;
    const stores = Object.create(null);
    const h = {
        slots: [],
        commands: [],
        settings: [],
        titlebar: [],
        popovers: [],
        reads: null,
        calls: [],
        rendered: Object.create(null),
        slotProps: Object.create(null),
        task: task,
        stores: stores,
        dialogOpen: false,
        view: null,
        sessions: o.sessions ? o.sessions.slice() : [],
        sessionsChanged: signal(),
        requests: [],
        events: Object.create(null),
        respond: o.respond || null,
    };
    const popover = {
        open: o.open === true,
        reads: [],
        toggles: [],
        closes: 0,
        dismissals: [],
        IsOpen: function (id) {
            // Where the read happened matters: inside the memo build it would only run when the
            // memo rebuilds, so the host could never see the dependency on a redraw.
            popover.reads.push({ id: id, building: h.view ? h.view.building : null });
            return popover.open;
        },
        Toggle: function (spec) {
            popover.toggles.push(spec);
            popover.open = !popover.open;
        },
        Close: function () {
            popover.closes += 1;
            popover.open = false;
        },
        // The host's own Escape or outside click: it changes the native state without calling
        // the plugin's Close or Toggle.
        hostDismiss: function (reason) {
            popover.dismissals.push(reason);
            popover.open = false;
        },
    };
    h.popover = popover;

    const services = {
        Sessions: {
            List: function () { return h.sessions; },
            Get: function (id) {
                if (typeof o.get === "function") {
                    return o.get(id);
                }
                for (const s of h.sessions) {
                    if (s && s.id === id && s.serverId === "local") {
                        return s;
                    }
                }
                for (const s of h.sessions) {
                    if (s && s.id === id) {
                        return s;
                    }
                }
                return undefined;
            },
            Routed: function () { return null; },
            Changed: h.sessionsChanged,
            RoutedChanged: signal(),
        },
        Servers: { List: function () { return []; }, Changed: signal() },
        Server: {
            RequestAsync: async function (method, path, body) {
                h.requests.push({ method: method, path: path, body: body });
                return h.respond ? h.respond(method, path, body) : { ok: false, status: 500, json: null };
            },
            EncodeUri: function (s) { return encodeURIComponent(s); },
            OnEvent: function (name) {
                return {
                    Connect: function (fn) {
                        (h.events[name] || (h.events[name] = [])).push(fn);
                        return { Disconnect: function () {} };
                    },
                };
            },
        },
        Popover: popover,
        Tabs: { Open: function () { return null; } },
        I18n: I18N,
        System: { Now: function () { return NOW; } },
        Theme: { Current: function () { return { id: "light" }; }, IsDark: function () { return false; } },
        Store: {
            Value: function (name, fallback) {
                if (!(name in stores)) {
                    stores[name] = storeValue(fallback);
                }
                return stores[name];
            },
        },
        Layout: { Focus: function (key) { h.calls.push({ kind: "focus", key: key }); } },
        Dialog: {
            AnyOpen: function () { return h.dialogOpen; },
            IsOpen: function () { return false; },
            Open: function () {},
            Close: function () {},
        },
        Toast: { Show: function () {}, Info: function () {} },
        Commands: { Keybind: function () { return o.keybind === undefined ? "Ctrl+L" : o.keybind; } },
        Menu: { OpenAsync: function () { return new Promise(function () {}); } },
    };
    h.services = services;

    // A contribution's Refresh is what the plugin asks the host to do; for a drawn slot the host
    // renders it again with the props it already had. h.rendered keeps that result, so a test can
    // read the button after a dismissal without calling renderSlot itself.
    const contribution = function (kind, id, spec) {
        return {
            Withdraw: function () {},
            Refresh: function () {
                h.calls.push({ kind: "refresh", what: kind, id: id });
                if (spec && h.slotProps[id]) {
                    h.rendered[id] = spec.render(h.view, h.slotProps[id]);
                }
            },
        };
    };
    const ctx = {
        id: "inbox-pill",
        GetService: function (name) { return services[name]; },
        CreateSignal: signal,
        CreateEditor: editor,
        AddPopover: function (spec) { h.popovers.push(spec); return contribution("popover", spec.id, spec); },
        AddCommand: function (spec) { h.commands.push(spec); return contribution("command", spec.id, spec); },
        AddSetting: function (spec) { h.settings.push(spec); return contribution("setting", spec.id, spec); },
        AddSlot: function (spec) { h.slots.push(spec); return contribution("slot", spec.id, spec); },
        AddTitlebarItem: function (spec) { h.titlebar.push(spec); return contribution("titlebar", spec.id, spec); },
    };

    // A memo cache with the host's contract: the same version returns the stored node and runs
    // no build, so a version string that forgot a dependency is caught here.
    const cache = new Map();
    const builds = [];
    let depth = 0;
    h.view = {
        builds: builds,
        Memo: function (key, version, build) {
            const hit = cache.get(key);
            if (hit && hit.version === version) {
                return hit.node;
            }
            depth += 1;
            let built;
            try {
                built = build();
            } finally {
                depth -= 1;
            }
            cache.set(key, { version: version, node: built });
            builds.push({ key: key, version: version });
            return built;
        },
        Handler: function (fn) { return fn; },
        key: function () { return "k"; },
        get building() { return depth > 0; },
    };

    if (o.position) {
        stores.buttonPosition = storeValue(o.position);
    }
    delete require.cache[require.resolve(INIT)];
    require(INIT)(ctx);
    return h;
}

// ---------------------------------------------------------------------------------------------
// Tree helpers

function all(tree, out) {
    const into = out || [];
    if (tree == null || typeof tree !== "object") {
        return into;
    }
    into.push(tree);
    for (const child of tree.children || []) {
        all(child, into);
    }
    return into;
}

function byKey(tree, key) {
    return all(tree).find(function (n) { return n.props && n.props.key === key; });
}

function texts(tree) {
    return all(tree).filter(function (n) { return n.kind === "text"; });
}

const HEADER_KEY = "inbox-pill-header-trigger";
const SIDEBAR_KEY = "inbox-pill-sidebar-trigger";

function renderSlot(h, id, props) {
    const spec = h.slots.find(function (s) { return s.id === id; });
    assert.ok(spec, "slot " + id + " is registered");
    const p = props || {};
    h.slotProps[id] = p;
    const tree = spec.render(h.view, p);
    h.rendered[id] = tree;
    return tree;
}

function button(tree, key) {
    return byKey(tree, key);
}

// The badge is the count's own pinned box inside the button (the glyph is pinned too, so select
// by the tag's key rather than by pinning).
function badge(tree, key) {
    return byKey(tree, key + "-count");
}

// The icon the open/closed ink assertion reads.
function glyphIcon(tree, key) {
    const root = button(tree, key);
    return all(root).find(function (n) { return n.kind === "icon" && n.props.name === "inbox"; });
}

function setSessions(h, needs, working) {
    h.sessions.length = 0;
    for (const s of sessionsFor(needs, working)) {
        h.sessions.push(s);
    }
    h.sessionsChanged.Fire();
}

// A booted harness whose first recompute (deferred by the plugin) has run.
async function booted(options) {
    const h = boot(options);
    await tick();
    await tick();
    return h;
}

// ---------------------------------------------------------------------------------------------
// The button itself

test("both placements draw one fixed 32 by 28 inbox button, with the glyph and count in separate slots", async function () {
    const h = await booted({ sessions: sessionsFor(3, 2), position: "header" });

    const header = renderSlot(h, "header-trigger", { sessionId: "ses_a", compact: false });
    const head = button(header, HEADER_KEY);
    assert.ok(head, "the session header button is drawn");
    assert.equal(head.props.role, "button");
    // A fixed box in every state, so the header never reflows around a count.
    assert.equal(head.props.w, 32);
    assert.equal(head.props.h, 28);
    assert.equal(head.props.w * head.props.h >= 28 * 28, true, "at least the original compact target");
    assert.equal(head.props.radius, 6);
    assert.equal(head.props.hover, "surface-hover");
    assert.equal(head.props.press, "surface-press");
    assert.equal(head.props.hoverTransition, "instant");

    // Two out-of-flow children: the glyph and the count. Neither is laid out in a row, so neither
    // can resize the button.
    assert.equal(head.children.length, 2);
    const glyph = head.children[0];
    const tag = head.children[1];
    assert.equal(glyph.kind, "box");
    assert.equal(glyph.props.w, 16);
    assert.equal(glyph.props.h, 16);
    assert.equal(glyph.props.pin.top, 6);
    assert.equal(glyph.props.pin.left, 1);
    const icon = glyph.children[0];
    assert.equal(icon.kind, "icon");
    assert.equal(icon.props.name, "inbox");
    assert.equal(icon.props.size, 16);

    // The count sits beside the glyph, not over it. The glyph's box spans 1..17 and the tag
    // 17..30 of the 32 pt button, so the two boxes abut without overlapping, and the ink has
    // more room than that (the inbox path starts at x=2.5 of 16).
    assert.equal(tag.props.w, 13);
    assert.equal(tag.props.h, 14);
    assert.equal(tag.props.pin.right, 2);
    const glyphRight = glyph.props.pin.left + glyph.props.w;
    const tagLeft = head.props.w - tag.props.pin.right - tag.props.w;
    assert.ok(tagLeft >= glyphRight, "the count starts at or after the glyph's box");
    assert.ok(tag.props.pin.top >= 0 && tag.props.pin.top + tag.props.h <= 28, "the count stays inside the box");

    // The exact counts and the shortcut the host actually has bound.
    assert.equal(head.props.label, "Inbox: 3 to catch up, 2 working");
    assert.equal(head.props.help, "Inbox: 3 to catch up, 2 working  Ctrl+L");

    h.stores.buttonPosition.Set("sidebar");
    const sidebar = renderSlot(h, "sidebar-trigger", {});
    const side = button(sidebar, SIDEBAR_KEY);
    assert.ok(side, "the sidebar header button is drawn");
    assert.equal(side.props.role, "button");
    assert.equal(side.props.w, 32);
    assert.equal(side.props.h, 28);
    assert.equal(side.children.length, 2);
    assert.equal(side.props.label, "Inbox: 3 to catch up, 2 working");
});

test("the count is a bounded tag beside the glyph in both headers, capped at 9+, exact count in the label", async function () {
    const h = await booted({ sessions: sessionsFor(1, 0), position: "header" });

    let tree = renderSlot(h, "header-trigger", { sessionId: "ses_a", compact: false });
    let tag = badge(tree, HEADER_KEY);
    assert.ok(tag, "a count draws a badge");
    // A bounded tag in its own slot: fixed width and height, out of flow, inside the button.
    assert.equal(tag.props.w, 13);
    assert.equal(tag.props.h, 14);
    assert.equal(tag.props.pin.right, 2);
    assert.equal(tag.props.pin.top, 7);
    assert.ok(tag.props.pin.top >= 0 && tag.props.pin.top + tag.props.h <= 28);
    assert.equal(tag.props.fill, "accent");
    assert.equal(tag.props.radius, 7);
    assert.equal(tag.props.center, true);
    assert.equal(tag.props.enter, "none");
    assert.equal(tag.props.exit, "none");
    const tagText = tag.children.filter(function (n) { return n.kind === "text"; });
    assert.equal(tagText.length, 1);
    assert.equal(tagText[0].props.text, "1");
    assert.equal(tagText[0].props.size, 10, "the badge's count is readable");
    assert.equal(tagText[0].props.lineHeight, 14);
    assert.equal(tagText[0].props.color, "text-on-accent");
    assert.equal(tagText[0].props.tabular, true);
    assert.equal(tagText[0].props.noWrap, true);
    // The widest text the cap can produce still fits the 13pt tag at 10pt: two digits and a plus
    // are about 11pt of advance in the body face, inside 13pt with no padding.
    assert.ok(tag.props.w >= 12, "the tag holds `9+` without clipping");

    // A compact header used to drop the count: the badge shows there too, and the label carries it.
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a", compact: true });
    assert.ok(badge(tree, HEADER_KEY), "compact draws the count too");
    assert.equal(button(tree, HEADER_KEY).props.label, "Inbox: 1 to catch up, 0 working");

    // A count above the cap reads 9+, while the accessible name keeps the real number.
    setSessions(h, 12, 0);
    await tick();
    await tick();
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a", compact: false });
    tag = badge(tree, HEADER_KEY);
    assert.equal(texts(tag)[0].props.text, "9+");
    assert.equal(tag.props.w, 13);
    assert.equal(button(tree, HEADER_KEY).props.label, "Inbox: 12 to catch up, 0 working");
    assert.equal(button(tree, HEADER_KEY).props.help, "Inbox: 12 to catch up, 0 working  Ctrl+L");

    // Zero draws no badge and no stray count: the glyph keeps its slot and nothing else shows.
    setSessions(h, 0, 0);
    await tick();
    await tick();
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a", compact: false });
    assert.equal(badge(tree, HEADER_KEY), undefined);
    assert.equal(button(tree, HEADER_KEY).children.length, 1, "only the glyph remains");
    assert.equal(button(tree, HEADER_KEY).props.label, "Inbox: 0 to catch up, 0 working");
    assert.equal(glyphIcon(tree, HEADER_KEY).props.color, "icon-base");

    // The sidebar gets the same badge.
    h.stores.buttonPosition.Set("sidebar");
    setSessions(h, 4, 0);
    await tick();
    await tick();
    tree = renderSlot(h, "sidebar-trigger", {});
    assert.equal(texts(badge(tree, SIDEBAR_KEY))[0].props.text, "4");
    assert.equal(badge(tree, SIDEBAR_KEY).props.w, 13);
});

test("the button's laid-out size does not move as the count or the open state changes", async function () {
    const h = await booted({ sessions: sessionsFor(0, 0), position: "header" });
    const shapes = [];

    for (const step of [
        function () { setSessions(h, 0, 0); h.popover.open = false; },
        function () { setSessions(h, 3, 1); h.popover.open = false; },
        function () { setSessions(h, 3, 1); h.popover.open = true; },
        function () { setSessions(h, 150, 9); h.popover.open = true; },
        function () { setSessions(h, 0, 0); h.popover.open = false; },
    ]) {
        step();
        await tick();
        await tick();
        const tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
        const head = button(tree, HEADER_KEY);
        shapes.push({
            w: head.props.w,
            h: head.props.h,
            radius: head.props.radius,
            glyphTop: head.children[0].props.pin.top,
            glyphLeft: head.children[0].props.pin.left,
        });
    }
    for (const shape of shapes) {
        assert.deepEqual(shape, shapes[0]);
    }
    assert.deepEqual(shapes[0], { w: 32, h: 28, radius: 6, glyphTop: 6, glyphLeft: 1 });

    // The identities stay put across those changes too: the button keeps its key, and the tag
    // keeps its own, so neither is remounted (or re-anchored) as the count moves.
    setSessions(h, 150, 2);
    await tick();
    await tick();
    const wide = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.ok(button(wide, HEADER_KEY));
    assert.ok(byKey(wide, HEADER_KEY + "-count"));
    setSessions(h, 0, 0);
    await tick();
    await tick();
    const none = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.ok(button(none, HEADER_KEY));
});

// ---------------------------------------------------------------------------------------------
// Open state and memo

test("the open state is read from the host popover every render, outside the memo, and invalidates it", async function () {
    const h = await booted({ sessions: sessionsFor(3, 1), position: "header" });

    let tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, false);
    assert.equal(h.view.builds.length, 1);
    assert.ok(h.popover.reads.length >= 1);
    for (const read of h.popover.reads) {
        assert.equal(read.building, false, "the dependency is recorded outside the memo build");
    }

    // The same state again: the host's redraw reads the popover but reuses the memo.
    const built = h.view.builds.length;
    const reads = h.popover.reads.length;
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(h.view.builds.length, built, "an unchanged version reuses the memo");
    assert.ok(h.popover.reads.length > reads, "the read still happens on a redraw with no rebuild");

    // The host opened the popover: a rebuild, and the button draws the selected surface.
    h.popover.open = true;
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, true);
    assert.equal(h.view.builds.length, built + 1);
    for (const read of h.popover.reads) {
        assert.equal(read.building, false);
    }

    // A count change while open keeps the open indicator and updates the count.
    setSessions(h, 5, 2);
    await tick();
    await tick();
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    const head = button(tree, HEADER_KEY);
    assert.equal(head.props.selected, true);
    assert.equal(head.props.label, "Inbox: 5 to catch up, 2 working");
    assert.equal(texts(badge(tree, HEADER_KEY))[0].props.text, "5");

    // The host closed it (Esc or a click elsewhere): no plugin callback ran, and the next draw
    // clears the indicator.
    h.popover.Close();
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, false);
});

test("the open state also draws the glyph in accent ink, which no hover or press wash can override", async function () {
    const h = await booted({ sessions: sessionsFor(2, 0), position: "header" });

    // Closed: the default icon ink.
    let tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    let icon = glyphIcon(tree, HEADER_KEY);
    assert.equal(icon.props.color, "icon-base");
    assert.notEqual(icon.props.color, "accent");

    // Open: an independent signal that lives on the glyph, not on the button's background.
    h.popover.open = true;
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    icon = glyphIcon(tree, HEADER_KEY);
    assert.equal(icon.props.color, "accent");
    assert.equal(button(tree, HEADER_KEY).props.selected, true);

    // The button keeps the ordinary hover and press washes configured, so pointing at it or
    // pressing it still looks pressed; the ink is what survives those paints.
    const head = button(tree, HEADER_KEY);
    assert.equal(head.props.hover, "surface-hover");
    assert.equal(head.props.press, "surface-press");
    assert.equal(head.props.hoverTransition, "instant");
    assert.equal(head.props.selected, true);

    // A count change while open keeps the accent ink.
    setSessions(h, 7, 1);
    await tick();
    await tick();
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(glyphIcon(tree, HEADER_KEY).props.color, "accent");
    assert.equal(texts(badge(tree, HEADER_KEY))[0].props.text, "7");

    // Closed again by the host: back to the default ink with no plugin callback.
    h.popover.Close();
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(glyphIcon(tree, HEADER_KEY).props.color, "icon-base");
    assert.equal(button(tree, HEADER_KEY).props.selected, false);

    // The sidebar button carries the same ink signal.
    h.stores.buttonPosition.Set("sidebar");
    h.popover.open = true;
    tree = renderSlot(h, "sidebar-trigger", {});
    assert.equal(glyphIcon(tree, SIDEBAR_KEY).props.color, "accent");
});

// ---------------------------------------------------------------------------------------------
// Press and dismissal

test("a press toggles the host popover, the drawn state follows it, and rapid presses are not debounced", async function () {
    const h = await booted({ sessions: sessionsFor(2, 0), position: "header" });

    let tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    button(tree, HEADER_KEY).props.onPress();
    assert.equal(h.popover.toggles.length, 1);
    const spec = h.popover.toggles[0];
    assert.equal(spec.id, "inbox");
    assert.equal(spec.anchorKey, HEADER_KEY, "the header button anchors its own popover");
    assert.equal(h.popover.open, true);
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, true);

    // The host dismisses it on Esc or an outside click: the state changes with no plugin call.
    const toggles = h.popover.toggles.length;
    h.popover.Close();
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, false);
    assert.equal(h.popover.toggles.length, toggles, "dismissal never goes through the plugin's toggle");

    // Two presses in one tick are two real invocations, not one coalesced toggle.
    button(tree, HEADER_KEY).props.onPress();
    button(tree, HEADER_KEY).props.onPress();
    assert.equal(h.popover.toggles.length, toggles + 2);
    assert.equal(h.popover.open, false);
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, false);

    // The sidebar button anchors its own popover, so the host places it from the button's real
    // box rather than a guessed window offset.
    h.stores.buttonPosition.Set("sidebar");
    tree = renderSlot(h, "sidebar-trigger", {});
    button(tree, SIDEBAR_KEY).props.onPress();
    const side = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(side.anchorKey, "inbox-pill-sidebar-edge", "the divider edge, not the 32 pt button");
    assert.equal(side.triggerKey, SIDEBAR_KEY);
    assert.equal(side.side, "right");
    assert.equal(side.align, "start");
    assert.equal(side.gap, 6);
});

test("a keyboard opening dismissed by the host asks for a redraw that clears the header pill", async function () {
    const h = await booted({ sessions: sessionsFor(3, 1), position: "header" });

    // The host had drawn the closed button before the shortcut.
    let tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, false);
    const built = h.view.builds.length;

    const command = h.commands.find(function (c) { return c.id === "toggle"; });
    assert.ok(command, "the plugin registers its toggle command");
    command.run();
    assert.equal(h.popover.open, true);
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor", "the shortcut uses the always-drawn anchor");
    assert.equal(spec.triggerKey, undefined, "a shortcut has no button to restore focus to");
    // Let the age tick park on its first scheduled wait.
    await tick();

    // The host's redraw of the open slot paints the selected state.
    tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.selected, true);
    assert.equal(glyphIcon(tree, HEADER_KEY).props.color, "accent");
    const openBuilds = h.view.builds.length;

    // Escape: the host closes with no plugin callback. One scheduled second later the plugin's
    // own tick notices and asks the host to draw the visible slot again.
    const toggles = h.popover.toggles.length;
    const closes = h.popover.closes;
    h.popover.hostDismiss("escape");
    assert.deepEqual(h.popover.dismissals, ["escape"]);
    assert.equal(h.popover.closes, closes, "the plugin did not close the popover");
    assert.equal(h.popover.toggles.length, toggles, "the plugin did not toggle the popover");
    const refreshes = h.calls.filter(function (c) { return c.kind === "refresh"; }).length;
    h.task.releaseWait();
    await tick();
    await tick();

    const redraws = h.calls.filter(function (c) { return c.kind === "refresh" && c.what === "slot" && c.id === "header-trigger"; });
    assert.equal(h.calls.filter(function (c) { return c.kind === "refresh"; }).length, refreshes + 1, "the tick asks for exactly one redraw");
    assert.equal(redraws.length, 1, "the visible trigger is the slot refreshed");
    assert.ok(h.rendered["header-trigger"], "the host rendered the slot again");
    assert.equal(h.view.builds.length, openBuilds + 1, "the redraw rebuilt from the memo's closed version");
    assert.ok(h.view.builds.length > built);
    assert.equal(button(h.rendered["header-trigger"], HEADER_KEY).props.selected, false);
    assert.equal(glyphIcon(h.rendered["header-trigger"], HEADER_KEY).props.color, "icon-base");
});

test("the window overlay anchor opens the shortcut when the chosen header has no button", async function () {
    const h = await booted({ sessions: sessionsFor(2, 0), position: "header" });

    // The chosen header is visible by setting, but this render has no session to draw.
    assert.equal(renderSlot(h, "header-trigger", {}), null);
    const overlay = renderSlot(h, "trigger");
    assert.ok(byKey(overlay, "inbox-pill-shortcut-anchor"), "the overlay still draws the shortcut anchor");

    const command = h.commands.find(function (c) { return c.id === "toggle"; });
    command.run();
    assert.equal(h.popover.open, true);
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(spec.triggerKey, undefined, "a shortcut has no button to restore focus to");
    await tick();

    const toggles = h.popover.toggles.length;
    const closes = h.popover.closes;
    h.popover.hostDismiss("outside");
    assert.deepEqual(h.popover.dismissals, ["outside"]);
    assert.equal(h.popover.closes, closes, "the plugin did not close the popover");
    assert.equal(h.popover.toggles.length, toggles, "the plugin did not toggle the popover");
    h.task.releaseWait();
    await tick();
    await tick();

    // shows("header") still names the setting, so a Refresh is requested; the host's re-query
    // has no session to draw, so the slot renders null. Skipping that Refresh is not required.
    const redraws = h.calls.filter(function (c) { return c.kind === "refresh" && c.what === "slot"; });
    assert.deepEqual(redraws.map(function (c) { return c.id; }), ["header-trigger"]);
    assert.equal(h.rendered["header-trigger"], null);
});

test("the dismissal redraw follows the placement, and a hidden button leaves the shortcut working", async function () {
    const h = await booted({ sessions: sessionsFor(1, 0), position: "sidebar" });

    renderSlot(h, "sidebar-trigger", {});
    const command = h.commands.find(function (c) { return c.id === "toggle"; });
    command.run();
    await tick();
    let tree = renderSlot(h, "sidebar-trigger", {});
    assert.equal(button(tree, SIDEBAR_KEY).props.selected, true);
    let spec = h.popover.toggles[h.popover.toggles.length - 1];
    // A shortcut never anchors to the sidebar edge: with no visibility query for the navigation
    // sidebar, a last-draw flag could be stale, so it always uses the always-drawn overlay.
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(spec.triggerKey, undefined);
    assert.equal(spec.side, "bottom");
    // The sidebar keeps its reply-card room on the list's right, so the popover's top-left is its
    // anchor's, not its top-right: align start.
    assert.equal(spec.align, "start");
    const openBuilds = h.view.builds.length;

    // An outside click: same host-owned state change, again with no plugin Close or Toggle.
    const sideToggles = h.popover.toggles.length;
    const sideCloses = h.popover.closes;
    h.popover.hostDismiss("outside");
    assert.deepEqual(h.popover.dismissals, ["outside"]);
    assert.equal(h.popover.closes, sideCloses, "the plugin did not close the popover");
    assert.equal(h.popover.toggles.length, sideToggles, "the plugin did not toggle the popover");
    h.task.releaseWait();
    await tick();
    await tick();

    const redraws = h.calls.filter(function (c) { return c.kind === "refresh" && c.what === "slot"; });
    assert.deepEqual(redraws.map(function (c) { return c.id; }), ["sidebar-trigger"], "only the drawn placement redraws");
    assert.equal(h.view.builds.length, openBuilds + 1);
    assert.equal(button(h.rendered["sidebar-trigger"], SIDEBAR_KEY).props.selected, false);

    // Hidden: the shortcut still opens from its anchor, and there is no drawn pill to refresh.
    h.stores.buttonHidden.Set(true);
    await tick();
    await tick();
    const before = h.calls.filter(function (c) { return c.kind === "refresh"; }).length;
    command.run();
    await tick();
    assert.equal(h.popover.open, true);
    spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(spec.triggerKey, undefined);
    const hiddenToggles = h.popover.toggles.length;
    const hiddenCloses = h.popover.closes;
    h.popover.hostDismiss("escape");
    assert.deepEqual(h.popover.dismissals, ["outside", "escape"]);
    assert.equal(h.popover.closes, hiddenCloses, "the plugin did not close the popover");
    assert.equal(h.popover.toggles.length, hiddenToggles, "the plugin did not toggle the popover");
    h.task.releaseWait();
    await tick();
    await tick();
    assert.equal(h.calls.filter(function (c) { return c.kind === "refresh"; }).length, before, "no visible placement, no redraw");
});

// A press can only come from the button that is mounted, so it anchors to the header slot's
// trailing edge. A shortcut has no such proof and the contract exposes no navigation-sidebar
// visibility query, so it always uses the always-drawn overlay anchor.
test("a sidebar press anchors to the header slot edge, its top level with the button", async function () {
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar" });
    const tree = renderSlot(h, "sidebar-trigger", {});

    button(tree, SIDEBAR_KEY).props.onPress();
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.id, "inbox");
    assert.equal(spec.anchorKey, "inbox-pill-sidebar-edge");
    assert.equal(spec.triggerKey, SIDEBAR_KEY, "a press returns focus to its own button");
    assert.equal(spec.side, "right");
    assert.equal(spec.align, "start");
    assert.equal(spec.gap, 6);

    // The open state follows the host, and closing it clears the pill.
    await tick();
    assert.equal(button(renderSlot(h, "sidebar-trigger", {}), SIDEBAR_KEY).props.selected, true);
    h.popover.Close();
    assert.equal(button(renderSlot(h, "sidebar-trigger", {}), SIDEBAR_KEY).props.selected, false);
});

test("a sidebar shortcut always uses the always-drawn overlay anchor", async function () {
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar" });
    // The button is drawn: a last-draw flag would say "anchor to it", but that flag can be stale
    // after a collapse, so the shortcut does not consult it.
    renderSlot(h, "sidebar-trigger", {});
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(spec.triggerKey, undefined);
    assert.equal(spec.side, "bottom");
    assert.equal(spec.align, "start");
});

test("a sidebar drawn then unmounted without a re-render still opens the shortcut safely", async function () {
    // The case a last-render flag got wrong: the host unmounts the slot on collapse without
    // calling render again. Nothing in the plugin records that, so the shortcut must not depend
    // on a drawn flag; it names the always-drawn anchor, which stays mounted in the overlay.
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar" });
    renderSlot(h, "sidebar-trigger", {});

    // The sidebar goes away with no render call: no collapse hook, no Refresh, no signal.
    await tick();
    await tick();

    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    assert.equal(h.popover.open, true);
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor", "never names an unmounted slot key");
    assert.equal(spec.side, "bottom");

    // The overlay anchor really is still drawn with the button gone.
    const overlay = renderSlot(h, "trigger");
    assert.ok(byKey(overlay, "inbox-pill-shortcut-anchor"));

    // And a later press still works from the edge, since only a mounted button can press.
    h.popover.Close();
    const tree = renderSlot(h, "sidebar-trigger", {});
    button(tree, SIDEBAR_KEY).props.onPress();
    const after = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(after.anchorKey, "inbox-pill-sidebar-edge");
    assert.equal(after.triggerKey, SIDEBAR_KEY);
});

test("the sidebar's edge anchor sits on the button's trailing edge, not inside the button", async function () {
    // The row is exactly the button's 32 pt: a full-width row claimed the whole shared
    // sidebar-header group and pushed the next contribution under the app's own toggle. The
    // anchor is an empty 1 pt box pinned to that row's trailing edge, taking no layout room.
    const h = await booted({ sessions: sessionsFor(1, 0), position: "sidebar" });
    const tree = renderSlot(h, "sidebar-trigger", {});

    const edge = byKey(tree, "inbox-pill-sidebar-edge");
    assert.ok(edge, "the edge anchor is drawn in the sidebar header");
    assert.equal(edge.kind, "box");
    assert.equal(edge.props.w, 1, "a point, not a region");
    assert.equal(edge.props.h, 28, "as tall as the button, so align start is its top row");
    assert.equal(edge.props.pin.right, 0, "pinned to the slot's trailing edge");
    assert.equal(edge.props.pin.top, 0);
    assert.equal(edge.props.pin.left, undefined, "pinned to one edge, not stretched");
    assert.deepEqual(edge.children, [], "an empty box, with nothing to press");

    // The button keeps its own fixed box and stays the only Tab stop and press target.
    const head = button(tree, SIDEBAR_KEY);
    assert.ok(head);
    assert.equal(head.props.w, 32);
    assert.equal(head.props.h, 28);
    assert.equal(byKey(tree, "inbox-pill-sidebar-edge") === head, false);
    const focusables = all(tree).filter(function (n) { return n.props && n.props.focusable === true; });
    assert.equal(focusables.length, 0, "the edge anchor adds no Tab stop");
    const controls = all(tree).filter(function (n) { return n.props && n.props.role === "button"; });
    assert.equal(controls.length, 1, "the edge anchor is not a second button");

    // The header placement gains no such anchor: its popover still opens below its own button.
    h.stores.buttonPosition.Set("header");
    await tick();
    await tick();
    const header = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(byKey(header, "inbox-pill-sidebar-edge"), undefined);
    assert.ok(button(header, HEADER_KEY));
});

test("moving the placement away keeps the shortcut safe and the press off the edge", async function () {
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar" });
    renderSlot(h, "sidebar-trigger", {});
    const command = h.commands.find(function (c) { return c.id === "toggle"; });

    // The placement moved to the header. No sidebar slot is drawn, so nothing names its edge.
    h.stores.buttonPosition.Set("header");
    await tick();
    await tick();
    command.run();
    await tick();
    const moved = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(moved.anchorKey, "inbox-pill-shortcut-anchor", "the shortcut never names the sidebar edge");
    assert.equal(moved.side, "bottom");

    // The sidebar button is not drawn at this placement, so there is nothing to press there; the
    // header button opens below itself as before.
    h.popover.Close();
    const header = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(header, HEADER_KEY).props.role, "button");
    button(header, HEADER_KEY).props.onPress();
    const press = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(press.anchorKey, HEADER_KEY);
    assert.equal(press.side, "bottom");
});

test("the header and titlebar placements keep their own anchoring and sizing", async function () {
    // The sidebar fix must not reach the other placements.
    const h = await booted({ sessions: sessionsFor(1, 0), position: "header" });
    let tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    button(tree, HEADER_KEY).props.onPress();
    let spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, HEADER_KEY);
    assert.equal(spec.triggerKey, HEADER_KEY);
    assert.equal(spec.side, "bottom");
    assert.equal(spec.align, "end");
    assert.equal(spec.gap, 6);

    // The titlebar placement still names Rune's own item, which the host moves with the layout.
    h.popover.Close();
    h.stores.buttonPosition.Set("rune");
    await tick();
    await tick();
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "plugin-titlebar-inbox-pill.inbox");
    assert.equal(spec.triggerKey, "plugin-titlebar-inbox-pill.inbox");
    assert.equal(spec.side, "bottom");
    assert.equal(spec.align, "end");
});

test("the badge adds no focusable control and the button keeps the press target", async function () {
    const h = await booted({ sessions: sessionsFor(6, 0), position: "header" });
    const tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    const head = button(tree, HEADER_KEY);

    const focusables = all(head).filter(function (n) { return n !== head && n.props && n.props.focusable === true; });
    assert.equal(focusables.length, 0, "the button stays the only Tab stop");
    const controls = all(head).filter(function (n) { return n.props && n.props.role === "button"; });
    assert.equal(controls.length, 1, "the badge is not a second button");

    const tag = badge(tree, HEADER_KEY);
    assert.ok(tag, "the count's badge is drawn, so its own props are the ones checked");
    for (const n of all(tag)) {
        assert.equal(n.props && n.props.onPress, undefined, "the badge runs nothing on its own");
        assert.notEqual(n.props && n.props.role, "button");
        assert.notEqual(n.props && n.props.focusable, true);
    }
    const presses = h.popover.toggles.length;
    head.props.onPress();
    assert.equal(h.popover.toggles.length, presses + 1);
});

// ---------------------------------------------------------------------------------------------
// Rune's own titlebar item

test("Rune's native titlebar item is untouched and claims no open state", async function () {
    const h = await booted({ sessions: sessionsFor(4, 1), position: "rune" });
    assert.equal(h.titlebar.length, 1);
    const spec = h.titlebar[0];
    assert.equal(spec.id, "inbox");

    const reads = h.popover.reads.length;
    const shown = spec.show();
    assert.deepEqual(Object.keys(shown).sort(), ["icon", "label", "title"]);
    assert.equal(shown.icon, "inbox");
    assert.equal(shown.label, "4");
    assert.equal(shown.title, "Inbox: 4 to catch up, 1 working");
    assert.equal(h.popover.reads.length, reads, "the native item does not read the popover's state");

    // Its press still runs the shared toggle.
    const toggles = h.popover.toggles.length;
    spec.run();
    assert.equal(h.popover.toggles.length, toggles + 1);
});

test("Rune's native titlebar item names the collapsed icon Inbox when nothing needs attention", async function () {
    const h = await booted({ sessions: sessionsFor(0, 2), position: "rune" });
    assert.equal(h.titlebar.length, 1);
    const spec = h.titlebar[0];

    const shown = spec.show();
    assert.deepEqual(Object.keys(shown).sort(), ["icon", "label", "title"]);
    assert.equal(shown.icon, "inbox", "the host still owns the collapsed icon");
    assert.equal(shown.label, "Inbox", "the empty label is the localized Inbox name");
    assert.equal(shown.title, "Inbox: 0 to catch up, 2 working");
});

// ---------------------------------------------------------------------------------------------
// The sidebar's lone glyph

// The fixed 32 pt sidebar button has one centred place for a lone 16 pt glyph: equal empty margin
// on both sides. (32 - 16) / 2 = 8, so the ink spans 8..24 rather than starting at 1.
function assertSidebarLoneGlyph(tree) {
    const head = button(tree, SIDEBAR_KEY);
    assert.ok(head, "the sidebar button is drawn");
    assert.equal(head.props.w, 32);
    assert.equal(head.props.h, 28);
    // No count: the glyph is the button's only child.
    assert.equal(badge(tree, SIDEBAR_KEY), undefined, "zero draws no count");
    assert.equal(head.children.length, 1, "only the glyph remains");
    const glyph = head.children[0];
    assert.equal(glyph.kind, "box");
    assert.equal(glyph.props.w, 16);
    assert.equal(glyph.props.h, 16);
    assert.equal(glyph.props.center, true);
    // Vertically and horizontally centred: identical margins on each axis.
    assert.equal(glyph.props.pin.top, 6);
    assert.equal(glyph.props.pin.left, 8);
    const leftGap = glyph.props.pin.left;
    const rightGap = head.props.w - glyph.props.pin.left - glyph.props.w;
    assert.equal(leftGap, rightGap, "equal empty margin on both sides, not a 1 pt inset");
    assert.equal(glyph.props.pin.top, head.props.h - glyph.props.pin.top - glyph.props.h);
    const icon = glyph.children[0];
    assert.equal(icon.kind, "icon");
    assert.equal(icon.props.name, "inbox");
    assert.equal(icon.props.size, 16);
}

test("at zero the sidebar glyph is centred in its fixed button, open or closed", async function () {
    const h = await booted({ sessions: sessionsFor(0, 0), position: "sidebar" });

    // Closed, empty: the plain button. The glyph is centred, not pinned 1 pt from the left.
    h.popover.open = false;
    let tree = renderSlot(h, "sidebar-trigger", {});
    assert.equal(button(tree, SIDEBAR_KEY).props.selected, false);
    assert.equal(glyphIcon(tree, SIDEBAR_KEY).props.color, "icon-weak");
    assertSidebarLoneGlyph(tree);

    // Open, empty: the selected surface fills the whole fixed button, so the same centre must hold
    // or the glyph reads as left-aligned inside the highlight.
    h.popover.open = true;
    tree = renderSlot(h, "sidebar-trigger", {});
    assert.equal(button(tree, SIDEBAR_KEY).props.selected, true);
    assert.equal(glyphIcon(tree, SIDEBAR_KEY).props.color, "accent");
    assertSidebarLoneGlyph(tree);

    // Close again: the centre survives the round trip, so nothing sticks to the open placement.
    h.popover.open = false;
    assertSidebarLoneGlyph(renderSlot(h, "sidebar-trigger", {}));
});

test("the sidebar keeps the count's left inset whenever a count is drawn, so the pair still fits", async function () {
    // The centred pin is only for the empty state: a count keeps the abutment the badge was built
    // for, in both open states.
    const h = await booted({ sessions: sessionsFor(3, 2), position: "sidebar" });
    for (const open of [false, true]) {
        h.popover.open = open;
        const tree = renderSlot(h, "sidebar-trigger", {});
        const head = button(tree, SIDEBAR_KEY);
        const glyph = head.children[0];
        const tag = badge(tree, SIDEBAR_KEY);
        assert.ok(tag, "a count still draws its badge");
        assert.equal(glyph.props.pin.left, 1, "with a count the sidebar glyph keeps its 1 pt inset");
        assert.equal(glyph.props.pin.top, 6);
        assert.equal(head.children.length, 2);
        // Glyph 1..17, tag 17..30 of 32: they abut without overlap and the tag stays inside.
        const glyphRight = glyph.props.pin.left + glyph.props.w;
        const tagLeft = head.props.w - tag.props.pin.right - tag.props.w;
        assert.ok(tagLeft >= glyphRight, "the count starts at or after the glyph's box");
        assert.ok(tag.props.pin.top >= 0 && tag.props.pin.top + tag.props.h <= 28);
    }
});

test("the session header keeps its original 1 pt glyph inset in empty, compact and counted states", async function () {
    // The sidebar fix must not reach the header: this pins the header exactly as it was before.
    const h = await booted({ sessions: sessionsFor(0, 0), position: "header" });
    for (const open of [false, true]) {
        h.popover.open = open;
        for (const compact of [false, true]) {
            const tree = renderSlot(h, "header-trigger", { sessionId: "ses_a", compact: compact });
            const head = button(tree, HEADER_KEY);
            assert.equal(head.props.w, 32);
            assert.equal(head.props.h, 28);
            assert.equal(head.children.length, 1, "no count still draws only the glyph");
            const glyph = head.children[0];
            assert.equal(glyph.props.pin.left, 1, "the header keeps its 1 pt inset");
            assert.equal(glyph.props.pin.top, 6);
        }
    }
    // With a count the header is untouched too: glyph 1..17 then tag 17..30.
    setSessions(h, 3, 2);
    await tick();
    await tick();
    const counted = renderSlot(h, "header-trigger", { sessionId: "ses_a", compact: false });
    const head = button(counted, HEADER_KEY);
    assert.equal(head.children[0].props.pin.left, 1);
    assert.equal(badge(counted, HEADER_KEY).props.pin.right, 2);
    assert.equal(head.children.length, 2);
});

// Let deferred reads and event handlers finish.
async function settle(h) {
    await tick();
    await tick();
    await tick();
}

// ---------------------------------------------------------------------------------------------
// Archived sessions: family aggregation, pending owners, and live archive events

function modelSession(id, over) {
    return Object.assign({
        id: id,
        serverId: "local",
        status: "idle",
        busy: false,
        created: NOW - 200000,
        updated: NOW - 100000,
        title: "Session " + id,
        directory: "/work/alpha",
        location: { directory: "/work/alpha" },
    }, over || {});
}

function liveOf(ids, over) {
    const map = Object.create(null);
    for (const id of ids) {
        map[id] = true;
    }
    return Object.assign({
        ids: map,
        at: NOW,
        complete: true,
        cutoff: NOW - 100000,
        archived: Object.create(null),
        unarchived: Object.create(null),
    }, over || {});
}

function extraOf(live) {
    const extra = model.emptyExtra();
    extra.live = live;
    return extra;
}

function idsOf(entries) {
    return entries.map(function (e) { return e.session.id; });
}

test("an archived child's busy or blocked state no longer reaches its live root", function () {
    const root = modelSession("root", { status: "idle", updated: NOW - 100000 });
    const busyChild = modelSession("busy", { parentId: "root", status: "busy", busy: true, updated: NOW - 90000 });
    const blockedChild = modelSession("blocked", { parentId: "root", status: "waiting-permission", updated: NOW - 80000 });
    const sec = model.sections([root, busyChild, blockedChild], extraOf(liveOf(["root"])));
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(sec.working, []);
    assert.deepEqual(idsOf(sec.recent), ["root"]);
});

test("a live descendant under an archived ancestor is excluded from its family", function () {
    const root = modelSession("root", { status: "idle" });
    const mid = modelSession("mid", { parentId: "root", status: "idle" });
    const leaf = modelSession("leaf", { parentId: "mid", status: "waiting-permission" });
    const sec = model.sections([root, mid, leaf], extraOf(liveOf(["root", "leaf"])));
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(idsOf(sec.recent), ["root"]);
});

test("an archived root hides its whole family even when a child is still live", function () {
    const root = modelSession("root", { status: "idle" });
    const child = modelSession("child", { parentId: "root", status: "busy", busy: true });
    const sec = model.sections([root, child], extraOf(liveOf(["child"])));
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(sec.working, []);
    assert.deepEqual(sec.recent, []);
});

test("archive and unarchive overrides beat stale reads, recent grace and partial lists", function () {
    const fresh = modelSession("fresh", { created: NOW - 1000, updated: NOW - 500 });
    const old = modelSession("old", { created: NOW - 500000, updated: NOW - 400000 });

    // A complete read omits fresh, but it is inside the 5s clock slack: only the override hides it.
    let live = liveOf([], { archived: Object.assign(Object.create(null), { fresh: true }) });
    assert.deepEqual(model.sections([fresh], extraOf(live)).recent, []);

    // A partial read's cutoff is above old.updated: only the override hides it.
    live = liveOf([], { complete: false, cutoff: NOW - 300000, archived: Object.assign(Object.create(null), { old: true }) });
    assert.deepEqual(model.sections([old], extraOf(live)).recent, []);

    // A stale read still lists old, but the restore event shows it.
    live = liveOf(["old"], { unarchived: Object.assign(Object.create(null), { old: true }) });
    assert.deepEqual(idsOf(model.sections([old], extraOf(live)).recent), ["old"]);

    // A stale read still lists old, but the archive event hides it.
    live = liveOf(["old"], { archived: Object.assign(Object.create(null), { old: true }) });
    assert.deepEqual(model.sections([old], extraOf(live)).recent, []);
});

test("local archive state never hides a remote session with the same id", function () {
    const local = modelSession("same", { status: "waiting-permission" });
    const remote = modelSession("same", { serverId: "remote", status: "waiting-permission" });
    const live = liveOf([], { archived: Object.assign(Object.create(null), { same: true }) });
    const sec = model.sections([local, remote], extraOf(live));
    assert.deepEqual(sec.needs.map(function (e) { return e.session.serverId; }), ["remote"]);
});

function fire(h, name, event) {
    for (const fn of h.events[name] || []) {
        fn(event);
    }
}

function liveReads(h) {
    return h.requests.filter(function (r) {
        return r.method === "GET" && r.path.indexOf("local:/api/session?") === 0;
    }).length;
}

function sectionsOf(h) {
    recorded.envs.length = 0;
    const spec = h.popovers.find(function (p) { return p.id === "inbox"; });
    const fakeView = {
        Memo: function (_key, _version, build) { return build(); },
        Handler: function (fn) { return fn; },
        key: function () { return "k"; },
    };
    spec.render(fakeView, {});
    assert.ok(recorded.envs.length > 0, "the popover rendered its sections");
    return recorded.envs[recorded.envs.length - 1].sections;
}

function liveRespond(live, over) {
    const answers = over || {};
    return function (method, path) {
        if (method === "GET" && path.indexOf("local:/api/session?") === 0) {
            return { ok: true, status: 200, json: { data: live } };
        }
        if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
            return { ok: true, status: 200, json: { data: answers.permissions || [] } };
        }
        if (method === "GET" && path.indexOf("local:/api/form") === 0) {
            return { ok: true, status: 200, json: { data: answers.forms || [] } };
        }
        return { ok: false, status: 500, json: null };
    };
}

function deferred() {
    let resolve;
    const promise = new Promise(function (r) { resolve = r; });
    return { promise: promise, resolve: resolve };
}

test("pending permissions and forms for archived owners are skipped before claiming a live root", async function () {
    const rootA = modelSession("root_a", { status: "idle" });
    const liveChildA = modelSession("live_a", { parentId: "root_a", status: "idle" });
    const archChildA = modelSession("arch_a", { parentId: "root_a", status: "idle" });
    const rootB = modelSession("root_b", { status: "idle" });
    const liveChildB = modelSession("live_b", { parentId: "root_b", status: "idle" });
    const archChildB = modelSession("arch_b", { parentId: "root_b", status: "idle" });
    const h = await booted({
        sessions: [rootA, liveChildA, archChildA, rootB, liveChildB, archChildB],
        position: "header",
        respond: liveRespond([rootA, liveChildA, rootB, liveChildB], {
            permissions: [
                { id: "perm_arch", sessionID: "arch_a", action: "write", resources: ["a"] },
                { id: "perm_live", sessionID: "live_a", action: "read", resources: ["b"] },
            ],
            forms: [
                { id: "form_arch", sessionID: "arch_b", title: "Archived form", fields: [{ key: "q", type: "text" }] },
                { id: "form_live", sessionID: "live_b", title: "Live form", fields: [{ key: "q", type: "text" }] },
            ],
        }),
    });
    await settle(h);
    const sec = sectionsOf(h);
    const byRoot = Object.create(null);
    for (const e of sec.needs) {
        byRoot[e.session.id] = e.blocked && e.blocked.id;
    }
    assert.equal(byRoot.root_a, "perm_live");
    assert.equal(byRoot.root_b, "form_live");
});

test("a pending request for an owner the read cannot classify is preserved on its root", async function () {
    const root = modelSession("root", { status: "idle" });
    const recent = modelSession("recent", { parentId: "root", status: "idle", created: NOW - 1000, updated: NOW - 500 });
    const h = await booted({
        sessions: [root, recent],
        position: "header",
        respond: liveRespond([root], {
            permissions: [{ id: "perm_recent", sessionID: "recent", action: "read", resources: ["b"] }],
        }),
    });
    await settle(h);
    const sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1);
    assert.equal(sec.needs[0].session.id, "root");
    assert.equal(sec.needs[0].blocked.id, "perm_recent");
});

test("session.unarchived restores immediately and survives a stale read", async function () {
    const s = session("ses_a", "waiting-permission");
    s.created = NOW - 100000;
    s.updated = NOW - 50000;
    const h = await booted({
        sessions: [s],
        position: "header",
        respond: liveRespond([]),
    });
    await settle(h);
    const label = function () {
        return button(renderSlot(h, "header-trigger", { sessionId: "ses_a" }), HEADER_KEY).props.label;
    };
    assert.equal(label(), "Inbox: 0 to catch up, 0 working");

    // A read that started before the restore event will answer with the stale archived list.
    const stale = deferred();
    let held = false;
    h.respond = function (method, path) {
        if (method === "GET" && path.indexOf("local:/api/session?") === 0 && !held) {
            held = true;
            return stale.promise;
        }
        return liveRespond([])(method, path);
    };
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: {} });
    await tick();
    assert.equal(held, true, "the stale read is in flight");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "ses_a" } });
    assert.equal(label(), "Inbox: 1 to catch up, 0 working", "restored before the read answers");

    stale.resolve({ ok: true, status: 200, json: { data: [] } });
    await settle(h);
    assert.equal(label(), "Inbox: 1 to catch up, 0 working", "restored through the stale read");
});

test("session.archived hides immediately through stale reads, recent grace and a partial list", async function () {
    const staleSession = session("ses_stale", "waiting-permission");
    staleSession.created = NOW - 100000;
    staleSession.updated = NOW - 50000;
    const h = await booted({
        sessions: [staleSession],
        position: "header",
        respond: liveRespond([staleSession]),
    });
    await settle(h);
    const label = function () {
        return button(renderSlot(h, "header-trigger", { sessionId: "ses_stale" }), HEADER_KEY).props.label;
    };
    assert.equal(label(), "Inbox: 1 to catch up, 0 working");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "ses_stale" } });
    assert.equal(label(), "Inbox: 0 to catch up, 0 working", "hidden before the read answers");
    await settle(h);
    assert.equal(label(), "Inbox: 0 to catch up, 0 working", "hidden through the stale read");

    // A new session inside the read's clock slack and an old session below a partial page's cutoff
    // would both look live without the event's explicit archive state. 500 rows make the read
    // partial; their oldest updated time is the cutoff, above old.updated.
    const fresh = session("ses_fresh", "waiting-permission");
    fresh.created = NOW - 1000;
    fresh.updated = NOW - 500;
    const old = session("ses_old", "waiting-permission");
    old.created = NOW - 500000;
    old.updated = NOW - 400000;
    const fillers = [];
    for (let i = 0; i < 500; i++) {
        fillers.push({ id: "filler_" + i, parentID: null, time: { created: NOW - 600000, updated: NOW - 300000 } });
    }
    const h2 = await booted({
        sessions: [fresh, old],
        position: "header",
        respond: liveRespond(fillers),
    });
    await settle(h2);
    const label2 = function () {
        return button(renderSlot(h2, "header-trigger", { sessionId: "ses_fresh" }), HEADER_KEY).props.label;
    };
    // fresh is inside the 5s grace and old is below the partial cutoff: both show before the event.
    assert.equal(label2(), "Inbox: 2 to catch up, 0 working");
    fire(h2, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "ses_fresh" } });
    fire(h2, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "ses_old" } });
    assert.equal(label2(), "Inbox: 0 to catch up, 0 working");
    await settle(h2);
    assert.equal(label2(), "Inbox: 0 to catch up, 0 working");
});

test("only exact local archive events change state and never leak across servers", async function () {
    const local = session("ses_same", "waiting-permission");
    local.created = NOW - 100000;
    local.updated = NOW - 50000;
    const remote = session("ses_same", "waiting-permission");
    remote.serverId = "remote";
    remote.created = NOW - 100000;
    remote.updated = NOW - 50000;
    const h = await booted({
        sessions: [local, remote],
        position: "header",
        respond: liveRespond([local]),
    });
    await settle(h);
    const label = function () {
        return button(renderSlot(h, "header-trigger", { sessionId: "ses_same" }), HEADER_KEY).props.label;
    };
    assert.equal(label(), "Inbox: 2 to catch up, 0 working");

    const readsBefore = liveReads(h);
    const invalid = [
        { type: "session.archived.extra", serverId: "local", data: { sessionID: "ses_same" } },
        { type: "session.archivedx", serverId: "local", data: { sessionID: "ses_same" } },
        { type: "session.unarchived.extra", serverId: "local", data: { sessionID: "ses_same" } },
        { type: "session.archived", serverId: "remote", data: { sessionID: "ses_same" } },
        { type: "session.archived", serverId: undefined, data: { sessionID: "ses_same" } },
        { type: "session.archived", serverId: "local", data: { sessionID: "" } },
        { type: "session.archived", serverId: "local", data: { sessionID: 7 } },
        { type: "session.archived", serverId: "local", data: null },
        { type: "session.archived", serverId: "local" },
        null,
    ];
    for (const event of invalid) {
        fire(h, "session.archived", event);
        fire(h, "session.unarchived", event);
    }
    await settle(h);
    assert.equal(label(), "Inbox: 2 to catch up, 0 working");
    assert.equal(liveReads(h), readsBefore, "invalid events do not trigger a read");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "ses_same" } });
    assert.equal(label(), "Inbox: 1 to catch up, 0 working", "the local session hides, the remote one stays");
    await settle(h);
    assert.equal(label(), "Inbox: 1 to catch up, 0 working", "a stale local read does not bring it back");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "ses_same" } });
    assert.equal(label(), "Inbox: 2 to catch up, 0 working");
    fire(h, "session.archived", { type: "session.archived", serverId: "remote", data: { sessionID: "ses_same" } });
    assert.equal(label(), "Inbox: 2 to catch up, 0 working", "a remote archive event never hides the local session");
});

// ---------------------------------------------------------------------------------------------
// Cycle 1 review regressions: pending owner chains, stale pending publishes, and reconciliation

test("a pending request under an archived intermediate never claims its live root, even when Get returns a remote collision", async function () {
    const root = modelSession("root", { status: "idle" });
    const mid = modelSession("mid", { parentId: "root", status: "idle" });
    const leaf = modelSession("leaf", { parentId: "mid", status: "idle" });
    const h = await booted({
        sessions: [root, mid, leaf],
        position: "header",
        get: function (id) {
            if (id === "mid" || id === "leaf") {
                return { id: id, serverId: "remote", parentId: null };
            }
            return undefined;
        },
        respond: liveRespond([root, leaf], {
            permissions: [{ id: "perm_leaf", sessionID: "leaf", action: "write", resources: ["a"] }],
        }),
    });
    await settle(h);
    const sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(idsOf(sec.recent), ["root"]);
});

test("archiving an intermediate drops its already published descendant pending request at once", async function () {
    const root = modelSession("root", { status: "idle" });
    const mid = modelSession("mid", { parentId: "root", status: "idle" });
    const leaf = modelSession("leaf", { parentId: "mid", status: "idle" });
    const h = await booted({
        sessions: [root, mid, leaf],
        position: "header",
        respond: liveRespond([root, mid, leaf], {
            permissions: [{ id: "perm_leaf", sessionID: "leaf", action: "write", resources: ["a"] }],
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1);
    assert.equal(sec.needs[0].blocked.id, "perm_leaf");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "mid" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(idsOf(sec.recent), ["root"]);
});

test("an archive event while forms are deferred cannot republish a permission collected before it", async function () {
    const root = modelSession("root", { status: "idle" });
    const child = modelSession("child", { parentId: "root", status: "idle" });
    const forms = deferred();
    let formsAsked = false;
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: function (method, path) {
            if (method === "GET" && path.indexOf("local:/api/session?") === 0) {
                return { ok: true, status: 200, json: { data: [root, child] } };
            }
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                return { ok: true, status: 200, json: { data: [{ id: "perm_child", sessionID: "child", action: "write", resources: ["a"] }] } };
            }
            if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                formsAsked = true;
                return forms.promise;
            }
            return { ok: false, status: 500, json: null };
        },
    });
    await settle(h);
    assert.equal(formsAsked, true, "the read is waiting on forms after collecting the permission");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "child" } });
    forms.resolve({ ok: true, status: 200, json: { data: [] } });
    // Let the deferred read finish before its event-triggered follow-up read can run.
    for (let i = 0; i < 8; i++) {
        await Promise.resolve();
    }
    assert.deepEqual(sectionsOf(h).needs, []);
});

test("a missed restore reconciles after the first contradictory authoritative read", async function () {
    const s = session("ses_a", "waiting-permission");
    s.created = NOW - 100000;
    s.updated = NOW - 50000;
    const h = await booted({
        sessions: [s],
        position: "header",
        respond: liveRespond([s]),
    });
    await settle(h);
    const label = function () {
        return button(renderSlot(h, "header-trigger", { sessionId: "ses_a" }), HEADER_KEY).props.label;
    };
    assert.equal(label(), "Inbox: 1 to catch up, 0 working");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "ses_a" } });
    assert.equal(label(), "Inbox: 0 to catch up, 0 working");

    // The first authoritative read lists it again: grace keeps the override.
    await settle(h);
    assert.equal(label(), "Inbox: 0 to catch up, 0 working");

    // The next authoritative read still lists it: reconcile the missed restore.
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: {} });
    await settle(h);
    assert.equal(label(), "Inbox: 1 to catch up, 0 working");
});

test("restore then delete hides at once, and partial omission is not proof of deletion", async function () {
    const s = session("ses_a", "waiting-permission");
    s.created = NOW - 100000;
    s.updated = NOW - 50000;
    const h = await booted({
        sessions: [s],
        position: "header",
        respond: liveRespond([]),
    });
    await settle(h);
    const label = function () {
        return button(renderSlot(h, "header-trigger", { sessionId: "ses_a" }), HEADER_KEY).props.label;
    };
    assert.equal(label(), "Inbox: 0 to catch up, 0 working");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "ses_a" } });
    assert.equal(label(), "Inbox: 1 to catch up, 0 working");

    const fillers = [];
    for (let i = 0; i < 500; i++) {
        fillers.push({ id: "filler_" + i, parentID: null, time: { created: NOW - 600000, updated: NOW - 300000 } });
    }
    h.respond = liveRespond(fillers);
    for (let i = 0; i < 2; i++) {
        fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: {} });
        await settle(h);
        assert.equal(label(), "Inbox: 1 to catch up, 0 working", "a partial omission does not reconcile the restore");
    }

    fire(h, "session.deleted", { type: "session.deleted", serverId: "local", data: { sessionID: "ses_a" } });
    assert.equal(label(), "Inbox: 0 to catch up, 0 working");
    await settle(h);
    assert.equal(label(), "Inbox: 0 to catch up, 0 working");
});

// ---------------------------------------------------------------------------------------------
// Cycle 2 review regression: server-only ancestry in the published pending snapshot

test("archiving an app-unheld intermediate drops its published descendant request at once", async function () {
    const root = session("root", "idle");
    root.created = NOW - 200000;
    root.updated = NOW - 100000;
    // Only the root is held by the app; mid and leaf exist only in the server's live page.
    const mid = { id: "mid", parentID: "root", time: { created: NOW - 190000, updated: NOW - 90000 }, location: { directory: "/work/alpha" } };
    const leaf = { id: "leaf", parentID: "mid", time: { created: NOW - 180000, updated: NOW - 80000 }, location: { directory: "/work/alpha" } };
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root, mid, leaf], {
            permissions: [{ id: "perm_leaf", sessionID: "leaf", action: "write", resources: ["a"] }],
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1);
    assert.equal(sec.needs[0].session.id, "root");
    assert.equal(sec.needs[0].blocked.id, "perm_leaf");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "mid" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
});

// ---------------------------------------------------------------------------------------------
// Cycle 3 review regressions: 32-edge cap checks the endpoint and pending roots fail closed

function modelChain(edges, rootArchived) {
    const list = [];
    for (let i = 0; i <= edges; i++) {
        list.push(modelSession("n" + i, {
            parentId: i === edges ? undefined : "n" + (i + 1),
            status: i === 0 ? "waiting-permission" : "idle",
        }));
    }
    const ids = [];
    for (let i = 0; i <= edges; i++) {
        if (!(rootArchived && i === edges)) {
            ids.push("n" + i);
        }
    }
    return { list: list, live: liveOf(ids) };
}

test("goneChain checks the endpoint across 31, 32 and 33 edge chains", function () {
    for (const edges of [31, 32]) {
        const liveChain = modelChain(edges, false);
        const liveSec = model.sections(liveChain.list, extraOf(liveChain.live));
        assert.deepEqual(idsOf(liveSec.needs), ["n" + edges], "live root at " + edges + " edges");

        const archChain = modelChain(edges, true);
        const archSec = model.sections(archChain.list, extraOf(archChain.live));
        assert.deepEqual(archSec.needs, [], "archived root at " + edges + " edges");
        assert.deepEqual(archSec.working, []);
    }

    const live33 = modelChain(33, false);
    assert.deepEqual(model.sections(live33.list, extraOf(live33.live)).needs, [], "33-edge chain is beyond the cap");
    const arch33 = modelChain(33, true);
    assert.deepEqual(model.sections(arch33.list, extraOf(arch33.live)).needs, []);
});

test("a cyclic model family is never listed", function () {
    const a = modelSession("cy_a", { parentId: "cy_b", status: "waiting-permission" });
    const b = modelSession("cy_b", { parentId: "cy_a", status: "idle" });
    const sec = model.sections([a, b], extraOf(liveOf(["cy_a", "cy_b"])));
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(sec.working, []);
    assert.deepEqual(sec.recent, []);
});

function serverNode(id, parentID, updated) {
    return {
        id: id,
        parentID: parentID,
        time: { created: NOW - 400000, updated: updated == null ? NOW - 100000 : updated },
        location: { directory: "/work/alpha" },
    };
}

function serverChain(edges, rootIncluded) {
    const nodes = [];
    for (let i = 0; i <= edges; i++) {
        const id = "n" + i;
        const parentID = i === edges ? null : "n" + (i + 1);
        if (!rootIncluded && i === edges) {
            continue;
        }
        nodes.push(serverNode(id, parentID));
    }
    return nodes;
}

function rootDirSession() {
    return modelSession("root_dir", { status: "idle", directory: "/work/alpha", location: { directory: "/work/alpha" } });
}

test("pending claims roots at 31 and 32 edges, rejects archived endpoints, 33 edges and cycles, and keeps missing parents", async function () {
    for (const edges of [31, 32]) {
        const root = modelSession("n" + edges, { status: "idle" });
        const live = [rootDirSession()].concat(serverChain(edges, true));
        const h = await booted({
            sessions: [rootDirSession(), root],
            position: "header",
            respond: liveRespond(live, {
                permissions: [{ id: "perm_leaf", sessionID: "n0", action: "write", resources: ["a"] }],
            }),
        });
        await settle(h);
        const sec = sectionsOf(h);
        assert.equal(sec.needs.length, 1, "live root at " + edges + " edges");
        assert.equal(sec.needs[0].session.id, "n" + edges);
        assert.equal(sec.needs[0].blocked.id, "perm_leaf");

        const archived = [rootDirSession()].concat(serverChain(edges, false));
        const h2 = await booted({
            sessions: [rootDirSession(), root],
            position: "header",
            respond: liveRespond(archived, {
                permissions: [{ id: "perm_leaf", sessionID: "n0", action: "write", resources: ["a"] }],
            }),
        });
        await settle(h2);
        assert.deepEqual(sectionsOf(h2).needs, [], "archived root at " + edges + " edges");
    }

    // 33 edges: rootOf must reject instead of claiming the intermediate n32 slot.
    const middleRoot = modelSession("n32", { status: "idle" });
    const h33 = await booted({
        sessions: [rootDirSession(), middleRoot],
        position: "header",
        respond: liveRespond([rootDirSession()].concat(serverChain(33, true)), {
            permissions: [{ id: "perm_leaf", sessionID: "n0", action: "write", resources: ["a"] }],
        }),
    });
    await settle(h33);
    assert.deepEqual(sectionsOf(h33).needs, [], "33-edge pending request is unresolved");

    // A cycle must reject instead of claiming a cycle node slot.
    const cycleRoot = modelSession("cy_a", { status: "idle" });
    const hCycle = await booted({
        sessions: [rootDirSession(), cycleRoot],
        position: "header",
        respond: liveRespond([
            rootDirSession(),
            serverNode("cy_a", "cy_b"),
            serverNode("cy_b", "cy_a"),
        ], {
            permissions: [{ id: "perm_cycle", sessionID: "cy_a", action: "write", resources: ["a"] }],
        }),
    });
    await settle(hCycle);
    assert.deepEqual(sectionsOf(hCycle).needs, [], "cyclic pending request is unresolved");

    // A session with no parent link still claims its own root slot, as before.
    const lonely = modelSession("lonely", { status: "idle" });
    const hMissing = await booted({
        sessions: [rootDirSession(), lonely],
        position: "header",
        respond: liveRespond([rootDirSession(), serverNode("lonely", null)], {
            permissions: [{ id: "perm_lonely", sessionID: "lonely", action: "write", resources: ["a"] }],
        }),
    });
    await settle(hMissing);
    const missingSec = sectionsOf(hMissing);
    assert.equal(missingSec.needs.length, 1);
    assert.equal(missingSec.needs[0].session.id, "lonely");
    assert.equal(missingSec.needs[0].blocked.id, "perm_lonely");
});

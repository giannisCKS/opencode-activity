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
const recorded = { envs: [], restore: null, archive: null };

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
        // The popover's own view is not rendered here; record the environment it is handed, while
        // sharing the view's keyboard identity and permission-review contract with the controller.
        const actualView = require(path.join(PLUGIN, "view.js"));
        return {
            render: function (_v, env) { recorded.envs.push(env); return null; },
            key: actualView.key,
            permissionNeedsReview: actualView.permissionNeedsReview,
            REVIEW_KEY: actualView.REVIEW_KEY,
        };
    }
    if (request === "@self/hover") {
        return require(path.join(PLUGIN, "hover.js"));
    }
    if (request === "@self/reply") {
        return require(path.join(PLUGIN, "reply.js"));
    }
    if (request === "@self/history-entry") {
        return function (_ctx, onRestored, onArchived) {
            recorded.restore = typeof onRestored === "function" ? onRestored : null;
            recorded.archive = typeof onArchived === "function" ? onArchived : null;
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

// Rune's window scripts get `task` as a host global. Each boot gets its own scheduler, so
// releasing one fixture's scheduled second cannot wake a loop parked by an older fixture.
function createTask() {
    const waits = [];
    const heldDelays = [];
    let holdWhen = null;
    return {
        waits: waits,
        heldDelays: heldDelays,
        // Opt-in: park matching task.delay callbacks so a test can let state change underneath them
        // before releasing the callback.
        holdDelays: function (predicate) {
            holdWhen = typeof predicate === "function" ? predicate : function () { return true; };
        },
        releaseDelays: function () {
            holdWhen = null;
            const parked = heldDelays.splice(0);
            for (const item of parked) {
                item.fn();
            }
        },
        defer: function (fn) { setImmediate(fn); return { cancel: function () {} }; },
        delay: function (seconds, fn) {
            if (holdWhen != null && holdWhen(seconds)) {
                heldDelays.push({ seconds: seconds, fn: fn });
                return { cancel: function () {} };
            }
            setImmediate(fn);
            return { cancel: function () {} };
        },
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

function connectListener(listeners, fn) {
    listeners.push(fn);
    return {
        Disconnect: function () {
            const at = listeners.indexOf(fn);
            if (at !== -1) {
                listeners.splice(at, 1);
            }
        },
    };
}

function signal() {
    let version = 0;
    const listeners = [];
    return {
        Fire: function () { version += 1; for (const fn of listeners.slice()) fn(); },
        Version: function () { return version; },
        Connect: function (fn) { return connectListener(listeners, fn); },
        Once: function (fn) { return connectListener(listeners, fn); },
    };
}

function connectionSignal() {
    const listeners = [];
    return {
        Connect: function (fn) { return connectListener(listeners, fn); },
        fire: function (connected) {
            for (const fn of listeners.slice()) {
                fn(connected);
            }
        },
        count: function () { return listeners.length; },
    };
}

function storeValue(initial) {
    let value = initial;
    const listeners = [];
    return {
        Get: function () { return value; },
        Set: function (v) { value = v; for (const fn of listeners.slice()) fn(v); },
        Changed: { Connect: function (fn) { return connectListener(listeners, fn); } },
    };
}

function editor() {
    let text = "";
    let focused = false;
    const listeners = { changed: [], keys: [], submitted: [], focus: [] };
    return {
        Text: function () { return text; },
        SetText: function (v) { text = v; for (const fn of listeners.changed) fn(v); },
        Version: function () { return text.length; },
        Focus: function () { focused = true; },
        Blur: function () { focused = false; },
        Focused: function () { return focused; },
        Changed: { Connect: function (fn) { return connectListener(listeners.changed, fn); } },
        Submitted: { Connect: function (fn) { return connectListener(listeners.submitted, fn); } },
        FocusChanged: { Connect: function (fn) { return connectListener(listeners.focus, fn); } },
        KeyPressed: { Connect: function (fn) { return connectListener(listeners.keys, fn); } },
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
        opened: [],
        editors: [],
        subscriptions: [],
        listCalls: [],
        toasts: [],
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
    const serverConnected = connectionSignal();
    h.fireConnected = function (connected) {
        serverConnected.fire(connected);
    };
    h.connectedListenerCount = function () {
        return serverConnected.count();
    };

    const popover = {
        open: o.open === true,
        // When set, only that popover id is open; null lets tests drive `open` generically.
        active: null,
        reads: [],
        toggles: [],
        closes: 0,
        dismissals: [],
        IsOpen: function (id) {
            // Where the read happened matters: inside the memo build it would only run when the
            // memo rebuilds, so the host could never see the dependency on a redraw.
            popover.reads.push({ id: id, building: h.view ? h.view.building : null });
            return popover.open && (popover.active == null || popover.active === id);
        },
        Toggle: function (spec) {
            popover.toggles.push(spec);
            popover.open = !popover.open;
            popover.active = popover.open ? spec.id : null;
        },
        Close: function () {
            popover.closes += 1;
            popover.open = false;
            popover.active = null;
        },
        // The host's own Escape or outside click: it changes the native state without calling
        // the plugin's Close or Toggle.
        hostDismiss: function (reason) {
            popover.dismissals.push(reason);
            popover.open = false;
            popover.active = null;
        },
    };
    h.popover = popover;

    const services = {
        Sessions: {
            List: function (args) {
                h.listCalls.push(args);
                return h.sessions;
            },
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
            Routed: function () { return typeof o.routed === "function" ? o.routed() : o.routed || null; },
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
            Connected: serverConnected,
            OnEvent: function (name, options) {
                h.subscriptions.push({ name: name, options: options });
                if (o.onEventThrows === true || (typeof o.onEventThrows === "function" && o.onEventThrows(name, options))) {
                    // Official services/session_peer.rs: a remote-origin window can be refused an
                    // explicit local subscription synchronously.
                    throw new Error("local subscription scope denied");
                }
                return {
                    Connect: function (fn) {
                        return connectListener(h.events[name] || (h.events[name] = []), fn);
                    },
                };
            },
        },
        Popover: popover,
        Tabs: {
            Open: function (spec) {
                h.opened.push(spec);
                if (typeof o.tabsOpen === "function") {
                    return o.tabsOpen(spec);
                }
                return { server: spec.server, sessionId: spec.sessionId };
            },
        },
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
        Toast: {
            Show: function (spec) { h.toasts.push({ kind: "show", spec: spec }); },
            Info: function (title, description) { h.toasts.push({ kind: "info", title: title, description: description }); },
        },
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
        contract: o.contract === undefined ? "1.23" : o.contract,
        GetService: function (name) { return services[name]; },
        CreateSignal: signal,
        CreateEditor: function () {
            const field = editor();
            h.editors.push(field);
            return field;
        },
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
    recorded.restore = null;
    recorded.archive = null;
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
const TITLEBAR_KEY = "inbox-pill-titlebar-trigger";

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

test("both legacy header placements draw one fixed 32 by 28 inbox button, with the glyph and count in separate slots", async function () {
    const h = await booted({ sessions: sessionsFor(3, 2), position: "header", contract: "1.21" });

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
    const h = await booted({ sessions: sessionsFor(1, 0), position: "header", contract: "1.21" });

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
    const h = await booted({ sessions: sessionsFor(2, 0), position: "header", contract: "1.21" });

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
    const h = await booted({ sessions: sessionsFor(2, 0), position: "header", contract: "1.21" });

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

test("the dismissal redraw follows the legacy sidebar placement, and a hidden button leaves the shortcut working", async function () {
    const h = await booted({ sessions: sessionsFor(1, 0), position: "sidebar", contract: "1.21" });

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
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar", contract: "1.21" });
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
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar", contract: "1.21" });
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
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar", contract: "1.21" });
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
    const h = await booted({ sessions: sessionsFor(1, 0), position: "sidebar", contract: "1.21" });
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
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar", contract: "1.21" });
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
// The titlebar.end trigger (contract >= 1.22, the stored "sidebar" choice migrated)

test("modern hosts register titlebar.end at order 11 with no sidebar slot, and older hosts keep the sidebar", async function () {
    const h = await booted({ sessions: sessionsFor(0, 0), position: "sidebar" });
    assert.equal(h.slots.some(function (s) { return s.id === "sidebar-trigger"; }), false, "no sidebar slot on modern hosts");
    const spec = h.slots.find(function (s) { return s.id === "titlebar-trigger"; });
    assert.ok(spec, "the titlebar.end slot is registered");
    assert.equal(spec.at, "titlebar.end");
    assert.equal(spec.order, 11, "after Task Graph's badge at order 10");

    // Standalone: no session, server or directory props are required.
    const tree = spec.render(h.view, {});
    assert.ok(button(tree, TITLEBAR_KEY), "the titlebar trigger draws with no session");
    assert.equal(texts(badge(tree, TITLEBAR_KEY))[0].props.text, "0");

    // Other placements and the hidden setting leave the titlebar empty.
    h.stores.buttonPosition.Set("header");
    assert.equal(renderSlot(h, "titlebar-trigger", {}), null, "header placement draws no titlebar button");
    h.stores.buttonPosition.Set("sidebar");
    h.stores.buttonHidden.Set(true);
    assert.equal(renderSlot(h, "titlebar-trigger", {}), null, "hidden draws no titlebar button");

    // Older hosts without titlebar.end keep their old sidebar trigger.
    const old = await booted({ sessions: sessionsFor(1, 0), position: "sidebar", contract: "1.21" });
    assert.ok(old.slots.find(function (s) { return s.id === "sidebar-trigger"; }), "the old sidebar slot remains");
    assert.equal(old.slots.some(function (s) { return s.id === "titlebar-trigger"; }), false, "no titlebar.end slot on an old host");
    assert.equal(button(renderSlot(old, "sidebar-trigger", {}), SIDEBAR_KEY).props.w, 32);
});

test("the titlebar.end trigger is a compact fixed 28 pt icon with a legible spaced 0/1/9+ badge and exact label/help", async function () {
    const h = await booted({ sessions: sessionsFor(0, 0), position: "sidebar" });

    let tree = renderSlot(h, "titlebar-trigger", {});
    let tb = button(tree, TITLEBAR_KEY);
    assert.ok(tb, "the titlebar trigger is drawn");
    assert.equal(tb.props.role, "button");
    assert.equal(tb.props.w, 46);
    assert.equal(tb.props.h, 28, "a compact 28 pt titlebar control");
    assert.equal(tb.props.radius, 6);
    assert.equal(tb.props.hover, "surface-hover");
    assert.equal(tb.props.press, "surface-press");
    assert.equal(tb.props.hoverTransition, "instant");
    assert.equal(tb.children.length, 2, "the glyph and the count badge");

    // The glyph and badge are separate out-of-flow boxes with clear space between them, so the
    // badge never covers the glyph and a fixed box keeps the titlebar from moving.
    const glyph = tb.children[0];
    assert.equal(glyph.kind, "box");
    assert.equal(glyph.props.w, 16);
    assert.equal(glyph.props.h, 16);
    assert.deepEqual(glyph.props.pin, { top: 6, left: 4 });
    const glyphChild = glyph.children[0];
    assert.equal(glyphChild.kind, "icon");
    assert.equal(glyphChild.props.name, "inbox");
    assert.equal(glyphChild.props.size, 16);
    assert.equal(glyphChild.props.color, "icon-weak", "titlebar glyph matches Rune's quiet titlebar icons");

    let tag = badge(tree, TITLEBAR_KEY);
    assert.ok(tag, "zero draws a badge too, so the control never changes shape");
    assert.equal(tag.kind, "box");
    assert.equal(tag.props.w, 18);
    assert.equal(tag.props.h, 16);
    assert.equal(tag.props.pin.right, 4);
    assert.equal(tag.props.pin.top, 6);
    assert.equal(tag.props.radius, 8);
    assert.equal(tag.props.center, true);
    assert.equal(tag.props.fill, undefined, "no vivid fill behind the count");
    assert.equal(tag.props.enter, "none");
    assert.equal(tag.props.exit, "none");
    const gap = (tb.props.w - tag.props.pin.right - tag.props.w) - (glyph.props.pin.left + glyph.props.w);
    assert.equal(gap, 4, "clear spacing between the glyph and the badge");
    assert.ok(tag.props.pin.top >= 0 && tag.props.pin.top + tag.props.h <= 28);
    let tagText = texts(tag)[0];
    assert.equal(tagText.props.text, "0");
    assert.equal(tagText.props.size, 11, "the badge count is legible");
    assert.equal(tagText.props.weight, "medium");
    assert.equal(tagText.props.lineHeight, 16);
    assert.equal(tagText.props.color, "text-weak", "count reads as neutral secondary text");
    assert.equal(tagText.props.tabular, true);
    assert.equal(tagText.props.noWrap, true);
    assert.equal(tb.props.label, "Inbox: 0 to catch up, 0 working");
    assert.equal(tb.props.help, "Inbox: 0 to catch up, 0 working  Ctrl+L");

    // 1.
    setSessions(h, 1, 0);
    await tick();
    await tick();
    tree = renderSlot(h, "titlebar-trigger", {});
    tb = button(tree, TITLEBAR_KEY);
    tag = badge(tree, TITLEBAR_KEY);
    assert.equal(texts(tag)[0].props.text, "1");
    assert.equal(tag.props.fill, undefined);
    assert.equal(texts(tag)[0].props.color, "text-weak");
    assert.equal(tb.children[0].children[0].props.color, "icon-weak");
    assert.equal(tb.props.w, 46);
    assert.equal(tb.props.h, 28);
    assert.deepEqual(tb.children[0].props.pin, { top: 6, left: 4 });
    assert.deepEqual(tag.props.pin, { top: 6, right: 4 });
    assert.equal(tb.props.label, "Inbox: 1 to catch up, 0 working");
    assert.equal(tb.props.help, "Inbox: 1 to catch up, 0 working  Ctrl+L");

    // Above the cap reads 9+ in the badge while the label and help keep the exact counts.
    setSessions(h, 12, 2);
    await tick();
    await tick();
    tree = renderSlot(h, "titlebar-trigger", {});
    tb = button(tree, TITLEBAR_KEY);
    tag = badge(tree, TITLEBAR_KEY);
    tagText = texts(tag)[0];
    assert.equal(tagText.props.text, "9+");
    assert.equal(tag.props.fill, undefined);
    assert.equal(tagText.props.color, "text-weak");
    assert.equal(tb.children[0].children[0].props.color, "icon-weak");
    assert.equal(tag.props.w, 18, "the widest badge text still fits without clipping");
    assert.equal(tag.props.h, 16);
    assert.equal(tb.props.w, 46, "the control keeps its fixed width");
    assert.equal(tb.props.h, 28);
    assert.equal(tb.props.label, "Inbox: 12 to catch up, 2 working");
    assert.equal(tb.props.help, "Inbox: 12 to catch up, 2 working  Ctrl+L");

    // Open reads the host state outside the memo and keeps the neutral selected surface with quiet
    // inks; the badge is no second button and adds no Tab stop.
    const focusables = all(tb).filter(function (n) { return n !== tb && n.props && n.props.focusable === true; });
    assert.equal(focusables.length, 0);
    for (const n of all(tag)) {
        assert.equal(n.props && n.props.onPress, undefined);
        assert.notEqual(n.props && n.props.role, "button");
    }
    h.popover.open = false;
    tree = renderSlot(h, "titlebar-trigger", {});
    assert.equal(button(tree, TITLEBAR_KEY).props.selected, false);
    assert.equal(glyphIcon(tree, TITLEBAR_KEY).props.color, "icon-weak");
    assert.equal(badge(tree, TITLEBAR_KEY).props.fill, undefined);
    assert.equal(texts(badge(tree, TITLEBAR_KEY))[0].props.color, "text-weak");
    h.popover.open = true;
    tree = renderSlot(h, "titlebar-trigger", {});
    assert.equal(button(tree, TITLEBAR_KEY).props.selected, true, "open keeps a neutral selected indication");
    assert.equal(glyphIcon(tree, TITLEBAR_KEY).props.color, "icon-weak");
    assert.equal(badge(tree, TITLEBAR_KEY).props.fill, undefined);
    assert.equal(texts(badge(tree, TITLEBAR_KEY))[0].props.color, "text-weak");
});

test("a titlebar.end press opens below its trigger aligned to the end, and the shortcut stays safe", async function () {
    const h = await booted({ sessions: sessionsFor(2, 0), position: "sidebar" });

    let tree = renderSlot(h, "titlebar-trigger", {});
    button(tree, TITLEBAR_KEY).props.onPress();
    assert.equal(h.popover.toggles.length, 1);
    const spec = h.popover.toggles[0];
    assert.equal(spec.id, "inbox");
    assert.equal(spec.anchorKey, TITLEBAR_KEY, "the titlebar button anchors its own popover");
    assert.equal(spec.triggerKey, TITLEBAR_KEY);
    assert.equal(spec.side, "bottom");
    assert.equal(spec.align, "end");
    assert.equal(spec.gap, 6);
    assert.equal(h.popover.open, true);
    tree = renderSlot(h, "titlebar-trigger", {});
    assert.equal(button(tree, TITLEBAR_KEY).props.selected, true);
    h.popover.Close();

    // A shortcut uses the always-drawn overlay anchor, right-aligned like the titlebar control.
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    const shortcut = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(shortcut.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(shortcut.triggerKey, undefined);
    assert.equal(shortcut.side, "bottom");
    assert.equal(shortcut.align, "end");
    const overlay = renderSlot(h, "trigger");
    assert.ok(all(overlay).find(function (n) { return n.props && n.props.key === "inbox-pill-shortcut-anchor"; }));
    const pinned = all(overlay).find(function (n) { return n.props && n.props.pin && n.props.pin.right === 16; });
    assert.ok(pinned, "the titlebar shortcut anchor sits at the right of the window");
    assert.equal(pinned.props.pin.left, undefined);
    h.popover.Close();

    // Hidden or moved away: the shortcut still works, and no titlebar button is drawn.
    h.stores.buttonHidden.Set(true);
    await tick();
    await tick();
    assert.equal(renderSlot(h, "titlebar-trigger", {}), null);
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    const hidden = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(hidden.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(hidden.align, "end");
    h.popover.Close();

    h.stores.buttonHidden.Set(false);
    h.stores.buttonPosition.Set("header");
    await tick();
    await tick();
    assert.equal(renderSlot(h, "titlebar-trigger", {}), null, "header placement draws no titlebar control");
    const header = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    button(header, HEADER_KEY).props.onPress();
    const headSpec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(headSpec.anchorKey, HEADER_KEY);
    assert.equal(headSpec.align, "end");
    assert.equal(headSpec.side, "bottom");
});

test("a titlebar.end opening dismissed by the host redraws the titlebar slot, not the legacy sidebar", async function () {
    const h = await booted({ sessions: sessionsFor(1, 0), position: "sidebar" });
    renderSlot(h, "titlebar-trigger", {});
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    assert.equal(h.popover.open, true);
    const toggles = h.popover.toggles.length;
    const closes = h.popover.closes;
    h.popover.hostDismiss("escape");
    assert.equal(h.popover.toggles.length, toggles);
    assert.equal(h.popover.closes, closes);
    h.task.releaseWait();
    await tick();
    await tick();
    const redraws = h.calls.filter(function (c) { return c.kind === "refresh" && c.what === "slot"; });
    assert.deepEqual(redraws.map(function (c) { return c.id; }), ["titlebar-trigger"]);
    assert.equal(button(h.rendered["titlebar-trigger"], TITLEBAR_KEY).props.selected, false);
});

test("the Button position setting preserves the stored sidebar key, header, rune and hidden settings", async function () {
    const h = await booted({ sessions: sessionsFor(0, 0), position: "header" });
    const setting = h.settings.find(function (s) { return s.id === "button-position"; });
    assert.ok(setting);
    let tree = setting.render(h.view);
    let select = all(tree).find(function (n) { return n.kind === "select"; });
    assert.ok(select);
    assert.equal(select.props.label, "setting.position.title");
    assert.deepEqual(select.props.options.map(function (o) { return o.value; }), ["header", "sidebar", "rune"]);
    assert.equal(select.props.options[0].label, "setting.position.header");
    assert.equal(select.props.options[1].label, "setting.position.titlebar", "the migrated sidebar value names titlebar.end");
    assert.equal(select.props.options[2].label, "setting.position.rune");
    select.props.onChange({ value: "sidebar" });
    assert.equal(h.stores.buttonPosition.Get(), "sidebar");
    select.props.onChange({ value: "not-a-choice" });
    assert.equal(h.stores.buttonPosition.Get(), "sidebar");
    assert.ok(h.commands.find(function (c) { return c.id === "button"; }), "the hide/show command stays");
    assert.ok(h.commands.find(function (c) { return c.id === "toggle"; }), "the shortcut command stays");

    const old = await booted({ sessions: sessionsFor(0, 0), position: "sidebar", contract: "1.21" });
    const oldSetting = old.settings.find(function (s) { return s.id === "button-position"; });
    const oldSelect = all(oldSetting.render(old.view)).find(function (n) { return n.kind === "select"; });
    assert.equal(oldSelect.props.options[1].label, "setting.position.sidebar", "older hosts keep the Sidebar header label");
    assert.equal(oldSelect.props.value, "sidebar");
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
    const h = await booted({ sessions: sessionsFor(0, 0), position: "sidebar", contract: "1.21" });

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
    const h = await booted({ sessions: sessionsFor(3, 2), position: "sidebar", contract: "1.21" });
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

// ---------------------------------------------------------------------------------------------
// No automatic writes on enqueue (A2)

// The plugin's own listener for one server event, fired as the host would.
function enqueue(h, event) {
    for (const fn of h.events["session.inbox.enqueued"] || []) {
        fn(event);
    }
}

// Deliver an event the way Rune's prefix signals do: exact names and prefix subscriptions both.
function emit(h, event) {
    if (event == null || typeof event !== "object" || typeof event.type !== "string") {
        return;
    }
    for (const name of Object.keys(h.events)) {
        if (event.type === name || (name.slice(-1) === "." && event.type.indexOf(name) === 0)) {
            for (const fn of h.events[name]) {
                fn(event);
            }
        }
    }
}

function userMessage(sessionID, over) {
    return Object.assign({
        type: "session.inbox.enqueued",
        serverId: "local",
        data: { sessionID: sessionID, item: { type: "user" } },
    }, over || {});
}

// A session as the server reports it: the fields the plugin reads plus the ones a real
// Session.Info carries, so an id or archive-time mistake is caught against a realistic answer.
function sessionInfo(over) {
    return Object.assign({
        id: "ses_arch",
        projectID: "prj_a",
        title: "Archived session",
        time: { created: NOW - 7200000, updated: NOW - 3600000, archived: NOW - 1800000 },
        location: { directory: "/work/alpha" },
    }, over || {});
}

function archivedDetail(id, parentID) {
    const info = sessionInfo({ id: id });
    if (parentID !== undefined) {
        info.parentID = parentID;
    }
    return { ok: true, status: 200, json: { data: info } };
}

function patched(h) {
    return h.requests.filter(function (r) { return r.method === "PATCH"; });
}

function writes(h) {
    return h.requests.filter(function (r) { return r.method !== "GET" && r.method !== "HEAD"; });
}

function singleLookups(h) {
    return h.requests.filter(function (r) { return r.method === "GET" && r.path.indexOf("local:/api/session/") === 0; });
}

// The event's work runs in a spawned task: let its awaits settle.
async function settle(h) {
    await tick();
    await tick();
    await tick();
}

test("enqueuing a user message for an archived session never looks it up or writes a restore", async function () {
    const h = await booted({ sessions: sessionsFor(0, 0), position: "header" });
    h.respond = function (method, path) {
        if (method === "GET" && path === "local:/api/session/ses_arch") {
            return { ok: true, status: 200, json: { data: sessionInfo() } };
        }
        if (method === "PATCH" && path === "local:/api/session/ses_arch") {
            return { ok: true, status: 204, json: null };
        }
        return { ok: false, status: 500, json: null };
    };

    enqueue(h, userMessage("ses_arch"));
    await settle(h);

    // Automatic unarchive on enqueue was deliberately removed: the server would have answered
    // archived, but no lookup or archive PATCH is issued.
    assert.deepEqual(singleLookups(h), []);
    assert.deepEqual(writes(h), []);
    assert.deepEqual(patched(h), []);
});

test("malformed, remote or non-user enqueue events cause no lookup or write", async function () {
    const h = await booted({ sessions: sessionsFor(0, 0), position: "header" });
    h.respond = function () {
        return { ok: true, status: 200, json: { data: sessionInfo({ id: "ses_x" }) } };
    };

    const ignored = [
        userMessage("ses_x", { type: undefined }),
        userMessage("ses_x", { type: "session.inbox.enqueued.extra" }),
        userMessage("ses_x", { type: "session.inbox.enqueuedx" }),
        userMessage("ses_x", { type: "session.viewed" }),
        userMessage("ses_x", { serverId: "remote" }),
        userMessage("ses_x", { serverId: undefined }),
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: "ses_x", item: { type: "assistant" } } },
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: "ses_x", item: { type: "synthetic" } } },
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: "ses_x", item: { type: "draft" } } },
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: "ses_x", item: { type: "view" } } },
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: "ses_x", item: {} } },
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: "ses_x" } },
        { type: "session.inbox.enqueued", serverId: "local", data: { item: { type: "user" } } },
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: "", item: { type: "user" } } },
        { type: "session.inbox.enqueued", serverId: "local", data: { sessionID: 7, item: { type: "user" } } },
        { type: "session.inbox.enqueued", serverId: "local", data: null },
        { type: "session.inbox.enqueued", serverId: "local" },
        null,
    ];
    for (const event of ignored) {
        enqueue(h, event);
    }
    // A valid user message is ignored as well now: enqueue never restores anything.
    enqueue(h, userMessage("ses_x"));
    await settle(h);

    assert.deepEqual(singleLookups(h), []);
    assert.deepEqual(writes(h), []);
});

test("enqueueing never issues an archive PATCH whatever the server would answer", async function () {
    const answers = [
        { ok: true, status: 200, json: { data: sessionInfo() } },
        { ok: false, status: 500, json: null },
        { ok: true, status: 200, json: null },
        { ok: true, status: 200, json: { data: { id: "ses_arch", time: { archived: "2" } } } },
        { ok: true, status: 200, json: { data: { id: "ses_arch", time: { archived: NaN } } } },
        { ok: true, status: 204, json: null },
        new Error("offline"),
    ];
    for (const answer of answers) {
        const h = await booted({ sessions: sessionsFor(0, 0), position: "header" });
        h.respond = function () {
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        };
        enqueue(h, userMessage("ses_arch"));
        await settle(h);
        assert.deepEqual(singleLookups(h), [], JSON.stringify(answer));
        assert.deepEqual(patched(h), [], JSON.stringify(answer));
    }
});

// ---------------------------------------------------------------------------------------------
// Alt+digit catch-up navigation

function commandByBind(h, bind) {
    return h.commands.find(function (c) { return c.bind === bind; });
}

function caughtUp(id, title, updated) {
    const s = session(id, "waiting-permission");
    s.title = title;
    s.updated = updated;
    s.directory = "/work/alpha";
    return s;
}

function caughtUpSessions() {
    return [
        caughtUp("needs_mid", "Silver middle", NOW - 2000000),
        caughtUp("needs_fresh", "Gold fresh", NOW - 1000000),
        caughtUp("needs_old", "Gold old", NOW - 3000000),
    ];
}

async function pressToggle(h) {
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
}

test("Alt+1 through Alt+9 are hidden editable guarded commands that follow the live inbox popover state", async function () {
    const h = await booted({ sessions: caughtUpSessions(), position: "header" });
    const binds = [];
    for (let n = 1; n <= 9; n++) {
        const bind = "alt+" + n;
        binds.push(bind);
        const command = commandByBind(h, bind);
        assert.ok(command, bind + " is registered");
        assert.equal(command.id, "catchup-" + n);
        assert.equal(command.hidden, true, "hidden from the palette");
        assert.equal(command.editable, true, "fires while the Filter field holds focus");
        assert.equal(typeof command.enabled, "function", "reactive enabled guard");
        assert.equal(typeof command.run, "function");
    }
    assert.deepEqual(
        h.commands.filter(function (c) { return /^alt\+/.test(c.bind || ""); }).map(function (c) { return c.bind; }).sort(),
        binds.slice().sort()
    );
    assert.equal(commandByBind(h, "alt+0"), undefined, "Alt+0 is not claimed");
    assert.ok(h.commands.find(function (c) { return c.id === "toggle"; }), "existing toggle command stays");
    assert.ok(h.commands.find(function (c) { return c.id === "button"; }), "existing button command stays");

    // Closed: enabled is read fresh on every call, not cached false.
    const one = commandByBind(h, "alt+1");
    const reads = h.popover.reads.length;
    assert.equal(one.enabled(), false);
    assert.equal(one.enabled(), false);
    assert.ok(h.popover.reads.length >= reads + 2, "enabled reads the host's Popover.IsOpen each time");
    for (const read of h.popover.reads.slice(reads)) {
        assert.equal(read.id, "inbox");
        assert.equal(read.building, false, "the enabled guard reads outside a memo build");
    }
    const closes = h.popover.closes;
    assert.equal(one.run(), false, "closed popover declines");
    assert.equal(h.opened.length, 0);
    assert.equal(h.popover.closes, closes);

    // Opened through the registered toggle command: the guard follows the host state at once.
    await pressToggle(h);
    assert.equal(h.popover.open, true);
    assert.equal(one.enabled(), true, "enabled follows Popover.IsOpen, not a registration-time flag");
    const openReads = h.popover.reads.length;
    h.popover.hostDismiss("escape");
    assert.equal(one.enabled(), false, "a host-dismissed popover disables it again");
    assert.ok(h.popover.reads.length > openReads);
    h.task.releaseWait();
    await tick();
});

test("Alt+digit declines when another popover is open, when the slot is missing, and never claims 0", async function () {
    const h = await booted({ sessions: [caughtUp("only_need", "Gold need", NOW - 1000000)], position: "header" });
    assert.equal(commandByBind(h, "alt+0"), undefined);
    const one = commandByBind(h, "alt+1");
    const two = commandByBind(h, "alt+2");
    assert.equal(one.run(), false, "closed declines");

    // Another popover owns the keyboard: IsOpen names only the inbox popover.
    h.popover.open = true;
    h.popover.active = "history-project";
    assert.equal(one.enabled(), false);
    assert.equal(one.run(), false);
    assert.equal(h.opened.length, 0);
    assert.equal(h.popover.open, true);

    // Inbox open with one slot: the missing second slot declines and leaves the popover open.
    h.popover.active = "inbox";
    assert.equal(one.enabled(), true);
    assert.equal(two.enabled(), true, "enabled tracks the popover, not the slot count");
    assert.equal(two.run(), false, "missing slot declines");
    assert.equal(h.opened.length, 0);
    assert.equal(h.popover.open, true);
    assert.equal(h.popover.closes, 0);

    // The existing open path opens the selected session and closes the popover.
    assert.equal(one.run(), null);
    assert.deepEqual(h.opened, [{ server: "local", sessionId: "only_need" }]);
    assert.equal(h.popover.open, false);
});

test("Alt+digit follows displayed Catch up order and filter, ignoring Working and Recent", async function () {
    const working = session("work_gold", "busy");
    working.title = "Gold working";
    working.updated = NOW - 4000000;
    working.directory = "/work/alpha";
    const recent = session("recent_gold", "idle");
    recent.title = "Gold recent";
    recent.updated = NOW - 500000;
    recent.directory = "/work/alpha";
    const h = await booted({
        sessions: caughtUpSessions().concat([working, recent]),
        position: "header",
    });
    const filter = h.editors[0];

    await pressToggle(h);
    assert.equal(h.popover.open, true);
    assert.equal(filter.Text(), "", "opening clears the filter");
    assert.equal(commandByBind(h, "alt+2").run(), null);
    assert.deepEqual(h.opened, [{ server: "local", sessionId: "needs_mid" }], "second displayed Catch up row");
    assert.equal(h.popover.open, false, "opening a session closes the popover");

    await pressToggle(h);
    filter.SetText("gold");
    assert.equal(commandByBind(h, "alt+2").run(), null);
    assert.equal(h.opened[1].sessionId, "needs_fresh", "second filtered row in displayed order");

    await pressToggle(h);
    filter.SetText("gold");
    assert.equal(commandByBind(h, "alt+3").run(), false, "Working and Recent rows are not Catch up slots");
    assert.equal(h.opened.length, 2);
    assert.equal(h.popover.open, true, "declining leaves the popover open");
    filter.SetText("silver");
    assert.equal(commandByBind(h, "alt+1").run(), null);
    assert.equal(h.opened[2].sessionId, "needs_mid", "a filter change while open is read fresh");
    h.task.releaseWait();
    await tick();
});

test("live read and routed changes put unread first, with pending rows still reachable by shortcut and open", async function () {
    let routed = { serverId: "local", id: "routed_me" };
    const blockedPending = localSession("blocked_pending", { status: "idle", updated: NOW - 200000 });
    const blockedQuestion = localSession("blocked_question", { status: "waiting-question", updated: NOW - 100000 });
    const readMe = localSession("read_me", { status: "idle", updated: NOW - 120000 });
    const routedMe = localSession("routed_me", { status: "idle", updated: NOW - 40000 });
    const pageEntry = function (id, idle, viewed, updated) {
        return {
            id: id,
            parentID: null,
            title: "Session " + id,
            time: { created: NOW - 1000000, updated: updated, idle: idle, viewed: viewed },
            location: { directory: "/work/alpha" },
        };
    };
    const page = [
        pageEntry("blocked_pending", NOW - 10000, NOW - 50000, NOW - 200000),
        pageEntry("blocked_question", NOW - 100000, NOW - 100000, NOW - 100000),
        pageEntry("read_me", NOW - 120000, NOW - 90000, NOW - 120000),
        pageEntry("routed_me", NOW - 40000, NOW - 100000, NOW - 40000),
    ];
    const h = await booted({
        sessions: [blockedPending, blockedQuestion, readMe, routedMe],
        position: "header",
        routed: function () { return routed; },
        respond: liveRespond(page, {
            permissions: [permissionItem("p_pending_b", "blocked_pending")],
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.deepEqual(idsOf(sec.needs), ["blocked_pending", "blocked_question"], "blocked rows stay longest-waiting first, and pending wins its unread state");
    assert.equal(sec.unread, 0);

    // The live read marks read_me unread: it moves ahead of the blocked rows.
    page[2].time.idle = NOW - 50000;
    page[2].time.viewed = NOW - 90000;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "read_me" } });
    await settle(h);
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(idsOf(sec.needs), ["read_me", "blocked_pending", "blocked_question"]);
    assert.equal(sec.unread, 1);
    assert.ok(entryFor(sec, "p_pending_b"), "the pending row remains available");

    // Clearing the route makes routed_me unread too, newest first, without duplicating pending.
    routed = null;
    h.services.Sessions.RoutedChanged.Fire();
    await settle(h);
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(idsOf(sec.needs), ["routed_me", "read_me", "blocked_pending", "blocked_question"]);
    assert.equal(sec.unread, 2);
    assert.equal(new Set(idsOf(sec.needs)).size, sec.needs.length, "no duplicate rows");
    assert.equal(entryFor(sec, "p_pending_b").blocked.sessionId, "blocked_pending");

    let tree = renderSlot(h, "header-trigger", { sessionId: "ses_a" });
    assert.equal(button(tree, HEADER_KEY).props.label, "Inbox: 4 to catch up, 0 working");
    assert.equal(texts(badge(tree, HEADER_KEY))[0].props.text, "4");

    // The keyboard shortcut and filter follow the same displayed Catch up order.
    await pressToggle(h);
    assert.equal(commandByBind(h, "alt+1").run(), null);
    assert.equal(h.opened[h.opened.length - 1].sessionId, "routed_me", "first displayed row is the newest unread");
    await pressToggle(h);
    const filter = h.editors[0];
    filter.SetText("me");
    assert.equal(commandByBind(h, "alt+2").run(), null);
    assert.equal(h.opened[h.opened.length - 1].sessionId, "read_me", "filtered shortcut follows unread-first order");
    await pressToggle(h);
    filter.SetText("me");
    for (const listener of filter.listeners.keys) {
        listener("ArrowDown");
    }
    assert.equal(h.calls.filter(function (c) { return c.kind === "focus"; }).pop().key, "row-local:routed_me", "ArrowDown lands on the first filtered unread row");
    filter.SetText("blocked");
    assert.equal(commandByBind(h, "alt+1").run(), null);
    assert.equal(h.opened[h.opened.length - 1].sessionId, "blocked_pending", "filtered blocked order is preserved");

    // The pending row still opens its blocked owner through the normal open path.
    await pressToggle(h);
    const env = envOf(h);
    env.open(entryFor(env.sections, "p_pending_b"));
    assert.deepEqual(h.opened[h.opened.length - 1], { server: "local", sessionId: "blocked_pending" });
    h.task.releaseWait();
    await tick();
});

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

test("unread Catch up rows come before blocked ones, newest first, with stable ties and pending precedence", function () {
    const unreadNew = modelSession("u_new", { status: "idle", updated: NOW - 5000 });
    const failedUnread = modelSession("u_fail", { status: "error", updated: NOW - 7000 });
    const tiedA = modelSession("u_tie_a", { status: "idle", updated: NOW - 8000 });
    const tiedB = modelSession("u_tie_b", { status: "idle", updated: NOW - 9000 });
    const blockedLong = modelSession("b_long", { status: "waiting-permission", updated: NOW - 10000 });
    const blockedShort = modelSession("b_short", { status: "waiting-question", updated: NOW - 2000 });
    const dual = modelSession("dual", { status: "idle", updated: NOW - 6000 });
    const workingUnread = modelSession("w_unread", { status: "busy", busy: true, updated: NOW - 4000 });
    const workingOther = modelSession("w_other", { status: "busy", busy: true, updated: NOW - 3000 });
    const recentNew = modelSession("r_new", { status: "idle", updated: NOW - 3000 });
    const recentOld = modelSession("r_old", { status: "idle", updated: NOW - 9000 });
    const archived = modelSession("archived", { status: "idle", updated: NOW - 1000 });
    const archivedMap = Object.create(null);
    archivedMap.archived = true;
    const extra = extraOf(liveOf([
        "u_new", "u_fail", "u_tie_a", "u_tie_b", "b_long", "b_short",
        "dual", "w_unread", "w_other", "r_new", "r_old",
    ], { archived: archivedMap }));
    extra.reads = Object.create(null);
    extra.reads.u_new = { idle: NOW - 500, viewed: NOW - 1000 };
    extra.reads.u_fail = { idle: NOW - 300, viewed: NOW - 400 };
    extra.reads.u_tie_a = { idle: NOW - 1000, viewed: NOW - 1100 };
    extra.reads.u_tie_b = { idle: NOW - 1000, viewed: NOW - 1100 };
    extra.reads.b_long = { idle: NOW - 1000, viewed: NOW - 1000 };
    extra.reads.b_short = { idle: NOW - 1000, viewed: NOW - 1000 };
    extra.reads.dual = { idle: NOW - 250, viewed: NOW - 400 };
    extra.reads.w_unread = { idle: NOW - 100, viewed: NOW - 200, busy: NOW - 1500 };
    extra.reads.w_other = { idle: NOW - 2000, viewed: NOW - 1000, busy: NOW - 900 };
    extra.reads.r_new = { idle: NOW - 1500, viewed: NOW - 1400 };
    extra.reads.r_old = { idle: NOW - 4000, viewed: NOW - 3500 };
    extra.reads.archived = { idle: NOW - 8000, viewed: NOW - 8000 };
    extra.blocked = Object.create(null);
    extra.blocked.dual = { kind: "permission", id: "p_dual", sessionId: "dual", text: "Write file" };

    const sec = model.sections([
        unreadNew, failedUnread, tiedA, tiedB, blockedLong, blockedShort, dual,
        workingUnread, workingOther, recentNew, recentOld, archived,
    ], extra);

    assert.deepEqual(idsOf(sec.needs), [
        "u_fail", "u_new", "u_tie_b", "u_tie_a",
        "b_long", "dual", "b_short",
    ]);
    assert.deepEqual(sec.needs.map(function (e) { return e.status; }), [
        "failed", "unread", "unread", "unread",
        "approval", "approval", "input",
    ]);
    assert.equal(sec.unread, 4);
    assert.equal(sec.needs[1].session, unreadNew, "entries keep their session identity");
    assert.equal(sec.needs[5].session, dual);
    assert.equal(sec.needs[5].blocked, extra.blocked.dual, "pending wins a dual unread state without duplicating it");
    assert.deepEqual(idsOf(sec.working), ["w_unread", "w_other"], "Working order ignores unread");
    assert.deepEqual(idsOf(sec.recent), ["r_new", "r_old"], "Recent order ignores unread");
    const all = idsOf(sec.needs).concat(idsOf(sec.working), idsOf(sec.recent));
    assert.equal(new Set(all).size, all.length, "no duplicate rows across groups");
    assert.equal(all.includes("archived"), false, "archived session stays hidden");
});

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

function envOf(h) {
    recorded.envs.length = 0;
    const spec = h.popovers.find(function (p) { return p.id === "inbox"; });
    const fakeView = {
        Memo: function (_key, _version, build) { return build(); },
        Handler: function (fn) { return fn; },
        key: function () { return "k"; },
    };
    spec.render(fakeView, {});
    assert.ok(recorded.envs.length > 0, "the popover rendered its sections");
    return recorded.envs[recorded.envs.length - 1];
}

function sectionsOf(h) {
    return envOf(h).sections;
}

function archivedPendingOf(sec) {
    assert.ok(Array.isArray(sec.archivedPending), "sections expose an archivedPending array");
    return sec.archivedPending;
}

function liveRespond(live, over) {
    const answers = over || {};
    return function (method, path, body) {
        if (method === "GET" && path.indexOf("local:/api/session?") === 0) {
            if (/[?&]archived=true(&|$)/.test(path)) {
                return { ok: true, status: 200, json: { data: answers.archived || [] } };
            }
            return { ok: true, status: 200, json: { data: live } };
        }
        if (method === "GET" && /^local:\/api\/session\/[^?]+$/.test(path)) {
            const id = decodeURIComponent(path.slice("local:/api/session/".length));
            if (answers.single && Object.prototype.hasOwnProperty.call(answers.single, id)) {
                const answer = answers.single[id];
                return typeof answer === "function" ? answer(method, path, body) : answer;
            }
            if (answers.archivedIds && answers.archivedIds.indexOf(id) !== -1) {
                const info = sessionInfo({ id: id });
                return { ok: true, status: 200, json: { data: info } };
            }
            return { ok: false, status: 404, json: null };
        }
        if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
            return { ok: true, status: 200, json: { data: answers.permissions || [] } };
        }
        if (method === "GET" && path.indexOf("local:/api/form") === 0) {
            return { ok: true, status: 200, json: { data: answers.forms || [] } };
        }
        if (typeof answers.request === "function") {
            return answers.request(method, path, body);
        }
        return { ok: false, status: 500, json: null };
    };
}

function deferred() {
    let resolve;
    const promise = new Promise(function (r) { resolve = r; });
    return { promise: promise, resolve: resolve };
}

test("pending permissions and forms for archived owners move to navigation-only archivedPending, not live roots", async function () {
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
            archivedIds: ["arch_a", "arch_b"],
            permissions: [
                { id: "perm_arch", sessionID: "arch_a", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] },
                { id: "perm_live", sessionID: "live_a", action: "read", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] },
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
    assert.equal(sec.needs.some(function (e) { return e.session.id === "arch_a" || e.session.id === "arch_b"; }), false, "archived owners never claim a normal Catch up row");

    const pending = archivedPendingOf(sec);
    const pendingByOwner = Object.create(null);
    for (const e of pending) {
        pendingByOwner[e.session.id] = { blocked: e.blocked && e.blocked.id, serverId: e.session.serverId };
    }
    assert.deepEqual(pendingByOwner.arch_a, { blocked: "perm_arch", serverId: "local" });
    assert.deepEqual(pendingByOwner.arch_b, { blocked: "form_arch", serverId: "local" });
    assert.equal(sec.unread, 0, "archived pending entries are not normal unread totals");
    assert.equal(sec.working.length, 0);
});

test("a pending request for an owner the read cannot classify is preserved on its root", async function () {
    const root = modelSession("root", { status: "idle" });
    const recent = modelSession("recent", { parentId: "root", status: "idle", created: NOW - 1000, updated: NOW - 500 });
    const h = await booted({
        sessions: [root, recent],
        position: "header",
        respond: liveRespond([root], {
            permissions: [{ id: "perm_recent", sessionID: "recent", action: "read", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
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
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "ses_a" } });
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
            permissions: [{ id: "perm_leaf", sessionID: "leaf", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
            // Only verified archive detail (a finite time.archived) classifies the omitted parent;
            // a missing detail is a deletion, not archive evidence.
            single: {
                mid: {
                    ok: true,
                    status: 200,
                    json: { data: { id: "mid", parentID: "root", time: { created: NOW - 200000, updated: NOW - 100000, archived: NOW - 50000 }, location: { directory: "/work/alpha" } } },
                },
            },
        }),
    });
    await settle(h);
    const sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(idsOf(sec.recent), ["root"]);
    const pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1, "the archived descendant request stays available for navigation");
    assert.equal(pending[0].session.id, "leaf");
    assert.equal(pending[0].session.serverId, "local");
    assert.equal(pending[0].blocked.id, "perm_leaf");
});

test("archiving an intermediate moves its already published descendant pending request to archivedPending at once", async function () {
    const root = modelSession("root", { status: "idle" });
    const mid = modelSession("mid", { parentId: "root", status: "idle" });
    const leaf = modelSession("leaf", { parentId: "mid", status: "idle" });
    const h = await booted({
        sessions: [root, mid, leaf],
        position: "header",
        respond: liveRespond([root, mid, leaf], {
            permissions: [{ id: "perm_leaf", sessionID: "leaf", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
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
    const pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].session.id, "leaf");
    assert.equal(pending[0].blocked.id, "perm_leaf");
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
                return { ok: true, status: 200, json: { data: [{ id: "perm_child", sessionID: "child", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }] } };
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
    const sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    const pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1, "the now-archived pending request moves to navigation-only pending");
    assert.equal(pending[0].session.id, "child");
    assert.equal(pending[0].blocked.id, "perm_child");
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
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "ses_a" } });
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
        fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "ses_a" } });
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
            permissions: [{ id: "perm_leaf", sessionID: "leaf", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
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
    const pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].session.id, "leaf");
    assert.equal(pending[0].blocked.id, "perm_leaf");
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
                permissions: [{ id: "perm_leaf", sessionID: "n0", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
            }),
        });
        await settle(h);
        const sec = sectionsOf(h);
        assert.equal(sec.needs.length, 1, "live root at " + edges + " edges");
        assert.equal(sec.needs[0].session.id, "n" + edges);
        assert.equal(sec.needs[0].blocked.id, "perm_leaf");

        const archived = [rootDirSession()].concat(serverChain(edges, false));
        const archivedRoot = serverNode("n" + edges, null);
        archivedRoot.time.archived = NOW - 50000;
        const h2 = await booted({
            sessions: [rootDirSession(), root],
            position: "header",
            respond: liveRespond(archived, {
                permissions: [{ id: "perm_leaf", sessionID: "n0", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
                single: {
                    ["n" + edges]: { ok: true, status: 200, json: { data: archivedRoot } },
                },
            }),
        });
        await settle(h2);
        const archivedSec = sectionsOf(h2);
        assert.deepEqual(archivedSec.needs, [], "archived root at " + edges + " edges");
        const archivedPending = archivedPendingOf(archivedSec);
        assert.equal(archivedPending.length, 1, "archived endpoint pending is navigation-only at " + edges + " edges");
        assert.equal(archivedPending[0].session.id, "n0");
        assert.equal(archivedPending[0].blocked.id, "perm_leaf");
    }

    // 33 edges: rootOf must reject instead of claiming the intermediate n32 slot.
    const middleRoot = modelSession("n32", { status: "idle" });
    const h33 = await booted({
        sessions: [rootDirSession(), middleRoot],
        position: "header",
        respond: liveRespond([rootDirSession()].concat(serverChain(33, true)), {
            permissions: [{ id: "perm_leaf", sessionID: "n0", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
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
            permissions: [{ id: "perm_cycle", sessionID: "cy_a", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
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
            permissions: [{ id: "perm_lonely", sessionID: "lonely", action: "write", resources: ["/work/alpha/notes.txt"], save: ["/work/alpha/notes.txt"] }],
        }),
    });
    await settle(hMissing);
    const missingSec = sectionsOf(hMissing);
    assert.equal(missingSec.needs.length, 1);
    assert.equal(missingSec.needs[0].session.id, "lonely");
    assert.equal(missingSec.needs[0].blocked.id, "perm_lonely");
});

// ---------------------------------------------------------------------------------------------
// Scoped local reads, navigation-only archived pending, and explicit strict replies

function localSession(id, over) {
    return modelSession(id, over);
}

function permissionItem(id, sessionID, over) {
    return Object.assign({
        id: id,
        sessionID: sessionID,
        action: "write",
        resources: ["/work/alpha/notes.txt"],
        save: ["/work/alpha/notes.txt"],
        metadata: { input: { path: "/work/alpha/notes.txt" } },
    }, over || {});
}

function formItem(id, sessionID, over) {
    return Object.assign({
        id: id,
        sessionID: sessionID,
        title: "Question",
        fields: [{ key: "q", type: "text", title: "Why" }],
    }, over || {});
}

function entryFor(sec, id) {
    for (const e of sec.needs) {
        if (e.blocked && e.blocked.id === id) {
            return e;
        }
    }
    return null;
}

function pendingFor(sec, id) {
    for (const e of sec.archivedPending || []) {
        if (e.blocked && e.blocked.id === id) {
            return e;
        }
    }
    return null;
}

test("lifecycle events require their exact local type and a valid sessionID payload before reading", async function () {
    const root = localSession("ses_events", { status: "idle" });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root]),
    });
    await settle(h);
    const readsBefore = liveReads(h);
    const invalid = [
        { type: "session.viewed.extra", serverId: "local", data: { sessionID: "ses_events" } },
        { type: "session.viewed", serverId: "remote", data: { sessionID: "ses_events" } },
        { type: "session.viewed", serverId: undefined, data: { sessionID: "ses_events" } },
        { type: "session.viewed", serverId: "local", data: null },
        { type: "session.viewed", serverId: "local", data: { sessionID: "" } },
        { type: "session.viewed", serverId: "local", data: { sessionID: 7 } },
        { type: "session.idle", serverId: "local", data: null },
        { type: "session.idle", serverId: "local", data: { sessionID: "" } },
        { type: "session.created", serverId: "local", data: null },
        { type: "session.created", serverId: "local", data: { sessionID: 7 } },
        { type: "session.archived", serverId: "local", data: {} },
        { type: "session.unarchived", serverId: "local", data: null },
        { type: "session.deleted", serverId: "local", data: {} },
        { type: "session.execution.", serverId: "local", data: { sessionID: "ses_events" } },
        { type: "session.execution.extra", serverId: "remote", data: { sessionID: "ses_events" } },
    ];
    for (const event of invalid) {
        fire(h, "session.viewed", event);
        fire(h, "session.idle", event);
        fire(h, "session.created", event);
        fire(h, "session.archived", event);
        fire(h, "session.unarchived", event);
        fire(h, "session.deleted", event);
        fire(h, "session.execution.", event);
    }
    await settle(h);
    assert.equal(liveReads(h), readsBefore, "malformed or wrong-server lifecycle events do not trigger a read");
});

test("a thrown local subscription denial still registers, keeps coverage partial and never writes local replies", async function () {
    const root = localSession("ses_denied", { status: "idle" });
    const h = await booted({
        sessions: [root],
        position: "header",
        onEventThrows: true,
        respond: liveRespond([root], {
            permissions: [permissionItem("p_denied", "ses_denied")],
            request: function (method) {
                if (method === "POST") {
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    assert.ok(h.subscriptions.length > 0, "local subscriptions were attempted");
    for (const sub of h.subscriptions) {
        assert.deepEqual(sub.options, { server: "local" }, "every subscription attempt names the local server");
    }
    let env = envOf(h);
    assert.equal(env.partial, true, "denied local scope keeps coverage partial");
    const entry = entryFor(env.sections, "p_denied");
    assert.ok(entry, "the request still renders while local subscriptions are denied");
    env.decide(entry.blocked, "once");
    await settle(h);
    assert.equal(writes(h).length, 0, "no local write is attempted after denied access");
    assert.ok(entryFor(sectionsOf(h), "p_denied"), "the request stays published rather than being dropped");
    assert.match(JSON.stringify(h.toasts), /inbox\.accessDenied/, "the failure is access guidance");

    // A later read or open never clears the fail-closed partial state either.
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await settle(h);
    h.task.releaseWait();
    await settle(h);
    env = envOf(h);
    assert.equal(env.partial, true, "coverage remains partial after a fresh read");
    assert.equal(writes(h).length, 0, "opening never writes either");
});

test("all server event subscriptions are explicitly scoped to local and every request stays local", async function () {
    const root = localSession("ses_scope", { status: "idle" });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], { permissions: [permissionItem("p_scope", "ses_scope")] }),
    });
    await settle(h);
    assert.ok(h.subscriptions.length > 0, "the plugin subscribes to server events");
    for (const sub of h.subscriptions) {
        assert.deepEqual(sub.options, { server: "local" }, sub.name + " subscription is scoped to local");
    }
    assert.ok(h.listCalls.some(function (args) { return args && args.server === "local"; }), "local enrichment names the local server");
    for (const args of h.listCalls) {
        assert.ok(args && (args.server === "local" || args.server === "*"), "host list read is explicitly scoped");
    }
    for (const req of h.requests) {
        assert.equal(req.path.indexOf("local:"), 0, "request must target local: " + req.path);
    }
});

test("remote waiting roots stay navigation-only and open on their own server across local id collisions", async function () {
    const local = localSession("same", { status: "idle" });
    const remote = localSession("same", { status: "waiting-permission", serverId: "remote" });
    const h = await booted({
        sessions: [local, remote],
        position: "header",
        respond: liveRespond([local], {
            permissions: [permissionItem("p_local", "same")],
        }),
    });
    await settle(h);
    const env = envOf(h);
    const localRow = env.sections.needs.find(function (e) { return e.session.serverId === "local"; });
    const remoteRow = env.sections.needs.find(function (e) { return e.session.serverId === "remote"; });
    assert.ok(localRow, "the local claim is a normal row");
    assert.equal(localRow.blocked.id, "p_local");
    assert.ok(remoteRow, "the remote waiting root remains visible for navigation");
    assert.equal(remoteRow.session.id, "same");
    assert.equal(remoteRow.blocked, null, "remote waiting status carries no local reply target");
    assert.equal(writes(h).length, 0, "remote waiting status writes nothing");

    env.open(remoteRow);
    assert.deepEqual(h.opened, [{ server: "remote", sessionId: "same" }], "navigation stays on the originating server, never local");
    assert.equal(h.popover.closes, 1, "opening closes the popover");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "same" } });
    const sec = sectionsOf(h);
    assert.equal(sec.needs.some(function (e) { return e.session.serverId === "local"; }), false, "local archived root leaves Catch up");
    assert.ok(sec.needs.some(function (e) { return e.session.serverId === "remote"; }), "remote root is not hidden by local archive state");
    const archived = archivedPendingOf(sec);
    assert.ok(archived.some(function (e) { return e.session.id === "same" && e.session.serverId === "local"; }), "local pending under archived owner gives safe owner navigation");
    assert.equal(writes(h).length, 0);
});

test("archiving a live owner moves its pending request to archivedPending; unarchive restores and delete clears it", async function () {
    const root = localSession("root", { status: "idle" });
    const child = localSession("child", { parentId: "root", status: "idle" });
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: liveRespond([root, child], {
            permissions: [permissionItem("p_move", "child")],
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_move").session.id, "root");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "child" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    const pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].session.id, "child");
    assert.equal(pending[0].session.serverId, "local");
    assert.equal(pending[0].blocked.id, "p_move");
    assert.equal(sec.unread, 0);

    // Unarchive returns the pending request to the live family.
    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "child" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_move").session.id, "root", "unarchived pending returns to its live family");
    assert.equal(archivedPendingOf(sec).length, 0);

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "child" } });
    assert.equal(archivedPendingOf(sectionsOf(h)).length, 1);
    fire(h, "session.deleted", { type: "session.deleted", serverId: "local", data: { sessionID: "child" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    assert.deepEqual(archivedPendingOf(sec), [], "deletion wins over archived pending");
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(archivedPendingOf(sec), [], "a still-returned archived request cannot resurrect a deleted owner");
});

test("a reply event clears archivedPending at once", async function () {
    const root = localSession("root", { status: "idle" });
    const child = localSession("child", { parentId: "root", status: "idle" });
    const permissions = [permissionItem("p_arch_reply", "child")];
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: liveRespond([root, child], { permissions: permissions }),
    });
    await settle(h);
    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "child" } });
    assert.equal(archivedPendingOf(sectionsOf(h)).length, 1);

    emit(h, { type: "permission.replied", serverId: "local", data: { sessionID: "child", requestID: "p_arch_reply" } });
    permissions.splice(0, permissions.length);
    assert.equal(archivedPendingOf(sectionsOf(h)).length, 0, "the answered archived request leaves at once");
    await settle(h);
    assert.equal(archivedPendingOf(sectionsOf(h)).length, 0);
});

test("a partial active page does not guess a pending request is archived; unknown owner is not lost", async function () {
    // The active page is full (500 rows) and omits an older known owner; omission is not archive.
    const oldRoot = localSession("old_root", { status: "idle", created: NOW - 500000, updated: NOW - 400000 });
    const fillers = [];
    for (let i = 0; i < 500; i++) {
        fillers.push({
            id: "filler_" + i,
            parentID: null,
            time: { created: NOW - 600000, updated: NOW - 300000 },
            location: { directory: "/work/alpha" },
        });
    }
    const h = await booted({
        sessions: [oldRoot],
        position: "header",
        respond: liveRespond(fillers, {
            permissions: [permissionItem("p_partial", "old_root")],
            // A 503 detail read cannot classify the omitted owner: unknown, never archived.
            single: { old_root: { ok: false, status: 503, json: null } },
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_partial"), null, "unknown owner never claims a live reply target");
    assert.equal(sec.needs.length, 1, "a partial omission stays available for safe navigation");
    assert.equal(sec.needs[0].session.id, "old_root");
    assert.equal(sec.needs[0].blocked, null, "unknown visibility carries no local reply target");
    assert.deepEqual(archivedPendingOf(sec), [], "a partial omission is never a confirmed archive");
    assert.deepEqual(idsOf(sec.recent), [], "an uncertain owner is not also a Recent row");

    // Authoritative archive evidence for an owner absent from the active page gives safe navigation.
    const root = localSession("root", { status: "idle" });
    const ghost = sessionInfo({ id: "ghost_arch" });
    const h2 = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: [permissionItem("p_unknown", "ghost_arch")],
            archived: [ghost],
            single: { ghost_arch: { ok: true, status: 200, json: { data: ghost } } },
        }),
    });
    await settle(h2);
    sec = sectionsOf(h2);
    assert.deepEqual(sec.needs, [], "an archived owner never claims the live root");
    const pending = archivedPendingOf(sec);
    const ghostEntry = pendingFor(sec, "p_unknown");
    assert.ok(ghostEntry, "the confirmed archived pending request is navigation-only");
    assert.equal(ghostEntry.session.id, "ghost_arch");
    assert.equal(ghostEntry.session.serverId, "local");

    // No authoritative archive evidence (503 detail): it still must not claim a live root, remains
    // safe to navigate with no reply target, and is never placed in the archived group.
    const h3 = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: [permissionItem("p_fail", "ghost_fail")],
            single: { ghost_fail: { ok: false, status: 503, json: null } },
        }),
    });
    await settle(h3);
    sec = sectionsOf(h3);
    assert.equal(entryFor(sec, "p_fail"), null, "unknown owner never claims a live root");
    const uncertain = sec.needs.find(function (e) { return e.session.id === "ghost_fail"; });
    assert.ok(uncertain, "unknown owner still remains available for safe navigation");
    assert.equal(uncertain.blocked, null, "unknown visibility carries no local reply target");
    assert.deepEqual(archivedPendingOf(sec), [], "unknown owner is never placed in archivedPending");
});

test("multiple urgent requests for one root surface the next after a reply and never duplicate rows", async function () {
    const root = localSession("root", { status: "idle" });
    const child1 = localSession("child1", { parentId: "root", status: "idle" });
    const child2 = localSession("child2", { parentId: "root", status: "idle" });
    const permissions = [
        permissionItem("p_first", "child1"),
        permissionItem("p_second", "child2"),
    ];
    const h = await booted({
        sessions: [root, child1, child2],
        position: "header",
        respond: liveRespond([root, child1, child2], { permissions: permissions }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1, "one live root row, no duplicate rows");
    assert.equal(sec.needs[0].session.id, "root");
    assert.equal(sec.needs[0].blocked.id, "p_first");

    emit(h, { type: "permission.replied", serverId: "local", data: { sessionID: "child1", requestID: "p_first" } });
    permissions.splice(0, 1);
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1);
    assert.equal(sec.needs[0].blocked.id, "p_second", "the next urgent request for the root is not dropped");
});

test("a reply event during an in-flight read cannot republish the answered request or duplicate it", async function () {
    const root = localSession("ses_live", { status: "idle" });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: [permissionItem("p_race", "ses_live")],
        }),
    });
    await settle(h);
    assert.ok(entryFor(sectionsOf(h), "p_race"));

    const stale = deferred();
    let held = false;
    h.respond = function (method, path, body) {
        if (method === "GET" && path.indexOf("local:/api/session?") === 0 && !held) {
            held = true;
            return stale.promise;
        }
        return liveRespond([root], { permissions: [permissionItem("p_race", "ses_live")] })(method, path, body);
    };
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "ses_live" } });
    await tick();
    assert.equal(held, true, "the reply race read is in flight");

    emit(h, { type: "permission.replied", serverId: "local", data: { sessionID: "ses_live", requestID: "p_race" } });
    assert.equal(entryFor(sectionsOf(h), "p_race"), null);
    stale.resolve({ ok: true, status: 200, json: { data: [root] } });
    await settle(h);
    const sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_race"), null, "the stale read must not republish the answered request");
    assert.equal(sec.needs.length, 0, "no stale duplicate row");
});

test("permission.replied validates exact local type, sessionID and requestID and is keyed per session", async function () {
    const rootA = localSession("root_a", { status: "idle" });
    const rootB = localSession("root_b", { status: "idle" });
    const permissions = [
        permissionItem("p1", "root_a"),
        permissionItem("p1", "root_b"),
    ];
    const h = await booted({
        sessions: [rootA, rootB],
        position: "header",
        respond: liveRespond([rootA, rootB], { permissions: permissions }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(sec.needs.length, 2);

    const malformed = [
        { type: "permission.replied.extra", serverId: "local", data: { sessionID: "root_a", requestID: "p1" } },
        { type: "permission.replied", serverId: "remote", data: { sessionID: "root_a", requestID: "p1" } },
        { type: "permission.replied", serverId: undefined, data: { sessionID: "root_a", requestID: "p1" } },
        { type: "permission.replied", serverId: "local", data: { sessionID: "root_a", id: "p1" } },
        { type: "permission.replied", serverId: "local", data: { sessionID: "root_a", requestID: "" } },
        { type: "permission.replied", serverId: "local", data: { sessionID: "root_a", requestID: 7 } },
        { type: "permission.replied", serverId: "local", data: { sessionID: "", requestID: "p1" } },
        { type: "permission.replied", serverId: "local", data: null },
        { type: "permission.replied", serverId: "local" },
        null,
    ];
    const readsBefore = liveReads(h);
    for (const event of malformed) {
        emit(h, event);
    }
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 2, "malformed or wrong-server reply events change nothing");
    assert.equal(liveReads(h), readsBefore, "malformed reply events do not trigger a read");
    emit(h, { type: "permission.replied", serverId: "local", data: { sessionID: "root_a", requestID: "p_other" } });
    emit(h, { type: "permission.replied", serverId: "local", data: { sessionID: "root_other", requestID: "p1" } });
    await settle(h);
    assert.equal(sectionsOf(h).needs.length, 2, "an unmatched reply identity clears nothing");

    emit(h, { type: "permission.replied", serverId: "local", data: { sessionID: "root_a", requestID: "p1" } });
    permissions.splice(0, 1);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1, "only the matching session's request is gone");
    assert.equal(sec.needs[0].session.id, "root_b");
    assert.equal(sec.needs[0].blocked.id, "p1");
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1);
    assert.equal(sec.needs[0].session.id, "root_b");
});

test("form.replied and form.cancelled validate exact local payloads and never clear another kind or owner", async function () {
    const rootA = localSession("root_a", { status: "idle" });
    const rootB = localSession("root_b", { status: "idle" });
    const rootC = localSession("root_c", { status: "idle" });
    const forms = [formItem("f1", "root_a"), formItem("f2", "root_c")];
    const permissions = [permissionItem("f1", "root_b")];
    const h = await booted({
        sessions: [rootA, rootB, rootC],
        position: "header",
        respond: liveRespond([rootA, rootB, rootC], {
            forms: forms,
            permissions: permissions,
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(sec.needs.length, 3);

    const malformedForm = [
        { type: "form.replied.extra", serverId: "local", data: { sessionID: "root_a", id: "f1" } },
        { type: "form.replied", serverId: "remote", data: { sessionID: "root_a", id: "f1" } },
        { type: "form.replied", serverId: undefined, data: { sessionID: "root_a", id: "f1" } },
        { type: "form.replied", serverId: "local", data: { sessionID: "root_a", requestID: "f1" } },
        { type: "form.replied", serverId: "local", data: { sessionID: "root_a", id: "" } },
        { type: "form.replied", serverId: "local", data: { sessionID: "root_a", id: 7 } },
        { type: "form.replied", serverId: "local", data: null },
        { type: "form.replied", serverId: "local" },
        { type: "form.cancelled.extra", serverId: "local", data: { sessionID: "root_c", id: "f2" } },
        { type: "form.cancelled", serverId: "remote", data: { sessionID: "root_c", id: "f2" } },
        { type: "form.cancelled", serverId: "local", data: { sessionID: "root_c", requestID: "f2" } },
        null,
    ];
    const readsBefore = liveReads(h);
    for (const event of malformedForm) {
        emit(h, event);
    }
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 3, "malformed or wrong-server form events change nothing");
    assert.equal(liveReads(h), readsBefore, "malformed form events do not trigger a read");
    emit(h, { type: "form.replied", serverId: "local", data: { sessionID: "root_b", id: "f1" } });
    emit(h, { type: "form.replied", serverId: "local", data: { sessionID: "root_other", id: "f1" } });
    emit(h, { type: "form.cancelled", serverId: "local", data: { sessionID: "root_other", id: "f2" } });
    await settle(h);
    assert.equal(sectionsOf(h).needs.length, 3, "unmatched or wrong-kind form identities clear nothing");

    emit(h, { type: "form.replied", serverId: "local", data: { sessionID: "root_a", id: "f1" } });
    forms.splice(0, 1);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 2);
    assert.equal(sec.needs.some(function (e) { return e.session.id === "root_a"; }), false, "the matching form reply clears its row");
    assert.ok(sec.needs.some(function (e) { return e.session.id === "root_b" && e.blocked.id === "f1"; }), "the same id on another kind/owner is untouched");

    emit(h, { type: "form.cancelled", serverId: "local", data: { sessionID: "root_c", id: "f2" } });
    forms.splice(0, 1);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 1);
    assert.equal(sec.needs[0].session.id, "root_b");
});

test("explicit permission reply uses the encoded local path, is single-flight, and clears only on ok && status 204", async function () {
    const sid = "ses/a b+c=d";
    const rid = "perm/a b";
    const root = localSession(sid, { status: "idle" });
    const permissions = [permissionItem(rid, sid)];
    let posts = 0;
    const gate = deferred();
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: permissions,
            request: function (method, path, body) {
                if (method === "POST" && path === "local:/api/session/" + encodeURIComponent(sid) + "/permission/" + encodeURIComponent(rid) + "/reply") {
                    posts += 1;
                    return gate.promise;
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    const env = envOf(h);
    const entry = entryFor(env.sections, rid);
    assert.ok(entry, "the pending permission is rendered");

    env.decide(entry.blocked, "once");
    env.decide(entry.blocked, "always");
    await tick();
    assert.equal(posts, 1, "a second click while sending is ignored");
    const request = h.requests.filter(function (r) { return r.method === "POST"; })[0];
    assert.equal(request.path, "local:/api/session/" + encodeURIComponent(sid) + "/permission/" + encodeURIComponent(rid) + "/reply");
    assert.deepEqual(request.body, { decision: "once" });
    assert.equal(entryFor(sectionsOf(h), rid) !== null, true, "the request stays until the response is confirmed");

    permissions.splice(0, permissions.length);
    gate.resolve({ ok: true, status: 204, json: null });
    await settle(h);
    assert.equal(entryFor(sectionsOf(h), rid), null, "confirmed 204 clears the request");
    assert.equal(h.toasts.length, 0, "success shows no failure toast");

    // Calling the same explicit action again on the stale handle is revalidated against current state.
    env.decide(entry.blocked, "once");
    await settle(h);
    assert.equal(posts, 1, "a stale handle cannot replay a completed reply");
});

test("explicit reply failures require strict 204, keep the request, sanitize toasts, and never auto-retry", async function () {
    const answers = [
        { ok: true, status: 200, json: { data: "raw response secret" } },
        { ok: true, status: 202, json: null },
        { ok: false, status: 400, error: "raw response secret" },
        { ok: false, status: 401, error: "raw response secret" },
        { ok: false, status: 403, error: "raw response secret" },
        { ok: false, status: 404, error: "raw response secret" },
        { ok: false, status: 409, error: "raw response secret" },
        { ok: false, status: 500, error: "raw response secret" },
        { ok: false, status: 0 },
        new Error("exception secret"),
    ];
    for (const answer of answers) {
        const root = localSession("ses_fail", { status: "idle" });
        const h = await booted({
            sessions: [root],
            position: "header",
            respond: liveRespond([root], {
                permissions: [permissionItem("p_fail", "ses_fail")],
                request: function (method) {
                    if (method === "POST") {
                        if (answer instanceof Error) {
                            throw answer;
                        }
                        return answer;
                    }
                    return { ok: false, status: 500, json: null };
                },
            }),
        });
        await settle(h);
        const env = envOf(h);
        const entry = entryFor(env.sections, "p_fail");
        assert.ok(entry);
        const before = h.requests.filter(function (r) { return r.method === "POST"; }).length;
        env.decide(entry.blocked, "once");
        await settle(h);
        const posts = h.requests.filter(function (r) { return r.method === "POST"; });
        assert.equal(posts.length, before + 1, "one explicit POST is sent, never retried automatically: " + JSON.stringify(answer));
        assert.equal(entryFor(sectionsOf(h), "p_fail") !== null, true, "a non-204/failed reply leaves the request pending: " + JSON.stringify(answer));
        assert.ok(h.toasts.length > 0, "failure gives user guidance: " + JSON.stringify(answer));
        const text = JSON.stringify(h.toasts);
        assert.equal(text.indexOf("raw response secret"), -1, "toast never shows raw server body");
        assert.equal(text.indexOf("exception secret"), -1, "toast never shows exception text");
        assert.equal(env.sending.kind, "idle", "sending state resets after failure");
        for (const req of h.requests) {
            assert.equal(req.path.indexOf("local:"), 0, "failure never widens to another server");
        }
    }
});

test("explicit form reply preserves draft and focus on failure, then clears only on confirmed 204", async function () {
    const root = localSession("ses_form", { status: "idle" });
    const forms = [formItem("form/1", "ses_form")];
    let posts = 0;
    let first = true;
    let gate = null;
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            forms: forms,
            request: function (method, path) {
                if (method === "POST" && path === "local:/api/session/ses_form/form/form%2F1/reply") {
                    posts += 1;
                    if (first) {
                        gate = deferred();
                        return gate.promise;
                    }
                    forms.splice(0, forms.length);
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    let env = envOf(h);
    let entry = entryFor(env.sections, "form/1");
    assert.ok(entry);
    h.popover.open = true;
    env.enterCard(entry);
    await tick();
    const textField = h.editors[1];
    assert.equal(textField.Focused(), true, "the card moved focus into its answer field");
    textField.SetText("because");
    env = envOf(h);

    env.submit(entry.blocked);
    env.submit(entry.blocked);
    await tick();
    assert.equal(posts, 1, "a second submit while in flight is ignored");
    first = false;
    gate.resolve({ ok: true, status: 200, json: null });
    await settle(h);
    assert.equal(entryFor(sectionsOf(h), "form/1") !== null, true, "non-204 2xx does not clear the form");
    assert.equal(textField.Text(), "because", "the typed draft survives a failed reply");
    assert.equal(env.draft(entry.blocked).typed.q, "because", "the stored draft survives a failed reply");
    assert.equal(textField.Focused(), true, "focus stays in the answer field after failure");
    assert.equal(posts, 1, "the failed send is not retried automatically");
    assert.ok(h.toasts.length > 0);

    env.submit(entry.blocked);
    await settle(h);
    assert.equal(posts, 2, "an explicit retry sends once more");
    const sent = h.requests.filter(function (r) { return r.method === "POST"; });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].path, "local:/api/session/ses_form/form/form%2F1/reply");
    assert.deepEqual(sent[1].body, { answer: { q: "because" } });
    assert.equal(entryFor(sectionsOf(h), "form/1"), null, "confirmed 204 clears the form");
    await settle(h);
    assert.equal(entryFor(sectionsOf(h), "form/1"), null, "a stale read cannot bring the answered form back");
});

test("explicit replies revalidate the current local request and never write a stale, wrong-kind or remote target", async function () {
    const root = localSession("ses_reval", { status: "idle" });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: [permissionItem("p_reval", "ses_reval")],
            request: function () {
                return { ok: true, status: 204, json: null };
            },
        }),
    });
    await settle(h);
    const env = envOf(h);
    const entry = entryFor(env.sections, "p_reval");
    assert.ok(entry);

    // The request resolves before an old card handle is pressed.
    h.editors[1].SetText("answer");
    emit(h, { type: "permission.replied", serverId: "local", data: { sessionID: "ses_reval", requestID: "p_reval" } });
    env.decide(entry.blocked, "once");
    env.submit({ id: "p_reval", sessionId: "ses_reval", kind: "question", fields: [{ key: "q", kind: "text", options: [] }] });
    env.decide({ kind: "permission", id: "p_remote", sessionId: "ses_remote" }, "once");
    await settle(h);
    assert.equal(h.requests.filter(function (r) { return r.method === "POST"; }).length, 0, "stale handles never issue a reply write");
});

test("opening, filtering, navigating, events and explicit replies never issue an archive PATCH", async function () {
    const root = localSession("ses_nav", { status: "idle" });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: [permissionItem("p_nav", "ses_nav")],
            request: function (method) {
                if (method === "POST") {
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    let env = envOf(h);
    const entry = entryFor(env.sections, "p_nav");
    assert.ok(entry);

    enqueue(h, userMessage("ses_archived"));
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "ses_nav" } });
    fire(h, "session.idle", { type: "session.idle", serverId: "local", data: { sessionID: "ses_nav" } });
    fire(h, "session.created", { type: "session.created", serverId: "local", data: { sessionID: "ses_nav" } });
    env.filter.SetText("nav");
    env.open(entry);
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    h.commands.find(function (c) { return c.id === "catchup-1"; }).run();
    env = envOf(h);
    const current = entryFor(env.sections, "p_nav");
    assert.ok(current, "the refreshed pending request is current");
    env.decide(entry.blocked, "once");
    await settle(h);

    assert.deepEqual(patched(h), [], "no interaction sends an archive PATCH");
    assert.equal(h.requests.some(function (r) { return r.method === "DELETE" || r.method === "PUT"; }), false);
    const post = h.requests.filter(function (r) { return r.method === "POST"; });
    assert.equal(post.length, 1, "only the explicit reply POST is written");
    assert.equal(post[0].path, "local:/api/session/ses_nav/permission/p_nav/reply");
    for (const req of h.requests) {
        assert.equal(req.path.indexOf("local:"), 0);
    }
});

test("multiple pending requests for one archived owner collapse to one navigation-only row", async function () {
    const root = localSession("root", { status: "idle" });
    const arch = localSession("arch_owner", { parentId: "root", status: "idle" });
    const h = await booted({
        sessions: [root, arch],
        position: "header",
        respond: liveRespond([root], {
            permissions: [
                permissionItem("p_first", "arch_owner"),
                permissionItem("p_second", "arch_owner"),
            ],
            forms: [formItem("f_first", "arch_owner")],
            single: { arch_owner: archivedDetail("arch_owner", "root") },
        }),
    });
    await settle(h);
    const sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    const pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1, "one archived owner yields one pending row");
    assert.equal(pending[0].session.id, "arch_owner");
    assert.equal(pending[0].blocked.id, "p_first", "a permission keeps priority over other requests");
    assert.equal(sec.unread, 0);

    // Unknown visibility (503 detail) has the same one-row collapse, with no reply target.
    const unknownRoot = localSession("unknown_root", { status: "idle" });
    const hUnknown = await booted({
        sessions: [unknownRoot],
        position: "header",
        respond: liveRespond([unknownRoot], {
            permissions: [permissionItem("p_unknown_a", "ghost_owner")],
            forms: [formItem("f_unknown", "ghost_owner")],
            single: { ghost_owner: { ok: false, status: 503, json: null } },
        }),
    });
    await settle(hUnknown);
    const unknownSec = sectionsOf(hUnknown);
    const unknownRows = unknownSec.needs.filter(function (e) { return e.session.id === "ghost_owner"; });
    assert.equal(unknownRows.length, 1, "one unknown owner yields one navigation-only row");
    assert.equal(unknownRows[0].blocked, null, "unknown visibility keeps no reply target");
    assert.deepEqual(archivedPendingOf(unknownSec), [], "unknown visibility is never archived");
});

test("an omitted pending owner's detail 404 is a deletion, not archived or navigation evidence", async function () {
    const root = localSession("root", { status: "idle" });
    const deleted = localSession("deleted_owner", { parentId: "root", status: "idle" });
    const h = await booted({
        sessions: [root, deleted],
        position: "header",
        respond: liveRespond([root], {
            permissions: [permissionItem("p_deleted", "deleted_owner")],
            single: { deleted_owner: { ok: false, status: 404, json: null } },
        }),
    });
    await settle(h);
    const sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_deleted"), null);
    assert.equal(sec.needs.some(function (e) { return e.session.id === "deleted_owner"; }), false, "deleted owner has no pending row");
    assert.deepEqual(archivedPendingOf(sec), [], "404 detail is deletion, never archived evidence");
});

test("unarchiving one archived ancestor keeps the pending row archived until every archived link is restored", async function () {
    const root = localSession("root", { status: "idle" });
    const mid = localSession("mid", { parentId: "root", status: "idle" });
    const leaf = localSession("leaf", { parentId: "mid", status: "idle" });
    const h = await booted({
        sessions: [root, mid, leaf],
        position: "header",
        respond: liveRespond([root], {
            permissions: [permissionItem("p_deep", "leaf")],
            single: {
                leaf: archivedDetail("leaf", "mid"),
                mid: archivedDetail("mid", "root"),
            },
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.deepEqual(sec.needs, []);
    assert.equal(archivedPendingOf(sec).length, 1);
    assert.equal(archivedPendingOf(sec)[0].session.id, "leaf");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "leaf" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "one restored link is not enough while mid remains archived");
    assert.equal(archivedPendingOf(sec).length, 1, "the pending row stays archived");
    assert.equal(archivedPendingOf(sec)[0].session.id, "leaf");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "mid" } });
    sec = sectionsOf(h);
    assert.deepEqual(archivedPendingOf(sec), [], "restoring the last archive link leaves the archived group at once");
    assert.equal(entryFor(sec, "p_deep"), null, "restore is navigation-only until a fresh read confirms the pending request");
    const navRow = sec.needs.find(function (e) { return e.session.id === "leaf"; });
    assert.ok(navRow, "the restored owner remains available for safe navigation");
    assert.equal(navRow.blocked, null, "restore never turns cached authorization into an action");
    assert.equal(navRow.session.directory, "/work/alpha");
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(archivedPendingOf(sec), []);
    const liveEntry = entryFor(sec, "p_deep");
    assert.ok(liveEntry, "a fresh authoritative read confirms the pending request");
    assert.equal(liveEntry.session.id, "root");
});

test("a stale host waiting status after a reply does not resurrect a row until a fresh request arrives", async function () {
    const root = localSession("ses_wait", { status: "waiting-permission", created: NOW - 100000, updated: NOW - 50000 });
    const permissions = [permissionItem("p_wait", "ses_wait")];
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: permissions,
            request: function (method) {
                if (method === "POST") {
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    const entry = entryFor(sec, "p_wait");
    assert.ok(entry);
    const env = envOf(h);
    permissions.splice(0, permissions.length);
    // The host status deliberately stays waiting-permission (stale) after the confirmed reply.
    env.decide(entry.blocked, "once");
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_wait"), null, "the answered request stays gone");
    assert.deepEqual(sec.needs, [], "the stale host waiting status is ignored");

    // The host clears the stale wait; a fresh permission.asked plus pending brings it back.
    root.status = "idle";
    h.sessionsChanged.Fire();
    await settle(h);
    root.status = "waiting-permission";
    permissions.push(permissionItem("p_fresh", "ses_wait"));
    emit(h, { type: "permission.asked", serverId: "local", data: { sessionID: "ses_wait", id: "p_fresh" } });
    await settle(h);
    sec = sectionsOf(h);
    const fresh = entryFor(sec, "p_fresh");
    assert.ok(fresh, "a fresh request returns to Catch up");
    assert.equal(fresh.session.id, "ses_wait");
});

test("a confirmed reply tombstone blocks a stale server page from resurrecting the request", async function () {
    const root = localSession("ses_tomb", { status: "idle" });
    const permissions = [permissionItem("p_tomb", "ses_tomb")];
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: permissions,
            request: function (method) {
                if (method === "POST") {
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    const env = envOf(h);
    const entry = entryFor(env.sections, "p_tomb");
    assert.ok(entry);
    // The server page keeps listing the answered request even after the confirmed 204.
    env.decide(entry.blocked, "once");
    await settle(h);
    assert.equal(h.requests.filter(function (r) { return r.method === "POST"; }).length, 1);
    assert.equal(entryFor(sectionsOf(h), "p_tomb"), null, "the confirmed reply clears the request");

    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "ses_tomb" } });
    await settle(h);
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "ses_tomb" } });
    await settle(h);
    const sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_tomb"), null, "the tombstone prevents a stale server page from republishing it");
    assert.equal(sec.needs.length, 0);
});

// ---------------------------------------------------------------------------------------------
// Integration: keyboard review disclosure and direct child-owner navigation

function focusCalls(h) {
    return h.calls.filter(function (c) { return c.kind === "focus"; }).map(function (c) { return c.key; });
}

test("keyboard card focus uses the view review key for reviewOnly and navigation-only rows, otherwise perm-once", async function () {
    const safeRoot = localSession("root_safe_kbd", { status: "idle" });
    const reviewRoot = localSession("root_review_kbd", { status: "idle" });
    const reviewChild = localSession("child_review_kbd", { parentId: reviewRoot.id, status: "idle" });
    const remote = localSession("remote_nav_kbd", { status: "waiting-permission", serverId: "remote" });
    const h = await booted({
        sessions: [safeRoot, reviewRoot, reviewChild, remote],
        position: "header",
        respond: liveRespond([safeRoot, reviewRoot, reviewChild], {
            permissions: [
                permissionItem("p_safe_kbd", safeRoot.id),
                permissionItem("p_review_kbd", reviewChild.id, {
                    resources: ["/work/alpha/notes.txt"],
                    save: ["/work/alpha/notes.txt"],
                    metadata: { input: { command: ["rm", "-rf", "/work/alpha"] } },
                }),
            ],
        }),
    });
    await settle(h);
    h.popover.open = true;
    let env = envOf(h);
    const safe = entryFor(env.sections, "p_safe_kbd");
    const review = entryFor(env.sections, "p_review_kbd");
    const nav = env.sections.needs.find(function (e) { return e.session.id === remote.id; });
    assert.ok(safe, "the safe permission row exists");
    assert.ok(review, "the reviewOnly permission row exists");
    assert.ok(nav, "the remote navigation-only row exists");
    assert.equal(safe.blocked.reviewOnly, false);
    assert.equal(review.blocked.reviewOnly, true);
    assert.equal(nav.blocked, null);

    h.calls.length = 0;
    env.enterCard(safe);
    await tick();
    assert.deepEqual(focusCalls(h), ["perm-once"], "a fully disclosed permission focuses Allow once");

    h.calls.length = 0;
    env = envOf(h);
    env.enterCard(entryFor(env.sections, "p_review_kbd"));
    await tick();
    assert.deepEqual(focusCalls(h), ["ans-open"], "a reviewOnly permission focuses the view REVIEW_KEY");

    h.calls.length = 0;
    env = envOf(h);
    env.enterCard(env.sections.needs.find(function (e) { return e.session.id === remote.id; }));
    await tick();
    assert.deepEqual(focusCalls(h), ["ans-open"], "a navigation-only row focuses the view REVIEW_KEY");
});

test("child review navigation opens the actual owner on its explicit server and reviewOnly inline denial never POSTs", async function () {
    const root = localSession("root_child_review", { status: "idle" });
    const child = localSession("child_review_owner", { parentId: root.id, status: "idle" });
    const posts = [];
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: liveRespond([root, child], {
            permissions: [permissionItem("p_child_review", child.id, {
                resources: ["/work/secret.txt"],
                save: ["/work/secret.txt"],
                metadata: { input: { command: ["rm", "-rf", "/work/secret.txt"] } },
            })],
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    let env = envOf(h);
    const entry = entryFor(env.sections, "p_child_review");
    assert.ok(entry, "the child's reviewOnly permission renders under its live root");
    assert.equal(entry.session.id, root.id, "the live root row groups the child request");
    assert.equal(entry.blocked.sessionId, child.id, "the request keeps its direct child owner");
    assert.equal(entry.blocked.reviewOnly, true);

    // Inline Deny/Always/Allow once are all withheld for a reviewOnly request.
    for (const decision of ["reject", "always", "once"]) {
        env.decide(entry.blocked, decision);
        await settle(h);
    }
    assert.equal(posts.length, 0, "reviewOnly decisions never POST");
    assert.ok(h.toasts.some(function (t) { return t.kind === "show" && t.spec && t.spec.variant === "error"; }), "denial is shown without sending");

    env = envOf(h);
    const still = entryFor(env.sections, "p_child_review");
    env.open(still);
    assert.deepEqual(h.opened, [{ server: "local", sessionId: child.id }], "Open session navigates to the actual child owner on its explicit server, never the unrelated root");
    assert.equal(h.popover.closes, 1, "opening closes the popover");

    // The same child owner is opened when its review moves to the archived pending group.
    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: child.id } });
    env = envOf(h);
    const archived = pendingFor(env.sections, "p_child_review");
    assert.ok(archived, "the archived child review row exists");
    assert.equal(archived.session.id, child.id);
    env.open(archived);
    assert.deepEqual(h.opened[h.opened.length - 1], { server: "local", sessionId: child.id }, "archived review navigation also names the owner and explicit server");
});

// ---------------------------------------------------------------------------------------------
// Cycle 4 consolidated required regressions

test("local routed suppression ignores remote id collisions and fails closed without local identity", async function () {
    const local = localSession("same", { status: "idle", created: NOW - 200000, updated: NOW - 100000 });
    const page = [{
        id: "same",
        parentID: null,
        time: { created: NOW - 200000, updated: NOW - 100000, idle: NOW - 50000, viewed: NOW - 150000 },
        location: { directory: "/work/alpha" },
    }];

    const remote = await booted({
        sessions: [local],
        position: "header",
        routed: { serverId: "remote", id: "same" },
        respond: liveRespond(page),
    });
    await settle(remote);
    const remoteSec = sectionsOf(remote);
    assert.ok(remoteSec.needs.some(function (e) { return e.session.id === "same" && e.unread; }), "a remote routed id never suppresses the local session");

    const missing = await booted({
        sessions: [local],
        position: "header",
        routed: { id: "same" },
        respond: liveRespond(page),
    });
    await settle(missing);
    const missingSec = sectionsOf(missing);
    assert.ok(missingSec.needs.some(function (e) { return e.session.id === "same" && e.unread; }), "a routed identity without serverId is not treated as local");

    const own = await booted({
        sessions: [local],
        position: "header",
        routed: { serverId: "local", id: "same" },
        respond: liveRespond(page),
    });
    await settle(own);
    const ownSec = sectionsOf(own);
    assert.equal(ownSec.needs.length, 0, "the local routed session is suppressed");
    assert.equal(ownSec.unread, 0);
});

test("a failed directory read keeps prior live and archived pending navigation-only until covered", async function () {
    const liveRoot = localSession("root_live_keep", { status: "idle" });
    const archRoot = localSession("root_arch_keep", { status: "idle" });
    const permissions = [
        permissionItem("p_live_keep", "root_live_keep"),
        permissionItem("p_arch_keep", "root_arch_keep"),
    ];
    let fail = false;
    const base = liveRespond([liveRoot, archRoot], { permissions: permissions });
    const h = await booted({
        sessions: [liveRoot, archRoot],
        position: "header",
        respond: function (method, path, body) {
            if (fail && method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.ok(entryFor(sec, "p_live_keep"));
    assert.ok(entryFor(sec, "p_arch_keep"));

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "root_arch_keep" } });
    fail = true;
    await settle(h);
    const env = envOf(h);
    sec = env.sections;
    assert.equal(env.partial, true, "failed directory read keeps coverage partial");
    assert.equal(entryFor(sec, "p_live_keep"), null, "failed read strips the old live action");
    assert.equal(entryFor(sec, "p_arch_keep"), null);
    const liveRow = sec.needs.find(function (e) { return e.session.id === "root_live_keep"; });
    assert.ok(liveRow, "previous live pending is retained navigation-only");
    assert.equal(liveRow.blocked, null);
    assert.equal(liveRow.status, "approval");
    assert.ok(pendingFor(sec, "p_arch_keep"), "previous archived pending is retained until authoritative reconciliation");
    assert.equal(pendingFor(sec, "p_arch_keep").session.id, "root_arch_keep");

    fail = false;
    permissions.splice(0, permissions.length);
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "root_live_keep" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(sec.needs.length, 0, "a covered empty read reconciles the retained live pending");
    assert.deepEqual(archivedPendingOf(sec), [], "a covered empty read reconciles the retained archived pending");
});

test("a truncated directory fan-out keeps prior pending navigation-only until a covered read", async function () {
    const root = localSession("root_trunc", { status: "idle" });
    const permissions = [permissionItem("p_trunc", "root_trunc")];
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                const hitsRoot = path.indexOf(encodeURIComponent("/work/alpha")) !== -1;
                return { ok: true, status: 200, json: { data: hitsRoot ? permissions : [] } };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    assert.ok(entryFor(sectionsOf(h), "p_trunc"));

    for (let i = 0; i < 40; i++) {
        h.sessions.push(modelSession("filler_" + i, { directory: "/work/d" + i, location: { directory: "/work/d" + i } }));
    }
    for (let i = 0; i < 40; i++) {
        emit(h, { type: "permission.asked", serverId: "local", data: { sessionID: "filler_" + i, id: "asked_" + i } });
    }
    await settle(h);
    const env = envOf(h);
    const sec = env.sections;
    assert.equal(env.partial, true, "truncated fan-out keeps coverage partial");
    assert.equal(entryFor(sec, "p_trunc"), null, "truncated fan-out cannot reconcile the prior request");
    const row = sec.needs.find(function (e) { return e.session.id === "root_trunc"; });
    assert.ok(row, "prior pending stays available for navigation");
    assert.equal(row.blocked, null);
    assert.equal(row.status, "approval");

    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "root_trunc" } });
    await settle(h);
    assert.ok(entryFor(sectionsOf(h), "p_trunc"), "a covered read reconciles the retained request");
});

test("a child archived while another candidate hydrates never resurrects its action under root", async function () {
    const root = localSession("root_sync", { status: "idle" });
    const child = localSession("child_sync", { parentId: "root_sync", status: "idle" });
    const ghost = deferred();
    const rootPage = { id: "root_sync", parentID: null, time: { created: NOW - 200000, updated: NOW - 100000 }, location: { directory: "/work/alpha" } };
    const childPage = { id: "child_sync", parentID: "root_sync", time: { created: NOW - 200000, updated: NOW - 100000 }, location: { directory: "/work/alpha" } };
    const permissions = [
        permissionItem("p_sync_a", "child_sync"),
        permissionItem("p_sync_b", "ghost_sync"),
    ];
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: function (method, path) {
            if (method === "GET" && path.indexOf("local:/api/session?") === 0) {
                return { ok: true, status: 200, json: { data: [rootPage, childPage] } };
            }
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                return { ok: true, status: 200, json: { data: [] } };
            }
            if (method === "GET" && path === "local:/api/session/ghost_sync") {
                return ghost.promise;
            }
            return { ok: false, status: 500, json: null };
        },
    });
    await settle(h);
    assert.ok(h.requests.some(function (r) { return r.method === "GET" && r.path === "local:/api/session/ghost_sync"; }), "the read is waiting on another candidate's hydration");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "child_sync" } });
    ghost.resolve({ ok: false, status: 503, json: null });
    for (let i = 0; i < 20; i++) {
        await Promise.resolve();
    }
    const sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_sync_a"), null, "the archived child's action never publishes under the root");
    assert.equal(entryFor(sec, "p_sync_b"), null);
    assert.ok(pendingFor(sec, "p_sync_a"), "it is published as navigation-only archived pending instead");
    assert.equal(pendingFor(sec, "p_sync_a").session.id, "child_sync");
});

test("shared form editors bind one request, clear on sibling replacement, and ignore a delayed Enter", async function () {
    const root = localSession("root_form_bind", { status: "idle" });
    const formA = formItem("form_a", "root_form_bind", { title: "A", fields: [{ key: "whyA", type: "text", title: "Why A" }] });
    const formB = formItem("form_b", "root_form_bind", { title: "B", fields: [{ key: "whyB", type: "text", title: "Why B" }] });
    const forms = [formB];
    const posts = [];
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            forms: forms,
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    h.popover.open = true;
    let env = envOf(h);
    let entry = entryFor(env.sections, "form_b");
    assert.ok(entry);
    env.enterCard(entry);
    await tick();
    const field = h.editors[1];
    assert.equal(field.Focused(), true);
    field.SetText("keep B");

    // A sibling replaces B under the same root; editors must not leak B's draft into A.
    forms.splice(0, forms.length, formA);
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "root_form_bind" } });
    await settle(h);
    env = envOf(h);
    entry = entryFor(env.sections, "form_a");
    assert.ok(entry, "sibling A replaces B under the same root");
    assert.equal(field.Text(), "", "B's draft is not disclosed in sibling A");
    assert.equal(env.draft(entry.blocked).typed.whyB, undefined);
    field.SetText("secret A");

    // A is cancelled and B returns; editors clear A and restore only B's own draft.
    forms.splice(0, forms.length, formB);
    emit(h, { type: "form.cancelled", serverId: "local", data: { sessionID: "root_form_bind", id: "form_a" } });
    await settle(h);
    env = envOf(h);
    entry = entryFor(env.sections, "form_b");
    assert.ok(entry, "B replaces the cancelled sibling under the same root");
    assert.equal(field.Text(), "keep B", "only B's saved draft is restored");
    assert.equal(JSON.stringify(env.draft(entry.blocked)).indexOf("secret A"), -1, "the cancelled sibling's draft is not disclosed");

    // A delayed Enter from A's binding must not submit B.
    for (const fn of field.listeners.submitted) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 0, "delayed Enter from the old binding is ignored");

    // Fresh typing arms Enter for B's binding and sends only B's own draft.
    field.SetText("keep B now");
    for (const fn of field.listeners.submitted) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.answer.whyB, "keep B now");
    assert.equal(posts[0].body.answer.whyA, undefined);
});

test("a sibling draft displaced before disconnect still validates its restored form after reconnect and never POSTs on failure", async function () {
    const root = localSession("root_sibling_disc", { status: "idle" });
    const formA = formItem("form_sib_a", root.id, { title: "A", fields: [{ key: "whyA", type: "text", title: "Why A" }] });
    const formB = formItem("form_sib_b", root.id, { title: "B", fields: [{ key: "whyB", type: "text", title: "Why B" }] });
    const forms = [formB];
    const posts = [];
    let formGets = 0;
    let failValidation = false;
    const base = liveRespond([root], { forms: forms });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                formGets += 1;
                if (failValidation) {
                    return { ok: false, status: 500, json: null };
                }
                return { ok: true, status: 200, json: { data: forms } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    h.popover.open = true;
    let env = envOf(h);
    let entry = entryFor(env.sections, "form_sib_b");
    assert.ok(entry);
    const oldAuth = entry.blocked.auth;
    env.enterCard(entry);
    await tick();
    const field = h.editors[1];
    field.SetText("keep B");

    // A displaces the drafted sibling before the connection drops, so B is not a live blocker at
    // disconnect time even though its preserved draft still belongs to the pre-disconnect epoch.
    forms.splice(0, forms.length, formA);
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: root.id } });
    await settle(h);
    env = envOf(h);
    assert.ok(entryFor(env.sections, "form_sib_a"), "A replaces B under the same root before disconnect");
    assert.equal(field.Text(), "", "B's draft is not disclosed in sibling A");

    h.fireConnected(false);
    forms.splice(0, forms.length, formB);
    h.fireConnected(true);
    await settle(h);
    env = envOf(h);
    entry = entryFor(env.sections, "form_sib_b");
    assert.ok(entry, "B is confirmed fresh after reconnect");
    assert.notEqual(entry.blocked.auth, oldAuth, "reconnect rotates B's authorization");
    env.enterCard(entry);
    await tick();
    assert.equal(field.Text(), "keep B", "B's own preserved draft is restored under the new binding");

    failValidation = true;
    const getsBefore = formGets;
    env.submit(entry.blocked);
    await settle(h);
    assert.ok(formGets > getsBefore, "explicit Send validates the restored sibling draft against fresh pending");
    assert.equal(posts.length, 0, "a failed validation never POSTs the restored sibling draft");
});

test("restore plus a fresh same-scope read between renders never submits cached typed input under the new authorization", async function () {
    const root = localSession("root_restore_bind", { status: "idle" });
    const form = formItem("form_restore_bind", "root_restore_bind", {
        title: "Restore bind",
        fields: [{ key: "reply", type: "text", title: "Reply" }],
    });
    const posts = [];
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            forms: [form],
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    h.popover.open = true;
    let env = envOf(h);
    const first = entryFor(env.sections, "form_restore_bind");
    assert.ok(first);
    const oldBlocked = first.blocked;
    env.enterCard(first);
    await tick();
    const field = h.editors[1];
    field.SetText("cached before restore");
    assert.equal(typeof recorded.restore, "function", "History restore callback is registered");

    recorded.restore("root_restore_bind");
    await settle(h);
    // No intermediate render/binding refresh: the old Submitted listener must already be inert.
    for (const fn of field.listeners.submitted) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 0, "the old listener never submits cached input under the rotated authorization");

    // A fresh render rebinds the rotated authorization, and only fresh typing re-arms Enter.
    env = envOf(h);
    const fresh = entryFor(env.sections, "form_restore_bind");
    assert.ok(fresh, "a fresh read confirms the form after restore");
    assert.notEqual(fresh.blocked, oldBlocked);
    assert.notEqual(fresh.blocked.auth, oldBlocked.auth, "restore rotates the form authorization token");
    for (const fn of field.listeners.submitted) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 0, "rebinding to the new authorization alone does not arm the old input");

    field.SetText("fresh after restore");
    for (const fn of field.listeners.submitted) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 1, "fresh input under the confirmed authorization submits once");
    assert.equal(posts[0].path, "local:/api/session/root_restore_bind/form/form_restore_bind/reply");
    assert.deepEqual(posts[0].body, { answer: { reply: "fresh after restore" } });
});

test("permission scope uses canonical action/resources, full args/save, and fails closed to reviewOnly", async function () {
    const roots = [];
    const permissions = [];
    const cases = [];
    function add(id, over) {
        const root = localSession("root_" + id, { status: "idle" });
        roots.push(root);
        const item = Object.assign({
            id: id,
            sessionID: root.id,
            action: "write",
            resources: ["/work/alpha/notes.txt"],
            save: ["/work/alpha/notes.txt"],
        }, over || {});
        permissions.push(item);
        cases.push(id);
        return root;
    }
    add("p_scope_safe", {
        message: "raw message must not appear",
        metadata: { input: { path: "/work/alpha/notes.txt", mode: "create" } },
    });
    add("p_scope_nosave", { save: undefined, metadata: { input: { path: "/work/alpha/notes.txt" } } });
    add("p_scope_nested", { metadata: { input: { command: ["rm", "-rf", "/work/alpha"] } } });
    add("p_scope_many", {
        metadata: { input: { a0: "0", a1: "1", a2: "2", a3: "3", a4: "4", a5: "5", a6: "6", a7: "7" } },
    });
    add("p_scope_unsafe", { action: "write\u202e" });
    add("p_scope_noaction", { action: "", message: "message fallback must not appear" });
    add("p_scope_meta", { metadata: { command: "rm -rf /work/alpha" } });

    const h = await booted({
        sessions: roots,
        position: "header",
        respond: liveRespond(roots, { permissions: permissions }),
    });
    await settle(h);
    const env = envOf(h);
    const safeEntry = entryFor(env.sections, "p_scope_safe");
    assert.ok(safeEntry);
    assert.equal(safeEntry.blocked.reviewOnly, false);
    assert.equal(safeEntry.blocked.text, '"write": ["/work/alpha/notes.txt"]');
    assert.deepEqual(safeEntry.blocked.input, [
        '["mode","create"]',
        '["path","/work/alpha/notes.txt"]',
        'save: ["/work/alpha/notes.txt"]',
    ]);
    assert.equal(JSON.stringify(safeEntry.blocked).indexOf("raw message must not appear"), -1);

    for (const id of cases) {
        if (id === "p_scope_safe") {
            continue;
        }
        const entry = entryFor(env.sections, id);
        assert.ok(entry, "reviewOnly request still renders: " + id);
        assert.equal(entry.blocked.reviewOnly, true, id);
        assert.deepEqual(entry.blocked.input, [], id);
        assert.equal(JSON.stringify(entry.blocked).indexOf("message fallback must not appear"), -1, id);
        assert.equal(JSON.stringify(entry.blocked).indexOf("rm -rf"), -1, id);
        assert.equal(JSON.stringify(entry.blocked).indexOf("\u202e"), -1, id);
    }

    // Dispatch itself rejects a reviewOnly permission even when called directly.
    const bad = entryFor(env.sections, "p_scope_nested");
    env.decide(bad.blocked, "once");
    await settle(h);
    assert.equal(h.requests.filter(function (r) { return r.method === "POST"; }).length, 0, "reviewOnly requests never POST");
});

test("explicit permission dispatch revalidates the current canonical scope against stale callbacks", async function () {
    const root = localSession("root_scope", { status: "idle" });
    const permissions = [permissionItem("p_scope_reval", "root_scope", {
        action: "write",
        resources: ["/work/alpha/a.txt"],
        save: ["/work/alpha/a.txt"],
        metadata: { input: { path: "/work/alpha/a.txt" } },
    })];
    const posts = [];
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            permissions: permissions,
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    let env = envOf(h);
    const oldEntry = entryFor(env.sections, "p_scope_reval");
    assert.ok(oldEntry);

    permissions.splice(0, 1, permissionItem("p_scope_reval", "root_scope", {
        action: "write",
        resources: ["/work/alpha/b.txt"],
        save: ["/work/alpha/b.txt"],
        metadata: { input: { path: "/work/alpha/b.txt" } },
    }));
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "root_scope" } });
    await settle(h);
    env = envOf(h);
    const newEntry = entryFor(env.sections, "p_scope_reval");
    assert.ok(newEntry);
    assert.equal(newEntry.blocked.text, '"write": ["/work/alpha/b.txt"]');

    env.decide(oldEntry.blocked, "once");
    await settle(h);
    assert.equal(posts.length, 0, "a stale callback for the previous scope is rejected");
    env.decide(Object.assign({}, newEntry.blocked, { scopeKey: oldEntry.blocked.scopeKey }), "always");
    await settle(h);
    assert.equal(posts.length, 0, "a mismatched scopeKey is rejected");

    env.decide(newEntry.blocked, "once");
    await settle(h);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].path, "local:/api/session/root_scope/permission/p_scope_reval/reply");
    assert.deepEqual(posts[0].body, { decision: "once" });
});

test("after an ambiguous reply, every click needs an exact successful readback; a failed readback never POSTs", async function () {
    const root = localSession("root_amb", { status: "idle" });
    const permissions = [permissionItem("p_amb", "root_amb")];
    let mode = "ok";
    let posts = 0;
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                if (mode === "fail") {
                    return { ok: false, status: 500, json: null };
                }
                if (mode === "gone") {
                    return { ok: true, status: 200, json: { data: [] } };
                }
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "POST") {
                posts += 1;
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let env = envOf(h);
    const entry = entryFor(env.sections, "p_amb");
    assert.ok(entry);

    mode = "fail";
    env.decide(entry.blocked, "once");
    await settle(h);
    env = envOf(h);
    assert.equal(posts, 1);
    assert.equal(env.sending.kind, "idle");
    assert.equal(h.toasts.length, 1, "ambiguous reply with failed readback gives guidance");

    // A direct click while the readback still fails must not POST.
    env.decide(entry.blocked, "reject");
    await settle(h);
    assert.equal(posts, 1, "failed readback gates the later click from POSTing");

    // A successful exact readback showing the request still current releases the gate.
    mode = "ok";
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts, 2, "successful readback allows the next explicit decision");
    const postBodies = h.requests.filter(function (r) { return r.method === "POST"; }).map(function (r) { return r.body; });
    assert.deepEqual(postBodies[1], { decision: "always" });

    // A successful exact readback showing it gone resolves without POSTing.
    mode = "gone";
    env.decide(entry.blocked, "once");
    await settle(h);
    assert.equal(posts, 2, "gone readback clears the request without another POST");
    assert.equal(entryFor(sectionsOf(h), "p_amb"), null);
});

test("a newer decision invalidates an older ambiguous retry toast and never replays its captured choice", async function () {
    const root = localSession("root_stale_toast", { status: "idle" });
    const permissions = [permissionItem("p_stale_toast", "root_stale_toast")];
    const bodies = [];
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "POST") {
                bodies.push(body);
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    const env = envOf(h);
    const entry = entryFor(env.sections, "p_stale_toast");
    assert.ok(entry);

    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(bodies.length, 1);
    const retries = function () {
        return h.toasts.filter(function (t) { return t.kind === "show" && t.spec.actions && t.spec.actions.length > 0; });
    };
    const toastAlways = retries()[retries().length - 1];
    assert.ok(toastAlways, "the ambiguous still request offers a retry");

    env.decide(entry.blocked, "reject");
    await settle(h);
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[1], { decision: "reject" });
    assert.ok(entryFor(sectionsOf(h), "p_stale_toast"), "the still-pending request remains after the ambiguous deny");
    // The old toast token belongs to the first attempt and no longer matches the newer deny.
    toastAlways.spec.actions[0].run();
    await settle(h);
    assert.equal(bodies.length, 2, "the old Always allow retry action is inert");
});

test("an ambiguous retry toast sends the latest captured decision, never an older Always allow", async function () {
    const root = localSession("root_toast_latest", { status: "idle" });
    const permissions = [permissionItem("p_toast_latest", "root_toast_latest")];
    const bodies = [];
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "POST") {
                bodies.push(body);
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    const env = envOf(h);
    const entry = entryFor(env.sections, "p_toast_latest");
    assert.ok(entry);

    env.decide(entry.blocked, "always");
    await settle(h);
    const retries = function () {
        return h.toasts.filter(function (t) { return t.kind === "show" && t.spec.actions && t.spec.actions.length > 0; });
    };
    const first = retries()[retries().length - 1];
    assert.ok(first);

    env.decide(entry.blocked, "reject");
    await settle(h);
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[1], { decision: "reject" });
    const second = retries()[retries().length - 1];
    assert.ok(second && second !== first);

    first.spec.actions[0].run();
    await settle(h);
    assert.equal(bodies.length, 2, "an older retry action is invalidated by the newer attempt");

    second.spec.actions[0].run();
    await settle(h);
    assert.equal(bodies.length, 3, "the latest retry sends once");
    assert.deepEqual(bodies[2], { decision: "reject" }, "the retry carries the latest captured decision");
});

// ---------------------------------------------------------------------------------------------
// Final review regressions: detail-only ancestry through publication, events and failed reads

function detailOnlyRootPage() {
    return {
        id: "droot",
        parentID: null,
        time: { created: NOW - 300000, updated: NOW - 100000 },
        location: { directory: "/work/alpha" },
    };
}

function detailOnlySingles() {
    return {
        dleaf: {
            ok: true,
            status: 200,
            json: { data: { id: "dleaf", parentID: "dmid", time: { created: NOW - 220000, updated: NOW - 60000 }, location: { directory: "/work/alpha" } } },
        },
        dmid: {
            ok: true,
            status: 200,
            json: { data: { id: "dmid", parentID: "droot", time: { created: NOW - 250000, updated: NOW - 90000 }, location: { directory: "/work/alpha" } } },
        },
    };
}

test("detail-only ancestry survives publication, archive, deferred read and refresh; stale leaf callbacks never POST", async function () {
    const root = localSession("droot", { status: "idle" });
    const permissions = [permissionItem("perm_dleaf", "dleaf")];
    const posts = [];
    let holdLive = false;
    let held = null;
    const base = liveRespond([detailOnlyRootPage()], {
        permissions: permissions,
        single: detailOnlySingles(),
        request: function (method, path, body) {
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return { ok: false, status: 500, json: null };
        },
    });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (holdLive && held == null && method === "GET" && path.indexOf("local:/api/session?") === 0) {
                held = deferred();
                return held.promise;
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let sec = sectionsOf(h);
    const entry = entryFor(sec, "perm_dleaf");
    assert.ok(entry);
    assert.equal(entry.session.id, "droot");

    holdLive = true;
    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "dmid" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "archiving the detail-only intermediate removes the live action at once");
    let pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].session.id, "dleaf");
    assert.equal(pending[0].blocked.id, "perm_dleaf");
    let env = envOf(h);
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "a stale leaf callback after archive is rejected with zero POSTs");
    assert.ok(held, "the follow-up read is deferred");

    held.resolve({ ok: true, status: 200, json: { data: [detailOnlyRootPage()] } });
    await settle(h);
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "the deferred stale read does not resurrect the action");
    pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1, "the descendant stays archived navigation-only after the deferred read");
    assert.equal(pending[0].session.id, "dleaf");
    env = envOf(h);
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale callback still never POSTs after the deferred read");

    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "droot" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "a refresh still keeps the archived detail-only descendant out of live needs");
    assert.equal(archivedPendingOf(sec).length, 1);
    env = envOf(h);
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale callback never POSTs after refresh");
});

test("deleting a detail-only intermediate drops its published descendant and rejects stale callbacks across deferred read and refresh", async function () {
    const root = localSession("droot", { status: "idle" });
    const permissions = [permissionItem("perm_dleaf", "dleaf")];
    const posts = [];
    let holdLive = false;
    let held = null;
    const base = liveRespond([detailOnlyRootPage()], {
        permissions: permissions,
        single: detailOnlySingles(),
        request: function (method, path, body) {
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return { ok: false, status: 500, json: null };
        },
    });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (holdLive && held == null && method === "GET" && path.indexOf("local:/api/session?") === 0) {
                held = deferred();
                return held.promise;
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let sec = sectionsOf(h);
    const entry = entryFor(sec, "perm_dleaf");
    assert.ok(entry);
    assert.equal(entry.session.id, "droot");

    holdLive = true;
    fire(h, "session.deleted", { type: "session.deleted", serverId: "local", data: { sessionID: "dmid" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "deleting the detail-only intermediate removes the live action at once");
    assert.deepEqual(archivedPendingOf(sec), [], "deletion never becomes archived navigation");
    let env = envOf(h);
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "a stale leaf callback after deletion is rejected with zero POSTs");
    assert.ok(held, "the follow-up read is deferred");

    held.resolve({ ok: true, status: 200, json: { data: [detailOnlyRootPage()] } });
    await settle(h);
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "the deferred read cannot resurrect the deleted leaf action");
    assert.deepEqual(archivedPendingOf(sec), []);
    env = envOf(h);
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale callback still never POSTs after the deferred read");

    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "droot" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "refresh keeps the deleted descendant gone");
    assert.deepEqual(archivedPendingOf(sec), []);
    env = envOf(h);
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale callback never POSTs after refresh");
});

test("detail-only ancestry is retained through failed reads, archive and unarchive; cached authorization never returns", async function () {
    const root = localSession("droot", { status: "idle" });
    const permissions = [permissionItem("perm_dleaf", "dleaf")];
    const posts = [];
    let fail = false;
    let heldPerm = null;
    let permAsked = false;
    const base = liveRespond([detailOnlyRootPage()], {
        permissions: permissions,
        single: detailOnlySingles(),
        request: function (method, path, body) {
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return { ok: false, status: 500, json: null };
        },
    });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                if (heldPerm != null) {
                    const held = heldPerm;
                    heldPerm = null;
                    permAsked = true;
                    return held.promise;
                }
                if (fail) {
                    return { ok: false, status: 500, json: null };
                }
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let sec = sectionsOf(h);
    const entry = entryFor(sec, "perm_dleaf");
    assert.ok(entry);
    const oldBlocked = entry.blocked;

    fail = true;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "droot" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(envOf(h).partial, true, "failed directory read keeps coverage partial");
    assert.equal(entryFor(sec, "perm_dleaf"), null, "a failed directory read strips the old live action");
    const row = sec.needs.find(function (e) { return e.session.id === "dleaf"; });
    assert.ok(row, "the retained descendant stays navigation-only");
    assert.equal(row.blocked, null);
    assert.equal(row.session.directory, "/work/alpha");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "dmid" } });
    sec = sectionsOf(h);
    assert.deepEqual(sec.needs, [], "the retained detail-only descendant still matches its intermediate");
    const pending = archivedPendingOf(sec);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].session.id, "dleaf");
    assert.equal(pending[0].blocked.id, "perm_dleaf");
    const env = envOf(h);
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the old callback never POSTs after archive");

    // Unarchive the last archived link while its permission read is deferred: the cached
    // authorization must not return; the row stays safe navigation only.
    const held = deferred();
    heldPerm = held;
    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "dmid" } });
    sec = sectionsOf(h);
    assert.deepEqual(archivedPendingOf(sec), [], "restoring the last archive link leaves the archived group at once");
    assert.equal(entryFor(sec, "perm_dleaf"), null, "unarchive never restores cached authorization");
    const restoredRow = sec.needs.find(function (e) { return e.session.id === "dleaf"; });
    assert.ok(restoredRow, "the restored detail-only owner remains available for safe navigation");
    assert.equal(restoredRow.blocked, null, "restore is navigation-only until a fresh read confirms");
    assert.equal(restoredRow.session.directory, "/work/alpha", "detail-only directory survives restore");
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale Always callback never POSTs after unarchive");
    assert.equal(writes(h).length, 0, "archive and unarchive events never write");
    assert.equal(permAsked, true, "the unarchive-triggered permission read was deferred");

    held.resolve({ ok: false, status: 500, json: null });
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(envOf(h).partial, true, "the failed unarchive read keeps coverage partial");
    assert.equal(entryFor(sec, "perm_dleaf"), null, "the failed unarchive read keeps no actionable authorization");
    const failedRow = sec.needs.find(function (e) { return e.session.id === "dleaf"; });
    assert.ok(failedRow, "the retained cached pending stays navigation-only");
    assert.equal(failedRow.blocked, null);
    assert.equal(failedRow.session.directory, "/work/alpha");
    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale Always callback never POSTs after the failed read");

    // Only a fresh authoritative read may confirm a new actionable control.
    fail = false;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "droot" } });
    await settle(h);
    sec = sectionsOf(h);
    const fresh = entryFor(sec, "perm_dleaf");
    assert.ok(fresh, "a fresh authoritative read confirms the pending request");
    assert.equal(fresh.session.id, "droot");
    assert.notEqual(fresh.blocked, oldBlocked, "the fresh confirmation is a new authorization instance");
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the old callback stays stale even after a fresh same-scope confirmation");
    env.decide(fresh.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "only the new confirmed control acts");
    assert.deepEqual(posts[0].body, { decision: "always" });
    assert.deepEqual(patched(h), [], "no archive PATCH occurs");
});

test("a form archived, retained on a failed read, then unarchived stays navigation-only and rejects stale submits", async function () {
    const root = localSession("froot", { status: "idle" });
    const child = localSession("fchild", { parentId: "froot", status: "idle" });
    const forms = [formItem("form_rearm", "fchild")];
    const posts = [];
    let fail = false;
    const base = liveRespond([root, child], {
        forms: forms,
        request: function (method, path, body) {
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return { ok: false, status: 500, json: null };
        },
    });
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: function (method, path, body) {
            if (fail && method === "GET" && path.indexOf("local:/api/form") === 0) {
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let env = envOf(h);
    const oldEntry = entryFor(env.sections, "form_rearm");
    assert.ok(oldEntry);
    const oldBlocked = oldEntry.blocked;
    env.draft(oldBlocked).typed.q = "old draft";

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "fchild" } });
    env = envOf(h);
    assert.ok(pendingFor(env.sections, "form_rearm"), "the archived form is navigation-only");
    assert.equal(entryFor(env.sections, "form_rearm"), null);

    fail = true;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "fchild" } });
    await settle(h);
    env = envOf(h);
    assert.equal(env.partial, true, "the failed form read keeps coverage partial");
    assert.ok(pendingFor(env.sections, "form_rearm"), "the failed read retains the archived form navigation-only");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "fchild" } });
    env = envOf(h);
    assert.deepEqual(archivedPendingOf(env.sections), []);
    assert.equal(entryFor(env.sections, "form_rearm"), null, "unarchive never restores cached form authorization");
    const nav = env.sections.needs.find(function (e) { return e.session.id === "fchild"; });
    assert.ok(nav, "the restored form owner remains available for navigation");
    assert.equal(nav.blocked, null);
    env.submit(oldBlocked);
    await settle(h);
    assert.equal(posts.length, 0, "a stale form submit never POSTs after unarchive");
    assert.equal(writes(h).length, 0, "archive and unarchive events never write");

    fail = false;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "fchild" } });
    await settle(h);
    env = envOf(h);
    const fresh = entryFor(env.sections, "form_rearm");
    assert.ok(fresh, "a fresh authoritative read confirms the form");
    assert.notEqual(fresh.blocked, oldBlocked);
    env.submit(oldBlocked);
    await settle(h);
    assert.equal(posts.length, 0, "the old form control stays stale after a fresh confirmation");
    env.submit(fresh.blocked);
    await settle(h);
    assert.equal(posts.length, 1, "only the new confirmed form control submits");
    assert.equal(posts[0].path, "local:/api/session/fchild/form/form_rearm/reply");
    assert.deepEqual(posts[0].body, { answer: { q: "old draft" } });
});

test("a pre-restore in-flight read cannot publish actionable pending across multiple ancestors", async function () {
    const root = localSession("fence_root", { status: "idle" });
    const mid = localSession("fence_mid", { parentId: "fence_root", status: "idle" });
    const leaf = localSession("fence_leaf", { parentId: "fence_mid", status: "idle" });
    const permissions = [permissionItem("p_fence", "fence_leaf")];
    const posts = [];
    let heldPage = null;
    let asked = 0;
    const base = liveRespond([root, mid, leaf], {
        permissions: permissions,
        request: function (method, path, body) {
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return { ok: false, status: 500, json: null };
        },
    });
    const h = await booted({
        sessions: [root, mid, leaf],
        position: "header",
        respond: function (method, path, body) {
            if (heldPage != null && method === "GET" && path.indexOf("local:/api/session?") === 0) {
                const held = heldPage;
                heldPage = null;
                asked += 1;
                return held.promise;
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let sec = sectionsOf(h);
    const oldEntry = entryFor(sec, "p_fence");
    assert.ok(oldEntry);
    const oldBlocked = oldEntry.blocked;

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "fence_mid" } });
    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "fence_leaf" } });
    sec = sectionsOf(h);
    assert.ok(pendingFor(sec, "p_fence"));
    assert.equal(entryFor(sec, "p_fence"), null);
    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "fence_leaf" } });
    sec = sectionsOf(h);
    assert.ok(pendingFor(sec, "p_fence"), "one restored archived ancestor keeps the row archived while another remains");
    assert.equal(entryFor(sec, "p_fence"), null);

    const first = deferred();
    heldPage = first;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "fence_leaf" } });
    await tick();
    assert.equal(asked, 1, "the pre-restore read is in flight at the active page");
    const second = deferred();
    heldPage = second;

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "fence_mid" } });
    sec = sectionsOf(h);
    assert.deepEqual(archivedPendingOf(sec), [], "restoring the last archived ancestor leaves the archived group at once");
    assert.equal(entryFor(sec, "p_fence"), null, "restore is navigation-only before any fresh read");
    const nav = sec.needs.find(function (e) { return e.session.id === "fence_leaf"; });
    assert.ok(nav, "the restored owner stays available for navigation");
    assert.equal(nav.blocked, null);

    first.resolve({ ok: true, status: 200, json: { data: [root, mid, leaf] } });
    await settle(h);
    assert.equal(asked, 2, "the follow-up read started after the restore was fenced");
    sec = sectionsOf(h);
    assert.equal(envOf(h).partial, true, "a fenced read keeps coverage partial");
    assert.equal(entryFor(sec, "p_fence"), null, "the pre-restore in-flight read cannot publish actionable pending");
    assert.ok(sec.needs.find(function (e) { return e.session.id === "fence_leaf" && e.blocked === null; }), "the fenced candidate stays navigation-only");
    let env = envOf(h);
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale callback never POSTs against the fenced snapshot");

    second.resolve({ ok: true, status: 200, json: { data: [root, mid, leaf] } });
    await settle(h);
    sec = sectionsOf(h);
    const fresh = entryFor(sec, "p_fence");
    assert.ok(fresh, "a read begun after the restore confirms the pending request");
    assert.equal(fresh.session.id, "fence_root");
    assert.notEqual(fresh.blocked, oldBlocked);
    env = envOf(h);
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the old callback stays stale after fresh confirmation");
    env.decide(fresh.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "only the new confirmed control acts");
    assert.deepEqual(posts[0].body, { decision: "always" });
});

test("a confirmed History restore is navigation-only until a fresh read and rejects stale callbacks", async function () {
    const root = localSession("hroot", { status: "idle" });
    const child = localSession("hchild", { parentId: "hroot", status: "idle" });
    const permissions = [permissionItem("p_hist_restore", "hchild")];
    const posts = [];
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: liveRespond([root, child], {
            permissions: permissions,
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    const oldEntry = entryFor(sec, "p_hist_restore");
    assert.ok(oldEntry);
    const oldBlocked = oldEntry.blocked;
    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "hchild" } });
    sec = sectionsOf(h);
    assert.ok(pendingFor(sec, "p_hist_restore"));
    assert.equal(typeof recorded.restore, "function", "the History restore callback was registered");

    recorded.restore("hchild");
    sec = sectionsOf(h);
    assert.deepEqual(archivedPendingOf(sec), [], "History restore leaves the archived group at once");
    assert.equal(entryFor(sec, "p_hist_restore"), null, "History restore is navigation-only until fresh confirmation");
    const nav = sec.needs.find(function (e) { return e.session.id === "hchild"; });
    assert.ok(nav);
    assert.equal(nav.blocked, null);
    let env = envOf(h);
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale callback never POSTs after History restore");
    assert.deepEqual(patched(h), [], "History restore navigation never sends an archive PATCH");

    sec = sectionsOf(h);
    const fresh = entryFor(sec, "p_hist_restore");
    assert.ok(fresh, "a fresh read confirms the pending request after History restore");
    assert.notEqual(fresh.blocked, oldBlocked);
    env = envOf(h);
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the old callback stays stale after fresh confirmation");
    env.decide(fresh.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "only the new confirmed control acts");
});

test("a confirmed History archive promptly suppresses the active family and revokes stale authority through a stale read", async function () {
    const root = localSession("aroot", { status: "idle" });
    const child = localSession("achild", { parentId: "aroot", status: "idle" });
    const permissions = [permissionItem("p_hist_archive", "achild")];
    const posts = [];
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: liveRespond([root, child], {
            permissions: permissions,
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    let sec = sectionsOf(h);
    const oldEntry = entryFor(sec, "p_hist_archive");
    assert.ok(oldEntry);
    const oldBlocked = oldEntry.blocked;
    assert.equal(typeof recorded.archive, "function", "the History archive callback was registered");

    // Hold a read begun before the History completion: its stale answer still lists the live family.
    const stale = deferred();
    let held = false;
    h.respond = function (method, path, body) {
        if (method === "GET" && path.indexOf("local:/api/session?") === 0 && !held) {
            held = true;
            return stale.promise;
        }
        return liveRespond([root, child], {
            permissions: permissions,
            request: function (m, p, b) {
                if (m === "POST") {
                    posts.push({ path: p, body: b });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        })(method, path, body);
    };
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "achild" } });
    await tick();
    assert.equal(held, true, "the stale read is in flight");

    recorded.archive("achild");
    sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_hist_archive"), null, "the active family leaves Catch up at once");
    assert.deepEqual(sec.needs, []);
    const pending = pendingFor(sec, "p_hist_archive");
    assert.ok(pending, "the pending request moves to archived navigation-only");
    assert.equal(pending.session.id, "achild");
    assert.equal(pending.blocked.id, "p_hist_archive");
    assert.equal(sec.unread, 0);
    let env = envOf(h);
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 0, "the stale request authority never POSTs after History archive");
    assert.deepEqual(writes(h), [], "the History archive callback performs no write");

    stale.resolve({ ok: true, status: 200, json: { data: [root, child] } });
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_hist_archive"), null, "the stale read cannot restore the active claim");
    assert.ok(pendingFor(sec, "p_hist_archive"), "the archived pending row survives the stale read");
    assert.deepEqual(writes(h), [], "no PATCH or POST follows the stale read");
});

test("a deletedIds tombstone cannot be erased by History archive or restore callbacks", async function () {
    const root = localSession("droot", { status: "idle" });
    const permissions = [permissionItem("p_del_restore", "droot")];
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], { permissions: permissions }),
    });
    await settle(h);
    assert.ok(entryFor(sectionsOf(h), "p_del_restore"));

    fire(h, "session.deleted", { type: "session.deleted", serverId: "local", data: { sessionID: "droot" } });
    let sec = sectionsOf(h);
    assert.deepEqual(sec.recent, [], "deletion removes the session at once");
    assert.equal(entryFor(sec, "p_del_restore"), null);
    // Reads fail after the delete, so only the History callback itself could clear the tombstone.
    h.respond = function () {
        return { ok: false, status: 503, json: null };
    };
    recorded.restore("droot");
    sec = sectionsOf(h);
    assert.deepEqual(sec.recent, [], "History restore cannot erase the deletion tombstone");
    assert.equal(sec.needs.some(function (e) { return e.session.id === "droot"; }), false);
    recorded.archive("droot");
    await settle(h);
    sec = sectionsOf(h);
    assert.deepEqual(sec.recent, [], "the deleted tombstone still wins after the callback's failed read");
    assert.equal(sec.needs.some(function (e) { return e.session.id === "droot"; }), false);
    assert.deepEqual(archivedPendingOf(sec), [], "a deleted session is never archived pending");
    assert.deepEqual(writes(h), []);
});

test("History callbacks preserve newer local archive and unarchive events", async function () {
    const root = localSession("nroot", { status: "idle" });
    const child = localSession("nchild", { parentId: "nroot", status: "idle" });
    const permissions = [permissionItem("p_newer", "nchild")];
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: liveRespond([root, child], { permissions: permissions }),
    });
    await settle(h);
    assert.ok(entryFor(sectionsOf(h), "p_newer"));

    recorded.archive("nchild");
    let sec = sectionsOf(h);
    assert.ok(pendingFor(sec, "p_newer"), "History archive moves the pending claim");
    assert.equal(entryFor(sec, "p_newer"), null);

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "nchild" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.ok(entryFor(sec, "p_newer"), "a newer unarchive event wins over the older History archive callback");
    assert.deepEqual(archivedPendingOf(sec), []);

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "nchild" } });
    sec = sectionsOf(h);
    assert.ok(pendingFor(sec, "p_newer"));
    recorded.restore("nchild");
    await settle(h);
    sec = sectionsOf(h);
    assert.ok(entryFor(sec, "p_newer"), "History restore returns the pending claim to the live family");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "nchild" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.ok(pendingFor(sec, "p_newer"), "a newer archive event wins over the older History restore callback");
    assert.equal(entryFor(sec, "p_newer"), null);
    assert.deepEqual(writes(h), [], "History callbacks never write to the server");
});

test("retained cached unknown pending stays navigation-only through archive, unarchive and failed reads", async function () {
    const root = localSession("uroot", { status: "idle" });
    const owner = localSession("uowner", { parentId: "uroot", status: "idle" });
    const permissions = [permissionItem("p_unknown_retain", "uowner")];
    const posts = [];
    let failPerm = false;
    let ownerDetail = { ok: false, status: 503, json: null };
    const h = await booted({
        sessions: [root, owner],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/session?") === 0) {
                return { ok: true, status: 200, json: { data: [root] } };
            }
            if (method === "GET" && /^local:\/api\/session\/[^?]+$/.test(path)) {
                const id = decodeURIComponent(path.slice("local:/api/session/".length));
                if (id === "uowner") {
                    return ownerDetail;
                }
                return { ok: false, status: 404, json: null };
            }
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                if (failPerm) {
                    return { ok: false, status: 500, json: null };
                }
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                return { ok: true, status: 200, json: { data: [] } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return { ok: false, status: 500, json: null };
        },
    });
    await settle(h);
    let sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_unknown_retain"), null);
    const unknownRow = sec.needs.find(function (e) { return e.session.id === "uowner"; });
    assert.ok(unknownRow, "unknown visibility keeps a safe navigation row");
    assert.equal(unknownRow.blocked, null);
    assert.deepEqual(archivedPendingOf(sec), []);

    failPerm = true;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "uowner" } });
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(envOf(h).partial, true, "the failed permission read keeps coverage partial");
    assert.equal(entryFor(sec, "p_unknown_retain"), null);
    assert.ok(sec.needs.find(function (e) { return e.session.id === "uowner" && e.blocked === null; }), "the retained cached unknown stays navigation-only");

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "uowner" } });
    sec = sectionsOf(h);
    assert.ok(pendingFor(sec, "p_unknown_retain"), "the cached unknown moves to archived navigation-only");
    assert.equal(entryFor(sec, "p_unknown_retain"), null);
    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "uowner" } });
    sec = sectionsOf(h);
    assert.deepEqual(archivedPendingOf(sec), []);
    assert.equal(entryFor(sec, "p_unknown_retain"), null, "unarchive never turns cached unknown into an action");
    const nav = sec.needs.find(function (e) { return e.session.id === "uowner"; });
    assert.ok(nav, "the restored unknown owner remains available for navigation");
    assert.equal(nav.blocked, null);
    await settle(h);
    sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_unknown_retain"), null, "the failed unarchive read keeps no actionable authorization");
    assert.ok(sec.needs.find(function (e) { return e.session.id === "uowner" && e.blocked === null; }));

    failPerm = false;
    ownerDetail = {
        ok: true,
        status: 200,
        json: { data: { id: "uowner", parentID: "uroot", time: { created: NOW - 200000, updated: NOW - 100000 }, location: { directory: "/work/alpha" } } },
    };
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "uowner" } });
    await settle(h);
    sec = sectionsOf(h);
    const fresh = entryFor(sec, "p_unknown_retain");
    assert.ok(fresh, "a fresh read confirms the retained request");
    assert.equal(fresh.session.id, "uroot");
    assert.deepEqual(writes(h), [], "no write occurred before the fresh confirmation");
    const env = envOf(h);
    env.decide(fresh.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "the fresh confirmed control acts once");
});

// ---------------------------------------------------------------------------------------------
// Final review regressions: typed canonical permission scope identity and unambiguous display

test("joined display scope cannot conflate resources, save and typed or delimiter arguments", async function () {
    const cases = [
        {
            name: "resources ['a, b'] vs ['a','b']",
            before: { resources: ["a, b"], save: ["/work/alpha/notes.txt"] },
            after: { resources: ["a", "b"], save: ["/work/alpha/notes.txt"] },
        },
        {
            name: "save [] vs ['none']",
            before: { resources: ["/work/alpha/notes.txt"], save: [] },
            after: { resources: ["/work/alpha/notes.txt"], save: ["none"] },
        },
        {
            name: "save ['project, *'] vs ['project','*']",
            before: { resources: ["/work/alpha/notes.txt"], save: ["project, *"] },
            after: { resources: ["/work/alpha/notes.txt"], save: ["project", "*"] },
        },
        {
            name: "boolean vs string argument",
            before: { metadata: { input: { flag: true } } },
            after: { metadata: { input: { flag: "true" } } },
        },
        {
            name: "number vs string argument",
            before: { metadata: { input: { count: 1 } } },
            after: { metadata: { input: { count: "1" } } },
        },
        {
            name: "argument delimiter collision",
            before: { metadata: { input: { a: "b: c" } } },
            after: { metadata: { input: { "a: b": "c" } } },
        },
    ];
    for (let i = 0; i < cases.length; i++) {
        const c = cases[i];
        const root = localSession("root_canon_" + i, { status: "idle" });
        const id = "p_canon_" + i;
        const permissions = [permissionItem(id, root.id, c.before)];
        const posts = [];
        const base = liveRespond([root], {
            permissions: permissions,
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        });
        const h = await booted({ sessions: [root], position: "header", respond: base });
        await settle(h);
        let env = envOf(h);
        const oldEntry = entryFor(env.sections, id);
        assert.ok(oldEntry, c.name + ": before entry renders");
        assert.equal(oldEntry.blocked.reviewOnly, false, c.name + ": canonical scope is actionable");
        const oldDisplay = JSON.stringify({ text: oldEntry.blocked.text, input: oldEntry.blocked.input });

        permissions.splice(0, 1, permissionItem(id, root.id, c.after));
        fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: root.id } });
        await settle(h);
        env = envOf(h);
        const newEntry = entryFor(env.sections, id);
        assert.ok(newEntry, c.name + ": refreshed entry renders");
        assert.notEqual(newEntry.blocked.scopeKey, oldEntry.blocked.scopeKey, c.name + ": canonical scope differs");
        const newDisplay = JSON.stringify({ text: newEntry.blocked.text, input: newEntry.blocked.input });
        assert.notEqual(newDisplay, oldDisplay, c.name + ": display is unambiguous");

        env.decide(oldEntry.blocked, "always");
        await settle(h);
        assert.equal(posts.length, 0, c.name + ": stale Always callback sends zero POSTs");

        env.decide(newEntry.blocked, "always");
        await settle(h);
        assert.equal(posts.length, 1, c.name + ": the current Always decision POSTs once");
        assert.deepEqual(posts[0].body, { decision: "always" });
    }
});

test("a canonical scope change rejects an old ambiguous retry action with zero POSTs", async function () {
    const root = localSession("root_retry_scope", { status: "idle" });
    const id = "p_retry_scope";
    const permissions = [permissionItem(id, root.id, { metadata: { input: { flag: true } } })];
    const posts = [];
    const base = liveRespond([root], {
        permissions: permissions,
        request: function (method, path, body) {
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: false, status: 500, json: null };
            }
            return { ok: false, status: 500, json: null };
        },
    });
    const h = await booted({ sessions: [root], position: "header", respond: base });
    await settle(h);
    let env = envOf(h);
    const entry = entryFor(env.sections, id);
    assert.ok(entry);

    env.decide(entry.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "the ambiguous attempt POSTs once");
    const retries = h.toasts.filter(function (t) {
        return t.kind === "show" && t.spec.actions && t.spec.actions.length > 0;
    });
    const retry = retries[retries.length - 1];
    assert.ok(retry, "the still-current readback offers a retry action");

    permissions.splice(0, 1, permissionItem(id, root.id, { metadata: { input: { flag: "true" } } }));
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: root.id } });
    await settle(h);
    env = envOf(h);
    const changed = entryFor(env.sections, id);
    assert.ok(changed);
    assert.notEqual(changed.blocked.scopeKey, entry.blocked.scopeKey);

    retry.spec.actions[0].run();
    await settle(h);
    assert.equal(posts.length, 1, "the captured Always retry cannot POST against the changed canonical scope");
});

// ---------------------------------------------------------------------------------------------
// Dedicated authorization cycle 1: restore revokes live claims; ambiguity survives stale toasts

test("unarchive events without a preceding archive revoke live permission and form claims, owner and ancestor, across a deferred failed active page", async function () {
    const cases = [
        { name: "permission owner", kind: "permission", restoreId: "rleaf" },
        { name: "permission ancestor", kind: "permission", restoreId: "rmid" },
        { name: "form owner", kind: "form", restoreId: "rleaf" },
        { name: "form ancestor", kind: "form", restoreId: "rmid" },
    ];
    for (const c of cases) {
        const root = localSession("rroot", { status: "idle" });
        const mid = localSession("rmid", { parentId: "rroot", status: "idle" });
        const leaf = localSession("rleaf", { parentId: "rmid", status: "idle" });
        const posts = [];
        let heldPage = null;
        let asked = 0;
        const over = {
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        };
        if (c.kind === "permission") {
            over.permissions = [permissionItem("p_revoke_live", "rleaf")];
        } else {
            over.forms = [formItem("f_revoke_live", "rleaf")];
        }
        const base = liveRespond([root, mid, leaf], over);
        const h = await booted({
            sessions: [root, mid, leaf],
            position: "header",
            respond: function (method, path, body) {
                if (heldPage != null && method === "GET" && path.indexOf("local:/api/session?") === 0) {
                    const held = heldPage;
                    heldPage = null;
                    asked += 1;
                    return held.promise;
                }
                return base(method, path, body);
            },
        });
        await settle(h);
        let env = envOf(h);
        const requestId = c.kind === "permission" ? "p_revoke_live" : "f_revoke_live";
        const oldEntry = entryFor(env.sections, requestId);
        assert.ok(oldEntry, c.name + ": initial pending renders");
        const oldBlocked = oldEntry.blocked;
        if (c.kind === "form") {
            env.draft(oldBlocked).typed.q = "why";
        }
        const staleAction = function () {
            env = envOf(h);
            if (c.kind === "permission") {
                env.decide(oldBlocked, "always");
            } else {
                env.submit(oldBlocked);
            }
        };
        const freshAction = function (fresh) {
            env = envOf(h);
            if (c.kind === "permission") {
                env.decide(fresh.blocked, "always");
            } else {
                env.submit(fresh.blocked);
            }
        };

        const held = deferred();
        heldPage = held;
        fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: c.restoreId } });
        let sec = sectionsOf(h);
        assert.equal(entryFor(sec, requestId), null, c.name + ": unarchive revokes the live claim without a preceding archive");
        const nav = sec.needs.find(function (e) { return e.session.id === "rleaf"; });
        assert.ok(nav, c.name + ": the revoked owner remains available for navigation");
        assert.equal(nav.blocked, null, c.name + ": revocation is navigation-only");
        assert.equal(nav.session.directory, "/work/alpha");
        staleAction();
        await settle(h);
        assert.equal(asked, 1, c.name + ": the restore-triggered active page read was deferred");
        assert.equal(posts.length, 0, c.name + ": stale callback never POSTs while the active page is deferred");
        assert.deepEqual(writes(h), [], c.name + ": restore event never writes");

        held.resolve({ ok: false, status: 500, json: null });
        await settle(h);
        sec = sectionsOf(h);
        assert.equal(envOf(h).partial, true, c.name + ": failed active page keeps coverage partial");
        assert.equal(entryFor(sec, requestId), null, c.name + ": failed active page keeps the revoked claim navigation-only");
        const failedNav = sec.needs.find(function (e) { return e.session.id === "rleaf"; });
        assert.ok(failedNav, c.name + ": failed active page retains safe navigation");
        assert.equal(failedNav.blocked, null);
        staleAction();
        await settle(h);
        assert.equal(posts.length, 0, c.name + ": stale callback never POSTs after the failed active page");
        assert.deepEqual(writes(h), [], c.name + ": no write before fresh confirmation");

        fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "rleaf" } });
        await settle(h);
        sec = sectionsOf(h);
        const fresh = entryFor(sec, requestId);
        assert.ok(fresh, c.name + ": a fresh authoritative read confirms the pending request");
        assert.notEqual(fresh.blocked, oldBlocked, c.name + ": fresh confirmation is a new authorization instance");
        staleAction();
        await settle(h);
        assert.equal(posts.length, 0, c.name + ": stale callback stays rejected after fresh confirmation");
        freshAction(fresh);
        await settle(h);
        assert.equal(posts.length, 1, c.name + ": only the new confirmed control acts");
        assert.deepEqual(patched(h), [], c.name + ": no archive PATCH occurs");
    }
});

test("History restores without a preceding archive revoke live permission and form claims, owner and ancestor, across a deferred failed active page", async function () {
    const cases = [
        { name: "permission owner", kind: "permission", restoreId: "rleaf" },
        { name: "permission ancestor", kind: "permission", restoreId: "rmid" },
        { name: "form owner", kind: "form", restoreId: "rleaf" },
        { name: "form ancestor", kind: "form", restoreId: "rmid" },
    ];
    for (const c of cases) {
        const root = localSession("rroot", { status: "idle" });
        const mid = localSession("rmid", { parentId: "rroot", status: "idle" });
        const leaf = localSession("rleaf", { parentId: "rmid", status: "idle" });
        const posts = [];
        let heldPage = null;
        let asked = 0;
        const over = {
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        };
        if (c.kind === "permission") {
            over.permissions = [permissionItem("p_revoke_hist", "rleaf")];
        } else {
            over.forms = [formItem("f_revoke_hist", "rleaf")];
        }
        const base = liveRespond([root, mid, leaf], over);
        const h = await booted({
            sessions: [root, mid, leaf],
            position: "header",
            respond: function (method, path, body) {
                if (heldPage != null && method === "GET" && path.indexOf("local:/api/session?") === 0) {
                    const held = heldPage;
                    heldPage = null;
                    asked += 1;
                    return held.promise;
                }
                return base(method, path, body);
            },
        });
        await settle(h);
        let env = envOf(h);
        const requestId = c.kind === "permission" ? "p_revoke_hist" : "f_revoke_hist";
        const oldEntry = entryFor(env.sections, requestId);
        assert.ok(oldEntry, c.name + ": initial pending renders");
        const oldBlocked = oldEntry.blocked;
        if (c.kind === "form") {
            env.draft(oldBlocked).typed.q = "why";
        }
        const staleAction = function () {
            env = envOf(h);
            if (c.kind === "permission") {
                env.decide(oldBlocked, "always");
            } else {
                env.submit(oldBlocked);
            }
        };
        const freshAction = function (fresh) {
            env = envOf(h);
            if (c.kind === "permission") {
                env.decide(fresh.blocked, "always");
            } else {
                env.submit(fresh.blocked);
            }
        };

        assert.equal(typeof recorded.restore, "function", c.name + ": History restore callback is registered");
        const held = deferred();
        heldPage = held;
        recorded.restore(c.restoreId);
        let sec = sectionsOf(h);
        assert.equal(entryFor(sec, requestId), null, c.name + ": History restore revokes the live claim without a preceding archive");
        const nav = sec.needs.find(function (e) { return e.session.id === "rleaf"; });
        assert.ok(nav, c.name + ": the revoked owner remains available for navigation");
        assert.equal(nav.blocked, null, c.name + ": revocation is navigation-only");
        assert.equal(nav.session.directory, "/work/alpha");
        staleAction();
        await settle(h);
        assert.equal(asked, 1, c.name + ": the History restore active page read was deferred");
        assert.equal(posts.length, 0, c.name + ": stale callback never POSTs while the active page is deferred");
        assert.deepEqual(writes(h), [], c.name + ": History restore navigation never writes");

        held.resolve({ ok: false, status: 500, json: null });
        await settle(h);
        sec = sectionsOf(h);
        assert.equal(envOf(h).partial, true, c.name + ": failed active page keeps coverage partial");
        assert.equal(entryFor(sec, requestId), null, c.name + ": failed active page keeps the revoked claim navigation-only");
        const failedNav = sec.needs.find(function (e) { return e.session.id === "rleaf"; });
        assert.ok(failedNav, c.name + ": failed active page retains safe navigation");
        assert.equal(failedNav.blocked, null);
        staleAction();
        await settle(h);
        assert.equal(posts.length, 0, c.name + ": stale callback never POSTs after the failed active page");
        assert.deepEqual(writes(h), [], c.name + ": no write before fresh confirmation");

        fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "rleaf" } });
        await settle(h);
        sec = sectionsOf(h);
        const fresh = entryFor(sec, requestId);
        assert.ok(fresh, c.name + ": a fresh authoritative read confirms the pending request");
        assert.notEqual(fresh.blocked, oldBlocked, c.name + ": fresh confirmation is a new authorization instance");
        staleAction();
        await settle(h);
        assert.equal(posts.length, 0, c.name + ": stale callback stays rejected after fresh confirmation");
        freshAction(fresh);
        await settle(h);
        assert.equal(posts.length, 1, c.name + ": only the new confirmed control acts");
        assert.deepEqual(patched(h), [], c.name + ": no archive PATCH occurs");
    }
});

test("ordinary same-scope refresh preserves the authorization token while unresolved ambiguity stays gated through failed readbacks", async function () {
    const root = localSession("amb_ref_root", { status: "idle" });
    const permissions = [permissionItem("p_amb_refresh", "amb_ref_root")];
    const posts = [];
    let getMode = "still";
    let permissionGets = 0;
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                permissionGets += 1;
                if (getMode === "fail") {
                    return { ok: false, status: 500, json: null };
                }
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let env = envOf(h);
    const first = entryFor(env.sections, "p_amb_refresh");
    assert.ok(first);
    env.decide(first.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "the ambiguous POST sends once");
    const retries = h.toasts.filter(function (t) {
        return t.kind === "show" && t.spec && t.spec.actions && t.spec.actions.length > 0;
    });
    const toast = retries[retries.length - 1];
    assert.ok(toast, "a successful still readback offers a retry toast");

    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "amb_ref_root" } });
    await settle(h);
    env = envOf(h);
    const refreshed = entryFor(env.sections, "p_amb_refresh");
    assert.ok(refreshed);
    assert.notEqual(refreshed.blocked, first.blocked, "a normal read creates a fresh entry object");

    getMode = "fail";
    const getsBeforeRetry = permissionGets;
    toast.spec.actions[0].run();
    await settle(h);
    assert.equal(permissionGets, getsBeforeRetry + 1, "the refreshed retry action performs its exact validation GET");
    assert.equal(posts.length, 1, "the toast retry's failed readback never POSTs and keeps ambiguity");
    env = envOf(h);
    const direct = entryFor(env.sections, "p_amb_refresh");
    assert.ok(direct);
    env.decide(direct.blocked, "once");
    await settle(h);
    assert.equal(posts.length, 1, "a direct click after unresolved ambiguity still gates on a failed readback");

    getMode = "still";
    env.decide(direct.blocked, "reject");
    await settle(h);
    assert.equal(posts.length, 2, "successful exact validation followed by dispatch releases the old gate");
    assert.deepEqual(posts[1].body, { decision: "reject" });
});

test("archive and restore rotate authorization and stale toasts never clear unresolved ambiguity", async function () {
    const root = localSession("amb_arch_root", { status: "idle" });
    const child = localSession("amb_arch_child", { parentId: "amb_arch_root", status: "idle" });
    const permissions = [permissionItem("p_amb_arch", "amb_arch_child")];
    const posts = [];
    let getMode = "still";
    const base = liveRespond([root, child], { permissions: permissions });
    const h = await booted({
        sessions: [root, child],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                if (getMode === "fail") {
                    return { ok: false, status: 500, json: null };
                }
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let env = envOf(h);
    const first = entryFor(env.sections, "p_amb_arch");
    assert.ok(first);
    const oldBlocked = first.blocked;
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 1);
    const retries = h.toasts.filter(function (t) {
        return t.kind === "show" && t.spec && t.spec.actions && t.spec.actions.length > 0;
    });
    const toast = retries[retries.length - 1];
    assert.ok(toast);

    fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "amb_arch_child" } });
    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "amb_arch_child" } });
    await settle(h);
    env = envOf(h);
    const fresh = entryFor(env.sections, "p_amb_arch");
    assert.ok(fresh, "a fresh read after archive/restore confirms the pending request");
    assert.notEqual(fresh.blocked, oldBlocked, "authority loss rotates the authorization instance");
    assert.equal(fresh.session.id, "amb_arch_root");

    getMode = "fail";
    toast.spec.actions[0].run();
    await settle(h);
    assert.equal(posts.length, 1, "a stale toast after restore never consumes ambiguity or POSTs");
    env.decide(oldBlocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "the old pre-restore callback stays rejected");
    env.decide(fresh.blocked, "once");
    await settle(h);
    assert.equal(posts.length, 1, "a direct click after restore still gates on the failed readback");

    getMode = "still";
    env.decide(fresh.blocked, "reject");
    await settle(h);
    assert.equal(posts.length, 2, "successful exact validation and dispatch releases the gate");
    assert.deepEqual(posts[1].body, { decision: "reject" });
});

// ---------------------------------------------------------------------------------------------
// Dedicated authorization cycle 2: readback authority fencing and retained negative reads

test("a gated ambiguous retry's stale empty readback is inert and cannot tombstone a freshly restored request", async function () {
    const root = localSession("rb_gated_root", { status: "idle" });
    const permissions = [permissionItem("p_rb_gated", "rb_gated_root")];
    const posts = [];
    let permissionGets = 0;
    let heldGet = null;
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                permissionGets += 1;
                if (heldGet != null) {
                    const d = heldGet;
                    heldGet = null;
                    return d.promise;
                }
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let env = envOf(h);
    const first = entryFor(env.sections, "p_rb_gated");
    assert.ok(first);
    env.decide(first.blocked, "always");
    await settle(h);
    assert.equal(posts.length, 1, "the ambiguous POST sends once");
    const retries = h.toasts.filter(function (t) {
        return t.kind === "show" && t.spec && t.spec.actions && t.spec.actions.length > 0;
    });
    const toast = retries[retries.length - 1];
    assert.ok(toast, "a still readback offers a retry action");

    const held = deferred();
    heldGet = held;
    const getsBeforeRetry = permissionGets;
    toast.spec.actions[0].run();
    await tick();
    assert.equal(permissionGets, getsBeforeRetry + 1, "the gated retry starts its validation GET");
    assert.equal(posts.length, 1, "no POST occurs before the deferred readback answers");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "rb_gated_root" } });
    await settle(h);
    env = envOf(h);
    const fresh = entryFor(env.sections, "p_rb_gated");
    assert.ok(fresh, "restore followed by a fresh read confirms the same request");
    assert.notEqual(fresh.blocked.auth, first.blocked.auth, "restore rotates the request authorization token");

    held.resolve({ ok: true, status: 200, json: { data: [] } });
    await settle(h);
    assert.equal(posts.length, 1, "the stale empty readback never POSTs");
    env = envOf(h);
    const survived = entryFor(env.sections, "p_rb_gated");
    assert.ok(survived, "the stale readback cannot tombstone the freshly restored request");

    const getsBeforeClick = permissionGets;
    const finalGet = deferred();
    heldGet = finalGet;
    env.decide(survived.blocked, "reject");
    await tick();
    assert.ok(permissionGets > getsBeforeClick, "the unresolved ambiguity gate still requires an exact validation GET");
    assert.equal(posts.length, 1, "no POST occurs while the exact validation GET is deferred");
    finalGet.resolve({ ok: true, status: 200, json: { data: permissions } });
    await settle(h);
    assert.equal(posts.length, 2, "only after exact validation does the fresh decision dispatch");
    assert.deepEqual(posts[1].body, { decision: "reject" });
});

test("an ambiguous POST's stale empty readback is inert and cannot tombstone a freshly restored request", async function () {
    const root = localSession("rb_post_root", { status: "idle" });
    const permissions = [permissionItem("p_rb_post", "rb_post_root")];
    const posts = [];
    let permissionGets = 0;
    let heldGet = null;
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                permissionGets += 1;
                if (heldGet != null) {
                    const d = heldGet;
                    heldGet = null;
                    return d.promise;
                }
                return { ok: true, status: 200, json: { data: permissions } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: false, status: 500, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    let env = envOf(h);
    const first = entryFor(env.sections, "p_rb_post");
    assert.ok(first);

    const held = deferred();
    heldGet = held;
    const getsBeforeDecide = permissionGets;
    env.decide(first.blocked, "once");
    await tick();
    assert.equal(posts.length, 1, "the ambiguous POST sends once");
    assert.equal(permissionGets, getsBeforeDecide + 1, "the ambiguous outcome starts its readback GET");
    assert.equal(heldGet, null, "the readback GET is deferred before restore");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "rb_post_root" } });
    await settle(h);
    env = envOf(h);
    const fresh = entryFor(env.sections, "p_rb_post");
    assert.ok(fresh, "restore followed by a fresh read confirms the same request");
    assert.notEqual(fresh.blocked.auth, first.blocked.auth, "restore rotates the request authorization token");

    held.resolve({ ok: true, status: 200, json: { data: [] } });
    await settle(h);
    assert.equal(posts.length, 1, "the stale empty readback never POSTs");
    env = envOf(h);
    const survived = entryFor(env.sections, "p_rb_post");
    assert.ok(survived, "the stale readback cannot tombstone the freshly restored request");

    const getsBeforeClick = permissionGets;
    const finalGet = deferred();
    heldGet = finalGet;
    env.decide(survived.blocked, "reject");
    await tick();
    assert.ok(permissionGets > getsBeforeClick, "the unresolved ambiguity gate still requires an exact validation GET");
    assert.equal(posts.length, 1, "no POST occurs while the exact validation GET is deferred");
    finalGet.resolve({ ok: true, status: 200, json: { data: permissions } });
    await settle(h);
    assert.equal(posts.length, 2, "only after exact validation does the fresh decision dispatch");
    assert.deepEqual(posts[1].body, { decision: "reject" });
});

test("a pre-restore read's covered empty pending result cannot drop a restored navigation-only row before a failed fresh scan", async function () {
    const root = localSession("neg_restore_root", { status: "idle" });
    const permissions = [permissionItem("p_neg_restore", "neg_restore_root")];
    let emptyPending = false;
    let failPage = false;
    let heldPage = null;
    let pageGets = 0;
    const base = liveRespond([root], { permissions: permissions });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/session?") === 0) {
                pageGets += 1;
                if (heldPage != null) {
                    const d = heldPage;
                    heldPage = null;
                    return d.promise;
                }
                if (failPage) {
                    return { ok: false, status: 500, json: null };
                }
                return base(method, path, body);
            }
            if (method === "GET" && path.indexOf("local:/api/permission/request") === 0) {
                return { ok: true, status: 200, json: { data: emptyPending ? [] : permissions } };
            }
            if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                return { ok: true, status: 200, json: { data: [] } };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    assert.ok(entryFor(sectionsOf(h), "p_neg_restore"), "the live pending request renders first");

    const held = deferred();
    heldPage = held;
    emptyPending = true;
    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: "neg_restore_root" } });
    await tick();
    assert.equal(pageGets, 2, "the pre-restore read is in flight at the active page");

    fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: "neg_restore_root" } });
    let sec = sectionsOf(h);
    assert.equal(entryFor(sec, "p_neg_restore"), null, "restore revokes the live claim before any fresh read");
    const nav = sec.needs.find(function (e) { return e.session.id === "neg_restore_root"; });
    assert.ok(nav, "the restored owner remains available for navigation");
    assert.equal(nav.blocked, null);

    failPage = true;
    held.resolve({ ok: true, status: 200, json: { data: [root] } });
    await settle(h);
    await settle(h);
    const env = envOf(h);
    sec = env.sections;
    assert.equal(env.partial, true, "the failed fresh scan keeps coverage partial");
    const restoredNav = sec.needs.find(function (e) { return e.session.id === "neg_restore_root"; });
    assert.ok(restoredNav, "the covered empty result from the pre-restore read cannot drop the restored row");
    assert.equal(restoredNav.blocked, null, "the retained row stays navigation-only after the failed fresh scan");
});

// ---------------------------------------------------------------------------------------------
// Intent tests: visual focus, preserved draft and authorization are decoupled

test("a held focusCard across restore and rerender never arms the preserved form draft until deliberate edit", async function () {
    const root = localSession("root_held_focus", { status: "idle" });
    const form = formItem("form_held_focus", "root_held_focus", {
        title: "Held focus",
        fields: [{ key: "reply", type: "text", title: "Reply" }],
    });
    const posts = [];
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: liveRespond([root], {
            forms: [form],
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        }),
    });
    await settle(h);
    h.popover.open = true;
    let env = envOf(h);
    const first = entryFor(env.sections, "form_held_focus");
    assert.ok(first);

    h.task.holdDelays(function (seconds) { return seconds === 0.05; });
    env.enterCard(first);
    assert.equal(h.task.heldDelays.length, 1, "the 50 ms focusCard callback is deferred");
    const field = h.editors[1];
    field.SetText("cached before restore");
    const oldSubmitted = field.listeners.submitted.slice();

    recorded.restore("root_held_focus");
    await settle(h);
    env = envOf(h);
    const fresh = entryFor(env.sections, "form_held_focus");
    assert.ok(fresh, "a fresh read confirms the form");
    assert.notEqual(fresh.blocked.auth, first.blocked.auth, "restore rotates the form authorization");
    assert.equal(field.Text(), "cached before restore", "the shared editor keeps the draft across rerender");
    assert.equal(env.draft(fresh.blocked).typed.reply, "cached before restore", "the stored draft is preserved");
    env = envOf(h);
    assert.equal(field.Text(), "cached before restore", "a second rerender still shows only the preserved draft");

    field.Blur();
    assert.equal(field.Focused(), false, "precondition: the answer field is not focused before the stale callback");
    h.task.releaseDelays();
    await tick();
    assert.equal(field.Focused(), false, "a stale released focusCard does not transfer visual focus after restore");

    field.Focus();
    assert.equal(field.Focused(), true, "the mock editor can take visual focus deliberately");
    for (const fn of field.listeners.focus) {
        fn(true);
    }
    env.keepFocus(field);
    await settle(h);
    assert.equal(posts.length, 0, "Focus, FocusChanged and keepFocus do not arm the preserved draft");

    for (const fn of oldSubmitted) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 0, "an old Submitted listener never submits the preserved draft");

    field.SetText("deliberate after restore");
    for (const fn of oldSubmitted) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 0, "an old Submitted listener stays inert when replayed after a fresh edit arms the current binding");
    for (const fn of field.listeners.submitted.slice()) {
        fn();
    }
    await settle(h);
    assert.equal(posts.length, 1, "a deliberate edit after restore submits exactly once through the current Enter");
    assert.deepEqual(posts[0].body, { answer: { reply: "deliberate after restore" } });
});

test("preserved draft explicit current Send validates a matching fresh pending GET then posts once", async function () {
    const root = localSession("root_draft_send", { status: "idle" });
    const form = formItem("form_draft_send", "root_draft_send", {
        title: "Draft send",
        fields: [{ key: "reply", type: "text", title: "Reply" }],
    });
    const forms = [form];
    const posts = [];
    const log = [];
    const base = liveRespond([root], { forms: forms });
    const h = await booted({
        sessions: [root],
        position: "header",
        respond: function (method, path, body) {
            log.push({ method: method, path: path, body: body });
            if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                return { ok: true, status: 200, json: { data: forms } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    h.popover.open = true;
    let env = envOf(h);
    const first = entryFor(env.sections, "form_draft_send");
    assert.ok(first);
    env.enterCard(first);
    await tick();
    const field = h.editors[1];
    field.SetText("preserved draft");
    recorded.restore("root_draft_send");
    await settle(h);
    env = envOf(h);
    const fresh = entryFor(env.sections, "form_draft_send");
    assert.ok(fresh, "a fresh read confirms the form");
    assert.notEqual(fresh.blocked.auth, first.blocked.auth);
    assert.equal(field.Text(), "preserved draft", "the draft is preserved across restore and rerender");

    const before = log.length;
    env.submit(fresh.blocked);
    await settle(h);
    const sent = log.slice(before);
    const postAt = sent.findIndex(function (r) { return r.method === "POST"; });
    assert.ok(postAt !== -1, "the validated send posts once");
    const validationAt = sent.slice(0, postAt).findIndex(function (r) {
        return r.method === "GET"
            && r.path.indexOf("local:/api/form?location%5Bdirectory%5D=%2Fwork%2Falpha") === 0;
    });
    assert.ok(validationAt !== -1, "explicit Send validates a matching fresh pending GET before posting");
    assert.equal(posts.length, 1, "exactly one POST follows the successful validation");
    assert.equal(posts[0].path, "local:/api/session/root_draft_send/form/form_draft_send/reply");
    assert.deepEqual(posts[0].body, { answer: { reply: "preserved draft" } });
});

test("preserved draft explicit Send refuses stale callbacks, answered, failed, changed-scope or re-archived validation with zero POSTs", async function () {
    for (const mode of ["stale", "answered", "failed", "changed", "rearchived"]) {
        const root = localSession("root_guard_" + mode, { status: "idle" });
        const form = formItem("form_guard_" + mode, root.id, {
            title: "Guard " + mode,
            fields: [{ key: "reply", type: "text", title: "Reply" }],
        });
        const forms = [form];
        const posts = [];
        let formGets = 0;
        let armed = false;
        let failValidation = false;
        let heldGet = null;
        const base = liveRespond([root], { forms: forms });
        const h = await booted({
            sessions: [root],
            position: "header",
            respond: function (method, path, body) {
                if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                    formGets += 1;
                    if (heldGet != null) {
                        const d = heldGet;
                        heldGet = null;
                        return d.promise;
                    }
                    if (armed && failValidation) {
                        return { ok: false, status: 500, json: null };
                    }
                    if (armed && mode === "answered") {
                        return { ok: true, status: 200, json: { data: [] } };
                    }
                    if (armed && mode === "changed") {
                        return { ok: true, status: 200, json: { data: [Object.assign({}, form, { title: "Changed scope" })] } };
                    }
                    return { ok: true, status: 200, json: { data: forms } };
                }
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return base(method, path, body);
            },
        });
        await settle(h);
        h.popover.open = true;
        let env = envOf(h);
        const first = entryFor(env.sections, "form_guard_" + mode);
        assert.ok(first, mode + ": the form is initially actionable");
        const oldBlocked = first.blocked;
        env.enterCard(first);
        await tick();
        const field = h.editors[1];
        field.SetText("keeper");
        const oldSubmitted = field.listeners.submitted.slice();

        recorded.restore(root.id);
        await settle(h);
        env = envOf(h);
        const fresh = entryFor(env.sections, "form_guard_" + mode);
        assert.ok(fresh, mode + ": fresh read confirms the form");
        assert.notEqual(fresh.blocked.auth, oldBlocked.auth, mode + ": restore rotates authorization");
        assert.equal(field.Text(), "keeper", mode + ": the draft is preserved before the explicit Send");

        if (mode === "stale") {
            env.submit(oldBlocked);
            for (const fn of oldSubmitted) {
                fn();
            }
            await settle(h);
            assert.equal(posts.length, 0, mode + ": stale callbacks never POST");
            continue;
        }
        armed = true;
        const getsBefore = formGets;
        if (mode === "rearchived") {
            const held = deferred();
            heldGet = held;
            env.submit(fresh.blocked);
            await tick();
            assert.ok(formGets > getsBefore, mode + ": the explicit Send starts its validation GET");
            assert.equal(posts.length, 0, mode + ": no POST occurs while validation is deferred");
            fire(h, "session.archived", { type: "session.archived", serverId: "local", data: { sessionID: root.id } });
            assert.equal(entryFor(sectionsOf(h), "form_guard_" + mode), null, mode + ": re-archive revokes the live claim");
            held.resolve({ ok: true, status: 200, json: { data: forms } });
            await settle(h);
            assert.equal(posts.length, 0, mode + ": a re-archive during validation POSTs nothing");
            continue;
        }
        failValidation = mode === "failed";
        env.submit(fresh.blocked);
        await settle(h);
        assert.ok(formGets > getsBefore, mode + ": the explicit Send validates against fresh pending");
        const reason = mode === "answered"
            ? "an already answered request"
            : mode === "changed"
                ? "a changed validation scope"
                : "a failed validation";
        assert.equal(posts.length, 0, mode + ": " + reason + " never POSTs");
    }
});

test("a restored draft keeps its fresh-validation requirement across 256 distinct other validation marks", async function () {
    const rootA = localSession("root_marks_a", { status: "idle" });
    const formA = formItem("form_marks_a", rootA.id, {
        title: "Draft A",
        fields: [{ key: "reply", type: "text", title: "Reply" }],
    });
    const otherRoots = [];
    const forms = [formA];
    for (let i = 0; i < 256; i++) {
        const other = localSession("root_marks_" + i, { status: "idle" });
        otherRoots.push(other);
        forms.push(formItem("form_marks_" + i, other.id, {
            title: "Other " + i,
            fields: [{ key: "reply", type: "text", title: "Reply" }],
        }));
    }
    const roots = [rootA].concat(otherRoots);
    const posts = [];
    let formGets = 0;
    let failValidation = false;
    const base = liveRespond(roots, { forms: forms });
    const h = await booted({
        sessions: roots,
        position: "header",
        respond: function (method, path, body) {
            if (method === "GET" && path.indexOf("local:/api/form") === 0) {
                formGets += 1;
                if (failValidation) {
                    return { ok: false, status: 500, json: null };
                }
                return { ok: true, status: 200, json: { data: forms } };
            }
            if (method === "POST") {
                posts.push({ path: path, body: body });
                return { ok: true, status: 204, json: null };
            }
            return base(method, path, body);
        },
    });
    await settle(h);
    h.popover.open = true;
    let env = envOf(h);
    const first = entryFor(env.sections, "form_marks_a");
    assert.ok(first);
    env.enterCard(first);
    await tick();
    const field = h.editors[1];
    field.SetText("draft A");

    recorded.restore(rootA.id);
    await settle(h);
    env = envOf(h);
    assert.ok(entryFor(env.sections, "form_marks_a"), "restore confirms draft A's form");
    assert.equal(field.Text(), "draft A", "restore preserves draft A");

    for (const other of otherRoots) {
        fire(h, "session.unarchived", { type: "session.unarchived", serverId: "local", data: { sessionID: other.id } });
    }
    await settle(h);
    await settle(h);

    fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: rootA.id } });
    await settle(h);
    env = envOf(h);
    const fresh = entryFor(env.sections, "form_marks_a");
    assert.ok(fresh, "draft A's form refreshes after the other validation marks");
    assert.equal(field.Text(), "draft A", "draft A is still preserved before explicit Send");

    failValidation = true;
    const getsBefore = formGets;
    env.submit(fresh.blocked);
    await settle(h);
    assert.ok(formGets > getsBefore, "explicit Send validates draft A against fresh pending");
    assert.equal(posts.length, 0, "a failed validation never POSTs draft A after 256 other validation marks");
});

test("Server.Connected(false) revokes live pending and fences stale reads; reconnect true needs fresh confirmation and old handlers stay inert", async function () {
    for (const kind of ["permission", "form"]) {
        const root = localSession("root_conn_" + kind, { status: "idle" });
        const requestId = kind === "permission" ? "p_conn_" + kind : "f_conn_" + kind;
        const posts = [];
        let pageGets = 0;
        let heldPage = null;
        let servePending = true;
        const over = {
            request: function (method, path, body) {
                if (method === "POST") {
                    posts.push({ path: path, body: body });
                    return { ok: true, status: 204, json: null };
                }
                return { ok: false, status: 500, json: null };
            },
        };
        if (kind === "permission") {
            over.permissions = [permissionItem(requestId, root.id)];
        } else {
            over.forms = [formItem(requestId, root.id, {
                title: "Connection form",
                fields: [{ key: "reply", type: "text", title: "Reply" }],
            })];
        }
        const base = liveRespond([root], over);
        const h = await booted({
            sessions: [root],
            position: "header",
            respond: function (method, path, body) {
                if (method === "GET" && path.indexOf("local:/api/session?") === 0) {
                    pageGets += 1;
                    if (heldPage != null) {
                        const d = heldPage;
                        heldPage = null;
                        return d.promise;
                    }
                    return base(method, path, body);
                }
                if (method === "GET") {
                    const pendingPath = kind === "permission" ? "local:/api/permission/request" : "local:/api/form";
                    if (path.indexOf(pendingPath) === 0) {
                        if (!servePending) {
                            return { ok: true, status: 200, json: { data: [] } };
                        }
                        return base(method, path, body);
                    }
                }
                return base(method, path, body);
            },
        });
        await settle(h);
        h.popover.open = true;
        let env = envOf(h);
        const first = entryFor(env.sections, requestId);
        assert.ok(first, kind + ": the pending request renders");
        const oldBlocked = first.blocked;
        let field = null;
        let oldSubmitted = [];
        if (kind === "form") {
            env.enterCard(first);
            await tick();
            field = h.editors[1];
            field.SetText("draft on connection");
            oldSubmitted = field.listeners.submitted.slice();
        }

        const held = deferred();
        heldPage = held;
        const beforeInFlight = pageGets;
        fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: root.id } });
        await tick();
        assert.equal(pageGets, beforeInFlight + 1, kind + ": a read is in flight before disconnect");

        h.fireConnected(false);
        let sec = sectionsOf(h);
        assert.equal(entryFor(sec, requestId), null, kind + ": disconnect revokes the live claim at once");
        const nav = sec.needs.find(function (e) { return e.session.id === root.id; });
        assert.ok(nav, kind + ": the disconnected owner remains available for navigation");
        assert.equal(nav.blocked, null, kind + ": disconnect is navigation-only");
        const oldAction = function () {
            env = envOf(h);
            if (kind === "permission") {
                env.decide(oldBlocked, "always");
            } else {
                env.submit(oldBlocked);
            }
        };
        oldAction();
        for (const fn of oldSubmitted) {
            fn();
        }
        await settle(h);
        assert.equal(posts.length, 0, kind + ": old handlers never POST after disconnect");

        held.resolve({ ok: true, status: 200, json: { data: [root] } });
        await settle(h);
        await settle(h);
        sec = sectionsOf(h);
        assert.equal(entryFor(sec, requestId), null, kind + ": the in-flight read across disconnect cannot publish actionable pending");
        assert.equal(envOf(h).partial, true, kind + ": the fenced read keeps coverage partial");
        oldAction();
        await settle(h);
        assert.equal(posts.length, 0, kind + ": stale handlers stay inert after the fenced read");

        servePending = false;
        h.fireConnected(true);
        await settle(h);
        sec = sectionsOf(h);
        assert.equal(entryFor(sec, requestId), null, kind + ": reconnect true alone never revives cached authorization");
        oldAction();
        for (const fn of oldSubmitted) {
            fn();
        }
        await settle(h);
        assert.equal(posts.length, 0, kind + ": old handlers stay inert across reconnect true");

        servePending = true;
        fire(h, "session.viewed", { type: "session.viewed", serverId: "local", data: { sessionID: root.id } });
        await settle(h);
        sec = sectionsOf(h);
        const fresh = entryFor(sec, requestId);
        assert.ok(fresh, kind + ": a fresh read after reconnect confirms the pending request");
        assert.notEqual(fresh.blocked.auth, oldBlocked.auth, kind + ": reconnect confirmation rotates authorization");
        oldAction();
        for (const fn of oldSubmitted) {
            fn();
        }
        await settle(h);
        assert.equal(posts.length, 0, kind + ": old handlers stay inert after fresh confirmation");
        env = envOf(h);
        if (kind === "permission") {
            env.decide(fresh.blocked, "always");
        } else {
            env.enterCard(entryFor(env.sections, requestId));
            await tick();
            const freshField = h.editors[1];
            freshField.SetText("after reconnect");
            env = envOf(h);
            env.submit(fresh.blocked);
        }
        await settle(h);
        assert.equal(posts.length, 1, kind + ": only the fresh confirmed control posts once");
    }
});

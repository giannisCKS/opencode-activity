// Behavioural checks for where the popover puts its list and the room it keeps for the reply
// card, per button placement. The sidebar placement opens beside the divider on the sidebar's
// right, so the room for the card must sit on the list's right and the card must meet the list's
// right edge; every other placement keeps the room on the left, as before.
//
// The same file runs against a tree by pointing PLUGIN_DIR at it:
//   node --test tests/inbox-placement.test.cjs
//   PLUGIN_DIR=/path/to/installed/plugin node --test tests/inbox-placement.test.cjs
//
// No Rune host: `@opencode/ui` is stubbed with node factories, and `@self/view` in the init run is
// a recorder, so the test reads the environment the plugin hands its view and the host's toggle
// spec rather than a drawing.

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const PLUGIN = process.env.PLUGIN_DIR ? path.resolve(process.env.PLUGIN_DIR) : path.resolve(__dirname, "..");
const NOW = 1765000000000;

// ---------------------------------------------------------------------------------------------
// Stubs

function node(kind, props, children) {
    return { kind: kind, props: props || {}, children: (children || []).filter(function (c) { return c != null && c !== false; }) };
}

function factory(kind) {
    return function (a, b, c) {
        if (Array.isArray(a) || a == null) {
            return node(kind, {}, a);
        }
        if (Array.isArray(b) || b == null) {
            return node(kind, a, b);
        }
        return node(kind, Object.assign({}, a, b), c);
    };
}

const ui = {
    row: factory("row"),
    col: factory("col"),
    box: factory("box"),
    frame: factory("frame"),
    text: function (text, props) { return node("text", Object.assign({}, props || {}, { text: text })); },
    icon: function (name, props) { return node("icon", Object.assign({}, props || {}, { name: name })); },
    field: function (props) { return node("field", props); },
    button: function (props) { return node("button", props); },
    loader: function (props) { return node("loader", props); },
    divider: function () { return node("divider"); },
};

const originalLoad = Module._load;
const recorded = { envs: [] };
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
    if (request === "@self/reply") {
        return require(path.join(PLUGIN, "reply.js"));
    }
    if (request === "@self/hover") {
        return require(path.join(PLUGIN, "hover.js"));
    }
    if (request === "@self/view") {
        // A recorder: the init run only needs the environment it builds and its key.
        return {
            key: function (e) { return e.session.serverId + ":" + e.session.id; },
            render: function (_v, env) {
                recorded.envs.push(env);
                return node("stub-view", {});
            },
        };
    }
    if (request === "@self/history-entry") {
        return function () {};
    }
    return originalLoad.call(this, request, parent, isMain);
};

// ---------------------------------------------------------------------------------------------
// The view run (real view.js)

const view = require(path.join(PLUGIN, "view.js"));

const I18n = {
    T: function (key, args) {
        if (args == null) {
            return key;
        }
        return key + " " + JSON.stringify(args);
    },
    Locale: function () { return { id: "en" }; },
};

function permissionEntry(id) {
    return {
        session: { id: id, serverId: "local", title: "Session " + id, directory: "/work/alpha" },
        status: "approval",
        since: NOW - 60000,
        unread: false,
        blocked: { kind: "permission", id: "p1", text: "Write the file", input: [] },
    };
}

function workingEntry(id) {
    return {
        session: { id: id, serverId: "local", title: "Session " + id, directory: "/work/alpha" },
        status: "working",
        since: NOW - 60000,
        unread: false,
    };
}

// The fields the view reads from its environment; only what this draw touches is filled.
function envFor(over) {
    const e = permissionEntry("needs0");
    const base = {
        I18n: I18n,
        sections: { needs: [e], working: [], recent: [], archivedPending: [], unread: 0 },
        now: NOW,
        query: "",
        filter: { Text: function () { return ""; }, Focused: function () { return false; }, Focus: function () {}, Blur: function () {} },
        hovered: "local:needs0",
        serverName: function () { return "This server"; },
        open: function () {},
        hover: function () {},
        hoverList: function () {},
        hoverCard: function () {},
        dismiss: function () {},
        answers: [],
        tab: function () { return 1; },
        setTab: function () {},
        advance: function () {},
        answered: function () { return false; },
        typedIndex: function () { return 1; },
        // The card's top is frozen where it first showed.
        cardTop: function (_k, top) { return top; },
        focusAnswer: function () {},
        keepFocus: function () {},
        enterCard: function () {},
        leaveCard: function () {},
        draft: function () { return { picks: Object.create(null), typed: Object.create(null) }; },
        answer: function () { return null; },
        sending: { kind: "idle" },
        pick: function () {},
        submit: function () {},
        decide: function () {},
        archive: function () {},
        openRecentRange: function () {},
        extra: {},
        archiving: false,
    };
    return Object.assign(base, over || {});
}

function viewStub() {
    return {
        Handler: function (fn) { return fn; },
        key: function (e) { return e.session.serverId + ":" + e.session.id; },
    };
}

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

// The room the popover always keeps, and the width of the card it keeps it for.
const HOVER_W = 340;

test("the default placement keeps the card room on the list's left, unchanged", function () {
    const tree = view.render(viewStub(), envFor());

    const root = byKey(tree, "inbox-pill-root");
    assert.ok(root, "the root is drawn");
    assert.equal(root.props.pl, HOVER_W, "the card's room is the root's left padding");
    assert.equal(root.props.pr, undefined, "nothing is reserved on the right");
    assert.equal(root.props.align, "start");
    assert.equal(root.kind, "row");

    // The list first, then its room, so the card draws over the list's edge (Rune's flyouts).
    assert.equal(root.children.length, 2);
    assert.equal(root.children[0].props.key, "inbox-pill-card");
    assert.equal(root.children[1].props.key, "inbox-pill-hover-slot");

    const slot = byKey(tree, "inbox-pill-hover-slot");
    assert.equal(slot.props.w, HOVER_W);
    assert.deepEqual(slot.props.pin, { top: 0, left: 0 }, "the room is pinned to the left edge");

    // The card meets the list's left edge and grows away from it.
    const card = byKey(tree, "inbox-pill-hover-pin-local:needs0");
    assert.ok(card, "a blocked row's card is drawn");
    assert.equal(card.props.pin.right, 0, "the card's right edge meets the list's left edge");
    assert.equal(card.props.pin.left, undefined, "not pinned to the room's own left edge");
    assert.equal(typeof card.props.pin.top, "number");
});

test("the sidebar placement mirrors the room to the list's right and the card meets its right edge", function () {
    const tree = view.render(viewStub(), envFor({ sidebar: true }));

    const root = byKey(tree, "inbox-pill-root");
    assert.ok(root);
    assert.equal(root.props.pr, HOVER_W, "the card's room is the root's right padding");
    assert.equal(root.props.pl, undefined, "the list is no longer pushed in from the left");
    assert.equal(root.props.align, "start");
    assert.equal(root.kind, "row");

    // Same identities and order: the list first, then the room.
    assert.equal(root.children.length, 2);
    assert.equal(root.children[0].props.key, "inbox-pill-card");
    assert.equal(root.children[1].props.key, "inbox-pill-hover-slot");

    const slot = byKey(tree, "inbox-pill-hover-slot");
    assert.equal(slot.props.w, HOVER_W);
    assert.deepEqual(slot.props.pin, { top: 0, right: 0 }, "the room is pinned to the right edge");

    const card = byKey(tree, "inbox-pill-hover-pin-local:needs0");
    assert.ok(card);
    assert.equal(card.props.pin.left, 0, "the card's left edge meets the list's right edge");
    assert.equal(card.props.pin.right, undefined, "not pinned to the room's own right edge");
    assert.equal(typeof card.props.pin.top, "number");
});

test("the sidebar placement draws the same list and card content, only its side changes", function () {
    const left = view.render(viewStub(), envFor());
    const right = view.render(viewStub(), envFor({ sidebar: true }));

    // The list node itself is untouched: same key, same width, same rows.
    const listL = byKey(left, "inbox-pill-card");
    const listR = byKey(right, "inbox-pill-card");
    assert.deepEqual(Object.keys(listL.props).sort(), Object.keys(listR.props).sort());
    assert.equal(listR.props.w, listL.props.w);
    assert.equal(listR.children.length, listL.children.length);

    // The card keeps its width and height; only its pin flips side.
    const cardL = byKey(left, "inbox-pill-hover-pin-local:needs0");
    const cardR = byKey(right, "inbox-pill-hover-pin-local:needs0");
    const innerL = cardL.children[0];
    const innerR = cardR.children[0];
    assert.equal(innerR.props.w, innerL.props.w, "the card keeps its width");
    assert.equal(innerR.props.maxH, innerL.props.maxH, "the card keeps its height limit");
    assert.equal(innerR.props.key, innerL.props.key, "the card keeps its identity");
    assert.equal(innerR.children.length, innerL.children.length);
});

test("the room is kept with no card shown, in both placements, so nothing moves", function () {
    // Nothing hovered: no card at all, and the room still holds its ground on the same side.
    for (const sidebar of [false, true]) {
        const tree = view.render(viewStub(), envFor({ sidebar: sidebar, hovered: null }));
        const root = byKey(tree, "inbox-pill-root");
        const slot = byKey(tree, "inbox-pill-hover-slot");
        assert.ok(slot, "the room is drawn with no card");
        assert.deepEqual(slot.children, []);
        if (sidebar) {
            assert.equal(root.props.pr, HOVER_W);
            assert.equal(root.props.pl, undefined);
        } else {
            assert.equal(root.props.pl, HOVER_W);
            assert.equal(root.props.pr, undefined);
        }
    }

    // A row with no card (working) keeps the room the same way: the layout is the same shape.
    for (const sidebar of [false, true]) {
        const w = workingEntry("work0");
        const tree = view.render(viewStub(), envFor({
            sidebar: sidebar,
            sections: { needs: [], working: [w], recent: [], archivedPending: [], unread: 0 },
            hovered: "local:work0",
        }));
        const root = byKey(tree, "inbox-pill-root");
        assert.equal(byKey(tree, "inbox-pill-hover-pin-local:work0"), undefined, "a working row draws no card");
        if (sidebar) {
            assert.equal(root.props.pr, HOVER_W);
            assert.equal(root.props.pl, undefined);
        } else {
            assert.equal(root.props.pl, HOVER_W);
            assert.equal(root.props.pr, undefined);
        }
    }
});

test("the room's press target and role are the same on either side", function () {
    for (const sidebar of [false, true]) {
        const tree = view.render(viewStub(), envFor({ sidebar: sidebar }));
        const slot = byKey(tree, "inbox-pill-hover-slot");
        // A press beside the list closes the popover, and it is no Tab stop.
        assert.equal(slot.props.role, "group");
        assert.equal(slot.props.focusable, false);
        assert.equal(typeof slot.props.onPress, "function");
        assert.equal(slot.props.h, "full");
    }
});

test("a navigation-only entry with no blocked payload draws safely and offers no inline reply controls", function () {
    const nav = {
        session: { id: "ghost", serverId: "local", title: "Ghost session", directory: "/work/alpha" },
        status: "approval",
        since: NOW - 60000,
        unread: false,
        blocked: null,
    };
    const opened = [];
    const tree = view.render(viewStub(), envFor({
        sections: { needs: [nav], working: [], recent: [], archivedPending: [], unread: 0 },
        hovered: "local:ghost",
        open: function (e) { opened.push(e.session.id); },
    }));
    const row = byKey(tree, "row-local:ghost");
    assert.ok(row, "the uncertain row draws");
    assert.match(row.props.label, /waiting\.permission/, "the row still says it is waiting");

    const card = byKey(tree, "inbox-pill-hover-pin-local:ghost");
    assert.ok(card, "the context card draws safely with a null blocked payload");
    const nodes = all(card);
    const keys = nodes.map(function (n) { return n.props && n.props.key; }).filter(Boolean);
    assert.equal(keys.includes("ans-open"), true, "the card offers navigation only");
    for (const key of ["perm-once", "perm-always", "perm-reject"]) {
        assert.equal(keys.includes(key), false, "no inline permission decision: " + key);
    }
    assert.equal(nodes.some(function (n) { return n.kind === "field"; }), false, "no inline answer field");
    const buttons = nodes.filter(function (n) { return n.kind === "button"; });
    assert.equal(buttons.length, 1, "only the Open session button");
    buttons[0].props.onPress();
    assert.deepEqual(opened, ["ghost"]);
    row.props.onPress();
    assert.deepEqual(opened, ["ghost", "ghost"]);
});

// ---------------------------------------------------------------------------------------------
// The init run: the placement it hands the view, its memo dependency, and the shortcut's anchor

const INIT = path.join(PLUGIN, "init.js");

function signal() {
    let version = 0;
    const listeners = [];
    return {
        Fire: function () { version += 1; for (const fn of listeners) fn(); },
        Version: function () { return version; },
        Connect: function (fn) { listeners.push(fn); return { Disconnect: function () {} }; },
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
    return {
        Text: function () { return ""; },
        SetText: function () {},
        Version: function () { return 0; },
        Focus: function () {},
        Blur: function () {},
        Focused: function () { return false; },
        Changed: { Connect: function () { return { Disconnect: function () {} }; } },
        Submitted: { Connect: function () { return { Disconnect: function () {} }; } },
        FocusChanged: { Connect: function () { return { Disconnect: function () {} }; } },
        KeyPressed: { Connect: function () { return { Disconnect: function () {} }; } },
    };
}

const CATALOG = {
    "inbox": "Inbox",
    "pill.title": "Inbox: {{count}} to catch up, {{working}} working",
};
const INIT_I18N = {
    T: function (key, args) {
        const template = CATALOG[key] == null ? key : CATALOG[key];
        if (args == null) {
            return template;
        }
        return template.replace(/\{\{(\w+)\}\}/g, function (_m, name) { return String(args[name]); });
    },
    Locale: function () { return { id: "en" }; },
};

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

// One window: the plugin body run against the fakes, then driven directly.
function boot(options) {
    const o = options || {};
    recorded.envs.length = 0;
    const stores = Object.create(null);
    const h = {
        slots: [],
        commands: [],
        settings: [],
        titlebar: [],
        popovers: [],
        calls: [],
        slotProps: Object.create(null),
        rendered: Object.create(null),
        stores: stores,
        dialogOpen: false,
        sessions: o.sessions ? o.sessions.slice() : [],
        sessionsChanged: signal(),
        task: {
            defer: function (fn) { setImmediate(fn); return { cancel: function () {} }; },
            delay: function (_s, fn) { setImmediate(fn); return { cancel: function () {} }; },
            wait: function () { return new Promise(function () {}); },
            spawn: function (fn) { Promise.resolve().then(fn); return { cancel: function () {} }; },
        },
    };
    globalThis.task = h.task;
    const popover = {
        open: false,
        toggles: [],
        closes: 0,
        IsOpen: function () { return popover.open; },
        Toggle: function (spec) { popover.toggles.push(spec); popover.open = !popover.open; },
        Close: function () { popover.closes += 1; popover.open = false; },
    };
    h.popover = popover;

    const services = {
        Sessions: {
            List: function () { return h.sessions; },
            Get: function () { return undefined; },
            Routed: function () { return null; },
            Changed: h.sessionsChanged,
            RoutedChanged: signal(),
        },
        Servers: { List: function () { return []; }, Changed: signal() },
        Server: {
            RequestAsync: async function () { return { ok: false, status: 500, json: null }; },
            EncodeUri: function (s) { return encodeURIComponent(s); },
            OnEvent: function () { return { Connect: function () { return { Disconnect: function () {} }; } }; },
        },
        Popover: popover,
        Tabs: { Open: function () { return null; } },
        I18n: INIT_I18N,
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
        Layout: { Focus: function () {} },
        Dialog: { AnyOpen: function () { return h.dialogOpen; }, IsOpen: function () { return false; }, Open: function () {}, Close: function () {} },
        Toast: { Show: function () {}, Info: function () {} },
        Commands: { Keybind: function () { return "Ctrl+L"; } },
        Menu: { OpenAsync: function () { return new Promise(function () {}); } },
    };

    function contribution(kind, id, spec) {
        return {
            Withdraw: function () {},
            Refresh: function () {
                if (spec && h.slotProps[id]) {
                    h.rendered[id] = spec.render(h.view, h.slotProps[id]);
                }
            },
        };
    }
    const ctx = {
        id: "inbox-pill",
        contract: o.contract === undefined ? "1.23" : o.contract,
        GetService: function (name) { return services[name]; },
        CreateSignal: signal,
        CreateEditor: editor,
        AddPopover: function (spec) { h.popovers.push(spec); return contribution("popover", spec.id, spec); },
        AddCommand: function (spec) { h.commands.push(spec); return contribution("command", spec.id, spec); },
        AddSetting: function (spec) { h.settings.push(spec); return contribution("setting", spec.id, spec); },
        AddSlot: function (spec) { h.slots.push(spec); return contribution("slot", spec.id, spec); },
        AddTitlebarItem: function (spec) { h.titlebar.push(spec); return contribution("titlebar", spec.id, spec); },
    };

    // A memo cache with the host's contract: the same version returns the stored node and runs no
    // build, so a version string that forgot a dependency is caught here.
    const cache = new Map();
    const builds = [];
    h.view = {
        builds: builds,
        Memo: function (key, version, build) {
            const hit = cache.get(key);
            if (hit && hit.version === version) {
                return hit.node;
            }
            const built = build();
            cache.set(key, { version: version, node: built });
            builds.push({ key: key, version: version });
            return built;
        },
        Handler: function (fn) { return fn; },
        key: function (e) { return e.session.serverId + ":" + e.session.id; },
    };

    if (o.position) {
        stores.buttonPosition = storeValue(o.position);
    }
    delete require.cache[require.resolve(INIT)];
    require(INIT)(ctx);
    h.popoverSpec = h.popovers[0];
    return h;
}

function drawPopover(h) {
    return h.popoverSpec.render(h.view, {});
}

function tick() {
    return new Promise(function (resolve) { setImmediate(resolve); });
}

function latestEnv() {
    return recorded.envs[recorded.envs.length - 1];
}

test("the init run keeps the left room on modern titlebar.end and mirrors it only on legacy sidebar hosts", async function () {
    const needs = [session("needs0", "waiting-permission")];

    const header = boot({ position: "header", sessions: needs });
    await tick();
    drawPopover(header);
    assert.equal(latestEnv().sidebar, false, "the header placement keeps the left room");

    const rune = boot({ position: "rune", sessions: needs });
    await tick();
    drawPopover(rune);
    assert.equal(latestEnv().sidebar, false, "Rune's titlebar placement keeps the left room");

    const titlebar = boot({ position: "sidebar", sessions: needs });
    await tick();
    drawPopover(titlebar);
    assert.equal(latestEnv().sidebar, false, "the migrated titlebar.end choice keeps the left room");

    const sidebar = boot({ position: "sidebar", sessions: needs, contract: "1.21" });
    await tick();
    drawPopover(sidebar);
    assert.equal(latestEnv().sidebar, true, "an older host's sidebar placement mirrors the room");
});

test("switching to the legacy sidebar placement rebuilds the popover, so the room changes side", async function () {
    const h = boot({ position: "header", sessions: [session("needs0", "waiting-permission")], contract: "1.21" });
    await tick();

    drawPopover(h);
    assert.equal(latestEnv().sidebar, false);
    const builds = h.view.builds.length;

    // The same draw again reuses the memo.
    drawPopover(h);
    assert.equal(h.view.builds.length, builds, "an unchanged placement reuses the memo");

    // Moved to the sidebar through Settings on an older host: the memo version must change.
    h.stores.buttonPosition.Set("sidebar");
    drawPopover(h);
    assert.equal(latestEnv().sidebar, true, "the popover rebuilds for the legacy placement");
    assert.ok(h.view.builds.length > builds, "the legacy layout is part of the memo version");

    // And back.
    h.stores.buttonPosition.Set("header");
    drawPopover(h);
    assert.equal(latestEnv().sidebar, false);
});

test("the migrated titlebar.end placement keeps the left-room popover, not the sidebar layout", async function () {
    const h = boot({ position: "header", sessions: [session("needs0", "waiting-permission")] });
    await tick();
    drawPopover(h);
    assert.equal(latestEnv().sidebar, false);

    h.stores.buttonPosition.Set("sidebar");
    drawPopover(h);
    assert.equal(latestEnv().sidebar, false, "the stored sidebar key maps to titlebar.end geometry");
});

test("a legacy sidebar shortcut aligns the popover's top-left with its always-drawn anchor", async function () {
    const h = boot({ position: "sidebar", sessions: [session("needs0", "waiting-permission")], contract: "1.21" });
    await tick();
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    // The shortcut keeps its always-mounted overlay anchor (no sidebar visibility query), and the
    // popover hangs to its right: align start so the list begins at the anchor and the mirrored
    // room extends to the right of it.
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(spec.triggerKey, undefined);
    assert.equal(spec.side, "bottom");
    assert.equal(spec.align, "start");
});

test("a migrated titlebar.end shortcut aligns the popover to the end below its always-drawn anchor", async function () {
    const h = boot({ position: "sidebar", sessions: [session("needs0", "waiting-permission")] });
    await tick();
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(spec.triggerKey, undefined);
    assert.equal(spec.side, "bottom");
    assert.equal(spec.align, "end", "same end alignment as the titlebar button");
});

test("the hidden legacy sidebar button leaves the shortcut aligned the same way", async function () {
    const h = boot({ position: "sidebar", sessions: [session("needs0", "waiting-permission")], contract: "1.21" });
    await tick();
    h.stores.buttonHidden.Set(true);
    await tick();
    h.commands.find(function (c) { return c.id === "toggle"; }).run();
    await tick();
    const spec = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(spec.anchorKey, "inbox-pill-shortcut-anchor");
    assert.equal(spec.align, "start", "hidden button, same sidebar layout");
});

test("a legacy sidebar click still opens from the edge, the other placements unchanged", async function () {
    const h = boot({ position: "sidebar", sessions: [session("needs0", "waiting-permission")], contract: "1.21" });
    await tick();
    h.slotProps["sidebar-trigger"] = {};
    const tree = h.slots.find(function (s) { return s.id === "sidebar-trigger"; }).render(h.view, {});
    const button = all(tree).find(function (n) { return n.props && n.props.key === "inbox-pill-sidebar-trigger"; });
    assert.ok(button);
    button.props.onPress();
    const side = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(side.anchorKey, "inbox-pill-sidebar-edge");
    assert.equal(side.side, "right");
    assert.equal(side.align, "start");

    // The header placement still opens below its own button, aligned to its end.
    const head = boot({ position: "header", sessions: [session("needs0", "waiting-permission")] });
    await tick();
    const headerTree = head.slots.find(function (s) { return s.id === "header-trigger"; }).render(head.view, { sessionId: "ses_a" });
    const headButton = all(headerTree).find(function (n) { return n.props && n.props.key === "inbox-pill-header-trigger"; });
    headButton.props.onPress();
    const below = head.popover.toggles[head.popover.toggles.length - 1];
    assert.equal(below.anchorKey, "inbox-pill-header-trigger");
    assert.equal(below.side, "bottom");
    assert.equal(below.align, "end");
});

test("a modern titlebar.end click opens below its trigger aligned to the end, with no sidebar slot", async function () {
    const h = boot({ position: "sidebar", sessions: [session("needs0", "waiting-permission")] });
    await tick();
    assert.equal(h.slots.some(function (s) { return s.id === "sidebar-trigger"; }), false);
    const spec = h.slots.find(function (s) { return s.id === "titlebar-trigger"; });
    assert.ok(spec);
    assert.equal(spec.at, "titlebar.end");
    assert.equal(spec.order, 11);
    const tree = spec.render(h.view, {});
    const button = all(tree).find(function (n) { return n.props && n.props.key === "inbox-pill-titlebar-trigger"; });
    assert.ok(button, "the titlebar trigger draws without a session");
    button.props.onPress();
    const toggle = h.popover.toggles[h.popover.toggles.length - 1];
    assert.equal(toggle.anchorKey, "inbox-pill-titlebar-trigger");
    assert.equal(toggle.triggerKey, "inbox-pill-titlebar-trigger");
    assert.equal(toggle.side, "bottom");
    assert.equal(toggle.align, "end");
    assert.equal(toggle.gap, 6);
});

// ---------------------------------------------------------------------------------------------
// Permission scope: fully displayed or navigation-only review

function permissionEnv(blocked, over) {
    const entry = permissionEntry("needs0");
    entry.blocked = blocked;
    return envFor(Object.assign({
        sections: { needs: [entry], working: [], recent: [], archivedPending: [], unread: 0 },
    }, over || {}));
}

test("a safe permission card shows the canonical scope and every argument without a hidden cap", function () {
    const input = [];
    for (let i = 0; i < 12; i++) {
        input.push("arg" + i + ": value " + i);
    }
    const blocked = {
        kind: "permission",
        id: "p1",
        sessionId: "needs0",
        text: "Write files in /work/alpha",
        message: "message field must not be shown",
        input: input,
    };
    const decided = [];
    const opened = [];
    const tree = view.render(viewStub(), permissionEnv(blocked, {
        decide: function (_b, decision) { decided.push(decision); },
        open: function (e) { opened.push(e.session.id); },
    }));
    const card = byKey(tree, "inbox-pill-hover-pin-local:needs0");
    assert.ok(card);
    const nodes = all(card);
    const said = nodes.filter(function (n) { return n.kind === "text"; }).map(function (n) { return n.props.text; });

    // Canonical action/resources text, not the raw message field.
    assert.equal(said.includes("Write files in /work/alpha"), true);
    assert.equal(said.includes("message field must not be shown"), false);
    assert.equal(view.permissionNeedsReview(blocked), false);

    // All twelve arguments render in full: no eight-item cap, no truncation, wrapping kept.
    for (const line of input) {
        assert.equal(said.includes(line), true, line);
    }
    const argNodes = nodes.filter(function (n) { return n.kind === "text" && input.indexOf(n.props.text) !== -1; });
    assert.equal(argNodes.length, input.length);
    for (const arg of argNodes) {
        assert.equal(arg.props.wrap, true);
        assert.equal(arg.props.truncate, undefined);
        assert.equal(arg.props.noWrap, undefined);
    }
    // The row itself never carries a clipped scope preview; the full scope is in the card.
    const rowTexts = all(byKey(tree, "row-local:needs0")).filter(function (n) { return n.kind === "text"; }).map(function (n) { return n.props.text; });
    assert.equal(rowTexts.includes("Write files in /work/alpha"), false);
    assert.equal(rowTexts.some(function (t) { return String(t).indexOf("arg0") !== -1; }), false);

    // Decision controls remain the normal three, wired to the explicit decision callback.
    const buttons = nodes.filter(function (n) { return n.kind === "button"; });
    assert.deepEqual(buttons.map(function (b) { return b.props.key; }), ["perm-reject", "perm-always", "perm-once"]);
    for (const b of buttons) {
        assert.equal(typeof b.props.onPress, "function");
        assert.equal(b.props.disabled, false);
    }
    buttons[0].props.onPress();
    buttons[1].props.onPress();
    buttons[2].props.onPress();
    assert.deepEqual(decided, ["reject", "always", "once"]);
    assert.deepEqual(opened, []);

    // Keyboard card parity is unchanged.
    assert.deepEqual(byKey(tree, "inbox-pill-hover").props.keys, ["Escape", "ArrowRight"]);
});

test("a reviewOnly permission offers only Open session review, with no decision controls or scope preview", function () {
    const blocked = {
        kind: "permission",
        id: "p1",
        sessionId: "needs0",
        text: "Write /secret/path",
        input: ["path: /secret/path", "mode: overwrite"],
        reviewOnly: true,
    };
    const opened = [];
    const decided = [];
    const tree = view.render(viewStub(), permissionEnv(blocked, {
        open: function (e) { opened.push(e.session.id); },
        decide: function (_b, decision) { decided.push(decision); },
    }));
    const card = byKey(tree, "inbox-pill-hover-pin-local:needs0");
    assert.ok(card);
    const nodes = all(card);
    const said = nodes.filter(function (n) { return n.kind === "text"; }).map(function (n) { return n.props.text; });

    // Clear review wording, and no misleading preview of the withheld scope.
    assert.equal(said.includes("permission.reviewTitle"), true);
    assert.equal(said.includes("permission.reviewNote"), true);
    assert.equal(said.some(function (t) { return String(t).indexOf("/secret/path") !== -1; }), false);
    assert.equal(said.includes("path: /secret/path"), false);
    assert.equal(said.includes("mode: overwrite"), false);

    // Exactly one navigation control: Open session, keyed for the controller's focus contract.
    const buttons = nodes.filter(function (n) { return n.kind === "button"; });
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].props.key, "ans-open");
    assert.equal(buttons[0].props.key, view.REVIEW_KEY);
    assert.equal(buttons[0].props.text, "answer.open");
    assert.equal(buttons[0].props.variant, "primary");
    for (const forbidden of ["perm-reject", "perm-always", "perm-once"]) {
        assert.equal(nodes.some(function (n) { return n.props && n.props.key === forbidden; }), false, forbidden);
    }
    assert.equal(nodes.some(function (n) { return n.kind === "field"; }), false);
    buttons[0].props.onPress();
    assert.deepEqual(opened, ["needs0"]);
    assert.deepEqual(decided, []);

    // The row says review, never the withheld scope; the card keeps its keyboard exit keys.
    const rowTexts = all(byKey(tree, "row-local:needs0")).filter(function (n) { return n.kind === "text"; }).map(function (n) { return n.props.text; });
    assert.equal(rowTexts.includes("permission.reviewNote"), true);
    assert.equal(rowTexts.some(function (t) { return String(t).indexOf("/secret/path") !== -1; }), false);
    assert.deepEqual(byKey(tree, "inbox-pill-hover").props.keys, ["Escape", "ArrowRight"]);
    assert.equal(typeof card.children[0].props.onKey, "function");
    assert.equal(view.permissionNeedsReview(blocked), true);
    assert.equal(byKey(card, "ans-open"), buttons[0]);
});

test("a permission payload that cannot be shown completely fails closed to review only", function () {
    const bad = [
        { kind: "permission", id: "p1", sessionId: "needs0", text: "", input: [] },
        { kind: "permission", id: "p1", sessionId: "needs0", text: "   ", input: [] },
        { kind: "permission", id: "p1", sessionId: "needs0", text: "Read", input: null },
        { kind: "permission", id: "p1", sessionId: "needs0", text: "Read", input: "a: 1" },
        { kind: "permission", id: "p1", sessionId: "needs0", text: "Read", input: ["a: 1", { nested: true }] },
        { kind: "permission", id: "p1", sessionId: "needs0", text: "Read", input: ["a: 1", 7] },
        { kind: "permission", id: "p1", sessionId: "needs0" },
        { kind: "permission", id: "p1", sessionId: "needs0", reviewOnly: true, text: "Read", input: [] },
    ];
    for (const blocked of bad) {
        const opened = [];
        const tree = view.render(viewStub(), permissionEnv(blocked, {
            open: function (e) { opened.push(e.session.id); },
        }));
        const card = byKey(tree, "inbox-pill-hover-pin-local:needs0");
        assert.ok(card, "card still draws: " + JSON.stringify(blocked));
        const nodes = all(card);
        assert.equal(view.permissionNeedsReview(blocked), true, JSON.stringify(blocked));
        assert.deepEqual(
            nodes.filter(function (n) { return n.kind === "button"; }).map(function (n) { return n.props.key; }),
            ["ans-open"],
            JSON.stringify(blocked),
        );
        assert.equal(nodes.some(function (n) { return n.props && /^perm-/.test(String(n.props.key || "")); }), false);
        const said = nodes.filter(function (n) { return n.kind === "text"; }).map(function (n) { return n.props.text; });
        assert.equal(said.includes("permission.reviewTitle"), true);
        assert.equal(said.includes("permission.reviewNote"), true);
        // The shape that failed validation is never echoed as a partial scope preview.
        if (blocked.text === "Read") {
            assert.equal(said.includes("Read"), false);
        }
        byKey(card, "ans-open").props.onPress();
        assert.deepEqual(opened, ["needs0"]);
    }
});

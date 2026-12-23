// Synthetic contract checks for the Session history view and its registration.
//
// No Rune host is involved: `@opencode/ui` is stubbed with node factories that record their props,
// and a fake `ctx` records the dialog and command that were registered. These check the things a
// hand-written view can silently get wrong: a dialog that is `large` and titled, a command with the
// agreed id and keybind, filters wired to the controller, rows that say archived/active in words,
// and the loading/empty/error/partial states all reaching the tree.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..");
const NOW = 1765000000000;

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
    frame: function (a, b, c) {
        if (Array.isArray(a) || a == null) {
            return node("frame", {}, a);
        }
        if (Array.isArray(b) || b == null) {
            return node("frame", a, b);
        }
        return node("frame", Object.assign({}, a, b), c);
    },
    text: function (text, props, over) {
        return node("text", Object.assign({}, props || {}, over || {}, { text: text }));
    },
    field: function (props) { return node("field", props); },
    select: function (props) { return node("select", props); },
    button: function (props) { return node("button", props); },
    loader: function (props) { return node("loader", props); },
    icon: function (name, props) { return node("icon", Object.assign({}, props || {}, { name: name })); },
    divider: function () { return node("divider"); },
    virtualList: function (props) {
        const built = [];
        for (let i = 0; i < props.count; i++) {
            built.push(props.renderRow(i));
        }
        return node("virtualList", props, built);
    },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === "@opencode/ui") {
        return ui;
    }
    if (request === "@self/history") {
        return require(path.join(PLUGIN, "history.js"));
    }
    if (request === "@self/history-view") {
        return require(path.join(PLUGIN, "history-view.js"));
    }
    if (request === "@self/model") {
        return require(path.join(PLUGIN, "model.js"));
    }
    if (request === "@self/reply") {
        return require(path.join(PLUGIN, "reply.js"));
    }
    return originalLoad.call(this, request, parent, isMain);
};

// A view object whose Memo and Handler run their callbacks so the whole tree builds. Every Memo
// call is recorded, so a test can prove which version string invalidated which surface.
function view() {
    const memos = [];
    return {
        memos: memos,
        dark: false,
        reducedMotion: false,
        Memo: function (key, version, build) {
            memos.push({ key: key, version: version });
            return build();
        },
        Handler: function (fn) {
            return fn;
        },
    };
}

// Every node in a tree, depth first.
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

function texts(tree) {
    return all(tree).filter(function (n) { return n.kind === "text"; }).map(function (n) { return n.props.text; });
}

// A fake window context: enough of `ctx` for history-entry.js, recording what it registers.
function fakeCtx(answers) {
    const queue = answers.slice();
    const calls = [];
    const editors = [];
    const toasts = [];
    // The host's one active keyboard target: an element key, or a popover's container while it
    // opens. Requests run in call order, so a later Layout.Focus wins over the container focus.
    let activeKey = null;
    let lastPopover = null;
    const services = {
        Server: {
            RequestAsync: async function (method, p, body) {
                calls.push({ kind: "fetch", method: method, path: p, body: body });
                const answer = queue.shift();
                if (answer === undefined) {
                    throw new Error("no queued answer");
                }
                return answer;
            },
        },
        Dialog: {
            openId: null,
            Open: function (id) { this.openId = id; calls.push({ kind: "dialog.open", id: id }); },
            Close: function () { this.openId = null; calls.push({ kind: "dialog.close" }); },
            IsOpen: function (id) { return this.openId === id; },
            AnyOpen: function () { return this.openId != null; },
        },
        Popover: {
            openId: null,
            Toggle: function (spec) {
                lastPopover = spec;
                this.openId = spec.id;
                // The host focuses the opened popover's container before any queued Focus.
                activeKey = "popover:" + spec.id;
                calls.push({ kind: "popover.toggle", spec: spec });
            },
            Close: function () {
                const id = this.openId;
                this.openId = null;
                // The trigger key is the documented focus restoration on dismissal.
                activeKey = lastPopover == null ? null : lastPopover.triggerKey;
                calls.push({ kind: "popover.close", id: id });
            },
            IsOpen: function (id) { return this.openId === id; },
        },
        Tabs: {
            Open: function (spec) { calls.push({ kind: "tab.open", spec: spec }); return "tab-1"; },
        },
        I18n: {
            T: function (key, args) {
                return args ? key + JSON.stringify(args) : key;
            },
            Locale: function () { return { id: "en" }; },
        },
        System: { Now: function () { return 1765000000000; } },
        Layout: {
            Focus: function (key) {
                activeKey = key;
                calls.push({ kind: "focus", key: key });
            },
        },
        Theme: { Current: function () { return { id: "light" }; }, IsDark: function () { return false; } },
        Toast: {
            Show: function (spec) {
                toasts.push(spec);
                calls.push({ kind: "toast", spec: spec });
                return { Dismiss: function () {}, Update: function () {} };
            },
        },
    };
    return {
        calls: calls,
        dialog: services.Dialog,
        popover: services.Popover,
        editors: editors,
        toasts: toasts,
        activeKey: function () { return activeKey; },
        ctx: {
            GetService: function (name) { return services[name]; },
            CreateSignal: function () {
                let version = 0;
                const listeners = [];
                return {
                    Fire: function () { version += 1; calls.push({ kind: "fire" }); for (const fn of listeners) fn(); },
                    Version: function () { return version; },
                    Connect: function (fn) { listeners.push(fn); return { Disconnect: function () {} }; },
                };
            },
            CreateEditor: function () {
                let text = "";
                let focused = false;
                const changed = [];
                const keys = [];
                const editor = {
                    Text: function () { return text; },
                    SetText: function (v) { text = v; for (const fn of changed) fn(v); },
                    Version: function () { return text.length; },
                    Focus: function () { focused = true; },
                    Blur: function () { focused = false; },
                    Focused: function () { return focused; },
                    Changed: { Connect: function (fn) { changed.push(fn); return { Disconnect: function () {} }; } },
                    Submitted: { Connect: function () { return { Disconnect: function () {} }; } },
                    FocusChanged: { Connect: function () { return { Disconnect: function () {} }; } },
                    KeyPressed: { Connect: function (fn) { keys.push(fn); return { Disconnect: function () {} }; } },
                };
                // The tests dispatch through these: the entry's own listeners, per editor.
                editor.changed = changed;
                editor.keys = keys;
                editors.push(editor);
                return editor;
            },
            AddDialog: function (spec) {
                calls.push({ kind: "AddDialog", spec: spec });
                return { Withdraw: function () {}, Refresh: function () {} };
            },
            AddPopover: function (spec) {
                calls.push({ kind: "AddPopover", spec: spec });
                return { Withdraw: function () {}, Refresh: function () {} };
            },
            AddCommand: function (spec) {
                calls.push({ kind: "AddCommand", spec: spec });
                return { Withdraw: function () {}, Refresh: function () {} };
            },
        },
    };
}

const tick = function () {
    return new Promise(function (resolve) { setImmediate(resolve); });
};

// Rune's window scripts get `task` as a host global (`declare const task: TaskLibrary`); the entry
// module uses it exactly as init.js does. The harness supplies a minimal one. `wait` deliberately
// never resolves: the entry's age tick parks on it between redraws, and a resolved wait would spin
// that loop instead of pacing it.
globalThis.task = {
    defer: function (fn) { setImmediate(fn); return { cancel: function () {} }; },
    delay: function (_seconds, fn) { setImmediate(fn); return { cancel: function () {} }; },
    wait: function () { return new Promise(function () {}); },
    spawn: function (fn) { Promise.resolve().then(fn); return { cancel: function () {} }; },
};

// ---------------------------------------------------------------------------------------------
// View

function envFor(over) {
    const base = {
        I18n: {
            T: function (key, args) {
                if (args == null) {
                    return key;
                }
                return key.replace(/\{\{(\w+)\}\}/g, function (_m, name) {
                    return String(args[name]);
                });
            },
        },
        phase: "ready",
        failed: null,
        rows: [],
        next: null,
        complete: true,
        limited: false,
        names: null,
        now: 1765000000000,
        project: "all",
        days: 0,
        status: "all",
        query: "",
        refreshing: false,
        stale: false,
        filter: { Version: function () { return 0; } },
        projects: [],
        version: 1,
        scrollTo: null,
        move: function () {},
        open: function () {},
        restore: function () {},
        archive: function () {},
        refresh: function () {},
        loadMore: function () {},
        retry: function () {},
        setTime: function () {},
        setStatus: function () {},
        toggleProject: function () {},
    };
    return Object.assign(base, over || {});
}

function rowData(id, over) {
    return Object.assign({
        id: id,
        title: "Session " + id,
        projectID: "prj_a",
        directory: "/work/alpha",
        updated: 1765000000000 - 3600000,
        archived: false,
    }, over || {});
}

const viewModule = require(path.join(PLUGIN, "history-view.js"));
const inboxViewModule = require(path.join(PLUGIN, "view.js"));

function byKey(tree, key) {
    return all(tree).find(function (n) { return n.props && n.props.key === key; });
}

// The project picker's scroller is keyed by its query, so a retype starts a fresh scroll position.
// A lookup by prefix keeps a test about the list from having to know which query drew it.
function projectList(tree) {
    return all(tree).find(function (n) {
        return n.props && String(n.props.key || "").indexOf("session-history-project-list") === 0;
    });
}

// The parent node of a given node, depth first: used to prove where the picker panel lives.
function parentOf(tree, target) {
    let found = null;
    (function walk(node) {
        for (const child of node.children || []) {
            if (child === target) {
                found = node;
                return;
            }
            walk(child);
            if (found != null) {
                return;
            }
        }
    })(tree);
    return found;
}

function projectRowKeys(tree) {
    return all(tree)
        .filter(function (n) {
            return n.props && n.props.role === "button" && /^session-history-project-(project:|dir:)/.test(String(n.props.key));
        })
        .map(function (n) { return n.props.key; });
}

function focusKeys(calls) {
    return calls.filter(function (c) { return c.kind === "focus"; }).map(function (c) { return c.key; });
}

function historyRowIds(tree) {
    return all(tree)
        .filter(function (n) { return n.kind === "frame" && String(n.props.key || "").startsWith("history-row-"); })
        .map(function (n) { return String(n.props.key).slice("history-row-".length); });
}

// The catalog stub keeps keys literal, so record the arguments: a label's full name is provable
// even though the stub does not interpolate it.
function recordingI18n() {
    const said = [];
    return {
        said: said,
        T: function (key, args) {
            said.push({ key: key, args: args });
            return key;
        },
    };
}

test("the ready list draws a row per session and names archived/active in words", function () {
    const tree = viewModule.render(view(), envFor({
        rows: [rowData("a"), rowData("b", { archived: true })],
        count: 2,
    }));
    const virtual = all(tree).filter(function (n) { return n.kind === "virtualList"; });
    assert.equal(virtual.length, 1);
    assert.equal(virtual[0].props.count, 2);
    const labels = texts(tree);
    assert.equal(labels.includes("history.status.active"), true);
    assert.equal(labels.includes("history.status.archived"), true);
    // Every row that is drawn carries its archive state in its accessible label too.
    const rows = all(tree).filter(function (n) { return n.kind === "frame" && String(n.props.key || "").startsWith("history-row-"); });
    assert.equal(rows.length, 2);
    for (const r of rows) {
        assert.match(r.props.label, /history\.status\.(active|archived)/);
        assert.match(r.props.label, /history\.updated/);
    }
});

test("a row names its own creation and last update, and an archived old-created/recent-updated row keeps both", function () {
    const I18n = recordingI18n();
    const tree = viewModule.render(view(), envFor({
        I18n: I18n,
        rows: [rowData("arch", { archived: true, created: NOW - 30 * 86400000, updated: NOW - 2 * 3600000 })],
    }));
    const call = function (key) {
        return I18n.said.find(function (c) { return c.key === key; });
    };
    // Both dates are translated from their own field: the archived row's old creation is not
    // hidden behind, or replaced by, its recent update.
    assert.ok(call("history.created"));
    assert.ok(call("history.updated"));
    assert.equal(call("history.created").args.age, "history.age.days");
    assert.equal(call("history.updated").args.age, "history.age.hours");
    assert.equal(I18n.said.find(function (c) { return c.key === "history.age.days"; }).args.count, 30);
    assert.equal(I18n.said.find(function (c) { return c.key === "history.age.hours"; }).args.count, 2);

    // The accessible name carries the full, untruncated pair as well as the archive state.
    const row = all(tree).find(function (n) { return n.props && n.props.key === "history-row-arch"; });
    assert.match(row.props.label, /history\.created/);
    assert.match(row.props.label, /history\.updated/);
    assert.match(row.props.label, /history\.status\.archived/);

    // The visible dates are bounded and truncatable, so a narrow row cannot overflow.
    const dates = all(tree).filter(function (n) {
        return n.kind === "text" && /history\.(created|updated)/.test(String(n.props.text));
    });
    assert.equal(dates.length, 2);
    for (const date of dates) {
        assert.equal(date.props.noWrap, true);
        assert.equal(date.props.truncate, true);
        assert.equal(date.props.shrink, true);
        assert.equal(date.props.minW, 0);
    }
});

test("a row without a finite creation time omits Created instead of reusing Updated", function () {
    for (const bad of [undefined, null, NaN, Infinity, "1765000000000"]) {
        const I18n = recordingI18n();
        const tree = viewModule.render(view(), envFor({ I18n: I18n, rows: [rowData("x", { created: bad })] }));
        assert.equal(I18n.said.some(function (c) { return c.key === "history.created"; }), false, String(bad));
        assert.equal(I18n.said.some(function (c) { return c.key === "history.updated"; }), true, String(bad));
        const row = all(tree).find(function (n) { return n.props && n.props.key === "history-row-x"; });
        assert.doesNotMatch(row.props.label, /history\.created/, String(bad));
    }
});

test("loading, empty, filtered-empty and error each draw their own state", function () {
    const loading = viewModule.render(view(), envFor({ phase: "loading" }));
    assert.equal(all(loading).some(function (n) { return n.kind === "loader"; }), true);
    assert.equal(texts(loading).includes("history.loading"), true);

    const empty = viewModule.render(view(), envFor({}));
    assert.equal(texts(empty).includes("history.empty"), true);

    const filtered = viewModule.render(view(), envFor({ query: "zzz" }));
    assert.equal(texts(filtered).includes("history.empty.filtered"), true);

    const error = viewModule.render(view(), envFor({ phase: "error", failed: "list" }));
    assert.equal(texts(error).includes("history.error.title"), true);
    const retry = all(error).find(function (n) { return n.kind === "button"; });
    assert.equal(retry.props.text, "history.retry");
});

test("a partial list says it is partial and offers the next page; a whole one does not", function () {
    const partial = viewModule.render(view(), envFor({ rows: [rowData("a")], next: "cur_2", complete: false }));
    assert.equal(texts(partial).includes("history.partial"), true);
    assert.equal(all(partial).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), true);

    // A page of only child sessions leaves no row, but with a cursor the list is still not whole:
    // Load more must stay offered rather than the empty state pretending the archive ended.
    const emptyPartial = viewModule.render(view(), envFor({ rows: [], next: "cur_2", complete: false }));
    assert.equal(all(emptyPartial).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), true);

    const whole = viewModule.render(view(), envFor({ rows: [rowData("a")], next: null, complete: true }));
    assert.equal(texts(whole).includes("history.count"), true);
    assert.equal(all(whole).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), false);
});

test("a failed later page keeps its rows and offers retry instead of claiming the list is whole", function () {
    const tree = viewModule.render(view(), envFor({ rows: [rowData("a")], failed: "more", next: "cur_2", complete: false }));
    assert.equal(texts(tree).includes("history.moreFailed"), true);
    const button = all(tree).find(function (n) { return n.kind === "button" && n.props.text === "history.retry"; });
    assert.ok(button);
});

// The footer is the dialog root's last child. Inspect that position directly instead of matching
// a style prop another row could adopt later.
function footerTexts(tree) {
    assert.equal(tree.kind, "col");
    const foot = tree.children[tree.children.length - 1];
    assert.equal(foot.kind, "row");
    return texts(foot);
}

test("the footer states matching sessions, loaded variants, and the active updated window", function () {
    // A whole list with no span: the matching count and the all-time window.
    const whole = recordingI18n();
    viewModule.render(view(), envFor({ I18n: whole, rows: [rowData("a")], complete: true }));
    assert.equal(whole.said.some(function (c) { return c.key === "history.count"; }), true);
    assert.equal(whole.said.find(function (c) { return c.key === "history.window"; }).args.window, "history.filter.allTime");

    // One day uses the catalog's own one-day string, not "Last 1 days"; seven keeps its count.
    const one = recordingI18n();
    viewModule.render(view(), envFor({ I18n: one, rows: [rowData("a")], days: 1 }));
    assert.equal(one.said.find(function (c) { return c.key === "history.window"; }).args.window, "history.filter.days.one");
    const seven = recordingI18n();
    viewModule.render(view(), envFor({ I18n: seven, rows: [rowData("a")], days: 7 }));
    assert.equal(seven.said.find(function (c) { return c.key === "history.window"; }).args.window, "history.filter.days");
    assert.equal(seven.said.filter(function (c) { return c.key === "history.filter.days" && c.args.count === 7; }).length >= 1, true);

    // A cursor is not proof of more results: the footer says what is loaded, and Load more stays.
    const partial = viewModule.render(view(), envFor({ rows: [rowData("a")], next: "cur_2", complete: false }));
    assert.equal(footerTexts(partial).includes("history.partial"), true);
    assert.equal(footerTexts(partial).includes("history.count"), false);
    assert.equal(footerTexts(partial).includes("history.window"), true);
    assert.equal(all(partial).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), true);

    // A repeated cursor: shorter than the archive, never the whole list, no Load more.
    const limited = viewModule.render(view(), envFor({ rows: [rowData("a")], limited: true, complete: false }));
    assert.equal(footerTexts(limited).includes("history.short"), true);
    assert.equal(all(limited).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), false);

    // A failed later page keeps the loaded count in its warning and offers Retry.
    const failed = recordingI18n();
    const failedTree = viewModule.render(view(), envFor({ I18n: failed, rows: [rowData("a")], failed: "more", next: "cur_2", complete: false }));
    const moreFailed = failed.said.find(function (c) { return c.key === "history.moreFailed"; });
    assert.ok(moreFailed);
    assert.equal(moreFailed.args.count, 1);
    assert.equal(all(failedTree).some(function (n) { return n.kind === "button" && n.props.text === "history.retry"; }), true);

    // An error is its own footer, not a count or a window.
    const error = viewModule.render(view(), envFor({ phase: "error", failed: "list" }));
    assert.equal(footerTexts(error).includes("history.error.footer"), true);
    assert.equal(footerTexts(error).includes("history.window"), false);

    // The footer never echoes a session's title.
    const title = "Private customer alpha";
    const named = viewModule.render(view(), envFor({ rows: [rowData("p", { title: title })] }));
    for (const text of footerTexts(named)) {
        assert.equal(String(text).includes(title), false);
    }
});

test("an empty page with a cursor says loaded sessions are empty, not the whole window", function () {
    const partial = viewModule.render(view(), envFor({ rows: [], next: "cur_2", complete: false }));
    assert.equal(texts(partial).includes("history.empty.loaded"), true);
    assert.equal(texts(partial).includes("history.empty"), false);
    assert.equal(all(partial).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), true);

    // A repeated cursor is not a whole window either.
    assert.equal(texts(viewModule.render(view(), envFor({ rows: [], limited: true, complete: false }))).includes("history.empty.loaded"), true);

    // A whole empty list keeps the established no-sessions / no-match messages.
    assert.equal(texts(viewModule.render(view(), envFor({ rows: [], complete: true }))).includes("history.empty"), true);
    assert.equal(texts(viewModule.render(view(), envFor({ rows: [], complete: true, query: "zzz" }))).includes("history.empty.filtered"), true);
});

test("Archived with no match in a partial walk names the loaded results and keeps Load more", function () {
    // Some pages are unread, so the message may only speak about what was loaded, and the cursor
    // must survive: Load more is how the user reaches an archive this walk has not seen yet.
    const partial = viewModule.render(view(), envFor({ status: "archived", rows: [], next: "cur_2", complete: false }));
    assert.equal(texts(partial).includes("history.empty.archived.loaded"), true);
    assert.equal(texts(partial).includes("history.empty.archived"), false);
    assert.equal(texts(partial).includes("history.empty"), false);
    assert.equal(texts(partial).includes("history.empty.loaded"), false);
    assert.equal(all(partial).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), true);

    // Active gets its own parallel wording; neither claims the archive is empty.
    const active = viewModule.render(view(), envFor({ status: "active", rows: [], next: "cur_2", complete: false }));
    assert.equal(texts(active).includes("history.empty.active.loaded"), true);
    assert.equal(all(active).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), true);

    // A repeated cursor is still not the whole archive: the same loaded-results wording holds.
    assert.equal(
        texts(viewModule.render(view(), envFor({ status: "archived", rows: [], limited: true, complete: false }))).includes("history.empty.archived.loaded"),
        true,
    );
});

test("a fully walked Archived with no match says so plainly, without over-claiming under other filters", function () {
    // Every page is read and no other filter is on: the archive itself has no archived rows.
    const whole = viewModule.render(view(), envFor({ status: "archived", rows: [], next: null, complete: true }));
    assert.equal(texts(whole).includes("history.empty.archived"), true);
    assert.equal(texts(whole).includes("history.empty.filtered"), false);
    assert.equal(all(whole).some(function (n) { return n.kind === "button" && n.props.text === "history.more"; }), false);

    // Search narrowed the read: never assert "no archived sessions" as the archive's own fact.
    for (const constrained of [
        { query: "zzz" },
        { project: "project:prj_b" },
        { days: 7 },
        { query: "zzz", project: "project:prj_b" },
    ]) {
        const tree = viewModule.render(view(), envFor(Object.assign({ status: "archived", rows: [], next: null, complete: true }, constrained)));
        assert.equal(texts(tree).includes("history.empty.filtered"), true, JSON.stringify(constrained));
        assert.equal(texts(tree).includes("history.empty.archived"), false, JSON.stringify(constrained));
    }

    // The same care applies to Active: "No sessions match these filters" when anything else narrows.
    const activeFiltered = viewModule.render(view(), envFor({ status: "active", rows: [], next: null, complete: true, query: "zzz" }));
    assert.equal(texts(activeFiltered).includes("history.empty.filtered"), true);
});

test("the footer names the archive state only when it narrows the list", function () {
    // The default view keeps exactly its old two lines.
    const all = viewModule.render(view(), envFor({ rows: [rowData("a")], complete: true }));
    assert.equal(footerTexts(all).some(function (t) { return String(t).indexOf("history.statusWindow") === 0; }), false);

    // A status filter adds one plain line so the count is not a surprise.
    const archived = recordingI18n();
    const tree = viewModule.render(view(), envFor({ I18n: archived, status: "archived", rows: [rowData("a", { archived: true })], complete: true }));
    const statusWindow = archived.said.find(function (c) { return c.key === "history.statusWindow"; });
    assert.ok(statusWindow);
    assert.equal(statusWindow.args.status, "history.status.archived");
    assert.equal(footerTexts(tree).includes("history.window"), true);
});

test("the filters are present, carry current values, and hand picks to the controller", function () {
    const picks = [];
    const sessionEditor = { Version: function () { return 0; } };
    const I18n = recordingI18n();
    const tree = viewModule.render(view(), envFor({
        I18n: I18n,
        project: "project:prj_b",
        days: 7,
        status: "archived",
        query: "parser",
        filter: sessionEditor,
        projects: [{ value: "project:prj_b", label: "Beta" }],
        setTime: function (v) { picks.push(["time", v]); },
        setStatus: function (v) { picks.push(["status", v]); },
    }));
    const selects = all(tree).filter(function (n) { return n.kind === "select"; });
    // Project is an in-flow disclosure trigger; Status and Last updated stay native selects, in
    // that order, so Status is the neighbour of All time; More is the header overflow select.
    assert.equal(selects.length, 3);
    const status = byKey(tree, "session-history-status");
    const time = byKey(tree, "session-history-time");
    assert.equal(selects[0], status);
    assert.equal(selects[1], time);
    assert.equal(selects[2], byKey(tree, "session-history-overflow"));
    assert.equal(status.props.key, "session-history-status");
    assert.equal(status.props.value, "archived");
    assert.deepEqual(status.props.options.map(function (o) { return o.value; }), ["all", "active", "archived"]);
    assert.equal(status.props.options[0].label, "history.filter.allStatuses");
    status.props.onChange({ value: "active" });
    assert.equal(time.props.value, "7");
    time.props.onChange({ value: "30" });
    assert.deepEqual(picks, [["status", "active"], ["time", "30"]]);

    const trigger = byKey(tree, "session-history-project-trigger");
    assert.ok(trigger);
    assert.equal(trigger.props.role, "button");
    const triggerCall = I18n.said.find(function (c) { return c.key === "history.project.trigger"; });
    assert.equal(triggerCall.args.project, "Beta");
    const fields = all(tree).filter(function (n) { return n.kind === "field"; });
    // Closed, only the session search lives in the dialog; the project search is disclosed.
    assert.equal(fields.length, 1);
    const field = fields[0];
    assert.equal(field.props.key, "session-history-search");
    assert.equal(field.props.editor, sessionEditor);
    assert.equal(field.props.clearable, true);
    // The editor only hands over keys the field requests; ArrowDown is the one the entry listens for.
    assert.deepEqual(field.props.keys, ["ArrowDown"]);
});

test("the status select defaults to All statuses and a stale value reads as All", function () {
    const I18n = recordingI18n();
    const defaults = viewModule.render(view(), envFor({ I18n: I18n }));
    const select = all(defaults).filter(function (n) { return n.kind === "select"; })[0];
    assert.equal(select.props.value, "all");
    assert.equal(select.props.label, "history.filter.status");
    assert.deepEqual(select.props.options.map(function (o) { return o.label; }), [
        "history.filter.allStatuses",
        "history.status.active",
        "history.status.archived",
    ]);
    // An unknown value narrows nothing and the control still shows the applied, unfiltered choice.
    const stale = viewModule.render(view(), envFor({ status: "everything" }));
    assert.equal(all(stale).filter(function (n) { return n.kind === "select"; })[0].props.value, "all");
});

test("the scope caption is one short muted line, drawn once in every state", function () {
    const catalog = JSON.parse(fs.readFileSync(path.join(PLUGIN, "locales", "en.json"), "utf8"));
    const caption = catalog["history.note"];
    assert.equal(typeof caption, "string");
    assert.ok(caption.trim().length > 0);
    assert.equal(/[\r\n]/.test(caption), false);
    // 12pt sans averages well under 7pt per character: at the 648pt dialog content width the
    // caption stays on one line with room to spare, and it wraps safely when the dialog narrows.
    assert.ok(caption.length * 6.6 <= 648, "caption must fit one line at 648pt: " + caption.length);
    const states = [
        {},
        { phase: "loading" },
        { phase: "error", failed: "list" },
        { stale: true },
        { stale: true, refreshing: true },
        { rows: [rowData("a")], query: "zzz" },
    ];
    for (const over of states) {
        const tree = viewModule.render(view(), envFor(over));
        const captions = all(tree).filter(function (n) { return n.kind === "text" && n.props.text === "history.note"; });
        assert.equal(captions.length, 1, JSON.stringify(over));
        const props = captions[0].props;
        assert.equal(props.size, 12);
        assert.equal(props.lineHeight, 16);
        assert.equal(props.color, "text-faint");
        assert.equal(props.wrap, true);
        assert.equal(props.w, "full");
        // The three old verbose blocks are gone, not merely hidden.
        for (const obsolete of ["history.scope", "history.hideHelp", "history.recoveryHelp"]) {
            assert.equal(texts(tree).includes(obsolete), false, obsolete + " " + JSON.stringify(over));
        }
    }
    // No stale snapshot leaves an empty notes column or spacer behind; stale adds its own row.
    const fresh = viewModule.render(view(), envFor({}));
    const freshHead = parentOf(fresh, parentOf(fresh, byKey(fresh, "session-history-search")));
    assert.equal(freshHead.children.length, 3);
    assert.equal(byKey(fresh, "session-history-stale"), undefined);
    const stale = viewModule.render(view(), envFor({ stale: true }));
    assert.ok(byKey(stale, "session-history-stale"));
    assert.equal(texts(stale).includes("history.note"), true);
    const staleHead = parentOf(stale, parentOf(stale, byKey(stale, "session-history-search")));
    assert.equal(staleHead.children.length, 4);
});

test("the toolbar keeps search beside the project picker and aligns three equal native filters", function () {
    const tree = viewModule.render(view(), envFor({}));
    const selects = all(tree).filter(function (n) { return n.kind === "select"; });
    assert.deepEqual(selects.map(function (n) { return n.props.key; }), [
        "session-history-status",
        "session-history-time",
        "session-history-overflow",
    ]);
    for (const select of selects) {
        // Same native control, not a custom menu: labelled, and none of the picker popover machinery.
        assert.equal(typeof select.props.label, "string");
        assert.equal(select.props.menuTrigger, undefined);
        assert.equal(select.props.w, 120);
        assert.equal(select.props.h, 28);
        assert.equal(select.props.grow, 1);
        assert.equal(select.props.shrink, true);
        assert.equal(select.props.minW, 112);
    }
    // Status, Last updated and More are direct peers of one wrapping filter row: a shared flex
    // base, no nested shrinking cell that can spill a select under its neighbour. The More
    // overflow stays last, after the two filters.
    const filterRow = parentOf(tree, selects[0]);
    assert.equal(parentOf(tree, selects[1]), filterRow);
    assert.equal(parentOf(tree, selects[2]), filterRow);
    assert.equal(filterRow.kind, "row");
    assert.equal(filterRow.props.wrap, true);
    assert.equal(filterRow.props.gap, 8);
    assert.equal(filterRow.props.align, "center");
    assert.equal(filterRow.children.length, 3);
    assert.equal(filterRow.children[2], byKey(tree, "session-history-overflow"));

    // Search sessions and the project picker share the first row; its search field shrinks only
    // to its own 180 point minimum, with the project column keeping a 120 point minimum.
    const search = byKey(tree, "session-history-search");
    const trigger = byKey(tree, "session-history-project-trigger");
    const column = parentOf(tree, trigger);
    const searchRow = parentOf(tree, search);
    assert.equal(parentOf(tree, column), searchRow);
    assert.equal(searchRow.kind, "row");
    assert.equal(searchRow.props.wrap, true);
    assert.equal(searchRow.props.gap, 8);
    assert.equal(searchRow.props.align, "center");
    assert.equal(searchRow.children.length, 2);
    assert.equal(searchRow.children[0], search);
    assert.equal(searchRow.children[1], column);
    assert.equal(search.props.w, 200);
    assert.equal(search.props.grow, 1);
    assert.equal(search.props.shrink, true);
    assert.equal(search.props.minW, 180);
    const head = parentOf(tree, searchRow);
    assert.equal(head.kind, "col");
    assert.equal(head.props.gap, 8);
    assert.equal(head.children[0], searchRow);
    assert.equal(head.children[1], filterRow);
});

// A focused flex layout check over the rendered toolbar nodes: the host's large dialog is 680pt
// wide (648 inside ROOT.px 16), and Rune's flex model keeps the default shrink at 0, so the
// widths below come from each node's own explicit flex base, grow, shrink, minW, gap and wrap.
// This is a layout proof from the rendered tree, not a Rune pixel capture; no pixel renderer is
// available in this Node-only suite.
function toolbarLayout(tree, width) {
    const EPS = 0.01;
    const isNum = function (v) { return typeof v === "number" && Number.isFinite(v); };
    function heightOf(node) {
        if (isNum(node.props.h)) {
            return node.props.h;
        }
        if (node.kind === "field") {
            return 28; // rune_kit TextInput default field height (host field passes no h)
        }
        if (node.kind === "select") {
            return 24; // rune_kit Select Inline default; the toolbar states h: 28 explicitly
        }
        if (node.kind === "col" || node.kind === "row") {
            return node.children.reduce(function (m, c) { return Math.max(m, heightOf(c)); }, 0);
        }
        throw new Error("layout proof: no height for " + node.kind);
    }
    function baseWidth(node) {
        if (!isNum(node.props.w)) {
            throw new Error("layout proof: expected a numeric w on " + (node.props.key || node.kind));
        }
        return node.props.w;
    }
    function place(node, rect, out) {
        if (node.kind === "field" || node.kind === "select") {
            out.push({
                key: node.props.key,
                kind: node.kind,
                x: rect.x,
                y: rect.y,
                w: rect.w,
                h: rect.h,
                minW: isNum(node.props.minW) ? node.props.minW : 0,
            });
            return;
        }
        if (node.kind === "col") {
            // The project picker cell holds one full-width trigger; its cell height is the trigger's.
            assert.equal(node.children.length, 1);
            const child = node.children[0];
            assert.equal(child.props.w, "full");
            const h = heightOf(child);
            assert.ok(Math.abs(h - rect.h) <= EPS);
            out.push({
                key: child.props.key,
                kind: child.kind,
                x: rect.x,
                y: rect.y,
                w: rect.w,
                h: h,
                minW: isNum(node.props.minW) ? node.props.minW : 0,
            });
            return;
        }
        throw new Error("layout proof: unexpected toolbar child " + node.kind);
    }
    function layoutRow(row, rowWidth, yStart) {
        const gap = isNum(row.props.gap) ? row.props.gap : 0;
        const wrap = row.props.wrap === true;
        const items = row.children.map(function (child) {
            const base = baseWidth(child);
            const min = isNum(child.props.minW) ? child.props.minW : 0;
            const max = isNum(child.props.maxW) ? child.props.maxW : Infinity;
            return {
                node: child,
                base: base,
                min: min,
                max: max,
                grow: isNum(child.props.grow) ? child.props.grow : 0,
                shrink: child.props.shrink === true ? 1 : 0,
                h: heightOf(child),
            };
        });
        // CSS/Taffy line collection uses each item's hypothetical (clamped base) main size.
        const lines = [];
        let line = [];
        let used = 0;
        for (const item of items) {
            const hypo = Math.min(Math.max(item.base, item.min), item.max);
            const need = (line.length ? gap : 0) + hypo;
            if (wrap && line.length > 0 && used + need > rowWidth + EPS) {
                lines.push(line);
                line = [];
                used = 0;
            }
            used += (line.length ? gap : 0) + hypo;
            line.push(item);
        }
        if (line.length > 0) {
            lines.push(line);
        }
        const boxes = [];
        let y = 0;
        for (const current of lines) {
            const avail = rowWidth - gap * (current.length - 1);
            const bases = current.map(function (item) { return Math.min(Math.max(item.base, item.min), item.max); });
            const sizes = bases.slice();
            const sum = bases.reduce(function (a, b) { return a + b; }, 0);
            if (sum < avail - 1e-9) {
                const growTotal = current.reduce(function (s, item) { return s + item.grow; }, 0);
                if (growTotal > 0) {
                    const free = avail - sum;
                    current.forEach(function (item, i) {
                        sizes[i] = Math.min(sizes[i] + free * item.grow / growTotal, item.max);
                    });
                }
            } else if (sum > avail + 1e-9) {
                let remain = sum - avail;
                let weights = current.map(function (item, i) { return sizes[i] > item.min ? item.shrink * bases[i] : 0; });
                let guard = 0;
                while (remain > 1e-9 && guard++ < 20) {
                    const total = weights.reduce(function (a, b) { return a + b; }, 0);
                    if (total <= 0) {
                        break;
                    }
                    let cutTotal = 0;
                    current.forEach(function (item, i) {
                        if (weights[i] <= 0) {
                            return;
                        }
                        const share = remain * weights[i] / total;
                        const room = Math.max(0, sizes[i] - item.min);
                        const cut = Math.min(share, room);
                        sizes[i] -= cut;
                        cutTotal += cut;
                    });
                    if (cutTotal <= 1e-9) {
                        break;
                    }
                    remain -= cutTotal;
                    weights = current.map(function (item, i) {
                        return sizes[i] > item.min + 1e-9 ? item.shrink * bases[i] : 0;
                    });
                }
            }
            let x = 0;
            let lineH = 0;
            current.forEach(function (item, i) {
                const rect = { x: x, y: yStart + y, w: sizes[i], h: item.h };
                place(item.node, rect, boxes);
                x += sizes[i] + gap;
                lineH = Math.max(lineH, item.h);
            });
            y += lineH + gap;
        }
        return { boxes: boxes, height: y - gap };
    }
    const searchRow = parentOf(tree, byKey(tree, "session-history-search"));
    const filterRow = parentOf(tree, byKey(tree, "session-history-status"));
    const head = parentOf(tree, searchRow);
    assert.equal(searchRow.kind, "row");
    assert.equal(filterRow.kind, "row");
    assert.equal(head.kind, "col");
    assert.equal(parentOf(tree, filterRow), head);
    assert.equal(searchRow.props.wrap, true);
    assert.equal(filterRow.props.wrap, true);
    const gap = isNum(head.props.gap) ? head.props.gap : 0;
    const first = layoutRow(searchRow, width, 0);
    const second = layoutRow(filterRow, width, first.height + gap);
    return {
        boxes: first.boxes.concat(second.boxes),
        searchHeight: first.height,
        filterHeight: second.height,
        headGap: gap,
    };
}

test("the toolbar lays out cleanly at the dialog width, narrower widths and long labels", function () {
    const EPS = 0.01;
    function overlaps(a, b) {
        return a.x < b.x + b.w - EPS && a.x + a.w > b.x + EPS
            && a.y < b.y + b.h - EPS && a.y + a.h > b.y + EPS;
    }
    function inside(rect, point) {
        return point.x > rect.x && point.x < rect.x + rect.w
            && point.y > rect.y && point.y < rect.y + rect.h;
    }
    const ORDER = [
        "session-history-search",
        "session-history-project-trigger",
        "session-history-status",
        "session-history-time",
        "session-history-overflow",
    ];
    // Dialog content widths: 680pt large dialog at an 850px window (648 after ROOT.px 16),
    // 480pt dialog in a narrower 512px window (448), and 368/240 content widths as it narrows.
    const CASES = [
        {
            width: 648,
            widths: { search: 440, trigger: 200, status: 210.67, time: 210.67, overflow: 210.67 },
            ys: { search: 0, trigger: 0, status: 36, time: 36, overflow: 36 },
        },
        {
            width: 448,
            widths: { search: 240, trigger: 200, status: 144, time: 144, overflow: 144 },
            ys: { search: 0, trigger: 0, status: 36, time: 36, overflow: 36 },
        },
        {
            width: 336,
            widths: { search: 336, trigger: 200, status: 164, time: 164, overflow: 336 },
            ys: { search: 0, trigger: 36, status: 72, time: 72, overflow: 108 },
        },
        {
            width: 240,
            widths: { search: 240, trigger: 200, status: 240, time: 240, overflow: 240 },
            ys: { search: 0, trigger: 36, status: 72, time: 108, overflow: 144 },
        },
    ];
    const SHORT = { search: "search", trigger: "trigger", status: "status", time: "time", overflow: "overflow" };
    const filterEditor = { Version: function () { return 0; } };

    function checkTree(tree, label) {
        const layouts = {};
        for (const c of CASES) {
            const layout = toolbarLayout(tree, c.width);
            layouts[c.width] = layout;
            assert.equal(layout.headGap, 8, label + " head gap");
            assert.deepEqual(layout.boxes.map(function (b) { return b.key; }), ORDER, label + " order at " + c.width);
            for (const box of layout.boxes) {
                const short = SHORT[
                    box.key === "session-history-search" ? "search"
                        : box.key === "session-history-project-trigger" ? "trigger"
                            : box.key === "session-history-status" ? "status"
                                : box.key === "session-history-time" ? "time"
                                    : "overflow"
                ];
                // Every control has the same 28 point height and fills the common row rhythm.
                assert.ok(Math.abs(box.h - 28) <= EPS, label + " height " + box.key + " at " + c.width);
                // No box leaves the dialog's content width or falls below its own minimum.
                assert.ok(box.x >= -EPS, label + " left " + box.key + " at " + c.width);
                assert.ok(box.x + box.w <= c.width + EPS, label + " right " + box.key + " at " + c.width);
                assert.ok(box.w + EPS >= box.minW, label + " minW " + box.key + " at " + c.width);
                assert.ok(box.w > 0, label + " positive width " + box.key + " at " + c.width);
                // Concrete widths and row positions prove the intended responsive geometry.
                assert.ok(Math.abs(box.w - c.widths[short]) <= EPS, label + " width " + short + " at " + c.width + " got " + box.w);
                assert.ok(Math.abs(box.y - c.ys[short]) <= EPS, label + " y " + short + " at " + c.width + " got " + box.y);
            }
            // No two controls overlap, and every control's center hit point belongs to it alone.
            for (let i = 0; i < layout.boxes.length; i++) {
                const a = layout.boxes[i];
                for (let j = i + 1; j < layout.boxes.length; j++) {
                    const b = layout.boxes[j];
                    assert.equal(overlaps(a, b), false, label + " overlap " + a.key + "/" + b.key + " at " + c.width);
                }
                const center = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
                const hit = layout.boxes.filter(function (b) { return inside(b, center); });
                assert.deepEqual(hit.map(function (b) { return b.key; }), [a.key], label + " hit " + a.key + " at " + c.width);
            }
            // Consecutive controls keep at least the 8 point gap, horizontally or on the next line.
            for (let i = 0; i + 1 < layout.boxes.length; i++) {
                const a = layout.boxes[i];
                const b = layout.boxes[i + 1];
                let gap;
                if (b.y >= a.y + a.h - EPS) {
                    gap = b.y - (a.y + a.h);
                } else if (b.x >= a.x + a.w - EPS) {
                    gap = b.x - (a.x + a.w);
                } else {
                    gap = -1;
                }
                assert.ok(gap + EPS >= 8, label + " gap " + a.key + "->" + b.key + " at " + c.width + " got " + gap);
            }
        }
        return layouts;
    }

    // Navigation wiring at both the full dialog and a wrapped narrow layout: each distinct hit
    // target keeps its own action, and the search field keeps its editor and ArrowDown handoff.
    const events = [];
    const tree = viewModule.render(view(), envFor({
        filter: filterEditor,
        toggleProject: function () { events.push("project"); },
        setStatus: function (v) { events.push("status:" + v); },
        setTime: function (v) { events.push("time:" + v); },
    }));
    checkTree(tree, "english");
    byKey(tree, "session-history-project-trigger").props.onPress();
    byKey(tree, "session-history-status").props.onChange({ value: "archived" });
    byKey(tree, "session-history-time").props.onChange({ value: "7" });
    byKey(tree, "session-history-overflow").props.onChange({ value: "archived" });
    assert.deepEqual(events, ["project", "status:archived", "time:7", "status:archived"]);
    const search = byKey(tree, "session-history-search");
    assert.equal(search.props.editor, filterEditor);
    assert.deepEqual(search.props.keys, ["ArrowDown"]);

    // Long localized labels and a long project name must not change any control's geometry or
    // overlap a chevron: the trigger label truncates before its non-shrinking 16 point chevron.
    const longProject = "A very long project name that must truncate cleanly before its own chevron and never widen the toolbar";
    const longMap = {
        "history.search": "Search sessions across every project and every archived session",
        "history.filter.status": "Status filter with a much longer localized name",
        "history.filter.time": "Last updated window with a much longer localized name",
        "history.filter.allStatuses": "All statuses in a much longer localized label",
        "history.status.active": "Not archived in a much longer localized label",
        "history.status.archived": "Archived in a much longer localized label",
        "history.filter.allTime": "All time across every loaded page and beyond",
        "history.filter.days": "Last {{count}} days in a much longer localized label",
        "history.filter.days.one": "Last day in a much longer localized label",
        "history.more.label": "More history options with a much longer localized name",
        "history.more.placeholder": "More actions…",
        "history.more.archived": "Archived recovery option with a longer localized label",
        "history.project.trigger": "Project: {{project}}",
    };
    const longI18n = {
        T: function (key, args) {
            let text = longMap[key] == null ? key : longMap[key];
            if (args != null) {
                text = text.replace(/\{\{(\w+)\}\}/g, function (_m, name) { return String(args[name]); });
            }
            return text;
        },
    };
    const longTree = viewModule.render(view(), envFor({
        I18n: longI18n,
        project: "project:prj_long",
        projects: [{ value: "project:prj_long", label: longProject }],
        status: "active",
        days: 365,
        filter: filterEditor,
    }));
    const longLayouts = checkTree(longTree, "long labels");
    const shortLayouts = {};
    for (const c of CASES) {
        shortLayouts[c.width] = toolbarLayout(tree, c.width);
        for (let i = 0; i < shortLayouts[c.width].boxes.length; i++) {
            const a = shortLayouts[c.width].boxes[i];
            const b = longLayouts[c.width].boxes[i];
            assert.ok(Math.abs(a.w - b.w) <= EPS && Math.abs(a.h - b.h) <= EPS
                && Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS,
            "long labels must not move " + a.key + " at " + c.width);
        }
    }
    const trigger = byKey(longTree, "session-history-project-trigger");
    assert.ok(trigger.props.label.indexOf(longProject) !== -1);
    const triggerText = trigger.children.find(function (n) { return n.kind === "text"; });
    const triggerIcon = trigger.children.find(function (n) { return n.kind === "icon"; });
    assert.equal(triggerText.props.text, longProject);
    assert.equal(triggerText.props.truncate, true);
    assert.equal(triggerText.props.shrink, true);
    assert.equal(triggerText.props.minW, 0);
    assert.equal(triggerText.props.noWrap, true);
    assert.equal(triggerIcon.props.size, 16);
    assert.equal(triggerIcon.props.shrink, false);
    const textRoom = 200 - trigger.props.pl - trigger.props.pr - trigger.props.gap - triggerIcon.props.size;
    assert.ok(textRoom >= 160, "the trigger keeps a full label line before its chevron");
    assert.ok(longProject.length * 7 > textRoom, "the long project name is forced to truncate rather than overlap");
    // The long filter labels stay inside their bounded selects instead of widening or overlapping.
    assert.equal(byKey(longTree, "session-history-status").props.options[0].label, longMap["history.filter.allStatuses"]);
    assert.equal(
        byKey(longTree, "session-history-time").props.options.some(function (o) { return o.label === longMap["history.filter.allTime"]; }),
        true
    );
});

// ---------------------------------------------------------------------------------------------
// Project picker

// The native project popover's own environment: the entry hands renderProject the applied
// project, its search editor and the controller's options. Nothing here is in flow in the dialog.
function projectEnv(over) {
    return Object.assign({
        I18n: {
            T: function (key, args) {
                if (args == null) {
                    return key;
                }
                return key.replace(/\{\{(\w+)\}\}/g, function (_m, name) {
                    return String(args[name]);
                });
            },
        },
        projects: [],
        project: "all",
        query: "",
        editor: { Version: function () { return 0; } },
        pickProject: function () {},
        toggleProject: function () {},
    }, over || {});
}

test("the project trigger is a stable disclosure button in its own 200pt cell", function () {
    const pressed = [];
    const tree = viewModule.render(view(), envFor({
        toggleProject: function () { pressed.push(1); },
    }));
    const trigger = byKey(tree, "session-history-project-trigger");
    assert.ok(trigger);
    assert.equal(trigger.props.role, "button");
    assert.equal(trigger.props.menuTrigger, true);
    assert.equal(trigger.props.h, 28);
    // Closed, it claims no keys: Escape stays the host's own dismissal.
    assert.equal(trigger.props.keys, undefined);
    assert.equal(trigger.props.onKey, undefined);
    assertHorizontalFrame(trigger, false);
    const icon = trigger.children.find(function (n) { return n.kind === "icon"; });
    assert.equal(icon.props.name, "chevron-down");
    // Same chevron size and muted ink as the host's 16 point Select chevron.
    assert.equal(icon.props.size, 16);
    assert.equal(icon.props.color, "icon-weak");
    // The trigger matches the selects' 28 point height, 8/4 padding and 4 point gap, with the
    // same transparent rest state and hover/press fills instead of a competing boxed surface.
    assert.equal(trigger.props.pl, 8);
    assert.equal(trigger.props.pr, 4);
    assert.equal(trigger.props.gap, 4);
    assert.equal(trigger.props.radius, 4);
    assert.equal(trigger.props.fill, undefined);
    assert.equal(trigger.props.border, undefined);
    assert.equal(trigger.props.hover, "surface-hover");
    assert.equal(trigger.props.press, "surface-press");
    const triggerText = trigger.children.find(function (n) { return n.kind === "text"; });
    assert.equal(triggerText.props.size, 13);
    assert.equal(triggerText.props.weight, "medium");
    assert.equal(triggerText.props.lineHeight, 16);
    trigger.props.onPress();
    assert.deepEqual(pressed, [1]);

    // The column keeps the agreed width and the trigger fills it; closed, it holds nothing else.
    const column = parentOf(tree, trigger);
    assert.equal(column.kind, "col");
    assert.equal(column.props.w, 200);
    assert.equal(column.props.shrink, true);
    assert.equal(column.props.minW, 120);
    assert.equal(trigger.props.w, "full");
    assert.equal(column.children.length, 1);
});

test("the trigger keeps one downward chevron: the host owns Escape and placement", function () {
    let pressed = 0;
    const tree = viewModule.render(view(), envFor({ toggleProject: function () { pressed += 1; } }));
    const trigger = byKey(tree, "session-history-project-trigger");
    assert.ok(trigger);
    // No open state is rendered: a native dismissal has no plugin callback.
    assert.equal(trigger.props.keys, undefined);
    assert.equal(trigger.props.onKey, undefined);
    assert.equal(trigger.children.find(function (n) { return n.kind === "icon"; }).props.name, "chevron-down");
    trigger.props.onPress();
    assert.equal(pressed, 1);
    // Opening the popover adds no in-flow slot to the dialog.
    assert.equal(byKey(tree, "session-history-project-search"), undefined);
});

test("the project popover searches project names and folders, keeping All projects on top", function () {
    const projects = [
        { value: "project:prj_a", label: "Alpha app", paths: ["/work/alpha"] },
        { value: "project:prj_b", label: "Beta app", paths: ["/work/beta"] },
        { value: "dir:/work/gamma", label: "gamma", paths: ["/work/gamma"] },
    ];
    const picks = [];
    const tree = viewModule.renderProject(view(), projectEnv({
        query: "  BETA ",
        projects: projects,
        project: "project:prj_b",
        pickProject: function (value) { picks.push(value); },
    }));
    const field = byKey(tree, "session-history-project-search");
    assert.ok(field);
    assert.equal(field.props.placeholder, "history.project.search");
    // The host owns Escape in the popover contract; the field claims no keys.
    assert.equal(field.props.keys, undefined);
    // The down key always has a drawn target: the first match, else All.
    assert.equal(field.props.focusDown, "session-history-project-project:prj_b");
    assert.deepEqual(projectRowKeys(tree), ["session-history-project-project:prj_b"]);

    const allRow = byKey(tree, "session-history-project-all");
    assert.ok(allRow);
    assert.equal(allRow.props.role, "button");

    // The selected match carries the trailing check, and a press hands the value over.
    const selected = byKey(tree, "session-history-project-project:prj_b");
    const check = selected.children.find(function (n) { return n.kind === "icon"; });
    assert.equal(check.props.name, "check");
    selected.props.onPress();
    assert.deepEqual(picks, ["project:prj_b"]);

    // Folder search is the same match, case-insensitive, on the known paths.
    const byFolder = viewModule.renderProject(view(), projectEnv({ query: "/WORK/GAMMA", projects: projects }));
    assert.deepEqual(projectRowKeys(byFolder), ["session-history-project-dir:/work/gamma"]);
    // A query with no match still leaves All projects, and says so.
    const noMatch = viewModule.renderProject(view(), projectEnv({ query: "zzz", projects: projects }));
    assert.equal(texts(noMatch).includes("history.project.noMatch"), true);
    assert.ok(byKey(noMatch, "session-history-project-all"));
    assert.equal(byKey(noMatch, "session-history-project-search").props.focusDown, "session-history-project-all");
    const note = all(noMatch).find(function (n) { return n.kind === "text" && n.props.text === "history.project.noMatch"; });
    assert.equal(note.props.role, "status");
});

test("an empty project list says so, and All projects is still offered", function () {
    const tree = viewModule.renderProject(view(), projectEnv({ projects: [] }));
    assert.equal(texts(tree).includes("history.project.none"), true);
    assert.ok(byKey(tree, "session-history-project-all"));
    const note = all(tree).find(function (n) { return n.kind === "text" && n.props.text === "history.project.none"; });
    assert.equal(note.props.role, "status");
});

test("the trigger keeps the applied project even when the picker text hides its row", function () {
    const I18n = recordingI18n();
    const projects = [{ value: "project:prj_b", label: "Beta app", paths: ["/work/beta"] }];
    const tree = viewModule.render(view(), envFor({
        I18n: I18n,
        project: "project:prj_b",
        projects: projects,
    }));
    assert.equal(I18n.said.find(function (c) { return c.key === "history.project.trigger"; }).args.project, "Beta app");
    assert.equal(texts(tree).includes("Beta app"), true);
    const open = viewModule.renderProject(view(), projectEnv({ query: "zzz", projects: projects, project: "project:prj_b" }));
    assert.equal(byKey(open, "session-history-project-project:prj_b"), undefined);
    assert.ok(byKey(open, "session-history-project-all"));
});

test("the selected option is marked visually and in its accessible label", function () {
    const tree = viewModule.renderProject(view(), projectEnv({
        project: "project:prj_a",
        projects: [{ value: "project:prj_a", label: "Alpha app", paths: [] }],
    }));
    const row = byKey(tree, "session-history-project-project:prj_a");
    assert.equal(row.props.fill, "surface-3");
    assert.match(row.props.label, /selected/);
    assert.notEqual(byKey(tree, "session-history-project-all").props.fill, "surface-3");
});

// The host's frame stacks children in a column unless told otherwise, so every pressable picker
// frame must say row explicitly: label and indicator share one line.
function assertHorizontalFrame(node, labelGrows) {
    assert.equal(node.props.direction, "row");
    assert.equal(node.props.align, "center");
    const label = node.children.find(function (n) { return n.kind === "text"; });
    assert.ok(label);
    assert.equal(label.props.textAlign, "start");
    assert.equal(label.props.noWrap, true);
    assert.equal(label.props.truncate, true);
    if (labelGrows) {
        assert.equal(label.props.grow, 1);
    } else {
        // The trigger matches the native select's inline geometry: the chevron follows the label
        // with a fixed gap instead of being pinned to the far edge like the old boxed trigger.
        assert.equal(label.props.grow, undefined);
    }
    assert.equal(label.props.shrink, true);
    assert.equal(label.props.minW, 0);
    const icon = node.children.find(function (n) { return n.kind === "icon"; });
    assert.ok(icon);
    assert.equal(icon.props.shrink, false);
}

test("the project trigger and each option are horizontal rows with a non-shrinking indicator", function () {
    const projects = [{ value: "project:prj_a", label: "Alpha app", paths: [] }];
    const tree = viewModule.render(view(), envFor({ project: "project:prj_a", projects: projects }));
    const trigger = byKey(tree, "session-history-project-trigger");
    assert.equal(trigger.props.role, "button");
    assert.equal(trigger.props.h, 28);
    assertHorizontalFrame(trigger, false);

    const open = viewModule.renderProject(view(), projectEnv({ project: "project:prj_a", projects: projects }));
    const option = byKey(open, "session-history-project-project:prj_a");
    assert.equal(option.props.role, "button");
    assertHorizontalFrame(option, true);
});

test("the popover root is the nominal width on an opaque floating surface with one capped scroller", function () {
    const projects = [
        { value: "project:prj_a", label: "Alpha app", paths: [] },
        { value: "project:prj_b", label: "Beta app", paths: [] },
    ];
    const tree = viewModule.renderProject(view(), projectEnv({ projects: projects }));
    // The host draws this popover; its root states the same nominal width as the trigger's cell.
    assert.equal(tree.kind, "col");
    assert.equal(tree.props.w, 200);
    assert.equal(tree.props.fill, "surface-1");
    assert.equal(tree.props.shadow, "floating");
    assert.equal(tree.props.radius, 8);
    assert.equal(tree.props.pad, 8);
    assert.equal(tree.props.gap, 6);
    assert.equal(tree.props.minW, undefined);
    assert.equal(tree.props.shrink, true);
    assert.equal(tree.props.minH, 0);

    // The options scroller is the documented list, capped at about four compact rows.
    const list = projectList(tree);
    assert.equal(list.props.role, "list");
    assert.equal(list.props.focusGroup, true);
    assert.equal(list.props.scrollY, true);
    assert.equal(list.props.shrink, true);
    assert.equal(list.props.minH, 0);
    assert.equal(list.props.maxH >= 105 && list.props.maxH <= 116, true);

    // The dialog keeps two header rows: Search sessions beside the project trigger, then the
    // Status, Last updated and More filters. The popover content is not in either row.
    const dialog = viewModule.render(view(), envFor({ projects: projects }));
    const trigger = byKey(dialog, "session-history-project-trigger");
    const column = parentOf(dialog, trigger);
    assert.equal(column.props.w, tree.props.w);
    assert.equal(column.children.length, 1);
    const searchRow = parentOf(dialog, column);
    assert.equal(searchRow.kind, "row");
    assert.equal(searchRow.props.align, "center");
    assert.equal(searchRow.props.wrap, true);
    assert.equal(searchRow.children.length, 2);
    assert.equal(searchRow.children[0], byKey(dialog, "session-history-search"));
    assert.equal(searchRow.children[1], column);
    const filterRow = parentOf(dialog, byKey(dialog, "session-history-status"));
    assert.equal(filterRow.kind, "row");
    assert.equal(filterRow.props.align, "center");
    assert.equal(filterRow.props.wrap, true);
    assert.equal(filterRow.children.length, 3);
    assert.equal(parentOf(dialog, filterRow), parentOf(dialog, searchRow));
    assert.deepEqual(
        all(dialog).filter(function (n) { return n.kind === "select"; }).map(function (n) { return n.props.key; }),
        ["session-history-status", "session-history-time", "session-history-overflow"],
    );
    assert.equal(projectList(dialog), undefined);
    assert.equal(byKey(dialog, "session-history-project-search"), undefined);
    assert.equal(byKey(dialog, "session-history-project-all"), undefined);
});

// ---------------------------------------------------------------------------------------------
// Registration

test("the registration adds one large dialog, one project popover and one remappable command", function () {
    const { ctx, calls } = fakeCtx([]);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(ctx);

    const dialog = calls.find(function (c) { return c.kind === "AddDialog"; });
    assert.ok(dialog);
    assert.equal(dialog.spec.id, "history");
    assert.equal(dialog.spec.size, "large");
    assert.equal(dialog.spec.title, "history.title");
    assert.equal(typeof dialog.spec.render, "function");

    const popover = calls.find(function (c) { return c.kind === "AddPopover"; });
    assert.ok(popover);
    assert.equal(popover.spec.id, "history-project");
    assert.equal(popover.spec.title, "history.filter.project");
    assert.equal(popover.spec.width, 200);
    assert.equal(typeof popover.spec.render, "function");

    const command = calls.find(function (c) { return c.kind === "AddCommand"; });
    assert.ok(command);
    assert.equal(command.spec.id, "history");
    assert.equal(command.spec.bind, "mod+shift+h");
    // editable keeps the keybind working while a text field (the composer, or its own search) has focus.
    assert.equal(command.spec.editable, true);
    assert.equal(command.spec.title, "command.history");
    assert.equal(typeof command.spec.run, "function");

    // Three registered surfaces, in that order; the picker is its own host-layer popover.
    assert.deepEqual(calls.map(function (c) { return c.kind; }), ["AddDialog", "AddPopover", "AddCommand"]);

    // It only registers: no dialog opened, no popover shown and no read made until the command runs.
    assert.equal(calls.some(function (c) { return c.kind === "dialog.open"; }), false);
    assert.equal(calls.some(function (c) { return c.kind === "popover.toggle"; }), false);
    assert.equal(calls.some(function (c) { return c.kind === "fetch"; }), false);
});

test("the command opens the dialog and reads only the app's own server", async function () {
    const { ctx, calls } = fakeCtx([
        { ok: true, status: 200, json: { data: [{ id: "ses_1", projectID: "p", cost: 0, tokens: {}, time: { created: 1, updated: 2 }, location: { directory: "/work/a" } }], cursor: { next: null } } },
        { ok: true, status: 200, json: [] },
    ]);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(ctx);
    const command = calls.find(function (c) { return c.kind === "AddCommand"; }).spec;
    command.run();
    await tick();
    await tick();

    assert.equal(calls.some(function (c) { return c.kind === "dialog.open" && c.id === "history"; }), true);
    const reads = calls.filter(function (c) { return c.kind === "fetch"; });
    assert.ok(reads.length >= 1);
    for (const read of reads) {
        assert.equal(read.method, "GET");
        assert.equal(String(read.path).startsWith("local:"), true, read.path);
    }
    assert.equal(reads[0].path, "local:/api/session?order=desc&limit=100&parentID=null");
    // The same command toggles it closed.
    command.run();
    assert.equal(calls.some(function (c) { return c.kind === "dialog.close"; }), true);
});

test("a registered render builds a whole tree from the loaded state", async function () {
    const { ctx, calls } = fakeCtx([
        { ok: true, status: 200, json: { data: [{ id: "ses_1", title: "One", projectID: "p", cost: 0, tokens: {}, time: { created: 1, updated: 2 }, location: { directory: "/work/a" } }], cursor: { next: null } } },
        { ok: true, status: 200, json: [] },
    ]);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(ctx);
    const spec = calls.find(function (c) { return c.kind === "AddDialog"; }).spec;
    spec.render(view(), {});
    calls.find(function (c) { return c.kind === "AddCommand"; }).spec.run();
    await tick();
    await tick();
    const tree = spec.render(view(), {});
    const rows = all(tree).filter(function (n) { return n.kind === "frame" && String(n.props.key || "").startsWith("history-row-"); });
    assert.equal(rows.length, 1);
    // The footer count comes through the host catalog's own formatter, so match its key prefix.
    assert.equal(texts(tree).some(function (t) { return String(t).indexOf("history.count") === 0; }), true);
});

test("dismissing by Esc or an outside click lets the controller stand down without re-closing", async function () {
    const { ctx, calls } = fakeCtx([
        { ok: true, status: 200, json: { data: [], cursor: { next: null } } },
        { ok: true, status: 200, json: [] },
    ]);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(ctx);
    const spec = calls.find(function (c) { return c.kind === "AddDialog"; }).spec;
    assert.equal(typeof spec.onDismiss, "function");
    calls.find(function (c) { return c.kind === "AddCommand"; }).spec.run();
    await tick();
    await tick();
    const before = calls.filter(function (c) { return c.kind === "dialog.close"; }).length;
    spec.onDismiss();
    assert.equal(calls.filter(function (c) { return c.kind === "dialog.close"; }).length, before);
});

test("ArrowDown in the search field hands the keyboard to the first row", async function () {
    const { ctx, calls, editors } = fakeCtx([
        { ok: true, status: 200, json: { data: [{ id: "ses_1", title: "One", projectID: "p", cost: 0, tokens: {}, time: { created: 1, updated: 2 }, location: { directory: "/work/a" } }], cursor: { next: null } } },
        { ok: true, status: 200, json: [] },
    ]);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(ctx);
    calls.find(function (c) { return c.kind === "AddCommand"; }).spec.run();
    await tick();
    await tick();

    // The session search is the first editor the entry creates; the project picker has its own.
    const editor = editors[0];
    assert.ok(editor);
    assert.equal(editor.keys.length, 1, "the entry listens for the filter's handed keys");
    const spec = calls.find(function (c) { return c.kind === "AddDialog"; }).spec;
    const field = all(spec.render(view(), {})).find(function (n) { return n.props.key === "session-history-search"; });
    assert.equal(field.props.editor, editor);

    calls.length = 0;
    editor.keys[0]("ArrowDown");
    await tick();
    const focused = calls.filter(function (c) { return c.kind === "focus"; }).map(function (c) { return c.key; });
    assert.deepEqual(focused, ["history-row-ses_1"]);

    // Escape is the host's dismissal, not a row move: the listener leaves it alone.
    calls.length = 0;
    editor.keys[0]("Escape");
    await tick();
    assert.equal(calls.some(function (c) { return c.kind === "focus"; }), false);
});

test("the command declines the key while an unrelated modal is open", function () {
    const { ctx, calls, dialog } = fakeCtx([]);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(ctx);
    const command = calls.find(function (c) { return c.kind === "AddCommand"; }).spec;
    dialog.Open("settings");
    calls.length = 0;
    // Declined synchronously, so the key reaches the modal that owns it.
    assert.equal(command.run(), false);
    assert.equal(calls.some(function (c) { return c.kind === "dialog.open"; }), false);
    assert.equal(calls.some(function (c) { return c.kind === "fetch"; }), false);
});

test("toggling the command closed invalidates a pending read even though native Close does not dismiss", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const { ctx, calls } = fakeCtx([
        pending,
        { ok: true, status: 200, json: [] },
    ]);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(ctx);
    const command = calls.find(function (c) { return c.kind === "AddCommand"; }).spec;
    command.run();
    await tick();
    assert.equal(calls.filter(function (c) { return c.kind === "fetch"; }).length, 1);

    // Native Close does not call onDismiss; the controller's own close must still move the generation.
    command.run();
    assert.equal(calls.some(function (c) { return c.kind === "dialog.close"; }), true);
    const fires = calls.filter(function (c) { return c.kind === "fire"; }).length;

    release({ ok: true, status: 200, json: { data: [{ id: "ses_late", time: { updated: 2 } }], cursor: { next: null } } });
    await tick();
    await tick();

    // The stale answer writes nothing: no project label read, no redraw, no row.
    assert.equal(calls.filter(function (c) { return c.kind === "fetch"; }).length, 1);
    assert.equal(calls.filter(function (c) { return c.kind === "fire"; }).length, fires);
    const spec = calls.find(function (c) { return c.kind === "AddDialog"; }).spec;
    const tree = spec.render(view(), {});
    assert.equal(all(tree).some(function (n) { return n.kind === "frame" && String(n.props.key || "").startsWith("history-row-"); }), false);
});

// ---------------------------------------------------------------------------------------------
// Project picker wiring

const PAGE_EMPTY = { ok: true, status: 200, json: { data: [], cursor: { next: null } } };
const CATALOG_EMPTY = { ok: true, status: 200, json: [] };

// Registers the dialog and opens it once, returning everything the tests need to drive it.
async function openHistory(answers) {
    const made = fakeCtx(answers);
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(made.ctx);
    const command = made.calls.find(function (c) { return c.kind === "AddCommand"; }).spec;
    command.run();
    await tick();
    await tick();
    const spec = made.calls.find(function (c) { return c.kind === "AddDialog"; }).spec;
    const popover = made.calls.find(function (c) { return c.kind === "AddPopover"; }).spec;
    return Object.assign({ spec: spec, popoverSpec: popover, command: command }, made);
}

function sessionsWithCatalog() {
    return [
        { ok: true, status: 200, json: { data: [
            { id: "ses_a", title: "Alpha session", projectID: "prj_a", time: { created: 1, updated: NOW - 3600000 }, location: { directory: "/work/alpha" } },
            { id: "ses_b", title: "Beta session", projectID: "prj_b", time: { created: 1, updated: NOW - 7200000 }, location: { directory: "/work/beta" } },
        ], cursor: { next: null } } },
        { ok: true, status: 200, json: [
            { id: "prj_a", name: "Alpha app", canonical: "/work/alpha" },
            { id: "prj_b", name: "Beta app", canonical: "/work/beta" },
        ] },
    ];
}

test("the trigger opens the native project popover and focuses its search once", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY]);
    made.calls.length = 0;
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    await tick();
    await tick();
    const toggle = made.calls.find(function (c) { return c.kind === "popover.toggle"; });
    assert.ok(toggle);
    assert.deepEqual(toggle.spec, {
        id: "history-project",
        anchorKey: "session-history-project-trigger",
        triggerKey: "session-history-project-trigger",
        side: "bottom",
        align: "start",
        gap: 6,
    });
    assert.deepEqual(focusKeys(made.calls), ["session-history-project-search"]);
    // The content comes from the popover's own registered render, not the dialog tree.
    const tree = made.popoverSpec.render(view());
    assert.ok(byKey(tree, "session-history-project-search"));
    assert.ok(projectList(tree));

    // Pressing again closes it and leaves no new focus intent behind.
    made.calls.length = 0;
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    await tick();
    await tick();
    assert.equal(made.calls.some(function (c) { return c.kind === "popover.close"; }), true);
    assert.deepEqual(focusKeys(made.calls), []);
});

test("clicking the trigger routes typing to the project search field, and reopen or dismissal never steals it", async function () {
    const made = await openHistory(sessionsWithCatalog());
    const trigger = byKey(made.spec.render(view(), {}), "session-history-project-trigger");
    // The active host key names the field: resolve its editor from that rendered field, never by
    // editor index, so the check follows the host's actual keyboard target.
    function activeField() {
        const key = made.activeKey();
        return key == null ? undefined : byKey(made.popoverSpec.render(view()), key);
    }
    function type(text) {
        const field = activeField();
        if (!field || field.kind !== "field") {
            return false;
        }
        field.props.editor.SetText(field.props.editor.Text() + text);
        return true;
    }

    // Click open: assert the host key and type before either tick. A deferred focus would still
    // leave the popover container active here, so this text would be lost.
    made.calls.length = 0;
    const realDefer = globalThis.task.defer;
    let deferred = 0;
    globalThis.task.defer = function (fn) {
        deferred += 1;
        return realDefer(fn);
    };
    try {
        trigger.props.onPress();
    } finally {
        globalThis.task.defer = realDefer;
    }
    // The old deferred focus scheduled exactly one callback here; the field focus is synchronous.
    assert.equal(deferred, 0);
    const ordered = made.calls
        .filter(function (c) { return c.kind === "popover.toggle" || c.kind === "focus"; })
        .map(function (c) { return c.kind === "focus" ? "focus:" + c.key : c.kind; });
    assert.deepEqual(ordered, ["popover.toggle", "focus:session-history-project-search"]);
    assert.equal(made.activeKey(), "session-history-project-search");
    assert.equal(type("beta"), true);
    await tick();
    await tick();
    // Post-tick: a stale deferred focus must not move the keyboard or drop what was typed.
    assert.equal(made.activeKey(), "session-history-project-search");
    assert.equal(activeField().props.editor.Text(), "beta");
    assert.deepEqual(projectRowKeys(made.popoverSpec.render(view())), ["session-history-project-project:prj_b"]);

    // Close: the trigger takes the keyboard back; typing cannot reach the hidden field.
    trigger.props.onPress();
    assert.equal(made.activeKey(), "session-history-project-trigger");
    assert.equal(type("zzz"), false);
    await tick();
    await tick();
    assert.equal(made.activeKey(), "session-history-project-trigger");

    // Reopen: assert the host key and type before either tick again; the query starts fresh.
    trigger.props.onPress();
    assert.equal(made.activeKey(), "session-history-project-search");
    assert.equal(activeField().props.editor.Text(), "");
    assert.equal(type("alpha"), true);
    await tick();
    await tick();
    // Post-tick: the reopened field still owns the keyboard and the typed query.
    assert.equal(made.activeKey(), "session-history-project-search");
    assert.equal(activeField().props.editor.Text(), "alpha");
    assert.deepEqual(projectRowKeys(made.popoverSpec.render(view())), ["session-history-project-project:prj_a"]);

    // Dismissal: the trigger keeps the keyboard and no late focus retakes it.
    made.calls.length = 0;
    made.spec.onDismiss();
    assert.equal(made.activeKey(), "session-history-project-trigger");
    assert.equal(type("x"), false);
    await tick();
    await tick();
    assert.equal(made.activeKey(), "session-history-project-trigger");
    assert.deepEqual(focusKeys(made.calls), []);
});

test("the popover field claims no keys: Escape and focus restoration stay the host's", function () {
    const tree = viewModule.renderProject(view(), projectEnv());
    const field = byKey(tree, "session-history-project-search");
    assert.equal(field.props.keys, undefined);
    assert.equal(field.props.focusDown, "session-history-project-all");
    // The trigger is not a menu trigger: the host anchors the popover to its key.
    const dialog = viewModule.render(view(), envFor({}));
    assert.equal(byKey(dialog, "session-history-project-trigger").props.menuTrigger, true);
});

test("opening then immediately closing leaves the trigger focused, with no late focus", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY]);
    made.calls.length = 0;
    const trigger = byKey(made.spec.render(view(), {}), "session-history-project-trigger");
    trigger.props.onPress();
    trigger.props.onPress();
    await tick();
    await tick();
    // The open's field focus is synchronous and ordered before the close; nothing follows it.
    assert.deepEqual(focusKeys(made.calls), ["session-history-project-search"]);
    assert.equal(made.activeKey(), "session-history-project-trigger");
    assert.equal(made.popover.openId, null);
});

test("the project popover content is a separate registered surface, never in the dialog tree", async function () {
    const made = await openHistory(sessionsWithCatalog());
    const closed = made.spec.render(view(), {});
    assert.equal(byKey(closed, "session-history-project-search"), undefined);
    assert.equal(projectList(closed), undefined);
    assert.equal(byKey(closed, "session-history-project-all"), undefined);
    assert.equal(projectRowKeys(closed).length, 0);
    const searchRow = parentOf(closed, parentOf(closed, byKey(closed, "session-history-project-trigger")));
    assert.equal(searchRow.children.length, 2);
    assert.equal(parentOf(closed, byKey(closed, "session-history-status")).children.length, 3);

    // The popover's own render carries the picker; the History list and footer stay in the dialog.
    const popover = made.popoverSpec.render(view());
    assert.ok(byKey(popover, "session-history-project-search"));
    assert.ok(projectList(popover));
    assert.equal(historyRowIds(closed).length, 2);
    assert.ok(footerTexts(closed).length > 0);
});



test("picking a project changes only that filter, intersects session/time, and survives a reopen", async function () {
    const made = await openHistory(sessionsWithCatalog());
    made.editors[0].SetText("session");
    let tree = made.spec.render(view(), {});
    byKey(tree, "session-history-time").props.onChange({ value: "7" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_a", "ses_b"]);

    byKey(tree, "session-history-project-trigger").props.onPress();
    await tick();
    made.calls.length = 0;
    byKey(made.popoverSpec.render(view()), "session-history-project-project:prj_b").props.onPress();
    await tick();
    await tick();
    // The pick closes the popover, asks for no data, and opens no session.
    assert.equal(made.calls.filter(function (c) { return c.kind === "fetch"; }).length, 0);
    assert.equal(made.calls.some(function (c) { return c.kind === "tab.open"; }), false);
    assert.equal(made.calls.some(function (c) { return c.kind === "popover.close"; }), true);

    tree = made.spec.render(view(), {});
    assert.match(byKey(tree, "session-history-project-trigger").props.label, /Beta app/);
    assert.deepEqual(historyRowIds(tree), ["ses_b"]);
    // The session search and the time span are untouched by the project pick.
    assert.equal(byKey(tree, "session-history-search").props.clearable, true);
    assert.equal(byKey(tree, "session-history-time").props.value, "7");
    // The status filter is untouched too: the pick narrows one dimension only.
    assert.equal(byKey(tree, "session-history-status").props.value, "all");

    // Reopen: the popover query starts empty while the applied project stays Beta.
    byKey(tree, "session-history-project-trigger").props.onPress();
    await tick();
    made.editors[1].SetText("zzz");
    made.spec.onDismiss();
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    await tick();
    assert.equal(made.editors[1].Text(), "");
    tree = made.spec.render(view(), {});
    assert.match(byKey(tree, "session-history-project-trigger").props.label, /Beta app/);
    assert.deepEqual(historyRowIds(tree), ["ses_b"]);
});

test("typing in the project popover changes neither the session search nor its rows, and reads nothing", async function () {
    const made = await openHistory(sessionsWithCatalog());
    made.editors[0].SetText("alpha");
    let tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_a"]);
    const fetches = made.calls.filter(function (c) { return c.kind === "fetch"; }).length;

    byKey(tree, "session-history-project-trigger").props.onPress();
    made.editors[1].SetText("beta");
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_a"]);
    assert.equal(byKey(tree, "session-history-search").props.clearable, true);
    assert.equal(made.calls.filter(function (c) { return c.kind === "fetch"; }).length, fetches);
    // The popover list matches the popover text; the session rows never see it.
    assert.deepEqual(projectRowKeys(made.popoverSpec.render(view())), ["session-history-project-project:prj_b"]);
});

test("project text redraws only the popover, never the dialog or the session query", async function () {
    const made = await openHistory(sessionsWithCatalog());
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    function versions() {
        const d = view();
        made.spec.render(d, {});
        const p = view();
        made.popoverSpec.render(p);
        return { dialog: d.memos[0].version, popover: p.memos[0].version };
    }
    const before = versions();
    made.editors[1].SetText("beta");
    const after = versions();
    assert.equal(after.dialog, before.dialog);
    assert.notEqual(after.popover, before.popover);
    // Popover text never becomes the session query.
    assert.equal(made.editors[0].Text(), "");
});

test("dialog dismissal closes the popover without re-closing the dialog", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY]);
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    await tick();
    made.editors[1].SetText("beta");
    made.calls.length = 0;
    made.spec.onDismiss();
    // The entry resets the popover in place; the host is already tearing the dialog down.
    assert.equal(made.calls.some(function (c) { return c.kind === "dialog.close"; }), false);
    assert.equal(made.calls.some(function (c) { return c.kind === "popover.close"; }), true);
    assert.equal(made.editors[1].Text(), "");
});

test("shortcut-closing and reopening History closes the popover", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY, PAGE_EMPTY, CATALOG_EMPTY]);
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    await tick();
    made.editors[1].SetText("beta");
    made.command.run();
    assert.equal(made.calls.some(function (c) { return c.kind === "dialog.close"; }), true);
    assert.equal(made.popover.openId, null);
    made.command.run();
    await tick();
    await tick();
    // Reopened with a fresh query and no popover.
    assert.equal(made.editors[1].Text(), "");
    assert.equal(made.popover.openId, null);
});

test("a close before the next draw leaves no deferred focus to steal the keyboard", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY]);
    const trigger = byKey(made.spec.render(view(), {}), "session-history-project-trigger");
    made.calls.length = 0;
    // Open then close: the open's synchronous field focus happens once, then the trigger wins.
    trigger.props.onPress();
    trigger.props.onPress();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(made.calls), ["session-history-project-search"]);
    assert.equal(made.activeKey(), "session-history-project-trigger");

    // A fresh open focuses its search exactly once.
    made.calls.length = 0;
    trigger.props.onPress();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(made.calls), ["session-history-project-search"]);
});

test("a dialog close and reopen before a deferred focus runs leaves only the new intent", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY, PAGE_EMPTY, CATALOG_EMPTY]);
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    // Dismiss and reopen History before the popover's deferred focus runs.
    made.spec.onDismiss();
    made.dialog.Close();
    made.calls.length = 0;
    made.command.run();
    await tick();
    await tick();
    // The reopened dialog focuses its search once; the dismissed popover's focus never lands.
    assert.deepEqual(focusKeys(made.calls), ["session-history-search"]);
    assert.equal(made.calls.some(function (c) { return c.kind === "tab.open"; }), false);
});

test("opening a session from a row closes the popover with no focus left pending", async function () {
    const made = await openHistory(sessionsWithCatalog());
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    await tick();
    await tick();
    const row = all(made.spec.render(view(), {})).find(function (n) {
        return n.kind === "frame" && n.props.key === "history-row-ses_a";
    });
    assert.ok(row);
    made.calls.length = 0;
    row.props.onPress();
    await tick();
    await tick();
    assert.equal(made.calls.some(function (c) { return c.kind === "tab.open"; }), true);
    assert.equal(made.popover.openId, null);
    assert.deepEqual(focusKeys(made.calls), []);
});

// ---------------------------------------------------------------------------------------------
// Status filter, end to end

// A page holding one active and one archived root, then a second page with one active root: enough
// to prove status composes with a walk that still has a cursor.
function mixedArchive() {
    return [
        { ok: true, status: 200, json: { data: [
            { id: "ses_live", title: "Live work", projectID: "prj_a", time: { created: 1, updated: NOW - 3600000 }, location: { directory: "/work/alpha" } },
            { id: "ses_arch", title: "Archived work", projectID: "prj_b", time: { created: 1, updated: NOW - 7200000, archived: NOW - 3600000 }, location: { directory: "/work/beta" } },
        ], cursor: { next: "cur_2" } } },
        { ok: true, status: 200, json: [
            { id: "prj_a", name: "Alpha app", canonical: "/work/alpha" },
            { id: "prj_b", name: "Beta app", canonical: "/work/beta" },
        ] },
        { ok: true, status: 200, json: { data: [
            { id: "ses_older", title: "Older work", projectID: "prj_a", time: { created: 1, updated: NOW - 90000000 }, location: { directory: "/work/alpha" } },
        ], cursor: { next: null } } },
    ];
}

test("the dialog defaults to All statuses and each pick narrows without another read", async function () {
    const made = await openHistory(mixedArchive());
    let tree = made.spec.render(view(), {});
    assert.equal(byKey(tree, "session-history-status").props.value, "all");
    // The default view is unchanged: both archive states appear.
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);

    const reads = function () { return made.calls.filter(function (c) { return c.kind === "fetch"; }).length; };
    const before = reads();

    byKey(tree, "session-history-status").props.onChange({ value: "active" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live"]);
    assert.equal(byKey(tree, "session-history-status").props.value, "active");

    byKey(tree, "session-history-status").props.onChange({ value: "archived" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_arch"]);

    // Switching states is a view over loaded rows: no request, and the cursor still offers a page.
    assert.equal(reads(), before);
    assert.equal(byKey(tree, "session-history-more").props.text, "history.more");

    // Composed with search, the archived pick still intersects rather than replacing it.
    made.editors[0].SetText("live");
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), []);
    assert.equal(texts(tree).includes("history.empty.archived.loaded"), true);
    assert.equal(byKey(tree, "session-history-more").props.text, "history.more");
    made.editors[0].SetText("");
});

test("Archived with nothing archived yet keeps a way to reach the unread pages", async function () {
    // Only active rows are loaded, and a cursor remains: the message speaks of loaded results and
    // Load more reaches the rest of the walk.
    const made = await openHistory([
        { ok: true, status: 200, json: { data: [
            { id: "ses_live", title: "Live work", projectID: "prj_a", time: { created: 1, updated: NOW - 3600000 }, location: { directory: "/work/alpha" } },
        ], cursor: { next: "cur_2" } } },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: { data: [
            { id: "ses_arch", title: "Older archived", projectID: "prj_a", time: { created: 1, updated: NOW - 90000000, archived: NOW - 80000000 }, location: { directory: "/work/alpha" } },
        ], cursor: { next: null } } },
    ]);
    let tree = made.spec.render(view(), {});
    byKey(tree, "session-history-status").props.onChange({ value: "archived" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), []);
    assert.equal(texts(tree).includes("history.empty.archived.loaded"), true);
    assert.equal(texts(tree).includes("history.empty.archived"), false);
    byKey(tree, "session-history-more").props.onPress();
    await tick();
    await tick();
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_arch"]);
});

test("an exhausted walk with a status that finds nothing reports nothing and stops offering more", async function () {
    const made = await openHistory([
        { ok: true, status: 200, json: { data: [
            { id: "ses_live", title: "Live work", projectID: "prj_a", time: { created: 1, updated: NOW - 3600000 }, location: { directory: "/work/alpha" } },
        ], cursor: { next: null } } },
        { ok: true, status: 200, json: [] },
    ]);
    let tree = made.spec.render(view(), {});
    byKey(tree, "session-history-status").props.onChange({ value: "archived" });
    tree = made.spec.render(view(), {});
    assert.equal(texts(tree).includes("history.empty.archived"), true);
    assert.equal(byKey(tree, "session-history-more"), undefined);

    // The closed dialog and a reopen keep the applied status, as project and span do.
    made.spec.onDismiss();
    made.command.run();
    await tick();
    await tick();
    tree = made.spec.render(view(), {});
    assert.equal(byKey(tree, "session-history-status").props.value, "archived");
});

// ---------------------------------------------------------------------------------------------
// Archive and Unarchive

test("confirmed active rows draw Archive and archived rows draw Unarchive, each a sibling chip", function () {
    const tree = viewModule.render(view(), envFor({
        rows: [rowData("live"), rowData("arch", { archived: true })],
    }));
    const buttons = all(tree).filter(function (n) { return n.kind === "button"; });
    // The dialog's footer carries Refresh; each row's own trailing action is Archive or Unarchive.
    assert.equal(buttons.some(function (n) { return n.props.key === "session-history-refresh"; }), true);
    const rowButtons = buttons.filter(function (n) { return n.props.key !== "session-history-refresh"; });
    assert.deepEqual(rowButtons.map(function (n) { return n.props.key; }), ["history-archive-live", "history-unarchive-arch"]);
    assert.equal(byKey(tree, "history-archive-live").props.text, "history.archive");
    assert.equal(byKey(tree, "history-archive-live").props.loading, false);
    assert.equal(byKey(tree, "history-archive-live").props.disabled, false);
    assert.equal(byKey(tree, "history-unarchive-arch").props.text, "history.unarchive");
    assert.equal(byKey(tree, "history-unarchive-arch").props.loading, false);
    assert.equal(byKey(tree, "history-unarchive-arch").props.disabled, false);
    assert.equal(byKey(tree, "history-row-arch").children.some(function (n) { return n.props && n.props.key === "session-history-refresh"; }), false);

    // Both actions are beside their row frame, not among its children: a nested press would open
    // the session as well. Each sits in the same non-interactive chip wrapper with no handlers of
    // its own, as the slot's second child beside the row.
    for (const pair of [["live", "archive"], ["arch", "unarchive"]]) {
        const id = pair[0];
        const action = pair[1];
        const rowFrame = byKey(tree, "history-row-" + id);
        const button = byKey(tree, "history-" + action + "-" + id);
        assert.equal(parentOf(tree, button) !== rowFrame, true);
        assert.equal(rowFrame.children.some(function (n) { return n.kind === "button"; }), false);
        const slot = byKey(tree, "history-slot-" + id);
        const chip = byKey(tree, "history-" + action + "-chip-" + id);
        assert.equal(parentOf(tree, chip), slot);
        assert.equal(parentOf(tree, button), chip);
        assert.equal(chip.props.fill, "surface-1");
        assert.equal(chip.props.border, "border-weak");
        assert.equal(chip.props.radius, 4);
        assert.equal(chip.props.shrink, false);
        assert.equal(chip.props.role, undefined);
        assert.equal(chip.props.onPress, undefined);
        assert.equal(chip.props.onKey, undefined);
        assert.equal(button.props.variant, "ghost-muted");
        assert.equal(button.props.shrink, undefined);
        // The row lives in the slot too, inside its own width cell, so both share one line.
        assert.equal(parentOf(tree, parentOf(tree, rowFrame)), slot);
    }

    // Only a confirmed boolean archive state gets an action: an unknown state stays read-only
    // with no slot and no button of either kind.
    for (const bad of [undefined, null, "yes"]) {
        const unknown = viewModule.render(view(), envFor({ rows: [rowData("u", { archived: bad })] }));
        assert.equal(all(unknown).some(function (n) { return n.props && /^history-(un)?archive-/.test(String(n.props.key)); }), false, String(bad));
        assert.equal(byKey(unknown, "history-slot-u"), undefined, String(bad));
    }
});

test("Archive and Unarchive presses act on their own row and never open the session", function () {
    const archived = [];
    const restored = [];
    const opened = [];
    const tree = viewModule.render(view(), envFor({
        rows: [rowData("live"), rowData("arch", { archived: true })],
        archive: function (item) { archived.push(item.id); },
        restore: function (item) { restored.push(item.id); },
        open: function (item) { opened.push(item.id); },
    }));
    byKey(tree, "history-archive-live").props.onPress();
    assert.deepEqual(archived, ["live"]);
    assert.deepEqual(restored, []);
    assert.deepEqual(opened, []);
    byKey(tree, "history-unarchive-arch").props.onPress();
    assert.deepEqual(archived, ["live"]);
    assert.deepEqual(restored, ["arch"]);
    assert.deepEqual(opened, []);
});

test("while one write runs its action is loading, every other row's action is inert, and rows stay", function () {
    const rows = [rowData("arch", { archived: true }), rowData("live"), rowData("other", { archived: true })];

    // Restoring an archived row: its Unarchive is busy; the active row's Archive is disabled.
    const restoringTree = viewModule.render(view(), envFor({ rows: rows, restoring: "arch" }));
    let busy = byKey(restoringTree, "history-unarchive-arch");
    assert.equal(busy.props.loading, true);
    assert.equal(busy.props.disabled, false);
    let live = byKey(restoringTree, "history-archive-live");
    assert.equal(live.props.loading, false);
    assert.equal(live.props.disabled, true);
    let idle = byKey(restoringTree, "history-unarchive-other");
    assert.equal(idle.props.loading, false);
    assert.equal(idle.props.disabled, true);
    let rowFrame = byKey(restoringTree, "history-row-arch");
    assert.ok(rowFrame);
    assert.match(rowFrame.props.label, /history\.status\.archived/);

    // Archiving an active row: its Archive is busy; both archived rows stay drawn but inert.
    const archivingTree = viewModule.render(view(), envFor({ rows: rows, restoring: "live" }));
    busy = byKey(archivingTree, "history-archive-live");
    assert.equal(busy.props.loading, true);
    assert.equal(busy.props.disabled, false);
    for (const key of ["history-unarchive-arch", "history-unarchive-other"]) {
        assert.equal(byKey(archivingTree, key).props.loading, false, key);
        assert.equal(byKey(archivingTree, key).props.disabled, true, key);
    }
    rowFrame = byKey(archivingTree, "history-row-live");
    assert.ok(rowFrame);
    assert.match(rowFrame.props.label, /history\.status\.active/);
});

test("Archive and Unarchive labels name their session and visible text stays short", function () {
    const I18n = recordingI18n();
    const tree = viewModule.render(view(), envFor({
        I18n: I18n,
        rows: [rowData("live", { title: "Release notes" }), rowData("arch", { archived: true, title: "Old notes" })],
    }));
    assert.equal(byKey(tree, "history-archive-live").props.text, "history.archive");
    assert.equal(byKey(tree, "history-unarchive-arch").props.text, "history.unarchive");
    const archiveLabel = I18n.said.find(function (c) { return c.key === "history.archive.label"; });
    const unarchiveLabel = I18n.said.find(function (c) { return c.key === "history.unarchive.label"; });
    assert.ok(archiveLabel);
    assert.ok(unarchiveLabel);
    assert.equal(archiveLabel.args.title, "Release notes");
    assert.equal(unarchiveLabel.args.title, "Old notes");
    // Untitled sessions still name themselves in each accessible label.
    const untitled = recordingI18n();
    viewModule.render(view(), envFor({
        I18n: untitled,
        rows: [rowData("u_live", { title: "" }), rowData("u_arch", { archived: true, title: "" })],
    }));
    assert.equal(untitled.said.find(function (c) { return c.key === "history.archive.label"; }).args.title, "history.untitled");
    assert.equal(untitled.said.find(function (c) { return c.key === "history.unarchive.label"; }).args.title, "history.untitled");
});

test("a row's next draw after Archive or Unarchive flips its action and status", function () {
    // The controller mutates the row it holds; the same object drawn again reads its new state.
    const env = envFor({ rows: [] });
    const item = rowData("live");
    env.rows = [item];
    let tree = viewModule.render(view(), env);
    assert.ok(byKey(tree, "history-archive-live"));
    assert.equal(byKey(tree, "history-unarchive-live"), undefined);
    assert.equal(texts(tree).includes("history.status.active"), true);
    item.archived = true;
    tree = viewModule.render(view(), env);
    assert.equal(byKey(tree, "history-archive-live"), undefined);
    assert.ok(byKey(tree, "history-unarchive-live"));
    assert.equal(texts(tree).includes("history.status.archived"), true);
    item.archived = false;
    tree = viewModule.render(view(), env);
    assert.ok(byKey(tree, "history-archive-live"));
    assert.equal(byKey(tree, "history-unarchive-live"), undefined);
    assert.equal(texts(tree).includes("history.status.active"), true);
});

test("rendered History rows show native Archive and Unarchive with separate activation, shared busy and help", function () {
    const catalog = JSON.parse(fs.readFileSync(path.join(PLUGIN, "locales", "en.json"), "utf8"));
    // Render with the real English catalog instead of literal keys: the proof sees what a reader
    // sees, including accessible names and help copy.
    const I18n = {
        T: function (key, args) {
            const template = catalog[key];
            if (template == null) {
                throw new Error("missing catalog key: " + key);
            }
            if (args == null) {
                return template;
            }
            return template.replace(/\{\{(\w+)\}\}/g, function (_m, name) {
                return String(args[name]);
            });
        },
    };
    const archived = [];
    const restored = [];
    const opened = [];
    const live = rowData("live", { title: "Live work", created: NOW - 86400000, updated: NOW - 3600000 });
    const arch = rowData("arch", { title: "Archived work", archived: true, created: NOW - 30 * 86400000, updated: NOW - 7200000 });
    const base = {
        I18n: I18n,
        rows: [live, arch],
        names: { prj_a: "Alpha app" },
        archive: function (item) { archived.push(item.id); },
        restore: function (item) { restored.push(item.id); },
        open: function (item) { opened.push(item.id); },
    };
    let tree = viewModule.render(view(), envFor(base));

    // Both native actions and both archive-state badges are visible in catalog words.
    const rendered = texts(tree);
    assert.equal(rendered.includes("Not archived"), true);
    assert.equal(rendered.includes("Archived"), true);
    const archiveButton = byKey(tree, "history-archive-live");
    const unarchiveButton = byKey(tree, "history-unarchive-arch");
    assert.equal(archiveButton.props.text, "Archive");
    assert.equal(archiveButton.props.label, "Archive Live work");
    assert.equal(unarchiveButton.props.text, "Unarchive");
    assert.equal(unarchiveButton.props.label, "Unarchive Archived work");
    // One short caption names loaded-session search and keeps Archive separate from Desktop Hide.
    assert.equal(rendered.includes(catalog["history.note"]), true);
    assert.equal(rendered.filter(function (t) { return t === catalog["history.note"]; }).length, 1);

    // Keyboard and structure: rows keep arrow movement and Return; each action is a separate
    // sibling button reached by Tab, with no arrow keys of its own.
    for (const pair of [["live", "history-archive-live"], ["arch", "history-unarchive-arch"]]) {
        const rowFrame = byKey(tree, "history-row-" + pair[0]);
        assert.equal(rowFrame.props.role, "button");
        assert.deepEqual(rowFrame.props.keys, ["ArrowDown", "ArrowUp", "Home", "End"]);
        const action = byKey(tree, pair[1]);
        assert.equal(parentOf(tree, action) !== rowFrame, true);
        assert.equal(rowFrame.children.some(function (n) { return n.kind === "button"; }), false);
        assert.equal(action.props.keys, undefined);
        assert.equal(action.props.onKey, undefined);
    }

    // Read-only row press opens only; neither archive state changes on open.
    byKey(tree, "history-row-live").props.onPress();
    byKey(tree, "history-row-arch").props.onPress();
    assert.deepEqual(opened, ["live", "arch"]);
    assert.deepEqual(archived, []);
    assert.deepEqual(restored, []);

    // Separate activation: Archive hands only its own row to env.archive; Unarchive hands only
    // its own row to env.restore. Neither opens the session or calls the other action.
    archiveButton.props.onPress();
    assert.deepEqual(archived, ["live"]);
    assert.deepEqual(restored, []);
    unarchiveButton.props.onPress();
    assert.deepEqual(archived, ["live"]);
    assert.deepEqual(restored, ["arch"]);
    assert.deepEqual(opened, ["live", "arch"]);

    // Shared env.restoring id: the busy row shows the loader, every other action is disabled, and
    // both rows stay drawn with their current archive words.
    const busyTree = viewModule.render(view(), envFor(Object.assign({}, base, { restoring: "live" })));
    assert.equal(byKey(busyTree, "history-archive-live").props.loading, true);
    assert.equal(byKey(busyTree, "history-archive-live").props.disabled, false);
    assert.equal(byKey(busyTree, "history-unarchive-arch").props.loading, false);
    assert.equal(byKey(busyTree, "history-unarchive-arch").props.disabled, true);
    assert.match(byKey(busyTree, "history-row-live").props.label, /Not archived/);
    assert.match(byKey(busyTree, "history-row-arch").props.label, /Archived/);

    // Confirmed transitions flip each row's action and status; no Hide/Mute substitute appears.
    live.archived = true;
    arch.archived = false;
    tree = viewModule.render(view(), envFor(base));
    assert.equal(byKey(tree, "history-archive-live"), undefined);
    assert.ok(byKey(tree, "history-unarchive-live"));
    assert.ok(byKey(tree, "history-archive-arch"));
    assert.equal(byKey(tree, "history-unarchive-arch"), undefined);
    for (const node of all(tree)) {
        if (node.kind === "button") {
            assert.doesNotMatch(String(node.props.key || "") + " " + String(node.props.text || ""), /snooze|delete|\bhide\b|\bmute\b/i);
        }
    }
});

// ---------------------------------------------------------------------------------------------
// Unarchive, end to end against a stateful fake server

// A server that keeps its sessions in a map, so a PATCH changes what the next GET answers: the
// dialog's own read then proves what was persisted, not what the view hoped.
function copySession(s) {
    return Object.assign({}, s, { time: Object.assign({}, s.time) });
}

function statefulServer(sessions, patchAnswer) {
    const store = sessions.map(copySession);
    const calls = [];
    let answer = patchAnswer;
    return {
        calls: calls,
        store: store,
        server: {
            RequestAsync: async function (method, p, body) {
                calls.push({ kind: "request", method: method, path: p, body: body });
                if (method === "PATCH") {
                    if (answer === "offline") {
                        throw new Error("offline");
                    }
                    if (answer != null && answer.ok === false) {
                        return answer;
                    }
                    const id = decodeURIComponent(String(p).slice("local:/api/session/".length));
                    const found = store.find(function (s) { return s.id === id; });
                    if (found != null) {
                        if (body && body.archived === false) {
                            delete found.time.archived;
                        } else if (body && body.archived === true) {
                            found.time.archived = 1765000000000;
                        }
                    }
                    return answer || { ok: true, status: 204, json: null };
                }
                if (String(p).indexOf("/api/project") === 0) {
                    return { ok: true, status: 200, json: [] };
                }
                // Exact-target GET /api/session/{sessionID} answers the documented v2.6.7 envelope
                // `{ data: Session.Info }`; the retry readback depends on this shape.
                if (String(p).indexOf("local:/api/session/") === 0) {
                    const id = decodeURIComponent(String(p).slice("local:/api/session/".length));
                    const found = store.find(function (s) { return s.id === id; });
                    if (found == null) {
                        return { ok: false, status: 404, json: null };
                    }
                    return { ok: true, status: 200, json: { data: copySession(found) } };
                }
                return {
                    ok: true,
                    status: 200,
                    json: { data: store.map(copySession), cursor: { next: null } },
                };
            },
        },
    };
}

// The entry, registered against a stateful server: an open dialog, its spec, and the server.
async function openAgainst(make) {
    const made = fakeCtx([]);
    // Replace the queued Server with the stateful one before the entry reads its services.
    const realGetService = made.ctx.GetService;
    made.ctx.GetService = function (name) {
        if (name === "Server") {
            return make.server;
        }
        return realGetService(name);
    };
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(made.ctx);
    const command = made.calls.find(function (c) { return c.kind === "AddCommand"; }).spec;
    command.run();
    await tick();
    await tick();
    const spec = made.calls.find(function (c) { return c.kind === "AddDialog"; }).spec;
    return Object.assign({ spec: spec, command: command }, made);
}

function archivedAndActive() {
    return [
        { id: "ses_live", title: "Live work", projectID: "prj_a", time: { created: 1, updated: NOW - 3600000 }, location: { directory: "/work/alpha" } },
        { id: "ses_arch", title: "Archived work", projectID: "prj_b", time: { created: 1, updated: NOW - 7200000, archived: NOW - 3600000 }, location: { directory: "/work/beta" } },
    ];
}

function twoActiveAndArchived() {
    return [
        { id: "ses_live", title: "Live work", projectID: "prj_a", time: { created: 1, updated: NOW - 3600000 }, location: { directory: "/work/alpha" } },
        { id: "ses_other", title: "Other live", projectID: "prj_a", time: { created: 1, updated: NOW - 7200000 }, location: { directory: "/work/alpha" } },
        { id: "ses_arch", title: "Archived work", projectID: "prj_b", time: { created: 1, updated: NOW - 9000000, archived: NOW - 8000000 }, location: { directory: "/work/beta" } },
    ];
}

test("Unarchive sends the documented PATCH and the row becomes active at once", async function () {
    const make = statefulServer(archivedAndActive());
    const made = await openAgainst(make);
    let tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.ok(byKey(tree, "history-unarchive-ses_arch"));
    assert.equal(byKey(tree, "history-unarchive-ses_live"), undefined);

    byKey(tree, "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();

    // Exactly one write, of the agreed shape: the app's own server, that session, archived false.
    const writes = make.calls.filter(function (c) { return c.method === "PATCH"; });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].path, "local:/api/session/ses_arch");
    assert.deepEqual(writes[0].body, { archived: false });
    // No tab opened: the button is not the row.
    assert.equal(made.calls.some(function (c) { return c.kind === "tab.open"; }), false);

    // The row is still listed, now active, with no Unarchive button left.
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.equal(byKey(tree, "history-unarchive-ses_arch"), undefined);
    const rowFrame = byKey(tree, "history-row-ses_arch");
    assert.match(rowFrame.props.label, /history\.status\.active/);
    assert.doesNotMatch(rowFrame.props.label, /history\.status\.archived/);
});

test("the refresh after a restore reads the server's own answer, which now says active", async function () {
    const make = statefulServer(archivedAndActive());
    const made = await openAgainst(make);
    byKey(made.spec.render(view(), {}), "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();

    // Close and reopen: a fresh walk of the same server, which the PATCH really changed.
    made.command.run();
    made.command.run();
    await tick();
    await tick();
    const tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.equal(byKey(tree, "history-unarchive-ses_arch"), undefined);
    assert.match(byKey(tree, "history-row-ses_arch").props.label, /history\.status\.active/);
});

test("the Archived filter empties as rows are restored, with no extra read", async function () {
    const make = statefulServer(archivedAndActive());
    const made = await openAgainst(make);
    let tree = made.spec.render(view(), {});
    byKey(tree, "session-history-status").props.onChange({ value: "archived" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_arch"]);
    const reads = make.calls.filter(function (c) { return c.method === "GET"; }).length;

    byKey(tree, "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();
    tree = made.spec.render(view(), {});
    // The restored row leaves the Archived view, and its live empty state is named plainly.
    assert.deepEqual(historyRowIds(tree), []);
    assert.equal(texts(tree).includes("history.empty.archived"), true);
    // The write is not a read: the loaded pages still stand.
    assert.equal(make.calls.filter(function (c) { return c.method === "GET"; }).length, reads);

    // Active now holds both, and the restored one needs no button.
    byKey(tree, "session-history-status").props.onChange({ value: "active" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.equal(byKey(tree, "history-unarchive-ses_arch"), undefined);
});

test("a refused restore keeps the row archived and shows an error toast whose Retry works", async function () {
    const make = statefulServer(archivedAndActive(), { ok: false, status: 503 });
    const made = await openAgainst(make);
    let tree = made.spec.render(view(), {});
    byKey(tree, "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();

    // The row is exactly as it was, still offering Unarchive.
    tree = made.spec.render(view(), {});
    assert.ok(byKey(tree, "history-unarchive-ses_arch"));
    assert.match(byKey(tree, "history-row-ses_arch").props.label, /history\.status\.archived/);

    // One safe error toast names only the catalog's own classification: never the raw status,
    // response body or exception text.
    assert.equal(made.toasts.length, 1);
    const toast = made.toasts[0];
    assert.equal(toast.variant, "error");
    assert.equal(toast.title, "history.unarchive.failed");
    assert.equal(toast.description, "history.restoreUnknown");
    assert.equal(String(toast.description).includes("503"), false);
    // It offers Retry, so the failure is reachable again without hunting for the row.
    assert.equal(Array.isArray(toast.actions), true);
    assert.equal(toast.actions.length, 1);
    assert.equal(toast.actions[0].label, "history.retry");

    // Retry is the user's own press: it re-reads the exact local target before writing, and the
    // server now accepts that same session's restore.
    make.server.RequestAsync = (function (inner) {
        return async function (method, p, body) {
            if (method === "PATCH") {
                make.calls.push({ kind: "request", method: method, path: p, body: body });
                const id = decodeURIComponent(String(p).slice("local:/api/session/".length));
                const found = make.store.find(function (s) { return s.id === id; });
                if (found != null) {
                    delete found.time.archived;
                }
                return { ok: true, status: 204, json: null };
            }
            return inner(method, p, body);
        };
    })(make.server.RequestAsync);
    const beforeRetry = make.calls.length;
    toast.actions[0].run();
    await tick();
    await tick();
    const retried = make.calls.slice(beforeRetry).filter(function (c) { return c.kind === "request"; });
    assert.deepEqual(retried.map(function (c) { return c.method; }), ["GET", "PATCH"]);
    assert.equal(retried[0].path, "local:/api/session/ses_arch");
    assert.equal(retried[1].path, "local:/api/session/ses_arch");
    assert.deepEqual(retried[1].body, { archived: false });
    tree = made.spec.render(view(), {});
    assert.equal(byKey(tree, "history-unarchive-ses_arch"), undefined);
    assert.match(byKey(tree, "history-row-ses_arch").props.label, /history\.status\.active/);
});

test("a restore that fails on transport says the safe generic message and offers Retry", async function () {
    const make = statefulServer(archivedAndActive(), "offline");
    const made = await openAgainst(make);
    byKey(made.spec.render(view(), {}), "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();
    assert.equal(made.toasts.length, 1);
    // No raw exception text leaks: the safe classification is the catalog's own message.
    assert.equal(made.toasts[0].title, "history.unarchive.failed");
    assert.equal(made.toasts[0].description, "history.restoreUnknown");
    assert.equal(String(made.toasts[0].description).includes("offline"), false);
    assert.equal(made.toasts[0].actions[0].label, "history.retry");
});

test("an ordinary (active) history offers Archive on each row, no Unarchive, and makes no write", async function () {
    const make = statefulServer([
        { id: "ses_a", title: "One", projectID: "prj_a", time: { created: 1, updated: NOW - 3600000 }, location: { directory: "/work/alpha" } },
        { id: "ses_b", title: "Two", projectID: "prj_a", time: { created: 1, updated: NOW - 7200000 }, location: { directory: "/work/alpha" } },
    ]);
    const made = await openAgainst(make);
    const tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_a", "ses_b"]);
    assert.equal(all(tree).some(function (n) { return String(n.props && n.props.key || "").indexOf("history-unarchive-") === 0; }), false);
    assert.ok(byKey(tree, "history-archive-ses_a"));
    assert.ok(byKey(tree, "history-archive-ses_b"));
    assert.equal(make.calls.some(function (c) { return c.method !== "GET"; }), false);
    // Both rows keep their complete old structure: the lit fill plus two lines.
    const rowFrame = byKey(tree, "history-row-ses_a");
    assert.equal(rowFrame.props.role, "button");
    assert.deepEqual(rowFrame.children.map(function (n) { return n.kind; }), ["box", "row", "row"]);
});

test("while the write runs the button shows the host's loader and takes no second press", async function () {
    let release;
    const made = fakeCtx([]);
    const live = archivedAndActive();
    let pending = null;
    const stateful = statefulServer(live);
    const inner = stateful.server.RequestAsync;
    stateful.server.RequestAsync = function (method, p, body) {
        if (method === "PATCH") {
            stateful.calls.push({ kind: "request", method: method, path: p, body: body });
            return new Promise(function (resolve) { pending = resolve; });
        }
        return inner(method, p, body);
    };
    const realGetService = made.ctx.GetService;
    made.ctx.GetService = function (name) {
        return name === "Server" ? stateful.server : realGetService(name);
    };
    require(path.join(PLUGIN, "history-entry.js"))(made.ctx);
    made.calls.find(function (c) { return c.kind === "AddCommand"; }).spec.run();
    await tick();
    await tick();
    const spec = made.calls.find(function (c) { return c.kind === "AddDialog"; }).spec;

    byKey(spec.render(view(), {}), "history-unarchive-ses_arch").props.onPress();
    await tick();
    // Mid-write: loading, disabled, and still archived in the row's words.
    let tree = spec.render(view(), {});
    const busy = byKey(tree, "history-unarchive-ses_arch");
    assert.equal(busy.props.loading, true);
    assert.match(byKey(tree, "history-row-ses_arch").props.label, /history\.status\.archived/);
    // A second press while it runs sends nothing.
    busy.props.onPress();
    await tick();
    assert.equal(stateful.calls.filter(function (c) { return c.method === "PATCH"; }).length, 1);

    pending({ ok: true, status: 204, json: null });
    await tick();
    await tick();
    tree = spec.render(view(), {});
    assert.equal(byKey(tree, "history-unarchive-ses_arch"), undefined);
    assert.match(byKey(tree, "history-row-ses_arch").props.label, /history\.status\.active/);
});

test("the retry toast's Retry restores again, and no other surface writes", async function () {
    const make = statefulServer(archivedAndActive(), { ok: false, status: 500 });
    const made = await openAgainst(make);
    byKey(made.spec.render(view(), {}), "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();
    const before = make.calls.filter(function (c) { return c.method === "PATCH"; }).length;
    assert.equal(before, 1);

    // A press on an active row is not a write; only the archived row ever offers the button.
    const tree = made.spec.render(view(), {});
    assert.equal(byKey(tree, "history-unarchive-ses_live"), undefined);
    // Retry re-reads the exact local target before answering that same session once more.
    make.store.find(function (s) { return s.id === "ses_arch"; }).time.archived = 1765000000000;
    const beforeRetry = make.calls.length;
    made.toasts[0].actions[0].run();
    await tick();
    await tick();
    const retried = make.calls.slice(beforeRetry).filter(function (c) { return c.kind === "request"; });
    assert.deepEqual(retried.map(function (c) { return c.method; }), ["GET", "PATCH"]);
    assert.equal(retried[0].path, "local:/api/session/ses_arch");
    assert.equal(retried[1].path, "local:/api/session/ses_arch");
    assert.equal(make.calls.filter(function (c) { return c.method === "PATCH"; }).length, before + 1);
});

test("after a restore the keyboard lands on a row that is still drawn, or the search field", async function () {
    // The restored row stays listed: the keyboard goes back to it, now an active row.
    const stays = await openAgainst(statefulServer(archivedAndActive()));
    stays.calls.length = 0;
    byKey(stays.spec.render(view(), {}), "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(stays.calls), ["history-row-ses_arch"]);

    // In the Archived view the restored row vanishes: the keyboard goes to the row still shown.
    const leaves = await openAgainst(statefulServer(archivedAndActive()));
    let tree = leaves.spec.render(view(), {});
    byKey(tree, "session-history-status").props.onChange({ value: "archived" });
    tree = leaves.spec.render(view(), {});
    leaves.calls.length = 0;
    byKey(tree, "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();
    await tick();
    // In the Archived view the restored row vanishes and nothing else matches, so the keyboard
    // returns to the search field rather than to a row that is no longer drawn.
    assert.deepEqual(focusKeys(leaves.calls), ["session-history-search"]);
});

test("a refused restore leaves the keyboard where it was: no focus is moved by a failed write", async function () {
    const made = await openAgainst(statefulServer(archivedAndActive(), { ok: false, status: 500 }));
    made.calls.length = 0;
    byKey(made.spec.render(view(), {}), "history-unarchive-ses_arch").props.onPress();
    await tick();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(made.calls), []);
});

// ---------------------------------------------------------------------------------------------
// Archive, end to end against a stateful fake server

test("Archive sends the documented PATCH and the row becomes archived at once", async function () {
    const make = statefulServer(archivedAndActive());
    const made = await openAgainst(make);
    let tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.ok(byKey(tree, "history-archive-ses_live"));
    assert.equal(byKey(tree, "history-archive-ses_arch"), undefined);

    byKey(tree, "history-archive-ses_live").props.onPress();
    await tick();
    await tick();

    // Exactly one write, of the agreed shape: the app's own server, that session, archived true.
    const writes = make.calls.filter(function (c) { return c.method === "PATCH"; });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].path, "local:/api/session/ses_live");
    assert.deepEqual(writes[0].body, { archived: true });
    // No tab opened: the button is not the row.
    assert.equal(made.calls.some(function (c) { return c.kind === "tab.open"; }), false);

    // The row is still listed, now archived, with Unarchive offered instead of Archive.
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.equal(byKey(tree, "history-archive-ses_live"), undefined);
    assert.ok(byKey(tree, "history-unarchive-ses_live"));
    const rowFrame = byKey(tree, "history-row-ses_live");
    assert.match(rowFrame.props.label, /history\.status\.archived/);
    assert.doesNotMatch(rowFrame.props.label, /history\.status\.active/);
});

test("the refresh after an archive reads the server's own answer, which now says archived", async function () {
    const make = statefulServer(archivedAndActive());
    const made = await openAgainst(make);
    byKey(made.spec.render(view(), {}), "history-archive-ses_live").props.onPress();
    await tick();
    await tick();

    // Close and reopen: a fresh walk of the same server, which the PATCH really changed.
    made.command.run();
    made.command.run();
    await tick();
    await tick();
    const tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.equal(byKey(tree, "history-archive-ses_live"), undefined);
    assert.ok(byKey(tree, "history-unarchive-ses_live"));
    assert.match(byKey(tree, "history-row-ses_live").props.label, /history\.status\.archived/);
});

test("the Active filter empties as rows are archived, with no extra read", async function () {
    const make = statefulServer(archivedAndActive());
    const made = await openAgainst(make);
    let tree = made.spec.render(view(), {});
    byKey(tree, "session-history-status").props.onChange({ value: "active" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live"]);
    const reads = make.calls.filter(function (c) { return c.method === "GET"; }).length;

    byKey(tree, "history-archive-ses_live").props.onPress();
    await tick();
    await tick();
    tree = made.spec.render(view(), {});
    // The archived row leaves the Active view, and its live empty state is named plainly.
    assert.deepEqual(historyRowIds(tree), []);
    assert.equal(texts(tree).includes("history.empty.active"), true);
    // The write is not a read: the loaded pages still stand.
    assert.equal(make.calls.filter(function (c) { return c.method === "GET"; }).length, reads);

    // Archived now holds both, and the newly archived row offers Unarchive, not Archive.
    byKey(tree, "session-history-status").props.onChange({ value: "archived" });
    tree = made.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_arch"]);
    assert.equal(byKey(tree, "history-archive-ses_live"), undefined);
    assert.ok(byKey(tree, "history-unarchive-ses_live"));
});

test("a refused archive keeps the row active and shows an error toast whose Retry works", async function () {
    const make = statefulServer(archivedAndActive(), { ok: false, status: 503 });
    const made = await openAgainst(make);
    let tree = made.spec.render(view(), {});
    byKey(tree, "history-archive-ses_live").props.onPress();
    await tick();
    await tick();

    // The row is exactly as it was, still offering Archive.
    tree = made.spec.render(view(), {});
    assert.ok(byKey(tree, "history-archive-ses_live"));
    assert.match(byKey(tree, "history-row-ses_live").props.label, /history\.status\.active/);

    // One safe error toast names only the catalog's own classification: never the raw status,
    // response body or exception text.
    assert.equal(made.toasts.length, 1);
    const toast = made.toasts[0];
    assert.equal(toast.variant, "error");
    assert.equal(toast.title, "history.archive.failed");
    assert.equal(toast.description, "history.archiveUnknown");
    assert.equal(String(toast.description).includes("503"), false);
    // It offers Retry, so the uncertain outcome is reachable again without hunting for the row.
    assert.equal(Array.isArray(toast.actions), true);
    assert.equal(toast.actions.length, 1);
    assert.equal(toast.actions[0].label, "history.retry");

    // Retry is the user's own press: it re-reads the exact local target before writing, and the
    // server now accepts that same session's archive.
    make.server.RequestAsync = (function (inner) {
        return async function (method, p, body) {
            if (method === "PATCH") {
                make.calls.push({ kind: "request", method: method, path: p, body: body });
                const id = decodeURIComponent(String(p).slice("local:/api/session/".length));
                const found = make.store.find(function (s) { return s.id === id; });
                if (found != null) {
                    found.time.archived = 1765000000000;
                }
                return { ok: true, status: 204, json: null };
            }
            return inner(method, p, body);
        };
    })(make.server.RequestAsync);
    const beforeRetry = make.calls.length;
    toast.actions[0].run();
    await tick();
    await tick();
    const retried = make.calls.slice(beforeRetry).filter(function (c) { return c.kind === "request"; });
    assert.deepEqual(retried.map(function (c) { return c.method; }), ["GET", "PATCH"]);
    assert.equal(retried[0].path, "local:/api/session/ses_live");
    assert.equal(retried[1].path, "local:/api/session/ses_live");
    assert.deepEqual(retried[1].body, { archived: true });
    tree = made.spec.render(view(), {});
    assert.equal(byKey(tree, "history-archive-ses_live"), undefined);
    assert.ok(byKey(tree, "history-unarchive-ses_live"));
    assert.match(byKey(tree, "history-row-ses_live").props.label, /history\.status\.archived/);
});

test("an archive that fails on transport says the safe generic message and offers Retry", async function () {
    const make = statefulServer(archivedAndActive(), "offline");
    const made = await openAgainst(make);
    byKey(made.spec.render(view(), {}), "history-archive-ses_live").props.onPress();
    await tick();
    await tick();
    assert.equal(made.toasts.length, 1);
    // No raw exception text leaks: the safe classification is the catalog's own message.
    assert.equal(made.toasts[0].title, "history.archive.failed");
    assert.equal(made.toasts[0].description, "history.archiveUnknown");
    assert.equal(String(made.toasts[0].description).includes("offline"), false);
    assert.equal(made.toasts[0].actions[0].label, "history.retry");
});

test("while the archive write runs the button shows the host's loader and takes no second press", async function () {
    const made = fakeCtx([]);
    const stateful = statefulServer(archivedAndActive());
    const inner = stateful.server.RequestAsync;
    let pending = null;
    stateful.server.RequestAsync = function (method, p, body) {
        if (method === "PATCH") {
            stateful.calls.push({ kind: "request", method: method, path: p, body: body });
            return new Promise(function (resolve) { pending = resolve; });
        }
        return inner(method, p, body);
    };
    const realGetService = made.ctx.GetService;
    made.ctx.GetService = function (name) {
        return name === "Server" ? stateful.server : realGetService(name);
    };
    require(path.join(PLUGIN, "history-entry.js"))(made.ctx);
    made.calls.find(function (c) { return c.kind === "AddCommand"; }).spec.run();
    await tick();
    await tick();
    const spec = made.calls.find(function (c) { return c.kind === "AddDialog"; }).spec;

    byKey(spec.render(view(), {}), "history-archive-ses_live").props.onPress();
    await tick();
    // Mid-write: the busy row shows the loader, stays active in its words, and its sibling action
    // shares the busy guard so it is plainly disabled.
    let tree = spec.render(view(), {});
    const busy = byKey(tree, "history-archive-ses_live");
    assert.equal(busy.props.loading, true);
    assert.equal(busy.props.disabled, false);
    assert.match(byKey(tree, "history-row-ses_live").props.label, /history\.status\.active/);
    assert.equal(byKey(tree, "history-unarchive-ses_arch").props.disabled, true);
    // A second press while it runs sends nothing.
    busy.props.onPress();
    await tick();
    assert.equal(stateful.calls.filter(function (c) { return c.method === "PATCH"; }).length, 1);

    pending({ ok: true, status: 204, json: null });
    await tick();
    await tick();
    tree = spec.render(view(), {});
    assert.equal(byKey(tree, "history-archive-ses_live"), undefined);
    assert.ok(byKey(tree, "history-unarchive-ses_live"));
    assert.match(byKey(tree, "history-row-ses_live").props.label, /history\.status\.archived/);
});

test("the retry toast's Retry archives again, and no other surface writes", async function () {
    const make = statefulServer(archivedAndActive(), { ok: false, status: 500 });
    const made = await openAgainst(make);
    byKey(made.spec.render(view(), {}), "history-archive-ses_live").props.onPress();
    await tick();
    await tick();
    const before = make.calls.filter(function (c) { return c.method === "PATCH"; }).length;
    assert.equal(before, 1);

    // An archived row never offers Archive; only the active row does.
    const tree = made.spec.render(view(), {});
    assert.equal(byKey(tree, "history-archive-ses_arch"), undefined);
    // Retry re-reads the exact local target before answering that same session once more.
    const beforeRetry = make.calls.length;
    made.toasts[0].actions[0].run();
    await tick();
    await tick();
    const retried = make.calls.slice(beforeRetry).filter(function (c) { return c.kind === "request"; });
    assert.deepEqual(retried.map(function (c) { return c.method; }), ["GET", "PATCH"]);
    assert.equal(retried[0].path, "local:/api/session/ses_live");
    assert.equal(retried[1].path, "local:/api/session/ses_live");
    assert.deepEqual(retried[1].body, { archived: true });
    assert.equal(make.calls.filter(function (c) { return c.method === "PATCH"; }).length, before + 1);
});

test("after an archive the keyboard lands on a row that is still drawn, or the search field", async function () {
    // The archived row stays listed in All: the keyboard goes back to it, now archived.
    const stays = await openAgainst(statefulServer(archivedAndActive()));
    stays.calls.length = 0;
    byKey(stays.spec.render(view(), {}), "history-archive-ses_live").props.onPress();
    await tick();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(stays.calls), ["history-row-ses_live"]);

    // In the Active view with another active row, the archived row vanishes and focus moves to its
    // still-drawn neighbour.
    const neighbor = await openAgainst(statefulServer(twoActiveAndArchived()));
    let tree = neighbor.spec.render(view(), {});
    byKey(tree, "session-history-status").props.onChange({ value: "active" });
    tree = neighbor.spec.render(view(), {});
    assert.deepEqual(historyRowIds(tree), ["ses_live", "ses_other"]);
    neighbor.calls.length = 0;
    byKey(tree, "history-archive-ses_live").props.onPress();
    await tick();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(neighbor.calls), ["history-row-ses_other"]);

    // In the Active view with nothing else left, the archived row vanishes and the keyboard
    // returns to the search field rather than to a row that is no longer drawn.
    const leaves = await openAgainst(statefulServer(archivedAndActive()));
    tree = leaves.spec.render(view(), {});
    byKey(tree, "session-history-status").props.onChange({ value: "active" });
    tree = leaves.spec.render(view(), {});
    leaves.calls.length = 0;
    byKey(tree, "history-archive-ses_live").props.onPress();
    await tick();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(leaves.calls), ["session-history-search"]);
});

test("a refused archive leaves the keyboard where it was: no focus is moved by a failed write", async function () {
    const made = await openAgainst(statefulServer(archivedAndActive(), { ok: false, status: 500 }));
    made.calls.length = 0;
    byKey(made.spec.render(view(), {}), "history-archive-ses_live").props.onPress();
    await tick();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(made.calls), []);
});

// ---------------------------------------------------------------------------------------------
// Project picker: what the reader sees first

function petvetoraOptions() {
    return [
        { value: "dir:/p/PetVetora/contact-sheets", label: "contact-sheets", paths: ["/p/PetVetora/contact-sheets"] },
        { value: "dir:/p/PetVetora/latest", label: "latest", paths: ["/p/PetVetora/latest"] },
        { value: "dir:/p/PetVetora/out", label: "out", paths: ["/p/PetVetora/out"] },
        { value: "project:prj_pet", label: "PetVetora", paths: ["/p/PetVetora"] },
        { value: "dir:/p/PetVetora/related-names", label: "related-names", paths: ["/p/PetVetora/related-names"] },
        { value: "dir:/p/PetVetora/shots", label: "shots", paths: ["/p/PetVetora/shots"] },
    ];
}

test("the typed project is the first row, ahead of the folders that merely contain its name", function () {
    const tree = viewModule.renderProject(view(), projectEnv({
        query: "petvetora",
        projects: petvetoraOptions(),
    }));
    // All projects stays pinned at the top; the project itself is the first match after it.
    assert.deepEqual(projectRowKeys(tree), [
        "session-history-project-project:prj_pet",
        "session-history-project-dir:/p/PetVetora/contact-sheets",
        "session-history-project-dir:/p/PetVetora/latest",
        "session-history-project-dir:/p/PetVetora/out",
        "session-history-project-dir:/p/PetVetora/related-names",
        "session-history-project-dir:/p/PetVetora/shots",
    ]);
    // ArrowDown lands on that first match, not on a subfolder.
    assert.equal(byKey(tree, "session-history-project-search").props.focusDown, "session-history-project-project:prj_pet");
});

test("the scroller is keyed by its query, so a retype starts at the top", function () {
    const options = petvetoraOptions();
    const typed = projectList(viewModule.renderProject(view(), projectEnv({ query: "petvetora", projects: options })));
    const typedAgain = projectList(viewModule.renderProject(view(), projectEnv({ query: "petvetora", projects: options })));
    // The same query keeps its scroller (its own offset and rows) across redraws.
    assert.equal(typed.props.key, typedAgain.props.key);
    // A different query is a different scroller: no inherited offset can hide the new first row.
    const narrowed = projectList(viewModule.renderProject(view(), projectEnv({ query: "pet", projects: options })));
    assert.notEqual(narrowed.props.key, typed.props.key);
    const cleared = projectList(viewModule.renderProject(view(), projectEnv({ query: "", projects: options })));
    assert.notEqual(cleared.props.key, typed.props.key);
    assert.notEqual(cleared.props.key, narrowed.props.key);
});

test("clearing and retyping never changes the applied project, only what the picker lists", function () {
    const options = petvetoraOptions();
    for (const query of ["", "petvetora", "sho", "zzz", "  PetVetora  "]) {
        const picks = [];
        const tree = viewModule.renderProject(view(), projectEnv({
            query: query,
            projects: options,
            project: "project:prj_pet",
            pickProject: function (value) { picks.push(value); },
        }));
        // The applied project is untouched by the picker's text, and still marked when it lists.
        const own = byKey(tree, "session-history-project-project:prj_pet");
        if (own != null) {
            assert.equal(own.props.fill, "surface-3", query);
        }
        assert.deepEqual(picks, [], query);
        // All projects is always offered, whatever the query.
        assert.ok(byKey(tree, "session-history-project-all"), query);
    }
});

test("a folder-only match is still listed and reachable, just after the label matches", function () {
    const options = petvetoraOptions().concat([
        { value: "dir:/srv/pet", label: "archive", paths: ["/srv/pet"] },
    ]);
    const tree = viewModule.renderProject(view(), projectEnv({ query: "petvetora", projects: options }));
    assert.deepEqual(projectRowKeys(tree), [
        "session-history-project-project:prj_pet",
        "session-history-project-dir:/p/PetVetora/contact-sheets",
        "session-history-project-dir:/p/PetVetora/latest",
        "session-history-project-dir:/p/PetVetora/out",
        "session-history-project-dir:/p/PetVetora/related-names",
        "session-history-project-dir:/p/PetVetora/shots",
    ]);
    // The folder-only option matches its own query, and its press hands that value over.
    const picks = [];
    const folder = viewModule.renderProject(view(), projectEnv({
        query: "/srv/pet",
        projects: options,
        pickProject: function (value) { picks.push(value); },
    }));
    assert.deepEqual(projectRowKeys(folder), ["session-history-project-dir:/srv/pet"]);
    byKey(folder, "session-history-project-dir:/srv/pet").props.onPress();
    assert.deepEqual(picks, ["dir:/srv/pet"]);
});

test("while one session's restore runs, the other rows' buttons take no press", function () {
    const restored = [];
    const tree = viewModule.render(view(), envFor({
        rows: [rowData("arch", { archived: true }), rowData("other", { archived: true })],
        restoring: "arch",
        restore: function (item) { restored.push(item.id); },
    }));
    // The busy row's own button shows the loader.
    assert.equal(byKey(tree, "history-unarchive-arch").props.loading, true);
    // The rest are inert rather than clickable-but-ignored: one write at a time, visibly. The host
    // honours `disabled` (a direct handler call here bypasses it), and the controller refuses a
    // second write on its own, which its own tests prove.
    const other = byKey(tree, "history-unarchive-other");
    assert.equal(other.props.disabled, true);
    assert.equal(other.props.loading, false);
    assert.deepEqual(restored, []);
});

// ---------------------------------------------------------------------------------------------
// Inbox: archived pending navigation and partial coverage

function inboxI18n() {
    return {
        T: function (key, args) {
            if (args == null) {
                return key;
            }
            return key.replace(/\{\{(\w+)\}\}/g, function (_m, name) {
                return String(args[name]);
            });
        },
    };
}

function inboxEntry(id, over) {
    return Object.assign({
        session: { id: id, serverId: "local", title: "Session " + id, directory: "/work/alpha" },
        status: "approval",
        since: NOW - 3600000,
        unread: false,
        blocked: { kind: "permission", id: "perm_" + id, sessionId: id, text: "Run a command", input: ["command: ls"] },
    }, over || {});
}

function inboxEnv(over) {
    return Object.assign({
        I18n: inboxI18n(),
        sections: { needs: [], archivedPending: [], working: [], recent: [] },
        now: NOW,
        query: "",
        filter: { Version: function () { return 0; } },
        hovered: null,
        sidebar: false,
        partial: false,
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
        cardTop: function (_k, top) { return top; },
        focusAnswer: function () {},
        keepFocus: function () {},
        enterCard: function () {},
        leaveCard: function () {},
        draft: function () { return { picks: {}, typed: {} }; },
        answer: function () { return null; },
        sending: { kind: null, id: null, choice: null },
        pick: function () {},
        submit: function () {},
        decide: function () {},
    }, over || {});
}

function groupKeys(tree) {
    return all(tree)
        .filter(function (n) { return n.props && /^group-/.test(String(n.props.key || "")); })
        .map(function (n) { return n.props.key; });
}

test("Inbox puts archived pending owners after needs, navigation-only with no hover or reply card", function () {
    const opened = [];
    const entered = [];
    const hovered = [];
    const need = inboxEntry("need");
    const arch = inboxEntry("arch", {
        status: "input",
        blocked: {
            kind: "question",
            id: "q_arch",
            sessionId: "arch",
            title: "Confirm",
            text: "Which branch?",
            fields: [{ key: "f1", title: "Confirm", description: "Which branch?", kind: "text", options: [], custom: false, required: false }],
        },
    });
    const working = inboxEntry("work", { status: "working", blocked: null });
    const recent = inboxEntry("recent", { status: "idle", blocked: null });
    const env = inboxEnv({
        sections: { needs: [need], archivedPending: [arch], working: [working], recent: [recent] },
        open: function (e) { opened.push(e.session.id); },
        hover: function (e) { hovered.push(e.session.id); },
        enterCard: function (e) { entered.push(e.session.id); },
    });
    const tree = inboxViewModule.render(view(), env);

    // Archived pending sits after Catch up (needs), before Working and Recent.
    assert.deepEqual(groupKeys(tree), ["group-catchup", "group-archivedPending", "group-working", "group-recent"]);
    assert.equal(texts(tree).includes("section.archivedPending"), true);
    assert.equal(texts(tree).includes("inbox.archivedPending.note"), true);

    // The archived pending row is normal-shaped, opens its owner session, and has no hover or
    // ArrowLeft reply path.
    const archRow = byKey(tree, "row-local:arch");
    assert.ok(archRow);
    assert.equal(archRow.props.role, "button");
    assert.equal(archRow.props.onHover, undefined);
    assert.equal(archRow.props.keys, undefined);
    assert.equal(archRow.props.onKey, undefined);
    assert.match(archRow.props.label, /Session arch/);
    assert.match(archRow.props.label, /waiting\.answer/);
    assert.match(archRow.props.label, /section\.archivedPending/);
    archRow.props.onPress();
    assert.deepEqual(opened, ["arch"]);
    assert.deepEqual(hovered, []);
    assert.deepEqual(entered, []);

    // A normal blocked row keeps its hover reply path and ArrowLeft entry.
    const needRow = byKey(tree, "row-local:need");
    assert.equal(typeof needRow.props.onHover, "function");
    assert.deepEqual(needRow.props.keys, ["ArrowLeft"]);
    needRow.props.onKey();
    assert.deepEqual(entered, ["need"]);
    needRow.props.onHover({ entered: true });
    assert.deepEqual(hovered, ["need"]);

    // Keyboard structure and the filter field stay intact.
    const list = byKey(tree, "inbox-pill-list");
    assert.equal(list.props.role, "list");
    assert.equal(list.props.focusGroup, true);
    assert.deepEqual(byKey(tree, "inbox-pill-filter").props.keys, ["ArrowDown", "ArrowUp"]);

    // Even if an old hover selection names the archived owner, no reply card is drawn for it.
    const noCard = inboxViewModule.render(view(), inboxEnv({
        sections: { needs: [], archivedPending: [arch], working: [], recent: [] },
        hovered: "local:arch",
    }));
    assert.equal(byKey(noCard, "inbox-pill-hover"), undefined);
});

test("Inbox filters the archived pending group like the others and omits it when empty", function () {
    const arch = inboxEntry("arch", { session: { id: "arch", serverId: "local", title: "Archive migration", directory: "/work/alpha" } });
    const recent = inboxEntry("recent", { status: "idle", blocked: null, session: { id: "recent", serverId: "local", title: "Current work", directory: "/work/beta" } });
    const matching = inboxViewModule.render(view(), inboxEnv({
        sections: { needs: [], archivedPending: [arch], working: [], recent: [recent] },
        query: "migration",
    }));
    assert.deepEqual(groupKeys(matching), ["group-archivedPending"]);
    assert.ok(byKey(matching, "row-local:arch"));
    assert.equal(byKey(matching, "row-local:recent"), undefined);

    const none = inboxViewModule.render(view(), inboxEnv({
        sections: { needs: [], archivedPending: [], working: [], recent: [recent] },
    }));
    assert.deepEqual(groupKeys(none), ["group-recent"]);
    assert.equal(texts(none).includes("section.archivedPending"), false);
    assert.equal(texts(none).includes("inbox.archivedPending.note"), false);
});

test("Inbox shows partial coverage honestly and always keeps the concise Hide/Mute help", function () {
    const arch = inboxEntry("arch");
    const rows = inboxViewModule.render(view(), inboxEnv({
        sections: { needs: [], archivedPending: [arch], working: [], recent: [] },
        partial: true,
    }));
    const note = byKey(rows, "inbox-partial");
    assert.ok(note);
    assert.equal(note.props.role, "status");
    assert.equal(texts(rows).includes("inbox.partial"), true);
    assert.ok(byKey(rows, "row-local:arch"));
    assert.deepEqual(groupKeys(rows), ["group-archivedPending"]);

    const full = inboxViewModule.render(view(), inboxEnv({
        sections: { needs: [], archivedPending: [arch], working: [], recent: [] },
        partial: false,
    }));
    assert.equal(byKey(full, "inbox-partial"), undefined);
    assert.equal(texts(full).includes("inbox.partial"), false);

    // Concise native Hide/Mute help is present whether or not rows or a partial note show.
    for (const tree of [rows, full, inboxViewModule.render(view(), inboxEnv({ sections: {} }))]) {
        const help = byKey(tree, "inbox-hide-help");
        assert.ok(help);
        assert.equal(texts(tree).includes("inbox.hideHelp"), true);
    }

    // No Hide substitute, Snooze, Archive or Delete action is added to the Inbox tree.
    const buttons = all(full).filter(function (n) { return n.kind === "button"; });
    for (const b of buttons) {
        assert.doesNotMatch(String(b.props.key || ""), /snooze|delete|archive|hide-session|mute/i);
    }
});

test("History header More overflow reaches Archived recovery with a filter return path and explicit restore", function () {
    const picks = [];
    const restored = [];
    const opened = [];
    const rows = [rowData("live"), rowData("arch", { archived: true, title: "Archived report" })];
    const projects = [{ value: "project:prj_b", label: "Beta" }];
    const base = {
        project: "project:prj_b",
        days: 7,
        status: "active",
        projects: projects,
        rows: [rows[0]],
        setStatus: function (v) { picks.push(v); },
        restore: function (item) { restored.push(item.id); },
        open: function (item) { opened.push(item.id); },
    };
    let tree = viewModule.render(view(), envFor(base));
    const more = byKey(tree, "session-history-overflow");
    assert.ok(more);
    assert.equal(more.kind, "select");
    assert.equal(more.props.label, "history.more.label");
    assert.equal(more.props.placeholder, "history.more.placeholder");
    assert.equal(typeof more.props.w, "number");
    assert.equal(more.props.value, "");
    assert.deepEqual(more.props.options.map(function (o) { return o.value; }), ["archived"]);
    assert.equal(more.props.options[0].label, "history.more.archived");

    // It lives in the header toolbar as a native select, with no primary tab strip added.
    const toolbar = parentOf(tree, more);
    assert.equal(toolbar.kind, "row");
    assert.equal(toolbar.children[toolbar.children.length - 1], more);
    assert.equal(all(tree).some(function (n) { return n.props && (n.props.role === "tab" || n.props.role === "tablist"); }), false);

    // The primary Status filter stays All / Not archived / Archived, with the current pick shown.
    const statusBefore = byKey(tree, "session-history-status");
    assert.deepEqual(statusBefore.props.options.map(function (o) { return o.value; }), ["all", "active", "archived"]);
    assert.equal(statusBefore.props.value, "active");

    // Overflow reaches Archived recovery through the existing setStatus contract.
    more.props.onChange({ value: "archived" });
    assert.deepEqual(picks, ["archived"]);

    // The controller applies the Archived filter; project, span and the status return path stay.
    tree = viewModule.render(view(), envFor(Object.assign({}, base, { status: "archived", rows: [rows[1]] })));
    assert.equal(byKey(tree, "session-history-status").props.value, "archived");
    assert.equal(byKey(tree, "session-history-project-trigger").props.label, "history.project.trigger");
    assert.equal(byKey(tree, "session-history-time").props.value, "7");
    assert.deepEqual(historyRowIds(tree), ["arch"]);
    assert.equal(texts(tree).includes("history.statusWindow"), true);

    // Archived recovery still requires the row's own explicit Unarchive press, never a row open.
    const unarchive = byKey(tree, "history-unarchive-arch");
    assert.ok(unarchive);
    unarchive.props.onPress();
    assert.deepEqual(restored, ["arch"]);
    assert.deepEqual(opened, []);

    // Current filter return path: the Status select returns to the prior filter and row list, and
    // the More overflow stays available for another jump.
    byKey(tree, "session-history-status").props.onChange({ value: "active" });
    assert.deepEqual(picks, ["archived", "active"]);
    tree = viewModule.render(view(), envFor(Object.assign({}, base, { status: "active", rows: [rows[0]] })));
    assert.equal(byKey(tree, "session-history-status").props.value, "active");
    assert.deepEqual(historyRowIds(tree), ["live"]);
    assert.equal(byKey(tree, "history-unarchive-live"), undefined);
    assert.ok(byKey(tree, "session-history-overflow"));
});

// ---------------------------------------------------------------------------------------------
// Native recovery UX: active/stale/refresh, Hide/Mute help and archive wording

test("Refresh is explicit in the ready dialog and its running state keeps rows and selection", function () {
    let calls = 0;
    const rows = [rowData("a"), rowData("arch", { archived: true })];
    const refresh = function () { calls += 1; };
    const tree = viewModule.render(view(), envFor({ rows: rows, status: "archived", refresh: refresh }));
    const button = byKey(tree, "session-history-refresh");
    assert.ok(button);
    assert.equal(button.props.text, "history.refresh");
    assert.equal(button.props.loading, false);
    assert.equal(button.props.variant, "ghost");
    assert.equal(button.props.size, "small");
    button.props.onPress();
    assert.equal(calls, 1);

    // While refreshing: the button shows the host's loader and takes no second press; the rows,
    // their keys and the applied filter stay exactly where they were.
    const before = historyRowIds(tree);
    const refreshing = viewModule.render(view(), envFor({ rows: rows, status: "archived", refreshing: true, refresh: refresh }));
    const busy = byKey(refreshing, "session-history-refresh");
    assert.equal(busy.props.loading, true);
    assert.equal(busy.props.label, "history.refreshing");
    busy.props.onPress();
    assert.equal(calls, 1);
    assert.equal(footerTexts(refreshing).includes("history.refreshing"), true);
    assert.deepEqual(historyRowIds(refreshing), before);
    assert.equal(byKey(refreshing, "session-history-status").props.value, "archived");
    assert.ok(byKey(refreshing, "history-unarchive-arch"));

    // Refresh belongs to the ready dialog's footer; initial loading and error have their own state.
    assert.equal(byKey(viewModule.render(view(), envFor({ phase: "loading" })), "session-history-refresh"), undefined);
    assert.equal(byKey(viewModule.render(view(), envFor({ phase: "error", failed: "list" })), "session-history-refresh"), undefined);
});

test("a stale snapshot says so without hiding rows or pretending to be complete", function () {
    const rows = [rowData("a"), rowData("arch", { archived: true })];
    const stale = viewModule.render(view(), envFor({ rows: rows, stale: true }));
    const note = byKey(stale, "session-history-stale");
    assert.ok(note);
    assert.equal(texts(stale).includes("history.stale"), true);
    assert.equal(all(stale).some(function (n) { return n.kind === "text" && n.props.text === "history.stale" && n.props.role === "status"; }), true);
    assert.deepEqual(historyRowIds(stale), ["a", "arch"]);
    assert.equal(byKey(stale, "session-history-refresh").props.loading, false);

    const fresh = viewModule.render(view(), envFor({ rows: rows, stale: false }));
    assert.equal(byKey(fresh, "session-history-stale"), undefined);
    assert.equal(texts(fresh).includes("history.stale"), false);
});

test("History names All, Not archived and Archived clearly and draws the one short caption", function () {
    const I18n = recordingI18n();
    const tree = viewModule.render(view(), envFor({ I18n: I18n, status: "active", rows: [rowData("a")] }));
    const select = byKey(tree, "session-history-status");
    assert.deepEqual(select.props.options.map(function (o) { return o.value; }), ["all", "active", "archived"]);
    assert.deepEqual(select.props.options.map(function (o) { return o.label; }), [
        "history.filter.allStatuses",
        "history.status.active",
        "history.status.archived",
    ]);
    assert.equal(select.props.value, "active");
    // The active filter is stated in the footer as well, so the narrowed list is never a surprise.
    assert.equal(I18n.said.find(function (c) { return c.key === "history.statusWindow"; }).args.status, "history.status.active");
    // One short caption is always present, once, in every phase; the verbose help is gone.
    for (const phase of ["ready", "loading", "error"]) {
        const drawn = viewModule.render(view(), envFor({ phase: phase }));
        const captions = all(drawn).filter(function (n) { return n.kind === "text" && n.props.text === "history.note"; });
        assert.equal(captions.length, 1, phase);
        assert.equal(texts(drawn).includes("history.hideHelp"), false, phase);
        assert.equal(texts(drawn).includes("history.recoveryHelp"), false, phase);
        assert.equal(texts(drawn).includes("history.scope"), false, phase);
    }
});

test("archived recovery keeps bounded row text, stable keyboard and no substitute actions", function () {
    const longTitle = "Quarterly planning notes for the release candidate and follow-ups";
    const rows = [rowData("arch", { archived: true, title: longTitle }), rowData("live")];
    const tree = viewModule.render(view(), envFor({ rows: rows }));
    const row = byKey(tree, "history-row-arch");
    assert.equal(row.props.role, "button");
    assert.deepEqual(row.props.keys, ["ArrowDown", "ArrowUp", "Home", "End"]);
    // Overflow stays bounded: text truncates and shrinks, the action chip never does, and the
    // row's accessible label still names the whole title and archive state.
    const titleNode = all(row).find(function (n) { return n.kind === "text" && n.props.text === longTitle; });
    assert.ok(titleNode);
    assert.equal(titleNode.props.truncate, true);
    assert.equal(titleNode.props.shrink, true);
    assert.equal(titleNode.props.minW, 0);
    assert.match(row.props.label, /Quarterly planning notes/);
    assert.match(row.props.label, /history\.status\.archived/);
    const badge = all(row).find(function (n) { return n.kind === "text" && n.props.text === "history.status.archived"; });
    assert.equal(badge.props.noWrap, true);

    // Unarchive belongs only to the archived row and Archive only to the active row; neither is
    // nested inside a row, while Refresh lives in the footer and More in the header.
    const buttonKeys = all(tree).filter(function (n) { return n.kind === "button"; }).map(function (n) { return n.props.key; });
    assert.deepEqual(buttonKeys, ["history-unarchive-arch", "history-archive-live", "session-history-refresh"]);
    assert.equal(row.children.some(function (n) { return n.props && n.props.key === "session-history-refresh"; }), false);
    assert.equal(byKey(tree, "history-unarchive-live"), undefined);
    assert.equal(byKey(tree, "history-archive-arch"), undefined);
    for (const pair of [["arch", "unarchive"], ["live", "archive"]]) {
        const id = pair[0];
        const action = pair[1];
        const chip = byKey(tree, "history-" + action + "-chip-" + id);
        assert.equal(chip.props.shrink, false);
        const button = byKey(tree, "history-" + action + "-" + id);
        assert.equal(parentOf(tree, button), chip);
        assert.equal(button.props.label, "history." + action + ".label");
    }

    // No Hide/Mute substitute, Snooze or Delete action is offered by a button or an overflow
    // option; the only row actions are the two native archive-state buttons.
    const nativeActions = new Set(["history-unarchive-arch", "history-archive-live", "session-history-refresh"]);
    for (const node of all(tree)) {
        if (node.kind === "button") {
            assert.equal(nativeActions.has(node.props.key), true, String(node.props.key));
            assert.doesNotMatch(String(node.props.key || "") + " " + String(node.props.text || ""), /snooze|delete|\bhide\b|\bmute\b/i);
            if (node.props.key !== "session-history-refresh") {
                assert.match(String(node.props.text), /^history\.(un)?archive$/);
            }
        }
        if (node.kind === "select" && node.props.key === "session-history-overflow") {
            for (const option of node.props.options) {
                assert.doesNotMatch(String(option.value) + " " + String(option.label), /snooze|delete|\bhide\b|\bmute\b/i);
            }
        }
    }

    // The stale/refreshing redraws keep the same row keys, order and keyboard keys (focus by id).
    for (const state of [{ stale: true }, { refreshing: true }]) {
        const again = viewModule.render(view(), envFor(Object.assign({ rows: rows }, state)));
        assert.deepEqual(historyRowIds(again), ["arch", "live"]);
        assert.deepEqual(byKey(again, "history-row-arch").props.keys, ["ArrowDown", "ArrowUp", "Home", "End"]);
        assert.equal(byKey(again, "session-history-status").props.value, "all");
    }
});

test("the English catalog has the required plain recovery strings and no interpolation in them", function () {
    const catalog = JSON.parse(fs.readFileSync(path.join(PLUGIN, "locales", "en.json"), "utf8"));
    const required = [
        "inbox.openFailed",
        "inbox.accessDenied",
        "inbox.replyFailed",
        "inbox.replyStale",
        "history.openFailed",
        "history.accessDenied",
        "history.restoreMissing",
        "history.restoreUnknown",
        "history.restoreInvalid",
        "history.archive.failed",
        "history.archiveUnknown",
        "history.archiveMissing",
        "history.archiveInvalid",
    ];
    for (const key of required) {
        assert.equal(typeof catalog[key], "string", key);
        assert.ok(catalog[key].trim() !== "", key);
        assert.equal(/\{\{/.test(catalog[key]), false, key);
    }
    assert.equal(catalog["history.filter.allStatuses"], "All");
    assert.equal(catalog["history.status.active"], "Not archived");
    assert.equal(catalog["history.status.archived"], "Archived");
    assert.equal(catalog["history.archive"], "Archive");
    assert.equal(catalog["history.archive.label"], "Archive {{title}}");
    assert.equal(catalog["history.unarchive"], "Unarchive");
    assert.equal(catalog["history.unarchive.label"], "Unarchive {{title}}");
    assert.match(catalog["inbox.hideHelp"], /Hide and Mute/);
    // The header caption is one short line; the old verbose help keys are removed.
    assert.match(catalog["history.note"], /Search covers loaded sessions/);
    assert.match(catalog["history.note"], /Archive/);
    assert.match(catalog["history.note"], /Desktop Hide/);
    assert.equal(catalog["history.scope"], undefined);
    assert.equal(catalog["history.hideHelp"], undefined);
    assert.equal(catalog["history.recoveryHelp"], undefined);
    // An uncertain archive outcome is not reported as a definite failure.
    assert.match(catalog["history.archiveUnknown"], /confirm/i);
    assert.match(catalog["history.archiveUnknown"], /whether/);
    assert.equal(catalog["inbox.partial"].trim() !== "", true);
    assert.equal(catalog["section.archivedPending"].trim() !== "", true);
    // The header More overflow names itself and its Archived recovery option plainly.
    assert.equal(catalog["history.more.label"].trim() !== "", true);
    assert.match(catalog["history.more.placeholder"], /…/);
    assert.match(catalog["history.more.archived"], /Archived/);
});

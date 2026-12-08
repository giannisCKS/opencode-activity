// Synthetic contract checks for the Session history view and its registration.
//
// No Rune host is involved: `@opencode/ui` is stubbed with node factories that record their props,
// and a fake `ctx` records the dialog and command that were registered. These check the things a
// hand-written view can silently get wrong: a dialog that is `large` and titled, a command with the
// agreed id and keybind, filters wired to the controller, rows that say archived/active in words,
// and the loading/empty/error/partial states all reaching the tree.

const test = require("node:test");
const assert = require("node:assert/strict");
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
    const services = {
        Server: {
            RequestAsync: async function (method, p) {
                calls.push({ kind: "fetch", method: method, path: p });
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
            Toggle: function (spec) { this.openId = spec.id; calls.push({ kind: "popover.toggle", spec: spec }); },
            Close: function () { const id = this.openId; this.openId = null; calls.push({ kind: "popover.close", id: id }); },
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
        Layout: { Focus: function (key) { calls.push({ kind: "focus", key: key }); } },
        Theme: { Current: function () { return { id: "light" }; }, IsDark: function () { return false; } },
    };
    return {
        calls: calls,
        dialog: services.Dialog,
        popover: services.Popover,
        editors: editors,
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
                const changed = [];
                const keys = [];
                const editor = {
                    Text: function () { return text; },
                    SetText: function (v) { text = v; for (const fn of changed) fn(v); },
                    Version: function () { return text.length; },
                    Focus: function () {},
                    Blur: function () {},
                    Focused: function () { return false; },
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
        filter: { Version: function () { return 0; } },
        projects: [],
        version: 1,
        scrollTo: null,
        move: function () {},
        open: function () {},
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

function byKey(tree, key) {
    return all(tree).find(function (n) { return n.props && n.props.key === key; });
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
    // that order, so Status is the neighbour of All time.
    assert.equal(selects.length, 2);
    const [status, time] = selects;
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

test("the scope line is always drawn, so the all-projects/all-archive view is stated", function () {
    for (const phase of ["ready", "loading", "error"]) {
        const tree = viewModule.render(view(), envFor({ phase: phase }));
        assert.equal(texts(tree).includes("history.scope"), true, phase);
    }
});

test("both filter selects stay native neighbours in one shrinkable toolbar cell", function () {
    const tree = viewModule.render(view(), envFor({}));
    const selects = all(tree).filter(function (n) { return n.kind === "select"; });
    assert.deepEqual(selects.map(function (n) { return n.props.key; }), ["session-history-status", "session-history-time"]);
    for (const select of selects) {
        // Same native control, not a custom menu: labelled, and none of the picker popover machinery.
        assert.equal(typeof select.props.label, "string");
        assert.equal(select.props.menuTrigger, undefined);
        assert.equal(typeof select.props.w, "number");
    }
    // Status is drawn before Last updated, in the cell that follows the project trigger's cell, and
    // that cell may shrink so the search field keeps its room.
    const cell = parentOf(tree, selects[0]);
    assert.equal(parentOf(tree, selects[1]), cell);
    assert.equal(cell.kind, "row");
    assert.equal(cell.props.shrink, true);
    assert.equal(cell.props.minW, 0);
    const toolbar = parentOf(tree, cell);
    assert.equal(toolbar.kind, "row");
    assert.equal(toolbar.children.length, 3);
    assert.equal(toolbar.children[2], cell);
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
    assertHorizontalFrame(trigger);
    const icon = trigger.children.find(function (n) { return n.kind === "icon"; });
    assert.equal(icon.props.name, "chevron-down");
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
function assertHorizontalFrame(node) {
    assert.equal(node.props.direction, "row");
    assert.equal(node.props.align, "center");
    const label = node.children.find(function (n) { return n.kind === "text"; });
    assert.ok(label);
    assert.equal(label.props.textAlign, "start");
    assert.equal(label.props.noWrap, true);
    assert.equal(label.props.truncate, true);
    assert.equal(label.props.grow, 1);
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
    assertHorizontalFrame(trigger);

    const open = viewModule.renderProject(view(), projectEnv({ project: "project:prj_a", projects: projects }));
    const option = byKey(open, "session-history-project-project:prj_a");
    assert.equal(option.props.role, "button");
    assertHorizontalFrame(option);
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
    const list = byKey(tree, "session-history-project-list");
    assert.equal(list.props.role, "list");
    assert.equal(list.props.focusGroup, true);
    assert.equal(list.props.scrollY, true);
    assert.equal(list.props.shrink, true);
    assert.equal(list.props.minH, 0);
    assert.equal(list.props.maxH >= 105 && list.props.maxH <= 116, true);

    // The dialog keeps one row of three toolbar cells: search, the project trigger, then the
    // filters cell (Status beside Last updated). The popover content is not in it.
    const dialog = viewModule.render(view(), envFor({ projects: projects }));
    const trigger = byKey(dialog, "session-history-project-trigger");
    const column = parentOf(dialog, trigger);
    assert.equal(column.props.w, tree.props.w);
    assert.equal(column.children.length, 1);
    const toolbar = parentOf(dialog, column);
    assert.equal(toolbar.kind, "row");
    assert.equal(toolbar.props.align, "start");
    assert.equal(toolbar.children.length, 3);
    assert.deepEqual(
        all(dialog).filter(function (n) { return n.kind === "select"; }).map(function (n) { return n.props.key; }),
        ["session-history-status", "session-history-time"],
    );
    assert.equal(byKey(dialog, "session-history-project-list"), undefined);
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
    assert.ok(byKey(tree, "session-history-project-list"));

    // Pressing again closes it and leaves no new focus intent behind.
    made.calls.length = 0;
    byKey(made.spec.render(view(), {}), "session-history-project-trigger").props.onPress();
    await tick();
    await tick();
    assert.equal(made.calls.some(function (c) { return c.kind === "popover.close"; }), true);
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

test("a deferred project focus does not land once the popover is closed", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY]);
    made.calls.length = 0;
    const trigger = byKey(made.spec.render(view(), {}), "session-history-project-trigger");
    trigger.props.onPress();
    trigger.props.onPress();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(made.calls), []);
    assert.equal(made.popover.openId, null);
});

test("the project popover content is a separate registered surface, never in the dialog tree", async function () {
    const made = await openHistory(sessionsWithCatalog());
    const closed = made.spec.render(view(), {});
    assert.equal(byKey(closed, "session-history-project-search"), undefined);
    assert.equal(byKey(closed, "session-history-project-list"), undefined);
    assert.equal(byKey(closed, "session-history-project-all"), undefined);
    assert.equal(projectRowKeys(closed).length, 0);
    const toolbar = parentOf(closed, parentOf(closed, byKey(closed, "session-history-project-trigger")));
    assert.equal(toolbar.children.length, 3);

    // The popover's own render carries the picker; the History list and footer stay in the dialog.
    const popover = made.popoverSpec.render(view());
    assert.ok(byKey(popover, "session-history-project-search"));
    assert.ok(byKey(popover, "session-history-project-list"));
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

test("a close before the deferred focus runs leaves one intent, with no stale focus", async function () {
    const made = await openHistory([PAGE_EMPTY, CATALOG_EMPTY]);
    const trigger = byKey(made.spec.render(view(), {}), "session-history-project-trigger");
    made.calls.length = 0;
    // Open then close before the deferred focus runs: only the close's intent lands.
    trigger.props.onPress();
    trigger.props.onPress();
    await tick();
    await tick();
    assert.deepEqual(focusKeys(made.calls), []);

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

// Synthetic registration-level checks for History live updates, refresh and restore recovery.
//
// These drive the real history-entry.js registration against a mock Rune window: a fake Server
// records the event subscriptions it is given and lets a test fire host events, Dialog tracks the
// open dialog, and a stubbed history-view captures the environment the entry hands the view. No
// private state or internal controller function is reached; everything is observed through the
// registered dialog, its rendered environment, requests and toasts.

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..");
const NOW = 1765000000000;
const HOUR = 3600000;

// ---------------------------------------------------------------------------------------------
// Stubs and helpers

let CAPTURE = null;

const viewStub = {
    render: function (_v, env) {
        if (CAPTURE != null) {
            CAPTURE.env = env;
            CAPTURE.envs.push(env);
        }
        return null;
    },
    renderProject: function (_v, env) {
        if (CAPTURE != null) {
            CAPTURE.projectEnv = env;
            CAPTURE.projectEnvs.push(env);
        }
        return null;
    },
    age: function () {
        return "";
    },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === "@self/history") {
        return require(path.join(PLUGIN, "history.js"));
    }
    if (request === "@self/history-view") {
        return viewStub;
    }
    if (request === "@opencode/ui") {
        return {};
    }
    return originalLoad.call(this, request, parent, isMain);
};

globalThis.task = {
    defer: function (fn) {
        setImmediate(fn);
        return { cancel: function () {} };
    },
    delay: function (_seconds, fn) {
        setImmediate(fn);
        return { cancel: function () {} };
    },
    wait: function () {
        return new Promise(function () {});
    },
    spawn: function (fn) {
        Promise.resolve().then(fn);
        return { cancel: function () {} };
    },
};

function tick() {
    return new Promise(function (resolve) {
        setImmediate(resolve);
    });
}

async function flush(count) {
    const rounds = count == null ? 8 : count;
    for (let i = 0; i < rounds; i++) {
        await tick();
    }
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise(function (res, rej) {
        resolve = res;
        reject = rej;
    });
    return { promise: promise, resolve: resolve, reject: reject };
}

function signal() {
    let version = 0;
    const listeners = [];
    return {
        Fire: function () {
            version += 1;
            for (const fn of listeners.slice()) {
                fn();
            }
        },
        Version: function () {
            return version;
        },
        Connect: function (fn) {
            listeners.push(fn);
            return {
                Disconnect: function () {
                    const at = listeners.indexOf(fn);
                    if (at !== -1) {
                        listeners.splice(at, 1);
                    }
                },
            };
        },
    };
}

function eventSignal() {
    const listeners = [];
    return {
        Connect: function (fn) {
            listeners.push(fn);
            return {
                Disconnect: function () {
                    const at = listeners.indexOf(fn);
                    if (at !== -1) {
                        listeners.splice(at, 1);
                    }
                },
            };
        },
        listeners: function () {
            return listeners.slice();
        },
    };
}

function connectionSignal() {
    const listeners = [];
    return {
        Connect: function (fn) {
            listeners.push(fn);
            return {
                Disconnect: function () {
                    const at = listeners.indexOf(fn);
                    if (at !== -1) {
                        listeners.splice(at, 1);
                    }
                },
            };
        },
        fire: function (connected) {
            for (const fn of listeners.slice()) {
                fn(connected);
            }
        },
        count: function () {
            return listeners.length;
        },
    };
}

function editor() {
    let text = "";
    const changed = [];
    const keys = [];
    const focusChanges = [];
    const ed = {
        Text: function () {
            return text;
        },
        SetText: function (value) {
            text = value;
            for (const fn of changed.slice()) {
                fn(value);
            }
        },
        Version: function () {
            return text.length;
        },
        Focus: function () {},
        Blur: function () {},
        Focused: function () {
            return false;
        },
        Changed: {
            Connect: function (fn) {
                changed.push(fn);
                return { Disconnect: function () {} };
            },
        },
        Submitted: {
            Connect: function () {
                return { Disconnect: function () {} };
            },
        },
        FocusChanged: {
            Connect: function (fn) {
                focusChanges.push(fn);
                return { Disconnect: function () {} };
            },
        },
        KeyPressed: {
            Connect: function (fn) {
                keys.push(fn);
                return { Disconnect: function () {} };
            },
        },
    };
    ed.changed = changed;
    ed.keys = keys;
    ed.focusChanges = focusChanges;
    return ed;
}

function session(over) {
    const base = {
        id: "ses_a",
        projectID: "prj_a",
        cost: 0,
        tokens: {},
        time: { created: NOW - 10 * HOUR, updated: NOW - 2 * HOUR },
        location: { directory: "/work/alpha" },
        title: "Alpha session",
    };
    const out = Object.assign({}, base, over || {});
    if (over && over.time) {
        out.time = over.time;
    }
    if (over && over.location) {
        out.location = over.location;
    }
    return out;
}

function page(rows, next) {
    return { data: rows, cursor: { next: next == null ? null : next, previous: null } };
}

function reply(json, status) {
    const code = status == null ? 200 : status;
    return { ok: code >= 200 && code < 300, status: code, json: json };
}

// A single-session lookup in the documented v2.6.7 envelope: GET /api/session/{sessionID} answers
// `{ data: Session.Info }` (data required, no bare record).
function detail(s) {
    return { ok: true, status: 200, json: { data: s } };
}

function projectOk() {
    return reply([]);
}

function normalizeRows(rows) {
    return (rows || []).map(function (r) {
        return { id: r.id, title: r.title, archived: r.archived };
    });
}

function boot(options) {
    const o = options || {};
    const state = {
        requests: [],
        eventCalls: [],
        events: Object.create(null),
        toasts: [],
        tabsOpened: [],
        focuses: [],
        dialogs: [],
        popovers: [],
        commands: [],
        editors: [],
    };
    let dialogOpenId = null;
    let popoverOpenId = null;
    const connection = connectionSignal();
    let respondFn = typeof o.respond === "function"
        ? o.respond
        : function () {
                return { ok: false, status: 404, json: null };
            };

    const services = {
        Server: {
            RequestAsync: async function (method, p, body, opts) {
                state.requests.push({ method: method, path: p, body: body, options: opts });
                return await respondFn(method, p, body);
            },
            EncodeUri: encodeURIComponent,
            Connected: connection,
            OnEvent: function (name, opts) {
                state.eventCalls.push({ name: name, options: opts });
                if (typeof o.onEvent === "function") {
                    return o.onEvent(name, opts);
                }
                if (state.events[name] == null) {
                    state.events[name] = eventSignal();
                }
                return state.events[name];
            },
        },
        Dialog: {
            Open: function (id) {
                dialogOpenId = id;
            },
            Close: function () {
                dialogOpenId = null;
            },
            IsOpen: function (id) {
                return dialogOpenId === id;
            },
            AnyOpen: function () {
                return dialogOpenId != null;
            },
        },
        Popover: {
            Toggle: function (spec) {
                popoverOpenId = spec.id;
            },
            Close: function () {
                popoverOpenId = null;
            },
            IsOpen: function (id) {
                return popoverOpenId === id;
            },
        },
        Tabs: {
            Open: function (spec) {
                state.tabsOpened.push(spec);
                return o.tabOpen === false ? null : "tab-1";
            },
        },
        I18n: {
            T: function (key, args) {
                if (args == null) {
                    return key;
                }
                return key.replace(/\{\{(\w+)\}\}/g, function (_m, name) {
                    return String(args[name]);
                });
            },
            Locale: function () {
                return { id: "en" };
            },
        },
        System: {
            Now: function () {
                return NOW;
            },
        },
        Layout: {
            Focus: function (key) {
                state.focuses.push(key);
            },
        },
        Theme: {
            Current: function () {
                return { id: "light" };
            },
            IsDark: function () {
                return false;
            },
        },
        Toast: {
            Show: function (spec) {
                state.toasts.push(spec);
                return { Dismiss: function () {}, Update: function () {} };
            },
        },
    };

    const ctx = {
        GetService: function (name) {
            return services[name];
        },
        CreateSignal: signal,
        CreateEditor: function () {
            const ed = editor();
            state.editors.push(ed);
            return ed;
        },
        AddDialog: function (spec) {
            state.dialogs.push(spec);
            return { Withdraw: function () {}, Refresh: function () {} };
        },
        AddPopover: function (spec) {
            state.popovers.push(spec);
            return { Withdraw: function () {}, Refresh: function () {} };
        },
        AddCommand: function (spec) {
            state.commands.push(spec);
            return { Withdraw: function () {}, Refresh: function () {} };
        },
    };

    const viewShim = {
        Memo: function (_key, _version, build) {
            return build();
        },
        Handler: function (fn) {
            return fn;
        },
    };

    function command() {
        return state.commands.find(function (c) {
            return c.id === "history";
        });
    }

    const h = {
        state: state,
        requests: state.requests,
        eventCalls: state.eventCalls,
        toasts: state.toasts,
        tabsOpened: state.tabsOpened,
        focuses: state.focuses,
        respond: function (fn) {
            respondFn = fn;
        },
        command: command,
        open: async function () {
            command().run();
            await flush();
        },
        close: async function () {
            command().run();
            await flush();
        },
        env: function () {
            const spec = state.dialogs.find(function (d) {
                return d.id === "history";
            });
            assert.ok(spec, "the history dialog is registered");
            assert.ok(CAPTURE != null, "the view capture is active");
            CAPTURE.env = null;
            spec.render(viewShim, {});
            return CAPTURE.env;
        },
        projectEnv: function () {
            const spec = state.popovers.find(function (p) {
                return p.id === "history-project";
            });
            assert.ok(spec, "the project popover is registered");
            assert.ok(CAPTURE != null, "the view capture is active");
            CAPTURE.projectEnv = null;
            spec.render(viewShim, {});
            return CAPTURE.projectEnv;
        },
        filterEditor: function () {
            return state.editors[0];
        },
        fire: function (name, event) {
            const sig = state.events[name];
            if (sig == null) {
                return 0;
            }
            const listeners = sig.listeners();
            for (const fn of listeners) {
                fn(event);
            }
            return listeners.length;
        },
        fireConnected: function (connected) {
            connection.fire(connected);
        },
        connectedListenerCount: function () {
            return connection.count();
        },
        listenerCount: function (name) {
            const sig = state.events[name];
            return sig == null ? 0 : sig.listeners().length;
        },
        fetches: function () {
            return state.requests.filter(function (r) {
                return r.method === "GET";
            });
        },
        writes: function () {
            return state.requests
                .filter(function (r) {
                    return r.method !== "GET";
                })
                .map(function (r) {
                    return { method: r.method, path: r.path, body: r.body };
                });
        },
        listFetches: function () {
            return state.requests.filter(function (r) {
                return r.method === "GET" && r.path.indexOf("local:/api/session?") === 0;
            });
        },
    };

    CAPTURE = { env: null, envs: [], projectEnv: null, projectEnvs: [] };

    for (const rel of ["history-entry.js", "history.js"]) {
        const file = path.join(PLUGIN, rel);
        delete require.cache[require.resolve(file)];
    }
    const register = require(path.join(PLUGIN, "history-entry.js"));
    register(
        ctx,
        typeof o.onRestored === "function" ? o.onRestored : undefined,
        typeof o.onArchived === "function" ? o.onArchived : undefined
    );
    return h;
}

function localEvent(type, data) {
    return { type: type, serverId: "local", data: data };
}

// ---------------------------------------------------------------------------------------------
// Subscriptions and lifecycle while open

test("history registers exact local-only lifecycle event subscriptions", async function () {
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([], null));
            }
            return reply(null, 404);
        },
    });
    await h.open();

    const required = ["session.archived", "session.unarchived", "session.deleted", "session.created", "session.renamed"];
    for (const name of required) {
        const found = h.eventCalls.some(function (c) {
            return c.name === name && c.options != null && c.options.server === "local";
        });
        assert.equal(found, true, name + " is subscribed with { server: 'local' }");
    }
    for (const call of h.eventCalls) {
        assert.equal(call.options != null && call.options.server, "local", "subscription is local-only: " + call.name);
    }
});

test("a thrown local subscription scope denial cannot fail registration", async function () {
    let h;
    assert.doesNotThrow(function () {
        h = boot({
            // The host refuses each local event subscription synchronously; registration must still
            // finish and the History dialog and command must stay usable.
            onEvent: function () {
                throw new Error("local subscription scope denied");
            },
            respond: function (method, p) {
                if (method === "GET" && p === "local:/api/project?archived=true") {
                    return projectOk();
                }
                if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                    ], null));
                }
                return reply(null, 404);
            },
        });
    });
    assert.ok(h.command(), "the History command is still registered");
    assert.ok(h.state.dialogs.some(function (d) { return d.id === "history"; }), "the History dialog is still registered");
    assert.equal(h.eventCalls.length >= 5, true, "each local subscription attempt was made and refused");
    await h.open();
    const env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a"], "the dialog opens and reads normally");
});

test("local lifecycle events update held rows in place, rename titles and remove deleted rows", async function () {
    const first = [
        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
        session({ id: "ses_b", title: "Beta", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
        session({ id: "ses_c", title: "Gamma", time: { created: 1, updated: NOW - 3 * HOUR } }),
    ];
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page(first, null));
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a", "ses_b", "ses_c"]);
    const readsBefore = h.listFetches().length;

    h.fire("session.archived", localEvent("session.archived", { sessionID: "ses_a" }));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).archived, true);
    assert.equal(env.rows.find(function (r) { return r.id === "ses_b"; }).archived, true);

    h.fire("session.unarchived", localEvent("session.unarchived", { sessionID: "ses_b" }));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_b"; }).archived, false);

    h.fire("session.renamed", localEvent("session.renamed", { sessionID: "ses_b", title: "Beta renamed" }));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_b"; }).title, "Beta renamed");

    h.fire("session.deleted", localEvent("session.deleted", { sessionID: "ses_c" }));
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a", "ses_b"]);
    assert.equal(h.listFetches().length, readsBefore, "held-row events do not rescan the full list");
});

test("only exact, validated local lifecycle events change held rows", async function () {
    const first = [
        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
        session({ id: "ses_b", title: "Beta", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
    ];
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page(first, null));
            }
            return reply(null, 404);
        },
    });
    await h.open();
    const before = h.requests.length;

    const invalid = [
        ["session.archived", { type: "session.archived", serverId: "remote", data: { sessionID: "ses_b" } }],
        ["session.archived", { type: "session.archived", data: { sessionID: "ses_b" } }],
        ["session.archived", { type: "session.archived.extra", serverId: "local", data: { sessionID: "ses_a" } }],
        ["session.archived", { type: "session.archived", serverId: "local", data: { sessionID: "" } }],
        ["session.archived", { type: "session.archived", serverId: "local", data: { sessionID: 7 } }],
        ["session.archived", { type: "session.archived", serverId: "local", data: null }],
        ["session.archived", { type: "session.archived", serverId: "local" }],
        ["session.unarchived", { type: "session.unarchived", serverId: "remote", data: { sessionID: "ses_b" } }],
        ["session.deleted", { type: "session.deleted", serverId: "remote", data: { sessionID: "ses_a" } }],
        ["session.renamed", { type: "session.renamed", serverId: "local", data: { sessionID: "ses_a", title: 7 } }],
        ["session.renamed", { type: "session.renamed", serverId: "local", data: { sessionID: "ses_b" } }],
        ["session.created", { type: "session.created", serverId: "remote", data: { sessionID: "ses_x" } }],
    ];
    for (const entry of invalid) {
        h.fire(entry[0], entry[1]);
    }
    await flush();

    let env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_b"; }).archived, true);
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).archived, false);
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).title, "Alpha");
    assert.equal(env.rows.some(function (r) { return r.id === "ses_x"; }), false);
    assert.equal(h.requests.length, before, "invalid or foreign events cause no reads");

    h.fire("session.archived", localEvent("session.archived", { sessionID: "ses_a" }));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).archived, true, "a valid local event still applies");
});

test("session.created hydrates an unknown local root once through a bounded local read", async function () {
    const existing = session({ id: "ses_1", title: "Existing", time: { created: 1, updated: NOW - HOUR } });
    const fresh = session({ id: "ses_new", title: "Fresh", time: { created: NOW - 200, updated: NOW - 50 } });
    let detailReads = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([existing], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_new") {
                detailReads += 1;
                return detail(fresh);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_1"]);

    // A burst of the same creation event is coalesced and deduplicated.
    h.fire("session.created", localEvent("session.created", { sessionID: "ses_new" }));
    h.fire("session.created", localEvent("session.created", { sessionID: "ses_new" }));
    await flush();
    env = h.env();
    assert.equal(detailReads, 1, "one bounded local detail read for a burst");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new", "ses_1"]);

    h.fire("session.created", localEvent("session.created", { sessionID: "ses_new" }));
    await flush();
    env = h.env();
    assert.equal(detailReads, 1, "an already-held session is not re-read");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new", "ses_1"]);
});

test("events change nothing while closed or before open, and reopen keeps one live subscription", async function () {
    const first = [
        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR, archived: NOW - 100 } }),
    ];
    const reopened = [
        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
    ];
    const fresh = session({ id: "ses_new", title: "Fresh", time: { created: NOW - 200, updated: NOW - 50 } });
    let listReads = 0;
    let detailReads = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listReads += 1;
                return reply(page(listReads === 1 ? first : reopened, null));
            }
            if (method === "GET" && p === "local:/api/session/ses_new") {
                detailReads += 1;
                return detail(fresh);
            }
            if (method === "GET" && p === "local:/api/session/ses_pre") {
                detailReads += 1;
                return detail(session({ id: "ses_pre" }));
            }
            return reply(null, 404);
        },
    });

    // Before the dialog has ever opened, no lifecycle event reads or hydrates.
    h.fire("session.created", localEvent("session.created", { sessionID: "ses_pre" }));
    await flush();
    assert.equal(h.requests.length, 0, "events before open do nothing");

    await h.open();
    let env = h.env();
    assert.equal(env.rows[0].archived, true);

    await h.close();
    const closedBefore = normalizeRows(h.env().rows);
    const requestsAtClose = h.requests.length;
    h.fire("session.unarchived", localEvent("session.unarchived", { sessionID: "ses_a" }));
    h.fire("session.created", localEvent("session.created", { sessionID: "ses_pre" }));
    await flush();
    assert.equal(h.requests.length, requestsAtClose, "events while closed make no reads");
    assert.deepEqual(normalizeRows(h.env().rows), closedBefore, "closed state is untouched");

    await h.open();
    env = h.env();
    assert.equal(env.rows[0].archived, false, "reopen reads fresh server state");
    for (const name of ["session.archived", "session.unarchived", "session.deleted", "session.created", "session.renamed"]) {
        assert.ok(h.listenerCount(name) <= 1, "at most one live listener for " + name);
    }

    h.fire("session.created", localEvent("session.created", { sessionID: "ses_new" }));
    await flush();
    assert.equal(detailReads, 1, "one handler hydrates the created session after reopen");
    env = h.env();
    assert.equal(env.rows.some(function (r) { return r.id === "ses_new"; }), true);
});

test("local events preserve query, project and status filters, and renamed/created rows follow them", async function () {
    // The query token appears only in titles, not in /work/alpha or the project id, so a rename
    // that drops it really leaves the search.
    const first = [
        session({ id: "ses_a", title: "Kestrel parser", projectID: "prj_a", time: { created: 1, updated: NOW - HOUR } }),
        session({ id: "ses_b", title: "Beta", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
    ];
    const made = session({ id: "ses_new", title: "Kestrel fresh", projectID: "prj_a", time: { created: NOW - 200, updated: NOW - 10 } });
    const other = session({ id: "ses_other", title: "Other", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: NOW - 100, updated: NOW - 5 } });
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page(first, null));
            }
            if (method === "GET" && p === "local:/api/session/ses_new") {
                return detail(made);
            }
            if (method === "GET" && p === "local:/api/session/ses_other") {
                return detail(other);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.setStatus("active");
    h.filterEditor().SetText("kestrel");
    env = h.env();
    env.toggleProject();
    const proj = h.projectEnv();
    assert.ok(proj && typeof proj.pickProject === "function");
    proj.pickProject("project:prj_a");
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a"]);

    h.fire("session.renamed", localEvent("session.renamed", { sessionID: "ses_a", title: "Gamma" }));
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), []);
    assert.equal(env.status, "active");
    assert.equal(env.project, "project:prj_a");
    assert.equal(env.query, "kestrel");

    h.fire("session.renamed", localEvent("session.renamed", { sessionID: "ses_a", title: "Kestrel revised" }));
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a"]);
    assert.equal(env.rows[0].title, "Kestrel revised");

    h.fire("session.created", localEvent("session.created", { sessionID: "ses_new" }));
    h.fire("session.created", localEvent("session.created", { sessionID: "ses_other" }));
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new", "ses_a"]);
    assert.equal(env.status, "active");
    assert.equal(env.project, "project:prj_a");
    assert.equal(env.query, "kestrel");
});

// ---------------------------------------------------------------------------------------------
// Stale pages and refresh

test("a late page read cannot reverse a newer event, keeps earlier pages and marks the snapshot stale", async function () {
    const second = deferred();
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                if (p.indexOf("cursor=") === -1) {
                    return reply(page([
                        session({ id: "ses_a", time: { created: 1, updated: NOW - HOUR } }),
                        session({ id: "ses_b", time: { created: 1, updated: NOW - 2 * HOUR } }),
                    ], "cur_2"));
                }
                return second.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    assert.equal(env.stale, false);

    env.loadMore();
    await flush(2);
    assert.equal(h.listFetches().length, 2, "the next page is in flight");

    h.fire("session.archived", localEvent("session.archived", { sessionID: "ses_a" }));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).archived, true);

    second.resolve(reply(page([
        session({ id: "ses_a", time: { created: 1, updated: NOW - HOUR } }),
        session({ id: "ses_c", time: { created: 1, updated: NOW - 3 * HOUR } }),
    ], null)));
    await flush();

    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).archived, true, "the newer event wins over the stale page");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a", "ses_b", "ses_c"]);
    assert.equal(env.stale, true, "a contradictory stale page is disclosed as stale");
});

test("refresh preserves filters and loaded depth while exposing refresh and stale state", async function () {
    const refreshFirst = deferred();
    const refreshSecond = deferred();
    let mode = "initial";
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                if (mode === "initial") {
                    if (p.indexOf("cursor=") === -1) {
                        return reply(page([
                            session({ id: "ses_a", title: "Alpha parser", projectID: "prj_a", time: { created: 1, updated: NOW - HOUR } }),
                            session({ id: "ses_b", title: "Archived spike", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                        ], "cur_2"));
                    }
                    return reply(page([
                        session({ id: "ses_c", title: "Gamma parser", projectID: "prj_a", time: { created: 1, updated: NOW - 3 * HOUR } }),
                        session({ id: "ses_d", title: "Archived second", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: 1, updated: NOW - 4 * HOUR, archived: NOW - 3 * HOUR } }),
                    ], null));
                }
                if (mode === "refresh") {
                    if (p.indexOf("cursor=") === -1) {
                        return refreshFirst.promise;
                    }
                    return refreshSecond.promise;
                }
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.loadMore();
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a", "ses_b", "ses_c", "ses_d"]);

    env.setStatus("archived");
    env.setTime("7");
    h.filterEditor().SetText("archived");
    env = h.env();
    env.toggleProject();
    const proj = h.projectEnv();
    proj.pickProject("project:prj_b");
    env = h.env();
    assert.equal(env.status, "archived");
    assert.equal(env.days, 7);
    assert.equal(env.query, "archived");
    assert.equal(env.project, "project:prj_b");
    assert.equal(typeof env.refresh, "function");
    assert.equal(env.refreshing, false);
    assert.equal(env.stale, false);
    const before = env.rows.map(function (r) { return r.id; });
    assert.deepEqual(before, ["ses_b", "ses_d"]);

    mode = "refresh";
    env.refresh();
    await flush(2);
    env = h.env();
    assert.equal(env.refreshing, true, "refresh is visible while in flight");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), before, "existing rows stay visible while refreshing");
    assert.equal(env.status, "archived");
    assert.equal(env.days, 7);
    assert.equal(env.query, "archived");
    assert.equal(env.project, "project:prj_b");

    refreshFirst.resolve(reply(page([
        session({ id: "ses_a", title: "Alpha parser", projectID: "prj_a", time: { created: 1, updated: NOW - 10 } }),
        session({ id: "ses_b", title: "Archived spike renamed", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: 1, updated: NOW - 20, archived: NOW - HOUR } }),
    ], "cur_2")));
    await flush();
    refreshSecond.resolve(reply(page([
        session({ id: "ses_c", title: "Gamma parser", projectID: "prj_a", time: { created: 1, updated: NOW - 30 } }),
        session({ id: "ses_d", title: "Archived second", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: 1, updated: NOW - 40, archived: NOW - HOUR } }),
    ], null)));
    await flush();

    env = h.env();
    assert.equal(env.refreshing, false);
    assert.equal(env.stale, false);
    assert.equal(env.status, "archived");
    assert.equal(env.days, 7);
    assert.equal(env.query, "archived");
    assert.equal(env.project, "project:prj_b");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_b", "ses_d"], "the loaded depth is preserved across refresh");
    assert.equal(env.rows.find(function (r) { return r.id === "ses_b"; }).title, "Archived spike renamed");
});

test("a failed refresh keeps prior rows and filters, marks stale, and a later refresh recovers", async function () {
    const failing = deferred();
    let mode = "initial";
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                if (mode === "initial") {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                    ], null));
                }
                if (mode === "fail") {
                    return failing.promise;
                }
                return reply(page([
                    session({ id: "ses_a", title: "Alpha recovered", time: { created: 1, updated: NOW - 10 } }),
                ], null));
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.setStatus("active");
    h.filterEditor().SetText("alpha");
    env = h.env();
    assert.equal(typeof env.refresh, "function");

    mode = "fail";
    env.refresh();
    await flush(2);
    env = h.env();
    assert.equal(env.refreshing, true);
    failing.resolve(reply(null, 503));
    await flush();

    env = h.env();
    assert.equal(env.refreshing, false);
    assert.equal(env.stale, true, "a failed refresh leaves a stale disclosed snapshot");
    assert.equal(env.phase, "ready");
    assert.equal(env.status, "active");
    assert.equal(env.query, "alpha");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a"]);
    assert.equal(env.rows[0].title, "Alpha");

    mode = "recover";
    env.refresh();
    await flush();
    env = h.env();
    assert.equal(env.refreshing, false);
    assert.equal(env.stale, false);
    assert.equal(env.status, "active");
    assert.equal(env.query, "alpha");
    assert.equal(env.rows[0].title, "Alpha recovered");
});

test("events during a refresh win over its stale answer and a delete is not resurrected", async function () {
    const refreshing = deferred();
    let mode = "initial";
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                if (mode === "initial") {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                        session({ id: "ses_b", title: "Beta", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                    ], null));
                }
                return refreshing.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    assert.equal(typeof env.refresh, "function");
    assert.equal(env.refreshing, false);
    assert.equal(env.stale, false);
    mode = "refresh";
    env.refresh();
    await flush(2);
    env = h.env();
    assert.equal(env.refreshing, true);

    h.fire("session.deleted", localEvent("session.deleted", { sessionID: "ses_a" }));
    h.fire("session.unarchived", localEvent("session.unarchived", { sessionID: "ses_b" }));
    await flush();
    env = h.env();
    assert.equal(env.rows.some(function (r) { return r.id === "ses_a"; }), false);
    assert.equal(env.rows.find(function (r) { return r.id === "ses_b"; }).archived, false);

    refreshing.resolve(reply(page([
        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
        session({ id: "ses_b", title: "Beta", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
    ], null)));
    await flush();

    env = h.env();
    assert.equal(env.rows.some(function (r) { return r.id === "ses_a"; }), false, "a late page cannot resurrect a deleted session");
    assert.equal(env.rows.find(function (r) { return r.id === "ses_b"; }).archived, false, "a newer unarchive wins over the stale page");
    assert.equal(env.refreshing, false);
    assert.equal(env.stale, true);
});

test("a refresh from an older dialog cannot land in a reopened dialog", async function () {
    const staleRefresh = deferred();
    let listReads = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listReads += 1;
                if (listReads === 1) {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                    ], null));
                }
                if (listReads === 2) {
                    return staleRefresh.promise;
                }
                return reply(page([
                    session({ id: "ses_new", title: "Reopened", time: { created: 1, updated: NOW - 10 } }),
                ], null));
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    assert.equal(typeof env.refresh, "function");
    env.refresh();
    await flush(2);
    assert.equal(listReads, 2);

    await h.close();
    await h.open();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new"]);

    staleRefresh.resolve(reply(page([
        session({ id: "ses_old", title: "Old", time: { created: 1, updated: NOW - 50 } }),
    ], null)));
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new"]);
    assert.equal(env.refreshing, false);
});

test("a reconnect while History is open refreshes the loaded walk and preserves filters and state", async function () {
    const refreshFirst = deferred();
    const refreshSecond = deferred();
    let mode = "initial";
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                const firstPage = p.indexOf("cursor=") === -1;
                if (mode === "initial") {
                    if (firstPage) {
                        return reply(page([
                            session({ id: "ses_a", title: "Alpha parser", projectID: "prj_a", time: { created: 1, updated: NOW - HOUR } }),
                            session({ id: "ses_b", title: "Beta archived", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                        ], "cur_2"));
                    }
                    return reply(page([
                        session({ id: "ses_c", title: "Gamma parser", projectID: "prj_a", time: { created: 1, updated: NOW - 3 * HOUR } }),
                    ], null));
                }
                if (mode === "reconnect") {
                    return firstPage ? refreshFirst.promise : refreshSecond.promise;
                }
                throw new Error("unexpected list read");
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.loadMore();
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a", "ses_b", "ses_c"]);

    env.setStatus("archived");
    env.setTime("7");
    h.filterEditor().SetText("archived");
    env = h.env();
    env.toggleProject();
    h.projectEnv().pickProject("project:prj_b");
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_b"]);
    assert.equal(h.connectedListenerCount(), 1, "one reconnect listener owns the open dialog");
    const initialReads = h.listFetches().length;

    // Only a reconnect (true) while open reconciles; false or no value does nothing.
    h.fireConnected(false);
    h.fireConnected(undefined);
    await flush();
    assert.equal(h.listFetches().length, initialReads, "a disconnect does not read");

    mode = "reconnect";
    h.fireConnected(true);
    await flush(2);
    env = h.env();
    assert.equal(env.refreshing, true, "the reconnect refresh is visible in flight");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_b"], "existing rows stay while reconciling");
    assert.equal(env.status, "archived");
    assert.equal(env.days, 7);
    assert.equal(env.query, "archived");
    assert.equal(env.project, "project:prj_b");
    assert.equal(h.listFetches().length, initialReads + 1, "the reconnect refresh starts from the first page");

    refreshFirst.resolve(reply(page([
        session({ id: "ses_a", title: "Alpha parser", projectID: "prj_a", time: { created: 1, updated: NOW - 10 } }),
        session({ id: "ses_b", title: "Beta archived refreshed", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: 1, updated: NOW - 20, archived: NOW - HOUR } }),
    ], "cur_2")));
    await flush();
    refreshSecond.resolve(reply(page([
        session({ id: "ses_c", title: "Gamma parser", projectID: "prj_a", time: { created: 1, updated: NOW - 30 } }),
    ], null)));
    await flush();
    env = h.env();
    assert.equal(env.refreshing, false);
    assert.equal(h.listFetches().length, initialReads + 2, "refresh re-walks the loaded page depth");
    assert.equal(env.status, "archived");
    assert.equal(env.days, 7);
    assert.equal(env.query, "archived");
    assert.equal(env.project, "project:prj_b");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_b"]);
    assert.equal(env.rows[0].title, "Beta archived refreshed");

    // A reconnect while closed reads nothing and leaves the dialog state alone.
    await h.close();
    const afterClose = h.requests.length;
    h.fireConnected(true);
    await flush();
    assert.equal(h.requests.length, afterClose, "a reconnect while closed makes no reads");
});

// ---------------------------------------------------------------------------------------------
// Deferred focus races

test("a deferred row focus from a closed dialog cannot move focus in the reopened dialog", async function () {
    let listReads = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listReads += 1;
                return reply(page([
                    session({ id: listReads === 1 ? "ses_a" : "ses_new", time: { created: 1, updated: NOW - HOUR } }),
                ], null));
            }
            return reply(null, 404);
        },
    });
    await h.open();
    const start = h.focuses.length;
    const filter = h.filterEditor();
    for (const fn of filter.keys.slice()) {
        fn("ArrowDown");
    }
    // Close and reopen before the queued row focus runs.
    h.command().run();
    h.command().run();
    await flush();

    const after = h.focuses.slice(start);
    assert.equal(after.indexOf("history-row-ses_a"), -1, "the old dialog's deferred row focus never lands");
    assert.equal(after[after.length - 1], "session-history-search", "the reopened dialog focuses its own search field");
});

// ---------------------------------------------------------------------------------------------
// Restore success, failures and stale completions

test("a confirmed restore calls onRestored with the id, removes the row from Archived and never opens it", async function () {
    const restored = [];
    const h = boot({
        onRestored: function (id) {
            restored.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_arch", title: "Archived", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                return reply(null, 204);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.setStatus("archived");
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_arch"]);

    env.restore(env.rows[0]);
    await flush();
    env = h.env();
    assert.deepEqual(h.writes(), [{ method: "PATCH", path: "local:/api/session/ses_arch", body: { archived: false } }]);
    assert.deepEqual(restored, ["ses_arch"]);
    assert.deepEqual(env.rows, [], "the restored row leaves the Archived view");
    assert.equal(env.status, "archived");
    assert.deepEqual(h.tabsOpened, [], "restore never auto-opens the session");

    env.setStatus("all");
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_arch"; }).archived, false);
});

test("a non-204 successful answer is not reported as restored", async function () {
    const restored = [];
    const h = boot({
        onRestored: function (id) {
            restored.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_arch", title: "Archived", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                return reply({ ok: true }, 200);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    env = h.env();
    assert.deepEqual(restored, []);
    assert.equal(env.rows[0].archived, true);
    assert.equal(h.toasts.length, 1);
});

test("a refused restore stays archived, offers Retry, and a same-dialog Retry succeeds once with the id", async function () {
    const restored = [];
    let patches = 0;
    let serverArchived = true;
    const current = function () {
        return session({
            id: "ses_arch",
            title: "Archived",
            time: { created: 1, updated: NOW - 2 * HOUR, archived: serverArchived ? NOW - HOUR : undefined },
        });
    };
    const h = boot({
        onRestored: function (id) {
            restored.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current()], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                return detail(current());
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                if (patches === 1) {
                    return reply(null, 500);
                }
                serverArchived = false;
                return reply(null, 204);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    env = h.env();
    assert.equal(env.rows[0].archived, true);
    assert.deepEqual(restored, []);
    assert.equal(h.toasts.length, 1);
    const action = h.toasts[0].actions && h.toasts[0].actions.find(function (a) { return typeof a.run === "function"; });
    assert.ok(action, "the failure toast offers a Retry action");

    action.run();
    await flush();
    env = h.env();
    assert.equal(patches, 2);
    assert.deepEqual(restored, ["ses_arch"]);
    assert.equal(env.rows[0].archived, false);
});

test("a timeout retry re-reads the exact local target and does not rewrite a lost success", async function () {
    let patches = 0;
    let detailReads = 0;
    let serverArchived = true;
    const current = function () {
        return session({
            id: "ses_arch",
            title: "Archived",
            time: { created: 1, updated: NOW - 2 * HOUR, archived: serverArchived ? NOW - HOUR : undefined },
        });
    };
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current()], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                detailReads += 1;
                return detail(current());
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                // The restore reached the server, but the response was lost.
                serverArchived = false;
                throw new Error("timeout");
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    env = h.env();
    assert.equal(patches, 1);
    assert.equal(env.rows[0].archived, true);
    assert.equal(h.toasts.length, 1);
    const action = h.toasts[0].actions.find(function (a) { return typeof a.run === "function"; });
    assert.ok(action);

    action.run();
    await flush();
    env = h.env();
    assert.equal(detailReads, 1, "retry re-reads the exact local session before writing");
    assert.equal(patches, 1, "an already-restored target is not written again");
    assert.equal(env.rows[0].archived, false);
    assert.equal(env.restoring, null);
});

test("a timeout retry re-reads the target and rewrites only while it is still archived", async function () {
    const restored = [];
    let patches = 0;
    let detailReads = 0;
    const current = session({
        id: "ses_arch",
        title: "Archived",
        time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR },
    });
    const h = boot({
        onRestored: function (id) {
            restored.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                detailReads += 1;
                return detail(current);
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                if (patches === 1) {
                    throw new Error("timeout");
                }
                return reply(null, 204);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(h.toasts.length, 1);
    const action = h.toasts[0].actions.find(function (a) { return typeof a.run === "function"; });
    assert.ok(action);

    action.run();
    await flush();
    env = h.env();
    assert.equal(detailReads, 1);
    assert.equal(patches, 2);
    const detailIndex = h.requests.findIndex(function (r) {
        return r.method === "GET" && r.path === "local:/api/session/ses_arch";
    });
    const patchIndexes = [];
    for (let i = 0; i < h.requests.length; i++) {
        if (h.requests[i].method === "PATCH") {
            patchIndexes.push(i);
        }
    }
    assert.ok(detailIndex >= 0 && detailIndex < patchIndexes[patchIndexes.length - 1], "the readback precedes the retry write");
    assert.deepEqual(restored, ["ses_arch"]);
    assert.equal(env.rows[0].archived, false);
});

test("a failure toast from a closed dialog cannot read or write after reopen", async function () {
    let patches = 0;
    const current = session({
        id: "ses_arch",
        title: "Archived",
        time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR },
    });
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                return detail(current);
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                if (patches === 1) {
                    return reply(null, 500);
                }
                return reply(null, 204);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(patches, 1);
    assert.equal(h.toasts.length, 1);
    const action = h.toasts[0].actions.find(function (a) { return typeof a.run === "function"; });
    assert.ok(action);

    await h.close();
    await h.open();
    const before = h.requests.length;
    action.run();
    await flush();
    env = h.env();
    assert.equal(h.requests.length, before, "a stale toast action is inert after reopen");
    assert.equal(patches, 1);
    assert.equal(env.rows[0].archived, true);
});

test("a deleted session is not resurrected by a late restore completion", async function () {
    const patch = deferred();
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_arch", title: "Archived", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                return patch.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    assert.equal(h.writes().length, 1);

    h.fire("session.deleted", localEvent("session.deleted", { sessionID: "ses_arch" }));
    await flush();
    env = h.env();
    assert.deepEqual(env.rows, []);

    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.equal(env.rows.some(function (r) { return r.id === "ses_arch"; }), false, "a late PATCH completion cannot resurrect a deleted row");
    assert.equal(env.restoring, null);
});

test("a newer rearchive event wins over a late restore completion", async function () {
    const patch = deferred();
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_arch", title: "Archived", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                return patch.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    assert.equal(h.writes().length, 1);

    h.fire("session.unarchived", localEvent("session.unarchived", { sessionID: "ses_arch" }));
    h.fire("session.archived", localEvent("session.archived", { sessionID: "ses_arch" }));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_arch"; }).archived, true);

    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_arch"; }).archived, true, "the newer rearchive is not reversed");
    assert.equal(env.restoring, null);
});

test("a deferred restore whose row a refresh evicts still notifies onRestored once without a phantom row", async function () {
    const restored = [];
    const patch = deferred();
    let listCalls = 0;
    const h = boot({
        onRestored: function (id) {
            restored.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listCalls += 1;
                if (listCalls === 1) {
                    return reply(page([
                        session({ id: "ses_arch", title: "Archived", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                    ], null));
                }
                return reply(page([
                    session({ id: "ses_other", title: "Other", time: { created: 1, updated: NOW - 3 * HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                return patch.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    assert.equal(h.writes().length, 1, "the restore PATCH is in flight");
    env = h.env();
    assert.equal(env.restoring, "ses_arch");

    env.refresh();
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_other"], "the refresh evicts the target beyond the loaded page");
    assert.equal(env.restoring, "ses_arch", "the pending write remains tracked across refresh");

    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.deepEqual(restored, ["ses_arch"], "onRestored is called once even though the row is not held");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_other"], "no phantom row is added");
    assert.equal(env.restoring, null);
    assert.equal(h.toasts.length, 0);
    assert.equal(h.writes().length, 1, "confirmation sends no second write");
    assert.equal(h.listFetches().length, 2, "confirmation triggers no extra list read");
});

test("an invalid or denied readback after a timeout keeps ambiguity so the next row press reads before writing", async function () {
    for (const bad of [
        {
            name: "malformed",
            read: function () {
                return detail(session({ id: "ses_wrong" }));
            },
            description: "history.archiveInvalid",
        },
        {
            name: "denied",
            read: function () {
                return reply(null, 403);
            },
            description: "history.accessDenied",
        },
    ]) {
        let patches = 0;
        let detailReads = 0;
        const live = session({ id: "ses_live", title: "Live", time: { created: 1, updated: NOW - HOUR } });
        const h = boot({
            respond: function (method, p) {
                if (method === "GET" && p === "local:/api/project?archived=true") {
                    return projectOk();
                }
                if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                    return reply(page([live], null));
                }
                if (method === "GET" && p === "local:/api/session/ses_live") {
                    detailReads += 1;
                    if (detailReads === 1) {
                        return bad.read();
                    }
                    return detail(live);
                }
                if (method === "PATCH" && p === "local:/api/session/ses_live") {
                    patches += 1;
                    if (patches === 1) {
                        throw new Error("timeout");
                    }
                    return reply(null, 204);
                }
                return reply(null, 404);
            },
        });
        await h.open();
        let env = h.env();
        env.archive(env.rows[0]);
        await flush();
        assert.equal(patches, 1, bad.name + ": the first write timed out");
        assert.equal(h.toasts.length, 1, bad.name);
        assert.equal(h.toasts[0].description, "history.archiveUnknown", bad.name);

        env = h.env();
        env.archive(env.rows[0]);
        await flush();
        env = h.env();
        assert.equal(detailReads, 1, bad.name + ": an ambiguous row press reads the exact target first");
        assert.equal(patches, 1, bad.name + ": a bad readback does not write");
        assert.equal(h.toasts.length, 2, bad.name);
        assert.equal(h.toasts[1].description, bad.description, bad.name);
        assert.equal(env.rows[0].archived, false, bad.name);

        const beforePress = h.requests.length;
        env = h.env();
        env.archive(env.rows[0]);
        await flush();
        env = h.env();
        const newRequests = h.requests.slice(beforePress).map(function (r) {
            return r.method + " " + r.path;
        });
        assert.equal(newRequests[0], "GET local:/api/session/ses_live", bad.name + ": the next row press reads the exact target before writing");
        assert.equal(detailReads, 2, bad.name);
        assert.equal(patches, 2, bad.name);
        assert.equal(env.rows[0].archived, true, bad.name);
        assert.equal(env.restoring, null, bad.name);
    }
});

test("a second row Unarchive click after an ambiguous timeout reads the exact target and does not rewrite a lost success", async function () {
    const restored = [];
    let patches = 0;
    let detailReads = 0;
    let serverArchived = true;
    const current = function () {
        return session({
            id: "ses_arch",
            title: "Archived",
            time: { created: 1, updated: NOW - 2 * HOUR, archived: serverArchived ? NOW - HOUR : undefined },
        });
    };
    const h = boot({
        onRestored: function (id) {
            restored.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current()], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                detailReads += 1;
                return detail(current());
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                // The restore reached the server, but the response was lost.
                serverArchived = false;
                throw new Error("timeout");
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(patches, 1);
    assert.equal(env.rows[0].archived, true);
    assert.equal(h.toasts.length, 1);

    env = h.env();
    env.restore(env.rows[0]);
    await flush();
    env = h.env();
    assert.equal(detailReads, 1, "the row re-click re-reads the exact local session");
    assert.equal(patches, 1, "the lost success is not written twice");
    assert.deepEqual(restored, ["ses_arch"]);
    assert.equal(env.rows[0].archived, false);
    assert.equal(env.restoring, null);

    const before = h.requests.length;
    h.toasts[0].actions[0].run();
    await flush();
    assert.equal(h.requests.length, before, "the older toast is inert after the newer row attempt");
});

test("a same-dialog toast is stale after an external rearchive and performs no read or write", async function () {
    let patches = 0;
    const current = session({
        id: "ses_arch",
        title: "Archived",
        time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR },
    });
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                return detail(current);
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                return reply(null, 500);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(patches, 1);
    assert.equal(h.toasts.length, 1);
    const action = h.toasts[0].actions.find(function (a) {
        return typeof a.run === "function";
    });

    h.fire("session.archived", localEvent("session.archived", { sessionID: "ses_arch" }));
    await flush();
    const before = h.requests.length;
    action.run();
    await flush();
    env = h.env();
    assert.equal(h.requests.length, before, "a rearchived toast performs neither readback nor PATCH");
    assert.equal(patches, 1);
    assert.equal(env.rows[0].archived, true);
    assert.equal(h.toasts.length, 1);
});

test("a same-dialog toast is stale after another row attempt, while the newer toast still works", async function () {
    const restored = [];
    let patches = 0;
    let detailReads = 0;
    let serverArchived = true;
    const current = function () {
        return session({
            id: "ses_arch",
            title: "Archived",
            time: { created: 1, updated: NOW - 2 * HOUR, archived: serverArchived ? NOW - HOUR : undefined },
        });
    };
    const h = boot({
        onRestored: function (id) {
            restored.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current()], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                detailReads += 1;
                return detail(current());
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                if (patches <= 2) {
                    return reply(null, 500);
                }
                serverArchived = false;
                return reply(null, 204);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(patches, 1);
    assert.equal(h.toasts.length, 1);

    // The row press after the ambiguous failure reads back first, then fails again with a newer
    // attempt/toast.
    env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(detailReads, 1);
    assert.equal(patches, 2);
    assert.equal(h.toasts.length, 2);

    const before = h.requests.length;
    h.toasts[0].actions[0].run();
    await flush();
    assert.equal(h.requests.length, before, "the older toast cannot read or write under the newer attempt");
    assert.equal(patches, 2);

    h.toasts[1].actions[0].run();
    await flush();
    env = h.env();
    assert.equal(detailReads, 2);
    assert.equal(patches, 3);
    assert.deepEqual(restored, ["ses_arch"]);
    assert.equal(env.rows[0].archived, false);
});

test("a delayed toast retry readback cannot cross a newer archive transition and PATCH it", async function () {
    let patches = 0;
    let detailReads = 0;
    let pendingDetail = null;
    const current = session({
        id: "ses_arch",
        title: "Archived",
        time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR },
    });
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                detailReads += 1;
                pendingDetail = deferred();
                return pendingDetail.promise;
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                return reply(null, 500);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(patches, 1);
    assert.equal(h.toasts.length, 1);
    const action = h.toasts[0].actions[0];

    action.run();
    await flush(2);
    assert.equal(detailReads, 1);
    h.fire("session.archived", localEvent("session.archived", { sessionID: "ses_arch" }));
    await flush();
    pendingDetail.resolve(detail(current));
    await flush();
    env = h.env();
    assert.equal(patches, 1, "a newer archive transition during the readback prevents the PATCH");
    assert.equal(env.rows[0].archived, true);
    assert.equal(env.restoring, null);
    assert.equal(h.toasts.length, 1);
});

test("a delayed row readback after an ambiguous outcome cannot cross a newer archive transition", async function () {
    let patches = 0;
    let detailReads = 0;
    let pendingDetail = null;
    const current = session({
        id: "ses_arch",
        title: "Archived",
        time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR },
    });
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_arch") {
                detailReads += 1;
                pendingDetail = deferred();
                return pendingDetail.promise;
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                patches += 1;
                return reply(null, 500);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.restore(env.rows[0]);
    await flush();
    assert.equal(patches, 1);

    // The row Unarchive press after the ambiguous failure reads back before writing.
    env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    assert.equal(detailReads, 1);
    h.fire("session.archived", localEvent("session.archived", { sessionID: "ses_arch" }));
    await flush();
    pendingDetail.resolve(detail(current));
    await flush();
    env = h.env();
    assert.equal(patches, 1, "a newer archive transition during the row readback prevents the PATCH");
    assert.equal(env.rows[0].archived, true);
    assert.equal(env.restoring, null);
});

// ---------------------------------------------------------------------------------------------
// Archive success, failures and stale completions

test("a confirmed archive calls onArchived with the id, updates live filters and never opens it", async function () {
    const archived = [];
    const patch = deferred();
    const h = boot({
        onArchived: function (id) {
            archived.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                    session({ id: "ses_b", title: "Beta", time: { created: 1, updated: NOW - 2 * HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_a") {
                return patch.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    assert.equal(typeof env.archive, "function", "the environment exposes archive alongside restore");
    assert.equal(typeof env.restore, "function", "the environment still exposes restore");
    env.setStatus("active");
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a", "ses_b"]);

    env.archive(env.rows[0]);
    await flush(2);
    env = h.env();
    assert.equal(env.restoring, "ses_a");
    assert.deepEqual(h.writes(), [{ method: "PATCH", path: "local:/api/session/ses_a", body: { archived: true } }]);
    assert.equal(env.rows.some(function (r) { return r.id === "ses_a" && !r.archived; }), true, "no optimistic flip");
    // The shared busy mark blocks a second row's archive too.
    env.archive(env.rows.find(function (r) { return r.id === "ses_b"; }));
    await flush(2);
    assert.equal(h.writes().length, 1);

    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.equal(env.restoring, null);
    assert.deepEqual(archived, ["ses_a"]);
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_b"], "the archived row leaves the Active view");
    assert.equal(env.status, "active");
    assert.deepEqual(h.tabsOpened, [], "archive never auto-opens the session");

    env.setStatus("all");
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).archived, true);
    env.setStatus("archived");
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a"], "the confirmed row appears in Archived");
});

test("archive failures map to safe archive catalog errors and only unknown outcomes offer Retry", async function () {
    const cases = [
        { status: 200, ok: true, description: "history.archiveInvalid", retry: false, archived: false },
        { status: 400, ok: false, description: "history.archiveInvalid", retry: false, archived: false },
        { status: 403, ok: false, description: "history.accessDenied", retry: false, archived: false },
        { status: 500, ok: false, description: "history.archiveUnknown", retry: true, archived: false },
    ];
    for (const c of cases) {
        const archived = [];
        const h = boot({
            onArchived: function (id) {
                archived.push(id);
            },
            respond: function (method, p) {
                if (method === "GET" && p === "local:/api/project?archived=true") {
                    return projectOk();
                }
                if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                    ], null));
                }
                if (method === "PATCH" && p === "local:/api/session/ses_a") {
                    return c.ok ? { ok: true, status: c.status, json: { ok: true } } : reply(null, c.status);
                }
                return reply(null, 404);
            },
        });
        await h.open();
        let env = h.env();
        env.archive(env.rows[0]);
        await flush();
        env = h.env();
        assert.equal(h.toasts.length, 1, String(c.status));
        assert.equal(h.toasts[0].title, "history.archive.failed", String(c.status));
        assert.equal(h.toasts[0].description, c.description, String(c.status));
        const action = h.toasts[0].actions && h.toasts[0].actions.find(function (a) { return typeof a.run === "function"; });
        assert.equal(action != null, c.retry, String(c.status));
        assert.deepEqual(archived, [], String(c.status));
        assert.equal(env.rows[0].archived, c.archived, String(c.status));
        assert.equal(env.restoring, null, String(c.status));
    }
});

test("an archive 404 missing row maps to history.archiveMissing and is removed without Retry", async function () {
    const archived = [];
    const h = boot({
        onArchived: function (id) {
            archived.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                ], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_a") {
                return reply(null, 404);
            }
            if (method === "PATCH" && p === "local:/api/session/ses_a") {
                return reply(null, 404);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.archive(env.rows[0]);
    await flush();
    env = h.env();
    assert.deepEqual(env.rows, [], "a missing target leaves the list");
    assert.equal(h.toasts.length, 1);
    assert.equal(h.toasts[0].title, "history.archive.failed");
    assert.equal(h.toasts[0].description, "history.archiveMissing");
    assert.equal(h.toasts[0].actions.length, 0, "a missing target is not retried");
    assert.deepEqual(archived, []);
});

test("a dropped archive retry re-reads the target first and succeeds once after reconnect", async function () {
    const archived = [];
    let patches = 0;
    let detailReads = 0;
    const current = session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } });
    const h = boot({
        onArchived: function (id) {
            archived.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([current], null));
            }
            if (method === "GET" && p === "local:/api/session/ses_a") {
                detailReads += 1;
                return detail(current);
            }
            if (method === "PATCH" && p === "local:/api/session/ses_a") {
                patches += 1;
                if (patches === 1) {
                    throw new Error("connection dropped");
                }
                return reply(null, 204);
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.archive(env.rows[0]);
    await flush();
    env = h.env();
    assert.equal(patches, 1);
    assert.equal(h.toasts.length, 1);
    assert.equal(h.toasts[0].description, "history.archiveUnknown");
    const action = h.toasts[0].actions.find(function (a) { return typeof a.run === "function"; });
    assert.ok(action);

    action.run();
    await flush();
    env = h.env();
    assert.equal(detailReads, 1, "retry reads the exact local target before writing");
    const detailIndex = h.requests.findIndex(function (r) {
        return r.method === "GET" && r.path === "local:/api/session/ses_a";
    });
    const lastPatch = h.requests.map(function (r) { return r.method; }).lastIndexOf("PATCH");
    assert.ok(detailIndex >= 0 && detailIndex < lastPatch, "the readback precedes the retry write");
    assert.equal(patches, 2);
    assert.deepEqual(archived, ["ses_a"]);
    assert.equal(env.rows[0].archived, true);
    assert.equal(env.restoring, null);
    assert.deepEqual(h.tabsOpened, []);
});

test("a denied local scope fails archive and restore closed without sending a PATCH", async function () {
    const archived = [];
    const restored = [];
    const h = boot({
        onArchived: function (id) {
            archived.push(id);
        },
        onRestored: function (id) {
            restored.push(id);
        },
        onEvent: function () {
            throw new Error("local subscription scope denied");
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_live", title: "Live", time: { created: 1, updated: NOW - HOUR } }),
                    session({ id: "ses_arch", title: "Archived", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
                ], null));
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.archive(env.rows.find(function (r) { return r.id === "ses_live"; }));
    await flush();
    env = h.env();
    env.restore(env.rows.find(function (r) { return r.id === "ses_arch"; }));
    await flush();
    env = h.env();
    assert.deepEqual(h.writes(), [], "no PATCH is attempted under denied local scope");
    assert.deepEqual(archived, []);
    assert.deepEqual(restored, []);
    assert.equal(env.rows.find(function (r) { return r.id === "ses_live"; }).archived, false);
    assert.equal(env.rows.find(function (r) { return r.id === "ses_arch"; }).archived, true);
    assert.equal(h.toasts.length, 2);
    assert.equal(h.toasts[0].title, "history.archive.failed");
    assert.equal(h.toasts[0].description, "history.accessDenied");
    assert.equal(h.toasts[1].title, "history.unarchive.failed");
    assert.equal(h.toasts[1].description, "history.accessDenied");
});

test("a newer unarchive event wins over a late archive completion in the dialog", async function () {
    const archived = [];
    const patch = deferred();
    const h = boot({
        onArchived: function (id) {
            archived.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page([
                    session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_a") {
                return patch.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.archive(env.rows[0]);
    await flush(2);
    assert.equal(h.writes().length, 1);

    h.fire("session.unarchived", localEvent("session.unarchived", { sessionID: "ses_a" }));
    await flush();
    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).archived, false);
    assert.deepEqual(archived, [], "the newer event suppresses the stale archive callback");
    assert.equal(env.restoring, null);
});

test("a deferred archive whose row a refresh evicts still notifies onArchived once without a phantom row", async function () {
    const archived = [];
    const patch = deferred();
    let listCalls = 0;
    const h = boot({
        onArchived: function (id) {
            archived.push(id);
        },
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listCalls += 1;
                if (listCalls === 1) {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                    ], null));
                }
                return reply(page([
                    session({ id: "ses_b", title: "Beta", time: { created: 1, updated: NOW - 2 * HOUR } }),
                ], null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_a") {
                return patch.promise;
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.archive(env.rows[0]);
    await flush(2);
    assert.equal(h.writes().length, 1, "the archive PATCH is in flight");
    env = h.env();
    assert.equal(env.restoring, "ses_a");

    env.refresh();
    await flush();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_b"], "the refresh evicts the target beyond the loaded page");
    assert.equal(env.restoring, "ses_a", "the pending write remains tracked across refresh");

    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.deepEqual(archived, ["ses_a"], "onArchived is called once even though the row is not held");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_b"], "no phantom row is added");
    assert.equal(env.restoring, null);
    assert.equal(h.toasts.length, 0);
    assert.equal(h.writes().length, 1, "confirmation sends no second write");
    assert.equal(h.listFetches().length, 2, "confirmation triggers no extra list read");
});

test("an evicted row whose dispatched write times out keeps ambiguity for both directions and reconciles on re-press without a second PATCH", async function () {
    for (const direction of [
        {
            name: "restore",
            id: "ses_arch",
            otherId: "ses_other",
            target: false,
            initialArchived: true,
            callback: "onRestored",
            action: function (env, row) {
                env.restore(row);
            },
        },
        {
            name: "archive",
            id: "ses_a",
            otherId: "ses_b",
            target: true,
            initialArchived: false,
            callback: "onArchived",
            action: function (env, row) {
                env.archive(row);
            },
        },
    ]) {
        const id = direction.id;
        const target = direction.target;
        const current = function (archived) {
            return session({
                id: id,
                title: "Target",
                time: {
                    created: 1,
                    updated: NOW - 2 * HOUR,
                    archived: archived ? NOW - HOUR : undefined,
                },
            });
        };
        const other = session({
            id: direction.otherId,
            title: "Other",
            time: { created: 1, updated: NOW - 3 * HOUR },
        });
        let listCalls = 0;
        let patches = 0;
        let detailReads = 0;
        let unexpectedPatches = 0;
        const patch = deferred();
        const notified = [];
        const h = boot({
            onRestored: function (got) {
                notified.push({ kind: "onRestored", id: got });
            },
            onArchived: function (got) {
                notified.push({ kind: "onArchived", id: got });
            },
            respond: function (method, p) {
                if (method === "GET" && p === "local:/api/project?archived=true") {
                    return projectOk();
                }
                if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                    listCalls += 1;
                    if (listCalls === 1 || listCalls === 3) {
                        return reply(page([current(direction.initialArchived)], null));
                    }
                    return reply(page([other], null));
                }
                if (method === "GET" && p === "local:/api/session/" + id) {
                    detailReads += 1;
                    return detail(current(target));
                }
                if (method === "PATCH" && p === "local:/api/session/" + id) {
                    patches += 1;
                    if (patches === 1) {
                        return patch.promise;
                    }
                    unexpectedPatches += 1;
                    return reply(null, 500);
                }
                return reply(null, 404);
            },
        });
        await h.open();
        let env = h.env();
        assert.deepEqual(env.rows.map(function (r) { return r.id; }), [id], direction.name + ": initial row");
        assert.equal(env.rows[0].archived, direction.initialArchived, direction.name);

        direction.action(env, env.rows[0]);
        await flush(2);
        assert.equal(patches, 1, direction.name + ": the write is dispatched");
        env = h.env();
        assert.equal(env.restoring, id, direction.name + ": busy mark set while PATCH is pending");

        env.refresh();
        await flush();
        env = h.env();
        assert.deepEqual(env.rows.map(function (r) { return r.id; }), [other.id], direction.name + ": refresh evicts the target");
        assert.equal(env.restoring, id, direction.name + ": pending write stays tracked across refresh");

        patch.reject(new Error("timeout"));
        await flush();
        env = h.env();
        assert.equal(patches, 1, direction.name + ": one PATCH total");
        assert.equal(env.restoring, null, direction.name + ": failed dispatched PATCH unlocks busy silently");
        assert.equal(h.toasts.length, 0, direction.name + ": evicted row failure offers no stale toast");
        assert.deepEqual(notified, [], direction.name + ": no callback on the unconfirmed failure");

        env.refresh();
        await flush();
        env = h.env();
        assert.deepEqual(env.rows.map(function (r) { return r.id; }), [id], direction.name + ": stale opposite-state row reappears");
        assert.equal(env.rows[0].archived, direction.initialArchived, direction.name);

        direction.action(env, env.rows[0]);
        await flush();
        env = h.env();
        const detailGets = h.requests.filter(function (r) {
            return r.method === "GET" && r.path === "local:/api/session/" + id;
        });
        const patchRequests = h.requests.filter(function (r) {
            return r.method === "PATCH" && r.path === "local:/api/session/" + id;
        });
        assert.equal(detailReads, 1, direction.name + ": one exact target readback");
        assert.equal(detailGets.length, 1, direction.name + ": exactly one detail GET in total");
        assert.equal(patches, 1, direction.name + ": one PATCH total");
        assert.equal(patchRequests.length, 1, direction.name + ": exactly one PATCH in total");
        assert.equal(unexpectedPatches, 0, direction.name + ": no second PATCH can satisfy the fixture");
        assert.deepEqual(notified, [{ kind: direction.callback, id: id }], direction.name + ": the correct callback runs once");
        assert.equal(env.restoring, null, direction.name + ": busy cleared after reconciliation");
        const row = env.rows.find(function (r) { return r.id === id; });
        assert.ok(row, direction.name + ": the row stays held");
        assert.equal(row.archived, target, direction.name + ": reconciled to the target state");
        assert.equal(h.toasts.length, 0, direction.name + ": reconciliation reports no failure");
    }
});

// ---------------------------------------------------------------------------------------------
// Restore focus intent and reconnect reconciliation queues

function archivedRows() {
    return [
        session({ id: "ses_arch", title: "Archived one", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
        session({ id: "ses_other", title: "Archived two", time: { created: 1, updated: NOW - 3 * HOUR, archived: NOW - 2 * HOUR } }),
        session({ id: "ses_third", title: "Archived three", time: { created: 1, updated: NOW - 4 * HOUR, archived: NOW - 3 * HOUR } }),
    ];
}

function restoreFocusBoot(options) {
    const o = options || {};
    const rows = o.rows || archivedRows();
    const patch = o.patch || deferred();
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                return reply(page(rows, null));
            }
            if (method === "PATCH" && p === "local:/api/session/ses_arch") {
                return patch.promise;
            }
            return reply(null, 404);
        },
    });
    return { h: h, patch: patch };
}

test("a restore completion does not steal focus after the user types in search while the write is pending", async function () {
    const { h, patch } = restoreFocusBoot();
    await h.open();
    let env = h.env();
    env.setStatus("archived");
    env = h.env();
    const filter = h.filterEditor();
    for (const fn of filter.keys.slice()) {
        fn("ArrowDown");
    }
    await flush();
    assert.equal(h.focuses[h.focuses.length - 1], "history-row-ses_arch");

    env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    assert.equal(h.writes().length, 1, "the restore PATCH is in flight");
    const mark = h.focuses.length;

    filter.SetText("zzz");
    env = h.env();
    assert.deepEqual(env.rows, []);
    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.deepEqual(h.focuses.slice(mark), [], "search typing cancels restore focus restoration");
    assert.equal(env.rows.length, 0);

    env.setStatus("all");
    filter.SetText("");
    env = h.env();
    assert.equal(env.rows.find(function (r) { return r.id === "ses_arch"; }).archived, false, "the restore still applied");
});

test("a restore completion does not steal focus after the user focuses search while the write is pending", async function () {
    const { h, patch } = restoreFocusBoot();
    await h.open();
    let env = h.env();
    env.setStatus("archived");
    env = h.env();
    for (const fn of h.filterEditor().keys.slice()) {
        fn("ArrowDown");
    }
    await flush();
    assert.equal(h.focuses[h.focuses.length - 1], "history-row-ses_arch");

    env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    const mark = h.focuses.length;
    for (const fn of h.filterEditor().focusChanges.slice()) {
        fn(true);
    }
    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.deepEqual(h.focuses.slice(mark), [], "user focus on search cancels restore focus restoration");
    assert.equal(env.rows.some(function (r) { return r.id === "ses_arch"; }), false, "the restored row leaves Archived");
});

test("a restore completion does not steal focus after a filter change while the write is pending", async function () {
    const { h, patch } = restoreFocusBoot();
    await h.open();
    let env = h.env();
    env.setStatus("archived");
    env = h.env();
    for (const fn of h.filterEditor().keys.slice()) {
        fn("ArrowDown");
    }
    await flush();
    assert.equal(h.focuses[h.focuses.length - 1], "history-row-ses_arch");

    env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    const mark = h.focuses.length;
    env.setStatus("all");
    await flush();
    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.deepEqual(h.focuses.slice(mark), [], "a status filter change cancels restore focus restoration");
    assert.equal(env.rows.find(function (r) { return r.id === "ses_arch"; }).archived, false);
});

test("a restore completion preserves a user's moved row selection across the deferred race", async function () {
    const { h, patch } = restoreFocusBoot();
    await h.open();
    let env = h.env();
    env.setStatus("archived");
    env = h.env();
    for (const fn of h.filterEditor().keys.slice()) {
        fn("ArrowDown");
    }
    await flush();
    assert.equal(h.focuses[h.focuses.length - 1], "history-row-ses_arch");

    env = h.env();
    env.restore(env.rows[0]);
    await flush(2);
    assert.equal(h.writes().length, 1);
    const mark = h.focuses.length;

    // The user moves two rows down; the PATCH settles before the move's deferred focus runs.
    env.move("ses_arch", 2);
    patch.resolve(reply(null, 204));
    await flush();
    env = h.env();
    assert.deepEqual(h.focuses.slice(mark), ["history-row-ses_third"], "the user's moved selection wins over restore focus reconciliation");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_other", "ses_third"]);
});

test("a reconnect during pagination queues one refresh after the page settles and keeps filters", async function () {
    const nextPage = deferred();
    const refreshFirst = deferred();
    const refreshSecond = deferred();
    let mode = "initial";
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                if (mode === "initial") {
                    if (p.indexOf("cursor=") === -1) {
                        return reply(page([
                            session({ id: "ses_a", title: "Alpha one", time: { created: 1, updated: NOW - HOUR, archived: NOW - 100 } }),
                            session({ id: "ses_b", title: "Alpha two", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - 200 } }),
                        ], "cur_2"));
                    }
                    return nextPage.promise;
                }
                if (mode === "refresh") {
                    if (p.indexOf("cursor=") === -1) {
                        return refreshFirst.promise;
                    }
                    return refreshSecond.promise;
                }
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.setStatus("archived");
    h.filterEditor().SetText("alpha");
    env = h.env();
    env.loadMore();
    await flush(2);
    assert.equal(h.listFetches().length, 2, "the next page is in flight");

    mode = "refresh";
    h.fireConnected(true);
    h.fireConnected(true);
    await flush();
    assert.equal(h.listFetches().length, 2, "no refresh starts while the page read is in flight");

    nextPage.resolve(reply(page([
        session({ id: "ses_c", title: "Alpha three", time: { created: 1, updated: NOW - 3 * HOUR, archived: NOW - 300 } }),
    ], null)));
    await flush(2);
    env = h.env();
    assert.equal(env.refreshing, true, "the queued reconciliation starts after the page");
    assert.equal(h.listFetches().length, 3, "repeated reconnect signals coalesce into one refresh");
    assert.equal(env.status, "archived");
    assert.equal(env.query, "alpha");

    refreshFirst.resolve(reply(page([
        session({ id: "ses_a", title: "Alpha one refreshed", time: { created: 1, updated: NOW - 10, archived: NOW - 100 } }),
        session({ id: "ses_b", title: "Alpha two", time: { created: 1, updated: NOW - 20, archived: NOW - 200 } }),
    ], "cur_2")));
    await flush();
    refreshSecond.resolve(reply(page([
        session({ id: "ses_c", title: "Alpha three refreshed", time: { created: 1, updated: NOW - 30, archived: NOW - 300 } }),
    ], null)));
    await flush();
    env = h.env();
    assert.equal(env.refreshing, false);
    assert.equal(env.status, "archived");
    assert.equal(env.query, "alpha");
    assert.equal(env.rows.find(function (r) { return r.id === "ses_a"; }).title, "Alpha one refreshed");
    assert.equal(h.listFetches().length, 4);
    await flush(4);
    assert.equal(h.listFetches().length, 4, "the queued reconciliation does not loop");
});

test("a reconnect during a refresh queues one reconciliation after it settles", async function () {
    const firstRefresh = deferred();
    const secondRefresh = deferred();
    let listCalls = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listCalls += 1;
                if (listCalls === 1) {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                    ], null));
                }
                if (listCalls === 2) {
                    return firstRefresh.promise;
                }
                if (listCalls === 3) {
                    return secondRefresh.promise;
                }
                throw new Error("unexpected extra list read");
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.refresh();
    await flush(2);
    assert.equal(listCalls, 2, "the manual refresh is in flight");

    h.fireConnected(true);
    h.fireConnected(true);
    await flush();
    assert.equal(listCalls, 2, "a reconnect does not start a concurrent refresh");

    firstRefresh.resolve(reply(page([
        session({ id: "ses_a", title: "Alpha first", time: { created: 1, updated: NOW - 10 } }),
    ], null)));
    await flush(4);
    env = h.env();
    assert.equal(listCalls, 3, "one queued reconciliation starts after the refresh settles");
    assert.equal(env.refreshing, true);

    secondRefresh.resolve(reply(page([
        session({ id: "ses_a", title: "Alpha reconnected", time: { created: 1, updated: NOW - 5 } }),
    ], null)));
    await flush();
    env = h.env();
    assert.equal(env.refreshing, false);
    assert.equal(env.rows[0].title, "Alpha reconnected");
    assert.equal(listCalls, 3);
    await flush(4);
    assert.equal(listCalls, 3, "the queued reconciliation does not repeat");
});

test("a reconnect queued during pagination cannot leak across close and reopen", async function () {
    const stalePage = deferred();
    let mode = "initial";
    let initialReads = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                if (mode === "initial") {
                    if (p.indexOf("cursor=") === -1) {
                        initialReads += 1;
                        return reply(page([
                            session({ id: "ses_a", title: "Alpha", time: { created: 1, updated: NOW - HOUR } }),
                            session({ id: "ses_b", title: "Beta", time: { created: 1, updated: NOW - 2 * HOUR } }),
                        ], "cur_2"));
                    }
                    return stalePage.promise;
                }
                if (mode === "reopen") {
                    return reply(page([
                        session({ id: "ses_new", title: "Reopened", time: { created: 1, updated: NOW - 10 } }),
                    ], null));
                }
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.loadMore();
    await flush(2);
    assert.equal(h.listFetches().length, 2);

    h.fireConnected(true);
    await flush();
    assert.equal(h.listFetches().length, 2, "the reconnect is queued behind the page");

    await h.close();
    mode = "reopen";
    await h.open();
    env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new"]);
    const afterReopen = h.listFetches().length;

    stalePage.resolve(reply(page([
        session({ id: "ses_old", title: "Old", time: { created: 1, updated: NOW - 50 } }),
    ], null)));
    await flush(4);
    env = h.env();
    assert.equal(h.listFetches().length, afterReopen, "the old queued reconciliation and page answer make no reads in the reopened dialog");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new"]);
    assert.equal(env.refreshing, false);
});

test("a reconnect during a rejected initial walk coalesces into one fresh retry and keeps filters", async function () {
    const first = deferred();
    let listCalls = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listCalls += 1;
                if (listCalls === 1) {
                    return first.promise;
                }
                if (listCalls === 2) {
                    return reply(page([
                        session({ id: "ses_a", title: "Alpha parser", time: { created: 1, updated: NOW - HOUR, archived: NOW - 100 } }),
                        session({ id: "ses_b", title: "Alpha old", time: { created: 1, updated: NOW - 10 * HOUR, archived: NOW - 200 } }),
                    ], null));
                }
                throw new Error("unexpected extra list read");
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.setStatus("archived");
    env.setTime("7");
    h.filterEditor().SetText("alpha");
    env = h.env();
    assert.equal(env.phase, "loading");

    h.fireConnected(true);
    h.fireConnected(true);
    await flush();
    assert.equal(listCalls, 1, "no retry starts while the initial GET is in flight");

    first.resolve(reply(null, 503));
    await flush();
    assert.equal(listCalls, 2, "multiple reconnect events coalesce into one fresh walk");
    env = h.env();
    assert.equal(env.phase, "ready");
    assert.equal(env.failed, null);
    assert.equal(env.status, "archived");
    assert.equal(env.days, 7);
    assert.equal(env.query, "alpha");
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_a", "ses_b"]);
    await flush(4);
    assert.equal(listCalls, 2, "the consumed reconciliation does not loop");
});

test("a queued reconnect retry that fails again stops after one fresh walk", async function () {
    const first = deferred();
    let listCalls = 0;
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                listCalls += 1;
                if (listCalls === 1) {
                    return first.promise;
                }
                if (listCalls === 2) {
                    return reply(null, 503);
                }
                throw new Error("unexpected extra list read");
            }
            return reply(null, 404);
        },
    });
    await h.open();
    let env = h.env();
    env.setStatus("active");
    env.setTime("30");
    h.filterEditor().SetText("beta");
    env = h.env();

    h.fireConnected(true);
    await flush();
    first.resolve(reply(null, 503));
    await flush();
    assert.equal(listCalls, 2, "the queued reconnect runs one fresh walk");
    env = h.env();
    assert.equal(env.phase, "error");
    assert.equal(env.failed, "list");
    assert.equal(env.status, "active");
    assert.equal(env.days, 30);
    assert.equal(env.query, "beta");
    await flush(4);
    assert.equal(listCalls, 2, "a second failed walk does not trigger another retry");
});

test("a reconnect queued during a failed initial walk cannot retry into a reopened dialog", async function () {
    const staleInitial = deferred();
    let mode = "initial";
    const h = boot({
        respond: function (method, p) {
            if (method === "GET" && p === "local:/api/project?archived=true") {
                return projectOk();
            }
            if (method === "GET" && p.indexOf("local:/api/session?") === 0) {
                if (mode === "initial") {
                    return staleInitial.promise;
                }
                if (mode === "reopen") {
                    return reply(page([
                        session({ id: "ses_new", title: "Reopened", time: { created: 1, updated: NOW - 10 } }),
                    ], null));
                }
            }
            return reply(null, 404);
        },
    });
    await h.open();
    h.fireConnected(true);
    await flush();

    await h.close();
    mode = "reopen";
    await h.open();
    let env = h.env();
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new"]);
    const afterReopen = h.listFetches().length;

    staleInitial.resolve(reply(null, 503));
    await flush(4);
    env = h.env();
    assert.equal(h.listFetches().length, afterReopen, "the old failed initial walk makes no retry in the reopened dialog");
    assert.equal(env.phase, "ready");
    assert.equal(env.failed, null);
    assert.deepEqual(env.rows.map(function (r) { return r.id; }), ["ses_new"]);
});

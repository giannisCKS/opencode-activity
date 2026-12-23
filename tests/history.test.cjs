// Synthetic checks for the Session history model and controller.
//
// These run under Node only: the model (history.js) has no Rune requires, and the controller takes
// every window service as an injected dependency. No live plugin source, server, or session data is
// read here; every fixture below is made up.

const test = require("node:test");
const assert = require("node:assert/strict");
const history = require("../history.js");

const NOW = 1765000000000;
const HOUR = 3600000;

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

// A controller driven by queued answers, in the order history.js asks for them. Writes are queued
// separately: a GET never consumes a write answer or the other way round.
function fakeDeps(answers, writes) {
    const queue = answers.slice();
    const writeQueue = (writes || []).slice();
    const calls = [];
    let open = true;
    return {
        calls,
        now: function () {
            return NOW;
        },
        isOpen: function () {
            return open;
        },
        setOpen: function (value) {
            open = value;
        },
        openDialog: function () {
            calls.push({ kind: "open" });
        },
        closeDialog: function () {
            calls.push({ kind: "close" });
        },
        openSession: function (server, id) {
            calls.push({ kind: "session", server: server, id: id });
            return true;
        },
        onRedraw: function () {
            calls.push({ kind: "redraw" });
        },
        onRestoreFailed: function (info) {
            calls.push({ kind: "restoreFailed", info: info });
        },
        onArchived: function (id) {
            calls.push({ kind: "archived", id: id });
        },
        onArchiveFailed: function (info) {
            calls.push({ kind: "archiveFailed", info: info });
        },
        fetch: async function (path) {
            calls.push({ kind: "fetch", path: path });
            const answer = queue.shift();
            if (answer === undefined) {
                throw new Error("no queued answer");
            }
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        },
        write: async function (path, body) {
            calls.push({ kind: "write", path: path, body: body });
            const answer = writeQueue.shift();
            if (answer === undefined) {
                throw new Error("no queued write answer");
            }
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        },
        fetches: function () {
            return calls.filter(function (c) {
                return c.kind === "fetch";
            });
        },
        writes: function () {
            return calls.filter(function (c) {
                return c.kind === "write";
            });
        },
        failures: function () {
            return calls.filter(function (c) {
                return c.kind === "restoreFailed";
            });
        },
        archives: function () {
            return calls.filter(function (c) {
                return c.kind === "archived";
            });
        },
        archiveFailures: function () {
            return calls.filter(function (c) {
                return c.kind === "archiveFailed";
            });
        },
    };
}

function settle() {
    return new Promise(function (resolve) {
        setImmediate(resolve);
    });
}

// ---------------------------------------------------------------------------------------------
// Request paths

test("the first page asks for root sessions only: parentID=null, no archive, project or directory filter", function () {
    const path = history.path(null, history.PAGE);
    assert.equal(path, "/api/session?order=desc&limit=100&parentID=null");
    const url = new URL("http://local" + path);
    assert.equal(url.searchParams.get("order"), "desc");
    assert.equal(url.searchParams.get("parentID"), "null");
    for (const name of ["archived", "project", "directory"]) {
        assert.equal(url.searchParams.has(name), false, name + " must not narrow the read");
    }
    // The default page size is the module's own, so every first page asks alike.
    assert.equal(history.path(), "/api/session?order=desc&limit=" + history.PAGE + "&parentID=null");
    // Later pages rely on the cursor, which carries the filters, so they do not repeat it.
    assert.equal(history.path("cur_2"), "/api/session?order=desc&limit=100&cursor=cur_2");
});

test("a later page reuses the page size and encodes the opaque cursor", function () {
    const path = history.path("ab/cd+=ef", 50);
    assert.equal(path, "/api/session?order=desc&limit=50&cursor=ab%2Fcd%2B%3Def");
    assert.equal(history.path(""), history.path(null));
    assert.equal(history.path(undefined), history.path(null));
});

// ---------------------------------------------------------------------------------------------
// Payload validation

test("a payload that is not the session page is rejected, not read as an empty list", function () {
    for (const bad of [null, undefined, 5, "x", [], {}, { data: null }, { data: {} }, { cursor: {} }]) {
        assert.equal(history.parsePage(bad).ok, false, JSON.stringify(bad));
    }
});

test("a single-session readback requires the documented { data } envelope and matching id", function () {
    const record = session({ id: "ses_x" });
    const wrapped = history.parseSession({ data: record }, "ses_x");
    assert.ok(wrapped);
    assert.equal(wrapped.id, "ses_x");
    // v2.6.7 GET /api/session/{sessionID} requires { data: Session.Info }; a bare record is refused.
    assert.equal(history.parseSession(record, "ses_x"), null);
    assert.equal(history.parseSession({ data: record }, "ses_y"), null);
    assert.equal(history.parseSession({ data: null }, "ses_x"), null);
    assert.equal(history.parseSession(null, "ses_x"), null);
});

test("a page reads both archive states and keeps the next cursor", function () {
    const parsed = history.parsePage(page([
        session({ id: "ses_live" }),
        session({ id: "ses_arch", time: { created: 1, updated: 2, archived: 3 } }),
    ], "cur_2"));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0].archived, false);
    assert.equal(parsed.rows[1].archived, true);
    assert.equal(parsed.next, "cur_2");
});

test("a page lists roots of both archive states and omits child sessions, cursor kept", function () {
    const parsed = history.parsePage(page([
        session({ id: "ses_root" }),
        session({ id: "ses_child", parentID: "ses_root" }),
        session({ id: "ses_arch", time: { created: 1, updated: 2, archived: 3 } }),
    ], "cur_2"));
    assert.equal(parsed.ok, true);
    // The child is omitted; the archived and active roots are both kept (no archive filter).
    assert.deepEqual(parsed.rows.map(function (r) { return r.id; }), ["ses_root", "ses_arch"]);
    assert.equal(parsed.rows[1].archived, true);
    // The walk is not over just because no root survived this page.
    const onlyChildren = history.parsePage(page([session({ id: "ses_child", parentID: "ses_root" })], "cur_3"));
    assert.deepEqual(onlyChildren, { ok: true, rows: [], next: "cur_3" });
});

test("a cursor must be the documented object: omitted or null next ends the list, a bad next is refused", function () {
    // Terminal cursors: next omitted or null (previous is irrelevant).
    assert.equal(history.parsePage(page([], undefined)).next, null);
    assert.equal(history.parsePage({ data: [], cursor: {} }).next, null);
    assert.equal(history.parsePage({ data: [], cursor: { next: null } }).next, null);
    assert.equal(history.parsePage({ data: [], cursor: { next: null, previous: "p" } }).ok, true);
    // The response requires a cursor object; a missing or non-object one is not a whole page.
    for (const cursor of [undefined, null, 7, "x", []]) {
        assert.equal(history.parsePage({ data: [], cursor: cursor }).ok, false, JSON.stringify(cursor));
    }
    // An empty or non-string next cannot be walked, so the page is refused rather than called whole.
    for (const next of ["", 7, {}, false]) {
        assert.equal(history.parsePage({ data: [], cursor: { next: next } }).ok, false, JSON.stringify(next));
    }
});

test("a session row needs an id and a finite updated time, and a provided archived must be a number", function () {
    assert.equal(history.rowOf(null), null);
    assert.equal(history.rowOf({ id: "", time: { updated: 1 } }), null);
    assert.equal(history.rowOf({ id: "ses_x", time: {} }), null);
    assert.equal(history.rowOf({ id: "ses_x" }), null);
    // updated is required by the contract and is the age; created is not a substitute for it.
    assert.equal(history.rowOf({ id: "ses_x", time: { created: 500 } }), null);
    assert.equal(history.rowOf({ id: "ses_x", time: { created: 500, updated: "9" } }), null);

    // Archived: omitted or null is active, a finite number (0 included) is archived, anything else is refused.
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1, archived: "123" } }), null);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1, archived: NaN } }), null);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1, archived: false } }), null);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1, archived: 0 } }).archived, true);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1, archived: null } }).archived, false);
    // parentID: absent, null, empty or the schema's encoded "null" is a top-level session.
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1 } }).parentID, undefined);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1 }, parentID: null }).parentID, undefined);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1 }, parentID: "null" }).parentID, undefined);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1 }, parentID: "" }).parentID, undefined);
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 1 }, parentID: "ses_parent" }).parentID, "ses_parent");
});

test("a row keeps the server's own creation time, or omits it, and never substitutes the update time", function () {
    const both = history.rowOf({ id: "ses_x", time: { created: 100, updated: 900 } });
    assert.equal(both.created, 100);
    assert.equal(both.updated, 900);

    // Missing or malformed creation stays missing: the view must not derive it from updated.
    assert.equal(history.rowOf({ id: "ses_x", time: { updated: 900 } }).created, undefined);
    assert.equal(history.rowOf({ id: "ses_x", time: { created: "100", updated: 900 } }).created, undefined);
    assert.equal(history.rowOf({ id: "ses_x", time: { created: NaN, updated: 900 } }).created, undefined);
    // Zero is a real epoch time, not "missing".
    assert.equal(history.rowOf({ id: "ses_x", time: { created: 0, updated: 900 } }).created, 0);
    // Archiving keeps both: the archive time is its own field.
    const archived = history.rowOf({ id: "ses_y", time: { created: 100, updated: 900, archived: 950 } });
    assert.equal(archived.created, 100);
    assert.equal(archived.updated, 900);
    assert.equal(archived.archived, true);
});

test("a malformed session record fails the page instead of vanishing from it", function () {
    const whole = history.parsePage({ data: [{ id: "ses_ok", time: { updated: 9 } }], cursor: { next: null } });
    assert.equal(whole.ok, true);
    assert.equal(whole.rows.length, 1);

    // One bad record makes the page unreadable: silently dropping it would shorten the list.
    for (const bad of [null, "x", {}, { id: "ses_x" }, { id: "ses_x", time: { updated: "9" } }, { id: "ses_x", time: { updated: 9, archived: "1" } }]) {
        const parsed = history.parsePage({ data: [{ id: "ses_ok", time: { updated: 9 } }, bad], cursor: { next: null } });
        assert.equal(parsed.ok, false, JSON.stringify(bad));
    }
});

test("a cursor that cannot be encoded is refused, not accepted as an opaque string", function () {
    // Valid Unicode, astral pairs included, stays opaque and unchanged.
    assert.equal(history.parsePage({ data: [], cursor: { next: "é/😀+= " } }).next, "é/😀+= ");
    // An unpaired UTF-16 surrogate cannot be percent-encoded, so it cannot be walked.
    assert.equal(history.parsePage({ data: [], cursor: { next: "\uD800" } }).ok, false);
    assert.equal(history.parsePage({ data: [], cursor: { next: "a\uDC00b" } }).ok, false);
});

// ---------------------------------------------------------------------------------------------
// Filters

function stateWith(items, over) {
    return Object.assign({
        items: items,
        now: NOW,
        project: "all",
        days: 0,
        status: "all",
        query: "",
        names: null,
    }, over || {});
}

const LIVE = history.rowOf(session({ id: "ses_live", title: "Refactor the parser", time: { created: NOW - 9 * HOUR, updated: NOW - HOUR } }));
const OLD = history.rowOf(session({ id: "ses_old", title: "Old release notes", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: NOW - 60 * HOUR, updated: NOW - 50 * HOUR } }));
const ARCHIVED = history.rowOf(session({ id: "ses_arch", title: "Archived spike", projectID: "prj_b", location: { directory: "/work/beta" }, time: { created: NOW - 20 * HOUR, updated: NOW - 4 * HOUR, archived: NOW - 3 * HOUR } }));

test("the default view lists both archive states, newest first", function () {
    const rows = history.visible(stateWith([OLD, LIVE, ARCHIVED], {}));
    assert.deepEqual(rows.map(function (r) { return r.id; }), ["ses_live", "ses_arch", "ses_old"]);
    assert.deepEqual(rows.filter(function (r) { return r.archived; }).map(function (r) { return r.id; }), ["ses_arch"]);
});

test("the status filter keeps only the chosen archive state, and All keeps both", function () {
    // All statuses is the default and changes nothing: it is the archive-included view.
    assert.deepEqual(
        history.visible(stateWith([OLD, LIVE, ARCHIVED], { status: "all" })).map(function (r) { return r.id; }),
        ["ses_live", "ses_arch", "ses_old"],
    );
    // Active keeps the rows with no archived time, archived keeps exactly the ones that have it.
    assert.deepEqual(
        history.visible(stateWith([OLD, LIVE, ARCHIVED], { status: "active" })).map(function (r) { return r.id; }),
        ["ses_live", "ses_old"],
    );
    assert.deepEqual(
        history.visible(stateWith([OLD, LIVE, ARCHIVED], { status: "archived" })).map(function (r) { return r.id; }),
        ["ses_arch"],
    );
    // A value outside the three offered ones narrows nothing, exactly like the time presets.
    assert.equal(history.visible(stateWith([OLD, LIVE, ARCHIVED], { status: "everything" })).length, 3);
    assert.equal(history.visible(stateWith([OLD, LIVE, ARCHIVED], { status: null })).length, 3);
});

test("status composes with project, span and search instead of replacing them", function () {
    // Archived and the beta project: the intersection, not either filter's own list.
    assert.deepEqual(
        history.visible(stateWith([LIVE, OLD, ARCHIVED], { status: "archived", project: "project:prj_b" }))
            .map(function (r) { return r.id; }),
        ["ses_arch"],
    );
    // Active with a two-day span drops OLD (50 h) and keeps LIVE, never the archived row.
    assert.deepEqual(
        history.visible(stateWith([LIVE, OLD, ARCHIVED], { status: "active", days: 2 }))
            .map(function (r) { return r.id; }),
        ["ses_live"],
    );
    // Search still reads titles; an archived row that no longer matches stays out.
    assert.deepEqual(
        history.visible(stateWith([LIVE, OLD, ARCHIVED], { status: "archived", query: "spike" }))
            .map(function (r) { return r.id; }),
        ["ses_arch"],
    );
    assert.deepEqual(
        history.visible(stateWith([LIVE, OLD, ARCHIVED], { status: "archived", query: "refactor" })),
        [],
    );
});

test("the status filter never narrows the read: it is a view over the pages already walked", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([
            session({ id: "ses_live", time: { created: 1, updated: NOW - HOUR } }),
            session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
        ], "cur_2") },
        { ok: true, status: 200, json: [] },
    ]);
    const before = deps.fetches().map(function (c) { return c.path; });
    ctrl.setStatus("archived");
    assert.equal(ctrl.state.status, "archived");
    assert.deepEqual(ctrl.rows().map(function (r) { return r.id; }), ["ses_arch"]);
    // Switching cheapens nothing and costs nothing: the same first-page read, no archive param.
    assert.deepEqual(deps.fetches().map(function (c) { return c.path; }), before);
    assert.equal(before[0].indexOf("archived"), -1);
    // Both pages stay loaded, so switching back restores both rows without a new read.
    ctrl.setStatus("all");
    assert.deepEqual(ctrl.rows().map(function (r) { return r.id; }), ["ses_live", "ses_arch"]);
    // Load more still walks the same unfiltered cursor.
    assert.equal(ctrl.state.next, "cur_2");
});

test("the status picker accepts only its three offered values", function () {
    const { ctrl } = { ctrl: history.createController(fakeDeps([])) };
    assert.equal(ctrl.state.status, "all");
    ctrl.setStatus("archived");
    assert.equal(ctrl.state.status, "archived");
    ctrl.setStatus("active");
    assert.equal(ctrl.state.status, "active");
    ctrl.setStatus("deleted");
    assert.equal(ctrl.state.status, "active");
    ctrl.setStatus(undefined);
    assert.equal(ctrl.state.status, "active");
    assert.deepEqual(history.STATUS_PRESETS, ["all", "active", "archived"]);
});

test("a project filter keeps that project only, and labels fall back to the folder", function () {
    const rows = history.visible(stateWith([LIVE, OLD, ARCHIVED], { project: "project:prj_b" }));
    assert.deepEqual(rows.map(function (r) { return r.id; }), ["ses_arch", "ses_old"]);

    const options = history.projects(stateWith([LIVE, OLD], {}));
    const beta = options.find(function (o) { return o.value === "project:prj_b"; });
    assert.equal(beta.label, "beta");
});

test("project names from the app replace the folder label, including projects with nothing loaded", function () {
    const options = history.projects(stateWith([LIVE], { names: { prj_a: "Alpha app", prj_z: "Empty project" } }));
    assert.deepEqual(options.map(function (o) { return o.label; }), ["Alpha app", "Empty project"]);
    assert.equal(history.labelOf(LIVE, { prj_a: "Alpha app" }), "Alpha app");
});

test("the time span is measured on the updated time and includes its edge", function () {
    // OLD last updated 50 h ago, so two days keeps the other two and drops it.
    const rows = history.visible(stateWith([LIVE, OLD, ARCHIVED], { days: 2 }));
    assert.deepEqual(rows.map(function (r) { return r.id; }), ["ses_live", "ses_arch"]);
    assert.equal(history.visible(stateWith([LIVE, OLD, ARCHIVED], { days: 7 })).length, 3);

    const edge = history.rowOf(session({ id: "ses_edge", time: { created: 1, updated: NOW - 7 * 24 * HOUR } }));
    assert.equal(history.visible(stateWith([edge], { days: 7 })).length, 1);
});

test("search matches every word across title, project and folder, ignoring case", function () {
    assert.deepEqual(history.visible(stateWith([LIVE, OLD, ARCHIVED], { query: "PARSER" })).map(function (r) { return r.id; }), ["ses_live"]);
    assert.deepEqual(history.visible(stateWith([LIVE, OLD, ARCHIVED], { query: "beta" })).map(function (r) { return r.id; }), ["ses_arch", "ses_old"]);
    assert.deepEqual(history.visible(stateWith([LIVE, OLD, ARCHIVED], { query: "beta spike" })).map(function (r) { return r.id; }), ["ses_arch"]);
    assert.deepEqual(history.visible(stateWith([LIVE], { query: "nothing-here" })), []);
});

// ---------------------------------------------------------------------------------------------
// Controller

async function opened(answers, writes) {
    const deps = fakeDeps(answers, writes);
    const ctrl = history.createController(deps);
    await ctrl.open();
    await settle();
    return { deps: deps, ctrl: ctrl };
}

test("opening reads the app's own server and lists both archive states", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" }), session({ id: "ses_2", time: { created: 1, updated: 2, archived: 3 } })], null) },
        { ok: true, status: 200, json: [] },
    ]);
    assert.equal(deps.fetches()[0].path, "local:/api/session?order=desc&limit=" + history.PAGE + "&parentID=null");
    assert.equal(ctrl.state.phase, "ready");
    assert.equal(ctrl.state.items.length, 2);
    assert.equal(ctrl.state.items.filter(function (r) { return r.archived; }).length, 1);
    assert.equal(ctrl.state.complete, true);
    assert.equal(ctrl.state.next, null);
    assert.equal(deps.calls.some(function (c) { return c.kind === "open"; }), true);
});

test("a child session is omitted from rows, count, projects and search; both archive states stay", async function () {
    const child = session({
        id: "ses_child",
        parentID: "ses_1",
        title: "Subagent: unique-child-title",
        projectID: "prj_child_only",
        location: { directory: "/work/child-only" },
        time: { created: 1, updated: NOW - HOUR },
    });
    const archivedRoot = session({
        id: "ses_arch",
        title: "Archived root",
        time: { created: 1, updated: NOW - 3 * HOUR, archived: NOW - 2 * HOUR },
    });
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" }), child, archivedRoot], null) },
        { ok: true, status: 200, json: [] },
    ]);
    assert.deepEqual(ctrl.state.items.map(function (r) { return r.id; }), ["ses_1", "ses_arch"]);
    assert.equal(ctrl.rows().length, 2);
    // No archive filter was added: the archived root is still listed.
    assert.deepEqual(ctrl.rows().filter(function (r) { return r.archived; }).map(function (r) { return r.id; }), ["ses_arch"]);
    // The child's project never becomes an option, and its title is not searchable.
    assert.equal(ctrl.projects().some(function (o) { return o.value === "project:prj_child_only"; }), false);
    ctrl.setQuery("unique-child-title");
    assert.deepEqual(ctrl.rows(), []);
});

test("child-only pages advance the cursor and the archive stays covered", async function () {
    const child = session({ id: "ses_child", parentID: "ses_1", time: { created: 1, updated: NOW - HOUR } });
    const archived = session({ id: "ses_arch", time: { created: 1, updated: NOW - 5 * HOUR, archived: NOW - 4 * HOUR } });
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([child], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: page([child], "cur_3") },
        { ok: true, status: 200, json: page([archived], null) },
    ]);
    // Nothing is listed, but the walk is not over: the cursor is kept.
    assert.equal(ctrl.state.items.length, 0);
    assert.equal(ctrl.state.next, "cur_2");
    assert.equal(ctrl.state.complete, false);
    assert.equal(await ctrl.loadMore(), true);
    // A child-only later page also advances instead of stalling the walk.
    assert.equal(ctrl.state.next, "cur_3");
    assert.equal(ctrl.state.complete, false);
    assert.equal(await ctrl.loadMore(), true);
    // The eventual archived root proves both archive states are still read.
    assert.deepEqual(ctrl.state.items.map(function (r) { return r.id; }), ["ses_arch"]);
    assert.equal(ctrl.state.items[0].archived, true);
    assert.equal(ctrl.state.complete, true);
});

test("more pages ask the same server with the cursor and merge without duplicates", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: page([session({ id: "ses_1" }), session({ id: "ses_2", time: { created: 1, updated: 100 } })], null) },
    ]);
    assert.equal(ctrl.state.next, "cur_2");
    assert.equal(await ctrl.loadMore(), true);
    // 0: the first page, 1: the project list, 2: the second page.
    assert.equal(deps.fetches()[2].path, "local:/api/session?order=desc&limit=" + history.PAGE + "&cursor=cur_2");
    assert.deepEqual(ctrl.state.items.map(function (r) { return r.id; }), ["ses_1", "ses_2"]);
    assert.equal(ctrl.state.complete, true);
});

test("a repeated cursor ends the walk instead of looping, and says the list is short", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: page([session({ id: "ses_2", time: { created: 1, updated: 100 } })], "cur_2") },
    ]);
    assert.equal(await ctrl.loadMore(), true);
    assert.equal(ctrl.state.next, null);
    assert.equal(ctrl.state.limited, true);
    // A repeated cursor is not the end of the archive: the list must not call itself whole.
    assert.equal(ctrl.state.complete, false);
    assert.equal(await ctrl.loadMore(), false);
    assert.equal(deps.fetches().length, 3);
});

test("a cursor seen earlier in the walk (A to B to A) stops it visibly", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_A") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: page([session({ id: "ses_2", time: { created: 1, updated: 2 } })], "cur_B") },
        { ok: true, status: 200, json: page([session({ id: "ses_3", time: { created: 1, updated: 3 } })], "cur_A") },
    ]);
    assert.equal(await ctrl.loadMore(), true);
    assert.equal(ctrl.state.next, "cur_B");
    assert.equal(await ctrl.loadMore(), true);
    assert.equal(ctrl.state.next, null);
    assert.equal(ctrl.state.limited, true);
    assert.equal(ctrl.state.complete, false);
    assert.equal(ctrl.state.items.length, 3);
});

test("a long walk is not cut off by a fixed page or row ceiling", async function () {
    // 42 pages of 100 rows is 4200 rows, beyond the old 4000-row ceiling, and still ends normally.
    const pages = 42;
    const answers = [];
    for (let p = 0; p < pages; p++) {
        const rows = [];
        for (let i = 0; i < history.PAGE; i++) {
            rows.push(session({ id: "ses_" + p + "_" + i, time: { created: 1, updated: 100000 - p * 100 - i } }));
        }
        answers.push({ ok: true, status: 200, json: page(rows, p === pages - 1 ? null : "cur_" + (p + 1)) });
    }
    // The project list is read once, right after the first page.
    answers.splice(1, 0, { ok: true, status: 200, json: [] });
    const ctrl = history.createController(fakeDeps(answers));
    await ctrl.open();
    while (ctrl.state.next != null) {
        assert.equal(await ctrl.loadMore(), true);
    }
    assert.equal(ctrl.state.items.length, pages * history.PAGE);
    assert.equal(ctrl.state.complete, true);
    assert.equal(ctrl.state.limited, false);
});

test("a later page with one malformed record keeps the earlier pages and stays retryable", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: { data: [session({ id: "ses_2" }), { id: "ses_bad", time: { updated: "x" } }], cursor: { next: "cur_3" } } },
    ]);
    assert.equal(await ctrl.loadMore(), false);
    assert.deepEqual(ctrl.state.items.map(function (r) { return r.id; }), ["ses_1"]);
    assert.equal(ctrl.state.failed, "more");
    assert.equal(ctrl.state.next, "cur_2");
    assert.equal(ctrl.state.complete, false);
});

test("a malformed first cursor is a visible first-page error with retry, not a wedged list", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: { data: [session({ id: "ses_1" })], cursor: { next: "\uD800" } } },
        { ok: true, status: 200, json: page([session({ id: "ses_ok" })], null) },
        { ok: true, status: 200, json: [] },
    ]);
    assert.equal(ctrl.state.phase, "error");
    assert.equal(ctrl.state.failed, "list");
    assert.equal(ctrl.state.items.length, 0);
    assert.equal(ctrl.state.next, null);

    assert.equal(await ctrl.retry(), true);
    assert.equal(ctrl.state.phase, "ready");
    assert.deepEqual(ctrl.state.items.map(function (r) { return r.id; }), ["ses_ok"]);
});

test("a malformed later cursor keeps earlier rows and the same retry point; the corrected page succeeds", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: { data: [session({ id: "ses_2" })], cursor: { next: "\uD800" } } },
        { ok: true, status: 200, json: page([session({ id: "ses_2" }), session({ id: "ses_3" })], null) },
    ]);
    assert.equal(await ctrl.loadMore(), false);
    assert.deepEqual(ctrl.state.items.map(function (r) { return r.id; }), ["ses_1"]);
    assert.equal(ctrl.state.failed, "more");
    assert.equal(ctrl.state.next, "cur_2");
    assert.equal(ctrl.state.complete, false);

    assert.equal(await ctrl.loadMore(), true);
    assert.deepEqual(ctrl.state.items.map(function (r) { return r.id; }), ["ses_1", "ses_2", "ses_3"]);
    assert.equal(ctrl.state.complete, true);
});

test("a read that lands after the window closed changes nothing", async function () {
    let release;
    const deps = fakeDeps([
        new Promise(function (resolve) {
            release = resolve;
        }),
    ]);
    const ctrl = history.createController(deps);
    const pending = ctrl.open();
    await settle();
    ctrl.close();
    deps.setOpen(false);
    release({ ok: true, status: 200, json: page([session({ id: "ses_late" })], null) });
    await pending;
    await settle();
    assert.equal(ctrl.state.items.length, 0);
    assert.equal(ctrl.state.phase, "idle");
});

test("a failing first page is an error with no sessions, and retry starts over", async function () {
    const { deps, ctrl } = await opened([
        { ok: false, status: 500, json: null },
        { ok: true, status: 200, json: page([session({ id: "ses_ok" })], null) },
        { ok: true, status: 200, json: [] },
    ]);
    assert.equal(ctrl.state.phase, "error");
    assert.equal(ctrl.state.failed, "list");
    assert.equal(ctrl.state.items.length, 0);
    assert.equal(ctrl.state.complete, false);

    assert.equal(await ctrl.retry(), true);
    assert.equal(ctrl.state.phase, "ready");
    assert.equal(ctrl.state.items.length, 1);
    assert.equal(deps.fetches().length, 3);
});

test("a failing later page keeps what was read and never claims the list is whole", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: false, status: 503, json: null },
    ]);
    assert.equal(await ctrl.loadMore(), false);
    assert.equal(ctrl.state.items.length, 1);
    assert.equal(ctrl.state.phase, "ready");
    assert.equal(ctrl.state.failed, "more");
    assert.equal(ctrl.state.complete, false);
    assert.equal(ctrl.state.next, "cur_2");
});

test("a malformed later page is a failure, not the end of the list", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: { unexpected: true } },
    ]);
    assert.equal(await ctrl.loadMore(), false);
    assert.equal(ctrl.state.failed, "more");
    assert.equal(ctrl.state.complete, false);
    assert.equal(ctrl.state.items.length, 1);
});

test("a transport failure is reported as a failed read, not thrown", async function () {
    const deps = fakeDeps([new Error("offline")]);
    const ctrl = history.createController(deps);
    assert.equal(await ctrl.open(), false);
    assert.equal(ctrl.state.phase, "error");
    assert.equal(ctrl.state.items.length, 0);
});

test("project names are best effort: a failed read leaves the list usable", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], null) },
        new Error("no project list"),
    ]);
    assert.equal(ctrl.state.phase, "ready");
    assert.equal(ctrl.state.items.length, 1);
    assert.equal(ctrl.state.names, null);
    const options = ctrl.projects();
    assert.equal(options.length, 1);
    assert.equal(options[0].label, "alpha");
});

test("project names come from the app's project list, array or wrapped", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], null) },
        { ok: true, status: 200, json: [{ id: "prj_a", name: "Alpha app", canonical: "/work/alpha" }] },
    ]);
    assert.deepEqual(Object.assign({}, ctrl.state.names), { prj_a: "Alpha app" });
    assert.equal(ctrl.projects()[0].label, "Alpha app");

    const second = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_2" })], null) },
        { ok: true, status: 200, json: { data: [{ id: "prj_a", name: "", canonical: "/work/alpha" }] } },
    ]);
    assert.equal(second.ctrl.state.names.prj_a, "alpha");
});

test("filters survive a close and reopen, and a reopen starts from the first page", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], "cur_2") },
        { ok: true, status: 200, json: [] },
    ]);
    ctrl.setProject("project:prj_a");
    ctrl.setTime("7");
    ctrl.setQuery("parser");
    assert.equal(ctrl.state.project, "project:prj_a");
    assert.equal(ctrl.state.days, 7);
    assert.equal(ctrl.state.query, "parser");

    ctrl.close();
    await ctrl.open();
    assert.equal(ctrl.state.project, "project:prj_a");
    assert.equal(ctrl.state.days, 7);
    assert.equal(ctrl.state.query, "parser");
    assert.equal(ctrl.state.next, "cur_2");
    assert.equal(deps.fetches()[2].path.indexOf("cursor="), -1);
});

test("opening a session is deliberate and reaches the app's own server", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], null) },
        { ok: true, status: 200, json: [] },
    ]);
    assert.equal(ctrl.openSession(ctrl.state.items[0]), true);
    const openedCall = deps.calls.find(function (c) {
        return c.kind === "session";
    });
    assert.deepEqual(openedCall, { kind: "session", server: "local", id: "ses_1" });
    assert.equal(deps.calls.some(function (c) { return c.kind === "close"; }), true);
    assert.equal(ctrl.openSession(null), false);
});

test("time presets accept only the offered spans", function () {
    const { ctrl } = { ctrl: history.createController(fakeDeps([])) };
    ctrl.setTime("7");
    assert.equal(ctrl.state.days, 7);
    ctrl.setTime("999");
    assert.equal(ctrl.state.days, 7);
    ctrl.setTime("0");
    assert.equal(ctrl.state.days, 0);
});

// ---------------------------------------------------------------------------------------------
// Project picker search

test("project options carry every known folder, from rows and from the catalog", function () {
    const rows = [
        history.rowOf(session({ id: "ses_1", projectID: "prj_b", location: { directory: "/work/beta" } })),
        history.rowOf(session({ id: "ses_2", projectID: "prj_b", location: { directory: "/work/beta-two" } })),
        history.rowOf(session({ id: "ses_3", projectID: "prj_b", location: { directory: "/work/beta" } })),
    ];
    const options = history.projects(stateWith(rows, {
        names: { prj_b: "Beta app" },
        paths: { prj_b: ["/srv/beta-canonical"] },
    }));
    assert.equal(options.length, 1);
    assert.equal(options[0].label, "Beta app");
    // One option per project, every distinct folder on it, sorted so the menu reads the same.
    assert.deepEqual(options[0].paths, ["/srv/beta-canonical", "/work/beta", "/work/beta-two"]);
});

test("a named project with no loaded sessions is still indexed by its canonical folder", function () {
    const options = history.projects(stateWith([], {
        names: { prj_z: "Empty project" },
        paths: { prj_z: ["/mnt/empty"] },
    }));
    assert.deepEqual(options.map(function (o) { return { value: o.value, label: o.label, paths: o.paths }; }), [
        { value: "project:prj_z", label: "Empty project", paths: ["/mnt/empty"] },
    ]);
});

test("a project-less session falls back to a folder-only option, searchable by its path", function () {
    const row = history.rowOf(session({ id: "ses_d", projectID: undefined, location: { directory: "/work/gamma" } }));
    const options = history.projects(stateWith([row], {}));
    assert.deepEqual(options.map(function (o) { return { value: o.value, label: o.label, paths: o.paths }; }), [
        { value: "dir:/work/gamma", label: "gamma", paths: ["/work/gamma"] },
    ]);
});

test("project search is trimmed and case-insensitive over the label and every known folder", function () {
    const option = { value: "project:prj_b", label: "Beta App", paths: ["/work/Beta", "/else/beta-two"] };
    assert.equal(history.matchesProject(option, ""), true);
    assert.equal(history.matchesProject(option, "   "), true);
    assert.equal(history.matchesProject(option, "  bEtA aPp "), true);
    assert.equal(history.matchesProject(option, "/WORK/beta"), true);
    assert.equal(history.matchesProject(option, "beta-two"), true);
    assert.equal(history.matchesProject(option, "beta app /else"), true);
    assert.equal(history.matchesProject(option, "gamma"), false);
    assert.equal(history.matchesProject(option, "beta missing"), false);
});

test("an id with neither a name nor a folder is not a project option", function () {
    const options = history.projects(stateWith([], {
        names: { prj_x: "", prj_y: "Named", prj_z: "" },
        paths: { prj_x: [], prj_z: ["/work/z"] },
    }));
    // The bare id is omitted; a folder-only catalog entry is still tracked by its path.
    assert.deepEqual(options.map(function (o) { return { value: o.value, label: o.label, paths: o.paths }; }), [
        { value: "project:prj_y", label: "Named", paths: [] },
        { value: "project:prj_z", label: "z", paths: ["/work/z"] },
    ]);
});

test("the controller indexes catalog folders without another request, and keeps names as labels", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], null) },
        { ok: true, status: 200, json: { data: [
            { id: "prj_a", name: "Alpha app", canonical: "/work/alpha" },
            { id: "prj_a", name: "Alpha app", canonical: "/work/alpha" },
            { id: "prj_z", name: "Empty project", canonical: "/mnt/empty" },
        ] } },
    ]);
    // The same two reads as before: the session page and the one catalog endpoint.
    assert.equal(deps.fetches().length, 2);
    assert.equal(deps.fetches()[1].path, "local:/api/project?archived=true");
    // names keeps its shape (id -> label); folders live beside it, wrapped and deduped.
    assert.deepEqual(Object.assign({}, ctrl.state.names), { prj_a: "Alpha app", prj_z: "Empty project" });
    const alpha = ctrl.projects().find(function (o) { return o.value === "project:prj_a"; });
    assert.deepEqual(alpha.paths, ["/work/alpha"]);
    const empty = ctrl.projects().find(function (o) { return o.value === "project:prj_z"; });
    assert.deepEqual(empty.paths, ["/mnt/empty"]);
    assert.equal(history.matchesProject(empty, "  /MNT/EMPTY "), true);
});

test("a failed catalog leaves the picker usable on session folders", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_1" })], null) },
        new Error("no project list"),
    ]);
    assert.equal(ctrl.state.names, null);
    assert.equal(ctrl.state.paths, null);
    const options = ctrl.projects();
    assert.deepEqual(options[0].paths, ["/work/alpha"]);
    assert.equal(history.matchesProject(options[0], "/work/ALPHA"), true);
});

test("picker search is transient: session query, rows and the picked project are untouched", async function () {
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([
            session({ id: "ses_1", title: "Parser work" }),
            session({ id: "ses_2", title: "Other", projectID: "prj_b", location: { directory: "/work/beta" } }),
        ], null) },
        { ok: true, status: 200, json: [] },
    ]);
    ctrl.setProject("project:prj_b");
    ctrl.setQuery("parser");
    const options = ctrl.projects();
    const picked = options.filter(function (o) { return history.matchesProject(o, "BETA"); });
    assert.deepEqual(picked.map(function (o) { return o.value; }), ["project:prj_b"]);
    // Filtering the picker list changes nothing else: the session search, the pick and the rows stay.
    assert.equal(ctrl.state.query, "parser");
    assert.equal(ctrl.state.project, "project:prj_b");
    assert.deepEqual(ctrl.rows(), []);
    // All projects is the view's own first entry, never a model option.
    assert.equal(options.some(function (o) { return o.value === "all"; }), false);
});

// ---------------------------------------------------------------------------------------------
// Unarchive (restore)

// The documented restore write: the same session path the archive write uses, with archived false.
const RESTORED = { ok: true, status: 204, json: null };

test("restoring an archived row writes the documented PATCH and clears its archive state", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [RESTORED]);
    assert.equal(ctrl.rows()[0].archived, true);

    assert.equal(await ctrl.restore(ctrl.rows()[0]), true);
    assert.deepEqual(deps.writes(), [{
        kind: "write",
        path: "local:/api/session/ses_arch",
        body: { archived: false },
    }]);
    // The row stays listed, now active: the list is not reloaded to learn what the server just said.
    assert.equal(ctrl.rows().length, 1);
    assert.equal(ctrl.rows()[0].id, "ses_arch");
    assert.equal(ctrl.rows()[0].archived, false);
    assert.equal(ctrl.state.restoring, null);
    // Nothing was read again by the write; the existing pages stand.
    assert.equal(deps.fetches().length, 2);
});

test("a restore refuses rows that are already active, unknown, or malformed", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([
            session({ id: "ses_live" }),
            session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
        ], null) },
        { ok: true, status: 200, json: [] },
    ], [RESTORED]);
    const live = ctrl.state.items.find(function (r) { return r.id === "ses_live"; });
    assert.equal(await ctrl.restore(live), false);
    assert.equal(await ctrl.restore(null), false);
    assert.equal(await ctrl.restore({}), false);
    assert.equal(await ctrl.restore({ id: "" }), false);
    // An id this list does not hold is not written either: the press must act on a drawn row.
    assert.equal(await ctrl.restore({ id: "ses_gone", archived: true }), false);
    assert.deepEqual(deps.writes(), []);
    assert.equal(ctrl.state.restoring, null);
});

test("the session id is percent-encoded in the write path", async function () {
    const awkward = "ses/a b+c=d";
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: awkward, time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [RESTORED]);
    assert.equal(await ctrl.restore(ctrl.rows()[0]), true);
    assert.equal(deps.writes()[0].path, "local:/api/session/ses%2Fa%20b%2Bc%3Dd");
});

test("one restore at a time: a second press while the write runs is ignored", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([
            session({ id: "ses_a", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }),
            session({ id: "ses_b", time: { created: 1, updated: NOW - 3 * HOUR, archived: NOW - 2 * HOUR } }),
        ], null) },
        { ok: true, status: 200, json: [] },
    ], [pending]);
    const first = ctrl.restore(ctrl.rows()[0]);
    await settle();
    assert.equal(ctrl.state.restoring, "ses_a");
    // The rows still say archived while the write is in flight: no optimistic flip.
    assert.equal(ctrl.state.items.filter(function (r) { return r.archived; }).length, 2);
    assert.equal(await ctrl.restore(ctrl.rows()[1]), false);
    assert.equal(deps.writes().length, 1);

    release(RESTORED);
    assert.equal(await first, true);
    assert.equal(ctrl.state.restoring, null);
    assert.equal(ctrl.state.items.find(function (r) { return r.id === "ses_a"; }).archived, false);
    // The other row is untouched and can now be restored.
    assert.equal(ctrl.state.items.find(function (r) { return r.id === "ses_b"; }).archived, true);
});

test("a refused restore keeps the row archived and reports the failure with its status", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [{ ok: false, status: 500, json: null }]);
    assert.equal(await ctrl.restore(ctrl.rows()[0]), false);
    assert.equal(ctrl.state.items[0].archived, true);
    assert.equal(ctrl.state.restoring, null);
    const failed = deps.failures();
    assert.equal(failed.length, 1);
    assert.equal(failed[0].info.id, "ses_arch");
    assert.equal(failed[0].info.status, 500);
});

test("a restore is accepted only on the documented 204, not any other successful status", async function () {
    for (const answer of [
        { ok: true, status: 200, json: null },
        { ok: true, status: 202, json: {} },
        { ok: true, status: 204, json: null },
    ]) {
        const { deps, ctrl } = await opened([
            { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
            { ok: true, status: 200, json: [] },
        ], [answer]);
        const ok = await ctrl.restore(ctrl.rows()[0]);
        if (answer.status === 204) {
            assert.equal(ok, true, String(answer.status));
            assert.equal(ctrl.state.items[0].archived, false);
            assert.equal(deps.failures().length, 0);
        } else {
            assert.equal(ok, false, String(answer.status));
            assert.equal(ctrl.state.items[0].archived, true);
            assert.equal(deps.failures().length, 1);
        }
    }
});

test("a transport failure during a restore is a reported failure, not a throw", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [new Error("offline")]);
    assert.equal(await ctrl.restore(ctrl.rows()[0]), false);
    assert.equal(ctrl.state.items[0].archived, true);
    assert.equal(ctrl.state.restoring, null);
    assert.equal(deps.failures().length, 1);
    // No HTTP answer means no status to name: the message stays the generic one.
    assert.equal(deps.failures()[0].info.status, null);
});

test("a restore that lands after the dialog closed changes no state and reports nothing", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
        // The reopen's own two reads.
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [pending]);
    const write = ctrl.restore(ctrl.rows()[0]);
    await settle();
    ctrl.close();
    release(RESTORED);
    assert.equal(await write, false);
    // The closed dialog owes nothing: no rows rewritten, no toast raised after the fact.
    assert.equal(deps.failures().length, 0);
    assert.equal(ctrl.state.restoring, null);
    assert.equal(ctrl.state.phase, "idle");

    // A reopen reads the server again rather than trusting the stale in-memory row.
    await ctrl.open();
    await settle();
    assert.equal(ctrl.state.items[0].archived, true);
});

test("a restore that lands after a fresh reopen does not write into the new walk", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const { ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [pending]);
    const write = ctrl.restore(ctrl.rows()[0]);
    await settle();
    ctrl.close();
    await ctrl.open();
    await settle();
    release(RESTORED);
    assert.equal(await write, false);
    // The reopened list holds the server's own answer: the row is archived as it was read.
    assert.equal(ctrl.state.items[0].archived, true);
    assert.equal(ctrl.state.restoring, null);
});

// ---------------------------------------------------------------------------------------------
// Archive

const ARCHIVED_OK = { ok: true, status: 204, json: null };

test("archiving an active row writes the documented PATCH and sets its archive state", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [ARCHIVED_OK]);
    assert.equal(ctrl.rows()[0].archived, false);

    assert.equal(await ctrl.archive(ctrl.rows()[0]), true);
    assert.deepEqual(deps.writes(), [{
        kind: "write",
        path: "local:/api/session/ses_live",
        body: { archived: true },
    }]);
    // The row stays listed, now archived: the list is not reloaded for the server's answer.
    assert.equal(ctrl.rows().length, 1);
    assert.equal(ctrl.rows()[0].id, "ses_live");
    assert.equal(ctrl.rows()[0].archived, true);
    assert.equal(ctrl.state.restoring, null);
    assert.deepEqual(deps.archives().map(function (c) { return c.id; }), ["ses_live"]);
    assert.equal(deps.archiveFailures().length, 0);
    assert.equal(deps.fetches().length, 2);
});

test("archive refuses rows that are already archived, unknown, malformed or stale", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([
            session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } }),
            session({ id: "ses_arch", time: { created: 1, updated: NOW - 3 * HOUR, archived: NOW - 2 * HOUR } }),
        ], null) },
        { ok: true, status: 200, json: [] },
    ], [ARCHIVED_OK]);
    const live = ctrl.state.items.find(function (r) { return r.id === "ses_live"; });
    const archived = ctrl.state.items.find(function (r) { return r.id === "ses_arch"; });
    assert.equal(await ctrl.archive(archived), false);
    assert.equal(await ctrl.archive(null), false);
    assert.equal(await ctrl.archive({}), false);
    assert.equal(await ctrl.archive({ id: "" }), false);
    assert.equal(await ctrl.archive({ id: "ses_gone", archived: false }), false);
    // A row object from an older draw cannot write against state the list no longer holds.
    assert.equal(ctrl.handleEvent({ type: "session.archived", serverId: "local", data: { sessionID: "ses_live" } }), true);
    assert.equal(await ctrl.archive(live), false);
    assert.deepEqual(deps.writes(), []);
    assert.equal(ctrl.state.restoring, null);
});

test("the session id is percent-encoded in an archive write path", async function () {
    const awkward = "ses/a b+c=d";
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: awkward, time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [ARCHIVED_OK]);
    assert.equal(await ctrl.archive(ctrl.rows()[0]), true);
    assert.equal(deps.writes()[0].path, "local:/api/session/ses%2Fa%20b%2Bc%3Dd");
    assert.deepEqual(deps.writes()[0].body, { archived: true });
});

test("archive and restore share one busy mark: neither direction overlaps the other", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([
            session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } }),
            session({ id: "ses_arch", time: { created: 1, updated: NOW - 3 * HOUR, archived: NOW - 2 * HOUR } }),
        ], null) },
        { ok: true, status: 200, json: [] },
    ], [pending, RESTORED]);
    const first = ctrl.archive(ctrl.rows()[0]);
    await settle();
    assert.equal(ctrl.state.restoring, "ses_live");
    assert.equal(ctrl.state.items.find(function (r) { return r.id === "ses_live"; }).archived, false);
    assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
    assert.equal(await ctrl.restore(ctrl.state.items.find(function (r) { return r.id === "ses_arch"; })), false);
    assert.equal(deps.writes().length, 1);

    release(ARCHIVED_OK);
    assert.equal(await first, true);
    assert.equal(ctrl.state.restoring, null);
    assert.equal(ctrl.state.items.find(function (r) { return r.id === "ses_live"; }).archived, true);
    assert.equal(ctrl.state.items.find(function (r) { return r.id === "ses_arch"; }).archived, true);

    assert.equal(await ctrl.restore(ctrl.state.items.find(function (r) { return r.id === "ses_arch"; })), true);
    assert.equal(ctrl.state.items.find(function (r) { return r.id === "ses_arch"; }).archived, false);
    assert.equal(deps.writes().length, 2);
});

test("an archive is accepted only on 204 and reports a safe failure classification otherwise", async function () {
    const cases = [
        { answer: ARCHIVED_OK, ok: true, archived: true, code: null },
        { answer: { ok: true, status: 200, json: null }, ok: false, archived: false, code: "archiveInvalid" },
        { answer: { ok: true, status: 202, json: {} }, ok: false, archived: false, code: "archiveInvalid" },
        { answer: { ok: false, status: 400, json: null }, ok: false, archived: false, code: "archiveInvalid" },
        { answer: { ok: false, status: 422, json: null }, ok: false, archived: false, code: "archiveInvalid" },
        { answer: { ok: false, status: 403, json: null }, ok: false, archived: false, code: "accessDenied" },
        { answer: { ok: false, status: 500, json: null }, ok: false, archived: false, code: "archiveUnknown" },
    ];
    for (const c of cases) {
        const { deps, ctrl } = await opened([
            { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
            { ok: true, status: 200, json: [] },
        ], [c.answer]);
        assert.equal(await ctrl.archive(ctrl.rows()[0]), c.ok, String(c.answer.status));
        assert.equal(ctrl.state.items[0].archived, c.archived, String(c.answer.status));
        assert.equal(ctrl.state.restoring, null);
        assert.equal(deps.archives().length, c.ok ? 1 : 0);
        assert.equal(deps.archiveFailures().length, c.ok ? 0 : 1);
        if (!c.ok) {
            assert.equal(deps.archiveFailures()[0].info.code, c.code, String(c.answer.status));
        }
    }
});

test("a transport failure during an archive is a reported unknown failure, not a throw", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [new Error("offline")]);
    assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
    assert.equal(ctrl.rows()[0].archived, false);
    assert.equal(ctrl.state.restoring, null);
    assert.equal(deps.archiveFailures().length, 1);
    assert.equal(deps.archiveFailures()[0].info.code, "archiveUnknown");
    assert.equal(deps.archiveFailures()[0].info.status, null);
});

test("an archive 404/409 recheck tombstones missing targets and reconciles a reached or conflicting state", async function () {
    // 404 write and 404 readback: the target is gone and the row leaves the list.
    {
        const { deps, ctrl } = await opened([
            { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
            { ok: true, status: 200, json: [] },
            { ok: false, status: 404, json: null },
        ], [{ ok: false, status: 404, json: null }]);
        assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
        assert.deepEqual(ctrl.state.items, []);
        assert.equal(deps.archiveFailures().length, 1);
        assert.equal(deps.archiveFailures()[0].info.code, "archiveMissing");
        assert.equal(deps.archiveFailures()[0].info.status, 404);
        assert.equal(deps.archives().length, 0);
    }
    // 404 write and a malformed/wrong-id readback is an invalid answer, never success.
    {
        const { deps, ctrl } = await opened([
            { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
            { ok: true, status: 200, json: [] },
            { ok: true, status: 200, json: { data: session({ id: "ses_wrong" }) } },
        ], [{ ok: false, status: 404, json: null }]);
        assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
        assert.equal(ctrl.state.items[0].archived, false);
        assert.equal(deps.archiveFailures().length, 1);
        assert.equal(deps.archiveFailures()[0].info.code, "archiveInvalid");
    }
    // 409 write with a readback that still says active is an unresolved conflict; Retry stays open.
    {
        const { deps, ctrl } = await opened([
            { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
            { ok: true, status: 200, json: [] },
            { ok: true, status: 200, json: { data: session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } }) } },
        ], [{ ok: false, status: 409, json: null }]);
        assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
        assert.equal(ctrl.state.items[0].archived, false);
        assert.equal(deps.archiveFailures().length, 1);
        assert.equal(deps.archiveFailures()[0].info.code, "archiveUnknown");
        assert.equal(deps.archiveFailures()[0].info.status, 409);
    }
    // 409 write with a readback already at archived confirms the archive once, without a second PATCH.
    {
        const { deps, ctrl } = await opened([
            { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
            { ok: true, status: 200, json: [] },
            { ok: true, status: 200, json: { data: session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }) } },
        ], [{ ok: false, status: 409, json: null }]);
        assert.equal(await ctrl.archive(ctrl.rows()[0]), true);
        assert.equal(ctrl.state.items[0].archived, true);
        assert.equal(ctrl.state.restoring, null);
        assert.deepEqual(deps.archives().map(function (c) { return c.id; }), ["ses_live"]);
        assert.equal(deps.archiveFailures().length, 0);
        assert.equal(deps.fetches().length, 3);
    }
});

test("archive retry reads the exact local target and never rewrites a lost success", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: { data: session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } }) } },
    ], [new Error("timeout")]);
    assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
    assert.equal(ctrl.rows()[0].archived, false);
    assert.equal(deps.archiveFailures().length, 1);
    const info = deps.archiveFailures()[0].info;
    assert.equal(info.code, "archiveUnknown");

    assert.equal(await ctrl.retryArchive(info), true);
    // The retry re-read the exact target, saw it already archived, and did not PATCH again.
    assert.equal(deps.writes().length, 1);
    assert.equal(deps.fetches().length, 3);
    assert.equal(deps.fetches()[2].path, "local:/api/session/ses_live");
    assert.equal(ctrl.rows()[0].archived, true);
    assert.deepEqual(deps.archives().map(function (c) { return c.id; }), ["ses_live"]);
    assert.equal(ctrl.state.restoring, null);
});

test("archive retry rewrites only while the exact target is still active", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: { data: session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } }) } },
    ], [new Error("timeout"), ARCHIVED_OK]);
    assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
    const info = deps.archiveFailures()[0].info;
    assert.equal(info.code, "archiveUnknown");

    assert.equal(await ctrl.retryArchive(info), true);
    assert.equal(deps.fetches().length, 3);
    assert.equal(deps.writes().length, 2);
    assert.deepEqual(deps.writes()[1].body, { archived: true });
    assert.equal(ctrl.rows()[0].archived, true);
    assert.equal(deps.archives().length, 1);
});

test("an archive retry is inert after a newer lifecycle event, close or reopen", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [{ ok: false, status: 500, json: null }]);
    assert.equal(await ctrl.archive(ctrl.rows()[0]), false);
    assert.equal(deps.archiveFailures().length, 1);
    const info = deps.archiveFailures()[0].info;
    const before = deps.fetches().length;

    ctrl.handleEvent({ type: "session.unarchived", serverId: "local", data: { sessionID: "ses_live" } });
    assert.equal(await ctrl.retryArchive(info), false);
    assert.equal(deps.fetches().length, before);
    assert.equal(deps.writes().length, 1);

    ctrl.close();
    assert.equal(await ctrl.retryArchive(info), false);
    assert.equal(deps.fetches().length, before);
    assert.equal(deps.writes().length, 1);
    assert.equal(ctrl.state.restoring, null);
});

test("an archive that lands after close or reopen changes no state and reports nothing", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [pending]);
    const write = ctrl.archive(ctrl.rows()[0]);
    await settle();
    ctrl.close();
    await ctrl.open();
    await settle();
    release(ARCHIVED_OK);
    assert.equal(await write, false);
    assert.equal(deps.archives().length, 0);
    assert.equal(deps.archiveFailures().length, 0);
    assert.equal(ctrl.state.restoring, null);
    // The reopened list holds the server's own active state, untouched by the old answer.
    assert.equal(ctrl.state.items[0].archived, false);
});

test("a newer unarchive event wins over a late archive completion", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_live", time: { created: 1, updated: NOW - 2 * HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [pending]);
    const write = ctrl.archive(ctrl.rows()[0]);
    await settle();
    assert.equal(ctrl.state.restoring, "ses_live");
    ctrl.handleEvent({ type: "session.unarchived", serverId: "local", data: { sessionID: "ses_live" } });
    release(ARCHIVED_OK);
    assert.equal(await write, true);
    assert.equal(ctrl.state.items[0].archived, false, "the newer unarchive is not reversed");
    assert.equal(deps.archives().length, 0);
    assert.equal(ctrl.state.restoring, null);
});

// ---------------------------------------------------------------------------------------------
// Project picker ranking

// The picker's own options, as the real dialog builds them: the project's own entry plus the
// subfolders that are only known by path. Alphabetical order alone would put every subfolder above
// the project whose name the user typed.
function petvetora() {
    return [
        { value: "dir:/p/PetVetora/contact-sheets", label: "contact-sheets", paths: ["/p/PetVetora/contact-sheets"] },
        { value: "dir:/p/PetVetora/latest", label: "latest", paths: ["/p/PetVetora/latest"] },
        { value: "dir:/p/PetVetora/out", label: "out", paths: ["/p/PetVetora/out"] },
        { value: "project:prj_pet", label: "PetVetora", paths: ["/p/PetVetora"] },
        { value: "dir:/p/PetVetora/related-names", label: "related-names", paths: ["/p/PetVetora/related-names"] },
        { value: "dir:/p/PetVetora/shots", label: "shots", paths: ["/p/PetVetora/shots"] },
        { value: "project:prj_alpha", label: "Alpha app", paths: ["/p/alpha"] },
    ];
}

test("the picker ranks the exact label ahead of partial labels, and both ahead of path matches", function () {
    const options = petvetora();
    const ranked = history.matchingProjects(options, "petvetora");
    assert.deepEqual(ranked.map(function (o) { return o.value; }), [
        "project:prj_pet",
        "dir:/p/PetVetora/contact-sheets",
        "dir:/p/PetVetora/latest",
        "dir:/p/PetVetora/out",
        "dir:/p/PetVetora/related-names",
        "dir:/p/PetVetora/shots",
    ]);
    // The unmatched project is still filtered out, exactly as before.
    assert.equal(ranked.some(function (o) { return o.value === "project:prj_alpha"; }), false);
});

test("a partial label match still comes before anything matched only by its folder", function () {
    // The third option's label never contains the query words: only its folder does.
    const options = [
        { value: "dir:/work/pet-vetora", label: "archive", paths: ["/work/pet-vetora"] },
        { value: "project:prj_pet", label: "PetVetora", paths: ["/p/PetVetora"] },
        { value: "project:prj_notes", label: "PetVetora notes", paths: ["/p/notes"] },
        { value: "project:prj_alpha", label: "Alpha app", paths: ["/p/alpha"] },
    ];
    assert.deepEqual(
        history.matchingProjects(options, "pet").map(function (o) { return o.value; }),
        ["project:prj_pet", "project:prj_notes", "dir:/work/pet-vetora"],
    );
    // A folder-only match is still found: folder search is preserved, only demoted.
    assert.deepEqual(
        history.matchingProjects(options, "pet-v").map(function (o) { return o.value; }),
        ["dir:/work/pet-vetora"],
    );
});

test("ranking is stable and idempotent: the same query always reads the same, and an empty one keeps order", function () {
    const options = petvetora();
    const once = history.matchingProjects(options, "  PETVETORA  ").map(function (o) { return o.value; });
    const twice = history.matchingProjects(options, "petvetora").map(function (o) { return o.value; });
    const thrice = history.matchingProjects(history.matchingProjects(options, "petvetora"), "petvetora").map(function (o) { return o.value; });
    assert.deepEqual(once, twice);
    assert.deepEqual(thrice, once);
    // Within a tier the menu still reads alphabetically.
    assert.deepEqual(
        history.matchingProjects(options, "petvetora").filter(function (o) { return o.label.indexOf("PetVetora") !== 0; })
            .map(function (o) { return o.label; }),
        ["contact-sheets", "latest", "out", "related-names", "shots"],
    );
    // No query is the whole list in the caller's order: the menu is unchanged when nothing narrows.
    assert.deepEqual(
        history.matchingProjects(options, "").map(function (o) { return o.value; }),
        options.map(function (o) { return o.value; }),
    );
    assert.deepEqual(history.matchingProjects(options, "zzz"), []);
});

test("a toast's Retry after the dialog closed writes nothing", async function () {
    const { deps, ctrl } = await opened([
        { ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) },
        { ok: true, status: 200, json: [] },
    ], [{ ok: false, status: 503, json: null }]);
    const row = ctrl.rows()[0];
    assert.equal(await ctrl.restore(row), false);
    assert.equal(deps.failures().length, 1);

    // The toast outlives the dialog; its Retry still holds the failed id. The rows are still in
    // state.items after a close, so the guard cannot be "no row": it must be "no open list".
    ctrl.close();
    assert.equal(deps.writes().length, 1);
    assert.equal(await ctrl.restore({ id: "ses_arch" }), false);
    assert.equal(deps.writes().length, 1);
    assert.equal(deps.failures().length, 1);
    assert.equal(ctrl.state.restoring, null);
});

test("a restore is refused while a fresh walk is still loading", async function () {
    let release;
    const pending = new Promise(function (resolve) { release = resolve; });
    const deps = fakeDeps([pending, { ok: true, status: 200, json: [] }]);
    const ctrl = history.createController(deps);
    const loading = ctrl.open();
    await settle();
    assert.equal(ctrl.state.phase, "loading");
    assert.equal(await ctrl.restore({ id: "ses_arch" }), false);
    assert.equal(deps.writes().length, 0);
    release({ ok: true, status: 200, json: page([session({ id: "ses_arch", time: { created: 1, updated: NOW - 2 * HOUR, archived: NOW - HOUR } })], null) });
    await loading;
    await settle();
    assert.equal(ctrl.state.phase, "ready");
});

test("the exact label beats a longer label that merely contains every query word", function () {
    // "A PetVetora mirror" contains all of "petvetora" and sorts alphabetically first; the exact
    // name must still lead it.
    const options = [
        { value: "project:prj_mirror", label: "A PetVetora mirror", paths: ["/p/mirror"] },
        { value: "project:prj_pet", label: "PetVetora", paths: ["/p/PetVetora"] },
        { value: "dir:/p/PetVetora/out", label: "out", paths: ["/p/PetVetora/out"] },
    ];
    assert.deepEqual(
        history.matchingProjects(options, "petvetora").map(function (o) { return o.value; }),
        ["project:prj_pet", "project:prj_mirror", "dir:/p/PetVetora/out"],
    );
    // Case and surrounding space are the same query: the exact name still leads.
    for (const query of ["  PetVetora  ", "PETVETORA", "pEtVeToRa"]) {
        assert.equal(history.matchingProjects(options, query)[0].value, "project:prj_pet", query);
    }
    // A prefix is not an exact name: both are label matches, and the alphabet decides within them.
    const prefixed = [
        { value: "project:prj_pet", label: "PetVetora", paths: [] },
        { value: "project:prj_a", label: "PetVetora app", paths: [] },
    ];
    assert.deepEqual(
        history.matchingProjects(prefixed, "petvetora").map(function (o) { return o.value; }),
        ["project:prj_pet", "project:prj_a"],
    );
});

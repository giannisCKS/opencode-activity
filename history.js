// Session history: the top-level sessions the app's own server holds, archived or not, across all
// projects, newest first, behind the model's filters (project, time span, archive state, search).
//
// The read is the app's own server only (`local:`), for root sessions (`parentID=null`) and
// deliberately without `archived`, `project` or `directory`, so one walk lists both archive states
// and every project; the cursor carries those filters on later pages. A child session returned
// anyway is omitted at the page boundary, before any row, count, project option or search sees it.
// `time.archived` is the only archive signal (a numeric timestamp when present), and
// `time.updated` is the age every label and span uses.
//
// Status is a view filter, never a read parameter: the walk always lists both archive states, so
// Active and Archived narrow the pages already loaded and switching between them costs no request.
//
// While the dialog is open the local server's exact lifecycle events update held rows,
// tombstones, and unknown roots (one bounded readback each). An explicit refresh re-walks from the
// first page in a fresh cursor chain while keeping the loaded page depth, the filters and the
// earlier rows if a page fails. Events carry a revision and reads carry a request attempt, so an
// older page or readback cannot reverse a newer event, resurrect a tombstone, or write into a
// reopened dialog.
//
// The two writes are archive and restore: a confirmed non-archived row's own button sends
// `PATCH /api/session/<id>` with `{ archived: true }`, and an archived row's sends
// `{ archived: false }`, the same path and answer the installed plugin's archive uses (HTTP 204).
// A 204 sets that row's archive state in place, so the list, its counts and the status filter
// follow immediately without a re-read; any other answer leaves the row as it was and reports a
// safe failure. One write at a time, and a write that lands after the window closed or reopened
// writes nothing.
//
// The model below takes plain JSON and returns plain rows. The controller takes every window service
// as an injected function, so it runs under Node with synthetic fixtures and no Rune host.

// Sessions per page: the same size on every page of one walk, as the cursor carries the filters.
const PAGE = 100;
// The durations the picker offers, in days (0 is all time). A fixed list: the control offers only
// these, and a stored or typed value outside it changes nothing.
const DAY_PRESETS = ["1", "7", "30", "90", "365", "0"];
// The archive states the status picker offers. A fixed list like the spans: "all" keeps the read
// as it always was (both states), and a value outside the list changes nothing.
const STATUS_PRESETS = ["all", "active", "archived"];
// The exact local lifecycle events the open dialog listens for. OnEvent matches prefixes, so the
// event's own type is checked exactly before its payload is trusted.
const SESSION_EVENTS = ["session.archived", "session.unarchived", "session.deleted", "session.created", "session.renamed"];
const MAX_HYDRATE_CONCURRENT = 4;
const MAX_HYDRATE_QUEUE = 128;
const DAY_MS = 86400000;

function isObject(v) {
    return v != null && typeof v === "object" && !Array.isArray(v);
}

function str(v) {
    return typeof v === "string" && v !== "" ? v : undefined;
}

function num(v) {
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

// A folder's last part, for a project label when the app's project list has no name.
function folder(directory) {
    if (typeof directory !== "string" || directory === "") {
        return undefined;
    }
    const parts = directory.split(/[/\\]+/).filter(function (p) {
        return p !== "";
    });
    return parts.length > 0 ? parts[parts.length - 1] : directory;
}

// A page's path. The cursor is opaque, carries the page's own filters and order, and goes encoded.
// The first page asks for root sessions only (the server's `parentID=null`); later pages inherit
// that filter from the cursor, so it is not repeated.
function path(cursor, limit) {
    const size = typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? limit : PAGE;
    let out = "/api/session?order=desc&limit=" + size;
    const at = str(cursor);
    if (at != null) {
        out += "&cursor=" + encodeURIComponent(at);
    } else {
        out += "&parentID=null";
    }
    return out;
}

// One session's own path, for the one write or a bounded readback: the id goes encoded, as the
// installed plugin encodes the session it archives.
function sessionPath(id) {
    return "/api/session/" + encodeURIComponent(id);
}

// A write's HTTP status when it is a real one, else null: a failure message may name a status,
// never a raw exception. (The view's own `statusOf` names a row's archive state; this one never
// leaves the controller.)
function httpStatus(v) {
    return typeof v === "number" && Number.isInteger(v) && v >= 100 && v <= 599 ? v : null;
}

// A thrown capability or authorization error is classified without ever keeping or showing its
// text: the caller only reports the catalog's own message.
function isDeniedError(err) {
    const text = err != null && typeof err.message === "string" ? err.message.toLowerCase() : "";
    return /capability|server-write|permission|denied|forbidden|unauthor|not allowed|\b401\b|\b403\b/.test(text);
}

// One session as a row. `null` when it cannot be listed: no id, a non-object time, or no finite
// updated time to sort and age by. Archived comes only from a finite numeric `time.archived`: null
// or omitted is active, and any other provided value is refused rather than guessed. parentID is
// optional: absent, null, empty or the schema's encoded "null" is a top-level session; anything
// else is a child, which the page boundary omits.
function rowOf(session) {
    if (!isObject(session)) {
        return null;
    }
    const id = str(session.id);
    if (id == null) {
        return null;
    }
    const time = isObject(session.time) ? session.time : null;
    if (time == null) {
        return null;
    }
    const updated = num(time.updated);
    if (updated == null) {
        return null;
    }
    let archived = false;
    if (time.archived !== undefined && time.archived !== null) {
        if (num(time.archived) == null) {
            return null;
        }
        archived = true;
    }
    const location = isObject(session.location) ? session.location : {};
    const parent = str(session.parentID);
    return {
        id: id,
        title: typeof session.title === "string" ? session.title : "",
        projectID: str(session.projectID),
        directory: str(location.directory),
        parentID: parent === "null" ? undefined : parent,
        updated: updated,
        created: num(time.created),
        archived: archived,
    };
}

// A page, or a refusal. The documented response is `{ data, cursor }`: data is the session array and
// cursor is an object whose `next` is omitted or null at the end, or an opaque non-empty string. A
// payload outside that shape, or a page with one malformed record, is refused whole: an unreadable
// answer is never reported as a shorter, complete list. A well-formed child session is not an error
// but is omitted, at this single ingestion point, so nothing downstream (rows, counts, project
// options, search) ever sees one; the cursor still advances.
function parsePage(json) {
    if (!isObject(json) || !Array.isArray(json.data) || !isObject(json.cursor)) {
        return { ok: false, rows: [], next: null };
    }
    const rows = [];
    for (const raw of json.data) {
        const row = rowOf(raw);
        if (row == null) {
            return { ok: false, rows: [], next: null };
        }
        if (row.parentID != null) {
            continue;
        }
        rows.push(row);
    }
    let next = null;
    if (json.cursor.next !== undefined && json.cursor.next !== null) {
        if (typeof json.cursor.next !== "string" || json.cursor.next === "") {
            return { ok: false, rows: [], next: null };
        }
        // The cursor is echoed as a query value, so it must be encodable: an unpaired UTF-16
        // surrogate is not. Checked, not normalized: a well-formed string stays opaque and as-is.
        try {
            encodeURIComponent(json.cursor.next);
        } catch (_err) {
            return { ok: false, rows: [], next: null };
        }
        next = json.cursor.next;
    }
    return { ok: true, rows: rows, next: next };
}

// One session readback, or null. The v2.6.7 GET /api/session/{sessionID} schema requires
// `{ data: Session.Info }` (the local lookup in init.js reads `json.data` too), so a bare record
// is not an answer; the id must also match the target exactly.
function parseSession(json, expectedId) {
    if (!isObject(json) || !isObject(json.data)) {
        return null;
    }
    const row = rowOf(json.data);
    if (row == null || row.id !== expectedId) {
        return null;
    }
    return row;
}

// A row's project key: its project id, else its folder. Two rows in one folder group together.
function projectKey(row) {
    if (row.projectID != null) {
        return "project:" + row.projectID;
    }
    if (row.directory != null) {
        return "dir:" + row.directory;
    }
    return "none";
}

// A row's label for the project: the app's project name when it has one, else the folder's last part.
function labelOf(row, names) {
    if (row.projectID != null && names != null && str(names[row.projectID])) {
        return names[row.projectID];
    }
    const own = folder(row.directory);
    if (own != null) {
        return own;
    }
    return row.projectID != null ? row.projectID : "";
}

// The project options for the filter, one per project in the list or named by the app, each labelled
// and sorted so the menu reads the same every time. The first option (All projects) is the view's.
// `paths` is the picker's search surface: canonical catalog folders plus the root sessions'
// directories, deduped and sorted.
function projects(state) {
    const names = state && state.names != null && typeof state.names === "object" ? state.names : {};
    const known = state && state.paths != null && typeof state.paths === "object" ? state.paths : {};
    const seen = Object.create(null);
    const out = [];
    function add(key, label, id, path) {
        if (key === "none") {
            return;
        }
        let option = seen[key];
        if (option == null) {
            option = seen[key] = { value: key, label: label !== "" ? label : id || key, paths: [] };
            out.push(option);
        }
        if (typeof path === "string" && path !== "" && option.paths.indexOf(path) === -1) {
            option.paths.push(path);
        }
    }
    for (const row of (state && Array.isArray(state.items) ? state.items : [])) {
        add(projectKey(row), labelOf(row, names), row.projectID, row.directory);
    }
    // The catalog's own projects: names is the complete id set (paths keys are a subset), and an
    // id with neither a name nor a folder is not a project option - the prior membership rule.
    for (const id of Object.keys(names)) {
        const paths = Array.isArray(known[id]) ? known[id] : [];
        const label = str(names[id]) || folder(paths[0]);
        if (label == null) {
            continue;
        }
        for (const path of (paths.length > 0 ? paths : [null])) {
            add("project:" + id, label, id, path);
        }
    }
    for (const option of out) {
        option.paths.sort();
    }
    out.sort(function (a, b) {
        const la = a.label.toLowerCase();
        const lb = b.label.toLowerCase();
        if (la !== lb) {
            return la < lb ? -1 : 1;
        }
        return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
    });
    return out;
}

// Whether a project option matches the picker's query: trimmed, case-insensitive, every word
// across the label and every known folder. An empty query matches everything.
function matchesProject(option, query) {
    if (option == null || typeof option !== "object") {
        return false;
    }
    const text = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (text === "") {
        return true;
    }
    const label = typeof option.label === "string" ? option.label : "";
    const paths = Array.isArray(option.paths) ? option.paths : [];
    const hay = [label].concat(paths).join("\n").toLowerCase();
    for (const word of text.split(/\s+/)) {
        if (word !== "" && hay.indexOf(word) === -1) {
            return false;
        }
    }
    return true;
}

// How well an option matches, for the picker's order: 0 when its whole label is the query, 1 when
// every query word appears in its label, 2 when only its folders carry them. The typed project's
// own name leads even a longer label that contains it ("A PetVetora mirror"), and a folder that
// merely contains the name is still listed under both, so folder search keeps working.
function projectRank(option, query) {
    const text = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (text === "") {
        return 0;
    }
    const label = (typeof option.label === "string" ? option.label : "").trim().toLowerCase();
    if (label === text) {
        return 0;
    }
    for (const word of text.split(/\s+/)) {
        if (word !== "" && label.indexOf(word) === -1) {
            return 2;
        }
    }
    return 1;
}

// The picker's matches for a query, in the order they read: the best-matching label first (the
// alphabet's own order within a rank, so each tier is stable), then anything found only by its
// folder. Only what matches at all is returned; no query returns the options as they came.
function matchingProjects(options, query) {
    const list = Array.isArray(options) ? options : [];
    const text = typeof query === "string" ? query.trim() : "";
    if (text === "") {
        return list.slice();
    }
    const ranked = [];
    for (let i = 0; i < list.length; i++) {
        const option = list[i];
        if (matchesProject(option, text)) {
            ranked.push({ option: option, rank: projectRank(option, text), index: i });
        }
    }
    ranked.sort(function (a, b) {
        if (a.rank !== b.rank) {
            return a.rank - b.rank;
        }
        const la = String(a.option.label || "").toLowerCase();
        const lb = String(b.option.label || "").toLowerCase();
        if (la !== lb) {
            return la < lb ? -1 : 1;
        }
        // Equal labels keep the caller's own order, so the same query always reads the same.
        return a.index - b.index;
    });
    return ranked.map(function (entry) {
        return entry.option;
    });
}

// Whether a row's archive state matches the status filter. Archived is a row's own finite
// `time.archived`; anything else is active.
function matchesStatus(row, status) {
    if (status !== "active" && status !== "archived") {
        return true;
    }
    return (row.archived ? "archived" : "active") === status;
}

// Whether `row` matches the state's filters: status, project, span (on updated, inclusive) and every
// search word across title, project label and folder.
function matches(row, state, names) {
    if (!matchesStatus(row, state.status)) {
        return false;
    }
    const project = state.project != null ? state.project : "all";
    if (project !== "all" && projectKey(row) !== project) {
        return false;
    }
    const days = typeof state.days === "number" ? state.days : 0;
    if (days > 0) {
        const cutoff = state.now - days * DAY_MS;
        if (!(row.updated >= cutoff)) {
            return false;
        }
    }
    const query = typeof state.query === "string" ? state.query.trim().toLowerCase() : "";
    if (query === "") {
        return true;
    }
    const hay = (row.title + " " + labelOf(row, names) + " " + (row.directory || "") + " " + (row.projectID || "")).toLowerCase();
    for (const word of query.split(/\s+/)) {
        if (word !== "" && hay.indexOf(word) === -1) {
            return false;
        }
    }
    return true;
}

// The rows that show, newest first. Both archive states are always kept; the status filter narrows
// them here, and child sessions were already omitted at the page boundary.
function visible(state) {
    if (state == null || !Array.isArray(state.items)) {
        return [];
    }
    const names = state.names != null && typeof state.names === "object" ? state.names : {};
    const out = [];
    for (const row of state.items) {
        if (row != null && matches(row, state, names)) {
            out.push(row);
        }
    }
    out.sort(function (a, b) {
        if (a.updated !== b.updated) {
            return a.updated > b.updated ? -1 : 1;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return out;
}

// The app's project catalog, best effort: a failed or odd read leaves `null`. `names` is the
// existing id -> label map; `folders` is id -> every canonical path it reports, for the picker's
// search. One pass, so a project with no loaded session is still known by its folder.
function projectCatalog(json) {
    const list = Array.isArray(json) ? json : isObject(json) && Array.isArray(json.data) ? json.data : null;
    if (list == null) {
        return null;
    }
    const names = Object.create(null);
    const folders = Object.create(null);
    for (const raw of list) {
        if (!isObject(raw)) {
            continue;
        }
        const id = str(raw.id);
        if (id == null) {
            continue;
        }
        const canonical = str(raw.canonical);
        names[id] = str(raw.name) || folder(canonical) || "";
        if (canonical != null) {
            const known = folders[id] || (folders[id] = []);
            if (known.indexOf(canonical) === -1) {
                known.push(canonical);
            }
        }
    }
    return { names: names, folders: folders };
}

// The project names, best effort: a failed or odd read leaves `null`, and folders label the list.
function namesOf(json) {
    const catalog = projectCatalog(json);
    return catalog == null ? null : catalog.names;
}

function createController(deps) {
    const state = {
        phase: "idle",
        failed: null,
        items: [],
        next: null,
        complete: false,
        limited: false,
        names: null,
        paths: null,
        now: typeof deps.now === "function" ? deps.now() : Date.now(),
        project: "all",
        days: 0,
        status: "all",
        query: "",
        // The session whose archive or restore write (or readback reconciliation) runs, by id,
        // or null. Both directions share this one busy mark.
        restoring: null,
        // Explicit refresh and pagination-confidence flags for the view.
        refreshing: false,
        stale: false,
        // Pages successfully loaded in the current walk; refresh re-reads at least this depth.
        pages: 0,
    };
    // Every open and close moves the generation; a read carries the one it began under and writes
    // nothing if it changed, so a late answer cannot land in a reopened window.
    let generation = 0;
    let reading = false;
    // A reconnect during pagination or a refresh asks for one reconciliation after the in-flight
    // read settles. It is scoped to the generation that queued it: close, reopen or retry clears it.
    let reconcilePending = false;
    let reconcileGen = 0;
    // Every cursor this walk has already returned. A repeat means the walk would loop.
    const walk = Object.create(null);
    // Row lookup and event/revision bookkeeping. The meta map holds only authoritative event
    // fields and tombstones; a tombstone lives for this dialog generation and wins over stale reads.
    let byId = Object.create(null);
    let meta = Object.create(null);
    let attemptById = Object.create(null);
    let attemptSeq = 0;
    let eventSeq = 0;
    let restoreAttempt = 0;
    // Per-target write bookkeeping shared by archive and restore: the latest attempt that targeted
    // an id, and whether it ended with an uncertain outcome needing an exact readback first.
    let latestAttempt = Object.create(null);
    let ambiguous = Object.create(null);
    // Bounded readbacks for unknown roots named by events.
    let pendingHydrate = Object.create(null);
    let hydrateQueue = [];
    let hydrating = Object.create(null);
    let hydrateActive = 0;
    let flushScheduled = false;
    const defer = typeof deps.defer === "function"
        ? deps.defer
        : function (fn) {
            Promise.resolve().then(fn);
        };

    function redraw() {
        if (typeof deps.onRedraw === "function") {
            deps.onRedraw();
        }
    }

    // Coalesce an event burst (or a readback burst) into one redraw and one hydrate pump.
    function scheduleFlush() {
        if (flushScheduled) {
            return;
        }
        flushScheduled = true;
        const gen = generation;
        defer(function () {
            if (gen !== generation) {
                return;
            }
            flushScheduled = false;
            pumpHydrate(gen);
            redraw();
        });
    }

    async function getJSON(pathname) {
        if (typeof deps.fetch !== "function") {
            return { ok: false, json: null, status: 0 };
        }
        let res;
        try {
            res = await deps.fetch("local:" + pathname);
        } catch (_err) {
            return { ok: false, json: null, status: 0 };
        }
        if (res == null || res.ok !== true) {
            return { ok: false, json: null, status: res != null ? res.status : 0 };
        }
        return { ok: true, json: res.json, status: res.status };
    }

    function metaOf(id) {
        let entry = meta[id];
        if (entry == null) {
            entry = meta[id] = Object.create(null);
        }
        return entry;
    }

    function isTombstoned(id) {
        const entry = meta[id];
        return entry != null && entry.deleted != null;
    }

    function tombstone(id, rev) {
        const entry = metaOf(id);
        entry.deleted = rev != null ? rev : ++eventSeq;
        delete byId[id];
        for (let i = state.items.length - 1; i >= 0; i--) {
            if (state.items[i].id === id) {
                state.items.splice(i, 1);
            }
        }
    }

    // Apply newer authoritative event fields on top of a freshly read row. A tombstone always wins.
    function withMeta(row, readStartRev) {
        const entry = meta[row.id];
        if (entry != null) {
            if (entry.deleted != null) {
                return null;
            }
            if (entry.archived != null && entry.archived.rev > readStartRev) {
                row.archived = entry.archived.value;
            }
            if (entry.title != null && entry.title.rev > readStartRev) {
                row.title = entry.title.value;
            }
        }
        return row;
    }

    // Merge fetched root rows into the held list, deduplicating by id. A later request attempt for
    // the same row fills the server fields; an older attempt cannot overwrite them. Events newer
    // than the read's start revision are applied on top either way.
    function mergeFetched(rows, info) {
        for (const raw of rows) {
            const id = raw.id;
            if (isTombstoned(id)) {
                continue;
            }
            const incoming = Object.assign({}, raw);
            const merged = withMeta(incoming, info.readStartRev);
            if (merged == null) {
                continue;
            }
            const existing = byId[id];
            if (existing != null) {
                const existingAttempt = attemptById[id] || 0;
                if (info.attempt < existingAttempt) {
                    continue;
                }
                existing.title = merged.title;
                existing.projectID = merged.projectID;
                existing.directory = merged.directory;
                existing.parentID = merged.parentID;
                existing.updated = merged.updated;
                existing.created = merged.created;
                existing.archived = merged.archived;
                attemptById[id] = info.attempt;
            } else {
                byId[id] = merged;
                attemptById[id] = info.attempt;
                state.items.push(merged);
            }
        }
    }

    function clearHydrate() {
        pendingHydrate = Object.create(null);
        hydrateQueue = [];
        hydrating = Object.create(null);
        hydrateActive = 0;
    }

    function clearReconcile() {
        reconcilePending = false;
        reconcileGen = 0;
    }

    // Run the one queued reconciliation only when the read that blocked it has settled in the same
    // generation. A failed initial walk takes the existing retry path through refresh; consuming
    // the queue before starting keeps a burst, a failed refresh or a second failed walk from
    // looping, while a newer reconnect during that walk queues a fresh single reconciliation.
    function pumpReconcile(gen) {
        if (!reconcilePending || reconcileGen !== gen || gen !== generation) {
            return false;
        }
        if (reading || state.refreshing || (state.phase !== "ready" && state.phase !== "error")) {
            return false;
        }
        clearReconcile();
        refresh();
        return true;
    }

    function resetLive() {
        byId = Object.create(null);
        meta = Object.create(null);
        attemptById = Object.create(null);
        attemptSeq = 0;
        eventSeq = 0;
        restoreAttempt = 0;
        latestAttempt = Object.create(null);
        ambiguous = Object.create(null);
        clearHydrate();
        flushScheduled = false;
        state.stale = false;
        state.refreshing = false;
        state.pages = 0;
    }

    function queueHydrate(id) {
        if (pendingHydrate[id] || hydrating[id] || byId[id] != null || isTombstoned(id)) {
            return;
        }
        if (hydrateQueue.length >= MAX_HYDRATE_QUEUE) {
            // Keep event fan-out bounded; the list is marked stale instead of reading without end.
            state.stale = true;
            return;
        }
        pendingHydrate[id] = true;
        hydrateQueue.push(id);
    }

    async function hydrateOne(id, gen) {
        const attempt = ++attemptSeq;
        if (typeof deps.fetch !== "function") {
            return;
        }
        const res = await getJSON(sessionPath(id));
        if (gen !== generation || isTombstoned(id)) {
            return;
        }
        if (!res.ok) {
            if (httpStatus(res.status) === 404) {
                tombstone(id, ++eventSeq);
                scheduleFlush();
            }
            return;
        }
        const row = parseSession(res.json, id);
        if (row == null || row.parentID != null) {
            return;
        }
        // The readback was prompted by an event already applied to meta: the event's own fields
        // stay authoritative over a snapshot that may predate it.
        mergeFetched([row], { readStartRev: -1, attempt: attempt });
        scheduleFlush();
    }

    function pumpHydrate(gen) {
        if (gen !== generation) {
            return;
        }
        while (hydrateActive < MAX_HYDRATE_CONCURRENT && hydrateQueue.length > 0) {
            const id = hydrateQueue.shift();
            if (!pendingHydrate[id]) {
                continue;
            }
            delete pendingHydrate[id];
            if (isTombstoned(id) || byId[id] != null || hydrating[id]) {
                continue;
            }
            hydrating[id] = true;
            hydrateActive += 1;
            hydrateOne(id, gen).then(function () {
                if (gen !== generation) {
                    return;
                }
                hydrateActive -= 1;
                delete hydrating[id];
                pumpHydrate(gen);
            }, function () {
                if (gen !== generation) {
                    return;
                }
                hydrateActive -= 1;
                delete hydrating[id];
                pumpHydrate(gen);
            });
        }
    }

    // The project labels and their folders, read once per open after the list: an answer the app
    // cannot give only removes names, never the list.
    async function readNames(gen) {
        const res = await getJSON("/api/project?archived=true");
        if (gen !== generation) {
            return;
        }
        const catalog = res.ok ? projectCatalog(res.json) : null;
        state.names = catalog == null ? null : catalog.names;
        state.paths = catalog == null ? null : catalog.folders;
    }

    // Refresh keeps the existing labels when the catalog read fails; only a valid answer replaces
    // them, so a partial refresh never discards a usable picker.
    async function readNamesPreserve(gen) {
        const res = await getJSON("/api/project?archived=true");
        if (gen !== generation) {
            return;
        }
        if (!res.ok) {
            return;
        }
        const catalog = projectCatalog(res.json);
        if (catalog == null) {
            return;
        }
        state.names = catalog.names;
        state.paths = catalog.folders;
    }

    // The first page of a fresh walk: clears the list and the walk markers under a new generation.
    async function load(gen, keepLive) {
        state.phase = "loading";
        state.failed = null;
        state.restoring = null;
        state.items = [];
        byId = Object.create(null);
        state.next = null;
        state.complete = false;
        state.limited = false;
        state.names = null;
        state.paths = null;
        state.pages = 0;
        for (const at of Object.keys(walk)) {
            delete walk[at];
        }
        if (!keepLive) {
            resetLive();
        } else {
            state.refreshing = false;
            clearHydrate();
            flushScheduled = false;
        }
        state.now = typeof deps.now === "function" ? deps.now() : Date.now();
        reading = true;
        redraw();

        const readStartRev = eventSeq;
        const attempt = ++attemptSeq;
        const res = await getJSON(path(null, PAGE));
        if (gen !== generation) {
            return false;
        }
        const parsed = res.ok ? parsePage(res.json) : { ok: false };
        if (!parsed.ok) {
            reading = false;
            state.phase = "error";
            state.failed = "list";
            redraw();
            pumpReconcile(gen);
            return false;
        }
        mergeFetched(parsed.rows, { readStartRev: readStartRev, attempt: attempt });
        state.next = parsed.next;
        state.complete = parsed.next == null;
        state.limited = false;
        state.pages = 1;
        if (parsed.next != null) {
            walk[parsed.next] = true;
        }
        reading = false;
        state.phase = "ready";
        redraw();

        await readNames(gen);
        if (gen !== generation) {
            return false;
        }
        redraw();
        pumpReconcile(gen);
        return true;
    }

    async function open() {
        generation += 1;
        clearReconcile();
        const gen = generation;
        if (typeof deps.openDialog === "function") {
            deps.openDialog();
        }
        return load(gen, false);
    }

    function close() {
        generation += 1;
        clearReconcile();
        reading = false;
        restoreAttempt += 1;
        clearHydrate();
        flushScheduled = false;
        state.phase = "idle";
        state.failed = null;
        state.restoring = null;
        state.refreshing = false;
        if (typeof deps.closeDialog === "function") {
            deps.closeDialog();
        }
        redraw();
    }

    // One more page, only on demand and only while a cursor is left. A failed or malformed page
    // keeps what was read, says so, and keeps the cursor so the same page can be asked again: a
    // partial list is never marked whole.
    async function loadMore() {
        if (reading || state.refreshing || state.phase !== "ready" || state.next == null || state.limited) {
            return false;
        }
        const gen = generation;
        const cursor = state.next;
        const readStartRev = eventSeq;
        const attempt = ++attemptSeq;
        reading = true;
        state.failed = null;
        redraw();

        const res = await getJSON(path(cursor, PAGE));
        if (gen !== generation) {
            return false;
        }
        const parsed = res.ok ? parsePage(res.json) : { ok: false };
        reading = false;
        if (!parsed.ok) {
            state.failed = "more";
            redraw();
            pumpReconcile(gen);
            return false;
        }
        mergeFetched(parsed.rows, { readStartRev: readStartRev, attempt: attempt });
        state.now = typeof deps.now === "function" ? deps.now() : Date.now();
        state.pages = (state.pages || 0) + 1;
        if (eventSeq !== readStartRev) {
            // A lifecycle event during the page request may have shifted the cursor chain.
            state.stale = true;
        }
        if (parsed.next == null) {
            state.next = null;
            state.complete = true;
        } else if (walk[parsed.next]) {
            // A cursor already seen in this walk would repeat forever: stop, and say the list is
            // shorter than the archive, never that it is the whole archive.
            state.next = null;
            state.complete = false;
            state.limited = true;
        } else {
            walk[parsed.next] = true;
            state.next = parsed.next;
            state.complete = false;
        }
        state.phase = "ready";
        redraw();
        pumpReconcile(gen);
        return true;
    }

    // Retry after either failure: a list failure starts a fresh walk, a page failure asks the same
    // page again. A fresh walk keeps this dialog's event tombstones and revisions.
    async function retry() {
        if (state.failed === "more") {
            return loadMore();
        }
        generation += 1;
        clearReconcile();
        const gen = generation;
        return load(gen, true);
    }

    // Explicit refresh: a new cursor chain from the first page, at least as many pages as the walk
    // already loaded. Earlier rows stay on screen and a failed page leaves them, the old cursor and
    // the old walk untouched; a successful walk swaps the fresh chain in with filters and depth
    // preserved. A fresh chain never mixes cursors with the previous one.
    async function refresh() {
        if (state.refreshing || reading) {
            return false;
        }
        if (state.phase === "error") {
            return retry();
        }
        if (state.phase !== "ready") {
            return false;
        }
        const gen = generation;
        const refreshStartRev = eventSeq;
        const attemptBase = attemptSeq;
        const targetPages = Math.max(1, state.pages || 1);
        const previousFailed = state.failed;
        state.refreshing = true;
        redraw();

        const staged = [];
        const stagedById = Object.create(null);
        const stagedAttempt = Object.create(null);
        const cursors = Object.create(null);
        let cursor = null;
        let next = null;
        let complete = false;
        let limited = false;
        let usedPages = 0;
        let failedPage = false;

        for (let index = 0; index < targetPages; index++) {
            const attempt = ++attemptSeq;
            const res = await getJSON(path(cursor, PAGE));
            if (gen !== generation) {
                return false;
            }
            const parsed = res.ok ? parsePage(res.json) : { ok: false };
            if (!parsed.ok) {
                failedPage = true;
                break;
            }
            usedPages += 1;
            for (const raw of parsed.rows) {
                const id = raw.id;
                if (isTombstoned(id)) {
                    continue;
                }
                const merged = withMeta(Object.assign({}, raw), refreshStartRev);
                if (merged == null) {
                    continue;
                }
                const existing = stagedById[id];
                if (existing != null) {
                    const existingAttempt = stagedAttempt[id] || 0;
                    if (attempt < existingAttempt) {
                        continue;
                    }
                    existing.title = merged.title;
                    existing.projectID = merged.projectID;
                    existing.directory = merged.directory;
                    existing.parentID = merged.parentID;
                    existing.updated = merged.updated;
                    existing.created = merged.created;
                    existing.archived = merged.archived;
                    stagedAttempt[id] = attempt;
                } else {
                    stagedById[id] = merged;
                    stagedAttempt[id] = attempt;
                    staged.push(merged);
                }
            }
            next = parsed.next;
            if (next == null) {
                complete = true;
                cursor = null;
                break;
            }
            cursor = next;
            if (cursors[next]) {
                limited = true;
                complete = false;
                next = null;
                break;
            }
            cursors[next] = true;
            complete = false;
        }

        if (failedPage) {
            state.refreshing = false;
            state.failed = previousFailed;
            state.stale = true;
            redraw();
            pumpReconcile(gen);
            return false;
        }

        const oldItems = state.items.slice();
        const newItems = [];
        const newById = Object.create(null);
        const newAttempt = Object.create(null);
        for (const row of staged) {
            if (isTombstoned(row.id)) {
                continue;
            }
            const finalRow = withMeta(Object.assign({}, row), refreshStartRev);
            if (finalRow == null) {
                continue;
            }
            newById[finalRow.id] = finalRow;
            newAttempt[finalRow.id] = stagedAttempt[row.id] || 0;
            newItems.push(finalRow);
        }
        // Rows touched or added by events during the refresh are live state and survive the swap.
        for (const row of oldItems) {
            if (newById[row.id] != null || isTombstoned(row.id)) {
                continue;
            }
            const entry = meta[row.id];
            let metaRev = 0;
            if (entry != null) {
                metaRev = Math.max(entry.deleted || 0,
                    entry.archived != null ? entry.archived.rev : 0,
                    entry.title != null ? entry.title.rev : 0);
            }
            const addedAttempt = attemptById[row.id] || 0;
            if (metaRev <= refreshStartRev && addedAttempt <= attemptBase) {
                continue;
            }
            const finalRow = withMeta(Object.assign({}, row), refreshStartRev);
            if (finalRow == null) {
                continue;
            }
            newById[finalRow.id] = finalRow;
            newAttempt[finalRow.id] = addedAttempt;
            newItems.push(finalRow);
        }

        state.items = newItems;
        byId = newById;
        attemptById = newAttempt;
        state.pages = Math.max(1, usedPages);
        state.next = next;
        state.complete = complete;
        state.limited = limited;
        for (const at of Object.keys(walk)) {
            delete walk[at];
        }
        for (const at of Object.keys(cursors)) {
            walk[at] = true;
        }
        const hadEvents = eventSeq !== refreshStartRev;
        state.stale = hadEvents || limited;
        state.failed = null;
        redraw();

        await readNamesPreserve(gen);
        if (gen !== generation) {
            return false;
        }
        state.refreshing = false;
        redraw();
        pumpReconcile(gen);
        return true;
    }

    // Reconnect reconciliation: refresh immediately when idle, or queue one generation-scoped
    // refresh behind an in-flight load/pagination/refresh. Repeated signals coalesce to that one.
    function reconcile() {
        if (state.phase === "idle") {
            return false;
        }
        if (reading || state.refreshing || state.phase === "loading") {
            if (!reconcilePending || reconcileGen !== generation) {
                reconcilePending = true;
                reconcileGen = generation;
            }
            return false;
        }
        return refresh();
    }

    // The local server's exact lifecycle event, validated per type and applied under this dialog's
    // generation. Held rows update at once; unknown roots queue one bounded readback; children and
    // tombstones are ignored. A burst is coalesced into one redraw and one hydrate pump.
    function handleEvent(event) {
        if (state.phase === "idle") {
            return false;
        }
        if (!isObject(event) || event.serverId !== "local") {
            return false;
        }
        if (SESSION_EVENTS.indexOf(event.type) === -1) {
            return false;
        }
        const data = event.data;
        if (!isObject(data)) {
            return false;
        }
        const id = str(data.sessionID);
        if (id == null || isTombstoned(id)) {
            return false;
        }
        const type = event.type;
        if (type === "session.created") {
            const parent = data.parentID;
            if (parent !== undefined && parent !== null && typeof parent !== "string") {
                return false;
            }
            if (parent !== undefined && parent !== null && parent !== "" && parent !== "null") {
                // A child session is not a History root; the root-only list ignores it.
                return false;
            }
        } else if (type === "session.renamed") {
            if (typeof data.title !== "string") {
                return false;
            }
        }
        const rev = ++eventSeq;
        const row = byId[id];
        if (type === "session.deleted") {
            tombstone(id, rev);
            if (!state.complete) {
                state.stale = true;
            }
        } else if (type === "session.archived" || type === "session.unarchived") {
            const value = type === "session.archived";
            metaOf(id).archived = { value: value, rev: rev };
            if (row != null) {
                row.archived = value;
            } else {
                state.stale = true;
                queueHydrate(id);
            }
        } else if (type === "session.renamed") {
            const title = data.title;
            metaOf(id).title = { value: title, rev: rev };
            if (row != null) {
                row.title = title;
            } else {
                state.stale = true;
                queueHydrate(id);
            }
        } else if (type === "session.created") {
            if (!state.complete || row == null) {
                state.stale = true;
            }
            if (row == null) {
                queueHydrate(id);
            }
        }
        scheduleFlush();
        return true;
    }

    // The session's current row, by id: what an archive or restore press must act on, so a stale
    // row object from an older draw is never written against state the list no longer holds.
    function rowById(id) {
        return byId[id] || null;
    }

    function notifyWritten(id, gen, target) {
        if (gen !== generation) {
            return;
        }
        const fn = target ? deps.onArchived : deps.onRestored;
        if (typeof fn !== "function") {
            return;
        }
        try {
            fn(id);
        } catch (_err) {
            // A callback failure must not break the dialog or reverse confirmed state.
        }
    }

    function reportWriteFailure(info, target) {
        const fn = target ? deps.onArchiveFailed : deps.onRestoreFailed;
        if (typeof fn === "function") {
            fn(info);
        }
    }

    // The direction's own catalog failure codes: restore keeps its established names and archive
    // names its own, while access denial is shared by both.
    function failureCode(target, kind) {
        if (kind === "denied") {
            return "accessDenied";
        }
        const prefix = target ? "archive" : "restore";
        if (kind === "missing") {
            return prefix + "Missing";
        }
        if (kind === "invalid") {
            return prefix + "Invalid";
        }
        return prefix + "Unknown";
    }

    // The target's own lifecycle revision: its last archive/unarchive/delete event. Unrelated
    // sessions' events do not age an attempt or a toast for this id.
    function lifecycleRev(id) {
        const entry = meta[id];
        if (entry == null) {
            return 0;
        }
        let rev = entry.deleted != null ? entry.deleted : 0;
        if (entry.archived != null && entry.archived.rev > rev) {
            rev = entry.archived.rev;
        }
        return rev;
    }

    // Confirm an explicit archive/restore (204 or a readback that already holds the target state)
    // on the still-current target. Lifecycle metadata and its notification do not depend on the
    // target still having a visible row after a refresh; no phantom row is created. A newer
    // opposite archive transition for this target or a tombstone wins over this older answer.
    function confirmWrite(id, startRev, target) {
        if (isTombstoned(id)) {
            return false;
        }
        const entry = meta[id];
        if (entry != null && entry.archived != null && entry.archived.rev > startRev && entry.archived.value !== target) {
            return false;
        }
        const rev = ++eventSeq;
        metaOf(id).archived = { value: target, rev: rev };
        const row = byId[id];
        if (row != null) {
            row.archived = target;
        }
        return true;
    }

    function reconcileState(id, readRow, checkStartRev, attempt, target) {
        if (isTombstoned(id)) {
            return false;
        }
        const entry = meta[id];
        if (entry != null && entry.archived != null && entry.archived.rev > checkStartRev && entry.archived.value !== target) {
            return false;
        }
        if (byId[id] != null) {
            mergeFetched([readRow], { readStartRev: checkStartRev, attempt: attempt });
        }
        const rev = ++eventSeq;
        metaOf(id).archived = { value: target, rev: rev };
        const row = byId[id];
        if (row != null) {
            row.archived = target;
        }
        return true;
    }

    function isDeniedResponse(res) {
        if (res != null && res.denied === true) {
            return true;
        }
        const status = httpStatus(res != null ? res.status : undefined);
        return status === 401 || status === 403;
    }

    function failureInfoFor(id, res, gen, attempt, rev, target) {
        const status = httpStatus(res != null ? res.status : undefined);
        let kind;
        if (isDeniedResponse(res)) {
            kind = "denied";
        } else if (res != null && res.ok === true) {
            // A 2xx other than the documented 204 is not an accepted write.
            kind = "invalid";
        } else if (status === 400 || status === 422 || (status != null && status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429)) {
            kind = "invalid";
        } else {
            kind = "unknown";
        }
        return { id: id, status: status, code: failureCode(target, kind), gen: gen, attempt: attempt, rev: rev };
    }

    // Recheck the exact local target before deciding what a 404/409 (or an explicit Retry) means.
    // The read's id must match and the response shape is validated; no raw text ever escapes.
    async function recheckSession(id, gen, attempt) {
        const checkStartRev = eventSeq;
        const readAttempt = ++attemptSeq;
        const res = await getJSON(sessionPath(id));
        if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
            return { kind: "stale" };
        }
        if (!res.ok) {
            const status = httpStatus(res.status);
            if (status === 404) {
                return { kind: "missing", status: status };
            }
            if (status === 401 || status === 403) {
                return { kind: "denied", status: status };
            }
            return { kind: "unknown", status: status };
        }
        const row = parseSession(res.json, id);
        if (row == null || row.parentID != null) {
            return { kind: "invalid", status: httpStatus(res.status) };
        }
        return {
            kind: row.archived ? "archived" : "active",
            row: row,
            status: httpStatus(res.status),
            checkStartRev: checkStartRev,
            attempt: readAttempt,
        };
    }

    // Still-current action guard for failure reporting: a row deleted or externally moved to the
    // target state while the write ran makes an older failure toast stale, so it is not shown.
    function stillCurrentOpposite(id, target) {
        if (isTombstoned(id)) {
            return false;
        }
        const row = byId[id];
        return row != null && row.archived === !target;
    }

    // Record a failed attempt under the target's own current attempt/rev; only an uncertain
    // outcome (restoreUnknown/archiveUnknown) requires the next row click or toast retry to read
    // back first.
    function reportAttemptFailure(id, info, gen, attempt, target) {
        if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
            return false;
        }
        state.restoring = null;
        // Preserve a previous timeout/unknown ambiguity until a valid exact-target readback
        // resolves it; a denied or malformed readback is not that proof.
        ambiguous[id] = ambiguous[id] === true || info.code === failureCode(target, "unknown");
        redraw();
        reportWriteFailure(info, target);
        return false;
    }

    // One readback result handler shared by pre-write and 404/409 rechecks, so both entrypoints
    // classify missing/denied/invalid/unknown the same way. `stage` decides whether a row still in
    // the opposite state means "still current, write now" (pre) or an unresolved conflict (post),
    // and whether a row that already reached the target state confirms success.
    function finishCheck(id, check, ctx) {
        const gen = ctx.gen;
        const attempt = ctx.attempt;
        const startRev = ctx.startRev;
        const target = ctx.target;
        const preferred = ctx.status != null ? ctx.status : null;
        if (check.kind === "stale") {
            return { done: true, value: false };
        }
        if (check.kind === "archived" || check.kind === "active") {
            const reached = (check.kind === "archived") === target;
            if (!reached) {
                if (ctx.stage === "pre") {
                    ambiguous[id] = false;
                    return { done: false, value: undefined };
                }
                const info = {
                    id: id,
                    status: preferred,
                    code: failureCode(target, "unknown"),
                    gen: gen,
                    attempt: attempt,
                    rev: startRev,
                };
                return { done: true, value: reportAttemptFailure(id, info, gen, attempt, target) };
            }
            if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
                return { done: true, value: false };
            }
            state.restoring = null;
            const applied = reconcileState(id, check.row, check.checkStartRev, check.attempt, target);
            ambiguous[id] = false;
            redraw();
            if (applied) {
                notifyWritten(id, gen, target);
            }
            return { done: true, value: applied };
        }
        if (check.kind === "missing") {
            if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
                return { done: true, value: false };
            }
            tombstone(id, ++eventSeq);
            const info = {
                id: id,
                status: preferred != null ? preferred : 404,
                code: failureCode(target, "missing"),
                gen: gen,
                attempt: attempt,
                rev: startRev,
            };
            return { done: true, value: reportAttemptFailure(id, info, gen, attempt, target) };
        }
        if (check.kind === "denied") {
            const info = {
                id: id,
                status: check.status != null ? check.status : preferred,
                code: failureCode(target, "denied"),
                gen: gen,
                attempt: attempt,
                rev: startRev,
            };
            return { done: true, value: reportAttemptFailure(id, info, gen, attempt, target) };
        }
        if (check.kind === "invalid") {
            const info = {
                id: id,
                status: preferred != null ? preferred : check.status,
                code: failureCode(target, "invalid"),
                gen: gen,
                attempt: attempt,
                rev: startRev,
            };
            return { done: true, value: reportAttemptFailure(id, info, gen, attempt, target) };
        }
        const info = {
            id: id,
            status: check.status != null ? check.status : preferred,
            code: failureCode(target, "unknown"),
            gen: gen,
            attempt: attempt,
            rev: startRev,
        };
        return { done: true, value: reportAttemptFailure(id, info, gen, attempt, target) };
    }

    // The one write path for both row presses (Archive/Unarchive) and a failure toast's Retry. A
    // fresh row press writes directly; a row press after an uncertain outcome and every toast
    // retry read the exact local target first. Both track a per-target attempt and lifecycle
    // revision: a newer attempt, a newer archive/unarchive/delete event, or a tombstone makes this
    // attempt stale (no PATCH, no callback, no toast). A 404/409 write answer takes the same exact
    // readback in both entrypoints; a successful write requires the documented 204 and only then
    // sets the target archive state and notifies `onArchived`/`onRestored`.
    async function runWrite(id, target, checkFirst) {
        if (state.restoring != null || state.phase !== "ready") {
            return false;
        }
        if (isTombstoned(id) || typeof deps.write !== "function") {
            return false;
        }
        const current = rowById(id);
        if (current == null || current.archived !== !target) {
            return false;
        }
        const gen = generation;
        const attempt = ++restoreAttempt;
        latestAttempt[id] = attempt;
        const startRev = lifecycleRev(id);
        state.restoring = id;
        redraw();

        if (checkFirst) {
            const check = await recheckSession(id, gen, attempt);
            if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
                return false;
            }
            if (check.kind === "stale") {
                return false;
            }
            if (lifecycleRev(id) !== startRev) {
                // A newer lifecycle transition landed while the readback ran.
                state.restoring = null;
                redraw();
                return false;
            }
            const early = finishCheck(id, check, {
                gen: gen,
                attempt: attempt,
                startRev: startRev,
                target: target,
                stage: "pre",
                status: check.status,
            });
            if (early.done) {
                return early.value;
            }
        }

        if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
            return false;
        }
        if (lifecycleRev(id) !== startRev || !stillCurrentOpposite(id, target)) {
            state.restoring = null;
            redraw();
            return false;
        }
        let res;
        try {
            res = await deps.write("local:" + sessionPath(id), { archived: target });
        } catch (err) {
            // No raw exception text anywhere: the plugin's own message and a classification.
            res = { ok: false, status: 0, denied: isDeniedError(err) };
        }
        if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
            // The window moved on while the write ran: close or load already cleared the mark, and
            // nothing this answer says may land in the new walk.
            return false;
        }
        const accepted = res != null && res.ok === true && res.status === 204;
        if (accepted) {
            state.restoring = null;
            const applied = confirmWrite(id, startRev, target);
            ambiguous[id] = false;
            redraw();
            if (applied) {
                notifyWritten(id, gen, target);
            }
            return true;
        }
        if (lifecycleRev(id) !== startRev) {
            // A newer lifecycle transition superseded this older failure; no stale toast.
            state.restoring = null;
            redraw();
            return false;
        }
        if (!stillCurrentOpposite(id, target)) {
            // A row absent or changed by a refresh is not an authoritative answer for the
            // dispatched write; keep it ambiguous so the next press reads the exact target first.
            state.restoring = null;
            ambiguous[id] = true;
            redraw();
            return false;
        }
        const status = httpStatus(res != null ? res.status : undefined);
        if (status === 404 || status === 409) {
            const check = await recheckSession(id, gen, attempt);
            if (gen !== generation || attempt !== restoreAttempt || latestAttempt[id] !== attempt) {
                return false;
            }
            if (check.kind === "stale") {
                return false;
            }
            if (lifecycleRev(id) !== startRev) {
                state.restoring = null;
                redraw();
                return false;
            }
            const done = finishCheck(id, check, {
                gen: gen,
                attempt: attempt,
                startRev: startRev,
                target: target,
                stage: "post",
                status: status,
            });
            return done.value;
        }
        return reportAttemptFailure(id, failureInfoFor(id, res, gen, attempt, startRev, target), gen, attempt, target);
    }

    // A row press in either direction: the target row must still be held and in the opposite
    // state, the dialog ready, and no other write in flight. A re-press after an uncertain outcome
    // must read the exact target first, exactly like a toast Retry, so a lost success cannot be
    // written twice.
    async function pressRow(row, target) {
        if (state.restoring != null) {
            return false;
        }
        if (state.phase !== "ready") {
            return false;
        }
        const id = row != null ? str(row.id) : undefined;
        if (id == null) {
            return false;
        }
        const current = rowById(id);
        if (current == null || current.archived !== !target || isTombstoned(id)) {
            return false;
        }
        if (typeof deps.write !== "function") {
            return false;
        }
        return runWrite(id, target, ambiguous[id] === true);
    }

    async function archive(row) {
        return pressRow(row, true);
    }

    async function restore(row) {
        return pressRow(row, false);
    }

    // Explicit Retry from a failure toast. Only the still-current attempt and lifecycle revision
    // for this target may run it: another attempt on this target, an external archive transition,
    // a delete or a closed/reopened dialog makes the old toast inert (no read and no write).
    async function retryWrite(info, target) {
        if (state.restoring != null) {
            return false;
        }
        if (state.phase !== "ready") {
            return false;
        }
        const id = info != null ? str(info.id) : undefined;
        if (id == null) {
            return false;
        }
        if (info.gen != null && info.gen !== generation) {
            return false;
        }
        if (info.attempt == null || latestAttempt[id] !== info.attempt) {
            return false;
        }
        if (info.rev == null || info.rev !== lifecycleRev(id)) {
            return false;
        }
        if (isTombstoned(id)) {
            return false;
        }
        const current = rowById(id);
        if (current == null || current.archived !== !target) {
            return false;
        }
        if (typeof deps.write !== "function") {
            return false;
        }
        return runWrite(id, target, true);
    }

    async function retryArchive(info) {
        return retryWrite(info, true);
    }

    async function retryRestore(info) {
        return retryWrite(info, false);
    }

    function openSession(row) {
        if (row == null) {
            return false;
        }
        const id = str(row.id);
        if (id == null || isTombstoned(id) || rowById(id) == null) {
            return false;
        }
        let ok = true;
        if (typeof deps.openSession === "function") {
            try {
                ok = deps.openSession("local", id) !== false;
            } catch (_err) {
                ok = false;
            }
        }
        if (ok) {
            close();
        }
        return ok;
    }

    function setProject(value) {
        state.project = typeof value === "string" && value !== "" ? value : "all";
        redraw();
    }

    function setQuery(text) {
        state.query = typeof text === "string" ? text : "";
        redraw();
    }

    function setTime(value) {
        const raw = String(value);
        if (DAY_PRESETS.indexOf(raw) === -1) {
            return;
        }
        state.days = Number(raw);
        redraw();
    }

    // The status picker's one action. Only the three offered values apply; the read is unchanged,
    // so switching states never refetches and never discards a loaded page.
    function setStatus(value) {
        const raw = String(value);
        if (STATUS_PRESETS.indexOf(raw) === -1) {
            return;
        }
        state.status = raw;
        redraw();
    }

    function rows() {
        state.now = typeof deps.now === "function" ? deps.now() : Date.now();
        return visible(state);
    }

    return {
        state: state,
        open: open,
        close: close,
        loadMore: loadMore,
        refresh: refresh,
        reconcile: reconcile,
        retry: retry,
        archive: archive,
        restore: restore,
        retryArchive: retryArchive,
        retryRestore: retryRestore,
        handleEvent: handleEvent,
        openSession: openSession,
        setProject: setProject,
        setQuery: setQuery,
        setTime: setTime,
        setStatus: setStatus,
        rows: rows,
        projects: function () {
            return projects(state);
        },
    };
}

module.exports = {
    PAGE: PAGE,
    DAY_PRESETS: DAY_PRESETS,
    STATUS_PRESETS: STATUS_PRESETS,
    SESSION_EVENTS: SESSION_EVENTS,
    DAY_MS: DAY_MS,
    path: path,
    rowOf: rowOf,
    parsePage: parsePage,
    parseSession: parseSession,
    projectKey: projectKey,
    labelOf: labelOf,
    sessionPath: sessionPath,
    projects: projects,
    matchesProject: matchesProject,
    matchingProjects: matchingProjects,
    visible: visible,
    folder: folder,
    namesOf: namesOf,
    createController: createController,
};

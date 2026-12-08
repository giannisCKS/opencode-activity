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
    };
    // Every open and close moves the generation; a read carries the one it began under and writes
    // nothing if it changed, so a late answer cannot land in a reopened window.
    let generation = 0;
    let reading = false;
    const seen = Object.create(null);
    // Every cursor this walk has already returned. A repeat means the walk would loop.
    const walk = Object.create(null);

    function redraw() {
        if (typeof deps.onRedraw === "function") {
            deps.onRedraw();
        }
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

    function addRows(rows) {
        for (const row of rows) {
            if (!seen[row.id]) {
                seen[row.id] = true;
                state.items.push(row);
            }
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

    // The first page of a fresh walk: clears the list and the walk markers under a new generation.
    async function load(gen) {
        state.phase = "loading";
        state.failed = null;
        state.items = [];
        state.next = null;
        state.complete = false;
        state.limited = false;
        state.names = null;
        state.paths = null;
        for (const id of Object.keys(seen)) {
            delete seen[id];
        }
        for (const at of Object.keys(walk)) {
            delete walk[at];
        }
        state.now = typeof deps.now === "function" ? deps.now() : Date.now();
        reading = true;
        redraw();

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
            return false;
        }
        addRows(parsed.rows);
        state.next = parsed.next;
        state.complete = parsed.next == null;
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
        return true;
    }

    async function open() {
        generation += 1;
        const gen = generation;
        if (typeof deps.openDialog === "function") {
            deps.openDialog();
        }
        return load(gen);
    }

    function close() {
        generation += 1;
        reading = false;
        state.phase = "idle";
        state.failed = null;
        if (typeof deps.closeDialog === "function") {
            deps.closeDialog();
        }
        redraw();
    }

    // One more page, only on demand and only while a cursor is left. A failed or malformed page
    // keeps what was read, says so, and keeps the cursor so the same page can be asked again: a
    // partial list is never marked whole.
    async function loadMore() {
        if (reading || state.phase !== "ready" || state.next == null || state.limited) {
            return false;
        }
        const gen = generation;
        const cursor = state.next;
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
            return false;
        }
        addRows(parsed.rows);
        state.now = typeof deps.now === "function" ? deps.now() : Date.now();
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
        return true;
    }

    // Retry after either failure: a list failure starts a fresh walk, a page failure asks the same
    // page again.
    async function retry() {
        if (state.failed === "more") {
            return loadMore();
        }
        generation += 1;
        const gen = generation;
        return load(gen);
    }

    function openSession(row) {
        if (row == null || str(row.id) == null) {
            return false;
        }
        let ok = true;
        if (typeof deps.openSession === "function") {
            ok = deps.openSession("local", row.id) !== false;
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
        retry: retry,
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
    DAY_MS: DAY_MS,
    path: path,
    rowOf: rowOf,
    parsePage: parsePage,
    projectKey: projectKey,
    labelOf: labelOf,
    projects: projects,
    matchesProject: matchesProject,
    visible: visible,
    folder: folder,
    namesOf: namesOf,
    createController: createController,
};

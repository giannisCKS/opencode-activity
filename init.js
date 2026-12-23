// Inbox pill: the Inbox layout's session list as a popover. Rune places its button for the
// current layout. The button or Cmd+L opens sessions that are blocked on you (a permission or a
// question), the ones working, and the recent ones, a dot marking those that finished while you
// weren't looking; a click opens the session in its tab, and resting on a card shows its context.
//
// Keyboard: the popover opens on Filter; ArrowDown and ArrowUp go to the first and last row, the
// list is one Tab stop that arrows, Home and End move through and Return opens, ArrowLeft on a
// blocked row goes into its reply card (its answers take arrows and Space or Return, Tab reaches
// the typed answer and Send), and Escape or ArrowRight goes back to the row. While the popover is
// open, Alt+1 through Alt+9 open the matching session in Catch up, after the filter.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const model = require("@self/model");
const view = require("@self/view");
const hover = require("@self/hover");
const reply = require("@self/reply");
const historyEntry = require("@self/history-entry");

const ITEM = "inbox";
const POPOVER = "inbox";
// The invisible box a shortcut opens from when no visible button can be its anchor.
const SHORTCUT_ANCHOR = "inbox-pill-shortcut-anchor";
// The button's key in the session header, the sidebar header (older hosts) and the titlebar's
// trailing cluster. Pressed, it is the popover's anchor, so a click opens beside the button that
// asked.
const HEADER_TRIGGER = "inbox-pill-header-trigger";
const SIDEBAR_TRIGGER = "inbox-pill-sidebar-trigger";
const TITLEBAR_TRIGGER = "inbox-pill-titlebar-trigger";
// After Task Graph's titlebar badge (order 10), still in the titlebar trailing cluster.
const TITLEBAR_ORDER = 11;
// An invisible 1 pt box on the sidebar header's trailing edge. The sidebar button cannot anchor
// the popover itself: its own right edge is only 32 pt in, so the popover would open over the
// sidebar's list. This box sits on the edge the sidebar is actually laid out to, so the popover
// opens just past the divider, whatever width the sidebar has.
const SIDEBAR_EDGE = "inbox-pill-sidebar-edge";
// The session header's order: after the app's own header controls (Context usage 10, Session
// details 20), so the button sits just before Review at the header's end.
const HEADER_ORDER = 90;
// The app's own server's live sessions (not archived) read for which still exist, their read
// marks and run starts.
const READ_LIMIT = 500;
// The most folders asked for pending questions and permissions per read.
const MAX_DIRS = 40;
// Fields for typed answers on the reply card: one per question that takes one, reused across cards.
const ANSWER_FIELDS = 6;
// How long a burst of server events settles before the plugin reads again.
const SETTLE = 0.4;
// The length of a day, for how far back Recent lists sessions.
const DAY_MS = 86400000;
// The Recent spans the setting offers, as the select's option values (0 is no limit).
const DAYS = ["7", "14", "30", "60", "90", "0"];
// The server events that change what a card shows. Exact lifecycle names must be matched exactly
// because OnEvent also matches prefixes, and each payload's ids are validated before use.
const LIFECYCLE_EVENTS = [
    "session.created",
    "session.deleted",
    "session.archived",
    "session.unarchived",
    "session.idle",
    "session.viewed",
];
const PREFIX_EVENTS = [
    "session.execution.",
    "permission.",
    "form.",
];
// Bounded waits for the plugin's own reads and explicit replies.
const TIMEOUT = 20;
// Bounded exact-session detail reads and replied tombstones per window.
const MAX_DETAILS = 40;
const MAX_REPLIED = 256;

// The host publishes the contract it implements as `ctx.contract` (bridge/ctx.rs). `titlebar.end`
// arrived in contract 1.22; older hosts keep the sidebar-header placement instead.
const TITLEBAR_END_MINOR = 22;

function contractAtLeast(version, major, minor) {
    if (typeof version !== "string") {
        return false;
    }
    const match = /^(\d+)\.(\d+)/.exec(version);
    if (match == null) {
        return false;
    }
    const hostMajor = Number(match[1]);
    const hostMinor = Number(match[2]);
    return hostMajor > major || (hostMajor === major && hostMinor >= minor);
}

function num(v) {
    return typeof v === "number" ? v : undefined;
}

function str(v) {
    return typeof v === "string" && v !== "" ? v : undefined;
}

function firstSet(...values) {
    for (const v of values) {
        if (v != null) {
            return v;
        }
    }
    return 0;
}

// A map keyed by ids the server supplies (`constructor`, `__proto__` and `toString` are legal
// session, form and request ids): prototype-less, as the Lua table it replaces was, so a lookup
// never answers from Object.prototype.
function dict() {
    return Object.create(null);
}

// A pending request's identity: server, kind, owner session and request/form id together, so a
// duplicate id on another server, session or kind never suppresses or expires the wrong request.
function requestKey(kind, sessionId, id) {
    return "local\u0000" + kind + "\u0000" + sessionId + "\u0000" + id;
}

function entryKey(b) {
    if (b == null || typeof b !== "object" || typeof b.sessionId !== "string" || typeof b.id !== "string") {
        return null;
    }
    return requestKey(b.kind, b.sessionId, b.id);
}

// Structured canonical identity for a shown request scope: typed JSON with sorted object keys,
// so arrays, strings, numbers and booleans never collapse into one joined display string.
function canonicalJson(value) {
    if (Array.isArray(value)) {
        return "[" + value.map(canonicalJson).join(",") + "]";
    }
    if (value != null && typeof value === "object") {
        const keys = Object.keys(value).sort();
        return "{" + keys.map(function (k) {
            return JSON.stringify(k) + ":" + canonicalJson(value[k]);
        }).join(",") + "}";
    }
    return JSON.stringify(value);
}

module.exports = plugin.defineWindow(function (ctx) {
    const Sessions = ctx.GetService("Sessions");
    const Servers = ctx.GetService("Servers");
    const Server = ctx.GetService("Server");
    const Popover = ctx.GetService("Popover");
    const Tabs = ctx.GetService("Tabs");
    const I18n = ctx.GetService("I18n");
    const System = ctx.GetService("System");
    const Theme = ctx.GetService("Theme");
    const Store = ctx.GetService("Store");
    const Layout = ctx.GetService("Layout");
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");
    const Commands = ctx.GetService("Commands");

    // Modern hosts place the migrated "sidebar" choice in titlebar.end; older hosts keep the
    // sidebar-header trigger so the stored position never disappears.
    const legacySidebar = !contractAtLeast(ctx.contract, 1, TITLEBAR_END_MINOR);

    const changed = ctx.CreateSignal();
    const filter = ctx.CreateEditor();
    const answers = [];
    for (let i = 0; i < ANSWER_FIELDS; i++) {
        answers.push(ctx.CreateEditor());
    }
    // Shared answer editors are bound to one full request identity at a time: switching to a
    // sibling form clears them and only restores that sibling's own saved draft, never exposing
    // or submitting another request's text.
    let activeAnswerKey = null;
    let activeAnswerScope = null;
    let activeAnswerAuth = null;
    let activeAnswerQuestion = null;
    let answerGeneration = 0;
    const answerFieldGeneration = [];
    const answerConnections = [];
    // Texts our own SetText calls put into a shared answer editor (clear/restore). A delayed
    // Changed callback for one of them is not deliberate typing: it never arms Enter or rewrites
    // a draft, even after the synchronous binding flag has dropped.
    const programmaticValues = [];
    for (let i = 0; i < ANSWER_FIELDS; i++) {
        answerFieldGeneration.push(-1);
        programmaticValues.push(null);
    }
    let bindingAnswers = false;

    // One field holds the keyboard at a time. A plugin field keeps claiming focus while its editor
    // says it's focused, so a field taking focus clears the others' (else Filter takes it back).
    const editors = [filter].concat(answers);
    // The field that last took the keyboard, which a press on the reply card off its controls
    // gives it back to.
    let lastFocused = filter;
    function focusOnly(target) {
        if (!target) {
            return;
        }
        for (const field of editors) {
            if (field !== target && field.Focused()) {
                field.Blur();
            }
        }
        if (!target.Focused()) {
            target.Focus();
        }
        // Focus alone never arms Enter: only deliberate typing into the current bound request can.
    }
    for (const field of editors) {
        field.FocusChanged.Connect(function (on) {
            if (on) {
                lastFocused = field;
                focusOnly(field);
            }
            // Draw again: a field takes the keyboard as it draws with its editor focused, and the
            // popover's memo would otherwise keep the old draw, leaving the keyboard in Filter.
            changed.Fire();
        });
    }

    let sections = model.empty();
    const extra = model.emptyExtra();
    extra.archivedPending = [];
    extra.uncertainPending = [];
    // Archive state learned from the local server's own events, applied on top of every read so
    // an archive or restore shows at once through a stale read, a new session's clock slack, or a
    // partial page. Before the first read, unknown sessions are not treated as gone.
    const archivedIds = dict();
    const unarchivedIds = dict();
    const deletedIds = dict();
    let liveSeq = 0;
    // Authorization instances for actionable pending requests. A normal same-scope refresh
    // carries the token; authority loss (archive/restore/delete/uncertainty/scope change/disconnect)
    // rotates it.
    let authSeq = 0;
    // Server.Connected is a signal, not an event. Offline revokes actionable authority at once and
    // fences every read in flight; a reconnect refreshes from an authoritative read. A missing
    // connection signal leaves normal live behavior unchanged.
    let connected = true;
    let connectionSeq = 0;
    let requireValidationAll = false;
    // Exceeding the bounded validation marks fails closed for the life of this window: the
    // evicted key's gate is never silently forgotten after a later complete read clears the flag.
    let validationOverflow = false;
    // Requests whose authority was lost to restore/disconnect need an exact pending readback
    // before an explicit Send or edited Enter dispatches a POST.
    const needsValidation = dict();
    const validationOrder = [];
    // Coverage: true until a complete, successful read with every wanted directory covered. A
    // failed/partial active page, truncated directory fan-out, failed request read or an archived
    // classification without authoritative evidence keeps it true.
    let partial = true;
    // A remote-origin window can be refused local event subscriptions: Server.OnEvent with an
    // explicit local scope throws. Registrations then fail closed: the window still draws and
    // navigates host sessions, coverage stays partial, and no local reply is ever written.
    let localDenied = false;
    function subscribeLocal(name, handler) {
        try {
            const signal = Server.OnEvent(name, { server: "local" });
            if (signal == null || typeof signal.Connect !== "function") {
                throw new Error("missing event signal");
            }
            signal.Connect(handler);
        } catch (_err) {
            localDenied = true;
            partial = true;
        }
    }
    // Directories an event named or that a known waiting session works in, read before recent
    // roots on the next read.
    let eventDirs = [];
    extra.live = {
        ids: dict(),
        at: System.Now(),
        complete: false,
        cutoff: Infinity,
        archived: archivedIds,
        unarchived: unarchivedIds,
        deleted: deletedIds,
    };
    // Requests resolved from here or by a verified event, by composite key; tombstones persist so
    // stale server pages never resurrect them, and are bounded (oldest evicted).
    const replied = dict();
    const repliedOrder = [];
    // Sessions whose host waiting status is stale after a confirmed reply; model ignores that
    // host waiting flag until a fresh pending request appears or the host clears it.
    const resolvedWaiting = dict();
    const resolvedOrder = [];
    extra.resolvedWaiting = resolvedWaiting;
    let digest = "";
    // Which blocked session's reply card shows beside the list (hover.js), and where.
    let hoverState = hover.initial;
    // The pointer is over the list (its rows, titles and gaps), from the list's own hover.
    let pointerInList = false;
    let frozenTop = null;
    // Deferred keyboard focus intent: a newer open/close supersedes an older one.
    let popoverFocus = 0;

    function hoverStep(event) {
        const before = hover.shown(hoverState);
        const [next, effects] = hover.step(hoverState, event);
        hoverState = next;
        // Another card (or none): the typed answers were the last card's, and it shows anew.
        if (hover.shown(hoverState) !== before) {
            frozenTop = null;
            detachAnswers();
        }
        for (const effect of effects) {
            if (effect.type === "redraw") {
                changed.Fire();
            } else {
                const token = effect.token;
                task.delay(effect.seconds, function () {
                    hoverStep({ type: "timer", token: token });
                });
            }
        }
    }

    function routed() {
        const ids = dict();
        const current = Sessions.Routed();
        // Only local session ids enter the local unread suppression map: a remote routed session
        // with a colliding id must never hide a local session's unread state.
        if (current && current.serverId === "local" && typeof current.id === "string" && current.id !== "") {
            ids[current.id] = true;
            if (typeof current.parentId === "string" && current.parentId !== "") {
                ids[current.parentId] = true;
            }
        }
        return ids;
    }

    // Sorts the sessions again. The button redraws when its counts change; an open popover on
    // any change, so titles and states stay current.
    function recompute(force) {
        if (resolvedOrder.length > 0) {
            const knownWaiting = localMap();
            for (const id of resolvedOrder.slice()) {
                const s = localSession(id, knownWaiting);
                if (s == null || (s.status !== "waiting-permission" && s.status !== "waiting-question")) {
                    unmarkResolved(id);
                }
            }
        }
        extra.routed = routed();
        const nextSections = model.sections(Sessions.List({ server: "*" }), extra);
        const nextDigest = model.digest(nextSections) + (partial ? ":partial" : ":full");
        sections = nextSections;
        if (force || nextDigest !== digest || Popover.IsOpen(POPOVER)) {
            digest = nextDigest;
            changed.Fire();
        }
    }

    // Sessions change in bursts while a turn streams: sort them at most every 250 ms.
    let queued = false;
    function soon() {
        if (queued) {
            return;
        }
        queued = true;
        task.delay(0.25, function () {
            queued = false;
            recompute();
        });
    }
    Sessions.Changed.Connect(soon);
    Sessions.RoutedChanged.Connect(soon);
    Servers.Changed.Connect(soon);

    // -----------------------------------------------------------------------------------------
    // What the app's own server adds: each session's read mark and run start, and what each
    // blocked session waits for.

    // Every request is explicitly scoped to the app's own local server; no active-server fallback.
    async function fetchJson(path) {
        try {
            const res = await Server.RequestAsync("GET", "local:" + path, undefined, { timeout: TIMEOUT });
            if (res == null || res.ok !== true || res.json == null || typeof res.json !== "object") {
                return null;
            }
            return res.json;
        } catch (_err) {
            return null;
        }
    }

    async function get(path) {
        const json = await fetchJson(path);
        return json;
    }

    function location(directory) {
        return "?location%5Bdirectory%5D=" + Server.EncodeUri(directory);
    }

    function rememberDir(dir) {
        if (typeof dir !== "string" || dir === "") {
            return;
        }
        if (eventDirs.indexOf(dir) !== -1) {
            eventDirs.splice(eventDirs.indexOf(dir), 1);
        }
        eventDirs.unshift(dir);
        if (eventDirs.length > MAX_DIRS) {
            eventDirs.length = MAX_DIRS;
        }
    }

    function sessionDir(id, known) {
        const s = localSession(id, known);
        if (s == null) {
            return null;
        }
        if (typeof s.directory === "string" && s.directory !== "") {
            return s.directory;
        }
        if (s.location && typeof s.location === "object" && typeof s.location.directory === "string" && s.location.directory !== "") {
            return s.location.directory;
        }
        return null;
    }

    function recordOverride(map, other, id) {
        liveSeq += 1;
        map[id] = { seq: liveSeq, seen: 0 };
        delete other[id];
    }

    // The app's own local sessions by id. Remote sessions with a colliding id are never included.
    function localMap() {
        const known = dict();
        const held = Sessions.List({ server: "local" });
        if (Array.isArray(held)) {
            for (const s of held) {
                if (s != null && typeof s === "object" && typeof s.id === "string" && s.serverId === "local") {
                    known[s.id] = s;
                }
            }
        }
        return known;
    }

    // A local session by id, preferring the known local table over a remote Get collision.
    function localSession(id, known) {
        if (known && known[id]) {
            return known[id];
        }
        const s = Sessions.Get(id);
        if (s == null || (s.serverId != null && s.serverId !== "local")) {
            return null;
        }
        return s;
    }

    // A known local session's own archive/deleted state.
    function sessionGone(id, known) {
        if (extra.live && extra.live.deleted && extra.live.deleted[id]) {
            return true;
        }
        if (extra.live && extra.live.archived && extra.live.archived[id]) {
            return true;
        }
        const s = localSession(id, known);
        if (s == null) {
            return false;
        }
        if (num(s.created) == null && num(s.updated) == null) {
            return false;
        }
        const local = s.serverId === "local" ? s : {
            id: id,
            serverId: "local",
            created: s.created,
            updated: s.updated,
        };
        return model.gone(local, extra.live);
    }

    // A session's parent from the read's server map, else the app-held session's own parent.
    function parentOf(id, known, parents) {
        if (parents && typeof parents[id] === "string") {
            return parents[id];
        }
        const s = localSession(id, known);
        return s && s.parentId != null ? s.parentId : undefined;
    }

    // Whether a pending owner is the archived session or one of its descendants.
    function chainContains(id, target, known, parents) {
        let cur = id;
        const seen = dict();
        for (let i = 0; i <= 32; i++) {
            if (cur === target) {
                return true;
            }
            if (seen[cur]) {
                return false;
            }
            seen[cur] = true;
            if (i === 32) {
                return false;
            }
            const parent = parentOf(cur, known, parents);
            if (parent == null) {
                return false;
            }
            cur = parent;
        }
        return false;
    }

    // A missing session is never archive evidence by itself (it could be deleted, or outside a
    // partial page): verify it by exact local detail, bounded per read. A finite time.archived is
    // archived, 404 is deleted, absence of an archive time is live, anything else is unknown.
    async function fetchDetail(id, cache, budget) {
        if (cache[id]) {
            return cache[id];
        }
        if (budget.left <= 0) {
            cache[id] = { status: "unknown" };
            return cache[id];
        }
        budget.left -= 1;
        let res = null;
        try {
            res = await Server.RequestAsync("GET", "local:/api/session/" + Server.EncodeUri(id), undefined, { timeout: TIMEOUT });
        } catch (_err) {
            res = null;
        }
        let out;
        if (res == null) {
            out = { status: "unknown" };
        } else if (res.status === 404) {
            out = { status: "deleted" };
        } else if (res.ok !== true || res.json == null || typeof res.json !== "object") {
            out = { status: "unknown" };
        } else {
            const info = res.json.data;
            if (info == null || typeof info !== "object" || info.id !== id) {
                out = { status: "unknown" };
            } else {
                const time = info.time;
                if (time == null || typeof time !== "object") {
                    out = { status: "unknown" };
                } else if (typeof time.archived === "number" && Number.isFinite(time.archived)) {
                    out = { status: "archived", info: info };
                } else if (time.archived === null || time.archived === undefined) {
                    out = { status: "live", info: info };
                } else {
                    out = { status: "unknown" };
                }
            }
        }
        cache[id] = out;
        return out;
    }

    function sessionFromDetail(info, id, dir) {
        const t = info && info.time && typeof info.time === "object" ? info.time : {};
        const location = info && info.location && typeof info.location === "object" ? info.location : null;
        const directory = info && typeof info.directory === "string" ? info.directory : location != null && typeof location.directory === "string" ? location.directory : typeof dir === "string" ? dir : "";
        return {
            id: id,
            serverId: "local",
            title: info && typeof info.title === "string" ? info.title : "",
            directory: directory,
            location: { directory: directory },
            created: firstSet(num(t.created), 0),
            updated: firstSet(num(t.updated), num(t.created), 0),
            parentId: info && typeof info.parentID === "string" ? info.parentID : undefined,
        };
    }

    // A pending owner's chain: delete wins, any verified archived link is archive evidence (an
    // unarchived child does not defeat an archived ancestor), and any unresolved link stays
    // uncertain so it is never placed in the archive group.
    async function resolveChain(id, known, parents, at, cache, budget) {
        const chain = [];
        const seen = dict();
        let cur = id;
        let deleted = false;
        const archivedChain = [];
        let unknown = false;
        let gone = false;
        let root = null;
        for (let i = 0; i <= 32; i++) {
            if (seen[cur]) {
                return { chain: chain, root: null, deleted: deleted, archivedChain: [], archived: false, authoritative: false, gone: true, unknown: true, unresolved: true };
            }
            seen[cur] = true;
            chain.push(cur);
            let st;
            if (deletedIds[cur]) {
                st = "deleted";
            } else if (unarchivedIds[cur]) {
                st = "live";
            } else if (archivedIds[cur]) {
                st = "archived";
            } else {
                const s = localSession(cur, known);
                const created = s != null ? num(s.created) : undefined;
                if (created != null && created > at - 5000) {
                    st = "live";
                } else if (extra.live != null && extra.live.ids != null && extra.live.ids[cur]) {
                    st = "live";
                } else {
                    const d = await fetchDetail(cur, cache, budget);
                    if (d.status === "deleted") {
                        st = "deleted";
                    } else if (d.status === "archived") {
                        st = "archived";
                    } else if (d.status === "live") {
                        st = "live";
                    } else {
                        st = "unknown";
                    }
                }
            }
            if (st === "deleted") {
                deleted = true;
                gone = true;
                break;
            }
            if (st === "archived") {
                archivedChain.push(cur);
                gone = true;
            } else if (st === "unknown") {
                unknown = true;
                gone = true;
            }
            let parent = parentOf(cur, known, parents);
            if (parent == null) {
                const d = cache[cur];
                if (d != null && d.info != null && typeof d.info.parentID === "string") {
                    parent = d.info.parentID;
                    // A detail read verified this link; keep it with the page's parent map so later
                    // archive/delete events and authority checks can walk the same chain.
                    if (parents != null && typeof parents === "object" && typeof cur === "string") {
                        parents[cur] = parent;
                    }
                }
            }
            if (parent == null) {
                root = cur;
                break;
            }
            if (i === 32) {
                return { chain: chain, root: null, deleted: deleted, archivedChain: [], archived: false, authoritative: false, gone: true, unknown: true, unresolved: true };
            }
            cur = parent;
        }
        if (deleted) {
            return { chain: chain, root: null, deleted: true, archivedChain: [], archived: false, authoritative: false, gone: true, unknown: false, unresolved: false };
        }
        const confirmed = archivedChain.length > 0 && !unknown;
        return {
            chain: chain,
            root: root,
            deleted: false,
            archivedChain: archivedChain,
            archived: confirmed,
            authoritative: confirmed,
            gone: gone,
            unknown: unknown,
            unresolved: root == null,
        };
    }

    function chainOf(id, known, parents) {
        const chain = [];
        const seen = dict();
        let cur = id;
        for (let i = 0; i <= 32; i++) {
            if (seen[cur]) {
                return { chain: chain, root: null, unresolved: true };
            }
            seen[cur] = true;
            chain.push(cur);
            const parent = parentOf(cur, known, parents);
            if (parent == null) {
                return { chain: chain, root: cur, unresolved: false };
            }
            cur = parent;
        }
        return { chain: chain, root: null, unresolved: true };
    }

    // Synchronous revalidation of a staged candidate with the latest event overrides and the
    // already-fetched detail cache. Used only after the last await, right before publication.
    function resolveChainSync(id, known, parents, at, cache) {
        const chain = [];
        const seen = dict();
        let cur = id;
        let deleted = false;
        const archivedChain = [];
        let unknown = false;
        let gone = false;
        let root = null;
        for (let i = 0; i <= 32; i++) {
            if (seen[cur]) {
                return { chain: chain, root: null, deleted: deleted, archivedChain: [], archived: false, authoritative: false, gone: true, unknown: true, unresolved: true };
            }
            seen[cur] = true;
            chain.push(cur);
            let st;
            if (deletedIds[cur]) {
                st = "deleted";
            } else if (unarchivedIds[cur]) {
                st = "live";
            } else if (archivedIds[cur]) {
                st = "archived";
            } else {
                const s = localSession(cur, known);
                const created = s != null ? num(s.created) : undefined;
                if (created != null && created > at - 5000) {
                    st = "live";
                } else if (extra.live != null && extra.live.ids != null && extra.live.ids[cur]) {
                    st = "live";
                } else {
                    const d = cache[cur];
                    if (d != null && d.status === "deleted") {
                        st = "deleted";
                    } else if (d != null && d.status === "archived") {
                        st = "archived";
                    } else if (d != null && d.status === "live") {
                        st = "live";
                    } else {
                        st = "unknown";
                    }
                }
            }
            if (st === "deleted") {
                deleted = true;
                gone = true;
                break;
            }
            if (st === "archived") {
                archivedChain.push(cur);
                gone = true;
            } else if (st === "unknown") {
                unknown = true;
                gone = true;
            }
            let parent = parentOf(cur, known, parents);
            if (parent == null) {
                const d = cache[cur];
                if (d != null && d.info != null && typeof d.info.parentID === "string") {
                    parent = d.info.parentID;
                    // A detail read verified this link; keep it with the page's parent map so later
                    // archive/delete events and authority checks can walk the same chain.
                    if (parents != null && typeof parents === "object" && typeof cur === "string") {
                        parents[cur] = parent;
                    }
                }
            }
            if (parent == null) {
                root = cur;
                break;
            }
            if (i === 32) {
                return { chain: chain, root: null, deleted: deleted, archivedChain: [], archived: false, authoritative: false, gone: true, unknown: true, unresolved: true };
            }
            cur = parent;
        }
        if (deleted) {
            return { chain: chain, root: null, deleted: true, archivedChain: [], archived: false, authoritative: false, gone: true, unknown: false, unresolved: false };
        }
        const confirmed = archivedChain.length > 0 && !unknown;
        return {
            chain: chain,
            root: root,
            deleted: false,
            archivedChain: archivedChain,
            archived: confirmed,
            authoritative: confirmed,
            gone: gone,
            unknown: unknown,
            unresolved: root == null,
        };
    }

    // A read begun before a restore event may still carry pre-restore pending evidence: it must
    // never publish an actionable request for any restored link in its chain. The read triggered
    // after the restore starts with a newer sequence and can confirm fresh authorization.
    function restoredAfter(chain, readSeq) {
        if (!Array.isArray(chain)) {
            return false;
        }
        for (const id of chain) {
            const entry = unarchivedIds[id];
            if (entry != null && entry.seq > readSeq) {
                return true;
            }
        }
        return false;
    }

    // A normal read that confirms the same request identity and canonical scope under the same
    // root keeps its authorization token; any authority loss (removal, archive/restore, scope or
    // chain change, uncertainty) leaves no prior live entry and therefore rotates to a new token.
    function carryAuthorization(entry, prior) {
        if (prior != null && typeof prior === "object"
            && prior.kind === entry.kind && prior.sessionId === entry.sessionId && prior.id === entry.id
            && typeof prior.scopeKey === "string" && prior.scopeKey === entry.scopeKey
            && typeof prior.auth === "number") {
            entry.auth = prior.auth;
            return true;
        }
        authSeq += 1;
        entry.auth = authSeq;
        return false;
    }

    function rememberValidationKey(key) {
        if (typeof key !== "string" || needsValidation[key] != null) {
            return;
        }
        validationOrder.push(key);
        if (validationOrder.length > MAX_REPLIED) {
            const old = validationOrder.shift();
            delete needsValidation[old];
            validationOverflow = true;
            requireValidationAll = true;
        }
        needsValidation[key] = true;
    }

    function markNeedsValidation(kind, sessionId, id) {
        if (typeof kind !== "string" || typeof sessionId !== "string" || typeof id !== "string") {
            return;
        }
        rememberValidationKey(requestKey(kind, sessionId, id));
    }

    function markItemNeedsValidation(item) {
        const b = item && item.blocked;
        if (b != null && typeof b === "object") {
            markNeedsValidation(b.kind, b.sessionId, b.id);
        }
    }

    function chainHasPendingInfo(item, id) {
        if (item == null || item.blocked == null) {
            return false;
        }
        if (item.ownerId === id || item.rootId === id) {
            return true;
        }
        if (item.blocked.sessionId === id) {
            return true;
        }
        const chain = Array.isArray(item.chain) ? item.chain : [];
        return chain.indexOf(id) !== -1;
    }

    function stubOwner(ownerId, dir) {
        const known = localMap();
        const s = localSession(ownerId, known);
        if (s != null) {
            return s;
        }
        return {
            id: ownerId,
            serverId: "local",
            title: "",
            directory: typeof dir === "string" ? dir : "",
            location: { directory: typeof dir === "string" ? dir : "" },
            created: 0,
            updated: 0,
        };
    }

    function dropArchivedUnder(id) {
        extra.archivedPending = (Array.isArray(extra.archivedPending) ? extra.archivedPending : []).filter(function (item) {
            return !chainHasPendingInfo(item, id);
        });
        extra.uncertainPending = (Array.isArray(extra.uncertainPending) ? extra.uncertainPending : []).filter(function (item) {
            return !chainHasPendingInfo(item, id);
        });
    }

    function pendingDirectory(ownerId, rootId, item, known) {
        if (item != null && typeof item === "object") {
            if (typeof item.directory === "string" && item.directory !== "") {
                return item.directory;
            }
            if (item.session != null && typeof item.session === "object" && typeof item.session.directory === "string" && item.session.directory !== "") {
                return item.session.directory;
            }
            if (item.blocked != null && typeof item.blocked === "object" && typeof item.blocked.directory === "string" && item.blocked.directory !== "") {
                return item.blocked.directory;
            }
        }
        if (typeof ownerId === "string") {
            const ownerDir = sessionDir(ownerId, known);
            if (ownerDir != null) {
                return ownerDir;
            }
        }
        if (typeof rootId === "string") {
            const rootDir = sessionDir(rootId, known);
            if (rootDir != null) {
                return rootDir;
            }
        }
        return "";
    }

    function pendingSession(ownerId, item, dir, known) {
        if (item != null && item.session != null && typeof item.session === "object") {
            if ((typeof item.session.directory !== "string" || item.session.directory === "") && typeof dir === "string" && dir !== "") {
                return Object.assign({}, item.session, { directory: dir, location: { directory: dir } });
            }
            return item.session;
        }
        const owner = localSession(ownerId, known);
        if (owner != null) {
            return owner;
        }
        return stubOwner(ownerId, dir);
    }

    function samePendingBlocked(a, b) {
        return a != null && b != null && typeof a === "object" && typeof b === "object"
            && a.kind === b.kind && a.sessionId === b.sessionId && a.id === b.id;
    }

    // A confirmed archive event moves an already published live or uncertain claim straight into
    // the separate navigation-only archived pending list, without waiting for a read.
    function archivePendingUnder(id) {
        const known = localMap();
        const parents = extra.blockedParents;
        if (!Array.isArray(extra.archivedPending)) {
            extra.archivedPending = [];
        }
        if (!Array.isArray(extra.uncertainPending)) {
            extra.uncertainPending = [];
        }
        const seen = function (blocked) {
            return extra.archivedPending.some(function (e) {
                return samePendingBlocked(e && e.blocked, blocked);
            });
        };
        // An already archived row whose chain includes this id gains it as archived evidence.
        for (const item of extra.archivedPending) {
            if (!chainHasPendingInfo(item, id)) {
                continue;
            }
            const list = Array.isArray(item.archivedChain) ? item.archivedChain.slice() : [];
            if (list.indexOf(id) === -1 && !unarchivedIds[id] && !deletedIds[id]) {
                list.push(id);
            }
            if (list.length > 0) {
                item.archivedChain = list;
            }
            const dir = pendingDirectory(item.ownerId, item.rootId, item, known);
            if (dir !== "") {
                item.directory = dir;
                item.session = pendingSession(item.ownerId, item, dir, known);
            }
        }
        for (const root of Object.keys(extra.blocked)) {
            const blocked = extra.blocked[root];
            if (blocked == null) {
                continue;
            }
            if (root !== id && !(blocked.sessionId && chainContains(blocked.sessionId, id, known, parents))) {
                continue;
            }
            markNeedsValidation(blocked.kind, blocked.sessionId, blocked.id);
            delete extra.blocked[root];
            markResolved(root);
            const ownerId = typeof blocked.sessionId === "string" ? blocked.sessionId : root;
            markResolved(ownerId);
            const owner = localSession(ownerId, known);
            const ch = chainOf(ownerId, known, parents);
            const since = owner != null ? firstSet(owner.updated, owner.created, 0) : 0;
            const confirmed = ch.chain.filter(function (x) {
                return x === id || archivedIds[x] != null;
            });
            if (confirmed.indexOf(id) === -1) {
                confirmed.push(id);
            }
            if (!seen(blocked)) {
                const rootId = ch.root != null ? ch.root : root;
                const dir = pendingDirectory(ownerId, rootId, { blocked: blocked }, known);
                extra.archivedPending.push({
                    ownerId: ownerId,
                    rootId: rootId,
                    chain: ch.chain.length > 0 ? ch.chain : [ownerId],
                    archivedChain: confirmed,
                    blocked: blocked,
                    since: since,
                    session: pendingSession(ownerId, null, dir, known),
                    directory: dir,
                });
            }
        }
        const remain = [];
        for (const item of extra.uncertainPending) {
            if (!chainHasPendingInfo(item, id)) {
                remain.push(item);
                continue;
            }
            const b = item.blocked;
            if (b != null && !seen(b)) {
                const ch = Array.isArray(item.chain) && item.chain.length > 0 ? item.chain : chainOf(item.ownerId, known, parents).chain;
                const confirmed = ch.filter(function (x) {
                    return x === id || archivedIds[x] != null;
                });
                if (confirmed.indexOf(id) === -1) {
                    confirmed.push(id);
                }
                const dir = pendingDirectory(item.ownerId, item.rootId, item, known);
                extra.archivedPending.push({
                    ownerId: item.ownerId,
                    rootId: item.rootId,
                    chain: ch.length > 0 ? ch : [item.ownerId],
                    archivedChain: confirmed,
                    blocked: b,
                    since: item.since,
                    session: pendingSession(item.ownerId, item, dir, known),
                    directory: dir,
                });
            }
        }
        extra.uncertainPending = remain;
    }

    function chainDeleted(chain) {
        if (!Array.isArray(chain)) {
            return false;
        }
        for (const x of chain) {
            if (deletedIds[x]) {
                return true;
            }
        }
        return false;
    }

    // A confirmed restore revokes every matching live claim synchronously, even when the archive
    // event was missed or the active page read is deferred/failed, and keeps it navigation-only.
    // Archived evidence loses only that restored link: if another archived ancestor remains the
    // row stays in the archived group; otherwise it also becomes navigation-only uncertain.
    // Cached authorization never returns to extra.blocked here; only a fresh validated pending
    // read may populate actionable requests (with a rotated token).
    function restoreArchivedUnder(id) {
        const known = localMap();
        const parents = extra.blockedParents;
        if (!Array.isArray(extra.archivedPending)) {
            extra.archivedPending = [];
        }
        if (!Array.isArray(extra.uncertainPending)) {
            extra.uncertainPending = [];
        }
        for (const item of extra.archivedPending) {
            if (chainHasPendingInfo(item, id)) {
                markItemNeedsValidation(item);
            }
        }
        for (const item of extra.uncertainPending) {
            if (chainHasPendingInfo(item, id)) {
                markItemNeedsValidation(item);
            }
        }
        for (const root of Object.keys(extra.blocked)) {
            const blocked = extra.blocked[root];
            if (blocked == null || typeof blocked !== "object") {
                continue;
            }
            const ownerId = typeof blocked.sessionId === "string" ? blocked.sessionId : root;
            const matches = root === id || ownerId === id
                || (typeof blocked.sessionId === "string" && chainContains(blocked.sessionId, id, known, parents))
                || (typeof root === "string" && chainContains(root, id, known, parents));
            if (!matches) {
                continue;
            }
            markNeedsValidation(blocked.kind, blocked.sessionId, blocked.id);
            delete extra.blocked[root];
            markResolved(root);
            markResolved(ownerId);
            const chain = chainOf(ownerId, known, parents).chain;
            const fullChain = chain.length > 0 ? chain : [ownerId];
            if (chainDeleted(fullChain)) {
                continue;
            }
            const exists = extra.uncertainPending.some(function (other) {
                return samePendingBlocked(other && other.blocked, blocked);
            });
            if (exists) {
                continue;
            }
            const owner = localSession(ownerId, known);
            const dir = pendingDirectory(ownerId, root, { blocked: blocked }, known);
            const session = pendingSession(ownerId, null, dir, known);
            const since = owner != null ? firstSet(owner.updated, owner.created, 0) : firstSet(session.updated, session.created, 0);
            extra.uncertainPending.push({
                ownerId: ownerId,
                rootId: root,
                chain: fullChain,
                blocked: blocked,
                since: since,
                session: session,
                directory: dir,
            });
        }
        const rest = [];
        for (const item of extra.archivedPending) {
            if (!chainHasPendingInfo(item, id)) {
                rest.push(item);
                continue;
            }
            const list = Array.isArray(item.archivedChain) && item.archivedChain.length > 0 ? item.archivedChain : [item.ownerId];
            const left = list.filter(function (x) {
                return x !== id && !unarchivedIds[x] && !deletedIds[x];
            });
            if (left.length > 0) {
                item.archivedChain = left;
                rest.push(item);
                continue;
            }
            const chain = Array.isArray(item.chain) && item.chain.length > 0 ? item.chain : chainOf(item.ownerId, known, parents).chain;
            if (chainDeleted(chain)) {
                continue;
            }
            const b = item.blocked;
            if (b == null || typeof b !== "object") {
                continue;
            }
            const exists = extra.uncertainPending.some(function (other) {
                return samePendingBlocked(other && other.blocked, b);
            });
            if (!exists) {
                const dir = pendingDirectory(item.ownerId, item.rootId, item, known);
                extra.uncertainPending.push({
                    ownerId: item.ownerId,
                    rootId: item.rootId,
                    chain: chain.length > 0 ? chain : [item.ownerId],
                    blocked: b,
                    since: item.since,
                    session: pendingSession(item.ownerId, item, dir, known),
                    directory: dir,
                });
            }
        }
        extra.archivedPending = rest;
    }

    // Offline revokes every authoritative live claim at once, keeping its owner navigation-only
    // until a fresh connected read confirms a new authorization. Pre-disconnect callbacks and
    // drafts stay inert; the same-scope draft is restored only under the new binding.
    function revokeAllLive() {
        // Disconnect revokes every live claim, including drafts hidden behind a displaced
        // sibling; fail closed until fresh reads and per-draft recovery gates cover them all.
        requireValidationAll = true;
        const known = localMap();
        const parents = extra.blockedParents;
        if (!Array.isArray(extra.archivedPending)) {
            extra.archivedPending = [];
        }
        if (!Array.isArray(extra.uncertainPending)) {
            extra.uncertainPending = [];
        }
        for (const item of extra.archivedPending) {
            markItemNeedsValidation(item);
        }
        for (const item of extra.uncertainPending) {
            markItemNeedsValidation(item);
        }
        for (const root of Object.keys(extra.blocked)) {
            const blocked = extra.blocked[root];
            if (blocked == null || typeof blocked !== "object") {
                continue;
            }
            markNeedsValidation(blocked.kind, blocked.sessionId, blocked.id);
            delete extra.blocked[root];
            const ownerId = typeof blocked.sessionId === "string" ? blocked.sessionId : root;
            markResolved(root);
            markResolved(ownerId);
            const chain = chainOf(ownerId, known, parents).chain;
            const fullChain = chain.length > 0 ? chain : [ownerId];
            if (chainDeleted(fullChain)) {
                continue;
            }
            const exists = extra.uncertainPending.some(function (other) {
                return samePendingBlocked(other && other.blocked, blocked);
            });
            if (exists) {
                continue;
            }
            const owner = localSession(ownerId, known);
            const dir = pendingDirectory(ownerId, root, { blocked: blocked }, known);
            const session = pendingSession(ownerId, null, dir, known);
            const since = owner != null ? firstSet(owner.updated, owner.created, 0) : firstSet(session.updated, session.created, 0);
            extra.uncertainPending.push({
                ownerId: ownerId,
                rootId: root,
                chain: fullChain,
                blocked: blocked,
                since: since,
                session: session,
                directory: dir,
            });
        }
    }

    function dropBlockedUnder(id) {
        const roots = Object.keys(extra.blocked);
        const known = localMap();
        const parents = extra.blockedParents;
        for (const root of roots) {
            const blocked = extra.blocked[root];
            if (root === id || (blocked && blocked.sessionId && chainContains(blocked.sessionId, id, known, parents))) {
                delete extra.blocked[root];
            }
        }
        dropArchivedUnder(id);
    }

    // Permission scope lines are shown whole or not at all: short, single-line, visible text only.
    const MAX_SCOPE_LINES = 8;
    const MAX_SCOPE_LINE = 160;

    function safeScopeText(value) {
        if (typeof value !== "string") {
            return false;
        }
        if (value.length === 0 || value.length > MAX_SCOPE_LINE) {
            return false;
        }
        if (value.trim() !== value || value.trim() === "") {
            return false;
        }
        for (let i = 0; i < value.length; i++) {
            const code = value.charCodeAt(i);
            if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
                return false;
            }
            if (code === 0x00ad || code === 0x061c || code === 0x180e) {
                return false;
            }
            if (code === 0x2028 || code === 0x2029) {
                return false;
            }
            if (code >= 0x202a && code <= 0x202e) {
                return false;
            }
            if (code >= 0x2060 && code <= 0x206f) {
                return false;
            }
            if (code >= 0x200b && code <= 0x200f) {
                return false;
            }
            if (code === 0xfeff || (code >= 0xfff9 && code <= 0xfffb)) {
                return false;
            }
        }
        return true;
    }

    function permissionOf(item) {
        if (str(item.id) == null) {
            return null;
        }
        const id = item.id;
        const sessionId = item.sessionID;
        const review = function () {
            return {
                kind: "permission",
                id: id,
                sessionId: sessionId,
                text: "",
                input: [],
                reviewOnly: true,
                scopeKey: canonicalJson({ reviewOnly: true }),
            };
        };
        // Canonical action and resources only; the raw message is never a substitute or preview.
        if (!safeScopeText(item.action)) {
            return review();
        }
        if (!Array.isArray(item.resources) || item.resources.length === 0) {
            return review();
        }
        for (const r of item.resources) {
            if (!safeScopeText(r)) {
                return review();
            }
        }
        // JSON strings/arrays keep action and resource boundaries unambiguous (a resource with a
        // comma is never the same display or scope as two resources).
        const text = JSON.stringify(item.action) + ": " + JSON.stringify(item.resources);
        if (!safeScopeText(text)) {
            return review();
        }
        // Persistent scope must be present and completely disclosed.
        if (!Array.isArray(item.save)) {
            return review();
        }
        for (const s of item.save) {
            if (!safeScopeText(s)) {
                return review();
            }
        }
        const lines = [];
        const input = [];
        if (item.metadata !== undefined) {
            const meta = item.metadata;
            if (meta == null || typeof meta !== "object" || Array.isArray(meta)) {
                return review();
            }
            for (const k of Object.keys(meta)) {
                // Unknown metadata could carry arguments the card cannot show: fail closed.
                if (k !== "input") {
                    return review();
                }
            }
            if (Object.prototype.hasOwnProperty.call(meta, "input")) {
                const args = meta.input;
                if (args == null || typeof args !== "object" || Array.isArray(args)) {
                    return review();
                }
                const keys = Object.keys(args).sort();
                for (const k of keys) {
                    if (!safeScopeText(k)) {
                        return review();
                    }
                    const v = args[k];
                    if (typeof v === "string") {
                        if (!safeScopeText(v)) {
                            return review();
                        }
                    } else if (typeof v === "number") {
                        if (!Number.isFinite(v)) {
                            return review();
                        }
                    } else if (typeof v === "boolean") {
                        // Kept typed in the scope identity and rendered by JSON.
                    } else {
                        // Nested, null or otherwise unsafe argument data is never shown partially.
                        return review();
                    }
                    input.push([k, v]);
                    const line = JSON.stringify([k, v]);
                    if (!safeScopeText(line)) {
                        return review();
                    }
                    lines.push(line);
                }
            }
        }
        const saveLine = "save: " + JSON.stringify(item.save);
        if (!safeScopeText(saveLine)) {
            return review();
        }
        lines.push(saveLine);
        if (lines.length > MAX_SCOPE_LINES) {
            return review();
        }
        return {
            kind: "permission",
            id: id,
            sessionId: sessionId,
            text: text,
            input: lines,
            reviewOnly: false,
            scopeKey: canonicalJson({
                action: item.action,
                resources: item.resources.slice(),
                input: input,
                save: item.save.slice(),
            }),
        };
    }

    // A pending form, as Rune's dock reads it: its shown fields, each a short header (`title`) over
    // the question (`description`), with its options.
    function questionOf(item) {
        if (str(item.id) == null || (item.state && typeof item.state === "object" && item.state.status != null && item.state.status !== "pending")) {
            return null;
        }
        const fields = [];
        const source = Array.isArray(item.fields) ? item.fields : [];
        for (const f of source) {
            if (f == null || typeof f !== "object" || f.hidden === true || f.type === "external" || str(f.key) == null) {
                continue;
            }
            const options = [];
            const rawOptions = Array.isArray(f.options) ? f.options : [];
            for (const o of rawOptions) {
                if (o != null && typeof o === "object" && (str(o.value) || str(o.label))) {
                    const value = str(o.value) || str(o.label);
                    options.push({ value: value, label: str(o.label) || value, description: str(o.description) });
                } else if (typeof o === "string") {
                    options.push({ value: o, label: o });
                }
            }
            let kind = "text";
            if (f.type === "boolean") {
                kind = "boolean";
            } else if (f.type === "number" || f.type === "integer") {
                kind = "number";
            } else if (f.type === "multiselect") {
                kind = "multi";
            }
            fields.push({
                key: f.key,
                title: str(f.title) || "",
                description: str(f.description) || "",
                kind: kind,
                options: options,
                custom: f.custom === true,
                required: f.required === true,
            });
        }
        const first = fields[0];
        // A form with no supported field cannot be answered here; do not make it urgent.
        if (first == null) {
            return null;
        }
        const text = (first.description !== "" ? first.description : first.title) || str(item.title) || "";
        const fieldsKey = fields.map(function (f) {
            return [f.key, f.title, f.description, f.kind, f.custom ? 1 : 0, f.required ? 1 : 0, f.options.map(function (o) { return [o.value, o.label, o.description || ""]; })];
        });
        return {
            kind: "question",
            id: item.id,
            sessionId: item.sessionID,
            title: str(item.title) || "",
            text: text,
            fields: fields,
            scopeKey: canonicalJson({ title: str(item.title) || "", fields: fieldsKey }),
        };
    }

    async function readOnce() {
        const at = System.Now();
        const readSeq = liveSeq;
        const readConn = connectionSeq;
        const readConnected = connected;
        const json = await get("/api/session?limit=" + READ_LIMIT + "&order=desc&archived=false");
        if (json == null || typeof json !== "object" || !Array.isArray(json.data)) {
            partial = true;
            recompute(true);
            return;
        }
        if (!readConnected || !connected || readConn !== connectionSeq) {
            // A read begun before offline or another connection epoch never publishes state.
            partial = true;
            recompute(true);
            return;
        }
        const reads = dict();
        const pageParents = dict();
        const parents = dict();
        const priorParents = extra.blockedParents;
        if (priorParents != null && typeof priorParents === "object") {
            for (const id of Object.keys(priorParents)) {
                if (typeof priorParents[id] === "string") {
                    parents[id] = priorParents[id];
                }
            }
        }
        const ids = dict();
        let cutoff = Infinity;
        for (const s of json.data) {
            if (s != null && typeof s === "object" && typeof s.id === "string") {
                const t = s.time && typeof s.time === "object" ? s.time : {};
                ids[s.id] = true;
                cutoff = Math.min(cutoff, num(t.updated) != null ? num(t.updated) : cutoff);
                reads[s.id] = { idle: num(t.idle), viewed: num(t.viewed), busy: num(t.busy) };
                if (typeof s.parentID === "string") {
                    pageParents[s.id] = s.parentID;
                    parents[s.id] = s.parentID;
                } else {
                    // The fresh page shows this session as a root; do not let an older link linger.
                    delete parents[s.id];
                }
            }
        }
        const complete = json.data.length < READ_LIMIT;
        const known = localMap();

        // Reconcile event overrides against reads begun after the event. A read begun before the
        // event is stale for it; an authoritative contradiction gets one read of grace, and a
        // partial omission is never proof.
        for (const id of Object.keys(archivedIds)) {
            const entry = archivedIds[id];
            if (!entry || entry.seq > readSeq) {
                continue;
            }
            if (ids[id]) {
                if (entry.seen > 0) {
                    delete archivedIds[id];
                } else {
                    entry.seen = 1;
                }
            }
        }
        for (const id of Object.keys(unarchivedIds)) {
            const entry = unarchivedIds[id];
            if (!entry || entry.seq > readSeq) {
                continue;
            }
            if (ids[id]) {
                delete unarchivedIds[id];
            } else if (complete) {
                const s = localSession(id, known);
                if (s != null && num(s.created) != null && num(s.created) > at - 5000) {
                    continue;
                }
                if (entry.seen > 0) {
                    delete unarchivedIds[id];
                } else {
                    entry.seen = 1;
                }
            }
        }
        for (const id of Object.keys(deletedIds)) {
            const entry = deletedIds[id];
            if (!entry || entry.seq > readSeq) {
                continue;
            }
            if (ids[id]) {
                if (entry.seen > 0) {
                    delete deletedIds[id];
                } else {
                    entry.seen = 1;
                }
            }
        }
        extra.reads = reads;
        extra.live = {
            ids: ids,
            at: at,
            complete: complete,
            cutoff: cutoff === Infinity ? 0 : cutoff,
            archived: archivedIds,
            unarchived: unarchivedIds,
            deleted: deletedIds,
        };
        recompute();

        // The folders to ask for pending questions and permissions, in priority order: event and
        // known-waiting directories first, then recent roots of the active page. Only one
        // location is ever queried at a time per folder, and the fan-out is bounded.
        let nextPartial = !complete;
        const dirs = [];
        const seen = dict();
        let truncated = false;
        function want(dir) {
            if (typeof dir !== "string" || dir === "" || seen[dir]) {
                return;
            }
            if (dirs.length < MAX_DIRS) {
                seen[dir] = true;
                dirs.push(dir);
            } else {
                truncated = true;
            }
        }
        const priority = eventDirs.slice();
        eventDirs = [];
        for (const dir of priority) {
            want(dir);
        }
        const knownNow = localMap();
        const localHeld = Sessions.List({ server: "local" });
        if (Array.isArray(localHeld)) {
            for (const s of localHeld) {
                if (s != null && typeof s === "object" && s.serverId === "local" && (s.status === "waiting-permission" || s.status === "waiting-question")) {
                    const dir = typeof s.directory === "string" && s.directory !== "" ? s.directory : s.location && typeof s.location === "object" ? s.location.directory : null;
                    want(dir);
                }
            }
        }
        for (const root of Object.keys(extra.blocked)) {
            const b = extra.blocked[root];
            if (b && typeof b.sessionId === "string") {
                want(sessionDir(b.sessionId, knownNow));
            }
        }
        for (const item of Array.isArray(extra.archivedPending) ? extra.archivedPending : []) {
            if (item && item.session != null && typeof item.session.directory === "string" && item.session.directory !== "") {
                want(item.session.directory);
            }
            if (item && typeof item.ownerId === "string") {
                want(sessionDir(item.ownerId, knownNow));
            }
        }
        for (const item of Array.isArray(extra.uncertainPending) ? extra.uncertainPending : []) {
            if (item && typeof item.directory === "string" && item.directory !== "") {
                want(item.directory);
            }
            if (item && item.session != null && typeof item.session.directory === "string" && item.session.directory !== "") {
                want(item.session.directory);
            }
        }
        for (const e of sections.needs) {
            if (e.session.serverId === "local") {
                want(e.session.directory);
            }
        }
        for (const e of sections.archivedPending || []) {
            if (e.session && e.session.serverId === "local") {
                want(e.session.directory);
            }
        }
        for (const s of json.data) {
            if (s != null && typeof s === "object" && s.parentID == null && s.location && typeof s.location === "object") {
                want(s.location.directory);
            }
        }
        if (truncated) {
            nextPartial = true;
        }
        const results = await Promise.all(dirs.map(async function (dir) {
            const permsJson = await get("/api/permission/request" + location(dir));
            const permsOk = permsJson != null && typeof permsJson === "object" && Array.isArray(permsJson.data);
            const formsJson = await get("/api/form" + location(dir));
            const formsOk = formsJson != null && typeof formsJson === "object" && Array.isArray(formsJson.data);
            return {
                dir: dir,
                perms: permsOk ? permsJson.data : [],
                forms: formsOk ? formsJson.data : [],
                permsOk: permsOk,
                formsOk: formsOk,
                bad: !permsOk || !formsOk,
            };
        }));
        const resultByDir = dict();
        for (const r of results) {
            resultByDir[r.dir] = r;
            if (r.bad) {
                nextPartial = true;
            }
        }
        function covered(dir, kind) {
            if (typeof dir !== "string" || dir === "") {
                return false;
            }
            const r = resultByDir[dir];
            if (r == null) {
                return false;
            }
            return kind === "permission" ? r.permsOk : r.formsOk;
        }
        // A read begun before a restore cannot negatively reconcile that restored chain: a
        // covered empty result from it retains the row and keeps coverage partial until a fresh
        // read begun after the restore answers.
        function coveredReconciles(dir, kind, chain) {
            if (!covered(dir, kind)) {
                return false;
            }
            if (restoredAfter(chain, readSeq)) {
                nextPartial = true;
                return false;
            }
            return true;
        }

        // Collect every pending request once, permissions before forms so a live root always
        // prefers a permission, then hydrate missing ancestry, revalidate ALL staged candidates
        // synchronously with the latest event state after the last await, and only then publish.
        const candidates = [];
        const added = dict();
        function addCandidate(item, kind, dir) {
            if (item == null || typeof item !== "object" || str(item.sessionID) == null || str(item.id) == null) {
                return;
            }
            const entry = kind === "permission" ? permissionOf(item) : questionOf(item);
            if (entry == null || str(entry.sessionId) == null || str(entry.id) == null) {
                return;
            }
            entry.directory = typeof dir === "string" ? dir : "";
            const key = requestKey(kind, entry.sessionId, entry.id);
            if (replied[key]) {
                // A confirmed tombstone never resurrects from a stale page or duplicate candidate.
                return;
            }
            if (added[key]) {
                return;
            }
            added[key] = true;
            candidates.push({ kind: kind, entry: entry, dir: dir, key: key });
        }
        for (const r of results) {
            if (!r.permsOk) {
                continue;
            }
            for (const item of r.perms) {
                addCandidate(item, "permission", r.dir);
            }
        }
        for (const r of results) {
            if (!r.formsOk) {
                continue;
            }
            for (const item of r.forms) {
                addCandidate(item, "question", r.dir);
            }
        }

        const revalidateKnown = localMap();
        const details = dict();
        const budget = { left: MAX_DETAILS };
        for (const c of candidates) {
            if (replied[c.key]) {
                continue;
            }
            await resolveChain(c.entry.sessionId, revalidateKnown, parents, at, details, budget);
        }
        if (!readConnected || !connected || readConn !== connectionSeq) {
            // Offline or reconnected while the pending reads ran: this stale snapshot cannot
            // overwrite the revoked navigation-only state or publish actionable requests.
            partial = true;
            recompute(true);
            return;
        }
        // No awaits below this line: every staged candidate is revalidated synchronously against
        // the latest reply/deletion/archive overrides before any state is published.
        const blocked = dict();
        const archivedPending = [];
        const uncertainPending = [];
        const publishedKeys = dict();
        for (const c of candidates) {
            if (replied[c.key]) {
                continue;
            }
            const entry = c.entry;
            const info = resolveChainSync(entry.sessionId, revalidateKnown, parents, at, details);
            if (info.unresolved || info.deleted) {
                continue;
            }
            const detail = details[entry.sessionId];
            const owner = localSession(entry.sessionId, revalidateKnown);
            const session = owner != null ? owner : detail != null && detail.info != null ? sessionFromDetail(detail.info, entry.sessionId, c.dir) : stubOwner(entry.sessionId, c.dir);
            const since = owner != null ? firstSet(owner.updated, owner.created, 0) : firstSet(session.updated, session.created, 0);
            if (info.unknown) {
                // Uncertain archive visibility is navigation-only and never enters the archive
                // group; at most one owner row appears, outside archivedPending.
                if (info.root != null) {
                    markResolved(info.root);
                }
                if (!publishedKeys[c.key]) {
                    publishedKeys[c.key] = true;
                    uncertainPending.push({
                        ownerId: entry.sessionId,
                        rootId: info.root,
                        chain: info.chain,
                        blocked: entry,
                        since: since,
                        session: session,
                        directory: c.dir,
                    });
                }
                nextPartial = true;
                continue;
            }
            if (info.archived) {
                if (info.root != null) {
                    markResolved(info.root);
                }
                if (!publishedKeys[c.key]) {
                    publishedKeys[c.key] = true;
                    archivedPending.push({
                        ownerId: entry.sessionId,
                        rootId: info.root,
                        chain: info.chain,
                        archivedChain: info.archivedChain,
                        blocked: entry,
                        since: since,
                        session: session,
                        directory: c.dir,
                    });
                }
                continue;
            }
            if (restoredAfter(info.chain, readSeq)) {
                // This read began before a restore event: keep the candidate navigation-only and
                // partial until a read begun after the restore confirms it.
                if (info.root != null) {
                    markResolved(info.root);
                }
                if (!publishedKeys[c.key]) {
                    publishedKeys[c.key] = true;
                    uncertainPending.push({
                        ownerId: entry.sessionId,
                        rootId: info.root,
                        chain: info.chain,
                        blocked: entry,
                        since: since,
                        session: session,
                        directory: c.dir,
                    });
                }
                nextPartial = true;
                continue;
            }
            if (info.root == null) {
                continue;
            }
            const root = info.root;
            unmarkResolved(root);
            unmarkResolved(entry.sessionId);
            if (needsValidation[c.key] != null || requireValidationAll) {
                entry.requiresCheck = true;
                rememberValidationKey(c.key);
            }
            if (blocked[root] == null) {
                const carried = carryAuthorization(entry, extra.blocked[root]);
                // A recovered draft, including a hidden displaced sibling's, always needs fresh
                // validation even when its former live claim was never the one marked.
                if (!carried && draftHasContent(c.key)) {
                    entry.requiresCheck = true;
                    rememberValidationKey(c.key);
                }
                blocked[root] = entry;
                publishedKeys[c.key] = true;
            } else if (blocked[root].kind !== "permission" && entry.kind === "permission") {
                const priorKey = requestKey(blocked[root].kind, blocked[root].sessionId, blocked[root].id);
                delete publishedKeys[priorKey];
                carryAuthorization(entry, extra.blocked[root]);
                blocked[root] = entry;
                publishedKeys[c.key] = true;
            }
        }

        // Failed or truncated directory reads cannot authoritatively reconcile earlier pending
        // requests: retain those unresolved rows as navigation-only (or in the archived group,
        // which is navigation-only already) instead of erasing them until a covered read answers.
        function pendingDir(ownerId, rootId, explicitDir) {
            if (typeof explicitDir === "string" && explicitDir !== "") {
                return explicitDir;
            }
            const ownerDir = sessionDir(ownerId, revalidateKnown);
            if (ownerDir != null) {
                return ownerDir;
            }
            if (typeof rootId === "string") {
                return sessionDir(rootId, revalidateKnown);
            }
            return null;
        }
        for (const root of Object.keys(extra.blocked)) {
            const b = extra.blocked[root];
            if (b == null || typeof b !== "object") {
                continue;
            }
            const key = requestKey(b.kind, b.sessionId, b.id);
            if (publishedKeys[key] || replied[key]) {
                continue;
            }
            const dir = pendingDir(b.sessionId, root, typeof b.directory === "string" && b.directory !== "" ? b.directory : null);
            const chain = chainOf(b.sessionId, revalidateKnown, extra.blockedParents).chain;
            if (coveredReconciles(dir, b.kind, chain)) {
                continue;
            }
            publishedKeys[key] = true;
            nextPartial = true;
            const owner = localSession(b.sessionId, revalidateKnown);
            const session = owner != null ? owner : stubOwner(b.sessionId, dir);
            const since = owner != null ? firstSet(owner.updated, owner.created, 0) : firstSet(session.updated, session.created, 0);
            uncertainPending.push({
                ownerId: b.sessionId,
                rootId: root,
                chain: chain,
                blocked: b,
                since: since,
                session: session,
                directory: dir || session.directory || "",
            });
        }
        for (const item of Array.isArray(extra.archivedPending) ? extra.archivedPending : []) {
            const b = item && item.blocked;
            if (b == null || typeof b !== "object") {
                continue;
            }
            const key = requestKey(b.kind, b.sessionId, b.id);
            if (publishedKeys[key] || replied[key]) {
                continue;
            }
            const dir = pendingDir(item.ownerId, item.rootId, typeof item.directory === "string" && item.directory !== "" ? item.directory : item.session != null ? item.session.directory : null);
            const chain = Array.isArray(item.chain) ? item.chain : chainOf(item.ownerId, revalidateKnown, extra.blockedParents).chain;
            if (coveredReconciles(dir, b.kind, chain)) {
                continue;
            }
            publishedKeys[key] = true;
            nextPartial = true;
            archivedPending.push(item);
        }
        for (const item of Array.isArray(extra.uncertainPending) ? extra.uncertainPending : []) {
            const b = item && item.blocked;
            if (b == null || typeof b !== "object") {
                continue;
            }
            const key = requestKey(b.kind, b.sessionId, b.id);
            if (publishedKeys[key] || replied[key]) {
                continue;
            }
            const dir = pendingDir(item.ownerId, item.rootId, typeof item.directory === "string" && item.directory !== "" ? item.directory : item.session != null ? item.session.directory : null);
            const chain = Array.isArray(item.chain) ? item.chain : chainOf(item.ownerId, revalidateKnown, extra.blockedParents).chain;
            if (coveredReconciles(dir, b.kind, chain)) {
                continue;
            }
            publishedKeys[key] = true;
            nextPartial = true;
            uncertainPending.push(item);
        }
        extra.blocked = blocked;
        extra.archivedPending = archivedPending;
        extra.uncertainPending = uncertainPending;
        // Persist only the links this snapshot needs: the fresh page's parent links plus every
        // published or retained pending chain, including detail-only ancestry hydrated by this
        // or an earlier read. Failed directory reads therefore keep their full chains.
        const persistedParents = dict();
        for (const id of Object.keys(pageParents)) {
            persistedParents[id] = pageParents[id];
        }
        const keepParent = function (id) {
            if (typeof id === "string" && persistedParents[id] == null && typeof parents[id] === "string") {
                persistedParents[id] = parents[id];
            }
        };
        const keepChain = function (ids) {
            if (!Array.isArray(ids)) {
                return;
            }
            for (const x of ids) {
                keepParent(x);
            }
        };
        for (const root of Object.keys(blocked)) {
            const b = blocked[root];
            if (b == null || typeof b !== "object") {
                continue;
            }
            keepParent(root);
            keepParent(b.sessionId);
            keepChain(chainOf(b.sessionId, revalidateKnown, parents).chain);
        }
        for (const item of archivedPending) {
            if (item == null || typeof item !== "object") {
                continue;
            }
            keepChain(item.chain);
            keepParent(item.ownerId);
            keepParent(item.rootId);
            if (item.blocked != null) {
                keepParent(item.blocked.sessionId);
            }
        }
        for (const item of uncertainPending) {
            if (item == null || typeof item !== "object") {
                continue;
            }
            keepChain(item.chain);
            keepParent(item.ownerId);
            keepParent(item.rootId);
            if (item.blocked != null) {
                keepParent(item.blocked.sessionId);
            }
        }
        extra.blockedParents = persistedParents;
        partial = localDenied || nextPartial;
        if (!localDenied && !nextPartial && !validationOverflow) {
            requireValidationAll = false;
        }
        recompute();
    }

    // One read at a time: a read asked for while one runs runs once more after it.
    let reading = "idle";
    function read() {
        if (!connected) {
            partial = true;
            recompute(true);
            return;
        }
        if (reading !== "idle") {
            reading = "again";
            return;
        }
        reading = "running";
        task.spawn(async function () {
            while (true) {
                reading = "running";
                try {
                    await readOnce();
                } catch (_err) {
                    // The next burst or the next open reads again.
                    partial = true;
                }
                if (reading !== "again") {
                    break;
                }
            }
            reading = "idle";
            recompute(true);
        });
    }

    // A burst of the server's events reads once, SETTLE after the first.
    let settling = false;
    function readSoon() {
        if (settling) {
            return;
        }
        settling = true;
        task.delay(SETTLE, function () {
            settling = false;
            read();
        });
    }
    // Event subscriptions are explicitly local: the default event server is the active server,
    // so a remote-only window must never route local state changes through it. Payloads are
    // treated as untrusted and each event type validates its own ids.
    function localEvent(event) {
        return event != null && typeof event === "object" && event.serverId === "local" && typeof event.type === "string" && event.data != null && typeof event.data === "object";
    }

    function sessionLifecycle(name) {
        subscribeLocal(name, function (event) {
            if (!localEvent(event) || event.type !== name) {
                return;
            }
            const data = event.data;
            let id = null;
            if (name === "session.archived" || name === "session.unarchived" || name === "session.deleted" || name === "session.created") {
                id = str(data.sessionID);
                if (id == null) {
                    return;
                }
            } else {
                // Read-triggering events still reject a malformed id when one is sent.
                if (data.sessionID !== undefined && str(data.sessionID) == null) {
                    return;
                }
                id = str(data.sessionID);
            }
            if (name === "session.archived") {
                recordOverride(archivedIds, unarchivedIds, id);
                archivePendingUnder(id);
                rememberDir(sessionDir(id, localMap()));
                recompute(true);
            } else if (name === "session.unarchived") {
                recordOverride(unarchivedIds, archivedIds, id);
                restoreArchivedUnder(id);
                rememberDir(sessionDir(id, localMap()));
                recompute(true);
            } else if (name === "session.deleted") {
                recordOverride(deletedIds, archivedIds, id);
                delete unarchivedIds[id];
                dropBlockedUnder(id);
                recompute(true);
            } else if (name === "session.created") {
                delete deletedIds[id];
                unmarkResolved(id);
            }
            readSoon();
        });
    }
    for (const name of LIFECYCLE_EVENTS) {
        sessionLifecycle(name);
    }

    // Execution events carry no state we apply directly; validate their local session id before
    // asking for a fresh read, and reject prefix lookalikes.
    subscribeLocal("session.execution.", function (event) {
        if (!localEvent(event) || event.type.indexOf("session.execution.") !== 0 || event.type.length <= "session.execution.".length) {
            return;
        }
        if (str(event.data.sessionID) == null) {
            return;
        }
        readSoon();
    });

    subscribeLocal("permission.", function (event) {
        if (!localEvent(event)) {
            return;
        }
        const data = event.data;
        if (event.type === "permission.asked") {
            const sessionId = str(data.sessionID);
            if (sessionId == null || str(data.id) == null) {
                return;
            }
            unmarkResolvedChain(sessionId);
            rememberDir(sessionDir(sessionId, localMap()));
            readSoon();
        } else if (event.type === "permission.replied") {
            const sessionId = str(data.sessionID);
            const requestId = str(data.requestID);
            if (sessionId == null || requestId == null) {
                return;
            }
            expirePending("permission", sessionId, requestId);
            readSoon();
        }
    });

    subscribeLocal("form.", function (event) {
        if (!localEvent(event)) {
            return;
        }
        const data = event.data;
        if (event.type === "form.created") {
            const form = data.form;
            if (form == null || typeof form !== "object" || str(form.id) == null || str(form.sessionID) == null) {
                return;
            }
            unmarkResolvedChain(form.sessionID);
            rememberDir(sessionDir(form.sessionID, localMap()));
            readSoon();
        } else if (event.type === "form.replied" || event.type === "form.cancelled") {
            const sessionId = str(data.sessionID);
            const id = str(data.id);
            if (sessionId == null || id == null) {
                return;
            }
            expirePending("question", sessionId, id);
            readSoon();
        }
    });

    // Server.Connected is a signal, not an event: offline revokes actionable authority at once and
    // fences reads in flight; a reconnect always refreshes from a new authoritative read. A host
    // without the signal keeps normal live behavior.
    try {
        const connection = Server.Connected;
        if (connection != null && typeof connection.Connect === "function") {
            connection.Connect(function (on) {
                if (on === false) {
                    connected = false;
                    connectionSeq += 1;
                    revokeAllLive();
                    partial = true;
                    recompute(true);
                } else if (on === true) {
                    const was = connected;
                    connected = true;
                    connectionSeq += 1;
                    if (!was) {
                        partial = true;
                        recompute(true);
                    }
                    read();
                }
            });
        }
    } catch (_err) {
        // A missing or refused connection signal cannot fail registration.
    }

    // -----------------------------------------------------------------------------------------
    // The popover.

    // The handles for the plugin-drawn buttons, so the age tick can ask the host to draw one
    // again after its popover closes.
    let headerSlot = null;
    let sidebarSlot = null;
    let titlebarSlot = null;

    // While the popover shows, its ages tick.
    let ticking = false;
    function tick() {
        if (ticking) {
            return;
        }
        ticking = true;
        task.spawn(async function () {
            let since = 0;
            while (true) {
                await task.wait(1);
                if (!Popover.IsOpen(POPOVER)) {
                    // The host dismisses on Esc or a click elsewhere with no plugin callback.
                    // Older compatible Rune builds may cache the containing chrome without the
                    // popover state, so ask for a render of the visible button. That render reads
                    // IsOpen outside the memo, so the button's own memo stays authoritative and
                    // the selected ink drops even when the surrounding chrome is cached.
                    if (shows("header") && headerSlot) {
                        headerSlot.Refresh();
                    }
                    if (shows("sidebar") && sidebarSlot) {
                        sidebarSlot.Refresh();
                    }
                    if (shows("sidebar") && titlebarSlot) {
                        titlebarSlot.Refresh();
                    }
                    break;
                }
                since += 1;
                // Every second while a run under a minute old shows its seconds, else every 20.
                let fresh = false;
                const nowAt = System.Now();
                for (const e of sections.working) {
                    if (nowAt - e.since < 60000) {
                        fresh = true;
                        break;
                    }
                }
                if (fresh || since >= 20) {
                    since = 0;
                    changed.Fire();
                }
            }
            ticking = false;
        });
    }

    // A click passes its button's key for focus restoration. The shortcut still works when no
    // button is visible, using the always-drawn anchor for the chosen side of the window.
    //
    // A sidebar press anchors to the header slot's trailing edge, so the popover opens beside
    // the sidebar rather than over its list. The host flips and fits it in a narrow window.
    function toggle(anchorKey) {
        if (Dialog.AnyOpen()) {
            return;
        }
        const opening = !Popover.IsOpen(POPOVER);
        hoverStep({ type: "reset" });
        keyboardIn = null;
        if (opening) {
            filter.SetText("");
            recompute(true);
            read();
        }
        let anchor = anchorKey;
        if (anchor == null && shows("rune")) {
            // Rune relocates its own item when the tab layout changes.
            anchor = "plugin-titlebar-" + ctx.id + "." + ITEM;
        }
        // Only a press anchors to the sidebar edge: a press can only come from a button that is
        // mounted, so its edge box is on screen. A shortcut has no such proof and the contract
        // exposes no navigation-sidebar visibility query, so it always uses the always-drawn
        // overlay anchor. That anchor is safe whether the sidebar is shown, collapsed, or gone.
        const pressedButton = anchor === SIDEBAR_TRIGGER;
        if (pressedButton) {
            Popover.Toggle({
                id: POPOVER,
                // The header slot's trailing edge, not the button's own right edge (32 pt in,
                // which would open over the list). Not a confirmed divider position: the
                // contract exposes no sidebar width, so the gap is the same one the other
                // placements use.
                anchorKey: SIDEBAR_EDGE,
                triggerKey: SIDEBAR_TRIGGER,
                side: "right",
                align: "start",
                gap: 6,
            });
        } else {
            // The sidebar placement keeps its room for the reply card on the list's right, so the
            // shortcut's popover starts at its anchor's top-left rather than ending at it; the
            // list then begins at the anchor and the room extends away from the sidebar. The
            // layout decides this, not whether the button currently shows: a hidden button keeps
            // the sidebar layout, and the shortcut still opens from its always-drawn anchor.
            Popover.Toggle({
                id: POPOVER,
                anchorKey: anchor == null ? SHORTCUT_ANCHOR : anchor,
                triggerKey: anchor ?? undefined,
                side: "bottom",
                align: sidebarLayout() ? "start" : "end",
                gap: 6,
            });
        }
        if (opening) {
            tick();
            popoverFocus += 1;
            const mine = popoverFocus;
            task.defer(function () {
                if (mine !== popoverFocus || !Popover.IsOpen(POPOVER)) {
                    return;
                }
                filter.Focus();
            });
        } else {
            popoverFocus += 1;
        }
    }

    function open(e) {
        hoverStep({ type: "reset" });
        const session = e != null && e.session != null ? e.session : null;
        const blocked = e != null && e.blocked != null && typeof e.blocked === "object" ? e.blocked : null;
        const server = session != null ? str(session.serverId) : undefined;
        // A pending request's direct owner can be a child shown under its root: navigating to the
        // review (or the row) opens that owner session, never the unrelated root.
        const owner = blocked != null ? str(blocked.sessionId) : undefined;
        const id = owner != null ? owner : session != null ? str(session.id) : undefined;
        let opened = null;
        if (server != null && id != null) {
            // The originating server is explicit: never fall back to local for a remote row.
            try {
                opened = Tabs.Open({ server: server, sessionId: id });
            } catch (_err) {
                opened = null;
            }
        }
        if (opened != null && opened !== false) {
            Popover.Close();
        } else {
            // Keep the popover available so the user can try another row.
            Toast.Show({ title: I18n.T("inbox.openFailed"), variant: "error" });
        }
    }

    function query() {
        const text = filter.Text().toLowerCase();
        return text.replace(/^\s+/, "");
    }

    // The sections as the Recent span leaves them: only sessions whose age (the `since` the row
    // shows) is within the chosen days, inclusive. Catch up and Working are always whole, and no
    // session is deleted; a span of 0 lists every recent session.
    function shown() {
        const days = recentDays.Get();
        if (!(days > 0)) {
            return sections;
        }
        const cutoff = System.Now() - days * DAY_MS;
        const recent = [];
        for (const e of sections.recent) {
            if (e.since >= cutoff) {
                recent.push(e);
            }
        }
        return {
            needs: sections.needs,
            archivedPending: sections.archivedPending || [],
            working: sections.working,
            recent: recent,
            unread: sections.unread,
        };
    }

    // The rows the filter leaves, in order.
    function visible() {
        const q = query();
        const sec = shown();
        const out = [];
        for (const group of [sec.needs, sec.archivedPending || [], sec.working, sec.recent]) {
            for (const e of group) {
                if (model.matches(e, q)) {
                    out.push(e);
                }
            }
        }
        return out;
    }

    // The first card the filter leaves, for Enter.
    function first() {
        const q = query();
        const sec = shown();
        for (const group of [sec.needs, sec.archivedPending || [], sec.working, sec.recent]) {
            for (const e of group) {
                if (model.matches(e, q)) {
                    return e;
                }
            }
        }
        return null;
    }

    // The nth filtered row the Catch up group displays, counted from 1. Read at press time so a
    // filter change or a re-sort while the popover is open is never stale.
    function catchUp(n) {
        const q = query();
        let i = 0;
        for (const e of shown().needs) {
            if (model.matches(e, q)) {
                i += 1;
                if (i === n) {
                    return e;
                }
            }
        }
        return null;
    }

    filter.Changed.Connect(function () {
        hoverStep({ type: "reset" });
        changed.Fire();
    });
    // ArrowDown from Filter to the first row, ArrowUp to the last (Filter sits under the list); from
    // there the list's focus group moves between rows.
    function focusRow(e) {
        Layout.Focus("row-" + view.key(e));
    }
    filter.KeyPressed.Connect(function (name) {
        const rows = visible();
        const e = name === "ArrowDown" ? rows[0] : name === "ArrowUp" ? rows[rows.length - 1] : null;
        if (e) {
            focusRow(e);
        }
    });
    filter.Submitted.Connect(function () {
        const e = first();
        if (e) {
            open(e);
        }
    });

    function serverName(k) {
        for (const s of Servers.List()) {
            if (s.key === k && !s.isLocal) {
                return s.name;
            }
        }
        // The app's own server, as its picker names it.
        return I18n.T("server.this");
    }

    // -----------------------------------------------------------------------------------------
    // Replying from the reply card, as Rune's own dock replies.

    // Picks so far, and the question showing, by composite request key (server, kind, session, id).
    // Each draft belongs to one canonical scope: same-scope restore/recovery keeps it, a changed
    // scope or sibling never inherits it.
    const drafts = dict();
    const draftScopes = dict();
    const tabs = dict();
    // Ambiguous POST outcomes stay keyed by full request until an exact successful readback or
    // confirmed resolution; the latest explicit intent invalidates older toast retry actions.
    // Ambiguity and intent have separate bounded lifetimes: evicting an intent never resolves
    // unresolved ambiguity. If the ambiguity bound is reached the gate fails closed globally.
    const ambiguous = dict();
    const ambiguousOrder = [];
    let ambiguousOverflow = false;
    const latestIntent = dict();
    const latestOrder = [];
    let intentSeq = 0;

    function eachTypableField(b, fn) {
        if (b == null || !Array.isArray(b.fields)) {
            return;
        }
        let i = 0;
        for (const f of b.fields) {
            if (reply.typable(f)) {
                const field = answers[i];
                fn(field, f, i);
                i += 1;
            }
        }
    }

    function draftHasContent(key) {
        const draft = drafts[key];
        if (draft == null) {
            return false;
        }
        for (const k of Object.keys(draft.picks)) {
            const picks = draft.picks[k];
            if (Array.isArray(picks) && picks.length > 0) {
                return true;
            }
        }
        for (const k of Object.keys(draft.typed)) {
            const value = draft.typed[k];
            if (typeof value === "string" && value.trim() !== "") {
                return true;
            }
        }
        return false;
    }

    function saveActiveDraft() {
        if (activeAnswerKey == null || activeAnswerQuestion == null) {
            return;
        }
        const draft = drafts[activeAnswerKey];
        if (draft == null) {
            // A cancelled/answered form's draft is already gone; never recreate it.
            return;
        }
        if (typeof activeAnswerScope === "string" && draftScopes[activeAnswerKey] != null && draftScopes[activeAnswerKey] !== activeAnswerScope) {
            // The saved draft belongs to an earlier canonical scope; never copy it forward.
            delete drafts[activeAnswerKey];
            delete draftScopes[activeAnswerKey];
            return;
        }
        if (typeof activeAnswerScope === "string") {
            draftScopes[activeAnswerKey] = activeAnswerScope;
        }
        eachTypableField(activeAnswerQuestion, function (field, f) {
            draft.typed[f.key] = field ? field.Text() : undefined;
        });
    }

    function clearAnswerEditors() {
        bindingAnswers = true;
        try {
            for (let i = 0; i < answers.length; i++) {
                const field = answers[i];
                programmaticValues[i] = "";
                if (field.Text() !== "") {
                    field.SetText("");
                }
            }
        } finally {
            bindingAnswers = false;
        }
    }

    function resetAnswerFieldGenerations() {
        for (let i = 0; i < answerFieldGeneration.length; i++) {
            answerFieldGeneration[i] = -1;
        }
    }

    function disconnectAnswerCallbacks() {
        const holds = answerConnections.splice(0);
        for (const hold of holds) {
            if (hold != null && typeof hold.Disconnect === "function") {
                try {
                    hold.Disconnect();
                } catch (_err) {
                    // A host teardown error must not leave the old binding authoritative.
                }
            }
        }
    }

    function connectAnswerCallbacks(generation) {
        disconnectAnswerCallbacks();
        for (let at = 0; at < answers.length; at++) {
            const field = answers[at];
            const changedConn = field.Changed.Connect(function () {
                onAnswerChanged(field, at, generation);
            });
            if (changedConn != null) {
                answerConnections.push(changedConn);
            }
            const submittedConn = field.Submitted.Connect(function () {
                onAnswerSubmitted(field, at, generation);
            });
            if (submittedConn != null) {
                answerConnections.push(submittedConn);
            }
        }
    }

    function detachAnswers() {
        saveActiveDraft();
        clearAnswerEditors();
        activeAnswerKey = null;
        activeAnswerScope = null;
        activeAnswerAuth = null;
        activeAnswerQuestion = null;
        answerGeneration += 1;
        disconnectAnswerCallbacks();
        resetAnswerFieldGenerations();
    }

    function forgetDraft(key) {
        delete drafts[key];
        delete draftScopes[key];
        delete tabs[key];
        if (activeAnswerKey === key) {
            clearAnswerEditors();
            activeAnswerKey = null;
            activeAnswerScope = null;
            activeAnswerAuth = null;
            activeAnswerQuestion = null;
            answerGeneration += 1;
            disconnectAnswerCallbacks();
            resetAnswerFieldGenerations();
        }
    }

    // The shared editor binding is still attached to the exact current request authority.
    function activeAnswerCurrent() {
        if (!connected || activeAnswerKey == null || activeAnswerQuestion == null) {
            return false;
        }
        if (typeof activeAnswerAuth !== "number" || typeof activeAnswerQuestion.auth !== "number" || activeAnswerQuestion.auth !== activeAnswerAuth) {
            return false;
        }
        if (typeof activeAnswerScope !== "string" || activeAnswerQuestion.scopeKey !== activeAnswerScope) {
            return false;
        }
        return currentEntry("question", activeAnswerQuestion) != null;
    }

    // Bind the shared answer editors to one full request identity. A different question or
    // authorization token clears and rebinds the editors, restoring only that request's saved
    // draft unarmed; no sibling draft or stale binding is exposed.
    function bindAnswers(b) {
        const key = b != null && b.kind === "question" ? entryKey(b) : null;
        const scope = key != null && typeof b.scopeKey === "string" ? b.scopeKey : null;
        const auth = key != null && typeof b.auth === "number" ? b.auth : null;
        if (key === activeAnswerKey && scope === activeAnswerScope && auth === activeAnswerAuth) {
            if (key != null) {
                activeAnswerQuestion = b;
            }
            return;
        }
        if (activeAnswerKey != null) {
            if (activeAnswerKey === key && activeAnswerScope !== scope) {
                // The same request id changed its canonical scope: its old draft is not this request.
                delete drafts[key];
                delete draftScopes[key];
            } else {
                saveActiveDraft();
            }
        }
        clearAnswerEditors();
        disconnectAnswerCallbacks();
        activeAnswerKey = key;
        activeAnswerScope = scope;
        activeAnswerAuth = auth;
        activeAnswerQuestion = key != null ? b : null;
        answerGeneration += 1;
        resetAnswerFieldGenerations();
        if (key == null) {
            return;
        }
        if (drafts[key] != null && draftScopes[key] !== scope) {
            delete drafts[key];
            delete draftScopes[key];
        }
        const draft = drafts[key];
        if (draft != null) {
            draftScopes[key] = scope;
            bindingAnswers = true;
            try {
                eachTypableField(b, function (field, f, idx) {
                    const val = draft.typed[f.key];
                    if (field && typeof val === "string" && val !== "" && field.Text() !== val) {
                        programmaticValues[idx] = val;
                        field.SetText(val);
                    }
                });
            } finally {
                bindingAnswers = false;
            }
        }
        connectAnswerCallbacks(answerGeneration);
    }

    function tabOf(b) {
        const k = entryKey(b);
        const tab = k != null ? tabs[k] || 1 : 1;
        return Math.min(Math.max(tab, 1), Math.max(1, b.fields.length));
    }

    function setTab(b, tab) {
        const k = entryKey(b);
        if (k == null) {
            return;
        }
        tabs[k] = Math.min(Math.max(tab, 1), Math.max(1, b.fields.length));
        changed.Fire();
    }

    // The answer field of question `f`: one per question that takes typing, in order.
    function typedIndex(b, f) {
        let i = 0;
        for (const g of b.fields) {
            if (reply.typable(g)) {
                i += 1;
            }
            if (g === f) {
                return i;
            }
        }
        return i;
    }
    let sending = { kind: "idle" };
    let attempts = 0;

    function ensureDraft(k, scope) {
        if (drafts[k] != null && draftScopes[k] !== scope) {
            delete drafts[k];
            delete draftScopes[k];
        }
        if (drafts[k] == null) {
            drafts[k] = reply.emptyDraft();
            draftScopes[k] = scope;
        }
        return drafts[k];
    }

    function armAnswerBinding() {
        if (!activeAnswerCurrent()) {
            return;
        }
        for (let i = 0; i < answerFieldGeneration.length; i++) {
            answerFieldGeneration[i] = answerGeneration;
        }
    }

    // The typed answers of form `b`'s questions, from the fields, in order. Only the bound
    // current request reads the shared editors; another request's editors are never copied into
    // its draft, and a stale callback cannot replace a newer scope's draft.
    function draftOf(b) {
        const k = entryKey(b);
        if (k == null) {
            return reply.emptyDraft();
        }
        if (b.kind === "question" && currentEntry("question", b) == null) {
            return reply.emptyDraft();
        }
        const scope = typeof b.scopeKey === "string" ? b.scopeKey : null;
        const draft = ensureDraft(k, scope);
        if (activeAnswerKey === k
            && scope != null && activeAnswerScope === scope
            && typeof b.auth === "number" && activeAnswerAuth === b.auth
            && activeAnswerCurrent()) {
            eachTypableField(b, function (field, f) {
                draft.typed[f.key] = field ? field.Text() : undefined;
            });
        }
        return draft;
    }

    function showNotice(titleKey, detailKey, action) {
        const toast = { title: I18n.T(titleKey), variant: "error" };
        if (detailKey && detailKey !== titleKey) {
            toast.description = I18n.T(detailKey);
        }
        if (action) {
            toast.actions = [action];
        }
        Toast.Show(toast);
    }

    function markReplied(key) {
        liveSeq += 1;
        if (replied[key] == null) {
            repliedOrder.push(key);
            if (repliedOrder.length > MAX_REPLIED) {
                const old = repliedOrder.shift();
                delete replied[old];
            }
        }
        replied[key] = { seq: liveSeq };
    }

    function markResolved(id) {
        if (typeof id !== "string" || id === "") {
            return;
        }
        if (resolvedWaiting[id] == null) {
            resolvedWaiting[id] = true;
            resolvedOrder.push(id);
            if (resolvedOrder.length > MAX_REPLIED) {
                const old = resolvedOrder.shift();
                if (resolvedWaiting[old] != null) {
                    delete resolvedWaiting[old];
                }
            }
        }
    }

    function unmarkResolved(id) {
        if (typeof id === "string" && resolvedWaiting[id] != null) {
            delete resolvedWaiting[id];
            const at = resolvedOrder.indexOf(id);
            if (at !== -1) {
                resolvedOrder.splice(at, 1);
            }
        }
    }

    function markResolvedChain(id, roots) {
        markResolved(id);
        for (const root of roots || []) {
            markResolved(root);
        }
        const ch = chainOf(id, localMap(), extra.blockedParents);
        for (const x of ch.chain) {
            markResolved(x);
        }
    }

    function unmarkResolvedChain(id) {
        const ch = chainOf(id, localMap(), extra.blockedParents);
        for (const x of ch.chain) {
            unmarkResolved(x);
        }
        unmarkResolved(id);
    }

    function removePending(kind, sessionId, id) {
        const roots = [];
        for (const root of Object.keys(extra.blocked)) {
            const blocked = extra.blocked[root];
            if (blocked && blocked.kind === kind && blocked.sessionId === sessionId && blocked.id === id) {
                roots.push(root);
                delete extra.blocked[root];
            }
        }
        const matchItem = function (item) {
            const b = item && item.blocked;
            return b && b.kind === kind && b.sessionId === sessionId && b.id === id;
        };
        if (Array.isArray(extra.archivedPending)) {
            extra.archivedPending = extra.archivedPending.filter(function (item) {
                return !matchItem(item);
            });
        }
        if (Array.isArray(extra.uncertainPending)) {
            extra.uncertainPending = extra.uncertainPending.filter(function (item) {
                return !matchItem(item);
            });
        }
        return roots;
    }

    // A verified reply/cancel event expires exactly its own request at once, before any read.
    function expirePending(kind, sessionId, id) {
        const key = requestKey(kind, sessionId, id);
        markReplied(key);
        forgetDraft(key);
        clearReplyIntent(key);
        resolveAmbiguous(key);
        const roots = removePending(kind, sessionId, id);
        markResolvedChain(sessionId, roots);
        recompute(true);
    }

    // Attempt invalidation only: a newer intent invalidates older toast actions, but never
    // resolves an unresolved ambiguous POST outcome.
    function clearReplyIntent(key) {
        if (latestIntent[key] != null) {
            delete latestIntent[key];
            const at = latestOrder.indexOf(key);
            if (at !== -1) {
                latestOrder.splice(at, 1);
            }
        }
    }

    function setLatestIntent(key, data) {
        if (latestIntent[key] == null) {
            latestOrder.push(key);
            if (latestOrder.length > MAX_REPLIED) {
                const old = latestOrder.shift();
                delete latestIntent[old];
            }
        }
        latestIntent[key] = data;
    }

    function markAmbiguous(key) {
        if (ambiguous[key] == null) {
            if (ambiguousOrder.length >= MAX_REPLIED) {
                // Keep the gate fail-closed without growing state or forgetting unresolved work.
                ambiguousOverflow = true;
                return;
            }
            ambiguousOrder.push(key);
        }
        ambiguous[key] = true;
    }

    function resolveAmbiguous(key) {
        if (ambiguous[key] != null) {
            delete ambiguous[key];
            const at = ambiguousOrder.indexOf(key);
            if (at !== -1) {
                ambiguousOrder.splice(at, 1);
            }
        }
    }

    function isAmbiguous(key) {
        return ambiguous[key] != null || ambiguousOverflow;
    }

    // The still-current confirmed local request matching kind, owner session, id and scope.
    function currentEntry(kind, b) {
        if (!connected || b == null || typeof b !== "object" || b.kind !== kind || typeof b.sessionId !== "string" || typeof b.id !== "string") {
            return null;
        }
        const key = requestKey(kind, b.sessionId, b.id);
        if (replied[key]) {
            return null;
        }
        const ch = chainOf(b.sessionId, localMap(), extra.blockedParents);
        if (ch.unresolved) {
            return null;
        }
        for (const id of ch.chain) {
            if (deletedIds[id] || archivedIds[id]) {
                return null;
            }
        }
        for (const root of Object.keys(extra.blocked)) {
            const e = extra.blocked[root];
            if (e && e.kind === kind && e.id === b.id && e.sessionId === b.sessionId) {
                // A stale callback must carry the exact current authorization token and canonical
                // scope, not an earlier render from before authority loss or a scope change.
                if (typeof e.auth !== "number" || typeof b.auth !== "number" || e.auth !== b.auth) {
                    return null;
                }
                if (typeof e.scopeKey !== "string" || typeof b.scopeKey !== "string" || e.scopeKey !== b.scopeKey) {
                    return null;
                }
                return e;
            }
        }
        return null;
    }

    // Re-read the exact local target (its open request list) after a lost/ambiguous response.
    async function recheckRequest(kind, sessionId, id, scopeKey, fallbackDir) {
        const known = localMap();
        let dir = sessionDir(sessionId, known);
        if (dir == null && typeof fallbackDir === "string" && fallbackDir !== "") {
            dir = fallbackDir;
        }
        if (dir == null) {
            return "unknown";
        }
        const path = (kind === "permission" ? "/api/permission/request" : "/api/form") + location(dir);
        const json = await get(path);
        if (json == null || typeof json !== "object" || !Array.isArray(json.data)) {
            return "unknown";
        }
        let still = false;
        for (const item of json.data) {
            if (item == null || typeof item !== "object" || item.sessionID !== sessionId || item.id !== id) {
                continue;
            }
            const readback = kind === "permission" ? permissionOf(item) : questionOf(item);
            if (readback == null) {
                continue;
            }
            // A readback whose canonical scope changed is not the request the user chose.
            if (typeof scopeKey !== "string" || typeof readback.scopeKey !== "string" || readback.scopeKey !== scopeKey) {
                return "changed";
            }
            still = true;
        }
        return still ? "still" : "gone";
    }

    // Explicit replies only: validate the exact current local request, scope and action allowlist,
    // send one bounded POST, demand ok && status === 204, and never retry or replay automatically.
    // An ambiguous outcome stays keyed by the full request: every later click (including direct
    // ones) must first pass a successful exact current readback; a failed readback never POSTs.
    function sendReply(kind, b, choice, payload) {
        if (sending.kind === "sending") {
            return;
        }
        if (localDenied) {
            showNotice("inbox.replyFailed", "inbox.accessDenied");
            return;
        }
        const current = currentEntry(kind, b);
        if (current == null) {
            showNotice("inbox.replyFailed", "inbox.replyStale");
            return;
        }
        if (kind === "permission") {
            if (choice !== "once" && choice !== "always" && choice !== "reject") {
                return;
            }
            if (current.reviewOnly === true || b.reviewOnly === true) {
                showNotice("inbox.replyFailed", "inbox.replyFailed");
                return;
            }
        } else if (kind === "question") {
            if (payload == null || typeof payload !== "object") {
                return;
            }
        } else {
            return;
        }
        const key = requestKey(kind, current.sessionId, current.id);
        intentSeq += 1;
        const token = intentSeq;
        setLatestIntent(key, {
            token: token,
            kind: kind,
            choice: choice,
            payload: payload,
            sessionId: current.sessionId,
            id: current.id,
            b: b,
        });
        attempts += 1;
        const attempt = attempts;
        const gated = isAmbiguous(key);
        sending = {
            kind: "sending",
            id: current.id,
            sessionId: current.sessionId,
            requestKind: kind,
            choice: choice,
            attempt: attempt,
            gated: gated,
        };
        changed.Fire();
        task.spawn(async function () {
            if (sending.kind !== "sending" || sending.attempt !== attempt) {
                return;
            }
            if (localDenied) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.accessDenied");
                changed.Fire();
                return;
            }
            let target = currentEntry(kind, b);
            if (target == null) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.replyStale");
                changed.Fire();
                return;
            }
            if (kind === "permission" && (target.reviewOnly === true || b.reviewOnly === true)) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.replyFailed");
                changed.Fire();
                return;
            }
            if (gated || isAmbiguous(key) || target.requiresCheck === true) {
                // Post-recovery actions and every click after an ambiguous POST require a
                // successful exact current readback of the owner/id/scope pending request.
                const authority = target;
                const check = await recheckRequest(kind, target.sessionId, target.id, target.scopeKey, target.directory);
                if (sending.kind !== "sending" || sending.attempt !== attempt) {
                    return;
                }
                if (currentEntry(kind, authority) == null) {
                    // The captured authority was revoked or rotated while the readback was in
                    // flight: the stale result is inert, keeps any ambiguity gate, and never POSTs.
                    clearReplyIntent(key);
                    sending = { kind: "idle" };
                    changed.Fire();
                    return;
                }
                if (check === "gone") {
                    clearReplyIntent(key);
                    resolveAmbiguous(key);
                    markReplied(key);
                    const roots = removePending(kind, target.sessionId, target.id);
                    markResolvedChain(target.sessionId, roots);
                    sending = { kind: "idle" };
                    recompute(true);
                    read();
                    showNotice("inbox.replyFailed", "inbox.replyStale");
                    changed.Fire();
                    return;
                }
                if (check !== "still") {
                    // Failed or changed readback: no POST; any ambiguity stays gated for the next
                    // attempt and a post-recovery action still needs a successful readback.
                    sending = { kind: "idle" };
                    showNotice("inbox.replyFailed", "inbox.replyFailed");
                    changed.Fire();
                    return;
                }
                target = currentEntry(kind, b);
                if (target == null) {
                    // Stale before POST: invalidate the attempt but never consume the ambiguity.
                    clearReplyIntent(key);
                    sending = { kind: "idle" };
                    showNotice("inbox.replyFailed", "inbox.replyStale");
                    changed.Fire();
                    return;
                }
            }
            // Revalidate the exact current request inside the spawned task, right before POST.
            const still = currentEntry(kind, b);
            if (still == null) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.replyStale");
                changed.Fire();
                return;
            }
            if (kind === "permission" && (still.reviewOnly === true || b.reviewOnly === true)) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.replyFailed");
                changed.Fire();
                return;
            }
            // Exact validation succeeded and this POST is now actually dispatched: the previous
            // ambiguity gate is satisfied; an ambiguous outcome below records it again.
            resolveAmbiguous(key);
            let sendPath;
            let sendBody;
            if (kind === "permission") {
                sendPath = "local:/api/session/" + Server.EncodeUri(still.sessionId) + "/permission/" + Server.EncodeUri(still.id) + "/reply";
                sendBody = { decision: choice };
            } else {
                sendPath = "local:/api/session/" + Server.EncodeUri(still.sessionId) + "/form/" + Server.EncodeUri(still.id) + "/reply";
                sendBody = { answer: payload };
            }
            let res;
            try {
                res = await Server.RequestAsync("POST", sendPath, sendBody, { timeout: TIMEOUT });
            } catch (err) {
                // A thrown capability/permission denial is access guidance; other exceptions are
                // offline/ambiguous. Never show the exception's own text.
                const hint = err != null && typeof err === "object" ? String(err.code || err.message || "") : "";
                const denied = /(server-write|capabilit|permission|denied|forbidden|unauthori[sz]ed|EACCES|EPERM)/i.test(hint);
                res = { ok: false, status: denied ? 403 : 0 };
            }
            if (sending.kind !== "sending" || sending.attempt !== attempt) {
                return;
            }
            if (replied[key]) {
                // A verified reply event already resolved this request while the POST was in flight.
                clearReplyIntent(key);
                resolveAmbiguous(key);
                sending = { kind: "idle" };
                recompute(true);
                changed.Fire();
                return;
            }
            const status = res != null && typeof res.status === "number" ? res.status : 0;
            const ok = res != null && res.ok === true && status === 204;
            if (ok) {
                clearReplyIntent(key);
                resolveAmbiguous(key);
                forgetDraft(key);
                markReplied(key);
                const roots = removePending(kind, still.sessionId, still.id);
                markResolvedChain(still.sessionId, roots);
                hoverStep({ type: "reset" });
                sending = { kind: "idle" };
                recompute(true);
                read();
                changed.Fire();
                return;
            }
            if (status === 401 || status === 403) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.accessDenied");
                changed.Fire();
                return;
            }
            if (status === 400 || (status >= 200 && status < 300)) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.replyFailed");
                changed.Fire();
                return;
            }
            const retryable = status === 404 || status === 409 || status === 408 || status === 0 || status >= 500;
            if (!retryable) {
                clearReplyIntent(key);
                sending = { kind: "idle" };
                showNotice("inbox.replyFailed", "inbox.replyFailed");
                changed.Fire();
                return;
            }
            // Ambiguous/retryable outcome: persist by full request and re-read the exact target.
            markAmbiguous(key);
            const check = await recheckRequest(kind, still.sessionId, still.id, still.scopeKey, still.directory);
            if (sending.kind !== "sending" || sending.attempt !== attempt) {
                return;
            }
            if (currentEntry(kind, still) == null) {
                // Authority rotated while the readback was in flight: ignore the stale result,
                // retain the ambiguity gate, never POST, and never tombstone the replacement.
                clearReplyIntent(key);
                sending = { kind: "idle" };
                changed.Fire();
                return;
            }
            sending = { kind: "idle" };
            if (check === "gone") {
                clearReplyIntent(key);
                resolveAmbiguous(key);
                markReplied(key);
                const roots = removePending(kind, still.sessionId, still.id);
                markResolvedChain(still.sessionId, roots);
                recompute(true);
                read();
                showNotice("inbox.replyFailed", "inbox.replyStale");
                changed.Fire();
                return;
            }
            if (check === "still") {
                showNotice("inbox.replyFailed", "inbox.replyFailed", {
                    label: I18n.T("history.retry"),
                    run: function () {
                        // A newer attempt (including Always allow -> Deny) invalidates this toast.
                        const latest = latestIntent[key];
                        if (latest == null || latest.token !== token) {
                            return;
                        }
                        if (sending.kind === "sending" || !isAmbiguous(key)) {
                            return;
                        }
                        const currentNow = currentEntry(kind, latest.b);
                        if (currentNow == null) {
                            // A stale toast invalidates its own intent but never resolves ambiguity.
                            clearReplyIntent(key);
                            showNotice("inbox.replyFailed", "inbox.replyStale");
                            changed.Fire();
                            return;
                        }
                        // sendReply re-runs the gated exact readback before any POST.
                        sendReply(kind, currentNow, latest.choice, latest.payload);
                    },
                });
            } else {
                showNotice("inbox.replyFailed", "inbox.replyFailed");
            }
            changed.Fire();
        });
    }

    function submit(b) {
        if (currentEntry("question", b) == null) {
            showNotice("inbox.replyFailed", "inbox.replyStale");
            return;
        }
        const answer = reply.answer(b.fields, draftOf(b));
        if (answer) {
            sendReply("question", b, "submit", answer);
        }
    }

    // Defined with the keyboard's card handling below: the question moved on, so its answers take
    // the keyboard if it was in the card.
    /** @type {(b: any) => void} */
    let followCard = function () {};

    function pick(b, f, value) {
        if (sending.kind === "sending" || currentEntry("question", b) == null) {
            return;
        }
        const k = entryKey(b);
        if (k == null) {
            return;
        }
        const scope = typeof b.scopeKey === "string" ? b.scopeKey : null;
        if (reply.instant(b)) {
            const draft = ensureDraft(k, scope);
            reply.pick(draft, f, value);
            const answer = reply.ownAnswer(f.key, f.kind === "boolean" ? value === "true" : value);
            sendReply("question", b, f.key + "=" + value, answer);
            return;
        }
        const draft = ensureDraft(k, scope);
        reply.pick(draft, f, value);
        // A deliberate pick on the current binding edits the answer, never an older one.
        if (activeAnswerKey === k && activeAnswerScope === scope) {
            armAnswerBinding();
        }
        // One answer to pick: on to the next question, as Rune's dock goes on.
        if (f.kind !== "multi" && tabOf(b) < b.fields.length) {
            tabs[k] = tabOf(b) + 1;
            followCard(b);
        }
        changed.Fire();
    }

    function advance(b) {
        if (currentEntry("question", b) == null) {
            return;
        }
        if (tabOf(b) < b.fields.length) {
            setTab(b, tabOf(b) + 1);
            followCard(b);
        } else {
            submit(b);
        }
    }

    function answered(b, f) {
        const draft = draftOf(b);
        const typed = draft.typed[f.key];
        return (draft.picks[f.key] || []).length > 0 || (typed != null && /\S/.test(typed));
    }

    // The card shows exactly one form, so Enter in any of its fields submits it when it's answered.
    function shownQuestion() {
        const k = hover.shown(hoverState);
        if (k == null) {
            return null;
        }
        for (const e of sections.needs) {
            const b = e.blocked;
            if (view.key(e) === k && b && b.kind === "question") {
                return b;
            }
        }
        return null;
    }
    function onAnswerChanged(field, at, originGeneration) {
        // A callback from an earlier binding generation is permanently inert, even if its host
        // connection could not be disconnected and a fresh edit armed the new binding.
        if (originGeneration !== answerGeneration || bindingAnswers) {
            return;
        }
        const text = field.Text();
        if (at !== -1 && programmaticValues[at] != null && programmaticValues[at] === text) {
            // A delayed Changed callback from our own clear/restore SetText is not deliberate
            // editing: it neither arms Enter nor rewrites the draft.
            answerFieldGeneration[at] = -1;
            changed.Fire();
            return;
        }
        if (at !== -1) {
            programmaticValues[at] = null;
        }
        if (at !== -1 && activeAnswerKey != null && activeAnswerQuestion != null && activeAnswerCurrent()) {
            const draft = ensureDraft(activeAnswerKey, activeAnswerScope);
            let bound = false;
            eachTypableField(activeAnswerQuestion, function (fld, f, idx) {
                if (idx === at && fld === field) {
                    draft.typed[f.key] = text;
                    bound = true;
                }
            });
            if (bound) {
                // Typing into the bound field arms Enter for this binding, never an older one.
                answerFieldGeneration[at] = answerGeneration;
            }
        }
        changed.Fire();
    }

    function onAnswerSubmitted(field, at, originGeneration) {
        // A delayed Enter from an earlier binding (pre-restore/archive/disconnect) must not
        // submit a replacement request even after the new binding's field was edited.
        if (originGeneration !== answerGeneration) {
            return;
        }
        const b = shownQuestion();
        if (b == null) {
            return;
        }
        const key = entryKey(b);
        if (key == null || activeAnswerKey !== key || activeAnswerQuestion == null || entryKey(activeAnswerQuestion) !== key) {
            return;
        }
        if (!activeAnswerCurrent()) {
            return;
        }
        if (typeof b.auth !== "number" || typeof activeAnswerAuth !== "number" || b.auth !== activeAnswerAuth) {
            return;
        }
        if (typeof b.scopeKey !== "string" || typeof activeAnswerScope !== "string" || b.scopeKey !== activeAnswerScope) {
            return;
        }
        if (at === -1 || answers[at] !== field || answerFieldGeneration[at] !== answerGeneration) {
            return;
        }
        const current = currentEntry("question", b);
        if (current == null || current.auth !== b.auth || current.scopeKey !== b.scopeKey) {
            return;
        }
        advance(b);
    }

    // The keyboard in the reply card: ArrowLeft on a blocked row opens its card and moves in, to its
    // answers (or its answer field, or Allow once); Escape or ArrowRight goes back to the row. While
    // it's in, the card follows the questions: the next one's answers take the keyboard.
    let keyboardIn = null;
    function entryOf(k) {
        for (const e of sections.needs) {
            if (view.key(e) === k) {
                return e;
            }
        }
        return null;
    }
    function focusCard(e) {
        const k = view.key(e);
        const originBlocked = e && e.blocked != null && typeof e.blocked === "object" ? e.blocked : null;
        const origin = originBlocked != null ? {
            kind: originBlocked.kind,
            id: originBlocked.id,
            sessionId: originBlocked.sessionId,
            auth: originBlocked.auth,
            scopeKey: originBlocked.scopeKey,
        } : null;
        const originGeneration = answerGeneration;
        const originKey = activeAnswerKey;
        const originAuth = activeAnswerAuth;
        const originScope = activeAnswerScope;
        task.delay(0.05, function () {
            // A deferred focus must still match the card keyboard is in, its originating
            // authorization and scope, the current binding generation and an open popover.
            if (keyboardIn !== k || !Popover.IsOpen(POPOVER)) {
                return;
            }
            if (answerGeneration !== originGeneration || activeAnswerKey !== originKey || activeAnswerAuth !== originAuth || activeAnswerScope !== originScope) {
                return;
            }
            const still = entryOf(k);
            if (still == null) {
                return;
            }
            const cur = still.blocked;
            if (origin == null) {
                if (cur != null) {
                    return;
                }
            } else {
                if (cur == null || cur.kind !== origin.kind || cur.id !== origin.id || cur.sessionId !== origin.sessionId) {
                    return;
                }
                if (typeof cur.auth !== "number" || typeof origin.auth !== "number" || cur.auth !== origin.auth) {
                    return;
                }
                if (typeof cur.scopeKey !== "string" || typeof origin.scopeKey !== "string" || cur.scopeKey !== origin.scopeKey) {
                    return;
                }
                if (currentEntry(origin.kind, cur) == null) {
                    return;
                }
            }
            if (cur != null && cur.kind === "permission") {
                Layout.Focus(view.permissionNeedsReview(cur) ? view.REVIEW_KEY : "perm-once");
            } else if (cur != null && cur.kind === "question") {
                const f = cur.fields[tabOf(cur) - 1];
                if (f && reply.options(f, I18n).length > 0) {
                    Layout.Focus("ans-options");
                } else if (f && reply.typable(f)) {
                    focusOnly(answers[typedIndex(cur, f) - 1]);
                } else {
                    Layout.Focus("inbox-pill-hover");
                }
            } else {
                // Navigation-only cards (unknown payload or no local blocked request) draw only
                // Open session, keyed REVIEW_KEY.
                Layout.Focus(view.REVIEW_KEY);
            }
        });
    }
    function enterCard(e) {
        const k = view.key(e);
        hoverStep({ type: "reset" });
        hoverStep({ type: "entered", key: k, blocked: true });
        hoverStep({ type: "card.entered" });
        keyboardIn = k;
        bindAnswers(e && e.blocked && e.blocked.kind === "question" ? e.blocked : null);
        changed.Fire();
        focusCard(e);
    }
    function leaveCard(e) {
        keyboardIn = null;
        hoverStep({ type: "reset" });
        changed.Fire();
        task.delay(0.05, function () {
            if (!Popover.IsOpen(POPOVER) || keyboardIn != null) {
                return;
            }
            const still = entryOf(view.key(e));
            if (still == null) {
                return;
            }
            focusRow(still);
        });
    }
    // The question moved on (a pick, Next, a step): its answers take the keyboard if it was in.
    followCard = function (b) {
        if (keyboardIn == null) {
            return;
        }
        const e = entryOf(keyboardIn);
        if (e && e.blocked && e.blocked.id === b.id) {
            focusCard(e);
        }
    };
    for (const field of answers) {
        field.KeyPressed.Connect(function (name) {
            if (name === "Escape") {
                const k = hover.shown(hoverState);
                const e = k ? entryOf(k) : null;
                if (e) {
                    leaveCard(e);
                }
            }
        });
    }

    // While an answer is being typed or sent, resting on another row doesn't take the card away.
    function locked() {
        if (sending.kind === "sending") {
            return true;
        }
        for (const field of answers) {
            if (field.Focused()) {
                return true;
            }
        }
        return false;
    }

    ctx.AddPopover({
        id: POPOVER,
        title: I18n.T("inbox"),
        render: function (v, _props) {
            const current = Sessions.Routed();
            const h = hover.shown(hoverState);
            const q = query();
            // The layout decides which side keeps the reply card's room, so it is part of the memo.
            const sidebar = sidebarLayout();
            const version = changed.Version() + ":" + (current ? current.id : "") + ":" + q + ":" + (h || "") + ":" + Theme.Current().id + ":" + Theme.IsDark() + ":" + I18n.Locale().id + ":" + (sidebar ? "sidebar" : "") + ":" + (partial ? "partial" : "full");
            const hoverEntry = h != null ? entryOf(h) : null;
            const hoverQuestion = hoverEntry && hoverEntry.blocked && hoverEntry.blocked.kind === "question" ? hoverEntry.blocked : null;
            bindAnswers(hoverQuestion);
            return v.Memo("inbox", version, function () {
                return view.render(v, {
                    I18n: I18n,
                    sections: shown(),
                    partial: partial === true,
                    now: System.Now(),
                    query: q,
                    filter: filter,
                    hovered: h,
                    // Which side keeps the reply card's room, for this placement.
                    sidebar: sidebar,
                    serverName: serverName,
                    open: open,
                    hover: function (e, entered) {
                        if (entered && keyboardIn != null && keyboardIn !== view.key(e) && !locked()) {
                            keyboardIn = null;
                        }
                        const k = view.key(e);
                        if (!entered) {
                            hoverStep({ type: "left", key: k, inList: pointerInList });
                        } else if (!(hover.held(hoverState) && locked())) {
                            hoverStep({ type: "entered", key: k, blocked: e.status === "approval" || e.status === "input" });
                        }
                    },
                    hoverList: function (entered) {
                        pointerInList = entered;
                        if (!entered) {
                            hoverStep({ type: "list.left" });
                        }
                    },
                    hoverCard: function (entered) {
                        hoverStep(entered ? { type: "card.entered" } : { type: "card.left" });
                    },
                    dismiss: function () {
                        hoverStep({ type: "reset" });
                        Popover.Close();
                    },
                    answers: answers,
                    tab: tabOf,
                    setTab: setTab,
                    advance: advance,
                    answered: answered,
                    typedIndex: typedIndex,
                    cardTop: function (k, top) {
                        const frozen = frozenTop;
                        if (frozen && frozen.key === k) {
                            return frozen.top;
                        }
                        frozenTop = { key: k, top: top };
                        return top;
                    },
                    focusAnswer: function (field, b) {
                        // Focus is visual only and stale view callbacks cannot move a later binding.
                        if (b != null && currentEntry("question", b) == null) {
                            return;
                        }
                        focusOnly(field);
                    },
                    keepFocus: function (field, b) {
                        if (b != null && currentEntry(b.kind, b) == null) {
                            return;
                        }
                        focusOnly(field || lastFocused);
                        changed.Fire();
                    },
                    enterCard: enterCard,
                    leaveCard: leaveCard,
                    draft: draftOf,
                    answer: function (b) {
                        return reply.answer(b.fields, draftOf(b));
                    },
                    sending: sending,
                    pick: pick,
                    submit: submit,
                    decide: function (b, decision) {
                        sendReply("permission", b, decision, null);
                    },
                });
            });
        },
    });

    // Hiding the button leaves the shortcut available.
    const buttonHidden = Store.Value("buttonHidden", false);
    // Where the button shows: beside Review in the session header (the default), at the end of
    // the titlebar (the stored "sidebar" choice, migrated; older hosts keep the sidebar header
    // under that key), or Rune's own titlebar item. One button at a time; the shortcut works with
    // any of them, and with none when a slot is absent or the button is hidden.
    const buttonPosition = Store.Value("buttonPosition", "header");
    // How far back Recent reaches: a number of days, or 0 for no limit. Catch up and Working are
    // unaffected, and an older session is only hidden, never dropped.
    const recentDays = Store.Value("recentDays", 30);

    // Whether this placement's button shows now: it is the chosen one and the button isn't hidden.
    function shows(name) {
        return buttonPosition.Get() === name && !buttonHidden.Get();
    }

    // The old sidebar geometry applies only on hosts that predate titlebar.end. The stored
    // "sidebar" key is now the titlebar.end choice on modern hosts.
    function sidebarLayout() {
        return legacySidebar && buttonPosition.Get() === "sidebar";
    }

    // The titlebar placement's label names the migrated choice on modern hosts, and the old
    // sidebar choice on hosts without titlebar.end.
    function sidebarPositionLabel() {
        return I18n.T(legacySidebar ? "setting.position.sidebar" : "setting.position.titlebar");
    }

    historyEntry(ctx, function (id) {
        const restored = str(id);
        if (restored == null) {
            return;
        }
        // A confirmed History restore updates the Inbox at once, through stale reads too, with
        // the same state changes as the local unarchived event. A deleted tombstone stays.
        recordOverride(unarchivedIds, archivedIds, restored);
        restoreArchivedUnder(restored);
        rememberDir(sessionDir(restored, localMap()));
        recompute(true);
        read();
    }, function (id) {
        const archived = str(id);
        if (archived == null) {
            return;
        }
        // A confirmed History archive updates the Inbox at once, through stale reads too, with
        // the same state changes as the local archived event. A deleted tombstone stays.
        recordOverride(archivedIds, unarchivedIds, archived);
        archivePendingUnder(archived);
        rememberDir(sessionDir(archived, localMap()));
        recompute(true);
        read();
    });

    ctx.AddCommand({
        id: "toggle",
        title: I18n.T("command.toggle"),
        description: I18n.T("command.toggle.description"),
        keywords: "inbox blocked attention working recent unread sessions",
        bind: "mod+l",
        run: function () {
            toggle();
            return null;
        },
    });

    ctx.AddCommand({
        id: "button",
        title: I18n.T("command.button"),
        description: I18n.T("command.button.description"),
        keywords: "inbox button show hide position header sidebar titlebar tabs layout",
        run: function () {
            const hide = !buttonHidden.Get();
            buttonHidden.Set(hide);
            Toast.Info(I18n.T(hide ? "button.hidden" : "button.shown"), hide ? I18n.T("button.hidden.description") : undefined);
            return null;
        },
    });

    // Alt+digit opens the nth visible Catch up session while the inbox popover is open. A guarded
    // command rather than a frame key: commands fire from the Filter field too (editable), while
    // the frame's own keys only work when the popover's wrapper holds focus. Hidden keeps the nine
    // bindings out of the palette. Both enabled and run ask the host's live popover state, so
    // `enabled` records its dependency on the host's Popover.IsOpen and a dismissed or competing
    // popover lets the key through instead of acting on a stale flag.
    for (let n = 1; n <= 9; n++) {
        ctx.AddCommand({
            id: "catchup-" + n,
            title: I18n.T("section.catchup") + " " + n,
            keywords: "inbox catch up session " + n,
            hidden: true,
            editable: true,
            bind: "alt+" + n,
            enabled: function () {
                return Popover.IsOpen(POPOVER) === true;
            },
            run: function () {
                if (Popover.IsOpen(POPOVER) !== true) {
                    return false;
                }
                const e = catchUp(n);
                if (!e) {
                    return false;
                }
                open(e);
                return null;
            },
        });
    }

    ctx.AddSetting({
        id: "button-position",
        title: I18n.T("setting.position.title"),
        description: I18n.T("setting.position.description"),
        keywords: "inbox button position placement header sidebar titlebar tabs layout review",
        render: function (view) {
            // Rune rekeys the settings root; keep the select's menu anchor on a child.
            return ui.row({}, [ui.select({
                key: "inbox-pill-button-position",
                label: I18n.T("setting.position.title"),
                value: buttonPosition.Get(),
                options: [
                    { value: "header", label: I18n.T("setting.position.header") },
                    { value: "sidebar", label: sidebarPositionLabel() },
                    { value: "rune", label: I18n.T("setting.position.rune") },
                ],
                onChange: view.Handler(function (event) {
                    const picked = event && event.value;
                    if (picked === "header" || picked === "sidebar" || picked === "rune") {
                        buttonPosition.Set(picked);
                    }
                }),
            })]);
        },
    });

    ctx.AddSetting({
        id: "recent-days",
        title: I18n.T("setting.recent.title"),
        description: I18n.T("setting.recent.description"),
        keywords: "inbox recent history days age old sessions limit span",
        render: function (view) {
            // Rune rekeys the settings root; keep the select's menu anchor on a child.
            const days = recentDays.Get();
            return ui.row({}, [ui.select({
                key: "inbox-pill-recent-days",
                label: I18n.T("setting.recent.title"),
                value: String(days),
                options: [
                    { value: "7", label: I18n.T("setting.recent.days", { count: 7 }) },
                    { value: "14", label: I18n.T("setting.recent.days", { count: 14 }) },
                    { value: "30", label: I18n.T("setting.recent.days", { count: 30 }) },
                    { value: "60", label: I18n.T("setting.recent.days", { count: 60 }) },
                    { value: "90", label: I18n.T("setting.recent.days", { count: 90 }) },
                    { value: "0", label: I18n.T("setting.recent.all") },
                ],
                onChange: view.Handler(function (event) {
                    // Only one of the six values the control offers changes the span.
                    const picked = event && event.value;
                    if (DAYS.indexOf(picked) !== -1) {
                        recentDays.Set(Number(picked));
                    }
                }),
            })]);
        },
    });

    // -----------------------------------------------------------------------------------------
    // The button, in whichever placement slots its position names.

    // The same button in the session header and (on older hosts) the sidebar header: the inbox
    // icon and, with something to catch up, its count in a small tag to the right of the icon.
    // Its box is a fixed
    // 32 by 28 points in every state - 1 pt padding, the 16 pt glyph, the 13 pt count slot, 2 pt
    // padding - so nothing in the header moves as the count changes or the popover opens and
    // closes. The tag sits in its own slot beside the glyph rather than over it: the inbox ink
    // reaches 13.5 of its 16 pt box, so a corner overlay covers the flap, while beside it the count
    // has 2.5 pt of clear ink and covers nothing.
    //
    // While the popover shows, the button draws the app's selected surface and the glyph in the
    // accent ink. The ink is the open signal that survives hover and press: those washes paint
    // over the selected fill while the pointer is on the button, but they never change the glyph's
    // color. That state is Rune's own `Popover.IsOpen`: the host dismisses the popover on Esc or a
    // click elsewhere, which no plugin callback sees, so a flag kept here would stay lit. The read
    // still happens here, outside the memo, and its value goes into the memo's version, so the
    // memo stays authoritative: a count change or the age tick's redraw after a dismissal must see
    // the current state even when an older compatible Rune build caches the surrounding chrome.
    const BUTTON_W = 32;
    const BUTTON_H = 28;
    const BADGE_W = 13;
    const BADGE_H = 14;
    const BADGE_MAX = 9;

    function urgentCount() {
        // Archived pending rows are navigation-only and do not inflate the normal badge count.
        return sections.needs.length;
    }

    function trigger(view, key, compact) {
        const count = urgentCount();
        const working = sections.working.length;
        const open = Popover.IsOpen(POPOVER) === true;
        const title = I18n.T("pill.title", { count: count, working: working });
        // The shortcut Rune actually has bound, so a remap shows correctly.
        const keys = Commands.Keybind(ctx.id + ".toggle");
        const help = keys ? title + "  " + keys : title;
        const version = count + ":" + working + ":" + String(compact) + ":" + (open ? "open" : "closed") + ":" + (keys || "") + ":" + Theme.Current().id + ":" + Theme.IsDark() + ":" + I18n.Locale().id;
        return view.Memo("trigger-" + key, version, function () {
            // A compact header used to drop the count: the tag shows there too, where the slot
            // already exists. Never more than `9+`; the label and the tooltip name the exact
            // count. An empty slot draws no fill and no text, so zero looks like a bare icon.
            const tag = count > 0 ? count > BADGE_MAX ? BADGE_MAX + "+" : String(count) : null;
            // The sidebar alone centres the glyph when no count is drawn: its button is a fixed
            // 32 pt wide, and the shared 1 pt inset leaves the lone glyph visibly off-centre inside
            // it, most of all under the open state's highlight. With a count the inset stays, so
            // the glyph and tag still abut. The session header, compact or not, keeps its 1 pt
            // inset in both states, so its laid-out look is unchanged. Both are fixed pins, so the
            // button never grows.
            const lone = key === SIDEBAR_TRIGGER && tag == null;
            // The sidebar header sits on the same row as Rune's own header buttons, which draw as
            // quiet `nav_button` icons (`icon-weak`, the secondary icon tone); the default
            // `icon-base` reads a step brighter beside them, so the tray looked lit up next to the
            // grey hamburger. The session header keeps `icon-base`, its own row's tone. Open state
            // is accent ink in both, and the count's tag is accent either way.
            const idleInk = key === SIDEBAR_TRIGGER ? "icon-weak" : "icon-base";
            const kids = [
                // The glyph: vertically centred in the 28 pt height in every state; across, centred
                // only in the sidebar's empty state, otherwise 1 pt from the left.
                ui.box({ pin: { top: (BUTTON_H - 16) / 2, left: lone ? (BUTTON_W - 16) / 2 : 1 }, w: 16, h: 16, center: true }, [
                    ui.icon("inbox", { size: 16, color: open ? "accent" : idleInk }),
                ]),
            ];
            if (tag != null) {
                kids.push(ui.box({
                    key: key + "-count",
                    pin: { top: (BUTTON_H - BADGE_H) / 2, right: 2 },
                    w: BADGE_W,
                    h: BADGE_H,
                    radius: BADGE_H / 2,
                    center: true,
                    fill: "accent",
                    enter: "none",
                    exit: "none",
                }, [
                    ui.text(tag, { size: 10, weight: "medium", lineHeight: BADGE_H, color: "text-on-accent", tabular: true, noWrap: true }),
                ]));
            }
            // The memo keys its root, so the button's own key sits a level down.
            const inner = ui.row({
                key: key,
                role: "button",
                w: BUTTON_W,
                h: BUTTON_H,
                radius: 6,
                hover: "surface-hover",
                press: "surface-press",
                hoverTransition: "instant",
                selected: open,
                label: title,
                help: help,
                onPress: view.Handler(function () {
                    toggle(key);
                }),
            }, kids);
            if (key !== SIDEBAR_TRIGGER) {
                return ui.row({}, [inner]);
            }
            // A press anchors to this box, on the button's own trailing edge. The row is exactly
            // the button's width: a full-width row would claim the whole shared sidebar-header
            // group and push the next contribution (another plugin's button) under the app's
            // own toggle. Pinned, so it takes no room and leaves the button unchanged. This is
            // not a confirmed divider position: the contract exposes no sidebar width.
            return ui.row({ w: BUTTON_W, h: BUTTON_H }, [
                inner,
                ui.box({ key: SIDEBAR_EDGE, pin: { top: 0, right: 0 }, w: 1, h: BUTTON_H }),
            ]);
        });
    }

    // The titlebar.end trigger: the same inbox glyph and count, in a compact fixed 28 pt row with
    // room between the glyph and the count badge. The badge always shows 0, 1 … 9+ so the control
    // never changes width or disappears at zero; the accessible label and help carry the exact
    // counts and the bound shortcut. It is standalone: the titlebar has no session requirement.
    // The titlebar seats Rune's own quiet `nav_button` items, so the glyph stays `icon-weak` and
    // the count is plain `text-weak` with no fill; only Rune's selected surface marks it open.
    const TITLEBAR_W = 46;
    const TITLEBAR_H = 28;
    const TITLEBAR_ICON_LEFT = 4;
    const TITLEBAR_BADGE_W = 18;
    const TITLEBAR_BADGE_H = 16;
    const TITLEBAR_BADGE_RIGHT = 4;

    function titlebarTrigger(view) {
        const count = urgentCount();
        const working = sections.working.length;
        const open = Popover.IsOpen(POPOVER) === true;
        const title = I18n.T("pill.title", { count: count, working: working });
        // The shortcut Rune actually has bound, so a remap shows correctly.
        const keys = Commands.Keybind(ctx.id + ".toggle");
        const help = keys ? title + "  " + keys : title;
        const version = "titlebar:" + count + ":" + working + ":" + (open ? "open" : "closed") + ":" + (keys || "") + ":" + Theme.Current().id + ":" + Theme.IsDark() + ":" + I18n.Locale().id;
        return view.Memo("titlebar-trigger", version, function () {
            const tag = count > BADGE_MAX ? BADGE_MAX + "+" : String(count);
            const inner = ui.row({
                key: TITLEBAR_TRIGGER,
                role: "button",
                w: TITLEBAR_W,
                h: TITLEBAR_H,
                radius: 6,
                hover: "surface-hover",
                press: "surface-press",
                hoverTransition: "instant",
                selected: open,
                label: title,
                help: help,
                onPress: view.Handler(function () {
                    toggle(TITLEBAR_TRIGGER);
                }),
            }, [
                ui.box({
                    pin: { top: (TITLEBAR_H - 16) / 2, left: TITLEBAR_ICON_LEFT },
                    w: 16,
                    h: 16,
                    center: true,
                }, [
                    ui.icon("inbox", { size: 16, color: "icon-weak" }),
                ]),
                ui.box({
                    key: TITLEBAR_TRIGGER + "-count",
                    pin: { top: (TITLEBAR_H - TITLEBAR_BADGE_H) / 2, right: TITLEBAR_BADGE_RIGHT },
                    w: TITLEBAR_BADGE_W,
                    h: TITLEBAR_BADGE_H,
                    radius: TITLEBAR_BADGE_H / 2,
                    center: true,
                    enter: "none",
                    exit: "none",
                }, [
                    // 11 pt medium tabular in an 18 pt pill leaves air around `9+` and each count.
                    ui.text(tag, {
                        size: 11,
                        weight: "medium",
                        lineHeight: TITLEBAR_BADGE_H,
                        color: "text-weak",
                        tabular: true,
                        noWrap: true,
                        tracking: 0.1,
                    }),
                ]),
            ]);
            // The memo keys its root, so the button's own key sits a level down.
            return ui.row({}, [inner]);
        });
    }

    headerSlot = ctx.AddSlot({
        id: "header-trigger",
        at: "session.header",
        order: HEADER_ORDER,
        render: function (view, props) {
            if (!props.sessionId || !shows("header")) {
                return null;
            }
            return trigger(view, HEADER_TRIGGER, props.compact === true);
        },
    });

    if (legacySidebar) {
        sidebarSlot = ctx.AddSlot({
            id: "sidebar-trigger",
            at: "sidebar.header",
            render: function (view, _props) {
                if (!shows("sidebar")) {
                    return null;
                }
                return trigger(view, SIDEBAR_TRIGGER);
            },
        });
    } else {
        titlebarSlot = ctx.AddSlot({
            id: "titlebar-trigger",
            at: "titlebar.end",
            order: TITLEBAR_ORDER,
            render: function (view, _props) {
                if (!shows("sidebar")) {
                    return null;
                }
                return titlebarTrigger(view);
            },
        });
    }

    // -----------------------------------------------------------------------------------------
    // The titlebar button, for Rune's default placement.

    const item = ctx.AddTitlebarItem({
        id: ITEM,
        show: function () {
            if (!shows("rune") || Dialog.AnyOpen()) {
                return null;
            }
            changed.Version();
            const count = urgentCount();
            return {
                label: count > 0 ? String(count) : I18n.T("inbox"),
                title: I18n.T("pill.title", { count: count, working: sections.working.length }),
                icon: "inbox",
            };
        },
        run: function () {
            toggle();
        },
    });

    // Refresh on dialog transitions even when nothing else changed in the plugin.
    let dialogShown = false;

    ctx.AddSlot({
        id: "trigger",
        at: "window.overlay",
        render: function () {
            const dialog = Dialog.AnyOpen();
            if (dialog !== dialogShown) {
                dialogShown = dialog;
                task.defer(function () {
                    item.Refresh();
                });
            }
            if (dialog) {
                return null;
            }
            // The shortcut needs an anchor even when its button is hidden, in a slot this layout
            // lacks, or in a narrow window. This box has no action, fill or outline.
            const pin = sidebarLayout() ? { top: 36, left: 16 } : { top: 36, right: 16 };
            return ui.box({ pin: pin, w: 1, h: 1 }, [
                ui.box({ key: SHORTCUT_ANCHOR, w: 1, h: 1 }),
            ]);
        },
    });

    // Shown or hidden, moved from the palette or Settings (or another window): the slots and the
    // titlebar keep or free their room.
    buttonHidden.Changed.Connect(function () {
        item.Refresh();
        changed.Fire();
    });

    buttonPosition.Changed.Connect(function () {
        item.Refresh();
        changed.Fire();
    });

    // Another window (or the setting just now) changed the span: Recent redraws.
    recentDays.Changed.Connect(function () {
        changed.Fire();
    });

    task.defer(function () {
        recompute(true);
        read();
    });
});

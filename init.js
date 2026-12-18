// Inbox pill: the Inbox layout's session list as a popover. Rune places its button for the
// current layout. The button or Cmd+L opens sessions that are blocked on you (a permission or a
// question), the ones working, and the recent ones, a dot marking those that finished while you
// weren't looking; a click opens the session in its tab, and resting on a card shows its context.
//
// Keyboard: the popover opens on Filter; ArrowDown and ArrowUp go to the first and last row, the
// list is one Tab stop that arrows, Home and End move through and Return opens, ArrowLeft on a
// blocked row goes into its reply card (its answers take arrows and Space or Return, Tab reaches
// the typed answer and Send), and Escape or ArrowRight goes back to the row.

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
// The button's key in the session header and in the sidebar header. Pressed, it is the popover's
// anchor, so a click opens beside the button that asked.
const HEADER_TRIGGER = "inbox-pill-header-trigger";
const SIDEBAR_TRIGGER = "inbox-pill-sidebar-trigger";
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
// The server events that change what a card shows.
const EVENTS = [
    "session.created",
    "session.deleted",
    "session.archived",
    "session.unarchived",
    "session.idle",
    "session.viewed",
    "session.execution.",
    "permission.",
    "form.",
];

function num(v) {
    return typeof v === "number" ? v : undefined;
}

function str(v) {
    return typeof v === "string" && v !== "" ? v : undefined;
}

// A map keyed by ids the server supplies (`constructor`, `__proto__` and `toString` are legal
// session, form and request ids): prototype-less, as the Lua table it replaces was, so a lookup
// never answers from Object.prototype.
function dict() {
    return Object.create(null);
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

    const changed = ctx.CreateSignal();
    const filter = ctx.CreateEditor();
    const answers = [];
    for (let i = 0; i < ANSWER_FIELDS; i++) {
        answers.push(ctx.CreateEditor());
    }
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
    // Archive state learned from the local server's own events, applied on top of every read so
    // an archive or restore shows at once through a stale read, a new session's clock slack, or a
    // partial page. Before the first read, unknown sessions are not treated as gone.
    const archivedIds = dict();
    const unarchivedIds = dict();
    let liveSeq = 0;
    extra.live = {
        ids: dict(),
        at: System.Now(),
        complete: false,
        cutoff: Infinity,
        archived: archivedIds,
        unarchived: unarchivedIds,
    };
    // Requests answered from here, by id, with when: a read that began before the answer landed
    // still lists them, and mustn't put them back.
    const replied = dict();
    let digest = "";
    // Which blocked session's reply card shows beside the list (hover.js), and where.
    let hoverState = hover.initial;
    // The pointer is over the list (its rows, titles and gaps), from the list's own hover.
    let pointerInList = false;
    let frozenTop = null;

    function hoverStep(event) {
        const before = hover.shown(hoverState);
        const [next, effects] = hover.step(hoverState, event);
        hoverState = next;
        // Another card (or none): the typed answers were the last card's, and it shows anew.
        if (hover.shown(hoverState) !== before) {
            frozenTop = null;
            for (const field of answers) {
                if (field.Text() !== "") {
                    field.SetText("");
                }
            }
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
        if (current) {
            ids[current.id] = true;
            if (current.parentId) {
                ids[current.parentId] = true;
            }
        }
        return ids;
    }

    // Sorts the sessions again. The button redraws when its counts change; an open popover on
    // any change, so titles and states stay current.
    function recompute(force) {
        extra.routed = routed();
        const nextSections = model.sections(Sessions.List({ server: "*" }), extra);
        const nextDigest = model.digest(nextSections);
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

    async function get(path) {
        const res = await Server.RequestAsync("GET", "local:" + path);
        return res.ok ? res.json : null;
    }

    function location(directory) {
        return "?location%5Bdirectory%5D=" + Server.EncodeUri(directory);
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

    // Whether a pending owner or any known local ancestor is archived/deleted.
    function chainGone(id, known, parents) {
        let cur = id;
        const seen = dict();
        for (let i = 0; i <= 32; i++) {
            if (seen[cur]) {
                return false;
            }
            seen[cur] = true;
            if (sessionGone(cur, known)) {
                return true;
            }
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

    function dropBlockedUnder(id) {
        const roots = Object.keys(extra.blocked);
        if (roots.length === 0) {
            return;
        }
        const known = localMap();
        const parents = extra.blockedParents;
        for (const root of roots) {
            const blocked = extra.blocked[root];
            if (root === id || (blocked && blocked.sessionId && chainContains(blocked.sessionId, id, known, parents))) {
                delete extra.blocked[root];
            }
        }
    }

    // `permission.asked`'s request, as Rune's dock reads it: its message, else the action and what
    // it acts on, and the tool's arguments as `key: value` lines.
    function permissionOf(item) {
        if (str(item.id) == null) {
            return null;
        }
        const resources = Array.isArray(item.resources) ? item.resources.join(", ") : "";
        const action = str(item.action) || "";
        const text = str(item.message) || (resources !== "" ? action + ": " + resources : action);
        const input = [];
        const args = item.metadata && typeof item.metadata === "object" ? item.metadata.input : null;
        if (args && typeof args === "object") {
            for (const k of Object.keys(args)) {
                const v = args[k];
                input.push(k + ": " + (typeof v === "string" ? v : String(v)));
            }
            input.sort();
        }
        return { kind: "permission", id: item.id, sessionId: item.sessionID, text: text, input: input };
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
        const text = (first && (first.description !== "" ? first.description : first.title)) || str(item.title) || "";
        return { kind: "question", id: item.id, sessionId: item.sessionID, title: str(item.title) || "", text: text, fields: fields };
    }

    async function readOnce() {
        const at = System.Now();
        const readSeq = liveSeq;
        const json = await get("/api/session?limit=" + READ_LIMIT + "&order=desc&archived=false");
        if (json == null || typeof json !== "object" || !Array.isArray(json.data)) {
            return;
        }
        const reads = dict();
        const parents = dict();
        const ids = dict();
        let cutoff = Infinity;
        for (const s of json.data) {
            if (s != null && typeof s === "object" && typeof s.id === "string") {
                const t = s.time && typeof s.time === "object" ? s.time : {};
                ids[s.id] = true;
                cutoff = Math.min(cutoff, num(t.updated) != null ? num(t.updated) : cutoff);
                reads[s.id] = { idle: num(t.idle), viewed: num(t.viewed), busy: num(t.busy) };
                if (typeof s.parentID === "string") {
                    parents[s.id] = s.parentID;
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
        extra.reads = reads;
        extra.live = {
            ids: ids,
            at: at,
            complete: complete,
            cutoff: cutoff === Infinity ? 0 : cutoff,
            archived: archivedIds,
            unarchived: unarchivedIds,
        };
        recompute();

        // Up a session's parents to its family's root; cycles and chains beyond 32 edges are
        // unresolved rather than claiming an intermediate slot.
        function rootOf(id) {
            let cur = id;
            const seen = dict();
            for (let i = 0; i <= 32; i++) {
                if (seen[cur]) {
                    return null;
                }
                seen[cur] = true;
                const parent = parentOf(cur, known, parents);
                if (parent == null) {
                    return cur;
                }
                if (i === 32) {
                    return null;
                }
                cur = parent;
            }
            return null;
        }

        // The folders to ask for pending questions and permissions: every folder a recent root
        // session of the app's own server works in, newest first, and any the app already knows
        // has a session waiting.
        const blocked = dict();
        const dirs = [];
        const seen = dict();
        function want(dir) {
            if (typeof dir === "string" && dir !== "" && !seen[dir] && dirs.length < MAX_DIRS) {
                seen[dir] = true;
                dirs.push(dir);
            }
        }
        for (const e of sections.needs) {
            if (e.session.serverId === "local") {
                want(e.session.directory);
            }
        }
        for (const s of json.data) {
            if (s != null && typeof s === "object" && s.parentID == null && s.location && typeof s.location === "object") {
                want(s.location.directory);
            }
        }
        // Every folder at once: one at a time, a read takes seconds and Blocked lags behind.
        await Promise.all(dirs.map(async function (dir) {
            try {
                const perms = await get("/api/permission/request" + location(dir));
                if (perms != null && typeof perms === "object" && Array.isArray(perms.data)) {
                    for (const item of perms.data) {
                        if (item != null && typeof item === "object" && typeof item.sessionID === "string" && !chainGone(item.sessionID, known, parents)) {
                            const root = rootOf(item.sessionID);
                            if (root != null && !replied[item.id] && !blocked[root]) {
                                const entry = permissionOf(item);
                                if (entry) {
                                    blocked[root] = entry;
                                }
                            }
                        }
                    }
                }
                const forms = await get("/api/form" + location(dir));
                if (forms != null && typeof forms === "object" && Array.isArray(forms.data)) {
                    for (const item of forms.data) {
                        if (item != null && typeof item === "object" && typeof item.sessionID === "string" && !chainGone(item.sessionID, known, parents)) {
                            const root = rootOf(item.sessionID);
                            if (root != null && !replied[item.id] && !blocked[root]) {
                                const entry = questionOf(item);
                                if (entry) {
                                    blocked[root] = entry;
                                }
                            }
                        }
                    }
                }
            } catch (_err) {
                // A folder that fails to answer leaves its sessions as the app reports them.
            }
        }));
        // Revalidate before publishing: an archive/deletion event while a folder was awaiting
        // forms must not let a stale permission or form be published.
        const valid = dict();
        for (const root of Object.keys(blocked)) {
            const entry = blocked[root];
            if (entry && !chainGone(entry.sessionId, known, parents)) {
                valid[root] = entry;
            }
        }
        extra.blocked = valid;
        extra.blockedParents = parents;
        recompute();
    }

    // One read at a time: a read asked for while one runs runs once more after it.
    let reading = "idle";
    function read() {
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
    for (const prefix of EVENTS) {
        Server.OnEvent(prefix).Connect(function (event) {
            if (event == null || typeof event !== "object" || event.serverId !== "local") {
                return;
            }
            if (prefix === "session.archived" || prefix === "session.unarchived" || prefix === "session.deleted") {
                // The server's own archive/deleted events carry the exact type and data.sessionID.
                // Apply them at once, before any read, and keep them on top of stale reads.
                if (event.type !== prefix) {
                    return;
                }
                const data = event.data;
                const id = data != null && typeof data === "object" ? str(data.sessionID) : undefined;
                if (id == null) {
                    return;
                }
                if (prefix === "session.unarchived") {
                    recordOverride(unarchivedIds, archivedIds, id);
                } else {
                    recordOverride(archivedIds, unarchivedIds, id);
                    dropBlockedUnder(id);
                }
                recompute(true);
            }
            readSoon();
        });
    }

    // -----------------------------------------------------------------------------------------
    // The popover.

    // The handles for the plugin-drawn buttons, so the age tick can ask the host to draw one
    // again after its popover closes.
    let headerSlot = null;
    let sidebarSlot = null;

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
                align: buttonPosition.Get() === "sidebar" ? "start" : "end",
                gap: 6,
            });
        }
        if (opening) {
            tick();
            task.defer(function () {
                filter.Focus();
            });
        }
    }

    function open(e) {
        hoverStep({ type: "reset" });
        Tabs.Open({ server: e.session.serverId, sessionId: e.session.id });
        Popover.Close();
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
        return { needs: sections.needs, working: sections.working, recent: recent, unread: sections.unread };
    }

    // The rows the filter leaves, in order.
    function visible() {
        const q = query();
        const sec = shown();
        const out = [];
        for (const group of [sec.needs, sec.working, sec.recent]) {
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
        for (const group of [sec.needs, sec.working, sec.recent]) {
            for (const e of group) {
                if (model.matches(e, q)) {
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

    // Picks so far, and the question showing, by form id.
    const drafts = dict();
    const tabs = dict();

    function tabOf(b) {
        return Math.min(Math.max(tabs[b.id] || 1, 1), Math.max(1, b.fields.length));
    }

    function setTab(b, tab) {
        tabs[b.id] = Math.min(Math.max(tab, 1), Math.max(1, b.fields.length));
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

    // The typed answers of form `b`'s questions, from the fields, in order.
    function draftOf(b) {
        let draft = drafts[b.id];
        if (draft == null) {
            draft = reply.emptyDraft();
            drafts[b.id] = draft;
        }
        let i = 0;
        for (const f of b.fields) {
            if (reply.typable(f)) {
                i += 1;
                const field = answers[i - 1];
                draft.typed[f.key] = field ? field.Text() : undefined;
            }
        }
        return draft;
    }

    function send(id, choice, method, path, body) {
        if (sending.kind === "sending") {
            return;
        }
        attempts += 1;
        const attempt = attempts;
        sending = { kind: "sending", id: id, choice: choice, attempt: attempt };
        changed.Fire();
        task.spawn(async function () {
            let res;
            try {
                res = await Server.RequestAsync(method, "local:" + path, body);
            } catch (_err) {
                // No raw exception text in the toast: the plugin's own message and the status.
                res = { ok: false, status: 0 };
            }
            if (sending.kind !== "sending" || sending.attempt !== attempt) {
                return;
            }
            sending = { kind: "idle" };
            if (res.ok) {
                delete drafts[id];
                delete tabs[id];
                hoverStep({ type: "reset" });
                // It's answered: out of Blocked now, not after the next read.
                replied[id] = System.Now();
                task.delay(30, function () {
                    delete replied[id];
                });
                for (const root of Object.keys(extra.blocked)) {
                    const blocked = extra.blocked[root];
                    if (blocked && blocked.id === id) {
                        delete extra.blocked[root];
                    }
                }
                recompute(true);
                read();
            } else {
                // The host's mapped failure text only; an exception's own message never reaches
                // the toast.
                Toast.Show({ title: I18n.T("reply.failed"), description: res.error || "HTTP " + res.status, variant: "error" });
            }
            changed.Fire();
        });
    }

    function formPath(b) {
        return "/api/session/" + Server.EncodeUri(b.sessionId) + "/form/" + Server.EncodeUri(b.id);
    }

    function submit(b) {
        const answer = reply.answer(b.fields, draftOf(b));
        if (answer) {
            send(b.id, "submit", "POST", formPath(b) + "/reply", { answer: answer });
        }
    }

    // Defined with the keyboard's card handling below: the question moved on, so its answers take
    // the keyboard if it was in the card.
    /** @type {(b: any) => void} */
    let followCard = function () {};

    function pick(b, f, value) {
        if (sending.kind === "sending") {
            return;
        }
        if (reply.instant(b)) {
            if (!drafts[b.id]) {
                drafts[b.id] = reply.emptyDraft();
            }
            reply.pick(drafts[b.id], f, value);
            const answer = reply.ownAnswer(f.key, f.kind === "boolean" ? value === "true" : value);
            send(b.id, f.key + "=" + value, "POST", formPath(b) + "/reply", { answer: answer });
            return;
        }
        if (!drafts[b.id]) {
            drafts[b.id] = reply.emptyDraft();
        }
        const draft = drafts[b.id];
        reply.pick(draft, f, value);
        // One answer to pick: on to the next question, as Rune's dock goes on.
        if (f.kind !== "multi" && tabOf(b) < b.fields.length) {
            tabs[b.id] = tabOf(b) + 1;
            followCard(b);
        }
        changed.Fire();
    }

    function advance(b) {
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
    for (const field of answers) {
        field.Changed.Connect(function () {
            changed.Fire();
        });
        field.Submitted.Connect(function () {
            const b = shownQuestion();
            if (b) {
                advance(b);
            }
        });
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
        const b = e.blocked;
        task.delay(0.05, function () {
            if (keyboardIn !== view.key(e)) {
                return;
            }
            if (b && b.kind === "permission") {
                Layout.Focus("perm-once");
            } else if (b && b.kind === "question") {
                const f = b.fields[tabOf(b) - 1];
                if (f && reply.options(f, I18n).length > 0) {
                    Layout.Focus("ans-options");
                } else if (f && reply.typable(f)) {
                    focusOnly(answers[typedIndex(b, f) - 1]);
                } else {
                    Layout.Focus("inbox-pill-hover");
                }
            } else {
                Layout.Focus("inbox-pill-hover");
            }
        });
    }
    function enterCard(e) {
        const k = view.key(e);
        hoverStep({ type: "reset" });
        hoverStep({ type: "entered", key: k, blocked: true });
        hoverStep({ type: "card.entered" });
        keyboardIn = k;
        changed.Fire();
        focusCard(e);
    }
    function leaveCard(e) {
        keyboardIn = null;
        hoverStep({ type: "reset" });
        changed.Fire();
        task.delay(0.05, function () {
            focusRow(e);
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
            const sidebar = buttonPosition.Get() === "sidebar";
            const version = changed.Version() + ":" + (current ? current.id : "") + ":" + q + ":" + (h || "") + ":" + Theme.Current().id + ":" + Theme.IsDark() + ":" + I18n.Locale().id + ":" + (sidebar ? "sidebar" : "");
            return v.Memo("inbox", version, function () {
                return view.render(v, {
                    I18n: I18n,
                    sections: shown(),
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
                    focusAnswer: focusOnly,
                    keepFocus: function (field) {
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
                        send(b.id, decision, "POST", "/api/session/" + Server.EncodeUri(b.sessionId) + "/permission/" + Server.EncodeUri(b.id) + "/reply", { decision: decision });
                    },
                });
            });
        },
    });

    // Hiding the button leaves the shortcut available.
    const buttonHidden = Store.Value("buttonHidden", false);
    // Where the button shows: beside Review in the session header (the default), in the sidebar's
    // header, or Rune's titlebar. One button at a time; the shortcut works with any of them, and
    // with none when a slot is absent or the button is hidden.
    const buttonPosition = Store.Value("buttonPosition", "header");
    // How far back Recent reaches: a number of days, or 0 for no limit. Catch up and Working are
    // unaffected, and an older session is only hidden, never dropped.
    const recentDays = Store.Value("recentDays", 30);

    // Whether this placement's button shows now: it is the chosen one and the button isn't hidden.
    function shows(name) {
        return buttonPosition.Get() === name && !buttonHidden.Get();
    }

    historyEntry(ctx);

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
                    { value: "sidebar", label: I18n.T("setting.position.sidebar") },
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

    // The same button in the session header and the sidebar header: the inbox icon and, with
    // something to catch up, its count in a small tag to the right of the icon. Its box is a fixed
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

    function trigger(view, key, compact) {
        const count = sections.needs.length;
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

    // -----------------------------------------------------------------------------------------
    // The titlebar button, for Rune's default placement.

    const item = ctx.AddTitlebarItem({
        id: ITEM,
        show: function () {
            if (!shows("rune") || Dialog.AnyOpen()) {
                return null;
            }
            changed.Version();
            const count = sections.needs.length;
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
            const pin = buttonPosition.Get() === "sidebar" ? { top: 36, left: 16 } : { top: 36, right: 16 };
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

// Opencode Activity: the Inbox layout's session list, in the Top tabs layout. A button at the
// titlebar's end (or ⌘L) opens a popover with the sessions that are blocked on you (a permission
// or a question), the ones working, and the recent ones, a dot marking those that finished while
// you weren't looking; a click opens the session in its tab, and resting on a blocked one shows a
// card that answers it.
//
// Plugins can only add titlebar items at the titlebar's trailing end, so the button sits there
// rather than beside Home, Search and Automations, which the app draws itself. The host draws a
// titlebar item as a tinted pill with a label, so the plugin draws its own button instead, in
// the window overlay, styled as the titlebar's nav buttons (`nav_button`: 36 x 28, a 16 pt icon
// in icon-weak, the hover and pressed washes). The titlebar item stays, with no label, under the
// button: it keeps the tab strip from running under it.
//
// Keyboard: the popover opens on Filter; ↓ and ↑ go to the first and last row, the list is one Tab
// stop that ↑ ↓ Home End move through and Return opens, ← on a blocked row goes into its reply
// card (its answers take ↑ ↓ and Space or Return, Tab reaches the typed answer and Send), and
// Escape or → goes back to the row.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const model = require("./model");
const view = require("./view");
const hover = require("./hover");
const reply = require("./reply");

const ITEM = "inbox";
const POPOVER = "inbox";
// The button's key, which the popover hangs from.
const TRIGGER = "inbox-pill-trigger";
// Where the titlebar's nav buttons sit: 8 down, 28 tall.
const TOP = 8;
// From the window's end to the button, so it centers on the titlebar item's 20 pt circle: 24 in,
// or 8 in a narrow window (`titlebar.rs`).
const END = 16;
const END_NARROW = 0;
// The app's own server's live sessions (not archived) read for which still exist, their read
// marks and run starts.
const READ_LIMIT = 500;
// The most folders asked for pending questions and permissions per read.
const MAX_DIRS = 40;
// Fields for typed answers on the reply card: one per question that takes one, reused across
// cards.
const ANSWER_FIELDS = 6;
// How long a burst of server events settles before the plugin reads again.
const SETTLE = 0.4;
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

function isObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
}

function clamp(n, lo, hi) {
    return Math.min(Math.max(n, lo), hi);
}

module.exports = plugin.defineWindow((ctx) => {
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
    const Commands = ctx.GetService("Commands");
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();
    const filter = ctx.CreateEditor();
    const answers = [];
    for (let i = 0; i < ANSWER_FIELDS; i++) {
        answers.push(ctx.CreateEditor());
    }
    // One field holds the keyboard at a time. A plugin field keeps claiming focus while its
    // editor says it's focused, so a field taking focus clears the others' (else Filter takes it
    // back).
    const editors = [filter, ...answers];
    // The field that last took the keyboard, which a press on the reply card off its controls
    // gives it back to.
    let lastFocused = filter;
    function focusOnly(target) {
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
        field.FocusChanged.Connect((on) => {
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
    // Requests answered from here, by id, with when: a read that began before the answer landed
    // still lists them, and mustn't put them back.
    const replied = {};
    let digest = "";
    // Which blocked session's reply card shows beside the list (`hover.js`), and where.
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
                task.delay(effect.seconds, () => {
                    hoverStep({ type: "timer", token });
                });
            }
        }
    }

    function routed() {
        const ids = {};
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
        task.delay(0.25, () => {
            queued = false;
            recompute();
        });
    }
    Sessions.Changed.Connect(soon);
    Sessions.RoutedChanged.Connect(soon);
    Servers.Changed.Connect(soon);

    // ---------------------------------------------------------------------------------------------
    // What the app's own server adds: each session's read mark and run start, and what each
    // blocked session waits for.

    async function get(path) {
        const res = await Server.RequestAsync("GET", "local:" + path);
        return res.ok ? res.json : undefined;
    }

    function location(directory) {
        return `?location%5Bdirectory%5D=${Server.EncodeUri(directory)}`;
    }

    // `permission.asked`'s request, as Rune's dock reads it (`opencode-kit` `parse_permission`):
    // its message, else the action and what it acts on, and the tool's arguments as `key: value`
    // lines.
    function permissionOf(item) {
        if (!str(item.id)) {
            return undefined;
        }
        const resources = Array.isArray(item.resources) ? item.resources.join(", ") : "";
        const action = str(item.action) || "";
        const text = str(item.message) || (resources !== "" ? `${action}: ${resources}` : action);
        const input = [];
        const args = isObject(item.metadata) ? item.metadata.input : undefined;
        if (isObject(args)) {
            for (const [k, v] of Object.entries(args)) {
                input.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
            }
            input.sort();
        }
        return { kind: "permission", id: item.id, sessionId: item.sessionID, text, input };
    }

    // A pending form, as Rune's dock reads it (`parse_form`): its shown fields, each a short
    // header (`title`) over the question (`description`), with its options.
    function questionOf(item) {
        if (!str(item.id) || (isObject(item.state) && item.state.status != null && item.state.status !== "pending")) {
            return undefined;
        }
        const fields = [];
        for (const f of Array.isArray(item.fields) ? item.fields : []) {
            if (!isObject(f) || f.hidden === true || f.type === "external" || !str(f.key)) {
                continue;
            }
            const options = [];
            for (const o of Array.isArray(f.options) ? f.options : []) {
                if (isObject(o) && (str(o.value) || str(o.label))) {
                    const value = str(o.value) || str(o.label);
                    options.push({ value, label: str(o.label) || value, description: str(o.description) });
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
                kind,
                options,
                custom: f.custom === true,
                required: f.required === true,
            });
        }
        const first = fields[0];
        const text = (first && (first.description !== "" ? first.description : first.title)) || str(item.title) || "";
        return { kind: "question", id: item.id, sessionId: item.sessionID, title: str(item.title) || "", text, fields };
    }

    async function readOnce() {
        const at = System.Now();
        const json = await get(`/api/session?limit=${READ_LIMIT}&order=desc&archived=false`);
        if (!isObject(json) || !Array.isArray(json.data)) {
            return;
        }
        const reads = {};
        const parents = {};
        const ids = {};
        let cutoff = Infinity;
        for (const s of json.data) {
            if (isObject(s) && typeof s.id === "string") {
                const t = isObject(s.time) ? s.time : {};
                ids[s.id] = true;
                cutoff = Math.min(cutoff, num(t.updated) ?? cutoff);
                reads[s.id] = { idle: num(t.idle), viewed: num(t.viewed), busy: num(t.busy) };
                if (typeof s.parentID === "string") {
                    parents[s.id] = s.parentID;
                }
            }
        }
        extra.reads = reads;
        extra.live = { ids, at, complete: json.data.length < READ_LIMIT, cutoff: cutoff === Infinity ? 0 : cutoff };
        recompute();

        // Up a session's parents to its family's root.
        function rootOf(id) {
            let cur = id;
            for (let i = 0; i < 32; i++) {
                let parent = parents[cur];
                if (parent === undefined) {
                    const s = Sessions.Get(cur);
                    parent = s ? s.parentId : undefined;
                }
                if (!parent) {
                    return cur;
                }
                cur = parent;
            }
            return cur;
        }

        // The folders to ask for pending questions and permissions: every folder a recent root
        // session of the app's own server works in, newest first, and any the app already knows
        // has a session waiting.
        const blocked = {};
        const dirs = [];
        const seen = {};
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
            if (isObject(s) && s.parentID == null && isObject(s.location)) {
                want(s.location.directory);
            }
        }
        // Every folder at once: one at a time, a read takes seconds and Blocked lags behind.
        await Promise.all(
            dirs.map(async (dir) => {
                try {
                    const perms = await get("/api/permission/request" + location(dir));
                    if (isObject(perms) && Array.isArray(perms.data)) {
                        for (const item of perms.data) {
                            if (isObject(item) && typeof item.sessionID === "string") {
                                const root = rootOf(item.sessionID);
                                if (!replied[item.id]) {
                                    blocked[root] = blocked[root] || permissionOf(item);
                                }
                            }
                        }
                    }
                    const forms = await get("/api/form" + location(dir));
                    if (isObject(forms) && Array.isArray(forms.data)) {
                        for (const item of forms.data) {
                            if (isObject(item) && typeof item.sessionID === "string") {
                                const root = rootOf(item.sessionID);
                                if (!replied[item.id]) {
                                    blocked[root] = blocked[root] || questionOf(item);
                                }
                            }
                        }
                    }
                } catch (err) {
                    console.warn(`inbox: reading ${dir} failed: ${err}`);
                }
            })
        );
        extra.blocked = blocked;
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
        task.spawn(async () => {
            for (;;) {
                reading = "running";
                try {
                    await readOnce();
                } catch (err) {
                    console.warn(`inbox: read failed: ${err}`);
                }
                if (reading !== "again") {
                    break;
                }
            }
            reading = "idle";
            recompute(true);
        });
    }

    // A burst of the server's events reads once, `SETTLE` after the first.
    let settling = false;
    function readSoon() {
        if (settling) {
            return;
        }
        settling = true;
        task.delay(SETTLE, () => {
            settling = false;
            read();
        });
    }
    for (const prefix of EVENTS) {
        Server.OnEvent(prefix).Connect((event) => {
            if (event.serverId === "local") {
                readSoon();
            }
        });
    }

    // ---------------------------------------------------------------------------------------------
    // The popover.

    // While the popover shows, its ages tick.
    let ticking = false;
    function tick() {
        if (ticking) {
            return;
        }
        ticking = true;
        task.spawn(async () => {
            let since = 0;
            for (;;) {
                await task.wait(1);
                if (!Popover.IsOpen(POPOVER)) {
                    break;
                }
                since += 1;
                // Every second while a run under a minute old shows its seconds, else every 20.
                const t = System.Now();
                const fresh = sections.working.some((e) => t - e.since < 60000);
                if (fresh || since >= 20) {
                    since = 0;
                    changed.Fire();
                }
            }
            ticking = false;
        });
    }

    function toggle() {
        const opening = !Popover.IsOpen(POPOVER);
        hoverStep({ type: "reset" });
        if (opening) {
            filter.SetText("");
            recompute(true);
            read();
        }
        Popover.Toggle({
            id: POPOVER,
            anchorKey: TRIGGER,
            triggerKey: TRIGGER,
            side: "bottom",
            align: "end",
            gap: 6,
        });
        if (opening) {
            tick();
            task.defer(() => {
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
        return filter.Text().toLowerCase().replace(/^\s+/, "");
    }

    // The rows the filter leaves, in order.
    function visible() {
        const q = query();
        return [...sections.needs, ...sections.working, ...sections.recent].filter((e) => model.matches(e, q));
    }

    filter.Changed.Connect(() => {
        hoverStep({ type: "reset" });
        changed.Fire();
    });
    // ↓ from Filter to the first row, ↑ to the last (Filter sits under the list); from there the
    // list's focus group moves between rows.
    function focusRow(e) {
        Layout.Focus(`row-${view.key(e)}`);
    }
    filter.KeyPressed.Connect((name) => {
        const rows = visible();
        const e = name === "ArrowDown" ? rows[0] : name === "ArrowUp" ? rows[rows.length - 1] : undefined;
        if (e) {
            focusRow(e);
        }
    });
    // Enter opens the first card the filter leaves.
    filter.Submitted.Connect(() => {
        const e = visible()[0];
        if (e) {
            open(e);
        }
    });

    function serverName(key) {
        for (const s of Servers.List()) {
            if (s.key === key && !s.isLocal) {
                return s.name;
            }
        }
        // The app's own server, as its picker names it.
        return I18n.T("server.this");
    }

    // ---------------------------------------------------------------------------------------------
    // Replying from the reply card, as Rune's own dock replies (`opencode-kit` `reply_form`,
    // `reply_permission`, `cancel_form`).

    // Picks so far, and the question showing (from 1), by form id.
    const drafts = {};
    const tabs = {};

    function tabOf(b) {
        return clamp(tabs[b.id] || 1, 1, Math.max(1, b.fields.length));
    }

    function setTab(b, tab) {
        tabs[b.id] = clamp(tab, 1, Math.max(1, b.fields.length));
        changed.Fire();
    }

    // The answer field of question `f`, from 1: one per question that takes typing, in order.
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
    // A reply on its way to the server: `choice` is what was pressed (a decision, an option,
    // submit), so its control shows the spinner.
    let sending = { kind: "idle" };
    let attempts = 0;

    // The typed answers of form `b`'s questions, from the fields, in order.
    function draftOf(b) {
        let draft = drafts[b.id];
        if (!draft) {
            draft = reply.emptyDraft();
            drafts[b.id] = draft;
        }
        let i = 0;
        for (const f of b.fields) {
            if (reply.typable(f)) {
                const field = answers[i];
                i += 1;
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
        sending = { kind: "sending", id, choice, attempt };
        changed.Fire();
        task.spawn(async () => {
            const res = await Server.RequestAsync(method, "local:" + path, body);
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
                task.delay(30, () => {
                    delete replied[id];
                });
                for (const [root, blocked] of Object.entries(extra.blocked)) {
                    if (blocked && blocked.id === id) {
                        delete extra.blocked[root];
                    }
                }
                recompute(true);
                read();
            } else {
                Toast.Show({ title: I18n.T("reply.failed"), description: res.error || `HTTP ${res.status}`, variant: "error" });
            }
            changed.Fire();
        });
    }

    function formPath(b) {
        return `/api/session/${Server.EncodeUri(b.sessionId)}/form/${Server.EncodeUri(b.id)}`;
    }

    function submit(b) {
        const answer = reply.answer(b.fields, draftOf(b));
        if (answer) {
            send(b.id, "submit", "POST", formPath(b) + "/reply", { answer });
        }
    }

    function pick(b, f, value) {
        if (sending.kind === "sending") {
            return;
        }
        if (reply.instant(b)) {
            const answer = {};
            answer[f.key] = f.kind === "boolean" ? value === "true" : value;
            drafts[b.id] = drafts[b.id] || reply.emptyDraft();
            reply.pick(drafts[b.id], f, value);
            send(b.id, `${f.key}=${value}`, "POST", formPath(b) + "/reply", { answer });
            return;
        }
        const draft = drafts[b.id] || reply.emptyDraft();
        drafts[b.id] = draft;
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

    // The card shows exactly one form, so Enter in any of its fields submits it when it's
    // answered.
    function shownQuestion() {
        const key = hover.shown(hoverState);
        if (key == null) {
            return undefined;
        }
        for (const e of sections.needs) {
            const b = e.blocked;
            if (view.key(e) === key && b && b.kind === "question") {
                return b;
            }
        }
        return undefined;
    }
    for (const field of answers) {
        field.Changed.Connect(() => {
            changed.Fire();
        });
        field.Submitted.Connect(() => {
            const b = shownQuestion();
            if (b) {
                advance(b);
            }
        });
    }

    // The keyboard in the reply card: ← on a blocked row opens its card and moves in, to its
    // answers (or its answer field, or Allow once); Escape or → goes back to the row. While it's
    // in, the card follows the questions: the next one's answers take the keyboard.
    let keyboardIn = null;
    function entryOf(key) {
        return sections.needs.find((e) => view.key(e) === key);
    }
    function focusCard(e) {
        const b = e.blocked;
        task.delay(0.05, () => {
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
        const key = view.key(e);
        hoverStep({ type: "reset" });
        hoverStep({ type: "entered", key, blocked: true });
        hoverStep({ type: "card.entered" });
        keyboardIn = key;
        changed.Fire();
        focusCard(e);
    }
    function leaveCard(e) {
        keyboardIn = null;
        hoverStep({ type: "reset" });
        changed.Fire();
        task.delay(0.05, () => {
            focusRow(e);
        });
    }
    // The question moved on (a pick, Next, a step): its answers take the keyboard if it was in.
    function followCard(b) {
        if (keyboardIn == null) {
            return;
        }
        const e = entryOf(keyboardIn);
        if (e && e.blocked && e.blocked.id === b.id) {
            focusCard(e);
        }
    }
    for (const field of answers) {
        field.KeyPressed.Connect((name) => {
            if (name === "Escape") {
                const key = hover.shown(hoverState);
                const e = key != null ? entryOf(key) : undefined;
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
        return answers.some((field) => field.Focused());
    }

    ctx.AddPopover({
        id: POPOVER,
        title: I18n.T("inbox"),
        render(v, _props) {
            const current = Sessions.Routed();
            const h = hover.shown(hoverState);
            const q = query();
            const version = `${changed.Version()}:${current ? current.id : ""}:${q}:${h || ""}:${Theme.Current().id}:${Theme.IsDark()}:${I18n.Locale().id}`;
            return v.Memo("inbox", version, () =>
                view.render(v, {
                    I18n,
                    sections,
                    now: System.Now(),
                    query: q,
                    filter,
                    hovered: h,
                    serverName,
                    open,
                    hover(e, entered) {
                        if (entered && keyboardIn != null && keyboardIn !== view.key(e) && !locked()) {
                            keyboardIn = null;
                        }
                        const key = view.key(e);
                        if (!entered) {
                            hoverStep({ type: "left", key, inList: pointerInList });
                        } else if (!(hover.held(hoverState) && locked())) {
                            hoverStep({ type: "entered", key, blocked: e.status === "approval" || e.status === "input" });
                        }
                    },
                    hoverList(entered) {
                        pointerInList = entered;
                        if (!entered) {
                            hoverStep({ type: "list.left" });
                        }
                    },
                    hoverCard(entered) {
                        hoverStep(entered ? { type: "card.entered" } : { type: "card.left" });
                    },
                    dismiss() {
                        hoverStep({ type: "reset" });
                        Popover.Close();
                    },
                    answers,
                    tab: tabOf,
                    setTab,
                    advance,
                    answered,
                    typedIndex,
                    cardTop(key, top) {
                        const frozen = frozenTop;
                        if (frozen && frozen.key === key) {
                            return frozen.top;
                        }
                        frozenTop = { key, top };
                        return top;
                    },
                    focusAnswer: focusOnly,
                    keepFocus(field) {
                        focusOnly(field || lastFocused);
                        changed.Fire();
                    },
                    enterCard,
                    leaveCard,
                    draft: draftOf,
                    answer(b) {
                        return reply.answer(b.fields, draftOf(b));
                    },
                    sending,
                    pick,
                    submit,
                    decide(b, decision) {
                        send(
                            b.id,
                            decision,
                            "POST",
                            `/api/session/${Server.EncodeUri(b.sessionId)}/permission/${Server.EncodeUri(b.id)}/reply`,
                            { decision }
                        );
                    },
                })
            );
        },
    });

    // Whether the titlebar button shows. Plugins can't read the tab layout, so outside Top tabs
    // it's hidden from the palette; ⌘L still opens the inbox, beside an unseen anchor where it
    // was.
    const buttonHidden = Store.Value("buttonHidden", false);

    ctx.AddCommand({
        id: "toggle",
        title: I18n.T("command.toggle"),
        description: I18n.T("command.toggle.description"),
        keywords: "inbox blocked attention working recent unread sessions",
        bind: "mod+l",
        run() {
            toggle();
        },
    });

    ctx.AddCommand({
        id: "button",
        title: I18n.T("command.button"),
        description: I18n.T("command.button.description"),
        keywords: "inbox button titlebar show hide layout tabs sidebar",
        run() {
            const hide = !buttonHidden.Get();
            buttonHidden.Set(hide);
            Toast.Info(I18n.T(hide ? "button.hidden" : "button.shown"), hide ? I18n.T("button.hidden.description") : undefined);
        },
    });

    // ---------------------------------------------------------------------------------------------
    // The titlebar button.

    // Holds the button's place at the titlebar's end; the button covers it. The overlay draws
    // above the app's dialogs and their scrim, so while one is open neither shows.
    const item = ctx.AddTitlebarItem({
        id: ITEM,
        show() {
            if (Dialog.AnyOpen() || buttonHidden.Get()) {
                return null;
            }
            return { label: "", title: I18n.T("inbox"), icon: "inbox" };
        },
        run: toggle,
    });

    // The host reads the item's `show` again only on a refresh: when a dialog opens or closes,
    // the button's render (which follows dialogs) asks for one.
    let dialogShown = false;

    // The button, over the titlebar item.
    ctx.AddSlot({
        id: "trigger",
        at: "window.overlay",
        render(v, _props) {
            const dialog = Dialog.AnyOpen();
            if (dialog !== dialogShown) {
                dialogShown = dialog;
                task.defer(() => {
                    item.Refresh();
                });
            }
            if (dialog) {
                return null;
            }
            const narrow = Layout.Narrow();
            const right = narrow ? END_NARROW : END;
            if (buttonHidden.Get()) {
                // No button, but the popover still needs its anchor for ⌘L: an unseen box where
                // the button was, which presses pass through.
                return ui.box({ pin: { top: TOP, right }, w: 36, h: 28 }, [ui.box({ key: TRIGGER, w: 36, h: 28 })]);
            }
            const isOpen = Popover.IsOpen(POPOVER);
            const needs = sections.needs.length;
            const working = sections.working.length;
            const keys = Commands.Keybind(`${ctx.id}.toggle`);
            const version = `${isOpen}:${needs}:${working}:${narrow}:${keys || ""}:${Theme.Current().id}:${Theme.IsDark()}:${I18n.Locale().id}`;
            return v.Memo("trigger", version, () => {
                const title = I18n.T("pill.title", { count: needs, working });
                const buttonProps = {
                    key: TRIGGER,
                    role: "button",
                    label: title,
                    help: keys ? `${I18n.T("inbox")}  ${keys}` : I18n.T("inbox"),
                    w: 36,
                    h: 28,
                    center: true,
                    radius: 6,
                    hover: "surface-hover",
                    press: "surface-press",
                    hoverTransition: "instant",
                    onPress: v.Handler(toggle),
                };
                if (isOpen) {
                    buttonProps.fill = "surface-press";
                }
                // An opaque backing in the titlebar's color (the window's deep background, which
                // bg-weak names) hides the item's circle under the button, whose own hover wash
                // is translucent.
                return ui.box({ pin: { top: TOP, right }, w: 36, h: 28, fill: "bg-weak" }, [
                    ui.row(buttonProps, [
                        ui.icon("inbox", { size: 16, color: isOpen ? "icon-base" : "icon-weak" }),
                        // Something to catch up on (blocked or unread): a dot on the icon's
                        // corner, ringed in the titlebar's color so it reads apart from the tray.
                        needs > 0
                            ? ui.box({ key: "inbox-pill-dot", pin: { top: 3, right: 7 }, w: 9, h: 9, radius: 4.5, fill: "accent", border: "bg-weak", borderWidth: 1.5 })
                            : null,
                    ]),
                ]);
            });
        },
    });

    // Shown or hidden from the palette (or another window): the titlebar keeps or frees its room.
    buttonHidden.Changed.Connect(() => {
        item.Refresh();
        changed.Fire();
    });

    task.defer(() => {
        recompute(true);
        read();
    });
});
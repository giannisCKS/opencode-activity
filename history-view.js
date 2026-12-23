// The Session history dialog: one centered, host-drawn modal (Dialog size `large`), with a fixed
// header (search and the project, status and time filters, compact help), a list that builds only
// its visible rows, and a footer that says what is listed and offers Refresh and the next page.
// Rows carry their archive state in words as well as by tone: Archived is distinct from Not
// archived, and neither claims desktop visibility. The header's More… overflow reaches Archived
// recovery without adding a primary tab, keeps concise Archive/Unarchive and Hide/Mute help, and
// the footer marks refreshing and stale snapshots plainly.
//
// Every label comes from the catalog. A row's press opens that session; a confirmed active row's
// own Archive button and an archived row's own Unarchive button, each a sibling of the row in an
// overflow-safe trailing chip, change the archive state and never open it. Nothing here simulates
// Desktop Hide or deletes.

const ui = require("@opencode/ui");
const history = require("@self/history");

// A row's two lines: the title, then the project, the two dates and the archive state.
const ROW_H = 56;
const ROOT = Object.freeze({ w: "full", h: "full", direction: "col", px: 16, py: 12 });
const HEAD = Object.freeze({ w: "full", direction: "col", gap: 8, pb: 10 });
// Two explicit toolbar rows: Search sessions beside the project picker, then the three native
// filters. The host's large dialog is 680 points wide (648 inside the 16 point padding), so all
// five controls cannot share one row: one row forced the filter cell to shrink below its selects,
// which then drew their hover areas under More and squeezed Search sessions. Each row wraps its
// own children when even the two-row minimum cannot fit, so no control ever overlaps another.
const TOOLBAR_ROW = Object.freeze({ w: "full", gap: 8, align: "center", wrap: true });
const FIELD_WIDTH = 200;
const FIELD_MIN_W = 180;
const SELECT_WIDTH = 120;
const SELECT_MIN_W = 112;
const CONTROL_H = 28;
// The filter controls keep equal width and height on every row, with a shared minimum: the
// native selects grow to fill the row, shrink together when it narrows, and wrap as whole
// controls below their combined flex base instead of squeezing into each other's hover area.
const FILTER_SELECT = Object.freeze({ w: SELECT_WIDTH, h: CONTROL_H, grow: 1, shrink: true, minW: SELECT_MIN_W });
const LIST = Object.freeze({ key: "session-history-list", w: "full", grow: 1, minH: 0, direction: "col", role: "list", scrollY: true });
const ROW = Object.freeze({ w: "full", direction: "col", px: 12, py: 7, gap: 2, radius: 6, role: "button", hoverTransition: "instant", hoverGroup: true });
// A row's own Archive or Unarchive button sits beside the row, never inside it: a nested control's
// press reaches the pressable ancestor, so a button inside the row would also open the session.
// The row takes the width that leaves, and the button keeps its own.
const ROW_SLOT = Object.freeze({ w: "full", direction: "row", align: "center", gap: 8 });
const ROW_FILL = Object.freeze({ grow: 1, shrink: true, minW: 0 });
// A quiet secondary action beside the row: `ghost-muted` is the host's own softer ghost, so the
// button reads as available without competing with the row's title. Archive and Unarchive share
// this one shape, mirroring each other by row state.
const ACTION_BUTTON = Object.freeze({ h: 24, px: 8, radius: 4, variant: "ghost-muted", size: "small" });
// ui.button takes no fill or border props, so the chip is a non-interactive wrapper around it:
// the row's archive-chip tokens (surface-1, border-weak), with the button's own hover and focus
// ring drawn on top.
const ACTION_CHIP = Object.freeze({ radius: 4, fill: "surface-1", border: "border-weak", shrink: false });
const LIT = Object.freeze({ key: "lit", pin: { top: 0, left: 0, right: 0, bottom: 0 }, radius: 6, fill: "surface-hover", revealOnHover: true, enter: "none", exit: "none" });
const LINE1 = Object.freeze({ w: "full", h: 18, gap: 8, align: "center" });
const LINE2 = Object.freeze({ w: "full", h: 16, gap: 8, align: "center" });
const TITLE = Object.freeze({ size: 13, weight: "medium", lineHeight: 18, color: "text-base", noWrap: true, truncate: true, grow: 1, shrink: true, minW: 0, dir: "auto" });
const META = Object.freeze({ size: 12, lineHeight: 16, color: "text-weak", noWrap: true, truncate: true, grow: 1, shrink: true, minW: 0 });
// Both dates share one bounded line: each truncates rather than overflowing a narrow row, while
// the row's accessible label always carries the full text.
const AGE = Object.freeze({ size: 12, lineHeight: 16, color: "text-faint", tabular: true, noWrap: true, truncate: true, shrink: true, minW: 0 });
// Archive state in words, in a chip: filled for archived, outlined for active.
const BADGE = Object.freeze({ px: 6, h: 18, radius: 4, align: "center", shrink: false });
const BADGE_TEXT = Object.freeze({ size: 11, lineHeight: 14, color: "text-weak", noWrap: true });
const FOOT = Object.freeze({ w: "full", px: 2, pt: 8, gap: 8, align: "center", justify: "between" });
// The footer's lines (the count, the active window, and the status when it narrows) share the row
// with the page button: they wrap inside their own column instead of pushing it out.
const FOOT_INFO = Object.freeze({ gap: 2, grow: 1, shrink: true, minW: 0 });
const FOOT_TEXT = Object.freeze({ size: 12, lineHeight: 16, color: "text-faint", wrap: true, w: "full" });
const REFRESHING_TEXT = Object.freeze(Object.assign({}, FOOT_TEXT, { role: "status" }));
const FOOT_ACTIONS = Object.freeze({ gap: 8, align: "center", shrink: false });
// The compact help under the toolbar: the archive state is not desktop visibility.
const NOTES = Object.freeze({ w: "full", direction: "col", gap: 2 });
const HELP = Object.freeze({ size: 12, lineHeight: 16, color: "text-faint", wrap: true, w: "full" });
const STALE = Object.freeze({ w: "full", direction: "row", align: "center", gap: 6, px: 8, py: 6, radius: 6, fill: "surface-2", border: "border-weak" });
const STALE_TEXT = Object.freeze({ size: 12, lineHeight: 16, color: "text-weak", wrap: true, grow: 1, shrink: true, minW: 0, role: "status" });
const MIDDLE = Object.freeze({ w: "full", grow: 1, minH: 120, direction: "col", center: true, gap: 8 });
const MESSAGE = Object.freeze({ size: 13, lineHeight: 18, color: "text-faint", wrap: true, w: "full", textAlign: "center" });
// The project picker: a trigger in the toolbar and a native menu popover anchored under it. The
// popover's query is transient; the applied project is not. One nominal width is shared by the
// trigger's cell and the popover root: the registered width alone does not constrain the root, so
// the root states it itself.
const PROJECT_WIDTH = 200;
const PROJECT_COL = Object.freeze({ w: PROJECT_WIDTH, shrink: true, minW: 120 });
// The trigger matches the host's inline Select geometry: 28 points tall (the toolbar height),
// 8/4 padding, a 4 point gap and a 16 point muted chevron after the label, with the same
// transparent rest state and hover/press fills. Its label is 13/16 medium like a select's value
// and truncates before the chevron, so all four dropdowns share label and chevron rhythm without
// owning overlapping hit or hover areas.
const PROJECT_TRIGGER = Object.freeze({ w: "full", h: CONTROL_H, pl: 8, pr: 4, gap: 4, align: "center", direction: "row", radius: 4, role: "button", menuTrigger: true, hoverGroup: true, hover: "surface-hover", press: "surface-press", hoverTransition: "instant" });
const PROJECT_TEXT = Object.freeze({ size: 13, weight: "medium", lineHeight: 16, color: "text-base", textAlign: "start", noWrap: true, truncate: true, shrink: true, minW: 0 });
// The popover's content: a real themed surface at the shared nominal width, drawn by the host
// layer. The options scroller below stays capped and shrinkable.
const PROJECT_POPOVER = Object.freeze({ w: PROJECT_WIDTH, gap: 6, pad: 8, radius: 8, fill: "surface-1", shadow: "floating", shrink: true, minH: 0 });
// About four compact rows: 4 x 26 plus three 2pt gaps.
const PROJECT_LIST = Object.freeze({ w: "full", direction: "col", gap: 2, role: "list", focusGroup: true, maxH: 112, minH: 0, shrink: true, scrollY: true });
const PROJECT_ROW = Object.freeze({ w: "full", h: 26, px: 8, py: 5, gap: 6, align: "center", direction: "row", radius: 4, role: "button", hoverGroup: true, hover: "surface-hover", press: "surface-press", hoverTransition: "instant" });
const PROJECT_ROW_TEXT = Object.freeze({ size: 12, lineHeight: 16, color: "text-base", textAlign: "start", noWrap: true, truncate: true, grow: 1, shrink: true, minW: 0 });
const PROJECT_NOTE = Object.freeze({ size: 12, lineHeight: 16, color: "text-faint", wrap: true, w: "full", role: "status" });
// The header's More overflow: a native select with an ellipsis placeholder and one explicit
// Archived recovery option. It is not a primary tab: the default list and the Status filter stay
// as they are, and picking Archived recovery narrows the same list without offering a separate
// tab strip. It shares FILTER_SELECT so it sits on the same equal-width filter row.

// "just now", then minutes, hours and days, from a row's timestamp. Whole days is the floor.
function age(I18n, ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) {
        return I18n.T("history.age.now");
    } else if (s < 3600) {
        return I18n.T("history.age.minutes", { count: Math.floor(s / 60) });
    } else if (s < 86400) {
        return I18n.T("history.age.hours", { count: Math.floor(s / 3600) });
    }
    return I18n.T("history.age.days", { count: Math.floor(s / 86400) });
}

// The label the trigger shows: the current project's unfiltered option, the All entry, or the raw
// key when the project is no longer known. The picker's own query never changes it.
function projectLabel(env, value) {
    if (value == null || value === "all") {
        return env.I18n.T("history.filter.allProjects");
    }
    for (const option of (Array.isArray(env.projects) ? env.projects : [])) {
        if (option.value === value) {
            return option.label;
        }
    }
    if (value.indexOf("project:") === 0) {
        return value.slice("project:".length);
    }
    if (value.indexOf("dir:") === 0) {
        return value.slice("dir:".length);
    }
    return value;
}

// The project filter's trigger: the current label, truncated but whole in the accessible name, and
// one stable downward chevron. A native dismissal emits no plugin callback, so the trigger cannot
// render from the popover's open state; Escape, Return, placement and focus restoration are the
// host's own (the popover is anchored to this key).
function projectTrigger(v, env) {
    const label = projectLabel(env, env.project);
    return ui.frame(Object.assign({}, PROJECT_TRIGGER, {
        key: "session-history-project-trigger",
        label: env.I18n.T("history.project.trigger", { project: label }),
        onPress: v.Handler(function () {
            env.toggleProject();
        }),
    }), [
        ui.text(label, PROJECT_TEXT),
        ui.icon("chevron-down", { size: 16, color: "icon-weak", shrink: false }),
    ]);
}

// One pickable project. The current one is marked by its fill and by its accessible label, since a
// button's selected state is not announced on its own.
function projectRow(v, env, value, label, selected) {
    const kids = [ui.text(label, PROJECT_ROW_TEXT)];
    if (selected) {
        kids.push(ui.icon("check", { size: 12, color: "icon-base", shrink: false }));
    }
    return ui.frame(Object.assign({}, PROJECT_ROW, {
        key: "session-history-project-" + value,
        label: selected ? env.I18n.T("history.project.selected", { project: label }) : label,
        fill: selected ? "surface-3" : undefined,
        onPress: v.Handler(function () {
            env.pickProject(value);
        }),
    }), kids);
}

// The popover's content: its own search field, the matching options (All projects always first,
// then the ranked matches), and the empty/no-match notes. It reads no data: the controller's
// project list is already loaded. The host owns Escape, placement and focus: the field's focusDown
// gives Down a drawn target, and the focusGroup list invokes an option with Return.
function renderProject(v, env) {
    const I18n = env.I18n;
    const options = Array.isArray(env.projects) ? env.projects : [];
    const query = typeof env.query === "string" ? env.query : "";
    // Ranked, not merely filtered: the project whose name was typed leads, and a folder that only
    // contains that name follows it, so the best answer is the row the reader sees first.
    const matching = history.matchingProjects(options, query);
    const rows = [projectRow(v, env, "all", I18n.T("history.filter.allProjects"), env.project === "all")];
    for (const option of matching) {
        rows.push(projectRow(v, env, option.value, option.label, env.project === option.value));
    }
    // ArrowDown from the field always has a drawn target: the first match, else All. That is the
    // established behavior: with no query the field lands on All projects, not on an option.
    const down = query.trim() !== "" && matching.length > 0
        ? "session-history-project-" + matching[0].value
        : "session-history-project-all";
    const kids = [
        ui.field({
            key: "session-history-project-search",
            editor: env.editor,
            focusDown: down,
            placeholder: I18n.T("history.project.search"),
            label: I18n.T("history.project.search"),
            variant: "default",
            icon: "search",
            clearable: query !== "",
            w: "full",
        }),
    ];
    if (options.length === 0) {
        kids.push(ui.text(I18n.T("history.project.none"), PROJECT_NOTE));
    } else if (matching.length === 0 && query.trim() !== "") {
        kids.push(ui.text(I18n.T("history.project.noMatch"), PROJECT_NOTE));
    }
    // The list is keyed by its query, so a retype is a new scroller rather than the old one at the
    // old offset: the ranked first match is at the top where it is read, not scrolled out of view.
    kids.push(ui.frame(Object.assign({}, PROJECT_LIST, {
        key: "session-history-project-list:" + query,
    }), rows));
    return ui.col(PROJECT_POPOVER, kids);
}

// The project filter's toolbar cell: the trigger alone. Its popover is a host layer anchored to
// that key, so opening it adds no in-flow slot and moves neither the session field nor the time
// filter.
function projectFilter(v, env) {
    return ui.col(PROJECT_COL, [projectTrigger(v, env)]);
}

// The header overflow: a native, labelled select (`More…`) whose one option is Archived recovery.
// It opens the Archived filter through the existing setStatus callback, leaving the current query,
// project and time filters in place; the Status select still offers All / Not archived / Archived
// as the return path. The select stays at its placeholder after a pick, so the same overflow is
// available again on every draw and keyboard focus returns to it on dismissal by the host.
function overflowSelect(v, env) {
    const I18n = env.I18n;
    return ui.select(Object.assign({}, FILTER_SELECT, {
        key: "session-history-overflow",
        label: I18n.T("history.more.label"),
        placeholder: I18n.T("history.more.placeholder"),
        value: "",
        options: [{
            value: "archived",
            label: I18n.T("history.more.archived"),
        }],
        onChange: v.Handler(function (event) {
            const value = event && event.value;
            if (value === "archived") {
                env.setStatus("archived");
            }
        }),
    }));
}

// The one time-span wording, shared by the picker and the footer: all time, the catalog's own
// one-day string, then the counted days.
function timeLabel(I18n, days) {
    const count = Number(days);
    if (count === 0) {
        return I18n.T("history.filter.allTime");
    }
    if (count === 1) {
        return I18n.T("history.filter.days.one");
    }
    return I18n.T("history.filter.days", { count: count });
}

function timeOptions(env) {
    return history.DAY_PRESETS.map(function (days) {
        return { value: days, label: timeLabel(env.I18n, days) };
    });
}

function statusOf(env, item) {
    return item.archived ? env.I18n.T("history.status.archived") : env.I18n.T("history.status.active");
}

// The one archive-state wording shared by the picker's options and the empty state.
function statusLabel(I18n, status) {
    if (status === "archived") {
        return I18n.T("history.status.archived");
    }
    if (status === "active") {
        return I18n.T("history.status.active");
    }
    return I18n.T("history.filter.allStatuses");
}

// The applied status, with anything outside the three offered values read as "all": a stale or
// missing value narrows nothing, exactly as the model's own filter behaves.
function appliedStatus(env) {
    return env.status === "active" || env.status === "archived" ? env.status : "all";
}

function statusOptions(env) {
    return history.STATUS_PRESETS.map(function (status) {
        return { value: status, label: statusLabel(env.I18n, status) };
    });
}

// A row's translated dates, computed once and used by both the accessible label and the visible
// secondary line. Created is the server's own finite value: it is never derived from updated.
function stamps(env, item) {
    const out = { updated: env.I18n.T("history.updated", { age: age(env.I18n, env.now - item.updated) }) };
    if (Number.isFinite(item.created)) {
        out.created = env.I18n.T("history.created", { age: age(env.I18n, env.now - item.created) });
    }
    return out;
}

function rowLabel(env, item, said) {
    const title = item.title !== "" ? item.title : env.I18n.T("history.untitled");
    const parts = [
        title,
        history.labelOf(item, env.names),
        statusOf(env, item),
    ];
    if (said.created != null) {
        parts.push(said.created);
    }
    parts.push(said.updated);
    return parts.join(", ");
}

function row(v, env, item) {
    const title = item.title !== "" ? item.title : env.I18n.T("history.untitled");
    const status = statusOf(env, item);
    const badge = item.archived
        ? { fill: "surface-3", border: "border-weak" }
        : { fill: "surface-1", border: "border-weak" };
    const said = stamps(env, item);
    const line2 = [ui.text(history.labelOf(item, env.names), META)];
    if (said.created != null) {
        line2.push(ui.text(said.created, AGE));
    }
    line2.push(ui.text(said.updated, AGE));
    const body = ui.frame(ROW, {
        key: "history-row-" + item.id,
        label: rowLabel(env, item, said),
        help: title,
        press: "surface-press",
        onPress: v.Handler(function () {
            env.open(item);
        }),
        // The keyboard's own keys: arrows and Home/End move between rows. Return is the frame's
        // ordinary button press (`onPress`), as the Inbox popover's rows rely on.
        keys: ["ArrowDown", "ArrowUp", "Home", "End"],
        onKey: v.Handler(function (event) {
            const name = event && event.keyName;
            if (name === "ArrowDown") {
                env.move(item.id, 1);
            } else if (name === "ArrowUp") {
                env.move(item.id, -1);
            } else if (name === "Home") {
                env.move(item.id, "home");
            } else if (name === "End") {
                env.move(item.id, "end");
            }
        }),
    }, [
        ui.box(LIT),
        ui.row(LINE1, [
            ui.text(title, TITLE),
            ui.box(badge, [ui.text(status, BADGE_TEXT)]),
        ]),
        ui.row(LINE2, line2),
    ]);
    // Only a confirmed boolean archive state gets a trailing action: an archived row offers
    // Unarchive, a confirmed active row offers Archive. Anything else is the read-only row alone.
    const action = item.archived === true
        ? { kind: "unarchive", textKey: "history.unarchive", labelKey: "history.unarchive.label", run: function () { env.restore(item); } }
        : item.archived === false
            ? { kind: "archive", textKey: "history.archive", labelKey: "history.archive.label", run: function () { env.archive(item); } }
            : null;
    if (action == null) {
        return body;
    }
    // The action sits beside the row, one of the dialog's two explicit writes. Its press never
    // reaches the row, so it cannot also open the session. One write runs at a time, so every
    // button but that session's own is inert meanwhile rather than looking pressable and doing
    // nothing: the busy one shows the host's own loader, and the rest are plainly disabled.
    const busy = env.restoring === item.id;
    const blocked = env.restoring != null && !busy;
    const button = ui.button(Object.assign({}, ACTION_BUTTON, {
        key: "history-" + action.kind + "-" + item.id,
        text: env.I18n.T(action.textKey),
        label: env.I18n.T(action.labelKey, { title: title }),
        loading: busy,
        disabled: blocked,
        onPress: v.Handler(action.run),
    }));
    return ui.row(Object.assign({}, ROW_SLOT, { key: "history-slot-" + item.id }), [
        ui.box(ROW_FILL, [body]),
        ui.box(Object.assign({}, ACTION_CHIP, { key: "history-" + action.kind + "-chip-" + item.id }), [button]),
    ]);
}

// Explicit refresh, available in the ready dialog beside Load more. While a refresh runs its
// button shows the host's loader and takes no second press; the controller keeps the rows and
// focus intact, so the list never jumps to the search field to announce progress.
function refreshButton(v, env) {
    const I18n = env.I18n;
    const refreshing = env.refreshing === true;
    return ui.button({
        key: "session-history-refresh",
        text: I18n.T("history.refresh"),
        label: I18n.T(refreshing ? "history.refreshing" : "history.refresh"),
        variant: "ghost",
        size: "small",
        loading: refreshing,
        onPress: v.Handler(function () {
            if (env.refreshing !== true && typeof env.refresh === "function") {
                env.refresh();
            }
        }),
    });
}

// The middle of the dialog: the list, or what stands in its place. A partial list keeps its rows and
// says below that it is short; a failed first read says so and offers Retry.
function middle(v, env) {
    const I18n = env.I18n;
    if (env.phase === "loading") {
        return ui.row(MIDDLE, [ui.loader({ size: 18 })]);
    }
    if (env.phase === "error") {
        return ui.col(MIDDLE, [
            ui.text(I18n.T("history.error.title"), { size: 13, weight: "medium", color: "text-base", textAlign: "center", w: "full" }),
            ui.text(I18n.T("history.error.description"), MESSAGE),
            ui.button({
                key: "session-history-retry",
                text: I18n.T("history.retry"),
                variant: "neutral",
                size: "small",
                onPress: v.Handler(function () {
                    env.retry();
                }),
            }),
        ]);
    }
    if (env.rows.length === 0) {
        // An incomplete walk has read only some pages: never call that the whole window empty. A
        // status filter is named in its own words only when it is the sole narrowing and every page
        // was read; otherwise "no results" stays scoped to the loaded pages or to these filters.
        const otherFilters = env.query !== "" || env.project !== "all" || env.days > 0;
        const status = appliedStatus(env);
        let key = "history.empty.loaded";
        if (env.complete) {
            if (status !== "all" && !otherFilters) {
                // Every page is read with the archive state as the only narrowing: the state itself
                // is empty, so it can be said plainly.
                key = "history.empty." + status;
            } else {
                key = otherFilters || status !== "all" ? "history.empty.filtered" : "history.empty";
            }
        } else if (status !== "all") {
            key = "history.empty." + status + ".loaded";
        }
        return ui.row(MIDDLE, [ui.text(I18n.T(key), MESSAGE)]);
    }
    return ui.virtualList({
        ...LIST,
        count: env.rows.length,
        estimatedRowHeight: ROW_H,
        version: env.version,
        scrollToIndex: env.scrollTo == null ? undefined : env.scrollTo,
        rowKey: function (index) {
            return env.rows[index].id;
        },
        renderRow: function (index) {
            return row(v, env, env.rows[index]);
        },
    });
}

function render(v, env) {
    const I18n = env.I18n;
    const search = ui.field({
        key: "session-history-search",
        editor: env.filter,
        // The editor hands over only the keys a field requests; ArrowDown then reaches the list
        // (the entry's KeyPressed), as the Inbox filter field does.
        keys: ["ArrowDown"],
        placeholder: I18n.T("history.search"),
        label: I18n.T("history.search"),
        variant: "default",
        icon: "search",
        clearable: env.query !== "",
        w: FIELD_WIDTH,
        grow: 1,
        shrink: true,
        minW: FIELD_MIN_W,
    });
    const filters = [
        ui.select(Object.assign({}, FILTER_SELECT, {
            key: "session-history-status",
            label: I18n.T("history.filter.status"),
            value: appliedStatus(env),
            options: statusOptions(env),
            onChange: v.Handler(function (event) {
                env.setStatus(event && event.value);
            }),
        })),
        ui.select(Object.assign({}, FILTER_SELECT, {
            key: "session-history-time",
            label: I18n.T("history.filter.time"),
            value: String(env.days),
            options: timeOptions(env),
            onChange: v.Handler(function (event) {
                env.setTime(event && event.value);
            }),
        })),
        overflowSelect(v, env),
    ];

    const foot = [];
    if (env.phase === "loading") {
        foot.push(ui.text(I18n.T("history.loading"), FOOT_TEXT));
    } else if (env.phase === "error") {
        foot.push(ui.text(I18n.T("history.error.footer"), FOOT_TEXT));
    } else {
        // A next cursor means the following pages are unread, not that more results are known to
        // exist: the wording says what is loaded and never promises more.
        let line;
        if (env.limited) {
            // A repeated cursor or a runaway walk: never call a short list the whole archive.
            line = I18n.T("history.short", { count: env.rows.length });
        } else if (env.failed === "more") {
            line = I18n.T("history.moreFailed", { count: env.rows.length });
        } else if (env.complete) {
            line = I18n.T("history.count", { count: env.rows.length });
        } else {
            line = I18n.T("history.partial", { count: env.rows.length });
        }
        const info = [
            ui.text(line, FOOT_TEXT),
            ui.text(I18n.T("history.window", { window: timeLabel(I18n, env.days) }), FOOT_TEXT),
        ];
        // The archive state is named only when it narrows the list, so the count is never a
        // surprise: the default view keeps its two established lines.
        if (appliedStatus(env) !== "all") {
            info.push(ui.text(I18n.T("history.statusWindow", { status: statusLabel(I18n, appliedStatus(env)) }), FOOT_TEXT));
        }
        if (env.refreshing === true) {
            info.push(ui.text(I18n.T("history.refreshing"), REFRESHING_TEXT));
        }
        foot.push(ui.col(FOOT_INFO, info));
    }
    const actions = [];
    if (env.phase === "ready") {
        actions.push(refreshButton(v, env));
        if (env.next != null || env.failed === "more") {
            actions.push(ui.button({
                key: "session-history-more",
                text: I18n.T(env.failed === "more" ? "history.retry" : "history.more"),
                variant: "ghost",
                size: "small",
                onPress: v.Handler(function () {
                    if (env.failed === "more") {
                        env.retry();
                    } else {
                        env.loadMore();
                    }
                }),
            }));
        }
    }
    if (actions.length > 0) {
        foot.push(ui.row(FOOT_ACTIONS, actions));
    }

    // Search and the project picker share the first row; Status, Last updated and More share the
    // second. Both rows wrap whole controls only when their combined flex base exceeds the dialog.
    const head = [
        ui.row(TOOLBAR_ROW, [search, projectFilter(v, env)]),
        ui.row(TOOLBAR_ROW, filters),
    ];
    // Said once, plainly: the list covers every project and both archive states.
    head.push(ui.text(I18n.T("history.scope"), HELP));
    const notes = [];
    // A stale snapshot keeps its rows but says so, and never pretends to be current.
    if (env.stale === true) {
        notes.push(ui.row(STALE, { key: "session-history-stale" }, [ui.text(I18n.T("history.stale"), STALE_TEXT)]));
    }
    // Concise native help: archive state is not desktop visibility, Archive/Unarchive act on a
    // row's own button, and archived recovery also lives in Desktop's own Search sessions.
    notes.push(ui.text(I18n.T("history.hideHelp"), HELP));
    notes.push(ui.text(I18n.T("history.recoveryHelp"), HELP));
    head.push(ui.col(NOTES, notes));

    return ui.col(ROOT, [
        ui.col(HEAD, head),
        middle(v, env),
        ui.row(FOOT, foot),
    ]);
}

module.exports = {
    render: render,
    renderProject: renderProject,
    age: age,
};

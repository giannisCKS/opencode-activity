// Registers the Session history dialog and its command. `init.js` requires this module and calls it
// once inside the window setup, so the Inbox popover, its buttons, its settings, its keybind and the
// app's own archived-sessions peek stay exactly as they were: this adds one dialog, one command, one
// project-picker popover and one keybind.
//
// The dialog reads only the app's own server (`local:`), lists both archive states across every
// project, and opens a session only when a row is picked. Its Status filter is a view over the
// loaded rows, so it never changes the read. While open it listens to exact local lifecycle events
// (`{ server: "local" }`) so rows, new roots, renames and tombstones update live, refreshes on
// local reconnect through the same state-preserving refresh, and offers explicit refresh for
// reconciliation. Its writes are Archive and Unarchive, each on that row's own button: a PATCH
// of that session with `archived: true` or `archived: false`, exactly what the app's session menu
// sends. A refused write becomes a safe catalog toast; reconciliation is explicit, never automatic.
// Project labels come from the app's project list, best effort; a failure there only falls back to
// folder names.

const history = require("@self/history");
const view = require("@self/history-view");

const DIALOG = "history";
// The project picker: a native menu popover anchored to the trigger in the dialog's toolbar.
const PROJECT_POPOVER = "history-project";
const PROJECT_TRIGGER = "session-history-project-trigger";
const PROJECT_SEARCH = "session-history-project-search";
// How often the open dialog refreshes its ages, in seconds. Labels are minutes and hours, so this
// keeps them honest without redrawing every second.
const TICK = 30;
// The read's own bound: a hung answer becomes a failed page with Retry, not a stuck dialog.
const TIMEOUT = 20;

// `ctx` is the window context; `onRestored` and `onArchived` are called only after a confirmed
// restore or archive, so shared state (Inbox/History) can update without waiting for a duplicate
// event.
module.exports = function register(ctx, onRestored, onArchived) {
    const Server = ctx.GetService("Server");
    const Dialog = ctx.GetService("Dialog");
    const Popover = ctx.GetService("Popover");
    const Tabs = ctx.GetService("Tabs");
    const I18n = ctx.GetService("I18n");
    const System = ctx.GetService("System");
    const Layout = ctx.GetService("Layout");
    const Theme = ctx.GetService("Theme");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();
    // The picker's own invalidation: its text and options redraw the popover without invalidating
    // the History list's memo.
    const projectChanged = ctx.CreateSignal();
    const filter = ctx.CreateEditor();
    // The project picker's own search text: transient, never part of the controller's state.
    const projectFilter = ctx.CreateEditor();
    // One deferred focus at a time: a newer intent, a close or a reopen cancels an older deferral,
    // so a close/open/close race can never move the keyboard to an obsolete target.
    let focusIntent = 0;
    let dialogGen = 0;
    // The row the keyboard is on, by id, so a row removal can move focus to its neighbour or the
    // search field; the last drawn visible order is the neighbour source. `focusedRowIntent` is the
    // focus intent that put the keyboard there, so a newer user move or filter change is never
    // overridden by an older automatic reconciliation.
    let focusedRowId = null;
    let focusedRowIntent = 0;
    let lastRows = [];
    // The row the keyboard is on, by id, so the list can scroll it into view after a move.
    let scrollTo = null;
    // The host is dismissing the dialog (Esc or a click outside): closing it again from the
    // controller would be a second, pointless Close while the host is already tearing it down.
    let dismissing = false;
    // A remote-origin window can be refused local event subscriptions. Reads and navigation stay
    // available, but the local archive/restore writes fail closed rather than probing denied access.
    let localDenied = false;

    const restoredCb = typeof onRestored === "function" ? onRestored : null;
    const archivedCb = typeof onArchived === "function" ? onArchived : null;

    const ctrl = history.createController({
        now: function () {
            return System.Now();
        },
        defer: function (fn) {
            task.defer(fn);
        },
        onRedraw: function () {
            reconcileFocus();
            changed.Fire();
        },
        fetch: function (path) {
            return Server.RequestAsync("GET", path, undefined, { timeout: TIMEOUT });
        },
        // The writes: the same session path and body the app's session menu uses to archive or
        // restore a session. The allowlist is enforced here too: encoded local session only,
        // archived true or false only. A hung write is the read's own timeout, so the button
        // cannot spin forever.
        write: function (path, body) {
            if (localDenied) {
                return Promise.resolve({ ok: false, status: 403 });
            }
            if (typeof path !== "string" || !/^local:\/api\/session\/[^/?#]+$/.test(path)) {
                return Promise.resolve({ ok: false, status: 400 });
            }
            if (body == null || typeof body !== "object" || Array.isArray(body)
                || Object.keys(body).length !== 1 || typeof body.archived !== "boolean") {
                return Promise.resolve({ ok: false, status: 400 });
            }
            return Server.RequestAsync("PATCH", path, { archived: body.archived }, { timeout: TIMEOUT });
        },
        // A failure says so in the catalog's own words and a safe classification, never a raw
        // response or exception. Only an uncertain outcome offers Retry, whose handler re-reads
        // the exact local target before writing again.
        onRestoreFailed: function (info) {
            const code = info != null && typeof info.code === "string" ? info.code : "restoreUnknown";
            let key = "history.restoreUnknown";
            if (code === "accessDenied") {
                key = "history.accessDenied";
            } else if (code === "restoreMissing") {
                key = "history.restoreMissing";
            } else if (code === "restoreInvalid") {
                key = "history.restoreInvalid";
            }
            const actions = [];
            if (code === "restoreUnknown") {
                actions.push({
                    label: I18n.T("history.retry"),
                    run: function () {
                        ctrl.retryRestore(info);
                    },
                });
            }
            Toast.Show({
                title: I18n.T("history.unarchive.failed"),
                description: I18n.T(key),
                variant: "error",
                actions: actions,
            });
        },
        onArchiveFailed: function (info) {
            const code = info != null && typeof info.code === "string" ? info.code : "archiveUnknown";
            let key = "history.archiveUnknown";
            if (code === "accessDenied") {
                key = "history.accessDenied";
            } else if (code === "archiveMissing") {
                key = "history.archiveMissing";
            } else if (code === "archiveInvalid") {
                key = "history.archiveInvalid";
            }
            const actions = [];
            if (code === "archiveUnknown") {
                actions.push({
                    label: I18n.T("history.retry"),
                    run: function () {
                        ctrl.retryArchive(info);
                    },
                });
            }
            Toast.Show({
                title: I18n.T("history.archive.failed"),
                description: I18n.T(key),
                variant: "error",
                actions: actions,
            });
        },
        onRestored: function (id) {
            if (restoredCb == null) {
                return;
            }
            try {
                restoredCb(id);
            } catch (_err) {
                // A callback failure must not reverse confirmed state or break the dialog.
            }
        },
        onArchived: function (id) {
            if (archivedCb == null) {
                return;
            }
            try {
                archivedCb(id);
            } catch (_err) {
                // A callback failure must not reverse confirmed state or break the dialog.
            }
        },
        openDialog: function () {
            Dialog.Open(DIALOG, {});
        },
        closeDialog: function () {
            // Every close route passes here - Esc or an outside click, the shortcut, a picked
            // session - so the picker's popover and any focus it still owes die with the dialog.
            dialogGen += 1;
            focusedRowId = null;
            lastRows = [];
            resetProjectPicker();
            if (!dismissing && Dialog.IsOpen(DIALOG)) {
                Dialog.Close();
            }
        },
        openSession: function (server, id) {
            // True only when a tab was actually opened or focused; local only, no fallback.
            if (server !== "local") {
                return false;
            }
            try {
                return Tabs.Open({ server: server, sessionId: id }) != null;
            } catch (_err) {
                return false;
            }
        },
    });

    // A fresh open starts with an empty filter, a walk from the first page, and the keyboard in the
    // search field, so typing narrows at once.
    function open() {
        dialogGen += 1;
        focusedRowId = null;
        lastRows = [];
        filter.SetText("");
        ctrl.setQuery("");
        resetProjectPicker();
        scrollTo = null;
        ctrl.open();
        focusLater("session-history-search");
    }

    // Schedule one focus for after the next draw; a later call, a close or a reopen supersedes it.
    function focusLater(key) {
        focusIntent += 1;
        const mine = focusIntent;
        const gen = dialogGen;
        task.defer(function () {
            if (mine !== focusIntent || gen !== dialogGen || !Dialog.IsOpen(DIALOG)) {
                return;
            }
            if (typeof key === "string" && key.indexOf("history-row-") === 0) {
                focusedRowId = key.slice("history-row-".length);
            } else {
                focusedRowId = null;
            }
            focusedRowIntent = mine;
            Layout.Focus(key);
        });
    }

    function cancelFocusIntent() {
        focusIntent += 1;
    }

    // If the keyboard's row vanished from the filtered list (deleted, archived under a filter,
    // renamed out of a search, restored out of Archived), move to its next then previous visible
    // neighbour, else the search field. Guarded by generation + intent; never moves while typing.
    function reconcileFocus() {
        const rows = ctrl.rows();
        const ids = rows.map(function (row) {
            return row.id;
        });
        if (focusedRowId != null && focusedRowIntent === focusIntent && ids.indexOf(focusedRowId) === -1 && Dialog.IsOpen(DIALOG)) {
            const at = lastRows.indexOf(focusedRowId);
            let target = null;
            if (at !== -1) {
                for (let i = at + 1; i < lastRows.length; i++) {
                    if (ids.indexOf(lastRows[i]) !== -1) {
                        target = lastRows[i];
                        break;
                    }
                }
                if (target == null) {
                    for (let i = at - 1; i >= 0; i--) {
                        if (ids.indexOf(lastRows[i]) !== -1) {
                            target = lastRows[i];
                            break;
                        }
                    }
                }
            }
            if (target == null && ids.length > 0) {
                target = ids[0];
            }
            focusLater(target != null ? "history-row-" + target : "session-history-search");
        }
        lastRows = ids;
    }

    filter.Changed.Connect(function (text) {
        cancelFocusIntent();
        focusedRowId = null;
        ctrl.setQuery(typeof text === "string" ? text : filter.Text());
    });
    if (filter.FocusChanged != null && typeof filter.FocusChanged.Connect === "function") {
        filter.FocusChanged.Connect(function (on) {
            if (on) {
                cancelFocusIntent();
                focusedRowId = null;
            }
        });
    }

    // Closing an already-closed picker is a no-op: a stale dismissal must not close anything else.
    // The field gives the keyboard back too, so a hidden popover never keeps typing.
    function closeProjectPopover() {
        if (Popover.IsOpen(PROJECT_POPOVER)) {
            Popover.Close();
        }
        if (projectFilter.Focused()) {
            projectFilter.Blur();
        }
    }

    // History is closing or reopening: the picker's transient text goes, its popover closes (only
    // this one), and no focus it owed may land afterwards. Native dismissal has no callback, so
    // this runs on the next open as well as on close.
    function resetProjectPicker() {
        cancelFocusIntent();
        if (projectFilter.Text() !== "") {
            projectFilter.SetText("");
        }
        closeProjectPopover();
    }

    // The picker's text only redraws its own popover; it never enters the controller's state.
    projectFilter.Changed.Connect(function () {
        cancelFocusIntent();
        focusedRowId = null;
        projectChanged.Fire();
    });
    if (projectFilter.FocusChanged != null && typeof projectFilter.FocusChanged.Connect === "function") {
        projectFilter.FocusChanged.Connect(function (on) {
            if (on) {
                cancelFocusIntent();
                focusedRowId = null;
            }
        });
    }

    // The trigger's one action. Opening clears the transient query first, then asks the host for an
    // anchored menu under the trigger; `triggerKey` gives focus back on any dismissal. The host
    // opens the popover focused on its container, so the field's own focus is queued right after
    // that request, in the same ordered batch, and wins. A deferred focus would race the container
    // and could run before the field is drawn.
    function toggleProject() {
        if (!Dialog.IsOpen(DIALOG)) {
            return;
        }
        if (Popover.IsOpen(PROJECT_POPOVER)) {
            cancelFocusIntent();
            closeProjectPopover();
            return;
        }
        projectFilter.SetText("");
        focusedRowId = null;
        Popover.Toggle({
            id: PROJECT_POPOVER,
            anchorKey: PROJECT_TRIGGER,
            triggerKey: PROJECT_TRIGGER,
            side: "bottom",
            align: "start",
            gap: 6,
        });
        // A pending focus from the dialog's own open must not land on top of this popover.
        cancelFocusIntent();
        Layout.Focus(PROJECT_SEARCH);
    }

    // A pick applies the project and closes only this popover. Ignored if the dialog or popover
    // has already gone, so a stale handler cannot select after a rapid dismissal.
    function pickProject(value) {
        if (!Dialog.IsOpen(DIALOG) || !Popover.IsOpen(PROJECT_POPOVER)) {
            return;
        }
        cancelFocusIntent();
        focusedRowId = null;
        ctrl.setProject(value);
        closeProjectPopover();
    }

    // ArrowDown from the search field reaches the list, as the Filter field of the Inbox popover
    // does: the first visible row takes the keyboard, so arrows work without a Tab first.
    filter.KeyPressed.Connect(function (name) {
        if (name !== "ArrowDown") {
            return;
        }
        const rows = ctrl.rows();
        if (rows.length === 0) {
            return;
        }
        scrollTo = 0;
        changed.Fire();
        focusLater("history-row-" + rows[0].id);
    });

    // While the dialog is open its ages refresh; the loop ends with the dialog.
    let ticking = false;
    function tick() {
        if (ticking) {
            return;
        }
        ticking = true;
        task.spawn(async function () {
            while (Dialog.IsOpen(DIALOG)) {
                await task.wait(TICK);
                if (!Dialog.IsOpen(DIALOG)) {
                    break;
                }
                changed.Fire();
            }
            ticking = false;
        });
    }

    // The keyboard's row moves: the arrows step one row, Home and End go to the ends. The list scrolls
    // the row into view, and focus follows once that row is drawn.
    function move(fromId, to) {
        const rows = ctrl.rows();
        if (rows.length === 0) {
            return;
        }
        let index = 0;
        for (let i = 0; i < rows.length; i++) {
            if (rows[i].id === fromId) {
                index = i;
                break;
            }
        }
        let next;
        if (to === "home") {
            next = 0;
        } else if (to === "end") {
            next = rows.length - 1;
        } else {
            next = Math.min(Math.max(index + to, 0), rows.length - 1);
        }
        const target = rows[next].id;
        scrollTo = next;
        changed.Fire();
        focusLater("history-row-" + target);
    }

    // A row's archive or restore press. Its completion may only move focus if the user has not
    // taken focus, searched, moved the row selection or changed a filter while the write ran.
    function writeRow(item, start) {
        const id = item != null && typeof item.id === "string" ? item.id : null;
        const before = ctrl.rows().map(function (row) {
            return row.id;
        });
        const at = id != null ? before.indexOf(id) : -1;
        const gen = dialogGen;
        const intent = focusIntent;
        start(item).then(function (ok) {
            // A row changed archive state leaves the opposite status view, and its own button with
            // it. The keyboard then goes to the row that is still there, its next then previous
            // visible neighbour, and to the search field when the list is empty.
            if (!ok || id == null || gen !== dialogGen || intent !== focusIntent || !Dialog.IsOpen(DIALOG)) {
                return;
            }
            const rows = ctrl.rows();
            const ids = rows.map(function (row) {
                return row.id;
            });
            let target = null;
            if (ids.indexOf(id) !== -1) {
                target = id;
            } else if (at !== -1) {
                for (let i = at + 1; i < before.length; i++) {
                    if (ids.indexOf(before[i]) !== -1) {
                        target = before[i];
                        break;
                    }
                }
                if (target == null) {
                    for (let i = at - 1; i >= 0; i--) {
                        if (ids.indexOf(before[i]) !== -1) {
                            target = before[i];
                            break;
                        }
                    }
                }
            }
            if (target == null && ids.length > 0) {
                target = ids[0];
            }
            focusLater(target != null ? "history-row-" + target : "session-history-search");
        });
    }

    function env() {
        const rows = ctrl.rows();
        lastRows = rows.map(function (row) {
            return row.id;
        });
        return {
            I18n: I18n,
            phase: ctrl.state.phase,
            failed: ctrl.state.failed,
            rows: rows,
            next: ctrl.state.next,
            complete: ctrl.state.complete,
            limited: ctrl.state.limited,
            names: ctrl.state.names,
            now: typeof System.Now === "function" ? System.Now() : ctrl.state.now,
            project: ctrl.state.project,
            days: ctrl.state.days,
            status: ctrl.state.status,
            query: ctrl.state.query,
            filter: filter,
            projects: ctrl.projects(),
            version: changed.Version(),
            scrollTo: scrollTo,
            restoring: ctrl.state.restoring,
            refreshing: ctrl.state.refreshing === true,
            stale: ctrl.state.stale === true,
            move: move,
            refresh: function () {
                ctrl.refresh();
            },
            open: function (item) {
                let ok = false;
                try {
                    ok = ctrl.openSession(item);
                } catch (_err) {
                    ok = false;
                }
                if (!ok) {
                    Toast.Show({
                        title: I18n.T("history.openFailed"),
                        variant: "error",
                    });
                }
            },
            archive: function (item) {
                writeRow(item, function (row) {
                    return ctrl.archive(row);
                });
            },
            restore: function (item) {
                writeRow(item, function (row) {
                    return ctrl.restore(row);
                });
            },
            loadMore: function () {
                ctrl.loadMore();
            },
            retry: function () {
                ctrl.retry();
            },
            setTime: function (value) {
                cancelFocusIntent();
                focusedRowId = null;
                ctrl.setTime(value);
            },
            setStatus: function (value) {
                cancelFocusIntent();
                focusedRowId = null;
                ctrl.setStatus(value);
            },
            toggleProject: toggleProject,
        };
    }

    ctx.AddDialog({
        id: DIALOG,
        title: I18n.T("history.title"),
        size: "large",
        render: function (v) {
            const data = env();
            const version = [
                data.version,
                data.phase,
                data.failed,
                data.next == null ? "" : "more",
                data.project,
                String(data.days),
                data.status,
                data.query,
                filter.Version(),
                String(data.rows.length),
                data.rows.length > 0 ? data.rows[0].id : "",
                data.rows.length > 0 ? data.rows[data.rows.length - 1].id : "",
                String(data.scrollTo),
                data.restoring == null ? "" : data.restoring,
                data.refreshing ? "refreshing" : "",
                data.stale ? "stale" : "",
                Theme.Current().id,
                Theme.IsDark(),
                I18n.Locale().id,
            ].join(":");
            return v.Memo("session-history-dialog", version, function () {
                return view.render(v, data);
            });
        },
        // Esc or a click outside: the host is already closing it. Tell the controller so a late
        // read writes nothing, without asking the host to close a dialog it is closing.
        onDismiss: function () {
            dismissing = true;
            scrollTo = null;
            ctrl.close();
            dismissing = false;
        },
    });

    // The project picker is a native popover anchored to the trigger, not a slot in the dialog:
    // its field and options never join the dialog's tree, and the host owns placement, Escape and
    // focus restoration. Its version is separate from the History list's, so typing there redraws
    // only this surface, while any History change still redraws it too.
    ctx.AddPopover({
        id: PROJECT_POPOVER,
        title: I18n.T("history.filter.project"),
        // A fixed width: the native spec cannot read the anchor's width here, and measuring
        // would be a layout read the plugin does not own.
        width: 200,
        render: function (v) {
            const projects = ctrl.projects();
            const version = [
                changed.Version(),
                projectChanged.Version(),
                projectFilter.Text(),
                ctrl.state.project,
                String(projects.length),
                Theme.Current().id,
                Theme.IsDark(),
                I18n.Locale().id,
            ].join(":");
            return v.Memo("session-history-project-popover", version, function () {
                return view.renderProject(v, {
                    I18n: I18n,
                    projects: projects,
                    project: ctrl.state.project,
                    query: projectFilter.Text(),
                    editor: projectFilter,
                    pickProject: pickProject,
                });
            });
        },
    });

    ctx.AddCommand({
        id: "history",
        title: I18n.T("command.history"),
        description: I18n.T("command.history.description"),
        keywords: "history sessions all archived active projects browse list past",
        bind: "mod+shift+h",
        // The keybind also works while a text field has focus (the composer, or this dialog's own
        // search field); `run` declines when another modal owns the keyboard.
        editable: true,
        run: function () {
            if (Dialog.IsOpen(DIALOG)) {
                // The controller's close moves the generation, so a read still in flight writes
                // nothing. Native Close (unlike Esc or an outside click) does not call onDismiss.
                ctrl.close();
                return null;
            }
            // An unrelated modal owns the keyboard: decline synchronously so the key reaches it.
            if (Dialog.AnyOpen()) {
                return false;
            }
            open();
            tick();
            return null;
        },
    });

    // One subscription owner for the open dialog's exact local lifecycle events. The handler is
    // gated by the controller's dialog generation (closed/idle drops events), so reopen never
    // duplicates listeners and a closed dialog writes nothing. `{ server: "local" }` keeps the
    // subscription local; the payload's own serverId and exact type are checked again per event.
    // A denied local scope or an older host without the selector cannot fail registration.
    try {
        if (typeof Server.OnEvent === "function") {
            for (const type of history.SESSION_EVENTS) {
                try {
                    const signal = Server.OnEvent(type, { server: "local" });
                    if (signal == null || typeof signal.Connect !== "function") {
                        continue;
                    }
                    signal.Connect(function (event) {
                        if (event == null || typeof event !== "object" || event.serverId !== "local" || event.type !== type) {
                            return;
                        }
                        ctrl.handleEvent(event);
                    });
                } catch (_err) {
                    // Older hosts without the selector or a denied local scope keep read/navigation working.
                    localDenied = true;
                }
            }
        }
    } catch (_err) {
        // A host that refuses even the subscription entry point cannot fail plugin registration.
        localDenied = true;
    }

    // Server.Connected is a signal, not an event: only a reconnect (true) while History is open
    // reconciles through the state-preserving refresh. A reconnect during pagination or a refresh
    // queues one generation-scoped reconciliation after that read settles instead of dropping the
    // signal. Offline transitions and closed dialogs do nothing, and a host without
    // Server.Connected keeps manual refresh working.
    try {
        const connection = Server.Connected;
        if (connection != null && typeof connection.Connect === "function") {
            connection.Connect(function (connected) {
                if (connected !== true || !Dialog.IsOpen(DIALOG)) {
                    return;
                }
                ctrl.reconcile();
            });
        }
    } catch (_err) {
        // A missing or refused connection signal cannot fail registration.
    }
};

// Registers the Session history dialog and its command. `init.js` requires this module and calls it
// once inside the window setup, so the Inbox popover, its buttons, its settings, its keybind and the
// app's own archived-sessions peek stay exactly as they were: this adds one dialog, one command, one
// project-picker popover and one keybind.
//
// The dialog reads only the app's own server (`local:`), lists both archive states across every
// project, and opens a session only when a row is picked. Its Status filter is a view over the
// loaded rows, so it never changes the read. It writes nothing: no archive, restore or delete.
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

// `ctx` is the window context; `open` is the shared `Dialog.AnyOpen` guard the Inbox already uses.
module.exports = function register(ctx) {
    const Server = ctx.GetService("Server");
    const Dialog = ctx.GetService("Dialog");
    const Popover = ctx.GetService("Popover");
    const Tabs = ctx.GetService("Tabs");
    const I18n = ctx.GetService("I18n");
    const System = ctx.GetService("System");
    const Layout = ctx.GetService("Layout");
    const Theme = ctx.GetService("Theme");

    const changed = ctx.CreateSignal();
    // The picker's own invalidation: its text and options redraw the popover without invalidating
    // the History list's memo.
    const projectChanged = ctx.CreateSignal();
    const filter = ctx.CreateEditor();
    // The project picker's own search text: transient, never part of the controller's state.
    const projectFilter = ctx.CreateEditor();
    // One deferred focus at a time: a newer intent, or a close, cancels an older deferral, so a
    // close/open/close race can never move the keyboard to an obsolete target.
    let focusIntent = 0;
    // The row the keyboard is on, by id, so the list can scroll it into view after a move.
    let scrollTo = null;
    // The host is dismissing the dialog (Esc or a click outside): closing it again from the
    // controller would be a second, pointless Close while the host is already tearing it down.
    let dismissing = false;

    const ctrl = history.createController({
        now: function () {
            return System.Now();
        },
        onRedraw: function () {
            changed.Fire();
        },
        fetch: function (path) {
            return Server.RequestAsync("GET", path, undefined, { timeout: TIMEOUT });
        },
        openDialog: function () {
            Dialog.Open(DIALOG, {});
        },
        closeDialog: function () {
            // Every close route passes here - Esc or an outside click, the shortcut, a picked
            // session - so the picker's popover and any focus it still owes die with the dialog.
            resetProjectPicker();
            if (!dismissing && Dialog.IsOpen(DIALOG)) {
                Dialog.Close();
            }
        },
        openSession: function (server, id) {
            // True only when a tab was actually opened or focused.
            return Tabs.Open({ server: server, sessionId: id }) != null;
        },
    });

    // A fresh open starts with an empty filter, a walk from the first page, and the keyboard in the
    // search field, so typing narrows at once.
    function open() {
        filter.SetText("");
        ctrl.setQuery("");
        resetProjectPicker();
        scrollTo = null;
        ctrl.open();
        focusLater("session-history-search");
    }

    // Schedule one focus for after the next draw; a later call (or a close) supersedes it. A
    // picker focus additionally requires that exact popover to still be open.
    function focusLater(key, inProject) {
        focusIntent += 1;
        const mine = focusIntent;
        task.defer(function () {
            if (mine !== focusIntent || !Dialog.IsOpen(DIALOG)) {
                return;
            }
            if (inProject && !Popover.IsOpen(PROJECT_POPOVER)) {
                return;
            }
            Layout.Focus(key);
        });
    }

    function cancelFocusIntent() {
        focusIntent += 1;
    }

    filter.Changed.Connect(function (text) {
        ctrl.setQuery(typeof text === "string" ? text : filter.Text());
    });

    // Closing an already-closed picker is a no-op: a stale dismissal must not close anything else.
    function closeProjectPopover() {
        if (Popover.IsOpen(PROJECT_POPOVER)) {
            Popover.Close();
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
        projectChanged.Fire();
    });

    // The trigger's one action. Opening clears the transient query first, then asks the host for an
    // anchored menu under the trigger; `triggerKey` gives focus back on any dismissal. The deferred
    // focus moves the keyboard into the search field unless a newer intent, a closed dialog or a
    // closed popover makes it stale.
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
        Popover.Toggle({
            id: PROJECT_POPOVER,
            anchorKey: PROJECT_TRIGGER,
            triggerKey: PROJECT_TRIGGER,
            side: "bottom",
            align: "start",
            gap: 6,
        });
        focusLater(PROJECT_SEARCH, true);
    }

    // A pick applies the project and closes only this popover. Ignored if the dialog or popover
    // has already gone, so a stale handler cannot select after a rapid dismissal.
    function pickProject(value) {
        if (!Dialog.IsOpen(DIALOG) || !Popover.IsOpen(PROJECT_POPOVER)) {
            return;
        }
        ctrl.setProject(value);
        cancelFocusIntent();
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
        task.defer(function () {
            if (Dialog.IsOpen(DIALOG)) {
                Layout.Focus("history-row-" + rows[0].id);
            }
        });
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
        task.defer(function () {
            if (Dialog.IsOpen(DIALOG)) {
                Layout.Focus("history-row-" + target);
            }
        });
    }

    function env() {
        const rows = ctrl.rows();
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
            move: move,
            open: function (item) {
                ctrl.openSession(item);
            },
            loadMore: function () {
                ctrl.loadMore();
            },
            retry: function () {
                ctrl.retry();
            },
            setTime: function (value) {
                ctrl.setTime(value);
            },
            setStatus: function (value) {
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
};

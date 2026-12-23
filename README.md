# Opencode Activity

An inbox for [OpenCode (Rune)](https://opencode.ai). Open a popover with your sessions to see what
needs you and respond without leaving the session you're in, plus a session history dialog for the
top-level sessions the app's own server holds, active and archived.

This repository is a JavaScript port of the original Activity plugin for Rune's plugin engine. The
published JavaScript build lives on the `activity-session-history` branch of
[giannisCKS/opencode-activity](https://github.com/giannisCKS/opencode-activity). This checkout is a
**0.5.0 development candidate** for phases 1–3 of the `activity-rune-20261223` plan; it is not a
live install, grant, or publication.

## Install

This installs into an empty spot. First check the destination, because Rune's plugin id must be the
folder name `inbox-pill`:

```sh
DATA="$HOME/Library/Application Support/rune-opencode"   # see the table below
test -e "$DATA/plugins/inbox-pill" && echo "already exists, stop here" || echo "free"
```

If it prints **already exists, stop here**, leave that folder alone. It may be a Rune install or a
different checkout. Decide with the user what to do before touching it; this README does not
replace or upgrade an existing plugin folder.

With the destination free, clone the published branch:

```sh
DATA="$HOME/Library/Application Support/rune-opencode"   # see the table below
mkdir -p "$DATA/plugins"
git clone --branch activity-session-history \
  https://github.com/giannisCKS/opencode-activity \
  "$DATA/plugins/inbox-pill"
```

Or clone it anywhere and symlink that folder to `plugins/inbox-pill`, again only after checking the
destination is free.

Rune's data folder is the one that holds `opencode.sqlite`:

| Platform | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/rune-opencode` |
| Windows | `%APPDATA%\rune-opencode` |
| Linux | `$XDG_DATA_HOME/rune-opencode`, usually `~/.local/share/rune-opencode` |

Stable and beta builds use `rune-opencode.stable` and `rune-opencode.beta`. If more than one exists,
ask which Rune the user runs.

Check the result with `$DATA/plugins/inbox-pill/plugin.toml`: it should exist and hold
`id = "inbox-pill"` and `version = "0.5.0"`. Then enable the plugin in Rune if it asks.

The manifest targets JavaScript plugin contract **1.15**. That is a declared target, not proof that
every 1.15 host build runs every binding this candidate uses; validate the target and lowest claimed
host separately. No general 1.15 runtime compatibility is promised by the manifest alone.

Rune asks for the plugin to be enabled again after any change to its files, so leave files inside
the installed folder as they are. This candidate also changes the installed build's hash for
capability approval (see below).

**Updating:** this only applies to a checkout you created from this fork on the
`activity-session-history` branch. Run `git -C "$DATA/plugins/inbox-pill" pull` there, then reload
or re-enable the plugin in Rune. Do not run it in a folder you did not clone.

## Permissions and trust scope

`plugin.toml` declares exactly this elevated capability:

```toml
capabilities = ["server-write"]
```

There are no `servers` or `network` capabilities. Rune requires `server-write` for any non-GET or
HEAD request; no narrower documented capability was found for these writes.

**A manifest declaration is not a live permission.** Ordinary User/Package installs default-deny
elevated capabilities, and a development `--plugin-dir` load is privileged rather than proof of
installed trust. Rune must show and approve the installed build, and changing files changes the
build hash and requires reapproval. If approval is denied, Rune does not load this build; there is no
hidden read-only fallback, and the plugin never probes by writing.

The allowlist of server writes is deliberately small:

- **Archive** or **Unarchive** from a History row: the same encoded local
  `PATCH /api/session/<encoded id>` with `{ "archived": true }` for a confirmed non-archived row or
  `{ "archived": false }` for a confirmed archived row, only for the still-current row, after an
  explicit press and a verified `ok` with HTTP 204.
- **Reply** from the Inbox reply card to a currently confirmed local permission or form request:
  local `POST /api/session/<encoded session id>/permission/<encoded request id>/reply` with
  `{ "decision": ... }`, or
  `POST /api/session/<encoded session id>/form/<encoded form id>/reply` with `{ "answer": ... }`,
  again verified by `ok` and HTTP 204.

Nothing else is written. There is no generic arbitrary path from the UI, no automatic archive or
restore, no automatic retry or replay after failure, no delete/mute/snooze action, no simulated
Hide, and no remote-server write. Requests are single-flight with bounded timeouts and revalidate
the exact owner and request before acting; a timeout may have succeeded, so the plugin re-reads the
exact local target before any explicit retry. Drafts and focus stay on failure and clear only on
confirmed success. A same-scope restore or reconnect keeps the typed draft but not its authority:
focus alone never arms Enter, a restored draft's Enter stays blocked until deliberate editing, and
an explicit Send or edited Enter first validates the exact local pending owner, id and scope before
dispatching one POST. A changed scope or sibling never inherits a draft. Offline revokes inline
authority at once, keeps pending rows navigation-only, ignores stale in-flight reads, and refreshes
on reconnect; archive, restore and disconnect invalidate older callbacks and authorization. Errors
use status-specific guidance (for example, 401/403 access guidance, 404 existence recheck, 409 form
recheck, offline/timeout/5xx reconciliation) and never show a raw response body, request details, or
exception text.

Reading and navigation remain read-only: all-server host status and opening a session work for
remotes, with an explicit server selector and no fallback to the local server. History and writes
are local-only. A remote-origin plugin without local access fails closed with scope guidance rather
than retrying against the active server.

## Inbox button

The inbox button opens the popover. Pick where it shows in **Settings → Extensions → Plugins →
Opencode Activity → Button position**:

| Position | Where the button draws |
| --- | --- |
| **Next to Review** (default) | In the session header, just left of Review |
| **Sidebar header** | At the top of the sidebar, when Rune shows one |
| **Rune default** | Rune places its own titlebar item, such as in the Inbox sidebar footer |

**Show or hide the inbox button** in the command palette hides the button in every position. The
shortcut stays available while the button is hidden.

In the session header and the sidebar header the button is drawn by the plugin. It keeps a fixed
32 by 28 point box, so the header does not shift as the count or the open state changes. With
sessions to catch up it shows a small count tag beside the icon, capped at **9+**, with the exact
number in the tooltip and the accessible name. While the popover is open the button takes the
selected surface and an accent-colored icon. Both come from Rune's own popover state, so they clear
when Rune closes the popover on Escape or a click outside.

Under **Rune default**, Rune draws its own titlebar item from the icon and count the plugin
supplies. Rune owns that item's hover and focus animation, so the plugin does not style it.

## What the Inbox shows

- **Catch up**: sessions waiting on you (a question or a permission), longest waiting first, then
  sessions that finished or failed since you last looked. A session waiting on you or finished since
  you last looked gets a dot before its age, accent normally and danger red when the run failed.
- **Working**: running sessions, with a spinner and how long the run has gone.
- **Recent**: everything else, newest first, limited to the span in **Recent history**.
- **Pending in archived sessions**: a separate navigation-only group for confirmed outstanding
  local requests whose owner or known ancestor is archived. These rows open the session but do not
  join normal Catch up ranking, unread totals, or a live root's blocked state. Deletion wins; the
  plugin requires authoritative archive evidence and a still-pending request, shows uncertainty and
  safe owner navigation rather than guessing, and exposes partial/offline coverage. It does not
  promise to find every archived request.
- **Filter** at the bottom narrows the list as you type.

Archived and deleted sessions never show in Catch up, Working, or Recent. The **Recent history**
setting offers **7, 14, 30, 60, or 90 days**, or **All history**, and defaults to 30 days. It applies
to **Recent** only; it does not change **Catch up**, **Working**, or **Pending in archived sessions**.
The Filter narrows all groups.

Urgent means a current permission or pending supported form, not general busy, unread, or error
state. Existing permission-first, oldest-waiting ordering, root grouping, and direct owner identity
are preserved. Active requests are never dropped because of Recent age, filtering, unknown
visibility, or incomplete reads. Remote waiting status is navigation-only. Requests expire on
resolved, cancelled, or deleted transitions, and malformed or unsupported forms are not treated as
actionable.

## Answering from the Inbox

Hover a waiting local session, or press **←** on it, and a reply card opens beside the list:

- **Questions** look like the composer's question dock: pick an answer, type your own, step through
  several questions, and send.
- **Permissions** show the full action scope and every argument, with **Deny**, **Always allow** and
  **Allow once**. Requests whose scope cannot be shown completely — malformed, nested, unsafe or
  oversized — show a review note and only **Open session**, with no inline decision controls; review
  them natively in the session.

Replies are explicit local writes and require the `server-write` approval described above. Opening
a session, viewing it, hovering it, or typing a draft never sends an archive or reply request by
itself.

## Session history

**Browse session history** in the command palette, or **⌘⇧H** on macOS and **Ctrl+Shift+H**
elsewhere, opens a large dialog. The same shortcut closes it while it is open.

The dialog lists top-level (root) sessions the app's own local server holds: both archive states,
every project, newest first. It reads 100 sessions per page. History is local-only, not remote
history.

- **Search sessions** narrows by title, project and folder. The box starts empty each time the
  dialog opens.
- **Project** opens a picker with its own search field. It keeps **All projects** at the top, then
  lists the projects matching the text: a project whose name matches comes first, and a project
  matched only by one of its folders follows. Each retype starts the list from the top.
- **Last updated** limits by age on the session's updated time: **Last day**, **7**, **30**, **90**,
  **365 days**, or **All time** (the default).
- **Status** offers **All**, **Not archived**, and **Archived**. **Not archived** describes archive
  state only, not Desktop visibility. The **More… → Archived recovery** overflow action opens the
  Archived view without adding a primary tab; the Status filter remains the return path.

Filters and search cover the pages loaded so far, not the whole archive. **Load more** reads the
next page. **Refresh** re-reads from the first page in a fresh walk while keeping the loaded depth,
filters and earlier rows if a page fails; it never writes. Each row shows the title, the project,
an archive-state badge (**Archived** or **Not archived**), the age it was last updated, and the age
it was created when the server reports a creation time. An archived row also shows **Unarchive** at
its end, and a confirmed non-archived row shows **Archive** there.

The footer states what the list holds. While pages remain unread it says **"N matching sessions
loaded"**. Once the walk reaches the end it says **"N matching sessions"**. A failed page keeps the
rows already read and offers **Try again**, and a cursor that repeats says the list may be shorter
than the archive. The dialog never calls a partial list whole.

While the dialog is open it follows exact local `session.archived`, `session.unarchived`,
`session.deleted`, `session.created`, and `session.renamed` events with validated payloads. It
coalesces bursts, updates held rows and tombstones immediately, hydrates unknown roots with bounded
reads, reconciles on reconnect or refresh, preserves query/filters/project/loaded depth/sort/focus
by id, deduplicates ids, and marks stale rather than claiming complete when pagination order is
uncertain. Closing or reloading gates the subscription so no late response writes or redraws.

Opening a row only opens that session in a tab on its explicit server and never writes. An archived
row also shows **Unarchive** beside it, and a confirmed non-archived row shows **Archive** there.
Pressing either sends the explicit local `PATCH /api/session/<encoded id>` described under
**Permissions and trust scope** with `{ "archived": false }` to restore or `{ "archived": true }` to
archive, for that still-current row only. On confirmed `ok` + 204 the row updates its archive state
at once: an unarchived row turns active and leaves the **Archived** view if open, an archived row
leaves the **Not archived** view if open, and both stay correctly marked in **All** and never
auto-open. Any other answer leaves the row's archive state unchanged with status-specific guidance;
raw bodies, request details, and exception text are never shown. There is no automatic archive or
restore, delete, or retry; a timeout is reconciled by re-reading the exact local target before any
explicit retry. If plugin writes are unavailable, use Rune's own session menu or native search
Unarchive guidance; the dialog does not show dead inline actions. Archive changes OpenCode archive
state only, never Desktop Hide.

**Recent history** in Settings does not change this dialog.

## Archived sessions and Desktop Hide

OpenCode's **Archive** is server state (`time.archived`): archived sessions are excluded from unread,
waiting, busy, and failed state, and they do not pass that state to a live root. A live root stays
in the Inbox; an archived child or intermediate ancestor contributes nothing to its family. A
pending permission or form owned by an archived session, or under an archived ancestor, does not
block its root; when confirmed and still pending on the local server it goes to the separate
**Pending in archived sessions** navigation-only group instead. The local server's
`session.archived`, `session.unarchived`, and `session.deleted` events update the Inbox at once,
even through a stale read, a new session's clock slack, or a partial page. Later authoritative
reads reconcile a missed restore or deletion (a partial omission is not proof), and an owner the
plugin cannot classify is left alone rather than guessed archived.

OpenCode v2.6.4's Desktop **Hide** and **Mute** are separate private preferences keyed by
server/session, not archive. Rune's Sessions service exposes neither, so this plugin cannot read or
apply them:

- **Hide and Mute are managed in Desktop. Hidden sessions can still appear here.**
- In Desktop's sidebar, hidden sessions live under **Hidden → Show again**. The session row menu's
  Hide/Mute/Delete choices are not an archive control.
- Hidden or muted sessions can still appear in the Inbox and Session history; the plugin adds no
  Hide substitute, Snooze, Mute, unread write, or inferred muted badge. Activity counts cannot be
  guaranteed to match Desktop Hide/Mute state.
- No private file polling, UI automation, shadow state, or notification-based visibility inference
  is used. Native search recovery (Unarchive) exists independently of plugin writes; this plugin
  does not claim it preselects Hidden or Archived.

**No automatic archive or restore:** viewing, opening, searching, events, reconnecting, background
refreshes, replying, navigation, and enqueueing a user message never issue an archive PATCH.
Sending a new message into an archived session no longer unarchives it here. Archive state changes
only through an explicit History **Archive** or **Unarchive** action or Rune's own surface.

## Keyboard

| Where | Keys |
| --- | --- |
| Anywhere | **Toggle inbox** opens the inbox (default **⌘L** on macOS, **Ctrl+L** elsewhere) |
| Inbox filter | Type to filter; **↓** / **↑** go to the first / last row |
| Inbox list | **↑ ↓ Home End** move, **Return** opens the session, **←** opens a waiting session's reply card |
| Reply card | **↑ ↓** move between answers, **Space** / **Return** pick, **Tab** reaches the text field and Send, **Escape** or **→** goes back to the row; a restored draft needs deliberate typing before **Return** sends, while **Send** validates the current request first |
| Anywhere | **Browse session history** opens the history dialog (default **⌘⇧H** / **Ctrl+Shift+H**); the shortcut closes it |
| History dialog | **↓** from the search field moves to the first row; **↑ ↓ Home End** move between rows, **Return** opens the session; **Tab** reaches an archived row's **Unarchive** or a confirmed non-archived row's **Archive** |
| History project picker | Type to search; Rune owns Escape, placement and focus return |

Rows, answers, the reply card and the history rows are labelled for screen readers.

Both shortcuts are ordinary Rune keybinds. The Inbox button's tooltip reads the live **Toggle inbox**
binding, so a remap shows there; both commands show their own binding in the palette.

## Development

The repository root is the plugin root: `plugin.toml` declares the plugin id, version, contract,
stores and capability, and the `.js` files beside it are the plugin's modules.

To run a working copy, clone this fork and point Rune at the checkout. Copying or symlinking it into
`$DATA/plugins/inbox-pill` works, but do that only after checking the destination is free: an
existing install there should stay as it is unless the user asks to replace it. Rune prompts to
enable and approve the plugin after its files change. Development `--plugin-dir` loads are
privileged and are not evidence that a User/Package install is trusted.

There is no `package.json` and no npm dependency to install. Tests use Node's built-in runner and
synthetic stubs, with no Rune host and no network:

```sh
node --test tests/*.test.cjs
```

Node 24.22.1 runs these tests. The repository does not declare a minimum Node version. Focused
suites:

```sh
node --test tests/inbox-trigger.test.cjs tests/inbox-placement.test.cjs
node --test tests/history.test.cjs tests/history-ui.test.cjs tests/history-live.test.cjs
node --test tests/package.test.cjs
```

| File | What it covers |
| --- | --- |
| `tests/inbox-trigger.test.cjs` | The plugin-drawn header and sidebar button, event updates and write guards |
| `tests/inbox-placement.test.cjs` | Button placement and sidebar geometry |
| `tests/history.test.cjs` | The history model and controller against fake pages and events |
| `tests/history-live.test.cjs` | History live events, hydration, reconciliation and write races |
| `tests/history-ui.test.cjs` | The history dialog tree, filters, command registration and write states |
| `tests/package.test.cjs` | Manifest/store/capability checks, release allowlist, assets, module graph and i18n keys |

These tests read the modules from the repository root. They do not load Rune or touch a real
session store, installed plugin folder, or network. Native smoke tests and trust approval require
separate authorization.

### Candidate scope (0.5.0, phases 1–3)

This candidate covers native handoff guidance and urgent Inbox behaviour, local-only History
archive state changes, and explicit local writes declared by `server-write`. It removes automatic
restoration on enqueue, adds separate navigation-only handling for pending requests in archived
sessions, and puts the Archived History view behind the filter's overflow rather than a primary
tab. It does not add a Hide substitute or phase 4 native parity, does not promise effective
Hide/Mute state, and does not include live grants, installs, publication, or pushes.

The installed-build per-row archive controls in the Inbox popover and Recent-range menu are not in
this source. The **Button position** and **Recent history** settings in this checkout are what the
source implements.

## Files

| File | What it does |
| --- | --- |
| `plugin.toml` | Plugin id, name, version, contract, `server-write` declaration and stored settings |
| `init.js` | Server reads, local writes, button placement, shortcuts and keyboard handling |
| `model.js` | Sorts sessions into Catch up, Working, Recent and archived-pending state |
| `view.js` | The Inbox popover, its rows and the reply card |
| `hover.js` | When the reply card shows and hides |
| `reply.js` | Builds a question's answer as Rune's dock does |
| `history-entry.js` | Registers the session history dialog, its command, filters and project picker |
| `history.js` | Reads, filters and updates top-level local sessions for the history dialog |
| `history-view.js` | The history dialog tree, its rows and its footer |
| `locales/en.json` | Strings |
| `icons/` | The inbox, filter and spinner icons |
| `docs/` | Screenshots from an earlier Inbox build |

## Credits and license

Opencode Activity started as [joelbqz/opencode-activity](https://github.com/joelbqz/opencode-activity).
This fork ports it to Rune's JavaScript plugin engine and adds the session history dialog.

This repository ships no license file. Check the upstream repository for its terms before
redistributing.

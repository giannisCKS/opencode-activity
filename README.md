# Opencode Activity

An inbox for [OpenCode (Rune)](https://opencode.ai). Open a popover with your sessions to see what
needs you and respond without leaving the session you're in, plus a session history dialog for the
top-level sessions the app's own server holds, active and archived.

This repository is a JavaScript port of the original Activity plugin for Rune's plugin engine. The
published JavaScript build lives on the `activity-session-history` branch of
[giannisCKS/opencode-activity](https://github.com/giannisCKS/opencode-activity).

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
`id = "inbox-pill"`. Then enable the plugin in Rune if it asks.

The plugin needs a Rune build with JavaScript plugin support and plugin contract 1.15, which
`plugin.toml` declares.

Rune asks for the plugin to be enabled again after any change to its files, so leave files inside
the installed folder as they are.

**Updating:** this only applies to a checkout you created from this fork on the
`activity-session-history` branch. Run `git -C "$DATA/plugins/inbox-pill" pull` there, then reload
or re-enable the plugin in Rune. Do not run it in a folder you did not clone.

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
- **Filter** at the bottom narrows the list as you type.

Archived and deleted sessions never show here. The **Recent history** setting offers **7, 14, 30,
60, or 90 days**, or **All history**, and defaults to 30 days. It applies to **Recent** only; it does
not change **Catch up** or **Working**. The Filter narrows all three groups.

## Answering from the Inbox

Hover a waiting session, or press **←** on it, and a reply card opens beside the list:

- **Questions** look like the composer's question dock: pick an answer, type your own, step through
  several questions, and send.
- **Permissions** show the request and its arguments, with **Deny**, **Always allow** and **Allow
  once**.

## Session history

**Browse session history** in the command palette, or **⌘⇧H** on macOS and **Ctrl+Shift+H**
elsewhere, opens a large dialog. The same shortcut closes it while it is open.

The dialog lists every top-level session the app's own server holds: both archive states, every
project, newest first. It reads 100 sessions per page.

- **Search sessions** narrows by title, project and folder. The box starts empty each time the
  dialog opens.
- **Project** opens a picker with its own search field. It matches a project's name and its folders,
  and keeps **All projects** at the top.
- **Last updated** limits by age on the session's updated time: **Last day**, **7**, **30**, **90**,
  **365 days**, or **All time** (the default).

Filters and search cover the pages loaded so far, not the whole archive. **Load more** reads the
next page. Each row shows the title, the project, an **Archived** or **Active** badge, the age it was
last updated, and the age it was created when the server reports a creation time.

The footer states what the list holds. While pages remain unread it says **"N matching sessions
loaded"**. Once the walk reaches the end it says **"N matching sessions"**. A failed page keeps the
rows already read and offers **Try again**, and a cursor that repeats says the list may be shorter
than the archive. The dialog never calls a partial list whole.

Opening a row opens that session in a tab. The dialog writes nothing: it does not archive, restore
or delete anything.

**Recent history** in Settings does not change this dialog.

## Archived sessions and Desktop Hide

The Inbox follows OpenCode v2.6.3's archive rules (#72139): archived sessions are excluded from
unread, waiting, busy and failed state, and they do not pass that state to a live root. A live
root stays in the Inbox; an archived child or intermediate ancestor simply contributes nothing to
its family. A pending permission or form owned by an archived session, or under an archived
ancestor, does not block its root. The local server's `session.archived`, `session.unarchived` and
`session.deleted` events update the Inbox at once, even through a stale read, a new session's
clock slack or a partial page. Later authoritative reads reconcile a missed restore or deletion
(a partial omission is not proof), and an owner the plugin cannot classify is left alone rather
than guessed archived.

OpenCode v2.6.4's Desktop **Hide** (timed, until reply, or forever) is a separate private
preference, not archive. The Sessions service does not expose Hide, so the Inbox cannot see or
apply it: hiding a session does not archive it or remove it from the Inbox or Session history.

## Keyboard

| Where | Keys |
| --- | --- |
| Anywhere | **Toggle inbox** opens the inbox (default **⌘L** on macOS, **Ctrl+L** elsewhere) |
| Inbox filter | Type to filter; **↓** / **↑** go to the first / last row |
| Inbox list | **↑ ↓ Home End** move, **Return** opens the session, **←** opens a waiting session's reply card |
| Reply card | **↑ ↓** move between answers, **Space** / **Return** pick, **Tab** reaches the text field and Send, **Escape** or **→** goes back to the row |
| Anywhere | **Browse session history** opens the history dialog (default **⌘⇧H** / **Ctrl+Shift+H**); the shortcut closes it |
| History dialog | **↓** from the search field moves to the first row; **↑ ↓ Home End** move between rows, **Return** opens the session |
| History project picker | Type to search; Rune owns Escape, placement and focus return |

Rows, answers, the reply card and the history rows are labelled for screen readers.

Both shortcuts are ordinary Rune keybinds. The Inbox button's tooltip reads the live **Toggle inbox**
binding, so a remap shows there; both commands show their own binding in the palette.

## Development

The repository root is the plugin root: `plugin.toml` declares the plugin id, version and contract,
and the `.js` files beside it are the plugin's modules.

To run a working copy, clone this fork and point Rune at the checkout. Copying or symlinking it into
`$DATA/plugins/inbox-pill` works, but do that only after checking the destination is free: an
existing install there should stay as it is unless the user asks to replace it. Rune prompts to
enable the plugin after its files change.

There is no `package.json` and no npm dependency to install. Tests use Node's built-in runner and
synthetic stubs, with no Rune host and no network:

```sh
node --test tests/inbox-trigger.test.cjs tests/history.test.cjs tests/history-ui.test.cjs
```

Node 24.22.1 runs these tests. The repository does not declare a minimum Node version.

| File | What it covers |
| --- | --- |
| `tests/inbox-trigger.test.cjs` | The plugin-drawn header and sidebar button and archive sync |
| `tests/history.test.cjs` | The history model and controller against fake pages |
| `tests/history-ui.test.cjs` | The history dialog tree, filters and command registration |

These tests read the modules from the repository root. They do not load Rune or touch a real
session store.

### What is in this working copy

The commit on `activity-session-history` holds the Inbox and the session history dialog. This
working copy adds two changes on top of it: the fixed-size Inbox button described above, in
`init.js`, and its test in `tests/inbox-trigger.test.cjs`. It also rewrites this README. Those changes
are not on the published branch, so the README, `init.js` and the new test all differ from it; every
other file matches the branch.

Two installed-build features are not in this working copy: the per-row archive controls in the Inbox
popover, and a Recent-range menu beside the Inbox filter. Neither is in the checkout's source. The
**Recent history** setting described under **What the Inbox shows** is in the source and works here.

## Files

| File | What it does |
| --- | --- |
| `plugin.toml` | Plugin id, name, version, contract and stored settings |
| `init.js` | Server reads, replies, button placement, shortcuts and keyboard handling |
| `model.js` | Sorts sessions into Catch up, Working and Recent |
| `view.js` | The Inbox popover, its rows and the reply card |
| `hover.js` | When the reply card shows and hides |
| `reply.js` | Builds a question's answer as Rune's dock does |
| `history-entry.js` | Registers the session history dialog, its command and its project picker |
| `history.js` | Reads and filters top-level sessions for the history dialog |
| `history-view.js` | The history dialog tree, its rows and its footer |
| `locales/en.json` | Strings |
| `icons/` | The inbox, filter and spinner icons |
| `docs/` | Screenshots from an earlier Inbox build |

## Credits and license

Opencode Activity started as [joelbqz/opencode-activity](https://github.com/joelbqz/opencode-activity).
This fork ports it to Rune's JavaScript plugin engine and adds the session history dialog.

This repository ships no license file. Check the upstream repository for its terms before
redistributing.

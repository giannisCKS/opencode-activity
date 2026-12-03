# Opencode Activity

An inbox for [OpenCode (Rune)](https://opencode.ai)'s **Top tabs** layout. A button at the end of the
titlebar (or **⌘L**) opens a popover with your sessions, so you can see what needs you and answer it
without leaving the tab you're in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="The inbox open from the titlebar in the Top tabs layout, with Catch up, Working and Recent sessions, and a reply card answering a question beside it" src="docs/screenshot-light.png">
</picture>

## Top tabs only

This plugin is meant for Rune's **Top tabs** layout, and only that one:

- **The other layouts already have it.** Side tabs and Inbox keep your sessions in a sidebar, and
  the Inbox layout sorts them by what needs you. Top tabs has no sidebar, so this plugin brings
  that list into the titlebar. In the other layouts it would only repeat the sidebar.
- **It's built around the Top tabs titlebar.** The button sits at the end of the tab strip and
  keeps its room there, and the popover opens below it. Other layouts lay out the titlebar
  differently, so the button may not line up there.
- **It can't hide itself.** Rune doesn't tell plugins which layout is active, so the button can't
  disappear on its own. If you switch to another layout, run **Show or hide the inbox button**
  from the command palette.

## What it shows

- **Catch up**: sessions waiting on you (a question or a permission), longest waiting first, then
  sessions that finished or failed since you last looked. A dot sits before the age: blue, or red
  for a failed run. The titlebar button gets a blue dot while there's anything here.
- **Working**: running sessions, with a spinner and how long the run has gone.
- **Recent**: everything else, newest first.
- **Filter** at the bottom narrows the list as you type.

Archived and deleted sessions never show.

## Answering from the inbox

Hover a waiting session (or press **←** on it) and a reply card opens beside the list:

- **Questions** look like the composer's question dock: pick an answer, type your own, step
  through several questions, and send.
- **Permissions** show the request and its arguments, with **Deny**, **Always allow** and
  **Allow once**.

## Keyboard

| Where | Keys |
| --- | --- |
| Anywhere | **⌘L** opens and closes the inbox |
| Filter | Type to filter; **↓** / **↑** go to the first / last row |
| List | **↑ ↓ Home End** move, **Return** opens the session, **←** opens a waiting session's reply card |
| Reply card | **↑ ↓** move between answers, **Space** / **Return** pick, **Tab** reaches the text field and Send, **Escape** or **→** goes back to the row |

Rows, answers and the card are labelled for screen readers.

## Install

1. Clone the repo into Rune's plugin folder:

   ```sh
   git clone https://github.com/joelbqz/opencode-activity \
     "$HOME/Library/Application Support/rune-opencode/plugins/inbox-pill"
   ```

   Or clone it anywhere and symlink that folder to the path above.
2. Restart Rune and click **Enable** when it asks about the plugin. Rune asks again after every
   update, and only loads plugin changes on launch.
3. Use the **Top tabs** layout (see [Top tabs only](#top-tabs-only)).

Requires a Rune build that runs JavaScript plugins (plugin contract 1.15). Newer Rune builds run
plugins in JavaScript only, so versions 0.3.0 and earlier of this plugin, written in Luau, don't
load in them.

## Install with an agent

Paste this to your coding agent:

> Install the Opencode Activity plugin for OpenCode (Rune) from
> https://github.com/joelbqz/opencode-activity, following the "Install with an agent" steps in its
> README.

### Steps for agents

1. **Find Rune's data folder.** It's the folder that holds `opencode.sqlite`:

   | Platform | Folder |
   | --- | --- |
   | macOS | `~/Library/Application Support/rune-opencode` |
   | Windows | `%APPDATA%\rune-opencode` |
   | Linux | `$XDG_DATA_HOME/rune-opencode`, usually `~/.local/share/rune-opencode` |

   Stable and beta builds use `rune-opencode.stable` and `rune-opencode.beta` instead. If more
   than one exists, ask the user which Rune they run.
2. **Clone the repo into `plugins/inbox-pill` inside that folder.** The folder name must be the
   plugin's id, `inbox-pill`:

   ```sh
   DATA="$HOME/Library/Application Support/rune-opencode"   # the folder from step 1
   mkdir -p "$DATA/plugins"
   git clone https://github.com/joelbqz/opencode-activity "$DATA/plugins/inbox-pill"
   ```

   If `plugins/inbox-pill` already exists, check it's this repo (`git -C … remote -v`) and run
   `git -C "$DATA/plugins/inbox-pill" pull` instead.
3. **Check it.** `$DATA/plugins/inbox-pill/plugin.toml` should exist with `id = "inbox-pill"`.
4. **Hand over to the user.** An agent can't finish the install. Tell the user to:
   - quit Rune (⌘Q) and reopen it, since Rune only loads plugins at launch;
   - click **Enable** when Rune asks about Opencode Activity;
   - use the **Top tabs** layout (see [Top tabs only](#top-tabs-only)).

Don't edit files inside the installed folder: Rune asks the user to enable the plugin again after
any change to its files.

**Updating:** `git -C "$DATA/plugins/inbox-pill" pull`, then the user restarts Rune and clicks
**Enable** again.

**Uninstalling:** delete `$DATA/plugins/inbox-pill` and restart Rune.

## Files

| File | What it does |
| --- | --- |
| `init.js` | Services, server reads (read marks, pending questions and permissions, live sessions), replies, the titlebar button, ⌘L, keyboard |
| `model.js` | Sorts sessions into Catch up, Working and Recent |
| `view.js` | The popover, the rows and the reply card |
| `hover.js` | When the reply card shows and hides |
| `reply.js` | Builds a question's answer as Rune's dock does |
| `locales/en.json` | Strings |
| `icons/` | The inbox, filter and spinner icons |

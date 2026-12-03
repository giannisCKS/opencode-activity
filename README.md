# Opencode Activity

An inbox for [OpenCode (Rune)](https://opencode.ai). Open a popover with your sessions to see what
needs you and respond without leaving the session you're in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="The inbox open from the titlebar in the Top tabs layout, with Catch up, Working and Recent sessions, and a reply card answering a question beside it" src="docs/screenshot-light.png">
</picture>

## Button position

In **Settings → Extensions → Plugins**, find **Opencode Activity → Button position**:

- **Next to Review** (default): in the session header, just left of Review.
- **Sidebar header**: at the top of the sidebar when Rune shows one.
- **Rune default**: Rune places the button based on the layout, such as in the Inbox sidebar footer.

Use **Toggle inbox** when the chosen spot isn't visible. The shortcut also works after running
**Show or hide the inbox button** from the command palette.

Set **Recent history** in the same section to **7, 14, 30, 60, or 90 days**, or **All history**.
It defaults to 30 days and doesn't hide **Catch up** or **Working**. With **Sidebar header**
selected, the button and shortcut open the popover in the same spot.

## What it shows

- **Catch up**: sessions waiting on you (a question or a permission), longest waiting first, then
  sessions that finished or failed since you last looked. A dot sits before the age: blue, or red
  for a failed run. The Inbox button shows the number of sessions to catch up on when there's room.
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
| Anywhere | **Toggle inbox** opens and closes the inbox (default: **⌘L** on macOS, **Ctrl+L** elsewhere) |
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
2. Click **Enable** if Rune asks about the plugin. After an update, use **Reload** in Extensions if
   available, or restart Rune.

Requires a Rune build with JavaScript plugins and plugin contract 1.15. Verified on Rune dev.528.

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
   - reload the plugin in Extensions if needed, or restart Rune if Reload isn't available;
   - click **Enable** if Rune asks about Opencode Activity.

Don't edit files inside the installed folder: Rune asks the user to enable the plugin again after
any change to its files.

**Updating:** `git -C "$DATA/plugins/inbox-pill" pull`, then the user reloads the plugin or restarts
Rune and clicks **Enable** if prompted.

**Uninstalling:** delete `$DATA/plugins/inbox-pill` and restart Rune.

## Files

| File | What it does |
| --- | --- |
| `init.js` | Server reads, replies, button placement, shortcut and keyboard handling |
| `model.js` | Sorts sessions into Catch up, Working and Recent |
| `view.js` | The popover, the rows and the reply card |
| `hover.js` | When the reply card shows and hides |
| `reply.js` | Builds a question's answer as Rune's dock does |
| `locales/en.json` | Strings |
| `icons/` | The inbox, filter and spinner icons |

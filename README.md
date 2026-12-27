# Literal

A WYSIWYG Markdown editor for macOS that never hides or rewrites a line. It was built between 2026-10-30 and 2026-11-06 (first commit 2026-11-06) because every other Markdown editor either hides blank lines, collapses indentation, or quietly reformats the file on save, so what you see is not what is on disk. In Literal the document on screen *is* the file:

- Every blank line in the file is a blank line on screen. Two blank lines look like two.
- Whitespace-only lines and trailing spaces are highlighted, so nothing invisible can sneak in.
- Indentation is drawn as fixed-width guides, so a nested bullet is unmistakably nested and a top-level one is unmistakably not. A list item that wraps keeps its continuation lines under its text, never left of the bullet.
- **Rendered** shows the page: headings, bold, links, bullets, checkboxes, images and code boxes, with the markup hidden. Inline markup (`**`, `_`, `` ` ``, `[]()`) reappears only while the cursor is inside that span, so it can still be edited by hand.
- **Raw** shows the exact source text in monospace. Switch between the two with the control in the top bar or ⌘/. Both edit the same text; switching never changes the file.
- Saving writes the editor text back byte for byte. The app never reformats, re-indents, or normalises blank lines.

Each window is one document with its own sidebar. Open as many as you like; every window, its file, folder, size and position come back on the next launch.

Built with Electron and CodeMirror 6. Electron because the goal is a real Finder-openable macOS app with a native menu and file dialogs; CodeMirror 6 because its decoration system lets the markup be styled in place without ever replacing the text, which is the whole point.

## How it works

The Electron main process (`main.js`) owns windows, the menu, file dialogs, file I/O and file watching. Each `BrowserWindow` is an independent document with its own file, folder tree, dirty flag and `fs.watch` watcher; a `Map` from window to that record is the only app state. The renderer (`src/renderer.js`) is a CodeMirror 6 editor talking to the main process through the small API that `preload.js` exposes on `window.literal` (context isolation and sandbox are on; the renderer never touches Node).

Rendered mode is a set of CodeMirror decorations computed from the Markdown syntax tree: line-level markup (`#`, `>`, fences, rules) is hidden except on structural lines when the cursor is on them, inline markup is hidden unless the cursor is inside the span, bullets and checkboxes are replaced by widgets, and each list item's wrapped lines are indented by the width of what stands before its text. Raw mode is the same editor with those decorations switched off through a `Compartment`, and a monospace font. Nothing in either mode changes the document text; only typing and the explicit commands (bold, italic, bullet, indent, checkbox click) do.

Persistence: the main process writes `state.json` (every window's file, folder, expanded folders, which sidebars are hidden, bounds, and the shared Rendered/Raw, Line Numbers and Check Spelling preferences) 200 ms after any change and again on quit. On launch every window from last time is recreated; files macOS asks to open (`open-file` event or a command-line argument) focus the window that already shows them or open a new one. If the open file changes on disk while the window has no unsaved edits, it is reloaded in place.

Desktops: each window comes back on the macOS desktop (Space) it was on. macOS has no public call to ask which desktop a window is on or to put it on one, so this goes through window restoration, as Chrome does: a window can write its "restorable state" into an archive, and a new window given that archive before it is first shown goes to the same desktop. `native/spaces.mm` is a small native module with those two calls; `main.js` stores each window's archive (opaque, about 1.5 KB, base64) as `space` in `state.json` whenever it writes the window list, and hands it back in `createWindow`. A restored window is shown without being activated, because activating a window on another desktop makes macOS switch to that desktop; only a window on the desktop in view takes the focus. If the module is missing (not built) everything else works and windows open on the current desktop.

The Find panel (⌘F) is the only text input besides the document itself. Its search and replace text and its options are saved to `localStorage` on every change and restored into the editor state before the panel is shown, so a half-typed search survives switching files, closing the panel and relaunching. The document itself is the file, so it is deliberately not treated as a draft: closing a window with unsaved edits asks Save / Don't Save / Cancel instead.

## Files

| File | Purpose |
|---|---|
| `main.js` | Electron main process: windows, menu, dialogs, file read/write/watch, `state.json`, open-from-Finder handling, `--screenshot` test aid. |
| `preload.js` | The `window.literal` bridge between renderer and main (IPC wrappers only). |
| `src/renderer.js` | The editor: CodeMirror setup, Rendered-mode decorations, list/indent/Enter behaviour, sidebar tree, save/open, Rendered/Raw switch, outline sidebar, Find-panel draft. |
| `src/index.html` | Window layout: sidebar, top bar with mode switch, editor, status bar (Saved badge, file path, Ln/Col). The status bar is drawn directly under the top bar by two `order` rules in `styles.css`; delete them to put it back at the bottom. Loads `out/renderer.js`. |
| `src/styles.css` | Colours (light and dark), sidebar, top bar, status bar, indent guides, whitespace highlight. Editor fonts live in `renderer.js` (see Gotchas). |
| `test/harness.js` | End-to-end test driver: runs the real app hidden, with its own data folder, and gives the checks helpers to type, use the menu, open files and read the result. |
| `test/scenarios.js` | The end-to-end checks, one block per bug that has been fixed. Add to it with every fix. |
| `test/focused.js` | The checks that need a visible window in front: every menu shortcut, real typing, mouse clicks, ⌘-click. Run by `npm run test:focused`. |
| `native/spaces.mm`, `native/build.sh` | The native module that saves and restores a window's desktop, and the script that compiles it with `clang++` into `native/spaces.node` (not committed) and a debug build for the test. Needs Xcode's command line tools. |
| `test/spaces-check.js`, `test/spaces-scenario.js` | Runs the app twice: puts a window on another desktop, quits, and checks the relaunched window is on that desktop. |
| `test/quit-check.js`, `test/quit-scenario.js`, `test/launch-scenario.js` | Checks on what the app leaves after really quitting and what a launch makes of what it finds: unsaved windows at quit, a cancelled quit, a damaged state file, a file missing at launch, three files opened at once. |
| `src/table.js` | Tables as plain data: read a table's lines into rows of cells and write them back with the columns lined up. No editor in it. |
| `test/table-check.mjs` | Checks for `src/table.js`, run with plain Node. |
| `src/footnote.js` | Footnotes: the addition to the Markdown parser that recognises `[^1]` and `[^1]: note`, and the arithmetic of numbering them. No editor in it. |
| `test/footnote-check.mjs` | Checks for `src/footnote.js`, run with plain Node. |
| `test/merge-fuzz.mjs` | 40,000 random three-way merges and conflict rewrites against `src/merge.js`. |
| `package.json` | Scripts (`build`, `start`, `test`, `package`, `install-app`), electron-builder config (app id, product name, Markdown file associations), dependencies. |
| `package-lock.json` | Locked dependency versions. |
| `build/icon.svg` | The app icon's source: a pilcrow (the "show invisibles" mark) followed by the pink trailing-whitespace block, on Apple's 824-in-1024 icon grid. |
| `build/make-icon.js` | Renders `icon.svg` with Electron into `icon.icns` (all sizes) and `icon.png` (`npm run icon`). |
| `build/icon.icns`, `build/icon.png` | Generated but committed. electron-builder picks up `build/icon.icns` by convention; `icon.png` is the Dock icon under `npm start`. |
| `out/renderer.js` | esbuild bundle of `src/renderer.js` (generated, gitignored). |
| `dist/mac-arm64/Literal.app` | electron-builder output (generated, gitignored). |

## Runtime locations

| What | Where |
|---|---|
| Installed app | `/Applications/Literal.app` (copied from `dist/mac-arm64/Literal.app` by `npm run install-app`) |
| State (open windows, files, folders, sidebar, Rendered/Raw, Check Spelling, Open Recent) | `~/Library/Application Support/literal-markdown/state.json`; beside it `state.json.bak` (the version before the last save) and `state.json.launch` (what the current launch started from); `state.json.restoring` exists only while a launch is putting windows back on their desktops |
| The same for the development build (`npm start`) | `~/Library/Application Support/literal-markdown-dev/` |
| Find-panel draft | `localStorage` key `literal.find`, stored by Chromium under `~/Library/Application Support/literal-markdown/Local Storage/` |
| Logs | None. It is a foreground app; errors appear in View > Toggle Developer Tools. |
| Default-app registration | Launch Services, per user (see Settings that matter) |

The folder is named `literal-markdown` (the `name` in `package.json`), not `Literal`. The development build uses `literal-markdown-dev`, so running it never touches the installed app's windows. Only one copy runs per folder: a second launch hands its file to the first and exits.

## Common tasks

```
npm install                     # once, or after dependencies change
npm start                       # build and launch from source
npm start -- path/to/file.md    # open a file on launch
npm test                        # build, fuzz the merge code, then drive the real app through test/scenarios.js
npm run test:focused            # shortcuts and mouse clicks in a visible window; takes the keyboard for half a minute
npm run build                   # just rebuild out/renderer.js (safe while Literal.app is running)
npm run native                  # compile native/spaces.node (npm test and install-app do this themselves)
npm run install-app             # build, package and install to /Applications (quit Literal first)
npm run icon                    # after editing build/icon.svg: regenerate icon.icns and icon.png
```

`npm run install-app` builds `dist/mac-arm64/Literal.app` and copies it to `/Applications`, strips quarantine
attributes and ad-hoc signs it. The build declares `.md`, `.markdown` and `.mdown` as document types, so Literal
appears in Finder's Open With menu.

`npm test` is the proof that it works. It runs the real main process and editor in an invisible window (fully transparent, not in the Dock, never focused) with a temporary data folder and temporary files, so nothing appears on screen, it never touches `state.json` or your documents, and it is safe to run while Literal.app is open. `LITERAL_SCENARIO=/path/to/file.js npx electron test/harness.js` runs a file of your own instead of `test/scenarios.js`, for trying something out. It prints one line per check and exits non-zero if any fail. (Electron logs an `EACCES` error in the middle: that is the check that a failed save is reported.) `npm run test:focused` is the second half: it shows a window, brings it to the front and goes through every menu shortcut, typing over selections, clicking outline headings and checkboxes, double-click selection and ⌘-click on a link. With Accessibility permission (System Settings > Privacy & Security > Accessibility, for the app the command is run from) the keys are pressed through macOS, and only while the test window is the frontmost app. Without it, the run says so and chooses each shortcut's menu item directly, which checks everything except macOS matching the key to the menu item. Do not start it while typing in another app.

Not covered by either: dropping a file on the window (a simulated drag hangs the app) and anything about the packaged app.

To look at a rendering: the main process has a screenshot aid that opens a file, renders it, saves a
PNG and quits, which proves the whole build, open and render path end to end.

```
npm run build && npx electron . path/to/test.md --screenshot=/tmp/literal.png && open /tmp/literal.png
```

Literal.app can stay open: the development build has its own state folder.

To see what the app is holding in state: `cat ~/Library/Application\ Support/literal-markdown/state.json`.

## Using it

| Action | Shortcut |
|---|---|
| New document, in the folder of the open file | **+** at the bottom of the sidebar, or ⇧⌘N |
| New window | ⌘N |
| Open file / Open folder, in a window of its own | ⌘O / ⇧⌘O |
| Change this window's folder | Open… button at the top of the sidebar |
| Open Recent | File menu; the last 20 files and folders opened, kept in `state.json` |
| Open a sidebar file in a new window | ⌘-click it |
| Save / Save As | ⌘S / ⇧⌘S |
| Rename the open file | File > Rename…, or right-click it in the sidebar |
| Bold / Italic | ⌘B / ⌘I |
| Strikethrough / Inline code | ⇧⌘X / ⌘E. With nothing to wrap, these and ⌘B / ⌘I put down an empty pair to type into, and take it away again if the cursor leaves it empty |
| Link | ⌘K: selected text becomes the link text and the cursor lands in the parentheses for the address. A selected address goes in the parentheses instead. Inside an existing link it selects the address |
| Heading 1 to 6 / Body text | ⌥⌘1 … ⌥⌘6 / ⌥⌘0 (the same level again also makes body text). In a quote or a bullet it goes after the `>` or `-`; a leading number stays part of the title |
| Numbered list / Bullet list / Checklist | ⇧⌘7 / ⇧⌘8 / ⇧⌘9 on the current line(s); the same one again removes it. Numbers carry on from a numbered item just above, count each indent level separately, and the numbered items below are renumbered to follow |
| Indent / outdent line(s) | Tab / Shift-Tab, or ⌘] / ⌘[ |
| Insert a table | ⌥⌘T (Format > Table > Insert Table), or right-click in the text |
| Add or delete a table row or column | Right-click in the table, or Format > Table |
| Insert a footnote | ⌥⌘F (Format > Footnote), or right-click in the text and choose Insert Footnote. In a note the same key goes back to the text, and on a reference it goes to the note |
| Follow a footnote | Double-click its number, ⌘-click it, or right-click and choose Go to Footnote; click the ↩ after a note to go back |
| Renumber footnotes | Format > Renumber Footnotes |
| Next / previous table cell | Tab / Shift-Tab; Tab in the last cell adds a row |
| Down a table column | Enter; on the last row it adds a row, and on an empty last row it removes that row and leaves the table |
| Wrap the selection | type `(`, `[`, `{`, `<`, `"`, `` ` ``, `*`, `_` or `~` with text selected; the text stays selected, so `*` twice makes bold. Typing the closing character yourself afterwards steps over the one already there, so retyping `"bye"` over a selection gives `"bye"`. An apostrophe is not a wrap character |
| Find (again to close the panel, or Escape) | ⌘F |
| Find next / previous | ⌘G / ⇧⌘G |
| Full screen | ⌃⌘F |
| Show / hide the files sidebar | ⌘\, View menu, or its `«` button and **Files »** in the top bar |
| Show / hide the outline | ⇧⌘\, View menu, or its `«` button and **Outline »** in the top bar |
| Jump to a heading | click it in the outline |
| Rendered / Raw | top bar, or ⌘/ |
| Line numbers | View > Line Numbers, or ⇧⌘L (off by default; applies to every window and is remembered) |
| Check spelling | View > Check Spelling (on by default); right-click a marked word for suggestions or Add to Dictionary |
| Open a link | Double-click its text, ⌘-click it, or right-click and choose Open Link. Web and mail links open in the browser; a relative path to another text document opens it in this window. Anything else (`file:` and app links, a path to a program, picture or folder) is not opened, and gets no Open Link |

File > Open… and Open Folder… never replace what is in front of you: the file or folder opens in a new window, or in the empty window you are looking at, or focuses the window that already shows it, exactly as opening from Finder does. The Open… button at the top of the sidebar is the one way to change which folder the current window shows. Opening a folder shows every file in it as a tree in the sidebar; click a folder to expand or collapse it. Markdown files open in whichever of Rendered or Raw you chose last, other text files always open Raw, and binary files are handed to the app macOS would normally open them with. The sidebar always shows the folder of the open file. Opening a file from Finder focuses the window that already shows it, or opens a new window; opening a folder from Finder (or `open -a Literal somefolder`) shows it in the sidebar of a new window. The **+** at the bottom of the sidebar (File > New Document, ⇧⌘N) creates an empty `Untitled.md` (then `Untitled 2.md`, and so on) next to the open file, or at the top of the sidebar's folder when the open file is elsewhere or there is none. The file exists on disk at once, opens in the current window (after the usual Save / Don't Save question if there are unsaved edits), and its name is selected in the sidebar ready to be typed over; Enter or Escape puts the cursor in the empty document. In a window with no folder it asks where to put the file instead. Right-click any file or folder in the sidebar for Rename…, Open in New Window and Reveal in Finder. Rename turns the name into a text field in place, as in Finder: the name is selected without its extension, Enter or clicking away commits, Escape cancels, and a clash with an existing name is reported in the status bar. A renamed file or folder is followed by every window that has it, or something inside it, open, so unsaved edits are kept and the next save goes to the new name. The `«` button in the sidebar hides it and the **Files »** button in the top bar brings it back (or ⌘\). Every window's file, folder, expanded folders, sidebar state, size and position are reopened on launch.

Under the file tree, in the same left-hand column, is the outline: the headings of the open document, indented by level, with the section the cursor is in highlighted. Click a heading to jump to it. It is read from the same Markdown syntax tree as Rendered mode (so a `#` line inside a code block is not listed) and is rebuilt 150 ms after an edit. Only Markdown files have one. Its `«` button hides it and the **Outline »** button in the top bar brings it back (or ⇧⌘\, or View > Show / Hide Outline); the choice is remembered per window, like the files sidebar's. The two share the column's height equally; hiding one gives the other all of it, and hiding both removes the column.

Spelling is checked by macOS's own spellchecker (it follows the languages in System Settings), in both Rendered and Raw: a misspelled word gets the usual underline, right-click it for suggestions or **Add to Dictionary**, and View > Check Spelling turns it off for every window. Words added to the dictionary are kept by Chromium in the app's data folder.

Square brackets are drawn as a link only when they lead somewhere: `[text](address)`, or `[text]` / `[text][label]` when the document defines that label with a `[label]: address` line (a real definition, as the Markdown parser sees it: `[TODO]: fix this` in a paragraph is not one). A web address typed inside brackets is part of the text, not the link's address. Anything else in brackets (`[TODO]`, `[1]`, a link whose address is still empty) stays as typed, brackets and all. Opening a reference link follows it to its definition's address. A double-click on the address inside the parentheses (showing while the cursor is in the link, or in Raw) selects a word as usual, so the address can be edited with the mouse; a double-click on a word of a link's text opens the link rather than only selecting the word. An image is not a link (its source is never opened), but an image inside a link opens that link. `www.example.com` opens as `https://`, and a bare mail address as `mailto:`.

Tables: Format > Table > Insert Table (⌥⌘T) puts a three-column table on the current line if it is empty, otherwise below it, with the first heading selected to type over. If the selection is already a grid (tab-separated lines, as copied from a spreadsheet, or lines that all have the same number of commas), those lines become the table instead. In Rendered mode a table is drawn as a grid: each cell is a box as wide as the widest cell in its column, the heading row is bold on a tinted band, each `|` is drawn as the thin line between two cells (it is still a character: the cursor steps over it and Backspace deletes it), and a column follows the alignment its `:---:` asks for. The `|---|` line under the heading is a thin band until the cursor is on it, when its text shows. The grid lines up whether or not the source does. Raw shows the source. Right-click in a table for Add Row Above / Below, Add Column Left / Right, Delete Row and Delete Column; right-click anywhere else in the text for Insert Table. The same commands, and the three alignments, are under Format > Table. Tab, Shift-Tab, Enter and every table command rewrite the whole table with its source columns padded to line up. Typing in a cell does not, so the source (as Raw shows it) is ragged until the next Tab. Each of these is one undo. Inside a quote the table's lines keep the quote's `>`. Insert Table in a list item puts the table at the left margin below the item, not inside it. Column widths count CJK characters and emoji as two columns, which is close but not exact in every font.

Footnotes: `[^1]` in the text is drawn as a raised 1, and a line that starts `[^1]: ` is its note, drawn with the same raised number in front and a ↩ after it. They are the ordinary Markdown footnote syntax, so they are in the file exactly as typed and other programs (GitHub, Pandoc) read them. Format > Footnote (⌥⌘F) puts a reference at the cursor (after the selection, if there is one; not inside code, an address, HTML or a table's rule) and an empty note among the notes at the end of the document, with the cursor in it; ⌥⌘F again, or the ↩, goes back to where you were. The new footnote gets the number its place in the text calls for, and every numbered footnote after it moves up by one, references and notes together, in the same undo step. Its note goes after the note of the footnote before it, so the notes stay in order. Nothing renumbers while you type: after typing, deleting or moving footnotes by hand, Format > Renumber Footnotes numbers them 1, 2, 3 in the order the text first refers to them and puts the notes in the same order (each note goes where a note already stood; notes nothing refers to come last; a note inside a quote or list item is renumbered but stays where it is). A footnote with a name instead of a number (`[^smith]`) is drawn and followed the same way and is never renamed or counted. The brackets show while the cursor is inside a reference or in the `[^1]:` in front of a note. The ↩ leads to the first place the text refers to the note; a note nothing refers to has none.

Block quotes: a line starting with `>` is drawn with a bar down its left side and the `>` hidden. A bare `>` line between two paragraphs keeps them one quote; its `>` is hidden too and shows only while the cursor is on that line. A quote inside a quote (`>>` or `> >`) gets a second bar. Italics, links, lists and code blocks work after the `>`, and a blank line with no `>` ends the quote. A quote inside a list item has its bar after the bullet.

A cursor that arrives at the start of a line with a hidden marker (`#`, `>`, a bullet, indentation) is placed after the marker, so what you type goes into the text and not in front of the marker. Pressing Left from there steps in front of it.

In Rendered mode, clicking a checkbox toggles its `[ ]` / `[x]`, Backspace at the start of a heading or quote removes its hidden marker, ⌘B or ⌘I with the cursor anywhere inside bold or italic text removes it, Tab and ⇧⌘8 on a selection leave its blank lines alone, and image paths are resolved relative to the file. A heading shows its `#`s while the cursor is on its line, so its level can be seen and edited, and hides them again when the cursor leaves. An empty heading keeps its `#` visible so no line can be secretly a heading; an empty quote line needs no such thing, its bar shows what it is.

Enter at the end of a bullet continues the list; Enter on an empty bullet ends it. Enter elsewhere inserts a plain newline with no automatic indentation, so the editor itself never creates whitespace-only lines.

## Working alongside an agent

If the open file changes on disk, the change is folded into the window in place, so an agent (or any other program) editing the same file never collides with you. The editor keeps what you were loaded from, what you have typed and what is now on disk, and merges them line by line:

- Changes to different lines all survive. Your cursor, scroll position and undo history stay put, and undo only ever undoes your own typing.
- With no unsaved edits the file is simply reloaded, again without moving the cursor.
- Where you and the disk changed the same lines, both versions are kept in the text between three marker lines, and the status bar says how many conflicts are open:

  ```
  <<<<<<< typed in the Literal editor
  your version
  ======= written to the file on disk
  the agent's version
  >>>>>>> end of conflict: keep one version (or combine them) and delete these three marker lines
  ```

A merge that leaves a new conflict is saved to the file at once, markers and all, together with whatever else you had typed. The file is the only thing the agent can see, so this is what lets it notice the conflict (its next read or edit of the file shows the markers, which say what they are) and resolve it by editing those lines like any other text. Its resolution comes back as an ordinary change on disk and replaces the conflict in the window. You can resolve it yourself the same way: delete the version you don't want and the marker lines, then save.

Only you can discard what you typed. If a change on disk closes a conflict and your version of those lines is still there in the result (the agent kept your side, or added to it), the conflict is simply resolved. If your lines are gone (the agent chose its own side, rewrote yours, or overwrote the whole file without ever reading the conflict), the window keeps a conflict open with your version against what the disk now has, and the status bar says your text was dropped. That reopened conflict is unsaved and is not written back to the file: the agent has had its say, so the decision is yours, and it reaches the disk when you save. The check is by line: every non-blank line of your version must still be present, ignoring leading and trailing spaces.

Writing a new conflict is the only time Literal writes the file without you saving. A merge with no conflict writes nothing, so your other unsaved edits stay unsaved until you save or until a conflict forces the write. It still helps to tell an agent (in its instructions file) that a block starting `<<<<<<< typed in the Literal editor` is a pending conflict with the person's own typing, to be resolved by keeping that text, not by overwriting it.

Saving first folds in anything written to the file since the window last looked (the watcher reports a change about 150 ms after it happens), so a save never replaces an agent's write it has not seen. The sidebar's file list is re-read whenever the window comes to the front, which is when files an agent created or deleted show up.

Line endings: a file that uses CRLF throughout is edited as usual and saved back with CRLF. A file with mixed endings is saved with LF. A file that is not valid UTF-8 is not opened at all (the status bar says so), because reading it as text and saving would damage it.

## Settings that matter

- **Xcode command line tools** (`xcode-select --install`) are needed to build `native/spaces.node`. The module uses only Node-API, so it does not need rebuilding when Electron is updated.
- **Default Markdown app.** Literal was made the default app for `.md` files on 2026-11-07. Launch Services remembers this per user, independent of rebuilds. To change the default later, right-click a `.md` file in Finder → Get Info → Open with → Change All.
- **Gatekeeper.** The app is ad-hoc signed (`identity: null` in the electron-builder config, then `codesign --sign -` in `install-app`) and `xattr -cr` removes the quarantine flag, so it opens without a developer certificate. If macOS ever refuses to open it after a rebuild, rerun `npm run install-app`.

## Gotchas learned

- **The window list has several ways to shrink, found by a deliberate hunt after the one above.** Each is closed in `main.js` and most have a check in `test/quit-check.js`:
  - A `state.json` that does not parse was read as "no windows" and then overwritten. It is now written to a temporary file and renamed, the previous version is kept as `.bak` and used if the main file is bad, and a bad file is moved aside as `state.json.corrupt-<time>`.
  - A file that could not be read at launch (volume not mounted, not yet downloaded) made its window forget it for good. The window now keeps the path and tries again next launch.
  - Text typed while a Save was being written was treated as saved, and the window closed. `saved` no longer clears the unsaved flag; the renderer's own `set-dirty` message is the truth.
  - A quit waiting on a window that had crashed or closed waited for ever, and ⌘Q did nothing for the rest of the session.
  - A quit left half-done could leave `quitStates` set, freezing the saved list. `persist()` now drops it when nothing is waiting to resume the quit.
  - Three files opened together into one empty window all went to that window; only the last opened.
  - An untitled last window saved on its way out was recorded as empty.
  - Fixing those brought three of its own, caught by re-running the same cases: an empty window claimed for a file stayed claimed if the file was declined (and the same file asked for twice opened twice); a second copy handed its own script path to the first as a file, because Chromium inserts switches into `argv`; and Don't Save on a window that turned unsaved mid-quit cleared the quit's flags while the other windows were still closing. Don't Save now simply lets the close go ahead.
  - `state.json.launch` is a copy of the list each launch started from, for when the list was already wrong before the last save (the `.bak` is only one write behind).
- **A test of quitting needs slow answers.** The harness's Save prompt can block for `answers.delay` milliseconds; with instant answers the original bug never shows.
- **Quitting with two unsaved windows used to forget every other window** (found 2026-11-29, when one window of several came back). Electron closes windows one by one and stops at the first that asks to save. The old code answered Save by saving, closing that window and calling `app.quit()` again, and that second quit wrote the window list afresh, from the windows still open: by then only the second unsaved one. It needed the person's pause at the prompt to happen (an instant answer in a test did not show it), and two files saved seven seconds apart at the moment of the quit were the clue. Now every unsaved window is asked about before anything closes (`confirmQuit` in `main.js`), a cancelled quit closes nothing, and a quit only ever writes the window list taken when it began (`quitStates`). `test/quit-check.js` quits for real with slow answers; `writes.log` in its folder lists every window list written.
- **macOS's recent-documents list for the app starts again after each reinstall.** Seen twice on 2026-11-29: after `npm run install-app` the list held only the files of the windows restored at that launch, and a file opened minutes earlier under the previous install was gone. The dev build's list (same Electron, never re-signed) holds its full ten, so the ad hoc re-signing that `install-app` does is the likely reason; that was not proved. Open Recent is therefore our own list in `state.json`.
- **A rule in `styles.css` that sets padding on a line class loses to the editor theme's `.cm-line { padding: 0 }`** unless its selector is longer. `.lm-quote`'s padding had never applied: quoted text sat directly on its bar. The quote rule is written `.cm-editor .cm-content .lm-quote`.
- **The Markdown parser calls any `[text]` a Link**, with or without an address, because it never looks up reference definitions. Drawing every Link node as a link hid the brackets of `[TODO]` and `[1]` and underlined them. `linkTarget` in `renderer.js` decides: a `URL` child that comes after the closing bracket (a bare address inside the brackets is also a `URL` child, and counting it hid the whole text), or a label that `linkDefs` finds among the tree's `LinkReference` nodes. A regex over the text was tried for the definitions and was wrong both ways: it took `[TODO]: fix this` for one and missed definitions inside quotes.
- **An empty emphasis pair is live Markdown.** `****` alone on a line is a rule and `~~~~` opens a code block to the end of the file. The `emptyPair` field remembers a pair that ⌘B, ⌘I, ⇧⌘X or ⌘E put down with nothing in it, and a transaction filter deletes it when the cursor leaves.
- **Typing over a selection must be done on the document, not left to the browser.** Left alone, Chrome edits the page and CodeMirror reads the result back. When the selection ended at a line whose marker is a widget (a bullet, a hidden `#`), the marker was lost and the widget's own text, the `•` glyph, was written into the file. The `beforeinput` handler in `renderer.js` (`typeOverSelection`) now makes the replacement itself. Composition input (accents, CJK) cannot be taken over this way and still goes through the browser.
- **`document.execCommand('insertText')` does not fire `beforeinput` in Chrome**, so a test that types with it skips the handler above and passes or fails for the wrong reason. Tests type with `webContents.sendInputEvent({ type: 'char', … })`, which does.
- **The right-click menu is built in the main process, which cannot see the editor's links** (they are not `<a>` elements, so `params.linkURL` is empty). The page records the link under the pointer in a `contextmenu` listener, which always runs before the main process's `context-menu` event, and the main process asks for it (`literalContext`). Sending the click position back instead would break under View > Zoom, where the two sides count pixels differently.
- **`posAtCoords` answers with the nearest position even for a click in the empty space beside the text**, so a double-click to the right of a line ending in a link would have opened it. `linkAtPoint` requires the point to be inside the box of a character (`coordsForChar`). A looser rule, within 16px of the position, was tried and opened links from the space and the letter beside them.
- **A double-click's link has to be looked up at the first press.** That press moves the cursor, which can show or hide a link's address and slide the rest of the line sideways, so by the second press a different link may be under the pointer: double-clicking a plain word opened a link further along the line. The `mousedown` handler remembers the link and the point; `dblclick` opens it only if the pointer has not moved (a moved pointer is a drag to select by word).
- **A link must never reach `shell.openPath`.** `openFile` hands anything that is not text to the OS, which is right for a sidebar row and would let a document run a program through `[text](/bin/ls)`. Links go through `openLinked`, which opens text documents only and otherwise says why not in the status bar.
- **A table is drawn with decorations on its own text, not as a widget.** A widget that replaced the table would need an editor of its own for the cells; marks keep typing, selection, undo and Find working as everywhere else. Each cell is an inline-block with a `min-width` in pixels, measured on a canvas in the document's font (`textWidth` in `renderer.js`): a decoration cannot ask the page how wide text is without forcing a layout. The measure does not know about markup hidden inside a cell (a link's address, the `**` of bold), so such a column comes out wider than it needs. Everything is measured as bold, and a cell with inline code gets 30% more, so that a column is not narrower than what is drawn in it; a picture in a cell, or tabs used as padding, can still push one row out of line. The rule line's cells get a fixed `width` and are clipped, because its dashes in the fixed-width font are wider than the columns they stand under.
- **A command chosen from the right-click menu must act where the click was, not where the cursor is.** A right-click usually moves the cursor, but not inside a selection and not always on empty space, and Delete Row then deleted a row of a different table. The page keeps the clicked position and `literalAtClick` puts the cursor there before the command runs.
- **An empty range cannot carry a mark**, so a cell with nothing between its pipes (`||`) had no box and the rest of its row slid left. It gets an empty widget of the column's width.
- **Things inherited by a table's cells**: a list item's hanging `text-indent` pulled the heading's text out of its boxes (reset on `.lm-tcell`), and a small `font-size` on the whole rule line shrank the indent guide in front of it, so the band was not under its table (the size is set on the cells, and the line gets `line-height: 0`). CodeMirror's invisible `cm-widgetBuffer` images beside a widget are 1em high and were then the tallest thing on that line.
- **Nothing scrolls the editor back after the cursor has been in a table wider than the window**; every other line stayed cut off on the left. The update listener sets `scrollLeft` to 0 when the cursor is outside a table.
- **The Rendered decorations are built during the dispatch that switches from Raw**, so anything they read from the page (the font, for column widths) must already be Rendered's: `applyRaw` changes the class first.
- **A table's lines do not wrap** (`white-space: pre` on `.lm-trow`), or a wide table would break each row in the middle of the grid; a table wider than the window scrolls the editor sideways.
- **Any line directly under a table is read as another row**, with or without pipes, so leaving a table (Enter on an empty last row) writes a blank line and puts the cursor on the line after it, and Insert Table puts a blank line (a bare `>` in a quote) after the table. The blank line above it is not needed by this parser, which lets a table follow a paragraph directly; it is there for stricter renderers.
- **A table command rewrites the whole table as the parser reads it**, so a plain line left directly under a table gains pipes, a row with more cells than the header gives the header new empty columns, and `` `a|b` `` in a cell becomes two cells.
- **Where a table row starts on its line has to come from the parser** (the `TableHeader`, `TableDelimiter` and `TableRow` children of the `Table` node; a quoted table's `>` marks are children too and must be skipped). Stripping `>` and indentation by pattern deleted the `>` of a cell that began with one, and gave every row the delimiter line's prefix. Each line now keeps its own.
- **`String.trim()` is wrong for table cells**: it also removes a non-breaking space someone put in a cell. Only spaces and tabs are padding.
- **A pipe splits table cells even inside backticks**; only `\|` does not. `splitRow` in `table.js` follows that, and turning selected text into a table escapes its pipes.
- **The Markdown parser knows nothing about footnotes**: `[^1]` is a link with the text `^1`, and `[^1]: word` is the definition of a link called `^1`. `src/footnote.js` adds both forms to the parser, ahead of the link ones. Every parser that might want a paragraph is asked again at each further line, and the link-definition one claimed a note the moment it had a second line, so the note's parser removes the others from `leaf.parsers` when it is first asked. That also removes the one that reads `---` under a paragraph as a heading's underline, so the note ends itself there and the line is a rule; it does the same at a `[label]: address` line, which would otherwise stop defining its link.
- **`[sic][^1]` is not a footnote to the parser**: after any closing bracket it takes a following `[...]` as that link's label before `footnote.js` is asked. Insert and Renumber then skipped that reference and left it pointing at the wrong note. `footnoteLabel` in `renderer.js` counts a link label of the form `[^x]` as a reference; no real link can have that name, because its definition would be a note.
- **A note in a quote or a list item is renumbered but never moved** by Renumber Footnotes: its later lines carry the quote's `>`, and moved to the margin they would start a quote of their own.
- **References inside notes are numbered by the notes' numbers, not by where the notes stand** (each note's references are followed as soon as the note has its number, also for notes nothing refers to), or sorting the notes would change the numbering and a second Renumber would give a different answer.
- **Insert Footnote has to refuse the edges of an address, not only its inside**: the end of a `[label]: address` line is an easy place for the cursor to be, and a reference there becomes part of the address and leaves a note nothing refers to. The refusals in `insertFootnote` are by syntax node, looked up on both sides of the cursor.
- **`test/spaces-check.js` failed once in a dozen runs** (2026-12-25, "after a launch that died restoring desktops, the next opens on the one in view") and passed four times straight after with no change. Not explained; switching desktops while it runs is the likely cause, since it compares against the desktop in view.
- **A reference typed on the line directly under a note is more of that note**, so Insert Footnote on an empty line there puts a blank line first.
- **A note is one paragraph.** An indented paragraph after a blank line, which GitHub reads as more of the same note, is not part of it here, and Renumber Footnotes leaves it where it is when the note above it moves.
- **The first press of a double-click on a footnote's number redraws the number** (the cursor lands in it and the brackets appear), so a test that dispatches the remaining events on the element it found earlier is talking to an element no longer in the page, and nothing happens. The check uses real presses at a point.
- **CodeMirror's Find panel is styled for a light page whatever the colour scheme**: a pale gradient on its buttons and a white field, while the text takes this theme's colour. In dark mode that was pale text on pale buttons, unreadable. The theme in `renderer.js` sets `.cm-button` and `.cm-textfield` from the app's own colour variables (and `backgroundImage: none`, or the gradient stays).
- **Since macOS 15 a restored window stays on the current desktop** even with `NSWindowRestoresWorkspaceAtLaunch` set, the setting that Chrome's 2019 change relied on (Apple feedback FB15644170; still so on macOS 26.6). `restoreStateWithCoder:` takes the frame from the archive and ignores the desktop. What works is an unarchiver subclass that answers the private `_windowRestorationOptions` with a plain `NSWindowRestorationOptions` object (found in the MIT-licensed electron-osx-spaces). It is the one private call in the app; if a macOS update removes it, windows go back to opening on the current desktop and `test/spaces-check.js` fails.
- **Restoring asserts and kills the app if the archive was not written with secure coding** (`-[NSCoder _secureStateRestorationCoder]`), so the archiver is created with `initRequiringSecureCoding:YES` and its delegate drops the window, its views and anything else that cannot be secure-coded.
- **The archive must be handed over before the window is first shown**, so a window with a saved desktop is created with `show: false`. It also carries a frame; `createWindow` sets its own bounds again afterwards, because those have been checked against the displays attached now.
- **Moving a window to another desktop fires no event.** The window list is rewritten on focus and blur (which a move between desktops does cause) and asks every visible window for its archive; `persistNow` skips the write when nothing changed, so switching windows does not churn `state.json.bak`. The skip does not apply at quit, or when the file on disk is not the size that was written (something else deleted or cut it short).
- **A damaged desktop archive can kill the app at every launch.** If the window identifier inside it is not a string, `restoreStateWithCoder:` throws (caught), but AppKit has already remembered the bad value and the next window created anywhere in the app throws from inside its constructor, uncaught. Two guards: `spaces.mm` checks that value's type before handing the archive over (asking the unarchiver for an `NSString` is not a check: it returns plain data as it is, so the class is tested explicitly), and `main.js` writes `state.json.restoring` before placing windows and removes it after creating one more throwaway window. A launch that finds the marker leaves the desktops out, so anything the first guard misses costs one crash, not an app that cannot start.
- **Straight after a window is shown, macOS says it is on the desktop in view even when it is about to land on another** (`isOnActiveSpace` turns false about 100 ms later). The decision to focus a restored window waits 300 ms.
- **A `.node` file cannot be loaded from inside `app.asar`**: `asarUnpack` in `package.json` keeps `native/spaces.node` beside it in `app.asar.unpacked`.
- **CodeMirror's history joins a command to whatever is typed in the next half second**, so one ⌘Z removed both the link and the first letter typed into it. Every formatting command carries `isolateHistory.of('full')` (`ONE_UNDO`).
- **A test window that is shown appears on screen even when it is not focused**, on top of whatever is being worked on, once per run. The harness sets its opacity to 0 and hides the Dock icon; a window that is never shown at all does not lay out or run its timers. A test file kept in the session's scratch folder also disappears between sessions, and `electron missing-file.js` puts up an error dialog: test files belong in `test/`.
- **A menu shortcut does nothing if CodeMirror's stock keymaps bind the same key.** The editor sees a key first and the menu only gets what it leaves. ⇧⌘L (Line Numbers) and ⇧⌘\ (Outline) were dead from the day they were added because `searchKeymap` and `defaultKeymap` bind them; `MENU_KEYS` in `renderer.js` now filters those out. Before giving a menu item an accelerator, grep `node_modules/@codemirror/{commands,search}/dist/index.js` for it; the test "the editor leaves the menu's shortcuts for the menu" lists the ones checked.
- **One exception inside the Rendered-mode plugin switches Rendered mode off until the file is reloaded.** CodeMirror catches the throw, logs "CodeMirror plugin crashed" and drops the plugin. Two things throw: an empty mark decoration (`[](url)`, or `![](pic.png)` with the cursor next to it) and a replace decoration that crosses a line break (an image whose alt text is on two lines). `mark()` and `replace()` in `buildDecorations` now refuse both; keep new decorations going through them.
- **Decorations must be rebuilt when the syntax tree changes, not only on edits and scrolling.** A long file is parsed in the background after it opens; without the tree comparison in the plugin's `update`, text scrolled to early stays unstyled until the next keystroke.
- **Menu accelerators reach the document even while the cursor is in the Find or rename field.** ⌘Z, ⌘B, ⌘I and ⇧⌘8 belong to the menu, so the menu handler checks `inField()` first; without that, ⌘Z in the Find field undid edits in the document behind it.
- **`File.path` no longer exists in Electron** (removed in 32). A dropped file's path comes from `webUtils.getPathForFile` in the preload. The old code failed silently: dropping a file did nothing.
- **An `fs.watch` watcher with no `error` listener takes the app down** with an uncaught-exception dialog when the watched folder is deleted or unmounted.
- **CodeMirror turns every line ending into `\n`.** Compare and merge only text that has been through `readDoc`, and write through `toDisk`; comparing raw CRLF file text with the editor's text made a CRLF file permanently "unsaved" and turned every merge into one whole-file conflict.
- **Merge edits that touch must be joined before the editor applies them** (`joinTouching`). Two changes on disk separated by lines the person deleted arrive as adjacent edits, and applied separately a deletion at the end of the document removed the wrong line break. Found by the fuzzer, which only found it once its random generator was replaced: a plain LCG's low bits repeat so quickly that no generated case ever conflicted.
- **A test harness can run beside the installed app** by calling `app.setPath('userData', …)` before `require('../main.js')`, pushing `--screenshot=` onto `process.argv` (main.js then keeps the window hidden) and replacing `app.quit` and the `dialog` functions. A real modal dialog, or a drag simulated through the debugger, hangs the run with nothing on screen.
- **Save As must tell the main process the new path** (`setState({ file })`), or the next launch reopens the old file and File > Open cannot find the window that has the new one.
- **A program that overwrites the file can undo edits of yours that were already on disk.** The reopened-conflict protection covers only the lines inside a conflict. When a conflict is written to the file, your other unsaved edits go with it; an agent that then writes back a stale copy of the whole file reverts those like any other saved text, and Literal follows the disk. Agents that refuse to write a file changed since they read it (Claude Code does) don't do this.
- **The development build and the installed app used to share `state.json`**, because Electron names the user-data folder after `package.json`'s `name`. A dev run or the `--screenshot` aid restored all of the installed app's windows and, quitting last, wrote the list back without anything opened since. `main.js` now moves an unpackaged run to `literal-markdown-dev` and takes a single-instance lock.
- **Rebuilding does not update the running app.** `npm run build` only writes `out/renderer.js`; the installed app runs from its own `app.asar`. Changes to any file, including `package.json`'s `fileAssociations`, reach `/Applications/Literal.app` only after `npm run install-app`, which deletes and replaces the bundle, so do not run it while Literal is open. Whether the installed copy has the document types can be checked with `grep -c CFBundleDocumentTypes /Applications/Literal.app/Contents/Info.plist`.
- **Never put a vertical margin on anything inside a `.cm-line`, including line classes like `.lm-h2`.** CodeMirror's
  height map measures each line's box and knows nothing about margins, so a margin above headings made every click
  land a line or two below where it was aimed, by about 10px per heading above the click. Use padding instead.
- **Fonts and the active line are set in `EditorView.theme` in `renderer.js`, not in `styles.css`**, because CodeMirror's base theme would otherwise win on specificity.
- **The Find draft is replaced on purpose by ⌘F with a selection.** Like every editor, pressing ⌘F with text selected puts the selection in the search field; that overwrites the saved draft. ⌘F with no selection brings the previous search back.
- **Enter never auto-indents.** Automatic indentation is how editors create whitespace-only lines; Literal inserts a plain newline except when continuing a bullet, and `highlightTrailingWhitespace` shows anything that slips through.
- **A cursor at the very start of a line is in front of the hidden marker**, and typing there gives `x# Title` or `x> quote`. The `selectHiddenPrefix` filter moves an arriving cursor to the visible start; it lets a cursor through that comes from the visible start (Left), or the line could not be left that way.
- **On a quote's later lines the `>` is a child of the paragraph, not of the Blockquote node**, so code that asks a `QuoteMark` for its quote must walk up to the nearest `Blockquote`.
- **Hidden markers can trap the cursor.** A line-level marker (`#`, `>`) that is hidden in Rendered mode is removed by Backspace at the start of the line, and an empty heading keeps its marker visible (an empty quote line shows its bar, and its `>` while the cursor is on it), otherwise a structural line could exist with no visible sign of it.
- **Closing the last window quits the app**, and that window must come back next launch, so `state.json` is only rewritten on close while other windows remain; the final write happens in `before-quit`.

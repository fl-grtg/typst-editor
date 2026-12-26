# Using the editor

[Back to the documentation index](../README.md)

## How it works

The editor shows the Typst source on one side and the compiled PDF on the other. Changes sync live between everyone in the project, and presence indicators show who is working where. The live preview compiles in each user's browser with Typst as WebAssembly. The window icon at the right end of the preview toolbar moves the preview into its own browser window, useful on a second monitor. It keeps following the cursor there, and a click in it still jumps to the source. Close that window, or choose the split or preview view, to bring the preview back. To see where rendering time goes, open the command palette (Ctrl+Shift+P) and choose **Render performance profiler**. The timings start when rendering begins, not at the keystroke.

### Typst navigation

Use Ctrl+Space for suggestions, including imported functions and their named arguments. Signature help appears inside a call. Escape dismisses the suggestions and signature help.

- Ctrl+Shift+O lists symbols in the current document; Alt+Shift+Y searches the project.
- Alt+F12 jumps to a definition. Alt+Shift+F12 lists references.
- F2 previews a rename. Label lookup follows static `#include` paths. Check the proposed edits before applying them: the editor cannot resolve arbitrary generated Typst code.

## Projects, documents and files

Choose **New project** to start blank or from a template. **More templates** searches the templates of Typst Universe and shows author and license before you create the project. To start from your own work, choose **Upload a file** or drop a `.typ` file or project ZIP anywhere on the dialog. For a ZIP, select which Typst files should open as documents. The rest stay in the project as files.

The same dialog imports a Word file (`.docx`), a LaTeX file (`.tex`) or a Markdown file (`.md`) and converts it to an editable Typst document. To include the pictures of a Markdown file, choose a ZIP with the file and its pictures. Headings, lists, tables, pictures, equations, footnotes, links and citations are kept. Fonts, colors, margins and page layout are not. If something was left out or needs a check, a message says so after the import, and **Show** lists the places. The same list is under **Import summary** in the **File** menu of the same browser. A Word, LaTeX or Markdown file chosen with **Upload file** in the **File** menu is always converted into a new project. To keep it unchanged, drop it on a project or folder in the sidebar: files dropped there are never converted. A ZIP with Git history is not converted either, it becomes a project that keeps the history.

For a LaTeX project with several files, choose a ZIP with all of them, for example the one that Overleaf offers with **Download source**. The result is one Typst document with your pictures and a cleaned `references.bib` that holds only the sources you cite. If the ZIP has several documents and it is not clear which one is the main one, the dialog asks.

- Take the result as a draft and compare it with your PDF. A formula can look different from the original without a warning.
- What could not be converted, for example TikZ drawings, EPS pictures and rare macros, is marked in yellow in the text. Search for `#todo` to go from one place to the next.
- Text, headings, numbered formulas, theorems, figures, tables, lists, footnotes, citations and references are kept, and so are your own macros. The page layout of the class or journal is not: the document has one column and a plain look.
- The LaTeX sources are not copied into the project. Keep your ZIP.

**Remove** returns to the previous template without losing a project name you typed.

A project is one file tree of folders, documents and files.

- A **document** is a Typst text that compiles on its own. It is identified by its title and its folder, for example `Chapters/Introduction`. There is no `main.typ`; a project can contain several documents, and each one compiles independently.
- A **file** is everything else: Typst modules (`part.typ`), bibliographies (`refs.bib`), images, fonts and so on.
- Folders can be nested up to two levels inside a project.

Paths in Typst code are relative to the folder of the document or `.typ` file that contains them:

```typst
// In a document inside Chapters/
#include "part.typ"              // Chapters/part.typ
#image("../img/logo.png")        // img/logo.png
#image("/img/logo.png")          // also img/logo.png, from the project root
```

Documents cannot be included in other documents; put shared content into `.typ` files instead.

Packages from the Typst package registry (`#import "@preview/..."`) are loaded through your server. It downloads a package from `packages.typst.org` the first time a document needs it and keeps a copy. While you type the import, the editor suggests package names and then their versions, newest first. After the import it knows the package: names, parameters and descriptions appear in the completion list, while you type arguments and when you point at a name. The same works for functions from your own `.typ` files. Functions that a package only creates while it runs are listed without parameters.

Reloading the page reopens the document you had open. A new browser tab starts on the start page.

### Quick search

**Ctrl+K** (Cmd+K on macOS), or **Quick search** in the **Edit** menu, opens one field that finds files, projects, the headings of the open document, the sources in the `.bib` files of the project, and the commands and settings that are available right now. Letters may be skipped: `mthds` finds `methods.typ`. Choose with the arrow keys and Enter; Esc goes back to where you were. Before you type, it lists what you used last in this browser. Start with `>` to see only commands (Ctrl+Shift+P opens the field this way), with `@` to see only headings.

The last row searches inside all files. Headings of other files appear once the editor has read these files, for example for the completion list. The search box in the sidebar has the shortcut Alt+Shift+K. If you gave Ctrl+K to another action, it stays there.

### Search

The search box at the top of the sidebar matches names and file contents. A number next to a row counts the hits inside it; clicking the row opens it with the first hit selected. The filter icon next to the box chooses where to search: projects, modules, shared projects, trash, the outline of the open document and file contents.

### Tables from a spreadsheet

Copy cells in Excel, LibreOffice Calc or Google Sheets and paste them into a Typst file: they become a `#table` with merged cells, line breaks and bold text. Columns of numbers are aligned right. Tables from Word, web pages and mails are pasted as text. Press Ctrl+Z once to get the plain text instead, or paste with Ctrl+Shift+V (Cmd+Shift+V on macOS). In formulas, comments, strings and raw text, and for more than 10,000 cells, the text is pasted as it is.

### Links

Select a word and paste a web link: the word becomes a `#link` with that address. Press Ctrl+Z once to get the plain address instead.

### Selecting several entries

Files, documents and folders in the sidebar can be selected together, also across projects:

- Ctrl+click (Cmd+click on macOS) adds or removes an entry, Shift+click selects a range, Ctrl+Shift+click adds a range.
- Up/Down move between rows, Shift+Up/Down extend the selection, Ctrl+Space toggles a row, Ctrl+A selects every visible entry and Esc clears the selection.
- The menu of a selected row (three dots or right-click) duplicates, copies, moves or trashes the whole selection. Dragging a selected row takes all of them along, Delete moves them to the trash.

### Global modules and trash

- **Global modules** are your own reusable Typst snippets, available in every project. Save the editor text as a global module and insert it at the cursor in any document.
- Deleted documents, files, modules and sources go to the trash first and can be restored from there.
- Trash shows the most recent deletions first. Individual files, documents and modules have their own rows. A deleted folder or project appears as one expandable row: preview the contents, then restore or permanently delete the whole item. Deleting an archived project permanently removes all its files.

## Roles

Every project has one owner. The owner can share the project with other users as **editor** or **reviewer** by entering their username. They need an account on the server first.

| Role | Can do |
|---|---|
| Owner | Everything, including sharing, removing members and deleting the project. |
| Editor | Edit documents and files, accept or discard proposals. |
| Reviewer | Read, comment on lines, @-mention people and propose changes. Cannot change the source directly. |

Downgrading a member from editor to reviewer takes effect immediately, including in open editor sessions.

## Review

- **Comments** are attached to lines. Open the comments sidebar to see discussions across the project. Select a comment to jump to its file and line, reply or resolve it.
- **On the pages**: select text in the preview to copy it or comment on it. Drag, double-click a word, triple-click a paragraph, or hold on a phone. Your selection lights up in the editor at the same time and the other way round, and co-authors see it live. The editor opens the file the text is written in; for text from several files it shows the one that includes them. A click ends the selection, the next one jumps to the source. Click a marked passage to open its discussion; a click anywhere else closes it again, unless you have typed something you have not sent yet.
- **Mentions**: write `@username` in a comment to notify someone.
- **Proposals**: reviewers (and agents in proposal mode) hand in their changes as a proposal. Owners and editors look at the diff and accept or discard it change by change, or accept all changes at once. Nothing changes before a human accepts it.
- **Inbox**: mentions, proposals and review results arrive in your inbox.

**Optional browser notifications.** Turn on Settings > Notifications > Browser notifications for each browser session. The project bell controls which events reach the inbox. Push works over HTTPS (or localhost); on iOS/iPadOS open the editor from the Home Screen. The server generates its VAPID key in SQLite and needs outbound HTTPS to the browser push service (Google, Microsoft, Mozilla or Apple). No document or comment content is sent. Signing out or revoking the session stops delivery.

## Versions

A version is a saved state of the whole project, including its files. Choose **Save version**, enter an optional name in the timeline and press Enter or select the check mark. Select a saved version to compare it with the current project. Hover over a version or focus it with the keyboard for half a second to see how it was saved, who edited the project, changed files and Git commits when available. On touchscreens, tap the info icon for the same details. The ⋯ menu lets you rename, restore or delete a version.

Ctrl+click (Cmd+click on macOS) to select individual versions and Shift+click to extend a range. With exactly two selected, open the three-dot menu on either version and choose **Compare versions** to see what changed from the older to the newer version. To delete the selection, use the same menu or press Delete, then confirm. Esc clears the selection.

- Versions you save yourself are kept until you delete them. Naming an automatic version keeps it too.
- Automatic versions are saved while you edit, but only when something changed since the last version. The project owner can turn them off. The project owner sets the minimum interval between two automatic versions (from *Immediately* to 7 days, default 30 minutes) and how many of them are kept (default 15) under **Version settings** (the slider icon in the version history). The first version of a project is always kept.

Each version stores a full copy of the project's files, so versions count toward the storage of a project.

### Git

The project owner can turn on **Save versions as Git commits** in the version settings. From then on every version, automatic or manual, becomes a commit in a repository on the server, starting with the newest version. Documents appear as `<folder>/<title>.typ` next to the project files. Unnamed versions without changes add no commit; a named version always gets one, so its name shows up in the history.

- Optionally enter a remote repository (`https://` only, not loopback or link-local addresses) with a branch and an access token with push rights, for example a GitHub fine-grained token with *Contents: read and write* on that repository. You can also save a default access token once under Settings → Integrations and override it per project here. **Test** checks that a push to this repository and branch would be accepted, without sending anything; the result and recent pushes are shown at the bottom of the dialog. With **Push after every version** each new commit is pushed; otherwise push a version from its ⋯ menu. Tokens are stored encrypted and never shown again. The push never forces: if the remote branch has other commits, the push fails and the reason is shown.
- The project owner is the author of every commit. Everyone else who changed the project since the previous version is listed as `Co-authored-by`, if they entered a **Git email** under Settings → Integrations (saving or naming a version is no change). Use the address of your GitHub account to have the commits linked to your profile.
- Versions without a commit (from before Git was turned on) can be committed from their ⋯ menu; versions the remote does not have yet can be pushed from there too.
- Deleting or renaming a version does not change commits that already exist.
- Uploading such a ZIP as a new project keeps its Git history and fills in the remote and branch; only the access token has to be entered again. Hooks and the repository config from the ZIP are never used.

## Sources: find papers, read them, quote them

The book icon in the left bar opens **Sources** (on a phone: the menu).

- **The list** shows the entries of all `.bib` files of the project, and PDFs that have no entry yet. The number at an entry counts its highlights and notes. A click unfolds or folds them; a click on one opens the PDF at that place, and the red icon opens the PDF where you left it. A click on an entry without notes opens its PDF, or the entry in the `.bib` file if there is no PDF. **Rename** in the menu changes the title of the entry in its `.bib` file; for a file that Zotero syncs, the editor keeps the new title apart, and an empty one brings Zotero's back. **Remove source** takes the entry out of the `.bib` file together with its PDF and notes; Ctrl+Z in the list or **Undo** in the message brings all of it back, and it stays in the **Trash** of the sidebar until you empty it. The trash marks whether it holds the whole source or only its PDF. The three dots at an entry in the `.bib` editor open the same menu. Point at an entry and choose the quotation mark to cite it at the cursor. The `.bib` files stay the only list of sources.
- **Search and filter**: the search field looks through authors, titles and notes. **Filters** below it narrows the list to entries that are cited or not cited yet, to entries with notes, highlights or a PDF, and to what certain people wrote.
- **Add sources**: the plus at the top opens the paper search. Type a topic, title, DOI, arXiv ID or ISBN, or upload a PDF you already have: choose the field below or drop the file on it. The results come while you type; press Enter for a DOI, arXiv ID or ISBN. The funnel next to the field sorts the results and narrows them by year, author, citations, language, type, words in the title and free PDF. A click on a result shows its abstract, and **Add a source** puts it on top of the list right away, into a `.bib` file, and fetches its free PDF when there is one. With the keyboard, the arrow keys walk through the results and Enter adds the chosen one. The dialog stays open for the next one. The same search is a tab in **Insert citation**.
- **PDFs**: drop a PDF onto a source, or click the icon on its left to upload one or to fetch the free PDF. For a PDF dropped beside the entries, or uploaded in the paper search, the editor asks which source it belongs to; the one with the same DOI or title is already chosen. **New source** at the top looks up the DOI in the PDF and adds an entry; without a DOI the PDF stands alone in the list until you assign it to a source. The PDF opens as a tab next to the text, and the preview stays visible.
- **Highlight, note, quote**: select text in the PDF. **Highlight** marks it pink, **Note** marks it yellow and adds your comment, **Quote** marks it green and adds the quote with citation and page at the last cursor position, for example `"..." @key[p. 4]`; quotes of more than 40 words become a block quote. To cite only the page, for what you put in your own words, choose **Cite page** in the menu of a highlight. If the PDF does not show its page numbers, the number in the new quote is selected so that you can correct it. The message after **Go there** has an **Undo**.
- Everyone in the project sees all highlights and notes, with the name of the author. Only the author can edit a note; the author and the project owner can delete it. Reviewers can highlight and write notes too. A deleted highlight or note of your own comes back with Ctrl+Z or **Undo**. They are kept when you replace a PDF, and go to the trash with it.
- Ctrl+click (Cmd+click on a Mac) on a citation opens its PDF, at the cited page if there is one.

The PDFs belong to the project and count towards the storage of its owner. They are not part of the project ZIP, Git, versions or exports, and copying a project does not copy them. The server searches [OpenAlex](https://openalex.org/) and sends only the search words and filters; a DOI or ISBN goes to the same registries as in **DOI / ISBN**. It downloads a free PDF only when you add a source from the search or ask for it. Scanned pages without text cannot be quoted.

## Add references by DOI, arXiv ID or ISBN

No reference manager needed: open a `.bib` file and use the plus with the small **DOI** in its toolbar, or the **DOI / ISBN** tab when you insert a citation. Paste a DOI, an arXiv ID, an ISBN or a link to doi.org or arXiv, check the entry, and add it.

You can also paste the identifier or its link straight into the text of a `.typ` file. It is pasted as it is, with the offer **Insert as citation** below it. Enter or a click looks it up, adds the entry to the project's `.bib` and puts the citation in place of the pasted text. A source that is already in the project is only cited. Typing on or Esc removes the offer, and nothing is looked up before you accept. Ctrl+Z brings the pasted text back; the entry stays in the `.bib`. In code, formulas, raw text, strings and comments, and while you work on a proposal, there is no offer. An ISBN-10 needs its hyphens or the word ISBN in front, because without them it looks like a phone number.

- Entries already in the file are recognized by DOI, arXiv ID or ISBN, and a taken citation key gets a letter (`lecun2015a`).
- For a preprint with a known journal version, the dialog offers the published version.
- The server asks Crossref, DataCite, Open Library and doi.org (with the registries behind it) and sends only the identifier. Its outgoing connections need direct access to these hosts; an HTTP proxy is not used.
- Open Library lists editors as authors, so check books without a DOI. A `.bib` file linked to Zotero has no lookup button: add the item in Zotero.

## Zotero

[Zotero](https://www.zotero.org/) is a free tool to collect and organize research sources. Typst Editor reads your Zotero libraries through the Zotero Web API, and writes to them only for files you sync both ways. This is not an official Zotero integration.

- **Connect**: create a private key on [zotero.org/settings/keys/new](https://www.zotero.org/settings/keys/new) and paste it under Settings → Integrations. Read access to your library and groups is enough, unless you want two-way sync (below). Your Zotero user ID is detected automatically. The key is stored encrypted and never sent back to the browser; every Zotero request goes through the server. If Zotero rejects the key later, the settings say so.
- **Import a library**: the **+** on a project or folder offers **Import from Zotero**. Pick your own library or a group library, optionally a collection, and a target `.bib` file. The file stays linked and mirrors Zotero: the server syncs it every 5 minutes, and the badge next to the file syncs it right away. The badge turns red when a sync failed or is paused; its tooltip says why. All Zotero actions of the file (sync, replace with Zotero, sync settings, unlink) are in its file menu under **Zotero** and behind the Zotero button in its toolbar.
- **Sync settings**: **Sync settings…** in that menu turns the automatic sync off or on and sets the direction. *Zotero to this file* (default) never overwrites edits made here: they pause the sync until you choose **Replace with Zotero**. *Both ways* writes edits made here back to Zotero (changed fields and new entries; an entry removed here only leaves a linked collection, deleting items is done in Zotero). It needs a key with write access. An edit Zotero has no field for, an entry changed on both sides or a file that does not parse stops the sync with a message instead of losing either side. Only the member who linked a file can change its sync settings.
- **Add single entries**: the **+** with the red Z in the toolbar of a `.bib` file searches Zotero and appends the chosen entry. This works in unlinked `.bib` files and in global `.bib` modules; a linked file gets its entries from Zotero. **Cite from library** (the book icon in the toolbar of a document) has a Zotero tab: an entry that is already in the project is cited directly, any other is added to an unlinked `.bib` of the project. The `.bib` joins the document's `#bibliography(...)` list if needed.
- **Shared projects**: every member connects their own key. A linked file always syncs with the key of the member who linked it, whoever starts the sync, so every editor can sync it; with *Both ways*, every editor's edits reach that member's Zotero library.
- Changes from Zotero go straight into the project files, so the Zotero actions are not available while you work on a proposal.

## Presenting

The play button at the preview starts the presentation: one page at a time, in full screen. Move the mouse to the bottom edge for the bar, or press **?** for all keys.

- **Presenter view** (S) needs a second screen or a projector. This window shows the current and the next slide, your notes, the time of day and a timer; a second window shows the audience only the slide. In Chromium-based browsers the window can go to the other screen by itself after you allow it once. Otherwise drag it there and click the button at its top, or press F. Allow pop-ups for your server if the browser blocks the window.
- **All slides** (O or G) is an overview to jump to a slide.
- **Laser pointer** (L) and **pen** (P): hold L, or press on the slide, to point only that long. U undoes a stroke, E clears the slide. Drawings belong to their slide, stay until you close or reload the tab and never go into the document.
- **Black screen** (B) or white (W): the same key or the next slide ends it.
- **Phone as remote**: scan the code on your phone and sign in with the same account. The phone shows your notes, the next slide and the timer, with large buttons to go on and back. The link itself gives access to nothing: only the account that presents can see and control the presentation, and only while it can read the document.

When the document changes during the talk, the page stays. In the presenter view, Esc ends the talk only when pressed twice. Start again within a minute and slide and timer go on where they stopped.

### Speaker notes

Notes of [Touying](https://typst.app/universe/package/touying) (`#speaker-note[...]`), [Polylux](https://typst.app/universe/package/polylux) and other packages that write notes for pdfpc appear by themselves. Without a package, write this anywhere on the slide:

```typst
#metadata[Greet everyone, then ask the first question.] <note>
```

It is not printed. With these packages, the animation steps of a slide count as one slide.

## Export

- A single document as `.typ`, PDF, SVG or PNG.
- A single document as Word (`.docx`) or LaTeX (`.tex`, or a ZIP with its pictures and `references.bib`), to continue the work in another program. The layout is approximate: fonts, colors and page layout are not carried over. Headings, lists, tables, notes, equations, citations and references stay editable, with the numbers from the PDF.
  - Drawings made with packages such as cetz become pictures. If something could not be exported, a message says what is missing or different in the file. The export also compares its text with the document and tells you when words are missing.
  - Numbers that Word or LaTeX cannot count themselves, for example "Step 1" or a list that counts down, are plain text. A note inside a note follows the text of the outer note. Page numbers in the text and your own citation style (`.csl`, LaTeX only) are not carried over.
  - Compile LaTeX with XeLaTeX or LuaLaTeX, and with Biber when the ZIP contains a `references.bib`. In Word, right-click the table of contents and choose **Update Field** to get its page numbers.
- A whole project as ZIP. With Git turned on, the ZIP contains the project's `.git` (history, remote and branch, never the token), and so does the backup under Settings → Backup and storage.

## Account settings

Under **Settings > Appearance > Language**, choose Deutsch, English, Español, Français, Italiano, Nederlands or Polski. The editor starts in your browser language if supported, otherwise in English. Changes take effect immediately and are remembered in this browser. The spell-check language is a separate account setting that uses your browser's dictionaries. For grammar and commas, install the browser extension [LanguageTool](https://languagetool.org/). It works in the editor; by default it sends the text to the servers of LanguageTool. With the spell check set to **Off** the extension stays off too.

In the settings you can change your password (if you forgot it, your administrator can set a new one, see [Installation](../self-hosting/installation.md#forgotten-passwords)), upload an avatar, manage API keys for agents (see [Agents and MCP](agents-and-mcp.md)) and adjust editor preferences such as the spell-check language.

## Limits

Your administrator sets per-user quotas for documents and storage, see [Configuration](../self-hosting/configuration.md). Independent of those, a document text can be up to 1 MB, a `.bib` file up to 2 MB and any other single file up to 10 MB. Project ZIPs can be up to 100 MB, both compressed and uncompressed. The individual file limits still apply inside the archive.

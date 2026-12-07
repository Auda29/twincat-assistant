# Project documentation and context folders

TwinCAT Assistant 0.2.1 includes Stages 1–3. Add local folders containing
specifications, I/O lists, schematics, configuration files or reference
projects to give the Assistant read-only evidence in the matching project chat.
See the [0.2.1 release notes](releases/native-v0.2.1.md) for release status.

## Set up a project folder

1. Open a chat for the active PLC project. Choose **More actions → Project
   documents…** (**Projekt-Dokumente…**).
2. Click **Add folder…** (**Ordner hinzufügen…**) to open the folder picker,
   or add the solution folder with one click. Save the selection. You can
   add multiple folders and remove them at any time.
3. To skip files or subfolders, expand **Exclude files or folders (optional)**
   (**Dateien / Ordner ausschließen (optional)**). This section starts
   collapsed. Enter one pattern per line, such as `*.bak` or `archive/`.

The selection and exclusions are stored in the project's `project-docs.json`
in the Assistant workspace. Rolling back preserves that file. Folder tools
are available only in the matching project chat across Analysis, Editor and
Debug.

## Read, search and render

| Tool | Result |
| --- | --- |
| `project_docs_list` | Lists allowed files with a folder index and relative path. |
| `project_docs_search` | Finds literal text and returns line, worksheet row or PDF page locations. |
| `project_docs_read` | Reads bounded excerpts from text, supported configuration and source formats, DOCX, XLSX or extractable PDF text. |
| `project_docs_render_page` | Renders one PDF page as a PNG using Windows' built-in `Windows.Data.Pdf`. Use it for graphical schematics and scanned pages with a vision-capable model. |

Search updates a per-project SQLite FTS5 index on demand through Node 24's
`node:sqlite`. It reuses unchanged entries and removes entries for files that
are gone or excluded. The document readers, index and renderer add zero
external dependencies.

File access checks canonical path containment, ancestor directories and
file identity. It blocks traversal, symbolic links, junctions and files with
multiple hard links. Built-in exclusions cover common credential names and
extensions such as `.env`, `*.key` and `*.pfx`, and folders such as `.git`,
`bin` and `obj`. Use trusted local directories and add exclusions for
project-specific secrets. Tool results are untrusted document evidence.
Citations identify the returned file path and exact line, worksheet row or PDF
page. Model requests use the configured provider.

## Attach a file or PDF page

Choose **More actions → Attach file or PDF page…** (**Datei / PDF-Seite
anhängen…**) in the active chat. Pick a supported file. For a PDF, choose a
page and resolution to attach a PNG. The attachment appears in the composer
draft and is sent with the next message. This explicit action works without
configuring a context folder. Supported files are limited to 4 MiB and source
PDFs to 25 MiB. [Chat integration](CHAT_INTEGRATION.md)

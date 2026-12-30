# Contributing

## Workflow

`main` is always deployable: every push to it is tested and published to
GitHub Pages. All changes therefore arrive through pull requests.

1. Branch from `main`: `feat/<topic>`, `fix/<topic>`, `docs/<topic>` or `chore/<topic>`.
2. Commit in small steps using [Conventional Commits](https://www.conventionalcommits.org)
   (`feat(engine): number align rows`, `fix(editor): …`, `test: …`, `docs: …`).
3. Run `npm test` locally.
4. Open a pull request. Describe *what* changed and *why*, and how you verified it.
   CI (`.github/workflows/ci.yml`) must be green before merging.
5. Merge with a merge commit so the history shows which commits belong to which change.

## Ground rules

- **No build step.** The browser runs the files in the repository as they are:
  plain ES modules, plain CSS. Third-party code is vendored under `vendor/`
  with its licence. To change a version, edit `tools/vendor/package.json` and
  run `npm run vendor`; commit the regenerated `vendor/` with it. A font that
  is no package is pinned in `tools/vendor.mjs` (`FONTS`), by the address of
  each file and its SHA-256.
- **The engine is pure Python.** `python/texnotes/` may import only the
  standard library, so it loads under Pyodide without downloading packages and
  can be tested natively. A test enforces this.
- **Engine files are listed in `python/manifest.json`.** The worker downloads
  the engine file by file from that list; `npm run check` fails if it drifts.
- **Relative URLs only.** The site is served from a sub-path on GitHub Pages
  (`/ClientSideLatexNotes/`), so never start a URL with `/`.
- **Every colour is a token.** Components use the custom properties from
  `styles/tokens.css`; a hard-coded colour breaks theming.
- **No sibling selectors in `styles/document.css`.** `+` and `~` make the
  browser re-style the whole note on every edit
  ([why](docs/frontend.md#the-notes-stylesheet)); have the engine set a class.
- **Every option is in the schema.** A new setting is an entry in
  `src/core/settings-schema.js`, with its default and description, and is read
  through the settings store.
- **A lesson asks for what is on the page.** A lesson is a file in `lessons/`,
  listed in `lessons/index.json`. Its goals say what the page should have,
  never which keys to press ([how to write one](docs/lessons.md#writing-a-lesson)).
  `npm test` reads every lesson and solves it with its own answer.
- **Test what you add.** Engine behaviour goes in `tests/python/`, browser-side
  logic that can run without a DOM goes in `tests/js/`, and what only a browser
  can show goes in `tests/e2e/browser.mjs`.

## Tests

```sh
npm run check      # syntax of every JS file, import targets, engine manifest, versions
npm run test:py    # python -m unittest discover -s tests/python
npm run test:js    # node --test (some tests run the Python engine too)

npm run setup:e2e  # once: installs pyodide and playwright-core into tests/e2e/
npm run test:wasm  # the Python tests on Pyodide, the runtime the browser uses
npm run test:e2e   # the app in the installed Chrome or Edge (--headed to watch)
```

CI runs all of them on every pull request; the browser check runs against the
built site, under the path GitHub Pages serves it from.

# About this fork

`khlmnn/quarto-live` is a fork of [r-wasm/quarto-live](https://github.com/r-wasm/quarto-live)
with a few changes needed for LiU course sites, in particular running PyTorch in the
browser via the [`pyodide-pytorch`](https://github.com/mmtftr/pyodide-pytorch) wheel,
which requires **Pyodide 314.0.2**.

Install a release (recommended, so sites only change when you choose):

```bash
quarto add khlmnn/quarto-live@v0.2.0-dev.khlmnn.3
```

This installs into `_extensions/khlmnn/live/`. Pages use `format: live-html` as with
upstream. Pages **must** set the Pyodide engine URL (see change 1):

```yaml
pyodide:
  engine-url: https://cdn.jsdelivr.net/pyodide/v314.0.2/full/
```

Don't also install upstream (`r-wasm/quarto-live`) in the same project.

## Changes to upstream

The fork's changes are the commits in `git log upstream/main..main`. Currently:

1. **Pin `pyodide` to 314.0.2** (`live-runtime/package.json`, `package-lock.json`;
   upstream: `^0.28.1`). The Pyodide worker is compiled against the `pyodide` npm package
   and has to match the Pyodide generation it drives: 314.x changed the loading protocol
   (`pyodide.asm.js` no longer exists), so a worker built against 0.28 fails with
   "Importing a module script failed" when pointed at `engine-url: …/v314.0.2/full/`.
   Not suitable for upstream as is, because upstream's default engine URL (`live.lua`)
   is still 0.28.1, which this build in turn can't load.
2. **Editor buttons react only to Enter and Space** (`live-runtime/src/editor.ts`,
   `renderButton()`). Upstream sets `dom.onkeydown = spec.onclick`, so any key on a focused
   button triggers it, including bare modifiers: after clicking Run Code the button keeps
   focus, so pressing Cmd (e.g. for a shortcut) re-runs the cell, and on Start Over it
   resets the editor. Upstream bug; candidate for an upstream pull request.
3. **Fork documentation** (this file, a notice in `README.md`).
4. **Localisable texts** (`live-runtime/src/labels.ts`, `editor.ts`, `live.lua`,
   `templates/*-exercise.ojs`). Button texts and default captions come from a built-in
   set for the document language (`lang`; English and Swedish), and single texts can be
   overridden in the metadata:

   ```yaml
   live:
     labels:
       caption-python: Python
       run-above: Kör cellerna ovan
   ```

   Keys: `run-code`, `run-above`, `start-over`, `show-hint`, `next-hint`, `show-solution`,
   `caption-python`, `caption-r`, `caption-exercise`, `copy-code`, `copied`. `live.lua`
   passes the language and the overrides in `<script type="live-labels">`. A cell's own
   `caption` option still wins. Candidate for an upstream pull request.
5. **Run All Above** (`editor.ts`, `indicator.ts`, `evaluate-pyodide.ts`,
   `scripts/Python/capture.py`, icon `assets/fast-forward.svg`). A button left of Run Code
   runs, one after another, every editor above the cell that uses the same environment
   (so not exercises with their own), with the code currently in it. It stops at the first
   cell that raises an exception: `capture.py` now reports `error`, and the evaluator
   passes it to `Indicator.finished(failed)`. The button is hidden on the first cell;
   `#| runabove: false` turns it off for a cell. Each run is the usual `input` event with
   `detail: {commit: true, runAbove: true}`, which ipok uses to not save these runs.
   R cells don't report errors yet, so for them it never stops early.
6. **Locking an editor** (`editor.ts`). A `CustomEvent("live-lock", {detail: {locked:
   true}})` on an editor's container makes the editor read-only (CodeMirror's `readOnly`
   and `editable` facets, in a compartment) and disables Run Code, Run All Above and Start
   Over (the latter now has the class `exercise-editor-btn-start-over`); Mod-Enter and
   other commits are ignored while locked. `locked: false` undoes it. Code can still be
   set programmatically. ipok locks the code cell of a solved question.
7. **Copy button** (`editor.ts`, `labels.ts`, `css/live-runtime.css`). Editors get the
   copy button of Quarto's static code blocks: Quarto's classes (`code-copy-outer-scaffold`
   on the editor body, `code-copy-button`), so it shows on hover and looks the same, and
   Quarto's feedback (check icon, tooltip). Quarto's OJS runtime adds `btn btn-quarto` to
   every button in OJS output, so the CSS resets Bootstrap's button variables on it, or it
   would be a large dark button. It copies the editor's current code with
   `navigator.clipboard`, falling back to Quarto's `ClipboardJS`; the click is kept from
   Quarto's own ClipboardJS handler, which expects a static block. `#| copybutton: false`
   turns it off for a cell. New label keys `copy-code`, `copied`.
8. **Resource directories skip local leftovers** (`live.lua`, `tree()`). A directory
   listed under `resources:` no longer contributes hidden files (`.DS_Store`, …) or
   `__pycache__/` directories. Upstream lists every file in it, so after a Python
   package in the project has been imported locally, its `__pycache__/*.pyc` ends up in
   the page's resource list; Quarto doesn't publish it, and the page gets a 404 for it.
   An explicitly listed file is still included whatever its name. Candidate for an
   upstream pull request.
9. **Static code highlighted like the editors** (`highlighter.ts`, `live-runtime.ts`,
   `live.lua`, `_schema.yml`). With `live: highlight-static: true`, the runtime
   re-highlights Pandoc's static Python and R blocks (`pre.sourceCode.python > code`)
   with the editors' Lezer highlighter and `tok-*` classes, which the stylesheet already
   colours in static code. So static code and editors split code into the same tokens
   and look the same. Pandoc's line spans (`<span id="cb1-1"><a …></a>`) are kept, only
   the tokens inside them are replaced; a block with any other structure (e.g. code
   annotations) is left as it is. `live.lua` passes the option as an empty
   `<script type="live-highlight-static">`. Off by default, so upstream behaviour is
   unchanged. Candidate for an upstream pull request.
10. **Python highlighted like Pandoc** (`pandoc-python.ts`, `highlighter.ts`, `editor.ts`,
    `css/live-runtime.css`, `live.lua`, `_schema.yml`). With
    `live: pandoc-highlighting: true`, Python in editors, in read-only echoed code and (with
    `highlight-static`) in static blocks gets Pandoc's token classes (`kw`, `bu`, `st`, …)
    instead of the `tok-*` ones, so it looks exactly like Pandoc's static code under the
    document's `highlight-style`. Pandoc (skylighting) classifies Python largely by the
    token's text: `pandoc-python.ts` refines Lezer's tags with skylighting's lists
    (built-ins, exceptions, special variables and methods, keyword groups) and its other
    rules (docstrings, decorators, f-string replacements, regular expressions in raw
    strings). Tested character by character against Pandoc on all Python in a course
    site (about 290 snippets): identical. In editors the classes are mark decorations
    (a ViewPlugin); an empty `syntaxHighlighting()` keeps CodeMirror's default style away.
    Quarto exports only the colours of a highlight style as variables, not its text
    colour, bold or italics, so the runtime reads the styles of static code off a hidden
    probe (`code span.kw` etc.) and sets them as editor rules (`adoptPandocStyles()`, in
    `<style id="live-pandoc-styles">`); the stylesheet's rules with the colour variables
    are only the fallback. The styles are read once, so a switch between light and dark
    mode does not reach editors. R is unchanged. Off by default.
11. **Tab indents, Python with four spaces** (`editor.ts`). Python editors use an indent
    unit and tab size of 4 (upstream: 2), so code typed in an editor, including
    CodeMirror's automatic indentation, is indented like PEP 8 and the examples on the
    page, and can be pasted back and forth. Tab inserts spaces up to the next multiple of
    the indent unit, or indents the selected lines; Shift-Tab dedents (upstream: Tab moves
    focus out of the editor). To leave an editor with the keyboard, press Escape, then
    Tab (CodeMirror's escape hatch; if the completion popup is open, the first Escape
    closes it). R editors keep an indent of 2 but get the same Tab keys.
12. **Release builds**: rebuilt `_extensions/live/resources/` and the fork's version in
    `_extensions/live/_extension.yml` (`0.2.0-dev.khlmnn.N`).

The base is upstream `main` at `12fb30a` (2026-06-08, two commits after `v0.2.0`).
Dependencies come from upstream's `package-lock.json`, changed only for `pyodide`.

## Building

Upstream commits the built files, and so does this fork. After changing anything in
`live-runtime/`:

```bash
cd live-runtime
npm ci
npm run build      # writes ../_extensions/live/resources/
```

Sanity checks on the build output:

```bash
grep -c "pyodide.asm.js" _extensions/live/resources/pyodide-worker.js   # 0 (change 1)
grep -c "onkeydown=e.onclick" _extensions/live/resources/live-runtime.js   # 0 (change 2)
grep -c "exercise-editor-btn-run-above" _extensions/live/resources/live-runtime.js   # >0 (change 5)
grep -c "live-lock" _extensions/live/resources/live-runtime.js   # >0 (change 6)
grep -c "exercise-editor-btn-copy" _extensions/live/resources/live-runtime.js   # >0 (change 7)
grep -c "live-highlight-static" _extensions/live/resources/live-runtime.js   # >0 (change 9)
grep -c "live-pandoc-highlighting" _extensions/live/resources/live-runtime.js   # >0 (change 10)
grep -c "tabSize.of(4)" _extensions/live/resources/live-runtime.js   # >0 (change 11)
```

## Releasing

1. Build (above) and commit the changed `_extensions/live/resources/`.
2. Bump `version` in `_extensions/live/_extension.yml` (`0.2.0-dev.khlmnn.N`; change the
   `0.2.0-dev` part when the upstream base moves to a new release).
3. Tag `v<version>` and push the tag.
4. In each site: `quarto update extension khlmnn/quarto-live@v<version>`, commit.

## Following upstream

```bash
git fetch upstream
git merge upstream/main          # merge, don't rebase: main is published
```

Resolve conflicts in the changed files (for `package-lock.json`: take upstream's, then
`npm install --save-exact pyodide@314.0.2` in `live-runtime/`). Drop a change once
upstream contains it (change 2: upstream `renderButton()` no longer uses `onclick` as
`onkeydown`); change 1 can go once upstream moves to Pyodide 314.x itself. Then build,
run the checks below, and release.

## What to check after merging upstream

Course sites using the [`ipok` extension](https://github.com/khlmnn/quarto-ipok) depend
on undocumented quarto-live internals for saving code exercises; they are listed as
D1–D9 in its README ("What ipok relies on in quarto-live").

1. **Build sanity checks** (above).
2. **Read the upstream diff** of `_extensions/live/live.lua`, `templates/pyodide-*.ojs`,
   `live-runtime/src/editor.ts` and `live-runtime/src/evaluate-pyodide.ts` for anything
   touching D1–D7. Check whether `@codemirror/view` changed version in the lockfile (D7).
3. **Render** a site (e.g. [`liu-nlp/ete335-test`](https://github.com/liu-nlp/ete335-test))
   with the new build: no errors.
4. **PyTorch:** in ete335-test, run the cell in `spike-torch.qmd` (expect the torch
   version, a gradient and a matmul result), then all cells of
   `introduction-to-pytorch.qmd` top to bottom (no errors).
5. **Code exercises** in ete335-test's `code-test.qmd` (deployed site, signed in):
   - Run unchanged → saved with `code: null`; edit and run → code saved (D1–D4).
   - Output saved for stdout, stderr, error (`py-3`), expression value (`py-4`) and plot
     (`py-5`) (D5).
   - Reload → edited code back in the editor (D7); saved output shown before Pyodide has
     loaded, looking like a live run, and still there after it has loaded (D5, D6).
   - Run after reload → restored output replaced by real output, no duplicate.
   - Start Over → output cleared, saved as `code: null` without output (D2).
   - Focus Run Code (click it), then hold Cmd, press Shift, Cmd-C, a letter: nothing runs;
     Enter on the focused button still runs (change 2).
   - Run All Above on the last cell (after reload, signed in): the cells above run in
     order, their restored output is replaced, and nothing new is saved (change 5).
   - No `[ipok]` warnings in the console.
6. **Plain exercises** in ete335-test's `progress-test.qmd`: save, reload, data shown.
7. **Question code cells** in ete335's section 1.2 (`kapitel/1-korpusen/1-2-strangar`):
   - The cell sees nothing from the cells above, and a name defined in one run is gone in
     the next (D10); it has no Run All Above button.
   - Signed in: Run saves code and output in the question's record; reload restores them.
   - A right answer locks the cell: read-only, Run Code and Start Over disabled, Cmd-Enter
     does nothing; still locked after reload (D11, change 6).

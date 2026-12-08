import type { WebR, RFunction } from 'webr';
import type { PyodideAPI } from 'pyodide';
import type { EvaluateOptions } from './evaluate';
import { Indicator } from './indicator';
import { getLabels } from './labels';
import { basicSetup } from 'codemirror';
import { tagHighlighterTok, pandocHighlighting } from './highlighter';
import { pandocPythonHighlighting } from './pandoc-python';
import { EditorView, ViewUpdate, keymap, Command } from '@codemirror/view';
import { EditorState, EditorSelection, Compartment, Prec, Extension, countColumn } from '@codemirror/state';
import { syntaxHighlighting, indentUnit, getIndentUnit } from "@codemirror/language";
import { indentMore, indentLess } from '@codemirror/commands';
import { autocompletion, CompletionContext } from '@codemirror/autocomplete';
import { python } from "@codemirror/lang-python";
import { r } from "codemirror-lang-r";

// Tab inserts spaces up to the next multiple of the indent unit (the selected
// lines are indented instead if there is a selection), so code typed in an
// editor is indented like the examples. Shift-Tab dedents. To move focus out
// of the editor with the keyboard, press Escape and then Tab (CodeMirror).
const insertSoftTab: Command = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  if (state.selection.ranges.some((r) => !r.empty)) {
    return indentMore({ state, dispatch });
  }
  const unit = getIndentUnit(state);
  dispatch(state.update(state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head);
    const column = countColumn(line.text.slice(0, range.head - line.from), state.tabSize);
    const n = unit - (column % unit);
    return {
      changes: { from: range.head, insert: ' '.repeat(n) },
      range: EditorSelection.cursor(range.head + n),
    };
  }), { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

export type EditorValue = {
  code: string | null;
  options: ExerciseOptions;
  indicator?: Indicator;
}
export type OJSEditorElement = HTMLElement & { value?: EditorValue };

type ExerciseOptions = EvaluateOptions & {
  autorun: boolean;
  canvas: boolean;
  caption: string;
  completion: boolean;
  copybutton: boolean;
  id: string,
  persist: boolean;
  runbutton: boolean;
  runabove: boolean;
  startover: boolean;
  'min-lines': number | undefined;
  'max-lines': number | undefined;
}

type ExerciseButtonSpec = {
  text: string;
  icon: string;
  className: string;
  onclick?: ((ev: Event) => any);
}

type ExerciseCompletionMethods = {
  assignLineBuffer: RFunction;
  assignToken: RFunction;
  assignStart: RFunction;
  assignEnd: RFunction;
  completeToken: RFunction;
  retrieveCompletions: RFunction;
};

type ExerciseButton = HTMLButtonElement | HTMLAnchorElement;

const icons = {
  'arrow-repeat': require('./assets/arrow-repeat.svg') as string,
  'exclamation-circle': require('./assets/exclamation-circle.svg') as string,
  'fast-forward': require('./assets/fast-forward.svg') as string,
  lightbulb: require('./assets/lightbulb.svg') as string,
  play: require('./assets/play.svg') as string,
}

// TODO: This should be made optional, or perhaps a less heavy handed approach.
function hideEmptyPanels() {
  // Look for tabset panels and hide any with no content
  const panels = document.querySelectorAll('.tab-content > .tab-pane');
  Array.from(panels).forEach((panel) => {
    if (panel.innerHTML.trim() == '') {
      panel.classList.add("d-none");
      const nav = document.querySelector(`.nav-item > a[data-bs-target="#${panel.id}"]`);
      nav?.parentElement?.classList.add("d-none");
    }
  });

  // Is this the only tabset panel left? If so, drop the entire tabset container
  const tabContents = document.querySelectorAll('.tab-content');
  Array.from(tabContents).forEach((tabContent) => {
    const numVisible = Array.from(tabContent.children)
      .reduce((acc, panel) => {
        return panel.classList.contains("d-none") ? acc : acc + 1;
      }, 0);
    if (numVisible == 1) {
      const visible = tabContent.querySelector('.tab-pane:not(.d-none)');
      const tabset = tabContent.parentElement;
      tabset.appendChild(visible);
      tabset.querySelector('.nav.nav-tabs').remove();
      tabContent.remove();
    }
  });
}

// All editors on the page, for "Run All Above"
const editorRegistry: ExerciseEditor[] = [];

abstract class ExerciseEditor {
  abstract defaultCaption: string;
  storageKey: string;
  initialCode: string;
  state: EditorState;
  view: EditorView;
  container: OJSEditorElement;
  options: ExerciseOptions;
  indicator: Indicator;
  completionMethods: Promise<ExerciseCompletionMethods>;
  runWaiters: ((ok: boolean) => void)[] = [];
  runningAbove: boolean = false;
  // A locked editor is read-only and cannot be run or reset (see setLocked)
  locked: boolean = false;
  lockCompartment = new Compartment();

  abstract languageExtensions(): Extension[];

  constructor(code: string, options: ExerciseOptions) {
    if (typeof code !== "string") {
      throw new Error("Can't create editor, `code` must be a string.");
    }

    this.container = document.createElement("div");
    this.initialCode = code;

    // Default editor options
    this.options = Object.assign({
      autorun: false,
      canvas: true,
      completion: true,
      copybutton: true,
      runbutton: true,
      runabove: true,
      startover: true,
      persist: false,
    }, options);

    this.storageKey = `editor-${window.location.href}#${this.options.id}`;
    editorRegistry.push(this);

    const extensions = [
      basicSetup,
      this.languageExtensions(),
      EditorView.updateListener.of((update) => this.onViewUpdate(update)),
      this.lockCompartment.of(this.lockExtensions(false)),
      keymap.of([{ key: 'Tab', run: insertSoftTab, shift: indentLess }]),
    ];

    // Load previous edits to editor from browser storage
    if (this.options.persist) {
      const storedCode = window.localStorage.getItem(this.storageKey);
      if (storedCode) {
        code = storedCode;
      }
    }

    this.state = EditorState.create({
      doc: code,
      extensions,
    });

    this.view = new EditorView({
      state: this.state,
    });

    const dom = this.render();

    // Set editor height restrictions
    const minLines = String(options['min-lines'] || 0);
    const maxLines = String(options['max-lines']) || "infinity";
    dom.style.setProperty('--exercise-min-lines', minLines);
    dom.style.setProperty('--exercise-max-lines', maxLines);

    this.container.oninput = (ev: CustomEvent) => this.onInput(ev);
    // Other scripts (e.g. ipok, for a solved question) lock the editor with
    // CustomEvent("live-lock", {detail: {locked: true}}) on the container.
    this.container.addEventListener('live-lock', (ev: Event) => {
      this.setLocked(!!(ev as CustomEvent).detail?.locked);
    });
    this.container.appendChild(dom);
    this.container.value = {
      code: this.options.autorun ? code : null,
      options: this.options,
    };

    // Evaluation indicators
    this.container.value.indicator = this.indicator = new Indicator({
      runningCallback: () => {
        Array.from(
          this.container.getElementsByClassName('exercise-editor-eval-indicator')
        ).forEach((el) => el.classList.remove('d-none'));
      },
      finishedCallback: () => {
        Array.from(
          this.container.getElementsByClassName('exercise-editor-eval-indicator')
        ).forEach((el) => el.classList.add('d-none'));
        const ok = !this.indicator.failed;
        this.runWaiters.splice(0).forEach((resolve) => resolve(ok));
      },
      busyCallback: () => {
        Array.from(this.container.querySelectorAll(
          '.exercise-editor-btn-run-code, .exercise-editor-btn-run-above'
        )).forEach((el) => el.classList.add('disabled'));
      },
      idleCallback: () => {
        if (!this.locked) Array.from(this.container.querySelectorAll(
          '.exercise-editor-btn-run-code, .exercise-editor-btn-run-above'
        )).forEach((el) => el.classList.remove('disabled'));
        // Only offer "Run All Above" when there is a cell above to run
        const hasAbove = this.cellsAbove().length > 0;
        Array.from(
          this.container.getElementsByClassName('exercise-editor-btn-run-above')
        ).forEach((el) => el.classList.toggle('d-none', !hasAbove));
      }
    });
  }

  lockExtensions(locked: boolean): Extension[] {
    return [EditorState.readOnly.of(locked), EditorView.editable.of(!locked)];
  }

  // Lock or unlock the editor: read-only, and Run Code, Run All Above, Start
  // Over and Mod-Enter do nothing. Code can still be set programmatically.
  setLocked(locked: boolean) {
    if (locked === this.locked) return;
    this.locked = locked;
    this.view.dispatch({ effects: this.lockCompartment.reconfigure(this.lockExtensions(locked)) });
    Array.from(this.container.querySelectorAll(
      '.exercise-editor-btn-run-code, .exercise-editor-btn-run-above, .exercise-editor-btn-start-over'
    )).forEach((el) => {
      el.classList.toggle('disabled', locked);
      el.setAttribute('aria-disabled', String(locked));
    });
    this.container.querySelector('.exercise-editor')?.classList.toggle('exercise-editor-locked', locked);
  }

  onInput(ev: CustomEvent) {
    // A locked editor is not run (programmatic edits are not commits)
    if (this.locked && ev.detail.commit) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }

    // When using run button, prevent firing of reactive ojs updates until `manual: true`.
    if (this.options.runbutton && !ev.detail.commit) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }

    // Update reactive value for code contents
    this.container.value.code = this.view.state.doc.toString();
    if ('code' in ev.detail) {
      this.container.value.code = ev.detail.code;
    }

    // Store latest updates to editor content to local browser storage
    if (this.options.persist) {
      window.localStorage.setItem(this.storageKey, this.container.value.code);
    }
  }

  // Editors above this one, in page order, that run in the same environment
  cellsAbove(): ExerciseEditor[] {
    const envir = this.options.envir ?? "global";
    return editorRegistry
      .filter((editor) => {
        if (editor === this || !editor.container.isConnected) return false;
        if ((editor.options.envir ?? "global") !== envir) return false;
        if (editor.options.eval === false) return false;
        // Exercises with blanks are not evaluated, so they would never finish
        if (editor.options.exercise && /_{6}_*/.test(editor.view.state.doc.toString())) {
          return false;
        }
        return !!(editor.container.compareDocumentPosition(this.container) &
          Node.DOCUMENT_POSITION_FOLLOWING);
      })
      .sort((a, b) =>
        a.container.compareDocumentPosition(b.container) & Node.DOCUMENT_POSITION_FOLLOWING
          ? -1 : 1
      );
  }

  // Run the code in the editor; resolves when it has run, with false if it
  // raised an error. `runAbove` in the event marks runs started by "Run All
  // Above" (ipok, for example, does not save them).
  runAndWait(): Promise<boolean> {
    return new Promise((resolve) => {
      this.runWaiters.push(resolve);
      this.container.dispatchEvent(new CustomEvent('input', {
        detail: { commit: true, runAbove: true }
      }));
    });
  }

  // Run the cells above one after another, stopping at the first error
  async runAbove() {
    if (this.runningAbove) return;
    this.runningAbove = true;
    try {
      for (const editor of this.cellsAbove()) {
        const ok = await editor.runAndWait();
        if (!ok) {
          editor.container.scrollIntoView({ behavior: 'smooth', block: 'center' });
          break;
        }
      }
    } finally {
      this.runningAbove = false;
    }
  }

  onViewUpdate(update: ViewUpdate) {
    if (!update.docChanged) return;
    this.container.dispatchEvent(
      new CustomEvent('input', { detail: { commit: false } })
    );
  }

  renderButton(spec: ExerciseButtonSpec) {
    // TODO: Fix: we use <a> because Quarto adds its own styling to <button>
    const dom = document.createElement("a");
    const label = document.createElement("span");
    dom.className = `d-flex align-items-center gap-1 btn btn-exercise-editor ${spec.className} text-nowrap`;
    dom.setAttribute("role", "button");
    dom.setAttribute("tabindex", "0");
    dom.setAttribute("aria-label", spec.text);
    label.className = "btn-label-exercise-editor";
    label.innerText = spec.text;
    dom.innerHTML = icons[spec.icon];
    dom.appendChild(label);
    dom.onclick = spec.onclick || null;
    // Activate on Enter or Space only, like a native <button>. Using the click
    // handler for every keydown meant any key on a focused button, even a bare
    // modifier such as Cmd, re-ran the cell or reset the editor.
    dom.onkeydown = (ev: KeyboardEvent) => {
      if (!spec.onclick || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      spec.onclick.call(dom, ev);
    };
    return dom;
  }

  // Copy the code in the editor to the clipboard, like Quarto's copy button
  renderCopyButton() {
    const labels = getLabels();
    const button = document.createElement("button");
    button.className = "code-copy-button exercise-editor-btn-copy";
    button.title = labels['copy-code'];
    button.setAttribute("aria-label", labels['copy-code']);
    button.innerHTML = '<i class="bi"></i>';
    button.onclick = async (ev: MouseEvent) => {
      // Quarto's ClipboardJS handler for .code-copy-button listens on the
      // body and expects a static code block, so keep the click from it
      ev.stopPropagation();
      const code = this.view.state.doc.toString();
      try {
        await navigator.clipboard.writeText(code);
      } catch (err) {
        // navigator.clipboard needs a secure context; Quarto ships ClipboardJS
        const clipboardJS = (window as any).ClipboardJS;
        if (!clipboardJS) {
          console.warn('Could not copy code:', err);
          return;
        }
        clipboardJS.copy(code);
      }
      this.flashCopied(button);
    };
    return button;
  }

  // Feedback as in Quarto's onCopySuccess: check icon and tooltip for 1 s
  flashCopied(button: HTMLButtonElement) {
    const labels = getLabels();
    button.blur();
    button.classList.add('code-copy-button-checked');
    button.title = labels['copied'];
    const bootstrap = (window as any).bootstrap;
    let tooltip: any;
    if (bootstrap?.Tooltip) {
      button.setAttribute("data-bs-placement", "left");
      button.setAttribute("data-bs-title", labels['copied']);
      tooltip = new bootstrap.Tooltip(button, {
        trigger: "manual",
        customClass: "code-copy-button-tooltip",
        offset: [0, -8],
      });
      tooltip.show();
    }
    setTimeout(() => {
      if (tooltip) {
        tooltip.dispose();
        button.removeAttribute("data-bs-title");
        button.removeAttribute("data-bs-placement");
      }
      button.title = labels['copy-code'];
      button.classList.remove('code-copy-button-checked');
    }, 1000);
  }

  renderButtonGroup(buttons: ExerciseButton[]) {
    const group = document.createElement("div");
    group.className = "btn-group btn-group-exercise-editor btn-group-sm";
    buttons.forEach((spec) => group.appendChild(spec));
    return group;
  }

  renderSpinner() {
    const dom = document.createElement("div");
    dom.className = "exercise-editor-eval-indicator spinner-grow spinner-grow-sm";
    dom.setAttribute("role", "status");
    return dom;
  }

  renderHintButton(hints: NodeListOf<Element>, initial: ExerciseButton | undefined) {
    const labels = getLabels();
    // Reduce over the hints, replacing each in a chain of click handlers
    return Array.from(hints).reduceRight<ExerciseButton | null>(
      (current, hint, idx, arr) => {
        return this.renderButton({
          text: idx === 0 ? labels['show-hint'] : labels['next-hint'],
          icon: "lightbulb",
          className: "btn-outline-dark btn-sm",
          onclick: function () {
            if (idx > 0) arr[idx - 1].classList.add("d-none");
            hint.classList.remove("d-none");
            if (current) {
              this.replaceWith(current);
            } else {
              this.remove();
            }
          }
        }
        );
      }, initial);
  }

  renderSolutionButton(solutions: NodeListOf<Element>, hide: NodeListOf<Element>) {
    // Reveal all solution elements at once, optionally hiding other elements
    return this.renderButton({
      text: getLabels()['show-solution'],
      icon: "exclamation-circle",
      className: "btn-exercise-solution btn-outline-dark btn-sm",
      onclick: function () {
        if (hide) hide.forEach((elem) => elem.classList.add('d-none'));
        Array.from(solutions).forEach((solution) => {
          solution.classList.remove("d-none");
        });
        this.remove();
      }
    });
  }

  renderHintsTabset(hints: NodeListOf<Element>, solutions: NodeListOf<Element>): null {
    // Return nothing but with a side effect:
    //   Add reveal buttons to the top of applicable tabset panes
    const hintPanels = new Set<Element>();
    hints.forEach((hint) => {
      const parent = hint.parentElement;
      if (parent.id.includes("tabset-")) {
        hintPanels.add(parent);
      }
    });

    const solutionPanels = new Set<Element>();
    solutions.forEach((solution) => {
      const parent = solution.parentElement;
      if (parent.id.includes("tabset-")) {
        solutionPanels.add(parent);
      }
    });

    hintPanels.forEach((panel) => {
      const header = document.createElement('div');
      header.className = "d-flex justify-content-between exercise-tab-pane-header";
      const innerHints = panel.querySelectorAll(
        `.exercise-hint[data-exercise="${this.options.exercise}"]`
      );
      header.appendChild(this.renderHintButton(innerHints, null));
      panel.prepend(header);
    })

    solutionPanels.forEach((panel) => {
      const header = document.createElement('div');
      header.className = "d-flex justify-content-between exercise-tab-pane-header";
      const innerSolutions = panel.querySelectorAll(
        `.exercise-solution[data-exercise="${this.options.exercise}"]`
      );
      header.appendChild(this.renderSolutionButton(innerSolutions, null));
      panel.prepend(header);
    })
    return null;
  }

  renderHints(): ExerciseButton | null {
    const hints = document.querySelectorAll(
      `.d-none.exercise-hint[data-exercise="${this.options.exercise}"]`
    );
    const solutions = document.querySelectorAll(
      `.d-none.exercise-solution[data-exercise="${this.options.exercise}"]`
    );

    const inTabPane = Array.from(hints).some((hint) =>
      hint.parentElement.id.includes('tabset-')
    ) || Array.from(solutions).some((sol) =>
      sol.parentElement.id.includes('tabset-')
    );

    let elem = null;
    if (inTabPane) {
      // Reveal hints and solutions contained in the associated tab-panels
      this.renderHintsTabset(hints, solutions);
    } else {
      // Reveal hints and solution in order of appearance in DOM
      // If there is a solution, terminate with a solution button
      let initial: ExerciseButton | undefined;
      if (solutions.length > 0) {
        initial = this.renderSolutionButton(solutions, hints);
      }
      elem = this.renderHintButton(hints, initial);
    }

    // Check for empty tabset panels and hide them
    // This can happen if we have set e.g. `show-solutions: false`
    hideEmptyPanels();
    return elem;
  }

  render() {
    const labels = getLabels();
    const card = document.createElement("div");
    const header = document.createElement("div");
    const body = document.createElement("div");
    card.className = "card exercise-editor my-3";
    header.className = "card-header exercise-editor-header d-flex justify-content-between";
    body.className = "card-body exercise-editor-body p-0";

    const left = document.createElement("div");
    left.className = "d-flex align-items-center gap-3";
    const label = document.createElement("div");
    if ("caption" in this.options) {
      label.innerHTML = this.options.caption;
    } else {
      label.textContent = this.options.exercise ? labels['caption-exercise'] : this.defaultCaption;
    }
    left.appendChild(label);

    const leftButtons: ExerciseButton[] = [];
    if (this.options.startover) {
      leftButtons.push(this.renderButton({
        text: labels['start-over'],
        icon: "arrow-repeat",
        className: "btn-outline-dark exercise-editor-btn-start-over",
        onclick: () => {
          if (this.locked) return;
          // Reset code block contents to initial value
          this.view.dispatch({
            changes: {
              from: 0,
              to: this.view.state.doc.length,
              insert: this.initialCode,
            }
          });

          // Reset output if code is run manually
          if (this.options.runbutton) {
            const code = this.options.autorun ? this.initialCode : null;
            this.container.dispatchEvent(new CustomEvent('input', {
              detail: { code, commit: true }
            }));
          }
        }
      }));
    }

    const hintsButton = this.renderHints();
    if (hintsButton) leftButtons.push(hintsButton);

    if (leftButtons.length > 0) {
      left.appendChild(this.renderButtonGroup(leftButtons));
    }
    header.appendChild(left);

    let right = document.createElement("div");
    right.className = "d-flex align-items-center gap-3";

    const rightButtons: ExerciseButton[] = [];
    if (this.options.runbutton && this.options.runabove) {
      rightButtons.push(this.renderButton({
        text: labels['run-above'],
        icon: "fast-forward",
        className: "btn-outline-dark disabled d-none exercise-editor-btn-run-above",
        onclick: () => { if (!this.locked) this.runAbove(); },
      }));
    }
    if (this.options.runbutton) {
      rightButtons.push(this.renderButton({
        text: labels['run-code'],
        icon: "play",
        className: "btn-primary disabled exercise-editor-btn-run-code",
        onclick: () => {
          this.container.dispatchEvent(new CustomEvent('input', {
            detail: { commit: true }
          }));
        }
      }));
    }

    right.appendChild(this.renderSpinner());

    if (rightButtons.length > 0) {
      right.appendChild(this.renderButtonGroup(rightButtons));
    }

    header.appendChild(right);
    card.appendChild(header);

    body.appendChild(this.view.dom);
    if (this.options.copybutton) {
      // Quarto's own classes, so that the button looks and behaves like the
      // copy button of static code blocks (shown on hover)
      body.classList.add("code-copy-outer-scaffold");
      body.appendChild(this.renderCopyButton());
    }
    card.appendChild(body);
    return card;
  }
}

export class WebRExerciseEditor extends ExerciseEditor {
  webRPromise: Promise<WebR>;
  defaultCaption: string;
  constructor(webRPromise: Promise<WebR>, code: string, options: ExerciseOptions) {
    super(code, options);
    this.webRPromise = webRPromise;
    this.completionMethods = this.setupCompletion();
  }

  languageExtensions(): Extension[] {
    const language = new Compartment();
    const tabSize = new Compartment();

    return [
      syntaxHighlighting(tagHighlighterTok),
      autocompletion({ override: [(...args) => this.doCompletion(...args)] }),
      language.of(r()),
      tabSize.of(EditorState.tabSize.of(2)),
      Prec.high(
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              this.container.dispatchEvent(new CustomEvent('input', {
                detail: { commit: true }
              }));
              return true;
            },
          },
          {
            key: 'Mod-Shift-m',
            run: () => {
              this.view.dispatch({
                changes: {
                  from: 0,
                  to: this.view.state.doc.length,
                  insert: this.view.state.doc.toString().trimEnd() + " |> ",
                }
              });
              return true;
            },
          },
        ]
        )),
    ];
  }

  render() {
    this.defaultCaption = getLabels()['caption-r'];
    return super.render();
  }

  async setupCompletion(): Promise<ExerciseCompletionMethods> {
    const webR = await this.webRPromise;
    await webR.evalRVoid('rc.settings(func=TRUE, fuzzy=TRUE)');
    return {
      assignLineBuffer: await webR.evalR('utils:::.assignLinebuffer') as RFunction,
      assignToken: await webR.evalR('utils:::.assignToken') as RFunction,
      assignStart: await webR.evalR('utils:::.assignStart') as RFunction,
      assignEnd: await webR.evalR('utils:::.assignEnd') as RFunction,
      completeToken: await webR.evalR('utils:::.completeToken') as RFunction,
      retrieveCompletions: await webR.evalR('utils:::.retrieveCompletions') as RFunction,
    };
  }

  async doCompletion(context: CompletionContext) {
    if (!this.options.completion) return null;

    const completionMethods = await this.completionMethods;
    const line = context.state.doc.lineAt(context.state.selection.main.head).text;
    const { from, to, text } = context.matchBefore(/[a-zA-Z0-9_.:]*/) ?? { from: 0, to: 0, text: '' };
    if (from === to && !context.explicit) {
      return null;
    }
    await completionMethods.assignLineBuffer(line.replace(/\)+$/, ""));
    await completionMethods.assignToken(text);
    await completionMethods.assignStart(from + 1);
    await completionMethods.assignEnd(to + 1);
    await completionMethods.completeToken();
    const compl = await completionMethods.retrieveCompletions() as { values: string[] };
    const options = compl.values.map((val) => {
      if (!val) {
        throw new Error('Missing values in completion result.');
      }
      return { label: val, boost: val.endsWith("=") ? 10 : 0 };
    });

    return { from, options };
  }
}

export class PyodideExerciseEditor extends ExerciseEditor {
  pyodidePromise: Promise<PyodideAPI>;
  defaultCaption: string;
  constructor(pyodidePromise: Promise<PyodideAPI>, code: string, options: ExerciseOptions) {
    super(code, options);
    this.pyodidePromise = pyodidePromise;
  }

  render() {
    this.defaultCaption = getLabels()['caption-python'];
    return super.render();
  }

  languageExtensions() {
    const language = new Compartment();
    const tabSize = new Compartment();

    const extensions = [
      pandocHighlighting() ? pandocPythonHighlighting() : syntaxHighlighting(tagHighlighterTok),
      language.of(python()),
      tabSize.of(EditorState.tabSize.of(4)),
      indentUnit.of('    '),
      Prec.high(
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              this.container.dispatchEvent(new CustomEvent('input', {
                detail: { commit: true }
              }));
              return true;
            },
          },
        ]
      )),
    ];

    // Explicitly disable autocompletion if requested
    if (!this.options.completion) {
      extensions.push(
        autocompletion({ override: [(...args) => null] })
      );
    }

    return extensions;
  }
}

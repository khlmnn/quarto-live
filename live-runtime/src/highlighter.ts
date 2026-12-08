import { parser as r } from "lezer-r"
import { parser as python } from "@lezer/python"
import { highlightCode, highlightTree, tagHighlighter, tags } from "@lezer/highlight"
import { pandocPythonTokens, type Token } from "./pandoc-python"

export const tagHighlighterTok = tagHighlighter([
  { tag: tags.keyword, class: "tok-keyword" },
  { tag: tags.operator, class: "tok-operator" },
  { tag: tags.definitionOperator, class: "tok-definitionOperator" },
  { tag: tags.compareOperator, class: "tok-compareOperator" },
  { tag: tags.attributeName, class: "tok-attributeName" },
  { tag: tags.controlKeyword, class: "tok-controlKeyword" },
  { tag: tags.comment, class: "tok-comment" },
  { tag: tags.string, class: "tok-string" },
  { tag: tags.regexp, class: "tok-string2" },
  { tag: tags.variableName, class: "tok-variableName" },
  { tag: tags.bool, class: "tok-bool" },
  { tag: tags.separator, class: "tok-separator" },
  { tag: tags.literal, class: "tok-literal" },
  { tag: [tags.number, tags.integer], class: "tok-number" },
  { tag: tags.function(tags.variableName), class: "tok-function-variableName" },
  { tag: tags.function(tags.attributeName), class: "tok-function-attributeName" },
]);

export function highlightR(code: string) {
  let result = document.createElement("code");
  result.className = "sourceCode r";

  function emit(text: string, classes: string) {
    let node: HTMLElement | Text = document.createTextNode(text);
    if (classes) {
      let span = document.createElement("span");
      span.appendChild(node);
      span.className = classes;
      node = span;
    }
    result.appendChild(node);
  }

  function emitBreak() {
    result.appendChild(document.createTextNode("\n"));
  }

  highlightCode(code, r.parse(code), tagHighlighterTok, emit, emitBreak);
  return result;
}

// `live: pandoc-highlighting: true`: Python is highlighted with Pandoc's
// token classes instead of the `tok-*` ones (see pandoc-python.ts).
export function pandocHighlighting() {
  return !!document.querySelector('script[type="live-pandoc-highlighting"]');
}

// Editors with Pandoc's classes look like static code: Quarto styles static
// code (`code span.kw`) but exports only the colours as variables, not the
// text colour, bold or italics. So the styles of static code are read off a
// hidden probe, for the text and for each class, and set as editor rules.
const PANDOC_CLASSES = "al an at bn bu cf ch cn co cv do dt dv er ex fl fu im in kw op ot pp re sc ss st va vs wa".split(" ");

export function adoptPandocStyles() {
  const probe = document.createElement("div");
  probe.className = "sourceCode";
  probe.style.cssText = "position: absolute; visibility: hidden; pointer-events: none";
  // Like Pandoc's markup: tokens in a line span.
  probe.innerHTML = '<pre class="sourceCode"><code class="sourceCode"><span>x' +
    PANDOC_CLASSES.map((c) => `<span class="${c}">x</span>`).join("") + "</span></code></pre>";
  document.body.appendChild(probe);
  const line = probe.querySelector("code > span");
  const spans = [line, ...Array.from(line.children)];
  const look = (el: Element) => {
    const cs = getComputedStyle(el);
    return `color: ${cs.color}; font-weight: ${cs.fontWeight}; font-style: ${cs.fontStyle}; ` +
      `text-decoration: ${cs.textDecorationLine};`;
  };
  const editor = ".exercise-editor-body>.cm-editor";
  const rules = [`${editor} .cm-content { ${look(spans[0])} }`];
  PANDOC_CLASSES.forEach((c, i) => rules.push(`${editor} span.${c} { ${look(spans[i + 1])} }`));
  probe.remove();
  const style = document.createElement("style");
  style.id = "live-pandoc-styles";
  style.textContent = rules.join("\n");
  document.head.appendChild(style);
}

// The highlighted tokens of a piece of code.
function tokensOf(lang: "python" | "r", code: string): Token[] {
  if (lang === "python" && pandocHighlighting()) {
    return pandocPythonTokens(code, python.parse(code));
  }
  const tokens: Token[] = [];
  const tree = (lang === "python" ? python : r).parse(code);
  highlightTree(tree, tagHighlighterTok, (from, to, cls) => tokens.push({ from, to, cls }));
  return tokens;
}

// Highlighted code as one fragment per line.
function renderLines(code: string, tokens: Token[]): DocumentFragment[] {
  const lines = [document.createDocumentFragment()];
  const put = (text: string, cls: string) => {
    text.split("\n").forEach((part, i) => {
      if (i > 0) lines.push(document.createDocumentFragment());
      if (!part) return;
      let node: Node = document.createTextNode(part);
      if (cls) {
        const span = document.createElement("span");
        span.className = cls;
        span.appendChild(node);
        node = span;
      }
      lines[lines.length - 1].appendChild(node);
    });
  };
  let pos = 0;
  for (const t of tokens) {
    if (t.from > pos) put(code.slice(pos, t.from), "");
    put(code.slice(t.from, t.to), t.cls);
    pos = t.to;
  }
  put(code.slice(pos), "");
  return lines;
}

export function highlightPython(code: string) {
  let result = document.createElement("code");
  result.className = "sourceCode python";
  renderLines(code, tokensOf("python", code)).forEach((line, i) => {
    if (i > 0) result.appendChild(document.createTextNode("\n"));
    result.appendChild(line);
  });
  return result;
}

// Traverse a HTMLElement tree and replace text with highlighted replacement
export function interpolate(
  el: Element,
  search: string,
  replace: string | number,
  language: "none" | "r" | "python",
) {
  if (typeof replace === "number") replace = replace.toLocaleString();
  if (el.textContent.includes(search)) {
    let found = false;
    for (let child of el.children) {
      found ||= interpolate(child, search, replace, language);
    }
    // If `search` not found in children, replace this entire node.
    // `search` could span several syntax spans, so we re-highlight replacement
    if (!found) {
      el.textContent = el.textContent.replaceAll(search, () => replace);
      switch (language) {
        case "none":
          break;
        case "r":
          el.innerHTML = highlightR(el.textContent).innerHTML;
          break;
        case "python":
          el.innerHTML = highlightPython(el.textContent).innerHTML;
          break;
        default:
          throw new Error(
            `Can't highlight interpolation, unknown language \`${language}\`.`
          );
      }
    }
    return true;
  }
  return false;
}

// Re-highlight the static code blocks that Pandoc highlighted (Python and R
// only) with the editor's highlighter, so that static code and editors use
// the same tokenizer and the same `tok-*` classes. Pandoc wraps each line in
// a span with an id (`cb1-1`) that starts with an empty anchor; these are
// kept, and only the tokens inside them are replaced. A block whose structure
// is not that (e.g. with code annotations) is left as Pandoc made it.
const staticLanguages = ["python", "r"] as const;

export function highlightStaticBlocks(root: ParentNode = document) {
  const selector = staticLanguages
    .map((lang) => `pre.sourceCode.${lang} > code.sourceCode`)
    .join(", ");
  for (const code of root.querySelectorAll<HTMLElement>(selector)) {
    if (code.dataset.liveHighlighted) continue;
    if (code.closest(".exercise-editor, .cm-editor")) continue;
    const pre = code.parentElement;
    const lang = staticLanguages.find((l) => pre.classList.contains(l));
    const lines = Array.from(code.children) as HTMLElement[];
    const isLine = (el: HTMLElement) =>
      el.tagName === "SPAN" && el.id &&
      Array.from(el.childNodes).every((n, i) =>
        i === 0 && n instanceof HTMLAnchorElement
          ? n.textContent === ""
          : !(n instanceof HTMLElement) || (n.tagName === "SPAN" && n.children.length === 0)
      );
    if (lines.length === 0 || !lines.every(isLine)) continue;

    const texts = lines.map((line) =>
      Array.from(line.childNodes)
        .filter((n) => !(n instanceof HTMLAnchorElement))
        .map((n) => n.textContent)
        .join("")
    );
    const source = texts.join("\n");
    const fragments = renderLines(source, tokensOf(lang, source));
    if (fragments.length !== lines.length) continue;

    lines.forEach((line, i) => {
      for (const node of Array.from(line.childNodes)) {
        if (!(node instanceof HTMLAnchorElement)) node.remove();
      }
      line.appendChild(fragments[i]);
    });
    code.dataset.liveHighlighted = "true";
  }
}

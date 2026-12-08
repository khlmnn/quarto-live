import type { SyntaxNode, Tree } from "@lezer/common";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";
import { syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

// Python highlighting with Pandoc's token classes (`kw`, `bu`, `st`, …), so
// that editors and static code look like Pandoc's static code under any
// Quarto highlight style. Pandoc (skylighting) classifies Python mostly by
// the token's text; the lists below are its own, read off its output.
// Lezer's tags give a coarse class first (`baseHighlighter`), which
// `pandocClass()` refines by the text and the token's place in the tree.

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

// BuiltIn (bu): built-in functions and types, Python 2's included.
const BUILTINS = words(`
  __import__ abs aiter all anext any apply ascii basestring bin bool breakpoint
  buffer bytearray bytes callable chr classmethod cmp coerce compile complex
  delattr dict dir divmod enumerate eval exec execfile file filter float format
  frozenset getattr globals hasattr hash help hex id input int intern isinstance
  issubclass iter len list locals long map max memoryview min next object oct
  open ord pow print property range raw_input reduce reload repr reversed round
  set setattr slice sorted staticmethod str sum super tuple type unichr unicode
  vars xrange zip
`);

// Preprocessor (pp): built-in exceptions and warnings.
const EXCEPTIONS = words(`
  ArithmeticError AssertionError AttributeError BaseException BlockingIOError
  BrokenPipeError BufferError BytesWarning ChildProcessError
  ConnectionAbortedError ConnectionError ConnectionRefusedError
  ConnectionResetError DeprecationWarning EOFError EncodingWarning
  EnvironmentError Exception FileExistsError FileNotFoundError
  FloatingPointError FutureWarning GeneratorExit IOError ImportError
  ImportWarning IndentationError IndexError InterruptedError IsADirectoryError
  KeyError KeyboardInterrupt LookupError MemoryError ModuleNotFoundError
  NameError NotADirectoryError NotImplementedError OSError OverflowError
  PendingDeprecationWarning PermissionError ProcessLookupError RecursionError
  ReferenceError ResourceWarning RuntimeError RuntimeWarning StopAsyncIteration
  StopIteration SyntaxError SyntaxWarning SystemError SystemExit TabError
  TimeoutError TypeError UnboundLocalError UnicodeDecodeError
  UnicodeEncodeError UnicodeError UnicodeTranslateError UnicodeWarning
  UserWarning ValueError Warning ZeroDivisionError
`);

// Variable (va): constants and special variables.
const SPECIAL_VARIABLES = words(`
  Ellipsis False None NotImplemented True __all__ __class__ __debug__ __file__
  __name__ __qualname__ __slots__ self
`);

// Function (fu): special methods.
const SPECIAL_METHODS = words(`
  __abs__ __add__ __aenter__ __aexit__ __aiter__ __and__ __anext__ __await__
  __bool__ __buffer__ __bytes__ __call__ __ceil__ __class_getitem__ __cmp__
  __coerce__ __complex__ __contains__ __del__ __delattr__ __delete__
  __delitem__ __delslice__ __dir__ __div__ __divmod__ __enter__ __eq__
  __exit__ __float__ __floor__ __floordiv__ __format__ __ge__ __get__
  __getattribute__ __getitem__ __getslice__ __gt__ __hash__ __hex__ __iadd__
  __iand__ __idiv__ __imatmul__ __imul__ __index__ __init__ __init_subclass__
  __instancecheck__ __int__ __invert__ __ior__ __isub__ __iter__ __ixor__
  __le__ __len__ __length_hint__ __long__ __lshift__ __lt__ __matmul__
  __missing__ __mod__ __mul__ __ne__ __neg__ __new__ __next__ __nonzero__
  __oct__ __or__ __pos__ __pow__ __prepare__ __radd__ __rand__ __rdiv__
  __rdivmod__ __release_buffer__ __repr__ __reversed__ __rfloordiv__
  __rlshift__ __rmatmul__ __rmod__ __rmul__ __ror__ __round__ __rpow__
  __rrshift__ __rshift__ __rsub__ __rtruediv__ __rxor__ __set__ __set_name__
  __setattr__ __setitem__ __setslice__ __str__ __sub__ __subclasscheck__
  __truediv__ __trunc__ __unicode__ __xor__
`);

// Keywords: Import (im), ControlFlow (cf); all others are Keyword (kw).
const IMPORT_KEYWORDS = words("import from as");
const CONTROL_KEYWORDS = words(`
  assert async await break case continue elif else except finally for if
  match pass raise return try while with yield
`);

const baseHighlighter = tagHighlighter([
  { tag: tags.keyword, class: "k" },
  { tag: [tags.bool, tags.null], class: "va" },
  { tag: tags.number, class: "n" },
  { tag: tags.string, class: "s" },
  { tag: tags.special(tags.string), class: "f" },
  { tag: tags.escape, class: "ch" },
  { tag: tags.comment, class: "co" },
  {
    tag: [tags.arithmeticOperator, tags.compareOperator, tags.definitionOperator,
          tags.updateOperator, tags.bitwiseOperator, tags.logicOperator],
    class: "op",
  },
  { tag: tags.modifier, class: "mod" },
  { tag: tags.separator, class: "sep" },
  { tag: tags.meta, class: "at" },
  { tag: [tags.variableName, tags.propertyName, tags.className], class: "name" },
]);

function ancestor(node: SyntaxNode | null, name: string, stop?: string) {
  for (let n = node; n; n = n.parent) {
    if (n.name === name) return n;
    if (stop && n.name === stop) return null;
  }
  return null;
}

// A string that is a statement of its own and starts its line (a docstring,
// typically) is a comment for Pandoc.
function isDocstring(str: SyntaxNode, code: string) {
  if (str.parent?.name !== "ExpressionStatement") return false;
  const lineStart = code.lastIndexOf("\n", str.from - 1) + 1;
  return /^\s*$/.test(code.slice(lineStart, str.from));
}

function pandocClass(base: string, text: string, node: SyntaxNode, code: string): string {
  switch (base) {
    case "k":
      if (IMPORT_KEYWORDS.has(text)) return "im";
      if (CONTROL_KEYWORDS.has(text)) return "cf";
      if (text === "print") return "bu";
      return "kw";
    case "name":
      if (BUILTINS.has(text)) return "bu";
      if (EXCEPTIONS.has(text)) return "pp";
      if (SPECIAL_VARIABLES.has(text)) return "va";
      if (SPECIAL_METHODS.has(text)) return "fu";
      return "";
    case "n":
      if (/^0[xob]/i.test(text)) return "bn";
      if (/[jJ]$/.test(text)) return "ot";
      return /[.eE]/.test(text) ? "fl" : "dv";
    case "s": {
      const str = ancestor(node, "String") ?? node;
      if (isDocstring(str, code)) return "co";
      if (/^(?:[rR][bB]?|[bB][rR])['"]/.test(code.slice(str.from, str.from + 3))) return "vs";
      return "st";
    }
    case "f":
      return "ss";
    case "mod":
      if (text === "async") return "cf";
      return ancestor(node, "FormatString") ? "sc" : "op";
    case "sep":
      return text === ";" ? "op" : "";
    default:
      return base;
  }
}

export type Token = { from: number; to: number; cls: string };

const escapeClass = (c: string) => (/[A-Za-z0-9]/.test(c) ? "dv" : "ch");

// Pandoc highlights regular expressions in raw strings whose prefix has a
// lowercase r (r"…", rb"…", br"…", not R"…").
function regexTokens(code: string, from: number, to: number): Token[] {
  const tokens: Token[] = [];
  const add = (start: number, end: number, cls: string) => {
    const last = tokens[tokens.length - 1];
    if (last && last.cls === cls && last.to === start) last.to = end;
    else tokens.push({ from: start, to: end, cls });
  };
  const groups: string[] = [];
  let i = from;
  while (i < to) {
    const c = code[i];
    const rest = code.slice(i, to);
    let m: RegExpMatchArray | null;
    if (c === "\\" && i + 1 < to) {
      add(i, i + 2, escapeClass(code[i + 1]));
      i += 2;
    } else if (c === "[") {
      // A character class: escapes in it as above, everything else pp.
      let j = i + 1;
      if (code[j] === "^") j++;
      if (code[j] === "]") j++;
      add(i, j, "pp");
      while (j < to && code[j] !== "]") {
        if (code[j] === "\\" && j + 1 < to) {
          add(j, j + 2, escapeClass(code[j + 1]));
          j += 2;
        } else {
          add(j, j + 1, "pp");
          j++;
        }
      }
      if (j < to) add(j, j + 1, "pp");
      i = Math.min(j + 1, to);
    } else if ((m = rest.match(/^\{\d*(?:,\d*)?\}/)) && m[0] !== "{}") {
      add(i, i + m[0].length, "op");
      i += m[0].length;
    } else if ((m = rest.match(/^\(\?(?:[:=!]|<[=!]|P<\w+>|P=\w+|#[^)]*|[aiLmsux-]+:?)/))) {
      // Extension groups like (?:…) stay plain, their ) too.
      groups.push("");
      i += m[0].length;
    } else if (c === "(") {
      groups.push("kw");
      add(i, i + 1, "kw");
      i++;
    } else if (c === ")") {
      const cls = groups.length ? groups.pop()! : "kw";
      if (cls) add(i, i + 1, cls);
      i++;
    } else if ("+*?".includes(c)) {
      add(i, i + 1, "op");
      i++;
    } else if (c === "|") {
      add(i, i + 1, "cf");
      i++;
    } else if (".^$".includes(c)) {
      add(i, i + 1, "dv");
      i++;
    } else {
      add(i, i + 1, "vs");
      i++;
    }
  }
  return tokens;
}

// The tokens of a raw string, or null for any other string.
function rawStringTokens(code: string, str: SyntaxNode): Token[] | null {
  const m = code.slice(str.from, str.to).match(/^([A-Za-z]*)('''|"""|'|")/);
  if (!m || !/[rR]/.test(m[1])) return null;
  const open = str.from + m[0].length;
  const close = Math.max(open, str.to - m[2].length);
  if (isDocstring(str, code)) {
    // A raw docstring is a comment, backslash sequences in it ch.
    const tokens: Token[] = [];
    let start = str.from;
    for (const e of code.slice(open, close).matchAll(/\\./g)) {
      const at = open + e.index!;
      if (at > start) tokens.push({ from: start, to: at, cls: "co" });
      tokens.push({ from: at, to: at + 2, cls: "ch" });
      start = at + 2;
    }
    tokens.push({ from: start, to: str.to, cls: "co" });
    return tokens;
  }
  if (!m[1].includes("r")) return null;
  return [
    { from: str.from, to: open, cls: "vs" },
    ...regexTokens(code, open, close),
    { from: close, to: str.to, cls: "vs" },
  ];
}

// Pandoc's classes for the parts of a format string that are not tokens of
// their own: { and } of a replacement, its conversion (!r) and its format
// spec (:.2f) sc, a . in its expression outside brackets sc, and {{ and }}
// in the text ch.
function formatStringTokens(code: string, node: SyntaxNode): Token[] {
  const tokens: Token[] = [];
  if (node.name === "FormatString") {
    // Only in the text between replacements.
    let start = node.from;
    const segments: [number, number][] = [];
    for (const r of node.getChildren("FormatReplacement")) {
      segments.push([start, r.from]);
      start = r.to;
    }
    segments.push([start, node.to]);
    for (const [a, b] of segments) {
      for (const m of code.slice(a, b).matchAll(/\{\{|\}\}/g)) {
        tokens.push({ from: a + m.index!, to: a + m.index! + 2, cls: "ch" });
      }
    }
  } else if (node.name === "FormatReplacement") {
    tokens.push({ from: node.from, to: node.from + 1, cls: "sc" });
    if (code[node.to - 1] === "}") tokens.push({ from: node.to - 1, to: node.to, cls: "sc" });
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.name === "FormatConversion") {
        tokens.push({ from: c.from, to: c.to, cls: "sc" });
      } else if (c.name === "FormatSpec") {
        const simple = !c.getChild("FormatReplacement");
        tokens.push({ from: c.from, to: simple ? c.to : c.from + 1, cls: "sc" });
      }
    }
  } else if (node.name === ".") {
    // Only outside brackets: {x.y}, not {f(x.y)}.
    const r = ancestor(node.parent, "FormatReplacement", "String");
    if (r) {
      let depth = 0;
      for (const c of code.slice(r.from + 1, node.from)) {
        if ("([{".includes(c)) depth++;
        else if (")]}".includes(c)) depth--;
      }
      if (depth === 0) tokens.push({ from: node.from, to: node.to, cls: "sc" });
    }
  }
  return tokens;
}

// A decorator's @ and dotted name are one token (at).
function decoratorToken(code: string, node: SyntaxNode): Token {
  const args = node.getChild("ArgList");
  let end = args ? args.from : node.to;
  while (end > node.from && /\s/.test(code[end - 1])) end--;
  return { from: node.from, to: end, cls: "at" };
}

// The tokens of a parsed piece of Python code with their Pandoc classes, in
// order; text between them is unclassified.
export function pandocPythonTokens(code: string, tree: Tree, from = 0, to = code.length): Token[] {
  const tokens: Token[] = [];
  highlightTree(tree, baseHighlighter, (start, end, base) => {
    // A styled range can span several nodes, so resolve the node at its start.
    const node = tree.resolveInner(start, 1);
    const cls = pandocClass(base, code.slice(start, end), node, code);
    if (cls) tokens.push({ from: start, to: end, cls });
  }, from, to);

  // What Pandoc classifies beyond single tokens.
  const overrides: Token[] = [];
  tree.iterate({
    from, to,
    enter: (ref) => {
      const node = ref.node;
      if (node.name === "String") {
        const raw = rawStringTokens(code, node);
        if (raw) overrides.push(...raw);
        return false;
      }
      if (node.name === "Decorator") overrides.push(decoratorToken(code, node));
      overrides.push(...formatStringTokens(code, node));
    },
  });

  // An override replaces what it overlaps of other tokens.
  let result = tokens;
  for (const o of overrides) {
    const next: Token[] = [];
    for (const t of result) {
      if (t.to <= o.from || t.from >= o.to) {
        next.push(t);
        continue;
      }
      if (t.from < o.from) next.push({ from: t.from, to: o.from, cls: t.cls });
      if (t.to > o.to) next.push({ from: o.to, to: t.to, cls: t.cls });
    }
    next.push(o);
    result = next;
  }
  return result
    .filter((t) => t.to > t.from && t.to > from && t.from < to)
    .sort((a, b) => a.from - b.from);
}

// The same highlighting in a CodeMirror editor: the tokens as mark
// decorations with Pandoc's classes, recomputed when the document or its
// syntax tree changes.
const marks = new Map<string, Decoration>();
function mark(cls: string) {
  if (!marks.has(cls)) marks.set(cls, Decoration.mark({ class: cls }));
  return marks.get(cls)!;
}

function decorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const code = view.state.doc.toString();
  for (const t of pandocPythonTokens(code, syntaxTree(view.state))) {
    builder.add(t.from, t.to, mark(t.cls));
  }
  return builder.finish();
}

export function pandocPythonHighlighting(): Extension {
  return [
    // A highlighter that styles nothing, so that CodeMirror does not fall
    // back on its default highlight style.
    syntaxHighlighting(tagHighlighter([])),
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(view: EditorView) {
          this.decorations = decorations(view);
        }
        update(update: ViewUpdate) {
          if (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
            this.decorations = decorations(update.view);
          }
        }
      },
      { decorations: (plugin) => plugin.decorations },
    ),
  ];
}

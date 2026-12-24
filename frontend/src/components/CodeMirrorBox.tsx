import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { cpp } from "@codemirror/lang-cpp";
import { go } from "@codemirror/lang-go";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import {
  defaultHighlightStyle,
  HighlightStyle,
  syntaxHighlighting,
  type TagStyle,
} from "@codemirror/language";
import {
  Compartment,
  EditorSelection,
  EditorState,
  RangeSet,
  StateEffect,
  StateField,
  type Extension,
  type SelectionRange,
} from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  gutter,
  GutterMarker,
  keymap,
  rectangularSelection,
} from "@codemirror/view";
import { isEinkEdition } from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";

const setErrorLinesEffect = StateEffect.define<number[]>();

const errorLineDeco = Decoration.line({
  attributes: { class: "cm-docrun-error-line" },
});

const errorLinesField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setErrorLinesEffect)) {
        const ranges = [];
        const unique = Array.from(new Set(effect.value)).sort((a, b) => a - b);
        for (const lineNo of unique) {
          if (lineNo >= 1 && lineNo <= tr.state.doc.lines) {
            const line = tr.state.doc.line(lineNo);
            ranges.push(errorLineDeco.range(line.from));
          }
        }
        next = Decoration.set(ranges);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// --- EmEditor-style Line Bookmarks (Ctrl+F2 toggle, F2 next, Shift+F2 prev) ---
const toggleBookmarkEffect = StateEffect.define<{ pos: number; on: boolean }>();

class BookmarkMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-docrun-bookmark-dot";
    el.title = "书签行 (Ctrl+F2 切换 / F2 跳转)";
    el.textContent = "●";
    return el;
  }
}

const bookmarkMarker = new BookmarkMarker();

const bookmarkField = StateField.define<RangeSet<GutterMarker>>({
  create() {
    return RangeSet.empty;
  },
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(toggleBookmarkEffect)) {
        const { pos, on } = effect.value;
        if (on) {
          next = next.update({ add: [bookmarkMarker.range(pos)] });
        } else {
          next = next.update({ filter: (from) => from !== pos });
        }
      }
    }
    return next;
  },
});

function toggleBookmarkAtLine(view: EditorView, pos: number): boolean {
  const line = view.state.doc.lineAt(pos);
  const existing = view.state.field(bookmarkField);
  let has = false;
  existing.between(line.from, line.from, () => {
    has = true;
  });
  view.dispatch({
    effects: toggleBookmarkEffect.of({ pos: line.from, on: !has }),
  });
  return true;
}

function jumpBookmark(view: EditorView, dir: 1 | -1): boolean {
  const markers = view.state.field(bookmarkField);
  const positions: number[] = [];
  const iter = markers.iter();
  while (iter.value) {
    positions.push(iter.from);
    iter.next();
  }
  if (positions.length === 0) return false;
  const curLineFrom = view.state.doc.lineAt(view.state.selection.main.head).from;
  let target: number;
  if (dir === 1) {
    target = positions.find((p) => p > curLineFrom) ?? positions[0];
  } else {
    target =
      [...positions].reverse().find((p) => p < curLineFrom) ??
      positions[positions.length - 1];
  }
  view.dispatch({
    selection: { anchor: target },
    effects: EditorView.scrollIntoView(target, { y: "center" }),
  });
  return true;
}

// --- EmEditor / VSCode-style Multi-Cursor `Ctrl+D` (selectNextOccurrence) ---
function selectNextOccurrence(view: EditorView): boolean {
  const { state } = view;
  const { ranges } = state.selection;
  const main = state.selection.main;
  const docStr = state.doc.toString();

  // If primary selection is empty, select the word under cursor first
  if (main.empty) {
    const word = state.wordAt(main.head);
    if (!word) return false;
    view.dispatch({
      selection: EditorSelection.single(word.from, word.to),
      scrollIntoView: true,
    });
    return true;
  }

  const query = state.sliceDoc(main.from, main.to);
  if (!query) return false;

  const existingStarts = new Set(ranges.map((r) => r.from));
  const lastRange = ranges[ranges.length - 1];
  let nextIdx = docStr.indexOf(query, lastRange.to);
  if (nextIdx === -1) {
    nextIdx = docStr.indexOf(query, 0);
  }
  while (nextIdx !== -1 && existingStarts.has(nextIdx)) {
    const candidate = docStr.indexOf(query, nextIdx + Math.max(1, query.length));
    if (candidate === -1 || candidate === nextIdx) {
      nextIdx = -1;
      break;
    }
    nextIdx = candidate;
  }
  if (nextIdx === -1) return false;

  const nextRanges: SelectionRange[] = [
    ...ranges,
    EditorSelection.range(nextIdx, nextIdx + query.length),
  ];
  view.dispatch({
    selection: EditorSelection.create(nextRanges, nextRanges.length - 1),
    effects: EditorView.scrollIntoView(nextIdx, { y: "nearest" }),
  });
  return true;
}

const bookmarkGutter = gutter({
  class: "cm-docrun-bookmark-gutter",
  markers: (v) => v.state.field(bookmarkField),
  initialSpacer: () => bookmarkMarker,
  domEventHandlers: {
    mousedown(view, line) {
      return toggleBookmarkAtLine(view, line.from);
    },
  },
});

function languageExtension(lang: string): Extension {
  const key = lang.trim().toLowerCase();
  switch (key) {
    case "python":
    case "py":
    case "python3":
      return python();
    case "javascript":
    case "js":
    case "mjs":
    case "node":
      return javascript();
    case "typescript":
    case "ts":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "jsx":
      return javascript({ jsx: true });
    case "c":
    case "cpp":
    case "c++":
    case "cc":
    case "cxx":
    case "gcc":
      return cpp();
    case "rust":
    case "rs":
      return rust();
    case "go":
    case "golang":
      return go();
    case "markdown":
    case "md":
      return markdown();
    default:
      return [];
  }
}

const CM_COLOR_BY_DEFAULT_HEX: Record<string, string> = {
  "#404740": "var(--cm-meta)",
  "#708": "var(--cm-keyword)",
  "#219": "var(--cm-atom)",
  "#164": "var(--cm-number)",
  "#a11": "var(--cm-string)",
  "#e40": "var(--cm-regexp)",
  "#00f": "var(--cm-func)",
  "#30a": "var(--cm-var)",
  "#085": "var(--cm-type)",
  "#167": "var(--cm-type)",
  "#256": "var(--cm-func)",
  "#00c": "var(--cm-prop)",
  "#940": "var(--cm-comment)",
  "#f00": "var(--cm-invalid)",
};

const docrunHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec): TagStyle => {
    const rawColor = typeof spec.color === "string" ? spec.color : undefined;
    const mapped = rawColor ? CM_COLOR_BY_DEFAULT_HEX[rawColor] : undefined;
    if (rawColor === "#940") {
      return { ...spec, color: mapped ?? rawColor, fontStyle: "italic" };
    }
    if (mapped) {
      return { ...spec, color: mapped };
    }
    return spec;
  })
);

const docrunTheme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "var(--color-slate-200)",
    fontSize: "0.84375rem",
  },
  ".cm-content": {
    caretColor: "var(--color-sky-400)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--color-sky-400)",
  },
  ".cm-scroller": {
    fontFamily:
      'var(--docrun-code-font, "JetBrains Mono", "Fira Code", "Noto Sans Mono CJK SC", ui-monospace, SFMono-Regular, Menlo, monospace)',
    lineHeight: "1.6",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    borderRight: "1px solid var(--color-slate-800)",
    color: "var(--color-slate-500)",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in oklab, var(--color-sky-500) 7%, transparent)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "color-mix(in oklab, var(--color-sky-500) 12%, transparent)",
    color: "var(--color-slate-300)",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    {
      backgroundColor:
        "color-mix(in oklab, var(--color-sky-500) 24%, transparent)",
    },
  ".cm-selectionMatch": {
    backgroundColor:
      "color-mix(in oklab, var(--color-amber-500) 22%, transparent)",
  },
  ".cm-matchingBracket, .cm-nonmatchingBracket": {
    backgroundColor:
      "color-mix(in oklab, var(--color-sky-500) 20%, transparent)",
    outline: "1px solid color-mix(in oklab, var(--color-sky-400) 45%, transparent)",
  },
  ".cm-panels": {
    backgroundColor: "var(--color-slate-900)",
    color: "var(--color-slate-200)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--docrun-popover-bg, var(--color-slate-900))",
    border: "1px solid var(--color-slate-700)",
    color: "var(--color-slate-200)",
  },
  ".cm-docrun-error-line": {
    backgroundColor:
      "color-mix(in oklab, var(--color-rose-500) 16%, transparent) !important",
    boxShadow: "inset 3px 0 0 var(--color-rose-400)",
  },
  ".cm-docrun-bookmark-gutter": {
    width: "14px",
    cursor: "pointer",
  },
  ".cm-docrun-bookmark-dot": {
    color: "var(--color-sky-400)",
    fontSize: "0.625rem",
    lineHeight: "1",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  "&.cm-focused": {
    outline: "none",
  },
});

export interface CodeMirrorBoxHandle {
  getSelectedText: () => string;
  replaceSelection: (text: string) => boolean;
  insertAtCursor: (text: string) => void;
  selectRange: (from: number, to: number) => void;
  focus: () => void;
}

interface CodeMirrorBoxProps {
  value: string;
  language: string;
  onChange: (next: string) => void;
  onRunShortcut?: () => void;
  minHeight?: string;
  lineWrapping?: boolean;
  readOnly?: boolean;
  errorLines?: number[];
  focusLine?: { line: number; nonce: number } | null;
}

const CodeMirrorBox = forwardRef<CodeMirrorBoxHandle, CodeMirrorBoxProps>(
  function CodeMirrorBox(
    {
      value,
      language,
      onChange,
      onRunShortcut,
      minHeight = "92px",
      lineWrapping = false,
      readOnly = false,
      errorLines,
      focusLine,
    },
    ref
  ) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartment = useRef(new Compartment());
  const cursorCompartment = useRef(new Compartment());
  const editableCompartment = useRef(new Compartment());
  const appTheme = useDocRunStore((s) => s.appTheme);
  const isEink = appTheme === "eink" || isEinkEdition();
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRunShortcut);

  onChangeRef.current = onChange;
  onRunRef.current = onRunShortcut;

  useImperativeHandle(
    ref,
    () => ({
      getSelectedText: () => {
        const view = viewRef.current;
        if (!view) return "";
        const { from, to } = view.state.selection.main;
        return to > from ? view.state.sliceDoc(from, to) : "";
      },
      replaceSelection: (text: string) => {
        const view = viewRef.current;
        if (!view) return false;
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
        });
        view.focus();
        return true;
      },
      insertAtCursor: (text: string) => {
        const view = viewRef.current;
        if (!view) return;
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
        });
        view.focus();
      },
      selectRange: (from: number, to: number) => {
        const view = viewRef.current;
        if (!view) return;
        const len = view.state.doc.length;
        const safeFrom = Math.max(0, Math.min(from, len));
        const safeTo = Math.max(safeFrom, Math.min(to, len));
        view.dispatch({
          selection: { anchor: safeFrom, head: safeTo },
          effects: EditorView.scrollIntoView(safeFrom, { y: "center" }),
        });
      },
      focus: () => {
        viewRef.current?.focus();
      },
    }),
    []
  );

  useEffect(() => {
    if (!hostRef.current) return;

    const runKeymap = keymap.of([
      {
        key: "Mod-Enter",
        run: () => {
          if (onRunRef.current) {
            onRunRef.current();
            return true;
          }
          return false;
        },
      },
      {
        key: "Mod-d",
        run: selectNextOccurrence,
      },
      {
        key: "Mod-F2",
        run: (view) => toggleBookmarkAtLine(view, view.state.selection.main.head),
      },
      {
        key: "F2",
        run: (view) => jumpBookmark(view, 1),
      },
      {
        key: "Shift-F2",
        run: (view) => jumpBookmark(view, -1),
      },
      indentWithTab,
    ]);

    const extensions: Extension[] = [
      basicSetup,
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      bookmarkField,
      bookmarkGutter,
      syntaxHighlighting(docrunHighlightStyle),
      docrunTheme,
      errorLinesField,
      EditorView.theme({
        ".cm-content": { minHeight },
      }),
      langCompartment.current.of(languageExtension(language)),
      cursorCompartment.current.of(
        isEink ? drawSelection({ cursorBlinkRate: 0 }) : []
      ),
      editableCompartment.current.of([
        EditorView.editable.of(!readOnly),
        EditorState.readOnly.of(readOnly),
      ]),
      runKeymap,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          onChangeRef.current(update.state.doc.toString());
        }
      }),
    ];

    if (lineWrapping) {
      extensions.push(EditorView.lineWrapping);
    }

    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions,
      }),
      parent: hostRef.current,
    });

    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Mount once per node/editor instance; external updates handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reconfigure language highlight dynamically without losing cursor/undo history.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langCompartment.current.reconfigure(languageExtension(language)),
    });
  }, [language]);

  // Disable cursor blink animation in E-Ink mode so the screen does not flicker twice per second.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: cursorCompartment.current.reconfigure(
        isEink ? drawSelection({ cursorBlinkRate: 0 }) : []
      ),
    });
  }, [isEink]);

  // Toggle read-only mode (e.g., Mobile/E-Ink fullscreen reading prevents virtual keyboard popup).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editableCompartment.current.reconfigure([
        EditorView.editable.of(!readOnly),
        EditorState.readOnly.of(readOnly),
      ]),
    });
  }, [readOnly]);

  // Sync external document value changes (e.g. switching notes or switching from WYSIWYG/Source).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  // Highlight compiler/runtime error lines dynamically
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setErrorLinesEffect.of(errorLines ?? []),
    });
  }, [errorLines]);

  // Jump cursor & scroll to a clicked error line
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !focusLine) return;
    const clamped = Math.max(1, Math.min(focusLine.line, view.state.doc.lines));
    const lineInfo = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    view.focus();
  }, [focusLine]);

  return <div ref={hostRef} className="w-full" />;
});

export default CodeMirrorBox;

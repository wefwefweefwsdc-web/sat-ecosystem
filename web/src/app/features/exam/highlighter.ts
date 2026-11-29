import {
  DestroyRef,
  Directive,
  ElementRef,
  Injectable,
  InjectionToken,
  afterRenderEffect,
  computed,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { ExamStore, type Highlight, type HighlightColor, type HighlightStore } from '@core/exam';

/*
 * Bluebook's Highlights & Notes.
 *
 * A highlight is kept as character offsets into the text of the element it was made in, never as
 * DOM. Passages and stems render through RichContent's [innerHTML], so every Next/Back or
 * fullscreen toggle replaced them and wiped the raw <span>s the old highlighter wrapped around a
 * selection. Offsets survive that: HighlightRoot repaints <mark>s from them after every render.
 */

/** Where highlights are kept: the live exam's ExamStore by default; the guest trial provides its own. */
export const HIGHLIGHT_STORE = new InjectionToken<HighlightStore>('HIGHLIGHT_STORE', {
  providedIn: 'root',
  factory: () => inject(ExamStore),
});

/**
 * The guest trial's store: highlights last as long as the page does. It lives here rather than
 * in core/exam so it stays in the lazy exam chunks instead of the initial bundle.
 */
@Injectable()
export class MemoryHighlightStore implements HighlightStore {
  private readonly _highlights = signal<Record<string, Highlight[]>>({});
  readonly highlights = this._highlights.asReadonly();

  setHighlights(key: string, list: Highlight[]): void {
    this._highlights.update((all) => {
      const next = { ...all };
      if (list.length) next[key] = list;
      else delete next[key];
      return next;
    });
  }
}

interface Anchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** What the toolbar is open for: a stored highlight, or (id null) a selection not yet highlighted. */
export interface ActiveHighlight {
  key: string;
  id: string | null;
  start: number;
  end: number;
  anchor: Anchor;
  x: number;
  top: number;
  above: boolean;
}

/** A place the toolbar can open at: a range of one root's text and where it sits on screen. */
interface Hit {
  key: string;
  root: HTMLElement;
  start: number;
  end: number;
  rect: Anchor;
}

const MARK = 'mark.bb-hl';
/** Presses inside these never close the toolbar: the toolbar itself and the header button. */
const KEEP_OPEN = '.bb-hl-bar, [data-hl-button]';
/** Whitespace-only text directly inside these is source indentation, not text a reader sees. */
const BLOCKS = /^(DIV|UL|OL|TABLE|THEAD|TBODY|TFOOT|TR|SECTION|BLOCKQUOTE|FIGURE)$/;

function rectOf(r: Anchor): Anchor {
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
}

function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** A range as offsets into root's text, clamped to root and trimmed of whitespace at both ends. */
export function rangeOffsets(root: Node, range: Range): { start: number; end: number } | null {
  const startIn = root.contains(range.startContainer);
  const endIn = root.contains(range.endContainer);
  if (!startIn && !endIn) return null;
  const pre = document.createRange();
  pre.selectNodeContents(root);
  let start = 0;
  let end = pre.toString().length;
  if (startIn) {
    pre.setEnd(range.startContainer, range.startOffset);
    start = pre.toString().length;
  }
  if (endIn) {
    pre.setEnd(range.endContainer, range.endOffset);
    end = pre.toString().length;
  }
  const text = root.textContent ?? '';
  while (start < end && /\s/.test(text[start] ?? '')) start++;
  while (end > start && /\s/.test(text[end - 1] ?? '')) end--;
  return end > start ? { start, end } : null;
}

/** Unwrap every painted mark under root and merge the text back, so the offsets stay true. */
export function clearMarks(root: HTMLElement): void {
  const marks = root.querySelectorAll(MARK);
  if (!marks.length) return;
  const parents = new Set<Node>();
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parents.add(parent);
  });
  parents.forEach((p) => p.normalize());
}

/** Wrap each highlight's text in <mark>s, one per text node it touches. */
export function applyMarks(root: HTMLElement, list: readonly Highlight[], activeId: string | null): void {
  if (!list.length) return;
  const nodes: { node: Text; start: number }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text;
    nodes.push({ node: text, start: offset });
    offset += text.data.length;
  }
  // Back to front, so splitting a node never moves the text still to be wrapped.
  const noted = new Set<string>();
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { node, start } = nodes[i]!;
    const len = node.data.length;
    if (!len) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest('.katex')) continue;
    if (!node.data.trim() && (parent === root || BLOCKS.test(parent.tagName))) continue;
    const segs = list
      .filter((h) => h.start < start + len && h.end > start)
      .map((h) => ({ h, s: Math.max(h.start - start, 0), e: Math.min(h.end - start, len) }))
      .sort((a, b) => b.s - a.s);
    for (const { h, s, e } of segs) {
      const stop = Math.min(e, node.data.length);
      if (s >= stop) continue;
      const piece = node.splitText(s);
      if (stop - s < piece.data.length) piece.splitText(stop - s);
      const mark = document.createElement('mark');
      let cls = 'bb-hl bb-hl-' + h.color;
      if (h.underline) cls += ' bb-hl-u';
      if (h.id === activeId) cls += ' bb-hl-on';
      // The note dot goes on the last piece of the highlight: the first one met going backwards.
      if (h.note && !noted.has(h.id)) {
        cls += ' bb-hl-noted';
        noted.add(h.id);
      }
      mark.className = cls;
      mark.setAttribute('data-hl-id', h.id);
      if (h.note) mark.title = h.note;
      parent.insertBefore(mark, piece);
      mark.appendChild(piece);
    }
  }
}

/**
 * The Highlights & Notes tool: which highlight the toolbar is open for, the edits it makes, and
 * the document listeners that open and close it. Provided in root for the live exam; the guest
 * trial provides its own instance next to its own store.
 */
@Injectable({ providedIn: 'root' })
export class ExamHighlighter {
  private readonly store = inject(HIGHLIGHT_STORE);
  /** Every element highlights can be made in, and the key its highlights are kept under. */
  private readonly roots = new Map<HTMLElement, () => string | null>();
  /** The element the toolbar was opened in: the fullscreen and split passages share one key. */
  private activeRoot: HTMLElement | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;

  readonly active = signal<ActiveHighlight | null>(null);
  readonly noteOpen = signal(false);
  readonly hint = signal<{ x: number; y: number } | null>(null);
  readonly activeId = computed(() => this.active()?.id ?? null);
  /** The stored highlight the toolbar is open for, if it is open for one. */
  readonly current = computed(() => {
    const a = this.active();
    return a?.id ? (this.list(a.key).find((h) => h.id === a.id) ?? null) : null;
  });

  list(key: string): readonly Highlight[] {
    return this.store.highlights()[key] ?? [];
  }

  register(root: HTMLElement, key: () => string | null): void {
    if (!this.roots.size) this.listen(true);
    this.roots.set(root, key);
  }

  unregister(root: HTMLElement): void {
    const key = this.roots.get(root)?.();
    this.roots.delete(root);
    if (this.activeRoot === root) this.activeRoot = null;
    if (key) this.release(key);
    if (!this.roots.size) this.listen(false);
  }

  /** A root stopped showing `key`: close the toolbar unless another root still shows it. */
  release(key: string): void {
    const a = this.active();
    if (!a || a.key !== key) return;
    for (const fn of this.roots.values()) if (fn() === key) return;
    this.close();
  }

  setColor(color: HighlightColor): void {
    const a = this.active();
    if (!a) return;
    if (a.id) this.patch(a, { color });
    else this.create(a, { color });
  }

  toggleUnderline(): void {
    const a = this.active();
    if (!a) return;
    if (a.id) this.patch(a, { underline: !this.current()?.underline });
    else this.create(a, { color: 'yellow', underline: true });
  }

  openNote(): void {
    const a = this.active();
    if (!a) return;
    if (!a.id) this.create(a, { color: 'yellow' });
    this.noteOpen.set(true);
    this.reposition();
  }

  saveNote(text: string): void {
    const a = this.active();
    if (!a?.id) return;
    this.patch(a, { note: text.trim() });
    this.noteOpen.set(false);
    this.reposition();
  }

  cancelNote(): void {
    this.noteOpen.set(false);
    this.reposition();
  }

  remove(): void {
    const a = this.active();
    if (!a?.id) return;
    this.store.setHighlights(a.key, this.list(a.key).filter((h) => h.id !== a.id));
    this.close();
  }

  close(): void {
    this.active.set(null);
    this.noteOpen.set(false);
    this.activeRoot = null;
    this.clearHint();
  }

  /**
   * The header button, as in Bluebook: with text selected it highlights it in yellow and opens
   * the toolbar; with the toolbar open it closes it; otherwise it says what to do.
   */
  fromButton(button: HTMLElement): void {
    const sel = this.selected();
    if (sel) {
      this.open(sel, null);
      this.setColor('yellow');
    } else if (this.active()) {
      this.close();
    } else {
      const r = button.getBoundingClientRect();
      const x = Math.min(Math.max((r.left + r.right) / 2, 180), window.innerWidth - 180);
      this.clearHint();
      this.hint.set({ x, y: r.bottom + 8 });
      this.hintTimer = setTimeout(() => this.hint.set(null), 2500);
    }
  }

  private clearHint(): void {
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = null;
    this.hint.set(null);
  }

  /** Highlight the selection, swallowing any highlight it overlaps (and keeping that one's note). */
  private create(a: ActiveHighlight, props: { color: HighlightColor; underline?: boolean }): void {
    let start = a.start;
    let end = a.end;
    let underline = !!props.underline;
    const notes: string[] = [];
    const keep: Highlight[] = [];
    for (const h of this.list(a.key)) {
      if (h.start < end && h.end > start) {
        start = Math.min(start, h.start);
        end = Math.max(end, h.end);
        if (h.underline) underline = true;
        if (h.note) notes.push(h.note);
      } else {
        keep.push(h);
      }
    }
    const made: Highlight = { id: newId(), start, end, color: props.color };
    if (underline) made.underline = true;
    if (notes.length) made.note = notes.join('\n');
    this.store.setHighlights(a.key, [...keep, made].sort((x, y) => x.start - y.start));
    getSelection()?.removeAllRanges();
    this.active.set({ ...a, id: made.id, start, end });
  }

  private patch(a: ActiveHighlight, change: Partial<Pick<Highlight, 'color' | 'underline' | 'note'>>): void {
    this.store.setHighlights(
      a.key,
      this.list(a.key).map((h) => {
        if (h.id !== a.id) return h;
        const next: Highlight = { ...h, ...change };
        if (!next.underline) delete next.underline;
        if (!next.note) delete next.note;
        return next;
      }),
    );
  }

  private open(at: Hit, id: string | null): void {
    this.noteOpen.set(false);
    this.clearHint();
    this.activeRoot = at.root;
    const anchor = rectOf(at.rect);
    this.active.set({ key: at.key, id, start: at.start, end: at.end, anchor, ...this.place(anchor) });
  }

  /** Centred below the anchor, or above it when there is no room below, and kept on screen. */
  private place(anchor: Anchor): { x: number; top: number; above: boolean } {
    const height = this.noteOpen() ? 210 : 56;
    const half = this.noteOpen() ? 160 : 140;
    const x = Math.min(Math.max((anchor.left + anchor.right) / 2, half + 8), window.innerWidth - half - 8);
    const above = anchor.bottom + 12 + height > window.innerHeight && anchor.top - 12 - height > 0;
    return { x, top: above ? anchor.top - 12 : anchor.bottom + 12, above };
  }

  /** Follow the anchor after a scroll, a resize or a change of size; never closes. */
  private reposition(): void {
    const a = this.active();
    if (!a) return;
    const anchor = rectOf(this.anchorRect(a) ?? a.anchor);
    this.active.set({ ...a, anchor, ...this.place(anchor) });
  }

  private anchorRect(a: ActiveHighlight): Anchor | null {
    if (a.id) return this.marksRect(a.key, a.id);
    const sel = getSelection();
    return sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
  }

  /** The box around a highlight's painted marks, in the root it was opened in when there is one. */
  private marksRect(key: string, id: string, prefer: HTMLElement | null = this.activeRoot): Anchor | null {
    const roots =
      prefer && this.roots.get(prefer)?.() === key
        ? [prefer]
        : [...this.roots.keys()].filter((r) => this.roots.get(r)?.() === key);
    const rects: DOMRect[] = [];
    for (const root of roots) {
      root.querySelectorAll(MARK + '[data-hl-id="' + id + '"]').forEach((m) => {
        const r = m.getBoundingClientRect();
        if (r.width || r.height) rects.push(r);
      });
    }
    if (!rects.length) return null;
    return {
      top: Math.min(...rects.map((r) => r.top)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
      left: Math.min(...rects.map((r) => r.left)),
      right: Math.max(...rects.map((r) => r.right)),
    };
  }

  /** The current selection, if it lies in a root. */
  private selected(): Hit | null {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    for (const [root, fn] of this.roots) {
      const key = fn();
      if (!key) continue;
      const off = rangeOffsets(root, range);
      if (off) return { key, root, ...off, rect: range.getBoundingClientRect() };
    }
    return null;
  }

  private markAt(target: EventTarget | null): (Hit & { id: string }) | null {
    const mark = target instanceof Element ? target.closest(MARK) : null;
    if (!mark) return null;
    let root: HTMLElement | null = null;
    for (const r of this.roots.keys()) if (r.contains(mark)) root = r;
    const key = root ? (this.roots.get(root)?.() ?? null) : null;
    if (!root || !key) return null;
    const id = mark.getAttribute('data-hl-id');
    const h = this.list(key).find((x) => x.id === id);
    return h ? { key, root, start: h.start, end: h.end, id: h.id, rect: mark.getBoundingClientRect() } : null;
  }

  private keepsOpen(target: EventTarget | null): boolean {
    return target instanceof Element && !!target.closest(KEEP_OPEN);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.keepsOpen(e.target)) return;
    if (this.active() || this.hint()) this.close();
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (this.keepsOpen(e.target)) return;
    // Resolved now, not in the timeout: a repaint before it would detach the mark pressed.
    const mark = this.markAt(e.target);
    setTimeout(() => {
      const sel = this.selected();
      if (sel) this.open(sel, null);
      else if (mark) this.open({ ...mark, rect: this.marksRect(mark.key, mark.id, mark.root) ?? mark.rect }, mark.id);
    });
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && (this.active() || this.hint())) this.close();
  };

  private readonly onScroll = (): void => {
    const a = this.active();
    if (!a) return;
    if (!a.id && !this.selected()) this.close();
    else this.reposition();
  };

  private listen(on: boolean): void {
    if (on) {
      document.addEventListener('pointerdown', this.onPointerDown, true);
      document.addEventListener('pointerup', this.onPointerUp, true);
      document.addEventListener('keydown', this.onKeyDown);
      document.addEventListener('scroll', this.onScroll, true);
      window.addEventListener('resize', this.onScroll);
    } else {
      document.removeEventListener('pointerdown', this.onPointerDown, true);
      document.removeEventListener('pointerup', this.onPointerUp, true);
      document.removeEventListener('keydown', this.onKeyDown);
      document.removeEventListener('scroll', this.onScroll, true);
      window.removeEventListener('resize', this.onScroll);
      this.close();
    }
  }
}

/**
 * Marks an element as somewhere highlights can be made, kept under the key it is given
 * (`<questionId>:passage` or `<questionId>:stem`), and repaints them after every render of it.
 */
@Directive({ selector: '[appHighlightRoot]' })
export class HighlightRoot {
  readonly key = input.required<string>({ alias: 'appHighlightRoot' });
  private readonly hl = inject(ExamHighlighter);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** RichContent replaces its HTML whenever its content changes, wiping the marks: repaint then. */
  private readonly observer = new MutationObserver(() => this.paint());
  /** The key last painted; null until the first render, so the service never reads an unbound input. */
  private bound: string | null = null;

  constructor() {
    this.hl.register(this.host, () => this.bound);
    afterRenderEffect(() => {
      const key = this.key();
      this.hl.list(key);
      this.hl.activeId();
      untracked(() => {
        const prev = this.bound;
        this.bound = key;
        if (prev !== null && prev !== key) this.hl.release(prev);
        this.paint();
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.observer.disconnect();
      this.hl.unregister(this.host);
    });
  }

  private paint(): void {
    const key = this.bound;
    this.observer.disconnect(); // also drops queued records, so our own edits never loop back
    clearMarks(this.host);
    if (key) applyMarks(this.host, this.hl.list(key), this.hl.activeId());
    this.observer.observe(this.host, { childList: true, subtree: true, characterData: true });
  }
}

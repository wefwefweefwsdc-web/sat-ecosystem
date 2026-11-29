import { Component, ElementRef, ViewEncapsulation, afterRenderEffect, inject, viewChild } from '@angular/core';
import { StickyNote, Trash2, Underline } from 'lucide';
import type { HighlightColor } from '@core/exam';
import { Icon } from '@ui';
import { cn } from '../../lib/utils';
import { ExamHighlighter } from './highlighter';

const COLORS: { id: HighlightColor; label: string }[] = [
  { id: 'yellow', label: 'Yellow highlight' },
  { id: 'blue', label: 'Blue highlight' },
  { id: 'pink', label: 'Pink highlight' },
];

/**
 * Bluebook's Highlights & Notes toolbar, floating at the selection or at the highlight it was
 * opened for. Fixed to the viewport, so it must not sit inside a transformed ancestor; sized in px
 * so the exam's zoom does not scale it.
 */
@Component({
  selector: 'app-highlight-toolbar',
  imports: [Icon],
  host: { class: 'contents' },
  // Global on purpose: the marks are painted into RichContent's innerHTML, outside this view, where
  // emulated scoping cannot reach. Kept here rather than in styles.css so the rules ship with the lazy
  // exam chunks instead of the initial bundle, and so Tailwind cannot purge the class names that are
  // only ever built at runtime (bb-hl-yellow, bb-hl-swatch-pink, ...). Angular adds them to the
  // document when the toolbar is created, alongside the roots that paint the marks.
  encapsulation: ViewEncapsulation.None,
  styles: `
    mark.bb-hl { color: inherit; border-radius: 2px; padding: 0; cursor: pointer; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    mark.bb-hl.bb-hl-yellow { background-color: rgba(253, 224, 71, 0.55); }
    mark.bb-hl.bb-hl-blue { background-color: rgba(147, 197, 253, 0.6); }
    mark.bb-hl.bb-hl-pink { background-color: rgba(249, 168, 212, 0.6); }
    mark.bb-hl.bb-hl-u { text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 3px; text-decoration-color: hsl(var(--exam-ink, 0 0% 10%)); }
    mark.bb-hl.bb-hl-on { box-shadow: 0 0 0 2px hsl(var(--exam-accent, 152 45% 24%) / 0.55); }
    mark.bb-hl.bb-hl-noted::after { content: ''; display: inline-block; width: 7px; height: 7px; margin-left: 3px; border-radius: 9999px; background: hsl(var(--exam-accent, 152 45% 24%)); vertical-align: super; }
    .bb-hl-bar { position: fixed; z-index: 60; transform: translateX(-50%); padding: 8px; border-radius: 12px; background: white; color: hsl(var(--exam-ink, 0 0% 10%)); border: 1px solid hsl(var(--exam-ink, 0 0% 10%) / 0.12); box-shadow: 0 12px 32px -8px rgb(0 0 0 / 0.3); font-size: 14px; line-height: 1.4; user-select: none; }
    .bb-hl-bar.above { transform: translate(-50%, -100%); }
    .bb-hl-bar::before { content: ''; position: absolute; left: 50%; top: -7px; width: 12px; height: 12px; background: white; border-left: 1px solid hsl(var(--exam-ink, 0 0% 10%) / 0.12); border-top: 1px solid hsl(var(--exam-ink, 0 0% 10%) / 0.12); transform: translateX(-50%) rotate(45deg); }
    .bb-hl-bar.above::before { top: auto; bottom: -7px; border-left: 0; border-top: 0; border-right: 1px solid hsl(var(--exam-ink, 0 0% 10%) / 0.12); border-bottom: 1px solid hsl(var(--exam-ink, 0 0% 10%) / 0.12); }
    .bb-hl-row { display: flex; align-items: center; gap: 6px; }
    .bb-hl-swatch { width: 24px; height: 24px; border-radius: 9999px; border: 1.5px solid hsl(var(--exam-ink, 0 0% 10%) / 0.25); }
    .bb-hl-swatch.on { box-shadow: 0 0 0 2px white, 0 0 0 4px hsl(var(--exam-ink, 0 0% 10%)); }
    .bb-hl-swatch-yellow { background: #fde047; }
    .bb-hl-swatch-blue { background: #93c5fd; }
    .bb-hl-swatch-pink { background: #f9a8d4; }
    .bb-hl-sep { width: 1px; height: 24px; margin: 0 2px; background: hsl(var(--exam-ink, 0 0% 10%) / 0.15); }
    .bb-hl-tool { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 8px; }
    .bb-hl-tool:hover { background: hsl(var(--exam-ink, 0 0% 10%) / 0.06); }
    .bb-hl-tool.on { background: hsl(var(--exam-ink, 0 0% 10%) / 0.1); }
    .bb-hl-note-input { display: block; width: 280px; margin-top: 8px; padding: 8px; border-radius: 8px; border: 1px solid hsl(var(--exam-ink, 0 0% 10%) / 0.25); background: white; color: inherit; font-size: 14px; resize: none; user-select: text; }
    .bb-hl-note-input:focus { outline: none; border-color: hsl(var(--exam-accent, 152 45% 24%)); box-shadow: 0 0 0 1px hsl(var(--exam-accent, 152 45% 24%)); }
    .bb-hl-note-text { max-width: 280px; margin-top: 8px; white-space: pre-wrap; font-size: 13px; color: hsl(var(--exam-ink, 0 0% 10%) / 0.8); }
    .bb-hl-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
    .bb-hl-btn { padding: 4px 12px; border-radius: 9999px; font-size: 13px; font-weight: 600; border: 1px solid hsl(var(--exam-ink, 0 0% 10%) / 0.3); }
    .bb-hl-btn.primary { background: hsl(var(--exam-accent, 152 45% 24%)); border-color: transparent; color: hsl(var(--exam-accent-fg, 0 0% 100%)); }
    .bb-hl-hint { position: fixed; z-index: 60; transform: translateX(-50%); padding: 6px 10px; border-radius: 8px; background: hsl(var(--exam-ink, 0 0% 10%)); color: white; font-size: 13px; white-space: nowrap; pointer-events: none; }
  `,
  template: `
    @if (hl.active(); as a) {
      <div
        class="bb-hl-bar"
        [class.above]="a.above"
        [style.left.px]="a.x"
        [style.top.px]="a.top"
        role="toolbar"
        aria-label="Highlights and notes"
      >
        <div class="bb-hl-row">
          @for (c of colors; track c.id) {
            <button
              type="button"
              [class]="swatchClass(c.id)"
              [attr.aria-label]="c.label"
              [attr.aria-pressed]="hl.current()?.color === c.id"
              [title]="c.label"
              (mousedown)="$event.preventDefault()"
              (click)="hl.setColor(c.id)"
            ></button>
          }
          <span class="bb-hl-sep" aria-hidden="true"></span>
          <button
            type="button"
            [class]="toolClass(!!hl.current()?.underline)"
            aria-label="Underline"
            title="Underline"
            [attr.aria-pressed]="!!hl.current()?.underline"
            (mousedown)="$event.preventDefault()"
            (click)="hl.toggleUnderline()"
          >
            <svg [appIcon]="UnderlineIcon" class="w-4 h-4"></svg>
          </button>
          <button
            type="button"
            [class]="toolClass(hl.noteOpen())"
            aria-label="Add a note"
            title="Add a note"
            (mousedown)="$event.preventDefault()"
            (click)="hl.openNote()"
          >
            <svg [appIcon]="NoteIcon" class="w-4 h-4"></svg>
          </button>
          @if (a.id) {
            <button
              type="button"
              class="bb-hl-tool"
              aria-label="Delete highlight"
              title="Delete highlight"
              (mousedown)="$event.preventDefault()"
              (click)="hl.remove()"
            >
              <svg [appIcon]="TrashIcon" class="w-4 h-4"></svg>
            </button>
          }
        </div>
        @if (hl.noteOpen()) {
          <textarea
            #note
            class="bb-hl-note-input"
            rows="3"
            maxlength="1000"
            placeholder="Type your note"
            aria-label="Note"
            [value]="hl.current()?.note ?? ''"
          ></textarea>
          <div class="bb-hl-actions">
            @if (hl.current()?.note) {
              <button type="button" class="bb-hl-btn" (click)="hl.saveNote('')">Delete note</button>
            }
            <button type="button" class="bb-hl-btn" (click)="hl.cancelNote()">Cancel</button>
            <button type="button" class="bb-hl-btn primary" (click)="hl.saveNote(note.value)">Save</button>
          </div>
        } @else if (hl.current()?.note) {
          <p class="bb-hl-note-text">{{ hl.current()?.note }}</p>
        }
      </div>
    }
    @if (hl.hint(); as h) {
      <div class="bb-hl-hint" role="status" [style.left.px]="h.x" [style.top.px]="h.y">
        Select the text you want to highlight or annotate.
      </div>
    }
  `,
})
export class HighlightToolbar {
  protected readonly hl = inject(ExamHighlighter);
  protected readonly colors = COLORS;
  protected readonly UnderlineIcon = Underline;
  protected readonly NoteIcon = StickyNote;
  protected readonly TrashIcon = Trash2;
  private readonly noteBox = viewChild<ElementRef<HTMLTextAreaElement>>('note');

  constructor() {
    afterRenderEffect(() => {
      this.noteBox()?.nativeElement.focus();
    });
  }

  protected swatchClass(c: HighlightColor): string {
    return cn('bb-hl-swatch', 'bb-hl-swatch-' + c, this.hl.current()?.color === c && 'on');
  }

  protected toolClass(on: boolean): string {
    return cn('bb-hl-tool', on && 'on');
  }
}

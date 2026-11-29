import type { Signal } from '@angular/core';

export type HighlightColor = 'yellow' | 'blue' | 'pink';

/** One highlight, as character offsets into the text of the element it was made in. */
export interface Highlight {
  id: string;
  start: number;
  end: number;
  color: HighlightColor;
  underline?: boolean;
  note?: string;
}

/** Where highlights live: ExamStore on a real exam (persisted with it), memory on the guest trial. */
export interface HighlightStore {
  readonly highlights: Signal<Record<string, Highlight[]>>;
  setHighlights(key: string, list: Highlight[]): void;
}

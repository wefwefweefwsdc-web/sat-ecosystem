import { Component, computed, effect, input, model, output, signal, untracked } from '@angular/core';
import { Info, Loader2, Minus, Plus, Users } from 'lucide';
import type { MockSession } from '@core/tests';
import { DEFAULT_MAX_PARTICIPANTS, MAX_BULK_TITLES } from '@core/tests';
import { cn } from '@lib/utils';
import { Button, DIALOG, FORM, Icon, Input, Label, Switch, Textarea } from '@ui';

/**
 * The screen that opens when an admin adds a sitting: *who is sitting* and *how many seats*.
 *
 * Two modes behind one dialog. **One school** is the ordinary case — a title, a cap, a date.
 * **Many schools** is the 200-school case: paste the list, one school per line, and every line
 * becomes its own sitting with its own code under one shared cap. Editing an existing sitting
 * reuses the single-school half with the bulk toggle hidden, because a sitting's seat cap is
 * the thing an admin most often comes back to change.
 */

export interface MockSessionFormData {
  mode: 'single' | 'bulk';
  /** Single mode only. */
  title: string;
  /** Bulk mode only — one entry per non-empty pasted line, duplicates already dropped. */
  titles: string[];
  max_participants: number;
  scheduled_for: string | null;
  notes: string | null;
  /** Open the sitting the moment it exists, rather than leaving it a draft. */
  activate: boolean;
}

/** The three caps worth one click; anything else is typed. */
const CAP_PRESETS = [20, 30, 50];

@Component({
  selector: 'app-mock-session-dialog',
  imports: [Button, Icon, Input, Label, Switch, Textarea, ...DIALOG, ...FORM],
  host: { class: 'contents' },
  template: `
    <app-dialog [(open)]="open" class="sm:max-w-[560px]">
      <div appDialogHeader>
        <h2 appDialogTitle class="text-xl">
          {{ isEditing() ? 'Edit sitting' : bulk() ? 'Add many schools' : 'New sitting' }}
        </h2>
        <p appDialogDescription>
          {{
            isEditing()
              ? 'Change the name, the seat cap or the date of this sitting.'
              : bulk()
                ? 'One school per line. Each gets its own access code and its own results sheet.'
                : 'Name the school and set how many pupils may take a seat with this code.'
          }}
        </p>
      </div>

      <form class="space-y-5" (submit)="handleSubmit($event)">
        @if (!isEditing()) {
          <div class="flex items-center justify-between rounded-lg border bg-muted/30 px-3 py-2.5">
            <div class="space-y-0.5">
              <div class="text-sm font-medium">Paste a list of schools</div>
              <div class="text-xs text-muted-foreground">
                Creates one sitting and one code per line
              </div>
            </div>
            <app-switch [checked]="bulk()" (checkedChange)="bulk.set($event)" />
          </div>
        }

        @if (bulk() && !isEditing()) {
          <div appFormItem class="space-y-2">
            <label appLabel class="text-sm font-semibold">Schools</label>
            <textarea
              appTextarea
              rows="8"
              class="font-mono text-sm"
              placeholder="234th school&#10;Namangan lyceum No. 2&#10;Presidential school, Nukus"
              [value]="titlesText()"
              (input)="titlesText.set($any($event.target).value)"
            ></textarea>
            <p appFormDescription class="text-xs">
              {{ bulkSummary() }}
            </p>
            @if (bulkError()) {
              <p appFormMessage>{{ bulkError() }}</p>
            }
          </div>
        } @else {
          <div appFormItem class="space-y-2">
            <label appLabel class="text-sm font-semibold">Sitting title</label>
            <input
              appInput
              placeholder="234th school"
              [value]="title()"
              (input)="title.set($any($event.target).value)"
            />
            <p appFormDescription class="text-xs">
              This is the heading printed on the school's results sheet.
            </p>
            @if (titleError()) {
              <p appFormMessage>{{ titleError() }}</p>
            }
          </div>
        }

        <!-- Maximum participants -->
        <div appFormItem class="space-y-2">
          <label appLabel class="text-sm font-semibold flex items-center gap-2">
            <svg [appIcon]="Users" class="w-4 h-4 text-muted-foreground"></svg>
            Maximum participants
          </label>
          <div class="flex items-center gap-2">
            <button
              appButton
              type="button"
              variant="outline"
              size="icon"
              class="h-10 w-10 shrink-0"
              [disabled]="maxParticipants() <= 1"
              (click)="step(-1)"
            >
              <svg [appIcon]="Minus" class="w-4 h-4"></svg>
            </button>
            <input
              appInput
              type="number"
              min="1"
              class="h-10 w-24 text-center text-lg font-semibold"
              [value]="maxParticipants()"
              (input)="setMax($any($event.target).value)"
            />
            <button
              appButton
              type="button"
              variant="outline"
              size="icon"
              class="h-10 w-10 shrink-0"
              (click)="step(1)"
            >
              <svg [appIcon]="Plus" class="w-4 h-4"></svg>
            </button>
            <div class="flex items-center gap-1.5 ml-1">
              @for (preset of capPresets; track preset) {
                <button type="button" [class]="presetClass(preset)" (click)="maxParticipants.set(preset)">
                  {{ preset }}
                </button>
              }
            </div>
          </div>
          @if (capError()) {
            <p appFormMessage>{{ capError() }}</p>
          } @else {
            <p appFormDescription class="text-xs">
              {{ capHint() }}
            </p>
          }
        </div>

        <!-- Date and notes -->
        <div class="grid grid-cols-2 gap-3">
          <div appFormItem class="space-y-2">
            <label appLabel class="text-sm font-semibold">Date (optional)</label>
            <input
              appInput
              type="date"
              class="h-10"
              [value]="scheduledFor()"
              (input)="scheduledFor.set($any($event.target).value)"
            />
          </div>
          @if (!bulk() || isEditing()) {
            <div appFormItem class="space-y-2">
              <label appLabel class="text-sm font-semibold">Notes (optional)</label>
              <input
                appInput
                class="h-10"
                placeholder="Proctor, room, contact"
                [value]="notes()"
                (input)="notes.set($any($event.target).value)"
              />
            </div>
          }
        </div>

        @if (!isEditing()) {
          <div class="flex items-center justify-between rounded-lg border px-3 py-2.5">
            <div class="space-y-0.5">
              <div class="text-sm font-medium">Open straight away</div>
              <div class="text-xs text-muted-foreground">
                Pupils can use the code as soon as it exists
              </div>
            </div>
            <app-switch [checked]="activate()" (checkedChange)="activate.set($event)" />
          </div>
        }

        @if (isEditing() && editSeatsTaken() > 0) {
          <p class="flex items-start gap-2 text-xs text-muted-foreground">
            <svg [appIcon]="Info" class="w-4 h-4 shrink-0 mt-0.5"></svg>
            {{ editSeatsTaken() }} pupils have already taken a seat, so the cap cannot go below
            that number.
          </p>
        }

        <div appDialogFooter>
          <button appButton type="button" variant="outline" (click)="open.set(false)">Cancel</button>
          <button appButton type="submit" class="min-w-[140px]" [disabled]="submitting()">
            @if (submitting()) {
              <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
            }
            {{ submitLabel() }}
          </button>
        </div>
      </form>
    </app-dialog>
  `,
})
export class MockSessionDialog {
  readonly open = model(false);
  /** Non-null puts the dialog in edit mode: same fields, no bulk half, no activate switch. */
  readonly session = input<MockSession | null>(null);
  /**
   * Which half a *fresh* dialog opens on. The parent has two buttons — "New sitting" and
   * "Paste a list of schools" — and they are the same dialog with this flag flipped.
   */
  readonly initialBulk = input(false);
  /** Flipped back to false by the parent once the request has finished. */
  readonly submitting = input(false);
  readonly sessionSubmit = output<MockSessionFormData>();

  protected readonly Info = Info;
  protected readonly Loader2 = Loader2;
  protected readonly Minus = Minus;
  protected readonly Plus = Plus;
  protected readonly Users = Users;

  protected readonly capPresets = CAP_PRESETS;

  protected readonly bulk = signal(false);
  protected readonly title = signal('');
  protected readonly titlesText = signal('');
  protected readonly maxParticipants = signal(DEFAULT_MAX_PARTICIPANTS);
  protected readonly scheduledFor = signal('');
  protected readonly notes = signal('');
  protected readonly activate = signal(true);

  protected readonly titleError = signal<string | null>(null);
  protected readonly bulkError = signal<string | null>(null);
  protected readonly capError = signal<string | null>(null);

  protected readonly isEditing = computed(() => this.session() !== null);
  protected readonly editSeatsTaken = computed(() => this.session()?.seats_taken ?? 0);

  /**
   * The pasted list, cleaned: blank lines dropped, whitespace trimmed, and a school named
   * twice counted once — pasting from a spreadsheet duplicates rows more often than not, and
   * two sittings with the same heading print two indistinguishable sheets.
   */
  protected readonly parsedTitles = computed(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of this.titlesText().split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line.slice(0, 255));
    }
    return out;
  });

  protected readonly bulkSummary = computed(() => {
    const count = this.parsedTitles().length;
    if (count === 0) return 'One school per line.';
    const seats = count * this.maxParticipants();
    return (
      count +
      (count === 1 ? ' sitting will be created' : ' sittings will be created') +
      ' — ' +
      seats +
      ' seats in total.'
    );
  });

  protected readonly capHint = computed(() => {
    if (this.bulk() && !this.isEditing()) return 'Every sitting in the list gets this same cap.';
    return 'Once this many pupils have joined, the code stops letting anyone else in.';
  });

  protected readonly submitLabel = computed(() => {
    if (this.isEditing()) return 'Save changes';
    if (!this.bulk()) return 'Create sitting';
    const count = this.parsedTitles().length;
    return count > 1 ? 'Create ' + count + ' sittings' : 'Create sitting';
  });

  constructor() {
    // Opening the dialog on an existing sitting fills the form from it; opening it on nothing
    // clears whatever the previous sitting left behind.
    effect(() => {
      const open = this.open();
      const session = this.session();
      untracked(() => {
        if (!open) return;
        this.clearErrors();
        if (session) {
          this.bulk.set(false);
          this.title.set(session.title);
          this.maxParticipants.set(session.max_participants);
          this.scheduledFor.set(dateInputValue(session.scheduled_for));
          this.notes.set(session.notes ?? '');
        } else {
          this.reset();
          this.bulk.set(this.initialBulk());
        }
      });
    });
  }

  protected step(delta: number): void {
    const next = this.maxParticipants() + delta;
    this.maxParticipants.set(Math.max(1, next));
    if (this.capError()) this.capError.set(null);
  }

  protected setMax(value: string): void {
    this.maxParticipants.set(parseInt(value, 10) || 0);
    if (this.capError()) this.capError.set(null);
  }

  protected presetClass(preset: number): string {
    return cn(
      'h-8 px-2.5 rounded-md border text-xs font-medium transition-colors',
      this.maxParticipants() === preset
        ? 'border-primary bg-primary/10 text-primary'
        : 'border-border text-muted-foreground hover:border-muted-foreground/40',
    );
  }

  protected handleSubmit(event: Event): void {
    event.preventDefault();
    this.clearErrors();

    const bulk = this.bulk() && !this.isEditing();
    const titles = this.parsedTitles();
    const title = this.title().trim();

    if (bulk) {
      if (titles.length === 0) {
        this.bulkError.set('Type at least one school name.');
        return;
      }
      if (titles.length > MAX_BULK_TITLES) {
        this.bulkError.set('At most ' + MAX_BULK_TITLES + ' schools at a time.');
        return;
      }
    } else if (!title) {
      this.titleError.set('Give this sitting a name — the school, for instance.');
      return;
    }

    const cap = this.maxParticipants();
    if (!Number.isFinite(cap) || cap < 1) {
      this.capError.set('At least one seat.');
      return;
    }
    if (cap > 2000) {
      this.capError.set('At most 2000 seats in one sitting.');
      return;
    }
    if (this.isEditing() && cap < this.editSeatsTaken()) {
      this.capError.set(this.editSeatsTaken() + ' pupils have already joined this sitting.');
      return;
    }

    const notes = this.notes().trim();
    this.sessionSubmit.emit({
      mode: bulk ? 'bulk' : 'single',
      title,
      titles,
      max_participants: cap,
      scheduled_for: this.scheduledFor() ? this.scheduledFor() : null,
      notes: notes ? notes : null,
      activate: this.isEditing() ? false : this.activate(),
    });
  }

  /** Called by the parent after a successful create, so the next one starts blank. */
  reset(): void {
    this.bulk.set(false);
    this.title.set('');
    this.titlesText.set('');
    this.maxParticipants.set(DEFAULT_MAX_PARTICIPANTS);
    this.scheduledFor.set('');
    this.notes.set('');
    this.activate.set(true);
    this.clearErrors();
  }

  private clearErrors(): void {
    this.titleError.set(null);
    this.bulkError.set(null);
    this.capError.set(null);
  }
}

/** `<input type="date">` wants `YYYY-MM-DD`; the API sends a full ISO timestamp. */
function dateInputValue(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return date.getFullYear() + '-' + month + '-' + day;
}

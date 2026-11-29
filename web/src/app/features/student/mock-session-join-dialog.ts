import {
  Component,
  computed,
  effect,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { CalendarDays, Loader2, Users } from 'lucide';
import type { MockSessionPreview } from '@core/tests';
import { Button, DIALOG, FORM, Icon, Input, Label } from '@ui';

/**
 * The one screen between typing a sitting code and starting the exam.
 *
 * A sitting is a named school on a named day with a fixed number of seats, so before anything
 * starts the pupil is shown which sitting they are about to join and asked for the name that
 * will be printed on that school's results sheet. Nothing here is a security boundary — the
 * seat is claimed by the server when **Join sitting** is pressed, and only then, and a pupil
 * whose code is spent is refused by POST /attempts however they get there. This screen is the
 * honest version of that refusal, so the second attempt dies at the code rather than at Start.
 *
 * Legacy single codes do reach this screen — the migration turned every `tests.mock_code` into
 * a sitting, so they resolve here like any other. They are deliberately never spent, though: a
 * standing class code a teacher printed months ago has to keep working every revision week, so
 * the server exempts them and this screen simply never shows the spent copy for one.
 */
@Component({
  selector: 'app-mock-session-join-dialog',
  imports: [Button, Icon, Input, Label, ...DIALOG, ...FORM],
  host: { class: 'contents' },
  template: `
    <app-dialog [(open)]="open" class="sm:max-w-md">
      <div appDialogHeader>
        <h2 appDialogTitle class="text-xl">{{ title() }}</h2>
        <p appDialogDescription>{{ blurb() }}</p>
      </div>

      @if (preview(); as session) {
        <form class="space-y-4" (submit)="handleSubmit($event)">
          <div class="rounded-xl border bg-muted/30 px-4 py-3 space-y-1.5">
            <div class="text-base font-semibold">{{ session.session_title }}</div>
            <div class="text-sm text-muted-foreground">{{ session.test_title }}</div>
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
              <span class="flex items-center gap-1.5">
                <svg [appIcon]="Users" class="w-3.5 h-3.5"></svg>
                {{ session.seats_taken }} of {{ session.max_participants }} seats taken
              </span>
              @if (sittingDate(); as date) {
                <span class="flex items-center gap-1.5">
                  <svg [appIcon]="CalendarDays" class="w-3.5 h-3.5"></svg>
                  {{ date }}
                </span>
              }
            </div>
            @if (session.already_submitted) {
              <p class="pt-1 text-xs font-medium text-muted-foreground">
                You handed this paper in already. The code will not open it a second time.
              </p>
            } @else if (!session.already_joined && session.seats_left <= 0) {
              <p class="pt-1 text-xs font-medium text-destructive">
                Every seat in this sitting is taken. Ask your proctor before you go on.
              </p>
            }
          </div>

          @if (!session.already_submitted) {
          <div appFormItem class="space-y-2">
            <label appLabel for="sitting-name" class="text-sm font-semibold">Your full name</label>
            <input
              appInput
              id="sitting-name"
              autocomplete="name"
              placeholder="Familiya Ism"
              [value]="name()"
              [disabled]="submitting()"
              (input)="name.set($any($event.target).value)"
            />
            <p appFormDescription class="text-xs">
              This is the name that will appear on your school's results sheet.
            </p>
          </div>
          }

          @if (error()) {
            <p class="text-sm text-destructive">{{ error() }}</p>
          }

          <div class="flex gap-2 pt-1">
            @if (session.already_submitted) {
              <button appButton type="button" class="flex-1" (click)="open.set(false)">Close</button>
            } @else {
              <button
                appButton
                type="button"
                variant="outline"
                class="flex-1"
                [disabled]="submitting()"
                (click)="open.set(false)"
              >
                Cancel
              </button>
              <button appButton type="submit" class="flex-1 gap-2" [disabled]="submitting() || !name().trim()">
                @if (submitting()) {
                  <svg [appIcon]="Loader2" class="w-4 h-4 animate-spin"></svg>
                }
                {{ session.already_joined ? 'Continue' : 'Join sitting' }}
              </button>
            }
          </div>
        </form>
      }
    </app-dialog>
  `,
})
export class MockSessionJoinDialog {
  readonly open = model(false);
  readonly preview = input<MockSessionPreview | null>(null);
  /** The account's own name, used until the pupil types something else. */
  readonly accountName = input('');
  readonly submitting = input(false);
  /** The server's own words on a refusal — "This sitting is full…" is shown verbatim. */
  readonly error = input('');

  /** Carries the name the pupil settled on; the parent claims the seat. */
  readonly joinSitting = output<string>();

  protected readonly CalendarDays = CalendarDays;
  protected readonly Loader2 = Loader2;
  protected readonly Users = Users;

  protected readonly name = signal('');

  protected readonly title = computed(() => {
    const preview = this.preview();
    if (preview?.already_submitted) return 'You have already sat this';
    return preview?.already_joined ? 'Your sitting' : 'Join this sitting';
  });

  protected readonly blurb = computed(() => {
    const preview = this.preview();
    if (preview?.already_submitted) {
      return "Your result is on your school's results sheet, and in your own test history.";
    }
    return preview?.already_joined
      ? 'You already have a seat here. Check your name, then carry on.'
      : 'Check this is your school, then put your name on the results sheet.';
  });

  constructor() {
    // A pupil who has already joined sees the name the roster holds, not their account name:
    // the proctor may have corrected it, and that correction is what gets printed.
    effect(() => {
      const open = this.open();
      const preview = this.preview();
      const accountName = this.accountName();
      untracked(() => {
        if (!open) return;
        this.name.set(preview?.display_name?.trim() || accountName);
      });
    });
  }

  protected sittingDate(): string | null {
    const iso = this.preview()?.scheduled_for;
    if (!iso) return null;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }

  protected handleSubmit(event: Event): void {
    event.preventDefault();
    if (this.preview()?.already_submitted) return;
    const name = this.name().trim();
    if (!name || this.submitting()) return;
    this.joinSitting.emit(name);
  }
}

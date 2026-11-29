import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import {
  Check,
  Copy,
  Download,
  ListPlus,
  Loader2,
  Lock,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  TriangleAlert,
  Users,
} from 'lucide';
import { MockSessionService, type MockSession, type MockSessionReport } from '@core/tests';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';
import { Badge, Button, DROPDOWN_MENU, Icon, Switch, ToastService } from '@ui';
import { printSittingReports } from '../mock-sessions/mock-session-report';
import { MockSessionDialog, type MockSessionFormData } from './mock-session-dialog';

/**
 * The sittings half of the Test Builder's Mock Test card.
 *
 * It fetches its own sittings and deliberately does **not** hang off the parent page's
 * `save()`: that reloads the whole test and re-applies every field, which would throw away
 * anything typed here mid-edit. The parent tells it which test it belongs to and nothing else.
 *
 * Rosters are fetched alongside the list rather than on the Report click. `window.open`
 * survives only inside the user's own gesture, so a fetch-then-print would be blocked as a
 * popup; the sheet has to be printable the instant the button is pressed. The "loaded at"
 * stamp under the print button is there because that trade means what prints is what was last
 * fetched, not what is live this second.
 */
@Component({
  selector: 'app-mock-sessions-panel',
  imports: [Badge, Button, Icon, Switch, ...DROPDOWN_MENU, MockSessionDialog],
  host: { class: 'block' },
  template: `
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <div class="text-xs font-semibold text-muted-foreground uppercase">
          Sittings
          @if (sessions().length) {
            <span class="ml-1 text-muted-foreground/70">({{ sessions().length }})</span>
          }
        </div>
        <button
          appButton
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          title="Reload sittings and rosters"
          [disabled]="loading()"
          (click)="load()"
        >
          <svg [appIcon]="RefreshCw" [class]="reloadClass()"></svg>
        </button>
      </div>

      @if (loading() && sessions().length === 0) {
        <div class="flex items-center gap-2 py-3 text-xs text-muted-foreground">
          <svg [appIcon]="Loader2" class="w-3.5 h-3.5 animate-spin"></svg>
          Loading sittings…
        </div>
      } @else if (sessions().length === 0) {
        <div class="rounded-lg border border-dashed px-3 py-4 text-center">
          <svg [appIcon]="Users" class="w-5 h-5 mx-auto text-muted-foreground/60"></svg>
          <p class="mt-2 text-xs text-muted-foreground">
            No sittings yet. One sitting is one school on one day, with its own code, its own
            seat limit and its own results sheet.
          </p>
        </div>
      } @else {
        <div class="space-y-1.5">
          @for (session of sessions(); track session.id) {
            <div [class]="rowClass(session)">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5">
                  <span class="text-sm font-medium truncate">{{ session.title }}</span>
                  <span appBadge [variant]="statusVariant(session)" class="shrink-0 text-[10px] px-1.5 py-0">
                    {{ statusLabel(session) }}
                  </span>
                </div>
                <div class="flex items-center gap-2 mt-1">
                  <button
                    type="button"
                    class="font-mono text-xs font-bold tracking-widest text-indigo-700 hover:text-indigo-900"
                    title="Copy code"
                    (click)="copy(session.code)"
                  >
                    {{ session.code }}
                    @if (copied() === session.code) {
                      <svg [appIcon]="Check" class="inline w-3 h-3 ml-0.5 text-emerald-600"></svg>
                    } @else {
                      <svg [appIcon]="Copy" class="inline w-3 h-3 ml-0.5 opacity-50"></svg>
                    }
                  </button>
                  <span class="text-xs text-muted-foreground">
                    {{ session.seats_taken }} / {{ session.max_participants }} seats
                  </span>
                  @if (session.submitted_count > 0) {
                    <span class="text-xs text-muted-foreground">
                      · {{ session.submitted_count }} done
                    </span>
                  }
                </div>
              </div>

              <div class="flex items-center gap-0.5 shrink-0">
                <button
                  appButton
                  variant="ghost"
                  size="icon"
                  class="h-7 w-7"
                  title="Print this school's results sheet"
                  [disabled]="!reportFor(session.id)"
                  (click)="printOne(session)"
                >
                  <svg [appIcon]="Download" class="w-3.5 h-3.5"></svg>
                </button>
                <app-dropdown-menu align="end" contentClass="w-52">
                  <button appDropdownTrigger appButton variant="ghost" size="icon" class="h-7 w-7">
                    <svg [appIcon]="MoreVertical" class="w-3.5 h-3.5"></svg>
                  </button>
                  <button type="button" appDropdownMenuItem class="w-full" (click)="edit(session)">
                    <svg [appIcon]="Pencil" class="w-4 h-4 mr-2"></svg> Edit name and seats
                  </button>
                  @if (session.status === 'draft') {
                    <button type="button" appDropdownMenuItem class="w-full" (click)="setStatus(session, 'active')">
                      <svg [appIcon]="Check" class="w-4 h-4 mr-2"></svg> Open sitting
                    </button>
                  }
                  @if (session.status !== 'closed') {
                    <button type="button" appDropdownMenuItem class="w-full" (click)="setStatus(session, 'closed')">
                      <svg [appIcon]="Lock" class="w-4 h-4 mr-2"></svg> Close sitting
                    </button>
                    <button type="button" appDropdownMenuItem class="w-full" (click)="regenerate(session)">
                      <svg [appIcon]="RefreshCw" class="w-4 h-4 mr-2"></svg> New code
                    </button>
                  }
                  <button type="button" appDropdownMenuItem class="w-full" (click)="refreshScores(session)">
                    <svg [appIcon]="RotateCcw" class="w-4 h-4 mr-2"></svg> Re-read scores
                  </button>
                  <app-dropdown-menu-separator />
                  <button type="button" appDropdownMenuItem class="w-full text-red-600" (click)="remove(session)">
                    <svg [appIcon]="Trash2" class="w-4 h-4 mr-2"></svg> Delete
                  </button>
                </app-dropdown-menu>
              </div>
            </div>
          }
        </div>
      }

      <div class="grid grid-cols-2 gap-2">
        <button appButton variant="outline" size="sm" class="gap-1.5" (click)="openCreate(false)">
          <svg [appIcon]="Plus" class="w-3.5 h-3.5"></svg> New sitting
        </button>
        <button appButton variant="outline" size="sm" class="gap-1.5" (click)="openCreate(true)">
          <svg [appIcon]="ListPlus" class="w-3.5 h-3.5"></svg> Paste schools
        </button>
      </div>

      @if (sessions().length > 0) {
        <div class="space-y-1">
          <button
            appButton
            variant="outline"
            size="sm"
            class="w-full gap-1.5"
            [disabled]="reports().length === 0"
            (click)="printAll()"
          >
            <svg [appIcon]="Download" class="w-3.5 h-3.5"></svg>
            Download all results ({{ reports().length }})
          </button>
          @if (loadedAt(); as stamp) {
            <p class="text-[10px] text-center text-muted-foreground">
              Rosters loaded at {{ stamp }} — reload for newer scores
            </p>
          }
        </div>
      }

      <!-- The hard gate -->
      <div class="pt-3 border-t space-y-2">
        <div class="flex items-center justify-between">
          <div class="space-y-0.5 pr-2">
            <div class="text-sm font-medium">Require a sitting code</div>
            <div class="text-xs text-muted-foreground">
              Only pupils holding a seat may start this test
            </div>
          </div>
          <app-switch
            [checked]="requiresSession()"
            [disabled]="savingGate()"
            (checkedChange)="setGate($event)"
          />
        </div>
        @if (requiresSession()) {
          <p class="flex items-start gap-1.5 rounded-md bg-amber-50 border border-amber-200 px-2 py-1.5 text-[11px] text-amber-800">
            <svg [appIcon]="TriangleAlert" class="w-3.5 h-3.5 shrink-0 mt-px"></svg>
            The phone app knows nothing about sittings, so nobody can start this test from it
            while the gate is on.
          </p>
        }
      </div>
    </div>

    <app-mock-session-dialog
      [(open)]="dialogOpen"
      [session]="editing()"
      [initialBulk]="dialogBulk()"
      [submitting]="submitting()"
      (sessionSubmit)="submit($event)"
    />
  `,
})
export class MockSessionsPanel {
  /** The test these sittings belong to. Absent while the builder is still on an unsaved test. */
  readonly testId = input.required<number>();

  private readonly sessionsApi = inject(MockSessionService);
  private readonly toast = inject(ToastService);

  protected readonly Check = Check;
  protected readonly Copy = Copy;
  protected readonly Download = Download;
  protected readonly ListPlus = ListPlus;
  protected readonly Loader2 = Loader2;
  protected readonly Lock = Lock;
  protected readonly MoreVertical = MoreVertical;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly RefreshCw = RefreshCw;
  protected readonly RotateCcw = RotateCcw;
  protected readonly Trash2 = Trash2;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly Users = Users;

  protected readonly sessions = signal<MockSession[]>([]);
  protected readonly reports = signal<MockSessionReport[]>([]);
  protected readonly loadedAt = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly submitting = signal(false);
  protected readonly copied = signal<string | null>(null);

  protected readonly requiresSession = signal(false);
  protected readonly savingGate = signal(false);

  protected readonly dialogOpen = signal(false);
  protected readonly dialogBulk = signal(false);
  protected readonly editing = signal<MockSession | null>(null);

  protected readonly reloadClass = computed(() =>
    cn('w-3.5 h-3.5', this.loading() && 'animate-spin'),
  );

  constructor() {
    effect(() => {
      this.testId();
      untracked(() => this.load());
    });
  }

  protected load(): void {
    const testId = this.testId();
    if (!testId) return;
    this.loading.set(true);
    this.sessionsApi.list(testId).subscribe({
      next: (res) => {
        this.loading.set(false);
        this.sessions.set(res.items);
        if (res.items.length > 0) this.loadReports(testId);
        else this.reports.set([]);
      },
      error: () => this.loading.set(false),
    });
    this.sessionsApi.requiresSession(testId).subscribe({
      next: (res) => this.requiresSession.set(res.requires_mock_session),
      error: () => undefined,
    });
  }

  private loadReports(testId: number): void {
    this.sessionsApi.reports(testId).subscribe({
      next: (res) => {
        this.reports.set(res.reports);
        this.loadedAt.set(
          new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        );
      },
      error: () => undefined,
    });
  }

  protected reportFor(sessionId: number): MockSessionReport | undefined {
    return this.reports().find((r) => r.session.id === sessionId);
  }

  protected printOne(session: MockSession): void {
    const report = this.reportFor(session.id);
    if (!report) return;
    printSittingReports([report]);
  }

  protected printAll(): void {
    const reports = this.reports();
    if (reports.length === 0) return;
    printSittingReports(reports);
  }

  protected openCreate(bulk: boolean): void {
    this.editing.set(null);
    this.dialogBulk.set(bulk);
    this.dialogOpen.set(true);
  }

  protected edit(session: MockSession): void {
    this.editing.set(session);
    this.dialogBulk.set(false);
    this.dialogOpen.set(true);
  }

  protected submit(data: MockSessionFormData): void {
    const testId = this.testId();
    const editing = this.editing();
    this.submitting.set(true);

    const done = (message: string) => {
      this.submitting.set(false);
      this.dialogOpen.set(false);
      this.editing.set(null);
      this.toast.toast({ title: message });
      this.load();
    };
    const failed = (error: unknown, fallback: string) => {
      this.submitting.set(false);
      this.toast.toast({
        title: 'Error',
        description: apiErrorMessage(error, fallback),
        variant: 'destructive',
      });
    };

    if (editing) {
      this.sessionsApi
        .update(editing.id, {
          title: data.title,
          max_participants: data.max_participants,
          scheduled_for: data.scheduled_for,
          notes: data.notes,
        })
        .subscribe({
          next: () => done('Sitting updated'),
          error: (error) => failed(error, 'Failed to update the sitting'),
        });
      return;
    }

    if (data.mode === 'bulk') {
      this.sessionsApi
        .createBulk({
          test_id: testId,
          titles: data.titles,
          max_participants: data.max_participants,
          scheduled_for: data.scheduled_for,
          activate: data.activate,
        })
        .subscribe({
          next: (res) => done(res.created.length + ' sittings created'),
          error: (error) => failed(error, 'Failed to create the sittings'),
        });
      return;
    }

    this.sessionsApi
      .create({
        test_id: testId,
        title: data.title,
        max_participants: data.max_participants,
        scheduled_for: data.scheduled_for,
        notes: data.notes,
        activate: data.activate,
      })
      .subscribe({
        next: (created) => done('Sitting created — code ' + created.code),
        error: (error) => failed(error, 'Failed to create the sitting'),
      });
  }

  protected setStatus(session: MockSession, status: 'active' | 'closed'): void {
    if (status === 'closed' && session.seats_taken > 0) {
      const message =
        'Close "' +
        session.title +
        '"? Anyone who joined but has not finished is marked absent, and the code stops working.';
      if (!confirm(message)) return;
    }
    this.sessionsApi.update(session.id, { status }).subscribe({
      next: () => {
        this.toast.toast({ title: status === 'active' ? 'Sitting opened' : 'Sitting closed' });
        this.load();
      },
      error: (error) =>
        this.toast.toast({
          title: 'Error',
          description: apiErrorMessage(error, 'Failed to change the sitting'),
          variant: 'destructive',
        }),
    });
  }

  protected regenerate(session: MockSession): void {
    if (!confirm('Replace the code for "' + session.title + '"? The old one stops working.')) return;
    this.sessionsApi.regenerateCode(session.id).subscribe({
      next: (updated) => {
        this.toast.toast({ title: 'New code', description: updated.code });
        this.load();
      },
      error: (error) =>
        this.toast.toast({
          title: 'Error',
          description: apiErrorMessage(error, 'Failed to generate a new code'),
          variant: 'destructive',
        }),
    });
  }

  /** For a pupil whose attempt finished while the write-back was not reaching the roster. */
  protected refreshScores(session: MockSession): void {
    this.sessionsApi.refreshScores(session.id).subscribe({
      next: (res) => {
        this.toast.toast({
          title: res.updated > 0 ? res.updated + ' results updated' : 'Nothing new to read',
        });
        this.load();
      },
      error: (error) =>
        this.toast.toast({
          title: 'Error',
          description: apiErrorMessage(error, 'Failed to re-read the scores'),
          variant: 'destructive',
        }),
    });
  }

  protected remove(session: MockSession): void {
    if (!confirm('Delete "' + session.title + '"? This cannot be undone.')) return;
    this.sessionsApi.remove(session.id).subscribe({
      next: () => {
        this.toast.toast({ title: 'Sitting deleted' });
        this.load();
      },
      error: (error) =>
        this.toast.toast({
          title: 'Cannot delete',
          description: apiErrorMessage(error, 'Failed to delete the sitting'),
          variant: 'destructive',
        }),
    });
  }

  protected setGate(value: boolean): void {
    const testId = this.testId();
    const previous = this.requiresSession();
    this.requiresSession.set(value);
    this.savingGate.set(true);
    this.sessionsApi.setRequiresSession(testId, value).subscribe({
      next: (res) => {
        this.savingGate.set(false);
        this.requiresSession.set(res.requires_mock_session);
      },
      error: (error) => {
        this.savingGate.set(false);
        this.requiresSession.set(previous);
        this.toast.toast({
          title: 'Error',
          description: apiErrorMessage(error, 'Failed to change the setting'),
          variant: 'destructive',
        });
      },
    });
  }

  protected copy(code: string): void {
    void navigator.clipboard.writeText(code);
    this.copied.set(code);
    setTimeout(() => {
      if (this.copied() === code) this.copied.set(null);
    }, 1500);
  }

  protected statusLabel(session: MockSession): string {
    if (session.status === 'draft') return 'Draft';
    if (session.status === 'closed') return 'Closed';
    return session.seats_left <= 0 ? 'Full' : 'Open';
  }

  protected statusVariant(session: MockSession): 'default' | 'secondary' | 'outline' {
    if (session.status === 'active') return session.seats_left <= 0 ? 'secondary' : 'default';
    return session.status === 'draft' ? 'outline' : 'secondary';
  }

  protected rowClass(session: MockSession): string {
    return cn(
      'flex items-center gap-2 rounded-lg border bg-white px-2.5 py-2',
      session.status === 'closed' && 'opacity-70',
    );
  }
}

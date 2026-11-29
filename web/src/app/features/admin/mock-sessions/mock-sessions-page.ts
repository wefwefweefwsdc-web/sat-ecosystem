import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { forkJoin } from 'rxjs';
import {
  Check,
  ClipboardList,
  Copy,
  Download,
  Loader2,
  Lock,
  RefreshCw,
  Users,
} from 'lucide';
import { apiErrorMessage } from '@core/api/api-error';
import {
  MockSessionService,
  TestService,
  type MockSession,
  type MockSessionReport,
} from '@core/tests';
import { cn } from '@lib/utils';
import { Badge, Button, Icon, Select, TABLE, ToastService, type SelectOption } from '@ui';
import { printSittingReports } from './mock-session-report';

/**
 * `/admin/mock-sessions` — the exam-day console.
 *
 * The Test Builder's panel is where sittings are *made*; this is where they are *watched*. On
 * the morning itself the question is never "what is in this test", it is "have all 200 schools
 * opened, how many pupils are in, how many have finished". So the board is one test's sittings
 * on one screen, refreshed on a timer, with the three things you do at scale — open every
 * draft, close everything, print everything — as single buttons.
 *
 * Two deliberate choices:
 *
 * - The poll is 20 seconds and skips while the tab is hidden or an action is in flight. A
 *   proctor leaves this open for three hours; a tighter loop would be 540 needless round trips
 *   per sitting and would fight the rate limiter it exists to survive.
 * - Rosters are fetched with the list, not on the print click. `window.open` only survives
 *   inside the user's own gesture, so a fetch-then-print is blocked as a popup. What prints is
 *   therefore what was last fetched, which is why the stamp under the button says when that was.
 */

const POLL_MS = 20_000;

interface TestOption {
  id: number;
  title: string;
  is_mock: boolean;
}

/** A weighted mean, so a 30-pupil school does not count the same as a 3-pupil one. */
function averageOf(sessions: MockSession[]): number | null {
  let total = 0;
  let counted = 0;
  for (const session of sessions) {
    if (session.average_total === null || session.submitted_count === 0) continue;
    total += session.average_total * session.submitted_count;
    counted += session.submitted_count;
  }
  return counted === 0 ? null : Math.round(total / counted);
}

@Component({
  selector: 'app-admin-mock-sessions-page',
  imports: [Badge, Button, Icon, Select, ...TABLE],
  host: { class: 'block space-y-6' },
  template: `
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="text-2xl font-bold flex items-center gap-2">
          <svg [appIcon]="ClipboardList" class="w-6 h-6 text-indigo-600"></svg>
          Exam day
        </h1>
        <p class="text-sm text-muted-foreground mt-1">
          Every sitting of one test — who is in, who has finished, and the results sheets.
        </p>
      </div>
      <div class="flex items-center gap-2">
        <app-select
          class="w-64"
          placeholder="Choose a test"
          [options]="testOptions()"
          [value]="selectedId()"
          (valueChange)="selectedId.set($event)"
        />
        <button
          appButton
          variant="outline"
          size="icon"
          class="h-9 w-9 shrink-0"
          title="Reload now"
          [disabled]="loading() || !selectedId()"
          (click)="refresh(false)"
        >
          <svg [appIcon]="RefreshCw" [class]="reloadClass()"></svg>
        </button>
      </div>
    </div>

    @if (!selectedId()) {
      <div class="rounded-xl border border-dashed py-16 text-center">
        <svg [appIcon]="Users" class="w-8 h-8 mx-auto text-muted-foreground/50"></svg>
        <p class="mt-3 text-sm text-muted-foreground">
          Pick the test the schools are sitting today.
        </p>
      </div>
    } @else {
      <div class="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div class="rounded-xl border bg-white p-4">
          <div class="text-xs font-medium text-muted-foreground uppercase">Sittings</div>
          <div class="text-2xl font-bold mt-1">{{ sessions().length }}</div>
        </div>
        <div class="rounded-xl border bg-white p-4">
          <div class="text-xs font-medium text-muted-foreground uppercase">Open now</div>
          <div class="text-2xl font-bold mt-1 text-emerald-600">{{ openCount() }}</div>
        </div>
        <div class="rounded-xl border bg-white p-4">
          <div class="text-xs font-medium text-muted-foreground uppercase">Seats claimed</div>
          <div class="text-2xl font-bold mt-1">
            {{ seatsTaken() }}
            <span class="text-base font-medium text-muted-foreground">/ {{ seatsTotal() }}</span>
          </div>
        </div>
        <div class="rounded-xl border bg-white p-4">
          <div class="text-xs font-medium text-muted-foreground uppercase">Finished</div>
          <div class="text-2xl font-bold mt-1">{{ finishedCount() }}</div>
        </div>
        <div class="rounded-xl border bg-white p-4">
          <div class="text-xs font-medium text-muted-foreground uppercase">Average</div>
          <div class="text-2xl font-bold mt-1">
            {{ average() === null ? '—' : average() }}
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          appButton
          variant="outline"
          size="sm"
          class="gap-1.5"
          [disabled]="busy() || draftIds().length === 0"
          (click)="openAllDrafts()"
        >
          <svg [appIcon]="Check" class="w-3.5 h-3.5"></svg>
          Open all drafts ({{ draftIds().length }})
        </button>
        <button
          appButton
          variant="outline"
          size="sm"
          class="gap-1.5"
          [disabled]="busy() || liveIds().length === 0"
          (click)="closeAll()"
        >
          <svg [appIcon]="Lock" class="w-3.5 h-3.5"></svg>
          Close all ({{ liveIds().length }})
        </button>
        <button
          appButton
          variant="outline"
          size="sm"
          class="gap-1.5"
          [disabled]="reports().length === 0"
          (click)="printAll()"
        >
          <svg [appIcon]="Download" class="w-3.5 h-3.5"></svg>
          Download all reports ({{ reports().length }})
        </button>
        <span class="text-xs text-muted-foreground ml-auto flex items-center gap-1.5">
          @if (loading()) {
            <svg [appIcon]="Loader2" class="w-3 h-3 animate-spin"></svg>
          }
          @if (loadedAt(); as stamp) {
            Updated {{ stamp }} · refreshes itself every 20 seconds
          }
        </span>
      </div>

      @if (sessions().length === 0) {
        <div class="rounded-xl border border-dashed py-14 text-center">
          <p class="text-sm text-muted-foreground">
            This test has no sittings yet. Create them in the test's Mock Test panel.
          </p>
        </div>
      } @else {
        <div appTableWrapper>
          <table appTable>
            <thead appTableHeader>
              <tr appTableRow>
                <th appTableHead>School / sitting</th>
                <th appTableHead>Code</th>
                <th appTableHead>Status</th>
                <th appTableHead>Seats</th>
                <th appTableHead class="text-right">Finished</th>
                <th appTableHead class="text-right">Average</th>
                <th appTableHead class="w-24"></th>
              </tr>
            </thead>
            <tbody appTableBody>
              @for (session of sessions(); track session.id) {
                <tr appTableRow>
                  <td appTableCell class="font-medium">{{ session.title }}</td>
                  <td appTableCell>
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
                  </td>
                  <td appTableCell>
                    <span appBadge [variant]="statusVariant(session)" class="text-[10px] px-1.5 py-0">
                      {{ statusLabel(session) }}
                    </span>
                  </td>
                  <td appTableCell>
                    <div class="flex items-center gap-2">
                      <div class="h-1.5 w-20 rounded-full bg-muted overflow-hidden">
                        <div class="h-full rounded-full bg-indigo-500" [style.width.%]="seatPercent(session)"></div>
                      </div>
                      <span class="text-xs tabular-nums text-muted-foreground">
                        {{ session.seats_taken }} / {{ session.max_participants }}
                      </span>
                    </div>
                  </td>
                  <td appTableCell class="text-right tabular-nums">{{ session.submitted_count }}</td>
                  <td appTableCell class="text-right tabular-nums">
                    {{ session.average_total === null ? '—' : session.average_total }}
                  </td>
                  <td appTableCell>
                    <div class="flex items-center justify-end gap-0.5">
                      @if (session.status === 'draft') {
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          class="h-7 w-7"
                          title="Open this sitting"
                          [disabled]="busy()"
                          (click)="setStatus(session, 'active')"
                        >
                          <svg [appIcon]="Check" class="w-3.5 h-3.5"></svg>
                        </button>
                      } @else if (session.status === 'active') {
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          class="h-7 w-7"
                          title="Close this sitting"
                          [disabled]="busy()"
                          (click)="setStatus(session, 'closed')"
                        >
                          <svg [appIcon]="Lock" class="w-3.5 h-3.5"></svg>
                        </button>
                      }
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
                    </div>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    }
  `,
})
export class AdminMockSessionsPage {
  /** `/admin/mock-sessions?test=142` — the deep link from a test's own panel. */
  readonly test = input<string | undefined>(undefined);

  private readonly sessionsApi = inject(MockSessionService);
  private readonly testsApi = inject(TestService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Check = Check;
  protected readonly ClipboardList = ClipboardList;
  protected readonly Copy = Copy;
  protected readonly Download = Download;
  protected readonly Loader2 = Loader2;
  protected readonly Lock = Lock;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Users = Users;

  protected readonly tests = signal<TestOption[]>([]);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly sessions = signal<MockSession[]>([]);
  protected readonly reports = signal<MockSessionReport[]>([]);
  protected readonly loading = signal(false);
  protected readonly busy = signal(false);
  protected readonly loadedAt = signal<string | null>(null);
  protected readonly copied = signal<string | null>(null);

  /** Mock tests first — on exam day nobody is looking for a homework quiz. */
  protected readonly testOptions = computed<SelectOption[]>(() =>
    this.tests()
      .slice()
      .sort((a, b) => Number(b.is_mock) - Number(a.is_mock) || a.title.localeCompare(b.title))
      .map((test) => ({ value: String(test.id), label: test.title })),
  );

  protected readonly openCount = computed(
    () => this.sessions().filter((s) => s.status === 'active').length,
  );
  protected readonly seatsTaken = computed(() =>
    this.sessions().reduce((sum, s) => sum + s.seats_taken, 0),
  );
  protected readonly seatsTotal = computed(() =>
    this.sessions().reduce((sum, s) => sum + s.max_participants, 0),
  );
  protected readonly finishedCount = computed(() =>
    this.sessions().reduce((sum, s) => sum + s.submitted_count, 0),
  );
  protected readonly average = computed(() => averageOf(this.sessions()));

  protected readonly draftIds = computed(() =>
    this.sessions()
      .filter((s) => s.status === 'draft')
      .map((s) => s.id),
  );
  /** Everything a pupil could still walk into — drafts included, since a draft can be opened. */
  protected readonly liveIds = computed(() =>
    this.sessions()
      .filter((s) => s.status !== 'closed')
      .map((s) => s.id),
  );

  protected readonly reloadClass = computed(() =>
    cn('w-4 h-4', this.loading() && 'animate-spin'),
  );

  constructor() {
    this.loadTests();

    effect(() => {
      const id = this.selectedId();
      untracked(() => {
        this.sessions.set([]);
        this.reports.set([]);
        this.loadedAt.set(null);
        if (id) this.refresh(false);
      });
    });

    const timer = setInterval(() => {
      if (!this.selectedId()) return;
      if (this.loading() || this.busy()) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      this.refresh(true);
    }, POLL_MS);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  private loadTests(): void {
    this.testsApi.getAllTestsAdmin(1, 200).subscribe({
      next: (res) => {
        const options = res.items.map((test) => ({
          id: test.id,
          title: test.title,
          is_mock: test.is_mock,
        }));
        this.tests.set(options);
        if (this.selectedId()) return;
        const requested = this.test();
        const wanted = requested && options.some((t) => String(t.id) === requested)
          ? requested
          : null;
        this.selectedId.set(wanted);
      },
      error: () => undefined,
    });
  }

  /** `quiet` is the poll: it must not put a spinner on a screen somebody is reading. */
  protected refresh(quiet: boolean): void {
    const testId = Number(this.selectedId());
    if (!Number.isFinite(testId) || testId <= 0) return;
    if (!quiet) this.loading.set(true);

    this.sessionsApi.list(testId).subscribe({
      next: (res) => {
        this.loading.set(false);
        if (Number(this.selectedId()) !== testId) return;
        this.sessions.set(res.items);
        if (res.items.length === 0) {
          this.reports.set([]);
          return;
        }
        this.sessionsApi.reports(testId).subscribe({
          next: (reports) => {
            if (Number(this.selectedId()) !== testId) return;
            this.reports.set(reports.reports);
            this.loadedAt.set(
              new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            );
          },
          error: () => undefined,
        });
      },
      error: (error) => {
        this.loading.set(false);
        if (!quiet) this.fail(error, 'Failed to load the sittings');
      },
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

  protected setStatus(session: MockSession, status: 'active' | 'closed'): void {
    if (status === 'closed' && session.seats_taken > 0) {
      const message =
        'Close "' +
        session.title +
        '"? Anyone who joined but has not finished is marked absent, and the code stops working.';
      if (!confirm(message)) return;
    }
    this.busy.set(true);
    this.sessionsApi.update(session.id, { status }).subscribe({
      next: () => {
        this.busy.set(false);
        this.refresh(true);
      },
      error: (error) => {
        this.busy.set(false);
        this.fail(error, 'Failed to change the sitting');
      },
    });
  }

  /**
   * One request per draft rather than one bulk route: opening is a status change with the same
   * rules as any other, and `forkJoin` reports the first failure without pretending the rest
   * did not happen — the board is reloaded either way.
   */
  protected openAllDrafts(): void {
    const ids = this.draftIds();
    if (ids.length === 0) return;
    if (!confirm('Open ' + ids.length + ' draft sittings? Their codes start working now.')) return;
    this.busy.set(true);
    forkJoin(ids.map((id) => this.sessionsApi.update(id, { status: 'active' }))).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.toast({ title: ids.length + ' sittings opened' });
        this.refresh(true);
      },
      error: (error) => {
        this.busy.set(false);
        this.fail(error, 'Some sittings could not be opened');
        this.refresh(true);
      },
    });
  }

  protected closeAll(): void {
    const ids = this.liveIds();
    if (ids.length === 0) return;
    const message =
      'Close ' +
      ids.length +
      ' sittings? Every pupil who joined but has not finished is marked absent, and the codes stop working.';
    if (!confirm(message)) return;
    this.busy.set(true);
    this.sessionsApi.closeBatch(ids).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.toast.toast({ title: res.closed + ' sittings closed' });
        this.refresh(true);
      },
      error: (error) => {
        this.busy.set(false);
        this.fail(error, 'Failed to close the sittings');
        this.refresh(true);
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

  protected seatPercent(session: MockSession): number {
    if (session.max_participants <= 0) return 0;
    return Math.min(100, Math.round((session.seats_taken / session.max_participants) * 100));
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

  private fail(error: unknown, fallback: string): void {
    this.toast.toast({
      title: 'Error',
      description: apiErrorMessage(error, fallback),
      variant: 'destructive',
    });
  }
}

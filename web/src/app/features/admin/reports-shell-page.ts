import { Component, computed, inject, input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { cn } from '@lib/utils';
import { AdminMockResultsPage } from './mock-results-page';
import { AdminReportsPage } from './reports-page';

type ReportsTab = 'reports' | 'results';

/**
 * KAN-13 — "Hisobotlar": the help reports a student files and the mock-results export the
 * counsellors use, as two tabs of one section.
 *
 * The two pages are mounted one at a time, each with its own heading switched off — the tab is
 * the heading here. The tab choice lives in the URL (`?tab=results`), so a tab is deep-linkable;
 * it arrives as the `tab` input through withComponentInputBinding, so there is no subscription
 * to keep. `/admin/mock-results` is still its own page with its own sidebar entry: an address,
 * not a redirect, so Back from it goes back.
 */
@Component({
  selector: 'app-reports-shell-page',
  imports: [AdminReportsPage, AdminMockResultsPage],
  host: { class: 'block space-y-6' },
  template: `
    <div class="flex gap-1 border-b" role="tablist" aria-label="Hisobotlar">
      @for (t of TABS; track t.id) {
        <button
          type="button"
          role="tab"
          [class]="tabClass(t.id)"
          [attr.aria-selected]="activeTab() === t.id"
          (click)="select(t.id)"
        >
          {{ t.label }}
        </button>
      }
    </div>

    <div role="tabpanel">
      @if (activeTab() === 'reports') {
        <app-admin-reports-page [embedded]="true" />
      } @else {
        <app-admin-mock-results-page [embedded]="true" />
      }
    </div>
  `,
})
export class ReportsShellPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  /** `?tab=` from the URL. Anything but `results` is the first tab. */
  readonly tab = input<string | undefined>();

  protected readonly TABS: readonly { id: ReportsTab; label: string }[] = [
    { id: 'reports', label: 'Yordam xabarlari' },
    { id: 'results', label: 'Natijalar eksporti' },
  ];

  protected readonly activeTab = computed<ReportsTab>(() =>
    this.tab() === 'results' ? 'results' : 'reports',
  );

  protected select(tab: ReportsTab): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { tab: tab === 'results' ? 'results' : null },
      queryParamsHandling: 'merge',
    });
  }

  protected tabClass(id: ReportsTab): string {
    return cn(
      'px-4 py-2 text-sm font-medium rounded-t-md transition-colors -mb-px',
      this.activeTab() === id
        ? 'text-foreground border-b-2 border-primary'
        : 'text-muted-foreground hover:text-foreground',
    );
  }
}

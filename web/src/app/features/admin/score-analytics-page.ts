import { DatePipe } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Search,
  Target,
  Users,
} from 'lucide';
import { Icon } from '@ui';
import {
  AdminService,
  type ScoreAnalyticsFilters,
  type ScoreAnalyticsResponse,
} from '@core/admin';

/**
 * Port of frontend/src/pages/admin/ScoreAnalyticsPage.tsx — `/admin/score-analytics`.
 *
 * The React page kept two copies of the filter object: `filters` is the draft the inputs edit,
 * `appliedFilters` is what the query actually ran with, and only "Apply Filters" copies one to
 * the other. That split is reproduced here because it is visible behaviour — typing in a filter
 * does not re-query, and "Filtered" in the table header reflects the applied set, not the draft.
 *
 * React Query's `placeholderData: (previous) => previous` kept the old rows on screen while a
 * new page loaded; here `loading` is only ever true before the first response, and `fetching`
 * drives the button label, so the table never blanks between pages.
 */

const PAGE_SIZE = 20;

function scoreClass(score: number | null): string {
  if (!score) return 'medium';
  if (score >= 1400) return 'high';
  if (score >= 1200) return 'medium';
  return 'low';
}

@Component({
  selector: 'app-admin-score-analytics-page',
  imports: [DatePipe, Icon],
  styleUrl: './score-analytics-page.css',
  host: { class: 'block' },
  template: `
    <div class="scoreAnalytics">
      <!-- Header -->
      <div class="header">
        <h1 class="title">Score Analytics</h1>
        <p class="subtitle">Query student performance with precision filters</p>
      </div>

      <!-- Filter Panel -->
      <div class="filterPanel">
        <div class="filterGrid">
          <!-- Time of Day Filter -->
          <div class="filterGroup">
            <label class="filterLabel">
              <svg [appIcon]="Clock" [style]="labelIconStyle"></svg>
              Time of Day
            </label>
            <div class="timeRange">
              <input
                type="time"
                class="timeInput"
                [value]="filters().start_time || ''"
                (input)="setFilter('start_time', $any($event.target).value)"
                placeholder="From"
              />
              <span class="timeSeparator">→</span>
              <input
                type="time"
                class="timeInput"
                [value]="filters().end_time || ''"
                (input)="setFilter('end_time', $any($event.target).value)"
                placeholder="To"
              />
            </div>
          </div>

          <!-- Date Range -->
          <div class="filterGroup">
            <label class="filterLabel">
              <svg [appIcon]="Calendar" [style]="labelIconStyle"></svg>
              Date Range
            </label>
            <div class="timeRange">
              <input
                type="date"
                class="dateInput"
                [value]="filters().start_date || ''"
                (input)="setFilter('start_date', $any($event.target).value)"
              />
              <span class="timeSeparator">→</span>
              <input
                type="date"
                class="dateInput"
                [value]="filters().end_date || ''"
                (input)="setFilter('end_date', $any($event.target).value)"
              />
            </div>
          </div>

          <!-- Score Range -->
          <div class="filterGroup">
            <label class="filterLabel">
              <svg [appIcon]="Target" [style]="labelIconStyle"></svg>
              Score Range
            </label>
            <div class="scoreInputs">
              <input
                type="number"
                class="scoreInput"
                [value]="filters().min_score || ''"
                (input)="setNumberFilter('min_score', $any($event.target).value)"
                placeholder="Min"
                min="400"
                max="1600"
              />
              <span class="timeSeparator">–</span>
              <input
                type="number"
                class="scoreInput"
                [value]="filters().max_score || ''"
                (input)="setNumberFilter('max_score', $any($event.target).value)"
                placeholder="Max"
                min="400"
                max="1600"
              />
            </div>
          </div>

          <!-- Test Filter -->
          <div class="filterGroup">
            <label class="filterLabel">Test</label>
            <select
              class="selectInput"
              [value]="filters().test_id || ''"
              (change)="setNumberFilter('test_id', $any($event.target).value)"
            >
              <option value="">All Tests</option>
              @for (test of tests(); track test.id) {
                <option [value]="test.id">{{ test.title }}</option>
              }
            </select>
          </div>

          <!-- User Search -->
          <div class="filterGroup">
            <label class="filterLabel">
              <svg [appIcon]="Users" [style]="labelIconStyle"></svg>
              Search User
            </label>
            <input
              type="text"
              class="searchInput"
              [value]="filters().user_search || ''"
              (input)="setFilter('user_search', $any($event.target).value)"
              placeholder="Name or email..."
            />
          </div>
        </div>

        <!-- Filter Actions -->
        <div class="filterActions">
          <button class="secondaryButton" (click)="clearFilters()">Clear</button>
          <button class="primaryButton" (click)="applyFilters()" [disabled]="fetching()">
            {{ fetching() ? 'Loading...' : 'Apply Filters ✨' }}
          </button>
        </div>
      </div>

      <!-- Summary Cards -->
      @if (data(); as d) {
        <div class="summaryGrid">
          <div class="summaryCard average animated">
            <div class="summaryValue">{{ averageScore() }}</div>
            <div class="summaryLabel">Average Score</div>
          </div>
          <div class="summaryCard students animated" style="animation-delay: 0.05s">
            <div class="summaryValue">{{ d.summary.unique_users }}</div>
            <div class="summaryLabel">Students</div>
          </div>
          <div class="summaryCard highest animated" style="animation-delay: 0.1s">
            <div class="summaryValue">{{ d.summary.highest_score || '—' }}</div>
            <div class="summaryLabel">Highest Score</div>
          </div>
          <div class="summaryCard lowest animated" style="animation-delay: 0.15s">
            <div class="summaryValue">{{ d.summary.lowest_score || '—' }}</div>
            <div class="summaryLabel">Lowest Score</div>
          </div>
        </div>
      }

      <!-- Results Table -->
      <div class="tableContainer">
        <div class="tableHeader">
          <h3 class="tableTitle">
            Results {{ resultCount() }}
            @if (hasActiveFilters()) {
              <span class="filteredTag">• Filtered</span>
            }
          </h3>
          <div class="exportActions">
            <button class="exportButton" (click)="exportAs('csv')" [disabled]="!hasRows()">
              <svg [appIcon]="Download" [style]="buttonIconStyle"></svg>
              Export CSV
            </button>
            <button class="pdfButton" (click)="exportAs('pdf')" [disabled]="!hasRows()">
              <svg [appIcon]="Download" [style]="buttonIconStyle"></svg>
              Download PDF
            </button>
          </div>
        </div>

        @if (loading()) {
          <div class="loadingState">
            <div class="spinner"></div>
          </div>
        } @else if (data(); as d) {
          @if (d.items.length) {
            <table class="dataTable">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Test</th>
                  <th>Total</th>
                  <th>R&amp;W</th>
                  <th>Math</th>
                  <th>Time</th>
                  <th>Duration</th>
                </tr>
              </thead>
              <tbody>
                @for (item of d.items; track $index) {
                  <tr class="animated" [style.animation-delay]="rowDelay($index)">
                    <td>
                      <div>
                        <strong>{{ item.user_name }}</strong>
                        <div class="userEmail">{{ item.user_email }}</div>
                      </div>
                    </td>
                    <td class="testCell">{{ item.test_title }}</td>
                    <td>
                      <span [class]="badgeClass(item.total_score)">
                        {{ item.total_score || '—' }}
                      </span>
                    </td>
                    <td>{{ item.reading_writing_score || '—' }}</td>
                    <td>{{ item.math_score || '—' }}</td>
                    <td>
                      <div class="timeDisplay">
                        <span class="timeValue">{{ item.started_at | date: 'HH:mm' }}</span>
                        <span class="dateValue">{{ item.started_at | date: 'MMM d, yyyy' }}</span>
                      </div>
                    </td>
                    <td>
                      {{ item.time_taken_minutes ? item.time_taken_minutes + ' min' : '—' }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>

            <!-- Pagination -->
            @if (d.total_pages > 1) {
              <div class="pagination">
                <div class="paginationInfo">
                  Page {{ d.page }} of {{ d.total_pages }} ({{ d.total }} results)
                </div>
                <div class="paginationButtons">
                  <button
                    class="pageButton"
                    (click)="goToPage(d.page - 1)"
                    [disabled]="d.page <= 1"
                  >
                    <svg [appIcon]="ChevronLeft" [style]="pageIconStyle"></svg>
                  </button>
                  <button
                    class="pageButton"
                    (click)="goToPage(d.page + 1)"
                    [disabled]="d.page >= d.total_pages"
                  >
                    <svg [appIcon]="ChevronRight" [style]="pageIconStyle"></svg>
                  </button>
                </div>
              </div>
            }
          } @else {
            <div class="emptyState">
              <svg [appIcon]="Search" class="emptyIcon"></svg>
              <h4 class="emptyTitle">No results found</h4>
              <p class="emptyText">
                {{
                  hasActiveFilters()
                    ? 'Try adjusting your filters to see more results.'
                    : 'No completed test attempts yet.'
                }}
              </p>
            </div>
          }
        } @else {
          <div class="emptyState">
            <svg [appIcon]="Search" class="emptyIcon"></svg>
            <h4 class="emptyTitle">No results found</h4>
            <p class="emptyText">No completed test attempts yet.</p>
          </div>
        }
      </div>
    </div>
  `,
})
export class AdminScoreAnalyticsPage {
  private readonly admin = inject(AdminService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Calendar = Calendar;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Clock = Clock;
  protected readonly Download = Download;
  protected readonly Search = Search;
  protected readonly Target = Target;
  protected readonly Users = Users;

  /**
   * The Icon directive stamps width/height as attributes, so React's `size={n}` has to come
   * back as an inline style or it would be overwritten.
   */
  protected readonly labelIconStyle = 'width:12px;height:12px;display:inline;margin-right:4px';
  protected readonly buttonIconStyle = 'width:14px;height:14px';
  protected readonly pageIconStyle = 'width:16px;height:16px';

  /** The draft the inputs edit. */
  protected readonly filters = signal<ScoreAnalyticsFilters>({ page: 1, page_size: PAGE_SIZE });
  /** What the last query actually ran with. */
  private readonly appliedFilters = signal<ScoreAnalyticsFilters>({
    page: 1,
    page_size: PAGE_SIZE,
  });

  protected readonly data = signal<ScoreAnalyticsResponse | null>(null);
  protected readonly tests = signal<Array<{ id: number; title: string }>>([]);
  protected readonly loading = signal(true);
  protected readonly fetching = signal(false);

  protected readonly hasRows = computed(() => (this.data()?.items.length ?? 0) > 0);
  protected readonly resultCount = computed(() => {
    const total = this.data()?.total;
    return total ? `(${total})` : '';
  });
  protected readonly averageScore = computed(() => {
    const avg = this.data()?.summary.average_score;
    return avg ? avg.toFixed(0) : '—';
  });

  protected readonly hasActiveFilters = computed(() => {
    const f = this.appliedFilters();
    return !!(
      f.start_time ||
      f.end_time ||
      f.start_date ||
      f.end_date ||
      f.min_score ||
      f.max_score ||
      f.test_id ||
      f.user_search
    );
  });

  constructor() {
    this.fetchData();
    this.admin
      .getTestsList()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (tests) => this.tests.set(tests) });
  }

  private fetchData(): void {
    this.fetching.set(true);
    this.admin
      .getScoreAnalytics(this.appliedFilters())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.data.set(response);
          this.loading.set(false);
          this.fetching.set(false);
        },
        error: () => {
          this.loading.set(false);
          this.fetching.set(false);
        },
      });
  }

  /** React's `updateFilter(key, value || undefined)` for the string fields. */
  protected setFilter(
    key: 'start_time' | 'end_time' | 'start_date' | 'end_date' | 'user_search',
    value: string,
  ): void {
    this.filters.update((prev) => ({ ...prev, [key]: value || undefined }));
  }

  /** The same, for the three fields React ran through `parseInt`. */
  protected setNumberFilter(key: 'min_score' | 'max_score' | 'test_id', value: string): void {
    this.filters.update((prev) => ({ ...prev, [key]: value ? parseInt(value, 10) : undefined }));
  }

  protected applyFilters(): void {
    this.appliedFilters.set({ ...this.filters(), page: 1 });
    this.fetchData();
  }

  protected clearFilters(): void {
    const cleared: ScoreAnalyticsFilters = { page: 1, page_size: PAGE_SIZE };
    this.filters.set(cleared);
    this.appliedFilters.set(cleared);
    this.fetchData();
  }

  protected goToPage(page: number): void {
    this.appliedFilters.update((prev) => ({ ...prev, page }));
    this.filters.update((prev) => ({ ...prev, page }));
    this.fetchData();
  }

  protected rowDelay(index: number): string {
    return `${index * 0.02}s`;
  }

  protected badgeClass(score: number | null): string {
    return `scoreBadge ${scoreClass(score)}`;
  }

  /**
   * CSV downloads straight through an anchor; PDF is served as printable HTML, opened in a new
   * tab and printed from there — exactly what the React page did, popup warning included.
   */
  protected exportAs(format: 'csv' | 'pdf'): void {
    this.admin
      .exportScoreAnalytics(this.appliedFilters(), format)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (blob) => {
          if (format === 'csv') {
            const url = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.setAttribute('download', 'score_analytics_report.csv');
            document.body.appendChild(link);
            link.click();
            link.parentNode?.removeChild(link);
            window.URL.revokeObjectURL(url);
          } else {
            const url = window.URL.createObjectURL(new Blob([blob], { type: 'text/html' }));
            const win = window.open(url, '_blank');
            if (win) {
              win.onload = () => win.print();
            } else {
              alert('Please allow popups to export PDF.');
            }
          }
        },
        error: (error: unknown) => {
          console.error('Export failed:', error);
          alert('Export failed. Please try again.');
        },
      });
  }
}

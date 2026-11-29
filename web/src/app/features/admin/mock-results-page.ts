import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import {
  CalendarDays,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  MessageSquare,
  Printer,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide';
import { Badge, Button, Icon, Input, Select, type SelectOption } from '@ui';
import { AdminService, type ParentContactRow, type UserAllRow } from '@core/admin';
import { TestService, type TestResultRow } from '@core/tests';

/**
 * Port of frontend/src/pages/admin/MockResultsPage.tsx — `/admin/mock-results`.
 *
 * The React page mounted exactly one of its two tabs at a time and let React Query hold the
 * rows (`['test-results-list']` for 60 s, `['all-users-list']` for 30 s), so switching tabs
 * inside that window re-used the cache. The tabs here are still mounted one at a time, but
 * with no cache behind them each visit refetches — the same request the old page would have
 * made once the stale window lapsed.
 *
 * Every filter is client-side in both versions: the API hands over the whole list and the
 * page narrows it. The CSV and print-to-PDF builders are carried over character for
 * character so the exported files are byte-identical to the old ones.
 */

/** CSV cells are joined with commas and no quoting, so commas and newlines are stripped. */
function safe(v: string | number | null | undefined): string {
  return v != null ? String(v).replace(/,/g, ' ').replace(/\n/g, ' ') : '';
}

/** Print-window cells are raw HTML; missing values print as an em dash. */
function esc(v: string | number | null | undefined): string {
  return v != null
    ? String(v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
    : '—';
}

function fmtDate(iso: string | null): string {
  return iso
    ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    : '—';
}

/**
 * Profiles keep a phone as it was typed ("+998939110939", "+998 90 304 47 33", "90 304 47 33"),
 * and the API fills a missing one from the sales ledger as "+998903044733". An Uzbek number is
 * printed one way, grouped as it is read aloud; anything else is shown as stored.
 */
function displayPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const full = digits.length === 9 ? '998' + digits : digits;
  const m = /^998(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(full);
  return m ? ['+998', m[1], m[2], m[3], m[4]].join(' ') : phone.trim();
}

/** A search for four or more digits also finds a phone however its spaces and dashes fall. */
function phoneMatches(phone: string, query: string): boolean {
  const digits = query.replace(/\D/g, '');
  return digits.length >= 4 && phone.replace(/\D/g, '').includes(digits);
}

/** Numeric-aware sort so "Mock 2" comes before "Mock 10" */
function testSortKey(title: string): number {
  const m = title.match(/\d+/);
  return m ? parseInt(m[0], 10) : 9999;
}

interface LimitOption {
  label: string;
  value: number;
}

const LIMIT_OPTIONS: LimitOption[] = [
  { label: 'All', value: 0 },
  { label: 'Last 50', value: 50 },
  { label: 'Last 100', value: 100 },
  { label: 'Last 200', value: 200 },
  { label: 'Last 500', value: 500 },
];

function limitButtonClass(active: boolean): string {
  return `px-3 py-1 rounded-md text-sm font-medium transition-colors border ${
    active
      ? 'bg-primary text-primary-foreground border-primary'
      : 'bg-card text-muted-foreground border-border hover:bg-muted'
  }`;
}

/** Both tabs download their CSV the same way: a Blob, a synthetic anchor, then revoke. */
function downloadCsv(lines: string[], filename: string): void {
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Both tabs print the same way: a popup that writes itself and calls window.print(). */
function openPrintWindow(html: string, width: number, height: number): void {
  const w = window.open('', '_blank', `width=${width},height=${height}`);
  if (!w) return;
  w.document.write(html);
  w.document.close();
}

// ─── Registered Users Tab ────────────────────────────────────────────────────

@Component({
  selector: 'app-admin-users-tab',
  imports: [Badge, Button, Icon, Input],
  host: { class: 'block' },
  template: `
    <div class="space-y-5">
      <!-- Actions -->
      <div class="flex items-center justify-between gap-3 flex-wrap">
        <div class="relative flex-1 min-w-[220px]">
          <svg
            [appIcon]="Search"
            class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
          ></svg>
          <input
            appInput
            class="pl-9"
            placeholder="Search by name, phone, or email…"
            [value]="search()"
            (input)="search.set($any($event.target).value)"
          />
        </div>
        <div class="flex items-center gap-2">
          <button
            appButton
            variant="outline"
            size="sm"
            [disabled]="users().length === 0"
            (click)="exportCsv()"
          >
            <svg [appIcon]="Download" class="h-4 w-4 mr-1.5"></svg>
            CSV
          </button>
          <button appButton size="sm" [disabled]="users().length === 0" (click)="printPdf()">
            <svg [appIcon]="Printer" class="h-4 w-4 mr-1.5"></svg>
            Print / PDF
          </button>
        </div>
      </div>

      <!-- Limit filter -->
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-xs text-muted-foreground font-medium uppercase tracking-wide">Show:</span>
        @for (opt of limitOptions; track opt.value) {
          <button type="button" [class]="limitClass(opt.value)" (click)="limit.set(opt.value)">
            {{ opt.label }}
          </button>
        }
      </div>

      <!-- Stats -->
      <div class="flex items-center gap-3 text-sm text-muted-foreground">
        <svg [appIcon]="Users" class="h-4 w-4"></svg>
        <span>
          Showing <strong class="text-foreground">{{ users().length }}</strong> of
          <strong class="text-foreground">{{ allUsers().length }}</strong> registered users
          @if (limit() > 0) {
            <span class="ml-1 text-xs">(most recently registered)</span>
          }
        </span>
        @if (search()) {
          <button type="button" class="text-primary hover:underline text-xs" (click)="search.set('')">
            Clear filter
          </button>
        }
      </div>

      <!-- Table -->
      <div class="rounded-xl border bg-card overflow-hidden">
        @if (isLoading()) {
          <div class="flex items-center justify-center py-20 text-muted-foreground">
            <div class="animate-spin rounded-full h-6 w-6 border-b-2 border-primary mr-3"></div>
            Loading users…
          </div>
        } @else if (users().length === 0) {
          <div class="text-center py-20 text-muted-foreground">
            <svg [appIcon]="Users" class="h-10 w-10 mx-auto mb-3 opacity-30"></svg>
            <p class="font-medium">No users found</p>
            @if (search()) {
              <p class="text-sm mt-1">Try a different search term</p>
            }
          </div>
        } @else {
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b bg-muted/40">
                  <th
                    class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide w-10"
                  >
                    #
                  </th>
                  <th
                    class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide"
                  >
                    Name
                  </th>
                  <th
                    class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide"
                  >
                    Phone
                  </th>
                  <th
                    class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide"
                  >
                    Registered
                  </th>
                  <th
                    class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide"
                  >
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                @for (u of users(); track u.id; let i = $index) {
                  <tr class="border-b last:border-0 hover:bg-muted/30 transition-colors">
                    <td class="px-4 py-3 text-muted-foreground text-xs">{{ i + 1 }}</td>
                    <td class="px-4 py-3">
                      <p class="font-medium">{{ u.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground">{{ u.email }}</p>
                    </td>
                    <td class="px-4 py-3 font-mono text-sm">
                      @if (u.phone.trim()) {
                        {{ phone(u.phone) }}
                      } @else {
                        <span class="text-muted-foreground/50">—</span>
                      }
                    </td>
                    <td class="px-4 py-3 text-muted-foreground whitespace-nowrap">
                      {{ fmt(u.created_at) }}
                    </td>
                    <td class="px-4 py-3">
                      <span appBadge variant="secondary" [class]="statusClass(u.is_active)">
                        {{ u.is_active ? 'Active' : 'Inactive' }}
                      </span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>
    </div>
  `,
})
export class AdminUsersTab {
  private readonly admin = inject(AdminService);

  protected readonly Download = Download;
  protected readonly Printer = Printer;
  protected readonly Search = Search;
  protected readonly Users = Users;

  protected readonly limitOptions = LIMIT_OPTIONS;
  protected readonly fmt = fmtDate;
  protected readonly phone = displayPhone;

  protected readonly search = signal('');
  protected readonly limit = signal(0);
  protected readonly allUsers = signal<UserAllRow[]>([]);
  protected readonly isLoading = signal(true);

  /** The roster arrives ordered by created_at desc, so "Last 50" is just the head of it. */
  protected readonly users = computed(() => {
    const limit = this.limit();
    let result = limit > 0 ? this.allUsers().slice(0, limit) : this.allUsers();
    const q = this.search().trim().toLowerCase();
    if (q) {
      result = result.filter(
        (u) =>
          u.full_name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.phone.toLowerCase().includes(q) ||
          phoneMatches(u.phone, q),
      );
    }
    return result;
  });

  constructor() {
    this.admin.getAllUsersList().subscribe({
      next: (rows) => {
        this.allUsers.set(rows);
        this.isLoading.set(false);
      },
      error: () => this.isLoading.set(false),
    });
  }

  protected limitClass(value: number): string {
    return limitButtonClass(this.limit() === value);
  }

  protected statusClass(isActive: boolean): string {
    return isActive ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700';
  }

  protected exportCsv(): void {
    const header = 'Name,Email,Phone,Role,Registered Date';
    const lines = [
      header,
      ...this.users().map((u) =>
        [safe(u.full_name), safe(u.email), safe(u.phone), u.role, fmtDate(u.created_at)].join(','),
      ),
    ];
    downloadCsv(lines, 'registered_users.csv');
  }

  protected printPdf(): void {
    const users = this.users();
    const search = this.search();
    const tableRows = users
      .map(
        (u, i) => `
      <tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'}">
        <td style="color:#94a3b8;font-size:11px">${i + 1}</td>
        <td><strong>${esc(u.full_name)}</strong><br><span style="color:#64748b;font-size:10px">${esc(u.email)}</span></td>
        <td style="white-space:nowrap">${u.phone.trim() ? esc(displayPhone(u.phone)) : '<span style="color:#cbd5e1">—</span>'}</td>
        <td style="white-space:nowrap">${fmtDate(u.created_at)}</td>
        <td><span style="background:${u.is_active ? '#dcfce7' : '#fee2e2'};color:${u.is_active ? '#16a34a' : '#dc2626'};padding:1px 6px;border-radius:4px;font-size:10px">${u.is_active ? 'Active' : 'Inactive'}</span></td>
      </tr>`,
      )
      .join('');

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Registered Users</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:'Segoe UI',Arial,sans-serif;font-size:12px;color:#0f172a;padding:28px 32px}
  .header{display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:20px;border-bottom:2px solid #1e293b;padding-bottom:14px}
  .header h1{font-size:18px;font-weight:700;color:#1e293b}
  .meta{color:#64748b;font-size:11px;margin-top:5px}
  table{width:100%;border-collapse:collapse}
  th{background:#1e293b;color:#fff;padding:8px 10px;text-align:left;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.05em}
  td{padding:7px 10px;border-bottom:1px solid #e2e8f0;vertical-align:top}
  .footer{margin-top:16px;color:#94a3b8;font-size:10px;text-align:center;border-top:1px solid #e2e8f0;padding-top:10px}
  @media print{body{padding:0 12px} @page{margin:1.5cm}}
</style></head>
<body>
<div class="header">
  <div>
    <h1>SAT Ecosystem — Registered Users</h1>
    <p class="meta">Generated: ${new Date().toLocaleString('en-GB')} &nbsp;·&nbsp; ${users.length} users${search ? ` &nbsp;·&nbsp; Filter: "${esc(search)}"` : ''}</p>
  </div>
  <div style="font-size:13px;font-weight:700;color:#1e293b;text-align:right">SAT Ecosystem<br><span style="font-weight:400;color:#64748b">Admin Export</span></div>
</div>
<table>
  <thead><tr>
    <th style="width:28px">#</th>
    <th>Name / Email</th>
    <th>Phone</th>
    <th>Registered</th>
    <th>Status</th>
  </tr></thead>
  <tbody>${tableRows}</tbody>
</table>
<div class="footer">satecosystem.uz — Confidential — Admin use only</div>
<script>window.onload=function(){window.print()}<\/script>
</body></html>`;

    openPrintWindow(html, 900, 700);
  }
}

// ─── Test Results Tab ────────────────────────────────────────────────────────

@Component({
  selector: 'app-admin-results-tab',
  imports: [Badge, Button, Icon, Input, Select],
  host: { class: 'block' },
  template: `
    <div class="space-y-5">
      <!-- Actions + Filters -->
      <div class="flex flex-col gap-3">
        <div class="flex flex-col sm:flex-row gap-3">
          <div class="relative flex-1">
            <svg
              [appIcon]="Search"
              class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
            ></svg>
            <input
              appInput
              class="pl-9"
              placeholder="Search by name, phone, or email…"
              [value]="search()"
              (input)="search.set($any($event.target).value)"
            />
          </div>
          <div class="flex items-center gap-2 shrink-0 flex-wrap">
            <div class="flex items-center rounded-lg border bg-card overflow-hidden">
              <button type="button" [class]="scopeClass(false)" (click)="setMockOnly(false)">
                All Tests
              </button>
              <button type="button" [class]="scopeClass(true)" (click)="setMockOnly(true)">
                Mock Only
              </button>
            </div>

            <app-select
              class="w-[170px]"
              placeholder="Which test?"
              [options]="testOptions()"
              [value]="testTitleFilter()"
              (valueChange)="testTitleFilter.set($event ?? 'all')"
            />

            <button
              appButton
              variant="outline"
              size="sm"
              [disabled]="rows().length === 0"
              (click)="exportCsv()"
            >
              <svg [appIcon]="Download" class="h-4 w-4 mr-1.5"></svg>
              CSV
            </button>
            <button appButton size="sm" [disabled]="rows().length === 0" (click)="printPdf()">
              <svg [appIcon]="Printer" class="h-4 w-4 mr-1.5"></svg>
              Print / PDF
            </button>
          </div>
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xs text-muted-foreground font-medium uppercase tracking-wide">
            Users:
          </span>
          @for (opt of limitOptions; track opt.value) {
            <button type="button" [class]="limitClass(opt.value)" (click)="limit.set(opt.value)">
              {{ opt.label === 'All' ? 'All users' : opt.label }}
            </button>
          }
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <span
            class="text-xs text-muted-foreground font-medium uppercase tracking-wide flex items-center gap-1.5"
          >
            <svg [appIcon]="CalendarDays" class="h-3.5 w-3.5"></svg>
            Day:
          </span>
          <input
            appInput
            type="date"
            class="w-[150px] text-sm"
            aria-label="From date"
            [value]="dateFrom()"
            [attr.max]="dateTo() || null"
            (input)="dateFrom.set($any($event.target).value)"
          />
          <span class="text-xs text-muted-foreground">to</span>
          <input
            appInput
            type="date"
            class="w-[150px] text-sm"
            aria-label="To date"
            [value]="dateTo()"
            [attr.min]="dateFrom() || null"
            (input)="dateTo.set($any($event.target).value)"
          />
          <button
            type="button"
            class="px-3 py-1 rounded-md text-sm font-medium border bg-card text-muted-foreground border-border hover:bg-muted transition-colors"
            (click)="setToday()"
          >
            Today
          </button>
          @if (hasDateFilter()) {
            <button
              type="button"
              class="flex items-center gap-1 text-xs text-primary hover:underline"
              (click)="clearDateFilter()"
            >
              <svg [appIcon]="X" class="h-3 w-3"></svg>
              Clear day filter
            </button>
          }
        </div>
      </div>

      <!-- Stats -->
      <div class="flex items-center gap-3 text-sm text-muted-foreground">
        <svg [appIcon]="FileText" class="h-4 w-4"></svg>
        <span>
          Showing <strong class="text-foreground">{{ rows().length }}</strong> results
          @if (limit() > 0) {
            <span class="ml-1">
              from <strong class="text-foreground">{{ shownUserCount() }}</strong> most recently
              registered users
            </span>
          } @else {
            <span class="ml-1">
              from <strong class="text-foreground">{{ allUserCount() }}</strong> users
            </span>
          }
        </span>
        @if (testTitleFilter() !== 'all') {
          <span appBadge variant="secondary" class="gap-1">
            {{ testTitleFilter() }}
            <button type="button" aria-label="Remove test filter" (click)="testTitleFilter.set('all')">
              <svg [appIcon]="X" class="h-3 w-3"></svg>
            </button>
          </span>
        }
        @if (hasDateFilter()) {
          <span appBadge variant="secondary" class="gap-1">
            {{ dateFrom() || '…' }} → {{ dateTo() || '…' }}
            <button type="button" aria-label="Remove date filter" (click)="clearDateFilter()">
              <svg [appIcon]="X" class="h-3 w-3"></svg>
            </button>
          </span>
        }
        @if (search()) {
          <button type="button" class="text-primary hover:underline text-xs" (click)="search.set('')">
            Clear filter
          </button>
        }
      </div>

      <!-- Table -->
      <div class="rounded-xl border bg-card overflow-hidden">
        @if (isLoading()) {
          <div class="flex items-center justify-center py-20 text-muted-foreground">
            <div class="animate-spin rounded-full h-6 w-6 border-b-2 border-primary mr-3"></div>
            Loading results…
          </div>
        } @else if (rows().length === 0) {
          <div class="text-center py-20 text-muted-foreground">
            <svg [appIcon]="FileText" class="h-10 w-10 mx-auto mb-3 opacity-30"></svg>
            <p class="font-medium">No results found</p>
            @if (search()) {
              <p class="text-sm mt-1">Try a different search term</p>
            }
          </div>
        } @else {
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b bg-muted/40">
                  @for (h of headers; track h.label) {
                    <th [class]="h.class">{{ h.label }}</th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (r of rows(); track trackRow($index, r); let i = $index) {
                  <tr class="border-b last:border-0 hover:bg-muted/30 transition-colors">
                    <td class="px-4 py-3 text-muted-foreground text-xs">{{ i + 1 }}</td>
                    <td class="px-4 py-3">
                      <p class="font-medium">{{ r.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground">{{ r.email }}</p>
                    </td>
                    <td class="px-4 py-3 font-mono text-sm">
                      @if (r.phone.trim()) {
                        {{ phone(r.phone) }}
                      } @else {
                        <span class="text-muted-foreground/50">—</span>
                      }
                    </td>
                    <td class="px-4 py-3">
                      <span>{{ r.test_title }}</span>
                      @if (r.is_mock) {
                        <span appBadge variant="secondary" class="ml-2 text-xs bg-blue-100 text-blue-700">
                          Mock
                        </span>
                      }
                    </td>
                    <td class="px-4 py-3 text-center tabular-nums">
                      @if (r.rw_score !== null) {
                        {{ r.rw_score }}
                      } @else {
                        <span class="text-muted-foreground">—</span>
                      }
                    </td>
                    <td class="px-4 py-3 text-center tabular-nums">
                      @if (r.math_score !== null) {
                        {{ r.math_score }}
                      } @else {
                        <span class="text-muted-foreground">—</span>
                      }
                    </td>
                    <td [class]="totalCellClass(r.total_score)">
                      @if (r.total_score !== null) {
                        {{ r.total_score }}
                      } @else {
                        <span class="text-muted-foreground text-sm">—</span>
                      }
                    </td>
                    <td class="px-4 py-3 text-muted-foreground whitespace-nowrap">
                      {{ fmt(r.completed_at) }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>
    </div>
  `,
})
export class AdminResultsTab {
  private readonly tests = inject(TestService);

  protected readonly CalendarDays = CalendarDays;
  protected readonly Download = Download;
  protected readonly FileText = FileText;
  protected readonly Printer = Printer;
  protected readonly Search = Search;
  protected readonly X = X;

  protected readonly limitOptions = LIMIT_OPTIONS;
  protected readonly fmt = fmtDate;
  protected readonly phone = displayPhone;

  /** The three score columns are centred; the rest are left-aligned. */
  protected readonly headers = ['#', 'Name', 'Phone', 'Test', 'RW', 'Math', 'Total', 'Date'].map(
    (label, i) => ({
      label,
      class: `px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide ${
        i >= 4 && i <= 6 ? 'text-center' : 'text-left'
      }`,
    }),
  );

  protected readonly search = signal('');
  protected readonly mockOnly = signal(false);
  protected readonly testTitleFilter = signal('all');
  /** yyyy-mm-dd */
  protected readonly dateFrom = signal('');
  /** yyyy-mm-dd */
  protected readonly dateTo = signal('');
  protected readonly limit = signal(0);

  protected readonly allRows = signal<TestResultRow[]>([]);
  protected readonly isLoading = signal(true);

  /**
   * Distinct test titles available for the current All Tests / Mock Only scope,
   * so admins can drill down to one specific mock exam (Mock 1, Mock 2, …).
   */
  protected readonly availableTestTitles = computed(() => {
    const scoped = this.mockOnly() ? this.allRows().filter((r) => r.is_mock) : this.allRows();
    const titles = Array.from(new Set(scoped.map((r) => r.test_title)));
    return titles.sort((a, b) => testSortKey(a) - testSortKey(b) || a.localeCompare(b));
  });

  /** This kit's select takes its options as data, so the "all" row is prepended here. */
  protected readonly testOptions = computed<SelectOption[]>(() => [
    { value: 'all', label: this.mockOnly() ? 'All Mock Tests' : 'All Tests' },
    ...this.availableTestTitles().map((title) => ({ value: title, label: title })),
  ]);

  protected readonly rows = computed(() => {
    const allRows = this.allRows();
    let result = this.mockOnly() ? allRows.filter((r) => r.is_mock) : allRows;

    const titleFilter = this.testTitleFilter();
    if (titleFilter !== 'all') {
      result = result.filter((r) => r.test_title === titleFilter);
    }

    const dateFrom = this.dateFrom();
    const dateTo = this.dateTo();
    if (dateFrom) {
      const fromTs = new Date(`${dateFrom}T00:00:00`).getTime();
      result = result.filter(
        (r) => r.completed_at && new Date(r.completed_at).getTime() >= fromTs,
      );
    }
    if (dateTo) {
      const toTs = new Date(`${dateTo}T23:59:59.999`).getTime();
      result = result.filter((r) => r.completed_at && new Date(r.completed_at).getTime() <= toTs);
    }

    const limit = this.limit();
    if (limit > 0) {
      const seen = new Map<number, string | null>();
      for (const r of allRows) {
        if (!seen.has(r.user_id)) seen.set(r.user_id, r.user_created_at);
      }
      const recentUserIds = new Set(
        [...seen.entries()]
          .sort((a, b) => {
            const ta = a[1] ? new Date(a[1]).getTime() : 0;
            const tb = b[1] ? new Date(b[1]).getTime() : 0;
            return tb - ta;
          })
          .slice(0, limit)
          .map(([id]) => id),
      );
      result = result.filter((r) => recentUserIds.has(r.user_id));
    }

    const q = this.search().trim().toLowerCase();
    if (q) {
      result = result.filter(
        (r) =>
          r.full_name.toLowerCase().includes(q) ||
          r.phone.toLowerCase().includes(q) ||
          phoneMatches(r.phone, q) ||
          r.email.toLowerCase().includes(q),
      );
    }
    return result;
  });

  protected readonly shownUserCount = computed(
    () => new Set(this.rows().map((r) => r.user_id)).size,
  );
  protected readonly allUserCount = computed(
    () => new Set(this.allRows().map((r) => r.user_id)).size,
  );
  protected readonly hasDateFilter = computed(() => !!(this.dateFrom() || this.dateTo()));

  constructor() {
    this.tests.getResultsList().subscribe({
      next: (rows) => {
        this.allRows.set(rows);
        this.isLoading.set(false);
      },
      error: () => this.isLoading.set(false),
    });
  }

  /** React keyed rows by user + finish time + index; `track` needs the same uniqueness. */
  protected trackRow(index: number, row: TestResultRow): string {
    return `${row.user_id}-${row.completed_at}-${index}`;
  }

  protected setMockOnly(value: boolean): void {
    this.mockOnly.set(value);
    this.testTitleFilter.set('all'); // the specific-test list changes scope, so reset it
  }

  protected setToday(): void {
    const t = new Date().toISOString().slice(0, 10);
    this.dateFrom.set(t);
    this.dateTo.set(t);
  }

  protected clearDateFilter(): void {
    this.dateFrom.set('');
    this.dateTo.set('');
  }

  protected scopeClass(mockOnly: boolean): string {
    return `px-4 py-2 text-sm font-medium transition-colors ${
      this.mockOnly() === mockOnly
        ? 'bg-primary text-primary-foreground'
        : 'text-muted-foreground hover:bg-muted'
    }`;
  }

  protected limitClass(value: number): string {
    return limitButtonClass(this.limit() === value);
  }

  private scoreColor(score: number | null): string {
    if (!score) return 'text-muted-foreground';
    if (score >= 1200) return 'text-green-600 font-bold';
    if (score >= 1000) return 'text-yellow-600 font-semibold';
    return 'text-red-600 font-semibold';
  }

  protected totalCellClass(score: number | null): string {
    return `px-4 py-3 text-center tabular-nums text-base ${this.scoreColor(score)}`;
  }

  protected exportCsv(): void {
    const rows = this.rows();
    const header = 'Name,Email,Phone,Test,RW Score,Math Score,Total Score,Date';
    const lines = [
      header,
      ...rows.map((r) =>
        [
          safe(r.full_name),
          safe(r.email),
          safe(r.phone),
          safe(r.test_title),
          safe(r.rw_score),
          safe(r.math_score),
          safe(r.total_score),
          fmtDate(r.completed_at),
        ].join(','),
      ),
    ];
    const titleFilter = this.testTitleFilter();
    const slug =
      titleFilter !== 'all'
        ? titleFilter.toLowerCase().replace(/[^a-z0-9]+/g, '_')
        : this.mockOnly()
          ? 'mock_results'
          : 'all_results';
    downloadCsv(lines, `${slug}.csv`);
  }

  protected printPdf(): void {
    const rows = this.rows();
    const search = this.search();
    const dateFrom = this.dateFrom();
    const dateTo = this.dateTo();
    const titleFilter = this.testTitleFilter();
    const title =
      titleFilter !== 'all'
        ? titleFilter
        : this.mockOnly()
          ? 'Mock Test Results'
          : 'All Test Results';

    const tableRows = rows
      .map(
        (r, i) => `
      <tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'}">
        <td style="color:#94a3b8;font-size:11px">${i + 1}</td>
        <td><strong>${esc(r.full_name)}</strong><br><span style="color:#64748b;font-size:10px">${esc(r.email)}</span></td>
        <td style="white-space:nowrap">${r.phone.trim() ? esc(displayPhone(r.phone)) : '<span style="color:#cbd5e1">—</span>'}</td>
        <td>${esc(r.test_title)}${r.is_mock ? ' <span style="background:#dbeafe;color:#1d4ed8;padding:1px 6px;border-radius:4px;font-size:10px;margin-left:4px">MOCK</span>' : ''}</td>
        <td style="text-align:center">${r.rw_score ?? '—'}</td>
        <td style="text-align:center">${r.math_score ?? '—'}</td>
        <td style="text-align:center;font-weight:700;color:${(r.total_score ?? 0) >= 1200 ? '#16a34a' : (r.total_score ?? 0) >= 1000 ? '#ca8a04' : '#dc2626'}">${r.total_score ?? '—'}</td>
        <td style="white-space:nowrap">${fmtDate(r.completed_at)}</td>
      </tr>`,
      )
      .join('');

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${title}</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:'Segoe UI',Arial,sans-serif;font-size:12px;color:#0f172a;padding:28px 32px}
  .header{display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:20px;border-bottom:2px solid #1e293b;padding-bottom:14px}
  .header h1{font-size:18px;font-weight:700;color:#1e293b}
  .meta{color:#64748b;font-size:11px;margin-top:5px}
  table{width:100%;border-collapse:collapse}
  th{background:#1e293b;color:#fff;padding:8px 10px;text-align:left;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.05em}
  td{padding:7px 10px;border-bottom:1px solid #e2e8f0;vertical-align:top}
  .footer{margin-top:16px;color:#94a3b8;font-size:10px;text-align:center;border-top:1px solid #e2e8f0;padding-top:10px}
  @media print{body{padding:0 12px} @page{margin:1.5cm}}
</style></head>
<body>
<div class="header">
  <div>
    <h1>SAT Ecosystem — ${title}</h1>
    <p class="meta">Generated: ${new Date().toLocaleString('en-GB')} &nbsp;·&nbsp; ${rows.length} result${rows.length !== 1 ? 's' : ''}${search ? ` &nbsp;·&nbsp; Search: "${esc(search)}"` : ''}${dateFrom || dateTo ? ` &nbsp;·&nbsp; Date: ${esc(dateFrom || '…')} to ${esc(dateTo || '…')}` : ''}</p>
  </div>
  <div style="font-size:13px;font-weight:700;color:#1e293b;text-align:right">SAT Ecosystem<br><span style="font-weight:400;color:#64748b">Admin Export</span></div>
</div>
<table>
  <thead><tr>
    <th style="width:28px">#</th><th>Name / Email</th><th>Phone</th><th>Test</th>
    <th style="text-align:center">RW</th><th style="text-align:center">Math</th>
    <th style="text-align:center">Total</th><th>Date</th>
  </tr></thead>
  <tbody>${tableRows}</tbody>
</table>
<div class="footer">satecosystem.uz — Confidential — Admin use only</div>
<script>window.onload=function(){window.print()}<\/script>
</body></html>`;

    openPrintWindow(html, 1100, 750);
  }
}

// ─── Parents Tab ─────────────────────────────────────────────────────────────

/**
 * GSM-7's basic alphabet. A message written only from these is packed seven bits per
 * character, so 160 fit in one SMS — 153 once a message is split, because each part then
 * carries a concatenation header. A single character outside it (a curly apostrophe pasted
 * out of a word processor, an emoji, anything Cyrillic) promotes the *whole* message to UCS-2
 * and the limit drops to 70. That cliff is why this tab counts at all: a template that looks
 * one message long can quietly be sent, and billed, as three.
 */
const GSM7 =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡' +
  'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';

/** In GSM-7 too, but written as an escape pair, so each one costs two of the 160. */
const GSM7_EXTENDED = '^{}\\[~]|€';

interface SmsCost {
  chars: number;
  segments: number;
  unicode: boolean;
}

export function smsCost(text: string): SmsCost {
  let chars = 0;
  for (const ch of text) {
    if (GSM7.includes(ch)) chars += 1;
    else if (GSM7_EXTENDED.includes(ch)) chars += 2;
    else {
      // UCS-2 is billed per 16-bit unit, so `.length` is the right count here and an emoji
      // genuinely does cost two.
      const len = text.length;
      return { chars: len, segments: len <= 70 ? 1 : Math.ceil(len / 67), unicode: true };
    }
  }
  return { chars, segments: chars <= 160 ? 1 : Math.ceil(chars / 153), unicode: false };
}

/**
 * These numbers belong to people who never signed up here, and this page gets opened on a
 * staffroom projector. Enough digits showing to tell two families apart, not enough to dial.
 * One click reveals a row when somebody actually needs it.
 */
function maskPhone(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.length <= 6) return trimmed;
  return trimmed.slice(0, 4) + '•'.repeat(Math.max(3, trimmed.length - 6)) + trimmed.slice(-2);
}

const DEFAULT_TEMPLATE = 'Assalomu alaykum! {name} ning SAT sinov natijasi: {link}';

@Component({
  selector: 'app-admin-parents-tab',
  imports: [Badge, Button, Icon, Input],
  host: { class: 'block' },
  template: `
    <div class="space-y-5">
      <!--
        The message, written once and reused down the column. A template rather than a fixed
        string because the wording belongs to whoever runs the centre, not to us.
      -->
      <div class="rounded-xl border bg-card p-4 space-y-3">
        <div class="flex items-center gap-2">
          <svg [appIcon]="MessageSquare" class="h-4 w-4 text-muted-foreground"></svg>
          <p class="text-sm font-semibold">Message</p>
        </div>
        <textarea
          rows="2"
          class="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          [value]="template()"
          (input)="template.set($any($event.target).value)"
        ></textarea>
        <div class="flex flex-wrap items-center justify-between gap-3 text-xs">
          <p class="text-muted-foreground">
            &#123;name&#125; becomes the pupil's name, &#123;link&#125; becomes their results link.
          </p>
          <p [class]="costClass()">
            {{ worstCost().chars }} characters &middot; {{ worstCost().segments }} SMS
            @if (worstCost().unicode) {
              <span>&middot; Unicode</span>
            }
          </p>
        </div>
        @if (worstCost().unicode) {
          <p class="text-xs text-amber-600 dark:text-amber-500">
            A character outside the plain GSM alphabet cuts every one of these messages from 160
            to 70. Straight quotes and plain Latin letters keep it at 160.
          </p>
        }
      </div>

      <!-- Search -->
      <div class="flex items-center justify-between gap-3 flex-wrap">
        <div class="relative flex-1 min-w-[220px]">
          <svg
            [appIcon]="Search"
            class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
          ></svg>
          <input
            appInput
            class="pl-9"
            placeholder="Search by pupil, phone, or test…"
            [value]="search()"
            (input)="search.set($any($event.target).value)"
          />
        </div>
        <div class="flex items-center gap-2 text-sm text-muted-foreground">
          <svg [appIcon]="Users" class="h-4 w-4"></svg>
          <span>
            Showing <strong class="text-foreground">{{ rows().length }}</strong> of
            <strong class="text-foreground">{{ allRows().length }}</strong>
          </span>
          @if (search()) {
            <button type="button" class="text-primary hover:underline text-xs" (click)="search.set('')">
              Clear
            </button>
          }
        </div>
        <div class="flex items-center gap-2">
          <label for="parents-export-count" class="text-sm text-muted-foreground whitespace-nowrap">
            How many
          </label>
          <input
            appInput
            id="parents-export-count"
            type="number"
            min="1"
            step="1"
            inputmode="numeric"
            class="h-9 w-24"
            placeholder="All"
            title="Export only the first N rows shown below. Leave empty for all of them."
            [value]="exportCount() ?? ''"
            (input)="setExportCount($any($event.target).valueAsNumber)"
          />
          <button
            appButton
            variant="outline"
            size="sm"
            [disabled]="exportRows().length === 0"
            (click)="exportCsv()"
          >
            <svg [appIcon]="Download" class="h-4 w-4 mr-1.5"></svg>
            CSV ({{ exportRows().length }})
          </button>
          <button appButton size="sm" [disabled]="exportRows().length === 0" (click)="printPdf()">
            <svg [appIcon]="Printer" class="h-4 w-4 mr-1.5"></svg>
            Print / PDF ({{ exportRows().length }})
          </button>
        </div>
      </div>

      <!-- Table -->
      <div class="rounded-xl border bg-card overflow-hidden">
        @if (isLoading()) {
          <div class="flex items-center justify-center py-20 text-muted-foreground">
            <div class="animate-spin rounded-full h-6 w-6 border-b-2 border-primary mr-3"></div>
            Loading contacts…
          </div>
        } @else if (allRows().length === 0) {
          <!--
            The honest empty state, and it is what everyone sees on the first day: a row needs
            both a parent's number on the account and a finished sitting under a code. Nothing
            is back-filled, because there is nothing to back-fill from.
          -->
          <div class="text-center py-20 text-muted-foreground">
            <svg [appIcon]="MessageSquare" class="h-10 w-10 mx-auto mb-3 opacity-30"></svg>
            <p class="font-medium">Nobody here yet</p>
            <p class="text-sm mt-1 max-w-md mx-auto">
              A pupil appears once they have a parent's number saved and have finished a mock
              under a sitting code. Accounts made before we started asking have no number on
              file — the results page asks them for one when they share.
            </p>
          </div>
        } @else if (rows().length === 0) {
          <div class="text-center py-20 text-muted-foreground">
            <p class="font-medium">No pupils match that search</p>
          </div>
        } @else {
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b bg-muted/40">
                  <th class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide w-10">
                    #
                  </th>
                  <th class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                    Pupil
                  </th>
                  <th class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                    Parent's phone
                  </th>
                  <th class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                    Latest mock
                  </th>
                  <th class="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                    Score
                  </th>
                  <th class="text-right px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                    Link
                  </th>
                </tr>
              </thead>
              <tbody>
                @for (row of rows(); track row.user_id; let i = $index) {
                  <tr class="border-b last:border-0 hover:bg-muted/30 transition-colors align-top">
                    <td class="px-4 py-3 text-muted-foreground text-xs">{{ i + 1 }}</td>
                    <td class="px-4 py-3">
                      <p class="font-medium">{{ row.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground">{{ row.email }}</p>
                      @if (row.phone) {
                        <p class="text-xs text-muted-foreground font-mono">{{ row.phone }}</p>
                      }
                    </td>
                    <td class="px-4 py-3">
                      <div class="flex items-center gap-2">
                        <span class="font-mono whitespace-nowrap">{{ shownPhone(row) }}</span>
                        <button
                          type="button"
                          class="text-muted-foreground hover:text-foreground"
                          [attr.aria-label]="isRevealed(row) ? 'Hide number' : 'Show number'"
                          (click)="toggleReveal(row.user_id)"
                        >
                          <svg [appIcon]="isRevealed(row) ? EyeOff : Eye" class="h-4 w-4"></svg>
                        </button>
                      </div>
                    </td>
                    <td class="px-4 py-3">
                      <p>{{ row.test_title }}</p>
                      <p class="text-xs text-muted-foreground whitespace-nowrap">
                        {{ fmt(row.completed_at) }}
                      </p>
                    </td>
                    <td class="px-4 py-3 font-semibold whitespace-nowrap">
                      {{ row.total_score ?? '—' }}
                    </td>
                    <td class="px-4 py-3">
                      @if (row.share_state === 'live') {
                        <div class="flex items-center justify-end gap-2">
                          <button appButton variant="outline" size="sm" (click)="copyLink(row)">
                            {{ copied() === row.user_id + ':link' ? 'Copied' : 'Link' }}
                          </button>
                          <button appButton size="sm" (click)="copyMessage(row)">
                            <svg [appIcon]="Copy" class="h-4 w-4"></svg>
                            {{ copied() === row.user_id + ':message' ? 'Copied' : 'Copy SMS' }}
                          </button>
                        </div>
                      } @else {
                        <div class="flex justify-end">
                          <span appBadge variant="secondary" class="whitespace-nowrap">
                            {{ row.share_state === 'revoked' ? 'Turned off by pupil' : 'Link expired' }}
                          </span>
                        </div>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>

      <p class="text-xs text-muted-foreground">
        Nothing on this page sends anything. Copy a row and send it from the centre's own phone.
        The link opens that pupil's score report without an account, and the pupil can turn it off.
      </p>
    </div>
  `,
})
export class AdminParentsTab {
  private readonly admin = inject(AdminService);

  protected readonly Copy = Copy;
  protected readonly Download = Download;
  protected readonly Eye = Eye;
  protected readonly EyeOff = EyeOff;
  protected readonly MessageSquare = MessageSquare;
  protected readonly Printer = Printer;
  protected readonly Search = Search;
  protected readonly Users = Users;
  protected readonly fmt = fmtDate;

  protected readonly allRows = signal<ParentContactRow[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly search = signal('');
  protected readonly template = signal(DEFAULT_TEMPLATE);
  protected readonly copied = signal<string | null>(null);
  protected readonly revealed = signal<ReadonlySet<number>>(new Set<number>());

  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly rows = computed(() => {
    const q = this.search().trim().toLowerCase();
    if (!q) return this.allRows();
    return this.allRows().filter(
      (r) =>
        (r.full_name ?? '').toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        (r.phone ?? '').toLowerCase().includes(q) ||
        r.parent_phone.toLowerCase().includes(q) ||
        r.test_title.toLowerCase().includes(q),
    );
  });

  /** "How many" beside the exports: null is every row the search shows. */
  protected readonly exportCount = signal<number | null>(null);

  /** The first `exportCount` rows, in the order the table shows them, search applied. */
  protected readonly exportRows = computed(() => {
    const n = this.exportCount();
    const rows = this.rows();
    return n === null ? rows : rows.slice(0, n);
  });

  protected setExportCount(value: number): void {
    this.exportCount.set(Number.isFinite(value) && value >= 1 ? Math.floor(value) : null);
  }

  /**
   * The cost of the *longest* message in the list, not of the template on its own. A template
   * that fits in one SMS can still cross 160 once the longest name in the cohort is substituted
   * in, and the number that matters is the one that will be billed.
   */
  protected readonly worstCost = computed(() => {
    const sendable = this.rows().filter((r) => r.share_state === 'live');
    if (sendable.length === 0) return smsCost(this.template());
    return sendable
      .map((r) => smsCost(this.compose(r)))
      .reduce((a, b) =>
        b.segments > a.segments || (b.segments === a.segments && b.chars > a.chars) ? b : a,
      );
  });

  protected readonly costClass = computed(() =>
    this.worstCost().segments > 1
      ? 'font-medium text-amber-600 dark:text-amber-500'
      : 'text-muted-foreground',
  );

  constructor() {
    this.admin.getParentContacts().subscribe({
      next: (rows) => {
        this.allRows.set(rows);
        this.isLoading.set(false);
      },
      error: () => this.isLoading.set(false),
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.copiedTimer));
  }

  protected isRevealed(row: ParentContactRow): boolean {
    return this.revealed().has(row.user_id);
  }

  protected shownPhone(row: ParentContactRow): string {
    return this.isRevealed(row) ? row.parent_phone : maskPhone(row.parent_phone);
  }

  protected toggleReveal(id: number): void {
    this.revealed.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected compose(row: ParentContactRow): string {
    return this.template()
      .replace(/\{name\}/g, row.full_name ?? "O'quvchi")
      .replace(/\{link\}/g, row.share_url ?? '')
      .trim();
  }

  protected copyMessage(row: ParentContactRow): void {
    if (!row.share_url) return;
    void navigator.clipboard.writeText(this.compose(row));
    this.flash(row.user_id, 'message');
  }

  protected copyLink(row: ParentContactRow): void {
    if (!row.share_url) return;
    void navigator.clipboard.writeText(row.share_url);
    this.flash(row.user_id, 'link');
  }

  private flash(id: number, what: 'message' | 'link'): void {
    this.copied.set(id + ':' + what);
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(null), 1500);
  }

  /**
   * The exports print every parent's number in full: the mask above is for the projector, and
   * a list somebody downloaded on purpose is for ringing the parents. The results link travels
   * only in the CSV, only while it still opens, because on paper nobody can click it.
   */
  protected exportCsv(): void {
    const header = 'Pupil,Email,Pupil Phone,Parent Phone,Latest Mock,Score,Date,Results Link';
    const lines = [
      header,
      ...this.exportRows().map((r) =>
        [
          safe(r.full_name),
          safe(r.email),
          safe(r.phone?.trim() ? displayPhone(r.phone) : ''),
          safe(displayPhone(r.parent_phone)),
          safe(r.test_title),
          safe(r.total_score),
          fmtDate(r.completed_at),
          r.share_state === 'live' ? safe(r.share_url) : '',
        ].join(','),
      ),
    ];
    downloadCsv(lines, 'parent_contacts.csv');
  }

  protected printPdf(): void {
    const rows = this.exportRows();
    const search = this.search();
    const dash = '<span style="color:#cbd5e1">—</span>';
    const tableRows = rows
      .map(
        (r, i) => `
      <tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'}">
        <td style="color:#94a3b8;font-size:11px">${i + 1}</td>
        <td><strong>${esc(r.full_name)}</strong><br><span style="color:#64748b;font-size:10px">${esc(r.email)}</span></td>
        <td style="white-space:nowrap">${r.phone?.trim() ? esc(displayPhone(r.phone)) : dash}</td>
        <td style="white-space:nowrap;font-weight:600">${esc(displayPhone(r.parent_phone))}</td>
        <td>${esc(r.test_title)}<br><span style="color:#64748b;font-size:10px">${fmtDate(r.completed_at)}</span></td>
        <td style="text-align:center;font-weight:700;color:${(r.total_score ?? 0) >= 1200 ? '#16a34a' : (r.total_score ?? 0) >= 1000 ? '#ca8a04' : '#dc2626'}">${r.total_score ?? '—'}</td>
      </tr>`,
      )
      .join('');

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Parent Contacts</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:'Segoe UI',Arial,sans-serif;font-size:12px;color:#0f172a;padding:28px 32px}
  .header{display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:20px;border-bottom:2px solid #1e293b;padding-bottom:14px}
  .header h1{font-size:18px;font-weight:700;color:#1e293b}
  .meta{color:#64748b;font-size:11px;margin-top:5px}
  table{width:100%;border-collapse:collapse}
  th{background:#1e293b;color:#fff;padding:8px 10px;text-align:left;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.05em}
  td{padding:7px 10px;border-bottom:1px solid #e2e8f0;vertical-align:top}
  .footer{margin-top:16px;color:#94a3b8;font-size:10px;text-align:center;border-top:1px solid #e2e8f0;padding-top:10px}
  @media print{body{padding:0 12px} @page{margin:1.5cm}}
</style></head>
<body>
<div class="header">
  <div>
    <h1>SAT Ecosystem — Parent Contacts</h1>
    <p class="meta">Generated: ${new Date().toLocaleString('en-GB')} &nbsp;·&nbsp; ${rows.length < this.rows().length ? `first ${rows.length} of ${this.rows().length}` : `${rows.length} pupil${rows.length !== 1 ? 's' : ''}`}${search ? ` &nbsp;·&nbsp; Search: "${esc(search)}"` : ''}</p>
  </div>
  <div style="font-size:13px;font-weight:700;color:#1e293b;text-align:right">SAT Ecosystem<br><span style="font-weight:400;color:#64748b">Admin Export</span></div>
</div>
<table>
  <thead><tr>
    <th style="width:28px">#</th><th>Pupil / Email</th><th>Pupil's phone</th><th>Parent's phone</th>
    <th>Latest mock</th><th style="text-align:center">Score</th>
  </tr></thead>
  <tbody>${tableRows}</tbody>
</table>
<div class="footer">satecosystem.uz — Confidential — Admin use only</div>
<script>window.onload=function(){window.print()}<\/script>
</body></html>`;

    openPrintWindow(html, 1000, 750);
  }
}

// ─── Page Shell ──────────────────────────────────────────────────────────────

type Tab = 'results' | 'users' | 'parents';

@Component({
  selector: 'app-admin-mock-results-page',
  imports: [AdminResultsTab, AdminUsersTab, AdminParentsTab, Icon],
  host: { class: 'block' },
  template: `
    <div class="max-w-7xl mx-auto space-y-6">
      @if (!embedded()) {
        <div>
          <h1 class="text-2xl font-bold">Natijalar eksporti</h1>
          <p class="text-muted-foreground mt-1 text-sm">
            Test natijalarini ko'ring va barcha ro'yxatdan o'tgan o'quvchilarni yuklab oling
          </p>
        </div>
      }

      <!-- Tab bar -->
      <div class="flex gap-1 border-b">
        <button type="button" [class]="tabClass('results')" (click)="tab.set('results')">
          <svg [appIcon]="FileText" class="h-4 w-4"></svg>
          Test Results
        </button>
        <button type="button" [class]="tabClass('users')" (click)="tab.set('users')">
          <svg [appIcon]="UserCheck" class="h-4 w-4"></svg>
          Registered Users
        </button>
        <button type="button" [class]="tabClass('parents')" (click)="tab.set('parents')">
          <svg [appIcon]="MessageSquare" class="h-4 w-4"></svg>
          Parents
        </button>
      </div>

      @if (tab() === 'results') {
        <app-admin-results-tab />
      } @else if (tab() === 'users') {
        <app-admin-users-tab />
      } @else {
        <app-admin-parents-tab />
      }
    </div>
  `,
})
export class AdminMockResultsPage {
  /** Shown as a tab of Hisobotlar, where the tab itself is the heading. */
  readonly embedded = input(false);
  protected readonly FileText = FileText;
  protected readonly UserCheck = UserCheck;
  protected readonly MessageSquare = MessageSquare;

  protected readonly tab = signal<Tab>('results');

  protected tabClass(name: Tab): string {
    return `flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
      this.tab() === name
        ? 'border-primary text-primary'
        : 'border-transparent text-muted-foreground hover:text-foreground'
    }`;
  }
}

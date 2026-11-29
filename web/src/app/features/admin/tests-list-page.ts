import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  Braces,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit,
  FileUp,
  MoreHorizontal,
  Plus,
  Star,
  StarOff,
  Trash2,
} from 'lucide';
import { Badge, Button, DROPDOWN_MENU, Icon, TABLE, ToastService } from '@ui';
import { TestService, type TestListResponse } from '@core/tests';
import type { Test } from '@core/exam/exam.types';
import { apiErrorMessage } from '@core/api/api-error';
import { TestJsonDialog } from './test-json-dialog';

/**
 * Port of frontend/src/components/features/admin/TestList.tsx — `/admin/tests`.
 *
 * React Query held two separate caches here: `['admin-tests', page]` for the paged "All" tab
 * and `['admin-tests-all-mocks']` for the Mocks tab, each `enabled` only for its own tab. Both
 * are reproduced as signals that fetch the first time their tab is opened and are not re-fetched
 * when the tab is revisited. Delete and hero invalidated `['admin-tests']` only, so the Mocks
 * list deliberately does not refresh after either — that is the old behaviour, kept.
 */

const PAGE_SIZE = 50;

/** The Mocks tab: titles beginning with "m", ordered by the number inside the title. */
function mockTests(items: Test[]): Test[] {
  return items
    .filter((t) => t.title.toLowerCase().startsWith('m'))
    .sort((a, b) => {
      const numA = parseInt(a.title.replace(/\D/g, ''), 10) || 0;
      const numB = parseInt(b.title.replace(/\D/g, ''), 10) || 0;
      return numA - numB;
    });
}

@Component({
  selector: 'app-admin-tests-list-page',
  imports: [Badge, Button, Icon, RouterLink, TestJsonDialog, ...DROPDOWN_MENU, ...TABLE],
  host: { class: 'block' },
  template: `
    @if (isLoading()) {
      <div>Loading tests...</div>
    } @else {
      <div class="space-y-6">
        <div class="flex items-center justify-between">
          <div>
            <h2 class="text-3xl font-bold tracking-tight">Tests</h2>
            <p class="text-muted-foreground">
              Manage your SAT practice tests and question banks.
            </p>
          </div>
          <app-dropdown-menu align="end">
            <button appDropdownTrigger appButton>
              <svg [appIcon]="Plus" class="mr-2 h-4 w-4"></svg>
              Create Test
              <svg [appIcon]="ChevronDown" class="ml-2 h-4 w-4"></svg>
            </button>
            <a appDropdownMenuItem routerLink="/admin/tests/new">
              <svg [appIcon]="Plus" class="mr-2 h-4 w-4"></svg>
              Create Manually
            </a>
            <a appDropdownMenuItem routerLink="/admin/create-test">
              <svg [appIcon]="FileUp" class="mr-2 h-4 w-4"></svg>
              Import from OCR
            </a>
          </app-dropdown-menu>
        </div>

        <!-- Filter tabs -->
        <div class="flex gap-1 border-b">
          <button type="button" [class]="tabClass('all')" (click)="setFilter('all')">All</button>
          <button type="button" [class]="tabClass('mocks')" (click)="setFilter('mocks')">
            Mocks
          </button>
        </div>

        <div class="rounded-md border">
          <table appTable>
            <thead appTableHeader>
              <tr appTableRow>
                <th appTableHead>Title</th>
                <th appTableHead>Type</th>
                <th appTableHead>Status</th>
                <th appTableHead>Questions</th>
                <th appTableHead class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody appTableBody>
              @for (test of tests(); track test.id) {
                <tr appTableRow>
                  <td appTableCell class="font-medium">{{ test.title }}</td>
                  <td appTableCell class="capitalize">{{ typeLabel(test) }}</td>
                  <td appTableCell>
                    <div class="flex flex-wrap gap-1">
                      <span appBadge [variant]="test.is_published ? 'default' : 'secondary'">
                        {{ test.is_published ? 'Published' : 'Draft' }}
                      </span>
                      @if (test.is_hero_test) {
                        <span
                          appBadge
                          variant="outline"
                          class="border-amber-400 bg-amber-50 text-amber-600"
                        >
                          ⭐ Hero
                        </span>
                      }
                    </div>
                  </td>
                  <td appTableCell>{{ questionCount(test) }}</td>
                  <td appTableCell class="text-right">
                    <app-dropdown-menu align="end">
                      <button appDropdownTrigger appButton variant="ghost" class="h-8 w-8 p-0">
                        <span class="sr-only">Open menu</span>
                        <svg [appIcon]="MoreHorizontal" class="h-4 w-4"></svg>
                      </button>
                      <a appDropdownMenuItem [routerLink]="['/admin/tests', test.id]">
                        <svg [appIcon]="Edit" class="mr-2 h-4 w-4"></svg>
                        Edit
                      </a>
                      <button appDropdownMenuItem type="button" (click)="showJson(test)">
                        <svg [appIcon]="Braces" class="mr-2 h-4 w-4"></svg>
                        Get JSON
                      </button>
                      <button
                        appDropdownMenuItem
                        type="button"
                        [disabled]="heroPending()"
                        (click)="toggleHero(test)"
                      >
                        @if (test.is_hero_test) {
                          <svg [appIcon]="StarOff" class="mr-2 h-4 w-4"></svg>
                          Remove from Hero Page
                        } @else {
                          <svg [appIcon]="Star" class="mr-2 h-4 w-4 text-amber-500"></svg>
                          Set as Hero Page Test
                        }
                      </button>
                      <button
                        appDropdownMenuItem
                        type="button"
                        class="text-destructive"
                        (click)="remove(test)"
                      >
                        <svg [appIcon]="Trash2" class="mr-2 h-4 w-4"></svg>
                        Delete
                      </button>
                    </app-dropdown-menu>
                  </td>
                </tr>
              } @empty {
                <tr appTableRow>
                  <td appTableCell colspan="5" class="h-24 text-center">
                    No tests found. Create one to get started.
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>

        @if (total() > 0) {
          <div class="flex items-center justify-between rounded-md border px-4 py-3">
            <p class="text-sm text-muted-foreground">
              Showing {{ startItem() }}–{{ endItem() }} of {{ total() }} tests
            </p>
            @if (filter() === 'all' && totalPages() > 1) {
              <div class="flex items-center gap-2">
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  [disabled]="page() === 1"
                  (click)="goToPage(page() - 1)"
                >
                  <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
                  Previous
                </button>
                <span class="px-2 text-sm">Page {{ page() }} of {{ totalPages() }}</span>
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  [disabled]="page() === totalPages()"
                  (click)="goToPage(page() + 1)"
                >
                  Next
                  <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
                </button>
              </div>
            }
          </div>
        }
      </div>
    }
    <app-test-json-dialog [(open)]="jsonOpen" [testId]="jsonTest()?.id ?? null" [testTitle]="jsonTest()?.title ?? ''" />
  `,
})
export class AdminTestsListPage {
  private readonly tests$ = inject(TestService);
  private readonly toast = inject(ToastService);

  protected readonly Braces = Braces;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Edit = Edit;
  protected readonly FileUp = FileUp;
  protected readonly MoreHorizontal = MoreHorizontal;
  protected readonly Plus = Plus;
  protected readonly Star = Star;
  protected readonly StarOff = StarOff;
  protected readonly Trash2 = Trash2;

  protected readonly filter = signal<'all' | 'mocks'>('all');
  protected readonly page = signal(1);
  protected readonly heroPending = signal(false);
  /** The test whose JSON the dialog shows. */
  protected readonly jsonTest = signal<Pick<Test, 'id' | 'title'> | null>(null);
  protected readonly jsonOpen = signal(false);

  protected showJson(test: Test): void {
    this.jsonTest.set({ id: test.id, title: test.title });
    this.jsonOpen.set(true);
  }

  private readonly allData = signal<TestListResponse | null>(null);
  private readonly mocksData = signal<Test[] | null>(null);
  private readonly loadingAll = signal(true);
  private readonly loadingMocks = signal(false);

  protected readonly tests = computed(() =>
    this.filter() === 'mocks' ? (this.mocksData() ?? []) : (this.allData()?.items ?? []),
  );
  protected readonly isLoading = computed(() =>
    this.filter() === 'mocks' ? this.loadingMocks() : this.loadingAll(),
  );
  protected readonly totalPages = computed(() =>
    this.filter() === 'mocks' ? 1 : (this.allData()?.total_pages ?? 1),
  );
  protected readonly total = computed(() =>
    this.filter() === 'mocks' ? this.tests().length : (this.allData()?.total ?? 0),
  );
  protected readonly startItem = computed(() => {
    if (this.total() === 0) return 0;
    return this.filter() === 'mocks' ? 1 : (this.page() - 1) * PAGE_SIZE + 1;
  });
  protected readonly endItem = computed(() =>
    this.filter() === 'mocks' ? this.total() : Math.min(this.page() * PAGE_SIZE, this.total()),
  );

  constructor() {
    this.loadAll();
  }

  protected tabClass(tab: 'all' | 'mocks'): string {
    const active = this.filter() === tab;
    return `px-4 py-2 text-sm font-medium capitalize border-b-2 transition-colors ${
      active
        ? 'border-primary text-primary'
        : 'border-transparent text-muted-foreground hover:text-foreground'
    }`;
  }

  protected typeLabel(test: Test): string {
    return test.test_type.replace('_', ' ');
  }

  protected questionCount(test: Test): number {
    return test.modules?.reduce((acc, mod) => acc + (mod.questions?.length ?? 0), 0) ?? 0;
  }

  protected setFilter(next: 'all' | 'mocks'): void {
    this.filter.set(next);
    this.page.set(1);
    if (next === 'mocks') {
      if (this.mocksData() === null) this.loadMocks();
    } else if (this.allData() === null) {
      this.loadAll();
    }
  }

  protected goToPage(next: number): void {
    this.page.set(next);
    this.loadAll();
  }

  private loadAll(): void {
    if (this.allData() === null) this.loadingAll.set(true);
    this.tests$.getAllTestsAdmin(this.page(), PAGE_SIZE).subscribe({
      next: (data) => {
        this.allData.set(data);
        this.loadingAll.set(false);
      },
      error: () => this.loadingAll.set(false),
    });
  }

  /** React asked for 200 in one go and filtered client-side; so does this. */
  private loadMocks(): void {
    this.loadingMocks.set(true);
    this.tests$.getAllTestsAdmin(1, 200).subscribe({
      next: (data) => {
        this.mocksData.set(mockTests(data.items));
        this.loadingMocks.set(false);
      },
      error: () => this.loadingMocks.set(false),
    });
  }

  protected remove(test: Test): void {
    this.tests$.deleteTest(test.id).subscribe({
      next: () => {
        this.toast.toast({ title: 'Test deleted successfully' });
        this.loadAll();
      },
    });
  }

  protected toggleHero(test: Test): void {
    const isHero = !!test.is_hero_test;
    this.heroPending.set(true);
    const request$ = isHero ? this.tests$.unsetHeroTest(test.id) : this.tests$.setHeroTest(test.id);
    request$.subscribe({
      next: () => {
        this.heroPending.set(false);
        this.toast.toast({
          title: isHero ? 'Removed from hero page' : 'Set as hero page test!',
        });
        this.loadAll();
      },
      error: (err: unknown) => {
        this.heroPending.set(false);
        this.toast.toast({
          title: 'Error',
          description: apiErrorMessage(err, 'Failed'),
          variant: 'destructive',
        });
      },
    });
  }
}

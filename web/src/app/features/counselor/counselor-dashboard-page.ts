import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowRight,
  ClipboardList,
  Copy,
  GraduationCap,
  Pencil,
  Plus,
  UserCheck,
  UserX,
  Users,
} from 'lucide';
import { Button, DIALOG, Icon, Input, Label, ToastService } from '@ui';
import { CounselorService, type CounselorClass } from '@core/counselor';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';
import { ClassEditDialog } from './class-edit-dialog';

/**
 * Port of frontend/src/pages/counselor/CounselorDashboard.tsx — `/counselor`.
 *
 * The copy is Uzbek, as on the live site; this is the one area of the product written for
 * the counselors themselves rather than for students, and it is left exactly as they read it.
 */

interface StatCard {
  label: string;
  value: number;
  icon: typeof Users;
  color: string;
}

@Component({
  selector: 'app-counselor-dashboard-page',
  imports: [Button, ClassEditDialog, Icon, Input, Label, RouterLink, ...DIALOG],
  host: { class: 'block space-y-6' },
  template: `
    <div class="flex items-center justify-between">
      <div>
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="GraduationCap" class="h-6 w-6 text-brand-600"></svg>
          My Classes
        </h1>
        <p class="mt-1 text-muted-foreground">Barcha sinflaringiz va talabalar holati</p>
      </div>
      <button
        appButton
        class="gap-2 bg-brand-800 text-white hover:bg-brand-700"
        (click)="createOpen.set(true)"
      >
        <svg [appIcon]="Plus" class="h-4 w-4"></svg>
        Yangi sinf
      </button>
    </div>

    <!-- Stats -->
    <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      @for (s of stats(); track s.label) {
        <div class="flex items-center gap-4 rounded-2xl border bg-card p-5">
          <div [class]="statIconClass(s)">
            <svg [appIcon]="s.icon" class="h-6 w-6 text-white"></svg>
          </div>
          <div>
            <p class="text-2xl font-black text-foreground">{{ s.value }}</p>
            <p class="text-sm text-muted-foreground">{{ s.label }}</p>
          </div>
        </div>
      }
    </div>

    <!-- Classes grid -->
    @if (isLoading()) {
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        @for (i of [1, 2, 3]; track i) {
          <div class="h-40 animate-pulse rounded-2xl bg-muted"></div>
        }
      </div>
    } @else if (classes().length === 0) {
      <div class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-20 text-center">
        <svg [appIcon]="GraduationCap" class="mx-auto mb-3 h-12 w-12 text-muted-foreground/30"></svg>
        <p class="font-semibold text-muted-foreground">Hali sinflar yo'q</p>
        <p class="mt-1 text-sm text-muted-foreground/60">Birinchi sinfingizni yarating</p>
      </div>
    } @else {
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        @for (cls of classes(); track cls.id) {
          <div class="space-y-4 rounded-2xl border bg-card p-5 transition-shadow hover:shadow-md">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <h3 class="truncate font-bold text-foreground">{{ cls.name }}</h3>
                @if (cls.description) {
                  <p class="mt-0.5 truncate text-xs text-muted-foreground">{{ cls.description }}</p>
                }
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <div class="flex items-center gap-1.5 rounded-lg bg-muted px-2 py-1">
                  <span class="font-mono text-sm font-bold tracking-widest">
                    {{ cls.join_code }}
                  </span>
                  <button
                    type="button"
                    class="text-muted-foreground hover:text-foreground"
                    (click)="copyCode(cls.join_code)"
                  >
                    <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
                  </button>
                </div>
                <button
                  type="button"
                  class="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-brand-700"
                  title="Tahrirlash"
                  (click)="edit(cls)"
                >
                  <svg [appIcon]="Pencil" class="h-3.5 w-3.5"></svg>
                </button>
              </div>
            </div>

            <div class="grid grid-cols-3 gap-2 text-center text-xs">
              <div class="rounded-lg bg-muted/50 py-2">
                <p class="text-base font-bold text-foreground">{{ cls.member_count }}</p>
                <p class="text-muted-foreground">Jami</p>
              </div>
              <div class="rounded-lg bg-emerald-50 py-2 dark:bg-emerald-900/20">
                <p class="text-base font-bold text-emerald-600">{{ cls.active_member_count }}</p>
                <p class="text-emerald-600/70">Faol</p>
              </div>
              <div class="rounded-lg bg-red-50 py-2 dark:bg-red-900/20">
                <p class="text-base font-bold text-red-500">
                  {{ cls.member_count - cls.active_member_count }}
                </p>
                <p class="text-red-500/70">O'chirilgan</p>
              </div>
            </div>

            <div class="flex items-center justify-between rounded-lg bg-brand-100/50 px-3 py-2 text-xs dark:bg-brand-900/20">
              <span class="text-muted-foreground">O'rtacha ball</span>
              <span class="font-bold text-brand-700">{{ cls.avg_latest_score ?? '—' }}</span>
              <span class="text-muted-foreground">Testlar</span>
              <span class="font-bold text-brand-700">{{ cls.total_tests_taken }}</span>
            </div>

            <a
              [routerLink]="['/counselor/classes', cls.id]"
              class="flex items-center justify-center gap-1.5 text-sm font-semibold text-brand-600 transition-colors hover:text-brand-700"
            >
              Ko'rish
              <svg [appIcon]="ArrowRight" class="h-4 w-4"></svg>
            </a>
          </div>
        }
      </div>
    }

    <!-- Create dialog -->
    <app-dialog [(open)]="createOpen" class="sm:max-w-sm">
      <div appDialogHeader>
        <h2 appDialogTitle>{{ createdCode() ? 'Sinf yaratildi!' : 'Yangi sinf yaratish' }}</h2>
      </div>

      @if (createdCode(); as code) {
        <div class="space-y-4 pt-2 text-center">
          <p class="text-sm text-muted-foreground">Quyidagi kodni talabalar bilan ulashing:</p>
          <div class="flex items-center justify-center gap-2">
            <span class="font-mono text-3xl font-black tracking-widest text-brand-600">
              {{ code }}
            </span>
            <button
              type="button"
              class="text-muted-foreground hover:text-foreground"
              (click)="copyCode(code)"
            >
              <svg [appIcon]="Copy" class="h-5 w-5"></svg>
            </button>
          </div>
          <button appButton class="w-full" (click)="closeCreate()">Yopish</button>
        </div>
      } @else {
        <div class="space-y-4 pt-2">
          <div class="space-y-1.5">
            <label appLabel>Sinf nomi *</label>
            <input
              appInput
              placeholder="masalan: 11-A SAT guruh"
              [value]="name()"
              (input)="name.set($any($event.target).value)"
            />
          </div>
          <div class="space-y-1.5">
            <label appLabel>Tavsif (ixtiyoriy)</label>
            <input
              appInput
              placeholder="masalan: Toshkent shahri, 2026 September"
              [value]="description()"
              (input)="description.set($any($event.target).value)"
            />
          </div>
          <button
            appButton
            class="w-full bg-brand-800 text-white hover:bg-brand-700"
            [disabled]="isCreating() || !name().trim()"
            (click)="create()"
          >
            {{ isCreating() ? 'Yaratilmoqda…' : 'Yaratish' }}
          </button>
        </div>
      }
    </app-dialog>

    <!-- Edit dialog -->
    <app-class-edit-dialog
      [cls]="editing()"
      [(open)]="editOpen"
      (saved)="patchClass($event)"
      (deleted)="dropClass($event)"
    />
  `,
})
export class CounselorDashboardPage {
  private readonly counselor = inject(CounselorService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowRight = ArrowRight;
  protected readonly Copy = Copy;
  protected readonly GraduationCap = GraduationCap;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;

  protected readonly classes = signal<CounselorClass[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly createOpen = signal(false);
  protected readonly createdCode = signal<string | null>(null);
  protected readonly isCreating = signal(false);
  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly editing = signal<CounselorClass | null>(null);
  protected readonly editOpen = signal(false);

  private readonly totalStudents = computed(() =>
    this.classes().reduce((s, c) => s + c.member_count, 0),
  );
  private readonly activeStudents = computed(() =>
    this.classes().reduce((s, c) => s + c.active_member_count, 0),
  );

  protected readonly stats = computed<StatCard[]>(() => [
    {
      label: 'Jami sinflar',
      value: this.classes().length,
      icon: GraduationCap,
      color: 'bg-brand-800',
    },
    { label: 'Jami talabalar', value: this.totalStudents(), icon: Users, color: 'bg-brand-600' },
    {
      label: 'Faol (obunali)',
      value: this.activeStudents(),
      icon: UserCheck,
      color: 'bg-emerald-500',
    },
    {
      label: "O'chirilgan",
      value: this.totalStudents() - this.activeStudents(),
      icon: UserX,
      color: 'bg-red-500',
    },
    {
      label: 'Yechilgan testlar',
      value: this.classes().reduce((s, c) => s + c.total_tests_taken, 0),
      icon: ClipboardList,
      color: 'bg-brand-700',
    },
  ]);

  constructor() {
    this.load();

    // React cleared the code in `onOpenChange`; closing by backdrop or Escape must clear it too.
    effect(() => {
      if (!this.createOpen()) this.createdCode.set(null);
    });
  }

  private load(): void {
    this.counselor
      .listClasses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (classes) => {
          this.classes.set(classes);
          this.isLoading.set(false);
        },
        error: () => {
          this.classes.set([]);
          this.isLoading.set(false);
        },
      });
  }

  protected create(): void {
    this.isCreating.set(true);
    this.counselor
      .createClass({ name: this.name(), description: this.description() || undefined })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (cls) => {
          this.isCreating.set(false);
          this.load();
          this.name.set('');
          this.description.set('');
          this.createdCode.set(cls.join_code);
        },
        error: (err: unknown) => {
          this.isCreating.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Xatolik',
            description: apiErrorMessage(err, ''),
          });
        },
      });
  }

  protected closeCreate(): void {
    this.createOpen.set(false);
    this.createdCode.set(null);
  }

  protected edit(cls: CounselorClass): void {
    this.editing.set(cls);
    this.editOpen.set(true);
  }

  /**
   * The PATCH response is a whole `ClassResponse`, counts included, so the card is patched in
   * place rather than the whole list refetched — the grid does not flash.
   */
  protected patchClass(updated: CounselorClass): void {
    this.classes.update((list) => list.map((c) => (c.id === updated.id ? updated : c)));
  }

  protected dropClass(id: number): void {
    this.classes.update((list) => list.filter((c) => c.id !== id));
  }

  protected copyCode(code: string): void {
    void navigator.clipboard.writeText(code);
    this.toasts.toast({ title: 'Kod nusxalandi!', description: code });
  }

  protected statIconClass(stat: StatCard): string {
    return cn('w-12 h-12 rounded-xl flex items-center justify-center shrink-0', stat.color);
  }
}

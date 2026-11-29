import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { catchError, debounceTime, distinctUntilChanged, map, of, switchMap } from 'rxjs';
import { Loader2, Search, UserRound } from 'lucide';
import { Button, Icon, Input, POPOVER } from '@ui';
import { AdminService, type AdminUser } from '@core/admin';

/** Fewer characters than this match half the school, so nothing is asked. */
const MIN_SEARCH = 2;
const PAGE_SIZE = 8;

/** One settled search: the term it answered, and what came back. */
interface SearchResult {
  term: string;
  users: AdminUser[];
  failed: boolean;
}

/**
 * The existing pupil a manual sale is for: a search box whose matches drop down in a popover,
 * and once somebody is picked, their name in place of the box.
 *
 * A copy of the promo-code form's picker with the sale form's Uzbek words — pages do not import
 * across features. `value` is the user id and `label` the name shown for it; the sale form sets
 * both itself when a 409 says the email or phone already belongs to somebody, which is all it
 * has — the email line appears only for a pupil picked here, since the list row carried it.
 *
 * It debounces: every keystroke inside a modal would otherwise fire at `/users` while the admin
 * is still spelling a surname, and `switchMap` drops the answer to a term they have already
 * typed past.
 */
@Component({
  selector: 'app-pupil-picker',
  imports: [Button, Icon, Input, ...POPOVER],
  template: `
    @if (value() !== null) {
      <div class="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <svg [appIcon]="UserRound" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
          <div class="min-w-0">
            <p class="truncate text-sm font-medium">{{ shownName() }}</p>
            @if (shownEmail(); as email) {
              <p class="truncate text-xs text-muted-foreground">{{ email }}</p>
            }
          </div>
        </div>
        @if (!disabled()) {
          <button
            appButton
            type="button"
            variant="ghost"
            size="sm"
            class="shrink-0"
            (click)="clear()"
          >
            Almashtirish
          </button>
        }
      </div>
    } @else {
      <app-popover
        [(open)]="popoverOpen"
        align="start"
        contentClass="w-80 max-w-[calc(100vw-2rem)] p-1"
        class="w-full [&>span]:w-full"
      >
        <div appPopoverTrigger class="relative w-full">
          <svg
            [appIcon]="Search"
            class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          ></svg>
          <input
            #searchInput
            appInput
            class="pl-9"
            autocomplete="off"
            role="combobox"
            aria-autocomplete="list"
            placeholder="O'quvchini ism yoki email bo'yicha qidiring…"
            [id]="inputId()"
            [value]="query()"
            [disabled]="disabled()"
            [attr.aria-expanded]="popoverOpen()"
            [attr.aria-invalid]="invalid() || null"
            (input)="onInput($any($event.target).value)"
            (click)="$event.stopPropagation(); reopen()"
            (focus)="reopen()"
            (keydown)="onKeydown($event)"
          />
        </div>

        @if (searching()) {
          <p class="flex items-center justify-center gap-2 px-2 py-4 text-sm text-muted-foreground">
            <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin"></svg>
            Qidirilmoqda…
          </p>
        } @else if (failed()) {
          <p class="px-2 py-4 text-center text-sm text-destructive">
            Qidiruv amalga oshmadi. Qayta urinish uchun yana yozing.
          </p>
        } @else if (results().length === 0) {
          <p class="px-2 py-4 text-center text-sm text-muted-foreground">
            “{{ settledTerm() }}” bo'yicha o'quvchi topilmadi.
          </p>
        } @else {
          <ul role="listbox" class="max-h-72 overflow-y-auto">
            @for (u of results(); track u.id; let i = $index) {
              <li role="option" [attr.aria-selected]="i === active()">
                <button
                  type="button"
                  class="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left outline-none"
                  [class.bg-accent]="i === active()"
                  [class.text-accent-foreground]="i === active()"
                  (mouseenter)="active.set(i)"
                  (click)="pick(u)"
                >
                  <span class="min-w-0">
                    <span class="block truncate text-sm font-medium">{{
                      u.full_name || u.email
                    }}</span>
                    <span class="block truncate text-xs text-muted-foreground">{{ u.email }}</span>
                  </span>
                  @if (!u.is_active) {
                    <span class="shrink-0 text-xs text-muted-foreground">Nofaol</span>
                  }
                </button>
              </li>
            }
          </ul>
        }
      </app-popover>
    }
  `,
  host: { class: 'block' },
})
export class PupilPickerComponent {
  private readonly admin = inject(AdminService);
  private readonly injector = inject(Injector);

  /** The picked pupil's id; null until somebody is picked. */
  readonly value = model<number | null>(null);
  /** What the chip says for `value` — the list row's name, or the code's `target_name`. */
  readonly label = model<string | null>(null);
  readonly disabled = input(false);
  /** Marks the box for a screen reader when the form says a pupil is still missing. */
  readonly invalid = input(false);
  /** So the form's `<label for>` can point at the search box. */
  readonly inputId = input('pupil-picker');

  protected readonly UserRound = UserRound;
  protected readonly Search = Search;
  protected readonly Loader2 = Loader2;

  protected readonly query = signal('');
  protected readonly popoverOpen = signal(false);
  /** Keyboard highlight within `results`. */
  protected readonly active = signal(0);
  private readonly settled = signal<SearchResult>({ term: '', users: [], failed: false });
  /** The row picked here, kept for its email; a seeded value has none. */
  private readonly picked = signal<AdminUser | null>(null);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');

  protected readonly term = computed(() => this.query().trim());
  protected readonly settledTerm = computed(() => this.settled().term);
  protected readonly results = computed(() => this.settled().users);
  protected readonly failed = computed(() => this.settled().failed);
  /** Covers the debounce as well as the request, so a stale list never shows as the answer. */
  protected readonly searching = computed(
    () => this.term().length >= MIN_SEARCH && this.term() !== this.settled().term,
  );

  protected readonly shownName = computed(() => {
    const picked = this.picked();
    if (picked && picked.id === this.value()) return picked.full_name || picked.email;
    return this.label() || "O'quvchi #" + this.value();
  });
  protected readonly shownEmail = computed(() => {
    const picked = this.picked();
    if (!picked || picked.id !== this.value() || !picked.full_name) return null;
    return picked.email;
  });

  constructor() {
    toObservable(this.term)
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap((term) => {
          if (term.length < MIN_SEARCH) return of<SearchResult>({ term, users: [], failed: false });
          return this.admin
            .getUsers({ search: term, role: 'student', page: 1, page_size: PAGE_SIZE })
            .pipe(
              map((res): SearchResult => ({ term, users: res.items, failed: false })),
              catchError(() => of<SearchResult>({ term, users: [], failed: true })),
            );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((result) => {
        this.settled.set(result);
        this.active.set(0);
      });
  }

  protected onInput(value: string): void {
    this.query.set(value);
    this.popoverOpen.set(value.trim().length >= MIN_SEARCH);
  }

  /** Back into the box after closing the list: show it again if there is a term to show. */
  protected reopen(): void {
    if (this.disabled()) return;
    if (this.term().length >= MIN_SEARCH) this.popoverOpen.set(true);
  }

  /** Escape is the popover's own; the arrows and Enter are handled here, on the box. */
  protected onKeydown(event: KeyboardEvent): void {
    const list = this.results();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.reopen();
      if (list.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.active.update((i) => (i + step + list.length) % list.length);
    } else if (event.key === 'Enter') {
      // Never let Enter fall through to anything around the box.
      event.preventDefault();
      if (!this.popoverOpen() || this.searching()) return;
      const user = list[this.active()];
      if (user) this.pick(user);
    }
  }

  protected pick(user: AdminUser): void {
    this.picked.set(user);
    this.value.set(user.id);
    this.label.set(user.full_name || user.email);
    this.popoverOpen.set(false);
    this.query.set('');
  }

  /** Back to an empty search box, focused, so "Change" goes straight to typing. */
  protected clear(): void {
    this.picked.set(null);
    this.value.set(null);
    this.label.set(null);
    this.query.set('');
    afterNextRender(() => this.searchInput()?.nativeElement.focus(), { injector: this.injector });
  }
}

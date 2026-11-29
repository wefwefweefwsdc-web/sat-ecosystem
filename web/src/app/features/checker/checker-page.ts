import { HttpErrorResponse } from '@angular/common/http';
import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, OnDestroy, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { Subscription } from 'rxjs';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  ClipboardList,
  Flag,
  GraduationCap,
  Hash,
  Keyboard,
  Languages,
  Library,
  LoaderCircle,
  LogOut,
  PencilLine,
  RefreshCw,
  Search,
  Shield,
  Sigma,
  TriangleAlert,
  X,
  type IconNode,
} from 'lucide';
import { ApiClient } from '@core/api/api-client';
import { apiErrorMessage } from '@core/api/api-error';
import { AuthStore } from '@core/auth';
import { Button, DIALOG, Icon, ToastService } from '@ui';
import { QuestionEditDialog } from '../admin/question-edit-dialog';

type Kind = 'bank' | 'course' | 'test' | 'book_lesson' | 'word' | 'math_word';
type Status = 'all' | 'todo' | 'reviewed' | 'needs_work';
type Verdict = 'reviewed' | 'needs_work';

/** One row of GET /checker/items: a plain-text snippet, never the stored HTML. */
interface Item {
  id: number;
  entity_type: string;
  title: string;
  detail?: string | null;
  context?: string | null;
  section?: string | null;
  module?: string | null;
  module_difficulty?: string | null;
  number?: number | null;
  question_type?: string | null;
  has_image?: boolean;
  has_quiz?: boolean;
  is_published?: boolean | null;
  part_of_speech?: string | null;
  review: Verdict | null;
  review_by: string | null;
  review_at: string | null;
  edited: boolean;
}
interface Collection {
  id: number;
  title: string;
  parent?: string | null;
  is_published?: boolean | null;
  is_mock?: boolean | null;
  items: number;
  reviewed: number;
  needs_work: number;
}
interface Activity {
  actor_id: number | null;
  actor_name: string | null;
  entity_type: string;
  action: string;
  items: number;
}
interface Tab {
  kind: Kind;
  label: string;
  icon: IconNode;
  /** Tabs that list collections. Without `all`, nothing loads until one is picked. */
  pick?: { noun: string; nouns: string; all?: string; order?: string };
}
interface Field {
  key: string;
  label: string;
  rows: number;
  max: number;
  mono?: boolean;
}

const TABS: readonly Tab[] = [
  { kind: 'bank', label: 'All questions', icon: Library },
  {
    kind: 'course',
    label: 'Course questions',
    icon: GraduationCap,
    pick: { noun: 'course', nouns: 'Courses', order: 'lesson order' },
  },
  {
    kind: 'test',
    label: 'Mocks & tests',
    icon: ClipboardList,
    pick: { noun: 'test', nouns: 'Tests', order: 'exam order' },
  },
  {
    kind: 'book_lesson',
    label: 'Book quizzes',
    icon: BookOpen,
    pick: { noun: 'book', nouns: 'Books', all: 'All books' },
  },
  {
    kind: 'word',
    label: 'English vocabulary',
    icon: Languages,
    pick: { noun: 'set', nouns: 'Word sets', all: 'All sets' },
  },
  {
    kind: 'math_word',
    label: 'Math vocabulary',
    icon: Sigma,
    pick: { noun: 'unit', nouns: 'Units', all: 'All units' },
  },
];
const STATUSES: ReadonlyArray<{ value: Status; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'todo', label: 'To check' },
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'needs_work', label: 'Needs work' },
];
const WORD_FIELDS: Field[] = [
  { key: 'word', label: 'Word', rows: 1, max: 255 },
  { key: 'part_of_speech', label: 'Part of speech', rows: 1, max: 50 },
  { key: 'definition', label: 'Definition', rows: 3, max: 200000 },
  { key: 'example_sentence', label: 'Example sentence', rows: 3, max: 200000 },
];
const FIELDS: Record<string, Field[]> = {
  book_lesson: [
    { key: 'title', label: 'Title', rows: 1, max: 255 },
    { key: 'text_content', label: 'Lesson text', rows: 8, max: 200000 },
    { key: 'task_json', label: 'Quiz (JSON)', rows: 12, max: 200000, mono: true },
  ],
  word: WORD_FIELDS,
  math_word: WORD_FIELDS,
};
/** The API's page sizes for /checker/items and /checker/collections. */
const PAGE = 50;
const COL_PAGE = 50;

/** The real reason, so "could not load" is never the whole story. */
function why(e: unknown, fallback: string): string {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 0) return 'No connection to the server. Check the internet and retry.';
    if (e.status === 429) return 'Too many requests in one minute. Wait a few seconds, then retry.';
    if (e.status >= 500) return apiErrorMessage(e, fallback) + ' (server error ' + e.status + ')';
  }
  return apiErrorMessage(e, fallback);
}
function ago(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 86400 * 30) return Math.floor(s / 86400) + ' d ago';
  return new Date(t).toLocaleDateString();
}
function plain(html: string): string {
  return html
    .replace(/<[^>]*(>|$)/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
}
function chipsOf(it: Item): string[] {
  const out: string[] = [];
  if (it.section) out.push(it.section === 'MATH' ? 'Math' : 'R&W');
  if (it.module) {
    const hard = it.module_difficulty && it.module_difficulty !== 'STANDARD';
    out.push(
      (it.module === 'MODULE_2' ? 'M2' : 'M1') +
        (hard ? ' · ' + it.module_difficulty!.charAt(0) + it.module_difficulty!.slice(1).toLowerCase() : ''),
    );
  }
  if (it.number) out.push('Q' + it.number);
  if (it.question_type === 'STUDENT_PRODUCED_RESPONSE') out.push('Grid-in');
  if (it.has_image) out.push('Image');
  if (it.has_quiz) out.push('Quiz');
  if (it.is_published === false) out.push('Draft');
  if (it.part_of_speech) out.push(it.part_of_speech);
  return out;
}
const keyOf = (it: Item) => it.entity_type + ':' + it.id;
const matches = (it: Item, s: Status) =>
  s === 'all' || (s === 'todo' ? !it.review : it.review === s);

@Component({
  selector: 'app-checker',
  imports: [FormsModule, NgTemplateOutlet, RouterLink, Button, Icon, ...DIALOG, QuestionEditDialog],
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <div class="min-h-screen bg-muted/40 text-foreground">
      <header class="sticky top-0 z-30 border-b bg-card/95 backdrop-blur">
        <div class="mx-auto flex max-w-7xl items-center gap-3 px-4 pt-3 sm:px-6">
          <div class="min-w-0 flex-1">
            <p class="hidden text-[11px] font-semibold uppercase tracking-[0.14em] text-brand-600 sm:block">
              SAT Ecosystem · Editorial
            </p>
            <h1 class="truncate text-lg font-bold leading-tight sm:text-xl">
              Checker<span class="hidden sm:inline"> workspace</span>
            </h1>
          </div>
          <form
            class="flex items-center"
            (submit)="$event.preventDefault(); jump()"
            aria-label="Open a question by its number"
          >
            <label class="relative">
              <span class="sr-only">Question number</span>
              <svg
                [appIcon]="Hash"
                class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              ></svg>
              <input
                class="h-9 w-28 rounded-l-md border border-r-0 bg-background pl-7 pr-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-36"
                inputmode="numeric"
                autocomplete="off"
                placeholder="Question ID"
                name="jump"
                [(ngModel)]="jumpId"
              />
            </label>
            <button appButton size="sm" class="h-9 rounded-l-none">Open</button>
          </form>
          <div class="flex items-center gap-1">
            <span class="hidden max-w-40 truncate text-sm text-muted-foreground md:inline">{{
              auth.user()?.full_name
            }}</span>
            @if (isAdmin()) {
              <a appButton variant="ghost" size="sm" routerLink="/admin" class="hidden sm:inline-flex">
                <svg [appIcon]="Shield" class="h-4 w-4"></svg>Admin
              </a>
            }
            <button
              appButton
              variant="ghost"
              size="icon"
              type="button"
              (click)="logout()"
              aria-label="Sign out"
              title="Sign out"
            >
              <svg [appIcon]="LogOut" class="h-4 w-4"></svg>
            </button>
          </div>
        </div>
        <nav class="mx-auto max-w-7xl overflow-x-auto px-4 sm:px-6" aria-label="Content type">
          <div class="flex w-max gap-1 py-2.5">
            @for (t of tabs; track t.kind) {
              <button
                type="button"
                [attr.data-tab]="t.kind"
                [class]="tabClass(t.kind)"
                [attr.aria-current]="kind() === t.kind ? 'page' : null"
                (click)="choose(t.kind)"
              >
                <svg [appIcon]="t.icon" class="h-4 w-4"></svg>{{ t.label }}
              </button>
            }
          </div>
        </nav>
      </header>

      <main
        class="mx-auto grid max-w-7xl gap-4 px-4 py-4 sm:px-6 lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start lg:gap-6 lg:py-6"
      >
        <aside
          class="space-y-4 lg:sticky lg:top-[7.75rem] lg:max-h-[calc(100vh-9rem)] lg:overflow-y-auto lg:pb-2"
        >
          @if (tab().pick; as pick) {
            <section class="rounded-xl border bg-card shadow-sm">
              <button
                type="button"
                class="flex w-full items-center justify-between gap-3 p-3 text-left lg:cursor-default"
                [attr.aria-expanded]="pickerOpen()"
                (click)="pickerOpen.set(!pickerOpen())"
              >
                <span class="min-w-0">
                  <span
                    class="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >{{ pick.nouns }}</span
                  >
                  <span class="block truncate text-sm font-semibold">{{ selectedTitle() }}</span>
                </span>
                <svg
                  [appIcon]="ChevronDown"
                  class="h-4 w-4 shrink-0 text-muted-foreground transition-transform lg:hidden"
                  [class.rotate-180]="pickerOpen()"
                ></svg>
              </button>
              <div class="border-t p-2" [class]="pickerOpen() ? 'block' : 'hidden lg:block'">
                <label class="relative mb-2 block">
                  <span class="sr-only">Search {{ pick.nouns }}</span>
                  <svg
                    [appIcon]="Search"
                    class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  ></svg>
                  <input
                    type="search"
                    class="h-9 w-full rounded-md border bg-background pl-8 pr-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    [placeholder]="'Find a ' + pick.noun"
                    name="colSearch"
                    autocomplete="off"
                    [ngModel]="colSearch()"
                    (ngModelChange)="onColSearch($event)"
                  />
                </label>
                <ul class="max-h-80 space-y-0.5 overflow-y-auto lg:max-h-none">
                  @if (pick.all) {
                    <li>
                      <button
                        type="button"
                        [class]="colClass(null)"
                        [attr.aria-current]="collectionId() === null ? 'true' : null"
                        (click)="pickCollection(null)"
                      >
                        <span class="text-sm font-medium">{{ pick.all }}</span>
                      </button>
                    </li>
                  }
                  @for (c of collections(); track c.id) {
                    <li>
                      <button
                        type="button"
                        [class]="colClass(c.id)"
                        [attr.aria-current]="collectionId() === c.id ? 'true' : null"
                        (click)="pickCollection(c)"
                      >
                        <span class="flex items-start justify-between gap-2">
                          <span class="min-w-0">
                            <span class="line-clamp-2 text-sm font-medium leading-snug">{{
                              c.title
                            }}</span>
                            <span
                              class="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground"
                            >
                              <span class="font-mono">#{{ c.id }}</span>
                              @if (c.parent) {
                                <span class="max-w-40 truncate">· {{ c.parent }}</span>
                              }
                              @if (c.is_mock) {
                                <span class="rounded bg-violet-100 px-1 font-medium text-violet-800"
                                  >Mock</span
                                >
                              }
                              @if (c.is_published === false) {
                                <span class="rounded bg-muted px-1 font-medium">Draft</span>
                              }
                            </span>
                          </span>
                          <span
                            class="shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground"
                            [title]="c.reviewed + ' reviewed, ' + c.needs_work + ' need work, ' + c.items + ' in all'"
                            >{{ c.reviewed + c.needs_work }}/{{ c.items }}</span
                          >
                        </span>
                        @if (c.items) {
                          <span class="mt-1.5 flex h-1 overflow-hidden rounded-full bg-muted">
                            <span class="bg-emerald-500" [style.width.%]="pct(c.reviewed, c.items)"></span>
                            <span class="bg-amber-500" [style.width.%]="pct(c.needs_work, c.items)"></span>
                          </span>
                        }
                      </button>
                    </li>
                  }
                </ul>
                @if (colLoading()) {
                  <div class="space-y-1.5 p-1" aria-label="Loading">
                    @for (n of [1, 2, 3, 4]; track n) {
                      <div class="h-11 animate-pulse rounded-lg bg-muted"></div>
                    }
                  </div>
                } @else if (colError()) {
                  <div class="m-1 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" role="alert">
                    <p class="flex items-start gap-2 text-destructive">
                      <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>{{ colError() }}
                    </p>
                    <button appButton variant="outline" size="sm" type="button" class="mt-2" (click)="retryCollections()">
                      <svg [appIcon]="RefreshCw" class="h-3.5 w-3.5"></svg>Retry
                    </button>
                  </div>
                } @else if (!collections().length) {
                  <p class="p-3 text-center text-xs text-muted-foreground">
                    {{ colSearch() ? 'No ' + pick.noun + ' matches “' + colSearch() + '”.' : 'Nothing here yet.' }}
                  </p>
                } @else if (colHasMore()) {
                  <button
                    appButton
                    variant="ghost"
                    size="sm"
                    type="button"
                    class="mt-1 w-full"
                    (click)="loadCollections(true)"
                  >
                    Show more
                  </button>
                }
              </div>
            </section>
          } @else {
            <section class="rounded-xl border bg-card p-4 text-sm shadow-sm">
              <p class="font-semibold">Every question, newest first</p>
              <p class="mt-1 text-muted-foreground">
                Search the text, or type <span class="font-mono">#1234</span> to go straight to one
                question.
              </p>
            </section>
          }
          <div class="hidden lg:block">
            <ng-container [ngTemplateOutlet]="activityTpl" />
          </div>
          <section class="hidden rounded-xl border bg-card p-4 text-xs text-muted-foreground shadow-sm lg:block">
            <p class="mb-2 flex items-center gap-1.5 font-semibold text-foreground">
              <svg [appIcon]="Keyboard" class="h-4 w-4"></svg>Shortcuts
            </p>
            <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt><kbd class="kbd">j</kbd> <kbd class="kbd">k</kbd></dt>
              <dd>next / previous</dd>
              <dt><kbd class="kbd">o</kbd></dt>
              <dd>open and correct</dd>
              <dt><kbd class="kbd">r</kbd></dt>
              <dd>reviewed, then next</dd>
              <dt><kbd class="kbd">n</kbd></dt>
              <dd>needs work, then next</dd>
              <dt><kbd class="kbd">/</kbd></dt>
              <dd>search</dd>
            </dl>
          </section>
        </aside>

        <section class="min-w-0 space-y-3 pb-24" aria-label="Items to check">
          <div class="space-y-2.5 rounded-xl border bg-card p-3 shadow-sm">
            <div class="flex gap-2">
              <label class="relative flex-1">
                <span class="sr-only">Search</span>
                <svg
                  [appIcon]="Search"
                  class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                ></svg>
                <input
                  #searchBox
                  type="text"
                  enterkeyhint="search"
                  autocomplete="off"
                  class="h-10 w-full rounded-md border bg-background pl-9 pr-9 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  [placeholder]="searchPlaceholder()"
                  name="search"
                  [ngModel]="searchInput()"
                  (ngModelChange)="onSearch($event)"
                  (keydown.enter)="applySearch()"
                  (keydown.escape)="clearSearch()"
                />
                @if (searchInput()) {
                  <button
                    type="button"
                    class="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1.5 text-muted-foreground hover:text-foreground"
                    (click)="clearSearch()"
                    aria-label="Clear search"
                  >
                    <svg [appIcon]="X" class="h-4 w-4"></svg>
                  </button>
                }
              </label>
              <button
                appButton
                variant="outline"
                size="icon"
                type="button"
                class="h-10 w-10 shrink-0"
                (click)="reload()"
                aria-label="Refresh"
                title="Refresh"
              >
                <svg [appIcon]="RefreshCw" class="h-4 w-4" [class.animate-spin]="loading()"></svg>
              </button>
            </div>
            <div class="flex flex-wrap gap-1.5" role="group" aria-label="Filter by review">
              @for (s of statuses; track s.value) {
                <button
                  type="button"
                  [class]="chipClass(s.value)"
                  [attr.aria-pressed]="status() === s.value"
                  (click)="setStatus(s.value)"
                >
                  {{ s.label }}
                  @if (counts(); as n) {
                    <span class="tabular-nums opacity-75">{{ n[s.value] }}</span>
                  }
                </button>
              }
            </div>
          </div>

          @if (needsPick() && tab().pick; as pick) {
            <div class="rounded-xl border border-dashed bg-card px-6 py-12 text-center">
              <svg [appIcon]="tab().icon" class="mx-auto h-8 w-8 text-brand-600"></svg>
              <p class="mt-3 font-semibold">Pick a {{ pick.noun }} to start</p>
              <p class="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                Choose one from the {{ pick.nouns.toLowerCase() }} list. Its questions show here in
                {{ pick.order }}, with what is already checked.
              </p>
            </div>
          } @else if (listError()) {
            <div class="rounded-xl border border-destructive/30 bg-card p-5" role="alert">
              <p class="flex items-start gap-2 text-sm font-medium text-destructive">
                <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>{{ listError() }}
              </p>
              <button appButton variant="outline" size="sm" type="button" class="mt-3" (click)="loadItems()">
                <svg [appIcon]="RefreshCw" class="h-3.5 w-3.5"></svg>Retry
              </button>
            </div>
          } @else if (loading() && !items().length) {
            <div class="space-y-2" aria-label="Loading">
              @for (n of [1, 2, 3, 4, 5]; track n) {
                <div class="rounded-xl border bg-card p-4">
                  <div class="h-3 w-32 animate-pulse rounded bg-muted"></div>
                  <div class="mt-3 h-3 w-full animate-pulse rounded bg-muted"></div>
                  <div class="mt-2 h-3 w-2/3 animate-pulse rounded bg-muted"></div>
                </div>
              }
            </div>
          } @else if (!items().length) {
            <div class="rounded-xl border border-dashed bg-card px-6 py-12 text-center">
              @if (status() === 'todo' && !search()) {
                <svg [appIcon]="CircleCheck" class="mx-auto h-8 w-8 text-emerald-600"></svg>
                <p class="mt-3 font-semibold">Nothing left to check here</p>
                <p class="mt-1 text-sm text-muted-foreground">Every item already has a verdict.</p>
              } @else {
                <p class="font-semibold">Nothing matches</p>
                <p class="mt-1 text-sm text-muted-foreground">
                  {{ search() || status() !== 'all' ? 'Try another search or filter.' : 'This list is empty.' }}
                </p>
              }
              @if (search() || status() !== 'all') {
                <button appButton variant="outline" size="sm" type="button" class="mt-4" (click)="clearFilters()">
                  Clear filters
                </button>
              }
            </div>
          } @else {
            <div class="flex items-center justify-between px-1 text-xs text-muted-foreground">
              <span class="tabular-nums">{{ rangeLabel() }}</span>
              @if (loading()) {
                <span class="inline-flex items-center gap-1">
                  <svg [appIcon]="LoaderCircle" class="h-3.5 w-3.5 animate-spin"></svg>Updating
                </span>
              }
            </div>
            <ul class="space-y-2 transition-opacity" [class.opacity-60]="loading()">
              @for (r of rows(); track r.key; let i = $index) {
                <li [attr.data-row]="i" [class]="rowClass(i, r.item)" (click)="cursor.set(i)">
                  <div class="flex gap-3">
                    <span class="mt-0.5 shrink-0" [title]="r.item.review ? (r.item.review === 'reviewed' ? 'Reviewed' : 'Needs work') : 'Not checked yet'">
                      @if (r.item.review === 'reviewed') {
                        <svg [appIcon]="CircleCheck" class="h-5 w-5 text-emerald-600"></svg>
                      } @else if (r.item.review === 'needs_work') {
                        <svg [appIcon]="Flag" class="h-5 w-5 text-amber-600"></svg>
                      } @else {
                        <svg [appIcon]="CircleDashed" class="h-5 w-5 text-muted-foreground/50"></svg>
                      }
                    </span>
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span class="font-mono font-semibold text-foreground/80">#{{ r.item.id }}</span>
                        @for (chip of r.chips; track chip) {
                          <span class="rounded bg-muted px-1.5 py-0.5 font-medium text-muted-foreground">{{ chip }}</span>
                        }
                        @if (r.item.edited) {
                          <span class="inline-flex items-center gap-1 rounded bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800">
                            <svg [appIcon]="PencilLine" class="h-3 w-3"></svg>Corrected
                          </span>
                        }
                      </div>
                      @if (r.item.context) {
                        <p class="mt-1 truncate text-xs text-muted-foreground">{{ r.item.context }}</p>
                      }
                      @if (r.item.title) {
                        <p class="mt-1.5 line-clamp-3 text-sm leading-relaxed" [class.font-semibold]="r.word">
                          {{ r.item.title }}
                        </p>
                      } @else {
                        <p class="mt-1.5 text-sm italic text-muted-foreground">
                          {{ r.item.has_image ? 'Image only — open it to check.' : 'No text.' }}
                        </p>
                      }
                      @if (r.item.detail) {
                        <p class="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {{ r.item.detail }}
                        </p>
                      }
                      <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <span class="text-xs text-muted-foreground">
                          @if (r.item.review) {
                            {{ r.item.review === 'reviewed' ? 'Reviewed' : 'Needs work' }} ·
                            {{ r.item.review_by || 'someone' }} · {{ ago(r.item.review_at) }}
                          } @else {
                            Not checked yet
                          }
                        </span>
                        <div class="flex items-center gap-1.5">
                          <button
                            appButton
                            variant="outline"
                            size="sm"
                            type="button"
                            class="h-8 px-2.5 text-xs"
                            (click)="$event.stopPropagation(); open(r.item, i)"
                          >
                            <svg [appIcon]="PencilLine" class="h-3.5 w-3.5"></svg>Open
                          </button>
                          <button
                            type="button"
                            [class]="verdictClass(r.item, 'reviewed')"
                            [disabled]="r.busy"
                            [attr.aria-pressed]="r.item.review === 'reviewed'"
                            (click)="$event.stopPropagation(); cursor.set(i); review(r.item, 'reviewed')"
                          >
                            <svg [appIcon]="Check" class="h-3.5 w-3.5"></svg>Reviewed
                          </button>
                          <button
                            type="button"
                            [class]="verdictClass(r.item, 'needs_work')"
                            [disabled]="r.busy"
                            [attr.aria-pressed]="r.item.review === 'needs_work'"
                            (click)="$event.stopPropagation(); cursor.set(i); review(r.item, 'needs_work')"
                          >
                            <svg [appIcon]="Flag" class="h-3.5 w-3.5"></svg>Needs work
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
              }
            </ul>
            @if (offset() > 0 || full()) {
              <div class="flex items-center justify-between gap-2 pt-1">
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  type="button"
                  [disabled]="!prevOffsets().length || loading()"
                  (click)="prev()"
                >
                  <svg [appIcon]="ChevronLeft" class="h-4 w-4"></svg>Previous
                </button>
                <span class="text-xs tabular-nums text-muted-foreground">{{ rangeLabel() }}</span>
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  type="button"
                  [disabled]="!full() || loading()"
                  (click)="next()"
                >
                  Next<svg [appIcon]="ChevronRight" class="h-4 w-4"></svg>
                </button>
              </div>
            }
          }
          <div class="lg:hidden">
            <ng-container [ngTemplateOutlet]="activityTpl" />
          </div>
        </section>
      </main>
    </div>

    <ng-template #activityTpl>
      <section class="rounded-xl border bg-card p-4 shadow-sm">
        <h2 class="text-sm font-semibold">{{ isAdmin() ? 'Team' : 'Your work' }} · last 24 hours</h2>
        @for (g of activityGroups(); track g.key) {
          <div class="mt-3">
            @if (isAdmin()) {
              <p class="mb-1 truncate text-xs font-medium">{{ g.name }}</p>
            }
            <dl class="grid grid-cols-3 gap-1.5 text-center">
              <div class="rounded-md bg-emerald-50 py-1.5">
                <dt class="text-[10px] font-medium uppercase tracking-wide text-emerald-800">Reviewed</dt>
                <dd class="text-base font-semibold tabular-nums text-emerald-900">{{ g.reviewed }}</dd>
              </div>
              <div class="rounded-md bg-amber-50 py-1.5">
                <dt class="text-[10px] font-medium uppercase tracking-wide text-amber-800">Needs work</dt>
                <dd class="text-base font-semibold tabular-nums text-amber-900">{{ g.needs_work }}</dd>
              </div>
              <div class="rounded-md bg-sky-50 py-1.5">
                <dt class="text-[10px] font-medium uppercase tracking-wide text-sky-800">Corrected</dt>
                <dd class="text-base font-semibold tabular-nums text-sky-900">{{ g.corrected }}</dd>
              </div>
            </dl>
          </div>
        } @empty {
          <p class="mt-1.5 text-xs text-muted-foreground">
            Nothing yet. Reviews and corrections show up here as you go.
          </p>
        }
      </section>
    </ng-template>

    <app-question-edit-dialog
      [(open)]="questionOpen"
      [questionId]="editingId()"
      (saved)="questionSaved()"
    />

    <app-dialog [(open)]="contentOpen" class="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
      <div appDialogHeader>
        <h2 appDialogTitle>{{ contentTitle() }}</h2>
        <p appDialogDescription>Fix what is wrong, then save. The change is recorded under your name.</p>
      </div>
      @if (contentLoading()) {
        <div class="space-y-3" aria-label="Loading">
          <div class="h-10 animate-pulse rounded-md bg-muted"></div>
          <div class="h-28 animate-pulse rounded-md bg-muted"></div>
          <div class="h-20 animate-pulse rounded-md bg-muted"></div>
        </div>
      } @else {
        <form class="space-y-4" (submit)="$event.preventDefault(); saveContent()">
          @for (f of fields(); track f.key) {
            <label class="block space-y-1.5">
              <span class="text-sm font-medium">{{ f.label }}</span>
              @if (f.rows === 1) {
                <input
                  class="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  [name]="f.key"
                  [attr.maxlength]="f.max"
                  [ngModel]="draft()[f.key]"
                  (ngModelChange)="setDraft(f.key, $event)"
                />
              } @else {
                <textarea
                  [class]="f.mono ? 'w-full rounded-md border bg-background p-3 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring' : 'w-full rounded-md border bg-background p-3 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring'"
                  [name]="f.key"
                  [rows]="f.rows"
                  [attr.maxlength]="f.max"
                  spellcheck="true"
                  [ngModel]="draft()[f.key]"
                  (ngModelChange)="setDraft(f.key, $event)"
                ></textarea>
              }
              @if (f.key === 'task_json' && quizState(); as q) {
                <span
                  class="flex items-start gap-1.5 text-xs"
                  [class.text-emerald-700]="q.ok"
                  [class.text-destructive]="!q.ok"
                >
                  <svg [appIcon]="q.ok ? CircleCheck : TriangleAlert" class="mt-px h-3.5 w-3.5 shrink-0"></svg>{{ q.text }}
                </span>
              }
            </label>
          }
          @if (contentError()) {
            <div class="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
              {{ contentError() }}
              @if (contentConflict()) {
                <button appButton variant="outline" size="sm" type="button" class="ml-2" (click)="reopenContent()">
                  Load the latest
                </button>
              }
            </div>
          }
          <div appDialogFooter>
            <button appButton variant="outline" type="button" appDialogClose>Cancel</button>
            <button appButton type="submit" [disabled]="!canSave()">
              @if (saving()) {
                <svg [appIcon]="LoaderCircle" class="h-4 w-4 animate-spin"></svg>
              }
              {{ dirty() ? 'Save correction' : 'No changes yet' }}
            </button>
          </div>
        </form>
      }
    </app-dialog>
  `,
  styles: `
    .kbd {
      display: inline-block;
      min-width: 1.25rem;
      padding: 0 0.3rem;
      border: 1px solid hsl(var(--border));
      border-bottom-width: 2px;
      border-radius: 0.25rem;
      background: hsl(var(--background));
      font-family: ui-monospace, monospace;
      font-size: 0.7rem;
      line-height: 1.1rem;
      text-align: center;
      color: hsl(var(--foreground));
    }
  `,
})
export class CheckerPage implements OnDestroy {
  protected readonly auth = inject(AuthStore);
  private readonly api = inject(ApiClient);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toasts = inject(ToastService);
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('searchBox');

  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly CircleCheck = CircleCheck;
  protected readonly CircleDashed = CircleDashed;
  protected readonly Flag = Flag;
  protected readonly Hash = Hash;
  protected readonly Keyboard = Keyboard;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly LogOut = LogOut;
  protected readonly PencilLine = PencilLine;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Search = Search;
  protected readonly Shield = Shield;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly X = X;
  protected readonly tabs = TABS;
  protected readonly statuses = STATUSES;
  protected readonly ago = ago;

  readonly kind = signal<Kind>('bank');
  readonly collectionId = signal<number | null>(null);
  readonly status = signal<Status>('all');
  /** The applied search; `searchInput` is what is typed, applied after a pause. */
  readonly search = signal('');
  readonly searchInput = signal('');
  readonly offset = signal(0);
  readonly prevOffsets = signal<number[]>([]);
  readonly items = signal<Item[]>([]);
  /** The last page came back full, so there may be another. */
  readonly full = signal(false);
  readonly loading = signal(false);
  readonly listError = signal('');
  readonly cursor = signal(-1);
  private readonly busy = signal<ReadonlySet<string>>(new Set());

  readonly collections = signal<Collection[]>([]);
  readonly colSearch = signal('');
  readonly colLoading = signal(false);
  readonly colError = signal('');
  readonly colHasMore = signal(false);
  readonly pickerOpen = signal(false);
  /** The picked collection, kept even when a search hides it from the list. */
  private readonly picked = signal<Collection | null>(null);
  private colPage = 1;
  private readonly colCache = new Map<string, { rows: Collection[]; page: number; hasMore: boolean }>();

  readonly activity = signal<Activity[]>([]);

  readonly questionOpen = signal(false);
  readonly editingId = signal<number | null>(null);
  jumpId = '';

  readonly contentOpen = signal(false);
  readonly contentItem = signal<Item | null>(null);
  readonly contentLoading = signal(false);
  readonly contentError = signal('');
  readonly contentConflict = signal(false);
  readonly saving = signal(false);
  readonly fields = signal<Field[]>([]);
  readonly draft = signal<Record<string, string>>({});
  private readonly original = signal<Record<string, unknown>>({});
  private version = '';

  private listSeq = 0;
  private colSeq = 0;
  private listSub?: Subscription;
  private colSub?: Subscription;
  private contentSub?: Subscription;
  private searchTimer?: ReturnType<typeof setTimeout>;
  private colTimer?: ReturnType<typeof setTimeout>;
  private activityTimer?: ReturnType<typeof setTimeout>;

  readonly tab = computed(() => TABS.find((t) => t.kind === this.kind()) ?? TABS[0]!);
  readonly isAdmin = computed(() => this.auth.role() === 'admin');
  readonly needsPick = computed(() => {
    const p = this.tab().pick;
    return !!p && !p.all && this.collectionId() === null;
  });
  readonly selected = computed(() => {
    const id = this.collectionId();
    if (id === null) return null;
    return this.collections().find((c) => c.id === id) ?? (this.picked()?.id === id ? this.picked() : null);
  });
  readonly selectedTitle = computed(() => {
    const p = this.tab().pick;
    const id = this.collectionId();
    if (id === null) return p?.all ?? 'Choose a ' + (p?.noun ?? 'collection');
    return this.selected()?.title ?? p?.noun + ' #' + id;
  });
  /** Chip counts, from the picked collection's tally; none while a search narrows the list. */
  readonly counts = computed<Record<Status, number> | null>(() => {
    const c = this.selected();
    if (!c || this.search()) return null;
    return {
      all: c.items,
      reviewed: c.reviewed,
      needs_work: c.needs_work,
      todo: Math.max(0, c.items - c.reviewed - c.needs_work),
    };
  });
  readonly rows = computed(() => {
    const busy = this.busy();
    return this.items().map((item) => ({
      item,
      key: keyOf(item),
      chips: chipsOf(item),
      busy: busy.has(keyOf(item)),
      word: item.entity_type === 'word' || item.entity_type === 'math_word',
    }));
  });
  /** Rows on this page that have left the filter since it loaded (marked here). */
  private readonly drift = computed(() => this.items().filter((it) => !matches(it, this.status())).length);
  readonly rangeLabel = computed(() => {
    const n = this.items().length;
    if (!n) return '';
    const from = this.offset() + 1;
    const to = this.offset() + n;
    const total = this.counts()?.[this.status()];
    return from + '–' + to + (total !== undefined && total >= to ? ' of ' + total : '');
  });
  readonly searchPlaceholder = computed(() => {
    switch (this.kind()) {
      case 'bank':
        return 'Search question text, or #1234';
      case 'course':
      case 'test':
        return 'Search these questions, or #1234';
      case 'book_lesson':
        return 'Search lesson titles';
      default:
        return 'Search words and definitions';
    }
  });
  readonly activityGroups = computed(() => {
    const groups = new Map<string, { key: string; name: string; reviewed: number; needs_work: number; corrected: number }>();
    for (const a of this.activity()) {
      const key = String(a.actor_id ?? a.actor_name ?? '?');
      const g = groups.get(key) ?? { key, name: a.actor_name || 'Removed account', reviewed: 0, needs_work: 0, corrected: 0 };
      if (a.action === 'reviewed' || a.action === 'needs_work' || a.action === 'corrected') g[a.action] += a.items;
      groups.set(key, g);
    }
    return [...groups.values()];
  });
  readonly contentTitle = computed(() => {
    const it = this.contentItem();
    if (!it) return 'Correct';
    const what = it.entity_type === 'book_lesson' ? 'lesson' : 'word';
    return 'Correct ' + what + ' #' + it.id;
  });
  private readonly changes = computed(() => {
    const d = this.draft();
    const was = this.original();
    const out: Record<string, string | null> = {};
    for (const f of this.fields()) {
      const before = was[f.key] ?? null;
      const now = d[f.key] ?? '';
      const value = now === '' && before === null ? null : now;
      if (value !== before) out[f.key] = value;
    }
    return out;
  });
  readonly dirty = computed(() => Object.keys(this.changes()).length > 0);
  /** Live check of a book quiz, the same rules the API applies on save. */
  readonly quizState = computed<{ ok: boolean; text: string } | null>(() => {
    if (!this.fields().some((f) => f.key === 'task_json')) return null;
    const raw = (this.draft()['task_json'] ?? '').trim();
    if (!raw) return { ok: true, text: 'No quiz on this lesson.' };
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (e) {
      return { ok: false, text: 'Not valid JSON: ' + (e as Error).message };
    }
    if (!Array.isArray(value)) return { ok: false, text: 'The quiz must be a JSON list of questions: [ ... ].' };
    for (let i = 0; i < value.length; i++) {
      const q = value[i] as { question_text?: unknown; options?: unknown; correct_answer?: unknown } | null;
      const at = 'Question ' + (i + 1) + ': ';
      if (!q || typeof q.question_text !== 'string' || !q.question_text.trim())
        return { ok: false, text: at + 'question_text is empty.' };
      if (!Array.isArray(q.options) || q.options.length < 2)
        return { ok: false, text: at + 'needs at least two options.' };
      const options = q.options as Array<{ id?: unknown; text?: unknown } | null>;
      if (options.some((o) => !o || typeof o.id !== 'string' || !o.id))
        return { ok: false, text: at + 'every option needs an id.' };
      if (options.some((o) => typeof o!.text !== 'string' || !(o!.text as string).trim()))
        return { ok: false, text: at + 'every option needs text.' };
      const ids = options.map((o) => o!.id as string);
      if (new Set(ids).size !== ids.length) return { ok: false, text: at + 'two options share an id.' };
      if (typeof q.correct_answer !== 'string' || !ids.includes(q.correct_answer))
        return { ok: false, text: at + 'correct_answer must be one of the option ids (' + ids.join(', ') + ').' };
    }
    return { ok: true, text: value.length + (value.length === 1 ? ' question' : ' questions') + ', all well-formed.' };
  });
  readonly canSave = computed(
    () => !this.saving() && !this.contentLoading() && this.dirty() && this.quizState()?.ok !== false,
  );

  constructor() {
    const p = this.route.snapshot.queryParamMap;
    const kind = p.get('kind');
    if (TABS.some((t) => t.kind === kind)) this.kind.set(kind as Kind);
    const c = Number(p.get('c'));
    if (Number.isSafeInteger(c) && c > 0 && this.tab().pick) this.collectionId.set(c);
    const status = p.get('status');
    if (STATUSES.some((s) => s.value === status)) this.status.set(status as Status);
    const q = (p.get('q') ?? '').slice(0, 200);
    this.search.set(q);
    this.searchInput.set(q);
    const at = Number(p.get('at'));
    if (Number.isSafeInteger(at) && at > 0) {
      this.offset.set(at);
      const back: number[] = [];
      for (let o = 0; o < at; o += PAGE) back.push(o);
      this.prevOffsets.set(back);
    }
    const question = Number(p.get('question'));
    if (Number.isSafeInteger(question) && question > 0) {
      this.editingId.set(question);
      this.questionOpen.set(true);
    }
    this.pickerOpen.set(this.needsPick());
    this.loadItems();
    this.loadCollections();
    this.loadActivity();
    // On a phone the tab row scrolls sideways; a deep link to a later tab should show it.
    afterNextRender(() => this.revealTab());
  }

  ngOnDestroy() {
    clearTimeout(this.searchTimer);
    clearTimeout(this.colTimer);
    clearTimeout(this.activityTimer);
    this.listSub?.unsubscribe();
    this.colSub?.unsubscribe();
    this.contentSub?.unsubscribe();
  }

  logout() {
    this.auth.logout();
    void this.router.navigate(['/login']);
  }

  // ── Styling ───────────────────────────────────────────────────────────────────────────────
  tabClass(k: Kind) {
    const base =
      'inline-flex shrink-0 items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ';
    return base + (this.kind() === k ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent hover:text-foreground');
  }
  chipClass(s: Status) {
    const base =
      'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ';
    return base + (this.status() === s ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background text-muted-foreground hover:text-foreground');
  }
  colClass(id: number | null) {
    const base = 'block w-full rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ';
    return base + (this.collectionId() === id ? 'bg-brand-100 ring-1 ring-primary/30' : 'hover:bg-muted');
  }
  rowClass(i: number, it: Item) {
    let c = 'rounded-xl border bg-card p-3.5 shadow-sm transition-[box-shadow,opacity] sm:p-4';
    if (this.cursor() === i) c += ' border-primary/50 ring-2 ring-primary/25';
    if (!matches(it, this.status())) c += ' opacity-60';
    return c;
  }
  verdictClass(it: Item, v: Verdict) {
    const base =
      'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:cursor-wait disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ';
    const on = it.review === v;
    if (v === 'reviewed')
      return base + (on ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-input bg-background hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-800');
    return base + (on ? 'border-amber-500 bg-amber-50 text-amber-900' : 'border-input bg-background hover:border-amber-400 hover:bg-amber-50 hover:text-amber-900');
  }
  pct(n: number, total: number) {
    return total ? Math.round((n / total) * 1000) / 10 : 0;
  }

  // ── Navigation ────────────────────────────────────────────────────────────────────────────
  choose(kind: Kind) {
    if (kind === this.kind()) return;
    this.kind.set(kind);
    this.collectionId.set(null);
    this.picked.set(null);
    this.colSearch.set('');
    clearTimeout(this.searchTimer);
    this.search.set('');
    this.searchInput.set('');
    this.resetPaging();
    this.items.set([]);
    this.pickerOpen.set(this.needsPick());
    this.loadCollections();
    this.loadItems();
    this.syncUrl();
    this.revealTab();
  }
  private revealTab() {
    document
      .querySelector('[data-tab="' + this.kind() + '"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }
  pickCollection(c: Collection | null) {
    this.pickerOpen.set(false);
    if ((c?.id ?? null) === this.collectionId()) return;
    this.collectionId.set(c?.id ?? null);
    this.picked.set(c);
    this.resetPaging();
    this.items.set([]);
    this.loadItems();
    this.syncUrl();
  }
  setStatus(s: Status) {
    if (s === this.status()) return;
    this.status.set(s);
    this.resetPaging();
    this.loadItems();
    this.syncUrl();
  }
  onSearch(value: string) {
    this.searchInput.set(value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.applySearch(), 350);
  }
  applySearch() {
    clearTimeout(this.searchTimer);
    const v = this.searchInput().trim().slice(0, 200);
    if (v === this.search()) return;
    this.search.set(v);
    this.resetPaging();
    this.loadItems();
    this.syncUrl();
  }
  clearSearch() {
    this.searchInput.set('');
    this.applySearch();
  }
  clearFilters() {
    this.searchInput.set('');
    this.search.set('');
    this.status.set('all');
    this.resetPaging();
    this.loadItems();
    this.syncUrl();
  }
  next() {
    const to = this.offset() + this.items().length - this.drift();
    this.prevOffsets.update((a) => [...a, this.offset()]);
    this.offset.set(Math.max(0, to));
    this.turnPage();
  }
  prev() {
    const back = this.prevOffsets();
    if (!back.length) return;
    this.offset.set(back[back.length - 1]!);
    this.prevOffsets.set(back.slice(0, -1));
    this.turnPage();
  }
  private turnPage() {
    this.cursor.set(-1);
    this.loadItems();
    this.syncUrl();
    window.scrollTo({ top: 0 });
  }
  reload() {
    for (const k of [...this.colCache.keys()]) if (k.startsWith(this.kind() + '|')) this.colCache.delete(k);
    this.loadItems();
    this.loadCollections();
    this.loadActivity();
  }
  jump() {
    const id = Number(this.jumpId.trim().replace(/^#/, ''));
    if (!Number.isSafeInteger(id) || id <= 0) {
      this.toasts.toast({ title: 'Type a question number', description: 'For example 1234 or #1234.' });
      return;
    }
    this.jumpId = '';
    this.editingId.set(id);
    this.questionOpen.set(true);
  }
  private resetPaging() {
    this.offset.set(0);
    this.prevOffsets.set([]);
    this.cursor.set(-1);
  }
  private syncUrl() {
    void this.router.navigate([], {
      relativeTo: this.route,
      replaceUrl: true,
      queryParams: {
        kind: this.kind() === 'bank' ? null : this.kind(),
        c: this.collectionId(),
        q: this.search() || null,
        status: this.status() === 'all' ? null : this.status(),
        at: this.offset() || null,
      },
    });
  }

  // ── Loading ───────────────────────────────────────────────────────────────────────────────
  loadItems() {
    this.listSub?.unsubscribe();
    const seq = ++this.listSeq;
    this.listError.set('');
    if (this.needsPick()) {
      this.items.set([]);
      this.full.set(false);
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.listSub = this.api
      .get<Item[]>('/checker/items', {
        kind: this.kind(),
        collection_id: this.collectionId(),
        search: this.search() || null,
        status: this.status() === 'all' ? null : this.status(),
        offset: this.offset() || null,
      })
      .subscribe({
        next: (rows) => {
          if (seq !== this.listSeq) return;
          this.items.set(rows);
          this.full.set(rows.length >= PAGE);
          this.loading.set(false);
          if (this.cursor() >= rows.length) this.cursor.set(rows.length - 1);
        },
        error: (e) => {
          if (seq !== this.listSeq) return;
          this.loading.set(false);
          this.listError.set(why(e, 'Could not load this list.'));
        },
      });
  }
  loadCollections(more = false) {
    const pick = this.tab().pick;
    this.colSub?.unsubscribe();
    const seq = ++this.colSeq;
    this.colError.set('');
    if (!pick) {
      this.collections.set([]);
      this.colLoading.set(false);
      return;
    }
    const key = this.kind() + '|' + this.colSearch();
    const hit = this.colCache.get(key);
    if (!more && hit) {
      this.collections.set(hit.rows);
      this.colPage = hit.page;
      this.colHasMore.set(hit.hasMore);
      this.colLoading.set(false);
      return;
    }
    const page = more ? this.colPage + 1 : 1;
    if (!more) this.collections.set([]);
    this.colLoading.set(true);
    this.colSub = this.api
      .get<Collection[]>('/checker/collections', { kind: this.kind(), search: this.colSearch() || null, page })
      .subscribe({
        next: (rows) => {
          if (seq !== this.colSeq) return;
          const before = more ? this.collections() : [];
          const merged = [...before, ...rows.filter((r) => !before.some((b) => b.id === r.id))];
          this.colPage = page;
          this.colHasMore.set(rows.length >= COL_PAGE);
          this.collections.set(merged);
          this.colLoading.set(false);
          this.colCache.set(key, { rows: merged, page, hasMore: rows.length >= COL_PAGE });
        },
        error: (e) => {
          if (seq !== this.colSeq) return;
          this.colLoading.set(false);
          this.colError.set(why(e, 'Could not load the ' + pick.nouns.toLowerCase() + '.'));
        },
      });
  }
  retryCollections() {
    this.colCache.delete(this.kind() + '|' + this.colSearch());
    this.loadCollections();
  }
  onColSearch(value: string) {
    this.colSearch.set(value.trim().slice(0, 200));
    clearTimeout(this.colTimer);
    this.colTimer = setTimeout(() => this.loadCollections(), 300);
  }
  loadActivity() {
    clearTimeout(this.activityTimer);
    this.api.get<Activity[]>('/checker/activity').subscribe({
      next: (a) => this.activity.set(a),
      error: () => {},
    });
  }
  /** One activity refetch after a burst of reviews, not one per click. */
  private scheduleActivity() {
    clearTimeout(this.activityTimer);
    this.activityTimer = setTimeout(() => this.loadActivity(), 2500);
  }

  // ── Reviews ───────────────────────────────────────────────────────────────────────────────
  review(item: Item, verdict: Verdict) {
    const key = keyOf(item);
    if (this.busy().has(key)) return;
    const me = this.auth.user()?.full_name ?? 'You';
    if (item.review === verdict && item.review_by === me) return;
    const before = { review: item.review, review_by: item.review_by, review_at: item.review_at };
    this.patchItem(key, { review: verdict, review_by: me, review_at: new Date().toISOString() });
    this.bumpTally(before.review, verdict);
    this.setBusy(key, true);
    this.api
      .post('/checker/reviews', { entity_type: item.entity_type, entity_id: item.id, status: verdict })
      .subscribe({
        next: () => {
          this.setBusy(key, false);
          this.scheduleActivity();
        },
        error: (e) => {
          this.setBusy(key, false);
          this.patchItem(key, before);
          this.bumpTally(verdict, before.review);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Not saved: #' + item.id,
            description: why(e, 'Could not save the review.'),
          });
        },
      });
  }
  private patchItem(key: string, patch: Partial<Item>) {
    this.items.update((list) => list.map((it) => (keyOf(it) === key ? { ...it, ...patch } : it)));
  }
  private setBusy(key: string, on: boolean) {
    this.busy.update((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });
  }
  /** Moves one item between the picked collection's counts, wherever that collection is cached. */
  private bumpTally(from: Verdict | null, to: Verdict | null) {
    for (const k of [...this.colCache.keys()]) if (!k.startsWith(this.kind() + '|')) this.colCache.delete(k);
    const id = this.collectionId();
    if (id === null || from === to) return;
    const fix = (c: Collection): Collection => {
      if (c.id !== id) return c;
      const n = { ...c };
      if (from) n[from] = Math.max(0, n[from] - 1);
      if (to) n[to] += 1;
      return n;
    };
    this.collections.update((list) => list.map(fix));
    this.picked.update((c) => (c ? fix(c) : c));
    for (const entry of this.colCache.values()) entry.rows = entry.rows.map(fix);
  }

  // ── Opening and correcting ────────────────────────────────────────────────────────────────
  open(item: Item, index?: number) {
    if (index !== undefined) this.cursor.set(index);
    if (item.entity_type === 'question') {
      this.editingId.set(item.id);
      this.questionOpen.set(true);
      return;
    }
    this.openContent(item);
  }
  questionSaved() {
    const id = this.editingId();
    if (id !== null) this.patchItem('question:' + id, { edited: true });
    this.scheduleActivity();
    this.loadItems();
  }
  private openContent(item: Item) {
    const fields = FIELDS[item.entity_type] ?? [];
    this.contentItem.set(item);
    this.fields.set(fields);
    this.contentError.set('');
    this.contentConflict.set(false);
    this.original.set({});
    this.draft.set({});
    this.contentLoading.set(true);
    this.contentOpen.set(true);
    this.contentSub?.unsubscribe();
    this.contentSub = this.api
      .get<{ data: Record<string, unknown>; version: string }>('/checker/content/' + item.entity_type + '/' + item.id)
      .subscribe({
        next: (r) => {
          this.version = r.version;
          this.original.set(r.data);
          this.draft.set(
            Object.fromEntries(fields.map((f) => [f.key, r.data[f.key] == null ? '' : String(r.data[f.key])])),
          );
          this.contentLoading.set(false);
        },
        error: (e) => {
          this.contentLoading.set(false);
          this.contentError.set(why(e, 'Could not open this item.'));
        },
      });
  }
  reopenContent() {
    const it = this.contentItem();
    if (it) this.openContent(it);
  }
  setDraft(key: string, value: string) {
    this.draft.update((d) => ({ ...d, [key]: value }));
  }
  saveContent() {
    const item = this.contentItem();
    if (!item || !this.canSave()) return;
    this.saving.set(true);
    this.contentError.set('');
    this.contentConflict.set(false);
    this.api
      .patch<{ data: Record<string, unknown>; version: string }>(
        '/checker/content/' + item.entity_type + '/' + item.id,
        { version: this.version, changes: this.changes() },
      )
      .subscribe({
        next: (r) => {
          this.saving.set(false);
          this.contentOpen.set(false);
          const d = r.data;
          const text = (k: string, fallback: string | null | undefined) => (d[k] == null ? fallback ?? null : String(d[k]));
          this.patchItem(
            keyOf(item),
            item.entity_type === 'book_lesson'
              ? { edited: true, title: text('title', item.title) ?? '', detail: plain(text('text_content', '') ?? '') }
              : {
                  edited: true,
                  title: text('word', item.title) ?? '',
                  detail: (text('definition', item.detail) ?? '').slice(0, 320),
                  part_of_speech: text('part_of_speech', null),
                },
          );
          this.toasts.toast({ title: 'Correction saved', description: '#' + item.id + ' is updated.' });
          this.scheduleActivity();
        },
        error: (e) => {
          this.saving.set(false);
          this.contentConflict.set(e instanceof HttpErrorResponse && e.status === 409);
          this.contentError.set(why(e, 'Could not save the correction.'));
        },
      });
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────────────────────
  onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (document.querySelector('.cdk-overlay-container [aria-modal="true"]')) return;
    const list = this.items();
    const current = list[this.cursor()];
    switch (e.key) {
      case '/':
        this.searchBox()?.nativeElement.focus();
        break;
      case 'j':
        this.move(1);
        break;
      case 'k':
        this.move(-1);
        break;
      case 'o':
        if (!current) return;
        this.open(current);
        break;
      case 'r':
      case 'n':
        if (!current) return;
        this.review(current, e.key === 'r' ? 'reviewed' : 'needs_work');
        this.move(1);
        break;
      default:
        return;
    }
    e.preventDefault();
  }
  private move(step: number) {
    const n = this.items().length;
    if (!n) return;
    const next = Math.min(n - 1, Math.max(0, this.cursor() < 0 ? 0 : this.cursor() + step));
    this.cursor.set(next);
    queueMicrotask(() =>
      document.querySelector('[data-row="' + next + '"]')?.scrollIntoView({ block: 'nearest' }),
    );
  }
}

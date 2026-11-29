import { ApiClient } from '@core/api/api-client';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { catchError, debounceTime, distinctUntilChanged, map, of, switchMap } from 'rxjs';
import { ChevronDown, ChevronUp, Edit2, ListOrdered, Plus, Search, Trash2, UserPlus, X } from 'lucide';
import { Badge, Button, DIALOG, Icon, Input, ToastService } from '@ui';
import { AdminService, type AdminUser } from '@core/admin';
import { apiErrorMessage } from '@core/api/api-error';
import {
  CourseService,
  type TopicOrder,
  type TopicOrderStudent,
  type TopicSummary,
} from '@core/courses';

/** How many pupils an order card names before it says "+N more". */
const NAMES_SHOWN = 4;

/** An active group that uses the course, and the custom order it follows (null = course order). */
interface OrderGroup {
  id: number;
  name: string;
  teacher_name: string | null;
  order_id: number | null;
}

/**
 * Custom topic orders on the course editor: the same course walked in a different sequence by a
 * chosen set of pupils. Everyone not in an order keeps the course's own order, which is the list
 * above this panel. A pupil belongs to at most one order per course, so adding them here takes
 * them out of whichever order held them before - the server does that, the dialog only says so.
 *
 * The pupil search covers every student, not just the course's enrollments: access also comes
 * from a teacher group or a paid plan, and those pupils never appear in the enrollments list.
 */
@Component({
  selector: 'app-course-topic-orders',
  imports: [Badge, Button, ...DIALOG, Icon, Input],
  template: `
    <section class="rounded-lg border bg-card p-4 space-y-3">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h3 class="font-semibold flex items-center gap-2">
            <svg [appIcon]="ListOrdered" class="h-4 w-4 text-muted-foreground"></svg>
            Custom topic order for some students
          </h3>
          <p class="text-xs text-muted-foreground mt-1 max-w-prose">
            Students in an order see this course's topics in that order; everyone else sees the
            order above. Topics added later go to the end.
          </p>
        </div>
        <button appButton size="sm" type="button" class="shrink-0" (click)="openNew()">
          <svg [appIcon]="Plus" class="h-3.5 w-3.5 mr-1.5"></svg>
          New order
        </button>
      </div>

      <div class="rounded-lg border bg-muted/20 p-3 space-y-2">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h4 class="font-medium text-sm">Group learning paths</h4>
            <p class="text-xs text-muted-foreground max-w-prose">
              Give a whole group one of the orders below. Its members follow it, including pupils who
              join later. A pupil added to an order by name keeps that one; a pupil in two groups
              follows the older group.
            </p>
          </div>
          <button
            appButton
            size="sm"
            variant="ghost"
            type="button"
            class="shrink-0"
            [disabled]="groupsLoading()"
            (click)="loadGroups()"
          >
            {{ groupsLoading() ? 'Loading…' : 'Refresh' }}
          </button>
        </div>
        @if (groupsLoading() && !linkedGroups().length) {
          <p class="text-xs text-muted-foreground">Loading groups…</p>
        } @else if (groupsLoaded() && !linkedGroups().length) {
          <p class="text-xs text-muted-foreground">
            No active group uses this course yet. Link the course to a group first.
          </p>
        }
        @for (g of linkedGroups(); track g.id) {
          <label class="flex items-center justify-between gap-3 text-sm">
            <span class="min-w-0">
              {{ g.name }}
              @if (g.teacher_name) {
                <span class="text-muted-foreground">&middot; {{ g.teacher_name }}</span>
              }
            </span>
            <!-- Each option carries [selected]: a [value] on the select itself is applied before
                 the options below exist, so a saved order would show as "Course default". -->
            <select
              class="rounded border bg-background p-2 shrink-0 max-w-[50%]"
              [disabled]="groupBusyId() === g.id"
              (change)="assignGroup(g, $any($event.target))"
            >
              <option value="" [selected]="g.order_id === null">Course default</option>
              @for (o of orders(); track o.id) {
                <option [value]="o.id" [selected]="o.id === g.order_id">{{ o.name }}</option>
              }
            </select>
          </label>
        }
        @if (groupError()) {
          <p class="text-xs text-destructive" role="alert">{{ groupError() }}</p>
        }
      </div>
      @if (loading()) {
        <p class="text-sm text-muted-foreground py-2">Loading…</p>
      } @else if (loadError(); as err) {
        <div class="flex items-center gap-3 text-sm">
          <span class="text-destructive">{{ err }}</span>
          <button appButton size="sm" variant="outline" type="button" (click)="reload()">Try again</button>
        </div>
      } @else if (orders().length === 0) {
        <div class="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
          No custom orders yet. Every student sees the topics in the order above.
        </div>
      } @else {
        <ul class="space-y-2">
          @for (o of orders(); track o.id) {
            <li class="rounded-md border p-3 space-y-2">
              <div class="flex items-center gap-2">
                <span class="font-medium truncate">{{ o.name }}</span>
                <span appBadge variant="secondary">{{ studentCount(o) }}</span>
                @if (groupsOf(o.id).length; as n) {
                  <span appBadge variant="outline">{{ n === 1 ? '1 group' : n + ' groups' }}</span>
                }
                <div class="ml-auto flex items-center gap-1 shrink-0">
                  @if (confirmDeleteId() === o.id) {
                    <span class="text-xs text-destructive font-medium">Delete?</span>
                    <button
                      appButton
                      size="sm"
                      variant="destructive"
                      type="button"
                      class="h-6 px-2 text-xs"
                      [disabled]="deletingId() === o.id"
                      (click)="remove(o)"
                    >
                      Yes
                    </button>
                    <button
                      appButton
                      size="sm"
                      variant="ghost"
                      type="button"
                      class="h-6 px-2 text-xs"
                      (click)="confirmDeleteId.set(null)"
                    >
                      No
                    </button>
                  } @else {
                    <button
                      appButton
                      size="sm"
                      variant="ghost"
                      type="button"
                      class="h-7 w-7 p-0"
                      aria-label="Edit order"
                      (click)="openEdit(o)"
                    >
                      <svg [appIcon]="Edit2" class="h-3.5 w-3.5"></svg>
                    </button>
                    <button
                      appButton
                      size="sm"
                      variant="ghost"
                      type="button"
                      class="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                      aria-label="Delete order"
                      (click)="confirmDeleteId.set(o.id)"
                    >
                      <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
                    </button>
                  }
                </div>
              </div>
              <ol class="flex flex-wrap gap-1.5 text-xs">
                @for (title of sequence(o); track $index) {
                  <li class="rounded bg-muted px-2 py-0.5">
                    <span class="font-mono text-muted-foreground mr-1">{{ $index + 1 }}.</span>{{ title }}
                  </li>
                }
              </ol>
              @if (groupsOf(o.id).length) {
                <p class="text-xs">
                  <span class="font-medium">Groups:</span>
                  {{ groupsOf(o.id).join(', ') }}
                </p>
              }
              @if (studentSummary(o); as summary) {
                <p class="text-xs text-muted-foreground">{{ summary }}</p>
              }
            </li>
          }
        </ul>
      }
    </section>

    <app-dialog [(open)]="dialogOpen" class="sm:max-w-2xl max-h-[90vh] flex flex-col">
      @if (dialogOpen()) {
        <div appDialogHeader>
          <h2 appDialogTitle>{{ editingId() === null ? 'New topic order' : 'Edit topic order' }}</h2>
          <p appDialogDescription>
            Arrange the topics, then pick the students who should see them in this order.
          </p>
        </div>

        <div class="flex-1 overflow-y-auto space-y-5 pr-1">
          <label class="block space-y-1.5">
            <span class="text-sm font-medium">Name</span>
            <input
              appInput
              maxlength="100"
              placeholder="e.g. Morning group - grammar first"
              [value]="draftName()"
              (input)="draftName.set($any($event.target).value)"
            />
          </label>

          <div class="space-y-1.5">
            <span class="text-sm font-medium">Topic order</span>
            <ol class="rounded-md border divide-y">
              @for (t of draftTopics(); track t.id; let first = $first, last = $last) {
                <li class="flex items-center gap-2 px-3 py-1.5">
                  <span class="text-xs font-mono text-muted-foreground w-6 text-right shrink-0">
                    {{ $index + 1 }}.
                  </span>
                  <span class="flex-1 min-w-0 truncate text-sm">{{ t.title }}</span>
                  <button
                    appButton
                    size="sm"
                    variant="ghost"
                    type="button"
                    class="h-7 w-7 p-0"
                    aria-label="Move up"
                    [disabled]="first"
                    (click)="move(t.id, -1)"
                  >
                    <svg [appIcon]="ChevronUp" class="h-4 w-4"></svg>
                  </button>
                  <button
                    appButton
                    size="sm"
                    variant="ghost"
                    type="button"
                    class="h-7 w-7 p-0"
                    aria-label="Move down"
                    [disabled]="last"
                    (click)="move(t.id, 1)"
                  >
                    <svg [appIcon]="ChevronDown" class="h-4 w-4"></svg>
                  </button>
                </li>
              } @empty {
                <li class="px-3 py-3 text-sm text-muted-foreground">This course has no topics yet.</li>
              }
            </ol>
          </div>

          <div class="space-y-2">
            <span class="text-sm font-medium">Students ({{ draftStudents().length }})</span>
            @if (draftStudents().length) {
              <div class="flex flex-wrap gap-1.5">
                @for (s of draftStudents(); track s.user_id) {
                  <span class="inline-flex items-center gap-1 rounded-full border bg-muted/50 pl-2.5 pr-1 py-0.5 text-xs">
                    {{ s.full_name || s.email }}
                    <button
                      type="button"
                      class="rounded-full p-0.5 hover:bg-muted"
                      aria-label="Remove student"
                      (click)="removeStudent(s.user_id)"
                    >
                      <svg [appIcon]="X" class="h-3 w-3"></svg>
                    </button>
                  </span>
                }
              </div>
            } @else {
              <p class="text-xs text-muted-foreground">No students yet. Search below to add them.</p>
            }

            <div class="relative">
              <svg
                [appIcon]="Search"
                class="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2"
              ></svg>
              <input
                appInput
                class="pl-8"
                placeholder="Search students by name or email"
                [value]="searchTerm()"
                (input)="searchTerm.set($any($event.target).value)"
              />
            </div>
            @if (searching()) {
              <p class="text-xs text-muted-foreground">Searching…</p>
            } @else if (searchTerm().trim().length >= 2 && results().length === 0) {
              <p class="text-xs text-muted-foreground">No students match.</p>
            }
            @if (results().length) {
              <ul class="rounded-md border divide-y">
                @for (u of results(); track u.id) {
                  <li class="flex items-center gap-2 px-3 py-1.5 text-sm">
                    <div class="flex-1 min-w-0">
                      <div class="truncate">{{ u.full_name || u.email }}</div>
                      <div class="truncate text-xs text-muted-foreground">
                        {{ u.email }}
                        @if (otherOrderName(u.id); as other) {
                          <span class="text-amber-600 dark:text-amber-400">
                            · in “{{ other }}”, will move here
                          </span>
                        }
                      </div>
                    </div>
                    @if (isPicked(u.id)) {
                      <span class="text-xs text-muted-foreground shrink-0">Added</span>
                    } @else {
                      <button
                        appButton
                        size="sm"
                        variant="outline"
                        type="button"
                        class="h-7 shrink-0"
                        (click)="addStudent(u)"
                      >
                        <svg [appIcon]="UserPlus" class="h-3.5 w-3.5 mr-1"></svg>
                        Add
                      </button>
                    }
                  </li>
                }
              </ul>
            }
          </div>

          @if (formError(); as err) {
            <p class="text-sm text-destructive" role="alert">{{ err }}</p>
          }
        </div>

        <div appDialogFooter>
          <button appButton variant="outline" type="button" (click)="dialogOpen.set(false)">Cancel</button>
          <button appButton type="button" [disabled]="saving()" (click)="save()">
            {{ saving() ? 'Saving…' : 'Save order' }}
          </button>
        </div>
      }
    </app-dialog>
  `,
})
export class CourseTopicOrdersPanel {
  private readonly courses = inject(CourseService);
  private readonly api = inject(ApiClient);
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly courseId = input.required<number>();
  readonly topics = input.required<TopicSummary[]>();

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Edit2 = Edit2;
  protected readonly ListOrdered = ListOrdered;
  protected readonly Plus = Plus;
  protected readonly Search = Search;
  protected readonly Trash2 = Trash2;
  protected readonly UserPlus = UserPlus;
  protected readonly X = X;

  protected readonly orders = signal<TopicOrder[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly confirmDeleteId = signal<number | null>(null);
  protected readonly deletingId = signal<number | null>(null);

  protected readonly dialogOpen = signal(false);
  protected readonly editingId = signal<number | null>(null);
  protected readonly draftName = signal('');
  protected readonly draftTopicIds = signal<number[]>([]);
  protected readonly draftStudents = signal<TopicOrderStudent[]>([]);
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly searchTerm = signal('');
  protected readonly results = signal<AdminUser[]>([]);
  protected readonly searching = signal(false);

  private readonly topicById = computed(() => new Map(this.topics().map((t) => [t.id, t])));

  protected readonly draftTopics = computed(() => {
    const byId = this.topicById();
    return this.draftTopicIds()
      .map((id) => byId.get(id))
      .filter((t): t is TopicSummary => !!t);
  });

  /** user_id -> the order that currently holds them, for the "will move here" note. */
  private readonly orderOfStudent = computed(() => {
    const owner = new Map<number, TopicOrder>();
    for (const o of this.orders()) for (const s of o.students) owner.set(s.user_id, o);
    return owner;
  });

  private readonly pickedIds = computed(() => new Set(this.draftStudents().map((s) => s.user_id)));

  /** Active groups that use this course, each with the order it follows (null = course order). */
  protected readonly linkedGroups = signal<OrderGroup[]>([]);
  protected readonly groupsLoading = signal(false);
  protected readonly groupsLoaded = signal(false);
  protected readonly groupBusyId = signal<number | null>(null);
  protected readonly groupError = signal('');

  /** order id -> the names of the groups following it, for the order cards. */
  private readonly groupNamesByOrder = computed(() => {
    const byOrder = new Map<number, string[]>();
    for (const g of this.linkedGroups()) {
      if (g.order_id === null) continue;
      byOrder.set(g.order_id, [...(byOrder.get(g.order_id) ?? []), g.name]);
    }
    return byOrder;
  });

  constructor() {
    effect(() => {
      const id = this.courseId();
      untracked(() => {
        this.load(id);
        this.loadGroups();
      });
    });

    toObservable(this.searchTerm)
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap((term) => {
          const q = term.trim();
          if (q.length < 2) {
            this.searching.set(false);
            return of([] as AdminUser[]);
          }
          this.searching.set(true);
          return this.admin.getUsers({ search: q, role: 'student', page: 1, page_size: 8 }).pipe(
            map((r) => r.items),
            catchError(() => of([] as AdminUser[])),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((items) => {
        this.searching.set(false);
        this.results.set(items);
      });
  }

  protected reload(): void {
    this.load(this.courseId());
  }

  private load(courseId: number): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.courses
      .listTopicOrders(courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          this.orders.set(list);
          this.loading.set(false);
        },
        error: (err: unknown) => {
          this.loadError.set(apiErrorMessage(err, 'Could not load the custom orders.'));
          this.loading.set(false);
        },
      });
  }

  protected loadGroups(): void {
    this.groupsLoading.set(true);
    this.groupError.set('');
    this.api
      .get<OrderGroup[]>(`/courses/${this.courseId()}/order-groups`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (groups) => {
          this.linkedGroups.set(groups);
          this.groupsLoading.set(false);
          this.groupsLoaded.set(true);
        },
        error: (err: unknown) => {
          this.groupsLoading.set(false);
          this.groupError.set(apiErrorMessage(err, 'Could not load the groups.'));
        },
      });
  }

  protected assignGroup(group: OrderGroup, select: HTMLSelectElement): void {
    const orderId = select.value ? Number(select.value) : null;
    if (orderId === group.order_id) return;
    this.groupBusyId.set(group.id);
    this.groupError.set('');
    this.api
      .put(`/courses/${this.courseId()}/order-groups/${group.id}`, { order_id: orderId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.groupBusyId.set(null);
          this.linkedGroups.update((list) =>
            list.map((g) => (g.id === group.id ? { ...g, order_id: orderId } : g)),
          );
          const order = this.orders().find((o) => o.id === orderId);
          this.toast.toast({
            title: order
              ? `${group.name} now follows “${order.name}”`
              : `${group.name} now follows the course order`,
          });
        },
        error: (err: unknown) => {
          this.groupBusyId.set(null);
          // Nothing changed on the server, so put the dropdown back on what is saved.
          select.value = group.order_id === null ? '' : String(group.order_id);
          this.groupError.set(apiErrorMessage(err, 'Could not save the group’s order.'));
        },
      });
  }

  protected groupsOf(orderId: number): string[] {
    return this.groupNamesByOrder().get(orderId) ?? [];
  }

  /** The order's topics by title, with any topic it leaves out appended - as pupils see it. */
  protected sequence(o: TopicOrder): string[] {
    return this.withMissingTopics(o.topic_ids).map((id) => this.topicById().get(id)?.title ?? '');
  }

  protected studentCount(o: TopicOrder): string {
    const n = o.students.length;
    return n === 1 ? '1 student' : `${n} students`;
  }

  protected studentSummary(o: TopicOrder): string {
    if (!o.students.length) return this.groupsOf(o.id).length ? '' : 'No students in this order yet.';
    const names = o.students.slice(0, NAMES_SHOWN).map((s) => s.full_name || s.email);
    const rest = o.students.length - names.length;
    return rest > 0 ? `${names.join(', ')} +${rest} more` : names.join(', ');
  }

  protected otherOrderName(userId: number): string | null {
    const o = this.orderOfStudent().get(userId);
    return o && o.id !== this.editingId() ? o.name : null;
  }

  protected isPicked(userId: number): boolean {
    return this.pickedIds().has(userId);
  }

  protected openNew(): void {
    this.resetDraft(null, '', this.topics().map((t) => t.id), []);
  }

  protected openEdit(o: TopicOrder): void {
    this.resetDraft(o.id, o.name, this.withMissingTopics(o.topic_ids), o.students);
  }

  private resetDraft(id: number | null, name: string, topicIds: number[], students: TopicOrderStudent[]): void {
    this.editingId.set(id);
    this.draftName.set(name);
    this.draftTopicIds.set(topicIds);
    this.draftStudents.set([...students]);
    this.formError.set(null);
    this.searchTerm.set('');
    this.results.set([]);
    this.confirmDeleteId.set(null);
    this.dialogOpen.set(true);
  }

  /** Known topics in the saved order, then every course topic it does not name, in course order. */
  private withMissingTopics(ids: number[]): number[] {
    const byId = this.topicById();
    const listed = ids.filter((id) => byId.has(id));
    const seen = new Set(listed);
    return [...listed, ...this.topics().map((t) => t.id).filter((id) => !seen.has(id))];
  }

  protected move(topicId: number, delta: -1 | 1): void {
    this.draftTopicIds.update((ids) => {
      const i = ids.indexOf(topicId);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= ids.length) return ids;
      const next = [...ids];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  protected addStudent(u: AdminUser): void {
    if (this.isPicked(u.id)) return;
    this.draftStudents.update((list) => [...list, { user_id: u.id, full_name: u.full_name, email: u.email }]);
  }

  protected removeStudent(userId: number): void {
    this.draftStudents.update((list) => list.filter((s) => s.user_id !== userId));
  }

  protected save(): void {
    if (this.saving()) return;
    const name = this.draftName().trim();
    if (!name) {
      this.formError.set('Give the order a name.');
      return;
    }
    this.formError.set(null);
    this.saving.set(true);
    const body = {
      name,
      topic_ids: this.draftTopicIds(),
      user_ids: this.draftStudents().map((s) => s.user_id),
    };
    const id = this.editingId();
    const request =
      id === null
        ? this.courses.createTopicOrder(this.courseId(), body)
        : this.courses.updateTopicOrder(this.courseId(), id, body);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.saving.set(false);
        this.dialogOpen.set(false);
        this.toast.toast({ title: id === null ? 'Topic order created' : 'Topic order saved' });
        this.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.formError.set(apiErrorMessage(err, 'Could not save the topic order.'));
      },
    });
  }

  protected remove(o: TopicOrder): void {
    this.deletingId.set(o.id);
    this.courses
      .deleteTopicOrder(this.courseId(), o.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.deletingId.set(null);
          this.confirmDeleteId.set(null);
          this.orders.update((list) => list.filter((x) => x.id !== o.id));
          // The server drops the order's group links with it; those groups are back on the course order.
          this.linkedGroups.update((list) =>
            list.map((g) => (g.order_id === o.id ? { ...g, order_id: null } : g)),
          );
          this.toast.toast({ title: 'Topic order deleted' });
        },
        error: (err: unknown) => {
          this.deletingId.set(null);
          this.toast.toast({
            title: apiErrorMessage(err, 'Could not delete the topic order.'),
            variant: 'destructive',
          });
        },
      });
  }
}

import { Component, input, output, signal } from '@angular/core';
import { BookOpen, Pencil, Plus, Trash2, Unlock } from 'lucide';
import { Button, Icon, Input } from '@ui';
import type { GroupLesson, TeacherGroup, UpdateLessonPayload } from '@core/teacher';
import { cn } from '@lib/utils';
import { GroupLessonPanel } from './group-lesson-panel';

/**
 * Port of the `LessonsTab` sub-component of GroupDetailPage.tsx — the flat list, with
 * inline rename, an add row, and the same lesson panel the calendar uses.
 */

export interface NewLesson {
  name: string;
  lesson_order: number;
  scheduled_date?: string;
}

@Component({
  selector: 'app-group-lessons-tab',
  imports: [Button, Icon, Input, GroupLessonPanel],
  host: { class: 'block space-y-3' },
  template: `
    <div class="flex items-center justify-between">
      <p class="text-sm text-muted-foreground">
        {{ group().lessons.length }} lessons · {{ unlockedCount() }} unlocked
      </p>
      <button
        appButton
        size="sm"
        variant="outline"
        class="gap-1.5"
        (click)="showAdd.set(!showAdd())"
      >
        <svg [appIcon]="Plus" class="h-3.5 w-3.5"></svg>
        Add Lesson
      </button>
    </div>

    @if (showAdd()) {
      <div class="flex items-center gap-2 rounded-xl border bg-muted/30 p-3">
        <input
          appInput
          class="flex-1"
          placeholder="Lesson name"
          [value]="newName()"
          (input)="newName.set($any($event.target).value)"
          (keydown.enter)="add()"
        />
        <input
          appInput
          type="date"
          class="w-36"
          [value]="newDate()"
          (input)="newDate.set($any($event.target).value)"
        />
        <button
          appButton
          size="sm"
          class="shrink-0 bg-brand-800 text-white hover:bg-brand-900"
          (click)="add()"
        >
          Add
        </button>
      </div>
    }

    @if (group().lessons.length === 0 && !showAdd()) {
      <div
        class="rounded-xl border-2 border-dashed py-10 text-center text-sm text-muted-foreground"
      >
        <svg [appIcon]="BookOpen" class="mx-auto mb-2 h-7 w-7 opacity-40"></svg>
        No lessons yet. Click "Add Lesson" to create your first one.
      </div>
    }

    <div class="space-y-2">
      @for (l of group().lessons; track l.id) {
        <div class="overflow-hidden rounded-xl border">
          <!-- Row -->
          <div class="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/20">
            <span [class]="orderBadgeClass(l)">{{ l.lesson_order }}</span>

            <div class="min-w-0 flex-1">
              @if (editingId() === l.id) {
                <input
                  autofocus
                  class="w-full border-b border-brand-400 bg-transparent text-sm font-medium focus:outline-none"
                  [value]="editName()"
                  (input)="editName.set($any($event.target).value)"
                  (blur)="saveEdit(l.id)"
                  (keydown.enter)="saveEdit(l.id)"
                  (keydown.escape)="editingId.set(null)"
                />
              } @else {
                <p class="truncate text-sm font-medium">{{ l.name }}</p>
              }
              @if (l.scheduled_date) {
                <p class="text-xs text-muted-foreground">{{ shortDate(l.scheduled_date) }}</p>
              }
            </div>

            <!-- Status badges -->
            <div class="flex shrink-0 items-center gap-1.5">
              @if (l.is_conducted) {
                <span class="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-700">
                  Conducted
                </span>
              }
              @if (l.is_unlocked) {
                <span
                  class="flex items-center gap-1 rounded-full bg-brand-100 px-2 py-0.5 text-xs text-brand-800"
                >
                  <svg [appIcon]="Unlock" class="h-3 w-3"></svg>
                  Access given
                </span>
              }
            </div>

            <!-- Action buttons -->
            <div class="flex shrink-0 items-center gap-1">
              <button
                appButton
                size="sm"
                variant="ghost"
                class="h-8 gap-1 px-2 text-xs"
                (click)="toggleExpanded(l.id)"
              >
                {{ expandedId() === l.id ? 'Close' : 'Manage' }}
              </button>
              <button
                appButton
                size="sm"
                variant="ghost"
                class="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
                (click)="startEdit(l)"
              >
                <svg [appIcon]="Pencil" class="h-3.5 w-3.5"></svg>
              </button>
              <button
                appButton
                size="sm"
                variant="ghost"
                class="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                (click)="lessonDelete.emit(l.id)"
              >
                <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
              </button>
            </div>
          </div>

          <!-- Expanded action panel -->
          @if (expandedId() === l.id) {
            <div class="border-t">
              <app-group-lesson-panel
                [lesson]="l"
                [group]="group()"
                [isUpdating]="isUpdating()"
                (lessonUpdate)="lessonUpdate.emit($event)"
                (unlockCeiling)="unlockCeiling.emit($event)"
              />
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class GroupLessonsTab {
  readonly group = input.required<TeacherGroup>();
  readonly isUpdating = input(false);

  readonly lessonUpdate = output<{ id: number; data: UpdateLessonPayload }>();
  readonly lessonDelete = output<number>();
  readonly lessonAdd = output<NewLesson>();
  readonly unlockCeiling = output<number>();

  protected readonly BookOpen = BookOpen;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly Trash2 = Trash2;
  protected readonly Unlock = Unlock;

  protected readonly editingId = signal<number | null>(null);
  protected readonly editName = signal('');
  protected readonly expandedId = signal<number | null>(null);
  protected readonly showAdd = signal(false);
  protected readonly newName = signal('');
  protected readonly newDate = signal('');

  protected unlockedCount(): number {
    return this.group().lessons.filter((l) => l.is_unlocked).length;
  }

  protected shortDate(date: string): string {
    return new Date(date).toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  }

  protected startEdit(lesson: GroupLesson): void {
    this.editingId.set(lesson.id);
    this.editName.set(lesson.name);
  }

  protected saveEdit(id: number): void {
    if (this.editingId() !== id) return;
    this.lessonUpdate.emit({ id, data: { name: this.editName() } });
    this.editingId.set(null);
  }

  protected toggleExpanded(id: number): void {
    this.expandedId.update((current) => (current === id ? null : id));
  }

  protected add(): void {
    const name = this.newName().trim();
    if (!name) return;
    const maxOrder = this.group().lessons.reduce((m, l) => Math.max(m, l.lesson_order), 0);
    this.lessonAdd.emit({
      name,
      lesson_order: maxOrder + 1,
      scheduled_date: this.newDate() || undefined,
    });
    this.newName.set('');
    this.newDate.set('');
    this.showAdd.set(false);
  }

  protected orderBadgeClass(lesson: GroupLesson): string {
    return cn(
      'w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold shrink-0',
      lesson.is_unlocked && lesson.is_conducted
        ? 'bg-emerald-100 text-emerald-700'
        : lesson.is_unlocked
          ? 'bg-brand-100 text-brand-800'
          : lesson.is_conducted
            ? 'bg-amber-100 text-amber-700'
            : 'bg-muted text-muted-foreground',
    );
  }
}

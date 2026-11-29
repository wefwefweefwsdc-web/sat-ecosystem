import { Component, computed, effect, inject, input, linkedSignal, model, output, signal, untracked } from '@angular/core';
import { CdkDrag, CdkDragHandle, CdkDropList, moveItemInArray, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { firstValueFrom } from 'rxjs';
import { Edit2, GripVertical, Plus, Trash2, Video } from 'lucide';
import type { Question, TestModule } from '@core/exam/exam.types';
import { TestService } from '@core/tests';
import { ALERT_DIALOG, Badge, Button, DIALOG, Icon, Input, Label, SHEET, ToastService } from '@ui';
import { QuestionEditor, type ExtendedQuestion } from './question-editor';

/**
 * Port of frontend/src/components/admin/ModuleEditor.tsx.
 *
 * The parent only mounts this while a module is selected, so the video URL is seeded once
 * per open exactly like React's `useState(module?.explanation_video_url ?? '')`. dnd-kit is
 * replaced by the CDK's drag-drop, which reorders the array for us; the PATCH loop that
 * renumbers every question afterwards is unchanged.
 */

/** One draggable row in the question list — React's `SortableQuestionRow`. */
@Component({
  selector: 'app-module-question-row',
  imports: [Badge, Button, Icon, CdkDragHandle],
  host: { class: 'group flex items-start gap-3 p-4 border rounded-lg bg-card hover:shadow-sm transition-all' },
  template: `
    <div cdkDragHandle class="mt-1 text-muted-foreground/50 cursor-grab active:cursor-grabbing touch-none">
      <svg [appIcon]="GripVertical" class="h-4 w-4"></svg>
    </div>
    <div class="flex-1 min-w-0">
      <div class="flex items-center gap-2 mb-1">
        <span appBadge variant="outline" class="text-xs">Q{{ index() + 1 }}</span>
        <span appBadge variant="secondary" class="text-xs capitalize">{{ typeLabel() }}</span>
        <span appBadge variant="outline" class="text-xs capitalize">{{ question().difficulty }}</span>
        @if (question().explanation_video_url) {
          <span appBadge variant="outline" class="text-xs text-blue-600 border-blue-300">
            <svg [appIcon]="Video" class="h-3 w-3 mr-1"></svg>Video
          </span>
        }
      </div>
      <div class="text-sm line-clamp-2 font-medium mb-1">{{ plainText() }}</div>
    </div>
    <div class="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
      <button appButton variant="ghost" size="icon" class="h-8 w-8" (click)="edit.emit(question())">
        <svg [appIcon]="Edit2" class="h-4 w-4"></svg>
      </button>
      <button
        appButton
        variant="ghost"
        size="icon"
        class="h-8 w-8 text-destructive hover:text-destructive"
        (click)="requestDelete()"
      >
        <svg [appIcon]="Trash2" class="h-4 w-4"></svg>
      </button>
    </div>
  `,
})
export class ModuleQuestionRow {
  readonly question = input.required<Question>();
  readonly index = input.required<number>();
  readonly edit = output<Question>();
  readonly remove = output<number>();

  protected readonly GripVertical = GripVertical;
  protected readonly Video = Video;
  protected readonly Edit2 = Edit2;
  protected readonly Trash2 = Trash2;

  protected readonly typeLabel = computed(() => this.question().question_type.replace('_', ' '));
  /** The stored question text is HTML; the row shows two lines of it with the tags stripped. */
  protected readonly plainText = computed(() => this.question().question_text.replace(/<[^>]*>/g, ''));

  protected requestDelete(): void {
    const id = this.question().id;
    if (id) this.remove.emit(id);
  }
}

@Component({
  selector: 'app-module-editor',
  imports: [
    Badge,
    Button,
    Icon,
    Input,
    Label,
    ModuleQuestionRow,
    QuestionEditor,
    CdkDrag,
    CdkDropList,
    ...SHEET,
    ...DIALOG,
    ...ALERT_DIALOG,
  ],
  host: { class: 'contents' },
  template: `
    <app-sheet [(open)]="open" class="w-[800px] sm:max-w-[800px] overflow-y-auto">
      <div appSheetHeader class="mb-6">
        <div class="flex items-center gap-2 mb-2">
          <span appBadge variant="outline" class="capitalize">{{ sectionLabel() }}</span>
          <span appBadge variant="secondary" class="capitalize">{{ moduleLabel() }}</span>
          <span appBadge variant="outline" class="capitalize">{{ module().difficulty }}</span>
        </div>
        <h2 appSheetTitle class="text-2xl">Module Editor</h2>
        <p appSheetDescription>Manage questions and settings for this module.</p>
      </div>

      <div class="space-y-8">
        <!-- Module Video URL -->
        <div class="space-y-2 p-4 border rounded-lg bg-muted/30">
          <label appLabel class="flex items-center gap-1.5 text-sm font-medium">
            <svg [appIcon]="Video" class="h-4 w-4"></svg> Module Explanation Video URL
          </label>
          <p class="text-xs text-muted-foreground">
            YouTube link for this module. Set per-question start times (in seconds) in each
            question's editor.
          </p>
          <div class="flex gap-2">
            <input
              appInput
              placeholder="https://youtube.com/watch?v=..."
              class="flex-1"
              [value]="moduleVideoUrl()"
              (input)="moduleVideoUrl.set($any($event.target).value)"
            />
            <button
              appButton
              size="sm"
              variant="outline"
              [disabled]="savingVideo()"
              (click)="saveVideo()"
            >
              Save
            </button>
          </div>
        </div>

        <!-- Questions List -->
        <div>
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg font-medium">Questions ({{ module().questions.length || 0 }})</h3>
            <button appButton size="sm" (click)="addQuestion()">
              <svg [appIcon]="Plus" class="h-4 w-4 mr-2"></svg>
              Add Question
            </button>
          </div>

          <div class="space-y-3" cdkDropList (cdkDropListDropped)="dropQuestion($event)">
            @if (localQuestions().length === 0) {
              <div class="text-center py-12 border-2 border-dashed rounded-lg text-muted-foreground">
                No questions yet. Add one to get started.
              </div>
            } @else {
              @for (question of localQuestions(); track question.id ?? $index) {
                <app-module-question-row
                  cdkDrag
                  [question]="question"
                  [index]="$index"
                  (edit)="editQuestion($event)"
                  (remove)="askDelete($event)"
                />
              }
            }
          </div>
        </div>
      </div>
    </app-sheet>

    <app-dialog
      [(open)]="isQuestionEditorOpen"
      class="max-w-[95vw] w-full h-[95vh] flex flex-col p-0 gap-0"
    >
      <div appDialogHeader class="px-6 py-4 border-b">
        <div class="flex items-center gap-2">
          <h2 appDialogTitle>{{ selectedQuestion() ? 'Edit Question' : 'Add New Question' }}</h2>
        </div>
        <p appDialogDescription>
          {{
            selectedQuestion()
              ? 'Edit the details of the existing question.'
              : 'Create a new question for this module.'
          }}
        </p>
      </div>
      <div class="flex-1 overflow-y-auto p-6">
        <!--
          Gated on the dialog's open signal, not merely on selectedQuestion(): app-dialog projects
          <ng-content /> into an <ng-template #tpl> (ui/dialog.ts) that ModalBase portals into a
          CDK overlay only while open, but content projection does not defer CONSTRUCTION - these
          nodes belong to this view. Ungated, the editor was built once when the sheet rendered,
          before a question was chosen, and its one-shot seed was spent on nothing. @if is what
          gives every open a fresh editor.
        -->
        @if (isQuestionEditorOpen()) {
          <app-question-editor
            [initialQuestion]="selectedQuestion()"
            (save)="handleSaveQuestion($event)"
          />
        }
      </div>
    </app-dialog>

    <app-alert-dialog [(open)]="isDeleteDialogOpen">
      <div appAlertDialogHeader>
        <h2 appAlertDialogTitle>Are you sure?</h2>
        <p appAlertDialogDescription>
          This action cannot be undone. This will permanently delete the question from this
          module.
        </p>
      </div>
      <div appAlertDialogFooter>
        <button appAlertDialogCancel type="button" (click)="isDeleteDialogOpen.set(false)">
          Cancel
        </button>
        <button
          appAlertDialogAction
          type="button"
          class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          [disabled]="deleting()"
          (click)="confirmDelete()"
        >
          {{ deleting() ? 'Deleting...' : 'Delete' }}
        </button>
      </div>
    </app-alert-dialog>
  `,
})
export class ModuleEditor {
  readonly module = input.required<TestModule>();
  readonly open = model(false);
  /** Deep link from the admin dashboard: open straight into this question's editor. */
  readonly initialQuestionId = input<number | null | undefined>(undefined);
  /** Tells the parent page to refetch the test — React invalidated the `['test']` query. */
  readonly changed = output<void>();

  private readonly tests = inject(TestService);
  private readonly toast = inject(ToastService);

  protected readonly Video = Video;
  protected readonly Plus = Plus;

  protected readonly isQuestionEditorOpen = signal(false);
  protected readonly selectedQuestion = signal<Partial<Question> | undefined>(undefined);
  protected readonly isDeleteDialogOpen = signal(false);
  protected readonly questionToDelete = signal<number | null>(null);
  protected readonly savingVideo = signal(false);
  protected readonly deleting = signal(false);

  protected readonly moduleVideoUrl = signal('');
  /** Re-seeded whenever the parent hands over a fresh module, like React's resync effect. */
  protected readonly localQuestions = linkedSignal<Question[]>(() => this.module().questions ?? []);

  protected readonly sectionLabel = computed(() => this.module().section.replace('_', ' '));
  protected readonly moduleLabel = computed(() => this.module().module.replace('_', ' '));

  constructor() {
    // The video URL is a one-time seed: typing in the field must not be overwritten by a refetch.
    const seed = effect(() => {
      const url = this.module().explanation_video_url ?? '';
      untracked(() => this.moduleVideoUrl.set(url));
      seed.destroy();
    });

    effect(() => {
      const targetId = this.initialQuestionId();
      const questions = this.module().questions;
      const isOpen = this.open();
      if (!targetId || !questions || !isOpen) return;
      const target = questions.find((q) => q.id === targetId);
      if (target) {
        untracked(() => {
          this.selectedQuestion.set(target);
          this.isQuestionEditorOpen.set(true);
        });
      }
    });
  }

  protected saveVideo(): void {
    const moduleId = this.module().id;
    if (!moduleId) return;
    this.savingVideo.set(true);
    this.tests.updateModule(moduleId, { explanation_video_url: this.moduleVideoUrl() || null }).subscribe({
      next: () => {
        this.savingVideo.set(false);
        this.changed.emit();
        this.toast.toast({ title: 'Module video URL saved' });
      },
      error: () => {
        this.savingVideo.set(false);
        this.toast.toast({ title: 'Failed to save', variant: 'destructive' });
      },
    });
  }

  protected dropQuestion(event: CdkDragDrop<unknown>): void {
    if (event.previousIndex === event.currentIndex) return;
    const reordered = [...this.localQuestions()];
    moveItemInArray(reordered, event.previousIndex, event.currentIndex);
    this.localQuestions.set(reordered);
    reordered.forEach((question, i) => {
      if (question.id) {
        this.tests
          .updateQuestion(question.id, { question_number: i + 1 })
          .subscribe({ error: (error) => console.error(error) });
      }
    });
    this.changed.emit();
    this.toast.toast({ title: 'Order saved' });
  }

  protected addQuestion(): void {
    this.selectedQuestion.set(undefined);
    this.isQuestionEditorOpen.set(true);
  }

  protected editQuestion(question: Question): void {
    this.selectedQuestion.set(question);
    this.isQuestionEditorOpen.set(true);
  }

  protected askDelete(questionId: number): void {
    this.questionToDelete.set(questionId);
    this.isDeleteDialogOpen.set(true);
  }

  protected confirmDelete(): void {
    const id = this.questionToDelete();
    if (!id) return;
    this.deleting.set(true);
    this.tests.deleteQuestion(id).subscribe({
      next: () => {
        this.deleting.set(false);
        this.toast.toast({
          title: 'Question deleted',
          description: 'The question has been removed from the module.',
        });
        this.changed.emit();
        this.isDeleteDialogOpen.set(false);
        this.questionToDelete.set(null);
      },
      error: (error) => {
        console.error(error);
        this.deleting.set(false);
        this.toast.toast({
          title: 'Error',
          description: 'Failed to delete question.',
          variant: 'destructive',
        });
      },
    });
  }

  protected async handleSaveQuestion(data: ExtendedQuestion): Promise<void> {
    try {
      let passageId: number | undefined = undefined;

      // A passage is its own row: create it first, then hang the question off its id. A
      // question that already has one rewrites it in place - creating a fresh row on every save
      // forked a new passage each time and left the old ones orphaned.
      //
      // Unless another question in this module hangs off the same row. Imports share one row
      // between questions whose passages merely start alike, so rewriting it would change the
      // neighbour's passage too, and no save could ever separate them again. Such a passage is
      // left alone when unchanged and forked when edited.
      const content = data.passage?.content;
      if (content && content.trim() !== '' && content !== '<p><br></p>') {
        const fields = {
          title: data.passage?.title,
          content,
          source: data.passage?.source,
          author: data.passage?.author,
        };
        const current = this.selectedQuestion();
        const existingPassageId = current?.passage_id;
        const shared =
          existingPassageId != null &&
          (this.module().questions ?? []).some(
            (q) => q.id !== current?.id && q.passage_id === existingPassageId,
          );
        const stored = current?.passage;
        const unchanged =
          !!stored &&
          stored.content === fields.content &&
          (stored.title || null) === (fields.title || null) &&
          (stored.source || null) === (fields.source || null) &&
          (stored.author || null) === (fields.author || null);
        if (existingPassageId && shared && unchanged) {
          passageId = existingPassageId;
        } else {
          const passage = await firstValueFrom(
            existingPassageId && !shared
              ? this.tests.updatePassage(existingPassageId, fields)
              : this.tests.createPassage(fields),
          );
          passageId = passage.id;
        }
      }

      const payload = { ...data, passage_id: passageId } as Record<string, unknown>;
      delete payload['passage'];

      const existingId = this.selectedQuestion()?.id;
      if (existingId) {
        this.updateQuestion(existingId, payload as Partial<Question>);
      } else {
        const maxNumber = (this.module().questions ?? []).reduce(
          (max, q) => Math.max(max, q.question_number),
          0,
        );
        if (payload['question_number'] == null) payload['question_number'] = maxNumber + 1;
        this.createQuestion(payload as Partial<Question>);
      }
    } catch (error) {
      console.error('Failed to save question with passage:', error);
      this.toast.toast({
        title: 'Error',
        description: 'Failed to save question.',
        variant: 'destructive',
      });
    }
  }

  private createQuestion(payload: Partial<Question>): void {
    const moduleId = this.module().id;
    if (!moduleId) {
      this.toast.toast({
        title: 'Error',
        description: 'Failed to create question.',
        variant: 'destructive',
      });
      return;
    }
    this.tests.createQuestion(moduleId, payload).subscribe({
      next: () => {
        this.toast.toast({
          title: 'Question created',
          description: 'The question has been successfully added to the module.',
        });
        this.changed.emit();
        this.isQuestionEditorOpen.set(false);
      },
      error: (error) => {
        console.error(error);
        this.toast.toast({
          title: 'Error',
          description: 'Failed to create question.',
          variant: 'destructive',
        });
      },
    });
  }

  private updateQuestion(id: number, payload: Partial<Question>): void {
    this.tests.updateQuestion(id, payload).subscribe({
      next: () => {
        this.toast.toast({
          title: 'Question updated',
          description: 'The question has been successfully updated.',
        });
        this.changed.emit();
        this.isQuestionEditorOpen.set(false);
      },
      error: (error) => {
        console.error(error);
        this.toast.toast({
          title: 'Error',
          description: 'Failed to update question.',
          variant: 'destructive',
        });
      },
    });
  }
}

import { Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  HelpCircle,
  Layers,
  Loader2,
  type IconNode,
} from 'lucide';
import { cn } from '@lib/utils';
import { Badge, Button, Icon, Progress } from '@ui';
import {
  validateQuestion,
  type ModuleWithQuestions,
  type ParsedQuestion,
  type TestMode,
} from './test-creation.types';

/**
 * Port of frontend/src/components/features/admin/TestCreation/SubmitStep.tsx.
 *
 * Last step: the summary, the per-module breakdown and the Create button, plus the success
 * screen once the test exists. framer-motion's fade/spring entrance is dropped; the two
 * "View" links become routerLinks so they navigate inside the app instead of reloading it.
 */

/** One label/value pair in the Test Information grid. */
@Component({
  selector: 'app-create-test-info-item',
  imports: [Icon],
  host: { class: 'space-y-1 block' },
  template: `
    <span class="text-xs text-muted-foreground">{{ label() }}</span>
    <div class="flex items-center gap-2">
      @if (icon(); as node) {
        <svg [appIcon]="node" class="w-4 h-4 text-muted-foreground"></svg>
      }
      <span class="font-medium">{{ value() }}</span>
    </div>
  `,
})
export class CreateTestInfoItem {
  readonly label = input.required<string>();
  readonly value = input.required<string>();
  readonly icon = input<IconNode | undefined>(undefined);
}

/** One of the two issue counters under the validation progress bar. */
@Component({
  selector: 'app-create-test-validation-item',
  imports: [Badge],
  host: { '[class]': 'classes()' },
  template: `
    <span class="text-sm font-medium">{{ label() }}</span>
    <span appBadge [variant]="badgeVariant()" [class]="badgeClass()">{{ count() }}</span>
  `,
})
export class CreateTestValidationItem {
  readonly label = input.required<string>();
  readonly count = input.required<number>();
  readonly type = input.required<'error' | 'warning'>();

  private readonly hasIssue = computed(() => this.count() > 0);
  private readonly isError = computed(() => this.type() === 'error');

  protected readonly classes = computed(() =>
    cn(
      'p-3 rounded-lg flex items-center justify-between',
      this.hasIssue()
        ? this.isError()
          ? 'bg-red-50 text-red-700'
          : 'bg-amber-50 text-amber-700'
        : 'bg-green-50 text-green-700',
    ),
  );

  protected readonly badgeVariant = computed<'default' | 'destructive' | 'outline'>(() =>
    this.hasIssue() ? (this.isError() ? 'destructive' : 'outline') : 'default',
  );

  protected readonly badgeClass = computed(() => (this.hasIssue() ? '' : 'bg-green-600'));
}

@Component({
  selector: 'app-create-test-submit-step',
  imports: [
    Badge,
    Button,
    CreateTestInfoItem,
    CreateTestValidationItem,
    Icon,
    Progress,
    RouterLink,
  ],
  host: { class: 'h-full flex flex-col' },
  template: `
    @if (createdTestId(); as testId) {
      <!-- Success state -->
      <div class="h-full flex flex-col items-center justify-center p-8">
        <div class="text-center space-y-6 max-w-md">
          <div class="w-20 h-20 rounded-full bg-green-100 flex items-center justify-center mx-auto">
            <svg [appIcon]="CheckCircle2" class="w-10 h-10 text-green-600"></svg>
          </div>

          <h1 class="text-3xl font-bold">Test Created Successfully!</h1>
          <p class="text-muted-foreground">
            Your test "{{ testTitle() }}" has been created with {{ questions().length }} questions
            across {{ modulesWithQuestions().length }} modules.
          </p>

          <div class="flex gap-3 justify-center pt-4">
            <a appButton variant="outline" routerLink="/admin/tests">
              <svg [appIcon]="FileText" class="w-4 h-4 mr-2"></svg>
              View All Tests
            </a>
            <a appButton [routerLink]="['/admin/tests', testId]">
              View Test
              <svg [appIcon]="ExternalLink" class="w-4 h-4 ml-2"></svg>
            </a>
          </div>
        </div>
      </div>
    } @else {
      <!-- Header -->
      <div class="px-6 py-4 border-b bg-card shrink-0">
        <div class="flex items-center justify-between">
          <div>
            <h1 class="text-2xl font-bold tracking-tight">Review &amp; Submit</h1>
            <p class="text-sm text-muted-foreground mt-1">
              Review your test configuration before creating
            </p>
          </div>
          <div class="flex items-center gap-3">
            <span appBadge [variant]="canSubmit() ? 'default' : 'destructive'" class="px-3 py-1">
              @if (canSubmit()) {
                Ready to Submit
              } @else {
                Issues Found
              }
            </span>
          </div>
        </div>
      </div>

      <!-- Main content -->
      <div class="flex-1 overflow-auto p-6">
        <div class="max-w-4xl mx-auto space-y-6">
          <!-- Test Info Card -->
          <div class="bg-card border rounded-xl p-6">
            <h2 class="text-lg font-semibold mb-4">Test Information</h2>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
              <app-create-test-info-item label="Title" [value]="testTitle()" />
              <app-create-test-info-item label="Type" [value]="modeLabel()" />
              <app-create-test-info-item
                label="Total Questions"
                [value]="questions().length.toString()"
              />
              <app-create-test-info-item
                label="Total Time"
                [value]="totalTime() + ' minutes'"
                [icon]="Clock"
              />
            </div>
            @if (testDescription()) {
              <div class="mt-4 pt-4 border-t">
                <span class="text-sm text-muted-foreground">Description:</span>
                <p class="mt-1 text-sm">{{ testDescription() }}</p>
              </div>
            }
          </div>

          <!-- Module Breakdown -->
          <div class="bg-card border rounded-xl p-6">
            <h2 class="text-lg font-semibold mb-4">Module Breakdown</h2>
            <div class="space-y-3">
              @for (row of moduleRows(); track row.module.definition.id) {
                <div [class]="row.cardClass">
                  <div class="flex items-center gap-4">
                    <div [class]="row.tileClass">
                      <svg [appIcon]="Layers" [class]="row.iconClass"></svg>
                    </div>
                    <div>
                      <h3 [class]="row.titleClass">{{ row.module.definition.label }}</h3>
                      <p class="text-sm text-muted-foreground">
                        {{ row.module.questions.length }} questions •
                        {{ row.module.definition.timeLimit }} min
                      </p>
                    </div>
                  </div>
                  <div class="flex items-center gap-2">
                    @if (row.needsAnswer > 0) {
                      <span appBadge variant="destructive" class="gap-1">
                        <svg [appIcon]="HelpCircle" class="w-3 h-3"></svg>
                        {{ row.needsAnswer }} missing
                      </span>
                    }
                    @if (row.needsAnswer === 0) {
                      <svg [appIcon]="Check" class="w-5 h-5 text-green-600"></svg>
                    }
                  </div>
                </div>
              }
            </div>
          </div>

          <!-- Validation Summary -->
          <div class="bg-card border rounded-xl p-6">
            <h2 class="text-lg font-semibold mb-4">Validation Summary</h2>

            <div class="space-y-4">
              <!-- Progress bar -->
              <div>
                <div class="flex justify-between text-sm mb-2">
                  <span class="text-muted-foreground">Questions validated</span>
                  <span class="font-medium">
                    {{ stats().valid }}/{{ questions().length }} ({{ validPercentage() }}%)
                  </span>
                </div>
                <app-progress [value]="validPercentage()" class="h-2" />
              </div>

              <!-- Issue breakdown -->
              <div class="grid grid-cols-2 gap-4 pt-2">
                <app-create-test-validation-item
                  label="Missing Answers"
                  [count]="stats().needsAnswer"
                  type="error"
                />
                <app-create-test-validation-item
                  label="May Need Images"
                  [count]="stats().needsImage"
                  type="warning"
                />
              </div>

              <!-- Warning messages -->
              @if (stats().needsAnswer > 0) {
                <div
                  class="bg-red-50 text-red-700 border border-red-200 rounded-lg p-4 flex items-start gap-3"
                >
                  <svg [appIcon]="AlertCircle" class="w-5 h-5 shrink-0 mt-0.5"></svg>
                  <div>
                    <p class="font-medium">Cannot submit</p>
                    <p class="text-sm opacity-90">
                      {{ stats().needsAnswer }} questions are missing correct answers. Please go
                      back and add answers to all questions.
                    </p>
                  </div>
                </div>
              }

              @if (stats().needsImage > 0 && stats().needsAnswer === 0) {
                <div
                  class="bg-amber-50 text-amber-700 border border-amber-200 rounded-lg p-4 flex items-start gap-3"
                >
                  <svg [appIcon]="AlertCircle" class="w-5 h-5 shrink-0 mt-0.5"></svg>
                  <div>
                    <p class="font-medium">Optional: Some questions may need images</p>
                    <p class="text-sm opacity-90">
                      {{ stats().needsImage }} questions reference graphs or figures but don't have
                      images attached. You can still submit.
                    </p>
                  </div>
                </div>
              }
            </div>
          </div>

          <!-- Error message -->
          @if (submitError(); as error) {
            <div
              class="bg-red-50 text-red-700 border border-red-200 rounded-lg p-4 flex items-start gap-3"
            >
              <svg [appIcon]="AlertCircle" class="w-5 h-5 shrink-0 mt-0.5"></svg>
              <div>
                <p class="font-medium">Submission Failed</p>
                <p class="text-sm opacity-90">{{ error }}</p>
              </div>
            </div>
          }
        </div>
      </div>

      <!-- Footer navigation -->
      <div class="px-6 py-4 border-t bg-card shrink-0 flex justify-between">
        <button
          appButton
          variant="outline"
          size="lg"
          class="gap-2"
          [disabled]="isSubmitting()"
          (click)="prev.emit()"
        >
          <svg [appIcon]="ArrowLeft" class="w-5 h-5"></svg>
          Back to Review
        </button>

        <button
          appButton
          size="lg"
          class="gap-2 px-8 min-w-[180px]"
          [disabled]="!canSubmit() || isSubmitting()"
          (click)="submit.emit()"
        >
          @if (isSubmitting()) {
            <svg [appIcon]="Loader2" class="w-5 h-5 animate-spin"></svg>
            Creating Test...
          } @else {
            <svg [appIcon]="Check" class="w-5 h-5"></svg>
            Create Test
          }
        </button>
      </div>
    }
  `,
})
export class CreateTestSubmitStep {
  readonly testTitle = input.required<string>();
  readonly testDescription = input.required<string>();
  readonly testMode = input.required<TestMode>();
  readonly questions = input.required<ParsedQuestion[]>();
  readonly modulesWithQuestions = input.required<ModuleWithQuestions[]>();
  readonly isSubmitting = input.required<boolean>();
  readonly submitError = input.required<string | null>();
  readonly createdTestId = input<number | undefined>(undefined);

  readonly submit = output<void>();
  readonly prev = output<void>();

  protected readonly AlertCircle = AlertCircle;
  protected readonly ArrowLeft = ArrowLeft;
  protected readonly Check = Check;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Clock = Clock;
  protected readonly ExternalLink = ExternalLink;
  protected readonly FileText = FileText;
  protected readonly HelpCircle = HelpCircle;
  protected readonly Layers = Layers;
  protected readonly Loader2 = Loader2;

  protected readonly stats = computed(() => {
    const acc = { valid: 0, needsAnswer: 0, needsImage: 0 };
    for (const q of this.questions()) {
      const validation = validateQuestion(q);
      if (validation.valid) acc.valid++;
      if (validation.issues.includes('Missing correct answer')) acc.needsAnswer++;
      if (validation.issues.includes('May need an image')) acc.needsImage++;
    }
    return acc;
  });

  protected readonly validPercentage = computed(() =>
    Math.round((this.stats().valid / this.questions().length) * 100),
  );

  protected readonly canSubmit = computed(
    () => this.stats().needsAnswer === 0 && this.questions().length > 0,
  );

  protected readonly totalTime = computed(() =>
    this.modulesWithQuestions().reduce((acc, m) => acc + m.definition.timeLimit, 0),
  );

  protected readonly modeLabel = computed(() =>
    this.testMode() === 'linear' ? 'Linear Test' : 'Adaptive Test',
  );

  protected readonly moduleRows = computed(() =>
    this.modulesWithQuestions().map((module) => {
      // The looser count again: a blank string still reads as an answer here, as in React.
      const needsAnswer = module.questions.filter(
        (q) =>
          !q.correct_answer ||
          q.correct_answer.length === 0 ||
          q.correct_answer[0]?.includes('NEED_ANSWER'),
      ).length;
      return {
        module,
        needsAnswer,
        cardClass: cn(
          'flex items-center justify-between p-4 rounded-xl border',
          module.definition.bgColor,
          module.definition.borderColor,
        ),
        // React derived the tile shade from the text colour at runtime, e.g.
        // `text-blue-600` → `bg-blue-100`. Tailwind cannot see a class built that way, so the
        // tile is only tinted where that exact class happens to be written somewhere else in
        // the app — Math M2's `bg-teal-100` never is. Kept as-is: this is what the page looks
        // like today, and inventing the missing shade would be a visual change, not a port.
        tileClass: cn(
          'w-10 h-10 rounded-lg flex items-center justify-center',
          module.definition.color.replace('text-', 'bg-').replace('600', '100'),
        ),
        iconClass: cn('w-5 h-5', module.definition.color),
        titleClass: cn('font-semibold', module.definition.color),
      };
    }),
  );
}

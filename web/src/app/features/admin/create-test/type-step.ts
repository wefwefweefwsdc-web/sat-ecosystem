import { Component, input, output } from '@angular/core';
import { ArrowRight, Check, GitBranch, Layers, type IconNode } from 'lucide';
import { cn } from '@lib/utils';
import { Button, Icon, Input, Label, Textarea } from '@ui';
import type { TestMode } from './test-creation.types';

/**
 * Port of frontend/src/components/features/admin/TestCreation/TestTypeStep.tsx.
 *
 * First step of the wizard: pick Linear or Adaptive and fill in the title/description.
 * framer-motion's per-card hover/tap scale is dropped — the cards already animate their
 * border and background through `transition-all`.
 */

interface TestModeOption {
  mode: TestMode;
  icon: IconNode;
  title: string;
  description: string;
  features: string[];
  recommended: boolean;
}

const TEST_MODE_OPTIONS: TestModeOption[] = [
  {
    mode: 'linear',
    icon: Layers,
    title: 'Linear Test',
    description: 'Standard practice test with fixed difficulty',
    features: [
      '4 modules (RW M1, RW M2, Math M1, Math M2)',
      'Fixed question order for all students',
      'Same difficulty for everyone',
      'Ideal for practice and review',
    ],
    recommended: true,
  },
  {
    mode: 'adaptive',
    icon: GitBranch,
    title: 'Adaptive Test',
    description: 'College Board style with difficulty branching',
    features: [
      '8 modules (3 difficulty variants for M2)',
      'Module 2 difficulty based on M1 performance',
      'More complex to set up',
      'Authentic SAT experience',
    ],
    recommended: false,
  },
];

@Component({
  selector: 'app-create-test-type-step',
  imports: [Button, Icon, Input, Label, Textarea],
  host: { class: 'h-full flex flex-col items-center justify-center p-8' },
  template: `
    <div class="w-full max-w-4xl space-y-8">
      <!-- Header -->
      <div class="text-center space-y-2">
        <h1 class="text-3xl font-bold tracking-tight">Create New Test</h1>
        <p class="text-muted-foreground">Choose the test type and enter basic information</p>
      </div>

      <!-- Test Mode Selection -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        @for (option of options; track option.mode) {
          <button
            type="button"
            [class]="cardClass(option)"
            (click)="testModeChange.emit(option.mode)"
          >
            <!-- Recommended badge -->
            @if (option.recommended) {
              <span
                class="absolute top-3 right-3 text-xs font-medium px-2 py-0.5 rounded-full bg-primary/10 text-primary"
              >
                Recommended
              </span>
            }

            <!-- Selection indicator -->
            <div [class]="radioClass(option)">
              @if (testMode() === option.mode) {
                <svg [appIcon]="Check" class="w-3 h-3"></svg>
              }
            </div>

            <div class="pt-4 space-y-4">
              <!-- Icon and title -->
              <div class="flex items-center gap-3">
                <div [class]="iconTileClass(option)">
                  <svg [appIcon]="option.icon" class="w-6 h-6"></svg>
                </div>
                <div>
                  <h3 class="text-lg font-semibold">{{ option.title }}</h3>
                  <p class="text-sm text-muted-foreground">{{ option.description }}</p>
                </div>
              </div>

              <!-- Features -->
              <ul class="space-y-2">
                @for (feature of option.features; track feature) {
                  <li class="flex items-start gap-2 text-sm text-muted-foreground">
                    <span [class]="bulletClass(option)"></span>
                    {{ feature }}
                  </li>
                }
              </ul>
            </div>
          </button>
        }
      </div>

      <!-- Test Metadata -->
      <div class="space-y-4 bg-card rounded-xl p-6 border">
        <h2 class="text-lg font-semibold">Test Information</h2>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="space-y-2">
            <label appLabel for="title">Test Title</label>
            <input
              appInput
              id="title"
              placeholder="e.g., SAT Practice Test #1"
              [value]="testTitle()"
              (input)="titleChange.emit($any($event.target).value)"
            />
          </div>

          <div class="space-y-2 md:col-span-2">
            <label appLabel for="description">Description (optional)</label>
            <textarea
              appTextarea
              id="description"
              placeholder="Add notes about this test..."
              rows="3"
              [value]="testDescription()"
              (input)="descriptionChange.emit($any($event.target).value)"
            ></textarea>
          </div>
        </div>
      </div>

      <!-- Continue Button -->
      <div class="flex justify-center">
        <button
          appButton
          size="lg"
          class="px-12 h-14 text-lg gap-2"
          [disabled]="!testTitle().trim()"
          (click)="next.emit()"
        >
          Continue to Upload
          <svg [appIcon]="ArrowRight" class="w-5 h-5"></svg>
        </button>
      </div>
    </div>
  `,
})
export class CreateTestTypeStep {
  readonly testMode = input.required<TestMode>();
  readonly testTitle = input.required<string>();
  readonly testDescription = input.required<string>();

  readonly testModeChange = output<TestMode>();
  readonly titleChange = output<string>();
  readonly descriptionChange = output<string>();
  readonly next = output<void>();

  protected readonly ArrowRight = ArrowRight;
  protected readonly Check = Check;
  protected readonly options = TEST_MODE_OPTIONS;

  protected cardClass(option: TestModeOption): string {
    return cn(
      'relative p-6 rounded-2xl border-2 text-left transition-all',
      this.testMode() === option.mode
        ? 'border-primary bg-primary/5 shadow-lg shadow-primary/10'
        : 'border-border hover:border-primary/50 hover:bg-muted/50',
    );
  }

  protected radioClass(option: TestModeOption): string {
    return cn(
      'absolute top-3 left-3 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-all',
      this.testMode() === option.mode
        ? 'border-primary bg-primary text-primary-foreground'
        : 'border-muted-foreground/30',
    );
  }

  protected iconTileClass(option: TestModeOption): string {
    return cn(
      'w-12 h-12 rounded-xl flex items-center justify-center transition-colors',
      this.testMode() === option.mode
        ? 'bg-primary text-primary-foreground'
        : 'bg-muted text-muted-foreground',
    );
  }

  protected bulletClass(option: TestModeOption): string {
    return cn(
      'w-1.5 h-1.5 rounded-full mt-1.5 shrink-0',
      this.testMode() === option.mode ? 'bg-primary' : 'bg-muted-foreground/50',
    );
  }
}

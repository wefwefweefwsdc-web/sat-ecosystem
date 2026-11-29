import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  FlaskConical,
  Trash2,
  Upload,
} from 'lucide';
import { Badge, Button, Icon, Textarea, ToastService } from '@ui';
import {
  VocabularyService,
  type BookImport,
  type VocabularyBook,
  type WordImport,
} from '@core/vocabulary';
import { dealAcrossUnits, readsAtoZ } from './vocabulary-mix';

/**
 * Port of frontend/src/pages/admin/VocabularyImportPage.tsx — `/admin/vocabulary`.
 *
 * The two React Query mutations become plain subscriptions; the `invalidateQueries` after each
 * one becomes a re-fetch of the book list, which is what invalidation did here anyway.
 */

const SAMPLE_DATA: BookImport = {
  title: 'SAT Essential Vocabulary',
  description:
    'High-frequency words that appear on the SAT Reading & Writing section, organized by skill area.',
  cover_color: '#4F46E5',
  sets: [
    {
      title: 'Unit 1: Words in Context',
      words: [
        {
          word: 'Aberrant',
          definition: 'Departing from an accepted standard; unusual or unexpected',
          example_sentence: 'The scientist noted aberrant results and repeated the experiment.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Acrimonious',
          definition: 'Angry and bitter, especially in speech or manner',
          example_sentence: 'The acrimonious debate left both sides feeling resentful.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Ambiguous',
          definition: 'Open to more than one interpretation; not having one obvious meaning',
          example_sentence: "The poem's ambiguous ending sparked debate among readers.",
          part_of_speech: 'adjective',
        },
        {
          word: 'Ameliorate',
          definition: 'To make something bad or unsatisfactory better',
          example_sentence: 'The new policy was designed to ameliorate the housing crisis.',
          part_of_speech: 'verb',
        },
        {
          word: 'Anachronism',
          definition: 'Something belonging to a period other than that in which it exists',
          example_sentence: 'A knight using a cell phone would be an anachronism.',
          part_of_speech: 'noun',
        },
        {
          word: 'Anecdotal',
          definition: 'Based on personal accounts rather than facts or research',
          example_sentence: 'The evidence was merely anecdotal and lacked scientific backing.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Anomaly',
          definition: 'Something that deviates from what is standard, normal, or expected',
          example_sentence: 'The warm winter was an anomaly for the usually frigid region.',
          part_of_speech: 'noun',
        },
        {
          word: 'Arduous',
          definition: 'Involving or requiring strenuous effort; difficult and tiring',
          example_sentence: 'The arduous climb to the summit took eight hours.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Articulate',
          definition: 'Having or showing the ability to speak fluently and coherently',
          example_sentence: 'She gave an articulate presentation on climate policy.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Astute',
          definition: 'Having an ability to accurately assess situations; shrewd',
          example_sentence: 'The astute investor predicted the market downturn.',
          part_of_speech: 'adjective',
        },
      ],
    },
    {
      title: 'Unit 2: Rhetorical Skills',
      words: [
        {
          word: 'Assertion',
          definition: 'A confident and forceful statement of fact or belief',
          example_sentence: 'Her assertion that the data was flawed proved correct.',
          part_of_speech: 'noun',
        },
        {
          word: 'Circumspect',
          definition: 'Wary and unwilling to take risks; careful about all circumstances',
          example_sentence: 'The circumspect diplomat chose words carefully before responding.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Cogent',
          definition: 'Clear, logical, and convincing',
          example_sentence: 'She presented a cogent argument for reforming the tax code.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Corroborate',
          definition: 'To confirm or give support to a statement or theory',
          example_sentence: "The witness testimony corroborated the detective's theory.",
          part_of_speech: 'verb',
        },
        {
          word: 'Didactic',
          definition:
            'Intended to teach, particularly in having moral instruction as an ulterior motive',
          example_sentence:
            'The story was deliberately didactic, teaching children about honesty.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Disseminate',
          definition: 'To spread or disperse something, especially information, widely',
          example_sentence: 'Social media helped disseminate the news rapidly.',
          part_of_speech: 'verb',
        },
        {
          word: 'Eloquent',
          definition: 'Fluent or persuasive in speaking or writing',
          example_sentence: 'The senator delivered an eloquent speech on immigration reform.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Empirical',
          definition: 'Based on, concerned with, or verifiable by observation or experience',
          example_sentence:
            'The scientists sought empirical evidence to support their hypothesis.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Explicit',
          definition: 'Stated clearly and in detail, leaving no room for confusion',
          example_sentence: 'The instructions were explicit, leaving nothing to interpretation.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Extrapolate',
          definition:
            'To extend the application of a method or conclusion to an unknown situation',
          example_sentence: 'From the current trend, we can extrapolate future population growth.',
          part_of_speech: 'verb',
        },
      ],
    },
    {
      title: 'Unit 3: Critical Reasoning',
      words: [
        {
          word: 'Fallacious',
          definition: 'Based on a mistaken belief; containing a fallacy',
          example_sentence: 'The fallacious argument ignored key evidence.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Heuristic',
          definition:
            'Enabling a person to discover or learn something for themselves; a problem-solving approach',
          example_sentence: 'Teachers use heuristic methods to encourage independent thinking.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Hypothesis',
          definition:
            'A supposition or proposed explanation made as a starting point for investigation',
          example_sentence: 'The hypothesis was tested through a series of controlled experiments.',
          part_of_speech: 'noun',
        },
        {
          word: 'Inference',
          definition: 'A conclusion reached on the basis of evidence and reasoning',
          example_sentence:
            'From the data, we can make the inference that temperatures are rising.',
          part_of_speech: 'noun',
        },
        {
          word: 'Innate',
          definition: 'Inborn; natural; existing from birth',
          example_sentence: 'Some researchers argue that language ability is innate.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Meticulous',
          definition: 'Showing great attention to detail or being very careful and precise',
          example_sentence: 'The meticulous editor caught every typo in the manuscript.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Nuanced',
          definition: 'Characterized by subtle distinctions or variations',
          example_sentence: "The author's nuanced portrayal avoided stereotypes.",
          part_of_speech: 'adjective',
        },
        {
          word: 'Objective',
          definition: 'Not influenced by personal feelings or opinions; impartial',
          example_sentence: 'A good journalist strives to provide an objective account.',
          part_of_speech: 'adjective',
        },
        {
          word: 'Paradox',
          definition:
            'A seemingly absurd or contradictory statement that when investigated may be true',
          example_sentence:
            "It's a paradox that standing still in a running river means moving backward.",
          part_of_speech: 'noun',
        },
        {
          word: 'Pragmatic',
          definition:
            'Dealing with things sensibly and realistically based on practical considerations',
          example_sentence:
            'The pragmatic approach focused on what was achievable within budget.',
          part_of_speech: 'adjective',
        },
      ],
    },
  ],
};

const UNIT_SIZE = 25;

/**
 * Whatever shape the pasted JSON has, the words are re-chunked into units of 25. An A-Z list
 * is dealt across the units first, so Unit 1 is not all A words.
 */
function chunkIntoUnits(parsed: BookImport): { book: BookImport; mixed: boolean } {
  const listed: WordImport[] = parsed.sets.flatMap((s) => s.words);
  const mixed = readsAtoZ(listed, UNIT_SIZE);
  const allWords = mixed ? dealAcrossUnits(listed, UNIT_SIZE) : listed;
  const sets: { title: string; words: WordImport[] }[] = [];
  for (let i = 0; i < allWords.length; i += UNIT_SIZE) {
    sets.push({ title: `Unit ${sets.length + 1}`, words: allWords.slice(i, i + UNIT_SIZE) });
  }
  return {
    book: {
      title: parsed.title,
      description: parsed.description,
      cover_color: parsed.cover_color,
      sets,
    },
    mixed,
  };
}

function parseJson(text: string): {
  data: BookImport | null;
  mixed: boolean;
  error: string | null;
} {
  try {
    const parsed = JSON.parse(text) as BookImport;
    if (!parsed.title || !Array.isArray(parsed.sets)) {
      return { data: null, mixed: false, error: 'JSON must have a "title" and "sets" array.' };
    }
    const { book, mixed } = chunkIntoUnits(parsed);
    return { data: book, mixed, error: null };
  } catch {
    return {
      data: null,
      mixed: false,
      error: 'Invalid JSON — check for missing commas or brackets.',
    };
  }
}

interface HowToStep {
  step: string;
  label: string;
  desc: string;
}

@Component({
  selector: 'app-admin-vocabulary-import-page',
  imports: [Badge, Button, Icon, Textarea],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-4xl space-y-8 p-6">
      <!-- Header -->
      <div class="flex items-start gap-4">
        <div class="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-brand-100">
          <svg [appIcon]="BookOpen" class="h-6 w-6 text-brand-600"></svg>
        </div>
        <div>
          <div class="flex items-center gap-2">
            <h1 class="text-2xl font-bold">English Vocabulary</h1>
            <span appBadge class="border-brand-100 bg-brand-100 text-brand-800 hover:bg-brand-100">
              Reading &amp; Writing
            </span>
          </div>
          <p class="mt-1 text-sm text-muted-foreground">
            Import word lists for the SAT English section. Words are automatically split into units
            of 25, and an A–Z list is mixed so each unit covers the whole alphabet. Students study
            via flashcards then take a multiple-choice quiz.
          </p>
        </div>
      </div>

      <!-- How it works -->
      <div class="grid grid-cols-3 gap-3">
        @for (s of steps; track s.step) {
          <div class="flex items-start gap-3 rounded-xl border bg-card p-4">
            <span
              class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-800 text-xs font-bold text-white"
            >
              {{ s.step }}
            </span>
            <div>
              <p class="text-sm font-semibold">{{ s.label }}</p>
              <p class="mt-0.5 text-xs text-muted-foreground">{{ s.desc }}</p>
            </div>
          </div>
        }
      </div>

      <!-- Import form -->
      <div class="overflow-hidden rounded-xl border bg-card">
        <div class="flex items-center justify-between border-b bg-muted/30 px-6 py-4">
          <div class="flex items-center gap-2">
            <svg [appIcon]="FileText" class="h-4 w-4 text-muted-foreground"></svg>
            <h2 class="text-sm font-semibold">Import from JSON</h2>
          </div>
          <button appButton variant="outline" size="sm" (click)="loadSample()">
            <svg [appIcon]="FlaskConical" class="mr-1.5 h-3.5 w-3.5"></svg>
            Load Sample
          </button>
        </div>

        <div class="space-y-4 p-6">
          <!-- Schema hint -->
          <div
            class="rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-muted-foreground"
          >
            <span class="font-semibold text-brand-600">{{ schemaBrace }}</span>
            {{ schemaLine1 }}<br />
            {{ schemaLine2 }}<br />
            {{ schemaLine3 }}
            <br />{{ schemaLine4 }}
            <br />{{ schemaLine5 }}
          </div>

          <textarea
            appTextarea
            [placeholder]="textareaPlaceholder"
            class="h-52 resize-none font-mono text-xs"
            [value]="jsonText()"
            (input)="onTextChange($any($event.target).value)"
          ></textarea>

          @if (parseError(); as err) {
            <div
              class="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              <svg [appIcon]="AlertCircle" class="h-4 w-4 shrink-0"></svg>
              {{ err }}
            </div>
          }

          <!-- Preview result -->
          @if (preview(); as p) {
            <div class="space-y-3 rounded-lg border border-green-200 bg-green-50 p-4">
              <div class="flex items-center gap-2">
                <svg [appIcon]="CheckCircle2" class="h-4 w-4 text-green-600"></svg>
                <p class="text-sm font-semibold text-green-800">Ready to import</p>
                <span appBadge variant="secondary" class="ml-auto">{{ p.sets.length }} units</span>
                <span appBadge variant="outline">{{ totalWords() }} words total</span>
              </div>
              @if (p.description) {
                <p class="text-xs text-muted-foreground">{{ p.description }}</p>
              }
              @if (mixed()) {
                <p class="text-xs text-green-800">
                  The list is in A–Z order, so its words are mixed across the units: each unit
                  gets words from the whole alphabet instead of one letter.
                </p>
              }
              <div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                @for (s of p.sets; track $index) {
                  <div
                    class="flex items-center justify-between gap-2 rounded-md border bg-white px-2.5 py-1.5 text-xs"
                  >
                    <span class="font-medium">{{ s.title }}</span>
                    <span class="shrink-0 text-muted-foreground">{{ s.words.length }}w</span>
                  </div>
                }
              </div>
            </div>
          }

          <div class="flex gap-2 pt-1">
            <button appButton variant="outline" (click)="parse()" [disabled]="!jsonText().trim()">
              Parse &amp; Preview
            </button>
            <button
              appButton
              class="bg-brand-800 hover:bg-brand-900"
              (click)="runImport()"
              [disabled]="!preview() || importing()"
            >
              <svg [appIcon]="Upload" class="mr-2 h-4 w-4"></svg>
              {{ importing() ? 'Importing…' : 'Import Book' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Existing books -->
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h2 class="text-lg font-semibold">Imported Books</h2>
          @if (books().length) {
            <span class="text-sm text-muted-foreground">
              {{ books().length }} book{{ books().length > 1 ? 's' : '' }}
            </span>
          }
        </div>

        @if (loading()) {
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            @for (i of skeletons; track i) {
              <div class="h-28 animate-pulse rounded-xl border bg-card p-5"></div>
            }
          </div>
        } @else if (!books().length) {
          <div
            class="flex flex-col items-center gap-2 rounded-xl border border-dashed p-10 text-center text-muted-foreground"
          >
            <svg [appIcon]="BookOpen" class="h-8 w-8 opacity-30"></svg>
            <p class="text-sm font-medium">No books imported yet</p>
            <p class="text-xs">Import one above to get started.</p>
          </div>
        } @else {
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            @for (book of books(); track book.id) {
              <div
                class="space-y-3 rounded-xl border bg-card p-5 transition-shadow hover:shadow-md"
              >
                <div class="flex items-start gap-3">
                  <div
                    class="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg shadow-sm"
                    [style.backgroundColor]="book.cover_color"
                  >
                    <svg [appIcon]="BookOpen" class="h-5 w-5 text-white"></svg>
                  </div>
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-semibold">{{ book.title }}</p>
                    @if (book.description) {
                      <p class="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {{ book.description }}
                      </p>
                    }
                  </div>
                </div>
                <div class="flex items-center gap-2 border-t pt-1">
                  <span appBadge variant="secondary" class="text-xs">
                    {{ book.set_count }} units
                  </span>
                  <span
                    appBadge
                    [variant]="book.is_published ? 'default' : 'outline'"
                    [class]="publishedClass(book)"
                  >
                    {{ book.is_published ? 'Published' : 'Draft' }}
                  </span>
                  <button
                    class="ml-auto rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                    title="Delete book"
                    (click)="remove(book)"
                  >
                    <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
                  </button>
                </div>
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
})
export class AdminVocabularyImportPage {
  private readonly vocabulary = inject(VocabularyService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly AlertCircle = AlertCircle;
  protected readonly BookOpen = BookOpen;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly FileText = FileText;
  protected readonly FlaskConical = FlaskConical;
  protected readonly Trash2 = Trash2;
  protected readonly Upload = Upload;

  protected readonly steps: HowToStep[] = [
    { step: '1', label: 'Import JSON', desc: 'Paste a word list below' },
    { step: '2', label: 'Auto-split', desc: 'System creates Unit 1, 2, 3… (25 words each)' },
    { step: '3', label: 'Students study', desc: 'Flashcards → Learn quiz per unit' },
  ];
  protected readonly skeletons = [1, 2, 3];

  /**
   * The schema hint is a brace-heavy JSON sketch, and an Angular template is a TS template
   * literal, so each line lives here and is interpolated rather than written inline.
   */
  protected readonly schemaBrace = '{';
  protected readonly schemaLine1 = ' "title": "SAT Vocab", "sets": [{';
  protected readonly schemaLine2 = '  "title": "any name", "words": [{';
  protected readonly schemaLine3 =
    '    "word": "Aberrant", "definition": "...",  "part_of_speech": "adjective"';
  protected readonly schemaLine4 = '  }]';
  protected readonly schemaLine5 = '}] }';
  protected readonly textareaPlaceholder =
    'Paste your JSON here, or click "Load Sample" to see the format...';

  protected readonly books = signal<VocabularyBook[]>([]);
  protected readonly loading = signal(true);
  protected readonly jsonText = signal('');
  protected readonly parseError = signal<string | null>(null);
  protected readonly preview = signal<BookImport | null>(null);
  /** The previewed list read A-Z and was dealt across the units. */
  protected readonly mixed = signal(false);
  protected readonly importing = signal(false);

  protected readonly totalWords = computed(
    () => this.preview()?.sets.reduce((sum, s) => sum + s.words.length, 0) ?? 0,
  );

  constructor() {
    this.load();
  }

  private load(): void {
    this.vocabulary
      .getBooks()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (books) => {
          this.books.set(books);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }

  /** React cleared the preview and the error on every keystroke. */
  protected onTextChange(value: string): void {
    this.jsonText.set(value);
    this.preview.set(null);
    this.mixed.set(false);
    this.parseError.set(null);
  }

  protected parse(): void {
    const { data, mixed, error } = parseJson(this.jsonText());
    this.parseError.set(error);
    this.preview.set(data);
    this.mixed.set(mixed);
  }

  protected loadSample(): void {
    const text = JSON.stringify(SAMPLE_DATA, null, 2);
    this.jsonText.set(text);
    const { data, mixed } = parseJson(text);
    this.preview.set(data);
    this.mixed.set(mixed);
    this.parseError.set(null);
  }

  protected runImport(): void {
    const data = this.preview();
    if (!data || this.importing()) return;
    this.importing.set(true);
    this.vocabulary
      .importBook(data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.importing.set(false);
          this.toast.toast({
            title: 'Book imported',
            description: `Created ${result.sets} units.`,
          });
          this.jsonText.set('');
          this.preview.set(null);
          this.mixed.set(false);
          this.load();
        },
        error: () => {
          this.importing.set(false);
          this.toast.toast({ title: 'Import failed', variant: 'destructive' });
        },
      });
  }

  protected remove(book: VocabularyBook): void {
    if (!confirm(`Delete "${book.title}"? This will remove all units and words.`)) return;
    this.vocabulary
      .deleteBook(book.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toast.toast({ title: 'Book deleted' });
          this.load();
        },
        error: () => this.toast.toast({ title: 'Delete failed', variant: 'destructive' }),
      });
  }

  protected publishedClass(book: VocabularyBook): string {
    return book.is_published
      ? 'text-xs bg-green-100 text-green-700 border-green-200 hover:bg-green-100'
      : 'text-xs';
  }
}

import { Component, model } from '@angular/core';
import { BookOpen } from 'lucide';
import { DIALOG, Icon, ScrollArea } from '@ui';

/** One cell of the sheet: a line drawing plus the formulas printed under it. */
interface Figure {
  key:
    | 'circle'
    | 'rectangle'
    | 'triangle'
    | 'right'
    | 'tri306090'
    | 'tri454590'
    | 'solid'
    | 'cylinder'
    | 'sphere'
    | 'cone'
    | 'pyramid';
  /**
   * One line per formula, printed under the drawing. Empty for the two special triangles,
   * which carry their side lengths on the figure itself, exactly as the real sheet does.
   */
  formulas: string[];
}

/**
 * The Digital SAT reference sheet, 1:1 with the one Bluebook shows: eleven figures and
 * three notes, and nothing else.
 *
 * The earlier version of this panel was a study aid — forty-odd formulas across eight
 * coloured panels, including the quadratic formula, the distance formula, SOH-CAH-TOA and
 * compound interest. None of those are on the real sheet, and a student who practises with
 * them in reach walks into the exam expecting them. So they are gone: what is here is what
 * College Board prints, in the order they print it.
 *
 * The drawings are inline SVG rather than images or `[innerHTML]` — Angular's sanitizer
 * strips SVG out of bound HTML, and the figures have to take the dialog's own text colour
 * so they survive dark mode. `@switch` picks one drawing per cell.
 */
@Component({
  selector: 'app-reference-sheet',
  imports: [Icon, ScrollArea, ...DIALOG],
  styles: `
    .rs-fig text {
      fill: currentColor;
      stroke: none;
      font-size: 11px;
      font-style: italic;
      font-family: 'Source Serif 4', Georgia, serif;
    }
    .rs-fig .rs-angle {
      font-style: normal;
      font-size: 9px;
    }
  `,
  template: `
    <app-dialog [(open)]="open" class="max-w-5xl max-h-[90vh] p-0">
      <div appDialogHeader class="px-6 pt-6 pb-4 border-b">
        <h2 appDialogTitle class="flex items-center gap-2 text-xl">
          <svg [appIcon]="BookOpen" class="w-5 h-5 text-primary"></svg>
          Reference Sheet
        </h2>
      </div>

      <div appScrollArea class="px-6 py-5 max-h-[calc(90vh-100px)]">
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          @for (fig of FIGURES; track fig.key) {
            <figure
              class="rs-fig flex flex-col items-center rounded-lg border bg-muted/20 px-2 py-3"
            >
              <svg
                viewBox="0 0 120 90"
                class="w-full h-[84px] text-foreground"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                @switch (fig.key) {
                  @case ('circle') {
                    <circle cx="58" cy="44" r="30" />
                    <line x1="58" y1="44" x2="88" y2="44" />
                    <circle cx="58" cy="44" r="1.8" fill="currentColor" stroke="none" />
                    <text x="69" y="39">r</text>
                  }
                  @case ('rectangle') {
                    <rect x="20" y="18" width="74" height="50" />
                    <text x="53" y="82">&#8467;</text>
                    <text x="100" y="47">w</text>
                  }
                  @case ('triangle') {
                    <polygon points="18,68 98,68 64,20" />
                    <line x1="64" y1="20" x2="64" y2="68" stroke-dasharray="3 3" />
                    <path d="M64,61 L71,61 L71,68" />
                    <text x="54" y="82">b</text>
                    <text x="69" y="48">h</text>
                  }
                  @case ('right') {
                    <polygon points="26,68 26,22 94,68" />
                    <path d="M26,60 L34,60 L34,68" />
                    <text x="15" y="48">a</text>
                    <text x="56" y="82">b</text>
                    <text x="64" y="40">c</text>
                  }
                  @case ('tri306090') {
                    <polygon points="20,68 94,68 94,26" />
                    <path d="M86,68 L86,60 L94,60" />
                    <text x="46" y="82">x&#8730;3</text>
                    <text x="100" y="50">x</text>
                    <text x="42" y="40">2x</text>
                    <text class="rs-angle" x="27" y="64">30&#176;</text>
                    <text class="rs-angle" x="78" y="41">60&#176;</text>
                  }
                  @case ('tri454590') {
                    <polygon points="24,68 84,68 24,10" />
                    <path d="M24,60 L32,60 L32,68" />
                    <text x="51" y="82">s</text>
                    <text x="13" y="42">s</text>
                    <text x="62" y="34">s&#8730;2</text>
                    <text class="rs-angle" x="66" y="64">45&#176;</text>
                    <text class="rs-angle" x="30" y="24">45&#176;</text>
                  }
                  @case ('solid') {
                    <rect x="16" y="30" width="60" height="40" />
                    <path d="M16,30 L36,14 L96,14 L96,54 L76,70" />
                    <path d="M76,30 L96,14" />
                    <text x="43" y="84">&#8467;</text>
                    <text x="86" y="70">w</text>
                    <text x="6" y="52">h</text>
                  }
                  @case ('cylinder') {
                    <ellipse cx="56" cy="20" rx="28" ry="8" />
                    <path d="M28,20 L28,64" />
                    <path d="M84,20 L84,64" />
                    <path d="M28,64 A28,8 0 0 0 84,64" />
                    <line x1="56" y1="20" x2="84" y2="20" />
                    <text x="66" y="16">r</text>
                    <path d="M96,20 L96,64" stroke-dasharray="3 3" />
                    <text x="101" y="46">h</text>
                  }
                  @case ('sphere') {
                    <circle cx="58" cy="44" r="30" />
                    <path d="M28,44 A30,10 0 0 1 88,44" />
                    <path d="M28,44 A30,10 0 0 0 88,44" stroke-dasharray="3 3" />
                    <line x1="58" y1="44" x2="79" y2="23" />
                    <text x="70" y="26">r</text>
                  }
                  @case ('cone') {
                    <ellipse cx="56" cy="64" rx="28" ry="8" />
                    <path d="M56,12 L28,64" />
                    <path d="M56,12 L84,64" />
                    <path d="M56,12 L56,64" stroke-dasharray="3 3" />
                    <line x1="56" y1="64" x2="84" y2="64" />
                    <text x="68" y="60">r</text>
                    <text x="44" y="44">h</text>
                  }
                  @case ('pyramid') {
                    <path d="M20,64 L76,64 L96,50" />
                    <path d="M96,50 L40,50 L20,64" stroke-dasharray="3 3" />
                    <path d="M56,10 L20,64" />
                    <path d="M56,10 L76,64" />
                    <path d="M56,10 L96,50" />
                    <path d="M56,10 L40,50" stroke-dasharray="3 3" />
                    <path d="M56,10 L58,57" stroke-dasharray="3 3" />
                    <text x="44" y="80">&#8467;</text>
                    <text x="86" y="66">w</text>
                    <text x="61" y="38">h</text>
                  }
                }
              </svg>
              @if (fig.formulas.length) {
                <figcaption class="mt-1 text-center font-mono text-[11px] leading-5">
                  @for (formula of fig.formulas; track formula) {
                    <span class="block whitespace-nowrap">{{ formula }}</span>
                  }
                </figcaption>
              }
            </figure>
          }
        </div>

        <div class="mt-5 rounded-lg border bg-muted/20 px-4 py-3 text-sm leading-6">
          @for (note of NOTES; track note) {
            <p>{{ note }}</p>
          }
        </div>
      </div>
    </app-dialog>
  `,
})
export class ReferenceSheet {
  readonly open = model(false);
  protected readonly BookOpen = BookOpen;

  protected readonly FIGURES: Figure[] = [
    { key: 'circle', formulas: ['A = πr²', 'C = 2πr'] },
    { key: 'rectangle', formulas: ['A = ℓw'] },
    { key: 'triangle', formulas: ['A = ½bh'] },
    { key: 'right', formulas: ['c² = a² + b²'] },
    { key: 'tri306090', formulas: [] },
    { key: 'tri454590', formulas: [] },
    { key: 'solid', formulas: ['V = ℓwh'] },
    { key: 'cylinder', formulas: ['V = πr²h'] },
    { key: 'sphere', formulas: ['V = (4/3)πr³'] },
    { key: 'cone', formulas: ['V = (1/3)πr²h'] },
    { key: 'pyramid', formulas: ['V = (1/3)ℓwh'] },
  ];

  protected readonly NOTES = [
    'The number of degrees of arc in a circle is 360.',
    'The number of radians of arc in a circle is 2π.',
    'The sum of the measures in degrees of the angles of a triangle is 180.',
  ];
}

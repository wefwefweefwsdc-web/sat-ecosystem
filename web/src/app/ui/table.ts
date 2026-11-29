import { Directive, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/**
 * shadcn Table as attribute directives on the real table elements:
 *   <div appTableWrapper><table appTable><thead appTableHeader><tr appTableRow><th appTableHead>…
 */
@Directive({ selector: '[appTableWrapper]', host: { '[class]': 'classes()' } })
export class TableWrapper {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('relative w-full overflow-auto', this.userClass()));
}

@Directive({ selector: 'table[appTable]', host: { '[class]': 'classes()' } })
export class Table {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('w-full caption-bottom text-sm', this.userClass()));
}

@Directive({ selector: 'thead[appTableHeader]', host: { '[class]': 'classes()' } })
export class TableHeader {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('[&_tr]:border-b', this.userClass()));
}

@Directive({ selector: 'tbody[appTableBody]', host: { '[class]': 'classes()' } })
export class TableBody {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('[&_tr:last-child]:border-0', this.userClass()));
}

@Directive({ selector: 'tfoot[appTableFooter]', host: { '[class]': 'classes()' } })
export class TableFooter {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('border-t bg-muted/50 font-medium [&>tr]:last:border-b-0', this.userClass()),
  );
}

@Directive({ selector: 'tr[appTableRow]', host: { '[class]': 'classes()' } })
export class TableRow {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted', this.userClass()),
  );
}

@Directive({ selector: 'th[appTableHead]', host: { '[class]': 'classes()' } })
export class TableHead {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn(
      'h-10 px-2 text-left align-middle font-medium text-muted-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
      this.userClass(),
    ),
  );
}

@Directive({ selector: 'td[appTableCell]', host: { '[class]': 'classes()' } })
export class TableCell {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('p-2 align-middle [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]', this.userClass()),
  );
}

@Directive({ selector: 'caption[appTableCaption]', host: { '[class]': 'classes()' } })
export class TableCaption {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('mt-4 text-sm text-muted-foreground', this.userClass()));
}

export const TABLE = [
  TableWrapper,
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableRow,
  TableHead,
  TableCell,
  TableCaption,
] as const;

/**
 * What the CRM sells. The two site tiers come first: their price here is the website's and
 * Payme's price, so the head manager changes the site's prices from this page.
 */
import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import {
  CRM_CHANNELS,
  type CrmChannel,
  type CrmPlan,
  type CrmProduct,
  type CrmProductCreate,
  CrmService,
} from '@core/crm/crm.service';
import { PaymentService } from '@core/payments/payment.service';
import { CrmRoles, CrmText, CrmToast, crmError, fmtNum, fmtTs, parseSom } from '../crm-common';
import { CrmModal } from '../crm-ui';

interface ProductForm {
  name: string;
  channel: CrmChannel;
  grants_plan: CrmPlan | '';
  months: string;
  price: string;
  teacher_name: string;
  telegram_link: string;
  description: string;
  is_active: boolean;
  sort_order: string;
}

function emptyForm(): ProductForm {
  return {
    name: '',
    channel: 'offline',
    grants_plan: '',
    months: '1',
    price: '',
    teacher_name: '',
    telegram_link: '',
    description: '',
    is_active: true,
    sort_order: '100',
  };
}

function formOf(p: CrmProduct): ProductForm {
  return {
    name: p.name,
    channel: p.channel,
    grants_plan: p.grants_plan ?? '',
    months: String(p.months),
    price: fmtNum(p.price_uzs),
    teacher_name: p.teacher_name ?? '',
    telegram_link: p.telegram_link ?? '',
    description: p.description ?? '',
    is_active: p.is_active,
    sort_order: String(p.sort_order),
  };
}

@Component({
  selector: 'app-crm-products',
  imports: [NgTemplateOutlet, CrmModal],
  template: `
    @if (error()) {
      <div class="card">
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      </div>
    } @else if (!products()) {
      <p class="muted">{{ x.t('loading') }}</p>
    } @else {
      @if (!roles.isBoss()) {
        <p class="note block">{{ x.t('p_only_boss') }}</p>
      }
      <h3>{{ x.t('p_site_h') }}</h3>
      <p class="muted">{{ x.t('p_site_note') }}</p>
      <div class="cards">
        @for (p of tiers(); track p.id) {
          <ng-container *ngTemplateOutlet="card; context: { $implicit: p }" />
        }
      </div>

      <div class="bar2">
        <h3>{{ x.t('p_other_h') }}</h3>
        @if (roles.isBoss()) {
          <button type="button" class="btn" (click)="openCreate()">{{ x.t('p_add') }}</button>
        }
      </div>
      @if (!others().length) {
        <div class="card"><p class="empty">{{ x.t('p_empty') }}</p></div>
      } @else {
        <div class="cards">
          @for (p of others(); track p.id) {
            <ng-container *ngTemplateOutlet="card; context: { $implicit: p }" />
          }
        </div>
      }
    }

    <ng-template #card let-p>
      <div class="card" [class.off]="!p.is_active">
        <h3>
          {{ p.name }}
          @if (!p.is_active) {
            <span class="tag bad">{{ x.t('p_off') }}</span>
          }
        </h3>
        <div class="price">{{ x.som(p.price_uzs) }}</div>
        <div class="kv">
          <span>{{ x.t('p_channel') }}</span><b>{{ x.channel(p.channel) }}</b>
          <span>{{ x.t('p_grants') }}</span>
          <b>{{ p.grants_plan ? x.t('grants', x.plan(p.grants_plan), p.months) : x.t('grants_none') }}</b>
          @if (p.teacher_name) {
            <span>{{ x.t('p_teacher') }}</span><b>{{ p.teacher_name }}</b>
          }
          @if (p.telegram_link) {
            <span>{{ x.t('p_telegram') }}</span>
            <b><a class="link" [href]="p.telegram_link" target="_blank" rel="noopener">{{ p.telegram_link }}</a></b>
          }
        </div>
        @if (p.description) {
          <p class="muted">{{ p.description }}</p>
        }
        @if (p.updated_by_name) {
          <p class="muted xs">{{ x.t('p_updated', p.updated_by_name, ts(p.updated_at)) }}</p>
        }
        @if (roles.isBoss()) {
          <div class="row start">
            <button type="button" class="btn sm ghost" (click)="openEdit(p)">{{ x.t('btn_edit') }}</button>
          </div>
        }
      </div>
    </ng-template>

    @if (editing(); as e) {
      <crm-modal [title]="e === 'new' ? x.t('p_create_title') : x.t('p_edit_title', e.name)" [wide]="true" (closed)="close()">
        <form (submit)="$event.preventDefault(); save()" novalidate>
          @let f = form();
          @let tier = e !== 'new' && e.tier !== null;
          @if (tier) {
            <p class="note block">{{ x.t('p_tier_locked') }}</p>
          }
          <div class="grid2">
            <label class="f">
              {{ x.t('p_name') }}
              <input type="text" [value]="f.name" (input)="patch({ name: $any($event.target).value })" />
            </label>
            <label class="f">
              {{ x.t('p_price') }}
              <input
                type="text"
                inputmode="numeric"
                [value]="f.price"
                (input)="patch({ price: $any($event.target).value })"
                (blur)="tidyPrice()"
              />
            </label>
            <label class="f">
              {{ x.t('p_channel') }}
              <select (change)="patch({ channel: $any($event.target).value })">
                @for (c of channels; track c) {
                  <option [value]="c" [selected]="f.channel === c">{{ x.channel(c) }}</option>
                }
              </select>
            </label>
            <label class="f">
              {{ x.t('p_grants') }}
              <select [disabled]="tier" (change)="patch({ grants_plan: $any($event.target).value })">
                <option value="" [selected]="f.grants_plan === ''">{{ x.t('p_none') }}</option>
                <option value="basic" [selected]="f.grants_plan === 'basic'">{{ x.plan('basic') }}</option>
                <option value="premium" [selected]="f.grants_plan === 'premium'">{{ x.plan('premium') }}</option>
              </select>
            </label>
            <label class="f">
              {{ x.t('p_months') }}
              <input
                type="number"
                min="1"
                max="36"
                [disabled]="tier"
                [value]="f.months"
                (input)="patch({ months: $any($event.target).value })"
              />
            </label>
            <label class="f">
              {{ x.t('p_teacher') }}
              <input type="text" [value]="f.teacher_name" (input)="patch({ teacher_name: $any($event.target).value })" />
            </label>
            <label class="f">
              {{ x.t('p_telegram') }}
              <input
                type="url"
                placeholder="https://t.me/…"
                [value]="f.telegram_link"
                (input)="patch({ telegram_link: $any($event.target).value })"
              />
            </label>
            <label class="f">
              {{ x.t('p_sort') }}
              <input type="number" [value]="f.sort_order" (input)="patch({ sort_order: $any($event.target).value })" />
            </label>
          </div>
          <label class="f">
            {{ x.t('p_desc') }}
            <textarea rows="2" [value]="f.description" (input)="patch({ description: $any($event.target).value })"></textarea>
          </label>
          <label class="chk">
            <input type="checkbox" [checked]="f.is_active" (change)="patch({ is_active: $any($event.target).checked })" />
            {{ x.t('p_active') }}
          </label>
          @if (formError()) {
            <p class="err" role="alert">{{ formError() }}</p>
          }
          <div class="acts">
            <button type="button" class="btn ghost" (click)="close()">{{ x.t('cancel') }}</button>
            <button type="submit" class="btn" [disabled]="saving()">{{ x.t('save') }}</button>
          </div>
        </form>
      </crm-modal>
    }
  `,
})
export class CrmProductsPage {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly payments = inject(PaymentService);
  private readonly toast = inject(CrmToast);

  protected readonly channels = CRM_CHANNELS;
  protected readonly products = signal<CrmProduct[] | null>(null);
  protected readonly error = signal(false);
  protected readonly tiers = computed(() => (this.products() ?? []).filter((p) => p.tier !== null));
  protected readonly others = computed(() => (this.products() ?? []).filter((p) => p.tier === null));
  protected readonly ts = fmtTs;

  protected readonly editing = signal<CrmProduct | 'new' | null>(null);
  protected readonly form = signal<ProductForm>(emptyForm());
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);

  constructor() {
    this.load();
  }

  protected load(): void {
    this.error.set(false);
    this.crm.products().subscribe({
      next: (ps) => this.products.set(ps),
      error: () => this.error.set(true),
    });
  }

  protected openCreate(): void {
    this.form.set(emptyForm());
    this.formError.set(null);
    this.editing.set('new');
  }

  protected openEdit(p: CrmProduct): void {
    this.form.set(formOf(p));
    this.formError.set(null);
    this.editing.set(p);
  }

  protected close(): void {
    this.editing.set(null);
  }

  protected patch(v: Partial<ProductForm>): void {
    this.form.update((f) => ({ ...f, ...v }));
  }

  protected tidyPrice(): void {
    const n = parseSom(this.form().price);
    if (n !== null) this.patch({ price: fmtNum(n) });
  }

  protected save(): void {
    const e = this.editing();
    if (!e) return;
    const f = this.form();
    const name = f.name.trim();
    const price = parseSom(f.price);
    const months = Number(f.months);
    if (!name) return this.formError.set(this.x.t('pname_required'));
    if (price === null) return this.formError.set(this.x.t('amount_invalid'));
    if (!Number.isInteger(months) || months < 1 || months > 36) return this.formError.set(this.x.t('months_invalid'));
    const sort = Number(f.sort_order);

    const body: CrmProductCreate = {
      name,
      channel: f.channel,
      grants_plan: f.grants_plan || null,
      months,
      price_uzs: price,
      teacher_name: f.teacher_name.trim() || null,
      telegram_link: f.telegram_link.trim() || null,
      description: f.description.trim() || null,
      is_active: f.is_active,
      sort_order: Number.isInteger(sort) ? sort : 100,
    };
    const isTier = e !== 'new' && e.tier !== null;
    if (isTier) {
      // The server refuses a change to what a site tier opens or for how long; send neither.
      delete (body as Partial<CrmProductCreate>).grants_plan;
      delete (body as Partial<CrmProductCreate>).months;
    }
    const priceChanged = isTier && e.price_uzs !== price;

    this.saving.set(true);
    this.formError.set(null);
    const req = e === 'new' ? this.crm.createProduct(body) : this.crm.updateProduct(e.id, body);
    req.subscribe({
      next: (p) => {
        this.saving.set(false);
        this.editing.set(null);
        const list = (this.products() ?? []).filter((o) => o.id !== p.id).concat(p);
        list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
        this.products.set(list);
        if (priceChanged) {
          this.publishTierPrices(list);
          this.toast.ok(this.x.t('p_price_changed', p.name + ' — ' + this.x.som(p.price_uzs)));
        } else {
          this.toast.ok(this.x.t('saved'));
        }
      },
      error: (err) => {
        this.saving.set(false);
        this.formError.set(crmError(err, this.x.t('err_generic')));
      },
    });
  }

  /** The tab's own copy of the site prices; other tabs and visitors pick it up from the server. */
  private publishTierPrices(list: CrmProduct[]): void {
    const basic = list.find((p) => p.tier === 'basic')?.price_uzs;
    const premium = list.find((p) => p.tier === 'premium')?.price_uzs;
    if (basic !== undefined && premium !== undefined) this.payments.setLivePrices({ basic, premium });
  }
}

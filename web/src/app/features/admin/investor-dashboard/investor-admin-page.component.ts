import { Component, signal } from '@angular/core';
import { LayoutDashboard, Share2 } from 'lucide';
import { Icon, TABS } from '@ui';
import { InvestorDashboardComponent } from './investor-dashboard.component';
import { InvestorLinksComponent } from './investor-links.component';

/**
 * `/admin/investor`: the investor dashboard as an admin reads it, and the share links that show
 * an investor the same dashboard without an account.
 *
 * Neither tab sits behind an `@if`. `app-tabs-content` projects its content, and projected
 * components are created with this page and only detached while their tab is hidden, so a tab
 * switch destroys nothing: the dashboard keeps its period and its charts (it is the tab that
 * opens, so the charts are first built while they can be measured), and a new link's URL - shown
 * once, and recoverable from nowhere - is still on screen if the admin clicks back to the
 * dashboard before copying it. The price is that the links are read when the page opens rather
 * than on the first visit to their tab; their table has its own Refresh.
 */
@Component({
  selector: 'app-investor-admin-page',
  imports: [Icon, ...TABS, InvestorDashboardComponent, InvestorLinksComponent],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-7xl p-4 sm:p-6">
      <app-tabs [(value)]="tab">
        <div appTabsList>
          <button appTabsTrigger value="dashboard" class="gap-2">
            <svg [appIcon]="LayoutDashboard" class="h-4 w-4"></svg>
            Dashboard
          </button>
          <button appTabsTrigger value="links" class="gap-2">
            <svg [appIcon]="Share2" class="h-4 w-4"></svg>
            Share links
          </button>
        </div>

        <app-tabs-content value="dashboard" class="mt-6">
          <app-investor-dashboard mode="admin" />
        </app-tabs-content>

        <app-tabs-content value="links" class="mt-6">
          <app-investor-links />
        </app-tabs-content>
      </app-tabs>
    </div>
  `,
})
export class InvestorAdminPageComponent {
  protected readonly LayoutDashboard = LayoutDashboard;
  protected readonly Share2 = Share2;

  protected readonly tab = signal('dashboard');
}

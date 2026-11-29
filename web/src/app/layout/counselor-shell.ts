import { Component, computed, inject } from '@angular/core';
import { GraduationCap } from 'lucide';
import { AuthStore } from '@core/auth';
import { COUNSELOR_BRAND, COUNSELOR_NAVIGATION } from './counselor-nav';
import { currentPath } from './current-path';
import { SidebarShell } from './sidebar-shell';
import { initials } from './social-links';

/**
 * Port of frontend/src/components/layout/CounselorLayout.tsx.
 *
 * Deliberately indistinguishable from TeacherShell-as-seen-by-a-head-counselor except for the
 * header title and the page itself: see counselor-nav.ts.
 */
@Component({
  selector: 'app-counselor-shell',
  imports: [SidebarShell],
  template: `
    <app-sidebar-shell
      [navigation]="navigation"
      [pageTitle]="pageTitle()"
      [logoIcon]="GraduationCap"
      logoClass="bg-brand-800 text-white p-1.5 rounded-md shrink-0"
      [title]="brand.title"
      [subtitle]="brand.subtitle"
      activeClass="bg-brand-800 text-white shadow-md"
      [avatarUrl]="user()?.avatar_url"
      avatarFallbackClass="bg-brand-100 text-brand-800"
      [sidebarInitials]="initials()"
      [headerInitials]="initials()"
      [displayName]="displayName()"
      [headerPadding]="brand.headerPadding"
      [mainClass]="brand.mainClass"
    />
  `,
})
export class CounselorShell {
  protected readonly user = inject(AuthStore).user;
  private readonly path = currentPath();
  protected readonly navigation = COUNSELOR_NAVIGATION;
  protected readonly brand = COUNSELOR_BRAND;
  protected readonly GraduationCap = GraduationCap;
  protected readonly initials = computed(() => initials(this.user()?.full_name, COUNSELOR_BRAND.initials));
  protected readonly displayName = computed(() => this.user()?.full_name || COUNSELOR_BRAND.displayName);
  /**
   * With the sidebar held steady across the two shells, the header bar is what tells a head
   * counselor which room they are in, so it must never read "Dashboard" on both sides.
   */
  protected readonly pageTitle = computed(() =>
    this.path().startsWith('/counselor/classes') ? 'Class Details' : 'My Classes',
  );
}

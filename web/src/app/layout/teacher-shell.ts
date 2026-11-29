import { Component, computed, inject } from '@angular/core';
import { GraduationCap, LayoutDashboard, Users } from 'lucide';
import { AuthStore } from '@core/auth';
import { COUNSELOR_BRAND, COUNSELOR_NAVIGATION } from './counselor-nav';
import { currentPath } from './current-path';
import type { NavEntry } from './nav.types';
import { ReportReplyPopup } from './report-reply-popup';
import { SidebarShell } from './sidebar-shell';
import { initials } from './social-links';

const NAVIGATION: NavEntry[] = [
  { name: 'Dashboard', href: '/teacher', icon: LayoutDashboard },
  { name: 'My Groups', href: '/teacher/groups', icon: Users, match: 'prefix' },
];

/**
 * Port of frontend/src/components/layout/TeacherLayout.tsx.
 *
 * Head counselors were given the teacher feature rather than a copy of it, so this shell has
 * two tenants. For a teacher it is the whole portal; for a head counselor it is one room of
 * theirs, and it borrows the counselor chrome wholesale (counselor-nav.ts) so that arriving
 * here from /counselor changes the page and nothing else.
 */
@Component({
  selector: 'app-teacher-shell',
  imports: [SidebarShell, ReportReplyPopup],
  template: `
    <app-sidebar-shell
      [navigation]="navigation()"
      [pageTitle]="pageTitle()"
      [logoIcon]="GraduationCap"
      logoClass="bg-brand-800 text-white p-1.5 rounded-md shrink-0"
      [title]="portalTitle()"
      [subtitle]="subtitle()"
      activeClass="bg-brand-800 text-white shadow-md"
      [avatarUrl]="user()?.avatar_url"
      avatarFallbackClass="bg-brand-100 text-brand-800"
      [sidebarInitials]="sidebarInitials()"
      [headerInitials]="initials()"
      [displayName]="displayName()"
      [headerPadding]="headerPadding()"
      [mainClass]="mainClass()"
    />
    <app-report-reply-popup />
  `,
})
export class TeacherShell {
  protected readonly user = inject(AuthStore).user;
  private readonly path = currentPath();
  private readonly counselor = computed(() => this.user()?.role === 'head_counselor');
  protected readonly navigation = computed(() =>
    this.counselor() ? COUNSELOR_NAVIGATION : NAVIGATION,
  );
  protected readonly portalTitle = computed(() =>
    this.counselor() ? COUNSELOR_BRAND.title : 'Teacher Portal',
  );
  protected readonly subtitle = computed(() =>
    this.counselor() ? COUNSELOR_BRAND.subtitle : 'SAT Preparation',
  );
  protected readonly mainClass = computed(() =>
    this.counselor() ? COUNSELOR_BRAND.mainClass : 'p-6 max-w-6xl mx-auto w-full',
  );
  protected readonly headerPadding = computed(() =>
    this.counselor() ? COUNSELOR_BRAND.headerPadding : 'px-6',
  );
  protected readonly GraduationCap = GraduationCap;
  protected readonly initials = computed(() =>
    initials(this.user()?.full_name, this.counselor() ? COUNSELOR_BRAND.initials : 'T'),
  );
  protected readonly sidebarInitials = computed(() =>
    this.counselor() ? this.initials() : this.user()?.full_name?.charAt(0) || 'T',
  );
  protected readonly displayName = computed(
    () => this.user()?.full_name || (this.counselor() ? COUNSELOR_BRAND.displayName : 'Teacher'),
  );
  /**
   * "Dashboard" is the counselor portal's own front page, so for a head counselor this page
   * has to introduce itself by name - otherwise the header reads identically on both sides of
   * the click and the navigation looks like it did nothing.
   */
  protected readonly pageTitle = computed(() => {
    const p = this.path();
    if (p === '/teacher') return this.counselor() ? 'Teacher Dashboard' : 'Dashboard';
    if (p === '/teacher/groups/new') return 'New Group';
    if (p.startsWith('/teacher/groups')) return this.counselor() ? 'Groups' : 'My Groups';
    return this.portalTitle();
  });
}

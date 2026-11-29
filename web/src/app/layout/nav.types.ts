import type { IconNode } from 'lucide';

/** One sidebar entry: a link, or a group that expands to links (admin's "Vocabulary"). */
export interface NavLink {
  name: string;
  href: string;
  icon: IconNode;
  /** 'exact' = active only on this path; 'prefix' = active on every path under it. */
  match?: 'exact' | 'prefix';
}

export interface NavGroup {
  name: string;
  icon: IconNode;
  children: NavLink[];
}

export type NavEntry = NavLink | NavGroup;

export function isGroup(entry: NavEntry): entry is NavGroup {
  return 'children' in entry;
}

export function linkActive(link: NavLink, path: string): boolean {
  return link.match === 'prefix' ? path.startsWith(link.href) : path === link.href;
}

import { Presentation, School, Users } from 'lucide';
import type { NavEntry } from './nav.types';

/**
 * The one sidebar a head counselor sees, whichever of the two shells is mounted.
 *
 * /counselor and /teacher are separate lazy shells, so moving between them tears the whole
 * sidebar down and builds the other one. While the two lists disagreed, that rebuild looked
 * like the rows shuffling under the cursor - "Groups" turned into "My Groups" and "Teacher
 * Dashboard" into "My Classes" - and because both shells also called themselves a counselor
 * portal with a "Dashboard" header, the click read as an animation that changed nothing.
 * Same names, same order, same targets: the rebuild is now invisible and only the active
 * highlight moves, which is exactly what a sidebar is supposed to do.
 */
export const COUNSELOR_NAVIGATION: NavEntry[] = [
  { name: 'My Classes', href: '/counselor', icon: School, match: 'prefix' },
  { name: 'Groups', href: '/teacher/groups', icon: Users, match: 'prefix' },
  { name: 'Teacher Dashboard', href: '/teacher', icon: Presentation },
];

/**
 * Everything else the two shells have to agree on for the swap to be seamless: the branding
 * block above the nav, the avatar fallbacks, and the content width - a 6xl/7xl difference is
 * a visible jolt on a wide screen.
 */
export const COUNSELOR_BRAND = {
  title: 'Counselor',
  subtitle: 'Head Counselor Portal',
  displayName: 'Head Counselor',
  initials: 'HC',
  mainClass: 'p-6 max-w-7xl mx-auto w-full',
  headerPadding: 'px-4',
} as const;

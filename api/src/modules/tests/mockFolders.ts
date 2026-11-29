/**
 * Mock folders. Every course with `is_mock_course` is a folder of mock tests, and
 * `tests.mock_course_id` says which folder a test sits in.
 *
 * NULL, or an id that no longer names a mock course, means the **main folder**: the oldest
 * mock course. That is where every mock test lived before folders existed, so a test nobody
 * has moved stays exactly where students already find it.
 *
 * With no mock course at all there is one folder, keyed `null`, which holds everything —
 * the behaviour from before folders.
 */
import { asc, eq } from "drizzle-orm";
import { db, schema } from "../../db/client";

const { courses } = schema;

export interface MockFolders {
  mainId: number | null;
  ids: Set<number>;
}

export async function loadMockFolders(): Promise<MockFolders> {
  const rows = await db
    .select({ id: courses.id })
    .from(courses)
    .where(eq(courses.is_mock_course, true))
    .orderBy(asc(courses.id));
  return { mainId: rows[0]?.id ?? null, ids: new Set(rows.map((r) => r.id)) };
}

/** The folder a test is shown in. */
export function folderOf(folders: MockFolders, mockCourseId: number | null): number | null {
  return mockCourseId !== null && folders.ids.has(mockCourseId) ? mockCourseId : folders.mainId;
}

/**
 * Each test's folder and its position inside that folder, in the order the rows came in.
 * Access is counted per folder: the first test of every folder is the free one, and a group's
 * "unlocked N" opens the first N of the folder the group is linked to.
 */
export function placeInFolders<T extends { mock_course_id: number | null }>(
  folders: MockFolders,
  rows: T[],
): { folder: number | null; idx: number }[] {
  const seen = new Map<number | null, number>();
  return rows.map((row) => {
    const folder = folderOf(folders, row.mock_course_id);
    const idx = seen.get(folder) ?? 0;
    seen.set(folder, idx + 1);
    return { folder, idx };
  });
}

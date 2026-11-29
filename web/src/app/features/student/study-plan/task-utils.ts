import type { StudyPlanTask } from '@core/study-plan';
import { matchChapter, type BookChapter } from '../../../data/book-topics';

/** Port of frontend/src/components/features/student/studyPlan/taskUtils.ts. */

/** The question count lives inside the free-form `skills` blob on older plans. */
export function taskQuestionCount(task: StudyPlanTask): number {
  if (task.skills && typeof task.skills === 'object' && !Array.isArray(task.skills)) {
    const fromSkills = (task.skills as Record<string, unknown>)['question_count'];
    if (typeof fromSkills === 'number') return fromSkills;
  }
  return task.question_count ?? 0;
}

/**
 * The book chapter this task points at, or null when nothing matches.
 *
 * `topic` is the strongest signal because the backend validates it against the official
 * taxonomy; domain and the task's own wording are the fallbacks for plans generated before
 * that validation existed.
 */
export function taskChapter(task: StudyPlanTask): BookChapter | null {
  return matchChapter({
    domain: task.domain,
    topic: task.topic ?? undefined,
    text: `${task.title} ${task.description ?? ''}`,
  });
}

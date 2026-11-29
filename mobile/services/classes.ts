import api from '../lib/axios';

export interface GroupLesson {
  id: number;
  name: string;
  lesson_order: number;
  scheduled_date: string | null;
  is_conducted: boolean;
  is_unlocked: boolean;
  notes: string | null;
  created_at: string;
}

export interface MyGroup {
  id: number;
  name: string;
  description: string | null;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  lessons_per_week: number;
  unlocked_lesson_count: number;
  course_id: number | null;
  course_title: string | null;
  teacher_name: string | null;
  lessons: GroupLesson[];
}

export const classesService = {
  myGroups: (): Promise<MyGroup[]> =>
    api.get('/groups/my').then(r => r.data),
};

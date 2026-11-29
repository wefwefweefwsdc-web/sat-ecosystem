import api from '../lib/axios';

export interface AdminGroupOut {
  id: number;
  name: string;
  description: string | null;
  teacher_id: number;
  teacher_name: string | null;
  teacher_email: string | null;
  course_id: number | null;
  course_title: string | null;
  student_count: number;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  is_active: boolean;
}

export interface GroupStudent {
  id: number;
  full_name: string | null;
  email: string;
  is_active: boolean;
  enrolled_at: string;
}

export const adminGroupsService = {
  listAllGroups: (): Promise<AdminGroupOut[]> =>
    api.get('/admin/groups').then(r => r.data),

  listAllStudents: (): Promise<GroupStudent[]> =>
    api.get('/admin/students').then(r => r.data),

  getGroupStudents: (groupId: number): Promise<GroupStudent[]> =>
    api.get(`/teacher/groups/${groupId}/students`).then(r => r.data),

  addStudent: (groupId: number, userId: number): Promise<GroupStudent> =>
    api.post(`/teacher/groups/${groupId}/students`, { user_id: userId }).then(r => r.data),

  removeStudent: (groupId: number, studentId: number): Promise<void> =>
    api.delete(`/teacher/groups/${groupId}/students/${studentId}`).then(() => undefined),
};

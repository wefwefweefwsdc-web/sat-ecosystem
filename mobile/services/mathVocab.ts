import api from '../lib/axios';
import type {
  MathVocabQuizStart,
  MathVocabReview,
  MathVocabSubmitResult,
  MathVocabUnit,
  MathVocabUnitWithWords,
} from '../types/mathVocab';

/** GET /units/:id sends the unit and its words only; the list row's progress fields are not on it. */
export type MathVocabUnitDetail = Pick<MathVocabUnitWithWords, 'id' | 'title' | 'order_index' | 'words'>;

export const mathVocabService = {
  listUnits: (): Promise<MathVocabUnit[]> => api.get('/math-vocab/units').then(r => r.data),
  getUnit: (unitId: number): Promise<MathVocabUnitDetail> => api.get(`/math-vocab/units/${unitId}`).then(r => r.data),
  /** Creates an attempt on every call; 400 when the unit has fewer than 4 words. */
  startQuiz: (unitId: number): Promise<MathVocabQuizStart> => api.post(`/math-vocab/units/${unitId}/quiz`).then(r => r.data),
  submitQuiz: (unitId: number, attemptId: number, answers: Record<number, string>): Promise<MathVocabSubmitResult> =>
    api.post(`/math-vocab/units/${unitId}/quiz/${attemptId}/submit`, { answers }).then(r => r.data),
  /** Only the misses, as `wrong_answers`; 403 unless the attempt passed (the submit result's `passed`). */
  getReview: (unitId: number, attemptId: number): Promise<MathVocabReview> =>
    api.get(`/math-vocab/units/${unitId}/quiz/${attemptId}/review`).then(r => r.data),
};

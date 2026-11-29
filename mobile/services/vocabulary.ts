import api from '../lib/axios';
import type { VocabularyBook, VocabularyBookWithSets, VocabularySetWithWords } from '../types/vocabulary';

export const vocabularyService = {
  getBooks: (): Promise<VocabularyBook[]> => api.get('/vocabulary/books').then(r => r.data),
  getBook: (bookId: number): Promise<VocabularyBookWithSets> => api.get(`/vocabulary/books/${bookId}`).then(r => r.data),
  getSet: (setId: number): Promise<VocabularySetWithWords> => api.get(`/vocabulary/sets/${setId}`).then(r => r.data),
  updateProgress: (setId: number, wordsMastered: Record<string, boolean>): Promise<void> =>
    api.post(`/vocabulary/sets/${setId}/progress`, { words_mastered: wordsMastered }).then(() => {}),
  /** A finished Learn round; the homework rating counts the set once a round reaches 70%. */
  submitQuizResult: (setId: number, scoreCorrect: number, scoreTotal: number): Promise<void> =>
    api.post(`/vocabulary/sets/${setId}/quiz-result`, { score_correct: scoreCorrect, score_total: scoreTotal }).then(() => {}),
};

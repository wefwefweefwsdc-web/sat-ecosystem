export interface MathVocabWord {
  id: number;
  word: string;
  definition: string;
  example_sentence?: string | null;
  part_of_speech?: string | null;
}

export interface MathVocabUnit {
  id: number;
  title: string;
  order_index: number;
  word_count: number;
  best_score: number | null;
  is_unlocked: boolean;
}

export interface MathVocabUnitWithWords extends MathVocabUnit {
  words: MathVocabWord[];
}

export interface MathVocabQuizQuestion {
  word_id: number;
  word: string;
  options: string[];
}

export interface MathVocabQuizStart {
  attempt_id: number;
  questions: MathVocabQuizQuestion[];
}

export interface MathVocabSubmitResult {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
  passed: boolean;
}

export interface MathVocabWrongAnswer {
  word_id: number;
  word: string;
  your_answer: string | null;
  correct_answer: string;
  example_sentence?: string | null;
}

export interface MathVocabReview {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
  wrong_answers: MathVocabWrongAnswer[];
}

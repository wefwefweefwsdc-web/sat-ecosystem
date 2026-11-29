export interface VocabularyWord {
  id: number;
  set_id: number;
  word: string;
  definition: string;
  example_sentence: string | null;
  part_of_speech: string | null;
  order_index: number;
}

export interface VocabularySet {
  id: number;
  book_id: number;
  title: string;
  order_index: number;
  word_count: number;
  created_at: string;
}

export interface VocabularySetWithWords extends VocabularySet {
  words: VocabularyWord[];
}

export interface VocabularyBook {
  id: number;
  title: string;
  description: string | null;
  cover_color: string;
  order_index: number;
  is_published: boolean;
  set_count: number;
  created_at: string;
}

export interface VocabularyBookWithSets extends VocabularyBook {
  sets: VocabularySet[];
}

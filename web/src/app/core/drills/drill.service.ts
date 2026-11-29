import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

/**
 * A drill option. Deliberately not the exam's QuestionOption: the drill endpoints send an
 * explicit `null` for a missing image where the exam endpoints omit the key.
 */
export interface DrillOption {
  id: string;
  text: string;
  image_url?: string | null;
  image_alt?: string | null;
  /** The size picked in the question editor, e.g. `25%`. Unset is the old 320px cap. */
  image_width?: string | null;
}

/** What a drill is made of, chosen in DrillConfigDialog. */
export interface DrillConfig {
  section?: string | null;
  domains?: string[] | null;
  skill_tags?: string[] | null;
  difficulty?: string | null;
  /** Several levels at once ('easy' | 'medium' | 'hard'), the Question Bank's chips. */
  difficulties?: string[] | null;
  question_count: number;
  source?: string | null;
}

/** The passage a drill question may hang off — a thinner shape than the exam's. */
export interface DrillPassage {
  id: number;
  content: string;
  title?: string;
  source?: string;
}

export interface DrillQuestion {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  question_image_url?: string | null;
  options?: DrillOption[] | null;
  passage?: DrillPassage | null;
  domain?: string | null;
  difficulty?: string | null;
}

export interface DrillSession {
  drill_id: string;
  question_count: number;
  questions: DrillQuestion[];
  section?: string | null;
  domains?: string[] | null;
  difficulty?: string | null;
}

export interface DrillAnswer {
  question_id: number;
  answer: string | null;
}

export interface DrillDomainBreakdown {
  domain: string;
  correct: number;
  total: number;
  accuracy: number;
}

export interface DrillQuestionResult {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  question_image_url?: string | null;
  options?: DrillOption[] | null;
  correct_answer: string[];
  explanation?: string | null;
  explanation_video_url?: string | null;
  user_answer: string | null;
  is_correct: boolean;
  domain?: string | null;
  difficulty?: string | null;
  passage?: DrillPassage | null;
}

export interface DrillResult {
  total_questions: number;
  correct_count: number;
  accuracy: number;
  domain_breakdown: DrillDomainBreakdown[];
  questions: DrillQuestionResult[];
}

/** How many questions the bank holds per domain, per section. */
export interface DomainCounts {
  reading_writing: Record<string, number>;
  math: Record<string, number>;
}

export interface DrillAttemptSummary {
  id: number;
  total_questions: number;
  correct_count: number;
  accuracy: number;
  section: string | null;
  difficulty?: string | null;
  domain_breakdown?: DrillDomainBreakdown[] | null;
  completed_at: string;
}

export interface DrillHistoryResponse {
  attempts: DrillAttemptSummary[];
  total_drills: number;
  total_questions: number;
  total_correct: number;
  overall_accuracy: number;
  best_accuracy: number | null;
  domain_totals: Record<string, { correct: number; total: number; accuracy: number }>;
}

/** One skill tag and how many questions carry it, as /drills/skills reports them. */
export interface SkillEntry {
  tag: string;
  count: number;
  /** `count` split by level; the three add up to it. */
  by_difficulty?: Record<Difficulty, number>;
}

/** A question's level, spelled the way the API sends it. */
export type Difficulty = 'easy' | 'medium' | 'hard';

/** /drills/skills: section -> domain -> skills. */
export type SkillTree = Record<string, Record<string, SkillEntry[]>>;

/** Port of frontend/src/services/drill.ts — /drills. */
@Injectable({ providedIn: 'root' })
export class DrillService {
  private readonly api = inject(ApiClient);

  /**
   * The API gives a drill with no `source` the platform bank (what the mobile app gets); the
   * website has always drilled from both banks, so it asks for them by name.
   */
  createDrill(config: DrillConfig): Observable<DrillSession> {
    return this.api.post<DrillSession>('/drills/create', {
      ...config,
      source: config.source ?? 'all',
    });
  }

  submitDrill(answers: DrillAnswer[]): Observable<DrillResult> {
    return this.api.post<DrillResult>('/drills/submit', { answers });
  }

  /** QuestionBankPage called this straight through axios; it belongs on the service. */
  getSkills(source?: string): Observable<SkillTree> {
    return this.api.get<SkillTree>('/drills/skills', source ? { source } : undefined);
  }

  getDomains(): Observable<DomainCounts> {
    return this.api.get<DomainCounts>('/drills/domains');
  }

  getDrillHistory(limit = 50): Observable<DrillHistoryResponse> {
    return this.api.get<DrillHistoryResponse>('/drills/history', { limit });
  }

  /**
   * A drill built from the domains the student is weakest in. React had this twice, as
   * `getWeakAreasDrill` (default 10) and `startWeakAreasDrill` (default 15); one method
   * with an explicit count is the same endpoint and the same request.
   */
  getWeakAreasDrill(questionCount = 10): Observable<DrillSession> {
    return this.api.get<DrillSession>('/drills/weak-areas', { question_count: questionCount });
  }
}

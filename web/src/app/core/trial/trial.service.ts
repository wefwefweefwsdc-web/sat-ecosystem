import { HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiClient } from '../api/api-client';
import { PUBLIC_REQUEST } from '../auth';

/**
 * Port of frontend/src/services/trial.ts — the guest trial exam.
 *
 * Everything here except `claim` belongs to someone who has no account yet, so every call
 * carries `PUBLIC_REQUEST`: the interceptor attaches no bearer and never tries to refresh.
 * React made the same point by bypassing its axios instance entirely and calling `fetch`.
 * The guest is identified only by the opaque `token` the server hands back from /trial/start.
 *
 * `claim` is the one authenticated call — it is what turns a finished guest attempt into a
 * real user's result — and it goes through the interceptor like every other logged-in call.
 */

export interface HeroTest {
  test_id: number;
  title: string;
  description: string | null;
  module_count: number;
  question_count: number;
}

export interface TrialModuleInfo {
  id: number;
  section: string;
  module: string;
  question_count: number;
  time_limit_minutes: number;
}

export interface TrialStartResponse {
  token: string;
  test_id: number;
  test_title: string;
  first_module: TrialModuleInfo;
}

export interface TrialQuestionOption {
  id: string;
  text: string;
  image_url?: string | null;
}

export interface TrialPassage {
  id: number;
  content: string;
  title: string | null;
}

export interface TrialQuestion {
  id: number;
  question_number: number;
  question_type: string;
  question_text: string;
  question_image_url: string | null;
  options: TrialQuestionOption[] | null;
  passage: TrialPassage | null;
}

/** One row of the module submission: every question is sent, answered or not. */
export interface TrialAnswer {
  question_id: number;
  answer: string | null;
}

export interface TrialSubmitResponse {
  status: 'continue' | 'done';
  next_module?: TrialModuleInfo;
}

/** What a guest sees before claiming: the counts, but the score withheld. */
export interface TrialResults {
  guest_name: string;
  guest_surname: string;
  status: 'blurred';
  total_questions: number;
  correct_count: number;
  accuracy: number;
}

export interface TrialClaimResponse {
  rw_score: number;
  math_score: number;
  total_score: number;
  accuracy: number;
  correct_count: number;
  total_questions: number;
  message: string;
}

export interface TrialReviewOption {
  id: string;
  text: string;
  image_url: string | null;
}

export interface TrialReviewQuestion {
  id: number;
  question_number: number;
  question_type: string;
  question_text: string;
  question_image_url: string | null;
  options: TrialReviewOption[] | null;
  correct_answer: string[];
  explanation: string | null;
  user_answer: string | null;
  is_correct: boolean;
  domain: string | null;
  passage: TrialPassage | null;
  section: string;
  module_type: string;
}

export interface TrialReviewModule {
  module_id: number;
  section: string;
  module_type: string;
  difficulty: string | null;
  questions: TrialReviewQuestion[];
}

export interface TrialReview {
  guest_name: string;
  guest_surname: string;
  total_score: number;
  rw_score: number;
  math_score: number;
  modules: TrialReviewModule[];
  summary: {
    total_correct: number;
    total_questions: number;
    accuracy: number;
  };
}

export interface TrialMockInfo {
  id: number;
  title: string;
  question_count: number;
  time_limit_minutes: number;
}

export interface TrialCatalogItem {
  id: number;
  title: string;
  description: string | null;
  module_count: number;
  question_count: number;
  time_limit_minutes: number;
  is_accessible: boolean;
}

export interface TrialCatalog {
  items: TrialCatalogItem[];
  free_count: number;
}

@Injectable({ providedIn: 'root' })
export class TrialService {
  private readonly api = inject(ApiClient);

  /** No bearer, no refresh — see the class doc. */
  private guest(): HttpContext {
    return new HttpContext().set(PUBLIC_REQUEST, true);
  }

  /** The single test the landing page offers, or null when none is published. */
  getHeroTest(): Observable<HeroTest | null> {
    return this.api
      .get<{ hero_test: HeroTest | null }>('/trial/hero', undefined, this.guest())
      .pipe(map((r) => r.hero_test));
  }

  getMocks(): Observable<TrialMockInfo[]> {
    return this.api
      .get<{ mocks: TrialMockInfo[] }>('/trial/mocks', undefined, this.guest())
      .pipe(map((r) => r.mocks));
  }

  getCatalog(): Observable<TrialCatalog> {
    return this.api.get<TrialCatalog>('/trial/catalog', undefined, this.guest());
  }

  /** `test_id` is omitted from the body when absent, exactly as React did. */
  start(name: string, surname: string, testId?: number): Observable<TrialStartResponse> {
    const body: Record<string, unknown> = { name, surname };
    if (testId != null) body['test_id'] = testId;
    return this.api.post<TrialStartResponse>('/trial/start', body, undefined, this.guest());
  }

  getQuestions(token: string, moduleId: number): Observable<TrialQuestion[]> {
    return this.api.get<TrialQuestion[]>(
      `/trial/${token}/module/${moduleId}/questions`,
      undefined,
      this.guest(),
    );
  }

  submitModule(
    token: string,
    moduleId: number,
    answers: TrialAnswer[],
  ): Observable<TrialSubmitResponse> {
    return this.api.post<TrialSubmitResponse>(
      `/trial/${token}/module/${moduleId}/submit`,
      { answers },
      undefined,
      this.guest(),
    );
  }

  getResults(token: string): Observable<TrialResults> {
    return this.api.get<TrialResults>(`/trial/${token}/results`, undefined, this.guest());
  }

  /**
   * The only authenticated call: the bearer comes from the interceptor, which is where the
   * `authToken` React threaded through by hand came from too.
   */
  claim(token: string): Observable<TrialClaimResponse> {
    return this.api.post<TrialClaimResponse>(`/trial/${token}/claim`);
  }

  getReview(token: string): Observable<TrialReview> {
    return this.api.get<TrialReview>(`/trial/${token}/review`, undefined, this.guest());
  }
}

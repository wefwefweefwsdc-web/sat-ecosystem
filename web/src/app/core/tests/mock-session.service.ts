import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

/**
 * `/api/v1/mock-sessions` — one named, capped sitting of a mock test.
 *
 * A test has many sittings: "234th school" on Tuesday, "Namangan lyceum" on Wednesday, each
 * with its own code, its own seat cap and its own roster. The older single `tests.mock_code`
 * is untouched and still lives on `TestService.generateMockCode` / `updateMockStatus` — those
 * codes are already printed and posted, so they keep resolving.
 *
 * The response shapes below mirror `packages/contracts/src/mockSessions.ts`. They are
 * re-declared rather than imported because `web/` does not depend on the contracts package:
 * every other service in this folder declares its own response types the same way.
 */

export type MockSessionStatus = 'draft' | 'active' | 'closed';
export type MockParticipantStatus = 'joined' | 'started' | 'submitted' | 'no_show' | 'removed';

/** The seat cap a new sitting starts with — one school computer lab. */
export const DEFAULT_MAX_PARTICIPANTS = 30;

/** How many schools one paste can create at once; the server enforces the same number. */
export const MAX_BULK_TITLES = 500;

export interface MockSession {
  id: number;
  test_id: number;
  test_title: string;
  title: string;
  code: string;
  max_participants: number;
  seats_taken: number;
  seats_left: number;
  status: MockSessionStatus;
  scheduled_for: string | null;
  opened_at: string | null;
  closed_at: string | null;
  notes: string | null;
  created_at: string | null;
  updated_at: string | null;
  submitted_count: number;
  average_total: number | null;
}

export interface MockSessionListResponse {
  items: MockSession[];
  total: number;
}

export interface MockParticipant {
  id: number;
  user_id: number;
  display_name: string;
  attempt_id: number | null;
  status: MockParticipantStatus;
  rw_score: number | null;
  math_score: number | null;
  total_score: number | null;
  joined_at: string | null;
  submitted_at: string | null;
}

export interface MockSessionStats {
  joined: number;
  submitted: number;
  no_show: number;
  average_total: number | null;
  highest_total: number | null;
  lowest_total: number | null;
}

/** Everything one printed page needs — read off the roster, never a live join. */
export interface MockSessionReport {
  session: MockSession;
  participants: MockParticipant[];
  stats: MockSessionStats;
}

/** What a pupil sees after typing a code, before a seat is claimed. */
export interface MockSessionPreview {
  session_id: number;
  session_title: string;
  test_id: number;
  test_title: string;
  code: string;
  status: MockSessionStatus;
  max_participants: number;
  seats_taken: number;
  seats_left: number;
  scheduled_for: string | null;
  already_joined: boolean;
  /** Set once this account has handed the paper in — the code is spent. */
  already_submitted: boolean;
  display_name: string | null;
}

export interface MockSessionJoinResult extends MockSessionPreview {
  participant_id: number;
}

export interface CreateMockSessionData {
  test_id: number;
  title: string;
  max_participants: number;
  scheduled_for?: string | null;
  notes?: string | null;
  activate?: boolean;
}

export interface BulkMockSessionData {
  test_id: number;
  titles: string[];
  max_participants: number;
  scheduled_for?: string | null;
  activate?: boolean;
}

export interface UpdateMockSessionData {
  title?: string;
  max_participants?: number;
  status?: MockSessionStatus;
  scheduled_for?: string | null;
  notes?: string | null;
}

@Injectable({ providedIn: 'root' })
export class MockSessionService {
  private readonly api = inject(ApiClient);

  // --- admin ---------------------------------------------------------------

  list(testId: number, status?: MockSessionStatus): Observable<MockSessionListResponse> {
    return this.api.get<MockSessionListResponse>('/mock-sessions', {
      test_id: testId,
      status: status ?? null,
    });
  }

  create(data: CreateMockSessionData): Observable<MockSession> {
    return this.api.post<MockSession>('/mock-sessions', data);
  }

  /** One school per title, one code each, one round trip. */
  createBulk(data: BulkMockSessionData): Observable<{ created: MockSession[] }> {
    return this.api.post<{ created: MockSession[] }>('/mock-sessions/bulk', data);
  }

  get(sessionId: number): Observable<MockSession> {
    return this.api.get<MockSession>('/mock-sessions/' + sessionId);
  }

  update(sessionId: number, data: UpdateMockSessionData): Observable<MockSession> {
    return this.api.patch<MockSession>('/mock-sessions/' + sessionId, data);
  }

  /** 409 when the sitting already has a roster — close it instead. */
  remove(sessionId: number): Observable<void> {
    return this.api.delete<void>('/mock-sessions/' + sessionId);
  }

  regenerateCode(sessionId: number): Observable<MockSession> {
    return this.api.post<MockSession>('/mock-sessions/' + sessionId + '/regenerate-code');
  }

  /** Repairs `seats_taken` after a crash between claiming a seat and writing the roster row. */
  recount(sessionId: number): Observable<MockSession> {
    return this.api.post<MockSession>('/mock-sessions/' + sessionId + '/recount');
  }

  /**
   * Copies scores from any bound attempt that finished without the write-back landing.
   * Answers with how many roster rows it changed, not with the sitting.
   */
  refreshScores(sessionId: number): Observable<{ updated: number }> {
    return this.api.post<{ updated: number }>('/mock-sessions/' + sessionId + '/refresh-scores');
  }

  report(sessionId: number): Observable<MockSessionReport> {
    return this.api.get<MockSessionReport>('/mock-sessions/' + sessionId + '/report');
  }

  /** Every roster for one test, in one call — what the batch print reads. */
  reports(testId: number): Observable<{ reports: MockSessionReport[] }> {
    return this.api.get<{ reports: MockSessionReport[] }>('/mock-sessions/reports', {
      test_id: testId,
    });
  }

  closeBatch(sessionIds: number[]): Observable<{ closed: number }> {
    return this.api.post<{ closed: number }>('/mock-sessions/close-batch', {
      session_ids: sessionIds,
    });
  }

  /** Reads the gate flag; the test endpoints never carry it, so the panel asks for it here. */
  requiresSession(testId: number): Observable<{ test_id: number; requires_mock_session: boolean }> {
    return this.api.get<{ test_id: number; requires_mock_session: boolean }>(
      '/mock-sessions/settings',
      { test_id: testId },
    );
  }

  /** The per-test hard gate: with it on, a pupil with no seat cannot start the test at all. */
  setRequiresSession(
    testId: number,
    requires: boolean,
  ): Observable<{ test_id: number; requires_mock_session: boolean }> {
    return this.api.patch<{ test_id: number; requires_mock_session: boolean }>(
      '/mock-sessions/settings',
      { test_id: testId, requires_mock_session: requires },
    );
  }

  // --- student -------------------------------------------------------------

  /** Preview a code. Writes nothing, claims no seat. */
  resolve(code: string): Observable<MockSessionPreview> {
    return this.api.post<MockSessionPreview>('/mock-sessions/resolve', { code });
  }

  /** Claims the seat. 409 when the sitting is full; the server's message is shown verbatim. */
  join(code: string, displayName?: string): Observable<MockSessionJoinResult> {
    return this.api.post<MockSessionJoinResult>('/mock-sessions/join', {
      code,
      display_name: displayName,
    });
  }

  // --- roster edits --------------------------------------------------------

  /** Correct a name, or drop somebody off the sheet, before the report is printed. */
  updateParticipant(
    sessionId: number,
    participantId: number,
    data: { display_name?: string; status?: MockParticipantStatus },
  ): Observable<MockParticipant> {
    return this.api.patch<MockParticipant>(
      '/mock-sessions/' + sessionId + '/participants/' + participantId,
      data,
    );
  }
}

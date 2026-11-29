import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

export type LeaderboardSort = 'score' | 'points' | 'streak';

export interface LeaderboardEntry {
  rank: number;
  user_id: number;
  user_name: string;
  avatar_url: string | null;
  level: number;
  total_points: number;
  average_score: number;
  tests_taken: number;
  current_streak: number;
}

export interface LeaderboardResponse {
  leaderboard: LeaderboardEntry[];
  my_rank: number | null;
  sort_by: string;
}

/** Port of frontend/src/services/leaderboard.ts — the board itself. */
@Injectable({ providedIn: 'root' })
export class LeaderboardService {
  private readonly api = inject(ApiClient);

  get(sortBy: LeaderboardSort = 'score'): Observable<LeaderboardResponse> {
    return this.api.get<LeaderboardResponse>('/analytics/leaderboard', { sort_by: sortBy });
  }
}

export interface TelegramConnectCode {
  code: string;
  expires_in_minutes: number;
  bot_url: string;
}

/**
 * The other half of frontend/src/services/leaderboard.ts: linking a Telegram account, which
 * is how the platform sends study reminders.
 */
@Injectable({ providedIn: 'root' })
export class TelegramService {
  private readonly api = inject(ApiClient);

  status(): Observable<{ connected: boolean }> {
    return this.api.get<{ connected: boolean }>('/telegram/status');
  }

  requestCode(): Observable<TelegramConnectCode> {
    return this.api.post<TelegramConnectCode>('/telegram/connect/request');
  }

  disconnect(): Observable<{ ok: boolean }> {
    return this.api.delete<{ ok: boolean }>('/telegram/connect');
  }
}

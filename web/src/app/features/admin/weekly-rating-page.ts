import { Component } from '@angular/core';
import { WeeklyRatingBoard } from '../shared/weekly-rating-board';

/**
 * `/admin/weekly-rating` — the homework rating across every pupil, or one group from the picker:
 * homeworks done and vocabulary quizzes passed in a week, a month or chosen dates, ranked.
 * (The path keeps its old name so bookmarks still work.)
 */
@Component({
  selector: 'app-admin-weekly-rating-page',
  imports: [WeeklyRatingBoard],
  host: { class: 'block space-y-6' },
  template: `
    <div>
      <h1 class="text-2xl font-bold tracking-tight">Uy vazifa reytingi</h1>
      <p class="mt-1 text-sm text-muted-foreground">
        Har bir o'quvchi tanlangan davrda — hafta, oy yoki o'zingiz tanlagan kunlarda — nechta uy
        vazifasi bajargani va nechta lug'at testidan o'tgani.
      </p>
    </div>
    <app-weekly-rating-board source="admin" />
  `,
})
export class AdminWeeklyRatingPage {}

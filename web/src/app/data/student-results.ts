/**
 * Real College Board score reports, already published with these students' names
 * on the public landing page. The scans live in `public/results/`.
 *
 * Shared rather than duplicated: the landing page and the upgrade modal both
 * quote these numbers, and two hand-maintained copies would drift the moment a
 * new result is added. **Every entry must correspond to an actual score report**
 * — this is the claim the pricing sits on, so nothing goes in here unverified.
 *
 * Note the scans are five different sizes and aspect ratios, so they can't be
 * cropped to a uniform thumbnail; quote the scores, or show a scan in full.
 */
export interface StudentResult {
  name: string;
  score: number;
  math: number;
  ebrw: number;
  note: string;
  /** Accent used by the landing page's result cards. */
  color: string;
  photo: string;
}

export const STUDENT_RESULTS: StudentResult[] = [
  {
    name: 'Timur R Nailev',
    score: 1500,
    math: 780,
    ebrw: 720,
    note: 'SAT October 2023',
    color: '#00356B',
    photo: '/results/timur_oct2023.jpg',
  },
  {
    name: 'Timur R Nailev',
    score: 1450,
    math: 800,
    ebrw: 650,
    note: 'SAT August 2023',
    color: '#0891b2',
    photo: '/results/timur_aug2023.jpg',
  },
  {
    name: 'Bekzod Kambaraliev',
    score: 1450,
    math: 760,
    ebrw: 690,
    note: 'SAT December 2024',
    color: '#059669',
    photo: '/results/bekzod.jpg',
  },
  {
    name: "O'quvchimiz",
    score: 1430,
    math: 800,
    ebrw: 630,
    note: 'SAT December 2025',
    color: '#0B4A8F',
    photo: '/results/anon_dec2025.jpg',
  },
  {
    name: 'Shahruza Azamatova',
    score: 1400,
    math: 790,
    ebrw: 610,
    note: 'SAT August 2025',
    color: '#d97706',
    photo: '/results/shahruza.jpg',
  },
];

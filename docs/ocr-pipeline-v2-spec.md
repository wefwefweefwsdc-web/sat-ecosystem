# OCR Pipeline v2 + Review UX Redesign

## Status: SPEC (not yet implemented)
## Date: 2026-03-29

---

## Why: Current Problems

### Pipeline Problems
1. **Cross-page questions get split** — Phase 1 thumbnail classification misses passage-to-question links, so passages on page N are lost when questions on page N+1 are extracted independently
2. **No answer/explanation generation** — answers come from OCR only (whatever's visible on the page). No reasoning step. Questions without inline answer keys arrive with `needs_answer=true` and no explanation
3. **Question numbering lost** — PDF's printed question numbers (e.g., "Question 12") are read by Gemini but never stored in the DB. Review UI shows array index instead
4. **Domain string mismatch** — extraction prompt says `problem_solving_and_data_analysis`, but `_map_domain()` expects `problem_solving_data_analysis`. All PSDA questions get `domain=None`
5. **Phase 3 is fully sequential** — repair calls run one-by-one. 20 repairs = 20 sequential API calls
6. **Hardcoded Semaphore(5)** ignores `settings.ocr_extract_concurrency`
7. **New httpx client per API call** — TCP overhead on every request
8. **Triple render** (1x + 3x + 2x) all held in memory — 200-400MB for a 50-page PDF
9. **Dead `ocr_service.py`** still used by retry tasks (different LLM stack than main pipeline)

### Review UX Problems
1. **200-question hard cap** — `page_size: 200` is hardcoded. Jobs with more questions silently miss the overflow
2. **Can't edit correct_answer** — if OCR misreads the answer letter, there's no UI to fix it
3. **No visual distinction between clean and flagged questions** in the dot navigator — both show as gray
4. **Edit-then-approve loses data** — clicking Approve/Reject buttons while in edit mode doesn't flush the draft
5. **No undo** for approve/reject decisions
6. **No navigation to created test** after import — user must manually find it
7. **No filtering** — can't filter to "needs attention" / "missing passage" / "low confidence"
8. **No bulk "regenerate answers"** — can't re-run answer generation for selected questions
9. **BulkActionsMenu component is dead code** — exists but not used
10. **PassageCard not wired in** — has full approve/reject/edit but never rendered
11. **No mobile/tablet support** — fixed 50/50 split with no responsive breakpoints

---

## Model Strategy

### A/B test first: `gemini-3.1-flash-lite-preview` vs `gemini-3-flash-preview`

Before committing, run both models on 5 sample SAT pages and compare:
- Text accuracy (especially math notation, LaTeX, small fonts)
- Option extraction (A/B/C/D correctly separated)
- Passage completeness
- Handling of watermarks (@DSATuz overlay)

### Planned model assignment

| Phase | Model | Thinking | Resolution | Why |
|---|---|---|---|---|
| Extraction (OCR) | `gemini-3-flash-preview` or `gemini-3.1-flash-lite-preview` (based on A/B test) | OFF | HIGH for math, MEDIUM for text | Best vision at reasonable cost |
| Answer generation | `gemini-3-flash-preview` | MEDIUM | N/A (text only) | Needs reasoning for math |
| Quick validation | `gemini-2.5-flash-lite` | OFF | N/A | Cheap text-only checks |

### Cost per test (200 questions, 50 pages)

| Configuration | Extraction | Answers | Total |
|---|---|---|---|
| gemini-3-flash (real-time) | ~$0.15 | ~$0.66 | ~$0.81 |
| gemini-3-flash (batch, 50% off) | ~$0.08 | ~$0.33 | ~$0.41 |
| gemini-3.1-flash-lite (real-time) | ~$0.08 | ~$0.66 (still use 3-flash) | ~$0.74 |
| gemini-3.1-flash-lite (batch) | ~$0.04 | ~$0.33 | ~$0.37 |

---

## Pipeline v2: Architecture

```
UPLOAD
  │
  ▼
RENDER (single pass)
  ├── 2.5x render per page (JPEG)
  ├── Direct text extraction (PyMuPDF)
  ├── Store page images in DB
  └── Detect math pages (heuristic: has equations/graphs)
  │
  ▼
PHASE 1: EXTRACT (sliding window, parallel)
  ├── Model: gemini-3-flash or 3.1-flash-lite
  ├── Thinking: OFF
  ├── Resolution: HIGH (math pages) / MEDIUM (text pages)
  ├── Context cache: system prompt + schema cached 1hr
  ├── Windows: [1,2,3], [3,4,5], [5,6,7], ...
  │   └── overlap=1 page, window_size=3
  ├── Concurrency: Semaphore(settings.ocr_extract_concurrency) — default 15
  ├── Shared httpx.AsyncClient for all requests
  └── Output: list of question dicts with pdf_question_number
  │
  ▼
PHASE 2: DEDUP + MERGE (local, no API)
  ├── Group questions by pdf_question_number
  ├── For each group, keep the version with:
  │   ├── Longest passage_text (most complete)
  │   ├── All 4 options present
  │   ├── Highest confidence score
  │   └── Best figures/bbox data
  ├── Deduplicate identical passages across questions
  └── Output: deduplicated question list with correct numbering
  │
  ▼
PHASE 3: ANSWER + EXPLAIN (parallel)
  ├── Model: gemini-3-flash-preview
  ├── Thinking: MEDIUM (thinkingLevel or thinkingBudget=4096)
  ├── For EACH question (parallel, Semaphore(15)):
  │   ├── Input: question_text + passage_text + options
  │   ├── Prompt: "You are an expert SAT tutor..."
  │   │   ├── Solve the question step by step
  │   │   ├── Explain WHY the correct answer is correct
  │   │   ├── Explain WHY each wrong answer is wrong
  │   │   ├── Classify domain and difficulty
  │   │   └── Assign skill_tags
  │   └── Output schema: {correct_answer, explanation, difficulty, domain, skill_tags}
  └── Questions that already have answers from OCR: verify, don't regenerate
  │
  ▼
PHASE 4: VALIDATE (local, parallel)
  ├── Structural checks (options, LaTeX balance, passage presence)
  ├── Answer verification: does correct_answer match an option ID?
  ├── Domain mapping with FIXED string matching
  ├── Auto-approve: confidence > 0.95 AND no validation errors AND has answer
  └── Flag: low confidence, missing passage, ambiguous answer
  │
  ▼
PERSIST TO DB
  ├── Store pdf_question_number (new column)
  ├── Store shared passages (deduplicated)
  ├── Sanitize all text (null bytes, etc.)
  └── Set initial review_status based on auto-approve
```

### Sliding Window Detail

For a 50-page PDF:
```
Window  1: pages [1, 2, 3]     → extract
Window  2: pages [3, 4, 5]     → extract
Window  3: pages [5, 6, 7]     → extract
...
Window 25: pages [49, 50]      → extract (last window may be smaller)
```

Each window sends 3 high-res page images + OCR text to Gemini. A question that spans pages 4-5 will appear in Window 2 (pages 3,4,5) with full context.

Dedup then merges: if question #12 appears in both Window 5 and Window 6, we keep the one with the more complete passage and all options.

### Answer Generation Prompt

```
You are an expert SAT tutor who has helped thousands of students score 1500+.

## Task
Solve the following SAT question. Show your reasoning step by step.

## Question
{question_text}

## Passage (if applicable)
{passage_text}

## Answer Choices
A. {option_a}
B. {option_b}
C. {option_c}
D. {option_d}

## Instructions
1. Read the question and passage carefully
2. Work through the problem step by step
3. Select the correct answer
4. Explain WHY the correct answer is right (2-3 sentences)
5. Briefly explain why EACH wrong answer is wrong (1 sentence each)
6. Classify the difficulty (easy/medium/hard) based on SAT norms
7. Classify the domain (choose one):
   - Math: algebra, advanced_math, problem_solving_data_analysis, geometry_trigonometry
   - R&W: craft_and_structure, information_and_ideas, expression_of_ideas, standard_english_conventions
8. Assign 1-3 skill tags (e.g., "linear-equations", "vocabulary-in-context")

Return JSON matching the provided schema.
```

---

## Review UX v2: Redesign

### Layout: Three-column responsive

```
┌─────────────────────────────────────────────────────────────┐
│  Progress Bar (approved/rejected/pending/flagged)           │
├───────────┬──────────────────────┬──────────────────────────┤
│           │                      │                          │
│ Question  │   PDF Page Viewer    │  Question Detail Panel   │
│ List      │   (zoomable)         │  (view/edit/approve)     │
│ (sidebar) │                      │                          │
│           │                      │                          │
│ - filters │                      │  - question text         │
│ - search  │                      │  - passage               │
│ - status  │                      │  - options (editable)    │
│ - badges  │                      │  - correct answer (!)    │
│           │                      │  - explanation           │
│           │                      │  - confidence            │
│           │                      │  - domain / difficulty   │
│           │                      │  - approve/reject/edit   │
│           │                      │                          │
├───────────┴──────────────────────┴──────────────────────────┤
│  Keyboard shortcuts bar                                     │
└─────────────────────────────────────────────────────────────┘
```

On tablet: collapse question list to a top dropdown
On mobile: stack vertically (PDF → detail, no sidebar)

### Question List Sidebar (replaces dot navigator)

```
┌─────────────────────┐
│ 🔍 Search...        │
│ Filter: All ▾       │
│   ☐ Needs attention │
│   ☐ Missing answer  │
│   ☐ Missing passage │
│   ☐ Low confidence  │
├─────────────────────┤
│ ● Q1  ✓ approved    │
│ ● Q2  ✓ approved    │
│ ◉ Q3  ⚠ no answer   │  ← yellow = needs attention
│ ● Q4  ✓ approved    │
│ ◉ Q5  ⚠ low conf    │
│ ● Q6  ✗ rejected    │
│ ● Q7  ✓ approved    │
│ ...                 │
│ ◉ Q63 ⚠ no passage  │
│ ...                 │
└─────────────────────┘
```

- Scrollable list instead of 200 dots
- Each item shows: question number (from PDF), status icon, first few words of question
- Color coding: green=approved, red=rejected, yellow=needs attention, gray=pending
- Click to navigate, J/K keyboard nav scrolls the list too
- Filter buttons at top to show only flagged questions
- Counter badge: "12 need attention"

### Detail Panel Improvements

1. **Editable correct_answer** — dropdown or radio buttons for A/B/C/D
2. **"Regenerate Answer" button** — re-runs Phase 3 for this question only
3. **"Regenerate from PDF" button** — re-runs Phase 1 extraction with wider window
4. **LaTeX preview** — live preview as you type in question_text/options
5. **Validation issues** shown inline next to the field that has the problem
6. **Undo last action** — keep a local undo stack for approve/reject
7. **Domain/difficulty dropdowns** — editable, not just display
8. **Skill tags** — editable tag chips

### Bulk Actions (top bar)

- "Auto-approve all valid" — approve questions with confidence > 0.95, all fields present, no validation errors
- "Regenerate all answers" — re-run Phase 3 for all questions (or selected)
- "Regenerate missing passages" — re-extract flagged questions with wider page window
- "Approve selected" / "Reject selected" — multi-select from sidebar

### Progress Bar Enhancement

```
┌──────────────────────────────────────────────────────┐
│ ████████████░░░░░░░░░░░░░░░░  45/200 reviewed       │
│ 🟢 38 approved  🔴 3 rejected  🟡 12 need attention  │
│ ⬜ 147 pending                                        │
└──────────────────────────────────────────────────────┘
```

Clicking "12 need attention" filters the sidebar to flagged questions only.

---

## Database Changes

### New column: `ExtractedQuestion.pdf_question_number`

```python
# In app/models/ocr.py
pdf_question_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
```

Migration:
```python
op.add_column('extracted_questions', sa.Column('pdf_question_number', sa.Integer(), nullable=True))
```

### Passage deduplication

Instead of storing passage_text on every question, create a shared passage reference:
- Questions with identical passage_text share one `ExtractedPassage` row
- `ExtractedQuestion.passage_id` FK replaces inline `passage_text` for the import step
- Review UI still shows passage_text inline (joined from the passage)

---

## Implementation Phases

### Phase A: Quick Wins (1 session, ship today)
- [ ] Fix domain string mismatch in `_map_domain()`
- [ ] Use shared httpx.AsyncClient (one per pipeline run)
- [ ] Read semaphore from `settings.ocr_extract_concurrency`
- [ ] Add `pdf_question_number` column + migration
- [ ] Store question_number from extraction in DB
- [ ] Fix `GEMINI_COSTS` dictionary to match real pricing
- [ ] Make correct_answer editable in ReviewQuestionPanel
- [ ] Remove 200-question hard cap (use pagination or fetch all)

### Phase B: Pipeline v2 Core (1-2 sessions)
- [ ] Implement sliding window extraction (replace Phase 1 + Phase 2)
- [ ] Implement dedup/merge logic
- [ ] Single render pass (2.5x, not triple)
- [ ] Context caching for system prompt
- [ ] Parallel Phase 3 (answer generation with thinking)
- [ ] Updated extraction prompt with correct domain strings
- [ ] Answer generation prompt with step-by-step reasoning
- [ ] Auto-approve logic in validation

### Phase C: Review UX Redesign (1-2 sessions)
- [ ] Replace dot navigator with question list sidebar
- [ ] Add filters (needs attention, missing answer, etc.)
- [ ] Add correct_answer editing (radio/dropdown)
- [ ] Add "Regenerate Answer" per-question button
- [ ] Add domain/difficulty/skill_tags editing
- [ ] Add undo for approve/reject
- [ ] LaTeX preview in edit mode
- [ ] Responsive layout (tablet/mobile)
- [ ] Progress bar with clickable filter badges
- [ ] Navigate to created test after import

### Phase D: Advanced Optimizations (optional)
- [ ] Batch API integration for bulk processing
- [ ] Per-part media resolution (HIGH for math pages, MEDIUM for text)
- [ ] A/B model benchmarking script
- [ ] WebSocket → Redis pub/sub for progress
- [ ] Remove dead `ocr_service.py` code
- [ ] Passage deduplication in DB

---

## Gemini API Configuration Reference

### Context Caching
```python
cache = client.caches.create(
    model="gemini-3-flash-preview",
    config={
        "system_instruction": SYSTEM_PROMPT,
        "contents": [{"role": "user", "parts": [{"text": EXTRACTION_PROMPT}]}],
        "ttl": "3600s",
    }
)
# 90% discount on cached prefix tokens
```

### Batch API
```python
batch_job = client.batches.create(
    model="gemini-3-flash-preview",
    src=inline_requests,  # list of GenerateContentRequest dicts
    config={"display_name": "sat-answers"}
)
# 50% discount, async processing, 48hr expiry
```

### Thinking Configuration
```python
# Gemini 3.x models:
"thinkingConfig": {"thinkingLevel": "MEDIUM"}  # minimal/low/medium/high

# Gemini 2.5 models:
"thinkingConfig": {"thinkingBudget": 4096}  # 0=off, 128-32768
```

### Media Resolution
```python
# Global (all images in request):
"mediaResolution": "MEDIA_RESOLUTION_HIGH"

# Per-part (Gemini 3 only, v1alpha API):
{"inlineData": {...}, "mediaResolution": {"level": "MEDIA_RESOLUTION_HIGH"}}
```

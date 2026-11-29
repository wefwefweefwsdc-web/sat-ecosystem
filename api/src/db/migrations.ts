/**
 * Verbatim port of the `migrations` list in backend/migrate.py (110 steps), plus the four
 * statements FastAPI ran from its own startup hook instead of from migrate.py (main.py:100-130).
 * Those were never part of the migration list, so on a database that had not met the old app
 * they would simply never have been created; they belong here now that nothing else runs.
 * A leading `__AUTOCOMMIT__:` marks a statement that must run outside a transaction.
 *
 * No longer quite verbatim: one back-fill was removed. See the REMOVED note below the
 * trial_attempts constraints — it rewrote admin switches on every boot.
 */
export const MIGRATIONS: readonly string[] = [
  `
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
            id          SERIAL PRIMARY KEY,
            token       VARCHAR(64) UNIQUE NOT NULL,
            user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at  TIMESTAMPTZ NOT NULL,
            used_at     TIMESTAMPTZ,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_prt_token ON password_reset_tokens(token)`,
  `CREATE INDEX IF NOT EXISTS ix_prt_user_id ON password_reset_tokens(user_id)`,
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS is_mock BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS mock_code VARCHAR(20)`,
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS mock_status VARCHAR(20)`,
  `
        UPDATE tests SET mock_code = NULL
        WHERE mock_code IS NOT NULL
          AND id NOT IN (
            SELECT MIN(id) FROM tests WHERE mock_code IS NOT NULL GROUP BY mock_code
          )
        `,
  `CREATE UNIQUE INDEX IF NOT EXISTS ix_tests_mock_code ON tests(mock_code) WHERE mock_code IS NOT NULL`,
  `
        CREATE TABLE IF NOT EXISTS courses (
            id          SERIAL PRIMARY KEY,
            title       VARCHAR(255) NOT NULL,
            description TEXT,
            cover_color VARCHAR(20) NOT NULL DEFAULT '#4F46E5',
            order_index INTEGER NOT NULL DEFAULT 0,
            is_published BOOLEAN NOT NULL DEFAULT true,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `
        CREATE TABLE IF NOT EXISTS course_topics (
            id          SERIAL PRIMARY KEY,
            course_id   INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
            title       VARCHAR(255) NOT NULL,
            description TEXT,
            order_index INTEGER NOT NULL DEFAULT 0,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_course_topics_course_id ON course_topics(course_id)`,
  `
        CREATE TABLE IF NOT EXISTS topic_lessons (
            id               SERIAL PRIMARY KEY,
            topic_id         INTEGER NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
            title            VARCHAR(255) NOT NULL,
            video_url        VARCHAR(500),
            description      TEXT,
            duration_minutes INTEGER,
            order_index      INTEGER NOT NULL DEFAULT 0,
            is_published     BOOLEAN NOT NULL DEFAULT true,
            created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_topic_lessons_topic_id ON topic_lessons(topic_id)`,
  `
        CREATE TABLE IF NOT EXISTS homework_pool (
            id          SERIAL PRIMARY KEY,
            topic_id    INTEGER NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
            question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
            order_index INTEGER NOT NULL DEFAULT 0
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_homework_pool_topic_id ON homework_pool(topic_id)`,
  `CREATE INDEX IF NOT EXISTS ix_homework_pool_question_id ON homework_pool(question_id)`,
  `
        CREATE TABLE IF NOT EXISTS homework_attempts (
            id               SERIAL PRIMARY KEY,
            user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            topic_id         INTEGER NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
            started_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            completed_at     TIMESTAMPTZ,
            score_correct    INTEGER,
            score_total      INTEGER,
            question_ids_used JSONB NOT NULL DEFAULT '[]'
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_homework_attempts_user_id ON homework_attempts(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_homework_attempts_topic_id ON homework_attempts(topic_id)`,
  `
        CREATE TABLE IF NOT EXISTS homework_answers (
            id          SERIAL PRIMARY KEY,
            attempt_id  INTEGER NOT NULL REFERENCES homework_attempts(id) ON DELETE CASCADE,
            question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
            user_answer VARCHAR(500),
            is_correct  BOOLEAN NOT NULL DEFAULT false
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_homework_answers_attempt_id ON homework_answers(attempt_id)`,
  `
        CREATE TABLE IF NOT EXISTS course_enrollments (
            id                  SERIAL PRIMARY KEY,
            user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            course_id           INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
            enrolled_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            enrolled_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            UNIQUE(user_id, course_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_course_enrollments_user_id ON course_enrollments(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_course_enrollments_course_id ON course_enrollments(course_id)`,
  `
        CREATE TABLE IF NOT EXISTS lesson_completions (
            id          SERIAL PRIMARY KEY,
            user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            lesson_id   INTEGER NOT NULL REFERENCES topic_lessons(id) ON DELETE CASCADE,
            completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(user_id, lesson_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_lesson_completions_user_id ON lesson_completions(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_lesson_completions_lesson_id ON lesson_completions(lesson_id)`,
  `ALTER TABLE courses ADD COLUMN IF NOT EXISTS cover_image_url TEXT`,
  `
        CREATE TABLE IF NOT EXISTS vocabulary_books (
            id          SERIAL PRIMARY KEY,
            title       VARCHAR(255) NOT NULL,
            description TEXT,
            cover_color VARCHAR(20) NOT NULL DEFAULT '#4F46E5',
            order_index INTEGER NOT NULL DEFAULT 0,
            is_published BOOLEAN NOT NULL DEFAULT true,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `
        CREATE TABLE IF NOT EXISTS vocabulary_sets (
            id          SERIAL PRIMARY KEY,
            book_id     INTEGER NOT NULL REFERENCES vocabulary_books(id) ON DELETE CASCADE,
            title       VARCHAR(255) NOT NULL,
            order_index INTEGER NOT NULL DEFAULT 0,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_vocabulary_sets_book_id ON vocabulary_sets(book_id)`,
  `
        CREATE TABLE IF NOT EXISTS vocabulary_words (
            id              SERIAL PRIMARY KEY,
            set_id          INTEGER NOT NULL REFERENCES vocabulary_sets(id) ON DELETE CASCADE,
            word            VARCHAR(255) NOT NULL,
            definition      TEXT NOT NULL,
            example_sentence TEXT,
            part_of_speech  VARCHAR(50),
            order_index     INTEGER NOT NULL DEFAULT 0
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_vocabulary_words_set_id ON vocabulary_words(set_id)`,
  `
        CREATE TABLE IF NOT EXISTS vocabulary_progress (
            id              SERIAL PRIMARY KEY,
            user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            set_id          INTEGER NOT NULL REFERENCES vocabulary_sets(id) ON DELETE CASCADE,
            words_mastered  JSONB NOT NULL DEFAULT '{}',
            last_studied_at TIMESTAMPTZ,
            UNIQUE(user_id, set_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_vocabulary_progress_user_id ON vocabulary_progress(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_vocabulary_progress_set_id ON vocabulary_progress(set_id)`,
  `ALTER TABLE test_modules ADD COLUMN IF NOT EXISTS explanation_video_url VARCHAR(500)`,
  `ALTER TABLE questions ADD COLUMN IF NOT EXISTS explanation_video_start_seconds INTEGER`,
  `
        CREATE TABLE IF NOT EXISTS math_vocab_units (
            id          SERIAL PRIMARY KEY,
            title       VARCHAR(255) NOT NULL,
            order_index INTEGER NOT NULL DEFAULT 0,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `
        CREATE TABLE IF NOT EXISTS math_vocab_words (
            id              SERIAL PRIMARY KEY,
            unit_id         INTEGER NOT NULL REFERENCES math_vocab_units(id) ON DELETE CASCADE,
            word            VARCHAR(255) NOT NULL,
            definition      TEXT NOT NULL,
            example_sentence TEXT,
            part_of_speech  VARCHAR(50),
            order_index     INTEGER NOT NULL DEFAULT 0
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_math_vocab_words_unit_id ON math_vocab_words(unit_id)`,
  `
        CREATE TABLE IF NOT EXISTS math_vocab_attempts (
            id               SERIAL PRIMARY KEY,
            user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            unit_id          INTEGER NOT NULL REFERENCES math_vocab_units(id) ON DELETE CASCADE,
            score_correct    INTEGER NOT NULL DEFAULT 0,
            score_total      INTEGER NOT NULL DEFAULT 0,
            question_ids_used JSONB NOT NULL DEFAULT '[]',
            answers          JSONB NOT NULL DEFAULT '{}',
            completed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_math_vocab_attempts_user_id ON math_vocab_attempts(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_math_vocab_attempts_unit_id ON math_vocab_attempts(unit_id)`,
  `
        CREATE TABLE IF NOT EXISTS qr_codes (
            id              SERIAL PRIMARY KEY,
            slug            VARCHAR(100) UNIQUE NOT NULL,
            title           VARCHAR(255) NOT NULL,
            destination_url TEXT NOT NULL,
            scan_count      INTEGER NOT NULL DEFAULT 0,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_qr_codes_slug ON qr_codes(slug)`,
  `
        CREATE TABLE IF NOT EXISTS drill_attempts (
            id               SERIAL PRIMARY KEY,
            user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            total_questions  INTEGER NOT NULL,
            correct_count    INTEGER NOT NULL,
            accuracy         FLOAT NOT NULL,
            section          VARCHAR(50),
            difficulty       VARCHAR(20),
            domain_breakdown JSONB,
            completed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_drill_attempts_id ON drill_attempts(id)`,
  `CREATE INDEX IF NOT EXISTS ix_drill_attempts_user_id ON drill_attempts(user_id)`,
  `
        CREATE TABLE IF NOT EXISTS teacher_groups (
            id                   SERIAL PRIMARY KEY,
            teacher_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            course_id            INTEGER REFERENCES courses(id) ON DELETE SET NULL,
            name                 VARCHAR(255) NOT NULL,
            description          TEXT,
            invite_code          VARCHAR(8) UNIQUE NOT NULL,
            sat_exam_date        DATE,
            schedule_days        JSONB NOT NULL DEFAULT '[]',
            lessons_per_week     INTEGER NOT NULL DEFAULT 2,
            unlocked_lesson_count INTEGER NOT NULL DEFAULT 0,
            is_active            BOOLEAN NOT NULL DEFAULT true,
            created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_teacher_groups_teacher_id ON teacher_groups(teacher_id)`,
  `
        CREATE TABLE IF NOT EXISTS group_lessons (
            id             SERIAL PRIMARY KEY,
            group_id       INTEGER NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
            name           VARCHAR(255) NOT NULL,
            lesson_order   INTEGER NOT NULL,
            scheduled_date DATE,
            is_conducted   BOOLEAN NOT NULL DEFAULT false,
            is_unlocked    BOOLEAN NOT NULL DEFAULT false,
            notes          TEXT,
            created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(group_id, lesson_order)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_group_lessons_group_id ON group_lessons(group_id)`,
  `
        CREATE TABLE IF NOT EXISTS group_enrollments (
            id          SERIAL PRIMARY KEY,
            group_id    INTEGER NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
            student_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            is_active   BOOLEAN NOT NULL DEFAULT true,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(group_id, student_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_group_enrollments_group_id ON group_enrollments(group_id)`,
  `CREATE INDEX IF NOT EXISTS ix_group_enrollments_student_id ON group_enrollments(student_id)`,
  `
        CREATE TABLE IF NOT EXISTS user_reports (
            id          SERIAL PRIMARY KEY,
            user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            subject     VARCHAR(255) NOT NULL,
            message     TEXT NOT NULL,
            status      VARCHAR(20) NOT NULL DEFAULT 'open',
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_user_reports_user_id ON user_reports(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_user_reports_status ON user_reports(status)`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS personal_code VARCHAR(8)`,
  `ALTER TABLE teacher_groups DROP COLUMN IF EXISTS invite_code`,
  `
        CREATE TABLE IF NOT EXISTS group_test_access (
            id          SERIAL PRIMARY KEY,
            group_id    INTEGER NOT NULL,
            test_id     INTEGER NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(group_id, test_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_group_test_access_group_id ON group_test_access(group_id)`,
  `CREATE INDEX IF NOT EXISTS ix_group_test_access_test_id ON group_test_access(test_id)`,
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS in_mock_course BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE courses ADD COLUMN IF NOT EXISTS is_mock_course BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE questions ADD COLUMN IF NOT EXISTS is_official BOOLEAN NOT NULL DEFAULT false`,
  `
        CREATE TABLE IF NOT EXISTS group_course_links (
            id                    SERIAL PRIMARY KEY,
            group_id              INTEGER NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
            course_id             INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
            unlocked_lesson_count INTEGER NOT NULL DEFAULT 0,
            created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(group_id, course_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_group_course_links_group_id ON group_course_links(group_id)`,
  `CREATE INDEX IF NOT EXISTS ix_group_course_links_course_id ON group_course_links(course_id)`,
  `ALTER TABLE courses ADD COLUMN IF NOT EXISTS is_book_course BOOLEAN NOT NULL DEFAULT false`,
  `
        CREATE TABLE IF NOT EXISTS book_units (
            id          SERIAL PRIMARY KEY,
            topic_id    INTEGER NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
            title       VARCHAR(255) NOT NULL,
            description TEXT,
            order_index INTEGER NOT NULL DEFAULT 0,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_book_units_topic_id ON book_units(topic_id)`,
  `
        CREATE TABLE IF NOT EXISTS book_lessons (
            id               SERIAL PRIMARY KEY,
            unit_id          INTEGER NOT NULL REFERENCES book_units(id) ON DELETE CASCADE,
            title            VARCHAR(255) NOT NULL,
            difficulty       VARCHAR(10) NOT NULL DEFAULT 'easy',
            video_url        VARCHAR(500),
            text_content     TEXT,
            order_index      INTEGER NOT NULL DEFAULT 0,
            is_published     BOOLEAN NOT NULL DEFAULT true,
            created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_book_lessons_unit_id ON book_lessons(unit_id)`,
  `
        CREATE TABLE IF NOT EXISTS book_lesson_completions (
            id           SERIAL PRIMARY KEY,
            user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            lesson_id    INTEGER NOT NULL REFERENCES book_lessons(id) ON DELETE CASCADE,
            completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(user_id, lesson_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_book_lesson_completions_user_id ON book_lesson_completions(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_book_lesson_completions_lesson_id ON book_lesson_completions(lesson_id)`,
  `
        CREATE TABLE IF NOT EXISTS book_unit_pool (
            id          SERIAL PRIMARY KEY,
            unit_id     INTEGER NOT NULL REFERENCES book_units(id) ON DELETE CASCADE,
            question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
            order_index INTEGER NOT NULL DEFAULT 0
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_book_unit_pool_unit_id ON book_unit_pool(unit_id)`,
  `ALTER TABLE book_lessons ADD COLUMN IF NOT EXISTS task_json TEXT`,
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS is_hero_test BOOLEAN NOT NULL DEFAULT false`,
  `
        CREATE TABLE IF NOT EXISTS trial_attempts (
            id            SERIAL PRIMARY KEY,
            token         VARCHAR(64) NOT NULL,
            test_id       INTEGER,
            guest_name    VARCHAR(100) NOT NULL,
            guest_surname VARCHAR(100) NOT NULL,
            user_id       INTEGER,
            modules_done  JSONB NOT NULL DEFAULT '[]',
            all_answers   JSONB NOT NULL DEFAULT '{}',
            score_data    JSONB,
            status        VARCHAR(20) NOT NULL DEFAULT 'in_progress',
            created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            finished_at   TIMESTAMPTZ
        )
        `,
  `CREATE UNIQUE INDEX IF NOT EXISTS ix_trial_attempts_token ON trial_attempts(token)`,
  `CREATE INDEX IF NOT EXISTS ix_trial_attempts_user_id ON trial_attempts(user_id)`,
  `
        DO $$ BEGIN
            ALTER TABLE trial_attempts
                ADD CONSTRAINT trial_attempts_test_id_fkey
                FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE SET NULL;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
        `,
  `
        DO $$ BEGIN
            ALTER TABLE trial_attempts
                ADD CONSTRAINT trial_attempts_user_id_fkey
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
        `,
  // REMOVED. It used to read:
  //     UPDATE tests SET is_mock = false, in_mock_course = true, is_published = true
  //      WHERE LOWER(title) LIKE 'mock%'
  // Every statement in this file runs on every boot (Dockerfile:90), and all three of those
  // columns are switches an admin flips by hand in the Test Builder: Publish
  // (test-builder-page.ts:412), Mock Course Folder (:524) and Enable Mock Mode (:562). So every
  // deploy quietly undid the admin's work on any test named "Mock ...". Turning is_mock back off
  // is what made the sitting code and the sittings list disappear: the whole block is behind
  // `@if (isMock())` at test-builder-page.ts:565, so one wiped boolean hides all of it while the
  // mock_code, mock_status and mock_sessions rows sit there intact — which is why re-enabling the
  // switch brought the same codes straight back.
  // Deleting it changes no row today: the last boot already set in_mock_course and is_published
  // true on every matching row, and those values stay. What stops is the nightly undo.
  // The note above `requires_mock_session` further down this file is the scar from this statement
  // — a whole column was added because is_mock could not be trusted to survive a deploy.
  `
        CREATE TABLE IF NOT EXISTS payment_orders (
            id                    SERIAL PRIMARY KEY,
            user_id               INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            days                  INTEGER NOT NULL,
            amount_tiyin          INTEGER NOT NULL,
            status                VARCHAR(20) NOT NULL DEFAULT 'pending',
            payme_transaction_id  VARCHAR(255),
            payme_state           INTEGER,
            created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_payment_orders_user_id ON payment_orders(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_payment_orders_payme_tid ON payment_orders(payme_transaction_id)`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS payme_create_time_ms BIGINT`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS payme_perform_time_ms BIGINT`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS payme_cancel_time_ms BIGINT`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS payme_cancel_reason INTEGER`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS discount_tiyin INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS plan subscriptionplan NOT NULL DEFAULT 'BASIC'::subscriptionplan`,
  `
        CREATE TABLE IF NOT EXISTS promo_codes (
            id                  SERIAL PRIMARY KEY,
            code                VARCHAR(64) UNIQUE NOT NULL,
            description         VARCHAR(255),
            discount_percent    INTEGER NOT NULL,
            expires_at          TIMESTAMPTZ,
            is_active           BOOLEAN NOT NULL DEFAULT TRUE,
            used_by_user_id     INTEGER REFERENCES users(id),
            used_at             TIMESTAMPTZ,
            created_by_user_id  INTEGER NOT NULL REFERENCES users(id),
            created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_promo_codes_code ON promo_codes(code)`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS promo_code_id INTEGER REFERENCES promo_codes(id)`,
  `
        CREATE TABLE IF NOT EXISTS user_test_access (
            id          SERIAL PRIMARY KEY,
            user_id     INTEGER NOT NULL,
            test_id     INTEGER NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(user_id, test_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_user_test_access_user_id ON user_test_access(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_user_test_access_test_id ON user_test_access(test_id)`,
  `__AUTOCOMMIT__:ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'HEAD_COUNSELOR'`,
  `
        CREATE TABLE IF NOT EXISTS counselor_classes (
            id              SERIAL PRIMARY KEY,
            counselor_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name            VARCHAR(255) NOT NULL,
            description     TEXT,
            join_code       VARCHAR(20) UNIQUE NOT NULL,
            is_active       BOOLEAN NOT NULL DEFAULT TRUE,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_counselor_classes_counselor_id ON counselor_classes(counselor_id)`,
  `CREATE INDEX IF NOT EXISTS ix_counselor_classes_join_code ON counselor_classes(join_code)`,
  `
        CREATE TABLE IF NOT EXISTS counselor_class_members (
            id          SERIAL PRIMARY KEY,
            class_id    INTEGER NOT NULL REFERENCES counselor_classes(id) ON DELETE CASCADE,
            student_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            joined_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(class_id, student_id)
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_counselor_class_members_class_id ON counselor_class_members(class_id)`,
  `CREATE INDEX IF NOT EXISTS ix_counselor_class_members_student_id ON counselor_class_members(student_id)`,

  // Ran from FastAPI's lifespan rather than migrate.py; see the note at the top of this file.
  `
        CREATE TABLE IF NOT EXISTS telegram_connections (
            id              SERIAL PRIMARY KEY,
            user_id         INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
            chat_id         BIGINT UNIQUE,
            connect_code    VARCHAR(10),
            code_expires_at TIMESTAMPTZ,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_telegram_connections_user_id ON telegram_connections(user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_telegram_connections_chat_id ON telegram_connections(chat_id)`,
  `CREATE INDEX IF NOT EXISTS ix_telegram_connections_connect_code ON telegram_connections(connect_code)`,

  // Archiving a teacher group. Deliberately NOT is_active: that flag already means something
  // else (a group a teacher has paused, which still reaches its students), and reusing it would
  // retroactively hide every historically soft-deleted group from students on a mobile build we
  // cannot patch. No index: /admin/groups scans the table with no teacher predicate, and
  // /teacher/groups is already served by ix_teacher_groups_teacher_id.
  `ALTER TABLE teacher_groups ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,

  // -------------------------------------------------------------------------------------------
  // Daily visitor counter (middleware/traffic.ts).
  //
  // One row per (day, visitor) — not one per request — so the table grows with people, not with
  // traffic. `visitor_hash` is sha256(salt_of_that_day || ip || user-agent): it cannot be turned
  // back into an IP without the day's salt, and dropping the salt (below) makes the day's rows
  // permanently anonymous even to us. That is also why the hash is per-day: the same visitor on
  // two days hashes differently, so nobody can follow one person across the calendar.
  //
  // user_id is SET NULL rather than CASCADE: deleting an account must not silently rewrite how
  // many people visited last Tuesday. Those rows simply become anonymous.
  // -------------------------------------------------------------------------------------------
  `
        CREATE TABLE IF NOT EXISTS site_visits (
            id            SERIAL PRIMARY KEY,
            day           DATE NOT NULL,
            visitor_hash  VARCHAR(64) NOT NULL,
            user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
            is_bot        BOOLEAN NOT NULL DEFAULT false,
            client        VARCHAR(16) NOT NULL DEFAULT 'web',
            hits          INTEGER NOT NULL DEFAULT 1,
            first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        `,
  // The flusher's ON CONFLICT target. Without it every flush raises "no unique or exclusion
  // constraint matching" — which is why startTrafficFlusher() refuses to run until it has
  // confirmed this index exists.
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_site_visits_day_hash ON site_visits(day, visitor_hash)`,
  `CREATE INDEX IF NOT EXISTS ix_site_visits_day ON site_visits(day)`,
  `
        CREATE TABLE IF NOT EXISTS site_visit_salts (
            day        DATE PRIMARY KEY,
            salt       VARCHAR(64) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        `,
  // "Coming soon": shown on the shelf but not openable. Distinct from is_published, which
  // hides a course outright - a course being written still has to advertise itself.
  `ALTER TABLE courses ADD COLUMN IF NOT EXISTS coming_soon BOOLEAN NOT NULL DEFAULT false`,

  // === Mock sittings ===
  // One test can now be sat by many schools on many days. Each sitting owns its own code, its
  // own name ("234th school"), its own seat cap and its own roster, so the report a school gets
  // is the people who sat in that room and not everyone who ever typed a code for this test.
  // tests.mock_code stays exactly where it is: codes already printed and posted have to keep
  // working, and the mobile app reads that column off GET /tests.

  // Repair the key on tests before anything is pointed at it.
  //
  // Production refuses every foreign key aimed at tests(id) with "there is no unique constraint
  // matching given keys for referenced table tests". The trial_attempts foreign key higher up
  // this file has been skipping on that message since the Python era it was ported from, and it
  // took the two tables below down with it on their first deploy. The ORM model that created the
  // table declares id as a primary key, so whatever the live table was restored or rebuilt from
  // did not carry the constraint across.
  //
  // A foreign key needs an index on the referenced column that is unique, valid, immediate,
  // whole-table and not an expression. When one is already there this statement does nothing.
  // When there is not, the primary key is the right repair. Only three failures are caught, and
  // anything else is left to propagate so that the runner prints it as this statement's SKIP line
  // and the next deploy log says what is in the way.
  //
  // Railway runs two migration containers at once — that is why the step numbers interleave in the
  // deploy log — so every branch here has to survive the other container doing the same thing at
  // the same moment. Postgres answers the loser of that race with 42P16, the same code it uses for
  // a table that already has a primary key on some other column, so the handler asks the catalogue
  // again before falling back to a unique index of its own: without that re-check the loser leaves
  // behind an ix_tests_id nobody needs. The lookup is written out twice because a DO block has
  // nowhere to put a helper. Duplicate ids are re-raised with the ids in them, because Postgres
  // puts those in a DETAIL line and the runner logs only the first line of a message.
  `
        DO $$
        DECLARE
            has_key boolean;
        BEGIN
            SELECT EXISTS (
                SELECT 1 FROM pg_index i
                 WHERE i.indrelid = 'tests'::regclass
                   AND i.indisunique AND i.indisvalid AND i.indimmediate
                   AND i.indpred IS NULL AND i.indexprs IS NULL
                   AND i.indnkeyatts = 1
                   AND i.indkey[0] = (SELECT a.attnum FROM pg_attribute a
                                       WHERE a.attrelid = 'tests'::regclass AND a.attname = 'id')
            ) INTO has_key;
            IF has_key THEN
                RETURN;
            END IF;
            BEGIN
                ALTER TABLE tests ADD CONSTRAINT tests_pkey PRIMARY KEY (id);
            EXCEPTION
                WHEN invalid_table_definition THEN
                    SELECT EXISTS (
                        SELECT 1 FROM pg_index i
                         WHERE i.indrelid = 'tests'::regclass
                           AND i.indisunique AND i.indisvalid AND i.indimmediate
                           AND i.indpred IS NULL AND i.indexprs IS NULL
                           AND i.indnkeyatts = 1
                           AND i.indkey[0] = (SELECT a.attnum FROM pg_attribute a
                                               WHERE a.attrelid = 'tests'::regclass AND a.attname = 'id')
                    ) INTO has_key;
                    IF NOT has_key THEN
                        CREATE UNIQUE INDEX IF NOT EXISTS ix_tests_id ON tests(id);
                    END IF;
                WHEN duplicate_table OR duplicate_object THEN
                    NULL;
                WHEN unique_violation THEN
                    RAISE EXCEPTION 'tests.id is not unique (duplicated: %) - no foreign key can point at it',
                        (SELECT string_agg(d.id::text, ', ')
                           FROM (SELECT id FROM tests GROUP BY id HAVING count(*) > 1 LIMIT 5) d);
            END;
        END $$
        `,

  `
        CREATE TABLE IF NOT EXISTS mock_sessions (
            id                  SERIAL PRIMARY KEY,
            test_id             INTEGER NOT NULL,
            title               VARCHAR(255) NOT NULL,
            code                VARCHAR(20) NOT NULL,
            max_participants    INTEGER NOT NULL DEFAULT 30,
            seats_taken         INTEGER NOT NULL DEFAULT 0,
            status              VARCHAR(20) NOT NULL DEFAULT 'draft',
            scheduled_for       TIMESTAMPTZ,
            opened_at           TIMESTAMPTZ,
            closed_at           TIMESTAMPTZ,
            notes               TEXT,
            created_by          INTEGER,
            created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(code)
        )
        `,
  // The foreign keys are attached one statement at a time, on purpose. A table that cannot be
  // created is a feature that does not exist; a missing cascade is only a missing cascade. Inline
  // in the CREATE TABLE above, one unreferenceable key took the whole sittings feature with it.
  // Postgres names an inline foreign key exactly like this, so the end state is the same table
  // either way and drizzle-kit pull sees no difference.
  `
        DO $$ BEGIN
            ALTER TABLE mock_sessions
                ADD CONSTRAINT mock_sessions_test_id_fkey
                FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE;
        EXCEPTION WHEN duplicate_object THEN NULL; END $$
        `,
  `
        DO $$ BEGIN
            ALTER TABLE mock_sessions
                ADD CONSTRAINT mock_sessions_created_by_fkey
                FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
        EXCEPTION WHEN duplicate_object THEN NULL; END $$
        `,
  `CREATE INDEX IF NOT EXISTS ix_mock_sessions_test_id ON mock_sessions(test_id)`,
  `CREATE INDEX IF NOT EXISTS ix_mock_sessions_status ON mock_sessions(status)`,
  // Seats are claimed with a single conditional UPDATE, the same shape the promo-code redeem
  // uses. The CHECK is the backstop for a bad PATCH, not the concurrency control.
  `
        DO $$ BEGIN
            ALTER TABLE mock_sessions ADD CONSTRAINT ck_mock_sessions_capacity
                CHECK (max_participants > 0 AND seats_taken >= 0);
        EXCEPTION WHEN duplicate_object THEN NULL; END $$
        `,
  `
        DO $$ BEGIN
            ALTER TABLE mock_sessions ADD CONSTRAINT ck_mock_sessions_status
                CHECK (status IN ('draft', 'active', 'closed'));
        EXCEPTION WHEN duplicate_object THEN NULL; END $$
        `,
  // The roster. display_name is snapshotted at join because users.full_name is nullable and
  // self-typed, and a pupil renaming themselves afterwards must not rewrite a printed report.
  // The three score columns are denormalised on purpose: they are written inside the same
  // transaction that completes the attempt, so the report survives a student deleting their
  // own attempt (which cascades answers, module_results and score_history away with it).
  `
        CREATE TABLE IF NOT EXISTS mock_session_participants (
            id              SERIAL PRIMARY KEY,
            session_id      INTEGER NOT NULL REFERENCES mock_sessions(id) ON DELETE CASCADE,
            user_id         INTEGER NOT NULL,
            display_name    VARCHAR(255) NOT NULL DEFAULT '',
            attempt_id      INTEGER,
            status          VARCHAR(20) NOT NULL DEFAULT 'joined',
            rw_score        INTEGER,
            math_score      INTEGER,
            total_score     INTEGER,
            joined_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            submitted_at    TIMESTAMPTZ,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(session_id, user_id)
        )
        `,
  `
        DO $$ BEGIN
            ALTER TABLE mock_session_participants
                ADD CONSTRAINT mock_session_participants_user_id_fkey
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
        EXCEPTION WHEN duplicate_object THEN NULL; END $$
        `,
  `
        DO $$ BEGIN
            ALTER TABLE mock_session_participants
                ADD CONSTRAINT mock_session_participants_attempt_id_fkey
                FOREIGN KEY (attempt_id) REFERENCES test_attempts(id) ON DELETE SET NULL;
        EXCEPTION WHEN duplicate_object THEN NULL; END $$
        `,
  `CREATE INDEX IF NOT EXISTS ix_mock_session_participants_session_id ON mock_session_participants(session_id)`,
  `CREATE INDEX IF NOT EXISTS ix_mock_session_participants_user_id ON mock_session_participants(user_id)`,
  // Every completed attempt runs one UPDATE keyed on attempt_id, including the 99% that are
  // not sittings at all. Without this index that is a sequential scan on every submit.
  `CREATE INDEX IF NOT EXISTS ix_mock_session_participants_attempt_id ON mock_session_participants(attempt_id)`,
  // Binding an attempt looks for "this pupil, not yet bound". Partial, so it stays small.
  `CREATE INDEX IF NOT EXISTS ix_mock_session_participants_unbound ON mock_session_participants(user_id) WHERE attempt_id IS NULL`,
  `
        DO $$ BEGIN
            ALTER TABLE mock_session_participants ADD CONSTRAINT ck_mock_session_participants_status
                CHECK (status IN ('joined', 'started', 'submitted', 'no_show', 'removed'));
        EXCEPTION WHEN duplicate_object THEN NULL; END $$
        `,
  // The opt-in gate. Default false, so nothing changes for any existing test until an admin
  // deliberately turns it on. Checked in POST /attempts *below* the resume branch, so a pupil
  // already mid-exam is never ejected. It lives on its own column rather than on is_mock because
  // at the time a statement further up this file rewrote is_mock on every deploy. That statement
  // is gone now and is_mock does survive, but the two mean different things and should stay
  // apart: is_mock is the admin's "this paper is a mock" label, this is the gate on POST /attempts.
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS requires_mock_session BOOLEAN NOT NULL DEFAULT false`,
  // Every code already printed and handed to a school becomes a sitting, so the admin sees it
  // in the new list instead of it living invisibly on the tests row. The cap is deliberately
  // enormous: these codes were issued with no cap and retro-fitting one would lock people out.
  // NOT EXISTS makes the statement idempotent, which is the contract of this file.
  `
        INSERT INTO mock_sessions (test_id, title, code, max_participants, status, opened_at, created_at, updated_at)
        SELECT t.id,
               LEFT(t.title, 200) || ' (legacy code)',
               t.mock_code,
               100000,
               CASE WHEN t.mock_status = 'active' THEN 'active' ELSE 'closed' END,
               NOW(), NOW(), NOW()
        FROM tests t
        WHERE t.mock_code IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM mock_sessions ms WHERE ms.code = t.mock_code)
        `,
  // Bulk-generated accounts, for pupils who cannot work a sign-up form. A row is the receipt
  // for one batch: which addresses were handed out, by whom, and — deliberately in clear — the
  // one password they all share. An admin re-opening a batch a fortnight later has to be able
  // to read the slip back out; a hash cannot be read out, and this is not a secret the platform
  // is keeping anyway, since it is written on a whiteboard in front of the class that gets it.
  //
  // `last_number` is the durable watermark. Deleting a generated account must NOT free its
  // number for reuse, or the next batch quietly re-issues an address somebody is still holding.
  `
        CREATE TABLE IF NOT EXISTS generated_account_batches (
            id            SERIAL PRIMARY KEY,
            label         VARCHAR(200),
            domain        VARCHAR(255) NOT NULL,
            password      VARCHAR(255) NOT NULL,
            first_number  INTEGER NOT NULL,
            last_number   INTEGER NOT NULL,
            emails        JSONB NOT NULL,
            created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
            created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
  `CREATE INDEX IF NOT EXISTS ix_gab_created_at ON generated_account_batches(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS ix_gab_domain ON generated_account_batches(domain)`,
  // The free-trial promo a pupil earns by finishing a mock sitting. It lives in promo_codes
  // rather than in a table of its own because every property the feature needs — a unique
  // code string, an expiry, a single-use marker, an is_active kill switch — is already here
  // and already indexed, and because `payment_orders.promo_code_id` is where a code ends up
  // if one is ever spent at checkout.
  //
  // `kind` is what keeps the two sorts of code apart, and it is load-bearing rather than
  // descriptive. A trial row carries discount_percent 100 so that nothing reading the old
  // column sees a null, and the checkout path redeems by code alone — so without this column
  // a pupil could paste their trial code into the upgrade dialog, be charged the 1 so'm floor
  // that a 100% discount leaves behind, and burn the trial on a payment. Every existing row
  // is a discount by definition, which is why the default backfills them correctly.
  `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'discount'`,
  // How many days of access activating the code grants. Null for a discount code, which
  // grants none — it makes a payment cheaper and the payment decides the term.
  `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS duration_days INTEGER`,
  // The one pupil the code belongs to. Null means anybody may use it, which is every code
  // that existed before this migration. A trial code always names its owner: that is the
  // whole of "works on no other account", enforced in one WHERE clause at activation.
  `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE`,
  // The sitting it was earned from. ON DELETE CASCADE because a pupil deleting the attempt
  // deletes the thing the code was a receipt for.
  `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS attempt_id INTEGER REFERENCES test_attempts(id) ON DELETE CASCADE`,
  // "Once per mock result" as a database rule rather than a code path. Issuing runs after the
  // submit transaction has already committed, so it can be retried, run twice by two tabs
  // finishing at once, or re-entered by a replayed request; this index is what makes all of
  // those produce one code. Partial, so the millions of rows with no attempt stay unaffected.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_promo_codes_attempt ON promo_codes(attempt_id) WHERE attempt_id IS NOT NULL`,
  // Reading a pupil's own codes back — the post-trial offer list is the next thing to want it.
  `CREATE INDEX IF NOT EXISTS ix_promo_codes_owner ON promo_codes(owner_user_id) WHERE owner_user_id IS NOT NULL`,

  // ---------------------------------------------------------------------------------------
  // Preview mode: who is allowed to see a feature that has shipped but has not been released.
  //
  // SHIP THIS STATEMENT ON ITS OWN, IN A PUSH THAT CHANGES NOTHING ELSE. `users` is re-read
  // from Postgres on every authenticated request (middleware/auth.ts), so if this ALTER cannot
  // take its ACCESS EXCLUSIVE lock inside the 5s window in migrate.ts it is logged SKIP and the
  // boot continues — and if schema.ts already named the column in the same push, Drizzle would
  // then emit it in every SELECT and every signed-in request would die with 42703 while /health
  // kept answering healthy and Railway marked the deploy green. Two pushes is the whole defence.
  //
  // Adding a NOT NULL column with a *constant* default is catalog-only on PG 11+, so this does
  // not rewrite the table and the lock is held for microseconds. The default is false: the safe
  // state is "sees exactly what a pupil sees".
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_preview BOOLEAN NOT NULL DEFAULT false`,

  // ---------------------------------------------------------------------------------------
  // The free week, once per pupil.
  //
  // SHIP THESE FOUR ON THEIR OWN, IN A PUSH THAT CHANGES NOTHING ELSE — the same rule as
  // is_preview above, and for the same reason: `users` is re-read on every authenticated
  // request, so a SKIPped ALTER next to a schema.ts that already names the column is 42703
  // on every signed-in request behind a /health that keeps answering healthy.
  //
  // What went wrong: one trial code is minted per mock sitting (uq_promo_codes_attempt), and
  // activating one EXTENDS the expiry rather than replacing it. Nothing counted. A tester with
  // thirteen sittings held thirteen codes and their badge read "Standard · 50 days left" on a
  // seven-day trial. The cap belongs on the pupil, not on the code — the codes are fine, there
  // are just supposed to be thirteen of them and one week.
  //
  // Nullable with no default, so this is catalog-only and takes its lock for microseconds.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_redeemed_at TIMESTAMPTZ`,

  // Whoever has already spent a trial code has had their week. Backfilled from the earliest
  // redemption rather than the latest: the stamp records when the pupil first took the offer,
  // which is the fact the cap is about. Idempotent through the IS NULL guard — a re-run on the
  // next deploy sees the column already set and matches nothing.
  `UPDATE users u SET trial_redeemed_at = t.first_used
     FROM (SELECT used_by_user_id AS user_id, MIN(used_at) AS first_used
             FROM promo_codes
            WHERE kind = 'trial' AND used_by_user_id IS NOT NULL AND used_at IS NOT NULL
            GROUP BY used_by_user_id) t
    WHERE u.id = t.user_id AND u.trial_redeemed_at IS NULL`,

  // Give the stacked accounts back the week they were actually promised.
  //
  // Self-limiting, which is what makes it safe to leave in a list that runs on every deploy:
  // after this lands expires_at IS now + 7d, and on the next deploy `now` has moved forward so
  // the predicate no longer matches and nobody is trimmed twice.
  //
  // payment_provider = 'trial' is written in exactly one place (modules/promoCodes/routes.ts),
  // and that place is careful to preserve 'payme' / 'manual' when live paid time is underneath
  // the week it adds - so nobody who bought a plan is matched here. That care is load-bearing,
  // not incidental: `subscriptions` is unique on user_id, so a trial and a purchase share one
  // row, and an activation that stamped 'trial' over 'payme' would hand this statement a pupil's
  // purchased months to cut back to a week, on every deploy, silently. If that ever changes,
  // this statement becomes a data-loss bug - keep the two together.
  //
  // The comparison only ever shortens; a pupil three days into a legitimate week keeps their
  // three days.
  //
  // "A week" stopped being the only length once an admin could make a trial code of 14 or 30
  // days. Unexempted, this statement would cut every such trial back to seven on the next
  // deploy after it was activated. Activation writes `payment_reference = 'trial:<code id>'`,
  // so a row funded by a code longer than seven days is left alone - and a row funded by one of
  // the stacked seven-day codes this statement was written for is still trimmed as before.
  `UPDATE subscriptions s
      SET expires_at = now() + interval '7 days', updated_at = now()
    WHERE s.payment_provider = 'trial'
      AND s.status = 'ACTIVE'
      AND s.expires_at IS NOT NULL
      AND s.expires_at > now() + interval '7 days'
      AND NOT EXISTS (SELECT 1 FROM promo_codes p
                       WHERE s.payment_reference = 'trial:' || p.id
                         AND p.duration_days > 7)`,

  // At most one personal discount code per pupil — the idempotency key for the half-price offer
  // a pupil gets once their free week has run out. It is what lets the minter insert blind with
  // ON CONFLICT DO NOTHING and re-read, the way issueTrialPromo already does for trial codes.
  //
  // Unlike a cap on trial redemptions, this one creates cleanly: POST /promo-codes never sets
  // owner_user_id, so no existing row can violate it. That distinction is the whole reason this
  // index is here and that one is not — migrate.ts swallows a failed statement and retries it
  // next deploy forever, so an index that can never be created is a constraint the next reader
  // assumes is there and is not.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_promo_codes_owner_discount
     ON promo_codes(owner_user_id) WHERE kind = 'discount' AND owner_user_id IS NOT NULL`,

  // ---------------------------------------------------------------------------------------
  // The parent's phone number, and the link their child's mock result is reachable at.
  //
  // THESE FIVE SHIP IN A PUSH THAT CHANGES NOTHING ELSE - the same rule as is_preview and
  // trial_redeemed_at above, for the same reason. `users` is re-read from Postgres on every
  // authenticated request (middleware/auth.ts) and `test_attempts` on every exam page, and
  // Drizzle builds its column list from schema.ts and never emits SELECT *. So a SKIPped ALTER
  // next to a schema.ts that already names the column is a 42703 on every one of those
  // requests, behind a /health that keeps answering healthy.
  //
  // All of them are nullable with no default, so each ALTER is catalog-only and holds its
  // ACCESS EXCLUSIVE lock for microseconds - safe to run while pupils are sitting.

  // Nullable on purpose, and staying that way. Every account that predates this column has no
  // parent number and there is nothing to back-fill it from: a guardian's number is not
  // derivable from a pupil's own. Guessing would send a child's score report to a stranger.
  // "Not yet asked" is the absence of a fact, and the results page asks for it at the moment
  // the pupil wants to share.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS parent_phone VARCHAR(50)`,

  // The capability URL a pupil sends their parents: 22 base64url characters from
  // tokenUrlsafe(16), so 128 bits. Minted on the first read of a finished sitting rather than
  // at submit time - three hundred pupils hand in their last module inside the same half
  // minute, and an UPDATE that no score depends on should not be in that queue.
  `ALTER TABLE test_attempts ADD COLUMN IF NOT EXISTS share_token VARCHAR(64)`,
  `ALTER TABLE test_attempts ADD COLUMN IF NOT EXISTS share_expires_at TIMESTAMPTZ`,
  `ALTER TABLE test_attempts ADD COLUMN IF NOT EXISTS share_revoked_at TIMESTAMPTZ`,

  // Unique, because the token IS the authorisation: two attempts sharing one would hand a
  // parent another child's paper. It is also what makes the mint safe without a transaction -
  // the conditional UPDATE ... WHERE share_token IS NULL lets the loser of a race match no
  // rows and re-read the winner's token.
  //
  // Partial, because almost every attempt is a practice test that will never carry a token,
  // and NULLs do not belong in the index the /s lookup probes.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_test_attempts_share_token
     ON test_attempts(share_token) WHERE share_token IS NOT NULL`,

  // The admin SMS table's access path: the newest finished sitting per pupil, one index scan.
  `CREATE INDEX IF NOT EXISTS ix_test_attempts_user_completed
     ON test_attempts(user_id, completed_at DESC) WHERE status = 'COMPLETED'`,

  // ---------------------------------------------------------------------------------------
  // A promo code more than one pupil may spend.
  //
  // Until now a code was single-use by construction: no counter, only `used_by_user_id`, and
  // the `IS NULL` in the checkout's one atomic UPDATE was the whole of the guarantee. These
  // two columns are what let an admin say "five people, then it stops".
  // ---------------------------------------------------------------------------------------

  // NULL is the old behaviour, and that is the point of it being nullable. Every row that
  // predates this column - every hand-made discount, every free-week code, every personal
  // half-price offer - keeps the single-use spend path untouched, and only a code created
  // with a number in the new box takes the counted one. Nothing is back-filled into a cap.
  `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS max_uses INTEGER`,

  // NOT NULL DEFAULT 0, not nullable: this is the left-hand side of `used_count < max_uses`
  // in a WHERE clause, and a NULL there makes the clause match no rows instead of failing
  // loudly - a code that silently stops working with no error anywhere. Postgres 11+ keeps a
  // constant default in the catalogue, so the ALTER does not rewrite the table.
  `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS used_count INTEGER NOT NULL DEFAULT 0`,

  // The counter's memory: a code already spent has been used once.
  //
  // Self-limiting, which is what makes it safe in a list that re-runs on every deploy - after
  // the first run those rows read 1 and the predicate matches nothing more. It deliberately
  // leaves a code whose Payme order was cancelled alone: that release nulls `used_by_user_id`
  // and hands the use back, so there is nothing to remember.
  `UPDATE promo_codes SET used_count = 1 WHERE used_by_user_id IS NOT NULL AND used_count = 0`,

  // ---------------------------------------------------------------------------------------
  // Let go of the person who made the code.
  //
  // `promo_codes.created_by_user_id` was NOT NULL REFERENCES users(id) with no ON DELETE rule,
  // which made it a veto: Postgres refuses to remove any account that ever minted a code, and
  // every pupil who sits a mock mints one (`attempts/service.ts` issues the free-week code with
  // the pupil as both owner and author). The owner reference cascades, so on paper the row
  // should have gone first - but both are AFTER-ROW triggers fired in creation order, and this
  // one was created first. It sees the row still there and raises 23503, which reaches the
  // client as a plain-text 500. That is what `DELETE /users/:id` has been doing all along.
  //
  // The column is an audit note - who typed this code into being - not a dependency. When the
  // person is gone the honest value is "nobody", so: nullable, and SET NULL on delete. The
  // code itself, its cap, its tally and its redemption all survive untouched.
  //
  // `used_by_user_id` is deliberately NOT given the same treatment. SET NULL there would hand
  // an uncapped code back to the world the moment its redeemer's account went - delete the
  // account, the code reads unspent, spend it again. Whatever deletes accounts has to settle
  // that column itself, where it can rewrite the code into the capped spelling of what it
  // already was; leaving the constraint strict means a path that forgets to fails loudly
  // instead of quietly minting free weeks.
  `ALTER TABLE promo_codes ALTER COLUMN created_by_user_id DROP NOT NULL`,

  // Replace rather than add: the constraint name is the same one drizzle-kit introspected, so
  // recreating it under that name keeps `schema.ts` an accurate description of the database.
  //
  // One statement, not a DROP and an ADD. Each entry here runs in its own transaction under a
  // five-second lock timeout, and a timed-out entry is skipped: split in two, a skipped ADD
  // after a successful DROP would leave the column with no foreign key at all. Inside one DO
  // block a skip rolls both halves back. The guard makes it a no-op once applied, so later
  // deploys neither take the lock nor re-validate the whole table.
  `DO $$
   BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass
                       AND conname = 'promo_codes_created_by_user_id_fkey'
                       AND confdeltype = 'n') THEN
       ALTER TABLE promo_codes DROP CONSTRAINT IF EXISTS promo_codes_created_by_user_id_fkey;
       ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_created_by_user_id_fkey
         FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
     END IF;
   END $$`,

  // ---------------------------------------------------------------------------------------
  // Sales made off the platform.
  //
  // The sales team has been selling access by hand - cash, a card transfer, a phone call - and
  // keeping the record in a Google Sheet ("Manual selling"). This is where that sheet lands, so
  // the money has a home in the same database as the money Payme brings in. It is a ledger and
  // nothing else: no row here grants, extends or changes anybody's access - access lives in
  // `subscriptions` and nowhere else.
  //
  // Two writers. `bun run import:manual-sales` (api/src/modules/manualSales/) loads the sheet,
  // one `source` per sheet, and never updates a row it did not import. POST /orders/manual - an
  // admin recording a sale in the panel - writes rows under `source = 'admin_panel'`, in the
  // same transaction as the pupil's account and their `subscriptions` row. `admin_panel` is
  // reserved: the loader refuses it, so a sheet import can never touch a panel sale.
  //
  // Not in schema.ts, like `site_visits`: both writers use raw SQL, so there is no column for a
  // skipped migration to leave the ORM asking for.
  // ---------------------------------------------------------------------------------------

  // Every column the sheet carries is nullable, because the sheet leaves cells empty and the
  // instruction was "fill the empty fields with null" - a blank is stored as NULL, never as a
  // guess, a zero or an empty string. What a row cannot exist without is where it came from
  // (`source` + `sheet_row`, the sheet's own ID column, which is also what makes a second
  // import of the same sheet recognise the rows it already has) and a name - until the person
  // behind it closes their account, which is what the CHECK allows for.
  //
  // `user_id` is empty on import. It is the pointer a later step fills when a sale is matched to
  // an account; SET NULL on delete, so the sale outlives the account it paid for.
  `CREATE TABLE IF NOT EXISTS manual_sales (
     id                       SERIAL PRIMARY KEY,
     source                   VARCHAR(100) NOT NULL,
     sheet_row                INTEGER NOT NULL CHECK (sheet_row > 0),
     full_name                VARCHAR(255),
     phone                    VARCHAR(20),
     phone_2                  VARCHAR(20),
     email                    VARCHAR(255),
     registered_on            DATE,
     region                   VARCHAR(100),
     district                 VARCHAR(100),
     school                   VARCHAR(255),
     plan_name                VARCHAR(100),
     amount_uzs               INTEGER CHECK (amount_uzs >= 0),
     payment_method           VARCHAR(50),
     payment_status           VARCHAR(50),
     starts_on                DATE,
     ends_on                  DATE,
     recorded_by_name         VARCHAR(100),
     user_id                  INTEGER REFERENCES users(id) ON DELETE SET NULL,
     personal_data_removed_at TIMESTAMPTZ,
     created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT uq_manual_sales_source_row UNIQUE (source, sheet_row),
     CONSTRAINT ck_manual_sales_named CHECK (full_name IS NOT NULL OR personal_data_removed_at IS NOT NULL)
   )`,

  // Three columns the sheet grew that the table above was not given: the promo code or discount
  // a sale used, a note (in practice a receipt or transaction number), and the date the row was
  // written into the sheet. Nullable like everything else the sheet carries. The table was empty
  // when these were added, so the ALTER rewrites nothing.
  `ALTER TABLE manual_sales
     ADD COLUMN IF NOT EXISTS promo_code  VARCHAR(100),
     ADD COLUMN IF NOT EXISTS note        VARCHAR(1000),
     ADD COLUMN IF NOT EXISTS recorded_on DATE`,

  // What a sale recorded in the panel carries that a sheet row does not.
  //
  //   receipt_or_transaction_id - the cheque, card-slip or bank reference the operator typed.
  //                               A sheet row keeps its receipt in `note`, as the sheet did.
  //   operator_id               - the admin who entered the sale. SET NULL on delete (below), so
  //                               the sale outlives the admin; `recorded_by_name` keeps the name.
  //   request_id                - one per sale dialog, reused when the operator retries after a
  //                               lost response, so a retry finds the sale it already made
  //                               instead of making a second one.
  //   created_account           - this sale created the pupil's account. The one-time password
  //                               can be issued again only for such a sale, and only until the
  //                               pupil first signs in.
  //
  // Nullable or a constant default, so the ALTER rewrites nothing.
  `ALTER TABLE manual_sales
     ADD COLUMN IF NOT EXISTS receipt_or_transaction_id VARCHAR(255),
     ADD COLUMN IF NOT EXISTS operator_id               INTEGER,
     ADD COLUMN IF NOT EXISTS request_id                UUID,
     ADD COLUMN IF NOT EXISTS created_account           BOOLEAN NOT NULL DEFAULT FALSE`,

  // The operator key is added NOT VALID and validated by the next statement, so neither holds a
  // lock on `users` for longer than a catalogue update. Both are guarded and do nothing once
  // done; the first also waits for the column, were the ALTER above skipped on a lock timeout.
  `DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'manual_sales'
                   AND column_name = 'operator_id')
        AND NOT EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = to_regclass('public.manual_sales')
                           AND conname = 'fk_manual_sales_operator') THEN
       ALTER TABLE manual_sales ADD CONSTRAINT fk_manual_sales_operator
         FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
     END IF;
   END $$`,

  `DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = to_regclass('public.manual_sales')
                   AND conname = 'fk_manual_sales_operator' AND NOT convalidated) THEN
       ALTER TABLE manual_sales VALIDATE CONSTRAINT fk_manual_sales_operator;
     END IF;
   END $$`,

  // A retry of the same sale dialog is the same sale. The service takes an advisory lock on the
  // request id and looks first; this index is the backstop for anything that gets past that.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_manual_sales_request_id
     ON manual_sales(request_id) WHERE request_id IS NOT NULL`,

  // A panel sale has no sheet row, but (source, sheet_row) is the ledger's key and sheet_row is
  // NOT NULL. It numbers panel sales on its own, shown as W-1, W-2, ...
  `CREATE SEQUENCE IF NOT EXISTS manual_sales_admin_row_seq AS INTEGER START 1`,

  `CREATE INDEX IF NOT EXISTS ix_manual_sales_user_id ON manual_sales(user_id)`,

  // The loader lower-cases every address it stores, so a plain index serves the trigger below.
  `CREATE INDEX IF NOT EXISTS ix_manual_sales_email ON manual_sales(email)`,

  // The privacy page promises that closing an account purges its personal data. A sale is a
  // financial record and keeps what a financial record needs - the plan, the amount, how and
  // when it was paid, the region - but the person's name, numbers, address and school go.
  //
  // A BEFORE DELETE trigger on `users` rather than a line in `deleteUserAccount()`, because an
  // account is deleted from more than one place (the pupil's own DELETE /users/me, the admin's
  // DELETE /users/:id, a hand-run query) and every one of them passes through here.
  //
  // Matched by email and by phone as well as by `user_id`, because nothing links a sale to an
  // account yet: the address and the numbers the pupil signed up with (registration requires
  // an address, a number and a parent's number) are the only threads between them today. The
  // parent's number counts as much as the pupil's own - a sale by hand is as often written down
  // under whoever paid for it.
  //
  // Except when the pupil closes the account themselves. Nobody checks the address or the
  // numbers an account signs up with, and PATCH /users/me lets its owner type any numbers they
  // like, so on a delete the pupil can trigger at will they are claims, not threads: register,
  // type in somebody else's numbers, close the account, and that stranger's sales would lose
  // their name for good. `deleteUserAccount()` marks its transaction with
  // `sat.delete_origin = 'self'` for that route, and then only a sale linked by `user_id`, or
  // one under the address of an account an admin has marked verified, is forgotten. The rest
  // wait for somebody on staff to close the account, who can see whose it is. An unset or
  // empty setting - the admin route, a hand-run query - is the full match, as before.
  //
  // The loader stores a number as its digits with the country code first - twelve for an Uzbek
  // number, 998 first, and 11 to 15 for one from abroad. `users.phone` and `parent_phone` are
  // whatever was typed, so they are reduced the same way here: split where the loader splits two
  // numbers in a cell, digits only, an international `00` or a `(0)` trunk dropped, a local
  // number written with its trunk `8` or `0` in front given 998 instead, a bare nine-digit one
  // given its 998. Anything that still does not come out as a whole international number
  // matches nothing rather than something by accident. All of it errs toward forgetting - a
  // parent's address or number written against two children forgets both names when one account
  // closes - and forgetting too much is the right side to err on. The note goes too: it is free
  // text, and nobody can promise what was typed into it. So does a panel sale's receipt number,
  // for the same reason. The operator, the request id and whether the sale created the account
  // stay: they say who sold and how, not who bought.
  //
  // The function names `receipt_or_transaction_id` (and `note`), and PL/pgSQL does not check a
  // column exists until the UPDATE runs. So it is replaced only once the newest ALTER above has
  // landed: were that ALTER skipped on a lock timeout, a function naming a missing column would
  // fail every account deletion until the next deploy. Until then the previous version stays,
  // and still forgets everything it knew about.
  //
  // OR REPLACE re-runs on every deploy; it touches only the function, never `users`.
  `DO $do$ BEGIN
     IF EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'manual_sales'
                   AND column_name = 'receipt_or_transaction_id') THEN
       CREATE OR REPLACE FUNCTION manual_sales_forget_user() RETURNS trigger
         LANGUAGE plpgsql AS $fn$
       DECLARE
         part         text;
         digits       text;
         numbers      text[] := '{}';
         self_service boolean := coalesce(current_setting('sat.delete_origin', true), '') = 'self';
       BEGIN
         IF NOT self_service THEN
           FOREACH part IN ARRAY regexp_split_to_array(concat_ws(',', OLD.phone, OLD.parent_phone), '[\\n\\r,;/|]+') LOOP
             digits := regexp_replace(replace(part, '(0)', ''), '[^0-9]', '', 'g');
             IF digits LIKE '00%' THEN digits := substr(digits, 3); END IF;
             IF length(digits) = 10 AND left(digits, 1) IN ('0', '8') THEN digits := substr(digits, 2); END IF;
             IF length(digits) = 9 THEN digits := '998' || digits; END IF;
             IF length(digits) BETWEEN 11 AND 15 THEN numbers := numbers || digits; END IF;
           END LOOP;
         END IF;
         UPDATE manual_sales
            SET full_name = NULL, phone = NULL, phone_2 = NULL, email = NULL,
                district = NULL, school = NULL, note = NULL, receipt_or_transaction_id = NULL,
                personal_data_removed_at = NOW(), updated_at = NOW()
          WHERE personal_data_removed_at IS NULL
            AND (user_id = OLD.id
                 OR (email = lower(OLD.email) AND (NOT self_service OR OLD.is_verified))
                 OR phone = ANY (numbers)
                 OR phone_2 = ANY (numbers));
         RETURN OLD;
       END $fn$;
     END IF;
   END $do$`,

  // CREATE TRIGGER locks `users` against writes while it runs, so it runs once: the guard reads
  // the catalogue and does nothing on every deploy after the first. It also refuses to arm the
  // trigger before the table exists - were the CREATE TABLE above skipped on a lock timeout, a
  // trigger pointing at a missing table would fail every account deletion until the next deploy.
  `DO $$ BEGIN
     IF to_regclass('public.manual_sales') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM pg_trigger
                         WHERE tgname = 'manual_sales_forget_user'
                           AND tgrelid = 'public.users'::regclass) THEN
       CREATE TRIGGER manual_sales_forget_user
         BEFORE DELETE ON users
         FOR EACH ROW EXECUTE FUNCTION manual_sales_forget_user();
     END IF;
   END $$`,

  // ---------------------------------------------------------------------------------------
  // Promo codes an admin can aim: a fixed amount or a trial as well as a percentage, a start
  // date, a limit per pupil, a plan it applies to, and one pupil, one group or one learning
  // centre it is meant for. Plus a ledger of who spent what, and the switches for the two
  // automatic rules.
  //
  // THIS BLOCK SHIPS IN A PUSH THAT CHANGES NOTHING ELSE, the same rule as every column block
  // above: the code that names these columns follows only once the deploy log shows no SKIP.
  // ---------------------------------------------------------------------------------------

  // One ALTER, so the columns arrive together or not at all. Every one is nullable or takes a
  // constant default, so none of them rewrites the table.
  //
  // There is no new type column. What kind of discount a code gives is read off what it holds:
  // kind = 'trial' is a trial, a discount with an amount is a fixed sum, anything else is a
  // percentage. A fixed code stores discount_percent = 0, so a reader that predates this
  // block and knows only the percentage fails safe at nothing off rather than something.
  //
  // The three target ids get their foreign keys in separate statements below, not inline:
  // a key that cannot take its lock on `users` should cost a missing ON DELETE, not the columns.
  `ALTER TABLE promo_codes
     ADD COLUMN IF NOT EXISTS discount_amount_tiyin INTEGER,
     ADD COLUMN IF NOT EXISTS starts_at             TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS per_user_limit        INTEGER NOT NULL DEFAULT 1,
     ADD COLUMN IF NOT EXISTS scope                 VARCHAR(16) NOT NULL DEFAULT 'all',
     ADD COLUMN IF NOT EXISTS target_type           VARCHAR(16) NOT NULL DEFAULT 'public',
     ADD COLUMN IF NOT EXISTS target_user_id        INTEGER,
     ADD COLUMN IF NOT EXISTS target_group_id       INTEGER,
     ADD COLUMN IF NOT EXISTS target_counselor_id   INTEGER`,

  // SET NULL, so deleting the pupil, group or counselor a code was aimed at leaves a code aimed
  // at nobody - which the eligibility check treats as matching nobody - rather than a veto on
  // the delete or a code that silently widens to everyone.
  //
  // Guarded on the catalogue rather than caught as duplicate_object, so later deploys take no
  // lock on `users` at all.
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass
                       AND conname = 'promo_codes_target_user_id_fkey') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_target_user_id_fkey
         FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL;
     END IF;
   END $$`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass
                       AND conname = 'promo_codes_target_group_id_fkey') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_target_group_id_fkey
         FOREIGN KEY (target_group_id) REFERENCES teacher_groups(id) ON DELETE SET NULL;
     END IF;
   END $$`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass
                       AND conname = 'promo_codes_target_counselor_id_fkey') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_target_counselor_id_fkey
         FOREIGN KEY (target_counselor_id) REFERENCES users(id) ON DELETE SET NULL;
     END IF;
   END $$`,

  // The backstops for a bad POST or PATCH; the routes validate first. Every existing row
  // satisfies all five, because every new column is at its default.
  //
  // Deliberately no CHECK tying target_type to its id: SET NULL on a deleted target would
  // violate it, and the delete would be refused.
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass AND conname = 'ck_promo_codes_scope') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT ck_promo_codes_scope
         CHECK (scope IN ('all', 'basic', 'premium'));
     END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass AND conname = 'ck_promo_codes_target_type') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT ck_promo_codes_target_type
         CHECK (target_type IN ('public', 'user', 'group', 'centre'));
     END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass AND conname = 'ck_promo_codes_per_user_limit') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT ck_promo_codes_per_user_limit
         CHECK (per_user_limit >= 1);
     END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass AND conname = 'ck_promo_codes_amount') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT ck_promo_codes_amount
         CHECK (discount_amount_tiyin IS NULL OR (discount_amount_tiyin > 0 AND kind = 'discount'));
     END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_codes'::regclass AND conname = 'ck_promo_codes_window') THEN
       ALTER TABLE promo_codes ADD CONSTRAINT ck_promo_codes_window
         CHECK (starts_at IS NULL OR expires_at IS NULL OR starts_at < expires_at);
     END IF;
   END $$`,

  // Who spent which code, one row per spend. `used_count` stays the capacity counter - it is
  // what the checkout's locked row compares against `max_uses` - and this is what a limit per
  // pupil counts, what the admin's detail view lists, and what analytics reads.
  //
  // `released_at` rather than a delete: a cancelled Payme order gives the use back, and the
  // row says when. Only rows with it NULL count against anybody.
  //
  // Created without inline keys, for the reason given at mock_sessions above: the keys follow
  // as their own statements, so one that cannot take its lock costs a cascade, not the table.
  `CREATE TABLE IF NOT EXISTS promo_redemptions (
     id            SERIAL PRIMARY KEY,
     promo_code_id INTEGER NOT NULL,
     user_id       INTEGER,
     order_id      INTEGER,
     redeemed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     released_at   TIMESTAMPTZ
   )`,

  // CASCADE, not RESTRICT: a pupil's own minted codes cascade away with their account, and a
  // RESTRICT here would turn every such redemption into a veto on closing the account. An
  // admin's code is never deleted once it has a redemption - the route refuses first.
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_redemptions'::regclass
                       AND conname = 'promo_redemptions_promo_code_id_fkey') THEN
       ALTER TABLE promo_redemptions ADD CONSTRAINT promo_redemptions_promo_code_id_fkey
         FOREIGN KEY (promo_code_id) REFERENCES promo_codes(id) ON DELETE CASCADE;
     END IF;
   END $$`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_redemptions'::regclass
                       AND conname = 'promo_redemptions_user_id_fkey') THEN
       ALTER TABLE promo_redemptions ADD CONSTRAINT promo_redemptions_user_id_fkey
         FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
     END IF;
   END $$`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_redemptions'::regclass
                       AND conname = 'promo_redemptions_order_id_fkey') THEN
       ALTER TABLE promo_redemptions ADD CONSTRAINT promo_redemptions_order_id_fkey
         FOREIGN KEY (order_id) REFERENCES payment_orders(id) ON DELETE SET NULL;
     END IF;
   END $$`,

  // (code, pupil) serves the per-pupil count, the detail view's list and the cascade above -
  // not partial on released_at, because the last two want the released rows too.
  `CREATE INDEX IF NOT EXISTS ix_promo_redemptions_code_user ON promo_redemptions(promo_code_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS ix_promo_redemptions_user ON promo_redemptions(user_id)`,
  // One order spends at most one code once. Also the lookup a cancellation releases through.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_promo_redemptions_order
     ON promo_redemptions(order_id) WHERE order_id IS NOT NULL`,
  // No index on payment_orders.promo_code_id existed. The checkout's sweep of stale orders and
  // the per-code revenue in analytics both look orders up by it.
  `CREATE INDEX IF NOT EXISTS ix_payment_orders_promo_code_id
     ON payment_orders(promo_code_id) WHERE promo_code_id IS NOT NULL`,

  // The ledger's history: one row for every order that has spent a code and not been
  // cancelled. An anti-join, not ON CONFLICT, so it does not depend on the unique index above
  // having been created in this same deploy.
  //
  // Runs on every deploy and matches nothing once caught up. It is also what picks up an
  // order an instance of the previous build took during a rolling deploy.
  `INSERT INTO promo_redemptions (promo_code_id, user_id, order_id, redeemed_at)
   SELECT o.promo_code_id, o.user_id, o.id, o.created_at
     FROM payment_orders o
    WHERE o.promo_code_id IS NOT NULL
      AND o.status <> 'cancelled'
      AND NOT EXISTS (SELECT 1 FROM promo_redemptions r WHERE r.order_id = o.id)`,

  // And one for every trial code somebody has activated. A trial has no order, so the pair is
  // the key: once the pupil who spent it has a row for it, this matches nothing.
  `INSERT INTO promo_redemptions (promo_code_id, user_id, redeemed_at)
   SELECT p.id, p.used_by_user_id, COALESCE(p.used_at, p.updated_at)
     FROM promo_codes p
    WHERE p.kind = 'trial'
      AND p.used_by_user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM promo_redemptions r
                       WHERE r.promo_code_id = p.id AND r.user_id = p.used_by_user_id)`,

  // An order cancelled by a build that did not yet know about the ledger leaves its row live.
  // Stamp it released. The counter is not touched: whichever build cancelled the order already
  // gave the use back.
  `UPDATE promo_redemptions r
      SET released_at = o.updated_at
     FROM payment_orders o
    WHERE r.order_id = o.id
      AND r.released_at IS NULL
      AND o.status = 'cancelled'`,

  // The two automatic rules: a free week for finishing a mock, and a discount for the pupil
  // whose free week has run out. Off means testers only, which is how both have run so far; On
  // means every pupil, from the next request, with no deploy. One row, pinned by the CHECK.
  `CREATE TABLE IF NOT EXISTS promo_settings (
     id                 SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
     mock_trial_enabled BOOLEAN NOT NULL DEFAULT FALSE,
     post_trial_enabled BOOLEAN NOT NULL DEFAULT FALSE,
     post_trial_percent INTEGER NOT NULL DEFAULT 50 CHECK (post_trial_percent BETWEEN 1 AND 100),
     updated_by_user_id INTEGER,
     updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.promo_settings'::regclass
                       AND conname = 'promo_settings_updated_by_user_id_fkey') THEN
       ALTER TABLE promo_settings ADD CONSTRAINT promo_settings_updated_by_user_id_fkey
         FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
     END IF;
   END $$`,
  // Both rules start Off. Never overwrites a row an admin has already changed.
  `INSERT INTO promo_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,

  // Where a pupil lives and studies: what a sale by hand has always written down, now on the
  // account itself, filled when an admin records a sale (POST /orders/manual). Free text - the
  // sheet never kept to a list. Nullable with no default, so Postgres rewrites nothing and the
  // ALTER only needs its lock for a catalogue update; it still needs that lock on `users`, so
  // like every ALTER here it is skipped, not waited for, if a sitting is holding the table.
  `ALTER TABLE users
     ADD COLUMN IF NOT EXISTS region           VARCHAR(100),
     ADD COLUMN IF NOT EXISTS district         VARCHAR(100),
     ADD COLUMN IF NOT EXISTS school_or_center VARCHAR(255)`,

  // Investor share links (GET /analytics/investor/*): an admin mints one per investor, and the
  // investor opens the dashboard with no account. Only the SHA-256 of the token is kept - the raw
  // token is shown once, inside the URL fragment - and a link dies by date or by revoked_at, never
  // by deletion, so "who was shown the numbers, and when" outlives the link. A new table: the only
  // lock it takes on a live one is the brief one its foreign key needs on `users`.
  `CREATE TABLE IF NOT EXISTS investor_links (
     id                 SERIAL PRIMARY KEY,
     token_hash         VARCHAR(64)  NOT NULL UNIQUE,
     label              VARCHAR(120) NOT NULL,
     created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
     expires_at         TIMESTAMPTZ  NOT NULL,
     revoked_at         TIMESTAMPTZ,
     last_opened_at     TIMESTAMPTZ,
     open_count         INTEGER      NOT NULL DEFAULT 0
   )`,

  // The reminder an admin mails a pupil who never activated their free week (POST
  // /promo-codes/trial-reminders/send). One row per pupil, for ever: the unique index on user_id
  // is the whole of "nobody is mailed twice", and the sender claims it with ON CONFLICT DO NOTHING
  // *before* it calls Resend, so two admins pressing Send at once mail each pupil once between
  // them. A send that fails deletes its row again, which is what lets the next run retry it.
  //
  // `user_id` has no foreign key on purpose: `promo_code_id` cascades, and deleting an account
  // deletes the pupil's own codes (users/deleteAccount.ts), so the row goes with them either way.
  // That also keeps the only lock this takes on a live table to the brief one on promo_codes.
  // `claim_until` is the deadline the email printed; `previous_expires_at` is the one the code had
  // before the send moved it, so a reopened code can always be told from one that was still good.
  `CREATE TABLE IF NOT EXISTS trial_reminders (
     id                  SERIAL PRIMARY KEY,
     user_id             INTEGER      NOT NULL,
     promo_code_id       INTEGER      NOT NULL REFERENCES promo_codes(id) ON DELETE CASCADE,
     sent_by_user_id     INTEGER,
     previous_expires_at TIMESTAMPTZ,
     claim_until         TIMESTAMPTZ,
     provider_message_id VARCHAR(100),
     sent_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_trial_reminders_user ON trial_reminders(user_id)`,

  // The Kassa (/kassa): the cashier's ledger of payments taken by channel - online, offline
  // group, books - in so'm or dollars. Its own account type, so the role comes first. ADD VALUE
  // cannot run inside a transaction block, hence the autocommit prefix, exactly as HEAD_COUNSELOR
  // was added above; a value that already exists is a no-op.
  `__AUTOCOMMIT__:ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'CASHIER'`,
  // One row per payment. It grants nothing: access still comes from `subscriptions` alone, and a
  // payment here is a record for the accountant, not a sale (that is manual_sales). The student is
  // free text, never a foreign key - the cashier writes down whoever paid, account or not. A row
  // is never deleted: an admin's delete stamps deleted_at/deleted_by_id, so the journal keeps who
  // removed what. request_id is the form's idempotency key: a retried save is the same payment.
  // A new table: the only lock it takes on a live one is the brief one its foreign keys need on
  // `users`.
  `CREATE TABLE IF NOT EXISTS kassa_payments (
     id            SERIAL        PRIMARY KEY,
     channel       VARCHAR(16)   NOT NULL CHECK (channel IN ('online', 'offline', 'books')),
     product       VARCHAR(255),
     student_name  VARCHAR(255)  NOT NULL,
     phone         VARCHAR(32),
     manager_name  VARCHAR(255)  NOT NULL,
     amount        NUMERIC(14,2) NOT NULL CHECK (amount > 0),
     currency      VARCHAR(3)    NOT NULL CHECK (currency IN ('UZS', 'USD')),
     method        VARCHAR(16)   NOT NULL CHECK (method IN ('cash', 'card', 'transfer', 'payme')),
     paid_on       DATE          NOT NULL,
     note          TEXT,
     created_by_id INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     deleted_at    TIMESTAMPTZ,
     deleted_by_id INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     request_id    UUID
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_kassa_payments_request_id ON kassa_payments(request_id) WHERE request_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS ix_kassa_payments_paid_on ON kassa_payments(paid_on) WHERE deleted_at IS NULL`,

  // A reading-and-writing vocabulary quiz result, one row per finished learn-mode round. Until
  // now that round was scored in the browser and forgotten - vocabulary_progress keeps only the
  // words mastered - so the weekly rating had no way to count "quizzes passed" for the RW side
  // the way math_vocab_attempts already does for math. Pass is decided on read (the same 70% as
  // math vocab), so the threshold can move without rewriting history. A new table: the only
  // locks it takes on live ones are the brief ones its foreign keys need.
  `CREATE TABLE IF NOT EXISTS vocab_quiz_results (
     id            SERIAL      PRIMARY KEY,
     user_id       INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     set_id        INTEGER     NOT NULL REFERENCES vocabulary_sets(id) ON DELETE CASCADE,
     score_correct INTEGER     NOT NULL,
     score_total   INTEGER     NOT NULL,
     completed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CHECK (score_total > 0 AND score_correct BETWEEN 0 AND score_total)
   )`,
  `CREATE INDEX IF NOT EXISTS ix_vocab_quiz_results_user_completed ON vocab_quiz_results(user_id, completed_at)`,
  `CREATE INDEX IF NOT EXISTS ix_vocab_quiz_results_set_id ON vocab_quiz_results(set_id)`,

  // A course's topics in a different order for some pupils only (Asadbek: "change the order of
  // some videos in SAT English, but only for some students"). An order is a named list of topic
  // ids; a pupil belongs to at most one order per course, and everyone else sees order_index.
  // topic_ids is a plain array, not a join table: it is read whole and written whole, and a topic
  // that is deleted or added later is reconciled on read (dropped / appended), so nothing here
  // ever has to cascade from course_topics. The (id, course_id) pair is unique so the member
  // table can key on both and the "one order per course" rule is a plain unique index.
  // New tables: the only locks taken on live ones are the brief ones their foreign keys need.
  `CREATE TABLE IF NOT EXISTS course_topic_orders (
     id                 SERIAL       PRIMARY KEY,
     course_id          INTEGER      NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
     name               VARCHAR(100) NOT NULL,
     topic_ids          INTEGER[]    NOT NULL DEFAULT '{}',
     created_by_user_id INTEGER      REFERENCES users(id) ON DELETE SET NULL,
     created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
     updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
     CONSTRAINT uq_course_topic_orders_id_course UNIQUE (id, course_id)
   )`,
  `CREATE INDEX IF NOT EXISTS ix_course_topic_orders_course_id ON course_topic_orders(course_id)`,
  `CREATE TABLE IF NOT EXISTS course_topic_order_students (
     id         SERIAL      PRIMARY KEY,
     order_id   INTEGER     NOT NULL,
     course_id  INTEGER     NOT NULL,
     user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT fk_course_topic_order_students_order FOREIGN KEY (order_id, course_id)
       REFERENCES course_topic_orders(id, course_id) ON DELETE CASCADE,
     CONSTRAINT uq_course_topic_order_students UNIQUE (course_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS ix_course_topic_order_students_order_id ON course_topic_order_students(order_id)`,
  `CREATE INDEX IF NOT EXISTS ix_course_topic_order_students_user_id ON course_topic_order_students(user_id)`,

  // The 24-hour entry trial (Begzod: "new and old users get a 24h free trial the moment they
  // enter the platform"). Stamped once, the first time /auth/me grants it, and never cleared: it
  // is the whole of "once per pupil", kept apart from trial_redeemed_at so a pupil who already
  // spent the mock week still gets the day, and the day does not spend the week. Nullable with no
  // default, so adding it is a catalogue change and the lock on `users` is momentary.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS entry_trial_at TIMESTAMPTZ`,
  // Its switch, beside the other two rules. Off until an admin turns it on, so deploying the code
  // grants nothing by itself.
  `ALTER TABLE promo_settings ADD COLUMN IF NOT EXISTS entry_trial_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
  // The "95% chegirma sizga berildi" email, one row per pupil, for ever - the same shape and the
  // same claim-before-send rule as trial_reminders: the unique index is the whole of "nobody is
  // mailed twice", taken with ON CONFLICT DO NOTHING before Resend is called, and released again
  // when the send fails. `user_id` has no foreign key: a deleted account leaves an orphan row that
  // nothing reads (ids are never reused), and the table takes no lock on `users` at all.
  `CREATE TABLE IF NOT EXISTS offer_emails (
     id                  SERIAL       PRIMARY KEY,
     user_id             INTEGER      NOT NULL,
     sent_by_user_id     INTEGER,
     provider_message_id VARCHAR(100),
     sent_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_offer_emails_user ON offer_emails(user_id)`,
  // Rule 2's own code (Begzod: Standard for 9,900 so'm, under a code with our own name on it
  // rather than SAT95-XXXXXX). The admin makes it as an ordinary code on the Codes tab - a fixed
  // amount off Standard - and points Rule 2 at it; null keeps the personal percent codes. No
  // foreign key, so adding it takes no lock on promo_codes, which every checkout reads: a deleted
  // code just reads back as "no code set".
  `ALTER TABLE promo_settings ADD COLUMN IF NOT EXISTS post_trial_code_id INTEGER`,

  // Pay first, register after: the landing page sells a plan to somebody with no account yet.
  // Their order has no user until they claim it, so user_id may be null - every reader already
  // filters on it or counts it with COUNT(DISTINCT), which skips a null. The claim code is kept
  // only as its SHA-256, like a refresh token; guest_name/guest_phone are what the sales chat is
  // told and what the registration form is prefilled with. Dropping NOT NULL on a column that
  // has it is a catalogue change with no table rewrite, and re-running it is a no-op.
  `ALTER TABLE payment_orders ALTER COLUMN user_id DROP NOT NULL`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS claim_token_hash VARCHAR(64)`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS guest_name VARCHAR(255)`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS guest_phone VARCHAR(50)`,
  `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_orders_claim_token ON payment_orders(claim_token_hash) WHERE claim_token_hash IS NOT NULL`,

  // Who asked not to get the bulk emails (lib/unsubscribe.ts): the discount offer, the free-week
  // reminder and the admin broadcast all skip a user listed here; password resets and score
  // reports do not look. One row per user, gone again if they resubscribe. `source` is how they
  // left - 'one_click' from the mail client's own button, 'page' from the email's footer link.
  // No foreign key, for the reason offer_emails has none: no lock on `users`.
  `CREATE TABLE IF NOT EXISTS email_unsubscribes (
     user_id         INTEGER      PRIMARY KEY,
     source          VARCHAR(20)  NOT NULL DEFAULT 'page',
     unsubscribed_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
   )`,

  // The offline teacher (lib/offlineTeacher.ts): a teacher of the centre's in-person classes who
  // gets Pro and every lesson open, with no homework gate. Its own account type, added the way
  // CASHIER was - ADD VALUE cannot run inside a transaction block, and an existing value is a
  // no-op. The Pro itself is an ordinary subscriptions row (payment_provider 'staff'), so nothing
  // else in the schema changes.
  `__AUTOCOMMIT__:ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'OFFLINE_TEACHER'`,

  // ── The CRM (api/src/modules/crm), which replaces the kassa journal ─────────────────────────
  //
  // Two account types, added the way CASHIER was. A MANAGER sells: they see every pupil, so
  // nobody is entered twice, but only their own money. The HEAD_MANAGER sees all of it, moves
  // pupils between managers, and sets the prices - the website's two plans among them.
  `__AUTOCOMMIT__:ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'MANAGER'`,
  `__AUTOCOMMIT__:ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'HEAD_MANAGER'`,

  // What is sold. A row with `tier` set IS a website plan: its price is what Payme charges and
  // what the landing page shows, so the head manager changing it in the CRM changes the site.
  // `grants_plan` + `months` is the access a purchase writes into `subscriptions`; a Telegram
  // group with a real teacher is Pro plus `telegram_link`, which the manager hands the pupil.
  // `channel` is the old kassa's split (online / offline / books), kept for the reports.
  `CREATE TABLE IF NOT EXISTS crm_products (
     id             SERIAL        PRIMARY KEY,
     name           VARCHAR(120)  NOT NULL,
     channel        VARCHAR(20)   NOT NULL DEFAULT 'online',
     tier           VARCHAR(10),
     grants_plan    VARCHAR(10),
     months         INTEGER       NOT NULL DEFAULT 1,
     price_uzs      BIGINT        NOT NULL,
     teacher_name   VARCHAR(120),
     telegram_link  VARCHAR(500),
     description    TEXT,
     is_active      BOOLEAN       NOT NULL DEFAULT TRUE,
     sort_order     INTEGER       NOT NULL DEFAULT 0,
     updated_by_id  INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     CONSTRAINT ck_crm_products_channel CHECK (channel IN ('online', 'offline', 'books', 'other')),
     CONSTRAINT ck_crm_products_tier CHECK (tier IS NULL OR tier IN ('basic', 'premium')),
     CONSTRAINT ck_crm_products_plan CHECK (grants_plan IS NULL OR grants_plan IN ('basic', 'premium')),
     CONSTRAINT ck_crm_products_tier_plan CHECK (tier IS NULL OR grants_plan = tier),
     CONSTRAINT ck_crm_products_months CHECK (months BETWEEN 1 AND 36),
     CONSTRAINT ck_crm_products_price CHECK (price_uzs > 0 AND price_uzs <= 1000000000)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_products_tier ON crm_products(tier) WHERE tier IS NOT NULL`,
  // The two website plans, at the prices the code has charged until now. Inserted once each:
  // after that the row is the price, and a deploy never puts the old number back.
  `INSERT INTO crm_products (name, channel, tier, grants_plan, months, price_uzs, description, sort_order)
   SELECT 'Standard', 'online', 'basic', 'basic', 1, 359000,
          'Platformadagi barcha raqamli resurslar: video darslar, testlar, mock imtihonlar', 1
    WHERE NOT EXISTS (SELECT 1 FROM crm_products WHERE tier = 'basic')`,
  `INSERT INTO crm_products (name, channel, tier, grants_plan, months, price_uzs, description, sort_order)
   SELECT 'Pro', 'online', 'premium', 'premium', 1, 1399000,
          'Standard + Telegramdagi jonli guruh darslari, haqiqiy ustoz bilan', 2
    WHERE NOT EXISTS (SELECT 1 FROM crm_products WHERE tier = 'premium')`,

  // A pupil as sales sees them: maybe not on the platform yet (a trial-lesson lead), maybe never.
  // `user_id` is their platform account once one is linked; `phone` is normalizePhone's digits,
  // unique among live rows so the same number cannot be entered twice by two managers.
  // `legacy_key` marks a pupil the old kassa journal was turned into.
  `CREATE TABLE IF NOT EXISTS crm_students (
     id             SERIAL        PRIMARY KEY,
     full_name      VARCHAR(255)  NOT NULL,
     phone          VARCHAR(20),
     parent_phone   VARCHAR(20),
     email          VARCHAR(255),
     user_id        INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     manager_id     INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     source         VARCHAR(40),
     note           TEXT,
     legacy_key     VARCHAR(300),
     request_id     UUID,
     created_by_id  INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     deleted_at     TIMESTAMPTZ,
     deleted_by_id  INTEGER       REFERENCES users(id) ON DELETE SET NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_students_phone ON crm_students(phone) WHERE phone IS NOT NULL AND deleted_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_students_user ON crm_students(user_id) WHERE user_id IS NOT NULL AND deleted_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_students_request_id ON crm_students(request_id) WHERE request_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_students_legacy ON crm_students(legacy_key) WHERE legacy_key IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS ix_crm_students_manager ON crm_students(manager_id)`,

  // The money. A top-up puts so'm on the pupil's balance and is the kassa's income (unless it is
  // a bonus, `is_income` false); a purchase spends the balance, opens what the product grants,
  // and is the sale. Balance = top-ups - purchases over live rows. The manager is copied onto
  // the row when it is written, so moving a pupil later does not move last month's money.
  // `paid_on` is the Tashkent day. `legacy_kassa_id` ties an imported row to kassa_payments.
  `CREATE TABLE IF NOT EXISTS crm_ledger (
     id               SERIAL        PRIMARY KEY,
     student_id       INTEGER       NOT NULL REFERENCES crm_students(id),
     kind             VARCHAR(10)   NOT NULL,
     amount_uzs       BIGINT        NOT NULL,
     method           VARCHAR(20)   NOT NULL,
     is_income        BOOLEAN       NOT NULL DEFAULT TRUE,
     product_id       INTEGER       REFERENCES crm_products(id) ON DELETE SET NULL,
     product_name     VARCHAR(120),
     list_price_uzs   BIGINT,
     manager_id       INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     manager_name     VARCHAR(255),
     access_plan      VARCHAR(10),
     access_until     TIMESTAMPTZ,
     note             TEXT,
     paid_on          DATE          NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Tashkent')::date),
     request_id       UUID,
     legacy_kassa_id  INTEGER,
     created_by_id    INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     created_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     deleted_at       TIMESTAMPTZ,
     deleted_by_id    INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     CONSTRAINT ck_crm_ledger_kind CHECK (kind IN ('topup', 'purchase')),
     CONSTRAINT ck_crm_ledger_amount CHECK (amount_uzs > 0 AND amount_uzs <= 10000000000),
     CONSTRAINT ck_crm_ledger_method CHECK (method IN ('cash', 'card', 'transfer', 'payme', 'balance')),
     CONSTRAINT ck_crm_ledger_purchase CHECK (kind = 'topup' OR (method = 'balance' AND NOT is_income))
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_ledger_request_id ON crm_ledger(request_id) WHERE request_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_ledger_legacy ON crm_ledger(legacy_kassa_id, kind) WHERE legacy_kassa_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS ix_crm_ledger_student ON crm_ledger(student_id)`,
  `CREATE INDEX IF NOT EXISTS ix_crm_ledger_paid_on ON crm_ledger(paid_on)`,
  `CREATE INDEX IF NOT EXISTS ix_crm_ledger_manager ON crm_ledger(manager_id)`,

  // The free trial lesson ("probniy dars") a manager books for a lead.
  `CREATE TABLE IF NOT EXISTS crm_trials (
     id             SERIAL        PRIMARY KEY,
     student_id     INTEGER       NOT NULL REFERENCES crm_students(id),
     subject        VARCHAR(60)   NOT NULL,
     scheduled_at   TIMESTAMPTZ   NOT NULL,
     teacher_name   VARCHAR(120),
     note           TEXT,
     status         VARCHAR(12)   NOT NULL DEFAULT 'planned',
     manager_id     INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     created_by_id  INTEGER       REFERENCES users(id) ON DELETE SET NULL,
     created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
     CONSTRAINT ck_crm_trials_status CHECK (status IN ('planned', 'done', 'no_show', 'cancelled'))
   )`,
  `CREATE INDEX IF NOT EXISTS ix_crm_trials_student ON crm_trials(student_id)`,
  `CREATE INDEX IF NOT EXISTS ix_crm_trials_scheduled ON crm_trials(scheduled_at)`,

  // A pupil whose email is a student account's is linked to it without a manager searching
  // (crm/service.ts autoLink). A boss's unlink sets `auto_link_off`, so the match does not put
  // the same account straight back; a hand link or a new email clears it. The index is the
  // lookup a pupil's dashboard makes: an unlinked live pupil by email (stored lowercased).
  `ALTER TABLE crm_students ADD COLUMN IF NOT EXISTS auto_link_off BOOLEAN NOT NULL DEFAULT false`,
  `CREATE INDEX IF NOT EXISTS ix_crm_students_unlinked_email ON crm_students(email)
     WHERE email IS NOT NULL AND user_id IS NULL AND deleted_at IS NULL`,
  `ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS screenshot TEXT`,
  `ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS page_path VARCHAR(500)`,
  `CREATE TABLE IF NOT EXISTS website_orders (
    id SERIAL PRIMARY KEY, payload JSONB NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'new',
    manager_id INTEGER REFERENCES users(id), crm_student_id INTEGER REFERENCES crm_students(id),
    purchase_request_id UUID UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (status IN ('new','in_process','accepted','rejected','sold'))
  )`,
  `CREATE INDEX IF NOT EXISTS ix_website_orders_status ON website_orders(status, created_at)`,
  `CREATE TABLE IF NOT EXISTS course_topic_order_groups (
    course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL,
    group_id INTEGER NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
    PRIMARY KEY(course_id, group_id),
    FOREIGN KEY(order_id, course_id) REFERENCES course_topic_orders(id, course_id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS crm_platform_trials (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    granted_by INTEGER REFERENCES users(id), expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `__AUTOCOMMIT__:ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'CHECKER'`,
  `CREATE TABLE IF NOT EXISTS content_activity (
    id BIGSERIAL PRIMARY KEY, actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name VARCHAR(255) NOT NULL, actor_role VARCHAR(30) NOT NULL,
    entity_type VARCHAR(30) NOT NULL, entity_id INTEGER NOT NULL,
    action VARCHAR(20) NOT NULL CHECK (action IN ('corrected', 'reviewed', 'needs_work')),
    changed_fields JSONB NOT NULL DEFAULT '[]', note VARCHAR(1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS ix_content_activity_created ON content_activity(created_at)`,
  `CREATE INDEX IF NOT EXISTS ix_content_activity_entity ON content_activity(entity_type, entity_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS client_heartbeats (
    platform VARCHAR(10) NOT NULL CHECK (platform IN ('web','android','ios')),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version VARCHAR(50) NOT NULL, last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY(platform, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_client_heartbeats_seen ON client_heartbeats(last_seen_at)`,
  // Which mock folder (a course with is_mock_course) a mock test sits in. NULL = the main
  // folder, the oldest mock course, so every test that existed before this column stays put.
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS mock_course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS ix_tests_mock_course_id ON tests(mock_course_id)`,
  // total_tests_taken used to count sittings, so a retake counted as a second test; it now
  // counts distinct tests (updateStudentAnalytics). This brings the stored rows in line
  // without waiting for each student's next recalculation. The scope filter is
  // isFullScope's: a section-only attempt never counted. Rows already right are not touched,
  // so after the first deploy it matches nothing.
  `UPDATE student_analytics sa SET total_tests_taken = t.n, updated_at = now()
     FROM (SELECT user_id, count(DISTINCT test_id)::int AS n
             FROM test_attempts
            WHERE status = 'COMPLETED'
              AND coalesce(domain_breakdown -> '_config' ->> 'scope', 'full') = 'full'
            GROUP BY user_id) t
    WHERE sa.user_id = t.user_id AND sa.total_tests_taken <> t.n`,
  // Vocabulary units were cut from A-Z word lists 25 at a time (the import page re-chunks
  // whatever it is given), so Units 1-3 were all A words. The next statement deals the words
  // of every such book back out so each unit spans the alphabet. This snapshot of where every
  // word sat before is the way back; IF NOT EXISTS keeps it the first deploy's picture.
  `CREATE TABLE IF NOT EXISTS vocabulary_words_az_backup AS
     SELECT id, set_id, order_index, now() AS saved_at FROM vocabulary_words`,
  // Only books that read A-Z (the first letter goes up or stays level on 90%+ of steps, over
  // 20+ steps and 2+ units) are touched; a book in any other order is left exactly as it is.
  // Unit k takes every K-th word (K = units with words), so it holds A to Z, in a scrambled
  // order (md5 of the id); each unit keeps its size and every word keeps its id, so progress,
  // quiz results and the app's per-word state follow the word. A mixed book no longer reads
  // A-Z, so later deploys match nothing. Never runs without the snapshot above.
  `WITH placed AS (
     SELECT w.id, w.set_id, s.book_id,
            lower(substring(w.word FROM '[A-Za-z]')) AS letter,
            row_number() OVER (PARTITION BY s.book_id
                                   ORDER BY s.order_index, s.id, w.order_index, w.id) - 1 AS pos
       FROM vocabulary_words w JOIN vocabulary_sets s ON s.id = w.set_id
   ),
   stepped AS (
     SELECT book_id, set_id,
            letter >= lag(letter) OVER (PARTITION BY book_id ORDER BY pos) AS up
       FROM placed
   ),
   az_books AS (
     SELECT book_id, count(DISTINCT set_id)::int AS k
       FROM stepped
      GROUP BY book_id
     HAVING count(DISTINCT set_id) >= 2 AND count(up) >= 20 AND avg(up::int) >= 0.9
   ),
   slots AS (
     SELECT s.id AS set_id, s.book_id, count(w.id)::int AS n,
            coalesce(sum(count(w.id)) OVER (PARTITION BY s.book_id ORDER BY s.order_index, s.id
                     ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::int AS start
       FROM vocabulary_sets s LEFT JOIN vocabulary_words w ON w.set_id = s.id
      WHERE s.book_id IN (SELECT book_id FROM az_books)
      GROUP BY s.id, s.book_id, s.order_index
   ),
   dealt AS (
     SELECT p.id, p.book_id,
            row_number() OVER (PARTITION BY p.book_id
                                   ORDER BY p.pos % b.k, md5(p.id::text), p.id) - 1 AS r
       FROM placed p JOIN az_books b ON b.book_id = p.book_id
   )
   UPDATE vocabulary_words w
      SET set_id = sl.set_id, order_index = d.r - sl.start
     FROM dealt d
     JOIN slots sl ON sl.book_id = d.book_id AND d.r >= sl.start AND d.r < sl.start + sl.n
    WHERE w.id = d.id
      AND (w.set_id, w.order_index) IS DISTINCT FROM (sl.set_id, (d.r - sl.start)::int)
      AND to_regclass('vocabulary_words_az_backup') IS NOT NULL`,

  // "Open up to" for one pupil (2026-11-20): a teacher opens lessons further for a single pupil
  // of a group than for the group, so a pupil who is behind on 70% can still keep up. The
  // pupil's window is GREATEST(group's, this row's); it only ever widens. A row counts only
  // while the group still links the course and the pupil is still in the group.
  `CREATE TABLE IF NOT EXISTS group_student_unlocks (
     id                    SERIAL      PRIMARY KEY,
     group_id              INTEGER     NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
     student_id            INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     course_id             INTEGER     NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
     unlocked_lesson_count INTEGER     NOT NULL DEFAULT 0,
     created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT uq_group_student_unlocks UNIQUE (group_id, student_id, course_id)
   )`,
  `CREATE INDEX IF NOT EXISTS ix_group_student_unlocks_student_course ON group_student_unlocks(student_id, course_id)`,

  // Why a checkout was not paid (2026-11-21): the pupil is asked once, on their next visit, and the
  // answer is shown to the managers in the Kassa ("Didn't pay"). One answer per order; `skipped` is
  // the card closed without one. A table of its own, not columns on payment_orders, so a migration
  // that cannot take its lock never touches the Payme path's reads.
  `CREATE TABLE IF NOT EXISTS payment_order_feedback (
     order_id   INTEGER     PRIMARY KEY REFERENCES payment_orders(id) ON DELETE CASCADE,
     user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     reason     VARCHAR(32) NOT NULL,
     note       TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS ix_payment_order_feedback_user ON payment_order_feedback(user_id, created_at)`,

  // Rahmat / Multicard checkout (2026-11-23): the second way to pay, for pupils without Payme.
  // One row per order sent to Multicard; the order itself stays an ordinary payment_orders row,
  // so every report that counts paid orders counts these. A table of its own for the same reason
  // as payment_order_feedback: a migration that cannot take its lock never touches the Payme
  // path's reads. `invoice_uuid` is Multicard's id for the invoice, `payment_uuid` the payment
  // its success callback named (set once; a second payment on one invoice is refunded).
  `CREATE TABLE IF NOT EXISTS multicard_invoices (
     order_id      INTEGER     PRIMARY KEY REFERENCES payment_orders(id) ON DELETE CASCADE,
     invoice_uuid  VARCHAR(64) NOT NULL UNIQUE,
     checkout_url  TEXT        NOT NULL,
     amount_tiyin  INTEGER     NOT NULL,
     status        VARCHAR(20) NOT NULL DEFAULT 'draft',
     payment_uuid  VARCHAR(64),
     ps            VARCHAR(32),
     billing_id    VARCHAR(64),
     receipt_url   TEXT,
     paid_at       TIMESTAMPTZ,
     reverted_at   TIMESTAMPTZ,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,

  // One lesson opened for one pupil (2026-11-24): a teacher or admin opens a single topic for a
  // pupil without widening their whole "Open up to" window — the lesson after a pupil's window,
  // or one far ahead. Its lessons are not capped and it skips the 70% gate, like a topic inside
  // the window. Counts only while the group is active, still links the course and still has the
  // pupil (../modules/courses/teacherWindow.ts). A table of its own, so a migration that cannot
  // take its lock leaves every existing read alone.
  `CREATE TABLE IF NOT EXISTS group_student_topic_opens (
     id          SERIAL      PRIMARY KEY,
     group_id    INTEGER     NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
     student_id  INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     course_id   INTEGER     NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
     topic_id    INTEGER     NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT uq_group_student_topic_opens UNIQUE (group_id, student_id, topic_id)
   )`,
  `CREATE INDEX IF NOT EXISTS ix_group_student_topic_opens_student_course ON group_student_topic_opens(student_id, course_id)`,

  // One lesson opened for a whole group (2026-11-24): the same as group_student_topic_opens, for
  // every pupil of the group at once, pupils who join later included. A table of its own for the
  // same reason.
  `CREATE TABLE IF NOT EXISTS group_topic_opens (
     id          SERIAL      PRIMARY KEY,
     group_id    INTEGER     NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
     course_id   INTEGER     NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
     topic_id    INTEGER     NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT uq_group_topic_opens UNIQUE (group_id, topic_id)
   )`,
  `CREATE INDEX IF NOT EXISTS ix_group_topic_opens_group_course ON group_topic_opens(group_id, course_id)`,

  // Course unit tests (2026-11-26): a test can belong to a course as a unit test, sat after a
  // lesson of that course (unit_after_lesson_id) in the real exam UI. A unit test never shows in
  // the tests catalogue or the admin tests list and never counts toward scores or "tests taken"
  // (../modules/courses/unitTests.ts). Deleting the course deletes its unit tests; deleting the
  // lesson leaves the test, unanchored, for an admin to move. courses.unit_test_every is how many
  // lessons apart the editor suggests a unit test (default 5).
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS unit_course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE`,
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS unit_after_lesson_id INTEGER REFERENCES topic_lessons(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS ix_tests_unit_course_id ON tests(unit_course_id)`,
  `ALTER TABLE courses ADD COLUMN IF NOT EXISTS unit_test_every INTEGER NOT NULL DEFAULT 5`,

  // Whether a group's "Open up to N lessons" also skips the 70% homework gate (2026-11-26). Since
  // b99324b it skipped it in every course, and Math opened for whole groups that had not scored
  // 70%: Math wants the window to cap lessons only, English wants it to open them outright. A new
  // course starts with the gate kept (false). Set once, when the column is added, to keep today's
  // behaviour on every regular course that is not a Math one; after that it is the admin's switch
  // in the course editor, and this never touches it again.
  `DO $$ BEGIN
     IF NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'window_skips_gate'
     ) THEN
       ALTER TABLE courses ADD COLUMN window_skips_gate BOOLEAN NOT NULL DEFAULT false;
       UPDATE courses SET window_skips_gate = true
        WHERE NOT is_mock_course AND title NOT ILIKE '%math%' AND title NOT ILIKE '%matem%';
     END IF;
   END $$`,

  // Pupils kicked from a group kept the course (2026-11-26). Joining a group writes a
  // course_enrollments row per linked course, and an enrollment opens the whole course by itself;
  // removing the pupil deleted only the group membership. The code now takes those rows away on
  // the way out (../modules/teacher/routes.ts dropGroupEnrollments); this takes away the ones
  // already left behind. A group-made row is one with no enrolled_by_admin_id (the admin enroll,
  // Python's and this one, always set it), on a course some group links. Only for pupils who are no
  // longer in any group at all: unlinking a course from a group deliberately leaves its pupils the
  // course (DELETE /teacher/groups/:g/courses/:c), and a pupil still in a group may be one of
  // those, so nobody in a group loses anything here. Once only: the rows go to
  // course_enrollments_kick_backup first, and that table existing is what stops a second run.
  // Restore with INSERT INTO course_enrollments (id, user_id, course_id, enrolled_at,
  // enrolled_by_admin_id) SELECT id, user_id, course_id, enrolled_at, enrolled_by_admin_id FROM
  // course_enrollments_kick_backup.
  `DO $$ BEGIN
     IF to_regclass('public.course_enrollments_kick_backup') IS NULL THEN
       CREATE TABLE course_enrollments_kick_backup AS
         SELECT e.*, NOW() AS backed_up_at
           FROM course_enrollments e
          WHERE e.enrolled_by_admin_id IS NULL
            AND (
              EXISTS (SELECT 1 FROM group_course_links l WHERE l.course_id = e.course_id)
              OR EXISTS (SELECT 1 FROM teacher_groups g WHERE g.course_id = e.course_id)
            )
            AND NOT EXISTS (
              SELECT 1 FROM group_enrollments ge WHERE ge.student_id = e.user_id AND ge.is_active
            );
       DELETE FROM course_enrollments
        WHERE id IN (SELECT id FROM course_enrollments_kick_backup);
     END IF;
   END $$`,

  // A unit test can be a question pool (2026-11-28): the admin imports 50 questions and each
  // sitting gets unit_pick_count of them at random, drawn when the attempt starts and kept in its
  // _config (../modules/attempts/routes.ts), so a refresh resumes the same paper. NULL serves
  // every question, which is what every unit test made before this does.
  `ALTER TABLE tests ADD COLUMN IF NOT EXISTS unit_pick_count INTEGER`,

  // Which courses the phone app lists (2026-11-29). The admin switches each one on or off under
  // Admin → Mobile app; the website ignores it. A mock course holds mock tests, which the app
  // cannot run, so those start switched off. Set once, when the column is added; after that it
  // is only the admin's switch.
  `DO $$ BEGIN
     IF NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'show_in_app'
     ) THEN
       ALTER TABLE courses ADD COLUMN show_in_app BOOLEAN NOT NULL DEFAULT true;
       UPDATE courses SET show_in_app = false WHERE is_mock_course;
     END IF;
   END $$`,
];

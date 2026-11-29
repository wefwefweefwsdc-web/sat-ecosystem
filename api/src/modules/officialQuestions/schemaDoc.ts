/**
 * `GET /admin/official-questions/schema` — the prompt an admin pastes into an AI along with a
 * scanned College Board exam, plus the topic list the answer has to choose its tags from.
 *
 * Like the Test-Builder importer's schema route this is documentation served as JSON, so it is
 * reproduced character for character from backend/app/api/v1/endpoints/official_questions.py:
 * the admin page shows it verbatim and the model reads it verbatim.
 *
 * Unlike that one, the topic list is NOT a private copy — the Python file builds the prompt out
 * of `core.sat_topics.DOMAIN_TOPICS` and serves the same dict back under `domains`, so this file
 * builds it out of `lib/satTopics` the same way. Reword a topic there and both halves move
 * together, which is the point of keeping one list.
 */
import { DOMAIN_TOPICS } from "../../lib/satTopics";

const PROMPT_HEAD =
  "You are converting official College Board SAT questions into structured JSON.\n" +
  "\n" +
  "Output a single JSON object: {\"questions\": [ ... ]}\n" +
  "\n" +
  "Each question object MUST have these fields:\n" +
  "- \"section\": \"reading_writing\" or \"math\"\n" +
  "- \"domain\": one of:\n" +
  "    reading_writing → \"information_and_ideas\" | \"craft_and_structure\" | \"expression_of_ideas\" | \"standard_english_conventions\"\n" +
  "    math → \"algebra\" | \"advanced_math\" | \"problem_solving_data_analysis\" | \"geometry_trigonometry\"\n" +
  "- \"skill_tags\": array with exactly ONE official SAT topic string (see list below)\n" +
  "- \"difficulty\": \"easy\" | \"medium\" | \"hard\"\n" +
  "- \"question_type\": \"multiple_choice\" | \"multiple_choice_math\" | \"student_produced_response\"\n" +
  "    (use multiple_choice for RW, multiple_choice_math for math MCQ, student_produced_response for grid-in)\n" +
  "- \"question_text\": full question text, exactly as printed (LaTeX math wrapped in $...$)\n" +
  "- \"options\": array of {id, text} — required for MCQ, omit for grid-in\n" +
  "    e.g. [{\"id\":\"A\",\"text\":\"Paris\"},{\"id\":\"B\",\"text\":\"London\"},...]\n" +
  "- \"correct_answer\": array with the correct option id(s), e.g. [\"A\"] or [\"3/4\",\"0.75\",\".75\"]\n" +
  "- \"explanation\": full written explanation of why the answer is correct\n" +
  "- \"question_image_url\": null (leave null; images will be added manually later)\n" +
  "\n" +
  "Official SAT skill topics by domain:\n";

const PROMPT_TAIL =
  "\n" +
  "\n" +
  "Rules:\n" +
  "- Do NOT skip questions. Include every question in the PDF.\n" +
  "- Copy question text verbatim. Wrap math expressions in $...$.\n" +
  "- If a question references a figure/graph/table, still include it with question_image_url: null.\n" +
  "- Explanations must be complete — include the reasoning, not just \"The answer is A\".\n" +
  "- Return ONLY valid JSON. No markdown, no code fences, no extra text.\n";

/**
 * `"\n".join(f'  {domain}:\n' + "\n".join(f'    - "{t}"' for t in topics) …)` — the domains in
 * insertion order, each followed by its indented topic list.
 */
const DOMAIN_BLOCK = Object.entries(DOMAIN_TOPICS)
  .map(([domain, topics]) => `  ${domain}:\n` + topics.map((t) => `    - "${t}"`).join("\n"))
  .join("\n");

const AI_PROMPT = PROMPT_HEAD + DOMAIN_BLOCK + PROMPT_TAIL;

export function officialSchemaDoc(): Record<string, unknown> {
  return {
    prompt: AI_PROMPT,
    domains: DOMAIN_TOPICS,
    example: {
      questions: [
        {
          section: "math",
          domain: "algebra",
          skill_tags: ["Linear functions"],
          difficulty: "medium",
          question_type: "multiple_choice_math",
          question_text: "The function $f$ is defined by $f(x) = 3x + 7$. What is $f(5)$?",
          options: [
            { id: "A", text: "15" },
            { id: "B", text: "22" },
            { id: "C", text: "21" },
            { id: "D", text: "8" },
          ],
          correct_answer: ["B"],
          explanation: "Substitute x = 5: f(5) = 3(5) + 7 = 15 + 7 = 22. The answer is B.",
          question_image_url: null,
        },
        {
          section: "reading_writing",
          domain: "craft_and_structure",
          skill_tags: ["Words in Context"],
          difficulty: "easy",
          question_type: "multiple_choice",
          question_text: 'As used in line 12, "obscure" most nearly means',
          options: [
            { id: "A", text: "hidden" },
            { id: "B", text: "famous" },
            { id: "C", text: "bright" },
            { id: "D", text: "simple" },
          ],
          correct_answer: ["A"],
          explanation:
            'In context, the author uses "obscure" to describe something not well known or hard to find, so "hidden" is the closest match.',
          question_image_url: null,
        },
      ],
    },
  };
}

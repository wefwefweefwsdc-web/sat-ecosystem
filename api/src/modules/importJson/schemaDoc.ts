/**
 * `GET /import/schema` — the prompt an admin pastes into an AI along with a scanned exam, and
 * the shape they should ask it for. It began as a character-for-character copy of
 * backend/app/api/v1/endpoints/import_json.py, and has since gained the rules `html.ts` relies
 * on: the allowed tags, `\$` for money, and tables as data placed with `[[TABLE n]]`. The admin
 * page shows it verbatim and the model reads it verbatim, so a reworded sentence is a different
 * instruction — and the converter is written to tolerate the model ignoring any of it.
 *
 * Figures are the same idea as tables: the model writes each graph, chart or diagram as JSON, and
 * the importer draws it. Their part of the prompt, `FIGURE_PROMPT`, lives with the renderers in
 * `@sat/contracts/figures`, so the field names it teaches are the ones the renderers read.
 *
 * The two skill lists are the file's own copies, not `lib/satTopics.ts`. They happen to hold
 * the same strings today; the Python file keeps them separate, so this one does too rather
 * than quietly binding a prompt to a list maintained for the retagger.
 */

import { FIGURE_PROMPT } from "@sat/contracts/figures";

const SAT_MATH_SKILLS = [
  "Linear equations in one variable",
  "Linear functions",
  "Linear equations in two variables",
  "Systems of two linear equations in two variables",
  "Linear inequalities in one or two variables",
  "Nonlinear functions",
  "Nonlinear equations in one variable and systems of equations in two variables",
  "Equivalent expressions",
  "Ratios, rates, proportional relationships, and units",
  "Percentages",
  "One-variable data: Distributions and measures of center and spread",
  "Two-variable data: Models and scatterplots",
  "Probability and conditional probability",
  "Inference from sample statistics and margin of error",
  "Evaluating statistical claims: Observational studies and experiments",
  "Area and volume",
  "Lines, angles, and triangles",
  "Right triangles and trigonometry",
  "Circles",
];

const SAT_RW_SKILLS = [
  "Central Ideas and Details",
  "Inferences",
  "Command of Evidence",
  "Words in Context",
  "Text Structure and Purpose",
  "Cross-Text Connections",
  "Rhetorical Synthesis",
  "Transitions",
  "Boundaries",
  "Form, Structure, and Sense",
];

const mathSkillsStr = SAT_MATH_SKILLS.join(" | ");
const rwSkillsStr = SAT_RW_SKILLS.join(" | ");

export function importSchemaDoc(): Record<string, unknown> {
  return {
    prompt:
      "You are converting a SAT exam PDF into a structured JSON. " +
      "Follow the schema below exactly. " +
      "\n\n" +
      "FORMATTING RULES — follow these precisely:\n" +
      "1. UNDERLINED TEXT: When the original PDF underlines a word or phrase in a question, passage, or answer option, " +
      "wrap it in an HTML underline tag: <u>underlined text</u>. " +
      "Do not use any other markup for underlines.\n" +
      "2. PARAGRAPH BREAKS: In the 'passage' and 'question_text' fields, separate paragraphs with a blank line (\\n\\n). " +
      "Do NOT collapse multiple paragraphs into a single block of text — preserve every paragraph break as \\n\\n. " +
      "A bulleted or numbered list item should also start on its own line.\n" +
      "3. MATH / LATEX: For all math questions, format every mathematical expression using LaTeX. " +
      "Use $...$ for inline math (e.g. $3x + 6 = 21$, $\\\\frac{1}{2}$) and $$...$$ for display-level equations " +
      "that should appear on their own line. Do not write raw fractions or expressions as plain text in math questions.\n" +
      "4. MONEY: A dollar sign that means money must be written as \\\\$ (e.g. \"a ticket costs \\\\$4.50\"), " +
      "so it is never read as the start of math. Only math goes between $...$.\n" +
      "5. OTHER MARKUP: The only HTML tags allowed are <u>, <em> (italics, e.g. the title of a work), <strong> (bold), " +
      "<sub> and <sup>. Do not use <p>, <div>, <span>, <table>, <br> or any attributes — use \\n\\n and \\n for breaks.\n" +
      "6. TABLES: Never draw a table in text. Put each table in the question's 'tables' list as " +
      "{\"title\": ..., \"headers\": [...], \"rows\": [[...], ...]}, with every cell a string, and write [[TABLE 1]], " +
      "[[TABLE 2]], ... in the passage or question_text exactly where each table appears (numbered from 1 in the order " +
      "of the 'tables' list). Cells follow the same rules as other text, including $...$ for math. " +
      "A table that is part of a shared passage is repeated in each question's 'tables' list, like the passage itself. " +
      "A graph or chart is not a table — it is a figure (see FIGURES below). Use an empty list when a question has no table.\n" +
      "\n" +
      FIGURE_PROMPT +
      "\n\n" +
      "OTHER RULES:\n" +
      "- image_note is only for a picture that cannot be written as a figure, such as a photograph or a painting: " +
      "describe it briefly. Leave it empty for everything else.\n" +
      "- Do NOT skip questions — include every question in the PDF.\n" +
      "- For passages shared by multiple questions, copy the full passage text into each question's 'passage' field.\n" +
      "- IMPORTANT — skill_tags: for every question, set skill_tags to a list containing exactly ONE topic " +
      "chosen from the official SAT topic list below that best matches the question. " +
      "Do not invent new tags — only use values from the list. " +
      `Math questions must use one of: ${mathSkillsStr}. ` +
      `Reading & Writing questions must use one of: ${rwSkillsStr}.`,
    schema: {
      title: "string — e.g. 'SAT November 2023'",
      test_type: "full_test | section_test | module_test | mini_test",
      description: "string (optional)",
      modules: [
        {
          section: "reading_writing | math",
          module: "module_1 | module_2",
          difficulty: "standard | easier | harder  (use 'standard' for module_1, set for adaptive module_2)",
          time_limit_minutes: "integer (32 for RW module, 35 for Math module)",
          questions: [
            {
              question_number: "integer starting from 1",
              question_type: "multiple_choice | multiple_choice_math | student_produced_response",
              passage:
                "string | null — full passage text for RW questions. Preserve paragraph breaks as \\n\\n. Use <u>text</u> for underlined words. Write [[TABLE n]] where table n appears and [[FIGURE n]], on its own line, where figure n appears.",
              passage_title: "string | null — passage title if given",
              question_text:
                "string — the question stem. Use <u>text</u> for underlined words. Use \\n\\n for paragraph breaks. Use $...$ for inline math and $$...$$ for display math. Write \\$ for money. Write [[TABLE n]] where table n appears and [[FIGURE n]], on its own line, where figure n appears.",
              image_note:
                "string — only for a picture that cannot be written as a figure (a photograph, a painting). Leave empty otherwise.",
              options: [
                {
                  id: "A",
                  text: "option text — empty when the choice is only a figure",
                  figure: "only when the choice is a graph or diagram: a figure object (see FIGURES); otherwise leave this key out",
                },
                { id: "B", text: "option text" },
                { id: "C", text: "option text" },
                { id: "D", text: "option text" },
              ],
              correct_answer: "A | B | C | D  (or list of strings for grid-in e.g. ['1/2', '0.5'])",
              domain:
                "craft_and_structure | information_and_ideas | standard_english_conventions | expression_of_ideas | algebra | advanced_math | problem_solving_data_analysis | geometry_trigonometry",
              difficulty: "easy | medium | hard",
              explanation: "string | null — brief explanation of correct answer",
              skill_tags: [
                "REQUIRED — pick exactly ONE from the official SAT topic list matching this question",
                `Math: ${mathSkillsStr}`,
                `RW: ${rwSkillsStr}`,
              ],
              tables: [
                {
                  title: "string | null — the table's title, if it has one",
                  headers: ["column heading", "column heading"],
                  rows: [
                    ["cell", "cell"],
                    ["cell", "cell"],
                  ],
                },
              ],
              figures: [
                {
                  type: "graph",
                  x: { min: -5, max: 5, step: 1, label: "x" },
                  y: { min: -5, max: 5, step: 1, label: "y" },
                  lines: ["y = 2x - 1"],
                },
              ],
            },
          ],
        },
      ],
    },
    example_rw_question: {
      question_number: 1,
      question_type: "multiple_choice",
      passage: "Scientists have long debated...",
      passage_title: "Adapted from 'The Science of Sleep'",
      question_text: "The main purpose of the passage is to",
      image_note: "",
      options: [
        { id: "A", text: "argue that sleep deprivation is dangerous", image_note: "" },
        { id: "B", text: "describe competing theories about sleep's function", image_note: "" },
        { id: "C", text: "explain the history of sleep research", image_note: "" },
        { id: "D", text: "summarize recent findings on dreams", image_note: "" },
      ],
      correct_answer: "B",
      domain: "craft_and_structure",
      difficulty: "medium",
      explanation: "The passage presents multiple scientific perspectives without endorsing one.",
      skill_tags: ["Text Structure and Purpose"],
    },
    example_math_grid_in: {
      question_number: 22,
      question_type: "student_produced_response",
      passage: null,
      question_text: "If $3x + 6 = 21$, what is the value of $x$?",
      image_note: "",
      options: null,
      correct_answer: ["5"],
      domain: "algebra",
      difficulty: "easy",
      explanation: "$3x = 15$, so $x = 5$",
      skill_tags: ["Linear equations in one variable"],
    },
    example_math_multiple_choice: {
      question_number: 15,
      question_type: "multiple_choice_math",
      passage: null,
      question_text: "Which expression is equivalent to $\\frac{x^2 - 9}{x - 3}$ for $x \\neq 3$?",
      image_note: "",
      options: [
        { id: "A", text: "$x - 3$", image_note: "" },
        { id: "B", text: "$x + 3$", image_note: "" },
        { id: "C", text: "$x^2 + 3$", image_note: "" },
        { id: "D", text: "$x - 9$", image_note: "" },
      ],
      correct_answer: "B",
      domain: "advanced_math",
      difficulty: "medium",
      explanation: "$x^2 - 9 = (x-3)(x+3)$, so $\\frac{x^2-9}{x-3} = x+3$",
      skill_tags: ["Equivalent expressions"],
    },
    example_rw_question_with_underline: {
      question_number: 5,
      question_type: "multiple_choice",
      passage:
        "The committee reviewed the proposal carefully.\n\nAfter lengthy deliberation, the members reached a consensus: the new policy would be adopted with minor revisions.",
      passage_title: null,
      question_text: "As used in the passage, the word <u>consensus</u> most nearly means",
      image_note: "",
      options: [
        { id: "A", text: "disagreement", image_note: "" },
        { id: "B", text: "general agreement", image_note: "" },
        { id: "C", text: "majority vote", image_note: "" },
        { id: "D", text: "formal declaration", image_note: "" },
      ],
      correct_answer: "B",
      domain: "craft_and_structure",
      difficulty: "easy",
      explanation: "Consensus means a general agreement among a group.",
      skill_tags: ["Words in Context"],
    },
    example_rw_question_with_table: {
      question_number: 9,
      question_type: "multiple_choice",
      passage:
        "A researcher studying urban gardens recorded how many times bees visited four plant species during one hour.\n\n[[TABLE 1]]\n\nThe researcher concluded that flower color alone does not explain how often bees visit a plant.",
      passage_title: null,
      question_text:
        "Which choice best describes data from the table that support the researcher's conclusion?",
      image_note: "",
      options: [
        { id: "A", text: "Lavender received more visits per hour than any other species did.", image_note: "" },
        {
          id: "B",
          text: "Lavender and salvia both have purple flowers, but lavender received nearly four times as many visits per hour as salvia did.",
          image_note: "",
        },
        { id: "C", text: "Marigold received the fewest visits per hour of the four species.", image_note: "" },
        { id: "D", text: "Borage and lavender received a similar number of visits per hour.", image_note: "" },
      ],
      correct_answer: "B",
      domain: "information_and_ideas",
      difficulty: "medium",
      explanation:
        "Two species with the same flower color received very different numbers of visits, so color alone cannot explain the difference.",
      skill_tags: ["Command of Evidence"],
      tables: [
        {
          title: "Bee Visits per Hour by Plant Species",
          headers: ["Plant species", "Flower color", "Visits per hour"],
          rows: [
            ["Lavender", "purple", "42"],
            ["Borage", "blue", "38"],
            ["Salvia", "purple", "11"],
            ["Marigold", "orange", "9"],
          ],
        },
      ],
    },
    example_rw_question_with_graph: {
      question_number: 11,
      question_type: "multiple_choice",
      passage:
        "Grapevines climb by wrapping tendrils around supports. For four species, a botanist counted how many tendrils grew directly opposite a leaf on the stem and how many did not.\n\n[[FIGURE 1]]\n\nThe botanist concluded that the species differ in where most of their tendrils grow: ______",
      passage_title: null,
      question_text: "Which choice most effectively uses data from the graph to complete the statement?",
      image_note: "",
      options: [
        { id: "A", text: "the fox grape had more tendrils opposite a leaf than any other species did." },
        { id: "B", text: "the muscadine had the fewest tendrils opposite a leaf of the four species." },
        {
          id: "C",
          text: "most tendrils grew opposite a leaf in the fox grape and the amur grape, but most did not in the riverbank grape and the muscadine.",
        },
        { id: "D", text: "the riverbank grape had more tendrils in all than the amur grape did." },
      ],
      correct_answer: "C",
      domain: "information_and_ideas",
      difficulty: "medium",
      explanation:
        "Only choice C compares, species by species, where most tendrils grew, which is what the conclusion is about.",
      skill_tags: ["Command of Evidence"],
      tables: [],
      figures: [
        {
          type: "bar_chart",
          title: "Tendril Position in Four Grape Species",
          categories: ["Fox grape", "Amur grape", "Riverbank grape", "Muscadine"],
          series: [
            { name: "Opposite a leaf", values: [180, 140, 95, 65] },
            { name: "Not opposite a leaf", values: [40, 50, 110, 120] },
          ],
          y: { min: 0, max: 200, step: 50, label: "Number of tendrils" },
          x_label: "Species",
        },
      ],
    },
    example_math_question_with_figure: {
      question_number: 7,
      question_type: "student_produced_response",
      passage: null,
      question_text: "[[FIGURE 1]]\n\nIn the figure, line $r$ is parallel to line $s$. What is the value of $x$?",
      image_note: "",
      options: null,
      correct_answer: ["128"],
      domain: "geometry_trigonometry",
      difficulty: "easy",
      explanation:
        "Corresponding angles are equal, so line $t$ also makes a $52°$ angle with line $r$. That angle and the angle marked $x°$ together form a straight angle, so $x = 180 - 52 = 128$.",
      skill_tags: ["Lines, angles, and triangles"],
      tables: [],
      figures: [
        {
          type: "geometry",
          points: {
            _r1: [-3, 2],
            _r2: [3.5, 2],
            _s1: [-3, 0],
            _s2: [3.5, 0],
            _t1: [-1.6, -1.2],
            _t2: [1.6, 2.9],
            _P: { intersection: ["r", "t"] },
            _Q: { intersection: ["s", "t"] },
          },
          elements: [
            { type: "line", id: "r", through: ["_r1", "_r2"], label: "r" },
            { type: "line", id: "s", through: ["_s1", "_s2"], label: "s" },
            { type: "line", id: "t", through: ["_t1", "_t2"], label: "t" },
            { type: "angle", vertex: "_P", from: "_t2", to: "_r1", label: "x°" },
            { type: "angle", vertex: "_Q", from: "_s2", to: "_t2", label: "52°" },
          ],
          not_to_scale: true,
        },
      ],
    },
    example_math_question_with_figure_choices: {
      question_number: 9,
      question_type: "multiple_choice_math",
      passage: null,
      question_text: "Which of the following is the graph of $y = 2x - 1$ in the $xy$-plane?",
      image_note: "",
      options: [
        { id: "A", text: "", figure: lineChoice("y = 2x + 1") },
        { id: "B", text: "", figure: lineChoice("y = 2x - 1") },
        { id: "C", text: "", figure: lineChoice("y = -2x - 1") },
        { id: "D", text: "", figure: lineChoice("y = 0.5x - 1") },
      ],
      correct_answer: "B",
      domain: "algebra",
      difficulty: "easy",
      explanation:
        "The graph of $y = 2x - 1$ crosses the $y$-axis at $(0, -1)$ and rises 2 units for each unit it runs to the right.",
      skill_tags: ["Linear functions"],
      tables: [],
      figures: [],
    },
  };
}

/** One answer choice of the figure-choices example: the same grid, a different line. */
function lineChoice(line: string): Record<string, unknown> {
  return {
    type: "graph",
    x: { min: -5, max: 5, step: 1, label: "x" },
    y: { min: -5, max: 5, step: 1, label: "y" },
    lines: [line],
  };
}

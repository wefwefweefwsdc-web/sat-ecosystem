/**
 * Port of backend/app/core/sat_topics.py.
 *
 * The official College Board SAT skill topics, by content domain. One list, three consumers:
 * the question retagger, the official-question importer, and the AI study plan generator.
 * They must agree exactly, because a topic string written by one is read by the others (and,
 * on the frontend, matched against the printed books' chapter map). Keys are QuestionDomain
 * values; do not reword a topic without updating the chapter map and any questions already
 * tagged with the old wording.
 *
 * Insertion order matters: the study-plan prompt lists the domains in this order, and the
 * prompt text is part of what the model sees.
 */
export const DOMAIN_TOPICS: Record<string, string[]> = {
  information_and_ideas: ["Central Ideas and Details", "Inferences", "Command of Evidence"],
  craft_and_structure: ["Words in Context", "Text Structure and Purpose", "Cross-Text Connections"],
  expression_of_ideas: ["Rhetorical Synthesis", "Transitions"],
  standard_english_conventions: ["Boundaries", "Form, Structure, and Sense"],
  algebra: [
    "Linear equations in one variable",
    "Linear functions",
    "Linear equations in two variables",
    "Systems of two linear equations in two variables",
    "Linear inequalities in one or two variables",
  ],
  advanced_math: [
    "Nonlinear functions",
    "Nonlinear equations in one variable and systems of equations in two variables",
    "Equivalent expressions",
  ],
  problem_solving_data_analysis: [
    "Ratios, rates, proportional relationships, and units",
    "Percentages",
    "One-variable data: Distributions and measures of center and spread",
    "Two-variable data: Models and scatterplots",
    "Probability and conditional probability",
    "Inference from sample statistics and margin of error",
    "Evaluating statistical claims: Observational studies and experiments",
  ],
  geometry_trigonometry: [
    "Area and volume",
    "Lines, angles, and triangles",
    "Right triangles and trigonometry",
    "Circles",
  ],
};

export const ALL_OFFICIAL_TOPICS: Set<string> = new Set(Object.values(DOMAIN_TOPICS).flat());

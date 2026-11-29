/**
 * Copy of frontend/src/lib/satTopics.ts — the official College Board taxonomy. Plain data with
 * no framework in it, so it moves across unchanged; the server keeps its own copy in
 * backend/app/core/sat_topics.py (api/src/lib/satTopics.ts) and validates against it.
 */
export const SAT_MATH_SKILLS: string[] = [
  'Linear equations in one variable',
  'Linear functions',
  'Linear equations in two variables',
  'Systems of two linear equations in two variables',
  'Linear inequalities in one or two variables',
  'Nonlinear functions',
  'Nonlinear equations in one variable and systems of equations in two variables',
  'Equivalent expressions',
  'Ratios, rates, proportional relationships, and units',
  'Percentages',
  'One-variable data: Distributions and measures of center and spread',
  'Two-variable data: Models and scatterplots',
  'Probability and conditional probability',
  'Inference from sample statistics and margin of error',
  'Evaluating statistical claims: Observational studies and experiments',
  'Area and volume',
  'Lines, angles, and triangles',
  'Right triangles and trigonometry',
  'Circles',
];

export const SAT_RW_SKILLS: string[] = [
  'Central Ideas and Details',
  'Inferences',
  'Command of Evidence',
  'Words in Context',
  'Text Structure and Purpose',
  'Cross-Text Connections',
  'Rhetorical Synthesis',
  'Transitions',
  'Boundaries',
  'Form, Structure, and Sense',
];

export const SAT_MATH_DOMAINS = [
  'algebra',
  'advanced_math',
  'problem_solving_data_analysis',
  'geometry_trigonometry',
];

export const SAT_RW_DOMAINS = [
  'craft_and_structure',
  'information_and_ideas',
  'standard_english_conventions',
  'expression_of_ideas',
];

export interface SATDomainGroup {
  domain: string;
  label: string;
  topics: string[];
}

export const SAT_RW_GROUPS: SATDomainGroup[] = [
  {
    domain: 'information_and_ideas',
    label: 'Information and Ideas',
    topics: ['Central Ideas and Details', 'Inferences', 'Command of Evidence'],
  },
  {
    domain: 'craft_and_structure',
    label: 'Craft and Structure',
    topics: ['Words in Context', 'Text Structure and Purpose', 'Cross-Text Connections'],
  },
  {
    domain: 'expression_of_ideas',
    label: 'Expression of Ideas',
    topics: ['Rhetorical Synthesis', 'Transitions'],
  },
  {
    domain: 'standard_english_conventions',
    label: 'Standard English Conventions',
    topics: ['Boundaries', 'Form, Structure, and Sense'],
  },
];

export const SAT_MATH_GROUPS: SATDomainGroup[] = [
  {
    domain: 'algebra',
    label: 'Algebra',
    topics: [
      'Linear equations in one variable',
      'Linear functions',
      'Linear equations in two variables',
      'Systems of two linear equations in two variables',
      'Linear inequalities in one or two variables',
    ],
  },
  {
    domain: 'advanced_math',
    label: 'Advanced Math',
    topics: [
      'Nonlinear functions',
      'Nonlinear equations in one variable and systems of equations in two variables',
      'Equivalent expressions',
    ],
  },
  {
    domain: 'problem_solving_data_analysis',
    label: 'Problem-Solving and Data Analysis',
    topics: [
      'Ratios, rates, proportional relationships, and units',
      'Percentages',
      'One-variable data: Distributions and measures of center and spread',
      'Two-variable data: Models and scatterplots',
      'Probability and conditional probability',
      'Inference from sample statistics and margin of error',
      'Evaluating statistical claims: Observational studies and experiments',
    ],
  },
  {
    domain: 'geometry_trigonometry',
    label: 'Geometry and Trigonometry',
    topics: [
      'Area and volume',
      'Lines, angles, and triangles',
      'Right triangles and trigonometry',
      'Circles',
    ],
  },
];

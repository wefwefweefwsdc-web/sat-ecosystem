/**
 * Which chapter of which printed book teaches which SAT topic.
 *
 * Transcribed from the tables of contents of the seven Foundation books, one
 * entry per teaching chapter (mock tests, revision tests and "how to use this
 * book" intros are deliberately left out — nobody should be sent to a mock test
 * because they got a question wrong). `page` is the chapter's first page as
 * printed in the TOC, so a student can open the book straight to it.
 *
 * This exists so the study plan and the dashboard can answer "where do I read
 * about this?" without an AI call: `domains` and `skills` use the exact backend
 * strings (`QuestionDomain` values and the official College Board topic names in
 * `backend/app/core/sat_topics.py`), so a weak area coming out of analytics maps
 * onto a chapter by lookup, deterministically and for free.
 *
 * **A wrong chapter is worse than no chapter.** `matchChapters` returns `[]`
 * whenever nothing scores, and every caller must render nothing in that case. If
 * a chapter genuinely does not serve one of the eight domains (the Desmos and
 * test-strategy chapters), leave `domains` empty rather than guessing — it will
 * still surface when its own keywords appear.
 */
import type { Book, BookId } from './books';
import { BOOKS_BY_ID } from './books';

export interface BookChapter {
  book: BookId;
  /** Chapter number as printed. Rendered as "{n}-bob" in the Uzbek copy. */
  chapter: number;
  title: string;
  /** First page of the chapter, from the table of contents. */
  page: number;
  /** Unit titles, shown where there is room for the detail. */
  units: string[];
  /**
   * `QuestionDomain` values this chapter serves, **primary one first**. The
   * first entry is what the chapter is really about; the rest are areas it also
   * touches, and they score lower so a domain-only lookup lands on the chapter
   * that teaches the domain rather than one that merely mentions it.
   */
  domains: string[];
  /** Official topic names, matched exactly against the AI plan's `topic`. */
  skills: string[];
  /** Lowercase stems looked for in task text. Keep them specific. */
  keywords: string[];
}

export const BOOK_CHAPTERS: BookChapter[] = [
  // ---- Math 1 — arithmetic foundations through algebra ------------------
  {
    book: 'math_1',
    chapter: 1,
    title: 'Number Basics and Order of Operations',
    page: 5,
    units: [
      'BIDMAS (Order of Operations)',
      'Types of Numbers and Operations with Positive and Negative Numbers',
      'Adding, Subtracting, and Multiplying in Columns',
    ],
    domains: ['algebra'],
    skills: [],
    keywords: ['order of operations', 'bidmas', 'negative number', 'integer', 'arithmetic'],
  },
  {
    book: 'math_1',
    chapter: 2,
    title: 'Fractions and Decimals',
    page: 21,
    units: [
      'Introduction to fractions',
      'Adding and Subtracting Fractions',
      'Multiplying and Dividing Fractions, Decimals and Conversions',
    ],
    domains: ['algebra'],
    skills: [],
    keywords: ['fraction', 'decimal', 'mixed number', 'reciprocal'],
  },
  {
    book: 'math_1',
    chapter: 3,
    title: 'Exponents, Monomials and Polynomials',
    page: 39,
    units: ['Whole Exponents', 'Monomials', 'Polynomials'],
    domains: ['advanced_math'],
    skills: ['Equivalent expressions'],
    keywords: ['exponent', 'monomial', 'polynomial', 'like terms', 'power rule'],
  },
  {
    book: 'math_1',
    chapter: 4,
    title: 'Linear and Simultaneous Equations',
    page: 56,
    units: [
      'Linear Equations',
      'Simultaneous Equations: Elimination Method',
      'Simultaneous Equations: Substitution Method',
    ],
    domains: ['algebra'],
    skills: [
      'Linear equations in one variable',
      'Linear equations in two variables',
      'Systems of two linear equations in two variables',
    ],
    keywords: [
      'linear equation',
      'simultaneous',
      'system of equations',
      'elimination',
      'substitution',
    ],
  },
  {
    book: 'math_1',
    chapter: 5,
    title: 'Quadratic Equations and Complex Fractions',
    page: 74,
    units: ['Quadratic Equations', 'Incomplete Quadratic Equations', 'Complex Fractions'],
    domains: ['advanced_math', 'algebra'],
    skills: ['Nonlinear equations in one variable and systems of equations in two variables'],
    keywords: ['quadratic equation', 'discriminant', 'complex fraction', 'roots'],
  },
  {
    book: 'math_1',
    chapter: 6,
    title: 'Factorisation',
    page: 96,
    units: ['Factorisation', 'Factoring (Grouping Method)', 'Difference Between Squares'],
    domains: ['advanced_math', 'algebra'],
    skills: ['Equivalent expressions'],
    keywords: ['factorisation', 'factoring', 'grouping', 'difference of squares'],
  },
  {
    book: 'math_1',
    chapter: 7,
    title: 'Special Products and Factoring Trinomials',
    page: 112,
    units: [
      'Square of Sum and Difference',
      'Factoring Difference and Sum of Cubes',
      'Factoring Trinomials',
    ],
    domains: ['advanced_math', 'algebra'],
    skills: ['Equivalent expressions'],
    keywords: ['trinomial', 'sum of cubes', 'square of sum', 'expanding'],
  },
  {
    book: 'math_1',
    chapter: 8,
    title: 'Rational and Higher-Power Equations',
    page: 128,
    units: [
      'Rational Equations 1',
      'Equations with Higher Power',
      'Simultaneous Equations; Substitution',
    ],
    domains: ['advanced_math', 'algebra'],
    skills: ['Nonlinear equations in one variable and systems of equations in two variables'],
    keywords: ['rational equation', 'higher power', 'extraneous'],
  },
  {
    book: 'math_1',
    chapter: 9,
    title: 'Radicals and Rational Exponents',
    page: 144,
    units: ['Radicals and Square Roots', 'Rational Exponents', 'Exponential Equations'],
    domains: ['advanced_math'],
    skills: ['Equivalent expressions', 'Nonlinear functions'],
    keywords: ['radical', 'square root', 'rational exponent', 'exponential equation'],
  },
  {
    book: 'math_1',
    chapter: 10,
    title: 'Inequalities',
    page: 161,
    units: ['Linear Inequalities', 'Quadratic Inequalities', 'Non-Linear Inequalities'],
    domains: ['algebra', 'advanced_math'],
    skills: ['Linear inequalities in one or two variables'],
    keywords: ['inequality', 'inequalities', 'number line'],
  },
  {
    book: 'math_1',
    chapter: 11,
    title: 'Absolute Value',
    page: 179,
    units: [
      'Absolute value expressions',
      'Absolute Value Equations',
      'Absolute Value Inequalities',
    ],
    domains: ['algebra', 'advanced_math'],
    skills: ['Nonlinear functions'],
    keywords: ['absolute value'],
  },

  // ---- Math 2 — functions, word problems, ratios ------------------------
  {
    book: 'math_2',
    chapter: 1,
    title: 'Linear Functions',
    page: 5,
    units: [
      'Linear Functions',
      'Intersection of Two Linear Functions',
      'Finding the Equation of a Line',
    ],
    domains: ['algebra'],
    skills: [
      'Linear functions',
      'Linear equations in two variables',
      'Systems of two linear equations in two variables',
    ],
    keywords: ['linear function', 'slope', 'y-intercept', 'equation of a line', 'intersection'],
  },
  {
    book: 'math_2',
    chapter: 2,
    title: 'Quadratic Functions',
    page: 28,
    units: [
      'Introduction to Quadratic Function',
      'Forms of Quadratic Functions',
      'Finding the Equation of a Quadratic Function',
    ],
    domains: ['advanced_math'],
    skills: ['Nonlinear functions'],
    keywords: ['quadratic function', 'parabola', 'vertex', 'vertex form', 'axis of symmetry'],
  },
  {
    book: 'math_2',
    chapter: 3,
    title: 'Coordinate Geometry and Shaded Regions',
    page: 51,
    units: [
      'Shading the Region',
      'Distance between two points',
      'Parallel and Perpendicular Lines',
    ],
    domains: ['algebra', 'geometry_trigonometry'],
    skills: ['Linear inequalities in one or two variables', 'Lines, angles, and triangles'],
    keywords: [
      'shaded region',
      'distance between two points',
      'parallel',
      'perpendicular',
      'midpoint',
    ],
  },
  {
    book: 'math_2',
    chapter: 4,
    title: 'Circles and Interpreting Functions',
    page: 74,
    units: [
      'Circles and Their Equations in the Coordinate Plane',
      'Interpreting Linear Functions',
      'Interpreting Quadratic Functions',
    ],
    domains: ['algebra', 'advanced_math', 'geometry_trigonometry'],
    skills: ['Circles', 'Linear functions', 'Nonlinear functions'],
    keywords: ['equation of a circle', 'coordinate plane', 'interpreting'],
  },
  {
    book: 'math_2',
    chapter: 5,
    title: 'Word Problems',
    page: 97,
    units: [
      'Simple Word Problems',
      'Word Problems with One Variable',
      'Word Problems with Two Variables',
    ],
    domains: ['algebra'],
    skills: ['Linear equations in one variable', 'Linear equations in two variables'],
    keywords: ['word problem', 'translate', 'set up an equation'],
  },
  {
    book: 'math_2',
    chapter: 6,
    title: 'Ratios, Rates and Exchange Rates',
    page: 120,
    units: ['Ratios in Word Problems', 'Rates', 'Exchange Rates'],
    domains: ['problem_solving_data_analysis'],
    skills: ['Ratios, rates, proportional relationships, and units'],
    keywords: ['ratio', 'rate', 'exchange rate', 'unit rate'],
  },
  {
    book: 'math_2',
    chapter: 7,
    title: 'Percentages and Proportionality',
    page: 144,
    units: ['Percentages and Proportionality', 'Proportionality', 'Advanced Percent and Interests'],
    domains: ['problem_solving_data_analysis'],
    skills: ['Percentages', 'Ratios, rates, proportional relationships, and units'],
    keywords: ['percent', 'percentage', 'proportional', 'interest', 'percent change'],
  },
  {
    book: 'math_2',
    chapter: 8,
    title: 'Modelling and Optimization',
    page: 167,
    units: ['Constructing Models', 'Optimization in Linear Problems', 'Quadratic Optimization'],
    domains: ['algebra', 'advanced_math'],
    skills: ['Linear functions', 'Nonlinear functions'],
    keywords: ['model', 'modeling', 'optimization', 'maximum value', 'minimum value'],
  },
  {
    book: 'math_2',
    chapter: 9,
    title: 'Rearranging Formulas, Radicals and Rational Exponents',
    page: 191,
    units: ['Rearranging Formulas', 'Radicals and Rational Exponents', 'Radical Equations'],
    domains: ['advanced_math'],
    skills: [
      'Equivalent expressions',
      'Nonlinear equations in one variable and systems of equations in two variables',
    ],
    keywords: ['rearranging', 'isolate the variable', 'radical equation', 'rational exponent'],
  },
  {
    book: 'math_2',
    chapter: 10,
    title: 'Exponential Functions and Growth',
    page: 215,
    units: [
      'Introduction to Exponential Functions',
      'Exponential vs. Linear Growth',
      'Compound Interest & Growth/Decay Models',
    ],
    domains: ['advanced_math'],
    skills: ['Nonlinear functions'],
    keywords: ['exponential', 'growth', 'decay', 'compound interest'],
  },

  // ---- Math 3 — geometry and trigonometry, cover to cover ---------------
  {
    book: 'math_3',
    chapter: 1,
    title: 'Lines and Angles',
    page: 6,
    units: ['Basics', 'Polygon and Interior angles', 'Exterior Angle Theorem & SAT Applications'],
    domains: ['geometry_trigonometry'],
    skills: ['Lines, angles, and triangles'],
    keywords: ['angle', 'polygon', 'interior angle', 'exterior angle', 'transversal'],
  },
  {
    book: 'math_3',
    chapter: 2,
    title: 'Area and Perimeter',
    page: 30,
    units: [
      'Basics of Area and Perimeter',
      'Composite Figures and Irregular Shapes',
      'Word Problems on Area and Perimeter',
    ],
    domains: ['geometry_trigonometry'],
    skills: ['Area and volume'],
    keywords: ['area', 'perimeter', 'composite figure'],
  },
  {
    book: 'math_3',
    chapter: 3,
    title: 'Triangles I',
    page: 54,
    units: ['Types of Triangles by Sides', 'Right Triangle', 'Special Right Triangles'],
    domains: ['geometry_trigonometry'],
    skills: ['Lines, angles, and triangles', 'Right triangles and trigonometry'],
    keywords: ['triangle', 'right triangle', 'pythagorean', 'special right triangle', 'hypotenuse'],
  },
  {
    book: 'math_3',
    chapter: 4,
    title: 'Triangles II',
    page: 78,
    units: [
      'Congruent and Similar Triangles',
      'Triangle Area in Word Problems',
      'SAT Problems Combining Triangle and Circles',
    ],
    domains: ['geometry_trigonometry'],
    skills: ['Lines, angles, and triangles', 'Circles'],
    keywords: ['congruent', 'similar triangle', 'similarity'],
  },
  {
    book: 'math_3',
    chapter: 5,
    title: 'Quadrilaterals',
    page: 102,
    units: [
      'Properties of Parallelogram, Rectangle and Rhombus',
      'Area and Perimeter Applications',
      'Special Quadrilaterals in Coordinate Geometry',
    ],
    domains: ['geometry_trigonometry'],
    skills: ['Area and volume', 'Lines, angles, and triangles'],
    keywords: ['quadrilateral', 'parallelogram', 'rectangle', 'rhombus', 'trapezoid'],
  },
  {
    book: 'math_3',
    chapter: 7,
    title: 'Circles',
    page: 134,
    units: [
      'Circumference and Arc Length',
      'Area of Circle and Sector',
      'Central and Inscribed Angles',
    ],
    domains: ['geometry_trigonometry'],
    skills: ['Circles'],
    keywords: ['circle', 'radius', 'arc length', 'sector', 'circumference', 'inscribed angle'],
  },
  {
    book: 'math_3',
    chapter: 8,
    title: 'Advanced Circle Geometry',
    page: 158,
    units: [
      'Chords, Tangents and Secants in Circles',
      'Circle Equations in the Coordinate Plane',
      'SAT Applications of Circles',
    ],
    domains: ['geometry_trigonometry'],
    skills: ['Circles'],
    keywords: ['chord', 'tangent', 'secant', 'equation of a circle'],
  },
  {
    book: 'math_3',
    chapter: 9,
    title: 'Trigonometry',
    page: 182,
    units: [
      'Sine, Cosine, Tangent in Right Triangles',
      'Trigonometric expressions',
      'SAT problem using trigonometry',
    ],
    domains: ['geometry_trigonometry'],
    skills: ['Right triangles and trigonometry'],
    keywords: ['trigonometry', 'sine', 'cosine', 'tangent', 'sohcahtoa', 'angle of elevation'],
  },
  {
    book: 'math_3',
    chapter: 10,
    title: 'Volume and Surface Area I',
    page: 206,
    units: ['Prisms and Cylinders', 'Pyramids and Cones', 'Spheres and Composite Figures'],
    domains: ['geometry_trigonometry'],
    skills: ['Area and volume'],
    keywords: ['volume', 'surface area', 'prism', 'cylinder', 'cone', 'pyramid', 'sphere'],
  },
  {
    book: 'math_3',
    chapter: 11,
    title: 'Volume and Surface Area II',
    page: 230,
    units: [
      'Real life application of volume and surface area',
      'Scale factor and finding missing dimensions',
      'SAT questions related to volume and surface area',
    ],
    domains: ['geometry_trigonometry'],
    skills: ['Area and volume'],
    keywords: ['scale factor', 'missing dimension'],
  },

  // ---- Math 4 — advanced functions, statistics, probability -------------
  {
    book: 'math_4',
    chapter: 1,
    title: 'Absolute Value Functions',
    page: 6,
    units: [
      'Absolute Value Functions and Graphs',
      'Transformations of Absolute Value Graphs',
      'Advanced Absolute Value Equations & Inequalities',
    ],
    domains: ['advanced_math'],
    skills: ['Nonlinear functions'],
    keywords: ['absolute value function', 'transformation'],
  },
  {
    book: 'math_4',
    chapter: 2,
    title: 'Units, Rates and Conversions (Advanced)',
    page: 32,
    units: [
      'Single-Unit Conversions',
      'Compound-Unit Conversions',
      'Scientific Notation & Working with Very Large / Small Numbers',
    ],
    domains: ['problem_solving_data_analysis'],
    skills: ['Ratios, rates, proportional relationships, and units'],
    keywords: ['unit conversion', 'scientific notation', 'compound unit'],
  },
  {
    book: 'math_4',
    chapter: 3,
    title: 'Polynomial Division and Rational Expressions',
    page: 57,
    units: [
      'Polynomial Division',
      'Remainder Theorem & Factor Theorem',
      'Rational Expressions & Equations',
    ],
    domains: ['advanced_math'],
    skills: [
      'Equivalent expressions',
      'Nonlinear equations in one variable and systems of equations in two variables',
    ],
    keywords: ['polynomial division', 'remainder theorem', 'factor theorem', 'rational expression'],
  },
  {
    book: 'math_4',
    chapter: 4,
    title: 'Advanced Functions',
    page: 81,
    units: [
      'Function Notation & Evaluating Functions',
      'Function Properties & Function Arithmetic',
      'Translations of Graphs',
    ],
    domains: ['advanced_math'],
    skills: ['Nonlinear functions'],
    keywords: [
      'function notation',
      'evaluating functions',
      'translation of a graph',
      'composition',
    ],
  },
  {
    book: 'math_4',
    chapter: 5,
    title: 'Exponential Models (Advanced)',
    page: 106,
    units: [
      'Identifying & Setting Up Exponential Models',
      'Interpreting Exponential Models in Context',
      'Properties & Translations of Exponential Graphs',
    ],
    domains: ['advanced_math'],
    skills: ['Nonlinear functions'],
    keywords: ['exponential model', 'growth rate', 'decay rate'],
  },
  {
    book: 'math_4',
    chapter: 7,
    title: 'Statistics I — Center and Spread',
    page: 136,
    units: ['Mean, Median, and Mode', 'Range and Standard Deviation', 'Comparing Data Sets'],
    domains: ['problem_solving_data_analysis'],
    skills: ['One-variable data: Distributions and measures of center and spread'],
    keywords: ['mean', 'median', 'mode', 'standard deviation', 'spread', 'data set'],
  },
  {
    book: 'math_4',
    chapter: 8,
    title: 'Reading and Interpreting Data',
    page: 162,
    units: ['Reading Tables', 'Bar Graphs & Dot Plots', 'Scatterplots & Line Graphs'],
    domains: ['problem_solving_data_analysis'],
    skills: [
      'Two-variable data: Models and scatterplots',
      'One-variable data: Distributions and measures of center and spread',
    ],
    keywords: ['bar graph', 'dot plot', 'scatterplot', 'line graph', 'reading a table'],
  },
  {
    book: 'math_4',
    chapter: 9,
    title: 'Statistics II — Inference and Best Fit',
    page: 193,
    units: [
      'Scatterplots and Lines of Best Fit',
      'Predictions, Rates of Change, and Interpretation',
      'Sampling and Margin of Error',
    ],
    domains: ['problem_solving_data_analysis'],
    skills: [
      'Two-variable data: Models and scatterplots',
      'Inference from sample statistics and margin of error',
      'Evaluating statistical claims: Observational studies and experiments',
    ],
    keywords: ['line of best fit', 'prediction', 'sampling', 'margin of error', 'inference'],
  },
  {
    book: 'math_4',
    chapter: 10,
    title: 'Probability',
    page: 225,
    units: [
      'Simple Probability and Complements',
      'Probability from Two-Way Tables (Marginal & Joint)',
      'Conditional Probability',
    ],
    domains: ['problem_solving_data_analysis'],
    skills: ['Probability and conditional probability'],
    keywords: ['probability', 'two-way table', 'conditional probability', 'complement'],
  },
  {
    // No domain on purpose: this chapter teaches the calculator, not a content
    // area. It should surface only when a task actually mentions Desmos.
    book: 'math_4',
    chapter: 11,
    title: 'Desmos Course — SAT Tricks and Shortcuts',
    page: 259,
    units: [
      'Functions — Vertex, Zeros, Maximums',
      'Statistics — Lists, Regression, Predictions',
      'Geometry — Circles, Lines, Coordinates',
      'Systems & Inequalities — Solving by Graphing',
      'Hard Real-Exam Speed Examples',
    ],
    domains: [],
    skills: [],
    keywords: ['desmos', 'graphing calculator'],
  },

  // ---- English 1 — grammar, punctuation, expression ---------------------
  {
    book: 'english_1',
    chapter: 2,
    title: 'Sentence Structure Foundations',
    page: 23,
    units: [
      'Identifying Subjects and Verbs',
      'Simple, Compound, Complex Sentences',
      'Fragments, Run-ons, and Comma Splices',
    ],
    domains: ['standard_english_conventions'],
    skills: ['Boundaries', 'Form, Structure, and Sense'],
    keywords: ['sentence structure', 'fragment', 'run-on', 'comma splice', 'independent clause'],
  },
  {
    book: 'english_1',
    chapter: 3,
    title: 'Punctuation 1',
    page: 53,
    units: ['Commas', 'Semicolons', 'Colons'],
    domains: ['standard_english_conventions'],
    skills: ['Boundaries'],
    keywords: ['comma', 'semicolon', 'colon', 'punctuation'],
  },
  {
    book: 'english_1',
    chapter: 4,
    title: 'Punctuation 2',
    page: 84,
    units: ['Periods', 'Apostrophes', 'Dashes and Parentheses'],
    domains: ['standard_english_conventions'],
    skills: ['Boundaries', 'Form, Structure, and Sense'],
    keywords: ['apostrophe', 'dash', 'parentheses', 'possessive'],
  },
  {
    book: 'english_1',
    chapter: 5,
    title: 'Verbs',
    page: 111,
    units: ['Verb Tenses', 'Active and Passive Verbs', 'Irregular Verbs & Common Verb Errors'],
    domains: ['standard_english_conventions'],
    skills: ['Form, Structure, and Sense'],
    keywords: ['verb tense', 'passive voice', 'irregular verb', 'verb form'],
  },
  {
    book: 'english_1',
    chapter: 7,
    title: 'Pronouns and Modifiers',
    page: 145,
    units: [
      'Pronoun Types & Reference',
      'Pronoun Agreement & Ambiguity',
      'Modifiers & Misplaced Modifiers',
    ],
    domains: ['standard_english_conventions'],
    skills: ['Form, Structure, and Sense'],
    keywords: ['pronoun', 'modifier', 'misplaced modifier', 'antecedent'],
  },
  {
    book: 'english_1',
    chapter: 8,
    title: 'Text Structure',
    page: 172,
    units: ['Sentence Placement', 'Adding / Deleting Information', 'Text Purpose'],
    domains: ['expression_of_ideas', 'craft_and_structure'],
    skills: ['Rhetorical Synthesis', 'Text Structure and Purpose'],
    keywords: ['sentence placement', 'adding information', 'text purpose'],
  },
  {
    book: 'english_1',
    chapter: 9,
    title: 'Style and Clarity',
    page: 204,
    units: ['Conciseness', 'Wordiness', 'Redundancy'],
    domains: ['expression_of_ideas'],
    skills: ['Rhetorical Synthesis'],
    keywords: ['concise', 'conciseness', 'wordiness', 'redundancy', 'clarity'],
  },
  {
    book: 'english_1',
    chapter: 10,
    title: 'Transitions',
    page: 232,
    units: [
      'Types of Logical Relationships',
      'Grammar and Punctuation of Transitions',
      'Using Transitions in Context',
    ],
    domains: ['expression_of_ideas'],
    skills: ['Transitions'],
    keywords: ['transition', 'logical relationship', 'however', 'therefore'],
  },
  {
    book: 'english_1',
    chapter: 11,
    title: 'Agreements',
    page: 260,
    units: ['Subject-Verb Agreement', 'Pronoun-Antecedent Agreement', 'Tense Consistency'],
    domains: ['standard_english_conventions'],
    skills: ['Form, Structure, and Sense'],
    keywords: ['subject-verb agreement', 'agreement', 'antecedent', 'tense consistency'],
  },

  // ---- English 2 — reading comprehension --------------------------------
  {
    book: 'english_2',
    chapter: 2,
    title: 'Vocabulary in Context',
    page: 40,
    units: [
      'Using Context Clues',
      'Literal and Nonliteral Meaning',
      'Meaning, Tone, and Word Choice',
    ],
    domains: ['craft_and_structure'],
    skills: ['Words in Context'],
    keywords: ['vocabulary', 'words in context', 'context clue', 'word choice'],
  },
  {
    book: 'english_2',
    chapter: 3,
    title: 'Central Idea and Main Point',
    page: 66,
    units: [
      'Finding the Central Idea',
      'Identifying the Main Point',
      'Separating Main Ideas from Supporting Details',
    ],
    domains: ['information_and_ideas'],
    skills: ['Central Ideas and Details'],
    keywords: ['central idea', 'main idea', 'main point', 'supporting detail', 'summary'],
  },
  {
    book: 'english_2',
    chapter: 4,
    title: 'Inference',
    page: 104,
    units: ['What the Text Suggests', 'Strong and Weak Inferences', 'Avoiding Unsupported Ideas'],
    domains: ['information_and_ideas'],
    skills: ['Inferences'],
    keywords: ['inference', 'infer', 'implies', 'unsupported'],
  },
  {
    book: 'english_2',
    chapter: 5,
    title: 'Evidence',
    page: 141,
    units: [
      'Finding Textual Evidence',
      'Using Evidence to Support Answers',
      'Best Evidence in Context',
    ],
    domains: ['information_and_ideas'],
    skills: ['Command of Evidence'],
    keywords: ['evidence', 'textual evidence', 'best supports'],
  },
  {
    book: 'english_2',
    chapter: 7,
    title: 'Text Structure',
    page: 180,
    units: [
      'Sentence and Paragraph Function',
      'How Ideas Are Organized',
      'Following the Flow of a Text',
    ],
    domains: ['craft_and_structure'],
    skills: ['Text Structure and Purpose'],
    keywords: ['text structure', 'function of the sentence', 'paragraph function'],
  },
  {
    book: 'english_2',
    chapter: 8,
    title: "Author's Purpose and Tone",
    page: 214,
    units: ["Author's Purpose", 'Tone and Attitude', 'Point of View and Perspective'],
    domains: ['craft_and_structure'],
    skills: ['Text Structure and Purpose', 'Words in Context'],
    keywords: ['purpose', 'tone', 'attitude', 'point of view', 'perspective'],
  },
  {
    book: 'english_2',
    chapter: 9,
    title: 'Comparing Ideas',
    page: 247,
    units: ['Relationships Between Ideas', 'Agreement and Disagreement', 'Comparing Two Texts'],
    domains: ['craft_and_structure'],
    skills: ['Cross-Text Connections'],
    keywords: ['comparing', 'two texts', 'cross-text', 'both authors'],
  },
  {
    book: 'english_2',
    chapter: 10,
    title: 'Information and Argument',
    page: 285,
    units: ['Facts, Claims, and Evidence', 'Reasoning and Support', 'Evaluating an Argument'],
    domains: ['information_and_ideas'],
    skills: ['Command of Evidence', 'Central Ideas and Details'],
    keywords: ['claim', 'argument', 'reasoning', 'evaluating'],
  },
  {
    book: 'english_2',
    chapter: 11,
    title: 'Graphics and Quantitative Information',
    page: 321,
    units: [
      'Reading Tables and Charts',
      'Linking Data to the Text',
      'Interpreting Quantitative Evidence',
    ],
    domains: ['information_and_ideas'],
    skills: ['Command of Evidence'],
    keywords: ['graph', 'chart', 'quantitative', 'data in the text', 'figure'],
  },

  // ---- English 3 — advanced skills and vocabulary -----------------------
  {
    book: 'english_3',
    chapter: 1,
    title: 'Advanced Sentence Mastery',
    page: 6,
    units: [
      'Advanced Modifiers and Modifier Traps',
      'Parallelism in Lists, Comparisons, and Correlative Pairs',
      'Logical and Faulty Comparisons',
    ],
    domains: ['standard_english_conventions'],
    skills: ['Form, Structure, and Sense'],
    keywords: ['parallelism', 'parallel structure', 'faulty comparison', 'correlative'],
  },
  {
    book: 'english_3',
    chapter: 2,
    title: 'Rhetorical Synthesis',
    page: 34,
    units: [
      'Synthesis Foundations — Reading the Goal',
      'Constructive Goals — Introductions, Main Ideas, and Summaries',
      'Rhetorical Synthesis — Comparisons, Contrasts, and Emphasis',
    ],
    domains: ['expression_of_ideas'],
    skills: ['Rhetorical Synthesis'],
    keywords: ['rhetorical synthesis', 'bulleted notes', 'emphasize'],
  },
  {
    book: 'english_3',
    chapter: 3,
    title: 'Cross-Text Connections',
    page: 88,
    units: [
      'Foundations — Identifying the Relationship',
      'Agreement, Disagreement, and Shared Assumptions',
      'Predicting Author Responses',
    ],
    domains: ['craft_and_structure'],
    skills: ['Cross-Text Connections'],
    keywords: ['cross-text', 'text 1', 'text 2', 'would most likely respond', 'shared assumption'],
  },
  {
    book: 'english_3',
    chapter: 4,
    title: 'Advanced Quantitative Reading',
    page: 135,
    units: [
      'Reading Tables — Multi-Variable and Multi-Step Cases',
      'Reading Graphs — Bar Charts and Line Trends',
      'Correlation, Causation, and Misleading Data',
    ],
    domains: ['information_and_ideas'],
    skills: ['Command of Evidence'],
    keywords: ['correlation', 'causation', 'misleading data'],
  },
  {
    // No domain on purpose: pacing and elimination are exam craft, not content.
    book: 'english_3',
    chapter: 5,
    title: 'Mixed-Skill Drills and Test-Day Strategy',
    page: 177,
    units: [
      'Timing and Pacing',
      'Prediction and Process of Elimination',
      'Recognizing Distractor Patterns',
    ],
    domains: [],
    skills: [],
    keywords: ['pacing', 'timing', 'process of elimination', 'distractor', 'test-day'],
  },
  {
    book: 'english_3',
    chapter: 7,
    title: 'Academic and Argument Vocabulary',
    page: 226,
    units: [
      'Stating, Proposing, and Defending Claims',
      'Disputing, Rejecting, and Conceding',
      'Evidence, Analysis, and Reasoning',
    ],
    domains: ['craft_and_structure'],
    skills: ['Words in Context'],
    keywords: ['academic vocabulary', 'argument vocabulary', 'concede', 'dispute'],
  },
  {
    book: 'english_3',
    chapter: 8,
    title: 'Tone and Attitude Vocabulary',
    page: 251,
    units: [
      'Positive and Admiring Tones',
      'Negative and Critical Tones',
      'Neutral and Nuanced Tones',
    ],
    domains: ['craft_and_structure'],
    skills: ['Words in Context'],
    keywords: ['tone word', 'admiring', 'critical tone', 'nuanced'],
  },
  {
    book: 'english_3',
    chapter: 9,
    title: 'Contrast and Concession Vocabulary',
    page: 276,
    units: ['Direct Contrast', 'Concession and Qualification', 'Limitation, Exception, and Caveat'],
    domains: ['craft_and_structure', 'expression_of_ideas'],
    skills: ['Words in Context', 'Transitions'],
    keywords: ['contrast', 'concession', 'although', 'caveat', 'qualification'],
  },
  {
    book: 'english_3',
    chapter: 10,
    title: 'Cause and Effect Vocabulary',
    page: 299,
    units: ['Cause and Origin', 'Effect and Consequence', 'Mechanism, Influence, and Process'],
    domains: ['craft_and_structure', 'expression_of_ideas'],
    skills: ['Words in Context', 'Transitions'],
    keywords: ['cause and effect', 'consequence', 'mechanism', 'as a result'],
  },
  {
    book: 'english_3',
    chapter: 11,
    title: 'Subtle Distinctions Vocabulary',
    page: 322,
    units: ['Precision and Specificity', 'Hedging and Uncertainty', 'Intensity and Degree'],
    domains: ['craft_and_structure'],
    skills: ['Words in Context'],
    keywords: ['precision', 'hedging', 'uncertainty', 'intensity', 'nuance'],
  },
];

export interface ChapterQuery {
  /** A `QuestionDomain` value. */
  domain?: string | null;
  /** An official topic name, as returned by the plan generator. */
  topic?: string | null;
  /** Extra topic names, when a caller has several. */
  skills?: string[] | null;
  /** Free text (a task title plus its description) to scan for keywords. */
  text?: string | null;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Best chapters for a weak area, strongest first.
 *
 * An exact topic hit scores `+4`, the chapter's primary domain `+2`, a secondary
 * domain `+1`, and each keyword found in the text `+1` — so a named topic always
 * beats a domain guess, and a chapter that teaches the domain beats one that only
 * touches it. Ties fall to the earlier book, which is the more foundational one.
 *
 * Returns `[]` when nothing scores. Render nothing in that case.
 */
export function matchChapters(q: ChapterQuery, limit = 1): BookChapter[] {
  const wanted = new Set<string>();
  if (q.topic) wanted.add(norm(q.topic));
  for (const s of q.skills ?? []) if (s) wanted.add(norm(s));

  const domain = q.domain ? norm(q.domain) : '';
  const text = q.text ? norm(q.text) : '';

  const scored = BOOK_CHAPTERS.map((chapter, index) => {
    let score = 0;
    for (const skill of chapter.skills) if (wanted.has(norm(skill))) score += 4;
    if (domain) {
      const rank = chapter.domains.indexOf(domain);
      if (rank === 0) score += 2;
      else if (rank > 0) score += 1;
    }
    if (text) for (const kw of chapter.keywords) if (text.includes(kw)) score += 1;
    return { chapter, score, index };
  }).filter((r) => r.score > 0);

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, limit).map((r) => r.chapter);
}

/** The single best chapter, or `null` when nothing matches. */
export function matchChapter(q: ChapterQuery): BookChapter | null {
  return matchChapters(q, 1)[0] ?? null;
}

/**
 * One book per domain, deduplicated, in the order the domains were given.
 * Backs the "your mistakes are written up in these books" shelf.
 */
export function booksForDomains(domains: string[], limit = 3): Book[] {
  const seen = new Set<BookId>();
  const out: Book[] = [];
  for (const domain of domains) {
    // Walk the ranked chapters for this domain and take the first one whose
    // book is not already on the shelf, so three weak domains give three books
    // rather than the same book three times.
    const chapter = matchChapters({ domain }, BOOK_CHAPTERS.length).find((c) => !seen.has(c.book));
    if (!chapter) continue;
    seen.add(chapter.book);
    out.push(BOOKS_BY_ID[chapter.book]);
    if (out.length >= limit) break;
  }
  return out;
}

/** "Math 3 — 9-bob: Trigonometry" */
export function chapterLabel(chapter: BookChapter): string {
  return `${BOOKS_BY_ID[chapter.book].label} — ${chapter.chapter}-bob: ${chapter.title}`;
}

/** "Math 3 · 9-bob" — for the inline chip, where space is tight. */
export function chapterChipLabel(chapter: BookChapter): string {
  return `${BOOKS_BY_ID[chapter.book].label} · ${chapter.chapter}-bob`;
}

/**
 * The last word on what the tutor and Domla say, whatever the model sent. Both clients show a
 * reply as plain text, and the prompt's "no Markdown, no code" is a request a model can ignore
 * (a student who writes "(SAT QUESTION)" after a coding task got a Python program in ``` fences).
 * So the server checks:
 *
 * - Code is never an answer: the digital SAT has no programming. A reply with a program in it is
 *   replaced, in the student's language, by one sentence saying what Domla is for.
 * - Markdown and LaTeX are turned into the plain text they stand for.
 */

export type ReplyKind = "tutor" | "assistant";
export type ReplyLanguage = "en" | "uz" | "ru";

/** Never part of an SAT answer, wherever they appear in it. */
const CODE_ANYWHERE =
  /\bprint\(|\bdef \w+\s*\(|console\.log\(|System\.out\.|#include\s*<|public static void|\brange\(\s*-?\d|\bprintf\(|\bcout\s*<<|=>\s*\{|\bfunction\s*\w*\s*\([^)]*\)\s*\{/;

/** A line that reads as a line of a program (case-sensitive: prose starts with a capital). */
const CODE_LINE =
  /^\s*(?:def |class \w+[(:]|function\b|for \w+ in \w|for\s*\(|while\s*\(|while \w.*:\s*$|if .*:\s*$|elif\b|else:|return\b|import \w|from \w+ import|public |private |static |let \w+\s*=|const \w+\s*=|var \w+\s*=|int \w+\s*[=(;]|[{}]\s*$|\w+\s*\+=)/;

const CODE_FENCE_LANGUAGE =
  /^(?:python|py|js|javascript|ts|typescript|java|c|cpp|c\+\+|cs|csharp|go|rust|ruby|php|bash|sh|shell|kotlin|swift|sql|html|css)$/i;

/** True when `text` holds a program, inline, fenced, or as lines of code. */
export function looksLikeCode(text: string): boolean {
  if (CODE_ANYWHERE.test(text)) return true;
  for (const m of text.matchAll(/```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g)) {
    const language = (m[1] ?? "").trim();
    if (CODE_FENCE_LANGUAGE.test(language)) return true;
    if ((m[2] ?? "").split("\n").some((line) => CODE_LINE.test(line))) return true;
  }
  return text.split("\n").filter((line) => CODE_LINE.test(line)).length >= 2;
}

/**
 * Uzbek in Latin letters: o' and g' (any apostrophe) before a letter, though not an English
 * "dog's" or "o'clock", and words English and Russian lack.
 */
const UZBEK_LATIN =
  /[OoGg][ʻ'‘’`](?!(?:s|t|d|m|ll|re|ve|clock)\b)[a-z]|\b(?:menga|qanday|qanaqa|nima|nega|uchun|qil\w*|yoz\w*|bilan|kerak|bormi|qayer\w*|savol\w*|javob\w*|salom|rahmat|bering|qachon|mumkin|yordam|tushun\w*)\b/i;

/** The language a short reply to `message` should be in: the student's. */
export function replyLanguage(message: string): ReplyLanguage {
  if (/[ўқғҳЎҚҒҲ]/.test(message)) return "uz";
  if (/[а-яё]/i.test(message)) return "ru";
  if (UZBEK_LATIN.test(message)) return "uz";
  return "en";
}

const OFF_TOPIC: Readonly<Record<ReplyKind, Readonly<Record<ReplyLanguage, string>>>> = {
  assistant: {
    en:
      "I can only help with the SAT and this platform, and the digital SAT has no programming. " +
      "Ask me about Reading and Writing, Math, or where to find something here.",
    uz:
      "Men faqat SAT va shu platforma bo'yicha yordam beraman, raqamli SATda dasturlash yo'q. " +
      "Reading and Writing, Math yoki platformadan biror narsani qayerdan topish haqida so'rang.",
    ru:
      "Я помогаю только с SAT и этой платформой, а в цифровом SAT нет программирования. " +
      "Спросите про Reading and Writing, Math или где что найти на платформе.",
  },
  tutor: {
    en:
      "I can only help with this SAT question, and the digital SAT has no programming. " +
      "Ask me how to solve it or why an answer choice is wrong.",
    uz:
      "Men faqat shu SAT savoli bo'yicha yordam beraman, raqamli SATda dasturlash yo'q. " +
      "Uni qanday yechishni yoki qaysi variant nega noto'g'ri ekanini so'rang.",
    ru:
      "Я помогаю только с этим вопросом SAT, а в цифровом SAT нет программирования. " +
      "Спросите, как его решить или почему вариант ответа неверный.",
  },
};

export function offTopicReply(kind: ReplyKind, studentMessage: string): string {
  return OFF_TOPIC[kind][replyLanguage(studentMessage)];
}

/** One side of a fraction: bare when it is a single number or name, in brackets otherwise. */
function side(s: string): string {
  const t = s.trim();
  return /^[\w.]+$/.test(t) ? t : `(${t})`;
}

const LATEX: readonly (readonly [RegExp, string])[] = [
  [/\\sqrt\s*\{([^{}]*)\}/g, "sqrt($1)"],
  [/\\(?:times)\b/g, "×"],
  [/\\(?:cdot)\b/g, "·"],
  [/\\(?:leq?|leqslant)\b/g, "≤"],
  [/\\(?:geq?|geqslant)\b/g, "≥"],
  [/\\(?:neq?)\b/g, "≠"],
  [/\\(?:approx)\b/g, "≈"],
  [/\\pi\b/g, "pi"],
  [/\\(?:circ)\b/g, "°"],
  [/\\(?:left|right)\b\s*/g, ""],
  [/\^\{([^{}]*)\}/g, "^$1"],
  [/_\{([^{}]*)\}/g, "_$1"],
  [/\\text\s*\{([^{}]*)\}/g, "$1"],
  [/\\[()[\]]/g, ""],
  [/\$\$/g, ""],
];

/** Markdown and LaTeX, written out as the plain text they stand for. */
export function stripMarkup(text: string): string {
  let out = text
    .replace(/^\s*```[^\n]*$/gm, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    // *word* only when the stars hug the words, so "2 * 3 * 4" is left alone.
    .replace(/(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*(?=[\s).,!?;:]|$)/gm, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^(\s*)[*+]\s+/gm, "$1- ")
    .replace(/\[([^\]\n]+)\]\((?:https?:\/\/|\/)[^)\s]*\)/g, "$1");
  // `$...$` is math only when it holds what only math holds; "$5 and $10" stays money.
  out = out.replace(/\$([^$\n]*[\\^_{}][^$\n]*)\$/g, "$1");
  out = out.replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_m, a: string, b: string) => `${side(a)}/${side(b)}`);
  for (const [pattern, to] of LATEX) out = out.replace(pattern, to);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** What the student is shown: never a program, never raw markup. */
export function plainReply(reply: string, kind: ReplyKind, studentMessage: string): string {
  if (looksLikeCode(reply)) return offTopicReply(kind, studentMessage);
  return stripMarkup(reply);
}

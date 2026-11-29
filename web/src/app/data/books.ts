/**
 * The seven printed Foundation Digital SAT books, as sold from the `#books`
 * section of the landing page.
 *
 * Hoisted out of LandingPage so the study plan can point a student at the exact
 * book that covers the topic they keep missing. Two copies would drift the
 * moment a price or a cover changes, and the study plan's whole claim is that
 * the chapter it names is really in the book it names.
 *
 * `id` is the stable handle: it is what `/?book=<id>#books` carries, and what
 * [book-topics.ts] keys every chapter on. Never renumber it — a link a student
 * saved would then open the wrong book.
 *
 * Covers and PDF previews live in `public/books/`.
 */
export type BookId =
  'math_1' | 'math_2' | 'math_3' | 'math_4' | 'english_1' | 'english_2' | 'english_3';

export interface Book {
  id: BookId;
  /** Short badge text on the cover card, e.g. "Math 1". */
  label: string;
  series: 'math' | 'english';
  title: string;
  cover: string;
  /** The cover's own colour (2025 edition): badge, series line and Buy button take it. */
  accent: string;
  pdf: string;
  desc: string;
  price: string;
  /** The same price as a number, for the cart. The API prices an order from its own catalogue. */
  price_uzs: number;
}

export const BOOKS: Book[] = [
  {
    id: 'math_1',
    label: 'Math 1',
    series: 'math',
    cover: '/books/covers/math_1.jpg?v=2025',
    accent: '#2C5AA8',
    title: 'Foundation Digital SAT Math — Part 1',
    pdf: '/books/SAT_Foundation_Math_1_Preview.pdf',
    desc: "Algebra, ma'lumotlarni tahlil qilish va asosiy matematik mavzularni qamrab oladi. Har bir mavzu bosqichma-bosqich tushuntirilgan va amaliy masalalar bilan mustahkamlangan.",
    price: "50 000 so'm",
    price_uzs: 50_000,
  },
  {
    id: 'math_2',
    label: 'Math 2',
    series: 'math',
    cover: '/books/covers/math_2.jpg?v=2025',
    accent: '#C2571F',
    title: 'Foundation Digital SAT Math — Part 2',
    pdf: '/books/SAT_Foundation_Math_2_Preview.pdf',
    desc: "Ilg'or matematika, geometriya va trigonometriyani qamrab oladi. Murakkab masalalar uchun maxsus strategiyalar va yechim usullari.",
    price: "50 000 so'm",
    price_uzs: 50_000,
  },
  {
    id: 'math_3',
    label: 'Math 3',
    series: 'math',
    cover: '/books/covers/math_3.jpg?v=2025',
    accent: '#47873A',
    title: 'Foundation Digital SAT Math — Part 3',
    pdf: '/books/SAT_Foundation_Math_3_Preview.pdf',
    desc: "Advanced Math va Problem Solving mavzularining chuqur tahlili. Murakkab masalalar bilan ishlash ko'nikmasini rivojlantirish.",
    price: "50 000 so'm",
    price_uzs: 50_000,
  },
  {
    id: 'math_4',
    label: 'Math 4',
    series: 'math',
    cover: '/books/covers/math_4.jpg?v=2025',
    accent: '#26262E',
    title: 'Foundation Digital SAT Math — Part 4',
    pdf: '/books/SAT_Foundation_Math_4_Preview.pdf',
    desc: "SAT Math imtihoniga to'liq tayyorlanish uchun yakunlovchi qo'llanma. Barcha mavzularning takrorlanishi va mock test savollari.",
    price: "50 000 so'm",
    price_uzs: 50_000,
  },
  {
    id: 'english_1',
    label: 'English 1',
    series: 'english',
    cover: '/books/covers/english_1.jpg?v=2025',
    accent: '#813F4B',
    title: 'Foundation Digital SAT English — Part 1',
    pdf: '/books/SAT_Foundation_English_1_Preview.pdf',
    desc: "SAT Reading & Writing imtihoniga tayyorlanish uchun birinchi qo'llanma. Matn tahlili, so'z boyligi va grammatika asoslarini qamrab oladi.",
    price: "50 000 so'm",
    price_uzs: 50_000,
  },
  {
    id: 'english_2',
    label: 'English 2',
    series: 'english',
    cover: '/books/covers/english_2.jpg?v=2025',
    accent: '#2C245F',
    title: 'Foundation Digital SAT English — Part 2',
    pdf: '/books/SAT_Foundation_English_2_Preview.pdf',
    desc: 'Murakkab matnlar bilan ishlash strategiyalari va amaliy mashqlar. Craft & Structure va Expression of Ideas mavzulari.',
    price: "50 000 so'm",
    price_uzs: 50_000,
  },
  {
    id: 'english_3',
    label: 'English 3',
    series: 'english',
    cover: '/books/covers/english_3.jpg?v=2025',
    accent: '#A87B22',
    title: 'Foundation Digital SAT English — Part 3',
    pdf: '/books/SAT_Foundation_English_3_Preview.pdf',
    desc: "SAT English imtihoniga to'liq tayyorlanish uchun yakunlovchi qo'llanma. Standard English Conventions va murakkab grammatika mavzulari.",
    price: "50 000 so'm",
    price_uzs: 50_000,
  },
];

export const BOOKS_BY_ID: Record<BookId, Book> = Object.fromEntries(
  BOOKS.map((b) => [b.id, b]),
) as Record<BookId, Book>;

export function isBookId(value: string): value is BookId {
  return value in BOOKS_BY_ID;
}

/**
 * Student quotes shown in the landing page hero and in the upgrade modal.
 *
 * Hoisted out of LandingPage so the two surfaces cannot drift. Both render
 * them as a marquee, so keep the messages short — the modal card clamps to
 * three lines, which is about 120 characters, and clips past that.
 *
 * These are marketing copy on a payment screen: every entry must be something
 * a real student actually said. Do not add invented quotes, and do not attach
 * a real name to a paraphrase.
 */
export interface Testimonial {
  /** Rendered in the avatar circle — keep to two characters. */
  initials: string;
  /** Avatar colour. Deliberately varied, not the brand ramp: ten navy discs
   *  in a row read as one block and the cards stop separating. */
  color: string;
  name: string;
  msg: string;
}

export const TESTIMONIALS: Testimonial[] = [
  {
    initials: 'AZ',
    color: '#1565C0',
    name: 'Aziza Toshmatova',
    msg: "Diplomatiyaga kirdim, 4 yillik grant bilan. O'zim ham ishonmovdim.",
  },
  {
    initials: 'BK',
    color: '#0891b2',
    name: 'Bobur Karimov',
    msg: "Davlat granti bilan chet elga kirdim. Islomxon ustoz bo'lmaganida bu mumkin emasdi.",
  },
  {
    initials: 'NS',
    color: '#059669',
    name: 'Nilufar Saidova',
    msg: '3 oyda 1430 ball. Hech qaysi repetitor bu natijani bera olmasdi.',
  },
  {
    initials: 'JM',
    color: '#d97706',
    name: 'Jasur Mirzaev',
    msg: 'Davlat granti bilan universitetga kirdim. Ustoz usuli boshqa, jiddiy aytaman.',
  },
  {
    initials: 'KA',
    color: '#00356B',
    name: 'Kamola Alimova',
    msg: "4 yillik stipendiya oldim. Platformadagi testlar juda real, college board bilan farq yo'q.",
  },
  {
    initials: 'SR',
    color: '#be185d',
    name: 'Sherzod Rahimov',
    msg: 'SAT ga boshqa joylarda ham tayyorlandim, lekin bu yerda birinchi marta tushundim nima qilishni.',
  },
  {
    initials: 'MO',
    color: '#ea580c',
    name: 'Malika Ortiqova',
    msg: '1400+ ball bilan grant yutdim. Ustozning har bir darsi haqiqatan qiymatli.',
  },
  {
    initials: 'DA',
    color: '#0f766e',
    name: 'Doniyor Askarov',
    msg: "4 yillik davlat granti. Bu platforma bo'lmaganida bilmadim nima bo'lardi.",
  },
  {
    initials: 'ZN',
    color: '#0B4A8F',
    name: 'Zulfiya Nazarova',
    msg: "Diplomatiyaga o'tdim. Atrofimda ko'p odam SAT dan qo'rqardi, men ham qo'rqardim. Endi yo'q.",
  },
  {
    initials: 'FS',
    color: '#001F3F',
    name: 'Farrux Sultonov',
    msg: "Davlat stipendiyasi bilan o'qiyapman. Tayyorgarlik jarayoni og'ir edi, lekin ustoz hech qachon tashlab ketmadi.",
  },
];

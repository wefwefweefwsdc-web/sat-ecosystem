/**
 * What every CRM page shares: the two languages, the money and date formats, who may do what,
 * and the toast. The pages themselves sit in ./pages, inside the shell (./crm-shell.ts).
 */
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { AuthStore } from '@core/auth';
import type {
  CrmAccess,
  CrmChannel,
  CrmConflict,
  CrmLedgerRow,
  CrmMethod,
  CrmPlan,
  CrmTrialStatus,
} from '@core/crm/crm.service';
import { formatTashkent } from '@lib/tashkent-time';

export type CrmLang = 'uz' | 'ru';
const LANGS: readonly CrmLang[] = ['uz', 'ru'];
const LANG_KEY = 'crm-lang';

const UZ = {
  brand_sub: 'CRM',
  nav_orders: 'Buyurtmalar',
  nav_paid: 'Paid accounts',
  nav_unpaid: "To'lamaganlar",
  nav_dashboard: 'Dashboard',
  nav_students: "O'quvchilar",
  nav_mine: "Mening o'quvchilarim",
  nav_trials: 'Probniy darslar',
  nav_today: 'Bugungi kassa',
  nav_month: 'Oylik kassa',
  nav_ledger: "To'lovlar jurnali",
  nav_managers: 'Menejerlar',
  nav_products: 'Mahsulotlar va narxlar',
  nav_profile: "O'quvchi profili",
  tab_home: 'Dashboard',
  tab_students: "O'quvchilar",
  tab_mine: 'Meniki',
  tab_trials: 'Probniy',
  tab_today: 'Bugun',
  tab_more: 'Yana',
  menu: 'Menyu',
  logout: 'Chiqish',
  lang: 'Til',
  role_manager: 'Menejer',
  role_head_manager: 'Bosh menejer',
  role_cashier: 'Kassir',
  role_admin: 'Admin',

  som: "so'm",
  cancel: 'Bekor qilish',
  save: 'Saqlash',
  close: 'Yopish',
  confirm: 'Ha, davom etish',
  loading: 'Yuklanmoqda…',
  retry: 'Qayta urinish',
  refresh: 'Yangilash',
  err_load: "Ma'lumotni yuklab bo'lmadi",
  err_generic: "Xatolik yuz berdi. Qayta urinib ko'ring",
  unassigned: 'Biriktirilmagan',
  hidden: 'yashirin',
  prev: 'Oldingi',
  next: 'Keyingi',
  page_of: '%1 / %2',
  total: 'Jami: %1',
  count_n: '%1 ta',
  all: 'Barchasi',
  copy: 'Nusxa olish',
  copied: 'Nusxa olindi',
  scope_mine: "Siz faqat o'zingizning to'lovlaringizni ko'rasiz",

  plan_basic: 'Standard',
  plan_premium: 'Pro',
  plan_basic_desc: 'Barcha raqamli resurslar',
  plan_premium_desc: "Standard + haqiqiy o'qituvchi bilan Telegram guruh",
  access_until: '%1 · %2 gacha',
  access_forever: '%1 · muddatsiz',
  no_access: "Obuna yo'q",

  method_cash: 'Naqd',
  method_card: 'Karta',
  method_transfer: "O'tkazma",
  method_payme: 'Payme',
  method_balance: 'Balansdan',
  channel_online: 'Onlayn',
  channel_offline: 'Oflayn',
  channel_books: 'Kitoblar',
  channel_other: 'Boshqa',
  trial_planned: 'Rejalashtirilgan',
  trial_done: "O'tkazildi",
  trial_no_show: 'Kelmadi',
  trial_cancelled: 'Bekor qilingan',

  st_students_total: "Umumiy o'quvchilar",
  st_students_new: 'shu oy +%1',
  st_mine: "Mening o'quvchilarim",
  st_today_sales: 'Bugungi savdo',
  st_month_sales: 'Oylik savdo',
  st_sales_n: '%1 ta xarid',
  st_today_income: "Bugungi to'lovlar",
  st_income_sub: 'kassa tushumi',
  st_month_income: 'Oylik tushum',
  st_prev_month: "o'tgan oy: %1",
  st_balances: 'Jami balanslar',
  st_trials: 'Rejalashtirilgan probniy darslar',
  ch_today_hours: "Bugungi tushum (soatlar bo'yicha)",
  ch_month_days: "Oylik tushum (kunlar bo'yicha)",
  ch_empty: "Hali tushum yo'q",
  recent: "Oxirgi to'lovlar",
  rating: 'Menejerlar reytingi (oy tushumi)',

  col_date: 'Sana',
  col_student: "O'quvchi",
  col_manager: 'Menejer',
  col_type: 'Turi',
  col_method: 'Usul',
  col_status: 'Holat',
  col_amount: 'Summa',
  col_name: 'Ism',
  col_phone: 'Telefon',
  col_balance: 'Balans',
  col_access: 'Obuna',
  col_last_paid: "Oxirgi to'lov",
  col_note: 'Izoh',
  col_payments: "To'lovlar",
  col_income: 'Tushum',
  col_sales: 'Savdo',
  col_subject: 'Fan',
  col_when: 'Vaqt',
  col_teacher: "O'qituvchi",
  col_product: 'Mahsulot',
  kind_topup: "Balans to'ldirish",
  kind_purchase: 'Xarid: %1',
  tag_income: 'Tushum',
  tag_bonus: 'Bonus',
  tag_sale: 'Kassaga kirmaydi',
  tag_legacy: 'eski kassa',
  no_payments: "Hozircha to'lovlar yo'q.",

  add_student: "+ Yangi o'quvchi",
  search_ph: "Ism, telefon yoki email bo'yicha qidirish…",
  all_managers: 'Barcha menejerlar',
  only_unassigned: 'Faqat biriktirilmaganlar',
  empty_search: "“%1” bo'yicha o'quvchi topilmadi.",
  empty_mine: "Sizga biriktirilgan o'quvchilar yo'q. Yangi o'quvchi qo'shing.",
  empty_all: "O'quvchilar yo'q. Birinchisini qo'shing.",
  new_student: "Yangi o'quvchi",
  f_full_name: 'Ism familiya',
  f_phone: 'Telefon',
  f_parent_phone: 'Ota-onasining telefoni',
  f_email: 'Email',
  f_source: 'Qayerdan keldi',
  f_note: 'Izoh',
  f_manager: 'Menejer',
  name_required: 'Ismni kiriting',
  student_created: "O'quvchi qo'shildi",
  open_existing: 'Profilini ochish',

  back: "← O'quvchilar",
  not_found: "O'quvchi topilmadi yoki uni ko'rishga ruxsat yo'q.",
  balance: 'Balans',
  spent: 'Jami xaridlar',
  btn_topup: "Balans to'ldirish",
  btn_buy: 'Sotib olish',
  btn_trial: 'Probniy dars',
  btn_edit: 'Tahrirlash',
  btn_delete: "O'chirish",
  assign_me: 'Menga biriktirish',
  manager_updated: 'Menejer yangilandi',
  history: "To'lovlar tarixi",
  bought_h: 'Sotib olinganlar',
  no_purchases: 'Hali hech narsa sotib olinmagan.',
  trials_h: 'Probniy darslar',
  no_trials: "Probniy darslar yo'q.",
  money_hidden: "Bu o'quvchi boshqa menejerga biriktirilgan: uning to'lovlari sizga ko'rinmaydi.",

  account_h: 'Platforma akkaunti',
  no_account:
    "Akkaunt bog'lanmagan. Saytdagi obunani ochish uchun akkaunt kerak. O'quvchining emaili saytdagi akkauntniki bilan bir xil bo'lsa, o'zi bog'lanadi.",
  acc_search: 'Mavjud akkauntni qidirish',
  acc_search_ph: 'Email, ism yoki telefon (kamida 2 belgi)',
  acc_link: "Bog'lash",
  acc_linked_other: "boshqa o'quvchiga bog'langan",
  acc_no_hits: 'Akkaunt topilmadi',
  acc_create: 'Yoki yangi akkaunt yaratish',
  acc_create_btn: 'Akkaunt yaratish',
  acc_linked: "Akkaunt bog'landi",
  acc_unlink: 'Akkauntni uzish',
  acc_unlink_confirm:
    "Akkaunt o'quvchidan uziladi va email bo'yicha qayta o'zi bog'lanmaydi. Saytdagi obunasi saqlanib qoladi. Davom etasizmi?",
  acc_unlinked: 'Akkaunt uzildi',
  acc_code: 'Shaxsiy kod',
  acc_last_login: 'Oxirgi kirish',
  acc_sub: 'Sayt obunasi',
  acc_inactive: 'faol emas',
  acc_never: 'hali kirmagan',
  creds_h: 'Yangi akkaunt',
  creds_note: "Parol faqat hozir ko'rsatiladi. Uni o'quvchiga yetkazing: birinchi kirishda o'zgartiradi.",
  creds_login: 'Login',
  creds_password: 'Vaqtinchalik parol',

  progress_h: 'Saytdagi natijalar',
  p_tests: 'Ishlangan testlar',
  p_best: 'Eng yaxshi ball',
  p_last: 'Oxirgi ball',
  p_hw: 'Uy vazifalari',
  p_lessons: 'Tugatilgan darslar',
  p_last_test: 'Oxirgi test',

  topup_title: "Balans to'ldirish",
  f_amount: "Summa (so'm)",
  f_method: "To'lov usuli",
  f_bonus: 'Bonus — balansga qo‘shiladi, lekin kassa tushumi emas',
  topup_btn: "To'ldirish",
  topped: "Balans to'ldirildi: %1",
  amount_invalid: "Summani to'g'ri kiriting",

  buy_title: 'Sotib olish',
  f_product: 'Mahsulot',
  f_price: "Narx (chegirma bo'lsa o'zgartiring)",
  list_price: "Ro'yxat narxi: %1",
  buy_balance: 'Balans: %1',
  buy_short: 'Balans yetmaydi: %1 kerak',
  buy_pay_now: "Yetmaganini hozir to'lash",
  buy_btn: 'Balansdan sotib olish',
  buy_pay_btn: "To'lab sotib olish",
  buy_hint: 'Xarid balansdan yechiladi va kassa tushumini oshirmaydi. Tushum — bu balans to‘ldirish.',
  bought: 'Sotib olindi: %1',
  needs_account: "Bu mahsulot saytdagi obunani ochadi: avval platforma akkauntini bog'lang.",
  grants: 'Saytda %1 · %2 oy',
  grants_none: 'Saytda hech narsa ochmaydi',
  no_products: "Sotuvdagi mahsulot yo'q",
  access_opened: 'Saytda %1 ochildi: %2 gacha',
  telegram_h: 'Telegram guruh havolasi',
  telegram_note: "Havolani o'quvchiga yuboring.",

  trial_title: 'Probniy dars',
  f_subject: 'Fan',
  f_when: 'Dars vaqti (Toshkent)',
  f_teacher: "O'qituvchi",
  trial_free: 'Probniy dars bepul — balansdan pul yechilmaydi.',
  trial_btn: 'Yaratish',
  trial_created: 'Probniy dars yaratildi',
  when_required: 'Dars vaqtini tanlang',
  subject_required: 'Fanni kiriting',

  edit_title: "Ma'lumotlarni tahrirlash",
  saved: 'Saqlandi',
  delete_student_confirm: "O'quvchi butunlay o'chiriladi. Davom etasizmi?",
  deleted: "O'quvchi o'chirildi",

  only_mine: 'Faqat menikilar',
  free: 'bepul',
  set_status: 'Holatni o‘zgartirish',
  trials_empty: "Probniy darslar yo'q. O'quvchi profilidan yarating.",
  status_updated: 'Holat yangilandi',

  t_income: 'Bugungi tushum',
  t_count: "To'lovlar soni",
  t_cash: 'Naqd tushum',
  t_electronic: "Elektron to'lovlar",
  t_sales: 'Bugungi savdo',
  t_bonus: 'Berilgan bonuslar',
  by_manager: "Menejerlar bo'yicha",
  by_method: "To'lov usullari bo'yicha",
  by_product: "Mahsulotlar bo'yicha",
  today_payments: "Bugungi to'lovlar",

  m_income: '%1 tushumi',
  m_prev: "O'tgan oy tushumi",
  m_compare: "O'tgan oy bilan taqqoslash",
  m_no_prev: "o'tgan oyda tushum yo'q",
  m_sales: 'Oylik savdo',
  by_day: "Kunlar bo'yicha tushum",
  months: 'Yanvar,Fevral,Mart,Aprel,May,Iyun,Iyul,Avgust,Sentabr,Oktabr,Noyabr,Dekabr',

  f_from: 'Dan',
  f_to: 'Gacha',
  f_kind: 'Turi',
  export: 'CSV yuklab olish',
  delete_row_confirm: "Bu yozuv jurnaldan o'chiriladi. Davom etasizmi?",
  row_deleted: "Yozuv o'chirildi",
  legacy_h: 'Eski kassadan ko‘chirish',
  legacy_desc:
    "Eski kassadagi so'mli to'lovlar o'quvchilarga va jurnalga balans to'ldirish sifatida ko'chiriladi. Dollarli yozuvlar ko'chirilmaydi.",
  legacy_pending: "Ko'chirilmagan: %1 ta, %2",
  legacy_usd: "Dollarli: %1 ta (ko'chirilmaydi)",
  legacy_done: "Ko'chirilgan: %1 ta",
  legacy_btn: "Ko'chirish",
  legacy_result: "%1 ta yozuv ko'chirildi, %2 ta yangi o'quvchi",

  m_students: "Biriktirilgan o'quvchilar",
  m_today: "Bugungi to'lovlari",
  m_month: 'Oylik tushumi',
  m_month_sales: 'Oylik savdosi',
  m_inactive: 'faol emas',
  m_deactivate: "O'chirib qo'yish",
  m_activate: 'Faollashtirish',
  m_add: '+ Yangi menejer',
  m_create_title: 'Yangi menejer',
  m_created: 'Menejer yaratildi',
  m_payments: "To'lovlarini ko'rish",
  m_empty: "Menejerlar yo'q.",
  m_deactivate_confirm: "%1 tizimga kira olmaydi. O'quvchilari unga biriktirilgancha qoladi. Davom etasizmi?",
  m_updated: 'Menejer yangilandi',
  assign_h: "O'quvchini biriktirish yoki o'tkazish",
  assign_search: "O'quvchini qidiring",
  assign_btn: 'Biriktirish',
  assigned: "O'quvchi biriktirildi",
  pick_student: "O'quvchini tanlang",

  p_name: 'Nomi',
  p_channel: 'Kanal',
  p_grants: 'Saytda ochadi',
  p_months: 'Muddat (oy)',
  p_price: 'Narx',
  p_teacher: "O'qituvchi",
  p_telegram: 'Telegram guruh havolasi',
  p_desc: 'Tavsif',
  p_active: 'Sotuvda',
  p_off: 'sotuvda emas',
  p_sort: 'Tartib raqami',
  p_updated: "O'zgartirdi: %1, %2",
  p_site_h: 'Saytdagi tariflar',
  p_site_note:
    "Bu ikki narx saytdagi va Payme'dagi narx ham: o'zgartirsangiz, saytda bir daqiqa ichida yangilanadi.",
  p_other_h: 'Boshqa mahsulotlar',
  p_add: '+ Yangi mahsulot',
  p_none: 'Hech narsa',
  p_create_title: 'Yangi mahsulot',
  p_edit_title: 'Tahrirlash: %1',
  p_only_boss: "Narxlarni faqat bosh menejer va admin o'zgartira oladi.",
  p_empty: "Boshqa mahsulotlar yo'q.",
  p_price_changed: 'Narx yangilandi: %1',
  kind_purchase_f: 'Xaridlar',
  ledger_empty: "Bu oraliqda yozuv yo'q.",
  ledger_search_ph: "O'quvchi ismi yoki telefoni",
  legacy_nothing: "Ko'chiriladigan yozuv yo'q",
  p_tier_locked: "Saytdagi tarif: nimani ochishi va muddati o'zgarmaydi, faqat narx va tavsif.",
  pname_required: 'Nomini kiriting',
  months_invalid: "Muddatni to'g'ri kiriting (1–36 oy)",
  email_required: 'Emailni kiriting',
};

export type CrmKey = keyof typeof UZ;

const RU: Record<CrmKey, string> = {
  brand_sub: 'CRM',
  nav_orders: 'Заказы',
  nav_paid: 'Paid accounts',
  nav_unpaid: 'Не оплатили',
  nav_dashboard: 'Дашборд',
  nav_students: 'Ученики',
  nav_mine: 'Мои ученики',
  nav_trials: 'Пробные уроки',
  nav_today: 'Касса за сегодня',
  nav_month: 'Касса за месяц',
  nav_ledger: 'Журнал платежей',
  nav_managers: 'Менеджеры',
  nav_products: 'Продукты и цены',
  nav_profile: 'Профиль ученика',
  tab_home: 'Дашборд',
  tab_students: 'Ученики',
  tab_mine: 'Мои',
  tab_trials: 'Пробные',
  tab_today: 'Сегодня',
  tab_more: 'Ещё',
  menu: 'Меню',
  logout: 'Выйти',
  lang: 'Язык',
  role_manager: 'Менеджер',
  role_head_manager: 'Главный менеджер',
  role_cashier: 'Кассир',
  role_admin: 'Админ',

  som: 'сум',
  cancel: 'Отмена',
  save: 'Сохранить',
  close: 'Закрыть',
  confirm: 'Да, продолжить',
  loading: 'Загрузка…',
  retry: 'Повторить',
  refresh: 'Обновить',
  err_load: 'Не удалось загрузить данные',
  err_generic: 'Произошла ошибка. Попробуйте ещё раз',
  unassigned: 'Не закреплён',
  hidden: 'скрыто',
  prev: 'Назад',
  next: 'Далее',
  page_of: '%1 / %2',
  total: 'Всего: %1',
  count_n: '%1 шт.',
  all: 'Все',
  copy: 'Копировать',
  copied: 'Скопировано',
  scope_mine: 'Вы видите только свои платежи',

  plan_basic: 'Standard',
  plan_premium: 'Pro',
  plan_basic_desc: 'Все цифровые материалы',
  plan_premium_desc: 'Standard + группа в Telegram с живым преподавателем',
  access_until: '%1 · до %2',
  access_forever: '%1 · бессрочно',
  no_access: 'Нет подписки',

  method_cash: 'Наличные',
  method_card: 'Карта',
  method_transfer: 'Перевод',
  method_payme: 'Payme',
  method_balance: 'С баланса',
  channel_online: 'Онлайн',
  channel_offline: 'Офлайн',
  channel_books: 'Книги',
  channel_other: 'Другое',
  trial_planned: 'Запланирован',
  trial_done: 'Проведён',
  trial_no_show: 'Не пришёл',
  trial_cancelled: 'Отменён',

  st_students_total: 'Всего учеников',
  st_students_new: 'в этом месяце +%1',
  st_mine: 'Мои ученики',
  st_today_sales: 'Продажи сегодня',
  st_month_sales: 'Продажи за месяц',
  st_sales_n: 'покупок: %1',
  st_today_income: 'Оплаты сегодня',
  st_income_sub: 'поступления в кассу',
  st_month_income: 'Поступления за месяц',
  st_prev_month: 'прошлый месяц: %1',
  st_balances: 'Сумма балансов',
  st_trials: 'Запланировано пробных',
  ch_today_hours: 'Поступления сегодня (по часам)',
  ch_month_days: 'Поступления за месяц (по дням)',
  ch_empty: 'Поступлений пока нет',
  recent: 'Последние платежи',
  rating: 'Рейтинг менеджеров (поступления за месяц)',

  col_date: 'Дата',
  col_student: 'Ученик',
  col_manager: 'Менеджер',
  col_type: 'Тип',
  col_method: 'Способ',
  col_status: 'Статус',
  col_amount: 'Сумма',
  col_name: 'Имя',
  col_phone: 'Телефон',
  col_balance: 'Баланс',
  col_access: 'Подписка',
  col_last_paid: 'Последняя оплата',
  col_note: 'Комментарий',
  col_payments: 'Платежи',
  col_income: 'Поступления',
  col_sales: 'Продажи',
  col_subject: 'Предмет',
  col_when: 'Время',
  col_teacher: 'Преподаватель',
  col_product: 'Продукт',
  kind_topup: 'Пополнение баланса',
  kind_purchase: 'Покупка: %1',
  tag_income: 'Поступление',
  tag_bonus: 'Бонус',
  tag_sale: 'Не в кассу',
  tag_legacy: 'старая касса',
  no_payments: 'Платежей пока нет.',

  add_student: '+ Новый ученик',
  search_ph: 'Поиск по имени, телефону или email…',
  all_managers: 'Все менеджеры',
  only_unassigned: 'Только незакреплённые',
  empty_search: 'По запросу «%1» ученики не найдены.',
  empty_mine: 'За вами пока нет учеников. Добавьте нового.',
  empty_all: 'Учеников нет. Добавьте первого.',
  new_student: 'Новый ученик',
  f_full_name: 'Имя и фамилия',
  f_phone: 'Телефон',
  f_parent_phone: 'Телефон родителя',
  f_email: 'Email',
  f_source: 'Откуда пришёл',
  f_note: 'Комментарий',
  f_manager: 'Менеджер',
  name_required: 'Введите имя',
  student_created: 'Ученик добавлен',
  open_existing: 'Открыть профиль',

  back: '← Ученики',
  not_found: 'Ученик не найден или у вас нет доступа.',
  balance: 'Баланс',
  spent: 'Всего покупок',
  btn_topup: 'Пополнить баланс',
  btn_buy: 'Купить',
  btn_trial: 'Пробный урок',
  btn_edit: 'Изменить',
  btn_delete: 'Удалить',
  assign_me: 'Закрепить за мной',
  manager_updated: 'Менеджер обновлён',
  history: 'История платежей',
  bought_h: 'Покупки',
  no_purchases: 'Покупок пока нет.',
  trials_h: 'Пробные уроки',
  no_trials: 'Пробных уроков нет.',
  money_hidden: 'Ученик закреплён за другим менеджером: его платежи вам не видны.',

  account_h: 'Аккаунт на платформе',
  no_account:
    'Аккаунт не привязан. Чтобы открыть подписку на сайте, нужен аккаунт. Если email ученика совпадает с email аккаунта на сайте, он привяжется сам.',
  acc_search: 'Найти существующий аккаунт',
  acc_search_ph: 'Email, имя или телефон (от 2 символов)',
  acc_link: 'Привязать',
  acc_linked_other: 'привязан к другому ученику',
  acc_no_hits: 'Аккаунт не найден',
  acc_create: 'Или создать новый аккаунт',
  acc_create_btn: 'Создать аккаунт',
  acc_linked: 'Аккаунт привязан',
  acc_unlink: 'Отвязать аккаунт',
  acc_unlink_confirm:
    'Аккаунт будет отвязан от ученика и не привяжется по email снова сам. Подписка на сайте сохранится. Продолжить?',
  acc_unlinked: 'Аккаунт отвязан',
  acc_code: 'Личный код',
  acc_last_login: 'Последний вход',
  acc_sub: 'Подписка на сайте',
  acc_inactive: 'не активен',
  acc_never: 'ещё не входил',
  creds_h: 'Новый аккаунт',
  creds_note: 'Пароль показывается только сейчас. Передайте его ученику: при первом входе он его сменит.',
  creds_login: 'Логин',
  creds_password: 'Временный пароль',

  progress_h: 'Результаты на сайте',
  p_tests: 'Пройдено тестов',
  p_best: 'Лучший балл',
  p_last: 'Последний балл',
  p_hw: 'Домашние задания',
  p_lessons: 'Пройдено уроков',
  p_last_test: 'Последний тест',

  topup_title: 'Пополнение баланса',
  f_amount: 'Сумма (сум)',
  f_method: 'Способ оплаты',
  f_bonus: 'Бонус — добавится на баланс, но это не поступление в кассу',
  topup_btn: 'Пополнить',
  topped: 'Баланс пополнен: %1',
  amount_invalid: 'Введите корректную сумму',

  buy_title: 'Покупка',
  f_product: 'Продукт',
  f_price: 'Цена (измените, если скидка)',
  list_price: 'Цена по прайсу: %1',
  buy_balance: 'Баланс: %1',
  buy_short: 'Не хватает: %1',
  buy_pay_now: 'Доплатить недостающее сейчас',
  buy_btn: 'Купить с баланса',
  buy_pay_btn: 'Оплатить и купить',
  buy_hint: 'Покупка списывается с баланса и не увеличивает поступления. Поступление — это пополнение баланса.',
  bought: 'Куплено: %1',
  needs_account: 'Этот продукт открывает подписку на сайте: сначала привяжите аккаунт.',
  grants: 'На сайте %1 · %2 мес.',
  grants_none: 'Ничего не открывает на сайте',
  no_products: 'Нет продуктов в продаже',
  access_opened: 'На сайте открыт %1: до %2',
  telegram_h: 'Ссылка на Telegram-группу',
  telegram_note: 'Отправьте ссылку ученику.',

  trial_title: 'Пробный урок',
  f_subject: 'Предмет',
  f_when: 'Время урока (Ташкент)',
  f_teacher: 'Преподаватель',
  trial_free: 'Пробный урок бесплатный — с баланса ничего не списывается.',
  trial_btn: 'Создать',
  trial_created: 'Пробный урок создан',
  when_required: 'Выберите время урока',
  subject_required: 'Введите предмет',

  edit_title: 'Изменить данные',
  saved: 'Сохранено',
  delete_student_confirm: 'Ученик будет удалён полностью. Продолжить?',
  deleted: 'Ученик удалён',

  only_mine: 'Только мои',
  free: 'бесплатно',
  set_status: 'Изменить статус',
  trials_empty: 'Пробных уроков нет. Создайте из профиля ученика.',
  status_updated: 'Статус обновлён',

  t_income: 'Поступления сегодня',
  t_count: 'Количество платежей',
  t_cash: 'Наличными',
  t_electronic: 'Электронные платежи',
  t_sales: 'Продажи сегодня',
  t_bonus: 'Выдано бонусов',
  by_manager: 'По менеджерам',
  by_method: 'По способам оплаты',
  by_product: 'По продуктам',
  today_payments: 'Платежи за сегодня',

  m_income: 'Поступления: %1',
  m_prev: 'Поступления прошлого месяца',
  m_compare: 'Сравнение с прошлым месяцем',
  m_no_prev: 'в прошлом месяце поступлений нет',
  m_sales: 'Продажи за месяц',
  by_day: 'Поступления по дням',
  months: 'Январь,Февраль,Март,Апрель,Май,Июнь,Июль,Август,Сентябрь,Октябрь,Ноябрь,Декабрь',

  f_from: 'С',
  f_to: 'По',
  f_kind: 'Тип',
  export: 'Скачать CSV',
  delete_row_confirm: 'Запись будет удалена из журнала. Продолжить?',
  row_deleted: 'Запись удалена',
  legacy_h: 'Перенос из старой кассы',
  legacy_desc:
    'Платежи в сумах из старой кассы переносятся ученикам и в журнал как пополнения баланса. Записи в долларах не переносятся.',
  legacy_pending: 'Не перенесено: %1, %2',
  legacy_usd: 'В долларах: %1 (не переносятся)',
  legacy_done: 'Перенесено: %1',
  legacy_btn: 'Перенести',
  legacy_result: 'Перенесено записей: %1, новых учеников: %2',

  m_students: 'Закреплённые ученики',
  m_today: 'Платежи сегодня',
  m_month: 'Поступления за месяц',
  m_month_sales: 'Продажи за месяц',
  m_inactive: 'не активен',
  m_deactivate: 'Отключить',
  m_activate: 'Включить',
  m_add: '+ Новый менеджер',
  m_create_title: 'Новый менеджер',
  m_created: 'Менеджер создан',
  m_payments: 'Посмотреть платежи',
  m_empty: 'Менеджеров нет.',
  m_deactivate_confirm: '%1 не сможет войти в систему. Ученики останутся за ним. Продолжить?',
  m_updated: 'Менеджер обновлён',
  assign_h: 'Закрепить или передать ученика',
  assign_search: 'Найдите ученика',
  assign_btn: 'Закрепить',
  assigned: 'Ученик закреплён',
  pick_student: 'Выберите ученика',

  p_name: 'Название',
  p_channel: 'Канал',
  p_grants: 'Открывает на сайте',
  p_months: 'Срок (мес.)',
  p_price: 'Цена',
  p_teacher: 'Преподаватель',
  p_telegram: 'Ссылка на Telegram-группу',
  p_desc: 'Описание',
  p_active: 'В продаже',
  p_off: 'не в продаже',
  p_sort: 'Порядок',
  p_updated: 'Изменил: %1, %2',
  p_site_h: 'Тарифы сайта',
  p_site_note: 'Эти две цены — также цены на сайте и в Payme: после изменения сайт обновится в течение минуты.',
  p_other_h: 'Другие продукты',
  p_add: '+ Новый продукт',
  p_none: 'Ничего',
  p_create_title: 'Новый продукт',
  p_edit_title: 'Изменить: %1',
  p_only_boss: 'Цены меняют только главный менеджер и админ.',
  p_empty: 'Других продуктов нет.',
  p_price_changed: 'Цена обновлена: %1',
  kind_purchase_f: 'Покупки',
  ledger_empty: 'За этот период записей нет.',
  ledger_search_ph: 'Имя или телефон ученика',
  legacy_nothing: 'Переносить нечего',
  p_tier_locked: 'Тариф сайта: что он открывает и срок не меняются — только цена и описание.',
  pname_required: 'Введите название',
  months_invalid: 'Введите срок правильно (1–36 мес.)',
  email_required: 'Введите email',
};

const DICTS: Record<CrmLang, Record<CrmKey, string>> = { uz: UZ, ru: RU };

function readLang(): CrmLang {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return v === 'ru' || v === 'uz' ? v : 'uz';
  } catch {
    return 'uz';
  }
}

/** The CRM's words. `t()` reads the language signal, so a template that calls it re-renders on a switch. */
@Injectable({ providedIn: 'root' })
export class CrmText {
  readonly langs = LANGS;
  private readonly _lang = signal<CrmLang>(readLang());
  readonly lang = this._lang.asReadonly();

  setLang(lang: CrmLang): void {
    this._lang.set(lang);
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // Blocked storage: the pick holds for this tab.
    }
  }

  readonly t = (key: CrmKey, ...args: (string | number)[]): string => {
    let s = DICTS[this._lang()][key];
    args.forEach((a, i) => (s = s.split('%' + (i + 1)).join(String(a))));
    return s;
  };

  /** `1399000` → `1 399 000 so'm`. */
  readonly som = (n: number | null | undefined): string => fmtNum(n ?? 0) + ' ' + this.t('som');

  readonly method = (m: CrmMethod): string => this.t(('method_' + m) as CrmKey);
  readonly channel = (c: CrmChannel): string => this.t(('channel_' + c) as CrmKey);
  readonly trialStatus = (s: CrmTrialStatus): string => this.t(('trial_' + s) as CrmKey);
  readonly plan = (p: CrmPlan | 'free'): string => (p === 'free' ? 'Free' : this.t(('plan_' + p) as CrmKey));

  readonly monthName = (index0: number): string => this.t('months').split(',')[index0] ?? '';

  readonly access = (a: CrmAccess | null): string => {
    if (!a) return this.t('no_access');
    return a.expires_at
      ? this.t('access_until', this.plan(a.plan), fmtTs(a.expires_at, false))
      : this.t('access_forever', this.plan(a.plan));
  };

  readonly rowType = (r: CrmLedgerRow): string =>
    r.kind === 'topup' ? this.t('kind_topup') : this.t('kind_purchase', r.product_name ?? '—');
}

export function fmtNum(n: number): string {
  return Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
}

/** `2026-10-18` → `18.10.2026`. */
export function fmtDay(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4);
}

/** An instant, in Tashkent: `18.10.2026, 14:05`. */
export function fmtTs(iso: string | null | undefined, time = true): string {
  return formatTashkent(iso, { time });
}

/** Stored digits → `+998 90 123 45 67`. */
export function fmtPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  if (phone.length === 12 && phone.startsWith('998')) {
    return '+998 ' + phone.slice(3, 5) + ' ' + phone.slice(5, 8) + ' ' + phone.slice(8, 10) + ' ' + phone.slice(10);
  }
  return '+' + phone;
}

/** A v4 UUID; randomUUID is missing outside a secure context, so getRandomValues backs it up. */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

/** "1 399 000", "1399000 so'm", "1,399,000" → 1399000; anything else → null. */
export function parseSom(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw > 0 ? raw : null;
  const digits = (raw ?? '').replace(/[\s,.'’‘]|so.?m|сум/gi, '');
  if (!/^\d{1,13}$/.test(digits)) return null;
  const n = Number(digits);
  return n > 0 ? n : null;
}

/** The 409 a phone or an account clash answers with, if that is what this was. */
export function crmConflict(err: unknown): CrmConflict | null {
  if (!(err instanceof HttpErrorResponse) || err.status !== 409) return null;
  const detail = (err.error as { detail?: unknown } | null)?.detail;
  if (detail && typeof detail === 'object' && !Array.isArray(detail) && 'code' in detail) return detail as CrmConflict;
  return null;
}

/** The server's own words (Uzbek), whatever shape `detail` came in; otherwise the fallback. */
export function crmError(err: unknown, fallback: string): string {
  if (!(err instanceof HttpErrorResponse)) return fallback;
  const detail = (err.error as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string' && detail) return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail.map((e) => (e && typeof e === 'object' && 'msg' in e ? String(e.msg) : String(e))).join(', ');
  }
  if (detail && typeof detail === 'object' && 'message' in detail) return String(detail.message);
  if (err.status === 0) return fallback;
  return fallback;
}

/** Who may do what. The server enforces every one of these; the UI only hides what would be refused. */
@Injectable({ providedIn: 'root' })
export class CrmRoles {
  private readonly auth = inject(AuthStore);
  readonly role = computed(() => this.auth.role());
  readonly userId = computed(() => this.auth.user()?.id ?? null);
  /** Head manager, cashier, admin: every pupil's money, discounts, assigning. */
  readonly seesAll = computed(() => ['head_manager', 'cashier', 'admin'].includes(this.role() ?? ''));
  /** Head manager, admin: prices, bonuses, managers, unlinking an account. */
  readonly isBoss = computed(() => ['head_manager', 'admin'].includes(this.role() ?? ''));
  readonly isAdmin = computed(() => this.role() === 'admin');
  /** Managers and the head manager are the ones a pupil gets assigned to. */
  readonly isSeller = computed(() => ['manager', 'head_manager'].includes(this.role() ?? ''));
}

export interface CrmToastMsg {
  kind: 'ok' | 'err';
  text: string;
}

@Injectable({ providedIn: 'root' })
export class CrmToast {
  readonly msg = signal<CrmToastMsg | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;

  ok(text: string): void {
    this.show({ kind: 'ok', text }, 2800);
  }

  err(text: string): void {
    this.show({ kind: 'err', text }, 6000);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.msg.set(null);
  }

  private show(m: CrmToastMsg, ms: number): void {
    clearTimeout(this.timer);
    this.msg.set(m);
    this.timer = setTimeout(() => this.msg.set(null), ms);
  }
}

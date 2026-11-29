/**
 * "Buyurtmalar" — everything the website's public forms send: book orders (now a cart of
 * several books with quantities), the hero's "call me back" enquiries, and the /kurs ad leads.
 *
 * The page is the Kassa side of `website_orders`. A manager takes an order (which hides it from
 * the other managers and freezes its Telegram buttons), confirms it with the customer, and
 * records the sale here: the sale goes onto a pupil's card through the ordinary purchase flow,
 * priced per copy, and the order becomes "sold" for good. Everything a button does is explained
 * in the help panel, because new staff kept asking what "Accept" changes.
 */
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiClient } from '@core/api/api-client';
import { CrmService, type CrmProduct, type CrmStudent } from '@core/crm/crm.service';
import { BOOKS, BOOKS_BY_ID, isBookId } from '../../../data/books';
import { CrmText, CrmToast, crmConflict, crmError, fmtPhone, fmtTs, newRequestId } from '../crm-common';
import { CrmModal, CrmStat } from '../crm-ui';
import { CrmBuyModal } from './student-actions';
import { CrmStudentForm, emptyStudentForm, studentFormBody, type StudentFormValue } from './student-form';

type Status = 'new' | 'in_process' | 'accepted' | 'rejected' | 'sold';
type Kind = 'book' | 'enquiry' | 'lead';
type Tab = 'open' | Status | 'all';
type KindFilter = 'all' | Kind;

interface Order {
  id: number;
  payload: Record<string, unknown>;
  status: Status;
  manager_id: number | null;
  manager_name: string | null;
  crm_student_id: number | null;
  student_name: string | null;
  sale_product: string | null;
  sale_amount: string | null;
  purchase_request_id: string | null;
  created_at: string;
  updated_at: string;
}

/** One book line, as the card draws it. `price` is null on an old order whose title is not in the catalogue. */
interface Line {
  key: string;
  label: string;
  title: string;
  qty: number;
  price: number | null;
  cover: string | null;
  accent: string;
}

interface View {
  o: Order;
  kind: Kind;
  name: string;
  phone: string;
  digits: string;
  address: string;
  notes: string;
  lines: Line[];
  copies: number;
  /** Null when a line has no known price. */
  total: number | null;
  /** A sale was started and not finished: only finishing it is allowed. */
  started: boolean;
  haystack: string;
}

const OPEN: readonly Status[] = ['new', 'in_process', 'accepted'];
const TABS: readonly Tab[] = ['open', 'new', 'in_process', 'accepted', 'sold', 'rejected', 'all'];
const KINDS: readonly KindFilter[] = ['all', 'book', 'enquiry', 'lead'];

const L = {
  uz: {
    intro: "Saytdan kelgan kitob buyurtmalari, qo'ng'iroq so'rovlari va reklama lidlari. Eng yangisi tepada.",
    help_show: 'Bu tugmalar nima qiladi?',
    help_hide: 'Yordamni yopish',
    refresh: 'Yangilash',
    loading: 'Yuklanmoqda…',
    retry: 'Qayta urinish',
    load_err: "Buyurtmalarni yuklab bo'lmadi. Internetni tekshirib, qayta urinib ko'ring.",
    upd_err: "Buyurtmani o'zgartirib bo'lmadi.",
    upd_ok: 'Buyurtma #%1: %2',
    s_new: 'Yangi',
    s_in_process: 'Ishda',
    s_accepted: 'Tasdiqlandi',
    s_sold: 'Sotildi',
    s_rejected: 'Rad etildi',
    t_open: 'Ochiq',
    t_all: 'Hammasi',
    k_all: 'Hammasi',
    k_book: 'Kitob',
    k_enquiry: "So'rov",
    k_lead: 'Reklama',
    st_new_sub: 'hali hech kim olmagan',
    st_work_sub: 'menejer gaplashyapti',
    st_ok_sub: 'pulini kutyapmiz',
    st_value: 'Ochiq kitob buyurtmalari',
    st_value_sub: '%1 dona · %2 ta buyurtma',
    search: 'Ism, telefon, #raqam yoki kitob',
    kind_label: 'Turi',
    empty: "Hozircha buyurtma yo'q.",
    empty_filter: "Bu filtr bo'yicha hech narsa topilmadi.",
    books_n: 'Kitoblar · %1 dona',
    total: 'Jami',
    no_price: "narx noma'lum",
    old_order: 'eski buyurtma — miqdor yozilmagan',
    f_address: 'Manzil',
    f_notes: 'Izoh',
    f_role: 'Kim',
    f_need: 'Nima kerak',
    f_age: 'Yosh',
    f_city: 'Shahar',
    f_from: 'Qayerdan',
    who: 'Menejer: %1',
    nobody: 'Hali hech kim olmagan',
    sold_line: 'Sotuv: %1 · %2',
    pupil: "O'quvchi: %1",
    started: "Sotuv boshlangan, lekin tugamagan. «Sotuvni yakunlash»ni bosing — xuddi o'sha sotuv qayta yuboriladi, ikki marta yozilmaydi.",
    next_new: "Mijozga qo'ng'iroq qiling va «Ishga olish»ni bosing — shunda boshqa menejerlar bu buyurtmani olmaydi.",
    next_in_process: "Mijoz bilan kitoblar, manzil va to'lovni kelishib oling, keyin «Tasdiqlash».",
    next_accepted: "Pul kelgach «Sotuvni yozish» — sotuv o'quvchi kartasiga va Kassa hisobotiga tushadi.",
    next_rejected: "Bekor qilingan. Mijoz qaytsa, «Qayta ochish».",
    next_sold: "Sotilgan — bu buyurtma endi o'zgarmaydi. Sotuv o'quvchi kartasida.",
    b_take: 'Ishga olish',
    b_accept: 'Tasdiqlash',
    b_reject: 'Rad etish',
    b_reopen: 'Qayta ochish',
    b_sell: 'Sotuvni yozish',
    b_finish: 'Sotuvni yakunlash',
    b_call: "Qo'ng'iroq",
    b_card: "O'quvchi kartasi",
    tt_take: "Buyurtmani o'zingizga oling: boshqa menejerlar uni ko'rmaydi, Telegram tugmalari ishlamay qoladi",
    tt_accept: "Mijoz bilan kelishildi: kitoblar, manzil va to'lov aniq",
    tt_reject: "Mijoz bekor qildi, javob bermadi yoki buyurtma soxta",
    tt_reopen: 'Rad etilgan buyurtmani yana «Ishda» holatiga qaytaradi',
    tt_sell: "Pul olindi: sotuvni o'quvchi kartasiga yozadi va buyurtmani yopadi",
    help_title: 'Buyurtma qanday yuradi',
    help_lead: "Har bir buyurtma chapdan o'ngga yuradi. Har bir tugma buyurtmani keyingi holatga o'tkazadi va kim bosganini eslab qoladi.",
    h_new: "Sayt formasidan hozirgina keldi. Telegram guruhiga ham xabar ketdi.",
    h_new_why: "Hech kim olmagan buyurtmalarni darhol ko'rish uchun.",
    h_take: "Buyurtmani sizga biriktiradi. Boshqa menejerlar uni o'z ro'yxatida ko'rmaydi, Telegramdagi tugmalar esa «Kassada ishga olingan» deb javob beradi.",
    h_take_why: "Ikki menejer bitta mijozga qo'ng'iroq qilmasligi uchun.",
    h_accept: "Mijoz bilan gaplashdingiz: qaysi kitoblar, nechta, qayerga va qanday to'laydi — hammasi kelishildi.",
    h_accept_why: "Yetkazib berish yoki pulini kutish kerak bo'lganlar alohida ro'yxatda turadi.",
    h_sell: "Pul olindi. Sotuv o'quvchi kartasiga va Kassa hisobotlariga yoziladi; buyurtmadagi har bir nusxa narxga qo'shiladi (2 ta kitob = 2 × narx).",
    h_sell_why: "Pul hisobda ko'rinadi va sizga sotuv sifatida hisoblanadi. Bu oxirgi qadam — keyin o'zgartirib bo'lmaydi.",
    h_reject: "Mijoz bekor qildi, telefonni olmadi yoki buyurtma soxta. «Qayta ochish» uni yana «Ishda»ga qaytaradi.",
    h_reject_why: "Ochiq ro'yxat faqat haqiqiy ishlardan iborat bo'lishi uchun.",
    why: 'Nega kerak:',
    h_tg: "Telegram guruhidagi tugmalar xuddi shu holatlarni qo'yadi. Sotuv esa faqat shu yerda yoziladi, chunki u pul va o'quvchi kartasiga tegadi.",
    sell_title: 'Buyurtma #%1 — sotuvni yozish',
    sell_step: "1. Kimga yozamiz? O'quvchini tanlang",
    sell_explain: "Sotuv o'quvchi kartasiga yoziladi. Buyurtmadagi telefon bo'yicha qidirdik: o'quvchi bor bo'lsa — tanlang, bo'lmasa — yangisini oching.",
    find: 'Qidirish',
    finding: 'Qidirilmoqda…',
    find_ph: 'Ism yoki telefon',
    pick: 'Tanlash',
    none_found: "Bunday o'quvchi topilmadi. Pastdan yangisini oching.",
    find_err: "O'quvchilarni qidirib bo'lmadi.",
    new_pupil: "Yangi o'quvchi ochish",
    create_go: "O'quvchini ochish va davom etish",
    name_required: 'Ismni yozing',
    use_existing: "Shu o'quvchini olish",
    src: 'Sayt buyurtmasi',
    note_book: 'Sayt buyurtmasi #%1: %2',
    note_enquiry: "Sayt so'rovi #%1",
    note_lead: 'Reklama lidi #%1',
    summary_total: 'Jami %1 (%2 dona)',
    sold_ok: 'Buyurtma #%1 sotildi',
    ago_now: 'hozirgina',
    ago_min: '%1 daqiqa oldin',
    ago_h: '%1 soat oldin',
    ago_d: '%1 kun oldin',
  },
  ru: {
    intro: 'Заказы книг с сайта, заявки на звонок и лиды с рекламы. Самые новые — сверху.',
    help_show: 'Что делают эти кнопки?',
    help_hide: 'Скрыть подсказку',
    refresh: 'Обновить',
    loading: 'Загрузка…',
    retry: 'Повторить',
    load_err: 'Не удалось загрузить заказы. Проверьте интернет и попробуйте снова.',
    upd_err: 'Не удалось изменить заказ.',
    upd_ok: 'Заказ #%1: %2',
    s_new: 'Новый',
    s_in_process: 'В работе',
    s_accepted: 'Подтверждён',
    s_sold: 'Продан',
    s_rejected: 'Отклонён',
    t_open: 'Открытые',
    t_all: 'Все',
    k_all: 'Все',
    k_book: 'Книги',
    k_enquiry: 'Заявка',
    k_lead: 'Реклама',
    st_new_sub: 'ещё никто не взял',
    st_work_sub: 'менеджер на связи',
    st_ok_sub: 'ждём оплату',
    st_value: 'Открытые заказы книг',
    st_value_sub: '%1 шт. · %2 заказ(ов)',
    search: 'Имя, телефон, #номер или книга',
    kind_label: 'Тип',
    empty: 'Заказов пока нет.',
    empty_filter: 'По этому фильтру ничего не найдено.',
    books_n: 'Книги · %1 шт.',
    total: 'Итого',
    no_price: 'цена неизвестна',
    old_order: 'старый заказ — количество не указано',
    f_address: 'Адрес',
    f_notes: 'Комментарий',
    f_role: 'Кто',
    f_need: 'Что нужно',
    f_age: 'Возраст',
    f_city: 'Город',
    f_from: 'Откуда',
    who: 'Менеджер: %1',
    nobody: 'Пока никто не взял',
    sold_line: 'Продажа: %1 · %2',
    pupil: 'Ученик: %1',
    started: 'Продажа начата, но не завершена. Нажмите «Завершить продажу» — уйдёт та же продажа, дважды она не запишется.',
    next_new: 'Позвоните клиенту и нажмите «Взять в работу» — тогда другие менеджеры его не возьмут.',
    next_in_process: 'Согласуйте с клиентом книги, адрес и оплату, затем «Подтвердить».',
    next_accepted: 'Когда деньги получены — «Записать продажу»: она попадёт в карточку ученика и в отчёты Кассы.',
    next_rejected: 'Отменён. Если клиент вернётся — «Открыть снова».',
    next_sold: 'Продан — этот заказ больше не меняется. Продажа в карточке ученика.',
    b_take: 'Взять в работу',
    b_accept: 'Подтвердить',
    b_reject: 'Отклонить',
    b_reopen: 'Открыть снова',
    b_sell: 'Записать продажу',
    b_finish: 'Завершить продажу',
    b_call: 'Позвонить',
    b_card: 'Карточка ученика',
    tt_take: 'Взять заказ себе: другие менеджеры его не увидят, кнопки в Telegram перестанут работать',
    tt_accept: 'С клиентом договорились: книги, адрес и оплата понятны',
    tt_reject: 'Клиент отказался, не ответил или заказ фейковый',
    tt_reopen: 'Возвращает отклонённый заказ в «В работе»',
    tt_sell: 'Деньги получены: записывает продажу в карточку ученика и закрывает заказ',
    help_title: 'Как идёт заказ',
    help_lead: 'Каждый заказ идёт слева направо. Каждая кнопка переводит его в следующий статус и запоминает, кто нажал.',
    h_new: 'Только что пришёл с формы сайта. В Telegram-группу тоже ушло сообщение.',
    h_new_why: 'Чтобы сразу видеть заказы, которые никто не взял.',
    h_take: 'Закрепляет заказ за вами. Другие менеджеры не видят его в своём списке, а кнопки в Telegram отвечают «взят в работу в Кассе».',
    h_take_why: 'Чтобы два менеджера не звонили одному клиенту.',
    h_accept: 'Вы поговорили с клиентом: какие книги, сколько, куда и как он платит — всё согласовано.',
    h_accept_why: 'Заказы, которые надо доставить или ждать оплату, видны отдельно.',
    h_sell: 'Деньги получены. Продажа пишется в карточку ученика и в отчёты Кассы; каждый экземпляр в заказе входит в цену (2 книги = 2 × цена).',
    h_sell_why: 'Деньги видны в учёте и засчитываются вам как продажа. Это последний шаг — потом изменить нельзя.',
    h_reject: 'Клиент отказался, не взял трубку или заказ фейковый. «Открыть снова» возвращает его в «В работе».',
    h_reject_why: 'Чтобы в открытых были только настоящие дела.',
    why: 'Зачем:',
    h_tg: 'Кнопки в Telegram-группе ставят те же статусы. А продажа записывается только здесь, потому что она касается денег и карточки ученика.',
    sell_title: 'Заказ #%1 — запись продажи',
    sell_step: '1. На кого записать? Выберите ученика',
    sell_explain: 'Продажа записывается в карточку ученика. Мы поискали по телефону из заказа: если ученик есть — выберите его, если нет — создайте нового.',
    find: 'Найти',
    finding: 'Ищем…',
    find_ph: 'Имя или телефон',
    pick: 'Выбрать',
    none_found: 'Такой ученик не найден. Создайте нового ниже.',
    find_err: 'Не удалось найти учеников.',
    new_pupil: 'Новый ученик',
    create_go: 'Создать ученика и продолжить',
    name_required: 'Укажите имя',
    use_existing: 'Взять этого ученика',
    src: 'Заказ с сайта',
    note_book: 'Заказ с сайта #%1: %2',
    note_enquiry: 'Заявка с сайта #%1',
    note_lead: 'Лид с рекламы #%1',
    summary_total: 'Итого %1 (%2 шт.)',
    sold_ok: 'Заказ #%1 продан',
    ago_now: 'только что',
    ago_min: '%1 мин назад',
    ago_h: '%1 ч назад',
    ago_d: '%1 дн назад',
  },
} as const;

type Word = keyof (typeof L)['uz'];

function str(p: Record<string, unknown>, k: string): string {
  const v = p[k];
  return typeof v === 'string' ? v.trim() : '';
}

/** The cart lines; an old single-book order becomes one line, matched to the catalogue by title. */
function linesOf(p: Record<string, unknown>): Line[] {
  const raw = p['items'];
  if (Array.isArray(raw) && raw.length) {
    return raw.flatMap((it, i): Line[] => {
      if (!it || typeof it !== 'object') return [];
      const r = it as Record<string, unknown>;
      const id = typeof r['book_id'] === 'string' ? r['book_id'] : '';
      const book = isBookId(id) ? BOOKS_BY_ID[id] : null;
      const q = r['qty'];
      const qty = typeof q === 'number' && Number.isInteger(q) && q > 0 ? q : 1;
      const pr = r['price_uzs'];
      const price = typeof pr === 'number' && Number.isFinite(pr) && pr >= 0 ? pr : (book?.price_uzs ?? null);
      const label = typeof r['label'] === 'string' ? r['label'] : (book?.label ?? id);
      const title = typeof r['title'] === 'string' ? r['title'] : (book?.title ?? '');
      return [{ key: (id || 'x') + i, label, title, qty, price, cover: book?.cover ?? null, accent: book?.accent ?? '' }];
    });
  }
  const title = str(p, 'book_title');
  if (!title) return [];
  const book = BOOKS.find((b) => b.title === title || b.label === title) ?? null;
  return [
    {
      key: 'legacy',
      label: book?.label ?? '',
      title: book?.title ?? title,
      qty: 1,
      price: book?.price_uzs ?? null,
      cover: book?.cover ?? null,
      accent: book?.accent ?? '',
    },
  ];
}

function viewOf(o: Order): View {
  const p = o.payload && typeof o.payload === 'object' ? o.payload : {};
  const kind: Kind = str(p, 'source') ? 'lead' : str(p, 'full_name') ? 'enquiry' : 'book';
  const name = str(p, 'full_name') || [str(p, 'first_name'), str(p, 'last_name')].filter(Boolean).join(' ');
  const phone = str(p, 'phone');
  const digits = phone.replace(/\D/g, '');
  const lines = kind === 'book' ? linesOf(p) : [];
  const copies = lines.reduce((n, l) => n + l.qty, 0);
  const total = lines.length && lines.every((l) => l.price !== null) ? lines.reduce((n, l) => n + l.qty * (l.price ?? 0), 0) : null;
  const haystack = [
    '#' + o.id,
    name,
    phone,
    digits,
    str(p, 'address'),
    str(p, 'city'),
    str(p, 'need'),
    ...lines.flatMap((l) => [l.label, l.title]),
  ]
    .join(' ')
    .toLowerCase();
  return {
    o,
    kind,
    name,
    phone,
    digits,
    address: str(p, 'address'),
    notes: str(p, 'notes'),
    lines,
    copies,
    total,
    started: !!o.purchase_request_id && o.status !== 'sold',
    haystack,
  };
}

@Component({
  selector: 'app-crm-orders',
  imports: [RouterLink, CrmStat, CrmModal, CrmBuyModal, CrmStudentForm],
  template: `
    <div class="od-top">
      <p class="muted od-intro">{{ w('intro') }}</p>
      <div class="od-top-btns">
        <button type="button" class="btn ghost sm" [attr.aria-expanded]="helpOpen()" (click)="helpOpen.set(!helpOpen())">
          {{ helpOpen() ? w('help_hide') : w('help_show') }}
        </button>
        <button type="button" class="btn ghost sm" [disabled]="loading()" (click)="load()">{{ w('refresh') }}</button>
      </div>
    </div>

    @if (helpOpen()) {
      <section class="card od-help" aria-labelledby="od-help-h">
        <h3 id="od-help-h">{{ w('help_title') }}</h3>
        <p class="muted">{{ w('help_lead') }}</p>
        <ol class="od-steps">
          <li>
            <span class="od-pill od-s-new">{{ w('s_new') }}</span>
            <p>{{ w('h_new') }}</p>
            <p class="od-why"><b>{{ w('why') }}</b> {{ w('h_new_why') }}</p>
          </li>
          <li>
            <span class="od-pill od-s-in_process">«{{ w('b_take') }}» → {{ w('s_in_process') }}</span>
            <p>{{ w('h_take') }}</p>
            <p class="od-why"><b>{{ w('why') }}</b> {{ w('h_take_why') }}</p>
          </li>
          <li>
            <span class="od-pill od-s-accepted">«{{ w('b_accept') }}» → {{ w('s_accepted') }}</span>
            <p>{{ w('h_accept') }}</p>
            <p class="od-why"><b>{{ w('why') }}</b> {{ w('h_accept_why') }}</p>
          </li>
          <li>
            <span class="od-pill od-s-sold">«{{ w('b_sell') }}» → {{ w('s_sold') }}</span>
            <p>{{ w('h_sell') }}</p>
            <p class="od-why"><b>{{ w('why') }}</b> {{ w('h_sell_why') }}</p>
          </li>
        </ol>
        <div class="od-side">
          <span class="od-pill od-s-rejected">«{{ w('b_reject') }}» → {{ w('s_rejected') }}</span>
          <p>{{ w('h_reject') }}</p>
          <p class="od-why"><b>{{ w('why') }}</b> {{ w('h_reject_why') }}</p>
        </div>
        <p class="note block">{{ w('h_tg') }}</p>
      </section>
    }

    @if (error(); as e) {
      <div class="card">
        <p class="err" role="alert">{{ e }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ w('retry') }}</button>
      </div>
    }

    @if (loaded()) {
      <div class="stats">
        <crm-stat [label]="w('s_new')" [value]="count('new')" [sub]="w('st_new_sub')" />
        <crm-stat [label]="w('s_in_process')" [value]="count('in_process')" [sub]="w('st_work_sub')" />
        <crm-stat [label]="w('s_accepted')" [value]="count('accepted')" [sub]="w('st_ok_sub')" />
        <crm-stat
          [label]="w('st_value')"
          [value]="x.som(openBooks().total)"
          [sub]="w('st_value_sub', openBooks().copies, openBooks().orders)"
        />
      </div>

      <div class="od-filters">
        <div class="od-seg" role="group" [attr.aria-label]="x.t('nav_orders')">
          @for (t of tabs; track t) {
            <button
              type="button"
              [class.on]="tab() === t"
              [attr.aria-pressed]="tab() === t"
              (click)="tab.set(t)"
            >
              {{ tabLabel(t) }} <span class="od-n">{{ tabCount(t) }}</span>
            </button>
          }
        </div>
        <div class="od-row2">
          <div class="od-chips" role="group" [attr.aria-label]="w('kind_label')">
            @for (k of kinds; track k) {
              <button type="button" class="od-chip" [class.on]="kind() === k" [attr.aria-pressed]="kind() === k" (click)="kind.set(k)">
                {{ w(kindKey(k)) }}
              </button>
            }
          </div>
          <input
            class="od-search"
            type="search"
            [value]="q()"
            (input)="q.set($any($event.target).value)"
            [placeholder]="w('search')"
            [attr.aria-label]="w('search')"
          />
        </div>
      </div>

      @for (v of shown(); track v.o.id) {
        <article class="card od-card" [class.od-done]="v.o.status === 'sold' || v.o.status === 'rejected'">
          <header class="od-h">
            <span class="od-kind od-k-{{ v.kind }}">{{ w(kindKey(v.kind)) }}</span>
            <b class="od-id">#{{ v.o.id }}</b>
            <span class="od-pill od-s-{{ v.o.status }}">{{ statusLabel(v.o.status) }}</span>
            <span class="od-time">{{ ago(v.o.created_at) }} · {{ fmtTs(v.o.created_at) }}</span>
          </header>

          <div class="od-body" [class.od-two]="v.lines.length">
            <div class="od-who">
              <div class="od-name">{{ v.name || '—' }}</div>
              @if (v.phone) {
                <a class="od-phone" [href]="'tel:+' + v.digits">{{ prettyPhone(v) }}</a>
              }
              <dl class="od-kv">
                @if (v.address) {
                  <dt>{{ w('f_address') }}</dt>
                  <dd>{{ v.address }}</dd>
                }
                @if (v.kind !== 'book') {
                  @if (field(v, 'role'); as r) {
                    <dt>{{ w('f_role') }}</dt>
                    <dd>{{ r }}</dd>
                  }
                  @if (field(v, 'need'); as n) {
                    <dt>{{ w('f_need') }}</dt>
                    <dd>{{ n }}</dd>
                  }
                  @if (field(v, 'age'); as a) {
                    <dt>{{ w('f_age') }}</dt>
                    <dd>{{ a }}</dd>
                  }
                  @if (field(v, 'city'); as c) {
                    <dt>{{ w('f_city') }}</dt>
                    <dd>{{ c }}</dd>
                  }
                  @if (v.kind === 'lead') {
                    <dt>{{ w('f_from') }}</dt>
                    <dd>{{ leadFrom(v) }}</dd>
                  }
                }
                @if (v.notes) {
                  <dt>{{ w('f_notes') }}</dt>
                  <dd class="od-notes">{{ v.notes }}</dd>
                }
              </dl>
              <p class="od-mgr">{{ v.o.manager_name ? w('who', v.o.manager_name) : w('nobody') }}</p>
            </div>

            @if (v.lines.length) {
              <div class="od-books">
                <div class="od-books-h">{{ w('books_n', v.copies) }}</div>
                <ul class="od-lines">
                  @for (l of v.lines; track l.key) {
                    <li class="od-line">
                      @if (l.cover) {
                        <img class="od-cover" [src]="l.cover" [alt]="l.title" loading="lazy" width="44" height="62" />
                      } @else {
                        <span class="od-cover od-cover-none" aria-hidden="true"></span>
                      }
                      <span class="od-lt">
                        @if (l.label) {
                          <span class="od-badge" [style.background]="l.accent || null">{{ l.label }}</span>
                        }
                        <span class="od-title">{{ l.title }}</span>
                        @if (l.key === 'legacy') {
                          <span class="muted xs">{{ w('old_order') }}</span>
                        }
                      </span>
                      <span class="od-q">× {{ l.qty }}</span>
                      <span class="od-sum">{{ l.price === null ? w('no_price') : x.som(l.qty * l.price) }}</span>
                    </li>
                  }
                </ul>
                @if (v.total !== null) {
                  <div class="od-total">
                    <span>{{ w('total') }}</span>
                    <b>{{ x.som(v.total) }}</b>
                  </div>
                }
              </div>
            }
          </div>

          @if (v.o.status === 'sold') {
            <p class="od-sold">
              @if (v.o.sale_product) {
                {{ w('sold_line', v.o.sale_product, saleAmount(v)) }}
              }
              @if (v.o.student_name) {
                <span>{{ w('pupil', v.o.student_name) }}</span>
              }
            </p>
          }

          <p class="od-next">{{ v.started ? w('started') : nextHint(v.o.status) }}</p>

          <div class="od-actions">
            @if (v.started) {
              <button type="button" class="btn sm" [disabled]="busyId() === v.o.id" [title]="w('tt_sell')" (click)="openSell(v)">
                {{ w('b_finish') }}
              </button>
            } @else {
              @switch (v.o.status) {
                @case ('new') {
                  <button type="button" class="btn sm" [disabled]="busyId() === v.o.id" [title]="w('tt_take')" (click)="setStatus(v, 'in_process')">
                    {{ w('b_take') }}
                  </button>
                  <button type="button" class="btn sm ghost" [disabled]="busyId() === v.o.id" [title]="w('tt_accept')" (click)="setStatus(v, 'accepted')">
                    {{ w('b_accept') }}
                  </button>
                  <button type="button" class="btn sm ghost" [disabled]="busyId() === v.o.id" [title]="w('tt_sell')" (click)="openSell(v)">
                    {{ w('b_sell') }}
                  </button>
                  <button type="button" class="btn sm ghost od-bad" [disabled]="busyId() === v.o.id" [title]="w('tt_reject')" (click)="setStatus(v, 'rejected')">
                    {{ w('b_reject') }}
                  </button>
                }
                @case ('in_process') {
                  <button type="button" class="btn sm" [disabled]="busyId() === v.o.id" [title]="w('tt_accept')" (click)="setStatus(v, 'accepted')">
                    {{ w('b_accept') }}
                  </button>
                  <button type="button" class="btn sm ghost" [disabled]="busyId() === v.o.id" [title]="w('tt_sell')" (click)="openSell(v)">
                    {{ w('b_sell') }}
                  </button>
                  <button type="button" class="btn sm ghost od-bad" [disabled]="busyId() === v.o.id" [title]="w('tt_reject')" (click)="setStatus(v, 'rejected')">
                    {{ w('b_reject') }}
                  </button>
                }
                @case ('accepted') {
                  <button type="button" class="btn sm" [disabled]="busyId() === v.o.id" [title]="w('tt_sell')" (click)="openSell(v)">
                    {{ w('b_sell') }}
                  </button>
                  <button type="button" class="btn sm ghost od-bad" [disabled]="busyId() === v.o.id" [title]="w('tt_reject')" (click)="setStatus(v, 'rejected')">
                    {{ w('b_reject') }}
                  </button>
                }
                @case ('rejected') {
                  <button type="button" class="btn sm ghost" [disabled]="busyId() === v.o.id" [title]="w('tt_reopen')" (click)="setStatus(v, 'in_process')">
                    {{ w('b_reopen') }}
                  </button>
                }
              }
            }
            @if (v.phone && v.o.status !== 'sold') {
              <a class="btn sm ghost" [href]="'tel:+' + v.digits">{{ w('b_call') }}</a>
            }
            @if (v.o.crm_student_id) {
              <a class="link od-card-link" [routerLink]="['/kassa/students', v.o.crm_student_id]">{{ w('b_card') }} →</a>
            }
          </div>
        </article>
      } @empty {
        <p class="empty">{{ orders().length ? w('empty_filter') : w('empty') }}</p>
      }
    } @else if (loading()) {
      <p class="muted">{{ w('loading') }}</p>
    }

    @if (selling(); as v) {
      @if (!buyer()) {
        <crm-modal [title]="w('sell_title', v.o.id)" [wide]="true" (closed)="closeSell()">
          <p class="note block od-sumnote">{{ summary(v) }}</p>
          <h4 class="od-step">{{ w('sell_step') }}</h4>
          <p class="muted">{{ w('sell_explain') }}</p>
          <form class="od-find" (submit)="$event.preventDefault(); search()">
            <input
              type="search"
              [value]="query()"
              (input)="query.set($any($event.target).value)"
              [placeholder]="w('find_ph')"
              [attr.aria-label]="w('find_ph')"
            />
            <button type="submit" class="btn" [disabled]="searching()">{{ w('find') }}</button>
          </form>
          @if (searching()) {
            <p class="muted">{{ w('finding') }}</p>
          } @else if (found(); as list) {
            <ul class="od-pupils">
              @for (s of list; track s.id) {
                <li>
                  <span>
                    <b>{{ s.full_name }}</b>
                    @if (s.phone) {
                      · {{ fmtPhone(s.phone) }}
                    }
                    @if (s.manager_name) {
                      <span class="muted xs"> · {{ s.manager_name }}</span>
                    }
                  </span>
                  <button type="button" class="btn sm" (click)="buyer.set(s)">{{ w('pick') }}</button>
                </li>
              } @empty {
                <li class="muted">{{ w('none_found') }}</li>
              }
            </ul>
          }
          @if (findError(); as e) {
            <p class="err">{{ e }}</p>
          }
          @if (!creating()) {
            <button type="button" class="btn ghost" (click)="startCreate(v)">+ {{ w('new_pupil') }}</button>
          } @else {
            <h4 class="od-step">{{ w('new_pupil') }}</h4>
            <crm-student-form
              [(value)]="form"
              [busy]="formBusy()"
              [error]="formError()"
              [submitLabel]="w('create_go')"
              (submitted)="create()"
              (cancelled)="creating.set(false)"
            >
              @if (existingId()) {
                <p>
                  <button type="button" class="btn sm" (click)="useExisting()">{{ w('use_existing') }}</button>
                </p>
              }
            </crm-student-form>
          }
        </crm-modal>
      } @else {
        <crm-buy-modal
          [student]="buyer()!"
          [products]="products()"
          [orderId]="v.o.id"
          [orderRequestId]="v.o.purchase_request_id"
          [orderSummary]="summary(v)"
          [suggestProductId]="suggest(v)"
          [copies]="v.copies || 1"
          [presetNote]="presetNote(v)"
          (closed)="closeSell()"
          (done)="sold(v)"
        />
      }
    }
  `,
  styles: `
    .od-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .od-intro {
      margin: 0;
      max-width: 60ch;
    }
    .od-top-btns {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .od-help h3 {
      margin: 0 0 4px;
    }
    .od-steps {
      list-style: none;
      margin: 14px 0 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 12px;
    }
    .od-steps li,
    .od-side {
      background: var(--row);
      border-radius: 12px;
      padding: 12px 14px;
    }
    .od-steps li p,
    .od-side p {
      margin: 8px 0 0;
      font-size: 13px;
      line-height: 1.45;
      color: var(--tx);
    }
    .od-side {
      margin: 12px 0;
    }
    .od-steps li p.od-why,
    .od-side p.od-why {
      color: var(--tx2);
    }
    .od-sumnote {
      white-space: pre-line;
    }
    .od-pill {
      display: inline-block;
      padding: 2px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
    }
    .od-s-new {
      background: var(--ac-soft);
      color: var(--ac);
    }
    .od-s-in_process {
      background: var(--gift-soft);
      color: var(--gift);
    }
    .od-s-accepted {
      background: var(--gn-soft);
      color: var(--gn);
    }
    .od-s-sold {
      background: var(--ink);
      color: #fff;
    }
    .od-s-rejected {
      background: var(--rd-soft);
      color: var(--rd);
    }
    .od-filters {
      display: grid;
      gap: 10px;
      margin-bottom: 14px;
    }
    .od-seg {
      display: flex;
      gap: 2px;
      padding: 2px;
      border-radius: 10px;
      background: var(--fill);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .od-seg button {
      flex: 0 0 auto;
      min-height: 34px;
      padding: 0 12px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      color: var(--tx2);
      white-space: nowrap;
    }
    .od-seg button.on {
      background: var(--card);
      color: var(--tx);
      font-weight: 600;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
    }
    .od-n {
      margin-left: 4px;
      font-size: 12px;
      color: var(--mu);
      font-variant-numeric: tabular-nums;
    }
    .od-row2 {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      align-items: center;
    }
    .od-chips {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .od-chip {
      min-height: 32px;
      padding: 0 12px;
      border-radius: 999px;
      border: 1px solid var(--line);
      background: var(--card);
      font-size: 13px;
      font-weight: 500;
      color: var(--tx2);
    }
    .od-chip.on {
      border-color: var(--ink);
      background: var(--ink);
      color: #fff;
    }
    .od-search {
      flex: 1 1 220px;
      min-width: 0;
    }
    .od-seg button:focus-visible,
    .od-chip:focus-visible {
      outline: 2px solid var(--ac);
      outline-offset: 2px;
    }
    .od-card {
      display: grid;
      gap: 12px;
    }
    .od-card.od-done {
      opacity: 0.9;
    }
    .od-h {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .od-kind {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--tx2);
    }
    .od-id {
      font-variant-numeric: tabular-nums;
    }
    .od-time {
      margin-left: auto;
      font-size: 12px;
      color: var(--mu);
      font-variant-numeric: tabular-nums;
    }
    .od-body {
      display: grid;
      gap: 14px;
    }
    .od-body.od-two {
      grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
    }
    .od-name {
      font-size: 17px;
      font-weight: 650;
      text-transform: capitalize;
    }
    .od-phone {
      display: inline-block;
      margin-top: 2px;
      font-size: 15px;
      font-weight: 600;
      color: var(--ac);
      font-variant-numeric: tabular-nums;
      text-decoration: none;
    }
    .od-phone:hover {
      text-decoration: underline;
    }
    .od-kv {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 4px 10px;
      margin: 10px 0 0;
      font-size: 14px;
    }
    .od-kv dt {
      color: var(--mu);
    }
    .od-kv dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .od-notes {
      white-space: pre-line;
    }
    .od-mgr {
      margin: 10px 0 0;
      font-size: 13px;
      color: var(--tx2);
    }
    .od-books {
      background: var(--row);
      border-radius: 12px;
      padding: 10px 12px;
    }
    .od-books-h {
      font-size: 12px;
      font-weight: 600;
      color: var(--tx2);
      letter-spacing: 0.02em;
      margin-bottom: 6px;
    }
    .od-lines {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 8px;
    }
    .od-line {
      display: grid;
      grid-template-columns: 44px minmax(0, 1fr) auto auto;
      align-items: center;
      gap: 10px;
    }
    .od-cover {
      width: 44px;
      height: 62px;
      object-fit: cover;
      border-radius: 4px;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
      background: var(--fill);
    }
    .od-cover-none {
      display: block;
    }
    .od-lt {
      display: grid;
      gap: 3px;
      justify-items: start;
      min-width: 0;
    }
    .od-badge {
      padding: 1px 8px;
      border-radius: 6px;
      background: var(--ink2);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
    }
    .od-title {
      font-size: 13px;
      line-height: 1.3;
    }
    .od-q {
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .od-sum {
      font-size: 13px;
      color: var(--tx2);
      font-variant-numeric: tabular-nums;
      text-align: right;
      white-space: nowrap;
    }
    .od-total {
      display: flex;
      justify-content: space-between;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--line);
      font-variant-numeric: tabular-nums;
    }
    .od-total b {
      font-size: 16px;
    }
    .od-sold {
      display: flex;
      gap: 6px 14px;
      flex-wrap: wrap;
      margin: 0;
      font-size: 14px;
      font-weight: 600;
    }
    .od-next {
      margin: 0;
      font-size: 13px;
      color: var(--tx2);
    }
    .od-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .od-bad {
      color: var(--rd) !important;
    }
    .od-card-link {
      margin-left: auto;
    }
    .od-step {
      margin: 14px 0 4px;
    }
    .od-find {
      display: flex;
      gap: 8px;
      margin: 10px 0;
    }
    .od-find input {
      flex: 1;
      min-width: 0;
    }
    .od-pupils {
      list-style: none;
      margin: 0 0 12px;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .od-pupils li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 10px;
      background: var(--row);
    }
    @media (max-width: 760px) {
      .od-body.od-two {
        grid-template-columns: minmax(0, 1fr);
      }
      .od-time {
        margin-left: 0;
        flex-basis: 100%;
      }
      .od-line {
        grid-template-columns: 40px minmax(0, 1fr) auto;
      }
      .od-cover {
        width: 40px;
        height: 56px;
      }
      .od-sum {
        grid-column: 2 / -1;
        text-align: left;
      }
      .od-card-link {
        margin-left: 0;
      }
    }
  `,
})
export class CrmOrdersPage {
  private readonly api = inject(ApiClient);
  private readonly crm = inject(CrmService);
  private readonly toast = inject(CrmToast);
  protected readonly x = inject(CrmText);

  protected readonly tabs = TABS;
  protected readonly kinds = KINDS;
  protected readonly fmtTs = fmtTs;
  protected readonly fmtPhone = fmtPhone;

  readonly orders = signal<Order[]>([]);
  readonly loading = signal(false);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);
  readonly busyId = signal<number | null>(null);
  readonly products = signal<CrmProduct[]>([]);
  readonly helpOpen = signal(false);
  readonly tab = signal<Tab>('open');
  readonly kind = signal<KindFilter>('all');
  readonly q = signal('');
  private readonly now = signal(Date.now());

  // The sell flow: pick or create the pupil, then the ordinary purchase modal.
  readonly selling = signal<View | null>(null);
  readonly buyer = signal<CrmStudent | null>(null);
  readonly query = signal('');
  readonly found = signal<CrmStudent[] | null>(null);
  readonly searching = signal(false);
  readonly findError = signal<string | null>(null);
  readonly creating = signal(false);
  readonly form = signal<StudentFormValue>(emptyStudentForm());
  readonly formBusy = signal(false);
  readonly formError = signal<string | null>(null);
  readonly existingId = signal<number | null>(null);
  private createId = newRequestId();

  readonly views = computed(() => this.orders().map(viewOf));

  /** Kind + search; the tab counts are taken after these, so a count is what the tab will show. */
  private readonly narrowed = computed(() => {
    const k = this.kind();
    const q = this.q().trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return this.views().filter((v) => {
      if (k !== 'all' && v.kind !== k) return false;
      if (!q) return true;
      if (v.haystack.includes(q)) return true;
      return qDigits.length >= 4 && v.digits.includes(qDigits);
    });
  });

  readonly shown = computed(() => {
    const t = this.tab();
    return this.narrowed().filter((v) => this.inTab(v, t));
  });

  readonly openBooks = computed(() => {
    const open = this.views().filter((v) => v.kind === 'book' && OPEN.includes(v.o.status));
    return {
      orders: open.length,
      copies: open.reduce((n, v) => n + v.copies, 0),
      total: open.reduce((n, v) => n + (v.total ?? 0), 0),
    };
  });

  constructor() {
    this.load();
    this.crm.products().subscribe({
      next: (p) => this.products.set(p),
      error: () => undefined,
    });
  }

  protected w(key: Word, ...args: (string | number)[]): string {
    let s: string = L[this.x.lang()][key];
    args.forEach((a, i) => (s = s.split('%' + (i + 1)).join(String(a))));
    return s;
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.get<Order[]>('/orders/inbox').subscribe({
      next: (o) => {
        this.orders.set(o);
        this.now.set(Date.now());
        this.loading.set(false);
        this.loaded.set(true);
      },
      error: (err) => {
        this.loading.set(false);
        this.error.set(crmError(err, this.w('load_err')));
      },
    });
  }

  private inTab(v: View, t: Tab): boolean {
    if (t === 'all') return true;
    if (t === 'open') return OPEN.includes(v.o.status);
    return v.o.status === t;
  }

  protected count(s: Status): number {
    return this.views().filter((v) => v.o.status === s).length;
  }

  protected tabCount(t: Tab): number {
    return this.narrowed().filter((v) => this.inTab(v, t)).length;
  }

  protected tabLabel(t: Tab): string {
    if (t === 'open') return this.w('t_open');
    if (t === 'all') return this.w('t_all');
    return this.statusLabel(t);
  }

  protected statusLabel(s: Status): string {
    return this.w(('s_' + s) as Word);
  }

  protected kindKey(k: KindFilter): Word {
    return ('k_' + k) as Word;
  }

  protected nextHint(s: Status): string {
    return this.w(('next_' + s) as Word);
  }

  protected field(v: View, k: string): string {
    return str(v.o.payload, k);
  }

  protected leadFrom(v: View): string {
    const p = v.o.payload;
    const src = str(p, 'utm_source') || str(p, 'source');
    const camp = str(p, 'utm_campaign');
    return camp ? src + ' / ' + camp : src;
  }

  protected saleAmount(v: View): string {
    const n = Number(v.o.sale_amount);
    return v.o.sale_amount && Number.isFinite(n) ? this.x.som(n) : '—';
  }

  protected prettyPhone(v: View): string {
    return v.digits.length === 12 && v.digits.startsWith('998') ? fmtPhone(v.digits) : v.phone;
  }

  protected ago(iso: string): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const min = Math.max(0, Math.floor((this.now() - t) / 60_000));
    if (min < 1) return this.w('ago_now');
    if (min < 60) return this.w('ago_min', min);
    const h = Math.floor(min / 60);
    if (h < 24) return this.w('ago_h', h);
    return this.w('ago_d', Math.floor(h / 24));
  }

  protected setStatus(v: View, status: 'in_process' | 'accepted' | 'rejected'): void {
    this.busyId.set(v.o.id);
    this.api.patch('/orders/inbox/' + v.o.id, { status }).subscribe({
      next: () => {
        this.busyId.set(null);
        this.toast.ok(this.w('upd_ok', v.o.id, this.statusLabel(status)));
        this.load();
      },
      error: (err) => {
        this.busyId.set(null);
        this.toast.err(crmError(err, this.w('upd_err')));
        this.load();
      },
    });
  }

  /** "Math 1 × 2 = 100 000 so'm · English 1 × 1 = 50 000 so'm · Jami 150 000 so'm (3 dona)". */
  protected summary(v: View): string {
    const head = '#' + v.o.id + ' · ' + (v.name || '—') + (v.phone ? ' · ' + this.prettyPhone(v) : '');
    if (!v.lines.length) {
      const need = this.field(v, 'need');
      return need ? head + ' · ' + need : head;
    }
    const parts = v.lines.map(
      (l) => (l.label || l.title) + ' × ' + l.qty + (l.price === null ? '' : ' = ' + this.x.som(l.qty * l.price)),
    );
    if (v.total !== null) parts.push(this.w('summary_total', this.x.som(v.total), v.copies));
    return head + '\n' + parts.join(' · ');
  }

  protected presetNote(v: View): string {
    if (v.kind === 'lead') return this.w('note_lead', v.o.id);
    if (v.kind === 'enquiry') return this.w('note_enquiry', v.o.id);
    const books = v.lines.map((l) => (l.label || l.title) + (l.qty > 1 ? ' ×' + l.qty : '')).join(', ');
    return this.w('note_book', v.o.id, books).slice(0, 500);
  }

  /** The books product whose name names the ordered book; else the first books product; else the modal's own default. */
  protected suggest(v: View): number | null {
    if (v.kind !== 'book') return null;
    const books = this.products().filter((p) => p.is_active && p.channel === 'books');
    if (!books.length) return null;
    if (v.lines.length === 1) {
      const l = v.lines[0]!;
      const needles = [l.label, l.title].filter(Boolean).map((s) => s.toLowerCase());
      const hit = books.find((p) => needles.some((n) => p.name.toLowerCase().includes(n)));
      if (hit) return hit.id;
    }
    return books[0]!.id;
  }

  protected openSell(v: View): void {
    this.selling.set(v);
    this.buyer.set(null);
    this.found.set(null);
    this.findError.set(null);
    this.creating.set(false);
    this.existingId.set(null);
    // A sale already started is retried for the same pupil, or the server refuses it.
    if (v.o.crm_student_id) {
      this.busyId.set(v.o.id);
      this.crm.profile(v.o.crm_student_id).subscribe({
        next: (p) => {
          this.busyId.set(null);
          this.buyer.set(p.student);
        },
        error: (err) => {
          this.busyId.set(null);
          this.findError.set(crmError(err, this.w('find_err')));
          this.query.set(v.digits || v.name);
          this.search();
        },
      });
      return;
    }
    this.query.set(v.digits.length >= 4 ? v.digits : v.name);
    if (this.query()) this.search();
  }

  protected search(): void {
    const q = this.query().trim();
    if (!q) return;
    this.searching.set(true);
    this.findError.set(null);
    this.crm.students({ search: q, page_size: 20 }).subscribe({
      next: (r) => {
        this.searching.set(false);
        this.found.set(r.items);
      },
      error: (err) => {
        this.searching.set(false);
        this.findError.set(crmError(err, this.w('find_err')));
      },
    });
  }

  protected startCreate(v: View): void {
    const f = emptyStudentForm();
    f.full_name = v.name;
    f.phone = v.digits.length === 12 && v.digits.startsWith('998') ? fmtPhone(v.digits) : v.phone;
    f.source = this.w('src');
    f.note = [v.address, v.notes].filter(Boolean).join(' · ').slice(0, 500);
    this.form.set(f);
    this.formError.set(null);
    this.existingId.set(null);
    this.createId = newRequestId();
    this.creating.set(true);
  }

  protected create(): void {
    const v = this.form();
    if (!v.full_name.trim()) {
      this.formError.set(this.w('name_required'));
      return;
    }
    this.formBusy.set(true);
    this.formError.set(null);
    this.existingId.set(null);
    this.crm.createStudent({ request_id: this.createId, ...studentFormBody(v, false) }).subscribe({
      next: ({ student }) => {
        this.formBusy.set(false);
        this.creating.set(false);
        this.toast.ok(this.x.t('student_created'));
        this.buyer.set(student);
      },
      error: (err) => {
        this.formBusy.set(false);
        const c = crmConflict(err);
        this.formError.set(c ? c.message : crmError(err, this.x.t('err_generic')));
        this.existingId.set(c?.existing_student_id ?? null);
        if (c) this.createId = newRequestId();
      },
    });
  }

  protected useExisting(): void {
    const id = this.existingId();
    if (!id) return;
    this.formBusy.set(true);
    this.crm.profile(id).subscribe({
      next: (p) => {
        this.formBusy.set(false);
        this.creating.set(false);
        this.buyer.set(p.student);
      },
      error: (err) => {
        this.formBusy.set(false);
        this.formError.set(crmError(err, this.x.t('err_generic')));
      },
    });
  }

  protected closeSell(): void {
    this.selling.set(null);
    this.buyer.set(null);
    this.load();
  }

  protected sold(v: View): void {
    this.toast.ok(this.w('sold_ok', v.o.id));
    this.selling.set(null);
    this.buyer.set(null);
    this.load();
  }
}

/** The book cart: what the API accepts, what it stores, and what the Kassa and the group see. */
import { describe, expect, test } from "bun:test";
import { BookOrderRequest } from "@sat/contracts";
import { storedOrder } from "../src/modules/orders/routes";
import { orderCopies } from "../src/modules/orders/inbox";
import { orderCard } from "../src/modules/reports/telegram";

const person = { first_name: "Demo", last_name: "Pupil", phone: "+998 90 000 00 01", address: "Samarqand, Urgut" };

describe("BookOrderRequest items", () => {
  test("a cart of known books with counts is accepted", () => {
    const r = BookOrderRequest.safeParse({ ...person, items: [{ book_id: "math_1", qty: 2 }, { book_id: "english_3", qty: 1 }] });
    expect(r.success).toBe(true);
  });

  test("unknown books, repeated books, zero and over-cap counts are refused", () => {
    for (const items of [
      [{ book_id: "math_9", qty: 1 }],
      [{ book_id: "math_1", qty: 1 }, { book_id: "math_1", qty: 2 }],
      [{ book_id: "math_1", qty: 0 }],
      [{ book_id: "math_1", qty: 21 }],
      [{ book_id: "math_1", qty: 1.5 }],
      [],
    ]) {
      expect(BookOrderRequest.safeParse({ ...person, items }).success).toBe(false);
    }
  });

  test("the old single-book shape still parses, with no items", () => {
    const r = BookOrderRequest.parse({ ...person, book_title: "Foundation Digital SAT Math — Part 1" });
    expect(r.items).toBeUndefined();
  });
});

describe("storedOrder", () => {
  test("prices the cart from the catalogue and rewrites book_title from it", () => {
    const stored = storedOrder(
      BookOrderRequest.parse({ ...person, book_title: "whatever the client said", items: [{ book_id: "math_2", qty: 3 }, { book_id: "english_1", qty: 1 }] }),
    );
    expect(stored.total_uzs).toBe(200_000);
    expect(stored.items).toEqual([
      { book_id: "math_2", qty: 3, label: "Math 2", title: "Foundation Digital SAT Math — Part 2", price_uzs: 50_000 },
      { book_id: "english_1", qty: 1, label: "English 1", title: "Foundation Digital SAT English — Part 1", price_uzs: 50_000 },
    ]);
    expect(stored.book_title).toBe("Foundation Digital SAT Math — Part 2 ×3; Foundation Digital SAT English — Part 1");
  });

  test("a client cannot set its own prices or totals", () => {
    const body = { ...person, items: [{ book_id: "math_1", qty: 1, price_uzs: 1 }], total_uzs: 1 };
    const stored = storedOrder(BookOrderRequest.parse(body));
    expect(stored.total_uzs).toBe(50_000);
    expect((stored.items as { price_uzs: number }[])[0]!.price_uzs).toBe(50_000);
  });

  test("an order without a cart is stored as it came", () => {
    const stored = storedOrder(BookOrderRequest.parse({ ...person, book_title: "Foundation Digital SAT Math — Part 4" }));
    expect(stored.book_title).toBe("Foundation Digital SAT Math — Part 4");
    expect("items" in stored).toBe(false);
    expect("total_uzs" in stored).toBe(false);
  });
});

describe("orderCopies", () => {
  test("adds up every line, from an object or the JSON text Postgres returns", () => {
    const payload = { items: [{ book_id: "math_1", qty: 2 }, { book_id: "math_3", qty: 5 }] };
    expect(orderCopies(payload)).toBe(7);
    expect(orderCopies(JSON.stringify(payload))).toBe(7);
  });

  test("anything without a cart, or a garbled one, counts as no copies", () => {
    expect(orderCopies({ book_title: "x" })).toBe(0);
    expect(orderCopies(null)).toBe(0);
    expect(orderCopies("{not json")).toBe(0);
    expect(orderCopies({ items: [{ qty: -1 }, { qty: "x" }, { qty: 1.5 }] })).toBe(0);
  });
});

describe("orderCard", () => {
  test("a cart order lists every book, its count, the line sum and the total", () => {
    const payload = storedOrder(BookOrderRequest.parse({ ...person, notes: "after 18:00", items: [{ book_id: "math_1", qty: 2 }, { book_id: "english_2", qty: 1 }] }));
    // Sums are grouped with a no-break space so Telegram never wraps "100 000".
    const card = orderCard({ id: 41, payload, status: "new", at: "21 Nov, 14:05" }).replace(/[  ]/g, " ");
    expect(card).toContain("YANGI KITOB BUYURTMASI</b> · #41");
    expect(card).toContain("(3 dona)");
    expect(card).toContain("<b>Math 1</b> × 2 = 100 000 so'm");
    expect(card).toContain("<b>English 2</b>");
    expect(card).toContain("Jami: 150 000 so'm");
    expect(card).toContain("Izoh: after 18:00");
  });

  test("what a visitor typed is escaped", () => {
    const payload = storedOrder(BookOrderRequest.parse({ ...person, first_name: "<b>x</b>", address: "a & b", items: [{ book_id: "math_1", qty: 1 }] }));
    const card = orderCard({ id: 42, payload, status: "new" });
    expect(card).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(card).toContain("a &amp; b");
  });

  test("an order from before the cart still shows its single title", () => {
    const card = orderCard({ id: 7, payload: { ...person, book_title: "Foundation Digital SAT English — Part 1" }, status: "accepted" });
    expect(card).toContain("Kitob: Foundation Digital SAT English — Part 1");
    expect(card).not.toContain("Jami");
  });
});

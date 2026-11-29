/**
 * The tutor and Domla without a database or a provider: how a question is written out for the
 * model (figures as their spec, tables as rows, photos as markers), how the assistant's answer is
 * read, how history is trimmed, and how a call survives a busy or failing model. `fetch` is
 * replaced for the provider tests and the settings point at an address that does not exist, so
 * nothing here can reach a real AI provider.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { figureImgTag, renderFigure, type FigureOk } from "@sat/contracts/figures";
import { settings } from "../src/config";
import { looksLikeCode, plainReply, replyLanguage, stripMarkup } from "../src/modules/aiChat/plainReply";
import { questionBlock } from "../src/modules/aiChat/questionContext";
import {
  BOOKS_TELEGRAM_URL,
  aiAssistant,
  aiChat,
  buildAssistantSystemPrompt,
  buildSystemPrompt,
  clearAnswerCache,
  parseAssistantReply,
  trimHistory,
} from "../src/modules/aiChat/service";

function figure(spec: unknown): FigureOk {
  const r = renderFigure(spec);
  if (!r.ok) throw new Error(r.error);
  return r;
}

const GRAPH = { type: "graph", x: { min: 0, max: 10, step: 1 }, y: { min: 0, max: 10, step: 1 }, points: [[1, 2]] };

describe("questionBlock", () => {
  test("a drawn figure in the question reads as its spec, not as base64", () => {
    const f = figure(GRAPH);
    const text = questionBlock({ question_text: `<p>The graph is shown.</p>${figureImgTag(f)}` });
    expect(text).toContain('[figure: {"type":"graph"');
    expect(text).toContain('"points":[[1,2]]');
    expect(text).not.toContain("base64");
    expect(text.length).toBeLessThan(f.dataUrl.length);
  });

  test("a figure as an answer choice or as the question's picture reads as its spec", () => {
    const f = figure(GRAPH);
    const text = questionBlock({
      question_text: "Which graph?",
      question_image_url: f.dataUrl,
      options: [
        { id: "A", text: "", image_url: f.dataUrl },
        { id: "B", text: "None of these", image_url: null },
      ],
    });
    expect(text).toContain('Picture with the question: [figure: {"type":"graph"');
    expect(text).toContain('  A) [figure: {"type":"graph"');
    expect(text).toContain("  B) None of these");
    expect(text).not.toContain("base64");
  });

  test("a table reads as rows, a photo as a marker the model is told it cannot see", () => {
    const text = questionBlock({
      question_text:
        "<p>Use the table.</p><table><thead><tr><th>x</th><th>y</th></tr></thead>" +
        "<tbody><tr><td>1</td><td>4</td></tr><tr><td>2</td><td>7</td></tr></tbody></table>" +
        '<p><img src="https://example.com/a.png" alt=""></p>',
      question_image_url: "photo",
    });
    expect(text).toContain("x | y");
    expect(text).toContain("1 | 4");
    expect(text).toContain("2 | 7");
    expect(text).toContain("[picture]");
    expect(text).toContain("Picture with the question: [picture]");
    expect(text).not.toContain("<table");
    expect(text).not.toContain("example.com");
  });

  test("an unknown result is not called wrong, and a blank answer is said to be blank", () => {
    const unknown = questionBlock({ question_text: "Q", user_answer: "B", is_correct: null });
    expect(unknown).toContain("Student answered: B");
    expect(unknown).not.toContain("incorrect");

    expect(questionBlock({ question_text: "Q", user_answer: "B", is_correct: false })).toContain(
      "Student answered: B (incorrect)",
    );
    expect(questionBlock({ question_text: "Q", user_answer: "", is_correct: false })).toContain(
      "Student answered: nothing (left it blank)",
    );
  });

  test("every part is capped", () => {
    const text = questionBlock({
      question_text: "q".repeat(10_000),
      passage_content: `<p>${"p".repeat(10_000)}</p>`,
      explanation: "e".repeat(10_000),
      correct_answer: ["A"],
      domain: "information_and_ideas",
    });
    expect(text.length).toBeLessThan(3000 + 3000 + 1500 + 300);
    expect(text).toContain("Domain: Information And Ideas");
    expect(text).toContain("Correct answer: A");
  });
});

describe("parseAssistantReply", () => {
  test("plain JSON, JSON in a fence, JSON after a sentence", () => {
    const json = '{"reply": "Open the question bank.", "actions": [{"label": "Drills", "url": "/questions"}]}';
    for (const raw of [json, "```json\n" + json + "\n```", `Sure! ${json}`]) {
      expect(parseAssistantReply(raw, false)).toEqual({
        reply: "Open the question bank.",
        actions: [{ label: "Drills", url: "/questions" }],
      });
    }
  });

  test("JSON cut off mid-reply is read up to the cut, never shown raw", () => {
    const r = parseAssistantReply('{"reply": "Vocabulary is on the \\"Words\\" page and', false);
    expect(r.reply).toBe('Vocabulary is on the "Words" page and');
    expect(r.actions).toEqual([]);
  });

  test("prose is the reply; an empty answer gets a short apology", () => {
    expect(parseAssistantReply("Go to your dashboard.", false)).toEqual({ reply: "Go to your dashboard.", actions: [] });
    expect(parseAssistantReply('{"actions": []}', false).reply).toContain("Sorry");
    expect(parseAssistantReply("{", false).reply).toContain("Sorry");
  });

  test("bad buttons are dropped, not fatal", () => {
    const r = parseAssistantReply(
      JSON.stringify({
        reply: "ok",
        actions: [
          null,
          "x",
          { label: 1, url: "/courses" },
          { label: "Tests", url: "/tests" },
          { label: "Drills", url: "/drills" },
          { label: "Evil", url: "javascript:alert(1)" },
          { label: "Mocks", url: "/mock-exams" },
          { label: "Books", url: BOOKS_TELEGRAM_URL },
        ],
      }),
      false,
    );
    expect(r.actions).toEqual([
      { label: "Mocks", url: "/mock-exams" },
      { label: "Books", url: BOOKS_TELEGRAM_URL },
    ]);
    expect(parseAssistantReply('{"reply": "ok", "actions": null}', false).actions).toEqual([]);
  });

  test("the app and the website each get only their own paths", () => {
    const raw = JSON.stringify({
      reply: "ok",
      actions: [
        { label: "Words", url: "/vocab" },
        { label: "Words", url: "/vocabulary" },
      ],
    });
    expect(parseAssistantReply(raw, true).actions.map((a) => a.url)).toEqual(["/vocab"]);
    expect(parseAssistantReply(raw, false).actions.map((a) => a.url)).toEqual(["/vocabulary"]);
  });
});

/** What Domla sent on the live site when a student asked for a program "(SAT QUESTION)". */
const SCREENSHOT_REPLY =
  "Here's a quick recursive example that prints 3, 2, 1 and then repeats until a counter reaches 3:\n\n" +
  "```python\ncount = 0\n\ndef countdown(n):\n    if n == 0:\n        return\n    print(n)\n    countdown(n-1)\n\n" +
  "def repeat(limit):\n    global count\n    if count == limit:\n        return\n    countdown(3)\n    count += 1\n" +
  "    repeat(limit)\n\nrepeat(3)  # prints 3 2 1 three times\n```";

describe("plainReply", () => {
  test("a program is never shown: the screenshot's reply becomes one sentence about the SAT", () => {
    const ask = "write a program recursion 3 2 1 and then go make base and repeating part(SAT QUESTION)";
    const r = parseAssistantReply(JSON.stringify({ reply: SCREENSHOT_REPLY, actions: [] }), false, ask);
    expect(r.reply).toContain("only help with the SAT");
    expect(r.reply).not.toContain("```");
    expect(r.reply).not.toContain("def ");
    // Also when the model skipped the JSON and sent the program as prose.
    expect(parseAssistantReply(SCREENSHOT_REPLY, false, ask).reply).toContain("only help with the SAT");
  });

  test("code is caught inline, fenced without a language, and as bare lines", () => {
    expect(looksLikeCode("You can write for i in range(3,0,-1): print(i).")).toBe(true);
    expect(looksLikeCode("Like this:\n```\nfunction f(n) {\n  return n\n}\n```")).toBe(true);
    expect(looksLikeCode("for i in items:\n    total += i")).toBe(true);
    expect(looksLikeCode("```js\nlet x = 1\n```")).toBe(true);
  });

  test("SAT answers are not mistaken for code", () => {
    for (const ok of [
      "1. Subtract 3 from both sides: 2x = 4.\n2. Divide both sides by 2: x = 2.\nSo the answer is B.",
      "If x = 3, then f(x) = 2x + 1 = 7, so choice C is right.",
      "The function f is defined by f(x) = x^2 - 4. Return to the graph: it crosses the x-axis at 2.",
      "The passage says the results were mixed, so the claim in choice A goes too far.",
      "It costs $5 and then $10 more, so 2 * 3 * 4 = 24 is not the point here.",
    ]) {
      expect(looksLikeCode(ok)).toBe(false);
      expect(plainReply(ok, "tutor", "why?")).toBe(ok);
    }
  });

  test("the refusal is in the student's language, and the tutor's names the question", () => {
    expect(replyLanguage("menga dastur yozib bering")).toBe("uz");
    expect(replyLanguage("bu savol nega bunday?")).toBe("uz");
    expect(replyLanguage("напиши программу")).toBe("ru");
    expect(replyLanguage("ҳисоблаб беринг")).toBe("uz");
    expect(replyLanguage("write the dog's program")).toBe("en");
    expect(replyLanguage("at 5 o'clock")).toBe("en");
    expect(plainReply("print(1)", "assistant", "kod yozib ber")).toContain("faqat SAT");
    expect(plainReply("print(1)", "assistant", "напиши код")).toContain("только с SAT");
    expect(plainReply("print(1)", "tutor", "write code")).toContain("this SAT question");
  });

  test("Markdown and LaTeX come out as plain text", () => {
    expect(stripMarkup("**Mock Exams** are on `/mock-exams`.\n# Tip\n* Do one a week.\n- And *review* it.")).toBe(
      "Mock Exams are on /mock-exams.\nTip\n- Do one a week.\n- And review it.",
    );
    expect(stripMarkup("So \\(x = \\frac{3}{4}\\) and $y \\le \\sqrt{2}$, with \\frac{x+1}{2}.")).toBe(
      "So x = 3/4 and y ≤ sqrt(2), with (x+1)/2.",
    );
    expect(stripMarkup("Try [Mock Exams](/mock-exams) next.")).toBe("Try Mock Exams next.");
    expect(stripMarkup("Steps:\n```\n2x = 4\nx = 2\n```")).toBe("Steps:\n\n2x = 4\nx = 2");
  });

  test("the tutor's reply goes through it too, cached answer included", async () => {
    for (const k of ["ai_api_key", "ai_base_url", "ai_model", "ai_fallback_model"]) saved[k] = mutable[k]!;
    Object.assign(mutable, { ai_api_key: "test-key", ai_base_url: "http://ai.invalid/v1", ai_model: "m", ai_fallback_model: "" });
    try {
      fakeProvider([answer("**Choice B** is right because \\(2x = 4\\).")]);
      expect(await aiChat("Q-plain", [{ role: "user", content: "why?" }])).toBe("Choice B is right because 2x = 4.");
      fakeProvider([answer("```python\nprint(3)\n```")]);
      expect(await aiChat("Q-code", [{ role: "user", content: "write python" }])).toContain("this SAT question");
    } finally {
      globalThis.fetch = realFetch;
      clearAnswerCache();
      for (const [k, v] of Object.entries(saved)) mutable[k] = v;
    }
  });
});

describe("prompts", () => {
  test("the website prompt names only routes the Angular app has", () => {
    const prompt = buildAssistantSystemPrompt("/dashboard");
    for (const dead of ["/tests ", "/drills", "/insights", "/daily-drill", "/#books", "/vocab "]) {
      expect(prompt).not.toContain(dead);
    }
    for (const live of ["/mock-exams", "/questions", "/vocabulary", "/math-vocab", BOOKS_TELEGRAM_URL]) {
      expect(prompt).toContain(live);
    }
  });

  test("both Domla prompts and the tutor's refuse anything that is not the SAT, code above all", () => {
    for (const path of ["/dashboard", "mobile/courses"]) {
      const prompt = buildAssistantSystemPrompt(path);
      expect(prompt).toContain("Help ONLY with the SAT");
      expect(prompt).toContain("never write code");
    }
    expect(buildSystemPrompt({ question_text: "q" })).toContain("Never write code");
  });

  test("the app prompt has no website paths in its button list", () => {
    const prompt = buildAssistantSystemPrompt("mobile/courses");
    expect(prompt).not.toContain("/tests");
    expect(prompt).not.toContain("/drills");
    expect(prompt).toContain("/vocab");
  });
});

describe("trimHistory", () => {
  test("drops the client's own error notices, starts with the student, merges same-side turns", () => {
    const out = trimHistory([
      { role: "assistant", content: "Hi! Ask me anything." },
      { role: "user", content: "Why is it B?" },
      { role: "assistant", content: "Something went wrong. Please try again." },
      { role: "user", content: "Why is it B??" },
    ]);
    expect(out).toEqual([{ role: "user", content: "Why is it B?\n\nWhy is it B??" }]);
  });

  test("keeps the last ten, caps the old ones, never cuts the newest", () => {
    const long = "x".repeat(5000);
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `${i} ${long}`,
    }));
    const out = trimHistory(history);
    expect(out.length).toBeLessThanOrEqual(10);
    expect(out[0]!.role).toBe("user");
    expect(out[out.length - 1]!.content).toBe(`29 ${long}`);
    expect(out[0]!.content.length).toBeLessThan(1600);
  });
});

// ---------------------------------------------------------------------------------------------
// The provider call, against a fake fetch
// ---------------------------------------------------------------------------------------------

type Reply = { status?: number; body?: unknown; text?: string } | Error;

const mutable = settings as unknown as Record<string, string>;
const saved: Record<string, string> = {};
const realFetch = globalThis.fetch;
let calls: Array<Record<string, unknown>> = [];

function fakeProvider(replies: Reply[]) {
  calls = [];
  const queue = [...replies];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const next = queue.shift() ?? new Error("no more replies");
    if (next instanceof Error) throw next;
    const text = next.text ?? JSON.stringify(next.body);
    return new Response(text, { status: next.status ?? 200 });
  }) as typeof fetch;
}

const answer = (content: unknown, finish = "stop") => ({
  body: { choices: [{ message: { content }, finish_reason: finish }] },
});

describe("calling the provider", () => {
  beforeAll(() => {
    for (const k of ["ai_api_key", "ai_base_url", "ai_model", "ai_fallback_model"]) saved[k] = mutable[k]!;
    mutable["ai_api_key"] = "test-key";
    mutable["ai_base_url"] = "http://ai.invalid/v1";
    mutable["ai_model"] = "main-model";
    mutable["ai_fallback_model"] = "";
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    mutable["ai_fallback_model"] = "";
    clearAnswerCache();
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) mutable[k] = v;
  });

  const ask = (message: string, system = "SYSTEM") => aiChat(system, [{ role: "user", content: message }]);

  test("a busy model gets a second try", async () => {
    fakeProvider([{ status: 503, text: "overloaded" }, answer("Because 2 + 2 = 4.")]);
    expect(await ask("why?")).toBe("Because 2 + 2 = 4.");
    expect(calls.length).toBe(2);
    expect(calls.map((c) => c["model"])).toEqual(["main-model", "main-model"]);
    expect(calls[0]!["temperature"]).toBe(0.2);
  });

  test("an empty reply or a non-JSON body counts as a failure worth retrying", async () => {
    fakeProvider([answer(""), answer("Fine now.")]);
    expect(await ask("one")).toBe("Fine now.");
    fakeProvider([{ text: "<html>gateway</html>" }, answer("Fine again.")]);
    expect(await ask("two")).toBe("Fine again.");
  });

  test("content sent as text parts is joined", async () => {
    fakeProvider([answer([{ type: "text", text: "Part one. " }, { type: "text", text: "Part two." }])]);
    expect(await ask("parts")).toBe("Part one. Part two.");
  });

  test("after two failures the fallback model answers", async () => {
    mutable["ai_fallback_model"] = "cheap-model";
    fakeProvider([{ status: 429 }, { status: 429 }, answer("From the fallback.")]);
    expect(await ask("fallback")).toBe("From the fallback.");
    expect(calls.map((c) => c["model"])).toEqual(["main-model", "main-model", "cheap-model"]);
  });

  test("a request the provider refuses is not retried on the same model", async () => {
    fakeProvider([{ status: 401, text: "bad key" }]);
    await expect(ask("auth")).rejects.toThrow("HTTP 401");
    expect(calls.length).toBe(1);
  });

  test("everything failing throws, which the route turns into its 502", async () => {
    fakeProvider([new TypeError("fetch failed"), new TypeError("fetch failed")]);
    await expect(ask("down")).rejects.toThrow("network error");
    expect(calls.length).toBe(2);
  });

  test("a reply cut off at max_tokens ends on its last whole sentence", async () => {
    const body = "First step is clear. Second step is also clear. Third step is half wri";
    fakeProvider([answer(body, "length")]);
    expect(await ask("cut")).toBe("First step is clear. Second step is also clear.");
  });

  test("a question's first message is answered once for everyone; a follow-up is not cached", async () => {
    fakeProvider([answer("Cached answer.")]);
    expect(await ask("Why is my answer wrong?", "Q7")).toBe("Cached answer.");
    expect(await ask("Why is my answer wrong?", "Q7")).toBe("Cached answer.");
    expect(calls.length).toBe(1);

    fakeProvider([answer("A."), answer("B.")]);
    const history = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      { role: "user", content: "and?" },
    ];
    await aiChat("Q8", history);
    await aiChat("Q8", history);
    expect(calls.length).toBe(2);
  });

  test("the assistant asks for JSON, and asks again without it when that is refused", async () => {
    fakeProvider([
      { status: 400, text: '{"error": "response_format is not supported by this model"}' },
      answer('{"reply": "Try the question bank.", "actions": [{"label": "Drills", "url": "/questions"}]}'),
    ]);
    const out = await aiAssistant("SYSTEM", [{ role: "user", content: "practice?" }], { mobile: false });
    expect(out).toEqual({ reply: "Try the question bank.", actions: [{ label: "Drills", url: "/questions" }] });
    expect(calls[0]!["response_format"]).toEqual({ type: "json_object" });
    expect(calls[1]!["response_format"]).toBeUndefined();
  });
});

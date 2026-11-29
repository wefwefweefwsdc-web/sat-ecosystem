/** Localhost development screenshots only. These are invented demonstration records. */
import api from "../lib/axios";
import { useAuthStore } from "../store/auth";
export async function startPreview() {
  const user = {
    id: 999001,
    email: "demo@example.test",
    full_name: "Aziza Demo",
    phone: null,
    role: "student" as const,
    is_active: true,
    personal_code: "DEMO",
    subscription_plan: "basic",
  };
  const courses = [
    {
      id: 1,
      title: "SAT English",
      description: "Read with purpose. Write with confidence.",
      cover_color: "#164e41",
      cover_image_url: null,
      order_index: 0,
      is_published: true,
      topic_count: 12,
    },
    {
      id: 2,
      title: "SAT Math",
      description: "Build your toolkit, one idea at a time.",
      cover_color: "#4c3b75",
      cover_image_url: null,
      order_index: 1,
      is_published: true,
      topic_count: 15,
    },
  ];
  const topics = [
    {
      id: 11,
      course_id: 1,
      title: "Words in context",
      description: "Understand meaning through context.",
      order_index: 0,
      lesson_count: 3,
      pool_count: 12,
      is_accessible: true,
      is_paywall_locked: false,
    },
    {
      id: 12,
      course_id: 1,
      title: "Central ideas & details",
      description: "Find what matters most.",
      order_index: 1,
      lesson_count: 4,
      pool_count: 18,
      is_accessible: true,
      is_paywall_locked: false,
    },
    {
      id: 13,
      course_id: 1,
      title: "Craft & structure",
      description: "Notice how writers build an argument.",
      order_index: 2,
      lesson_count: 3,
      pool_count: 15,
      is_accessible: false,
      is_paywall_locked: false,
    },
  ];
  const books = [
    {
      id: 1,
      title: "Essential SAT Words",
      description: "The words that make a difference.",
      cover_color: "#164e41",
      order_index: 0,
      is_published: true,
      set_count: 24,
      created_at: "",
    },
    {
      id: 2,
      title: "Read with Confidence",
      description: "Go beyond memorization.",
      cover_color: "#4c3b75",
      order_index: 1,
      is_published: true,
      set_count: 16,
      created_at: "",
    },
  ];
  const sets = [
    {
      id: 101,
      book_id: 1,
      title: "Precision & meaning",
      order_index: 0,
      word_count: 4,
      created_at: "",
    },
  ];
  const words = [
    [
      "lucid",
      "Expressed clearly; easy to understand.",
      "Her lucid explanation made the problem feel simple.",
    ],
    [
      "infer",
      "Reach a conclusion from evidence.",
      "We can infer the purpose from the final paragraph.",
    ],
    [
      "concise",
      "Giving information clearly in few words.",
      "A concise answer can still be complete.",
    ],
    [
      "subtle",
      "Not immediately obvious or easy to notice.",
      "Look for a subtle shift in the tone of the author.",
    ],
  ].map((w, i) => ({
    id: i + 1,
    set_id: 101,
    word: w[0],
    definition: w[1],
    example_sentence: w[2],
    part_of_speech: i === 1 ? "verb" : "adjective",
    order_index: i,
  }));
  const units = [
    {
      id: 1,
      title: "Algebra essentials",
      order_index: 0,
      word_count: 16,
      best_score: 85,
      is_unlocked: true,
    },
    {
      id: 2,
      title: "Geometry vocabulary",
      order_index: 1,
      word_count: 12,
      best_score: null,
      is_unlocked: true,
    },
  ];
  api.defaults.adapter = async (config) => {
    const path = (config.url ?? "").split("?")[0];
    let data: unknown;
    if (path === "/auth/me") data = user;
    else if (path === "/courses") data = courses;
    else if (/^\/courses\/\d+$/.test(path))
      data = {
        ...courses.find((c) => c.id === Number(path.split("/")[2])),
        topics,
        is_enrolled: true,
      };
    else if (/^\/courses\/\d+\/topics\/\d+$/.test(path))
      data = {
        ...topics[0],
        lessons: [
          {
            id: 111,
            topic_id: 11,
            title: "How context changes meaning",
            video_url: null,
            description:
              "Pause. Read the surrounding sentence. Then explain the meaning in your own words.",
            duration_minutes: 7,
            order_index: 0,
            is_published: true,
            is_locked: false,
            is_completed: false,
            is_accessible: true,
          },
        ],
      };
    else if (path.includes("/complete")) data = { ok: true };
    else if (path === "/vocabulary/books") data = books;
    else if (path === "/vocabulary/books/1") data = { ...books[0], sets };
    else if (path === "/vocabulary/sets/101") data = { ...sets[0], words };
    else if (path === "/math-vocab/units") data = units;
    else if (path === "/math-vocab/units/1") data = { ...units[0], words };
    else if (path === "/analytics/notifications")
      data = { notifications: [], unread_count: 0 };
    else if (path === "/telegram/status") data = { connected: false };
    else if (path === "/groups/my") data = [];
    else throw new Error("No local preview fixture for " + path);
    return { data, status: 200, statusText: "OK", headers: {}, config };
  };
  await useAuthStore.getState().setAuth(user, "local-preview-only");
}

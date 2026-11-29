import { useEffect } from "react";
import { create } from "zustand";
import { storage } from "../lib/secureStore";
import { useAuthStore } from "./auth";

export interface RevisionVisit {
  title: string;
  route: string;
  kind: "words" | "math" | "lesson";
  at: number;
}
interface RevisionState {
  owner: number | null;
  recent: RevisionVisit[];
  load: (owner: number) => Promise<void>;
  visit: (owner: number, item: Omit<RevisionVisit, "at">) => void;
}
let loadSequence = 0;
export const useRevisionStore = create<RevisionState>((set, get) => ({
  owner: null,
  recent: [],
  load: async (owner) => {
    if (get().owner === owner) return;
    const sequence = ++loadSequence;
    set({ owner, recent: [] });
    try {
      const data: unknown = JSON.parse(
        (await storage.getItem(`revision.v1.${owner}`)) || "[]",
      );
      if (sequence !== loadSequence || get().owner !== owner) return;
      const recent = Array.isArray(data)
        ? data
            .filter(
              (v): v is RevisionVisit =>
                typeof v?.title === "string" &&
                typeof v?.route === "string" &&
                /^\/\(student\)\/(vocab|math-vocab|courses)\//.test(v.route) &&
                typeof v?.at === "number" &&
                ["words", "math", "lesson"].includes(v.kind),
            )
            .slice(0, 5)
        : [];
      set({ recent });
    } catch {
      /* Session-only history still works when local storage is unavailable. */
    }
  },
  visit: (owner, item) => {
    if (useAuthStore.getState().user?.id !== owner) return;
    if (get().owner !== owner) {
      void get()
        .load(owner)
        .then(() => get().visit(owner, item));
      return;
    }
    const recent = [
      { ...item, title: item.title.slice(0, 100), at: Date.now() },
      ...get().recent.filter((v) => v.route !== item.route),
    ].slice(0, 5);
    set({ recent });
    void storage
      .setItem(`revision.v1.${owner}`, JSON.stringify(recent))
      .catch(() => {});
  },
}));

export function useRevisionVisit(
  title: string | undefined,
  route: string,
  kind: RevisionVisit["kind"],
) {
  const owner = useAuthStore((s) => s.user?.id);
  useEffect(() => {
    if (owner && title)
      useRevisionStore.getState().visit(owner, { title, route, kind });
  }, [owner, title, route, kind]);
}

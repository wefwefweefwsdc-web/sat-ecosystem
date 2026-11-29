import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import Constants from "expo-constants";
import api from "./axios";
import { useAuthStore } from "../store/auth";
export function useClientHeartbeat() {
  const id = useAuthStore((s) => s.user?.id);
  useEffect(() => {
    if (!id || !["ios", "android"].includes(Platform.OS)) return;
    const version = Constants.expoConfig?.version ?? "unknown";
    const beat = () => {
      if (AppState.currentState === "active")
        void api
          .post("/operations/heartbeat", { platform: Platform.OS, version })
          .catch(() => {});
    };
    beat();
    const timer = setInterval(beat, 5 * 60 * 1000);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") beat();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [id]);
}

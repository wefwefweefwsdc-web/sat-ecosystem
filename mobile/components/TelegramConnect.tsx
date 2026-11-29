import { useEffect, useState } from "react";
import {
  AppState,
  View,
  Text,
  TouchableOpacity,
  Linking,
  StyleSheet,
  ActivityIndicator,
} from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Send, CheckCircle2 } from "lucide-react-native";
import api from "../lib/axios";
import { useAuthStore } from "../store/auth";
import { useColors } from "../lib/useColors";

export function TelegramConnect() {
  const C = useColors();
  const userId = useAuthStore((s) => s.user?.id);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const status = useQuery({
    queryKey: ["telegram-status", userId],
    queryFn: () =>
      api.get<{ connected: boolean }>("/telegram/status").then((r) => r.data),
    enabled: !!userId,
  });
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void status.refetch();
    });
    return () => sub.remove();
  }, [userId]);
  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post<{ code: string }>(
        "/telegram/connect/request",
      );
      setCode(data.code);
      await Linking.openURL(
        "https://t.me/aidomla_bot?start=" + encodeURIComponent(data.code),
      );
    } catch {
      setError("Could not open Telegram. Try again or use the code below.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: C.surface, borderColor: C.border },
      ]}
    >
      <View style={styles.row}>
        {status.data?.connected ? (
          <CheckCircle2 size={21} color="#238164" />
        ) : (
          <Send size={21} color={C.accent} />
        )}
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: C.text }]}>
            {status.data?.connected
              ? "Telegram connected"
              : "Keep your study circle close"}
          </Text>
          <Text style={[styles.detail, { color: C.textSub }]}>
            {status.data?.connected
              ? "Your account is ready for updates."
              : "Connect for announcements and account updates."}
          </Text>
        </View>
      </View>
      {!status.data?.connected && (
        <TouchableOpacity
          accessibilityRole="button"
          disabled={busy}
          onPress={() => void connect()}
          style={[styles.button, { backgroundColor: C.accentSoft }]}
        >
          {busy ? (
            <ActivityIndicator color={C.accent} />
          ) : (
            <Text style={[styles.buttonText, { color: C.accent }]}>
              Connect Telegram
            </Text>
          )}
        </TouchableOpacity>
      )}
      {!!code && !status.data?.connected && (
        <TouchableOpacity onPress={() => void status.refetch()}>
          <Text style={[styles.detail, { color: C.textSub }]}>
            Code: {code} (10 minutes). Connected? Tap to check.
          </Text>
        </TouchableOpacity>
      )}
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={{ color: "#c24141", fontSize: 12 }}
        >
          {error}
        </Text>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 20, padding: 18, gap: 13 },
  row: { flexDirection: "row", gap: 13, alignItems: "center" },
  title: { fontSize: 14, fontWeight: "700" },
  detail: { fontSize: 11, lineHeight: 18, marginTop: 4 },
  button: { borderRadius: 11, padding: 11, alignItems: "center" },
  buttonText: { fontSize: 12, fontWeight: "700" },
});

import { useEffect, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  AppState,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import api from "../lib/axios";
import { storage } from "../lib/secureStore";
import { validPaymeRedirect } from "../lib/paymentPolicy";
import { authService } from "../services/auth";
import { useAuthStore } from "../store/auth";
import { useColors } from "../lib/useColors";

interface Checkout {
  order_id: number;
  redirect_url: string;
  amount_som: number;
}
/** This component is reachable only in the direct-distribution Android build. */
export function PaymePlan() {
  const C = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const user = useAuthStore((s) => s.user);
  const [price, setPrice] = useState<number | null>(null);
  const [available, setAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Checkout | null>(null);
  const [message, setMessage] = useState("");
  const key = `payme.pending.${user?.id}`;
  useEffect(() => {
    let alive = true;
    Promise.all([
      api.get("/payments/status"),
      api.get("/payments/prices"),
      storage.getItem(key),
    ])
      .then(([status, prices, saved]) => {
        if (!alive) return;
        setAvailable(status.data.payme_available);
        setPrice(prices.data.basic);
        if (saved) {
          try {
            const value = JSON.parse(saved);
            if (
              Number.isInteger(value.order_id) &&
              value.order_id > 0 &&
              validPaymeRedirect(value.redirect_url)
            )
              setPending(value);
          } catch {}
        }
      })
      .catch(() => {
        if (alive)
          setMessage(
            "Could not load payment options. Please reopen this screen.",
          );
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [key]);
  const check = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const { data } = await api.get<{ status: string }>(
        `/payments/orders/${pending.order_id}`,
      );
      if (data.status === "paid") {
        const me = await authService.me();
        await useAuthStore.getState().setUser(me);
        await storage.removeItem(key);
        setPending(null);
        setMessage(
          "Payment confirmed by the server. Your account has been refreshed.",
        );
      } else if (data.status === "cancelled" || data.status === "expired") {
        await storage.removeItem(key);
        setPending(null);
        setMessage(
          "This payment was cancelled or expired. You can start a new checkout.",
        );
      } else {
        setMessage(
          "Payment is not confirmed yet. Complete it in Payme, then check again.",
        );
      }
    } catch {
      setMessage(
        "Could not check payment. Do not pay again; retry this check.",
      );
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active" && pending) void check();
    });
    return () => sub.remove();
  }, [pending, busy]);
  const pay = async () => {
    if (busy || !available) return;
    setBusy(true);
    setMessage("");
    try {
      let order = pending;
      if (!order) {
        order = (
          await api.post<Checkout>("/payments/create", { tier: "basic" })
        ).data;
        if (!validPaymeRedirect(order.redirect_url))
          throw new Error("Invalid checkout host");
        setPending(order);
        await storage.setItem(key, JSON.stringify(order));
      }
      if (!validPaymeRedirect(order.redirect_url))
        throw new Error("Invalid checkout host");
      await WebBrowser.openBrowserAsync(order.redirect_url);
      setMessage(
        "Returned from Payme. Tap Check payment; closing checkout does not confirm payment.",
      );
    } catch {
      setMessage(
        "Could not open checkout. If you already paid, use Check payment instead of paying again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: C.bg }}
      contentContainerStyle={{
        padding: 24,
        paddingTop: insets.top + 24,
        gap: 22,
        paddingBottom: insets.bottom + 40,
      }}
    >
      <TouchableOpacity onPress={() => router.back()}>
        <Text style={{ color: C.accent }}>Back</Text>
      </TouchableOpacity>
      <View
        style={{
          backgroundColor: "#164e41",
          padding: 28,
          borderRadius: 26,
          gap: 16,
        }}
      >
        <Text style={{ color: "#c4ead9", fontSize: 11, fontWeight: "700" }}>
          STANDARD / ANDROID DIRECT
        </Text>
        <Text style={{ fontSize: 30, fontWeight: "800", color: "white" }}>
          One account.{"\n"}More ways to learn.
        </Text>
        <Text style={{ color: "#d5e8df", lineHeight: 21 }}>
          All video courses, vocabulary and study help. Your access also works
          on the website.
        </Text>
      </View>
      {loading ? (
        <ActivityIndicator color={C.accent} />
      ) : (
        <>
          <Text style={{ fontSize: 27, fontWeight: "800", color: C.text }}>
            {price !== null
              ? `${price.toLocaleString()} UZS / 30 days`
              : "Price unavailable"}
          </Text>
          <Text style={{ color: C.textSub, lineHeight: 21 }}>
            One-time payment through Payme. This does not renew automatically.
            Card information is entered on Payme, never in this app.
          </Text>
          {!available && (
            <Text style={{ color: "#b45309" }}>
              Payme is temporarily unavailable.
            </Text>
          )}
          {user?.subscription_plan && user.subscription_plan !== "free" ? (
            <Text style={{ color: C.text }}>
              You already have active access. Enjoy your revision.
            </Text>
          ) : (
            <TouchableOpacity
              accessibilityRole="button"
              disabled={busy || !available || price === null}
              onPress={() => void pay()}
              style={{
                backgroundColor: "#164e41",
                borderRadius: 15,
                padding: 18,
                alignItems: "center",
                opacity: busy || !available ? 0.6 : 1,
              }}
            >
              <Text style={{ color: "white", fontWeight: "700" }}>
                {busy
                  ? "Please wait..."
                  : pending
                    ? "Resume Payme checkout"
                    : "Pay with Payme"}
              </Text>
            </TouchableOpacity>
          )}
          {pending && (
            <TouchableOpacity
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void check()}
              style={{
                padding: 16,
                borderWidth: 1,
                borderColor: C.border,
                borderRadius: 15,
              }}
            >
              <Text style={{ color: C.accent, textAlign: "center" }}>
                Check payment #{pending.order_id}
              </Text>
            </TouchableOpacity>
          )}
        </>
      )}
      {!!message && (
        <Text
          accessibilityRole="alert"
          style={{ color: C.textSub, lineHeight: 21 }}
        >
          {message}
        </Text>
      )}
    </ScrollView>
  );
}

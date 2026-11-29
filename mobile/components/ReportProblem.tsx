import { useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Modal,
  Image,
  ScrollView,
  Platform,
  ActivityIndicator,
  KeyboardAvoidingView,
} from "react-native";
import { captureScreen } from "react-native-view-shot";
import { usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import api from "../lib/axios";
import { useColors } from "../lib/useColors";

export function ReportProblem({ onPrepare }: { onPrepare?: () => void }) {
  const C = useColors();
  const path = usePathname();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [category, setCategory] = useState("Something is broken");
  const start = async () => {
    if (busy) return;
    setBusy(true);
    onPrepare?.();
    setMessage("");
    setImage("");
    try {
      await new Promise((r) => setTimeout(r, 400));
      if (Platform.OS !== "web") {
        const data = await captureScreen({
          format: "png",
          result: "base64",
          width: 750,
        });
        if (data.length < 1450000) setImage("data:image/png;base64," + data);
        else
          setMessage(
            "Screenshot is too large. Your description can still be sent.",
          );
      }
    } catch {
      setMessage("Screenshot unavailable. Your description can still be sent.");
    } finally {
      setBusy(false);
      setOpen(true);
    }
  };
  const send = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    setMessage("");
    try {
      await api.post("/reports", {
        subject: category,
        message: `${text.trim()}\nDevice: ${Platform.OS} ${Platform.Version}`,
        page_path: path.split(/[?#]/)[0],
        ...(image ? { screenshot: image } : {}),
      });
      setText("");
      setImage("");
      setMessage("Report saved. Our team will review it.");
    } catch {
      setMessage(
        "Report was not saved. Your description is still here. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <TouchableOpacity
        accessibilityRole="button"
        disabled={busy}
        onPress={() => void start()}
        style={{ paddingVertical: 12, paddingHorizontal: 16 }}
      >
        <Text
          style={{ color: "#8b5cf6", fontWeight: "700", textAlign: "center" }}
        >
          Report an error
        </Text>
      </TouchableOpacity>
      <Modal
        visible={open}
        animationType="slide"
        onRequestClose={() => setOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={{
            flex: 1,
            backgroundColor: C.bg,
            paddingTop: insets.top + 15,
          }}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              padding: 22,
              paddingBottom: insets.bottom + 30,
              gap: 16,
            }}
          >
            <View
              style={{ flexDirection: "row", justifyContent: "space-between" }}
            >
              <Text style={{ fontSize: 24, fontWeight: "800", color: C.text }}>
                Help us fix it
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => setOpen(false)}
              >
                <Text style={{ color: C.accent, padding: 8 }}>Close</Text>
              </TouchableOpacity>
            </View>
            <Text style={{ color: C.textSub, fontSize: 12 }}>
              Page: {path}. Choose the issue and tell us what you expected.
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {[
                "Something is broken",
                "Wrong content or answer",
                "Payment or access",
                "Design or usability",
              ].map((c) => (
                <TouchableOpacity
                  key={c}
                  onPress={() => setCategory(c)}
                  style={{
                    padding: 11,
                    borderRadius: 12,
                    backgroundColor: category === c ? C.accent : C.surface,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      color: category === c ? "white" : C.text,
                    }}
                  >
                    {c}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            {!!image && (
              <>
                <Image
                  source={{ uri: image }}
                  style={{ width: "100%", height: 280, borderRadius: 12 }}
                  resizeMode="contain"
                />
                <TouchableOpacity onPress={() => setImage("")}>
                  <Text style={{ color: C.accent }}>Remove screenshot</Text>
                </TouchableOpacity>
              </>
            )}
            <Text style={{ color: C.textSub, fontSize: 12, lineHeight: 18 }}>
              Review the screenshot for private information. It will be sent to
              support when you submit. Remove it if you prefer to send only a
              description.
            </Text>
            <TextInput
              accessibilityLabel="Describe the error"
              value={text}
              onChangeText={setText}
              multiline
              maxLength={4000}
              placeholder="What happened? What should have happened?"
              placeholderTextColor={C.textMuted}
              textAlignVertical="top"
              style={{
                minHeight: 140,
                borderWidth: 1,
                borderColor: C.border,
                borderRadius: 14,
                padding: 16,
                color: C.text,
                backgroundColor: C.surface,
              }}
            />
            {!!message && (
              <Text
                accessibilityRole="alert"
                style={{ color: C.textSub, lineHeight: 20 }}
              >
                {message}
              </Text>
            )}
            <TouchableOpacity
              accessibilityRole="button"
              disabled={busy || !text.trim()}
              onPress={() => void send()}
              style={{
                padding: 16,
                alignItems: "center",
                borderRadius: 14,
                backgroundColor: C.accent,
                opacity: busy || !text.trim() ? 0.6 : 1,
              }}
            >
              {busy ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={{ color: "white", fontWeight: "700" }}>
                  Send report
                </Text>
              )}
            </TouchableOpacity>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

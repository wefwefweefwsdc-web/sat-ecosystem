import { useEffect } from "react";
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import {
  ArrowUpRight,
  ArrowRight,
  BookOpen,
  Brain,
  Calculator,
  Clock3,
  Globe,
  Sparkles,
} from "lucide-react-native";
import { useAuthStore } from "../../store/auth";
import { useRevisionStore } from "../../store/revision";
import { useColors } from "../../lib/useColors";
import { openWebsite, WEBSITE_FEATURES } from "../../lib/website";
import { TelegramConnect } from "../../components/TelegramConnect";

const EMPTY: never[] = [];
export default function RevisionHome() {
  const C = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const recent = useRevisionStore((s) =>
    s.owner === user?.id ? s.recent : EMPTY,
  );
  useEffect(() => {
    if (user) void useRevisionStore.getState().load(user.id);
  }, [user?.id]);
  const go = (route: string) => router.push(route as any);
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: C.bg }}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + 24, paddingBottom: 110 },
      ]}
    >
      <View style={styles.top}>
        <View>
          <Text style={[styles.eyebrow, { color: C.accent }]}>
            SAT ECOSYSTEM / POCKET STUDY
          </Text>
          <Text style={[styles.greeting, { color: C.text }]}>
            A little progress,{"\n"}every day.
          </Text>
        </View>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{user?.full_name?.[0] || "S"}</Text>
        </View>
      </View>
      <Text style={[styles.subtitle, { color: C.textSub }]}>
        Welcome back, {user?.full_name?.split(" ")[0] || "student"}. Make your
        next few minutes count.
      </Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Start a five-minute vocabulary revision"
        style={styles.hero}
        onPress={() => go("/(student)/vocab")}
        activeOpacity={0.9}
      >
        <View style={styles.heroTop}>
          <Text style={styles.pill}>YOUR DAILY RESET</Text>
          <Sparkles color="#b9f0dc" size={27} />
        </View>
        <Text style={styles.heroTitle}>
          Small session.{"\n"}Stronger recall.
        </Text>
        <Text style={styles.heroSub}>
          Choose a word set, flip the cards,{"\n"}then test what you remember.
        </Text>
        <View style={styles.heroBottom}>
          <View style={styles.clock}>
            <Clock3 size={15} color="#d6f5e8" />
            <Text style={styles.heroTime}>5-minute study break</Text>
          </View>
          <View style={styles.arrow}>
            <ArrowUpRight size={23} color="#134e40" />
          </View>
        </View>
      </TouchableOpacity>
      <View style={styles.section}>
        <Text style={[styles.heading, { color: C.text }]}>Pick your focus</Text>
        <Text style={[styles.caption, { color: C.textMuted }]}>
          A pocket-sized session
        </Text>
      </View>
      <View style={styles.grid}>
        {[
          {
            title: "SAT words",
            detail: "Flashcards & recall",
            icon: Brain,
            route: "/(student)/vocab",
            bg: "#e9edff",
            color: "#4f46b8",
          },
          {
            title: "Math terms",
            detail: "Build your fluency",
            icon: Calculator,
            route: "/(student)/math-vocab",
            bg: "#fff0df",
            color: "#a4571b",
          },
        ].map((item) => (
          <TouchableOpacity
            key={item.title}
            style={[
              styles.tile,
              { backgroundColor: C.surface, borderColor: C.border },
            ]}
            onPress={() => go(item.route)}
          >
            <View style={[styles.icon, { backgroundColor: item.bg }]}>
              <item.icon color={item.color} size={24} />
            </View>
            <Text style={[styles.tileTitle, { color: C.text }]}>
              {item.title}
            </Text>
            <Text style={[styles.tileDetail, { color: C.textSub }]}>
              {item.detail}
            </Text>
            <ArrowRight style={{ marginTop: 16 }} size={19} color={C.textSub} />
          </TouchableOpacity>
        ))}
      </View>
      {recent.length > 0 && (
        <>
          <View style={styles.section}>
            <Text style={[styles.heading, { color: C.text }]}>
              Pick up where you left off
            </Text>
          </View>
          {recent.slice(0, 2).map((item) => (
            <TouchableOpacity
              key={item.route}
              style={[
                styles.resume,
                { backgroundColor: C.surface, borderColor: C.border },
              ]}
              onPress={() => go(item.route)}
            >
              <BookOpen size={22} color={C.accent} />
              <View style={{ flex: 1 }}>
                <Text
                  style={[styles.tileTitle, { color: C.text }]}
                  numberOfLines={1}
                >
                  {item.title}
                </Text>
                <Text style={[styles.tileDetail, { color: C.textSub }]}>
                  {item.kind === "lesson"
                    ? "Revisit this lesson"
                    : "Continue revision"}
                </Text>
              </View>
              <ArrowRight color={C.textSub} size={18} />
            </TouchableOpacity>
          ))}
        </>
      )}
      <TouchableOpacity
        style={[
          styles.resume,
          { backgroundColor: C.surface, borderColor: C.border },
        ]}
        onPress={() => go("/(student)/courses")}
      >
        <BookOpen size={22} color={C.accent} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.tileTitle, { color: C.text }]}>
            Your video courses
          </Text>
          <Text style={[styles.tileDetail, { color: C.textSub }]}>
            English & math, one lesson at a time
          </Text>
        </View>
        <ArrowRight size={18} color={C.textSub} />
      </TouchableOpacity>
      <TelegramConnect />
      <View style={[styles.website, { borderColor: C.border }]}>
        <View style={styles.section}>
          <View style={styles.clock}>
            <Globe size={19} color={C.textSub} />
            <Text style={[styles.heading, { color: C.text }]}>
              More room to learn
            </Text>
          </View>
          <ArrowUpRight size={20} color={C.textSub} />
        </View>
        <Text style={[styles.tileDetail, { color: C.textSub }]}>
          Revision here. Longer study sessions on the website. Sign in there
          with the same account.
        </Text>
        {WEBSITE_FEATURES.map((feature) => (
          <TouchableOpacity
            key={feature.path}
            accessibilityRole="link"
            onPress={() => void openWebsite(feature.path)}
            style={styles.webLink}
          >
            <View>
              <Text style={[styles.webTitle, { color: C.text }]}>
                {feature.title}
              </Text>
              <Text style={[styles.caption, { color: C.textMuted }]}>
                {feature.detail}
              </Text>
            </View>
            <ArrowUpRight color={C.textSub} size={17} />
          </TouchableOpacity>
        ))}
      </View>
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  content: { paddingHorizontal: 22, gap: 18 },
  top: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  eyebrow: {
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 1.6,
    marginBottom: 15,
  },
  greeting: {
    fontSize: 33,
    fontWeight: "800",
    lineHeight: 38,
    letterSpacing: -1.2,
  },
  avatar: {
    height: 42,
    width: 42,
    borderRadius: 16,
    backgroundColor: "#e3ede9",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { color: "#28604f", fontWeight: "800", fontSize: 17 },
  subtitle: { fontSize: 13, lineHeight: 20, maxWidth: 310 },
  hero: {
    backgroundColor: "#164e41",
    padding: 24,
    borderRadius: 27,
    marginTop: 3,
  },
  heroTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  pill: {
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 1.5,
    color: "#c7e8da",
  },
  heroTitle: {
    fontSize: 30,
    lineHeight: 35,
    fontWeight: "800",
    letterSpacing: -0.7,
    color: "#fff",
    marginTop: 22,
  },
  heroSub: { color: "#c1dacd", fontSize: 13, lineHeight: 20, marginTop: 12 },
  heroBottom: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 24,
  },
  clock: { flexDirection: "row", alignItems: "center", gap: 7 },
  heroTime: { color: "#d6f5e8", fontSize: 11 },
  arrow: {
    backgroundColor: "#d9f3bc",
    width: 43,
    height: 43,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  section: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  heading: { fontSize: 17, fontWeight: "700" },
  caption: { fontSize: 10, lineHeight: 17 },
  grid: { flexDirection: "row", gap: 12 },
  tile: { flex: 1, borderRadius: 21, padding: 18, borderWidth: 1 },
  icon: {
    width: 44,
    height: 44,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  tileTitle: { fontSize: 15, fontWeight: "700" },
  tileDetail: { fontSize: 11, lineHeight: 18, marginTop: 4 },
  resume: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    padding: 18,
    borderRadius: 19,
    borderWidth: 1,
  },
  website: { borderWidth: 1, borderRadius: 22, padding: 18, gap: 12 },
  webLink: {
    paddingTop: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  webTitle: { fontWeight: "600", fontSize: 13 },
});

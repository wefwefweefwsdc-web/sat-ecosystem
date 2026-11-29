import { Alert, Linking } from "react-native";
import * as WebBrowser from "expo-web-browser";

export const WEBSITE = "https://satecosystem.uz";
// Explicit study destinations. Never append tokens or route users through a checkout.
export const WEBSITE_FEATURES = [
  {
    title: "Mock exams",
    detail: "Full-length practice in a browser",
    path: "/mock-exams",
  },
  {
    title: "Targeted practice",
    detail: "Longer question practice sessions",
    path: "/drill",
  },
  {
    title: "Your learning dashboard",
    detail: "Progress and the full study workspace",
    path: "/dashboard",
  },
] as const;

export async function openWebsite(path = "/dashboard") {
  if (!WEBSITE_FEATURES.some((feature) => feature.path === path)) return;
  const url = WEBSITE + path;
  try {
    await WebBrowser.openBrowserAsync(url);
  } catch {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert(
        "Could not open website",
        "Please open satecosystem.uz in your browser.",
      );
    }
  }
}

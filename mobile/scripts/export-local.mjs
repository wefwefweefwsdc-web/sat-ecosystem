import { spawn } from "node:child_process";
const platform = process.argv[2] || "all";
const preview = platform === "web";
const env = {
  ...process.env,
  EXPO_NO_DOTENV: "1",
  EXPO_OFFLINE: "1",
  EXPO_PUBLIC_PREVIEW: preview ? "1" : "0",
  EXPO_PUBLIC_API_URL: preview
    ? "http://localhost:8082/preview-only"
    : "https://satecosystem.uz/api/v1",
  EXPO_PUBLIC_DISTRIBUTION_CHANNEL: "store",
  EXPO_PUBLIC_REVENUECAT_IOS_KEY: "",
  EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: "",
};
const args = [
  "node_modules/expo/bin/cli",
  "export",
  "--platform",
  platform,
  "--output-dir",
  preview ? "dist/preview" : `dist/${platform}`,
  "--max-workers",
  "2",
];
if (preview) args.push("--dev", "--no-minify");
const child = spawn(process.execPath, args, { env, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));

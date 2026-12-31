import type { Metadata } from "next";
import { WelcomeScreen } from "@/features/welcome/components/welcome-screen";

// Sent by hand to each clinic, so search engines leave it out.
export const metadata: Metadata = {
  title: "Welcome to Primolar",
  description: "Your video, your guide and the way in. Tap who you are.",
  robots: { index: false },
};

export default function Page() {
  return <WelcomeScreen />;
}

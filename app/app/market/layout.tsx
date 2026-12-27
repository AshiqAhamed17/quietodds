import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Market",
  description: "A QuietOdds prediction market: live odds and the pot are public; who bet what stays private.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

import type { Metadata } from "next";
import { TrendsView } from "@/components/trends";

export const metadata: Metadata = { title: "Trends" };

export default function TrendsPage() {
  return <TrendsView />;
}

import type { Metadata } from "next";
import { MockInterview } from "@/components/mock-interview";

export const metadata: Metadata = { title: "Mock interview" };

export default function MockPage() {
  return <MockInterview />;
}

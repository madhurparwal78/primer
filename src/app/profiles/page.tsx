import type { Metadata } from "next";
import { PlatformProfiles } from "@/components/platform-profiles";

export const metadata: Metadata = { title: "Profiles" };

export default function ProfilesPage() {
  return <PlatformProfiles />;
}

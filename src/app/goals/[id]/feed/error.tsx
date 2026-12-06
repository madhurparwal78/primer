"use client";

import { RouteError } from "@/components/error-view";

export default function SegmentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} title="The feed stopped" body="Cards you have seen are already counted. Try again to pick up where you left off." homeLabel="All goals" />;
}

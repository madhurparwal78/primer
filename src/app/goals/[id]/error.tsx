"use client";

import { RouteError } from "@/components/error-view";

export default function SegmentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} title="This goal did not load" body="Your goal and progress are saved. Try again, or go back to all goals." homeLabel="All goals" />;
}

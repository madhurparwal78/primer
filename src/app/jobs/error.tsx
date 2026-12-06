"use client";

import { RouteError } from "@/components/error-view";

export default function SegmentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} title="Your jobs did not load" body="Your applications are saved. Try again in a moment." homeLabel="Go home" />;
}

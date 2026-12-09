"use client";

import { RouteError } from "@/components/error-view";

export default function SegmentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} title="Your Board did not load" body="Your saved cards and notes are kept. Try again in a moment." homeLabel="Go home" />;
}

"use client";

import { RouteError } from "@/components/error-view";

export default function SegmentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} title="This article did not load" body="The card is still in your feed. Try again, or go back to learning." homeLabel="Back to learning" />;
}

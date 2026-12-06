"use client";

import { RouteError } from "@/components/error-view";

export default function SegmentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} title="The resume editor stopped" body="Everything saved before this is kept. Reload the editor to continue." homeLabel="Go home" />;
}

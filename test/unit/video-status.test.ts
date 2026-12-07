import { describe, it, expect } from "vitest";
import { readVideo, ringShare } from "@/components/video-status";

describe("video status", () => {
  it("reads the backend field defensively", () => {
    expect(readVideo(null)).toBeNull();
    expect(readVideo({ status: "exploded" })).toBeNull();
    expect(readVideo({ status: "writing", etaSeconds: -3, attempt: "2" })).toEqual({
      status: "writing", startedAt: null, queuedAt: null, etaSeconds: null, attempt: 1, message: "",
    });
  });

  it("fills the ring by elapsed time, never past 95% and indeterminate without an estimate", () => {
    expect(ringShare(30, 120)).toBe(0.25);
    expect(ringShare(500, 120)).toBe(0.95);
    expect(ringShare(30, null)).toBeNull();
  });
});

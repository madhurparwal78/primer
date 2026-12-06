import { afterEach, describe, expect, it, vi } from "vitest";
import { fetch3b1bVideos, humanizeSlug, videoDirs } from "@/lib/connectors/threeb1b";

afterEach(() => vi.unstubAllGlobals());

describe("3b1b captions connector", () => {
  it("finds video folders and humanizes slugs", () => {
    expect(videoDirs(["2016/eigenvalues/video_url.txt", "2016/eigenvalues/english/transcript.txt", "README.md", "2016/x/y/video_url.txt"]))
      .toEqual(["2016/eigenvalues"]);
    expect(humanizeSlug("change-of-basis")).toBe("Change of basis");
  });

  it("returns embeddable videos with oEmbed titles, skipping known ones", async () => {
    const files: Record<string, string> = {
      "git/trees": JSON.stringify({ tree: [{ path: "2016/eigenvalues/video_url.txt" }, { path: "2016/determinant/video_url.txt" }] }),
      "eigenvalues/video_url.txt": "https://youtu.be/PFDu9oVAE-g\n",
      "eigenvalues/english/transcript.txt": "Eigenvectors and eigenvalues are unintuitive.",
      "determinant/video_url.txt": "https://youtu.be/Ip3X9LOh2dk",
      oembed: JSON.stringify({ title: "Eigenvectors and eigenvalues | Chapter 14" }),
    };
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      const key = Object.keys(files).find((k) => u.includes(k));
      return key ? new Response(files[key]) : new Response("", { status: 404 });
    }));
    const items = await fetch3b1bVideos(new Set(["https://youtube.com/watch?v=Ip3X9LOh2dk"]));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      type: "video", externalId: "PFDu9oVAE-g", url: "https://youtube.com/watch?v=PFDu9oVAE-g",
      title: "Eigenvectors and eigenvalues | Chapter 14", source: "youtube:3b1b", topicHint: "Eigenvalues",
    });
  });
});

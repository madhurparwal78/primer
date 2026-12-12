import { describe, it, expect } from "vitest";
import { htmlToText, profileUrl } from "@/lib/profile-link";

describe("profile links", () => {
  it("only the platform's own site, over https, is ever fetched", () => {
    expect(profileUrl("github", "github.com/octocat")?.toString()).toBe("https://github.com/octocat");
    expect(profileUrl("linkedin", "http://www.linkedin.com/in/someone")?.protocol).toBe("https:");
    expect(profileUrl("linkedin", "https://in.linkedin.com/in/someone")?.hostname).toBe("in.linkedin.com");
    for (const bad of ["https://evil.com/github.com", "https://github.com.evil.com/x", "https://user:pw@github.com/x", "https://github.com:8443/x",
      "file:///etc/passwd", "https://169.254.169.254/latest", "https://localhost/x", "javascript:alert(1)", "notgithub.com/x"]) {
      expect(profileUrl("github", bad), bad).toBeNull();
    }
  });

  it("reads title, meta, JSON-LD and body text; drops scripts and styles", () => {
    const html = `<html><head><title>Asha Rao | Kaggle</title><meta name="description" content="Data scientist &amp; Kaggle Expert">
      <script type="application/ld+json">{"@type":"Person","name":"Asha Rao","jobTitle":"Data Scientist","url":"https://x.y"}</script>
      <style>.a{color:red}</style></head><body><script>var secret=1</script><h1>Asha Rao</h1><p>Location: Pune</p><div>Skills: Python, SQL</div></body></html>`;
    const t = htmlToText(html);
    expect(t).toContain("Data scientist & Kaggle Expert");
    expect(t).toContain("Data Scientist");
    expect(t).toContain("Location: Pune");
    expect(t.split("\n")).toContain("Skills: Python, SQL");
    expect(t).not.toMatch(/secret|color:red|https:\/\/x\.y/);
  });
});

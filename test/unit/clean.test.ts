import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { cleanSourceText, gateCard, isBoilerplate, isChromeSentence } from "@/lib/rag";
import { fixCitations, groundMarkdown, unescapeMarkdown } from "@/lib/deepdive";
import { condenseTraceback, extractManim, lintManim, manimProtocol } from "@/lib/animate";

const DASCA = "× Start Your Journey With DASCA By Creating An Account Today. Register for your DASCA Credential. Manage your professional profile conveniently. Manage your credentials anytime. Create myDASCA Account Now Account Login Remember Password Forgot Password?";

describe("cleanSourceText", () => {
  it("removes the DASCA login box from the user's screenshot, keeps the learning content", () => {
    expect(cleanSourceText(`${DASCA} Precision is the share of predicted positives that are correct. Recall measures found positives.`))
      .toBe("Precision is the share of predicted positives that are correct. Recall measures found positives.");
  });
  it("removes real-world nav/cookie/newsletter/footer junk, symbol lines and repeats", () => {
    const page = [
      "Skip to main content", "Home About Programs Certifications Contact", "Sign In | Sign Up",
      "We use cookies to improve your experience. Accept all cookies.", "Subscribe to our newsletter for weekly tips!",
      "A four-stroke engine completes intake, compression, power and exhaust strokes.",
      "| 1 | 2 | 3 |", "https://cdn.example.com/x.png", "Share on Twitter", "Related articles",
      "A four-stroke engine completes intake, compression, power and exhaust strokes.",
      "© 2026 Example Inc. All rights reserved. Privacy Policy | Terms of Use", "Menu",
    ].join("\n");
    expect(cleanSourceText(page)).toBe("A four-stroke engine completes intake, compression, power and exhaust strokes.");
  });
  it("keeps legitimate uses of words that are also nav words", () => {
    for (const s of [
      "Bake the chocolate chip cookies for 12 minutes until golden.",
      "CPU registers hold the operands of the current instruction.",
      "Take into account the friction between the tyres and the road.",
      "The restaurant menu lists seasonal dishes from local farms.",
      "Close the valve before the compression stroke begins.",
    ]) expect(cleanSourceText(s), s).toBe(s);
  });
  it("a single short line (a bare HN title) survives; markdown is flattened", () => {
    expect(cleanSourceText("Rust 2024 edition")).toBe("Rust 2024 edition");
    expect(cleanSourceText("## How it works\n\nThe [piston](https://x) moves **down**, drawing in the mixture.")).toBe("How it works\nThe piston moves down, drawing in the mixture.");
  });
});

describe("gateCard", () => {
  const card = { summary: "", about: null, learn: null, keyPoints: [], flow: null };
  it("drops chrome sentences/points/lines and keeps the rest", () => {
    expect(gateCard({
      ...card, summary: "Register now for free. Precision measures correctness of positives.", about: "Account Login",
      learn: "Compute precision from a confusion matrix", keyPoints: ["Forgot password?", "Recall measures coverage of positives", "Home About Courses Pricing Contact"],
      flow: ["Sign in", "Open the dashboard", "Click export"],
    })).toEqual({
      summary: "Precision measures correctness of positives.", about: null, learn: "Compute precision from a confusion matrix",
      keyPoints: ["Recall measures coverage of positives"], flow: null,
    });
  });
  it("returns null when nothing but site chrome is left", () => {
    expect(gateCard({ ...card, summary: DASCA, about: "Create your account today", keyPoints: ["Account Login Remember Password"] })).toBeNull();
  });
  it("isBoilerplate / isChromeSentence", () => {
    expect(isBoilerplate("Forgot Password?")).toBe(true);
    expect(isBoilerplate("The password hash uses bcrypt")).toBe(false);
    expect(isChromeSentence("4 Sept 2026 ...")).toBe(true);
    expect(isChromeSentence("Precision measures correctness.")).toBe(false);
  });
});

describe("deep dive markdown escapes and citations", () => {
  it("turns literal \\n into line breaks (the user's black-hole article)", () => {
    expect(unescapeMarkdown("Black holes are just 'holes' in space)\\n Reality: they are dense.\\n\\nNext\\tpart"))
      .toBe("Black holes are just 'holes' in space)\n Reality: they are dense.\n\nNext part");
  });
  it("keeps only citations that map to sources; drops [n]/[x]/[source]/out-of-range; links untouched", () => {
    expect(fixCitations("A [1], B [n], C [1, 3], D [7] and [link](x), E [citation needed], F [2-3], G [source].", 3))
      .toBe("A [1], B, C [1][3], D and [link](x), E, F [2][3], G.");
  });
  it("groundMarkdown applies both", () => {
    const ctx = "Black holes form when massive stars collapse under gravity at the end of their lives.";
    expect(groundMarkdown("## Myth\\n\\nMassive stars collapse into black holes [n] [1].\\n Reality: gravity wins [9].", ctx, 2))
      .toBe("## Myth\n\nMassive stars collapse into black holes [1].\n Reality: gravity wins.");
  });
});

describe("animator/PROMPT.md protocol", () => {
  it("parses the real file into system prompt (incl. craft rules), few-shot turns and the retry template", () => {
    const p = manimProtocol(readFileSync("animator/PROMPT.md", "utf8"));
    expect(p.system).toMatch(/^You write Manim Community Edition/);
    expect(p.system).toContain("Craft (condensed from manim_skill)");
    expect(p.fewShot.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(String(p.fewShot[1].content)).toMatch(/^```python\nfrom manim import \*/);
    expect(p.retry).toContain("<stderr_tail>");
  });
  it("falls back to a minimal prompt when PROMPT.md is missing", () => {
    const p = manimProtocol("");
    expect(p.system).toContain("class Explainer(Scene)");
    expect(p.fewShot).toEqual([]);
  });
  it("extractManim: last complete scene block; a lone renamed Scene class becomes Explainer; junk → null", () => {
    expect(extractManim("Sure!\n```python\nfrom manim import *\nclass Explainer(Scene):\n    pass\n```\nDone")).toBe("from manim import *\nclass Explainer(Scene):\n    pass");
    // live qwen3:4b retry reply: quoted snippet first, then the answer with a renamed class
    expect(extractManim("Fix `move_to((0,1))`:\n```python\ncylinder.move_to([0, 1, 0])\n```\nFull code:\n```python\nfrom manim import *\n\nclass CylinderExample(Scene):\n    def construct(self):\n        self.wait(1)\n```"))
      .toBe("from manim import *\n\nclass Explainer(Scene):\n    def construct(self):\n        self.wait(1)");
    expect(extractManim("```python\nclass Other(Scene): pass\n```")).toBeNull(); // no manim import
    expect(extractManim("```python\nfrom manim import *\nclass A(Scene): pass\nclass B(Scene): pass\n```")).toBeNull();
  });
  it("lintManim turns 2D point tuples into 3D lists (the live failure) and leaves other tuples alone", () => {
    expect(lintManim("r = Rectangle(width=2).move_to((0, 1))\nl = Line(start=(0.5, 0.5), end=(0, -1), color=RED)\nd = Dot((1, 2))\nf = foo((1, 2))\nax = Axes(x_range=[-1, 3, 1])"))
      .toBe("r = Rectangle(width=2).move_to([0, 1, 0])\nl = Line(start=[0.5, 0.5, 0], end=[0, -1, 0], color=RED)\nd = Dot([1, 2, 0])\nf = foo((1, 2))\nax = Axes(x_range=[-1, 3, 1])");
  });
  it("condenseTraceback drops Rich box drawing and keeps the exception tail", () => {
    const rich = "│ ❱ 10 │ cylinder = Rectangle().move_to((0, 1)) │\n│                                  │\n╰──────────────╯\nValueError: operands could not be broadcast together with shapes (3,) (2,)";
    expect(condenseTraceback(rich)).toBe("❱ 10 cylinder = Rectangle().move_to((0, 1))\nValueError: operands could not be broadcast together with shapes (3,) (2,)");
    expect(condenseTraceback("x".repeat(3000), 100)).toHaveLength(100);
  });
});

import { describe, expect, it } from "vitest";
import { seededRng } from "@/lib/aptitude";
import { padded, plainWords, sentences, techWords } from "@/lib/text";
import { groundText, isGrounded, PLACEHOLDER } from "@/lib/grounding";

// Random texts over a small alphabet that hits every rule: letters (incl. non-ASCII), digits, tech chars, punctuation, whitespace.
const ALPHABET = ["a", "B", "é", "Ж", "7", "+", "#", ".", "!", "?", ",", "/", "-", " ", " ", "\n", "\t"];
const texts = (n: number) => Array.from({ length: n }, (_, k) => {
  const r = seededRng(k + 1);
  return Array.from({ length: Math.floor(r() * 60) }, () => ALPHABET[Math.floor(r() * ALPHABET.length)]).join("");
});

describe("text normalisers (properties over 500 random texts)", () => {
  const sample = texts(500);

  it("sentences: loses only the whitespace it splits on; every piece but the last ends with . ! or ?", () => {
    for (const t of sample) {
      const parts = sentences(t);
      expect(parts.join("").replace(/\s/g, "")).toBe(t.replace(/\s/g, ""));
      for (const p of parts.slice(0, -1)) expect(p).toMatch(/[.!?]$/);
    }
  });

  it("plainWords: lowercase letters/digits separated by single spaces, idempotent", () => {
    for (const t of sample) {
      const w = plainWords(t);
      expect(w).toMatch(/^([\p{Ll}\p{Lo}\p{N}]+( [\p{Ll}\p{Lo}\p{N}]+)*)?$/u);
      expect(plainWords(w)).toBe(w);
    }
  });

  it("techWords keeps + # . and is idempotent; padded wraps it in single spaces", () => {
    for (const t of sample) {
      const w = techWords(t);
      expect(w).toMatch(/^[\p{Ll}\p{Lo}\p{N}+#. ]*$/u);
      expect(techWords(w)).toBe(w);
      expect(padded(t)).toBe(` ${w} `);
    }
  });
});

describe("isGrounded / groundText (properties)", () => {
  const REF = "Jane Doe. Built Kafka pipelines at Acme in 2021, cutting cost 30% for 12 teams using Python and gRPC.";
  const refWords = REF.match(/[\p{L}\p{N}][\p{L}\p{N}+#.]*/gu)!.map((w) => w.replace(/\.+$/, ""));

  it("any text made only of reference words is grounded; adding a new number or name is not", () => {
    for (let k = 1; k <= 200; k++) {
      const r = seededRng(k);
      const text = Array.from({ length: 1 + Math.floor(r() * 10) }, () => refWords[Math.floor(r() * refWords.length)]).join(" ");
      expect(isGrounded(text, REF), text).toBe(true);
      expect(isGrounded(`${text} ${40 + k}%`, REF), text).toBe(false);
      expect(isGrounded(`${text} at Zorblax`, REF), text).toBe(false);
      expect(isGrounded(`${text} ${PLACEHOLDER}`, REF, { placeholder: PLACEHOLDER }), text).toBe(true);
    }
  });

  it("a job keyword counts as a fact: allowed only when the reference has it", () => {
    expect(isGrounded("tuned kubernetes clusters", REF, { jobKeywords: ["kubernetes"] })).toBe(false);
    expect(isGrounded("tuned python jobs", REF, { jobKeywords: ["python"] })).toBe(true);
  });

  it("groundText keeps exactly the grounded sentences, in order", () => {
    const good = ["Built Kafka pipelines at Acme.", `Cutting cost 30% ${PLACEHOLDER}.`];
    const bad = ["Led 400 engineers at Google."];
    const { text, dropped } = groundText([good[0], bad[0], good[1]].join(" "), REF);
    expect(text).toBe(good.join(" "));
    expect(dropped).toBe(1);
  });
});

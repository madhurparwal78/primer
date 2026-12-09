/**
 * Shared text normalisers. Each one is used by several features with exactly these rules; a feature that needs other
 * rules (e.g. the grounding guard's capitalisation, brief's citation-aware split) keeps its own, named for what it does.
 */

/** Split after . ! or ? followed by whitespace; the pieces are not trimmed or filtered. */
export const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+/);

/** Lowercase, each run of anything but letters/digits → one space, trimmed: "Node.js / React!" → "node js react". */
export const plainWords = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Lowercase, keeping tech-name characters (+ # .): "C++/Node.js" → "c++ node.js" (untrimmed). */
export const techWords = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ");

/** techWords padded with spaces, so `.includes(" term ")` is a whole-word match. */
export const padded = (text: string): string => ` ${techWords(text)} `;

/** "1 application", "3 applications", "2 mismatches": count + word, plural form given when it isn't word + "s". */
export const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

// Content text comes from the web and from LLM output; the UI never shows emoji or pictographs (icons are SVG).
const PICTO = /\p{Extended_Pictographic}[\u{FE0F}\u{20E3}\u{1F3FB}-\u{1F3FF}]*(\u{200D}\p{Extended_Pictographic}[\u{FE0F}]*)*/gu;
const STRAY = /[\u{FE0F}\u{200D}\u{20E3}\p{Regional_Indicator}]/gu;

export function clean(s: string | null | undefined): string {
  if (!s) return "";
  return s.replace(PICTO, "").replace(STRAY, "").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([:;,!?])(?=\s|$)/g, "$1").replace(/^\s+|\s+$/g, "");
}

export const cleanAll = (list: string[]) => list.map(clean).filter(Boolean);

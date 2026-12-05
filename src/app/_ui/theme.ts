export const THEMES = [
  { id: "system", label: "Match device", note: "Paper by day, Ink at night" },
  { id: "paper", label: "Paper", note: "Warm light" },
  { id: "ink", label: "Ink", note: "Dark" },
  { id: "sepia", label: "Sepia", note: "Low-glare light" },
  { id: "contrast", label: "High contrast", note: "Black and white, AAA" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];
export const THEME_KEY = "primer-theme";

// Runs in <head> before first paint so a stored theme never flashes the default one.
export const themeBootScript = `try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(${JSON.stringify(
  THEMES.map((t) => t.id).filter((t) => t !== "system"),
)}.indexOf(t)>-1)document.documentElement.dataset.theme=t}catch(e){}`;

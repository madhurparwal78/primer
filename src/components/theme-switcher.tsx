"use client";

import { useEffect, useState } from "react";
import { Check, SunMoon } from "lucide-react";
import { THEMES, THEME_KEY, type ThemeId } from "./theme";

export function applyTheme(id: ThemeId) {
  const root = document.documentElement;
  const set = () => {
    if (id === "system") delete root.dataset.theme;
    else root.dataset.theme = id;
    const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", bg));
  };
  // Crossfade where View Transitions exist; switch instantly otherwise or under reduced motion.
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches && "startViewTransition" in document) document.startViewTransition(set);
  else set();
}

export function ThemeSwitcher() {
  const [theme, setTheme] = useState<ThemeId>("system");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const stored = localStorage.getItem(THEME_KEY);
    if (THEMES.some((t) => t.id === stored)) setTheme(stored as ThemeId);
    const menu = document.getElementById("theme-menu");
    const onToggle = (e: Event) => setOpen((e as ToggleEvent).newState === "open");
    menu?.addEventListener("toggle", onToggle);
    return () => menu?.removeEventListener("toggle", onToggle);
  }, []);
  const choose = (id: ThemeId) => {
    setTheme(id);
    try { localStorage.setItem(THEME_KEY, id); } catch {}
    applyTheme(id);
  };

  return (
    <>
      <button className="icon-btn" popoverTarget="theme-menu" data-testid="theme-switcher" aria-label="Theme" title="Theme"
        aria-haspopup="true" aria-expanded={open} aria-controls="theme-menu">
        <SunMoon size={20} aria-hidden="true" />
      </button>
      <div id="theme-menu" popover="auto" className="menu theme-menu">
        <fieldset>
          <legend>Theme</legend>
          {THEMES.map((t) => (
            <label key={t.id} className="menu-item">
              <input type="radio" className="sr-only" name="theme" value={t.id} checked={theme === t.id}
                onChange={() => choose(t.id)} data-testid={`theme-option-${t.id}`} />
              <span className={`swatch swatch-${t.id}`} aria-hidden="true" />
              <span className="menu-text"><strong>{t.label}</strong><small>{t.note}</small></span>
              {theme === t.id && <Check size={18} aria-hidden="true" className="menu-check" />}
            </label>
          ))}
        </fieldset>
      </div>
    </>
  );
}

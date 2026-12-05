"use client";

import { useEffect, useState } from "react";
import { THEMES, THEME_KEY as KEY, type ThemeId } from "./theme";

function apply(id: ThemeId) {
  const root = document.documentElement;
  const set = () => {
    if (id === "system") delete root.dataset.theme;
    else root.dataset.theme = id;
    const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", bg));
  };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Crossfade between themes where View Transitions exist; otherwise (or with reduced motion) switch instantly.
  if (!reduce && "startViewTransition" in document) document.startViewTransition(set);
  else set();
}

export function ThemeSwitcher() {
  const [theme, setTheme] = useState<ThemeId>("system");
  useEffect(() => {
    const stored = localStorage.getItem(KEY);
    if (THEMES.some((t) => t.id === stored)) setTheme(stored as ThemeId);
  }, []);

  const choose = (id: ThemeId) => {
    setTheme(id);
    try { localStorage.setItem(KEY, id); } catch {}
    apply(id);
  };

  return (
    <>
      <button className="icon-btn" popoverTarget="theme-menu" data-testid="theme-switcher" aria-label="Theme" title="Theme">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
        </svg>
      </button>
      <div id="theme-menu" popover="auto" className="theme-menu">
        <fieldset>
          <legend>Theme</legend>
          {THEMES.map((t) => (
            <label key={t.id} data-theme-option={t.id}>
              <input type="radio" name="theme" value={t.id} checked={theme === t.id} onChange={() => choose(t.id)}
                data-testid={`theme-option-${t.id}`} />
              <span className={`swatch swatch-${t.id}`} aria-hidden="true" />
              <span><strong>{t.label}</strong><small>{t.note}</small></span>
            </label>
          ))}
        </fieldset>
      </div>
    </>
  );
}

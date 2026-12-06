"use client";

import { useEffect, useId, useRef, useState } from "react";

const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t !== "daylight" : matchMedia("(prefers-color-scheme: dark)").matches;
};

/** Lazy-loads mermaid (~500 KB) once the diagram is within a screen of the viewport, then renders it with securityLevel 'strict'. Renders nothing on error. */
export function MermaidDiagram({ code, label }: { code: string; label: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [near, setNear] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  useEffect(() => {
    const el = anchor.current;
    if (!el || near) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: "100% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        const dark = isDark();
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "neutral",
          fontFamily: getComputedStyle(document.body).fontFamily,
          themeVariables: dark
            ? { primaryColor: "#1c1e22", primaryTextColor: "#eef0f2", primaryBorderColor: "#d4f53c", lineColor: "#a0a6b0" }
            : { primaryColor: "#ffffff", primaryTextColor: "#111214", primaryBorderColor: "#4a6800", lineColor: "#585d66" },
        });
        const out = await mermaid.render(id, code);
        if (!cancelled) setSvg(out.svg);
      } catch {
        // mermaid can leave its scratch element behind when parsing fails
        document.getElementById(`d${id}`)?.remove();
      }
    })();
    return () => { cancelled = true; };
  }, [code, id, near]);

  if (!svg) return <div ref={anchor} aria-hidden="true" />;
  return <figure className="article-diagram" data-testid="article-diagram" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}

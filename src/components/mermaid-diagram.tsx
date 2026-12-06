"use client";

import { useEffect, useId, useState } from "react";

const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t !== "daylight" : matchMedia("(prefers-color-scheme: dark)").matches;
};

/** Lazy-loads mermaid on the client and renders one diagram with securityLevel 'strict'. Renders nothing on error. */
export function MermaidDiagram({ code, label }: { code: string; label: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  useEffect(() => {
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
  }, [code, id]);

  if (!svg) return null;
  return <figure className="article-diagram" data-testid="article-diagram" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}

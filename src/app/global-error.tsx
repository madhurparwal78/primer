"use client";

// Root failure: the app layout and its CSS may be missing, so this page carries its own minimal inline styles.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const btn = { minHeight: 44, padding: "0 18px", borderRadius: 12, font: "600 15px system-ui, sans-serif", cursor: "pointer" } as const;
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", background: "#0b0c0e", color: "#eef0f2", font: "16px/1.5 system-ui, -apple-system, sans-serif", padding: 24 }}>
        <title>Primer is not responding</title>
        <main role="alert" style={{ maxWidth: 420, display: "grid", gap: 14 }}>
          <h1 style={{ margin: 0, fontSize: 28, lineHeight: 1.15 }}>Primer could not start this page</h1>
          <p style={{ margin: 0, color: "#a0a6b0" }}>Something failed before the page could load. Your data is safe. Try again, or reload in a minute.</p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button type="button" onClick={reset} style={{ ...btn, background: "#d4f53c", color: "#0b0c0e", border: "1px solid #d4f53c" }}>Try again</button>
            <a href="/" style={{ ...btn, display: "inline-flex", alignItems: "center", color: "#eef0f2", border: "1px solid #4a4f58", textDecoration: "none" }}>Go home</a>
          </div>
          {error.digest && <p style={{ margin: 0, color: "#a0a6b0", fontSize: 13, fontFamily: "ui-monospace, monospace" }}>Support code: {error.digest}</p>}
        </main>
      </body>
    </html>
  );
}

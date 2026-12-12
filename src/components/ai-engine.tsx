"use client";

// Settings > AI engine: which model the research worker uses. The owner picks and tests it; everyone else sees it.
// /api/ai is owned by the backend module, so every response is coerced before rendering.
import { useCallback, useEffect, useState } from "react";
import { Check, Cpu, Loader2, PlugZap, TriangleAlert } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { clean } from "@/components/text";
import { InfoTip } from "@/components/info-tip";

type Need = "baseUrl" | "apiKey";
interface Provider { id: string; label: string; ready: boolean; reason: string; models: string[]; needs: Need[]; keySet: boolean; baseUrl: string }
interface Engine { provider: string; model: string; baseUrl: string; available: Provider[]; presets: { label: string; baseUrl: string }[]; workers: { name: string; detail: string; up: boolean | null }[] }

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => s(x) || s(obj(x).name) || s(obj(x).id)).filter(Boolean) : []);
const README = "https://github.com/madhurparwal78/primer#";
// Non-owners only get the provider id, so name the known ones here.
const NAMES: Record<string, string> = { ollama: "Ollama", "claude-cli": "Claude Code", "codex-cli": "Codex", anthropic: "the Anthropic API", google: "the Google Gemini API", "openai-compatible": "an OpenAI-compatible API" };

// ponytail: when the API doesn't say which settings a provider takes, guess from its id (README "LLM providers").
const guessNeeds = (id: string): Need[] =>
  id === "openai-compatible" ? ["baseUrl", "apiKey"] : id === "ollama" ? ["baseUrl"] : /cli$/.test(id) || id === "mock" ? [] : ["apiKey"];

function readEngine(v: unknown): Engine {
  const o = obj(v), cur = obj(o.current);
  // Workers report the Ollama models they can reach.
  const ollama = [...new Set((Array.isArray(o.workers) ? o.workers : []).flatMap((w) => strs(obj(obj(w).ollama).models)))];
  const available = (Array.isArray(o.available) ? o.available : []).map((x) => {
    const p = obj(x), id = s(p.id);
    const needs = strs(p.needs ?? p.fields).filter((n): n is Need => n === "baseUrl" || n === "apiKey");
    const models = strs(p.models).length ? strs(p.models) : id === "ollama" ? ollama : [];
    const reason = clean(s(p.reason));
    return { id, label: clean(s(p.label)) || id, ready: p.ready === true, models,
      reason: id === "ollama" && models.length ? `${reason ? `${reason} ` : ""}${models.length} ${models.length === 1 ? "model" : "models"}.` : reason,
      needs: Array.isArray(p.needs ?? p.fields) ? needs : guessNeeds(id), baseUrl: s(p.baseUrl),
      keySet: p.apiKeySet === true || p.keySet === true || (id === s(cur.provider) && (cur.apiKey === "set" || cur.apiKeySet === true)) };
  }).filter((p) => p.id);
  const workers = (Array.isArray(o.workers) ? o.workers : []).map((x, i) => {
    const w = obj(x);
    const seen = Date.parse(s(w.seenAt ?? w.lastSeen ?? w.heartbeatAt));
    // Heartbeats come every minute or so; three silent minutes reads as offline.
    const up = typeof w.online === "boolean" ? w.online : Number.isFinite(seen) ? Date.now() - seen < 180_000 : null;
    return { name: clean(s(w.name) || s(w.host) || s(w.id)) || `Worker ${i + 1}`, up,
      detail: [s(w.role) && `role ${s(w.role)}`, s(w.where ?? w.location), clean(s(w.provider)),
        Number.isFinite(seen) ? `seen ${new Date(seen).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : ""].filter(Boolean).join(" · ") };
  });
  const presets = (Array.isArray(o.presets) ? o.presets : []).map(obj).map((x) => ({ label: clean(s(x.label)), baseUrl: s(x.baseUrl) })).filter((x) => x.baseUrl);
  return { provider: s(cur.provider), model: s(cur.model), baseUrl: s(cur.baseUrl), available, presets, workers };
}

export function AiEngine({ owner, verified = true }: { owner: boolean; verified?: boolean }) {
  if (!owner && !verified) return <OwnAi />;
  return <SharedEngine owner={owner} />;
}

function SharedEngine({ owner }: { owner: boolean }) {
  const [st, setSt] = useState<{ s: "loading" | "error" | "hidden" } | { s: "ok"; e: Engine }>({ s: "loading" });
  // The owner gets the full status; everyone else only which engine answers.
  const load = useCallback(() => {
    setSt({ s: "loading" });
    fetch(owner ? "/api/ai" : "/api/ai/current").then(async (r) => {
      if (r.status === 401) return setSt({ s: "hidden" });
      if (!r.ok) throw r.status;
      const d = obj(await r.json());
      setSt({ s: "ok", e: readEngine(owner ? d : { current: d }) });
    }).catch(() => setSt({ s: "error" }));
  }, [owner]);
  useEffect(load, [load]);
  if (st.s === "hidden") return null;

  const e = st.s === "ok" ? st.e : null;
  const label = (id: string) => e?.available.find((p) => p.id === id)?.label ?? NAMES[id] ?? id;
  return (
    <section className="panel" aria-labelledby="ai-h" data-testid="ai-panel" aria-busy={st.s === "loading"}>
      <h2 id="ai-h"><Cpu size={18} aria-hidden="true" /> AI engine <InfoTip tip="settings.aiEngine" label="AI engine" /></h2>
      {st.s === "loading" && <div className="skeleton list-skel" />}
      {st.s === "error" && <div className="error-box" role="alert"><p>Could not read the AI engine settings.</p><button type="button" className="btn" onClick={load}>Retry</button></div>}
      {e && !owner && (
        <p data-testid="ai-current">{e.provider ? <>Primer writes with <strong>{label(e.provider)}</strong>{e.model ? <> using <span className="mono">{e.model}</span></> : null}. Only the owner can change this.</> : "The owner has not chosen an AI engine yet."}</p>
      )}
      {e && owner && <EngineForm key={`${e.provider}|${e.model}|${e.baseUrl}`} e={e} onSaved={load} />}
    </section>
  );
}

function EngineForm({ e, onSaved }: { e: Engine; onSaved: () => void }) {
  const [provider, setProvider] = useState(e.provider || e.available.find((p) => p.ready)?.id || "");
  const [model, setModel] = useState(e.model);
  const [baseUrl, setBaseUrl] = useState(e.baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const p = e.available.find((x) => x.id === provider);
  const switched = provider !== e.provider;
  const dirty = switched || model !== e.model || (p?.needs.includes("baseUrl") && baseUrl !== e.baseUrl) || !!apiKey;
  const keyMissing = !!p?.needs.includes("apiKey") && !p.keySet && !apiKey.trim();

  function choose(id: string) {
    setProvider(id);
    setMsg(null);
    setApiKey("");
    const q = e.available.find((x) => x.id === id);
    setModel(id === e.provider ? e.model : "");
    setBaseUrl(id === e.provider ? e.baseUrl : q?.baseUrl ?? "");
  }

  const [confirm, setConfirm] = useState(false);
  async function reset() {
    setBusy(true);
    const r = await send("/api/ai", "DELETE");
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: friendlyError(r.data.error, "Could not reset. Try again.") }); return; }
    setConfirm(false);
    onSaved();
  }

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    if (!p) return;
    setBusy(true);
    setMsg(null);
    const body: Record<string, string> = { provider };
    if (model.trim()) body.model = model.trim();
    if (p.needs.includes("baseUrl") && baseUrl.trim()) body.baseUrl = baseUrl.trim();
    if (apiKey.trim()) body.apiKey = apiKey.trim();
    const r = await send("/api/ai", "PUT", body);
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: friendlyError(r.data.error, r.status === 403 ? "Only the owner can change the AI engine." : "Could not save. Check the fields and try again.") }); return; }
    setApiKey("");
    onSaved();
  }

  return (
    <form className="ai-form" onSubmit={save}>
      <p className="muted">Primer&apos;s background worker uses this to research topics, write cards and suggest resume and profile wording. The site itself never calls it.</p>
      <fieldset className="ai-providers">
        <legend>Provider</legend>
        {!e.available.length && <p className="muted">No providers reported. Start the worker, then reload this page.</p>}
        {e.available.map((x) => (
          <label key={x.id} className="menu-item ai-opt" data-ready={x.ready || undefined} data-testid={`ai-provider-${x.id}`}>
            <input type="radio" className="sr-only" name="ai-provider" value={x.id} checked={provider === x.id} onChange={() => choose(x.id)} />
            <span className="menu-text">
              <strong>{x.label}{x.id === e.provider && <span className="pill" data-state="succeeded">In use</span>}</strong>
              <small>{x.ready ? <Check size={14} aria-hidden="true" /> : <TriangleAlert size={14} aria-hidden="true" />} {x.reason || (x.ready ? "Ready" : "Not ready")}</small>
            </span>
            {provider === x.id && <Check size={18} aria-hidden="true" className="menu-check" />}
          </label>
        ))}
      </fieldset>
      {p && (
        <div className="ai-fields">
          <label className="field"><span>Model</span>
            <input value={model} onChange={(ev) => setModel(ev.target.value)} list={p.models.length ? "ai-models" : undefined} autoComplete="off" spellCheck={false}
              placeholder={p.models[0] ? `e.g. ${p.models[0]}` : "Leave empty for the default"} data-testid="ai-model" />
            {p.models.length > 0 && <datalist id="ai-models">{p.models.map((m) => <option key={m} value={m} />)}</datalist>}
          </label>
          {p.needs.includes("baseUrl") && (
            <label className="field"><span>Base URL</span>
              <input type="url" inputMode="url" value={baseUrl} onChange={(ev) => setBaseUrl(ev.target.value)} autoComplete="off" spellCheck={false}
                list={p.id !== "ollama" && e.presets.length ? "ai-presets" : undefined}
                placeholder={p.id === "ollama" ? "http://localhost:11434" : "https://api.example.com/v1"} data-testid="ai-base-url" />
              {p.id !== "ollama" && e.presets.length > 0 && <>
                <datalist id="ai-presets">{e.presets.map((x) => <option key={x.baseUrl} value={x.baseUrl}>{x.label}</option>)}</datalist>
                <small>Works with {e.presets.map((x) => x.label).join(", ")} and other OpenAI-style APIs.</small>
              </>}
            </label>
          )}
          {p.needs.includes("apiKey") && (
            <label className="field"><span>API key {p.keySet && <span className="pill" data-state="succeeded" data-testid="ai-key-set">Set</span>}</span>
              <input type="password" value={apiKey} onChange={(ev) => setApiKey(ev.target.value)} autoComplete="new-password" spellCheck={false}
                placeholder={p.keySet ? "Saved. Type a new key to replace it" : "Paste your API key"} data-testid="ai-api-key" />
              <small>Stored on the server and never shown again.</small>
            </label>
          )}
        </div>
      )}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy || !p || !dirty || keyMissing} data-testid="ai-save">{busy ? "Saving…" : "Save"}</button>
        <TestButton key={String(dirty)} disabled={busy || dirty} />
        {!confirm && <button type="button" className="btn ghost" onClick={() => setConfirm(true)} disabled={busy} data-testid="ai-reset">Reset to .env</button>}
      </div>
      {confirm && (
        <div className="error-box ai-reset" role="alertdialog" aria-labelledby="ai-reset-h" data-testid="ai-reset-confirm">
          <p id="ai-reset-h">Forget the provider, model, base URL and API key saved here? Primer goes back to the settings in the server&apos;s .env file.</p>
          <div className="row">
            <button type="button" className="btn danger" onClick={reset} disabled={busy} data-testid="ai-reset-yes">{busy ? "Resetting…" : "Reset"}</button>
            <button type="button" className="btn ghost" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
          </div>
        </div>
      )}
      {dirty && <p className="meta">Save first, then test the connection.</p>}
      {p && !p.ready && <p className="meta">{p.label} is not ready yet. You can still save it; research waits until it is.</p>}
      {msg && <p className={msg.ok ? "notice" : "error"} role="alert">{msg.text}</p>}
      {e.workers.length > 0 && (
        <div className="ai-workers">
          <h3>Workers</h3>
          <ul>{e.workers.map((w, i) => <li key={i}><span className="ai-dot" data-up={w.up ?? undefined} aria-hidden="true" /><strong>{w.name}</strong>{w.up !== null && <span className="sr-only">{w.up ? " online" : " offline"}</span>} <span className="meta">{w.detail}</span></li>)}</ul>
        </div>
      )}
      <details className="more ai-help">
        <summary>Which should I pick?</summary>
        <ul>
          <li><strong>Codex CLI or Claude Code:</strong> uses your ChatGPT or Claude subscription, no key. The worker must run on the computer where you signed in. <a href={`${README}connect-claude-code-or-codex-use-your-subscription`} target="_blank" rel="noreferrer">Setup steps</a></li>
          <li><strong>Ollama:</strong> free and private, runs on this computer. Slower, and smaller models make more mistakes. <a href={`${README}choosing-a-model`} target="_blank" rel="noreferrer">Model comparison</a></li>
          <li><strong>API providers:</strong> paste a key from the provider; usage is billed by them. <a href={`${README}llm-providers`} target="_blank" rel="noreferrer">Supported providers</a></li>
        </ul>
      </details>
    </form>
  );
}

interface Mine { own: { endpoint: string; model: string } | null; endpoints: { id: string; label: string }[] }
function readMine(v: unknown): Mine {
  const o = obj(v), own = obj(o.own);
  return {
    own: s(own.endpoint) ? { endpoint: s(own.endpoint), model: s(own.model) } : null,
    endpoints: (Array.isArray(o.endpoints) ? o.endpoints : []).map(obj).map((x) => ({ id: s(x.id), label: clean(s(x.label)) || s(x.id) })).filter((x) => x.id),
  };
}

/** Accounts made without the invite code: AI features run on a hosted API the user connects (or they enter the code later). */
function OwnAi() {
  const [st, setSt] = useState<{ s: "loading" | "error" } | { s: "ok"; m: Mine }>({ s: "loading" });
  const load = useCallback(() => {
    fetch("/api/ai/mine").then(async (r) => {
      if (!r.ok) throw r.status;
      setSt({ s: "ok", m: readMine(await r.json()) });
    }).catch(() => setSt({ s: "error" }));
  }, []);
  useEffect(load, [load]);
  const m = st.s === "ok" ? st.m : null;
  return (
    <section className="panel" aria-labelledby="ai-h" data-testid="ai-panel" aria-busy={st.s === "loading"}>
      <h2 id="ai-h"><Cpu size={18} aria-hidden="true" /> Your AI engine <InfoTip tip="settings.aiEngine" label="AI engine" /></h2>
      <p className="muted">You signed up without an invite code, so the AI features (research, tailoring, cover letters, mock scoring,
        profile and story drafts) run on an AI you connect here. Everything else works without it. Your key is encrypted on the server,
        never shown again, and only sent to the provider you pick.</p>
      {st.s === "loading" && <div className="skeleton list-skel" />}
      {st.s === "error" && <div className="error-box" role="alert"><p>Could not read your AI settings.</p><button type="button" className="btn" onClick={load}>Retry</button></div>}
      {m && <OwnForm key={`${m.own?.endpoint}|${m.own?.model}`} m={m} onSaved={(v) => setSt({ s: "ok", m: v })} />}
      <InviteRedeem />
    </section>
  );
}

function OwnForm({ m, onSaved }: { m: Mine; onSaved: (m: Mine) => void }) {
  const [endpoint, setEndpoint] = useState(m.own?.endpoint ?? m.endpoints[0]?.id ?? "");
  const [model, setModel] = useState(m.own?.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const keySet = !!m.own && m.own.endpoint === endpoint;
  const dirty = endpoint !== m.own?.endpoint || model.trim() !== (m.own?.model ?? "") || !!apiKey.trim();

  async function call(method: "PUT" | "DELETE") {
    setBusy(true);
    setMsg(null);
    const r = await send("/api/ai/mine", method, method === "PUT" ? { endpoint, model: model.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) } : undefined);
    setBusy(false);
    if (!r.ok) return setMsg(friendlyError(r.data.error, "Could not save. Check the fields and try again."));
    setApiKey("");
    onSaved(readMine(r.data));
  }

  return (
    <form className="ai-form" onSubmit={(ev) => { ev.preventDefault(); void call("PUT"); }}>
      <div className="ai-fields">
        <label className="field"><span>Provider</span>
          <select value={endpoint} onChange={(ev) => { setEndpoint(ev.target.value); setMsg(null); }} data-testid="own-ai-endpoint">
            {m.endpoints.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </label>
        <label className="field"><span>Model</span>
          <input value={model} onChange={(ev) => setModel(ev.target.value)} autoComplete="off" spellCheck={false} required
            placeholder="The model id from your provider's docs" data-testid="own-ai-model" />
        </label>
        <label className="field"><span>API key {keySet && <span className="pill" data-state="succeeded" data-testid="own-ai-key-set">Set</span>}</span>
          <input type="password" value={apiKey} onChange={(ev) => setApiKey(ev.target.value)} autoComplete="new-password" spellCheck={false}
            required={!keySet} placeholder={keySet ? "Saved. Type a new key to replace it" : "Paste your API key"} data-testid="own-ai-key" />
          <small>Usage is billed to you by the provider.</small>
        </label>
      </div>
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy || !dirty || !model.trim() || (!keySet && !apiKey.trim())} data-testid="own-ai-save">{busy ? "Saving…" : "Save"}</button>
        {m.own && <TestButton key={String(dirty)} disabled={busy || dirty} />}
        {m.own && <button type="button" className="btn ghost" onClick={() => call("DELETE")} disabled={busy} data-testid="own-ai-remove">Remove</button>}
      </div>
      {dirty && m.own && <p className="meta">Save first, then test the connection.</p>}
      {msg && <p className="error" role="alert">{msg}</p>}
    </form>
  );
}

function InviteRedeem() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  async function redeem(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    const r = await send("/api/me/verify", "POST", { inviteCode: code.trim() });
    setBusy(false);
    if (!r.ok) return setMsg(friendlyError(r.data.error, "That invite code isn't right."));
    location.reload(); // the whole app switches to the owner's engine
  }
  return (
    <details className="more">
      <summary>Have an invite code?</summary>
      <form className="row" onSubmit={redeem}>
        <label className="field"><span>Invite code</span>
          <input value={code} onChange={(ev) => setCode(ev.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required data-testid="own-ai-invite" />
        </label>
        <button type="submit" className="btn" disabled={busy || !code.trim()} data-testid="own-ai-invite-submit">{busy ? "Checking…" : "Use this Primer's AI"}</button>
      </form>
      {msg && <p className="error" role="alert">{msg}</p>}
    </details>
  );
}

function TestButton({ disabled }: { disabled: boolean }) {
  const [t, setT] = useState<{ s: "idle" } | { s: "running"; id: string } | { s: "done"; ok: boolean; text: string }>({ s: "idle" });
  const id = t.s === "running" ? t.id : null;
  useEffect(() => {
    if (!id) return;
    let stop = false, n = 0;
    const tick = async () => {
      const r = await fetch(`/api/ai/test/${encodeURIComponent(id)}`).catch(() => null);
      if (stop) return;
      const d = obj(await r?.json().catch(() => ({})));
      const status = s(d.status), ms = typeof d.latencyMs === "number" ? d.latencyMs : null;
      if (r?.status === 404 || status === "failed" || status === "error" || d.error) return setT({ s: "done", ok: false, text: friendlyError(d.error, "The test did not finish.") });
      if (r?.ok && status && !["queued", "pending", "running"].includes(status)) {
        return setT({ s: "done", ok: true, text: `Connected. Answered in ${ms === null ? "?" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`}.` });
      }
      // ponytail: 3 minutes covers a cold local model; past that, call it a timeout.
      if (++n > 90) setT({ s: "done", ok: false, text: "No answer after 3 minutes. Is the worker running?" });
    };
    const iv = setInterval(tick, 2000);
    tick();
    return () => { stop = true; clearInterval(iv); };
  }, [id]);

  async function start() {
    setT({ s: "running", id: "" });
    const r = await send<{ id?: string }>("/api/ai/test", "POST");
    if (!r.ok || !r.data.id) setT({ s: "done", ok: false, text: friendlyError(r.data.error, "Could not start the test.") });
    else setT({ s: "running", id: r.data.id });
  }

  const running = t.s === "running";
  return (
    <>
      <button type="button" className="btn" onClick={start} disabled={disabled || running} data-testid="ai-test">
        {running ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <PlugZap size={16} aria-hidden="true" />} {running ? "Testing…" : "Test connection"}
      </button>
      <p className={t.s === "done" && !t.ok ? "error ai-test-result" : "notice ai-test-result"} role="status" aria-live="polite" data-testid="ai-test-result" hidden={t.s === "idle"}>
        {running ? "Sending a short prompt through the worker…" : t.s === "done" ? t.text : ""}
      </p>
    </>
  );
}

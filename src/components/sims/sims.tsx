"use client";

import { useMemo, useRef, useState } from "react";
import { Check, FlaskConical, X } from "lucide-react";
import { NumField, SimShell } from "./sim-shell";
import { consistentHashing, lru, parseSequence, tokenBucket, type SimId } from "./logic";

const BATCHES = 40;

export function HashingSim() {
  const [k, setK] = useState(200);
  const [n, setN] = useState(4);
  const r = useMemo(() => consistentHashing(k, n), [k, n]);
  const batch = Math.ceil(k / BATCHES);
  const frames = Math.ceil(k / batch);
  const at = (deg: number, rad: number) => [120 + rad * Math.sin(deg * 2 * Math.PI), 120 - rad * Math.cos(deg * 2 * Math.PI)];

  const render = (frame: number) => {
    const done = Math.min(k, frame * batch);
    let naive = 0, ring = 0;
    for (let i = 0; i < done; i++) { if (r.keys[i].naiveBefore !== r.keys[i].naiveAfter) naive++; if (r.keys[i].ringBefore !== r.keys[i].ringAfter) ring++; }
    return (
      <div className="sim-hash">
        <svg viewBox="0 0 240 240" className="sim-ring" role="img"
          aria-label={`Hash ring with ${n + 1} servers. ${done} of ${k} keys checked; ${ring} moved on the ring.`}>
          <circle cx="120" cy="120" r="104" className="ring-line" />
          {r.vnodes.map((v, i) => {
            const [x1, y1] = at(v.pos, 98), [x2, y2] = at(v.pos, 110);
            return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className={v.server === n ? "vnode new" : "vnode"} />;
          })}
          {r.keys.map((key, i) => {
            const moved = key.ringBefore !== key.ringAfter;
            const [x, y] = at(key.pos, 86);
            return <circle key={key.key} cx={x} cy={y} r={i < done && moved ? 3.6 : 2.2} className={i >= done ? "key" : moved ? "key moved" : "key stayed"} />;
          })}
        </svg>
        <dl className="sim-stats">
          <div><dt>Keys checked</dt><dd>{done} / {k}</dd></div>
          <div><dt>Moved with hash mod N</dt><dd>{naive}</dd></div>
          <div><dt>Moved on the ring</dt><dd className="accent">{ring}</dd></div>
        </dl>
        <p className="meta">Ticks: virtual nodes (new server highlighted). Large dots: keys that moved on the ring.</p>
      </div>
    );
  };

  return (
    <SimShell title="Consistent hashing" paramsKey={`${k}:${n}`} frames={frames} tickMs={60} render={render}
      question={`${k} keys are spread over ${n} cache servers with hash(key) mod ${n}. You add one server, so it becomes mod ${n + 1}. What share of keys now map to a different server?`}
      guess={{ label: "Keys that move", min: 0, max: 100, unit: "%" }}
      actual={r.naivePct}
      summary={<p>Hash mod N moved <strong>{r.naiveMoved}</strong> of {k} keys ({r.naivePct}%). A hash ring with 100 virtual nodes per server moved <strong>{r.ringMoved}</strong> ({r.ringPct}%).</p>}
      explain={`With mod N, a key stays put only when hash mod ${n} equals hash mod ${n + 1}, which happens for about 1 in ${n + 1} keys, so roughly ${Math.round((n / (n + 1)) * 100)}% move and the cache goes cold. On a ring each server owns arcs; the new server only takes over the arcs just before its own virtual nodes, about 1/${n + 1} (${Math.round(100 / (n + 1))}%) of the keys.`}
      controls={<div className="grid-2"><NumField label="Keys (K)" value={k} min={10} max={1000} onChange={setK} /><NumField label="Servers (N)" value={n} min={1} max={10} onChange={setN} /></div>} />
  );
}

export function RateLimitSim() {
  const [cap, setCap] = useState(5);
  const [rate, setRate] = useState(2);
  const [count, setCount] = useState(20);
  const [gap, setGap] = useState(100);
  const r = useMemo(() => tokenBucket(cap, rate, count, gap), [cap, rate, count, gap]);

  const render = (frame: number) => {
    const last = frame > 0 ? r.steps[frame - 1] : null;
    const tokens = last ? last.after : cap;
    return (
      <div className="sim-bucket">
        <div className="sim-meter">
          <span className="meta">Tokens</span>
          <div className="bar"><i style={{ width: `${(tokens / cap) * 100}%` }} /></div>
          <span className="sim-strong">{tokens.toFixed(1)} / {cap}</span>
        </div>
        <p className="meta">t = {last ? last.t : 0} ms{last ? ` · request ${frame}: ${last.accepted ? "allowed" : "rejected, bucket empty"}` : ""}</p>
        <ol className="sim-reqs" aria-label="Requests">
          {r.steps.map((s, i) => (
            <li key={i} data-state={i >= frame ? "pending" : s.accepted ? "ok" : "no"}>
              {i < frame ? (s.accepted ? <Check size={14} aria-label="allowed" /> : <X size={14} aria-label="rejected" />) : <span className="sr-only">pending</span>}
            </li>
          ))}
        </ol>
        <p className="meta">Allowed so far: {r.steps.slice(0, frame).filter((s) => s.accepted).length}</p>
      </div>
    );
  };

  const burstMs = (count - 1) * gap;
  return (
    <SimShell title="Token-bucket rate limiter" paramsKey={`${cap}:${rate}:${count}:${gap}`} frames={count} tickMs={350} render={render}
      question={`A bucket holds ${cap} tokens and refills ${rate} per second. It starts full. ${count} requests arrive ${gap} ms apart, each needing one token. How many get through?`}
      guess={{ label: "Requests allowed", min: 0, max: count }}
      actual={r.allowed}
      summary={<p><strong>{r.allowed}</strong> allowed, <strong>{r.rejected}</strong> rejected over {burstMs} ms.</p>}
      explain={`The full bucket absorbs the first ${cap} requests at once. After that, only refill counts: ${rate} per second over ${burstMs} ms adds about ${((rate * burstMs) / 1000).toFixed(1)} tokens, and a request is allowed only when a whole token is waiting. That is why a token bucket allows short bursts but caps the average rate.`}
      controls={<div className="grid-2">
        <NumField label="Capacity" value={cap} min={1} max={20} onChange={setCap} />
        <NumField label="Refill per second" value={rate} min={0} max={20} onChange={setRate} />
        <NumField label="Requests" value={count} min={1} max={40} onChange={setCount} />
        <NumField label="Gap between requests (ms)" value={gap} min={0} max={2000} step={50} onChange={setGap} />
      </div>} />
  );
}

export function LruSim() {
  const [cap, setCap] = useState(3);
  const [seqText, setSeqText] = useState("A B C A D B E A B C");
  const seq = useMemo(() => parseSequence(seqText), [seqText]);
  const r = useMemo(() => lru(cap, seq), [cap, seq]);

  const render = (frame: number) => {
    const last = frame > 0 ? r.steps[frame - 1] : null;
    const cache = last?.cache ?? [];
    return (
      <div className="sim-lru">
        <ol className="sim-seq" aria-label="Access sequence">
          {seq.map((key, i) => (
            <li key={i} data-state={i >= frame ? "pending" : r.steps[i].hit ? "ok" : "no"} aria-current={i === frame - 1 || undefined}>
              {key}<span className="sr-only">{i < frame ? (r.steps[i].hit ? " hit" : " miss") : ""}</span>
            </li>
          ))}
        </ol>
        <div className="sim-slots" aria-label="Cache, most recently used first">
          {Array.from({ length: cap }, (_, i) => <span key={i} data-empty={!cache[i] || undefined}>{cache[i] ?? "empty"}</span>)}
        </div>
        <p className="meta">Left is most recently used.{last ? ` ${last.key}: ${last.hit ? "hit" : "miss"}${last.evicted ? `, evicted ${last.evicted}` : ""}.` : ""}</p>
        <p className="meta">Hits so far: {r.steps.slice(0, frame).filter((s) => s.hit).length}</p>
      </div>
    );
  };

  return (
    <SimShell title="LRU cache" paramsKey={`${cap}:${seq.join(",")}`} frames={seq.length} tickMs={600} render={render}
      question={`A cache holds ${cap} items and evicts the least recently used one when full. It starts empty. Accesses: ${seq.join(" ")}. How many are hits?`}
      guess={{ label: "Cache hits", min: 0, max: seq.length }}
      actual={r.hits}
      summary={<p><strong>{r.hits}</strong> hits and <strong>{r.misses}</strong> misses out of {seq.length} accesses.</p>}
      explain={`Every first access is a miss. A repeat is a hit only if fewer than ${cap} other distinct items were used since its last access; otherwise it was already evicted. Reusing recent items is what makes LRU pay off.`}
      controls={<>
        <NumField label="Capacity" value={cap} min={1} max={8} onChange={setCap} />
        <label className="field"><span>Access sequence <span className="muted">(letters or words, up to 30)</span></span>
          <input value={seqText} onChange={(e) => setSeqText(e.target.value)} />
        </label>
      </>} />
  );
}

export function Sim({ id }: { id: SimId }) {
  return id === "hashing" ? <HashingSim /> : id === "rate-limit" ? <RateLimitSim /> : <LruSim />;
}

/** "Run the simulation" button that opens the sim in a dialog; the sim only mounts while the dialog is open. */
export function SimDialogButton({ id }: { id: SimId }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="chip-btn" data-testid="sim-open" onClick={() => { setOpen(true); ref.current?.showModal(); }}>
        <FlaskConical size={16} aria-hidden="true" /> Run the simulation
      </button>
      <dialog ref={ref} className="sheet sim-dialog" aria-label="Simulation" onClose={() => setOpen(false)}>
        <div className="sheet-head">
          <span />
          <form method="dialog"><button className="icon-btn" aria-label="Close"><X size={20} aria-hidden="true" /></button></form>
        </div>
        {open && <Sim id={id} />}
      </dialog>
    </>
  );
}

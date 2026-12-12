// Edits the how-to clips into one README video: docs/media/walkthrough.mp4 (+ walkthrough.gif, the moving README preview).
// Intro card, one chapter per clip with a sidebar of timed captions (the active one highlighted), eased zooms on the key
// moment, crossfades, outro card. Needs ffmpeg and Google Chrome (cards and panels are HTML, so ffmpeg needs no text support).
// Sources live in docs/media/clips/<name>.mp4. A fresh recording from record-howto.mjs (/tmp/primer-rec/<name>.webm, or
// <name>.1/.2.webm for two-part clips) replaces its clip first, trimmed by its .trim file.
// Music: an original ambient bed synthesized here (no licensing questions); MUSIC=<audio file> uses that track instead.
// Usage: node e2e/walkthrough.mjs
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const REC = "/tmp/primer-rec", TMP = "/tmp/primer-walkthrough", MEDIA = "docs/media", CLIPS = `${MEDIA}/clips`;
const W = 1920, H = 1080, FADE = 0.5;
mkdirSync(TMP, { recursive: true });
mkdirSync(CLIPS, { recursive: true });
const ff = (...a) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a], { stdio: "inherit" });
const dur = (f) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
const enc = ["-r", "30", "-c:v", "libx264", "-crf", "20", "-preset", "slow", "-pix_fmt", "yuv420p"];

// Fresh recordings → clips: drop each part's blank lead-in, join two-part clips. Each clip is converted once per run.
const parts = (n) => existsSync(`${REC}/${n}.webm`) ? [n] : existsSync(`${REC}/${n}.1.webm`) ? [`${n}.1`, `${n}.2`] : [];
const lead = (p) => readFileSync(`${REC}/${p}.trim`, "utf8");
const done = new Set();
const clip = (n) => {
  const ps = parts(n);
  if (ps.length && !done.has(n)) {
    const ins = ps.flatMap((p) => ["-ss", lead(p), "-i", `${REC}/${p}.webm`]);
    const join = ps.map((_, i) => `[${i}:v]setpts=PTS-STARTPTS,fps=30[v${i}];`).join("") + ps.map((_, i) => `[v${i}]`).join("") + `concat=n=${ps.length}:v=1[v]`;
    ff(...ins, "-filter_complex", join, "-map", "[v]", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", `${CLIPS}/${n}.mp4`);
    done.add(n);
  }
  return `${CLIPS}/${n}.mp4`;
};

// Still spans: a frame "moves" when both the top and the bottom third change (a scroll or a new page). A pointer, a caret
// or a popover opening in one place doesn't count, so a zoom can stay on screen through them but never through a scroll.
function stillSpans(src) {
  const w = 160, h = 99, n = w * h;
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", src, "-vf", `fps=30,scale=${w}:${h},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1e9 });
  const band = (o, r0, r1) => { let c = 0; for (let i = r0 * w; i < r1 * w; i++) if (Math.abs(raw[o + i] - raw[o - n + i]) > 40) c++; return c / ((r1 - r0) * w); };
  const moving = [false];
  for (let o = n; o + n <= raw.length; o += n) moving.push(Math.min(band(o, 0, 33), band(o, 66, 99)) > 0.015);
  const spans = [];
  let s = null;
  [...moving, true].forEach((m, i) => { if (!m && s === null) s = i; if (m && s !== null) { spans.push([s / 30, i / 30]); s = null; } });
  return spans;
}

// Where find-jobs part 2 (the results) starts in the joined clip.
clip("find-jobs");
const p2 = parts("find-jobs").length ? dur(`${REC}/find-jobs.1.webm`) - Number(lead("find-jobs.1")) : 16.476;

// [from, to, caption, zoom?] in seconds of each clip (to = null: the clip's end). Gaps between steps are cut.
// zoom: { at, x, y, z } pushes in on (x, y), fractions of the clip, around clip time `at`. It runs only inside the still span
// containing `at` (and its step), at most 5 s, easing in and out; desktop only (on the narrow mobile frame it cuts words off).
const CHAPTERS = [
  { title: "Start here", name: "dashboard", steps: [
    [0, 3, "Start a goal three ways: learn a topic, learn for a job, or prepare for an interview"],
    [3, 8.5, "Every page has a How to use guide", { at: 5.5, x: 0.4, y: 0.6, z: 1.5 }],
    [8.5, null, "Home tracks it all, down to your interview loop and plan to get hired", { at: 12, x: 0.45, y: 0.6, z: 1.35 }] ] },
  { title: "Find jobs that fit", name: "find-jobs", steps: [
    [0, 9, "Type a role and a location, then press Run now"],
    [p2, p2 + 6, "Every match gets a fit score, the reasons for it and the skills you're missing", { at: 20.5, x: 0.22, y: 0.48, z: 1.9 }],
    [p2 + 6, p2 + 14, "Narrow it down: experience, fit, salary, work mode, seniority, date posted", { at: 26, x: 0.55, y: 0.28, z: 1.3 }],
    [p2 + 14, null, "Sort by newest and save the jobs you want"] ] },
  { title: "Track and apply", name: "track-and-apply", steps: [
    [0, 5, "Saved jobs land in the Tracker, with details and a timeline"],
    [5, 11.5, "Prepare application: cover letter, screening answers and a tailored resume, from your own facts"] ] },
  { title: "Tailor your resume", name: "tailor-resume", steps: [
    [2, 7.8, "Pick a job and press Tailor my resume"],
    [7.8, 12, "Fit score before and after, the skills to add and the gaps to learn", { at: 9.5, x: 0.35, y: 0.7, z: 1.45 }],
    [12, null, "Accept the rewrites you want. Your master resume never changes"] ] },
  { title: "Fix your profiles", name: "profiles", steps: [
    [0, 4, "LinkedIn, Naukri, GitHub and 16 more, grouped by how much they matter"],
    [4, 10, "See what recruiters see: a score and what to fix", { at: 5.7, x: 0.4, y: 0.72, z: 1.6 }],
    [10, null, "Better wording, built only from facts in your resume", { at: 20, x: 0.35, y: 0.35, z: 1.5 }] ] },
  { title: "Know the market", name: "trends", steps: [
    [0, 3.8, "Skill trends: what employers hiring for your role ask for"],
    [3.8, null, "You vs the top 12: the skills you show and the ones you're missing", { at: 6, x: 0.5, y: 0.7, z: 1.6 }] ] },
  { title: "Bank your stories", name: "stories", steps: [
    [0, 6, "Short, true answers to \"tell me about a time…\", and how to write them", { at: 3, x: 0.5, y: 0.5, z: 1.5 }],
    [6, null, "Write one yourself, tagged with the skills it shows, or draft from your resume", { at: 10, x: 0.4, y: 0.5, z: 1.5 }] ] },
  { title: "Prepare for the interview", name: "interview-prep", mobile: true, steps: [
    [0, 10, "Each topic opens with a likely question: answer first, then reveal the outline"],
    [10, 24, "Mock interview: answer in writing, against the clock"],
    [24, null, "Scored 0 to 5 on five skills, with what worked, what to improve and a follow-up"] ] },
  { title: "Learn the missing skills", name: "learn-feed", mobile: true, steps: [
    [0, 6, "Key points first. Press Got it when it clicks"],
    [6, 16, "Quick checks explain the right answer"],
    [16, null, "Deeper opens a sourced article with slides. Back returns to the same card"] ] },
  { title: "Keep it on your Board", name: "board", steps: [
    [0, 4, "Cards you save land on your Board"],
    [4, null, "Move them from To explore to Done, with a note and comments", { at: 9, x: 0.83, y: 0.48, z: 1.7 }] ] },
  { title: "Make it yours", name: "settings", steps: [
    [0, 2.6, "Set your target role, level and region"],
    [2.6, 7, "Pick the AI engine: a local model, an API key or your subscription", { at: 4, x: 0.45, y: 0.7, z: 1.6 }],
    [7, null, "Four themes, including dark and high contrast"] ] },
];
// Video slot inside the frame: desktop 1280x800 → 1344x840, mobile 412x914 → 406x900.
const slot = (m) => m ? { x: 997, y: 90, w: 406, h: 900 } : { x: 528, y: 120, w: 1344, h: 840 };

const CSS = `*{margin:0;box-sizing:border-box}body{width:${W}px;height:${H}px;background:#0b0c0e;color:#eef0f2;
  font-family:-apple-system,"SF Pro Display","Inter",Helvetica,sans-serif;overflow:hidden;position:relative}
  .mark{display:flex;align-items:center;gap:14px;font-weight:700;font-size:30px;letter-spacing:-.02em}
  .mark i{width:34px;height:34px;border-radius:9px;background:#d4f53c;display:block}
  .mono{font-family:"SF Mono",Menlo,monospace;color:#a0a6b0;letter-spacing:.08em}`;
const page = (body) => `<!doctype html><style>${CSS}</style><body>${body}</body>`;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const two = (n) => String(n).padStart(2, "0");

function panel(ci, si) {
  const c = CHAPTERS[ci], s = slot(c.mobile);
  const steps = c.steps.map(([, , t], i) => `<li style="padding:16px 0 16px 26px;border-left:4px solid ${i === si ? "#d4f53c" : "#2a2d33"};
    color:${i === si ? "#eef0f2" : "#5c6270"};font-size:${i === si ? 27 : 22}px;line-height:1.3;font-weight:${i === si ? 600 : 400}">${esc(t)}</li>`).join("");
  const dots = CHAPTERS.map((_, i) => `<span style="flex:1;height:5px;border-radius:3px;background:${i < ci ? "#4a5a1a" : i === ci ? "#d4f53c" : "#2a2d33"}"></span>`).join("");
  return page(`<div style="position:absolute;left:64px;top:72px;width:400px;bottom:72px;display:flex;flex-direction:column">
    <div class="mark"><i></i>Primer</div>
    <div class="mono" style="margin-top:80px;font-size:20px">${two(ci + 1)} / ${two(CHAPTERS.length)}</div>
    <h1 style="font-size:52px;line-height:1.05;letter-spacing:-.03em;margin-top:14px">${esc(c.title)}</h1>
    <ul style="list-style:none;padding:0;margin-top:40px">${steps}</ul>
    <div style="margin-top:auto;display:flex;gap:6px">${dots}</div></div>
    <div style="position:absolute;left:${s.x - 2}px;top:${s.y - 2}px;width:${s.w + 4}px;height:${s.h + 4}px;border:2px solid #2a2d33;
      border-radius:6px;box-shadow:0 30px 80px rgb(0 0 0/.6), 0 0 0 1px #d4f53c22"></div>`);
}
const card = (big, small, foot) => page(`<div style="position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:0 160px">
  <div class="mark" style="font-size:40px"><i style="width:46px;height:46px;border-radius:12px"></i>Primer</div>
  <h1 style="font-size:84px;line-height:1.02;letter-spacing:-.035em;margin-top:56px;max-width:1400px">${big}</h1>
  <p style="font-size:32px;color:#a0a6b0;margin-top:36px;max-width:1300px;line-height:1.35">${small}</p>
  <p class="mono" style="font-size:22px;margin-top:72px">${foot}</p></div>`);

// Render every card and caption panel to PNG.
const browser = await chromium.launch({ channel: "chrome" });
const tab = await browser.newPage({ viewport: { width: W, height: H } });
const shot = async (html, file) => { await tab.setContent(html); await tab.screenshot({ path: file }); return file; };
await shot(card("Find the job. Tailor the resume. <span style=\"color:#d4f53c\">Nail the interview.</span>",
  "A self-hosted job-search companion. It prepares everything; you apply on the employer's site.", "A quick tour"), `${TMP}/intro.png`);
await shot(card("Open source. <span style=\"color:#d4f53c\">Yours to run.</span>",
  "Runs on a local model, your own API key, or your Claude / ChatGPT subscription. Your data stays on your server.",
  "github.com/madhurparwal78/primer"), `${TMP}/outro.png`);
for (const [ci, c] of CHAPTERS.entries()) for (const si of c.steps.keys()) await shot(panel(ci, si), `${TMP}/p${ci}-${si}.png`);
// Play button for the README preview (transparent around it).
await tab.setViewportSize({ width: 140, height: 140 });
await tab.setContent(`<body style="margin:0;background:transparent"><div style="width:140px;height:140px;border-radius:50%;background:rgb(11 12 14/.72);
  box-shadow:0 0 0 4px #d4f53c;display:grid;place-items:center"><div style="margin-left:12px;width:0;height:0;border-left:46px solid #d4f53c;
  border-top:30px solid transparent;border-bottom:30px solid transparent"></div></div></body>`);
await tab.screenshot({ path: `${TMP}/play.png`, omitBackground: true });
await browser.close();

// Zoom curve in step-relative seconds: 1 outside [a, b], easing (smoothstep) to z over 0.6 s at each end.
const ease = (z, a, b) => {
  const ramp = (u) => `(${u})*(${u})*(3-2*(${u}))`, t = "on/30";
  return `1+${z - 1}*min(${ramp(`clip((${t}-${a.toFixed(2)})/0.6,0,1)`)},${ramp(`clip((${b.toFixed(2)}-${t})/0.6,0,1)`)})`;
};
// Keep the focus point centred as far as the frame edges allow.
const pan = (f, d) => `clip(${f}*${d}-${d}/zoom/2,0,${d}-${d}/zoom)`;
const still = (png, sec, out) => { ff("-loop", "1", "-t", String(sec), "-i", png, ...enc, out); return out; };

// One segment per card / chapter: each caption step is its slice of the clip over its panel, then the steps are joined.
const segs = [still(`${TMP}/intro.png`, 4, `${TMP}/s-intro.mp4`)];
for (const [ci, c] of CHAPTERS.entries()) {
  const src = clip(c.name), s = slot(c.mobile), end = dur(src), spans = stillSpans(src), list = [];
  for (const [si, [from, to, , zoom]] of c.steps.entries()) {
    const stop = Math.min(to ?? end, end), len = stop - from, out = `${TMP}/c${ci}-${si}.mp4`;
    let fit = `scale=${s.w}:${s.h}:flags=lanczos`;
    if (zoom && !c.mobile) {
      const [s0, s1] = spans.find(([a, b]) => a <= zoom.at && zoom.at <= b) ?? [zoom.at, zoom.at];
      const a = Math.max(s0, from, zoom.at - 2.5), b = Math.min(s1, stop - 0.1, a + 5);
      if (b - a < 1.8) console.warn(`skip zoom: ${c.name} @${zoom.at}s, only ${(b - a).toFixed(1)}s still`);
      // Upscale 2x first so zoompan's whole-pixel crop moves in half-pixel steps (no shimmer).
      else fit = `scale=${s.w * 2}:${s.h * 2}:flags=lanczos,zoompan=z='${ease(zoom.z, a - from, b - from)}':x='${pan(zoom.x, "iw")}':y='${pan(zoom.y, "ih")}':d=1:s=${s.w}x${s.h}:fps=30`;
    }
    ff("-loop", "1", "-t", String(len), "-i", `${TMP}/p${ci}-${si}.png`, "-ss", String(from), "-t", String(len), "-i", src, "-filter_complex",
      `[1:v]setpts=PTS-STARTPTS,fps=30,${fit}[v];[0:v][v]overlay=${s.x}:${s.y}:shortest=1`, ...enc, out);
    list.push(out);
  }
  writeFileSync(`${TMP}/c${ci}.txt`, list.map((p) => `file '${p}'`).join("\n"));
  ff("-f", "concat", "-safe", "0", "-i", `${TMP}/c${ci}.txt`, "-c", "copy", `${TMP}/s-c${ci}.mp4`);
  segs.push(`${TMP}/s-c${ci}.mp4`);
}
segs.push(still(`${TMP}/outro.png`, 4, `${TMP}/s-outro.mp4`));

// Crossfade every segment into the next.
const lens = segs.map(dur);
let chain = "", prev = "[0:v]", t = 0;
for (let i = 1; i < segs.length; i++) {
  t += lens[i - 1] - FADE;
  const out = i === segs.length - 1 ? "[out]" : `[x${i}]`;
  chain += `${prev}[${i}:v]xfade=transition=fade:duration=${FADE}:offset=${t.toFixed(3)}${out};`;
  prev = out;
}
ff(...segs.flatMap((f) => ["-i", f]), "-filter_complex", chain.slice(0, -1), "-map", "[out]", ...enc, "-crf", "24", `${TMP}/silent.mp4`);

// Music: slow warm chords (Cmaj9, Am9, Fmaj7, G6/9, 8 s each) swelling in and out, a soft bell arpeggio over them, a
// little reverb; faded in and out, kept well under speech level.
const total = dur(`${TMP}/silent.mp4`);
const hz = (n) => (440 * 2 ** ((n - 69) / 12)).toFixed(3); // MIDI note → Hz
const CHORDS = [[48, 52, 55, 59, 62], [45, 48, 52, 55, 59], [41, 45, 48, 52, 57], [43, 47, 50, 52, 57]];
const pick = (exprs, idx) => exprs.reduceRight((acc, e, i) => (i === exprs.length - 1 ? e : `if(eq(${idx},${i}),${e},${acc})`), "");
const chordIdx = "mod(floor(t/8),4)";
const pad = pick(CHORDS.map((c) => c.map((n) => `sin(2*PI*${hz(n)}*t)+0.3*sin(2*PI*${hz(n + 12)}*t)`).join("+")), chordIdx);
const swell = "pow(sin(PI*mod(t,8)/8),0.6)";
const bell = pick(CHORDS.map((c) => pick([c[2] + 24, c[3] + 12, c[4] + 12, c[1] + 24].map((n) => `sin(2*PI*${hz(n)}*t)`), "mod(floor(t/0.5),4)")), chordIdx);
const audio = `${TMP}/music.m4a`;
if (process.env.MUSIC) ff("-stream_loop", "-1", "-i", process.env.MUSIC, "-t", String(total), "-af", `afade=in:d=2,afade=out:st=${total - 3}:d=3,volume=0.6`, "-c:a", "aac", "-b:a", "160k", audio);
else ff("-f", "lavfi", "-i", `aevalsrc='0.018*(${pad})*${swell}+0.035*(1-exp(-70*mod(t,0.5)))*exp(-5*mod(t,0.5))*(${bell})':s=44100:d=${total}`, "-af",
  `lowpass=f=3200,aecho=0.8:0.6:90|170:0.35|0.22,afade=in:d=3,afade=out:st=${total - 4}:d=4,volume=9dB,alimiter=limit=0.6`, "-c:a", "aac", "-b:a", "160k", audio);
ff("-i", `${TMP}/silent.mp4`, "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "copy", "-shortest", "-movflags", "+faststart", `${MEDIA}/walkthrough.mp4`);

// Chapter start times for the README.
const starts = [];
let at = lens[0] - FADE;
for (const [ci, c] of CHAPTERS.entries()) {
  starts.push(at);
  console.log(`${Math.floor(at / 60)}:${two(Math.floor(at % 60))} ${c.title}`);
  at += lens[ci + 1] - FADE;
}

// README preview: GitHub won't play an MP4 inline but does animate a GIF. 1.6 s of each chapter, 6 s in (past its
// opening frame), looped, with a play button; it links to the full video.
const clips = starts.map((st, i) => `[0:v]trim=start=${(st + 6).toFixed(2)}:duration=1.6,setpts=PTS-STARTPTS[g${i}];`).join("");
ff("-i", `${MEDIA}/walkthrough.mp4`, "-i", `${TMP}/play.png`, "-filter_complex",
  `${clips}${starts.map((_, i) => `[g${i}]`).join("")}concat=n=${starts.length}:v=1[cat];[cat]fps=10,scale=720:-2:flags=lanczos[s];` +
  `[1:v]scale=80:80[pb];[s][pb]overlay=(W-w)/2:(H-h)/2,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[pal];` +
  `[b][pal]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, "-loop", "0", `${MEDIA}/walkthrough.gif`);
console.log(`total ${dur(`${MEDIA}/walkthrough.mp4`).toFixed(1)}s`);

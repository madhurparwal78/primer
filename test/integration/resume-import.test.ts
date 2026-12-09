import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { importJob } from "@/lib/resume-import";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { POST as importRoute } from "@/app/api/resume/import/route";
import { GET as importGet } from "@/app/api/resume/import/[id]/route";
import { PUT as putResume } from "@/app/api/resume/route";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const fx = (f: string) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url));
const upload = (cookie: string, bytes: Buffer, name: string) => {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], name));
  return importRoute(new Request("http://localhost:3000/api/resume/import", { method: "POST", headers: { cookie }, body: form }));
};
async function signUp(email: string) {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}
let A: { cookie: string; id: string };
let B: { cookie: string; id: string };

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  A = await signUp("a-zimport@example.com");
  B = await signUp("b-zimport@example.com");
});
afterAll(async () => {
  for (const u of [A, B]) { await wipeUser(u.id); await q(`DELETE FROM "user" WHERE id = $1`, [u.id]); }
  await stopBoss();
  await pool.end();
});

describe("resume import", () => {
  it("401 signed out; 415 for non-multipart, wrong magic bytes or type; 413 over 5 MB; 422 without text", async () => {
    expect((await upload("", fx("resume.txt"), "cv.txt")).status).toBe(401);
    expect((await importRoute(new Request("http://x", { method: "POST", headers: { cookie: A.cookie, "content-type": "application/json" }, body: "{}" }))).status).toBe(415);
    expect((await upload(A.cookie, fx("resume.pdf"), "cv.docx")).status).toBe(415);
    expect((await upload(A.cookie, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), "cv.png")).status).toBe(415);
    expect((await upload(A.cookie, Buffer.alloc(5 * 1024 * 1024 + 1, 97), "cv.txt")).status).toBe(413);
    const empty = await upload(A.cookie, Buffer.from("too short"), "cv.txt");
    expect([empty.status, (await empty.json()).code]).toEqual([422, "no_text"]);
  });

  for (const f of ["resume.pdf", "resume.docx", "resume.txt"]) {
    it(`${f}: 202, worker drafts a grounded resume, text deleted, private`, async () => {
      const res = await upload(A.cookie, fx(f), f);
      expect(res.status).toBe(202);
      const { id } = await res.json();
      expect((await (await importGet(new Request("http://x", { headers: { cookie: A.cookie } }), ctx(id))).json()).status).toBe("queued");
      await importJob.process(id);
      const body = await (await importGet(new Request("http://x", { headers: { cookie: A.cookie } }), ctx(id))).json();
      expect(body.status).toBe("ready");
      expect(body.draft).toMatchObject({ name: "Sam Rivera", email: "sam@example.com", skills: ["Go", "PostgreSQL", "Docker", "Python"] });
      expect(body.draft.experience).toHaveLength(1); // the mock's invented "Initech" entry is gone
      expect(body.draft.experience[0].bullets).toContain("Built REST APIs in Go for parcel booking used by 300 merchants");
      expect(JSON.stringify(body.draft)).not.toMatch(/Google|300%|Initech/);
      expect(body.warnings.join(" ")).toMatch(/left out/);
      expect((await q<{ text: string | null }>(`SELECT text FROM resume_imports WHERE id = $1`, [id]))[0].text).toBeNull();
      expect((await importGet(new Request("http://x", { headers: { cookie: B.cookie } }), ctx(id))).status).toBe(404);
      // The reviewed draft saves as the master through the existing PUT.
      const put = await putResume(new Request("http://x", { method: "PUT", headers: { cookie: A.cookie, "content-type": "application/json" }, body: JSON.stringify(body.draft) }));
      expect(put.status).toBe(200);
    });
  }

  it("model failure: deterministic fallback parser", async () => {
    const llm = await import("@/lib/llm");
    const spy = vi.spyOn(llm, "llmObject").mockRejectedValueOnce(new Error("model down"));
    const { id } = await (await upload(A.cookie, fx("resume.txt"), "resume.txt")).json();
    await importJob.process(id);
    const body = await (await importGet(new Request("http://x", { headers: { cookie: A.cookie } }), ctx(id))).json();
    expect(body.draft.experience[0]).toMatchObject({ company: "Parcelly", start: "2022", end: "Present" });
    expect(body.warnings.join(" ")).toMatch(/simple parser/);
    spy.mockRestore();
  });

  it("per-user daily cap", async () => {
    process.env.IMPORT_DAILY_CAP = "4"; // A has made 4 imports above
    try {
      const r = await upload(A.cookie, fx("resume.txt"), "resume.txt");
      expect([r.status, (await r.json()).code]).toEqual([429, "daily_limit"]);
      expect((await upload(B.cookie, fx("resume.txt"), "resume.txt")).status).toBe(202);
    } finally {
      delete process.env.IMPORT_DAILY_CAP;
    }
  });
});

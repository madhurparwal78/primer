import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { getFeed } from "@/lib/feed";
import { hybridSearch } from "@/lib/search";
import { GET as goalGet } from "@/app/api/goals/[id]/route";
import { POST as interact } from "@/app/api/interactions/route";
import { POST as report } from "@/app/api/reports/route";
import { GET as adminReports } from "@/app/api/admin/reports/route";
import { POST as adminAction } from "@/app/api/admin/reports/[itemId]/route";
import { GET as deepdiveGet } from "@/app/api/items/[id]/deepdive/route";
import { GET as boardGet } from "@/app/api/board/route";
import { PUT as itemPut } from "@/app/api/board/items/[itemId]/route";
import { POST as notePost } from "@/app/api/board/notes/route";
import { DELETE as entryDelete, PATCH as entryPatch } from "@/app/api/board/entries/[id]/route";
import { GET as commentsGet, POST as commentPost } from "@/app/api/board/entries/[id]/comments/route";
import { DELETE as commentDelete } from "@/app/api/board/comments/[id]/route";
import type { BoardComment, BoardEntry, BoardLiked, FeedCard, HiddenItem, ReportedItem } from "@/lib/types";

const TAG = "zboard";
type U = { cookie: string; id: string };
const get = (u: U, url = "http://localhost:3000/x") => new Request(url, { headers: { cookie: u.cookie } });
const send = (u: U, body: unknown, method = "POST") =>
  new Request("http://localhost:3000/x", { method, headers: { cookie: u.cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = <K extends string>(key: K, value: string) => ({ params: Promise.resolve({ [key]: value } as Record<K, string>) });
const idCtx = (id: string) => ctx("id", id);

async function signUp(email: string): Promise<U> {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}

let O: U, A: U, B: U;
let G1 = "", G2 = "", GB = "";
const items: string[] = [];

const board = async (u: U, query = "") =>
  (await (await boardGet(get(u, `http://localhost:3000/api/board${query}`))).json()) as { entries: BoardEntry[]; liked: BoardLiked[] };
const act = (u: U, goalId: string, itemId: string, kind: string) => interact(send(u, { goalId, itemId, kind }));
const entryOf = async (u: U, itemId: string) => (await board(u)).entries.find((e) => e.itemId === itemId);
const feedItems = async (goalId: string) => (await getFeed(goalId)).flatMap((c: FeedCard) => (c.kind === "item" ? [c.item.id] : []));
const feedSaved = async (goalId: string, itemId: string) => {
  const card = (await getFeed(goalId)).find((c) => c.kind === "item" && c.item.id === itemId);
  return card?.kind === "item" ? card.item.saved : undefined;
};
const feedQuizItems = async (goalId: string) => (await getFeed(goalId)).flatMap((c: FeedCard) => (c.kind === "quiz" ? [c.itemId] : []));

beforeAll(async () => {
  O = await signUp(`o-${TAG}@example.com`);
  A = await signUp(`a-${TAG}@example.com`);
  B = await signUp(`b-${TAG}@example.com`);
  await q(`UPDATE users SET role = 'user' WHERE role = 'owner'`);
  await q(`UPDATE users SET role = 'owner' WHERE id = $1`, [O.id]);
  const goal = async (u: U, title: string) =>
    (await q<{ id: string }>(`INSERT INTO goals (user_id, title) VALUES ($1, $2) RETURNING id`, [u.id, title]))[0].id;
  [G1, G2, GB] = [await goal(A, `${TAG} one`), await goal(A, `${TAG} two`), await goal(B, `${TAG} b`)];
  for (let i = 0; i < 4; i++) {
    const [{ id }] = await q<{ id: string }>(
      `INSERT INTO content_items (type, canonical_url, title, summary, source) VALUES ('article', $1, $2, $3, 'fixture') RETURNING id`,
      [`https://${TAG}.test/${i}`, `${TAG} item ${i}`, `Consensus protocols replicate state with quorums and elected leaders, part ${i}.`]);
    items.push(id);
    for (const g of [G1, G2, GB]) await q(`INSERT INTO goal_items (goal_id, item_id, relevance) VALUES ($1, $2, 0.9)`, [g, id]);
    await q(`INSERT INTO quiz_questions (item_id, question, choices, answer_index) VALUES ($1, $2, $3, 1)`,
      [id, `Which part ${i} statement about quorum consensus holds?`, ["Leaders never fail", "A majority must agree", "Votes are optional"]]);
  }
});

afterAll(async () => {
  await q(`UPDATE users SET role = 'user' WHERE id = $1`, [O.id]); // later files expect the owner slot free (OWNER_EMAIL claim)
  await q(`DELETE FROM goals WHERE id = ANY($1::uuid[])`, [[G1, G2, GB]]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`https://${TAG}.test/%`]);
  await pool.end();
});

describe("board: saved items", () => {
  it("saved state uses the latest save across goals; the entry follows the latest save's goal", async () => {
    const [I] = items;
    expect((await act(A, G1, I, "save")).status).toBe(201);
    expect(await entryOf(A, I)).toMatchObject({ goalId: G1, saved: true, status: "todo", note: "", commentCount: 0, title: `${TAG} item 0` });
    await act(A, G2, I, "save");
    expect(await entryOf(A, I)).toMatchObject({ goalId: G2, saved: true });
    await act(A, G1, I, "unsave"); // latest across goals is now unsave, and the entry has nothing worth keeping
    expect(await entryOf(A, I)).toBeUndefined();
    await act(A, G1, I, "save");
    expect((await board(A, "?filter=saved")).entries.map((e) => e.itemId)).toContain(I);
  });

  it("the feed's saved flag is the cross-goal latest save, like the Board's", async () => {
    const [, , , K] = items;
    await act(A, G1, K, "save");
    expect(await feedSaved(G2, K)).toBe(true); // saved in G1 shows as saved in G2 too
    await act(A, G2, K, "unsave");
    expect(await feedSaved(G1, K)).toBe(false);
    expect((await board(A, "?filter=saved")).entries.map((e) => e.itemId)).not.toContain(K);
  });

  it("interactions need the item linked to the caller's goal; skip never hides a card", async () => {
    const [{ id: loose }] = await q<{ id: string }>(
      `INSERT INTO content_items (type, canonical_url, title, source) VALUES ('article', $1, 'unlinked', 'fixture') RETURNING id`, [`https://${TAG}.test/unlinked`]);
    expect((await act(A, G1, loose, "save")).status).toBe(404);
    expect((await act(A, G1, loose, "view")).status).toBe(404);
    expect((await report(send(A, { goalId: G1, itemId: loose, reason: "thin" }))).status).toBe(404);
    expect((await act(B, GB, items[3], "skip")).status).toBe(201);
    expect(await feedItems(GB)).toContain(items[3]);
  });

  it("saving keeps status and note; unsaving keeps entries that have a note or comments", async () => {
    const [, I, J] = items;
    await act(A, G1, I, "save");
    const put = await itemPut(send(A, { goalId: G1, status: "doing", note: "read section 2" }, "PUT"), ctx("itemId", I));
    expect(put.status).toBe(200);
    await act(A, G2, I, "save");
    expect(await entryOf(A, I)).toMatchObject({ status: "doing", note: "read section 2", goalId: G2 });
    await act(A, G2, I, "unsave");
    expect(await entryOf(A, I)).toMatchObject({ saved: false, note: "read section 2" });
    expect((await board(A, "?filter=saved")).entries.map((e) => e.itemId)).not.toContain(I);

    await act(A, G1, J, "save");
    const entry = (await entryOf(A, J))!;
    expect((await commentPost(send(A, { body: "worth a second look" }), idCtx(entry.id))).status).toBe(201);
    await act(A, G1, J, "unsave");
    expect(await entryOf(A, J)).toMatchObject({ saved: false, commentCount: 1 });
  });

  it("PUT with an empty body creates the row for a linked item; 404 for an unlinked one or another user's goal", async () => {
    const [, , , K] = items;
    const r = await itemPut(send(A, { goalId: G1 }, "PUT"), ctx("itemId", K));
    expect(r.status).toBe(200);
    expect((await r.json()).entry).toMatchObject({ itemId: K, goalId: G1, saved: false, status: "todo", goalTitle: `${TAG} one` });
    expect((await itemPut(send(A, { goalId: GB }, "PUT"), ctx("itemId", K))).status).toBe(404);
    const [{ id: loose }] = await q<{ id: string }>(
      `INSERT INTO content_items (type, canonical_url, title, source) VALUES ('article', $1, 'loose', 'fixture') RETURNING id`, [`https://${TAG}.test/loose`]);
    expect((await itemPut(send(A, { goalId: G1 }, "PUT"), ctx("itemId", loose))).status).toBe(404);
  });

  it("DELETE removes the entry and its comments and unsaves the item in every goal", async () => {
    const [, , J] = items;
    await act(A, G1, J, "save");
    await act(A, G2, J, "save");
    const entry = (await entryOf(A, J))!;
    expect((await entryDelete(send(A, {}, "DELETE"), idCtx(entry.id))).status).toBe(200);
    expect(await entryOf(A, J)).toBeUndefined();
    expect(await q(`SELECT 1 FROM board_comments WHERE entry_id = $1`, [entry.id])).toEqual([]);
    for (const g of [G1, G2]) {
      const card = (await getFeed(g)).find((c) => c.kind === "item" && c.item.id === J);
      expect(card && card.kind === "item" && card.item.saved).toBe(false);
    }
  });

  it("liked items are listed only under the Liked filter", async () => {
    const [I] = items;
    await act(A, G1, I, "like");
    const liked = await board(A, "?filter=liked");
    expect(liked.entries).toEqual([]);
    expect(liked.liked).toEqual([expect.objectContaining({ itemId: I, goalId: G1, saved: true, url: `https://${TAG}.test/0` })]);
    expect((await board(A)).liked).toEqual([]);
    await act(A, G2, I, "unlike");
    expect((await board(A, "?filter=liked")).liked).toEqual([]);
  });
});

describe("board: notes, edits, comments", () => {
  it("free notes, PATCH, comments (oldest first) and deleting one's own comment", async () => {
    const r = await notePost(send(A, { title: "  Interview plan ", note: "start with caching" }));
    expect(r.status).toBe(201);
    const { entry } = (await r.json()) as { entry: BoardEntry };
    expect(entry).toMatchObject({ itemId: null, title: "Interview plan", status: "todo", saved: false, goalId: null });
    expect((await board(A, "?filter=notes")).entries.map((e) => e.id)).toEqual([entry.id]);
    const patched = await entryPatch(send(A, { status: "done", position: 2.5, title: "Plan" }, "PATCH"), idCtx(entry.id));
    expect((await patched.json()).entry).toMatchObject({ status: "done", title: "Plan", note: "start with caching" });
    await commentPost(send(A, { body: "first" }), idCtx(entry.id));
    const second = (await (await commentPost(send(A, { body: "second" }), idCtx(entry.id))).json()).comment as BoardComment;
    const list = (await (await commentsGet(get(A), idCtx(entry.id))).json()).comments as BoardComment[];
    expect(list.map((c) => c.body)).toEqual(["first", "second"]);
    expect((await commentDelete(send(A, {}, "DELETE"), idCtx(second.id))).status).toBe(200);
    expect((await notePost(send(A, { title: "x", goalId: GB }))).status).toBe(404);
  });

  it("comment and note length limits", async () => {
    const { entry } = (await (await notePost(send(A, { title: "limits" }))).json()) as { entry: BoardEntry };
    expect((await entryPatch(send(A, { note: "x".repeat(20_001) }, "PATCH"), idCtx(entry.id))).status).toBe(400);
    expect((await entryPatch(send(A, { note: "x".repeat(20_000) }, "PATCH"), idCtx(entry.id))).status).toBe(200);
    expect((await entryPatch(send(A, { title: "x".repeat(301) }, "PATCH"), idCtx(entry.id))).status).toBe(400);
    expect((await notePost(send(A, { title: "  " }))).status).toBe(400);
    expect((await commentPost(send(A, { body: "x".repeat(2001) }), idCtx(entry.id))).status).toBe(400);
    expect((await commentPost(send(A, { body: "   " }), idCtx(entry.id))).status).toBe(400);
    expect((await commentPost(send(A, { body: "x".repeat(2000) }), idCtx(entry.id))).status).toBe(201);
  });

  it("every route returns 404 for another user's rows", async () => {
    const { entry } = (await (await notePost(send(A, { title: "private" }))).json()) as { entry: BoardEntry };
    const comment = (await (await commentPost(send(A, { body: "mine" }), idCtx(entry.id))).json()).comment as BoardComment;
    expect((await entryPatch(send(B, { note: "hi" }, "PATCH"), idCtx(entry.id))).status).toBe(404);
    expect((await entryDelete(send(B, {}, "DELETE"), idCtx(entry.id))).status).toBe(404);
    expect((await commentsGet(get(B), idCtx(entry.id))).status).toBe(404);
    expect((await commentPost(send(B, { body: "hi" }), idCtx(entry.id))).status).toBe(404);
    expect((await commentDelete(send(B, {}, "DELETE"), idCtx(comment.id))).status).toBe(404);
    expect((await itemPut(send(B, { goalId: G1 }, "PUT"), ctx("itemId", items[0]))).status).toBe(404);
    expect((await board(B)).entries.map((e) => e.id)).not.toContain(entry.id);
    expect((await (await notePost(send(A, { title: "still here" }))).json()).entry.title).toBe("still here");
    expect(await q(`SELECT 1 FROM board_comments WHERE id = $1`, [comment.id])).toHaveLength(1);
  });
});

describe("reports and admin review", () => {
  it("a report requires a reason and hides the card for the reporter in that goal", async () => {
    const [I] = items;
    expect(await feedItems(G1)).toContain(I);
    expect((await report(send(A, { goalId: G1, itemId: I }))).status).toBe(400);
    expect((await report(send(A, { goalId: G1, itemId: I, reason: "nope" }))).status).toBe(400);
    expect((await report(send(A, { goalId: G1, itemId: I, reason: "thin", note: "x".repeat(501) }))).status).toBe(400);
    expect((await report(send(A, { goalId: GB, itemId: I, reason: "thin" }))).status).toBe(404);
    expect((await act(A, G1, I, "report")).status).toBe(400); // only /api/reports records reports now
    expect((await report(send(A, { goalId: G1, itemId: I, reason: "thin", note: "only a title" }))).status).toBe(201);
    expect(await feedItems(G1)).not.toContain(I);
    expect(await feedItems(G2)).toContain(I);
    expect(await q(`SELECT reason, note FROM item_reports WHERE user_id = $1 AND item_id = $2`, [A.id, I])).toEqual([{ reason: "thin", note: "only a title" }]);
  });

  it("admin actions require the owner role", async () => {
    expect((await adminReports(get(A))).status).toBe(403);
    expect((await adminAction(send(A, { action: "hide" }), ctx("itemId", items[0]))).status).toBe(403);
    expect(await q(`SELECT hidden_at FROM content_items WHERE id = $1`, [items[0]])).toEqual([{ hidden_at: null }]);
  });

  it("the owner sees open reports grouped by item", async () => {
    await report(send(B, { goalId: GB, itemId: items[0], reason: "wrong" }));
    const { open, hidden } = (await (await adminReports(get(O))).json()) as { open: ReportedItem[]; hidden: HiddenItem[] };
    const row = open.find((r) => r.itemId === items[0]);
    expect(row).toMatchObject({ reports: 2, reasons: { thin: 1, wrong: 1 }, notes: ["only a title"], url: `https://${TAG}.test/0` });
    expect(row!.goals.map((g) => g.id).sort()).toEqual([G1, GB].sort());
    expect(hidden.map((h) => h.itemId)).not.toContain(items[0]);
  });

  it("Hide everywhere excludes the card from feeds, quizzes, search, counts and the article, keeps Board entries as removed; Unhide restores it", async () => {
    const [I] = items;
    await act(A, G2, I, "save");
    expect(await feedItems(GB)).not.toContain(I); // B reported it in GB
    expect(await feedItems(G2)).toContain(I);
    const r = await adminAction(send(O, { action: "hide" }), ctx("itemId", I));
    expect(await r.json()).toEqual({ ok: true, resolved: 2, removed: 0 });
    expect(await feedItems(G2)).not.toContain(I);
    expect(await feedQuizItems(G2)).not.toContain(I);
    expect(await entryOf(A, I)).toMatchObject({ removed: true, url: null, summary: null, saved: true, title: `${TAG} item 0` });
    expect((await board(A, "?filter=liked")).liked.map((l) => l.itemId)).not.toContain(I);
    expect((await hybridSearch(G2, `${TAG} item`)).map((c) => c.id)).not.toContain(I);
    expect((await hybridSearch(null, `${TAG} item`)).map((c) => c.id)).not.toContain(I);
    expect((await (await goalGet(get(A), idCtx(G2))).json()).counts.items).toBe(3);
    expect((await act(A, G2, I, "save")).status).toBe(404);
    expect((await report(send(A, { goalId: G2, itemId: I, reason: "wrong" }))).status).toBe(404);
    const dd = await deepdiveGet(get(A), idCtx(I));
    expect(dd.status).toBe(404);
    expect((await dd.json()).error).toBe("This card was removed.");
    const after = (await (await adminReports(get(O))).json()) as { open: ReportedItem[]; hidden: HiddenItem[] };
    expect(after.open.map((x) => x.itemId)).not.toContain(I);
    expect(after.hidden.map((h) => h.itemId)).toContain(I);

    expect(await (await adminAction(send(O, { action: "unhide" }), ctx("itemId", I))).json()).toEqual({ ok: true, resolved: 0, removed: 0 });
    expect(await feedItems(G2)).toContain(I);
    expect(await entryOf(A, I)).toMatchObject({ removed: false, url: `https://${TAG}.test/0` });
    expect((await hybridSearch(G2, `${TAG} item`)).map((c) => c.id)).toContain(I);
    expect((await (await goalGet(get(A), idCtx(G2))).json()).counts.items).toBe(4);
    expect((await deepdiveGet(get(A), idCtx(I))).status).toBe(200);
  });

  it("Remove from goal(s) unlinks only the reported goals; Dismiss changes nothing else", async () => {
    const [, I, J] = items;
    await report(send(A, { goalId: G1, itemId: I, reason: "off_topic" }));
    expect(await (await adminAction(send(O, { action: "remove" }), ctx("itemId", I))).json()).toEqual({ ok: true, resolved: 1, removed: 1 });
    expect((await q<{ goal_id: string }>(`SELECT goal_id FROM goal_items WHERE item_id = $1`, [I])).map((r) => r.goal_id).sort()).toEqual([G2, GB].sort());

    await report(send(B, { goalId: GB, itemId: J, reason: "broken_link" }));
    expect(await (await adminAction(send(O, { action: "dismiss" }), ctx("itemId", J))).json()).toEqual({ ok: true, resolved: 1, removed: 0 });
    expect(await q(`SELECT 1 FROM goal_items WHERE item_id = $1`, [J])).toHaveLength(3);
    expect(await q(`SELECT 1 FROM item_reports WHERE item_id = $1 AND resolved_at IS NULL`, [J])).toEqual([]);
    expect((await adminAction(send(O, { action: "nuke" }), ctx("itemId", J))).status).toBe(400);
    expect((await adminAction(send(O, { action: "hide" }), ctx("itemId", "00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });
});

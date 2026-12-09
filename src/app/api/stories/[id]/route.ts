import { z } from "zod";
import { authed, notFound, readJson } from "@/lib/http";
import { deleteStory, STORY_FIELDS, StoryPatch, unresolvedError, updateStory } from "@/lib/stories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = authed(async (user, req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, StoryPatch, STORY_FIELDS);
  if ("response" in body) return body.response;
  const story = await updateStory(user.id, id, body.data);
  if (story && "unresolved" in story) return unresolvedError(story.unresolved);
  return story ? Response.json({ story }) : notFound();
});

export const DELETE = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success || !(await deleteStory(user.id, id))) return notFound();
  return new Response(null, { status: 204 });
});

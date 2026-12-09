import { apiError, authed, readJson } from "@/lib/http";
import { createStory, listStories, MAX_STORIES, STORY_FIELDS, StoryBody, unresolvedError } from "@/lib/stories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => Response.json({ stories: await listStories(user.id) }));

export const POST = authed(async (user, req) => {
  const body = await readJson(req, StoryBody, STORY_FIELDS);
  if ("response" in body) return body.response;
  const story = await createStory(user.id, body.data);
  if (story === "limit") return apiError("story_limit", 409, `You can keep up to ${MAX_STORIES} stories. Delete one first.`);
  if ("unresolved" in story) return unresolvedError(story.unresolved);
  return Response.json({ story }, { status: 201 });
});

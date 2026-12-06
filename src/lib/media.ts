import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "@/lib/config";

/** Rendered MP4s: MEDIA_DIR, else the shared docker volume /app/media, else ./.media for local dev. */
export const mediaDir = () => config.MEDIA_DIR ?? (existsSync("/app/media") ? "/app/media" : path.resolve(".media"));
/** Path is derived from the uuid only — never from stored or user-supplied paths. */
export const videoFile = (id: string) => path.join(mediaDir(), "anim", `${id}.mp4`);

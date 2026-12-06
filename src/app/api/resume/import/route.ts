import { apiError, authed } from "@/lib/http";
import { config } from "@/lib/config";
import { extractText, MAX_FILE_BYTES, requestImport, sniff } from "@/lib/resume-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BAD_FILE = "Upload a PDF, Word (.docx), .txt or .md file up to 5 MB.";

/** multipart field "file". Text is extracted here; the file is never stored. 202 {id}; poll GET /api/resume/import/[id]. */
export const POST = authed(async (user, req) => {
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) return apiError("multipart_required", 415, BAD_FILE);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FILE_BYTES + 64 * 1024) return apiError("file_too_large", 413, BAD_FILE);
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return apiError("invalid_file", 400, BAD_FILE);
  if (file.size > MAX_FILE_BYTES) return apiError("file_too_large", 413, BAD_FILE);
  const buf = Buffer.from(await file.arrayBuffer());
  const kind = sniff(buf, file.name);
  if (!kind) return apiError("unsupported_file", 415, BAD_FILE);
  let text: string;
  try {
    text = await extractText(buf, kind);
  } catch (e) {
    console.warn("[resume-import] extract failed:", e);
    return apiError("unreadable_file", 422, "We couldn't open that file. Try saving it again as PDF or DOCX.");
  }
  if (text.replace(/\s/g, "").length < 50) {
    return apiError("no_text", 422, "We couldn't find text in that file (scanned PDFs aren't supported). Try a DOCX or a text file.");
  }
  const r = await requestImport(user.id, text.slice(0, 30_000));
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can import up to ${config.IMPORT_DAILY_CAP} files a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});

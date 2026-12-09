import { apiError, authed, notFound } from "@/lib/http";
import { config } from "@/lib/config";
import { getResume } from "@/lib/resume";
import { extractText, MAX_FILE_BYTES, sniff } from "@/lib/resume-import";
import { isPlatform, requestPlatformImport } from "@/lib/platform-profiles";
import { PLATFORMS } from "@/lib/platforms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PDF_OR_TEXT = "Upload LinkedIn's \"Save to PDF\" export, or your profile text as a .txt file, up to 5 MB.";
const TEXT_ONLY = "Paste your profile text into a .txt file and upload it (up to 5 MB).";

/**
 * multipart field "file": .txt/.md (pasted profile text), or a PDF where the platform declares an export layout. Parsed deterministically
 * here; only leftover text goes to the worker's model. The file is never stored. 202 {id}; poll GET …/import/[id].
 */
export const POST = authed(async (user, req, { params }: { params: Promise<{ platform: string }> }) => {
  const { platform } = await params;
  if (!isPlatform(platform)) return notFound();
  const pdf = PLATFORMS[platform].import.includes("linkedin-pdf");
  const BAD_FILE = pdf ? PDF_OR_TEXT : TEXT_ONLY;
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) return apiError("multipart_required", 415, BAD_FILE);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FILE_BYTES + 64 * 1024) return apiError("file_too_large", 413, BAD_FILE);
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return apiError("invalid_file", 400, BAD_FILE);
  if (file.size > MAX_FILE_BYTES) return apiError("file_too_large", 413, BAD_FILE);
  const buf = Buffer.from(await file.arrayBuffer());
  const kind = sniff(buf, file.name);
  if (!(kind === "text" || (kind === "pdf" && pdf))) return apiError("unsupported_file", 415, BAD_FILE);
  let text: string;
  try {
    text = await extractText(buf, kind);
  } catch (e) {
    console.warn("[platform-import] extract failed:", e);
    return apiError("unreadable_file", 422, "We couldn't open that file. Save the PDF from LinkedIn again, or paste the text into a .txt file.");
  }
  if (text.replace(/\s/g, "").length < 30) return apiError("no_text", 422, "We couldn't find text in that file. Try pasting your profile text into a .txt file.");
  const { resume } = await getResume(user.id);
  const r = await requestPlatformImport(user.id, platform, text.slice(0, 30_000), resume?.name);
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can import up to ${config.IMPORT_DAILY_CAP} files a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});

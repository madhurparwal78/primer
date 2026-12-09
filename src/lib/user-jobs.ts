import { tailorJob } from "@/lib/tailor";
import { importJob } from "@/lib/resume-import";
import { searchJob } from "@/lib/jobsearch/search";
import { prepJob } from "@/lib/jobsearch/prep";
import { questionGenJob } from "@/lib/question-gen";
import { storyDraftJob } from "@/lib/stories";
import { scoreJob } from "@/lib/mock";
import { briefJob } from "@/lib/brief";
import { platformImportJob, rewriteJob } from "@/lib/platform-profiles";

/** Every defineJob() job: the worker registers a handler and reaps stale rows for each. */
export const USER_JOBS = [tailorJob, importJob, searchJob, prepJob, questionGenJob, storyDraftJob, scoreJob, briefJob, platformImportJob, rewriteJob];

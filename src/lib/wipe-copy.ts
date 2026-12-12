/**
 * What "Delete all my data" removes, in the words Settings shows, with the tables behind each line. Pure (safe to import
 * in client components); storage-wipe-coverage.test.ts checks it covers every table in storage.ts USER_DATA_TABLES.
 */
export const WIPE_COPY: { label: string; tables: string[] }[] = [
  { label: "Goals and progress (likes and quiz answers too)", tables: ["goals", "interactions", "deepdive_requests"] },
  { label: "Board (saved cards, notes and comments) and your card reports", tables: ["board_comments", "board_entries", "item_reports"] },
  { label: "Resume and tailored versions", tables: ["resumes", "resume_versions", "tailor_jobs", "resume_imports"] },
  { label: "Stories", tables: ["stories", "story_drafts"] },
  { label: "Mock interviews", tables: ["mock_sessions", "mock_scorings"] },
  { label: "Tests", tables: ["test_attempts", "question_gens", "interview_questions"] },
  { label: "Job searches and applications", tables: ["job_searches", "job_search_runs", "job_matches", "applications", "apply_preps", "company_briefs"] },
  { label: "Platform profiles (imports and suggestions too)", tables: ["platform_profiles", "platform_profile_imports", "platform_profile_rewrites"] },
  { label: "Career profile", tables: ["career_profiles"] },
  { label: "Your own AI engine (its API key too) and its connection tests", tables: ["user_ai_settings", "ai_tests"] },
];

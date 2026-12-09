import { z } from "zod";
import { q } from "@/lib/db";
import { CAREER_LEVELS, REGIONS, ROLE_FAMILIES } from "@/lib/blueprints";
import type { CareerProfile } from "@/lib/types";

export const ProfileSchema: z.ZodType<CareerProfile> = z.object({
  roleFamily: z.enum(ROLE_FAMILIES),
  roleTitle: z.string().trim().max(120),
  level: z.enum(CAREER_LEVELS),
  region: z.enum(REGIONS),
  yearsExperience: z.number().min(0).max(60).nullable(),
  targetCompanies: z.array(z.string().trim().min(1).max(120)).max(30),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d)).nullish(), // V8 rolls 02-31 over to March
  weeklyHours: z.number().min(1).max(80).nullish(),
});

export async function getProfile(userId: string): Promise<CareerProfile | null> {
  const [row] = await q<{ data: CareerProfile }>(`SELECT data FROM career_profiles WHERE user_id = $1`, [userId]);
  return row?.data ?? null;
}

/** Save; optional keys the caller omits (targetDate, weeklyHours) keep their stored value, an explicit null clears them. */
export async function saveProfile(userId: string, profile: CareerProfile): Promise<CareerProfile> {
  const [row] = await q<{ data: CareerProfile }>(
    `INSERT INTO career_profiles (user_id, data, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET data = career_profiles.data || EXCLUDED.data, updated_at = now() RETURNING data`,
    [userId, JSON.stringify(profile)],
  );
  return row.data;
}

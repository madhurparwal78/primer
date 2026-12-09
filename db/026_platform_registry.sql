-- Platforms are a code registry (src/lib/platforms.ts); routes 404 unknown ids. The column only guards the id's shape.
ALTER TABLE platform_profiles DROP CONSTRAINT IF EXISTS platform_profiles_platform_check;
ALTER TABLE platform_profile_imports DROP CONSTRAINT IF EXISTS platform_profile_imports_platform_check;
ALTER TABLE platform_profile_rewrites DROP CONSTRAINT IF EXISTS platform_profile_rewrites_platform_check;
ALTER TABLE platform_profiles ADD CONSTRAINT platform_profiles_platform_check CHECK (platform ~ '^[a-z0-9_]{1,40}$');
ALTER TABLE platform_profile_imports ADD CONSTRAINT platform_profile_imports_platform_check CHECK (platform ~ '^[a-z0-9_]{1,40}$');
ALTER TABLE platform_profile_rewrites ADD CONSTRAINT platform_profile_rewrites_platform_check CHECK (platform ~ '^[a-z0-9_]{1,40}$');

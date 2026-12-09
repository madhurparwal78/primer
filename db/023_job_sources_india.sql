-- New default job sources (Himalayas, Jobicy): add them to saved searches that used the defaults (they include Remotive).
UPDATE job_searches SET sources = sources || ARRAY['himalayas', 'jobicy']
 WHERE 'remotive' = ANY(sources) AND NOT ('himalayas' = ANY(sources));

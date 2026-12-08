-- Aptitude tests: deterministic quant/logical MCQs (src/lib/aptitude.ts), stored in the attempt like any other question.
ALTER TABLE test_attempts DROP CONSTRAINT IF EXISTS test_attempts_kind_check;
ALTER TABLE test_attempts ADD CONSTRAINT test_attempts_kind_check CHECK (kind IN ('topic', 'interview', 'mixed', 'aptitude'));

-- Add OTP attempt limiting and delivery provider tracking

ALTER TABLE otps
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'local';

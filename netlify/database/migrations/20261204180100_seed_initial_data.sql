-- Initial system policy audit entries (no demo user accounts seeded)

INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason, created_at) VALUES
  ('aud_init_1', 'system', 'System Policy', 'network_policy_enabled', 'system', 'otp_gate', 'Donor OTP phone confirmation required before publishing food listings.', NOW()),
  ('aud_init_2', 'system', 'System Policy', 'privacy_rule_active', 'system', 'pickup_masking', 'Exact pickup addresses and phone numbers masked until donor approves a request.', NOW())
ON CONFLICT (id) DO NOTHING;

-- Accounts of the end-to-end journeys other than the sign-in ones of init-test.sql, loaded by the
-- `seeder` service of docker-compose-e2e.yml right after it (users 2 and 3 exist already). Every
-- account is a returning agent (first_connect = FALSE) with the role `user` and the template password
-- of the Database repository (clear text `password_template`). Two accounts where a journey spends
-- something once (a passkey offer, an alert): CI retries a failed journey once, with the second one.
INSERT INTO users (id, first_name, last_name, email, password, status, first_connect) VALUES
  -- Forgotten password then reset (password-recovery.spec.ts).
  (4, 'Camille', 'Durand', 'agent-recuperation@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  -- Authenticator factor sealed at start-up by seal-totp.mjs (second-factor.spec.ts).
  (5, 'Alix', 'Martin', 'agent-totp@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  (6, 'Sacha', 'Bernard', 'agent-secours@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  (7, 'Noa', 'Petit', 'agent-code-errone@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  -- Passkey created after a password sign-in, then used to sign in (passkey.spec.ts).
  (8, 'Robin', 'Leroy', 'agent-passkey@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  (9, 'Lou', 'Moreau', 'agent-passkey-bis@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  -- Pending security alert shown at sign-in, then acknowledged (security-alert.spec.ts).
  (10, 'Eden', 'Fournier', 'agent-alerte@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  (11, 'Maël', 'Girard', 'agent-alerte-bis@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  -- New address waiting for its confirmation (confirm-email.spec.ts, the requests are in email-changes.sh).
  (12, 'Andrea', 'Roux', 'agent-adresse@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  (13, 'Charlie', 'Faure', 'agent-adresse-bis@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  (14, 'Dominique', 'Blanc', 'agent-adresse-prise@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE),
  (15, 'Morgan', 'Garnier', 'agent-adresse-prise-bis@mairie360.fr', '$argon2id$v=19$m=19456,t=2,p=1$/iKF9PbiDRDs4EKPjlIIhg$UKx9vfwwps250mEP/bYp63CXbEnQGULeUAhDq+az9Aw', 'active', FALSE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_roles (user_id, role_id)
SELECT u.id, r.id FROM users u CROSS JOIN roles r
WHERE u.id BETWEEN 4 AND 15 AND lower(r.name) = 'user'
ON CONFLICT DO NOTHING;

-- Backup codes of agent-secours, stored as the API stores them: argon2id of the normalized code
-- (lowercase, no dash). Clear text: SEC2-ABCD and SEC3-WXYZ (second-factor.spec.ts).
INSERT INTO user_backup_codes (user_id, code_hash) VALUES
  (6, '$argon2id$v=19$m=19456,t=2,p=1$wSku+YzT82iU8NT5cbI/3g$YNkKjmZ59i3mNhP8qqtrXYrhtS7pdU4wXmq79T+XPFo'),
  (6, '$argon2id$v=19$m=19456,t=2,p=1$r5VSTaKGzbF60HoL/+cwlg$1UD99+ptyB2a1Q8vjtFn7L8byVRvv/ia6pFdY9sGrjg');

-- A use of a stolen session of each alert account, as the database records it (session_security_alerts):
-- certain level, from an address the screen masks as 92.184.xxx.xxx.
INSERT INTO session_security_alerts (session_id, user_id, level, ip_address, device_info)
SELECT gen_random_uuid(), u.id, 'certain', '92.184.12.34'::inet,
       'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
FROM users u WHERE u.id IN (10, 11);

-- The mairie accepts passkeys (off by default): the passkey journey creates and uses one. Every password
-- sign-in then proposes one, so the other journeys decline it on their browser (support/journeys.ts).
UPDATE two_factor_policy SET passkey_allowed = TRUE WHERE id = 1;

-- Explicit ids again: move the id sequence past them.
SELECT setval(pg_get_serial_sequence('users', 'id'), (SELECT MAX(id) FROM users));

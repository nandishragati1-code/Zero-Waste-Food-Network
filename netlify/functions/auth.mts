import crypto from "node:crypto";
import type { Config, Context } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import {
  clearSessionCookie,
  getAuthenticatedUser,
  hashPassword,
  jsonError,
  normalizePhone,
  sanitizeUser,
  setSessionCookie,
  uid,
  verifyPassword,
  type DbUserRow
} from "../../lib/auth.mts";

function hashOtpCode(otpId: string, code: string): string {
  return crypto.createHash("sha256").update(`${otpId}:${code}`).digest("hex");
}

function getTwilioConfig() {
  const accountSid = Netlify.env.get("TWILIO_ACCOUNT_SID")?.trim() || "";
  const authToken = Netlify.env.get("TWILIO_AUTH_TOKEN")?.trim() || "";
  const verifyServiceSid = Netlify.env.get("TWILIO_VERIFY_SERVICE_SID")?.trim() || "";
  const fromNumber = Netlify.env.get("TWILIO_FROM_NUMBER")?.trim() || "";
  const allowSimulation = Netlify.env.get("OTP_ALLOW_SIMULATION") === "true";

  if (accountSid && authToken && verifyServiceSid) {
    return { mode: "twilio_verify" as const, accountSid, authToken, verifyServiceSid };
  }
  if (accountSid && authToken && fromNumber) {
    return { mode: "twilio_sms" as const, accountSid, authToken, fromNumber };
  }
  if (allowSimulation) {
    return { mode: "simulation" as const };
  }
  return { mode: "unconfigured" as const };
}

async function twilioPost(path: string, accountSid: string, authToken: string, params: Record<string, string>) {
  const basic = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
  const res = await fetch(path, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams(params).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || `Twilio SMS request failed (${res.status}).`);
  }
  return data;
}

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const subpath = url.pathname.replace(/^\/api\/auth/, "");
  const db = getDatabase();

  try {
    if (subpath === "/register" && req.method === "POST") {
      const body = await req.json();
      const name = String(body.name || "").trim();
      const phone = String(body.phone || "").trim();
      const cleanPhone = normalizePhone(phone);
      const password = String(body.password || "");
      const role = body.role === "recipient" ? "recipient" : "donor";
      const donorKind = String(body.donorKind || (role === "recipient" ? "ngo" : "household"));
      const orgNote = String(body.orgNote || "").trim();
      const neighborhood = String(body.neighborhood || "").trim() || "Local community";

      if (!name) return jsonError("Display name is required.");
      if (!cleanPhone || cleanPhone.length < 7) return jsonError("Please enter a valid phone number.");
      if (password.length < 4) return jsonError("Password must be at least 4 characters.");

      const existing = await db.sql<DbUserRow>`
        SELECT id FROM users WHERE normalized_phone = ${cleanPhone} LIMIT 1
      `;
      if (existing.length > 0) {
        return jsonError("An account with this phone number already exists. Please sign in instead.", 409);
      }

      const id = uid("usr");
      const passwordHash = hashPassword(password);
      const [created] = await db.sql<DbUserRow>`
        INSERT INTO users (
          id, name, role, donor_kind, phone, normalized_phone, phone_verified,
          org_note, neighborhood, account_status, password_hash
        )
        VALUES (
          ${id}, ${name}, ${role}, ${donorKind}, ${phone}, ${cleanPhone}, FALSE,
          ${orgNote}, ${neighborhood}, 'active', ${passwordHash}
        )
        RETURNING *
      `;

      setSessionCookie(req, context, created.id);
      return Response.json({ user: sanitizeUser(created) }, { status: 201 });
    }

    if (subpath === "/login" && req.method === "POST") {
      const body = await req.json();
      const cleanPhone = normalizePhone(body.phone);
      const password = String(body.password || "");

      const rows = await db.sql<DbUserRow>`
        SELECT * FROM users WHERE normalized_phone = ${cleanPhone} LIMIT 1
      `;
      const user = rows[0];
      if (!user) return jsonError("No account found for that phone number.", 401);
      if (!verifyPassword(password, user.password_hash)) {
        return jsonError("Incorrect password.", 401);
      }

      setSessionCookie(req, context, user.id);
      return Response.json({ user: sanitizeUser(user) });
    }

    if (subpath === "/logout" && req.method === "POST") {
      clearSessionCookie(context);
      return Response.json({ ok: true });
    }

    if (subpath === "/profile" && req.method === "PATCH") {
      const user = await getAuthenticatedUser(context);
      if (!user) return jsonError("Sign in required.", 401);

      const body = await req.json();
      const nextName = body.name !== undefined ? String(body.name).trim() || user.name : user.name;
      const nextKind = String(body.donorKind || user.donor_kind);
      const nextOrgNote = body.orgNote !== undefined ? String(body.orgNote).trim() : user.org_note;
      const nextNeighborhood =
        body.neighborhood !== undefined ? String(body.neighborhood).trim() : user.neighborhood;
      const nextPhone = body.phone !== undefined ? String(body.phone).trim() : user.phone;
      const cleanNextPhone = normalizePhone(nextPhone);
      const phoneChanged = cleanNextPhone !== user.normalized_phone;

      if (phoneChanged) {
        if (!cleanNextPhone || cleanNextPhone.length < 7) {
          return jsonError("Please enter a valid phone number.");
        }
        const conflict = await db.sql<DbUserRow>`
          SELECT id FROM users WHERE normalized_phone = ${cleanNextPhone} AND id <> ${user.id} LIMIT 1
        `;
        if (conflict.length > 0) {
          return jsonError("That phone number is already used by another account.", 409);
        }
      }

      const [updated] = await db.sql<DbUserRow>`
        UPDATE users
        SET
          name = ${nextName},
          donor_kind = ${nextKind},
          org_note = ${nextOrgNote},
          neighborhood = ${nextNeighborhood},
          phone = ${nextPhone},
          normalized_phone = ${cleanNextPhone},
          phone_verified = ${phoneChanged ? false : user.phone_verified},
          phone_verified_at = ${phoneChanged ? null : user.phone_verified_at}
        WHERE id = ${user.id}
        RETURNING *
      `;
      return Response.json({ user: sanitizeUser(updated) });
    }

    if (subpath === "/otp/request" && req.method === "POST") {
      const user = await getAuthenticatedUser(context);
      if (!user) return jsonError("Sign in first to confirm your phone number.", 401);

      const twilio = getTwilioConfig();
      if (twilio.mode === "unconfigured") {
        return jsonError(
          "Real SMS OTP is not configured on the server. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID (or TWILIO_FROM_NUMBER) in Netlify environment variables.",
          503
        );
      }

      const body = await req.json();
      const targetPhone = String(body.phone || user.phone || "").trim();
      const cleanPhone = normalizePhone(targetPhone);
      if (!cleanPhone || cleanPhone.length < 7) {
        return jsonError("Enter a valid phone number before requesting a code.");
      }
      if (twilio.mode !== "simulation" && !/^\+[1-9]\d{7,14}$/.test(cleanPhone)) {
        return jsonError("Enter your phone number in international E.164 format (e.g. +14155552671).");
      }

      if (cleanPhone !== user.normalized_phone) {
        const conflict = await db.sql<DbUserRow>`
          SELECT id FROM users WHERE normalized_phone = ${cleanPhone} AND id <> ${user.id} LIMIT 1
        `;
        if (conflict.length > 0) {
          return jsonError("That phone number is already used by another account.", 409);
        }
        await db.sql`
          UPDATE users
          SET phone = ${targetPhone}, normalized_phone = ${cleanPhone}, phone_verified = FALSE, phone_verified_at = NULL
          WHERE id = ${user.id}
        `;
      }

      const otpId = `otp_${user.id}`;
      const prevRows = await db.sql<any>`SELECT created_at FROM otps WHERE id = ${otpId} LIMIT 1`;
      if (prevRows[0]) {
        const elapsedMs = Date.now() - new Date(prevRows[0].created_at).getTime();
        if (elapsedMs < 60 * 1000) {
          const waitSec = Math.ceil((60 * 1000 - elapsedMs) / 1000);
          return jsonError(`Please wait ${waitSec}s before requesting another SMS code.`, 429);
        }
      }

      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      if (twilio.mode === "twilio_verify") {
        await twilioPost(
          `https://verify.twilio.com/v2/Services/${encodeURIComponent(twilio.verifyServiceSid)}/Verifications`,
          twilio.accountSid,
          twilio.authToken,
          { To: cleanPhone, Channel: "sms" }
        );

        await db.sql`
          INSERT INTO otps (id, user_id, phone, normalized_phone, code, provider, attempts, expires_at)
          VALUES (${otpId}, ${user.id}, ${targetPhone}, ${cleanPhone}, 'TWILIO_VERIFY', 'twilio_verify', 0, ${expiresAt})
          ON CONFLICT (id) DO UPDATE SET
            phone = EXCLUDED.phone,
            normalized_phone = EXCLUDED.normalized_phone,
            code = EXCLUDED.code,
            provider = EXCLUDED.provider,
            attempts = 0,
            expires_at = EXCLUDED.expires_at,
            created_at = NOW()
        `;

        return Response.json({
          id: otpId,
          phone: targetPhone,
          delivery: "sms",
          provider: "twilio_verify",
          expiresAt
        });
      }

      const rawCode = String(crypto.randomInt(100000, 1000000));
      const hashedCode = hashOtpCode(otpId, rawCode);

      if (twilio.mode === "twilio_sms") {
        await twilioPost(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilio.accountSid)}/Messages.json`,
          twilio.accountSid,
          twilio.authToken,
          {
            To: cleanPhone,
            From: twilio.fromNumber,
            Body: `Your Zero Waste Food Network verification code is ${rawCode}. It expires in 10 minutes.`
          }
        );

        await db.sql`
          INSERT INTO otps (id, user_id, phone, normalized_phone, code, provider, attempts, expires_at)
          VALUES (${otpId}, ${user.id}, ${targetPhone}, ${cleanPhone}, ${hashedCode}, 'twilio_sms', 0, ${expiresAt})
          ON CONFLICT (id) DO UPDATE SET
            phone = EXCLUDED.phone,
            normalized_phone = EXCLUDED.normalized_phone,
            code = EXCLUDED.code,
            provider = EXCLUDED.provider,
            attempts = 0,
            expires_at = EXCLUDED.expires_at,
            created_at = NOW()
        `;

        return Response.json({
          id: otpId,
          phone: targetPhone,
          delivery: "sms",
          provider: "twilio_sms",
          expiresAt
        });
      }

      // Explicit simulation mode (only when OTP_ALLOW_SIMULATION=true)
      await db.sql`
        INSERT INTO otps (id, user_id, phone, normalized_phone, code, provider, attempts, expires_at)
        VALUES (${otpId}, ${user.id}, ${targetPhone}, ${cleanPhone}, ${hashedCode}, 'simulation', 0, ${expiresAt})
        ON CONFLICT (id) DO UPDATE SET
          phone = EXCLUDED.phone,
          normalized_phone = EXCLUDED.normalized_phone,
          code = EXCLUDED.code,
          provider = EXCLUDED.provider,
          attempts = 0,
          expires_at = EXCLUDED.expires_at,
          created_at = NOW()
      `;

      return Response.json({
        id: otpId,
        phone: targetPhone,
        delivery: "simulation",
        code: rawCode,
        expiresAt
      });
    }

    if (subpath === "/otp/verify" && req.method === "POST") {
      const user = await getAuthenticatedUser(context);
      if (!user) return jsonError("Sign in required.", 401);

      const body = await req.json();
      const codeInput = String(body.code || "").trim();
      if (!/^\d{4,8}$/.test(codeInput)) {
        return jsonError("Enter the numeric verification code sent to your phone.");
      }

      const otpId = `otp_${user.id}`;
      const otpRows = await db.sql<any>`SELECT * FROM otps WHERE id = ${otpId} LIMIT 1`;
      const record = otpRows[0];
      if (!record) return jsonError("No active verification code. Request a new code first.");
      if (Date.now() > new Date(record.expires_at).getTime()) {
        await db.sql`DELETE FROM otps WHERE id = ${otpId}`;
        return jsonError("That one-time code has expired. Please request a new one.");
      }
      if ((record.attempts || 0) >= 5) {
        await db.sql`DELETE FROM otps WHERE id = ${otpId}`;
        return jsonError("Too many failed attempts. Please request a new verification code.", 429);
      }

      if (record.provider === "twilio_verify") {
        const twilio = getTwilioConfig();
        if (twilio.mode !== "twilio_verify") {
          return jsonError("Twilio Verify configuration is missing.", 503);
        }
        const check = await twilioPost(
          `https://verify.twilio.com/v2/Services/${encodeURIComponent(twilio.verifyServiceSid)}/VerificationCheck`,
          twilio.accountSid,
          twilio.authToken,
          { To: record.normalized_phone, Code: codeInput }
        );
        if (check?.status !== "approved") {
          await db.sql`UPDATE otps SET attempts = attempts + 1 WHERE id = ${otpId}`;
          return jsonError("The 6-digit code does not match. Please check your SMS and try again.");
        }
      } else {
        const expectedHash = String(record.code || "");
        const actualHash = hashOtpCode(otpId, codeInput);
        const expBuf = Buffer.from(expectedHash);
        const actBuf = Buffer.from(actualHash);
        if (expBuf.length !== actBuf.length || !crypto.timingSafeEqual(expBuf, actBuf)) {
          await db.sql`UPDATE otps SET attempts = attempts + 1 WHERE id = ${otpId}`;
          return jsonError("The 6-digit code does not match. Please check and try again.");
        }
      }

      const [updated] = await db.sql<DbUserRow>`
        UPDATE users
        SET
          phone = ${record.phone},
          normalized_phone = ${record.normalized_phone},
          phone_verified = TRUE,
          phone_verified_at = NOW()
        WHERE id = ${user.id}
        RETURNING *
      `;
      await db.sql`DELETE FROM otps WHERE id = ${otpId}`;

      return Response.json({ user: sanitizeUser(updated) });
    }

    if (subpath === "/setup-admin" && req.method === "POST") {
      const existingAdmins = await db.sql<DbUserRow>`
        SELECT id FROM users WHERE role = 'admin' LIMIT 1
      `;
      if (existingAdmins.length > 0) {
        return jsonError("A coordinator account already exists. Please sign in instead.", 403);
      }

      const requiredKey = Netlify.env.get("ADMIN_SETUP_KEY");
      const body = await req.json();
      if (requiredKey && String(body.setupKey || "") !== requiredKey) {
        return jsonError("Invalid coordinator setup key.", 403);
      }

      const name = String(body.name || "").trim();
      const phone = String(body.phone || "").trim();
      const cleanPhone = normalizePhone(phone);
      const password = String(body.password || "");
      if (!name) return jsonError("Coordinator name is required.");
      if (!cleanPhone || cleanPhone.length < 7) return jsonError("Please enter a valid phone number.");
      if (password.length < 6) return jsonError("Admin password must be at least 6 characters.");

      const conflict = await db.sql<DbUserRow>`
        SELECT id FROM users WHERE normalized_phone = ${cleanPhone} LIMIT 1
      `;
      if (conflict.length > 0) {
        return jsonError("That phone number is already registered.", 409);
      }

      const id = uid("usr_adm");
      const passwordHash = hashPassword(password);
      const [created] = await db.sql<DbUserRow>`
        INSERT INTO users (
          id, name, role, donor_kind, phone, normalized_phone, phone_verified,
          phone_verified_at, org_note, neighborhood, account_status, password_hash
        )
        VALUES (
          ${id}, ${name}, 'admin', 'admin', ${phone}, ${cleanPhone}, TRUE,
          NOW(), 'Zero Waste Food Network coordinator', 'Network Operations', 'active', ${passwordHash}
        )
        RETURNING *
      `;

      setSessionCookie(req, context, created.id);
      return Response.json({ user: sanitizeUser(created) }, { status: 201 });
    }

    return jsonError("Auth endpoint not found.", 404);
  } catch (err: any) {
    return jsonError(err?.message || "Authentication request failed.", 500);
  }
};

export const config: Config = {
  path: [
    "/api/auth/register",
    "/api/auth/login",
    "/api/auth/logout",
    "/api/auth/profile",
    "/api/auth/otp/request",
    "/api/auth/otp/verify",
    "/api/auth/setup-admin"
  ]
};

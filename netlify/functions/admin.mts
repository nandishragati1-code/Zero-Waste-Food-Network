import type { Config, Context } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { getAuthenticatedUser, jsonError, uid } from "../../lib/auth.mts";

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const db = getDatabase();

  try {
    const actor = await getAuthenticatedUser(context);
    if (!actor || actor.role !== "admin") {
      return jsonError("Admin privileges required for this action.", 403);
    }

    const body = await req.json();

    // POST /api/admin/users/:id/status
    if (url.pathname.startsWith("/api/admin/users/") && url.pathname.endsWith("/status")) {
      const targetUserId = context.params.id;
      if (targetUserId === actor.id) {
        return jsonError("You cannot suspend your own active admin account.");
      }
      const status = body.status;
      if (status !== "active" && status !== "suspended") {
        return jsonError("Invalid account status.");
      }
      const reason = String(body.reason || "").trim();

      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const uRes = await client.query("SELECT * FROM users WHERE id = $1 FOR UPDATE", [targetUserId]);
        const target = uRes.rows[0];
        if (!target) {
          await client.query("ROLLBACK");
          return jsonError("User account not found.", 404);
        }

        await client.query("UPDATE users SET account_status = $1 WHERE id = $2", [status, targetUserId]);
        await client.query(
          `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
           VALUES ($1, $2, $3, $4, 'user', $5, $6)`,
          [
            uid("aud"),
            actor.id,
            actor.name,
            status === "suspended" ? "account_suspended" : "account_reactivated",
            targetUserId,
            `${target.name}: ${reason || (status === "suspended" ? "Suspended by coordinator" : "Reactivated by coordinator")}`
          ]
        );
        await client.query("COMMIT");
        return Response.json({ ok: true });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // POST /api/admin/listings/:id/moderate
    if (url.pathname.startsWith("/api/admin/listings/") && url.pathname.endsWith("/moderate")) {
      const listingId = context.params.id;
      const action = body.action;
      const reason = String(body.reason || "").trim();

      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const lRes = await client.query("SELECT * FROM listings WHERE id = $1 FOR UPDATE", [listingId]);
        const listing = lRes.rows[0];
        if (!listing) {
          await client.query("ROLLBACK");
          return jsonError("Listing not found.", 404);
        }

        if (action === "remove") {
          if (!reason) {
            await client.query("ROLLBACK");
            return jsonError("Please provide a moderation reason to remove a listing.");
          }
          await client.query(
            "UPDATE listings SET status = 'removed_by_admin', remaining_count = 0, moderation_reason = $1, moderated_at = NOW() WHERE id = $2",
            [reason, listingId]
          );
          await client.query(
            `UPDATE requests
             SET status = 'cancelled', donor_response_note = $1, updated_at = NOW()
             WHERE listing_id = $2 AND status IN ('pending', 'approved')`,
            [`Cancelled by network coordinator: ${reason}`, listingId]
          );
          await client.query(
            `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
             VALUES ($1, $2, $3, 'listing_removed', 'listing', $4, $5)`,
            [uid("aud"), actor.id, actor.name, listingId, `${listing.title} — ${reason}`]
          );
          await client.query("COMMIT");
          return Response.json({ ok: true });
        }

        if (action === "restore") {
          if (listing.status !== "removed_by_admin" && listing.status !== "under_review") {
            await client.query("ROLLBACK");
            return jsonError("Only removed or under-review listings can be restored.");
          }
          const nextRemaining = listing.remaining_count > 0 ? listing.remaining_count : listing.quantity_count;
          await client.query(
            "UPDATE listings SET status = 'available', remaining_count = $1, moderation_reason = '' WHERE id = $2",
            [nextRemaining, listingId]
          );
          await client.query(
            `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
             VALUES ($1, $2, $3, 'listing_restored', 'listing', $4, $5)`,
            [
              uid("aud"),
              actor.id,
              actor.name,
              listingId,
              `${listing.title} — ${reason || "Restored by coordinator"}`
            ]
          );
          await client.query("COMMIT");
          return Response.json({ ok: true });
        }

        await client.query("ROLLBACK");
        return jsonError("Invalid listing moderation action.");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // POST /api/admin/requests/:id/intervene
    if (url.pathname.startsWith("/api/admin/requests/") && url.pathname.endsWith("/intervene")) {
      const requestId = context.params.id;
      const action = body.action;
      const reason = String(body.reason || "").trim();

      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const rRes = await client.query("SELECT * FROM requests WHERE id = $1 FOR UPDATE", [requestId]);
        const reqRow = rRes.rows[0];
        if (!reqRow) {
          await client.query("ROLLBACK");
          return jsonError("Request not found.", 404);
        }
        const lRes = await client.query("SELECT * FROM listings WHERE id = $1 FOR UPDATE", [reqRow.listing_id]);
        const listing = lRes.rows[0];

        if (action === "cancel") {
          if (reqRow.status !== "pending" && reqRow.status !== "approved") {
            await client.query("ROLLBACK");
            return jsonError("Only pending or approved requests can be cancelled.");
          }
          const cleanReason = reason || "Closed by coordinator";
          const wasApproved = reqRow.status === "approved";

          await client.query(
            "UPDATE requests SET status = 'cancelled', donor_response_note = $1, updated_at = NOW() WHERE id = $2",
            [`Coordinator note: ${cleanReason}`, requestId]
          );

          if (
            wasApproved &&
            listing &&
            listing.status !== "cancelled" &&
            listing.status !== "removed_by_admin" &&
            listing.status !== "picked_up"
          ) {
            const restored = Math.min(listing.quantity_count, listing.remaining_count + reqRow.requested_count);
            const nextStatus = restored > 0 ? "available" : listing.status;
            await client.query("UPDATE listings SET remaining_count = $1, status = $2 WHERE id = $3", [
              restored,
              nextStatus,
              listing.id
            ]);
          }

          await client.query(
            `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
             VALUES ($1, $2, $3, 'request_cancelled', 'request', $4, $5)`,
            [uid("aud"), actor.id, actor.name, requestId, cleanReason]
          );
          await client.query("COMMIT");
          return Response.json({ ok: true });
        }

        if (action === "complete") {
          if (reqRow.status !== "approved") {
            await client.query("ROLLBACK");
            return jsonError("Only approved requests can be marked completed.");
          }
          await client.query(
            "UPDATE requests SET status = 'completed', handover_verified = TRUE, completed_by = $1, updated_at = NOW() WHERE id = $2",
            [actor.id, requestId]
          );
          if (listing && listing.remaining_count <= 0) {
            const openApprovedRes = await client.query(
              "SELECT id FROM requests WHERE listing_id = $1 AND status = 'approved' LIMIT 1",
              [listing.id]
            );
            if (openApprovedRes.rows.length === 0) {
              await client.query("UPDATE listings SET status = 'picked_up' WHERE id = $1", [listing.id]);
            }
          }
          await client.query(
            `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
             VALUES ($1, $2, $3, 'request_completed_by_admin', 'request', $4, $5)`,
            [uid("aud"), actor.id, actor.name, requestId, reason || "Confirmed completed by coordinator"]
          );
          await client.query("COMMIT");
          return Response.json({ ok: true });
        }

        await client.query("ROLLBACK");
        return jsonError("Invalid request intervention action.");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // POST /api/admin/reports/:id/resolve
    if (url.pathname.startsWith("/api/admin/reports/") && url.pathname.endsWith("/resolve")) {
      const listingId = context.params.id;
      const decision = body.decision;
      const reason = String(body.reason || "").trim() || "Reviewed by coordinator";
      const suspendDonor = Boolean(body.suspendDonor);

      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const lRes = await client.query("SELECT * FROM listings WHERE id = $1 FOR UPDATE", [listingId]);
        const listing = lRes.rows[0];
        if (!listing) {
          await client.query("ROLLBACK");
          return jsonError("Listing not found.", 404);
        }

        if (decision === "dismiss") {
          await client.query(
            "UPDATE reports SET status = 'dismissed', resolved_at = NOW(), resolved_by = $1 WHERE listing_id = $2 AND status = 'open'",
            [actor.name, listingId]
          );
          if (listing.status === "under_review") {
            const nextStatus = listing.remaining_count > 0 ? "available" : "reserved";
            await client.query("UPDATE listings SET status = $1, moderation_reason = '' WHERE id = $2", [
              nextStatus,
              listingId
            ]);
          }
          await client.query(
            `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
             VALUES ($1, $2, $3, 'reports_dismissed', 'listing', $4, $5)`,
            [uid("aud"), actor.id, actor.name, listingId, `${listing.title} — ${reason}`]
          );
          await client.query("COMMIT");
          return Response.json({ ok: true });
        }

        if (decision === "confirm_fake") {
          await client.query(
            "UPDATE reports SET status = 'confirmed', resolved_at = NOW(), resolved_by = $1 WHERE listing_id = $2 AND status = 'open'",
            [actor.name, listingId]
          );
          await client.query(
            "UPDATE listings SET status = 'removed_by_admin', remaining_count = 0, moderation_reason = $1, moderated_at = NOW() WHERE id = $2",
            [reason, listingId]
          );
          await client.query(
            `UPDATE requests
             SET status = 'cancelled', donor_response_note = $1, updated_at = NOW()
             WHERE listing_id = $2 AND status IN ('pending', 'approved')`,
            [`Cancelled by network coordinator: ${reason}`, listingId]
          );
          await client.query(
            `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
             VALUES ($1, $2, $3, 'listing_removed', 'listing', $4, $5)`,
            [uid("aud"), actor.id, actor.name, listingId, `${listing.title} — ${reason}`]
          );

          if (suspendDonor && listing.donor_id !== actor.id) {
            await client.query("UPDATE users SET account_status = 'suspended' WHERE id = $1", [
              listing.donor_id
            ]);
            await client.query(
              `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
               VALUES ($1, $2, $3, 'account_suspended', 'user', $4, $5)`,
              [
                uid("aud"),
                actor.id,
                actor.name,
                listing.donor_id,
                `Confirmed fake/misleading listing: ${reason}`
              ]
            );
          }

          await client.query("COMMIT");
          return Response.json({ ok: true });
        }

        await client.query("ROLLBACK");
        return jsonError("Invalid resolution decision.");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // POST /api/admin/reveal
    if (url.pathname === "/api/admin/reveal" && req.method === "POST") {
      const targetType = body.targetType;
      const targetId = String(body.targetId || "");
      const cleanReason = String(body.reason || "").trim() || "Safety / pickup coordination review";

      if (targetType === "listing") {
        const lRows = await db.sql<any>`SELECT * FROM listings WHERE id = ${targetId} LIMIT 1`;
        const listing = lRows[0];
        if (!listing) return jsonError("Listing not found.", 404);
        const uRows = await db.sql<any>`SELECT name, phone, phone_verified FROM users WHERE id = ${listing.donor_id} LIMIT 1`;
        const donor = uRows[0];

        await db.sql`
          INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
          VALUES (${uid("aud")}, ${actor.id}, ${actor.name}, 'revealed_listing_contact', 'listing', ${listing.id}, ${`${listing.title} — ${cleanReason}`})
        `;
        return Response.json({
          title: listing.title,
          exactAddress: listing.exact_address,
          pickupInstructions: listing.pickup_instructions,
          donorName: donor?.name || "Donor",
          donorPhone: donor?.phone || "N/A",
          phoneVerified: Boolean(donor?.phone_verified)
        });
      }

      if (targetType === "user") {
        const uRows = await db.sql<any>`SELECT id, name, phone, phone_verified FROM users WHERE id = ${targetId} LIMIT 1`;
        const user = uRows[0];
        if (!user) return jsonError("User not found.", 404);

        await db.sql`
          INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
          VALUES (${uid("aud")}, ${actor.id}, ${actor.name}, 'revealed_user_phone', 'user', ${user.id}, ${`${user.name} — ${cleanReason}`})
        `;
        return Response.json({
          name: user.name,
          phone: user.phone,
          phoneVerified: Boolean(user.phone_verified)
        });
      }

      return jsonError("Invalid reveal target.");
    }

    return jsonError("Admin endpoint not found.", 404);
  } catch (err: any) {
    return jsonError(err?.message || "Admin action failed.", 500);
  }
};

export const config: Config = {
  path: [
    "/api/admin/users/:id/status",
    "/api/admin/listings/:id/moderate",
    "/api/admin/requests/:id/intervene",
    "/api/admin/reports/:id/resolve",
    "/api/admin/reveal"
  ],
  method: ["POST"]
};

import crypto from "node:crypto";
import type { Config, Context } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { getAuthenticatedUser, jsonError, uid } from "../../lib/auth.mts";

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const db = getDatabase();

  try {
    const user = await getAuthenticatedUser(context);
    if (!user) return jsonError("Please sign in first.", 401);

    // POST /api/requests
    if (url.pathname === "/api/requests" && req.method === "POST") {
      if (user.account_status === "suspended") {
        return jsonError("This account is suspended by a network coordinator.", 403);
      }
      if (user.role !== "recipient") {
        return jsonError("Only NGO or community group accounts can request food.", 403);
      }

      const body = await req.json();
      const listingId = String(body.listingId || "");
      const qty = Number(body.requestedCount);
      if (!Number.isFinite(qty) || qty <= 0) {
        return jsonError("Enter a valid quantity to request.");
      }

      const listingRows = await db.sql<any>`SELECT * FROM listings WHERE id = ${listingId} LIMIT 1`;
      const listing = listingRows[0];
      if (!listing) return jsonError("Food listing not found.", 404);
      if (listing.status !== "available" || listing.remaining_count <= 0) {
        return jsonError("This listing is no longer available for new requests.");
      }
      if (qty > listing.remaining_count) {
        return jsonError(`Only ${listing.remaining_count} ${listing.quantity_unit} remaining.`);
      }

      const existing = await db.sql<any>`
        SELECT id FROM requests
        WHERE listing_id = ${listingId} AND recipient_id = ${user.id} AND status IN ('pending', 'approved')
        LIMIT 1
      `;
      if (existing.length > 0) {
        return jsonError("Your group already has an active request on this listing.", 409);
      }

      const reqId = uid("req");
      const [created] = await db.sql<any>`
        INSERT INTO requests (
          id, listing_id, recipient_id, requested_count, proposed_arrival, pickup_note, status
        )
        VALUES (
          ${reqId}, ${listingId}, ${user.id}, ${qty},
          ${String(body.proposedArrival || "").trim()},
          ${String(body.pickupNote || "").trim()},
          'pending'
        )
        RETURNING id, status
      `;
      return Response.json({ request: created }, { status: 201 });
    }

    const requestId = context.params.id;
    if (!requestId) return jsonError("Request endpoint not found.", 404);

    // POST /api/requests/:id/respond
    if (url.pathname.endsWith("/respond") && req.method === "POST") {
      if (user.account_status === "suspended") {
        return jsonError("This account is suspended by a network coordinator.", 403);
      }
      const body = await req.json();
      const action = body.action;
      const responseNote = String(body.responseNote || "").trim();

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
        if (!listing || listing.donor_id !== user.id) {
          await client.query("ROLLBACK");
          return jsonError("Only the donor who posted this food can respond.", 403);
        }
        if (reqRow.status !== "pending") {
          await client.query("ROLLBACK");
          return jsonError("Only pending requests can be approved or declined.");
        }

        if (action === "approve") {
          if (reqRow.requested_count > listing.remaining_count) {
            await client.query("ROLLBACK");
            return jsonError(
              `Cannot approve ${reqRow.requested_count} ${listing.quantity_unit}; only ${listing.remaining_count} left.`
            );
          }
          const nextRemaining = Math.max(0, listing.remaining_count - reqRow.requested_count);
          const nextStatus = nextRemaining === 0 ? "reserved" : listing.status;
          const pin = String(crypto.randomInt(1000, 10000));

          await client.query("UPDATE listings SET remaining_count = $1, status = $2 WHERE id = $3", [
            nextRemaining,
            nextStatus,
            listing.id
          ]);
          await client.query(
            `UPDATE requests
             SET status = 'approved', handover_pin = $1, handover_verified = FALSE, donor_response_note = $2, updated_at = NOW()
             WHERE id = $3`,
            [pin, responseNote, requestId]
          );
          await client.query("COMMIT");
          return Response.json({ ok: true, status: "approved", handoverPin: pin });
        }

        if (action === "decline") {
          await client.query(
            "UPDATE requests SET status = 'declined', donor_response_note = $1, updated_at = NOW() WHERE id = $2",
            [responseNote, requestId]
          );
          await client.query("COMMIT");
          return Response.json({ ok: true, status: "declined" });
        }

        await client.query("ROLLBACK");
        return jsonError("Invalid action.");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // POST /api/requests/:id/complete
    if (url.pathname.endsWith("/complete") && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const handoverPinInput = String(body.handoverPin || "").trim();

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
        if (!listing) {
          await client.query("ROLLBACK");
          return jsonError("Listing not found.", 404);
        }

        const isDonor = listing.donor_id === user.id;
        const isApprovedRecipient = reqRow.recipient_id === user.id;
        if (!isDonor && !isApprovedRecipient) {
          await client.query("ROLLBACK");
          return jsonError("Not authorized to complete this pickup.", 403);
        }
        if (reqRow.status !== "approved") {
          await client.query("ROLLBACK");
          return jsonError("Only approved pickups can be marked as completed.");
        }

        if (isApprovedRecipient && reqRow.handover_pin) {
          if (!handoverPinInput) {
            await client.query("ROLLBACK");
            return jsonError("Enter the 4-digit handover PIN given by the donor at pickup.");
          }
          if (handoverPinInput !== reqRow.handover_pin) {
            await client.query("ROLLBACK");
            return jsonError("Incorrect 4-digit handover PIN. Ask the donor at pickup to confirm the code.");
          }
        }

        await client.query(
          "UPDATE requests SET status = 'completed', handover_verified = TRUE, completed_by = $1, updated_at = NOW() WHERE id = $2",
          [user.id, requestId]
        );

        const openApprovedRes = await client.query(
          "SELECT id FROM requests WHERE listing_id = $1 AND status = 'approved' LIMIT 1",
          [listing.id]
        );
        if (listing.remaining_count <= 0 && openApprovedRes.rows.length === 0) {
          await client.query("UPDATE listings SET status = 'picked_up' WHERE id = $1", [listing.id]);
        }

        await client.query("COMMIT");
        return Response.json({ ok: true, status: "completed" });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // POST /api/requests/:id/cancel
    if (url.pathname.endsWith("/cancel") && req.method === "POST") {
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const rRes = await client.query("SELECT * FROM requests WHERE id = $1 FOR UPDATE", [requestId]);
        const reqRow = rRes.rows[0];
        if (!reqRow) {
          await client.query("ROLLBACK");
          return jsonError("Request not found.", 404);
        }
        if (reqRow.recipient_id !== user.id) {
          await client.query("ROLLBACK");
          return jsonError("Not authorized.", 403);
        }
        if (reqRow.status !== "pending" && reqRow.status !== "approved") {
          await client.query("ROLLBACK");
          return jsonError("Cannot cancel this request in its current state.");
        }

        const wasApproved = reqRow.status === "approved";
        await client.query("UPDATE requests SET status = 'cancelled', updated_at = NOW() WHERE id = $1", [
          requestId
        ]);

        if (wasApproved) {
          const lRes = await client.query("SELECT * FROM listings WHERE id = $1 FOR UPDATE", [
            reqRow.listing_id
          ]);
          const listing = lRes.rows[0];
          if (listing && listing.status !== "cancelled" && listing.status !== "picked_up" && listing.status !== "removed_by_admin") {
            const restoredCount = Math.min(
              listing.quantity_count,
              listing.remaining_count + reqRow.requested_count
            );
            const nextStatus = restoredCount > 0 ? "available" : listing.status;
            await client.query("UPDATE listings SET remaining_count = $1, status = $2 WHERE id = $3", [
              restoredCount,
              nextStatus,
              listing.id
            ]);
          }
        }

        await client.query("COMMIT");
        return Response.json({ ok: true, status: "cancelled" });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // POST /api/requests/:id/messages
    if (url.pathname.endsWith("/messages") && req.method === "POST") {
      const body = await req.json();
      const text = String(body.text || "").trim();
      if (!text) return jsonError("Message cannot be empty.");

      const rRows = await db.sql<any>`SELECT * FROM requests WHERE id = ${requestId} LIMIT 1`;
      const reqRow = rRows[0];
      if (!reqRow) return jsonError("Request not found.", 404);
      if (reqRow.status !== "approved" && reqRow.status !== "completed") {
        return jsonError("Coordination messages unlock once a request is approved.");
      }

      const lRows = await db.sql<any>`SELECT donor_id FROM listings WHERE id = ${reqRow.listing_id} LIMIT 1`;
      const listing = lRows[0];
      if (!listing || (listing.donor_id !== user.id && reqRow.recipient_id !== user.id)) {
        return jsonError("Only the donor and approved recipient can message here.", 403);
      }

      const msgId = uid("msg");
      const [created] = await db.sql<any>`
        INSERT INTO messages (id, request_id, sender_id, text)
        VALUES (${msgId}, ${requestId}, ${user.id}, ${text})
        RETURNING *
      `;
      return Response.json({ message: created }, { status: 201 });
    }

    return jsonError("Request endpoint not found.", 404);
  } catch (err: any) {
    return jsonError(err?.message || "Request operation failed.", 500);
  }
};

export const config: Config = {
  path: [
    "/api/requests",
    "/api/requests/:id/respond",
    "/api/requests/:id/complete",
    "/api/requests/:id/cancel",
    "/api/requests/:id/messages"
  ]
};

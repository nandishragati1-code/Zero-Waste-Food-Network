import type { Config, Context } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { getAuthenticatedUser, jsonError, uid } from "../../lib/auth.mts";

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const db = getDatabase();

  try {
    const user = await getAuthenticatedUser(context);

    // POST /api/listings
    if (url.pathname === "/api/listings" && req.method === "POST") {
      if (!user) return jsonError("Sign in as a donor to post food.", 401);
      if (user.account_status === "suspended") {
        return jsonError("This account is suspended by a network coordinator.", 403);
      }
      if (user.role !== "donor") {
        return jsonError("Switch to a donor account to post surplus food.", 403);
      }
      if (!user.phone_verified) {
        return jsonError("Confirm your phone number with a one-time code before posting food.", 403);
      }

      const payload = await req.json();
      const quantityCount = Number(payload.quantityCount);
      const titleTrimmed = String(payload.title || "").trim();

      if (!titleTrimmed) return jsonError("Food title is required.");
      if (titleTrimmed.length < 4) {
        return jsonError("Please enter a descriptive food title (at least 4 characters).");
      }
      if (!Number.isFinite(quantityCount) || quantityCount <= 0 || quantityCount > 500) {
        return jsonError("Quantity must be between 1 and 500.");
      }
      if (
        user.donor_kind === "household" &&
        quantityCount > 80 &&
        String(payload.safetyNote || "").trim().length < 20
      ) {
        return jsonError(
          "For household batches over 80 portions, please include a detailed handling note (at least 20 characters)."
        );
      }
      if (!String(payload.area || "").trim()) {
        return jsonError("General area / neighborhood is required.");
      }
      if (!String(payload.exactAddress || "").trim()) {
        return jsonError(
          "Exact pickup address is required (it stays hidden until you approve a request)."
        );
      }
      if (!payload.safetyAttested) {
        return jsonError("Confirm the food availability and safety attestation before publishing.");
      }
      if (!payload.photoDataUrl || !String(payload.photoDataUrl).startsWith("data:image/")) {
        return jsonError("Attach a real photo of the surplus food to help prevent fake postings.");
      }

      const todayStr = new Date().toISOString().slice(0, 10);
      const pickupDate = String(payload.pickupDate || todayStr);
      const startTime = String(payload.startTime || "16:00");
      const endTime = String(payload.endTime || "19:00");
      if (pickupDate < todayStr) return jsonError("Pickup date cannot be in the past.");
      if (endTime <= startTime) return jsonError("Pickup end time must be later than start time.");

      const activeByDonor = await db.sql<any>`
        SELECT id, title, pickup_window
        FROM listings
        WHERE donor_id = ${user.id}
          AND status IN ('available', 'reserved', 'under_review')
      `;
      if (activeByDonor.length >= 5) {
        return jsonError(
          "Active listing limit reached (max 5 open listings per donor). Close or complete older ones first."
        );
      }
      const duplicate = activeByDonor.find(
        (l) =>
          String(l.title || "").trim().toLowerCase() === titleTrimmed.toLowerCase() &&
          l.pickup_window?.date === pickupDate
      );
      if (duplicate) {
        return jsonError(
          "Duplicate posting blocked: you already have an active listing with this title for the same date.",
          409
        );
      }

      const handling = {
        storage: String(payload.storage || "Refrigerated"),
        allergens: String(payload.allergens || "None specified").trim(),
        dietary: Array.isArray(payload.dietary) ? payload.dietary : [],
        safetyNote: String(payload.safetyNote || "").trim(),
        bestBefore: String(payload.bestBefore || "").trim()
      };
      const pickupWindow = { date: pickupDate, startTime, endTime };
      const id = uid("lst");

      const [created] = await db.sql<any>`
        INSERT INTO listings (
          id, donor_id, title, description, category, quantity_count, remaining_count, quantity_unit,
          photo_data_url, photo_source, photo_attached_at, safety_attested, handling, pickup_window,
          area, exact_address, pickup_instructions, status
        )
        VALUES (
          ${id}, ${user.id}, ${titleTrimmed}, ${String(payload.description || "").trim()},
          ${String(payload.category || "Prepared Meals")}, ${quantityCount}, ${quantityCount},
          ${String(payload.quantityUnit || "servings").trim()},
          ${String(payload.photoDataUrl)}, ${String(payload.photoSource || "file_upload")}, NOW(),
          TRUE, ${JSON.stringify(handling)}::jsonb, ${JSON.stringify(pickupWindow)}::jsonb,
          ${String(payload.area).trim()}, ${String(payload.exactAddress).trim()},
          ${String(payload.pickupInstructions || "").trim()}, 'available'
        )
        RETURNING id, status, created_at
      `;

      return Response.json({ listing: created }, { status: 201 });
    }

    // POST /api/listings/:id/cancel
    if (url.pathname.endsWith("/cancel") && req.method === "POST") {
      if (!user) return jsonError("Sign in required.", 401);
      const listingId = context.params.id;
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const lRes = await client.query("SELECT * FROM listings WHERE id = $1 FOR UPDATE", [listingId]);
        const listing = lRes.rows[0];
        if (!listing) {
          await client.query("ROLLBACK");
          return jsonError("Listing not found.", 404);
        }
        if (listing.donor_id !== user.id) {
          await client.query("ROLLBACK");
          return jsonError("Only the donor can cancel this listing.", 403);
        }

        await client.query(
          "UPDATE listings SET status = 'cancelled', remaining_count = 0 WHERE id = $1",
          [listingId]
        );
        await client.query(
          `UPDATE requests
           SET status = 'cancelled',
               donor_response_note = CASE WHEN donor_response_note = '' THEN 'Listing was closed by the donor.' ELSE donor_response_note END,
               updated_at = NOW()
           WHERE listing_id = $1 AND status IN ('pending', 'approved')`,
          [listingId]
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

    // POST /api/listings/:id/report
    if (url.pathname.endsWith("/report") && req.method === "POST") {
      if (!user) return jsonError("Sign in to report a suspicious listing.", 401);
      if (user.account_status === "suspended") {
        return jsonError("Suspended accounts cannot submit reports.", 403);
      }

      const listingId = context.params.id;
      const body = await req.json();
      const reason = String(body.reason || "").trim();
      const details = String(body.details || "").trim();
      if (!reason) return jsonError("Select a reason for reporting this listing.");

      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const lRes = await client.query("SELECT * FROM listings WHERE id = $1 FOR UPDATE", [listingId]);
        const listing = lRes.rows[0];
        if (!listing) {
          await client.query("ROLLBACK");
          return jsonError("Listing not found.", 404);
        }
        if (listing.donor_id === user.id) {
          await client.query("ROLLBACK");
          return jsonError("You cannot report your own listing.");
        }

        const dupRes = await client.query(
          "SELECT id FROM reports WHERE listing_id = $1 AND reporter_id = $2 AND status = 'open' LIMIT 1",
          [listingId, user.id]
        );
        if (dupRes.rows.length > 0) {
          await client.query("ROLLBACK");
          return jsonError("You have already submitted an open report on this listing.", 409);
        }

        const rptId = uid("rpt");
        await client.query(
          `INSERT INTO reports (id, listing_id, donor_id, reporter_id, reporter_name, reason, details, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')`,
          [rptId, listingId, listing.donor_id, user.id, user.name, reason, details]
        );

        const countRes = await client.query(
          "SELECT COUNT(*)::int AS cnt FROM reports WHERE listing_id = $1 AND status = 'open'",
          [listingId]
        );
        const openCount = countRes.rows[0].cnt;
        let autoHeld = false;
        if (openCount >= 2 && (listing.status === "available" || listing.status === "reserved")) {
          autoHeld = true;
          await client.query(
            "UPDATE listings SET status = 'under_review', moderation_reason = 'Auto-held for coordinator review after 2+ community reports.' WHERE id = $1",
            [listingId]
          );
          await client.query(
            `INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, reason)
             VALUES ($1, 'system', 'Automated Safety Guard', 'auto_held_for_review', 'listing', $2, $3)`,
            [
              uid("aud"),
              listingId,
              `${listing.title} reached ${openCount} open reports and was placed under review.`
            ]
          );
        }

        await client.query("COMMIT");
        return Response.json({ id: rptId, autoHeld }, { status: 201 });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    return jsonError("Listings endpoint not found.", 404);
  } catch (err: any) {
    return jsonError(err?.message || "Listing operation failed.", 500);
  }
};

export const config: Config = {
  path: ["/api/listings", "/api/listings/:id/cancel", "/api/listings/:id/report"]
};

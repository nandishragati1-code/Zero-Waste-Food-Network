import type { Config, Context } from "@netlify/functions";
import { getAuthenticatedUser, sanitizeUser } from "../../lib/auth.mts";
import { buildSnapshot } from "../../lib/snapshot.mts";

export default async (_req: Request, context: Context) => {
  try {
    const user = await getAuthenticatedUser(context);
    const snapshot = await buildSnapshot(user ? user.id : null);
    return Response.json({
      user: user ? sanitizeUser(user) : null,
      snapshot
    });
  } catch (err: any) {
    return Response.json(
      { error: err?.message || "Database not initialized." },
      { status: 503 }
    );
  }
};

export const config: Config = {
  path: "/api/snapshot",
  method: ["GET"]
};

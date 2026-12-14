import { handleAppleNotificationRequest } from "@/lib/services/apple-sign-in.service";

export const dynamic = "force-dynamic";

// Ticket 404: Sign in with Apple server-to-server notifications. Off unless
// APPLE_SIGN_IN_NOTIFICATION_AUDIENCES is set.
export function POST(request: Request) {
  return handleAppleNotificationRequest(request);
}

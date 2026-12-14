import { deleteAccountFromBearerRequest } from "@/lib/services/account.service";
import { calendarPreflight } from "@/lib/services/google-calendar-request";

export const dynamic = "force-dynamic";

// Ticket 404: a signed-in native client (Cadence for Mac, the future iPhone app)
// deletes the account through the same service as the web Server Action.
export function POST(request: Request) {
  return deleteAccountFromBearerRequest(request);
}
export const OPTIONS = calendarPreflight;

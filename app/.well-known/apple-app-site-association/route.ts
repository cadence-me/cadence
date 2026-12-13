// Ticket 409: Apple App Site Association for the future iPhone app. Off (404) unless both
// APPLE_IOS_TEAM_ID and APPLE_IOS_BUNDLE_ID are set and well formed. Apple's associated
// domains CDN fetches this path without cookies and refuses redirects, so it stays outside
// the proxy matcher (proxy.ts) and needs no session.
// Format: https://developer.apple.com/documentation/xcode/supporting-associated-domains
export const dynamic = "force-dynamic";

/** Apple Team IDs are 10 uppercase letters or digits. */
const TEAM_ID = /^[A-Z0-9]{10}$/;
/** Reverse-DNS bundle ID, at least two labels of letters, digits and hyphens. */
const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/**
 * Universal-link paths the app claims. The only one docs/ios-plan names is the emailed
 * sign-in link (01-port-map.md §5: "A magic link opens the app through a Universal Link
 * when tapped on the phone"), which supabase/templates/sign-in.html sends to
 * /login/confirm?token_hash=…; it matches only when token_hash is present. The Google
 * callback (04-accounts-sync-offline.md §3.2, ASWebAuthenticationSession with an https
 * callback) needs the domain associated with the app, which `webcredentials` provides;
 * /auth/callback is deliberately not claimed, so web sign-in on an iPhone with the app
 * installed keeps landing in the browser.
 */
const UNIVERSAL_LINK_COMPONENTS = [
  { "/": "/login/confirm", "?": { token_hash: "?*" }, comment: "Emailed sign-in link" },
];

function notConfigured() {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export function GET() {
  const teamId = process.env.APPLE_IOS_TEAM_ID?.trim() ?? "";
  const bundleId = process.env.APPLE_IOS_BUNDLE_ID?.trim() ?? "";
  if (!TEAM_ID.test(teamId) || !BUNDLE_ID.test(bundleId)) return notConfigured();

  const appId = `${teamId}.${bundleId}`;
  const body = JSON.stringify({
    applinks: { details: [{ appIDs: [appId], components: UNIVERSAL_LINK_COMPONENTS }] },
    webcredentials: { apps: [appId] },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

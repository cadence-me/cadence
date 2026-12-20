import { redirect } from "next/navigation";

// Keep old bookmarks working. Browsers carry the original fragment to Settings.
export default function ExportRedirect() {
  redirect("/settings");
}

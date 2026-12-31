import { localCalendar } from "@/lib/calendar-range";
import { getPageMe } from "@/modules/identity/me";
import type { Principal } from "@/modules/workspaces/authorization";

export async function invitationZone(principal: Principal) {
  const { preferences } = await getPageMe(principal);
  return localCalendar(new Date(), preferences.timezone).local.timeZoneId;
}

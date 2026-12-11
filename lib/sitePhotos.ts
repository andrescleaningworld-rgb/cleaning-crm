// Site photos for the team: the setup wizard's site survey photos, shown to
// the sub currently assigned to the account (sub portal → the account →
// "Site photos"). Plain TS, no server imports: the wizard screen and the
// server use the same rule. Database side: lib/pg/site-photos.ts (migration 118).

/** Photos whose label names an alarm, keys or a code start hidden from the team (English and Spanish). */
const PRIVATE_LABEL = /\b(alarms?|alarmas?|keys?|keypads?|llaves?|codes?|c[oó]digos?|passcodes?|pins?|lockbox(es)?|combination|combinaci[oó]n)\b/i;

export function hiddenByDefault(label: string): boolean {
  return PRIVATE_LABEL.test(String(label ?? ""));
}

/** NULL in the database = not chosen yet: the label decides. */
export function isHiddenFromTeam(chosen: boolean | null | undefined, label: string): boolean {
  return chosen == null ? hiddenByDefault(label) : chosen;
}

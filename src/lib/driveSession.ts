/**
 * The drive a Driver is in the middle of, kept on the phone (04/12).
 *
 * Drivers lock the screen while they drive. iOS / Android then drop the page from memory, and the
 * app starts over when the screen comes back — the driving screen was only React state, so the
 * driver was back at "scan a car" with the trip still open. The drive is written here the moment
 * it starts and read back when the Driver station opens, so the same screen comes back.
 *
 * Only this phone, only the same user and yard, and only for a few hours: a drive left open
 * overnight is not resumed (the car has long been parked by someone else).
 */
export const DRIVE_SESSION_KEY = 'sjwd-drive-session'
export const DRIVE_RESUME_MAX_MS = 4 * 60 * 60_000
/** a Self drive is on the road between two yards — allow a longer drive than one inside the yard */
export const SELF_DRIVE_RESUME_MAX_MS = 8 * 60 * 60_000

export interface DriveSession {
  vin: string
  user: string
  site: string | null
  /** when the drive started (ms) — the timer and the age check use this */
  at: number
  /** free drive: start → park → type the location */
  free?: { from: string; at: number; wasGateIn: boolean } | null
  /** on the "type the location" form of a free drive */
  parkAsk?: boolean
  /** station run / return to a slot */
  proc?: {
    kind: 'to-station' | 'to-slot'; queueId: string; queueName: string
    fromLabel: string; destLabel: string; dest: { lat: number; lng: number } | null
    slot?: { block: string; row: number; slot: number }; prevStatus: string
  } | null
  /** Self drive by queue: already Gate-out here, on the road to `destId` (site stays this phone's yard) */
  sd?: SelfDriveTrip | null
  /** on the arrival sheet of a Self drive */
  sdArrive?: boolean
  /** Self drive arrived (Gate-in done): typing where the car was parked at the destination */
  sdPark?: { destId: string; destName: string } | null
}

export interface SelfDriveTrip {
  queueId: string; destId: string; destName: string; fromLabel: string; at: number
  /** the departure this phone wrote (Self Drive Out At) — an arrival is only written for this same drive */
  outAt?: number
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const store = (): Store | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null }
}

/** Write the drive in progress (null = no drive → forget it). Never throws: a full / blocked storage must not stop a drive. */
export function saveDriveSession(s: DriveSession | null, st: Store | null = store()): void {
  if (!st) return
  try {
    if (s) st.setItem(DRIVE_SESSION_KEY, JSON.stringify(s))
    else st.removeItem(DRIVE_SESSION_KEY)
  } catch { /* storage full / private mode — the drive still works, it just won't survive a reload */ }
}

/** The drive to resume for this user in this yard, or null (none, someone else's, another yard, too old, unreadable). */
export function loadDriveSession(now: number, user: string, site: string | null, st: Store | null = store()): DriveSession | null {
  if (!st) return null
  let s: DriveSession
  try {
    const raw = st.getItem(DRIVE_SESSION_KEY)
    if (!raw) return null
    s = JSON.parse(raw)
  } catch { return null }
  if (!s || typeof s.vin !== 'string' || !s.vin || typeof s.at !== 'number') return null
  if (s.user !== user || (s.site ?? null) !== (site ?? null)) return null
  const age = now - s.at
  if (age < 0 || age > (s.sd || s.sdPark ? SELF_DRIVE_RESUME_MAX_MS : DRIVE_RESUME_MAX_MS)) return null
  return s
}

/** True while a drive is saved — the app must not reload itself for an update under a driver. */
export function driveInProgress(now: number = Date.now(), st: Store | null = store()): boolean {
  if (!st) return false
  try {
    const raw = st.getItem(DRIVE_SESSION_KEY)
    if (!raw) return false
    const s = JSON.parse(raw) as DriveSession
    const age = now - s.at
    return typeof s.at === 'number' && age >= 0 && age <= (s.sd || s.sdPark ? SELF_DRIVE_RESUME_MAX_MS : DRIVE_RESUME_MAX_MS)
  } catch { return false }
}

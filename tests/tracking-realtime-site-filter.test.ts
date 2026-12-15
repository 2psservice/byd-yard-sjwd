import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Car-status (tracking_rows) realtime is filtered on the server to the device's yard — billed per
 * message per device. Cars LEAVING this yard (the row's site now names the other yard) must still
 * reach this device: the minute syncCloud stays company-wide, so one tick moves the row away.
 */
type On = { event: string; table: string; filter?: string }

function fakeSupabase() {
  const opened: On[][] = []
  const channel = () => {
    const ons: On[] = []
    opened.push(ons)
    const ch: any = {
      on: (_kind: string, cfg: On) => { ons.push({ event: cfg.event, table: cfg.table, filter: cfg.filter }); return ch },
      subscribe: () => ch,
      send: async () => 'ok',
    }
    return ch
  }
  const q: any = new Proxy(() => q, { get: (_t, k) => (k === 'then' ? undefined : q), apply: () => q })
  return { opened, mod: { isConfigured: () => true, supabase: { channel, removeChannel: () => {}, from: () => q, rpc: async () => ({ data: null, error: null }) } } }
}

async function load(dbOverrides: Record<string, unknown> = {}) {
  vi.resetModules()
  const fake = fakeSupabase()
  vi.doMock('../src/lib/supabase', () => fake.mod)
  vi.doMock('../src/lib/db', async (orig) => ({ ...(await orig<object>()), isConfigured: () => true, ...dbOverrides }))
  const trk = await import('../src/store/useTracking')
  const { useYard } = await import('../src/store/useYard')
  return { ...fake, trk, useYard }
}

const tracking = (ons: On[]) => ons.filter((o) => o.table === 'tracking_rows')

describe('car-status realtime is filtered to the current yard', () => {
  afterEach(() => { vi.resetModules(); vi.restoreAllMocks() })

  it('INSERT/UPDATE carry site=eq.<yard>, DELETE stays unfiltered', async () => {
    const { opened, trk, useYard } = await load()
    useYard.setState({ currentSite: 'site-7-nyb', loggedInUserId: 'u1' })
    trk.useTracking.getState().subscribeRealtime()
    expect(tracking(opened.at(-1)!)).toEqual([
      { event: 'INSERT', table: 'tracking_rows', filter: 'site=eq.site-7-nyb' },
      { event: 'UPDATE', table: 'tracking_rows', filter: 'site=eq.site-7-nyb' },
      { event: 'DELETE', table: 'tracking_rows', filter: undefined },
    ])
  })

  it('no yard picked yet → one unfiltered listener, as before', async () => {
    const { opened, trk, useYard } = await load()
    useYard.setState({ currentSite: null, loggedInUserId: 'u1' })
    trk.useTracking.getState().subscribeRealtime()
    expect(tracking(opened.at(-1)!)).toEqual([{ event: '*', table: 'tracking_rows', filter: undefined }])
  })

  it('switching yard re-opens the channel with the new yard in the filter', async () => {
    const { opened, trk, useYard } = await load()
    useYard.setState({ currentSite: 'site-7-nyb', loggedInUserId: 'u1' })
    trk.useTracking.getState().subscribeRealtime()
    trk.useTracking.getState().unsubscribeRealtime()
    useYard.setState({ currentSite: 'site-1-3d-rincha' })
    trk.useTracking.getState().subscribeRealtime()
    expect(tracking(opened.at(-1)!).find((o) => o.event === 'UPDATE')!.filter).toBe('site=eq.site-1-3d-rincha')
  })

  it('a car that moved to another yard leaves this yard after one minute-sync (sync stays company-wide)', async () => {
    const now = Date.now()
    const asked: (number | undefined)[] = []
    const moved = { vin: 'LC0CE4CB4TG051005', cells: { Vin: 'LC0CE4CB4TG051005' }, updatedAt: now, site: 'site-rayong-2' }
    const { trk, useYard } = await load({
      countTrackingRows: async () => null,
      fetchTrackingRows: async (since?: number) => { asked.push(since); return [moved] },
      upsertTrackingRows: async () => {},
      purgeTrackingTombstones: async () => {},
    })
    useYard.setState({ currentSite: 'site-rayong-1', loggedInUserId: 'u1' })
    trk.useTracking.setState({
      loaded: true,
      lastSync: now - 60_000,
      sysHistoryPurged: (trk as any).SYS_HISTORY_PURGE_V ?? trk.useTracking.getState().sysHistoryPurged,
      rows: { [moved.vin]: { ...moved, site: 'site-rayong-1', updatedAt: now - 3_600_000 } },
    })
    await trk.useTracking.getState().syncCloud()
    expect(asked.length).toBe(1)
    expect(trk.useTracking.getState().rows[moved.vin].site).toBe('site-rayong-2')
  })
})

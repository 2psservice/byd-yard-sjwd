import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Realtime is billed per message delivered to each device (Nov 2026: 7.48M against the 5M Pro
 * quota). Yard-position changes are now filtered on the server to the device's current yard,
 * instead of every device receiving every yard's changes and throwing most away.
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

async function load() {
  vi.resetModules()
  const fake = fakeSupabase()
  vi.doMock('../src/lib/supabase', () => fake.mod)
  const db = await import('../src/lib/db')
  const { useYard } = await import('../src/store/useYard')
  return { ...fake, db, useYard }
}

describe('yard-position realtime is filtered to the current yard', () => {
  afterEach(() => { vi.resetModules(); vi.restoreAllMocks() })

  it('yard_units mode: INSERT/UPDATE carry site_id=eq.<yard>, DELETE stays unfiltered', async () => {
    const { opened, db, useYard } = await load()
    db.setUnitsMode('yard_units')
    useYard.setState({ currentSite: 'site-7-nyb' })
    useYard.getState().subscribeRealtime()
    const units = opened.at(-1)!.filter(o => o.table === 'yard_units')
    expect(units).toEqual([
      { event: 'INSERT', table: 'yard_units', filter: 'site_id=eq.site-7-nyb' },
      { event: 'UPDATE', table: 'yard_units', filter: 'site_id=eq.site-7-nyb' },
      { event: 'DELETE', table: 'yard_units', filter: undefined },
    ])
    // damages and sites listeners are unchanged
    expect(opened.at(-1)!.map(o => o.table)).toEqual(expect.arrayContaining(['damages', 'sites']))
  })

  it('switching yard re-opens the channel with the new yard in the filter', async () => {
    const { opened, db, useYard } = await load()
    db.setUnitsMode('yard_units')
    useYard.setState({ currentSite: 'site-7-nyb' })
    useYard.getState().subscribeRealtime()
    useYard.getState().unsubscribeRealtime()
    useYard.setState({ currentSite: 'site-1-3d-rincha' })
    useYard.getState().subscribeRealtime()
    expect(opened.at(-1)!.find(o => o.event === 'UPDATE')!.filter).toBe('site_id=eq.site-1-3d-rincha')
  })

  it('legacy units mode (cars can belong to any yard): one unfiltered listener, as before', async () => {
    const { opened, db, useYard } = await load()
    db.setUnitsMode('units')
    useYard.setState({ currentSite: 'site-7-nyb' })
    useYard.getState().subscribeRealtime()
    expect(opened.at(-1)!.filter(o => o.table === 'units')).toEqual([{ event: '*', table: 'units', filter: undefined }])
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import AttorneyDashboardDeferredInlineWorkstream from './AttorneyDashboardDeferredInlineWorkstream'

describe('attorney medical chronology accident date', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('shows the QA case 4 accident on Nov 2, 2026 to an attorney in California', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    const html = renderToStaticMarkup(
      <AttorneyDashboardDeferredInlineWorkstream
        {...({} as any)}
        sectionKey="chronology"
        selectedLeadFacts={{ incident: { date: '2026-11-02' } }}
        buildMedicalChronology={() => ({ timeline: [] })}
      />,
    )

    expect(html).toContain('Nov 2, 2026')
    expect(html).not.toContain('Nov 1, 2026')
  })
})

import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PLAINTIFF_VERIFICATION_NOTICE, splitSharedReasons, type LegalVerification } from '../lib/legalVerification'
import LegalVerificationNotice from './LegalVerificationNotice'
import SolAuthorityCitations from './SolAuthorityCitations'

function render(element: ReactElement) {
  const container = document.createElement('div')
  container.innerHTML = renderToStaticMarkup(element)
  return {
    text: container.textContent || '',
    notices: container.querySelectorAll('[data-testid="legal-verification-notice"]').length,
  }
}

const verification: LegalVerification = {
  required: true,
  plaintiffNotice: PLAINTIFF_VERIFICATION_NOTICE,
  reasons: [{ code: 'attorney_review_pending', text: 'No attorney has approved the cited authority.' }],
}

describe('LegalVerificationNotice', () => {
  it('shows plaintiffs plain language and never the attorney reasons', () => {
    const { text } = render(<LegalVerificationNotice verification={verification} audience="plaintiff" />)
    expect(text).toContain(PLAINTIFF_VERIFICATION_NOTICE)
    expect(text).not.toContain('No attorney has approved')
  })

  it('shows attorneys the specific reason', () => {
    const { text } = render(<LegalVerificationNotice verification={verification} audience="attorney" />)
    expect(text).toContain('No attorney has approved the cited authority.')
    expect(text).not.toContain(PLAINTIFF_VERIFICATION_NOTICE)
  })

  it('warns when the API returned no verification result', () => {
    const { text } = render(<LegalVerificationNotice verification={undefined} audience="plaintiff" />)
    expect(text).toContain(PLAINTIFF_VERIFICATION_NOTICE)
  })

  it('renders nothing once verification is not required', () => {
    const { notices } = render(
      <LegalVerificationNotice verification={{ required: false, plaintiffNotice: null, reasons: [] }} audience="attorney" />,
    )
    expect(notices).toBe(0)
  })
})

it('SolAuthorityCitations renders a single notice', () => {
  const { text, notices } = render(
    <SolAuthorityCitations
      citations={[{ citation: 'Cal. Code Civ. Proc. § 335.1', attorneyReviewStatus: 'pending' }]}
      authority={{
        status: 'source_checked',
        attorneyReviewStatus: 'pending',
        requiresAttorneyDeadlineVerification: true,
        message: 'Checked against the official text. Attorney review is pending.',
        deadlineNotice: 'A filing deadline may still apply.',
        verification,
      }}
    />,
  )
  expect(notices).toBe(1)
  expect(text.split(PLAINTIFF_VERIFICATION_NOTICE)).toHaveLength(2)
})

it('splitSharedReasons lifts reasons common to every row', () => {
  const other: LegalVerification = {
    ...verification,
    reasons: [...verification.reasons, { code: 'unsupported_jurisdiction', text: 'No authority on file.' }],
  }
  const { shared, own } = splitSharedReasons([verification, other])
  expect(shared.map((r) => r.code)).toEqual(['attorney_review_pending'])
  expect(own(verification)).toEqual([])
  expect(own(other).map((r) => r.code)).toEqual(['unsupported_jurisdiction'])
})
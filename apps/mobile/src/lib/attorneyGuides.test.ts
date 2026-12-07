import { describe, expect, it } from 'vitest'
import { attorneyGuides } from './attorneyGuides'
import { attorneyGuides as webGuides } from '../../../../app/src/data/attorneyGuides'
import { mobileRouteForGuideLink } from './helpContent'

describe('attorney guides', () => {
  it('match the web guides exactly', () => {
    expect(attorneyGuides).toEqual(webGuides)
  })

  it('open in-app screens where the phone has them', () => {
    expect(mobileRouteForGuideLink('/attorney-dashboard/leadgen/matches')).toBe('/(app)/new-matches')
    expect(mobileRouteForGuideLink('/attorney-dashboard/cases/tasks')).toBe('/(app)/tasks')
    expect(mobileRouteForGuideLink('/attorney-register')).toBeNull()
  })
})

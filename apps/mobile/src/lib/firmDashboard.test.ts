import { describe, expect, it } from 'vitest'
import {
  assignPickError,
  buildAttorneyJurisdictions,
  buildRoleMatrix,
  canManageMembershipOf,
  canSeeFirmTab,
  caseloadByOwner,
  caseloadPeople,
  caseTeamOptions,
  filterCaseload,
  firmAbilities,
  groupPermissions,
  isPermActive,
  landingTab,
  overrideBadge,
  overridesPayload,
  parseCapacity,
  parseMemberOverrides,
  readAttorneyCounties,
  splitAttorneyName,
  toggleAssignPick,
  togglePermOverride,
  UNASSIGNED_MEMBER,
} from './firmDashboard'
import type { FirmCaseRow, FirmMemberRow } from './firmApi'

const row = (over: Partial<FirmCaseRow>): FirmCaseRow => ({
  assessmentId: 'a',
  leadId: null,
  clientName: null,
  claimType: 'auto',
  leadStatus: 'contacted',
  assignments: [],
  openTaskCount: 0,
  unassigned: false,
  ...over,
})

describe('canSeeFirmTab', () => {
  it('shows every tab to firm admins', () => {
    expect(canSeeFirmTab('workflow', 'firm_admin', [])).toBe(true)
  })

  it('scopes staff to their permissions', () => {
    const intake = ['review_cases', 'message_plaintiffs', 'manage_documents']
    expect(canSeeFirmTab('newleads', 'intake_specialist', intake)).toBe(true)
    expect(canSeeFirmTab('templates', 'intake_specialist', intake)).toBe(true)
    expect(canSeeFirmTab('team', 'intake_specialist', intake)).toBe(false)
    expect(canSeeFirmTab('workflow', 'intake_specialist', intake)).toBe(false)
    expect(canSeeFirmTab('time', 'billing_admin', ['manage_billing'])).toBe(true)
    expect(canSeeFirmTab('newleads', 'billing_admin', ['manage_billing'])).toBe(false)
  })
})

describe('landingTab', () => {
  it('keeps a requested tab', () => {
    expect(landingTab('time', 'intake_specialist', ['review_cases'])).toBe('time')
  })
  it('sends reviewers to New Leads and assigners to Active Cases', () => {
    expect(landingTab(null, 'intake_specialist', ['review_cases'])).toBe('newleads')
    expect(landingTab(null, 'case_manager', ['assign_cases'])).toBe('caseload')
    expect(landingTab(null, 'firm_admin', ['review_cases'])).toBe('overview')
  })
})

describe('member overrides', () => {
  it('parses objects, legacy arrays and JSON strings', () => {
    expect(parseMemberOverrides({ grant: ['a'], revoke: ['b'] })).toEqual({ grant: ['a'], revoke: ['b'] })
    expect(parseMemberOverrides(['a'])).toEqual({ grant: ['a'], revoke: [] })
    expect(parseMemberOverrides('{"revoke":["x"]}')).toEqual({ grant: [], revoke: ['x'] })
    expect(parseMemberOverrides('nope')).toEqual({ grant: [], revoke: [] })
  })

  it('labels custom members but never firm admins', () => {
    expect(overrideBadge({ role: 'paralegal', permissions: { grant: ['a'], revoke: ['b', 'c'] } })).toBe('Custom +1 / −2')
    expect(overrideBadge({ role: 'firm_admin', permissions: { grant: ['a'] } })).toBeNull()
  })

  it('records grants and revokes relative to the role', () => {
    const defaults = ['view_all_cases']
    let draft = togglePermOverride('view_all_cases', defaults, { grant: [], revoke: [] })
    expect(draft).toEqual({ grant: [], revoke: ['view_all_cases'] })
    expect(isPermActive('view_all_cases', defaults, draft)).toBe(false)
    draft = togglePermOverride('assign_cases', defaults, draft)
    expect(draft.grant).toEqual(['assign_cases'])
    draft = togglePermOverride('view_all_cases', defaults, draft)
    expect(draft).toEqual({ grant: ['assign_cases'], revoke: [] })
  })

  it('re-derives the payload for the saved role', () => {
    expect(overridesPayload('paralegal', ['a'], { grant: ['a', 'b'], revoke: ['c'] })).toEqual({ grant: ['b'], revoke: [] })
    expect(overridesPayload('paralegal', ['a'], { grant: ['a'], revoke: [] })).toBeNull()
    expect(overridesPayload('firm_admin', [], { grant: ['b'], revoke: [] })).toBeNull()
  })
})

describe('role matrix', () => {
  it('falls back to local capabilities and appends unknown permissions', () => {
    expect(buildRoleMatrix(undefined).roles[0]).toBe('firm_admin')
    const m = buildRoleMatrix({ paralegal: ['view_all_cases', 'custom_perm'], custom_role: [] })
    expect(m.roles).toEqual(['paralegal', 'custom_role'])
    expect(m.columns[m.columns.length - 1]).toBe('custom_perm')
    expect(groupPermissions(['custom_perm', 'manage_users']).map((g) => g.label)).toEqual(['Firm', 'Other'])
  })
})

describe('membership controls', () => {
  const member = (role: string, id = 'm2') => ({ id, role }) as FirmMemberRow
  it('lets attorneys manage anyone but admins and themselves', () => {
    const attorney = firmAbilities({ currentRole: 'attorney', permissions: [], currentMemberId: 'm1' })
    expect(canManageMembershipOf(member('paralegal'), attorney)).toBe(true)
    expect(canManageMembershipOf(member('firm_admin'), attorney)).toBe(false)
    expect(canManageMembershipOf(member('paralegal', 'm1'), attorney)).toBe(false)
  })
})

describe('caseload', () => {
  const cases = [
    row({ assessmentId: '1', leadStatus: 'retained', primaryAttorney: { id: 'x', name: 'Ann' }, openTaskCount: 2 }),
    row({ assessmentId: '2', leadStatus: 'accepted', unassigned: true, venueCounty: 'Kern' }),
    row({ assessmentId: '3', leadStatus: 'contacted', primaryAttorney: { id: 'x', name: 'Ann' }, assignments: [{ role: 'paralegal', name: 'Bo' }] }),
  ]

  it('filters by stage, member and search', () => {
    expect(filterCaseload(cases, { status: 'retained', member: 'all', query: '' }).map((c) => c.assessmentId)).toEqual(['1'])
    expect(filterCaseload(cases, { status: 'all', member: UNASSIGNED_MEMBER, query: '' }).map((c) => c.assessmentId)).toEqual(['2'])
    expect(filterCaseload(cases, { status: 'all', member: 'Bo', query: '' }).map((c) => c.assessmentId)).toEqual(['3'])
    expect(filterCaseload(cases, { status: 'all', member: 'all', query: 'kern' }).map((c) => c.assessmentId)).toEqual(['2'])
  })

  it('rolls up people and owners', () => {
    expect(caseloadPeople(cases)).toEqual([
      { name: 'Ann', count: 2 },
      { name: 'Bo', count: 1 },
    ])
    expect(caseloadByOwner(cases)[0]).toEqual({ name: 'Ann', total: 2, withTasks: 1 })
  })
})

describe('case team picks', () => {
  it('defaults attorneys to lead, then secondary', () => {
    let picks = toggleAssignPick({}, 'att:1', '', false)
    expect(picks['att:1']).toBe('lead_attorney')
    picks = toggleAssignPick(picks, 'att:2', '', false)
    expect(picks['att:2']).toBe('secondary_attorney')
    expect(toggleAssignPick(picks, 'att:1', '', false)['att:1']).toBeUndefined()
  })

  it('rejects two people in a single-person role', () => {
    expect(assignPickError({}, [])).toMatch(/Select at least one/)
    expect(assignPickError({ a: 'lead_attorney', b: 'lead_attorney' }, ['paralegal'])).toMatch(/Only one person can be Lead Attorney/)
    expect(assignPickError({ a: 'paralegal', b: 'paralegal' }, ['paralegal'])).toBeNull()
  })

  it('gives staff their role-based case role when the firm offers it', () => {
    const members = [{ id: 'm', role: 'intake_specialist', user: { id: 'u', email: 'i@x.com' } }] as FirmMemberRow[]
    expect(caseTeamOptions([], members, ['intake_owner']).staff[0].defaultRole).toBe('intake_owner')
    expect(caseTeamOptions([], members, ['case_manager']).staff[0].defaultRole).toBe('case_manager')
  })
})

describe('attorney fields', () => {
  it('splits names and round-trips county coverage', () => {
    expect(splitAttorneyName('Ann Marie Lee Smith')).toEqual({ firstName: 'Ann', middleName: 'Marie Lee', lastName: 'Smith' })
    const counties = readAttorneyCounties([{ state: 'CA', counties: ['Kern', ''] }, { state: 'NV' }])
    expect(counties).toEqual({ CA: ['Kern'], NV: [] })
    expect(buildAttorneyJurisdictions(['CA', 'TX'], counties)).toEqual([
      { state: 'CA', counties: ['Kern'] },
      { state: 'TX', counties: [] },
    ])
  })

  it('parses capacity', () => {
    expect(parseCapacity('12.7')).toBe(12)
    expect(parseCapacity('')).toBeUndefined()
    expect(parseCapacity('abc')).toBeUndefined()
  })
})

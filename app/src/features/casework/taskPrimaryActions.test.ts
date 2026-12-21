import { describe, expect, it } from 'vitest'
import { resolveTaskHelpTooltip, resolveTaskPrimaryAction, sectionForTaskAction, taskSectionPath } from './taskPrimaryActions'

describe('taskSectionPath', () => {
  it('marks the case as opened from the task list without dropping the section query', () => {
    expect(taskSectionPath('lead-1', 'documents?view=signatures&doc=retainer', 'tasks')).toBe(
      '/attorney-dashboard/cases/lead-1/documents?view=signatures&doc=retainer&from=tasks',
    )
  })
})

describe('context-specific action labels', () => {
  it.each([
    ['Verify client contact information', 'Verify'],
    ['Review offer vs. case value', 'Review'],
    ['Draft demand letter', 'Draft'],
    ['Attorney review & approve demand', 'Review'],
    ['Log adjuster offer', 'Log'],
    ['Calculate special damages', 'Calculate'],
    ['Interview witnesses', 'Liability'],
    ['Collect Police/Incident Report', 'Collect'],
    ['Send retainer to client', 'Send'],
  ])('"%s" → %s', (title, label) => {
    expect(resolveTaskPrimaryAction({ title })?.label).toBe(label)
  })

  it('never falls back to a bare Open', () => {
    for (const title of ['Something bespoke the attorney typed', 'Lien investigation', 'Monitor ongoing treatment', 'Settlement posture']) {
      expect(resolveTaskPrimaryAction({ title })?.label).not.toBe('Open')
    }
  })
})

describe('resolveTaskPrimaryAction', () => {
  it('opens the Client Info tab for the verify-contact task', () => {
    const action = resolveTaskPrimaryAction({ title: 'Verify client contact information', taskType: 'client' })
    expect(action?.kind).toBe('open_client_info')
    expect(sectionForTaskAction(action!.kind)).toBe('client-info')
  })

  it("opens Insurance, not Client Info, for verifying the client's own coverage", () => {
    const action = resolveTaskPrimaryAction({ title: "Verify client's own coverage", taskType: 'milestone' })
    expect(action?.kind).toBe('open_insurance')
    expect(sectionForTaskAction(action!.kind)).toBe('insurance')
  })

  it('opens Medical, where the impact journal lives, for impact statement tasks', () => {
    const action = resolveTaskPrimaryAction({
      title: 'Schedule Client Interview for Daily Impact Statement',
      taskType: 'milestone',
    })
    expect(action?.kind).toBe('open_medical')
    expect(sectionForTaskAction(action!.kind)).toBe('medical')
    expect(action?.hint).toMatch(/daily-impact statement/)
  })

  it('explains that the pain and suffering narrative is the daily-impact statement', () => {
    expect(resolveTaskHelpTooltip({ title: 'Draft pain and suffering narrative' })).toMatch(/daily-impact statement/)
    expect(resolveTaskHelpTooltip({ title: 'Collect Additional Witness Statements' })).toMatch(/Liability tab/)
  })

  it('opens Medical for preparing the daily-impact statement', () => {
    const action = resolveTaskPrimaryAction({ title: 'Prepare daily-impact statement', taskType: 'milestone' })
    expect(action?.kind).toBe('open_medical')
  })

  it('opens Damages for reviewing the damages ledger', () => {
    for (const task of [
      { title: 'Review Comprehensive Damages Ledger', taskType: 'milestone' },
      { title: 'Review Comprehensive Damages Ledger', taskType: 'review', workflowStage: 'Demand package' },
      { title: 'Review Comprehensive Damages Ledger', taskType: 'demand' },
    ]) {
      const action = resolveTaskPrimaryAction(task as any)
      expect(action?.kind).toBe('open_damages')
      expect(sectionForTaskAction(action!.kind)).toBe('damages')
    }
  })

  it('does not read "client" as a lien', () => {
    expect(resolveTaskPrimaryAction({ title: 'Client follow-up call' })?.kind).toBe('open_overview')
    expect(resolveTaskPrimaryAction({ title: 'Resolve medical liens' })?.kind).toBe('open_insurance')
  })

  it('keeps other client tasks on Overview', () => {
    const action = resolveTaskPrimaryAction({ title: 'Confirm scope of representation', taskType: 'client' })
    expect(action?.kind).toBe('open_overview')
  })

  it.each([undefined, 'evidence', 'liability', 'general', 'insurance'])(
    'opens Insurance for confirming the defendant carrier and claim number (type %s)',
    (taskType) => {
      const action = resolveTaskPrimaryAction({
        title: 'Confirm defendant insurance carrier / claim number',
        taskType,
      })
      expect(action?.kind).toBe('open_insurance')
      expect(sectionForTaskAction(action!.kind)).toBe('insurance')
    },
  )

  it('opens the insurance request form for the Day-1 insurance task', () => {
    const action = resolveTaskPrimaryAction({ title: 'Request insurance details from client and defendant', taskType: 'general' })
    expect(action?.kind).toBe('request_insurance')
    expect(sectionForTaskAction(action!.kind)).toBe('insurance?request=1')
    expect(sectionForTaskAction(action!.kind, { done: true })).toBe('insurance')
  })

  it.each(['Request Dec Page from State Farm', 'Request declarations page from Zion'])(
    'opens Insurance for "%s"',
    (title) => {
      const action = resolveTaskPrimaryAction({ title, taskType: 'general' })
      expect(action?.kind).toBe('open_insurance')
    },
  )

  it.each(['Confirm defendant identification', 'Identify the defendant', "Confirm defendant's name", 'Identify all defendants'])(
    'opens Liability for "%s"',
    (title) => {
      const action = resolveTaskPrimaryAction({ title, notes: 'Their carrier and policy number are still unknown.' } as any)
      expect(action?.kind).toBe('open_liability')
      expect(sectionForTaskAction(action!.kind)).toBe('liability')
    },
  )

  it.each([
    ['Review security footage request', 'evidence'],
    ['Analyze security footage', 'general'],
    ['Request dashcam video from witness', 'evidence'],
    ['Obtain CCTV from the store', undefined],
    ['Send surveillance preservation letter', 'general'],
  ])('opens Liability for "%s"', (title, taskType) => {
    const action = resolveTaskPrimaryAction({ title, taskType, workflowPhase: 'Investigation' })
    expect(action?.kind).toBe('open_liability')
    expect(sectionForTaskAction(action!.kind)).toBe('liability')
    expect(resolveTaskHelpTooltip({ title })).toMatch(/Liability Evidence/)
  })

  it.each([
    'Conduct site visit to assess security measures',
    'Schedule scene inspection',
    'Inspect the premises for hazards',
    'Prepare witness interview summaries',
    'Interview witnesses',
  ])('opens Liability for "%s" even in a demand stage', (title) => {
    const action = resolveTaskPrimaryAction({ title, taskType: 'general', workflowPhase: 'Demand Preparation', workflowStage: 'Demand package' })
    expect(sectionForTaskAction(action!.kind)).toBe('liability')
    expect(resolveTaskHelpTooltip({ title })).toMatch(/Liability/)
  })

  it.each([
    ['Confirm treatment complete / MMI (discharge or MMI note on file)', 'medical'],
    ["Identify all liens and request payoff figures (health, medical, gov't)", 'settlement'],
  ])('keeps "%s" on %s', (title, section) => {
    const action = resolveTaskPrimaryAction({ title, taskType: 'milestone', workflowPhase: 'Demand Preparation' })
    expect(sectionForTaskAction(action!.kind)).toBe(section)
  })

  it('keeps the defendant-carrier task on Insurance', () => {
    expect(resolveTaskPrimaryAction({ title: 'Identify defendant and insurance carrier' })?.kind).toBe('open_insurance')
  })

  it('sends the carrier letter from the Insurance tab', () => {
    const action = resolveTaskPrimaryAction({ title: 'Send Letter of Representation (LOR)' })
    expect(action?.kind).toBe('send_lor')
    expect(sectionForTaskAction(action!.kind)).toBe('insurance?letter=1')
  })

  it('sends provider letters from the Medical tab', () => {
    const action = resolveTaskPrimaryAction({ title: 'Send letters of representation to providers' })
    expect(action?.kind).toBe('send_lor_providers')
    expect(sectionForTaskAction(action!.kind)).toBe('medical?letter=1')
  })

  // Every task below sits in the Demand Preparation / Demand package stage; the
  // title, not the stage, decides where Open lands.
  it.each([
    ['Draft demand letter', 'demand'],
    ['Attorney review & approve demand', 'demand'],
    ['Review prior injuries and conditions', 'medical'],
    ['Consult with medical expert on injury impact', 'medical'],
    ['Schedule follow-up with medical expert', 'medical'],
    ["Review medical expert's report", 'medical'],
    ['Confirm treatment complete / MMI (discharge or MMI note on file)', 'medical'],
    ['Collect daily impact statement', 'documents?view=requests'],
    ['Draft daily impact journal template', 'medical'],
    ['Assist client with daily impact journal', 'medical'],
    ['Verify wage loss and gather proof', 'damages'],
    ['Collect Medical bills', 'documents?view=requests'],
    ['Draft pain and suffering narrative', 'medical'],
    ['Calculate pain and suffering multiplier', 'demand'],
    ['Collect Additional Witness Statements', 'liability'],
    ['Collect surveillance footage', 'liability'],
    ["Identify all liens and request payoff figures (health, medical, gov't)", 'settlement'],
  ])('opens "%s" on %s', (title, section) => {
    const action = resolveTaskPrimaryAction({
      title,
      taskType: 'general',
      workflowPhase: 'Demand Preparation',
      workflowStage: 'Demand package',
    })
    expect(sectionForTaskAction(action!.kind)).toBe(section)
  })

  it('still sends a generic Demand package task to Demand', () => {
    const action = resolveTaskPrimaryAction({
      title: 'Prepare exhibits',
      workflowPhase: 'Demand Preparation',
      workflowStage: 'Demand package',
    })
    expect(sectionForTaskAction(action!.kind)).toBe('demand')
  })
})

describe('resolveTaskHelpTooltip', () => {
  const generatedTitles = [
    'Open matter & run conflict check',
    'Send retainer to client',
    'Confirm signed representation agreement',
    'Send client welcome packet',
    'Request police / incident report',
    'Send letters of representation to providers',
    'Open insurance claims (liability + UM/UIM)',
    'Monitor ongoing treatment',
    'Treatment complete / MMI reached',
    'Gather photos, witness statements & scene evidence',
    'All medical records & bills received',
    'Compile special damages summary',
    'Draft demand letter',
    'Attorney review & approve demand',
    'Demand sent to carrier',
    'Adjuster offer received',
    'Evaluate offer vs. case value',
    'Counter & negotiate',
    'Client approval of settlement terms',
    'Settlement reached',
    'Execute release & settlement documents',
    'Resolve medical liens',
    'Disburse & send client closing statement',
    'Close matter',
    'Collect Wage verification',
    'Resolve treatment continuity gap',
    'Confirm current treatment status with client',
    'Review negotiation posture',
    'Move file into demand drafting',
    "Confirm the client's own coverage (UM/UIM, PIP/MedPay)",
    'Contact the client about the treatment gap',
    'Open the lien / subrogation investigation',
    'Document future treatment / life-care costs',
    'Confirm defendant insurance carrier / claim number',
    'Request Dec Page from State Farm',
    'Something the attorney typed by hand',
  ]

  it.each(generatedTitles)('has help copy for "%s"', (title) => {
    expect(resolveTaskHelpTooltip({ title })?.length).toBeGreaterThan(20)
  })

  it('uses the task notes when no specific copy exists', () => {
    const help = resolveTaskHelpTooltip({
      title: 'Call Dr. Lee',
      notes: 'Ask the office for the updated narrative report before Friday.',
    })
    expect(help).toBe('Ask the office for the updated narrative report before Friday.')
  })

  it('returns nothing for an untitled task', () => {
    expect(resolveTaskHelpTooltip({ title: '  ' })).toBeNull()
  })
})

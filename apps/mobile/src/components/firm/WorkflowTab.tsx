import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import {
  createFirmWorkflow,
  deleteFirmWorkflow,
  getFirmWorkflows,
  saveFirmWorkflowStructure,
  seedDefaultFirmWorkflow,
  updateFirmWorkflow,
  type FirmWorkflow,
  type FirmWorkflowPhase,
  type FirmWorkflowStage,
  type FirmWorkflowStep,
  type FirmWorkflowsResponse,
  type WorkflowStepType,
} from '../../lib/firmApi'
import { getApiErrorMessage } from '../../lib/api'
import {
  cloneWorkflow,
  CONDITION_VALUE_SUGGESTIONS,
  conditionFieldPatch,
  conditionValues,
  emptyPhase,
  emptyStage,
  emptyStep,
  isMultiValueOp,
  mapPhase,
  mapStage,
  mapStep,
  moveItem,
  plural,
  PRACTICE_AREAS,
  stepTypePatch,
  workflowTally,
} from '../../lib/firmWorkflows'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { LabeledInput, Notice, Pill, PrimaryButton, SettingsCard } from '../SettingsUi'
import { IconAction, TextAction, ToggleRow, firmStyles } from './FirmUi'
import { colors, radii, space } from '../../theme/tokens'

const STEP_TONE: Record<WorkflowStepType, string> = {
  task: colors.muted,
  milestone: '#d97706',
  checkpoint: '#0284c7',
  deadline: colors.danger,
  document: colors.primary,
  ai_milestone: '#7c3aed',
}

type StepField = 'stepType' | 'aiSignal' | 'assigneeRole' | 'member' | 'template' | 'condField' | 'condOp' | 'condValue'
type PickerTarget = { kind: 'practiceArea' } | { kind: 'step'; pi: number; si: number; ti: number; field: StepField } | null

export function WorkflowTab() {
  const [data, setData] = useState<FirmWorkflowsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<FirmWorkflow | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nameError, setNameError] = useState<string | null>(null)
  const [picker, setPicker] = useState<PickerTarget>(null)
  const [openStep, setOpenStep] = useState<string | null>(null)
  const selectedRef = useRef<string | null>(null)

  const load = useCallback(async (selectId?: string) => {
    setLoading(true)
    try {
      const res = await getFirmWorkflows()
      setData(res)
      const next = (selectId && res.workflows.find((w) => w.id === selectId)) || res.workflows.find((w) => w.id === selectedRef.current) || res.workflows[0] || null
      selectedRef.current = next?.id ?? null
      setSelectedId(next?.id ?? null)
      setDraft(next ? cloneWorkflow(next) : null)
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to load workflows.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const canManage = data?.canManage ?? false
  const roles = data?.roles ?? []
  const templates = data?.templates ?? []
  const stepTypes = data?.stepTypes ?? []
  const aiSignals = data?.aiSignals ?? []
  const conditionFields = data?.conditionFields ?? []
  const conditionOps = data?.conditionOps ?? []
  const members = data?.members ?? []
  const tally = workflowTally(draft)

  const run = async (fn: () => Promise<void>, fail: string) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(getApiErrorMessage(err) || fail)
    } finally {
      setBusy(false)
    }
  }

  const select = (w: FirmWorkflow) => {
    selectedRef.current = w.id
    setSelectedId(w.id)
    setDraft(cloneWorkflow(w))
    setNameError(null)
    setOpenStep(null)
  }

  const save = () => {
    if (!draft) return
    if (!draft.name.trim()) return setNameError('Give the workflow a name before saving.')
    setNameError(null)
    void run(async () => {
      await updateFirmWorkflow(draft.id, { name: draft.name.trim(), description: draft.description, practiceArea: draft.practiceArea, isActive: draft.isActive })
      const saved = await saveFirmWorkflowStructure(draft.id, draft.phases)
      await load(saved.id)
    }, 'Failed to save workflow.')
  }

  const confirmApply = () =>
    draft &&
    Alert.alert('Apply this workflow?', `Apply "${draft.name}" as your firm's standard workflow? New matters will follow this pipeline, and it replaces any previously applied workflow.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Apply workflow',
        onPress: () =>
          void run(async () => {
            await updateFirmWorkflow(draft.id, { isDefault: true, isActive: true })
            await load(draft.id)
          }, 'Failed to apply workflow.'),
      },
    ])

  const confirmDelete = () =>
    draft &&
    Alert.alert('Delete workflow?', `This will permanently delete "${draft.name}". This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete workflow',
        style: 'destructive',
        onPress: () =>
          void run(async () => {
            await deleteFirmWorkflow(draft.id)
            await load()
          }, 'Failed to delete workflow.'),
      },
    ])

  const patchDraft = (patch: Partial<FirmWorkflow>) => setDraft((d) => (d ? { ...d, ...patch } : d))
  const setPhases = (fn: (phases: FirmWorkflowPhase[]) => FirmWorkflowPhase[]) => setDraft((d) => (d ? { ...d, phases: fn(d.phases) } : d))
  const patchPhase = (pi: number, patch: Partial<FirmWorkflowPhase>) => setPhases((p) => mapPhase(p, pi, (x) => ({ ...x, ...patch })))
  const patchStage = (pi: number, si: number, patch: Partial<FirmWorkflowStage>) => setPhases((p) => mapStage(p, pi, si, (x) => ({ ...x, ...patch })))
  const patchStep = (pi: number, si: number, ti: number, patch: Partial<FirmWorkflowStep>) => setPhases((p) => mapStep(p, pi, si, ti, (x) => ({ ...x, ...patch })))

  const pickerStep = picker?.kind === 'step' ? draft?.phases[picker.pi]?.stages[picker.si]?.steps[picker.ti] : undefined
  const pickerConfig = (() => {
    if (!picker) return null
    if (picker.kind === 'practiceArea') {
      const areas = PRACTICE_AREAS.map((a) => ({ value: a, label: a }))
      if (draft?.practiceArea && !PRACTICE_AREAS.includes(draft.practiceArea)) areas.push({ value: draft.practiceArea, label: draft.practiceArea })
      return { title: 'Practice area', options: areas, selected: [draft?.practiceArea ?? ''], emptyLabel: 'Select practice area…', multiple: false }
    }
    const step = pickerStep
    if (!step) return null
    switch (picker.field) {
      case 'stepType':
        return { title: 'Step type', options: stepTypes, selected: [step.stepType], multiple: false }
      case 'aiSignal':
        return { title: 'AI signal', options: aiSignals, selected: [step.aiSignal ?? ''], emptyLabel: 'Choose signal…', multiple: false }
      case 'assigneeRole':
        return { title: 'Owner role', options: roles, selected: [step.assigneeRole ?? ''], emptyLabel: 'Any owner', multiple: false }
      case 'member':
        return { title: 'Default assignee', options: members.map((m) => ({ value: m.firmMemberId, label: m.name })), selected: [step.assigneeFirmMemberId ?? ''], emptyLabel: 'Unassigned', multiple: false }
      case 'template':
        return { title: 'Linked document', options: templates.map((t) => ({ value: t.id, label: t.name })), selected: [step.templateId ?? ''], emptyLabel: 'No document', multiple: false }
      case 'condField':
        return { title: 'Only if', options: conditionFields, selected: [step.conditionField ?? ''], emptyLabel: 'Always', multiple: false }
      case 'condOp':
        return { title: 'Condition', options: conditionOps, selected: [step.conditionOp ?? ''], multiple: false }
      case 'condValue': {
        const multi = isMultiValueOp(step.conditionOp)
        return {
          title: multi ? 'Values' : 'Value',
          options: CONDITION_VALUE_SUGGESTIONS[step.conditionField ?? ''] ?? [],
          selected: multi ? conditionValues(step.conditionValue) : [step.conditionValue ?? ''],
          emptyLabel: multi ? undefined : 'Select a value…',
          multiple: multi,
        }
      }
    }
  })()

  const applyPick = (values: string[]) => {
    if (!picker) return
    const v = values[0] || null
    if (picker.kind === 'practiceArea') return patchDraft({ practiceArea: v })
    const { pi, si, ti, field } = picker
    const step = pickerStep
    if (!step) return
    const patch: Partial<FirmWorkflowStep> =
      field === 'stepType'
        ? v
          ? stepTypePatch(v as WorkflowStepType)
          : {}
        : field === 'aiSignal'
          ? { aiSignal: v }
          : field === 'assigneeRole'
            ? { assigneeRole: v }
            : field === 'member'
              ? { assigneeFirmMemberId: v }
              : field === 'template'
                ? { templateId: v }
                : field === 'condField'
                  ? conditionFieldPatch(v, step.conditionOp, conditionOps[0]?.value || 'eq')
                  : field === 'condOp'
                    ? v
                      ? { conditionOp: v }
                      : {}
                    : { conditionValue: isMultiValueOp(step.conditionOp) ? (values.length ? values.join(',') : null) : v }
    patchStep(pi, si, ti, patch)
  }

  const optionLabel = (opts: Array<{ value: string; label: string }>, v: string | null | undefined, fallback: string) => (v ? opts.find((o) => o.value === v)?.label || v : fallback)

  const conditionValueLabel = (step: FirmWorkflowStep) => {
    const options = CONDITION_VALUE_SUGGESTIONS[step.conditionField ?? '']
    if (isMultiValueOp(step.conditionOp)) {
      const selected = conditionValues(step.conditionValue)
      if (!selected.length) return ''
      return options?.filter((o) => selected.includes(o.value)).map((o) => o.label).join(', ') || `${selected.length} selected`
    }
    return optionLabel(options ?? [], step.conditionValue, '')
  }

  const renderStep = (step: FirmWorkflowStep, pi: number, si: number, ti: number, total: number) => {
    const key = `${pi}.${si}.${ti}`
    const open = openStep === key
    const isAi = step.stepType === 'ai_milestone'
    const pick = (field: StepField) => setPicker({ kind: 'step', pi, si, ti, field })
    const summary = [
      optionLabel(stepTypes, step.stepType, step.stepType),
      isAi ? optionLabel(aiSignals, step.aiSignal, 'No signal') : optionLabel(roles, step.assigneeRole, 'Any owner'),
      !isAi && step.dueOffsetDays != null ? `Day ${step.dueOffsetDays}` : '',
      !isAi && step.required ? 'Required' : '',
      step.conditionField ? 'Conditional' : '',
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <View key={ti} style={styles.step}>
        <View style={firmStyles.rowBetween}>
          <Ionicons name="sparkles" size={14} color={STEP_TONE[step.stepType] || colors.muted} />
          <TextInput
            style={[styles.inlineInput, firmStyles.flex]}
            value={step.title}
            editable={canManage}
            placeholder={isAi ? 'AI milestone label' : 'Step / task title'}
            placeholderTextColor={colors.muted}
            onChangeText={(title) => patchStep(pi, si, ti, { title })}
          />
          <TouchableOpacity onPress={() => setOpenStep(open ? null : key)} hitSlop={6} accessibilityLabel={open ? 'Collapse step' : 'Expand step'}>
            <Ionicons name={open ? 'chevron-up-circle-outline' : 'chevron-down-circle-outline'} size={22} color={colors.primary} />
          </TouchableOpacity>
        </View>
        {!open ? (
          <Text style={firmStyles.small} onPress={() => setOpenStep(key)}>
            {summary}
          </Text>
        ) : (
          <View style={styles.stepBody}>
            <PickerField label="Step type" value={optionLabel(stepTypes, step.stepType, step.stepType)} disabled={!canManage} onPress={() => pick('stepType')} />
            {isAi ? (
              <PickerField label="AI signal" value={optionLabel(aiSignals, step.aiSignal, '')} placeholder="Choose signal…" disabled={!canManage} onPress={() => pick('aiSignal')} />
            ) : (
              <>
                <PickerField label="Owner role" value={optionLabel(roles, step.assigneeRole, 'Any owner')} disabled={!canManage} onPress={() => pick('assigneeRole')} />
                <PickerField
                  label="Default assignee"
                  value={step.assigneeFirmMemberId ? members.find((m) => m.firmMemberId === step.assigneeFirmMemberId)?.name || step.assigneeName || 'Unknown member' : 'Unassigned'}
                  disabled={!canManage}
                  onPress={() => pick('member')}
                />
                <LabeledInput
                  label="Due (day)"
                  keyboardType="number-pad"
                  placeholder="—"
                  editable={canManage}
                  value={step.dueOffsetDays == null ? '' : String(step.dueOffsetDays)}
                  onChangeText={(v) => {
                    const digits = v.replace(/[^\d]/g, '')
                    patchStep(pi, si, ti, { dueOffsetDays: digits === '' ? null : Number(digits) })
                  }}
                />
                <ToggleRow label="Required" value={step.required} disabled={!canManage} onChange={(required) => patchStep(pi, si, ti, { required })} />
                <PickerField
                  label="Linked document"
                  value={step.templateId ? templates.find((t) => t.id === step.templateId)?.name || step.templateName || 'Unknown template' : 'No document'}
                  disabled={!canManage}
                  onPress={() => pick('template')}
                />
              </>
            )}
            <PickerField label="Only if" value={optionLabel(conditionFields, step.conditionField, 'Always')} disabled={!canManage} onPress={() => pick('condField')} />
            {step.conditionField ? (
              <>
                <PickerField label="Condition" value={optionLabel(conditionOps, step.conditionOp, '')} disabled={!canManage} onPress={() => pick('condOp')} />
                {CONDITION_VALUE_SUGGESTIONS[step.conditionField] ? (
                  <PickerField
                    label={isMultiValueOp(step.conditionOp) ? 'Values' : 'Value'}
                    value={conditionValueLabel(step)}
                    placeholder={isMultiValueOp(step.conditionOp) ? 'Select value(s)…' : 'Select a value…'}
                    disabled={!canManage}
                    onPress={() => pick('condValue')}
                  />
                ) : (
                  <LabeledInput
                    label="Value"
                    editable={canManage}
                    value={step.conditionValue ?? ''}
                    placeholder={isMultiValueOp(step.conditionOp) ? 'value(s), comma-separated' : 'value'}
                    onChangeText={(v) => patchStep(pi, si, ti, { conditionValue: v || null })}
                  />
                )}
              </>
            ) : null}
            {canManage ? (
              <View style={styles.moveRow}>
                <IconAction icon="arrow-up" label="Move step up" disabled={ti === 0} onPress={() => setPhases((p) => mapStage(p, pi, si, (s) => ({ ...s, steps: moveItem(s.steps, ti, -1) })))} />
                <IconAction
                  icon="arrow-down"
                  label="Move step down"
                  disabled={ti === total - 1}
                  onPress={() => setPhases((p) => mapStage(p, pi, si, (s) => ({ ...s, steps: moveItem(s.steps, ti, 1) })))}
                />
                <View style={firmStyles.flex} />
                <TextAction
                  label="Remove step"
                  tone="danger"
                  onPress={() => {
                    setOpenStep(null)
                    setPhases((p) => mapStage(p, pi, si, (s) => ({ ...s, steps: s.steps.filter((_, j) => j !== ti) })))
                  }}
                />
              </View>
            ) : null}
          </View>
        )}
      </View>
    )
  }

  const renderStage = (stage: FirmWorkflowStage, pi: number, si: number, total: number) => (
    <View key={si} style={styles.stage}>
      <View style={firmStyles.rowBetween}>
        <View style={[firmStyles.flex, firmStyles.gap]}>
          <TextInput
            style={[styles.inlineInput, styles.bold]}
            value={stage.name}
            editable={canManage}
            placeholder="Stage name"
            placeholderTextColor={colors.muted}
            onChangeText={(name) => patchStage(pi, si, { name })}
          />
          <TextInput
            style={[styles.inlineInput, styles.smallInput]}
            value={stage.description ?? ''}
            editable={canManage}
            placeholder="Short description (optional)"
            placeholderTextColor={colors.muted}
            onChangeText={(v) => patchStage(pi, si, { description: v || null })}
          />
        </View>
        {canManage ? (
          <View style={styles.moveCol}>
            <IconAction icon="chevron-up" label="Move stage up" disabled={si === 0} onPress={() => setPhases((p) => mapPhase(p, pi, (x) => ({ ...x, stages: moveItem(x.stages, si, -1) })))} />
            <IconAction
              icon="chevron-down"
              label="Move stage down"
              disabled={si === total - 1}
              onPress={() => setPhases((p) => mapPhase(p, pi, (x) => ({ ...x, stages: moveItem(x.stages, si, 1) })))}
            />
            <IconAction
              icon="trash-outline"
              label="Remove stage"
              tone="danger"
              onPress={() => {
                setOpenStep(null)
                setPhases((p) => mapPhase(p, pi, (x) => ({ ...x, stages: x.stages.filter((_, i) => i !== si) })))
              }}
            />
          </View>
        ) : null}
      </View>
      {stage.steps.length === 0 ? <Text style={firmStyles.small}>No steps in this stage yet.</Text> : stage.steps.map((step, ti) => renderStep(step, pi, si, ti, stage.steps.length))}
      {canManage ? (
        <TouchableOpacity style={styles.addDashed} onPress={() => setPhases((p) => mapStage(p, pi, si, (s) => ({ ...s, steps: [...s.steps, emptyStep()] })))}>
          <Ionicons name="add" size={14} color={colors.textSecondary} />
          <Text style={styles.addText}>Add step</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  )

  return (
    <SettingsCard icon="git-branch-outline" title="Workflow">
      <Text style={firmStyles.muted}>
        Standardize how your firm runs a matter. A workflow is a pipeline of phases (Intake → Closing); each phase has stages, and each stage a checklist of typed steps. AI
        milestones update automatically; conditional steps only apply to matching cases.
      </Text>
      {canManage ? (
        <View style={firmStyles.wrap}>
          <PrimaryButton label="New workflow" icon="add" disabled={busy} onPress={() => void run(async () => load((await createFirmWorkflow({ name: 'New workflow' })).id), 'Failed to create workflow.')} />
          <PrimaryButton
            tone="secondary"
            label="Add default workflow"
            icon="sparkles-outline"
            disabled={busy}
            onPress={() => void run(async () => load((await seedDefaultFirmWorkflow()).id), 'Failed to add the default workflow.')}
          />
        </View>
      ) : null}
      {error ? <Notice tone="danger" text={error} /> : null}

      {loading && !data ? (
        <ActivityIndicator color={colors.primary} style={{ marginVertical: space.lg }} />
      ) : !data || data.workflows.length === 0 ? (
        <Text style={firmStyles.muted}>{canManage ? 'No workflows yet. Add the recommended default to get started, or create your own.' : 'No workflows have been set up for your firm yet.'}</Text>
      ) : (
        <>
          {data.workflows.map((w) => {
            const active = w.id === selectedId
            return (
              <TouchableOpacity key={w.id} style={[styles.workflowRow, active && styles.workflowRowOn]} onPress={() => select(w)} accessibilityRole="button" accessibilityState={{ selected: active }}>
                <View style={firmStyles.wrap}>
                  <Ionicons name="git-branch-outline" size={16} color={colors.primary} />
                  <Text style={[firmStyles.strong, firmStyles.flex]} numberOfLines={1}>
                    {w.name}
                  </Text>
                  {w.isDefault ? <Pill label="Applied" tone="success" /> : null}
                  {!w.isActive && !w.isDefault ? <Pill label="Hidden" /> : null}
                </View>
                <Text style={firmStyles.small}>
                  {w.practiceArea ? `${w.practiceArea} · ` : ''}
                  {plural(w.phaseCount, 'phase')} · {plural(w.stepCount, 'step')}
                </Text>
              </TouchableOpacity>
            )
          })}

          {draft ? (
            <View style={styles.editor}>
              <LabeledInput
                label="Workflow name"
                value={draft.name}
                editable={canManage}
                error={nameError}
                onChangeText={(name) => {
                  if (nameError) setNameError(null)
                  patchDraft({ name })
                }}
              />
              <PickerField label="Practice area" value={draft.practiceArea ?? ''} placeholder="Select practice area…" disabled={!canManage} onPress={() => setPicker({ kind: 'practiceArea' })} />
              <LabeledInput label="Description" multiline editable={canManage} value={draft.description ?? ''} onChangeText={(v) => patchDraft({ description: v || null })} />
              {canManage ? (
                <>
                  {draft.isDefault ? (
                    <Notice tone="success" text="Applied. This is your firm's standard workflow. New matters follow this pipeline." />
                  ) : (
                    <View style={styles.applyBox}>
                      <Text style={firmStyles.muted}>Not applied. Apply it to make it your firm's standard workflow.</Text>
                      <PrimaryButton label="Apply this workflow" icon="checkmark-circle-outline" disabled={busy} onPress={confirmApply} />
                    </View>
                  )}
                  <ToggleRow label="Available for use" value={draft.isActive} disabled={draft.isDefault} onChange={(isActive) => patchDraft({ isActive })} />
                  <View style={firmStyles.wrap}>
                    <PrimaryButton tone="secondary" label="Delete" icon="trash-outline" disabled={busy} onPress={confirmDelete} />
                    <View style={firmStyles.flex}>
                      <PrimaryButton label={busy ? 'Saving…' : 'Save changes'} icon="save-outline" busy={busy} onPress={save} />
                    </View>
                  </View>
                </>
              ) : null}

              <View style={firmStyles.rowBetween}>
                <Text style={firmStyles.strong}>
                  {plural(tally.phases, 'phase')} · {plural(tally.stages, 'stage')} · {plural(tally.steps, 'step')}
                </Text>
                {canManage ? <TextAction label="+ Add phase" onPress={() => setPhases((p) => [...p, emptyPhase()])} /> : null}
              </View>

              {draft.phases.length === 0 ? (
                <Text style={firmStyles.muted}>No phases yet. Add a phase to build the pipeline.</Text>
              ) : (
                draft.phases.map((phase, pi) => (
                  <View key={pi} style={styles.phase}>
                    <View style={styles.phaseHead}>
                      <View style={styles.phaseNum}>
                        <Text style={styles.phaseNumText}>{pi + 1}</Text>
                      </View>
                      <View style={[firmStyles.flex, firmStyles.gap]}>
                        <TextInput
                          style={[styles.inlineInput, styles.bold]}
                          value={phase.name}
                          editable={canManage}
                          placeholder="Phase name (e.g. Intake)"
                          placeholderTextColor={colors.muted}
                          onChangeText={(name) => patchPhase(pi, { name })}
                        />
                        <TextInput
                          style={[styles.inlineInput, styles.smallInput]}
                          value={phase.description ?? ''}
                          editable={canManage}
                          placeholder="Phase description (optional)"
                          placeholderTextColor={colors.muted}
                          onChangeText={(v) => patchPhase(pi, { description: v || null })}
                        />
                      </View>
                      {canManage ? (
                        <View style={styles.moveCol}>
                          <IconAction icon="chevron-up" label="Move phase up" disabled={pi === 0} onPress={() => setPhases((p) => moveItem(p, pi, -1))} />
                          <IconAction icon="chevron-down" label="Move phase down" disabled={pi === draft.phases.length - 1} onPress={() => setPhases((p) => moveItem(p, pi, 1))} />
                          <IconAction
                            icon="trash-outline"
                            label="Remove phase"
                            tone="danger"
                            onPress={() => {
                              setOpenStep(null)
                              setPhases((p) => p.filter((_, i) => i !== pi))
                            }}
                          />
                        </View>
                      ) : null}
                    </View>
                    <View style={styles.phaseBody}>
                      {phase.stages.length === 0 ? <Text style={firmStyles.small}>No stages in this phase yet.</Text> : phase.stages.map((stage, si) => renderStage(stage, pi, si, phase.stages.length))}
                      {canManage ? (
                        <TouchableOpacity style={[styles.addDashed, styles.addPhaseStage]} onPress={() => setPhases((p) => mapPhase(p, pi, (x) => ({ ...x, stages: [...x.stages, emptyStage()] })))}>
                          <Ionicons name="add" size={14} color={colors.primary} />
                          <Text style={[styles.addText, { color: colors.primary }]}>Add stage</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  </View>
                ))
              )}
            </View>
          ) : (
            <Text style={firmStyles.muted}>Select a workflow to view or edit it.</Text>
          )}
        </>
      )}

      <OptionPickerSheet
        visible={pickerConfig !== null}
        title={pickerConfig?.title ?? ''}
        options={pickerConfig?.options ?? []}
        selected={pickerConfig?.selected ?? []}
        multiple={pickerConfig?.multiple}
        searchable={(pickerConfig?.options.length ?? 0) > 10}
        emptyLabel={pickerConfig?.emptyLabel}
        onChange={applyPick}
        onClose={() => setPicker(null)}
      />
    </SettingsCard>
  )
}

const styles = StyleSheet.create({
  workflowRow: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, marginTop: space.sm, gap: 2 },
  workflowRowOn: { borderColor: colors.primary, backgroundColor: '#eef2ff' },
  editor: { marginTop: space.md, gap: space.md },
  applyBox: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, gap: space.sm, backgroundColor: colors.surface },
  phase: { borderWidth: 1, borderColor: '#c7d2fe', borderRadius: radii.md, backgroundColor: '#f5f7ff' },
  phaseHead: { flexDirection: 'row', gap: space.sm, padding: space.md, borderBottomWidth: 1, borderBottomColor: '#e0e7ff' },
  phaseNum: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  phaseNumText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  phaseBody: { padding: space.sm, gap: space.sm },
  stage: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, backgroundColor: colors.card, padding: space.sm, gap: space.sm },
  step: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.sm, padding: space.sm, gap: space.xs, backgroundColor: colors.card },
  stepBody: { gap: space.sm, marginTop: space.xs },
  inlineInput: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.sm, paddingHorizontal: space.sm, paddingVertical: 6, fontSize: 14, color: colors.text, backgroundColor: colors.card },
  smallInput: { fontSize: 12 },
  bold: { fontWeight: '700' },
  moveCol: { gap: space.xs },
  moveRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  addDashed: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radii.sm, paddingHorizontal: space.md, paddingVertical: 6 },
  addPhaseStage: { borderColor: '#a5b4fc' },
  addText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
})

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router, useLocalSearchParams } from 'expo-router'
import * as DocumentPicker from 'expo-document-picker'
import * as Haptics from 'expo-haptics'
import {
  createHipaaAuthorization,
  createPoliceReportAuthorization,
  createRetainerAgreement,
  getApiErrorMessage,
  getCaseEnvelopes,
  getEsignProviders,
  getLeadDetails,
  getSigningDefaults,
  listCaseFirmTemplates,
  sendCaseFirmTemplate,
  textEnvelope,
  uploadFeeAgreement,
  type CaseFirmTemplate,
  type DocumentEnvelope,
  type EsignDocType,
  type EsignProviderMeta,
} from '../../src/lib/api'
import {
  SEND_DOC_TYPES,
  availableProviders,
  findOutstanding,
  initialSendDocType,
  needsCountersign,
  parseContingency,
  selectableTemplates,
  sendsAsType,
  usesFirmTemplate,
  validateSend,
  type RetainerSource,
  type SendDocType,
} from '../../src/lib/esignSend'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

type PickedFile = { uri: string; name: string; mimeType?: string | null }

function Field({
  label,
  value,
  onChange,
  placeholder,
  keyboardType,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  keyboardType?: 'email-address' | 'decimal-pad'
}) {
  return (
    <View>
      <Text style={[styles.label, styles.fieldGap]}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        keyboardType={keyboardType}
        autoCapitalize={keyboardType === 'email-address' ? 'none' : 'sentences'}
        accessibilityLabel={label}
      />
    </View>
  )
}

function Choice<T extends string>({ options, value, onChange }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <View style={styles.choiceList}>
      {options.map((o) => {
        const on = o.id === value
        return (
          <TouchableOpacity
            key={o.id}
            style={[styles.choice, on && styles.choiceOn]}
            onPress={() => onChange(o.id)}
            activeOpacity={0.85}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
          >
            <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={18} color={on ? colors.primary : colors.textSecondary} />
            <Text style={[styles.choiceText, on && styles.choiceTextOn]}>{o.label}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

export default function SendSignatureScreen() {
  const { leadId, doc } = useLocalSearchParams<{ leadId?: string; doc?: string }>()
  const [loading, setLoading] = useState(true)
  const [providers, setProviders] = useState<EsignProviderMeta[]>([])
  const [envelopes, setEnvelopes] = useState<DocumentEnvelope[]>([])
  const [templates, setTemplates] = useState<CaseFirmTemplate[]>([])

  const [docType, setDocType] = useState<SendDocType>(initialSendDocType(doc))
  const [source, setSource] = useState<RetainerSource>('platform')
  const [templateId, setTemplateId] = useState<string | null>(null)
  const [provider, setProvider] = useState<string | null>(null)
  const [signerName, setSignerName] = useState('')
  const [signerEmail, setSignerEmail] = useState('')
  const [clientDob, setClientDob] = useState('')
  const [recordsCustodian, setRecordsCustodian] = useState('')
  const [recordsDateRange, setRecordsDateRange] = useState('')
  const [firmName, setFirmName] = useState('')
  const [attorneyName, setAttorneyName] = useState('')
  const [contingency, setContingency] = useState('33.33')
  const [costs, setCosts] = useState('')
  const [scope, setScope] = useState('')
  const [agencyName, setAgencyName] = useState('')
  const [reportNumber, setReportNumber] = useState('')
  const [incidentDate, setIncidentDate] = useState('')
  const [incidentVenue, setIncidentVenue] = useState('')
  const [csName, setCsName] = useState('')
  const [csEmail, setCsEmail] = useState('')
  const [file, setFile] = useState<PickedFile | null>(null)
  const [fileTitle, setFileTitle] = useState('')
  const [delivery, setDelivery] = useState<'email' | 'text'>('email')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const [confirmResend, setConfirmResend] = useState(false)

  const load = useCallback(async () => {
    if (!leadId) return
    try {
      const [prov, envs, defaults, tpl, lead] = await Promise.all([
        getEsignProviders(),
        getCaseEnvelopes(leadId),
        getSigningDefaults(leadId).catch(() => null),
        listCaseFirmTemplates(leadId).catch(() => [] as CaseFirmTemplate[]),
        getLeadDetails(leadId).catch(() => null),
      ])
      setProviders(prov)
      setEnvelopes(envs)
      setTemplates(tpl)
      const user = lead?.assessment?.user
      if (user) {
        setSignerName((v) => v || `${user.firstName || ''} ${user.lastName || ''}`.trim())
        setSignerEmail((v) => v || user.email || '')
      }
      if (defaults) {
        setFirmName((v) => v || defaults.firmName || '')
        setAttorneyName((v) => v || defaults.attorneyName || '')
        setCsName((v) => v || defaults.attorneyName || '')
        setCsEmail((v) => v || defaults.attorneyEmail || '')
        if (typeof defaults.contingencyPercent === 'number') setContingency(String(defaults.contingencyPercent))
      }
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [leadId])

  useEffect(() => {
    void load()
  }, [load])

  const available = useMemo(() => availableProviders(providers, docType), [providers, docType])
  const offeredTemplates = useMemo(() => selectableTemplates(templates, docType, source), [templates, docType, source])
  const firmMode = usesFirmTemplate(docType, source)
  const template = offeredTemplates.find((t) => t.id === templateId) || null
  const asType = sendsAsType(docType, source, template)
  const countersign = needsCountersign(asType)
  const outstanding = findOutstanding(envelopes, docType, source, template)

  useEffect(() => {
    if (!provider || !available.some((p) => p.id === provider)) setProvider(available[0]?.id ?? null)
  }, [available, provider])

  useEffect(() => {
    if (!offeredTemplates.some((t) => t.id === templateId)) setTemplateId(offeredTemplates[0]?.id ?? null)
  }, [offeredTemplates, templateId])

  useEffect(() => {
    setConfirmResend(false)
    setError(null)
  }, [docType, source, templateId])

  async function pickFile() {
    const res = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true, type: ['application/pdf'] })
    if (res.canceled || !res.assets?.[0]) return
    const a = res.assets[0]
    setFile({ uri: a.uri, name: a.name, mimeType: a.mimeType })
  }

  async function submit() {
    if (!leadId) return
    setError(null)
    setSent(null)
    const countersigner = countersign ? { name: csName.trim(), email: csEmail.trim() } : undefined
    const invalid = validateSend({
      docType,
      source,
      signerName,
      signerEmail,
      templateId,
      hasTemplates: offeredTemplates.length > 0,
      hasFile: Boolean(file),
      countersigner,
    })
    if (invalid) return setError(invalid)
    if (outstanding && !confirmResend) {
      setConfirmResend(true)
      return
    }
    setSubmitting(true)
    const signer = { signerName: signerName.trim(), signerEmail: signerEmail.trim(), provider: provider ?? undefined }
    try {
      let envelope: DocumentEnvelope
      if (firmMode && templateId) {
        envelope = await sendCaseFirmTemplate(leadId, templateId, {
          ...signer,
          title: template?.name,
          documentType: asType as EsignDocType,
          countersigner,
        })
      } else if (docType === 'retainer') {
        envelope = await createRetainerAgreement(leadId, {
          ...signer,
          firmName: firmName.trim() || undefined,
          attorneyName: attorneyName.trim() || undefined,
          contingencyPercent: parseContingency(contingency),
          costsResponsibility: costs.trim() || undefined,
          scope: scope.trim() || undefined,
          countersigner,
        })
      } else if (docType === 'hipaa_authorization') {
        envelope = await createHipaaAuthorization(leadId, {
          ...signer,
          clientDob: clientDob.trim() || undefined,
          recordsCustodian: recordsCustodian.trim() || undefined,
          recordsDateRange: recordsDateRange.trim() || undefined,
        })
      } else if (docType === 'police_report_authorization') {
        envelope = await createPoliceReportAuthorization(leadId, {
          ...signer,
          clientDob: clientDob.trim() || undefined,
          firmName: firmName.trim() || undefined,
          attorneyName: attorneyName.trim() || undefined,
          agencyName: agencyName.trim() || undefined,
          reportNumber: reportNumber.trim() || undefined,
          incidentDate: incidentDate.trim() || undefined,
          incidentVenue: incidentVenue.trim() || undefined,
        })
      } else {
        envelope = await uploadFeeAgreement(leadId, file as PickedFile, { ...signer, title: fileTitle.trim() || undefined, countersigner })
        setFile(null)
        setFileTitle('')
      }
      const shortTitle = envelope.title.split(' — ')[0]
      let summary = `Sent "${shortTitle}" to ${envelope.signerEmail} for signature.`
      if (delivery === 'text') {
        try {
          const { deliveredTo } = await textEnvelope(leadId, envelope.id)
          summary = `Sent "${shortTitle}" for signature and texted the link to ${deliveredTo}.`
        } catch (err) {
          summary = `Sent "${shortTitle}" for signature by email, but the text failed: ${getApiErrorMessage(err)}`
        }
      }
      setEnvelopes((prev) => [envelope, ...prev])
      setConfirmResend(false)
      setSent(summary)
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      } catch {}
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  if (!leadId) {
    return <ScreenState icon="document-outline" title="No case selected" message="Open a case to send a document for signature." actionLabel="Back" onAction={() => router.back()} />
  }
  if (loading) return <ScreenState title="Loading signature tools" message="Checking providers and templates for this case." loading />

  const noProvider = available.length === 0

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Send for signature</Text>
        <Text style={styles.subtitle}>The client gets a link to sign. Sent requests show under Documents → E-signatures.</Text>

        {error ? <InlineErrorBanner message={error} actionLabel="Dismiss" onAction={() => setError(null)} /> : null}
        {sent ? (
          <View style={styles.successBanner}>
            <Ionicons name="checkmark-circle-outline" size={20} color={colors.success} />
            <Text style={styles.successText}>{sent}</Text>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.label}>Document type</Text>
          <Choice options={SEND_DOC_TYPES} value={docType} onChange={setDocType} />

          <Text style={[styles.label, styles.fieldGap]}>Signature tool</Text>
          {noProvider ? (
            <Text style={styles.warn}>
              {docType === 'hipaa_authorization' || docType === 'police_report_authorization'
                ? 'No HIPAA-capable signature tool is set up. A firm admin can connect one in Integrations.'
                : 'No signature tool is set up. A firm admin can connect one in Integrations.'}
            </Text>
          ) : (
            <Choice options={available.map((p) => ({ id: p.id, label: p.label }))} value={provider ?? ''} onChange={setProvider} />
          )}
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Client</Text>
          <Field label="Client name" value={signerName} onChange={setSignerName} placeholder="Signer (the client)" />
          <Field label="Client email" value={signerEmail} onChange={setSignerEmail} placeholder="client@example.com" keyboardType="email-address" />
        </View>

        <View style={styles.card}>
          {docType === 'retainer' ||
          docType === 'hipaa_authorization' ||
          docType === 'police_report_authorization' ? (
            <>
              <Text style={styles.label}>
                {docType === 'retainer'
                  ? 'Retainer source'
                  : docType === 'police_report_authorization'
                    ? 'Police authorization source'
                    : 'HIPAA authorization source'}
              </Text>
              <Choice
                options={[
                  { id: 'platform', label: 'ClearCaseIQ template' },
                  { id: 'firm', label: 'Firm template library' },
                ]}
                value={source}
                onChange={(v) => setSource(v as RetainerSource)}
              />
            </>
          ) : null}

          {firmMode ? (
            <>
              <Text style={[styles.label, styles.fieldGap]}>Firm template</Text>
              {offeredTemplates.length ? (
                <Choice
                  options={offeredTemplates.map((t) => ({ id: t.id, label: t.category ? `${t.name} · ${t.category}` : t.name }))}
                  value={templateId ?? ''}
                  onChange={setTemplateId}
                />
              ) : (
                <Text style={styles.warn}>No matching templates in your firm library yet. Add one under Firm Dashboard → Templates.</Text>
              )}
              {template?.isPdf && !template.signatureFieldCount ? (
                <Text style={styles.helper}>No signature fields are placed on this template, so signers get a separate signature page after the document.</Text>
              ) : null}
            </>
          ) : null}

          {docType === 'hipaa_authorization' && source === 'platform' ? (
            <>
              <Field label="Records custodian / provider" value={recordsCustodian} onChange={setRecordsCustodian} placeholder="e.g. St. Mary's Hospital" />
              <Field label="Records date range" value={recordsDateRange} onChange={setRecordsDateRange} placeholder="All dates relevant to the claim" />
            </>
          ) : null}

          {docType === 'retainer' && source === 'platform' ? (
            <>
              <Field label="Firm name" value={firmName} onChange={setFirmName} placeholder="Your firm" />
              <Field label="Responsible attorney" value={attorneyName} onChange={setAttorneyName} placeholder="Attorney of record" />
              <Field label="Contingency fee (%)" value={contingency} onChange={setContingency} placeholder="33.33" keyboardType="decimal-pad" />
              <Field label="Costs & expenses" value={costs} onChange={setCosts} placeholder="Advanced by the firm, reimbursed from recovery" />
              <Field label="Scope of representation" value={scope} onChange={setScope} placeholder="e.g. Personal injury claim arising from the 6/1 collision" />
            </>
          ) : null}

          {docType === 'police_report_authorization' && source === 'platform' ? (
            <>
              <Text style={styles.helper}>
                Client permission for counsel to obtain a California police, traffic collision or incident report. The agency may still need its own form.
              </Text>
              <Field label="Firm name" value={firmName} onChange={setFirmName} placeholder="Your firm" />
              <Field label="Attorney of record" value={attorneyName} onChange={setAttorneyName} placeholder="Attorney name" />
              <Field label="Agency (CHP / PD / sheriff)" value={agencyName} onChange={setAgencyName} placeholder="e.g. CHP – Golden Gate Division" />
              <Field label="Report / DR number" value={reportNumber} onChange={setReportNumber} placeholder="If known" />
              <Field label="Incident date" value={incidentDate} onChange={setIncidentDate} placeholder="e.g. 2026-03-15" />
              <Field label="Venue (city / county)" value={incidentVenue} onChange={setIncidentVenue} placeholder="e.g. Los Angeles County" />
              <Field label="Client date of birth" value={clientDob} onChange={setClientDob} placeholder="Optional" />
            </>
          ) : null}

          {docType === 'fee_agreement' ? (
            <>
              <Text style={styles.label}>Fee-agreement PDF</Text>
              <TouchableOpacity style={styles.fileButton} onPress={() => void pickFile()} activeOpacity={0.85}>
                <Ionicons name="attach-outline" size={18} color={colors.primary} />
                <Text style={styles.fileText} numberOfLines={1}>{file ? file.name : 'Choose a PDF'}</Text>
              </TouchableOpacity>
              {file ? <Field label="Title (optional)" value={fileTitle} onChange={setFileTitle} placeholder={`Fee agreement — ${signerName || 'client'}`} /> : null}
              <Text style={styles.helper}>Upload your firm's own agreement PDF (max 25MB) to send it for signature.</Text>
            </>
          ) : null}
        </View>

        {countersign ? (
          <View style={styles.card}>
            <Text style={styles.label}>Attorney countersignature (required)</Text>
            <Text style={styles.helper}>
              After the client signs, this attorney gets the signing email. The agreement counts as signed only once both have signed.
            </Text>
            <Field label="Countersigning attorney" value={csName} onChange={setCsName} placeholder="Attorney name" />
            <Field label="Attorney email" value={csEmail} onChange={setCsEmail} placeholder="attorney@firm.com" keyboardType="email-address" />
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.label}>Send to the client by</Text>
          <View style={styles.segment}>
            {(['email', 'text'] as const).map((d) => (
              <TouchableOpacity
                key={d}
                style={[styles.segmentButton, delivery === d && styles.segmentButtonOn]}
                onPress={() => setDelivery(d)}
                accessibilityRole="radio"
                accessibilityState={{ selected: delivery === d }}
              >
                <Text style={[styles.segmentText, delivery === d && styles.segmentTextOn]}>{d === 'email' ? 'Email' : 'Text'}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.helper}>
            {delivery === 'email'
              ? 'The signing service emails the client a link to sign.'
              : 'We text the client a no-login link to sign. The signing service also sends its usual email.'}
          </Text>
        </View>

        {confirmResend && outstanding ? (
          <Text style={styles.warn}>
            This document is already awaiting signature
            {outstanding.createdAt ? ` (sent ${new Date(outstanding.createdAt).toLocaleDateString()})` : ''}. Tap “Send anyway” to send another,
            or remind the client from the E-signatures card.
          </Text>
        ) : null}

        <TouchableOpacity
          style={[styles.primaryButton, confirmResend && styles.primaryButtonWarn, (submitting || noProvider) && styles.primaryButtonDisabled]}
          onPress={() => void submit()}
          disabled={submitting || noProvider}
          accessibilityRole="button"
        >
          {submitting ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.primaryButtonText}>{confirmResend ? 'Send anyway' : sent ? 'Send another' : 'Send for signature'}</Text>
          )}
        </TouchableOpacity>
        {sent ? (
          <TouchableOpacity
            style={styles.secondaryButton}
            onPress={() => router.replace({ pathname: '/(app)/lead/[id]', params: { id: leadId, tab: 'documents' } })}
            activeOpacity={0.85}
          >
            <Text style={styles.secondaryButtonText}>Back to case documents</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  subtitle: { marginTop: 6, marginBottom: space.lg, fontSize: 15, lineHeight: 22, color: colors.textSecondary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    marginBottom: space.lg,
    ...shadows.card,
  },
  label: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  fieldGap: { marginTop: space.lg },
  input: {
    marginTop: space.sm,
    minHeight: 48,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.surface,
  },
  helper: { marginTop: space.sm, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  warn: { marginTop: space.sm, marginBottom: space.md, fontSize: 13, lineHeight: 19, color: colors.warning, fontWeight: '600' },
  choiceList: { marginTop: space.sm, gap: space.sm },
  choice: {
    minHeight: 46,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  choiceOn: { borderColor: colors.primary + '55', backgroundColor: colors.primary + '10' },
  choiceText: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  choiceTextOn: { color: colors.primaryDark, fontWeight: '800' },
  fileButton: {
    marginTop: space.sm,
    minHeight: 48,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.primary + '77',
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  fileText: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.primaryDark },
  segment: {
    marginTop: space.sm,
    flexDirection: 'row',
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    padding: 4,
    gap: 4,
  },
  segmentButton: { flex: 1, minHeight: 44, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center' },
  segmentButtonOn: { backgroundColor: colors.primary },
  segmentText: { fontSize: 14, fontWeight: '800', color: colors.textSecondary },
  segmentTextOn: { color: '#fff' },
  successBanner: {
    marginBottom: space.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.success + '55',
    backgroundColor: colors.successMuted,
    padding: space.md,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
  },
  successText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: '700' },
  primaryButton: { minHeight: 54, borderRadius: radii.lg, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  primaryButtonWarn: { backgroundColor: colors.warning },
  primaryButtonDisabled: { opacity: 0.55 },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  secondaryButton: {
    marginTop: space.md,
    minHeight: 50,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: { color: colors.text, fontSize: 15, fontWeight: '800' },
})

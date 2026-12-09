-- ClearCaseIQ Sign (Workstream A): additive signature_* tables.
-- DocumentEnvelope remains the Dropbox/Documenso compatibility projection.
-- HIPAA authorization workflows are not migrated in this milestone.

CREATE TABLE IF NOT EXISTS "signature_templates" (
  "id" TEXT PRIMARY KEY,
  "lawFirmId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'other',
  "description" TEXT,
  "documentType" TEXT,
  "language" TEXT NOT NULL DEFAULT 'en',
  "status" TEXT NOT NULL DEFAULT 'draft',
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdById" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_templates_lawFirmId_fkey"
    FOREIGN KEY ("lawFirmId") REFERENCES "law_firms"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_templates_lawFirmId_status_idx"
  ON "signature_templates"("lawFirmId", "status");
CREATE INDEX IF NOT EXISTS "signature_templates_lawFirmId_category_idx"
  ON "signature_templates"("lawFirmId", "category");

CREATE TABLE IF NOT EXISTS "signature_template_versions" (
  "id" TEXT PRIMARY KEY,
  "templateId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "publishedAt" TIMESTAMPTZ,
  "publishedById" TEXT,
  "sha256" VARCHAR(64),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_template_versions_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "signature_templates"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "signature_template_versions_templateId_version_key"
  ON "signature_template_versions"("templateId", "version");
CREATE INDEX IF NOT EXISTS "signature_template_versions_templateId_status_idx"
  ON "signature_template_versions"("templateId", "status");

CREATE TABLE IF NOT EXISTS "signature_template_documents" (
  "id" TEXT PRIMARY KEY,
  "versionId" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'original',
  "fileName" TEXT NOT NULL,
  "filePath" TEXT NOT NULL,
  "fileMime" TEXT NOT NULL DEFAULT 'application/pdf',
  "fileSize" INTEGER NOT NULL,
  "pageCount" INTEGER,
  "sha256" VARCHAR(64) NOT NULL,
  "validationStatus" TEXT NOT NULL DEFAULT 'pending_validation',
  "validationNotes" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_template_documents_versionId_fkey"
    FOREIGN KEY ("versionId") REFERENCES "signature_template_versions"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_template_documents_versionId_kind_idx"
  ON "signature_template_documents"("versionId", "kind");

CREATE TABLE IF NOT EXISTS "signature_template_fields" (
  "id" TEXT PRIMARY KEY,
  "versionId" TEXT NOT NULL,
  "fieldKey" TEXT NOT NULL,
  "fieldType" TEXT NOT NULL,
  "page" INTEGER NOT NULL,
  "x" DOUBLE PRECISION NOT NULL,
  "y" DOUBLE PRECISION NOT NULL,
  "width" DOUBLE PRECISION NOT NULL,
  "height" DOUBLE PRECISION NOT NULL,
  "recipientRole" TEXT NOT NULL DEFAULT 'plaintiff',
  "required" BOOLEAN NOT NULL DEFAULT true,
  "readOnly" BOOLEAN NOT NULL DEFAULT false,
  "label" TEXT,
  "configJson" TEXT,
  "dataMappingKey" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "signature_template_fields_versionId_fkey"
    FOREIGN KEY ("versionId") REFERENCES "signature_template_versions"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_template_fields_versionId_idx"
  ON "signature_template_fields"("versionId");

CREATE TABLE IF NOT EXISTS "signature_envelopes" (
  "id" TEXT PRIMARY KEY,
  "lawFirmId" TEXT NOT NULL,
  "leadId" TEXT,
  "assessmentId" TEXT,
  "attorneyId" TEXT,
  "templateId" TEXT,
  "templateVersionId" TEXT,
  "provider" TEXT NOT NULL DEFAULT 'clearcaseiq_sign',
  "documentEnvelopeId" TEXT,
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "signingOrder" TEXT NOT NULL DEFAULT 'sequential',
  "expiresAt" TIMESTAMPTZ,
  "reminderIntervalHours" INTEGER,
  "sentAt" TIMESTAMPTZ,
  "completedAt" TIMESTAMPTZ,
  "declinedAt" TIMESTAMPTZ,
  "voidedAt" TIMESTAMPTZ,
  "voidReason" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_envelopes_lawFirmId_fkey"
    FOREIGN KEY ("lawFirmId") REFERENCES "law_firms"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "signature_envelopes_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "signature_templates"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "signature_envelopes_templateVersionId_fkey"
    FOREIGN KEY ("templateVersionId") REFERENCES "signature_template_versions"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "signature_envelopes_documentEnvelopeId_key"
  ON "signature_envelopes"("documentEnvelopeId");
CREATE INDEX IF NOT EXISTS "signature_envelopes_lawFirmId_status_idx"
  ON "signature_envelopes"("lawFirmId", "status");
CREATE INDEX IF NOT EXISTS "signature_envelopes_leadId_idx"
  ON "signature_envelopes"("leadId");
CREATE INDEX IF NOT EXISTS "signature_envelopes_assessmentId_idx"
  ON "signature_envelopes"("assessmentId");
CREATE INDEX IF NOT EXISTS "signature_envelopes_attorneyId_status_idx"
  ON "signature_envelopes"("attorneyId", "status");
CREATE INDEX IF NOT EXISTS "signature_envelopes_status_updatedAt_idx"
  ON "signature_envelopes"("status", "updatedAt");

CREATE TABLE IF NOT EXISTS "signature_documents" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "filePath" TEXT NOT NULL,
  "fileMime" TEXT NOT NULL DEFAULT 'application/pdf',
  "fileSize" INTEGER,
  "sha256" VARCHAR(64) NOT NULL,
  "pageCount" INTEGER,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_documents_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_documents_envelopeId_kind_idx"
  ON "signature_documents"("envelopeId", "kind");

CREATE TABLE IF NOT EXISTS "signature_recipients" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "phone" TEXT,
  "routingOrder" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "userId" TEXT,
  "notifiedAt" TIMESTAMPTZ,
  "viewedAt" TIMESTAMPTZ,
  "consentedAt" TIMESTAMPTZ,
  "signedAt" TIMESTAMPTZ,
  "declinedAt" TIMESTAMPTZ,
  "declineReason" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_recipients_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_recipients_envelopeId_routingOrder_idx"
  ON "signature_recipients"("envelopeId", "routingOrder");
CREATE INDEX IF NOT EXISTS "signature_recipients_envelopeId_status_idx"
  ON "signature_recipients"("envelopeId", "status");
CREATE INDEX IF NOT EXISTS "signature_recipients_email_idx"
  ON "signature_recipients"("email");

CREATE TABLE IF NOT EXISTS "signature_fields" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "recipientId" TEXT,
  "fieldKey" TEXT NOT NULL,
  "fieldType" TEXT NOT NULL,
  "page" INTEGER NOT NULL,
  "x" DOUBLE PRECISION NOT NULL,
  "y" DOUBLE PRECISION NOT NULL,
  "width" DOUBLE PRECISION NOT NULL,
  "height" DOUBLE PRECISION NOT NULL,
  "required" BOOLEAN NOT NULL DEFAULT true,
  "readOnly" BOOLEAN NOT NULL DEFAULT false,
  "label" TEXT,
  "configJson" TEXT,
  "dataMappingKey" TEXT,
  "frozenValue" TEXT,
  "frozenSource" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "signature_fields_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "signature_fields_recipientId_fkey"
    FOREIGN KEY ("recipientId") REFERENCES "signature_recipients"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_fields_envelopeId_idx"
  ON "signature_fields"("envelopeId");
CREATE INDEX IF NOT EXISTS "signature_fields_recipientId_idx"
  ON "signature_fields"("recipientId");

CREATE TABLE IF NOT EXISTS "signature_field_values" (
  "id" TEXT PRIMARY KEY,
  "fieldId" TEXT NOT NULL,
  "recipientId" TEXT,
  "valueType" TEXT NOT NULL DEFAULT 'text',
  "valueText" TEXT,
  "valuePath" TEXT,
  "submittedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_field_values_fieldId_fkey"
    FOREIGN KEY ("fieldId") REFERENCES "signature_fields"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "signature_field_values_recipientId_fkey"
    FOREIGN KEY ("recipientId") REFERENCES "signature_recipients"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_field_values_fieldId_idx"
  ON "signature_field_values"("fieldId");
CREATE INDEX IF NOT EXISTS "signature_field_values_recipientId_idx"
  ON "signature_field_values"("recipientId");

CREATE TABLE IF NOT EXISTS "signature_sessions" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "recipientId" TEXT NOT NULL,
  "tokenHash" VARCHAR(64) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "exchangedAt" TIMESTAMPTZ,
  "completedAt" TIMESTAMPTZ,
  "revokedAt" TIMESTAMPTZ,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_sessions_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "signature_sessions_recipientId_fkey"
    FOREIGN KEY ("recipientId") REFERENCES "signature_recipients"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "signature_sessions_tokenHash_key"
  ON "signature_sessions"("tokenHash");
CREATE INDEX IF NOT EXISTS "signature_sessions_envelopeId_recipientId_idx"
  ON "signature_sessions"("envelopeId", "recipientId");
CREATE INDEX IF NOT EXISTS "signature_sessions_status_expiresAt_idx"
  ON "signature_sessions"("status", "expiresAt");

CREATE TABLE IF NOT EXISTS "signature_consents" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "recipientId" TEXT NOT NULL,
  "consentVersion" TEXT NOT NULL,
  "consentTextHash" VARCHAR(64) NOT NULL,
  "acceptedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "authMethod" TEXT,
  "sessionEvidence" TEXT,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  CONSTRAINT "signature_consents_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "signature_consents_recipientId_fkey"
    FOREIGN KEY ("recipientId") REFERENCES "signature_recipients"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_consents_envelopeId_recipientId_idx"
  ON "signature_consents"("envelopeId", "recipientId");

CREATE TABLE IF NOT EXISTS "signature_verifications" (
  "id" TEXT PRIMARY KEY,
  "recipientId" TEXT NOT NULL,
  "sessionId" TEXT,
  "method" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'passed',
  "evidenceJson" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_verifications_recipientId_fkey"
    FOREIGN KEY ("recipientId") REFERENCES "signature_recipients"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "signature_verifications_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "signature_sessions"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_verifications_recipientId_idx"
  ON "signature_verifications"("recipientId");
CREATE INDEX IF NOT EXISTS "signature_verifications_sessionId_idx"
  ON "signature_verifications"("sessionId");

CREATE TABLE IF NOT EXISTS "signature_events" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT,
  "lawFirmId" TEXT,
  "eventType" TEXT NOT NULL,
  "actorType" TEXT,
  "actorId" TEXT,
  "recipientId" TEXT,
  "correlationId" TEXT,
  "documentVersion" TEXT,
  "documentHash" VARCHAR(64),
  "previousEventHash" VARCHAR(64),
  "eventHash" VARCHAR(64) NOT NULL,
  "metadataJson" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_events_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_events_envelopeId_createdAt_idx"
  ON "signature_events"("envelopeId", "createdAt");
CREATE INDEX IF NOT EXISTS "signature_events_lawFirmId_createdAt_idx"
  ON "signature_events"("lawFirmId", "createdAt");
CREATE INDEX IF NOT EXISTS "signature_events_eventType_createdAt_idx"
  ON "signature_events"("eventType", "createdAt");

CREATE TABLE IF NOT EXISTS "signature_certificates" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "filePath" TEXT NOT NULL,
  "sha256" VARCHAR(64) NOT NULL,
  "sealJson" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_certificates_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "signature_certificates_envelopeId_idx"
  ON "signature_certificates"("envelopeId");

CREATE TABLE IF NOT EXISTS "signature_notifications" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "recipientId" TEXT,
  "channel" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "dedupeKey" TEXT,
  "providerRef" TEXT,
  "error" TEXT,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMPTZ,
  "sentAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_notifications_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "signature_notifications_dedupeKey_key"
  ON "signature_notifications"("dedupeKey");
CREATE INDEX IF NOT EXISTS "signature_notifications_envelopeId_kind_idx"
  ON "signature_notifications"("envelopeId", "kind");
CREATE INDEX IF NOT EXISTS "signature_notifications_status_nextAttemptAt_idx"
  ON "signature_notifications"("status", "nextAttemptAt");

CREATE TABLE IF NOT EXISTS "signature_webhook_deliveries" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT,
  "provider" TEXT NOT NULL DEFAULT 'clearcaseiq_sign',
  "eventType" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "payloadHash" VARCHAR(64) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'received',
  "processedAt" TIMESTAMPTZ,
  "error" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_webhook_deliveries_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "signature_webhook_deliveries_idempotencyKey_key"
  ON "signature_webhook_deliveries"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "signature_webhook_deliveries_envelopeId_idx"
  ON "signature_webhook_deliveries"("envelopeId");

CREATE TABLE IF NOT EXISTS "signature_finalization_jobs" (
  "id" TEXT PRIMARY KEY,
  "envelopeId" TEXT NOT NULL,
  "jobKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "payloadJson" TEXT,
  "availableAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "startedAt" TIMESTAMPTZ,
  "completedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "signature_finalization_jobs_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "signature_finalization_jobs_jobKey_key"
  ON "signature_finalization_jobs"("jobKey");
CREATE INDEX IF NOT EXISTS "signature_finalization_jobs_status_availableAt_idx"
  ON "signature_finalization_jobs"("status", "availableAt");
CREATE INDEX IF NOT EXISTS "signature_finalization_jobs_envelopeId_idx"
  ON "signature_finalization_jobs"("envelopeId");

CREATE TABLE IF NOT EXISTS "retainer_agreements" (
  "id" TEXT PRIMARY KEY,
  "lawFirmId" TEXT NOT NULL,
  "envelopeId" TEXT NOT NULL,
  "leadId" TEXT,
  "assessmentId" TEXT,
  "attorneyId" TEXT,
  "retainerStatus" TEXT NOT NULL DEFAULT 'DRAFT',
  "contingencyFeePercent" DOUBLE PRECISION,
  "litigationFeePercent" DOUBLE PRECISION,
  "scopeOfRepresentation" TEXT,
  "engagementConfirmedAt" TIMESTAMPTZ,
  "engagementConfirmedById" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "retainer_agreements_lawFirmId_fkey"
    FOREIGN KEY ("lawFirmId") REFERENCES "law_firms"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "retainer_agreements_envelopeId_fkey"
    FOREIGN KEY ("envelopeId") REFERENCES "signature_envelopes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "retainer_agreements_envelopeId_key"
  ON "retainer_agreements"("envelopeId");
CREATE INDEX IF NOT EXISTS "retainer_agreements_lawFirmId_retainerStatus_idx"
  ON "retainer_agreements"("lawFirmId", "retainerStatus");
CREATE INDEX IF NOT EXISTS "retainer_agreements_leadId_idx"
  ON "retainer_agreements"("leadId");
CREATE INDEX IF NOT EXISTS "retainer_agreements_assessmentId_idx"
  ON "retainer_agreements"("assessmentId");

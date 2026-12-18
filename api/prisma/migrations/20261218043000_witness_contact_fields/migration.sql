-- Contact details for witnesses (witness_statement liability evidence items).
ALTER TABLE "liability_evidence_items" ADD COLUMN "witnessPhone" TEXT;
ALTER TABLE "liability_evidence_items" ADD COLUMN "witnessEmail" TEXT;
ALTER TABLE "liability_evidence_items" ADD COLUMN "witnessAddress" TEXT;

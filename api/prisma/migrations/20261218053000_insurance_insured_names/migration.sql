-- Named insured (policyholder) and insured driver on each policy, separate from the case's defendants.
ALTER TABLE "insurance_details" ADD COLUMN "insuredName" TEXT;
ALTER TABLE "insurance_details" ADD COLUMN "insuredDriverName" TEXT;

import { INVITATION_DAYS } from "@mediaapp/shared";

/**
 * How many days the record of an email is kept (#202). The install chooses,
 * in `EMAIL_RECORD_RETENTION_DAYS`. At the lowest, a record lasts as long as
 * the invitation it may belong to. The policies of `core.email_deliveries`
 * hold the lowest too, so changing it needs a migration.
 */
export const EMAIL_RECORD_RETENTION = {
  default: 90,
  min: INVITATION_DAYS,
  max: 3_650,
} as const;

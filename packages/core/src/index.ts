export { normalizeEmailAddress } from "./email.js";
export { listDate } from "./dates.js";
export { healthReport, type CheckResult, type HealthReport, type ServiceName } from "./health.js";
export { rewriteMailImages, type ImageRewrite } from "./mail-html.js";
export {
  AUTOMATED_LOCAL_PARTS,
  CONTACT_HALF_LIFE_DAYS,
  CONTACT_MIN_DECAY,
  compareContacts,
  contactKey,
  isAutomatedAddress,
  rankContact,
  type ContactRank,
  type ContactStats,
} from "./contacts.js";
export {
  MCP_PATH,
  OAUTH_DEFAULT_SCOPES,
  OAUTH_PATH,
  OAUTH_SCOPES,
  OAUTH_OPT_IN_SCOPES,
  PROTECTED_RESOURCE_PATH,
  authorizationServerMetadata,
  isLoopbackHost,
  isOauthScope,
  mcpChallenge,
  originFromHost,
  protectedResourceMetadata,
  type OauthScope,
} from "./oauth.js";
export {
  DEFAULT_NUDGE_DAYS,
  NUDGE_DAY_OPTIONS,
  NUDGE_MAX_RECIPIENTS,
  isNudgeDays,
  nudgeAgeDays,
  nudgeSkipReason,
  type NudgeCandidate,
  type NudgeDays,
  type NudgeSkipReason,
} from "./nudges.js";

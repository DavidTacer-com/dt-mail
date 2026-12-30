export { normalizeEmailAddress } from "./email.js";
export { DATE_GROUPS, dateGroup, listDate, type DateGroup } from "./dates.js";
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
export { IcsError, ICS_LIMITS, parseIcs, parseContentLine, unescapeText, escapeText, foldLine, serializeIcs, type IcsComponent, type IcsProperty } from "./ical.js";
export { readTime, readRecurrence, parseDuration, ianaZone, isoLocal, type IcsTime, type LocalTime, type Recurrence, type Weekday } from "./ical-time.js";
export {
  buildReply,
  calendarAddress,
  readInvitation,
  INVITATION_METHODS,
  MAX_ATTENDEES,
  PARTSTATS,
  REPLY_PARTSTATS,
  type Attendee,
  type CalendarAddress,
  type Invitation,
  type InvitationMethod,
  type Partstat,
  type ReplyPartstat,
} from "./invitation.js";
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
export { cleanFolderName, FOLDER_NAME_MAX, FOLDER_PATH_MAX, folderDisplayName, folderNameIssue, folderNameKey, type FolderNameIssue } from "./folder-name.js";
export { decodeMutf7, encodeMutf7, looksMutf7 } from "./mutf7.js";
export {
  AUTO_REPLY_BODY_MAX,
  AUTO_REPLY_DAILY_MAX,
  AUTO_REPLY_HEADERS,
  AUTO_REPLY_INTERVAL_DAYS,
  AUTO_REPLY_MAX_AGE_DAYS,
  AUTO_REPLY_SUBJECT_MAX,
  autoReplySkipReason,
  autoReplySubject,
  autoReplySuppressedByHeaders,
  autoReplyWindowOpen,
  type AutoReplySkipReason,
} from "./auto-reply.js";

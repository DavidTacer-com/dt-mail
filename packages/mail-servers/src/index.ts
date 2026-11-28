export { domainOfAddress, normalizeAddress, normalizeHost } from "./domain.js";
export { checkPublicHost, isPublicAddress, mappedIpv4, MANUAL_PORTS, systemHostLookup, type HostCheck, type HostLookup } from "./address-guard.js";
export { getServerProfile, pinProfile, profilesMatching, ServerNotAllowedError, type Endpoint, type PinOptions, type ServerProfile } from "./profiles.js";
export { orderedMxHosts, resolveServerProfile, systemMxLookup, type MxLookup, type MxRecord, type Resolution } from "./resolve.js";
export { probeImap, probeServerProfile, probeSmtp, type ProbeFailure, type ProbeOptions, type ProbeResult } from "./probe.js";
export { smtpLogin, type SmtpLogin, type SmtpLoginResult } from "./smtp-login.js";

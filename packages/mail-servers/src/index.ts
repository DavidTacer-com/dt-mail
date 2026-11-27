export { domainOfAddress, normalizeAddress, normalizeHost } from "./domain.js";
export { getServerProfile, profilesMatching, type Endpoint, type ServerProfile } from "./profiles.js";
export { orderedMxHosts, resolveServerProfile, systemMxLookup, type MxLookup, type MxRecord, type Resolution } from "./resolve.js";
export { probeImap, probeServerProfile, probeSmtp, type ProbeFailure, type ProbeOptions, type ProbeResult } from "./probe.js";

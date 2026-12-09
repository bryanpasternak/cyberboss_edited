const SEASON_INDEX = new Map([
  ["spring", 0],
  ["summer", 1],
  ["fall", 2],
  ["winter", 3],
]);

function buildStardewMarriageSurpriseContext({
  snapshot = {},
  events = [],
  relationship = {},
  anniversaryDay = null,
  reason = "ambient",
} = {}) {
  const target = snapshot?.target || {};
  const player = target?.player || {};
  const time = target?.time || {};
  const observedRelationship = target?.playerRelationship || {};
  const relationshipSource = Object.prototype.hasOwnProperty.call(relationship, "married")
    ? relationship
    : { married: observedRelationship.marriedToPlayer };
  const recentEvents = Array.isArray(events) ? events.filter(Boolean) : [];
  const latestEvent = recentEvents[recentEvents.length - 1] || null;
  const season = normalizeLowerText(time.season);
  const year = optionalPositiveInteger(time.year);
  const dayOfMonth = optionalPositiveInteger(time.dayOfMonth);
  const totalDays = optionalNonNegativeInteger(time.totalDays)
    ?? deriveTotalDays({ year, season, dayOfMonth });
  const eventType = normalizeLowerText(latestEvent?.type || reason);
  const eventSequence = optionalNonNegativeInteger(latestEvent?.seq);
  const occurrenceKey = eventSequence !== null
    ? `${normalizeText(player.id) || "player"}:${eventType || "ambient"}:${eventSequence}`
    : [year ?? "?", season || "?", dayOfMonth ?? "?", normalizeText(time.timeOfDay) || "?", eventType || "ambient"].join(":");
  const companions = Array.isArray(snapshot?.companions) ? snapshot.companions : [];
  const companionOnline = Object.prototype.hasOwnProperty.call(snapshot, "companions")
    ? companions.length > 0
    : null;

  return {
    year,
    season,
    dayOfMonth,
    totalDays,
    weather: normalizeLowerText(time.weather),
    location: normalizeText(player.location),
    eventType,
    anniversaryDay: optionalPositiveInteger(anniversaryDay),
    married: optionalBoolean(relationshipSource.married),
    companionOnline,
    occurrenceKey,
  };
}

function deriveTotalDays({ year, season, dayOfMonth } = {}) {
  const normalizedYear = optionalPositiveInteger(year);
  const normalizedSeason = normalizeLowerText(season);
  const normalizedDay = optionalPositiveInteger(dayOfMonth);
  const seasonIndex = SEASON_INDEX.get(normalizedSeason);
  if (normalizedYear === null || seasonIndex === undefined || normalizedDay === null || normalizedDay > 28) {
    return null;
  }
  return (normalizedYear - 1) * 112 + seasonIndex * 28 + (normalizedDay - 1);
}

function optionalBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

function optionalPositiveInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function optionalNonNegativeInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeText(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function normalizeLowerText(value) {
  return normalizeText(value).toLowerCase();
}

module.exports = {
  SEASON_INDEX,
  buildStardewMarriageSurpriseContext,
  deriveTotalDays,
};

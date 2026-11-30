export function formatIso(date) {
  const tz = "America/New_York";
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  });
  const parts = {};
  for (const part of dtf.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  let hour = parts.hour;
  if (hour === "24") hour = "00";
  let offset = String(parts.timeZoneName || "").replace(/^GMT/, "");
  if (!offset || offset === "Z") offset = "+00:00";
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}:${parts.second}${offset}`;
}

export function nowIso() {
  return formatIso(new Date());
}

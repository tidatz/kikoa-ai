export const rooms = {
  garden: { name: "Garden Room", rate: 190000 },
  ocean: { name: "Ocean Suite", rate: 285000 }
};
const day = 86_400_000;
const date = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(value+"T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === value ? ms : NaN;
};
export function trialDates(now = new Date()) {
  const start = date(now.toISOString().slice(0,10));
  const plus = n => new Date(start+n*day).toISOString().slice(0,10);
  return {today:plus(0),arrival:plus(2),departure:plus(4)};
}
export function quoteTrial({room,arrival,departure}, claims, today) {
  const chosen = Object.hasOwn(rooms,room) ? rooms[room] : null;
  const from=date(arrival), to=date(departure);
  if (!chosen || !Number.isFinite(from) || !Number.isFinite(to) || from<date(today) || to<=from || to-from>30*day) return {ok:false,reason:"dates"};
  if (claims.some(r => r.room===room && r.status==="approved" && arrival<r.departure && departure>r.arrival)) return {ok:false,reason:"unavailable"};
  const nights=(to-from)/day;
  return {ok:true,nights,total:nights*chosen.rate};
}

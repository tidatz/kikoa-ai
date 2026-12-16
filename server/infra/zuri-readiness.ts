/** Fixed, metadata-only query. Never reads booking records, runs a booking RPC or modifies Supabase. */
export const ZURI_SCHEMA_CHECK = `
with tables as (
  select to_regclass('public.zuri_booking_requests') as bookings,
         to_regclass('public.zuri_decisions') as decisions,
         to_regclass('public.kikoa_staff') as staff
), functions as (
  select to_regprocedure('public.zuri_request_booking(uuid,date,date,integer,text,text)') as request,
         to_regprocedure('public.zuri_desk(integer)') as desk,
         to_regprocedure('public.zuri_decide(uuid,text,text)') as decide
)
select
  coalesce(has_function_privilege('anon', request, 'EXECUTE'), false) as "guestRequest",
  coalesce(has_function_privilege('authenticated', desk, 'EXECUTE')
    and has_function_privilege('authenticated', decide, 'EXECUTE')
    and not has_function_privilege('anon', desk, 'EXECUTE')
    and not has_function_privilege('anon', decide, 'EXECUTE'), false) as "staffDesk",
  ((select count(*) from pg_catalog.pg_class where oid in (bookings, decisions, staff) and relrowsecurity) = 3
    and not coalesce(has_any_column_privilege('anon', bookings, 'SELECT'), true)
    and not coalesce(has_any_column_privilege('authenticated', bookings, 'SELECT'), true)
    and not coalesce(has_any_column_privilege('anon', decisions, 'SELECT'), true)
    and not coalesce(has_any_column_privilege('authenticated', decisions, 'SELECT'), true)) as "tablePrivacy"
from tables cross join functions
`;

export const ZURI_SCHEMA_KEYS = ["guestRequest", "staffDesk", "tablePrivacy"] as const;
export type ZuriSchemaCheck = Record<typeof ZURI_SCHEMA_KEYS[number], boolean>;

export function zuriSchemaResult(rows: unknown) {
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  const checks: ZuriSchemaCheck = {
    guestRequest: row?.guestRequest === true,
    staffDesk: row?.staffDesk === true,
    tablePrivacy: row?.tablePrivacy === true,
  };
  return { checks, schemaVerified: ZURI_SCHEMA_KEYS.every(key => checks[key]), browserVerified: false as const };
}

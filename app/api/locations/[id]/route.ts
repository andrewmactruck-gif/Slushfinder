import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { isLocationOpen, getTodaysHoursDisplay } from '@/lib/hours'
import { getClientIp, rateLimit, tooMany, cleanOptStr } from '@/lib/apiGuards'

const VALID_REPORT_TYPES = ['broken', 'gone', 'wrong_info', 'wrong_hours', 'other'] as const

// Reports are anonymous by design, but capped per IP so one source can't loop reports to flip
// a location's status or flood the table. Durable limit is also in nginx.
const REPORT_LIMIT = 15
const REPORT_WINDOW_MS = 10 * 60 * 1000
// How many distinct unresolved reports flip a location to "issue_reported". Raised from 3; the
// rate limit above is what actually stops a single source from reaching this on its own.
const FLIP_THRESHOLD = 5

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const { data, error } = await supabaseAdmin()
    .from('locations')
    .select('*')
    .eq('id', id)
    .neq('machine_status', 'removed')
    .single()

  if (error || !data) {
    return NextResponse.json({ error: 'Location not found' }, { status: 404 })
  }

  return NextResponse.json({
    ...data,
    is_open: isLocationOpen(data.hours, data.timezone),
    todays_hours: getTodaysHoursDisplay(data.hours, data.timezone),
  })
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rl = rateLimit(`report:${getClientIp(req)}`, REPORT_LIMIT, REPORT_WINDOW_MS)
  if (!rl.ok) {
    const t = tooMany(rl.retryAfterSec)
    return NextResponse.json(t.body, { status: t.status, headers: t.headers })
  }

  const { id } = await params

  let body: { report_type?: unknown; notes?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  const report_type = body.report_type
  if (typeof report_type !== 'string' || !VALID_REPORT_TYPES.includes(report_type as typeof VALID_REPORT_TYPES[number])) {
    return NextResponse.json({ error: 'Invalid report type' }, { status: 400 })
  }
  const notes = cleanOptStr(body.notes, 500)

  const db = supabaseAdmin()

  // Confirm the location exists (and isn't removed) before accepting a report against it.
  const { data: loc } = await db
    .from('locations')
    .select('id')
    .eq('id', id)
    .neq('machine_status', 'removed')
    .single()
  if (!loc) {
    return NextResponse.json({ error: 'Location not found' }, { status: 404 })
  }

  const { error } = await db
    .from('machine_reports')
    .insert({ location_id: id, report_type, notes })

  if (error) {
    return NextResponse.json({ error: 'Failed to submit report' }, { status: 500 })
  }

  const { count } = await db
    .from('machine_reports')
    .select('*', { count: 'exact', head: true })
    .eq('location_id', id)
    .eq('resolved', false)

  if ((count ?? 0) >= FLIP_THRESHOLD) {
    await db
      .from('locations')
      .update({ machine_status: 'issue_reported', updated_at: new Date().toISOString() })
      .eq('id', id)
  }

  return NextResponse.json({ success: true })
}

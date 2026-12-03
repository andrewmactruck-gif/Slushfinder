import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { geocodeQuery } from '@/lib/geocode'
import { SubmitLocationPayload } from '@/types'
import { getClientIp, rateLimit, tooMany, cleanStr, cleanOptStr } from '@/lib/apiGuards'

// Anonymous submissions are allowed by design, but capped per IP so one source can't flood
// the review queue or run up the geocoding bill. The durable limit is also in nginx.
const LIMIT = 10
const WINDOW_MS = 10 * 60 * 1000

export async function POST(req: NextRequest) {
  const rl = rateLimit(`submit:${getClientIp(req)}`, LIMIT, WINDOW_MS)
  if (!rl.ok) {
    const t = tooMany(rl.retryAfterSec)
    return NextResponse.json(t.body, { status: t.status, headers: t.headers })
  }

  let body: SubmitLocationPayload
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  // Validate + cap every field before it touches the database.
  const name         = cleanStr(body.name, 120)
  const address      = cleanStr(body.address, 200)
  const city         = cleanStr(body.city, 100)
  const region       = cleanStr(body.region, 100)
  const postal_code  = cleanStr(body.postal_code, 20)
  const country_code = cleanStr(body.country_code, 2).toUpperCase()
  const country_name = cleanStr(body.country_name, 100) || country_code
  const brand        = cleanStr(body.brand, 80)
  const notes        = cleanOptStr(body.notes, 500)
  const flavours     = cleanOptStr(body.flavours, 300)

  if (!name || !address || !city || country_code.length !== 2 || !brand) {
    return NextResponse.json({ error: 'Missing or invalid required fields' }, { status: 400 })
  }

  // Geocode the full address for coordinates
  const searchQuery = `${address}, ${city}, ${country_name}`
  const geo = await geocodeQuery(postal_code || searchQuery)
  if (!geo) {
    return NextResponse.json({ error: 'Could not geocode address' }, { status: 422 })
  }

  const { error } = await supabaseAdmin()
    .from('location_submissions')
    .insert({
      name, address, city,
      region,
      postal_code,
      country_code,
      country_name,
      latitude: geo.lat,
      longitude: geo.lng,
      timezone: geo.timezone ?? 'UTC',
      brand, notes, flavours,
      machine_status: 'operational',
      review_status: 'pending',
    })

  if (error) {
    console.error('Submission error:', error)
    return NextResponse.json({ error: 'Submission failed' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}

import { NextRequest, NextResponse } from 'next/server'
import { guard } from '@/lib/auth'
import { botEnabled, setBotEnabled, setUserBot, recentUsers } from '@/lib/line-bots/foy-state'

// หน้า 🤖 บอทกระดาษฝอย — แอดมินเท่านั้น
export async function GET(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  try {
    return NextResponse.json({ enabled: await botEnabled(), users: await recentUsers() })
  } catch (e) {
    console.error('[foy-bot GET]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  try {
    const b = await req.json().catch(() => ({}))
    if (b.action === 'enabled') await setBotEnabled(!!b.value)
    else if (b.action === 'user' && typeof b.user_id === 'string' && b.user_id) await setUserBot(b.user_id, !!b.off)
    else return NextResponse.json({ error: 'bad request' }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[foy-bot POST]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

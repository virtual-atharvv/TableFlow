import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET(): NextResponse {
  return NextResponse.json(
    {
      status: 'ok',
      service: 'tableflow-guest',
      ts: new Date().toISOString(),
    },
    { status: 200 },
  );
}

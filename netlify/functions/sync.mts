import {
  getHybridSyncPayload,
  handleHybridActionRequest,
  isCloudSqlConfigured,
  lookupVoterInCloudSql,
} from './_shared/cloudSql.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export default async function handler(req: Request): Promise<Response> {
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  if (!isCloudSqlConfigured()) {
    return jsonResponse(
      {
        ok: false,
        code: 'CLOUD_SQL_UNCONFIGURED',
        error: 'Variabel lingkungan DB_HOST, DB_USER, dan DB_NAME belum dikonfigurasi pada server.',
      },
      503
    );
  }

  const url = new URL(req.url);
  const schoolIdParam = url.searchParams.get('schoolId')?.trim() || undefined;

  if (method === 'GET') {
    try {
      const action = url.searchParams.get('action')?.trim();
      if (action === 'lookup-voter') {
        const nis = url.searchParams.get('nis') || '';
        const result = await lookupVoterInCloudSql(schoolIdParam || 'osis_main', nis);
        return jsonResponse(result, 200);
      }

      const since = url.searchParams.get('since');
      const payload = await getHybridSyncPayload({ schoolId: schoolIdParam, since });
      return jsonResponse(payload, 200);
    } catch (err) {
      console.error('Hybrid sync GET error:', err instanceof Error ? err.message : err);
      return jsonResponse(
        {
          ok: false,
          error: 'Gagal mengambil data dari database Cloud SQL PostgreSQL.',
        },
        500
      );
    }
  }

  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    let body: Record<string, unknown>;
    try {
      const rawText = await req.text();
      body = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      return jsonResponse({ ok: false, error: 'Payload JSON tidak valid.' }, 400);
    }

    try {
      const result = await handleHybridActionRequest({
        method,
        body,
        schoolIdFromQuery: schoolIdParam,
      });
      return jsonResponse(result.body, result.status);
    } catch (err) {
      console.error(`Hybrid sync ${method} error:`, err instanceof Error ? err.message : err);
      return jsonResponse(
        {
          ok: false,
          error: 'Gagal memproses perubahan data ke database Cloud SQL PostgreSQL.',
        },
        500
      );
    }
  }

  return jsonResponse({ ok: false, error: 'Metode HTTP tidak didukung.' }, 405);
}

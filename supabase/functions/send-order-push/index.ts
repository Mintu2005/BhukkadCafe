import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.8';

interface WebhookPayload {
  type?: 'INSERT' | 'UPDATE' | 'DELETE';
  table?: string;
  schema?: string;
  record?: {
    id?: string;
    order_number?: number | string;
    customer_name?: string;
    status?: string;
    total?: number | string;
  };
}

// Convert PEM to ArrayBuffer for Web Crypto
function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN[ A-Z0-9_-]+-----/g, '')
    .replace(/-----END[ A-Z0-9_-]+-----/g, '')
    .replace(/\s+/g, '');
  const raw = atob(b64);
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    buf[i] = raw.charCodeAt(i);
  }
  return buf.buffer;
}

// Generate Google OAuth 2.0 access token using Web Crypto (RFC 7515 / RFC 7519)
async function getGoogleAccessToken(clientEmail: string, privateKeyPem: string): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const claimSet = {
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  };

  const enc = (obj: Record<string, unknown>) =>
    btoa(JSON.stringify(obj))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

  const unsignedToken = `${enc(header)}.${enc(claimSet)}`;

  const binaryKey = pemToArrayBuffer(privateKeyPem);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    binaryKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(unsignedToken)
  );

  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const jwt = `${unsignedToken}.${sigB64}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to obtain Google access token: ${res.status} ${text}`);
  }

  const tokenData = await res.json();
  return tokenData.access_token;
}

serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const payload: WebhookPayload = await req.json();
    const record = payload.record;

    if (!record || record.status !== 'pending') {
      return new Response(
        JSON.stringify({ message: 'Skipping: Order is not in pending status' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const serviceAccountJson = Deno.env.get('FIREBASE_SERVICE_ACCOUNT_KEY');

    if (!serviceAccountJson) {
      console.warn('[FCM] FIREBASE_SERVICE_ACCOUNT_KEY secret is not set.');
      return new Response(
        JSON.stringify({
          error: 'FIREBASE_SERVICE_ACCOUNT_KEY secret is not set. Please configure it in Supabase Secrets.',
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const serviceAccount = JSON.parse(serviceAccountJson);
    const projectId = serviceAccount.project_id;
    const clientEmail = serviceAccount.client_email;
    const privateKey = serviceAccount.private_key;

    if (!projectId || !clientEmail || !privateKey) {
      throw new Error('Invalid FIREBASE_SERVICE_ACCOUNT_KEY format: missing project_id, client_email, or private_key');
    }

    // Connect to Supabase using service role to fetch registered admin push tokens
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    const { data: tokenRows, error: tokenErr } = await supabaseAdmin
      .from('admin_push_tokens')
      .select('token');

    if (tokenErr) {
      throw tokenErr;
    }

    if (!tokenRows || tokenRows.length === 0) {
      console.log('[FCM] No admin devices registered in admin_push_tokens.');
      return new Response(
        JSON.stringify({ message: 'No registered admin push tokens found' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const accessToken = await getGoogleAccessToken(clientEmail, privateKey);
    const fcmEndpoint = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

    const results = [];
    for (const row of tokenRows) {
      const targetToken = row.token;
      const messageBody = {
        message: {
          token: targetToken,
          notification: {
            title: '🍔 New Bhukkad Cafe Order',
            body: 'New order received. Tap to open Admin.',
          },
          data: {
            url: '/#admin',
            order_id: String(record.id ?? ''),
            order_number: String(record.order_number ?? ''),
          },
          android: {
            priority: 'high',
            notification: {
              channel_id: 'bhukkad_orders_v1',
              sound: 'order_ring',
              default_sound: false,
              click_action: 'FCM_PLUGIN_ACTIVITY',
            },
          },
        },
      };

      const sendRes = await fetch(fcmEndpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(messageBody),
      });

      if (!sendRes.ok) {
        const errText = await sendRes.text();
        console.error(`[FCM] Error sending to token: ${errText}`);
        // If token is invalid or unregistered, clean it up
        if (sendRes.status === 404 || errText.includes('UNREGISTERED') || errText.includes('INVALID_ARGUMENT')) {
          await supabaseAdmin.from('admin_push_tokens').delete().eq('token', targetToken);
          console.log(`[FCM] Purged unregistered token from database.`);
        }
        results.push({ token: targetToken, status: 'failed', error: errText });
      } else {
        results.push({ token: targetToken, status: 'sent' });
      }
    }

    return new Response(
      JSON.stringify({ message: 'Push notifications dispatched', results }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[FCM] Dispatch error:', msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});

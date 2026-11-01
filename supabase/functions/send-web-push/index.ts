/**
 * CleanVillage - Supabase Edge Function: send-web-push
 * ============================================================================
 * Secure server-side Web Push notification dispatcher (Feature 2).
 *
 * Security Guarantees:
 * - Reads VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and SUPABASE_SERVICE_ROLE_KEY
 *   exclusively from server-side environment secrets.
 * - Verifies caller authentication before dispatching push payloads to the
 *   target user's registered `public.push_subscriptions`.
 */

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import webpush from 'https://esm.sh/web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY') ?? '';
    const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY') ?? '';
    const vapidSubject = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:admin@cleanvillage.in';

    if (!supabaseUrl || !supabaseServiceRoleKey || !vapidPublicKey || !vapidPrivateKey) {
      return new Response(
        JSON.stringify({
          sent: 0,
          configured: false,
          message: 'Server-side VAPID or Supabase service-role secrets are not configured yet.',
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const authHeader = req.headers.get('Authorization') || '';
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user: callerUser },
    } = await userClient.auth.getUser();

    if (!callerUser?.id) {
      return new Response(
        JSON.stringify({ error: 'Authentication required.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

    const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const body = await req.json();
    const {
      recipientUserId,
      title,
      message,
      type = 'system',
      complaintId = null,
      taskId = null,
      url = '/',
      tag = undefined,
    } = body;

    if (!recipientUserId || !title || !message) {
      return new Response(
        JSON.stringify({ error: 'recipientUserId, title, and message are required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: subs } = await adminClient
      .from('push_subscriptions')
      .select('*')
      .eq('user_id', recipientUserId)
      .eq('enabled', true);

    if (!subs || subs.length === 0) {
      return new Response(
        JSON.stringify({ sent: 0, configured: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const payload = JSON.stringify({
      title,
      body: message,
      type,
      complaintId,
      taskId,
      url,
      tag: tag || `cv-${type}-${complaintId || taskId || Date.now()}`,
      timestamp: new Date().toISOString(),
    });

    let sentCount = 0;
    for (const sub of subs) {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          payload
        );
        sentCount += 1;
      } catch (pushErr: any) {
        if (pushErr?.statusCode === 404 || pushErr?.statusCode === 410) {
          await adminClient.from('push_subscriptions').delete().eq('id', sub.id);
        }
      }
    }

    return new Response(
      JSON.stringify({ sent: sentCount, configured: true }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Push dispatch failed' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

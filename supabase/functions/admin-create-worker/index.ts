/**
 * CleanVillage - Supabase Edge Function: admin-create-worker
 * ============================================================================
 * Secure server-side endpoint for Module 7.1 (Admin-Created Worker Accounts).
 *
 * Security Guarantees:
 * 1. Verifies the caller's Authorization Bearer JWT against Supabase Auth.
 * 2. Verifies in `public.profiles` that the caller has `role = 'authority'`.
 * 3. Uses `SUPABASE_SERVICE_ROLE_KEY` ONLY inside this server-side Edge Function
 *    to create/update the worker in `auth.users` and `public.profiles`.
 * 4. Never exposes `SUPABASE_SERVICE_ROLE_KEY` to the browser.
 */

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';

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

    if (!supabaseUrl || !supabaseServiceRoleKey) {
      return new Response(
        JSON.stringify({ error: 'Server configuration missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return new Response(
        JSON.stringify({ error: 'Missing Authorization Bearer token.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user: callerUser },
      error: callerErr,
    } = await userClient.auth.getUser();

    if (callerErr || !callerUser?.id) {
      return new Response(
        JSON.stringify({ error: 'Invalid or expired authentication session.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: callerProfile } = await adminClient
      .from('profiles')
      .select('role')
      .eq('id', callerUser.id)
      .maybeSingle();

    if (callerProfile?.role !== 'authority') {
      return new Response(
        JSON.stringify({ error: 'Forbidden: Only an authorized Administrator can create worker accounts.' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const {
      fullName,
      email,
      mobile,
      workerCode,
      assignedTeam,
      assignedArea,
      stateName = '',
      districtName = '',
      villageName = '',
      initialPassword,
      accountActive = true,
    } = body;

    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !fullName || !mobile || !assignedTeam || !assignedArea) {
      return new Response(
        JSON.stringify({ error: 'fullName, email, mobile, assignedTeam, and assignedArea are required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const finalWorkerCode =
      String(workerCode || '').trim() ||
      `WRK-${new Date().getFullYear()}-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

    const passwordToSet =
      initialPassword && String(initialPassword).length >= 6
        ? String(initialPassword)
        : `CVWorker@${Math.random().toString(36).slice(-6)}1!`;

    const { data: createdAuth, error: createErr } = await adminClient.auth.admin.createUser({
      email: cleanEmail,
      password: passwordToSet,
      email_confirm: true,
      user_metadata: {
        full_name: String(fullName).trim(),
        mobile: String(mobile).trim(),
        preferred_team: String(assignedTeam).trim(),
        working_area: String(assignedArea).trim(),
        state_name: String(stateName).trim(),
        district_name: String(districtName).trim(),
        village_name: String(villageName).trim(),
      },
    });

    if (createErr || !createdAuth?.user?.id) {
      return new Response(
        JSON.stringify({ error: createErr?.message || 'Failed to create worker in Supabase Auth.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const workerUserId = createdAuth.user.id;

    const { data: updatedProfile, error: profileErr } = await adminClient
      .from('profiles')
      .upsert(
        {
          id: workerUserId,
          email: cleanEmail,
          full_name: String(fullName).trim(),
          mobile: String(mobile).trim(),
          role: 'worker',
          worker_code: finalWorkerCode,
          assigned_team: String(assignedTeam).trim(),
          assigned_area: String(assignedArea).trim(),
          state_name: String(stateName).trim(),
          district_name: String(districtName).trim(),
          village_name: String(villageName).trim(),
          village: String(assignedArea).trim(),
          worker_approval_status: accountActive ? 'approved' : 'deactivated',
          account_active: Boolean(accountActive),
          duty_status: 'off_duty',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      )
      .select('*')
      .single();

    if (profileErr) {
      return new Response(
        JSON.stringify({ error: profileErr.message }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    await adminClient.from('notifications').insert({
      recipient_user_id: workerUserId,
      title: 'Welcome to CleanVillage Workforce!',
      message: `Your sanitation worker account (${finalWorkerCode}) has been created and approved by the Administrator. Assigned Team: ${assignedTeam} • Area: ${assignedArea}.`,
      type: 'worker_registration_approved',
      idempotency_key: `notif:admin_created_worker:${workerUserId}`,
      metadata: {
        link: '/worker/dashboard',
        worker_code: finalWorkerCode,
        assigned_team: assignedTeam,
        assigned_area: assignedArea,
      },
    });

    return new Response(
      JSON.stringify({
        success: true,
        worker: updatedProfile,
        workerCode: finalWorkerCode,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Unexpected server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

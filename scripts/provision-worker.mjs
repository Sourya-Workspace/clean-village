/**
 * CleanVillage - Trusted Server-Side Worker Provisioning Script
 * ============================================================================
 * Usage:
 *   WORKER_EMAIL="workername@gmail.com" WORKER_PASSWORD="StrongPassword123!" WORKER_NAME="Raju K." WORKER_MOBILE="9848011223" WORKER_TEAM="Sanitation Squad A" WORKER_AREA="Tenali, Andhra Pradesh" node scripts/provision-worker.mjs
 *
 * Uses the Supabase Admin API on the server side only. Never exposes keys to the frontend.
 */

import fs from 'node:fs';
import path from 'node:path';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const serviceRoleKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  ''
).trim();

const workerEmail = (process.env.WORKER_EMAIL || '').trim().toLowerCase();
const workerPassword = process.env.WORKER_PASSWORD || '';
const workerName = (process.env.WORKER_NAME || 'Sanitation Worker').trim();
const workerMobile = (process.env.WORKER_MOBILE || '9000000000').trim();
const workerTeam = (process.env.WORKER_TEAM || 'Sanitation Squad A (Drainage & Desilting)').trim();
const workerArea = (process.env.WORKER_AREA || 'Pinapadu, Tenali, Andhra Pradesh').trim();
const workerCode =
  (process.env.WORKER_CODE || '').trim() ||
  `WRK-${new Date().getFullYear()}-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

function buildAdminHeaders(secretKey) {
  const headers = {
    apikey: secretKey,
    'Content-Type': 'application/json',
  };
  if (secretKey.startsWith('eyJ') && secretKey.split('.').length === 3) {
    headers.Authorization = `Bearer ${secretKey}`;
  }
  return headers;
}

async function provisionWorker() {
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Error: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env or environment.');
    process.exit(1);
  }
  if (!workerEmail || !workerPassword || workerPassword.length < 6) {
    console.error('Error: Provide WORKER_EMAIL and WORKER_PASSWORD (min 6 chars) in environment.');
    process.exit(1);
  }

  const headers = buildAdminHeaders(serviceRoleKey);

  const listRes = await fetch(`${supabaseUrl}/auth/v1/admin/users?per_page=200`, { headers });
  const listData = await listRes.json();
  const existingUser = (listData.users || []).find(
    (u) => (u.email || '').toLowerCase() === workerEmail
  );

  let userId = existingUser?.id;

  if (userId) {
    const updateRes = await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        password: workerPassword,
        email_confirm: true,
        user_metadata: {
          full_name: workerName,
          mobile: workerMobile,
          preferred_team: workerTeam,
          working_area: workerArea,
        },
      }),
    });
    if (!updateRes.ok) {
      const err = await updateRes.text();
      console.error('Failed to update existing worker auth user:', err);
      process.exit(1);
    }
  } else {
    const createRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        email: workerEmail,
        password: workerPassword,
        email_confirm: true,
        user_metadata: {
          full_name: workerName,
          mobile: workerMobile,
          preferred_team: workerTeam,
          working_area: workerArea,
        },
      }),
    });
    const created = await createRes.json();
    if (!createRes.ok || !created.id) {
      console.error('Failed to create worker auth user:', created);
      process.exit(1);
    }
    userId = created.id;
  }

  const profileRes = await fetch(`${supabaseUrl}/rest/v1/profiles?on_conflict=id`, {
    method: 'POST',
    headers: {
      ...headers,
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: JSON.stringify({
      id: userId,
      email: workerEmail,
      full_name: workerName,
      mobile: workerMobile,
      role: 'worker',
      worker_code: workerCode,
      assigned_team: workerTeam,
      assigned_area: workerArea,
      village: workerArea,
      worker_approval_status: 'approved',
      account_active: true,
      duty_status: 'off_duty',
      updated_at: new Date().toISOString(),
    }),
  });

  if (!profileRes.ok) {
    const err = await profileRes.text();
    console.error('Failed to upsert worker profile:', err);
    process.exit(1);
  }

  console.log(`Worker account provisioned and approved! Worker ID: ${workerCode} (${workerEmail})`);
}

provisionWorker();

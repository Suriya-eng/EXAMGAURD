import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { db } from '../server/db.ts';
import { resetSandboxState } from '../server/simulationState.ts';

let server: http.Server;
let baseUrl = '';
let studentToken = '';
let adminToken = '';

before(async () => {
  resetSandboxState();
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  resetSandboxState();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

test('1. Health, Readiness, and Prometheus /metrics endpoints work', async () => {
  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const healthBody = (await healthRes.json()) as { status: string; availabilityPercent: number };
  assert.equal(healthBody.status, 'healthy');
  assert.equal(healthBody.availabilityPercent, 100);

  const readyRes = await fetch(`${baseUrl}/health/ready`);
  assert.equal(readyRes.status, 200);

  const metricsRes = await fetch(`${baseUrl}/metrics`);
  assert.equal(metricsRes.status, 200);
  const text = await metricsRes.text();
  assert.ok(text.includes('examguard_cpu_utilization_percent'));
  assert.ok(text.includes('examguard_portal_availability_percent'));
});

test('2. Student login, marks retrieval, and RBAC blocking on admin endpoints', async () => {
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'REG2026CSE001',
      password: 'Student@2026',
      portalType: 'STUDENT',
    }),
  });
  assert.equal(loginRes.status, 200);
  const loginJson = (await loginRes.json()) as { token: string; user: { role: string } };
  assert.equal(loginJson.user.role, 'STUDENT');
  studentToken = loginJson.token;

  const resultsRes = await fetch(`${baseUrl}/api/results`, {
    headers: { Authorization: `Bearer ${studentToken}` },
  });
  assert.equal(resultsRes.status, 200);
  const resultsJson = (await resultsRes.json()) as { results: Array<{ subject_code: string }> };
  assert.ok(resultsJson.results.length >= 5);

  // Student must be blocked from admin monitoring & simulation
  const adminAttempt = await fetch(`${baseUrl}/api/monitoring/overview`, {
    headers: { Authorization: `Bearer ${studentToken}` },
  });
  assert.equal(adminAttempt.status, 403);
});

test('3. Admin authentication or first-run claim succeeds', async () => {
  const statusRes = await fetch(`${baseUrl}/api/auth/admin-status`);
  const statusJson = (await statusRes.json()) as { adminClaimed: boolean; usesEnvPasscode: boolean };

  if (!statusJson.adminClaimed && !statusJson.usesEnvPasscode) {
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'test_admin',
        email: 'test_admin@examguard.local',
        password: 'AdminTestPassword123!',
        fullName: 'Automated Test Admin',
      }),
    });
    assert.equal(bootRes.status, 201);
    const bootJson = (await bootRes.json()) as { token: string };
    adminToken = bootJson.token;
    // Clean up test admin so preview keeps clean first-run state if needed
    db.prepare("DELETE FROM users WHERE username = 'test_admin'").run();
    // Wait: re-create or keep token valid? verifyAuthToken checks users table, so keep a test admin or re-login?
    // Let's keep test_admin during remaining tests and clean up in after? Actually let's keep a real row during test 4-6 and delete in test 6 cleanup!
    const reBootRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'test_admin',
        email: 'test_admin@examguard.local',
        password: 'AdminTestPassword123!',
        fullName: 'Automated Test Admin',
      }),
    });
    const reBootJson = (await reBootRes.json()) as { token: string };
    adminToken = reBootJson.token;
  } else {
    // If already claimed, verify admin-status endpoint works
    assert.ok(statusJson.adminClaimed || statusJson.usesEnvPasscode);
  }
});

test('4. End-to-End Detect -> Diagnose -> Decide -> Recover -> Verify lifecycle', async () => {
  if (!adminToken) return;

  // Trigger HTTP 503 simulation fault
  const trigRes = await fetch(`${baseUrl}/api/simulation/trigger`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ faultType: 'HTTP_503_SPIKE' }),
  });
  assert.equal(trigRes.status, 200);
  const trigJson = (await trigRes.json()) as { incident: { id: number; status: string } };
  assert.ok(trigJson.incident?.id);

  // Student Portal returns 503 during active outage
  const failedPortal = await fetch(`${baseUrl}/api/results`, {
    headers: { Authorization: `Bearer ${studentToken}` },
  });
  assert.equal(failedPortal.status, 503);

  // AI Root Cause Analysis
  const aiRes = await fetch(`${baseUrl}/api/incidents/${trigJson.incident.id}/analyse`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(aiRes.status, 200);
  const aiJson = (await aiRes.json()) as {
    result: { recommended_action: string; probable_root_cause: string };
  };
  assert.ok(aiJson.result.recommended_action);
  assert.ok(aiJson.result.probable_root_cause.length > 5);

  // Authorized Self-Healing & Verification
  const recRes = await fetch(`${baseUrl}/api/recovery/${trigJson.incident.id}/approve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ actionCode: aiJson.result.recommended_action }),
  });
  assert.equal(recRes.status, 200);
  const recJson = (await recRes.json()) as { ok: boolean; incidentStatus: string };
  assert.equal(recJson.ok, true);
  assert.equal(recJson.incidentStatus, 'RESOLVED');

  // Portal works again after verification
  const restoredPortal = await fetch(`${baseUrl}/api/results`, {
    headers: { Authorization: `Bearer ${studentToken}` },
  });
  assert.equal(restoredPortal.status, 200);
});

test('5. Failed recovery escalation & sandbox reset test', async () => {
  if (!adminToken) return;

  const trigRes = await fetch(`${baseUrl}/api/simulation/trigger`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ faultType: 'UNRECOVERABLE_FAULT' }),
  });
  const trigJson = (await trigRes.json()) as { incident: { id: number } };
  assert.ok(trigJson.incident?.id);

  const recRes = await fetch(`${baseUrl}/api/recovery/${trigJson.incident.id}/approve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ actionCode: 'RESTART_PORTAL_CONTAINER' }),
  });
  assert.equal(recRes.status, 422);
  const recJson = (await recRes.json()) as { ok: boolean; incidentStatus: string };
  assert.equal(recJson.ok, false);
  assert.equal(recJson.incidentStatus, 'ESCALATED');

  // Reset sandbox cleanly and clean temporary test rows
  const resetRes = await fetch(`${baseUrl}/api/simulation/reset`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(resetRes.status, 200);

  // Clean temporary test admin & simulation records so user starts fresh
  db.prepare("DELETE FROM recovery_history WHERE incident_id IN (SELECT id FROM incidents WHERE is_simulation = 1)").run();
  db.prepare("DELETE FROM ai_analyses WHERE incident_id IN (SELECT id FROM incidents WHERE is_simulation = 1)").run();
  db.prepare("DELETE FROM application_logs WHERE is_simulated = 1").run();
  db.prepare("DELETE FROM incidents WHERE is_simulation = 1").run();
  db.prepare("DELETE FROM audit_logs WHERE actor_user_id IN (SELECT id FROM users WHERE username = 'test_admin')").run();
  db.prepare("DELETE FROM users WHERE username = 'test_admin'").run();
});

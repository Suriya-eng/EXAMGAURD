import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';

const TEST_DB_PATH = path.join('/tmp', `examguard-test-${Date.now()}.db`);
process.env.DATABASE_PATH = TEST_DB_PATH;
delete process.env.TURSO_DATABASE_URL;
delete process.env.TURSO_AUTH_TOKEN;

const { createApp } = await import('../server/app.ts');
const { closeDb } = await import('../server/db.ts');
const { resetSandboxState } = await import('../server/simulationState.ts');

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
  await closeDb();
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${TEST_DB_PATH}${suffix}`;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('1. Health, Readiness, and Prometheus /metrics endpoints work', async () => {
  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const healthBody = (await healthRes.json()) as {
    status: string;
    availabilityPercent: number;
    storageMode: string;
  };
  assert.equal(healthBody.status, 'healthy');
  assert.equal(healthBody.availabilityPercent, 100);
  assert.equal(healthBody.storageMode, 'ephemeral-tmp');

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

  const adminAttempt = await fetch(`${baseUrl}/api/monitoring/overview`, {
    headers: { Authorization: `Bearer ${studentToken}` },
  });
  assert.equal(adminAttempt.status, 403);
});

test('3. Admin authentication or first-run claim succeeds', async () => {
  const statusRes = await fetch(`${baseUrl}/api/auth/admin-status`);
  assert.equal(statusRes.status, 200);
  const statusJson = (await statusRes.json()) as { adminClaimed: boolean; usesEnvPasscode: boolean };
  assert.equal(statusJson.adminClaimed, false);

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

  const adminLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'test_admin',
      password: 'AdminTestPassword123!',
      portalType: 'ADMIN',
    }),
  });
  assert.equal(adminLoginRes.status, 200);
});

test('4. End-to-End Detect -> Diagnose -> Decide -> Recover -> Verify lifecycle', async () => {
  assert.ok(adminToken);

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

  const failedPortal = await fetch(`${baseUrl}/api/results`, {
    headers: { Authorization: `Bearer ${studentToken}` },
  });
  assert.equal(failedPortal.status, 503);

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

  const restoredPortal = await fetch(`${baseUrl}/api/results`, {
    headers: { Authorization: `Bearer ${studentToken}` },
  });
  assert.equal(restoredPortal.status, 200);
});

test('5. Failed recovery escalation & sandbox reset test', async () => {
  assert.ok(adminToken);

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

  const resetRes = await fetch(`${baseUrl}/api/simulation/reset`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(resetRes.status, 200);
});

test('6. Vercel serverless entry point handles student & admin routes', async () => {
  const { default: vercelApp } = await import('../api/index.ts');
  const vServer = vercelApp.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => vServer.once('listening', () => resolve()));
  try {
    const addr = vServer.address();
    assert.ok(addr && typeof addr === 'object');
    const vUrl = `http://127.0.0.1:${addr.port}`;

    const vHealthRes = await fetch(`${vUrl}/health`);
    assert.equal(vHealthRes.status, 200);

    const loginRes = await fetch(`${vUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'REG2026CSE001',
        password: 'Student@2026',
        portalType: 'STUDENT',
      }),
    });
    assert.equal(loginRes.status, 200);
    const vLoginJson = (await loginRes.json()) as { token: string };

    const vResultsRes = await fetch(`${vUrl}/api/results`, {
      headers: { Authorization: `Bearer ${vLoginJson.token}` },
    });
    assert.equal(vResultsRes.status, 200);

    const statusRes = await fetch(`${vUrl}/api/auth/admin-status`);
    assert.equal(statusRes.status, 200);
  } finally {
    await new Promise<void>((resolve, reject) => vServer.close((err) => (err ? reject(err) : resolve())));
  }
});

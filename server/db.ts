import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';

const DB_PATH = path.resolve(process.cwd(), 'examguard.db');

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('STUDENT', 'ADMIN', 'SYSTEM_OPERATOR')),
      full_name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      register_number TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      department TEXT NOT NULL,
      current_semester INTEGER NOT NULL,
      academic_year TEXT NOT NULL,
      batch TEXT NOT NULL,
      cgpa REAL NOT NULL DEFAULT 0.0,
      advisor TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_code TEXT NOT NULL UNIQUE,
      subject_name TEXT NOT NULL,
      department TEXT NOT NULL,
      semester INTEGER NOT NULL,
      credits INTEGER NOT NULL,
      max_internal INTEGER NOT NULL DEFAULT 40,
      max_external INTEGER NOT NULL DEFAULT 60
    );

    CREATE TABLE IF NOT EXISTS examination_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      semester INTEGER NOT NULL,
      exam_session TEXT NOT NULL,
      internal_marks INTEGER NOT NULL CHECK (internal_marks >= 0 AND internal_marks <= 40),
      external_marks INTEGER NOT NULL CHECK (external_marks >= 0 AND external_marks <= 60),
      total_marks INTEGER NOT NULL CHECK (total_marks >= 0 AND total_marks <= 100),
      grade TEXT NOT NULL,
      grade_points REAL NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PASS', 'FAIL')),
      published_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(student_id, subject_id, exam_session)
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      affected_service TEXT NOT NULL,
      error_category TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
      status TEXT NOT NULL CHECK (status IN ('DETECTED', 'INVESTIGATING', 'AWAITING_APPROVAL', 'RECOVERING', 'VERIFYING', 'RESOLVED', 'FAILED', 'ESCALATED')),
      is_simulation INTEGER NOT NULL DEFAULT 0,
      simulation_fault_type TEXT,
      observed_metrics_json TEXT NOT NULL,
      related_logs_json TEXT NOT NULL,
      detected_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS monitoring_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      cpu_percent REAL NOT NULL,
      memory_percent REAL NOT NULL,
      disk_percent REAL NOT NULL,
      network_rx_kbps REAL NOT NULL,
      network_tx_kbps REAL NOT NULL,
      api_response_ms REAL NOT NULL,
      request_rate_rpm REAL NOT NULL,
      total_requests INTEGER NOT NULL,
      http_4xx INTEGER NOT NULL,
      http_5xx INTEGER NOT NULL,
      error_rate_percent REAL NOT NULL,
      db_connected INTEGER NOT NULL,
      db_latency_ms REAL NOT NULL,
      availability_percent REAL NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS application_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      service TEXT NOT NULL,
      level TEXT NOT NULL CHECK (level IN ('INFO', 'WARN', 'ERROR', 'CRITICAL')),
      message TEXT NOT NULL,
      status_code INTEGER,
      latency_ms REAL,
      incident_id INTEGER REFERENCES incidents(id) ON DELETE SET NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ai_analyses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      model_used TEXT NOT NULL,
      is_fallback INTEGER NOT NULL DEFAULT 0,
      incident_category TEXT NOT NULL,
      severity TEXT NOT NULL,
      probable_root_cause TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      recommended_action TEXT NOT NULL,
      recovery_risk TEXT NOT NULL,
      requires_approval INTEGER NOT NULL DEFAULT 1,
      explanation TEXT NOT NULL,
      alternative_strategies_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS recovery_actions (
      action_code TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      description TEXT NOT NULL,
      target_service TEXT NOT NULL,
      risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
      requires_approval INTEGER NOT NULL DEFAULT 1,
      cooldown_seconds INTEGER NOT NULL DEFAULT 30,
      max_retries INTEGER NOT NULL DEFAULT 2,
      is_allowlisted INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS recovery_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      action_code TEXT NOT NULL REFERENCES recovery_actions(action_code),
      executed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      execution_mode TEXT NOT NULL CHECK (execution_mode IN ('AUTO', 'MANUAL_APPROVED')),
      previous_health_status TEXT NOT NULL,
      execution_status TEXT NOT NULL CHECK (execution_status IN ('SUCCESS', 'FAILED', 'BLOCKED_COOLDOWN', 'BLOCKED_CIRCUIT_BREAKER')),
      post_recovery_health_status TEXT NOT NULL,
      verification_evidence_json TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      verified_at TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_resource TEXT NOT NULL,
      details_json TEXT NOT NULL,
      ip_address TEXT NOT NULL DEFAULT '127.0.0.1'
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      description TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti TEXT PRIMARY KEY,
      revoked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_results_student_sem ON examination_results(student_id, semester);
    CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status, detected_at);
    CREATE INDEX IF NOT EXISTS idx_metrics_ts ON monitoring_metrics(timestamp);
    CREATE INDEX IF NOT EXISTS idx_logs_ts ON application_logs(timestamp, level);
    CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(timestamp);
  `);

  seedInitialData();
}

function seedInitialData(): void {
  const settingsCount = db.prepare('SELECT COUNT(*) as cnt FROM system_settings').get() as { cnt: number };
  if (settingsCount.cnt === 0) {
    const insertSetting = db.prepare(
      'INSERT INTO system_settings (key, value, description) VALUES (?, ?, ?)'
    );
    const defaultSettings: Array<[string, string, string]> = [
      ['cpu_threshold_high', '80', 'CPU percentage threshold for HIGH severity anomaly detection'],
      ['cpu_threshold_critical', '92', 'CPU percentage threshold for CRITICAL severity anomaly detection'],
      ['memory_threshold_high', '82', 'Memory utilization percentage threshold for HIGH anomaly detection'],
      ['latency_threshold_high_ms', '450', 'API response latency threshold in milliseconds'],
      ['error_rate_threshold_percent', '5', 'HTTP 5xx error rate percentage threshold'],
      ['auto_heal_low_risk', 'true', 'Automatically execute low-risk allowlisted recovery actions without waiting for manual approval'],
      ['verification_window_seconds', '5', 'Post-recovery health check verification window duration'],
      ['circuit_breaker_max_failures', '2', 'Maximum consecutive failed recoveries before tripping circuit breaker'],
    ];
    for (const [k, v, d] of defaultSettings) {
      insertSetting.run(k, v, d);
    }
  }

  const actionsCount = db.prepare('SELECT COUNT(*) as cnt FROM recovery_actions').get() as { cnt: number };
  if (actionsCount.cnt === 0) {
    const insertAction = db.prepare(`
      INSERT INTO recovery_actions
      (action_code, display_name, description, target_service, risk_level, requires_approval, cooldown_seconds, max_retries, is_allowlisted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    insertAction.run(
      'RESTART_PORTAL_CONTAINER',
      'Restart Portal Application Container',
      'Gracefully cycles the isolated student examination portal service worker container and re-registers health probes.',
      'student-portal-api',
      'MEDIUM',
      1,
      20,
      2
    );
    insertAction.run(
      'RESTART_API_WORKER',
      'Restart Unhealthy API Worker',
      'Restarts stalled FastAPI/Express worker threads handling result query endpoints without dropping DB state.',
      'student-portal-api',
      'LOW',
      0,
      15,
      3
    );
    insertAction.run(
      'RECYCLE_DB_POOL',
      'Recycle Database Connection Pool',
      'Flushes stale or exhausted PostgreSQL/SQLite pool connections and establishes fresh verified connections.',
      'postgres-pool',
      'LOW',
      0,
      15,
      3
    );
    insertAction.run(
      'SCALE_PORTAL_REPLICAS',
      'Scale Portal Worker Replicas',
      'Horizontally scales application worker replicas from 2 to 4 instances to absorb peak result-day CPU/latency load.',
      'student-portal-api',
      'LOW',
      0,
      25,
      2
    );
    insertAction.run(
      'ROLLBACK_DEPLOYMENT',
      'Roll Back Problematic Deployment',
      'Reverts the application service to the previous verified stable release digest using predefined rollback manifest.',
      'deployment-controller',
      'HIGH',
      1,
      45,
      1
    );
  }

  const studentCount = db.prepare('SELECT COUNT(*) as cnt FROM students').get() as { cnt: number };
  if (studentCount.cnt === 0) {
    const demoPasswordHash = hashPassword('Student@2026');
    const insertUser = db.prepare(`
      INSERT INTO users (username, email, password_hash, role, full_name)
      VALUES (?, ?, ?, 'STUDENT', ?)
    `);
    const insertStudent = db.prepare(`
      INSERT INTO students (user_id, register_number, full_name, department, current_semester, academic_year, batch, cgpa, advisor)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const studentsSeed = [
      {
        reg: 'REG2026CSE001',
        email: 'aarav.sharma@nandhaexam.edu',
        name: 'Aarav Sharma',
        dept: 'Computer Science & Engineering',
        sem: 6,
        year: '2025-2026',
        batch: '2023-2027',
        cgpa: 8.94,
        advisor: 'Dr. Kavitha Subramanian',
      },
      {
        reg: 'REG2026CSE002',
        email: 'priya.nair@nandhaexam.edu',
        name: 'Priya Nair',
        dept: 'Computer Science & Engineering',
        sem: 6,
        year: '2025-2026',
        batch: '2023-2027',
        cgpa: 9.28,
        advisor: 'Dr. Kavitha Subramanian',
      },
      {
        reg: 'REG2026ECE014',
        email: 'rohan.verma@nandhaexam.edu',
        name: 'Rohan Verma',
        dept: 'Electronics & Communication Engineering',
        sem: 6,
        year: '2025-2026',
        batch: '2023-2027',
        cgpa: 7.82,
        advisor: 'Prof. Senthil Kumar',
      },
      {
        reg: 'REG2026IT008',
        email: 'sneha.kulkarni@nandhaexam.edu',
        name: 'Sneha Kulkarni',
        dept: 'Information Technology',
        sem: 6,
        year: '2025-2026',
        batch: '2023-2027',
        cgpa: 8.65,
        advisor: 'Dr. Meenakshi Sundaram',
      },
    ];

    const studentIds: Record<string, number> = {};
    for (const s of studentsSeed) {
      const uRes = insertUser.run(s.reg, s.email, demoPasswordHash, s.name);
      const sRes = insertStudent.run(
        uRes.lastInsertRowid,
        s.reg,
        s.name,
        s.dept,
        s.sem,
        s.year,
        s.batch,
        s.cgpa,
        s.advisor
      );
      studentIds[s.reg] = Number(sRes.lastInsertRowid);
    }

    const insertSubject = db.prepare(`
      INSERT INTO subjects (subject_code, subject_name, department, semester, credits, max_internal, max_external)
      VALUES (?, ?, ?, ?, ?, 40, 60)
    `);

    const subjectsSeed = [
      // Semester 5 CSE
      ['CS3501', 'Compiler Design', 'Computer Science & Engineering', 5, 4],
      ['CS3502', 'Computer Networks', 'Computer Science & Engineering', 5, 4],
      ['CS3503', 'Distributed Systems', 'Computer Science & Engineering', 5, 3],
      ['CS3504', 'Software Engineering & DevOps', 'Computer Science & Engineering', 5, 3],
      // Semester 6 CSE
      ['CS3601', 'Cloud Computing & Architecture', 'Computer Science & Engineering', 6, 4],
      ['CS3602', 'Artificial Intelligence & ML', 'Computer Science & Engineering', 6, 4],
      ['CS3603', 'Cryptography & Network Security', 'Computer Science & Engineering', 6, 3],
      ['CS3604', 'Site Reliability Engineering', 'Computer Science & Engineering', 6, 3],
      ['CS3605', 'Big Data Analytics', 'Computer Science & Engineering', 6, 3],
      // Semester 6 ECE
      ['EC3601', 'VLSI Design', 'Electronics & Communication Engineering', 6, 4],
      ['EC3602', 'Embedded Systems & IoT', 'Electronics & Communication Engineering', 6, 4],
      ['EC3603', 'Digital Signal Processing', 'Electronics & Communication Engineering', 6, 4],
      ['EC3604', 'Wireless Communication', 'Electronics & Communication Engineering', 6, 3],
      // Semester 6 IT
      ['IT3601', 'Enterprise Web Architecture', 'Information Technology', 6, 4],
      ['IT3602', 'Database Internals & Tuning', 'Information Technology', 6, 4],
      ['IT3603', 'Applied Machine Learning', 'Information Technology', 6, 3],
      ['IT3604', 'Cloud Security Operations', 'Information Technology', 6, 3],
    ] as const;

    const subjectIds: Record<string, number> = {};
    for (const sub of subjectsSeed) {
      const res = insertSubject.run(sub[0], sub[1], sub[2], sub[3], sub[4]);
      subjectIds[sub[0]] = Number(res.lastInsertRowid);
    }

    const insertResult = db.prepare(`
      INSERT INTO examination_results
      (student_id, subject_id, semester, exam_session, internal_marks, external_marks, total_marks, grade, grade_points, status, published_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const computeGrade = (total: number): { grade: string; points: number; status: 'PASS' | 'FAIL' } => {
      if (total >= 91) return { grade: 'O', points: 10, status: 'PASS' };
      if (total >= 81) return { grade: 'A+', points: 9, status: 'PASS' };
      if (total >= 71) return { grade: 'A', points: 8, status: 'PASS' };
      if (total >= 61) return { grade: 'B+', points: 7, status: 'PASS' };
      if (total >= 50) return { grade: 'B', points: 6, status: 'PASS' };
      return { grade: 'RA', points: 0, status: 'FAIL' };
    };

    const rawResults: Array<[string, string, number, string, number, number, string]> = [
      // Aarav Sharma - Sem 5 & Sem 6
      ['REG2026CSE001', 'CS3501', 5, 'Nov/Dec 2025', 36, 51, '2025-12-20T10:00:00Z'],
      ['REG2026CSE001', 'CS3502', 5, 'Nov/Dec 2025', 38, 54, '2025-12-20T10:00:00Z'],
      ['REG2026CSE001', 'CS3503', 5, 'Nov/Dec 2025', 35, 49, '2025-12-20T10:00:00Z'],
      ['REG2026CSE001', 'CS3504', 5, 'Nov/Dec 2025', 39, 53, '2025-12-20T10:00:00Z'],
      ['REG2026CSE001', 'CS3601', 6, 'Apr/May 2026', 38, 55, '2026-05-18T09:30:00Z'],
      ['REG2026CSE001', 'CS3602', 6, 'Apr/May 2026', 37, 54, '2026-05-18T09:30:00Z'],
      ['REG2026CSE001', 'CS3603', 6, 'Apr/May 2026', 34, 48, '2026-05-18T09:30:00Z'],
      ['REG2026CSE001', 'CS3604', 6, 'Apr/May 2026', 39, 56, '2026-05-18T09:30:00Z'],
      ['REG2026CSE001', 'CS3605', 6, 'Apr/May 2026', 36, 50, '2026-05-18T09:30:00Z'],

      // Priya Nair - Sem 5 & Sem 6
      ['REG2026CSE002', 'CS3501', 5, 'Nov/Dec 2025', 39, 55, '2025-12-20T10:00:00Z'],
      ['REG2026CSE002', 'CS3502', 5, 'Nov/Dec 2025', 38, 56, '2025-12-20T10:00:00Z'],
      ['REG2026CSE002', 'CS3503', 5, 'Nov/Dec 2025', 37, 54, '2025-12-20T10:00:00Z'],
      ['REG2026CSE002', 'CS3504', 5, 'Nov/Dec 2025', 40, 57, '2025-12-20T10:00:00Z'],
      ['REG2026CSE002', 'CS3601', 6, 'Apr/May 2026', 39, 57, '2026-05-18T09:30:00Z'],
      ['REG2026CSE002', 'CS3602', 6, 'Apr/May 2026', 40, 56, '2026-05-18T09:30:00Z'],
      ['REG2026CSE002', 'CS3603', 6, 'Apr/May 2026', 38, 53, '2026-05-18T09:30:00Z'],
      ['REG2026CSE002', 'CS3604', 6, 'Apr/May 2026', 39, 55, '2026-05-18T09:30:00Z'],
      ['REG2026CSE002', 'CS3605', 6, 'Apr/May 2026', 37, 52, '2026-05-18T09:30:00Z'],

      // Rohan Verma - Sem 6 ECE (includes one re-appear example for realistic academic data)
      ['REG2026ECE014', 'EC3601', 6, 'Apr/May 2026', 33, 46, '2026-05-18T09:30:00Z'],
      ['REG2026ECE014', 'EC3602', 6, 'Apr/May 2026', 36, 50, '2026-05-18T09:30:00Z'],
      ['REG2026ECE014', 'EC3603', 6, 'Apr/May 2026', 24, 21, '2026-05-18T09:30:00Z'],
      ['REG2026ECE014', 'EC3604', 6, 'Apr/May 2026', 34, 48, '2026-05-18T09:30:00Z'],

      // Sneha Kulkarni - Sem 6 IT
      ['REG2026IT008', 'IT3601', 6, 'Apr/May 2026', 37, 52, '2026-05-18T09:30:00Z'],
      ['REG2026IT008', 'IT3602', 6, 'Apr/May 2026', 38, 51, '2026-05-18T09:30:00Z'],
      ['REG2026IT008', 'IT3603', 6, 'Apr/May 2026', 35, 49, '2026-05-18T09:30:00Z'],
      ['REG2026IT008', 'IT3604', 6, 'Apr/May 2026', 36, 53, '2026-05-18T09:30:00Z'],
    ];

    for (const [reg, subCode, sem, session, internal, external, pubAt] of rawResults) {
      const total = internal + external;
      const g = computeGrade(total);
      insertResult.run(
        studentIds[reg],
        subjectIds[subCode],
        sem,
        session,
        internal,
        external,
        total,
        g.grade,
        g.points,
        g.status,
        pubAt
      );
    }
  }
}

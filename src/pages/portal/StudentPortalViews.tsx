import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Printer, RefreshCw, Search } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiError, apiRequest } from '../../services/api';
import { StatusLabel } from '../../components/StatusBadge';
import type { ExamResultRow, StudentProfile } from '../../types';

function useStudentPortalData() {
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [results, setResults] = useState<ExamResultRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; status?: number } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [meRes, resultsRes] = await Promise.all([
        apiRequest<{ student: StudentProfile }>('/api/students/me'),
        apiRequest<{ results: ExamResultRow[] }>('/api/results'),
      ]);
      setStudent(meRes.student);
      setResults(resultsRes.results);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ message: err.message, status: err.status });
      } else {
        setError({ message: 'Failed to load academic records.' });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return { student, results, loading, error, reload: loadData };
}

function OutageFallback({
  error,
  onRetry,
}: {
  error: { message: string; status?: number };
  onRetry: () => void;
}) {
  return (
    <div className="bg-white border border-red-200 rounded-xl p-8 max-w-2xl mx-auto my-8 space-y-4">
      <div className="flex items-center gap-3 text-red-700">
        <AlertTriangle className="w-6 h-6 shrink-0" aria-hidden="true" />
        <h2 className="text-lg font-semibold">
          {error.status === 503
            ? 'HTTP 503 — Result Service Temporarily Unavailable'
            : 'Unable to Load Examination Records'}
        </h2>
      </div>
      <p className="text-sm text-slate-600 leading-relaxed">{error.message}</p>
      <p className="text-xs text-slate-500">
        EXAMGUARD AI monitors this portal continuously. Once automated self-healing completes
        verification, click Retry Connection below to load your verified marksheet.
      </p>
      <div className="flex flex-wrap items-center gap-3 pt-2">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
          <span>Retry Connection</span>
        </button>
        <Link
          to="/admin/simulation"
          className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
        >
          Inspect in EXAMGUARD AI Console
        </Link>
      </div>
    </div>
  );
}

export function StudentDashboardView() {
  const { student, results, loading, error, reload } = useStudentPortalData();

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }
  if (error) {
    return <OutageFallback error={error} onRetry={reload} />;
  }
  if (!student) return null;

  const latestSem = Math.max(...results.map((r) => r.semester), student.current_semester);
  const latestResults = results.filter((r) => r.semester === latestSem);
  const passedCount = latestResults.filter((r) => r.status === 'PASS').length;
  const avgMarks =
    latestResults.length > 0
      ? (latestResults.reduce((s, r) => s + r.total_marks, 0) / latestResults.length).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-blue-700">Student Academic Summary</p>
          <h1 className="text-2xl font-bold text-slate-900 mt-1">{student.full_name}</h1>
          <p className="text-sm text-slate-500 mt-1 font-mono">
            {student.register_number} · {student.department} · Semester {student.current_semester} ·{' '}
            {student.academic_year}
          </p>
        </div>
        <Link
          to="/portal/results"
          className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          View Full Marksheet
        </Link>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Cumulative GPA</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {student.cgpa.toFixed(2)}
          </p>
          <p className="text-xs text-slate-500 mt-1">Scale 10.00</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Latest Session</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            Semester {latestSem}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {latestResults[0]?.exam_session ?? 'Apr/May 2026'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Subjects Cleared</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {passedCount} / {latestResults.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Current semester</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Average Score</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {avgMarks}%
          </p>
          <p className="text-xs text-slate-500 mt-1">Internal + External</p>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            Latest Published Results (Semester {latestSem})
          </h2>
          <span className="text-xs text-slate-500">
            {latestResults[0]?.exam_session ?? 'Current Session'}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Code</th>
                <th className="px-6 py-3">Subject</th>
                <th className="px-6 py-3 text-right">Internal</th>
                <th className="px-6 py-3 text-right">External</th>
                <th className="px-6 py-3 text-right">Total</th>
                <th className="px-6 py-3 text-right">Grade</th>
                <th className="px-6 py-3">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {latestResults.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="px-6 py-3 font-mono text-xs text-slate-700">{row.subject_code}</td>
                  <td className="px-6 py-3 font-medium text-slate-900">{row.subject_name}</td>
                  <td className="px-6 py-3 text-right font-mono tabular-nums">{row.internal_marks}</td>
                  <td className="px-6 py-3 text-right font-mono tabular-nums">{row.external_marks}</td>
                  <td className="px-6 py-3 text-right font-mono font-semibold tabular-nums">
                    {row.total_marks}
                  </td>
                  <td className="px-6 py-3 text-right font-mono font-semibold">{row.grade}</td>
                  <td className="px-6 py-3">
                    <StatusLabel status={row.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function ExaminationResultsView() {
  const { student, results, loading, error, reload } = useStudentPortalData();
  const [search, setSearch] = useState('');
  const [selectedSem, setSelectedSem] = useState<string>('ALL');

  const semesters = useMemo(
    () => Array.from(new Set(results.map((r) => r.semester))).sort((a, b) => b - a),
    [results]
  );

  const filtered = useMemo(() => {
    return results.filter((r) => {
      if (selectedSem !== 'ALL' && r.semester !== Number(selectedSem)) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          r.subject_code.toLowerCase().includes(q) ||
          r.subject_name.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [results, search, selectedSem]);

  if (loading) return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  if (error) return <OutageFallback error={error} onRetry={reload} />;
  if (!student) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Examination Results</h1>
          <p className="text-sm text-slate-500 mt-1">
            Official marksheet for {student.full_name} ({student.register_number})
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Printer className="w-4 h-4" aria-hidden="true" />
          <span>Print Marksheet</span>
        </button>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by subject code or name..."
            className="w-full pl-9 pr-4 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setSelectedSem('ALL')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              selectedSem === 'ALL' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Semesters
          </button>
          {semesters.map((sem) => (
            <button
              key={sem}
              type="button"
              onClick={() => setSelectedSem(String(sem))}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                selectedSem === String(sem)
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sem {sem}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Sem</th>
                <th className="px-6 py-3">Subject Code</th>
                <th className="px-6 py-3">Subject Name</th>
                <th className="px-6 py-3 text-right">Credits</th>
                <th className="px-6 py-3 text-right">Internal (40)</th>
                <th className="px-6 py-3 text-right">External (60)</th>
                <th className="px-6 py-3 text-right">Total (100)</th>
                <th className="px-6 py-3 text-right">Grade</th>
                <th className="px-6 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-6 py-10 text-center text-slate-500">
                    No matching examination results found.
                  </td>
                </tr>
              ) : (
                filtered.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-6 py-3 font-mono tabular-nums text-slate-600">Sem {r.semester}</td>
                    <td className="px-6 py-3 font-mono text-xs text-slate-800">{r.subject_code}</td>
                    <td className="px-6 py-3 font-medium text-slate-900">{r.subject_name}</td>
                    <td className="px-6 py-3 text-right font-mono tabular-nums">{r.credits}</td>
                    <td className="px-6 py-3 text-right font-mono tabular-nums">{r.internal_marks}</td>
                    <td className="px-6 py-3 text-right font-mono tabular-nums">{r.external_marks}</td>
                    <td className="px-6 py-3 text-right font-mono font-semibold tabular-nums">
                      {r.total_marks}
                    </td>
                    <td className="px-6 py-3 text-right font-mono font-semibold">{r.grade}</td>
                    <td className="px-6 py-3">
                      <StatusLabel status={r.status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function SemesterResultsView() {
  const { results, loading, error, reload } = useStudentPortalData();

  if (loading) return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  if (error) return <OutageFallback error={error} onRetry={reload} />;

  const bySemester = new Map<number, ExamResultRow[]>();
  for (const r of results) {
    const list = bySemester.get(r.semester) ?? [];
    list.push(r);
    bySemester.set(r.semester, list);
  }
  const sortedSemesters = Array.from(bySemester.entries()).sort((a, b) => b[0] - a[0]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Semester-Wise Results</h1>
        <p className="text-sm text-slate-500 mt-1">
          Credit-weighted SGPA and pass breakdown across published semesters.
        </p>
      </div>

      <div className="space-y-6">
        {sortedSemesters.map(([sem, rows]) => {
          const totalCredits = rows.reduce((s, r) => s + r.credits, 0);
          const weightedPoints = rows.reduce((s, r) => s + r.grade_points * r.credits, 0);
          const sgpa = totalCredits > 0 ? (weightedPoints / totalCredits).toFixed(2) : '0.00';
          const passed = rows.filter((r) => r.status === 'PASS').length;

          return (
            <div key={sem} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Semester {sem} · {rows[0]?.exam_session}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {passed} of {rows.length} subjects cleared · {totalCredits} total credits
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-xs text-slate-500 block">Semester GPA</span>
                  <span className="text-xl font-bold font-mono tabular-nums text-blue-700">{sgpa}</span>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-2.5">Code</th>
                      <th className="px-6 py-2.5">Subject</th>
                      <th className="px-6 py-2.5 text-right">Total</th>
                      <th className="px-6 py-2.5 text-right">Grade</th>
                      <th className="px-6 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td className="px-6 py-3 font-mono text-xs">{r.subject_code}</td>
                        <td className="px-6 py-3 font-medium">{r.subject_name}</td>
                        <td className="px-6 py-3 text-right font-mono tabular-nums">{r.total_marks}</td>
                        <td className="px-6 py-3 text-right font-mono font-semibold">{r.grade}</td>
                        <td className="px-6 py-3">
                          <StatusLabel status={r.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SubjectMarksView() {
  const { results, loading, error, reload } = useStudentPortalData();

  if (loading) return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  if (error) return <OutageFallback error={error} onRetry={reload} />;

  const chartData = results.map((r) => ({
    code: r.subject_code,
    Internal: r.internal_marks,
    External: r.external_marks,
    Total: r.total_marks,
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Subject-Wise Marks Distribution</h1>
        <p className="text-sm text-slate-500 mt-1">
          Comparison of continuous internal assessment (max 40) and end-semester examination marks (max 60).
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="text-sm font-semibold text-slate-900 mb-4">Internal vs External Score Breakdown</h2>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 10, right: 16, left: 0, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
              <XAxis dataKey="code" tick={{ fontSize: 12, fill: '#475569' }} />
              <YAxis domain={[0, 100]} tick={{ fontSize: 12, fill: '#475569' }} />
              <Tooltip />
              <Bar dataKey="Internal" stackId="a" fill="#2563EB" radius={[0, 0, 0, 0]} />
              <Bar dataKey="External" stackId="a" fill="#6366F1" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

export function GradeGpaView() {
  const { student, results, loading, error, reload } = useStudentPortalData();

  if (loading) return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  if (error) return <OutageFallback error={error} onRetry={reload} />;

  const rubric = [
    { range: '91 – 100', grade: 'O', desc: 'Outstanding', points: 10 },
    { range: '81 – 90', grade: 'A+', desc: 'Excellent', points: 9 },
    { range: '71 – 80', grade: 'A', desc: 'Very Good', points: 8 },
    { range: '61 – 70', grade: 'B+', desc: 'Good', points: 7 },
    { range: '50 – 60', grade: 'B', desc: 'Above Average', points: 6 },
    { range: 'Below 50', grade: 'RA', desc: 'Re-Appear (Fail)', points: 0 },
  ];

  const totalCredits = results.reduce((s, r) => s + r.credits, 0);
  const earnedCredits = results.filter((r) => r.status === 'PASS').reduce((s, r) => s + r.credits, 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Grade & GPA Information</h1>
        <p className="text-sm text-slate-500 mt-1">
          Official 10-point credit-weighted university grading rubric and cumulative standing.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Official CGPA</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {student?.cgpa.toFixed(2) ?? '0.00'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Credits Earned</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {earnedCredits} / {totalCredits}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Academic Standing</p>
          <p className="text-xl font-bold text-emerald-700 mt-2">
            {earnedCredits === totalCredits ? 'Good Standing (All Clear)' : 'Arrears Pending'}
          </p>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">University Grading Scale</h2>
        </div>
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
            <tr>
              <th className="px-6 py-3">Marks Range</th>
              <th className="px-6 py-3">Letter Grade</th>
              <th className="px-6 py-3">Classification</th>
              <th className="px-6 py-3 text-right">Grade Points</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rubric.map((row) => (
              <tr key={row.grade}>
                <td className="px-6 py-3 font-mono tabular-nums">{row.range}</td>
                <td className="px-6 py-3 font-mono font-bold">{row.grade}</td>
                <td className="px-6 py-3">{row.desc}</td>
                <td className="px-6 py-3 text-right font-mono tabular-nums">{row.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function StudentProfileView() {
  const { student, loading, error, reload } = useStudentPortalData();

  if (loading) return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  if (error) return <OutageFallback error={error} onRetry={reload} />;
  if (!student) return null;

  const fields = [
    ['Full Name', student.full_name],
    ['Register Number', student.register_number],
    ['Department', student.department],
    ['Current Semester', `Semester ${student.current_semester}`],
    ['Academic Year', student.academic_year],
    ['Batch', student.batch],
    ['Faculty Advisor', student.advisor],
    ['Institutional Email', student.email],
    ['Cumulative GPA', student.cgpa.toFixed(2)],
  ];

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Student Profile</h1>
        <p className="text-sm text-slate-500 mt-1">
          Verified institutional enrollment details stored in the examination database.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
        {fields.map(([label, val]) => (
          <div key={label} className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="text-sm font-medium text-slate-500">{label}</span>
            <span className="text-sm font-semibold text-slate-900 font-mono">{val}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

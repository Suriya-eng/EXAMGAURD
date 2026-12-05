import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, GraduationCap, Lock, Shield, User } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../services/api';

const DEMO_STUDENTS = [
  { reg: 'REG2026CSE001', name: 'Aarav Sharma', dept: 'CSE · Sem 6' },
  { reg: 'REG2026CSE002', name: 'Priya Nair', dept: 'CSE · Sem 6' },
  { reg: 'REG2026ECE014', name: 'Rohan Verma', dept: 'ECE · Sem 6' },
  { reg: 'REG2026IT008', name: 'Sneha Kulkarni', dept: 'IT · Sem 6' },
];

export function StudentLoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [registerNumber, setRegisterNumber] = useState('REG2026CSE001');
  const [password, setPassword] = useState('Student@2026');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const loggedUser = await login(registerNumber.trim(), password, 'STUDENT');
      if (loggedUser.role === 'STUDENT') {
        navigate('/portal/dashboard');
      } else {
        navigate('/admin/overview');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Please check credentials.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            University Exam Portal
          </span>
          <nav className="hidden sm:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#login-form" className="hover:text-slate-900 whitespace-nowrap shrink-0">
              Student Sign In
            </a>
            <a href="#demo-accounts" className="hover:text-slate-900 whitespace-nowrap shrink-0">
              Sample Accounts
            </a>
            <Link to="/admin/login" className="hover:text-slate-900 whitespace-nowrap shrink-0">
              Operations Console
            </Link>
          </nav>
          <Link
            to="/admin/login"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Shield className="w-3.5 h-3.5" aria-hidden="true" />
            <span>EXAMGUARD AI</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-12 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        <div className="lg:col-span-6 space-y-6 pt-2">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-blue-700">
            <GraduationCap className="w-4 h-4" aria-hidden="true" />
            <span>Office of the Controller of Examinations</span>
          </div>

          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
            Academic Examination Results & Grade Transcript Portal
          </h1>

          <p className="text-base text-slate-600 leading-relaxed max-w-xl">
            Access published semester examination results, subject-wise internal and external mark
            breakdowns, and official SGPA/CGPA summaries protected by automated self-healing
            availability monitoring.
          </p>

          <div id="demo-accounts" className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-sm font-semibold text-slate-900">
                Synthetic Demonstration Student Accounts
              </h2>
              <span className="text-xs font-mono text-slate-500">Password: Student@2026</span>
            </div>
            <div className="divide-y divide-slate-100">
              {DEMO_STUDENTS.map((s) => (
                <div key={s.reg} className="py-2.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{s.name}</p>
                    <p className="text-xs text-slate-500 font-mono">
                      {s.reg} · {s.dept}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRegisterNumber(s.reg);
                      setPassword('Student@2026');
                      setError(null);
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Fill Credentials
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div id="login-form" className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-8">
          <div className="mb-6">
            <h2 className="text-xl font-semibold text-slate-900">Student Portal Sign In</h2>
            <p className="text-sm text-slate-500 mt-1">
              Enter your university register number and password to view published results.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="register-number" className="block text-sm font-medium text-slate-700 mb-1.5">
                Register Number
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  id="register-number"
                  type="text"
                  required
                  value={registerNumber}
                  onChange={(e) => setRegisterNumber(e.target.value)}
                  placeholder="REG2026CSE001"
                  className="w-full pl-10 pr-4 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                />
              </div>
            </div>

            <div>
              <label htmlFor="student-password" className="block text-sm font-medium text-slate-700 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  id="student-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full pl-10 pr-4 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
            >
              <span>{loading ? 'Verifying Credentials...' : 'View Examination Results'}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>Are you an infrastructure administrator?</span>
            <Link to="/admin/login" className="font-semibold text-blue-700 hover:underline">
              Open EXAMGUARD AI Console
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}

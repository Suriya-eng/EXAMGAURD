import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Lock, Mail, ShieldCheck, User } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ApiError, apiRequest } from '../../services/api';

export function AdminLoginPage() {
  const { login, bootstrapAdmin } = useAuth();
  const navigate = useNavigate();

  const [checkingStatus, setCheckingStatus] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // First-run bootstrap fields
  const [username, setUsername] = useState('admin');
  const [email, setEmail] = useState('admin@examguard.local');
  const [fullName, setFullName] = useState('Chief Site Reliability Engineer');
  const [setupPassword, setSetupPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{ adminClaimed: boolean; usesEnvPasscode: boolean }>('/api/auth/admin-status')
      .then((res) => {
        if (!active) return;
        setNeedsBootstrap(!res.adminClaimed && !res.usesEnvPasscode);
      })
      .catch(() => {
        if (active) setNeedsBootstrap(false);
      })
      .finally(() => {
        if (active) setCheckingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await login(identifier.trim(), password, 'ADMIN');
      navigate('/admin/overview');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await bootstrapAdmin({
        username: username.trim(),
        email: email.trim(),
        password: setupPassword,
        fullName: fullName.trim(),
      });
      navigate('/admin/overview');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to initialize admin account.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070D19] text-slate-100 flex flex-col">
      <header className="bg-[#0F172A] border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <ShieldCheck className="w-5 h-5 text-blue-400" aria-hidden="true" />
            <span className="text-lg font-bold tracking-tight text-white">EXAMGUARD AI</span>
          </div>
          <nav className="hidden sm:flex items-center gap-6 text-sm text-slate-400">
            <Link to="/portal/login" className="hover:text-white whitespace-nowrap shrink-0">
              Student Result Portal
            </Link>
          </nav>
          <Link
            to="/portal/login"
            className="px-4 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Student Portal
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-md bg-[#0F172A] border border-slate-800 rounded-xl p-8">
          {checkingStatus ? (
            <div className="h-48 animate-pulse bg-slate-800/40 rounded-lg" />
          ) : needsBootstrap ? (
            <>
              <div className="mb-6">
                <p className="text-xs font-semibold text-blue-400">First-Run Platform Setup</p>
                <h1 className="text-xl font-bold text-white mt-1">
                  Initialize Administrator Account
                </h1>
                <p className="text-sm text-slate-400 mt-1.5 leading-relaxed">
                  Create the primary administrator credentials to secure EXAMGUARD AI operations,
                  recovery approvals, and fault simulation controls.
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 rounded-lg bg-red-950/50 border border-red-800/70 text-sm text-red-300"
                >
                  {error}
                </div>
              )}

              <form onSubmit={handleBootstrap} className="space-y-4">
                <div>
                  <label htmlFor="admin-fullname" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Full Name
                  </label>
                  <input
                    id="admin-fullname"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#070D19] border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label htmlFor="admin-username" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Operator Username
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="admin-username"
                      type="text"
                      required
                      minLength={3}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 text-sm font-mono bg-[#070D19] border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="admin-email" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Administrator Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="admin-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 text-sm bg-[#070D19] border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="admin-setup-pw" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Administrator Password (min 8 chars)
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="admin-setup-pw"
                      type="password"
                      required
                      minLength={8}
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      placeholder="Choose a strong password"
                      className="w-full pl-10 pr-4 py-2.5 text-sm bg-[#070D19] border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  <span>{loading ? 'Claiming Admin Account...' : 'Create Administrator & Enter Console'}</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            </>
          ) : (
            <>
              <div className="mb-6">
                <p className="text-xs font-semibold text-blue-400">Autonomous Operations Platform</p>
                <h1 className="text-xl font-bold text-white mt-1">Administrator Sign In</h1>
                <p className="text-sm text-slate-400 mt-1">
                  Detect. Diagnose. Recover. Verify. Sign in with an ADMIN or SYSTEM_OPERATOR account.
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 rounded-lg bg-red-950/50 border border-red-800/70 text-sm text-red-300"
                >
                  {error}
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label htmlFor="admin-login-id" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Username or Email
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="admin-login-id"
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="admin"
                      className="w-full pl-10 pr-4 py-2.5 text-sm font-mono bg-[#070D19] border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="admin-login-pw" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="admin-login-pw"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter password"
                      className="w-full pl-10 pr-4 py-2.5 text-sm bg-[#070D19] border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  <span>{loading ? 'Authenticating...' : 'Sign In to Operations Console'}</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

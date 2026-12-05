import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { PortalLayout } from './layouts/PortalLayout';
import { AdminLayout } from './layouts/AdminLayout';
import { StudentLoginPage } from './pages/portal/StudentLoginPage';
import {
  ExaminationResultsView,
  GradeGpaView,
  SemesterResultsView,
  StudentDashboardView,
  StudentProfileView,
  SubjectMarksView,
} from './pages/portal/StudentPortalViews';
import { AdminLoginPage } from './pages/admin/AdminLoginPage';
import { AdminOverviewPage, LiveMonitoringPage } from './pages/admin/AdminOverviewPage';
import {
  AiRootCausePage,
  IncidentDetailPage,
  IncidentsPage,
} from './pages/admin/IncidentsAndAiPages';
import {
  RecoveryHistoryPage,
  SelfHealingOperationsPage,
  SimulationPage,
} from './pages/admin/RecoveryAndSimulationPages';
import {
  AuditLogsPage,
  SettingsPage,
  SystemBlueprintPage,
} from './pages/admin/AuditSettingsBlueprintPages';

function RequireStudentAuth({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (!user) {
    return <Navigate to="/portal/login" replace />;
  }
  return <>{children}</>;
}

function RequireAdminAuth({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (!user) {
    return <Navigate to="/admin/login" replace />;
  }
  if (user.role === 'STUDENT') {
    return <Navigate to="/portal/dashboard" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Navigate to="/portal/login" replace />} />
          <Route path="/portal/login" element={<StudentLoginPage />} />

          <Route
            path="/portal"
            element={
              <RequireStudentAuth>
                <PortalLayout />
              </RequireStudentAuth>
            }
          >
            <Route index element={<Navigate to="/portal/dashboard" replace />} />
            <Route path="dashboard" element={<StudentDashboardView />} />
            <Route path="results" element={<ExaminationResultsView />} />
            <Route path="semesters" element={<SemesterResultsView />} />
            <Route path="marks" element={<SubjectMarksView />} />
            <Route path="gpa" element={<GradeGpaView />} />
            <Route path="profile" element={<StudentProfileView />} />
          </Route>

          <Route path="/admin/login" element={<AdminLoginPage />} />

          <Route
            path="/admin"
            element={
              <RequireAdminAuth>
                <AdminLayout />
              </RequireAdminAuth>
            }
          >
            <Route index element={<Navigate to="/admin/overview" replace />} />
            <Route path="overview" element={<AdminOverviewPage />} />
            <Route path="monitoring" element={<LiveMonitoringPage />} />
            <Route path="incidents" element={<IncidentsPage />} />
            <Route path="incidents/:incidentId" element={<IncidentDetailPage />} />
            <Route path="ai-analysis" element={<AiRootCausePage />} />
            <Route path="self-healing" element={<SelfHealingOperationsPage />} />
            <Route path="simulation" element={<SimulationPage />} />
            <Route path="recovery-history" element={<RecoveryHistoryPage />} />
            <Route path="audit-logs" element={<AuditLogsPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="blueprint" element={<SystemBlueprintPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/portal/login" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

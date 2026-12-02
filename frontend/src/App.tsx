import { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./auth";
import Layout from "./components/Layout";
import { NotificationProvider } from "./notifications";
import BugForm from "./pages/BugForm";
import Bugs from "./pages/Bugs";
import Calendar from "./pages/Calendar";
import Dashboard from "./pages/Dashboard";
import Departments from "./pages/Departments";
import EmployeeForm from "./pages/EmployeeForm";
import EmployeeProfile from "./pages/EmployeeProfile";
import Employees from "./pages/Employees";
import IssueDetail from "./pages/IssueDetail";
import Issues from "./pages/Issues";
import Login from "./pages/Login";
import NotificationSettings from "./pages/NotificationSettings";
import Notifications from "./pages/Notifications";
import Leave from "./pages/Leave";
import ProjectBoard from "./pages/ProjectBoard";
import Projects from "./pages/Projects";
import Reports from "./pages/Reports";
import CompanyOverview from "./pages/CompanyOverview";
import SetPassword from "./pages/SetPassword";
import TimeTracking from "./pages/TimeTracking";
import Workload from "./pages/Workload";
import Workspace from "./pages/Workspace";

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading)
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-brand-100 border-t-brand-600" />
      </div>
    );
  if (!user) return <Navigate to="/login" state={{ from: location.pathname + location.search }} replace />;
  return <NotificationProvider>{children}</NotificationProvider>;
}

type Perms = NonNullable<ReturnType<typeof useAuth>["user"]>["permissions"];

/**
 * Route-level check so a typed-in URL can't open a page the role has no use for.
 * The API enforces the real rules; this only keeps people out of dead ends.
 */
function Allow({ when, children }: { when: (p: Perms) => boolean; children: ReactNode }) {
  const { user } = useAuth();
  return user && when(user.permissions) ? <>{children}</> : <Navigate to="/dashboard" replace />;
}

function Profile() {
  const { user } = useAuth();
  return user?.employee_id ? <Navigate to={`/employees/${user.employee_id}`} replace /> : <Navigate to="/employees" replace />;
}

/** Where "/" (and so the post-login redirect) lands: developers go straight to their own work. */
function Home() {
  const { user } = useAuth();
  const to = user?.role === "developer" ? "/workspace" : user?.role === "super_admin" ? "/overview" : "/dashboard";
  return <Navigate to={to} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/set-password" element={<SetPassword />} />
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route index element={<Home />} />
        <Route path="workspace" element={<Allow when={(p) => p.work_on_issues}><Workspace /></Allow>} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:id" element={<ProjectBoard />} />
        <Route path="issues" element={<Issues />} />
        <Route path="issues/:id" element={<IssueDetail />} />
        <Route path="bugs" element={<Bugs />} />
        <Route path="bugs/new" element={<Allow when={(p) => p.work_on_issues}><BugForm /></Allow>} />
        <Route path="overview" element={<Allow when={(p) => p.view_company_overview}><CompanyOverview /></Allow>} />
        <Route path="workload" element={<Allow when={(p) => p.view_workload}><Workload /></Allow>} />
        <Route path="employees" element={<Employees />} />
        <Route path="employees/new" element={<Allow when={(p) => p.manage_employees}><EmployeeForm /></Allow>} />
        <Route path="employees/:id" element={<EmployeeProfile />} />
        <Route path="employees/:id/edit" element={<Allow when={(p) => p.manage_employees}><EmployeeForm /></Allow>} />
        <Route path="departments" element={<Departments />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="settings/notifications" element={<NotificationSettings />} />
        <Route path="profile" element={<Profile />} />
        <Route path="time" element={<Allow when={(p) => p.log_time || p.view_team_time}><TimeTracking /></Allow>} />
        <Route path="leave" element={<Leave />} />
        <Route path="reports" element={<Allow when={(p) => p.reports.length > 0}><Reports /></Allow>} />
        <Route path="calendar" element={<Calendar />} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
    </Routes>
  );
}

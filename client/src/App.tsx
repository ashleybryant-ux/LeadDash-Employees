import React from "react";
import { isEmbed } from "./ld/embed";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Redirect, Route, Switch } from "wouter";
import { Loader2 } from "lucide-react";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { TabBadge } from "./ld/TabBadge";
import { TenantProvider, useTenant } from "./contexts/TenantContext";
import { useTheme } from "./ld/theme";
import { useAuth } from "./_core/hooks/useAuth";
import SignIn from "./pages/SignIn";
import ChatPage from "./ld/ChatPage";
import TeamChatPage from "./ld/TeamChat";
import TeamSearchPage from "./ld/team/Search";
import TeamViewPage from "./ld/team/Views";
import SlackImportPage from "./ld/team/Import";
import Approvals from "./ld/pages/Approvals";
import Huddle from "./ld/pages/Huddle";
import Bench from "./ld/pages/Bench";
import Activity from "./ld/pages/Activity";
import Tasks from "./ld/pages/Tasks";
import Calendar from "./ld/pages/Calendar";
import Goals from "./ld/pages/Goals";
import Training from "./ld/training/Training";
import TrainingLesson from "./ld/training/Lesson";
import TrainingReport from "./ld/training/Report";
import TrainingEdit from "./ld/training/CourseEdit";
import Projects from "./ld/pages/Projects";
import Brain from "./ld/pages/Brain";
import Workspace from "./ld/pages/Workspace";
import Integrations from "./ld/pages/Integrations";
import Team from "./ld/pages/Team";
import Account from "./ld/pages/Account";
import More from "./ld/pages/More";
import Handbook from "./ld/pages/Handbook";
import SopPage from "./ld/sops/SopPage";
import BaseInstructions from "./ld/pages/BaseInstructions";
import Welcome from "./ld/pages/Welcome";
import Setup from "./ld/pages/Setup";
import { Rail, Switcher } from "./ld/ui";
import Notices from "./ld/Notices";
import "./ld/theme.css";
import { useEffect } from "react";

function NoWorkspace() {
  const { user } = useAuth();
  return (
    <div className="ld">
      <Rail active="chats" />
      <main className="ld-main" style={{ maxWidth: 560 }}>
        <h1 className="ld-h1">No workspace yet</h1>
        <p className="ld-body">
          {user?.role === "admin" ? "Create the first workspace to get your employees." : "Ask your workspace owner to add you."}
        </p>
        {user?.role === "admin" && <Switcher onClose={() => {}} />}
      </main>
    </div>
  );
}

function Router() {
  const { organizations, isLoading, currentOrg, chatOnly, currentOrgId, switchOrganization } = useTenant();
  // Opened from LeadDash EHR with ?org=<id>: that workspace, not the one last used.
  // It is used once and then taken out of the address, so picking another workspace afterwards stays picked.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const wanted = Number(q.get("org") || 0);
    if (!wanted || !organizations.length) return;
    if (wanted !== currentOrgId && organizations.some((o) => o.id === wanted)) switchOrganization(wanted);
    q.delete("org");
    const rest = q.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
  }, [organizations, currentOrgId, switchOrganization]);
  if (isLoading) return <Spinner />;
  if (organizations.length === 0) return <NoWorkspace />;
  // A guest on shared Projects lists sees those lists and nothing else.
  if ((currentOrg as { guest?: boolean } | null)?.guest)
    return (
      <Switch>
        <Route path="/projects" component={Projects} />
        <Route>{() => <Redirect to="/projects" />}</Route>
      </Switch>
    );
  // Team chat only: the channels and direct messages, the Team page and their account.
  if (chatOnly)
    return (
      <Switch>
        {/* Practice staff let into Projects and tasks from LeadDash EHR (2026-12-24): Project Management in the frame, and only there. The server refuses anyone not on the practice's list. */}
        {isEmbed() && <Route path="/projects" component={Projects} />}
        <Route path="/chats" component={ChatPage} />
        <Route path="/chats/team/:channel" component={TeamChatPage} />
        <Route path="/chats/search" component={TeamSearchPage} />
        <Route path="/chats/view/:kind" component={TeamViewPage} />
        <Route path="/team" component={Team} />
        <Route path="/account" component={Account} />
        <Route>{() => <Redirect to="/chats" />}</Route>
      </Switch>
    );
  return (
    <Switch>
      <Route path="/">{() => <Redirect to="/chats" />}</Route>
      <Route path="/chats" component={ChatPage} />
      <Route path="/chats/team/:channel" component={TeamChatPage} />
      <Route path="/chats/search" component={TeamSearchPage} />
      <Route path="/chats/view/:kind" component={TeamViewPage} />
      <Route path="/chats/import-slack" component={SlackImportPage} />
      <Route path="/chats/e/:id/:tab?" component={ChatPage} />
      <Route path="/chats/:kind/app/:appId/:view?" component={ChatPage} />
      <Route path="/chats/:kind/:tab?" component={ChatPage} />
      <Route path="/calendar" component={Calendar} />
      <Route path="/goals" component={Goals} />
      <Route path="/training" component={Training} />
      <Route path="/training/lesson/:id" component={TrainingLesson} />
      <Route path="/training/report/:id" component={TrainingReport} />
      <Route path="/training/edit/:id" component={TrainingEdit} />
      <Route path="/projects" component={Projects} />
      <Route path="/huddle" component={Huddle} />
      <Route path="/bench" component={Bench} />
      <Route path="/bench/:kind" component={Bench} />
      <Route path="/activity" component={Activity} />
      <Route path="/approvals" component={Approvals} />
      <Route path="/tasks" component={Tasks} />
      <Route path="/brain" component={Brain} />
      <Route path="/content-studio" component={EmployeesStudio} />
      <Route path="/workspace" component={Workspace} />
      <Route path="/integrations" component={Integrations} />
      <Route path="/team" component={Team} />
      <Route path="/account" component={Account} />
      <Route path="/more" component={More} />
      <Route path="/handbook" component={Handbook} />
      <Route path="/handbook/sop/:id" component={SopPage} />
      <Route path="/base" component={BaseInstructions} />
      <Route path="/welcome" component={Welcome} />
      <Route path="/setup" component={Setup} />
      <Route>{() => <Redirect to="/chats" />}</Route>
    </Switch>
  );
}

function Spinner() {
  return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: "#f8fafb" }}>
      <Loader2 className="h-6 w-6 animate-spin" aria-label="Loading" />
    </div>
  );
}

/** Nothing inside the app loads until the person has signed in. */
function Gate() {
  const { user, loading } = useAuth();
  useTheme();
  if (loading) return <Spinner />;
  if (!user) return <SignIn />;
  return (
    <TenantProvider>
      {user.reviewer && <ReviewBar />}
      <Router />
      <Notices />
      <TabBadge />
    </TenantProvider>
  );
}

/** Shown across the top while the Google or Meta app reviewer is signed in. */
function ReviewBar() {
  const { organizations } = useTenant();
  useEffect(() => {
    document.documentElement.classList.add("ld-review");
    return () => document.documentElement.classList.remove("ld-review");
  }, []);
  return (
    <div className="ld-reviewbar" role="status">
      <span>Review account · {organizations[0]?.name ?? "Demo practice"}</span>
      <span className="ld-reviewbar-note">Sample data. No real clients.</span>
    </div>
  );
}

/**
 * After a deploy, an open tab is still running the old screens. It checks the server's build every two
 * minutes and when the tab comes back into view, and offers a refresh when it changed.
 */
function NewVersionBar() {
  const [stale, setStale] = React.useState(false);
  React.useEffect(() => {
    let first: string | null = null;
    let stop = false;
    const check = async () => {
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        const { version } = (await r.json()) as { version?: string };
        if (!version || stop) return;
        if (first === null) first = version;
        else if (version !== first) setStale(true);
      } catch {
        /* offline: try again later */
      }
    };
    void check();
    const t = window.setInterval(check, 120_000);
    const onShow = () => document.visibilityState === "visible" && void check();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stop = true;
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
  if (!stale) return null;
  return (
    <div className="ld-newver" role="status">
      <span>A new version of LeadDash Employees is ready.</span>
      <button type="button" className="ld-btn p sm" style={{ width: 90 }} onClick={() => window.location.reload()}>Refresh</button>
    </div>
  );
}

const StudioApp = React.lazy(() => import("./ld/studio/StudioApp"));
/* Content Studio inside the Employees app, with the Employees sidebar (2026-12-21). */
const EmployeesStudioPage = React.lazy(() => import("./ld/studio/EmployeesStudio"));
const EmployeesStudio = () => <React.Suspense fallback={<Spinner />}><EmployeesStudioPage /></React.Suspense>;

export default function App() {
  /* Content Studio (/studio) is for LeadDash Growth members, with its own sign-in: not the Employees app. */
  if (window.location.pathname === "/studio" || window.location.pathname.startsWith("/studio/")) {
    return (
      <ErrorBoundary>
        <React.Suspense fallback={<Spinner />}>
          <StudioApp />
        </React.Suspense>
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <TooltipProvider>
          <Toaster position="top-right" richColors />
          <NewVersionBar />
          <Gate />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

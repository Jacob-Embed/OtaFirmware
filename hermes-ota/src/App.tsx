import { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DashboardLayout } from "@/components/DashboardLayout";
import Dashboard from "./pages/Dashboard";
import Connect from "./pages/Connect";
import SendData from "./pages/SendData";
import Logs from "./pages/Logs";
import CrefMessages from "./pages/CrefMessages";
import SettingsPage from "./pages/SettingsPage";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import NotFound from "./pages/NotFound";
import { TcpProvider } from "./contexts/TcpContext";
import { BoardProvider } from "./contexts/BoardContext";
import { HermesProvider, useHermes } from "./contexts/HermesContext";
import { OtaPushProvider } from "./contexts/OtaPushContext";
import { SequenceProvider } from "./contexts/SequenceContext";
import { canAccessPath } from "./lib/roles";
import BoardControl from "./pages/BoardControl";
import BoardConfig from "./pages/BoardConfig";
import SequenceControl from "./pages/SequenceControl";
import TimingConfig from "./pages/TimingConfig";
import Provisioning from "./pages/Provisioning";
import CanOta from "./pages/CanOta";
import Alarms from "./pages/Alarms";

const queryClient = new QueryClient();

function RequireAuth({ children }: { children: ReactNode }) {
  const { token, user } = useHermes();
  const location = useLocation();
  if (!token) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  // Route-level role gating — the sidebar already hides links a role can't
  // use, but that alone wouldn't stop someone typing the URL directly.
  if (!canAccessPath(user?.role, location.pathname)) {
    return <Navigate to="/" replace />;
  }
  return <DashboardLayout>{children}</DashboardLayout>;
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <HermesProvider>
      <TcpProvider>
        <BoardProvider>
          <OtaPushProvider>
          <SequenceProvider>
            <TooltipProvider>
              <Sonner />
              <BrowserRouter>
                <Routes>
                  <Route path="/login" element={<Login />} />
                  <Route path="/signup" element={<Signup />} />
                  <Route
                    path="/*"
                    element={
                      <RequireAuth>
                        <Routes>
                          <Route path="/" element={<Dashboard />} />
                          <Route path="/connect" element={<Connect />} />
                          <Route path="/board-control" element={<BoardControl />} />
                          <Route path="/board-config" element={<BoardConfig />} />
                          <Route path="/send-data" element={<SendData />} />
                          <Route path="/logs" element={<Logs />} />
                          <Route path="/board-logs" element={<CrefMessages />} />
                          <Route path="/settings" element={<SettingsPage />} />
                          <Route path="/sequence" element={<SequenceControl />} />
                          <Route path="/timing" element={<TimingConfig />} />
                          <Route path="/provisioning" element={<Provisioning />} />
                          <Route path="/ota" element={<CanOta />} />
                          <Route path="/alarms" element={<Alarms />} />
                          <Route path="*" element={<NotFound />} />
                        </Routes>
                      </RequireAuth>
                    }
                  />
                </Routes>
              </BrowserRouter>
            </TooltipProvider>
          </SequenceProvider>
          </OtaPushProvider>
        </BoardProvider>
      </TcpProvider>
    </HermesProvider>
  </QueryClientProvider>
);

export default App;

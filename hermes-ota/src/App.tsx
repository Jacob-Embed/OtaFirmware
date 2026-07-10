import { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DashboardLayout } from "@/components/DashboardLayout";
import Dashboard from "./pages/Dashboard";
import Connect from "./pages/Connect";
import SendData from "./pages/SendData";
import ServerMonitor from "./pages/ServerMonitor";
import Logs from "./pages/Logs";
import CrefMessages from "./pages/CrefMessages";
import SettingsPage from "./pages/SettingsPage";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import NotFound from "./pages/NotFound";
import { TcpProvider } from "./contexts/TcpContext";
import { BoardProvider } from "./contexts/BoardContext";
import { HermesProvider, useHermes } from "./contexts/HermesContext";
import BoardControl from "./pages/BoardControl";
import BoardConfig from "./pages/BoardConfig";
import HermesOta from "./pages/HermesOta";
import SequenceControl from "./pages/SequenceControl";
import TimingConfig from "./pages/TimingConfig";
import Provisioning from "./pages/Provisioning";
import CanOta from "./pages/CanOta";

const queryClient = new QueryClient();

function RequireAuth({ children }: { children: ReactNode }) {
  const { token } = useHermes();
  const location = useLocation();
  if (!token) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  return <DashboardLayout>{children}</DashboardLayout>;
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <HermesProvider>
      <TcpProvider>
        <BoardProvider>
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
                        <Route path="/server-monitor" element={<ServerMonitor />} />
                        <Route path="/logs" element={<Logs />} />
                        <Route path="/board-logs" element={<CrefMessages />} />
                        <Route path="/settings" element={<SettingsPage />} />
                        <Route path="/ota" element={<HermesOta />} />
                        <Route path="/sequence" element={<SequenceControl />} />
                        <Route path="/timing" element={<TimingConfig />} />
                        <Route path="/provisioning" element={<Provisioning />} />
                        <Route path="/can-ota" element={<CanOta />} />
                        <Route path="*" element={<NotFound />} />
                      </Routes>
                    </RequireAuth>
                  }
                />
              </Routes>
            </BrowserRouter>
          </TooltipProvider>
        </BoardProvider>
      </TcpProvider>
    </HermesProvider>
  </QueryClientProvider>
);

export default App;

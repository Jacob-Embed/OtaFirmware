import {
  LayoutDashboard,
  Plug,
  Send,
  Server,
  ScrollText,
  Settings,
  Radio,
  ToggleLeft,
  SlidersHorizontal,
  Activity,
  Usb,
  UploadCloud,
  ListChecks,
  Timer,
  ScanLine,
  Cpu,
} from "lucide-react";
import { NavLink } from "@/components/NavLink";
import { useLocation } from "react-router-dom";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarHeader,
  SidebarFooter,
  useSidebar,
} from "@/components/ui/sidebar";
import { useTcpStream } from "@/hooks/useTcpStream";
import { useHermes } from "@/contexts/HermesContext";
import { formatEndpoint } from "@/contexts/TcpContext";

const mainItems = [
  { title: "Dashboard", url: "/", icon: LayoutDashboard },
  { title: "Connect", url: "/connect", icon: Plug },
];

const controlItems = [
  { title: "Sequence", url: "/sequence", icon: ListChecks },
  { title: "Timing", url: "/timing", icon: Timer },
  { title: "Board Control", url: "/board-control", icon: ToggleLeft },
  { title: "Board Configuration", url: "/board-config", icon: SlidersHorizontal },
  { title: "Provisioning", url: "/provisioning", icon: ScanLine },
  { title: "Send Data", url: "/send-data", icon: Send },
];

const monitorItems = [
  { title: "Server Monitor", url: "/server-monitor", icon: Server },
  { title: "Logs", url: "/logs", icon: ScrollText },
];

const firmwareItems = [
  { title: "OTA", url: "/ota", icon: UploadCloud },
  { title: "CAN OTA", url: "/can-ota", icon: Cpu },
];

export function AppSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const location = useLocation();
  const { status, activeEndpoint } = useTcpStream();
  const hermes = useHermes();

  const isConnected = status.includes("Streaming") || status.includes("CONNECTED") || status.includes("ACTIVE");
  const isUsbCan = activeEndpoint?.protocol === "usb-can";

  const renderGroup = (label: string, items: typeof mainItems) => (
    <SidebarGroup>
      <SidebarGroupLabel className="text-[9px] uppercase tracking-widest opacity-50">{label}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((item) => (
            <SidebarMenuItem key={item.title}>
              <SidebarMenuButton asChild>
                <NavLink
                  to={item.url}
                  end={item.url === "/"}
                  className="hover:bg-accent/50 transition-colors"
                  activeClassName="bg-primary/10 text-primary font-medium"
                >
                  <item.icon className="mr-2 h-4 w-4 shrink-0" />
                  {!collapsed && <span>{item.title}</span>}
                </NavLink>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="p-4">
        <div className="flex items-center gap-2">
          <Radio className="h-6 w-6 text-primary shrink-0" />
          {!collapsed && (
            <div className="leading-tight">
              <div className="font-bold text-lg tracking-tight">Hermes</div>
              <div className="text-[10px] text-muted-foreground -mt-0.5">MQTT · Ethernet · OTA</div>
            </div>
          )}
        </div>
      </SidebarHeader>
      <SidebarContent>
        {renderGroup("Main", mainItems)}
        {renderGroup("Control", controlItems)}
        {renderGroup("Monitor", monitorItems)}
        {renderGroup("Firmware", firmwareItems)}
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild>
                  <NavLink to="/settings" className="hover:bg-accent/50 transition-colors" activeClassName="bg-primary/10 text-primary font-medium">
                    <Settings className="mr-2 h-4 w-4 shrink-0" />
                    {!collapsed && <span>Settings</span>}
                  </NavLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      {!collapsed && (
        <SidebarFooter className="p-3 border-t border-border/20 space-y-1">
          {/* Backend + broker — these are what actually drive the fleet view */}
          <div className="flex items-center gap-2 text-[10px]">
            <span className={`h-2 w-2 rounded-full shrink-0 ${hermes.connected ? "bg-green-400 animate-pulse" : "bg-red-400"}`} />
            <span className={`font-mono ${hermes.connected ? "text-green-400" : "text-red-400"}`}>
              backend {hermes.connected ? "live" : "down"}
            </span>
            <span className="text-muted-foreground ml-auto">
              broker {hermes.brokerState}
            </span>
          </div>
          <div className="text-[10px] text-muted-foreground font-mono">
            fleet · {hermes.boards.filter((b: { online: boolean }) => b.online).length}/{hermes.boards.length} online
          </div>
          {/* Legacy CAN bus bridge (only shows if user opens it from /connect) */}
          {isConnected && (
            <div className="flex items-center gap-2 text-[10px] pt-1 border-t border-border/10">
              {isUsbCan ? <Usb className="h-3 w-3 text-amber-400" /> : <Activity className="h-3 w-3 text-amber-400" />}
              <span className="text-amber-400 font-mono truncate">
                bus: {formatEndpoint(activeEndpoint)}
              </span>
            </div>
          )}
        </SidebarFooter>
      )}
    </Sidebar>
  );
}

import {
  LayoutDashboard,
  Plug,
  Send,
  ScrollText,
  Settings,
  ToggleLeft,
  SlidersHorizontal,
  ListChecks,
  Timer,
  ScanLine,
  Cpu,
  Bell,
} from "lucide-react";
import { NavLink } from "@/components/NavLink";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarHeader,
  SidebarFooter,
  useSidebar,
} from "@/components/ui/sidebar";
import { useBoards } from "@/contexts/BoardContext";
import { useHermes } from "@/contexts/HermesContext";
import { canAccessPath } from "@/lib/roles";

const navItems = [
  { title: "Dashboard", url: "/", icon: LayoutDashboard },
  { title: "Connect", url: "/connect", icon: Plug },
  { title: "Sequence", url: "/sequence", icon: ListChecks },
  { title: "Timing", url: "/timing", icon: Timer },
  { title: "Board Control", url: "/board-control", icon: ToggleLeft },
  { title: "Board Configuration", url: "/board-config", icon: SlidersHorizontal },
  { title: "Provisioning", url: "/provisioning", icon: ScanLine },
  { title: "Send Data", url: "/send-data", icon: Send },
  { title: "Logs", url: "/logs", icon: ScrollText },
  { title: "OTA", url: "/ota", icon: Cpu },
  { title: "Settings", url: "/settings", icon: Settings },
];

export function AppSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const { alarms, acknowledgedAlarmIds } = useBoards();
  const { user } = useHermes();
  const activeAlarmCount = alarms.filter((a) => !acknowledgedAlarmIds.includes(a.id)).length;
  const visibleNavItems = navItems.filter((item) => canAccessPath(user?.role, item.url));

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="p-4">
        <div className="flex items-center gap-2">
          <img src="/logo.jpg" alt="Embed I/O Monitoring" className="h-8 w-8 rounded shrink-0" />
          {!collapsed && (
            <div className="leading-tight">
              <div className="font-bold text-lg tracking-tight">Embed I/O Monitoring</div>
              <div className="text-[10px] text-sidebar-foreground/60 -mt-0.5">CAN · OTA</div>
            </div>
          )}
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {visibleNavItems.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton asChild>
                    <NavLink
                      to={item.url}
                      end={item.url === "/"}
                      className="hover:bg-sidebar-accent/50 transition-colors"
                      activeClassName="bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                    >
                      <item.icon className="mr-2 h-4 w-4 shrink-0" />
                      {!collapsed && <span>{item.title}</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
              <SidebarMenuItem>
                <SidebarMenuButton asChild>
                  <NavLink to="/alarms" className="hover:bg-sidebar-accent/50 transition-colors relative" activeClassName="bg-sidebar-accent text-sidebar-accent-foreground font-medium">
                    <Bell className="mr-2 h-4 w-4 shrink-0" />
                    {!collapsed && <span>Alarms</span>}
                    {activeAlarmCount > 0 && (
                      <span className={`flex items-center justify-center h-4 min-w-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold ${collapsed ? "absolute -top-0.5 -right-0.5" : "ml-auto"}`}>
                        {activeAlarmCount}
                      </span>
                    )}
                  </NavLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      {!collapsed && (
        <SidebarFooter className="p-3 border-t border-sidebar-border">
          <p className="text-[10px] text-sidebar-foreground/50 text-center">© 2026 Embedsquare Solutions</p>
        </SidebarFooter>
      )}
    </Sidebar>
  );
}

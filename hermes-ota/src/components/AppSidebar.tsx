import {
  UploadCloud,
  Settings,
} from "lucide-react";
import { NavLink } from "@/components/NavLink";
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
import { useHermes } from "@/contexts/HermesContext";
import logo from "@/assets/hermes-logo.svg";

const mainItems = [
  { title: "OTA", url: "/", icon: UploadCloud },
];

export function AppSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const hermes = useHermes();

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
          <img src={logo} alt="Hermes" className="h-7 w-7 shrink-0" />
          {!collapsed && (
            <div className="leading-tight">
              <div className="font-bold text-lg tracking-tight">Hermes OTA</div>
              <div className="text-[10px] text-muted-foreground -mt-0.5">MQTT · HTTP · TCP · CAN · USB · UART</div>
            </div>
          )}
        </div>
      </SidebarHeader>
      <SidebarContent>
        {renderGroup("Main", mainItems)}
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
        </SidebarFooter>
      )}
    </Sidebar>
  );
}

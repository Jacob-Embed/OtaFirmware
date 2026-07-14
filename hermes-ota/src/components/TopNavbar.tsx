import { useNavigate } from "react-router-dom";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Bell, LogOut, ShieldAlert, Wifi } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useHermes } from "@/contexts/HermesContext";
import { useBoards } from "@/contexts/BoardContext";
import { toast } from "sonner";

function initials(username: string) {
  return username.slice(0, 2).toUpperCase();
}

export function TopNavbar() {
  const { user, logout } = useHermes();
  const { alarms, acknowledgedAlarmIds } = useBoards();
  const activeAlarms = alarms.filter((a) => !acknowledgedAlarmIds.includes(a.id));
  const navigate = useNavigate();

  const onLogout = async () => {
    try {
      await logout();
    } finally {
      toast.info("Signed out");
      navigate("/login", { replace: true });
    }
  };

  return (
    <header className="h-14 border-b border-border flex items-center justify-between px-4 bg-card/50 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <SidebarTrigger />
        <div className="flex items-center gap-2">
          <Wifi className="h-4 w-4 text-success" />
          <Badge variant="outline" className="text-xs border-success/30 text-success">
            System Online
          </Badge>
        </div>
      </div>
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="relative p-2 rounded-md hover:bg-accent transition-colors">
              <Bell className="h-4 w-4 text-muted-foreground" />
              {activeAlarms.length > 0 && (
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-destructive animate-pulse" />
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuLabel>{activeAlarms.length > 0 ? `${activeAlarms.length} active alarm${activeAlarms.length === 1 ? "" : "s"}` : "Alarms"}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {activeAlarms.length === 0 ? (
              <div className="px-2 py-3 text-xs text-muted-foreground text-center">No active alarms</div>
            ) : (
              activeAlarms.slice(0, 5).map((a) => (
                <DropdownMenuItem key={a.id} onClick={() => navigate("/alarms")} className="gap-2 items-start">
                  <ShieldAlert className={`h-4 w-4 mt-0.5 shrink-0 ${a.severity === "critical" ? "text-destructive" : "text-amber-600"}`} />
                  <span className="text-xs">{a.message}</span>
                </DropdownMenuItem>
              ))
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => navigate("/alarms")} className="justify-center text-xs font-medium">
              View all alarms
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {user && (
          <div className="hidden sm:flex flex-col items-end leading-tight">
            <span className="text-xs font-medium">{user.username}</span>
            <span className="text-[10px] text-muted-foreground">{user.role}</span>
          </div>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button>
              <Avatar className="h-8 w-8">
                <AvatarFallback className="bg-primary/10 text-primary text-xs">
                  {user ? initials(user.username) : "?"}
                </AvatarFallback>
              </Avatar>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>
              <div>{user?.username ?? "Not signed in"}</div>
              {user?.role && <div className="text-xs font-normal text-muted-foreground">{user.role}</div>}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onLogout} className="gap-2 text-red-500">
              <LogOut className="h-4 w-4" /> Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}

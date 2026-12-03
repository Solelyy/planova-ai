import {
  Bell, BookOpen, Brain, Calendar, Camera, Check, ChevronRight, Copy, Download, Ellipsis, Heart, LayoutGrid, Link2, Lock, LogOut,
  MessageSquare, Pause, Pencil, Play, Plus, RefreshCw, Settings, Sparkles, Timer, Trash2, TriangleAlert, User, Users, X,
  type LucideIcon,
} from "lucide-react";

const icons = {
  sparkles: Sparkles,
  grid: LayoutGrid,
  calendar: Calendar,
  timer: Timer,
  heart: Heart,
  book: BookOpen,
  users: Users,
  user: User,
  settings: Settings,
  bell: Bell,
  plus: Plus,
  arrow: ChevronRight,
  check: Check,
  warning: TriangleAlert,
  brain: Brain,
  logout: LogOut,
  more: Ellipsis,
  copy: Copy,
  camera: Camera,
  play: Play,
  pause: Pause,
  refresh: RefreshCw,
  message: MessageSquare,
  trash: Trash2,
  pencil: Pencil,
  x: X,
  download: Download,
  link: Link2,
  lock: Lock,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof icons;

export default function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const Component = icons[name];
  return <Component size={size} strokeWidth={1.8} aria-hidden="true" />;
}

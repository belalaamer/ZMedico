import { NavLink, useLocation } from "react-router-dom";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { LayoutDashboard, Calendar, Users, Bell, Boxes, Settings, Stethoscope, Building2, FileText, CreditCard, Receipt, Banknote, Package, FolderTree, Truck, BarChart3, ClipboardList, AlertTriangle, HeartPulse, Pill, Activity, Zap, FolderOpen, Briefcase, UserCog, Clock, CalendarDays, DollarSign, Star, Target, Ticket, ListChecks, ChevronDown, Wallet, HandCoins, ScrollText, Percent, Bot, Sun, Inbox, Apple, type LucideIcon } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { subscribeResilient } from "@/lib/realtime";
import { useBranch } from "@/contexts/BranchContext";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAuthorization } from "@/lib/authz/useAuthorization";
import { isSystemOwnerWorkspaceHandoff } from "@/lib/platformWorkspace";
import { visibleReportNavigation, type ReportNavigationKey } from "@/lib/reportNavigation";
import { useTenantBranding } from "@/contexts/TenantBrandingContext";
import { localizedTenantName } from "@/lib/tenantName";

type NavItem = { to: string; icon: LucideIcon; label: string; end?: boolean; badge?: number };

const REPORT_ICONS: Record<ReportNavigationKey, LucideIcon> = {
  financial: DollarSign,
  operational: BarChart3,
  medical: Stethoscope,
  hr: Briefcase,
  inventory: Boxes,
  scheduled: ClipboardList,
  commissions: Percent,
  doctorPerformance: Target,
};

export function SidebarContent({ onNavigate }: { onNavigate?: () => void } = {}) {
  const { t, lang } = useI18n();
  const { branding } = useTenantBranding();
  const { currentBranchId, branchSelectionReady, isModuleEnabled, subscription } = useBranch();
  const brandName = branding?.display_name ?? localizedTenantName(subscription ? { name: subscription.tenant_name, name_en: subscription.tenant_name_en, name_ar: subscription.tenant_name_ar } : null, lang === "ar" ? "ar" : "en", t("appName"));
  const { pathname, search } = useLocation();
  const branchAwarePath = (to: string) => currentBranchId ? `${to}?branch=${encodeURIComponent(currentBranchId)}` : to;
  const [alertCount, setAlertCount] = useState(0);
  // RBOOK-03: staff previously had no way to discover a booking request
  // awaiting confirmation except scanning the calendar day-by-day for an
  // amber highlight. This mirrors the exact stock_alerts count pattern below
  // so the new "Pending Bookings" nav entry carries a live badge the same
  // way the inventory alerts one does.
  const [pendingBookingsCount, setPendingBookingsCount] = useState(0);
  const [humanInboxCount, setHumanInboxCount] = useState(0);
  const { authz, loading: authzLoading } = useAuthorization("sidebar");
  const isSystemOwner = authz.holdsAnyRole("system_owner");
  const isWorkspaceHandoff = isSystemOwnerWorkspaceHandoff(isSystemOwner, `${pathname}${search}`, currentBranchId);
  const isPlatformSurface = isSystemOwner && !isWorkspaceHandoff;

  useEffect(() => {
    if (!branchSelectionReady || !currentBranchId) {
      setAlertCount(0);
      return;
    }
    const refresh = () => {
      const q2 = supabase.from("stock_alerts").select("*", { count: "exact", head: true }).eq("is_resolved", false).eq("branch_id", currentBranchId);
      q2.then(({ count }) => setAlertCount(count ?? 0));
    };
    refresh();
    return subscribeResilient({
      name: `inv-alerts:${currentBranchId}`,
      bind: (ch) => ch.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "stock_alerts", filter: `branch_id=eq.${currentBranchId}` },
        () => refresh()
      ),
      onReconnect: () => refresh(),
    });
  }, [branchSelectionReady, currentBranchId]);

  useEffect(() => {
    if (!branchSelectionReady || !currentBranchId) {
      setPendingBookingsCount(0);
      return;
    }
    const refresh = () => {
      supabase
        .from("appointments")
        .select("*", { count: "exact", head: true })
        .eq("booking_request_status", "pending")
        .eq("branch_id", currentBranchId)
        .is("deleted_at", null)
        // The badge counts approvals the desk still owes. A cancelled booking's
        // hold is not one of them — and its row is out of PendingBookings too, so
        // the number and the list have to agree.
        .neq("status", "cancelled")
        .then(({ count }) => setPendingBookingsCount(count ?? 0));
    };
    refresh();
    return subscribeResilient({
      name: `pending-bookings-badge:${currentBranchId}`,
      bind: (ch) => ch.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "appointments", filter: `branch_id=eq.${currentBranchId}` },
        () => refresh()
      ),
      onReconnect: () => refresh(),
    });
  }, [branchSelectionReady, currentBranchId]);

  // Conversations waiting on a human (handoff) — the inbox badge counts
  // what the desk still owes a reply on, same pattern as pending bookings.
  useEffect(() => {
    if (!branchSelectionReady || !currentBranchId) {
      setHumanInboxCount(0);
      return;
    }
    const refresh = () => {
      supabase
        .from("conversations")
        .select("*", { count: "exact", head: true })
        .eq("status", "human_active")
        .or(`branch_id.eq.${currentBranchId},branch_id.is.null`)
        .then(({ count }) => setHumanInboxCount(count ?? 0));
    };
    refresh();
    return subscribeResilient({
      name: `inbox-human-badge:${currentBranchId}`,
      bind: (ch) => ch.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations" },
        () => refresh()
      ),
      onReconnect: () => refresh(),
    });
  }, [branchSelectionReady, currentBranchId]);

  const dashboardItem: NavItem = isPlatformSurface
    ? { to: "/platform", icon: Building2, label: lang === "ar" ? "إدارة المنصة" : "Platform Console", end: true }
    : { to: "/workspace", icon: LayoutDashboard, label: t("dashboard"), end: true };
  const reportItems = useMemo(() => {
    const labels: Record<ReportNavigationKey, string> = {
      financial: t("financialReports"),
      operational: t("operationalReports"),
      medical: t("medicalReports"),
      hr: t("hrReports"),
      inventory: t("inventoryReports"),
      scheduled: t("scheduledReports"),
      commissions: t("doctorCommissions"),
      doctorPerformance: t("doctorPerformance"),
    };
    return visibleReportNavigation((permission) => authz.can(permission)).map((item) => ({
      to: item.to,
      icon: REPORT_ICONS[item.key],
      label: labels[item.key],
    }));
  }, [authz, t]);

  // Who maintains this clinic, as opposed to who works in it. Drawn with
  // permission keys, not role names, the way every other role-differentiated
  // surface in this app is (Dashboard.tsx derives its widgets the same way and
  // PermissionRoute gates every route below) — so a matrix an owner edits in
  // Settings → Roles moves the nav with it. canAny() short-circuits for an
  // admin, so the owner loses nothing.
  const isMaintainer = authz.canAny("settings.view", "settings.catalog.update");

  // The shift's own work list: flat, always open, no group to expand. Each line
  // keeps the permission its route is gated by, so a role that has no claim on
  // the screen simply never sees it — a receptionist has no
  // medical_records.view, a doctor no invoices.view. Nothing is filtered out
  // here that the role could not already open.
  const dayItems: NavItem[] = [
    authz.can("appointments.view") && { to: "/calendar", icon: Calendar, label: t("calendar") },
    // RBOOK-03: the actionable follow-up list for booking_request_status
    // = 'pending' appointments -- see PendingBookings.tsx for why this
    // was missing (only a calendar-day highlight existed before).
    authz.can("appointments.view") && { to: "/appointments/pending", icon: ClipboardList, label: lang === "ar" ? "طلبات الحجز المعلقة" : "Pending Bookings", badge: pendingBookingsCount },
    authz.can("appointments.view") && { to: "/queue", icon: ListChecks, label: t("queue") },
    authz.can("patients.view") && { to: "/patients", icon: Users, label: t("patients") },
    authz.can("leads.view") && isModuleEnabled("marketing") && { to: "/leads", icon: Target, label: lang === "ar" ? "العملاء المحتملون" : "Leads" },
    // Staff inbox: patient conversations + nightly-review drafts. Same
    // leads permission as its route; communication module is always on.
    authz.can("leads.view") && isModuleEnabled("communication") && { to: "/inbox", icon: Inbox, label: lang === "ar" ? "صندوق الوارد" : "Inbox", badge: humanInboxCount },
    authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/quick-consult", icon: Zap, label: t("quickConsult") },
    authz.can("invoices.view") && { to: "/invoices", icon: FileText, label: t("invoices") },
    authz.can("invoices.view") && { to: "/payments", icon: CreditCard, label: t("payments") },
    // The till shift belongs in "My day", not in the Finance group: a group
    // starts collapsed and only opens when one of its routes is already active,
    // so a receptionist who has never visited /treasury/shift could not find it.
    // Every role that holds the key (receptionist, manager, accountant, admin)
    // sees the duty they actually perform.
    authz.can("treasury.shift.use") && { to: "/treasury/shift", icon: HandCoins, label: t("shiftDesk") },
  ].filter(Boolean) as NavItem[];

  const groups: { key: string; label: string; icon: LucideIcon; items: NavItem[]; badge?: number }[] = useMemo(() => [
    {
      key: "care",
      label: lang === "ar" ? "الرعاية والمتابعات" : "Care & Follow-ups",
      icon: Stethoscope,
      items: [
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/records", icon: FileText, label: t("medicalRecords") },
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/prescriptions", icon: Pill, label: t("prescriptions") },
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/documents", icon: FolderOpen, label: t("documentsCenter") },
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/nutrition", icon: Apple, label: lang === "ar" ? "مكتبة التغذية" : "Nutrition Library" },
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/report-designer", icon: FileText, label: lang === "ar" ? "مصمم التقارير والترويسة" : "Report Designer" },
        authz.can("appointments.view") && { to: "/reminders", icon: Bell, label: t("notifications") },
      ].filter(Boolean) as NavItem[],
    },
    {
      key: "physio",
      label: lang === "ar" ? "العلاج الطبيعي" : "Physiotherapy",
      icon: Activity,
      items: !isModuleEnabled("physio") ? [] : [
        authz.can("medical_records.view") && { to: "/physio", icon: Activity, label: lang === "ar" ? "الحالات" : "Cases" },
        authz.can("medical_records.view") && { to: "/physio/dashboard", icon: BarChart3, label: lang === "ar" ? "لوحة العلاج الطبيعي" : "Physio Dashboard" },
        authz.can("medical_records.view") && { to: "/physio/reports", icon: FileText, label: lang === "ar" ? "التقارير" : "Reports" },
        authz.can("medical_records.view") && { to: "/physio/followups", icon: ListChecks, label: lang === "ar" ? "المتابعات" : "Follow-ups" },
        authz.can("medical_records.view") && { to: "/referring-doctors", icon: Stethoscope, label: lang === "ar" ? "دكاترة الإحالة" : "Referring Doctors" },
      ].filter(Boolean) as NavItem[],
    },
    {
      key: "money",
      label: lang === "ar" ? "المالية" : "Finance",
      icon: Wallet,
      items: [
        authz.can("treasury.view") && { to: "/treasury", icon: Banknote, label: t("treasury") },
        authz.can("treasury.view") && { to: "/expenses", icon: Receipt, label: t("expenses") },
        authz.can("coupons.view") && { to: "/coupons", icon: Ticket, label: lang === "ar" ? "الكوبونات" : "Coupons" },
        authz.can("invoices.view") && { to: "/session-packages", icon: Package, label: lang === "ar" ? "باقات الجلسات" : "Session Packages" },
      ].filter(Boolean) as NavItem[],
    },
    {
      key: "reports",
      label: lang === "ar" ? "التقارير" : "Reports",
      icon: BarChart3,
      items: reportItems,
    },
    {
      key: "inventory",
      label: t("inventoryHub"),
      icon: Boxes,
      badge: alertCount,
      items: !isModuleEnabled("inventory") || !authz.can("inventory.view") ? [] : [
        { to: "/inventory/stock", icon: BarChart3, label: t("stockOverview") },
        { to: "/inventory/products", icon: Package, label: t("products") },
        { to: "/inventory/categories", icon: FolderTree, label: t("categories") },
        { to: "/inventory/suppliers", icon: Truck, label: t("suppliers") },
        { to: "/inventory/purchase-orders", icon: ClipboardList, label: t("purchaseOrders") },
        { to: "/inventory/alerts", icon: AlertTriangle, label: t("alerts"), badge: alertCount },
      ],
    },
    {
      key: "hr",
      label: lang === "ar" ? "الموارد البشرية" : "HR & Staff",
      icon: UserCog,
      items: !isModuleEnabled("hr") || !authz.can("hr.view") ? [] : [
        { to: "/hr/staff", icon: UserCog, label: t("staffDirectory") },
        { to: "/hr/departments", icon: Building2, label: t("departments") },
        { to: "/hr/positions", icon: Briefcase, label: t("positions") },
        { to: "/hr/schedules", icon: CalendarDays, label: t("schedules") },
        { to: "/hr/attendance", icon: Clock, label: t("attendance") },
        { to: "/hr/leaves", icon: FileText, label: t("leaves") },
        { to: "/hr/payroll", icon: DollarSign, label: t("payroll") },
        // Same "hr" module permission as the rest of this group. Was not
        // reachable from anywhere in the UI before.
        { to: "/hr/pending-commissions", icon: Percent, label: lang === "ar" ? "العمولات المستحقة" : "Pending Commissions" },
        { to: "/hr/performance", icon: Star, label: t("performance") },
        { to: "/hr/target-bonuses", icon: Target, label: lang === "ar" ? "أهداف ومكافآت" : "Target Bonuses" },
      ],
    },
    {
      key: "catalogs",
      label: lang === "ar" ? "الكتالوجات الأساسية" : "Master Catalogs",
      icon: FolderTree,
      // Specialties, diagnoses, medications and procedures are reference data:
      // a doctor picks from them during a visit and nobody edits them between
      // patients. They were sitting in the middle of the day-work list, which is
      // why the desk's nav read like an admin sitemap.
      items: !isMaintainer ? [] : [
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/specialties", icon: Stethoscope, label: t("specialties") },
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/diagnoses", icon: HeartPulse, label: t("diagnoses") },
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/medications", icon: Pill, label: t("medications") },
        authz.can("medical_records.view") && isModuleEnabled("medical") && { to: "/medical/procedures", icon: Activity, label: t("proceduresCatalog") },
      ].filter(Boolean) as NavItem[],
    },
    {
      key: "oversight",
      label: lang === "ar" ? "الرقابة والتدقيق" : "Oversight & Audits",
      icon: ScrollText,
      // The queue check-in ledger and the three /self-audit screens answer
      // "what went wrong in the system", not "who is next". Kept one click away
      // for whoever maintains the clinic, off the working lists for everyone
      // else. Queue Audit is still linked from the queue screen itself, so this
      // is not the only way to reach it.
      items: !isMaintainer ? [] : [
        authz.can("appointments.view") && { to: "/queue/audit", icon: ScrollText, label: lang === "ar" ? "تدقيق الطابور" : "Queue Audit" },
        // Three /self-audit routes exist in App.tsx behind `adminOnly` and no
        // control in the whole app linked any of them, while
        // systemSelfAudit.ts tells the operator to open two of them by name.
        // Same gate the routes use (PermissionRoute adminOnly =
        // authz.isSuperAdmin()), plus the module the route also checks through
        // moduleKeyForPath, so a nav item never opens an Access Denied card.
        authz.isSuperAdmin() && isModuleEnabled("appointments") && { to: "/queue/self-audit", icon: ScrollText, label: lang === "ar" ? "التدقيق الذاتي للطابور" : "Queue Self-Audit" },
        authz.isSuperAdmin() && isModuleEnabled("invoices") && { to: "/expenses/self-audit", icon: ScrollText, label: lang === "ar" ? "التدقيق الذاتي للمصروفات والخزينة" : "Expense & Treasury Self-Audit" },
        authz.isSuperAdmin() && { to: "/system/self-audit", icon: Activity, label: lang === "ar" ? "التدقيق الذاتي الكامل للنظام" : "Full System Self-Audit" },
      ].filter(Boolean) as NavItem[],
    },
    {
      key: "setup",
      label: lang === "ar" ? "الإعداد والإدارة" : "Setup & Admin",
      icon: Settings,
      items: [
        isPlatformSurface && { to: "/platform", icon: Building2, label: lang === "ar" ? "إدارة المنصة" : "Platform Console" },
        authz.isSuperAdmin() && { to: "/branches", icon: Building2, label: t("branches") },
        // Same adminOnly gate as /branches (and the same audience the existing
        // "Branch dashboard" quick-link inside Branches.tsx already targets),
        // surfaced directly instead of one extra click deep.
        authz.isSuperAdmin() && { to: "/branches/dashboard", icon: LayoutDashboard, label: lang === "ar" ? "لوحة الفرع" : "Branch Dashboard" },
        authz.isSuperAdmin() && { to: "/settings", icon: Settings, label: t("settings") },
        // /settings/ai is gated systemOwnerOnly (stricter than the adminOnly
        // /settings above) because it holds the tenant's AI provider API key.
        isSystemOwner && { to: "/settings/ai", icon: Bot, label: lang === "ar" ? "إعدادات الذكاء الاصطناعي" : "AI Settings" },
      ].filter(Boolean) as NavItem[],
    },
  ].filter(g => g.items.length > 0), [t, lang, authz, alertCount, pendingBookingsCount, reportItems, isModuleEnabled, isPlatformSurface, isSystemOwner, isMaintainer]);

  // Platform administration is a separate surface. A System Owner may still
  // see the full clinic navigation after an explicit workspace handoff.
  const visibleGroups = useMemo(
    () => isPlatformSurface ? [] : groups,
    [isPlatformSurface, groups],
  );

  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const activeGroupKey = useMemo(() => {
    return visibleGroups.find(g => g.items.some(it => pathname === it.to || pathname.startsWith(it.to + "/")))?.key ?? null;
  }, [visibleGroups, pathname]);

  useEffect(() => {
    if (!activeGroupKey) return;
    setOpenMap(prev => {
      if (prev[activeGroupKey]) return prev;
      return { ...prev, [activeGroupKey]: true };
    });
  }, [pathname, activeGroupKey]);
  const toggle = (k: string) => setOpenMap(m => ({ ...m, [k]: !m[k] }));

  // One link renderer for the dashboard, the day list and the collapsible
  // groups, so they can never drift apart in size or in how an active route
  // is marked. Every item carries its icon inside a solid chip: the previous
  // bare 16px glyph at 75% ink dissolved into the light tenant surface and
  // read as "no icon" — the chip gives it a surface, a border and a colour
  // of its own in both themes, and the active item inverts the chip to the
  // deep brand colour with the accent glyph.
  const itemLink = (it: NavItem, tabIndex = 0) => (
    <NavLink key={it.to} to={branchAwarePath(it.to)} onClick={onNavigate} tabIndex={tabIndex} end={it.end}
      className={({ isActive }) => cn(
        "group flex min-h-[46px] items-center gap-2.5 rounded-2xl border px-2.5 py-1.5 text-sm touch-manipulation",
        "transition-[background-color,border-color,box-shadow,color] duration-200 motion-reduce:transition-none",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar",
        isActive
          ? "border-sidebar-ring/40 bg-gradient-to-l from-sidebar-accent to-sidebar-accent/55 text-sidebar-accent-foreground font-bold shadow-[0_6px_18px_-10px_hsl(var(--sidebar-ring))]"
          : "border-transparent font-medium text-sidebar-foreground/85 hover:border-sidebar-border hover:bg-sidebar-accent/45 hover:text-sidebar-accent-foreground hover:shadow-[0_2px_10px_-6px_hsl(var(--sidebar-foreground)/0.35)]"
      )}>
      {({ isActive }) => (
        <>
          <span className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-[10px] border transition-colors duration-200 motion-reduce:transition-none",
            isActive
              ? "border-sidebar-foreground bg-sidebar-foreground text-sidebar-ring"
              : "border-sidebar-border/70 bg-sidebar-accent/70 text-sidebar-accent-foreground shadow-[0_1px_2px_hsl(var(--sidebar-foreground)/0.06)] group-hover:border-sidebar-ring/50 group-hover:bg-sidebar-accent"
          )}>
            <it.icon aria-hidden className="size-[18px]" strokeWidth={2.1} />
          </span>
          <span className="flex-1 truncate">{it.label}</span>
          {it.badge && it.badge > 0 ? (
            <span className="min-w-5 rounded-full bg-destructive px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-destructive-foreground">{it.badge}</span>
          ) : null}
        </>
      )}
    </NavLink>
  );

  // Section header shared by "My day" and the collapsible groups: a small
  // accent-tinted icon tile, the label, and a hairline that fades out — the
  // hierarchy reads at a glance without another heavy bar.
  const sectionHeader = (Icon: LucideIcon, label: string, badge?: number, chevron?: ReactNode) => (
    <>
      <span className="flex size-[22px] shrink-0 items-center justify-center rounded-[7px] bg-sidebar-accent text-sidebar-accent-foreground">
        <Icon aria-hidden className="size-3.5" strokeWidth={2.2} />
      </span>
      <span className="shrink-0 truncate text-start">{label}</span>
      <span aria-hidden className="h-px min-w-4 flex-1 bg-gradient-to-l from-sidebar-border to-transparent" />
      {badge && badge > 0 ? (
        <span className="min-w-5 rounded-full bg-destructive px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-destructive-foreground">{badge}</span>
      ) : null}
      {chevron}
    </>
  );

  if (authzLoading) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col bg-sidebar text-sidebar-foreground">
        <div className="flex items-center gap-3 px-4 pb-3 pt-4 sm:px-5">
          <div className="size-11 animate-pulse rounded-2xl bg-sidebar-accent" />
          <div className="space-y-1.5"><div className="h-3 w-20 animate-pulse rounded bg-sidebar-accent" /><div className="h-2 w-28 animate-pulse rounded bg-sidebar-accent/70" /></div>
        </div>
        <div className="space-y-3 px-3 py-4" aria-label={lang === "ar" ? "جارٍ تحميل الصلاحيات" : "Loading permissions"}>
          {["w-28", "w-36", "w-24", "w-32", "w-28", "w-36"].map((width, index) => <div key={index} className={`h-[46px] animate-pulse rounded-2xl bg-sidebar-accent/70 ${width}`} />)}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-sidebar text-sidebar-foreground">
      {/* Brand header: a soft accent wash fades into the light surface, the
          logo sits in a raised tile — identity as a touch, not a dark slab. */}
      <div className="flex items-center gap-3 bg-gradient-to-b from-sidebar-accent/60 to-transparent px-4 pb-3 pt-4 sm:px-5">
        {branding ? (branding.logo_url ? <img decoding="async" loading="lazy" src={branding.logo_url} alt={brandName} className="size-11 shrink-0 rounded-2xl bg-white object-contain p-1 shadow-[0_6px_16px_-8px_hsl(var(--sidebar-foreground)/0.45)] ring-1 ring-sidebar-border" /> : <div className="size-11 shrink-0 rounded-2xl border border-sidebar-border bg-sidebar-accent/40" aria-hidden="true" />) : <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-sidebar-accent shadow-[0_6px_16px_-8px_hsl(var(--sidebar-foreground)/0.45)] ring-1 ring-sidebar-border"><Stethoscope className="size-5 text-sidebar-accent-foreground" /></div>}
        <div className="min-w-0">
          <div className="truncate text-base font-extrabold leading-tight tracking-tight text-sidebar-foreground">{brandName}</div>
          {branding ? (branding.show_powered_by ? <div className="mt-0.5 text-[11px] font-medium text-sidebar-foreground/65">{lang === "ar" ? "مدعوم بواسطة ZMedico" : "Powered by ZMedico"}</div> : null) : <div className="mt-0.5 text-[11px] font-medium text-sidebar-foreground/65">{t("tagline")}</div>}
        </div>
      </div>
      <nav className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3 pb-4 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {itemLink(dashboardItem)}

        {!isPlatformSurface && dayItems.length > 0 && (
          <div className="space-y-1">
            <div className="flex min-h-9 items-center gap-2 px-2 text-[11.5px] font-extrabold tracking-wide text-sidebar-foreground/70">
              {sectionHeader(Sun, lang === "ar" ? "عملي اليوم" : "My day")}
            </div>
            {dayItems.map((it) => itemLink(it))}
          </div>
        )}

        {visibleGroups.map((g) => {
          const isOpen = !!openMap[g.key];
          return (
            <div key={g.key} className="space-y-1">
              <button
                type="button"
                onClick={() => toggle(g.key)}
                aria-expanded={isOpen}
                aria-controls={`group-${g.key}`}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 py-1.5 text-[11.5px] font-extrabold tracking-wide text-sidebar-foreground/70 transition-colors duration-200 hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring motion-reduce:transition-none"
              >
                {sectionHeader(g.icon, g.label, g.badge, (
                  <ChevronDown
                    aria-hidden
                    strokeWidth={2.2}
                    className={cn(
                      "size-4 shrink-0 text-sidebar-foreground/60 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                      isOpen ? "rotate-180" : "rotate-0"
                    )}
                  />
                ))}
              </button>
              <div
                id={`group-${g.key}`}
                role="region"
                aria-hidden={!isOpen}
                className={cn(
                  "grid transition-[grid-template-rows,opacity] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                  isOpen
                    ? "grid-rows-[1fr] opacity-100 duration-300"
                    : "grid-rows-[0fr] opacity-0 duration-200"
                )}
              >
                <div className="min-h-0 overflow-hidden">
                  {/* Guide line ties the group's screens to its header. */}
                  <div className="ms-[21px] space-y-1 border-s border-sidebar-border ps-2.5 pt-1">
                    {g.items.map((it) => itemLink(it, isOpen ? 0 : -1))}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </nav>
      <div className="flex items-center gap-2 border-t border-sidebar-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] text-[11px] font-medium text-sidebar-foreground/60 sm:px-5">
        <span className="rounded-full border border-sidebar-border bg-sidebar-accent/50 px-2 py-0.5 font-bold text-sidebar-accent-foreground">v1.0</span>
        <span>{lang.toUpperCase()}</span>
      </div>
    </div>
  );
}

export function Sidebar() {
  const isMobile = useIsMobile();

  if (isMobile) {
    return null;
  }

  return (
    <aside className="hidden md:flex w-[272px] shrink-0 flex-col border-e border-sidebar-border bg-sidebar h-dvh sticky top-0">
      <SidebarContent />
    </aside>
  );
}

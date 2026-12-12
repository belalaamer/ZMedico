import { useEffect, useRef, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { ArrowLeft, User, Link2Off, Shield } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { enumLabel } from "@/lib/enumLabels";
import { formatMoney, formatDate } from "@/lib/format";
import { statusLabel } from "./Staff";
import StaffBranchesTab from "./StaffBranchesTab";
import DoctorServicesTab from "./DoctorServicesTab";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { Can } from "@/components/Can";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useBranch } from "@/contexts/BranchContext";
import { useAuthorization } from "@/lib/authz/useAuthorization";

import {manageStaffAccount, staffAccountError, type StaffAccountSnapshot} from '@/lib/staffAccountLifecycle';
import {useOperationScope} from '@/hooks/useOperationScope';
import {useAuth} from '@/contexts/AuthContext';

const DAYS = ["sun","mon","tue","wed","thu","fri","sat"] as const;

export default function StaffDetail() {
  const { t, lang } = useI18n();
  const { id } = useParams();
  const {user}=useAuth();
  const { currentBranchId } = useBranch();
  // R2: least-privilege UI mask routed through AuthorizationService.
  // Semantics unchanged: admin OR hr sees salary / bank / national_id /
  // DOB / commission %, even when a linked employee views their own profile.
  const { authz } = useAuthorization("StaffDetail");
  const canSeeSensitive = authz.hasRoleAny("hr");
  const canManageLinks=authz.can('settings.edit');
  const MASK = "••••";
  const captureScope=useOperationScope(user?.id&&id&&currentBranchId?`${user.id}|${id}|${currentBranchId}|${canManageLinks}`:null);
  const mutation=useRef(false);
  const unlinkSnapshot=useRef<StaffAccountSnapshot | null>(null);
  const linkSnapshot=useRef<StaffAccountSnapshot | null>(null);
  const [staff, setStaff] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);
  const [position, setPosition] = useState<any>(null);
  const [dept, setDept] = useState<any>(null);
  const [schedule, setSchedule] = useState<any[]>([]);
  const [attendance, setAttendance] = useState<any[]>([]);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [payroll, setPayroll] = useState<any[]>([]);
  const [userRoles, setUserRoles] = useState<string[]>([]);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [linkedProfile, setLinkedProfile] = useState<any>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkMode, setLinkMode] = useState<"link" | "replace">("link");
  const [candidateUsers, setCandidateUsers] = useState<any[]>([]);
  const [pickedUserId, setPickedUserId] = useState<string>("");
  const [linking, setLinking] = useState(false);

  const reload = async () => {
    if (!id) return;
    const current=captureScope();
    const [staffResult,profileResult,sch,att,lev,pay]=await Promise.all([
      supabase.from('staff_profiles').select('*').eq('id',id).maybeSingle(),
      supabase.from('profiles').select('*').eq('id',id).maybeSingle(),
      supabase.from('work_schedules').select('*').eq('staff_id',id).order('day_of_week'),
      supabase.from('attendance').select('*').eq('staff_id',id).order('date',{ascending:false}).limit(60),
      supabase.from('leave_requests').select('*,leave_type:leave_types(name_en,name_ar)').eq('staff_id',id).order('start_date',{ascending:false}).limit(50),
      supabase.from('payroll').select('*').eq('staff_id',id).order('period_year',{ascending:false}).order('period_month',{ascending:false}).limit(24),
    ]);
    if(!current())return;
    const s=staffResult.data;
    setStaff(s);setProfile(profileResult.data);setSchedule(sch.data ?? []);setAttendance(att.data ?? []);setLeaves(lev.data ?? []);setPayroll(pay.data ?? []);
    setPosition(null);setDept(null);setLinkedProfile(null);setUserRoles([]);
    const [pos,dep,lp,rs]=await Promise.all([
      s?.position_id?supabase.from('staff_positions').select('*').eq('id',s.position_id).maybeSingle():Promise.resolve({data:null}),
      s?.department_id?supabase.from('departments').select('*').eq('id',s.department_id).maybeSingle():Promise.resolve({data:null}),
      s?.linked_user_id?supabase.from('profiles').select('*').eq('id',s.linked_user_id).maybeSingle():Promise.resolve({data:null}),
      s?.linked_user_id?supabase.from('user_roles').select('role').eq('user_id',s.linked_user_id):Promise.resolve({data:[]}),
    ]);
    if(!current())return;
    setPosition(pos.data);setDept(dep.data);setLinkedProfile(lp.data);setUserRoles((rs.data ?? []).map(r=>r.role));
  };

  useEffect(() => {
    setStaff(null);setProfile(null);setLinkedProfile(null);setUserRoles([]);
    setLinkOpen(false);setConfirmUnlink(false);linkSnapshot.current=null;setBusy(false);setLinking(false);
    void reload();
    // The operation scope fences all late reads and writes across identity/branch/record changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[id,currentBranchId,user?.id,canManageLinks]);

  const unlinkUser = async () => {
    if (!id || !unlinkSnapshot.current || mutation.current) return;
    mutation.current=true;
    const current=captureScope();
    const snapshot=unlinkSnapshot.current;
    setBusy(true);
    try {
      await manageStaffAccount(snapshot,null);
      if (!current()) return;
      setConfirmUnlink(false);
      toast.success(lang === 'ar' ? 'تم فك الربط' : 'Unlinked');
      await reload();
    } catch (error: unknown) {
      if(current())toast.error(staffAccountError(error,lang === 'ar' ? 'تعذر فك الربط' : 'Could not unlink user'));
    } finally {mutation.current=false;if(current())setBusy(false);}
  };

  const openLinkPicker = async (mode: "link" | "replace") => {
    const current=captureScope();
    linkSnapshot.current=staff?{id:staff.id,linked_user_id:staff.linked_user_id ?? null,updated_at:staff.updated_at}:null;
    setLinkMode(mode);
    setPickedUserId("");
    // Load all user profiles, then exclude those already linked to another
    // active staff_profile (via linked_user_id).
    const { data: ps } = await supabase.from("profiles").select("id,email,full_name");
    const { data: linkedRows } = await (supabase as any)
      .from("staff_profiles").select("linked_user_id").not("linked_user_id","is",null).is("deleted_at", null);
    const takenIds = new Set((linkedRows ?? []).map((r: any) => r.linked_user_id));
    // Allow current linked user (for replace/current preview)
    if ((staff as any)?.linked_user_id) takenIds.delete((staff as any).linked_user_id);
    if(!current())return;
    setCandidateUsers((ps ?? []).map((p: any) => ({ ...p, _taken: takenIds.has(p.id) })));
    setLinkOpen(true);
  };

  const confirmLink = async () => {
    if (!id || !pickedUserId || !linkSnapshot.current || mutation.current) return;
    if (staff?.branch_id && currentBranchId && staff.branch_id !== currentBranchId) {
      toast.error(lang === "ar" ? "لا يمكن الربط عبر فرع مختلف" : "Cross-branch link is not allowed");
      return;
    }
    const snapshot=linkSnapshot.current;
    const current=captureScope();mutation.current=true;setLinking(true);
    try {
      await manageStaffAccount(snapshot,pickedUserId);
      if(!current())return;
      toast.success(lang === 'ar' ? 'تم الربط' : 'Linked');setLinkOpen(false);await reload();
    } catch(e:unknown){if(current())toast.error(staffAccountError(e,lang === 'ar' ? 'فشل' : 'Failed'));}
    finally{mutation.current=false;if(current())setLinking(false);}
  };

  if (!staff) return <div className="p-10 text-center text-muted-foreground">…</div>;

  return (
    <div className="space-y-6">
      <Link to="/hr/staff" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> {t("staffDirectory")}</Link>
      <Card className="p-5 shadow-card flex items-center gap-4">
        <div className="size-16 rounded-full bg-primary/10 text-primary flex items-center justify-center overflow-hidden">
          {staff.profile_image_url ? <img decoding="async" loading="lazy" src={staff.profile_image_url} alt="" className="w-full h-full object-cover" /> : <User className="size-8" />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-xl font-bold">{profile?.full_name ?? profile?.email}</div>
          <div className="text-sm text-muted-foreground">{staff.employee_id} · {position ? (lang === "ar" ? position.title_ar : position.title_en) : "—"} · {dept ? (lang === "ar" ? dept.name_ar : dept.name_en) : "—"}</div>
        </div>
        <Badge variant="outline" className={staff.status === "active" ? "status-completed" : "status-departed"}>{statusLabel(staff.status, t)}</Badge>
      </Card>

      {/* User access / linkage */}
      <Card className="p-4 shadow-card flex items-center gap-3 flex-wrap">
        <Shield className="size-4 text-muted-foreground" />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold">
            {lang === "ar" ? "وصول المستخدم" : "User access"}
          </div>
          <div className="text-xs text-muted-foreground flex gap-2 flex-wrap mt-1 items-center">
            {linkedProfile ? (
              <>
                <span className="font-medium text-foreground">
                  {linkedProfile.full_name ?? linkedProfile.email}
                </span>
                {userRoles.map((r) => <Badge key={r} variant="outline" className="capitalize">{r}</Badge>)}
              </>
            ) : (
              <span>{lang === "ar" ? "لا يوجد وصول — الموظف غير مربوط بحساب مستخدم." : "No access — employee is not linked to a user account."}</span>
            )}
          </div>
        </div>
        <Can module="settings" action="edit">
          {!linkedProfile && (
            <Button variant="outline" size="sm" onClick={() => openLinkPicker("link")}>
              {lang === "ar" ? "ربط بمستخدم" : "Link to user"}
            </Button>
          )}
          {linkedProfile && (
            <>
              <Button asChild variant="outline" size="sm">
                <Link to="/settings/users">{lang === "ar" ? "إدارة الوصول" : "Manage access"}</Link>
              </Button>
              <Button variant="outline" size="sm" onClick={() => openLinkPicker("replace")}>
                {lang === "ar" ? "استبدال" : "Replace"}
              </Button>
              <Button variant="outline" size="sm" className="text-destructive"
                onClick={() => {unlinkSnapshot.current={id:staff.id,linked_user_id:staff.linked_user_id ?? null,updated_at:staff.updated_at};setConfirmUnlink(true);}}>
                <Link2Off className="me-1 size-4" />
                {lang === "ar" ? "فك الربط" : "Unlink"}
              </Button>
            </>
          )}
        </Can>
      </Card>

      <Tabs defaultValue="info">
        <TabsList className="flex flex-wrap h-auto">
          <TabsTrigger value="info">{t("position")}</TabsTrigger>
          <TabsTrigger value="schedule">{t("schedule")}</TabsTrigger>
          <TabsTrigger value="attendance">{t("attendance")}</TabsTrigger>
          <TabsTrigger value="leaves">{t("leaves")}</TabsTrigger>
          <TabsTrigger value="payroll">{t("payroll")}</TabsTrigger>
          <TabsTrigger value="branches">{lang === "ar" ? "الفروع" : "Branches"}</TabsTrigger>
          {userRoles.includes("doctor") && <TabsTrigger value="services">{lang === "ar" ? "الخدمات" : "Services"}</TabsTrigger>}
        </TabsList>
        <TabsContent value="info">
          <Card className="p-5 shadow-card grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <Field label={t("hireDate")}>{formatDate(staff.hire_date, lang)}</Field>
            <Field label={t("contractType")}>{enumLabel("contract_type", staff.contract_type, lang)}</Field>
            <Field label={t("salary")}>{canSeeSensitive ? formatMoney(staff.salary, lang, staff.salary_currency) : MASK}</Field>
            <Field label={t("commissionPercent")}>{canSeeSensitive ? `${Number(staff.commission_percent ?? 0).toFixed(2)}%` : MASK}</Field>
            <Field label={t("weeklyHours")}>{staff.working_hours_per_week}</Field>
            <Field label={t("annualLeave")}>{staff.annual_leave_balance}</Field>
            <Field label={t("sickLeave")}>{staff.sick_leave_balance}</Field>
            <Field label={t("bankName")}>{canSeeSensitive ? (staff.bank_name ?? "—") : MASK}</Field>
            <Field label={t("bankAccount")}>{canSeeSensitive ? (staff.bank_account ?? "—") : MASK}</Field>
            <Field label={t("nationalId")}>{canSeeSensitive ? (staff.national_id ?? "—") : MASK}</Field>
            <Field label={t("dob")}>{canSeeSensitive ? formatDate(staff.date_of_birth, lang) : MASK}</Field>
            <Field label={t("emergencyContact")}>{staff.emergency_contact_name ?? "—"}</Field>
            <Field label={t("emergencyPhone")}>{staff.emergency_contact_phone ?? "—"}</Field>
            <Field label={t("address")} className="sm:col-span-2">{staff.address ?? "—"}</Field>
          </Card>
        </TabsContent>
        <TabsContent value="schedule">
          <Card className="p-5 shadow-card">
            <div className="grid grid-cols-7 gap-2 text-center">
              {DAYS.map((d, i) => {
                const slot = schedule.find((s) => s.day_of_week === i);
                return (
                  <div key={d} className="border rounded-lg p-3">
                    <div className="font-semibold text-xs">{t(d)}</div>
                    {slot && slot.is_working_day ? (
                      <div className="mt-1 text-xs">{slot.start_time?.slice(0,5)} – {slot.end_time?.slice(0,5)}</div>
                    ) : <div className="mt-1 text-xs text-muted-foreground">{t("off")}</div>}
                  </div>
                );
              })}
            </div>
          </Card>
        </TabsContent>
        <TabsContent value="attendance">
          <Card className="p-3 shadow-card">
            {attendance.length === 0 ? <div className="p-6 text-center text-muted-foreground">—</div> : (
              <div className="divide-y divide-border">
                {attendance.map((a) => (
                  <div key={a.id} className="flex items-center gap-3 p-3 text-sm">
                    <div className="flex-1">{formatDate(a.date, lang)}</div>
                    <div className="text-xs text-muted-foreground">{a.check_in_time ?? "—"} → {a.check_out_time ?? "—"}</div>
                    <Badge variant="outline">{a.working_hours} {t("workingHours")}</Badge>
                    <Badge variant="outline">{enumLabel("attendance_status", a.status, lang)}</Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>
        <TabsContent value="leaves">
          <Card className="p-3 shadow-card">
            {leaves.length === 0 ? <div className="p-6 text-center text-muted-foreground">—</div> : (
              <div className="divide-y divide-border">
                {leaves.map((l) => (
                  <div key={l.id} className="flex items-center gap-3 p-3 text-sm">
                    <div className="flex-1">{lang === "ar" ? l.leave_type?.name_ar : l.leave_type?.name_en}</div>
                    <div className="text-xs text-muted-foreground">{formatDate(l.start_date, lang)} → {formatDate(l.end_date, lang)}</div>
                    <Badge variant="outline">{l.total_days} {t("totalDays")}</Badge>
                    <Badge variant="outline">{enumLabel("leave_request_status", l.status, lang)}</Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>
        <TabsContent value="payroll">
          <Card className="p-3 shadow-card">
            {payroll.length === 0 ? <div className="p-6 text-center text-muted-foreground">—</div> : (
              <div className="divide-y divide-border">
                {payroll.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 p-3 text-sm">
                    <div className="flex-1">{p.period_year}-{String(p.period_month).padStart(2,"0")}</div>
                    <div className="text-xs text-muted-foreground">{t("baseSalary")}: {formatMoney(p.base_salary, lang)}</div>
                    <Badge variant="outline">{formatMoney(p.net_salary, lang)}</Badge>
                    <Badge variant="outline">{enumLabel("payroll_status", p.status, lang)}</Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>
        <TabsContent value="branches">
          {id && <StaffBranchesTab userId={id} />}
        </TabsContent>
        {userRoles.includes("doctor") && linkedProfile?.id ? (
          <TabsContent value="services">
            <DoctorServicesTab doctorId={linkedProfile.id} />
          </TabsContent>
        ) : null}
      </Tabs>

      <AlertDialog open={confirmUnlink} onOpenChange={(o) => !o && !busy && setConfirmUnlink(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{lang === "ar" ? "فك ربط المستخدم؟" : "Unlink user?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {lang === "ar"
                ? "سيتم إزالة كل الأدوار وأرشفة سجل الموظف. يظل حساب المستخدم موجوداً بلا صلاحيات."
                : "All roles will be removed and the employee record archived. The user account remains but will have no access."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={unlinkUser} disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {busy ? "…" : (lang === "ar" ? "فك الربط" : "Unlink")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={linkOpen} onOpenChange={(o) => !o && !linking && setLinkOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {linkMode === "replace"
                ? (lang === "ar" ? "استبدال المستخدم المربوط" : "Replace linked user")
                : (lang === "ar" ? "ربط بمستخدم" : "Link to a user")}
            </DialogTitle>
            <DialogDescription>
              {lang === "ar"
                ? "المستخدمون المربوطون بموظف آخر يظهرون كغير متاحين."
                : "Users already linked to another employee are shown as unavailable."}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-auto rounded border divide-y">
            {candidateUsers.length === 0 && (
              <div className="p-6 text-center text-sm text-muted-foreground">
                {lang === "ar" ? "لا يوجد مستخدمون." : "No users."}
              </div>
            )}
            {candidateUsers.map((u) => {
              const isSelf = (staff as any)?.linked_user_id === u.id;
              const disabled = u._taken && !isSelf;
              const selected = pickedUserId === u.id;
              return (
                <button
                  key={u.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => !disabled && setPickedUserId(u.id)}
                  className={`w-full text-start p-3 text-sm flex items-center gap-3 ${
                    disabled ? "opacity-50 cursor-not-allowed" : "hover:bg-muted"
                  } ${selected ? "bg-primary/10" : ""}`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{u.full_name ?? u.email}</div>
                    <div className="text-xs text-muted-foreground truncate">{u.email}</div>
                  </div>
                  {isSelf && <Badge variant="outline">{lang === "ar" ? "الحالي" : "Current"}</Badge>}
                  {disabled && (
                    <Badge variant="secondary">
                      {lang === "ar" ? "غير متاح — مربوط" : "Unavailable — linked"}
                    </Badge>
                  )}
                </button>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLinkOpen(false)} disabled={linking}>
              {t("cancel")}
            </Button>
            <Button onClick={confirmLink} disabled={linking || !pickedUserId}
              className="gradient-primary text-primary-foreground">
              {linking ? "…" : (linkMode === "replace" ? (lang === "ar" ? "استبدال" : "Replace") : (lang === "ar" ? "ربط" : "Link"))}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{children}</div>
    </div>
  );
}

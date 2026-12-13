import { useEffect, useState } from "react";
import { useDataSync } from "@/lib/dataSync";
import { Link } from "react-router-dom";
import { Plus, Search, User, MoreHorizontal, Edit3, Trash2, Briefcase, Building2, Banknote, Copy } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatMoney } from "@/lib/format";
import { describeEdgeFailure, invokeFailureReason } from "@/lib/edgeFailure";
import { useNavigate } from "react-router-dom";
import JobRoleSelect from "@/components/JobRoleSelect";
import { Can } from "@/components/Can";
import { roleLabel } from "@/lib/roleLabels";
import { enumLabel } from "@/lib/enumLabels";
import { localDateOnly } from "@/lib/localDate";
import { MIN_STAFF_PASSWORD_LENGTH, staffPasswordMinimumCopy, staffPasswordTooShort, staffPasswordTooShortCopy } from "@/lib/staffPassword";

// Operational roles only. Administrative roles (`admin`, `system_owner`) are
// intentionally excluded — they must be granted exclusively via the User
// Management module, never through Staff creation.
const ROLES = ["manager", "doctor", "nurse", "receptionist", "accountant", "hr"] as const;

export function statusLabel(s: string, t: (k: any) => string) {
  const map: Record<string, string> = { active: "statusActive", on_leave: "statusOnLeave", terminated: "statusTerminated", suspended: "statusSuspended" };
  return map[s] ? t(map[s]) : s;
}

export default function Staff() {
  const { t, lang } = useI18n();
  const { branches, currentBranchId } = useBranch();
  const navigate = useNavigate();
  const [items, setItems] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [q, setQ] = useState("");
  const [filterDept, setFilterDept] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"existing" | "new">("new");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newUser, setNewUser] = useState({ email: "", full_name: "", role: "" as string, password: "" });
  const [creatingUser, setCreatingUser] = useState(false);
  const [createdInfo, setCreatedInfo] = useState<{ email: string; password: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<any>(null);
  const [form, setForm] = useState<any>({
    profile_id: "", position_id: "", department_id: "", branch_id: "",
    hire_date: localDateOnly(new Date()), contract_type: "full_time",
    salary: "0", commission_percent: "0", bank_name: "", bank_account: "", working_hours_per_week: 40,
    annual_leave_balance: 21, sick_leave_balance: 10,
    emergency_contact_name: "", emergency_contact_phone: "",
    national_id: "", date_of_birth: "", address: "",
  });

  const load = async () => {
    if (!currentBranchId) {
      setItems([]);
      setProfiles([]);
      setDepts([]);
      setPositions([]);
      return;
    }

    const [{ data: staffRows }, { data: branchLinks }, { data: deptRows }] = await Promise.all([
      supabase
        .from("staff_profiles")
        .select("*, profile:profiles!staff_profiles_id_fkey(full_name,email,avatar_url)")
        .eq("branch_id", currentBranchId)
        .is("deleted_at", null)
        .order("created_at", { ascending: false }),
      supabase
        .from("staff_branches")
        .select("user_id")
        .eq("branch_id", currentBranchId),
      supabase
        .from("departments")
        .select("id,name_en,name_ar")
        .eq("branch_id", currentBranchId)
        .is("deleted_at", null)
        .order("name_en"),
    ]);

    const deptIds = (deptRows ?? []).map((d: any) => d.id);
    const profileIds = Array.from(new Set([
      ...(staffRows ?? []).map((s: any) => s.id),
      ...(branchLinks ?? []).map((row: any) => row.user_id),
    ].filter(Boolean))) as string[];

    const profilesPromise = profileIds.length
      ? supabase.from("profiles").select("id,full_name,email,avatar_url").in("id", profileIds)
      : Promise.resolve({ data: [] as any[] });

    const positionsPromise = deptIds.length
      ? supabase
          .from("staff_positions")
          .select("id,title_en,title_ar,department_id")
          .in("department_id", deptIds)
          .is("deleted_at", null)
      : Promise.resolve({ data: [] as any[] });

    const [{ data: profs }, { data: positionRows }] = await Promise.all([
      profilesPromise,
      positionsPromise,
    ]);

    setItems(staffRows ?? []);
    setProfiles(profs ?? []);
    setDepts(deptRows ?? []);
    setPositions(positionRows ?? []);
  };
  useEffect(() => { load(); }, [currentBranchId]);
  useDataSync(["staff", "departments", "positions"], () => { load(); });

  const save = async () => {
    let profileId = editingId ?? form.profile_id;

    const effectiveBranchId = currentBranchId;
    if (!effectiveBranchId) {
      toast.error(t("errSelectBranchFirst"));
      return;
    }

    if (mode === "new" && !editingId) {
      // UX fix: this concatenated a translated t("fullName") with a
      // hardcoded English suffix (" / Email / Role") -- a half-translated
      // message an Arabic-mode user would find jarring. Fully localized now.
      if (!newUser.email || !newUser.full_name || !newUser.role) {
        toast.error(lang === "ar" ? "الاسم الكامل / البريد الإلكتروني / الدور مطلوبة" : "Full name / Email / Role are required");
        return;
      }
      if (staffPasswordTooShort(newUser.password)) {
        toast.error(staffPasswordTooShortCopy(lang));
        return;
      }
      setCreatingUser(true);
      const { data, error } = await supabase.functions.invoke("admin-create-user", {
        body: {
          email: newUser.email.trim().toLowerCase(),
          full_name: newUser.full_name.trim(),
          role: newUser.role,
          branch_id: effectiveBranchId,
          password: newUser.password || undefined,
        },
      });
      setCreatingUser(false);
      if (error || (data as any)?.error) {
        toast.error(await invokeFailureReason(error, (data as any)?.error, lang === "ar" ? "فشل إنشاء المستخدم" : "Failed to create user"));
        return;
      }
      profileId = (data as any).user_id;
      if (!(data as any).password) {
        toast.error(lang === "ar"
          ? "تم إنشاء المستخدم، لكن الخادم لم يُرجع كلمة مرور الدخول. أعد تعيين كلمة المرور من إدارة المستخدمين."
          : "User was created, but the server did not return a login password. Reset the password from User Management.");
        return;
      }
      setCreatedInfo({ email: (data as any).email, password: (data as any).password });
    }

    if (!profileId) { toast.error(lang === "ar" ? "الملف الشخصي مطلوب" : "Profile required"); return; }
    if (form.department_id && !depts.some((d) => d.id === form.department_id)) {
      toast.error(lang === "ar" ? "القسم المحدد لا يتبع الفرع الحالي" : "Selected department does not belong to the current branch");
      return;
    }
    if (form.position_id) {
      const selectedPosition = positions.find((p) => p.id === form.position_id);
      if (!selectedPosition) {
        toast.error(lang === "ar" ? "المنصب المحدد لا يتبع الفرع الحالي" : "Selected position does not belong to the current branch");
        return;
      }
      if (selectedPosition.department_id && selectedPosition.department_id !== form.department_id) {
        toast.error(lang === "ar" ? "المنصب المحدد لا يتبع القسم المختار" : "Selected position does not belong to the selected department");
        return;
      }
    }

    const payload: any = {
      id: profileId,
      position_id: form.position_id || null,
      department_id: form.department_id || null,
      branch_id: effectiveBranchId,
      hire_date: form.hire_date,
      contract_type: form.contract_type,
      salary: Number(form.salary || 0),
      commission_percent: Number(form.commission_percent || 0),
      bank_name: form.bank_name || null,
      bank_account: form.bank_account || null,
      working_hours_per_week: Number(form.working_hours_per_week || 40),
      annual_leave_balance: Number(form.annual_leave_balance || 21),
      sick_leave_balance: Number(form.sick_leave_balance || 10),
      emergency_contact_name: form.emergency_contact_name || null,
      emergency_contact_phone: form.emergency_contact_phone || null,
      national_id: form.national_id || null,
      date_of_birth: form.date_of_birth || null,
      address: form.address || null,
    };
    const { error } = await supabase.from("staff_profiles").upsert(payload, { onConflict: "id" });
    if (error) return toast.error(error.message);
    toast.success(t("save"));
    if (editingId || mode !== "new") setOpen(false);
    setEditingId(null);
    load();
  };

  const profName = (id: string) => {
    const row = items.find((x) => x.id === id);
    const p = row?.profile ?? profiles.find((x) => x.id === id);
    return p?.full_name ?? p?.email ?? "—";
  };
  const posName = (id: string | null) => { const p = positions.find((x) => x.id === id); return p ? (lang === "ar" ? p.title_ar : p.title_en) : "—"; };
  const deptName = (id: string | null) => { const d = depts.find((x) => x.id === id); return d ? (lang === "ar" ? d.name_ar : d.name_en) : "—"; };

  const usedIds = new Set(items.map((s) => s.id));
  const availableProfiles = profiles.filter((p) => !usedIds.has(p.id));

  const openEdit = (s: any) => {
    setEditingId(s.id);
    setMode("existing");
    setCreatedInfo(null);
    setForm({
      profile_id: s.id,
      position_id: s.position_id ?? "",
      department_id: s.department_id ?? "",
      branch_id: s.branch_id ?? "",
      hire_date: s.hire_date ?? localDateOnly(new Date()),
      contract_type: s.contract_type ?? "full_time",
      salary: String(s.salary ?? "0"),
      commission_percent: String(s.commission_percent ?? "0"),
      bank_name: s.bank_name ?? "",
      bank_account: s.bank_account ?? "",
      working_hours_per_week: s.working_hours_per_week ?? 40,
      annual_leave_balance: s.annual_leave_balance ?? 21,
      sick_leave_balance: s.sick_leave_balance ?? 10,
      emergency_contact_name: s.emergency_contact_name ?? "",
      emergency_contact_phone: s.emergency_contact_phone ?? "",
      national_id: s.national_id ?? "",
      date_of_birth: s.date_of_birth ?? "",
      address: s.address ?? "",
    });
    setOpen(true);
  };

  const softDelete = async (s: any): Promise<void> => {
    // Remove the login account FIRST. admin-delete-user deletes the staff profile,
    // the role grants and the profile row itself as part of its cascade, so on
    // success there is nothing left to do here but refresh.
    //
    // The old order soft-deleted the row before calling the function, and did not
    // roll back when the call failed. That left the person hidden from this screen
    // while their account and roles stayed live — a deleted employee who could
    // still sign in. Doing the irreversible part first means a failure leaves the
    // record exactly as it was.
    const { error: delErr } = await supabase.functions.invoke("admin-delete-user", {
      body: { user_id: s.id, branch_id: s.branch_id ?? null },
    });
    if (delErr) {
      // invoke reports every non-2xx as the same generic sentence and hides the
      // response body, which is where the actual refusal is.
      toast.error((await describeEdgeFailure(delErr, lang === "ar" ? "تعذر حذف الموظف" : "Could not delete this staff member")).message);
      return;
    }
    toast.success(t("delete"));
    load();
  };

  const filtered = items.filter((s) => {
    if (filterDept !== "all" && s.department_id !== filterDept) return false;
    if (filterStatus !== "all" && s.status !== filterStatus) return false;
    if (!q) return true;
    const text = `${profName(s.id)} ${s.employee_id} ${s.profile?.email ?? ""}`.toLowerCase();
    return text.includes(q.toLowerCase());
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">{t("staffDirectory")}</h1>
          <p className="text-sm text-muted-foreground mt-1">{filtered.length}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap w-full md:w-auto">
          <Can permission="hr.create">
            <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setEditingId(null); }}>
              <DialogTrigger asChild><Button className="gradient-primary text-primary-foreground w-full md:w-auto"><Plus className="me-2 size-4" />{t("addStaff")}</Button></DialogTrigger>
              <DialogContent className="max-w-3xl max-h-[85dvh] overflow-y-auto">
                <DialogHeader><DialogTitle>{editingId ? t("edit") : t("newStaff")}</DialogTitle></DialogHeader>
                <Tabs defaultValue="identity" className="w-full">
                  <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4 bg-muted/50 p-1 rounded-xl">
                    <TabsTrigger value="identity">{lang === "ar" ? "الهوية والصلاحيات" : "Identity & Access"}</TabsTrigger>
                    <TabsTrigger value="employment">{lang === "ar" ? "التوظيف" : "Employment"}</TabsTrigger>
                    <TabsTrigger value="payroll">{lang === "ar" ? "الرواتب والإجازات" : "Payroll & Leaves"}</TabsTrigger>
                    <TabsTrigger value="personal">{lang === "ar" ? "جهات الطوارئ" : "Emergency"}</TabsTrigger>
                  </TabsList>

                  <TabsContent value="identity" className="mt-4 space-y-3">
                    {!editingId && <div className="flex gap-2">
                      <Button type="button" size="sm" variant={mode === "new" ? "default" : "outline"} onClick={() => setMode("new")}>{lang === "ar" ? "+ مستخدم جديد" : "+ New user"}</Button>
                      <Button type="button" size="sm" variant={mode === "existing" ? "default" : "outline"} onClick={() => setMode("existing")}>{lang === "ar" ? "مستخدم موجود" : "Existing user"}</Button>
                    </div>}
                    {createdInfo && (
                      <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 p-4 rounded-lg flex flex-col gap-2 shadow-[0_0_20px_-5px_hsl(var(--success)/0.4)]">
                        <div className="font-semibold flex items-center gap-2">✓ {lang === "ar" ? "تم إنشاء المستخدم بنجاح" : "User created successfully"}</div>
                        <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                          <span className="text-emerald-700/70 dark:text-emerald-400/70">{t("email")}</span>
                          <span className="font-mono truncate">{createdInfo.email}</span>
                          <span className="text-emerald-700/70 dark:text-emerald-400/70">{t("password")}</span>
                          <span className="flex items-center gap-2">
                            <span className="font-mono text-base font-bold px-2 py-0.5 rounded bg-emerald-500/15">{createdInfo.password}</span>
                            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => { navigator.clipboard.writeText(createdInfo.password); toast.success(lang === "ar" ? "تم النسخ" : "Copied"); }}><Copy className="size-3.5" /></Button>
                          </span>
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {editingId ? null : mode === "existing" ? (
                        <div className="space-y-2 sm:col-span-2"><Label>{t("fullName")}</Label>
                          <Select value={form.profile_id} onValueChange={(v) => setForm({ ...form, profile_id: v })}>
                            <SelectTrigger><SelectValue placeholder={t("selectStaff")} /></SelectTrigger>
                            <SelectContent>{availableProfiles.map((p) => <SelectItem key={p.id} value={p.id}>{p.full_name ?? p.email}</SelectItem>)}</SelectContent>
                          </Select>
                        </div>
                      ) : (
                        <>
                          <div className="space-y-2"><Label>{t("fullName")}</Label>
                            <Input value={newUser.full_name} onChange={(e) => setNewUser({ ...newUser, full_name: e.target.value })} placeholder={lang === "ar" ? "أحمد علي" : "Ahmed Ali"} />
                          </div>
                          <div className="space-y-2"><Label>{t("email")}</Label>
                            <Input type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} placeholder="user@example.com" />
                          </div>
                          <div className="space-y-2"><Label>{t("role")}</Label>
                            <Select value={newUser.role} onValueChange={(v) => setNewUser({ ...newUser, role: v })}>
                              <SelectTrigger><SelectValue /></SelectTrigger>
                              <SelectContent>{ROLES.map((r) => <SelectItem key={r} value={r}>{roleLabel(r, lang)}</SelectItem>)}</SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-2"><Label>{lang === "ar" ? "كلمة المرور (اختياري)" : "Password (optional)"}</Label>
                            <Input value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} placeholder={lang === "ar" ? "تُولَّد تلقائياً إن تُركت فارغة" : "Auto-generated if empty"} minLength={MIN_STAFF_PASSWORD_LENGTH} />
                            <p className="text-xs text-muted-foreground">{staffPasswordMinimumCopy(lang)}</p>
                          </div>
                        </>
                      )}
                      <div className="space-y-2 sm:col-span-2"><Label>{t("branch")}</Label>
                        <Select value={currentBranchId ?? "none"} disabled>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">— {t("none")} —</SelectItem>
                            {branches.filter((b) => b.id === currentBranchId).map((b) => (
                              <SelectItem key={b.id} value={b.id}>{lang === "ar" ? b.name_ar : b.name_en}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="employment" className="mt-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-2"><Label>{t("position")}</Label>
                        <JobRoleSelect
                          value={form.position_id}
                          onChange={(v) => {
                            const selected = positions.find((p) => p.id === v);
                            setForm({
                              ...form,
                              position_id: v ?? "",
                              department_id: selected?.department_id ?? form.department_id,
                            });
                          }}
                        />
                      </div>
                      <div className="space-y-2"><Label>{t("department")}</Label>
                        <Select
                          value={form.department_id || "none"}
                          onValueChange={(v) => {
                            const departmentId = v === "none" ? "" : v;
                            const selectedPosition = positions.find((p) => p.id === form.position_id);
                            setForm({
                              ...form,
                              department_id: departmentId,
                              position_id:
                                selectedPosition?.department_id && selectedPosition.department_id !== departmentId
                                  ? ""
                                  : form.position_id,
                            });
                          }}
                        >
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent><SelectItem value="none">— {t("none")} —</SelectItem>{depts.map((d) => <SelectItem key={d.id} value={d.id}>{lang === "ar" ? d.name_ar : d.name_en}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2"><Label>{t("hireDate")}</Label><Input type="date" value={form.hire_date} onChange={(e) => setForm({ ...form, hire_date: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("contractType")}</Label>
                        <Select value={form.contract_type} onValueChange={(v) => setForm({ ...form, contract_type: v })}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="full_time">{t("fullTime")}</SelectItem>
                            <SelectItem value="part_time">{t("partTime")}</SelectItem>
                            <SelectItem value="contract">{t("contract")}</SelectItem>
                            <SelectItem value="freelance">{t("freelance")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2"><Label>{t("weeklyHours")}</Label><Input type="number" value={form.working_hours_per_week} onChange={(e) => setForm({ ...form, working_hours_per_week: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("nationalId")}</Label><Input value={form.national_id} onChange={(e) => setForm({ ...form, national_id: e.target.value })} /></div>
                    </div>
                  </TabsContent>

                  <TabsContent value="payroll" className="mt-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-2"><Label>{t("salary")}</Label><Input type="number" value={form.salary} onChange={(e) => setForm({ ...form, salary: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("commissionPercent")}</Label><Input type="number" step="0.01" min="0" max="100" value={form.commission_percent} onChange={(e) => setForm({ ...form, commission_percent: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("bankName")}</Label><Input value={form.bank_name} onChange={(e) => setForm({ ...form, bank_name: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("bankAccount")}</Label><Input value={form.bank_account} onChange={(e) => setForm({ ...form, bank_account: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("annualLeave")}</Label><Input type="number" value={form.annual_leave_balance} onChange={(e) => setForm({ ...form, annual_leave_balance: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("sickLeave")}</Label><Input type="number" value={form.sick_leave_balance} onChange={(e) => setForm({ ...form, sick_leave_balance: e.target.value })} /></div>
                    </div>
                  </TabsContent>

                  <TabsContent value="personal" className="mt-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-2"><Label>{t("dob")}</Label><Input type="date" value={form.date_of_birth} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} /></div>
                      <div className="space-y-2 sm:col-span-2"><Label>{t("address")}</Label><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("emergencyContact")}</Label><Input value={form.emergency_contact_name} onChange={(e) => setForm({ ...form, emergency_contact_name: e.target.value })} /></div>
                      <div className="space-y-2"><Label>{t("emergencyPhone")}</Label><Input value={form.emergency_contact_phone} onChange={(e) => setForm({ ...form, emergency_contact_phone: e.target.value })} /></div>
                    </div>
                  </TabsContent>
                </Tabs>
                <DialogFooter>
                  <Button variant="ghost" onClick={() => { setOpen(false); setCreatedInfo(null); }}>{t("cancel")}</Button>
                  <Button className="gradient-primary text-primary-foreground" onClick={save} disabled={creatingUser}>{creatingUser ? "..." : t("save")}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </Can>
        </div>
      </div>
      <div className="bg-card border shadow-sm rounded-lg p-2 flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} className="ps-9 border-0 bg-transparent focus-visible:ring-1" />
        </div>
        <Select value={filterDept} onValueChange={setFilterDept}>
          <SelectTrigger className="w-full sm:w-44"><SelectValue placeholder={t("department")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("filterAll") || "All"}</SelectItem>{depts.map((d) => <SelectItem key={d.id} value={d.id}>{lang === "ar" ? d.name_ar : d.name_en}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={filterStatus} onValueChange={setFilterStatus}>
          <SelectTrigger className="w-full sm:w-36"><SelectValue placeholder={t("status")} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("filterAll") || "All"}</SelectItem>
            <SelectItem value="active">{t("statusActive")}</SelectItem>
            <SelectItem value="on_leave">{t("statusOnLeave")}</SelectItem>
            <SelectItem value="terminated">{t("statusTerminated")}</SelectItem>
            <SelectItem value="suspended">{t("statusSuspended")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map((s) => (
          <Card key={s.id} className="relative p-5 shadow-card hover:shadow-elegant hover:-translate-y-0.5 transition-all duration-200 group">
            <Badge
              variant="outline"
              className={`absolute top-3 end-3 ${s.status === "active" ? "status-completed" : "status-departed"}`}
            >
              {statusLabel(s.status, t)}
            </Badge>
            <div className="absolute bottom-3 end-3 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-8" aria-label={t("actions")} onClick={(e) => e.stopPropagation()}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <Can permission="hr.edit">
                    <DropdownMenuItem onClick={() => openEdit(s)}>
                      <Edit3 className="size-4 me-2" /> {t("edit")}
                    </DropdownMenuItem>
                  </Can>
                  <DropdownMenuSeparator />
                  <Can permission="hr.delete">
                    <DropdownMenuItem onClick={() => setPendingDelete(s)} className="text-destructive focus:text-destructive">
                      <Trash2 className="size-4 me-2" /> {t("delete")}
                    </DropdownMenuItem>
                  </Can>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <Link to={`/hr/staff/${s.id}`} className="flex items-start gap-4 min-w-0">
              <div className="size-16 shrink-0 rounded-full bg-primary/10 text-primary flex items-center justify-center overflow-hidden ring-2 ring-primary/10 ring-offset-2 ring-offset-card">
                {s.profile_image_url ? <img decoding="async" loading="lazy" src={s.profile_image_url} alt="" className="w-full h-full object-cover" /> : <User className="size-7" />}
              </div>
              <div className="flex-1 min-w-0 pe-16">
                <div className="text-lg font-semibold truncate leading-tight">{profName(s.id)}</div>
                <div className="text-xs text-muted-foreground font-mono mt-0.5">{s.employee_id}</div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-md bg-muted text-foreground/80">
                    <Briefcase className="size-3 text-primary" /> {posName(s.position_id)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-md bg-muted text-foreground/80">
                    <Building2 className="size-3 text-primary" /> {deptName(s.department_id)}
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <Banknote className="size-4 text-emerald-500" />
                  <span className="tabular-nums">{formatMoney(s.salary, lang, s.salary_currency)}</span>
                </div>
              </div>
            </Link>
          </Card>
        ))}
        {filtered.length === 0 && <Card className="p-10 col-span-full text-center text-muted-foreground">No staff members found.</Card>}
      </div>

      <AlertDialog open={!!pendingDelete} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{lang === "ar" ? "حذف الموظف" : "Delete staff member"}</AlertDialogTitle>
            <AlertDialogDescription>
              {lang === "ar"
                ? "هل أنت متأكد من حذف هذا الموظف؟ لا يمكن التراجع عن هذا الإجراء."
                : "Are you sure you want to delete this staff member? This action cannot be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { if (pendingDelete) { softDelete(pendingDelete); setPendingDelete(null); } }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

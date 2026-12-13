import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Plus, Activity, AlertCircle } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Combobox } from "@/components/ui/combobox";
import { usePatientSearch } from "@/hooks/usePatientSearch";
import {
  PATIENT_PICKER_LIMIT,
  fetchPatientOption,
  patientPickerCopy,
  pickedPatientLabel,
  type PatientOption,
} from "@/lib/patientSearch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ListSkeleton } from "@/components/ListSkeleton";
import { Can } from "@/components/Can";
import { useAuthorization } from "@/lib/authz/useAuthorization";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { supabase } from "@/integrations/supabase/client";
import { formatDate } from "@/lib/format";
import { patientDisplayName } from "@/lib/patientName";
import { doctorDisplayName } from "@/lib/doctorName";
import { enumLabel } from "@/lib/enumLabels";
import { toast } from "sonner";
import { localDateOnly } from "@/lib/localDate";
import { useDataSync } from "@/lib/dataSync";

type Patient = { id: string; first_name_en?: string; last_name_en?: string; first_name_ar?: string; last_name_ar?: string; name_language?: "ar" | "en" | null; patient_code?: number };
type Therapist = {
  id: string;
  employee_id?: string | null;
  profile?: { full_name?: string | null; full_name_en?: string | null; full_name_ar?: string | null; email?: string | null } | null;
  position?: { title_en?: string | null; title_ar?: string | null } | null;
};

export default function PhysioCases() {
  const { t, lang } = useI18n();
  const { currentBranchId, branchSelectionReady } = useBranch();
  const navigate = useNavigate();
  // R2: canonical authorization entry point.
  const { authz } = useAuthorization("PhysioCases");
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const patientSearch = usePatientSearch({ ready: branchSelectionReady, branchId: currentBranchId, lang });
  const pickerCopy = patientPickerCopy(lang);
  const [patientEcho, setPatientEcho] = useState<PatientOption | null>(null);
  const [therapists, setTherapists] = useState<Therapist[]>([]);
  const [open, setOpen] = useState(false);
  const loadRequestRef = useRef(0);
  const optionsRequestRef = useRef(0);
  const [form, setForm] = useState<any>({
    patient_id: "", therapist_id: "", diagnosis: "", treatment_goal: "",
    treatment_plan: "", start_date: localDateOnly(new Date()),
    expected_sessions: 10, notes: "",
  });

  const load = async () => {
    const requestId = ++loadRequestRef.current;
    const branchId = currentBranchId;
    if (!branchSelectionReady || !branchId) { setItems([]); setLoading(false); setLoadError(null); return; }
    setLoading(true); setLoadError(null);
    const { data, error } = await supabase
      .from("physio_cases" as any)
      .select("*, patients(first_name_en,last_name_en,first_name_ar,last_name_ar,name_language,patient_code)")
      .eq("branch_id", branchId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });
    if (requestId !== loadRequestRef.current) return;
    if (error) setLoadError(error.message);
    setItems((data as any) ?? []);
    setLoading(false);
  };

  // The list never loaded on mount: `load` was defined but nothing invoked it,
  // so the page sat on the skeleton forever (it only refreshed after creating
  // a case). Load on mount and whenever the active branch changes.
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchSelectionReady, currentBranchId]);

  useEffect(() => {
    const requestId = ++optionsRequestRef.current;
    const branchId = currentBranchId;
    if (!branchSelectionReady || !branchId) {
      setTherapists([]);
      return;
    }
    let active = true;
    (async () => {
      const { data } = await supabase.from("staff_profiles")
        .select("id,employee_id,profile:profiles!staff_profiles_id_fkey(full_name,email),position:staff_positions(title_en,title_ar)")
        .eq("branch_id", branchId)
        .eq("status", "active")
        .is("deleted_at", null)
        .limit(500);
      if (!active || requestId !== optionsRequestRef.current) return;
      const CLINICAL = /(doctor|physio|therapist|physical\s*therap|طبيب|علاج\s*طبيعي|أخصائي\s*علاج|معالج)/i;
      const filtered = ((data as any) ?? []).filter((s: any) => {
        const en = s.position?.title_en ?? "";
        const ar = s.position?.title_ar ?? "";
        return CLINICAL.test(en) || CLINICAL.test(ar);
      });
      setTherapists(filtered);
    })();
    return () => { active = false; };
  }, [branchSelectionReady, currentBranchId]);

  // Open creation dialog pre-filled when navigated with ?patient=<id>&new=1
  useEffect(() => {
    const pid = searchParams.get("patient");
    const aid = searchParams.get("appointment");
    const isNew = searchParams.get("new") === "1";
    if (pid && isNew && authz.can("medical_records.create")) {
      // aid is set when the case was started from a completed appointment, so
      // the resulting case records which visit opened the course of treatment.
      setForm((f: any) => ({ ...f, patient_id: pid, appointment_id: aid || null }));
      setOpen(true);
      const p = new URLSearchParams(searchParams);
      p.delete("new");
      setSearchParams(p, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // The case can be opened with ?patient=<id>, and one page of search results will
  // usually not contain that row; the picker still has to name it.
  useEffect(() => {
    if (!form.patient_id) { setPatientEcho(null); return; }
    let active = true;
    void fetchPatientOption(supabase, { id: form.patient_id, lang }).then((row) => {
      if (active) setPatientEcho(row);
    });
    return () => { active = false; };
  }, [form.patient_id, lang]);

  useDataSync(["patients"], () => patientSearch.reload());

  const patientName = (p: Patient | null | undefined) => patientDisplayName(p, lang);

  const create = async () => {
    if (!branchSelectionReady || !currentBranchId) { toast.error(lang === "ar" ? "اختر فرعًا أولًا" : "Select a branch first"); return; }
    if (!form.patient_id) { toast.error(lang === "ar" ? "المريض مطلوب" : "Patient is required"); return; }
    const { data: u } = await supabase.auth.getUser();
    const payload: any = {
      ...form,
      branch_id: currentBranchId,
      therapist_id: form.therapist_id || null,
      appointment_id: form.appointment_id || null,
      expected_sessions: Number(form.expected_sessions) || 0,
      created_by: u.user?.id ?? null,
    };
    // .select("id") so we can navigate straight to the record we just
    // created -- never by re-querying/sorting for "the latest one".
    const { data: inserted, error } = await supabase
      .from("physio_cases" as any)
      .insert(payload)
      .select("id")
      .single();
    if (error) { toast.error(error.message); return; }
    const newCaseId = (inserted as any)?.id as string | undefined;
    toast.success(t("saved") ?? "Saved", newCaseId ? {
      action: {
        label: lang === "ar" ? "عرض السجل" : "View Record",
        onClick: () => navigate(`/physio/${newCaseId}`),
      },
    } : undefined);
    setOpen(false);
    setForm({ ...form, patient_id: "", appointment_id: null, diagnosis: "", treatment_goal: "", treatment_plan: "", notes: "" });
    load();
  };

  const statusVariant = (s: string) =>
    s === "active" ? "status-progress" : s === "completed" ? "status-completed" : s === "paused" ? "status-pending" : "status-cancelled";

  const statusLabel = (s: string) => enumLabel("physio_case_status", s, lang);

  const therapistLabel = (s: Therapist) => {
    const name = doctorDisplayName(s.profile, lang).trim() || s.employee_id || s.id.slice(0, 8);
    const title = lang === "ar" ? s.position?.title_ar : s.position?.title_en;
    return title ? `${name} · ${title}` : name;
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">{lang === "ar" ? "العلاج الطبيعي" : "Physical Therapy"}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {lang === "ar" ? `${items.length} حالة` : `${items.length} case${items.length === 1 ? "" : "s"}`}
          </p>
        </div>
        <Can module="medical_records" action="create">
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button className="gradient-primary text-primary-foreground"><Plus className="me-2 size-4" />{lang === "ar" ? "حالة جديدة" : "New case"}</Button>
          </DialogTrigger>
          <DialogContent className="max-w-2xl w-[calc(100vw-2rem)] sm:w-full max-h-[90dvh] overflow-y-auto">
            <DialogHeader><DialogTitle>{lang === "ar" ? "حالة علاج طبيعي جديدة" : "New physiotherapy case"}</DialogTitle></DialogHeader>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="md:col-span-2">
                <Label>{lang === "ar" ? "المريض" : "Patient"}</Label>
                <Combobox
                  options={patientSearch.options.map((p) => ({
                    value: p.id,
                    label: p.label,
                    detail: p.phone ?? undefined,
                  }))}
                  value={form.patient_id}
                  onChange={(next) => setForm({ ...form, patient_id: next })}
                  placeholder={lang === "ar" ? "اختر المريض" : "Select patient"}
                  searchPlaceholder={pickerCopy.searchPlaceholder}
                  emptyText={patientSearch.failed ? pickerCopy.failed : pickerCopy.empty}
                  searchingText={pickerCopy.searching}
                  hintText={patientSearch.options.length >= PATIENT_PICKER_LIMIT ? pickerCopy.truncated : undefined}
                  selectedLabel={pickedPatientLabel(patientEcho, patientSearch.options, form.patient_id)}
                  searching={patientSearch.searching}
                  onSearch={patientSearch.search}
                />
              </div>
              <div>
                <Label>{lang === "ar" ? "المعالج" : "Therapist"}</Label>
                <Select value={form.therapist_id || "_none"} onValueChange={(v) => setForm({ ...form, therapist_id: v === "_none" ? "" : v })}>
                  <SelectTrigger><SelectValue placeholder={lang === "ar" ? "المعالج" : "Therapist"} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="_none">—</SelectItem>
                    {therapists.length === 0 ? (
                      <div className="px-2 py-3 text-sm text-muted-foreground text-center">
                        {lang === "ar" ? "لا يوجد أطباء متاحون" : "No providers available"}
                      </div>
                    ) : therapists.map(s => (
                      <SelectItem key={s.id} value={s.id}>{therapistLabel(s)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{lang === "ar" ? "تاريخ البدء" : "Start date"}</Label>
                <Input type="date" value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} />
              </div>
              <div>
                <Label>{lang === "ar" ? "عدد الجلسات المتوقعة" : "Expected sessions"}</Label>
                <Input type="number" min={0} value={form.expected_sessions} onChange={e => setForm({ ...form, expected_sessions: e.target.value })} />
              </div>
              <div>
                <Label>{lang === "ar" ? "الحالة" : "Status"}</Label>
                <div className="text-sm text-muted-foreground py-2">{lang === "ar" ? "نشطة (افتراضي)" : "Active (default)"}</div>
              </div>
              <div className="md:col-span-2">
                <Label>{lang === "ar" ? "التشخيص / الشكوى" : "Diagnosis / complaint"}</Label>
                <Input value={form.diagnosis} onChange={e => setForm({ ...form, diagnosis: e.target.value })} />
              </div>
              <div className="md:col-span-2">
                <Label>{lang === "ar" ? "هدف العلاج" : "Treatment goal"}</Label>
                <Input value={form.treatment_goal} onChange={e => setForm({ ...form, treatment_goal: e.target.value })} />
              </div>
              <div className="md:col-span-2">
                <Label>{lang === "ar" ? "خطة العلاج" : "Treatment plan"}</Label>
                <Textarea rows={3} value={form.treatment_plan} onChange={e => setForm({ ...form, treatment_plan: e.target.value })} />
              </div>
              <div className="md:col-span-2">
                <Label>{lang === "ar" ? "ملاحظات" : "Notes"}</Label>
                <Textarea rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>{t("cancel") ?? "Cancel"}</Button>
              <Button onClick={create} className="gradient-primary text-primary-foreground">{t("save") ?? "Save"}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </Can>
      </div>

      <Card className="shadow-card overflow-hidden">
        {loading ? (
          <ListSkeleton rows={6} />
        ) : loadError ? (
          <div className="p-10 text-center text-destructive flex flex-col items-center gap-2">
            <AlertCircle className="size-5" />
            <div className="text-sm">{loadError}</div>
            <Button variant="outline" size="sm" onClick={load}>{lang === "ar" ? "إعادة المحاولة" : "Retry"}</Button>
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-muted-foreground">{lang === "ar" ? "لا توجد حالات علاج طبيعي بعد." : "No physiotherapy cases yet."}</div>
        ) : (
          <div className="divide-y divide-border">
            {items.map(c => (
              <Link to={`/physio/${c.id}`} key={c.id} className="flex items-center gap-4 p-4 hover:bg-muted/40 transition-colors">
                <Activity className="size-5 text-muted-foreground" />
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate" dir="auto">{patientName(c.patients)}</div>
                  <div className="text-xs text-muted-foreground truncate">{c.diagnosis || "—"} · {lang === "ar" ? "بدء" : "start"} {formatDate(c.start_date, lang)} · {c.expected_sessions} {lang === "ar" ? "جلسة" : "sessions"}</div>
                </div>
                <Badge variant="outline" className={statusVariant(c.status)}>{statusLabel(c.status)}</Badge>
              </Link>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Upload, FileText, Trash2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useI18n } from "@/contexts/I18nContext";
import { documentTypeLabel } from "@/lib/enumKeys";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";
import { toast } from "sonner";
import { formatDate } from "@/lib/format";
import { useDataSync } from "@/lib/dataSync";
import { Can } from "@/components/Can";
import { logPhiAccess } from "@/lib/observability/phiAudit";

type Props = { patientId: string; autoOpenUpload?: boolean };

export default function PatientDocumentsTab({ patientId, autoOpenUpload }: Props) {
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const [docs, setDocs] = useState<any[]>([]);
  const [uploadType, setUploadType] = useState<string>("other");
  const [uploading, setUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const phiLogged = useRef(false);

  const load = async () => {
    const { data } = await supabase
      .from("patient_documents")
      .select("*")
      .eq("patient_id", patientId)
      .order("created_at", { ascending: false })
      .limit(200);
    setDocs(data ?? []);
    // Task B: log PHI access once after data arrives, guarded against re-fires.
    if (data !== null) {
      if (!phiLogged.current) {
        phiLogged.current = true;
        logPhiAccess("document", patientId, { patientId });
      }
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [patientId]);
  useDataSync(["patient_documents"], () => load());

  useEffect(() => {
    if (autoOpenUpload) inputRef.current?.click();
  }, [autoOpenUpload]);

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const ALLOWED_MIME = new Set([
      "image/jpeg","image/png","image/webp","image/gif","application/pdf","application/dicom",
    ]);
    const ALLOWED_EXT = /\.(jpe?g|png|webp|gif|pdf|dcm|dicom)$/i;
    const MAX_SIZE = 20 * 1024 * 1024;
    setUploading(true);
    for (const file of Array.from(files)) {
      if (file.size > MAX_SIZE) { toast.error(`${file.name}: > 20 MB`); continue; }
      const mimeOk = file.type && ALLOWED_MIME.has(file.type);
      const extOk = ALLOWED_EXT.test(file.name);
      if (!mimeOk && !extOk) { toast.error(`${file.name}: unsupported`); continue; }
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_{2,}/g, "_").slice(0, 100) || "file";
      const path = `${patientId}/${Date.now()}-${safeName}`;
      const { error: upErr } = await supabase.storage.from("patient-docs").upload(path, file);
      if (upErr) { toast.error(upErr.message); continue; }
      await supabase.from("patient_documents").insert({
        patient_id: patientId, document_type: uploadType as any,
        title_en: file.name, title_ar: file.name,
        file_url: path, file_name: file.name, file_size: file.size, uploaded_by: user?.id,
      });
    }
    setUploading(false);
    toast.success(t("uploaded"));
    load();
  };

  const open = async (path: string) => {
    const { data } = await supabase.storage.from("patient-docs").createSignedUrl(path, 3600);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank");
  };
  const remove = async (d: any) => {
    setDeleting(true);
    try {
      // Row first, object second — the same order the record editor's documents
      // tab uses. A filtered-out delete must leave the stored file intact.
      const { data, error } = await supabase.from("patient_documents").delete().eq("id", d.id).select("id");
      if (error) { load(); return toast.error(error.message); }
      if (rowsWritten(data) === 0) { load(); return toast.error(notConfirmedCopy(lang, "delete")); }
      await supabase.storage.from("patient-docs").remove([d.file_url]);
      toast.success(t("delete"));
      load();
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  return (
    <div className="space-y-4">
      <Can permission="medical_records.create">
        <Card className="p-4 shadow-card">
          <div className="grid sm:grid-cols-[1fr_auto] gap-3 items-end">
            <div className="space-y-1.5">
              <Label>{t("documentType")}</Label>
              <Select value={uploadType} onValueChange={setUploadType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="lab_result">{t("docLabResult")}</SelectItem>
                  <SelectItem value="xray">{t("docXray")}</SelectItem>
                  <SelectItem value="mri">{t("docMri")}</SelectItem>
                  <SelectItem value="ct_scan">{t("docCt")}</SelectItem>
                  <SelectItem value="report">{t("docReport")}</SelectItem>
                  <SelectItem value="other">{t("docOther")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="cursor-pointer flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-dashed border-border hover:bg-muted/40 text-sm">
              <Upload className="size-4" />{uploading ? t("uploading") : t("uploadFile")}
              <input
                ref={inputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => upload(e.target.files)}
                disabled={uploading}
              />
            </label>
          </div>
        </Card>
      </Can>

      {docs.length === 0 ? (
        <div className="p-10 text-center text-muted-foreground">{t("noDocuments")}</div>
      ) : (
        <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-3">
          {docs.map((d) => (
            <Card key={d.id} className="p-3 shadow-card flex items-center gap-3">
              <div className="size-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                <FileText className="size-5" />
              </div>
              <div className="flex-1 min-w-0">
                <button onClick={() => open(d.file_url)} className="text-sm font-medium truncate text-start hover:underline block w-full">
                  {lang === "ar" ? (d.title_ar || d.title_en) : (d.title_en || d.title_ar)}
                </button>
                <div className="text-xs text-muted-foreground truncate">
                  {documentTypeLabel(d.document_type, t)} · {formatDate(d.created_at, lang)}
                  {d.uploaded_via === "patient_portal" ? (lang === "ar" ? " · من بوابة المريض" : " · from patient portal") : ""}
                </div>
                {d.review_status === "pending" ? (
                  <button
                    className="mt-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-200"
                    onClick={async () => {
                      const { data, error } = await supabase.from("patient_documents")
                        .update({ review_status: "reviewed", reviewed_by: user?.id, reviewed_at: new Date().toISOString() } as any)
                        .eq("id", d.id)
                        .select("id");
                      if (error || rowsWritten(data) === 0) toast.error(error?.message ?? notConfirmedCopy(lang, "save")); else { toast.success(lang === "ar" ? "تمت المراجعة" : "Marked reviewed"); load(); }
                    }}
                  >
                    {lang === "ar" ? "بانتظار المراجعة — اضغط بعد مراجعته" : "Awaiting review — click when reviewed"}
                  </button>
                ) : null}
              </div>
              <Can permission="medical_records.delete">
                <Button variant="ghost" size="icon" onClick={() => setDeleteTarget(d)}>
                  <Trash2 className="size-4 text-destructive" />
                </Button>
              </Can>
            </Card>
          ))}
        </div>
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && !deleting && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{lang === "ar" ? "حذف المستند؟" : "Delete this document?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {lang === "ar"
                ? `سيُحذف «${deleteTarget?.title_ar || deleteTarget?.title_en || deleteTarget?.file_name || ""}» وملفه نهائياً من سجل هذا المريض. لا يمكن التراجع.`
                : `${deleteTarget?.title_en || deleteTarget?.file_name || ""} and its stored file will be removed from this patient's record permanently. This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteTarget && remove(deleteTarget)}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? (lang === "ar" ? "جارٍ الحذف..." : "Deleting...") : t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

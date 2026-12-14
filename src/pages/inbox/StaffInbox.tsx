import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot,
  Check,
  ChevronLeft,
  Flame,
  Inbox,
  RefreshCw,
  UserRound,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuthorization } from "@/lib/authz/useAuthorization";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { formatClinicTimestamp } from "@/lib/clinicTime";
import { cn } from "@/lib/utils";
import {
  filterConversations,
  intentBand,
  isHumanHandled,
  isMissingReviewTableError,
  latestReviewByConversation,
  scopeConversations,
  scopeMessages,
  type InboxConversation,
  type InboxFilter,
  type InboxMessage,
  type NightlyReview,
} from "@/lib/staffInbox";

// Staff inbox (phase 1, slice 1) — read/display only.
// Conversations and messages are shown for the active branch; the nightly
// review (PR #313) adds a summary, booking-intent score and a follow-up
// DRAFT per conversation. Approving/rejecting a draft and taking over a
// conversation are internal state changes only: nothing here sends a
// WhatsApp message, and the channel itself is not activated by this page.
// If the nightly-review tables do not exist yet, the inbox still works and
// simply shows no review data.

type PatientName = { id: string; name: string; phone: string | null };

const TAG_LABELS: Record<string, { ar: string; en: string }> = {
  hot_lead: { ar: "نية حجز عالية", en: "Hot lead" },
  needs_follow_up: { ar: "محتاج متابعة", en: "Needs follow-up" },
  price_objection: { ar: "اعتراض على السعر", en: "Price objection" },
  waiting_reply: { ar: "في انتظار رد", en: "Waiting reply" },
  booked: { ar: "حجز", en: "Booked" },
  complaint: { ar: "شكوى", en: "Complaint" },
  cold: { ar: "بارد", en: "Cold" },
  other: { ar: "أخرى", en: "Other" },
};

export default function StaffInbox() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, branchSelectionReady, subscription } = useBranch();
  const { authz } = useAuthorization();
  const { toast } = useToast();
  const canEdit = authz.can("leads.edit");
  const tenantId = subscription?.tenant_id ?? null;

  const [conversations, setConversations] = useState<InboxConversation[]>([]);
  const [patients, setPatients] = useState<Map<string, PatientName>>(new Map());
  const [reviews, setReviews] = useState<Map<string, NightlyReview>>(new Map());
  const [reviewsAvailable, setReviewsAvailable] = useState(false);
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!branchSelectionReady || !currentBranchId) return;
    setLoading(true);
    const { data, error } = await supabase
      .from("conversations")
      .select(
        "id, tenant_id, branch_id, channel, external_contact_id, patient_id, status, handoff_reason, handoff_at, last_message_at, created_at, updated_at",
      )
      .or(`branch_id.eq.${currentBranchId},branch_id.is.null`)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(100);
    if (error) {
      setConversations([]);
      setLoading(false);
      return;
    }
    const scoped = scopeConversations(
      (data ?? []) as InboxConversation[],
      tenantId,
      currentBranchId,
    );
    setConversations(scoped);

    const patientIds = [
      ...new Set(scoped.map((c) => c.patient_id).filter(Boolean)),
    ] as string[];
    if (patientIds.length > 0) {
      const { data: patientRows } = await supabase
        .from("patients")
        .select("id, first_name_ar, last_name_ar, first_name_en, last_name_en, phone")
        .in("id", patientIds);
      const byId = new Map<string, PatientName>();
      for (const row of patientRows ?? []) {
        const name =
          [row.first_name_ar, row.last_name_ar].filter(Boolean).join(" ") ||
          [row.first_name_en, row.last_name_en].filter(Boolean).join(" ") ||
          "";
        byId.set(row.id, { id: row.id, name, phone: row.phone });
      }
      setPatients(byId);
    } else {
      setPatients(new Map());
    }

    // Nightly reviews (PR #313). The table may not exist yet — that is a
    // normal state, not an error: the inbox renders without review data.
    const reviewQuery = supabase
      .from("conversation_nightly_reviews" as never)
      .select(
        "id, tenant_id, branch_id, conversation_id, patient_id, review_date, summary, booking_intent_score, tag, follow_up_draft, approval_status, created_at",
      )
      .order("review_date", { ascending: false })
      .limit(200) as unknown as Promise<{
      data: NightlyReview[] | null;
      error: { code?: string; message?: string } | null;
    }>;
    const { data: reviewRows, error: reviewError } = await reviewQuery;
    if (reviewError) {
      setReviews(new Map());
      setReviewsAvailable(false);
      if (!isMissingReviewTableError(reviewError)) {
        console.warn("[staff-inbox] nightly reviews unavailable", reviewError);
      }
    } else {
      setReviews(latestReviewByConversation(reviewRows ?? [], tenantId));
      setReviewsAvailable(true);
    }
    setLoading(false);
  }, [branchSelectionReady, currentBranchId, tenantId]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(
    () => filterConversations(conversations, filter, reviews),
    [conversations, filter, reviews],
  );
  const selected = conversations.find((c) => c.id === selectedId) ?? null;
  const selectedReview = selected ? reviews.get(selected.id) : undefined;

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return;
    }
    let active = true;
    setMessagesLoading(true);
    supabase
      .from("messages")
      .select(
        "id, tenant_id, conversation_id, direction, sender_type, message_type, content, media_url, ai_generated, delivery_status, created_at",
      )
      .eq("conversation_id", selectedId)
      .order("created_at", { ascending: true })
      .limit(200)
      .then(({ data }) => {
        if (!active) return;
        setMessages(
          scopeMessages((data ?? []) as InboxMessage[], tenantId, selectedId),
        );
        setMessagesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedId, tenantId]);

  const displayName = (conversation: InboxConversation) => {
    const patient = conversation.patient_id
      ? patients.get(conversation.patient_id)
      : undefined;
    return (
      patient?.name ||
      patient?.phone ||
      conversation.external_contact_id ||
      (ar ? "بدون اسم" : "Unknown")
    );
  };

  // Internal state only — approving a draft never sends it.
  const decideDraft = async (
    review: NightlyReview,
    decision: "approved" | "rejected",
  ) => {
    setBusyId(review.id);
    const update = supabase
      .from("conversation_nightly_reviews" as never)
      .update({ approval_status: decision } as never)
      .eq("id", review.id)
      .select("id") as unknown as Promise<{
      data: { id: string }[] | null;
      error: { message?: string } | null;
    }>;
    const { data, error } = await update;
    setBusyId(null);
    if (error || !data || data.length === 0) {
      toast({
        title: ar ? "ما اتحفظش القرار" : "Decision not saved",
        variant: "destructive",
      });
      return;
    }
    setReviews((prev) => {
      const next = new Map(prev);
      next.set(review.conversation_id, { ...review, approval_status: decision });
      return next;
    });
    toast({
      title:
        decision === "approved"
          ? ar
            ? "اتعتمدت المسودة — لسه ما اتبعتتش"
            : "Draft approved — not sent"
          : ar
            ? "اترفضت المسودة"
            : "Draft rejected",
    });
  };

  // Internal handoff state only — no message is sent to the patient.
  const toggleHandoff = async (conversation: InboxConversation) => {
    const toHuman = !isHumanHandled(conversation.status);
    setBusyId(conversation.id);
    const { data, error } = await supabase
      .from("conversations")
      .update(
        toHuman
          ? {
              status: "human_active",
              handoff_reason: "staff inbox takeover",
              handoff_at: new Date().toISOString(),
            }
          : { status: "ai_active", handoff_reason: null, handoff_at: null },
      )
      .eq("id", conversation.id)
      .select("id");
    setBusyId(null);
    if (error || !data || data.length === 0) {
      toast({
        title: ar ? "ما اتغيرتش الحالة" : "Status not changed",
        variant: "destructive",
      });
      return;
    }
    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversation.id
          ? { ...c, status: toHuman ? "human_active" : "ai_active" }
          : c,
      ),
    );
  };

  const filters: { key: InboxFilter; ar: string; en: string }[] = [
    { key: "all", ar: "الكل", en: "All" },
    { key: "ai", ar: "الوكيل", en: "Agent" },
    { key: "human", ar: "بشري", en: "Human" },
    ...(reviewsAvailable
      ? [{ key: "hot" as InboxFilter, ar: "نية حجز عالية", en: "Hot intent" }]
      : []),
  ];

  const statusBadge = (conversation: InboxConversation) =>
    isHumanHandled(conversation.status) ? (
      <Badge variant="secondary" className="gap-1">
        <UserRound className="size-3" aria-hidden />
        {ar ? "بشري" : "Human"}
      </Badge>
    ) : (
      <Badge variant="outline" className="gap-1">
        <Bot className="size-3" aria-hidden />
        {ar ? "الوكيل" : "Agent"}
      </Badge>
    );

  const intentBadge = (review: NightlyReview) => {
    const band = intentBand(review.booking_intent_score);
    return (
      <Badge
        variant={band === "hot" ? "default" : "outline"}
        className="gap-1"
      >
        {band === "hot" && <Flame className="size-3" aria-hidden />}
        {review.booking_intent_score}
        {ar ? " نية حجز" : " intent"}
      </Badge>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="flex items-center gap-2 text-lg font-bold">
          <Inbox className="size-5" aria-hidden />
          {ar ? "صندوق وارد الفريق" : "Team Inbox"}
        </h1>
        <div className="ms-auto flex items-center gap-1 overflow-x-auto">
          {filters.map((item) => (
            <Button
              key={item.key}
              size="sm"
              variant={filter === item.key ? "default" : "outline"}
              className="min-h-11 shrink-0"
              onClick={() => setFilter(item.key)}
            >
              {ar ? item.ar : item.en}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11 shrink-0"
            onClick={() => void load()}
            aria-label={ar ? "تحديث" : "Refresh"}
          >
            <RefreshCw className="size-4" aria-hidden />
          </Button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(300px,380px)_1fr]">
        {/* Conversation list — hidden on mobile while a chat is open */}
        <Card className={cn("min-h-0 overflow-hidden", selected && "hidden lg:block")}>
          <CardContent className="h-full overflow-y-auto p-0">
            {loading ? (
              <p className="p-4 text-sm text-muted-foreground" role="status">
                {ar ? "جارٍ تحميل المحادثات…" : "Loading conversations…"}
              </p>
            ) : visible.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                {ar
                  ? "مفيش محادثات لسه. أول ما قناة الواتساب تشتغل، المحادثات هتظهر هنا."
                  : "No conversations yet. They will appear here once the WhatsApp channel is live."}
              </p>
            ) : (
              <ul className="divide-y">
                {visible.map((conversation) => {
                  const review = reviews.get(conversation.id);
                  return (
                    <li key={conversation.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(conversation.id)}
                        className={cn(
                          "flex min-h-11 w-full flex-col gap-1 px-3 py-3 text-start hover:bg-muted/50",
                          selectedId === conversation.id && "bg-muted",
                        )}
                      >
                        <span className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-medium">
                            {displayName(conversation)}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {conversation.last_message_at
                              ? formatClinicTimestamp(
                                  conversation.last_message_at,
                                  ar ? "ar" : "en",
                                )
                              : ""}
                          </span>
                        </span>
                        <span className="flex flex-wrap items-center gap-1">
                          {statusBadge(conversation)}
                          {review && intentBadge(review)}
                          {review?.approval_status === "pending" &&
                            review.follow_up_draft && (
                              <Badge variant="secondary">
                                {ar ? "مسودة معلّقة" : "Draft pending"}
                              </Badge>
                            )}
                        </span>
                        {review && (
                          <span className="line-clamp-2 text-sm text-muted-foreground">
                            {review.summary}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Open conversation */}
        <Card className={cn("min-h-0 overflow-hidden", !selected && "hidden lg:block")}>
          <CardContent className="flex h-full flex-col p-0">
            {!selected ? (
              <p className="p-4 text-sm text-muted-foreground">
                {ar ? "اختار محادثة من القائمة." : "Pick a conversation."}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-11 lg:hidden"
                    onClick={() => setSelectedId(null)}
                    aria-label={ar ? "رجوع للقائمة" : "Back to list"}
                  >
                    <ChevronLeft className="size-4 rtl:rotate-180" aria-hidden />
                  </Button>
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {displayName(selected)}
                  </span>
                  {statusBadge(selected)}
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-11"
                      disabled={busyId === selected.id}
                      onClick={() => void toggleHandoff(selected)}
                    >
                      {isHumanHandled(selected.status)
                        ? ar
                          ? "رجّع للوكيل"
                          : "Return to agent"
                        : ar
                          ? "استلم بشرياً"
                          : "Take over"}
                    </Button>
                  )}
                </div>

                {selectedReview && (
                  <div className="space-y-2 border-b bg-muted/40 px-3 py-3">
                    <div className="flex flex-wrap items-center gap-1">
                      {intentBadge(selectedReview)}
                      <Badge variant="outline">
                        {TAG_LABELS[selectedReview.tag]?.[ar ? "ar" : "en"] ??
                          selectedReview.tag}
                      </Badge>
                      <span className="text-xs text-muted-foreground">
                        {ar ? "مراجعة ليلية" : "Nightly review"}{" "}
                        {selectedReview.review_date}
                      </span>
                    </div>
                    <p className="text-sm">{selectedReview.summary}</p>
                    {selectedReview.follow_up_draft && (
                      <div className="rounded-md border bg-background p-3">
                        <p className="mb-1 text-xs font-medium text-muted-foreground">
                          {ar
                            ? "مسودة متابعة — اعتمادها ما بيبعتهاش"
                            : "Follow-up draft — approving does not send it"}
                        </p>
                        <p className="whitespace-pre-wrap text-sm">
                          {selectedReview.follow_up_draft}
                        </p>
                        {selectedReview.approval_status === "pending" ? (
                          canEdit && (
                            <div className="mt-2 flex gap-2">
                              <Button
                                size="sm"
                                className="min-h-11"
                                disabled={busyId === selectedReview.id}
                                onClick={() =>
                                  void decideDraft(selectedReview, "approved")
                                }
                              >
                                <Check className="size-4" aria-hidden />
                                {ar ? "اعتماد" : "Approve"}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="min-h-11"
                                disabled={busyId === selectedReview.id}
                                onClick={() =>
                                  void decideDraft(selectedReview, "rejected")
                                }
                              >
                                <X className="size-4" aria-hidden />
                                {ar ? "رفض" : "Reject"}
                              </Button>
                            </div>
                          )
                        ) : (
                          <Badge variant="secondary" className="mt-2">
                            {selectedReview.approval_status === "approved"
                              ? ar
                                ? "معتمدة — لسه ما اتبعتتش"
                                : "Approved — not sent"
                              : ar
                                ? "مرفوضة"
                                : "Rejected"}
                          </Badge>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
                  {messagesLoading ? (
                    <p className="text-sm text-muted-foreground" role="status">
                      {ar ? "جارٍ تحميل الرسائل…" : "Loading messages…"}
                    </p>
                  ) : messages.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {ar ? "مفيش رسائل في المحادثة دي." : "No messages."}
                    </p>
                  ) : (
                    messages.map((message) => {
                      const outbound = message.direction === "outbound";
                      return (
                        <div
                          key={message.id}
                          className={cn(
                            "flex",
                            outbound ? "justify-start" : "justify-end",
                          )}
                        >
                          <div
                            className={cn(
                              "max-w-[85%] rounded-lg px-3 py-2 text-sm sm:max-w-[70%]",
                              outbound
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted",
                            )}
                          >
                            <p className="whitespace-pre-wrap break-words">
                              {message.content ??
                                (ar ? "[وسائط]" : "[media]")}
                            </p>
                            <p
                              className={cn(
                                "mt-1 text-xs",
                                outbound
                                  ? "text-primary-foreground/70"
                                  : "text-muted-foreground",
                              )}
                            >
                              {message.ai_generated
                                ? ar
                                  ? "الوكيل · "
                                  : "Agent · "
                                : ""}
                              {formatClinicTimestamp(
                                message.created_at,
                                ar ? "ar" : "en",
                              )}
                            </p>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

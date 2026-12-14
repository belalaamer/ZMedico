// ZMedico nightly conversation review (phase 1 slice 2, flag OFF).
//
// Pure helpers shared by the nightly-conversation-review Edge Function:
// the review prompt and a tolerant parser for the model output. No imports
// and no I/O here, so the repo test suite can drive this exact code.
//
// Hard rules baked into the prompt:
// - The follow-up is a DRAFT for a human to approve; it is never sent by
//   this layer, and the draft itself must not promise prices, slots, or
//   medical outcomes that were not already stated in the conversation.
// - No diagnosis, no invented facts, negation preserved (same lessons as
//   the memory-extraction prompt in _shared/memory.ts).

export const NIGHTLY_REVIEW_TAGS = [
  "hot_lead",
  "needs_follow_up",
  "price_objection",
  "waiting_reply",
  "booked",
  "complaint",
  "cold",
  "other",
] as const;

export type NightlyReviewTag = (typeof NIGHTLY_REVIEW_TAGS)[number];

export type NightlyReview = {
  summary: string;
  bookingIntentScore: number;
  tag: NightlyReviewTag;
  followUpDraft: string;
};

const TAG_SET = new Set<string>(NIGHTLY_REVIEW_TAGS);

export const NIGHTLY_REVIEW_PROMPT = `انت بتراجع محادثة واتساب بين عيادة علاج طبيعي ومريض أو عميل محتمل، عشان فريق الاستقبال يلاقي الصبح ملخص جاهز ومسودة متابعة يراجعها بنفسه قبل ما يبعت أي حاجة.
ارجع JSON بس بالشكل ده: {"summary": "...", "booking_intent_score": 0, "tag": "...", "follow_up_draft": "..."}
- summary: ملخص عربي قصير (سطرين لتلاتة) للي حصل في المحادثة: شكوى أو طلب المريض، آخر نقطة وصلت ليها المحادثة، وإيه اللي ناقص عشان يحجز. من كلام المحادثة بس، من غير استنتاج تشخيص أو أسباب.
- booking_intent_score: درجة نية الحجز من 0 لـ 100. قريب من 100 لو سأل عن موعد محدد أو أكد الحجز أو طلب يحجز فعلاً. في النص لو مهتم وبيسأل عن الأسعار أو الخدمة ولسه متردد. قريب من 0 لو رفض صراحة أو قال مش مهتم أو المحادثة خلصت من غير أي اهتمام. حافظ على النفي زي ما هو: «مش عايز أحجز» درجة قليلة مش عالية.
- tag: واحدة بس من: hot_lead (جاهز يحجز)، needs_follow_up (مهتم وسكت)، price_objection (اعتراض على السعر)، waiting_reply (مستني رد من العيادة)، booked (حجز فعلاً)، complaint (شكوى أو زعل)، cold (مش مهتم)، other (غير كده).
- follow_up_draft: مسودة رسالة متابعة قصيرة بالعامية المصرية، مهذبة ومخصصة للي قاله المريض، تنتهي بسؤال واضح عن الحجز أو الموعد المناسب. المسودة دي هيراجعها موظف قبل الإرسال. ممنوع تخترع أسعار أو مواعيد فاضية أو وعود علاجية مش مذكورة في المحادثة، وممنوع تشخيص. لو المريض حجز فعلاً أو رفض صراحة، خلي المسودة فاضية "".
- انسخ الجهة (شمال/يمين) والأرقام حرفياً زي ما اتقالت، وما تكتبش أرقام تليفونات أو بيانات دفع في أي حقل.`;

// Tolerant parse, same philosophy as parseExtractedFacts: one malformed
// generation degrades to "no review stored" (null) instead of a crash, and
// every field is clamped/whitelisted before it can reach the database.
export function parseNightlyReview(raw: string): NightlyReview | null {
  const text = raw.replace(/```json|```/g, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const summary = typeof parsed?.summary === "string" ? parsed.summary.trim() : "";
  if (!summary) return null;
  const rawScore = Number(parsed?.booking_intent_score);
  if (!Number.isFinite(rawScore)) return null;
  const bookingIntentScore = Math.min(100, Math.max(0, Math.round(rawScore)));
  const tag: NightlyReviewTag = TAG_SET.has(parsed?.tag) ? parsed.tag : "other";
  const followUpDraft = typeof parsed?.follow_up_draft === "string"
    ? parsed.follow_up_draft.trim().slice(0, 1000)
    : "";
  return {
    summary: summary.slice(0, 1000),
    bookingIntentScore,
    tag,
    followUpDraft,
  };
}

// Builds the model input for one conversation. Memory facts (already
// isolated to this tenant+patient by memory_recall) are assisting context
// only; the transcript stays the source of truth.
export function buildReviewInput(transcript: string, memoryFacts: string[]): string {
  if (memoryFacts.length === 0) return transcript;
  const lines = memoryFacts.map((f) => `- ${f}`);
  return [
    `ملحوظات سابقة عن نفس المريض (سياق مساعد بس، مش مصدر حقائق):`,
    ...lines,
    ``,
    `المحادثة:`,
    transcript,
  ].join("\n");
}

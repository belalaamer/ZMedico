# الأسرار المطلوبة قبل النشر — مين يعمل إيه

مفيش أي سر اتنشأ أو اتضبط لحد دلوقتي. دي القائمة الدقيقة وخطوات الإنشاء الآمنة.
القاعدة: الأسرار ما تعديش في الشات أبداً، ولا تتكتب في الريبو أو أي ملف.

## 1) CLOUDFLARE_ACCOUNT_ID (مش سر حساس، بس إعداد)
- معرّف حساب Cloudflare بتاع بلال (belalaamer@outlook.com).
- Muse يقدر يجيبه من موصّل Cloudflare المتصل أصلاً وقت النشر بموافقة بلال.
- يتحط كـ Edge Function secret بنفس الاسم.

## 2) CLOUDFLARE_WORKERS_AI_TOKEN (سر)
- API token من Cloudflare بأقل صلاحيات ممكنة: **Workers AI فقط** (Account → Workers AI → Read/Run)، على حساب بلال وحده، من غير أي صلاحية DNS أو Zones أو Billing.
- الإنشاء: بلال بنفسه من Cloudflare Dashboard → My Profile → API Tokens → Create Token → Custom token بصلاحية Workers AI بس. أو يوافق صراحة إن Muse ينشئه عبر الموصّل — بس الإنشاء الذاتي من بلال أأمن لأن القيمة ما تعديش على أي وسيط.
- القيمة تتحط مباشرة في Supabase Edge Function secrets (Dashboard → Project Settings → Edge Functions → Secrets) أو عبر Management API ‏`POST /v1/projects/{ref}/secrets` بجسم مصفوفة `[{"name":"...","value":"..."}]` — وده كتابة إنتاج محتاجة موافقة منفصلة وقتها.
- ملحوظة: أسماء الأسرار اللي بتبدأ بـ `SUPABASE_` مرفوضة من المنصة؛ أسماؤنا سليمة.
- تدوير/إلغاء: من نفس صفحة التوكنز في Cloudflare في أي وقت؛ تغيير السر في Supabase مش محتاج إعادة نشر للدوال.

## 3) MEMORY_RETAIN_CRON_SECRET (سر، بيتنشأ في Vault)
- بيتنشأ تلقائياً جوه قاعدة البيانات بمسودة `cron-retain.sql.draft` (قيمة عشوائية في Supabase Vault، مش مكتوبة في أي مكان).
- الخطوة اليدوية الوحيدة: نفس القيمة تتنسخ من Dashboard → Vault → `memory_retain_cron_secret` وتتحط كـ Edge Function secret باسم `MEMORY_RETAIN_CRON_SECRET`. اللي يعملها بلال بنفسه من الداشبورد، فالقيمة ما تعديش في الشات.
- ده نفس نمط `SEND_REMINDER_CRON_SECRET` الشغال في السيستم أصلاً.

## اللي مش مطلوب
- مفيش مفاتيح Supabase جديدة: الدوال بتستخدم `SUPABASE_URL` و`SUPABASE_SERVICE_ROLE_KEY` اللي المنصة بتحقنهم تلقائياً.
- مفيش مفتاح Gemini للذاكرة: النماذج كلها Cloudflare Workers AI (خصوصية + مجاني).

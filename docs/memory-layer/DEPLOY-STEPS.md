# خطوات النشر بالترتيب (كل خطوة بموافقة منفصلة — مفيش حاجة اتنفذت)

التحقق من التوثيق الرسمي (2026-12-12):
- نشر الدوال عبر Management API: `POST /v1/projects/{ref}/functions/deploy?slug=<slug>`
  بـ multipart/form-data (أجزاء `file` + جزء `metadata` JSON فيه
  `entrypoint_path` و`verify_jwt`). خيار `?bundleOnly=true` بيبني ويتحقق
  من الحزمة من غير تفعيل — نستخدمه أول مرة. النشر بيستبدل الدالة الحية
  ومفيش rollback إصدارات من الـ API، فالكود السابق لازم يفضل قابل
  لإعادة النشر من git.
- الأسرار: `POST /v1/projects/{ref}/secrets` بجسم مصفوفة JSON، وتغييرها
  مش محتاج إعادة نشر.
- الجدولة: pg_cron + pg_net بـ SQL، نفس نمط السيستم الحالي.
- الحالة الحية المتحققة قراءة فقط: 22 دالة، `ai-agent-respond` ‏
  verify_jwt=true إصدار 8، و9 دوال verify_jwt=false مطابقة للريبو.

## الترتيب
1. **نسخ الكود للريبو** (موافقة كتابة GitHub): `deploy/supabase/functions/`
   إلى `supabase/functions/` في ريبو ZMedico، وإلحاق `config.toml.snippet`
   بـ `supabase/config.toml`، وتحديث قائمة `edgeDeployConfig.test.ts`
   المتوقعة بإضافة `memory-retain`. من غير الخطوة دي أي نشر CLI لاحق
   ممكن يقلب verify_jwt بصمت.
2. **الأسرار** (موافقة + خطوة بلال اليدوية في SECRETS.md):
   `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_WORKERS_AI_TOKEN`.
3. **نشر memory-retain** (موافقة نشر): bundleOnly أولاً للتحقق من
   البناء، بعدين نشر فعلي بـ verify_jwt=false. اختبار دخان: نداء من غير
   سر = 403، نداء بالسر على محادثة وهمية/غير موجودة = رد متوقع،
   والـ flag لسه مقفول فمفيش أي تخزين.
4. **نشر ai-agent-respond المعدّلة** (موافقة نشر منفصلة — دي دالة حية):
   verify_jwt=true صراحة في metadata. اختبار دخان والـ flag مقفول:
   السلوك لازم يبقى مطابق للحالي حرفياً (recall بيرجع [] فوراً).
   الاحتفاظ بنسخة الكود الحالي (إصدار 8) جاهزة لإعادة النشر فوراً لو
   أي حاجة اختلفت.
5. **الجدولة** (موافقة كتابة SQL إنتاج): تطبيق `cron-retain.sql.draft`
   عبارة عبارة، وبعدين خطوة بلال اليدوية لنسخ سر الـ Vault لأسرار
   الدوال. والـ flag مقفول، الـ dispatcher مش هيلاقي أي tenant فمش
   هيعمل حاجة — آمن للتجربة.
6. **التفعيل pilot**: قرار بلال الصريح وحده — انظر PILOT-CHECKLIST.md.

## التراجع في أي لحظة (من الأسرع للأشمل)
1. إيقاف الـ flag (حذف صف الإعدادات أو memory_enabled=false): الذاكرة
   بتقف فوراً في الاتجاهين، من غير حذف أي حاجة. ده زر الإيقاف الأساسي.
2. إلغاء الجدولة: `cron.unschedule('memory-retain-idle-conversations')`
   + حذف دالة الـ dispatcher (موجود في آخر مسودة الـ SQL).
3. حذف دالة memory-retain وإعادة نشر ai-agent-respond السابقة من git.
4. حذف الأسرار الثلاثة وإلغاء توكن Cloudflare.
5. `rollback.sql` الموجود: بيمسح دالة recall والجدولين (الـ extension
   بتتساب عمداً). ده آخر مستوى ومش مطلوب لمجرد الإيقاف.

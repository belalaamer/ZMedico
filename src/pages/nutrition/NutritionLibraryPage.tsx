import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, Apple, CalendarDays, Pencil, Plus, Search, UtensilsCrossed } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Can } from "@/components/Can";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import {
  MEAL_TYPES,
  MEAL_TYPE_LABEL,
  STARTER_FOODS,
  foodDisplayName,
  isMissingNutritionError,
  mealDisplayName,
  scopeNutritionRows,
  snapshotMealItems,
  validateFoodInput,
  type MealType,
  type NutritionDayTemplate,
  type NutritionDayTemplateMeal,
  type NutritionFood,
  type NutritionMeal,
  type NutritionMealItem,
  type StarterFood,
} from "@/lib/nutrition";

// Nutrition library management: foods, composed meals, ready-made days.
// Starter foods are suggestions only — nothing is seeded; the doctor
// reviews/edits and saves the clinic copy. Saved patient plans snapshot
// values, so editing/archiving here never rewrites a plan. Degrades to
// a "not set up yet" note while the migration is not applied.

type FoodForm = {
  id?: string; name_ar: string; name_en: string; serving_label_ar: string; serving_label_en: string;
  grams: string; kcal: string; protein_g: string; carbs_g: string; fat_g: string; allergens: string;
};
const emptyFood: FoodForm = { name_ar: "", name_en: "", serving_label_ar: "", serving_label_en: "", grams: "", kcal: "", protein_g: "", carbs_g: "", fat_g: "", allergens: "" };

type MealForm = { id?: string; name_ar: string; name_en: string; meal_type: MealType; items: { food_id: string; quantity: string }[] };
type DayForm = { id?: string; name_ar: string; name_en: string; meals: { meal_id: string; slot: MealType }[] };

export default function NutritionLibraryPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [foods, setFoods] = useState<NutritionFood[]>([]);
  const [meals, setMeals] = useState<NutritionMeal[]>([]);
  const [mealItems, setMealItems] = useState<NutritionMealItem[]>([]);
  const [days, setDays] = useState<NutritionDayTemplate[]>([]);
  const [dayMeals, setDayMeals] = useState<NutritionDayTemplateMeal[]>([]);
  const [foodForm, setFoodForm] = useState<FoodForm | null>(null);
  const [mealForm, setMealForm] = useState<MealForm | null>(null);
  const [dayForm, setDayForm] = useState<DayForm | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!currentBranchId) { setLoading(false); return; }
    setLoading(true);
    const q = (table: string) => (supabase as any).from(table).select("*").eq("branch_id", currentBranchId);
    const [f, m, mi, d, dm] = await Promise.all([
      q("nutrition_foods").order("created_at"), q("nutrition_meals").order("created_at"),
      q("nutrition_meal_items"), q("nutrition_day_templates").order("created_at"), q("nutrition_day_template_meals"),
    ]);
    const firstError = [f, m, mi, d, dm].find((r) => r.error)?.error;
    if (firstError) {
      if (isMissingNutritionError(firstError)) setNotSetUp(true);
      else toast.error(ar ? "تعذر تحميل مكتبة التغذية" : "Could not load the nutrition library");
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    const scope = { tenantId, branchId: currentBranchId };
    setFoods(scopeNutritionRows(f.data ?? [], scope));
    setMeals(scopeNutritionRows(m.data ?? [], scope));
    setMealItems(scopeNutritionRows(mi.data ?? [], scope));
    setDays(scopeNutritionRows(d.data ?? [], scope));
    setDayMeals(scopeNutritionRows(dm.data ?? [], scope));
    setLoading(false);
  }, [currentBranchId, tenantId, ar]);

  useEffect(() => { void load(); }, [load]);

  const foodsById = useMemo(() => new Map(foods.map((f) => [f.id, f])), [foods]);
  const mealsById = useMemo(() => new Map(meals.map((m) => [m.id, m])), [meals]);
  const matches = (nameAr: string | null, nameEn: string | null) =>
    !search.trim() || `${nameAr ?? ""} ${nameEn ?? ""}`.toLowerCase().includes(search.trim().toLowerCase());

  const saveFood = async (form: FoodForm) => {
    const input = {
      nameAr: form.name_ar, nameEn: form.name_en, grams: Number(form.grams), kcal: Number(form.kcal),
      proteinG: Number(form.protein_g || 0), carbsG: Number(form.carbs_g || 0), fatG: Number(form.fat_g || 0),
    };
    if (validateFoodInput(input)) { toast.error(ar ? "راجع بيانات الصنف والقيم الغذائية" : "Check the food details and macros"); return; }
    setSaving(true);
    const payload = {
      tenant_id: tenantId, branch_id: currentBranchId,
      name_ar: form.name_ar.trim() || null, name_en: form.name_en.trim() || null,
      serving_label_ar: form.serving_label_ar.trim() || null, serving_label_en: form.serving_label_en.trim() || null,
      grams: input.grams, kcal: input.kcal, protein_g: input.proteinG, carbs_g: input.carbsG, fat_g: input.fatG,
      allergens: form.allergens.trim() || null, updated_at: new Date().toISOString(),
    };
    const res = form.id
      ? await (supabase as any).from("nutrition_foods").update(payload).eq("id", form.id)
      : await (supabase as any).from("nutrition_foods").insert(payload);
    setSaving(false);
    if (res.error) { toast.error(ar ? "تعذر حفظ الصنف" : "Could not save the food"); return; }
    setFoodForm(null);
    toast.success(ar ? "اتحفظ الصنف" : "Food saved");
    void load();
  };

  const saveStarter = async (starter: StarterFood) => {
    setSaving(true);
    const { error } = await (supabase as any).from("nutrition_foods").insert({
      tenant_id: tenantId, branch_id: currentBranchId, ...starter,
    });
    setSaving(false);
    if (error) { toast.error(ar ? "تعذر حفظ الصنف" : "Could not save the food"); return; }
    toast.success(ar ? "اتحفظت نسخة العيادة — راجعها وعدّلها حسب الحاجة" : "Clinic copy saved — review and edit as needed");
    void load();
  };

  const toggleActive = async (table: string, id: string, isActive: boolean) => {
    const { error } = await (supabase as any).from(table).update({ is_active: !isActive, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) { toast.error(ar ? "تعذر التحديث" : "Could not update"); return; }
    void load();
  };

  const saveMeal = async (form: MealForm) => {
    if (!form.name_ar.trim() && !form.name_en.trim()) { toast.error(ar ? "اسم الوجبة مطلوب" : "Meal name is required"); return; }
    const items = form.items.filter((i) => i.food_id && Number(i.quantity) > 0);
    if (items.length === 0) { toast.error(ar ? "ضيف صنف واحد على الأقل" : "Add at least one food"); return; }
    setSaving(true);
    const payload = {
      tenant_id: tenantId, branch_id: currentBranchId,
      name_ar: form.name_ar.trim() || null, name_en: form.name_en.trim() || null,
      meal_type: form.meal_type, updated_at: new Date().toISOString(),
    };
    let mealId = form.id;
    if (mealId) {
      const { error } = await (supabase as any).from("nutrition_meals").update(payload).eq("id", mealId);
      if (error) { setSaving(false); toast.error(ar ? "تعذر حفظ الوجبة" : "Could not save the meal"); return; }
      await (supabase as any).from("nutrition_meal_items").delete().eq("meal_id", mealId);
    } else {
      const { data, error } = await (supabase as any).from("nutrition_meals").insert(payload).select("id").single();
      if (error || !data) { setSaving(false); toast.error(ar ? "تعذر حفظ الوجبة" : "Could not save the meal"); return; }
      mealId = data.id;
    }
    const { error: itemsError } = await (supabase as any).from("nutrition_meal_items").insert(
      items.map((i, idx) => ({
        tenant_id: tenantId, branch_id: currentBranchId, meal_id: mealId,
        food_id: i.food_id, quantity: Number(i.quantity), sort_order: idx + 1,
      })),
    );
    setSaving(false);
    if (itemsError) { toast.error(ar ? "اتحفظت الوجبة لكن تعذر حفظ أصنافها" : "Meal saved but its items failed"); void load(); return; }
    setMealForm(null);
    toast.success(ar ? "اتحفظت الوجبة" : "Meal saved");
    void load();
  };

  const saveDay = async (form: DayForm) => {
    if (!form.name_ar.trim() && !form.name_en.trim()) { toast.error(ar ? "اسم اليوم مطلوب" : "Day name is required"); return; }
    const chosen = form.meals.filter((m) => m.meal_id);
    if (chosen.length === 0) { toast.error(ar ? "ضيف وجبة واحدة على الأقل" : "Add at least one meal"); return; }
    setSaving(true);
    const payload = {
      tenant_id: tenantId, branch_id: currentBranchId,
      name_ar: form.name_ar.trim() || null, name_en: form.name_en.trim() || null,
      updated_at: new Date().toISOString(),
    };
    let dayId = form.id;
    if (dayId) {
      const { error } = await (supabase as any).from("nutrition_day_templates").update(payload).eq("id", dayId);
      if (error) { setSaving(false); toast.error(ar ? "تعذر حفظ اليوم" : "Could not save the day"); return; }
      await (supabase as any).from("nutrition_day_template_meals").delete().eq("day_template_id", dayId);
    } else {
      const { data, error } = await (supabase as any).from("nutrition_day_templates").insert(payload).select("id").single();
      if (error || !data) { setSaving(false); toast.error(ar ? "تعذر حفظ اليوم" : "Could not save the day"); return; }
      dayId = data.id;
    }
    const { error: mealsError } = await (supabase as any).from("nutrition_day_template_meals").insert(
      chosen.map((m, idx) => ({
        tenant_id: tenantId, branch_id: currentBranchId, day_template_id: dayId,
        meal_id: m.meal_id, slot: m.slot, sort_order: idx + 1,
      })),
    );
    setSaving(false);
    if (mealsError) { toast.error(ar ? "اتحفظ اليوم لكن تعذر حفظ وجباته" : "Day saved but its meals failed"); void load(); return; }
    setDayForm(null);
    toast.success(ar ? "اتحفظ اليوم" : "Day saved");
    void load();
  };

  if (notSetUp) {
    return (
      <Card className="p-6 text-center space-y-2">
        <Apple className="mx-auto h-8 w-8 text-muted-foreground" />
        <p className="font-medium">{ar ? "مكتبة التغذية لسه ما اتفعّلتش" : "Nutrition library is not set up yet"}</p>
        <p className="text-sm text-muted-foreground">
          {ar ? "هتشتغل بعد تنفيذ تحديث قاعدة البيانات الخاص بها. باقي السيستم شغال عادي." : "It will work after its database update is applied. The rest of the system keeps working."}
        </p>
      </Card>
    );
  }

  const mealTotals = (mealId: string) =>
    snapshotMealItems(mealItems.filter((i) => i.meal_id === mealId), foodsById, ar ? "ar" : "en").totals;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Apple className="h-6 w-6" /> {ar ? "مكتبة التغذية" : "Nutrition Library"}
        </h1>
        <div className="relative">
          <Search className="absolute start-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="ps-8 w-64" placeholder={ar ? "بحث…" : "Search…"} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        {ar
          ? "أصناف ووجبات وأيام جاهزة لبناء خطط المرضى. تعديل أو أرشفة أي عنصر هنا ما يغيّرش خطة مريض محفوظة أبداً."
          : "Foods, meals and ready days for building patient plans. Editing or archiving here never changes a saved patient plan."}
      </p>

      <Tabs defaultValue="foods">
        <TabsList>
          <TabsTrigger value="foods">{ar ? "الأصناف" : "Foods"}</TabsTrigger>
          <TabsTrigger value="meals">{ar ? "الوجبات" : "Meals"}</TabsTrigger>
          <TabsTrigger value="days">{ar ? "الأيام الجاهزة" : "Ready days"}</TabsTrigger>
        </TabsList>

        <TabsContent value="foods" className="space-y-3 mt-4">
          <Can permission="medical_records.edit">
            <Button onClick={() => setFoodForm({ ...emptyFood })}><Plus className="h-4 w-4 me-1" />{ar ? "صنف جديد" : "New food"}</Button>
          </Can>
          {loading ? <p className="text-sm text-muted-foreground">{ar ? "جارٍ التحميل…" : "Loading…"}</p> : (
            <div className="grid gap-2 md:grid-cols-2">
              {foods.filter((f) => matches(f.name_ar, f.name_en)).map((f) => (
                <Card key={f.id} className={`p-3 flex items-start justify-between gap-2 ${f.is_active ? "" : "opacity-60"}`}>
                  <div>
                    <p className="font-medium">{foodDisplayName(f, ar ? "ar" : "en")} {!f.is_active && <Badge variant="outline">{ar ? "مؤرشف" : "Archived"}</Badge>}</p>
                    <p className="text-xs text-muted-foreground">
                      {(ar ? f.serving_label_ar : f.serving_label_en) || ""} · {f.grams}g · {f.kcal} {ar ? "سعرة" : "kcal"} · {ar ? "بروتين" : "P"} {f.protein_g}g · {ar ? "كارب" : "C"} {f.carbs_g}g · {ar ? "دهون" : "F"} {f.fat_g}g
                      {f.allergens ? ` · ${ar ? "حساسية" : "Allergens"}: ${f.allergens}` : ""}
                    </p>
                  </div>
                  <Can permission="medical_records.edit">
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" onClick={() => setFoodForm({
                        id: f.id, name_ar: f.name_ar ?? "", name_en: f.name_en ?? "",
                        serving_label_ar: f.serving_label_ar ?? "", serving_label_en: f.serving_label_en ?? "",
                        grams: String(f.grams), kcal: String(f.kcal), protein_g: String(f.protein_g),
                        carbs_g: String(f.carbs_g), fat_g: String(f.fat_g), allergens: f.allergens ?? "",
                      })}><Pencil className="h-4 w-4" /></Button>
                      <Button size="icon" variant="ghost" onClick={() => void toggleActive("nutrition_foods", f.id, f.is_active)}>
                        {f.is_active ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
                      </Button>
                    </div>
                  </Can>
                </Card>
              ))}
            </div>
          )}
          <Card className="p-4 space-y-2">
            <p className="font-medium">{ar ? "أصناف بداية مقترحة" : "Suggested starter foods"}</p>
            <p className="text-xs text-muted-foreground">
              {ar ? "اقتراحات بقيم تقريبية، ما بتتزرعش تلقائياً. راجع أي صنف وعدّله واحفظ نسخة العيادة قبل أول استخدام." : "Approximate suggestions, never seeded automatically. Review, edit and save the clinic copy before first use."}
            </p>
            <div className="flex flex-wrap gap-2">
              {STARTER_FOODS.filter((s) => !foods.some((f) => f.name_ar === s.name_ar)).map((s) => (
                <Can key={s.name_ar} permission="medical_records.edit">
                  <Button size="sm" variant="outline" disabled={saving} onClick={() => void saveStarter(s)}>
                    <Plus className="h-3 w-3 me-1" />{ar ? s.name_ar : s.name_en} · {s.kcal} {ar ? "سعرة" : "kcal"}
                  </Button>
                </Can>
              ))}
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="meals" className="space-y-3 mt-4">
          <Can permission="medical_records.edit">
            <Button onClick={() => setMealForm({ name_ar: "", name_en: "", meal_type: "lunch", items: [{ food_id: "", quantity: "1" }] })}>
              <Plus className="h-4 w-4 me-1" />{ar ? "وجبة جديدة" : "New meal"}
            </Button>
          </Can>
          <div className="grid gap-2 md:grid-cols-2">
            {meals.filter((m) => matches(m.name_ar, m.name_en)).map((m) => {
              const t = mealTotals(m.id);
              return (
                <Card key={m.id} className={`p-3 flex items-start justify-between gap-2 ${m.is_active ? "" : "opacity-60"}`}>
                  <div>
                    <p className="font-medium"><UtensilsCrossed className="inline h-4 w-4 me-1" />{mealDisplayName(m, ar ? "ar" : "en")} <Badge variant="outline">{MEAL_TYPE_LABEL[m.meal_type][ar ? "ar" : "en"]}</Badge> {!m.is_active && <Badge variant="outline">{ar ? "مؤرشفة" : "Archived"}</Badge>}</p>
                    <p className="text-xs text-muted-foreground">{t.kcal} {ar ? "سعرة" : "kcal"} · {ar ? "بروتين" : "P"} {t.protein_g}g · {ar ? "كارب" : "C"} {t.carbs_g}g · {ar ? "دهون" : "F"} {t.fat_g}g</p>
                  </div>
                  <Can permission="medical_records.edit">
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" onClick={() => setMealForm({
                        id: m.id, name_ar: m.name_ar ?? "", name_en: m.name_en ?? "", meal_type: m.meal_type,
                        items: mealItems.filter((i) => i.meal_id === m.id).sort((a, b) => a.sort_order - b.sort_order)
                          .map((i) => ({ food_id: i.food_id ?? "", quantity: String(i.quantity) })),
                      })}><Pencil className="h-4 w-4" /></Button>
                      <Button size="icon" variant="ghost" onClick={() => void toggleActive("nutrition_meals", m.id, m.is_active)}>
                        {m.is_active ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
                      </Button>
                    </div>
                  </Can>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="days" className="space-y-3 mt-4">
          <Can permission="medical_records.edit">
            <Button onClick={() => setDayForm({ name_ar: "", name_en: "", meals: [{ meal_id: "", slot: "breakfast" }] })}>
              <Plus className="h-4 w-4 me-1" />{ar ? "يوم جاهز جديد" : "New ready day"}
            </Button>
          </Can>
          <div className="grid gap-2 md:grid-cols-2">
            {days.filter((d) => matches(d.name_ar, d.name_en)).map((d) => {
              const rows = dayMeals.filter((x) => x.day_template_id === d.id);
              const kcal = rows.reduce((sum, x) => sum + mealTotals(x.meal_id).kcal, 0);
              return (
                <Card key={d.id} className={`p-3 flex items-start justify-between gap-2 ${d.is_active ? "" : "opacity-60"}`}>
                  <div>
                    <p className="font-medium"><CalendarDays className="inline h-4 w-4 me-1" />{mealDisplayName(d, ar ? "ar" : "en")} {!d.is_active && <Badge variant="outline">{ar ? "مؤرشف" : "Archived"}</Badge>}</p>
                    <p className="text-xs text-muted-foreground">
                      {rows.map((x) => `${MEAL_TYPE_LABEL[x.slot][ar ? "ar" : "en"]}: ${mealsById.get(x.meal_id) ? mealDisplayName(mealsById.get(x.meal_id)!, ar ? "ar" : "en") : "—"}`).join(" · ")}
                      {` · ${kcal} ${ar ? "سعرة" : "kcal"}`}
                    </p>
                  </div>
                  <Can permission="medical_records.edit">
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" onClick={() => setDayForm({
                        id: d.id, name_ar: d.name_ar ?? "", name_en: d.name_en ?? "",
                        meals: rows.sort((a, b) => a.sort_order - b.sort_order).map((x) => ({ meal_id: x.meal_id, slot: x.slot })),
                      })}><Pencil className="h-4 w-4" /></Button>
                      <Button size="icon" variant="ghost" onClick={() => void toggleActive("nutrition_day_templates", d.id, d.is_active)}>
                        {d.is_active ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
                      </Button>
                    </div>
                  </Can>
                </Card>
              );
            })}
          </div>
        </TabsContent>
      </Tabs>

      <Dialog open={!!foodForm} onOpenChange={(o) => !o && setFoodForm(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{foodForm?.id ? (ar ? "تعديل صنف" : "Edit food") : (ar ? "صنف جديد" : "New food")}</DialogTitle></DialogHeader>
          {foodForm && (
            <div className="grid grid-cols-2 gap-3">
              <div><Label>{ar ? "الاسم بالعربي" : "Name (Arabic)"}</Label><Input value={foodForm.name_ar} onChange={(e) => setFoodForm({ ...foodForm, name_ar: e.target.value })} /></div>
              <div><Label>{ar ? "الاسم بالإنجليزي" : "Name (English)"}</Label><Input value={foodForm.name_en} onChange={(e) => setFoodForm({ ...foodForm, name_en: e.target.value })} /></div>
              <div><Label>{ar ? "وحدة بيتية" : "Household serving"}</Label><Input placeholder={ar ? "طبق صغير / بيضة / كوب" : "small bowl / egg / cup"} value={foodForm.serving_label_ar} onChange={(e) => setFoodForm({ ...foodForm, serving_label_ar: e.target.value })} /></div>
              <div><Label>{ar ? "جرام للحصة" : "Grams per serving"}</Label><Input type="number" value={foodForm.grams} onChange={(e) => setFoodForm({ ...foodForm, grams: e.target.value })} /></div>
              <div><Label>{ar ? "سعرات" : "Calories"}</Label><Input type="number" value={foodForm.kcal} onChange={(e) => setFoodForm({ ...foodForm, kcal: e.target.value })} /></div>
              <div><Label>{ar ? "بروتين (جم)" : "Protein (g)"}</Label><Input type="number" value={foodForm.protein_g} onChange={(e) => setFoodForm({ ...foodForm, protein_g: e.target.value })} /></div>
              <div><Label>{ar ? "كارب (جم)" : "Carbs (g)"}</Label><Input type="number" value={foodForm.carbs_g} onChange={(e) => setFoodForm({ ...foodForm, carbs_g: e.target.value })} /></div>
              <div><Label>{ar ? "دهون (جم)" : "Fat (g)"}</Label><Input type="number" value={foodForm.fat_g} onChange={(e) => setFoodForm({ ...foodForm, fat_g: e.target.value })} /></div>
              <div className="col-span-2"><Label>{ar ? "مسببات حساسية (اختياري)" : "Allergens (optional)"}</Label><Input placeholder={ar ? "بيض, لبن, قمح" : "egg, milk, wheat"} value={foodForm.allergens} onChange={(e) => setFoodForm({ ...foodForm, allergens: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setFoodForm(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving} onClick={() => foodForm && void saveFood(foodForm)}>{ar ? "حفظ" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!mealForm} onOpenChange={(o) => !o && setMealForm(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{mealForm?.id ? (ar ? "تعديل وجبة" : "Edit meal") : (ar ? "وجبة جديدة" : "New meal")}</DialogTitle></DialogHeader>
          {mealForm && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div><Label>{ar ? "الاسم بالعربي" : "Name (Arabic)"}</Label><Input value={mealForm.name_ar} onChange={(e) => setMealForm({ ...mealForm, name_ar: e.target.value })} /></div>
                <div><Label>{ar ? "النوع" : "Type"}</Label>
                  <Select value={mealForm.meal_type} onValueChange={(v) => setMealForm({ ...mealForm, meal_type: v as MealType })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{MEAL_TYPES.map((t) => <SelectItem key={t} value={t}>{MEAL_TYPE_LABEL[t][ar ? "ar" : "en"]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              {mealForm.items.map((item, idx) => (
                <div key={idx} className="flex gap-2">
                  <Select value={item.food_id} onValueChange={(v) => setMealForm({ ...mealForm, items: mealForm.items.map((x, i) => i === idx ? { ...x, food_id: v } : x) })}>
                    <SelectTrigger className="flex-1"><SelectValue placeholder={ar ? "اختار صنف" : "Pick a food"} /></SelectTrigger>
                    <SelectContent>{foods.filter((f) => f.is_active).map((f) => <SelectItem key={f.id} value={f.id}>{foodDisplayName(f, ar ? "ar" : "en")} · {f.kcal} {ar ? "سعرة" : "kcal"}</SelectItem>)}</SelectContent>
                  </Select>
                  <Input className="w-24" type="number" step="0.5" min="0.5" value={item.quantity}
                    onChange={(e) => setMealForm({ ...mealForm, items: mealForm.items.map((x, i) => i === idx ? { ...x, quantity: e.target.value } : x) })} />
                </div>
              ))}
              <Button size="sm" variant="outline" onClick={() => setMealForm({ ...mealForm, items: [...mealForm.items, { food_id: "", quantity: "1" }] })}>
                <Plus className="h-3 w-3 me-1" />{ar ? "صنف آخر" : "Another food"}
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setMealForm(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving} onClick={() => mealForm && void saveMeal(mealForm)}>{ar ? "حفظ" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!dayForm} onOpenChange={(o) => !o && setDayForm(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{dayForm?.id ? (ar ? "تعديل يوم جاهز" : "Edit ready day") : (ar ? "يوم جاهز جديد" : "New ready day")}</DialogTitle></DialogHeader>
          {dayForm && (
            <div className="space-y-3">
              <div><Label>{ar ? "اسم اليوم" : "Day name"}</Label><Input value={dayForm.name_ar} onChange={(e) => setDayForm({ ...dayForm, name_ar: e.target.value })} /></div>
              {dayForm.meals.map((row, idx) => (
                <div key={idx} className="flex gap-2">
                  <Select value={row.slot} onValueChange={(v) => setDayForm({ ...dayForm, meals: dayForm.meals.map((x, i) => i === idx ? { ...x, slot: v as MealType } : x) })}>
                    <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                    <SelectContent>{MEAL_TYPES.map((t) => <SelectItem key={t} value={t}>{MEAL_TYPE_LABEL[t][ar ? "ar" : "en"]}</SelectItem>)}</SelectContent>
                  </Select>
                  <Select value={row.meal_id} onValueChange={(v) => setDayForm({ ...dayForm, meals: dayForm.meals.map((x, i) => i === idx ? { ...x, meal_id: v } : x) })}>
                    <SelectTrigger className="flex-1"><SelectValue placeholder={ar ? "اختار وجبة" : "Pick a meal"} /></SelectTrigger>
                    <SelectContent>{meals.filter((m) => m.is_active).map((m) => <SelectItem key={m.id} value={m.id}>{mealDisplayName(m, ar ? "ar" : "en")}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              ))}
              <Button size="sm" variant="outline" onClick={() => setDayForm({ ...dayForm, meals: [...dayForm.meals, { meal_id: "", slot: "snack" }] })}>
                <Plus className="h-3 w-3 me-1" />{ar ? "وجبة أخرى" : "Another meal"}
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDayForm(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving} onClick={() => dayForm && void saveDay(dayForm)}>{ar ? "حفظ" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

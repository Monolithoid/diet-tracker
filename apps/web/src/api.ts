import type { AdminUser, BuyResponse, DoneResponse, PlanEntry, PlanRange, ShoppingResponse, StockItem, Unit, Slot, SuggestionResponse, MealsDoc, MealsImportResult, Me, AnyStockDoc, StockImportMode, StockSheetsMode, StockImportResult, StoredMeal, StoredStockItem, SettingsDoc, SettingsResponse, StructuresDoc, Proposal, ProposalsResponse, Missing } from "@diet/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** For `invalid_document`: one line per problem found in what was sent. */
    readonly detail?: unknown,
  ) {
    super(code);
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string; detail?: unknown } & T;
  if (!res.ok) throw new ApiError(res.status, data.error ?? "error", data.detail);
  return data;
}

/** The signed-in user, or null when nobody is signed in. */
export async function getMe(): Promise<Me | null> {
  try {
    return await call<Me>("GET", "/api/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

type Users = { users: AdminUser[] };
export const listUsers = () => call<Users>("GET", "/api/admin/users");
export const inviteUser = (email: string, role: "admin" | "user") => call<Users>("POST", "/api/admin/users", { email, role });
export const patchUser = (id: string, patch: { active?: boolean; role?: "admin" | "user"; }) => call<Users>("PATCH", `/api/admin/users/${encodeURIComponent(id)}`, patch);
export const removeInvitation = (id: string) => call<Users>("DELETE", `/api/admin/users/${encodeURIComponent(id)}`);
export const logout = () => call<void>("POST", "/auth/logout");
export const saveProfile = (nickname: string | null, avatar: string | null) => call<Me>("PATCH", "/api/me", { nickname, avatar });
export const deleteMe = (confirm: string) => call<void>("DELETE", "/api/me", { confirm });

export const getMeals = () => call<{ meals: StoredMeal[] }>("GET", "/api/meals");
export const importMeals = (doc: MealsDoc, mode: StockImportMode) => call<MealsImportResult>("POST", "/api/meals/import", { doc, mode });
export const updateMeal = (id: string, doc: MealsDoc) => call<{ meals: StoredMeal[] }>("PUT", `/api/meals/${encodeURIComponent(id)}`, { doc });
export const likeMeal = (id: string, liked: boolean) => call<{ meals: StoredMeal[] }>("PUT", `/api/meals/${encodeURIComponent(id)}/like`, { liked });
export const deleteMeal = (id: string) => call<{ meals: StoredMeal[] }>("DELETE", `/api/meals/${encodeURIComponent(id)}`);

type Items = { items: StoredStockItem[] };
export const getStock = () => call<Items>("GET", "/api/stock");
export const importStock = (doc: AnyStockDoc, mode: StockSheetsMode) => call<StockImportResult>("POST", "/api/stock/import", { doc, mode });
export const addStock = (item: StockItem) => call<Items>("POST", "/api/stock", item);
export const updateStock = (id: string, patch: { quantity?: number; fresh?: boolean }) => call<Items>("PATCH", `/api/stock/${encodeURIComponent(id)}`, patch);
export const deleteStock = (id: string) => call<Items>("DELETE", `/api/stock/${encodeURIComponent(id)}`);

export const getSuggestion = (slot: Slot, day: string, pick?: string) =>
  call<SuggestionResponse>("GET", `/api/suggestion?slot=${slot}&day=${day}${pick ? `&pick=${encodeURIComponent(pick)}` : ""}`);
export const markDone = (id: string, slot: Slot, day: string) => call<DoneResponse>("POST", `/api/meals/${encodeURIComponent(id)}/done`, { slot, day });

export const getPlan = () => call<{ range: PlanRange | null; entries: PlanEntry[] }>("GET", "/api/plan");
export const putRange = (range: PlanRange) => call<{ range: PlanRange; entries: PlanEntry[] }>("PUT", "/api/plan/range", range);
export const generatePlan = (from: string) => call<{ entries: PlanEntry[] }>("POST", "/api/plan/generate", { from });
export const setPlanEntry = (day: string, slot: Slot, mealId: string, from: string) => call<{ ok: true }>("PUT", `/api/plan/${day}/${slot}`, { mealId, from });
export const removePlanEntry = (day: string, slot: Slot) => call<{ ok: true }>("DELETE", `/api/plan/${day}/${slot}`);
export const getShopping = () => call<ShoppingResponse>("GET", "/api/shopping");
export const checkShopping = (name: string, unit: Unit, checked: boolean) => call<{ ok: true }>("PUT", "/api/shopping/check", { name, unit, checked });
export const buyChecked = () => call<BuyResponse>("POST", "/api/shopping/buy", {});

export const getSettings = () => call<SettingsResponse>("GET", "/api/settings");
export const importSettings = (doc: SettingsDoc) => call<SettingsResponse>("POST", "/api/settings/import", { doc });
export const importStructures = (doc: StructuresDoc) => call<SettingsResponse>("POST", "/api/structures/import", { doc });

type ComposedItems = { name: string; quantity: number; unit: Unit }[];
const composed = (slot: Slot, day: string, p: Proposal): { slot: Slot; day: string; items: ComposedItems } => ({ slot, day, items: p.items.map(({ name, quantity, unit }) => ({ name, quantity, unit })) });
export const getProposals = (slot: Slot, day: string) => call<ProposalsResponse>("GET", `/api/proposals?slot=${slot}&day=${day}`);
export const replacementOptions = (slot: Slot, day: string, p: Proposal, ingredient: string) => call<{ options: string[] }>("POST", "/api/proposals/replace", { ...composed(slot, day, p), ingredient });
export const replaceIngredient = (slot: Slot, day: string, p: Proposal, ingredient: string, by: string) => call<{ proposal: Proposal | null }>("POST", "/api/proposals/replace", { ...composed(slot, day, p), ingredient, by });
export const doneComposed = (slot: Slot, day: string, p: Proposal) => call<{ missing: Missing[] }>("POST", "/api/proposals/done", { ...composed(slot, day, p), name: p.name });
export const likeComposed = (slot: Slot, day: string, p: Proposal) => call<{ meals: StoredMeal[] }>("POST", "/api/proposals/like", { ...composed(slot, day, p), name: p.name });

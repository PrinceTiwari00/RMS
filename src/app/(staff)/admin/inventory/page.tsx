"use client";
import { PageLoadError } from "@/components/PageLoadError";

/** Shared sellable-piece inventory, receiving, menu links and ledger. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StockSalesEditor } from "@/components/StockSalesEditor";
import { WasteAndCount } from "@/components/WasteAndCount";
import { StockAdjustmentForm, StockAdjustmentPanel } from "@/components/StockAdjustmentPanel";
import { api, errorMessage, qs } from "@/lib/api";
import { usePoll, useStore } from "@/lib/store";
import { Button, Card, Chip, Empty, Field, Icon, Meter, Modal, TextInput, Toggle, toast } from "@/components/ui";
import { formatMoney, formatMoneyShort, formatQuantity } from "@/domain/money";
import { nextSku } from "@/domain/sku";
import { formatDay } from "@/domain/time";
import type { InventoryItem } from "@/types";

interface InventoryMetrics {
  items: number;
  totalValue: number;
  lowStock: number;
  outOfStock: number;
  needsOrder: number;
  categories: number;
  lowList: InventoryItem[];
}

interface InventoryResponse {
  items: InventoryItem[];
  metrics: InventoryMetrics;
  categories: string[];
  reasons: string[];
}

interface LedgerEntry {
  id: string;
  itemName: string;
  unit: string;
  delta: number;
  reason: string;
  referenceId: string | null;
  actor: string;
  createdAt: string;
}

interface ItemDetail {
  item: InventoryItem;
  ledger: LedgerEntry[];
  usedIn: { menuItemId: string; itemName: string; quantityRequired: number; unit: string; price?: number; saleUnit?: string }[];
}

const HEALTH_META: Record<InventoryItem["health"], { label: string; tone: "ok" | "warn" | "late" | "info" }> = {
  ok: { label: "Healthy", tone: "ok" },
  watch: { label: "Watch", tone: "info" },
  low: { label: "Reorder", tone: "warn" },
  out: { label: "Out", tone: "late" },
};

const HEALTH_FILTERS = [
  { id: "all", label: "All" },
  { id: "out", label: "Out of stock" },
  { id: "low", label: "Below reorder" },
  { id: "watch", label: "Watch" },
  { id: "ok", label: "Healthy" },
];

export default function InventoryPage() {
  const { allowed } = useStore();
  const canEdit = allowed("admin.inventory");

  const [health, setHealth] = useState("all");
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [editing, setEditing] = useState<InventoryItem | null>(null);
  const [adding, setAdding] = useState(false);
  const [wasting, setWasting] = useState(false);
  const [adjustingStock, setAdjustingStock] = useState(false);

  const query = qs({ health, category, search });
  const { data, error, reload } = usePoll<InventoryResponse>(`inventory${query}`, { interval: 20000 });

  const items = data?.items ?? [];
  const metrics = data?.metrics;

  const totalValue = useMemo(() => items.reduce((sum, item) => sum + item.stockValue, 0), [items]);
  const needsOrder = useMemo(() => items.filter((item) => item.orderPacks > 0), [items]);

  const openDetail = useCallback((id: string) => setDetailId(id), []);

  if (error) return <PageLoadError error={error} onRetry={reload} />;

  if (!data) {
    return (
      <div className="p-6">
        <Empty title="Loading inventory…" icon="inventory" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-[19px] font-extrabold text-ink">Inventory</h1>
          <p className="text-xs text-ink-faint">
            Manage sellable items, available pieces and stock movements.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {canEdit && <Button variant="soft" onClick={() => setAdjustingStock(value => !value)}>Manual Stock Adjustment</Button>}
          {allowed("admin.waste") && <Button variant="soft" onClick={() => setWasting(value => !value)}>Waste &amp; Count</Button>}

          {canEdit && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Icon name="plus" className="size-4" />
              Add Item
            </Button>
          )}
        </div>
      </div>

      {/* ---------------------------------------------------------------- metrics */}
      {wasting && <WasteAndCount onChanged={() => void reload()} />}
      {adjustingStock && <StockAdjustmentPanel onChanged={() => void reload()} />}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card>
          <p className="text-xs font-bold uppercase tracking-[0.07em] text-ink-faint">Stock value</p>
          <p className="tnum mt-1 text-2xl font-black text-ink">{formatMoneyShort(metrics?.totalValue ?? 0)}</p>
          <p className="mt-0.5 text-xs text-ink-faint">
            {metrics?.items ?? 0} items across {metrics?.categories ?? 0} categories
          </p>
        </Card>
        <Card accent="var(--color-late)">
          <p className="text-xs font-bold uppercase tracking-[0.07em] text-ink-faint">Out of stock</p>
          <p className="tnum mt-1 text-2xl font-black text-late">{metrics?.outOfStock ?? 0}</p>
          <p className="mt-0.5 text-xs text-ink-faint">Linked selling options are unavailable when stock runs out</p>
        </Card>
        <Card accent="var(--color-warn)">
          <p className="text-xs font-bold uppercase tracking-[0.07em] text-ink-faint">Low or watch</p>
          <p className="tnum mt-1 text-2xl font-black text-warn">{metrics?.lowStock ?? 0}</p>
          <p className="mt-0.5 text-xs text-ink-faint">At or below their reorder point</p>
        </Card>
        <Card accent="var(--color-brand-500)">
          <p className="text-xs font-bold uppercase tracking-[0.07em] text-ink-faint">To order</p>
          <p className="tnum mt-1 text-2xl font-black text-brand-600">{metrics?.needsOrder ?? 0}</p>
          <p className="mt-0.5 text-xs text-ink-faint">Suggested pack quantities ready</p>
        </Card>
        <Card>
          <p className="text-xs font-bold uppercase tracking-[0.07em] text-ink-faint">This view</p>
          <p className="tnum mt-1 text-2xl font-black text-ink">{formatMoneyShort(totalValue)}</p>
          <p className="mt-0.5 text-xs text-ink-faint">{items.length} items after filtering</p>
        </Card>
      </div>

      {/* ---------------------------------------------------------------- filters */}
      <p className="rounded-xl border border-rule bg-paper-raised p-3 text-sm text-ink-soft">Inventory tracks items sold by count. Receive packets or loose pieces, then link menu entries for piece and packet sales. Draft tickets reserve stock; confirmed orders deduct stock once. Cooking ingredients are excluded.</p>
      <Card pad={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-rule px-3 py-2.5">
          <div className="relative">
            <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search items or SKUs…"
              aria-label="Search inventory"
              className="w-64 rounded-lg border border-rule bg-paper-raised py-1.5 pl-8 pr-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-brand-400 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {HEALTH_FILTERS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => setHealth(entry.id)}
                className={`rounded-full px-2.5 py-1 text-xs font-bold transition-colors ${
                  health === entry.id ? "bg-ink text-white" : "bg-paper-sunken text-ink-soft hover:bg-rule"
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <select
            className="field !w-auto !py-1.5 text-xs"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            aria-label="Filter by category"
          >
            <option value="all">All categories</option>
            {data.categories.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>

          <span className="tnum ml-auto text-xs font-semibold text-ink-faint">{items.length} items</span>
        </div>

        {items.length === 0 ? (
          <Empty title="No items match those filters" hint="Clear the search or pick another category." icon="inventory" />
        ) : (
          <div className="scroll-x">
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Category</th>
                  <th className="text-right">Pieces / packets</th>
                  <th className="text-right">Par / reorder</th>
                  <th className="w-32">Cover</th>
                  <th className="text-right">Unit cost</th>
                  <th className="text-right">Stock value</th>
                  <th className="text-right">To order</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="cursor-pointer" onClick={() => openDetail(item.id)}>
                    <td>
                      <span className="block font-semibold text-ink">{item.name}</span>
                      <span className="block text-xs text-ink-faint">
                        {item.sku || "no SKU"}
                        {item.storageLocation ? ` · ${item.storageLocation}` : ""}
                      </span>
                    </td>
                    <td className="text-xs text-ink-soft">{item.category}</td>
                    <td className="tnum text-right font-bold text-ink">
                      {formatQuantity(item.currentStock, 2)}
                      <span className="ml-1 text-xs font-normal text-ink-faint">pieces</span>
                      <span className="block text-xs font-normal text-ink-faint">{item.fullPackets} packets + {item.loosePieces} loose</span>
                      <span className="block text-xs font-normal text-ink-faint">{item.reservedPieces} reserved · {item.availablePieces} available</span>
                    </td>
                    <td className="tnum text-right text-xs text-ink-faint">
                      {formatQuantity(item.parLevel, 1)} / {formatQuantity(item.reorderPoint, 1)}
                    </td>
                    <td>
                      <span className="flex items-center gap-1.5">
                        <Meter
                          value={item.daysOfCover === null ? 0 : Math.min(item.daysOfCover, 14)}
                          max={14}
                          tone={item.daysOfCover === null ? "var(--color-ink-faint)" : item.daysOfCover < 1 ? "var(--color-late)" : item.daysOfCover < 3 ? "var(--color-warn)" : "var(--color-ok)"}
                        />
                        <span className="tnum w-10 shrink-0 text-right text-xs font-bold text-ink-soft">
                          {item.daysOfCover === null ? "—" : item.daysOfCover >= 99 ? "∞" : `${item.daysOfCover.toFixed(1)}d`}
                        </span>
                      </span>
                    </td>
                    <td className="tnum text-right">{formatMoney(item.unitCost)}</td>
                    <td className="tnum text-right font-bold">{formatMoney(item.stockValue)}</td>
                    <td className="tnum text-right">
                      {item.orderPacks > 0 ? (
                        <span className="font-black text-warn">
                          {formatQuantity(item.orderPacks, 0)} pack{item.orderPacks === 1 ? "" : "s"}
                        </span>
                      ) : (
                        <span className="text-ink-faint">—</span>
                      )}
                    </td>
                    <td>
                      <Chip tone={HEALTH_META[item.health].tone}>
                        {HEALTH_META[item.health].label}

                      </Chip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {needsOrder.length > 0 && (
        <Card
          title="Suggested restock"
          icon="inventory"
          subtitle="Stock reminders based on the existing usage and replenishment settings."
          accent="var(--color-warn)"
        >
          <div className="flex flex-wrap gap-1.5">
            {needsOrder.slice(0, 24).map((item) => (
              <span
                key={item.id}
                className="flex items-center gap-1.5 rounded-lg border border-rule bg-paper px-2.5 py-1 text-xs"
              >
                <span className="font-semibold text-ink">{item.name}</span>
                <span className="tnum text-ink-faint">
                  {formatQuantity(item.currentStock, 1)} of {formatQuantity(item.parLevel, 1)} {item.unit}
                </span>
                <span className="tnum font-black text-warn">{formatQuantity(item.orderPacks, 0)} × {formatQuantity(item.packSize, 0)}</span>
              </span>
            ))}
          </div>
        </Card>
      )}

      <ItemDetailModal
        itemId={detailId}
        canEdit={canEdit}
        reasons={data.reasons}
        onClose={() => setDetailId(null)}
        onChanged={async () => {
          await reload();
        }}
        onEdit={(item) => {
          setDetailId(null);
          setEditing(item);
        }}
      />

      {adding && (
        <AddItemModal
          existingSkus={items.map((item) => item.sku)}
          onClose={() => setAdding(false)}
          onSaved={async () => {
            setAdding(false);
            setSearch("");
            setHealth("all");
            setCategory("all");
            await reload();
          }}
        />
      )}
      {editing && (
        <ItemEditor
          item={editing}
          categories={data.categories}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
    </div>
  );
}

/** Drill-down: the ledger behind one item, and every recipe that consumes it. */
function ItemDetailModal({
  itemId,
  canEdit,
  reasons,
  onClose,
  onChanged,
  onEdit,
}: {
  itemId: string | null;
  canEdit: boolean;
  reasons: string[];
  onClose: () => void;
  onChanged: () => void;
  onEdit: (item: InventoryItem) => void;
}) {
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [adjusting, setAdjusting] = useState(false);




  // Fetch on open — the ledger is long and only worth loading when asked for.
  useEffect(() => {
    if (!itemId) {
      setDetail(null);
      return;
    }
    let live = true;
    void api
      .get<ItemDetail>(`inventory/items/${itemId}`)
      .then((response) => {
        if (live) setDetail(response);
      })
      .catch((error) => {
        if (live) toast(errorMessage(error), "late");
      });
    return () => {
      live = false;
    };
  }, [itemId]);

  if (!itemId) return null;
  const item = detail?.item;

  return (
    <Modal
      open
      onClose={onClose}
      title={item?.name ?? "Loading item…"}
      subtitle={item ? `${item.category} · ${item.sku || "no SKU"}` : undefined}
      width="max-w-3xl"
      footer={
        item && canEdit ? (
          <>
            <Button variant="ghost" onClick={() => onEdit(item)}>
              <Icon name="edit" className="size-4" />
              Edit item
            </Button>
            <Button variant="primary" onClick={() => setAdjusting((current) => !current)}>
              <Icon name="inventory" className="size-4" />
              {adjusting ? "Cancel adjustment" : "Manual Stock Adjustment"}
            </Button>
          </>
        ) : undefined
      }
    >
      {adjusting && item && canEdit && (
        <div className="mb-4 rounded-xl border border-rule p-4">
          <StockAdjustmentForm key={item.id} items={[item]} initialItemId={item.id} onStale={() => {
            void api.get<ItemDetail>(`inventory/items/${item.id}`).then(setDetail).catch(error => toast(errorMessage(error), "late"));
          }} onSaved={result => {
            setDetail(previous => previous ? { ...previous, item: result.item } : previous);
            setAdjusting(false); onChanged();
            void api.get<ItemDetail>(`inventory/items/${item.id}`).then(setDetail).catch(error => toast(errorMessage(error), "late"));
          }} />
        </div>
      )}

      {!detail ? (
        <Empty title="Loading…" icon="inventory" />
      ) : (
        <div className="scroll-y flex max-h-[62vh] flex-col gap-3">
          <p className="rounded-lg bg-paper-sunken p-3 text-sm"><b>{item!.currentStock} pieces</b> = {item!.fullPackets} full packets + {item!.loosePieces} loose pieces. Each packet holds {item!.packSize}. {item!.reservedPieces} pieces reserved on open tickets; {item!.availablePieces} available to sell. Packet counts show the equivalent quantity, not sealed packaging.</p>
          {canEdit && <StockSalesEditor item={item!} links={detail.usedIn} onChanged={async () => { setDetail(await api.get<ItemDetail>(`inventory/items/${itemId}`)); onChanged(); }} />}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Mini label="On hand" value={`${formatQuantity(item!.currentStock, 2)} ${item!.unit}`} />
            <Mini label="Stock value" value={formatMoney(item!.stockValue)} />
            <Mini label="Days of cover" value={item!.daysOfCover === null ? "—" : item!.daysOfCover >= 99 ? "∞" : `${item!.daysOfCover.toFixed(1)} days`} />
            <Mini label="Reorder point" value={`${formatQuantity(item!.reorderPoint, 2)} ${item!.unit}`} />
            <Mini label="Safety stock" value={`${formatQuantity(item!.safetyStock, 2)} ${item!.unit}`} />
            <Mini label="Par level" value={`${formatQuantity(item!.parLevel, 2)} ${item!.unit}`} />
            <Mini label="Usage" value={`${formatQuantity(item!.avgDailyUsage, 2)}/${formatQuantity(item!.maxDailyUsage, 2)} per day`} />
            <Mini label="Lead time" value={`${item!.leadTimeDays}–${item!.maxLeadTimeDays} days`} />
          </div>

          <div>
            <p className="label">Linked to {detail.usedIn.length} menu selling option{detail.usedIn.length === 1 ? "" : "s"}</p>
            {detail.usedIn.length === 0 ? (
              <p className="text-xs text-ink-faint">Link a menu selling option above to deduct this stock when a ticket is settled.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {detail.usedIn.map((recipe) => (
                  <span key={recipe.menuItemId} className="rounded-full border border-rule bg-paper px-2.5 py-1 text-xs">
                    <span className="font-semibold text-ink">{recipe.itemName}</span>
                    <span className="tnum ml-1.5 text-ink-faint">
                      {formatQuantity(recipe.quantityRequired, 3)} {recipe.unit}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <p className="label">Recent ledger</p>
            {detail.ledger.length === 0 ? (
              <p className="text-xs text-ink-faint">No movements recorded.</p>
            ) : (
              <div className="scroll-y max-h-56 overflow-auto rounded-lg border border-rule">
                <table className="grid-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Reason</th>
                      <th className="text-right">Movement</th>
                      <th>By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.ledger.map((entry) => (
                      <tr key={entry.id}>
                        <td className="tnum whitespace-nowrap text-xs text-ink-faint">
                          {formatDay(entry.createdAt)} {entry.createdAt.slice(11, 16)}
                        </td>
                        <td className="text-xs">{entry.reason}</td>
                        <td
                          className="tnum text-right font-bold"
                          style={{ color: entry.delta < 0 ? "var(--color-late)" : "var(--color-ok)" }}
                        >
                          {entry.delta > 0 ? "+" : ""}
                          {formatQuantity(entry.delta, 2)} {entry.unit}
                        </td>
                        <td className="truncate text-xs text-ink-faint">{entry.actor || "system"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-rule bg-paper px-2.5 py-1.5">
      <p className="text-caption font-bold uppercase tracking-wide text-ink-faint">{label}</p>
      <p className="tnum truncate text-sm font-bold text-ink">{value}</p>
    </div>
  );
}

/**
 * Add Item. The item code is generated from the name (`MINERAL-001`) so nobody
 * has to invent one, but it stays visible and editable: a shop that already has
 * its own codes can simply type over the suggestion.
 */
export function AddItemModal({ existingSkus, onClose, onSaved }: { existingSkus: string[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [sku, setSku] = useState("");
  // Until the operator edits the code it keeps following the name.
  const [codeTouched, setCodeTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; sku?: string; save?: string }>({});
  const submitting = useRef(false);
  const close = () => { if (!submitting.current) onClose(); };

  const suggestion = useMemo(() => nextSku(name.trim() || "item", existingSkus), [name, existingSkus]);
  const code = codeTouched ? sku : suggestion;

  function changeName(value: string) {
    setName(value);
    if (!codeTouched) setSku(nextSku(value.trim() || "item", existingSkus));
    setErrors((current) => ({ ...current, name: undefined, save: undefined }));
  }

  function changeSku(value: string) {
    setCodeTouched(true);
    setSku(value);
    setErrors((current) => ({ ...current, sku: undefined, save: undefined }));
  }

  function regenerate() {
    setCodeTouched(false);
    setSku(nextSku(name.trim() || "item", existingSkus));
    setErrors((current) => ({ ...current, sku: undefined, save: undefined }));
  }

  async function save() {
    if (submitting.current) return;
    if (!name.trim()) {
      setErrors({ name: "Item Name is required" });
      return;
    }
    if (!code.trim()) {
      setErrors({ sku: "SKU / Item Code is required" });
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      // The server validates uniqueness and generates the code if this is blank.
      const item = await api.post<InventoryItem>("inventory/items", { name: name.trim(), sku: code.trim() });
      toast(`${item.name} added as ${item.sku}`, "ok");
      await onSaved();
    } catch (error) {
      setErrors({ save: errorMessage(error) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={close} title="Add Item" width="max-w-sm">
      <form noValidate onSubmit={(event) => { event.preventDefault(); void save(); }} className="space-y-4">
        <Field label="Item Name">
          <input className="field" name="name" value={name} required autoFocus disabled={busy}
            aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? "add-item-name-error" : undefined}
            onChange={(event) => changeName(event.target.value)} />
          {errors.name && <span id="add-item-name-error" className="mt-1 block text-xs text-late">{errors.name}</span>}
        </Field>
        <Field label="SKU / Item Code" hint={codeTouched ? "Custom code — uniqueness is checked when you save." : "Generated from the item name. Edit it to use your own code."}>
          <div className="flex gap-2">
            <input className="field tnum" name="sku" value={code} required disabled={busy} autoCapitalize="characters" spellCheck={false}
              aria-invalid={Boolean(errors.sku)} aria-describedby={errors.sku ? "add-item-sku-error" : undefined}
              onChange={(event) => changeSku(event.target.value)} />
            <Button variant="ghost" type="button" size="sm" onClick={regenerate} disabled={busy} title="Generate a new code from the item name">
              <Icon name="refresh" className="size-4" />
              <span className="sr-only">Generate code</span>
            </Button>
          </div>
          {errors.sku && <span id="add-item-sku-error" className="mt-1 block text-xs text-late">{errors.sku}</span>}
        </Field>
        {errors.save && <p role="alert" className="text-sm text-late">{errors.save}</p>}
        <div className="flex justify-end gap-2 border-t border-rule pt-4">
          <Button variant="ghost" onClick={close} disabled={busy}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Edit an existing item. Reorder point and safety stock are derived, not typed. */
function ItemEditor({
  item,
  categories,
  onClose,
  onSaved,
}: {
  item: InventoryItem;
  categories: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    sku: item?.sku ?? "",
    name: item?.name ?? "",
    category: item?.category ?? categories[0] ?? "",
    unit: item?.unit ?? "piece",
    currentStock: String(item?.currentStock ?? 0),
    unitCost: item ? (item.unitCost / 100).toFixed(2) : "0",
    storageLocation: item?.storageLocation ?? "",
    avgDailyUsage: String(item?.avgDailyUsage ?? 0),
    maxDailyUsage: String(item?.maxDailyUsage ?? 0),
    leadTimeDays: String(item?.leadTimeDays ?? 2),
    maxLeadTimeDays: String(item?.maxLeadTimeDays ?? 3),
    parLevel: String(item?.parLevel ?? 0),
    packSize: String(item?.packSize ?? 1),
    lowStockThreshold: String(item?.lowStockThreshold ?? 0),
    isActive: item?.isActive ?? true,
  });
  const [busy, setBusy] = useState(false);

  const patch = (key: keyof typeof form, value: string | boolean) => setForm((current) => ({ ...current, [key]: value }));

  return (
    <Modal
      open
      onClose={onClose}
      title={item ? `Edit ${item.name}` : "New inventory item"}
      subtitle="Track sellable bottles, cans and packaged goods in whole pieces. Cooking ingredients are excluded."
      width="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !form.name.trim()}
            onClick={async () => {
              setBusy(true);
              const payload = {
                ...form,
                name: form.name.trim(),
                // Rupees — the API converts to paisa once (`paisa()` in
                // src/server/coerce.ts). Converting here would multiply the
                // stored cost by 100 again and inflate every linked dish's margin.
                unitCost: Number(form.unitCost) || 0,
                currentStock: Number(form.currentStock),
                avgDailyUsage: Number(form.avgDailyUsage) || 0,
                maxDailyUsage: Number(form.maxDailyUsage) || 0,
                leadTimeDays: Number(form.leadTimeDays) || 0,
                maxLeadTimeDays: Number(form.maxLeadTimeDays) || 0,
                parLevel: Number(form.parLevel) || 0,
                packSize: Number(form.packSize),
                lowStockThreshold: Number(form.lowStockThreshold) || 0,
              };
              try {
                if (item) await api.patch(`inventory/items/${item.id}`, payload);
                else await api.post("inventory/items", payload);
                toast(item ? `${payload.name} updated` : `${payload.name} added`, "ok");
                onSaved();
              } catch (error) {
                toast(errorMessage(error), "late");
                setBusy(false);
              }
            }}
          >
            {item ? "Save changes" : "Create item"}
          </Button>
        </>
      }
    >
      <div className="scroll-y flex max-h-[62vh] flex-col gap-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Name">
            <TextInput value={form.name} onChange={(value) => patch("name", value)} placeholder="e.g. Mineral water 1L bottle" autoFocus />
          </Field>
          <Field label="SKU">
            <TextInput value={form.sku} onChange={(value) => patch("sku", value)} placeholder="e.g. MINERAL-001" />
          </Field>
          <Field label="Category">
            <input
              className="field"
              list="inventory-categories"
              value={form.category}
              onChange={(event) => patch("category", event.target.value)}
              placeholder="Bottled drinks, Snacks, Packaged goods…"
            />
            <datalist id="inventory-categories">
              {categories.map((entry) => (
                <option key={entry} value={entry} />
              ))}
            </datalist>
          </Field>
          <Field label="Unit">
            <input
              className="field"
              list="inventory-units"
              value={form.unit}
              onChange={(event) => patch("unit", event.target.value)}
            />
            <datalist id="inventory-units">
              {["piece", "bottle", "can", "packet", "box"].map((entry) => (
                <option key={entry} value={entry} />
              ))}
            </datalist>
          </Field>
          <Field label="Storage location">
            <TextInput value={form.storageLocation} onChange={(value) => patch("storageLocation", value)} placeholder="Cold room shelf 2" />
          </Field>

        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <Field label={item ? "On hand (use Receive / Adjust to change)" : "Opening stock (pieces)"}>
            <TextInput disabled={!!item} value={form.currentStock} onChange={(value) => patch("currentStock", value)} type="number" min="0" step="1" className="tnum" />
          </Field>
          <Field label="Purchase cost per piece (Rs)">
            <TextInput value={form.unitCost} onChange={(value) => patch("unitCost", value)} type="number" step="0.01" className="tnum" />
          </Field>
          <Field label="Pieces per packet" hint="A packet and a piece use the same stock.">
            <TextInput value={form.packSize} onChange={(value) => patch("packSize", value)} type="number" step="1" min="1" className="tnum" />
          </Field>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <Field label="Avg daily usage" hint="Drives the reorder point.">
            <TextInput value={form.avgDailyUsage} onChange={(value) => patch("avgDailyUsage", value)} type="number" step="0.01" className="tnum" />
          </Field>
          <Field label="Max daily usage" hint="Worst-case day, for safety stock.">
            <TextInput value={form.maxDailyUsage} onChange={(value) => patch("maxDailyUsage", value)} type="number" step="0.01" className="tnum" />
          </Field>
          <Field label="Par level (pieces)">
            <TextInput value={form.parLevel} onChange={(value) => patch("parLevel", value)} type="number" step="0.01" className="tnum" />
          </Field>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <Field label="Lead time (days)">
            <TextInput value={form.leadTimeDays} onChange={(value) => patch("leadTimeDays", value)} type="number" step="1" className="tnum" />
          </Field>
          <Field label="Max lead time (days)">
            <TextInput value={form.maxLeadTimeDays} onChange={(value) => patch("maxLeadTimeDays", value)} type="number" step="1" className="tnum" />
          </Field>
          <Field label="Low-stock threshold (pieces)" hint="Optional override.">
            <TextInput value={form.lowStockThreshold} onChange={(value) => patch("lowStockThreshold", value)} type="number" step="0.01" className="tnum" />
          </Field>
        </div>

        <Toggle checked={form.isActive} onChange={(value) => patch("isActive", value)} label="Active — included in ordering and costing" />

        <p className="rounded-lg bg-paper-sunken px-3 py-2 text-xs leading-snug text-ink-faint">
          Par level must sit above the reorder point. Safety stock is derived from max daily usage across the maximum
          lead time, so an item that spikes at festival needs its max usage set honestly.
        </p>
      </div>
    </Modal>
  );
}

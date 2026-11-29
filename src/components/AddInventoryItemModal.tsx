"use client";

import { useMemo, useRef, useState } from "react";
import { Button, Field, Icon, Modal, toast } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { nextSku } from "@/domain/sku";
import type { InventoryItem } from "@/types";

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


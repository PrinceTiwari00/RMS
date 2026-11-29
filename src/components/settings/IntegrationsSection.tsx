"use client";

import { boolValue } from "@/domain/settings";
import { Notice, Panel, SecretField, Status, TextField, ToggleRow, type SettingsSectionProps } from "./controls";

export function IntegrationsSection({ draft, onChange, canEdit }: SettingsSectionProps) {
  const sendgridReady = Boolean(draft.sendgrid_api_key && draft.sendgrid_from_email);

  return (
    <div className="flex flex-col gap-4">
      <Notice tone="neutral" icon="lock">
        Saved secrets are masked in API responses and are never written to the audit log. For a live deployment, use HTTPS, a protected database and your hosting provider's secret manager.
      </Notice>



      <Panel title="Email gateway" description="Digital receipts use the configured email provider." icon="phone">
        <div className="grid items-start gap-5 xl:grid-cols-2">


          <section className="rounded-xl border border-rule p-4">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div><h3 className="text-sm font-extrabold text-ink">SendGrid email</h3><p className="mt-0.5 text-xs text-ink-faint">Branded digital receipts and customer invoices.</p></div>
              <Status tone={boolValue(draft.sendgrid_enabled) ? sendgridReady ? "ok" : "warn" : "neutral"}>{boolValue(draft.sendgrid_enabled) ? sendgridReady ? "Ready" : "Needs details" : "Off"}</Status>
            </div>
            <div className="mb-3 border-b border-rule pb-3">
              <ToggleRow title="Enable SendGrid" description="Send transactional email through this account." checked={boolValue(draft.sendgrid_enabled)} onChange={(value) => onChange("sendgrid_enabled", value)} disabled={!canEdit} />
            </div>
            <div className="flex flex-col gap-3">
              <SecretField label="API key" value={draft.sendgrid_api_key} onChange={(value) => onChange("sendgrid_api_key", value)} disabled={!canEdit} />
              <TextField label="Verified sender email" value={draft.sendgrid_from_email} onChange={(value) => onChange("sendgrid_from_email", value)} inputMode="email" placeholder="receipts@restaurant.com" disabled={!canEdit} />
            </div>
          </section>
        </div>

        <div className="mt-4 grid gap-2 border-t border-rule pt-3 md:grid-cols-3">

          <ToggleRow title="Digital receipts" description="Offer email delivery after guest checkout." checked={boolValue(draft.notify_digital_receipts, true)} onChange={(value) => onChange("notify_digital_receipts", value)} disabled={!canEdit} />

        </div>
      </Panel>

      <Panel title="Third-party delivery" description="Store marketplace credentials for orders that flow directly into the POS and KDS queue." icon="qr" action={<Status tone={boolValue(draft.doordash_enabled) || boolValue(draft.ubereats_enabled) ? "info" : "neutral"}>{[boolValue(draft.doordash_enabled), boolValue(draft.ubereats_enabled)].filter(Boolean).length} channels on</Status>}>
        <div className="grid gap-3 lg:grid-cols-2">
          <DeliveryChannel
            name="DoorDash"
            description="Marketplace orders, store mapping and menu webhooks."
            enabled={boolValue(draft.doordash_enabled)}
            onEnabled={(value) => onChange("doordash_enabled", value)}
            storeId={draft.doordash_store_id}
            onStoreId={(value) => onChange("doordash_store_id", value)}
            apiKey={draft.doordash_api_key}
            onApiKey={(value) => onChange("doordash_api_key", value)}
            canEdit={canEdit}
            color="#eb1700"
          />
          <DeliveryChannel
            name="Uber Eats"
            description="Direct order injection with store-level credentials."
            enabled={boolValue(draft.ubereats_enabled)}
            onEnabled={(value) => onChange("ubereats_enabled", value)}
            storeId={draft.ubereats_store_id}
            onStoreId={(value) => onChange("ubereats_store_id", value)}
            apiKey={draft.ubereats_api_key}
            onApiKey={(value) => onChange("ubereats_api_key", value)}
            canEdit={canEdit}
            color="#06c167"
          />
        </div>
        <div className="mt-3 border-t border-rule pt-3">
          <ToggleRow title="Auto-accept confirmed marketplace orders" description="Inject confirmed orders directly into the KDS queue instead of waiting for staff approval." checked={boolValue(draft.delivery_auto_accept)} onChange={(value) => onChange("delivery_auto_accept", value)} disabled={!canEdit} />
        </div>
        <div className="mt-3"><Notice tone="warn">Provider credentials alone do not activate order ingestion. Complete the marketplace developer onboarding and configure its webhook to your deployed RMS endpoint.</Notice></div>
      </Panel>
    </div>
  );
}

function DeliveryChannel({
  name,
  description,
  enabled,
  onEnabled,
  storeId,
  onStoreId,
  apiKey,
  onApiKey,
  canEdit,
  color,
}: {
  name: string;
  description: string;
  enabled: boolean;
  onEnabled: (value: boolean) => void;
  storeId: string;
  onStoreId: (value: string) => void;
  apiKey: string;
  onApiKey: (value: string) => void;
  canEdit: boolean;
  color: string;
}) {
  const ready = Boolean(storeId && apiKey);
  return (
    <section className="rounded-xl border border-rule p-4">
      <div className="mb-3 flex items-center gap-3">
        <span className="flex size-9 items-center justify-center rounded-xl text-sm font-black text-white" style={{ background: color }}>{name.slice(0, 1)}</span>
        <div className="min-w-0 flex-1"><h3 className="text-sm font-extrabold text-ink">{name}</h3><p className="truncate text-caption text-ink-faint">{description}</p></div>
        <Status tone={enabled ? ready ? "ok" : "warn" : "neutral"}>{enabled ? ready ? "Ready" : "Needs details" : "Off"}</Status>
      </div>
      <div className="mb-3 border-b border-rule pb-3">
        <ToggleRow title={`Enable ${name}`} description="Allow this marketplace connector when provider onboarding is complete." checked={enabled} onChange={onEnabled} disabled={!canEdit} />
      </div>
      <div className="flex flex-col gap-3">
        <TextField label="Store / location ID" value={storeId} onChange={onStoreId} placeholder={`${name} store identifier`} disabled={!canEdit} />
        <SecretField label="API key / client secret" value={apiKey} onChange={onApiKey} disabled={!canEdit} />
      </div>
    </section>
  );
}

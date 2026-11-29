"use client";
import { PageLoadError } from "@/components/PageLoadError";

import { useRef, useState } from "react";
import Link from "next/link";
import { api, errorMessage } from "@/lib/api";
import { usePoll } from "@/lib/store";
import { Button, Card, Chip, Empty, Icon, toast } from "@/components/ui";
import type { QrTokenInfo } from "@/types";

interface QrStickerItem {
  token: string;
  tableLabel: string;
  url: string;
  dataUrl: string;
}

interface QrTokensResponse {
  missingTables: { id: string; label: string }[];
  tokens: QrTokenInfo[];
  stickers: QrStickerItem[];
  enabled: boolean;
}

export default function QrCodesPage() {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const { data, error, reload } = usePoll<QrTokensResponse>(
    origin ? `qr-tokens?stickers=1&baseUrl=${encodeURIComponent(origin)}` : "qr-tokens?stickers=1",
    { interval: 10000 },
  );
  const [busyToken, setBusyToken] = useState<string | null>(null);
  const generating = useRef(false);

  const tokens = data?.tokens ?? [];
  const stickerMap = new Map((data?.stickers ?? []).map((s) => [s.token, s]));

  async function toggleActive(row: QrTokenInfo) {
    setBusyToken(row.token);
    try {
      await api.patch(`qr-tokens/${row.token}`, { isActive: !row.isActive });
      toast(`${row.tableLabel} QR ${row.isActive ? "paused" : "activated"}`, "ok");
      await reload();
    } catch (error) {
      toast(errorMessage(error), "late");
    } finally {
      setBusyToken(null);
    }
  }

  async function rotate(row: QrTokenInfo) {
    setBusyToken(row.token);
    try {
      await api.post(`qr-tokens/${row.token}/rotate`);
      toast(`Rotated QR token for ${row.tableLabel}`, "ok");
      await reload();
    } catch (error) {
      toast(errorMessage(error), "late");
    } finally {
      setBusyToken(null);
    }
  }

  async function copyLink(path: string) {
    const url = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(url);
      toast(`Copied ${path}`, "ok");
    } catch {
      toast(url, "neutral");
    }
  }

  if (error) return <PageLoadError error={error} onRetry={reload} />;

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-black text-ink">Table QR Codes</h1>
          <p className="text-xs text-ink-soft">
            Print once per table. Each party requests a fresh visit; staff approve access from the floor plan or service overview.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Chip tone={data?.enabled ? "ok" : "warn"}>
            {data?.enabled ? "QR Ordering Active" : "QR Ordering Paused"}
          </Chip>
          <Button variant="soft" onClick={() => window.print()}>
            <Icon name="print" className="size-4" />
            Print stickers
          </Button>
        </div>
      </div>

      {Boolean(data?.missingTables?.length) && <Card title="Tables without an active QR code" icon="qr"><p className="mb-3 text-sm text-ink-soft">{data!.missingTables.map(table => table.label).join(", ")}. Generate and print new stickers for these tables.</p><Button variant="primary" disabled={Boolean(busyToken)} onClick={async () => {
        if (generating.current) return; generating.current = true; setBusyToken("generate");
        try { for (const table of data!.missingTables) await api.post("qr-tokens", { tableId: table.id }); toast("Table QR codes generated", "ok"); }
        catch (caught) { toast(errorMessage(caught), "late"); }
        finally { generating.current = false; setBusyToken(null); await reload(); }
      }}>Generate missing table codes</Button></Card>}

      {!data ? (
        <Empty title="Loading table QR codes…" icon="qr" />
      ) : tokens.length === 0 ? (
        <Empty title="No QR codes generated yet" icon="qr" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {tokens.map((row) => {
            const sticker = stickerMap.get(row.token);
            const directPath = `/t/${row.token}`;
            const shortPath = `/t/${row.tableLabel.toLowerCase()}`;
            return (
              <Card key={row.token} className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-base font-black text-ink">{row.tableLabel}</p>
                    <p className="text-xs font-semibold text-ink-faint">Permanent table sticker</p>
                  </div>
                  <Chip tone={row.isActive ? "ok" : "neutral"}>{row.isActive ? "Active" : "Paused"}</Chip>
                </div>

                {sticker ? (
                  <div className="mx-auto rounded-xl border border-rule bg-white p-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={sticker.dataUrl} alt={`QR code for ${row.tableLabel}`} className="size-36" />
                  </div>
                ) : (
                  <div className="mx-auto flex size-40 items-center justify-center rounded-xl border border-dashed border-rule bg-paper-sunken text-xs text-ink-faint">
                    Paused
                  </div>
                )}

                <div className="space-y-1 text-xs text-ink-soft">
                  <div className="flex items-center justify-between">
                    <span>Direct URL</span>
                    <button type="button" onClick={() => void copyLink(directPath)} className="font-mono font-bold text-brand-600 hover:underline">
                      {directPath}
                    </button>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Short URL</span>
                    <button type="button" onClick={() => void copyLink(shortPath)} className="font-mono font-bold text-brand-600 hover:underline">
                      {shortPath}
                    </button>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Scans</span>
                    <span className="tnum font-bold text-ink">{row.scans}</span>
                  </div>
                </div>

                <div className="mt-auto flex flex-wrap gap-1.5 border-t border-rule pt-3">
                  <Link href={directPath} target="_blank" className="btn btn-primary !px-2.5 !py-1.5 !text-xs flex-1">
                    Open menu
                  </Link>
                  <Button
                    variant="soft"
                    size="sm"
                    disabled={busyToken === row.token}
                    onClick={() => void toggleActive(row)}
                  >
                    {row.isActive ? "Pause" : "Enable"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyToken === row.token}
                    onClick={() => void rotate(row)}
                  >
                    Replace QR
                  </Button>
                </div>
                <p className="text-caption text-ink-faint">Keep this QR for every party. Replacing it invalidates the printed sticker and requires a new print.</p>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

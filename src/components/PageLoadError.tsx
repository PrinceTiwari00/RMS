"use client";
import { Button, Card, Icon } from "@/components/ui";

export function PageLoadError({ error, onRetry }: { error: string; onRetry: () => unknown }) {
  return <div className="p-6"><Card><div role="alert" className="flex flex-wrap items-center gap-3"><Icon name="alert" className="size-5 text-late" /><p className="flex-1 text-sm font-semibold text-late">{error}</p><Button onClick={() => void onRetry()}>Retry</Button></div></Card></div>;
}

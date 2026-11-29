export type KitchenPreparationStatus = "received" | "cooking" | "ready";
export interface KitchenPreparationItem {
  id: string;
  name: string;
  quantity: number;
  variations: string[];
  note: string;
}
export interface KitchenPreparation {
  id: string;
  orderId: string;
  orderNumber: number | null;
  destination: string;
  note: string;
  batchNumber: number;
  status: KitchenPreparationStatus;
  revision: number;
  receivedAt: string;
  startedAt: string | null;
  readyAt: string | null;
  items: KitchenPreparationItem[];
}
export interface KitchenDisplay {
  active: KitchenPreparation[];
  ready: KitchenPreparation[];
  serverTime: number;
}

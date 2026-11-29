/**
 * Shared API contract.
 *
 * Pure types only — no runtime imports — so both server services and client
 * components can depend on this module without dragging SQLite into the browser
 * bundle. All money fields are integer paisa unless the name says otherwise.
 */
import type { Permission } from "@/domain/permissions";
import type { TableShape, TableStatus } from "@/domain/tables";
import type { Course, KdsStatus, Urgency } from "@/domain/kds";
import type { Quadrant } from "@/domain/pmix";
import type { TenderMethod, PaymentCategory } from "@/domain/checkout";
import type { ServiceStyle } from "@/domain/settings";
import type { StockSaleMode } from "@/domain/stock-receipt";

// -------------------------------------------------------------------- settings
export interface Settings {
  restaurantName: string;
  tagline: string;
  legalTaxEntity: string;
  address: string;
  phone: string;
  website: string;
  logoDataUrl: string;
  panVat: string;
  currency: string;
  currencySymbol: string;
  locale: string;
  dateFormat: string;
  timeFormat: "12" | "24";
  language: string;
  timeZone: string;
  vatRate: number;
  vatInclusive: boolean;
  serviceChargeRate: number;
  tipPresets: number[];
  autoGratuityEnabled: boolean;
  autoGratuityPercent: number;
  autoGratuityThreshold: number;
  tipPayout: "pool" | "direct";
  operatingMode: ServiceStyle;
  seatTrackingEnabled: boolean;
  seatTrackingMinGuests: number;
  managerPinForVoid: boolean;
  managerPinForDiscount: boolean;
  managerPinForComp: boolean;
  offlinePaymentsEnabled: boolean;
  autoLockSeconds: number;
  pinLength: 4 | 6;
  kdsRouting: Record<string, string>;
  cashFloat: number;
  businessDayRollover: number;
  kdsWarnMinutes: number;
  kdsLateMinutes: number;
  laborTargetMin: number;
  laborTargetMax: number;
  storeForwardLimit: number;
  receiptFooter: string;
  qrOrderingEnabled: boolean;
  cfdEnabled: boolean;
  wifiSsid: string;
  wifiPassword: string;
  qrRequireStaffApproval: boolean;
  loyaltyRewardName: string;
  loyaltyRewardPoints: number;
  loyaltyPointsPer100: number;
}

export interface StationInfo {
  id: string;
  name: string;
  color: string;
}

// ------------------------------------------------------------------------ menu
export interface Category {
  id: string;
  name: string;
  icon: string;
  color: string;
  sortOrder: number;
  isActive: boolean;
}

export interface ModifierOption {
  id: string;
  name: string;
  price: number;
  isDefault: boolean;
  isAvailable: boolean;
  sortOrder: number;
}

export interface ModifierGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  isRequired: boolean;
  sortOrder: number;
  options: ModifierOption[];
}

export interface MenuItem {
  requiresPreparation: boolean;
  stockItemId?: string | null;
  stockUnitsPerSale?: number;
  stockAvailableSales?: number | null;
  saleUnit?: string | null;
  id: string;
  categoryId: string | null;
  categoryName: string;
  name: string;
  description: string;
  price: number;
  cost: number;
  course: Course;
  station: string;
  allergens: string;
  prepMinutes: number;
  spiceLevel: number;
  upsellItemId: string | null;
  upsellDiscountPercent: number;
  upsellItem?: {
    id: string;
    name: string;
    emoji: string;
    price: number;
    discountedPrice: number;
    discountPercent: number;
  } | null;
  emoji: string;
  isAvailable: boolean;
  isFeatured: boolean;
  sortOrder: number;
  groups: ModifierGroup[];
  /** Where the stored cost comes from — only a linked sellable item is live. */
  costBasis: "linked" | "unset";
  /**
   * False when the dish has no live cost. Margin and food-cost percentages are
   * then reported as 0 rather than a misleading 100%.
   */
  marginKnown: boolean;
  marginPercent: number;
  foodCostPercent: number;
  /** how many times this item sold in the current reporting window */
  unitsSold?: number;
}

// Shared kitchen counters for operational reporting.
export interface KdsMetrics {
  byStation: { station: StationInfo; pending: number; hold: number; ready: number; oldestMinutes: number }[];
  activeTickets: number;
  lateTickets: number;
  readyToBump: number;
  averageTicketMinutes: number;
}

// ------------------------------------------------------------------ floor plan
export interface Section {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
}

export interface TableSnapshot {
  id: string;
  label: string;
  sectionId: string | null;
  sectionName: string;
  capacity: number;
  shape: TableShape;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  status: TableStatus;
  guests: number;
  serverId: string | null;
  serverName: string;
  seatedAt: string | null;
  minutesSeated: number;
  orderId: string | null;
  orderStatus: string | null;
  checkNumber: number | null;
  totalPaisa: number;
  itemCount: number;
  oldestItemMinutes: number;
  activeHelpCount?: number;
  pendingApprovalCount?: number;
  liveStage?: "IDLE" | "ORDERING" | "EATING" | "HELP" | "BILL" | "DIRTY";
}

// ---------------------------------------------------------------------- orders
export interface OrderLineModifier {
  id: string;
  /** The chosen modifier option, so a line edit can restore the selection. */
  modifierId: string | null;
  groupName: string;
  name: string;
  price: number;
}

export interface OrderLine {
  requiresPreparation: boolean;
  id: string;
  orderId: string;
  menuItemId: string | null;
  name: string;
  quantity: number;
  /** locked price_at_time, paisa */
  unitPrice: number;
  /** unit price including modifiers, paisa */
  effectiveUnitPrice: number;
  lineTotal: number;
  course: Course;
  station: string;
  stationName: string;
  seat: number;
  note: string;
  kdsStatus: KdsStatus;
  urgency: Urgency;
  isVoid: boolean;
  voidReason: string | null;
  createdAt: string;
  sentAt: string | null;
  readyAt: string | null;
  bumpedAt: string | null;
  pickedUpAt: string | null;
  pickedUpBy: string | null;
  servedAt: string | null;
  servedBy: string | null;
  minutesElapsed: number;
  modifiers: OrderLineModifier[];
}

export interface OrderTotals {
  subtotal: number;
  discount: number;
  taxable: number;
  vat: number;
  serviceCharge: number;
  tip: number;
  total: number;
  grandTotal: number;
  itemCount: number;
}

export interface OrderSnapshot extends OrderTotals {
  id: string;
  checkNumber: number | null;
  tableId: string | null;
  tableLabel: string;
  terminalId: string | null;
  serverId: string | null;
  serverName: string;
  status: "open" | "sent" | "closed" | "voided";
  channel: "dine_in" | "takeout" | "delivery" | "qr";
  guests: number;
  qrToken: string | null;
  sessionId: string | null;
  guestId: string | null;
  approvalStatus: "pending_staff" | "approved";
  approvedAt: string | null;
  approvedBy: string | null;
  guestName: string;
  note: string;
  businessDate: string | null;
  createdAt: string;
  sentAt: string | null;
  firedAt: string | null;
  closedAt: string | null;
  items: OrderLine[];
  activeItems: OrderLine[];
  allReady: boolean;
  canBump: boolean;
  hasHold: boolean;
  minutesOpen: number;
  oldestItemMinutes: number;
  tenders: Tender[];
  discounts: DiscountRecord[];
}

export interface Tender {
  paymentCategory?: PaymentCategory | null;
  id?: string;
  method: TenderMethod;
  amount: number;
  tip: number;
  label: string;
  authCode?: string | null;
  last4?: string | null;
  status?: string;
  createdAt?: string;
}

export interface DiscountRecord {
  id: string;
  kind: "amount" | "percent";
  value: number;
  amount: number;
  reason: string;
  approvedBy: string;
  createdAt: string;
}

// ----------------------------------------------------------------------- staff
export interface StaffMember {
  id: string;
  name: string;
  initials: string;
  color: string;
  role: string;
  roleTitle: string;
  phone: string;
  isActive: boolean;
  hourlyRate: number;
  hireDate: string | null;
  /** only exposed in demo mode, for the PIN pad hint */
  pin?: string;
  permissions?: Permission[];
  clockedIn?: boolean;
  currentEntryId?: string | null;
}

export interface RoleInfo {
  id: string;
  name: string;
  title: string;
  hourlyRate: number;
  isSystem: boolean;
  permissions: string[];
  headcount: number;
}

export interface SessionUser {
  id: string;
  name: string;
  initials: string;
  color: string;
  role: string;
  roleTitle: string;
  permissions: Permission[];
}

// ------------------------------------------------------------------- inventory
export interface InventoryItem {
  saleMode: StockSaleMode;
  createdAt: string;
  trackingMode: string;
  reservedPieces: number;
  availablePieces: number;
  fullPackets: number;
  loosePieces: number;
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  currentStock: number;
  unitCost: number;
  storageLocation: string;
  avgDailyUsage: number;
  maxDailyUsage: number;
  leadTimeDays: number;
  maxLeadTimeDays: number;
  parLevel: number;
  packSize: number;
  lowStockThreshold: number;
  isActive: boolean;
  safetyStock: number;
  reorderPoint: number;
  daysOfCover: number | null;
  orderPacks: number;
  health: "out" | "low" | "watch" | "ok";
  stockValue: number;
}

export interface WasteEntry {
  id: string;
  sequence: number;
  inventoryItemId: string;
  itemName: string;
  sku: string;
  unit: string;
  /** Existing quantity remains the base-unit amount for compatibility with reports. */
  quantity: number;
  enteredQuantity: number;
  saleUnit: "piece" | "packet" | null;
  packSizeSnapshot: number | null;
  reason: string;
  notes: string;
  loggedBy: string;
  loggedById: string | null;
  createdAt: string;
  businessDate: string | null;
  value: number;
}

export interface CountRecord {
  id: string;
  inventoryItemId: string;
  itemName: string;
  unit: string;
  expected: number;
  counted: number;
  variance: number;
  countedBy: string;
  applied: boolean;
  createdAt: string;
  businessDate: string | null;
  varianceValue: number;
}

// ----------------------------------------------------------------------- labour
export interface Shift {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeColor: string;
  initials: string;
  roleTitle: string;
  startsAt: string;
  endsAt: string;
  breakMinutes: number;
  note: string;
  station: string;
  status: "scheduled" | "published" | "cancelled" | "completed";
  hours: number;
  laborCost: number;
  swap?: SwapRequest | null;
}

export interface AvailabilityWindow {
  id: string;
  employeeId: string;
  weekday: number;
  starts: string;
  ends: string;
  unavailable: boolean;
}

export interface SwapRequest {
  id: string;
  shiftId: string;
  requestedBy: string;
  requestedByName: string;
  requestedTo: string;
  requestedToName: string;
  reason: string;
  status: "pending" | "approved" | "denied";
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  shiftLabel: string;
}

export interface TimeEntry {
  id: string;
  employeeId: string;
  employeeName: string;
  initials: string;
  color: string;
  roleTitle: string;
  clockIn: string;
  clockOut: string | null;
  breakMinutes: number;
  regularHours: number;
  overtimeHours: number;
  hourlyRate: number;
  businessDate: string | null;
  edited: boolean;
  editReason: string | null;
  editedBy: string | null;
  otApproved: boolean;
  grossPay: number;
  burdened: number;
  open: boolean;
  liveHours: number;
  source: string;
  breakStartedAt: string | null;
}

export type AttendanceStatus = "on_time" | "late" | "early" | "late_early" | "absent" | "working" | "on_break" | "scheduled" | "not_arrived" | "not_scheduled" | "unscheduled";
export interface AttendanceDay {
  employeeId: string; employeeName: string; roleTitle: string; initials: string; color: string;
  date: string; status: AttendanceStatus; firstIn: string | null; lastOut: string | null;
  scheduledStart: string | null; scheduledEnd: string | null; scheduledHours: number;
  workedHours: number; overtimeHours: number; breakMinutes: number;
  lateMinutes: number; earlyMinutes: number; open: boolean; present: boolean;
  sources: string[]; edited: boolean; entries: TimeEntry[];
}
export interface AttendancePersonSummary {
  employeeId: string; employeeName: string; roleTitle: string; scheduledDays: number;
  presentDays: number; absentDays: number; lateDays: number; earlyDays: number;
  lateMinutes: number; earlyMinutes: number; workedHours: number; overtimeHours: number; openEntries: number;
}
export interface AttendanceReport {
  from: string; to: string; now: string; graceMinutes: number; rows: AttendanceDay[];
  summary: { present: number; absent: number; late: number; early: number; working: number; onBreak: number; expected: number; hours: number };
  people: AttendancePersonSummary[];
}
export interface AttendanceDevice {
  id: string; name: string; ip: string; port: number; hasKey: boolean; enabled: boolean;
  autoSync: boolean; intervalSeconds: number; lastSuccess: string | null; lastError: string; syncing: boolean;
  users: { userId: string; name: string; employeeId: string | null; employeeName: string | null }[];
  unmappedPunches: number;
}

// --------------------------------------------------------------------- reports
export interface MetricCard {
  label: string;
  value: string;
  hint?: string;
  tone?: "good" | "warn" | "bad" | "neutral";
  delta?: number | null;
}

export interface SalesPoint {
  date: string;
  label: string;
  netSales: number;
  checks: number;
  guests: number;
  laborCost: number;
  laborPercent: number;
  foodCost: number;
  foodCostPercent: number;
}

export interface ExecutiveReport {
  range: { from: string; to: string; label: string; days: number };
  kpis: {
    netSales: number;
    grossSales: number;
    checks: number;
    guests: number;
    averageCheck: number;
    coversPerDay: number;
    vat: number;
    serviceCharge: number;
    tips: number;
    discounts: number;
    voids: number;
    voidAmount: number;
    laborCost: number;
    laborHours: number;
    laborPercent: number;
    laborHealth: "under" | "target" | "over";
    foodCost: number;
    foodCostPercent: number;
    primeCost: number;
    primeCostPercent: number;
    salesPerLaborHour: number;
  };
  previous: { netSales: number; checks: number; averageCheck: number; laborPercent: number; foodCostPercent: number };
  series: SalesPoint[];
  hourOfDay: { hour: number; sales: number; checks: number }[];
  channelMix: { channel: string; label: string; sales: number; checks: number; percent: number }[];
  tenderMix: { method: string; label: string; amount: number; count: number; percent: number }[];
  topItems: { id: string; name: string; units: number; revenue: number; margin: number }[];
  laborByRole: { role: string; hours: number; cost: number }[];
}

export interface PmixRowView {
  id: string;
  name: string;
  emoji: string;
  category: string;
  unitsSold: number;
  revenue: number;
  cost: number;
  price: number;
  contributionMargin: number;
  marginPercent: number;
  menuMixPercent: number;
  foodCostPercent: number;
  popular: boolean;
  profitable: boolean;
  quadrant: Quadrant;
}

export interface PmixReport {
  range: { from: string; to: string; label: string };
  rows: PmixRowView[];
  totals: { units: number; revenue: number; cost: number; contribution: number; marginPercent: number; foodCostPercent: number };
  thresholds: { popularityPercent: number; contributionMargin: number };
  quadrants: Record<Quadrant, { count: number; rows: PmixRowView[] }>;
}

export interface ZReport {
  reconciliation?: import("@/types/reconciliation").ReconciliationReport;
  businessDate: string;
  businessDayId: string | null;
  status: "open" | "closed";
  generatedAt: string | null;
  openedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  checks: number;
  guests: number;
  averageCheck: number;
  grossSales: number;
  netSales: number;
  vat: number;
  serviceCharge: number;
  discounts: number;
  voids: number;
  voidAmount: number;
  tips: number;
  laborCost: number;
  laborHours: number;
  laborPercent: number;
  foodCost: number;
  foodCostPercent: number;
  tenders: { method: string; label: string; amount: number; tips: number; count: number }[];
  cash: {
    openingFloat: number;
    posCollections?: number;
    dayBookIncome?: number;
    dayBookExpenses?: number;
    expectedCash: number;
    countedCash: number | null;
    variance: number | null;
    notes: string;
    counts: { denomination: string; expectedCount: number; countedCount: number; value: number }[];
  };
  discountDetail: { reason: string; amount: number; count: number }[];
  voidDetail: { reason: string; amount: number; count: number }[];
  tipPayout: { employeeId: string; name: string; tips: number; checks: number }[];
  byServer: { id: string; name: string; checks: number; sales: number; averageCheck: number; tips: number }[];
  byHour: { hour: number; sales: number; checks: number }[];
  topItems: { name: string; units: number; revenue: number }[];
}

export interface BusinessDay {
  id: string;
  businessDate: string;
  openedAt: string;
  closedAt: string | null;
  reopenCount: number;
  openingFloat: number;
  status: "open" | "closed";
  notes: string;
  liveSales: number;
  liveChecks: number;
}

export interface DayBookEntry {
  createdById?: string | null;
  id: string; voucher: string; businessDate: string; kind: "income" | "expense";
  amount: number; category: string; method: string; description: string;
  party: string; reference: string; createdBy: string; createdAt: string;
  source: "manual" | "pos"; voidedAt: string | null; voidedBy: string | null;
  voidReason: string; runningNet: number;
}
export interface DayBookReport {
  date: string; dayStatus: "open" | "closed" | "not_opened";
  entries: DayBookEntry[];
  totals: { posIncome: number; otherIncome: number; income: number; expenses: number; net: number;
    cashPos: number; cashIncome: number; cashExpenses: number; openingCash: number | null; expectedCash: number | null };
  methods: { method: string; label: string; income: number; expenses: number; net: number }[];
  now: string;
}

// -------------------------------------------------------------------- customer
export interface QrTokenInfo {
  token: string;
  tableId: string | null;
  tableLabel: string;
  isActive: boolean;
  scans: number;
  url: string;
}

export interface TableGuest {
  id: string;
  sessionId: string;
  name: string;
  initials: string;
  color: string;
  loyaltyAccountId: string | null;
  joinedAt: string;
  lastSeenAt: string;
}

export interface TableSessionInfo {
  id: string;
  tableId: string;
  tableLabel: string;
  qrToken: string | null;
  status: "active" | "closed";
  openedAt: string;
  closedAt: string | null;
  guests: TableGuest[];
}

export type ServiceRequestType = "call_waiter" | "water" | "napkins" | "bill" | "cutlery" | "other";

export interface ServiceRequestInfo {
  id: string;
  tableId: string;
  tableLabel: string;
  sessionId: string | null;
  guestId: string | null;
  guestName: string;
  requestType: ServiceRequestType;
  note: string;
  status: "open" | "acknowledged" | "resolved";
  assignedWaiterId: string | null;
  assignedWaiterName: string;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  elapsedSeconds: number;
  fulfillmentKind: "complimentary" | "menu_item" | null;
  fulfilledAt: string | null;
  fulfilledQuantity: number | null;
  orderItemId: string | null;
  servedItemName: string;
}

export interface GuestReviewInfo {
  id: string;
  orderId: string | null;
  tableId: string | null;
  tableLabel: string;
  guestName: string;
  rating: number;
  tags: string[];
  comment: string;
  createdAt: string;
}

export interface LoyaltyAccountInfo {
  id: string;
  phone: string;
  email: string;
  name: string;
  points: number;
  lifetimePoints: number;
  rewardName: string;
  rewardPoints: number;
}

export interface QuizQuestionView {
  id: string;
  question: string;
  options: string[];
  category: string;
  correctIndex?: number;
}

export interface QuizParticipantView {
  id: string;
  guestId: string | null;
  tableId: string | null;
  tableLabel: string;
  displayName: string;
  avatarColor: string;
  score: number;
  answeredCurrentRound: boolean;
}

export interface QuizMatchView {
  id: string;
  mode: "in_table" | "table_vs_table";
  status: "waiting" | "active" | "finished";
  currentRound: number;
  totalRounds: number;
  challengerTableLabel: string;
  opponentTableLabel: string | null;
  question: QuizQuestionView | null;
  participants: QuizParticipantView[];
  tableScores: { tableId: string; tableLabel: string; score: number }[];
}

export interface GuestOrderView {
  token: string;
  tableId: string | null;
  tableLabel: string;
  restaurantName: string;
  tagline: string;
  address: string;
  phone: string;
  categories: Category[];
  menu: MenuItem[];
  settings: Settings;
  session: TableSessionInfo | null;
  order: OrderSnapshot | null;
  paymentQr: string;
  activeRequests: ServiceRequestInfo[];
  estimatedRemainingSeconds: number;
  estimatedTotalSeconds: number;
  paidAmount: number;
  remainingDue: number;
  review: GuestReviewInfo | null;
  orderingAllowed: boolean;
  closedReason: "paid" | "cancelled" | "table_reset" | null;
  fulfilledRequests?: ServiceRequestInfo[];
}

export interface CfdView {
  terminalId: string;
  restaurantName: string;
  tagline: string;
  settings: Settings;
  order: OrderSnapshot | null;
  promotions: { emoji: string; name: string; price: number; description: string }[];
  cashierName: string;
}

// ------------------------------------------------------------------ bootstrap
export interface Metrics {
  salesToday: number;
  netSalesToday: number;
  checksToday: number;
  guestsToday: number;
  averageCheck: number;
  openOrders: number;
  sentOrders: number;
  occupiedTables: number;
  totalTables: number;
  dirtyTables: number;
  occupancy: number;
  lowStock: number;
  outOfStock: number;
  pendingKds: number;
  lateKds: number;
  laborHoursToday: number;
  laborCostToday: number;
  laborPercentToday: number;
  staffClockedIn: number;
  wasteToday: number;
  openHelpRequests?: number;
  pendingQrOrders?: number;
  avgReviewRating?: number;
  reviewCount?: number;
  floorHealth?: "ALL TABLES OK" | "ATTENTION";
  readyForPickup?: number;
  waterRequestsServed?: number;
}

export interface AuditEntry {
  id: string;
  actorName: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  detail: string | null;
  createdAt: string;
}

/** The restaurant (tenant) a session is bound to. */
export interface TenantIdentity {
  id: string;
  code: string;
  name: string;
  tagline: string;
}

export interface BootstrapState {
  user: SessionUser;
  demoMode: boolean;
  csrfToken: string | null;
  /** Null only for the legacy single-store deployment path. */
  tenant: TenantIdentity | null;
  restaurant: { name: string; tagline: string; address: string; phone: string; panVat: string };
  settings: Settings;
  stations: StationInfo[];
  categories: Category[];
  menu: MenuItem[];
  sections: Section[];
  tables: TableSnapshot[];
  orders: OrderSnapshot[];
  staff: StaffMember[];
  businessDay: BusinessDay | null;
  metrics: Metrics;
  now: string;
}

export interface OperationsOverview {
  metrics: Metrics;
  tables: TableSnapshot[];
  activeOrders: OrderSnapshot[];
  serviceRequests: ServiceRequestInfo[];
  kds: KdsMetrics;
  businessDay: BusinessDay | null;
  businessDate: string;
  now: string;
}

export interface TableVisitRequest {
  id: string;
  tableId: string;
  tableLabel: string;
  kind: "start" | "join";
  guestName: string;
  partySize: number;
  createdAt: string;
}

export interface GuestVisitAccess {
  restaurantName: string;
  tableLabel: string;
  capacity: number;
  canRequest: boolean;
  kind: "start" | "join";
  status: "none" | "pending" | "approved" | "completed" | "declined" | "expired";
  guestName: string;
  note: string;
  hasOrder: boolean;
}

export interface ServiceDish extends OrderLine {
  checkNumber: number | null;
  tableLabel: string;
  guestName: string;
  channel: OrderSnapshot["channel"];
  serverId: string | null;
  serverName: string;
  collectorName: string;
}

export interface ServiceBoard {
  dishes: ServiceDish[];
  now: string;
}

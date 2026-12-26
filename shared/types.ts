export const FREE_BOX_LIMIT = 10;

export const ROOMS = [
  { id: 'Kitchen', label: 'Kitchen', color: '#B45309', bg: '#FEF3C7', border: '#F59E0B' },
  { id: 'Bedroom', label: 'Bedroom', color: '#1D4ED8', bg: '#DBEAFE', border: '#3B82F6' },
  { id: 'Living Room', label: 'Living Room', color: '#0F766E', bg: '#CCFBF1', border: '#14B8A6' },
  { id: 'Bathroom', label: 'Bathroom', color: '#0369A1', bg: '#E0F2FE', border: '#0EA5E9' },
  { id: 'Office', label: 'Office', color: '#6D28D9', bg: '#EDE9FE', border: '#8B5CF6' },
  { id: 'Kids', label: 'Kids', color: '#BE185D', bg: '#FCE7F3', border: '#EC4899' },
  { id: 'Garage', label: 'Garage', color: '#475569', bg: '#F1F5F9', border: '#64748B' },
  { id: 'Storage', label: 'Storage', color: '#7C2D12', bg: '#FFEDD5', border: '#EA580C' },
] as const;

export type RoomName = (typeof ROOMS)[number]['id'];

export const PRIORITY_TAGS = [
  { id: 'night1', label: 'Night 1 (Open First)', short: 'NIGHT 1', color: '#9A3412', bg: '#FFEDD5' },
  { id: 'fragile', label: 'Fragile', short: 'FRAGILE', color: '#B91C1C', bg: '#FEE2E2' },
  { id: 'high_value', label: 'High-Value', short: 'HIGH-VALUE', color: '#6D28D9', bg: '#EDE9FE' },
  { id: 'storage', label: 'Storage', short: 'STORAGE', color: '#334155', bg: '#E2E8F0' },
] as const;

export type PriorityTagId = (typeof PRIORITY_TAGS)[number]['id'];

export type BoxStatus = 'packed' | 'loaded' | 'unloaded' | 'unpacked';

export const BOX_STATUS_LABELS: Record<BoxStatus, string> = {
  packed: 'Packed',
  loaded: 'Loaded on Truck',
  unloaded: 'Unloaded in Room',
  unpacked: 'Unpacked',
};

export type ShareRole = 'mover' | 'household';

export type PassTierId = 'free' | 'move_pass' | 'claim_pack' | 'household_annual' | 'small_office';

export interface PassTierSpec {
  id: PassTierId;
  name: string;
  usdAmount: number;
  cadence: string;
  badge?: string;
  summary: string;
  features: string[];
  unlimitedBoxes: boolean;
  unlocksClaimsPdf: boolean;
  unlocksLabelsPdf: boolean;
  unlocksSharing: boolean;
}

export const PASS_TIERS: PassTierSpec[] = [
  {
    id: 'free',
    name: 'Free Starter',
    usdAmount: 0,
    cadence: 'Free forever',
    summary: 'Everything you need to test MoveBox on your first 10 boxes.',
    features: [
      'Up to 10 packed boxes with open-box photos',
      'Instant offline "Where Is My X?" item search',
      'Room color tags & Night 1 / Fragile priority badges',
      'Moving countdown checklist & BazaarNet declutter bridge',
    ],
    unlimitedBoxes: false,
    unlocksClaimsPdf: false,
    unlocksLabelsPdf: false,
    unlocksSharing: false,
  },
  {
    id: 'move_pass',
    name: 'Move Pass',
    usdAmount: 3.99,
    cadence: 'One-time',
    badge: 'Most Popular',
    summary: 'Full moving-day command center for one complete household move.',
    features: [
      'Unlimited boxes & R2 cloud photo storage',
      'Printable QR Box Labels PDF & Master Inventory PDF',
      'Role-scoped Mover & Household guest links + missing-box alerts',
      'Live Loaded on Truck → Unloaded in Room check-offs',
    ],
    unlimitedBoxes: true,
    unlocksClaimsPdf: true,
    unlocksLabelsPdf: true,
    unlocksSharing: true,
  },
  {
    id: 'claim_pack',
    name: 'Claim & Proof Pack',
    usdAmount: 1.99,
    cadence: 'One-time',
    summary: 'SHA-256 condition photo fingerprinting & Certified Damage Claim PDF.',
    features: [
      'Unlimited pre-move & post-move SHA-256 condition proofs',
      '1-tap Certified Moving Damage Claim PDF export',
      'Timestamped photo hashes for TVs, furniture & fragile heirlooms',
      'Works alongside Free or Move Pass',
    ],
    unlimitedBoxes: false,
    unlocksClaimsPdf: true,
    unlocksLabelsPdf: false,
    unlocksSharing: false,
  },
  {
    id: 'household_annual',
    name: 'Household Annual',
    usdAmount: 9.99,
    cadence: 'Per year',
    summary: 'Multi-move & long-term storage archive for active households.',
    features: [
      'Everything in Move Pass + Claim & Proof Pack',
      'Long-term storage unit mode & seasonal bin archive',
      'Multiple moves & revocable helper links year-round',
      'Priority offline manifest & PDF exports',
    ],
    unlimitedBoxes: true,
    unlocksClaimsPdf: true,
    unlocksLabelsPdf: true,
    unlocksSharing: true,
  },
  {
    id: 'small_office',
    name: 'Small Office / Organizer',
    usdAmount: 14.99,
    cadence: 'Per move',
    summary: 'Built for office relocations & professional organizers.',
    features: [
      'Everything in Household Annual',
      'High-volume multi-room QR label batches',
      'Dedicated mover crew routing & asset condition ledger',
      'Zero custody, instant Pi settlement via PegPay',
    ],
    unlimitedBoxes: true,
    unlocksClaimsPdf: true,
    unlocksLabelsPdf: true,
    unlocksSharing: true,
  },
];

export function hasUnlimitedBoxes(tier: PassTierId): boolean {
  const spec = PASS_TIERS.find((t) => t.id === tier);
  return Boolean(spec?.unlimitedBoxes);
}

export interface UserProfile {
  id: string;
  piUid: string;
  piUsername: string;
  moveDate: string | null;
  moveTitle: string;
  passTier: PassTierId;
  passUnlockedAt: string | null;
  boxCount: number;
  freeBoxLimit: number;
  unlimitedBoxes: boolean;
}

export interface BoxRecord {
  id: string;
  boxCode: string;
  room: RoomName;
  items: string[];
  priorities: PriorityTagId[];
  isHeavy: boolean;
  status: BoxStatus;
  notes: string;
  storageUnit: string;
  photoKey: string | null;
  photoUrl: string | null;
  photoSha256: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MoverBoxView {
  id: string;
  boxCode: string;
  room: RoomName;
  priorities: PriorityTagId[];
  isHeavy: boolean;
  status: BoxStatus;
  updatedAt: string;
}

export interface ShareLinkRecord {
  id: string;
  token: string;
  role: ShareRole;
  allowCheckoff: boolean;
  label: string;
  revoked: boolean;
  createdAt: string;
}

export interface ConditionProofRecord {
  id: string;
  boxCode: string;
  itemName: string;
  declaredValuePi: number;
  preNotes: string;
  prePhotoKey: string | null;
  prePhotoUrl: string | null;
  prePhotoSha256: string;
  preCapturedAt: string;
  damaged: boolean;
  postNotes: string;
  postPhotoKey: string | null;
  postPhotoUrl: string | null;
  postPhotoSha256: string | null;
  postCapturedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChecklistItemRecord {
  id: string;
  milestone: string;
  daysBefore: number;
  title: string;
  category: string;
  completed: boolean;
  completedAt: string | null;
}

export interface DeclutterItemRecord {
  id: string;
  title: string;
  room: RoomName;
  estimatedPi: number;
  status: 'to_sell' | 'listed' | 'sold' | 'donated';
  createdAt: string;
}

export interface PegPayTierQuote {
  id: PassTierId;
  name: string;
  usdAmount: number;
  piAmount: number;
  pricePi: string;
  cadence: string;
  badge?: string;
  summary: string;
  features: string[];
}

export interface PegPayQuoteResponse {
  piUsdRate: number;
  rateSource: 'pegpay_live' | 'fallback';
  fetchedAt: string;
  tiers: PegPayTierQuote[];
}

export const DEFAULT_CHECKLIST_ITEMS: Array<{
  milestone: string;
  daysBefore: number;
  title: string;
  category: string;
}> = [
  { milestone: '4 Weeks Out', daysBefore: 28, title: 'Declutter closets & list unwanted items on BazaarNet', category: 'declutter' },
  { milestone: '4 Weeks Out', daysBefore: 28, title: 'Book moving truck or confirm helper crew', category: 'logistics' },
  { milestone: '2 Weeks Out', daysBefore: 14, title: 'Submit USPS / postal mail forwarding request', category: 'admin' },
  { milestone: '2 Weeks Out', daysBefore: 14, title: 'Schedule Wi-Fi, electricity, water & gas transfer', category: 'utilities' },
  { milestone: '2 Weeks Out', daysBefore: 14, title: 'Request school, medical & vet records', category: 'records' },
  { milestone: '1 Week Out', daysBefore: 7, title: 'Capture SHA-256 pre-move condition photos of TVs & fragile furniture', category: 'proof' },
  { milestone: '1 Week Out', daysBefore: 7, title: 'Pack Night 1 (Open First) box: meds, chargers, Wi-Fi router, kettle, toiletries', category: 'packing' },
  { milestone: '1 Week Out', daysBefore: 7, title: 'Print QR Box Labels PDF & Master Inventory PDF for offline backup', category: 'labels' },
  { milestone: 'Moving Day', daysBefore: 0, title: 'Share Mover Link with crew & check off every box Loaded → Unloaded', category: 'moving_day' },
  { milestone: '1 Week After', daysBefore: -7, title: 'Inspect high-value items & export Damage Claim PDF if anything was broken', category: 'proof' },
];

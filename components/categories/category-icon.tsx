// A category's icon, looked up by its stored name (M3-F02).
//
// categories.icon holds a kebab-case lucide name, never markup or a URL
// (categories_icon_format). The names are mapped to components here, as a
// fixed set, rather than resolved dynamically: every icon a category can show
// is known at build time and tree-shaken, and a name outside the set (one
// written straight through the API) falls back to a plain tag instead of
// rendering nothing. Settings > Categories (M3-F05) offers this set as its
// icon picker, so the form can only choose what the list can draw.

import {
  Baby,
  Banknote,
  BookOpen,
  Briefcase,
  Bus,
  Car,
  Clapperboard,
  Coffee,
  Dumbbell,
  Ellipsis,
  Fuel,
  Gamepad2,
  Gift,
  GraduationCap,
  HandCoins,
  HeartPulse,
  House,
  Landmark,
  Laptop,
  Music,
  Palette,
  PawPrint,
  PiggyBank,
  Plane,
  Receipt,
  Repeat,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Stethoscope,
  Tag,
  TrendingUp,
  Utensils,
  Wallet,
  Wifi,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';

import { cn } from '@/components/ui/cn';

/** Every icon a category may use, by its stored name. */
export const CATEGORY_ICONS: Readonly<Record<string, LucideIcon>> = {
  baby: Baby,
  banknote: Banknote,
  'book-open': BookOpen,
  briefcase: Briefcase,
  bus: Bus,
  car: Car,
  clapperboard: Clapperboard,
  coffee: Coffee,
  dumbbell: Dumbbell,
  ellipsis: Ellipsis,
  fuel: Fuel,
  'gamepad-2': Gamepad2,
  gift: Gift,
  'graduation-cap': GraduationCap,
  'hand-coins': HandCoins,
  'heart-pulse': HeartPulse,
  house: House,
  landmark: Landmark,
  laptop: Laptop,
  music: Music,
  palette: Palette,
  'paw-print': PawPrint,
  'piggy-bank': PiggyBank,
  plane: Plane,
  receipt: Receipt,
  repeat: Repeat,
  shirt: Shirt,
  'shopping-bag': ShoppingBag,
  'shopping-cart': ShoppingCart,
  smartphone: Smartphone,
  stethoscope: Stethoscope,
  tag: Tag,
  'trending-up': TrendingUp,
  utensils: Utensils,
  wallet: Wallet,
  wifi: Wifi,
  wrench: Wrench,
  zap: Zap,
};

export function CategoryIcon({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const Icon = CATEGORY_ICONS[name] ?? Tag;
  return <Icon aria-hidden className={cn('size-4 shrink-0', className)} />;
}

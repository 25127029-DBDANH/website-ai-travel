import { Coffee, Landmark, ShoppingBag, Sparkles, Ticket, Trees, Utensils } from 'lucide-react';

export const CATEGORY_META = {
  food: {
    icon: Utensils,
    gradient: 'bg-vn-saffron',
    tile: 'border-vn-saffron-soft bg-vn-saffron-soft/35 text-vn-ink-2',
    dot: 'bg-vn-dot-food'
  },
  sightseeing: {
    icon: Landmark,
    gradient: 'bg-vn-lacquer',
    tile: 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep',
    dot: 'bg-vn-lacquer'
  },
  cafe: {
    icon: Coffee,
    gradient: 'bg-vn-lacquer-deep',
    tile: 'border-vn-rule bg-vn-paper-2 text-vn-ink-2',
    dot: 'bg-vn-lacquer-deep'
  },
  shopping: {
    icon: ShoppingBag,
    gradient: 'bg-vn-lacquer',
    tile: 'border-vn-lotus-soft bg-vn-lotus-soft/60 text-vn-lacquer-deep',
    dot: 'bg-vn-lacquer'
  },
  nature: {
    icon: Trees,
    gradient: 'bg-vn-jade',
    tile: 'border-vn-jade-soft bg-vn-jade-soft/35 text-vn-jade-ink',
    dot: 'bg-vn-jade'
  },
  entertainment: {
    icon: Ticket,
    gradient: 'bg-vn-ink',
    tile: 'border-vn-rule bg-vn-paper-2 text-vn-ink',
    dot: 'bg-vn-ink'
  }
};

export const FALLBACK_CATEGORY = {
  icon: Sparkles,
  gradient: 'bg-vn-ink-2',
  tile: 'border-vn-rule bg-vn-paper-2 text-vn-ink-2',
  dot: 'bg-vn-muted'
};

export function getCategoryMeta(category) {
  return CATEGORY_META[category] || FALLBACK_CATEGORY;
}

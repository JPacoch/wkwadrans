import {
  Coffee,
  Croissant,
  Pill,
  Route,
  ShoppingBasket,
  ToyBrick,
  TramFront,
  Trees,
  UtensilsCrossed,
} from 'lucide-react';
import type { CategoryId } from '../types/geo';

interface CategoryIconProps {
  id: CategoryId;
  className?: string;
  strokeWidth?: number;
}

export function CategoryIcon({
  id,
  className = 'h-4 w-4 shrink-0',
  strokeWidth = 1.75,
}: CategoryIconProps) {
  switch (id) {
    case 'coffee':
      return <Coffee className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'bakery':
      return <Croissant className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'restaurant':
      return <UtensilsCrossed className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'transit':
      return <TramFront className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'parks':
      return <Trees className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'grocery':
      return <ShoppingBasket className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'pharmacy':
      return <Pill className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'playground':
      return <ToyBrick className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'none':
      return <Route className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
  }
}

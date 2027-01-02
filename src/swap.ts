import { type WeaponId, WEAPON_ORDER, WEAPONS } from './sim/config';
import type { Player } from './sim/world';

type Hands = Pick<Player, 'owned' | 'weapon' | 'forge' | 'lead' | 'alive'> &
  Partial<Pick<Player, 'smelt' | 'stoke'>>;

/** The gun `steps` along from the one in hand, among those you own. The wheel never starts or cancels a forge. */
export function cycle(p: Hands, steps: number): WeaponId | null {
  const own = WEAPON_ORDER.filter(w => p.owned.has(w)),
    n = own.length;
  if (!steps || p.forge || p.smelt || n < 2) return null;
  const to = own[(((own.indexOf(p.weapon) + steps) % n) + n) % n];
  return to === p.weapon ? null : to;
}

/**
 * Whether to fall back to the pistol, which fires for free: when lead drops below what a shot costs, or when you pull the
 * trigger on an empty gun. Picking up an empty gun on purpose is left alone until then.
 */
export const ranDry = (p: Hands, leadBefore: number, clicked: boolean) => {
  const cost = WEAPONS[p.weapon].perShot;
  return p.alive && !p.forge && !p.stoke && p.lead < cost && (clicked || leadBefore >= cost);
};

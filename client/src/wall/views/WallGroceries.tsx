/**
 * THE GROCERIES: the house's shopping list, one tap from the home board's dock.
 * It is the same section THE DAY's house list carries (WallDay's grocery read
 * and the old wall page's add, through runPanelGroceryAdd): the list and its
 * count, the add box off the kitchen kiosk, and on the kiosk (whose address
 * carries ?voice=1) the list alone, as THE DAY draws it. The read runs while
 * this door is open, and the shell's idle return brings the board back.
 */
import { useState } from 'react';
import type { WallPanel } from '../contract.ts';
import { GroceryPanelSection } from '../../screens/Panel.tsx';
import { onKitchenKiosk, useWallGroceries, WallGroceries } from './WallDay.tsx';
import { WallFit } from './WallFit.tsx';
import { WallViewBar } from './WallViewBar.tsx';

export function WallGroceriesPage({ panel, onHome }: { panel: WallPanel; onHome: () => void }) {
  const groceries = useWallGroceries();
  const [kiosk] = useState(onKitchenKiosk);
  const blocks = panel.blocks;
  // Until a read has counted the list, draw the list without its add box (as THE DAY does).
  const counted = groceries.state !== null || blocks.grocery !== undefined;
  return (
    <>
      <WallViewBar door="grocery" onHome={onHome} />
      <div className="wall-view-body wall-groceries-body">
        <WallFit className="wall-groceries-pane" label="Groceries">
          {kiosk || !counted ? (
            <WallGroceries state={groceries.state} needs={blocks.grocery?.needs ?? null} problem={groceries.problem} />
          ) : (
            <GroceryPanelSection
              className="wall-groceries"
              block={blocks.grocery ?? null}
              state={groceries.state}
              draft={groceries.draft}
              busy={groceries.busy}
              problem={groceries.problem}
              inputRef={groceries.inputRef}
              onDraftChange={groceries.setDraft}
              onSubmit={() => { void groceries.add(groceries.draft); }}
            />
          )}
        </WallFit>
      </div>
    </>
  );
}

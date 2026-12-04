import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Pencil, Trash2 } from 'lucide-react';
import type { Shift } from '../../../shared/types';
import { useSchedule } from '../ScheduleContext';
import { useClickOutside } from '../../components/ui/bits';

interface MenuState {
  shift: Shift;
  x: number;
  y: number;
}

interface ShiftMenuApi {
  openMenu: (shift: Shift, x: number, y: number) => void;
}

const MenuCtx = createContext<ShiftMenuApi>({ openMenu: () => undefined });

export const useShiftMenu = () => useContext(MenuCtx);

/** Hosts the right-click / long-press menu (Copy Shift, Edit Shift, Delete Shift) for one view. */
export function ShiftMenuHost({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const openMenu = useCallback((shift: Shift, x: number, y: number) => setMenu({ shift, x, y }), []);
  const api = useMemo(() => ({ openMenu }), [openMenu]);
  return (
    <MenuCtx.Provider value={api}>
      {children}
      {menu && <ShiftContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </MenuCtx.Provider>
  );
}

function ShiftContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ctx = useSchedule();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useClickOutside(ref, onClose);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setPos({
      left: Math.max(8, Math.min(menu.x, window.innerWidth - w - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - h - 8)),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScroll);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose]);

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return createPortal(
    <div ref={ref} className="menu sv-ctxmenu" style={{ position: 'fixed', left: pos.left, top: pos.top }} role="menu" onContextMenu={(e) => e.preventDefault()}>
      {!ctx.selectMode && (
        <button className="menu-item" role="menuitem" onClick={() => run(() => ctx.copyShift(menu.shift))}>
          <Copy size={16} /> Copy Shift
        </button>
      )}
      <button
        className="menu-item"
        role="menuitem"
        onClick={() =>
          run(() => {
            ctx.setFocusedShiftId(menu.shift.id);
            ctx.openEdit(menu.shift);
          })
        }
      >
        <Pencil size={16} /> Edit Shift
      </button>
      <button className="menu-item danger" role="menuitem" onClick={() => run(() => void ctx.deleteShift(menu.shift))}>
        <Trash2 size={16} /> Delete Shift
      </button>
    </div>,
    document.body,
  );
}

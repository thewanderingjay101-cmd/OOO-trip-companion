import type { ReactNode } from 'react';
import { Icon } from './Icon.tsx';

export type TabId = 'group' | 'bookings' | 'plan' | 'expenses' | 'me';

/** The five tabs, in order. The old screens set aria-current and the Group dot. */
export const TABS: ReadonlyArray<{ id: TabId; label: string; icon: ReactNode }> = [
  { id: 'group', label: 'Group', icon: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5" /><circle cx="17" cy="9" r="2.6" /><path d="M17 14.5c2.4 0 4.1 1.6 4.6 4.5" /></> },
  { id: 'bookings', label: 'Bookings', icon: <><path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z" /><path d="M14 6v12" strokeDasharray="2 2" /></> },
  { id: 'plan', label: 'Plan', icon: <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M8 3v4M16 3v4M4 10h16" /></> },
  { id: 'expenses', label: 'Expenses', icon: <><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18" /><path d="M7 15h4" /></> },
  { id: 'me', label: 'Me', icon: <><circle cx="12" cy="8" r="4" /><path d="M4 21c.8-4.2 4-6.5 8-6.5s7.2 2.3 8 6.5" /></> }
];

export function TabBar() {
  return (
    <nav className="tabbar" aria-label="Sections">
      <div className="in">
        {TABS.map(t => (
          <a key={t.id} href={'#' + t.id} id={'tab-' + t.id}>
            <Icon size={24} stroke="2">{t.icon}</Icon>
            <span>{t.label}</span>
            {t.id === 'group' ? <span className="tdot" id="group-dot" hidden></span> : null}
          </a>
        ))}
      </div>
    </nav>
  );
}

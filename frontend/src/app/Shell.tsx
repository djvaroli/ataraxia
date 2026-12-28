/** The frame around every screen but the reader: a column and the bottom navigation. */
import { useEffect } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useNotesStatus } from './queries';
import styles from './Shell.module.css';

const SECTIONS = [
  { to: '/', label: 'Today', end: true },
  { to: '/library', label: 'Library', end: false },
  { to: '/notes', label: 'Notes', end: false },
  { to: '/progress', label: 'Progress', end: false },
] as const;

export function Shell() {
  const { pathname } = useLocation();
  const unread = useNotesStatus().data?.unread ?? 0;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className={styles.frame}>
      <a className={styles.skip} href="#main">
        Skip to content
      </a>
      <main id="main" className={styles.main} tabIndex={-1}>
        <div key={pathname} className={styles.page}>
          <Outlet />
        </div>
      </main>
      <nav className={styles.nav} aria-label="Sections">
        <ul className={styles.navList}>
          {SECTIONS.map((section) => (
            <li key={section.to}>
              <NavLink
                to={section.to}
                end={section.end}
                // Filters change the address, but the open tab adds no step for Back.
                replace={pathname === section.to}
                className={({ isActive }) =>
                  isActive ||
                  (section.to === '/progress' && pathname === '/settings')
                    ? `${styles.navLink} ${styles.active}`
                    : styles.navLink
                }
              >
                <span className={styles.label}>
                  {section.label}
                  {section.to === '/notes' && unread > 0 && (
                    <span className={styles.dot}>
                      <span className="visually-hidden">, unread</span>
                    </span>
                  )}
                </span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
